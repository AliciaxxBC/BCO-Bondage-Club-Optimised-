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
- Keep historical reports (`benchmarks/v1.3-*` through `benchmarks/v1.7-*`) unchanged; new runs write new versioned files. v1.7.0 uses `benchmarks/v1.7-live-raw.json` through `-3` and final report `benchmarks/v1.7-live-results.md`. Historical v1.6.1 files remain `benchmarks/v1.6.1-live-raw.json`, `benchmarks/v1.6.1-live-results.md` and the simulated-addon `benchmarks/v1.6.1-addon-raw.json`.
- Compare all relevant variants in one run: plain R135 page, v1.2 (`cf895db`), v1.5.1 (`ab4b1a3`) and candidate. Fresh browser profile per variant; never reuse a profile.

## Sample counts and reporting

- Use repeatable workloads with enough samples (default 12 equip samples in the live harness; >=5 for microbenchmarks).
- Report n, median, min/max/mean or spread, environment (Node/Chrome version, headless, CPU/OS notes), workload description and evidence level.
- Include worst-case observations when useful; avoid hiding regressions behind averages.
- If a result is neutral, say neutral. If a result is worse, report it and explain required game work vs BCO cost.
- Never invent a percentage, overall speed score or FPS. Never present synthetic/JSDOM/headless numbers as live logged-in gameplay.

## BCO benchmark commands

| Command | Level | Output |
| --- | --- | --- |
| `BCO_V17_VARIANTS='plain=none;v1.6.1=git:f75b40f;candidate=file:dist/bco.user.js' BCO_V17_SAMPLES=12 BCO_V17_FRAMES=120 BCO_V17_OUT=benchmarks/v1.7-live-raw.json node scripts/benchmark-live-v17.mjs` | Headless Chrome, real R135, not logged in, synthetic player and synthetic online target; plain + v1.6.1 + candidate; focused other-player/helper validation and restriction-apply path around cached helper `CharacterLoadEffect`/`PoseRefresh` | benchmarks/v1.7-live-raw.json through `-3`; final report `benchmarks/v1.7-live-results.md` |
| `BCO_V161_VARIANTS='plain=none;v1.6.0=git:633fee1;candidate=file:dist/bco.user.js' BCO_V161_CHAT_SAMPLES=24 BCO_V161_WRAP_ROUNDS=8 BCO_V161_ACTION_SAMPLES=12 BCO_V161_GAP_MS=250 BCO_V161_OUT=benchmarks/v1.6.1-live-raw.json node scripts/benchmark-live-v161.mjs` | Historical v1.6.1 chat/action harness: headless Chrome, real R135, not logged in, synthetic player/room; plain + v1.6.0 + candidate; event-to-visible input and action frame timing. Add `BCO_V161_ADDON=1` for simulated external hooks | `benchmarks/v1.6.1-live-raw.json`, results in `benchmarks/v1.6.1-live-results.md` |
| `BCO_V16_VARIANTS='plain=none;v1.2=git:cf895db;v1.5.1=git:ab4b1a3;candidate=file:dist/bco.user.js' BCO_V16_CHAT_SAMPLES=24 BCO_V16_WRAP_ROUNDS=8 BCO_V16_ACTION_SAMPLES=12 BCO_V16_GAP_MS=250 BCO_V16_OUT=benchmarks/v1.6-live-raw.json node scripts/benchmark-live-v16.mjs` | Historical v1.6.0 comparison only | `benchmarks/v1.6-live-raw.json`, results in `benchmarks/v1.6-live-results.md` |
| `node scripts/benchmark-v15.mjs` | Node synthetic on actual module code (historical v1.5 helper surface) | `benchmarks/v1.5-synthetic-results.md` |
| `BCO_V14_GIT_REF=cf895db BCO_V15_LIVE_OUT=benchmarks/v1.5.1-live-raw.json node scripts/benchmark-live-v15.mjs` | Historical v1.6.0 verification only | `benchmarks/v1.5.1-live-raw.json` |
| `node scripts/benchmark-live-v15.mjs` (defaults) | Historical v1.5.0 comparison only (baseline `6eebf7d`) | Do not use for a new release |
| `npm run benchmark:browser` | Headless Chromium layout proxy | `benchmarks/browser-results.md` |
| `node --expose-gc scripts/benchmark.mjs` | JSDOM chat/render/runtime/memory workloads | `benchmarks/results.md` |

Historical scripts remain for their versions: `scripts/benchmark-v13.mjs`, `scripts/benchmark-v14.mjs`, `scripts/benchmark-v15.mjs`, `scripts/benchmark-live-v13.mjs`, `scripts/benchmark-live-v14.mjs`, `scripts/benchmark-live-v15.mjs`. Do not run an older report generator against a newer artifact.

## Required acceptance table (previous verified release vs candidate)

Check and report on the v1.7 focused helper harness (and the v1.6.1 chat/action harness when chat/actions change):

- Helper/other-player: repeated `InventoryAllow` validation and restriction-apply path, helper `CharacterLoadEffect`/`PoseRefresh` base-call savings and `fastPathHits`/`baseCalls`, `InventoryReplaceAppearance` hits, `CharacterRefresh` counts, result/digest/struggle/apply equality, zero errors/warnings and zero network sends.
- Chat/actions (v1.6.1 harness): input dispatch/base passes/visible frames; `fragmentText`/`GetWrapTextSize`; send/queue; append/display/receive; log bounds; equip steps and `CharacterRefresh`; repeated dialog build/sort/map.
- Cross-cutting: no module/hook/patch regressions (v1.7.0: 7 modules / 18 hooks and 8 gated skip fast paths, no warmup/DialogInventoryBuild/ChatRoomChatInputChangeHandler hook), `menu-cache.helperDerived` cache estimates, compatibility snapshots, console errors/warnings, memory estimates separate from whole-page heap.
- Distinguish BCO overhead from required game work (`CharacterRefresh`, DOM build) and from network/server latency. Report medians and p95, n, environment and evidence level; include neutral or worse results honestly.

## Validation rules

- Ensure the harness actually exercises the changed code: check flags like `fastPathHits`/`baseCalls` (including `helperDerived.effect` and `.pose`, and unchanged non-helper counters), equality checks and cache hit/miss counts, plus warm-up stats only if a `warmup` module is registered.
- A benchmark that excludes important work (for example timing only the hook return but skipping the game refresh) is misleading; state what is excluded.
- Check DRAFT markers are removed from the new release results; record the final artifact hash and version.
- For methodology changes, update `benchmarks/methodology.md` in the same task.
