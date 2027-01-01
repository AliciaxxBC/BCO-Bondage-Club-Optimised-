# BCO — Bondage Club Optimised

BCO is a standalone Violentmonkey userscript for **Bondage Club**. It makes the game do less unnecessary work without changing gameplay, visuals, animations, chat behaviour, message order, autoscroll, replies, menus or normal network behaviour. It starts automatically, has no settings interface and has no runtime dependencies.

- **Current version:** 1.8.0 (clean rebuild of the proven 7-module architecture)
- **Game target:** Bondage Club R135 (uses the game's official Mod SDK v1.2.0)
- **Production userscript:** https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main/dist/bco.user.js

## Installation

1. Install Violentmonkey in your browser.
2. Open the production userscript URL above (or use the Violentmonkey dashboard's install-from-URL option). Confirm the install.
3. Open Bondage Club R135. BCO starts automatically at page load. When active, the browser console shows one line:

   ```text
   [BCO] v1.8.0 active: 7/7 modules.
   ```

Violentmonkey checks the userscript update URL on its normal update schedule.

## What BCO v1.8.0 changes

### Clean rebuild

The v1.8.0 rebuild starts from the two supplied fast references — **v1.0.0** (`11d6b64`) and **v1.3.0** (`d3ad7eb`) — and the current v1.7.1 working tree. Every useful behaviour from those references was already present in a safer form in v1.7.1, so the rebuild removes the dead weight and trims hot paths instead of adding new moving parts:

- **Dead preview-warm-up experiment deleted.** v1.5.1 stopped importing it because R135 `ImageCache` marks characters wearing newly loaded assets `MustDraw = true`, which adds redraw work. v1.8.0 deletes the warm-up/image modules, idle scheduler, their unit tests, stale v1.4/v1.5 benchmark generators, the `DialogInventoryBuild` policy entry, image/warm-up limits and the `images`/`warmup` cache categories.
- **Cache budgets rebalanced.** The 300 MiB total remains soft headroom only: menu 120 MiB, appearance 120 MiB, text 60 MiB. Shipped caches stay far below it.
- **Hot-path trims without behaviour changes:** single-lookup diagnostics counters/notes; inline compatibility clock read; precomputed echo eviction text and skipped unchanged pending-count notes; echo tracker called only for `ChatRoomChat` sends; frozen internal empty effect arrays on helper misses; text-cache accounting only when size/bytes change; cached lexical send-queue read in the runtime hook.
- **Production shape stays 7 modules / 18 SDK hooks / 8 gated skip fast paths.** Tests now cover 38 test files. Chat input remains vanilla and synchronous; `CharacterRefresh` and `DialogInventoryBuild` remain unhooked.

### What was kept (recovered from fast references and v1.7.1)

- **Chat retention after the base append in batches of 25.** The active log keeps 50–74 unprotected messages (exactly 50 at batch boundaries), a bounded 300-record ring archive, collapsed-section protection, uncollapse grace, lightweight archive/reply lookup, indicator-scoped reply click capture, and `BCO.searchChat`. Pure-log and leading-separator fast paths skip full DOM scans when their cached shape matches. `ChatRoomLastMessage` is game-owned and never trimmed.
- **Chat input runs vanilla.** BCO does not hook `ChatRoomChatInputChangeHandler`; R135 runs its synchronous handler for every input event, so visible input is immediate (old v1.0/v1.3's rAF coalescing added about one frame).
- **Menus and helper cache.** Bounded 16-entry `AssetGetAllAppearanceForCharacter` cache returning fresh Maps/arrays; reused `Intl.Collator` sort; narrow gated `InventoryReplaceAppearance` snapshot for the shared `InventoryAllow` helper; gated helper-only `CharacterLoadEffect`/`PoseRefresh` derived-state cache with full input validation, fresh outputs, error invalidation and R135 legacy `BodyHands` delete replay; cached Asset membership Set on slow path.
- **Text rendering caches.** Bounded 2,048-entry `fragmentText` and `GetWrapTextSize` caches with fresh line arrays and correct font restoration, gated by addon compatibility.
- **Runtime and networking protection (observation only).** Empty send-queue pump skip when the queue is readable and empty (lexical game queue preferred over window shadows); send/connection counters; bounded 32-entry echo tracker with lazy 30 s TTL that expires queued entries without `MsgId` only when a readable queue no longer holds them; reentrant `ServerDisconnect` guard with bounded reason/close notes; warnings for rate-limit backpressure. No retries, resends, reordering, extra traffic or rate-limit bypass.
- **Memory.** Room-leave cleanup of R135 pure memo caches and room-scoped BCO caches; normal leaves keep `Online-*` character reuse up to 128 and call base cleanup above the limit; hard exits use base cleanup.
- **Idle menu text prefetch.** `menu-preload` fetches 11 verified Character/asset CSV files one per genuine idle callback through the game's own prefetch helpers; yields permanently on timeout-only idle or dispose.
- **Addon compatibility.** One SDK registration (`BCO`), `api.hookFunction` only, one owner per target, light production hooks with self-isolated BCO errors, and a lazy read-only `getPatchingInfo()` gate (2 s refresh, conservative delegation) on every fast path that can skip `next(args)`.

### Evidence and limits

- Benchmark reports for the rebuild: [`benchmarks/v1.8-live-results.md`](benchmarks/v1.8-live-results.md) and [`benchmarks/v1.8-regression-results.md`](benchmarks/v1.8-regression-results.md), comparing plain R135, v1.0.0, v1.3.0, v1.7.1 and v1.8.0 in headless Chrome on the live R135 page with a synthetic player and synthetic online target, **not logged in**. Exact numbers, hashes and test results live in [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md).
- **NOT TESTED:** live logged-in gameplay, real CRABS/BCX/BCTweaks installs, real desktop interaction feel, Violentmonkey automatic install/update, real network/server latency and disconnect causes, GPU timing and the real `DialogStruggleStop` minigame. Scripted struggle/apply is an approximation.

## Diagnostics

Open the browser console and run:

```js
BCO.getDiagnostics()
```

It returns version, live status, module stats, hook metadata, `caches` (budget, estimated bytes by category/cache, hits/misses/evictions, optional read-only browser memory) and `compat` (`available`, `checkedAt`, `externalTargets`), plus bounded counters/state and a small event list. `BCO.searchChat('text')` searches retained chat history. `BCO.dispose()` unloads BCO's Mod SDK mod and clears its hooks/state.

The three configured cache categories are `menu`, `appearance` and `text`. Only `appearance` and `text` currently have providers.

## Known limitations

- **Live verification limits:** automated tests use JSDOM and a source-faithful simulator; live R135 numbers use headless Chrome on the real page, **not logged in**, with a seeded synthetic player. Live logged-in gameplay, real addon installs, real desktop interaction feel and automatic Violentmonkey installation are **NOT TESTED**. The addon-mode harness installs simulated external Mod SDK hooks; it is not a real addon install.
- **Addon compatibility:** unknown addons that hook a fast-path target make BCO delegate, losing that fast-path gain while the addon is active. A hook added by another mod is detected on the next lazy metadata refresh (up to 2 s later). CRABS/BCX source was inspected in earlier cycles; BCTweaks was not.
- **No preview warm-up.** Background preview loads through R135 `ImageCache` can mark characters `MustDraw = true` and add redraws. Do not expect BCO to prefetch appearance images.
- **300 MiB is headroom, not usage:** cache bytes are rough estimates, not measured heap/GPU memory.
- **Queue and chat are observation/retention only:** BCO does not resend, retry or change protocol behaviour; random voids/disconnects and server/network latency are not fixed by BCO. Browser Ctrl+F only searches active DOM; use `BCO.searchChat` for the retained archive (50–74 active + 300 archived records). Archived messages are lightweight plain records; restored reply targets are temporary plain text.
- **Item application:** BCO does not cache or skip `CharacterRefresh` or `CharacterLoadCanvas`. `CharacterLoadEffect` and `PoseRefresh` base work is cached only for the shared `InventoryAllow` helper after full snapshot validation; all other characters and changed/invalid inputs call the base.
- Exact current version, commit, artifact hash, test counts and benchmark summary: [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md).

## Verification snapshot

- Run `npm run check` (build + full Vitest suite + distribution verification) and `node scripts/check-ai-infra.js` (AI knowledge-base validator). Current test counts, artifact size/hash and check results are in [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md) and [`PROGRESS.md`](PROGRESS.md).
- v1.8.0 evidence: focused helper/menu harness `scripts/benchmark-live-v17.mjs` and chat/action harness `scripts/benchmark-live-v161.mjs`, three runs each with plain, v1.0.0 (`11d6b64`), v1.3.0 (`d3ad7eb`), v1.7.1 and v1.8.0 variants; raw JSON in `benchmarks/v1.8-*`; reports [`benchmarks/v1.8-live-results.md`](benchmarks/v1.8-live-results.md) and [`benchmarks/v1.8-regression-results.md`](benchmarks/v1.8-regression-results.md).
- Historical evidence: [`benchmarks/v1.7.1-live-results.md`](benchmarks/v1.7.1-live-results.md), [`benchmarks/v1.7.1-regression-results.md`](benchmarks/v1.7.1-regression-results.md), [`benchmarks/v1.7-live-results.md`](benchmarks/v1.7-live-results.md), [`benchmarks/v1.7-regression-results.md`](benchmarks/v1.7-regression-results.md), [`benchmarks/v1.6.1-live-results.md`](benchmarks/v1.6.1-live-results.md), [`benchmarks/v1.5.1-live-results.md`](benchmarks/v1.5.1-live-results.md), [`benchmarks/v1.6-live-results.md`](benchmarks/v1.6-live-results.md), [`benchmarks/browser-results.md`](benchmarks/browser-results.md), [`benchmarks/results.md`](benchmarks/results.md).

## Development

- [`AGENTS.md`](AGENTS.md) — central maintainer instructions, ownership, rules, commands.
- [`AI/CURRENT-STATE.md`](AI/CURRENT-STATE.md) — verified live snapshot.
- [`AI/ARCHITECTURE.md`](AI/ARCHITECTURE.md) — architecture, module/hook ownership, helper cache.
- [`AI/OPTIMISATION-MAP.md`](AI/OPTIMISATION-MAP.md) — per-module optimisations, invalidation and tests.
- [`AI/HOOK-COMPATIBILITY.md`](AI/HOOK-COMPATIBILITY.md) — compatibility matrix and SDK facts.
- [`AI/PERFORMANCE-RULES.md`](AI/PERFORMANCE-RULES.md), [`AI/KNOWN-PITFALLS.md`](AI/KNOWN-PITFALLS.md), [`AI/DECISIONS/README.md`](AI/DECISIONS/README.md), [`AI/TASK-HANDOFF.md`](AI/TASK-HANDOFF.md).
- [`QUICKSTART.md`](QUICKSTART.md), [`ARCHITECTURE-MAP.md`](ARCHITECTURE-MAP.md), [`docs/INTEGRATION-CONTRACT.md`](docs/INTEGRATION-CONTRACT.md), [`docs/V18-CONTRACT.md`](docs/V18-CONTRACT.md) (current design record; earlier contracts are historical), [`PROGRESS.md`](PROGRESS.md) (release history).

```bash
npm install
npm run check                 # build + Vitest suite + distribution checks
node scripts/check-ai-infra.js
npm run benchmark:browser
node --expose-gc scripts/benchmark.mjs
# headless live R135 harnesses (not logged in); see benchmarks/methodology.md for variants/options:
BCO_V17_VARIANTS='plain=none;v1.0=git:11d6b64;v1.3=git:d3ad7eb;v1.7.1=file:<path>;v1.8.0=file:dist/bco.user.js' BCO_V17_SAMPLES=12 BCO_V17_FRAMES=120 BCO_V17_EXTRA=1 BCO_V17_OUT=benchmarks/v1.8-v17-raw-1.json node scripts/benchmark-live-v17.mjs
BCO_V161_VARIANTS='plain=none;v1.0=git:11d6b64;v1.3=git:d3ad7eb;v1.7.1=file:<path>;v1.8.0=file:dist/bco.user.js' BCO_V161_CHAT_SAMPLES=24 BCO_V161_WRAP_ROUNDS=8 BCO_V161_ACTION_SAMPLES=12 BCO_V161_GAP_MS=250 BCO_V161_OUT=benchmarks/v1.8-v161-raw-1.json node scripts/benchmark-live-v161.mjs
```

## Version history

- **1.8.0** — clean rebuild: deleted the unused warm-up/image modules, idle scheduler, their tests, stale v1.4/v1.5 benchmark generators, the `DialogInventoryBuild` policy entry, image/warm-up limits and `images`/`warmup` cache categories; rebalanced soft budgets to menu 120 / appearance 120 / text 60 MiB; trimmed diagnostics, compat-clock, echo/send monitor, helper-miss, text-cache accounting and runtime queue-read overhead. Production remains 7 modules / 18 hooks / 8 gated skip paths; helper cache, BodyHands replay, lexical queue preference, disconnect guard, bounded `Online-*` retention, reply/chat features and addon gate unchanged. 38 test files; five-variant three-run benchmarks against v1.0.0, v1.3.0 and v1.7.1.
- **1.7.1** — fixed the helper `PoseRefresh` BodyHands dead cache path by replaying the legacy delete on hits, trimmed helper miss work and validated pose inputs before catalog scans, cached Asset table membership Sets for `InventoryReplaceAppearance`, preferred the lexical send queue over window shadows, guarded reentrant disconnect diagnostics with bounded reason notes, bounded `Online-*` character retention at 128 on normal leaves, and expired stale queued echoes only after a readable queue drops them; version/docs/tests/benchmarks updated.
- **1.7.0** — added a gated helper derived-state cache for the shared `InventoryAllow` helper: cached `CharacterLoadEffect` and `PoseRefresh` results with full input validation, fresh outputs, error invalidation and a session-scoped `menu-cache.helperDerived` provider; 7 modules / 18 hooks and 8 gated skip fast paths.
- **1.6.1** — removed the chat input rAF coalescer and `rendering` input module (R135 `ChatRoomChatInputChangeHandler` now runs vanilla/synchronously; 7 modules / 16 hooks); added the production light hook adapter with self-isolating callbacks; trimmed ordinary chat append, monitor/runtime/diagnostics and menu fast-path work; confirmed one required base `CharacterRefresh` per action and added the v1.6.1 end-to-end live harness with simulated-addon mode.
- **1.6.0** — chat retention moved after the base append and batched (25-message prunes, active window 50–74); reply listener moved off unrelated document clicks; `menu-preload` stops on timeout-only idle; faster `InventoryReplaceAppearance` helper snapshot; lower monitor overhead; new chat/action harness and reports.
- **1.5.1** — removed predictive preview warm-up from production (no `warmup` module, no `DialogInventoryBuild` hook; 8 modules / 17 hooks); appearance-map cache compares stored inputs directly and invalidates on asset-table length changes; echo monitor skips reads when no echoes are pending.
- **1.5.0** — equip-path recovery: request-only warm-up hook, bounded interaction-aware idle scheduler, incremental selection, event-driven image completion, stale-work cancellation; addon compatibility gate for all fast paths; single-pass helper validation; permanent AI engineering system (AGENTS.md, AI/, workflows, skills, validator); synthetic + live R135 comparison reports.
- **1.4.0** — central 300 MiB soft cache-budget manager, larger bounded caches (text 2,048 entries each, appearance maps 16 entries) with estimated-byte accounting, idle preview image warming through the game's own loader with observational `DialogInventoryBuild` hook, room-leave cache cleanup, 9 modules / 18 hooks.
- **1.3.0** — faster menus: bounded `AssetGetAllAppearanceForCharacter` cache, reused `Intl.Collator` for `DialogInventorySort`, narrow `InventoryAllow` helper fast path for `InventoryReplaceAppearance`, idle prefetch of 11 verified menu/asset text CSVs after startup, 8 modules / 17 hooks.
- **1.2.0** — fixed sent-history regression (BCO no longer trims `ChatRoomLastMessage`; removed `ChatRoomSendChat` hook), chat pure-log and separator fast paths, ring archive, cheaper record extraction, nested-Map `fragmentText` cache, new `GetWrapTextSize` cache, idle-pump overhead reduction, lazy TTL for emitted echo entries, lower send-monitor overhead.
- **1.1.0** — lightweight chat history records and collapsed-separator protection, archived reply navigation, `BCO.searchChat`, `fragmentText` wrap cache, idle send-queue skip, R135 memo-cache cleanup after room leave, echo-confirmation diagnostics, module public API registry, six modules.
- **1.0.0** — initial release: 50-message active chat window, 300 detached-element archive, archive-aware reply lookup, 200-entry history cap, chat input resize coalescing, room-leave character/memory cleanup, read-only networking diagnostics.
