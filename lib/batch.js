const MirrorDrive = require('mirror-drive')

const { std } = require('./paths.js')
const { follow, read } = require('./entry.js')
const { createReadStream, createWriteStream } = require('./streams.js')

module.exports = class Batch {
  constructor(drive) {
    this.drive = drive
    this.ops = []
    this.overlay = new Map()
    this.pins = 0
  }

  get local() {
    return this.drive.local
  }

  get blobs() {
    return this.drive.blobs
  }

  get closing() {
    return this.drive.closing
  }

  get opened() {
    return this.drive.opened
  }

  ready() {
    return this.drive.ready()
  }

  getBlobs() {
    return this.drive.getBlobs()
  }

  compare(a, b) {
    return this.drive.compare(a, b)
  }

  _entryBlobs(node) {
    return this.drive._entryBlobs(node)
  }

  _pin() {
    this.pins++
    this.drive._pin()
  }

  // buffered blobs stay pinned until flush commits their entries
  _unpin() {}

  entry(name, opts) {
    return opts?.follow ? follow(this, name, opts) : this._entry(name, opts)
  }

  async _entry(name, opts) {
    if (typeof name !== 'string') return name

    const key = std(name, false)
    if (this.overlay.has(key)) return this.overlay.get(key)

    return this.drive._entry(key, opts)
  }

  async exists(name) {
    return (await this.entry(name)) !== null
  }

  get(name, opts) {
    return read(this, name, opts)
  }

  peek(range, opts) {
    return this.drive.peek(range, opts)
  }

  entries(range, opts) {
    return this.drive.entries(range, opts)
  }

  list(folder, opts) {
    return this.drive.list(folder, opts)
  }

  readdir(folder, opts) {
    return this.drive.readdir(folder, opts)
  }

  createReadStream(name, opts) {
    return createReadStream(this, name, opts)
  }

  createWriteStream(name, opts) {
    return createWriteStream(this, name, opts)
  }

  mirror(out, opts) {
    return new MirrorDrive(this, out, opts)
  }

  async put(name, buf, { executable = false, metadata = null, inline = false } = {}) {
    if (!this.opened) await this.ready()

    if (inline) {
      const type = inline === 'json' ? 'json' : 'text'
      return this.putEntry(name, { executable, metadata, inline: { type, data: buf } })
    }

    this._pin()

    const blob = await this.local.put(buf)

    return this.putEntry(name, { executable, metadata, blob, blobs: this.local.core.key })
  }

  async putEntry(name, opts = {}) {
    if (!this.opened) await this.ready()

    const { op, node } = await this.drive._putOp(name, opts, await this._entry(name))

    this.ops.push(op)
    this.overlay.set(node.key, node)
  }

  symlink(name, linkname, { metadata = null } = {}) {
    return this.putEntry(name, { linkname, metadata })
  }

  async del(name) {
    if (!this.opened) await this.ready()

    const { op, key } = this.drive._delOp(name, await this._entry(name))

    this.ops.push(op)
    this.overlay.set(key, null)
  }

  async flush() {
    if (this.ops.length === 0) return this.close()

    const ops = this.ops
    this.ops = []

    await this.drive._append(ops)

    return this.close()
  }

  close() {
    this.ops = []
    this.overlay.clear()

    while (this.pins > 0) {
      this.pins--
      this.drive._unpin()
    }
  }
}
