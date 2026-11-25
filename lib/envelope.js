const c = require('compact-encoding')
const b4a = require('b4a')
const dispatch = require('../spec/hyperdispatch/index.js')

// every op is `uint format` followed by the hyperdispatch message
const FORMAT = 1

const PREFIX = c.encode(c.uint, FORMAT)

function encode(name, value) {
  return b4a.concat([PREFIX, dispatch.encode(name, value)])
}

// null for anything that is not a well formed op of this format. Bytes from a remote writer
// are hostile, so a decode failure is an invalid op, never a crash. A newer format is invalid
// too: it is only ever written after an upgrade to a version that has it, and this build
// interrupts at that upgrade, so anything newer before it is garbage, not a newer peer
function decode(buffer) {
  const state = { start: 0, end: buffer.byteLength, buffer }

  try {
    if (c.uint.decode(state) !== FORMAT) return null

    return dispatch.decode(buffer.subarray(state.start))
  } catch {
    return null
  }
}

module.exports = { FORMAT, encode, decode }
