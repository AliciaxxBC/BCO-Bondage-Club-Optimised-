# BCO — Release History

Detailed historical record. The current verified snapshot lives in [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md); benchmark evidence and raw data live in `benchmarks/`. This file is historical and is not the source of current facts.

## v1.8.0 — 2027-01-01 — CLEAN REBUILD: dead warm-up experiment removed, hot paths trimmed, v1.7.1 behaviour kept

### Rebuild decisions

- **Reference identity:** FAST A = v1.0.0, git `11d6b64e4168d59fc6001c429d194426c0c3c9cb` (4 modules, no SDK hooks); FAST B = v1.3.0, git `d3ad7ebe216a82278cb0be7c4f6177875a095b37` (8 modules, 17 hooks); baseline = v1.7.1 working tree (7 modules, 18 hooks). Full comparison is in [`docs/V18-CONTRACT.md`](docs/V18-CONTRACT.md).
- **Recovered and retained:** v1.0 bounded chat window/archive, chat history reuse and observation-only networking; v1.3 appearance-map cache, reused collator, helper `InventoryAllow` snapshot, idle text preload; v1.6.1 vanilla synchronous chat input and post-append batched retention; v1.7.0 helper derived-state cache; v1.7.1 BodyHands replay, lexical send-queue preference, reentrant disconnect guard with reason, bounded `Online-*` retention (128) and queued-echo expiry.
- **Stayed removed:** v1.0 `ChatRoomSendChat` history trim (broke R135 auto-punish `LastMessageLen`), v1.0/v1.3 rAF input coalescer (about 18 ms visible delay), pre-append pruning and timeout-only idle retries.
- **Removed in v1.8.0:** unused warm-up/image experiment (`src/optimisations/warmup/`, `src/optimisations/images/`, `src/shared/warmup-scheduler.js`), its unit tests, stale v1.4/v1.5 benchmark generators, `DialogInventoryBuild` in `HOOK_POLICIES`, image/warm-up constants and `images`/`warmup` cache categories. Soft budgets: menu 120 MiB, appearance 120 MiB, text 60 MiB.
- **Hot-path trims (no behaviour change):** diagnostics `+1` fast path and note budget check; echo eviction text precomputed and unchanged pending-count note skipped; send monitor calls echo tracker only for `ChatRoomChat`; addon-compat clock read inlined; helper miss inputs reuse frozen empty array; text-wrap controllers sync cache manager only when size/bytes changed; server-queue hook reads cached lexical queue first.
- **Production shape:** 7 modules / 18 SDK hooks / 8 gated skip fast paths; no `ChatRoomChatInputChangeHandler`, no `DialogInventoryBuild`, no warm-up; `CharacterRefresh` unhooked. No protocol, traffic, timer, polling or hook-order change.

### Verification and benchmarks

- **Version and build:** 1.8.0 in `src/shared/constants.js`, `package.json`, `package-lock.json`, artifact header. `dist/bco.user.js`: 212,101 bytes (40,174 gzip, 6,248 lines), sha256 `36b73daa3562271ea5573d05611c5fd61d6026ee5f6059c427db3199a3d6453d`.
- **Checks:** `npm run check` passed — build, 38/38 test files, 664/664 tests, distribution verify 19/19. `node scripts/check-ai-infra.js` passed. All AI maps, skills, workflows, contracts and release docs updated; the two in-repo reference copies were removed while the parent originals remain at `../BCO - Copy` and `../BCO - Copy (2)`.
- **Benchmarks (5 variants, 3 runs each, rotated order, headless Chrome 159 on live R135, synthetic player/room/target, not logged in):** [`benchmarks/v1.8-live-results.md`](benchmarks/v1.8-live-results.md) and [`benchmarks/v1.8-regression-results.md`](benchmarks/v1.8-regression-results.md); raw `benchmarks/v1.8-v17-raw-{1,2,3}.json` and `benchmarks/v1.8-v161-raw-{1,2,3}.json`. All runs ok with 0 errors/warnings; cross-variant helper digest equal; v1.8.0/v1.7.1/plain integrity true; v1.0/v1.3 fail only synchronous input immediacy as expected from their rAF coalescer.
- **Baseline note:** prebuilt v1.7.1 was overwritten before it was copied; the v1.7.1 variant is a rebuilt baseline from unchanged v1.7.1 source (213,957 bytes, sha256 `091b3e984d10f8918aadb2f35d92df7e80857157ad5b097aa3cde06743c864f1`). The recorded v1.7.1 artifact was 213,637 bytes, sha256 `e54134bf13433a65e1962edb0a12f8aec14fb6df236c17007a98bde5f6bda2bb`; the 320-byte difference is unexplained.
- **Key results (mean of 3 run medians):** helper apply v1.8.0 82.600 ms vs v1.7.1 85.433, v1.3 91.667, v1.0 107.133, plain 110.867 (v1.8.0 lower than v1.7.1 in all 3 runs); struggle 0.068 ms/frame vs 0.071/0.106/0.132/0.145; helper base effect/pose calls per 12 checks 0/0 vs v1.3 12/12; apply base effect/pose per 12 samples 12/12 (target refresh only) vs v1.3 3,804/3,804. Chat input 0 ms time-to-visible (vanilla, 8 passes/burst) for v1.8.0/v1.7.1, about 18 ms for v1.0/v1.3; display 1.6 vs 6.8/6.5 ms; receive 2.17 vs 7.07/8.30 ms; queue pump empty ×2000 1.000 vs v1.7.1 1.167, v1.3 1.300, v1.0 3.033. Equip 77.033 vs v1.3 83.100/v1.0 97.000; restraint 96.767 vs 102.633/131.600; repeated dialog build 18.167 vs 23.300/34.767; appearance map 0.3 vs 40.7/0.23; sort 0.333 vs 7.27/0.30. `CharacterRefresh` exactly 1 per action.
- **vs v1.7.1:** v1.8.0 wins apply and struggle in all 3 runs, queue pump and pure append; other chat/action aggregates are near parity with overlapping ranges, with some run medians higher (including +14.2 ms restraint and +11.5 ms dialog grid in run 2). Not a universal win on every noise-sensitive aggregate.
- **NOT TESTED:** live logged-in gameplay, real desktop interaction feel/hardware, real CRABS/BCX/BCTweaks installs and combinations, Violentmonkey install/update, real network/server latency or disconnect causes, live echo/pending/rate-limit/reconnect traffic scenarios, GPU timing and the real `DialogStruggleStop` minigame. Scripted struggle/apply is an approximation; networking logic is covered only by unit and integration tests.

## v1.7.1 — 2027-01-01 — SPEED AND STABILITY REGRESSION FIXES: BodyHands cache, helper misses, queue, diagnostics, retention

### Root causes and fixes

- **BodyHands helper cache dead path fixed:** v1.7.0 blanket-delegated `PoseRefresh` whenever the shared helper's old `PoseMapping.BodyHands` was truthy. Real R135 assets (`Transparentraincoat` with `AllowActivePose` containing `TapedHands` + `FuturisticMittens` with `SetPose: ["TapedHands"]`) produce `BodyHands = "TapedHands"`, so the pose cache never hit and added validation overhead for those targets. v1.7.1 validates the old mapping and replays R135's exact legacy delete on the validated old mapping object before assigning fresh outputs; if delete/assignment throws the base runs. No validation is weakened.
- **Helper miss path trimmed:** `CharacterLoadEffect` inputs read after a successful base; `PoseRefresh` captures only old fallback values before base and reads the rest after success; pose validation checks appearance/active pose before catalog scans; failed base calls store nothing.
- **Asset membership Set:** `InventoryReplaceAppearance` slow-path validation reuses a per-controller `Set` of current `Asset` entries keyed by table identity, length and first/last anchors instead of linear `Array.includes` per item.
- **Lexical send queue preference:** `src/shared/server-queue.js`, `src/optimisations/runtime/server-queue.js` and `src/optimisations/networking/server-state.js` prefer the game's lexical `ServerSendRateLimitQueue`; a window property is only a fallback. A window shadow cannot hide queued messages from idle-skip/echo logic. No protocol, ordering or rate-limit change.
- **Connection monitor:** reentrancy guard around `next(args)` so nested socket-close `ServerDisconnect()` is not double-counted/warned; records bounded reason (`lastDisconnectReason`, max 200 chars) and close flag (`lastDisconnectClose`) and includes reason in event/warn when present.
- **Bounded Online-* retention:** `memory/room-cleanup.js` keeps R135 `Online-*` character reuse across normal leaves while cached count ≤ `BCO_LIMITS.ONLINE_CHARACTER_CACHE_LIMIT` (128); calls base `CharacterDeleteAllOnline()` only above the limit (or if Character array missing). Hard exits unchanged; memo and room caches still clear every real room leave.
- **Queued echo expiry:** entries without `MsgId` expire after `NET_PENDING_CHAT_TTL_MS` only when the readable send queue no longer holds that exact payload; an unreadable queue keeps them conservatively. No timer added.
- **No evidence of BCO-caused real disconnects or server chat send delay:** protocol, socket, ordering and rate-limit behaviour are unchanged; these fixes remove BCO local overhead/stale-state risks and only improve local diagnostics. Live network/server behaviour remains outside BCO control and **NOT TESTED**.
- **Production shape unchanged:** 7 modules / 18 SDK hooks; 8 gated skip fast paths; no new module, hook, timer, listener or polling loop; chat input stays unhooked/vanilla; preview warm-up stays disabled.

### Version, tests and benchmarks

- **Version and docs:** `src/shared/constants.js`, `package.json`, `package-lock.json` and artifact header are 1.7.1. `dist/bco.user.js`: 213,637 bytes (40,812 bytes gzip, 6,276 lines), sha256 `e54134bf13433a65e1962edb0a12f8aec14fb6df236c17007a98bde5f6bda2bb`. Docs/maps/skills/workflows updated; v1.7.0 and v1.6.1 reports remain historical.
- **Checks:** `npm run check` passed on the final build: build succeeded, 43/43 test files and 796/796 tests passed, distribution verify 19/19 checks. Focused helper tests 68/68 (including BodyHands replay, BodyUpper legacy deletion, real asset pattern and frozen-old-mapping fallback); v1.7.1 tests cover asset lookup Set rebuild, lexical queue precedence both directions, reentrant disconnect/reason notes, queued-echo expiry with readable/unreadable queue, and bounded Online-* retention.
- **Standard helper/apply benchmark:** [`benchmarks/v1.7.1-live-results.md`](benchmarks/v1.7.1-live-results.md) with 3 runs of `scripts/benchmark-live-v17.mjs` (`benchmarks/v1.7.1-live-raw.json` through `-3`, plain/v1.6.1/v1.7.0/candidate, headless R135, synthetic player/target, not logged in). Helper base effect/pose calls per 12 unchanged checks: plain/v1.6.1 12/12, v1.7.0/candidate 0/0. Apply cut 3,804 base helper calls to 12 (target `CharacterRefresh` only) with exactly 1 `CharacterRefresh` per sample. Candidate apply total 70.900 ms (69.4–72.4) vs v1.6.1 75.600 (74.4–76.6), v1.7.0 71.100 (70.4–72.4), plain 98.733; candidate helper 0.133 ms/check vs v1.7.0/v1.6.1 0.200; candidate struggle 5.167 ms/120 frames vs v1.7.0 6.033, v1.6.1 7.867, plain 12.100. p95 apply was mixed/noisy (candidate 85.400 vs v1.7.0 84.433, v1.6.1 83.900, range 76.5–95.5).
- **Focused real BodyHands/cold-miss probe:** same report, 3 runs (`benchmarks/v1.7.1-bodyhands-raw-1.json` through `-3`). Real `Transparentraincoat` + `FuturisticMittens` produced `BodyHands="TapedHands"` in every sample; candidate made 0 base effect/pose calls per 12 checks vs v1.7.0 0 effect/12 pose and v1.6.1 12/12; candidate 0.200 ms/check vs v1.7.0 0.300, v1.6.1 0.200; outputs stable/equal to base. Cold misses (coat toggled every sample) made exactly 1 base effect + 1 base pose call per sample in every variant; candidate 0.367 ms/check (0.3–0.5) vs v1.6.1 0.267 (0.2–0.3), v1.7.0 0.300, plain 0.200 (about 0.1 ms single-miss overhead at 0.1 ms timer resolution; repeated-hit and apply paths remain faster).
- **Chat/action regression:** [`benchmarks/v1.7.1-regression-results.md`](benchmarks/v1.7.1-regression-results.md), 3 runs of `scripts/benchmark-live-v161.mjs` with plain/v1.6.1/v1.7.0/candidate (`benchmarks/v1.7.1-regression-raw.json` through `-3`). All runs ok with 0 errors/warnings and all integrity checks passed; input immediate (0 ms time-to-visible, 24/24 single and burst per run, 8 base passes/burst); send prep/local prep 0 ms; empty-queue pump ×2000 candidate 1.067 ms vs v1.6.1 1.300/v1.7.0 1.400; `ServerSend` idle ×2000 candidate 4.600 vs 5.300/5.033 (above plain 2.100); equip total 69.300 vs 70.933/69.133; restraint total 86.700 vs 89.900/87.267; selection disallow loop 0.533 vs 0.700/0.633; `CharacterRefresh` exactly 1 per action sample; per-run direction on near-noise action aggregates mixed; helper skipped 28,782–28,844 base calls per run (119–121 remaining).
- **NOT TESTED:** live logged-in gameplay, real desktop interaction feel/hardware, real CRABS/BCX/BCTweaks installs and combinations, Violentmonkey install/update, real network/server latency or disconnect causes, GPU timing and the real `DialogStruggleStop` minigame. Scripted struggle/apply is an approximation.

## v1.7.0 — 2027-01-01 — HELPER DERIVED-STATE CACHE: faster other-player validation

### Delivered

- **Focused target:** in R135, `InventoryDisallow` reuses the shared `CharacterLoadSimple("InventoryAllow")` helper and rebuilds `CharacterLoadEffect` and `PoseRefresh` for every prerequisite asset in a group and across struggle re-checks. v1.7.0 adds a bounded session snapshot cache for those two results only for that helper (`src/optimisations/menus/helper-derived-cache.js`).
- **Exact validation:** `CharacterLoadEffect` validates helper items/assets and effective effect/attribute arrays; `PoseRefresh` validates items/assets, `AllowActivePose`/`SetPose`, `ActivePose`, pose validity, `PoseRecord` definitions, full `PoseFemale3DCG` category sequence and dependency-aware previous `PoseMapping` fallback values (NaN-safe). Truthy current `BodyHands` delegates to keep the base legacy-key deletion; invalid pose input is never cached so base logging remains. Hits return fresh arrays/objects; base errors propagate and invalidate the snapshot.
- **Delegation and errors:** non-helper characters delegate immediately with no compat/window read or counter change. Each hook is gated by `ctx.compat.isTargetExclusive(target)` and uses `lightHooks: true` self-isolating callbacks; base/external errors propagate. `CharacterRefresh`, validation, prerequisites, appearance updates, struggle flow, protocol/order/rate limits and addon hooks are preserved. Chat input stays unhooked; preview warm-up stays disabled.
- **Production shape:** 7 modules / 18 SDK hooks (was 16); 8 gated skip fast paths. New provider `menu-cache.helperDerived` (`appearance`, priority HOT/3, scope `session`); module stats add `helperDerived` per-target `fastPathHits`/`baseCalls` and `estimatedBytes`; hook stats add `characterLoadEffect` and `poseRefresh`.
- **Tests and harness:** new `tests/menus/helper-derived-cache.test.js` (65 tests) and `tests/integration/v17.integration.test.js`; updated menu/memory/integration tests for 18 hooks and a simulator `PoseRefresh` matching R135 fallback order; new `scripts/benchmark-live-v17.mjs` focused other-player/helper headless R135 harness.
- **Version and docs:** `src/shared/constants.js`, `package.json` and `package-lock.json` are 1.7.0; candidate `dist/bco.user.js` is 209,934 bytes (39,879 bytes gzip, 6,168 lines), sha256 `9f31bc49e62992b029821d36867b777aa4fb0bc31466d9a0ee679ba00992ed41`. Docs updated for v1.7.0 including `docs/V17-CONTRACT.md`; v1.6.1 reports remain historical.

### Verification

- Focused helper tests: 65/65 passed after the final NaN-comparison, catalog-sequence and dependency-false fixes. Built-userscript integration tests cover v1.7 registration, cache hits, in-place invalidation, external addon delegation and error propagation. Full `npm run check` passed on the final candidate: 43/43 test files and 787/787 tests passed, distribution verify 19/19 checks.
- Final focused benchmark: [`benchmarks/v1.7-live-results.md`](benchmarks/v1.7-live-results.md) with raw `benchmarks/v1.7-live-raw.json` through `-3` (3 headless Chrome runs on live R135, synthetic player and synthetic online target, not logged in). Helper base `CharacterLoadEffect`/`PoseRefresh` calls collapsed to 0 per 12 unchanged checks and 0 across all 1,440 synthetic struggle frames per run; the scripted apply path cut 3,804 base helper calls to 12 (target `CharacterRefresh` only), with `CharacterRefresh` still exactly 1 per sample. Independent read-only audit found no P0/P1 blockers; its P2/P3 tooling, test and doc findings were fixed (benchmark success gating/exit status, ambient wrapped `ServerSend` wording, dependency-false old-mapping tests, cache clear/trim wording).
- **NOT TESTED:** live logged-in gameplay, real desktop interaction feel/hardware, real CRABS/BCX/BCTweaks installs and combinations, Violentmonkey install/update, real network/server latency, GPU timing and the real `DialogStruggleStop` minigame. Scripted struggle-apply approximation is not the real minigame.
- Chat/action regression check: [`benchmarks/v1.7-regression-results.md`](benchmarks/v1.7-regression-results.md) (5 runs of `scripts/benchmark-live-v161.mjs`, raw `benchmarks/v1.7-regression-raw.json` through `-5`, headless R135, synthetic player/room, not logged in). All 5 runs ok with 0 errors/warnings and all integrity checks passed. Candidate helper cache skipped 28,714–28,844 base `CharacterLoadEffect`/`PoseRefresh` calls per run (117–121 base calls). Repeated helper sub-steps were faster than v1.6.1 in every run: equip `DialogInventoryBuild` 14.980 vs 17.880 ms, restraint approximation 89.380 vs 95.360 ms, selection total 15.040 vs 17.560 ms; selection disallow loop 0.620 vs 0.760 ms (4 faster runs + 1 tie). Aggregate equip total was 72.140 vs 72.840 ms (mixed per run, ranges overlap); `CharacterRefresh` stayed exactly 1 per action (56.980 vs 55.660 ms median, lower p95 60.52 vs 64.46 ms; code unchanged). Input stayed immediate (0 ms time-to-visible, 24/24 single and burst per run, 8 base passes/burst); existing chat paths matched within run-to-run variance (ranges overlap, code unchanged).

## v1.6.1 — 2026-12-30 — VANILLA-BEATING PERFORMANCE CORRECTION: chat input, actions and interaction speed

### Root causes found

- **Chat input was delayed by BCO.** v1.6.0's `ChatRoomChatInputChangeHandler` rAF coalescer reduced base
passes to one per frame, but the user saw the update only on the next frame. The new end-to-end
headless probe measured 0/24 immediate visible updates and 17.7–17.9 ms median event-to-visible
(vs plain and v1.6.1: 24/24 immediate, 0 ms). Fewer handler calls did not mean faster input.
- **Central defensive hook wrapper overhead.** Every production hook paid the generic
`trackedNext` closure/state/try-catch bookkeeping; production callbacks already have simple,
known delegation or gated fast paths.
- **Ordinary chat append validation.** Retention still did a duplicate active-separator DOM
collapse check, repeated diagnostics binding/lookups and an extra `getChatLog()` lookup on every
append. Post-append batching itself was already fast (0.4 ms vs plain 0.4 ms).
- **Action/appearance bookkeeping.** Appearance-map cache hits rebuilt validation state/LRU
entries in temporary arrays; sort created a comparator per call; helper normalization had extra
branching. `CharacterRefresh` remains required base work and dominates equip (~53.6 ms, one base
call per ordinary action; BCO adds none).
- **Networking/runtime diagnostics.** Monitors/runtime made repeated unbound calls and state
lookups per message; no protocol, rate-limit or ordering change was needed or made.

### Delivered

- **Removed the input hook:** deleted `src/optimisations/rendering/input-resize.js` and its test;
`renderingModules` exports only `rendering-text`. R135 `ChatRoomChatInputChangeHandler` runs
synchronously on every input event. Production is now **7 modules / 16 SDK hooks**.
- **Light production hook adapter:** `src/core/hooks.js` supports `lightHooks`; bootstrap passes
`lightHooks: true`. Audited module callbacks self-isolate BCO work errors, preserve `this`,
arguments, return values and hook order, call `next(args)` once or take a guarded fast path, and
let base/external errors propagate. Default defensive wrapper remains for generic hooks/tests.
- **Chat retention fast path tightened:** always reads `getActiveSeparator()`; skips
`isSeparatorCollapsed` only when the cached leading separator is proven expanded
(`aria-expanded === 'true'`, connected control) and is the active separator. Other shapes still
check collapse so uncollapse grace is preserved. Bound diagnostics, skip null restore cleanup,
removed duplicate log lookup.
- **Menus/actions:** appearance-map cache hit validates/compares stored inputs in one pass with
in-place LRU move and no temporary arrays; one reused `Intl.Collator` comparator bound per sort
call; inlined helper normalization; malformed-inventory regression test. No `CharacterRefresh`
hook, cache or skip.
- **Monitors/runtime/diagnostics:** bound callbacks, `trackSend`, compat check, cheaper counter
lookup and fewer repeated reads; protocol/order/rate limits untouched.
- **New harness/report:** `scripts/benchmark-live-v161.mjs` measures event-to-visible input,
append/display/receive, send/queue, equip/remove/restraint/refresh/build, frame waits and a
simulated Mod SDK addon mode (`BCO_V161_ADDON=1`). Results in
[`benchmarks/v1.6.1-live-results.md`](benchmarks/v1.6.1-live-results.md), raw
`benchmarks/v1.6.1-live-raw.json` and `benchmarks/v1.6.1-addon-raw.json`.

### Verification

- Final `npm run check`: build + **41 test files / 711 tests passed** + **19/19 distribution
checks passed**. Artifact 186,148 bytes (36,354 bytes gzip, 5,506 lines), sha256
`766bd2f35297dc0e33fb87a672d26b176481fff8dc0d298e744d95dcf8182081`; `node scripts/check-ai-infra.js`
passes.
- Final headless R135 benchmark (not logged in, synthetic player/room, network/server excluded):
**5 main runs + 4 simulated-addon runs** on the final artifact, with rotated variant order in the
last runs; raw JSON, aggregate and report in `benchmarks/v1.6.1-*`. Chat input immediate
**120/120 vs v1.6.0 0/120** and time-to-visible **0 ms vs 18.2 ms** median (p95 ~51.5 ms). Append
pure 0.50 ms (plain 0.40, v1.6.0 0.48); leading separator 0.54 (0.40 / 0.48); display 1.38
(1.28 / 1.58); receive 1.80 (1.50 / 1.70; mixed small noise); queue pump 1.76 (2.70 / 1.78).
Actions (mean med / p95): equip 82.34 / 105.84 ms (v1.6.0 78.68 / 93.42, plain 88.64 / 106.86);
equip+first-frame 92.00 / 119.64 (86.02 / 107.62, 95.66 / 105.34); dialog-grid flow 103.78 / 133.50
(96.38 / 124.56, 126.34 / 143.98); restraint approximation 106.96 / 149.94 (99.78 / 130.82,
127.42 / 158.04); appearance map 0.24 ms, sort 0.40 ms; `CharacterRefresh` exactly 1 per action in
60/60 samples for all variants. Candidate is faster than plain on every action median, close to
v1.6.0 with overlapping run ranges, and faster on repeated dialog build; occasional p95 outliers
need real-hardware confirmation. Simulated addon runs: 9/9 targets delegated per run, immediate
input 96/96 for all variants, 0 errors/warnings; cache estimate 419,298 bytes constant.
- **NOT TESTED:** live logged-in gameplay, real desktop interaction feel/hardware, real
CRABS/BCX/BCTweaks and combinations, Violentmonkey install/update, real network/server latency
and GPU/canvas timing. Action paths are scripted approximations; simulated addon is not a real
addon install.

### Independent audit (one read-only pass)

No P0/P1 findings. Fixed worthwhile P2s: added a guard around hook argument reads in
`replace-appearance.js` plus a hostile-getter test; repeated the live benchmark with 5 main and 4
addon runs with rotated order to resolve single-run noise. Remaining honest gaps: real addon
combinations remain **NOT TESTED**; no exhaustive per-callback light-hook matrix (module tests
cover hostile getters/diagnostics and light-adapter tests cover `this`/args/result/base-error
propagation); live addon check covers one call per target at startup with repeated delegation
covered by JSDOM integrations; P3 helper duplication left. Audit details are in
`benchmarks/v1.6.1-live-results.md` section 5.

## v1.6.0 — 2026-12-30 — PERFORMANCE EXTREME: chat, actions and interaction responsiveness

### Bottlenecks found

- **Chat rendering (BCO-caused):** v1.5.1's `chat-retention` pruned DOM before calling the base
`ChatRoomAppendChat`. In R135, append has already laid out the newly inserted message, so a
pre-append prune forced a second browser layout inside the base append. Headless R135 measured
v1.5.1 `ChatRoomMessageDisplay` at 10.5 ms and receive at 8.6 ms vs plain 1.4/1.9 ms.
- **Chat input:** R135 runs the input handler and resize pass once per keystroke; BCO's coalescer
was already the main win, but it was not gated for external addon hooks. Reply-click capture was
delegated on `document` instead of scoped to the indicator.
- **Text wrapping:** repeated `fragmentText`/`GetWrapTextSize` calls re-measured identical text;
v1.2 caches removed that, but `.slice()`/cache lookup costs are visible on misses. Caches kept;
chat does not use these helpers.
- **Actions/appearance:** base `CharacterRefresh` and `DialogInventoryBuild` DOM creation dominate
(equip ~60 ms + ~20 ms). v1.5.1 caches already made appearance-map/sort fast; v1.6 trims repeat
validation and the helper snapshot path.
- **Networking:** BCO monitors cost only a few microseconds per `ServerSend`; empty queue pump
skip avoids 24,000 base calls over 24,000 iterations. No protocol, ordering or rate change.
- **Background work:** `menu-preload` retried after timeout-only idle, which can compete with
active play; now stops quietly until a fresh init when idle is not genuine.

### Wave 1 — five specialist workers (completed in parallel)

| Worker | Scope | Delivered |
| --- | --- | --- |
| 1 Chat rendering/input | `src/optimisations/chat/`, `tests/chat/` | Post-append 25-message batch retention, pure/leading/protected fast paths, uncollapse grace, indicator-scoped reply listener with clear rebind, chat archive `putExtracted`; acceptance tests updated; 43 chat retention tests. |
| 2 Networking | `src/optimisations/networking/`, `runtime/server-queue.js`, tests | Echo monitor reverse `MsgId` scan + empty skip, send-monitor shared constants, lexical queue cache, queue gate only when empty; compatibility preserved. |
| 3 Actions/appearance | `src/optimisations/menus/`, tests | `replace-appearance.js` single-pass shared snapshot validation; no `Asset` read for non-helper calls; helper fast-path tests. |
| 4 Shared runtime/preload/input | `preload/menu-preload.js`, `rendering/input-resize.js`, tests | Stop preload on timeout-only/no-deadline idle; compat gate on input coalescer; no new timers/polling; scheduler probe showed production warm-up remains absent. |
| 5 Measurement | `scripts/benchmark-live-v16.mjs`, tests/helpers | Four-variant headless live R135 harness (plain, v1.2, v1.5.1, candidate) covering typing, text wrap, send/queue, append/display/receive, long messages, equip/dialog grid/selection, helper/sort/cache, correctness, memory and compatibility gate; 16+ checks. |

### Lead integration

- Root-cause fix: prune AFTER base append in batches of 25 (`CHAT_PRUNE_BATCH_MESSAGES` in
`src/shared/constants.js`). Active unprotected DOM stays 50–74 messages, exactly 50 at batch
boundaries; collapsed sections stay protected; an append that uncollapses a section skips
pruning. Reply-click listener moved from `document` to `#chat-room-reply-indicator` and
rebinds after `ChatRoomClearAllElements`; unit test covers rebind.
- The input coalescer now uses the compatibility gate; with any external hook/patch every event
runs synchronously. Production remains **8 modules / 17 SDK hooks**, 0 patches, 1 registration.
No new module, cache, provider, timer or polling loop.
- Updated `src/core/hooks.js` purpose text; version bumped to 1.6.0 in `src/shared/constants.js`,
`package.json`, `package-lock.json`; rebuilt `dist/bco.user.js` (187,350 bytes, 36,584 bytes
gzip, 5,570 lines, sha256 `7b8e3c5aa09c19dc8efaf5b1c6b0e526a810f02b736aa6292f61b912200d3236`).
- Audit follow-up: removed the module-global lexical queue cache from `server-state.js` (now
uses the shared reader), added a built JSDOM integration test for reply-indicator rebind after
`PreserveChat=false` recreates the wrapper, and documented feature-toggle evidence and limits
in the v1.6 report instead of claiming isolated live toggles that were not built.
- Docs/skills updated: `AGENTS.md`, `README.md`, `QUICKSTART.md`, `ARCHITECTURE-MAP.md`,
`docs/INTEGRATION-CONTRACT.md`, new `docs/V16-CONTRACT.md`, `AI/ARCHITECTURE.md`,
`AI/OPTIMISATION-MAP.md`, `AI/HOOK-COMPATIBILITY.md`, `AI/KNOWN-PITFALLS.md`,
`AI/DECISIONS/README.md`, `AI/PERFORMANCE-RULES.md`, `benchmarks/methodology.md`, all 8
existing skills, new `.agents/skills/chat-performance/SKILL.md` and
`.agents/skills/action-appearance-performance/SKILL.md`; `scripts/check-ai-infra.js` requires
the 10 skills and checks the v1.6 report. Historical v1.1–v1.5.1 reports unchanged.

### Verification

- `npm run check`: 42 test files / 727 tests passed; 19/19 distribution checks passed.
- `node scripts/check-ai-infra.js` passed on final docs.
- Final live R135 run (`benchmarks/v1.6-live-results.md`, raw `benchmarks/v1.6-live-raw.json`;
headless Chrome, not logged in, seeded synthetic player, one run per variant; plain 0 bytes,
v1.2 116,784 bytes `90ad856a...`, v1.5.1 175,835 bytes `13e20c6e...`, candidate 187,350 bytes
`7b8e3c5a...`):
  - Chat medians (plain / v1.2 / v1.5.1 / candidate): append pure 0.4 / 2.4 / 2.4 / 0.7 ms;
  leading-separator append 0.5 / 2.5 / 2.4 / 0.4 ms; display 1.4 / 6.6 / 6.5 / 1.7 ms;
  receive 1.6 / 6.3 / 6.9 / 1.7 ms; input burst of 8 8.0 / 0.3 / 0.2 / 0.3 ms (base passes
  8 / 1 / 1 / 1); active messages after append/display/receive 95/90/90, 50/50/50, 50/50/50,
  70/65/65. Repeated text wrap 0 base/`measureText` calls on all BCO builds.
  - Actions medians (plain / v1.2 / v1.5.1 / candidate): equip total 84.4 / 91.5 / 77.2 /
  78.1 ms; `DialogInventoryBuild` repeat 26.4 / 31.9 / 18.0 / 21.5 ms; selection total 32.6 /
  34.9 / 24.2 / 22.0 ms; grid remove/wear/refresh/rebuild total 105.8 / 119.9 / 99.8 /
  93.7 ms; appearance map 24.4 / 33.7 / 0.2 / 0.3 ms; sort 5.6 / 6.0 / 0.3 / 0.3 ms.
  `CharacterRefresh` 59.1 ms equip (~76% of total) and ~16-20 ms game DOM build remain base work.
  Action deltas are small/noisy and mixed vs v1.5.1 (equip total and repeat build are not clearly
  better; selection and grid totals are lower).
  - Queue 2,000 empty pumps 3.0 / 1.2 / 1.4 / 2.1 ms (plain 24,000 base pumps; BCO 0; run noise).
  `ServerSend` early-return 2.8 / 6.3 / 6.5 / 6.3 ms (~1.7 µs/call over plain, no network).
  Preload 11/11 both BCO builds in this run; timeout-only stop is unit-tested only. Built JSDOM
  test covers reply-indicator rebind after PreserveChat=false; live harness does not click it.
  - Startup/correctness: candidate 8 modules / 17 hooks / 0 patches / 1 registration / 0 errors /
  0 warnings; all input, chat-flow, history, appearance equality and dialog checks passed; no
  external targets. Cache estimate 419,298 B unchanged from v1.5.1; 0 pressure/evictions.
  - Feature-toggle experiments were not run as separate live artifact variants; the report
  records whole-build, synthetic, unit and JSDOM evidence and the gaps for each required toggle.
  - Limits: single headless run, no GPU/logged-in session/real addons/Violentmonkey/hardware;
  action deltas are noisy and not guaranteed. Live gameplay, desktop genuine idle and real addon
  combinations are **NOT TESTED**.

### Release

- Release commit, remote branch check and raw artifact verification are reported in the final
handoff and recorded in [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md). Never force-push or discard
user work.

## v1.5.1 — 2026-12-30 — v1.2 responsiveness restored: production preview warm-up removed

### Problem

The user reported that v1.5.0 still felt slower than v1.2 during real play. The v1.5.0
headless synthetic harness did not show it (headless Chrome grants no genuine idle), but a
genuine-idle probe exposed the remaining overhead: v1.5.0's request-only `DialogInventoryBuild`
hook plus idle scheduler still selected and loaded preview images whenever the browser
offered genuine idle. R135 `ImageCache._refreshCharactersForImage`
(`Scripts/ImageCache.js:774-822`) marks characters wearing a loaded asset `MustDraw = true`
when the image finishes loading. The earlier headless instrumentation probe of the v1.5.0 artifact (2,279-byte prefix with a
stubbed 8 ms genuine-idle callback and a `_refreshCharactersForImage` wrapper) observed 53
task slices at the warm-wait checkpoint (81 by run end), 18 previews loaded, 63
character-refresh calls (41 for previews) and 18 `MustDraw` flags. Background preview
loads therefore caused extra redraw work during interaction, and input listeners/timer
churn added overhead. v1.2 has no `DialogInventoryBuild` hook, no preview warm-up and no
scheduler.

### Swarm findings and changes

- **Menus worker:** replaced appearance-map cache-hit signature-string construction with
direct structured input comparison. Lead review found and fixed a real invalidation bug:
the same `Asset` array can be appended/popped in place, so `assetTable.length` is now
stored and compared. Regression tests cover append and pop
(`tests/memory/v13-menu-cache-lifecycle.test.js`).
- **Cache/warm-up worker:** fixed the optional scheduler so a timeout-only (`didTimeout`)
callback or too-short deadline clears its callback with no retry and input events do not
re-arm it; tests updated. Confirmed through the genuine-idle probe that no scheduler shape
solves the game `ImageCache` redraw side effect while warming previews.
- **Networking worker:** `echo-monitor` now returns before reading sender/`Player`/
`Dictionary` when no echoes are pending (observation semantics unchanged), with test.
- **Compatibility / measurement workers:** verified the six fast-path addon gates and
measured the interaction paths; menu fast paths showed wins but are small next to
`CharacterRefresh` (unchanged required game work). No speculative optimization was kept
without measurement.
- **Lead decision:** remove the `warmup` import from `src/entry/userscript.js` instead of
shipping a v1.5.1 scheduler variant. Production modules are now `chat-retention`, `memory`,
`rendering`, `rendering-text`, `runtime`, `networking`, `menu-cache`, `menu-preload`:
**8 modules / 17 SDK hooks**. The warm-up source (`src/optimisations/warmup/`,
`src/optimisations/images/`, `src/shared/warmup-scheduler.js`) and its unit tests remain
in the repository as an optional, disabled experiment. Kept v1.5 functionality: addon
compatibility gate, 300 MiB soft cache manager, larger caches, `menu-preload`, single-pass
helper validation, bound collator, runtime queue skip, networking/chat/memory improvements.
- Version bumped to 1.5.1 in `src/shared/constants.js`, `package.json`,
`package-lock.json`; rebuilt `dist/bco.user.js` (175,835 bytes, 5,271 lines, 34,296 bytes
gzip, sha256 `13e20c6e603d4295560fb66f2d2ad62c8f49beb56dac9690ab95fceeea34b49e`).
- Integration tests rewritten/updated to the shipped contract: 8 active modules, 17 hooks,
no `warmup` module, no `DialogInventoryBuild` hook, no preview/hidden/image/idle/timer work
from `DialogInventoryBuild` or input, while preserving equip call-order, compat-gate,
base-error, cleanup, re-init and traffic tests. Optional warm-up unit tests remain.

### Verification

- `npm run check`: 42 test files / 704 tests passed; 19/19 distribution checks passed.
- Final live R135 comparison vs v1.2.0 (`benchmarks/v1.5.1-live-results.md`, raw
`benchmarks/v1.5.1-live-raw.json`; headless Chrome, not logged in, seeded synthetic player,
n=12, one run per variant, baseline `cf895db` 116,784 bytes sha
`90ad856a...` vs final candidate sha `13e20c6e...`):
  - Equip total median cold 82.60 → 81.10 ms (−1.8%; mean 86.82 → 80.89, −6.8%); second
  batch 88.60 → 72.80 ms (−17.8%; mean 87.53 → 74.56). `CharacterRefresh` (54–58 ms)
dominates and is unchanged game work.
  - `DialogInventoryBuild` median cold 30.10 → 26.20 ms (−13.0%), second batch 25.50 →
  16.00 ms (−37.3%); scripted dialog apply total median 109.80 → 86.70 ms (−21.0%; mean
  112.47 → 92.20, −18.0%).
  - Menu medians: Appearance first open 178.6 → 50.6 ms (n=1); Cloth open 43.4 → 31.2 ms
  (n=1); Appearance reopen 32.4 → 1.4 ms (n=3); Cloth repeat build 41.1 → 15.9 ms (n=5);
  sort 1.5 → 0.1 ms (n=5).
  - Startup/correctness: v1.2 6/14 vs v1.5.1 8/17; both 0 patches, 1 registration, 0
  captured errors; `menu-preload` 11/11; compat gate available with no external targets;
  appearance-map/sort equality true; no `warmup` module or `DialogInventoryBuild` hook.
  - Cache estimate 61,214 B (appearance 61,214; images/warmup 0, no providers); 0
  pressure/evictions. Whole-page CDP heap 55.0 vs 71.4 MB (GC/whole-page noise, not BCO
  memory). Long tasks 47/4,321/169 vs 49/3,935/120 ms (not normalized). Headless rAF proxy
  noisy; no FPS claim.
  - Warming probe: v1.5.1 has no warm-up, so warm-off/warm-on are the same build; no BCO
  preload difference observed (pages 9/18 on-demand load noise).
- Retained helper synthetic evidence remains valid (`benchmarks/v1.5-synthetic-results.md`):
collator sort 1.407 → 0.076 ms/sort, helper validation 2.881 → 2.628 µs/call, appearance
cache hit 0.325 vs 9.627 ms base.
- `node scripts/check-ai-infra.js` passed; one independent read-only audit found no runtime
blockers or correctness majors. Fixed its documentation/guidance findings before release:
updated AI skills/workflows for the no-production-warm-up contract and new versioned live
report commands, corrected scheduler timeout/no-idle behaviour wording (callback cleared,
no retry, input events do not re-arm, only fresh `schedule()` arms), clarified the v1.5.0
probe checkpoint/instrumentation wording, and added a historical-default warning to
`scripts/benchmark-live-v15.mjs`.
- Limitations: live logged-in gameplay, real desktop interaction feel, real addon installs,
Violentmonkey install and real user hardware are **NOT TESTED**. The live run is headless
Chrome with a synthetic player, not logged in; its cold equip-total delta is close to run
noise, so the evidence for the fix rests on removing the preview-load/`MustDraw` path,
counters/diagnostics, tests and the measured build/menu observations, not on a guaranteed
frame-time percentage.

### Release

- Release commit, remote branch check and raw artifact verification are reported in the
final handoff and recorded in [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md). Never force-push
or discard user work.

## v1.5.0 — 2026-12-30 — Performance recovery and engineering super-swarm

### Baseline

- Working tree `main` at `6eebf7d84db00f6210571426190b0e5a08d625c6` (v1.4.0), equal to `origin/main` at the start.
- Baseline `npm run check`: 36 test files / 605 tests passed, 19/19 distribution checks passed; `dist/bco.user.js` 190,149 bytes, sha256 `a1fbeddcdb8e8293bc5c0e75678e34b993c95bba431ec1274d9b538a839ca152`.
- Baseline artifact used for comparison: `git show 6eebf7d:dist/bco.user.js`.

### Root cause (source-verified against R135)

- The user-reported item-equip slowdown came from v1.4 preview warm-up work, not from the menu fast paths.
- R135 Appearance equip click (`Screens/Character/Appearance/Appearance.js:1541-1563`) calls `InventoryAllow` → `InventoryDisallow` (`InventoryReplaceAppearance`, `CharacterLoadEffect`, `PoseRefresh`) → `CharacterAppearanceSetItem` → `CharacterRefresh` → `DialogInventoryBuild` → `AppearancePreviewBuild` → `AppearanceMenuBuild`. Dialog grid reloads and item application (`DialogStruggleStop` success) also rebuild via `DialogInventoryBuild`.
- v1.4's `warmup` hook ran synchronously after `next(args)` inside `DialogInventoryBuild`: it selected up to 27 preview URLs, checked hidden items, built preview paths and enqueued them on every equip/grid rebuild. It then started game image loads/decodes in idle callbacks (with a 100 ms retry poll and one URL per idle step) while the player kept clicking. R135 `ImageCache` marks characters wearing a newly loaded asset `MustDraw = true` on load completion, adding redraw work during interaction.
- Menu fast-path overhead was real but small: old helper validation 176.962 ms vs new 157.337 ms per 100,000 calls (Node microbenchmark, 40 items, median of 9 alternating runs; about 1.8 µs per call). `CharacterRefresh` dominates required equip work and was not changed.
- Runtime queue source check: `ServerSendQueueProcess` runs every frame and after every `ServerSend`; a queued message only waits for the 14-message/1200 ms rate window or the next pump. No safe earlier wake-up exists without changing timing itself, so none was added.

### Wave 1 — five concurrent specialist workers

| Worker | Scope | Delivered |
| --- | --- | --- |
| 1 Item / menus | `src/optimisations/menus/`, `tests/menus/` | Compat gate in all three menu hooks; `InventoryReplaceAppearance` validation merged into one pass per side with identical safety checks; `DialogInventorySort` bound comparator; R135 equip-flow model tests (`tests/menus/equip-flow.test.js`); 5 files / 130 menu tests passed |
| 2 Cache / warm-up / images | `src/shared/warmup-scheduler.js`, `src/shared/cache-manager.js`, `src/optimisations/images/`, `src/optimisations/warmup/`, matching tests | Request-only `DialogInventoryBuild` hook; new bounded idle scheduler with passive input quiet pause, busy/hidden deferral, genuine-idle budget and task stats (strict genuine-idle policy tightened after audit: timeout callbacks deferred without work or retry); incremental adaptive selection (`preview-url.js`); one URL per warming slice; event-driven `CachedImage.loaded()` wait with single timeout; stale/room/dispose cancellation; 6 files / 147 tests passed |
| 3 Addon compatibility | `src/shared/addon-compat.js`, `tests/compat/`, `tests/integration/v15-addon-compat.test.js`, `AI/HOOK-COMPATIBILITY.md` | Lazy throttled `getPatchingInfo()` gate (2 s refresh, conservative fallback); 9 gate unit tests in Wave 1 (11 after the release audit added shared-helper tests); 7 built-artifact integration tests; compatibility matrix with evidence levels |
| 4 Runtime / networking | `src/optimisations/runtime/`, `src/optimisations/networking/`, matching tests | Queue flow verified and modelled (`tests/runtime/queue-behaviour.test.js`); compat gate on queue idle skip; `send-monitor` avoids redundant limit reads under sustained backpressure; `echo-monitor` checks numeric sender before reading `Player`; 6 files / 70 tests passed; Node monitor measurements all sub-1.5 µs/op |
| 5 Measurement | `tests/helpers/bc-chat-sim.js`, `tests/integration/v15.integration.test.js`, `scripts/benchmark-live-v15.mjs`, `scripts/benchmark-v15.mjs`, `benchmarks/`, `benchmarks/methodology.md` | Live v1.4-vs-candidate R135 harness (12 default equip samples, cold and settled scenarios, dialog apply workload, menus, warm-up counters/task duration, long tasks, rAF proxy, heap/cache snapshots, warming probe); Node synthetic benchmark; 16 integration tests; simulator extensions (`loaded()` Promise, synthetic interaction, call-order trace) |

### Lead integration

- Version bump to 1.5.0 in `src/shared/constants.js`, `package.json`, `package-lock.json`.
- Wired `createAddonCompatGate` in `src/core/bootstrap.js` and `src/core/registry.js` (`ctx.compat`, dispose, `getDiagnostics().compat` snapshot); added compat checks to `src/optimisations/rendering/text-wrap.js`.
- Updated historical v1.4 tests to the new async warm-up contract (request-only hook, selection slices, one image per warming slice, correct version expectation); no assertions weakened.
- Added the permanent AI engineering system: concise `AGENTS.md`, `AI/` knowledge base, 9 workflows, 8 skills under `.agents/skills/`, `AI/TASK-HANDOFF.md` template/checkpoint, `PROGRESS.md`, `AI_STATE.txt`, `scripts/check-ai-infra.js`, `npm run check:ai`.
- Rewrote/updated `README.md`, `QUICKSTART.md`, `ARCHITECTURE-MAP.md`, `docs/INTEGRATION-CONTRACT.md`; added `docs/V15-CONTRACT.md`.

### v1.5 test and benchmark evidence

- Independent audit: valuable findings fixed before release — timeout-only `didTimeout` callbacks now defer with no work and no retry timer (no timeout or `setTimeout` work slices); both URL length guards moved into `BCO_LIMITS`; one shared `targetIsExclusive` helper in `src/shared/addon-compat.js`; tautological version test fixed; `diag.compat` assertions added; live harness records artifact hashes and `diag.compat`; warming probe fixed so warm-off only suppresses BCO idle warm-up (not the game's preview draw).
- `npm run check`: 42 test files / 710 tests passed; 19/19 distribution checks passed. Artifact 218,993 bytes (42,121 bytes gzip, 6,583 lines), sha256 `ea8439e54d415be921260e27098b8659bd157e35a79e5bc497e370e00c3ee29f`. Size guard in `scripts/verify-dist.mjs` raised from 200 KB to 256 KB for the larger unminified build.
- Node synthetic (`benchmarks/v1.5-synthetic-results.md`): `InventoryReplaceAppearance` helper validation 2.881 → 2.628 µs/call (0.91×); collator sort 1.407 → 0.076 ms/sort; appearance cache hit 0.325 vs 9.627 ms base; `fragmentText` 67,632 → 0 measureText calls on hit passes; full synchronous 27-item preview selection 33.461 µs (p50) moved out of the hook.
- Headless live R135 (`benchmarks/v1.5-live-results.md`, raw `benchmarks/v1.5-live-raw.json`, not logged in, synthetic player, n=12, one run): equip total median 71.90 → 71.30 ms cold (−0.8%; mean 71.63 → 70.71), 75.60 → 74.10 ms after wait (−2.0%; mean 79.21 → 75.99); `DialogInventoryBuild` median 17.80 → 17.40 cold and 17.80 → 15.70 after wait. Scripted dialog apply total median 113.70 → 88.10 ms (mean 110.48 → 88.55, −19.9%); single run, large variance across runs, not a guaranteed speed-up. v1.4 queued 27 previews synchronously; v1.5 ran 0 slices during the 12 cold equip samples (`deferredInteraction` 12, `deferredNoIdle` 1, `taskSlices` 0) because headless Chrome granted no genuine idle. Live warming probe showed no BCO preload difference for the same reason. Whole-page long tasks 56/4,603 ms vs 56/4,293 ms (not normalized); rAF proxy noisy, not FPS.
- Regenerated `benchmarks/browser-results.md` and `benchmarks/results.md`. Historical v1.3/v1.4 reports unchanged.
- Evidence limits: live page runs are not logged-in gameplay, not real addon installs and not user hardware. Headless Chrome granted no genuine idle; genuine-idle selection/warming and warming benefit are verified only by deterministic tests with simulated idle deadlines, not observed live.

### Release

- Release commit, remote branch check and raw artifact verification are reported in the final handoff and recorded in [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md) / the v1.5.0 commit message. Never force-push or discard user work.

## v1.4.0 — Central cache budget, larger caches and predictive preview warming

- Added `src/shared/cache-manager.js` soft-budget cache accounting (300 MiB total headroom; menu 60 / appearance 60 / text 35 / images 110 / warmup 35 MiB category targets), exposed via `ctx.caches` and `BCO.getDiagnostics().caches`.
- Raised text caches to 2,048 entries each and the appearance map cache to 16 entries; added estimated-byte reporting.
- Added `warmup` module + `src/optimisations/images/image-warm.js`: observational `DialogInventoryBuild` hook selected up to 27 preview URLs and warmed them through the game's own `DrawGetImage`/`DrawImageCache` in idle callbacks, with `ScreenIsLoading` deferral, 8 s await timeout, 64 pending / 256 tracked / 110 MiB estimated bounds, room-leave cache clearing and dispose cancellation.
- Tests: 36 files / 605 tests; 19/19 distribution checks; artifact 190,149 bytes, sha256 `a1fbeddcdb8e8293bc5c0e75678e34b993c95bba431ec1274d9b538a839ca152`.
- Benchmarks: `benchmarks/v1.4-synthetic-results.md`, `benchmarks/v1.4-live-results.md` + raw JSON, `benchmarks/v1.4-report.md`. Live v1.4 menu results were mixed/noisy; the warming probe showed near-zero wait for later Cloth pages after warming. Known issue that led to v1.5: synchronous selection + background loads ran during equip clicks.
- 9 modules / 18 hooks.

## v1.3.0 — Faster menus

- Added `menu-cache` module: bounded `AssetGetAllAppearanceForCharacter` cache (4 entries in v1.3, raised to 16 in v1.4), reused `Intl.Collator` for `DialogInventorySort`, narrow `InventoryAllow` helper fast path for `InventoryReplaceAppearance`.
- Added `menu-preload` module: idle prefetch of 11 verified Character/asset text CSVs after game startup through the game's own `TextPrefetch`/`TextPrefetchFile` helpers.
- 8 modules / 17 hooks; v1.3 synthetic, JSDOM and live R135 comparison reports in `benchmarks/v1.3-*`.

## v1.2.0 — Sent-history fix and chat/rendering/runtime improvements

- Removed the v1.1 200-entry `ChatRoomLastMessage` trim and the `ChatRoomSendChat` history hook; R135 auto-punish items rely on its growing length, and full PageUp/PageDown recall is preserved.
- Chat pure-log fast path, collapsed-separator control cache and protected-only fast path, 300-slot ring archive, cheaper record extraction, cached chat log element.
- Nested-Map `fragmentText` cache and new `GetWrapTextSize` final-font cache; cheaper idle-pump skip with cached lexical queue; lazy 30 s TTL expiry for emitted echo entries; lower `send-monitor` overhead; long-session simulation.
- 6 modules / 14 hooks; 21 test files / 283 tests at release; artifact 116,784 bytes.

## v1.1.0 — Lightweight chat records, archive replies and first caches

- Retired messages stored as lightweight plain records in a 300-entry archive; archived `ChatRoomMessageGetById` lookup and temporary restored reply node for reply navigation; collapsed-section protection.
- `BCO.searchChat`; `fragmentText` bounded cache; idle `ServerSendQueueProcess` skip; R135 memo-cache cleanup after room leave; echo-confirmation diagnostics; module public API registry; six modules.
- Live startup smoke in `benchmarks/live-smoke.md` (headless Chrome R135, not logged in).

## v1.0.0 — Initial release

- 50-message active chat window, 300 detached-element archive, archive-aware reply lookup, 200-entry history cap (later removed in v1.2), chat input resize coalescing, room-leave character/memory cleanup, read-only networking diagnostics.
