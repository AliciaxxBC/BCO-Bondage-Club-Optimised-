# BCO Integration Contract (v1.6.0)

This file is the working contract for BCO modules and the lead integrator. It describes the module API, core services, verified Bondage Club/addon facts and hard rules. Update it when the contract or verified facts change. `docs/V16-CONTRACT.md` is the current v1.6 design record; `docs/V15-CONTRACT.md`, `docs/V14-CONTRACT.md`, `docs/V13-CONTRACT.md`, `docs/V12-CONTRACT.md` and `docs/V11-CONTRACT.md` are historical design records.

## Project facts

- Project root: `C:\Users\mantr\Projects\BCO` (ESM JavaScript, no TypeScript).
- Version: `1.6.0` (`package.json`, `package-lock.json`, `src/shared/constants.js` `BCO_VERSION`).
- Runtime target: Bondage Club R135 (live) and R136Alpha1 (master source), in the browser.
- Bondage Club ships the official Mod SDK v1.2.0 as `window.bcModSdk` (`Scripts/lib/bcmodsdk.min.js`). BCO uses that SDK and does **not** bundle another SDK copy.
- Production artifact: `dist/bco.user.js` (built by `scripts/build.mjs`, owned by the lead).
- Test runner: Vitest (`npx vitest run tests/<folder>`), jsdom environment.
- Dependencies: none at runtime. Dev dependencies: esbuild, vitest, jsdom only.
- Do not edit files you do not own (`package.json`, `vitest.config.mjs`, `src/shared/constants.js`, `tests/vendor/*`, `scripts/build.mjs`, docs) or files owned by another specialist. Do not run `git commit` or `git push`.
- Do not use `eval` or set `innerHTML` from BCO code. Do not mutate game-owned data structures. In particular `ChatRoomLastMessage` is game-owned and is **never** trimmed, clamped or reordered in v1.2. Network payloads, queues and timestamp arrays are read-only.

## Module shape

Every optimisation module is a plain object:

```js
export const exampleModule = {
  id: 'unique-kebab-id',     // unique across BCO
  init(ctx) { /* register hooks, attach cleanup; must not throw */ },
  dispose() { /* optional: release non-hook resources */ },
  getStats() { return { /* cheap bounded snapshot */ }; },
  publicApi: { exampleQuery(input) { /* read-only, sync, bounded */ } }, // optional
};
```

`init(ctx)` must not throw. If a required game function is missing, register what is available and keep going. Each folder exports an array of modules from `index.js`:

- `src/optimisations/chat/index.js` -> `chatModules` (`chat-retention`)
- `src/optimisations/memory/index.js` -> `memoryModules` (`memory`)
- `src/optimisations/rendering/index.js` -> `renderingModules` (`rendering`, `rendering-text`)
- `src/optimisations/runtime/index.js` -> `runtimeModules` (`runtime`)
- `src/optimisations/networking/index.js` -> `networkingModules` (`networking`)
- `src/optimisations/menus/index.js` -> `menuCacheModules` (`menu-cache`)
- `src/optimisations/preload/index.js` -> `menuPreloadModules` (`menu-preload`)
- `src/optimisations/warmup/index.js` -> `warmupModules` (`warmup`) — **optional, disabled since v1.5.1; not imported by `src/entry/userscript.js`**
- `src/optimisations/images/` is not a module folder; it exports the `image-warm` controller used by the optional `warmup` module (`createImageWarmController`, `IMAGE_WARM_CACHE_ID`).

The lead's entry file imports the eight production arrays in order (`chat-retention`, `memory`, `rendering`, `rendering-text`, `runtime`, `networking`, `menu-cache`, `menu-preload`) and calls `startBco({ modules: [...] })`. Production has 8 modules / 17 hooks; `warmup` and `DialogInventoryBuild` are not registered.

## Module context (`ctx`)

The core registry creates one context per module:

```js
ctx = {
  win,                        // game page window
  api,                        // ModSDK mod API (frozen)
  caches,                     // central cache-budget manager (or null in fake standalone contexts)
  compat,                     // addon compatibility gate (or null in fake standalone contexts)
  hook(target, priority, callback), // returns boolean; tracks hooks for dispose
  onDispose(fn),              // optional cleanup callback for this module
  diagnostics: {
    info(message),            // console.info('[BCO] ' + message)
    warn(message),            // console.warn('[BCO] ' + message) + event
    error(message, error),    // console.error('[BCO] ' + message, error) + event
    counter(name, delta = 1), // bounded named counter
    note(name, value),        // bounded named state value
    event(message),           // bounded ring buffer, no console output
  },
  now(),                      // injected clock from startBco's `now` option (default Date.now())
}
```

`ctx.hook` wraps the module callback with error isolation:

- The target must already exist as a function on `win` (dotted paths allowed). If missing/not a function, the hook is skipped, `hooks.skipped` is counted, one concise info line is written and `false` is returned. Never call `api.hookFunction` for a missing target.
- Callback signature is `(args, next) => result` with original `this` preserved. Hooks are registered through `api.hookFunction` only; never use `patchFunction`.
- If the callback throws, the error is reported once, that hook is disabled for the session, and the base game call still runs (or its result is returned if `next` was already called). Base-game errors are rethrown unchanged.
- `ctx.hook` returns `true` when registered, `false` when skipped.

Unit tests for modules must not import core files. Use a minimal fake ctx:

```js
const hooks = {};
const ctx = {
  win,
  hook(target, priority, callback) { hooks[target] = { priority, callback }; return true; },
  onDispose() {},
  diagnostics: { info() {}, warn() {}, error() {}, counter() {}, note() {}, event() {} },
  now: () => 0,
};
```

## Core API (owner: lead)

- `src/core/sdk.js`
  - `getGameSdk(win)` -> SDK object or `null` (requires `registerMod` function and `apiVersion === 1`).
  - `registerBcoMod(sdk, info)` -> `{ ok: true, api }` or `{ ok: false, reason }`. Duplicate mod name -> `reason: 'duplicate'` (check `sdk.getModsInfo()` first). Never pass `allowReplace`. Never alert.
- `src/core/diagnostics.js`
  - `createDiagnostics({ logger, now, maxEvents, maxKeys })` -> diagnostics API above plus `snapshot()` -> `{ counters: {...}, state: {...}, events: [...] }` (copies, bounded by `BCO_LIMITS.DIAGNOSTIC_EVENTS = 50`, `DIAGNOSTIC_KEYS = 64`).
- `src/core/hooks.js`
  - `isFunctionPath(win, target)` -> boolean.
  - `HOOK_POLICIES` (lead-owned central ownership map): target -> `{ module, purpose, dependencies }` for the 17 production targets plus an optional `DialogInventoryBuild` entry owned by `warmup` (v1.4 added that entry; v1.5.1 does not import `warmup`, so production registers 17 hooks and gates the seven skip/defer fast paths with `ctx.compat`).
  - `createHookManager({ win, api, diagnostics })` -> `{ hook(target, priority, callback, moduleId), removeModule(moduleId), removeAll(), describe(), size() }`. One active hook per target: duplicate targets and hooks from a module other than the policy owner are rejected (`hooks.conflicts`, one event). Each record tracks owner `BCO`, module, target, priority, purpose, dependencies, lifecycle (`active`/`disabled`/`removed`), failure message and cleanup remover; `describe()` returns a metadata-only snapshot exposed at `BCO.getDiagnostics().hooks`.
- `src/core/registry.js`
  - `createRegistry({ win, api, diagnostics, hookManager, now, caches = null, compat = null })` -> `{ register(module), initAll(), disposeAll(), list(), getPublicApi() }`; the context exposes `caches` and `compat` to every module.
  - `list()` returns `[{ id, status, stats }]`; `stats` is `module.getStats()` or `null`.
  - `getPublicApi()` merges `publicApi` functions from **active** modules only, in registration order; first name wins, duplicates skipped with an event. Bootstrap filters invalid/reserved names. One failing module must never stop the others.
- `src/core/lifecycle.js`
  - `isGameReady(win)` -> `typeof win.ChatRoomAppendChat === 'function' && typeof win.ChatRoomMessageDisplay === 'function'`.
  - `waitForGame(win, { timeoutMs = 15000, intervalMs = 250 } = {})` -> `Promise<boolean>`. Immediate check, then `DOMContentLoaded`/`load` listeners plus a bounded retry timer. Always cleans up listeners/timers. Never polls forever and never rejects.
- `src/core/bootstrap.js`
  - `startBco(options = {})` -> `Promise<controller>`; never rejects. Options: `{ win = window, modules = [], logger = console, now = Date.now, readyTimeoutMs = 15000, readyIntervalMs = 250 }`.
  - Flow: duplicate guard (`win.__BCO_LOADED__`) -> resolve SDK -> wait for game -> create diagnostics/cache manager/compat gate/hook manager/registry -> register mod `{ name: 'BCO', fullName: 'Bondage Club Optimised', version: BCO_VERSION, repository: BCO_REPOSITORY }` -> register/init modules -> collect public API -> expose `win.BCO` -> one info line. The cache manager is created with `createCacheManager({ win, now })` from `src/shared/cache-manager.js`; the compat gate is created with `createAddonCompatGate({ win, now })` from `src/shared/addon-compat.js` and passed as `ctx.compat`.
  - `win.BCO = Object.freeze({ version, status, dispose, getDiagnostics, ...activeModulePublicApi })`. Reserved names (`version`, `status`, `dispose`, `getDiagnostics`) and invalid identifiers are filtered.
  - `status` is `'active' | 'skipped' | 'failed' | 'disposed'`. `getDiagnostics()` returns `{ version, status, modules: [{ id, status, stats }], hooks: [...], caches: { budgetBytes, totalBytes, pressureEvents, evictions, roomClears, categories, browserMemory } | null, compat: { available, checkedAt, externalTargets } | null, diagnostics: { counters, state, events } }`. `caches` is the cache-manager snapshot in active controllers and `null` in standalone skipped/failed controllers; `compat` is the detached gate snapshot (`null` in standalone controllers).
  - Missing SDK: warn once, expose `win.BCO` with `status: 'skipped'`, return without throwing. Duplicate load: warn once, no second mod registration, return `null`.
  - `controller.dispose()`: dispose modules, call `cacheManager.dispose()`, dispose the compat gate, call `api.unload()`, clear `win.__BCO_LOADED__`.
- `src/shared/cache-manager.js` (v1.4, shared service used through `ctx.caches`)
  - `CACHE_CATEGORIES` = `{ MENU: 'menu', APPEARANCE: 'appearance', TEXT: 'text', IMAGES: 'images', WARMUP: 'warmup' }`; `CACHE_PRIORITIES` = `{ SPECULATIVE: 1, NORMAL: 2, HOT: 3 }`.
  - `createCacheManager({ budgetBytes = 300 MiB, categoryBudgets, evictTargetRatio = 0.9, win, now })` -> `{ register(definition), enforce(), clearCategory(category), clearRoomScoped(), clearAll(), snapshot(), getBytes(), getBudgetBytes(), size(), dispose() }`. Provider definition: `{ id, category, priority, scope: 'room' | 'session', getStats(), trimTo?(), clear?() }`. `register` returns a handle `{ id, report(bytes, entries?), unregister() }`; the manager itself has no `get` or `unregister` method, and `clearCategory` is currently used only by tests. Accounting is approximate and synchronous; all provider/browser-memory callbacks are guarded; no timers/hooks/DOM/observers. Eviction only runs when estimated total bytes exceed the budget, dropping lowest priority, then least recent, then largest down to `evictTargetRatio` of budget. `snapshot()` includes optional read-only `performance.memory` reading (`browserMemory`) and is what `getDiagnostics().caches` returns.
  - `readBrowserMemory(win)` returns `{ source: 'performance.memory', usedJSHeapSize, totalJSHeapSize, jsHeapSizeLimit }` or `null`; never used for control flow.
- `src/shared/addon-compat.js` (v1.5, shared service used through `ctx.compat`)
  - `createAddonCompatGate({ win, now, refreshMs = ADDON_COMPAT_REFRESH_MS, selfName = 'BCO' })` -> `{ isTargetExclusive(target), hasExternalHooks(target), refresh(), snapshot(), dispose() }`. Reads `win.bcModSdk.getPatchingInfo()` lazily at most once per refresh interval; no timers/listeners. `isTargetExclusive` is true only when metadata is readable and shows no non-BCO name in `hookedByMods`/`patchedByMods`; missing, malformed or throwing metadata returns false (delegate). `hasExternalHooks` is conservative true when unknown. `snapshot()` returns a detached `{ available, checkedAt, externalTargets }`; `dispose()` clears metadata and stays conservative.
  - Shared helper `targetIsExclusive(compat, target)` lives in this file: missing compat (`null`/`undefined`, standalone unit tests) allows the old fast path, malformed or throwing services return false (delegate), otherwise the result must be `true`. Fast-path controllers (`rendering-text` `fragmentText`/`GetWrapTextSize`, `runtime` `ServerSendQueueProcess`, `menu-cache` `AssetGetAllAppearanceForCharacter`/`DialogInventorySort`/`InventoryReplaceAppearance`) import that one helper before skipping `next(args)`; `src/optimisations/menus/compat-gate.js` re-exports it. Production always wires `ctx.compat`.
- `src/shared/warmup-scheduler.js` (v1.5, central bounded idle scheduler)
  - `createWarmupScheduler({ win, now, taskBudgetMs, idleTimeoutMs, busyRetryMs, quietMs, minRemainingMs, isBusy, onUnavailable })` -> `{ schedule(callback), cancel(), noteInteraction(), isQuiet(), isUnavailable(), getStats(), dispose() }`.
  - One pending idle callback or wait timer; passive capture listeners for `pointerdown`/`keydown`/`wheel`/`touchstart` (removed on dispose) track interaction. Work runs only on genuine idle: `didTimeout !== true` and `timeRemaining >= WARMUP_IDLE_MIN_REMAINING_MS`, with budget `min(WARMUP_TASK_BUDGET_MS, timeRemaining)`. Timeout-only callbacks (`didTimeout`, `deferredNoIdle`) and too-short non-timeout deadlines clear the callback with no work and no retry timer; input events do not re-arm; only a fresh `schedule()` call arms again. Busy (`ScreenIsLoading`/hidden) and the interaction quiet window use one bounded wait timer. Missing/throwing `requestIdleCallback` reports unavailability and runs no `setTimeout` work slices. Slice durations are measured; callback returning `true` requests the next idle slice. No permanent timers, polling or rAF loops. Not registered in production since v1.5.1.

## Shared limits (`src/shared/constants.js`)

`CHAT_ACTIVE_MESSAGES: 50`, `CHAT_PRUNE_BATCH_MESSAGES: 25`, `CHAT_ARCHIVE_ENTRIES: 300`, `CHAT_SEARCH_RESULTS: 50`, `CHAT_RESTORE_VISIBLE_MS: 6000`, `RENDER_TEXT_CACHE_ENTRIES: 2048`, `RENDER_WRAP_SIZE_CACHE_ENTRIES: 2048`, `NET_PENDING_CHAT_MAX: 32`, `NET_PENDING_CHAT_TTL_MS: 30000`, `MENU_APPEARANCE_CACHE_ENTRIES: 16`, `MENU_PRELOAD_START_DELAY_MS: 1000`, `MENU_PRELOAD_IDLE_TIMEOUT_MS: 2000`, `MENU_PRELOAD_BUSY_RETRY_MS: 750`, `CACHE_BUDGET_BYTES: 314572800` (300 MiB), `CACHE_MENU_BUDGET_BYTES: 62914560`, `CACHE_APPEARANCE_BUDGET_BYTES: 62914560`, `CACHE_TEXT_BUDGET_BYTES: 36700160`, `CACHE_IMAGE_BUDGET_BYTES: 115343360`, `CACHE_WARMUP_BUDGET_BYTES: 36700160`, `CACHE_EVICT_TARGET_RATIO: 0.9`, `IMAGE_WARM_MAX_ENTRIES: 256`, `IMAGE_WARM_MAX_PENDING: 64`, `IMAGE_WARM_MAX_PER_BUILD: 27`, `IMAGE_WARM_MAX_ESTIMATED_BYTES: 115343360` (110 MiB), `IMAGE_WARM_MAX_URL_LENGTH: 1024`, `IMAGE_WARM_MAX_PREVIEW_URL_LENGTH: 512`, `IMAGE_WARM_IDLE_TIMEOUT_MS: 2000`, `WARMUP_TASK_BUDGET_MS: 4`, `WARMUP_IDLE_MIN_REMAINING_MS: 1`, `WARMUP_SELECT_BATCH_ITEMS: 8`, `WARMUP_INTERACTION_QUIET_MS: 750`, `ADDON_COMPAT_REFRESH_MS: 2000`, `IMAGE_WARM_BUSY_RETRY_MS: 750`, `IMAGE_WARM_LOAD_RETRY_MS: 100`, `IMAGE_WARM_AWAIT_TIMEOUT_MS: 8000`, `DIAGNOSTIC_EVENTS: 50`, `DIAGNOSTIC_KEYS: 64`. `SENT_MESSAGE_HISTORY` was removed with the v1.1 history trim. The cache budget is soft headroom, never dummy allocation; cache bytes are estimates, not browser heap measurements. The 300 MiB total is an upper guardrail: shipped providers are hard-capped far below it (text 2,048 entries per cache, appearance map 16 entries, helper snapshot bounded to the shared helper), so eviction pressure is not expected in normal use. In shipped v1.5.1 only `rendering-text.wrap`, `rendering-text.wrapSize`, `menu-cache.appearance` and `menu-cache.replaceAppearance` are registered; the `menu`, `images` and `warmup` categories have no byte providers. If the optional disabled `warmup` module is ever registered, its image-warm provider is capped at 256 tracked previews and 110 MiB estimated decoded bytes, reports `entries = tracked.size + queue.length + selectionPending`, and re-reports on enqueue/queue drops so `clearRoomScoped()` also clears queued URLs. `src/shared/warmup-scheduler.js` is not registered in production since v1.5.1.

## Bondage Club R135 facts (source verified)

- Game version in live R135: `GameVersion = "R135"`. Master source is `R136Alpha1`.
- SDK embedded in game: v1.2.0, `apiVersion === 1`. Live smoke test: `window.bcModSdk.version === "1.2.0"`, `apiVersion === 1`.
- Chat flow: `ChatRoomMessage(data)` -> pre handlers -> extractors -> post handlers -> built-in handler at priority 500 calls `ChatRoomMessageDisplay(data, msg, sender, metadata)` -> builds message div -> `ChatRoomAppendChat(div)`.
- `ChatRoomAppendChat(div)` appends `div` to `#TextAreaChatLog` and never removes old entries. It prepends a `.chat-room-metadata` element if missing, reads `ElementIsScrolledToEnd("TextAreaChatLog")`, appends, and calls `ElementScrollToEnd` if the player sent the message or the log was at the end. Because reading scroll state during append can force layout, BCO retention must run after the base append returns (never detach nodes before it).
- Room separators are direct children of `#TextAreaChatLog`: `.ChatMessage.chat-room-sep`. They are not dialogue messages. `ChatRoomSep.ActiveElem` points to the active separator (`window.ChatRoomSep`).
- Collapsed separators: `ChatRoomSep.Collapse(roomSep)` sets `hidden` on every following sibling up to the next separator. While the active separator is collapsed, `ChatRoomAppendChat` hides new non-player messages (`hidden` attribute) and increments `button.dataset.messages` on `.chat-room-sep-header`; a player message uncollapses it. Hidden messages remain `.ChatMessage` children of `#TextAreaChatLog`. `ChatRoomSep.IsCollapsed(sep)` checks `.chat-room-sep-collapse[aria-expanded="false"]`.
- Message IDs: `msgid` attribute on a `.chat-room-message-content` element inside the message div.
- Reply lookup is DOM-based: `ChatRoomMessageGetById(id)` runs `chatLog.querySelector('[msgid="..."]')?.parentElement ?? null`. `ChatRoomMessageGetReplyName`, `ChatRoomMessageGetReplyContent`, `ChatRoomMessageGetType`, `ChatRoomMessageSetReply`, and `ChatRoomMessageDisplay` all use `GetById`.
- The `#chat-room-reply-indicator-text` click handler queries `#TextAreaChatLog [msgid="..."]` directly instead of `ChatRoomMessageGetById`; if the target is not rendered it returns without scrolling. `ChatRoomMessageSetReply` uses `ChatRoomMessageGetById`, so an archived target can still be set as a reply.
- `ChatRoomScrollToReplyID(msg)` calls `msg.scrollIntoView(...)` and then subtracts the separator height from the chat log scroll position.
- `ChatRoomClearAllElements()` removes `#chat-room-wrapper` only when `Player.ChatSettings.PreserveChat` is false; otherwise it hides it.
- `ChatRoomLeave(clearCharacters = false)` resets room state, calls `ChatRoomClearAllElements()`, and only calls `CharacterDeleteAllOnline()` when `clearCharacters` is true. Normal room exits use `ChatRoomLeave()` with no argument, so `Online-*` characters stay in the global `Character` array until a hard exit or page reload.
- `CharacterDeleteAllOnline()` is a base game function (R135 and master) that deletes every `Character` whose `AccountName` starts with `"Online-"`.
- `ChatRoomLastMessage` (`var`, on `window`) stores every sent chat input for PageUp/PageDown recall and is never trimmed by the game. R135 also uses its growing length as a "player spoke" counter: `PropertyAutoPunishDetectSpeech` (`Scripts/Property.js`) compares `ChatRoomLastMessage.length` with the saved `LastMessageLen`, and seven auto-punish item scripts compare them too. Trimming the array breaks those items after 200 sends. BCO v1.2 never mutates it. `ChatRoomLastMessageIndex` points at the current position.
- Chat input: `ChatRoomChatInputChangeHandler` runs on every `input` event. It updates the length label, sets `this.style.height = "100%"`, reads `this.scrollHeight` (forced layout), writes the height, reads `this.clientHeight`, and calls `ChatRoomInputResize(this)` when the height changed.
- Whispers: `ChatRoomSendWhisper(targetNumber, msg)` calls `ServerSend("ChatRoomChat", data)` with `data.Type = "Whisper"` and `data.Target = targetNumber`. For a self-whisper (`targetChar.IsPlayer()`) it returns without local display; the server echo later supplies the message. For a whisper to another member it sets `data.Sender = Player.MemberNumber` and calls `ChatRoomMessage(data)` locally (the server does not echo it back to the sender). BCO echo tracking therefore covers Chat, Emote and self-Whisper only.
- Room separators: `ChatRoomSep.Create(appendChat=true)` builds a separator with `data-sender = Player.MemberNumber` and calls `ChatRoomAppendChat(elem)` **before** assigning `ChatRoomSep.ActiveElem = elem`. Because R135 treats the separator as a player message, creating a new separator while the previous active separator is collapsed uncollapses the previous section first. Retention accounting counts only unprotected messages toward the active window (50–74 messages; batch-pruned to 50 after the base append); collapsed-section messages are extra DOM nodes until uncollapse.
- Drawing / `MainCanvas`: R135 `Scripts/Drawing.js` creates the 2D drawing context in a top-level binding named `MainCanvas` (global lexical binding). On the live R135 page there is **also** a different `window.MainCanvas` object (the canvas element) with no `.font`; `MainCanvas !== window.MainCanvas`. BCO's text cache therefore checks both and accepts only an object with a non-empty string `.font` (live smoke test found this; unit test covers window-without-font + lexical fallback).
- `DrawTextFit` already uses `DrawingGetTextSize`, memoised with `CommonMemoize` (`Scripts/Drawing.js:1058-1115`). Do not wrap/duplicate it.
- `fragmentText(text, maxWidth)` (`Scripts/Drawing.js:899-931`) is a top-level function declaration (hookable) called by `GetWrapTextSize` and `DrawTextWrap`; each call repeatedly calls `MainCanvas.measureText`. Callers only read the returned array of lines.
- `GetWrapTextSize(Text, Width, MaxLine)` (`Scripts/Drawing.js`) is called only from `DrawTextWrap` when `MaxLine` is provided. It shrinks `MainCanvas.font` by 2 px until the wrapped line count fits and has no other observable result; `DrawTextWrap` restores the saved font afterwards. BCO caches its resulting font string and sets the canvas font on a hit.
- `CommonMemoize` (`Scripts/Common.js`) keeps a plain object that never evicts and provides `.clearCache()`. R135 top-level `const` caches: `DrawingGetTextSize`, `RectFitIntoRect` (`Scripts/Drawing.js`), `ExtendedItemRequirementCheckMessageMemo` (`Scripts/ExtendedItem.js`). They are global lexical bindings, not window properties.
- Networking: `ServerSend(Message, ...args)` pushes `{ Message, args }` onto `ServerSendRateLimitQueue` (top-level `const`, not a window property) and calls `ServerSendQueueProcess()`. The queue is pumped every game frame from `GameRun`/`GameRunBackground`; each base call filters `ServerSendRateLimitTimes` into a new array even when the queue is empty. Limits: `ServerSendRateLimit = 14` messages per `ServerSendRateLimitInterval = 1200` ms. `ChatRoomChat` messages get a `MsgId` dictionary entry only when actually emitted. Incoming echoes carry the same `MsgId`, extracted into `metadata.MsgId`; chat has no client acknowledgement. `ServerConnect`, `ServerDisconnect(data, close)`, `ServerReconnecting` are top-level functions.
- Memory: `DrawImageCache` and `GLDrawImageCache` are BC `ImageCache` instances. BC purges them from `TimerProcess` every hour (`ImageCachePurgeDelay`) and removes images unused for 30 minutes. CRABS also prunes legacy caches on room transitions. BCO must not clear these caches or duplicate that pruning.
- Menus (v1.3 source-verified, live R135): `AssetGetAllAppearanceForCharacter(char)` (`Scripts/Asset.js:1727`) returns a `Map<GroupName, Asset[]>` built from the static `Asset` table filtered by `a.Group.Family === char.AssetFamily`, `a.Group.IsAppearance()`, `CharacterAppearanceGenderAllowed(a)` and `InventoryAvailable(char, a.Name, a.Group.Name)`. Inputs read: `char.AssetFamily`, `char.Inventory` (Group/Name membership), `Asset`, `CurrentModule`/`CurrentScreen` (`AvailableLocations` prefix), `ChatSearchGetSpace()` and `ServerPlayerIsInChatRoom()`. Callers (`Screens/Character/Appearance/Appearance.js`) only read the map. On live R135 `Asset` is an array (live check: `Array.isArray(Asset) === true`, length 2780).
- Menus: `DialogInventorySort()` sorts `DialogInventory` in place by `SortOrder.localeCompare(other, undefined, { numeric: true, sensitivity: 'base' })` and returns `undefined`. One reused `Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })` produced the same order on sampled strings (ASCII, case, digits, accents) in live Chrome and Node; live Chrome measured 134 strings in 6.11 ms (`localeCompare`) vs 0.23 ms (collator).
- Menus: `InventoryReplaceAppearance(C, items, options)` clears `C._Appearance` and calls `InventoryWearItems(C, [...mandatoryItems, ...items], options)`; `mandatoryItems` come from existing `C.Appearance` or a deterministic `group.Asset.find(...)` fallback. In `InventoryDisallow` it is called with the shared `CharacterLoadSimple("InventoryAllow")` helper, filtered real-character appearance items and no options, repeatedly for assets with prerequisites. Live `DialogInventoryBuild` for Cloth (134 assets) recorded 2,644 helper fast-path hits and 58 base calls in the final v1.3 live run.
- Menus: `TextPrefetch(module, screen)` and `TextPrefetchFile(file)` exist on the live R135 page and are idempotent; they share `TextAllScreenCache` and `CommonCSVCache`. The 11 verified paths in `MENU_PREFETCH_TARGETS` return HTTP 200: 9 `Screens/Character/<Screen>/Text_<Screen>.csv` files plus `Assets/LayerNames.csv` (174,721 bytes) and `Assets/ColorGroups.csv` (11,801 bytes). `Text_ItemColor.csv` and `Text_ActivityDictionary.csv` do not exist and must not be prefetched. `InformationSheetLoad` awaits `TextPrefetch("Character", "FriendList"|"Preference"|"Title").loadedPromise`, which prefetching resolves early.
- Menus: `GameReadyState.load` is a top-level `const` (not on `window`) that resolves after `GameStart()` finishes loading Login; `ScreenIsLoading` is `true` during `CommonSetScreenWrapped` and `false` after. Live R135 warm open measurements: Appearance ~25 ms construction (dominated by `AssetGetAllAppearanceForCharacter`), InformationSheet ~10–15 ms, Title ~10–12 ms, OnlineProfile ~5 ms, Preference tabs ~5–35 ms; cold first opens wait for text CSVs (hundreds of ms).
- Menus: none of the inspected addon sources (BCX, CRABS notes) hooks `AssetGetAllAppearanceForCharacter`, `DialogInventorySort` or `InventoryReplaceAppearance`. BCTweaks was not inspected.
- v1.4 image warming source facts (R135 `Scripts/ImageCache.js`, `Scripts/Drawing.js`): `DrawGetImage(url)` calls `DrawImageCache.get(url)` and returns decoded pixels only when loaded. `ImageCache.get(url)` returns the existing `CachedImage` entry (never starts a duplicate load for the same URL) and starts one asynchronous fetch/decode; entries expose `isLoaded()`, `isLoading()`, `isFailing()`, `isDoneLoading()`, `state` and `data` (`ImageBitmap` with `width`/`height`). Failed loads end in the `FAILED` state (with a console error from the game); the game's `TimerProcess` purges image caches hourly and unloads images unused for 30 minutes. `ImageCache` has `get/has/delete/clear/forEach` and `cache` is a `Map`; BCO never calls `delete`/`clear`/`unload` and never creates `Image` objects.
- v1.4 preview selection source facts: R135 `DrawAssetPreview` builds `${AssetGetPreviewPath(A)}/${A.Name}${A.DynamicPreviewImage(C) || ''}.png`, where `AssetGetPreviewPath(A)` returns `Assets/${A.Group.Family}/${A.DynamicGroupName}/Preview`; hidden items (`CharacterAppearanceItemIsHidden(A.Name, A.DynamicGroupName || A.Group.Name)`) draw `Icons/HiddenItem.png` instead and are skipped by BCO. `DialogInventoryBuild(C, focusGroup, ...)` fills `DialogInventory` (array of `{ Asset, SortOrder, Worn }`) via `DialogInventorySort` and has no return value. The Appearance dialog draws 9 items per page. BCO's `warmup` hook observes this function at priority 0, calls `next` once, returns the base result unchanged, and only after a normal return on `Character/Appearance` selects up to 27 preview URLs for idle warming. None of the inspected addons hooks `DialogInventoryBuild`; BCTweaks was not inspected.
- v1.4 live R135 check (headless Chrome, not logged in): `DrawImageCache` is live and usable; 28 unique Cloth preview URLs were warmed via `DrawGetImage` with 0 failures, 0 timeouts, estimated decoded bytes 7,300,992, and no game-cache deletion; the game page had 0 console errors/warnings. Under headless load each `requestIdleCallback({ timeout: 2000 })` used its 2 s timeout, so 28 previews took ~59 s of idle waiting; a second run after adding `IMAGE_WARM_AWAIT_TIMEOUT_MS` completed the whole queue without stalling once.

## CRABS compatibility facts (source: sin-1337/CRABS 3.1.0.11)

- Hooks `ChatRoomMessageDisplay` at priority 10: calls `next(args)` and then post-processes the returned new message div (mention highlights, inline colours, browser notifications, scroll-to-end via `setTimeout(0)` when it was at the bottom).
- Hooks `ChatRoomMessageDisplay` at priority 15 (music module): reads `#TextAreaChatLog.lastElementChild` after `next(args)`.
- Hooks `ChatRoomMessage` at priority 10 to mark roster dirty on `Action`/`Server` messages.
- Hooks `ChatRoomAppendChat` at priority 10000 (pre): optional beep filter, then `next(args)`.
- Adds `document` `mouseover`/`mouseout` listeners that use `target.closest(".ChatMessage")` and `.ChatMessageName` for font normalisation and roster hover highlighting.
- Hooks `ChatRoomSendChat`, `ChatRoomSendLocal`, `ServerSend` (priority 10, marks roster dirty for `AccountUpdate`/`ChatRoomChat`), `ChatRoomLeave` (music, priority 10), `ChatRoomRun`, `ChatRoomSync`, `ChatRoomUpdateDisplay`, `CommonSetScreen`.
- CRABS keeps no chat message store. Its roster history is a bounded list of departed room occupants in `sessionStorage`, not chat messages. Its chat features rely on rendered message elements and the new message div at display time. It appends non-`.ChatMessage` wrappers and reads `lastElementChild` for music.
- CRABS wraps every hook in its own crash guard (`safeHook`).

## BCX compatibility facts (source: Jomshir98/bondage-club-extended)

- Uses the same ModSDK (`registerMod` name `"BCX"`) and hooks `ChatRoomMessage` (priorities 1, 4, 5, 9, 10), `ChatRoomCreateElement` (0), `ChatRoomSendChat` (0), `ChatRoomSync` (0, 4), `ServerSend` (0, 1, 5) and others. BCX does not hook `ChatRoomAppendChat` or `ChatRoomMessageDisplay`.
- BCX writes `ChatRoomLastMessage` at priorities 5/10/0: `src/modules/commands.ts` (priority 10) pushes command history and returns without calling `next`; `src/modules/speech.ts` (priority 5) can splice the last entry; chatroom priority 0. BCO v1.2 has no `ChatRoomSendChat` hook and never trims or otherwise touches `ChatRoomLastMessage`, so every BCX write is preserved in full.
- BCX hooks `ChatRoomClearAllElements` at priorities 0/1/3.
- Neither CRABS nor BCX uses BCO-changed reply helpers (`ChatRoomMessageGetById` result shape expectations beyond reply data were not observed in inspected code), `fragmentText`, `GetWrapTextSize`, `ServerSendQueueProcess` or the three v1.3 menu hook targets (`AssetGetAllAppearanceForCharacter`, `DialogInventorySort`, `InventoryReplaceAppearance`).

## v1.6 integration and verification notes (current)

- **Chat layout root cause fixed:** R135 `ChatRoomAppendChat` reads scroll/layout state and appends before BCO can prune. v1.5.1 pruned before the base append, forcing a second layout and leaving `ChatRoomMessageDisplay`/`ChatRoomMessage` several times slower than plain R135. v1.6 defers pruning until after `next(args)` and retires one batch of `CHAT_PRUNE_BATCH_MESSAGES` (25) when unprotected excess reaches 25. The active log holds 50–74 messages and is exactly 50 at batch boundaries; collapsed sections stay untouched; an uncollapse caused by the append keeps that append's transient excess. No message is lost, reordered or duplicated.
- **Reply listener scope:** `chat-retention` attaches its passive capture listener to `#chat-room-reply-indicator` once the chat UI exists (temporary document capture only before that), so BCO does not run on unrelated document clicks.
- **Gated input deferral:** `ChatRoomChatInputChangeHandler` is the seventh skip/defer hook; when any external hook/patch exists the coalescer calls `next(args)` synchronously for every event. The other six gated fast paths still delegate when non-exclusive.
- **Menu/action and monitor trims:** `InventoryReplaceAppearance` helper snapshot validates shared input/output items in one pass without re-scanning; appearance map/sort fast paths unchanged; `ServerSendQueueProcess` checks the compat gate only when an empty queue could be skipped; echo monitor scans `MsgId` from the end and skips pending checks when empty; send monitor uses direct kind constants.
- **Preload yields to busy gameplay:** `menu-preload` processes one file per genuine idle callback and stops permanently without retry when only timeout callbacks are offered.
- **No new module, hook, cache, timer or protocol change:** production remains 8 modules / 17 SDK hooks, no production `warmup` module and no `DialogInventoryBuild` hook. Current test counts, artifact hash and benchmark results live in `AI/CURRENT-STATE.md`, `benchmarks/v1.6-live-results.md` and `benchmarks/v1.6-live-raw.json`.

## v1.5.1 integration and verification notes (historical)

- **Production warm-up removed:** `src/entry/userscript.js` does not import `warmup`; production has 8 modules / 17 hooks, no `DialogInventoryBuild` hook, no input listeners from BCO outside `chat-retention`'s reply click capture listener, no idle callbacks and no `image-warm.images` provider. R135 `ImageCache` marks characters wearing a newly loaded asset `MustDraw = true`, so background preview loads added redraw work. `src/optimisations/warmup/`, `src/optimisations/images/`, `src/shared/warmup-scheduler.js` and their unit tests remain as an optional, disabled experiment.
- Optional warm-up scheduler fix: after a timeout-only (`didTimeout`) callback or a deadline too short to work, the scheduler clears its pending handle and does not retry or re-arm on input events; it re-arms only on the next explicit `schedule()`. This source is not registered in production.
- Menu cache: `AssetGetAllAppearanceForCharacter` hits compare stored inputs directly (family, module/screen, chat space, in-chat-room flag, inventory array/reference and items, and **asset table reference + length**) without building a signature string; same-array append/pop invalidates. `InventoryReplaceAppearance` uses single-pass input/output validation; `DialogInventorySort` reuses one bound collator comparator; all three menu controllers and both rendering-text controllers check `ctx.compat` before skipping `next(args)` and delegate otherwise.
- Runtime: queue idle skip checks `ctx.compat` for `ServerSendQueueProcess`; queue model tests prove FIFO order, the 14/1200 ms window, single emission and no change from the idle skip. No early queue wake-up was added because R135 already pumps every frame and after every send.
- Networking monitor trims: `send-monitor` avoids repeat rate-limit reads during sustained backpressure; `echo-monitor` returns early when the pending echo list is empty (no sender/`Player`/`Dictionary` reads) and otherwise checks numeric sender before reading `Player`; observation semantics unchanged.
- Tests (42 files / 704 tests): `tests/compat/addon-compat.test.js`, `tests/integration/v15-addon-compat.test.js`, `tests/integration/v15.integration.test.js` (startup 8/17, no warm-up/preview/image/idle/timer work from build or input, equip call order, invalidation, base/external errors, addon gate, cleanup/re-init, traffic), updated `tests/integration/{bco,v12,v14}.integration.test.js` (8 modules / 17 hooks, no `warmup`/`DialogInventoryBuild` hook), `tests/warmup/warmup-scheduler.test.js`, `tests/images/image-warm.test.js`, `tests/networking/echo-monitor.test.js`, `tests/menus/*`, `tests/runtime/*`, `tests/memory/v14-cache-lifecycle.test.js` (optional warm-up source directly).
- Full v1.5 design, contracts, benchmark plan and v1.5.1 addendum: [`V15-CONTRACT.md`](V15-CONTRACT.md). Current test counts, artifact hash and benchmark results live in `AI/CURRENT-STATE.md`, `benchmarks/v1.5.1-live-results.md` and `benchmarks/v1.5.1-live-raw.json`.

## v1.4 verification notes (historical)

- `src/shared/cache-manager.js` registers providers for `rendering-text.wrap`/`rendering-text.wrapSize` (text, hot, session), `menu-cache.appearance` (appearance, hot, room), `menu-cache.replaceAppearance` (appearance, hot, session) and `image-warm.images` (images, speculative, room). `BCO.getDiagnostics().caches` exposes budget, total estimated bytes, pressure/eviction/room-clear counters, per-category budgets/bytes and per-cache stats, plus optional read-only browser memory. Disposal unregisters/clears and reports zero totals. Room leave with `ChatRoomData == null` clears only room-scoped BCO caches.
- Larger caches: `RENDER_TEXT_CACHE_ENTRIES` 2048, `RENDER_WRAP_SIZE_CACHE_ENTRIES` 2048, `MENU_APPEARANCE_CACHE_ENTRIES` 16; keys, validity, copy-on-return and base fallbacks are unchanged; each reports `estimatedBytes`/`cacheBytes`.
- `warmup` + `image-warm`: observational `DialogInventoryBuild` hook; selection order/cap 27/dynamic suffix/hidden skip/malformed skip; idle one URL per callback; busy deferral while `ScreenIsLoading`; 100 ms paced retry and 8 s maximum wait per started image (`timedOut`, URL tracked, never re-requested); game-cache existing skip/dedupe; bounds 64 pending / 256 tracked / 110 MiB estimated decoded bytes; no `Image`/`.decode()`/`delete`/`clear`/`unload`; cancelled/dropped on dispose/room leave. Adding the 8 s wait followed a live R135 run in which one slow preview stayed loading and blocked the remaining queue; after the fix a live rerun warmed 28/28 URLs with 0 timeouts, 0 failures.
- Tests: `tests/cache/cache-manager.test.js`, `tests/images/image-warm.test.js`, `tests/warmup/*`, `tests/rendering/text-wrap.test.js`, `tests/menus/*`, `tests/memory/v14-cache-lifecycle.test.js`, `tests/integration/v14.integration.test.js` plus updated v1.2/v1.3 integration and menu-cache lifecycle tests. `npm run check`: 36 test files / 605 tests, 19/19 distribution checks; artifact 190,149 bytes (36,139 bytes gzip, 5,718 lines), sha256 `a1fbeddcdb8e8293bc5c0e75678e34b993c95bba431ec1274d9b538a839ca152` (final release hash; also recorded in `benchmarks/v1.4-report.md`).
- Benchmarks: `benchmarks/v1.4-synthetic-results.md` (Node.js synthetic; run with `node scripts/benchmark-v14.mjs`), `benchmarks/v1.4-live-results.md` (live R135 headless Chrome with synthetic player, not logged in; raw JSON `benchmarks/v1.4-live-raw.json`; run with `node scripts/benchmark-live-v14.mjs`, optional `BCO_V14_PROBE=1`, `BCO_V14_ONLY_WARMING=1` for only the warming probe) and `benchmarks/v1.4-report.md` (JSDOM report; `node --expose-gc scripts/benchmark-v14-report.mjs`, 24/24 integrity checks). Live final estimates: BCO cache total 7,362,206 bytes of 314,572,800 configured headroom (images 7,300,992 for 28 previews; appearance 61,214; text/menu/warmup 0; 0 evictions/pressure events); Cloth `DialogInventoryBuild` 33.6 → 35.4 ms first and 22.7 → 25.7 ms repeat (mixed/noisy, opposite sign of the earlier pre-fix run); other single-sample steps mixed/noisy; warm-open probe small mixed differences; whole-page CDP heap final 64.5 MB vs 49.2 MB (GC-noisy; earlier runs had the opposite sign; not a BCO memory measurement). Warming benefit probe (real `AppearanceRun()` on Cloth pages 0/9/18, one fresh page per condition): warm-off visible previews ready in 993.8 / 810.4 / 696.1 ms with 0/9 loaded before draw; warm-on 9/9 loaded before draw and ready in 2.3 / 17.6 / 9.4 ms after a 58,011 ms headless idle wait; page 1 still loads on demand when cold. No logged-in gameplay, real addon install or Violentmonkey install was tested; first-page preview load is measured only for the Cloth grid in the synthetic-headless probe, not for real user clicks or other screens.

## v1.3 verification notes

- `menu-preload` uses the existing game load promise with a bounded fallback delay, processes the 11-entry frozen target list one item per idle callback, defers while a screen loads, reuses the game's `TextPrefetch`/`TextPrefetchFile` caches, stops if a function is missing and cancels its handle on dispose. No hooks, no public API, no permanent timers/polling/rAF.
- `menu-cache` registers three priority-0 hooks: bounded 4-entry LRU cache for `AssetGetAllAppearanceForCharacter` (fresh Map/arrays on hit, full input key including inventory signature/module/screen/chat space/in-chat-room flag/asset length, base errors propagate), reused `Intl.Collator` for `DialogInventorySort` (string `SortOrder` arrays only, same order and `undefined` return), and the narrow `InventoryAllow` helper snapshot fast path for `InventoryReplaceAppearance` (reference/order equality and normalization checks; all other calls use base).
- Live R135 comparison (headless Chrome, real R135 page, not logged in, seeded synthetic player with 420 owned items and 8 outfits; `scripts/benchmark-live-v13.mjs`, raw data in `benchmarks/v1.3-live-raw.json`, results in `benchmarks/v1.3-live-results.md`): v1.2 vs v1.3 both had 0 console errors, 0 console warnings and 0 direct patches; v1.3 had 8/8 modules, 17 hooks, one BCO registration, `menu-preload` prefetched 11/11 targets (0 deferred, 0 errors), `menu-cache` recorded 12 appearance hits, 8 fast sorts, 2,644 helper fast-path hits and 58 base calls, cached appearance maps equal to the original function, sorted order equal, fresh Map/arrays on hits. Median first opens: Appearance 717 -> 37 ms, InformationSheet 500 -> 75 ms, Wardrobe 175 -> 42 ms, OnlineProfile 165 -> 22 ms, first Layering init 237 -> 16 ms; warm Appearance reopen 32 -> 1.2 ms; Cloth `DialogInventoryBuild` 50 -> 39 ms first and 38 -> 31 ms repeat. A focused warm-open probe (8 samples each) measured direct InformationSheet/Title/OnlineProfile opens as equal within noise; sequential probe differences were small and mixed across runs (no v1.3 code runs on those paths). These are live R135 measurements with a synthetic player, not logged-in gameplay; cold fetch times vary with network timing.
- Release verification: `npm run check` passed 29 test files / 465 tests and 19/19 distribution checks; final artifact `dist/bco.user.js` is 142,724 bytes (28,228 bytes gzip, 4,345 lines), sha256 `efdac9ce6259516909b7758bd12ba33cb4491c9c8d375cf3fe370bdb359c8f37`. `benchmarks/v1.3-synthetic-results.md` and `benchmarks/v1.3-report.md` record the synthetic and JSDOM results; `benchmarks/v1.3-live-results.md` records the live R135 comparison (raw JSON in `benchmarks/v1.3-live-raw.json`, harness `scripts/benchmark-live-v13.mjs`).

## v1.2 verification notes

- `ChatRoomLastMessage` was confirmed in R135 source to be used both for recall and as a speech counter by auto-punish items. v1.2 removes the `memory` `ChatRoomSendChat` hook and the 200-entry trim, restores the game's unbounded recall history, and adds regression tests (unit, built-userscript integration and benchmark integrity checks) for history past 200 entries, the auto-punish length check and PageUp recall.
- Chat retention hot paths: pure-log fast path (cached count plus first/last anchors, direct prune, full-scan fallback), cached collapse controls, cached `aria-expanded` in the protected-only fast path, O(1) fixed-size ring archive with read-only newest-first search scan, `getElementsByClassName` record extraction with selector fallbacks and a cached chat log owner.
- Rendering: nested-Map keyed `fragmentText` cache (no key string allocation on hit), lexical-first `MainCanvas` font lookup, new `GetWrapTextSize` cache with exact-font equivalence checks, and fewer per-event allocations in input resize. `DrawTextWrap` was rejected because it has drawing side effects.
- Runtime: cached lexical `ServerSendRateLimitQueue` reference (window property still checked each call), bound diagnostics counter and one queue-length read; no extra room-entry/UI hook was added because inspected R135 candidates (`ChatRoomTopMenuSync`, `ChatRoomRun`, `ChatRoomCreateElement`, `ChatRoomMenuBuild`, `ChatRoomUpdateDisplay`, `ChatRoomMessageRunHandlers`, `ChatRoomSync`/`CharacterLoadOnline`) carried stale-state or reimplementation risk.
- Memory: only normal `ChatRoomLeave` cleanup (online characters and three pure memo caches) and dispose; no extra game cleanup added. History is game-owned.
- Networking: lazy 30 s expiry for pending entries that already carry an emitted `MsgId` (checked on send/echo/disconnect/getStats, no timers), queued entries without `MsgId` never expire by TTL, 32-entry FIFO bound kept; send-monitor skips the pre-send queue read unless a rate-limit episode is active. Observation only, zero protocol changes or extra traffic.
- `tests/helpers/bc-chat-sim.js` models R135 `ChatRoomScrollHistory` and `GetWrapTextSize` (with base-call counter) in addition to its v1.1 features.
- v1.2 release verification: `npm run check` passed 21 test files / 283 tests and 19/19 distribution checks; final artifact `dist/bco.user.js` is 116,784 bytes (23,239 bytes gzip, 3,563 lines), sha256 `90ad856a8ee86a52e4eae2fbd5d7834ded46c10a1f4d2ed4be7d47446b33e72f`; `benchmarks/v1.2-report.md` passed all 20 integrity checks on that artifact. The final live R135 startup smoke (same artifact, headless Chrome, not logged in) shows 6/6 modules, 14 active hooks, 0 patches, one startup line, no console errors/SDK warnings, `runtime.skipped` 97→271 over 3 s with 0 base pumps, `fragmentText` miss→hit, and `GetWrapTextSize` 11 nested misses→1 hit with equal final font (see `benchmarks/live-smoke.md`).

## v1.1 verification notes (historical)

- `tests/helpers/bc-chat-sim.js` models R135 chat/separators/replies (including separator-as-player-message uncollapse), lexical `MainCanvas`/memo caches, `fragmentText` measureText, queue pump and MsgId echoes.
- Live headless Chrome R135 startup smoke test (not logged in): BCO injected after page load via CDP, SDK v1.2.0; 6/6 modules active, 14 SDK hooks, 0 direct patches, one v1.1.0 startup line for 6/6 modules, no console errors/SDK warnings; `runtime.idlePumpsSkipped` increased while idle, and a repeated `fragmentText` call returned a cache hit after the dual-`MainCanvas` font fix (`hits: 1`, `cacheSize: 1`). It is a startup smoke test only — not live gameplay, not Violentmonkey installation, not real addon installs.
- Shared read-only queue reader: `src/shared/server-queue.js` is used by runtime (`ServerSendQueueProcess` skip) and networking (`ServerSend`/connection observers); both re-export their historical helper names for tests.

## Hard rules for every module

1. Preserve gameplay. Never remove a message from a shared data structure, never mutate a message object, never change send order, never retry or duplicate network sends.
2. Event-driven only: no permanent intervals, polling loops or always-on rAF loops.
3. Every long-lived structure must be bounded by a constant from `src/shared/constants.js`.
4. Keep hot paths small: no per-message console output, no per-message JSON serialization, no full-DOM queries when a bounded direct-child scan is enough.
5. Wrap risky internal work so a BCO failure cannot prevent the base game call. If the base game call throws, let the error propagate unchanged.
6. Report only real evidence in tests and benchmarks. Use fake ctx and simulated game functions for unit tests; integration agent owns built-userscript tests and benchmarks.
7. Do not hide errors or SDK warnings to get a clean console.
8. Never claim exactly-once delivery, fixed random voids, live FPS or real addon compatibility without direct evidence.
