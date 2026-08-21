# Obsidian Sync Plugin — Task Breakdown

Derived from [PLAN.md](PLAN.md). Execution order top to bottom; upstream filings are independent and can happen anytime, but do them early.

## 0. Upstream filings (independent, do early)

- [ ] File beedrive issue: blob GC supersede sweep ignores cross-references — `putEntry(new, {blob: old})` + `del(old)` permanently loses bytes for a sole writer (repro against HEAD, `index.js:139-179`)
- [ ] File beedrive issue: no event emitted on view update — ask for an event from `_updateBee` so consumers need not poll `version`
- [ ] File beedrive issue: conflicted-copy rename bugs in `lib/routes.js:18-19` — `key.replace(ext, …)` hits first occurrence, extensionless marker lands before the leading slash
- [ ] File beedrive issue: `remove-writer` op missing from the dispatch spec (host binding exists, no route)

## 1. Spike

- [x] Scaffold obsidian-beedrive-sync plugin with manifest.json (isDesktopOnly: true) and esbuild.config.mjs bundling src/main.js only (obsidian external)
- [x] Write sidecar/core.js `start({rpc}, ready)` that opens Corestore + Beedrive and answers a ping RPC
- [x] bare-stow build (npm script) for the bare-sidecar target with bare-rpc client/server generation and offloaded .bare addons, on npm bare-sidecar@^0.5 + bare-stow@^0.1.5
- [x] Boot the sidecar from src/main.js via the stow harness and verify the ping RPC round-trips inside Obsidian (verified in test-vault/ 2026-08-21)
- [x] Add put/get RPC methods and verify a byte round-trip through the sidecar drive, passing all paths absolute (verified headless in test/smoke.js)
- [x] Add Hyperswarm join(drive.discoveryKey) + replicate-on-connection in the sidecar (local testnets need `firewalled: false` — cross-process loopback holepunch stalls ~10s otherwise)
- [x] Two sidecar processes pair + replicate (verified headless in test/smoke.js via invite join; single-vault flow verified in-app 2026-08-21 — two-Obsidian-instance run deferred, covered by tests)
- [x] Verify the payload layout (Bare binary + .bare addons inside the plugin dir) loads and spawns on macOS
- [ ] Repeat the spike boot + replication check on Windows

## 2. MVP one-way

- [x] Write sidecar/paths.js: vault-relative ↔ /-rooted drive-key mapping (unix-path-resolve), used by every other module
- [x] Extend paths.js with case-insensitive collision detection, Windows reserved-name/invalid-char checks, and quarantine of unrepresentable entries (skip + surface, never crash)
- [x] Write sidecar/ignore.js: exclude .obsidian/, .git/, .trash/ and .DS_Store (plugin dir + workspace.json fall under .obsidian)
- [x] Implement "Sync now" upload command: localdrive.mirror(drive) with ignore filter, prune: false (deletes wait for the engine)
- [x] Implement "Sync now" download command: drive.mirror(localdrive), eager-all, unrepresentable/case-collision keys skipped and reported
- [x] Implement `bee://vault/` invite pairing: hyperschema `@vault/invite` (vaultKey/seed/fastForward/additionalNodes/blindPeers), seed-derived encryptionKey + swarm keypair, INVITE + invite-join RPCs (done 2026-08-21; replaces two-code paste pairing)
- [x] Patch beedrive: thread `encryptionKey` into local + remote Hyperblobs cores (local working-tree change in ../beedrive — needs a PR + its own beedrive test)
- [ ] Upstream the beedrive encryptionKey patch with a test (encrypted put/get + cross-writer replication)
- [x] Obsidian commands: Connect to swarm, Copy invite, Join vault from clipboard invite, Show status (version/localLength/blobs/peers), sidecar stderr piped to devtools console
- [ ] Wire invite `additionalNodes` into DHT bootstrap/addNode and `blindPeers` into blind-peering on join
- [x] Friendly error on store lock contention (RocksDB's own lock caught in INIT — no second lockfile needed)
- [x] Handle sidecar 'exit'/'error' in main.js with restart-with-backoff (1s→30s), and terminate cleanly on plugin unload
- [x] Test: two vaults pair, "Sync now" both directions converges (ignores respected), and a concurrent same-file edit yields a conflicted copy

## 3. Continuous bidirectional engine

- [x] Replace the numbered-command RPC with hrpc + hyperschema (schema.js → spec/hyperschema + spec/hrpc; send-only vaultEvent/activeFile/notify commands)
- [x] Write sidecar/state.js: atomic-JSON state DB with per-file {hash, size, mtime} base + lastVersion
- [x] Implement join-merge fallback for missing/corrupt state DB: hash-reconcile both sides, never propagate deletes without a base
- [x] Forward vault events (create/modify/delete/rename, TFolder-filtered) + active-leaf-change from main.js over RPC
- [x] Implement local→drive applier: debounce/coalesce vault events into drive.batch() puts with metadata {mtime, hash}
- [x] Implement rename as read-local-bytes + put(newKey) + del(oldKey) in one batch — never the putEntry blob-reuse trick
- [x] Remote change detection: autobee drains remote ops autonomously (_updateBee runs per drain) and the view bee emits 'update' per drain — the engine reacts to those events, with a 1.5 s heartbeat for deferred retries; no drive.update() polling needed
- [x] Implement drive→local applier: per diff entry, drive.get(key, { timeout }) then temp-file + atomic-rename write (or delete), then advance lastVersion; unavailable blobs go to a deferred-retry set
- [x] Subscribe to autobase 'move-to' and wrap every diff(lastVersion) in a catch — both fall back to a full reconcile scan
- [x] Implement echo suppression: hash-compare against the state DB before any write in either direction
- [x] Serialize the engine through a single scope-lock queue where a file write and its state-DB update commit in the same job
- [x] Implement app-level conflict rule for local-dirty vs remote: keep local, write remote as a local conflicted copy, upload local
- [x] Implement active-file guard: defer remote writes to the active-editor file until the leaf changes (deferred set retried each pump)
- [x] Implement startup reconcile scan (walk + drive.list vs state DB) covering changes made while Obsidian was closed
- [x] Schedule periodic drive.gc() (10 min) to mop up superseded blobs beyond the 64-per-drain cap
- [ ] Add the .obsidian opt-in allowlist (app.json/themes/snippets) to ignore.js
- [x] Engine/state/paths exercised against real Beedrives through the sidecar harness (test/smoke.js, DEBUG_ENGINE=1 streams both sidecars)
- [x] Unit-test paths.js: round-trips, case collisions, reserved names, quarantine behavior
- [x] Test rename end-to-end and assert bytes survive on the renamed key (regression for the upstream GC bug)
- [x] Test echo suppression: watcher echo of an applied write does not re-upload (localLength stable)
- [x] Test offline matrix: edit-while-closed reconciles on restart; state-DB deletion triggers join-merge with no delete propagation (delete-vs-edit race covered at drive level by the conflict test)
- [ ] Test crash recovery: kill -9 the sidecar mid-sync, restart, assert convergence
- [ ] Test reorg: force a fast-forward (offline writer catches up), assert the engine rescans instead of throwing

## 4. Hybrid blob policy

- [ ] Implement eager/lazy classification: .md and files under the size threshold are eager, larger attachments lazy
- [ ] Restrict the drive→local applier and startup backfill to downloading only the eager tier
- [ ] Materialize lazy entries as zero-byte placeholders tracked in a state-DB placeholder set
- [ ] Hard-skip placeholder paths on every upload path, including the startup reconcile scan
- [ ] Promote a placeholder to a real local change on a local modify event (user overwrote it — upload wins normally)
- [ ] Implement fetch-on-open: workspace.on('file-open') on a placeholder → download(entry.key) → atomic replace → mark real in state DB
- [ ] Implement embed prefetch: on note open, resolve embeds via metadataCache and fetch those placeholder attachments
- [ ] Add a per-file "Download" context-menu command for placeholders (covers hover-preview and open-in-default-app)
- [ ] Handle BLOCK_NOT_AVAILABLE on fetch: Notice + per-file pending state, retry on next peer connection
- [ ] Wire drive.has(name) into a downloaded/online-only indicator exposed over RPC
- [ ] Test lazy tier: over-threshold attachment appears as a placeholder, opening it fetches and renders
- [ ] Test author-offline fetch: pending Notice shown, resolves when the peer returns
- [ ] Test placeholder safety: reconcile scan with placeholders present never uploads zero bytes (assert remote blob unchanged)

## 5. UX

- [ ] Build PairingModal: show/paste codes, addWriter progress, writable confirmation
- [ ] Build StatusBar: sync state, pending-download count, availability/file badge from drive.has
- [ ] Build SettingsTab: size-threshold slider, per-folder always-download list, full-replica toggle, .obsidian allowlist
- [ ] Wire always-download folders into the eager classifier and the full-replica toggle to download('/')
- [ ] Write scripts/release.mjs: package per-platform payloads (Bare runtime + .bare addons) as GitHub release assets
- [ ] Implement the first-run payload fetcher: download + verify the platform payload from GitHub releases into the plugin dir
- [ ] Set up BRAT/manual install docs and the release workflow
- [ ] Test the first-run flow on clean macOS and Windows machines: payload fetch, sidecar spawn, pair, sync

## 6. Polish

- [ ] Implement non-empty-vault join: joining an existing drive with pre-existing local files runs join-merge semantics
- [ ] Build the metadata-only version-history browser (checkout/entries), marking entries whose superseded bytes are GC'd
- [ ] Implement single invite-code pairing over a derived swarm topic, replacing the two-code paste as the default
- [ ] Write the README security & limitations section: drive.key grants read forever, no writer removal (recreate + re-pair), plaintext blobs at rest, unbounded metadata log with recreate-to-compact escape hatch, metadata-only history
