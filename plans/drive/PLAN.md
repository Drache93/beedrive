# beedrive — a solid multiwriter Hyperdrive

> Written 2026-11-24 against `main` plus `reclaim-after-drain`, reviewed against the p2p bible (rule
> ids are its) and [autopass](https://github.com/holepunchto/autopass). Tasks are in
> [TASKS.md](TASKS.md).

## Goal

A Hyperdrive that many writers share, and nothing more. Same interface as Hyperdrive and Localdrive,
so `mirror-drive`, `localdrive` and existing Hyperdrive code work against it unchanged. Apps (the
Obsidian sync plugin, the roadmap app) are built on top and live in their own repos.

In scope: the file tree, blobs, writers, versions, conflicts, reclaiming storage, the op format and
how it evolves.

Out of scope: networking, pairing, mirrors, Markdown, anything that knows what a file means. Like
Hyperdrive, the drive is handed a replication stream and never opens a swarm (see
[Layering](#layering)).

## Clean slate

beedrive is not published, and the only users are `file:../beedrive` dependencies in
obsidian-beedrive-sync and beedrive-mount. So format 1 is defined properly now and 1.1.0 drives are
not carried over: no migration, no legacy decode path, nothing old to keep readable. Every rule below
that costs a migration on a shipped log costs a schema edit today. This is the last time that is
true: once a drive with real data exists, the log is forever (law 3).

If any 1.1.0 drive holds data worth keeping, it is moved with `mirror()` into a new drive, not
migrated in place.

## Format version

The drive has no version in its shared state today, and nothing in an op says which format it was
written in. That makes every future change to the op set a divergence. Format 1 fixes this before
anything else lands.

### Envelope (VER-05)

Every op is `uint format` followed by the hyperdispatch message. Format is 1. A peer never infers a
format from a decode failure.

### Stored version (VER-09, STATE-03)

The `@beedrive/drive` record carries `version`. Genesis writes it. Handlers choose their rules from
the stored version, never from the running build:

```js
const FEATURES = { REMOVE_WRITER: 1, INVITES: 1, ... }  // append-only, unique ids (VER-07)
if (!supports(drive.version, FEATURES.X)) reject()     // in the handler
if (!supports(this.version, FEATURES.X)) throw ...     // and before appending (STATE-11)
```

Gates are named features in one table, never `version >= n` literals.

### Upgrade (VER-11, VER-12, VER-14)

- `@beedrive/upgrade { version }` raises the stored version, never lowers it. Any writer may send
  it, since every writer is equal.
- A new op id is valid only at a version that names it. Below that version it is rejected the same
  way on every peer.
- A data rewrite a version needs is a `@beedrive/migrate { from, to }` op in the same batch as the
  upgrade, with `from` read from stored state, not from the payload.
- Drives are created at a version the caller passes (`new Beedrive(store, { version })`), which
  defaults to the oldest supported one. The app rolls versions out in stages and decides when to
  upgrade; the library never upgrades on its own.

### Newer than me (VER-10, STATE-29)

When apply meets an envelope `format` or an `upgrade` above what this build supports, it calls
`host.interrupt({ version })`. Autobee then stops applying, emits `interrupt`, and leaves the view
where it was. It never skips the op and carries on.

Autobee does not stop writes (spike findings): `writable` stays `true`, and an append after the
interrupt resolves but only queues in memory, never replicates and is lost on close. So the drive
does it itself:

- it listens for `interrupt` before `ready()`, so a reopen that interrupts again is seen;
- it sets its own interrupted state, reports `writable: false`, and emits
  `drive.on('upgrade-needed', { version })`;
- every write path checks that state before appending and throws `UPGRADE_NEEDED`.

### Bad ops (STATE-06, STATE-07)

Autobee closes the drive on any throw from apply other than an interrupt, and every peer replays the
same op, so one untyped throw stops the drive for everyone. Today an undecodable op, an unknown op
id, or `add-writer` with a malformed key all do that.

Apply sorts every op into exactly one of three outcomes:

1. **Newer format or version** → interrupt (above).
2. **Invalid** (does not decode, unknown id at this version, a field out of bounds, a key that does
   not normalise) → skipped, the same on every peer, with nothing written.
3. **Valid** → applied.

Anything else that throws is our bug, and halting is right. Handlers validate every payload field
they use: `key` normalised exactly as `std()` does locally, `blob` fields finite and within bounds,
`blobs` and writer keys 32 bytes. Identity comes from `node.writer.key`, never from the payload.

### Schemas (VER-01..03)

- Every hyperdb collection gets a `versionField` from the start; both have `null` today.
- Schemas, op ids and feature ids are append-only. `test/spec.js` (branch `spec-guard`) fails if the
  committed `spec/` differs from a fresh build, and if the definitions are not a pure append on the
  last release tag. Format 1 reshapes collections, which is not an append on `v0.1.4`, so the append
  check runs against the first format 1 release and is switched on when that release is tagged.
  Until then only the fresh-build check runs.
- Golden encodings of every op and record per format version (TEST-09).

## Bookkeeping

How the drive works out which blobs to reclaim and who its writers are. Today this is wrong at the
root: it does real work inside the drain and leans on autobee's internals.

What happens now: `_updateBee` runs inside the drain on every drain. It walks `db.changes({ from })`
and point-reads every changed key at the old head, and `_soleWriter()` walks `auto.system.list()`.
After a fast-forward, the view and `system` are sparse, so each of those reads is a request to a
peer with no timeout. Every local write parks behind it until that peer answers, and offline it
never does (STATE-35, STATE-36). The hook also `return`s and `break`s to bail, which the bee records
as handled, so it never sees that drain again (STATE-37). What it queued lives in memory, so a
restart loses it, and the 64-per-drain cap drops the rest on the floor.

Format 1 does it this way:

- **No `update` hook.** Nothing of ours runs in the drain except apply.
- **Writers live in our own view.** A `@beedrive/writers` collection is changed in the same op as
  `host.addWriter` / `host.removeWriter` (STATE-20). "Am I the only writer" is a count of that
  collection plus `writable`. Nothing reads `auto.system`.
- **Every blob reference is indexed.** A `@beedrive/files-by-blob` index answers "does anything
  still point at this blob" with one `findOne(index, { gte: ref, lte: ref })`. That closes the bug
  where `putEntry(b, { blob: a.blob })` + `del(a)` clears bytes `b` still uses, which on a single
  writer is the only copy (GC-05). From the spike:
  - It is a **mapped** index: the map returns `[{ blobs, blockOffset }]` for an entry with a blob
    and `[]` for one without. A plain key array crashes apply on any symlink.
  - It is **non-unique**. A unique index keeps one row per blob and loses the second file sharing
    it, which is the same bug again.
  - Every entry with a blob writes `blobs`, its own core included. The `null` meaning "the drive's
    content core" goes, so one lookup covers every core. A single-writer drive no longer looks
    exactly like a Hyperdrive on disk, which nothing depends on.
  - The map function is part of the format: it changes only with a new index.
- **Reclaim is a processor off the drain.** It keeps one local, unreplicated marker, the view head
  it has reclaimed up to. On the view's `update` event, and on boot, it diffs from the marker to the
  current head under a snapshot (STATE-27), with a timeout on every read (LIFE-22). For each blob
  that stopped being referenced it checks the index, clears with settled results (GC-07), and moves
  the marker only past what it finished. Killed at any point, it resumes from the marker (law 7).
  No cap is needed to protect the drain, because it is not in the drain.
- **A marker that can no longer be read falls back to `gc()`.** After a reorg or a fast-forward the
  head the marker names may be gone or unreadable. Then the processor runs one full `gc()` pass and
  sets the marker to the head that pass read, instead of stalling or skipping.
- **Our own blocks on a drive with several writers** are still left to `gc()`, since a reorg can
  make an old entry live again and our core is the only copy (GC-05).
- **`gc()` reads under one snapshot with timeouts.** Today it walks the live view across many awaits.

## Other findings

- **Conflicted copies are named wrong and can overwrite a file.** `lib/routes.js` uses
  `key.replace(ext, …)`, which hits the first match: `/a.md/b.md` becomes
  `/a (conflicted copy …).md/b.md`, and a key with no extension gets the marker before its leading
  slash. It then inserts with no check, replacing whatever sits at that name. Fix: marker before the
  basename's extension, the next free name (`(2)`, `(3)`) if taken.
- **A conflicted copy forgets what it conflicted with.** The copy records `of`, the key it lost to,
  so an app can find both sides.
- **Entries do not say who wrote them.** Each file record stores `writer`, taken from
  `node.writer.key` in apply, never from the payload (STATE-07).
- **Writers can be added but never removed, and any writer may add one.** Format 1 has admins:
  - The `@beedrive/writers` record carries `admin`. Genesis makes the creator an admin.
  - Only an admin adds or removes writers or grants admin, checked against the view at the op's
    position, with the signer from `node.writer.key` (STATE-18, STATE-07).
  - The last admin cannot be removed or demoted, and neither can the last writer (STATE-19).
  - A writer may always remove itself, unless that breaks the rule above.
  - A removed writer's files stay readable from its blobs core.

  A lost or compromised device can then do no worse than write files, which conflict handling and
  history already cover.
- **Core names carry no generation.** The local blobs core is `store.get({ name: 'blobs' })`.
  Rotating it later (GC-08) or a new layout must not derive the same core (STATE-25), so it is
  `blobs/1`. Like Hyperdrive and Autobee, the drive assumes it owns its Corestore namespace; the
  README says so, and the tests open two drives on one store through `store.namespace()`.

## Edits the linearizer merges

Today every edit is a whole-file `put`, and its bytes sit in the writer's own blobs core before the
op is appended. When two writers edit one file at once, apply sees two blob pointers based on the
same version and cannot combine them: it cannot write new bytes, since blob cores are single writer
and apply runs on every peer. So one write wins and the other becomes a conflicted copy, even when
the two edits touched different lines.

Format 1 lets apply do the edit, so the linearizer merges concurrent edits instead of picking one:

- **Small text files are inline.** A file under a cap (64 KB) can be stored in its view record
  instead of in blobs: `put(name, buf, { inline: true })`. `get`, `createReadStream`, `entry` and
  `mirror` behave the same either way, so the Hyperdrive interface is unchanged.
- **`@beedrive/patch { key, edits }`** edits an inline file in apply. Each edit is
  `{ anchor, set }`: `anchor` is a block id (`^t7f2`) or the exact current text of a line, and `set`
  is the line's new text, or `null` to delete it. Inserts are `{ after: anchor, set }`. Apply reads
  the current text, applies the edits in order, and writes the result, the same on every peer.
- **JSON files take path edits.** An inline file put with `{ inline: 'json' }` holds one JSON value,
  and its edits are `{ path, set }` with `path` a JSON Pointer and `set` the new value, or `null` to
  remove the key. A path whose parent is gone drops that edit. Two writers setting different keys
  of one record both keep their change. Edits never address array positions; apps order items by a
  key on each item, so concurrent moves do not fight.
- **Edits set, never toggle,** so a repeated or concurrent edit of the same line is idempotent and
  the later one in the linearized order wins.
- **An anchor that is gone drops that edit,** as a stale `del` is dropped today. The rest of the op
  still applies.
- **One patch op can edit several files**, all or nothing, like a batch.
- **Whole-file puts keep today's rule:** a stale put still becomes a conflicted copy. That is now
  only two people replacing the same file at once, not two edits to different lines.

The drive knows nothing about Markdown or what a record means: a patch is line edits on text or
path edits on JSON.

**Cost:** each patch rewrites the file's whole record in the view. Edits in one batch collapse into
one rewrite, but every reorder applies patches after the fork point again: the spike measured 1.15
to 1.6 record rewrites per edit with two peers, and a peer merging after a long time offline pays
for all its edits again. So a 10 KB file costs at least 10 KB of view history per edit, often more.
The inline cap bounds the record, not how often it is rewritten. Two levers, measured before format
1 is cut: a lower cap, and storing a file as chunks of lines so a patch rewrites only the chunks it
touches.

**Versions are per peer.** A view head names a position in this peer's view core, and its length
depends on how often the peer reordered. A `drive.version` from one device means nothing on
another. `checkout`, `diff`, `watch` and any cursor an app keeps are local to the device that made
them, and never travel in the drive or between devices.

## Hyperdrive parity

Missing, wanted:

- `watch([folder])` yields `[current, previous]` snapshots when the view moves under `folder`. Apps
  hang their index and views on it.
- `purge()` deletes every core of the drive from local storage (GC-04).
- `findingPeers()` and `update({ wait })` behave as in Hyperdrive.

Not planned: `truncate`, `getBlobsLength`, and other single-writer internals.

## Lessons from autopass

autopass is a multiwriter app on Autobase and beedrive is on Autobee, so it gives us shapes, not code.

Worth taking:

- **Pairing that hands over everything a joiner needs.** blind-pairing confirms the candidate with
  `{ key, encryptionKey }`, after the member has added the candidate's local key as a writer.
- **The invite is shared state**, so any writer's device can answer a joiner. Used once, then
  deleted. (autopass keeps it in its view; we keep it in a file, see Layering.)
- **Mirrors are shared state** too, so every device registers the same blind peers.
- **`suspend()` / `resume()`** on the swarm, the pairing and the store, for mobile.

Not to copy:

- Its router throws on an unknown op inside apply (STATE-06).
- An invite `expires` nothing can enforce. Apply has no clock (STATE-04), so expiry is checked by
  the member answering the candidate, outside apply.

## Layering

The drive stays transport free. A small companion, the way autopass wraps Autobase:

- opens Corestore (namespaced per drive), Beedrive and Hyperswarm, and joins the discovery key;
- runs blind-pairing invites and confirms with `{ key, encryptionKey }`;
- registers blind peers from the mirrors list;
- forwards `suspend` / `resume`.

Invites and mirrors are **files**, not drive ops: `/.companion/invite.json` and
`/.companion/mirrors.json`. They are only data every member should see, and a file is already that,
so the drive's op set stays about files and writers. The companion owns their format. The companion
is built in pond first and moved out when a second app needs it.

## Tests

- **Convergence after every multiwriter test (TEST-01):** once replication settles, equal raw
  collections on every peer and the same `auto.system.hash` (a diagnostics read, allowed in tests),
  plus equal bytes for every entry and no referenced blob cleared. View heads are never compared:
  they differ between peers with identical data.
- **Seeded fuzz plus chaos (TEST-02):** N writers, random put, del, rename, batch and
  add/remove-writer from a seed, random replication order, restarts mid-flow.
- **Misbehaving writers (TEST-10, STATE-06):** random bytes, unknown op ids, bad keys, out-of-range
  blobs. Only "applied" and "skipped" are allowed, and the drive applies the next valid op.
- **Newer format:** a peer meets an upgrade or envelope it does not know, goes read-only with
  `upgrade-needed`, and catches up on the new build.
- **Drain with the peer gone (TEST-11):** fast-forward, drop the peer, write locally: it applies
  offline.
- **Reclaim resumes:** kill the processor mid-pass, reopen, and nothing referenced is cleared and
  nothing superseded is left.
- **Version gates run at the version asked for (TEST-07)**, and every privileged op has a success
  test (TEST-08).
- **Spec guard and golden encodings (VER-02, TEST-09).**

## Milestones

0. **Spikes**, before the schema is cut. Each answers one question with a throwaway test:
   - Can a hyperdb index key on a nested field (`blob.blockOffset`) together with `blobs`?
   - What does `host.interrupt()` from apply do to the view, `writable`, local appends and a reopen?
   - Does an op skipped as invalid leave the view and the bee's flush state exactly as if it had
     never been in the batch, on every peer?
1. **Format 1:** envelope, stored version, feature table, upgrade and migrate ops, interrupt, bad-op
   handling, `versionField`s, writers collection with admins, blob index, `writer` and `of` on
   records, remove-writer, inline text and the patch op, `blobs/1`. Spec guard and golden
   encodings. One schema, cut once.
2. **Bookkeeping:** drop the update hook, the reclaim processor, `gc()` under a snapshot.
3. **Correctness:** conflict naming, convergence, fuzz, chaos and drain tests.
4. **Parity:** `watch`, `purge`, `findingPeers`.
5. **Companion,** in the roadmap app.

`reclaim-after-drain` is superseded by milestone 2. It is still better than `main`, so it can land
first or be dropped; nothing will build on it.

## Spike findings

Run against autobee 2.15.0 and hyperdb 6.11.2, on real Corestores, replicating where it matters.

**Blob index: yes, as a mapped, non-unique index.** (`test/spikes/blob-index.js`, branch
`spike-blob-index`.) A key array `['blobs', 'blob.blockOffset']` builds, but the generated code
reads `record.blob.blockOffset` with no guard, so inserting any entry without a blob (a symlink)
throws in apply and closes the drive. A `key: { type, map }` index whose map returns
`[{ blobs, blockOffset }]` for an entry with a blob and `[]` otherwise works: symlinks get no row,
replacing a blob moves the row, and the index replicates with the view. It must be non-unique: a
unique index keeps one row per blob, so after `putEntry(b, { blob: a.blob })` and `del(a)` it says
nothing points at the blob while `b` does, which is the GC-05 bug again. Non-unique appends the
primary key, so the question is `findOne(index, { gte: ref, lte: ref })`, one seek rather than a
`get`. `blobs: null` is indexed as a null core, so the drive's own blobs need their own lookup;
format 1 should write `blobs` on every entry that has a `blob`. The map function lives in a helpers
file the spec requires, so it is part of the format and changes only with a new index.

**Interrupt: stops this peer cleanly, but writes are not refused.** (`test/spikes/interrupt.js`,
branch `spike-interrupt`.) `host.interrupt(reason)` emits `interrupt` with the reason, sets
`auto.interrupted`, leaves the view head and earlier ops as they were, and does not close the drive;
reads keep working. The batch that interrupted is not applied (apply's transaction is closed). On a
second peer nothing changes: it applies the op and keeps going, and still replicates. Reopening on
the old build interrupts again, from the op stored locally; the new build then applies it and
everything after it. Two things the plan assumed and autobee does not do: `writable` stays `true`,
and `append()` after the interrupt resolves but only queues the op in memory, since the local core
is flushed in the drain that has stopped. Those ops never replicate and are gone on close; so is a
local op that itself interrupted. So "refuses writes" must be the drive's own check before every
append, `writable` must report `false` once interrupted, and the `interrupt` listener must be
attached before `ready()` so a reopen re-emits `upgrade-needed`.

**Skipping an invalid op: deterministic on every peer, with one correction.**
(`test/spikes/skip-invalid.js`, branch `spike-skip-invalid`.) A handler that returns without writing
leaves equal `@beedrive/files` and `@beedrive/drive` on two replicating peers, with the same
`auto.system.hash`, before and after a reopen, and ops after the skipped one in the same batch
apply. A batch of only skipped ops does not move the view head. The correction: view heads are not
comparable across peers at all. Each peer's view is its own core, and its length depends on how
often that peer reordered (3 against 4 in the same test with no skipped ops). The convergence check
(TEST-01) compares collections and `auto.system.hash`, not heads; and `drive.version` names a
position in this peer's view core, so it means nothing on another peer.

**Patch op: works, and costs more than one record per edit under concurrency.** (Same test.) Apply
can read a record, edit it and write it back within a transaction, and each op in a batch sees the
write of the one before; concurrent edits to different lines from two peers both land. Edits in one
batch collapse into one write of the record: five edits to a 10 KB record grew the view by 10.1 KB.
One edit per batch grew it by one record each. With two peers editing concurrently, the writer's
view grew by 1.15 records per edit and the other peer's by 1.6, because every reorder reapplies the
patches after the fork point and rewrites the record again. A peer that was offline for many edits
should pay for all of them again on merge (not measured), so "10 KB per tick" is the floor, not the
cost. The inline cap bounds the record, not how often it is rewritten.

## Releases

Releases are tags on the release key (`git+pear://<release key>/beedrive`), installed with
`npm install git+file://pear/0.<length>.<release key>/beedrive#<tag>`. `v0.1.0` to `v0.1.4` were
test releases of one commit, and their `package.json` says `1.0.1`. From the next release on,
`package.json` carries the tag's version in the commit the tag points at. The version stays 0.x
until format 1 has shipped in pond.

## Open questions

- Does any 1.1.0 drive hold data that has to survive? The plan assumes not.
- Should the companion be its own module from day one?
