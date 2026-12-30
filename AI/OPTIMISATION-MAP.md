# BCO Optimisation Map

What each module optimises, where the source evidence comes from, how invalidation works and which tests cover it. Source and `src/shared/constants.js` win over this table. Live benchmark figures are in [`CURRENT-STATE.md`](CURRENT-STATE.md) and `benchmarks/`.

| Area | Module | Target / resource | Optimisation | Invalidation / fallback | Main tests | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| Chat | `chat-retention` | `ChatRoomAppendChat` (-10000), `ChatRoomMessageGetById`, `ChatRoomScrollToReplyID`, `ChatRoomClearAllElements` | 50 active unprotected messages; 300-record ring archive; pure-log and separator caches; collapsed-section protection; lightweight archive nodes; temporary restored reply node | Shape/count/anchor mismatch → full scan; separator uncollapse; clear; room append; dispose | `tests/chat/`, `tests/integration/bco.integration.test.js`, `tests/integration/v12.integration.test.js`, `tests/memory/long-session.test.js` | R135 `ChatRoom*.js`; JSDOM + browser proxy |
| Memory | `memory` | `ChatRoomLeave` (-100) | Clear pure memo caches after real leave; `clearRoomScoped()` for BCO room caches; online cleanup via game function | Only when `ChatRoomData == null`; guarded function checks | `tests/memory/`, `tests/integration/` | R135 `ChatRoomLeave`; simulated counters |
| Rendering | `rendering` | `ChatRoomChatInputChangeHandler` (0) | Coalesce resize work to one rAF update; base still runs with preserved `this`/args | Latest event wins; cancel stale frame; dispose | `tests/rendering/` | R135 input handler; JSDOM |
| Rendering text | `rendering-text` | `fragmentText` (0), `GetWrapTextSize` (0) | Bounded 2,048-entry keyed caches (font/text/width[/maxLine]); nested Maps; fresh line array; cached final font | Any key component change; invalid input → base; base error propagates; dispose/clear; compat gate delegates | `tests/rendering/text-wrap.test.js`, `tests/integration/v15.integration.test.js` | R135 `Drawing.js`; Node synthetic + JSDOM |
| Runtime | `runtime` | `ServerSendQueueProcess` (-10000) | Skip base pump only when queue is readable and empty | Non-empty/unreadable/throw → `next(args)`; compat gate delegates when external hook exists | `tests/runtime/`, `tests/integration/v15.integration.test.js` | R135 `Server.js`/`Game.js`; queue model tests |
| Networking | `networking` | `ServerSend`, `ChatRoomMessage`, `ServerConnect`, `ServerDisconnect`, `ServerReconnecting` (all 0) | Observation-only counters; bounded 32-entry pending echo list; lazy 30 s TTL for emitted `MsgId`; lower monitor reads under backpressure | No protocol changes; emits no resends; missing target disables echo tracking; dispose clears | `tests/networking/`, `tests/integration/` | R135 `Server.js`, `ChatRoom.js`; JSDOM |
| Menus | `menu-cache` | `AssetGetAllAppearanceForCharacter` (0) | 16-entry LRU map cache; fresh Map and arrays on hit | Asset table identity/length, inventory signature, module/screen/chat space change → miss; compat gate; room leave/dispose clears | `tests/menus/appearance-map-cache.test.js`, `tests/memory/v14-cache-lifecycle.test.js` | R135 `Asset.js`; Node synthetic + headless R135 |
| Menus | `menu-cache` | `DialogInventorySort` (0) | Reused `Intl.Collator` numeric/base; pre-bound compare; in-place sort; returns undefined | Non-string `SortOrder`/bad list → base; compat gate; dispose | `tests/menus/inventory-sort.test.js`, `tests/menus/equip-flow.test.js` | R135 `Dialog.js`; equality checks live + synthetic |
| Menus | `menu-cache` | `InventoryReplaceAppearance` (0) | Narrow `InventoryAllow` helper fast path; single-pass validation of same refs/assets/normalized fields | Any ref/order/asset/field mismatch or options/helper change → base + fresh snapshot; compat gate; error propagates | `tests/menus/replace-appearance.test.js`, `tests/menus/equip-flow.test.js` | R135 `Inventory.js`; Node microbenchmark |
| Menus | `menu-preload` | 11 game text CSVs via `TextPrefetch`/`TextPrefetchFile` (no hook) | Earlier idle prefetch of verified menu/asset text CSVs after game load | Once per file; busy screen retry; missing function stops; dispose cancels | `tests/preload/`, `tests/memory/v13-preload-lifecycle.test.js` | R135 `TextPrefetch`; JSDOM + live R135 |
| Warm-up | `warmup` + `images/image-warm.js` | `DialogInventoryBuild` (0, observational); game `DrawGetImage` / `DrawImageCache.get` | Request-only hook; incremental idle selection (≤27/build); one URL per bounded slice; `loaded()` Promise; interaction quiet pause; room/context cancellation | New build supersedes selection; focus group switch drops queue; screen/inventory context change cancels stale work; timeout keeps URL tracked; room leave/dispose clears BCO state only | `tests/warmup/`, `tests/images/`, `tests/integration/v15.integration.test.js` | R135 `Dialog.js`, `Drawing.js`, `ImageCache.js`, `Appearance.js`; live R135 + virtual-clock synthetic |

## Cross-cutting v1.5 changes

| Change | Files | Purpose |
| --- | --- | --- |
| Central bounded warm-up scheduler | `src/shared/warmup-scheduler.js` | One pending handle; passive input listeners; interaction quiet window; busy retry; genuine-idle budget; measured task stats; cleanup |
| Addon compatibility gate | `src/shared/addon-compat.js`, `src/optimisations/menus/compat-gate.js` | Delegate fast paths when another mod hooks or patches the target; lazy throttled metadata read; diagnostics snapshot |
| Core wiring | `src/core/bootstrap.js`, `src/core/registry.js`, `src/optimisations/rendering/text-wrap.js`, `src/optimisations/menus/index.js`, `src/optimisations/runtime/server-queue.js` | Create/dispose gate, expose `ctx.compat`, gate text/menu/runtime fast paths |
| Smaller fast-path cost | `src/optimisations/menus/replace-appearance.js`, `src/optimisations/menus/inventory-sort.js` | Single-pass validation (same safety checks) and one bound comparator |
| Monitor trim | `src/optimisations/networking/send-monitor.js`, `src/optimisations/networking/echo-monitor.js` | Avoid redundant rate-limit/player reads under measured conditions; observation semantics unchanged |

## Deliberately not done (and why)

- **No caching of `CharacterRefresh`/`CharacterLoadCanvas`/`CharacterLoadEffect`/`PoseRefresh`:** required game work with visual and state side effects; only source-verified complete calls could be skipped, and none qualified.
- **No new hooks on the item-application path:** minimal hook count stays at 18; the fix is removing v1.4's synchronous/background warm-up contention, not adding interception.
- **No early queue wake-up timer:** R135 pumps the send queue on every frame and after every `ServerSend`; no earlier safe event exists without changing timing/protocol. See `AI/DECISIONS/README.md`.
- **No cache of `InventoryAllow` appearance rebuild beyond the existing helper fast path:** other characters and any changed input must run the base function.
- **No game image cache mutation:** BCO never deletes/clears/unloads images or creates `Image` objects; `warmup` uses only the game's loader for preview URLs that its own evidence shows are likely next.
- **No full synchronous inventory scan, no repeated scans:** selection is incremental and a repeated identical inventory reference/context is ignored.
- **No dummy cache allocation:** the 300 MiB budget is soft headroom and an upper guardrail; shipped caches cap far below it.
