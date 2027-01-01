---
name: bc-source-analysis
description: Use when tracing real Bondage Club R135 behaviour before changing BCO. Covers source lookup, call-chain tracing and separating verified facts from assumptions.
---

# Bondage Club Source Analysis

Use this skill when you need to know what the game actually does.

## Where to look

- Upstream R135 scripts live under the game URL (`https://www.bondageprojects.elementfx.com/R135/BondageClub/`). During a work cycle the lead may keep a local copy in `.freebuff/r135-src/` (git-ignored). Check it exists before use; if not, read upstream source or state that source is unavailable.
- Key files: `Scripts/Inventory.js`, `Scripts/Dialog.js`, `Scripts/Character.js`, `Scripts/Drawing.js`, `Scripts/ImageCache.js`, `Scripts/Asset.js`, `Scripts/Server.js`, `Scripts/Game.js`, `Scripts/Element.js`, `Scripts/Property.js`, `Scripts/Validation.js`, `Scripts/ExtendedItem.js`, `Scripts/Struggle.js`, `Scripts/Common.js`, `Scripts/CommonDraw.js`, `Scripts/GLDraw.js`, `Scripts/Timer.js`, `screens/Appearance.js` (path `Screens/Character/Appearance/Appearance.js` in some trees), `Screens/Wardrobe.js`.

## Method

1. Start from the real UI entry point (click handler, screen run function, dialog helper). Do not guess from function names.
2. Follow every call that touches the problem: validation, appearance changes, refreshes, canvas rebuilds, dialog rebuilds, sorting, previews, image cache, server queue.
3. Note exact function, file and line range for each fact. Record whether a function is top-level lexical or a `window` property.
4. Distinguish:
   - required work (validation, state changes, refreshes, event order, protocol);
   - redundant work (repeated scans, repeated identical helper rebuilds, unused allocations, work done during interaction that could be idle).
5. Check callers with search (for example who calls `AssetGetAllAppearanceForCharacter`, `DialogInventoryBuild`, `InventoryReplaceAppearance`). Do not assume a function is on the hot path just because it appears in a report.
6. If a file or version is uncertain (404, R136Alpha1 vs R135), say so and verify against the live R135 page when possible.

## Key verified facts (R135)

- Appearance equip click: `InventoryAllow` → `InventoryDisallow` (`InventoryReplaceAppearance` for helper, `CharacterLoadEffect`, `PoseRefresh`) → `CharacterAppearanceSetItem` → `CharacterRefresh` → `DialogInventoryBuild` → `AppearancePreviewBuild` → `AppearanceMenuBuild`.
- Shared `InventoryAllow` helper (v1.7 cache target; `Inventory.js` lines 610-669 and 919-954): `InventoryDisallow` loads `CharacterLoadSimple("InventoryAllow")`, rebuilds its appearance through `InventoryReplaceAppearance`, then calls `CharacterLoadEffect(helper)` and `PoseRefresh(helper)` per prerequisite check. `CharacterLoadEffect` (`Character.js` lines 1497-1566) resets `_BlindLevel`, builds `Effect` from item `Property.Effect` then `Asset.Effect` (appearance order, de-duplicated), skips `CharacterLoadTints` for non-players, and builds `Attribute` via `InventoryGetItemProperty` (`Common.js` line 1313, `CheckGroup = false`). `PoseRefresh` (`Pose.js` lines 243-333) uses effective `AllowActivePose`/`SetPose`, `ActivePose`, `PoseRecord` definitions and `PoseFemale3DCG` category first-occurrence order, falls back to previous `PoseMapping.BodyUpper`/`BodyLower`, removes upper/lower when `BodyFull` wins, and deletes a legacy key from the old mapping when `BodyHands` is truthy. Invalid pose names log via base `console.error`.
- Dialog item grid: `_ReloadButtonGrid`/`GetClickStatus` calls `InventoryDisallow` per item; `DialogStruggleStop` success applies via `InventoryRemove` + `InventoryWear` + `CharacterRefresh`, then reloads (`DialogInventoryBuild`, `GetClickStatus`).
- `DialogInventoryBuild` calls `DialogInventorySort`; it runs on every Appearance equip and dialog reload.
- `DrawAssetPreview` URL: `${AssetGetPreviewPath(A)}/${A.Name}${A.DynamicPreviewImage(C) || ''}.png`; hidden items use `Icons/HiddenItem.png`. `AssetGetPreviewPath(A)` = `Assets/${A.Group.Family}/${A.DynamicGroupName}/Preview`.
- `ImageCache.get(url)` returns existing entry, sets `lastUsed`, starts one async fetch/decode. Entries expose `loaded()`. On load complete, `_refreshCharactersForImage` marks matching characters `MustDraw = true` — background loads can cause redraw work during interaction.
- `ChatRoomAppendChat(div)` prepends `.chat-room-metadata` if missing, reads `ElementIsScrolledToEnd("TextAreaChatLog")` (layout read), appends `div`, then calls `ElementScrollToEnd` when the player sent it or the log was at the end. Removing nodes inside a pre-append hook forces a second layout; prune after the base append.
- `ChatRoomMessageDisplay` builds the message DOM and calls `ChatRoomAppendChat`; `ChatRoomMessage` runs pre/extractor/post handlers and the built-in display handler at priority 500. `ChatRoomMessageGetById` is a direct DOM query; the reply-indicator click handler queries the DOM directly rather than calling it.
- `ChatRoomChatInputChangeHandler` runs synchronously on every `input` event (character label and textarea height via `scrollHeight`/`clientHeight`). BCO does not hook it since v1.6.1; a rAF coalescer reduced calls but delayed visible input.
- `ServerSendQueueProcess` runs every frame and after every `ServerSend`; it filters the rate-limit timestamps first and enforces 14 messages / 1200 ms. Readable empty queue → no observable effect.
- Lexical bindings: `MainCanvas`, `ServerSendRateLimitQueue`, `ScreenIsLoading`, `GameReadyState`, `ChatRoomSep`. Prefer the lexical binding where the game uses it, then fall back to `win`.

## Output

Write findings with file/line references and separate source facts from hypotheses. Never invent a call chain. Update `docs/INTEGRATION-CONTRACT.md` when a new verified game/addon fact is established.
