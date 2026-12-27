# BCO Development Guide (Agents and Maintainers)

## 1. Mission

BCO (Bondage Club Optimised) is a standalone Violentmonkey userscript that makes Bondage Club do **less unnecessary work** while preserving the same game: gameplay, appearance, graphics, animations, chat, replies, ordering, autoscroll, separators, whispers/emotes/system messages, normal networking and addon compatibility.

Make the game do less unnecessary work — never less actual work. Do not remove features, reduce visual quality, suppress messages, change gameplay or chase benchmark numbers by cutting functionality.

## 2. Release and source targets

- Current version: **1.2.0** (`src/shared/constants.js`, `package.json`, `package-lock.json`).
- Live game target: Bondage Club **R135**; master source is R136Alpha1.
- Official Mod SDK in the game page: **v1.2.0** (`window.bcModSdk`, `apiVersion === 1`). BCO never bundles an SDK copy.
- Production artifact: `dist/bco.user.js`, built by `scripts/build.mjs` (owned by the lead).
- Repository: `https://github.com/AliciaxxBC/BCO-Bondage-Club-Optimised-`, branch `main`.
- Artifact URL: `https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main/dist/bco.user.js`.
- Stack: ESM JavaScript, no TypeScript, no runtime dependencies. Dev dependencies only: esbuild, vitest, jsdom.
- Node.js: `^22.22.2 || ^24.15.0 || >=26.0.0`.

## 3. Non-negotiable engineering rules

1. **Preserve functionality and visuals.** Never disable animations, effects or filters; never alter drawing sizes, text output or timing; never drop or hide chat messages, replies, separators or counters.
2. **Evidence first.** Every optimisation needs a verified source-level bottleneck, a safe correction, a compatibility assessment, a before/after measurement where possible and regression tests. Do not invent improvements.
3. **Event-driven and bounded.** No permanent timers, polling loops or always-on rAF loops. Every long-lived structure is bounded by a `BCO_LIMITS` constant. No duplicate listeners or hooks.
4. **No protocol changes.** No retries, resends, duplicate sends, extra network traffic, rate-limit bypass or suppression of legitimate errors. Never claim exactly-once delivery. Random voids are not fixed by BCO.
5. **SDK only.** Register `BCO` once with `registerMod`; register hooks only through `api.hookFunction` (via `ctx.hook`). Never call `patchFunction`, never mutate `window.bcModSdk`, never hide SDK warnings. Missing target functions must be skipped gracefully.
6. **Cooperative compatibility.** Do not mutate shared message objects, do not delete shared resources early, do not assume BCO is the only addon. Follow the hook ownership table; never add a second hook for an owned target without coordination.
7. **Safety and honesty.** Do not use `eval` or `innerHTML` in BCO code. Do not leak secrets, debug logs or per-message console output. Report unfavourable results and unverified areas honestly.
8. **Minimal scope.** No settings UI, no dashboard, no network requests, no new dependencies without a compelling technical reason.

## 4. Architecture and file ownership

| Role / agent | Owns | Must not edit |
| --- | --- | --- |
| Lead integrator | `src/entry/`, `src/core/`, `src/shared/`, `docs/`, root docs, `scripts/build.mjs`, `scripts/verify-dist.mjs`, `dist/`, `package.json` | — |
| Chat specialist | `src/optimisations/chat/`, `tests/chat/` | Other areas, core, dist |
| Rendering specialist | `src/optimisations/rendering/`, `tests/rendering/` | Other areas, core, dist |
| Runtime specialist | `src/optimisations/runtime/`, `tests/runtime/` | Other areas, core, dist |
| Memory specialist | `src/optimisations/memory/`, `tests/memory/` | Other areas, core, dist |
| Networking specialist | `src/optimisations/networking/`, `tests/networking/` | Other areas, core, dist |
| Verification specialist | `tests/helpers/`, `tests/integration/`, `scripts/benchmark*.mjs`, `benchmarks/` | `src/`, core, constants, package, docs |
| Auditor | Read-only review; reports gaps to the lead | All files |

The lead reviews every change, resolves conflicts, wires production modules in `src/entry/userscript.js`, builds, benchmarks, audits, commits and pushes.

## 5. Module contract

A module is a plain object:

```js
{
  id: 'unique-kebab-id',
  init(ctx) { /* register hooks, attach cleanup; must not throw */ },
  dispose() { /* optional: release resources */ },
  getStats() { /* optional cheap snapshot */ },
  clearCache() { /* optional: drop recomputable cache entries */ },
  publicApi: { exampleQuery(input) {} }, // optional, exposed on window.BCO
}
```

- `init(ctx)` must not throw. One failing module must never stop the others or the base game.
- Each area exports its module array from `index.js`, then `src/entry/userscript.js` passes the arrays to `startBco({ modules })`. Production order: `chat-retention`, `memory`, `rendering`, `rendering-text`, `runtime`, `networking`.
- `ctx` provides: `win`, `api`, `hook(target, priority, callback)`, `onDispose(fn)`, `diagnostics` (`info`, `warn`, `error`, `counter`, `note`, `event`), `now()`.
- `ctx.hook` checks that the target exists as a function before calling the SDK. If missing, it counts `hooks.skipped`, writes one info line and returns `false`. Callback errors are caught once, reported, that hook is disabled, and the base call still runs. Base errors propagate unchanged.
- Hooks must preserve `this`, arguments, return values and call `next(args)` exactly once unless a documented safe skip applies (runtime idle skip only).
- `publicApi` functions are merged by the registry from **active** modules only, first name wins. Bootstrap filters invalid names and reserved names (`version`, `status`, `dispose`, `getDiagnostics`). Public API functions must be read-only, synchronous and bounded.
- Unit tests for modules use a fake `ctx` and must not import `src/core/`.
- Shared limits live in `src/shared/constants.js` only. Do not hard-code a second limit.

## 6. Hook ownership and priorities

The Mod SDK chain is priority-ordered: **higher priority wraps lower priority**, so higher-priority pre-`next` code runs earlier and its post-`next` code runs later. Priority `-10000` is innermost (nearest the base function); `10000` is outermost. One owner per target:

`src/core/hooks.js` holds the central `HOOK_POLICIES` map (expected module, purpose and dependencies for every production target). The hook manager records owner `BCO`, module, target, priority, purpose, dependencies, lifecycle (`active`/`disabled`/`removed`), failure message and cleanup remover; it rejects duplicate hooks on an owned target and hooks from a module other than the policy owner (`hooks.conflicts`). `BCO.getDiagnostics().hooks` exposes a metadata snapshot. Update `HOOK_POLICIES` with the hook table when ownership changes.

| Module | Target | Priority | Purpose |
| --- | --- | --- | --- |
| `chat-retention` | `ChatRoomAppendChat` | `-10000` | Retire/protect messages before the base append |
| `chat-retention` | `ChatRoomMessageGetById` | `0` | Base DOM lookup first, archive fallback as lightweight element |
| `chat-retention` | `ChatRoomScrollToReplyID` | `0` | Restore archived target, then base scroll on connected node |
| `chat-retention` | `ChatRoomClearAllElements` | `0` | Reset archive and temporary restored node |
| `memory` | `ChatRoomLeave` | `-100` | After base leave, cleanup only when `ChatRoomData == null` |
| `rendering` | `ChatRoomChatInputChangeHandler` | `0` | Coalesce input resize to one rAF update |
| `rendering-text` | `fragmentText` | `0` | Bounded wrap cache keyed by font/text/width |
| `rendering-text` | `GetWrapTextSize` | `0` | Bounded result-font cache keyed by font/text/width/maxLine |
| `runtime` | `ServerSendQueueProcess` | `-10000` | Skip base pump when queue is readable and empty |
| `networking` | `ServerSend` | `0` | Observation + bounded pending chat echo entries |
| `networking` | `ChatRoomMessage` | `0` | Read-only echo confirmation matching |
| `networking` | `ServerConnect`, `ServerDisconnect`, `ServerReconnecting` | `0` | Connection state, counters, single warning |

Non-SDK listener: `chat-retention` registers one passive `document` `click` **capture** listener in `init` and removes it in `onDispose`; it never stops/prepends the event. It restores an archived reply target before the game's reply-indicator handler runs.

Priority changes require source evidence from the game and inspected addons. v1.2 removes the old `memory` `ChatRoomSendChat` hook (priority 20): `ChatRoomLastMessage` is game-owned and is never trimmed, so there is no BCO hook around BCX's history writes at 0/5/10. `memory` owns only `ChatRoomLeave` (-100). The total is 14 hooks across all six modules.

## 7. Shared limits and data contracts

| Limit | Value | Meaning |
| --- | --- | --- |
| `CHAT_ACTIVE_MESSAGES` | 50 | Normal rendered message window |
| `CHAT_ARCHIVE_ENTRIES` | 300 | Lightweight retired-message records |
| `CHAT_SEARCH_RESULTS` | 50 | Maximum `BCO.searchChat` results |
| `CHAT_RESTORE_VISIBLE_MS` | 6000 | Lifetime of one temporary restored reply target |
| `RENDER_TEXT_CACHE_ENTRIES` | 256 | `fragmentText` cache bound |
| `RENDER_WRAP_SIZE_CACHE_ENTRIES` | 256 | `GetWrapTextSize` result-font cache bound |
| `NET_PENDING_CHAT_MAX` | 32 | Outgoing chat payloads tracked for echo confirmation |
| `NET_PENDING_CHAT_TTL_MS` | 30000 | Lazy expiry for pending entries that already carry an emitted `MsgId` |
| `DIAGNOSTIC_EVENTS` | 50 | Diagnostic ring buffer |
| `DIAGNOSTIC_KEYS` | 64 | Counter/state name cap |

**Chat record fields:** `msgId`, `className`, `sender`, `target`, `time`, `name`, `content`. Records never hold DOM references.

**Chat DOM invariants:**
- The 50-message active bound counts only **unprotected** messages outside collapsed sections. Messages inside any collapsed separator's section (`aria-expanded="false"` on `.chat-room-sep-collapse`, fallback `ChatRoomSep.IsCollapsed`) must not be retired, and collapsed separators must not be retired. Real nodes stay so uncollapse shows the same messages and keeps listeners. Protected messages do not consume the 50-message budget, so the log can exceed 50 messages while a section is collapsed; retention trims unprotected messages only, and after uncollapse later appends trim back to 50.
- Pure-log fast path (v1.2): when all direct children are normal unprotected messages, retention caches `{ count, first, last }` and verifies child count, first/last element identity, parent and owner on each append. If valid, pruning removes the oldest excess direct children directly without scanning every child. Any separator, wrapper, restored node, owner change, clear or mismatch falls back to the full child scan and invalidates the cache. Known residual risk: replacing a middle child while preserving the count and both first/last anchors is not detected by the anchors.
- Separator paths (v1.2): collapse controls are cached per separator in a `WeakMap` (the control's `aria-expanded` attribute is still read each append). Protected-only fast path: when the whole log is one collapsed separator followed only by its protected messages and the cached shape (separator identity/first position/collapsed state/direct child count/cached control) still matches, retention skips the child scan. Any shape change or new separator invalidates it. Record extraction uses `getElementsByClassName` with the old selector queries as fallbacks; the chat log element is cached while same-id/same-document/connected.
- Archive (v1.2): retired records are stored in a fixed-size ring buffer (300 slots), so append and oldest-eviction are O(1) instead of shifting the array. Order and newest-matching duplicate-id semantics are unchanged; search scans the ring newest-first without copies.
- Orphan separators retire only when directly above a retiring message, non-collapsed, not the active separator, and no protected section remains under them.
- Restored reply nodes (`bco-restored-message`, `data-bco-restored="true"`) are temporary UI: at most one, excluded from message counting/pruning/archive insertion, removed on the next append, clear, timeout (6 s, cleared on removal/dispose) or dispose. They are inserted as first element child and delegated to the base scroll.
- Materialised archive nodes are detached lightweight elements built without `innerHTML`; they copy class names (including addon classes), data attributes, name and content with `msgid`. Never keep them in the archive or count them as active.
- Messages older than 50 active + 300 archived records return the game's normal missing-message behaviour.

**Memory:** BCO does not mutate game state. `ChatRoomLastMessage` / `ChatRoomLastMessageIndex` are game-owned and **never** trimmed, clamped or reordered (v1.1's 200-entry trim broke R135 auto-punish items that use its growing length as a speech counter). `CharacterDeleteAllOnline()` stays game-owned. Memo-cache clearing after `ChatRoomLeave` only calls `clearCache()` on `DrawingGetTextSize`, `RectFitIntoRect`, `ExtendedItemRequirementCheckMessageMemo` when they exist as functions with a function `clearCache` and `win.ChatRoomData == null`; also on dispose. Never touch image, audio or character caches. No other game cleanup was added in v1.2 because no other source-verified safe target exists.

**Runtime:** read `ServerSendRateLimitQueue` read-only (window array or lexical `const` fallback). Skip base only when it is an array with `length === 0`; otherwise call `next(args)` once. Never modify throttle timestamps, queue, limits or ordering.

**Networking:** observation only. Pending entries hold payload references in a FIFO list capped at 32. Entries that already carry an emitted `MsgId` expire lazily after `NET_PENDING_CHAT_TTL_MS` (30 000 ms) on the next observation (send, echo, disconnect/at-risk read or `getStats`); no timer is created. Expiry/eviction increments `net.chat.unconfirmed` and records one bounded event. Entries without a `MsgId` may still wait in the game's rate-limit queue and are **never** expired by TTL (only by the 32-entry FIFO bound). Tracked sends are Chat, Emote and self-Whisper (`Whisper` with `Target === Player.MemberNumber`); R135 displays whispers to other members locally and the server does not echo them back, so those are not tracked. Only the player's own echoed chat/emote/self-whisper message with a dictionary `MsgId` confirms a pending entry (matched before stale entries are expired); a same-object local display copy is ignored. Disconnect warning fires once per disconnect with queued/pending counts; pending entries are left in place (no resend, retry, drop or reorder). Missing `ChatRoomMessage` target disables echo tracking. `send-monitor` reads the pre-send queue only while a rate-limit episode is saturated. No per-message console output.

**Diagnostics:** counters and state keys stay under 64, events under 50. One startup info line per load; warnings only for actionable conditions (missing SDK, duplicate load, disconnect).

## 8. Testing requirements

- Add unit tests for every logic change in the owning `tests/<area>/` folder. Use fake `ctx`/`window`; no `src/core` imports in unit tests.
- Integration tests live in `tests/integration/bco.integration.test.js` and `tests/integration/v12.integration.test.js` and use the R135-faithful simulator in `tests/helpers/bc-chat-sim.js`. The simulator models lexical `MainCanvas`/memo caches, separators, reply handlers, dictionary `MsgId` echoes, `fragmentText`, `GetWrapTextSize` (with base-call counter), `ChatRoomScrollHistory` and queue pumps, and BCX-style history hooks. Memory tests include `tests/memory/history-owned.test.js` (no trim) and `tests/memory/long-session.test.js` (accelerated bounds). Keep the simulator faithful to inspected R135/CRABS/BCX source; do not simplify it just to pass.
- Cover required areas: message ordering, whispers/emotes/system messages, formatting, autoscroll/manual scroll, replies, archived lookup/navigation, collapsed separators/counters/uncollapse, search, PageUp/PageDown, preservation of the full game-owned `ChatRoomLastMessage` history past 200 entries (including auto-punish-style length checks), room transitions/leave conditions, addon hook coexistence, pure-log fast path and invalidation, archive ring behaviour, missing targets/SDK/duplicate load, module failure isolation, dispose cleanup, lazy echo TTL and no extra network traffic, wrap/GetWrapTextSize cache invalidation and font equality, idle pump skip vs non-empty pump.
- Never weaken assertions or skip tests to make a build pass. Fix the cause.
- Run `npm run check` (build + full Vitest suite + `verify-dist`). For a focused change, run the affected test file first, then `npm run check` before release.
- Live smoke test (manual/optional, evidence note at `benchmarks/live-smoke.md`): inject the built `dist/bco.user.js` into the live R135 page in headless Chrome (not logged in) via CDP after page load; verify 6/6 modules, 14 SDK hooks (including `GetWrapTextSize`, without `ChatRoomSendChat`), 0 direct patches, one startup line, no console errors/SDK warnings, and observable stats (`runtime.idlePumpsSkipped` rises while idle; `fragmentText` cache hits on a repeated identical call; `GetWrapTextSize` cache hits on a repeated identical call with the same final font). Record it as a **startup smoke test only**, not live gameplay.

## 9. Benchmarks and measurement rules

- Reproduce with the same build and environment; compare only within the same run.
- `npm run benchmark:browser` → `benchmarks/browser-results.md` (headless Chromium layout proxy; layout engine only, excludes BCO script time and the game). Run this **first**.
- `node --expose-gc scripts/benchmark.mjs` → `benchmarks/results.md` (JSDOM append, lookup, DOM node counts, optional heap delta).
- `node --expose-gc scripts/benchmark-v12.mjs` → `benchmarks/v1.2-report.md` (17 required sections; embeds the current `browser-results.md` and, when present, `benchmarks/live-smoke.md`). Run it **last**, after the final build, browser results and live-smoke note. It refuses/annotates a wrong artifact with a DRAFT warning; no warning may remain in the release report.
- `benchmarks/v1.1-report.md` is the historical v1.1 report. `scripts/benchmark-v11.mjs` still works for history; it needs the v1.1 dist if v1.1 numbers are ever regenerated.
- Re-run `benchmark-v12.mjs` after the final build so artifact size/hash, integrity checks and numbers match `dist/bco.user.js`.
- Clearly separate: static source analysis, unit tests, JSDOM simulation, headless browser layout proxy, live startup smoke test, live logged-in gameplay, real addon installs. Never present a synthetic result as live FPS or live memory.
- Report unfavourable results: JSDOM append script time is slower than unbounded append at small/medium sizes and close at 5000 messages; collapsed sections retain DOM by design; room-transition simulation is slower in JSDOM; no live frame-time/heap profile exists. Do not delete unfavourable results. Do not invent an overall speed percentage.

## 10. Compatibility contract

- Use only the game's `window.bcModSdk` v1.2.0. Missing SDK: one warning, `BCO.status === 'skipped'`, no throw. Duplicate load: one warning, no second registration, return `null`. `dispose()` unloads the mod, clears hooks and state and clears `__BCO_LOADED__`.
- Verified R135 facts and CRABS/BCX facts are in `docs/INTEGRATION-CONTRACT.md`; update that file when new source facts are established.
- CRABS keeps no chat store; it relies on rendered message elements/display-time divs and hooks `ChatRoomMessageDisplay` (10, 15), `ChatRoomAppendChat` (10000), `ChatRoomMessage` (10), `ServerSend` (10), `ChatRoomSendChat` (10), `ChatRoomLeave` (10). BCO must not retire a message before display-time consumers finish; BCO retires at `ChatRoomAppendChat -10000` (inner, before base append), while CRABS's Append hook at `10000` is outer and runs before BCO.
- BCX hooks `ChatRoomMessage` (1, 4, 5, 9, 10), `ServerSend` (0, 1, 5), `ChatRoomClearAllElements` (0, 1, 3), writes `ChatRoomLastMessage` at 0/5/10; BCO v1.2 has no `ChatRoomSendChat` hook and never trims history, so those writes are preserved.
- Neither inspected addon hooks BCO-changed reply helpers, `fragmentText`, `GetWrapTextSize` or `ServerSendQueueProcess`.
- Real CRABS/BCX/BCTweaks installations and Violentmonkey install are not part of automated tests. State that clearly in reports.

## 11. Build and release procedure

1. Update `src/shared/constants.js` (`BCO_VERSION`) and `package.json` + `package-lock.json` together (for example `npm version 1.2.0 --no-git-tag-version`).
2. Update permanent docs: `README.md`, `QUICKSTART.md`, `AGENTS.md`, `ARCHITECTURE-MAP.md`, `docs/INTEGRATION-CONTRACT.md`, `docs/V12-CONTRACT.md` status and `benchmarks/methodology.md`.
3. Run `npm run check`; fix failures.
4. Regenerate benchmarks on the final code in this order: `npm run benchmark:browser`, `node --expose-gc scripts/benchmark.mjs`, then `node --expose-gc scripts/benchmark-v12.mjs` (after recording the live R135 startup smoke in `benchmarks/live-smoke.md`, if run).
5. After file changes are complete, run the single read-only audit (`freebuff-auditor`), fix worthwhile findings and re-run affected checks/benchmarks.
6. Inspect `git status` and the full `git diff`: no accidental files, temp files, secrets, debug leftovers or generated junk. Confirm `dist/bco.user.js` is included, versions agree, and docs match implementation.
7. Commit with a descriptive message; fetch and reconcile safely if remote moved. **Never force-push or reset shared history.**
8. Push `main`, then run `node scripts/verify-dist.mjs --remote` and confirm local `dist/bco.user.js` bytes/hash equal the remote raw artifact. Do not claim the URL is updated before this passes.
9. Report results honestly with every required section (changed areas, improvements with bottleneck/implementation/measurement/verification, compromises/limitations, real numbers, compatibility separated as simulated vs real, release details, future opportunities).

## 12. Adding a future optimisation module

1. Establish a verified bottleneck in current R135 source (and inspected addon source if relevant) before coding.
2. Choose an existing area or a new `src/optimisations/<area>/` folder. Check hook ownership: never duplicate an owned target.
3. Create a small module object (`id`, `init`, optional `dispose`, `getStats`, `publicApi`) using limits from `src/shared/constants.js`.
4. Export an array from the area's `index.js`; wire it into `src/entry/userscript.js` in a deliberate order.
5. Add unit tests with fake `ctx` and simulator/integration tests for game interactions. Add a simulator feature only when it matches verified R135 source.
6. Add a benchmark workload only if it measures a real cost and label it as simulation/proxy.
7. Update `AGENTS.md`, `ARCHITECTURE-MAP.md`, the integration contract, README limitations and benchmark report.
8. Run `npm run check` and the benchmark scripts; then follow the release procedure.

## 13. Known limitations (v1.2.0)

- Browser Ctrl+F only searches active DOM (plus protected collapsed messages and one temporary restored node). `BCO.searchChat` covers up to 50 active + 300 archived records; older messages are gone by design.
- Collapsed sections keep real DOM nodes and do not consume the 50-message active window, so the DOM can exceed 50 messages while collapsed.
- Pure-log fast path residual risk: replacing a middle child while keeping the same child count and the same first/last anchors is not detected by the anchor check; separators, wrappers, restored nodes and count/anchor changes do trigger a full scan.
- Archived lookups return lightweight elements without original markup/listeners; restored reply targets are temporary plain-text nodes.
- `ChatRoomLastMessage` is intentionally unbounded again (game-owned; R135 auto-punish items rely on its length growing). It grows by one string per sent input for the session.
- Random voids are not fixed; networking is diagnostics only with a 32-entry pending bound, lazy 30 s TTL expiry for entries with an emitted `MsgId` (queued entries without `MsgId` never expire by TTL) and no resend. Whispers to other members are not echo-tracked because R135 displays them locally.
- `GetWrapTextSize` caching applies only to `MaxLine` call sites (for example ClubCard/padlock/item hints and dialogs), not per-message chat rendering. Its output font is verified equal to the base in tests and the synthetic workload; no live visual regression session was run.
- Memo-cache cleanup is verified by source and simulated counters, not live heap profiling.
- Long-session evidence is an accelerated JSDOM simulation (12 room cycles), not a real-time 15 min / 30 min / 1 h / 3 h / 6 h session.
- No live logged-in gameplay, real CRABS/BCX/BCTweaks install or automatic Violentmonkey install test; the live R135 startup smoke test (not logged in) confirmed 6/6 modules, 14 hooks, idle-pump skipping, a `fragmentText` cache hit and a `GetWrapTextSize` cache hit with equal final font only. JSDOM append script time is still above unbounded append at 50–1000 messages and close at 5000; browser results are a layout proxy.

## 14. Agent swarm workflow

- Six specialists run concurrently: Chat, Rendering, Runtime, Memory, Networking, Verification. They communicate integration needs to the lead; each edits only its owned files.
- The lead sets shared interfaces (`docs/INTEGRATION-CONTRACT.md`, `src/core`, `src/shared`) first, reviews all agent output, integrates cross-module wiring, fixes defects found in review/smoke tests and owns the release.
- Verification challenges results independently (baseline, regressions, compatibility gaps) and does not edit production source.
- After file changes finish, run one audit; fix worthwhile findings and verify them. Keep the release factual: if it was not measured or observed, say so.
