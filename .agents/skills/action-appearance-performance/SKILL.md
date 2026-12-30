---
name: action-appearance-performance
description: Use when investigating or changing BCO item selection, equip, removal, restraint actions, appearance replacement, CharacterRefresh or inventory/menu fast paths. Covers R135 action costs and safe optimisation limits.
---

# Action and Appearance Performance

Use this skill for item actions, appearance changes and shared menu fast paths that affect actions. Preserve validation, permissions, locks, restraint state, callbacks, canvas refresh and addon hooks.

## Verified R135 equip and action paths

- Appearance equip click: `InventoryAllow` -> `InventoryDisallow` (`InventoryReplaceAppearance` for the `InventoryAllow` helper, `CharacterLoadEffect`, `PoseRefresh`) -> `CharacterAppearanceSetItem` -> `CharacterRefresh` -> `DialogInventoryBuild` -> `AppearancePreviewBuild` -> `AppearanceMenuBuild`.
- Dialog grid reload: `_ReloadButtonGrid` / `GetClickStatus` run `InventoryDisallow` per item; `DialogStruggleStop` success applies via `InventoryRemove` + `InventoryWear` + `CharacterRefresh`, then reloads.
- `DialogInventoryBuild` calls `DialogInventorySort`. `AssetGetAllAppearanceForCharacter` builds grouped appearance maps from `Character.Inventory`, screen and chat-space state.
- `CharacterRefresh` (~50-60 ms median in the headless R135 harness) and canvas drawing are required game work. BCO must not cache or skip them.

## What BCO optimises safely

1. `AssetGetAllAppearanceForCharacter`: bounded 16-entry LRU cache, fresh Map/arrays on hit, single-pass direct input validation/compare including `Asset` table length, in-place LRU move and no temporary arrays on hits. No signature string on hits. Measured hit: 420-item inventory ~11.7 → ~8.8 µs/call in the synthetic fixture (v1.6.1 worker probe, not live gameplay).
2. `DialogInventorySort`: one reused bound `Intl.Collator` comparator created once per call, in-place sort, same order and `undefined` return.
3. `InventoryReplaceAppearance`: narrow `InventoryAllow` helper snapshot only. Validate exact item references/order/assets and normalization conditions in one pass; skip only when the base would not mutate or log. Snapshot captures incoming input, output appearance and shared input/output items so helper hits do not re-map shared assets.
4. Compatibility gate: all three fast paths delegate `next(args)` when another mod hooks or patches the target, or metadata is missing/malformed. Never scan `getPatchingInfo()` per interaction.

## What must not be done

- **No preview-image warming in production.** R135 `ImageCache._refreshCharactersForImage` marks characters wearing a loaded asset `MustDraw = true`; background preview decode/load causes extra redraws during play. Production has no `warmup` import, no `DialogInventoryBuild` hook, no warm-up listeners/idle callbacks. Source and tests remain optional and disabled.
- Never skip `CharacterRefresh`, `CharacterLoadEffect`, `PoseRefresh`, `InventoryAllow` validation, restraint checks or required refresh order.
- Do not cache `InventoryAllow` beyond the verified helper snapshot; changed characters, inputs, options or assets must run the base.
- Do not build full-inventory strings/signatures or clone arrays on every fast-path hit.
- Do not add hooks on item-action paths without source proof and a bounded, gated design; production stays 7 modules / 16 hooks.

## Remaining costs and honest reporting

In the headless R135 harness most equip time is base-game `CharacterRefresh` and DOM construction in `DialogInventoryBuild`; BCO saves sorting/map/helper work but cannot make required canvas work disappear. The v1.6.1 harness records one base `CharacterRefresh` per ordinary action and BCO adds no refresh calls. Separate local script time from canvas/browser work and network/server latency. Scripted struggle-apply approximation is not the real `DialogStruggleStop` minigame flow.

## Verification

- Unit: `npx vitest run tests/menus tests/memory`.
- Integration: `tests/menus/equip-flow.test.js`, `tests/integration/bco.integration.test.js`, `tests/integration/v15-addon-compat.test.js`.
- Check helper hit/miss equality, appearance/sort equality, external-hook delegation, option/output mutation fallback, cache bounds and room-leave clearing.
- Live-page harness: `scripts/benchmark-live-v161.mjs` measures equip total and first-frame wait, `CharacterRefresh` call counts, `DialogInventoryBuild`, `InventoryAllow`, selection/remove/wear/refresh/rebuild, restraint-apply approximation, map/sort repeats and counters on the real R135 page with a synthetic player, not logged in. `scripts/benchmark-live-v16.mjs` is historical. Report medians/p95 and evidence level; mark live logged-in play **NOT TESTED** unless observed.
