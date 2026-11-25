const ReadyResource = require('ready-resource')
const Autobee = require('autobee')
const Hyperblobs = require('hyperblobs')
const HyperDB = require('hyperdb')
const MirrorDrive = require('mirror-drive')
const b4a = require('b4a')

const { Router } = require('./spec/hyperdispatch/index.js')
const DatabaseSpec = require('./spec/hyperdb/index.js')
const envelope = require('./lib/envelope.js')
const registerRoutes = require('./lib/routes.js')
const Batch = require('./lib/batch.js')
const Checkout = require('./lib/checkout.js')
const Download = require('./lib/download.js')
const BeedriveError = require('./lib/errors.js')
const { MIN_VERSION, MAX_VERSION, OPS, supports } = require('./lib/version.js')
const { isAdmin, otherAdmin } = require('./lib/writers.js')
const { MAX_INLINE } = require('./lib/valid.js')
const { toWire } = require('./lib/patch.js')
const { std, prefixRange, keyRange, toIgnoreFunction } = require('./lib/paths.js')
const {
  INLINE_TYPES,
  toNode,
  inlineBlob,
  encodeMetadata,
  follow,
  read,
  sameBlob,
  has
} = require('./lib/entry.js')
const {
  createReadStream,
  createWriteStream,
  shallowReadStream,
  diffStream
} = require('./lib/streams.js')

const MAX_CLEARS_PER_UPDATE = 64

class Beedrive extends ReadyResource {
  constructor(store, opts = {}) {
    super()

    this.store = store
    this.blobs = null
    this.local = null
    this.interrupted = null

    this._router = new Router()
    this._blobs = new Map()
    this._created = !opts.key
    this._writes = 0
    this._encryptionKey = opts.encryptionKey || null
    this._version = opts.version || MIN_VERSION
    this._maxVersion = MAX_VERSION
    this._superseded = []
    this._reclaiming = null

    if (this._encryptionKey) opts = { ...opts, encrypted: true }

    this.auto = new Autobee(store, opts.key, {
      ...opts,
      open: this._openBee.bind(this),
      apply: this._applyBee.bind(this),
      update: this._updateBee.bind(this)
    })

    // before ready, so a reopen that meets the same op again is seen too
    this.auto.on('interrupt', this._oninterrupt.bind(this))

    registerRoutes(this._router)
  }

  get view() {
    return this.auto.view
  }

  get db() {
    return this.auto.view.db
  }

  get localKey() {
    return this.auto.local.key
  }

  get key() {
    return this.auto.key
  }

  get id() {
    return this.auto.id
  }

  get discoveryKey() {
    return this.auto.discoveryKey
  }

  get contentKey() {
    return this.blobs === null ? null : this.blobs.core.key
  }

  get writable() {
    return this.interrupted === null && this.auto.writable
  }

  // autobee linearizes, so there is no single number to count - a version is a view head
  get version() {
    return this.view.bee.head()
  }

  async _open() {
    await this.auto.ready()

    this.local = new Hyperblobs(
      this.store.get({ name: 'blobs/1', encryptionKey: this._encryptionKey })
    )
    await this.local.ready()

    this._blobs.set(b4a.toString(this.local.core.key, 'hex'), this.local)

    if (this._created) await this._appendGenesis()

    await this._resolveBlobs()
  }

  // autobee stops applying but keeps taking appends it will never flush, so we refuse them
  _oninterrupt(reason) {
    this.interrupted = reason
    this.emit('upgrade-needed', reason)
  }

  async _close() {
    if (this._reclaiming) clearTimeout(this._reclaiming)
    this._superseded = []

    for (const blobs of this._blobs.values()) await blobs.close()
    await this.auto.close()
  }

  _openBee(bee) {
    const db = HyperDB.bee2(bee, DatabaseSpec, {
      autoUpdate: true
    })

    return { db, bee }
  }

  async _applyBee(nodes, view, host) {
    const tx = view.db.transaction()
    const batch = { upgrade: null }

    try {
      for (const node of nodes) {
        if (!node.value) {
          continue
        }

        const ctx = {
          addWriter: host.addWriter.bind(host),
          removeWriter: host.removeWriter.bind(host),
          interrupt: host.interrupt.bind(host),
          maxVersion: this._maxVersion,
          node: node,
          batch,
          tx
        }

        // an upgrade past this build interrupts, an invalid op is skipped, the rest applies
        const op = envelope.decode(node.value)
        if (op === null) continue

        if (OPS[op.name] && !supports(await storedVersion(tx), OPS[op.name])) continue

        await this._router.dispatch(op, ctx)
      }
    } catch (err) {
      await tx.close()
      throw err
    }

    await tx.flush()
  }

  // the view diff between drains tells us which blobs stopped being referenced,
  // so apply itself stays free of side effects
  async _updateBee(view, changes) {
    if (this.closing) return

    const tracked = changes.get('view')
    const from = tracked ? tracked.from : null

    if (!from || !from.length) return

    const ours = await this._soleWriter()

    let queued = 0

    for await (const change of view.db.changes({ from })) {
      if (this.closing || queued >= MAX_CLEARS_PER_UPDATE) break
      if (change.collection !== '@beedrive/files') continue

      const previous = await view.db.get(
        '@beedrive/files',
        { key: change.value.key },
        { checkout: from }
      )

      if (!previous || !previous.blob) continue
      if (change.type === 'insert' && sameBlob(previous, change.value)) continue

      this._superseded.push([previous, ours])
      queued++
    }

    if (queued) this._scheduleReclaim()
  }

  // a clear inside this hook leaves the core unable to request blocks again, so
  // superseded blobs are reclaimed once the drain has returned
  _scheduleReclaim() {
    if (this._reclaiming || this.closing) return

    this._reclaiming = setTimeout(() => {
      this._reclaiming = null
      // a clear that fails only means the blocks stay on disk until gc() sweeps them
      this._reclaimSuperseded().catch(noop)
    }, 0)
  }

  async _reclaimSuperseded() {
    while (this._superseded.length) {
      if (this.closing) return

      const [record, ours] = this._superseded.shift()
      await this._clearSuperseded(record, ours)
    }
  }

  async _clearSuperseded(record, ours) {
    const blobs = record.blobs ? this._getBlobs(record.blobs) : await this._resolveBlobs()
    if (blobs === null) return false

    // our own core is the only copy of its blocks, and a reorg can still put an
    // entry back while other writers are in play, so gc() reclaims those instead
    if (blobs === this.local && !ours) return false

    await blobs.clear(record.blob)

    return true
  }

  async _soleWriter() {
    let writers = 0

    for await (const info of this.auto.system.list()) {
      if (info.isRemoved) continue
      if (++writers > 1) return false
    }

    return writers === 1 && this.auto.writable
  }

  async _appendGenesis() {
    const drive = await this.db.get('@beedrive/drive', {})
    if (drive) return

    return this.auto.append(
      envelope.encode('@beedrive/genesis', {
        blobs: this.local.core.key,
        version: this._version
      })
    )
  }

  async getFormatVersion() {
    if (!this.opened) await this.ready()

    return storedVersion(this.db)
  }

  // refuses an op the stored version does not have, so it never lands in our log
  async _append(ops) {
    if (this.interrupted !== null) {
      throw BeedriveError.UPGRADE_NEEDED('The drive needs a newer build to apply its ops')
    }

    const version = await storedVersion(this.db)

    for (const op of [].concat(ops)) {
      const { name } = envelope.decode(op)
      if (!supports(version, OPS[name])) {
        throw BeedriveError.UNSUPPORTED(`${name} is not in format version ${version}`)
      }
    }

    return this.auto.append(ops)
  }

  replicate(isInitiator, opts) {
    return this.auto.replicate(isInitiator, opts)
  }

  update(opts) {
    return this.auto.update(opts)
  }

  async getBlobs() {
    if (!this.opened) await this.ready()

    return this._resolveBlobs()
  }

  async _resolveBlobs() {
    if (this.blobs) return this.blobs

    const drive = await this.db.get('@beedrive/drive', {})
    if (!drive) return null

    this.blobs = this._getBlobs(drive.blobs)

    return this.blobs
  }

  _getBlobs(key) {
    const hex = b4a.toString(key, 'hex')

    let blobs = this._blobs.get(hex)
    if (!blobs) {
      blobs = new Hyperblobs(this.store.get({ key, encryptionKey: this._encryptionKey }))
      this._blobs.set(hex, blobs)
    }

    return blobs
  }

  _entryBlobs(node) {
    return node.value.blobs ? this._getBlobs(node.value.blobs) : this._resolveBlobs()
  }

  // a blob pointer only means anything together with the core it was written to,
  // so an entry that keeps its blob keeps its content core
  async _contentSource(blobs, existing) {
    return blobs || existing?.value.blobs || (await this._resolveBlobs()).core.key
  }

  async _putOp(name, opts, existing) {
    const { executable = false, linkname = null, metadata = null } = opts
    let { blob = null, blobs = null, inline = null } = opts

    // the size-only pointer of an inline file, as mirror-drive passes it back to keep the
    // bytes on a metadata change, keeps the inline bytes
    if (blob !== null && blob.blockLength === 0 && existing?.value.inline) {
      inline = existing.value.inline
      blob = null
    }

    if (inline !== null && inline.data.byteLength > MAX_INLINE) {
      throw BeedriveError.INLINE_TOO_LARGE(`An inline file holds at most ${MAX_INLINE} bytes`)
    }

    // a JSON file holds one JSON value, so this throws on anything else
    if (inline !== null && inline.type === 'json') JSON.parse(b4a.toString(inline.data))

    const key = std(name, false)
    const source = blob === null ? null : await this._contentSource(blobs, existing)

    const op = envelope.encode('@beedrive/put', {
      key,
      blobs: source,
      blob,
      executable,
      linkname,
      metadata: encodeMetadata(metadata),
      mtime: Date.now(),
      prevVersion: existing?.seq,
      inline: inline === null ? 0 : INLINE_TYPES.indexOf(inline.type),
      data: inline === null ? null : inline.data
    })

    const node = {
      seq: (existing?.seq || 0) + 1,
      key,
      value: {
        executable,
        linkname,
        blob: inline === null ? blob : inlineBlob(inline.data),
        blobs: source,
        metadata,
        writer: this.localKey,
        of: null,
        inline
      }
    }

    return { op, node }
  }

  _delOp(name, existing) {
    const key = std(name, false)

    const op = envelope.encode('@beedrive/del', {
      key,
      mtime: Date.now(),
      prevVersion: existing?.seq
    })

    return { op, key }
  }

  async addWriter(key, { admin = false } = {}) {
    if (!this.opened) await this.ready()

    await this._requireAdmin()

    return this._append(
      envelope.encode('@beedrive/add-writer', {
        key,
        admin
      })
    )
  }

  // a writer may remove itself, an admin anyone, and nobody the last admin
  async removeWriter(key) {
    if (!this.opened) await this.ready()

    if (!b4a.equals(key, this.localKey)) await this._requireAdmin()

    if ((await isAdmin(this.db, key)) && !(await otherAdmin(this.db, key))) {
      throw BeedriveError.LAST_ADMIN('The drive needs another admin first')
    }

    return this._append(envelope.encode('@beedrive/remove-writer', { key }))
  }

  async _requireAdmin() {
    const writer = await this.db.get('@beedrive/writers', { key: this.localKey })
    if (writer === null || !writer.admin) throw BeedriveError.NOT_ADMIN('Only an admin can do this')
  }

  // raises the drive to a newer format version, for every peer, for good
  async upgrade(version) {
    if (!this.opened) await this.ready()

    const from = await storedVersion(this.db)
    if (version <= from) return

    if (version > this._maxVersion) {
      throw BeedriveError.UNSUPPORTED(
        `This build supports up to format version ${this._maxVersion}`
      )
    }

    await this._requireAdmin()

    return this._append([
      envelope.encode('@beedrive/upgrade', { version }),
      envelope.encode('@beedrive/migrate', { from, to: version })
    ])
  }

  listWriters() {
    const stream = this.db.find('@beedrive/writers')
    stream._readableState.map = toWriter
    return stream
  }

  batch() {
    return new Batch(this)
  }

  checkout(version) {
    return new Checkout(this, version)
  }

  entry(name, opts) {
    return opts?.follow ? follow(this, name, opts) : this._entry(name, opts)
  }

  async _entry(name, opts) {
    if (typeof name !== 'string') return name

    if (!this.opened) await this.ready()

    return toNode(await this.db.get('@beedrive/files', { key: std(name, false) }, opts))
  }

  async peek(range, opts) {
    if (!this.opened) await this.ready()

    return toNode(await this.db.findOne('@beedrive/files', { ...keyRange(range), ...opts }))
  }

  async exists(name) {
    return (await this.entry(name)) !== null
  }

  compare(a, b) {
    const diff = a.seq - b.seq
    return diff > 0 ? 1 : diff < 0 ? -1 : 0
  }

  get(name, opts) {
    return read(this, name, opts)
  }

  async put(name, buf, { executable = false, metadata = null, inline = false } = {}) {
    if (!this.opened) await this.ready()

    if (inline) {
      const type = inline === 'json' ? 'json' : 'text'
      return this.putEntry(name, { executable, metadata, inline: { type, data: buf } })
    }

    this._pin()

    try {
      const blob = await this.local.put(buf)

      return await this.putEntry(name, {
        executable,
        metadata,
        blob,
        blobs: this.local.core.key
      })
    } finally {
      this._unpin()
    }
  }

  // blobs written locally whose entry has not been appended yet are not
  // referenced by the view, so gc has to leave the local core alone
  _pin() {
    this._writes++
  }

  _unpin() {
    this._writes--
  }

  async putEntry(name, opts = {}) {
    if (!this.opened) await this.ready()

    const { op } = await this._putOp(name, opts, await this._entry(name))

    return this._append(op)
  }

  symlink(name, linkname, { metadata = null } = {}) {
    return this.putEntry(name, { linkname, metadata })
  }

  async del(name) {
    if (!this.opened) await this.ready()

    const { op } = this._delOp(name, await this._entry(name))

    return this._append(op)
  }

  // patch(name, edits), or patch([{ name, edits }]) to edit several files all or nothing
  async patch(name, edits) {
    if (!this.opened) await this.ready()

    const files = typeof name === 'string' ? [{ name, edits }] : name

    return this._append(
      envelope.encode('@beedrive/patch', {
        files: files.map(({ name, edits }) => ({
          key: std(name, false),
          edits: edits.map(toWire)
        })),
        mtime: Date.now()
      })
    )
  }

  entries(range, opts) {
    const stream = this.db.find('@beedrive/files', { ...keyRange(range), ...opts })
    stream._readableState.map = opts?.ignore ? mapIgnore(opts.ignore) : toNode
    return stream
  }

  list(folder, opts = {}) {
    if (typeof folder === 'object' && folder !== null) return this.list(undefined, folder)

    folder = std(folder || '/', true)

    const ignore = opts.ignore ? toIgnoreFunction(opts.ignore) : null

    return opts.recursive === false
      ? shallowReadStream(this, folder, false, ignore, opts)
      : this.entries(prefixRange(folder), { ...opts, ignore })
  }

  readdir(folder, opts) {
    return shallowReadStream(this, std(folder || '/', true), true, null, opts)
  }

  mirror(out, opts) {
    return new MirrorDrive(this, out, opts)
  }

  download(folder = '/', opts) {
    if (typeof folder === 'object' && folder !== null) return this.download(undefined, folder)

    return new Download(this, folder === undefined ? '/' : folder, opts)
  }

  has(name) {
    return has(this, name)
  }

  diff(version, folder, opts) {
    if (typeof folder === 'object' && folder !== null && !opts) {
      return this.diff(version, null, folder)
    }

    return diffStream(this, version, prefixRange(std(folder || '/', true)), opts)
  }

  downloadDiff(version, folder, opts) {
    return Download.diff(this, version, folder, opts)
  }

  async clear(name, opts) {
    if (!this.opened) await this.ready()

    let node = null

    try {
      node = await this.entry(name, { wait: false })
    } catch {
      // entry is not available locally, so there is nothing of it to clear
    }

    if (node === null || !node.value.blob || node.value.inline) {
      return opts?.diff ? { blocks: 0 } : null
    }

    const blobs = await this._entryBlobs(node)

    return blobs.clear(node.value.blob, opts)
  }

  async clearAll(opts) {
    if (!this.opened) await this.ready()

    let blocks = 0

    for (const blobs of this._blobs.values()) {
      if (this.closing) break

      blocks += await clearRange(blobs.core, 0, blobs.core.length, opts)
    }

    return opts?.diff ? { blocks } : null
  }

  // clears every block of every content core that no entry points at, which also
  // reclaims blobs orphaned by conflicted copies and destroyed write streams
  // superseded blobs are reclaimed a tick after the drain that superseded them,
  // call this to make that deterministic
  async reclaim() {
    if (this._reclaiming) {
      clearTimeout(this._reclaiming)
      this._reclaiming = null
    }

    await this._reclaimSuperseded()
  }

  async gc(opts) {
    if (!this.opened) await this.ready()

    const length = this.local.core.length
    const settled = () =>
      this._writes === 0 && !this.local.locked && this.local.core.length === length

    const quiet = settled()
    const referenced = await this._referencedBlocks()

    let blocks = 0

    for (const blobs of this._blobs.values()) {
      if (this.closing) break
      if (blobs === this.local && !(quiet && settled())) continue

      const hex = b4a.toString(blobs.core.key, 'hex')
      blocks += await clearUnreferenced(blobs.core, referenced.get(hex) || [], opts)
    }

    return { blocks }
  }

  async _referencedBlocks() {
    const referenced = new Map()

    for await (const node of this.list('/')) {
      if (this.closing) break

      const blob = node.value.blob
      if (!blob) continue

      const blobs = await this._entryBlobs(node)
      const hex = b4a.toString(blobs.core.key, 'hex')

      let ranges = referenced.get(hex)
      if (!ranges) referenced.set(hex, (ranges = []))

      ranges.push([blob.blockOffset, blob.blockOffset + blob.blockLength])

      if (blob.blockMap) {
        for (const block of (await blobs.getBlockMap(blob)).blocks) {
          ranges.push([block.index, block.index + 1])
        }
      }
    }

    return referenced
  }

  createReadStream(name, opts) {
    return createReadStream(this, name, opts)
  }

  createWriteStream(name, opts) {
    return createWriteStream(this, name, opts)
  }
}

module.exports = Beedrive

async function clearUnreferenced(core, ranges, opts) {
  const length = core.length

  ranges.sort((a, b) => a[0] - b[0])

  let blocks = 0
  let at = 0

  for (const [start, end] of ranges) {
    if (start > at) blocks += await clearRange(core, at, start, opts)
    if (end > at) at = end
  }

  if (at < length) blocks += await clearRange(core, at, length, opts)

  return blocks
}

// hypercore's clear diff is not populated, so count what we actually hold
async function clearRange(core, start, end, opts) {
  if (start >= end) return 0

  let blocks = 0

  if (await core.has(start, end)) {
    blocks = end - start
  } else {
    for (let i = start; i < end; i++) {
      if (await core.has(i)) blocks++
    }
  }

  if (blocks > 0) await core.clear(start, end, opts)

  return blocks
}

function toWriter(record) {
  return { key: record.key, admin: record.admin }
}

async function storedVersion(db) {
  const drive = await db.get('@beedrive/drive', {})
  return drive === null ? 0 : drive.version
}

function mapIgnore(ignore) {
  const isIgnored = toIgnoreFunction(ignore)
  return (record) => (isIgnored(record.key) ? null : toNode(record))
}

function noop() {}
