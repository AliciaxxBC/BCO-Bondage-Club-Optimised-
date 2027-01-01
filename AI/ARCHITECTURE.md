# BCO Architecture

This is the maintained architecture map. Source, `package.json` and the built artifact win over this file. Live values (version, commit, counts, hashes) live in [`CURRENT-STATE.md`](CURRENT-STATE.md).

## Entry and startup

`src/entry/userscript.js` imports the **seven** production modules from `src/optimisations/*/index.js` in a fixed order and calls `startBco({ modules })` from `src/core/bootstrap.js`.

Production order: `chat-retention`, `memory`, `rendering-text`, `runtime`, `networking`, `menu-cache`, `menu-preload`. The v1.6.0 `rendering` input module was removed in v1.6.1.

The `warmup` module (`src/optimisations/warmup/`, `src/optimisations/images/`, `src/shared/warmup-scheduler.js`) is **not imported or registered** since v1.5.1. Its source and unit tests remain as an optional, disabled experiment. Importing it would add one module and one `DialogInventoryBuild` hook.

Bootstrap flow:

1. Resolve the game window; stop on duplicate `__BCO_LOADED__`.
2. Resolve official `window.bcModSdk` v1.2.0 (`apiVersion === 1`). Missing SDK: one warning, status `skipped`.
3. `waitForGame` waits for the game's core chat functions with DOM events and one bounded retry timer.
4. Register the single `BCO` mod with `registerMod` (never `allowReplace`).
5. Create diagnostics, the cache manager (`src/shared/cache-manager.js`), the addon compatibility gate (`src/shared/addon-compat.js`) and the hook manager (`src/core/hooks.js`, with `lightHooks: true` in production).
6. Create the registry (`src/core/registry.js`), register modules, call `initAll()`.
7. Expose frozen `window.BCO` (`version`, live `status`, `dispose()`, `getDiagnostics()`, active-module `publicApi`).
8. Log one startup line.

`ctx` passed to each module:

```js
{ win, api, caches, compat, hook(target, priority, callback), onDispose(fn), diagnostics, now }
```

`ctx.hook` checks the target exists, registers through `api.hookFunction` and lets base/addon errors propagate. Production uses the light hook adapter (`lightHooks: true`): each audited module callback isolates its own BCO work errors, calls `next(args)` once or takes a guarded fast path, keeps `this`/arguments/return values, and lets base/addon exceptions propagate. The default defensive adapter (isolates callback errors, disables that hook, base still runs) remains for generic callbacks and tests. Missing targets are skipped. Unit tests use fake `ctx`; unit tests never import `src/core/`.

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
| `src/shared/addon-compat.js` | Lazy, throttled `getPatchingInfo()` gate; `isTargetExclusive`, `hasExternalHooks`, `refresh`, `snapshot`, `dispose`; shared `targetIsExclusive` helper |
| `src/shared/warmup-scheduler.js` | Optional disabled experiment: one-handle bounded idle scheduler with interaction quiet pause, busy deferral, genuine-idle budget, timeout callbacks deferred without work, stats |
| `src/shared/server-queue.js` | Read-only queue reader shared by runtime and networking |

## Modules, hooks and resources

| Module | Source folder | Hooks (priority) | Non-hook resources |
| --- | --- | --- | --- |
| `chat-retention` | `src/optimisations/chat/` | `ChatRoomAppendChat` (-10000, prune after base append), `ChatRoomMessageGetById` (0), `ChatRoomScrollToReplyID` (0), `ChatRoomClearAllElements` (0) | One passive click capture listener scoped to `#chat-room-reply-indicator` once the chat UI exists (temporary document capture before that); one optional 6 s restore timeout; WeakMap separator controls |
| `memory` | `src/optimisations/memory/` | `ChatRoomLeave` (-100) | Clears game memo caches and room-scoped BCO caches after base leave when `ChatRoomData == null` |
| `rendering-text` | `src/optimisations/rendering/text-wrap.js` | `fragmentText` (0), `GetWrapTextSize` (0) | Two bounded nested-Map caches (2,048 entries each), cache-manager ids `rendering-text.wrap` and `rendering-text.wrapSize` |
| `runtime` | `src/optimisations/runtime/` | `ServerSendQueueProcess` (-10000) | None |
| `networking` | `src/optimisations/networking/` | `ServerSend` (0), `ChatRoomMessage` (0), `ServerConnect` (0), `ServerDisconnect` (0), `ServerReconnecting` (0) | Bounded 32-entry pending chat list with lazy TTL for emitted entries |
| `menu-cache` | `src/optimisations/menus/` | `AssetGetAllAppearanceForCharacter` (0), `DialogInventorySort` (0), `InventoryReplaceAppearance` (0), `CharacterLoadEffect` (0), `PoseRefresh` (0) | 16-entry LRU appearance map (`scope: room`), WeakMap helper snapshots (`scope: session`), one reused collator, helper derived-state snapshot (`menu-cache.helperDerived`, `scope: session`) |
| `menu-preload` | `src/optimisations/preload/` | None | Fixed 11-entry prefetch queue, one idle/timeout handle |

Total in production: **7 modules, 18 SDK hooks**. `src/core/hooks.js` owns the authoritative policy table; it also retains a policy entry for the optional disabled `DialogInventoryBuild` warm-up hook. `ChatRoomChatInputChangeHandler` is not hooked since v1.6.1; R135 runs its synchronous handler directly.

### Fast-path compatibility gate

Eight hooks may skip `next(args)`: `fragmentText` cache hit, `GetWrapTextSize` cache hit, `ServerSendQueueProcess` empty-queue skip, `AssetGetAllAppearanceForCharacter` cache hit, `DialogInventorySort` fast sort, `InventoryReplaceAppearance` helper fast path, `CharacterLoadEffect` helper snapshot hit, and `PoseRefresh` helper snapshot hit.

Each controller receives `ctx.compat`. Before skipping, it calls `compat.isTargetExclusive(target)`:

- true only when `bcModSdk.getPatchingInfo()` shows no external mod in `hookedByMods` and no external `patchedByMods`;
- missing SDK/metadata, malformed data or throw → false → delegate `next(args)` once;
- metadata is read lazily at most once per `ADDON_COMPAT_REFRESH_MS`; no timers or listeners;
- standalone unit tests without `compat` keep the old fast path.

All other hooks always call `next(args)` once. See [`HOOK-COMPATIBILITY.md`](HOOK-COMPATIBILITY.md).

## v1.6 chat retention (post-append batches, v1.6.1 lighter append)

R135 `ChatRoomAppendChat` reads scroll state before appending, so BCO calls `next(args)` first and prunes after the base append. Pruning triggers when unprotected excess reaches `CHAT_PRUNE_BATCH_MESSAGES` (25) and retires 25 oldest unprotected messages; the active log holds 50–74 messages and is exactly 50 at batch boundaries. Collapsed sections remain protected and never counted. If the append uncollapses the active separator, that append's temporary excess is kept and the next append trims it. v1.6.1 skips the duplicate active-separator DOM collapse check only when the cached leading separator is proven expanded (`aria-expanded === 'true'`) and is the active separator; every other shape still reads the active separator and checks collapse. Ordinary appends avoid redundant lookups and DOM work. See [`../docs/V16-CONTRACT.md`](../docs/V16-CONTRACT.md).

## Appearance equip flow (no production warm-up)

R135 Appearance equip click (`Screens/Character/Appearance/Appearance.js:1541-1563`) runs:

`InventoryAllow` → `InventoryDisallow` (`InventoryReplaceAppearance`, `CharacterLoadEffect`, `PoseRefresh`) → `CharacterAppearanceSetItem` → `CharacterRefresh` → `DialogInventoryBuild` → `AppearancePreviewBuild` → `AppearanceMenuBuild`.

BCO does **not** hook `DialogInventoryBuild`. That function runs the base game implementation, which calls `DialogInventorySort` (a gated BCO fast path); BCO schedules no preview selection, preview path lookup, hidden-item check, image request or idle callback from it or from input events. The only main-thread BCO work on the equip path is the narrow `InventoryReplaceAppearance` helper snapshot, the helper derived-state cache for `InventoryAllow` (`CharacterLoadEffect`/`PoseRefresh`), the reused-comparator sort and the single-pass appearance map cache. `CharacterRefresh` is required base work: BCO does not hook or duplicate it (one base call per ordinary item action in the v1.6.1 headless probe).

### Helper derived-state cache (v1.7.0)

R135 `InventoryDisallow` reuses one shared `CharacterLoadSimple("InventoryAllow")` helper and, after `InventoryReplaceAppearance`, calls `CharacterLoadEffect(helper)` and `PoseRefresh(helper)` for each prerequisite check. `src/optimisations/menus/helper-derived-cache.js` caches those two results only for that helper. A snapshot is stored only after a successful base call with clean inputs and is used only when every base input matches: helper appearance items/assets, effective effect/attribute arrays, `AllowActivePose`/`SetPose`, `ActivePose`, pose input validity, `PoseRecord` entries, the full `PoseFemale3DCG` category sequence and previous `PoseMapping` fallback values where the previous result depended on them. `CharacterLoadEffect` also preserves the non-player `_BlindLevel` reset; `PoseRefresh` delegates whenever current `PoseMapping.BodyHands` is truthy so the base legacy-key deletion side effect is kept. Hits assign fresh arrays/objects so caller mutation cannot poison snapshots. Both hooks delegate immediately for non-helper characters, are gated by `ctx.compat.isTargetExclusive(target)`, propagate base/addon errors and drop their snapshot on error or `clear()`/`dispose()`. The controller registers provider `menu-cache.helperDerived` (`appearance`, priority HOT/3, scope `session`); estimated bytes include the pose catalog. See [`../docs/V17-CONTRACT.md`](../docs/V17-CONTRACT.md).

### Optional disabled warm-up experiment

`src/optimisations/warmup/` still contains the v1.5.0 request-only hook, incremental idle selection, one-URL-per-slice controller and scheduler. It is not shipped. Background preview loads through the game's `ImageCache` mark characters wearing the loaded asset `MustDraw = true` (`ImageCache._refreshCharactersForImage`), which causes extra redraw work; v1.5.0's genuine-idle path therefore still added overhead versus v1.2. Do not import this module into production without new live interaction evidence and the mitigations in [`KNOWN-PITFALLS.md`](KNOWN-PITFALLS.md).

## Lifecycle and disposal

`BCO.dispose()`: registry disposes modules in reverse order, runs `onDispose` cleanups, removes hooks, disposes cache manager, disposes compat gate, calls `api.unload()`, clears `__BCO_LOADED__`, marks status `disposed`. No production module has warm-up listeners or idle handles. The optional scheduler removes passive listeners and cancels its handle if it were ever registered.

`memory` on real room leave (`ChatRoomData == null`): clears R135 memo caches (`DrawingGetTextSize`, `RectFitIntoRect`, `ExtendedItemRequirementCheckMessageMemo` when safe) and calls `cacheManager.clearRoomScoped()` (in production this clears `menu-cache.appearance`; `image-warm.images` would only exist if the optional warm-up module were registered). Session caches, including `menu-cache.helperDerived`, and game caches stay.

## Cache manager

`createCacheManager({ win, now, budgetBytes, categoryBudgets, evictTargetRatio })` registers providers with `{ id, category, priority, scope, getStats, trimTo, clear }` and returns a handle with `report(bytes, entries?)` and `unregister()`. Production providers in v1.7.0: `rendering-text.wrap`, `rendering-text.wrapSize`, `menu-cache.appearance`, `menu-cache.replaceAppearance` and `menu-cache.helperDerived`. Categories: `menu`, `appearance`, `text`, `images`, `warmup`. It owns no data. Totals are rough estimates; eviction runs only over budget, lowest priority then oldest report then largest, down to 90% of budget. `BCO.getDiagnostics().caches` exposes the snapshot; `compat` exposes `{ available, checkedAt, externalTargets }`.

## Adding a module

Add to an existing owner module if it shares a target. Otherwise: create the module object, export its array from the area `index.js`, wire it in `src/entry/userscript.js`, add constants to `src/shared/constants.js`, add `HOOK_POLICIES` entry if it hooks a new target, add fake-ctx unit tests, add simulator integration tests only for verified R135 behaviour, update [`OPTIMISATION-MAP.md`](OPTIMISATION-MAP.md), [`../docs/INTEGRATION-CONTRACT.md`](../docs/INTEGRATION-CONTRACT.md) and `AGENTS.md` if ownership changes. Run `npm run check` and affected benchmarks.
