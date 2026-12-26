# BCO v1.1 working contract (lead-owned, implemented in 1.1.0)

**Status:** implemented in v1.1.0. This file remains as the design record for the specialist
phase; the current contract is `docs/INTEGRATION-CONTRACT.md` and the current architecture is
`ARCHITECTURE-MAP.md`. Post-design lead fixes from integration/review/smoke testing:

- `rendering-text` font lookup accepts the window `MainCanvas` or the lexical `MainCanvas` only
  when `.font` is a non-empty string. Live R135 has both a window object (canvas element, no
  `.font`) and the lexical drawing context; the first smoke test exposed the bypass and it was
  fixed.
- Collapsed-section steady-state fast path added to retention after the collapsed benchmark
  showed per-append protection scanning cost when no section is collapsed.
- Echo tracker ignores the game's local whisper display copy (`pending.data === sourceData`) so
  it cannot be counted as the server echo.
- Core formatting and `getPublicApi()` implemented and tested in core/integration suites.
- Post-audit fixes: the 50-message active bound now applies only to unprotected messages so collapsed-section messages cannot cause active-room messages to be archived (with a >50-protected + new-room regression test); non-self whispers (displayed locally by R135, not echoed) are excluded from echo pending tracking; the central hook registry gained `HOOK_POLICIES`, duplicate-target/owner enforcement and `describe()` metadata; the read-only send-queue reader is shared in `src/shared/server-queue.js`; the benchmark report generator quotes browser results and states the v1.1 smoke test accurately.

This file is the shared design for the v1.1 specialists. Read it with `docs/INTEGRATION-CONTRACT.md`
and `AGENTS.md`. The lead owns this file, `src/core/*`, `src/entry/*`, `src/shared/constants.js`,
`package.json`, root docs and `scripts/build.mjs` / `scripts/verify-dist.mjs`.

R135 source used for all facts below is extracted at `/tmp/bco-r135/src/` (read-only research copy).
CRABS 3.1.0.11 source is at `/tmp/crabs-src/`; BCX master source is at `/tmp/bcx-src/`.

## Release

- Version `1.1.0` (`package.json`, `src/shared/constants.js` already bumped).
- New `BCO_LIMITS`: `CHAT_ACTIVE_MESSAGES: 50`, `CHAT_ARCHIVE_ENTRIES: 300`,
  `CHAT_SEARCH_RESULTS: 50`, `CHAT_RESTORE_VISIBLE_MS: 6000`, `SENT_MESSAGE_HISTORY: 200`,
  `RENDER_TEXT_CACHE_ENTRIES: 256`, `NET_PENDING_CHAT_MAX: 32`, `DIAGNOSTIC_EVENTS: 50`,
  `DIAGNOSTIC_KEYS: 64`.
- Production module list after lead integration (6 modules, this order):
  `chat-retention`, `memory`, `rendering`, `rendering-text`, `runtime`, `networking`.
- One owner per file area. Do not edit another area. Never edit `dist/bco.user.js`; run
  `npm run build` if you need to test the bundle, but expect other agents to be editing source.
- Unit tests: each module area writes unit tests with a fake `ctx` in its own `tests/<area>/`
  folder, no imports from `src/core`. Integration simulator and integration tests are owned by
  the Verification agent.

## Core: module public API (lead implemented)

A module object may now have `publicApi: { functionName: fn }`. The registry merges these from
active modules only, first name wins. Bootstrap exposes them on the frozen `window.BCO` handle,
skipping reserved names (`version`, `status`, `dispose`, `getDiagnostics`) and invalid names.
Chat registers `publicApi: { searchChat }`.

## 1. Chat (`src/optimisations/chat/`, id `chat-retention`)

Files: `archive.js`, `retention.js`, `index.js` (chat owner may add `record.js` if useful).
Keep the existing hook targets and priorities: `ChatRoomAppendChat` -10000,
`ChatRoomMessageGetById` 0, `ChatRoomScrollToReplyID` 0, `ChatRoomClearAllElements` 0.

### 1a. Lightweight message records instead of detached DOM elements

- At retirement, read a plain record from the original element and store the record only, then
  detach the element. Do not keep element references in the archive.
- Record fields: `msgId` (string|null), `className` (copy of `el.className` string so addon classes
  such as CRABS highlight flags survive on materialised nodes), `sender` (`data-sender` or null),
  `target` (`data-target` or null), `time` (`data-time` or null), `name` (last `.ChatMessageName`
  textContent or null), `content` (last `.chat-room-message-content` textContent or null).
- `createMessageArchive({ limit })`: FIFO records bounded by `limit`; `get(msgId)` returns the
  record (not an element); `put(record)`; `hasRecord`/`size`/`evicted`/`limit`/`clear`; a bounded
  read-only newest-first scan helper for search is useful. Duplicate msgId mapping keeps the newest
  record and eviction deletes the id map only when it points at the evicted record.
- `ChatRoomMessageGetById` hook: base lookup first; if null, find record and return a freshly
  **materialised lightweight element** (detached): `div` with `record.className` (ensure
  `ChatMessage` present if original had it), `data-sender`/`data-target`/`data-time` attributes when
  present, a `.ChatMessageName` node with `record.name`, and a `.chat-room-message-content` node
  with `msgid` attribute and `record.content` as `textContent`. This keeps `ChatRoomMessageGetReplyName`,
  `ChatRoomMessageGetReplyContent`, `ChatRoomMessageGetType`, `ChatRoomMessageSetReply` and reply
  previews working, including whisper `data-sender`/`data-target` handling. Never use `innerHTML`.
- Track materialised nodes in a `WeakSet` owned by the retention controller (`isArchivedNode(el)`).
- Counters/state: keep existing `chat.appended`, `chat.retired`, `chat.separatorsRetired`,
  `chat.archiveEvicted`, `chat.archiveSize`; add `chat.restored`, `chat.searchCalls` if useful.

### 1b. Collapsed room separators (R135 facts)

- R135 `ChatRoomSep.IsCollapsed(sep)` checks `.chat-room-sep-collapse[aria-expanded="false"]` inside
  the separator. `Collapse(sep)` sets `hidden` on every following sibling until the next separator.
  While `ChatRoomSep.ActiveElem` is collapsed, `ChatRoomAppendChat` hides new non-player messages and
  increments `.chat-room-sep-header.dataset.messages`; a player message uncollapses the active
  separator and clears the header count.
- Fix: retention must **not retire** hidden messages that belong to any collapsed separator's
  section (siblings after that separator until the next separator). Also do not retire a collapsed
  separator itself. Messages outside collapsed sections retire normally. Decide collapsed state from
  the DOM (`aria-expanded="false"` on `.chat-room-sep-collapse`) with fallback to
  `win.ChatRoomSep.IsCollapsed(sep)` when available. Do not edit `dataset.messages`, hidden flags,
  room boundaries or player message behaviour.
- When a collapsed section holds more than the active limit, the active DOM may exceed 50 by the
  protected messages (documented; keeping the real nodes is required so uncollapse shows the same
  messages and keeps their listeners). On a later append after uncollapse, retention trims back to
  the limit. Never rebuild messages.
- Orphan separator retirement keeps the existing rule (separator directly above a retiring
  message, no remaining message under it and not the active separator), but only for
  non-collapsed separators and never if protected messages or a collapsed section remain under it.

### 1c. Archived reply navigation

- The R135 reply indicator button (`#chat-room-reply-indicator-text`) click handler queries
  `#TextAreaChatLog [msgid="..."]` directly and returns if missing. Reply preview buttons inside
  messages call `ChatRoomScrollToReplyID(replyMessage)` with the element captured at display time.
- Add one passive document `click` **capture** listener registered in `init` and removed in
  `onDispose` (never stop/prevent the event). When the click target is inside
  `#chat-room-reply-indicator-text`, read the reply id via `win.ChatRoomMessageGetReplyId()` or
  `#InputChat.getAttribute('reply-id')`; if no active message is in the log and the id is in the
  archive, restore that record into the log before the game's own button handler runs.
- Restore helper: remove any previous restored node; build the lightweight element from the record
  with its original `className`, data attributes, name and content; add marker class
  `bco-restored-message` and attribute `data-bco-restored="true"`; insert it as the first element
  child of `#TextAreaChatLog`; scroll to it using the game's `ChatRoomScrollToReplyID` (connected
  target) or `scrollIntoView` fallback. The game's native button handler then finds it and does its
  own scroll + click dispatch. Keep at most **one** restored node. Remove it at the start of the
  next `pruneBeforeAppend`, on `ChatRoomClearAllElements` reset, on dispose, and with one bounded
  `win.setTimeout(..., BCO_LIMITS.CHAT_RESTORE_VISIBLE_MS)` timer that is cleared when removed or
  disposed (no interval, no loop). Count `chat.restored`.
- Restored nodes are not normal chat messages for retention: exclude `[data-bco-restored="true"]`
  from message counting, pruning, archive insertion and `activeRendered` stats. They are transient
  UI only.
- `ChatRoomScrollToReplyID` hook: if the target is an archived materialised node (`WeakSet`) or a
  disconnected node whose `msgid` belongs to a retained record, restore the record (one node) and
  delegate the scroll to the base function with the connected restored node
  (`return next([restoredNode])`); do not apply the base scroll to a detached node. Otherwise call
  `next(args)` unchanged. This makes clicks on reply preview buttons work for archived targets.
- If the message is no longer retained, do nothing special (the game's normal missing-message
  behaviour stays).

### 1d. Search API

- Module `publicApi: { searchChat }`. `searchChat(query, options = {})` is read-only, synchronous
  and bounded: returns `[]` for empty/non-string query. Options `{ limit = 20 }` clamped to 1..
  `BCO_LIMITS.CHAT_SEARCH_RESULTS`. Case-insensitive substring match on name or content. Search
  active rendered normal messages (not restored temp nodes) newest first, then archived records
  newest first, stopping at `limit`. Result entries:
  `{ msgId: string|null, name: string|null, content: string|null, time: string|null, archived: boolean }`.
  Never returns DOM nodes, never mutates chat, no console output. Count `chat.searchCalls`.
- Document in the module comments and report: browser Ctrl+F still only finds the active DOM;
  `BCO.searchChat` is the supported alternative and covers only retained messages (50 active + up
  to 300 archived). No custom UI.

## 2. Memory (`src/optimisations/memory/`, id `memory`)

- Sent-history cap: change `HISTORY_CAP_PRIORITY` from -100 to **20** so the trim runs after
  lower-priority addon hooks that write `ChatRoomLastMessage` (verified BCX source:
  `src/modules/commands.ts` priority 10 pushes command history and returns without calling `next`;
  `src/modules/speech.ts` priority 5 can splice the last entry; BCX chatroom priority 0). Base call
  still runs once via `next(args)`; base errors propagate; trim after `next` returns, even if an
  inner hook skipped the base (e.g. BCX command path). Keep limit 200 and index clamp. Add tests:
  BCX-style priority-10 push-without-next is trimmed; after-next mutation at lower priority is
  trimmed; PageUp/PageDown edge cases (empty history `[""]`, repeated messages, trimming while
  index is at the end, room changes leave recall working).
- Room leave cleanup: verify against R135 `ChatRoomLeave` (sets `ChatRoomData = null` before
  `ChatRoomClearAllElements`; calls `CharacterDeleteAllOnline()` only when `clearCharacters` true).
  Keep existing condition (`args[0] !== true`, `ChatRoomData == null`, function exists). Add
  tests for reconnect/room transition/hard-leave/leave-when-not-in-room.
- New bounded cleanup of the game's unbounded pure-computation memo caches: R135 `Common.js`
  `CommonMemoize` keeps a plain object that never evicts. `Scripts/Drawing.js` has
  `const DrawingGetTextSize = CommonMemoize(...)` and `const RectFitIntoRect = CommonMemoize(...)`;
  `Scripts/ExtendedItem.js` has `const ExtendedItemRequirementCheckMessageMemo = CommonMemoize(...)`.
  Each has `.clearCache()` added by `CommonMemoize`. These are top-level `const` global lexical
  bindings, not window properties; read them with safe `typeof NAME !== 'undefined'` guards inside
  try/catch (like `server-state.js` does for `ServerSendRateLimitQueue`). After a base
  `ChatRoomLeave` call, when `win.ChatRoomData == null`, call `.clearCache()` on each that is a
  function with a function `clearCache`; count `memory.memoCachesCleared`; never throw. This only
  drops recomputable text/geometry/requirement results; it never unloads images, audio, characters
  or addon state. Also clear on module dispose. Tests: fake lexical/window caches cleared on normal
  leave and hard leave only when room is gone, not cleared when room still present, missing/throw
  safe. Unit tests may attach the functions as window properties or via `new Function`/eval to
  cover the lexical lookup; explain the real-game binding in comments.
- Keep resource report read-only; add stats only if cheap and bounded (e.g. cache cleanup counts).
- No image-cache clearing, no character deletion by BCO, no mutation of shared objects beyond the
  documented `ChatRoomLastMessage` trim.

## 3. Rendering (`src/optimisations/rendering/`)

- Existing `rendering` module (id `rendering`, `ChatRoomChatInputChangeHandler` priority 0) stays.
- New file `text-wrap.js` exporting `createTextWrapCache`, `createRenderingTextModule`,
  `renderingTextModules` (module id `rendering-text`, `renderingModules` array now holds both
  modules). Lead wires the array; do not edit `src/entry`.
- Verified R135 fact: `DrawTextFit` already uses `DrawingGetTextSize`, which is memoised via
  `CommonMemoize` (Scripts/Drawing.js:1058-1115). Do not reimplement or wrap `DrawTextFit`.
- Verified R135 fact: `fragmentText(text, maxWidth)` (Scripts/Drawing.js:899-931) is a top-level
  function declaration (window property, hookable) called by `GetWrapTextSize` and `DrawTextWrap`
  for every wrapped text draw, repeatedly calling `MainCanvas.measureText`. Callers only read the
  returned array of lines.
- Implement a hook on `fragmentText` at priority 0. Preserve `this`, args, return value, base errors
  (call `next(args)` once; never swallow its errors). Cache key must include the current
  `MainCanvas.font` string, the text argument and the maxWidth argument so a font or size change
  can never return stale wrapping. On a hit, return a shallow copy (`cached.slice()`) so callers
  keep receiving a fresh array like the base function; on a miss call base, store a copy bounded
  by `BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES` (FIFO/oldest eviction; Map preserves insertion order),
  return the base result unchanged. Only cache when base returns an array and inputs are
  string/finite-ish; on any internal error call/return base result safely. Exclude the cache from
  stale state: key includes font; no timers, no observers, no polling. Clear the cache on dispose.
  Expose `getStats()` with `cacheSize`, `cacheLimit`, `hits`, `misses`, `hookRegistered` (or similar).
  Expose `clearCache()`. No visual change: same base output, same `MainCanvas.font` side effects.
- Unit tests with a fake ctx/win `MainCanvas` and fake base `fragmentText` counting calls: miss then
  hit (base called once, equal lines, fresh array copy), font change is a miss, width/text change
  is a miss, cache bound eviction, non-array result not cached, base error propagates, dispose
  clears, missing `MainCanvas`/font falls back to base, module object shape/id, missing hook target.
- Note for report: a live-game profile was not possible; evidence is source-verified repeated
  `measureText` work plus the unit/microbenchmark counts.

## 4. Runtime (`src/optimisations/runtime/`, new area, id `runtime`)

- Verified R135 fact: `ServerSendQueueProcess()` (Scripts/Server.js:392-420) is called on every
  animation frame from `GameRun` and `GameRunBackground` (Scripts/Game.js:187, 218) and after every
  `ServerSend`. Each call runs `ServerSendRateLimitTimes = ServerSendRateLimitTimes.filter(...)`,
  allocating a new array even when `ServerSendRateLimitQueue` is empty. With no queued messages
  the base call has no observable effect: the timestamp array is internal throttle bookkeeping and
  is filtered again on the next real send.
- New module id `runtime` hooks `ServerSendQueueProcess` at priority **-10000** (innermost, so all
  other addon hooks still wrap it and their code still runs). If the send queue is readable and has
  length 0, return `undefined` **without** calling `next` (skip the base call and its filter
  allocation). If the queue is non-empty, unknown/unreadable, or any internal check throws, call
  `next(args)` once and return its result (preserve `this` and base errors). Never modify the queue,
  limits, timestamps, args or ordering. Missing target: module stays clean and `ctx.hook` skips.
- Read the queue with a small own helper (do not import the networking module): prefer
  `win.ServerSendRateLimitQueue` when it is an array, else the safe global lexical lookup
  `typeof ServerSendRateLimitQueue !== 'undefined' && Array.isArray(ServerSendRateLimitQueue)`
  inside try/catch (R135 declares it top-level `const`).
- Counter `runtime.idlePumpsSkipped` (optional `runtime.basePumps`), stats `{ skipped, basePumps, hookRegistered }`.
  Dispose just resets local state; no timers/listeners. Unit tests: empty queue skips base; non-empty
  queue calls base once with same args/this and returns result; unreadable/throw queue delegates;
  base error propagates; dispose/missing target; lexical-binding lookup simulation if practical.
- Also record other candidate runtime work you investigated in your report but do not implement
  anything without evidence.

## 5. Networking (`src/optimisations/networking/`, id `networking`)

- Keep existing observation-only `ServerSend` (0), `ServerConnect` (0), `ServerDisconnect` (0),
  `ServerReconnecting` (0) behaviour and warnings. Never alter args, queue, limits, ordering, or
  send anything; base errors propagate; observation errors isolated.
- Verified R135 facts: `ServerSendQueueProcess` adds `{ Tag: "MsgId", MsgId: CommonGenerateUniqueID() }`
  to `data.Dictionary` only when a `ChatRoomChat` payload of type Chat/Emote/Whisper is emitted;
  incoming server messages carry the same `MsgId` dictionary entry and `ChatRoomMessage` extracts it
  into `metadata.MsgId`; chat has no client ack, the server echo is the only confirmation.
- Add **read-only echo confirmation tracking**:
  - Register one more hook: `ChatRoomMessage` priority 0 (read-only; must call `next(args)` once and
    return its result; do not mutate args/data; base errors propagate). If this hook is not
    registered (missing target), disable pending tracking so no false unconfirmed counts appear.
  - In the existing `ServerSend` hook after `next`: when `args[0] === 'ChatRoomChat'` and the payload
    type is Chat/Emote/Whisper, add a bounded pending entry `{ data, type, at }` (FIFO max
    `BCO_LIMITS.NET_PENDING_CHAT_MAX` = 32) holding the payload reference. If the payload
    dictionary already has a `Tag: "MsgId"` entry after `next`, the message was emitted immediately;
    otherwise it is rate-limit queued (count `net.chat.queued`). Evicting an oldest pending entry
    increments `net.chat.unconfirmed` and records one event (not a console warning per message).
  - In the `ChatRoomMessage` hook: observe after `next` succeeds (or read data before, update after).
    Only own messages (`data.Sender === Player.MemberNumber` where `Player` is readable) with a
    dictionary `{ Tag: 'MsgId', MsgId: string }` can confirm. Compare that MsgId with the current
    MsgId of each pending payload (its dictionary may have gained the MsgId when the game later
    emitted it from the queue). On a match, remove the entry, increment `net.chat.confirmed`. Never
    console-log per confirmation; events only for evictions/disconnects. Echoes for unknown MsgIds
    or other senders are ignored.
  - On `ServerDisconnect` (existing hook): keep the single existing warning, but include pending chat
    information: count pending entries (queue or in flight awaiting echo). If the queue had messages
    or pending chat entries exist, warn once with counts, e.g. "Connection lost while N outgoing
    message(s) were still queued and M chat message(s) were awaiting server confirmation. BCO does
    not resend them automatically." Existing tests look for /disconnect|connection|queued|pending/i
    and exactly one warning. Count `net.chat.atRisk` (or similar) for pending entries at disconnect
    and leave them in the pending list (they may still confirm after reconnect if the game flushes;
    no resend, no clearing on connect). On dispose clear pending references. State note
    `net.chat.pending` = current pending count; keep under the 64-key diagnostics cap.
  - Do not claim exactly-once delivery. Document explicitly that random voids are not fixed; BCO
    only tracks whether the game's own echo for an outbound chat message was seen and warns on
    disconnect; it never resends, retries, drops or reorders.
- Unit tests: outbound Chat recorded; immediate emit (dictionary gets MsgId) then own echo confirms;
  queued payload without MsgId later gets one and echo confirms; unrelated MsgId/other sender
  ignored; cap eviction counts unconfirmed; disconnect warning once includes pending; reconnect does
  not resend/clear wrongly; missing ChatRoomMessage target disables tracking; malformed dictionary
  safe; next called once, args unchanged, returns base result, base throws propagates; dispose
  releases. Update existing tests that assert hook sets/stats (e.g. `Object.keys(hooks)` and
  `module.getStats()`).

## 6. Verification (`tests/helpers`, `tests/integration`, `scripts/benchmark*.mjs`, `benchmarks/**`)

- Own `tests/helpers/bc-chat-sim.js`, `tests/integration/*`, `scripts/benchmark*.mjs`,
  `benchmarks/**`; do not edit src, core, constants, package or docs.
- Update the R135 simulation to model: separator collapse via
  `.chat-room-sep-collapse[aria-expanded]` + `hidden` siblings (R135 accurate), header
  `dataset.messages` counter, reply indicator click listener (query active log, return if missing,
  scroll + dispatch click), `#InputChat` reply-id helpers, reply preview button click handler,
  `ChatRoomMessage` echoing own messages with `Dictionary` MsgId, server emit adding MsgId,
  `fragmentText` + `MainCanvas` measureText counter, `ServerSendQueueProcess` base invocation
  counter, BCX-style command hook support.
- Extend/replace integration tests for v1.1: 6 modules active, startup line version 1.1.0, collapse
  protection + counters + uncollapse + prune after uncollapse, reply indicator navigation to
  archived message (one restored node, removed on next append, no DOM growth), reply preview click
  for archived target, search API (`BCO.searchChat`), archived synthetic record compatibility
  (CRABS class copy, whisper type/data-sender, SetReply), BCX-like history push cap, fragmentText
  cache (measureText calls drop, font change recomputes), runtime idle queue pump skip vs non-empty
  pump, echo confirmation counters/warning with zero extra traffic, missing functions/SDK/dup/dispose
  with 6 modules. Keep existing tests meaningful; update expectations that intentionally changed
  (lightweight archive records, module count, priority 20, networking stats).
- Add `scripts/benchmark-v11.mjs` (no new dependencies) and run it on the final build if available;
  write `benchmarks/v1.1-report.md` with the 10 required sections (environment/game version, browser
  and hardware, baseline results, BCO results, methodology, sample counts, medians/percentiles where
  available, limitations, regression findings, conclusions), clearly separating source analysis,
  unit tests, simulated workloads, headless browser proxy results, live smoke test and real-addon
  testing. Use real measured numbers only. Existing `scripts/benchmark.mjs` JSDOM chat benchmark
  should still work (update its archive stats expectation if needed) and `benchmark-browser.mjs`
  stays. If the build is not final during your run, state that clearly in the report and leave the
  script ready for the lead to rerun.
- Inspect actual CRABS/BCX sources at `/tmp/crabs-src` and `/tmp/bcx-src` and record concrete
  compatibility findings in your final message (hooks used, storage, history writes, any use of
  functions BCO changes). Distinguish simulations from real addon tests.
