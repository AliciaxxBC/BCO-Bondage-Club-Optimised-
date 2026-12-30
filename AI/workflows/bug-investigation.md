# Workflow — Bug Investigation

Goal: reproduce, find the root cause at the correct layer, add a regression test and fix it without weakening game behaviour.

## 1. Capture the report

- Record what the user sees, when it happens, the game version (R135), BCO version and any addon active.
- Compare with the last known good release artifact and source (`git show <baseline>:dist/bco.user.js`, `git log`).
- Never claim a live symptom was reproduced if it was only reproduced in a simulator or with synthetic data.

## 2. Reproduce with the closest evidence available

1. Source trace: follow the real R135 call sequence with line references.
2. Test/simulator: add a failing focused test or a simulator step only when it matches verified R135 source.
3. Headless live R135 page: use the existing benchmark harness when needed (not logged in, synthetic player). Record limits.
4. If the bug cannot be reproduced, state that clearly and still verify the suspected cause with source and measurements.

## 3. Isolate the cause

- Compare the current code with the last good version around the reported action. List every new cost added since then: synchronous work, cache validation, repeated scans, image loads/decodes, hook chaining, timers, allocations, invalidation.
- Measure before changing anything: count calls, time steps, check diagnostics stats and cache numbers. Distinguish CPU cost from decode/network contention and from game work.
- Check whether the bug is a BCO fast path skipping required game work, an addon hook being skipped, stale cache data, a leaked listener/timer or a scheduler running during interaction.
- Write the root cause in one or two sentences with file/function references.

## 4. Fix at the correct layer

- Preserve validation, call order, refreshes, return values, errors, visuals and protocol.
- Prefer removing unnecessary work over adding caches. If a cache/warm-up hurts, narrow or redesign it.
- Do not disable useful features to pass a test. Do not weaken assertions.
- Add a regression test that fails before the fix and passes after. Put unit tests in the owning `tests/<area>/` folder; integration tests in `tests/integration/`.
- Add compatibility coverage for fast paths if the fix touches them.

## 5. Verify

- Run the focused test file first, then the affected suites, then `npm run check` before release.
- For performance bugs, run the relevant benchmark on the final build and report sample count, median, spread, environment and evidence level.
- Update docs/AI maps if behaviour, stats, hooks or contracts changed.

## 6. If blocked

Record what was tried, what evidence is missing and the exact blocker in `AI/TASK-HANDOFF.md`. Preserve local work. Never guess a protocol or game behaviour and never discard user changes.

## Completion criteria

- Reproduction or verified source-level cause is documented.
- Minimal fix preserves required game behaviour.
- Regression test fails without the fix (or clearly exercises the changed path) and passes with it.
- Final checks pass; report lists remaining risks and what is **NOT TESTED**.
