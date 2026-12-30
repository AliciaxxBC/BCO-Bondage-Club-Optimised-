# Current State

Verified snapshot. Source, `package.json` and `dist/bco.user.js` win over this file. Update after every release or substantial task. Keep live numbers here only.

## Release identity

- **Version:** 1.5.0 (`src/shared/constants.js`, `package.json`, `package-lock.json`, artifact header).
- **Repository and branch:** `AliciaxxBC/BCO-Bondage-Club-Optimised-`, `main`.
- **Game target:** Bondage Club R135 (master source R136Alpha1); official Mod SDK v1.2.0.
- **Production artifact:** `dist/bco.user.js` — 218,993 bytes (42,121 bytes gzip, 6,583 lines), sha256 `ea8439e54d415be921260e27098b8659bd157e35a79e5bc497e370e00c3ee29f`.
- **Previous verified baseline:** v1.4.0 commit `6eebf7d84db00f6210571426190b0e5a08d625c6` (190,149 bytes, sha256 `a1fbeddcdb8e8293bc5c0e75678e34b993c95bba431ec1274d9b538a839ca152`).
- **Release commit:** the v1.5.0 release commit is the top commit on `main` (`git log -1 --format=%H`).
- **Size guard:** `scripts/verify-dist.mjs` limit raised from 200 KB to 256 KB because v1.5 adds unminified scheduler/compat modules (build stays `minify: false`).

## Architecture

- **9 modules / 18 SDK hooks**, one `BCO` registration, no `patchFunction`, no bundled SDK copy.
- Modules in order: `chat-retention`, `memory`, `rendering`, `rendering-text`, `runtime`, `networking`, `menu-cache`, `menu-preload`, `warmup`.
- v1.5 adds `src/shared/warmup-scheduler.js`, `src/shared/addon-compat.js`, `src/optimisations/images/preview-url.js`; shared `targetIsExclusive` gates the six fast-path hooks; `getDiagnostics()` includes `compat`; all URL limits live in `BCO_LIMITS`.
- Scheduler runs work only on genuine idle (`requestIdleCallback` with `didTimeout !== true`); timeout-only callbacks defer with no work and no retry timer, re-armed by the next request or input event. If `requestIdleCallback` is missing/throwing, warm-up stays off.
- No UI, settings, public API additions or protocol changes.

## Verification

- **Tests:** 42 test files / 710 tests passed (`npm run check`, Vitest 5.1.2, JSDOM 31.3.0); 19/19 distribution checks passed on the final artifact.
- **AI infrastructure:** `node scripts/check-ai-infra.js` clean on the final docs.
- **Benchmarks on final build:** `benchmarks/v1.5-synthetic-results.md`, `benchmarks/v1.5-live-results.md` (+ `benchmarks/v1.5-live-raw.json` with artifact hashes and `diag.compat`), regenerated `benchmarks/results.md` (JSDOM) and `benchmarks/browser-results.md` (headless layout proxy).
- Historical v1.3/v1.4 benchmark reports are unchanged.

## Performance snapshot

**Evidence level: headless Chrome on live R135, not logged in, seeded synthetic player, n=12 equip samples per scenario, one run per variant, 2026-12-30.**

- Appearance equip total median: cold 71.90 → 71.30 ms (−0.8%; mean 71.63 → 70.71 ms); after bounded wait 75.60 → 74.10 ms (−2.0%; mean 79.21 → 75.99 ms, −4.1%). `CharacterRefresh` (53.6–58.4 ms median) dominates and is unchanged game work. Totals are close to run noise.
- `DialogInventoryBuild` median: 17.80 → 17.40 ms cold; 17.80 → 15.70 ms after wait. Scripted dialog apply total median 113.70 → 88.10 ms (mean 110.48 → 88.55 ms, −19.9%); single headless run, not a guaranteed gameplay speed-up.
- Root-cause fix shown by counters/tests: v1.4 queued 27 previews synchronously (`pending` 27 at Cloth open, 35 after cold equips); v1.5 records a request only (`pending` 0, `selectionPending` 27) and ran 0 warm-up slices during the 12 cold equip samples (`deferredInteraction` 12). Headless granted no genuine idle: `deferredNoIdle` 1, `taskSlices` 0, `warmed` 0; no timeout slices and no retry timer.
- Live warming probe: BCO did no warm-up in headless (0 slices); no BCO preload difference observed. Genuine-idle selection/warming is covered by deterministic tests with simulated idle deadlines.
- Long tasks (whole page, not normalized): v1.4 56 / 4,603 ms total / 138 ms max; v1.5 56 / 4,293 ms / 107 ms max. Headless rAF proxy throttled/noisy; no FPS claim.
- Synthetic (Node): collator sort 1.407 → 0.076 ms/sort, helper validation 2.881 → 2.628 µs/call (0.91×), appearance cache hit 0.325 vs 9.627 ms base; see `benchmarks/v1.5-synthetic-results.md`.
- Live logged-in gameplay, desktop genuine-idle warming, real user hardware and real addon installs: **NOT TESTED**.

## Compatibility

- CRABS/BCX: source-inspected earlier; no real install tested.
- BCTweaks: source not inspected.
- Automated simulation: external hooks before/after BCO, outer/inner priority, external errors, patches, removal/unload, late addon detection (`tests/integration/v15-addon-compat.test.js`, `tests/compat/addon-compat.test.js`).
- One shared `targetIsExclusive` helper: missing compat service (standalone tests) keeps the fast path; malformed/throwing service delegates; lazy metadata refresh every `ADDON_COMPAT_REFRESH_MS` (2 s), no per-interaction scan. Up to 2 s late-addon detection delay remains a documented trade-off.
- Live R135 checks use headless Chrome, not logged in, no addons; live logged-in gameplay: **NOT TESTED**.

## Current task and next action

v1.5.0 release verification and audit completed; see [`../PROGRESS.md`](../PROGRESS.md) for the history and [`TASK-HANDOFF.md`](TASK-HANDOFF.md). No active checkpoint after release. Remaining risk: live logged-in gameplay, desktop genuine-idle warming, real addon installs and Violentmonkey install are **NOT TESTED**.
