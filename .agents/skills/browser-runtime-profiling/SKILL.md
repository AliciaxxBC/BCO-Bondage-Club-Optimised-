---
name: browser-runtime-profiling
description: Use when measuring BCO main-thread cost, long tasks or live R135 interaction timing in headless Chrome. Explains the v1.5 harness (v1.5.1 has no production warm-up) and honest limits.
---

# Browser Runtime Profiling

Use this skill for live-page timing, long-task observation and interaction checks.

## Environment and limits

- Chrome/Edge headless via raw CDP: `--headless=new --disable-gpu`, fresh browser profile per variant.
- Live page: `https://www.bondageprojects.elementfx.com/R135/BondageClub/` — **not logged in**, seeded synthetic player (fixed `Math.random` seed, 420 owned appearance items, 8 outfits). This is not logged-in gameplay, not real addons, not real user hardware.
- Compare against the verified previous release artifact in the same run. For v1.5.1 the baseline is v1.2.0: `BCO_V14_GIT_REF=cf895db` (`git show cf895db:dist/bco.user.js`). The harness output keys remain `v14`/`v15` for historical reasons.

## Main harness

```bash
node scripts/build.mjs
BCO_V14_GIT_REF=cf895db BCO_V15_LIVE_OUT=benchmarks/v1.5.1-live-raw.json \
  node scripts/benchmark-live-v15.mjs
```

Without the env overrides the harness defaults to the historical v1.5.0 comparison (baseline `6eebf7d`, output `benchmarks/v1.5-live-raw.json`); do not run that default for a new release.

Env: `BCO_BROWSER`, `BCO_V14_ARTIFACT` / `BCO_V14_GIT_REF`, `BCO_V15_ARTIFACT`, `BCO_V15_LIVE_OUT`, `BCO_V15_APPLY_SAMPLES` (default 12), `BCO_V15_APPLY_GAP_MS` (default 300), `BCO_V15_WARM_WAIT_MS` (default 45000), `BCO_V15_SKIP_WARMING_PROBE=1`, `BCO_V15_SIMULATE_INPUT=0`. Details are in `benchmarks/methodology.md`.

The harness measures:
- startup/module/hook/registration/cache/sort correctness and console errors;
- real R135 Appearance equip sequence on Cloth (`InventoryAllow`, `CharacterAppearanceSetItem`, `CharacterRefresh`, `DialogInventoryBuild`, `AppearancePreviewBuild`, `AppearanceMenuBuild`) in two sample batches: cold/right after Cloth open, and a second batch after the warm-wait check (for v1.5.1 this returns at once because there is no production warm-up module; the label is not a warmed-versus-unwarmed comparison);
- dialog item-grid/struggle-apply sequence (`DialogInventoryBuild`, `InventoryDisallow` loop, `InventoryRemove`, `InventoryWear`, `CharacterRefresh`, rebuild);
- menu first/repeat opens, sort, appearance hits/misses and helper fast-path hits/base calls;
- warm-up stats snapshots only when a `warmup` module is registered (v1.5.1 has none, so they are `null`), plus long tasks (`PerformanceObserver('longtask')`), rAF interval proxies around repeated work;
- whole-page CDP heap at checkpoints plus BCO cache estimates separately;
- optional warm-off vs warm-on Cloth preview readiness probe. In v1.5.1 both sessions run the same build (no warm-up); any difference is load noise.

## Warm-up interference checks (optional disabled source / historical v1.5.0 only)

- In v1.5.1, confirm from diagnostics that there is no `warmup` module and no `DialogInventoryBuild` hook, and that `DialogInventoryBuild` plus input events schedule no idle callback, timer or preview/image work.
- If the optional disabled `warmup` source is ever redesigned and registered, confirm `selectionPending` > 0 right after `DialogInventoryBuild` and `taskSlices` unchanged by the hook return, inspect `deferredInteraction`, verify no warm-up slices during the quiet window, confirm `maxTaskMs` stays near the `WARMUP_TASK_BUDGET_MS` target and report headless idle limits honestly.
- Check `BCO.getDiagnostics().compat` snapshot exists and no external hooks are present in this run.

## Reading results

- Report n, median, min, max/mean and spread. A single sample is not evidence.
- `CharacterRefresh` is required game work and dominates equip timing; distinguish it from BCO-added steps.
- rAF intervals are a headless proxy, not FPS. CDP heap includes the game/browser and GC noise; not BCO memory.
- If a probe is skipped or a run fails, say so; do not fill numbers from an earlier run.
- Write a new versioned report (for example `benchmarks/v1.5.1-live-results.md`) after the final build, including artifact hashes for both variants. Do not overwrite historical reports or remove historical DRAFT context by replacing an old report with a newer run. Remove DRAFT markers only from the new report once final.
