const Hyperschema = require('hyperschema')
const Hyperdispatch = require('hyperdispatch')
const HyperDB = require('hyperdb/builder')

const SCHEMA_DIR = './spec/hyperschema'
const DB_DIR = './spec/hyperdb'
const DISPATCH_DIR = './spec/hyperdispatch'

const schema = Hyperschema.from(SCHEMA_DIR, { import: false })

{
  const ns = schema.namespace('beedrive')

  ns.register({
    name: 'blob',
    fields: [
      { name: 'blockOffset', type: 'uint', required: true },
      { name: 'blockLength', type: 'uint', required: true },
      { name: 'byteOffset', type: 'uint', required: true },
      { name: 'byteLength', type: 'uint', required: true },
      { name: 'blockMap', type: 'bool' }
    ]
  })

  ns.register({
    name: 'drive',
    fields: [
      { name: 'recordVersion', type: 'uint', required: true },
      { name: 'blobs', type: 'fixed32', required: true },
      { name: 'version', type: 'uint', required: true }
    ]
  })

  ns.register({
    name: 'file',
    fields: [
      { name: 'recordVersion', type: 'uint', required: true },
      { name: 'key', type: 'string', required: true },
      { name: 'executable', type: 'bool', required: true },
      { name: 'linkname', type: 'string' },
      { name: 'blobs', type: 'fixed32' },
      { name: 'blob', type: '@beedrive/blob' },
      { name: 'metadata', type: 'buffer' },
      { name: 'mtime', type: 'int' },
      { name: 'version', type: 'int' },
      { name: 'writer', type: 'fixed32' },
      { name: 'of', type: 'string' },
      { name: 'inline', type: 'uint' },
      { name: 'data', type: 'buffer' }
    ]
  })

  ns.register({
    name: 'writer',
    fields: [
      { name: 'recordVersion', type: 'uint', required: true },
      { name: 'key', type: 'fixed32', required: true },
      { name: 'admin', type: 'bool', required: true }
    ]
  })

  // requests
  ns.register({
    name: 'genesis-request',
    fields: [
      { name: 'blobs', type: 'fixed32', required: true },
      { name: 'version', type: 'uint', required: true }
    ]
  })

  ns.register({
    name: 'put-request',
    fields: [
      { name: 'key', type: 'string', required: true },
      { name: 'blobs', type: 'fixed32' },
      { name: 'blob', type: '@beedrive/blob' },
      { name: 'executable', type: 'bool' },
      { name: 'metadata', type: 'buffer' },
      { name: 'mtime', type: 'int' },
      { name: 'prevVersion', type: 'int' },
      { name: 'linkname', type: 'string' },
      { name: 'inline', type: 'uint' },
      { name: 'data', type: 'buffer' }
    ]
  })

  ns.register({
    name: 'del-request',
    fields: [
      { name: 'key', type: 'string', required: true },
      { name: 'mtime', type: 'int' },
      { name: 'prevVersion', type: 'int' }
    ]
  })

  ns.register({
    name: 'add-writer-request',
    fields: [
      { name: 'key', type: 'buffer', required: true },
      { name: 'admin', type: 'bool' }
    ]
  })

  ns.register({
    name: 'patch-edit',
    fields: [
      { name: 'anchor', type: 'string' },
      { name: 'after', type: 'bool' },
      { name: 'set', type: 'string' },
      { name: 'remove', type: 'bool' },
      { name: 'path', type: 'string' }
    ]
  })

  ns.register({
    name: 'patch-file',
    fields: [
      { name: 'key', type: 'string', required: true },
      { name: 'edits', type: '@beedrive/patch-edit', array: true, required: true }
    ]
  })

  ns.register({
    name: 'patch-request',
    fields: [
      { name: 'files', type: '@beedrive/patch-file', array: true, required: true },
      { name: 'mtime', type: 'int' }
    ]
  })

  ns.register({
    name: 'remove-writer-request',
    fields: [{ name: 'key', type: 'buffer', required: true }]
  })

  ns.register({
    name: 'upgrade-request',
    fields: [{ name: 'version', type: 'uint', required: true }]
  })

  ns.register({
    name: 'migrate-request',
    fields: [
      { name: 'from', type: 'uint', required: true },
      { name: 'to', type: 'uint', required: true }
    ]
  })
}
Hyperschema.toDisk(schema)

const db = HyperDB.from(SCHEMA_DIR, DB_DIR, { import: false })
{
  const ns = db.namespace('beedrive')

  ns.require('./spec/helpers.js')

  ns.collections.register({
    name: 'files',
    schema: '@beedrive/file',
    key: ['key'],
    versionField: 'recordVersion'
  })

  ns.collections.register({
    name: 'drive',
    schema: '@beedrive/drive',
    key: [],
    versionField: 'recordVersion'
  })

  ns.collections.register({
    name: 'writers',
    schema: '@beedrive/writer',
    key: ['key'],
    versionField: 'recordVersion'
  })

  // mapped, since an entry without a blob has no row, and not unique, since two entries can
  // share one blob
  ns.indexes.register({
    name: 'files-by-blob',
    collection: '@beedrive/files',
    unique: false,
    key: {
      type: {
        fields: [
          { name: 'blobs', type: 'fixed32' },
          { name: 'blockOffset', type: 'uint' }
        ]
      },
      map: 'blobRef'
    }
  })
}
HyperDB.toDisk(db)

const hyperdispatch = Hyperdispatch.from(SCHEMA_DIR, DISPATCH_DIR, { import: false })
{
  const ns = hyperdispatch.namespace('beedrive')

  ns.register({
    name: 'put',
    requestType: '@beedrive/put-request'
  })

  ns.register({
    name: 'add-writer',
    requestType: '@beedrive/add-writer-request'
  })

  ns.register({
    name: 'genesis',
    requestType: '@beedrive/genesis-request'
  })

  ns.register({
    name: 'del',
    requestType: '@beedrive/del-request'
  })

  ns.register({
    name: 'upgrade',
    requestType: '@beedrive/upgrade-request'
  })

  ns.register({
    name: 'migrate',
    requestType: '@beedrive/migrate-request'
  })

  ns.register({
    name: 'remove-writer',
    requestType: '@beedrive/remove-writer-request'
  })

  ns.register({
    name: 'patch',
    requestType: '@beedrive/patch-request'
  })
}
Hyperdispatch.toDisk(hyperdispatch)
