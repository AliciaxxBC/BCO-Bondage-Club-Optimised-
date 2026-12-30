# BCO v1.4 Integration Contract — Intelligent RAM Caching, Predictive Warm-Up, Faster Menus

Status: **implementation contract for version 1.4.0** (lead-owned).
This file fixes the shared interfaces, limits, hook ownership and worker file
boundaries for the v1.4 cycle. `docs/INTEGRATION-CONTRACT.md` remains the
general contract; `docs/V13-CONTRACT.md` is the v1.3 design record.

## Goal

Use additional available RAM (soft budget 300 MiB for BCO-managed warm caches)
to keep frequently reused menu, appearance, text and preview-image resources
ready, and move speculative preparation into idle time. Same game, same look,
same features, no UI, no protocol or traffic changes, no forced GPU work, no
duplicated game data, no permanent timers/polling/rAF loops.

The 300 MiB target is **headroom, not an allocation target**. BCO never
allocates dummy data. Actual estimated BCO cache usage is reported honestly by
the cache manager. Browser/game memory is not under BCO control.

## Verified R135 source facts added in v1.4

Downloaded from the live R135 page (`Scripts/*.js`, `Screens/Character/Appearance/Appearance.js`,
`Assets/Female3DCG.js`) on 2026-12-29 for this cycle:

- `DrawGetImage(url)` (`Scripts/Drawing.js:189`) calls `DrawImageCache.get(url)`
  and returns `image.data` only when loaded. `ImageCache.get(url)`
  (`Scripts/ImageCache.js:722`) returns the existing `CachedImage` entry (never
  starts a second load) and starts one asynchronous fetch/decode. Entries carry
  `state` (`uncached`/`loading`/`loaded`/`failed`), `isLoaded()`,
  `isLoading()`, `isFailing()`, `isDoneLoading()`, `data` (`ImageBitmap` with
  `width`/`height`), `lastUsed`; `ImageCache.delete(url)` unloads one entry;
  the game purges unused images hourly (half-purge-delay = 30 min) from
  `TimerProcess`. `DrawImageCache` is a top-level `var` (on `window`).
- Preview images for inventory dialogs are drawn in `DrawAssetPreview`
  (`Scripts/Drawing.js:1813`): path = `${AssetGetPreviewPath(A)}/${A.Name}${A.DynamicPreviewImage(C)}.png`
  where `AssetGetPreviewPath(A)` = `` `Assets/${A.Group.Family}/${A.DynamicGroupName}/Preview` ``.
  Hidden items (`CharacterAppearanceItemIsHidden`) draw `Icons/HiddenItem.png`
  instead. The Appearance screen draws 9 items per page
  (`CharacterAppearanceNumClothPerPage = 9`) via `DrawPreviewBox` →
  `DrawImageResize(Path)` → `DrawGetImage(Path)`. Verified live R135 file:
  `Assets/Female3DCG/Cloth/Preview/Hoodie.png` is HTTP 200, 24,544 bytes.
- `DialogInventoryBuild(C, focusGroup, resetOffset=false, locks=false, reload=true)`
  (`Scripts/Dialog.js:1655`) sets `DialogInventory = []`, fills it with
  `DialogInventoryItem` objects (each spreads the item and adds `Worn`, `Craft`,
  `Icons`, `SortOrder`, `Vibrating`), and ends with `DialogInventorySort()`;
  returns `undefined`. It has no return value and no draw side effects. It is
  called on the Appearance screen when a group dialog opens, after search and
  after item changes (via `DialogInventoryBuild(C, group)`).
- `InventoryAvailable(C, Name, Group)` (`Scripts/Inventory.js:244`) checks
  `C.Inventory.find(...)`, then `AssetGet` (`AssetMap.get`), then
  `AvailableLocations`/`CurrentScreen`/`ChatSearchGetSpace()`, `Value`, and
  `BuyGroup`.
- `CharacterLoadEffect(C)` (`Scripts/Character.js:1497`) sets `C.Effect`,
  `C.Attribute`, `_BlindLevel`, and (player-only) tints; `PoseRefresh(C)`
  (`Scripts/Pose.js:243`) rebuilds `C.AllowedActivePoseMapping` from appearance
  properties and updates `C.PoseMapping` from `C.ActivePose`/previous mapping.
  `InventoryDisallow` calls both for the shared `"InventoryAllow"` helper after
  `InventoryReplaceAppearance` on every prerequisite check. Skipping these calls
  would bypass their hooks and needs deeper item-property validation than the
  v1.3 snapshot checks, so **v1.4 does not skip `CharacterLoadEffect` or
  `PoseRefresh`**. The remaining safe menu gains in v1.4 come from larger
  bounded caches, byte accounting and preview-image warming.
- Screen text CSVs exist for `Screens/Character/<Screen>/Text_<Screen>.csv`
  (the 11 v1.3 targets plus Login, Creation, Disclaimer, PasswordReset, Cheat)
  and for many `Screens/Room/*` and `Screens/Online/*` screens. Room/Online
  CSVs are not menu targets and are not added to the preload list.
- `Screens/Character/Appearance/Appearance.js` calls
  `AssetGetAllAppearanceForCharacter(C)` during `AppearanceLoad` and
  `AppearanceMenuBuild`.

## Production modules and order (v1.4)

`src/entry/userscript.js` order:
`chat-retention`, `memory`, `rendering`, `rendering-text`, `runtime`,
`networking`, `menu-cache`, `menu-preload`, **`warmup`** → **9 modules,
18 hooks**. `warmup` is observational and must start after the menu caches.

New/changed production files and owners for this cycle:

| Owner | Owns | Must not edit |
| --- | --- | --- |
| Lead | `src/core/`, `src/shared/constants.js`, `src/entry/`, `src/core/hooks.js`, `docs/`, root docs, `scripts/build.mjs`, `scripts/verify-dist.mjs`, `dist/`, `package*.json`, `src/optimisations/memory/room-cleanup.js` (wiring only) | worker folders |
| Worker 1 (RAM cache) | `src/shared/cache-manager.js`, `tests/cache/`, `src/optimisations/rendering/`, `tests/rendering/` | other src folders |
| Worker 2 (menus) | `src/optimisations/menus/`, `tests/menus/` | other src folders |
| Worker 3 (images) | `src/optimisations/images/`, `tests/images/` | other src folders |
| Worker 4 (warm-up/preload) | `src/optimisations/warmup/`, `tests/warmup/`, `src/optimisations/preload/`, `tests/preload/` | other src folders |
| Worker 5 (verification) | `tests/helpers/`, `tests/integration/`, `tests/memory/v14-*`, `scripts/benchmark-v14*.mjs`, `benchmarks/v1.4-*` | `src/`, core, constants, package, docs |
| Auditor | read-only review | all files |

## Shared constants added/changed in `src/shared/constants.js`

| Limit | Value | Meaning |
| --- | ---: | --- |
| `BCO_VERSION` | `'1.4.0'` | Version |
| `RENDER_TEXT_CACHE_ENTRIES` | 2048 | `fragmentText` bounded cache entries (was 256) |
| `RENDER_WRAP_SIZE_CACHE_ENTRIES` | 2048 | `GetWrapTextSize` bounded cache entries (was 256) |
| `MENU_APPEARANCE_CACHE_ENTRIES` | 16 | Cached appearance maps (was 4) |
| `CACHE_BUDGET_BYTES` | `300 * 1024 * 1024` | Soft total budget for BCO-managed warm caches |
| `CACHE_MENU_BUDGET_BYTES` | `60 * 1024 * 1024` | Soft category budget: menu/inventory metadata |
| `CACHE_APPEARANCE_BUDGET_BYTES` | `60 * 1024 * 1024` | Soft category budget: appearance/asset lookup |
| `CACHE_TEXT_BUDGET_BYTES` | `35 * 1024 * 1024` | Soft category budget: text/layout |
| `CACHE_IMAGE_BUDGET_BYTES` | `110 * 1024 * 1024` | Soft category budget: warmed image resources |
| `CACHE_WARMUP_BUDGET_BYTES` | `35 * 1024 * 1024` | Soft category budget: predictive preparation |
| `CACHE_EVICT_TARGET_RATIO` | 0.9 | Under pressure, evict down to this fraction of the total budget |
| `IMAGE_WARM_MAX_ENTRIES` | 256 | Tracked warmed image URLs per session |
| `IMAGE_WARM_MAX_PENDING` | 64 | Queued preview URLs awaiting warming |
| `IMAGE_WARM_MAX_PER_BUILD` | 27 | Preview URLs selected from one `DialogInventoryBuild` (3 pages of 9) |
| `IMAGE_WARM_MAX_ESTIMATED_BYTES` | `110 * 1024 * 1024` | Cap for tracked decoded bytes of warmed images |
| `IMAGE_WARM_IDLE_TIMEOUT_MS` | 2000 | `requestIdleCallback` timeout for one warming step |
| `IMAGE_WARM_BUSY_RETRY_MS` | 750 | Retry delay while a screen is loading |
| `IMAGE_WARM_LOAD_RETRY_MS` | 100 | Recheck delay while the previous warmed image is still decoding |
| `IMAGE_WARM_AWAIT_TIMEOUT_MS` | 8000 | Maximum wait for one started image before the queue continues (the URL stays tracked, never re-requested) |

Category budgets sum to 300 MiB. They are initial soft targets and may be
reallocated between categories by changing constants in a future release. The
300 MiB total is an **upper guardrail**, not an expected usage level: shipped
providers hard-cap themselves far below it (text 2,048 entries per cache,
appearance 16 entries, image warming 256 tracked previews and the 110 MiB
estimated decoded-bytes cap; the menu and warmup categories currently have no
byte providers), so total-budget eviction is a safety net rather than a normal
path. No dummy data is allocated to approach the budget.

## Central cache-budget manager — `src/shared/cache-manager.js`

Worker 1 implements this exact public API. It is a plain synchronous helper
with no timers, no hooks, no DOM access and no browser-memory dependency.

```js
export const CACHE_CATEGORIES = Object.freeze({
  MENU: 'menu',
  APPEARANCE: 'appearance',
  TEXT: 'text',
  IMAGES: 'images',
  WARMUP: 'warmup',
});

export const CACHE_PRIORITIES = Object.freeze({
  SPECULATIVE: 1,
  NORMAL: 2,
  HOT: 3,
});

export function createCacheManager({
  budgetBytes = BCO_LIMITS.CACHE_BUDGET_BYTES,
  categoryBudgets = {
    menu: BCO_LIMITS.CACHE_MENU_BUDGET_BYTES,
    appearance: BCO_LIMITS.CACHE_APPEARANCE_BUDGET_BYTES,
    text: BCO_LIMITS.CACHE_TEXT_BUDGET_BYTES,
    images: BCO_LIMITS.CACHE_IMAGE_BUDGET_BYTES,
    warmup: BCO_LIMITS.CACHE_WARMUP_BUDGET_BYTES,
  },
  evictTargetRatio = BCO_LIMITS.CACHE_EVICT_TARGET_RATIO,
  win = null,
  now = () => Date.now(),
} = {}) {}
```

Returned manager methods:

- `register(definition)` → handle `{ id, report(bytes, entries?), unregister() }`
  or `null`.
  - `definition = { id, category, priority = CACHE_PRIORITIES.NORMAL, scope = 'session', getStats, trimTo, clear }`.
  - `id` must be a non-empty string, unique while registered; `category` must
    be one of the `CACHE_CATEGORIES` values; `priority` is clamped to the known
    integer range; `scope` is `'session'` or `'room'`; `clear` must be a
    function. Anything else returns `null` (never throws).
  - On register, call `getStats()` once inside try/catch to seed `bytes` and
    `entries` (non-negative finite numbers; missing/NaN = 0).
  - `report(bytes, entries)` stores non-negative finite `bytes` (entries
    optional; keep the previous count when omitted), sets `lastUsed = now()`,
    updates the total in O(1) and calls `enforce()` only when the total exceeds
    `budgetBytes`. `enforce()` never runs when total <= budget.
  - `unregister()` removes the registration, subtracts its bytes, is
    idempotent and safe after `dispose()`.
- `enforce()` → `{ evictedBytes, evictedCaches }`. If the total is over budget,
  choose providers by lowest `priority` first, then least recent `lastUsed`,
  then largest `bytes` with bytes > 0. Evict down to
  `floor(budgetBytes * evictTargetRatio)` (bounded loop, max
  `providers.length * 2 + 4` iterations). For a provider with `trimTo`, call
  `trimTo(max(0, bytes - need))`; then refresh its bytes from
  `getStats().bytes` inside try/catch (or treat as cleared if it threw / did not
  reduce). Without `trimTo`, call `clear()` and set bytes to 0. Every provider
  call is guarded; a throwing provider is simply marked 0. Count
  `evictions` (providers evicted) and `pressureEvents` (one per enforce that
  actually evicted something). Guard against re-entry. `dispose()` state or
  no providers: return zeros.
- `clearCategory(category)` → calls `clear()` on every provider in that
  category (guarded), sets their bytes/entries to 0.
- `clearRoomScoped()` → same for providers with `scope === 'room'`; counts
  `roomClears`.
- `clearAll()` → clears every provider.
- `snapshot()` → read-only data snapshot:
  ```js
  {
    budgetBytes, totalBytes, pressureEvents, evictions, roomClears,
    categories: [
      { id: 'menu', budgetBytes, bytes, caches: [cacheSnapshot, ...] },
      // always all five categories in order: menu, appearance, text, images, warmup
    ],
    browserMemory: null | { source: 'performance.memory', usedJSHeapSize, totalJSHeapSize, jsHeapSizeLimit },
  }
  ```
  `cacheSnapshot = { id, category, priority, scope, bytes, entries, hits, misses, evictions, lastUsed, cleared }`.
  `hits/misses/evictions` come from `getStats()` inside try/catch (missing =
  0); `cleared` is a count of explicit/forced clears? Keep it optional; at
  minimum the listed fields must exist. `browserMemory` reads
  `win.performance.memory` only when all three values are finite numbers and
  never throws; otherwise `null`. `win` defaults to `globalThis.window` when
  available.
  `snapshot()` must be safe after `dispose()`.
- `getBytes()`, `getBudgetBytes()`, `size()` (registered providers), `dispose()`
  (clear all, unregister all, idempotent; `register` after dispose returns
  `null`; `snapshot()` still works with zeroed totals).
- Estimated bytes are rough, cache-owned estimates. Never allocate dummy data.
  Never call browser memory APIs for control flow. The provider's `entries`
  includes queued work: image-warm reports `tracked.size + queue.length` and
  re-reports on enqueue and queue drops, so `clearRoomScoped()` cancels URLs
  queued before the first idle step.

Core wiring (lead): `bootstrap` creates one manager per active BCO instance,
passes it to `createRegistry({ ..., caches })`, registry adds `caches` to each
module `ctx`, `BCO.getDiagnostics()` adds `caches: cacheManager.snapshot()`,
`dispose()` calls `cacheManager.dispose()`, and the existing `ChatRoomLeave`
room cleanup calls `ctx.caches.clearRoomScoped()` after base leave when
`ChatRoomData == null`. Modules must treat `ctx.caches` as optional (fake ctx
in unit tests may omit it; tests must not import `src/core/`).

## Worker 1 — rendering text caches + cache manager

`src/optimisations/rendering/text-wrap.js`:

- Keep all existing APIs, hook logic, error handling, caching semantics and
  return-copy behaviour. Only limits, byte accounting and optional manager
  registration change.
- New limits come from `BCO_LIMITS` (`RENDER_TEXT_CACHE_ENTRIES = 2048`,
  `RENDER_WRAP_SIZE_CACHE_ENTRIES = 2048`). `createTextWrapCache`,
  `createKeyedTextWrapCache` and `createKeyedWrapSizeCache` accept the new
  default limits; explicit `limit` options keep working.
- Add an `estimatedBytes` counter to all three cache types (approx:
  `96 + font.length * 2 + text.length * 2 + 24` for wrap entries and
  `104 + font.length * 2 + text.length * 2 + 32` for wrap-size entries; update
  on `set`, evict, replace, `clear`; expose via a getter and in `getStats`).
- Controllers accept optional `cacheManager` (`createTextWrapController({ win,
  diagnostics, limit, cacheManager })`, same for `createWrapSizeController`).
  `createRenderingTextModule()` passes `ctx.caches` when present. Register:
  - id `'rendering-text.wrap'`, category `text`, priority `HOT`,
    scope `'session'`, `getStats()` returns `{ bytes, entries, hits, misses, evictions }`,
    `trimTo(targetBytes)` clears the cache (or evicts oldest) and reports 0,
    `clear()` clears the cache and reports 0.
  - id `'rendering-text.wrapSize'`, same category/priority/scope.
  - Unregister on dispose; report bytes/entries after set/evict/clear; `clearCache()`
    reports 0 but keeps hook state/counters. Missing/throwing manager methods
    must never break the hook.
- Module `getStats()` keeps all existing fields and adds `cacheBytes` and
  `wrapSize.cacheBytes`. Keep `hookRegistered`, `wrapSizeHookRegistered`,
  `cacheSize`, `cacheLimit`, `hits`, `misses`, `evictions`, `wrapSize` fields.

## Worker 2 — menu cache extensions

`src/optimisations/menus/`:

- `appearance-map-cache.js`:
  - default limit `BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES` (16);
  - estimate `estimatedBytes` per entry (rough: key length * 2 + 96 + group
    count * 24 + total references * 8) and maintain a running total on
    store/evict/replace/clear/dispose; expose `estimatedBytes` in `getStats()`;
  - optional `cacheManager` option on `createAppearanceMapCache({ win, limit, cacheManager })`;
    register id `'menu-cache.appearance'`, category `appearance`, priority `HOT`,
    scope `'room'`, `getStats` `{ bytes, entries, hits, misses, evictions }`,
    `trimTo` clears the entries (reports 0), `clear` clears entries (reports 0);
    unregister on dispose; tolerate absent/throwing manager;
  - keep hit/miss/LRU/fresh-copy/error behaviour and all existing stats fields.
- `replace-appearance.js`:
  - optional `cacheManager`; maintain an upper-bound `snapshotCount` and
    `estimatedBytes` (count each helper character once in a tracked `WeakSet`;
    approximate `estimatedBytes += 256 + (input.length + output.length) * 16` per
    new helper and adjust on replacement; reset on clear/dispose) — documented
    as an upper-bound estimate because WeakMap entries can be GC'd;
  - register id `'menu-cache.replaceAppearance'`, category `appearance`,
    priority `HOT`, scope `'session'`, same handle contract; include
    `estimatedBytes` in `getStats()`; keep `fastPathHits`/`baseCalls` and all
    fast-path/delegation semantics unchanged.
- `index.js`: pass `ctx.caches` (optional) to both controllers; keep existing
  stats fields and add `appearance.estimatedBytes`, `replaceAppearance.estimatedBytes`.
- Do **not** add hooks on `CharacterLoadEffect`, `PoseRefresh`, `AssetGet`,
  `InventoryAvailable` or other new targets. Those were analysed and rejected
  (see verified facts above); reject rather than risk stale menu results or
  bypass addon hooks.
- Update all menu/unit tests in `tests/menus/` for the new limit, byte stats
  and manager registration; no `src/core` imports in unit tests.

## Worker 3 — image warming controller (new)

Folder `src/optimisations/images/` (no registered BCO module, no hooks):
`index.js` re-exports `createImageWarmController` from `image-warm.js`.

```js
export function createImageWarmController({
  win,
  cacheManager = null,
  diagnostics = null,
  now = () => Date.now(),
  maxEntries = BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES,
  maxPending = BCO_LIMITS.IMAGE_WARM_MAX_PENDING,
  idleTimeoutMs = BCO_LIMITS.IMAGE_WARM_IDLE_TIMEOUT_MS,
  busyRetryMs = BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS,
  awaitTimeoutMs = BCO_LIMITS.IMAGE_WARM_AWAIT_TIMEOUT_MS,
  maxEstimatedBytes = BCO_LIMITS.IMAGE_WARM_MAX_ESTIMATED_BYTES,
} = {})
```

Methods and behaviour:

- `enqueue(urls)` → number added. Accepts an iterable/array of URL strings.
  Only relative game paths starting with `Assets/` or `Icons/` (no leading
  `/`, no `\`, no `..`, no scheme) are accepted. Deduplicate against pending +
  already-tracked URLs. If the URL is already known to the game's
  `win.DrawImageCache` (`has(url)` or `cache.get(url)` returns an entry — loaded
  or loading), count `skippedExisting` and do not request it again. Stop adding
  when pending reaches `maxPending` or tracking reaches `maxEntries`
  (`skippedBudget`/drop excess). Do not start timers here.
- `start()` → schedules one idle step if items are pending and not disposed;
  idempotent (no duplicate handles).
- Idle loop: one URL per idle step. Use `win.requestIdleCallback(cb, { timeout: idleTimeoutMs })`
  with `win.cancelIdleCallback`; fallback `win.setTimeout(cb, 0)` with
  `win.clearTimeout`. Before starting an image, if `win.ScreenIsLoading === true`
  (or lexical `ScreenIsLoading === true` when readable) or the previous image is
  still loading, do not start the next one: increment `deferred` and schedule
  ONE retry timer after `busyRetryMs`, then request idle again (same bounded
  pattern as `menu-preload`). No polling loops, no permanent timers/rAF.
- Start a load with the game's own loader only: `win.DrawGetImage(url)` when it
  is a function; else if `win.DrawImageCache && typeof win.DrawImageCache.get === 'function'`,
  call `win.DrawImageCache.get(url)`. If neither exists, mark `unavailable`
  and stop gracefully (no error log). Never create `new Image()`, never call
  `.decode()`, never upload to GPU, never change image data or dimensions,
  never call `DrawImageCache.delete/clear/unload`, never delete shared game
  resources. The game's own `ImageCache` owns fetch/decode/purge.
- Track the started URL in a bounded FIFO map/set (`maxEntries`). Pace: after
  starting a URL, read the `CachedImage` entry through `win.DrawImageCache.cache.get(url)`
  when available; if `isDoneLoading()` is a function and false, wait for the
  next idle/retry before starting another. When an entry is loaded, add
  `data.width * data.height * 4` (when finite positive numbers; else 0) to
  `estimatedLoadedBytes` and count `loaded`; if `isFailing()` count `failed`.
  Don't warm more while `estimatedLoadedBytes >= maxEstimatedBytes` (bounded).
  Never retry a URL that failed or was already tracked.
- Cache manager: when `cacheManager` is present, register id
  `'image-warm.images'`, category `images`, priority `SPECULATIVE`, scope
  `'room'`, `getStats` returns `{ bytes: estimatedLoadedBytes, entries: tracked,
  hits: 0, misses: 0, evictions }`, `trimTo` drops pending + tracking/estimation
  (never touches the game cache), `clear` drops pending + tracking/estimation.
  Report bytes/entries on changes. On dispose unregister. Missing/throwing
  manager methods must never break warming.
- `clearPending()` drops queued URLs, cancels the pending handle and resets
  `pending` to 0; keeps tracking/loaded stats. `dispose()` cancels any pending
  idle/timeout handle, clears queue and tracking, unregisters the manager,
  resets stats, marks disposed, idempotent; after dispose `enqueue` returns 0
  and `start` does nothing.
- `getStats()` returns at least:
  `{ started, unavailable, pending, warmed, loaded, failed, skippedExisting,
  skippedBudget, deferred, errors, estimatedLoadedBytes, trackLimit,
  tracked, maxEstimatedBytes, timedOut }`. No console output, no diagnostic counters.
- Per-step errors (throwing `DrawGetImage`, throwing game getters) are counted
  in `errors` and skipped without throwing into the game. Dispose always safe.

## Worker 4 — predictive warm-up module + menu-preload

Folder `src/optimisations/warmup/`:
`index.js` exports `createWarmupModule`, `warmupModules = [createWarmupModule()]`
and re-exports selection helpers for tests.

- Module object: `{ id: 'warmup', init(ctx), dispose(), clearCache(), getStats() }`.
- `init(ctx)` must not throw. Creates
  `createImageWarmController({ win: ctx.win, cacheManager: ctx.caches, diagnostics: ctx.diagnostics })`
  from `../images/index.js`. Registers hook via
  `ctx.hook('DialogInventoryBuild', 0, hook)` (ownership policy: module `warmup`;
  `HOOK_POLICIES` is updated by the lead). Registers one `ctx.onDispose` cleanup.
  Re-init is allowed: dispose any previous controller first.
- Hook signature `(args, next)`:
  - call `next(args)` exactly once, preserve `this`, return its result
    unchanged; base errors propagate unchanged (do not warm on error);
  - after a normal return, if `win.DialogInventory` is a non-empty array and
    `win.CurrentModule === 'Character'` and `win.CurrentScreen === 'Appearance'`
    and `win.AssetGetPreviewPath` is a function, select preview image URLs from
    `DialogInventory` in display order, capped at `IMAGE_WARM_MAX_PER_BUILD`
    (27) items;
  - URL for item = `` `${AssetGetPreviewPath(A)}/${A.Name}${DynamicPreviewImage(C)}.png` ``
    (matching `DrawAssetPreview`), where `C = Array.isArray(args) ? args[0] : undefined`
    and `A = item.Asset`. Skip non-object assets, missing/empty `Name`,
    non-string preview paths, `..` segments, and items that the game would draw
    hidden (`win.CharacterAppearanceItemIsHidden(A.Name, A.DynamicGroupName || A.Group.Name)`
    is true — skip those items entirely instead of warming `Icons/HiddenItem.png`).
    Call `A.DynamicPreviewImage(C)` only when it is a function and guard with
    try/catch (non-string/failed = skip item).
  - Pass the selected URLs to the controller via `enqueue(urls)`; if any were
    added call `start()`. Deduplication and the existing-image check happen in
    the controller.
  - All BCO's own selection/enqueue work is wrapped so its errors never
    propagate; the base result is already computed and returned unchanged.
  - Hook must be cheap: selection only after the base call, no DOM writes, no
    synchronous image loading (no `DrawGetImage` calls inside the hook; the
    controller loads during idle).
- `getStats()` returns `{ hookRegistered, ...controller.getStats() }`.
  `clearCache()` calls `controller.clearPending()` (drops pending warm URLs).
  `dispose()` disposes the controller; idempotent.
- No public API, no UI, no diagnostic counters, no console output.
- Unit tests in `tests/warmup/` with fake ctx/win (no `src/core` imports):
  selection order/cap, dynamic preview suffix, hidden skip, malformed asset
  skip, base result/error propagation, next called once, non-Appearance screen
  skip, missing helpers skip, enqueue/start called, dispose cleanup, re-init,
  controller integration with a fake DrawImageCache/requestIdleCallback.
- `src/optimisations/preload/menu-preload.js`: keep the 11 verified targets and
  existing scheduling/stats contract. v1.4 does not add Room/Online CSVs or new
  speculative text targets. Small safe improvements only if they preserve
  existing tests: ensure no duplicate handles, reuse the cache manager? Not
  needed (no BCO-owned memory). Do not add hooks/timers/UI. Update tests if
  anything changes; leave behaviour identical if nothing is needed.

## Worker 5 — verification, integration tests and benchmarks (no `src/`)

- Update `tests/helpers/bc-chat-sim.js` only with R135-faithful pieces needed
  for v1.4: `DialogInventoryBuild` (builds `DialogInventory` from a supplied
  list/shape, calls `DialogInventorySort`), `DrawImageCache` mock with
  `get/has/delete/cache` entry states (`isLoaded`, `isLoading`, `isFailing`,
  `isDoneLoading`, `data`), `DrawGetImage` (starts a simulated load once,
  returns data when loaded), `AssetGetPreviewPath`, `CharacterAppearanceItemIsHidden`,
  and optional `requestIdleCallback`/`cancelIdleCallback` + a triggered
  `ScreenIsLoading` flag. Keep existing simulation faithful; do not simplify.
- Update existing integration tests for **9/9 modules** and **18 hooks**
  (add `warmup`/`DialogInventoryBuild`), keeping the v1.2/v1.3 assertions
  meaningful. Add `tests/integration/v14.integration.test.js` using the built
  userscript: startup 9/9 modules and 18 hooks, one BCO registration, no
  patches, 0.4 cache manager snapshot present in `getDiagnostics().caches`
  with the five categories and totals matching module stats, larger cache
  limits from `BCO_LIMITS`, wrap/appearance cache use reporting bytes, warmup
  hook queues preview URLs during idle only (not during `ScreenIsLoading`),
  no duplicate image requests for an entry already in `DrawImageCache`, warm
  budget/pending bounds, dispose clears BCO state and removes hooks, room
  leave calls `clearRoomScoped` (room-scoped cache bytes drop), no extra
  network/chat traffic and history still untrimmed.
- Add `tests/memory/v14-cache-lifecycle.test.js`: repeated menu opens,
  repeated `DialogInventoryBuild` warms, room transitions, dispose/re-init,
  cache clear, bounded totals, manager snapshot after cleanup, no stale
  references after dispose (cache manager total 0, image pending 0).
- Add `scripts/benchmark-v14.mjs` → `benchmarks/v1.4-synthetic-results.md`
  (Node only, clearly synthetic): cache manager registration/report/snapshot
  overhead and over-budget eviction order; wrap cache capacity 256 (v1.3
  limit) vs 2048 (v1.4) base-call/hit-rate comparison over a realistic
  repeated-text sequence; appearance map cache 4 vs 16 entries over cycling
  inventory states; warmup URL selection + image-warm controller over a virtual
  clock with simulated `DrawImageCache` (dedupe, existing skip, idle pacing,
  busy deferral, dispose cancellation, estimated decoded bytes). Correctness
  checks (output equality) included.
- Add `scripts/benchmark-live-v14.mjs` (headless Chrome via CDP, real R135
  page, **not logged in**, seeded synthetic player, fresh profile per variant,
  comparing the v1.3.0 artifact from `git show d3ad7eb:dist/bco.user.js` (or
  `BCO_V13_ARTIFACT` / `BCO_V13_GIT_REF`) with current `dist/bco.user.js`):
  - startup/module/hook/cache-manager checks (9/9, 18 hooks, 0 patches, one
    registration, no console errors/SDK warnings, prefetch 11/11 still);
  - menu measurements like the v1.3 harness: Appearance first/repeat,
    InformationSheet, Cloth `DialogInventoryBuild` first/repeat/after item,
    Wardrobe first/repeat, Preference, Title, OnlineProfile, `Layering.Init`,
    plus a `DialogInventoryBuild` with real `DialogInventory` preview warming
    probe: after idle wait, count loaded preview entries in `DrawImageCache`
    and time `DialogInventoryBuild` / first frame after opening the dialog
    where possible; report missing/unverified explicitly;
  - memory/JS-heap readings where Chrome exposes them (CDP
    `Runtime.getHeapUsage` or `performance.memory`, plus BCO cache manager
    `totalBytes`/category breakdown); label estimated BCO bytes separately
    from browser heap; DOM node counts via `Memory.getDOMCounters` if
    available; optional long-task count via `PerformanceObserver('longtask')`
    injected in the page during steps;
  - frame smoothness proxy: rAF interval distribution (samples, median, p95,
    max, count > 50 ms) around a repeated dialog open/build in the headless
    browser; label as headless proxy, not gameplay/FPS;
  - four required comparisons: v1.3 baseline, v1.4 cold (before idle warm
    completion where applicable), v1.4 after warm-up, repeated opens. Keep
    output raw JSON in `benchmarks/v1.4-live-raw.json` (or `BCO_V14_LIVE_OUT`).
  - It must not invent results; if a probe cannot run, it records the error
    clearly.
- Report compatibility findings to the lead: inspect all v1.3/v1.4 hooks and
  the new observational `DialogInventoryBuild` hook; confirm `warmup` never
  skips or replaces base behaviour, preserves `this`/args/return and calls
  `next` once; note addon risk (CRABS/BCX not hooking these targets per
  contract; BCTweaks uninspected) and any place where a fast path could bypass
  an external hook. Do not edit `src/`, docs or package files.

## Cache validity, eviction and cleanup rules

- Every BCO cache keeps its own exact validity key/invalidation (v1.3 rules
  unchanged). v1.4 adds capacity and accounting, not weaker validity.
- Appearance maps: key unchanged (family, module, screen, chat space,
  in-chat-room flag, Asset.length, ordered inventory Group/Name signature,
  Asset array reference per entry); copy-on-return unchanged.
- Helper snapshots: reference/order/normalization checks unchanged.
- Text caches: key unchanged (font/text/width[/maxLine]); cache entries still
  bounded, fresh array copies on `fragmentText` hits.
- Image warming never alters game caches, never deletes shared game resources,
  never forces GPU upload, never uses `new Image()`/`.decode()`. BCO only asks
  the game's own `DrawGetImage`/`DrawImageCache` to start loading URLs the game
  will draw for the current inventory dialog (first 3 pages, capped 27 per
  build, 64 pending, 256 tracked, 110 MiB estimated decoded cap). The game's
  `ImageCache` owns fetch, decode, storage and hourly/30-minute purge.
- Room transition: `ctx.caches.clearRoomScoped()` runs from the existing
  `ChatRoomLeave` hook after base leave when `ChatRoomData == null`; it clears
  only `scope: 'room'` caches (appearance map cache, image-warm queue/tracking).
  Shared game caches are never cleared.
- Dispose: `registry.disposeAll()` disposes modules (each unregisters/clears),
  then `cacheManager.dispose()` clears any remaining providers and the
  diagnostics snapshot reports zero totals. Re-init is allowed.

## Non-goals / rejected for v1.4

- No hooks on `CharacterLoadEffect`, `PoseRefresh`, `AssetGet`,
  `InventoryAvailable`, `CommonSetScreen`, `DrawAssetPreview`, `DrawGetImage`
  or any rendering function.
- No skip/fast path around `CharacterLoadEffect`/`PoseRefresh` (stale
  effect/pose risk and addon-hook bypass).
- No changes to `DialogInventoryBuild` result or inventory contents, sorting or
  menu layout; the warmup hook is observational only.
- No new text CSV prefetch targets beyond the 11 verified menu/asset files in
  v1.3.
- No UI, settings, notifications, public API methods, runtime dependencies,
  eval, innerHTML, extra network protocols, retries, resends or queue changes.
- No forced retention of decoded images, no duplicate image storage, no direct
  `Image`/`decode()` calls, no removal of game-cached images.
- Do not claim 300 MiB actual usage; report configured budget, estimated
  retained BCO cache bytes, browser-reported heap (if available) and total
  game/browser memory as separate quantities. No live logged-in gameplay or
  real addon installation is part of automated tests.
- No active-interaction deferral beyond `ScreenIsLoading`: warming does not
  add global pointer/keyboard/wheel/touch listeners; idle callbacks plus the
  requested 2 s timeout bound when warming steps run. This is a documented
  limitation, not a hidden behaviour.

## Implementation status (final)

- **Implemented:** `src/shared/cache-manager.js`; `ctx.caches` wiring in `src/core/registry.js`, creation/disposal and `getDiagnostics().caches` in `src/core/bootstrap.js`; `DialogInventoryBuild` policy in `src/core/hooks.js`; room-scoped clearing in `src/optimisations/memory/room-cleanup.js`; larger text caches (`src/optimisations/rendering/text-wrap.js`, 2,048 entries each with `estimatedBytes`); 16-entry appearance cache and helper snapshot bytes (`src/optimisations/menus/`); `src/optimisations/images/image-warm.js` controller; `src/optimisations/warmup/` module; `warmupModules` appended in `src/entry/userscript.js` (9 modules, 18 hooks).
- **Stall fix found in live testing:** in the first live R135 v1.4 run, after 30 s only 13 of 27 previews were loaded (14 warmed/14 loaded, one started preview stayed in the game's loading state and blocked the queue; final state 15 warmed/14 loaded). Added `IMAGE_WARM_AWAIT_TIMEOUT_MS = 8000` and `timedOut` accounting: after the wait window the queue continues and the URL remains tracked (never re-requested). The final live comparison run warmed 28/28 unique URLs with 0 failures and 0 timeouts (`waitedMs` 60,029; idle callbacks used their 2 s timeout under the headless game loop).
- **Tests:** `npm run check` passed 36 test files / 605 tests and 19/19 distribution checks. New/changed test areas: `tests/cache/`, `tests/images/`, `tests/warmup/`, `tests/rendering/text-wrap.test.js`, `tests/menus/`, `tests/memory/v14-cache-lifecycle.test.js`, `tests/memory/v13-menu-cache-lifecycle.test.js`, `tests/integration/v14.integration.test.js` and updated v1.2/v1.3 integration tests. Unit tests use fake `ctx` and do not import `src/core`.
- **Synthetic results:** `benchmarks/v1.4-synthetic-results.md` (cache manager report 0.262 µs/op, snapshot 1.801 µs/op; wrap 256 → 2,048: base calls 2,399 → 599, 15.659 → 5.282 ms; appearance 4 → 16: base calls 48 → 12, 446.825 → 83.860 ms; 27 previews warmed in 3,132 virtual ms, 6,682,500 estimated bytes).
- **Live R135 results:** `benchmarks/v1.4-live-results.md`, raw `benchmarks/v1.4-live-raw.json`. v1.4: 9/9 modules, 18 hooks, 0 patches, 1 registration, 0 errors/warnings, preload 11/11, cache/sort output equal; `warmup` 28 warmed / 28 loaded / 0 failed / 0 timedOut, estimated 7,300,992 bytes; cache manager total 7,362,206 bytes of 314,572,800 configured (0 evictions/pressure events); final CDP heap 64.5 MB vs v1.3 49.2 MB (whole-page, GC-noisy; earlier runs had the opposite sign; not a memory claim). Cloth `DialogInventoryBuild` 33.6 → 35.4 ms first and 22.7 → 25.7 ms repeat (mixed/noisy; opposite sign of the earlier pre-fix run); other single-sample steps mixed; 8-sample probe small mixed differences. Headless rAF proxy median 33.3 ms (v1.3) vs 50.0 ms (v1.4); long-task totals not comparable (v1.4 ran ~60 s longer with 28 image loads).
- **Warming benefit probe:** separate fresh v1.4 pages, `warm-off` (same artifact, preview path selection disabled only during `DialogInventoryBuild`) vs `warm-on` (normal v1.4, 58,011 ms headless idle wait, 18 warmed + 9 skipped-existing = 27 processed, 4,758,628 estimated bytes). Real `AppearanceRun()` on Cloth pages 0/9/18: warm-off 0/9 loaded before draw, visible previews ready in 993.8 / 810.4 / 696.1 ms; warm-on 9/9 loaded before draw and ready in 2.3 / 17.6 / 9.4 ms. Page 1 still loads on demand when cold (warming starts on the same build); pages 2–3 are preloaded. One session per condition, headless, synthetic player; see `benchmarks/v1.4-live-results.md` for limits.
- **JSDOM report:** `benchmarks/v1.4-report.md` generated by `scripts/benchmark-v14-report.mjs`; 24/24 integrity checks passed, 9 modules / 18 hooks verified, no DRAFT warning; it embeds the live results note.
- **Audit:** independent `freebuff-auditor` review ran once after integration; verdict "Sound overall, approve with P2 fixes. No P0/P1 findings." Fixes applied: (1) **room-leave bug** — image-warm now reports `entries = tracked.size + queue.length` and re-reports on enqueue and queue drops, so `clearRoomScoped()` cancels URLs queued before the first idle step; unit and integration regression tests added; (2) 300 MiB documented explicitly as an upper guardrail with shipped hard caps far below it; (3) warming payoff measured with the warm-off vs warm-on probe (pages 2–3 ready in ms instead of ~0.8/0.7 s after warming; page 1 cold ~1 s unchanged); (4) stale numbers/docs refreshed; (5) manager API docs corrected (`register/enforce/clearCategory/clearRoomScoped/clearAll/snapshot/getBytes/getBudgetBytes/size/dispose`, handle `{ id, report, unregister }`, no manager `get`); (6) shared `CACHE_CATEGORIES`/`CACHE_PRIORITIES` constants used in menu/image modules, dead `diagnostics` controller option removed, test name typo fixed; (7) no active-interaction deferral beyond `ScreenIsLoading` recorded as a documented limitation.
- **Release:** version 1.4.0 in `package.json`, `package-lock.json`, `BCO_VERSION`, `dist/bco.user.js` (190,149 bytes, 36,139 bytes gzip, 5,718 lines, sha256 `a1fbeddcdb8e8293bc5c0e75678e34b993c95bba431ec1274d9b538a839ca152`); update/download URL verified by `verify-dist` and remote raw URL checked after push.

## Verification plan

1. Worker unit tests in `tests/cache/`, `tests/rendering/`, `tests/menus/`,
   `tests/images/`, `tests/warmup/`, `tests/preload/` pass.
2. `npm run check` builds `dist/bco.user.js` v1.4.0, runs all Vitest suites
   (including updated integration and lifecycle tests) and `verify-dist`.
3. Synthetic benchmark: `node scripts/benchmark-v14.mjs` →
   `benchmarks/v1.4-synthetic-results.md`.
4. Live R135 comparison (headless Chrome, real R135 page, not logged in,
   seeded synthetic player): `node scripts/benchmark-live-v14.mjs` → raw JSON
   `benchmarks/v1.4-live-raw.json`; results written by the lead to
   `benchmarks/v1.4-live-results.md` with honest scope warnings.
5. JSDOM report: update/derive a v1.4 report (`scripts/benchmark-v14-report.mjs`
   or lead-run v1.4 report) recording chat/rendering/runtime/memory/network
   workloads, cache manager/category estimates, integrity checks (9 modules,
   18 hooks) and the excerpted live results. Historical v1.3 reports remain
   untouched.
6. Single independent audit after integration; fix genuine findings; rerun
   affected checks.
7. Version 1.4.0 in `package.json`, `package-lock.json`, `BCO_VERSION`, built
   `dist/bco.user.js` with `@updateURL`/`@downloadURL` =
   `https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main/dist/bco.user.js`;
   update docs; commit; push `main`; `node scripts/verify-dist.mjs --remote`.
