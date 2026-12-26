# AGENTS.md - Operating Guide for BCO

BCO (Bondage Club Optimised) is a modular userscript that makes Bondage Club faster and more stable during long sessions. It keeps the same game, look and features. This guide is for AI agents and developers who change the repository. It describes the code as it exists in v1.0.0. Update it when architecture, hooks, limits or rules change.

## 1. Mission and non-negotiables

1. Preserve all Bondage Club functionality, appearance and gameplay.
2. Remove wasted work; never remove features, lower quality, disable animations or suppress legitimate messages.
3. Keep the networking protocol, ordering, rate limits, acknowledgements and delivery behaviour unchanged.
4. Integrate through the official Mod SDK that the game ships (`window.bcModSdk` v1.2.0). Never use `patchFunction`, never bundle a second SDK, never hide SDK warnings.
5. Coexist with CRABS, BCX and other Mod SDK addons. Never touch the new chat message before its display hooks have processed it, and never mutate archived message elements.
6. Stay event-driven with bounded state. No permanent timers, polling loops or always-on `requestAnimationFrame` loops. No unbounded caches.
7. Every optimisation must have a measurable reason. Do not invent benchmark numbers or claim live-game results that were not observed.
8. Version 1.0.0 is automatic only: no settings screen, no storage writes, no dashboard, no backend.

## 2. Current implementation at a glance

| Module id | Files | Hooks (priority) | Behaviour |
| --- | --- | --- | --- |
| `chat-retention` | `src/optimisations/chat/retention.js`, `archive.js` | `ChatRoomAppendChat` (-10000), `ChatRoomMessageGetById` (0), `ChatRoomScrollToReplyID` (0), `ChatRoomClearAllElements` (0) | Keeps the active chat log at 50 messages; archives up to 300 retired elements for reply lookups. |
| `memory` | `src/optimisations/memory/history-cap.js`, `room-cleanup.js`, `resource-report.js`, `index.js` | `ChatRoomSendChat` (-100), `ChatRoomLeave` (-100) | Caps `ChatRoomLastMessage` at 200 entries; calls `CharacterDeleteAllOnline()` after a completed normal room leave; on-demand resource stats. |
| `rendering` | `src/optimisations/rendering/input-resize.js`, `index.js` | `ChatRoomChatInputChangeHandler` (0) | Defers the base resize handler to the next animation frame; coalesces multiple events in one frame into one pass. |
| `networking` | `src/optimisations/networking/send-monitor.js`, `connection-monitor.js`, `server-state.js`, `index.js` | `ServerSend` (0), `ServerConnect` (0), `ServerDisconnect` (0), `ServerReconnecting` (0) | Observation only: bounded counters and one concise warning per backpressure episode or disconnect with queued messages. |

Limits come from `src/shared/constants.js` (`BCO_LIMITS`): active chat 50, chat archive 300, sent-message history 200, diagnostic events 50, diagnostic keys 64.

Game target: live Bondage Club **R135** (master source R136Alpha1), which embeds Mod SDK **v1.2.0** (`Scripts/lib/bcmodsdk.min.js`). Source-verified game facts are in `docs/INTEGRATION-CONTRACT.md`; read it before changing any hook target.

## 3. Repository layout and ownership

```text
src/entry/userscript.js          lead: collects module arrays, calls startBco
src/shared/constants.js          lead: identity, URLs, BCO_LIMITS (read-only for modules)
src/core/                        core: bootstrap, sdk, lifecycle, hooks, registry, diagnostics
src/optimisations/chat/          chat area: retention, archive, index
src/optimisations/memory/        memory area: history-cap, room-cleanup, resource-report, index
src/optimisations/rendering/     rendering area: input-resize, index
src/optimisations/networking/    networking area: send-monitor, connection-monitor, server-state, index
scripts/build.mjs                lead: production build -> dist/bco.user.js
scripts/verify-dist.mjs          verification: metadata/size/match/syntax checks, optional --remote
scripts/benchmark.mjs            verification: JSDOM chat benchmark
scripts/benchmark-browser.mjs    lead: headless Chrome/Edge layout benchmark
tests/helpers/bc-chat-sim.js     verification: R135-like JSDOM simulation of the chat pipeline
tests/integration/               verification: black-box tests of the built userscript
tests/vendor/bcmodsdk-1.2.0.js   verification: unmodified official Mod SDK release (tests only)
tests/{core,chat,memory,rendering,networking}/  unit tests per area
benchmarks/                      methodology and generated results
docs/INTEGRATION-CONTRACT.md     working contract between agents and the lead
dist/bco.user.js                 generated artifact, committed for distribution
```

Ownership rule: one owner per file area. Do not edit another area's module files to fix a problem in your own area; change your module or ask the lead to update the shared contract. Never hand-edit `dist/bco.user.js`; run `npm run build`.

## 4. Runtime architecture

1. Violentmonkey injects `dist/bco.user.js` at `document-end` with `@grant none`, so BCO runs in the game page next to the game scripts and other mods.
2. `src/entry/userscript.js` imports the four module arrays and calls `startBco({ modules })`.
3. `src/core/bootstrap.js`:
   - returns early with a warning if `window.__BCO_LOADED__ === true` (duplicate load);
   - resolves `window.bcModSdk` through `getGameSdk` (`registerMod` function, `apiVersion === 1`);
   - waits for `ChatRoomAppendChat` and `ChatRoomMessageDisplay` with `waitForGame` (immediate check, `DOMContentLoaded`/`load` listeners, 250 ms retry timer, 15 s timeout; all listeners and timers are removed when it settles);
   - registers the mod once through `registerBcoMod` (`name: 'BCO'`, `fullName: 'Bondage Club Optimised'`, `version: BCO_VERSION`, `repository`). It checks `sdk.getModsInfo()` for an existing `BCO` first and never passes `allowReplace`;
   - creates diagnostics, the hook manager and the registry, registers modules in order `chat-retention`, `memory`, `rendering`, `networking`, and calls `registry.initAll()`;
   - sets `window.__BCO_LOADED__ = true`, exposes a frozen `window.BCO`, and writes one info line: `[BCO] v1.0.0 active: 4/4 modules.`
4. `window.BCO` is `{ version, status, dispose(), getDiagnostics() }`. `status` is a live getter: `'active'`, `'skipped'` (no Mod SDK), `'failed'`, or `'disposed'` after `dispose()`. `getDiagnostics()` returns `{ version, status, modules: [{ id, status, stats }], diagnostics: { counters, state, events } }` as a detached copy. `dispose()` disposes modules (reverse order), removes their hooks, calls `api.unload()` and clears `__BCO_LOADED__`; the public handle then reports `'disposed'`, and the page must be reloaded to load BCO again.
5. `startBco` never rejects and never alerts. A failed module is marked `failed`, its hooks are removed and the other modules keep running.

## 5. Mod SDK integration rules

- The game loads the SDK. BCO must never bundle, re-initialise or shadow `window.bcModSdk`. `tests/vendor/bcmodsdk-1.2.0.js` is an unmodified copy used only by the test simulation.
- Only `src/core/sdk.js` talks to the SDK object. Modules call `ctx.hook(target, priority, callback)`.
- Only `api.hookFunction(target, priority, callback)` is allowed. Never call `patchFunction`, never edit function source text, never assign over a game function.
- Check that the target already exists as a function (`isFunctionPath`) before registering. Missing targets are skipped, counted as `hooks.skipped`, and reported with one short info line. Never register a hook for a nonexistent target.
- Hook chain semantics (SDK v1.2.0): hooks with higher priority wrap hooks with lower priority and the original function. Code before `next(args)` runs before lower-priority hooks and the base function; code after `next` runs after they return. The hook must call `next(args)` with an array and return the correct result. `this` is preserved by the SDK.
- Priority choices in use: `ChatRoomAppendChat` at -10000 (innermost, immediately around the base append so pruning happens after outer hooks received the call and before the base appends); `ChatRoomSendChat`/`ChatRoomLeave` at -100 (near the base, post-processing after `next`); observation and lookup hooks at 0.
- Never pass `allowReplace`. If BCO is already registered, warn once and stop.
- Clean console is the result of correct use: no missing-target hooks, no duplicates, no patched functions, no hidden warnings. Do not suppress or filter SDK output or console methods.
- Base-game errors must propagate unchanged. Do not wrap `next(args)` in a swallowing `try/catch`.

## 6. Hook safety (`src/core/hooks.js`)

- `createHookManager` wraps each module callback in an isolating adapter. If BCO's own callback throws before calling `next`, the hook is disabled for the session (`record.inactive = true`), `hooks.errors` is counted, one error is logged and the base call is still executed. If the error came from the base call (`next` threw), it is rethrown unchanged.
- Hook removers returned by the SDK are stored. `removeModule(moduleId)` removes all hooks of a module (used when a module fails or is disposed); `removeAll()` exists for full cleanup.
- `init(ctx)` must not throw. Register what is available and keep going if an optional target is missing. Use `ctx.onDispose(fn)` for non-hook cleanup.
- Every callback must be cheap on the hot path, must not call `next` twice and must not mutate the `args` array or game objects it does not own (unless a module explicitly documents why, as the memory module does for the game's own history array).

## 7. Chat-retention contract

Source-verified flow: `ChatRoomMessage` -> display handlers -> `ChatRoomMessageDisplay` builds the message div -> `ChatRoomAppendChat(div)` appends it to `#TextAreaChatLog` and never prunes. Message id is `msgid` on `.chat-room-message-content`. Replies use `ChatRoomMessageGetById(id)` and its helpers (`ChatRoomMessageGetReplyName`, `GetReplyContent`, `GetType`, `SetReply`), which look up the DOM. Room separators are `.ChatMessage.chat-room-sep`; `window.ChatRoomSep.ActiveElem` is the active one.

Implemented boundary (`src/optimisations/chat/retention.js`):

- `ChatRoomAppendChat` hook at priority -10000 runs `pruneBeforeAppend` **before** calling `next(args)`, so the oldest messages are retired just before the base game appends the new message. The new message is never touched by BCO.
- A message counts only if it is a direct child with `.ChatMessage` and without `.chat-room-sep`. Separators are not messages. A separator directly above a retiring message is removed only when no remaining message sits under it and it is not `ChatRoomSep.ActiveElem`.
- Retiring is done for the excess only: before the append the log may hold `limit - 1` messages. The hot path counts direct children, collects only the oldest `excess` entries, and skips height measurement entirely when the log is at the bottom (`scrollHeight - scrollTop - clientHeight <= 1`), because the game autoscrolls to the new message. When the user is scrolled up, removed heights are subtracted from `scrollTop` so visible content stays in place.
- Each retired element is `el.remove()`d (never rebuilt, never mutated) and stored in `createMessageArchive` (`archive.js`): FIFO bounded to 300 entries, `msgId` index, `Set` of elements, eviction counter. Detached elements cost no layout or paint.
- `ChatRoomMessageGetById` (priority 0) calls the base lookup first and falls back to the archive. This keeps reply previews (name, content, type, whisper class) working for up to 300 retired messages.
- `ChatRoomScrollToReplyID` (priority 0) returns `undefined` without calling the base function when the target is an archived, disconnected element; active or unknown targets delegate to the base. This avoids applying the separator-height scroll offset to detached nodes.
- `ChatRoomClearAllElements` (priority 0) calls the base first and clears the archive only when the chat log is gone or disconnected. With `Player.ChatSettings.PreserveChat` the wrapper is only hidden, so the archive stays valid.
- On dispose, the archive is cleared. If the chat log element is replaced, the archive is rebound and cleared.

Invariants and limits:

- Bounded chat display is the only retention system. Do not add a second chat-history store, a duplicate message cache or a background history index.
- Do not inspect or prune messages older than the active window from any shared game array. `ChatRoomChatLog` (6 recent entries) and `ChatRoomLastMessage` (input recall, capped to 200) are separate structures that BCO does not remove messages from except the documented history cap.
- Known limitation: the reply indicator button in the game UI queries `#TextAreaChatLog [msgid=...]` directly, so clicking it for an archived message does nothing. Reply previews and `ChatRoomMessageSetReply` still resolve archived messages through `ChatRoomMessageGetById`, so a reply can be set and sent. Browser find and DOM-reading addons see only the 50 rendered messages. Messages older than 300 retired entries return no reply lookup, and the game shows its normal "message not found" behaviour.
- Known limitation: when a room separator is collapsed, the game hides new non-player messages (`hidden` attribute) and keeps counting them in the separator header (`button.dataset.messages`). Those hidden `.ChatMessage` nodes count toward BCO's 50-message window and retire like any other message. After more than 50 messages in a collapsed room, uncollapsing shows the newest 50 while the header still shows the game's total. BCO does not edit the game's counter.

## 8. CRABS compatibility requirements

Findings from `sin-1337/CRABS` 3.1.0.11 source (details in `docs/INTEGRATION-CONTRACT.md`):

- CRABS has no chat-message store. Its roster history is departed room occupants in `sessionStorage`, not chat.
- It hooks `ChatRoomMessageDisplay` at priorities 10 and 15 and post-processes the **returned new message div** (mentions, inline colours, notifications, scroll-to-end; music reads `#TextAreaChatLog.lastElementChild`). It hooks `ChatRoomAppendChat` at 10000 only as an optional beep filter that calls `next`.
- Hover links and font normalisation are `document` `mouseover`/`mouseout` listeners using `target.closest('.ChatMessage')` / `.ChatMessageName` on currently rendered nodes.
- It also hooks `ChatRoomSendChat`, `ChatRoomSendLocal`, `ServerSend` (10), `ChatRoomLeave` (10), `ChatRoomRun`, `ChatRoomSync`, `ChatRoomUpdateDisplay` and `CommonSetScreen`, and guards its hooks.

Rules to preserve compatibility:

- Never touch, mutate or remove the new message div, and never prune inside the return path after `next` in a way that could remove what CRABS just processed. Prune only older entries, before the base append.
- Never mutate retired elements; keep them intact so post-processed classes, content and attributes survive in the archive.
- Do not limit CRABS or any other addon to "20 messages". CRABS was investigated and keeps no chat cache; no safe basis for a 20-message working set exists, so none was added.
- Do not intercept or stop DOM events, and do not change `lastElementChild` semantics: after the append the new message is the last child.
- If a future optimisation cannot be made CRABS-compatible, skip only that optimisation with a diagnostic; do not break CRABS or the game.

## 9. Memory-management rules

- Do **not** clear `DrawImageCache` or `GLDrawImageCache`: BC already purges them from `TimerProcess` every hour (removing images unused for 30 minutes) and CRABS prunes legacy caches on room transitions. Repeatedly clearing useful caches would cause texture reloads.
- `ChatRoomLastMessage` grows for the whole session. `memory` hooks `ChatRoomSendChat` at -100, calls `next` first, then trims to the newest 200 entries and clamps `ChatRoomLastMessageIndex` into range. Base errors propagate and no trim happens if the base send failed.
- Normal `ChatRoomLeave()` does not call `CharacterDeleteAllOnline()` (only `ChatRoomLeave(true)` does), so `Online-*` entries stay in the global `Character` array. `memory` hooks `ChatRoomLeave` at -100, calls `next` first, and calls the game's own `CharacterDeleteAllOnline()` only when `args[0] !== true` and `win.ChatRoomData == null`. BCO never deletes characters itself and never mutates character objects. Hard leaves (`ChatRoomLeave(true)`) are left to the game.
- `resource-report.js` is read-only and runs only when `getStats()` is requested (sizes of `ChatRoomLastMessage`, `Online-*` entries, image caches and `performance.memory` heap when available).
- Limitations: after a normal room leave, addons that search the global `Character` list for people from a room already left will not find those `Online-*` entries; the game recreates them when needed.
- Future memory work: prove the growth first, reuse the game's cleanup, bound every cache, release references on room/screen transitions, clear on dispose, and never add aggressive GC tricks.

## 10. Networking and reliability rules

Source facts (R135): `ServerSend(Message, ...args)` pushes onto `ServerSendRateLimitQueue` (a top-level `const`, readable as a global lexical binding) and calls `ServerSendQueueProcess()`, which emits queued messages while the rate window has room. `ServerSendRateLimit = 14` messages per `ServerSendRateLimitInterval = 1200` ms. The queue is also pumped each game frame. Chat has no client acknowledgement; the server echo is the confirmation. `ServerConnect`, `ServerDisconnect(data, close)` and `ServerReconnecting` are top-level functions.

Rules:

- BCO is observation-only here. Never modify `ServerSend` arguments, the queue, the rate limit, ordering or return values. Never call `ServerSend`, never resend, retry, delay, drop or reorder messages, never clear the queue, never add network traffic, never bypass rate limits, never invent a protocol, never log every message.
- **Backpressure detection** (`send-monitor.js`): the game pushes and pumps inside `ServerSend`, so a message still in the queue after the base call means the rate window is full. BCO counts `net.rateLimitEpisodes` and writes one warning the first time `queue.length > 0` after a send, as long as `ServerSendRateLimit` is known. The episode resets when the queue is seen empty before or after a send. Further sends in the same episode do not warn again. Warning text names the queue count and game limit and states that BCO leaves queueing to the game and does not resend.
- **Connection diagnostics** (`connection-monitor.js`): counts connects, reconnects (connect after a disconnect), disconnects, reconnect attempts; on `ServerDisconnect` it reads the pending queue length before the base call, calls `next`, then warns once if messages were still queued. It never changes connection handling.
- Queue and limit reads use `server-state.js` (window property first, then safe `typeof` global lookup; never throws). Observation is wrapped so its failure cannot affect the base call; base errors propagate.
- BCO does not fix "random voids". It only makes rate-limit backpressure and disconnects with queued messages visible, with bounded counters and a 50-event ring buffer. Do not claim a void fix.

## 11. Rendering rules

- `ChatRoomChatInputChangeHandler` runs on every `input` event and performs several forced-layout reads/writes before calling `ChatRoomInputResize`. The `rendering` module registers at priority 0, stores only the latest pending `(args, next)` pair, and schedules one callback: `requestAnimationFrame` (preferred) or a 16 ms `setTimeout` fallback (then microtask/synchronous fallback). The base handler runs with the textarea as `this` and reads the current input value.
- No loop exists unless an input event is pending. `dispose()` cancels the pending frame and clears the pending call. Deferred base-handler errors are counted (`rendering.inputErrors`) and reported through diagnostics, never thrown into the animation-frame callback. Unexpected call contexts (no element `this`, or disposed) run the base handler synchronously.
- Do not add permanent animation loops, intervals, `MutationObserver`s, `ResizeObserver`s or full-page queries. A one-shot rAF is allowed only for work that must be coalesced to a frame, and only while work is pending.
- Never lower graphical quality, skip drawing, or disable animations as an optimisation.

## 12. Diagnostics and public API

- `createDiagnostics({ logger, now, maxEvents, maxKeys })` prefixes console lines with `[BCO] `, keeps counters and state in Maps capped at 64 keys and events in a 50-entry ring buffer. `snapshot()` returns copies. `warn`/`error` also append an event; `event` never prints. Logging failures are ignored so they cannot break a module.
- Output policy: one startup info line; one info line per distinct missing optional hook target (during init only, skipped once per target); one warning per real incident (duplicate load, missing SDK, rate-limit episode, disconnect with queued messages, failed hook registration); one error per failed hook/module/feature (disabled afterwards). Never log per message or per frame.
- Current counters: `chat.appended`, `chat.retired`, `chat.separatorsRetired`, `chat.archiveEvicted`, `memory.historyTrimmed`, `memory.onlineCharactersReleased`, `rendering.inputEvents`, `rendering.inputPasses`, `rendering.inputErrors`, `net.outbound.total`, `net.outbound.chat`, `net.outbound.chat.kind.chat`, `net.outbound.chat.kind.whisper`, `net.outbound.chat.kind.emote`, `net.rateLimitEpisodes`, `net.connects`, `net.reconnects`, `net.disconnects`, `net.disconnectQueued`, `net.reconnectAttempts`, `hooks.skipped`, `hooks.failed`, `hooks.invalid`, `hooks.errors`, `modules.failed`.
- Current state keys: `game.ready`, `modules.active`, `modules.total`, `chat.archiveSize`, `net.connected`, `net.lastChatQueuedAt`, `net.queueSize`, `net.queueMax`.
- `getStats()` per module is called only when `BCO.getDiagnostics()` is requested. Keep it cheap and bounded.

## 13. Coding standards

- Modern ESM JavaScript (no TypeScript, no build-time transpilation beyond esbuild bundling). Runtime dependencies: none. Dev dependencies only: esbuild, vitest, jsdom.
- Use JSDoc type annotations where they help; keep functions small with a single purpose. Follow the existing formatting (2-space indent, single quotes, semicolons).
- No `eval`, no `new Function`, no `innerHTML` from BCO code, no dynamic code generation.
- Null-guard every game object/function and wrap optional work in `try/catch` so BCO cannot break the game. Never swallow errors from the base game call.
- No `console.log` in `src/`; use `ctx.diagnostics`. Keep comments focused on why a rule or boundary exists.
- Hot-path discipline: direct-child scans over the bounded chat log, no per-message array allocation while filling, no repeated layout reads at the bottom of the chat, no JSON serialisation, no storage writes.

## 14. Testing requirements

- Unit tests (`tests/<area>/*.test.js`) use Vitest + jsdom and a minimal fake `ctx`; they import module files directly and do not import core files. Cover base passthrough, return values, error propagation, missing targets, idempotence, limits and disposal.
- `tests/helpers/bc-chat-sim.js` simulates the R135 chat pipeline in JSDOM using the unmodified official SDK vendor file. `tests/integration/bco.integration.test.js` loads the **built** `dist/bco.user.js` there and checks registration, no SDK warnings/alerts, exactly one `[BCO]` info line, chat retention order and archive replies, separators, CRABS-like and BCX-like test mod coexistence, no patched functions, input coalescing, history cap, room-leave release, burst/disconnect diagnostics with zero extra traffic, missing optional functions, missing SDK and duplicate load.
- `scripts/verify-dist.mjs` enforces metadata, 150 KB size limit, classic-script parsing and no `eval(`; `--remote` runs the same checks against the raw GitHub artifact.
- Essential commands: `npm test` (build + all tests), `npm run verify`, `npm run check`, `npm run benchmark`, `npm run benchmark:browser`. `npm run verify -- --remote` requires network and a pushed artifact.
- When behaviour changes, add or adjust tests for that behaviour and keep existing assertions meaningful. Never weaken assertions or hide errors to make a test pass.
- Evidence honesty: unit and integration tests are simulated evidence (JSDOM, no layout/paint/network). The browser benchmark is a real layout engine but a proxy harness, not the game. A live R135 page startup smoke test was run in headless Chrome without logging in: the built userscript registered BCO, activated 4/4 modules, installed 11 hooks through the game's Mod SDK, and logged only the one `[BCO]` info line with no SDK warnings. Live gameplay with an account (chat messages, room changes, replies), real CRABS and real BCX were **not** exercised; say so in reports.

## 15. Build and release

- `npm run build` (`scripts/build.mjs`): fails if `package.json` version differs from `BCO_VERSION`; bundles `src/entry/userscript.js` with esbuild (IIFE, browser, ES2020, no minify, no external dependencies) and prepends the Violentmonkey metadata block; writes `dist/bco.user.js` (deterministic, LF, UTF-8).
- `BCO_ARTIFACT_URL`, `BCO_DESCRIPTION` and `BCO_MATCH_PATTERNS` in `src/shared/constants.js` are the single source for the userscript URL, description and @match list. `scripts/build.mjs` writes them into the header; `scripts/verify-dist.mjs` imports them and independently validates every pattern's host against its own allow-list and required server families.
- Metadata requirements checked by `verify-dist.mjs`: `@name` mentions BCO, `@namespace`, `@version` = package version, `@description`, eight `@match` patterns over HTTPS for the official game hosts, `@run-at document-end`, exactly one `@grant none`, `@downloadURL` and `@updateURL` equal to `https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main/dist/bco.user.js`, no `@require`, body under 150 KB, no `eval(`.
- Do not widen `@match` patterns, add grants, add `@require`, or change the artifact URL. If game hosts change, update the patterns and `scripts/verify-dist.mjs` together.
- Version bump: change `package.json` version and `BCO_VERSION` in `src/shared/constants.js` together; rebuild `dist/bco.user.js`; run `npm run check`; commit source and artifact; push to `main` (no force-push); run `npm run verify -- --remote` and confirm the raw URL serves the same bytes as the local artifact.
- Reviewer already has the six-agent reports; the lead is responsible for final review and publication.

## 16. Adding a future optimisation module

1. Create `src/optimisations/<area>/<feature>.js` exporting a factory that returns `{ id, init(ctx), getStats?(), dispose?() }` and an exported array of production modules (or add to the existing area's array).
2. Add the array to `src/entry/userscript.js` if it is a new area. Never edit another area's module to add hooks.
3. Use only `ctx` and `src/shared/constants.js`. Add new limits to `BCO_LIMITS` (lead-owned). Do not access `window.bcModSdk` directly.
4. Choose priorities using the SDK rule in section 5. Before registering a hook, check the R135 source facts in `docs/INTEGRATION-CONTRACT.md`; if you rely on a new game function, add the fact there first.
5. Keep state bounded and event-driven; add disposal for anything you allocate. Register hooks only through `ctx.hook` so missing targets skip gracefully and failures isolate.
6. Add unit tests with a fake `ctx`. For chat/display-impacting changes, extend integration tests/simulation and update benchmarks or their methodology.
7. Update `ARCHITECTURE-MAP.md`, the module tables here and in `README.md`, and `QUICKSTART.md`; bump the version and rebuild.
8. Review checklist: preserves gameplay and visuals; no new dependency; no timer/poll loop; bounded memory; CRABS/BCX-safe; no protocol change; no swallowed base errors; tests and `npm run verify` pass.

## 17. Files that must not be changed without understanding their dependencies

- `src/shared/constants.js` - version is enforced by the build and `@downloadURL`/`@updateURL` by `verify-dist.mjs`; limits are used by modules, tests and docs.
- `src/entry/userscript.js` - module list and order for the production userscript.
- `src/core/bootstrap.js`, `sdk.js`, `hooks.js`, `registry.js`, `lifecycle.js` - registration flow, SDK lifecycle, hook isolation and the public `window.BCO` contract that all modules and tests rely on.
- `src/optimisations/chat/retention.js` and `archive.js` - the CRABS-compatible boundary and reply-history compatibility; only one chat-retention mechanism may exist.
- `src/optimisations/networking/send-monitor.js` and `server-state.js` - observation-only guarantees and the queue/limit read paths (top-level `const` lookup matters in the real game).
- `tests/vendor/bcmodsdk-1.2.0.js` - unmodified official SDK v1.2.0; replace only with another official release and re-verify behaviour.
- `tests/helpers/bc-chat-sim.js` - models R135 behaviour; used by integration tests and the JSDOM benchmark. Changes shift what the tests prove.
- `scripts/build.mjs` and `scripts/verify-dist.mjs` - metadata, output determinism and distribution checks.
- `docs/INTEGRATION-CONTRACT.md` - source-verified game/CRABS/BCX facts; update it when new facts are verified.

## 18. Known limitations and future opportunities

Implemented in v1.0.0: chat retention with archive-backed reply lookups, sent-history cap, room leave cleanup, input resize coalescing, observation-only networking diagnostics, build/verify/benchmark tooling and documentation.

Not implemented (do not claim otherwise): a settings UI or persistence; persistent chat archive across reloads; a fix for random voids or any resend/queue policy; live multi-addon or live-game verification; CRABS "20-message working set" (rejected: CRABS keeps no chat cache, so there is nothing safe to shrink); image-cache clearing (rejected: BC and CRABS already handle it); changes to canvas/Layout rendering beyond the input resize coalescer.

Future opportunities require evidence first: profile a real Bondage Club session, identify a specific repeated cost, then add one small module that follows this guide. Good candidates to investigate later are repeated work in other input/resize handlers, other game arrays that grow per session, and an optional diagnostics export - only after their growth or cost is measured and their compatibility with CRABS/BCX is verified.
