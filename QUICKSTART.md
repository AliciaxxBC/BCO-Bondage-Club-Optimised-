# BCO Quickstart

BCO (Bondage Club Optimised) is a userscript that makes Bondage Club faster and more stable in long sessions without changing how the game looks or plays. It runs automatically after Violentmonkey injects it into a Bondage Club page, registers one mod with the game's official Mod SDK, and enables four independent optimisation modules:

| Module id | Folder | What it does |
| --- | --- | --- |
| `chat-retention` | `src/optimisations/chat/` | Keeps 50 messages in the active chat DOM; archives up to 300 retired messages for reply lookups. |
| `memory` | `src/optimisations/memory/` | Caps sent-input recall at 200 entries; releases `Online-*` character cache entries on normal room leave. |
| `rendering` | `src/optimisations/rendering/` | Coalesces chat input resize work to one pass per animation frame. |
| `networking` | `src/optimisations/networking/` | Observation-only counters and concise warnings for send backpressure and disconnects. |

## How it works in 30 seconds

1. Violentmonkey loads `dist/bco.user.js` at `document-end` with `@grant none`, so BCO runs in the game page.
2. `src/entry/userscript.js` calls `startBco({ modules })` from `src/core/bootstrap.js`.
3. Bootstrap checks for duplicates, finds the game's `window.bcModSdk` (v1.2.0), waits for the chat functions if needed, registers the mod `BCO` once, and lets `src/core/registry.js` initialise each module.
4. Modules register guarded hooks through `ctx.hook(...)`. Only functions that already exist are hooked, and only with the Mod SDK's `hookFunction`.
5. BCO prints one line (`[BCO] v1.0.0 active: 4/4 modules.`) and exposes `window.BCO` for diagnostics. Nothing else runs unless the game calls a hooked function or an input event schedules one animation frame.

## Install (users)

Install Violentmonkey, then open the install link:

<https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main/dist/bco.user.js>

Open Bondage Club. BCO starts automatically. Details and limitations are in [README.md](README.md).

## Build

Requirements: Node.js 22.22 or newer (supported ranges: 22.22+, 24.15+, or 26+; developed and tested on Node 26.15.1) and npm.

```bash
npm install
npm run build          # writes dist/bco.user.js
```

The build script (`scripts/build.mjs`) checks that `package.json` version equals `BCO_VERSION` in `src/shared/constants.js`, bundles `src/entry/userscript.js` with esbuild as one classic IIFE script, prepends the Violentmonkey metadata block, and writes `dist/bco.user.js`. The output is deterministic and contains no runtime dependencies.

To release a new version, change the version in both `package.json` and `src/shared/constants.js`, run `npm run check`, commit the source and rebuilt `dist/bco.user.js`, and push to `main`. The raw URL above serves the new file, and Violentmonkey updates from it through `@updateURL`/`@downloadURL`.

## Essential tests and checks

```bash
npm test                     # build, then all Vitest unit and integration tests
npm run verify               # metadata, match, size and syntax checks on dist/bco.user.js
npm run verify -- --remote   # same checks against the raw file on GitHub main
npm run check                # build + all tests + local verify
npm run benchmark            # JSDOM simulation benchmark -> benchmarks/results.md
npm run benchmark:browser    # headless Chrome/Edge layout benchmark -> benchmarks/browser-results.md
```

- Unit tests live in `tests/core`, `tests/chat`, `tests/memory`, `tests/rendering`, `tests/networking`.
- `tests/helpers/bc-chat-sim.js` is a JSDOM simulation of the R135 chat pipeline using the unmodified official Mod SDK (`tests/vendor/bcmodsdk-1.2.0.js`). `tests/integration/bco.integration.test.js` loads the built `dist/bco.user.js` in that simulation, with CRABS-like and BCX-like test mods.
- Focused runs: `npx vitest run tests/chat tests/integration`.

## Where things live

```text
src/entry/userscript.js        userscript entry: collects module arrays, calls startBco
src/core/                      bootstrap, sdk, lifecycle, hooks, registry, diagnostics
src/optimisations/chat/        retention.js, archive.js, index.js
src/optimisations/memory/      history-cap.js, room-cleanup.js, resource-report.js, index.js
src/optimisations/rendering/   input-resize.js, index.js
src/optimisations/networking/  send-monitor.js, connection-monitor.js, server-state.js, index.js
src/shared/constants.js        version, URLs, BCO_LIMITS
scripts/build.mjs              production build -> dist/bco.user.js
scripts/verify-dist.mjs        metadata, size, syntax checks (local and --remote)
scripts/benchmark.mjs          JSDOM chat benchmark
scripts/benchmark-browser.mjs  headless Chromium layout benchmark
tests/helpers/bc-chat-sim.js   R135-like simulation used by integration tests and benchmark
docs/INTEGRATION-CONTRACT.md   detailed module contract and verified game/CRABS/BCX facts
```

`dist/bco.user.js` is generated and committed; never edit it by hand.

## How the six-agent workflow worked

The first version was built by six specialist agents working concurrently under one lead integrator, with one owner per area and a shared contract (`docs/INTEGRATION-CONTRACT.md`):

1. **Architecture, Mod SDK and integration** - `src/core/*`
2. **Chat and history** - `src/optimisations/chat/*`
3. **Memory and resources** - `src/optimisations/memory/*`
4. **Rendering and DOM** - `src/optimisations/rendering/*`
5. **Networking and reliability** - `src/optimisations/networking/*`
6. **Verification, compatibility and distribution** - tests, simulation, verify and benchmark scripts

The lead owned `src/entry/userscript.js`, `scripts/build.mjs`, `src/shared/constants.js`, package and release files, integration review, and the final benchmark/docs. Each agent owned its own files; no agent edited another area's core files. For future work, keep this rule: one owner per file, shared interfaces only through `ctx`, `src/shared/constants.js`, and the contract.

## Add another optimisation module

1. Create `src/optimisations/<area>/<feature>.js` with a module object:

   ```js
   export function createMyModule() {
     return {
       id: 'my-feature',            // unique kebab-case id
       init(ctx) {                  // must not throw
         ctx.hook('GameFunctionName', 0, (args, next) => next(args));
       },
       getStats() { return {}; },   // cheap, on demand, bounded
     };
   }
   export const myModules = [createMyModule()];
   ```

2. Add the new array to `src/entry/userscript.js` if it is a new area, or to the existing area's `index.js` array.
3. Use only `ctx` and `src/shared/constants.js`. Do not import other optimisation modules or call `window.bcModSdk` directly.
4. Choose the hook priority carefully. In the Mod SDK chain, higher-priority hooks wrap lower-priority hooks and the original function: a hook's code before `next(args)` runs before lower-priority hooks and the base function; code after `next` runs after they return.
5. Follow the rules in [AGENTS.md](AGENTS.md): event-driven only, no permanent timers or loops, bounded state, no protocol changes, never mutate game objects you do not own, never swallow base-game errors, and preserve CRABS compatibility (never touch the new message or mutate archived messages).
6. Add unit tests with a fake `ctx` in `tests/<area>/`, then run `npm run check`. If the module changes chat flow, also extend `tests/integration/bco.integration.test.js` (or add a new integration test file) and check `scripts/benchmark.mjs` / `benchmarks/methodology.md`.
7. Update [ARCHITECTURE-MAP.md](ARCHITECTURE-MAP.md) and the module tables in [AGENTS.md](AGENTS.md) and README when behaviour, hooks or limits change.

## Production userscript and live URL

- Local artifact: `dist/bco.user.js`
- Published URL: <https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main/dist/bco.user.js>
- Repository: <https://github.com/AliciaxxBC/BCO-Bondage-Club-Optimised->
