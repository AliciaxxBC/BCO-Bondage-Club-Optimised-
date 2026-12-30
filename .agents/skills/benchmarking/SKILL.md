---
name: benchmarking
description: Use when designing, running or reporting BCO benchmarks and regression comparisons. Covers baselines, sample counts, evidence levels and honest reporting.
---

# Benchmarking

Use this skill when producing or checking performance evidence.

## Baseline discipline

- Compare against the verified previous release artifact, e.g. v1.2.0 `git show cf895db:dist/bco.user.js` (or `BCO_V14_ARTIFACT`) for the v1.5.1 comparison, or the latest verified release for a new version.
- Never compare against a dirty tree, a hand-edited dist or an unverified build. Record both artifact sizes/hashes.
- Run baseline and candidate in the same session/machine with fresh browser profiles per variant where the harness supports it.
- Keep historical reports (`benchmarks/v1.3-*`, `benchmarks/v1.4-*`, `benchmarks/v1.5-*`) unchanged; new runs write new versioned files (v1.5.1 uses `benchmarks/v1.5.1-live-raw.json` and `benchmarks/v1.5.1-live-results.md`).

## Sample counts and reporting

- Use repeatable workloads with enough samples (default 12 equip samples in the live harness; >=5 for microbenchmarks).
- Report n, median, min/max/mean or spread, environment (Node/Chrome version, headless, CPU/OS notes), workload description and evidence level.
- Include worst-case observations when useful; avoid hiding regressions behind averages.
- If a result is neutral, say neutral. If a result is worse, report it and explain required game work vs BCO cost.
- Never invent a percentage, overall speed score or FPS. Never present synthetic/JSDOM/headless numbers as live logged-in gameplay.

## BCO benchmark commands

| Command | Level | Output |
| --- | --- | --- |
| `node scripts/benchmark-v15.mjs` | Node synthetic on actual module code | `benchmarks/v1.5-synthetic-results.md` |
| `BCO_V14_GIT_REF=cf895db BCO_V15_LIVE_OUT=benchmarks/v1.5.1-live-raw.json node scripts/benchmark-live-v15.mjs` | Headless Chrome, real R135, not logged in, synthetic player; v1.2.0 baseline vs v1.5.1 candidate | `benchmarks/v1.5.1-live-raw.json`, results in `benchmarks/v1.5.1-live-results.md` |
| `node scripts/benchmark-live-v15.mjs` (defaults) | Historical v1.5.0 comparison only (baseline `6eebf7d`, output `benchmarks/v1.5-live-raw.json`) | Do not use for a new release |
| `npm run benchmark:browser` | Headless Chromium layout proxy | `benchmarks/browser-results.md` |
| `node --expose-gc scripts/benchmark.mjs` | JSDOM chat/render/runtime/memory workloads | `benchmarks/results.md` |

Historical generators remain for their versions: `scripts/benchmark-v13.mjs`, `scripts/benchmark-v14.mjs`, `scripts/benchmark-live-v13.mjs`, `scripts/benchmark-live-v14.mjs`, `scripts/benchmark-v13-report.mjs`, `scripts/benchmark-v14-report.mjs`. Do not run an older report generator against a newer artifact.

## Required acceptance table (previous verified release vs candidate)

Check and report: tying menu opening (no regression), item selection (faster or unchanged), item equip/apply (primary improvement), character refresh (no regression), appearance cache hits/misses and equality, inventory sort order/equality, first and repeat menu opens, preview warm-up overhead (none shipped since v1.5.1; record the absence of a `warmup` module, `DialogInventoryBuild` hook and preview/image/idle work; if an optional warm-up experiment is ever registered, measure its cost and benefit honestly), CPU task duration (no user-perceptible jank or long-task increase), memory estimates vs heap (bounded, no pressure), queue ordering/rate limits (tests), long-session bounds (memory tests).

## Validation rules

- Ensure the harness actually exercises the changed code: check flags like `fastPathHits`, equality checks and cache hit/miss counts, plus warm-up stats only if a `warmup` module is registered.
- A benchmark that excludes important work (for example timing only the hook return but skipping the game refresh) is misleading; state what is excluded.
- Check DRAFT markers are removed from the new release results; record the final artifact hash and version.
- For methodology changes, update `benchmarks/methodology.md` in the same task.
