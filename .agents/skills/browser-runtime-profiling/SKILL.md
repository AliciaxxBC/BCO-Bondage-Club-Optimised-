---
name: browser-runtime-profiling
description: Use when measuring BCO main-thread cost, long tasks, warm-up slices or live R135 interaction timing in headless Chrome. Explains the v1.5 harness and honest limits.
---

# Browser Runtime Profiling

Use this skill for live-page timing, long-task observation and warm-up interference checks.

## Environment and limits

- Chrome/Edge headless via raw CDP: `--headless=new --disable-gpu`, fresh browser profile per variant.
- Live page: `https://www.bondageprojects.elementfx.com/R135/BondageClub/` — **not logged in**, seeded synthetic player (fixed `Math.random` seed, 420 owned appearance items, 8 outfits). This is not logged-in gameplay, not real addons, not real user hardware.
- Always compare the verified baseline artifact (v1.4 `git show 6eebf7d:dist/bco.user.js`) with the final candidate `dist/bco.user.js` in the same run.

## Main harness

```bash
node scripts/build.mjs
node scripts/benchmark-live-v15.mjs
```

Env: `BCO_BROWSER`, `BCO_V14_ARTIFACT` / `BCO_V14_GIT_REF`, `BCO_V15_ARTIFACT`, `BCO_V15_LIVE_OUT` (default `benchmarks/v1.5-live-raw.json`), `BCO_V15_APPLY_SAMPLES` (default 12), `BCO_V15_WARM_WAIT_MS` (default 45000), `BCO_V15_SKIP_WARMING_PROBE=1`, `BCO_V15_SIMULATE_INPUT=0`. Details are in `benchmarks/methodology.md`.

The harness measures:
- startup/module/hook/registration/cache/sort correctness and console errors;
- real R135 Appearance equip sequence on Cloth (`InventoryAllow`, `CharacterAppearanceSetItem`, `CharacterRefresh`, `DialogInventoryBuild`, `AppearancePreviewBuild`, `AppearanceMenuBuild`) in two scenarios: cold/right after Cloth open (warm-up active) and after a bounded warm wait;
- dialog item-grid/struggle-apply sequence (`DialogInventoryBuild`, `InventoryDisallow` loop, `InventoryRemove`, `InventoryWear`, `CharacterRefresh`, rebuild);
- menu first/repeat opens, sort, appearance hits/misses;
- warm-up stats before/after, task slices, max/avg task ms, deferrals, max budget overruns;
- long tasks (`PerformanceObserver('longtask')`), rAF interval proxies around repeated work;
- whole-page CDP heap at checkpoints plus BCO cache estimates separately;
- optional warm-off vs warm-on Cloth preview readiness probe.

## Warm-up interference checks

- Confirm `selectionPending` > 0 right after `DialogInventoryBuild` and `taskSlices` unchanged by the hook return (no sync work).
- Use a synthetic `pointerdown` before samples (default) and inspect `deferredInteraction` / whether warm-up slices occur during the interaction-quiet window.
- Confirm `maxTaskMs` stays near the `WARMUP_TASK_BUDGET_MS` target. Headless `requestIdleCallback` often fires only on timeout (`noIdleSlices`); report that honestly.
- Check `BCO.getDiagnostics().compat` snapshot exists and no external hooks are present in this run.

## Reading results

- Report n, median, min, max/mean and spread. A single sample is not evidence.
- `CharacterRefresh` is required game work and dominates equip timing; distinguish it from BCO-added steps.
- rAF intervals are a headless proxy, not FPS. CDP heap includes the game/browser and GC noise; not BCO memory.
- If a probe is skipped or a run fails, say so; do not fill numbers from an earlier run.
- Replace the DRAFT `benchmarks/v1.5-live-results.md` with the final run only after the final build, including its artifact hash.
