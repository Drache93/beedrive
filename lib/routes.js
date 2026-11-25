const path = require('path')
const b4a = require('b4a')
const MIGRATIONS = require('./migrations.js')
const { MIN_VERSION } = require('./version.js')
const { INLINE_TEXT, INLINE_JSON, MAX_INLINE } = require('./valid.js')
const { isKey, isBlob, isMetadata, isContent, isWriterKey } = require('./valid.js')
const { isTextEdit, isJsonEdit, patchText, patchJson } = require('./patch.js')
const { isAdmin, otherAdmin } = require('./writers.js')

function registerRoutes(router) {
  router.add('@beedrive/genesis', async (payload, { tx, node, interrupt, maxVersion }) => {
    const drive = await tx.get('@beedrive/drive', {})
    if (drive) return

    if (payload.version > maxVersion) interrupt({ version: payload.version })
    if (payload.version < MIN_VERSION) return

    await tx.insert('@beedrive/drive', { blobs: payload.blobs, version: payload.version })
    await tx.insert('@beedrive/writers', { key: node.key, admin: true })
  })

  router.add('@beedrive/put', async (payload, { tx, node }) => {
    if (!isKey(payload.key) || !isBlob(payload.blob) || !isMetadata(payload.metadata)) return
    if (payload.blob && !payload.blobs) return
    if (!isContent(payload)) return

    const existing = await tx.get('@beedrive/files', payload)

    // the writer wrote against a version someone else has since replaced
    const conflicted = existing && payload.prevVersion !== existing.version

    if (conflicted) {
      const ext = path.extname(payload.key)
      payload.key = payload.key.replace(ext, ` (conflicted copy from ${payload.mtime})${ext}`)
    }

    await tx.insert('@beedrive/files', {
      ...payload,
      version: conflicted ? 1 : (existing?.version || 0) + 1,
      writer: node.key,
      of: conflicted ? existing.key : null
    })
  })

  // edits inline files in apply, so concurrent edits to different lines all land. All files
  // or none: an op that would grow one past the cap writes nothing
  router.add('@beedrive/patch', async (payload, { tx, node }) => {
    const valid = payload.files.every(
      ({ key, edits }) => isKey(key) && (edits.every(isTextEdit) || edits.every(isJsonEdit))
    )
    if (!valid) return

    const patched = new Map()

    for (const { key, edits } of payload.files) {
      const existing = patched.get(key) || (await tx.get('@beedrive/files', { key }))
      if (!existing) continue

      const text = b4a.toString(existing.data)
      let result = null

      if (existing.inline === INLINE_TEXT && edits.every(isTextEdit)) {
        result = patchText(text, edits)
      } else if (existing.inline === INLINE_JSON && edits.every(isJsonEdit)) {
        result = patchJson(text, edits)
      }

      if (result === null) continue

      const data = b4a.from(result)
      if (data.byteLength > MAX_INLINE) return
      if (b4a.equals(data, existing.data)) continue

      patched.set(key, {
        ...existing,
        data,
        version: existing.version + 1,
        mtime: payload.mtime,
        writer: node.key
      })
    }

    for (const record of patched.values()) await tx.insert('@beedrive/files', record)
  })

  router.add('@beedrive/del', async (payload, { tx }) => {
    if (!isKey(payload.key)) return

    const existing = await tx.get('@beedrive/files', payload)
    if (!existing) return

    // someone replaced the file after this delete was issued, so it stands
    if (payload.prevVersion !== existing.version) return

    await tx.delete('@beedrive/files', payload)
  })

  // raises the stored version, never lowers it. Admins only: an upgrade past every build
  // would stop every peer for good
  router.add('@beedrive/upgrade', async (payload, { tx, node, interrupt, maxVersion, batch }) => {
    if (!(await isAdmin(tx, node.key))) return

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

  // an admin removes any writer, and a writer itself, but never the last admin, which also
  // keeps the last writer. Judged by the view at this op, so of two admins removing each
  // other at once, the first in the linearized order wins and the second is no longer one
  router.add('@beedrive/remove-writer', async (payload, { tx, node, removeWriter }) => {
    if (!isWriterKey(payload.key)) return

    const target = await tx.get('@beedrive/writers', payload)
    if (target === null) return

    if (!b4a.equals(node.key, payload.key) && !(await isAdmin(tx, node.key))) return
    if (target.admin && !(await otherAdmin(tx, payload.key))) return

    await removeWriter(payload.key)
    await tx.delete('@beedrive/writers', payload)
  })

  // adds a writer or makes one an admin, never the reverse. Only an admin may, judged by the
  // view at this op. The writer set and its records change together, in the same op
  router.add('@beedrive/add-writer', async (payload, { tx, node, addWriter }) => {
    if (!isWriterKey(payload.key)) return
    if (!(await isAdmin(tx, node.key))) return

    const existing = await tx.get('@beedrive/writers', payload)
    if (existing && (existing.admin || !payload.admin)) return

    if (!existing) await addWriter(payload.key)
    await tx.insert('@beedrive/writers', { key: payload.key, admin: payload.admin })
  })
}

module.exports = registerRoutes
