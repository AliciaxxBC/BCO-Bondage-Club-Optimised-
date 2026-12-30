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
 * Validate every inventory entry on a cache miss, without building a key
 * string. A cache hit validates and compares in one pass instead.
 *
 * @param {unknown[]} inventory
 * @returns {boolean}
 */
function inventoryIsValid(inventory) {
  for (let i = 0; i < inventory.length; i++) {
    const item = inventory[i];
    if (!isObject(item) || typeof item.Group !== 'string' || typeof item.Name !== 'string') {
      return false;
    }
  }
  return true;
}

/**
 * Validate the inventory and compare it with one cached entry in a single
 * pass. Returns false for a changed item, a malformed item or an invalid
 * Group/Name, so a hit can never skip validation. The caller validates the
 * whole inventory again only after a miss, before caching a new result.
 *
 * @param {any} entry
 * @param {unknown[]} inventory
 * @returns {boolean}
 */
function entryMatchesInventory(entry, inventory) {
  const groups = entry.groups;
  const names = entry.names;
  for (let i = 0; i < inventory.length; i++) {
    const item = inventory[i];
    if (!isObject(item) || typeof item.Group !== 'string' || typeof item.Name !== 'string') {
      return false;
    }
    if (item.Group !== groups[i] || item.Name !== names[i]) return false;
  }
  return true;
}

/**
 * Build the stored key string and input snapshots for a cache miss.
 *
 * @param {string} assetFamily
 * @param {string} currentModule
 * @param {string} currentScreen
 * @param {string} spaceText
 * @param {string} roomFlag
 * @param {unknown[]} assetTable
 * @param {unknown[]} inventory
 * @param {number} inventoryLength
 * @returns {{ key: string, groups: string[], names: string[] }}
 */
function buildStoredKey(
  assetFamily,
  currentModule,
  currentScreen,
  spaceText,
  roomFlag,
  assetTable,
  inventory,
  inventoryLength,
) {
  const groups = new Array(inventoryLength);
  const names = new Array(inventoryLength);
  let inventorySignature = '';
  for (let i = 0; i < inventoryLength; i++) {
    const item = inventory[i];
    groups[i] = item.Group;
    names[i] = item.Name;
    inventorySignature += item.Group + '\u0001' + item.Name + '\u0002';
  }
  return {
    key: [
      assetFamily,
      currentModule,
      currentScreen,
      spaceText,
      roomFlag,
      String(assetTable.length),
      inventorySignature,
    ].join('\u0003'),
    groups,
    names,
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

  /** @type {{ key: string, groups: string[], names: string[], inventoryLength: number, assetTable: unknown[], assetFamily: string, currentModule: string, currentScreen: string, spaceText: string, roomFlag: string, map: Map<unknown, unknown>, bytes: number }[]} Oldest first, newest last. */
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
   * Mark entry index `index` as newest (LRU) without allocating a new array.
   * The cache holds at most 16 entries.
   *
   * @param {number} index
   */
  function moveToNewest(index) {
    const last = entries.length - 1;
    if (index === last) return;
    const entry = entries[index];
    for (let i = index; i < last; i++) entries[i] = entries[i + 1];
    entries[last] = entry;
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

      // Read inputs into primitives so a cache hit allocates no input object
      // and no key string. Hostile getters or missing helpers bypass the cache.
      let assetTable = null;
      let assetFamily = '';
      let currentModule = '';
      let currentScreen = '';
      let spaceText = '';
      let roomFlag = '';
      let inventory = null;
      let inventoryLength = 0;
      let readable = false;
      try {
        const char = args ? args[0] : undefined;
        if (win && isObject(char)) {
          assetTable = win.Asset;
          currentModule = win.CurrentModule;
          currentScreen = win.CurrentScreen;
          const getSpace = win.ChatSearchGetSpace;
          const isInChatRoom = win.ServerPlayerIsInChatRoom;
          if (
            Array.isArray(assetTable) &&
            typeof char.AssetFamily === 'string' &&
            Array.isArray(char.Inventory) &&
            typeof currentModule === 'string' &&
            typeof currentScreen === 'string' &&
            typeof getSpace === 'function' &&
            typeof isInChatRoom === 'function'
          ) {
            inventory = char.Inventory;
            assetFamily = char.AssetFamily;
            inventoryLength = inventory.length;
            // Call the game's own helpers (not a reimplementation) so their
            // current results are always part of the key.
            spaceText = String(getSpace.call(win));
            roomFlag = isInChatRoom.call(win) ? '1' : '0';
            readable = true;
          }
        }
      } catch {
        readable = false;
      }

      if (!readable) {
        bypasses += 1;
        return next(args);
      }

      // One pass per candidate entry validates the inventory and compares it
      // with the stored Group/Name snapshots. The header check is allocation
      // free and rejects other screens/inventories before touching items.
      try {
        const assetLength = assetTable.length;
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i];
          if (
            entry.assetTable !== assetTable ||
            entry.assetLength !== assetLength ||
            entry.assetFamily !== assetFamily ||
            entry.currentModule !== currentModule ||
            entry.currentScreen !== currentScreen ||
            entry.spaceText !== spaceText ||
            entry.roomFlag !== roomFlag ||
            entry.inventoryLength !== inventoryLength
          ) {
            continue;
          }
          if (!entryMatchesInventory(entry, inventory)) continue;
          const copy = copyMap(entry.map);
          moveToNewest(i);
          hits += 1;
          return copy;
        }
      } catch {
        // A cache lookup problem must never break the game; fall through to base.
      }

      // Miss: validate the full inventory once before calling and caching the
      // base result so malformed entries always bypass the cache.
      let valid = false;
      try {
        valid = inventoryIsValid(inventory);
      } catch {
        valid = false;
      }
      if (!valid) {
        bypasses += 1;
        return next(args);
      }

      const result = next(args);
      misses += 1;
      try {
        if (result instanceof Map) {
          const stored = buildStoredKey(
            assetFamily,
            currentModule,
            currentScreen,
            spaceText,
            roomFlag,
            assetTable,
            inventory,
            inventoryLength,
          );
          // Replace any entry with the same key (for example an older table
          // reference) so stale entries never occupy the bounded cache.
          for (let i = entries.length - 1; i >= 0; i--) {
            if (entries[i].key === stored.key) {
              estimatedBytes -= entries[i].bytes;
              entries.splice(i, 1);
            }
          }
          const bytes = estimateEntryBytes(stored.key, result);
          entries.push({
            key: stored.key,
            groups: stored.groups,
            names: stored.names,
            inventoryLength,
            assetTable,
            assetLength: assetTable.length,
            assetFamily,
            currentModule,
            currentScreen,
            spaceText,
            roomFlag,
            map: copyMap(result),
            bytes,
          });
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
