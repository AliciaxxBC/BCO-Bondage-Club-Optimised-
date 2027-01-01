# BCO benchmark methodology

This document explains what `scripts/benchmark.mjs` (JSDOM simulation) and
`scripts/benchmark-browser.mjs` (real headless Chromium layout proxy) measure, how to
reproduce them, and what the numbers do not prove.

## What is measured

The benchmark compares two variants inside the same JSDOM simulation of the Bondage Club
R135 chat pipeline (`tests/helpers/bc-chat-sim.js`):

- **Baseline (unbounded):** the simulated R135-style `ChatRoomMessageDisplay` ->
  `ChatRoomAppendChat` pipeline with no BCO userscript. Every message stays in
  `#TextAreaChatLog`.
- **BCO:** the same simulation with the built `dist/bco.user.js` userscript evaluated in
  the page, using the official Mod SDK v1.2.0 (`tests/vendor/bcmodsdk-1.2.0.js`).

For each message count (default 50, 500, 1,000 and 5,000), with a fresh simulation per run
and default 3 repetitions:

| Metric | Definition |
| --- | --- |
| Median total (ms) | Median wall time of the append loop for `N` messages (after 20 warm-up messages), using `performance.now()`. |
| Mean (ms/msg) | Median total divided by `N`. |
| Rendered messages | Direct `.ChatMessage` children of `#TextAreaChatLog` that are not `.chat-room-sep`. |
| Chat log DOM nodes | Number of element nodes inside `#TextAreaChatLog`, including the log element itself. |
| Archive entries | BCO chat module `getStats().archiveSize` when exposed (`n/a` for baseline). |
| Active lookup (µs) | Mean time of `ChatRoomMessageGetById` for an active message (`N-5`), 60 iterations after 5 warm-up calls. |
| Old/archived lookup (µs) | Mean time of `ChatRoomMessageGetById` for message `N-80` (`n/a` for `N < 100`). With BCO this message is outside the rendered window and is served from the bounded archive; for baseline it is still in the DOM. |
| Heap delta (MB) | Optional: only when Node runs with `--expose-gc`; forced GC before the append loop and after lookups, median across runs. |

## Reproduction

```bash
npm run build
node scripts/benchmark.mjs
# optional heap readings:
node --expose-gc scripts/benchmark.mjs
```

Results are printed and written to `benchmarks/results.md` with the exact date, Node.js
version, jsdom version and configuration.

## Real-browser layout benchmark

JSDOM has no layout engine, so `scripts/benchmark-browser.mjs` repeats the DOM-size part of
the comparison in a real headless Chromium browser (Chrome or Edge, found automatically or
set with `BCO_BROWSER`):

- The harness renders a Bondage-Club-like chat log: `.ChatMessage` rows with a 32px avatar,
  bold `.ChatMessageName`, `.chat-room-message-content` text, timestamp, a fixed-height
  scrolling container and wrapping text.
- **Unbounded baseline:** every message stays in the log.
- **Bounded (50):** before each append, the oldest `.ChatMessage` is removed when 50 are
  already rendered (the same retire-before-append boundary as BCO). Archive bookkeeping is
  not included; this isolates layout and DOM cost.
- **Append+autoscroll:** each message is built and appended, then
  `log.scrollTop = log.scrollHeight` forces synchronous layout and autoscroll, once per
  message. The median total over 3 repetitions is reported.
- **Resize relayout:** after the append loop, the chat container height is toggled between
  320px and 318px and `scrollHeight` is read to force a full relayout, 20 times. This
  approximates the cost of container resizes (for example the chat input growing) with a
  large rendered log.
- Final active message count and chat DOM node count are recorded.

Results are written to `benchmarks/browser-results.md`. Reproduce with:

```bash
npm run benchmark:browser
# optional:
BCO_BROWSER="C:/path/to/chrome.exe" BCO_BROWSER_SIZES=500,1000,2000,5000 BCO_BROWSER_REPS=3 npm run benchmark:browser
```

Limits of the browser benchmark:

- It is a layout proxy, not Bondage Club: it does not load the real game, its CSS, its Mod
  SDK, CRABS, BCX or `dist/bco.user.js`.
- It excludes BCO's retention script time (measured separately in JSDOM), paint/raster
  time, GPU work, networking and multi-addon behaviour.
- Absolute numbers depend on machine, browser version and power settings; compare the two
  variants within the same run.

## v1.1 benchmark (`scripts/benchmark-v11.mjs`)

`scripts/benchmark-v11.mjs` generates `benchmarks/v1.1-report.md` with the ten required
sections (environment/game version, browser/hardware, baseline results, BCO results,
methodology, sample counts, medians/percentiles where measured, limitations, regression
findings, conclusions). It compares the built `dist/bco.user.js` against baseline R135-style
simulation for:

- **Chat append at 5,000 messages:** JSDOM append loop, rendered messages, DOM nodes and
  archive record count (baseline keeps all messages in the DOM; BCO keeps 50 rendered and up
to 300 lightweight records).
- **Collapsed separator workload:** 500 hidden messages in a collapsed room section; both
  variants must keep the section's messages, hidden flags and header count. This measures the
  extra BCO protection-scan cost while collapsed (DOM is equal by design).
- **Canvas text wrapping:** repeated `fragmentText` calls measuring `measureText` calls and base
  calls for baseline vs BCO (cold cache then steady-state hits), using the R135-faithful
  simulator.
- **Idle server queue:** repeated `ServerSendQueueProcess` pumps counted with the base pump call
  counter for baseline vs BCO (`runtime` module).
- **Browser layout proxy excerpt:** embeds the current `benchmarks/browser-results.md` if
  present. Run `npm run benchmark:browser` first, and run `benchmark-v11.mjs` after the final
  build so the artifact hash/size and browser excerpt match the release.

Reproduce:

```bash
npm run build
node --expose-gc scripts/benchmark.mjs
npm run benchmark:browser
node --expose-gc scripts/benchmark-v11.mjs
```

Limits of the v1.1 benchmark:

- All chat/wrap/idle workloads are JSDOM/Node simulations of R135 functions; they are not the
  live game, do not include paint/raster/GPU or networking, and JSDOM timings vary.
- The collapsed-separator workload uses simulated R135 collapse semantics; browser rendering
  of the hidden section is not measured.
- No live logged-in FPS, frame-time percentile or heap profile exists. The headless startup
  smoke test only shows that BCO starts and hooks correctly on the live R135 page.
- Real installed CRABS/BCX/BCTweaks are not executed.

## v1.2 benchmark (`scripts/benchmark-v12.mjs`)

`scripts/benchmark-v12.mjs` generates `benchmarks/v1.2-report.md` with all 17 requested v1.2
report items: version/commit, game version, browser, hardware/environment, baseline results,
updated results, methodology, sample sizes, median/percentile values, memory results,
frame-time results (explicitly "no live frame-time/FPS measurement", with proxy data separated),
chat results, simulated room-entry results, BCO overhead, regression findings, compatibility
results and remaining limitations. It also appends a source-analysis summary and reproduce
commands. `benchmarks/v1.1-report.md` remains as the historical v1.1 report.

Workloads (all JSDOM simulation unless marked; same-run comparisons):

- **Chat append at 50/500/1,000/5,000 messages** with rendered/DOM/archive counts, active and
  archived `ChatRoomMessageGetById` lookup median/p95, and optional heap delta.
- **SDK pass-through hook overhead** on `ChatRoomAppendChat` (a non-BCO mod hook that only calls
  `next`) at the largest message count, plus a pass-through hook on `ServerSendQueueProcess`,
  to separate Mod SDK router cost from BCO's own hook logic.
- **Collapsed separator workload** (500 hidden messages): correctness keeps the DOM, so time and
  exact rendered/hidden/header/restored counts are reported.
- **`fragmentText` wrap cache** (base calls, `measureText` calls and timing, cold and steady) and
  **`GetWrapTextSize`** (R135-faithful simulation function; reports only when available, whether
  BCO hooks it, and whether output font signatures match baseline).
- **Idle `ServerSendQueueProcess`**: baseline, pass-through SDK hook and BCO, with base pump
  invocation counts and per-frame JSDOM cost.
- **Simulated room transitions**: repeated separator + 60 messages + collapse/10 hidden + player
  uncollapse + `ChatRoomLeave()` + simulated re-entry cycles; reports time, final counts and
  room-leave cleanup counters. It is not a live room-load/network/layout measurement.
- **Accelerated long-session simulation**: repeated cycles of incoming messages (chat/emote/
  whisper), outbound chats with echoes, wrap calls, separator collapse/uncollapse and periodic
  simulated room leaves, with per-cycle snapshots of heap after forced GC (with `--expose-gc`),
  DOM nodes, rendered messages, archive size, wrap-cache size, pending echo count, hook count and
  diagnostics budgets. It is an accelerated JSDOM simulation, **not** a real-time 15 min / 30 min
  / 1 h / 3 h / 6 h session.
- **Integrity/compatibility checks** in the built userscript: one SDK registration, no direct
  patching, required v1.2 hook set, no `ChatRoomSendChat` hook, `ChatRoomLastMessage` not trimmed
  past 200 entries (auto-punish length check and PageUp recall), archive bounds/duplicate lookups,
  outbound traffic parity with baseline, no resend on reconnect, and dispose cleanup.
- **DOM micro-profile**: direct-child `classList` scan vs `className` scan, collapse-state
  `querySelector` vs cached button attribute, and selector-query vs `getElementsByClassName`
  record extraction, to show which DOM adapter costs dominated v1.1 retention overhead.

The `tests/helpers/bc-chat-sim.js` simulator now also models R135 `ChatRoomScrollHistory` and
`GetWrapTextSize` (with base-call counters) for these workloads; existing simulation fidelity is
unchanged. The report clearly separates static source facts, JSDOM simulation, headless browser
layout proxy results (quoted from `benchmarks/browser-results.md`), the optional live startup
smoke note (`benchmarks/live-smoke.md`, if present) and unverified live gameplay / real addons.

Reproduce:

```bash
npm run build
npm run benchmark:browser
node --expose-gc scripts/benchmark.mjs
node --expose-gc scripts/benchmark-v12.mjs
# optional environment overrides: see the header of scripts/benchmark-v12.mjs
```

Limits of the v1.2 benchmark:

- JSDOM still has no layout engine or GPU; absolute timings and ratios are machine/run specific.
- The long-session workload is accelerated simulation, not real-time gameplay; no live 6-hour
  heap, frame-time, FPS or idle-CPU profile exists.
- No real installed CRABS/BCX/BCTweaks or Violentmonkey installation is executed.
- The `GetWrapTextSize` workload uses a synthetic 7 px/character canvas with a high max-line
  value, so it measures cache lookups rather than the font-shrink recursion path; output fonts
  are compared with baseline as a correctness check.
- Negative results are kept in the report (for example, JSDOM append script time may remain above
  the unbounded baseline because its layout savings are excluded from that simulation).

## v1.3 benchmarks

### Synthetic menu microbenchmark (`scripts/benchmark-v13.mjs`)

Node.js-only benchmark of the actual v1.3 `menu-cache` and `menu-preload`
module factories against v1.2-equivalent base implementations on deterministic,
R135-shaped synthetic data. It writes `benchmarks/v1.3-synthetic-results.md`
(no browser, no live game, no network):

- **Preload model:** runs `menu-preload` against a virtual clock (`GameReadyState.load`
  resolves at t=0, idle steps every 16 ms, fake `TextPrefetch`/`TextPrefetchFile`)
  and checks the 11 targets run in contract order. Per-target completion times use
  an illustrative latency model taken from earlier live R135 observations, not a
  live measurement.
- **Appearance map cache:** 3000 appearance assets, 45 groups, 420 owned items,
  comparing the base implementation, cache hits and cache misses; output equality
  is checked before timing.
- **Inventory sort:** 134 mixed numeric/case/accented sort orders, base
  `localeCompare` per comparison vs the reused `Intl.Collator` hook; order equality
  is checked.
- **Helper fast path:** 268 `InventoryReplaceAppearance` helper calls per group
  build with fresh input arrays holding the same item references; compares 268
  base rebuilds vs the hook (steady hit build and first build) and checks the
  helper appearance equality.
- **Bypass/delegate overhead:** 200,000 iterations on invalid/delegated inputs.

Limits: Node.js and synthetic data only; no live game, layout, canvas, image
loading, network wait or long-session memory. Percentiles vary with JIT/GC.

### Live R135 comparison (`benchmarks/v1.3-live-results.md`)

Headless Chrome on the real R135 page (`GameVersion = R135`, Mod SDK v1.2.0),
not logged in, comparing the built v1.2.0 artifact and the final v1.3.0 artifact
in separate fresh browser profiles with the same seeded synthetic player (420
owned items, 8 wardrobe outfits, fixed `Math.random` seed). Reproduce with:

```bash
node scripts/benchmark-live-v13.mjs
```

The harness reads the v1.2.0 baseline from `git show cf895db:dist/bco.user.js`
(or `BCO_V12_ARTIFACT`), the v1.3.0 artifact from `dist/bco.user.js` (or
`BCO_V13_ARTIFACT`), needs network access to live R135 and a local Chrome/Edge
(`BCO_BROWSER` overrides auto-detection), and writes raw JSON to
`benchmarks/v1.3-live-raw.json` (or `BCO_LIVE_OUT`). `BCO_LIVE_PROBE=0` skips
the probe. It waits for `menu-preload` to finish before measuring. It records
module/hook counts, direct patches, console errors, prefetch and cache stats,
cache-output equality against the original game functions, and
`performance.now()` timings for Appearance, InformationSheet, Cloth
`DialogInventoryBuild`, Wardrobe, Preference/tabs, Title, OnlineProfile and
`Layering.Init`, plus a focused 8-sample warm-open probe for InformationSheet,
Title and OnlineProfile. The final reported run used one fresh-profile run per
variant. Results are in `benchmarks/v1.3-live-results.md`.

Limits: synthetic player, not signed in, no real user session; single-process
timings depend on machine, network and browser frame timing; no real addons,
logged-in gameplay, long session, FPS/heap/frame-time profile or Violentmonkey
installation test. Prefetch benefit depends on when a menu is opened after
startup.

### v1.3 JSDOM report (`scripts/benchmark-v13-report.mjs`)

`scripts/benchmark-v13-report.mjs` is the v1.3 version of the full JSDOM report
generator (`benchmarks/v1.3-report.md`). It runs the same chat, collapsed
separator, wrap, `GetWrapTextSize`, idle-queue, SDK pass-through, simulated
room-transition and accelerated long-session workloads as v1.2, plus integrity
checks for 8 active modules, all 17 hooks, the three `menu-cache` hooks, one SDK
registration, no direct patches, no history trim, archive bounds, no extra
traffic and dispose cleanup. It embeds the current `benchmarks/browser-results.md`
and `benchmarks/v1.3-live-results.md` excerpts.

Reproduce:

```bash
npm run build
npm run benchmark:browser
node --expose-gc scripts/benchmark.mjs
node scripts/benchmark-v13.mjs
node --expose-gc scripts/benchmark-v13-report.mjs
```

`scripts/benchmark-v12.mjs` and `benchmarks/v1.2-report.md` remain as the
historical v1.2 report generator and report; run them only with the v1.2 dist
if v1.2 numbers need to be regenerated.

## v1.4 benchmarks

### Synthetic cache/warm-up microbenchmark (`scripts/benchmark-v14.mjs`)

Node.js-only benchmark of the actual v1.4 cache manager, text-wrap caches,
appearance-map cache, preview URL selection and image-warm controller on
deterministic, R135-shaped synthetic data. No browser, JSDOM, network or live
game. It writes `benchmarks/v1.4-synthetic-results.md`:

- **Cache manager:** 5 registered providers; `report(bytes)` and `snapshot()`
  per-op timings; register/unregister/dispose cycle; an over-budget eviction
  scenario checking priority → recency → size order and hot-cache survival.
- **Wrap cache capacity:** 600 unique wrapped messages × 4 passes, comparing a
  256-entry cache (v1.3 limit) with a 2,048-entry cache (v1.4 limit): base
  calls, hits, evictions, entries and elapsed time, with output equality.
- **Appearance cache capacity:** 3,000 synthetic assets / 45 groups / 420 owned
  items and 12 cycling states × 4 passes, comparing 4-entry (v1.3) and 16-entry
  (v1.4) caches: base calls, hits, evictions, estimated bytes, elapsed time and
  output equality.
- **Preview selection and image warming:** `selectPreviewUrls` timing (27 from
  40 items, cap, hidden skip, dynamic suffix, duplicate, malformed) and the
  controller on a virtual clock (16 ms idle interval, 8 ms simulated decode):
  full warm run, dedupe, existing-game-image skip, `ScreenIsLoading` busy
  deferral, dispose cancellation, pending/entry/byte bounds and estimated
  decoded bytes (`width * height * 4`).

Limits: Node.js and synthetic data only; virtual-clock results are a model,
not live game timing, real image decode or browser/GPU memory. The live
headless comparison is recorded separately (below).

### Live R135 comparison (`benchmarks/v1.4-live-results.md`)

Headless Chrome on the real R135 page (`GameVersion = R135`, Mod SDK v1.2.0),
**not logged in**, comparing the built v1.3.0 artifact (`git show
d3ad7eb:dist/bco.user.js` or `BCO_V13_ARTIFACT` / `BCO_V13_GIT_REF`) with the
final v1.4.0 artifact (`dist/bco.user.js` or `BCO_V14_ARTIFACT`) in separate
fresh browser profiles with the same seeded synthetic player (420 owned items,
8 outfits, fixed `Math.random` seed; set up without server sends). Reproduce:

```bash
node scripts/benchmark-live-v14.mjs
BCO_V14_PROBE=1 node scripts/benchmark-live-v14.mjs
```

The harness waits for `menu-preload` to finish, records startup/module/hook
counts, direct patches, console errors/warnings, cache/sort equality against
the original game functions, `BCO.getDiagnostics().caches`, CDP
`Runtime.getHeapUsage`, `performance.memory`, `Memory.getDOMCounters`, long
tasks (`PerformanceObserver('longtask')`), step timings (Appearance,
InformationSheet, Cloth `DialogInventoryBuild` first/repeat/after item apply,
Wardrobe, Preference/tabs, Title, OnlineProfile, `Layering.Init`), a preview
warming probe (`DrawImageCache` state before/after idle wait and `warmup`
counters), and a headless rAF interval proxy around 10 repeated dialog builds.
`BCO_V14_PROBE=1` adds an 8-sample warm-open probe for InformationSheet, Title
and OnlineProfile (direct and sequential). The harness also runs a warming
benefit probe on two fresh v1.4 pages: `warm-off` (same shipped v1.4 artifact,
but `AssetGetPreviewPath` throws only during `DialogInventoryBuild`, so the
warmup hook selects zero URLs) and `warm-on` (normal v1.4, waiting until all
queued warm URLs settle). Each session opens Appearance/Cloth, then calls the
real R135 `AppearanceRun()` at Cloth page offsets 0, 9 and 18 and records the
`DrawImageCache` state before the draw plus the time until all 9 visible
previews of that page are loaded. `BCO_V14_WARM_WAIT_MS` defaults to
90,000 ms; idle warming in headless uses the 2 s `requestIdleCallback` timeout
under the game's continuous loop. Raw JSON: `benchmarks/v1.4-live-raw.json`
(or `BCO_V14_LIVE_OUT`). Results and scope limits are in
`benchmarks/v1.4-live-results.md`.

Limits: synthetic player, not signed in, no real user session; one fresh
profile run per variant (v1.3 first, v1.4 second); single-sample steps are
noisy and mixed; no real addons, logged-in gameplay, long session, FPS/frame-
time profile or Violentmonkey install test. The warming benefit probe measures
only the Cloth preview grid draw (`AppearanceRun`) in headless Chrome across
three pages in one session per condition; it is not a general first-paint or
real-user-latency measurement. Warming during the v1.4 run adds work that the
v1.3 run does not do.

### v1.4 JSDOM report (`scripts/benchmark-v14-report.mjs`)

`scripts/benchmark-v14-report.mjs` is the v1.4 version of the full JSDOM report
generator (`benchmarks/v1.4-report.md`). It runs the same chat, collapsed
separator, wrap, `GetWrapTextSize`, idle-queue, SDK pass-through, simulated
room-transition and accelerated long-session workloads, plus 24 integrity
checks for 9 active modules, all 18 hooks, the three `menu-cache` hooks, the
observational `warmup` `DialogInventoryBuild` hook, one SDK registration, no
direct patches, no history trim, archive bounds, no extra traffic, v1.4 cache
limits/cache-manager snapshot and dispose cleanup. It embeds the current
`benchmarks/browser-results.md` and `benchmarks/v1.4-live-results.md` excerpts.

Reproduce:

```bash
npm run build
npm run benchmark:browser
node --expose-gc scripts/benchmark.mjs
node scripts/benchmark-v14.mjs
node --expose-gc scripts/benchmark-v14-report.mjs
```

The v1.3, v1.2 and v1.1 report generators remain unchanged for their matching
historical dist versions.

## v1.5 benchmarks (equip responsiveness recovery)

v1.5 focuses on item-equipping responsiveness and warm-up CPU overhead. Two new
generators were added; the v1.4 generators and reports stay unchanged for the
v1.4 release.

### Synthetic v1.5 benchmark (`scripts/benchmark-v15.mjs`)

Node.js-only microbenchmarks on deterministic synthetic R135-shaped data (no
browser, JSDOM, network or live game). Writes
`benchmarks/v1.5-synthetic-results.md`:

- **`InventoryReplaceAppearance` helper fast path:** v1.4-equivalent snapshot
  validation (re-implemented from the verified v1.4.0 source logic) vs the
  actual v1.5 controller hook with the same fresh filtered input, including
  the base-call/hit counts and helper appearance equality.
- **`DialogInventorySort`:** base `localeCompare` per comparison vs the reused
  `Intl.Collator` hook; order and `undefined` return checked.
- **Appearance map cache:** 2,970 synthetic assets / 45 groups / 420 owned
  items with an R135-faithful `InventoryAvailable` cost model; cached hit vs
  base recompute, fresh-copy and output equality checks, estimated bytes.
- **`fragmentText` wrap cache:** 600 unique texts x 4 passes against an
  R135-shaped `fragmentText` with `measureText` calls; result equality,
  measureText reduction, 2,048-entry bound and eviction.
- **Cache manager:** `report()` and `snapshot()` per-op cost with five
  providers.
- **Preview selection and warm-up controller (virtual clock):** full
  synchronous `selectPreviewUrls` over 27 of 40 items (the work v1.4 ran in
  every `DialogInventoryBuild` hook) vs the v1.5 incremental idle selection;
  a virtual-clock run of `requestSelection` with one interaction event check
  reports selection slices, warmed/loaded counts, `taskSlices` and
  `deferredInteraction`.

Reproduce: `node scripts/benchmark-v15.mjs` (optional env:
`BCO_V15_HELPER_ITERS`, `BCO_V15_SORT_ITERS`, `BCO_V15_APPEARANCE_PASSES`,
`BCO_V15_WARM_SELECT_ITERS`). Limits: Node.js and synthetic data only; no
canvas, DOM, image decode or real game code beyond the imported BCO modules.
The v1.4 validation column is a like-for-like re-implementation, not the old
bundle running.

### Live R135 equip/responsiveness comparison (`benchmarks/v1.5-live-results.md`)

Headless Chrome via raw CDP on the real R135 page (`GameVersion = R135`, Mod
SDK v1.2.0), **not logged in**, seeded synthetic player (420 owned appearance
items, 8 outfits, fixed `Math.random` seed), fresh Chrome profile per variant,
verified v1.4.0 baseline (`git show 6eebf7d:dist/bco.user.js` or
`BCO_V14_ARTIFACT`) vs the final v1.5.0 artifact (`dist/bco.user.js` or
`BCO_V15_ARTIFACT`). Writes raw JSON to `benchmarks/v1.5-live-raw.json`.

Measured per variant:

- **Appearance equip flow (primary):** the exact R135 `AppearanceClick`
  sequence (`Screens/Character/Appearance/Appearance.js:1541-1563`) on the
  Cloth group: `InventoryAllow` -> `CharacterAppearanceSetItem` ->
  `CharacterRefresh` -> `DialogInventoryBuild` -> `AppearancePreviewBuild` ->
  `AppearanceMenuBuild`, alternating usable Cloth assets for `N` samples
  (default 12, `BCO_V15_APPLY_SAMPLES`) with a 300 ms pause between samples
  (`BCO_V15_APPLY_GAP_MS`). Each step and the total report n, median, mean,
  min, max and p95. Scenario A runs immediately after opening the Cloth group
  (warm-up pending); scenario B runs after a bounded wait for warm-up to
  settle (or stall/timeout) to separate background contention from pure BCO
  path cost. Worn-item and rebuilt-inventory results are verified. Before each
  timed sample the harness dispatches one synthetic untrusted `window`
  `pointerdown` event to represent the click that starts the equip handler
  (`BCO_V15_SIMULATE_INPUT=0` disables this); it is not a trusted input event
  and is not timed.
- **Dialog item-grid / struggle-apply workload:** scripted R135 `Dialog.js`
  approximations: `DialogInventoryBuild(..., false, false, false)`, then
  `InventoryDisallow` for up to 20 items (the `GetClickStatus` per-button
  check), then `InventoryRemove` -> `InventoryWear(..., false)` ->
  `CharacterRefresh(C, true, true)` -> `DialogInventoryBuild`, timed per step
  and total with the same sample count. This is a scripted call sequence, not
  a real dialog session.
- **Menu regression checks:** Appearance reopen, repeated Cloth
  `DialogInventoryBuild` and `DialogInventorySort` (median, spread, n).
- **Warm-up overhead:** `warmup` module stats (`selectionPending`,
  `taskSlices`, `maxTaskMs`, `avgTaskMs`, `budgetExceeded`,
  `deferredInteraction`, `deferredBusy`, `deferredNoIdle`,
  warmed/loaded/failed/skippedExisting/estimatedLoadedBytes), long tasks
  (`PerformanceObserver('longtask')`) and headless rAF interval proxies around
  repeated builds and repeated equips (proxies only, not FPS). v1.5 runs work
  only on genuine idle callbacks (`didTimeout` false with enough remaining
  time); timeout-only callbacks are deferred without work and without a retry
  timer. Headless Chrome often grants no genuine idle, so warm-up can stay
  deferred for the whole run; that is reported, not hidden.
- **Warm-up benefit probe (separate fresh pages, optional):** candidate
  warm-off (`AssetGetPreviewPath` throws only during `DialogInventoryBuild`)
  vs warm-on (normal path, bounded wait for warm-up to settle/stall), calling
  the real R135 `AppearanceRun()` at Cloth pages 0/9/18 and timing until the 9
  visible previews load. If headless Chrome grants no genuine idle, the warm-on
  page performs no warm-up work and the probe shows no preload benefit; the
  deterministic integration tests cover genuine-idle warming instead. Skipped
  with `BCO_V15_SKIP_WARMING_PROBE=1`.
- **Correctness/startup:** 9 modules / 18 hooks, 0 patches, one BCO
  registration, console errors/warnings, `menu-preload` 11/11,
  appearance-map/sort equality with captured original functions,
  `BCO.getDiagnostics().caches` and `BCO.getDiagnostics().compat` snapshots.
  The raw JSON records baseline/candidate artifact bytes and sha256 hashes under
  `artifacts`.

Reproduce:

```bash
node scripts/build.mjs
node scripts/benchmark-live-v15.mjs
# faster local smoke (not for final results):
BCO_V15_SKIP_WARMING_PROBE=1 BCO_V15_APPLY_SAMPLES=8 BCO_V15_WARM_WAIT_MS=15000 node scripts/benchmark-live-v15.mjs
```

Optional env: `BCO_BROWSER`, `BCO_V14_ARTIFACT`, `BCO_V14_GIT_REF`,
`BCO_V15_ARTIFACT`, `BCO_V15_LIVE_OUT`, `BCO_V15_APPLY_SAMPLES`,
`BCO_V15_APPLY_GAP_MS`, `BCO_V15_WARM_WAIT_MS` (default 45,000 ms),
`BCO_V15_WARM_STALL_MS` (default 8,000 ms), `BCO_V15_SKIP_WARMING_PROBE=1`,
`BCO_V15_ONLY_EQUIP=1`.

Limits: headless Chrome without GPU, synthetic player, not logged in, one
fresh profile per variant; no real addon install, no Violentmonkey install,
no logged-in gameplay. Headless `requestIdleCallback` behavior differs from a
real visible tab. The dialog workload is a scripted approximation of the R135
functions, not a real click/dialog session. All live-page numbers must be
recorded as **live R135 measurement with a synthetic player, not logged-in
gameplay**; real user-observed gameplay evidence is separate and not produced
by this harness.

### v1.5 integration and verification

- In v1.5.0, `tests/integration/v15.integration.test.js` covered the deferred
  warm-up hook, idle slice budgets, interaction pause/resume and stale
  cancellation. In v1.5.1 production no longer registers `warmup`; the
  built-artifact tests now assert 8 active modules, 17 hooks, no `warmup`
  module and no `DialogInventoryBuild` hook, plus zero preview-path,
  hidden-check, image, idle-callback or timer work from `DialogInventoryBuild`
  or input events. They also cover the R135 Appearance equip call order,
  fast-path invalidation, base/external error propagation, external addon hook
  preservation before/after BCO on every fast-path target, missing optional
  game functions, dispose/re-init and traffic/history preservation.
- Optional warm-up source tests remain in `tests/warmup/`, `tests/images/` and
  `tests/memory/v14-cache-lifecycle.test.js` (they instantiate the disabled
  module directly). Other unit suites live in `tests/menus/`, `tests/runtime/`,
  `tests/compat/`, `tests/cache/` and `tests/rendering/`.

### v1.5.1 live comparison (`benchmarks/v1.5.1-live-results.md`)

The same headless R135 harness compares the **v1.2.0 baseline** (`git show
cf895db:dist/bco.user.js` or `BCO_V14_ARTIFACT` with
`BCO_V14_GIT_REF=cf895db`) against the final **v1.5.1** artifact
(`dist/bco.user.js`). Set `BCO_V15_LIVE_OUT=benchmarks/v1.5.1-live-raw.json`;
the harness defaults without env overrides still target the historical v1.5.0
comparison (baseline `6eebf7d`, output `benchmarks/v1.5-live-raw.json`) and
must not overwrite it for new runs. Historical `benchmarks/v1.5-live-*` files
are left unchanged. Harness output keys remain `v14`/`v15` for historical
reasons; the raw JSON records both artifact byte sizes and sha256 hashes under
`artifacts`.

What changes in this comparison:

- Baseline startup is 6 modules / 14 hooks; candidate startup is 8 modules /
  17 hooks with no `warmup` module and no `DialogInventoryBuild` hook. The
  compatibility gate snapshot appears only on v1.5.1; `menu-preload` is
  measured only on v1.5.1.
- The scenario B label is "second batch": the harness `warmWait` returns
  immediately for both variants because neither has a production warm-up
  module (`supported: false`). It is not a warmed-versus-unwarmed comparison.
- Warm-up stats snapshots are `null` for both. The optional warming probe still
  runs two candidate fresh-page sessions (`warm-off` and `warm-on`), which are
  the same build in v1.5.1; any difference is load noise, not a BCO preload
  effect. With no `warmup` stats the `warm-on` session ends at the 8 s stall
  guard; that wait is recorded, not hidden.
- Correctness rows: 0 captured errors, one BCO registration, 0 direct patches,
  appearance-map/sort equality checks, cached maps fresh, `Assets` and
  `DialogInventory` remain arrays, and 12/12 equip and dialog verification.

Reproduce:

```bash
npm run build
BCO_V14_GIT_REF=cf895db BCO_V15_LIVE_OUT=benchmarks/v1.5.1-live-raw.json \
  node scripts/benchmark-live-v15.mjs
```

Limits are the same as the v1.5 live harness: headless Chrome without GPU,
synthetic player, not logged in, one run per variant, no real addons or
Violentmonkey, no real desktop genuine-idle periods and no logged-in gameplay.
Headless Chrome's `requestIdleCallback` behavior is not a visible desktop tab;
production v1.5.1 has no preview warm-up at all. Desktop interaction feel and
logged-in gameplay remain **NOT TESTED**.

### Evidence levels used in v1.5 reports

1. **Static R135 source facts** (downloaded R135 `Scripts/*.js` and
   `Screens/Character/Appearance/Appearance.js`).
2. **Unit tests** (Vitest, fake ctx/JSDOM where needed; no `src/core` imports in
   unit tests).
3. **JSDOM black-box integration** of the built userscript (not the live game,
   no layout).
4. **Node synthetic microbenchmarks** (`benchmarks/v1.5-synthetic-results.md`;
   not browser or game timing).
5. **Headless Chrome live R135 with a synthetic player, not logged in**
   (`benchmarks/v1.5.1-live-results.md` for v1.5.1; historical
   `benchmarks/v1.5-live-results.md` for v1.5.0; real R135 functions in a real
   browser, but no login, no real player input and no real addons).
6. **User-observed gameplay**: reported by the user separately; not measured
   by these harnesses. Never label synthetic or headless results as logged-in
   gameplay or real FPS.

## v1.6 chat and action live comparison (`benchmarks/v1.6-live-results.md`)

The v1.6 harness is `scripts/benchmark-live-v16.mjs`. It loads the real R135 page in
headless Chrome (`--headless=new --disable-gpu`) with a fresh browser profile per
variant, **not logged in**, a seeded synthetic player (420 owned appearance items, 8
outfits, 27 appearance entries), a synthetic room/sender and a fixed 900x650 chat layout
box. It compares four variants in one run: plain R135 (`none`), v1.2.0 (`git:cf895db`),
v1.5.1 (`git:ab4b1a3`) and the candidate file.

Env: `BCO_V16_VARIANTS` (semicolon-separated `label=kind:value`, kind `none`, `git` or
`file`), `BCO_V16_CHAT_SAMPLES` (default 24), `BCO_V16_WRAP_ROUNDS` (default 8),
`BCO_V16_ACTION_SAMPLES` (default 12), `BCO_V16_GAP_MS` (default 250), `BCO_V16_OUT`,
`BCO_V16_SKIP_CHAT`, `BCO_V16_SKIP_ACTION`, `BCO_BROWSER`.

Workloads:

- **Chat input:** single event sync dispatch and 8-event bursts, base-handler pass counts,
  label and applied-height checks, plus frame wait observations (frame wait includes display
  refresh, about 16-17 ms, and is not pure JS).
- **Text wrap:** 8 rounds of 8 unique and repeated `fragmentText`, `GetWrapTextSize` and
  `DrawTextWrap` cases with base-call and `measureText` counters and mixed-call output
  signatures.
- **Send/runtime:** local message generation and send prep, 2,000-call `ServerSendQueueProcess`
  samples with an empty readable queue, and 2,000-call `ServerSend` early-return samples
  (temporarily guarded `Player.CharacterID` so no socket traffic occurs).
- **Chat append/display/receive:** 40 appends to a pre-filled pure log and to a
  leading-separator log; 30 `ChatRoomMessageDisplay` calls; 30 full `ChatRoomMessage`
  receive calls. Checks active message count (50-74 batch window), last/old message lookup,
  long message rendering, separator integrity and zero display/receive failures.
- **Actions:** seeded Appearance equip sequence (`InventoryAllow`, `CharacterAppearanceSetItem`,
  `CharacterRefresh`, `DialogInventoryBuild`, `AppearancePreviewBuild`, `AppearanceMenuBuild`),
  repeated `DialogInventoryBuild`, direct `InventoryAllow`, appearance-map and sort repeats
  with equality/fresh-copy/return checks, 20-item `InventoryDisallow` selection loop, and a
  scripted R135 remove/wear/refresh/rebuild sequence approximating struggle-success apply
  (not the real `DialogStruggleStop` minigame).
- **Startup/integrity:** modules, SDK hooks, patches, BCO registrations, compatibility
  snapshot, preload stats, cache-manager estimates, whole-page CDP heap at checkpoints,
  captured console errors/warnings, and per-call summary stats (n, median, mean, min, max,
  p95).

Limitations: headless Chrome without GPU, synthetic player/room and synthetic DOM events,
not logged in, no network/server latency, one run per variant, no real addons or
Violentmonkey. The scripted action sequence is not a real click session. Local script
timings only. Desktop genuine-idle behaviour, real logged-in gameplay and real addon
installs remain **NOT TESTED**.

## v1.6.1 chat/action correction harness (`benchmarks/v1.6.1-live-results.md`)

`scripts/benchmark-live-v161.mjs` runs plain R135, the committed v1.6.0 artifact
(`git:633fee1`) and the candidate in fresh profiles on the real R135 page in headless
Chrome (not logged in, synthetic player/room, network/server excluded). It measures:

- **Event-to-visible chat input:** synchronous handler completion, base handler passes,
  immediate visible update counts and event-to-visible time for a single event and an
  8-event burst, using a rAF boundary check. It also records input label/height integrity.
- **Chat pipeline:** append pure/leading-separator, display, receive, wrap helpers,
  send prep, empty-queue pump and `ServerSend` idle probes, with message/history/lookup/
  separator integrity checks.
- **Actions:** equip total and sync+first-frame wait, `CharacterRefresh` call counts,
  `DialogInventoryBuild`, repeated build, selection, dialog-grid flow, restraint-apply
  approximation, appearance-map/sort equality and refresh counts.
- **Simulated addon mode (`BCO_V161_ADDON=1`):** installs a real Mod SDK mod
  `BCOBenchAddon` (priority -10) on 9 targets before the BCO variant and checks that the
  addon hook and base both run on each target, plus the same timing/integrity checks.
  This is a simulation, not a real addon install.
- **Snapshots:** startup version/status/module/hook counts, compat state, preload state,
  BCO cache estimates, whole-page CDP heap and captured console errors/warnings.

Settings used for the final report: `BCO_V161_CHAT_SAMPLES=24`,
`BCO_V161_WRAP_ROUNDS=8`, `BCO_V161_ACTION_SAMPLES=12`, `BCO_V161_GAP_MS=250`; 5 main
runs and 4 runs with `BCO_V161_ADDON=1` on the final artifact. Runs 4–5 main and run 4
addon rotated the variant order (`candidate;v1.6.0;plain` / `v1.6.0;plain;candidate`) to
check run-order bias. Raw files are `benchmarks/v1.6.1-live-raw.json` through `-5`,
`benchmarks/v1.6.1-addon-raw.json` through `-4`, with summary
`benchmarks/v1.6.1-aggregate.json`. Results are run-to-run means/ranges of medians and
p95 for each variant; they are headless runs, not logged-in gameplay, and action paths
are scripted approximations.

## v1.7 chat/action regression check

The final v1.7.0 chat/action comparison reuses `scripts/benchmark-live-v161.mjs` with variants `plain=none;v1.6.1=git:f75b40f;candidate=file:dist/bco.user.js` (5 runs with rotated order, the same 24/8/12/250 ms settings and a fresh profile per variant). Raw runs are `benchmarks/v1.7-regression-raw.json` through `-5`; results are in [`v1.7-regression-results.md`](v1.7-regression-results.md). Limits are the same as the v1.6.1 report: headless Chrome, synthetic player/room, not logged in, no real addons, and the restraint path is a scripted `DialogStruggleStop` approximation.

## Limitations

- **No layout engine in JSDOM.** JSDOM does not compute CSS layout, paint, scrolling, or
  font metrics. Append and lookup timings in `benchmarks/results.md` exclude layout/paint
  cost; that cost is measured separately by the real-browser benchmark above.
- **Simulation, not the live game.** The simulated pipeline follows the R135 source
  functions that BCO interacts with, but it is not Bondage Club and it does not include
  network I/O, canvas drawing, or other add-ons.
- **No live CRABS, BCX or BCTweaks.** Add-on coexistence is covered separately by the simulated
  compatibility tests in `tests/integration/*.test.js`; the real add-ons are not executed here.
- **v1.4 cache bytes are estimates.** The cache manager's total/category budgets are soft
  headroom, not allocated memory; the 300 MiB total is an upper guardrail because shipped caches
  are hard-capped well below it. Image warming memory is modelled as `width * height * 4`;
  it is not browser, GPU or decoded-image memory. Whole-page heap readings in the live harness
  include the game/browser and GC timing.
- **Timing noise.** JSDOM and Node timings vary between runs and machines. Only medians of
  repeated runs should be compared, and small differences should not be treated as
  significant.
- **Heap numbers are rough.** Without `--expose-gc` they are not reported. With it, JSDOM
  and Node internal allocations are included and vary between runs.
- **Archive limit.** The BCO archive is bounded (`BCO_LIMITS.CHAT_ARCHIVE_ENTRIES = 300`), so
  lookups for messages older than the archive intentionally return `null`; the benchmark
  uses `N-80`, which stays inside the archive for the tested sizes.
- **Heap column.** `benchmarks/results.md` reports heap delta only when Node runs with
  `--expose-gc`; without it the column is `n/a`. Treat the heap delta as a Node/JSDOM
  simulation metric, not as live-game memory usage.
