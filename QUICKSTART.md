# BCO Quickstart

BCO is a standalone Violentmonkey userscript for Bondage Club R135. It reduces wasted chat DOM, canvas text measurement, idle queue-pump, memory-cache and diagnostics work. It has no settings UI, no runtime dependencies and starts automatically.

## Install

1. Install Violentmonkey in your browser.
2. Open the production userscript:

   https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main/dist/bco.user.js

3. Confirm the install in Violentmonkey.
4. Open Bondage Club R135. BCO registers itself once with the game's official Mod SDK v1.2.0 and starts all six modules automatically. The console shows:

   ```text
   [BCO] v1.2.0 active: 6/6 modules.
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
npm run benchmark:browser                # headless Chromium layout proxy -> benchmarks/browser-results.md
node --expose-gc scripts/benchmark.mjs   # JSDOM append/lookup/heap -> benchmarks/results.md
node --expose-gc scripts/benchmark-v12.mjs  # v1.2 report -> benchmarks/v1.2-report.md
```

Run them in that order: the v1.2 report embeds the current browser results and, when present, the live R135 startup smoke note in `benchmarks/live-smoke.md`. Re-run `benchmark-v12.mjs` after the final build so its artifact size/hash, integrity checks and numbers match `dist/bco.user.js`. The v1.1 report in `benchmarks/v1.1-report.md` is historical; `scripts/benchmark-v11.mjs` remains for history and needs the v1.1 dist to reproduce v1.1 numbers.

## Modules

Production startup order (6 modules):

| Module | Area | Main work |
| --- | --- | --- |
| `chat-retention` | Chat | 50 active messages, 300-record ring archive, pure-log and collapsed-section fast paths, collapsed-section protection, archived reply lookup/restore, `searchChat` |
| `memory` | Memory | R135 memo-cache cleanup on room leave/dispose, online-character cleanup. `ChatRoomLastMessage` is game-owned and never trimmed |
| `rendering` | Rendering | One input-resize update per animation frame |
| `rendering-text` | Rendering | Bounded 256-entry `fragmentText` and `GetWrapTextSize` caches keyed by font/text/width (and maxLine) |
| `runtime` | Runtime | Skip `ServerSendQueueProcess` base pump when the send queue is empty |
| `networking` | Networking | Read-only send/connection counters, bounded echo confirmation with lazy 30 s TTL for emitted entries, disconnect warning |

All modules are registered in `src/entry/userscript.js` and documented in [`ARCHITECTURE-MAP.md`](ARCHITECTURE-MAP.md).

## Add a new module

1. Pick an area folder under `src/optimisations/` (or create one) and add a module file. Do not add a second hook for a target already owned by another module; extend the owner or coordinate in `docs/INTEGRATION-CONTRACT.md`.
2. Export a module object from its folder's `index.js` array (for example `runtimeModules`).
3. Import and add that array to the production module list in `src/entry/userscript.js`.
4. Add any limit or constant to `src/shared/constants.js` (`BCO_LIMITS`) and document it in `AGENTS.md`.
5. Add unit tests in `tests/<area>/` with a fake `ctx`. For game-loop integration, add a test in `tests/integration/bco.integration.test.js` using `tests/helpers/bc-chat-sim.js`.
6. If the module exposes a public function, add `publicApi: { functionName }` to the module object. Names must be valid identifiers, not `version`, `status`, `dispose` or `getDiagnostics`, and must not collide with another active module.
7. Run `npm run check`, then update the affected docs and benchmarks. Release notes and audit rules are in [`AGENTS.md`](AGENTS.md).
