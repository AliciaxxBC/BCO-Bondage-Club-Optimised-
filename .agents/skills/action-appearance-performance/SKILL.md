---
name: action-appearance-performance
description: Use when investigating or changing BCO item selection, equip, removal, restraint actions, appearance replacement, CharacterRefresh, helper CharacterLoadEffect/PoseRefresh caching or inventory/menu fast paths. Covers R135 action costs and safe optimisation limits.
---

# Action and Appearance Performance

Use this skill for item actions, appearance changes and shared menu fast paths that affect actions. Preserve validation, permissions, locks, restraint state, callbacks, canvas refresh and addon hooks.

## Verified R135 equip and action paths

- Appearance equip click: `InventoryAllow` -> `InventoryDisallow` (`InventoryReplaceAppearance` for the `InventoryAllow` helper, `CharacterLoadEffect`, `PoseRefresh`) -> `CharacterAppearanceSetItem` -> `CharacterRefresh` -> `DialogInventoryBuild` -> `AppearancePreviewBuild` -> `AppearanceMenuBuild`.
- Dialog grid reload: `_ReloadButtonGrid` / `GetClickStatus` run `InventoryDisallow` per item; `DialogStruggleStop` success applies via `InventoryRemove` + `InventoryWear` + `CharacterRefresh`, then reloads.
- `DialogInventoryBuild` calls `DialogInventorySort`. `AssetGetAllAppearanceForCharacter` builds grouped appearance maps from `Character.Inventory`, screen and chat-space state.
- `CharacterRefresh` (~50-60 ms median in the headless R135 harness) and canvas drawing are required game work. BCO must not cache or skip them.

## What BCO optimises safely

1. `AssetGetAllAppearanceForCharacter`: bounded 16-entry LRU cache, fresh Map/arrays on hit, single-pass direct input validation/compare including `Asset` table length, in-place LRU move and no temporary arrays on hits. No signature string on hits.
2. `DialogInventorySort`: one reused bound `Intl.Collator` comparator created once per call, in-place sort, same order and `undefined` return.
3. `InventoryReplaceAppearance`: narrow `InventoryAllow` helper snapshot only. Validate exact item references/order/assets and normalization conditions in one pass; skip only when the base would not mutate or log. Snapshot captures incoming input, output appearance and shared input/output items so helper hits do not re-map shared assets. Slow-path Asset membership uses a cached Set keyed by table identity/length/anchors (v1.7.1).
4. Helper derived-state cache (v1.7.0; BodyHands fix v1.7.1; unchanged v1.8.0): `CharacterLoadEffect` and `PoseRefresh` cache only the shared `InventoryAllow` helper (`CharacterID === 'InventoryAllow'`). Validate helper items/assets, effective `Property.Effect`/`Attribute`, `AllowActivePose`/`SetPose`, `ActivePose`, pose validity, `PoseRecord`, full `PoseFemale3DCG` category sequence and dependency-aware previous `PoseMapping` fallback (NaN-safe). A truthy current `BodyHands` is validated and hits replay R135's exact legacy delete on the old mapping object before fresh output copies are assigned (throw → base; do not blanket-delegate). Pose validation checks appearance/active pose before catalog; inputs are read after a successful base (old pose fallback values before base); empty effect input arrays reuse one frozen internal array (v1.8.0); invalid pose input is never cached; hits return fresh arrays/objects; base errors propagate and drop the snapshot. Non-helper calls delegate untouched. Provider `menu-cache.helperDerived` is session scope, HOT/3, and stats expose per-target `fastPathHits`/`baseCalls` plus `estimatedBytes`.
5. Compatibility gate: all five `menu-cache` fast paths (`AssetGetAllAppearanceForCharacter`, `DialogInventorySort`, `InventoryReplaceAppearance`, `CharacterLoadEffect`, `PoseRefresh`) delegate `next(args)` when another mod hooks or patches the target, or metadata is missing/malformed; each target is checked separately. Never scan `getPatchingInfo()` per interaction.

## What must not be done

- **No preview-image warming.** R135 `ImageCache._refreshCharactersForImage` marks characters wearing a loaded asset `MustDraw = true`; background preview decode/load causes extra redraws during play. Production has no `warmup` module, no `DialogInventoryBuild` hook and no warm-up listeners/idle callbacks; v1.8.0 deleted the unused experiment source, tests and image limits/cache categories.
- Never skip `CharacterRefresh`, `InventoryAllow` validation, restraint checks or required refresh order. `CharacterLoadEffect` and `PoseRefresh` may skip base work only for the unchanged `InventoryAllow` helper snapshot; every other character or changed/invalid input must run the base.
- Do not cache `InventoryAllow` beyond the verified helper snapshots (`InventoryReplaceAppearance` plus helper `CharacterLoadEffect`/`PoseRefresh`); changed helper appearance, inputs, options or assets must run the base.
- Do not build full-inventory strings/signatures or clone arrays on every fast-path hit.
- Do not add hooks on item-action paths without source proof and a bounded, gated design; production stays 7 modules / 18 hooks with 8 gated skip fast paths.

## Remaining costs and honest reporting

In the headless R135 harness most equip time is base-game `CharacterRefresh` and DOM construction in `DialogInventoryBuild`; BCO saves sorting/map/helper work but cannot make required canvas work disappear. The v1.6.1-style harness records one base `CharacterRefresh` per ordinary action and BCO adds no refresh calls; the focused harness (`scripts/benchmark-live-v17.mjs`) covers cached helper `CharacterLoadEffect`/`PoseRefresh`, and with `BCO_V17_EXTRA=1` covers a real BodyHands asset pair and cold helper misses. Final 3-run v1.8.0 results and the probe are in `benchmarks/v1.8-live-results.md`; historical v1.7.1 results remain in `benchmarks/v1.7.1-live-results.md` and v1.7 in `benchmarks/v1.7-live-results.md`. Separate local script time from canvas/browser work and network/server latency. Scripted struggle-apply approximation is not the real `DialogStruggleStop` minigame flow.

## Verification

- Unit: `npx vitest run tests/menus tests/memory`; focused helper cache `tests/menus/helper-derived-cache.test.js`.
- Integration: `tests/menus/equip-flow.test.js`, `tests/integration/v17.integration.test.js`, `tests/integration/bco.integration.test.js`, `tests/integration/v15-addon-compat.test.js`.
- Check helper hit/miss equality, fresh outputs, non-helper zero counters/compat reads, invalid-pose/base-log preservation, catalog/pose-definition invalidation, appearance/sort equality, external-hook delegation per target, option/output mutation fallback, cache bounds and lifecycle clearing.
- Live-page harnesses: `scripts/benchmark-live-v17.mjs` focuses on the other-player/helper validation and restriction-apply path (synthetic player and synthetic online target, not logged in); `scripts/benchmark-live-v161.mjs` measures chat/action equip total and first-frame wait, `CharacterRefresh` call counts, `DialogInventoryBuild`, `InventoryAllow`, selection/remove/wear/refresh/rebuild, restraint-apply approximation, map/sort repeats and counters. Report medians/p95 and evidence level; mark live logged-in play **NOT TESTED** unless observed.
