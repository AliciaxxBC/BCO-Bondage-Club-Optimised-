# BCO Benchmark Methodology

This file describes how BCO performance evidence is produced and what each number means. Historical reports remain in `benchmarks/` for their original versions; old scripts are not run against newer artifacts.

## Evidence levels

1. **Source inspection** — tracing R135 functions and call chains.
2. **Unit tests** — Vitest with fake contexts (JSDOM environment).
3. **Integration simulation** — the built userscript in the R135-faithful JSDOM simulator.
4. **Headless browser proxy** — `scripts/benchmark-browser.mjs` (layout proxy) and `scripts/benchmark.mjs` (JSDOM chat/render/runtime/memory).
5. **Headless live R135 page** — headless Chrome/Edge via CDP on `https://www.bondageprojects.elementfx.com/R135/BondageClub/` with a seeded synthetic player, synthetic room and (for the focused harness) a synthetic online target. **Not logged in**, no real addons, no real user hardware.
6. **Live logged-in gameplay** — only when actually observed.

BCO never reports headless or simulated results as live gameplay. Real network/server latency, GPU timing, real CROND/BCX installations and Violentmonkey installation are **NOT TESTED** unless explicitly observed.

## Environment

- Windows, Git Bash; Node v26.x; Chrome/Edge stable headless (`--headless=new --disable-gpu`, fresh profile per variant, 1600x1000 window via CDP).
- Each variant runs in its own fresh page/profile inside one harness session. Variant order can be rotated across repeated runs to reduce order effects.
- The live page is R135 with its official Mod SDK v1.2.0.

## Variants and artifact identities

Variants use `name=none`, `name=git:<ref>[:path]` (default path `dist/bco.user.js`, read with `git show`) or `name=file:<path>` (resolved from the repository root).

For the v1.8.0 rebuild:

| Variant | Identity | Notes |
| --- | --- | --- |
| `plain` | none | Unmodified R135 page |
| `v1.0` | `git:11d6b64` | FAST A, v1.0.0, commit `11d6b64e4168d59fc6001c429d194426c0c3c9cb` |
| `v1.3` | `git:d3ad7eb` | FAST B, v1.3.0, commit `d3ad7ebe216a82278cb0be7c4f6177875a095b37` |
| `v1.7.1` | `file:<saved bundle>` | Current BCO v1.7.1 working tree rebuilt after the rebuild overwrote the prebuilt `dist`; bundle bytes/sha256 are recorded in each raw JSON and the reports |
| `v1.8.0` | `file:dist/bco.user.js` | Final rebuilt artifact |

Every raw JSON records each variant's byte size and sha256; final reports repeat them. Historical releases used earlier references (`cf895db` v1.2.0, `ab4b1a3` v1.5.1, `633fee1` v1.6.0, `f75b40f` v1.6.1, `879c626` v1.7.0).

## Harnesses

### Focused helper/menu harness — `scripts/benchmark-live-v17.mjs`

Headless Chrome on live R135 with seeded synthetic player (420 owned appearance items, 8 outfits) and a synthetic online target, not logged in. Measures:

- repeated `InventoryAllow` validation helper path through cached `CharacterLoadEffect`/`PoseRefresh`: helper fast-path hits, base calls, per-check timing;
- synthetic struggle frames (`StruggleMinigameWasInterrupted`) and scripted restriction-apply sequence: `CharacterRefresh` calls, `InventoryReplaceAppearance` hits, digest/struggle/apply output equality against base;
- with `BCO_V17_EXTRA=1`: real BodyHands asset pair helper loop (base effect/pose calls, all outputs true) and cold helper-miss loop (one base effect + pose call per sample);
- startup module/hook counts, `helperDerived` effect/pose hits/base calls, cache estimates, console errors/warnings and network sends.

Environment variables:

- `BCO_V17_VARIANTS` — `;`-separated `name=none | name=git:<ref>[:path] | name=file:<path>`
- `BCO_V17_SAMPLES` — helper/apply samples per variant (default 12, range 3–30)
- `BCO_V17_FRAMES` — struggle frames per sample (default 120, range 20–600)
- `BCO_V17_GAP_MS` — pause between samples (default 50, 0–3000)
- `BCO_V17_EXTRA=1` — add BodyHands and cold-miss loops; `BCO_V17_EXTRA_ONLY=1` runs only those loops
- `BCO_V17_OUT` — raw JSON path (resolved from repository root)
- `BCO_BROWSER` — Chromium executable override

Limits: scripted struggle-apply is an approximation of the real `DialogStruggleStop` minigame; timing resolution is coarse (~0.1 ms medians); not logged-in gameplay.

### Chat/action harness — `scripts/benchmark-live-v161.mjs`

Headless Chrome on live R135 with seeded synthetic player (420 owned appearance items, 8 outfits, 27 appearance entries), synthetic room/sender and fixed chat layout box, not logged in. Measures:

- **Input:** single/burst dispatch to `ChatRoomChatInputChangeHandler`, base-handler pass counts, event-to-visible frame wait and immediate visibility. This shows the old v1.0/v1.3 rAF input delay versus the immediate v1.6.1+ path.
- **Rendering text:** `fragmentText`, `GetWrapTextSize`, `DrawTextWrap` unique/repeated calls with base-call and `measureText` counters.
- **Sending/queue:** send prep, local send prep, empty `ServerSendQueueProcess` x2000, `ServerSend` early-return hook overhead x2000 (hook overhead only, not network latency).
- **Chat receive:** pure and leading-separator `ChatRoomAppendChat`, `ChatRoomMessageDisplay`, full `ChatRoomMessage` receive pipeline, active log bounds/order/reply/archive checks.
- **Actions:** Appearance equip sequence and step timings (`InventoryAllow`, `CharacterRefresh`, `DialogInventoryBuild`, first-frame wait), repeat dialog build, `InventoryDisallow` loop, direct `InventoryAllow`, selection/status, remove/wear/refresh/rebuild scripted approximation, appearance-map and sort repeat equality/hits, `CharacterRefresh` call counts.
- **Snapshots:** startup modules/hooks/registrations, cache and compat snapshots, diagnostics counters, console errors/warnings, whole-page heap checkpoints and BCO cache estimates separately.

Environment variables:

- `BCO_V161_VARIANTS`, `BCO_V161_CHAT_SAMPLES` (default 24), `BCO_V161_WRAP_ROUNDS` (default 8), `BCO_V161_ACTION_SAMPLES` (default 12), `BCO_V161_GAP_MS` (default 250), `BCO_V161_OUT`, `BCO_BROWSER`
- `BCO_V161_ADDON=1` — installs simulated external Mod SDK hooks on fast-path targets (simulation, not a real addon install)
- `BCO_V161_SKIP_CHAT=1`, `BCO_V161_SKIP_ACTION=1` — skip a section

Limits: JSDOM-free real page but synthetic player/room; DOM timings still include headless browser work; action timings are dominated by required base `CharacterRefresh`; scripted apply is not the real struggle minigame; no real network/server latency.

### Proxies and historical scripts

- `npm run benchmark:browser` — headless Chromium layout proxy -> `benchmarks/browser-results.md`.
- `node --expose-gc scripts/benchmark.mjs` — JSDOM chat/render/runtime/memory -> `benchmarks/results.md`.
- Historical scripts kept for their own versions: `scripts/benchmark-v11.mjs`, `scripts/benchmark-v12.mjs`, `scripts/benchmark-v13.mjs`, `scripts/benchmark-v13-report.mjs`, `scripts/benchmark-live-v13.mjs`, `scripts/benchmark-live-v16.mjs`.
- Deleted in v1.8.0 with the dead preview-warm-up experiment: scripts/benchmark-v14.mjs, scripts/benchmark-v15.mjs, scripts/benchmark-v14-report.mjs, scripts/benchmark-live-v14.mjs and scripts/benchmark-live-v15.mjs (the last two still probed the removed warmup module). Existing v1.4/v1.5 reports remain as historical evidence only; their commands are no longer runnable.

## Run discipline for v1.8.0

- Three runs per harness with rotated variant order: run 1 `plain,v1.0,v1.3,v1.7.1,v1.8.0`; run 2 `v1.8.0,v1.7.1,v1.3,v1.0,plain`; run 3 `v1.3,plain,v1.8.0,v1.0,v1.7.1`.
- Settings: helper harness `SAMPLES=12 FRAMES=120 GAP_MS=50 EXTRA=1`; chat/action harness `CHAT_SAMPLES=24 WRAP_ROUNDS=8 ACTION_SAMPLES=12 GAP_MS=250`.
- Raw JSON saved as `benchmarks/v1.8-v17-raw-1.json` through `-3` and `benchmarks/v1.8-v161-raw-1.json` through `-3`.
- Reports: `benchmarks/v1.8-live-results.md` and `benchmarks/v1.8-regression-results.md`, produced from the final build. Values, hashes and test counts are mirrored only in `AI/CURRENT-STATE.md` and those reports.
- The prebuilt v1.7.1 `dist/bco.user.js` was overwritten by the first rebuild before it could be copied. The v1.7.1 baseline was rebuilt from the v1.7.1 working-tree source; its bytes differ slightly from the earlier recorded 213,637-byte artifact, and this report records the rebuilt bundle's bytes/sha256 explicitly rather than claiming the original hash.

## Reporting rules

- Report n, median, p95/min/max or spread, environment and evidence level.
- Distinguish required game work (`CharacterRefresh`, DOM build, canvas) from BCO-added work and from network/server latency.
- Neutral results are valid; report regressions and missing data honestly. Mark unmeasured items **NOT TESTED**.
- Never claim an overall speed percentage, FPS or live-game result from headless/synthetic evidence.
