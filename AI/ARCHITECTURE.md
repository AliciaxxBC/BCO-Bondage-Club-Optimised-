# BCO Architecture

This is the maintained architecture map. Source, `package.json` and the built artifact win over this file. Live values (version, commit, counts, hashes) live in [`CURRENT-STATE.md`](CURRENT-STATE.md).

## Entry and startup

`src/entry/userscript.js` imports the nine production modules from `src/optimisations/*/index.js` in a fixed order and calls `startBco({ modules })` from `src/core/bootstrap.js`.

Production order: `chat-retention`, `memory`, `rendering`, `rendering-text`, `runtime`, `networking`, `menu-cache`, `menu-preload`, `warmup`.

Bootstrap flow:

1. Resolve the game window; stop on duplicate `__BCO_LOADED__`.
2. Resolve official `window.bcModSdk` v1.2.0 (`apiVersion === 1`). Missing SDK: one warning, status `skipped`.
3. `waitForGame` waits for the game's core chat functions with DOM events and one bounded retry timer.
4. Register the single `BCO` mod with `registerMod` (never `allowReplace`).
5. Create diagnostics, the cache manager (`src/shared/cache-manager.js`), the addon compatibility gate (`src/shared/addon-compat.js`) and the hook manager (`src/core/hooks.js`).
6. Create the registry (`src/core/registry.js`), register modules, call `initAll()`.
7. Expose frozen `window.BCO` (`version`, live `status`, `dispose()`, `getDiagnostics()`, active-module `publicApi`).
8. Log one startup line.

`ctx` passed to each module:

```js
{ win, api, caches, compat, hook(target, priority, callback), onDispose(fn), diagnostics, now }
```

`ctx.hook` checks the target exists, registers through `api.hookFunction`, isolates callback errors (disables that hook, base still runs) and lets base errors propagate. Missing targets are skipped. Unit tests use fake `ctx`; unit tests never import `src/core/`.

## Core files (`src/core/`, lead-owned)

| File | Responsibility |
| --- | --- |
| `src/core/bootstrap.js` | Startup flow, compat gate and cache manager creation/disposal, public handle, `getDiagnostics()` including `caches` and `compat` snapshots |
| `src/core/sdk.js` | Resolve/validate Mod SDK, single registration/unload |
| `src/core/lifecycle.js` | Startup readiness wait with bounded cleanup |
| `src/core/hooks.js` | `HOOK_POLICIES`, one owner per target, conflict rejection, hook wrapping, removal, diagnostics metadata |
| `src/core/registry.js` | Module validation, isolated init/dispose, stats snapshots, active-module `publicApi` merge, context creation |
| `src/core/diagnostics.js` | Bounded counters/states and event ring |

Shared services (`src/shared/`):

| File | Responsibility |
| --- | --- |
| `src/shared/constants.js` | Version and all limits (`BCO_LIMITS`); no duplicate limits elsewhere |
| `src/shared/cache-manager.js` | Soft-budget cache accounting, provider registration, priority/recency eviction, room-scope clearing, snapshots |
| `src/shared/addon-compat.js` | Lazy, throttled `getPatchingInfo()` gate; `isTargetExclusive`, `hasExternalHooks`, `refresh`, `snapshot`, `dispose` |
| `src/shared/warmup-scheduler.js` | One-handle bounded idle scheduler: interaction quiet pause, busy deferral, genuine-idle budget, timeout callbacks deferred without work, stats |
| `src/shared/server-queue.js` | Read-only queue reader shared by runtime and networking |

## Modules, hooks and resources

| Module | Source folder | Hooks (priority) | Non-hook resources |
| --- | --- | --- | --- |
| `chat-retention` | `src/optimisations/chat/` | `ChatRoomAppendChat` (-10000), `ChatRoomMessageGetById` (0), `ChatRoomScrollToReplyID` (0), `ChatRoomClearAllElements` (0) | One passive document click capture listener; one optional 6 s restore timeout; WeakMap separator controls |
| `memory` | `src/optimisations/memory/` | `ChatRoomLeave` (-100) | Clears game memo caches and room-scoped BCO caches after base leave when `ChatRoomData == null` |
| `rendering` | `src/optimisations/rendering/` | `ChatRoomChatInputChangeHandler` (0) | One pending rAF handle |
| `rendering-text` | `src/optimisations/rendering/text-wrap.js` | `fragmentText` (0), `GetWrapTextSize` (0) | Two bounded nested-Map caches (2,048 entries each), cache-manager ids `rendering-text.wrap` and `rendering-text.wrapSize` |
| `runtime` | `src/optimisations/runtime/` | `ServerSendQueueProcess` (-10000) | None |
| `networking` | `src/optimisations/networking/` | `ServerSend` (0), `ChatRoomMessage` (0), `ServerConnect` (0), `ServerDisconnect` (0), `ServerReconnecting` (0) | Bounded 32-entry pending chat list with lazy TTL for emitted entries |
| `menu-cache` | `src/optimisations/menus/` | `AssetGetAllAppearanceForCharacter` (0), `DialogInventorySort` (0), `InventoryReplaceAppearance` (0) | 16-entry LRU appearance map (`scope: room`), WeakMap helper snapshots (`scope: session`), one reused collator |
| `menu-preload` | `src/optimisations/preload/` | None | Fixed 11-entry prefetch queue, one idle/timeout handle |
| `warmup` | `src/optimisations/warmup/` + `src/optimisations/images/` | `DialogInventoryBuild` (0, observational) | `createImageWarmController` + one `createWarmupScheduler`; incremental selection and warming; manager id `image-warm.images` (`scope: room`) |

Total: 9 modules, 18 SDK hooks. `src/core/hooks.js` owns the authoritative hook policy table.

### Fast-path compatibility gate

Six hooks may skip `next(args)`: `fragmentText` cache hit, `GetWrapTextSize` cache hit, `ServerSendQueueProcess` empty-queue skip, `AssetGetAllAppearanceForCharacter` cache hit, `DialogInventorySort` fast sort, `InventoryReplaceAppearance` helper fast path.

Each controller receives `ctx.compat`. Before skipping, it calls `compat.isTargetExclusive(target)`:

- true only when `bcModSdk.getPatchingInfo()` shows no external mod in `hookedByMods` and no external `patchedByMods`;
- missing SDK/metadata, malformed data or throw → false → delegate `next(args)` once;
- metadata is read lazily at most once per `ADDON_COMPAT_REFRESH_MS`; no timers or listeners;
- standalone unit tests without `compat` keep the old fast path.

All other hooks always call `next(args)` once. See [`HOOK-COMPATIBILITY.md`](HOOK-COMPATIBILITY.md).

## v1.5 appearance equip and warm-up flow

R135 Appearance equip click (`Screens/Character/Appearance/Appearance.js:1541-1563`) runs:

`InventoryAllow` → `InventoryDisallow` (`InventoryReplaceAppearance`, `CharacterLoadEffect`, `PoseRefresh`) → `CharacterAppearanceSetItem` → `CharacterRefresh` → `DialogInventoryBuild` → `AppearancePreviewBuild` → `AppearanceMenuBuild`.

```
DialogInventoryBuild hook (warmup, priority 0)
  -> next(args) (base builds DialogInventory; returns unchanged)
  -> on Character/Appearance only: controller.requestSelection({ C, items, focusGroup })
       O(1): stores request, calls scheduler.schedule(runSlice)
  -> returns base result

scheduler (one idle handle or retry timer, passive input listeners)
  -> quiet >= WARMUP_INTERACTION_QUIET_MS, not ScreenIsLoading/hidden, genuine idle only (didTimeout deferred, no timer slices)
  -> runSlice(budget <= WARMUP_TASK_BUDGET_MS)
       -> selection slices: inspect up to WARMUP_SELECT_BATCH_ITEMS candidates (adaptive 1..8)
       -> one preview URL per warming slice through win.DrawGetImage / DrawImageCache.get
       -> await entry.loaded() Promise (event-driven) or one retry timer fallback
       -> single IMAGE_WARM_AWAIT_TIMEOUT_MS timeout marks timedOut, URL stays tracked
```

No preview path, hidden check, URL build, enqueue or image request runs synchronously in the hook. A new build request supersedes unfinished selection; a changed focus group drops queued URLs; screen/context/inventory changes cancel stale work; room leave clears BCO state; dispose cancels handles, listeners and promises. The game's own image cache owns fetch, decode, storage and purge.

## Lifecycle and disposal

`BCO.dispose()`: registry disposes modules in reverse order, runs `onDispose` cleanups, removes hooks, disposes cache manager, disposes compat gate, calls `api.unload()`, clears `__BCO_LOADED__`, marks status `disposed`. Warm-up scheduler removes passive listeners and cancels its handle; timer handles and await tokens are cleared; shared game caches are never touched.

`memory` on real room leave (`ChatRoomData == null`): clears R135 memo caches (`DrawingGetTextSize`, `RectFitIntoRect`, `ExtendedItemRequirementCheckMessageMemo` when safe) and calls `cacheManager.clearRoomScoped()` (clears `menu-cache.appearance` and `image-warm.images` only). Session caches and game caches stay.

## Cache manager

`createCacheManager({ win, now, budgetBytes, categoryBudgets, evictTargetRatio })` registers providers with `{ id, category, priority, scope, getStats, trimTo, clear }` and returns a handle with `report(bytes, entries?)` and `unregister()`. Categories: `menu`, `appearance`, `text`, `images`, `warmup`. It owns no data. Totals are rough estimates; eviction runs only over budget, lowest priority then oldest report then largest, down to 90% of budget. `BCO.getDiagnostics().caches` exposes the snapshot; `compat` exposes `{ available, checkedAt, externalTargets }`.

## Adding a module

Add to an existing owner module if it shares a target. Otherwise: create the module object, export its array from the area `index.js`, wire it in `src/entry/userscript.js`, add constants to `src/shared/constants.js`, add `HOOK_POLICIES` entry if it hooks a new target, add fake-ctx unit tests, add simulator integration tests only for verified R135 behaviour, update [`OPTIMISATION-MAP.md`](OPTIMISATION-MAP.md), [`../docs/INTEGRATION-CONTRACT.md`](../docs/INTEGRATION-CONTRACT.md) and `AGENTS.md` if ownership changes. Run `npm run check` and affected benchmarks.
