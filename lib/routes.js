const path = require('path')
const { MIN_VERSION, MAX_VERSION } = require('./version.js')

function registerRoutes(router) {
  router.add('@beedrive/genesis', async (payload, { tx, interrupt }) => {
    const drive = await tx.get('@beedrive/drive', {})
    if (drive) return

    if (payload.version > MAX_VERSION) interrupt({ version: payload.version })
    if (payload.version < MIN_VERSION) return

    await tx.insert('@beedrive/drive', { blobs: payload.blobs, version: payload.version })
  })

  router.add('@beedrive/put', async (payload, { tx }) => {
    const existing = await tx.get('@beedrive/files', payload)

    // the writer wrote against a version someone else has since replaced
    const conflicted = existing && payload.prevVersion !== existing.version

    if (conflicted) {
      const ext = path.extname(payload.key)
      payload.key = payload.key.replace(ext, ` (conflicted copy from ${payload.mtime})${ext}`)
    }

    await tx.insert('@beedrive/files', {
      ...payload,
      version: conflicted ? 1 : (existing?.version || 0) + 1
    })
  })

  router.add('@beedrive/del', async (payload, { tx }) => {
    const existing = await tx.get('@beedrive/files', payload)
    if (!existing) return

    // someone replaced the file after this delete was issued, so it stands
    if (payload.prevVersion !== existing.version) return

    await tx.delete('@beedrive/files', payload)
  })

  router.add('@beedrive/add-writer', async (payload, { addWriter }) => {
    await addWriter(payload.key)
  })
}

module.exports = registerRoutes
