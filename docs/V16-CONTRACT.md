# BCO v1.6 Contract — Chat, Action and Interaction Responsiveness

Design record for v1.6.0. Current module/context rules and verified game facts live in [`INTEGRATION-CONTRACT.md`](INTEGRATION-CONTRACT.md); live numbers live only in [`../AI/CURRENT-STATE.md`](../AI/CURRENT-STATE.md) and [`../benchmarks/v1.6-live-results.md`](../benchmarks/v1.6-live-results.md). Earlier design records: [`V15-CONTRACT.md`](V15-CONTRACT.md), `V14`–`V11`.

## 1. Goal and constraints

Make chat typing, receiving and rendering and action-item interactions responsive again without changing gameplay, message order, appearance, validation, protocol, rate limits or addon hooks.

Constraints kept:

- R135 target, official Mod SDK v1.2.0 only, one `BCO` registration, `api.hookFunction` only.
- Production remains **8 modules / 17 SDK hooks**. No new module, hook, cache, listener or timer.
- `warmup`/preview-image warming stays disabled (no `DialogInventoryBuild` hook, no preview loads).
- All limits live in `src/shared/constants.js`.
- No permanent timers, polling or always-on rAF loops. No protocol or queue semantics changes.
- Hooks preserve `this`, arguments, return values and base errors; fast paths that skip or defer `next` stay gated by addon compatibility.

## 2. Root cause established

1. R135 `ChatRoomAppendChat` reads scroll/layout state (`ElementIsScrolledToEnd`) and appends the message. v1.5.1 retired messages **before** this base append. Detaching first made the base append force another layout, so plain R135 append was fast while BCO append/display/receive were several times slower. This was BCO-internal overhead, not server latency or browser network work.
2. Chat input coalescing already worked: one base `ChatRoomChatInputChangeHandler` pass per animation frame versus one per input event. The coalescer must still delegate synchronously when another addon hooks the target.
3. Text-wrap caches help repeated draw text calls; unique misses already match plain R135 `measureText` counts within noise. Chat does not call `fragmentText`/`GetWrapTextSize`, so they were kept, not rewritten.
4. Actions were already helped by the v1.5.1 menu caches. Remaining equip time is mostly required R135 `CharacterRefresh`/canvas work and base `DialogInventoryBuild` DOM creation. `InventoryReplaceAppearance` helper snapshot validation was still rebuilding shared item/asset bookkeeping on hits and was narrowed to one pass.
5. Networking observation cost on `ServerSend` is small per call, and idle queue pumping is already cheaper than the base pump. Tiny cleanups (reverse `MsgId` scan, empty-pending skip, compat gate only when an empty queue could be skipped) were kept; no new networking mechanism was added.
6. `menu-preload` used timeout-only idle callbacks as if they were free, competing with active play. It now stops when the browser gives no genuine idle (`didTimeout`), with no retry and no scheduler.

## 3. Behavioural contracts

### 3.1 Chat retention (`src/optimisations/chat/retention.js`)

- New limit `CHAT_PRUNE_BATCH_MESSAGES = 25` (`BCO_LIMITS`).
- `ChatRoomAppendChat` hook calls `next(args)` first, then prunes.
- Prune triggers when unprotected excess ≥ 25; it removes the oldest 25 unprotected messages. Active log size is between `CHAT_ACTIVE_MESSAGES` (50) and `CHAT_ACTIVE_MESSAGES + CHAT_PRUNE_BATCH_MESSAGES - 1` (74), and exactly 50 at multiples of 25 above 50.
- Retired messages become lightweight archive records (`CHAT_ARCHIVE_ENTRIES` 300) as before. Reply lookup, restored temporary node, `BCO.searchChat`, archive eviction and clear/owner transitions keep their v1.5 behavior.
- Collapsed separator sections are never counted or retired. Non-active collapsed sections stay protected; active collapsed sections keep protected fast-path behaviour.
- If the base append uncollapses the active separator (player message or new room separator), BCO keeps that append's transient excess, invalidates cached shapes and trims on the next append.
- Cached shapes (pure log, leading expanded separator, protected-only) validate the appended node, child count, first/last anchors and collapse state; any mismatch falls back to one full scan. Addon wrapper nodes are ignored, not counted or archived.
- Scroll compensation measures removed height only when scrolled up; at the bottom no `scrollTop` write is needed (the browser clamps after the base append).
- The reply-indicator click capture listener moves from `document` to `#chat-room-reply-indicator` once the chat UI exists. Capture still runs before the game's button handler.

### 3.2 Input, runtime and networking

- `ChatRoomChatInputChangeHandler` remains one base pass per animation frame; with any external hook/patch it calls `next(args)` synchronously for every event (seventh gated hook).
- `ServerSendQueueProcess` skips only a readable empty queue and checks the compatibility gate only when that skip is possible.
- `ServerSend`/`ChatRoomMessage`/connection hooks remain observation-only. `MsgId` lookup scans the dictionary from the end; pending echo expiry work is skipped when the pending list is empty. Queue order, rate limits and payloads are untouched.

### 3.3 Menus, actions and preload

- `menu-cache` keeps the 16-entry appearance map, fresh Map/arrays, bound collator sort and narrow `InventoryReplaceAppearance` helper snapshot. Helper snapshot validation checks shared input/output item identity and asset references in one pass; any mismatch runs the base and captures a fresh snapshot. No item-action base work is skipped.
- `menu-preload` processes one target per genuine idle callback (`didTimeout !== true`), defers while a screen loads, stops without retry if genuine idle is unavailable or a helper is missing, and cancels on dispose. No new listeners or permanent timers.
- Production still has no preview warm-up and no `DialogInventoryBuild` hook.

## 4. Rejected or removed

- **Pre-append pruning (v1.5.1)** — caused an extra layout inside `ChatRoomAppendChat`; replaced.
- **Batch size 10** — worse p95 bursts than 25; not used.
- **CSS-hiding excess messages** — keeps DOM nodes and ages them; batch removal is simpler and faster.
- **Chat/wrap cache rewrites** — text caches are not on the chat path and already eliminate repeated measuring; unique-miss cost matches plain R135.
- **Queue wake-up timers/retries or protocol changes** — forbidden; game already pumps every frame and after every send.
- **Preview-image warming** — triggers R135 `MustDraw` redraws during play; stays disabled.
- **Preload retry timers or busy-idle work** — removed; timeout-only idle now stops the queue.
- **Extra hooks on `DialogInventoryBuild`, `CharacterRefresh`, `InventoryAllow` or `ChatRoomSendChat`** — no source proof that skipping required game work is safe.

## 5. Verification

- Unit tests cover post-append batch boundaries, protected collapses, uncollapse grace, pure/leading fast paths, archive/reply/search, input compat delegation, preload genuine-idle stop, helper snapshot fast hits and external-hook fallbacks.
- Built-artifact integration tests cover 8 modules / 17 hooks, external hook coexistence, batch windows (50–74), addon wrappers, long sessions, chat order/replies and action flows.
- Final live-page harness: `scripts/benchmark-live-v16.mjs` — headless Chrome, real R135 page, not logged in, synthetic player/room; compares plain R135, v1.2 (`cf895db`), v1.5.1 (`ab4b1a3`) and candidate with fresh profiles. Excludes network/server latency; not logged-in gameplay, real addons or real input hardware.
- Results and limitations: [`../benchmarks/v1.6-live-results.md`](../benchmarks/v1.6-live-results.md), raw [`../benchmarks/v1.6-live-raw.json`](../benchmarks/v1.6-live-raw.json), live current snapshot [`../AI/CURRENT-STATE.md`](../AI/CURRENT-STATE.md).
