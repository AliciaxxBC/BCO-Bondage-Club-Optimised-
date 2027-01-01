---
name: benchmarking
description: Use when designing, running or reporting BCO benchmarks and regression comparisons. Covers baselines, sample counts, evidence levels and honest reporting.
---

# Benchmarking

Use this skill when producing or checking performance evidence.

## Baseline discipline

- Compare against verified previous release artifacts. For the v1.8.0 rebuild the variants are: plain R135, **FAST A** v1.0.0 (`git:11d6b64`), **FAST B** v1.3.0 (`git:d3ad7eb`), current BCO v1.7.1 (reconstructed working-tree bundle, file variant) and rebuilt v1.8.0 (`file:dist/bco.user.js`).
- Never compare against a hand-edited dist or an unverified build. Record every variant's artifact bytes and sha256 from the raw JSON.
- Run all variants in the same session/machine with fresh browser profiles; rotate variant order across repeated runs to reduce order effects.
- Keep historical reports (`benchmarks/v1.3-*` through `benchmarks/v1.7.1-*`) unchanged; new runs write new versioned files. v1.8.0 uses `benchmarks/v1.8-live-results.md` and `benchmarks/v1.8-regression-results.md` with raw runs `benchmarks/v1.8-v17-raw-1.json` through `-3` and `benchmarks/v1.8-v161-raw-1.json` through `-3`.

## Sample counts and reporting

- Use repeatable workloads with enough samples (defaults: 12 helper/apply samples, 120 struggle frames, 24 chat samples, 8 wrap rounds, 12 action samples) and at least 3 independent runs where practical.
- Report n, median, p95/min/max/spread, environment (Node/Chrome version, headless, CPU/OS notes), workload description and evidence level.
- Include worst-case observations when useful; avoid hiding regressions behind averages.
- If a result is neutral, say neutral. If a result is worse, report it and explain required game work vs BCO cost.
- Never invent a percentage, overall speed score or FPS. Never present synthetic/JSDOM/headless numbers as live logged-in gameplay.

## BCO benchmark commands

| Command | Level | Output |
| --- | --- | --- |
| `BCO_V17_VARIANTS='plain=none;v1.0=git:11d6b64;v1.3=git:d3ad7eb;v1.7.1=file:<path>;v1.8.0=file:dist/bco.user.js' BCO_V17_SAMPLES=12 BCO_V17_FRAMES=120 BCO_V17_EXTRA=1 BCO_V17_OUT=benchmarks/v1.8-v17-raw-1.json node scripts/benchmark-live-v17.mjs` | Headless Chrome, real R135, not logged in, synthetic player and synthetic online target; helper/menu validation, restriction-apply path and BodyHands/cold-miss probe | `benchmarks/v1.8-v17-raw-1.json` through `-3`; report `benchmarks/v1.8-live-results.md` |
| `BCO_V161_VARIANTS='plain=none;v1.0=git:11d6b64;v1.3=git:d3ad7eb;v1.7.1=file:<path>;v1.8.0=file:dist/bco.user.js' BCO_V161_CHAT_SAMPLES=24 BCO_V161_WRAP_ROUNDS=8 BCO_V161_ACTION_SAMPLES=12 BCO_V161_GAP_MS=250 BCO_V161_OUT=benchmarks/v1.8-v161-raw-1.json node scripts/benchmark-live-v161.mjs` | Headless Chrome, real R135, not logged in, synthetic player/room; event-to-visible input, chat/render/queue and action work. Add `BCO_V161_ADDON=1` for simulated external hooks | `benchmarks/v1.8-v161-raw-1.json` through `-3`; report `benchmarks/v1.8-regression-results.md` |
| `npm run benchmark:browser` | Headless Chromium layout proxy | `benchmarks/browser-results.md` |
| `node --expose-gc scripts/benchmark.mjs` | JSDOM chat/render/runtime/memory workloads | `benchmarks/results.md` |

Remaining historical scripts: `scripts/benchmark-v11.mjs`, `scripts/benchmark-v12.mjs`, `scripts/benchmark-v13.mjs`, `scripts/benchmark-v13-report.mjs`, `scripts/benchmark-live-v13.mjs`, `scripts/benchmark-live-v16.mjs`. The stale v1.4/v1.5 generators and live harnesses were deleted in v1.8.0 because they probed the removed warm-up module; do not run an older report generator against a newer artifact.

## Required acceptance table (previous verified release vs candidate)

Check and report on the v1.8 focused helper harness and the chat/action harness:

- Helper/other-player: repeated `InventoryAllow` validation and restriction-apply path, helper `CharacterLoadEffect`/`PoseRefresh` base-call savings and `fastPathHits`/`baseCalls`, `InventoryReplaceAppearance` hits, `CharacterRefresh` counts, result/digest/struggle/apply equality, zero errors/warnings and zero unexpected network sends; with `BCO_V17_EXTRA=1` also real BodyHands helper hits and one base helper call per cold miss for v1.7+ variants.
- Chat/actions: input dispatch/base passes/visible frames; `fragmentText`/`GetWrapTextSize`; send/queue; append/display/receive; log bounds; equip steps and `CharacterRefresh`; repeated dialog build/sort/map.
- Cross-cutting: no module/hook/patch regressions (v1.8.0: 7 modules / 18 hooks and 8 gated skip fast paths, no `DialogInventoryBuild`/`ChatRoomChatInputChangeHandler` hook, no `warmup` module), `menu-cache.helperDerived` cache estimates, compatibility snapshots, console errors/warnings, memory estimates separate from whole-page heap.
- Distinguish BCO overhead from required game work (`CharacterRefresh`, DOM build) and from network/server latency. Report medians and p95, n, environment and evidence level; include neutral or worse results honestly.
- State which baseline could not run a feature (for example v1.0/v1.3 have no helper derived-state cache and no addon gate; `addon check` is `n/a`) instead of inventing numbers.

## Validation rules

- Ensure the harness actually exercises the changed code: check flags like `fastPathHits`/`baseCalls` (including `helperDerived.effect` and `.pose`, and unchanged non-helper counters), equality checks and cache hit/miss counts.
- A benchmark that excludes important work (for example timing only the hook return but skipping the game refresh) is misleading; state what is excluded.
- Check DRAFT markers are removed from the new release results; record the final artifact hash and version.
- For methodology changes, update `benchmarks/methodology.md` in the same task.
