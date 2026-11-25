const c = require('compact-encoding')
const b4a = require('b4a')
const dispatch = require('../spec/hyperdispatch/index.js')

// every op is `uint format` followed by the hyperdispatch message
const FORMAT = 1

const PREFIX = c.encode(c.uint, FORMAT)

function encode(name, value) {
  return b4a.concat([PREFIX, dispatch.encode(name, value)])
}

function decode(buffer) {
  const state = { start: 0, end: buffer.byteLength, buffer }
  const format = c.uint.decode(state)

  return { format, message: buffer.subarray(state.start) }
}

module.exports = { FORMAT, encode, decode }
