# Workflow — Independent Review

Goal: a read-only adversarial review of the integrated candidate before release. One audit per change set.

## 1. Inputs to give the reviewer

- Original user request and acceptance priorities.
- Verified baseline commit/artifact and how it was verified.
- Final integrated source and complete `git diff` (including new untracked files).
- Test results, build status, distribution verification.
- Benchmark reports and raw data, with evidence levels.
- Compatibility findings/matrix and hook ownership documentation.
- Any known limitations or unverified areas.

The reviewer is independent of implementation decisions and changes no files.

## 2. Review categories

Check each with file/line evidence:

1. Correctness and preserved game behaviour.
2. Item-application responsiveness (look for new slowdowns hidden behind fast menus).
3. CPU overhead and main-thread task duration.
4. Memory bounds, estimates vs real memory, allocation pressure.
5. Preview/image warm-up interference with interaction. Production (since v1.5.1) must register no `warmup` module, `DialogInventoryBuild` hook, warm-up listener or idle callback; if the optional disabled source is redesigned, check R135 `ImageCache` `MustDraw` redraws and interaction claims.
6. Cache invalidation on inventory/appearance/asset/screen/room/addon/dispose changes. For v1.7 check helper derived-state snapshots: only `InventoryAllow` hits, full input validation (including catalog category sequence and fallback dependencies), fresh outputs, invalid-pose/base-log preservation and no stale snapshot after base error or dispose.
7. Addon compatibility: any fast path bypassing an external hook.
8. Mod SDK hook chaining, priorities, `this`, args, return values, errors.
9. Queue order, rate limits, duplicate sends.
10. Visual/gameplay/feature preservation.
11. Long-session stability and progressive slowdown.
12. Lifecycle cleanup: timers, listeners, promises, pending state.
13. Regressions outside the tying path.
14. Build/distribution integrity and version consistency.
15. Documentation accuracy and evidence honesty.

## 3. Adversarial checks to attempt

- Cache validation that costs more than recomputation.
- Synchronous work hidden in a hook or getter; repeated full inventory scans.
- Warm-up running during active interaction, after room/screen change, or without genuine idle.
- External addon hook skipped by a cache/fast path or error swallowed.
- Stale cache after in-place mutation/replacement; fresh-copy violations.
- New timer, listener, rAF loop or leaked handle; scheduler polling.
- Benchmark excluding important work or comparing wrong artifacts.
- Test that passes without exercising real behaviour; weakened assertion.
- Protocol, ordering or validation change hidden as an optimisation.
- Docs claiming live gameplay or invented percentages; stale version/hash.

## 4. Classify findings

- **P0:** release blocker; correctness, data loss, serious compatibility or protocol issue.
- **P1:** important performance/reliability defect, including production warm-up/preview interference (v1.5.1 ships none), `MustDraw` redraw risk or a skipped addon hook.
- **P2:** meaningful improvement or missing coverage.
- **P3:** optional minor improvement.

Provide exact file/line references and evidence for every finding.

## 5. Fix loop

- Valid P0/P1 and worthwhile P2 findings are fixed by the lead or assigned specialists with narrow scope.
- Add or tighten regression coverage for each fix.
- Re-run affected tests, build, checks and benchmarks after fixes.
- Record resolved and remaining findings in the final report. Do not spawn the auditor again for the same change set unless the user asks.

## Completion criteria

- Findings classified with evidence.
- Release blockers resolved or explicitly reported as blockers.
- Final report states auditor result and remaining risks honestly.
