# BCO Development Guide (Agents and Maintainers)

## 1. Mission

BCO (Bondage Club Optimised) is a standalone Violentmonkey userscript that makes Bondage Club do **less unnecessary work** while preserving the same game: gameplay, appearance, graphics, animations, chat, replies, ordering, autoscroll, separators, whispers/emotes/system messages, normal networking and addon compatibility.

Make the game do less unnecessary work — never less actual work. Do not remove features, reduce visual quality, suppress messages, change gameplay or chase benchmark numbers by cutting functionality.

## 2. Release and source targets

- Current version: **1.4.0** (`src/shared/constants.js`, `package.json`, `package-lock.json`).
- Live game target: Bondage Club **R135**; master source is R136Alpha1.
- Official Mod SDK in the game page: **v1.2.0** (`window.bcModSdk`, `apiVersion === 1`). BCO never bundles an SDK copy.
- Production artifact: `dist/bco.user.js`, built by `scripts/build.mjs` (owned by the lead).
- Repository: `https://github.com/AliciaxxBC/BCO-Bondage-Club-Optimised-`, branch `main`.
- Artifact URL: `https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main/dist/bco.user.js`.
- Stack: ESM JavaScript, no TypeScript, no runtime dependencies. Dev dependencies only: esbuild, vitest, jsdom.
- Node.js: `^22.22.2 || ^24.15.0 || >=26.0.0`.

## 3. Non-negotiable engineering rules

1. **Preserve functionality and visuals.** Never disable animations, effects or filters; never alter drawing sizes, text output or timing; never drop or hide chat messages, replies, separators or counters.
2. **Evidence first.** Every optimisation needs a verified source-level bottleneck, a safe correction, a compatibility assessment, a before/after measurement where possible and regression tests. Do not invent improvements.
3. **Event-driven and bounded.** No permanent timers, polling loops or always-on rAF loops. Every long-lived structure is bounded by a `BCO_LIMITS` constant. No duplicate listeners or hooks.
4. **No protocol changes.** No retries, resends, duplicate sends, extra network traffic, rate-limit bypass or suppression of legitimate errors. Never claim exactly-once delivery. Random voids are not fixed by BCO.
5. **SDK only.** Register `BCO` once with `registerMod`; register hooks only through `api.hookFunction` (via `ctx.hook`). Never call `patchFunction`, never mutate `window.bcModSdk`, never hide SDK warnings. Missing target functions must be skipped gracefully.
6. **Cooperative compatibility.** Do not mutate shared message objects, do not delete shared resources early, do not assume BCO is the only addon. Follow the hook ownership table; never add a second hook for an owned target without coordination.
7. **Safety and honesty.** Do not use `eval` or `innerHTML` in BCO code. Do not leak secrets, debug logs or per-message console output. Report unfavourable results and unverified areas honestly.
8. **Minimal scope.** No settings UI, no dashboard, no new dependencies without a compelling technical reason. No protocol or chat traffic changes and no duplicate requests; `menu-preload` requests 11 fixed menu/asset text CSVs earlier through the game's own `TextPrefetch`/`TextPrefetchFile` helpers (shared game caches), and v1.4 `warmup` asks the game's own `DrawGetImage`/`DrawImageCache.get` to load preview images in idle time (shared game image cache; never duplicate `Image` objects, decode calls or cache deletion).

## 4. Architecture and file ownership

| Role / agent | Owns | Must not edit |
| --- | --- | --- |
| Lead integrator | `src/entry/`, `src/core/`, `src/shared/`, `docs/`, root docs, `scripts/build.mjs`, `scripts/verify-dist.mjs`, `dist/`, `package.json` | — |
| Chat specialist | `src/optimisations/chat/`, `tests/chat/` | Other areas, core, dist |
| Rendering specialist | `src/optimisations/rendering/`, `tests/rendering/` | Other areas, core, dist |
| Runtime specialist | `src/optimisations/runtime/`, `tests/runtime/` | Other areas, core, dist |
| Memory specialist | `src/optimisations/memory/`, `tests/memory/` | Other areas, core, dist |
| Networking specialist | `src/optimisations/networking/`, `tests/networking/` | Other areas, core, dist |
| Menu specialist | `src/optimisations/menus/`, `src/optimisations/preload/`, `tests/menus/`, `tests/preload/` | Other areas, core, dist |
| Cache and image-warming specialist | `src/shared/cache-manager.js`, `src/optimisations/images/`, `src/optimisations/warmup/`, `tests/cache/`, `tests/images/`, `tests/warmup/` | Other areas, core, dist |
| Verification specialist | `tests/helpers/`, `tests/integration/`, `scripts/benchmark*.mjs`, `benchmarks/` | `src/`, core, constants, package, docs |
| Auditor | Read-only review; reports gaps to the lead | All files |

The lead reviews every change, resolves conflicts, wires production modules in `src/entry/userscript.js`, builds, benchmarks, audits, commits and pushes.

## 5. Module contract

A module is a plain object:

```js
{
  id: 'unique-kebab-id',
  init(ctx) { /* register hooks, attach cleanup; must not throw */ },
  dispose() { /* optional: release resources */ },
  getStats() { /* optional cheap snapshot */ },
  clearCache() { /* optional: drop recomputable cache entries */ },
  publicApi: { exampleQuery(input) {} }, // optional, exposed on window.BCO
}
```

- `init(ctx)` must not throw. One failing module must never stop the others or the base game.
- Each area exports its module array from `index.js`, then `src/entry/userscript.js` passes the arrays to `startBco({ modules })`. Production order: `chat-retention`, `memory`, `rendering`, `rendering-text`, `runtime`, `networking`, `menu-cache`, `menu-preload`, `warmup`.
- `ctx` provides: `win`, `api`, `caches` (central cache-budget manager, `null` in standalone fake contexts that do not provide one), `hook(target, priority, callback)`, `onDispose(fn)`, `diagnostics` (`info`, `warn`, `error`, `counter`, `note`, `event`), `now()`.
- Cache managers/services live in `src/shared/` (for example `cache-manager.js`, `server-queue.js`, `constants.js`); modules must treat `ctx.caches` as optional and guard every call.
- `ctx.hook` checks that the target exists as a function before calling the SDK. If missing, it counts `hooks.skipped`, writes one info line and returns `false`. Callback errors are caught once, reported, that hook is disabled, and the base call still runs. Base errors propagate unchanged.
- Hooks must preserve `this`, arguments, return values and call `next(args)` exactly once unless a documented safe skip applies (runtime idle skip only).
- `publicApi` functions are merged by the registry from **active** modules only, first name wins. Bootstrap filters invalid names and reserved names (`version`, `status`, `dispose`, `getDiagnostics`). Public API functions must be read-only, synchronous and bounded.
- Unit tests for modules use a fake `ctx` and must not import `src/core/`.
- Shared limits live in `src/shared/constants.js` only. Do not hard-code a second limit.

## 6. Hook ownership and priorities

The Mod SDK chain is priority-ordered: **higher priority wraps lower priority**, so higher-priority pre-`next` code runs earlier and its post-`next` code runs later. Priority `-10000` is innermost (nearest the base function); `10000` is outermost. One owner per target:

`src/core/hooks.js` holds the central `HOOK_POLICIES` map (expected module, purpose and dependencies for every production target). The hook manager records owner `BCO`, module, target, priority, purpose, dependencies, lifecycle (`active`/`disabled`/`removed`), failure message and cleanup remover; it rejects duplicate hooks on an owned target and hooks from a module other than the policy owner (`hooks.conflicts`). `BCO.getDiagnostics().hooks` exposes a metadata snapshot. Update `HOOK_POLICIES` with the hook table when ownership changes.

| Module | Target | Priority | Purpose |
| --- | --- | --- | --- |
| `chat-retention` | `ChatRoomAppendChat` | `-10000` | Retire/protect messages before the base append |
| `chat-retention` | `ChatRoomMessageGetById` | `0` | Base DOM lookup first, archive fallback as lightweight element |
| `chat-retention` | `ChatRoomScrollToReplyID` | `0` | Restore archived target, then base scroll on connected node |
| `chat-retention` | `ChatRoomClearAllElements` | `0` | Reset archive and temporary restored node |
| `memory` | `ChatRoomLeave` | `-100` | After base leave, cleanup only when `ChatRoomData == null` |
| `rendering` | `ChatRoomChatInputChangeHandler` | `0` | Coalesce input resize to one rAF update |
| `rendering-text` | `fragmentText` | `0` | Bounded wrap cache keyed by font/text/width |
| `rendering-text` | `GetWrapTextSize` | `0` | Bounded result-font cache keyed by font/text/width/maxLine |
| `runtime` | `ServerSendQueueProcess` | `-10000` | Skip base pump when queue is readable and empty |
| `networking` | `ServerSend` | `0` | Observation + bounded pending chat echo entries |
| `networking` | `ChatRoomMessage` | `0` | Read-only echo confirmation matching |
| `networking` | `ServerConnect`, `ServerDisconnect`, `ServerReconnecting` | `0` | Connection state, counters, single warning |
| `menu-cache` | `AssetGetAllAppearanceForCharacter` | `0` | Bounded 16-entry cached appearance asset map; fresh Map/arrays on hit; reports estimated bytes |
| `menu-cache` | `DialogInventorySort` | `0` | In-place sort with one reused `Intl.Collator` when all `SortOrder` values are strings |
| `menu-cache` | `InventoryReplaceAppearance` | `0` | Skip identical `InventoryAllow` helper rebuilds with unchanged input/output snapshots; reports estimated bytes |
| `warmup` | `DialogInventoryBuild` | `0` | Observational post-`next` selection of up to 27 preview image URLs on `Character/Appearance`; no result change, no skip |

Non-SDK listener: `chat-retention` registers one passive `document` `click` **capture** listener in `init` and removes it in `onDispose`; it never stops/prepends the event. It restores an archived reply target before the game's reply-indicator handler runs.

Priority changes require source evidence from the game and inspected addons. v1.2 removes the old `memory` `ChatRoomSendChat` hook (priority 20): `ChatRoomLastMessage` is game-owned and is never trimmed, so there is no BCO hook around BCX's history writes at 0/5/10. `memory` owns only `ChatRoomLeave` (-100). v1.3 adds three priority-0 menu hooks owned by `menu-cache`; v1.4 adds the observational priority-0 `DialogInventoryBuild` hook owned by `warmup` (calls `next` once, returns the base result unchanged, and selects/enqueues preview URLs only after a normal return on `Character/Appearance`). None of the inspected addons (CRABS, BCX) hooks those targets; BCTweaks was not inspected. The total is 18 hooks across all nine modules. Image warming never hooks `DrawGetImage`/`DrawImageCache`, never creates `Image` objects, never calls `.decode()`, and never deletes/clears/unloads game images.

## 7. Shared limits and data contracts

| Limit | Value | Meaning |
| --- | --- | --- |
| `CHAT_ACTIVE_MESSAGES` | 50 | Normal rendered message window |
| `CHAT_ARCHIVE_ENTRIES` | 300 | Lightweight retired-message records |
| `CHAT_SEARCH_RESULTS` | 50 | Maximum `BCO.searchChat` results |
| `CHAT_RESTORE_VISIBLE_MS` | 6000 | Lifetime of one temporary restored reply target |
| `RENDER_TEXT_CACHE_ENTRIES` | 2048 | `fragmentText` cache bound (v1.3: 256) |
| `RENDER_WRAP_SIZE_CACHE_ENTRIES` | 2048 | `GetWrapTextSize` result-font cache bound (v1.3: 256) |
| `NET_PENDING_CHAT_MAX` | 32 | Outgoing chat payloads tracked for echo confirmation |
| `NET_PENDING_CHAT_TTL_MS` | 30000 | Lazy expiry for pending entries that already carry an emitted `MsgId` |
| `MENU_APPEARANCE_CACHE_ENTRIES` | 16 | Cached `AssetGetAllAppearanceForCharacter` result maps (v1.3: 4) |
| `MENU_PRELOAD_START_DELAY_MS` | 1000 | Fallback prefetch start delay when no game-load promise exists |
| `MENU_PRELOAD_IDLE_TIMEOUT_MS` | 2000 | `requestIdleCallback` timeout for one prefetch step |
| `MENU_PRELOAD_BUSY_RETRY_MS` | 750 | Retry delay when a screen is loading |
| `CACHE_BUDGET_BYTES` | 314572800 (300 MiB) | Soft total headroom for BCO-managed caches; never allocated as dummy data |
| `CACHE_MENU_BUDGET_BYTES` / `CACHE_APPEARANCE_BUDGET_BYTES` / `CACHE_TEXT_BUDGET_BYTES` / `CACHE_IMAGE_BUDGET_BYTES` / `CACHE_WARMUP_BUDGET_BYTES` | 60 / 60 / 35 / 110 / 35 MiB | Starting category budgets (reallocation allowed through effective total eviction) |
| `CACHE_EVICT_TARGET_RATIO` | 0.9 | Under pressure, evict down to this fraction of the total budget |
| `IMAGE_WARM_MAX_ENTRIES` | 256 | Maximum preview URLs tracked for warming per session |
| `IMAGE_WARM_MAX_PENDING` | 64 | Maximum preview URLs queued for warming |
| `IMAGE_WARM_MAX_PER_BUILD` | 27 | Maximum preview URLs selected from one `DialogInventoryBuild` (3 pages of 9) |
| `IMAGE_WARM_MAX_ESTIMATED_BYTES` | 110 MiB | Cap on estimated decoded bytes of tracked warmed images |
| `IMAGE_WARM_IDLE_TIMEOUT_MS` | 2000 | `requestIdleCallback` timeout for one warming step |
| `IMAGE_WARM_BUSY_RETRY_MS` | 750 | Retry delay while a screen is loading |
| `IMAGE_WARM_LOAD_RETRY_MS` | 100 | Recheck delay while the previous warmed image is still decoding |
| `IMAGE_WARM_AWAIT_TIMEOUT_MS` | 8000 | Maximum wait for one started image before starting the next; URL stays tracked and is never re-requested |
| `DIAGNOSTIC_EVENTS` | 50 | Diagnostic ring buffer |
| `DIAGNOSTIC_KEYS` | 64 | Counter/state name cap |

**Chat record fields:** `msgId`, `className`, `sender`, `target`, `time`, `name`, `content`. Records never hold DOM references.

**Chat DOM invariants:**
- The 50-message active bound counts only **unprotected** messages outside collapsed sections. Messages inside any collapsed separator's section (`aria-expanded="false"` on `.chat-room-sep-collapse`, fallback `ChatRoomSep.IsCollapsed`) must not be retired, and collapsed separators must not be retired. Real nodes stay so uncollapse shows the same messages and keeps listeners. Protected messages do not consume the 50-message budget, so the log can exceed 50 messages while a section is collapsed; retention trims unprotected messages only, and after uncollapse later appends trim back to 50.
- Pure-log fast path (v1.2): when all direct children are normal unprotected messages, retention caches `{ count, first, last }` and verifies child count, first/last element identity, parent and owner on each append. If valid, pruning removes the oldest excess direct children directly without scanning every child. Any separator, wrapper, restored node, owner change, clear or mismatch falls back to the full child scan and invalidates the cache. Known residual risk: replacing a middle child while preserving the count and both first/last anchors is not detected by the anchors.
- Separator paths (v1.2): collapse controls are cached per separator in a `WeakMap` (the control's `aria-expanded` attribute is still read each append). Protected-only fast path: when the whole log is one collapsed separator followed only by its protected messages and the cached shape (separator identity/first position/collapsed state/direct child count/cached control) still matches, retention skips the child scan. Any shape change or new separator invalidates it. Record extraction uses `getElementsByClassName` with the old selector queries as fallbacks; the chat log element is cached while same-id/same-document/connected.
- Archive (v1.2): retired records are stored in a fixed-size ring buffer (300 slots), so append and oldest-eviction are O(1) instead of shifting the array. Order and newest-matching duplicate-id semantics are unchanged; search scans the ring newest-first without copies.
- Orphan separators retire only when directly above a retiring message, non-collapsed, not the active separator, and no protected section remains under them.
- Restored reply nodes (`bco-restored-message`, `data-bco-restored="true"`) are temporary UI: at most one, excluded from message counting/pruning/archive insertion, removed on the next append, clear, timeout (6 s, cleared on removal/dispose) or dispose. They are inserted as first element child and delegated to the base scroll.
- Materialised archive nodes are detached lightweight elements built without `innerHTML`; they copy class names (including addon classes), data attributes, name and content with `msgid`. Never keep them in the archive or count them as active.
- Messages older than 50 active + 300 archived records return the game's normal missing-message behaviour.

**Memory:** BCO does not mutate game state. `ChatRoomLastMessage` / `ChatRoomLastMessageIndex` are game-owned and **never** trimmed, clamped or reordered (v1.1's 200-entry trim broke R135 auto-punish items that use its growing length as a speech counter). `CharacterDeleteAllOnline()` stays game-owned. Memo-cache clearing after `ChatRoomLeave` only calls `clearCache()` on `DrawingGetTextSize`, `RectFitIntoRect`, `ExtendedItemRequirementCheckMessageMemo` when they exist as functions with a function `clearCache` and `win.ChatRoomData == null`; also on dispose. The same post-leave condition calls `ctx.caches.clearRoomScoped()`, which drops only BCO-owned `scope: 'room'` caches/queues (appearance map cache, image-warm queue/tracking) and never deletes shared game images. Never touch game image, audio or character caches. No other game cleanup was added in v1.2 because no other source-verified safe target exists.

**Cache manager and v1.4 caches:** `src/shared/cache-manager.js` provides `createCacheManager({ win, now, budgetBytes, categoryBudgets, evictTargetRatio })` -> `{ register(definition), enforce(), clearCategory(category), clearRoomScoped(), clearAll(), snapshot(), getBytes(), getBudgetBytes(), size(), dispose() }`. `register` returns a handle `{ id, report(bytes, entries?), unregister() }`; the manager itself has no `get` or `unregister` method. It owns no data: each provider supplies `id`, `category` (`menu`/`appearance`/`text`/`images`/`warmup`), `priority` (1 speculative, 2 normal, 3 hot), `scope` (`room`/`session`), `getStats`, and `trimTo`/`clear` callbacks. Accounting is approximate and synchronous; all provider/browser-memory callbacks are guarded. Eviction runs only when estimated total bytes exceed `CACHE_BUDGET_BYTES` and drops lowest priority, then least recently reported, then largest until at or below `CACHE_EVICT_TARGET_RATIO` of budget. Diagnostics exposes the snapshot at `BCO.getDiagnostics().caches` (`budgetBytes`, `totalBytes`, `pressureEvents`, `evictions`, `roomClears`, categories with budgets/bytes/caches, optional `browserMemory`). Dispose unregisters providers and zeroes totals. The 300 MiB total and category budgets are **headroom**, never an allocation target; no dummy data is created and empty categories stay at 0 bytes. The 300 MiB total is an **upper guardrail**: shipped caches are hard-capped far below it (text 2,048 entries per cache, appearance 16 entries, image warming 256 tracked previews / 110 MiB estimated decoded bytes; the menu and warmup categories currently have no byte providers), so normal use stays far below the total and eviction pressure is not expected.
- `rendering-text`: `fragmentText` and `GetWrapTextSize` caches are 2,048 entries each, keep the v1.3 keys/validity/fresh copies, and report `estimatedBytes` (`cacheBytes`, `wrapSize.cacheBytes`) with manager ids `rendering-text.wrap` and `rendering-text.wrapSize`.
- `menu-cache`: appearance-map cache is 16 entries with manager id `menu-cache.appearance` (`scope: room`); helper snapshots report `estimatedBytes` with id `menu-cache.replaceAppearance` (`scope: session`).
- `image-warm` controller (`src/optimisations/images/image-warm.js`, manager id `image-warm.images`, `scope: room`, priority 1) tracks estimated decoded bytes and queue state only; its `trimTo`/`clear` callbacks drop BCO queue/tracking and never touch the game's `DrawImageCache`. Its provider reports `entries = tracked.size + queue.length` and re-reports on enqueue and queue drops, so `clearRoomScoped()` cancels warming that was queued but had not started before the first idle step. It uses `CACHE_CATEGORIES.IMAGES` / `CACHE_PRIORITIES.SPECULATIVE` from the cache manager.

**Runtime:** read `ServerSendRateLimitQueue` read-only (window array or lexical `const` fallback). Skip base only when it is an array with `length === 0`; otherwise call `next(args)` once. Never modify throttle timestamps, queue, limits or ordering.

**Networking:** observation only. Pending entries hold payload references in a FIFO list capped at 32. Entries that already carry an emitted `MsgId` expire lazily after `NET_PENDING_CHAT_TTL_MS` (30 000 ms) on the next observation (send, echo, disconnect/at-risk read or `getStats`); no timer is created. Expiry/eviction increments `net.chat.unconfirmed` and records one bounded event. Entries without a `MsgId` may still wait in the game's rate-limit queue and are **never** expired by TTL (only by the 32-entry FIFO bound). Tracked sends are Chat, Emote and self-Whisper (`Whisper` with `Target === Player.MemberNumber`); R135 displays whispers to other members locally and the server does not echo them back, so those are not tracked. Only the player's own echoed chat/emote/self-whisper message with a dictionary `MsgId` confirms a pending entry (matched before stale entries are expired); a same-object local display copy is ignored. Disconnect warning fires once per disconnect with queued/pending counts; pending entries are left in place (no resend, retry, drop or reorder). Missing `ChatRoomMessage` target disables echo tracking. `send-monitor` reads the pre-send queue only while a rate-limit episode is saturated. No per-message console output.

**Menus (v1.3/v1.4):** no UI, no rendering hooks, no forced image decode or cache mutation. No protocol/chat traffic changes and no duplicate requests: `menu-preload` only calls the game's own `TextPrefetch`/`TextPrefetchFile` for the 11 verified text CSVs; v1.4 `warmup` only calls the game's own `DrawGetImage`/`DrawImageCache.get` for preview URLs during idle time.
- `menu-preload` waits for the existing game-load signal (`GameReadyState.load` lexical first, `win.GameReadyState.load` fallback) or the bounded `MENU_PRELOAD_START_DELAY_MS` fallback, then processes the fixed frozen 11-entry `MENU_PREFETCH_TARGETS` list one item per `requestIdleCallback({ timeout: MENU_PRELOAD_IDLE_TIMEOUT_MS })` (fallback `setTimeout(0)`). If `ScreenIsLoading === true`, it does not consume the item; it retries after `MENU_PRELOAD_BUSY_RETRY_MS` then requests idle again. Screen entries call `win.TextPrefetch(module, screen)`; file entries call `win.TextPrefetchFile(file)` for `Assets/LayerNames.csv` and `Assets/ColorGroups.csv`. Missing functions stop the queue gracefully (`unavailable: true`); per-item errors are counted and skipped; `dispose()` cancels pending idle/timeout handles and is idempotent. Stats: `{ started, finished, unavailable, prefetched, deferred, errors, remaining }`. No permanent timers, polling or rAF loop.
- `menu-cache` `AssetGetAllAppearanceForCharacter`: cacheable only when the character has string `AssetFamily` and array `Inventory`, `win.Asset` is an array, `CurrentModule`/`CurrentScreen` are strings, and `ChatSearchGetSpace`/`ServerPlayerIsInChatRoom` return without throwing. Key = family, module, screen, chat space, in-chat-room flag, `Asset.length`, and ordered inventory Group/Name signature with non-colliding separators, plus the `Asset` array reference per entry. Hit returns a fresh Map of fresh arrays; miss returns the base result unchanged and stores a copy when it is a Map; base errors propagate. LRU bound 16. Reports estimated bytes. Dispose clears entries/snapshots and resets stats; `clearCache()` drops recomputable entries without changing hook state/counters.
- `menu-cache` `DialogInventorySort`: fast-sorts in place only when `win.DialogInventory` is an array with all string `SortOrder` values, using one lazily created `Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })`, and returns `undefined`; otherwise or on error delegates once to base.
- `menu-cache` `InventoryReplaceAppearance`: fast path only for the shared helper (`CharacterID === 'InventoryAllow'`), array items, null/undefined options, array `C.Appearance`, array `win.Asset`, and valid asset references. A WeakMap snapshot of the last successful base call's input/output must match incoming items and current helper `C.Appearance` by reference/order, and every item must already have base-normalized `Property`/`Color`/`Difficulty`/`Craft`; on hit return `undefined` without `next`. Otherwise call base once, return its result unchanged, and store fresh snapshots on success. Base errors propagate.
- `menu-preload` owns no hooks and no public API. `menu-cache` owns no public API. `warmup` owns the single observational `DialogInventoryBuild` hook and no public API.
- `warmup` (`src/optimisations/warmup/warmup.js`): after `next(args)` returns normally, when `CurrentModule === 'Character'` and `CurrentScreen === 'Appearance'` and `DialogInventory` is a non-empty array, selects up to 27 preview URLs in display order: `${AssetGetPreviewPath(A)}/${A.Name}${A.DynamicPreviewImage(C) || ''}.png`, skipping hidden items (`CharacterAppearanceItemIsHidden`) and malformed assets. Enqueues to the image-warm controller and starts it only if URLs were added. Errors in selection/enqueue are swallowed; base result and errors pass through unchanged. `clearCache()` drops queued warm URLs only; `dispose()`/re-init disposes the controller. Stats include `hookRegistered` plus controller stats (`pending`, `warmed`, `loaded`, `failed`, `timedOut`, `skippedExisting`, `skippedBudget`, `deferred`, `errors`, `estimatedLoadedBytes`, `trackLimit`, `tracked`, `maxEstimatedBytes`).
- `image-warm` controller: validates relative `Assets/`/`Icons/` paths (no schemes, `..`, backslashes or control chars), dedupes against queued/tracked/existing URLs, checks the game cache via `DrawImageCache.has`/`cache.get`, starts one URL per `requestIdleCallback({ timeout: IMAGE_WARM_IDLE_TIMEOUT_MS })` (or `setTimeout(0)` fallback), skips while `ScreenIsLoading` (busy retry 750 ms; no other interaction deferral), reports queued URLs as manager entries so room leave cancels them, waits for the started image with a 100 ms paced retry and abandons the wait after 8 s (`timedOut`, URL remains tracked and is never re-requested). Bounds: 64 queued, 256 tracked, 110 MiB estimated decoded bytes (`width * height * 4`). Never calls `new Image()`, `.decode()`, `delete`, `clear` or `unload`.

**Diagnostics:** counters and state keys stay under 64, events under 50. One startup info line per load; warnings only for actionable conditions (missing SDK, duplicate load, disconnect).

## 8. Testing requirements

- Add unit tests for every logic change in the owning `tests/<area>/` folder. Use fake `ctx`/`window`; no `src/core` imports in unit tests.
- Integration tests live in `tests/integration/bco.integration.test.js`, `tests/integration/v12.integration.test.js`, `tests/integration/v13.integration.test.js` and `tests/integration/v14.integration.test.js` and use the R135-faithful simulator in `tests/helpers/bc-chat-sim.js`. The simulator models lexical `MainCanvas`/memo caches, separators, reply handlers, dictionary `MsgId` echoes, `fragmentText`, `GetWrapTextSize` (with base-call counter), `ChatRoomScrollHistory`, queue pumps, BCX-style history hooks, the v1.3 menu pipeline (`AssetGetAllAppearanceForCharacter`, `DialogInventorySort`, `InventoryReplaceAppearance` helper, `TextPrefetch`/`TextPrefetchFile` with `CommonCSVCache`) and the v1.4 preview pipeline (`DialogInventoryBuild`, `DrawImageCache`/`DrawGetImage` states, `AssetGetPreviewPath`, `CharacterAppearanceItemIsHidden`, hidden items, idle queue). Memory tests include `tests/memory/history-owned.test.js` (no trim), `tests/memory/long-session.test.js` (accelerated bounds), `tests/memory/v13-menu-cache-lifecycle.test.js`, `tests/memory/v13-preload-lifecycle.test.js` and `tests/memory/v14-cache-lifecycle.test.js` (cache manager, warmup, room leave, dispose/re-init). Unit tests for the modules live in `tests/menus/`, `tests/preload/`, `tests/cache/`, `tests/images/`, `tests/warmup/`, `tests/rendering/`. Keep the simulator faithful to inspected R135/CRABS/BCX source; do not simplify it just to pass.
- Cover required areas: message ordering, whispers/emotes/system messages, formatting, autoscroll/manual scroll, replies, archived lookup/navigation, collapsed separators/counters/uncollapse, search, PageUp/PageDown, preservation of the full game-owned `ChatRoomLastMessage` history past 200 entries (including auto-punish-style length checks), room transitions/leave conditions, addon hook coexistence, pure-log fast path and invalidation, archive ring behaviour, missing targets/SDK/duplicate load, module failure isolation, dispose cleanup, lazy echo TTL and no extra network traffic, wrap/GetWrapTextSize cache invalidation and font equality, idle pump skip vs non-empty pump, menu appearance cache hit/miss/bypass/LRU/fresh-copy/error behaviour and invalidation, collator sort order equality, helper fast-path snapshot/normalization/fallback behaviour, preload order/idle/busy/unavailable/dispose/cancel behaviour, cache-manager registration/accounting/priorities/eviction/invalidation/room-clear/disposal/missing-browser-memory fallback, preview selection order/cap/dynamic suffix/hidden skip/malformed skip, image-warm idle pacing/screen-loading deferral/await timeout/dedupe/existing-cache skip/budget caps/dispose cancellation/no game-cache mutation.
- Never weaken assertions or skip tests to make a build pass. Fix the cause.
- Run `npm run check` (build + full Vitest suite + `verify-dist`). For a focused change, run the affected test file first, then `npm run check` before release.
- Live R135 check (evidence notes at `benchmarks/v1.4-live-results.md` and `benchmarks/v1.3-live-results.md`; v1.2 startup smoke remains in `benchmarks/live-smoke.md`): in headless Chrome on the real R135 page (not logged in) via CDP, inject the built `dist/bco.user.js` after page load and verify 9/9 modules, 18 hooks (including the three `menu-cache` hooks, `DialogInventoryBuild` owned by `warmup`, `GetWrapTextSize`, without `ChatRoomSendChat`), 0 direct patches, one BCO registration, one startup line, no console errors/SDK warnings, `menu-preload` prefetched 11/11 targets, `menu-cache` hits/fast sorts/helper fast-path hits, cached appearance map and sorted inventory order equal to the original game functions, `BCO.getDiagnostics().caches` present with five categories and totals below the configured budget, preview warming counts/estimated bytes (not game-cache mutation), and unchanged idle/cache observables from v1.2. Compare v1.3 vs v1.4 on fresh browser profiles with the same seeded synthetic player. Record it as a **live R135 measurement with a synthetic player, not logged-in gameplay**.

## 9. Benchmarks and measurement rules

- Reproduce with the same build and environment; compare only within the same run.
- `npm run benchmark:browser` → `benchmarks/browser-results.md` (headless Chromium layout proxy; layout engine only, excludes BCO script time and the game). Run this **first**.
- `node --expose-gc scripts/benchmark.mjs` → `benchmarks/results.md` (JSDOM append, lookup, DOM node counts, optional heap delta).
- `node scripts/benchmark-v13.mjs` → `benchmarks/v1.3-synthetic-results.md` (actual v1.3 `menu-cache` and `menu-preload` module code against v1.2-equivalent base behaviour on synthetic R135-shaped data; Node.js only, no JSDOM/browser/live game).
- `node --expose-gc scripts/benchmark-v13-report.mjs` → `benchmarks/v1.3-report.md` (v1.3 JSDOM chat/rendering/runtime/memory/network workloads, 22 integrity checks including 8 modules and 17 hooks, and the browser/live-results excerpts). Run it **last**, after the final build, browser results and live R135 comparison note in `benchmarks/v1.3-live-results.md`. It annotates a wrong artifact with a DRAFT warning; no warning may remain in the release report.
- `node scripts/benchmark-v13.mjs` and `node scripts/benchmark-live-v13.mjs` / `scripts/benchmark-v13-report.mjs` remain the historical v1.3 generators; do not overwrite the v1.3 reports with a newer build.
- `node scripts/benchmark-v14.mjs` → `benchmarks/v1.4-synthetic-results.md` (Node.js-only synthetic v1.4 cache-manager, wrap/appearance capacity, preview selection and virtual-clock warming microbenchmarks; v1.3-equivalent limits compared side by side where applicable).
- `node scripts/benchmark-live-v14.mjs` → `benchmarks/v1.4-live-raw.json` (live R135 headless Chrome, real R135 page, **not logged in**, seeded synthetic player, v1.3.0 baseline from `git show d3ad7eb:dist/bco.user.js` or `BCO_V13_ARTIFACT` vs current `dist/bco.user.js`; menu comparison, preview warm probe, memory/DOM/long-task/rAF proxies; `BCO_V14_PROBE=1` adds the 8-sample warm-open probe; `BCO_V14_WARM_WAIT_MS` defaults to 90000). Needs network access to R135 and a local Chrome/Edge. Not logged-in gameplay; record results in `benchmarks/v1.4-live-results.md`.
- `node --expose-gc scripts/benchmark-v14-report.mjs` → `benchmarks/v1.4-report.md` (v1.4 JSDOM chat/rendering/runtime/memory/network workloads, 24 integrity checks including 9 modules and 18 hooks, browser proxy and live-results excerpts). Run it **last**, after the final build, browser results and live results note in `benchmarks/v1.4-live-results.md`. It annotates a wrong artifact with a DRAFT warning; no warning may remain in the release report.
- `benchmarks/v1.3-report.md`, `benchmarks/v1.2-report.md` and `benchmarks/v1.1-report.md` are historical. `scripts/benchmark-v12.mjs` and `scripts/benchmark-v11.mjs` remain to regenerate their matching versions; do not overwrite historical reports with a newer build.
- Re-run `benchmark-v14-report.mjs` after the final build so artifact size/hash, integrity checks and numbers match `dist/bco.user.js`.
- Clearly separate: static source analysis, unit tests, JSDOM simulation, Node synthetic microbenchmarks, headless browser layout proxy, live R135 measurement with a synthetic player (not signed in), live logged-in gameplay and real addon installs. Never present a synthetic or synthetic-player result as live logged-in gameplay, live FPS or live memory.
- Report unfavourable results: JSDOM append script time is slower than unbounded append at small/medium sizes and close at 5000 messages; collapsed sections retain DOM by design; room-transition simulation is slower in JSDOM; no live frame-time/heap profile exists. Do not delete unfavourable results. Do not invent an overall speed percentage.

## 10. Compatibility contract

- Use only the game's `window.bcModSdk` v1.2.0. Missing SDK: one warning, `BCO.status === 'skipped'`, no throw. Duplicate load: one warning, no second registration, return `null`. `dispose()` unloads the mod, clears hooks and state and clears `__BCO_LOADED__`.
- Verified R135 facts and CRABS/BCX facts are in `docs/INTEGRATION-CONTRACT.md`; update that file when new source facts are established.
- CRABS keeps no chat store; it relies on rendered message elements/display-time divs and hooks `ChatRoomMessageDisplay` (10, 15), `ChatRoomAppendChat` (10000), `ChatRoomMessage` (10), `ServerSend` (10), `ChatRoomSendChat` (10), `ChatRoomLeave` (10). BCO must not retire a message before display-time consumers finish; BCO retires at `ChatRoomAppendChat -10000` (inner, before base append), while CRABS's Append hook at `10000` is outer and runs before BCO.
- BCX hooks `ChatRoomMessage` (1, 4, 5, 9, 10), `ServerSend` (0, 1, 5), `ChatRoomClearAllElements` (0, 1, 3), writes `ChatRoomLastMessage` at 0/5/10; BCO v1.2+ has no `ChatRoomSendChat` hook and never trims history, so those writes are preserved.
- Neither inspected addon hooks BCO-changed reply helpers, `fragmentText`, `GetWrapTextSize`, `ServerSendQueueProcess`, `AssetGetAllAppearanceForCharacter`, `DialogInventorySort` or `InventoryReplaceAppearance`. BCTweaks was not inspected; no real addon installation was tested.
- Real CRABS/BCX/BCTweaks installations and Violentmonkey install are not part of automated tests. State that clearly in reports.

## 11. Build and release procedure

1. Update `src/shared/constants.js` (`BCO_VERSION`) and `package.json` + `package-lock.json` together (for example `npm version 1.4.0 --no-git-tag-version`).
2. Update permanent docs: `README.md`, `QUICKSTART.md`, `AGENTS.md`, `ARCHITECTURE-MAP.md`, `docs/INTEGRATION-CONTRACT.md`, the current contract (`docs/V14-CONTRACT.md`) status and `benchmarks/methodology.md`.
3. Run `npm run check`; fix failures.
4. Regenerate benchmarks on the final code in this order: `npm run benchmark:browser`, `node --expose-gc scripts/benchmark.mjs`, `node scripts/benchmark-v14.mjs`, then `node scripts/benchmark-live-v14.mjs` (after recording its results in `benchmarks/v1.4-live-results.md`), then `node --expose-gc scripts/benchmark-v14-report.mjs` last so it embeds the current browser and live results. Historical v1.3 generators remain for v1.3 only.
5. After file changes are complete, run the single read-only audit (`freebuff-auditor`), fix worthwhile findings and re-run affected checks/benchmarks.
6. Inspect `git status` and the full `git diff`: no accidental files, temp files, secrets, debug leftovers or generated junk. Confirm `dist/bco.user.js` is included, versions agree, and docs match implementation.
7. Commit with a descriptive message; fetch and reconcile safely if remote moved. **Never force-push or reset shared history.**
8. Push `main`, then run `node scripts/verify-dist.mjs --remote` and confirm local `dist/bco.user.js` bytes/hash equal the remote raw artifact. Do not claim the URL is updated before this passes.
9. Report results honestly with every required section (changed areas, improvements with bottleneck/implementation/measurement/verification, compromises/limitations, real numbers, compatibility separated as simulated vs real, release details, future opportunities).

## 12. Adding a future optimisation module

1. Establish a verified bottleneck in current R135 source (and inspected addon source if relevant) before coding.
2. Choose an existing area or a new `src/optimisations/<area>/` folder. Check hook ownership: never duplicate an owned target.
3. Create a small module object (`id`, `init`, optional `dispose`, `getStats`, `publicApi`) using limits from `src/shared/constants.js`.
4. Export an array from the area's `index.js`; wire it into `src/entry/userscript.js` in a deliberate order.
5. Add unit tests with fake `ctx` and simulator/integration tests for game interactions. Add a simulator feature only when it matches verified R135 source.
6. Add a benchmark workload only if it measures a real cost and label it as simulation/proxy.
7. Update `AGENTS.md`, `ARCHITECTURE-MAP.md`, the integration contract, README limitations and benchmark report.
8. Run `npm run check` and the benchmark scripts; then follow the release procedure.


## 13. Known limitations (v1.4.0)

- **Central cache budget / warming (v1.4):** the 300 MiB total / category budgets are soft headroom, never allocated as dummy data, and the 300 MiB total is an **upper guardrail**: shipped caches are hard-capped far below it (text 2,048 entries per cache, appearance 16 entries, image warming 256 tracked previews / 110 MiB estimated decoded bytes; menu and warmup have no byte providers). Cache bytes are rough estimates (image estimate = `width * height * 4`), not measured browser heap or GPU memory. In the live headless run the final estimate was 7,362,206 bytes (28 warmed previews + appearance caches) with 0 evictions/pressure events; that is not a claim that BCO uses 300 MB. Browser memory APIs are optional, read-only and never used for control flow. Image warming runs only after `DialogInventoryBuild` on `Character/Appearance`, selects at most 27 items (hidden/malformed skipped), uses one idle callback per URL, defers while a screen loads (no other interaction deferral), waits at most 8 s for one slow image (`timedOut`, never re-requested), and is bounded to 64 pending / 256 tracked / 110 MiB estimated bytes; the game's own `ImageCache` owns fetch/decode/storage/purge and BCO never creates `Image` objects, calls `.decode()`, deletes/clears/unloads images or forces GPU uploads. In headless R135, idle callbacks used their 2 s timeout so 28 previews took ~60 s to warm. The separate warm-off vs warm-on Cloth-grid probe measured cold visible preview readiness of 993.8 / 810.4 / 696.1 ms for pages 1–3 vs 2.3 / 17.6 / 9.4 ms after warming (pages 2–3 were 9/9 loaded before draw; page 1 still loads on demand because warming starts on the same build). Room leave drops BCO room-scoped cache/queue state only, including URLs queued before the first idle step; game caches are untouched. Live v1.4 menu step timings were mixed/noisy (Cloth `DialogInventoryBuild` 33.6 → 35.4 ms first and 22.7 → 25.7 ms repeat in the final run, opposite sign of the earlier pre-fix run); the 8-sample probe showed only small mixed differences. No logged-in gameplay, real addon install, Violentmonkey install or long-session live heap profile was run.
- **Menu cache/preload (v1.3/v1.4):** the appearance map cache holds at most 16 entries in v1.4 (4 in v1.3; live run: 60,110 estimated bytes for 3 maps at 420 owned items) and recomputes on any key change or miss. Wrap and wrap-size caches hold at most 2,048 entries each (256 in v1.3). Preload is best-effort, text-CSV-only (11 verified files), uses idle callbacks and stops if disposed or a game function is missing; it does not prefetch images or screen DOM and does not guarantee zero wait on the first menu open. The `InventoryReplaceAppearance` fast path is limited to the shared `InventoryAllow` helper with unchanged inputs/output; repeated `CharacterLoadEffect`/`PoseRefresh` work inside `InventoryDisallow` is not cached. Addon hooks inside the skipped helper rebuild path (`InventoryWearItems`, `InventoryRemove` for the helper) or on `InventoryReplaceAppearance` at a lower priority than BCO's 0 do not run on fast-path hits; inspected CRABS/BCX do not hook them, BCTweaks was not inspected. The appearance map cache also requires the same `Asset` array reference, so a replaced table (even with equal length) is a miss. Live R135 menu numbers use a headless browser, a synthetic seeded player and no login; addons, real network latency and user hardware are not measured. No rendering/DOM hook, UI or public API was added; the only v1.4 hook is the observational `DialogInventoryBuild` warm-up hook.
- Browser Ctrl+F only searches active DOM (plus protected collapsed messages and one temporary restored node). `BCO.searchChat` covers up to 50 active + 300 archived records; older messages are gone by design.
- Collapsed sections keep real DOM nodes and do not consume the 50-message active window, so the DOM can exceed 50 messages while collapsed.
- Pure-log fast path residual risk: replacing a middle child while keeping the same child count and the same first/last anchors is not detected by the anchor check; separators, wrappers, restored nodes and count/anchor changes do trigger a full scan.
- Archived lookups return lightweight elements without original markup/listeners; restored reply targets are temporary plain-text nodes.
- `ChatRoomLastMessage` is intentionally unbounded again (game-owned; R135 auto-punish items rely on its length growing). It grows by one string per sent input for the session.
- Random voids are not fixed; networking is diagnostics only with a 32-entry pending bound, lazy 30 s TTL expiry for entries with an emitted `MsgId` (queued entries without `MsgId` never expire by TTL) and no resend. Whispers to other members are not echo-tracked because R135 displays them locally.
- `GetWrapTextSize` caching applies only to `MaxLine` call sites (for example ClubCard/padlock/item hints and dialogs), not per-message chat rendering. Its output font is verified equal to the base in tests and the synthetic workload; no live visual regression session was run.
- Memo-cache cleanup is verified by source and simulated counters, not live heap profiling.
- Long-session evidence is an accelerated JSDOM simulation (12 room cycles), not a real-time 15 min / 30 min / 1 h / 3 h / 6 h session.
- No live logged-in gameplay, real CRABS/BCX/BCTweaks install or automatic Violentmonkey install test. The live R135 measurements (not logged in) confirmed 9/9 modules, 18 hooks, 11/11 prefetched targets, cache/sort output equality, preview warming counts/estimated bytes and the measured menu opens only. JSDOM append script time is still above unbounded append at 50–1000 messages and close at 5000; browser results are a layout proxy. The v1.2 live startup smoke test (not logged in) remains in `benchmarks/live-smoke.md` for history.

## 14. Agent swarm workflow

- Specialists run concurrently (Chat, Rendering, Runtime, Memory, Networking, Menu/Preload and Verification; six in the v1.2 cycle). They communicate integration needs to the lead; each edits only its owned files.
- The lead sets shared interfaces (`docs/INTEGRATION-CONTRACT.md`, `src/core`, `src/shared`) first, reviews all agent output, integrates cross-module wiring, fixes defects found in review/smoke tests and owns the release.
- Verification challenges results independently (baseline, regressions, compatibility gaps) and does not edit production source.
- After file changes finish, run one audit; fix worthwhile findings and verify them. Keep the release factual: if it was not measured or observed, say so.
