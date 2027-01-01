# Workflow — Addon Compatibility Review

Goal: make sure BCO never silently skips another addon's code or removes legitimate SDK behaviour.

## 1. Know the SDK contract

Read [`../HOOK-COMPATIBILITY.md`](../HOOK-COMPATIBILITY.md) and the official SDK (`tests/vendor/bcmodsdk-1.2.0.js`) when needed.

- BCO registers one mod and hooks only through `api.hookFunction` via `ctx.hook`.
- SDK orders hooks by descending priority; higher priority is outer. Equal priority keeps registration order (first registered is outer).
- If a BCO hook returns without calling `next(args)`, all inner hooks and the base function are skipped.
- `bcModSdk.getPatchingInfo()` returns a Map keyed by target with `hookedByMods` and `patchedByMods`.

## 2. List every BCO hook and whether it can skip `next`

Use `src/core/hooks.js` (`HOOK_POLICIES`) and the table in `AI/HOOK-COMPATIBILITY.md`. For each hook:

- target, priority, module, purpose;
- can it skip `next`? On what condition?
- does the fast path check `ctx.compat.isTargetExclusive(target)` before skipping?
- does delegation preserve `this`, args, return value and base errors?
- does the hook itself always call `next` once and return/throw unchanged?

## 3. Inspect affected addons where source is available

Known source-inspected facts live in `docs/INTEGRATION-CONTRACT.md` (CRABS, BCX). Update that file when a new fact is established.

- Check whether the addon hooks any BCO target or any game function inside a skipped fast-path region.
- Pay special attention to: `AssetGetAllAppearanceForCharacter`, `DialogInventorySort`, `InventoryReplaceAppearance`, `CharacterLoadEffect`, `PoseRefresh`, `DialogInventoryBuild`, `fragmentText`, `GetWrapTextSize`, `ServerSendQueueProcess`, `CharacterRefresh`, `InventoryWear`, `InventoryRemove`, `DrawGetImage`, `DrawImageCache.get`. Since v1.7.0 `CharacterLoadEffect` and `PoseRefresh` are gated skip fast paths for the `InventoryAllow` helper only; an external hook on either target must make BCO delegate that target while the other target may still hit. v1.7.1 replays the R135 legacy `BodyHands` delete inside a gated hit instead of delegating; check that a delegated target still calls `next(args)` once and keeps base errors unchanged.
- If an addon source is unavailable (for example BCTweaks unless verified), state **NOT TESTED** and do not claim compatibility.
- Do not overwrite another addon's hooks, change priorities at runtime or register duplicate SDK hooks.

## 4. Verify the gate

- Unit tests for the gate (real vendored SDK where possible): no external hook → exclusive true; external hook before/after BCO, outer/inner/equal priority → false for that target only; external patch → false; hook removed/unloaded → true after refresh; missing/throwing/malformed metadata → false (delegate); lazy refresh throttled by `ADDON_COMPAT_REFRESH_MS`; snapshot detached; dispose conservative.
- Integration tests on the built userscript: simulated external addon hooks on every fast-path target still run (delegation) with args/result/errors preserved; no-addon fast paths still work; external error propagates; late addon is detected after the refresh interval; dispose removes BCO hooks and leaves external hooks intact.
- Check that the gate adds no timers/listeners and no per-interaction `getPatchingInfo()` scan.

## 5. Evidence matrix

Update the matrix in `AI/HOOK-COMPATIBILITY.md` separating:

- source inspected (file/version or documented fact source);
- automated simulation (unit/integration tests);
- live tested (real addon install / logged-in session);
- not tested.

Real CRABS/BCX/BCTweaks installs and logged-in gameplay are usually **NOT TESTED**; say so plainly.

## 6. Completion criteria

- Every hook that can skip `next` is gated and tested.
- No BCO hook can silently drop an unknown addon hook.
- Compatibility matrix updated with evidence levels; remaining risks (for example late-addon refresh window) documented.
