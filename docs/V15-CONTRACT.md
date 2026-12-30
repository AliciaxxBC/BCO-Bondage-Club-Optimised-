# BCO v1.5 Contract — Performance Recovery and Engineering System

Design record for v1.5.0, with a v1.5.1 addendum. Current module/context contract and verified game facts live in [`INTEGRATION-CONTRACT.md`](INTEGRATION-CONTRACT.md); current live values live in [`../AI/CURRENT-STATE.md`](../AI/CURRENT-STATE.md). v1.4 details remain in [`V14-CONTRACT.md`](V14-CONTRACT.md).

## v1.5.1 addendum (current production behaviour)

- **Production does not import or register `warmup`.** Shipped build: **8 modules / 17 SDK hooks**, no `DialogInventoryBuild` hook, no warm-up input listeners, no idle callbacks, no `image-warm.images` provider. `src/optimisations/warmup/`, `src/optimisations/images/`, `src/shared/warmup-scheduler.js` and their unit tests remain as an optional, disabled experiment.
- **Why:** R135 `ImageCache._refreshCharactersForImage` (`Scripts/ImageCache.js:774-822`) marks characters wearing a loaded asset `MustDraw = true`. Even request-only genuine-idle preview warming starts game image loads whose completion adds character redraws. An earlier headless instrumentation probe of the v1.5.0 artifact (2,279-byte prefix with a stubbed 8 ms genuine-idle callback and a `_refreshCharactersForImage` wrapper) observed 53 task slices at the warm-wait checkpoint (81 by run end), 18 previews loaded, 63 character-refresh calls (41 for previews) and 18 `MustDraw` flags. Headless runs without genuine idle hid this cost. Removing production warm-up restores v1.2-level interaction work while keeping the addon gate, cache manager, larger caches, menu fast paths, `menu-preload`, networking and chat improvements.
- **Other v1.5.1 changes:** appearance-map cache hits compare stored structured inputs directly (no signature string) and include `Asset` table length; echo monitor skips sender/`Player`/`Dictionary` reads when the pending list is empty; optional warm-up scheduler clears its handle after timeout/no-idle and does not re-arm on input events (unit-tested only; not registered).
- **Verification:** 42 test files / 704 tests; built-artifact integration tests assert 8 active modules, 17 hooks, no `warmup` module and no `DialogInventoryBuild` hook, plus no preview/hidden/image/idle/timer work from `DialogInventoryBuild` or input. Live v1.2.0-vs-v1.5.1 report: [`../benchmarks/v1.5.1-live-results.md`](../benchmarks/v1.5.1-live-results.md) (raw: `benchmarks/v1.5.1-live-raw.json`).
- Sections below preserve the v1.5.0 design record. Where sections 1, 3.3, 3.4, 3.6, 4 and 6 describe `warmup` as production or say 9 modules / 18 hooks, this addendum supersedes them.

## 1. Goal and constraints

Primary goal: restore and improve item-equipping responsiveness that regressed after v1.4, while keeping v1.3/v1.4 speed gains, addon compatibility, visual/functional equivalence and bounded CPU/memory use.

Constraints:

- No gameplay, appearance, animation, quality, menu, validation, protocol, rate-limit or addon behaviour changes.
- Official Mod SDK v1.2.0 only, one `BCO` registration, `api.hookFunction` only, no `patchFunction`, no bundled SDK.
- No permanent timers, polling or rAF loops; all limits in `src/shared/constants.js`.
- No UI, settings or public API additions; no new hooks (stays 9 modules / 18 hooks).
- The 300 MiB cache budget remains soft headroom/upper guardrail; never dummy allocation.
- Fast paths must not silently skip another addon's hook; compatibility checks must not scan per interaction.

## 2. Root cause

R135 equip path (`Screens/Character/Appearance/Appearance.js:1541-1563`):

`InventoryAllow` → `InventoryDisallow` (`InventoryReplaceAppearance` on the `InventoryAllow` helper, `CharacterLoadEffect`, `PoseRefresh`) → `CharacterAppearanceSetItem` → `CharacterRefresh` → `DialogInventoryBuild` → `AppearancePreviewBuild` → `AppearanceMenuBuild`.

Dialog grid reload (`Scripts/Dialog.js`) and `DialogStruggleStop` success also end with `CharacterRefresh` and `DialogInventoryBuild` (+ `GetClickStatus`/`InventoryDisallow` per item).

What changed in v1.4 on that path:

1. `warmup` post-`next` hook in `DialogInventoryBuild` synchronously inspected up to 27 `DialogInventory` items, checked hidden items, built preview URLs and enqueued them on every equip and grid rebuild.
2. The image-warm controller then started preview loads via `DrawGetImage`/`DrawImageCache.get` in idle callbacks (one per callback, 100 ms polling while waiting) while the player interacted. R135 `ImageCache` marks matching characters `MustDraw = true` when a load completes, causing extra character redraw work during interaction.
3. Menu fast paths (appearance cache, sort, helper snapshot) were already cheap relative to required work; helper validation was reduced in v1.5 as an incremental gain.
4. `CharacterRefresh` (about 55–61 ms median in the headless R135 harness) is required game work and was not cached or skipped.

## 3. Contracts

### 3.1 New constants (`src/shared/constants.js`)

| Constant | Value | Purpose |
| --- | ---: | --- |
| `WARMUP_TASK_BUDGET_MS` | 4 | Soft target for one warm-up slice on the main thread |
| `WARMUP_IDLE_MIN_REMAINING_MS` | 1 | Minimum remaining idle time before a slice may run |
| `WARMUP_SELECT_BATCH_ITEMS` | 8 | Starting/maximum candidates inspected per selection slice (adaptive 1..8) |
| `WARMUP_INTERACTION_QUIET_MS` | 750 | Quiet time after input before warm-up may run |
| `ADDON_COMPAT_REFRESH_MS` | 2000 | Maximum age of SDK compatibility metadata before lazy refresh |
| `IMAGE_WARM_MAX_URL_LENGTH` | 1024 | Defensive maximum accepted preview URL length in the warm controller |
| `IMAGE_WARM_MAX_PREVIEW_URL_LENGTH` | 512 | Defensive maximum length of a constructed preview URL accepted by selection |

Existing image-warm limits remain (`IMAGE_WARM_MAX_ENTRIES` 256, `IMAGE_WARM_MAX_PENDING` 64, `IMAGE_WARM_MAX_PER_BUILD` 27, `IMAGE_WARM_MAX_ESTIMATED_BYTES` 110 MiB, `IMAGE_WARM_IDLE_TIMEOUT_MS` 2000, `IMAGE_WARM_BUSY_RETRY_MS` 750, `IMAGE_WARM_LOAD_RETRY_MS` 100, `IMAGE_WARM_AWAIT_TIMEOUT_MS` 8000). The two URL length guards moved from module-local constants into `BCO_LIMITS`.

### 3.2 Addon compatibility gate (`src/shared/addon-compat.js`)

`createAddonCompatGate({ win, now, refreshMs = ADDON_COMPAT_REFRESH_MS, selfName = 'BCO' })` → `{ isTargetExclusive(target), hasExternalHooks(target), refresh(), snapshot(), dispose() }`.

- Reads `win.bcModSdk.getPatchingInfo()` lazily at most once per refresh interval using the injected clock; no timers, listeners or DOM.
- `isTargetExclusive(target)` is true only when metadata is readable and no non-BCO name appears in `hookedByMods`/`patchedByMods` for that target. Missing/throwing/malformed metadata → false (delegate).
- `hasExternalHooks` is conservative true when unknown.
- `snapshot()` → `{ available, checkedAt, externalTargets }` (detached), exposed at `BCO.getDiagnostics().compat`; `dispose()` clears and stays conservative.
- Shared helper `targetIsExclusive(compat, target)` exported by the same file: `null`/`undefined` compat (standalone unit tests) allows the historical fast path; a present but malformed or throwing service returns false (delegate); otherwise the result must be strictly `true`. All fast-path controllers use this one helper; `src/optimisations/menus/compat-gate.js` re-exports it.
- Fast-path hooks check the gate before skipping `next(args)`: `fragmentText`, `GetWrapTextSize` (`src/optimisations/rendering/text-wrap.js`), `ServerSendQueueProcess` (`src/optimisations/runtime/server-queue.js`), `AssetGetAllAppearanceForCharacter`, `DialogInventorySort`, `InventoryReplaceAppearance` (`src/optimisations/menus/*`). Missing `compat` in standalone unit tests keeps the old fast path; production always wires `ctx.compat`.
- Core: `bootstrap.js` creates the gate, passes it to `createRegistry` (`ctx.compat`), disposes it, and exposes its snapshot; `registry.js` adds `compat` to every module context.

### 3.3 Warm-up scheduler (`src/shared/warmup-scheduler.js`)

- One pending handle (one `requestIdleCallback({ timeout: IMAGE_WARM_IDLE_TIMEOUT_MS })` or one quiet-wait/retry timer) per scheduler. There is no `setTimeout(0)` work-slice fallback: if `requestIdleCallback` is missing or throws, the scheduler counts unavailability once and runs no work.
- Passive capture listeners for `pointerdown`, `keydown`, `wheel`, `touchstart` on `win` (or `document`) record last interaction time; removed on dispose. New input cancels a pending idle/quiet step and schedules one quiet wait for the remaining quiet time.
- Policy: work runs only on genuine idle time — `deadline.didTimeout !== true` and at least `WARMUP_IDLE_MIN_REMAINING_MS` remaining — with budget = min(`WARMUP_TASK_BUDGET_MS`, remaining). *(v1.5.1 update, supersedes this paragraph: timeout-only callbacks and too-short non-timeout deadlines clear the callback with no work and no retry timer, incrementing `deferredNoIdle`; input events do not re-arm; only a fresh `schedule()` call arms again.)* `isBusy()` (screen loading or hidden) uses one `IMAGE_WARM_BUSY_RETRY_MS` wait; active interaction defers with one quiet-wait timer. Production does not register this scheduler.
- Measures each slice with the injected clock; returns `tasks`, `totalTaskMs`, `maxTaskMs`, `lastTaskMs`, `avgTaskMs`, `budgetExceeded`, `deferredInteraction`, `deferredBusy`, `deferredNoIdle`, `errors`, `unavailable`, `pendingKind`, `pendingReason`.
- `cancel()`/`dispose()` remove handles and listeners; callback errors are counted and never escape.

### 3.4 Warm-up hook and image-warm controller

- `warmup` hook (`DialogInventoryBuild`, priority 0): calls `next(args)` once, returns result unchanged, lets base errors propagate. After normal return, only when `CurrentModule === 'Character'`, `CurrentScreen === 'Appearance'`, `DialogInventory` is a non-empty array and `AssetGetPreviewPath` exists, it records `{ C, items, focusGroup }` via `controller.requestSelection`. No preview path, hidden check, dynamic suffix, URL build, enqueue or image request happens in the hook.
- `requestSelection` ignores requests outside `Character/Appearance`; ignores an identical in-progress/completed inventory reference, `C`, focus group and screen (still calling `scheduleWork()` so deferred work can resume without a rescan); supersedes unfinished selection (counting cancelled candidates); drops queued URLs when focus group or screen changes; schedules one slice.
- Selection runs in idle slices inspecting at most adaptive `selectBatch` (starts `WARMUP_SELECT_BATCH_ITEMS`, halves on budget overrun, grows back when under half budget) items, capped at 27 per build, using `selectPreviewUrl` (same rules as v1.4: hidden skip, malformed skip, dynamic suffix, relative path validation, full selection URL used for cap/list). Selection state validates screen/module and inventory array identity before each slice; stale context cancels selection/queue.
- Warming starts at most one URL per slice via `win.DrawGetImage` preferred, then `win.DrawImageCache.get`. Cache hits in game are skipped/deduped (`skippedExisting`). Queue/tracked/existing bounds: 64 pending, 256 tracked, 110 MiB estimated decoded bytes. Awaits the game entry's `loaded()` Promise when available with one `IMAGE_WARM_AWAIT_TIMEOUT_MS` timeout; timeout marks `timedOut` and keeps the URL tracked so it is never requested again. Fallback `IMAGE_WARM_LOAD_RETRY_MS` timer is used only when no Promise is available. Never creates `Image`, calls `.decode()`, or deletes/clears/unloads game images.
- Room clear (`clearRoomScoped` via `trimTo`/`clear`) and dispose drop only BCO selection/queue/tracking/estimate and cancel handles; manager entries = `tracked + queue + selectionPending`. ClearPending drops queued/in-progress selection only.
- Stats: all v1.4 keys (`started`, `unavailable`, `pending`, `warmed`, `loaded`, `failed`, `timedOut`, `skippedExisting`, `skippedBudget`, `deferred`, `errors`, `estimatedLoadedBytes`, `trackLimit`, `tracked`, `maxEstimatedBytes`) plus `selectionPending`, `selectionCancelled`, `taskSlices`, `maxTaskMs`, `avgTaskMs`, `budgetExceeded`, `deferredInteraction`, `deferredBusy`, `deferredNoIdle`. `pending` remains queue length; `deferred` is the sum of the three deferral counters.

### 3.5 Menu fast paths

- `InventoryReplaceAppearance`: one validation pass per side (`snapshotMatchesItems`) checking reference/order, object shape, `Asset` reference, Property/Color/Difficulty/Craft normalization, asset-table identity/length/anchors; any mismatch or error calls base once; fresh snapshot stored only on successful base call. `targetIsExclusive` gate added.
- `DialogInventorySort`: one lazily bound `collator.compare`; same collation options, string-only fast condition, `undefined` return; gate added.
- `AssetGetAllAppearanceForCharacter`: gate checked before key building/cache lookup; key/LRU/fresh Map+arrays/accounting unchanged.
- Shared helper `targetIsExclusive(compat, target)` is exported by `src/shared/addon-compat.js`; menu, runtime/queue and rendering-text controllers all import it, and `src/optimisations/menus/compat-gate.js` re-exports it.

### 3.6 Runtime and networking

- `createQueuePumpSkipper` accepts `compat` (wired from `ctx.compat`) and skips the base pump only when queue is readable, empty and the target is exclusive. Non-empty, unreadable, external hook, throw → `next(args)` once. No wake-up timer or protocol change.
- `send-monitor`: in sustained backpressure (`saturated` and queue > 0) returns before re-reading rate-limit values; episode/counter semantics unchanged. `echo-monitor`: checks numeric `data.Sender` before reading `Player`. Hooks still always call `next(args)` and preserve results/errors.

### 3.7 Core diagnostics and tests

- `BCO.getDiagnostics()` includes `compat` snapshot; standalone skipped/failed controller returns `compat: null`.
- Unit tests: `tests/compat/`, `tests/menus/equip-flow.test.js`, `tests/menus/*.test.js`, `tests/images/image-warm.test.js`, `tests/warmup/warmup-scheduler.test.js`, `tests/warmup/warmup-images.test.js`, `tests/warmup/warmup-module.test.js`, `tests/runtime/server-queue.test.js`, `tests/runtime/queue-behaviour.test.js`, `tests/networking/*.test.js`.
- Integration: `tests/integration/v15.integration.test.js` (16 tests: startup/hooks/stats, deferred warm-up with no sync path/hidden/image work, interaction pause/resume, screen-change cancellation, Appearance equip call order, helper/menu invalidation, base error propagation, compat external hooks before/after, external error propagation, no-addon fast paths, room-leave cleanup, dispose/re-init, missing optional functions, no traffic/history change) and `tests/integration/v15-addon-compat.test.js` (7 tests). Historical v1.4 tests updated to async warm-up contract.
- R135 source cache used during the cycle: `.freebuff/r135-src/` (git-ignored; not part of the repo).

## 4. Benchmark plan and evidence levels

| Level | Harness | Output |
| --- | --- | --- |
| Node synthetic | `node scripts/benchmark-v15.mjs` | `benchmarks/v1.5-synthetic-results.md` |
| Headless live R135 (not logged in, seeded synthetic player) | `node scripts/benchmark-live-v15.mjs` (v1.5.0 defaults) or `BCO_V14_GIT_REF=cf895db BCO_V15_LIVE_OUT=benchmarks/v1.5.1-live-raw.json node scripts/benchmark-live-v15.mjs` (v1.2.0→v1.5.1) | v1.5.0: `benchmarks/v1.5-live-raw.json`, `benchmarks/v1.5-live-results.md` (historical); v1.5.1: `benchmarks/v1.5.1-live-raw.json`, `benchmarks/v1.5.1-live-results.md` |
| Headless browser layout proxy | `npm run benchmark:browser` | `benchmarks/browser-results.md` |
| JSDOM | `node --expose-gc scripts/benchmark.mjs` | `benchmarks/results.md` |

Required comparison (v1.4 baseline artifact vs final v1.5 artifact): Appearance equip flow steps/total in cold/warming-active and settled scenarios; dialog grid/apply sequence; menu first/repeat opens; appearance cache and sort equality; warm-up task slices/max/avg durations/deferrals/counters; long-task observations and rAF proxies; cache estimates vs whole-page heap; queue checks through tests; long-session bounds through memory tests. Full methodology and env options are in [`../benchmarks/methodology.md`](../benchmarks/methodology.md). Never label headless/synthetic results as logged-in gameplay.

## 5. Addon compatibility

See [`../AI/HOOK-COMPATIBILITY.md`](../AI/HOOK-COMPATIBILITY.md). CRABS/BCX facts are source-inspected from documented earlier work; BCTweaks is not inspected; simulated external hooks cover before/after BCO, priorities, patches, errors, removal/unload and late addons. Real addon installs and logged-in gameplay are **NOT TESTED**.

## 6. Release checklist

- `npm run check` passes on final source; `dist/bco.user.js` is generated; metadata/version consistent; `node scripts/verify-dist.mjs --remote` matches after push.
- Benchmarks rerun on final build; docs/results show final artifact hash and version; no DRAFT markers.
- One independent audit, findings fixed, affected checks rerun.
- `node scripts/check-ai-infra.js` passes.
- Commit source/tests/docs/generated dist together; push `main` without force; verify remote SHA/raw bytes.
