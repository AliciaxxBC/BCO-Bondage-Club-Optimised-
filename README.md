# BCO - Bondage Club Optimised

BCO is a userscript for [Bondage Club](https://www.bondageprojects.com/club_game/) that makes long sessions faster and more stable. It keeps the same game, the same look and the same features. It works automatically after installation: there is no menu, dashboard or start command.

- **Version:** 1.0.0
- **License:** MIT (see [LICENSE](LICENSE))
- **Game target:** Bondage Club R135 (live), using the Mod SDK that ships with the game
- **Source:** <https://github.com/AliciaxxBC/BCO-Bondage-Club-Optimised->

## Install (Violentmonkey)

1. Install the [Violentmonkey](https://violentmonkey.github.io/) extension in your browser.
2. Open the install link: <https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main/dist/bco.user.js>
3. Confirm the installation in Violentmonkey.
4. Open Bondage Club and play. BCO starts by itself. The browser console shows one line:
   `[BCO] v1.0.0 active: 4/4 modules.`

BCO updates through Violentmonkey. The userscript metadata points `@updateURL` and `@downloadURL` to the published `main` artifact, so later releases do not need a manual reinstall.

BCO runs only on the official Bondage Club game pages over HTTPS: `bondageprojects.elementfx.com`, `bondageeurope.com`, `bondage-europe.com` (with or without `www.`) under `/R*/BondageClub/`, and `bondage-asia.com/club/R*/` (with or without `www.`). It needs no special permissions (`@grant none`) and loads no code from other sites (`@require` is not used).

## What BCO does

| Area | Optimisation | What you will notice |
| --- | --- | --- |
| Chat display | Keeps the newest 50 messages in the active chat log. Older messages move to a bounded in-memory archive of 300 detached entries. | Long chats stay light. Scrolling, autoscroll, whispers, emotes, system messages, message order and room separators keep working (see the collapsed-separator caveat in Known limitations). |
| Chat history | Adds an archive fallback to the game's own reply lookup (`ChatRoomMessageGetById`). | Reply previews for older messages still show the sender name, content and type. |
| Memory | Caps the sent-input recall history (`ChatRoomLastMessage`, used by PageUp/PageDown) at the newest 200 entries. | Recall keeps working for the newest 200 sent inputs instead of the array growing all session. |
| Memory | On a normal room leave, asks the game's own `CharacterDeleteAllOnline()` to release the room's `Online-*` character cache entries. | The global character list no longer keeps people from every room you visited. |
| Rendering | Coalesces the chat input resize handler (`ChatRoomChatInputChangeHandler`) to at most one resize pass per animation frame, using only the latest input value. | Typing fast does fewer forced layouts. The input still grows and shrinks normally. |
| Reliability | Watches outgoing sends and connection events without changing them. | No extra traffic, no retries, no changed protocol. BCO warns once in the console when the game's send queue is held back by the rate limit, or when the connection drops while messages are still queued. |

Bondage Club R135 has no built-in chat message search or persistent chat log: its chat history is the visible chat log plus DOM-based reply helpers. BCO keeps those reply helpers working for up to 300 retired messages through its in-memory archive. It does not create a second chat-history system and does not store chat on disk.

## Compatibility

- **Official Mod SDK.** BCO uses the Mod SDK that the game already loads (`window.bcModSdk`, v1.2.0). It registers one mod named `BCO`, uses only `hookFunction`, never uses `patchFunction`, does not bundle a second SDK copy and does not hide SDK warnings.
- **CRABS.** BCO never changes, removes or mutates the new message. The oldest rendered messages are retired just before the base game appends the next message, after those older messages were fully processed by display hooks (highlighting, hover data, notifications). BCO adds no competing chat store; the retired elements are the game's own already-processed nodes. See [AGENTS.md](AGENTS.md) for the source-based CRABS analysis.
- **BCX and other Mod SDK addons.** BCO registers ordinary hooks in the shared Mod SDK chain and does not overwrite other mods' hooks.
- **Missing game functions.** If an optional function is not present in a game version, BCO skips that hook with one short `[BCO]` info line and keeps the other optimisations running. If the Mod SDK itself is missing, BCO does nothing and sets `window.BCO.status` to `skipped`.

## Diagnostics

There is nothing to configure. To inspect BCO, open the browser console:

```js
BCO.version
BCO.status                  // 'active', 'skipped', 'failed' or 'disposed' after dispose()
BCO.getDiagnostics()        // module status, counters, state and recent events (detached copy)
BCO.dispose()               // removes BCO hooks and unloads the mod until the page is reloaded
```

`BCO.getDiagnostics()` returns `{ version, status, modules: [{ id, status, stats }], diagnostics: { counters, state, events } }`. Counters and state keys are capped (64), and the event list is a ring buffer of 50 entries. BCO writes one startup info line and one warning per real incident; it does not log per message.

## Known limitations (v1.0.0)

- The active chat DOM holds about 50 messages. Browser find (Ctrl+F), scripts and addons that query `#TextAreaChatLog` directly (instead of using the game's reply helpers) see only those 50 messages.
- The archive is in memory only, holds the 300 newest retired messages, and is cleared when the chat log is removed or the page is reloaded. Reply previews for archived messages still show the sender name, content and type, and the reply lookup used when setting a reply resolves archived messages. Clicking the reply indicator for a retired message does nothing, because the game's indicator handler queries the active log directly. Messages older than 300 retired entries are not found by the reply helpers and show the game's normal "message not found" behaviour.
- When a room separator is collapsed, the game hides new non-player messages inside the log and counts them in the separator header. After more than 50 messages in that collapsed room, BCO keeps only the newest 50 rendered messages. Uncollapsing then shows those 50 messages, while the header counter still shows the game's total count for the collapsed room.
- On a normal room leave, `Online-*` entries are released at once. An addon that searches the global `Character` list for a person from a room you already left will not find that cached entry; the game creates it again when the person is needed.
- The chat input height now updates on the next animation frame instead of synchronously in every `input` event. The final size is the same; the change happens at most one frame later.
- Networking features are diagnostics only. BCO does not stop rate-limit queueing, does not resend messages lost after a disconnect and does not change reconnection. The cause of "random void" messages is not fixed; BCO only makes rate-limit backpressure and disconnects with queued messages visible, and keeps bounded counters for diagnosis.
- There are no user settings in v1.0.0. Every optimisation is automatic.
- BCO v1.0.0 was tested with unit tests, a simulated R135 chat pipeline in JSDOM, a headless Chromium layout benchmark, and a live R135 page startup smoke test in headless Chrome without logging in. In that smoke test BCO registered, all four modules became active, 11 hooks were installed through the game's Mod SDK, and the console showed one `[BCO]` info line with no SDK warnings. Live gameplay with an account (chat messages, room changes) and coexistence with real CRABS/BCX installations were **not** exercised. See [benchmarks/results.md](benchmarks/results.md) and [benchmarks/browser-results.md](benchmarks/browser-results.md) for the measured numbers and their limits.
- The Mod SDK is experimental. It only keeps collaborating mods compatible when they use it correctly; BCO cannot guarantee compatibility with addons that patch game functions in other ways.

## Development

Build, test and release instructions are in [QUICKSTART.md](QUICKSTART.md). Architecture, ownership, hook targets and integration rules are in [ARCHITECTURE-MAP.md](ARCHITECTURE-MAP.md) and [AGENTS.md](AGENTS.md). The production userscript is [dist/bco.user.js](dist/bco.user.js).

```bash
npm install
npm run check            # build, unit and integration tests, verify dist/bco.user.js
```

## Version and release

- `1.0.0` - first release: core Mod SDK integration, chat retention with reply-compatible archive, sent-history cap, room leave cleanup, chat input resize coalescing, and observation-only networking diagnostics.
