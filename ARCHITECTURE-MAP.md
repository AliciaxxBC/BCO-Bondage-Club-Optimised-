# BCO Architecture Map (v1.8.0)

This is the compact map of how the pieces connect. The maintained detailed description is [`AI/ARCHITECTURE.md`](AI/ARCHITECTURE.md); module optimisations and invalidation are in [`AI/OPTIMISATION-MAP.md`](AI/OPTIMISATION-MAP.md), and the module/context contract is in [`docs/INTEGRATION-CONTRACT.md`](docs/INTEGRATION-CONTRACT.md). Live version, commit, counts and hashes are in [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md).

BCO is one Violentmonkey userscript that registers one Mod SDK mod (`BCO`) and starts seven small modules. v1.8.0 is a clean rebuild: the unused preview-warm-up experiment, its tests, limits and cache categories are deleted; production shape is unchanged at 7 modules / 18 SDK hooks / 8 gated skip fast paths.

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
  Registry --> Mods["7 production modules"]

  Mods --> Chat["chat-retention"] --> T1["ChatRoomAppendChat(-10000), ChatRoomMessageGetById, ChatRoomScrollToReplyID, ChatRoomClearAllElements + reply-indicator click capture"]
  Mods --> Mem["memory"] --> T2["ChatRoomLeave(-100)"]
  Mods --> RendText["rendering-text"] --> T4["fragmentText, GetWrapTextSize"]
  Mods --> Runtime["runtime"] --> T5["ServerSendQueueProcess(-10000)"]
  Mods --> Net["networking"] --> T6["ServerSend, ChatRoomMessage, ServerConnect/Disconnect/Reconnecting"]
  Mods --> Menu["menu-cache"] --> T7["AssetGetAllAppearanceForCharacter, DialogInventorySort, InventoryReplaceAppearance, CharacterLoadEffect, PoseRefresh (helper cache)"]
  Mods --> Preload["menu-preload"] --> T8["11 TextPrefetch/TextPrefetchFile targets (no hooks)"]
```

There is no `warmup` module, no `DialogInventoryBuild` hook, no preview-image warming, no image-warm cache provider and no warm-up input listeners/idle callbacks. The v1.6.0 `rendering` input module was removed in v1.6.1, so there is no `ChatRoomChatInputChangeHandler` hook and R135 chat input runs synchronously.

## Startup and lifecycle

1. `src/entry/userscript.js` imports the seven production module arrays and calls `startBco({ modules })`.
2. Bootstrap checks duplicate load (`__BCO_LOADED__`), resolves `window.bcModSdk` v1.2.0 (`apiVersion === 1`), waits for core game functions, registers mod `BCO` once with `registerMod` (never `allowReplace`).
3. Core creates diagnostics, cache manager, addon compatibility gate and hook manager (`lightHooks: true` in production), then creates the registry with `{ win, api, diagnostics, hookManager, now, caches, compat }`. Modules init in fixed order: `chat-retention`, `memory`, `rendering-text`, `runtime`, `networking`, `menu-cache`, `menu-preload`.
4. `ctx.hook` checks the target exists, registers through `api.hookFunction` only and lets base/addon errors propagate. Production uses the light hook adapter: each callback isolates its own BCO work errors and calls `next(args)` once or takes a compat-gated fast path; the default defensive adapter (central isolation/disable/report) remains for generic callbacks/tests. Missing targets are skipped. One owner per target is enforced by `HOOK_POLICIES` (18 hooks; no `DialogInventoryBuild` entry).
5. Active modules' `publicApi` functions merge into frozen `window.BCO` (`version`, live `status`, `dispose()`, `getDiagnostics()`). Startup logs one line: `[BCO] v1.8.0 active: 7/7 modules.`
6. `BCO.dispose()` disposes modules (reverse order), runs cleanups, removes hooks, disposes cache manager and compat gate, calls `api.unload()`, clears `__BCO_LOADED__`. `memory` clears game memo caches and room-scoped BCO caches only after a real room leave (`ChatRoomData == null`); in production `clearRoomScoped()` clears `menu-cache.appearance`; session caches including `menu-cache.helperDerived` stay.

## Core and shared files

| File | Role |
| --- | --- |
| `src/core/bootstrap.js` | Startup flow, public handle, creates/disposes cache manager + compat gate, diagnostics includes `caches` and `compat` snapshots |
| `src/core/sdk.js` | Resolve/validate Mod SDK, single registration/unload |
| `src/core/lifecycle.js` | Bounded startup wait with cleanup |
| `src/core/hooks.js` | `HOOK_POLICIES`, conflict rejection, defensive/light hook adapters, metadata for diagnostics |
| `src/core/registry.js` | Module validation, init/dispose isolation, stats snapshots, `ctx` creation (including `compat`) |
| `src/core/diagnostics.js` | Bounded counters/states and event ring; single-lookup counter and budget-first note fast paths (v1.8.0) |
| `src/shared/constants.js` | Version and all limits |
| `src/shared/cache-manager.js` | Soft-budget cache accounting, eviction, room clear, snapshots; categories `menu`, `appearance`, `text` |
| `src/shared/addon-compat.js` | Lazy compatibility gate over `getPatchingInfo()` (2 s refresh, conservative fallback); inline clock read (v1.8.0) |
| `src/shared/server-queue.js` | Read-only queue reader for runtime/networking; prefers lexical `ServerSendRateLimitQueue`, window property fallback only |

## Modules and hooks (7 modules, 18 hooks)

| Module | Source | Hooks (priority) | Non-hook resources |
| --- | --- | --- | --- |
| `chat-retention` | `src/optimisations/chat/` | `ChatRoomAppendChat` (-10000, post-append batched prune), `ChatRoomMessageGetById` (0), `ChatRoomScrollToReplyID` (0), `ChatRoomClearAllElements` (0) | One passive click capture listener; one optional 6 s restore timeout; separator WeakMap |
| `memory` | `src/optimisations/memory/` | `ChatRoomLeave` (-100) | Game memo-cache cleanup after real room leave; room-scoped cache clear; normal-leave `Online-*` retention bounded at 128 |
| `rendering-text` | `src/optimisations/rendering/text-wrap.js` | `fragmentText` (0), `GetWrapTextSize` (0) | Two 2,048-entry caches; compat-gated; ids `rendering-text.wrap`, `rendering-text.wrapSize`; accounting syncs on size/bytes change (v1.8.0) |
| `runtime` | `src/optimisations/runtime/server-queue.js` | `ServerSendQueueProcess` (-10000) | Empty-queue skip; compat-gated; cached lexical queue read first (v1.8.0) |
| `networking` | `src/optimisations/networking/` | `ServerSend`, `ChatRoomMessage`, `ServerConnect`, `ServerDisconnect`, `ServerReconnecting` (0) | 32-entry pending list with lazy TTL for emitted entries and stale queued entries (readable queue only); reentrant disconnect guard and bounded reason/close notes; echo monitor skips reads when pending is empty; v1.8.0 trims note/eviction/chat-only tracker cost |
| `menu-cache` | `src/optimisations/menus/` | `AssetGetAllAppearanceForCharacter`, `DialogInventorySort`, `InventoryReplaceAppearance`, `CharacterLoadEffect`, `PoseRefresh` (0) | 16-entry LRU (`scope: room`), WeakMap helper snapshots (`scope: session`), one bound collator, helper derived-state snapshot (`menu-cache.helperDerived`, `scope: session`; BodyHands hits replay the legacy delete), cached Asset membership Set; all compat-gated |
| `menu-preload` | `src/optimisations/preload/` | None | Fixed 11-entry prefetch queue, one idle/timeout handle |

Eight hooks can skip `next(args)`: `fragmentText`, `GetWrapTextSize`, `ServerSendQueueProcess`, `AssetGetAllAppearanceForCharacter`, `DialogInventorySort`, `InventoryReplaceAppearance`, `CharacterLoadEffect` and `PoseRefresh`. Each calls `ctx.compat.isTargetExclusive(target)` first. When an external addon hook or patch exists (or metadata is unavailable), BCO delegates `next(args)` once. All other hooks always call `next(args)`. `ChatRoomChatInputChangeHandler` has no BCO hook since v1.6.1; R135 runs it synchronously for every input event.

## Appearance equip flow

R135 Appearance equip click runs `InventoryAllow` → `InventoryDisallow` (`InventoryReplaceAppearance`, `CharacterLoadEffect`, `PoseRefresh`) → `CharacterAppearanceSetItem` → `CharacterRefresh` → `DialogInventoryBuild` → `AppearancePreviewBuild` → `AppearanceMenuBuild`.

BCO does **not** hook `DialogInventoryBuild`. The base game builds the dialog and calls `DialogInventorySort`, which is a gated BCO fast path. No preview path lookup, hidden-item check, image request, idle callback or input listener runs from BCO on this path. `InventoryReplaceAppearance` keeps its narrow `InventoryAllow` helper snapshot, `CharacterLoadEffect` and `PoseRefresh` reuse that shared helper's derived state only when every input still matches, and the appearance-map cache returns fresh Map/arrays on hits. `CharacterRefresh` is not hooked or skipped. Helper cache details: [`docs/V17-CONTRACT.md`](docs/V17-CONTRACT.md); rebuild record: [`docs/V18-CONTRACT.md`](docs/V18-CONTRACT.md).

Background preview loads through R135 `ImageCache` can mark characters wearing the asset `MustDraw = true` (`ImageCache._refreshCharactersForImage`). That redraw cost is why preview warm-up is absent and must not be re-added.

## Where to read more

- Rules and commands: [`AGENTS.md`](AGENTS.md)
- Architecture details and disposal: [`AI/ARCHITECTURE.md`](AI/ARCHITECTURE.md)
- Module map, invalidation and tests: [`AI/OPTIMISATION-MAP.md`](AI/OPTIMISATION-MAP.md)
- Compatibility matrix: [`AI/HOOK-COMPATIBILITY.md`](AI/HOOK-COMPATIBILITY.md)
- Performance/cache/design decisions: [`AI/PERFORMANCE-RULES.md`](AI/PERFORMANCE-RULES.md), [`AI/DECISIONS/README.md`](AI/DECISIONS/README.md)
- Current design records: [`docs/V18-CONTRACT.md`](docs/V18-CONTRACT.md) (v1.8.0 rebuild), [`docs/V17-CONTRACT.md`](docs/V17-CONTRACT.md) (helper cache), [`docs/V16-CONTRACT.md`](docs/V16-CONTRACT.md) (chat); module API: [`docs/INTEGRATION-CONTRACT.md`](docs/INTEGRATION-CONTRACT.md)
