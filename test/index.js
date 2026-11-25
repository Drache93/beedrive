const test = require('brittle')
const tmp = require('test-tmp')

const Corestore = require('corestore')
const Localdrive = require('localdrive')
const b4a = require('b4a')
const c = require('compact-encoding')
const Beedrive = require('..')
const envelope = require('../lib/envelope.js')
const createTestnet = require('hyperdht/testnet')
const { replicate, sync, replicateAndSync, swarm } = require('./helpers')

test('genesis registers the drive content core', async (t) => {
  const bee = await create(t)

  const blobs = await bee.getBlobs()

  t.alike(bee.contentKey, blobs.core.key)
  t.alike(await bee.view.db.findOne('@beedrive/drive', {}), {
    recordVersion: 1,
    blobs: bee.contentKey,
    version: 1
  })
})

test('genesis stores the version the drive was created at', async (t) => {
  const bee = await create(t, { version: 1 })
  const reader = await create(t, { key: bee.key })

  t.is(await bee.getFormatVersion(), 1)

  await replicateAndSync(bee.auto, reader.auto)

  t.is(await reader.getFormatVersion(), 1)
})

test('a genesis at a version this build does not know interrupts', async (t) => {
  const bee = await create(t, { version: 2 })

  t.alike(bee.auto.interrupted, { version: 2 })
  t.is(await bee.getFormatVersion(), 0)
})

test('reader resolves the content core from genesis', async (t) => {
  const bee = await create(t)
  const reader = await create(t, { key: bee.key })

  await replicateAndSync(bee.auto, reader.auto)

  const blobs = await reader.getBlobs()

  t.alike(blobs.core.key, bee.contentKey)
})

test('read a blob written by another writer', async (t) => {
  const bee = await create(t)
  const bee2 = await create(t, { key: bee.key })

  await bee.addWriter(bee2.localKey)
  await replicateAndSync(bee.auto, bee2.auto)

  await bee2.put('/from-bee2.txt', b4a.from('hello from bee2', 'utf-8'))

  const done = replicate(bee.auto, bee2.auto)
  t.teardown(done)

  await sync(bee.auto, bee2.auto)

  const entry = await bee.entry('/from-bee2.txt')
  t.alike(entry.value.blobs, bee2.local.core.key)
  t.unlike(entry.value.blobs, bee.contentKey)

  const blob = await bee.get('/from-bee2.txt')
  t.is(b4a.toString(blob, 'utf-8'), 'hello from bee2')
})

test('blobs live outside the ops', async (t) => {
  const bee = await create(t)

  const blob = b4a.alloc(3 * 64 * 1024, 'x')
  await bee.put('/big.bin', blob)

  t.is(bee.blobs.core.length, 3)
  t.is(b4a.toString(await bee.get('/big.bin'), 'utf-8'), b4a.toString(blob, 'utf-8'))

  const entry = await bee.entry('/big.bin')
  t.is(entry.value.blob.blockOffset, 0)
  t.is(entry.value.blob.blockLength, 3)
  t.is(entry.value.blob.byteLength, blob.byteLength)
})

test('put new file', async (t) => {
  const bee = await create(t)

  await bee.put('/hello.txt', b4a.from('hello world', 'utf-8'))

  const blob = await bee.get('/hello.txt')
  t.is(b4a.toString(blob, 'utf-8'), 'hello world')
})

test('replace file', async (t) => {
  const bee = await create(t)

  {
    await bee.put('/hello.txt', b4a.from('hello world', 'utf-8'))

    const blob = await bee.get('/hello.txt')
    t.is(b4a.toString(blob, 'utf-8'), 'hello world')
  }

  {
    await bee.put('/hello.txt', b4a.from('hello world again', 'utf-8'))

    const blob = await bee.get('/hello.txt')
    t.is(b4a.toString(blob, 'utf-8'), 'hello world again')
  }
})

test('conflict', async (t) => {
  const bee = await create(t)
  const bee2 = await create(t, { key: bee.key })

  await bee.addWriter(bee2.localKey)
  await replicateAndSync(bee.auto, bee2.auto)

  await bee.put('/hello.txt', b4a.from('hello from bee1', 'utf-8'))
  await bee2.put('/hello.txt', b4a.from('hello from bee2', 'utf-8'))

  await replicateAndSync(bee.auto, bee2.auto)

  const files = []
  for await (const res of bee.list()) {
    files.push(res)
  }

  t.ok(files[0].key.startsWith('/hello (conflicted copy from'))
  t.is(files[1].key, '/hello.txt')
})

test('list a folder', async (t) => {
  const bee = await create(t)

  await bee.put('/dir/hello.txt', b4a.from('hello from bee1', 'utf-8'))
  await bee.put('/cat.txt', b4a.from('cat', 'utf-8'))

  const files = []
  for await (const res of bee.list('/dir')) {
    files.push(res)
  }

  t.is(files.length, 1)
  t.is(files[0].key, '/dir/hello.txt')

  const all = []
  for await (const res of bee.list()) {
    all.push(res.key)
  }

  t.alike(all, ['/cat.txt', '/dir/hello.txt'])
})

test('write stream and byte range read stream', async (t) => {
  const bee = await create(t)

  const ws = bee.createWriteStream('/stream.txt', { executable: true })
  ws.write(b4a.from('hello '))
  ws.write(b4a.from('world'))
  await new Promise((resolve, reject) => {
    ws.on('error', reject)
    ws.on('close', resolve)
    ws.end()
  })

  const entry = await bee.entry('/stream.txt')
  t.is(entry.value.executable, true)
  t.is(entry.value.blob.byteLength, 11)

  const chunks = []
  for await (const chunk of bee.createReadStream('/stream.txt', { start: 6, length: 5 })) {
    chunks.push(chunk)
  }

  t.is(b4a.toString(b4a.concat(chunks), 'utf-8'), 'world')
})

test('symlink, follow and del', async (t) => {
  const bee = await create(t)

  await bee.put('/hello.txt', b4a.from('hello world', 'utf-8'))
  await bee.symlink('/link.txt', '/hello.txt')

  const link = await bee.entry('/link.txt')
  t.is(link.value.linkname, '/hello.txt')
  t.is(link.value.blob, null)

  const followed = await bee.entry('/link.txt', { follow: true })
  t.is(followed.key, '/hello.txt')
  t.is(b4a.toString(await bee.get('/link.txt', { follow: true }), 'utf-8'), 'hello world')

  t.is(await bee.exists('/hello.txt'), true)
  await bee.del('/hello.txt')
  t.is(await bee.exists('/hello.txt'), false)
  t.is(await bee.get('/hello.txt'), null)
})

test('metadata round trips as json', async (t) => {
  const bee = await create(t)

  await bee.put('/hello.txt', b4a.from('hello world', 'utf-8'), {
    metadata: { some: 'value', nested: [1, 2] }
  })

  const entry = await bee.entry('/hello.txt')
  t.alike(entry.value.metadata, { some: 'value', nested: [1, 2] })
})

test('mirror a localdrive in and back out', async (t) => {
  const bee = await create(t)
  const src = new Localdrive(await tmp())
  const dst = new Localdrive(await tmp())

  t.teardown(() => Promise.all([src.close(), dst.close()]))

  await src.put('/hello.txt', b4a.from('hello world', 'utf-8'))
  await src.put('/dir/big.bin', b4a.alloc(3 * 64 * 1024, 'x'))
  await src.put('/dir/exec.sh', b4a.from('#!/bin/sh\n', 'utf-8'), { executable: true })
  await src.symlink('/link.txt', '/hello.txt')

  const into = src.mirror(bee)
  await into.done()
  t.is(into.count.add, 4)

  t.is(b4a.toString(await bee.get('/hello.txt'), 'utf-8'), 'hello world')
  t.is((await bee.entry('/dir/exec.sh')).value.executable, true)
  t.is((await bee.entry('/link.txt')).value.linkname, '/hello.txt')

  const out = bee.mirror(dst)
  await out.done()
  t.is(out.count.add, 4)

  t.is(b4a.toString(await dst.get('/dir/big.bin'), 'utf-8').length, 3 * 64 * 1024)

  const again = bee.mirror(dst)
  await again.done()
  t.is(again.count.add, 0)
  t.is(again.count.change, 0)
})

test('readdir is shallow', async (t) => {
  const bee = await create(t)

  await bee.put('/cat.txt', b4a.from('cat'))
  await bee.put('/dir/hello.txt', b4a.from('hello'))
  await bee.put('/dir/sub/deep.txt', b4a.from('deep'))
  await bee.put('/dir/sub/deeper/deepest.txt', b4a.from('deepest'))
  await bee.put('/zed.txt', b4a.from('zed'))

  t.alike(await collect(bee.readdir('/')), ['cat.txt', 'dir', 'zed.txt'])
  t.alike(await collect(bee.readdir('/dir')), ['hello.txt', 'sub'])
  t.alike(await collect(bee.readdir('/dir/sub')), ['deep.txt', 'deeper'])
  t.alike(await collect(bee.readdir('/nope')), [])
})

test('list non recursive', async (t) => {
  const bee = await create(t)

  await bee.put('/dir/hello.txt', b4a.from('hello'))
  await bee.put('/dir/sub/deep.txt', b4a.from('deep'))

  const shallow = await collect(bee.list('/dir', { recursive: false }))
  t.alike(
    shallow.map((node) => node.key),
    ['/dir/hello.txt', '/dir/sub/deep.txt']
  )

  const deep = await collect(bee.list('/dir'))
  t.alike(
    deep.map((node) => node.key),
    ['/dir/hello.txt', '/dir/sub/deep.txt']
  )
})

test('list ignores', async (t) => {
  const bee = await create(t)

  await bee.put('/keep.txt', b4a.from('keep'))
  await bee.put('/skip/a.txt', b4a.from('a'))

  const files = await collect(bee.list('/', { ignore: '/skip' }))
  t.alike(
    files.map((node) => node.key),
    ['/keep.txt']
  )
})

test('batch commits as one patch', async (t) => {
  const bee = await create(t)

  const batch = bee.batch()

  await batch.put('/a.txt', b4a.from('a'))
  await batch.put('/b.txt', b4a.from('b'))
  await batch.symlink('/link.txt', '/a.txt')

  t.is(await bee.entry('/a.txt'), null)
  t.alike((await batch.entry('/a.txt')).value.blob.byteLength, 1)

  const before = bee.auto.local.length
  await batch.flush()

  // one array append, so all three ops are framed as a single batch
  t.is(bee.auto.local.length, before + 3)
  t.is(b4a.toString(await bee.get('/a.txt'), 'utf-8'), 'a')
  t.is(b4a.toString(await bee.get('/b.txt'), 'utf-8'), 'b')
  t.is((await bee.entry('/link.txt')).value.linkname, '/a.txt')
})

test('batch deletes and reads back through the overlay', async (t) => {
  const bee = await create(t)

  await bee.put('/a.txt', b4a.from('a'))

  const batch = bee.batch()
  await batch.del('/a.txt')

  t.is(await batch.entry('/a.txt'), null)
  t.is(await batch.exists('/a.txt'), false)
  t.is(await bee.exists('/a.txt'), true)

  await batch.flush()
  t.is(await bee.exists('/a.txt'), false)
})

test('mirror through a batch', async (t) => {
  const bee = await create(t)
  const src = new Localdrive(await tmp())

  t.teardown(() => src.close())

  await src.put('/hello.txt', b4a.from('hello world', 'utf-8'))
  await src.put('/dir/big.bin', b4a.alloc(3 * 64 * 1024, 'x'))

  const mirror = src.mirror(bee, { batch: true })
  await mirror.done()

  t.is(mirror.count.add, 2)
  t.is(b4a.toString(await bee.get('/hello.txt'), 'utf-8'), 'hello world')
  t.is((await bee.entry('/dir/big.bin')).value.blob.byteLength, 3 * 64 * 1024)
})

test('a delete loses to a concurrent replace', async (t) => {
  const bee = await create(t)
  const bee2 = await create(t, { key: bee.key })

  await bee.addWriter(bee2.localKey)
  await replicateAndSync(bee.auto, bee2.auto)

  await bee.put('/hello.txt', b4a.from('first', 'utf-8'))
  await replicateAndSync(bee.auto, bee2.auto)

  await bee.del('/hello.txt')
  await bee2.put('/hello.txt', b4a.from('second', 'utf-8'))

  await replicateAndSync(bee.auto, bee2.auto)

  t.is(await bee.exists('/hello.txt'), true)
  t.alike((await bee.entry('/hello.txt')).value.blobs, bee2.local.core.key)

  // bee2 owns that blob, so it can read it without replicating
  t.is(b4a.toString(await bee2.get('/hello.txt'), 'utf-8'), 'second')
})

test('a delete applies when nothing else wrote', async (t) => {
  const bee = await create(t)
  const bee2 = await create(t, { key: bee.key })

  await bee.addWriter(bee2.localKey)
  await bee.put('/hello.txt', b4a.from('first', 'utf-8'))
  await replicateAndSync(bee.auto, bee2.auto)

  await bee2.del('/hello.txt')
  await replicateAndSync(bee.auto, bee2.auto)

  t.is(await bee.exists('/hello.txt'), false)
})

test('download and has', async (t) => {
  const bee = await create(t)
  const reader = await create(t, { key: bee.key })

  await bee.put('/dir/big.bin', b4a.alloc(3 * 64 * 1024, 'x'))
  await bee.put('/dir/small.txt', b4a.from('small', 'utf-8'))

  const done = replicate(bee.auto, reader.auto)
  await sync(bee.auto, reader.auto)

  t.is(await reader.has('/dir/big.bin'), false)
  t.is(await reader.has('/dir'), false)
  t.is(await reader.has('/nope.txt'), false)

  await reader.download('/dir').done()

  t.is(await reader.has('/dir/big.bin'), true)
  t.is(await reader.has('/dir'), true)

  await done()

  // offline now, so this only works because download pulled the blocks
  t.is((await reader.get('/dir/big.bin')).byteLength, 3 * 64 * 1024)
})

test('replacing a file clears the old blob on update', async (t) => {
  const bee = await create(t)

  await bee.put('/big.bin', b4a.alloc(3 * 64 * 1024, 'x'))
  t.is(await bee.local.core.has(0, 3), true)

  await bee.put('/big.bin', b4a.alloc(2 * 64 * 1024, 'y'))
  await bee.reclaim()

  t.is(bee.local.core.length, 5)
  t.is(await bee.local.core.has(0, 3), false)
  t.is(await bee.has('/big.bin'), true)
  t.is((await bee.get('/big.bin')).byteLength, 2 * 64 * 1024)

  // nothing left for the sweep to find
  t.is((await bee.gc()).blocks, 0)
})

test('deleting a file clears its blob on update', async (t) => {
  const bee = await create(t)

  await bee.put('/big.bin', b4a.alloc(2 * 64 * 1024, 'x'))
  await bee.del('/big.bin')
  await bee.reclaim()

  t.is(await bee.local.core.has(0, 2), false)
  t.is((await bee.gc()).blocks, 0)
})

test('a metadata only rewrite keeps the blob', async (t) => {
  const bee = await create(t)

  await bee.put('/hello.txt', b4a.from('hello world', 'utf-8'))

  const entry = await bee.entry('/hello.txt')
  await bee.putEntry('/hello.txt', { blob: entry.value.blob, metadata: { tagged: true } })

  t.is(b4a.toString(await bee.get('/hello.txt'), 'utf-8'), 'hello world')
  t.alike((await bee.entry('/hello.txt')).value.metadata, { tagged: true })
})

test('a losing conflicted copy keeps both blobs', async (t) => {
  const bee = await create(t)
  const bee2 = await create(t, { key: bee.key })

  await bee.addWriter(bee2.localKey)
  await replicateAndSync(bee.auto, bee2.auto)

  await bee.put('/hello.txt', b4a.from('from bee', 'utf-8'))
  await bee2.put('/hello.txt', b4a.from('from bee2', 'utf-8'))

  await replicateAndSync(bee.auto, bee2.auto)

  const files = await collect(bee.list())
  t.is(files.length, 2)

  for (const file of files) {
    t.ok(file.value.blob)
  }

  // bee keeps its own blocks either way, nothing was superseded
  t.is(await bee.local.core.has(0, 1), true)
})

test('the update hook clears another writer blob we had downloaded', async (t) => {
  const bee = await create(t)
  const bee2 = await create(t, { key: bee.key })

  await bee.addWriter(bee2.localKey)
  await replicateAndSync(bee.auto, bee2.auto)

  await bee.put('/big.bin', b4a.alloc(2 * 64 * 1024, 'x'))

  const done = replicate(bee.auto, bee2.auto)
  await sync(bee.auto, bee2.auto)

  await bee2.download('/').done()
  t.is(await bee2.has('/big.bin'), true)

  // bee2 replaces it, so bee's blocks are superseded and bee2 drops its copy
  await bee2.put('/big.bin', b4a.alloc(1 * 64 * 1024, 'y'))
  await sync(bee.auto, bee2.auto)

  t.is(await bee.local.core.has(0, 2), true)
  t.is(await bee2._getBlobs(bee.local.core.key).core.has(0, 2), false)

  await done()
})

test('gc reclaims a blob no entry points at', async (t) => {
  const bee = await create(t)

  await bee.put('/keep.bin', b4a.alloc(64 * 1024, 'k'))

  // what an aborted write stream or a losing conflicted copy leaves behind
  await bee.local.put(b4a.alloc(2 * 64 * 1024, 'x'))

  t.is((await bee.gc()).blocks, 2)
  t.is(await bee.has('/keep.bin'), true)
  t.is((await bee.gc()).blocks, 0)
})

test('gc leaves the local core alone mid write', async (t) => {
  const bee = await create(t)

  await bee.local.put(b4a.alloc(64 * 1024, 'x'))

  const ws = bee.createWriteStream('/other.bin')
  ws.write(b4a.alloc(64 * 1024, 'z'))

  t.is((await bee.gc()).blocks, 0)

  await new Promise((resolve, reject) => {
    ws.on('error', reject)
    ws.on('close', resolve)
    ws.end()
  })

  t.is((await bee.gc()).blocks, 1)
})

test('replicate over a testnet swarm', async (t) => {
  const testnet = await createTestnet(3, t)

  const bee = await create(t)
  const bee2 = await create(t, { key: bee.key })

  await bee.addWriter(bee2.localKey)

  const server = swarm(t, testnet, bee)
  const client = swarm(t, testnet, bee2)

  server.join(bee.discoveryKey, { server: true, client: false })
  await server.flush()

  client.join(bee.discoveryKey, { server: false, client: true })
  await client.flush()

  await sync(bee.auto, bee2.auto)

  await bee.put('/from-bee.txt', b4a.from('hello from bee', 'utf-8'))
  await bee2.put('/from-bee2.txt', b4a.from('hello from bee2', 'utf-8'))

  await sync(bee.auto, bee2.auto)

  t.is(b4a.toString(await bee2.get('/from-bee.txt'), 'utf-8'), 'hello from bee')
  t.is(b4a.toString(await bee.get('/from-bee2.txt'), 'utf-8'), 'hello from bee2')
})

test('version is a view head', async (t) => {
  const bee = await create(t)

  const empty = bee.version
  t.ok(empty.key)
  t.ok(empty.length > 0) // genesis

  await bee.put('/hello.txt', b4a.from('hello world', 'utf-8'))

  const after = bee.version
  t.alike(after.key, empty.key)
  t.ok(after.length > empty.length)
})

test('checkout reads the drive as it was', async (t) => {
  const bee = await create(t)

  await bee.put('/hello.txt', b4a.from('first', 'utf-8'))

  const version = bee.version

  await bee.put('/hello.txt', b4a.from('second', 'utf-8'))
  await bee.put('/later.txt', b4a.from('later', 'utf-8'))
  await bee.del('/hello.txt')

  t.is(await bee.exists('/hello.txt'), false)

  const old = bee.checkout(version)
  t.teardown(() => old.close())

  t.is(await old.exists('/later.txt'), false)
  t.is((await old.entry('/hello.txt')).value.blob.byteLength, 5)
  t.alike(await collect(old.list('/')), await collect(old.list('/')))
  t.alike(
    (await collect(old.list('/'))).map((node) => node.key),
    ['/hello.txt']
  )

  // the blob was superseded, but a sole writer clears it, so only the entry survives
  await bee.reclaim()
  t.is(await old.has('/hello.txt'), false)
})

test('checkout keeps reading a blob it still holds', async (t) => {
  const bee = await create(t)

  await bee.put('/hello.txt', b4a.from('first', 'utf-8'))
  await bee.put('/other.txt', b4a.from('other', 'utf-8'))

  const version = bee.version
  const old = bee.checkout(version)
  t.teardown(() => old.close())

  await bee.put('/third.txt', b4a.from('third', 'utf-8'))

  t.is(b4a.toString(await old.get('/hello.txt'), 'utf-8'), 'first')
  t.is(await old.exists('/third.txt'), false)
  t.is(await bee.exists('/third.txt'), true)
})

test('diff between two versions', async (t) => {
  const bee = await create(t)

  await bee.put('/keep.txt', b4a.from('keep', 'utf-8'))
  await bee.put('/replaced.txt', b4a.from('before', 'utf-8'))
  await bee.put('/removed.txt', b4a.from('removed', 'utf-8'))

  const version = bee.version

  await bee.put('/added.txt', b4a.from('added', 'utf-8'))
  await bee.put('/replaced.txt', b4a.from('after', 'utf-8'))
  await bee.del('/removed.txt')

  const changed = {}
  for await (const { left, right } of bee.diff(version)) {
    changed[left ? left.key : right.key] = [left && left.key, right && right.key]
  }

  t.alike(changed['/added.txt'], ['/added.txt', null])
  t.alike(changed['/replaced.txt'], ['/replaced.txt', '/replaced.txt'])
  t.alike(changed['/removed.txt'], [null, '/removed.txt'])
  t.absent(changed['/keep.txt'])
})

test('diff scoped to a folder', async (t) => {
  const bee = await create(t)

  await bee.put('/dir/a.txt', b4a.from('a', 'utf-8'))

  const version = bee.version

  await bee.put('/dir/b.txt', b4a.from('b', 'utf-8'))
  await bee.put('/outside.txt', b4a.from('outside', 'utf-8'))

  const keys = []
  for await (const { left } of bee.diff(version, '/dir')) keys.push(left.key)

  t.alike(keys, ['/dir/b.txt'])
})

test('downloadDiff pulls what changed', async (t) => {
  const bee = await create(t)
  const reader = await create(t, { key: bee.key })

  await bee.put('/before.bin', b4a.alloc(64 * 1024, 'x'))

  const done = replicate(bee.auto, reader.auto)
  await sync(bee.auto, reader.auto)

  const version = reader.version

  await bee.put('/after.bin', b4a.alloc(2 * 64 * 1024, 'y'))
  await sync(bee.auto, reader.auto)

  await (await reader.downloadDiff(version)).done()

  t.is(await reader.has('/after.bin'), true)
  t.is(await reader.has('/before.bin'), false)

  await done()
})

test('encrypted drive reads blobs across writers', async (t) => {
  const encryptionKey = b4a.alloc(32, 7)

  const bee = await create(t, { encryptionKey })
  const bee2 = await create(t, { key: bee.key, encryptionKey })

  await bee.addWriter(bee2.localKey)
  await replicateAndSync(bee.auto, bee2.auto)

  await bee.put('/from-bee.txt', b4a.from('secret from bee', 'utf-8'))
  await bee2.put('/from-bee2.txt', b4a.from('secret from bee2', 'utf-8'))

  const done = replicate(bee.auto, bee2.auto)
  t.teardown(done)

  await sync(bee.auto, bee2.auto)

  t.is(b4a.toString(await bee2.get('/from-bee.txt'), 'utf-8'), 'secret from bee')
  t.is(b4a.toString(await bee.get('/from-bee2.txt'), 'utf-8'), 'secret from bee2')
})

test('every op but genesis belongs to a feature, and feature ids are unique', (t) => {
  const { FEATURES, OPS, supports, MIN_VERSION } = require('../lib/version.js')
  const dispatch = require('../spec/hyperdispatch/dispatch.json')

  for (const { name } of dispatch.schema) {
    if (name === '@beedrive/genesis') continue
    t.ok(OPS[name], name)
    t.ok(supports(MIN_VERSION, OPS[name]), `${name} is in format version ${MIN_VERSION}`)
  }

  const ids = Object.values(FEATURES).map((feature) => feature.id)
  t.is(new Set(ids).size, ids.length)
})

test('upgrade raises the stored version on every peer and never lowers it', async (t) => {
  const bee = await create(t, {}, NewerVersionDrive)
  const bee2 = await create(t, { key: bee.key }, NewerVersionDrive)

  await bee.addWriter(bee2.localKey, { admin: true })
  await replicateAndSync(bee.auto, bee2.auto)

  await bee2.upgrade(2)
  await replicateAndSync(bee.auto, bee2.auto)

  t.is(await bee.getFormatVersion(), 2)
  t.is(await bee2.getFormatVersion(), 2)

  await bee.auto.append(envelope.encode('@beedrive/upgrade', { version: 1 }))
  await bee.upgrade(1)
  await replicateAndSync(bee.auto, bee2.auto)

  t.is(await bee.getFormatVersion(), 2)
  t.is(await bee2.getFormatVersion(), 2)
})

test('upgrade refuses a version this build does not know', async (t) => {
  const bee = await create(t)

  await t.exception(bee.upgrade(2), /UNSUPPORTED/)
  t.is(await bee.getFormatVersion(), 1)
})

test('an upgrade past this build interrupts apply', async (t) => {
  const bee = await create(t)
  const newer = await create(t, { key: bee.key }, NewerVersionDrive)

  await bee.addWriter(newer.localKey, { admin: true })
  await replicateAndSync(bee.auto, newer.auto)

  const done = replicate(bee.auto, newer.auto)
  t.teardown(done)

  const interrupted = new Promise((resolve) => bee.auto.once('interrupt', resolve))

  await newer.upgrade(2)

  t.alike(await interrupted, { version: 2 })
  t.is(await bee.getFormatVersion(), 1)
})

test('migrate runs the steps of an upgrade in its own batch, on every peer', async (t) => {
  const MIGRATIONS = require('../lib/migrations.js')

  MIGRATIONS.push({
    version: 2,
    run: (tx) => tx.insert('@beedrive/files', { key: '/migrated', executable: false })
  })
  t.teardown(() => MIGRATIONS.pop())

  const bee = await create(t, {}, NewerVersionDrive)
  const bee2 = await create(t, { key: bee.key }, NewerVersionDrive)

  await bee.addWriter(bee2.localKey, { admin: true })
  await replicateAndSync(bee.auto, bee2.auto)

  // a migrate with no upgrade before it in its batch is skipped
  await bee.auto.append(envelope.encode('@beedrive/migrate', { from: 1, to: 2 }))
  t.is(await bee.exists('/migrated'), false)

  await bee2.upgrade(2)
  await replicateAndSync(bee.auto, bee2.auto)

  t.is(await bee.exists('/migrated'), true)
  t.is(await bee2.exists('/migrated'), true)
})

// a build that supports format version 2, which adds nothing to version 1
class NewerVersionDrive extends Beedrive {
  constructor(store, opts) {
    super(store, opts)
    this._maxVersion = 2
  }
}

test('an older peer goes read only at an upgrade and catches up on a newer build', async (t) => {
  const dir = await tmp()
  const bee = await open(t, dir)
  const newer = await create(t, { key: bee.key }, NewerVersionDrive)

  await bee.addWriter(newer.localKey, { admin: true })
  await replicateAndSync(bee.auto, newer.auto)

  const done = replicate(bee.auto, newer.auto)

  const needed = new Promise((resolve) => bee.once('upgrade-needed', resolve))

  await newer.upgrade(2)
  await newer.put('/after.txt', b4a.from('after'))

  t.alike(await needed, { version: 2 })
  t.alike(bee.interrupted, { version: 2 })
  t.is(bee.writable, false)
  await t.exception(bee.put('/local.txt', b4a.from('local')), /UPGRADE_NEEDED/)

  const batch = bee.batch()
  await batch.symlink('/link.txt', '/after.txt')
  await t.exception(batch.flush(), /UPGRADE_NEEDED/)

  // bee applies nothing past the upgrade, but still stores what comes after it
  const log = bee.store.get({ key: newer.localKey })
  await log.download({ start: 0, end: newer.auto.local.length }).done()
  await log.close()

  await done()
  await bee.close()

  const again = await open(t, dir, { key: bee.key })
  const replayed = new Promise((resolve) => again.once('upgrade-needed', resolve))
  await again.update()

  t.alike(await replayed, { version: 2 }, 'a reopen on the old build stops at the upgrade again')
  t.is(again.writable, false)
  await again.close()

  const upgraded = await open(t, dir, { key: bee.key }, NewerVersionDrive)
  await upgraded.update()

  t.is(await upgraded.getFormatVersion(), 2)
  t.is(upgraded.writable, true)
  t.ok(await upgraded.exists('/after.txt'))
  t.absent(await upgraded.exists('/local.txt'), 'the write refused while interrupted never landed')

  await upgraded.put('/local.txt', b4a.from('local'))
  t.ok(await upgraded.exists('/local.txt'))
})

test('invalid ops are skipped the same on every peer and the next op applies', async (t) => {
  const bee = await create(t)
  const bad = await create(t, { key: bee.key })

  await bee.addWriter(bad.localKey)
  await replicateAndSync(bee.auto, bad.auto)

  const blob = { blockOffset: 0, blockLength: 1, byteOffset: 0, byteLength: 1 }
  const ops = [
    b4a.alloc(0),
    b4a.from('random bytes that are not an op'),
    b4a.concat([c.encode(c.uint, 0), envelope.encode('@beedrive/del', { key: '/a' })]),
    b4a.concat([c.encode(c.uint, 2), envelope.encode('@beedrive/del', { key: '/a' })]),
    b4a.concat([c.encode(c.uint, 1), c.encode(c.uint, 99)]),
    b4a.concat([c.encode(c.uint, 1), c.encode(c.uint, opId('@beedrive/put'))]),
    envelope.encode('@beedrive/put', { key: 'relative/../../x' }),
    envelope.encode('@beedrive/put', { key: '/a//b' }),
    envelope.encode('@beedrive/put', { key: '/' }),
    envelope.encode('@beedrive/del', { key: '/dir/' }),
    envelope.encode('@beedrive/put', {
      key: '/huge',
      blob: { ...blob, blockOffset: Number.MAX_SAFE_INTEGER }
    }),
    envelope.encode('@beedrive/put', { key: '/meta', metadata: b4a.from('{not json') }),
    envelope.encode('@beedrive/put', { key: '/coreless', blob }),
    envelope.encode('@beedrive/patch', { files: [{ key: 'relative', edits: [] }] }),
    envelope.encode('@beedrive/patch', {
      files: [{ key: '/x', edits: [{ anchor: 'a', set: 'two\nlines' }] }]
    }),
    envelope.encode('@beedrive/add-writer', { key: b4a.alloc(31) })
  ]

  for (const op of ops) {
    await bad.auto.append(op)
    await bad.put('/next.txt', b4a.from('next'))
    t.ok(await bad.exists('/next.txt'), 'the next op applies')
    await bad.del('/next.txt')
  }

  await bad.put('/last.txt', b4a.from('last'))

  const done = replicate(bee.auto, bad.auto)
  t.teardown(done)

  await sync(bee.auto, bad.auto)

  t.absent(bee.closing)
  t.absent(bad.closing)
  t.alike(await keys(bee), ['/last.txt'])
  t.alike(await keys(bad), ['/last.txt'])
  t.alike(bee.auto.system.hash, bad.auto.system.hash)
})

function opId(name) {
  return require('../spec/hyperdispatch/dispatch.json').schema.find((op) => op.name === name).id
}

async function keys(drive) {
  return (await collect(drive.list('/'))).map((node) => node.key)
}

test('the creator is the first writer and an admin', async (t) => {
  const bee = await create(t)

  t.alike(await collect(bee.listWriters()), [{ key: bee.localKey, admin: true }])
})

test('an added writer is recorded on every peer, once', async (t) => {
  const bee = await create(t)
  const bee2 = await create(t, { key: bee.key })

  await bee.addWriter(bee2.localKey)
  await bee.addWriter(bee2.localKey)
  await replicateAndSync(bee.auto, bee2.auto)

  const writers = sortByKey([
    { key: bee.localKey, admin: true },
    { key: bee2.localKey, admin: false }
  ])

  t.alike(await collect(bee.listWriters()), writers)
  t.alike(await collect(bee2.listWriters()), writers)
  t.is(bee2.writable, true)
})

test('an admin makes another writer an admin, who can then add writers', async (t) => {
  const bee = await create(t)
  const bee2 = await create(t, { key: bee.key })
  const bee3 = await create(t, { key: bee.key })

  const done = replicate(bee.auto, bee2.auto, bee3.auto)
  t.teardown(done)

  await bee.addWriter(bee2.localKey)
  await sync(bee.auto, bee2.auto, bee3.auto)

  await bee.addWriter(bee2.localKey, { admin: true })
  await sync(bee.auto, bee2.auto, bee3.auto)

  await bee2.addWriter(bee3.localKey)
  await sync(bee.auto, bee2.auto, bee3.auto)

  t.is(bee3.writable, true)
  t.alike(
    await collect(bee3.listWriters()),
    sortByKey([
      { key: bee.localKey, admin: true },
      { key: bee2.localKey, admin: true },
      { key: bee3.localKey, admin: false }
    ])
  )

  // adding an admin again as a plain writer does not demote it
  await bee.addWriter(bee2.localKey)
  await sync(bee.auto, bee2.auto, bee3.auto)
  t.ok(
    (await collect(bee.listWriters())).every((w) => !b4a.equals(w.key, bee2.localKey) || w.admin)
  )
})

test('a writer that is not an admin cannot add writers or upgrade', async (t) => {
  const bee = await create(t, {}, NewerVersionDrive)
  const bee2 = await create(t, { key: bee.key }, NewerVersionDrive)
  const bee3 = await create(t, { key: bee.key }, NewerVersionDrive)

  const done = replicate(bee.auto, bee2.auto, bee3.auto)
  t.teardown(done)

  await bee.addWriter(bee2.localKey)
  await sync(bee.auto, bee2.auto, bee3.auto)

  await t.exception(bee2.addWriter(bee3.localKey), /NOT_ADMIN/)
  await t.exception(bee2.upgrade(2), /NOT_ADMIN/)

  // and the same ops appended past the local check are skipped on every peer
  await bee2.auto.append(envelope.encode('@beedrive/add-writer', { key: bee3.localKey }))
  await bee2.auto.append(
    envelope.encode('@beedrive/add-writer', { key: bee2.localKey, admin: true })
  )
  await bee2.auto.append([
    envelope.encode('@beedrive/upgrade', { version: 2 }),
    envelope.encode('@beedrive/migrate', { from: 1, to: 2 })
  ])
  await sync(bee.auto, bee2.auto, bee3.auto)

  t.is(bee3.writable, false)
  t.is(await bee.getFormatVersion(), 1)
  t.alike(
    await collect(bee.listWriters()),
    sortByKey([
      { key: bee.localKey, admin: true },
      { key: bee2.localKey, admin: false }
    ])
  )
  t.alike(bee.auto.system.hash, bee2.auto.system.hash)
})

test('an admin removes a writer, whose files stay readable', async (t) => {
  const bee = await create(t)
  const bee2 = await create(t, { key: bee.key })

  const done = replicate(bee.auto, bee2.auto)
  t.teardown(done)

  await bee.addWriter(bee2.localKey)
  await sync(bee.auto, bee2.auto)

  await bee2.put('/from-bee2.txt', b4a.from('from bee2'))
  await sync(bee.auto, bee2.auto)

  await bee.removeWriter(bee2.localKey)
  await sync(bee.auto, bee2.auto)

  t.is(bee2.writable, false)
  t.alike(await collect(bee2.listWriters()), [{ key: bee.localKey, admin: true }])
  t.is(b4a.toString(await bee.get('/from-bee2.txt')), 'from bee2')
})

test('a writer removes itself', async (t) => {
  const bee = await create(t)
  const bee2 = await create(t, { key: bee.key })

  const done = replicate(bee.auto, bee2.auto)
  t.teardown(done)

  await bee.addWriter(bee2.localKey)
  await sync(bee.auto, bee2.auto)

  await bee2.removeWriter(bee2.localKey)
  await sync(bee.auto, bee2.auto)

  t.is(bee2.writable, false)
  t.alike(await collect(bee.listWriters()), [{ key: bee.localKey, admin: true }])
})

test('the last admin cannot be removed, by itself or anyone', async (t) => {
  const bee = await create(t)
  const bee2 = await create(t, { key: bee.key })

  const done = replicate(bee.auto, bee2.auto)
  t.teardown(done)

  await bee.addWriter(bee2.localKey)
  await sync(bee.auto, bee2.auto)

  await t.exception(bee.removeWriter(bee.localKey), /LAST_ADMIN/)
  await t.exception(bee2.removeWriter(bee.localKey), /NOT_ADMIN/)

  await bee.auto.append(envelope.encode('@beedrive/remove-writer', { key: bee.localKey }))
  await bee2.auto.append(envelope.encode('@beedrive/remove-writer', { key: bee.localKey }))
  await sync(bee.auto, bee2.auto)

  t.is(bee.writable, true)
  t.alike(
    await collect(bee2.listWriters()),
    sortByKey([
      { key: bee.localKey, admin: true },
      { key: bee2.localKey, admin: false }
    ])
  )
})

test('two admins removing each other at once leave one admin', async (t) => {
  const bee = await create(t)
  const bee2 = await create(t, { key: bee.key })

  await bee.addWriter(bee2.localKey, { admin: true })
  await replicateAndSync(bee.auto, bee2.auto)

  await bee.removeWriter(bee2.localKey)
  await bee2.removeWriter(bee.localKey)

  const done = replicate(bee.auto, bee2.auto)
  t.teardown(done)

  await sync(bee.auto, bee2.auto)

  const writers = await collect(bee.listWriters())

  t.is(writers.length, 1)
  t.is(writers[0].admin, true)
  t.alike(await collect(bee2.listWriters()), writers)
  t.is(bee.writable !== bee2.writable, true, 'exactly one of them is still a writer')
})

test('every entry with a blob names its core, the drive content core included', async (t) => {
  const bee = await create(t)

  await bee.put('/hello.txt', b4a.from('hello'))
  await bee.symlink('/link.txt', '/hello.txt')

  t.alike((await bee.entry('/hello.txt')).value.blobs, bee.contentKey)
  t.is((await bee.entry('/link.txt')).value.blobs, null)
})

test('the blob index answers while any entry still points at a blob', async (t) => {
  const bee = await create(t)
  const reader = await create(t, { key: bee.key })

  await bee.put('/a.txt', b4a.from('shared'))
  await bee.symlink('/link.txt', '/a.txt')

  const a = await bee.entry('/a.txt')
  await bee.putEntry('/b.txt', { blob: a.value.blob })

  const ref = { blobs: bee.contentKey, blockOffset: a.value.blob.blockOffset }

  await bee.del('/a.txt')
  t.ok(await referenced(bee, ref), '/b.txt still points at it')

  await replicateAndSync(bee.auto, reader.auto)
  t.ok(await referenced(reader, ref), 'and the index replicates with the view')

  await bee.del('/b.txt')
  t.absent(await referenced(bee, ref), 'nothing points at it once both are gone')

  async function referenced(drive, ref) {
    return (await drive.db.findOne('@beedrive/files-by-blob', { gte: ref, lte: ref })) !== null
  }
})

test('entries record who wrote them, and a conflicted copy what it lost to', async (t) => {
  const bee = await create(t)
  const bee2 = await create(t, { key: bee.key })

  await bee.addWriter(bee2.localKey)
  await replicateAndSync(bee.auto, bee2.auto)

  await bee.put('/hello.txt', b4a.from('from bee'))
  await bee2.put('/hello.txt', b4a.from('from bee2'))
  await bee2.put('/other.txt', b4a.from('other'))

  await replicateAndSync(bee.auto, bee2.auto)

  t.alike((await bee.entry('/other.txt')).value.writer, bee2.localKey)
  t.is((await bee.entry('/other.txt')).value.of, null)

  const [copy, hello] = await collect(bee.list())
  const winner = hello.value.writer
  const loser = b4a.equals(winner, bee.localKey) ? bee2.localKey : bee.localKey

  t.ok(copy.key.startsWith('/hello (conflicted copy from'))
  t.is(copy.value.of, '/hello.txt')
  t.alike(copy.value.writer, loser)
  t.alike(await collect(bee2.list()), [copy, hello, await bee.entry('/other.txt')])
})

test('an inline file reads like any other and writes no blob', async (t) => {
  const bee = await create(t)
  const reader = await create(t, { key: bee.key })

  const length = bee.local.core.length
  await bee.put('/note.md', b4a.from('hello inline world'), { inline: true })

  t.is(bee.local.core.length, length, 'no blob was written')
  t.is(b4a.toString(await bee.get('/note.md')), 'hello inline world')
  t.is(await bee.has('/note.md'), true)

  const entry = await bee.entry('/note.md')
  t.is(entry.value.inline.type, 'text')
  t.is(entry.value.blob.byteLength, 18)
  t.is(entry.value.blob.blockLength, 0)

  t.is(
    b4a.toString(b4a.concat(await collect(bee.createReadStream('/note.md')))),
    'hello inline world'
  )
  t.is(
    b4a.toString(
      b4a.concat(await collect(bee.createReadStream('/note.md', { start: 6, length: 6 })))
    ),
    'inline'
  )
  t.is(
    b4a.toString(
      b4a.concat(await collect(bee.createReadStream('/note.md', { start: 13, end: 17 })))
    ),
    'world'
  )

  await replicateAndSync(bee.auto, reader.auto)

  t.is(b4a.toString(await reader.get('/note.md')), 'hello inline world', 'offline, from the view')
})

test('an inline file over the cap is refused, and skipped if appended anyway', async (t) => {
  const bee = await create(t)

  await t.exception(
    bee.put('/big.md', b4a.alloc(64 * 1024 + 1), { inline: true }),
    /INLINE_TOO_LARGE/
  )

  await bee.auto.append(
    envelope.encode('@beedrive/put', { key: '/big.md', inline: 1, data: b4a.alloc(64 * 1024 + 1) })
  )
  await bee.put('/fits.md', b4a.alloc(64 * 1024), { inline: true })

  t.is(await bee.exists('/big.md'), false)
  t.is((await bee.get('/fits.md')).byteLength, 64 * 1024)
})

test('mirror treats an inline file like any other', async (t) => {
  const bee = await create(t)
  const out = new Localdrive(await tmp())
  t.teardown(() => out.close())

  await bee.put('/note.md', b4a.from('inline'), { inline: true })
  await bee.put('/blob.bin', b4a.from('blob'))

  const first = bee.mirror(out)
  await first.done()
  t.is(first.count.add, 2)
  t.is(b4a.toString(await out.get('/note.md')), 'inline')

  const again = bee.mirror(out)
  await again.done()
  t.is(again.count.change, 0, 'an unchanged inline file is not copied again')

  // only the executable bit differs, so mirror rewrites the entry around the same bytes
  await out.put('/note.md', b4a.from('inline'), { executable: true })

  const back = out.mirror(bee)
  await back.done()

  t.is((await bee.entry('/note.md')).value.executable, true)
  t.is(b4a.toString(await bee.get('/note.md')), 'inline')
})

test('patch sets, inserts and deletes lines of an inline file', async (t) => {
  const bee = await create(t)

  await bee.put('/note.md', b4a.from('# Title\none\ntwo ^b2\nthree'), { inline: true })

  await bee.patch('/note.md', [
    { anchor: 'one', set: 'ONE' },
    { after: '^b2', set: 'two and a half' },
    { anchor: 'three', set: null },
    { anchor: '# Title', set: '' }
  ])

  t.is(b4a.toString(await bee.get('/note.md')), '\nONE\ntwo ^b2\ntwo and a half')
  t.is((await bee.entry('/note.md')).seq, 2)
})

test('two offline writers patch different lines of one file and both edits hold', async (t) => {
  const bee = await create(t)
  const bee2 = await create(t, { key: bee.key })

  await bee.addWriter(bee2.localKey)
  await bee.put('/note.md', b4a.from('a\nb\nc\nd'), { inline: true })
  await replicateAndSync(bee.auto, bee2.auto)

  await bee.patch('/note.md', [{ anchor: 'b', set: 'b from bee' }])
  await bee2.patch('/note.md', [{ anchor: 'd', set: 'd from bee2' }])
  await bee2.patch('/note.md', [{ after: 'a', set: 'after a from bee2' }])

  const done = replicate(bee.auto, bee2.auto)
  t.teardown(done)
  await sync(bee.auto, bee2.auto)

  const expected = 'a\nafter a from bee2\nb from bee\nc\nd from bee2'

  t.is(b4a.toString(await bee.get('/note.md')), expected)
  t.is(b4a.toString(await bee2.get('/note.md')), expected)
  t.alike(await keys(bee), ['/note.md'], 'no conflicted copy')
  t.alike(await keys(bee2), ['/note.md'])
})

test('a patch whose anchor is gone drops that edit only', async (t) => {
  const bee = await create(t)
  const bee2 = await create(t, { key: bee.key })

  await bee.addWriter(bee2.localKey)
  await bee.put('/note.md', b4a.from('keep\ngone\nedit'), { inline: true })
  await replicateAndSync(bee.auto, bee2.auto)

  await bee.patch('/note.md', [{ anchor: 'gone', set: null }])
  await replicateAndSync(bee.auto, bee2.auto)

  await bee2.patch('/note.md', [
    { anchor: 'gone', set: 'gone, edited' },
    { anchor: 'edit', set: 'edited' }
  ])
  await bee2.patch('/missing.md', [{ anchor: 'edit', set: 'edited' }])
  await replicateAndSync(bee.auto, bee2.auto)

  t.is(b4a.toString(await bee.get('/note.md')), 'keep\nedited')
  t.is(await bee.exists('/missing.md'), false)
})

test('a patch of several files applies to all of them or none', async (t) => {
  const bee = await create(t)

  await bee.put('/a.md', b4a.from('a'), { inline: true })
  await bee.put('/b.md', b4a.from('b'), { inline: true })

  await bee.patch([
    { name: '/a.md', edits: [{ anchor: 'a', set: 'A' }] },
    { name: '/b.md', edits: [{ anchor: 'b', set: 'B' }] }
  ])

  t.is(b4a.toString(await bee.get('/a.md')), 'A')
  t.is(b4a.toString(await bee.get('/b.md')), 'B')

  await bee.patch([
    { name: '/a.md', edits: [{ anchor: 'A', set: 'again' }] },
    { name: '/b.md', edits: [{ anchor: 'B', set: 'x'.repeat(64 * 1024 + 1) }] }
  ])

  t.is(b4a.toString(await bee.get('/a.md')), 'A', 'b would pass the cap, so a is not edited either')
})

test('patch sets and removes keys of an inline JSON file by JSON Pointer', async (t) => {
  const bee = await create(t)

  const card = { title: 'Card', meta: { done: false, 'a/b': 1 }, tags: ['x'] }
  await bee.put('/card.json', b4a.from(JSON.stringify(card)), { inline: 'json' })

  t.is((await bee.entry('/card.json')).value.inline.type, 'json')

  await bee.patch('/card.json', [
    { path: '/meta/done', set: true },
    { path: '/meta/a~1b', set: null },
    { path: '/owner', set: { name: 'ada' } },
    { path: '/tags/0', set: 'y' },
    { path: '/gone/key', set: 1 },
    { path: '/__proto__', set: { polluted: true } }
  ])

  const json = JSON.parse(b4a.toString(await bee.get('/card.json')))

  t.alike(json.meta, { done: true })
  t.alike(json.owner, { name: 'ada' })
  t.alike(json.tags, ['x'], 'array positions are never edited')
  t.absent(json.gone, 'an edit whose parent is gone is dropped')
  t.alike(Object.getOwnPropertyDescriptor(json, '__proto__').value, { polluted: true })
  t.absent({}.polluted)
})

test('two offline writers set different keys of one JSON file and both hold', async (t) => {
  const bee = await create(t)
  const bee2 = await create(t, { key: bee.key })

  await bee.addWriter(bee2.localKey)
  await bee.put('/card.json', b4a.from('{"title":"Card","done":false}'), { inline: 'json' })
  await replicateAndSync(bee.auto, bee2.auto)

  await bee.patch('/card.json', [{ path: '/title', set: 'Renamed' }])
  await bee2.patch('/card.json', [{ path: '/done', set: true }])

  const done = replicate(bee.auto, bee2.auto)
  t.teardown(done)
  await sync(bee.auto, bee2.auto)

  const expected = { title: 'Renamed', done: true }

  t.alike(JSON.parse(b4a.toString(await bee.get('/card.json'))), expected)
  t.alike(JSON.parse(b4a.toString(await bee2.get('/card.json'))), expected)
  t.alike(await keys(bee), ['/card.json'], 'no conflicted copy')
})

test('an inline JSON file that does not hold JSON is skipped', async (t) => {
  const bee = await create(t)

  await bee.auto.append(
    envelope.encode('@beedrive/put', { key: '/bad.json', inline: 2, data: b4a.from('{nope') })
  )
  await bee.put('/next.json', b4a.from('[]'), { inline: 'json' })

  t.is(await bee.exists('/bad.json'), false)
  t.is(await bee.exists('/next.json'), true)
})

test('two drives share one store through namespaces', async (t) => {
  const store = new Corestore(await tmp())
  const a = new Beedrive(store.namespace('a'))
  const b = new Beedrive(store.namespace('b'))

  t.teardown(async () => {
    await Promise.all([a.close(), b.close()])
    await store.close()
  })
  await Promise.all([a.ready(), b.ready()])

  t.unlike(a.key, b.key)
  t.unlike(a.local.core.key, b.local.core.key, 'each drive derives its own blobs core')

  await a.put('/hello.txt', b4a.from('from a'))
  await b.put('/hello.txt', b4a.from('from b'))

  t.is(b4a.toString(await a.get('/hello.txt')), 'from a')
  t.is(b4a.toString(await b.get('/hello.txt')), 'from b')
})

function sortByKey(writers) {
  return writers.sort((a, b) => b4a.compare(a.key, b.key))
}

async function collect(stream) {
  const all = []
  for await (const item of stream) all.push(item)
  return all
}

async function open(t, dir, opts = {}, Drive = Beedrive) {
  const bee = new Drive(new Corestore(dir), opts)

  t.teardown(() => bee.close())

  await bee.ready()

  return bee
}

async function create(t, opts = {}, Drive = Beedrive) {
  const dir = await tmp()
  const store = new Corestore(dir)
  const bee = new Drive(store, opts)

  t.teardown(() => bee.close())

  await bee.ready()

  return bee
}

test('a reader keeps replicating blobs after a batch that supersedes one', async (t) => {
  const bee = await create(t)
  const reader = await create(t, { key: bee.key })

  await bee.addWriter(reader.localKey)

  const done = replicate(bee.auto, reader.auto)
  t.teardown(() => done())

  await bee.put('/one.txt', b4a.from('one'))
  await sync(bee.auto, reader.auto)
  t.is(b4a.toString(await reader.get('/one.txt'), 'utf-8'), 'one', 'reader holds the first blob')

  // one batch that both supersedes a blob and writes a new one, as a rename does
  const batch = bee.batch()
  await batch.del('/one.txt')
  await batch.put('/two.txt', b4a.from('two'))
  await batch.flush()

  await sync(bee.auto, reader.auto)

  t.is(b4a.toString(await reader.get('/two.txt'), 'utf-8'), 'two', 'reader can still fetch blobs')
})
