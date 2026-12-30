# Current State

Verified snapshot. Source, `package.json` and `dist/bco.user.js` win over this file. Update after every release or substantial task. Keep live numbers here only.

## Release identity

- **Version:** 1.5.1 (`src/shared/constants.js`, `package.json`, `package-lock.json`, artifact header).
- **Repository and branch:** `AliciaxxBC/BCO-Bondage-Club-Optimised-`, `main`.
- **Game target:** Bondage Club R135 (master source R136Alpha1); official Mod SDK v1.2.0.
- **Production artifact:** `dist/bco.user.js` — 175,835 bytes (34,296 bytes gzip, 5,271 lines), sha256 `13e20c6e603d4295560fb66f2d2ad62c8f49beb56dac9690ab95fceeea34b49e`.
- **Comparison baseline:** v1.2.0 commit `cf895db` artifact 116,784 bytes, sha256 `90ad856a8ee86a52e4eae2fbd5d7834ded46c10a1f4d2ed4be7d47446b33e72f`; previous release v1.5.0 commit `1a2012daa68c1d51d43af89f050f883e127fe190`.
- **Release commit:** the v1.5.1 release commit is the top commit on `main` (`git log -1 --format=%H`); verify with `node scripts/verify-dist.mjs --remote`.
- **Size guard:** `scripts/verify-dist.mjs` limit stays 256 KB for the readable build; current artifact is about 176 KB.

## Architecture

- **8 modules / 17 SDK hooks** in production, one `BCO` registration, no `patchFunction`, no bundled SDK copy.
- Modules in order: `chat-retention`, `memory`, `rendering`, `rendering-text`, `runtime`, `networking`, `menu-cache`, `menu-preload`.
- **Preview warm-up is removed from production (v1.5.1).** `src/entry/userscript.js` does not import `warmup`; there is no `DialogInventoryBuild` hook, no warm-up input listeners, no idle callbacks and no `image-warm.images` provider. `src/optimisations/warmup/`, `src/optimisations/images/`, `src/shared/warmup-scheduler.js` and their unit tests remain as an optional, disabled experiment.
- v1.5 features kept: addon compatibility gate on all six fast-path hooks, central cache manager, larger bounded caches, `menu-preload`, single-pass helper validation, bound collator, monitor trims.
- v1.5.1 fixes: appearance-map cache hits compare structured inputs directly (no signature string) and include `Asset` table length; echo monitor skips sender/`Player`/`Dictionary` reads when the pending list is empty; optional scheduler clears its handle after timeout/no-idle and does not re-arm on input events.
- No UI, settings, public API additions or protocol changes.

## Verification

- **Tests:** 42 test files / 704 tests passed (`npm run check`, Vitest 5.1.2, JSDOM 31.3.0); 19/19 distribution checks passed on the final artifact.
- **AI infrastructure:** `node scripts/check-ai-infra.js` clean on the final docs.
- **Benchmarks on final build:** `benchmarks/v1.5.1-live-results.md` + `benchmarks/v1.5.1-live-raw.json` (v1.2.0 vs v1.5.1, artifact hashes recorded). Historical `benchmarks/v1.5-*`, `v1.4-*` and earlier reports are unchanged; retained-optimisation Node synthetic numbers remain in `benchmarks/v1.5-synthetic-results.md`.

## Performance snapshot

**Evidence level: headless Chrome on live R135, not logged in, seeded synthetic player, n=12 equip/dialog samples, one run per variant, 2026-12-30.** Raw data records both artifact hashes. The harness keys `v14`/`v15` mean v1.2.0/v1.5.1 in this run.

- Appearance equip total median: cold 82.60 → 81.10 ms (−1.8%; mean 86.82 → 80.89 ms, −6.8%); second batch 88.60 → 72.80 ms (−17.8%; mean 87.53 → 74.56 ms, −14.8%). `CharacterRefresh` (54.1–58.0 ms median) dominates and is unchanged game work; cold total delta is close to run noise.
- `DialogInventoryBuild` median: cold 30.10 → 26.20 ms (−13.0%; mean 32.81 → 23.83 ms); second batch 25.50 → 16.00 ms (−37.3%; mean 29.17 → 17.43 ms). Scripted dialog apply total median 109.80 → 86.70 ms (−21.0%; mean 112.47 → 92.20 ms, −18.0%); single headless run, not a guaranteed gameplay speed-up.
- Menu steps (medians): Appearance first open 178.6 → 50.6 ms (n=1); Cloth open build 43.4 → 31.2 ms (n=1); Appearance reopen 32.4 → 1.4 ms (n=3); Cloth repeat build 41.1 → 15.9 ms (n=5); sort 1.5 → 0.1 ms (n=5).
- Startup/correctness: v1.2 6 modules / 14 hooks, v1.5.1 8 modules / 17 hooks; both 0 patches, 1 registration, 0 captured errors; v1.5.1 `menu-preload` 11/11, compatibility gate available with no external targets; appearance map/sort equality all true; no `warmup` module or `DialogInventoryBuild` hook.
- Root cause of the pre-v1.5.1 overhead: R135 `ImageCache._refreshCharactersForImage` (`Scripts/ImageCache.js:774-822`) marks characters wearing a loaded asset `MustDraw = true`. An earlier headless instrumentation probe of the v1.5.0 artifact (2,279-byte prefix with a stubbed 8 ms genuine-idle callback and a `_refreshCharactersForImage` wrapper) observed 53 task slices at the warm-wait checkpoint (81 by run end), 18 previews loaded, 63 character-refresh calls (41 for previews) and 18 `MustDraw` flags. That production path is removed. This final headless run grants no genuine idle and has no warm-up module in either variant; the warming probe showed no BCO preload difference (pages 9/18 on-demand load noise). Desktop genuine-idle behaviour is **NOT TESTED** live.
- Long tasks (whole page, not normalized): v1.2 47 / 4,321 ms total / 169 ms max; v1.5.1 49 / 3,935 ms / 120 ms max. Headless rAF proxy is noisy; no FPS claim.
- Cache estimate (not measured RAM): v1.5.1 final 61,214 B (appearance map 60,110 + helper snapshot 1,104; images/warmup 0, no providers); 0 pressure events/evictions. Whole-page CDP heap final 55.0 MB vs 71.4 MB (GC/whole-page noise, not BCO memory). v1.2 has no cache manager.
- Retained-optimisation Node synthetic evidence (`benchmarks/v1.5-synthetic-results.md`, same helpers/hooks): collator sort 1.407 → 0.076 ms/sort, helper validation 2.881 → 2.628 µs/call, appearance cache hit 0.325 vs 9.627 ms base.
- Live logged-in gameplay, real desktop idle/normal-tab play, real user hardware, real addon installs and Violentmonkey install: **NOT TESTED**.

## Compatibility

- CRABS/BCX: source-inspected earlier; no real install tested.
- BCTweaks: source not inspected.
- Automated simulation: external hooks before/after BCO, outer/inner priority, external errors, patches, removal/unload, late addon detection (`tests/integration/v15-addon-compat.test.js`, `tests/compat/addon-compat.test.js`).
- One shared `targetIsExclusive` helper: missing compat service (standalone tests) keeps the fast path; malformed/throwing service delegates; lazy metadata refresh every `ADDON_COMPAT_REFRESH_MS` (2 s), no per-interaction scan. Up to 2 s late-addon detection delay remains a documented trade-off.
- Live R135 checks use headless Chrome, not logged in, no addons; live logged-in gameplay: **NOT TESTED**.

## Current task and next action

v1.5.1 release verification and audit completed; see [`../PROGRESS.md`](../PROGRESS.md) for the history and [`TASK-HANDOFF.md`](TASK-HANDOFF.md). No active checkpoint after release. Remaining risk: live logged-in gameplay, real desktop interaction feel, real addon installs and Violentmonkey install are **NOT TESTED**.
