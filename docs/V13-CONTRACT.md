# BCO v1.3 Integration Contract — Instant Menus

Status: **implemented for version 1.3.0** (lead integrated and verified). Lead-owned.
This file is the v1.3 design record and verified-target reference.

## Goal

Make Bondage Club menus open as fast as safely possible without making startup,
room transitions, chat, rendering, networking, memory or long sessions slower.
Incremental upgrade of v1.2.0; same visuals, functionality and addon
compatibility. No UI, no dependencies.

## Verified targets (live R135, 2026-12-27)

- Live game: `https://www.bondageprojects.elementfx.com/R135/BondageClub/`
  returns HTTP 200 and reports `GameVersion = R135`, Mod SDK v1.2.0
  (`apiVersion === 1`). R136–R140 return HTTP 404. Source of truth:
  `/tmp/bco-r135/all` (live-downloaded R135 scripts/screens), upstream clone
  `/tmp/bc`.
- Cold first menu open is dominated by `TextCache` CSV fetches done by
  `CommonSetScreen` → `TextLoad()` (and by `InformationSheetLoad` awaiting
  FriendList/Preference/Title). Measured individual `TextPrefetch` loads in
  headless Chrome on live R135: Appearance 438 ms, Wardrobe 735 ms,
  InformationSheet 678 ms, Preference 154 ms, Title 105 ms, OnlineProfile
  107 ms, FriendList 107 ms, BackgroundSelection 104 ms, Relog 111 ms.
  Warm opens are 3–30 ms. CSV payloads are tiny (total ≈ 30 KB).
- Specialist 1 live profiling also found two lazy asset CSVs fetched by
  `ItemColorLoad` (`new TextCache('Assets/LayerNames.csv')`,
  `new TextCache('Assets/ColorGroups.csv')`) and awaited by `Layering`:
  fresh load ≈ 955 ms (LayerNames 174,721 B / 4,691 lines; ColorGroups
  11,801 B / 296 lines); first `Layering` open 536 ms vs 11–12 ms warm.
  Both paths exist and are already kept in the game's `CommonCSVCache` after
  first use. `TextPrefetchFile` shares that fetch cache, so prefetching both
  paths removes the network wait without duplicating game data.
- Repeated Appearance open cost is dominated by
  `AssetGetAllAppearanceForCharacter(char)` (≈ 25.5 ms warm, 34.6 ms first
  call in R135).
- Inventory group build (`DialogInventoryBuild`, group "Cloth", 134 assets)
  costs ≈ 52–83 ms. Breakdown of one run: `DialogInventoryCreateItem` 37.9 ms
  (of which `InventoryAllow` 32.6 ms → `InventoryDisallow` 31.8 ms →
  `InventoryReplaceAppearance` 19.4 ms, `CharacterLoadEffect` 5.7 ms,
  `PoseRefresh` 3.9 ms), `DialogInventorySort` 8.2 ms (localeCompare),
  `DialogAllowItemClick` O(n²) duplicate scan ≈ 5–10 ms.
  `InventoryDisallow` calls `InventoryReplaceAppearance` on the shared
  `CharacterLoadSimple("InventoryAllow")` helper for every asset with
  prerequisites; for all assets of one group the input is the same
  `C.Appearance.filter(item => item.Asset.Group.Name !== asset.Group.Name)`
  list (same Item references and order), so the helper rebuild repeats 90+
  times per group build.
- `String.prototype.localeCompare(..., {numeric:true, sensitivity:'base'})`
  sorted 134 strings in 6.11 ms vs 0.23 ms for a reused
  `Intl.Collator(undefined, {numeric:true, sensitivity:'base'})`; order was
  identical on sampled strings (ASCII, case, digits, accents). R135
  `DialogInventorySort` sorts `DialogInventory` in place by
  `SortOrder.localeCompare` with those options and returns undefined.
- R135 facts: `AssetGetAllAppearanceForCharacter(char)` returns
  `Map<GroupName, Asset[]>` built from `Asset` filtering by
  `a.Group.Family === char.AssetFamily`, `a.Group.IsAppearance()`,
  `CharacterAppearanceGenderAllowed(a)` and
  `InventoryAvailable(char, a.Name, a.Group.Name)`. Inputs read:
  `char.AssetFamily`, `char.Inventory` (Group/Name membership), the `Asset`
  table, `CurrentModule`/`CurrentScreen` (AvailableLocations prefix),
  `ChatSearchGetSpace()` and `ServerPlayerIsInChatRoom()` (gender filter and
  chat availability). Callers only read the returned map (it is assigned to
  `CharacterAppearanceGroupedAssets` and iterated).
- R135 `InventoryReplaceAppearance(C, items, options)` sets `C._Appearance = []`
  then `InventoryWearItems(C, [...mandatoryItems, ...items], options)`;
  `mandatoryItems` come from existing `C.Appearance` or from a deterministic
  `group.Asset.find(...)` fallback. Returns undefined. In `InventoryDisallow`
  it is called with `C = CharacterLoadSimple("InventoryAllow")`, items =
  filtered real-character appearance, and no options.
- R135 `GameReadyState.load` (top-level `const`, **not** on `window`) resolves
  when `GameStart()` has finished loading the Login screen. `ScreenIsLoading`
  is `true` during `CommonSetScreenWrapped` and `false` after load.
  `TextPrefetch(module, screen)` is idempotent: `TextPrefetchFile` reuses
  `TextAllScreenCache` entries and handles language changes itself.
- R135 global access from a page script: `CurrentModule`, `CurrentScreen`,
  `ScreenIsLoading`, `Asset`, `DialogInventory`, `TextPrefetch`,
  `ChatSearchGetSpace`, `ServerPlayerIsInChatRoom` and all hook target
  functions are on `window`; `GameReadyState` is accessible only as a lexical
  identifier (read with `typeof GameReadyState !== 'undefined'`, with a
  `win.GameReadyState` fallback for tests).
- None of the inspected v1.2 sources (BCX, CRABS notes) hook
  `AssetGetAllAppearanceForCharacter`, `DialogInventorySort` or
  `InventoryReplaceAppearance`. BCTweaks is not installed/inspected here.

## Production modules and order (v1.3)

`src/entry/userscript.js` order:
`chat-retention`, `memory`, `rendering`, `rendering-text`, `runtime`,
`networking`, **`menu-cache`**, **`menu-preload`** → 8 modules, 17 hooks.

New folders (owned by specialists):

| Module id | Folder | Tests | Owner |
| --- | --- | --- | --- |
| `menu-cache` | `src/optimisations/menus/` | `tests/menus/` | S3 (`menu-cache`) |
| `menu-preload` | `src/optimisations/preload/` | `tests/preload/` | S2 (`menu-preload`) |

Lead-owned shared changes: `src/shared/constants.js`, `src/core/hooks.js`,
`src/entry/userscript.js`, `docs/`, root docs, `dist/`, `package*.json`.
Verification (S6) owns `tests/helpers/`, `tests/integration/`,
`scripts/benchmark*.mjs`, `benchmarks/`. Memory specialist (S5) owns
`tests/memory/` additions.

### Shared limits added to `BCO_LIMITS`

| Limit | Value | Meaning |
| --- | --- | --- |
| `MENU_APPEARANCE_CACHE_ENTRIES` | 4 | Max cached `AssetGetAllAppearanceForCharacter` result maps |
| `MENU_PRELOAD_START_DELAY_MS` | 1000 | Fallback initial delay when no game-load promise exists |
| `MENU_PRELOAD_IDLE_TIMEOUT_MS` | 2000 | `requestIdleCallback` timeout for one prefetch step |
| `MENU_PRELOAD_BUSY_RETRY_MS` | 750 | Retry delay when a screen is loading |

### Hook ownership (new targets, all priority 0)

| Target | Module | Purpose | Dependencies |
| --- | --- | --- | --- |
| `AssetGetAllAppearanceForCharacter` | `menu-cache` | Bounded cached grouped-asset map keyed by family, inventory names, module/screen, chat space, in-chat-room flag and `Asset.length`; returns a fresh Map of fresh arrays per hit | `Character.Inventory`, `CurrentModule`, `CurrentScreen`, `ChatSearchGetSpace`, `ServerPlayerIsInChatRoom`, `Asset` |
| `DialogInventorySort` | `menu-cache` | In-place sort of `DialogInventory` with one reused `Intl.Collator` when the array and every `SortOrder` are strings; otherwise delegate to base | `DialogInventory` |
| `InventoryReplaceAppearance` | `menu-cache` | Skip the base rebuild for the shared `"InventoryAllow"` helper character only when input item references/order and current helper `Appearance` references/order equal the last successful base result and all items pass the base's normalization checks | `Asset`, `InventoryAllow` helper |

All existing 14 hook policies stay unchanged. No hook may be added outside
these three in v1.3.

## Module `menu-preload` (`src/optimisations/preload/`)

Exports from `index.js`:
`MENU_PREFETCH_TARGETS`, `createMenuPreloadModule`, `menuPreloadModules`.

- Module object: `{ id: 'menu-preload', init(ctx), dispose(), getStats() }`.
- `MENU_PREFETCH_TARGETS`: frozen array of 11 frozen entries, in this order:
  1. `{ module: 'Character', screen: 'Appearance' }`
  2. `{ module: 'Character', screen: 'Wardrobe' }`
  3. `{ module: 'Character', screen: 'InformationSheet' }`
  4. `{ module: 'Character', screen: 'Preference' }`
  5. `{ file: 'Assets/LayerNames.csv' }`
  6. `{ file: 'Assets/ColorGroups.csv' }`
  7. `{ module: 'Character', screen: 'FriendList' }`
  8. `{ module: 'Character', screen: 'Title' }`
  9. `{ module: 'Character', screen: 'OnlineProfile' }`
  10. `{ module: 'Character', screen: 'BackgroundSelection' }`
  11. `{ module: 'Character', screen: 'Relog' }`
  Screen paths (`Screens/Character/<Screen>/Text_<Screen>.csv`) and both asset
  paths were verified to exist in R135. Screen entries call
  `win.TextPrefetch(module, screen)`; file entries call
  `win.TextPrefetchFile(file)` (both share `TextAllScreenCache` and
  `CommonCSVCache`; idempotent, no duplicate fetches if the game loaded first).
  Do not prefetch `Text_ItemColor.csv` or `Text_ActivityDictionary.csv` (they
  do not exist and would 404).
- Scheduling:
  - After `init`, wait for essential startup completion via the existing
    `GameReadyState.load` promise (lexical first, then `win.GameReadyState.load`).
    If no thenable is available, use one `win.setTimeout(..., MENU_PRELOAD_START_DELAY_MS)`
    before starting.
  - If disposed before start, do nothing.
  - Process one target per idle step using `win.requestIdleCallback(cb, { timeout: BCO_LIMITS.MENU_PRELOAD_IDLE_TIMEOUT_MS })`;
    fallback `win.setTimeout(cb, 0)` when `requestIdleCallback` is missing.
  - If a needed function is missing (`win.TextPrefetch` for screen entries,
    `win.TextPrefetchFile` for file entries), stop gracefully (no error log,
    `unavailable: true`).
  - Busy check before each item: if `win.ScreenIsLoading === true` (with
    lexical fallback), do not consume the item; schedule one retry with
    `win.setTimeout(..., MENU_PRELOAD_BUSY_RETRY_MS)` then request idle again.
    No polling when idle; queue is bounded by the fixed 11-entry list.
  - Call the target's prefetch function once per item; wrap per-item errors
    (count `errors`, continue). Stop when the list is empty (`finished: true`).
  - `dispose()` cancels any pending idle callback (`win.cancelIdleCallback`) or
    timeout (`win.clearTimeout`), marks disposed, drops the queue, and is safe
    to call repeatedly. `init` re-creates state. `ctx.onDispose` cleanup is
    registered.
- `getStats()` exact shape:
  `{ started, finished, unavailable, prefetched, deferred, errors, remaining }`
  with booleans/numbers; `remaining` is queue length (0 after stop/dispose).
  No diagnostic counters/keys are added (keeps `DIAGNOSTIC_KEYS` headroom); no
  console output.
- No game function hooks; no permanent timers/rAF loops; no network requests
  other than the game's own `TextPrefetch`/`TextPrefetchFile` CSV fetches for
  the 11 verified files.

## Module `menu-cache` (`src/optimisations/menus/`)

Exports from `index.js`: `createMenuCacheModule`, `menuCacheModules`
(and `MENU_CACHE_PRIORITY = 0`).

- Module object: `{ id: 'menu-cache', init(ctx), dispose(), getStats(), clearCache() }`.
- init registers the three hooks above at priority 0 via `ctx.hook`, each
  independently (a missing/throwing hook must not prevent the others or throw
  out of `init`). Register one `ctx.onDispose` cleanup.
- All hook callbacks: preserve `this`/args, call `next(args)` exactly once on
  any fallback, return base result unchanged, let base errors propagate, and
  never throw their own errors into the game. After dispose, callbacks delegate
  to `next(args)`.
- `getStats()` exact shape:
  ```js
  {
    hooks: { appearanceMap: boolean, inventorySort: boolean, replaceAppearance: boolean },
    appearance: { size, limit, hits, misses, evictions, bypasses },
    inventorySort: { fastSorts, delegated },
    replaceAppearance: { fastPathHits, baseCalls },
  }
  ```
  `limit === BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES`. `dispose()` clears all
  cache entries and helper snapshots, resets stats to zero/false, is idempotent
  and allows re-init. `clearCache()` drops recomputable cache entries and helper
  snapshots without changing hook state/counters.

### 1. `AssetGetAllAppearanceForCharacter` cache

- Hook args: `args[0] = char`. Only cache when `char` is an object with string
  `AssetFamily` and array `Inventory`; `win.Asset` is an array;
  `win.CurrentModule` and `win.CurrentScreen` are strings;
  `win.ChatSearchGetSpace` and `win.ServerPlayerIsInChatRoom` are functions and
  return without throwing; every `char.Inventory` entry is an object with
  Group/Name. Otherwise delegate (`bypasses++`).
- Key = family + module + screen + chat space + in-chat-room flag +
  `Asset.length` + ordered inventory Group/Name signature. Separator strings
  must not collide with plausible names (use control characters, not `|`/`/`).
- On hit: return a **fresh** `Map` whose values are fresh arrays copied from
  the cached arrays (`assets.slice()`), preserving insertion order; callers
  can never mutate cached data. Hit moves the entry to newest (LRU).
- On miss: `const result = next(args)`; return `result` unchanged. If `result`
  is a `Map`, store a deep-enough copy (fresh Map + fresh arrays of the same
  Asset references) under the key. Count `misses` only for cacheable calls
  that returned normally. Bound entries to `MENU_APPEARANCE_CACHE_ENTRIES`;
  evict oldest (`evictions++`). Any internal error falls back to base without
  breaking the game.
- Invalidation is by key: inventory names, character family, module/screen,
  chat space, in-chat-room flag and asset table length are all included, so a
  changed input cannot hit an old result. Asset objects/table are static after
  `AssetLoadAll` in R135 (addon-added assets append and change length).
- Never cache exceptions; base throws propagate.

### 2. `DialogInventorySort` collator

- Read `win.DialogInventory`; fast-sort **only** if it is an array and every
  element is an object with a string `SortOrder`. Otherwise delegate
  (`delegated++`, `next(args)`).
- Use one lazily created `Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })`
  (if unavailable/throws, delegate). Sort in place with
  `(a, b) => collator.compare(a.SortOrder, b.SortOrder)` and return `undefined`
  (matches R135 base). Order must be identical to base; count `fastSorts++`.
- If the fast sort throws before completion, delegate to `next(args)` once and
  return its result (`delegated++`).
- No copy of the array; same element objects and in-place behaviour.

### 3. `InventoryReplaceAppearance` helper fast path

- Fast path only when `args[0]` is the shared prerequisite helper
  (`C.CharacterID === 'InventoryAllow'`), `Array.isArray(args[1])`,
  `options` (`args[2]`) is `undefined` or `null`, `Array.isArray(C.Appearance)`,
  `win.Asset` is an array, and every input item is a non-null object whose
  `Asset` is in `win.Asset`.
- Snapshot stored per helper `C` in a `WeakMap`: `{ input: Item[], output: Item[] }`
  from the last successful base call. Hit requires:
  1. `input` equals the incoming `items` array by element reference and length
     in the same order;
  2. cached `output` equals the current `C.Appearance` by element reference and
     length in the same order;
  3. every input item is already normalized as the base would leave it
     (`Property` is a non-null non-array object, `Color` is an array,
     `Difficulty` is a finite number, `Craft` is undefined or an object).
  On hit return `undefined` without calling `next` (`fastPathHits++`).
- Otherwise call `next(args)` once (`baseCalls++`), return its result
  unchanged, and after a normal return store fresh `input`/`output` snapshots
  (`items.slice()`, `C.Appearance.slice()`). Never swallow base errors.
- Only the `"InventoryAllow"` helper is affected; all other characters always
  go to base. This preserves `InventoryAllow`, `InventoryDisallow`,
  `InventoryPrerequisiteMessage` and all their hooks; it only avoids rebuilding
  the identical helper appearance (same Item objects) within a group build and
  across unchanged rebuilds.

## Non-goals / rejected for v1.3 unless evidence changes

- No result cache for `InventoryAllow`/`InventoryDisallow` or whole
  `DialogInventoryBuild` (would bypass other addon hooks/side effects and needs
  broad invalidation). The narrow `InventoryReplaceAppearance` helper fast path
  does skip functions inside the identical helper rebuild (`InventoryWearItems`,
  `InventoryRemove` for the helper), so addon hooks on those functions do not run
  for fast-path hits, as do addon hooks on `InventoryReplaceAppearance` itself at
  a lower priority than BCO's 0. Inspected CRABS/BCX do not hook them;
  BCTweaks was not inspected. This trade-off is documented in the README
  limitations. The appearance map cache also stores the `Asset` array reference
  per entry and treats a replaced table (even equal length) as a miss.
- No hooks on `CharacterLoadEffect`, `PoseRefresh`, `DialogInventoryBuild`,
  `CommonSetScreen` or rendering functions.
- No canvas/image cache changes; R135 already memoises `DrawTextFit` sizes and
  has its own image caches (game purges hourly, CRABS prunes transitions).
  Specialist 4 also verified that `DrawTextFit` performs 0 `measureText` calls
  with R135's memoisation, and that `AppearanceRun`, `CharacterRefresh` and
  `WardrobeRun` costs are real drawing/animation work. Prefetching the 17
  Appearance button icons via `DrawGetImage` was investigated (would cost 17
  early image requests and ~0.5 MB decoded) and deferred; no image prefetch and
  no rendering hook are part of v1.3.
- No UI, settings, preload indicator, overlay, public API, dependencies.

## Verification plan

- Unit tests with fake `ctx` per logic change (no `src/core` imports in unit
  tests): `tests/preload/`, `tests/menus/`, lifecycle/bounds in `tests/memory/`.
- Integration tests via the R135-faithful simulator + built userscript:
  updated expected 8 modules/17 hooks and a new `tests/integration/v13.integration.test.js`.
- Specialist 1 findings deferred/rejected for v1.3 (document as limitations):
  repeated `CharacterLoadEffect`/`PoseRefresh` on the helper (~9–14 ms per
  Cloth build), `DialogInventoryAdd` O(n²) duplicate scan (~8–10 ms),
  `UseCharacterInPreviews=true` preview canvas rebuilds (~440–495 ms per group
  click), `ShowCharactersInWardrobe=true` preview rebuilds (~611 ms per open),
  `CharacterRefresh` canvas work, and `ElementPositionFixed` forced layouts.
- Benchmarks: synthetic/module-level (`scripts/benchmark-v13.mjs`, labelled
  synthetic), live R135 headless Chrome with synthetic player (not signed in)
  comparing dist v1.2.0 vs v1.3.0 via `scripts/benchmark-live-v13.mjs`, and the
  JSDOM report (`scripts/benchmark-v13-report.mjs`). No claim of logged-in
  gameplay.
- Single read-only audit after file changes; fix worthwhile findings; full
  `npm run check`; docs; version 1.3.0; commit/push main; remote verification.

## Final verification (v1.3.0)

- `npm run check`: 29 test files / 465 tests passed; 19/19 distribution checks
  passed; artifact 142,724 bytes (28,228 bytes gzip, 4,345 lines), sha256
  `efdac9ce6259516909b7758bd12ba33cb4491c9c8d375cf3fe370bdb359c8f37`.
- Synthetic benchmark (`scripts/benchmark-v13.mjs`):
  `benchmarks/v1.3-synthetic-results.md` — appearance map base p50 6.831 ms ->
  cache hit 0.137 ms (miss 7.818 ms); sort 8.112 -> 0.369 ms; 268 helper
  rebuilds per build 3.370 -> 0.411 ms steady (first build 3.881 ms); bypass
  overhead 0.026–0.189 µs/op; preload model 11/11 targets, 3494 ms modeled cold
  wait -> 0 ms at t=3000 ms. Synthetic only, not live game.
- Live R135 comparison (`scripts/benchmark-live-v13.mjs`, raw data
  `benchmarks/v1.3-live-raw.json`, results `benchmarks/v1.3-live-results.md`):
  fresh-profile headless Chrome run on the real R135 page, not logged in, same
  seeded synthetic player (420 owned items, 8 outfits) with `dist/bco.user.js`
  v1.2.0 vs v1.3.0. v1.3 loaded 8/8 modules and 17 hooks, 0 patches, one BCO
  registration, no console errors/warnings, `menu-preload` prefetched 11/11
  targets, `menu-cache` recorded 12 appearance hits, 8 fast sorts, 2,644 helper
  fast-path hits and 58 base calls. Median first opens: Appearance 717 -> 37 ms,
  InformationSheet 500 -> 75 ms, Wardrobe 175 -> 42 ms, OnlineProfile
  165 -> 22 ms, first Layering init 237 -> 16 ms; warm Appearance reopen
  32 -> 1.2 ms; Cloth `DialogInventoryBuild` 50 -> 39 ms first and 38 -> 31 ms
  repeat. Cached appearance maps and sorted inventory order matched the original
  game functions; fresh Map and arrays on hits. A focused warm-open probe
  (8 samples each) measured direct InformationSheet/Title/OnlineProfile opens
  as equal within noise; sequential probe differences were small and mixed
  across runs (no v1.3 code runs on those paths). Cold fetch times vary with
  network timing.
- JSDOM report (`scripts/benchmark-v13-report.mjs`): `benchmarks/v1.3-report.md`;
  chat/rendering/runtime/memory/networking workloads and 22 integrity checks
  including 8 active modules and all 17 hooks.
- Not tested: logged-in gameplay, real CRABS/BCX/BCTweaks installations,
  Violentmonkey installation, live frame-time/FPS/heap profiling.
