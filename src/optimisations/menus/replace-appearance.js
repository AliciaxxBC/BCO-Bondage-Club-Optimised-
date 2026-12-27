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
 * Fast hit check for the exact item references stored in a snapshot:
 * - every item's `Asset` reference is unchanged (so validity against the
 *   unchanged snapshot Asset table still holds without an O(Asset) scan);
 * - every normalization branch in R135 `InventoryWearItems` would be skipped,
 *   so the base would neither mutate an item nor log an invalid-item error.
 *
 * Used on both the incoming items and the helper's current `Appearance`
 * (mandatory fallback items are part of the rebuild too), so an in-place
 * mutation of either group cannot take the fast path.
 *
 * @param {unknown[]} items
 * @param {unknown[]} assets
 * @returns {boolean}
 */
function itemsAreNormalizedWithAssets(items, assets) {
  if (!Array.isArray(items) || !Array.isArray(assets) || items.length !== assets.length) return false;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!isObject(item)) return false;
    if (item.Asset !== assets[i]) return false;
    if (!isObject(item.Property)) return false;
    if (!Array.isArray(item.Color)) return false;
    if (typeof item.Difficulty !== 'number' || !Number.isFinite(item.Difficulty)) return false;
    if (!(item.Craft === undefined || isObject(item.Craft))) return false;
  }
  return true;
}

/**
 * Same references, same length, same order.
 *
 * @param {unknown[] | undefined} left
 * @param {unknown[] | undefined} right
 * @returns {boolean}
 */
function sameRefs(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

/**
 * Create the `InventoryReplaceAppearance` helper fast-path controller.
 *
 * @param {{ win?: any }} [options]
 */
export function createReplaceAppearanceController({ win = null } = {}) {
  /**
   * Per-helper snapshot from the last successful base call. `assetTable`,
   * length and first/last anchors guard the cached validity of the item Asset
   * references when R135's Asset table is static; `assets` records each item's
   * Asset reference so an in-place Asset reassignment cannot hit.
   *
   * @type {WeakMap<object, { input: unknown[], output: unknown[], assets: unknown[], outputAssets: unknown[], assetTable: unknown[], assetLength: number, assetFirst: unknown, assetLast: unknown }>}
   */
  let helperSnapshots = new WeakMap();
  let fastPathHits = 0;
  let baseCalls = 0;
  let disposed = false;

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
          Array.isArray(assetTable)
        ) {
          const snapshot = helperSnapshots.get(C);
          if (
            snapshot &&
            snapshot.assetTable === assetTable &&
            snapshot.assetLength === assetTable.length &&
            snapshot.assetFirst === assetTable[0] &&
            snapshot.assetLast === assetTable[assetTable.length - 1] &&
            sameRefs(snapshot.input, items) &&
            sameRefs(snapshot.output, C.Appearance) &&
            itemsAreNormalizedWithAssets(items, snapshot.assets) &&
            itemsAreNormalizedWithAssets(C.Appearance, snapshot.outputAssets)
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
            helperSnapshots.set(C, {
              input: items.slice(),
              output: C.Appearance.slice(),
              assets,
              outputAssets,
              assetTable,
              assetLength: assetTable.length,
              assetFirst: assetTable[0],
              assetLast: assetTable[assetTable.length - 1],
            });
          }
        } catch {
          // Snapshot storage is best-effort and must not affect the result.
        }
      }
      return result;
    },

    /** Drop helper snapshots without touching counters or hook state. */
    clear() {
      helperSnapshots = new WeakMap();
    },

    /** Drop snapshots and reset stats. Idempotent. */
    dispose() {
      disposed = true;
      helperSnapshots = new WeakMap();
      fastPathHits = 0;
      baseCalls = 0;
    },

    getStats() {
      return { fastPathHits, baseCalls };
    },
  };
}
