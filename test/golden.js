const test = require('brittle')
const b4a = require('b4a')
const envelope = require('../lib/envelope.js')
const db = require('../spec/hyperdb/index.js')
const dispatch = require('../spec/hyperdispatch/dispatch.json')
const golden = require('./fixtures/golden-1.json')

// byte-exact encodings of every op and record of format 1. An encoding that changes breaks
// every log and view already written, so these never change; a new op or record adds one

const KEY = b4a.alloc(32, 1)
const BLOBS = b4a.alloc(32, 2)
const WRITER = b4a.alloc(32, 3)
const MTIME = 1700000000000

const blob = { blockOffset: 3, blockLength: 2, byteOffset: 1000, byteLength: 70000 }

const ops = {
  genesis: ['@beedrive/genesis', { blobs: BLOBS, version: 1 }],
  put: [
    '@beedrive/put',
    {
      key: '/a.txt',
      blobs: BLOBS,
      blob,
      executable: true,
      metadata: b4a.from('{"a":1}'),
      mtime: MTIME,
      prevVersion: 1
    }
  ],
  symlink: ['@beedrive/put', { key: '/link', linkname: '/a.txt', mtime: MTIME }],
  'put-inline-text': ['@beedrive/put', { key: '/n.md', inline: 1, data: b4a.from('hi\nyou') }],
  'put-inline-json': ['@beedrive/put', { key: '/c.json', inline: 2, data: b4a.from('{"a":1}') }],
  del: ['@beedrive/del', { key: '/a.txt', mtime: MTIME, prevVersion: 2 }],
  'add-writer': ['@beedrive/add-writer', { key: WRITER, admin: true }],
  'remove-writer': ['@beedrive/remove-writer', { key: WRITER }],
  upgrade: ['@beedrive/upgrade', { version: 2 }],
  migrate: ['@beedrive/migrate', { from: 1, to: 2 }],
  'patch-text': [
    '@beedrive/patch',
    {
      files: [
        {
          key: '/n.md',
          edits: [
            { anchor: 'hi', set: 'hello' },
            { anchor: '^b1', after: true, set: 'inserted' },
            { anchor: 'you', remove: true }
          ]
        }
      ],
      mtime: MTIME
    }
  ],
  'patch-json': [
    '@beedrive/patch',
    {
      files: [
        {
          key: '/c.json',
          edits: [
            { path: '/a', set: '2' },
            { path: '/b', remove: true }
          ]
        }
      ],
      mtime: MTIME
    }
  ]
}

const records = {
  file: [
    '@beedrive/files',
    {
      key: '/a.txt',
      executable: true,
      blobs: BLOBS,
      blob,
      metadata: b4a.from('{"a":1}'),
      mtime: MTIME,
      version: 3,
      writer: WRITER
    }
  ],
  'file-conflicted-copy': [
    '@beedrive/files',
    { key: '/a (conflicted copy).txt', executable: false, version: 1, writer: WRITER, of: '/a.txt' }
  ],
  'file-symlink': [
    '@beedrive/files',
    { key: '/link', executable: false, linkname: '/a.txt', version: 1, writer: WRITER }
  ],
  'file-inline': [
    '@beedrive/files',
    {
      key: '/n.md',
      executable: false,
      version: 1,
      writer: WRITER,
      inline: 1,
      data: b4a.from('hi\nyou')
    }
  ],
  drive: ['@beedrive/drive', { blobs: BLOBS, version: 1 }],
  writer: ['@beedrive/writers', { key: KEY, admin: true }]
}

test('every op encodes as it always has', (t) => {
  for (const [name, [op, value]] of Object.entries(ops)) {
    const buffer = envelope.encode(op, value)

    t.is(hex(buffer), golden.ops[name], name)

    const decoded = envelope.decode(b4a.from(golden.ops[name], 'hex'))
    t.is(hex(envelope.encode(decoded.name, decoded.value)), golden.ops[name], `${name} decodes`)
  }
})

test('every op has a golden encoding', (t) => {
  const covered = new Set(Object.values(ops).map(([op]) => op))

  for (const { name } of dispatch.schema) t.ok(covered.has(name), name)
})

test('every record encodes as it always has', (t) => {
  for (const [name, [collectionName, record]] of Object.entries(records)) {
    const collection = db.resolveCollection(collectionName)
    const key = collection.encodeKey(record)
    const value = collection.encodeValue(db.versions.schema, collection.version, { ...record })

    t.is(hex(key), golden.records[name].key, `${name} key`)
    t.is(hex(value), golden.records[name].value, `${name} value`)

    const decoded = collection.reconstruct(
      db.versions.schema,
      b4a.from(golden.records[name].key, 'hex'),
      b4a.from(golden.records[name].value, 'hex')
    )
    t.is(
      hex(collection.encodeValue(db.versions.schema, collection.version, decoded)),
      golden.records[name].value,
      `${name} decodes`
    )
  }
})

test('every collection and index has a golden encoding', (t) => {
  const covered = new Set(Object.values(records).map(([collection]) => collection))

  for (const collection of db.collections) t.ok(covered.has(collection.name), collection.name)
  for (const index of db.indexes) t.ok(golden.indexes[index.name.split('/')[1]], index.name)
})

test('the blob index encodes as it always has', (t) => {
  const index = db.resolveIndex('@beedrive/files-by-blob')
  const keys = index.encodeIndexKeys(records.file[1], null).map(hex)

  t.alike(keys, golden.indexes['files-by-blob'])
  t.alike(index.encodeIndexKeys(records['file-symlink'][1], null), [], 'no blob, no row')
})

function hex(buffer) {
  return b4a.toString(buffer, 'hex')
}
