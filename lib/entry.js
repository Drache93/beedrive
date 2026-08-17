const unixPathResolve = require('unix-path-resolve')
const { BLOCK_NOT_AVAILABLE } = require('hypercore-errors')
const b4a = require('b4a')

function toNode(record) {
  if (!record) return null

  return {
    seq: record.version,
    key: record.key,
    value: {
      executable: record.executable,
      linkname: record.linkname,
      blob: record.blob,
      blobs: record.blobs,
      metadata: decodeMetadata(record.metadata)
    }
  }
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

module.exports = { toNode, encodeMetadata, decodeMetadata, follow, read, sameBlob }
