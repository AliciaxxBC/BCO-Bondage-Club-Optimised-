/**
 * BCO menu cache: reuse R135 `CharacterLoadEffect` and `PoseRefresh` results
 * for the shared `"InventoryAllow"` helper character only.
 *
 * Verified against Bondage Club R135:
 * - `InventoryDisallow(C, asset, ...)` creates/loads one shared helper with
 *   `CharacterLoadSimple("InventoryAllow")`, rebuilds its appearance through
 *   `InventoryReplaceAppearance` (BCO has a narrow helper snapshot for that),
 *   then calls `CharacterLoadEffect(checkCharacter)` and
 *   `PoseRefresh(checkCharacter)` for every prerequisite check. The appearance
 *   snapshot is unchanged across all assets of one group during a grid build
 *   and across struggle frames that re-check the same item.
 * - `CharacterLoadEffect(C)` for a non-player sets `C._BlindLevel = undefined`,
 *   `C.Effect = CharacterGetEffects(C)` (item `Property.Effect` then
 *   `Asset.Effect`, de-duplicated in appearance order), skips
 *   `CharacterLoadTints(C)` (non-player returns early), and sets
 *   `C.Attribute` from each item's `Property.Attribute`/`Asset.Attribute`
 *   (`InventoryGetItemProperty`, `CheckGroup = false`).
 * - `PoseRefresh(C)` computes `C.AllowedActivePoseMapping` and
 *   `C.PoseMapping` from the appearance items' effective
 *   `AllowActivePose`/`SetPose` values, `C.ActivePose`, the previous
 *   `C.PoseMapping.BodyUpper`/`BodyLower` fallback, `PoseRecord` definitions
 *   and the `PoseFemale3DCG` pose catalog.
 *
 * Safety contract:
 * - Only the helper (`CharacterID === "InventoryAllow"`) can hit. Every other
 *   character delegates immediately with no compatibility query or window read.
 * - Each hook checks `ctx.compat.isTargetExclusive(target)` for its own target
 *   before any snapshot hit. Non-exclusive, malformed or throwing checks
 *   delegate to `next(args)` once and base errors propagate unchanged.
 * - A snapshot is stored only after a successful base call, only for clean
 *   inputs (see readers below). Every input read by the base function is
 *   compared on a hit. Invalid pose inputs are never cached, so base
 *   `console.error` diagnostics are never skipped.
 * - Hit outputs are fresh arrays/objects, so caller mutation of `C.Effect`,
 *   `C.Attribute`, `C.AllowedActivePoseMapping` or `C.PoseMapping` cannot
 *   corrupt the snapshot or a later hit.
 * - `PoseRefresh` deletes a legacy key from the old `C.PoseMapping` object
 *   when `BodyHands` is truthy. Hits replay that exact delete on the validated
 *   old mapping object before assigning fresh output copies. If the delete or
 *   assignment throws, the hit is dropped and the base runs.
 * - Snapshot inputs are captured only after a successful base call; the old
 *   pose mapping fallback values are read before the base call because the
 *   base replaces `C.PoseMapping`. Failed base calls store no snapshot.
 * - Snapshots are bounded by one small record per helper in a WeakMap, report
 *   a conservative byte estimate to the cache manager, are dropped by
 *   `clear()`, and are reset on `dispose()`.
 */
import { CACHE_CATEGORIES, CACHE_PRIORITIES } from '../../shared/cache-manager.js';
import { targetIsExclusive } from './compat-gate.js';

/** Hook target name for CharacterLoadEffect. */
export const CHARACTER_LOAD_EFFECT_TARGET = 'CharacterLoadEffect';

/** Hook target name for PoseRefresh. */
export const POSE_REFRESH_TARGET = 'PoseRefresh';

/** R135 helper character ID used by `InventoryDisallow`. */
const HELPER_CHARACTER_ID = 'InventoryAllow';

/** Shared empty array for absent array-like item properties. */
const EMPTY_ARRAY = Object.freeze([]);

/** Cache-manager registration metadata (values match src/shared/cache-manager.js). */
const CACHE_ID = 'menu-cache.helperDerived';
const CACHE_SCOPE = 'session';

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
 * SameValueZero comparison used by `Array.prototype.includes` and `Set`.
 *
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
function sameValue(a, b) {
  return a === b || (a !== a && b !== b);
}

/**
 * True when two arrays have the same length and the same values in order.
 *
 * @param {unknown[]} actual
 * @param {unknown[]} expected
 * @returns {boolean}
 */
function sameArray(actual, expected) {
  const length = actual.length;
  if (length !== expected.length) return false;
  for (let i = 0; i < length; i++) {
    if (!sameValue(actual[i], expected[i])) return false;
  }
  return true;
}

/**
 * True when a nullable array matches the stored nullable snapshot copy.
 *
 * @param {unknown[] | null} actual
 * @param {unknown[] | null} expected
 * @returns {boolean}
 */
function sameNullableArray(actual, expected) {
  if (actual === null) return expected === null;
  if (expected === null) return false;
  return sameArray(actual, expected);
}

/**
 * True only when the helper reports that it is not the player. The base
 * `CharacterLoadEffect` skips the blind-flash path and tint loading for
 * non-players; a player or throwing `IsPlayer` must always delegate.
 *
 * @param {any} C
 * @returns {boolean}
 */
function isNonPlayer(C) {
  try {
    return typeof C.IsPlayer === 'function' && C.IsPlayer() === false;
  } catch {
    return false;
  }
}

/**
 * Resolve an array-like item property exactly like R135
 * `InventoryGetItemProperty(item, name, false)`: `Property` first, then
 * `Asset`, with `[]` as the default for absent/null values.
 *
 * @param {any} item
 * @param {string} name
 * @returns {unknown}
 */
function resolveArrayProperty(item, name) {
  const property = item.Property;
  if (isObject(property)) {
    const value = property[name];
    if (value !== undefined && value !== null) return value;
  }
  const asset = item.Asset;
  if (isObject(asset)) {
    const value = asset[name];
    if (value !== undefined && value !== null) return value;
  }
  return EMPTY_ARRAY;
}

/**
 * Read `PoseRecord` from the game window, with a safe fallback to the global
 * binding when it is not a window property.
 *
 * @param {any} win
 * @returns {any}
 */
function readPoseRecord(win) {
  try {
    if (win && win.PoseRecord !== undefined && win.PoseRecord !== null) return win.PoseRecord;
  } catch {
    // Fall back to the global binding.
  }
  try {
    return typeof PoseRecord !== 'undefined' ? PoseRecord : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Read `PoseFemale3DCG` from the game window, with a safe fallback to the
 * global binding when it is not a window property.
 *
 * @param {any} win
 * @returns {any}
 */
function readPoseCatalog(win) {
  try {
    if (win && win.PoseFemale3DCG !== undefined && win.PoseFemale3DCG !== null) return win.PoseFemale3DCG;
  } catch {
    // Fall back to the global binding.
  }
  try {
    return typeof PoseFemale3DCG !== 'undefined' ? PoseFemale3DCG : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Validate a list of pose names and collect the distinct names for PoseRecord
 * definition checks. Returns false when the base `PoseToMapping.Array` would
 * log an invalid-array or invalid-pose error, so such inputs never cache.
 *
 * @param {unknown[]} list
 * @param {any} poseRecord
 * @param {Set<string>} usedNames
 * @returns {boolean}
 */
function poseNamesAreCacheable(list, poseRecord, usedNames) {
  for (let i = 0; i < list.length; i++) {
    const name = list[i];
    if (typeof name !== 'string') return false;
    const entry = poseRecord[name];
    if (!isObject(entry) || typeof entry.Category !== 'string') return false;
    usedNames.add(name);
  }
  return true;
}

/**
 * Read and copy all cacheable inputs for `CharacterLoadEffect`. Returns null
 * for malformed or non-cacheable helper state (base still runs unchanged).
 *
 * @param {any} C
 * @returns {any | null}
 */
function readEffectInputs(C) {
  if (!isObject(C) || C.CharacterID !== HELPER_CHARACTER_ID) return null;
  if (!isNonPlayer(C)) return null;
  const appearance = C.Appearance;
  if (!Array.isArray(appearance)) return null;
  const length = appearance.length;
  const items = new Array(length);
  const assets = new Array(length);
  const propEffects = new Array(length);
  const assetEffects = new Array(length);
  const attributes = new Array(length);
  for (let i = 0; i < length; i++) {
    const item = appearance[i];
    if (!isObject(item)) return null;
    const asset = item.Asset;
    const property = item.Property;
    if (!isObject(asset) || !isObject(property)) return null;
    const propEffect = Array.isArray(property.Effect) ? property.Effect : null;
    const assetEffect = Array.isArray(asset.Effect) ? asset.Effect : null;
    let attribute = property.Attribute;
    if (attribute === undefined || attribute === null) attribute = asset.Attribute;
    if (attribute === undefined || attribute === null) attribute = EMPTY_ARRAY;
    if (!Array.isArray(attribute)) return null;
    items[i] = item;
    assets[i] = asset;
    // Empty effect arrays are common on real items; share the frozen empty
    // array instead of allocating a slice for every helper miss.
    propEffects[i] =
      propEffect === null ? null : propEffect.length === 0 ? EMPTY_ARRAY : propEffect.slice();
    assetEffects[i] =
      assetEffect === null ? null : assetEffect.length === 0 ? EMPTY_ARRAY : assetEffect.slice();
    attributes[i] = attribute.length === 0 ? EMPTY_ARRAY : attribute.slice();
  }
  return { items, assets, propEffects, assetEffects, attributes };
}

/**
 * Validate a stored effect snapshot against the helper's current appearance
 * without allocating arrays. Every input read by the base effect/attribute
 * pass is compared (item references/order, Asset references, effective
 * Property/Asset effect arrays and resolved Attribute arrays).
 *
 * @param {any} snapshot
 * @param {any} C
 * @returns {boolean}
 */
function effectSnapshotMatches(snapshot, C) {
  if (!isNonPlayer(C)) return false;
  const appearance = C.Appearance;
  if (!Array.isArray(appearance) || appearance.length !== snapshot.items.length) return false;
  const items = snapshot.items;
  const assets = snapshot.assets;
  const propEffects = snapshot.propEffects;
  const assetEffects = snapshot.assetEffects;
  const attributes = snapshot.attributes;
  for (let i = 0; i < items.length; i++) {
    const item = appearance[i];
    if (item !== items[i] || !isObject(item)) return false;
    const asset = item.Asset;
    if (!isObject(asset) || asset !== assets[i]) return false;
    const property = item.Property;
    if (!isObject(property)) return false;
    const propEffect = Array.isArray(property.Effect) ? property.Effect : null;
    if (!sameNullableArray(propEffect, propEffects[i])) return false;
    const assetEffect = Array.isArray(asset.Effect) ? asset.Effect : null;
    if (!sameNullableArray(assetEffect, assetEffects[i])) return false;
    let attribute = property.Attribute;
    if (attribute === undefined || attribute === null) attribute = asset.Attribute;
    if (attribute === undefined || attribute === null) {
      if (attributes[i].length !== 0) return false;
    } else {
      if (!Array.isArray(attribute) || !sameArray(attribute, attributes[i])) return false;
    }
  }
  return true;
}

/**
 * Read and copy all cacheable inputs for `PoseRefresh`. Returns null for
 * malformed or non-cacheable inputs (base still runs unchanged).
 *
 * @param {any} C
 * @param {any} win
 * @returns {any | null}
 */
function readPoseInputs(C, win) {
  if (!isObject(C) || C.CharacterID !== HELPER_CHARACTER_ID) return null;
  const appearance = C.Appearance;
  if (!Array.isArray(appearance)) return null;
  const poseRecord = readPoseRecord(win);
  const catalog = readPoseCatalog(win);
  if (!isObject(poseRecord) || !Array.isArray(catalog)) return null;
  const catalogCategories = new Array(catalog.length);
  for (let i = 0; i < catalog.length; i++) {
    catalogCategories[i] = catalog[i].Category;
  }
  const length = appearance.length;
  const items = new Array(length);
  const assets = new Array(length);
  const itemPoseInputs = new Array(length);
  const usedPoseNames = new Set();
  for (let i = 0; i < length; i++) {
    const item = appearance[i];
    if (!isObject(item)) return null;
    const asset = item.Asset;
    const property = item.Property;
    if (!isObject(asset) || !isObject(property)) return null;
    items[i] = item;
    assets[i] = asset;
    let allow = resolveArrayProperty(item, 'AllowActivePose');
    if (!allow) {
      itemPoseInputs[i] = null;
      continue;
    }
    if (allow.length === 0) {
      itemPoseInputs[i] = null;
      continue;
    }
    if (!Array.isArray(allow) || !poseNamesAreCacheable(allow, poseRecord, usedPoseNames)) {
      return null;
    }
    let setPose = resolveArrayProperty(item, 'SetPose');
    if (!Array.isArray(setPose) || !poseNamesAreCacheable(setPose, poseRecord, usedPoseNames)) {
      return null;
    }
    itemPoseInputs[i] = { allow: allow.slice(), set: setPose.slice() };
  }
  let activePose;
  try {
    activePose = C.ActivePose;
  } catch {
    return null;
  }
  if (!Array.isArray(activePose) || !poseNamesAreCacheable(activePose, poseRecord, usedPoseNames)) {
    return null;
  }
  const poseDefs = [];
  for (const name of usedPoseNames) {
    const entry = poseRecord[name];
    if (!isObject(entry) || typeof entry.Category !== 'string') return null;
    poseDefs.push({ name, entry, category: entry.Category });
  }
  return {
    items,
    assets,
    itemPoseInputs,
    activePose: activePose.slice(),
    poseDefs,
    catalogRef: catalog,
    catalogLength: catalog.length,
    catalogFirst: catalog[0],
    catalogLast: catalog[catalog.length - 1],
    catalogCategories,
  };
}

/**
 * Validate a stored pose snapshot against the helper's current appearance,
 * active pose, previous pose mapping, PoseRecord definitions and pose catalog.
 * No allocations on a hit.
 *
 * @param {any} snapshot
 * @param {any} C
 * @param {any} win
 * @param {any} poseMapping
 * @returns {boolean}
 */
function poseSnapshotMatches(snapshot, C, win, poseMapping) {
  if (!isObject(C) || C.CharacterID !== HELPER_CHARACTER_ID) return false;
  const appearance = C.Appearance;
  const items = snapshot.items;
  if (!Array.isArray(appearance) || appearance.length !== items.length) return false;
  const length = items.length;
  // Cheap anchor: catch a changed last item before scanning every item.
  if (length > 0 && appearance[length - 1] !== items[length - 1]) return false;
  const assets = snapshot.assets;
  const inputs = snapshot.itemPoseInputs;
  for (let i = 0; i < length; i++) {
    const item = appearance[i];
    if (item !== items[i] || !isObject(item)) return false;
    const asset = item.Asset;
    const property = item.Property;
    if (asset !== assets[i] || !isObject(asset) || !isObject(property)) return false;
    const allow = resolveArrayProperty(item, 'AllowActivePose');
    const storedInput = inputs[i];
    if (!allow || allow.length === 0) {
      if (storedInput !== null) return false;
      continue;
    }
    if (
      storedInput === null ||
      !Array.isArray(allow) ||
      !sameArray(allow, storedInput.allow)
    ) {
      return false;
    }
    const setPose = resolveArrayProperty(item, 'SetPose');
    if (!Array.isArray(setPose) || !sameArray(setPose, storedInput.set)) return false;
  }
  const activePose = C.ActivePose;
  if (!Array.isArray(activePose) || !sameArray(activePose, snapshot.activePose)) return false;
  if (!isObject(poseMapping)) return false;
  // The previous PoseMapping only feeds the BodyUpper/BodyLower fallback for
  // categories with no active-pose candidate. The stored flags record whether
  // the last base output depended on that fallback; when a candidate supplied
  // the output, changing the old mapping cannot change the base result.
  if (!snapshot.pose.BodyFull) {
    if (
      snapshot.upperDependsOnOld &&
      !sameValue(poseMapping.BodyUpper ?? 'BaseUpper', snapshot.pose.BodyUpper)
    ) {
      return false;
    }
    if (
      snapshot.lowerDependsOnOld &&
      !sameValue(poseMapping.BodyLower ?? 'BaseLower', snapshot.pose.BodyLower)
    ) {
      return false;
    }
  }
  const poseRecord = readPoseRecord(win);
  if (!isObject(poseRecord)) return false;
  const poseDefs = snapshot.poseDefs;
  for (let i = 0; i < poseDefs.length; i++) {
    const def = poseDefs[i];
    const entry = poseRecord[def.name];
    if (entry !== def.entry || !isObject(entry) || entry.Category !== def.category) {
      return false;
    }
  }
  const catalog = readPoseCatalog(win);
  if (!Array.isArray(catalog)) return false;
  if (
    catalog !== snapshot.catalogRef ||
    catalog.length !== snapshot.catalogLength ||
    catalog[0] !== snapshot.catalogFirst ||
    catalog[catalog.length - 1] !== snapshot.catalogLast ||
    catalog.length !== snapshot.catalogCategories.length
  ) {
    return false;
  }
  // PoseRefresh reads every catalog entry's Category and preserves category
  // first-occurrence order, so compare the whole category sequence.
  for (let i = 0; i < catalog.length; i++) {
    if (catalog[i] === null || catalog[i] === undefined) return false;
    if (!sameValue(catalog[i].Category, snapshot.catalogCategories[i])) return false;
  }
  return true;
}

/**
 * Deep-copy `AllowedActivePoseMapping` (arrays of pose names) for a hit.
 * Returns null when the base output does not have the expected shape.
 *
 * @param {any} mapping
 * @returns {any | null}
 */
function copyAllowedMapping(mapping) {
  if (!isObject(mapping)) return null;
  const keys = Object.keys(mapping);
  const copy = {};
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const value = mapping[key];
    if (!Array.isArray(value)) return null;
    copy[key] = value.slice();
  }
  return copy;
}

/**
 * Shallow-copy `PoseMapping` (category -> pose name) for a hit. Returns null
 * when the base output is not an object.
 *
 * @param {any} mapping
 * @returns {any | null}
 */
function copyPoseMapping(mapping) {
  if (!isObject(mapping)) return null;
  const keys = Object.keys(mapping);
  const copy = {};
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    copy[key] = mapping[key];
  }
  return copy;
}

/**
 * Conservative upper-bound byte estimate for one effect snapshot. Shared game
 * item/asset references are not counted; the snapshot arrays themselves are.
 *
 * @param {any} snapshot
 * @returns {number}
 */
function estimateEffectBytes(snapshot) {
  let elements = snapshot.effect.length + snapshot.attribute.length;
  for (let i = 0; i < snapshot.items.length; i++) {
    if (snapshot.propEffects[i] !== null) elements += snapshot.propEffects[i].length;
    if (snapshot.assetEffects[i] !== null) elements += snapshot.assetEffects[i].length;
    elements += snapshot.attributes[i].length;
  }
  return 160 + snapshot.items.length * 48 + elements * 8;
}

/**
 * Conservative upper-bound byte estimate for one pose snapshot.
 *
 * @param {any} snapshot
 * @returns {number}
 */
function estimatePoseBytes(snapshot) {
  let elements =
    snapshot.activePose.length +
    snapshot.poseDefs.length * 3 +
    snapshot.catalogCategories.length;
  for (let i = 0; i < snapshot.items.length; i++) {
    const input = snapshot.itemPoseInputs[i];
    if (input !== null) elements += input.allow.length + input.set.length;
  }
  const allowedKeys = Object.keys(snapshot.allowed);
  for (let i = 0; i < allowedKeys.length; i++) {
    elements += snapshot.allowed[allowedKeys[i]].length + 1;
  }
  elements += Object.keys(snapshot.pose).length;
  return 224 + snapshot.items.length * 64 + elements * 8;
}

/**
 * Create the helper derived-state cache controller.
 *
 * @param {{ win?: any, cacheManager?: any, compat?: any }} [options]
 */
export function createHelperDerivedCache({ win = null, cacheManager = null, compat = null } = {}) {
  /** @type {WeakMap<object, { effect: any, pose: any, bytes: number }>} */
  let snapshots = new WeakMap();
  /** Helpers that currently have at least one snapshot. */
  let trackedHelpers = new WeakSet();
  let snapshotCount = 0;
  let estimatedBytes = 0;
  let effectHits = 0;
  let effectBaseCalls = 0;
  let poseHits = 0;
  let poseBaseCalls = 0;
  let disposed = false;
  /** @type {{ report?: (bytes: number, entries?: number) => void, unregister?: () => void } | null} */
  let managerHandle = null;

  /** Report the snapshot estimate to the central cache manager. */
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
    snapshots = new WeakMap();
    trackedHelpers = new WeakSet();
    snapshotCount = 0;
    estimatedBytes = 0;
    reportToManager();
  }

  /**
   * Read the helper's candidate identity from hook arguments. Any failure
   * (including a hostile args getter) returns null so the hook delegates.
   *
   * @param {unknown[]} args
   * @returns {any | null}
   */
  function readHelperCandidate(args) {
    try {
      const C = args ? args[0] : undefined;
      if (isObject(C) && C.CharacterID === HELPER_CHARACTER_ID) return C;
    } catch {
      // Fall through to delegation.
    }
    return null;
  }

  /**
   * Store one target snapshot for a helper and update byte accounting.
   *
   * @param {any} C
   * @param {'effect' | 'pose'} key
   * @param {any} snapshot
   */
  function setSnapshot(C, key, snapshot) {
    const existing = snapshots.get(C);
    const previousBytes = existing && typeof existing.bytes === 'number' ? existing.bytes : 0;
    const entry = existing || { effect: null, pose: null, bytes: 0 };
    entry[key] = snapshot;
    entry.bytes =
      (entry.effect ? entry.effect.bytes : 0) + (entry.pose ? entry.pose.bytes : 0);
    snapshots.set(C, entry);
    if (!trackedHelpers.has(C)) {
      trackedHelpers.add(C);
      snapshotCount += 1;
    }
    estimatedBytes += entry.bytes - previousBytes;
    if (estimatedBytes < 0) estimatedBytes = 0;
    reportToManager();
  }

  /**
   * Drop one target snapshot for a helper (for example after a base error).
   *
   * @param {any} C
   * @param {'effect' | 'pose'} key
   */
  function deleteSnapshot(C, key) {
    const entry = snapshots.get(C);
    if (!entry || !entry[key]) return;
    const previousBytes = entry.bytes;
    entry[key] = null;
    entry.bytes =
      (entry.effect ? entry.effect.bytes : 0) + (entry.pose ? entry.pose.bytes : 0);
    if (!entry.effect && !entry.pose) {
      snapshots.delete(C);
      if (trackedHelpers.has(C)) {
        trackedHelpers.delete(C);
        snapshotCount -= 1;
      }
    }
    estimatedBytes += entry.bytes - previousBytes;
    if (estimatedBytes < 0) estimatedBytes = 0;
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
          hits: effectHits + poseHits,
          misses: effectBaseCalls + poseBaseCalls,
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

  /**
   * Mod SDK hook callback for `CharacterLoadEffect`.
   *
   * @this {unknown}
   * @param {unknown[]} args
   * @param {(args: unknown[]) => unknown} next
   */
  function hookEffect(args, next) {
    if (disposed) return next(args);
    const C = readHelperCandidate(args);
    if (C === null) return next(args);

    let exclusive = false;
    try {
      exclusive = targetIsExclusive(compat, CHARACTER_LOAD_EFFECT_TARGET);
    } catch {
      exclusive = false;
    }
    if (!exclusive) {
      effectBaseCalls += 1;
      return next(args);
    }

    let hitSnapshot = null;
    try {
      const existing = snapshots.get(C);
      const candidate = existing ? existing.effect : null;
      if (candidate && effectSnapshotMatches(candidate, C)) hitSnapshot = candidate;
    } catch {
      hitSnapshot = null;
    }

    if (hitSnapshot !== null) {
      try {
        const effect = hitSnapshot.effect.slice();
        const attribute = hitSnapshot.attribute.slice();
        // Mirror R135's `C._BlindLevel ??= 0;` followed by `= undefined`.
        C._BlindLevel ??= 0;
        C._BlindLevel = undefined;
        C.Effect = effect;
        C.Attribute = attribute;
        effectHits += 1;
        return undefined;
      } catch {
        // Isolate BCO output-application errors and let the base run below.
      }
    }

    effectBaseCalls += 1;
    let result;
    try {
      result = next(args);
    } catch (error) {
      try {
        deleteSnapshot(C, 'effect');
      } catch {
        // Snapshot cleanup must not hide the base error.
      }
      throw error;
    }

    try {
      const effect = C.Effect;
      const attribute = C.Attribute;
      if (Array.isArray(effect) && Array.isArray(attribute)) {
        const inputs = readEffectInputs(C);
        if (inputs !== null) {
          const snapshot = {
            items: inputs.items,
            assets: inputs.assets,
            propEffects: inputs.propEffects,
            assetEffects: inputs.assetEffects,
            attributes: inputs.attributes,
            effect: effect.slice(),
            attribute: attribute.slice(),
            bytes: 0,
          };
          snapshot.bytes = estimateEffectBytes(snapshot);
          setSnapshot(C, 'effect', snapshot);
        }
      }
    } catch {
      // Snapshot storage is best-effort and must never affect the result.
    }
    return result;
  }

  /**
   * Mod SDK hook callback for `PoseRefresh`.
   *
   * @this {unknown}
   * @param {unknown[]} args
   * @param {(args: unknown[]) => unknown} next
   */
  function hookPose(args, next) {
    if (disposed) return next(args);
    const C = readHelperCandidate(args);
    if (C === null) return next(args);

    let exclusive = false;
    try {
      exclusive = targetIsExclusive(compat, POSE_REFRESH_TARGET);
    } catch {
      exclusive = false;
    }
    if (!exclusive) {
      poseBaseCalls += 1;
      return next(args);
    }

    let hitSnapshot = null;
    let validatedOldMapping = null;
    try {
      const existing = snapshots.get(C);
      const candidate = existing ? existing.pose : null;
      if (candidate) {
        const mapping = C.PoseMapping;
        if (poseSnapshotMatches(candidate, C, win, mapping)) {
          hitSnapshot = candidate;
          validatedOldMapping = mapping;
        }
      }
    } catch {
      hitSnapshot = null;
      validatedOldMapping = null;
    }

    if (hitSnapshot !== null) {
      try {
        const allowed = copyAllowedMapping(hitSnapshot.allowed);
        const pose = copyPoseMapping(hitSnapshot.pose);
        if (allowed !== null && pose !== null && isObject(validatedOldMapping)) {
          // Replay the R135 legacy key delete on the validated old mapping
          // before assigning the fresh output mappings.
          if (validatedOldMapping.BodyHands) {
            delete validatedOldMapping[
              !validatedOldMapping.BodyUpper || validatedOldMapping.BodyUpper === 'BaseUpper'
                ? 'BodyUpper'
                : 'BodyHands'
            ];
          }
          C.AllowedActivePoseMapping = allowed;
          C.PoseMapping = pose;
          poseHits += 1;
          return undefined;
        }
      } catch {
        // Isolate BCO output-application errors and let the base run below.
      }
    }

    // Capture the old mapping fallback values before the base replaces
    // C.PoseMapping; all other inputs are read after a successful base call.
    let oldPoseInputsValid = false;
    let prevUpper;
    let prevLower;
    try {
      const oldMapping = C.PoseMapping;
      if (isObject(oldMapping)) {
        prevUpper = oldMapping.BodyUpper;
        prevLower = oldMapping.BodyLower;
        oldPoseInputsValid = true;
      }
    } catch {
      oldPoseInputsValid = false;
    }

    poseBaseCalls += 1;
    let result;
    try {
      result = next(args);
    } catch (error) {
      try {
        deleteSnapshot(C, 'pose');
      } catch {
        // Snapshot cleanup must not hide the base error.
      }
      throw error;
    }

    if (oldPoseInputsValid) {
      try {
        const inputs = readPoseInputs(C, win);
        if (inputs !== null) {
          const allowed = copyAllowedMapping(C.AllowedActivePoseMapping);
          const pose = copyPoseMapping(C.PoseMapping);
          if (allowed !== null && pose !== null) {
            const hasBodyFull = !!pose.BodyFull;
            const snapshot = {
              items: inputs.items,
              assets: inputs.assets,
              itemPoseInputs: inputs.itemPoseInputs,
              activePose: inputs.activePose,
              upperDependsOnOld:
                !hasBodyFull && sameValue(pose.BodyUpper, prevUpper ?? 'BaseUpper'),
              lowerDependsOnOld:
                !hasBodyFull && sameValue(pose.BodyLower, prevLower ?? 'BaseLower'),
              poseDefs: inputs.poseDefs,
              catalogRef: inputs.catalogRef,
              catalogLength: inputs.catalogLength,
              catalogFirst: inputs.catalogFirst,
              catalogLast: inputs.catalogLast,
              catalogCategories: inputs.catalogCategories,
              allowed,
              pose,
              bytes: 0,
            };
            snapshot.bytes = estimatePoseBytes(snapshot);
            setSnapshot(C, 'pose', snapshot);
          }
        }
      } catch {
        // Snapshot storage is best-effort and must never affect the result.
      }
    }
    return result;
  }

  return {
    effectTarget: CHARACTER_LOAD_EFFECT_TARGET,
    poseTarget: POSE_REFRESH_TARGET,
    hookEffect,
    hookPose,

    /** Drop all helper snapshots without touching counters or hook state. */
    clear() {
      clearSnapshots();
    },

    /** Drop snapshots and reset stats. Idempotent. */
    dispose() {
      if (disposed) return;
      disposed = true;
      clearSnapshots();
      effectHits = 0;
      effectBaseCalls = 0;
      poseHits = 0;
      poseBaseCalls = 0;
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
        effect: { fastPathHits: effectHits, baseCalls: effectBaseCalls },
        pose: { fastPathHits: poseHits, baseCalls: poseBaseCalls },
        estimatedBytes,
      };
    },
  };
}
