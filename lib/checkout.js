const HyperDB = require('hyperdb')
const MirrorDrive = require('mirror-drive')

const DatabaseSpec = require('../spec/hyperdb/index.js')
const Download = require('./download.js')
const { std, prefixRange, keyRange, toIgnoreFunction } = require('./paths.js')
const { toNode, follow, read, has } = require('./entry.js')
const { createReadStream, shallowReadStream, diffStream } = require('./streams.js')

// a read only view of the drive at one view head
module.exports = class Checkout {
  constructor(drive, version) {
    this.drive = drive
    this.version = version
    this.bee = drive.view.bee.checkout(version)
    this.db = HyperDB.bee2(this.bee, DatabaseSpec)
  }

  get opened() {
    return this.drive.opened
  }

  get closing() {
    return this.drive.closing
  }

  get local() {
    return this.drive.local
  }

  get blobs() {
    return this.drive.blobs
  }

  get key() {
    return this.drive.key
  }

  get discoveryKey() {
    return this.drive.discoveryKey
  }

  get contentKey() {
    return this.drive.contentKey
  }

  get writable() {
    return false
  }

  ready() {
    return this.drive.ready()
  }

  // the checkout owns its db and the bee it was checked out of, but never the drive
  close() {
    return this.db.close()
  }

  getBlobs() {
    return this.drive.getBlobs()
  }

  _entryBlobs(node) {
    return this.drive._entryBlobs(node)
  }

  compare(a, b) {
    return this.drive.compare(a, b)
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

  get(name, opts) {
    return read(this, name, opts)
  }

  entries(range, opts) {
    const stream = this.db.find('@beedrive/files', { ...keyRange(range), ...opts })
    stream._readableState.map = toNode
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

  createReadStream(name, opts) {
    return createReadStream(this, name, opts)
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

  download(folder = '/', opts) {
    if (typeof folder === 'object' && folder !== null) return this.download(undefined, folder)

    return new Download(this, folder === undefined ? '/' : folder, opts)
  }

  has(name) {
    return has(this, name)
  }

  mirror(out, opts) {
    return new MirrorDrive(this, out, opts)
  }
}
