# beedrive tasks

Derived from [PLAN.md](PLAN.md). Top to bottom; each task is its own branch.

## 0. Open branches

- [ ] Land or drop `reclaim-after-drain` (superseded by milestone 2)
- [ ] Delete the merged `version-checkout-diff` branch
- [ ] 4 tests fail on `main` with a fresh install (autobee 2.15.0, hyperdb 6.11.2): 22, 23, 26 (update hook clearing blobs) and 31 (checkout reads the drive as it was). Find out why; 22/23/26 go away with milestone 2, 31 does not

## 0. Spikes (throwaway tests, findings written into PLAN.md)

- [x] hyperdb index on `(blobs, blob.blockOffset)`: possible, and how (`spike-blob-index`)
- [x] `host.interrupt()` from apply: view, `writable`, local appends, reopen (`spike-interrupt`)
- [x] An op skipped as invalid leaves view and flush state as if it never existed, on every peer (`spike-skip-invalid`)
- [ ] Measure patch cost for a peer merging after many offline edits; decide the inline cap and whether files are chunked

## 1. Format 1

- [x] Spec guard: fresh build matches committed `spec/`, definitions append-only on the last release tag (`spec-guard`)
- [ ] Switch the append check to the first format 1 release once it is tagged
- [ ] Op envelope: `uint format` before the hyperdispatch message
- [ ] `version` on `@beedrive/drive`, written by genesis from `opts.version`
- [ ] Feature table, append-only and unique, checked in handlers and before every append
- [ ] `@beedrive/upgrade` (monotonic) and `@beedrive/migrate { from, to }` in the same batch
- [ ] Interrupt on a newer format or version; listener attached before `ready()`; `upgrade-needed` event; `writable: false`; every write path throws `UPGRADE_NEEDED`
- [ ] Every op is interrupt, skipped or applied: decode in a try, validate every field, identity from `node.writer.key`
- [ ] `versionField` on every collection
- [ ] `@beedrive/writers` with `admin`; genesis makes the creator admin
- [ ] Only admins add, remove or promote; last admin and last writer protected; self-removal allowed
- [ ] `@beedrive/remove-writer`
- [ ] `@beedrive/files-by-blob`: mapped, non-unique, `findOne` lookup; every entry with a blob writes `blobs`
- [ ] `writer` on file records; conflicted copies record `of`
- [ ] Inline text files under 64 KB: `put(name, buf, { inline: true })`, read paths unchanged
- [ ] `@beedrive/patch { key, edits }`: anchored set / insert / delete of lines, applied in apply, several files all or nothing
- [ ] JSON inline files (`{ inline: 'json' }`) and `{ path, set }` edits by JSON Pointer; no array positions
- [ ] Test: two offline writers set different keys of one JSON file, reconnect, both hold
- [ ] Test: two offline writers patch different lines of one file, reconnect, both edits hold, no conflicted copy
- [ ] Test: a patch whose anchor is gone drops that edit only
- [ ] Local blobs core named `blobs/1`; tests open two drives on one store via `store.namespace()`
- [ ] Golden encodings of every op and record
- [ ] `package.json` version matches the release tag

## 2. Bookkeeping

- [ ] Remove the `update` hook and `_soleWriter`'s `auto.system` walk
- [ ] Reclaim processor: local marker, diff under a snapshot with timeouts, index check, settled clears, marker moves past finished work only
- [ ] Unreadable marker falls back to one full `gc()` pass
- [ ] `gc()` under one snapshot with read timeouts
- [ ] Test: kill reclaim mid-pass, reopen, nothing referenced cleared, nothing superseded left
- [ ] Test: rename via `putEntry` then delete the old name keeps the bytes, one writer and two

## 3. Correctness

- [ ] Conflict marker before the basename's extension; next free name when taken
- [ ] Convergence helper run at the end of every multiwriter test: collections and `auto.system.hash`, never heads
- [ ] Seeded fuzz of concurrent ops with restarts
- [ ] Misbehaving writer tests: random bytes, unknown ids, bad keys, out-of-range blobs, non-admin add/remove
- [ ] Newer-format test: old peer goes read-only, catches up on the new build
- [ ] Drain-with-peer-gone test
- [ ] Success test for every privileged op; version gates assert the effective version

## 4. Hyperdrive parity

- [ ] `watch([folder])` yielding `[current, previous]`
- [ ] `purge()` deleting every core of the drive
- [ ] `findingPeers()` and `update({ wait })` as in Hyperdrive
- [ ] README and `index.d.ts` for all of the above

## 5. Companion (in pond)

- [ ] Corestore namespaced per drive + Beedrive + Hyperswarm on the discovery key
- [ ] blind-pairing invites in `/.companion/invite.json`, confirm with `{ key, encryptionKey }`, single use, expiry checked by the answering member
- [ ] Blind peers from `/.companion/mirrors.json`
- [ ] `suspend()` / `resume()`
