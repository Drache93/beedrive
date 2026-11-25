const b4a = require('b4a')
const { std } = require('./paths.js')

// checks on op fields a remote writer controls, true when apply can use them as they are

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

function isWriterKey(key) {
  return key.byteLength === 32
}

module.exports = { isKey, isBlob, isMetadata, isWriterKey }
