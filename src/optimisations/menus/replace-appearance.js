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
 *
 * v1.7.1: the slow-path membership check builds a Set for the current Asset
 * table once and reuses it while the table identity, length and first/last
 * anchors are unchanged. This replaces one O(Asset) `includes` scan per item
 * with O(Asset) once per table state and O(1) per item.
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
 * Return a Set of the current Asset table, rebuilding it when the table
 * identity, length or first/last anchors change (the same guard used by the
 * helper snapshot). Set membership matches Array.prototype.includes semantics.
 *
 * @param {{ table: unknown[] | null, length: number, first: unknown, last: unknown, set: Set<unknown> | null }} lookup
 * @param {unknown[]} assetTable
 * @returns {Set<unknown>}
 */
function readAssetLookup(lookup, assetTable) {
  const length = assetTable.length;
  const first = assetTable[0];
  const last = assetTable[length - 1];
  if (
    lookup.set !== null &&
    lookup.table === assetTable &&
    lookup.length === length &&
    lookup.first === first &&
    lookup.last === last
  ) {
    return lookup.set;
  }
  const set = new Set(assetTable);
  lookup.table = assetTable;
  lookup.length = length;
  lookup.first = first;
  lookup.last = last;
  lookup.set = set;
  return set;
}

/**
 * Validate every incoming item on a cache miss. Uses an explicit loop so
 * sparse arrays are handled the same way as the base filter.
 *
 * @param {unknown[]} items
 * @param {unknown[]} assetTable
 * @param {{ table: unknown[] | null, length: number, first: unknown, last: unknown, set: Set<unknown> | null }} lookup
 * @returns {boolean}
 */
function itemsAreValid(items, assetTable, lookup) {
  if (!Array.isArray(items) || !Array.isArray(assetTable)) return false;
  const validAssets = readAssetLookup(lookup, assetTable);
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!isObject(item) || !validAssets.has(item.Asset)) return false;
  }
  return true;
}

/**
 * Fast hit check for incoming snapshot items, combining reference comparison
 * and normalization validation in one pass (the same fields R135
 * `InventoryWearItems` would normalize, checked inline to avoid a per-item
 * helper call):
 * - every item is the exact same object in the same order as the snapshot;
 * - every item's `Asset` reference is unchanged (so validity against the
 *   unchanged snapshot Asset table still holds without an O(Asset) scan);
 * - every normalization branch in R135 `InventoryWearItems` would be skipped,
 *   so the base would neither mutate an item nor log an invalid-item error.
 *
 * The caller has already checked `Array.isArray(items)`; snapshot entries are
 * validated objects, so an identical reference is also a non-array object.
 *
 * @param {unknown[]} items
 * @param {unknown[]} snapshotInput
 * @param {unknown[]} snapshotAssets
 * @returns {boolean}
 */
function snapshotMatchesInput(items, snapshotInput, snapshotAssets) {
  const length = items.length;
  if (length !== snapshotInput.length || length !== snapshotAssets.length) return false;
  for (let i = 0; i < length; i++) {
    const item = items[i];
    if (item !== snapshotInput[i]) return false;
    if (item.Asset !== snapshotAssets[i]) return false;
    if (
      !isObject(item.Property) ||
      !Array.isArray(item.Color) ||
      !Number.isFinite(item.Difficulty) ||
      (item.Craft !== undefined && !isObject(item.Craft))
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Fast hit check for the helper's current `Appearance` (mandatory fallback
 * items are part of the rebuild too), so an in-place mutation of the helper
 * state cannot take the fast path. Any mismatch returns false and the base
 * function runs unchanged.
 *
 * When a stored output item is the same object as an input item (the common
 * case), the input pass already checked its Asset and normalized fields. The
 * snapshot records that fact only when the stored output Asset also matched
 * the input Asset, so those entries need only the identity check here. Extra
 * output items (for example a constructed mandatory item) get the full check.
 *
 * The caller has already checked that the appearance is an array.
 *
 * @param {unknown[]} appearance
 * @param {unknown[]} snapshotOutput
 * @param {unknown[]} snapshotOutputAssets
 * @param {boolean[]} sharedWithInput
 * @returns {boolean}
 */
function snapshotMatchesOutput(appearance, snapshotOutput, snapshotOutputAssets, sharedWithInput) {
  const length = appearance.length;
  if (length !== snapshotOutput.length || length !== snapshotOutputAssets.length) return false;
  for (let i = 0; i < length; i++) {
    const item = appearance[i];
    if (item !== snapshotOutput[i]) return false;
    if (sharedWithInput[i]) continue;
    if (item.Asset !== snapshotOutputAssets[i]) return false;
    if (
      !isObject(item.Property) ||
      !Array.isArray(item.Color) ||
      !Number.isFinite(item.Difficulty) ||
      (item.Craft !== undefined && !isObject(item.Craft))
    ) {
      return false;
    }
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
   * @type {WeakMap<object, { input: unknown[], output: unknown[], assets: unknown[], outputAssets: unknown[], sharedWithInput: boolean[], assetTable: unknown[], assetLength: number, assetFirst: unknown, assetLast: unknown, bytes: number }>}
   */
  let helperSnapshots = new WeakMap();
  /** Bounded Asset-table membership lookup for slow-path validation. */
  const assetLookup = {
    table: null,
    length: -1,
    first: undefined,
    last: undefined,
    set: null,
  };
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

      // Cheap shape check first: non-helper calls (preview characters, server
      // sync, default appearance) never read win.Asset or query the gate.
      // Read arguments and helper appearance inside the guard: hostile getters
      // must never escape before delegation. Read the helper appearance once so
      // the hit check does not re-read a getter or property twice.
      let C;
      let items;
      let options;
      let helperCandidate = false;
      let appearance = null;
      try {
        C = args ? args[0] : undefined;
        items = args ? args[1] : undefined;
        options = args ? args[2] : undefined;
        if (
          isObject(C) &&
          C.CharacterID === HELPER_CHARACTER_ID &&
          (options === undefined || options === null) &&
          Array.isArray(items)
        ) {
          appearance = C.Appearance;
          helperCandidate = Array.isArray(appearance);
        }
      } catch {
        C = undefined;
        items = undefined;
        options = undefined;
        helperCandidate = false;
        appearance = null;
      }

      // An external hook on the target always delegates. Do no Asset-table or
      // snapshot bookkeeping in that case: the snapshot cannot be used until
      // the external hook is gone.
      let exclusive = false;
      if (helperCandidate) {
        exclusive = targetIsExclusive(compat, REPLACE_APPEARANCE_TARGET);
      }

      let assetTable = null;
      if (exclusive) {
        try {
          assetTable = win ? win.Asset : undefined;
        } catch {
          assetTable = null;
        }
      }

      // Fast snapshot check before the O(Asset) validity scan: the snapshot was
      // stored only after the base accepted these exact item references against
      // this same Asset table, so re-checking table identity/length/anchors and
      // each item's Asset reference is enough.
      try {
        if (exclusive && Array.isArray(assetTable)) {
          const snapshot = helperSnapshots.get(C);
          if (
            snapshot &&
            snapshot.assetTable === assetTable &&
            snapshot.assetLength === assetTable.length &&
            snapshot.assetFirst === assetTable[0] &&
            snapshot.assetLast === assetTable[assetTable.length - 1] &&
            snapshotMatchesInput(items, snapshot.input, snapshot.assets) &&
            snapshotMatchesOutput(
              appearance,
              snapshot.output,
              snapshot.outputAssets,
              snapshot.sharedWithInput,
            )
          ) {
            fastPathHits += 1;
            return undefined;
          }
        }
      } catch {
        // A fast-path check failure must never break the game; use the base.
      }

      // Slow path: only calls the base when the helper, options, input items
      // and Asset membership are all valid. A snapshot is stored only while
      // the target is exclusive (the only time it can be used).
      let eligible = false;
      if (exclusive && Array.isArray(assetTable)) {
        try {
          eligible = itemsAreValid(items, assetTable, assetLookup);
        } catch {
          eligible = false;
        }
      }

      baseCalls += 1;
      const result = next(args);
      if (eligible) {
        try {
          const output = C.Appearance;
          if (Array.isArray(output)) {
            const assets = new Array(items.length);
            for (let i = 0; i < items.length; i++) assets[i] = items[i].Asset;
            const outputAssets = new Array(output.length);
            const sharedWithInput = new Array(output.length);
            const inputIndexByItem = new Map();
            for (let i = 0; i < items.length; i++) {
              if (!inputIndexByItem.has(items[i])) inputIndexByItem.set(items[i], i);
            }
            for (let i = 0; i < output.length; i++) {
              const outputItem = output[i];
              const outputAsset = isObject(outputItem) ? outputItem.Asset : undefined;
              outputAssets[i] = outputAsset;
              const inputIndex = inputIndexByItem.get(outputItem);
              // Shared items were checked by the input pass. Only mark them as
              // shared when the stored output Asset matches the stored input
              // Asset, so skipping the output Asset check is exact.
              sharedWithInput[i] =
                inputIndex !== undefined && outputItem === items[inputIndex] && outputAsset === assets[inputIndex];
            }
            const previous = helperSnapshots.get(C);
            const previousBytes = previous && typeof previous.bytes === 'number' ? previous.bytes : 0;
            const bytes = 256 + (items.length + output.length) * 16;
            helperSnapshots.set(C, {
              input: items.slice(),
              output: output.slice(),
              assets,
              outputAssets,
              sharedWithInput,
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
