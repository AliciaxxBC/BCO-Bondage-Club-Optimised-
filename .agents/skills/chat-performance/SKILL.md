---
name: chat-performance
description: Use when investigating or changing BCO chat typing, sending, receiving, rendering, retention, history, replies or input resize. Covers R135 chat call chains, batching, compatibility and regression checks.
---

# Chat Performance

Use this skill for any BCO change on the chat path. Keep message content, order, autoscroll, replies, focus, history and addon hooks unchanged.

## Verified R135 call chain

- Input: `InputChat` input event -> `ChatRoomChatInputChangeHandler`. Base work updates the character label and textarea height synchronously. BCO does not hook this target since v1.6.1; do not add rAF deferral around it (v1.6.0 delayed visible input by a frame).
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

- Leave `ChatRoomChatInputChangeHandler` unhooked. The base handler runs synchronously for every input event; tests assert no BCO input hook and no pending rAF after input.
- Never trim, clamp or reorder `ChatRoomLastMessage`; R135 auto-punish items use its growing length.
- Networking monitors are observation-only. Keep echo pending lists bounded and lazy; do not read `Dictionary`/`Player` when nothing is pending.

## Verification checklist

- Unit: `npx vitest run tests/chat tests/rendering tests/networking tests/runtime`.
- Integration: `tests/integration/bco.integration.test.js`, `tests/integration/v12.integration.test.js`, `tests/integration/v15.integration.test.js`.
- Check batch boundaries (50, 74, 75 -> 50), collapsed and uncollapsed sections, protected counts, archive eviction, reply restore/dispose, addon wrappers and external hooks.
- v1.8.0 keeps chat input, retention, reply and send protocol unchanged. It deletes the unused warm-up experiment and trims hot-path diagnostics/monitor/queue-read overhead without changing observation results. v1.7.1's shared queue/runtime observations (lexical `ServerSendRateLimitQueue` preference, nested disconnect guard, readable-queue-only queued echo expiry) remain. Re-run chat/network unit and integration checks when touching shared hooks or caching; `scripts/benchmark-live-v161.mjs` measures chat/action paths, while `scripts/benchmark-live-v17.mjs` measures the other-player/helper path (with `BCO_V17_EXTRA=1` for BodyHands/cold-miss). Final v1.8.0 results are in `benchmarks/v1.8-regression-results.md` and `benchmarks/v1.8-live-results.md`.
- Live-page chat/action harness (headless Chrome, real R135, **not logged in**): `BCO_V161_VARIANTS='plain=none;v1.0=git:11d6b64;v1.3=git:d3ad7eb;v1.7.1=file:<path>;v1.8.0=file:dist/bco.user.js' BCO_V161_CHAT_SAMPLES=24 BCO_V161_WRAP_ROUNDS=8 BCO_V161_ACTION_SAMPLES=12 BCO_V161_GAP_MS=250 BCO_V161_OUT=benchmarks/v1.8-v161-raw-1.json node scripts/benchmark-live-v161.mjs`. It measures event-to-visible input updates, append/display/receive, send/queue overhead and actions. Add `BCO_V161_ADDON=1` for simulated external Mod SDK hooks. This excludes network/server latency; never present it as logged-in gameplay. Final v1.8.0 results are in `benchmarks/v1.8-regression-results.md` and `benchmarks/v1.8-live-results.md`; historical v1.7.1/v1.7 reports remain.

## Rejected approaches

- rAF input coalescing (v1.6.0): fewer handler calls, but event-to-visible input was delayed to the next frame (~17.7 ms vs immediate in the headless probe). Removed with the `rendering` input module in v1.6.1.
- Pruning before `ChatRoomAppendChat` (v1.5.1): detaches nodes, then the base append forces another layout; measured ~4-5x slower append/display/receive than plain R135.
- Batch size 10: worse p95 bursts than 25; do not tune below 25 without new measurements.
- Hiding extra messages in CSS: keeps DOM size and ages nodes; not needed for the layout win.
- Polling or rAF observers for chat: use existing append/click events only.
