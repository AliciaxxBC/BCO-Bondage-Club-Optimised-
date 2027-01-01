# BCO Quickstart

BCO is a standalone Violentmonkey userscript for Bondage Club R135. It reduces wasted chat DOM, canvas text measurement, idle queue-pump, memory-cache, diagnostics and menu-open work without changing gameplay. It has no settings UI, no runtime dependencies and starts automatically.

## Install

1. Install Violentmonkey in your browser.
2. Open the production userscript:

   https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main/dist/bco.user.js

3. Confirm the install in Violentmonkey.
4. Open Bondage Club R135. BCO registers itself once with the game's official Mod SDK v1.2.0 and starts all seven modules automatically. The console shows:

   ```text
   [BCO] v1.8.0 active: 7/7 modules.
   ```

Check status with `BCO.status`, `BCO.getDiagnostics()` and `BCO.searchChat('text')` in the console. `BCO.dispose()` unloads BCO.

## Requirements

- Node.js `^22.22.2 || ^24.15.0 || >=26.0.0` and npm (development only).
- Browser runtime: Violentmonkey and Bondage Club R135. No runtime packages.
- Optional for live benchmarks: local Chrome or Edge and network access to the R135 page.

## Build, test and verify

```bash
npm install
npm run build          # writes dist/bco.user.js from source
npm run test:unit      # Vitest unit + integration tests
npm run check          # build + full test suite + distribution checks
npm run verify         # local dist metadata/version/size checks only
npm run check:ai       # validate AI docs, workflows, skills, links and version facts
node scripts/verify-dist.mjs --remote   # compare local dist with GitHub raw artifact
```

Focused tests: `npx vitest run tests/menus` (or any `tests/<area>` folder). Never hand-edit `dist/bco.user.js`.

## Benchmarks

```bash
npm run benchmark:browser                    # headless Chromium layout proxy -> benchmarks/browser-results.md
node --expose-gc scripts/benchmark.mjs       # JSDOM append/lookup/heap -> benchmarks/results.md
# Headless live R135 benchmarks (not logged in); see benchmarks/methodology.md:
BCO_V17_VARIANTS='plain=none;v1.0=git:11d6b64;v1.3=git:d3ad7eb;v1.7.1=file:<path>;v1.8.0=file:dist/bco.user.js' BCO_V17_SAMPLES=12 BCO_V17_FRAMES=120 BCO_V17_GAP_MS=50 BCO_V17_EXTRA=1 BCO_V17_OUT=benchmarks/v1.8-v17-raw-1.json node scripts/benchmark-live-v17.mjs
BCO_V161_VARIANTS='plain=none;v1.0=git:11d6b64;v1.3=git:d3ad7eb;v1.7.1=file:<path>;v1.8.0=file:dist/bco.user.js' BCO_V161_CHAT_SAMPLES=24 BCO_V161_WRAP_ROUNDS=8 BCO_V161_ACTION_SAMPLES=12 BCO_V161_GAP_MS=250 BCO_V161_OUT=benchmarks/v1.8-v161-raw-1.json node scripts/benchmark-live-v161.mjs
```

`scripts/benchmark-live-v17.mjs` (`BCO_V17_VARIANTS`, `BCO_V17_SAMPLES`, `BCO_V17_FRAMES`, `BCO_V17_GAP_MS`, `BCO_V17_OUT`, `BCO_BROWSER`, `BCO_V17_EXTRA=1` for BodyHands/cold-miss, `BCO_V17_EXTRA_ONLY=1` for only those loops) measures helper/menu and restriction-apply work. `scripts/benchmark-live-v161.mjs` (`BCO_V161_VARIANTS`, `BCO_V161_CHAT_SAMPLES`, `BCO_V161_WRAP_ROUNDS`, `BCO_V161_ACTION_SAMPLES`, `BCO_V161_GAP_MS`, `BCO_V161_OUT`, `BCO_V161_ADDON`, `BCO_V161_SKIP_CHAT`, `BCO_V161_SKIP_ACTION`) measures chat/render/action work.

Final v1.8.0 results are in [`benchmarks/v1.8-live-results.md`](benchmarks/v1.8-live-results.md) and [`benchmarks/v1.8-regression-results.md`](benchmarks/v1.8-regression-results.md); historical v1.7.1, v1.7.0 and v1.6.1 reports remain alongside them. Do not overwrite historical reports with a newer build.

## Modules

Production startup order (7 modules, 18 SDK hooks):

| Module | Area | Main work |
| --- | --- | --- |
| `chat-retention` | Chat | Bounded active window (50–74 messages, batch-pruned to 50 after the base append), 300-record ring archive, pure-log and collapsed-section fast paths, collapsed-section protection, archived reply lookup/restore, indicator-scoped reply click capture, `searchChat` |
| `memory` | Memory | R135 memo-cache cleanup on room leave/dispose, bounded Online-* character retention (keep reuse up to 128; base delete above limit), room-scoped BCO cache cleanup. `ChatRoomLastMessage` is game-owned and never trimmed |
| `rendering-text` | Rendering | Bounded 2,048-entry `fragmentText` and `GetWrapTextSize` caches keyed by font/text/width (and maxLine), with estimated-byte accounting synced only on size/bytes change; compat-gated |
| `runtime` | Runtime | Skip `ServerSendQueueProcess` base pump when the send queue is empty; reads the cached lexical queue first; compat-gated |
| `networking` | Networking | Read-only send/connection counters, bounded echo confirmation with lazy 30 s TTL for emitted entries and stale queued entries (readable queue only), reentrancy-guarded disconnect diagnostics with bounded reason notes |
| `menu-cache` | Menus | Bounded 16-entry `AssetGetAllAppearanceForCharacter` cache, reused/bound `Intl.Collator` for `DialogInventorySort`, narrow `InventoryAllow` helper snapshot for `InventoryReplaceAppearance` (cached Asset membership Set on slow-path validation), and helper-only `CharacterLoadEffect`/`PoseRefresh` snapshot cache (`menu-cache.helperDerived`, session scope; BodyHands hit replays the legacy delete); compat-gated; caches report estimated bytes |
| `menu-preload` | Menus | Idle-time prefetch of 11 verified Character/asset CSV text files after startup; pauses while a screen loads; stops permanently on timeout-only idle or dispose |

**Removed in v1.8.0:** the disabled `warmup`/`images` experiment (`DialogInventoryBuild` hook, preview-image warming), its scheduler, unit tests and stale v1.4/v1.5 benchmark generators. The `rendering` input module and `ChatRoomChatInputChangeHandler` hook were removed in v1.6.1; R135 runs chat input synchronously with no BCO hook. `menu-cache` adds two gated helper-only hooks (`CharacterLoadEffect`, `PoseRefresh`), giving 18 production hooks.

All BCO recomputable caches register with the central cache-budget manager (`src/shared/cache-manager.js`, `ctx.caches`, `BCO.getDiagnostics().caches`): 300 MiB configured soft headroom across `menu` (120 MiB), `appearance` (120 MiB) and `text` (60 MiB) categories, approximate byte accounting, priority/recency eviction only over budget, room-scope clearing on real room leave, and disposal. Production providers use the text, appearance and session caches. The budget is never allocated as dummy data.

All modules are registered in `src/entry/userscript.js`. Architecture details are in [`AI/ARCHITECTURE.md`](AI/ARCHITECTURE.md) and [`ARCHITECTURE-MAP.md`](ARCHITECTURE-MAP.md).

## Add a new module

1. Read [`AGENTS.md`](AGENTS.md), [`AI/ARCHITECTURE.md`](AI/ARCHITECTURE.md) and the relevant workflow in `AI/workflows/`.
2. Pick an area folder under `src/optimisations/` (or create one) and add a module file. Do not add a second hook for a target already owned by another module; update `src/core/hooks.js` (`HOOK_POLICIES`) and [`AI/HOOK-COMPATIBILITY.md`](AI/HOOK-COMPATIBILITY.md) when ownership changes.
3. Export a module object from its folder's `index.js` array (for example `runtimeModules`) and add that array to the production module list in `src/entry/userscript.js`.
4. Add any limit or constant to `src/shared/constants.js` (`BCO_LIMITS`); do not hard-code a second limit.
5. Add unit tests in `tests/<area>/` with a fake `ctx` (no `src/core/` imports in unit tests). For game-loop integration, use `tests/helpers/bc-chat-sim.js` in `tests/integration/`.
6. If the module exposes a public function, add `publicApi: { functionName }` to the module object. Names must be valid identifiers, not `version`, `status`, `dispose` or `getDiagnostics`, and must not collide with another active module.
7. Run focused tests, `npm run check`, the AI validator and relevant benchmarks; update affected docs and AI maps. Release rules are in [`AGENTS.md`](AGENTS.md) and [`AI/workflows/release-verification.md`](AI/workflows/release-verification.md).
