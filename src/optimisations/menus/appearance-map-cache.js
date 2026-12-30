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
 *
 * v1.4 adds a larger bounded capacity (16 entries, from `BCO_LIMITS`), a rough
 * per-entry byte estimate for the central cache-budget manager, and optional
 * manager registration (`ctx.caches`, id `menu-cache.appearance`). Cache
 * semantics, validity and copy-on-return behaviour are unchanged.
 */

import { BCO_LIMITS } from '../../shared/constants.js';
import { CACHE_CATEGORIES, CACHE_PRIORITIES } from '../../shared/cache-manager.js';
import { targetIsExclusive } from './compat-gate.js';

/** Hook target name. */
export const APPEARANCE_MAP_TARGET = 'AssetGetAllAppearanceForCharacter';

/** Cache-manager registration metadata (values match src/shared/cache-manager.js). */
const CACHE_ID = 'menu-cache.appearance';
const CACHE_SCOPE = 'room';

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
 * Rough byte estimate for one cached appearance map entry. Assets themselves
 * are shared game references and are not counted; this estimates the map,
 * keys, group arrays and reference slots owned by BCO.
 *
 * Formula: key.length * 2 + 96 + group count * 24 + total references * 8.
 *
 * @param {string} key
 * @param {Map<unknown, unknown>} map
 * @returns {number}
 */
function estimateEntryBytes(key, map) {
  let references = 0;
  for (const value of map.values()) {
    references += Array.isArray(value) ? value.length : value === undefined || value === null ? 0 : 1;
  }
  return key.length * 2 + 96 + map.size * 24 + references * 8;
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
 * @param {{ win?: any, limit?: number, cacheManager?: any, compat?: any }} [options]
 */
export function createAppearanceMapCache({
  win = null,
  limit = BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
  cacheManager = null,
  compat = null,
} = {}) {
  const maxEntries =
    Number.isFinite(limit) && limit >= 1
      ? Math.floor(limit)
      : BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES;

  /** @type {{ key: string, assetTable: unknown[], map: Map<unknown, unknown>, bytes: number }[]} Oldest first, newest last. */
  let entries = [];
  let estimatedBytes = 0;
  let hits = 0;
  let misses = 0;
  let evictions = 0;
  let bypasses = 0;
  let disposed = false;
  /** @type {{ report?: (bytes: number, entries?: number) => void, unregister?: () => void } | null} */
  let managerHandle = null;

  /** Report current bytes/entries to the central cache manager, if any. */
  function reportToManager() {
    if (!managerHandle || typeof managerHandle.report !== 'function') return;
    try {
      managerHandle.report(estimatedBytes, entries.length);
    } catch {
      // Accounting failures must never break the game or the cache.
    }
  }

  /** Drop every cached entry and update accounting. Counters are untouched. */
  function clearEntries() {
    entries = [];
    estimatedBytes = 0;
    reportToManager();
  }

  if (cacheManager && typeof cacheManager.register === 'function') {
    try {
      managerHandle = cacheManager.register({
        id: CACHE_ID,
        category: CACHE_CATEGORIES.APPEARANCE,
        priority: CACHE_PRIORITIES.HOT,
        scope: CACHE_SCOPE,
        getStats: () => ({
          bytes: estimatedBytes,
          entries: entries.length,
          hits,
          misses,
          evictions,
          bypasses,
        }),
        trimTo: () => {
          clearEntries();
        },
        clear: () => {
          clearEntries();
        },
      });
      if (!managerHandle) managerHandle = null;
    } catch {
      managerHandle = null;
    }
  }

  /**
   * Look up an entry and mark it newest on a hit (LRU).
   *
   * @param {string} key
   * @param {unknown[]} assetTable
   * @returns {{ key: string, assetTable: unknown[], map: Map<unknown, unknown>, bytes: number } | null}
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
      if (!targetIsExclusive(compat, APPEARANCE_MAP_TARGET)) {
        bypasses += 1;
        return next(args);
      }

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
            if (entries[i].key === key) {
              estimatedBytes -= entries[i].bytes;
              entries.splice(i, 1);
            }
          }
          const bytes = estimateEntryBytes(key, result);
          entries.push({ key, assetTable, map: copyMap(result), bytes });
          estimatedBytes += bytes;
          if (entries.length > maxEntries) {
            const evicted = entries.shift();
            if (evicted) estimatedBytes -= evicted.bytes;
            evictions += 1;
          }
          if (estimatedBytes < 0) estimatedBytes = 0;
          reportToManager();
        }
      } catch {
        // Storing is best-effort and must never affect the returned result.
      }
      return result;
    },

    /** Drop cached entries without touching counters or hook state. */
    clear() {
      clearEntries();
    },

    /** Clear entries and reset all stats. Idempotent. */
    dispose() {
      disposed = true;
      clearEntries();
      hits = 0;
      misses = 0;
      evictions = 0;
      bypasses = 0;
      if (managerHandle) {
        const handle = managerHandle;
        managerHandle = null;
        try {
          if (typeof handle.unregister === 'function') handle.unregister();
        } catch {
          // Unregistering is best-effort.
        }
      }
    },

    getStats() {
      return {
        size: entries.length,
        limit: maxEntries,
        hits,
        misses,
        evictions,
        bypasses,
        estimatedBytes,
      };
    },
  };
}
