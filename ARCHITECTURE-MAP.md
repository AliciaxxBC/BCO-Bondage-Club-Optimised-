# BCO Architecture Map (v1.4.0)

BCO is a single Violentmonkey userscript that registers one Mod SDK mod (`BCO`) and starts nine small modules. This map shows how the pieces interlock, which module owns each hook, the event/data flows and the cleanup rules.

## High-level diagram

```mermaid
flowchart TD
  VM["Violentmonkey (@match R*/BondageClub/*)"] --> Entry["src/entry/userscript.js"]
  Entry --> Bootstrap["startBco (src/core/bootstrap.js)"]
  Entry --> Mods["9 production modules"]

  Bootstrap --> Lifecycle["waitForGame (src/core/lifecycle.js): DOMContentLoaded/load + bounded retry"]
  Bootstrap --> Sdk["src/core/sdk.js: getGameSdk + registerBcoMod"]
  Sdk --> GameSdk["window.bcModSdk v1.2.0 (official, in game)"]
  Bootstrap --> Registry["src/core/registry.js"]
  Bootstrap --> CacheMgr["src/shared/cache-manager.js (ctx.caches, diagnostics.caches)"]
  Bootstrap --> Diagn["src/core/diagnostics.js"]
  Bootstrap --> Public["window.BCO (frozen)"]

  Mods --> Registry
  Registry --> HookMgr["src/core/hooks.js (HOOK_POLICIES, one owner per target)"]
  HookMgr --> GameSdk
  Registry --> Public
  Diagn --> Public
  Registry --> CacheMgr
  Registry --> LifecycleDispose["dispose: onDispose callbacks, hooks, cacheManager.dispose(), api.unload()"]

  Chat["chat-retention"] --> Targets["ChatRoomAppendChat, ChatRoomMessageGetById, ChatRoomScrollToReplyID, ChatRoomClearAllElements, document click capture"]
  Mem["memory"] --> Targets2["ChatRoomLeave"]
  Rend["rendering"] --> Targets3["ChatRoomChatInputChangeHandler"]
  RendText["rendering-text"] --> Targets4["fragmentText, GetWrapTextSize"]
  Runtime["runtime"] --> Targets5["ServerSendQueueProcess"]
  Net["networking"] --> Targets6["ServerSend, ChatRoomMessage, ServerConnect, ServerDisconnect, ServerReconnecting"]
  Menu["menu-cache"] --> Targets7["AssetGetAllAppearanceForCharacter, DialogInventorySort, InventoryReplaceAppearance"]
  Preload["menu-preload"] --> Targets8["11 TextPrefetch/TextPrefetchFile CSV targets (no hooks)"]
  Warmup["warmup"] --> Targets9["DialogInventoryBuild (observational) -> image-warm controller -> DrawGetImage/DrawImageCache.get"]
  HookMgr --> Chat
  HookMgr --> Mem
  HookMgr --> Rend
  HookMgr --> RendText
  HookMgr --> Runtime
  HookMgr --> Net
  HookMgr --> Menu
  HookMgr --> Warmup
```

## Startup and lifecycle

1. Violentmonkey evaluates `dist/bco.user.js` at `document-end`. The IIFE bundle calls `startBco({ modules: [...all nine arrays...] })`.
2. `startBco` guards duplicate loads with `win.__BCO_LOADED__`, resolves `window.bcModSdk` (must expose `registerMod` and `apiVersion === 1`) and registers mod metadata `{ name: 'BCO', fullName: 'Bondage Club Optimised', version: BCO_VERSION, repository }`. No other SDK copy is loaded. Never `allowReplace`.
3. `waitForGame` waits for `ChatRoomAppendChat` and `ChatRoomMessageDisplay`: immediate check, then `DOMContentLoaded`/`load` listeners plus one bounded 250 ms startup retry timer (15 s timeout). All listeners/timers are removed on success, timeout or dispose. This is the only startup loop; there is no permanent polling.
4. Core creates diagnostics, the central cache manager (`createCacheManager({ win, now })`), a hook manager and a registry (which exposes the manager to modules as `ctx.caches`), then registers/inits the production modules in order: `chat-retention`, `memory`, `rendering`, `rendering-text`, `runtime`, `networking`, `menu-cache`, `menu-preload`, `warmup`.
5. During init, each module calls `ctx.hook(...)`; the hook manager verifies the target exists as a function before calling `api.hookFunction`. Missing targets increment `hooks.skipped` and write one info line; they never throw. A module's `init` failure is isolated (`modules.failed`, module status `failed`) and other modules continue.
6. `registry.getPublicApi()` collects `publicApi` functions from active modules only (first name wins; duplicates skipped with an event). Bootstrap filters invalid names and reserved names (`version`, `status`, `dispose`, `getDiagnostics`) and exposes a frozen `window.BCO`.
7. When active, bootstrap logs one line: `[BCO] v1.4.0 active: 9/9 modules.` and sets `__BCO_LOADED__ = true`.
8. If the SDK is missing, bootstrap warns once, exposes `BCO.status === 'skipped'` and stops without throwing. A duplicate load warns once and returns `null`.
9. `BCO.dispose()` runs module dispose callbacks and `onDispose` cleanups (listeners, timers, caches, pending references), removes all BCO hooks via the SDK, calls `cacheManager.dispose()` (unregisters/clears any remaining provider and zeroes totals), calls `api.unload()`, clears `__BCO_LOADED__` and marks status `disposed`.

## Core files

| File | Responsibility |
| --- | --- |
| `src/entry/userscript.js` | Imports the nine module arrays in production order and calls `startBco`. |
| `src/core/sdk.js` | Validate/resolve the game SDK; register/unload the single `BCO` mod; duplicate check. |
| `src/core/lifecycle.js` | Startup readiness wait and cleanup; `isGameReady`. |
| `src/core/hooks.js` | Central hook registry: `HOOK_POLICIES` (owner/purpose/dependencies for every production target), wrapped hooks with error isolation, duplicate-target and wrong-module rejection (`hooks.conflicts`), per-module hook tracking/removal, lifecycle/failure metadata and `describe()` for `BCO.getDiagnostics().hooks`. |
| `src/core/registry.js` | Module validation, init/dispose isolation, status/stats snapshots, active-module `publicApi` merge; exposes the cache manager as `ctx.caches`. |
| `src/core/diagnostics.js` | Bounded counters/states (`DIAGNOSTIC_KEYS`), bounded event ring (`DIAGNOSTIC_EVENTS`), console helpers, snapshot copies. Profiling in v1.2 showed counters were not a measurable hot-path cost, so core diagnostics storage was left unchanged. |
| `src/core/bootstrap.js` | Orchestration, public handle, startup line, cache-manager creation/disposal and `getDiagnostics().caches`, controller/dispose. |
| `src/shared/cache-manager.js` | v1.4 central soft-budget cache accounting: provider registration, approximate byte estimates, priority/recency/size eviction over budget, room-scoped clearing, optional read-only browser memory reading, disposal snapshot. Owns no cached data. |
| `src/shared/constants.js` | Version, repository, all `BCO_LIMITS`, cache budgets, diagnostics budgets. |

## Modules and hook ownership

| Module id | Source | Hooks (priority) | Non-hook resources | Public API |
| --- | --- | --- | --- | --- |
| `chat-retention` | `src/optimisations/chat/` (`archive.js`, `retention.js`, `index.js`) | `ChatRoomAppendChat` (-10000), `ChatRoomMessageGetById` (0), `ChatRoomScrollToReplyID` (0), `ChatRoomClearAllElements` (0) | One passive `document` click capture listener; one optional 6 s timeout for a restored node; WeakMap of cached collapse controls; WeakSet of materialised archive nodes | `searchChat` |
| `memory` | `src/optimisations/memory/` (`room-cleanup.js`, `memo-caches.js`, `resource-report.js`, `index.js`) | `ChatRoomLeave` (-100) | Disposes memo caches on module dispose | — |
| `rendering` | `src/optimisations/rendering/input-resize.js` | `ChatRoomChatInputChangeHandler` (0) | One rAF id (not a loop) | — |
| `rendering-text` | `src/optimisations/rendering/text-wrap.js` | `fragmentText` (0), `GetWrapTextSize` (0) | Two bounded 2,048-entry nested-Map caches with estimated-byte accounting (manager ids `rendering-text.wrap`, `rendering-text.wrapSize`) | — |
| `runtime` | `src/optimisations/runtime/server-queue.js` | `ServerSendQueueProcess` (-10000) | None | — |
| `networking` | `src/optimisations/networking/` (`send-monitor.js`, `connection-monitor.js`, `echo-monitor.js`, `index.js`) | `ServerSend` (0), `ChatRoomMessage` (0), `ServerConnect` (0), `ServerDisconnect` (0), `ServerReconnecting` (0) | Bounded 32-entry pending list with lazy 30 s expiry for emitted entries; cleared on dispose | — |
| `menu-cache` | `src/optimisations/menus/` (`appearance-map-cache.js`, `inventory-sort.js`, `replace-appearance.js`, `index.js`) | `AssetGetAllAppearanceForCharacter` (0), `DialogInventorySort` (0), `InventoryReplaceAppearance` (0) | Bounded 16-entry LRU appearance-map cache (`scope: room`); WeakMap of helper input/output snapshots (`scope: session`); one reused `Intl.Collator`; estimated bytes reported to cache manager | — |
| `menu-preload` | `src/optimisations/preload/` (`menu-preload.js`, `index.js`) | None | One pending idle/timeout handle; fixed 11-entry prefetch queue; `ScreenIsLoading` busy retry; cancelled on dispose | — |
| `warmup` | `src/optimisations/warmup/` (`warmup.js`, `index.js`) + controller `src/optimisations/images/image-warm.js` | `DialogInventoryBuild` (0, observational) | One pending idle/timeout handle at a time; bounded warm queue (max 64 pending, 256 tracked, 110 MiB estimated decoded bytes, 27 previews per build); deferred while `ScreenIsLoading`; 100 ms load retry and 8 s maximum wait per image; tracking registered with cache manager as `image-warm.images` (`scope: room`, speculative priority); cancelled on room leave/dispose | — |

SDK priority order: higher priority wraps lower priority. Pre-`next` code runs high → low, the base runs last, post-`next` code unwinds low → high. `-10000` is innermost (nearest the base function).

v1.2 removes the v1.1 `ChatRoomSendChat` history-trim hook. `ChatRoomLastMessage` is game-owned and is never mutated by BCO (see Memory). v1.3 adds three priority-0 `menu-cache` hooks; v1.4 adds the observational priority-0 `DialogInventoryBuild` hook owned by `warmup`. The total is 18 SDK hooks across all nine modules.

Central cache manager: `ctx.caches` (created in bootstrap, passed to the registry) lets each cache register `{ id, category, priority, scope, getStats, trimTo, clear }`. `register`/`report`/`unregister` are O(1); eviction only runs when estimated total bytes exceed the configured 300 MiB soft budget (lowest priority → least recent → largest, down to 90% of budget). `snapshot()` is exposed at `BCO.getDiagnostics().caches` with per-category budgets/bytes and per-cache entries/hits/misses/evictions/recency plus an optional read-only `performance.memory` reading (`browserMemory`). The budget is headroom, never dummy allocation; cache bytes are rough estimates, not browser heap measurements.

Central hook registry: each record tracks owner (`BCO`), module, target, priority, purpose, dependencies, lifecycle (`active`/`disabled`/`removed`), failure message and cleanup remover. Registering a second hook for an existing target, or a hook from a module other than the `HOOK_POLICIES` owner, is rejected and counted as `hooks.conflicts`; missing targets are skipped before policy checks. `BCO.getDiagnostics().hooks` returns the metadata snapshot.

## Data flows

### Chat append and retention

```mermaid
sequenceDiagram
  participant Game as R135 ChatRoomMessage / Display / Append
  participant Addons as CRABS / BCX display-time hooks
  participant BCO as chat-retention (Append -10000)
  participant DOM as #TextAreaChatLog + archive

  Game->>Addons: Display hooks + Append outer hook (e.g. CRABS 10000)
  Addons->>BCO: next() reaches inner hook
  BCO->>BCO: remove previous temporary restored node
  alt pure log and cached count/first/last anchors still match
    BCO->>DOM: remove oldest excess direct children (no scan)
  else whole log is one collapsed separator plus only its protected messages and cached shape matches
    BCO->>BCO: skip child scan (protected-only fast path)
  else general scan
    BCO->>DOM: count unprotected messages and collapsed sections
    BCO->>DOM: retire oldest unprotected messages above the 50-message active window
  end
  BCO->>DOM: convert each retired element to a plain record, store in ring archive (max 300), detach node
  BCO->>Game: next() appends new message normally
  Game->>DOM: #TextAreaChatLog updated, autoscroll unchanged
```

- **Pure-log fast path (v1.2):** when the log's direct children are only normal unprotected messages, retention caches `{ count, first, last }`. Each append verifies `children.length`, first/last element identity, parent and owner. If valid, pruning removes the oldest excess direct children directly without scanning every child. Any separator, wrapper, restored node, owner change, clear or mismatch falls back to the full scan and invalidates the cache. Known residual risk: replacing a middle child while keeping the same count and the same first/last anchors is not detected until another shape check fails or a separator/wrapper appears.
- **Record extraction:** reads `msgid`, class string, `data-sender`, `data-target`, `data-time`, last `.ChatMessageName` text and last `.chat-room-message-content` text. v1.2 uses `getElementsByClassName` on the message element for the content and name nodes, with the previous selector queries as fallbacks for unusual markup (for example `LocalMessage` innerHTML or addon-modified messages). No element references are kept.
- **Collapsed separator protection:** a section is everything after a `.ChatMessage.chat-room-sep` whose `.chat-room-sep-collapse` has `aria-expanded="false"` until the next separator; `ChatRoomSep.IsCollapsed(sep)` is a fallback. Those messages and the collapsed separator are not retired. The 50-message active bound counts only unprotected messages; protected messages stay in the DOM on top of that window, so the DOM can exceed 50 while collapsed. After uncollapse, later appends prune the now-unprotected log back to 50. Orphan separator retirement excludes protected/collapsed sections and the active separator. v1.2 caches each separator's collapse control in a `WeakMap` so checking collapsed state does not run a selector query on every append; the control's `aria-expanded` attribute is still read each time.
- **Protected-only fast path:** when the whole log is one collapsed separator followed only by its protected messages, retention caches the separator identity, direct-child count and cached collapse control and skips the child scan on later appends while that shape stays valid. Any separator append, uncollapse, log reset or child-count mismatch invalidates it. Logs that also contain unprotected messages are scanned each append (direct children only). The excess calculation is `unprotectedCount + 1 - 50`; because pruning runs before the base append, a pending append can free one slot even if the incoming message later becomes protected under a collapsed active separator.
- **Chat log owner cache (v1.2):** the chat log element is cached and reused while it still has `id="TextAreaChatLog"`, the same owner document and is connected.
- **Archive ring (v1.2):** retired records go into a fixed-size ring buffer (300 slots) instead of shifting a bounded array, so append/eviction are O(1). Records stay plain strings only (same fields: `msgId`, `className`, `sender`, `target`, `time`, `name`, `content`). Newest-first lookup and duplicate-id semantics (newest matching record wins) are preserved. `BCO.searchChat` scans the ring newest-first without copies.
- **Archive lookups:** `ChatRoomMessageGetById` calls the base DOM lookup first. On miss, the archive returns the newest record with a matching `msgId` and materialises a detached lightweight element (same class names, data attributes, `.ChatMessageName`, `.chat-room-message-content[msgid]` text, no `innerHTML`). Those nodes are tracked in a `WeakSet`. This keeps reply name/content/type/set-reply and whisper data working for retained messages.
- **Reply indicator click:** the game handler queries `#TextAreaChatLog [msgid]` and stops if missing. BCO's document click capture listener checks whether the click is inside `#chat-room-reply-indicator-text`, finds the reply id (`ChatRoomMessageGetReplyId()` or `#InputChat[reply-id]`), and if the id is not in the active log but is in the archive, restores one temporary node (`bco-restored-message`, `data-bco-restored="true"`) as the first element child and scrolls to it; the game handler then finds it. The node is removed on the next append, clear, 6 s timeout or dispose. The timeout handle is cleared whenever the node is removed.
- **Reply preview buttons:** `ChatRoomScrollToReplyID` receives the element captured at display time. If it is an archived materialised node or disconnected node whose `msgid` is retained, BCO restores one node and calls the base function with the connected node. Otherwise base runs unchanged.
- **Search:** `BCO.searchChat(query, { limit = 20 })` clamps limit to 1..50, does a case-insensitive substring match over active rendered normal messages (excluding temporary restored nodes) newest first, then archived records newest first, returning `{ msgId, name, content, time, archived }`. Empty/non-string query returns `[]`. It never returns DOM nodes or mutates the chat.
- **Clear:** `ChatRoomClearAllElements` clears archive data and removes any restored node, then delegates to the base clear. State: `chat.archiveSize`; counters include `chat.appended`, `chat.retired`, `chat.separatorsRetired`, `chat.archiveEvicted`, `chat.restored`, `chat.searchCalls`.

### Rendering

- **Input resize (`rendering`):** `ChatRoomChatInputChangeHandler` runs on every `input` event and forces layout by reading/writing height. BCO schedules at most one `requestAnimationFrame` callback per frame for the latest event (cancels stale frame handles; no permanent loop; disposed cleanup). The base handler still runs with preserved `this`/args, so input text and height behavior are unchanged. v1.2 stores the pending `next` function and arguments in two direct variables instead of allocating a pending object per event.
- **Text wrap (`rendering-text`):** R135 `fragmentText(text, maxWidth)` repeatedly calls `MainCanvas.measureText` in loops from `GetWrapTextSize`/`DrawTextWrap`; `DrawTextFit` already uses the memoised `DrawingGetTextSize` and is not touched. BCO's hook computes the current font (v1.4 cache limits are 2,048 entries each and each cache reports estimated bytes to `ctx.caches`):
  - Live R135 has a `MainCanvas` drawing 2D context in a global lexical binding (`Scripts/Drawing.js`) **and** a different `window.MainCanvas` object without `.font`. `readFont` prefers the lexical `MainCanvas` when it has a non-empty string `.font`, then falls back to `win.MainCanvas`. This was found by the live R135 smoke test; the simulator's lexical-only case and the window-object case are both tested.
  - `fragmentText` cache (v1.2, resized to 2,048 entries in v1.4): a nested `Map` keyed by `font` → `text` → `maxWidth`, bounded FIFO. A hit returns `cached.slice()` (fresh array) without building key strings or helper arrays. Misses call `next(args)` once, store a copy when the base returns an array, and return the base result unchanged. Base errors propagate. Cache lookup/store errors bypass the cache and are reported once. Dispose/clear empties the cache.
  - `GetWrapTextSize` cache (v1.2): R135 `GetWrapTextSize(Text, Width, MaxLine)` is called only from `DrawTextWrap` when `MaxLine` is provided. It shrinks `MainCanvas.font` by 2 px until the wrapped line count fits `MaxLine`; its only observable result is the final font string (`DrawTextWrap` restores the saved font afterwards). The nested-Map cache is keyed by starting `font`, `text`, `width` and `maxLine`, bounded FIFO (2,048 entries in v1.4; 256 in v1.2/v1.3). On a hit BCO sets the canvas font to the cached final font and returns `undefined` like the base, with no measurement. On a miss the base runs once and the resulting font is stored; base errors propagate and nothing is stored on error. Font equality is checked against the base in tests and benchmarks. Only `MaxLine` call sites (for example ClubCard, padlock/item hints and dialogs) call this function; it is not part of the per-message chat path.
  - Stats: `cacheSize`, `cacheLimit`, `cacheBytes`, `hits`, `misses`, `evictions`, `hookRegistered`, `wrapSizeHookRegistered`, and nested `wrapSize` with the same fields including `cacheBytes`.

### Menus

- **Preload (`menu-preload`):** after the game's own startup load (`GameReadyState.load`, lexical first, `win.GameReadyState.load` fallback) or the bounded `MENU_PRELOAD_START_DELAY_MS` fallback, the module processes the frozen 11-entry list `MENU_PREFETCH_TARGETS` in order: Appearance, Wardrobe, InformationSheet, Preference, `Assets/LayerNames.csv`, `Assets/ColorGroups.csv`, FriendList, Title, OnlineProfile, BackgroundSelection, Relog. One item runs per `requestIdleCallback({ timeout: MENU_PRELOAD_IDLE_TIMEOUT_MS })` (fallback `setTimeout(0)`). If `ScreenIsLoading` is true it does not consume the item; it waits `MENU_PRELOAD_BUSY_RETRY_MS` and requests idle again. Screen entries call `win.TextPrefetch(module, screen)`; file entries call `win.TextPrefetchFile(file)`; both reuse the game's own text/CSV caches, so there are no duplicate requests and no other network traffic. A missing function stops the queue gracefully; per-item errors are counted and skipped; `dispose()` cancels the handle and drops the queue. No permanent timers, polling or rAF loops.
- **Appearance map cache (`menu-cache`):** `AssetGetAllAppearanceForCharacter(char)` builds a `Map<GroupName, Asset[]>` from the static `Asset` table, the character's inventory, family/gender rules, current module/screen and chat availability. The hook caches up to `MENU_APPEARANCE_CACHE_ENTRIES` (16 in v1.4; 4 in v1.3) results keyed by family, module, screen, chat space, in-chat-room flag, `Asset.length` and the ordered inventory Group/Name signature. A hit returns a fresh Map of fresh arrays (callers cannot mutate cached data); a miss returns the base result unchanged and stores a copy when it is a Map; unreadable inputs bypass to base; base errors propagate. LRU eviction keeps the bound; entries report estimated bytes to `ctx.caches` as `menu-cache.appearance` (`scope: room`); `clearCache()`/dispose drop entries, and a real room leave clears this room-scoped cache.
- **Inventory sort (`menu-cache`):** `DialogInventorySort` sorts `DialogInventory` in place by `SortOrder.localeCompare(..., { numeric: true, sensitivity: 'base' })` and returns undefined. The hook uses one lazily created `Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })` only when `DialogInventory` is an array with all string `SortOrder` values; otherwise or on error it calls base once. Order is checked equal in tests and the live R135 check.
- **Preview warming (`warmup` + `images/image-warm.js`, v1.4):** the `warmup` module registers one observational priority-0 `DialogInventoryBuild` hook. It calls `next(args)` once and returns the base result unchanged; after a normal return, if `CurrentModule === 'Character'` and `CurrentScreen === 'Appearance'` and `DialogInventory` is a non-empty array, it selects up to `IMAGE_WARM_MAX_PER_BUILD` (27) preview URLs in display order using `AssetGetPreviewPath(A)`, `A.Name` and `A.DynamicPreviewImage(C)`, skipping hidden items (`CharacterAppearanceItemIsHidden`) and malformed assets. URLs are validated relative `Assets/`/`Icons/` paths (no schemes, `..`, backslashes or control characters) and passed to `createImageWarmController`. The controller dedupes against queued/tracked URLs and existing entries in the game's `DrawImageCache`, then starts loading one URL per `requestIdleCallback({ timeout: IMAGE_WARM_IDLE_TIMEOUT_MS })` (or `setTimeout(0)` fallback) through the game's own `DrawGetImage` (fallback `DrawImageCache.get`). It defers while `ScreenIsLoading` is true (`IMAGE_WARM_BUSY_RETRY_MS`), rechecks the previous started image every `IMAGE_WARM_LOAD_RETRY_MS` (100 ms), and after `IMAGE_WARM_AWAIT_TIMEOUT_MS` (8 s) stops waiting for that started image (`timedOut`, record kept tracked so it is never requested again) so one slow image cannot block the queue. Bounds: 64 pending, 256 tracked, 110 MiB estimated decoded bytes (`width * height * 4`); each warmed URL counts once. It never creates `Image` objects, never calls `.decode()`, never deletes/clears/unloads game-cache entries and never forces GPU uploads; the game's `ImageCache` owns fetch, decode, storage and purge. The tracking queue registers with `ctx.caches` as `image-warm.images` (`scope: room`, speculative priority); room leave drops queued warm URLs/tracking, and dispose cancels the single idle/timeout handle and clears state. Stats: `hookRegistered`, `started`, `unavailable`, `pending`, `warmed`, `loaded`, `failed`, `timedOut`, `skippedExisting`, `skippedBudget`, `deferred`, `errors`, `estimatedLoadedBytes`, `trackLimit`, `tracked`, `maxEstimatedBytes`.
- **Inventory helper fast path (`menu-cache`):** in `InventoryDisallow`, R135 calls `InventoryReplaceAppearance(CharacterLoadSimple('InventoryAllow'), filteredItems, undefined)` for every asset with prerequisites; the filtered item list and helper appearance repeat across assets of one group. The hook keeps a WeakMap snapshot of the helper's last successful base input/output. It returns `undefined` without calling base only when the helper is `InventoryAllow`, options are null/undefined, all assets are valid, incoming items match the snapshot by reference/order, current `C.Appearance` matches the snapshot output by reference/order, and every item already has the base-normalized `Property`/`Color`/`Difficulty`/`Craft`. Any other call, any mismatch or any error path calls base once and returns its result; base errors propagate. Stats are exposed by `getStats()` (`hooks`, `appearance`, `inventorySort`, `replaceAppearance`).

### Runtime

- R135 `ServerSendQueueProcess()` runs every animation frame from `GameRun`/`GameRunBackground` and after every `ServerSend`. Each base call filters `ServerSendRateLimitTimes` into a new array even when the queue is empty.
- The `runtime` hook at priority `-10000` reads `ServerSendRateLimitQueue` read-only (window property if an array, else the cached lexical binding). If it is readable and `length === 0`, the hook returns `undefined` without calling `next` (delta `runtime.idlePumpsSkipped`). If non-empty or unreadable, or any check throws, it calls `next(args)` once and returns the base result (delta `runtime.basePumps`). It never modifies the queue, timestamps, limits or ordering, and has no timers/observers.
- v1.2 caches the lexical queue array reference once resolved (the window property is still checked every call if present), avoids re-reading the queue length twice, and binds `diagnostics.counter` once. The skip rule and fallbacks are unchanged.

### Memory

- **History is game-owned (v1.2):** BCO does not hook `ChatRoomSendChat` and never mutates `ChatRoomLastMessage` or `ChatRoomLastMessageIndex`. R135 uses the growing `ChatRoomLastMessage` array for PageUp/PageDown recall **and** as a "player spoke" counter: `PropertyAutoPunishDetectSpeech` and seven auto-punish item scripts compare `ChatRoomLastMessage.length` with a saved `LastMessageLen`. The v1.1 200-entry trim stopped the length from growing after 200 sends and broke those items; v1.2 removes the trim and `history-cap.js` entirely. The array stores one string per sent message, so its memory cost is small. `memory.getStats().sentHistory.length` only reports its observed length (no limit field).
- **Room leave:** `ChatRoomLeave` at `-100` runs the base first, then:
  - Existing character cleanup: when normal leave (`args[0] !== true`) and `ChatRoomData == null`, releases `Online-*` characters through `CharacterDeleteAllOnline()` if present (`memory.onlineCharactersReleased`).
  - Memo caches: when `win.ChatRoomData == null`, safely looks up the lexical `DrawingGetTextSize`, `RectFitIntoRect` and `ExtendedItemRequirementCheckMessageMemo`; each is a `CommonMemoize` wrapper with `clearCache()`. Calls `clearCache()` where available and counts `memory.memoCachesCleared`. These hold only recomputable text-size, rectangle-fit and extended-item requirement results; no images/audio/characters/addon state. Missing targets or exceptions are isolated. Module dispose clears them once more.
  - v1.4 cache manager: under the same `win.ChatRoomData == null` condition, calls `ctx.caches.clearRoomScoped()`, which clears only BCO-owned room-scoped caches (`menu-cache.appearance` and `image-warm.images` queue/tracking). Shared game caches and game image entries are never touched. A failure latch stops further attempts if the manager is unavailable.
  - v1.2 adds no extra game cleanup: scanning R135 found no other safe lifecycle clear that would not overlap the game, CRABS or shared addon state.
- **Not touched directly:** `ChatRoomLastMessage`; game image entries in `DrawImageCache`/`GLDrawImageCache` (BCO never deletes, clears, unloads or mutates them; BC purges them hourly and CRABS also prunes on transitions). v1.4 preview warming only calls the game's own loader (`DrawGetImage`/`DrawImageCache.get`) for relative preview URLs during idle time, after which the game owns fetch, decode, storage and purge. Outfit/background/animation assets and shared character maps are untouched.

### Networking and reliability

- R135 `ServerSend(Message, ...args)` queues the payload and starts the pump. The pump adds a dictionary `{ Tag: 'MsgId', MsgId }` only when a `ChatRoomChat` payload of type Chat/Emote/Whisper is actually emitted. Incoming echoes carry the same `MsgId` and `ChatRoomMessage` exposes it as `metadata.MsgId`. Chat has no client ack.
- `ServerSend` hook (0, read-only): counts outbound totals/chat kinds and rate-limit episodes; calls `next`; after `next`, if the payload is `ChatRoomChat` with kind Chat, Emote or self-Whisper (`Whisper` with `Target === Player.MemberNumber`), adds `{ data, type, at }` to a FIFO pending list capped at 32. Whispers to other members are skipped: R135 displays them locally and the server does not echo them back. If the dictionary already gained the `MsgId` after `next`, the message was emitted immediately; otherwise it is counted as queued (`net.chat.queued`). Oldest eviction increments `net.chat.unconfirmed` and records one event. A `ChatRoomMessage` call carrying the same payload object as a pending entry (the game's local display copy) is ignored so echoes are not falsely matched.
- **Lazy TTL expiry (v1.2):** pending entries that already carry an emitted `MsgId` expire after `NET_PENDING_CHAT_TTL_MS` (30 000 ms). Expiry runs only on the next observation (send, echo, disconnect/at-risk read or `getStats`) and never uses a timer. Expired entries are removed in place, increment `net.chat.unconfirmed`, emit one bounded event and update `net.chat.pending`. Entries without a `MsgId` may still be waiting in the game's rate-limit queue, so they are **never** expired by this rule; the 32-entry FIFO bound still applies to them. A real echo is matched before other stale entries are expired, so a late echo can still confirm.
- `ChatRoomMessage` hook (0, read-only): reads echo metadata before the base call, calls `next(args)` once so base errors propagate, then processes confirmations after the base returns. Only the player's own echoed chat/emote/self-whisper message with a dictionary `MsgId` can confirm. Matching pending payloads (using their current dictionary MsgId, which the game may add later when emitting from the queue) are removed and counted `net.chat.confirmed`. Unknown MsgIds and other senders are ignored. If the `ChatRoomMessage` target is missing, echo tracking is disabled (no false unconfirmed counts).
- **Send monitor (v1.2):** the pre-send queue read that clears a saturated rate-limit episode now runs only while `saturated` is true; the post-send check and rate-limit reads run only when the queue is non-empty. Rate-limit episode detection and counters are unchanged.
- `ServerConnect`/`ServerDisconnect`/`ServerReconnecting` (0): update connection state/counters. Disconnect first applies lazy expiry, keeps one existing warning; if messages were queued or chat is pending echo, it adds the counts and states that BCO does not resend. Pending entries at disconnect increment `net.chat.atRisk` and remain tracked (they may still echo after reconnect). Dispose clears pending references and state note `net.chat.pending`.
- **Never:** no resend, no retry, no duplicate send, no protocol change, no rate-limit bypass, no extra network requests, no ordering change, no claim that random voids are fixed or delivery is exactly-once.

## Diagnostics and public handle

`window.BCO` is frozen and contains:

- `version` (string), `status` getter (`active` / `skipped` / `failed` / `disposed`).
- `getDiagnostics()` → `{ version, status, modules: [{ id, status, stats }], hooks: [{ owner, module, target, priority, purpose, dependencies, lifecycle, failure, cleanup }], caches: { budgetBytes, totalBytes, pressureEvents, evictions, roomClears, categories, browserMemory }, diagnostics: { counters, state, events } }` (bounded copies; `caches` is `null` in standalone skipped/failed controllers).
- `dispose()` → unloads modules/hooks/mod.
- Module public APIs from active modules; currently `searchChat(query, { limit })`.

Notable counters: `runtime.idlePumpsSkipped`, `runtime.basePumps`, `memory.memoCachesCleared`, `memory.onlineCharactersReleased`, `chat.appended`, `chat.retired`, `chat.separatorsRetired`, `chat.archiveEvicted`, `chat.restored`, `chat.searchCalls`, `net.chat.queued`, `net.chat.confirmed`, `net.chat.unconfirmed`, `net.chat.atRisk`, outbound/rate-limit/connection counters, rendering input counters, hook skip/error counters. State keys include `game.ready`, `modules.active`, `modules.total`, `chat.archiveSize`, `net.connected`, `net.queueSize`, `net.queueMax`, `net.chat.pending`, connection timestamps.

## Shared game functions and invariants

| Shared item | Owner | BCO access |
| --- | --- | --- |
| `#TextAreaChatLog` | Game | Bounded child operations; remove retired message nodes (except collapsed-section messages); insert at most one temporary restored node as first child; never rebuild existing messages. |
| `ChatRoomMessageGetById` / reply helpers | Game + addons | BCO hook returns base result first; archive fallback materialises a lightweight node. |
| `ChatRoomLastMessage` / Index | Game + addons | **Read-only** (observed by `memory.getStats()` only). Never trimmed, clamped or reordered. |
| `CommonMemoize` caches (`DrawingGetTextSize`, `RectFitIntoRect`, `ExtendedItemRequirementCheckMessageMemo`) | Game | Call `clearCache()` only after room leave with `ChatRoomData == null` and on dispose. |
| `ServerSendRateLimitQueue` / `ServerSendRateLimitTimes` | Game | Read-only queue length check in runtime; networking reads sent payload metadata after `next`; never mutate queue, times, limits or payloads. |
| Pending chat payload list | BCO networking | Holds payload references only (max 32); read-only MsgId observation; lazy 30 s expiry for emitted entries; cleared on dispose. |
| Materialised/restored nodes | BCO chat | WeakSet tracks materialised archive nodes; restored node marked `bco-restored-message`/`data-bco-restored="true"`, at most one, temporary. |
| Archive records | BCO chat | Fixed-size ring of 300 plain record objects (strings only), no DOM references. |
| `AssetGetAllAppearanceForCharacter` | Game | `menu-cache` wraps it at priority 0; returns a fresh copy on cache hits; misses call base unchanged. Never mutates the base result or `Asset`. |
| `DialogInventorySort` | Game | `menu-cache` sorts the existing `DialogInventory` array in place with a reused collator; same order and `undefined` return as base. |
| `InventoryReplaceAppearance` | Game | `menu-cache` skips only identical `InventoryAllow` helper rebuilds with unchanged input/output snapshots; all other characters use base. |
| `TextPrefetch` / `TextPrefetchFile` | Game | `menu-preload` calls them after startup for 11 verified CSVs only; shares the game's `TextAllScreenCache`/`CommonCSVCache`, idempotent, no other network traffic. |
| `DialogInventoryBuild` / `DialogInventory` | Game + addons | `warmup` wraps it at priority 0 observationally: calls `next` once, returns the base result unchanged, and selects preview URLs from the built `DialogInventory` only after a normal return on `Character/Appearance`. Never changes items, order or dialog contents. |
| `DrawImageCache` / `DrawGetImage` | Game + addons | BCO never deletes, clears, unloads or mutates game image entries and never creates its own `Image` objects. `warmup` calls the game's own loader during idle time for relative preview paths after checking `DrawImageCache.has`/`cache.get`; the game owns fetch, decode, storage and hourly/30-minute purge. |

## Dependencies and boundaries

- Modules depend only on their `ctx` and shared helpers (`src/shared/constants.js`, the read-only queue reader `src/shared/server-queue.js` used by runtime and networking, and `ctx.caches` supplied by the cache manager); the `warmup` module composes the image-warm controller from `src/optimisations/images/`; no module imports another optimisation module.
- Cross-module coordination is only through shared targets/priority ownership above, the registry/diagnostics and the core hook manager.
- Diagnostics never throws into game paths; module failures are isolated; base-game errors propagate unchanged.
- Source facts and addon contracts are maintained in `docs/INTEGRATION-CONTRACT.md`; v1.4 design decisions, cache-manager/warmup contract and verification in `docs/V14-CONTRACT.md`; v1.3 design decisions and verified menu targets in `docs/V13-CONTRACT.md`; v1.2 design decisions in `docs/V12-CONTRACT.md`; v1.1 design decisions in `docs/V11-CONTRACT.md` (historical design record). Live R135 smoke testing found the dual `MainCanvas` object issue fixed in `rendering-text`. Live R135 menu measurements are recorded in `benchmarks/v1.3-live-results.md` and `benchmarks/v1.4-live-results.md`.
