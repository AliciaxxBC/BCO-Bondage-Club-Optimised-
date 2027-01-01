---
name: browser-runtime-profiling
description: Use when measuring BCO main-thread cost, long tasks or live R135 interaction timing in headless Chrome. Covers the focused v1.7+ helper harness, the v1.6.1 chat/action harness and honest limits.
---

# Browser Runtime Profiling

Use this skill for live-page timing, long-task observation and interaction checks.

## Environment and limits

- Chrome/Edge headless via raw CDP: `--headless=new --disable-gpu`, fresh browser profile per variant.
- Live page: `https://www.bondageprojects.elementfx.com/R135/BondageClub/` — **not logged in**, seeded synthetic player (fixed `Math.random` seed, 420 owned appearance items, 8 outfits). This is not logged-in gameplay, not real addons, not real user hardware.
- Compare against plain R135 and the verified previous release in the same run. Variants are parsed as `name=none`, `name=git:<ref>[:path]` (uses `git show <ref>:dist/bco.user.js`) or `name=file:<path>`. For the v1.8.0 rebuild the five variants are plain, v1.0.0 (`git:11d6b64`), v1.3.0 (`git:d3ad7eb`), v1.7.1 (saved reconstructed working-tree bundle) and v1.8.0 (`file:dist/bco.user.js`).
- Each variant gets a fresh browser page/profile; rotate variant order across runs.

## Main harnesses

Focused helper/menu harness (other-player validation path; synthetic player and synthetic online target):

```bash
node scripts/build.mjs
BCO_V17_VARIANTS='plain=none;v1.0=git:11d6b64;v1.3=git:d3ad7eb;v1.7.1=file:<path>;v1.8.0=file:dist/bco.user.js' \
BCO_V17_SAMPLES=12 BCO_V17_FRAMES=120 BCO_V17_GAP_MS=50 BCO_V17_EXTRA=1 \
BCO_V17_OUT=benchmarks/v1.8-v17-raw-1.json \
  node scripts/benchmark-live-v17.mjs
```

Env: `BCO_V17_VARIANTS`, `BCO_V17_SAMPLES` (default 12, range 3–30), `BCO_V17_FRAMES` (default 120, range 20–600), `BCO_V17_GAP_MS` (default 50), `BCO_V17_OUT`, `BCO_BROWSER`, `BCO_V17_EXTRA=1` (adds real BodyHands helper and cold-miss loops), `BCO_V17_EXTRA_ONLY=1` (runs only those loops). Older versions without the helper cache (v1.0, v1.3) and without `helperDerived` stats report `n/a` in those focused rows while still contributing baseline timings and call counts.

Chat/action harness (use for all chat, render, queue and equip/renee changes):

```bash
BCO_V161_VARIANTS='plain=none;v1.0=git:11d6b64;v1.3=git:d3ad7eb;v1.7.1=file:<path>;v1.8.0=file:dist/bco.user.js' \
BCO_V161_CHAT_SAMPLES=24 BCO_V161_WRAP_ROUNDS=8 BCO_V161_ACTION_SAMPLES=12 \
BCO_V161_GAP_MS=250 BCO_V161_OUT=benchmarks/v1.8-v161-raw-1.json \
  node scripts/benchmark-live-v161.mjs

BCO_V161_ADDON=1 BCO_V161_VARIANTS='plain=none;v1.7.1=file:<path>;v1.8.0=file:dist/bco.user.js' \
BCO_V161_OUT=/tmp/bco-addon-smoke.json node scripts/benchmark-live-v161.mjs
```

Env: `BCO_V161_VARIANTS`, `BCO_V161_CHAT_SAMPLES` (default 24), `BCO_V161_WRAP_ROUNDS` (default 8), `BCO_V161_ACTION_SAMPLES` (default 12), `BCO_V161_GAP_MS` (default 250), `BCO_V161_OUT`, `BCO_V161_ADDON=1` (simulated external Mod SDK hooks on fast-path targets; not a real addon install), `BCO_V161_SKIP_CHAT`, `BCO_V161_SKIP_ACTION`, `BCO_BROWSER`. Details and limitations are in `benchmarks/methodology.md`.

The focused helper harness measures real R135 other-player/helper validation and restriction-apply: helper `CharacterLoadEffect`/`PoseRefresh` base calls and `helperDerived` hits, `InventoryReplaceAppearance`, `CharacterRefresh`, digest/struggle/apply equality, zero network sends, errors/warnings and cache accounting. The chat/action harness measures:
- chat input single/burst dispatch, base-handler pass counts and frame waits (event-to-visible);
- `fragmentText`, `GetWrapTextSize` and `DrawTextWrap` unique/repeated calls with base-call and `measureText` counters;
- send prep, empty `ServerSendQueueProcess`, `ServerSend` early-return hook overhead;
- `ChatRoomAppendChat` pure and leading-separator appends, `ChatRoomMessageDisplay` and full `ChatRoomMessage` receive pipelines;
- active log bounds, message order, reply/archive lookups and long/short input correctness;
- Appearance equip sequence and steps (`InventoryAllow`, `CharacterRefresh`, `DialogInventoryBuild`), repeat build, remove/wear/refresh/rebuild approximation, `InventoryDisallow` loop, direct `InventoryAllow`, appearance map/sort repeat equality and hits;
- startup/module/hook/registration/cache/compat snapshots, console errors/warnings, whole-page heap checkpoints and BCO cache estimates separately.

Historical scripts (`benchmark-live-v13/v14/v15/v16.mjs`) and historical reports remain for their original versions only.

## Interference and production-shape checks

- Confirm from diagnostics that production registers 7 modules / 18 hooks, no `warmup` module, no `DialogInventoryBuild` hook and no `ChatRoomChatInputChangeHandler` hook. Confirm that item interaction and input events schedule no preview/image work and no idle callback other than `menu-preload`'s single bounded prefetch step.
- Check `BCO.getDiagnostics().compat` snapshot exists and no external hooks are present unless simulated.
- Confirm `CharacterRefresh` is still one base call per ordinary action sample and BCO adds none.

## Reading results

- In chat paths, `ChatRoomAppendChat`/`ChatRoomMessageDisplay`/`ChatRoomMessage` should stay near plain R135 medians; a return to multiple milliseconds means retention is detaching before the base append or another main-thread layout was added.
- `ServerSend` early-return medians show hook overhead only; they do not measure network sends. Input frame waits include display refresh (~16–17 ms); event-to-handler and event-to-visible timings expose rAF deferral.
- For helper paths verify `fastPathHits` rise for repeated helper checks while `baseCalls` stay flat, non-helper calls do not change counters, real BodyHands hits keep base pose calls at 0, cold misses call base once per sample and results match the base game.
- Action harness uses a scripted approximation of struggle-success apply, not the real `DialogStruggleStop` minigame. `CharacterRefresh` is required base work; compare it against plain before blaming BCO.
- Report n, median, min, max/mean and spread. A single sample is not evidence. rAF intervals are a headless proxy, not FPS. CDP heap includes the game/browser and GC noise; not BCO memory.
- If a probe is skipped or a run fails, say so; do not fill numbers from an earlier run.
- Write a new versioned report (for example `benchmarks/v1.8-live-results.md`) after the final build, including artifact hashes/sizes for every variant. Never overwrite historical reports.
