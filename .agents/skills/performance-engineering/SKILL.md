---
name: performance-engineering
description: Use when changing BCO hooks, caches or interaction paths (and the optional disabled warm-up source). Guides safe, measured optimisation that preserves Bondage Club behaviour.
---

# Performance Engineering

Use this skill for any change that aims to make Bondage Club faster or smoother. Pair it with `chat-performance` for chat/input/retention work and `action-appearance-performance` for item/appearance work.

## Principles

1. Remove unnecessary work, not real work. Validation, updates, refreshes, event order, visuals and protocol must stay.
2. Find the cost first: trace R135 source, measure with samples, name the functions and layers.
3. Fix at the correct layer. Do not add a cache to hide repeated expensive game work without source proof.
4. A fast path must be cheap on a hit and safe on every miss. If validation costs more than the work it saves, remove it.
5. Interaction beats speculation. **Production has no preview warm-up since v1.5.1:** R135 `ImageCache` marks characters wearing a newly loaded asset `MustDraw = true`, so background preview loads add redraw work. Do not re-enable it without live interaction evidence and a design that avoids that redraw cost. **Chat retention runs after the base append** in batches of 25; do not move DOM removal before `ChatRoomAppendChat` again. `menu-preload` stops on timeout-only idle instead of competing with play.
6. Prefer removing work or changing order to adding machinery: v1.6 removed the double-layout chat prune and document-wide click listener; v1.6.1 removed the input hook entirely and introduced a light production hook adapter with self-isolating callbacks (no timer, cache, module or hook added then). v1.7.0 adds only the narrow, gated helper derived-state cache for `InventoryAllow` (`CharacterLoadEffect`/`PoseRefresh`) with full snapshot validation and fresh outputs; no timer, listener, polling loop or `CharacterRefresh` hook.

## Safety checks before editing

- Does this hook run during item equip, dialog rebuild or menu open? Keep synchronous work O(1) there.
- Does it skip `next(args)`? Gate it with `ctx.compat.isTargetExclusive(target)`; delegate otherwise.
- Does it add timers, listeners, promises or pending state? There must be one bounded handle, cleanup on dispose, and no polling.
- Does it allocate or scan proportional to inventory/character size? Bound it.
- Does it touch game-owned data or caches? Do not mutate queues, histories, `ChatRoomLastMessage`, images or characters.
- Does it need a new limit? Add it to `src/shared/constants.js` (lead-owned); never hard-code a second value.
- Did you keep `this`, arguments, return values and base errors unchanged? Production callbacks run under `lightHooks: true`: catch and isolate your own BCO work errors; do not rely on the central defensive wrapper.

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
- Integration tests through `tests/helpers/bc-chat-sim.js` for call order and lifecycle. Production tests assert 7 modules / 18 hooks and 8 gated skip fast paths, no `warmup` module, no `DialogInventoryBuild` hook and no `ChatRoomChatInputChangeHandler` hook. Focused helper tests live in `tests/menus/helper-derived-cache.test.js` and `tests/integration/v17.integration.test.js`.
- Benchmarks on the final build: `scripts/benchmark-live-v17.mjs` compares `plain`, `v1.6.1` (`f75b40f`) and `file:dist/bco.user.js` on the focused other-player/helper path (headless live R135, not logged in, synthetic player and online target); final 3-run v1.7 results are in `benchmarks/v1.7-live-results.md` (helper base calls collapse to 0 on repeated unchanged checks and synthetic struggle frames; `CharacterRefresh` stays 1 per apply sample). `scripts/benchmark-live-v161.mjs` remains the chat/action harness (`plain`, `v1.6.0` `633fee1`, candidate; `BCO_V161_ADDON=1` for simulated hooks). `scripts/benchmark-live-v16.mjs` is the historical v1.6.0 harness; `scripts/benchmark-v15.mjs` holds retained helper microbenchmarks; run `npm run check`.
- Report n, median, spread, environment and evidence level. Mark unobserved items **NOT TESTED**.

## Anti-patterns

- Synchronous full-inventory scan in a hook.
- Background image loading that triggers `MustDraw` character redraws during play.
- Cache key construction or full-array cloning on every fast-path hit.
- Permanent `setInterval`, rAF loop or tight timeout polling.
- Dummy cache fills to approach a memory budget.
- Claiming a speedup from a single sample or a synthetic benchmark alone.
