---
name: browser-runtime-profiling
description: Use when measuring BCO main-thread cost, long tasks or live R135 interaction timing in headless Chrome. Covers the v1.6 chat/action harness and honest limits.
---

# Browser Runtime Profiling

Use this skill for live-page timing, long-task observation and interaction checks.

## Environment and limits

- Chrome/Edge headless via raw CDP: `--headless=new --disable-gpu`, fresh browser profile per variant.
- Live page: `https://www.bondageprojects.elementfx.com/R135/BondageClub/` — **not logged in**, seeded synthetic player (fixed `Math.random` seed, 420 owned appearance items, 8 outfits). This is not logged-in gameplay, not real addons, not real user hardware.
- Compare against plain R135 and v1.6.0 (`633fee1`) in the same run, each from its committed artifact (`git:<sha>:dist/bco.user.js`) with a fresh browser profile. The current harness is `scripts/benchmark-live-v161.mjs` (event-to-visible input, chat/action timings, simulated-addon mode); `benchmark-live-v16.mjs` and `benchmark-live-v15.mjs` remain historical.

## Main harness (v1.6)

```bash
node scripts/build.mjs
BCO_V161_VARIANTS='plain=none;v1.6.0=git:633fee1;candidate=file:dist/bco.user.js' \
BCO_V161_CHAT_SAMPLES=24 BCO_V161_WRAP_ROUNDS=8 BCO_V161_ACTION_SAMPLES=12 \
BCO_V161_GAP_MS=250 BCO_V161_OUT=benchmarks/v1.6.1-live-raw.json \
  node scripts/benchmark-live-v161.mjs

BCO_V161_ADDON=1 BCO_V161_VARIANTS='plain=none;v1.6.0=git:633fee1;candidate=file:dist/bco.user.js' \
BCO_V161_OUT=benchmarks/v1.6.1-addon-raw.json node scripts/benchmark-live-v161.mjs
```

Env: `BCO_V161_VARIANTS` (`label=kind:value` entries; kind `none`, `git` or `file`), `BCO_V161_CHAT_SAMPLES` (default 24), `BCO_V161_WRAP_ROUNDS` (default 8), `BCO_V161_ACTION_SAMPLES` (default 12), `BCO_V161_GAP_MS` (default 250), `BCO_V161_OUT`, `BCO_V161_ADDON=1` (simulated external Mod SDK hooks on fast-path targets), `BCO_V161_SKIP_CHAT`, `BCO_V161_SKIP_ACTION`, `BCO_BROWSER`. Details and limitations are in `benchmarks/methodology.md`.

The harness measures on the real R135 page with a seeded synthetic player (420 owned appearance items, 8 outfits, 27 appearance entries), synthetic room/sender and a fixed chat layout box:
- chat input single/burst dispatch, base-handler pass counts and frame waits;
- `fragmentText`, `GetWrapTextSize` and `DrawTextWrap` unique/repeated calls with base-call and `measureText` counters;
- send prep, empty `ServerSendQueueProcess`, `ServerSend` early-return hook overhead;
- `ChatRoomAppendChat` pure and leading-separator appends, `ChatRoomMessageDisplay` and full `ChatRoomMessage` receive pipelines;
- active log bounds, message order, reply/archive lookups and long/short input correctness;
- Appearance equip sequence and steps (`InventoryAllow`, `CharacterRefresh`, `DialogInventoryBuild`), repeat build, remove/wear/refresh/rebuild approximation, `InventoryDisallow` loop, direct `InventoryAllow`, appearance map/sort repeat equality and hits;
- startup/module/hook/registration/cache/compat snapshots, console errors/warnings, whole-page heap checkpoints and BCO cache estimates separately.

The older `scripts/benchmark-live-v15.mjs` (menus, long tasks, optional warm-up probe) remains for historical v1.5.1 evidence. It includes rAF interval proxies around menu work and warm-up stats only if a `warmup` module is registered; production since v1.5.1 registers none.

## Warm-up and background interference checks

- In v1.5.1, confirm from diagnostics that there is no `warmup` module and no `DialogInventoryBuild` hook, and that `DialogInventoryBuild` plus input events schedule no idle callback, timer or preview/image work.
- If the optional disabled `warmup` source is ever redesigned and registered, confirm `selectionPending` > 0 right after `DialogInventoryBuild` and `taskSlices` unchanged by the hook return, inspect `deferredInteraction`, verify no warm-up slices during the quiet window, confirm `maxTaskMs` stays near the `WARMUP_TASK_BUDGET_MS` target and report headless idle limits honestly.
- Check `BCO.getDiagnostics().compat` snapshot exists and no external hooks are present in this run.

## Reading results

- In v1.6, `ChatRoomAppendChat`/`ChatRoomMessageDisplay`/`ChatRoomMessage` should be close to plain R135 medians; a return to multiple milliseconds means retention is detaching before the base append or another main-thread layout was added.
- `ServerSend` early-return medians show hook overhead only; they do not measure network sends. Input frame waits include display refresh (~16–17 ms); the v1.6.1 harness records event-to-handler-completion and event-to-visible-frame timing so rAF deferral is visible in the result.
- Action harness uses a scripted approximation of struggle-success apply, not the real `DialogStruggleStop` minigame. `CharacterRefresh` is required base work; compare it against plain before blaming BCO.

- Report n, median, min, max/mean and spread. A single sample is not evidence.
- `CharacterRefresh` is required game work and dominates equip timing; distinguish it from BCO-added steps.
- rAF intervals are a headless proxy, not FPS. CDP heap includes the game/browser and GC noise; not BCO memory.
- If a probe is skipped or a run fails, say so; do not fill numbers from an earlier run.
- Write a new versioned report (for example `benchmarks/v1.5.1-live-results.md`) after the final build, including artifact hashes for both variants. Do not overwrite historical reports or remove historical DRAFT context by replacing an old report with a newer run. Remove DRAFT markers only from the new report once final.
