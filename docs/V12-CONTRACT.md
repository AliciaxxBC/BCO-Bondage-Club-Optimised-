# BCO v1.2 working contract (lead-owned)

**Status:** implemented for version **1.2.0** (all six specialists complete, integrated by the lead). Read this with `docs/INTEGRATION-CONTRACT.md`,
`AGENTS.md` and `ARCHITECTURE-MAP.md`. The lead owns this file, `src/core/*`, `src/entry/*`,
`src/shared/*`, `package.json`, root docs, `scripts/build.mjs`, `scripts/verify-dist.mjs` and `dist/`.

## Mission

Refine the existing v1.1 implementation. Do not rewrite BCO. Remove BCO's own overhead, fix
functional regressions, reduce per-append/processing cost, improve long-session stability and keep
every existing behaviour: same game, same visuals, same chat/replies/order/scroll/separators,
same addon compatibility, no protocol changes, no settings UI, no runtime dependencies.

## Verified R135 facts and v1.1 defects (source: live R135 scripts, 2026-12-26)

Research copies (outside the repo): `/tmp/bco-r135/all/` (all 279 R135 scripts), `/tmp/crabs-src/`
(CRABS Stable), `/tmp/bcx-src/` (BCX master). Do not commit research copies.

1. **v1.1 history-cap regression (must fix).** `ChatRoomLastMessage` is not just PageUp/PageDown
   recall history. R135 uses the growing array length as a "player spoke" counter:
   `Scripts/Property.js` `PropertyAutoPunishDetectSpeech(Item, LastMessageLen)` returns false when
   `ChatRoomLastMessage.length === LastMessageLen` and reads `ChatRoomLastMessage[length - 1]`.
   Item scripts (`FuturisticPanelGag`, `CollarAutoShockUnit`, `FuturisticChastityBelt`,
   `FuturisticTrainingBelt`, `ObedienceBelt`, `PetSuitShockCollar`, `ForbiddenChastityBra`) compare
   `ChatRoomLastMessage.length != persistentData.LastMessageLen`. Trimming the array to 200 in BCO
   v1.1 stops the length from growing after 200 sends, so auto-punish items stop reacting to speech.
   **Decision:** remove the production history trim. Do not mutate `ChatRoomLastMessage` at all.
   Restore the game's unbounded recall history. The array holds one string per sent message, so
   its memory cost is small and the functional behaviour is required.
2. `ChatRoomMessageDisplay` builds each message div; `ChatRoomAppendChat(div)` appends and never
   removes. R135 message structure: `.ChatMessage` div with direct `.ChatMessageName` button,
   `.chat-room-message-content[msgid]` span (created by `ChatRoomMessageCreateReplyMessageElement`),
   `.chat-room-metadata`, and a menu wrapper; `LocalMessage` uses `innerHTML`.
3. `ChatRoomRun` (every frame) calls `ChatRoomMenuBuild`, `ChatRoomUpdateDisplay`,
   `ChatRoomCreateElement`, `ChatRoomStatusCheckExpiration`, etc. `ChatRoomCreateElement` mostly
   checks existing elements and returns early; do not rewrite game functions.
4. `ChatRoomMessageRunHandlers` filters and sorts `ChatRoomMessageHandlers` per message; handlers
   are a shared addon-extensible array. Do not replace this game logic just to cache a sort.
5. `GetWrapTextSize(Text, Width, MaxLine)` is called only from `DrawTextWrap` when `MaxLine` is
   provided. It changes `MainCanvas.font` (shrinks by 2px until the line count fits), calls
   `fragmentText`, and has no other side effect. `DrawTextWrap` restores the saved font afterwards.
6. `fragmentText` is already cached by v1.1; `DrawTextFit` already uses the memoised
   `DrawingGetTextSize`; do not duplicate either.
7. `CommonMemoize` caches in R135: `CommonGetFont`, `CommonGetFontName` (cleared by the game on
   every `CommonSetScreen`), `DrawingGetTextSize`, `RectFitIntoRect`,
   `ExtendedItemRequirementCheckMessageMemo`. Only the last three are BCO-cleared (after room leave
   with `ChatRoomData == null` and on dispose); that stays.
8. `ServerSendQueueProcess` is called every frame from `GameRun`/`GameRunBackground` and after every
   `ServerSend`; it filters `ServerSendRateLimitTimes` into a new array even when
   `ServerSendRateLimitQueue` is empty. The queue is a top-level `const` array (stable identity).
   v1.1 skipped the base call when empty; v1.2 may reduce the remaining hook overhead (cache the
   lexical array reference once resolved, bind diagnostics once, keep the same guard rules).
9. `ServerSendRateLimit = 14` per `ServerSendRateLimitInterval = 1200` ms (both `var` on window).
10. CRABS keeps no chat store and relies on rendered message elements; BCX writes
    `ChatRoomLastMessage` at priorities 5/10. Removing the history trim also removes a hook from
    every send. Update inspected-addon notes accordingly.

## Shared limits (`src/shared/constants.js`, lead-owned)

Existing limits stay (50 active, 300 archive records, 50 search results, 6000 ms restore, 256 wrap
cache entries, 32 pending echo entries, 50 diagnostic events, 64 diagnostic keys).
`SENT_MESSAGE_HISTORY` is removed together with the history cap. New in v1.2:

| Limit | Value | Meaning |
| --- | --- | --- |
| `NET_PENDING_CHAT_TTL_MS` | 30000 | Lazy expiry for pending chat entries (no timer; checked on send/echo/disconnect/stats). Entries with an emitted `MsgId` expire after TTL; entries without `MsgId` expire only when the readable game send queue no longer holds that exact payload (an unreadable queue keeps them conservatively). v1.7.1. |
| `RENDER_WRAP_SIZE_CACHE_ENTRIES` | 256 | Bound for the `GetWrapTextSize` result-font cache (implemented and verified against the base font output). |

Do not add a new limit without asking the lead (put it in the final report). Do not hard-code a
second copy of any limit.

## Ownership and hooks (v1.2)

| Module | Owner | Hooks (priority) |
| --- | --- | --- |
| `chat-retention` | Chat specialist | `ChatRoomAppendChat` (-10000), `ChatRoomMessageGetById` (0), `ChatRoomScrollToReplyID` (0), `ChatRoomClearAllElements` (0) |
| `memory` | Memory specialist | `ChatRoomLeave` (-100) only. `ChatRoomSendChat` hook and history trim are removed. |
| `rendering` | Rendering specialist | `ChatRoomChatInputChangeHandler` (0) |
| `rendering-text` | Rendering specialist | `fragmentText` (0), `GetWrapTextSize` (0) |
| `runtime` | Runtime specialist | `ServerSendQueueProcess` (-10000) |
| `networking` | Networking specialist | `ServerSend`, `ChatRoomMessage`, `ServerConnect`, `ServerDisconnect`, `ServerReconnecting` (all 0) |

Do not add any other game hook without reporting it to the lead first; prefer passive listeners
that are removed on dispose. The lead updates `HOOK_POLICIES` and docs after integration.

## v1.2 work items by area

### Chat (`src/optimisations/chat/`, `tests/chat/`)
- Profile the v1.1 retention cost (JSDOM append loop, 5,000 messages) and remove BCO's own
  per-append overhead. Target: pure message log should cost close to a direct append.
- **Pure-log fast path:** when the chat log's direct children are only normal unprotected
  messages (no separators, no wrappers, no restored node), avoid the per-append child scan. Track
  the expected child count and last appended message, verify cheap invariants on the next append
  (`children.length`, last/first child identity, parent/owner), and fall back to the full scan on
  any mismatch. Invalidate on any non-message append, separator append, owner change, clear,
  restore, mutation by an addon (wrapper/non-message direct child), or failed invariant. Pruning
  removes the oldest `excess` direct children directly. Correctness is more important than the
  shortcut: never prune a protected/collapsed message, never miss a separator.
- **Separator-present path:** keep the exact collapsed-section protection and unprotected-only
  50-message counting. Speed up the scan and the existing protected-only fast path (cache the
  collapse button reference/attribute instead of `querySelector` per append; validate that the
  separator is still attached/first/collapsed). Invalidate correctly on collapse/uncollapse/anchor
  changes. Handle addon wrappers (non-`.ChatMessage` children) and orphan wrappers safely.
- **Archive:** replace the O(n) `entries.shift()` FIFO with a bounded ring/index structure that
  keeps the same API/order/duplicate-id semantics; avoid object copies where callers cannot
  mutate internals (search may scan records read-only). Keep records plain strings only.
- **Record extraction:** reduce selector-query cost (for example use the content element for both
  `msgid` and content, with a fallback to the current `querySelector('[msgid]')` if absent). Keep
  full compatibility with R135/CRABS message markup and `LocalMessage` innerHTML messages.
- **Chat lookup/search:** keep active/base-first lookup, lightweight materialisation, temporary
  restore and `BCO.searchChat` semantics identical. Reduce allocations where safe.
- **No behaviour loss:** collapsed protection, header counters, uncollapse trimming, orphan
  separator retirement, manual scroll compensation, restored node lifetime, archive eviction,
  ordering, whispers/emotes/system messages, addon classes, reply metadata must stay exact.
- Add unit tests for every fast path and its invalidation: addon wrapper appended, external node
  removal, separator append, collapse/uncollapse, clear/owner change, restore node, duplicate
  msgIds, archive ring wrap/eviction, search order/limit, mixed protected/unprotected logs.
- Report before/after JSDOM append timings (own measurement) and remaining overhead.

### Rendering (`src/optimisations/rendering/`, `tests/rendering/`)
- Reduce `fragmentText` cache hit overhead (avoid per-call array/closure allocations, single
  lookup where possible, keep fresh-array return copies) while keeping the font/text/width key,
  dual `MainCanvas` font lookup (window object without `.font` + lexical context), bounded cache,
  error propagation and stats.
- Evaluate a bounded `GetWrapTextSize` result cache with R135 source evidence: key must include
  starting font, text, width and max line count; on a hit set `MainCanvas.font` to the cached final
  font and return without measuring; on a miss call `next(args)` once, record the resulting font
  and return the base result unchanged. Base errors propagate. Only implement if it is provably
  output-equivalent and the call sites justify it; otherwise report why it was rejected.
- Keep input-resize coalescing behaviour identical. Do not change drawing output, fonts, timing
  or animations. Do not wrap `DrawTextFit`/`DrawingGetTextSize`.
- Add unit tests for the new cache paths, invalidation, copy semantics, bounds, errors, dispose.
- Report measured base-call/measureText-call and timing changes.

### Runtime (`src/optimisations/runtime/`, `tests/runtime/`)
- Cut the remaining per-frame cost of the idle `ServerSendQueueProcess` skip: resolve and cache
  the lexical queue array reference once when found (window property stays checked each call if
  present), bind diagnostics once, avoid avoidable allocations/branching; keep the exact rule
  (skip base only when readable and `length === 0`; delegate on non-empty/unreadable/error; never
  mutate queue/timestamps/limits; base errors propagate).
- Investigate room entry/transition, character update and UI hot paths in the R135 source for a
  safe, measurable optimisation that does not alter game logic or skip legitimate updates.
  Only implement something with source evidence, a clean ownership boundary and tests. If no
  safe target exists, report the investigation and rejected candidates; do not add speculative
  wrappers or rewrite game functions.
- Add tests for the fast path/invalidation/counters/dispose. Report before/after idle-pump timing
  and any investigated room-entry measurements.

### Memory (`src/optimisations/memory/`, `tests/memory/`)
- **Fix the history-cap regression:** remove the `ChatRoomSendChat` hook and all trimming of
  `ChatRoomLastMessage` from production. Remove `history-cap.js` if no longer used (or leave a
  clearly documented non-installed helper only if it has a real purpose; prefer deletion). Update
  memory tests to assert BCO leaves `ChatRoomLastMessage` untouched and grows past 200 entries,
  preserving `PropertyAutoPunishDetectSpeech`-style length checks and recall. Update
  resource-report fields honestly (no fabricated cap).
- Keep the room-leave cleanup of `Online-*` characters and pure memo caches (after
  `ChatRoomLeave` when `ChatRoomData == null`, and on dispose). Scan all R135 scripts for other
  safe lifecycle cleanups or BCO-owned retention; do not clear image/audio/character caches that
  the game or addons still use, and do not mutate game-owned arrays.
- Add a simulated long-session stress test (accelerated, clearly labelled as simulation): repeated
  room cycles, messages, sends, separators/collapses, leave/enter, dispose/reinitialise where
  possible; assert bounded BCO structures, stable hook/listener/timer counts, no unbounded
  archive/cache growth, and record heap observations where practical. Do not add permanent timers
  or slow the normal test suite excessively.
- Report what is measured vs. what remains unverified (no live 6-hour profile).

### Networking (`src/optimisations/networking/`, `tests/networking/`)
- Keep networking observation-only: no resend, retry, duplicate send, drop, reorder, rate-limit
  bypass, protocol change or extra traffic.
- Add lazy expiry for pending chat entries that already carry an emitted `MsgId`: when
  `now - at >= BCO_LIMITS.NET_PENDING_CHAT_TTL_MS`, drop on the next observation (trackSend,
  echo, disconnect/countAtRisk, getStats — no timers), count `net.chat.unconfirmed`, emit one
  bounded event and update `net.chat.pending`. Never expire entries without a `MsgId` (still
  queued by the game). Keep the 32-entry FIFO bound. Keep confirmation matching, self-whisper-only
  rule, local-display copy guard, disconnect warning counts and zero traffic.
- Reduce avoidable observation overhead (cache constant lookups where safe, avoid per-message
  work when not relevant, keep try/catch isolation and base error propagation).
- Add unit tests for TTL (expires emitted, keeps queued, no timer created, exact count/state),
  cap eviction, confirmation, self/non-self whisper, disconnect/reconnect, dispose, and verify no
  extra `ServerSend`/socket calls. Update existing tests that assumed no expiry.
- Report measured overhead and diagnostics behaviour.

### Verification (`tests/helpers/`, `tests/integration/`, `scripts/benchmark*.mjs`, `benchmarks/`)
- Independently measure v1.1 baseline and identify bottlenecks; write `scripts/benchmark-v12.mjs`
  that generates `benchmarks/v1.2-report.md` with all 17 requested items: version/commit, game
  version, browser, hardware/environment, baseline results, updated results, methodology, sample
  sizes, median/percentile values, memory results, frame-time results (state honestly that no
  live frame-time measurement exists; report only measured proxy data separately), chat results,
  room-entry results where measurable (label simulation/static), BCO overhead, regression
  findings, compatibility results, remaining limitations. Separate JSDOM simulation, headless
  browser layout proxy, live startup smoke and unverified live gameplay clearly.
- Workloads to include (all honest, same-run comparisons where possible): chat append at
  50/500/1000/5000 (time, rendered messages, DOM nodes, archive records, heap delta),
  collapsed-separator 500, `fragmentText` wrap, idle queue pump, active/archived lookup,
  hook/BCO overhead microbenchmark (for example an idle hooked target and a pure-log append with
  BCO vs baseline), room entry/transition simulation (for example repeated room separator/clear/
  leave cycles with messages; clearly simulated), and an accelerated long-session simulation with
  repeated cycles measuring heap trend, DOM/archive/cache/listener/hook counts (state clearly it
  is not a real-time 15 min/30 min/1 h/3 h/6 h session).
- Keep existing benchmarks working; regenerate `benchmarks/results.md` and
  `benchmarks/browser-results.md` on the final build (lead runs them) and keep v1.1 report as
  history.
- Add black-box integration tests for v1.2 behaviour (pure-log fast path and invalidation by
  addon wrappers/external mutation, separator collapse fast path + uncollapse, archive ring,
  no trimming of `ChatRoomLastMessage` past 200 including auto-punish-style length check,
  lazy echo TTL if exposed, diagnostics/hook counts, dispose). Use the official SDK and built
  bundle. Do NOT run `npm run build` or the integration suite while other specialists edit;
  write tests and use the current dist for profiling, then report what the lead must run.
- Do not edit `src/`, core, constants, package or docs. Report concrete bottleneck findings and
  any tests expected to fail until integration.

## Lead integration (after specialist work)
- Update core (`diagnostics` cheaper bounded storage, hook wrapper overhead if measured,
  `HOOK_POLICIES`, any new constant), entry wiring if module counts change, version/docs.
- Run `npm run check`, regenerate all benchmarks on the final build, live R135 headless startup
  smoke test, one audit (`freebuff-auditor`), fix worthwhile findings, rebuild/re-benchmark,
  commit/push without force, verify remote artifact, deliver final A–H report.
