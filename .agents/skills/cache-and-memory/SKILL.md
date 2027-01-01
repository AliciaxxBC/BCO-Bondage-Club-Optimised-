---
name: cache-and-memory
description: Use when adding, changing or auditing BCO caches, byte accounting, invalidation and memory bounds. Keeps caches cheap, correct and bounded.
---

# Cache and Memory

Use this skill for cache-manager, text/menu/helper caches or memory questions.

## Cache admission

Add or keep a cache only when:
- the base computation is expensive and frequently reused;
- a hit is much cheaper than the base call and does not build large keys or clone whole structures without need (fresh copies required by the game contract are an exception);
- invalidation is clear and complete;
- the structure is bounded by a constant in `src/shared/constants.js`.

If a cache costs more CPU than it saves, narrow or remove it. A cache must never be kept only to improve a synthetic benchmark.

## BCO caches and ownership

| Cache | Manager id / scope | Bound | Invalidation |
| --- | --- | --- | --- |
| `fragmentText` lines | `rendering-text.wrap` / session | 2,048 entries | Key = font + text + width; clear/dispose; compat gate delegates; accounting syncs only when size/bytes change (v1.8.0) |
| `GetWrapTextSize` final font | `rendering-text.wrapSize` / session | 2,048 entries | Key = font + text + width + maxLine; miss/base error stores nothing; accounting syncs only when size/bytes change |
| `AssetGetAllAppearanceForCharacter` maps | `menu-cache.appearance` / room | 16 entries LRU | Stored structured inputs (inventory items, font/module/screen/chat space), asset table ref/length, room leave, dispose; hits return fresh Map/arrays |
| `InventoryReplaceAppearance` helper snapshot | `menu-cache.replaceAppearance` / session | WeakMap per helper | Any input/output ref/order/asset/normalization change; new successful base call replaces snapshot; shared input/output items tracked |
| Helper `CharacterLoadEffect`/`PoseRefresh` snapshots | `menu-cache.helperDerived` / session | One small WeakMap record per helper (estimated bytes include pose catalog) | Only `InventoryAllow`; any helper item/asset/property/`AllowActivePose`/`SetPose`/`ActivePose`/pose-definition/catalog-category change, invalid pose input, base error, `clear()` or dispose; dependency-aware previous `PoseMapping` fallback (NaN-safe); hits return fresh arrays/objects; truthy `BodyHands` hits replay the legacy delete on the validated old mapping (v1.7.1); empty effect input arrays reuse one frozen internal array (v1.8.0) |

The cache manager (`src/shared/cache-manager.js`) owns no data; providers register `getStats` and `trimTo`/`clear` callbacks. Eviction runs only over budget, by lowest priority, least recent report, then largest. `snapshot()` is exposed at `BCO.getDiagnostics().caches`. Categories since v1.8.0: `menu`, `appearance`, `text` only; the `images` and `warmup` categories were removed with the dead preview-warming experiment.

## Memory rules

- 300 MiB total and category budgets are **soft headroom and an upper guardrail**, never an allocation target. Never create dummy data or force GC. Since v1.8.0 the category budgets are 120 MiB menu, 120 MiB appearance and 60 MiB text.
- Shipped production caches stay far below the total. `rendering-text.wrap`, `rendering-text.wrapSize`, `menu-cache.appearance`, `menu-cache.replaceAppearance` and `menu-cache.helperDerived` are registered; the `menu` category has no providers.
- `Online-*` character reuse is bounded by `ONLINE_CHARACTER_CACHE_LIMIT` (128): normal room leave keeps reuse up to the limit and calls base cleanup above it. Chat retention's 50–74 active DOM window and 300-record archive are bounded state.
- Report BCO-managed estimates separately from JS heap and browser memory APIs. `browserMemory` is optional, read-only and never drives control flow.
- Never touch game-owned caches: no deleting, clearing, unloading or creating duplicate `Image` objects. There is no image-warming code; preview warming was removed from production in v1.5.1 and its unused source was deleted in v1.8.0.
- Room-scoped data is cleared on real room leave (`ChatRoomData == null`); session data stays. Dispose clears all BCO state and unregisters providers.

## Invalidation checklist

Inventory changes, appearance changes, asset table replacement/mutation, addon asset mutation, module/screen change, chat space change, room change, game version change, dispose/re-init. When validity cannot be proven cheaply, call the base function.

## Tests and evidence

- Unit tests for hit/miss, fresh copies, bounds/eviction, invalidation, copy safety, room leave, clearCache, dispose/re-init and manager snapshots.
- Check `tests/menus/helper-derived-cache.test.js`, `tests/integration/v17.integration.test.js`, `tests/memory/v14-cache-lifecycle.test.js`, `tests/memory/v13-menu-cache-lifecycle.test.js`, `tests/cache/cache-manager.test.js`, `tests/menus/`, `tests/rendering/`.
- Current cache/helper evidence is in `benchmarks/v1.8-live-results.md` (headless R135, not logged in). Live heap is not a BCO cache measurement; label it whole-page and limited.
