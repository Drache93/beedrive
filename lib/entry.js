const unixPathResolve = require('unix-path-resolve')
const { BLOCK_NOT_AVAILABLE } = require('hypercore-errors')
const b4a = require('b4a')

const INLINE_TYPES = [null, 'text', 'json']

function toNode(record) {
  if (!record) return null

  return {
    seq: record.version,
    key: record.key,
    value: {
      executable: record.executable,
      linkname: record.linkname,
      blob: record.inline ? inlineBlob(record.data) : record.blob,
      blobs: record.blobs,
      metadata: decodeMetadata(record.metadata),
      writer: record.writer,
      of: record.of,
      inline: record.inline ? { type: INLINE_TYPES[record.inline], data: record.data } : null
    }
  }
}

// an inline file has no blob, but reports its size the way one does so readers that size
// a file by its blob, like mirror-drive, treat both alike. It holds no blocks
function inlineBlob(data) {
  return { blockOffset: 0, blockLength: 0, byteOffset: 0, byteLength: data.byteLength }
}

function encodeMetadata(metadata) {
  return metadata === null || metadata === undefined ? null : b4a.from(JSON.stringify(metadata))
}

function decodeMetadata(metadata) {
  return metadata === null ? null : JSON.parse(b4a.toString(metadata))
}

async function follow(session, name, opts) {
  for (let i = 0; i < 16; i++) {
    const node = await session._entry(name, opts)
    if (!node || !node.value.linkname) return node

    name = unixPathResolve(node.key, node.value.linkname)
  }

  throw new Error('Recursive symlink')
}

async function read(session, name, opts) {
  const node = await session.entry(name, opts)
  if (node?.value.inline) return node.value.inline.data
  if (!node?.value.blob) return null

  const blobs = await session._entryBlobs(node)
  const res = await blobs.get(node.value.blob, opts)

  if (res === null) throw BLOCK_NOT_AVAILABLE()
  return res
}

function sameBlob(a, b) {
  if (!a.blob || !b.blob) return false

  return (
    a.blob.blockOffset === b.blob.blockOffset &&
    a.blob.blockLength === b.blob.blockLength &&
    sameCore(a.blobs, b.blobs)
  )
}

function sameCore(a, b) {
  if (!a || !b) return !a && !b

  return b4a.equals(a, b)
}

async function has(session, name) {
  if (!session.opened) await session.ready()

  const node = !name || name.endsWith('/') ? null : await session.entry(name)

  if (node) return node.value.blob ? hasEntry(session, node) : false

  let folder = false

  for await (const entry of session.list(name)) {
    if (session.closing) return false

    folder = true
    if (!entry.value.blob) continue
    if (!(await hasEntry(session, entry))) return false
  }

  return folder
}

async function hasEntry(session, node) {
  if (node.value.inline) return true

  const blob = node.value.blob
  const blobs = await session._entryBlobs(node)

  const held = await blobs.core.has(blob.blockOffset, blob.blockOffset + blob.blockLength)
  if (!held || !blob.blockMap) return held

  for (const block of (await blobs.getBlockMap(blob)).blocks) {
    if (!(await blobs.core.has(block.index))) return false
  }

  return true
}

module.exports = {
  INLINE_TYPES,
  inlineBlob,
  toNode,
  encodeMetadata,
  decodeMetadata,
  follow,
  read,
  sameBlob,
  has,
  hasEntry
}
