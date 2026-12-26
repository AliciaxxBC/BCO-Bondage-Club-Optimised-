# BCO Architecture Map

Architecture of BCO v1.0.0 as implemented in this repository. Update this file whenever modules, hooks, ownership, limits or data flow change.

## Mind map

```mermaid
mindmap
  root((BCO))
    Distribution
      GitHub main
        dist_bco_user_js["dist/bco.user.js"]
          Userscript metadata
          Bundled IIFE body
        Raw install and update URL
      Build
        scripts_build["scripts/build.mjs"]
        esbuild bundle
        Version check package.json vs constants
    Runtime entry
      Violentmonkey document-end grant none
      src_entry["src/entry/userscript.js"]
      startBco
    Core
      bootstrap_js["bootstrap.js"]
        Duplicate guard
        Register once
        Public BCO handle
      sdk_js["sdk.js"]
        getGameSdk
        registerBcoMod
      lifecycle_js["lifecycle.js"]
        waitForGame
      hooks_js["hooks.js"]
        Existence guard
        Error isolation
        Removers
      registry_js["registry.js"]
        Module validation
        init dispose getStats
      diagnostics_js["diagnostics.js"]
        Counters state events
    Optimisations
      chat_retention["chat-retention"]
        retention_js
        archive_js
      memory
        history_cap_js
        room_cleanup_js
        resource_report_js
      rendering
        input_resize_js
      networking
        send_monitor_js
        connection_monitor_js
        server_state_js
    Shared
      constants_js["src/shared/constants.js"]
        Identity and URLs
        BCO_LIMITS
    Game and addons
      Bondage Club R135
        window.bcModSdk v1.2.0
        ChatRoom functions and DOM
      CRABS boundaries
      BCX boundaries
    Verification
      Unit tests
      Sim tests_helpers_bc_chat_sim_js
      Integration tests built dist
      verify_dist_mjs
      JSDOM benchmark
      Browser layout benchmark
```

## Startup lifecycle

```mermaid
flowchart TD
  A["Violentmonkey injects dist/bco.user.js at document-end"] --> B["src/entry/userscript.js collects module arrays"]
  B --> C["startBco({ modules })"]
  C --> D{"window.__BCO_LOADED__ already true?"}
  D -- yes --> D1["warn once and stop"]
  D -- no --> E{"window.bcModSdk usable? apiVersion === 1 and registerMod"}
  E -- no --> E1["warn, expose BCO with status skipped, stop"]
  E -- yes --> F["waitForGame: chat functions ready or 15 s timeout"]
  F --> G["registerBcoMod: name BCO, duplicate check, no allowReplace"]
  G --> H["create diagnostics, hook manager, registry"]
  H --> I["register modules in order: chat-retention, memory, rendering, networking"]
  I --> J["initAll: each module registers guarded hooks via ctx.hook"]
  J --> K["set __BCO_LOADED__, expose frozen window.BCO, one info line"]
  K --> L["Idle unless game calls a hooked function or an input event is pending"]
  L --> M["BCO.dispose(): module disposal, hooks removed, api.unload(), flag cleared"]
```

## Chat lifecycle and CRABS boundary

```mermaid
flowchart TD
  In["Server or local chat message"] --> Msg["ChatRoomMessage handlers"]
  Msg --> Disp["ChatRoomMessageDisplay builds the new message div"]
  Disp --> Outer["Higher-priority hooks wrap BCO, e.g. CRABS ChatRoomAppendChat beep filter at 10000"]
  Outer --> BCO["BCO ChatRoomAppendChat priority -10000: prune older messages, then next(args)"]
  BCO --> Base["Base ChatRoomAppendChat: appends the new div, autoscrolls"]
  Base --> Ret["Return new div unchanged up the chain"]
  Ret --> Post["CRABS ChatRoomMessageDisplay post-processing: highlight, notifications, music"]
  BCO -. "retires only older, already processed elements" .-> Archive["Bounded archive: FIFO 300 detached elements with msgid index"]
  Archive -. "ChatRoomMessageGetById fallback" .-> Reply["Reply previews: name, content, type"]
  Archive -. "ChatRoomScrollToReplyID" .-> Scroll["Archived detached target: scroll skipped safely"]
```

Key point: higher-priority Mod SDK hooks run earlier (outer). CRABS's new-message post-processing happens outside BCO on the returned element. BCO's prune is placed immediately around the base append and only removes older entries, which were already fully processed when they were new.

## Hook targets

| Target | Priority | Module | Own code timing | Purpose | Missing target |
| --- | --- | --- | --- | --- | --- |
| `ChatRoomAppendChat` | -10000 | `chat-retention` | before `next` (base) | Retire excess messages and orphaned separators; archive them | Hook skipped; active chat grows unbounded |
| `ChatRoomMessageGetById` | 0 | `chat-retention` | after base returns `null` | Archive fallback for reply helpers | Hook skipped; only active messages resolve |
| `ChatRoomScrollToReplyID` | 0 | `chat-retention` | replaces base only for archived detached targets; otherwise calls `next` | Avoid scrolling a detached node | Hook skipped |
| `ChatRoomClearAllElements` | 0 | `chat-retention` | after `next` | Clear archive if the chat log is removed | Hook skipped; archive still cleared on replacement/dispose |
| `ChatRoomSendChat` | -100 | `memory` | after `next` | Trim `ChatRoomLastMessage` to 200 and clamp its index | Hook skipped; history grows |
| `ChatRoomLeave` | -100 | `memory` | after `next`, when `args[0] !== true` and `ChatRoomData == null` | Call `CharacterDeleteAllOnline()` | Hook skipped; `Online-*` entries stay |
| `ChatRoomChatInputChangeHandler` | 0 | `rendering` | defers `next` to one pending rAF (16 ms timer fallback), latest call wins | Coalesce input resize layout work | Hook skipped; base runs per event |
| `ServerSend` | 0 | `networking` | after `next` | Counters, queue stats, one warning per backpressure episode | Hook skipped; no send diagnostics |
| `ServerConnect` | 0 | `networking` | after `next` | Connected state, reconnect count | Hook skipped |
| `ServerDisconnect` | 0 | `networking` | reads queue before `next`, observes after | One warning if messages were queued | Hook skipped |
| `ServerReconnecting` | 0 | `networking` | after `next` | Attempt counter and event | Hook skipped |

All hooks are registered only after an existence check, only through `api.hookFunction`, and only via `ctx.hook`. Higher priority means outer/earlier in the Mod SDK chain; priority -10000 is innermost, directly around the original function.

## Modules, ownership and coupling

| Area | Owner | Files | Depends on | Independent? |
| --- | --- | --- | --- | --- |
| Entry and shared | Lead | `src/entry/userscript.js`, `src/shared/constants.js` | Core | Entry wires all modules |
| Core | Architecture agent (Agent 1) | `src/core/{bootstrap,sdk,lifecycle,hooks,registry,diagnostics}.js` | `constants.js` | Shared infrastructure for all modules |
| Chat | Chat agent (Agent 2) | `src/optimisations/chat/{retention,archive,index}.js` | `ctx`, `constants.js` | Yes, can fail or be removed alone |
| Memory | Memory agent (Agent 3) | `src/optimisations/memory/{history-cap,room-cleanup,resource-report,index}.js` | `ctx`, `constants.js` | Yes |
| Rendering | Rendering agent (Agent 4) | `src/optimisations/rendering/{input-resize,index}.js` | `ctx`, `constants.js` | Yes |
| Networking | Networking agent (Agent 5) | `src/optimisations/networking/{send-monitor,connection-monitor,server-state,index}.js` | `ctx`, `constants.js` | Yes |
| Verification | Verification agent (Agent 6) | `tests/**`, `scripts/verify-dist.mjs`, `scripts/benchmark.mjs`, `benchmarks/{methodology,results}.md` | Built dist, core/module files | Separate from runtime |
| Build and browser benchmark | Lead | `scripts/build.mjs`, `scripts/benchmark-browser.mjs`, `benchmarks/browser-results.md`, root docs | `constants.js`, `package.json` | Build and release only |

- No optimisation module imports another optimisation module or any core file. Each talks only to its `ctx` and `src/shared/constants.js`.
- The registry initialises modules independently; a failed module is marked `failed`, its hooks are removed and the rest stay active.
- Core dependency direction: `entry -> bootstrap -> {sdk, lifecycle, diagnostics, hooks, registry}`; `hooks` and `registry` use `diagnostics`. `api` (the frozen Mod SDK mod API) is passed into `hooks` and exposed as `ctx.api`.

## Data and control flows

- **Chat data**: game message -> `ChatRoomMessageDisplay` -> `ChatRoomAppendChat` -> active `#TextAreaChatLog` (max 50 messages) -> retired oldest elements -> `MessageArchive` (max 300, detached). Reply lookups: base DOM lookup -> archive fallback. Archive clears on chat log removal, chat log replacement, module dispose.
- **Memory data**: game `ChatRoomLastMessage` trimmed after each send (max 200); game `Character` array cleaned by the game's own `CharacterDeleteAllOnline()` after a normal leave; stats collected only inside `getStats()`.
- **Rendering data**: DOM `input` events -> coalescer keeps latest `(args, next)` -> one rAF flush -> base handler -> layout work once per frame.
- **Network data**: `ServerSend`/connection hooks only read the game's queue length and rate limit (`server-state.js`) and increment bounded counters. BCO never writes to the queue or calls the network layer.
- **Diagnostics flow**: modules -> `ctx.diagnostics.{counter, note, event, warn, error, info}` -> bounded Maps (max 64 keys) and event ring (max 50) -> `window.BCO.getDiagnostics()` returns detached copies. Console output only comes from `info`/`warn`/`error`.

## Critical integration contracts

1. **One mod, one SDK.** Register `BCO` once with the game's `window.bcModSdk` v1.2.0; never bundle a second SDK, never pass `allowReplace`, never use `patchFunction`.
2. **Clean console by correct use.** No hook for a missing target, no duplicate registration, no hidden SDK output; one info line at startup, one concise warning per incident.
3. **Append boundary.** Prune only older messages before the base append at priority -10000. The new message must reach higher-priority consumers and CRABS display post-processing untouched.
4. **No message mutation.** Retired elements stay intact; archive stores the game's own processed nodes and never alters game message objects or shared arrays.
5. **No competing chat history.** The archive exists only so the game's reply lookup keeps working; no second history store, no persistence, no background indexing.
6. **Bounded everything.** Active 50, archive 300, sent history 200, diagnostics 64 keys / 50 events. No unbounded cache may be added.
7. **Observation-only networking.** No argument changes, no queue changes, no retries, no extra traffic, no rate-limit bypass.
8. **Event-driven only.** No permanent timers, polling or rAF loops. The only timer is `waitForGame`'s bounded retry, cleaned up when it settles; the only rAF is the one-shot pending input resize.
9. **Failure isolation.** A BCO callback error disables that hook and is reported once; base-game errors propagate unchanged; a failing module is disabled without affecting others.
10. **Deterministic distribution.** `dist/bco.user.js` is generated from source by `scripts/build.mjs`, version-locked to `package.json`, and verified by `scripts/verify-dist.mjs` locally and with `--remote`. `BCO_VERSION`, `BCO_ARTIFACT_URL`, `BCO_DESCRIPTION` and `BCO_MATCH_PATTERNS` in `src/shared/constants.js` are the single source used by the build and verification scripts; the verifier still checks host policy against its own allow-list.

## Verification and release flow

```mermaid
flowchart LR
  Src["src/**"] --> Build["scripts/build.mjs"]
  Build --> Dist["dist/bco.user.js"]
  Dist --> Unit["Unit tests: tests/core, chat, memory, rendering, networking"]
  Dist --> Integ["Integration tests via tests/helpers/bc-chat-sim.js"]
  Dist --> Verify["scripts/verify-dist.mjs"]
  Dist --> Bench["scripts/benchmark.mjs -> benchmarks/results.md"]
  Src --> BrowserBench["scripts/benchmark-browser.mjs -> benchmarks/browser-results.md"]
  Bench --> Sim["tests/helpers/bc-chat-sim.js + vendor SDK"]
  Integ --> Sim
  Dist --> Push["git push origin main"]
  Push --> Raw["raw.githubusercontent.com .../main/dist/bco.user.js"]
  Raw --> RemoteVerify["verify-dist.mjs --remote"]
```

`tests/vendor/bcmodsdk-1.2.0.js` is an unmodified copy of the official release used only by the simulation. It is not part of the production bundle.

## Settings and persistence

None in v1.0.0. BCO writes no local storage, cookies or IndexedDB and has no settings screen. The userscript metadata uses `@grant none` and no `@require`, enforced by `scripts/verify-dist.mjs`. Future user-configurable behaviour would need a new module, an explicit contract update and review of storage/permission implications.

## Safe extension points

- **New optimisation module**: add `src/optimisations/<area>/<feature>.js` exporting a module object, add its array to `src/entry/userscript.js` (new area) or the area's `index.js`, and add unit tests with a fake `ctx`. Follow section 16 of `AGENTS.md`.
- **New limit**: add it to `BCO_LIMITS` in `src/shared/constants.js` and document it; do not hard-code magic numbers in modules.
- **New hook target**: verify it exists in live R135 source, add the fact to `docs/INTEGRATION-CONTRACT.md`, register via `ctx.hook` so missing targets skip gracefully, and record the hook in this map and in `AGENTS.md`.
- **New diagnostic counter/state**: use `ctx.diagnostics.counter`/`note` with a fixed name; keep the total under the 64-key cap and never log per message.
- **New build check**: add it to `scripts/verify-dist.mjs`; keep `scripts/build.mjs` deterministic.

Do not extend the architecture by adding a second chat-retention mechanism, a second SDK instance, a global event bus, permanent observers or tight coupling between optimisation modules. If a new optimisation needs shared state, it belongs in core and the contract must be updated and reviewed first.
