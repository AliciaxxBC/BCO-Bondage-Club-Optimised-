# BCO — Bondage Club Optimised

BCO is a standalone Violentmonkey userscript for **Bondage Club**. It makes the game do less unnecessary work without changing gameplay, visuals, animations, chat behaviour, message order, autoscroll, replies or normal network behaviour. It starts automatically, has no settings interface and has no runtime dependencies.

- **Current version:** 1.1.0
- **Game target:** Bondage Club R135 (uses the game's official Mod SDK v1.2.0)
- **Production userscript:** https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main/dist/bco.user.js

## Installation

1. Install Violentmonkey in your browser.
2. Open the production userscript URL above (or use the Violentmonkey dashboard's install-from-URL option). Violentmonkey shows the install page; confirm the install.
3. Open Bondage Club R135. BCO starts automatically at page load. No command, menu or dashboard is needed. When active, the browser console shows one line:

   ```text
   [BCO] v1.1.0 active: 6/6 modules.
   ```

Violentmonkey checks the userscript update URL on its normal update schedule.

## What BCO v1.1 optimises

### Chat

- Keeps the active chat log at up to **50 unprotected messages**. Messages protected inside collapsed room sections do not consume this window, so a collapsed section can make the DOM exceed 50 while it stays collapsed.
- Retired messages become **lightweight plain records** in a bounded **300-entry** archive instead of hundreds of detached DOM elements. Each record keeps the message ID, class names, sender/target/time data, sender name and text content.
- **Collapsed room separators are protected.** Messages hidden inside a collapsed room section stay in the log while that section is collapsed, so uncollapsing shows the same messages and counters as normal Bondage Club. Normal pruning of unprotected messages resumes after uncollapse and on later appends. When the whole log is one collapsed separator followed only by its protected messages, a cached-shape fast path skips the child scan on later appends until the shape changes.
- **Archived messages still resolve** through `ChatRoomMessageGetById` as a fresh lightweight element, so reply previews and reply setting keep working for retained messages.
- **Reply navigation to archived messages** restores one temporary plain-text message node (up to 6 seconds, or until the next append/clear) so the game's own reply indicator can scroll to it. Original markup and listeners are not restored.
- **Search API:** `BCO.searchChat(query, { limit })` searches active and retained archived messages (newest first, up to 50 results). This is the supported alternative to browser Ctrl+F for messages outside the active DOM. There is no custom chat UI.
- Sent-message recall history (`ChatRoomLastMessage`, used by PageUp/PageDown) stays capped at **200 entries**, trimmed after the game and lower-priority addon hooks finish.

### Rendering

- Caches `fragmentText(text, maxWidth)` results in a bounded **256-entry** cache keyed by the current `MainCanvas.font`, text and width. Callers receive fresh array copies and the base function's output and errors are unchanged.
- Existing R135 `DrawTextFit`/`DrawingGetTextSize` memoisation is reused, not duplicated.
- Chat input resize events are coalesced to one update per animation frame (unchanged from v1.0.0).

### Runtime

- Hooks `ServerSendQueueProcess` and skips the base queue-pump work when the outbound queue is readable and empty. With queued messages, or if the queue cannot be read, the base function runs unchanged. No timers, polling or animation loops are added.

### Memory

- Clears three pure-computation memo caches from R135 (`DrawingGetTextSize`, `RectFitIntoRect`, `ExtendedItemRequirementCheckMessageMemo`) after a normal room leave once `ChatRoomData` is gone, and on dispose. These caches only hold recomputable text/geometry/requirement results; image, audio, outfit and character resources are not cleared.
- Keeps the existing room-leave cleanup of offline `Online-*` characters and the 200-entry history cap.

### Networking and reliability

- Adds **echo-confirmation diagnostics**: BCO remembers a bounded list (32 entries) of outgoing chat, emote and self-whisper payloads and matches them against the game's own `ChatRoomMessage` echo `MsgId`. R135 displays whispers to other members locally and the server does not echo them, so those whispers are not tracked. BCO counts queued, confirmed, unconfirmed and at-risk messages, and the existing disconnect warning now includes the number of messages still queued or awaiting confirmation.
- BCO never resends, retries, drops, reorders, duplicates or bypasses rate limits. It does not change the protocol and does **not** claim to fix random voids; it only reports what the game's own queue and echo show.

### Compatibility and architecture

- Six small modules (`chat-retention`, `memory`, `rendering`, `rendering-text`, `runtime`, `networking`) behind one Mod SDK registration named `BCO`, using only `hookFunction` (no `patchFunction`, no bundled SDK copy, one registration).
- 14 SDK hooks in total. A central hook registry records owner, module, target, priority, purpose, dependencies, lifecycle, failure state and cleanup, and rejects a second hook on an already-owned target (`hooks.conflicts`). Missing targets are skipped gracefully; a failed module cannot stop the others.
- Frozen public handle `window.BCO`: `version`, `status`, `dispose()`, `getDiagnostics()` and `searchChat(query, { limit })`. `getDiagnostics()` includes a hook-registry snapshot in `hooks`.
- No runtime dependencies, no new network requests, no permanent timers/polling loops, no settings UI.

## Diagnostics

Open the browser console and run:

```js
BCO.getDiagnostics()
```

It returns the version, live status, per-module status and stats, bounded counters/state and a small bounded event list. `BCO.searchChat('text')` searches the retained chat history (results contain `msgId`, `name`, `content`, `time`, `archived`). `BCO.dispose()` unloads BCO's Mod SDK mod and clears its hooks/state.

## Known limitations

- **Browser Ctrl+F** still sees only messages in the active DOM (plus protected collapsed-section messages while collapsed and a temporary restored message when present). Use `BCO.searchChat` for the active window plus retained archive; messages older than the 50 active + 300 archived records are no longer available to search.
- **Collapsed sections keep real DOM nodes.** The 50-message window counts only unprotected messages; messages inside collapsed sections stay in the DOM on top of it. A collapsed room section with more than 50 messages can therefore make the log hold more than 50 message nodes. This is intentional so uncollapsing preserves the original messages, counters and listeners.
- **Archived lookups are lightweight.** `ChatRoomMessageGetById` for a retired message returns a detached synthetic element with the saved class names, data attributes, sender name and text content. It has no original buttons, nested markup or event listeners. Restored reply targets are temporary plain-text nodes (one at a time, removed within 6 seconds or on the next append/clear). Messages older than the archive use the game's normal missing-message behaviour.
- **Networking is observation-only.** Random voids are not proven fixed. Echo tracking only matches the player's own chat, emote and self-whisper echoes that carry the dictionary `MsgId`; whispers to other members are displayed locally by R135 and are not tracked. Pending entries have no time-based expiry and count as unconfirmed only when evicted from the 32-entry pending list or counted at disconnect. Connection loss still leaves delivery uncertain and BCO does not resend.
- **History trim coverage.** The 200-entry recall trim runs at hook priority 20, after the base game and the inspected CRABS/BCX writes (priorities 0–10). A future addon that writes history at a higher priority could add entries after BCO's trim.
- **Memo-cache cleanup** is verified against R135 source and simulated cache counters, not live heap profiling. Cleared caches are recomputed on next use, which may cause a small one-time cost after a room leave.
- **Benchmarks are proxies.** In the layout-less JSDOM simulation, BCO's append loop takes more script time than a plain unbounded append because of retention work. In the real headless Chromium layout proxy, the bounded log is much faster at high message counts. No logged-in live-session FPS, frame-time or heap profile is claimed.
- **Compatibility testing is limited.** BCO has been tested with a source-faithful R135 simulator, a headless Chromium startup smoke test on the real R135 page (not logged in) and source inspection of CRABS and BCX. Real installed CRABS, BCX or BCTweaks sessions and automatic Violentmonkey installation were not tested.

## Verification snapshot (v1.1.0)

- `npm run check`: 18 test files / 237 tests passed; 19/19 distribution checks passed; artifact 97,807 bytes, sha256 `90fc1f991b0f14f0…`.
- Live R135 startup smoke test (headless Chrome, not logged in, CDP-injected built userscript): 6/6 modules active, 14 Mod SDK hooks, 0 direct patches, one startup line, no console errors/SDK warnings; `runtime.idlePumpsSkipped` rose during real idle frames (108 in that run); a repeated `fragmentText` call returned a cache hit (`hits: 1`, `cacheSize: 1`). This is a startup smoke test only, not logged-in gameplay.
- Benchmarks (proxies, same-build comparisons): see [`benchmarks/v1.1-report.md`](benchmarks/v1.1-report.md), [`benchmarks/results.md`](benchmarks/results.md) and [`benchmarks/browser-results.md`](benchmarks/browser-results.md).

See [`benchmarks/v1.1-report.md`](benchmarks/v1.1-report.md) for the full v1.1 measurements, methodology, regressions and conclusions.

## Development

- [`QUICKSTART.md`](QUICKSTART.md) — install, build, test, benchmark and add a module.
- [`AGENTS.md`](AGENTS.md) — engineering rules, ownership, hooks, test/release procedure.
- [`ARCHITECTURE-MAP.md`](ARCHITECTURE-MAP.md) — how bootstrap, SDK, hooks, modules and data flows interlock.
- [`docs/INTEGRATION-CONTRACT.md`](docs/INTEGRATION-CONTRACT.md) — module/context API and source-verified game facts.

```bash
npm install
npm run check                 # build + Vitest suite + distribution checks
npm run benchmark:browser     # headless Chromium layout proxy
node --expose-gc scripts/benchmark-v11.mjs
```

## Version history

- **1.1.0** — lightweight chat history records and collapsed-separator protection, archived reply navigation, `BCO.searchChat`, `fragmentText` wrap cache, idle send-queue skip, R135 memo-cache cleanup after room leave, echo-confirmation diagnostics, module public API registry, six modules.
- **1.0.0** — initial release: 50-message active chat window, 300 detached-element archive, archive-aware reply lookup, 200-entry history cap, chat input resize coalescing, room-leave character/memory cleanup, read-only networking diagnostics.
