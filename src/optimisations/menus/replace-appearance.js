/**
 * BCO menu cache: avoid redundant helper-character rebuilds in R135
 * `InventoryReplaceAppearance`.
 *
 * Verified against Bondage Club R135 (`Scripts/Inventory.js`):
 * - `InventoryDisallow(C, asset, ...)` creates/loads one shared helper with
 *   `CharacterLoadSimple("InventoryAllow")` and calls
 *   `InventoryReplaceAppearance(checkCharacter, C.Appearance.filter(item =>
 *   item.Asset.Group.Name !== asset.Group.Name))`.
 * - `InventoryReplaceAppearance(C, items, options = undefined)` computes
 *   missing mandatory groups from `C.Appearance` or a deterministic asset
 *   fallback, sets `C._Appearance = []`, and calls
 *   `InventoryWearItems(C, [...mandatoryItems, ...items], options)`. It has no
 *   return statement (undefined). `InventoryWearItems` drops non-object and
 *   non-Asset items (logging an error for invalid Assets), de-duplicates by
 *   item group keeping the last item, and normalizes `Property`, `Color`,
 *   `Difficulty` and `Craft`.
 *
 * During one `DialogInventoryBuild` for a group, all assets in that group call
 * `InventoryReplaceAppearance` with an input array containing the same Item
 * references in the same order. This hook skips the base rebuild only for the
 * shared `"InventoryAllow"` helper character, only with default options, only
 * when the incoming items are valid in `Asset`, normalized exactly as the base
 * would leave them, identical by reference/order to the last successful input,
 * and the helper's current `Appearance` is still identical by reference/order
 * to the last successful output. Under those conditions the base would rebuild
 * the exact same Appearance content from the same item references, so skipping
 * is observationally equivalent while preserving `InventoryAllow`,
 * `InventoryDisallow`, `InventoryPrerequisiteMessage` and all of their hooks.
 *
 * Every other call (other characters, custom options, invalid/unnormalized
 * items, changed input or helper state) delegates to the base function. Base
 * errors propagate unchanged.
 */
import { CACHE_CATEGORIES, CACHE_PRIORITIES } from '../../shared/cache-manager.js';
import { targetIsExclusive } from './compat-gate.js';

/** Hook target name. */
export const REPLACE_APPEARANCE_TARGET = 'InventoryReplaceAppearance';

/** R135 helper character ID used by `InventoryDisallow`. */
const HELPER_CHARACTER_ID = 'InventoryAllow';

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
 * Validate every incoming item on a cache miss. Uses an explicit loop so
 * sparse arrays are handled the same way as the base filter.
 *
 * @param {unknown[]} items
 * @param {unknown[]} assetTable
 * @returns {boolean}
 */
function itemsAreValid(items, assetTable) {
  if (!Array.isArray(items) || !Array.isArray(assetTable)) return false;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!isObject(item) || !assetTable.includes(item.Asset)) return false;
  }
  return true;
}

/**
 * Fast hit check for one snapshot side (incoming items or helper Appearance),
 * combining reference comparison and normalization validation in one pass:
 * - every item is the exact same object in the same order as the snapshot;
 * - every item's `Asset` reference is unchanged (so validity against the
 *   unchanged snapshot Asset table still holds without an O(Asset) scan);
 * - every normalization branch in R135 `InventoryWearItems` would be skipped,
 *   so the base would neither mutate an item nor log an invalid-item error.
 *
 * Used on both the incoming items and the helper's current `Appearance`
 * (mandatory fallback items are part of the rebuild too), so an in-place
 * mutation of either group cannot take the fast path. Any mismatch returns
 * false and the base function runs unchanged.
 *
 * @param {unknown[]} items
 * @param {unknown[]} snapshotInput
 * @param {unknown[]} snapshotAssets
 * @returns {boolean}
 */
function snapshotMatchesItems(items, snapshotInput, snapshotAssets) {
  if (
    !Array.isArray(items) ||
    items.length !== snapshotInput.length ||
    items.length !== snapshotAssets.length
  ) {
    return false;
  }
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item !== snapshotInput[i]) return false;
    if (!isObject(item)) return false;
    if (item.Asset !== snapshotAssets[i]) return false;
    if (!isObject(item.Property)) return false;
    if (!Array.isArray(item.Color)) return false;
    const difficulty = item.Difficulty;
    if (typeof difficulty !== 'number' || !Number.isFinite(difficulty)) return false;
    const craft = item.Craft;
    if (!(craft === undefined || isObject(craft))) return false;
  }
  return true;
}

/** Cache-manager registration metadata (values match src/shared/cache-manager.js). */
const CACHE_ID = 'menu-cache.replaceAppearance';
const CACHE_SCOPE = 'session';

/**
 * Create the `InventoryReplaceAppearance` helper fast-path controller.
 *
 * @param {{ win?: any, cacheManager?: any, compat?: any }} [options]
 */
export function createReplaceAppearanceController({
  win = null,
  cacheManager = null,
  compat = null,
} = {}) {
  /**
   * Per-helper snapshot from the last successful base call. `assetTable`,
   * length and first/last anchors guard the cached validity of the item Asset
   * references when R135's Asset table is static; `assets` records each item's
   * Asset reference so an in-place Asset reassignment cannot hit.
   *
   * @type {WeakMap<object, { input: unknown[], output: unknown[], assets: unknown[], outputAssets: unknown[], assetTable: unknown[], assetLength: number, assetFirst: unknown, assetLast: unknown, bytes: number }>}
   */
  let helperSnapshots = new WeakMap();
  /** Helper characters that currently have a snapshot (upper-bound memory estimate). */
  let trackedHelpers = new WeakSet();
  let snapshotCount = 0;
  let estimatedBytes = 0;
  let fastPathHits = 0;
  let baseCalls = 0;
  let disposed = false;
  /** @type {{ report?: (bytes: number, entries?: number) => void, unregister?: () => void } | null} */
  let managerHandle = null;

  /** Report the upper-bound snapshot estimate to the central cache manager. */
  function reportToManager() {
    if (!managerHandle || typeof managerHandle.report !== 'function') return;
    try {
      managerHandle.report(estimatedBytes, snapshotCount);
    } catch {
      // Accounting failures must never break the game or the cache.
    }
  }

  /** Drop every helper snapshot and update accounting. Counters are untouched. */
  function clearSnapshots() {
    helperSnapshots = new WeakMap();
    trackedHelpers = new WeakSet();
    snapshotCount = 0;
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
          entries: snapshotCount,
          hits: fastPathHits,
          misses: baseCalls,
          evictions: 0,
        }),
        trimTo: () => {
          clearSnapshots();
        },
        clear: () => {
          clearSnapshots();
        },
      });
      if (!managerHandle) managerHandle = null;
    } catch {
      managerHandle = null;
    }
  }

  return {
    target: REPLACE_APPEARANCE_TARGET,

    /**
     * Mod SDK hook callback.
     *
     * @this {unknown}
     * @param {unknown[]} args
     * @param {(args: unknown[]) => unknown} next
     */
    hook(args, next) {
      if (disposed) return next(args);

      const C = args ? args[0] : undefined;
      const items = args ? args[1] : undefined;
      const options = args ? args[2] : undefined;

      let assetTable = null;
      try {
        assetTable = win ? win.Asset : undefined;
      } catch {
        assetTable = null;
      }

      // Fast snapshot check before the O(Asset) validity scan: the snapshot was
      // stored only after the base accepted these exact item references against
      // this same Asset table, so re-checking table identity/length/anchors and
      // each item's Asset reference is enough.
      try {
        if (
          isObject(C) &&
          C.CharacterID === HELPER_CHARACTER_ID &&
          Array.isArray(C.Appearance) &&
          (options === undefined || options === null) &&
          Array.isArray(items) &&
          Array.isArray(assetTable) &&
          targetIsExclusive(compat, REPLACE_APPEARANCE_TARGET)
        ) {
          const snapshot = helperSnapshots.get(C);
          if (
            snapshot &&
            snapshot.assetTable === assetTable &&
            snapshot.assetLength === assetTable.length &&
            snapshot.assetFirst === assetTable[0] &&
            snapshot.assetLast === assetTable[assetTable.length - 1] &&
            snapshotMatchesItems(items, snapshot.input, snapshot.assets) &&
            snapshotMatchesItems(C.Appearance, snapshot.output, snapshot.outputAssets)
          ) {
            fastPathHits += 1;
            return undefined;
          }
        }
      } catch {
        // A fast-path check failure must never break the game; use the base.
      }

      // Slow path: only calls the base when the helper, options, input items
      // and Asset membership are all valid.
      let eligible = false;
      try {
        eligible =
          isObject(C) &&
          C.CharacterID === HELPER_CHARACTER_ID &&
          Array.isArray(C.Appearance) &&
          (options === undefined || options === null) &&
          Array.isArray(items) &&
          Array.isArray(assetTable) &&
          itemsAreValid(items, assetTable);
      } catch {
        eligible = false;
      }

      baseCalls += 1;
      const result = next(args);
      if (eligible) {
        try {
          if (Array.isArray(C.Appearance)) {
            const assets = new Array(items.length);
            for (let i = 0; i < items.length; i++) assets[i] = items[i].Asset;
            const outputAssets = new Array(C.Appearance.length);
            for (let i = 0; i < C.Appearance.length; i++) {
              outputAssets[i] = isObject(C.Appearance[i]) ? C.Appearance[i].Asset : undefined;
            }
            const previous = helperSnapshots.get(C);
            const previousBytes = previous && typeof previous.bytes === 'number' ? previous.bytes : 0;
            const bytes = 256 + (items.length + C.Appearance.length) * 16;
            helperSnapshots.set(C, {
              input: items.slice(),
              output: C.Appearance.slice(),
              assets,
              outputAssets,
              assetTable,
              assetLength: assetTable.length,
              assetFirst: assetTable[0],
              assetLast: assetTable[assetTable.length - 1],
              bytes,
            });
            if (!trackedHelpers.has(C)) {
              trackedHelpers.add(C);
              snapshotCount += 1;
            }
            estimatedBytes += bytes - previousBytes;
            if (estimatedBytes < 0) estimatedBytes = 0;
            reportToManager();
          }
        } catch {
          // Snapshot storage is best-effort and must not affect the result.
        }
      }
      return result;
    },

    /** Drop helper snapshots without touching counters or hook state. */
    clear() {
      clearSnapshots();
    },

    /** Drop snapshots and reset stats. Idempotent. */
    dispose() {
      disposed = true;
      clearSnapshots();
      fastPathHits = 0;
      baseCalls = 0;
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
      return { fastPathHits, baseCalls, estimatedBytes };
    },
  };
}
