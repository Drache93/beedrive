const b4a = require('b4a')
const { std } = require('./paths.js')

// checks on op fields a remote writer controls, true when apply can use them as they are

const INLINE_TEXT = 1
const INLINE_JSON = 2
const MAX_INLINE = 64 * 1024

function isKey(key) {
  try {
    return std(key, false) === key
  } catch {
    return false
  }
}

function isBlob(blob) {
  if (blob === null) return true

  const { blockOffset, blockLength, byteOffset, byteLength } = blob

  return [
    blockOffset,
    blockLength,
    byteOffset,
    byteLength,
    blockOffset + blockLength,
    byteOffset + byteLength
  ].every(Number.isSafeInteger)
}

function isMetadata(metadata) {
  if (metadata === null) return true

  try {
    JSON.parse(b4a.toString(metadata))
    return true
  } catch {
    return false
  }
}

// an inline file holds its bytes in its record, so it has no blob and is no symlink
function isContent({ inline, data, blob, blobs, linkname }) {
  if (!inline) return data === null
  if (inline !== INLINE_TEXT && inline !== INLINE_JSON) return false
  if (data === null || data.byteLength > MAX_INLINE || blob || blobs || linkname) return false

  return inline === INLINE_TEXT || isJSON(b4a.toString(data))
}

function isJSON(text) {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

function isWriterKey(key) {
  return key.byteLength === 32
}

module.exports = {
  INLINE_TEXT,
  INLINE_JSON,
  MAX_INLINE,
  isKey,
  isBlob,
  isMetadata,
  isContent,
  isJSON,
  isWriterKey
}
