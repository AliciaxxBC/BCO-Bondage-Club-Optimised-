---
name: cache-and-memory
description: Use when adding, changing or auditing BCO caches, byte accounting, invalidation and warm-up bounds. Keeps caches cheap, correct and bounded.
---

# Cache and Memory

Use this skill for cache-manager, text/menu caches, warm-up state or memory questions.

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
| `fragmentText` lines | `rendering-text.wrap` / session | 2,048 entries | Key = font + text + width; clear/dispose; compat gate delegates |
| `GetWrapTextSize` final font | `rendering-text.wrapSize` / session | 2,048 entries | Key = font + text + width + maxLine; miss/base error stores nothing |
| `AssetGetAllAppearanceForCharacter` maps | `menu-cache.appearance` / room | 16 entries LRU | Stored structured inputs (inventory items, font/module/screen/chat space), asset table ref/length, room leave, dispose; hits return fresh Map/arrays |
| `InventoryReplaceAppearance` helper snapshot | `menu-cache.replaceAppearance` / session | WeakMap per helper | Any input/output ref/order/asset/normalization change; new successful base call replaces snapshot; v1.6 tracks shared input/output items and assets in the snapshot (same bound) |
| Helper `CharacterLoadEffect`/`PoseRefresh` snapshots | `menu-cache.helperDerived` / session | One small WeakMap record per helper (estimated bytes include pose catalog) | Only `InventoryAllow`; any helper item/asset/property/`AllowActivePose`/`SetPose`/`ActivePose`/pose-definition/catalog-category change, invalid pose input, truthy `BodyHands`, base error, `clear()` or dispose; dependency-aware previous `PoseMapping` fallback (NaN-safe); hits return fresh arrays/objects |
| Image warm queue/tracking | `image-warm.images` / room | 64 pending, 256 tracked, 110 MiB estimated | Context/group/build change, room leave, dispose; game cache untouched |
| Warm-up scheduler | not a data cache | one handle | Cancel on stale context/room/dispose |

The cache manager (`src/shared/cache-manager.js`) owns no data; providers register `getStats` and `trimTo`/`clear` callbacks. Eviction runs only over budget, by lowest priority, least recent report, then largest. `snapshot()` is exposed at `BCO.getDiagnostics().caches`.

## Memory rules

- 300 MiB total and category budgets are **soft headroom and an upper guardrail**, never an allocation target. Never create dummy data or force GC.
- Shipped production caches stay far below the total. In v1.7.0 `rendering-text.wrap`, `rendering-text.wrapSize`, `menu-cache.appearance`, `menu-cache.replaceAppearance` and `menu-cache.helperDerived` are registered; the `menu`, `images` and `warmup` categories have no providers (the optional disabled `warmup` source would register an `images` provider).
- v1.6 added no cache; v1.7.0 adds one session provider `menu-cache.helperDerived` (category `appearance`, priority HOT/3) with one small WeakMap snapshot per helper. Its effect/pose snapshots return fresh outputs, never cache invalid pose input, and are dropped on base error/`clear()`/`dispose()`. Chat retention's 50–74 active DOM window and 300-record archive are unchanged bounded state; empty queries must not allocate signature strings or maps.
- Image byte estimate is `width * height * 4` for loaded entries; it is a rough estimate, not measured RAM.
- Report BCO-managed estimates separately from JS heap and browser memory APIs. `browserMemory` is optional, read-only and never drives control flow.
- Never touch game-owned caches: no deleting, clearing, unloading or creating duplicate `Image` objects. `image-warm` only calls `win.DrawGetImage`/`DrawImageCache.get`.
- Room-scoped data is cleared on real room leave (`ChatRoomData == null`); session data stays. Dispose clears all BCO state and unregisters providers.

## Invalidation checklist

Inventory changes, appearance changes, asset table replacement/mutation, addon asset mutation, module/screen change, chat space change, room change, game version change, dispose/re-init. When validity cannot be proven cheaply, call the base function.

## Tests and evidence

- Unit tests for hit/miss, fresh copies, bounds/eviction, invalidation, copy safety, room leave, clearCache, dispose/re-init and manager snapshots.
- Check `tests/menus/helper-derived-cache.test.js`, `tests/integration/v17.integration.test.js`, `tests/memory/v14-cache-lifecycle.test.js`, `tests/memory/v13-menu-cache-lifecycle.test.js`, `tests/cache/`, `tests/menus/`, `tests/rendering/`, `tests/images/`, `tests/warmup/`.
- Node synthetic benchmark (`scripts/benchmark-v15.mjs`) for cache overhead. Live heap is not a BCO cache measurement; label it whole-page and limited.
