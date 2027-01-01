# Workflow — Performance Implementation

Goal: implement a verified optimisation safely, with tests and evidence.

## 1. Preconditions

- A verified source-level or measured bottleneck exists; no speculative optimisation.
- The owning files and layer are clear. The lead has defined shared contracts before parallel work.
- Baseline evidence (artifact/source commit and measurement) is recorded.

## 2. Implement the smallest safe change

1. Work only in owned files. Do not edit another area's module, core, constants, dist or docs unless assigned.
2. Put new numeric limits in `src/shared/constants.js` (lead-owned). Do not hard-code duplicates.
3. Preserve:
   - call order, validation, return values, `this`, arguments and base errors;
   - all required game refreshes and updates;
   - visuals, animations, sorting, previews, messages and protocol;
   - addon hooks: fast paths check the compat gate and delegate when an external hook/patch exists.
4. No permanent timers, polling, always-on rAF loops, synchronous bursts, forced GC or dummy allocations.
5. Production has **no** preview warm-up since v1.5.1: do not import/register the optional `warmup` module without live evidence that interaction improves and a design that avoids R135 `ImageCache` `MustDraw` redraws. If the optional disabled warm-up source is ever redesigned: use `createWarmupScheduler`; request-only hook; bounded idle slices (2–4 ms target); adaptive selection batches; pause for interaction/busy/no-idle; clear the callback on timeout/no-idle without a retry and re-arm only on a fresh `schedule()`; cancel stale work; event-driven image completion; use game cache only.
6. For caches: cheap hit path, bounded size, correct invalidation, copy-on-return where required, fallback on uncertainty. Remove or narrow any cache that costs more than it saves.
7. For fast paths: single-pass validation where possible without weakening checks; compat gate first.
8. Keep diagnostics/stat keys bounded and useful. Update `getStats()` deliberately; document changed keys.

## 3. Tests first or alongside

- Unit tests in the owning `tests/<area>/` folder with fake `ctx`/window; no `src/core/` imports import in unit tests.
- Tests for cache hit/miss/invalidation, stale cancellation, budget/deferral, duplicate prevention, disposal/re-init.
- Tests for compat gate: no compat (fast path), exclusive, external hook before/after BCO, outer/inner priority, external patches, throws, base error propagation.
- Integration tests in `tests/integration/` using the R135-faithful simulator; add simulator features only for verified R135 behaviour.
- Do not weaken or delete existing assertions to pass. Update tests only when intended behaviour changed; strengthen them for the new contract.

## 4. Verify in stages

1. Syntax check changed files (`node --check`).
2. Focused tests for changed areas.
3. Build (`node scripts/build.mjs`) and integration tests on the built artifact.
4. Full `npm run check` before release.
5. Relevant benchmarks on the final build:
   - synthetic: `node scripts/benchmark-v15.mjs`;
   - live page (v1.7 focused helper cache): `BCO_V17_VARIANTS='plain=none;v1.6.1=git:f75b40f;candidate=file:dist/bco.user.js' BCO_V17_SAMPLES=12 BCO_V17_FRAMES=120 BCO_V17_OUT=benchmarks/v1.7-live-raw.json node scripts/benchmark-live-v17.mjs` (or the current focused/chat-action harness for the version being changed);
   - proxies: `npm run benchmark:browser`, `node --expose-gc scripts/benchmark.mjs`.
6. Record only observed results with environment and evidence level. If something was not observed, write **NOT TESTED**.

## 5. Handoff and documentation

- Update owning docs/AI maps, contracts and stats descriptions for behaviour or interface changes.
- Report changed files, what was optimised, what was left unchanged, measurements, tests, compatibility concerns and open risks.
- For parallel work, report exact overlap or shared-interface needs to the lead instead of editing shared files.

## Completion criteria

- Minimal change in scope with all invariants preserved.
- Regression tests added and passing; full check passes on the final build.
- Before/after evidence recorded, or a clear statement that the result is neutral/unverified.
- Addon compatibility and disposal verified; no leftover timers/listeners/pending work.
