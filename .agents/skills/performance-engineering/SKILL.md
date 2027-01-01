---
name: performance-engineering
description: Use when changing BCO hooks, caches or interaction paths. Guides safe, measured optimisation that preserves Bondage Club behaviour.
---

# Performance Engineering

Use this skill for any change that aims to make Bondage Club faster or smoother. Pair it with `chat-performance` for chat/input/retention work and `action-appearance-performance` for item/appearance work.

## Principles

1. Remove unnecessary work, not real work. Validation, updates, refreshes, event order, visuals and protocol must stay.
2. Find the cost first: trace R135 source, measure with samples, name the functions and layers.
3. Fix at the correct layer. Do not add a cache to hide repeated expensive game work without source proof.
4. A fast path must be cheap on a hit and safe on every miss. If validation costs more than the work it saves, remove it.
5. Interaction beats speculation. **There is no preview warm-up:** R135 `ImageCache` marks characters wearing a newly loaded asset `MustDraw = true`, so background preview loads add redraw work; v1.5.1 removed it from production and v1.8.0 deleted its unused source, tests, limits and cache categories. **Chat retention runs after the base append** in batches of 25; do not move DOM removal before `ChatRoomAppendChat` again. `menu-preload` stops on timeout-only idle instead of competing with play.
6. Prefer removing work or changing order to adding machinery. v1.6 removed the double-layout chat prune and document-wide click listener; v1.6.1 removed the input hook and introduced the light production hook adapter; v1.7.0 added the narrow gated helper derived-state cache for `InventoryAllow`; v1.7.1 fixed the BodyHands hit, trimmed helper miss work and hardened shared queue/disconnect/retention paths; v1.8.0 deleted the dead warm-up experiment and trimmed diagnostics, monitor, compat-clock, helper-miss, text-accounting and queue-read overhead. No new module, hook, timer or `CharacterRefresh` hook.

## Safety checks before editing

- Does this hook run during item equip, dialog rebuild or menu open? Keep synchronous work O(1) there.
- Does it skip `next(args)`? Gate it with `ctx.compat.isTargetExclusive(target)`; delegate otherwise.
- Does it add timers, listeners, promises or pending state? There must be one bounded handle, cleanup on dispose, and no polling.
- Does it allocate or scan proportional to inventory/character size? Bound it.
- Does it touch game-owned data or caches? Do not mutate queues, histories, `ChatRoomLastMessage`, images or characters.
- Does it need a new limit? Add it to `src/shared/constants.js` (lead-owned); never hard-code a second value.
- Did you keep `this`, arguments, return values and base errors unchanged? Production callbacks run under `lightHooks: true`: catch and isolate your own BCO work errors; do not rely on the central defensive wrapper.

## What not to add

- No preview warming, preview URL selection, image requests, image-warm caches or `DialogInventoryBuild` hooks. Production has 18 hooks and no `warmup` module; the experiment source is deleted.
- No chat input hook or rAF deferral: `ChatRoomChatInputChangeHandler` runs synchronously in R135.
- No cache or skip for `CharacterRefresh` / `CharacterLoadCanvas`; helper `CharacterLoadEffect`/`PoseRefresh` only for `InventoryAllow` after full snapshot validation.
- No protocol, queue, retry or rate-limit changes; networking is observation only.
- No new cache, timer or listener just to pass a synthetic benchmark.

## Verification

- Focused unit tests for hit/miss/invalidation/cancel/cleanup.
- Integration tests through `tests/helpers/bc-chat-sim.js` for call order and lifecycle. Production tests assert 7 modules / 18 hooks and 8 gated skip fast paths, no `warmup` module, no `DialogInventoryBuild` hook and no `ChatRoomChatInputChangeHandler` hook. Focused helper tests live in `tests/menus/helper-derived-cache.test.js` and `tests/integration/v17.integration.test.js`.
- Benchmarks on the final build: `scripts/benchmark-live-v17.mjs` (helper/apply path and BodyHands/cold-miss with `BCO_V17_EXTRA=1`) and `scripts/benchmark-live-v161.mjs` (chat/action path), both headless live R135, not logged in, with plain, v1.0, v1.3, v1.7.1 and v1.8.0 variants. Results: `benchmarks/v1.8-live-results.md` and `benchmarks/v1.8-regression-results.md`; run `npm run check`.
- Report n, median, spread, environment and evidence level. Mark unobserved items **NOT TESTED**.

## Anti-patterns

- Synchronous full-inventory scan in a hook.
- Background image loading that triggers `MustDraw` character redraws during play.
- Cache key construction or full-array cloning on every fast-path hit.
- Permanent `setInterval`, rAF loop or tight timeout polling.
- Dummy cache fills to approach a memory budget.
- Claiming a speedup from a single sample or a synthetic benchmark alone.
