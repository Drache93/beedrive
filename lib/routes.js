const path = require('path')
const MIGRATIONS = require('./migrations.js')
const { MIN_VERSION } = require('./version.js')
const { isKey, isBlob, isMetadata, isWriterKey } = require('./valid.js')

function registerRoutes(router) {
  router.add('@beedrive/genesis', async (payload, { tx, node, interrupt, maxVersion }) => {
    const drive = await tx.get('@beedrive/drive', {})
    if (drive) return

    if (payload.version > maxVersion) interrupt({ version: payload.version })
    if (payload.version < MIN_VERSION) return

    await tx.insert('@beedrive/drive', { blobs: payload.blobs, version: payload.version })
    await tx.insert('@beedrive/writers', { key: node.key, admin: true })
  })

  router.add('@beedrive/put', async (payload, { tx }) => {
    if (!isKey(payload.key) || !isBlob(payload.blob) || !isMetadata(payload.metadata)) return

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
    if (!isKey(payload.key)) return

    const existing = await tx.get('@beedrive/files', payload)
    if (!existing) return

    // someone replaced the file after this delete was issued, so it stands
    if (payload.prevVersion !== existing.version) return

    await tx.delete('@beedrive/files', payload)
  })

  // raises the stored version, never lowers it
  router.add('@beedrive/upgrade', async (payload, { tx, interrupt, maxVersion, batch }) => {
    const drive = await tx.get('@beedrive/drive', {})

    if (payload.version > maxVersion) interrupt({ version: payload.version })
    if (payload.version <= drive.version) return

    batch.upgrade = { from: drive.version, to: payload.version }

    await tx.insert('@beedrive/drive', { ...drive, version: payload.version })
  })

  // runs the rewrites the upgrade earlier in this batch needs, with from read from state
  router.add('@beedrive/migrate', async (payload, { tx, batch }) => {
    const upgrade = batch.upgrade
    if (!upgrade || upgrade.from !== payload.from || upgrade.to !== payload.to) return

    for (const migration of MIGRATIONS) {
      if (upgrade.from < migration.version && upgrade.to >= migration.version) {
        await migration.run(tx)
      }
    }
  })

  // the writer set and its records change together, in the same op
  router.add('@beedrive/add-writer', async (payload, { tx, addWriter }) => {
    if (!isWriterKey(payload.key)) return

    await addWriter(payload.key)

    if (await tx.get('@beedrive/writers', payload)) return
    await tx.insert('@beedrive/writers', { key: payload.key, admin: false })
  })
}

module.exports = registerRoutes
