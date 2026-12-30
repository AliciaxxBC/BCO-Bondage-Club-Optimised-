---
name: performance-engineering
description: Use when changing BCO hooks, caches or interaction paths (and the optional disabled warm-up source). Guides safe, measured optimisation that preserves Bondage Club behaviour.
---

# Performance Engineering

Use this skill for any change that aims to make Bondage Club faster or smoother.

## Principles

1. Remove unnecessary work, not real work. Validation, updates, refreshes, event order, visuals and protocol must stay.
2. Find the cost first: trace R135 source, measure with samples, name the functions and layers.
3. Fix at the correct layer. Do not add a cache to hide repeated expensive game work without source proof.
4. A fast path must be cheap on a hit and safe on every miss. If validation costs more than the work it saves, remove it.
5. Interaction beats speculation. **Production v1.5.1 has no preview warm-up:** R135 `ImageCache` marks characters wearing a newly loaded asset `MustDraw = true`, so background preview loads add redraw work. Do not re-enable it without live interaction evidence and a design that avoids that redraw cost.

## Safety checks before editing

- Does this hook run during item equip, dialog rebuild or menu open? Keep synchronous work O(1) there.
- Does it skip `next(args)`? Gate it with `ctx.compat.isTargetExclusive(target)`; delegate otherwise.
- Does it add timers, listeners, promises or pending state? There must be one bounded handle, cleanup on dispose, and no polling.
- Does it allocate or scan proportional to inventory/character size? Bound it.
- Does it touch game-owned data or caches? Do not mutate queues, histories, `ChatRoomLastMessage`, images or characters.
- Does it need a new limit? Add it to `src/shared/constants.js` (lead-owned); never hard-code a second value.
- Did you keep `this`, arguments, return values and base errors unchanged?

## Warm-up pattern (optional disabled source only)

Production `src/entry/userscript.js` does **not** import `warmup`; there is no `DialogInventoryBuild` hook, no warm-up input listeners, no idle callbacks and no `image-warm.images` provider. The source in `src/optimisations/warmup/`, `src/optimisations/images/` and `src/shared/warmup-scheduler.js` is an optional, disabled experiment. If it is ever redesigned:

- Hook stores a selection request only.
- Idle slices select incrementally (`WARMUP_SELECT_BATCH_ITEMS`, adaptive) and start one URL each.
- Slice budget target 2–4 ms (`WARMUP_TASK_BUDGET_MS`); measure with injected clock; expose task stats.
- Pause for interaction quiet time, `ScreenIsLoading`, hidden document and no genuine idle.
- Timeout-only (`didTimeout`) callbacks and too-short idle deadlines clear the callback with no retry; input events do not re-arm; only a fresh `schedule()` call tries again.
- Cancel stale selection/queue on context change; room leave and dispose drop BCO state; game caches stay untouched.
- Use `CachedImage.loaded()` Promise plus one timeout; do not poll with a fast timer when a Promise exists.

## Verification

- Focused unit tests for hit/miss/invalidation/cancel/budget/no duplicates.
- Integration tests through `tests/helpers/bc-chat-sim.js` for call order and lifecycle. Production tests assert 8 modules / 17 hooks and no `warmup` module or `DialogInventoryBuild` hook.
- Benchmarks on the final build: `scripts/benchmark-v15.mjs` (synthetic), `scripts/benchmark-live-v15.mjs` against the previous verified release artifact (for v1.5.1 use `BCO_V14_GIT_REF=cf895db BCO_V15_LIVE_OUT=benchmarks/v1.5.1-live-raw.json`), `npm run check`.
- Report n, median, spread, environment and evidence level. Mark unobserved items **NOT TESTED**.

## Anti-patterns

- Synchronous full-inventory scan in a hook.
- Background image loading that triggers `MustDraw` character redraws during play.
- Cache key construction or full-array cloning on every fast-path hit.
- Permanent `setInterval`, rAF loop or tight timeout polling.
- Dummy cache fills to approach a memory budget.
- Claiming a speedup from a single sample or a synthetic benchmark alone.
