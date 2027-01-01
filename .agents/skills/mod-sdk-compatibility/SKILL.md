---
name: mod-sdk-compatibility
description: Use when adding or changing hooks, fast paths or addon compatibility. Explains official Mod SDK v1.2.0 chaining, hook priorities and conservative delegation.
---

# Mod SDK and Addon Compatibility

Use this skill for any hook change, fast path or addon-compatibility question.

## Official SDK v1.2.0 facts

- The game provides `window.bcModSdk` (`apiVersion === 1`). BCO never bundles an SDK copy.
- Register once with `bcModSdk.registerMod({ name: 'BCO', ... })`; hooks only through `api.hookFunction(target, priority, fn)` via `ctx.hook`.
- Never call `patchFunction`, never mutate `bcModSdk`, never hide SDK warnings, never register a second time.
- Priority order: higher priority wraps lower priority. Pre-`next` code runs high → low; base runs last; post-`next` unwinds low → high. Equal priority keeps registration order (first registered is outer).
- A hook that returns without `next(args)` skips all inner hooks and the base function.
- `bcModSdk.getPatchingInfo()` returns a Map keyed by target with `hookedByMods: string[]` and `patchedByMods: string[]`. It is built over touched functions; do not call it on every interaction.
- `api.unload()` removes that mod's hooks; other mods stay.

## BCO rules

- One owner per target in `src/core/hooks.js` (`HOOK_POLICIES`). Never add a second hook for an owned target.
- Every hook that can skip `next` must check `ctx.compat.isTargetExclusive(target)` first and call `next(args)` once when the result is not exactly `true` (including false, missing, throw). `ChatRoomChatInputChangeHandler` is not hooked since v1.6.1; R135 runs it synchronously.
- The compatibility gate (`src/shared/addon-compat.js`) caches metadata and refreshes lazily at most once per `ADDON_COMPAT_REFRESH_MS`. Missing/malformed/throwing metadata means "not exclusive".
- Preserve `this`, arguments, return values and base errors. Do not catch or change base errors. Production callbacks use the light hook adapter (`lightHooks: true`): each must isolate its own BCO work errors while base/external errors propagate; the default defensive wrapper is for generic hooks/tests.
- Hooks that always call `next` do not need the gate; still keep their own errors swallowed where the game must not be affected. Production has 18 hooks; eight are gated skip fast paths (`fragmentText`, `GetWrapTextSize`, `ServerSendQueueProcess`, `AssetGetAllAppearanceForCharacter`, `DialogInventorySort`, `InventoryReplaceAppearance`, `CharacterLoadEffect`, `PoseRefresh`). Each target is gated separately; non-helper calls to `CharacterLoadEffect`/`PoseRefresh` delegate with no compat query.
- Do not add non-SDK game function replacements. Passive DOM listeners are allowed only where source proves the need, must be minimal and removed on dispose.
- Dependency-injection ease: controllers accept optional `compat`; when absent in standalone unit tests, old fast paths stay active.

## What to test

1. Gate unit tests with the real vendored SDK: no addon → exclusive; external hook before/after BCO, outer/inner/equal priority → not exclusive; external patch → not exclusive; removal/unload → exclusive after refresh; missing/throwing/malformed metadata → delegate; lazy refresh throttle; detached snapshot; dispose conservative.
2. Built-artifact integration tests: external hooks on every skip target still execute (arguments, return, errors preserved); `ChatRoomChatInputChangeHandler` has no BCO hook and external input hooks plus the base handler run synchronously in the same event with no rAF scheduled; no-addon fast paths still work; late addon is seen after the refresh interval; dispose removes BCO hooks and leaves external hooks intact. `tests/integration/v17.integration.test.js` covers external hooks on `CharacterLoadEffect` and `PoseRefresh` independently (only that target delegates; the other can still hit) and base error propagation. The v1.6.1 live harness simulation (`BCO_V161_ADDON=1`) covers the earlier fast-path targets with the real SDK, but it is still not a real addon install.
3. No per-interaction `getPatchingInfo()` scan, no new timer/listener.

## Compatibility matrix

Update `AI/HOOK-COMPATIBILITY.md` with evidence levels: source inspected, automated simulation, live tested, not tested. Known source facts for CRABS and BCX are in `docs/INTEGRATION-CONTRACT.md`. If an addon (for example BCTweaks) was not inspected or installed, write **NOT TESTED**. Never imply that a passing simulated hook test equals a real addon install.

## Common failures

- Fast path returns without `next`, inner addon hook never runs.
- Gate throws and the hook crashes instead of delegating.
- Test fake without `compat` hides a missing production wire-up; integration tests must use the real gate.
- New hook added without `HOOK_POLICIES` update or with duplicate ownership.
- Treating equal priority as "BCO is always outer".
