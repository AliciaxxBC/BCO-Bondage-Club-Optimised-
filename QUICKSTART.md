# BCO Quickstart

BCO is a standalone Violentmonkey userscript for Bondage Club R135. It reduces wasted chat DOM, canvas text measurement, idle queue-pump, memory-cache, diagnostics and menu-open work. It has no settings UI, no runtime dependencies and starts automatically.

## Install

1. Install Violentmonkey in your browser.
2. Open the production userscript:

   https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main/dist/bco.user.js

3. Confirm the install in Violentmonkey.
4. Open Bondage Club R135. BCO registers itself once with the game's official Mod SDK v1.2.0 and starts all nine modules automatically. The console shows:

   ```text
   [BCO] v1.4.0 active: 9/9 modules.
   ```

Check status with `BCO.status`, `BCO.getDiagnostics()` and `BCO.searchChat('text')` in the console. `BCO.dispose()` unloads BCO.

## Requirements

- Node.js `^22.22.2 || ^24.15.0 || >=26.0.0` and npm (development only).
- Runtime in the browser: Violentmonkey and Bondage Club R135. No runtime packages.

## Build, test and verify

```bash
npm install
npm run build          # writes dist/bco.user.js
npm run test:unit      # Vitest unit + integration tests
npm run check          # build + full test suite + distribution checks
npm run verify         # local dist metadata/version/size checks only
node scripts/verify-dist.mjs --remote   # compare local dist with GitHub raw artifact
```

## Benchmarks

```bash
npm run benchmark:browser                    # headless Chromium layout proxy -> benchmarks/browser-results.md
node --expose-gc scripts/benchmark.mjs       # JSDOM append/lookup/heap -> benchmarks/results.md
node scripts/benchmark-v13.mjs               # synthetic v1.3 menu microbenchmarks -> benchmarks/v1.3-synthetic-results.md
node scripts/benchmark-live-v13.mjs          # live R135 v1.2-vs-v1.3 comparison, not logged in -> benchmarks/v1.3-live-raw.json
node --expose-gc scripts/benchmark-v13-report.mjs  # v1.3 JSDOM report -> benchmarks/v1.3-report.md
node scripts/benchmark-v14.mjs               # synthetic v1.4 cache/warmup microbenchmarks -> benchmarks/v1.4-synthetic-results.md
BCO_V14_PROBE=1 node scripts/benchmark-live-v14.mjs  # live R135 v1.3-vs-v1.4 comparison, not logged in -> benchmarks/v1.4-live-raw.json
node --expose-gc scripts/benchmark-v14-report.mjs  # v1.4 JSDOM report -> benchmarks/v1.4-report.md
```

Write the live conclusions to `benchmarks/v1.4-live-results.md` before running `benchmark-v14-report.mjs`; the report embeds the current browser results and that note. Run `benchmark-v14-report.mjs` last (after the final build) so its artifact size/hash, integrity checks and numbers match `dist/bco.user.js`. The v1.3, v1.2 and v1.1 reports remain historical; their scripts regenerate only their matching dist versions.

## Modules

Production startup order (9 modules):

| Module | Area | Main work |
| --- | --- | --- |
| `chat-retention` | Chat | 50 active messages, 300-record ring archive, pure-log and collapsed-section fast paths, collapsed-section protection, archived reply lookup/restore, `searchChat` |
| `memory` | Memory | R135 memo-cache cleanup on room leave/dispose, online-character cleanup. `ChatRoomLastMessage` is game-owned and never trimmed |
| `rendering` | Rendering | One input-resize update per animation frame |
| `rendering-text` | Rendering | Bounded 2,048-entry `fragmentText` and `GetWrapTextSize` caches keyed by font/text/width (and maxLine), with estimated-byte accounting |
| `runtime` | Runtime | Skip `ServerSendQueueProcess` base pump when the send queue is empty |
| `networking` | Networking | Read-only send/connection counters, bounded echo confirmation with lazy 30 s TTL for emitted entries, disconnect warning |
| `menu-cache` | Menus | Bounded 16-entry `AssetGetAllAppearanceForCharacter` cache, reused `Intl.Collator` for `DialogInventorySort`, narrow `InventoryAllow` helper fast path for `InventoryReplaceAppearance`; caches report estimated bytes |
| `menu-preload` | Menus | Idle-time prefetch of 11 verified Character/asset CSV text files after startup; pauses while a screen loads; stops on dispose |
| `warmup` | Menus / images | Observational `DialogInventoryBuild` hook queues up to 27 preview image URLs for `Character/Appearance` after the base call; idle one-per-step warming through the game's own `DrawGetImage`/`DrawImageCache`; pauses on screen loading; bounded and cancelled on dispose |

All BCO recomputable caches register with the central cache-budget manager (`src/shared/cache-manager.js`, `ctx.caches`, `BCO.getDiagnostics().caches`): 300 MiB configured soft headroom across menu/appearance/text/images/warmup categories, approximate byte accounting, priority/recency eviction only over budget, room-scope clearing on real room leave, and disposal. The budget is never allocated as dummy data.

All modules are registered in `src/entry/userscript.js` and documented in [`ARCHITECTURE-MAP.md`](ARCHITECTURE-MAP.md).

## Add a new module

1. Pick an area folder under `src/optimisations/` (or create one) and add a module file. Do not add a second hook for a target already owned by another module; extend the owner or coordinate in `docs/INTEGRATION-CONTRACT.md`.
2. Export a module object from its folder's `index.js` array (for example `runtimeModules`).
3. Import and add that array to the production module list in `src/entry/userscript.js`.
4. Add any limit or constant to `src/shared/constants.js` (`BCO_LIMITS`) and document it in `AGENTS.md`.
5. Add unit tests in `tests/<area>/` with a fake `ctx`. For game-loop integration, add a test in `tests/integration/bco.integration.test.js` using `tests/helpers/bc-chat-sim.js`.
6. If the module exposes a public function, add `publicApi: { functionName }` to the module object. Names must be valid identifiers, not `version`, `status`, `dispose` or `getDiagnostics`, and must not collide with another active module.
7. Run `npm run check`, then update the affected docs and benchmarks. Release notes and audit rules are in [`AGENTS.md`](AGENTS.md).
