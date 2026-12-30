---
name: performance-engineering
description: Use when changing BCO hooks, warm-up scheduling, caches or interaction paths. Guides safe, measured optimisation that preserves Bondage Club behaviour.
---

# Performance Engineering

Use this skill for any change that aims to make Bondage Club faster or smoother.

## Principles

1. Remove unnecessary work, not real work. Validation, updates, refreshes, event order, visuals and protocol must stay.
2. Find the cost first: trace R135 source, measure with samples, name the functions and layers.
3. Fix at the correct layer. Do not add a cache to hide repeated expensive game work without source proof.
4. A fast path must be cheap on a hit and safe on every miss. If validation costs more than the work it saves, remove it.
5. Interaction beats speculation. Warm-up runs only when the user is quiet and the browser offers idle time.

## Safety checks before editing

- Does this hook run during item equip, dialog rebuild or menu open? Keep synchronous work O(1) there.
- Does it skip `next(args)`? Gate it with `ctx.compat.isTargetExclusive(target)`; delegate otherwise.
- Does it add timers, listeners, promises or pending state? There must be one bounded handle, cleanup on dispose, and no polling.
- Does it allocate or scan proportional to inventory/character size? Bound it and delay it to idle slices.
- Does it touch game-owned data or caches? Do not mutate queues, histories, `ChatRoomLastMessage`, images or characters.
- Does it need a new limit? Add it to `src/shared/constants.js` (lead-owned); never hard-code a second value.
- Did you keep `this`, arguments, return values and base errors unchanged?

## Warm-up pattern

Use `createWarmupScheduler` in `src/shared/warmup-scheduler.js` and follow `createImageWarmController`:

- Hook stores a selection request only.
- Idle slices select incrementally (`WARMUP_SELECT_BATCH_ITEMS`, adaptive) and start one URL each.
- Slice budget target 2–4 ms (`WARMUP_TASK_BUDGET_MS`); measure with injected clock; expose task stats.
- Pause for interaction quiet time, `ScreenIsLoading`, hidden document and no genuine idle.
- Cancel stale selection/queue on context change; room leave and dispose drop BCO state; game caches stay untouched.
- Use `CachedImage.loaded()` Promise plus one timeout; do not poll with a fast timer when a Promise exists.

## Verification

- Focused unit tests for hit/miss/invalidation/cancel/budget/no duplicates.
- Integration tests through `tests/helpers/bc-chat-sim.js` for call order and lifecycle.
- Benchmarks on the final build: `scripts/benchmark-v15.mjs` (synthetic), `scripts/benchmark-live-v15.mjs` (headless R135, not logged in), `npm run check`.
- Report n, median, spread, environment and evidence level. Mark unobserved items **NOT TESTED**.

## Anti-patterns

- Synchronous full-inventory scan in a hook.
- Background decode storm during clicks.
- Cache key construction or full-array cloning on every fast-path hit.
- Permanent `setInterval`, rAF loop or tight timeout polling.
- Dummy cache fills to approach a memory budget.
- Claiming a speedup from a single sample or a synthetic benchmark alone.
