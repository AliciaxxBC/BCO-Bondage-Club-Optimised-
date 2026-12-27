# BCO — Bondage Club Optimised

BCO is a standalone Violentmonkey userscript for **Bondage Club**. It makes the game do less unnecessary work without changing gameplay, visuals, animations, chat behaviour, message order, autoscroll, replies or normal network behaviour. It starts automatically, has no settings interface and has no runtime dependencies.

- **Current version:** 1.3.0
- **Game target:** Bondage Club R135 (uses the game's official Mod SDK v1.2.0)
- **Production userscript:** https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main/dist/bco.user.js

## Installation

1. Install Violentmonkey in your browser.
2. Open the production userscript URL above (or use the Violentmonkey dashboard's install-from-URL option). Violentmonkey shows the install page; confirm the install.
3. Open Bondage Club R135. BCO starts automatically at page load. No command, menu or dashboard is needed. When active, the browser console shows one line:

   ```text
   [BCO] v1.3.0 active: 8/8 modules.
   ```

Violentmonkey checks the userscript update URL on its normal update schedule.

## What BCO v1.3 optimises

### Chat

- Keeps the active chat log at up to **50 unprotected messages**. Messages protected inside collapsed room sections do not consume this window, so a collapsed section can make the DOM exceed 50 while it stays collapsed.
- Retired messages become **lightweight plain records** in a bounded **300-entry ring archive** instead of hundreds of detached DOM elements. Each record keeps the message ID, class names, sender/target/time data, sender name and text content; the ring makes append and oldest-eviction O(1) instead of shifting the array.
- **Pure-log fast path (v1.2):** when all direct children are normal unprotected messages, retention caches the count and first/last anchors and removes the oldest excess children directly, without a full child scan. Any separator, wrapper, restored node, owner change, clear or anchor/count mismatch falls back to the full scan. Known residual risk: replacing a middle child while keeping the same count and first/last anchors is not detected.
- **Collapsed room separators are protected.** Messages hidden inside a collapsed room section stay in the log while that section is collapsed, so uncollapsing shows the same messages and counters as normal Bondage Club. Normal pruning of unprotected messages resumes after uncollapse and on later appends. v1.2 caches each separator's collapse control in a `WeakMap` and still reads its live `aria-expanded` state; when the whole log is one collapsed separator followed only by its protected messages, a cached-shape fast path skips the child scan until the shape changes.
- **Faster record extraction (v1.2):** retired messages are read with `getElementsByClassName` on the message element, with selector queries kept as fallbacks for unusual markup. The chat log element is cached while it stays the same connected `#TextAreaChatLog`. The archive uses the same plain string fields and duplicate-id/newest-match rules.
- **Archived messages still resolve** through `ChatRoomMessageGetById` as a fresh lightweight element, so reply previews and reply setting keep working for retained messages.
- **Reply navigation to archived messages** restores one temporary plain-text message node (up to 6 seconds, or until the next append/clear) so the game's own reply indicator can scroll to it. Original markup and listeners are not restored.
- **Search API:** `BCO.searchChat(query, { limit })` searches active and retained archived messages newest-first (up to 50 results). This is the supported alternative to browser Ctrl+F for messages outside the active DOM. There is no custom chat UI.
- **Sent-message history is game-owned (v1.2 fix).** BCO no longer hooks `ChatRoomSendChat` and never trims, clamps or reorders `ChatRoomLastMessage`. v1.1 capped it at 200 entries; that broke R135 auto-punish items, which use the growing array length as a "player spoke" counter, and stopped full PageUp/PageDown recall. v1.2 restores the game's own unbounded history (one string per sent message for the session).

### Rendering

- Caches `fragmentText(text, maxWidth)` results in a bounded **256-entry** nested-`Map` cache keyed by the current `MainCanvas.font`, text and width. v1.2 avoids key-string allocation on hits, prefers the lexical `MainCanvas` drawing context when it has a font (falling back to `window.MainCanvas`), returns fresh array copies and keeps base output and errors unchanged.
- **New `GetWrapTextSize` cache:** R135 `GetWrapTextSize(text, width, maxLine)` is called only by `DrawTextWrap` when `MaxLine` is provided (for example ClubCard, padlock/item hints and dialogs, not per-message chat). It shrinks the canvas font until the lines fit. BCO caches the resulting font string in a bounded **256-entry** cache keyed by starting font, text, width and maxLine. A hit sets the same final font and returns without measuring; a miss runs the base once. Base errors propagate. Output fonts match the base in tests and the synthetic benchmark.
- Existing R135 `DrawTextFit`/`DrawingGetTextSize` memoisation is reused, not duplicated. `DrawTextWrap` was rejected because it has drawing side effects.
- Chat input resize events are coalesced to one update per animation frame, with fewer per-event allocations in v1.2.

### Runtime

- Hooks `ServerSendQueueProcess` and skips the base queue-pump work when the outbound queue is readable and empty. With queued messages, or if the queue cannot be read, the base function runs unchanged. v1.2 caches the lexical queue reference once found (the window property is still checked each call), reads the queue length once and binds diagnostics once. No timers, polling or animation loops are added.
- Investigated room-entry/UI hook candidates in R135 source (`ChatRoomTopMenuSync`, `ChatRoomRun`, `ChatRoomCreateElement`, `ChatRoomMenuBuild`, `ChatRoomUpdateDisplay`, `ChatRoomMessageRunHandlers`, `ChatRoomSync`/`CharacterLoadOnline`) were rejected for v1.2 because they risk stale state or require reimplementing game logic. No extra room-entry or UI hook was added.

### Memory

- **History trim removed:** `history-cap.js` is deleted, `SENT_MESSAGE_HISTORY` is removed and `ChatRoomLastMessage` is read-only (length observed by `memory.getStats()` only).
- Clears three pure-computation memo caches from R135 (`DrawingGetTextSize`, `RectFitIntoRect`, `ExtendedItemRequirementCheckMessageMemo`) after a normal room leave once `ChatRoomData` is gone, and on dispose. These caches only hold recomputable text/geometry/requirement results; image, audio, outfit and character resources are not cleared.
- Keeps the room-leave cleanup of offline `Online-*` characters through the game's own `CharacterDeleteAllOnline()`. No further game cleanup was added in v1.2; no other source-verified safe target was found.

### Networking and reliability

- Adds **echo-confirmation diagnostics**: BCO remembers a bounded list (32 entries) of outgoing chat, emote and self-whisper payloads and matches them against the game's own `ChatRoomMessage` echo `MsgId`. R135 displays whispers to other members locally and the server does not echo them, so those whispers are not tracked. BCO counts queued, confirmed, unconfirmed and at-risk messages, and the disconnect warning includes the number of messages still queued or awaiting confirmation.
- **Lazy expiry (v1.2):** pending entries that already carry an emitted `MsgId` expire 30 seconds after sending, checked only on the next send, echo, disconnect or stats read. No timer is created. Queued entries without a `MsgId` may still be waiting in the game's rate-limit queue, so they never expire by this rule; the 32-entry FIFO bound still applies.
- **Lower observation overhead (v1.2):** the send monitor skips its pre-send queue read unless a rate-limit episode is active and only reads rate-limit values when the queue is non-empty. Rate-limit episode detection and counters are unchanged.
- BCO never resends, retries, drops, reorders, duplicates or bypasses rate limits. It does not change the protocol and does **not** claim to fix random voids; it only reports what the game's own queue and echo show.

### Menus (new in v1.3)

- **Menu text preloading (`menu-preload`):** after the game finishes its own startup load, one verified CSV text file is prefetched per idle callback. The fixed list has 11 targets: Appearance, Wardrobe, InformationSheet, Preference, FriendList, Title, OnlineProfile, BackgroundSelection, Relog and the lazy `Assets/LayerNames.csv` + `Assets/ColorGroups.csv`. Prefetch pauses while a screen is loading, never polls, stops if the needed game function is missing, and is cancelled on dispose. The game's own `TextPrefetch`/`TextPrefetchFile` caches are reused, so opening a menu before prefetch finishes does not make a duplicate request.
- **Appearance asset-map cache (`menu-cache`):** `AssetGetAllAppearanceForCharacter` results (the R135 `Map` of every appearance asset the character can use) are cached in a bounded 4-entry LRU. The key includes character family, ordered inventory item names, current module/screen, chat space, in-chat-room flag and asset-table length, so changed inputs never reuse an old result. A hit returns a fresh Map of fresh arrays; misses and errors use the base function unchanged.
- **Inventory sorting:** `DialogInventorySort` uses one reused `Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })` for in-place sorting when `DialogInventory` is an array with string `SortOrder` values; the order matches the game's `localeCompare` call. Other cases use the base function.
- **Inventory helper fast path:** `InventoryReplaceAppearance` can skip the repeated rebuild of the shared `InventoryAllow` helper character only when the input item references/order and current helper appearance references/order match the last base result and every item already has the base-normalized fields. All other characters, options, lookups and error paths call the base function. This removes repeated identical helper rebuilds in `InventoryDisallow` during a group build. Addons that hook functions inside the skipped helper rebuild path (for example `InventoryWearItems` or `InventoryRemove` on that helper) or hook `InventoryReplaceAppearance` at a lower priority than BCO's 0 are not called for fast-path hits; none of the inspected addons (CRABS, BCX) does this, and BCTweaks was not inspected.
- No rendering/DOM hook, image prefetch, UI or setting was added in v1.3.

### Compatibility and architecture

- Eight small modules (`chat-retention`, `memory`, `rendering`, `rendering-text`, `runtime`, `networking`, `menu-cache`, `menu-preload`) behind one Mod SDK registration named `BCO`, using only `hookFunction` (no `patchFunction`, no bundled SDK copy, one registration).
- 17 SDK hooks in total (14 from v1.2; v1.3 adds `AssetGetAllAppearanceForCharacter`, `DialogInventorySort` and `InventoryReplaceAppearance`). A central hook registry records owner, module, target, priority, purpose, dependencies, lifecycle, failure state and cleanup, and rejects a second hook on an already-owned target (`hooks.conflicts`). Missing targets are skipped gracefully; a failed module cannot stop the others.
- Frozen public handle `window.BCO`: `version`, `status`, `dispose()`, `getDiagnostics()` and `searchChat(query, { limit })`. `getDiagnostics()` includes a hook-registry snapshot in `hooks`.
- No runtime dependencies, no protocol or chat traffic changes and no duplicate requests; v1.3 prefetches 11 fixed menu/asset text CSVs earlier through the game's own prefetch helpers after startup. No permanent timers/polling loops, no settings UI. The live R135 comparison can be reproduced with `node scripts/benchmark-live-v13.mjs` (headless Chrome, real R135 page, not logged in, seeded synthetic player).

## Diagnostics

Open the browser console and run:

```js
BCO.getDiagnostics()
```

It returns the version, live status, per-module status and stats, bounded counters/state and a small bounded event list. `BCO.searchChat('text')` searches the retained chat history (results contain `msgId`, `name`, `content`, `time`, `archived`). `BCO.dispose()` unloads BCO's Mod SDK mod and clears its hooks/state.

## Known limitations

- **Browser Ctrl+F** still sees only messages in the active DOM (plus protected collapsed-section messages while collapsed and a temporary restored message when present). Use `BCO.searchChat` for the active window plus retained archive; messages older than the 50 active + 300 archived records are no longer available to search.
- **Collapsed sections keep real DOM nodes.** The 50-message window counts only unprotected messages; messages inside collapsed sections stay in the DOM on top of it. A collapsed room section with more than 50 messages can therefore make the log hold more than 50 message nodes. This is intentional so uncollapsing preserves the original messages, counters and listeners.
- **Pure-log fast path residual risk.** Replacing a middle child while keeping the same child count and the same first/last anchors is not detected by the anchor check until another change forces a scan. Separators, wrappers, restored nodes, owner/clear changes and count/anchor changes do trigger the full scan.
- **Archived lookups are lightweight.** `ChatRoomMessageGetById` for a retired message returns a detached synthetic element with the saved class names, data attributes, sender name and text content. It has no original buttons, nested markup or event listeners. Restored reply targets are temporary plain-text nodes (one at a time, removed within 6 seconds or on the next append/clear). Messages older than the archive use the game's normal missing-message behaviour.
- **`ChatRoomLastMessage` is unbounded again.** The v1.1 200-entry trim was removed because R135 auto-punish items rely on its length growing. It keeps one string per sent input for the whole session and preserves full PageUp/PageDown recall.
- **Networking is observation-only.** Random voids are not proven fixed. Echo tracking only matches the player's own chat, emote and self-whisper echoes that carry the dictionary `MsgId`; whispers to other members are displayed locally by R135 and are not tracked. Emitted pending entries expire lazily after 30 s on a later observation; entries without a `MsgId` never expire by TTL and are bounded by the 32-entry list. Connection loss still leaves delivery uncertain and BCO does not resend.
- **`GetWrapTextSize` caching is limited to `MaxLine` call sites** such as ClubCard, padlock/item hints and dialogs; it is not part of per-message chat rendering. Its output font is checked against the base in tests and the synthetic workload; no live visual regression session was run.
- **Menu cache is bounded and input-keyed.** At most four appearance maps are kept (estimated ~150–250 KB at 420 owned items in the synthetic estimate; actual size depends on the character's owned items and loaded assets). A miss recomputes the base map. Cache entries are per-process and dropped on dispose or `BCO.dispose()`.
- **Preloading is best-effort and text-only.** It prefetches 11 verified CSV text files after startup. It does not prefetch images, canvas assets or screen DOM, and it does not guarantee zero wait if the player opens a menu before a file finishes downloading. The first open of a menu still does its own screen construction (roughly 3–30 ms warm in live profiling). Prefetch uses idle callbacks only, with a bounded retry delay while a screen loads, and stops when disposed.
- **Helper fast path is narrow.** `InventoryReplaceAppearance` fast-path hits apply only to the shared `InventoryAllow` helper with unchanged inputs/output; other characters and any option/null mismatch use the base function. Repeated game work inside `InventoryDisallow` (`CharacterLoadEffect`, `PoseRefresh`) still runs. Addon hooks on functions inside the skipped helper rebuild path (`InventoryWearItems`, `InventoryRemove` for the helper) or on `InventoryReplaceAppearance` at a lower priority than BCO's 0 do not run on fast-path hits; inspected CRABS/BCX do not hook them, BCTweaks was not inspected. The appearance map cache also treats a replaced `Asset` table as a miss.
- **Live menu measurements use a synthetic player.** Live R135 numbers come from headless Chrome on the real R135 page, not logged in, with a seeded synthetic player (420 owned items, 8 outfits). Real sessions with addons, network latency and user hardware can differ.
- **Memo-cache cleanup** is verified against R135 source and simulated cache counters, not live heap profiling. Cleared caches are recomputed on next use, which may cause a small one-time cost after a room leave.
- **Benchmarks are proxies.** In the layout-less JSDOM simulation, BCO's append loop takes more script time than a plain unbounded append (about 1.2–1.6× in v1.2, improved from about 3.0–3.2× in v1.1) because of retention work. In the real headless Chromium layout proxy, the bounded log is much faster at high message counts. No logged-in live-session FPS, frame-time or heap profile is claimed, and long-session evidence is an accelerated simulation, not a real-time 15 min / 30 min / 1 h / 3 h / 6 h test.
- **Compatibility testing is limited.** BCO has been tested with a source-faithful R135 simulator, a headless Chromium startup smoke test on the real R135 page (not logged in) and source inspection of CRABS and BCX. Real installed CRABS, BCX or BCTweaks sessions and automatic Violentmonkey installation were not tested.

## Verification snapshot (v1.3.0)

- `npm run check`: 29 test files / 465 tests passed; 19/19 distribution checks passed; artifact 142,724 bytes (28,228 bytes gzip, 4,345 lines), sha256 `efdac9ce6259516909b7758bd12ba33cb4491c9c8d375cf3fe370bdb359c8f37`.
- Live R135 comparison (headless Chrome on the real R135 page, not logged in, synthetic seeded player with 420 owned items and 8 outfits, fresh profile per variant; see [`benchmarks/v1.3-live-results.md`](benchmarks/v1.3-live-results.md), raw data in `benchmarks/v1.3-live-raw.json`, reproduce with `node scripts/benchmark-live-v13.mjs`): v1.3 loaded 8/8 modules and 17 hooks with 0 direct patches, one BCO registration, no console errors/warnings; `menu-preload` prefetched 11/11 targets; `menu-cache` recorded 12 appearance hits, 8 fast sorts and 2,644 helper fast-path hits (58 base calls). Median first open of Appearance fell from 717 ms to 37 ms (19×), InformationSheet from 500 ms to 75 ms (6.6×), Wardrobe from 175 ms to 42 ms (4.2×), OnlineProfile from 165 ms to 22 ms (7.7×), and first Layering use from 237 ms to 16 ms (15×). Warm Appearance reopen fell from 32 ms to 1.2 ms (26×); Cloth `DialogInventoryBuild` fell from 50 ms to 39 ms first and 38 ms to 31 ms repeat. Cached appearance maps and sorted inventory order matched the original game functions. This is a live R135 menu measurement with a synthetic player, not logged-in gameplay; cold text-fetch times vary with network timing.
- Benchmarks (proxies and synthetic, same-build comparisons): [`benchmarks/v1.3-synthetic-results.md`](benchmarks/v1.3-synthetic-results.md), [`benchmarks/v1.3-report.md`](benchmarks/v1.3-report.md), [`benchmarks/v1.3-live-results.md`](benchmarks/v1.3-live-results.md). Chat, rendering, runtime, memory and networking behaviour from v1.2 is unchanged; the historical v1.2 benchmark reports remain in [`benchmarks/v1.2-report.md`](benchmarks/v1.2-report.md), [`benchmarks/results.md`](benchmarks/results.md), [`benchmarks/browser-results.md`](benchmarks/browser-results.md) and [`benchmarks/live-smoke.md`](benchmarks/live-smoke.md). All benchmark figures are proxies or synthetic measurements, not live logged-in gameplay.

## Development

- [`QUICKSTART.md`](QUICKSTART.md) — install, build, test, benchmark and add a module.
- [`AGENTS.md`](AGENTS.md) — engineering rules, ownership, hooks, test/release procedure.
- [`ARCHITECTURE-MAP.md`](ARCHITECTURE-MAP.md) — how bootstrap, SDK, hooks, modules and data flows interlock.
- [`docs/INTEGRATION-CONTRACT.md`](docs/INTEGRATION-CONTRACT.md) — module/context API and source-verified game facts.
- [`docs/V13-CONTRACT.md`](docs/V13-CONTRACT.md) — v1.3 design record, verified menu targets and implementation contract.
- [`docs/V12-CONTRACT.md`](docs/V12-CONTRACT.md) — v1.2 design record and verified defects.

```bash
npm install
npm run check                 # build + Vitest suite + distribution checks
npm run benchmark:browser     # headless Chromium layout proxy
node --expose-gc scripts/benchmark.mjs
node scripts/benchmark-v13.mjs               # synthetic v1.3 menu microbenchmarks
node --expose-gc scripts/benchmark-v13-report.mjs   # writes benchmarks/v1.3-report.md
node scripts/benchmark-live-v13.mjs          # live R135 v1.2-vs-v1.3 comparison (needs network + Chrome; not logged in)
```

## Version history

- **1.3.0** — faster menus: bounded `AssetGetAllAppearanceForCharacter` cache, reused `Intl.Collator` for `DialogInventorySort`, narrow `InventoryAllow` helper fast path for `InventoryReplaceAppearance`, idle-time prefetch of 11 verified menu/asset text CSVs after startup, 8 modules / 17 hooks, v1.3 synthetic, JSDOM and live R135 comparison reports.
- **1.2.0** — fixed the sent-history regression (BCO no longer trims `ChatRoomLastMessage`; removed the `ChatRoomSendChat` hook), chat pure-log and separator fast paths, ring archive, cheaper record extraction, nested-Map `fragmentText` cache, new `GetWrapTextSize` cache, idle-pump overhead reduction, lazy TTL for emitted echo entries, lower send-monitor overhead, long-session simulation and expanded tests/docs.
- **1.1.0** — lightweight chat history records and collapsed-separator protection, archived reply navigation, `BCO.searchChat`, `fragmentText` wrap cache, idle send-queue skip, R135 memo-cache cleanup after room leave, echo-confirmation diagnostics, module public API registry, six modules.
- **1.0.0** — initial release: 50-message active chat window, 300 detached-element archive, archive-aware reply lookup, 200-entry history cap, chat input resize coalescing, room-leave character/memory cleanup, read-only networking diagnostics.
