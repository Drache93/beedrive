const ReadyResource = require('ready-resource')

module.exports = class Download extends ReadyResource {
  constructor(drive, folder, opts = {}) {
    super()

    this.drive = drive
    this.folder = folder
    this.opts = opts
    this.downloads = opts.downloads || []

    this._cancelled = new Promise((resolve) => {
      this._cancel = resolve
    })

    this.ready().catch(noop)
  }

  async _open() {
    if (this.folder === null || this.drive.closing) return

    const entry =
      this.folder && !this.folder.endsWith('/')
        ? await this.drive.entry(this.folder, this.opts)
        : null

    if (entry) return this._download(entry)

    for await (const node of this.drive.list(this.folder, this.opts)) {
      if (this.closing || this.drive.closing) return
      await this._download(node)
    }
  }

  async _download(node) {
    const blob = node.value.blob
    if (!blob || !blob.blockLength) return

    const blobs = await this.drive._entryBlobs(node)

    if (blob.blockMap) {
      const map = blobs.core.download({ start: blob.blockOffset, length: blob.blockLength })
      if (!(await this._cancellable(map))) return

      const blocks = []
      for (const block of (await blobs.getBlockMap(blob)).blocks) blocks.push(block.index)

      this.downloads.push(blobs.core.download({ blocks }))
      return
    }

    this.downloads.push(blobs.core.download({ start: blob.blockOffset, length: blob.blockLength }))
  }

  _cancellable(download) {
    return Promise.race([
      download.done().then(() => true),
      this._cancelled.then(() => {
        download.destroy()
        return false
      })
    ])
  }

  _close() {
    for (const download of this.downloads) download.destroy()
  }

  destroy() {
    this.destroyed = true
    this._cancel()
    this._backgroundDestroy()
  }

  async _backgroundDestroy() {
    try {
      await this.ready()
    } catch {
      // opening failed, nothing to tear down beyond close
    }

    await this.close()
  }

  static async diff(session, version, folder, opts) {
    const downloads = []

    for await (const { left } of session.diff(version, folder, opts)) {
      if (!left || !left.value.blob) continue

      const blobs = await session._entryBlobs(left)
      const blob = left.value.blob

      downloads.push(blobs.core.download({ start: blob.blockOffset, length: blob.blockLength }))
    }

    return new Download(session, null, { downloads })
  }

  async done() {
    await this.ready()
    await Promise.allSettled(this.downloads.map((download) => download.done()))
  }
}

function noop() {}
