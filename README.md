# beedrive

Autobee-backed multi-writer drive with the Hyperdrive / Localdrive interface.

## Installation

```
npm i beedrive
```

## Usage

```js
const Corestore = require('corestore')
const Beedrive = require('beedrive')

const drive = new Beedrive(new Corestore('./storage'))
await drive.ready()

await drive.put('/hello.txt', Buffer.from('hello world'))

console.log(await drive.get('/hello.txt')) // <Buffer hello world>

for await (const entry of drive.list('/')) {
  console.log(entry.key, entry.value.blob.byteLength)
}

await drive.close()
```

Adding a second device as a writer:

```js
const other = new Beedrive(store, { key: drive.key })
await other.ready()

await drive.addWriter(other.localKey)
```

## How it works

The file tree is a [hyperdb](https://github.com/holepunchto/hyperdb) collection over an
[autobee](https://github.com/holepunchto/autobee), so every writer appends ops (`put`, `del`,
`add-writer`) and they linearize into one view.

File **bytes** never go into the ops. Each writer has its own
[hyperblobs](https://github.com/holepunchto/hyperblobs) core, and an entry stores only a pointer
into one of them:

- Creating a drive appends a **genesis** op holding the creator's blobs core key. That is the
  drive's content core — `drive.blobs` / `drive.contentKey` — and it is how a peer holding only
  the drive key finds content before reading any entry.
- Every other writer writes bytes to its own core. Every entry with a blob carries `value.blobs`,
  the key of the core its blob lives in, the drive's content core included.

Hyperblobs is single writer, so blobs are **never copied between writers** — a read resolves the
entry's content core and reads from it. This means a blob is only readable while its author's
core is replicating, or after `download()` has pulled the blocks locally.

## API

#### `const drive = new Beedrive(store, [options])`

`store` is a Corestore. Options are passed through to Autobee, plus:

```js
{
  ;(key, // drive key to replicate an existing drive, omit to create one
    encryptionKey, // encrypt the drive at rest: the autobee and every blobs core, local and remote
    version) // format version to create the drive at, defaults to the oldest this build supports
}
```

Like Hyperdrive and Autobee, the drive assumes it owns `store`: it names its own cores in it (its
blobs core is `blobs/1`), so give each drive its own `store.namespace(name)`. Two writers of the
same drive cannot share one Corestore, since the store already holds the other writer's keys.

All writers must share the same `encryptionKey`. Setting it implies `encrypted: true` on the autobee.

`version` is stored in the drive when it is created, and every peer applies ops by the rules of
the stored version, never by the version of its own build.

#### `await drive.ready()`

Wait for the drive to open. Creating a drive appends the genesis op here.

#### `await drive.close()`

#### `drive.key`

The drive's public key.

#### `drive.discoveryKey`

Hash of the drive key, safe to announce on a swarm.

#### `drive.localKey`

This writer's autobee key. Pass it to `addWriter` on a drive that is already writable.

#### `drive.contentKey`

The drive's content core key, or `null` before genesis has been read.

#### `drive.blobs`

The drive's content Hyperblobs, or `null` before genesis has been read.

#### `drive.local`

This writer's own content Hyperblobs. The same instance as `drive.blobs` on the drive's creator.

#### `drive.writable`

Whether this drive can append ops. `false` once the drive needs an upgrade.

#### `drive.interrupted`

`null`, or the reason the drive stopped applying: `{ version }` when it met an upgrade to a format
version this build does not support.

#### `drive.on('upgrade-needed', reason)`

Emitted when the drive meets an op this build cannot apply, with the same reason as
`drive.interrupted`. The drive stops applying there and goes read only: reads keep working on the
view as it was, and every write throws `UPGRADE_NEEDED`. Opening the same storage with a build that
supports the version carries on from there. Emitted again on every open until then.

#### `drive.version`

The current view head, `{ key, length }`. Autobee linearizes, so there is no single number to
count — a version is the head of the view the drive is reading. Pass it to `checkout` or `diff`.

#### `const version = await drive.getFormatVersion()`

The format version stored in the drive, or `0` before genesis has been read.

Every op belongs to a named feature, and a feature arrives at one format version. Peers skip an op
whose feature the stored version does not have, and a write that would append one throws an
`UNSUPPORTED` error instead.

#### `await drive.upgrade(version)`

Raise the drive's format version, for every peer and for good. Only an admin can. It never lowers
it, and a version this build does not support throws `UNSUPPORTED`. The library never upgrades on its own: roll a
new build out to every device first, then upgrade. A peer still on an older build stops applying
at the upgrade until it is updated.

#### `const checkout = drive.checkout(version)`

A read only view of the drive at that version. Supports the whole read surface — `entry`, `get`,
`exists`, `peek`, `entries`, `list`, `readdir`, `createReadStream`, `download`, `downloadDiff`,
`has`, `diff`, `mirror` — and owns the db it checked out, so `await checkout.close()` when done. It
never closes the drive.

Blobs are not versioned: a checkout can read an entry whose blob has since been reclaimed, so
`checkout.has(name)` may be `false` where `checkout.entry(name)` is not `null`.

#### `const stream = drive.diff(version, [folder], [options])`

Yields `{ left, right }` per changed entry, where `left` is the entry now and `right` is the entry
at `version`. Either is `null` for an add or a remove.

#### `const download = await drive.downloadDiff(version, [folder], [options])`

Pull the blobs of everything that changed since `version`.

#### `drive.db`

The underlying hyperdb view.

#### `await drive.addWriter(key, [options])`

Add another writer by its `localKey`, or with `{ admin: true }` make a writer an admin. Only an
admin can, and anyone else gets a `NOT_ADMIN` error. Every peer checks the same against the drive
as it was at that op, so an add from a writer that was not an admin by then does nothing. Adding
never takes admin away.

#### `await drive.removeWriter(key)`

Remove a writer. An admin can remove any writer and a writer can remove itself, but nobody can
remove the last admin (`LAST_ADMIN`), which also keeps the drive from losing its last writer. When
two admins remove each other at once, the first in the linearized order wins. A removed writer's
files stay, and stay readable from its blobs core.

#### `const stream = drive.listWriters()`

Yields `{ key, admin }` for every writer of the drive. The drive's creator is its first writer and
an admin.

#### `const stream = drive.replicate(isInitiatorOrStream)`

#### `await drive.update([options])`

#### `const blobs = await drive.getBlobs()`

Resolve the drive's content core from the genesis op. Returns `null` if the op has not replicated
yet.

### Entries

#### `const entry = await drive.entry(name, [options])`

```js
{
  seq,
  key,
  value: {
    executable,
    linkname,
    blob,     // { blockOffset, blockLength, byteOffset, byteLength, blockMap }
    blobs,    // key of the core the blob lives in, null when there is no blob
    metadata,
    writer,   // localKey of the writer that wrote this entry
    of,       // for a conflicted copy, the key of the entry it lost to, else null
    inline    // { type, data } for an inline file, else null
  }
}
```

Options:

```js
{
  follow: false // resolve symlinks
}
```

Passing an entry instead of a name returns it unchanged, so `createReadStream(entry)` works.

#### `const exists = await drive.exists(name)`

#### `const order = drive.compare(a, b)`

#### `const buffer = await drive.get(name, [options])`

`null` if there is no entry or the entry has no blob. Throws `BLOCK_NOT_AVAILABLE` if the blob
itself cannot be read.

#### `await drive.put(name, buffer, [options])`

```js
{
  executable: false,
  metadata: null, // any JSON-serialisable value
  inline: false // true or 'json' to store the bytes in the entry itself, up to 64 KB
}
```

An inline file lives in the drive's view, so every peer can read it without the writer's blobs
core, and it reads the same as any other: `get`, `createReadStream`, `entry` and `mirror` do not
tell the two apart. Its `entry.value.blob` reports the size and holds no blocks, and
`entry.value.inline` is `{ type, data }`, with `type` `'text'` or `'json'`. An inline JSON file
holds one JSON value. Over 64 KB `put` throws `INLINE_TOO_LARGE`.

#### `await drive.putEntry(name, [options])`

Write an entry without writing bytes.

```js
{
  executable: false,
  linkname: null,
  blob: null,  // pointer from an existing entry
  blobs: null, // content core for that pointer, else the existing entry's, else the drive's
  inline: null, // { type, data } of an inline file, from an existing entry
  metadata: null
}
```

#### `await drive.patch(name, edits)`

Edit lines of an inline file. The edits apply in the drive's own apply, in order, against the file
as it is at that point in the linearized history, so two writers editing different lines of one
file at the same time both keep their edit, where two whole-file `put`s would leave a conflicted
copy.

```js
await drive.patch('/note.md', [
  { anchor: 'old line', set: 'new line' }, // replace the first line equal to anchor
  { anchor: '^t7f2', set: 'new text ^t7f2' }, // a block id anchors the line it ends
  { after: '^t7f2', set: 'inserted line' }, // insert a line after the anchor
  { anchor: 'stale line', set: null } // delete the line
])
```

An inline JSON file takes path edits instead, by
[JSON Pointer](https://datatracker.ietf.org/doc/html/rfc6901): `set` is the new value, or `null` to
remove the key. Two writers setting different keys of one record both keep their change.

```js
await drive.patch('/card.json', [
  { path: '/title', set: 'Renamed' },
  { path: '/meta/done', set: true },
  { path: '/draft', set: null }
])
```

Edits never address array positions: a path through an array is dropped, so order items by a key
on each item instead of their index, and concurrent moves do not fight. A path whose parent is gone
is dropped too. The file is stored as compact JSON after its first edit.

An edit whose anchor is gone, or a file that is missing or not inline, is dropped and the rest
still apply. A `set` is one line, and an anchor cannot be an empty line. Edits set rather than
toggle, so repeating one changes nothing. Pass `[{ name, edits }, ...]` instead to edit several
files at once: if the result would push one past 64 KB, none of them change.

#### `await drive.symlink(name, linkname, [options])`

#### `await drive.del(name)`

A delete only applies to the version it was issued against, so a concurrent replace wins and the
file survives.

#### `const batch = drive.batch()`

Buffer ops and commit them as a single autobee array append, so they apply as one atomic patch.
Supports `put`, `putEntry`, `symlink`, `del`, `createWriteStream`, and reads through the pending
writes with `entry`, `get` and `exists`. Streams (`list`, `entries`, `readdir`) read the committed
view.

#### `await batch.flush()`

#### `batch.close()`

Drop uncommitted ops.

### Streams

#### `const stream = drive.createReadStream(nameOrEntry, [options])`

Options are passed to hyperblobs, so byte ranges work:

```js
{
  start: 0, // byte offset to start at
  length: 0, // bytes to read
  end: 0 // byte offset to stop at, instead of length
}
```

#### `const stream = drive.createWriteStream(name, [options])`

```js
{
  executable: false,
  metadata: null,
  dedup: false // block-level dedup against the current entry
}
```

The entry is appended when the stream finishes.

#### `const stream = drive.entries([range], [options])`

#### `const stream = drive.list([folder], [options])`

```js
{
  recursive: true,
  ignore: null // path, array of paths, or a function
}
```

#### `const stream = drive.readdir([folder])`

One level of names, files and folders alike.

#### `const node = await drive.peek(range, [options])`

First entry in a range.

#### `const mirror = drive.mirror(out, [options])`

Returns a [mirror-drive](https://github.com/holepunchto/mirror-drive) against any drive with this
interface.

### Blobs on disk

#### `const download = drive.download([folder], [options])`

Pull blobs for everything under `folder` into local storage, across every writer's content core.
`await download.done()` to wait, `download.destroy()` to cancel.

#### `const has = await drive.has(name)`

Whether every block of a file — or of every file in a folder — is held locally.

#### `await drive.clear(name, [options])`

Drop one file's blocks from local storage.

#### `await drive.clearAll([options])`

Drop every known content core's blocks from local storage.

#### `await drive.reclaim()`

Reclaim blobs superseded by drains that have already happened. This runs on its own a tick after
each drain, so you only need it to make the timing deterministic.

#### `const { blocks } = await drive.gc()`

Sweep for blobs no entry points at and drop them from local storage. Returns the number of blocks
that were held locally and have been dropped.

Replacing or deleting a file clears its old blob automatically (see below), so this is the sweep
for **orphans** — blobs the view diff never sees stop being referenced, left behind by aborted
write streams, losing conflicted copies, or a blob written and deleted inside one drain. Nothing
calls it for you.

It walks every entry to build the referenced set, so it is O(entries) and meant to run at a quiet
moment. It skips this writer's own core while a local write is in flight, since bytes are written
before their entry is appended.

## Reclaiming blobs

Replacing or deleting a file supersedes its blob. Autobee's `update` hook runs once per drain with
the view heads that drain moved between, so the drive diffs the view (`db.changes({ from })`) and
reads each changed key at the old head (`{ checkout: from }`) to see what its blob used to be.
Anything that stopped being referenced is queued there and cleared a tick later — clearing inside
the hook leaves the core unable to request blocks again, which stalls blob replication on a peer
for good. Apply stays free of side effects, since it may be re-run.

The diff is the net change between two view states, so an entry rewritten back to the blob it
already had is not treated as superseded.

Two things are left to `gc()` on purpose:

- **Orphans.** No op superseded them, so nothing records them.
- **This writer's own blocks, when the drive has more than one writer.** Our core is the only copy
  of its blocks, and while other writers are in play a reorg can still reorder ops — turning our
  replace into a conflicted copy and making the old entry, and its blob, live again. Clearing a
  remote writer's blocks is always safe, since they can be downloaded again, so those are cleared
  either way.

## Conflicts

Ops carry the version of the entry they were written against:

- A `put` against a version another writer has since replaced becomes a conflicted copy at
  `name (conflicted copy from <mtime>).ext`.
- A `del` against a version another writer has since replaced is dropped.

## License

Apache-2.0
