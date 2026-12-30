# Current State

Verified snapshot. Source, `package.json` and `dist/bco.user.js` win over this file. Update after every release or substantial task. Keep live numbers here only.

## Release identity

- **Version:** 1.6.0 “PERFORMANCE EXTREME” (`src/shared/constants.js`, `package.json`, `package-lock.json`, artifact header).
- **Repository and branch:** `AliciaxxBC/BCO-Bondage-Club-Optimised-`, `main`.
- **Game target:** Bondage Club R135 (master source R136Alpha1); official Mod SDK v1.2.0.
- **Production artifact:** `dist/bco.user.js` — 187,350 bytes (36,584 bytes gzip, 5,570 lines), sha256 `7b8e3c5aa09c19dc8efaf5b1c6b0e526a810f02b736aa6292f61b912200d3236`.
- **Comparison baselines:** v1.2.0 `cf895db` artifact 116,784 bytes, sha256 `90ad856a8ee86a52e4eae2fbd5d7834ded46c10a1f4d2ed4be7d47446b33e72f`; v1.5.1 `ab4b1a3` artifact 175,835 bytes, sha256 `13e20c6e603d4295560fb66f2d2ad62c8f49beb56dac9690ab95fceeea34b49e`.
- **Release commit:** the v1.6.0 release commit is the top commit on `main` (`git log -1 --format=%H`); verify with `node scripts/verify-dist.mjs --remote`.
- **Size guard:** `scripts/verify-dist.mjs` limit stays 256 KB for the readable build; current artifact is about 188 KB.

## Architecture

- **8 modules / 17 SDK hooks** in production, one `BCO` registration, no `patchFunction`, no bundled SDK copy.
- Modules in order: `chat-retention`, `memory`, `rendering`, `rendering-text`, `runtime`, `networking`, `menu-cache`, `menu-preload`.
- **Chat retention (v1.6):** prune AFTER the base `ChatRoomAppendChat` in batches of 25 (`CHAT_PRUNE_BATCH_MESSAGES`). Active unprotected window stays 50–74, exactly 50 at batch boundaries. Pruning before base append caused a second browser layout inside R135 append. Collapsed sections remain protected; an append that uncollapses a section skips pruning that append. Reply-click capture is scoped to `#chat-room-reply-indicator`, with rebind after `ChatRoomClearAllElements` recreates the wrapper.
- **Input coalescing compatibility (v1.6):** all seven skip/defer fast paths use the addon compatibility gate. With an external hook/patch, the input coalescer runs each event synchronously.
- **Other v1.6 changes:** `InventoryReplaceAppearance` helper validates input/output snapshots in one pass per side and does not read `Asset` for non-helper calls; echo monitor scans new `MsgId`s in reverse and skips an empty pending list; send monitor uses shared limit constants; server-state uses the shared queue reader with no module-global queue reference; server queue gate only checks when the queue is empty; menu preload stops on timeout-only/no-deadline idle instead of retrying during play; input resize uses the compat gate.
- **Preview warm-up remains removed from production.** `src/entry/userscript.js` does not import `warmup`; assets remain an optional, disabled experiment. No new cache, provider, timer, polling loop or module was added in v1.6.
- No UI, settings, public API additions or protocol changes.

## Verification

- **Tests:** 42 test files / 727 tests passed (`npm run check`, Vitest 5.1.2, JSDOM 31.3.0); 19/19 distribution checks passed on the final artifact.
- **AI infrastructure:** `node scripts/check-ai-infra.js` clean on the final docs.
- **Benchmarks on final build:** `benchmarks/v1.6-live-results.md` + `benchmarks/v1.6-live-raw.json` (plain R135, v1.2.0, v1.5.1, v1.6.0; exact artifact hashes recorded). Historical reports are unchanged.

## Performance snapshot

**Evidence level: headless Chrome on live R135, not logged in, seeded synthetic player/room, one run per variant, 2026-12-30.** Local synchronous script timings; excludes network and server.

- **Chat:** candidate vs v1.5.1 medians — append pure 2.4 → 0.7 ms, leading-separator append 2.4 → 0.4 ms, `ChatRoomMessageDisplay` 6.5 → 1.7 ms, `ChatRoomMessage` receive 6.9 → 1.7 ms; input burst of 8 events 0.3 ms with 1 base pass (plain 8.0 ms / 8 passes). Candidate is within 0.1–0.3 ms of plain R135 for append/display/receive. Active messages end at 70/65/65 (bound 50–74).
- **Text wrap:** repeated `fragmentText`/`GetWrapTextSize` do 0 base calls and 0 `measureText` calls; unique misses match plain call/measure counts within noise. Chat does not use these helpers.
- **Actions:** candidate vs v1.5.1/plain medians — equip total 78.1 vs 77.2 / 84.4 ms; repeat `DialogInventoryBuild` 21.5 vs 18.0 / 26.4 ms; selection total 22.0 vs 24.2 / 32.6 ms; grid remove/wear/refresh/rebuild total 93.7 vs 99.8 / 105.8 ms. `CharacterRefresh` (59.1 ms equip, ~76% of total) and ~16–20 ms game DOM build remain base-game work. Appearance map 0.3 ms and sort 0.3 ms (fast); helper 18,971 fast hits / 122 base calls (v1.5.1 18,909 / 122). Action deltas are one noisy headless run; not a guarantee and mixed vs v1.5.1.
- **Startup/correctness:** candidate 1.6.0 / 8 modules / 17 SDK hooks / 0 patches / 1 registration; 0 captured errors/warnings; input, chat flow, history, appearance-map/sort equality, equip and dialog-grid checks all passed; compat available with no external targets; `menu-preload` 11/11 in this run (timeout-only idle stop is unit-tested, desktop genuine idle NOT TESTED live).
- **Queue/send:** 2,000 empty queue pumps 2.1 ms candidate vs 1.4 ms v1.5.1 and 3.0 ms plain, 0 base pumps vs 24,000 plain (run noise; queue path unaffected). `ServerSend` early-return 6.3 ms candidate vs 6.5 ms v1.5.1, 6.3 ms v1.2 and 2.8 ms plain (~1.7 µs/call overhead over plain; excludes network).
- **Memory:** estimated BCO cache bytes 419,298 B (appearance 67,534 B; text 351,764 B), unchanged from v1.5.1; 0 pressure events/evictions/room clears. Whole-page CDP heap not normalized: plain 42.0 MB, v1.2 70.2 MB, v1.5.1 40.8 MB, candidate 43.9 MB (GC noise, not BCO memory). No new cache.
- **Limits:** headless no-GPU, synthetic player/DOM, one run, no real addons, no Violentmonkey, no real hardware. Live logged-in gameplay, desktop genuine idle, real addon installs, real CRABS/BCX/BCTweaks combinations and interaction feel are **NOT TESTED**.

## Compatibility

- CRABS/BCX: source-inspected earlier; no real install tested. BCTweaks: source not inspected.
- Automated simulation: external hooks before/after BCO, outer/inner priority, external errors, patches, removal/unload, late addon detection, external `ChatRoomChatInputChangeHandler`, reply-listener rebind after clear (`tests/integration/v15-addon-compat.test.js`, `tests/integration/bco.integration.test.js`, `tests/compat/addon-compat.test.js`).
- One shared `targetIsExclusive` helper: missing compat service (standalone tests) keeps the fast path; malformed/throwing service delegates; lazy metadata refresh every `ADDON_COMPAT_REFRESH_MS` (2 s), no per-interaction scan. Up to 2 s late-addon detection delay remains a documented trade-off.
- Live logged-in gameplay and real addons: **NOT TESTED**.

## Current task and next action

v1.6.0 is the current release; see [`../PROGRESS.md`](../PROGRESS.md) for history and [`TASK-HANDOFF.md`](TASK-HANDOFF.md). No active checkpoint. Remaining risk: live logged-in gameplay, real desktop interaction feel, real addon installs and Violentmonkey install are **NOT TESTED**.
