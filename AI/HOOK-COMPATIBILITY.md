# BCO Addon Compatibility and Mod SDK Contract

This file is the compatibility matrix for BCO hooks and addons. It is owned by the addon
compatibility specialist and linked from `AGENTS.md`. Verified game/addon facts live in
`docs/INTEGRATION-CONTRACT.md`; this file records how BCO uses those facts.

## 1. Official Mod SDK facts used (v1.2.0, `tests/vendor/bcmodsdk-1.2.0.js`)

- BCO registers one mod (`BCO`) with `api.hookFunction` only. It never calls `patchFunction`,
  never bundles an SDK copy and never suppresses SDK warnings.
- The SDK sorts hooks by descending priority and wraps from the lowest priority upward.
  Higher priority is outer: its pre-`next` code runs first and its post-`next` code runs last.
  Equal priority keeps registration order, so the mod that registered first is outer.
- A BCO hook that returns without calling `next(args)` skips every inner hook and the base
  function. That is only safe when no other mod hooked or patched the target.
- `window.bcModSdk.getPatchingInfo()` (SDK v1.2.0, `getPatchingInfo`/`p`) returns a `Map`
  keyed by target name. Each entry has `hookedByMods: string[]` (deduplicated mod names with
  a hook on the target) and `patchedByMods: string[]` (mod names that applied SDK patches).
  The SDK rebuilds this data after every hook/patch change and after `api.unload()`.
- `api.unload()` removes all hooks of that mod. External hooks on other targets are unaffected.

## 2. BCO hook ownership table (18 hooks, 7 modules in production)

| # | Module | Target | Priority | Can skip `next`? | Notes |
| --- | --- | --- | ---: | --- | --- |
| 1 | `chat-retention` | `ChatRoomAppendChat` | -10000 | No | Always calls next once; prunes/protects after base append in batches of 25. |
| 2 | `chat-retention` | `ChatRoomMessageGetById` | 0 | No | Calls base first; archive fallback only when base returns null. |
| 3 | `chat-retention` | `ChatRoomScrollToReplyID` | 0 | No | Restores archived node, then calls base scroll. |
| 4 | `chat-retention` | `ChatRoomClearAllElements` | 0 | No | Resets archive state around base call. |
| 5 | `memory` | `ChatRoomLeave` | -100 | No | Cleanup only after base leave when `ChatRoomData == null`; keeps `Online-*` reuse up to 128 and calls base delete above the limit (v1.7.1). |
| 6 | `rendering-text` | `fragmentText` | 0 | **Yes** (cache hit) | Delegates when an external hook/patch exists. |
| 7 | `rendering-text` | `GetWrapTextSize` | 0 | **Yes** (cache hit) | Delegates when an external hook/patch exists. |
| 8 | `runtime` | `ServerSendQueueProcess` | -10000 | **Yes** (empty queue) | Delegates when an external hook/patch exists. |
| 9 | `networking` | `ServerSend` | 0 | No | Observation only, after base. |
| 10 | `networking` | `ChatRoomMessage` | 0 | No | Read-only echo observation around base. |
| 11 | `networking` | `ServerConnect` | 0 | No | Observation only. |
| 12 | `networking` | `ServerDisconnect` | 0 | No | Reentrant nested calls delegate only; counts at-risk pending chat after base; records bounded reason/close notes; one warning. |
| 13 | `networking` | `ServerReconnecting` | 0 | No | Counts reconnect attempts only. |
| 14 | `menu-cache` | `AssetGetAllAppearanceForCharacter` | 0 | **Yes** (cache hit) | Fresh Map/arrays returned; delegates when an external hook/patch exists. |
| 15 | `menu-cache` | `DialogInventorySort` | 0 | **Yes** (fast sort) | Same order; same `undefined` return; delegates on external hooks. |
| 16 | `menu-cache` | `InventoryReplaceAppearance` | 0 | **Yes** (helper fast path) | Narrow `InventoryAllow` helper snapshot; delegates otherwise. |
| 17 | `menu-cache` | `CharacterLoadEffect` | 0 | **Yes** (helper cache hit) | Only `InventoryAllow` helper; full appearance/effect/attribute input snapshot; fresh outputs; delegates for other characters or mismatches. |
| 18 | `menu-cache` | `PoseRefresh` | 0 | **Yes** (helper cache hit) | Only `InventoryAllow` helper; validates pose inputs, `PoseRecord`, `PoseFemale3DCG` and fallback dependencies; replays the legacy old-mapping `BodyHands` delete on hits (v1.7.1) and delegates for other characters or invalid pose input. |

`DialogInventoryBuild` is **not hooked** and its policy entry was removed in v1.8.0 alongside
the deleted `warmup`/`images` experiment source and tests. `ChatRoomChatInputChangeHandler`
is **not hooked** since v1.6.1; R135 runs its synchronous handler directly, so there is no BCO
input hook to defer or gate.
Production has 7 modules / 18 hooks; eight hooks have gated skip fast paths (the six earlier paths plus `CharacterLoadEffect` and `PoseRefresh`).

Production hooks use the light hook adapter (`lightHooks: true`). Each audited callback catches
and isolates its own BCO work errors, preserves `this`/arguments/return values, calls
`next(args)` once or takes a compat-gated fast path, and lets base/addon errors propagate.
The default defensive adapter (central isolation/disable/report) remains for generic hooks
and tests; new production callbacks must not depend on it for error isolation.

Non-SDK listeners: `chat-retention` installs one passive click capture listener and removes it
on dispose; it never stops/prepends the event. It moves from temporary `document` capture to
`#chat-room-reply-indicator` once the chat UI exists, so unrelated document clicks (menus,
inventory, action items, canvas) do no BCO work. No production module installs input listeners
or preview-warm-up idle handles. `menu-preload` has at most one bounded idle/timeout handle
and stops on timeout-only idle or dispose.

## 3. Fast-path compatibility gate (`src/shared/addon-compat.js`)

`createAddonCompatGate({ win, now, refreshMs = ADDON_COMPAT_REFRESH_MS, selfName = 'BCO' })`
returns `{ isTargetExclusive, hasExternalHooks, refresh, snapshot, dispose }`.

- `isTargetExclusive(target)` is `true` only when `getPatchingInfo()` is available and reports
  no mod other than `BCO` in `hookedByMods` and no external mod in `patchedByMods`.
- Missing SDK, missing/throwing `getPatchingInfo`, non-Map data or malformed entries are
  conservative: the target is **not** exclusive, so BCO delegates with `next(args)`.
- Metadata is read lazily at most once per `ADDON_COMPAT_REFRESH_MS` (2000 ms) using the
  injected clock. Only a fast-path hook call triggers a read; there are no timers or listeners.
- `snapshot()` returns a detached `{ available, checkedAt, externalTargets }` for diagnostics.
  `dispose()` clears cached metadata and later calls stay conservative.
- Fast-path controllers (`rendering-text`, `menu-cache`, `runtime`) check the gate before
  skipping `next`. If the gate is absent (standalone unit tests) or returns `false`, they call
  `next(args)` once and return its result. Base errors propagate unchanged.

## 4. Compatibility matrix

| Addon / target | Source inspected | Automated simulation | Live tested | Notes |
| --- | --- | --- | --- | --- |
| Official Mod SDK v1.2.0 | Yes (`tests/vendor/bcmodsdk-1.2.0.js`) | Yes (`tests/compat`, `tests/core`, integration) | Yes (headless R135 policy checks) | One BCO registration; hooks via `api.hookFunction` only. |
| CRABS 3.1.0.11 | Yes (earlier cycle; facts in `docs/INTEGRATION-CONTRACT.md`) | Partial: chat hooks/simulator tests; no CRABS source is executed | **No** real CRABS install | Hooks `ChatRoomMessageDisplay` (10/15), `ChatRoomMessage` (10), `ChatRoomAppendChat` (10000), `ServerSend` (10), `ChatRoomLeave` (10). Does not hook any BCO fast-path target. No chat store; DOM-based. |
| BCX | Yes (earlier cycle; facts in `docs/INTEGRATION-CONTRACT.md`) | Partial: chat/network coexistence tests; no BCX source is executed | **No** real BCX install | Hooks `ChatRoomMessage` (1/4/5/9/10), `ChatRoomCreateElement` (0), `ChatRoomSendChat` (0), `ChatRoomSync` (0/4), `ServerSend` (0/1/5), `ChatRoomClearAllElements` (0/1/3). Writes `ChatRoomLastMessage`; BCO never trims or hooks that path. Does not hook any BCO fast-path target. |
| BCTweaks | **No** | No | **No** | Hook set not inspected. If it hooks a BCO fast-path target, the gate sees it with the real SDK and BCO delegates. |
| Other unknown addons | No | Yes: simulated external hooks before/after BCO, outer/inner priority, equal priority, errors, removal, unload, patches | **No** real addon installs | Gate treats any unknown external hook/patch on a fast-path target as a reason to delegate. |
| Addon that adds a hook after BCO | n/a | Yes (`tests/integration/v15-addon-compat.test.js`) | **No** | Detected on the next lazy refresh (up to 2 s later). |
| Violentmonkey install/update | n/a | No | **No** | Not exercised in a browser. |

Evidence levels are kept separate: source inspection is not live compatibility, and the JSDOM +
vendored SDK tests are simulations, not real addon installs. Live R135 checks use headless Chrome
with a synthetic player and no addons.

## 5. Addon-relevant behaviour that is intentionally preserved

- BCO hooks preserve `this`, arguments, return values and call `next(args)` once unless a
  documented fast path skips it. Base errors propagate unchanged.
- BCO never mutates shared messages, `ChatRoomLastMessage`, the send queue, rate-limit
  timestamps, game image caches or character data.
- All fast paths are gated at runtime. When an external hook exists on the target, BCO pays the
  normal call cost instead of skipping unknown addon code.
- Non-fast-path hooks still run through the SDK chain in the normal order; BCO does not move
  its own hooks or change priorities at runtime.
- `inspect addon source` facts for CRABS/BCX are recorded in `docs/INTEGRATION-CONTRACT.md`;
  update that file when new addon facts are established.

## 6. Tests and remaining risks

- Unit: `tests/compat/addon-compat.test.js` covers the real SDK metadata, before/after BCO
  hooks, priority positions, external patches, removal/unload, lazy refresh throttling,
  malformed/missing metadata, snapshots and dispose.
- Integration simulation: `tests/integration/v15-addon-compat.test.js` covers delegated   fast paths with internal/external hooks, external hook errors, late addons, dispose and no-addon
  fast paths. It also verifies that production does not register the optional `warmup` module,
  a `DialogInventoryBuild` hook or a `ChatRoomChatInputChangeHandler` hook. `tests/integration/v17.integration.test.js`
  covers external hooks on `CharacterLoadEffect` and `PoseRefresh`: each disables only that
  target's helper fast path while the other target still hits, and base errors propagate. The
  v1.6.1 live harness has a simulated Mod SDK addon mode (`BCO_V161_ADDON=1`) for the earlier
  fast-path targets (headless simulation, not a real addon).
- **Remaining risk:** a hook added by another mod is seen only after the next lazy refresh
  (at most `ADDON_COMPAT_REFRESH_MS` = 2000 ms). An addon that registers a hook and calls the
  target in that short window could have its hook skipped once. BCO does not scan on every
  call to keep item interactions cheap.
- **Remaining risk:** because the gate delegates to the full chain whenever any external hook
  exists on a target, BCO's fast-path benefit is reduced while such an addon is active. This
  is the intended compatibility trade-off.
- **Not verified:** real CRABS, BCX or BCTweaks installs; addons that replace or patch other
  game functions BCO calls; Violentmonkey auto-update; logged-in gameplay.
