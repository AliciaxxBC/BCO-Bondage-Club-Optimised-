# BCO Known Pitfalls

Verified traps from earlier releases and R135 source tracing. Read this before changing hooks, caches or the item-application path.

## Item application (v1.5 regression)

- **Never select preview URLs synchronously inside `DialogInventoryBuild`.** In v1.4, after every Appearance equip the hook built up to 27 preview paths, checked hidden items and enqueued URLs synchronously, then idle callbacks fetched/decoded images while the player kept clicking. That is the reported slowdown. Record a request only; do work in idle slices.
- **Idle work must yield to interaction.** Loading images while a player clicks items competes for main-thread and decode resources. Pause warm-up for `WARMUP_INTERACTION_QUIET_MS` after input, while a screen loads/hidden, and when no genuine idle exists. Never use `requestIdleCallback` timeout callbacks as work slices.
- **Do not skip real game work on the equip path.** `CharacterLoadEffect`, `PoseRefresh`, `CharacterRefresh`, `InventoryAllow`, `CharacterAppearanceSetItem` and the dialog/preview rebuilds must all run. Only skip work proven redundant or unchanged.
- **Helper fast path must stay narrow.** `InventoryReplaceAppearance` fast path is only for the `InventoryAllow` helper, normalized options, unchanged input references/order and unchanged helper appearance. A new item object, reordered array, field normalization deletion, changed asset or helper appearance change must call the base function.
- **Validation must stay cheap.** Do not add another full pass, new arrays or signature strings on fast-path hits. v1.5 checks pass through input and output in one pass each with the same safety conditions. If new validation costs more than the rebuild it avoids, narrow or remove the cache.

## Warm-up, scheduler and images

- **Sharing one pending handle:** one scheduler owns at most one idle callback or timer. Do not schedule duplicate callbacks for the same resource or queue multiple idle handles. A timeout fallback must not become a tight polling loop.
- **`didTimeout` honesty:** Chrome fires `requestIdleCallback` at its timeout under continuous game loops with `didTimeout: true` and little or no idle time. Treat that as no genuine idle: the v1.5 scheduler defers without work and without a retry timer, then re-arms on the next `schedule()` call or input event. If `requestIdleCallback` is missing/throwing, warm-up stays off (no `setTimeout` work slices). Headless Chrome may grant no genuine idle, so warm-up stays deferred there.
- **Stale selection and context:** `DialogInventory` is a new array on each build. A new build supersedes unfinished selection. A changed focus group must drop queued URLs from the old group. Leaving `Character/Appearance` or changing the inventory array cancels stale selection/queue work. Room leave and dispose clear BCO state. Already-started game image loads stay game-owned.
- **`DialogInventoryBuild` runs on every equip and dialog grid reload.** Do not scan more than `IMAGE_WARM_MAX_PER_BUILD` (27) items or rescan identical references/contexts. Do not call `AssetGetPreviewPath`, `CharacterAppearanceItemIsHidden` or `DynamicPreviewImage` in the hook.
- **Game cache ownership:** `ImageCache`/`DrawImageCache` owns fetch, decode, purge and `lastUsed`. BCO must not delete, clear, unload or write entries, create `Image` objects, call `.decode()`, or force GPU uploads. `DrawGetImage(url)` returns data only when loaded; it starts loading only via the game's cache.
- **Await completion:** an entry exposes `loaded()` (Promise). Attach guarded handlers and clear the single await timeout; do not poll every 100 ms when a Promise is available. On timeout keep the URL tracked so it is never requested again. `CachedImage._refreshCharactersForImage` marks characters wearing the asset for redraw when a load completes; this is why background loads during interaction can cause visible redraw work.
- **Preview URL rules:** `${AssetGetPreviewPath(A)}/${A.Name}${DynamicPreviewImage(C) || ''}.png`; hidden items draw `Icons/HiddenItem.png` and must not be warmed; accept only relative `Assets/`/`Icons/` paths with no `..`, backslash, scheme or control characters.

## Addon compatibility and SDK

- **Skipping `next` skips inner addon hooks.** SDK order is descending priority; equal priority keeps registration order (first registered is outer). A lower-priority hook or one added after BCO is skipped if BCO returns without `next`. Use the compatibility gate for every fast path.
- **Do not scan `getPatchingInfo()` on every interaction.** It rebuilds a Map over touched functions. Use the lazy gate with `ADDON_COMPAT_REFRESH_MS` (2 s). A hook added by another mod is seen after at most that window; this is an accepted trade-off to keep item interactions cheap.
- **Conservative fallback:** missing SDK/metadata, malformed entries or throws must mean "not exclusive" → delegate to base. Do not suppress SDK warnings. Never call `patchFunction` or mutate `window.bcModSdk`.
- **Unit tests without compat:** controllers accept optional `compat`; when absent (fake ctx), existing fast paths stay enabled. Integration tests must cover external hooks both before and after BCO and error propagation.

## Game environment traps

- **Lexical vs window globals:** R135 has top-level lexical bindings (`MainCanvas`, `ServerSendRateLimitQueue`, `ScreenIsLoading`, `GameReadyState`, `DialogInventory` helpers). Prefer lexical where the game uses it, fall back to `win`, and guard access. Simulator exposes the important ones as real lexical bindings.
- **`ChatRoomLastMessage` is game-owned:** v1.1 trimmed it at 200 entries and broke R135 auto-punish items that use its growing length as a counter. Never trim, clamp, reorder or hook `ChatRoomSendChat` for history.
- **Collapsed chat sections keep real DOM nodes.** The 50-message bound counts only unprotected messages. Do not prune collapsed sections or their separators. Archive lookups return lightweight detached nodes; restored reply nodes are temporary plain text.
- **Network timing:** `ServerSendQueueProcess` is pumped by every frame and every `ServerSend`. A queued message waits only for the rate-limit window or the next pump. BCO must not add wake-up timers or alternate pumps; the skip is only safe for a readable empty queue.
- **Do not copy live facts into many docs.** Version, commit, counts and benchmark numbers belong in [`CURRENT-STATE.md`](CURRENT-STATE.md); detailed history in [`../PROGRESS.md`](../PROGRESS.md). Stale duplicates conflict during review.
- **Simulator fidelity:** `tests/helpers/bc-chat-sim.js` mirrors R135 behaviours used by tests (idle queue, image cache with `loaded()` Promises, synthetic interaction events). If real R135 source differs from a test expectation, verify against upstream source and fix the simulator or test; never weaken assertions just to pass.
- **Old v1.4 tests expect synchronous warm-up selection.** v1.5 updated them to assert request-only hook behaviour, incremental selection slices and one image per warming slice. Keep those semantics in new tests.
