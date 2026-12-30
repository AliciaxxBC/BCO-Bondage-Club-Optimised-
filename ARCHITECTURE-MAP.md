# BCO Architecture Map (v1.5.0)

This is the compact map of how the pieces connect. The maintained detailed description is [`AI/ARCHITECTURE.md`](AI/ARCHITECTURE.md); module optimisations and invalidation are in [`AI/OPTIMISATION-MAP.md`](AI/OPTIMISATION-MAP.md), and the module/context contract is in [`docs/INTEGRATION-CONTRACT.md`](docs/INTEGRATION-CONTRACT.md).

BCO is one Violentmonkey userscript that registers one Mod SDK mod (`BCO`) and starts nine small modules. Live version, commit, counts and hashes are in [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md).

## High-level diagram

```mermaid
flowchart TD
  VM["Violentmonkey (@match R*/BondageClub/*)"] --> Entry["src/entry/userscript.js"]
  Entry --> Bootstrap["startBco (src/core/bootstrap.js)"]

  Bootstrap --> Lifecycle["waitForGame (src/core/lifecycle.js)"]
  Bootstrap --> Sdk["src/core/sdk.js -> window.bcModSdk v1.2.0"]
  Bootstrap --> CacheMgr["src/shared/cache-manager.js (ctx.caches)"]
  Bootstrap --> Compat["src/shared/addon-compat.js (ctx.compat)"]
  Bootstrap --> Registry["src/core/registry.js (contexts)"]
  Bootstrap --> Diagn["src/core/diagnostics.js"]
  Bootstrap --> Public["window.BCO (frozen)"]

  Registry --> HookMgr["src/core/hooks.js (HOOK_POLICIES, one owner/target)"]
  HookMgr --> GameSdk["official Mod SDK hooks"]
  Registry --> Public
  Registry --> CacheMgr
  Registry --> Compat
  Registry --> Mods["9 production modules"]

  Mods --> Chat["chat-retention"] --> T1["ChatRoomAppendChat(-10000), ChatRoomMessageGetById, ChatRoomScrollToReplyID, ChatRoomClearAllElements + click capture"]
  Mods --> Mem["memory"] --> T2["ChatRoomLeave(-100)"]
  Mods --> Rend["rendering"] --> T3["ChatRoomChatInputChangeHandler"]
  Mods --> RendText["rendering-text"] --> T4["fragmentText, GetWrapTextSize"]
  Mods --> Runtime["runtime"] --> T5["ServerSendQueueProcess(-10000)"]
  Mods --> Net["networking"] --> T6["ServerSend, ChatRoomMessage, ServerConnect/Disconnect/Reconnecting"]
  Mods --> Menu["menu-cache"] --> T7["AssetGetAllAppearanceForCharacter, DialogInventorySort, InventoryReplaceAppearance"]
  Mods --> Preload["menu-preload"] --> T8["11 TextPrefetch/TextPrefetchFile targets (no hooks)"]
  Mods --> Warmup["warmup"] --> T9["DialogInventoryBuild (observational) -> image-warm controller -> warmup-scheduler -> DrawGetImage"]
```

## Startup and lifecycle

1. `src/entry/userscript.js` imports the nine production module arrays and calls `startBco({ modules })`.
2. Bootstrap checks duplicate load (`__BCO_LOADED__`), resolves `window.bcModSdk` v1.2.0 (`apiVersion === 1`), waits for core game functions, registers mod `BCO` once with `registerMod` (never `allowReplace`).
3. Core creates diagnostics, cache manager, addon compatibility gate and hook manager, then creates the registry with `{ win, api, diagnostics, hookManager, now, caches, compat }`. Modules init in fixed order: `chat-retention`, `memory`, `rendering`, `rendering-text`, `runtime`, `networking`, `menu-cache`, `menu-preload`, `warmup`.
4. `ctx.hook` checks the target exists, registers through `api.hookFunction` only, isolates callback errors and lets base errors propagate. Missing targets are skipped. One owner per target is enforced by `HOOK_POLICIES`.
5. Active modules' `publicApi` functions merge into frozen `window.BCO` (`version`, live `status`, `dispose()`, `getDiagnostics()`). Startup logs one line: `[BCO] v1.5.0 active: 9/9 modules.`
6. `BCO.dispose()` disposes modules (reverse order), runs cleanups, removes hooks, disposes cache manager and compat gate, calls `api.unload()`, clears `__BCO_LOADED__`. `memory` clears game memo caches and room-scoped BCO caches only after a real room leave (`ChatRoomData == null`).

## Core and shared files

| File | Role |
| --- | --- |
| `src/core/bootstrap.js` | Startup flow, public handle, creates/disposes cache manager + compat gate, diagnostics includes `caches` and `compat` snapshots |
| `src/core/sdk.js` | Resolve/validate Mod SDK, single registration/unload |
| `src/core/lifecycle.js` | Bounded startup wait with cleanup |
| `src/core/hooks.js` | `HOOK_POLICIES`, conflict rejection, error-isolated hooks, metadata for diagnostics |
| `src/core/registry.js` | Module validation, init/dispose isolation, stats snapshots, `ctx` creation (including `compat`) |
| `src/core/diagnostics.js` | Bounded counters/states and event ring |
| `src/shared/constants.js` | Version and all limits |
| `src/shared/cache-manager.js` | Soft-budget cache accounting, eviction, room clear, snapshots |
| `src/shared/addon-compat.js` | Lazy compatibility gate over `getPatchingInfo()` (2 s refresh, conservative fallback) |
| `src/shared/warmup-scheduler.js` | One-handle idle scheduler: interaction quiet pause, busy deferral, genuine-idle budget, timeout callbacks deferred without work, task stats |
| `src/shared/server-queue.js` | Read-only queue reader for runtime/networking |

## Modules and hooks (9 modules, 18 hooks)

| Module | Source | Hooks (priority) | Non-hook resources |
| --- | --- | --- | --- |
| `chat-retention` | `src/optimisations/chat/` | `ChatRoomAppendChat` (-10000), `ChatRoomMessageGetById` (0), `ChatRoomScrollToReplyID` (0), `ChatRoomClearAllElements` (0) | One passive click capture listener; one optional 6 s restore timeout; separator WeakMap |
| `memory` | `src/optimisations/memory/` | `ChatRoomLeave` (-100) | Game memo-cache cleanup after real room leave; room-scoped cache clear |
| `rendering` | `src/optimisations/rendering/` | `ChatRoomChatInputChangeHandler` (0) | One pending rAF handle |
| `rendering-text` | `src/optimisations/rendering/text-wrap.js` | `fragmentText` (0), `GetWrapTextSize` (0) | Two 2,048-entry caches; compat-gated; ids `rendering-text.wrap`, `rendering-text.wrapSize` |
| `runtime` | `src/optimisations/runtime/server-queue.js` | `ServerSendQueueProcess` (-10000) | Empty-queue skip; compat-gated |
| `networking` | `src/optimisations/networking/` | `ServerSend`, `ChatRoomMessage`, `ServerConnect`, `ServerDisconnect`, `ServerReconnecting` (0) | 32-entry pending list with lazy TTL for emitted entries |
| `menu-cache` | `src/optimisations/menus/` | `AssetGetAllAppearanceForCharacter`, `DialogInventorySort`, `InventoryReplaceAppearance` (0) | 16-entry LRU (`scope: room`), WeakMap snapshots (`scope: session`), one bound collator; all compat-gated |
| `menu-preload` | `src/optimisations/preload/` | None | Fixed 11-entry prefetch queue, one idle/timeout handle |
| `warmup` | `src/optimisations/warmup/` + `src/optimisations/images/` | `DialogInventoryBuild` (0, observational) | `createImageWarmController` + one `createWarmupScheduler`; incremental selection/warming; manager id `image-warm.images` (`scope: room`) |

Six fast-path hooks (`fragmentText`, `GetWrapTextSize`, `ServerSendQueueProcess`, `AssetGetAllAppearanceForCharacter`, `DialogInventorySort`, `InventoryReplaceAppearance`) call `ctx.compat.isTargetExclusive(target)` before skipping `next(args)`. When an external addon hook or patch exists (or metadata is unavailable), BCO delegates `next(args)` once. Non-fast-path hooks always call `next(args)`.

## v1.5 appearance equip flow

R135 Appearance equip click runs `InventoryAllow` → `InventoryDisallow` (`InventoryReplaceAppearance`, `CharacterLoadEffect`, `PoseRefresh`) → `CharacterAppearanceSetItem` → `CharacterRefresh` → `DialogInventoryBuild` → `AppearancePreviewBuild` → `AppearanceMenuBuild`.

```
DialogInventoryBuild hook (warmup, priority 0)
  next(args) -> base builds/sorts DialogInventory; result returned unchanged
  on Character/Appearance only: requestSelection({ C, items, focusGroup })  (O(1), schedules one idle handle)

warm-up scheduler
  waits for quiet input window (WARMUP_INTERACTION_QUIET_MS), not busy, genuine idle only (timeout callbacks deferred, no timer slices)
  slice budget <= WARMUP_TASK_BUDGET_MS (4 ms target)
  selection slices: up to WARMUP_SELECT_BATCH_ITEMS (8, adaptive 1..8) preview candidates, max 27 per build
  warming slices: one URL via win.DrawGetImage / DrawImageCache.get; await entry.loaded() Promise or retry fallback
  timeout -> timedOut, URL stays tracked (never re-requested); context/group/room/dispose cancels stale work
```

Selection, hidden-item checks, preview-path calls, enqueue and image requests never run synchronously in the hook. Only the game's image cache is used (no `Image`/`.decode()`/delete/clear/unload).

## Where to read more

- Rules and commands: [`AGENTS.md`](AGENTS.md)
- Architecture details and disposal: [`AI/ARCHITECTURE.md`](AI/ARCHITECTURE.md)
- Module map, invalidation and tests: [`AI/OPTIMISATION-MAP.md`](AI/OPTIMISATION-MAP.md)
- Compatibility matrix: [`AI/HOOK-COMPATIBILITY.md`](AI/HOOK-COMPATIBILITY.md)
- Performance/cache/design decisions: [`AI/PERFORMANCE-RULES.md`](AI/PERFORMANCE-RULES.md), [`AI/DECISIONS/README.md`](AI/DECISIONS/README.md)
- v1.5 design record: [`docs/V15-CONTRACT.md`](docs/V15-CONTRACT.md); module API: [`docs/INTEGRATION-CONTRACT.md`](docs/INTEGRATION-CONTRACT.md)
