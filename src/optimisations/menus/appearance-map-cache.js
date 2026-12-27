/**
 * BCO menu cache: bounded cache for R135 `AssetGetAllAppearanceForCharacter`.
 *
 * Verified against Bondage Club R135 (`Scripts/Asset.js`):
 *   function AssetGetAllAppearanceForCharacter(char) {
 *     const map = new Map();
 *     for (const a of Asset) {
 *       if (a.Group.Family === char.AssetFamily &&
 *           a.Group.IsAppearance() &&
 *           CharacterAppearanceGenderAllowed(a) &&
 *           InventoryAvailable(char, a.Name, a.Group.Name)) {
 *         CommonMapGetOrInsert(map, a.Group.Name, []).push(a);
 *       }
 *     }
 *     return map;
 *   }
 *
 * Inputs read by that function:
 * - `char.AssetFamily` and `char.Inventory` (Group/Name membership checks in
 *   `InventoryAvailable`);
 * - the top-level `Asset` table;
 * - `CurrentModule`/`CurrentScreen` (AvailableLocations prefix checks in
 *   `InventoryAvailable`);
 * - `ChatSearchGetSpace()` (chat-space availability and gender filter) and
 *   `ServerPlayerIsInChatRoom()` (gender filter via
 *   `CharacterAppearanceGenderAllowed`).
 *
 * The cache key includes all of those inputs, so a changed input can never hit
 * an older result. R135 `Asset` is static after `AssetLoadAll` (addons that
 * append assets change `Asset.length`, which is part of the key). R135
 * `AssetLoadAll` can also reassign `Asset = []`, so each entry stores the
 * `Asset` array reference it was built from and a hit requires that same
 * reference (a replaced table with equal length is a miss, never a stale hit).
 * Each cache hit returns a fresh Map with fresh arrays of the same Asset
 * references, so a caller (or addon) can never mutate cached data.
 */

import { BCO_LIMITS } from '../../shared/constants.js';

/** Hook target name. */
export const APPEARANCE_MAP_TARGET = 'AssetGetAllAppearanceForCharacter';

/**
 * R135 `CommonIsObject`: non-null, object, not an array.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Copy a Map of group -> Asset[] deeply enough that mutating the copy cannot
 * change the cached map or arrays. Asset objects are static R135 references and
 * are intentionally shared.
 *
 * @param {Map<unknown, unknown>} map
 * @returns {Map<unknown, unknown>}
 */
function copyMap(map) {
  const copy = new Map();
  for (const [key, value] of map) {
    copy.set(key, Array.isArray(value) ? value.slice() : value);
  }
  return copy;
}

/**
 * Build a cache key for `AssetGetAllAppearanceForCharacter(char)`.
 * Returns null when any required input cannot be read safely; the caller then
 * delegates to the base function without caching.
 *
 * Control characters separate the fields so plausible asset/group names
 * cannot collide. Inventory order is included because it is cheap and makes
 * the key strictly more specific than the base function's membership checks.
 *
 * @param {any} win
 * @param {unknown} char
 * @returns {{ key: string, assetTable: unknown[] } | null}
 */
function computeKey(win, char) {
  if (!win || !isObject(char)) return null;
  const assetTable = win.Asset;
  const currentModule = win.CurrentModule;
  const currentScreen = win.CurrentScreen;
  const getSpace = win.ChatSearchGetSpace;
  const isInChatRoom = win.ServerPlayerIsInChatRoom;
  if (!Array.isArray(assetTable)) return null;
  if (typeof char.AssetFamily !== 'string' || !Array.isArray(char.Inventory)) return null;
  if (typeof currentModule !== 'string' || typeof currentScreen !== 'string') return null;
  if (typeof getSpace !== 'function' || typeof isInChatRoom !== 'function') return null;

  // Call the game's own helpers (not a reimplementation) so their current
  // results are always part of the key.
  const space = getSpace.call(win);
  const inChatRoom = isInChatRoom.call(win);

  let inventorySignature = '';
  const inventory = char.Inventory;
  for (let i = 0; i < inventory.length; i++) {
    const item = inventory[i];
    if (!isObject(item) || typeof item.Group !== 'string' || typeof item.Name !== 'string') {
      return null;
    }
    inventorySignature += item.Group + '\u0001' + item.Name + '\u0002';
  }

  return {
    key: [
      char.AssetFamily,
      currentModule,
      currentScreen,
      String(space),
      inChatRoom ? '1' : '0',
      String(assetTable.length),
      inventorySignature,
    ].join('\u0003'),
    assetTable,
  };
}

/**
 * Create the `AssetGetAllAppearanceForCharacter` cache controller.
 *
 * @param {{ win?: any, limit?: number }} [options]
 */
export function createAppearanceMapCache({ win = null, limit = BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES } = {}) {
  const maxEntries =
    Number.isFinite(limit) && limit >= 1
      ? Math.floor(limit)
      : BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES;

  /** @type {{ key: string, assetTable: unknown[], map: Map<unknown, unknown> }[]} Oldest first, newest last. */
  let entries = [];
  let hits = 0;
  let misses = 0;
  let evictions = 0;
  let bypasses = 0;
  let disposed = false;

  /**
   * Look up an entry and mark it newest on a hit (LRU).
   *
   * @param {string} key
   * @param {unknown[]} assetTable
   * @returns {{ key: string, assetTable: unknown[], map: Map<unknown, unknown> } | null}
   */
  function lookup(key, assetTable) {
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].key !== key || entries[i].assetTable !== assetTable) continue;
      const [entry] = entries.splice(i, 1);
      entries.push(entry);
      return entry;
    }
    return null;
  }

  return {
    target: APPEARANCE_MAP_TARGET,

    /**
     * Mod SDK hook callback.
     *
     * @this {unknown}
     * @param {unknown[]} args
     * @param {(args: unknown[]) => unknown} next
     */
    hook(args, next) {
      if (disposed) return next(args);

      let computed = null;
      try {
        computed = computeKey(win, args ? args[0] : undefined);
      } catch {
        computed = null;
      }

      if (computed === null) {
        bypasses += 1;
        return next(args);
      }
      const { key, assetTable } = computed;

      try {
        const entry = lookup(key, assetTable);
        if (entry !== null) {
          const copy = copyMap(entry.map);
          hits += 1;
          return copy;
        }
      } catch {
        // A cache lookup problem must never break the game; fall through to base.
      }

      const result = next(args);
      misses += 1;
      try {
        if (result instanceof Map) {
          // Replace any entry with the same key (for example an older table
          // reference) so stale entries never occupy the bounded cache.
          for (let i = entries.length - 1; i >= 0; i--) {
            if (entries[i].key === key) entries.splice(i, 1);
          }
          entries.push({ key, assetTable, map: copyMap(result) });
          if (entries.length > maxEntries) {
            entries.shift();
            evictions += 1;
          }
        }
      } catch {
        // Storing is best-effort and must never affect the returned result.
      }
      return result;
    },

    /** Drop cached entries without touching counters or hook state. */
    clear() {
      entries = [];
    },

    /** Clear entries and reset all stats. Idempotent. */
    dispose() {
      disposed = true;
      entries = [];
      hits = 0;
      misses = 0;
      evictions = 0;
      bypasses = 0;
    },

    getStats() {
      return {
        size: entries.length,
        limit: maxEntries,
        hits,
        misses,
        evictions,
        bypasses,
      };
    },
  };
}
