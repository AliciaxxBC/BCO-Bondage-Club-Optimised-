# BCO — Release History

Detailed historical record. The current verified snapshot lives in [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md); benchmark evidence and raw data live in `benchmarks/`. This file is historical and is not the source of current facts.

## v1.5.0 — 2026-12-30 — Performance recovery and engineering super-swarm

### Baseline

- Working tree `main` at `6eebf7d84db00f6210571426190b0e5a08d625c6` (v1.4.0), equal to `origin/main` at the start.
- Baseline `npm run check`: 36 test files / 605 tests passed, 19/19 distribution checks passed; `dist/bco.user.js` 190,149 bytes, sha256 `a1fbeddcdb8e8293bc5c0e75678e34b993c95bba431ec1274d9b538a839ca152`.
- Baseline artifact used for comparison: `git show 6eebf7d:dist/bco.user.js`.

### Root cause (source-verified against R135)

- The user-reported item-equip slowdown came from v1.4 preview warm-up work, not from the menu fast paths.
- R135 Appearance equip click (`Screens/Character/Appearance/Appearance.js:1541-1563`) calls `InventoryAllow` → `InventoryDisallow` (`InventoryReplaceAppearance`, `CharacterLoadEffect`, `PoseRefresh`) → `CharacterAppearanceSetItem` → `CharacterRefresh` → `DialogInventoryBuild` → `AppearancePreviewBuild` → `AppearanceMenuBuild`. Dialog grid reloads and item application (`DialogStruggleStop` success) also rebuild via `DialogInventoryBuild`.
- v1.4's `warmup` hook ran synchronously after `next(args)` inside `DialogInventoryBuild`: it selected up to 27 preview URLs, checked hidden items, built preview paths and enqueued them on every equip/grid rebuild. It then started game image loads/decodes in idle callbacks (with a 100 ms retry poll and one URL per idle step) while the player kept clicking. R135 `ImageCache` marks characters wearing a newly loaded asset `MustDraw = true` on load completion, adding redraw work during interaction.
- Menu fast-path overhead was real but small: old helper validation 176.962 ms vs new 157.337 ms per 100,000 calls (Node microbenchmark, 40 items, median of 9 alternating runs; about 1.8 µs per call). `CharacterRefresh` dominates required equip work and was not changed.
- Runtime queue source check: `ServerSendQueueProcess` runs every frame and after every `ServerSend`; a queued message only waits for the 14-message/1200 ms rate window or the next pump. No safe earlier wake-up exists without changing timing itself, so none was added.

### Wave 1 — five concurrent specialist workers

| Worker | Scope | Delivered |
| --- | --- | --- |
| 1 Item / menus | `src/optimisations/menus/`, `tests/menus/` | Compat gate in all three menu hooks; `InventoryReplaceAppearance` validation merged into one pass per side with identical safety checks; `DialogInventorySort` bound comparator; R135 equip-flow model tests (`tests/menus/equip-flow.test.js`); 5 files / 130 menu tests passed |
| 2 Cache / warm-up / images | `src/shared/warmup-scheduler.js`, `src/shared/cache-manager.js`, `src/optimisations/images/`, `src/optimisations/warmup/`, matching tests | Request-only `DialogInventoryBuild` hook; new bounded idle scheduler with passive input quiet pause, busy/hidden deferral, genuine-idle budget and task stats (strict genuine-idle policy tightened after audit: timeout callbacks deferred without work or retry); incremental adaptive selection (`preview-url.js`); one URL per warming slice; event-driven `CachedImage.loaded()` wait with single timeout; stale/room/dispose cancellation; 6 files / 147 tests passed |
| 3 Addon compatibility | `src/shared/addon-compat.js`, `tests/compat/`, `tests/integration/v15-addon-compat.test.js`, `AI/HOOK-COMPATIBILITY.md` | Lazy throttled `getPatchingInfo()` gate (2 s refresh, conservative fallback); 9 gate unit tests in Wave 1 (11 after the release audit added shared-helper tests); 7 built-artifact integration tests; compatibility matrix with evidence levels |
| 4 Runtime / networking | `src/optimisations/runtime/`, `src/optimisations/networking/`, matching tests | Queue flow verified and modelled (`tests/runtime/queue-behaviour.test.js`); compat gate on queue idle skip; `send-monitor` avoids redundant limit reads under sustained backpressure; `echo-monitor` checks numeric sender before reading `Player`; 6 files / 70 tests passed; Node monitor measurements all sub-1.5 µs/op |
| 5 Measurement | `tests/helpers/bc-chat-sim.js`, `tests/integration/v15.integration.test.js`, `scripts/benchmark-live-v15.mjs`, `scripts/benchmark-v15.mjs`, `benchmarks/`, `benchmarks/methodology.md` | Live v1.4-vs-candidate R135 harness (12 default equip samples, cold and settled scenarios, dialog apply workload, menus, warm-up counters/task duration, long tasks, rAF proxy, heap/cache snapshots, warming probe); Node synthetic benchmark; 16 integration tests; simulator extensions (`loaded()` Promise, synthetic interaction, call-order trace) |

### Lead integration

- Version bump to 1.5.0 in `src/shared/constants.js`, `package.json`, `package-lock.json`.
- Wired `createAddonCompatGate` in `src/core/bootstrap.js` and `src/core/registry.js` (`ctx.compat`, dispose, `getDiagnostics().compat` snapshot); added compat checks to `src/optimisations/rendering/text-wrap.js`.
- Updated historical v1.4 tests to the new async warm-up contract (request-only hook, selection slices, one image per warming slice, correct version expectation); no assertions weakened.
- Added the permanent AI engineering system: concise `AGENTS.md`, `AI/` knowledge base, 9 workflows, 8 skills under `.agents/skills/`, `AI/TASK-HANDOFF.md` template/checkpoint, `PROGRESS.md`, `AI_STATE.txt`, `scripts/check-ai-infra.js`, `npm run check:ai`.
- Rewrote/updated `README.md`, `QUICKSTART.md`, `ARCHITECTURE-MAP.md`, `docs/INTEGRATION-CONTRACT.md`; added `docs/V15-CONTRACT.md`.

### v1.5 test and benchmark evidence

- Independent audit: valuable findings fixed before release — timeout-only `didTimeout` callbacks now defer with no work and no retry timer (no timeout or `setTimeout` work slices); both URL length guards moved into `BCO_LIMITS`; one shared `targetIsExclusive` helper in `src/shared/addon-compat.js`; tautological version test fixed; `diag.compat` assertions added; live harness records artifact hashes and `diag.compat`; warming probe fixed so warm-off only suppresses BCO idle warm-up (not the game's preview draw).
- `npm run check`: 42 test files / 710 tests passed; 19/19 distribution checks passed. Artifact 218,993 bytes (42,121 bytes gzip, 6,583 lines), sha256 `ea8439e54d415be921260e27098b8659bd157e35a79e5bc497e370e00c3ee29f`. Size guard in `scripts/verify-dist.mjs` raised from 200 KB to 256 KB for the larger unminified build.
- Node synthetic (`benchmarks/v1.5-synthetic-results.md`): `InventoryReplaceAppearance` helper validation 2.881 → 2.628 µs/call (0.91×); collator sort 1.407 → 0.076 ms/sort; appearance cache hit 0.325 vs 9.627 ms base; `fragmentText` 67,632 → 0 measureText calls on hit passes; full synchronous 27-item preview selection 33.461 µs (p50) moved out of the hook.
- Headless live R135 (`benchmarks/v1.5-live-results.md`, raw `benchmarks/v1.5-live-raw.json`, not logged in, synthetic player, n=12, one run): equip total median 71.90 → 71.30 ms cold (−0.8%; mean 71.63 → 70.71), 75.60 → 74.10 ms after wait (−2.0%; mean 79.21 → 75.99); `DialogInventoryBuild` median 17.80 → 17.40 cold and 17.80 → 15.70 after wait. Scripted dialog apply total median 113.70 → 88.10 ms (mean 110.48 → 88.55, −19.9%); single run, large variance across runs, not a guaranteed speed-up. v1.4 queued 27 previews synchronously; v1.5 ran 0 slices during the 12 cold equip samples (`deferredInteraction` 12, `deferredNoIdle` 1, `taskSlices` 0) because headless Chrome granted no genuine idle. Live warming probe showed no BCO preload difference for the same reason. Whole-page long tasks 56/4,603 ms vs 56/4,293 ms (not normalized); rAF proxy noisy, not FPS.
- Regenerated `benchmarks/browser-results.md` and `benchmarks/results.md`. Historical v1.3/v1.4 reports unchanged.
- Evidence limits: live page runs are not logged-in gameplay, not real addon installs and not user hardware. Headless Chrome granted no genuine idle; genuine-idle selection/warming and warming benefit are verified only by deterministic tests with simulated idle deadlines, not observed live.

### Release

- Release commit, remote branch check and raw artifact verification are reported in the final handoff and recorded in [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md) / the v1.5.0 commit message. Never force-push or discard user work.

## v1.4.0 — Central cache budget, larger caches and predictive preview warming

- Added `src/shared/cache-manager.js` soft-budget cache accounting (300 MiB total headroom; menu 60 / appearance 60 / text 35 / images 110 / warmup 35 MiB category targets), exposed via `ctx.caches` and `BCO.getDiagnostics().caches`.
- Raised text caches to 2,048 entries each and the appearance map cache to 16 entries; added estimated-byte reporting.
- Added `warmup` module + `src/optimisations/images/image-warm.js`: observational `DialogInventoryBuild` hook selected up to 27 preview URLs and warmed them through the game's own `DrawGetImage`/`DrawImageCache` in idle callbacks, with `ScreenIsLoading` deferral, 8 s await timeout, 64 pending / 256 tracked / 110 MiB estimated bounds, room-leave cache clearing and dispose cancellation.
- Tests: 36 files / 605 tests; 19/19 distribution checks; artifact 190,149 bytes, sha256 `a1fbeddcdb8e8293bc5c0e75678e34b993c95bba431ec1274d9b538a839ca152`.
- Benchmarks: `benchmarks/v1.4-synthetic-results.md`, `benchmarks/v1.4-live-results.md` + raw JSON, `benchmarks/v1.4-report.md`. Live v1.4 menu results were mixed/noisy; the warming probe showed near-zero wait for later Cloth pages after warming. Known issue that led to v1.5: synchronous selection + background loads ran during equip clicks.
- 9 modules / 18 hooks.

## v1.3.0 — Faster menus

- Added `menu-cache` module: bounded `AssetGetAllAppearanceForCharacter` cache (4 entries in v1.3, raised to 16 in v1.4), reused `Intl.Collator` for `DialogInventorySort`, narrow `InventoryAllow` helper fast path for `InventoryReplaceAppearance`.
- Added `menu-preload` module: idle prefetch of 11 verified Character/asset text CSVs after game startup through the game's own `TextPrefetch`/`TextPrefetchFile` helpers.
- 8 modules / 17 hooks; v1.3 synthetic, JSDOM and live R135 comparison reports in `benchmarks/v1.3-*`.

## v1.2.0 — Sent-history fix and chat/rendering/runtime improvements

- Removed the v1.1 200-entry `ChatRoomLastMessage` trim and the `ChatRoomSendChat` history hook; R135 auto-punish items rely on its growing length, and full PageUp/PageDown recall is preserved.
- Chat pure-log fast path, collapsed-separator control cache and protected-only fast path, 300-slot ring archive, cheaper record extraction, cached chat log element.
- Nested-Map `fragmentText` cache and new `GetWrapTextSize` final-font cache; cheaper idle-pump skip with cached lexical queue; lazy 30 s TTL expiry for emitted echo entries; lower `send-monitor` overhead; long-session simulation.
- 6 modules / 14 hooks; 21 test files / 283 tests at release; artifact 116,784 bytes.

## v1.1.0 — Lightweight chat records, archive replies and first caches

- Retired messages stored as lightweight plain records in a 300-entry archive; archived `ChatRoomMessageGetById` lookup and temporary restored reply node for reply navigation; collapsed-section protection.
- `BCO.searchChat`; `fragmentText` bounded cache; idle `ServerSendQueueProcess` skip; R135 memo-cache cleanup after room leave; echo-confirmation diagnostics; module public API registry; six modules.
- Live startup smoke in `benchmarks/live-smoke.md` (headless Chrome R135, not logged in).

## v1.0.0 — Initial release

- 50-message active chat window, 300 detached-element archive, archive-aware reply lookup, 200-entry history cap (later removed in v1.2), chat input resize coalescing, room-leave character/memory cleanup, read-only networking diagnostics.
