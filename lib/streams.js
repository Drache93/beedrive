const { Readable, Writable } = require('streamx')
const { prefixRange } = require('./paths.js')
const { toNode } = require('./entry.js')

function createReadStream(session, name, opts) {
  let destroyed = false
  let rs = null

  const stream = new Readable({
    open(cb) {
      session.entry(name).then(onnode, cb)

      async function onnode(node) {
        if (destroyed) return cb(null)
        if (!node) return cb(new Error('Blob does not exist'))
        if (session.closing) return cb(new Error('Closed'))

        if (node.value.inline) {
          stream.push(range(node.value.inline.data, opts))
          stream.push(null)
          return cb(null)
        }

        if (!node.value.blob || node.value.blob.byteLength === 0) {
          stream.push(null)
          return cb(null)
        }

        let blobs = null
        try {
          blobs = await session._entryBlobs(node)
        } catch (err) {
          return cb(err)
        }

        rs = blobs.createReadStream(node.value.blob, opts)

        rs.on('data', function (data) {
          if (!stream.push(data)) rs.pause()
        })

        rs.on('end', function () {
          stream.push(null)
        })

        rs.on('error', function (err) {
          stream.destroy(err)
        })

        cb(null)
      }
    },
    read(cb) {
      rs.resume()
      cb(null)
    },
    predestroy() {
      destroyed = true
      if (rs) rs.destroy()
    }
  })

  return stream
}

function createWriteStream(
  session,
  name,
  { executable = false, metadata = null, dedup = false } = {}
) {
  let destroyed = false
  let pinned = false
  let ws = null
  let ondrain = null
  let onfinish = null

  async function open() {
    if (!session.opened) await session.ready()
    if (destroyed || session.closing) return

    session._pin()
    pinned = true

    if (dedup) {
      const node = await session.entry(name)
      ws = session.local.createWriteStream({ dedup: true, blob: node && node.value.blob })
    } else {
      ws = session.local.createWriteStream()
    }

    ws.on('error', function (err) {
      stream.destroy(err)
    })

    ws.on('close', function () {
      const err = new Error('Closed')
      callOndrain(err)
      callOnfinish(err)
    })

    ws.on('finish', function () {
      callOnfinish(null)
    })

    ws.on('drain', function () {
      callOndrain(null)
    })
  }

  const stream = new Writable({
    open(cb) {
      open().then(cb, cb)
    },
    write(data, cb) {
      if (ws.write(data) === true) return cb(null)
      ondrain = cb
    },
    final(cb) {
      onfinish = cb
      ws.end()
    },
    predestroy() {
      destroyed = true
      if (ws) ws.destroy()
    },
    destroy(cb) {
      unpin(() => cb(null))
    }
  })

  return stream

  function callOnfinish(err) {
    if (!onfinish) return

    const cb = onfinish
    onfinish = null

    if (err) return unpin(() => cb(err))

    session
      .putEntry(name, { executable, metadata, blob: ws.id, blobs: session.local.core.key })
      .then(
        () => unpin(() => cb(null)),
        (err) => unpin(() => cb(err))
      )
  }

  function unpin(done) {
    if (pinned) {
      pinned = false
      session._unpin()
    }

    done()
  }

  function callOndrain(err) {
    if (ondrain) {
      const cb = ondrain
      ondrain = null
      cb(err)
    }
  }
}

// walks one level of a folder by peeking at the first key past the previous
// child, jumping the whole subtree when that child was a folder
function shallowReadStream(session, folder, keys, ignore, opts) {
  let prev = '/'
  let prevName = ''

  return new Readable({
    async read(cb) {
      let node = null

      try {
        node = await session.peek(prefixRange(folder, prev), opts)
      } catch (err) {
        return cb(err)
      }

      if (!node || session.closing) {
        this.push(null)
        return cb(null)
      }

      const suffix = node.key.slice(folder.length + 1)
      const i = suffix.indexOf('/')
      const name = i === -1 ? suffix : suffix.slice(0, i)

      prev = '/' + name + (i === -1 ? '' : '0')

      if (name === prevName) return this._read(cb)

      prevName = name

      if (ignore && ignore(node.key)) return this._read(cb)

      this.push(keys ? name : node)
      cb(null)
    }
  })
}

// autobee has no linear version, so a diff runs between two view heads
function diffStream(session, version, range, opts) {
  return Readable.from(diffs(session, version, range, opts))
}

async function* diffs(session, version, range, opts) {
  if (!session.opened) await session.ready()

  for await (const change of session.db.changes({ ...opts, from: version })) {
    if (session.closing) return
    if (change.collection !== '@beedrive/files') continue

    const key = change.value.key
    if (range && (key <= range.gt || key >= range.lt)) continue

    const previous = await session.db.get('@beedrive/files', { key }, { checkout: version })

    yield {
      left: change.type === 'insert' ? toNode(change.value) : null,
      right: toNode(previous)
    }
  }
}

// the byte range of a blob read stream, with end inclusive
function range(data, { start = 0, end, length } = {}) {
  if (end !== undefined) return data.subarray(start, end + 1)
  if (length !== undefined) return data.subarray(start, start + length)
  return data.subarray(start)
}

module.exports = { createReadStream, createWriteStream, shallowReadStream, diffStream }
