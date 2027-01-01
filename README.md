# BCO — Bondage Club Optimised

BCO is a standalone Violentmonkey userscript for **Bondage Club**. It makes the game do less unnecessary work without changing gameplay, visuals, animations, chat behaviour, message order, autoscroll, replies, menus or normal network behaviour. It starts automatically, has no settings interface and has no runtime dependencies.

- **Current version:** 1.7.0
- **Game target:** Bondage Club R135 (uses the game's official Mod SDK v1.2.0)
- **Production userscript:** https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main/dist/bco.user.js

## Installation

1. Install Violentmonkey in your browser.
2. Open the production userscript URL above (or use the Violentmonkey dashboard's install-from-URL option). Confirm the install.
3. Open Bondage Club R135. BCO starts automatically at page load. When active, the browser console shows one line:

   ```text
   [BCO] v1.7.0 active: 7/7 modules.
   ```

Violentmonkey checks the userscript update URL on its normal update schedule.

## What BCO v1.7.0 optimises

### Helper derived-state cache (v1.7.0)

- **Faster repeated `InventoryAllow` validation.** R135 rebuilds the same shared `InventoryAllow` helper's `CharacterLoadEffect` and `PoseRefresh` results for every prerequisite asset in a group and across repeated restraint checks. BCO now caches those two helper results in a session snapshot and skips the identical base rebuild only when every input still matches. Non-helper calls delegate untouched. Production is **7 modules / 18 SDK hooks**, with **8 gated skip fast paths**.
- **Validation stays exact.** Snapshots check helper appearance items/assets, effective effect/attribute arrays, `AllowActivePose`/`SetPose`, `ActivePose`, pose validity, `PoseRecord` definitions, the full `PoseFemale3DCG` category sequence and previous `PoseMapping` fallback values. Invalid pose input is never cached, base logging and errors are preserved, hits return fresh arrays/objects, and truthy current `BodyHands` delegates so the base legacy-key side effect stays.
- **Compatibility and cache accounting.** Both new hooks check the addon gate per target, use the light production hook adapter, and register provider `menu-cache.helperDerived` (`appearance`, HOT/3, session scope). These stats appear under the `menu-cache` module's `helperDerived` diagnostics. `CharacterRefresh`, validation, prerequisites, appearance updates, struggle flow, protocol/order/rate limits and addon hooks stay unchanged; chat input stays vanilla.
- **Evidence:** focused other-player/helper benchmark [`benchmarks/v1.7-live-results.md`](benchmarks/v1.7-live-results.md) compares plain R135, v1.6.1 (`f75b40f`) and candidate in 3 headless Chrome runs on the live R135 page with synthetic player and synthetic online target, not logged in (raw runs `benchmarks/v1.7-live-raw.json` through `-3`). Base helper `CharacterLoadEffect`/`PoseRefresh` calls drop to 0 on repeated unchanged checks and synthetic struggle frames; the scripted apply path keeps only the target `CharacterRefresh` calls. A separate 5-run chat/action regression check against v1.6.1 is in [`benchmarks/v1.7-regression-results.md`](benchmarks/v1.7-regression-results.md) (raw `benchmarks/v1.7-regression-raw.json` through `-5`): repeated helper-dependent dialog/restraint sub-steps are faster in every run, aggregate totals are lower in the 5-run mean with overlapping ranges and mixed per-run direction, and existing chat paths match within run-to-run variance (code unchanged). Live logged-in gameplay, real desktop feel, real addon installs and Violentmonkey installation are **NOT TESTED**.

### Chat input and interaction correction (v1.6.1)

- **Chat input is as immediate as vanilla.** BCO no longer hooks `ChatRoomChatInputChangeHandler`. R135's synchronous handler runs for every input event, with no animation-frame deferral. v1.6.0's coalescer reduced handler calls but delayed visible input to the next frame; the `rendering` input module and its hook were removed (7 modules / 16 hooks in v1.6.1; 18 hooks since v1.7.0).
- **Lighter production hooks.** Production uses the light hook adapter: audited callbacks isolate their own BCO work errors and delegate once or take a guarded fast path, while base and external addon errors propagate unchanged. The default defensive wrapper stays for generic hooks and tests. This removes per-call defensive bookkeeping on hot chat and menu paths.
- **Less work on ordinary messages and actions.** Chat retention reads the active separator once and skips the collapse check only when the cached leading separator is proven expanded and active; monitors/runtime/diagnostics use bound callbacks and fewer lookups; the appearance-map cache validates/comparisons stored inputs in one pass with an in-place LRU move; `DialogInventorySort` creates one bound comparator; helper normalization checks are inlined.
- **Actions stay with the base game.** The headless probe records one base `CharacterRefresh` per ordinary action and BCO adds none. It dominates equip time and cannot be skipped safely. Simulated external Mod SDK hooks on fast-path targets verify delegation; real addon installs are still **NOT TESTED**.
- **Comparison evidence:** see [`benchmarks/v1.6.1-live-results.md`](benchmarks/v1.6.1-live-results.md), the 5 main runs `benchmarks/v1.6.1-live-raw.json` through `-5`, the 4 simulated-addon runs `benchmarks/v1.6.1-addon-raw.json` through `-4` and [`benchmarks/v1.6.1-aggregate.json`](benchmarks/v1.6.1-aggregate.json). Measurements use headless Chrome on the live R135 page with a synthetic player, not logged-in gameplay.

### Chat, action and interaction responsiveness (v1.6.0)

- **Chat retention now runs after the base append and prunes in batches.** v1.5.1 removed messages before R135 `ChatRoomAppendChat`, so the base append still forced a second browser layout. BCO now calls the base append first and retires one batch of 25 messages only when unprotected excess reaches 25. The active log holds 50–74 messages and is exactly 50 at batch boundaries. Collapsed sections stay protected, uncollapse keeps that append's transient excess, and archive/reply/search behaviour is unchanged.
- **Reply-indicator listener is attached to the indicator, not every document click.** After the chat UI exists BCO stops observing unrelated document clicks (menus, inventory, action items, canvas clicks). Capture order before the game's reply button handler is preserved.
- **Menu preloading yields to busy gameplay.** `menu-preload` runs one file per genuine idle callback and stops (without retry) when the browser offers only timeout callbacks, so it cannot compete with active interactions.
- **Leaner helpers and monitors:** `InventoryReplaceAppearance` helper snapshots validate shared input/output items in one pass; echo/send monitors avoid repeated lookups and scans; `ServerSendQueueProcess` checks the compatibility gate only when an empty queue could actually be skipped. (v1.6.1 removed the v1.6.0 input coalescer entirely.)
- **Full comparison evidence:** see [`benchmarks/v1.6.1-live-results.md`](benchmarks/v1.6.1-live-results.md), historical [`benchmarks/v1.6-live-results.md`](benchmarks/v1.6-live-results.md) and [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md). Measurements use headless Chrome on the live R135 page with a synthetic player, not logged-in gameplay.

### Item equipping and tying responsiveness (v1.5.1 fix)

- **Preview warm-up is removed from production.** v1.4's `DialogInventoryBuild` hook selected up to 27 preview URLs synchronously on every equip/dialog reload. v1.5.0 moved that into a request-only hook and idle scheduler, but R135 `ImageCache` marks characters wearing a newly loaded asset `MustDraw = true` when a background preview finishes loading (`ImageCache._refreshCharactersForImage`), causing extra redraw work during play. An earlier headless instrumentation probe of v1.5.0 (2,279-byte prefix with a stubbed 8 ms genuine-idle callback and a `_refreshCharactersForImage` wrapper) observed 53 task slices at the warm-wait checkpoint (81 by run end), 18 previews loaded, 63 character-refresh calls (41 for previews) and 18 `MustDraw` flags. v1.5.1 does not import or register the `warmup` module: it had 8 modules / 17 hooks at the time (v1.6.1 had 7 modules / 16 hooks; v1.7.0 has 7 / 18), no `DialogInventoryBuild` hook, no scheduler/listeners, no idle callbacks and no `image-warm.images` provider. The warm-up source and unit tests stay in the repository as an optional disabled experiment.
- **What BCO still does on the equip path:** the narrow `InventoryAllow` helper snapshot, the v1.7.0 helper derived-state cache (`CharacterLoadEffect`/`PoseRefresh` for that helper only) and the gated `DialogInventorySort` fast path. It never hooks or skips `CharacterRefresh`; all validation, prerequisites, appearance updates and struggle work remain.
- **Addon compatibility gate:** all eight hooks that can skip `next(args)` (`fragmentText`, `GetWrapTextSize`, `ServerSendQueueProcess`, `AssetGetAllAppearanceForCharacter`, `DialogInventorySort`, `InventoryReplaceAppearance`, `CharacterLoadEffect`, `PoseRefresh`) first check the official SDK metadata. If another mod hooks or patches the target, BCO delegates to the normal hook chain. Metadata is cached lazily (at most once per 2 s), never scanned per interaction. Missing/unreadable metadata means delegate. `ChatRoomChatInputChangeHandler` has no BCO hook since v1.6.1.
- **Cheaper menu fast paths:** `InventoryReplaceAppearance` validation is one pass per side with the same reference/order/asset/normalization checks; `DialogInventorySort` creates one bound collator comparator per call; appearance-map cache hits validate stored inputs in one pass including `Asset` table length and move the entry in place with no temporary arrays.
- **Smaller monitor overhead:** `send-monitor` returns before re-reading rate-limit values during sustained backpressure; `echo-monitor` skips sender/`Player`/`Dictionary` reads when the pending list is empty (v1.5.1) and otherwise checks numeric sender type before reading `Player`.
- **Runtime queue skip is gated too.** Queue ordering, rate limits and message delivery are unchanged; no wake-up timer, retry, resend or protocol change was added.

### Chat

- Keeps the active chat log between **50 and 74 unprotected messages**, pruning a batch of 25 when excess reaches 25 (exactly 50 at batch boundaries; limits `CHAT_ACTIVE_MESSAGES`, `CHAT_PRUNE_BATCH_MESSAGES`). Messages inside collapsed room sections are protected and do not consume this window. Pruning runs after the base append, so the game only performs one browser layout instead of two.
- Retired messages become lightweight plain records in a bounded **300-entry ring archive** (O(1) append/eviction) instead of detached DOM elements.
- Pure-log and collapsed-section fast paths skip full child scans when their cached shape still matches; any separator, wrapper, restored node, count/anchor change, clear or owner change falls back to the full scan. Known residual risk: replacing a middle child while keeping count and first/last anchors is not detected until the next shape change.
- Archived messages still resolve through `ChatRoomMessageGetById` as lightweight elements; reply navigation restores one temporary plain-text node (up to 6 s, or until the next append/clear).
- `BCO.searchChat(query, { limit })` searches active and archived records newest-first (up to 50 results).
- `ChatRoomLastMessage` is game-owned and is never trimmed, clamped or reordered (v1.2 fix: v1.1's 200-entry trim broke R135 auto-punish items).

### Rendering

- `fragmentText` line arrays are cached in a bounded 2,048-entry nested-Map cache keyed by current font, text and width; hits return fresh array copies, and output/errors match the base function.
- `GetWrapTextSize` final font strings are cached in a bounded 2,048-entry cache keyed by starting font, text, width and maxLine. A hit sets the same final font and returns without canvas measuring; only `MaxLine` call sites use it.
- Chat input runs vanilla: BCO does not hook `ChatRoomChatInputChangeHandler` and adds no animation-frame deferral or input listener. R135 runs its synchronous handler for every input event. Existing R135 `DrawTextFit`/`DrawingGetTextSize` memoisation is reused.

### Runtime and networking

- `ServerSendQueueProcess` skips the base queue-pump work only when the outbound queue is readable and empty (and no external mod hooks the target). Non-empty/unreadable/error paths call the base unchanged. No timers, polling or animation loops are added.
- Echo-confirmation diagnostics remember a bounded 32-entry list of outgoing chat/emote/self-whisper payloads and match the game's own echoed `MsgId`; emitted entries expire lazily after 30 s on the next observation. No resend, retry, duplicate, reorder or extra traffic. Whispers to other members are not echo-tracked (R135 displays them locally).
- **Queue investigation (v1.5):** R135 pumps the queue every frame and after every `ServerSend`. A queued message waits only for the 14-message/1200 ms rate window or the next pump. No earlier safe wake-up exists without changing timing itself, so none was added.

### Memory and caches

- Memo-cache cleanup after a real room leave (`ChatRoomData == null`): clears R135 pure computation caches (`DrawingGetTextSize`, `RectFitIntoRect`, `ExtendedItemRequirementCheckMessageMemo`) when safe, plus BCO room-scoped caches. Game image/audio/character caches are never touched.
- **Central cache-budget manager (`src/shared/cache-manager.js`):** approximate byte accounting and optional read-only browser memory snapshot exposed at `BCO.getDiagnostics().caches`. Soft headroom is 300 MiB total (menu 60 / appearance 60 / text 35 / images 110 / warmup 35 MiB). It is an upper guardrail and headroom, never dummy allocation; shipped production providers are the text caches and appearance/helper caches, far below the limits. Estimates are not measured browser RAM or GPU memory.

### Menus and preload

- `menu-preload` prefetches 11 verified menu/asset text CSVs after game startup, one per idle callback, through the game's own `TextPrefetch`/`TextPrefetchFile` helpers; pauses while a screen loads, stops permanently when the browser gives no genuine idle (`didTimeout`) or if a function is missing, and is cancelled on dispose.
- `AssetGetAllAppearanceForCharacter` results cached in a bounded 16-entry LRU keyed by family, inventory contents, module/screen, chat space, in-chat-room flag and asset table reference/length; hits validate stored inputs in one pass without building a signature string or temporary arrays, move the entry in place, and return a fresh Map of fresh arrays.
- `DialogInventorySort` sorts in place with one reused `Intl.Collator` when all `SortOrder` values are strings; order equals the base function.
- `InventoryReplaceAppearance` fast path skips identical `InventoryAllow` helper rebuilds only when input/output references and base-normalized fields match the last successful base result. Other characters, changed inputs or any error path call the base function.

## Diagnostics

Open the browser console and run:

```js
BCO.getDiagnostics()
```

It returns version, live status, module stats, hook metadata, `caches` (budget, estimated bytes by category/cache, hits/misses/evictions, optional read-only browser memory) and `compat` (`available`, `checkedAt`, `externalTargets`), plus bounded counters/state and a small event list. `BCO.searchChat('text')` searches retained chat history. `BCO.dispose()` unloads BCO's Mod SDK mod and clears its hooks/state.

The shipped build has no `warmup` module, so `caches.categories` keeps the five configured category budgets but the `images` and `warmup` categories have no providers. Warm-up stats only exist if the optional disabled `warmup` module is explicitly imported.

## Known limitations

- **Live verification limits:** automated tests use JSDOM and a source-faithful simulator; live R135 numbers use headless Chrome on the real page, **not logged in**, with a seeded synthetic player (and, for v1.7, a synthetic online target). Live logged-in gameplay, real CRABS/BCX/BCTweaks installs, real desktop interaction feel and automatic Violentmonkey installation are **NOT TESTED**. The v1.6.1 addon-mode harness installs simulated external Mod SDK hooks on fast-path targets; it is a simulation, not a real addon install.
- **Addon compatibility:** unknown addons that hook a fast-path target cause BCO to delegate, losing that fast-path gain while the addon is active. A hook added by another mod is detected on the next lazy metadata refresh (up to 2 s later). CRABS/BCX source was inspected in earlier cycles, BCTweaks was not; see [`AI/HOOK-COMPATIBILITY.md`](AI/HOOK-COMPATIBILITY.md).
- **No preview warm-up in production:** v1.5.1 removes the `warmup` module from the shipped build because background preview loads through the game's `ImageCache` can mark characters `MustDraw = true` and cause extra redraws. The warm-up sources and unit tests remain optional and disabled. No real desktop interaction or logged-in gameplay test was run; headless R135 measurements use a synthetic player, not logged in.
- **300 MiB is headroom, not usage:** cache bytes are rough estimates, not measured heap/GPU memory. The v1.2.0-vs-v1.5.1 live results and cache totals are in [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md) and [`benchmarks/v1.5.1-live-results.md`](benchmarks/v1.5.1-live-results.md).
- **Queue and chat are observation/retention only:** random voids are not fixed; BCO does not resend, retry or change protocol behaviour. `ChatRoomLastMessage` stays unbounded for the session because the game relies on its growing length. Browser Ctrl+F only searches active DOM; use `BCO.searchChat` for the retained archive (bounded active window 50–74 + 300 archived records).
- **Archived messages are lightweight:** no original buttons/listeners/nested markup; restored reply targets are temporary plain text.
- **Item application:** BCO does not cache or skip `CharacterRefresh` or `CharacterLoadCanvas`. Since v1.7.0 `CharacterLoadEffect` and `PoseRefresh` base work is cached only for the shared `InventoryAllow` helper after full snapshot validation; all other characters and changed/invalid inputs call the base. The `InventoryReplaceAppearance` fast path is likewise narrow (helper only, unchanged input/output) and gated by addon compatibility.
- **Benchmarks are proxies/limited samples:** see [`benchmarks/methodology.md`](benchmarks/methodology.md) and the v1.5.1 results for exact scope, sample counts and environment. JSDOM append script time remains above unbounded append at small/medium message counts; long-session evidence is accelerated simulation, not a real-time multi-hour session.
- Exact current version, commit, artifact hash, test counts and benchmark summary: [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md).

## Verification snapshot

- Run `npm run check` (build + full Vitest suite + distribution verification) and `node scripts/check-ai-infra.js` (AI knowledge-base validator). Current test counts, artifact size/hash and check results are recorded in [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md) and [`PROGRESS.md`](PROGRESS.md).
- v1.7.0 evidence: focused helper benchmark `scripts/benchmark-live-v17.mjs` with plain R135, v1.6.1 (`f75b40f`) and candidate variants (headless Chrome on live R135, synthetic player and online target, not logged in); final 3-run report is [`benchmarks/v1.7-live-results.md`](benchmarks/v1.7-live-results.md). A 5-run chat/action regression check against v1.6.1 is in [`benchmarks/v1.7-regression-results.md`](benchmarks/v1.7-regression-results.md) (raw `benchmarks/v1.7-regression-raw.json` through `-5`). Current tests: 43 test files including 65 focused helper-cache tests and built-userscript v1.7 integration tests.
- v1.6.1 evidence: [`benchmarks/v1.6.1-live-results.md`](benchmarks/v1.6.1-live-results.md) with 5 main raw runs `benchmarks/v1.6.1-live-raw.json` through `-5`, 4 simulated-addon runs `benchmarks/v1.6.1-addon-raw.json` through `-4` and `benchmarks/v1.6.1-aggregate.json` (plain vs v1.6.0 vs candidate, headless R135, not logged in, synthetic player), plus the historical [`benchmarks/v1.6-live-results.md`](benchmarks/v1.6-live-results.md), [`benchmarks/v1.5.1-live-results.md`](benchmarks/v1.5.1-live-results.md), [`benchmarks/v1.5-synthetic-results.md`](benchmarks/v1.5-synthetic-results.md), [`benchmarks/browser-results.md`](benchmarks/browser-results.md) and [`benchmarks/results.md`](benchmarks/results.md).

## Development

- [`AGENTS.md`](AGENTS.md) — central agent/maintainer instructions, ownership, rules, commands.
- [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md) — verified live snapshot.
- [`AI/ARCHITECTURE.md`](AI/ARCHITECTURE.md) — architecture, module/hook ownership, warm-up flow.
- [`AI/OPTIMISATION-MAP.md`](AI/OPTIMISATION-MAP.md) — per-module optimisations, invalidation and tests.
- [`AI/HOOK-COMPATIBILITY.md`](AI/HOOK-COMPATIBILITY.md) — compatibility matrix and SDK facts.
- [`AI/PERFORMANCE-RULES.md`](AI/PERFORMANCE-RULES.md), [`AI/KNOWN-PITFALLS.md`](AI/KNOWN-PITFALLS.md), [`AI/DECISIONS/README.md`](AI/DECISIONS/README.md), [`AI/TASK-HANDOFF.md`](AI/TASK-HANDOFF.md).
- [`QUICKSTART.md`](QUICKSTART.md), [`ARCHITECTURE-MAP.md`](ARCHITECTURE-MAP.md), [`docs/INTEGRATION-CONTRACT.md`](docs/INTEGRATION-CONTRACT.md), [`docs/V17-CONTRACT.md`](docs/V17-CONTRACT.md) (current design record; [`docs/V16-CONTRACT.md`](docs/V16-CONTRACT.md) is historical), [`PROGRESS.md`](PROGRESS.md) (release history).

```bash
npm install
npm run check                 # build + Vitest suite + distribution checks
node scripts/check-ai-infra.js
npm run benchmark:browser
node --expose-gc scripts/benchmark.mjs
node scripts/benchmark-v15.mjs               # synthetic v1.5 microbenchmarks (historical helper surface)
BCO_V17_VARIANTS='plain=none;v1.6.1=git:f75b40f;candidate=file:dist/bco.user.js' BCO_V17_SAMPLES=12 BCO_V17_FRAMES=120 BCO_V17_OUT=benchmarks/v1.7-live-raw.json node scripts/benchmark-live-v17.mjs  # focused other-player/helper headless R135 comparison (needs network + Chrome; not logged in)
BCO_V161_VARIANTS='plain=none;v1.6.0=git:633fee1;candidate=file:dist/bco.user.js' BCO_V161_CHAT_SAMPLES=24 BCO_V161_WRAP_ROUNDS=8 BCO_V161_ACTION_SAMPLES=12 BCO_V161_GAP_MS=250 BCO_V161_OUT=benchmarks/v1.6.1-live-raw.json node scripts/benchmark-live-v161.mjs  # historical v1.6.1 chat/action harness; BCO_V161_ADDON=1 for simulated addon hooks
```

## Version history

- **1.7.0** — added a gated helper derived-state cache for the shared `InventoryAllow` helper: cached `CharacterLoadEffect` and `PoseRefresh` results with full input validation, fresh outputs, error invalidation and a session-scoped `menu-cache.helperDerived` provider; 7 modules / 18 hooks and 8 gated skip fast paths; 43 test files plus focused other-player/helper benchmark harness, a 5-run chat/action regression check against v1.6.1 and validator/docs updates.
- **1.6.1** — removed the chat input rAF coalescer and `rendering` input module (R135 `ChatRoomChatInputChangeHandler` now runs vanilla/synchronously; 7 modules / 16 hooks); added the production light hook adapter with self-isolating callbacks; trimmed ordinary chat append, monitor/runtime/diagnostics and menu fast-path work (single-pass appearance-map hits, in-place LRU, one comparator, inlined normalization); confirmed one required base `CharacterRefresh` per action and added the v1.6.1 end-to-end live harness with simulated-addon mode, reports and knowledge updates.
- **1.6.0** — chat retention moved after the base append and batched (25-message prunes, active window 50–74) to remove the double-layout penalty in R135 `ChatRoomAppendChat`/`ChatRoomMessageDisplay`/`ChatRoomMessage`; reply listener moved off unrelated document clicks; `menu-preload` stops on timeout-only idle; faster `InventoryReplaceAppearance` helper snapshot; reverse `MsgId` scan and lower monitor overhead; input coalescer compatibility gate; new chat/action live R135 harness, reports, knowledge updates and two performance skills.
- **1.5.1** — removed predictive preview warm-up from production (no `warmup` module, no `DialogInventoryBuild` hook; 8 modules / 17 hooks) because genuine-idle game image loads still triggered `MustDraw` character redraws; warm-up source/tests kept optional and disabled; appearance-map cache compares stored inputs directly and invalidates on asset-table length changes; echo monitor skips reads when no echoes are pending; scheduler timeout/no-idle tests updated; direct live R135 v1.2.0-vs-v1.5.1 comparison report.
- **1.5.0** — equip-path recovery: request-only warm-up hook, bounded interaction-aware idle scheduler, incremental selection, event-driven image completion, stale-work cancellation; addon compatibility gate for all fast paths; single-pass helper validation; monitor trims; permanent AI engineering system (AGENTS.md, AI/, workflows, skills, validator); v1.5 synthetic + live R135 comparison reports.
- **1.4.0** — central 300 MiB soft cache-budget manager, larger bounded caches (text 2,048 entries each, appearance maps 16 entries) with estimated-byte accounting, idle preview image warming through the game's own loader with observational `DialogInventoryBuild` hook, room-leave cache cleanup, 9 modules / 18 hooks.
- **1.3.0** — faster menus: bounded `AssetGetAllAppearanceForCharacter` cache, reused `Intl.Collator` for `DialogInventorySort`, narrow `InventoryAllow` helper fast path for `InventoryReplaceAppearance`, idle prefetch of 11 verified menu/asset text CSVs after startup, 8 modules / 17 hooks.
- **1.2.0** — fixed sent-history regression (BCO no longer trims `ChatRoomLastMessage`; removed `ChatRoomSendChat` hook), chat pure-log and separator fast paths, ring archive, cheaper record extraction, nested-Map `fragmentText` cache, new `GetWrapTextSize` cache, idle-pump overhead reduction, lazy TTL for emitted echo entries, lower send-monitor overhead, long-session simulation and expanded tests/docs.
- **1.1.0** — lightweight chat history records and collapsed-separator protection, archived reply navigation, `BCO.searchChat`, `fragmentText` wrap cache, idle send-queue skip, R135 memo-cache cleanup after room leave, echo-confirmation diagnostics, module public API registry, six modules.
- **1.0.0** — initial release: 50-message active chat window, 300 detached-element archive, archive-aware reply lookup, 200-entry history cap, chat input resize coalescing, room-leave character/memory cleanup, read-only networking diagnostics.
