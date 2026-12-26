# BCO Integration Contract

This file is the working contract between the six agents and the lead integrator.
It describes the module API that every BCO optimisation module must follow.
It is a permanent engineering reference; update it if the contract changes.

## Project facts

- Project root: `C:\Users\mantr\Projects\BCO` (ESM JavaScript, no TypeScript).
- Runtime target: Bondage Club R135 (live) and R136Alpha1 (master source), in the browser.
- Bondage Club ships the official Mod SDK v1.2.0 as `window.bcModSdk` (`Scripts/lib/bcmodsdk.min.js`).
  BCO uses that SDK and does **not** bundle another SDK copy.
- Production artifact: `dist/bco.user.js` (built by `scripts/build.mjs`, owned by the lead).
- Test runner: Vitest (`npx vitest run tests/<folder>`), jsdom environment.
- Dependencies: none at runtime. Dev dependencies: esbuild, vitest, jsdom only.
- Do not edit files you do not own (`package.json`, `vitest.config.mjs`,
  `src/shared/constants.js`, `tests/vendor/*`, `scripts/build.mjs`, docs) or files owned by
  another agent. Do not run `npm install`, `git commit`, or `git push`.
- Do not use `eval`, do not set `innerHTML` from BCO code, and do not write to the game's
  data structures unless the module contract explicitly says so.

## Module shape

Every optimisation module is a plain object:

```js
export const exampleModule = {
  id: 'unique-kebab-id',     // must be unique across BCO
  init(ctx) { /* register hooks, return anything */ },
  dispose() { /* optional: release non-hook resources */ },
  getStats() { return { /* cheap snapshot, no DOM scans beyond a bounded chat log */ }; },
};
```

`init(ctx)` must not throw. If a required game function is missing, register what is
available and keep going. Each folder exports an array of modules from `index.js`:

- `src/optimisations/chat/index.js` -> `chatModules`
- `src/optimisations/memory/index.js` -> `memoryModules`
- `src/optimisations/rendering/index.js` -> `renderingModules`
- `src/optimisations/networking/index.js` -> `networkingModules`

The lead's entry file imports these arrays and calls `startBco({ modules: [...] })`.

## Module context (`ctx`)

The core registry creates one context per module:

```js
ctx = {
  win,                        // game page window
  api,                        // ModSDK mod API (frozen)
  hook(target, priority, callback), // returns boolean; tracks hooks for dispose
  onDispose(fn),              // optional cleanup callback for this module
  diagnostics: {
    info(message),            // console.info('[BCO] ' + message)
    warn(message),            // console.warn('[BCO] ' + message) + event
    error(message, error),    // console.error('[BCO] ' + message, error) + event
    counter(name, delta = 1), // bounded named counter
    note(name, value),        // bounded named state value
    event(message),           // bounded ring buffer, no console output
  },
  now(),                      // injected clock from startBco's `now` option (default Date.now())
}
```

`ctx.hook` wraps the module callback with error isolation:

- The target must already exist as a function on `win` (dotted paths allowed).
  If it is missing or not a function, the hook is skipped, `hooks.skipped` is counted,
  and one concise info line is written. Never call `api.hookFunction` for a missing target.
- Callback signature is `(args, next) => result` with the original `this` preserved.
  Hooks are registered through `api.hookFunction` only; never use `patchFunction`.
- If the callback throws, the error is reported once, that hook is disabled for the rest
  of the session, and the base game call still runs (or its result is returned if `next`
  was already called). Base-game errors are rethrown unchanged.
- `ctx.hook` returns `true` when the hook was registered, `false` when it was skipped.

Unit tests for optimisation modules must not import core files. Use a minimal fake ctx:

```js
const hooks = {};
const ctx = {
  win,
  hook(target, priority, callback) { hooks[target] = { priority, callback }; return true; },
  onDispose() {},
  diagnostics: { info() {}, warn() {}, error() {}, counter() {}, note() {}, event() {} },
  now: () => 0,
};
```

## Core API (owner: Agent 1)

- `src/core/sdk.js`
  - `getGameSdk(win)` -> SDK object or `null` (requires `registerMod` function and `apiVersion === 1`).
  - `registerBcoMod(sdk, info)` -> `{ ok: true, api }` or `{ ok: false, reason }`.
    Duplicate mod name -> `reason: 'duplicate'` (check `sdk.getModsInfo()` first).
    Never pass `allowReplace`. Never alert.
- `src/core/diagnostics.js`
  - `createDiagnostics({ logger, now, maxEvents, maxKeys })` -> diagnostics API above plus
    `snapshot()` -> `{ counters: {...}, state: {...}, events: [...] }` (copies, bounded).
- `src/core/hooks.js`
  - `isFunctionPath(win, target)` -> boolean.
  - `createHookManager({ win, api, diagnostics })` -> `{ hook(target, priority, callback, moduleId), removeModule(moduleId), removeAll(), size() }`.
- `src/core/registry.js`
  - `createRegistry({ win, api, diagnostics, hookManager, now })` ->
    `{ register(module), initAll(), disposeAll(), list() }`.
    `list()` returns `[{ id, status, stats }]`; `stats` is `module.getStats()` or `null`.
    One failing module must never stop the others.
- `src/core/lifecycle.js`
  - `isGameReady(win)` -> `typeof win.ChatRoomAppendChat === 'function' && typeof win.ChatRoomMessageDisplay === 'function'`.
  - `waitForGame(win, { timeoutMs = 15000, intervalMs = 250 } = {})` -> `Promise<boolean>`.
    Immediate check, then `DOMContentLoaded`/`load` listeners plus a bounded retry timer.
    Always cleans up listeners and timers. Never polls forever and never rejects.
- `src/core/bootstrap.js`
  - `startBco(options = {})` -> `Promise<controller>`; never rejects.
    Options: `{ win = window, modules = [], logger = console, now = Date.now, readyTimeoutMs = 15000, readyIntervalMs = 250 }`.
    Flow: duplicate guard (`win.__BCO_LOADED__`) -> resolve SDK -> wait for game ->
    create diagnostics/hook manager/registry -> register mod with
    `{ name: 'BCO', fullName: 'Bondage Club Optimised', version: BCO_VERSION, repository: BCO_REPOSITORY }`
    -> register and init modules -> expose `win.BCO` -> one info line.
  - `win.BCO = Object.freeze({ version, status, dispose, getDiagnostics })`.
    `status` is `'active' | 'skipped' | 'failed'`.
    `getDiagnostics()` returns
    `{ version, status, modules: [{ id, status, stats }], diagnostics: { counters, state, events } }`.
  - Missing SDK: warn once, expose `win.BCO` with `status: 'skipped'`, return without throwing.
  - Duplicate load: warn once, do not register a second mod, return `null`.
  - `controller.dispose()`: dispose modules, call `api.unload()`, clear `win.__BCO_LOADED__`.

## Bondage Club facts (source verified)

- Game version in live R135: `GameVersion = "R135"`. Master source is `R136Alpha1`.
- SDK embedded in game: v1.2.0, `apiVersion === 1`.
- Chat flow: `ChatRoomMessage(data)` -> pre handlers -> extractors -> post handlers ->
  built-in handler at priority 500 calls `ChatRoomMessageDisplay(data, msg, sender, metadata)`
  -> builds message div -> `ChatRoomAppendChat(div)`.
- `ChatRoomAppendChat(div)` appends `div` to `#TextAreaChatLog` and never removes old entries.
  It prepends a `.chat-room-metadata` element if missing, reads
  `ElementIsScrolledToEnd("TextAreaChatLog")`, appends, and calls `ElementScrollToEnd` if
  the player sent the message or the log was at the end.
- Room separators are direct children of `#TextAreaChatLog`:
  `.ChatMessage.chat-room-sep`. They are not dialogue messages. `ChatRoomSep.ActiveElem`
  points to the active separator (`window.ChatRoomSep`).
- Collapsed separators: `ChatRoomSep.Collapse(roomSep)` sets `hidden` on every following
  sibling up to the next separator. While the active separator is collapsed,
  `ChatRoomAppendChat` hides new non-player messages (`hidden` attribute) and increments
  `button.dataset.messages` on `.chat-room-sep-header`; a player message uncollapses it.
  Hidden messages remain `.ChatMessage` children of `#TextAreaChatLog`.
- Message IDs: `msgid` attribute on a `.chat-room-message-content` element inside the message div.
- Reply lookup is DOM-based: `ChatRoomMessageGetById(id)` runs
  `chatLog.querySelector('[msgid="..."]')?.parentElement ?? null`.
  `ChatRoomMessageGetReplyName`, `ChatRoomMessageGetReplyContent`, `ChatRoomMessageGetType`,
  `ChatRoomMessageSetReply`, and `ChatRoomMessageDisplay` all use `GetById`.
- The `#chat-room-reply-indicator-text` click handler queries
  `#TextAreaChatLog [msgid="..."]` directly instead of `ChatRoomMessageGetById`; if the
  target is not rendered it returns without scrolling. `ChatRoomMessageSetReply` uses
  `ChatRoomMessageGetById`, so an archived target can still be set as a reply.
- `ChatRoomScrollToReplyID(msg)` calls `msg.scrollIntoView(...)` and then subtracts the
  separator height from the chat log scroll position.
- `ChatRoomClearAllElements()` removes `#chat-room-wrapper` only when
  `Player.ChatSettings.PreserveChat` is false; otherwise it hides it.
- `ChatRoomLeave(clearCharacters = false)` resets room state, calls `ChatRoomClearAllElements()`,
  and only calls `CharacterDeleteAllOnline()` when `clearCharacters` is true. Normal room
  exits use `ChatRoomLeave()` with no argument, so `Online-*` characters stay in the global
  `Character` array until a hard exit or page reload.
- `CharacterDeleteAllOnline()` is a base game function (R135 and master) that deletes every
  `Character` whose `AccountName` starts with `"Online-"`.
- `ChatRoomLastMessage` (`var`, on `window`) stores every sent chat input for PageUp/PageDown
  recall and is never trimmed. `ChatRoomLastMessageIndex` points at the current position.
- Chat input: `ChatRoomChatInputChangeHandler` runs on every `input` event. It updates the
  length label, sets `this.style.height = "100%"`, reads `this.scrollHeight` (forced layout),
  writes the height, reads `this.clientHeight`, and calls `ChatRoomInputResize(this)` when the
  height changed.
- Networking: `ServerSend(Message, ...args)` pushes `{ Message, args }` onto
  `ServerSendRateLimitQueue` (a top-level `const`, not a window property) and calls
  `ServerSendQueueProcess()`. The queue is pumped every game frame. Limits:
  `ServerSendRateLimit = 14` messages per `ServerSendRateLimitInterval = 1200` ms.
  `ChatRoomChat` messages get a `MsgId` dictionary entry when they are actually emitted.
  `ServerConnect`, `ServerDisconnect(data, close)`, `ServerReconnecting` are top-level functions.
  There is no client acknowledgement for chat delivery; the server echo is the confirmation.
- Memory: `DrawImageCache` and `GLDrawImageCache` are BC `ImageCache` instances. BC purges
  them from `TimerProcess` every hour (`ImageCachePurgeDelay`) and removes images unused for
  30 minutes. CRABS also prunes legacy caches on room transitions. BCO must not clear these
  caches or duplicate that pruning.

## CRABS compatibility facts (source: sin-1337/CRABS 3.1.0.11)

- Hooks `ChatRoomMessageDisplay` at priority 10: calls `next(args)` and then post-processes
  the returned new message div (mention highlights, inline colours, browser notifications,
  scroll-to-end via `setTimeout(0)` when it was at the bottom).
- Hooks `ChatRoomMessageDisplay` at priority 15 (music module): reads
  `#TextAreaChatLog.lastElementChild` after `next(args)`.
- Hooks `ChatRoomMessage` at priority 10 to mark roster dirty on `Action`/`Server` messages.
- Hooks `ChatRoomAppendChat` at priority 10000 (pre): optional beep filter, then `next(args)`.
- Adds `document` `mouseover`/`mouseout` listeners that use `target.closest(".ChatMessage")`
  and `.ChatMessageName` for font normalisation and roster hover highlighting.
- Hooks `ChatRoomSendChat`, `ChatRoomSendLocal`, `ServerSend` (priority 10, marks roster dirty
  for `AccountUpdate`/`ChatRoomChat`), `ChatRoomLeave` (music, priority 10), `ChatRoomRun`,
  `ChatRoomSync`, `ChatRoomUpdateDisplay`, `CommonSetScreen`.
- CRABS keeps no chat message store. Its roster history is a bounded list of departed room
  occupants in `sessionStorage`, not chat messages. Its chat features rely on rendered
  message elements and the new message div at display time.
- CRABS wraps every hook in its own crash guard (`safeHook`).

## BCX compatibility facts (source: Jomshir98/bondage-club-extended)

- Uses the same ModSDK (`registerMod` name `"BCX"`) and hooks `ChatRoomMessage` (priorities
  1, 4, 5, 9, 10), `ChatRoomCreateElement` (0), `ChatRoomSendChat` (0), `ChatRoomSync` (0, 4),
  `ServerSend` (0, 1, 5) and others. BCX does not hook `ChatRoomAppendChat` or
  `ChatRoomMessageDisplay`.

## Hard rules for every module

1. Preserve gameplay. Never remove a message from a shared data structure, never mutate a
   message object, never change send order, never retry or duplicate network sends.
2. Event-driven only: no permanent intervals, polling loops, or always-on rAF loops.
3. Every long-lived structure must be bounded by a constant from `src/shared/constants.js`.
4. Keep hot paths small: no per-message console output, no per-message JSON serialisation,
   no full-DOM queries when a bounded direct-child scan is enough.
5. Wrap risky internal work so a BCO failure cannot prevent the base game call.
   If the base game call throws, let the error propagate unchanged.
6. Report only real evidence in tests. Use fake ctx and simulated game functions for unit
   tests; the separate integration agent owns the built-userscript tests.
