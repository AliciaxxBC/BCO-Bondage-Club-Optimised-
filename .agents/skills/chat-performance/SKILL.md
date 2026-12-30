---
name: chat-performance
description: Use when investigating or changing BCO chat typing, sending, receiving, rendering, retention, history, replies or input resize. Covers R135 chat call chains, batching, compatibility and regression checks.
---

# Chat Performance

Use this skill for any BCO change on the chat path. Keep message content, order, autoscroll, replies, focus, history and addon hooks unchanged.

## Verified R135 call chain

- Input: `InputChat` input event -> `ChatRoomChatInputChangeHandler`. Base work updates the character label and textarea height. Batching to one base pass per frame is safe; compatibility that is not exclusive must run synchronously.
- Send: `ChatRoomSendChat` -> `ChatRoomGenerateChatRoomChatMessage` -> `ServerSend` -> `ServerSendQueueProcess` pumps `ServerSendRateLimitQueue`. The game pumps every frame and after every send. Do not add wake-up timers, retries or protocol changes.
- Receive: `ChatRoomMessage` -> `ChatRoomMessageDisplay` -> `ChatRoomAppendChat`. `ChatRoomAppendChat` reads scroll/layout state (`ElementIsScrolledToEnd`), appends the node and scrolls to the end when needed. Any BCO DOM removal or scroll mutation before `next()` forces extra layout inside the base call.
- Rendering is dominated by DOM insertion and browser layout, not by BCO text-wrap caches. `fragmentText`/`GetWrapTextSize` are drawing helpers; chat does not measure with them.

## Retention design rules

1. Run retention **after** the base append. Prune in batches (`CHAT_ACTIVE_MESSAGES` 50, `CHAT_PRUNE_BATCH_MESSAGES` 25). The rendered log stays between 50 and 74 unprotected messages and reaches exactly 50 at batch boundaries.
2. Count only unprotected messages. Messages inside collapsed room sections stay in the DOM untouched and do not consume the active window. Never retire a collapsed section or its separator.
3. After uncollapsing (click, player message, new room separator), preserve that append's transient excess and trim on the next append. Do not prune immediately after the base uncollapses a section.
4. Keep ordered lightweight records in the bounded archive (`CHAT_ARCHIVE_ENTRIES` 300). Archive record writes must not duplicate work; reply lookup returns a temporary plain-text node (6 s timeout, removed on append/clear/dispose).
5. Validate cached shapes (pure log, leading separator, protected fast path) against the log before using them. Any mismatch falls back to one full child scan. External wrappers are ignored, not archived or counted.
6. Attach the reply-indicator capture listener to `#chat-room-reply-indicator` once the chat UI exists; keep a temporary document capture only until then. Never leave BCO running on unrelated document clicks.
7. Preserve scroll while scrolled up by measuring removed height before removal; at the bottom do not write `scrollTop` (the browser clamps).

## Input and send rules

- Coalesce typing to one base `ChatRoomChatInputChangeHandler` pass per animation frame with latest-event-wins semantics. Keep `this`, arguments, return values and base errors.
- The coalescer defers `next`; gate it with the shared addon compatibility gate so an external hook sees every event synchronously. This is a gated deferral, not a skip.
- Never trim, clamp or reorder `ChatRoomLastMessage`; R135 auto-punish items use its growing length.
- Networking monitors are observation-only. Keep echo pending lists bounded and lazy; do not read `Dictionary`/`Player` when nothing is pending.

## Verification checklist

- Unit: `npx vitest run tests/chat tests/rendering tests/networking tests/runtime`.
- Integration: `tests/integration/bco.integration.test.js`, `tests/integration/v12.integration.test.js`, `tests/integration/v15.integration.test.js`.
- Check batch boundaries (50, 74, 75 -> 50), collapsed and uncollapsed sections, protected counts, archive eviction, reply restore/dispose, addon wrappers and external hooks.
- Live-page harness (headless Chrome, real R135, **not logged in**): `BCO_V16_VARIANTS='plain=none;v1.2=git:cf895db;v1.5.1=git:ab4b1a3;candidate=file:dist/bco.user.js' BCO_V16_CHAT_SAMPLES=24 BCO_V16_WRAP_ROUNDS=8 BCO_V16_ACTION_SAMPLES=12 BCO_V16_OUT=benchmarks/v1.6-live-raw.json node scripts/benchmark-live-v16.mjs`. This excludes network/server latency; never present it as logged-in gameplay.

## Rejected approaches

- Pruning before `ChatRoomAppendChat` (v1.5.1): detaches nodes, then the base append forces another layout; measured ~4-5x slower append/display/receive than plain R135.
- Batch size 10: worse p95 bursts than 25; do not tune below 25 without new measurements.
- Hiding extra messages in CSS: keeps DOM size and ages nodes; not needed for the layout win.
- Polling or rAF observers for chat: use existing append/click events only.
