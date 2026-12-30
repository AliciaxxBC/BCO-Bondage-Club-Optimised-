---
name: benchmarking
description: Use when designing, running or reporting BCO benchmarks and regression comparisons. Covers baselines, sample counts, evidence levels and honest reporting.
---

# Benchmarking

Use this skill when producing or checking performance evidence.

## Baseline discipline

- Compare against the verified previous release artifact, e.g. `git show 6eebf7d:dist/bco.user.js` for v1.4.0 or `BCO_V14_ARTIFACT`.
- Never compare against a dirty tree, a hand-edited dist or an unverified build. Record both artifact sizes/hashes.
- Run baseline and candidate in the same session/machine with fresh browser profiles per variant where the harness supports it.
- Keep historical reports (`benchmarks/v1.3-*`, `benchmarks/v1.4-*`) unchanged; new runs write new v1.5 files.

## Sample counts and reporting

- Use repeatable workloads with enough samples (default 12 equip samples in the live harness; >=5 for microbenchmarks).
- Report n, median, min/max/mean or spread, environment (Node/Chrome version, headless, CPU/OS notes), workload description and evidence level.
- Include worst-case observations when useful; avoid hiding regressions behind averages.
- If a result is neutral, say neutral. If a result is worse, report it and explain required game work vs BCO cost.
- Never invent a percentage, overall speed score or FPS. Never present synthetic/JSDOM/headless numbers as live logged-in gameplay.

## BCO v1.5 benchmark commands

| Command | Level | Output |
| --- | --- | --- |
| `node scripts/benchmark-v15.mjs` | Node synthetic on actual v1.5 module code | `benchmarks/v1.5-synthetic-results.md` |
| `node scripts/benchmark-live-v15.mjs` | Headless Chrome, real R135, not logged in, synthetic player | `benchmarks/v1.5-live-raw.json`, final results in `benchmarks/v1.5-live-results.md` |
| `npm run benchmark:browser` | Headless Chromium layout proxy | `benchmarks/browser-results.md` |
| `node --expose-gc scripts/benchmark.mjs` | JSDOM chat/render/runtime/memory workloads | `benchmarks/results.md` |

Historical generators remain for their versions: `scripts/benchmark-v13.mjs`, `scripts/benchmark-v14.mjs`, `scripts/benchmark-live-v13.mjs`, `scripts/benchmark-live-v14.mjs`, `scripts/benchmark-v13-report.mjs`, `scripts/benchmark-v14-report.mjs`. Do not run an older report generator against a newer artifact.

## Required acceptance table (v1.4 vs candidate)

Check and report: tying menu opening (no regression), item selection (faster or unchanged), item equip/apply (primary improvement), character refresh (no regression), appearance cache hits/misses and equality, inventory sort order/equality, first and repeat menu opens, warm-up overhead and benefit, CPU task duration (2–4 ms slice target; no long-task increase), memory estimates vs heap (bounded, no pressure), queue ordering/rate limits (tests), long-session bounds (memory tests).

## Validation rules

- Ensure the harness actually exercises the changed code: check flags like `selectionPending`, `taskSlices`, `fastPathHits`, equality checks and warm-up stats.
- A benchmark that excludes important work (for example timing only the hook return but skipping the game refresh) is misleading; state what is excluded.
- Check DRAFT markers are removed from release results; record the final artifact hash and version.
- For methodology changes, update `benchmarks/methodology.md` in the same task.
