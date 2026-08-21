# Obsidian Sync Plugin on beedrive — Feasibility & Plan

> Reviewed against beedrive HEAD, bare-sidecar/bare-stow, and the Obsidian plugin API (2026-08-21). Review corrections are folded in; see "Upstream filings" for beedrive bugs found during review.

## Context

Question: how hard would it be to build an Obsidian vault-sync plugin using beedrive (this repo — Holepunch's Autobee-backed multi-writer drive)?

Answer: **very feasible, moderate effort**. Beedrive is almost purpose-shaped for this: Hyperdrive-style API (`put/get/del/list/entry`), multi-writer (one writer key per device via `addWriter`), `version`/`checkout`/`diff` for incremental sync (the just-merged version-checkout-diff work), Dropbox-style conflicted-copy handling built into the apply logic (`lib/routes.js`), and `mirror-drive` interop with `localdrive` for bootstrap. Estimate: **~2 weeks for a Holepunch-familiar dev (~13–16 person-days), ~5–6 weeks (~26–30 pd) for someone new to both stacks**, desktop-only (Obsidian mobile has no Node — no path without a Bare port).

Three real challenges, none blocking:

1. **Native addons in Electron** — corestore 7 requires RocksDB (rocksdb-native), plus sodium-native, udx-native etc. Solved by running the whole stack in a **Bare sidecar** via `bare-sidecar` + `bare-stow`: no native code ever loads inside Electron, so the ABI question disappears. Remaining cost is distribution size (Bare runtime + `.bare` addons per platform).
2. **No watch API** — beedrive is the store, not a watcher, and autobee emits no event on view updates (`auto.on('update')` only fires on writable-status flips — verified `node_modules/autobee/lib/writers.js:125`). Remote change detection = **poll `drive.version` every 1–2 s** — it's a synchronous O(1) head read (`view.bee.head()`), so fast polling is free — then `diff(lastVersion)`. Local changes: Obsidian `vault.on(...)` events. Upstream ask: re-emit an event from beedrive's `_updateBee`.
3. **Cross-writer blob availability** — file bytes live in each writer's own Hyperblobs core and are never auto-copied. Policy (user-decided): **hybrid lazy** — metadata always syncs (entries/diff are metadata-only and cheap); markdown/small files eagerly download; large attachments are placeholders fetched on open. Caveat: a lazily-fetched file is unreadable if its author is offline at open time — surface as "pending", retry on peer connect.

## Architecture (recommended)

Thin Obsidian plugin (UI + vault-event forwarding) + **Bare sidecar process** owning the whole Holepunch stack and doing vault file I/O directly, built with `bare-sidecar` + `bare-stow`:

- **Use the npm releases** (`bare-sidecar@^0.5` — currently 0.5.4, `bare-stow@^0.1.5`). The ~/Dev/pear checkouts are reading material only: local bare-sidecar is 0.3.0 while bare-stow's generated harness requires ^0.5.0 (`new Sidecar(bundle, opts)` signature).
- **`bare-stow`** bundles the sidecar module graph (`core.js` exporting `start(ipc, ready)`) for the `bare-sidecar` target: one bundle + generated harness, `.bare` native addons offloaded as sibling files (target is `linked: false, offload: true`), with `bare-rpc` client/server wiring generated in (`--client bare-rpc --server bare-rpc`). Beedrive's own test suite already runs under Bare (`brittle-bare`), so the whole stack is first-class on this runtime.
- **`bare-sidecar`** ships the Bare runtime binary per platform (`prebuilds/<platform>-<arch>/bare`) and spawns it with the bundle; IPC is a duplex byte stream over stdio fd 3. The stow harness's `start()` resolves once the worker signals ready; `ipc.destroy()`/`terminate()` gives graceful shutdown, `'exit'`/`'error'` events give crash detection for restart-with-backoff.
- The Obsidian plugin (renderer) requires **only pure JS**: the stow harness + bare-sidecar + bare-rpc client. Zero native code in Electron — no ABI risk, crash isolation, trivial plugin hot-reload (terminate/respawn), no dependence on Obsidian's embedded Node.
- Sidecar wires: `Corestore(storePath)` → `Beedrive(store, { key })` → `Hyperswarm.join(drive.discoveryKey)`, `swarm.on('connection', c => drive.replicate(c))` (recipe in `test/index.js:507`, `test/helpers/index.js`). Vault file I/O via `bare-fs` directly on the vault path. **All paths passed to the sidecar must be absolute** — bare-sidecar sets no cwd, so the child inherits Electron's, not the vault's.

## Spike findings (2026-08-21, macOS)

The spike lives at `~/Dev/pear/obsidian-beedrive-sync` (test vault in `test-vault/`, headless tests in `test/smoke.js` — 3/3 pass):

- The full stack (corestore/RocksDB, beedrive, hyperswarm) boots and replicates across two Bare sidecar processes; two-writer addWriter flow converges in <1 s.
- **Local testnets need `firewalled: false`** on the DHT: cross-process loopback holepunch detection stalls the first dial for ~10 s (reproduced with plain Node too — not sidecar-specific). Production default (holepunching on) is untouched.
- Convergence needs a `drive.update()` pump — confirms the version-polling design.
- bare-rpc handlers must always return a buffer (returning undefined crashes the router's response encode).
- **Validation:** Keet and QV.AC ship exactly this architecture in production (`Resources/app/node_modules/bare-sidecar/prebuilds/<host>/bare <bundle> <argv-config>`), passing config via sidecar argv.
- RPC layer decision: the spike uses bare-rpc numbered commands; switch to **hrpc + hyperschema** at the start of milestone 3, before the RPC surface grows.

## Sync engine

Event-driven incremental with a **three-way state DB**; `mirror()` only for bootstrap (pure bidirectional mirror on a timer resurrects deletes):

- State DB (atomic JSON in plugin dir, excluded from sync): per-file `{hash, size, mtime}` last-synced base + `lastVersion` (`drive.version` head). If the state DB is missing/corrupt, fall back to join-merge semantics (hash-reconcile both sides, **never propagate deletes**) instead of treating everything as new.
- **Path mapping layer** (single module, used everywhere): beedrive keys are `/`-rooted (`unix-path-resolve`), Obsidian paths are relative with no leading slash. Also handles case-insensitive filesystems (two drive keys differing only in case collide on one disk file), Windows reserved names/invalid characters, and quarantines entries unrepresentable on the current platform (skip + surface, never crash the apply loop). Symlink entries: skipped in v1.
- Local→drive: vault events, debounced/coalesced → `drive.batch()` puts with `metadata: {mtime, hash}`. **Rename = read local bytes + `put(newKey)` + `del(oldKey)` in one batch.** Do NOT use the `putEntry(new, {blob: old...})` pointer-reuse trick: beedrive's supersede-GC clears the old key's blob without checking cross-references — verified permanent data loss for a sole writer (see Upstream filings). Bytes are local, so the re-put is an append, not a network cost.
- Drive→local: on version-poll change (1–2 s): iterate `diff(lastVersion)` (metadata-only, cheap). Per changed entry, apply the blob policy below — eager entries get `drive.download(entry.key)` (**pass the path string**: an object first-arg is treated as options and downloads the whole drive) then temp-file + atomic-rename write; lazy entries get a placeholder. Advance `lastVersion`. `downloadDiff` isn't used — it filters by folder only and can't express the extension/size-based eager tier.
- **Reorg safety:** autobase can move the view (reboot/fast-forward — `auto.on('move-to')`), invalidating a persisted `lastVersion`. Subscribe to `'move-to'` and wrap every `diff(lastVersion)` in a catch; on either, fall back to the full reconcile scan.
- Echo suppression: hash-compare against state DB before any write in either direction; single serialized queue (a file write and its state-DB update commit in the same job); idempotent by construction. Obsidian's watcher does fire vault events for the sidecar's external writes (external renames arrive as delete+create), so this loop-closing is load-bearing.
- Conflicts: beedrive handles concurrent same-file writes (conflicted-copy rename; replace beats delete). App-level local-dirty-vs-remote: keep local, write remote as local conflicted copy, upload local. **Active-file guard:** never apply a remote write to the file open in the active editor (its autosave would silently clobber it) — defer until editor-idle or leaf change.
- Startup: reconcile scan (Localdrive.list + drive.list vs state DB) covers changes made while Obsidian was closed; backfill downloads only the eager tier (see blob policy); periodic `drive.gc()` (the per-drain supersede sweep is capped at 64 blobs, so idle gc mops up after churn).
- `.obsidian/`: excluded by default (always exclude `workspace.json` and the plugin's own dir — the corestore and state DB live there; syncing RocksDB into itself would be catastrophic); opt-in allowlist for app.json/themes/snippets.

## Blob policy: hybrid lazy (user-decided)

Obsidian constraint: the vault is a real directory and `Vault.adapter` is not pluggable, so `entries`/`readdir` can power the sync engine and plugin views, but a file only shows in Obsidian's explorer/search/graph once something exists on disk. Hence:

- **Metadata always syncs.** The tree comes from `diff`/`entries`/`readdir` — no bytes needed to know what exists (`entry.value.blob.byteLength` gives size for UI).
- **Eager tier:** `.md` and files under a size threshold (setting, e.g. 5 MB) download immediately — notes, search, graph, backlinks and offline all work.
- **Lazy tier:** larger attachments materialize as zero-byte placeholders so the full tree is visible in Obsidian's explorer. Fetch triggers: `workspace.on('file-open')` on the placeholder; when a note opens, resolve its embeds via `metadataCache` and prefetch those attachments (embedded images never fire file-open); plus a per-file "Download" context-menu command (hover page-preview and open-in-default-app never fire file-open). After fetch: `drive.download(entry.key)` → atomic replace → mark real in state DB.
- **Placeholder safety:** state DB tracks the placeholder set; the upload path (including the startup reconcile scan) must hard-skip placeholder paths — never sync zero bytes over a real remote blob. A local modify event on a placeholder path (user overwrote it) promotes it to a real local change — upload wins normally.
- **Availability:** fetch with author offline → `BLOCK_NOT_AVAILABLE` → Notice + per-file pending state, retry on next peer connection; `drive.has(name)` powers a downloaded/online-only indicator (status bar / file badge).
- **Settings:** threshold slider, per-folder "always download", and a "full offline replica" toggle (`download('/')`) for users who want the old Dropbox behavior.
- `gc()` still runs on idle to sweep superseded blobs.

## Why drive→local apply exists (direct-read alternatives considered)

Could Obsidian read from the drive directly, skipping the drive→local writer? Not through any supported API — and the local dir is unavoidable anyway, because Obsidian _writes_ through its own `FileSystemAdapter` to a real directory (we observe its writes, we don't intercept them). A vault must be a real folder; `app.vault.adapter` has no registration point for a custom `DataAdapter` (desktop = FileSystemAdapter, mobile = CapacitorAdapter, hardcoded at vault open).

Two escape hatches exist, both rejected for v1:

- **Monkey-patch `app.vault.adapter` methods** (`read`/`readBinary`/`list`/`stat`/`write`…) to hit the sidecar. Unsupported and fragile: Obsidian also touches the real directory around the adapter (its own fs watcher, `getFullPath` consumers, plugin/theme loading), so you end up maintaining both worlds anyway, and every Obsidian update is a break risk.
- **FUSE mount** (sidecar exposes beedrive via fuse-native; the vault _is_ the mountpoint). Genuinely elegant — reads pull blocks on demand so lazy fetch falls out for free, writes are direct `put`s, no state DB, no echo problem. Rejected for v1 on install friction (macFUSE system extension on macOS, WinFsp on Windows), fuse-native maintenance status, and flaky fs-event delivery through FUSE mounts (Obsidian's watcher + metadataCache rely on them). Worth revisiting as a v2 mode.

So the drive→local applier stays, but note its true size: it is not a second sync system — it's the apply step of the one engine, ~a couple hundred lines, driven entirely by `diff(lastVersion)` telling it exactly which paths to write/delete. The drive remains the source of truth; the vault directory is effectively a checkout that Obsidian owns.

## Pairing: `bee://vault/` invites (implemented in spike, 2026-08-21)

Single-string invite, modeled on the qvac-workbench mesh (`assistant/lib/core/{mesh,invite}.ts`), implemented in the spike repo (`sidecar/{keys,invite}.js`, `schema.js`):

- **Hyperschema struct `@vault/invite`**: `vaultKey` (fixed32, the autobee bootstrap key), `seed` (fixed32), `fastForward` (`@vault/autobee-head` {key, length} — an oplog head from `auto.getMostRecentHead()`, only when the system view has length; consumed as autobee `bootFrom`), `additionalNodes` (ipv4Address[], from `swarm.dht.toArray()`), `blindPeers` (fixed32[], encoded but not yet wired). Encoded as `'bee://vault/' + z32(encode)`; decode lowercases first (sharing channels mangle case).
- **Seed derivation** (`crypto.namespace('beedrive-sync/vault', 2)`): `keyPair = crypto.keyPair(crypto.hash([KEYPAIR_NS, seed]))`, `encryptionKey = crypto.hash([ENCRYPTION_NS, seed])`, `discoveryKey = crypto.discoveryKey(keyPair.publicKey)`. The swarm joins the **derived** discoveryKey (not `drive.discoveryKey`), the corestore is namespaced by it, and autobee runs `encrypted: true` with the derived key.
- **Beedrive patch (local, needs upstreaming):** `encryptionKey` opt threaded into both Hyperblobs core opens (`index.js` local + `_getBlobs` remote) so file bytes are encrypted at rest — this closes the "plaintext blobs" gap for invite-created vaults. Verified end-to-end: a joiner with only the invite replicates and reads an encrypted vault (test/smoke.js).
- Holding an invite = read access (it contains the seed). Write access still granted per device via `addWriter(localKey)`. Seed persists host-side (Obsidian `saveData`), so the sidecar stays stateless.

## Security & limitations (state these in the README)

- **`drive.key` grants read access forever** — anyone holding it can replicate; there is no key rotation.
- **No writer removal exists** in beedrive today (dispatch spec has only put/del/genesis/add-writer). A lost/stolen device stays a writer. Device removal = create a new drive and re-pair the remaining devices. Consider an upstream `remove-writer` op.
- **Blobs at rest:** encrypted for invite-created vaults via the local beedrive patch (blob cores opened with the seed-derived `encryptionKey`); upstream the patch. Transport is Noise-encrypted (hyperswarm). An invite grants read forever (it carries the seed) — same no-rotation caveat as before.
- **Metadata log grows forever** — every put/del appends to the oplog and view; `gc()` reclaims blob blocks only. Fine for notes; document a "recreate drive to compact" escape hatch.
- **Version history is metadata-only** — superseded blobs are GC'd, so `checkout()` can list entries whose bytes are gone.

## Repo layout

```
obsidian-beedrive-sync/
  manifest.json                 isDesktopOnly: true
  esbuild.config.mjs            plugin main.js bundle only (obsidian external)
  src/main.ts                   lifecycle, harness.start()/restart, vault-event forwarding
  src/ui/{SettingsTab,PairingModal,StatusBar}.ts
  sidecar/core.js               stow entry: start(ipc, ready) → rpc + drive + engine
  sidecar/{drive,engine,state,paths,ignore}.js
  scripts/stow.mjs              bare-stow build (target bare-sidecar, client/server bare-rpc)
  scripts/release.mjs           per-platform payload packaging / first-run fetcher
```

Distribution: the payload is the Bare runtime binary + `.bare` addons per platform (the darwin-arm64 Bare prebuild is ~59 MB) — too big for the community store → per-platform first-run download from GitHub releases; BRAT/manual install initially.

## Milestones

1. **Spike (first, 1–2 d):** stow a minimal `core.js` (corestore + beedrive + hyperswarm) for the bare-sidecar target using the npm releases, boot it from a bare-bones Obsidian plugin via the harness, put/get over bare-rpc, two Obsidian instances replicate. macOS + Windows. The spike mainly proves the stow bundle + payload layout inside a plugin dir.
2. MVP one-way: "Sync now" via `localdrive.mirror(drive)` / `drive.mirror(localdrive)` (eager-all at this stage); paste pairing.
3. Continuous bidirectional engine (state DB, path mapping, diff apply + reorg fallback, echo suppression, conflict surfacing + active-file guard, .obsidian policy).
4. Hybrid blob policy: eager/lazy tiers, placeholders, file-open + embed prefetch + context-menu download, availability indicators.
5. UX: pairing modal, status bar, settings (threshold, always-download folders, full-replica toggle), payload fetcher.
6. Polish: gc scheduling, non-empty-vault join merge, metadata-only history browser, invite codes.

## Key risks

- Stow bundle of the full corestore/hyperswarm graph misbehaves (deferred resolutions, asset paths inside the plugin dir) → spike first; both tools are Holepunch's own and pre-1.0, so expect to chase versions.
- Distribution size (Bare binary + addons, tens of MB per platform) → first-run fetch from GitHub releases; not community-store friendly initially.
- RocksDB lock contention (two windows / crashed sidecar) → single-instance lockfile, friendly error.
- `lastVersion` invalidated by autobase reorg/fast-forward → `'move-to'` subscription + catch-and-rescan (see engine).
- Blob gap (lazy fetch while author offline, or writer drops mid-download) → catch `BLOCK_NOT_AVAILABLE`, per-file pending state + retry on peer connect, `drive.has()` indicator. Lazy tier makes this user-visible by design; the eager .md tier keeps actual notes immune.
- Placeholder leakage (zero-byte stub uploaded over a real remote blob) → placeholder set in state DB is checked on every upload path, including the startup reconcile scan.
- State-DB loss → join-merge fallback (never propagate deletes without a base).

## Upstream filings (beedrive)

1. **Blob GC ignores cross-references (data loss):** `_updateBee`'s supersede sweep clears a deleted key's blob without checking whether another key points at it — `putEntry(new, {blob: old})` + `del(old)` leaves the new entry with permanently missing bytes for a sole writer (`index.js:139-179`). Reproduced against HEAD.
2. **No event on view update:** nothing is emitted when the view drains; consumers must poll `version`. Ask: emit from `_updateBee`.
3. **Conflicted-copy rename bugs:** `key.replace(ext, …)` hits the first occurrence (misfires on `/notes.md/x.md`), and extensionless files get the marker prepended before the leading slash (`lib/routes.js:18-19`).
4. **`remove-writer` op** missing from the dispatch spec (host binding exists, no route).

## Verification

- Spike: two Obsidian vaults on one machine (separate configs), pair, edit both sides, confirm convergence + conflicted-copy on concurrent edit.
- Engine: unit-test engine/state/paths against a real Beedrive on `test-tmp` corestores under Bare (mirror beedrive's own test harness).
- Offline matrix: edit-while-closed, delete-vs-edit races, rename (assert bytes survive — regression for the GC bug), large attachment streaming, kill -9 the sidecar mid-sync and restart, state-DB deletion.
- Lazy tier: attachment over threshold appears as placeholder, opens → fetches → renders; open with author offline → pending Notice, resolves when peer returns; placeholder never uploaded (assert remote blob unchanged).
- Reorg: force a fast-forward (offline writer catches up), assert the engine rescans instead of throwing.

## Reference files

- `index.js` / `index.d.ts` — full API: version, diff, batch, putEntry, addWriter, download, mirror, gc
- `test/index.js:507` swarm replication recipe; `:193` localdrive mirror round-trip; `:95` conflict behavior
- `test/helpers/index.js` — swarm + replicate wiring to copy
- `lib/routes.js` — the entire conflict/delete policy (43 lines, worth reading)
- npm `bare-sidecar@0.5.x` — Bare runtime prebuilds + spawn/IPC duplex (fd 3); `bare-stow@0.1.x` — stow targets, harness `start()` lifecycle, bare-rpc generation, `--host` triples
