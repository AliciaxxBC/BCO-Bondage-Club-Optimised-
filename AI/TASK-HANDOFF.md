# Task Checkpoint and Handoff

Use a checkpoint for substantial multi-step tasks so work survives interruption. Keep it to about 60 lines or fewer. Replace the current checkpoint; do not append history. Clear it when done.

## Current checkpoint

None active. See [`CURRENT-STATE.md`](CURRENT-STATE.md) for the v1.8.0 snapshot and [`../PROGRESS.md`](../PROGRESS.md) for release history. v1.8.0 is the clean rebuild: dead preview-warm-up experiment and stale generators removed, small hot-path trims, v1.7.1 behaviour kept (7 modules / 18 SDK hooks / 8 gated skip fast paths; 38 test files / 664 tests). Results: [`../benchmarks/v1.8-live-results.md`](../benchmarks/v1.8-live-results.md) and [`../benchmarks/v1.8-regression-results.md`](../benchmarks/v1.8-regression-results.md). Design record: [`../docs/V18-CONTRACT.md`](../docs/V18-CONTRACT.md). Historical v1.7.1 reports remain in `benchmarks/`. Released on `main`; live logged-in gameplay, real desktop interaction, real network/server latency and real addon installs remain **NOT TESTED**.

## Template

```text
Objective:          Original request, scope and out-of-scope items.
Status:             in progress | blocked | awaiting review | ready to merge | complete
Work completed:     Finished items with exact file paths and evidence.
Files changed:      Created/modified paths (uncommitted state noted).
Discoveries:        Source facts, constraints, stale-doc corrections.
Decisions:          Choices made and why; link to AI/DECISIONS/ if durable.
Outstanding tasks:  Remaining work in order, with owner if delegated.
Known blockers:     Failures, missing access, open questions.
Next action:        Single best next step for the resuming agent.
Verification:       Commands run and results; what is NOT TESTED.
Evidence level:     source inspection | static analysis | tests | build | live runtime
```

## Resume procedure

1. Read [`../AGENTS.md`](../AGENTS.md), [`CURRENT-STATE.md`](CURRENT-STATE.md) and this checkpoint.
2. Check real Git state: `git branch --show-current`, `git status --short`, `git log --oneline -5`. The tree may differ from the checkpoint; never discard uncommitted work.
3. Re-read the source files named in the checkpoint before editing. Confirm facts in source; do not trust old summaries.
4. Do not repeat completed work unless the tree contradicts it.
5. Continue from "Next action"; update the checkpoint at the next milestone.
6. When done, clear the checkpoint; update `CURRENT-STATE.md`, `../PROGRESS.md`, `AI_STATE.txt` only if orientation changed, and affected `AI/` maps.
7. For agent handoffs follow [`workflows/agent-handoff.md`](workflows/agent-handoff.md).
