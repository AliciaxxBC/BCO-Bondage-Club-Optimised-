import { describe, expect, it, vi } from 'vitest';
import {
  createHelperDerivedCache,
  createInventorySortController,
  createReplaceAppearanceController,
} from '../../src/optimisations/menus/index.js';
import { invokeHook } from './fake-ctx.js';

function makeGroup(name, overrides = {}) {
  return { Name: name, Family: 'Female3DCG', AllowNone: true, ...overrides };
}

function makeAsset(group, name, overrides = {}) {
  return {
    Group: group,
    Name: name,
    DefaultColor: ['#ffffff'],
    Difficulty: 1,
    ...overrides,
  };
}

function makeItem(asset, overrides = {}) {
  return {
    Asset: asset,
    Property: {},
    Color: asset.DefaultColor.slice(),
    Difficulty: 0,
    ...overrides,
  };
}

function createPoseCatalog() {
  const poses = [
    { Name: 'BaseLower', Category: 'BodyLower' },
    { Name: 'Kneel', Category: 'BodyLower' },
    { Name: 'BaseUpper', Category: 'BodyUpper' },
    { Name: 'BackCuffs', Category: 'BodyUpper' },
    { Name: 'Hogtied', Category: 'BodyFull' },
  ];
  const PoseRecord = Object.fromEntries(poses.map((pose) => [pose.Name, pose]));
  return { PoseRecord, PoseFemale3DCG: poses };
}

/**
 * R135 InventoryReplaceAppearance + InventoryWearItems for the shared
 * `InventoryAllow` helper (Scripts/Inventory.js:859-954): normalize every item
 * (plus the mandatory helper item), validate it against the Asset table,
 * de-duplicate by Asset.Group keeping the last item, and assign the helper's
 * Appearance array.
 */
function createReplaceBase(assetTable, mandatoryItem) {
  return vi.fn(function baseReplaceAppearance(C, items) {
    const deduped = new Map();
    for (const item of [mandatoryItem, ...items]) {
      if (!item || typeof item !== 'object') continue;
      if (!assetTable.includes(item.Asset)) continue;
      if (!item.Property || typeof item.Property !== 'object' || Array.isArray(item.Property)) {
        item.Property = {};
      }
      if (!Array.isArray(item.Color)) item.Color = [...item.Asset.DefaultColor];
      if (typeof item.Difficulty !== 'number' || !Number.isFinite(item.Difficulty)) {
        item.Difficulty = item.Asset.Difficulty;
      }
      if (
        !(
          item.Craft === undefined ||
          (item.Craft && typeof item.Craft === 'object' && !Array.isArray(item.Craft))
        )
      ) {
        delete item.Craft;
      }
      deduped.set(item.Asset.Group, item);
    }
    C._Appearance = Array.from(deduped.values());
    return undefined;
  });
}

/**
 * R135 InventoryGetItemProperty(item, name, false) for array-like item
 * fields: Property first, then Asset, default [].
 */
function resolveItemArrayProperty(item, name) {
  const property = item && item.Property && typeof item.Property === 'object' ? item.Property : {};
  if (property[name] !== undefined && property[name] !== null) return property[name];
  const asset = item && item.Asset && typeof item.Asset === 'object' ? item.Asset : {};
  if (asset[name] !== undefined && asset[name] !== null) return asset[name];
  return [];
}

function concatDedupe(dest, src) {
  if (Array.isArray(src) && Array.isArray(dest)) {
    for (const value of src) {
      if (!dest.includes(value)) dest.push(value);
    }
  }
  return dest;
}

/**
 * R135 CharacterLoadEffect for the non-player helper:
 *   _BlindLevel = undefined;
 *   Effect = Property.Effect then Asset.Effect per appearance item, deduped;
 *   CharacterLoadTints returns early for non-players;
 *   Attribute = effective Property/Asset Attribute values, set-deduped.
 */
function createEffectBase() {
  return vi.fn(function baseCharacterLoadEffect(C) {
    C._BlindLevel = undefined;
    const effects = [];
    const attributeSet = new Set();
    for (const item of C.Appearance) {
      const itemEffects = [];
      if (item.Property && Array.isArray(item.Property.Effect)) {
        concatDedupe(itemEffects, item.Property.Effect);
      }
      concatDedupe(itemEffects, item.Asset.Effect);
      concatDedupe(effects, itemEffects);
      const itemAttributes = resolveItemArrayProperty(item, 'Attribute') ?? [];
      for (const attribute of itemAttributes) attributeSet.add(attribute);
    }
    C.Effect = effects;
    C.Attribute = Array.from(attributeSet);
    return undefined;
  });
}

/**
 * R135 PoseRefresh reference for the helper, using window PoseRecord and
 * PoseFemale3DCG definitions. It computes AllowedActivePoseMapping and
 * PoseMapping exactly as the game does for the fixture inputs.
 */
function createPoseBase(win) {
  const toMappingArray = (poses) => {
    const mapping = {};
    if (!Array.isArray(poses)) return mapping;
    for (const poseName of poses) {
      const pose = win.PoseRecord[poseName];
      if (!pose) continue;
      const poseList = mapping[pose.Category];
      if (poseList) poseList.push(poseName);
      else mapping[pose.Category] = [poseName];
    }
    return mapping;
  };

  return vi.fn(function basePoseRefresh(C) {
    C.AllowedActivePoseMapping = {};
    const setPose = {};
    for (const item of C.Appearance) {
      const allowActivePoseList = resolveItemArrayProperty(item, 'AllowActivePose');
      if (!allowActivePoseList || allowActivePoseList.length === 0) continue;
      const itemAllowActivePose = toMappingArray(allowActivePoseList);
      const itemSetPose = toMappingArray(resolveItemArrayProperty(item, 'SetPose') ?? []);

      for (const [category, poses] of Object.entries(itemAllowActivePose)) {
        if (!poses) continue;
        const poseList = C.AllowedActivePoseMapping[category];
        if (poseList) C.AllowedActivePoseMapping[category] = poseList.filter((i) => poses.includes(i));
        else C.AllowedActivePoseMapping[category] = poses;
      }
      if ((itemAllowActivePose.BodyUpper || itemAllowActivePose.BodyLower) && !itemAllowActivePose.BodyFull) {
        C.AllowedActivePoseMapping.BodyFull = [];
      }
      for (const [category, poses] of Object.entries(itemSetPose)) {
        if (!poses) continue;
        const poseSet = setPose[category];
        if (poseSet) poses.forEach((p) => poseSet.add(p));
        else setPose[category] = new Set(poses);
      }
    }

    const activePose = toMappingArray(C.ActivePose);
    for (const [category, poses] of Object.entries(setPose)) {
      if (!poses) continue;
      if (activePose[category]) activePose[category].push(...poses);
      else activePose[category] = [...poses];
    }

    const poseMapping = {};
    const categories = new Set(win.PoseFemale3DCG.map((p) => p.Category));
    for (const category of categories) {
      const poses = C.AllowedActivePoseMapping[category];
      const poseCandidate = activePose[category] && activePose[category].find((p) => !poses || poses.includes(p));
      if (poseCandidate) poseMapping[category] = poseCandidate;
    }

    if (poseMapping.BodyFull) {
      delete poseMapping.BodyUpper;
      delete poseMapping.BodyLower;
    } else {
      poseMapping.BodyUpper ??= C.PoseMapping.BodyUpper ?? 'BaseUpper';
      poseMapping.BodyLower ??= C.PoseMapping.BodyLower ?? 'BaseLower';
    }

    if (C.PoseMapping.BodyHands) {
      delete C.PoseMapping[(!C.PoseMapping.BodyUpper || C.PoseMapping.BodyUpper === 'BaseUpper') ? 'BodyUpper' : 'BodyHands'];
    }
    C.PoseMapping = poseMapping;
    return undefined;
  });
}

function createHelper() {
  return {
    CharacterID: 'InventoryAllow',
    Type: 'simple',
    IsPlayer() {
      return this.Type === 'player';
    },
    _Appearance: [],
    get Appearance() {
      return this._Appearance;
    },
    set Appearance(value) {
      this._Appearance = value;
    },
    _BlindLevel: undefined,
    Effect: [],
    Attribute: [],
    Tints: [],
    ActivePoseMapping: { BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' },
    get ActivePose() {
      return Object.values(this.ActivePoseMapping);
    },
    PoseMapping: { BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' },
    AllowedActivePoseMapping: {},
  };
}

/**
 * Minimal R135-shaped Appearance equip world.
 *
 * Verified call flow (Screens/Character/Appearance/Appearance.js:1541-1563):
 *   InventoryBlockedOrLimited -> InventoryAllow -> InventoryDisallow
 *     -> InventoryReplaceAppearance(helper, Player.Appearance.filter(no target group))
 *     -> CharacterLoadEffect(helper) -> PoseRefresh(helper)
 *   -> CharacterAppearanceSetItem -> CharacterRefresh
 *   -> DialogInventoryBuild -> DialogInventorySort
 *   -> AppearancePreviewBuild -> AppearanceMenuBuild
 *
 * Here the hooked path uses the real menu-cache controllers for
 * InventoryReplaceAppearance, CharacterLoadEffect and PoseRefresh. The
 * base functions below are faithful R135 reference fakes; `prerequisiteCheck`
 * and `characterRefresh` are game-owned spies that must still run.
 */
function createEquipWorld({ compat = null, extraGroups = 39 } = {}) {
  const bodyAsset = makeAsset(makeGroup('Body', { AllowNone: false }), 'Body');
  const shirtA = makeAsset(makeGroup('Cloth'), 'ShirtA');
  const shirtB = makeAsset(makeGroup('Cloth'), 'ShirtB');
  const ropeA = makeAsset(makeGroup('ItemArms'), 'RopeA');
  const ropeB = makeAsset(makeGroup('ItemArms'), 'RopeB');
  const assetTable = [bodyAsset, shirtA, shirtB, ropeA, ropeB];
  const groupAssets = [];
  for (let i = 0; i < extraGroups; i++) {
    const overrides = {};
    if (i === 0) overrides.Effect = ['AssetTape'];
    if (i === 2) {
      overrides.Effect = ['AssetOnlyEffect'];
      overrides.Attribute = ['AssetOnlyAttr'];
    }
    const asset = makeAsset(makeGroup(`Group${i}`), `Asset${i}`, overrides);
    groupAssets.push(asset);
    assetTable.push(asset);
  }

  const groupItems = groupAssets.map((asset, index) => {
    if (index === 0) {
      return makeItem(asset, {
        Property: {
          Effect: ['Tape'],
          Attribute: ['Harness'],
          AllowActivePose: ['BaseLower', 'Kneel', 'BaseUpper', 'BackCuffs'],
          SetPose: ['Kneel'],
        },
      });
    }
    if (index === 1) {
      return makeItem(asset, {
        Property: {
          Effect: ['Blind'],
          Attribute: ['Pierced'],
        },
      });
    }
    return makeItem(asset);
  });

  const mandatoryItem = makeItem(bodyAsset);
  const player = {
    AssetFamily: 'Female3DCG',
    Appearance: [makeItem(shirtA), ...groupItems],
  };
  const helper = createHelper();
  const poseCatalog = createPoseCatalog();
  const win = {
    Asset: assetTable,
    PoseRecord: poseCatalog.PoseRecord,
    PoseFemale3DCG: poseCatalog.PoseFemale3DCG,
  };
  const replaceBase = createReplaceBase(assetTable, mandatoryItem);
  const loadEffect = createEffectBase();
  const poseRefresh = createPoseBase(win);
  const replaceController = createReplaceAppearanceController({ win, compat });
  const derivedController = createHelperDerivedCache({ win, compat });
  const prerequisiteCheck = vi.fn((checkCharacter, asset) => {
    // R135 prerequisites read checkCharacter.Effect/Attribute/PoseMapping.
    void checkCharacter;
    void asset;
    return null;
  });
  const characterRefresh = vi.fn((C) => {
    // Game-owned refresh: required on every equip, never cached or skipped.
    void C;
    return undefined;
  });

  const inventoryDisallow = (C, asset) => {
    // R135 Inventory.js:610-666: filter out the target asset's group, replace
    // the helper's appearance through the hooked function, then update effects,
    // poses and prerequisites.
    const filtered = C.Appearance.filter((item) => item.Asset.Group.Name !== asset.Group.Name);
    invokeHook(replaceController.hook, replaceBase, [helper, filtered]);
    invokeHook(derivedController.hookEffect, loadEffect, [helper]);
    invokeHook(derivedController.hookPose, poseRefresh, [helper]);
    return prerequisiteCheck(helper, asset);
  };

  const inventoryAllow = (C, asset) => inventoryDisallow(C, asset) === null;

  const equip = (asset) => {
    // R135 CharacterAppearanceSetItem + CharacterRefresh: remove the previous
    // item(s) in that group, append the new Item object at the end.
    player.Appearance = player.Appearance.filter((item) => item.Asset.Group.Name !== asset.Group.Name);
    player.Appearance.push(makeItem(asset));
    characterRefresh(player);
  };

  return {
    assetTable,
    bodyAsset,
    shirtA,
    shirtB,
    ropeA,
    ropeB,
    mandatoryItem,
    groupAssets,
    groupItems,
    player,
    helper,
    win,
    replaceController,
    derivedController,
    replaceBase,
    loadEffect,
    poseRefresh,
    prerequisiteCheck,
    characterRefresh,
    inventoryAllow,
    equip,
  };
}

describe('Appearance equip flow through menu-cache hooks', () => {
  it('fast-paths repeated helper checks and keeps derived results equal to base after equipping', () => {
    const world = createEquipWorld();
    const {
      player,
      helper,
      replaceController,
      derivedController,
      replaceBase,
      loadEffect,
      poseRefresh,
      prerequisiteCheck,
      characterRefresh,
      inventoryAllow,
      equip,
      shirtA,
      shirtB,
      ropeA,
      ropeB,
      mandatoryItem,
    } = world;

    // First helper check: all three helper hooks run their base once.
    expect(inventoryAllow(player, shirtB)).toBe(true);
    expect(replaceBase).toHaveBeenCalledTimes(1);
    expect(replaceBase.mock.calls[0][0]).toBe(helper);
    expect(helper.Appearance[0]).toBe(mandatoryItem);
    expect(helper.Appearance).toHaveLength(40);
    expect(replaceController.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 1 });
    expect(loadEffect).toHaveBeenCalledTimes(1);
    expect(poseRefresh).toHaveBeenCalledTimes(1);
    expect(derivedController.getStats()).toMatchObject({
      effect: { fastPathHits: 0, baseCalls: 1 },
      pose: { fastPathHits: 0, baseCalls: 1 },
    });
    expect(prerequisiteCheck).toHaveBeenCalledTimes(1);
    expect(helper.Effect).toEqual(['Tape', 'AssetTape', 'Blind', 'AssetOnlyEffect']);
    expect(helper.Attribute).toEqual(['Harness', 'Pierced', 'AssetOnlyAttr']);
    expect(helper.AllowedActivePoseMapping).toEqual({
      BodyLower: ['BaseLower', 'Kneel'],
      BodyUpper: ['BaseUpper', 'BackCuffs'],
      BodyFull: [],
    });
    expect(helper.PoseMapping).toEqual({ BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' });
    expect(helper._BlindLevel).toBeUndefined();

    // The grid's GetClickStatus runs InventoryAllow for every item of the same
    // group with a fresh filtered array holding the same item references.
    expect(inventoryAllow(player, shirtA)).toBe(true);
    expect(inventoryAllow(player, shirtB)).toBe(true);
    expect(replaceBase).toHaveBeenCalledTimes(1);
    expect(replaceController.getStats()).toMatchObject({ fastPathHits: 2, baseCalls: 1 });
    expect(loadEffect).toHaveBeenCalledTimes(1);
    expect(poseRefresh).toHaveBeenCalledTimes(1);
    expect(derivedController.getStats()).toMatchObject({
      effect: { fastPathHits: 2, baseCalls: 1 },
      pose: { fastPathHits: 2, baseCalls: 1 },
    });
    expect(helper.Appearance).toHaveLength(40);
    expect(helper.Appearance.some((item) => item.Asset.Group.Name === 'Cloth')).toBe(false);
    expect(helper.Effect).toEqual(['Tape', 'AssetTape', 'Blind', 'AssetOnlyEffect']);
    expect(helper.Attribute).toEqual(['Harness', 'Pierced', 'AssetOnlyAttr']);
    expect(helper.PoseMapping).toEqual({ BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' });
    expect(prerequisiteCheck).toHaveBeenCalledTimes(3);

    // Returned derived state is fresh on each hit: mutating one hit's arrays or
    // mappings must not corrupt the snapshot or a later hit. Do not change
    // PoseMapping.BodyUpper/BodyLower here: those are inputs to the next call.
    const effectRef = helper.Effect;
    const attributeRef = helper.Attribute;
    const allowedRef = helper.AllowedActivePoseMapping;
    const allowedLowerRef = helper.AllowedActivePoseMapping.BodyLower;
    const poseRef = helper.PoseMapping;
    helper.Effect.push('PoisonEffect');
    helper.Attribute.push('PoisonAttribute');
    helper.AllowedActivePoseMapping.BodyLower.push('PoisonPose');
    helper.AllowedActivePoseMapping.Extra = ['PoisonCategory'];
    helper.PoseMapping.Extra = 'PoisonPoseValue';
    expect(inventoryAllow(player, shirtA)).toBe(true);
    expect(replaceBase).toHaveBeenCalledTimes(1);
    expect(loadEffect).toHaveBeenCalledTimes(1);
    expect(poseRefresh).toHaveBeenCalledTimes(1);
    expect(helper.Effect).not.toBe(effectRef);
    expect(helper.Attribute).not.toBe(attributeRef);
    expect(helper.AllowedActivePoseMapping).not.toBe(allowedRef);
    expect(helper.AllowedActivePoseMapping.BodyLower).not.toBe(allowedLowerRef);
    expect(helper.PoseMapping).not.toBe(poseRef);
    expect(helper.Effect).toEqual(['Tape', 'AssetTape', 'Blind', 'AssetOnlyEffect']);
    expect(helper.Attribute).toEqual(['Harness', 'Pierced', 'AssetOnlyAttr']);
    expect(helper.AllowedActivePoseMapping).toEqual({
      BodyLower: ['BaseLower', 'Kneel'],
      BodyUpper: ['BaseUpper', 'BackCuffs'],
      BodyFull: [],
    });
    expect(helper.PoseMapping).toEqual({ BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' });
    expect(prerequisiteCheck).toHaveBeenCalledTimes(4);

    // Equip ShirtB on the player (CharacterAppearanceSetItem + CharacterRefresh).
    equip(shirtB);
    expect(characterRefresh).toHaveBeenCalledTimes(1);
    expect(characterRefresh).toHaveBeenCalledWith(player);
    expect(player.Appearance.some((item) => item.Asset === shirtB)).toBe(true);

    // Helper checks for Cloth still exclude all Cloth items, so the filtered
    // input is unchanged and all three helper snapshots must keep hitting.
    expect(inventoryAllow(player, shirtA)).toBe(true);
    expect(inventoryAllow(player, shirtB)).toBe(true);
    expect(replaceBase).toHaveBeenCalledTimes(1);
    expect(replaceController.getStats()).toMatchObject({ fastPathHits: 5, baseCalls: 1 });
    expect(loadEffect).toHaveBeenCalledTimes(1);
    expect(poseRefresh).toHaveBeenCalledTimes(1);
    expect(derivedController.getStats()).toMatchObject({
      effect: { fastPathHits: 5, baseCalls: 1 },
      pose: { fastPathHits: 5, baseCalls: 1 },
    });
    expect(helper.Appearance.some((item) => item.Asset.Group.Name === 'Cloth')).toBe(false);
    expect(helper.Effect).toEqual(['Tape', 'AssetTape', 'Blind', 'AssetOnlyEffect']);
    expect(helper.Attribute).toEqual(['Harness', 'Pierced', 'AssetOnlyAttr']);
    expect(prerequisiteCheck).toHaveBeenCalledTimes(6);

    // Equip a restraint in another group. The helper check for ItemArms now
    // includes the new worn ShirtB item, so all three helper snapshots miss and
    // rebuild once; derived outputs remain equal to the base results.
    equip(ropeA);
    expect(characterRefresh).toHaveBeenCalledTimes(2);
    expect(inventoryAllow(player, ropeB)).toBe(true);
    expect(replaceBase).toHaveBeenCalledTimes(2);
    expect(loadEffect).toHaveBeenCalledTimes(2);
    expect(poseRefresh).toHaveBeenCalledTimes(2);
    expect(helper.Appearance.some((item) => item.Asset === shirtB)).toBe(true);
    expect(helper.Appearance.some((item) => item.Asset.Group.Name === 'ItemArms')).toBe(false);
    expect(helper.Effect).toEqual(['Tape', 'AssetTape', 'Blind', 'AssetOnlyEffect']);
    expect(helper.Attribute).toEqual(['Harness', 'Pierced', 'AssetOnlyAttr']);
    expect(helper.PoseMapping).toEqual({ BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' });
    expect(replaceController.getStats()).toMatchObject({ fastPathHits: 5, baseCalls: 2 });
    expect(derivedController.getStats()).toMatchObject({
      effect: { fastPathHits: 5, baseCalls: 2 },
      pose: { fastPathHits: 5, baseCalls: 2 },
    });
    expect(prerequisiteCheck).toHaveBeenCalledTimes(7);

    // Repeated checks for the same ItemArms group hit the new snapshots.
    expect(inventoryAllow(player, ropeA)).toBe(true);
    expect(replaceBase).toHaveBeenCalledTimes(2);
    expect(loadEffect).toHaveBeenCalledTimes(2);
    expect(poseRefresh).toHaveBeenCalledTimes(2);
    expect(replaceController.getStats()).toMatchObject({ fastPathHits: 6, baseCalls: 2 });
    expect(derivedController.getStats()).toMatchObject({
      effect: { fastPathHits: 6, baseCalls: 2 },
      pose: { fastPathHits: 6, baseCalls: 2 },
    });
    expect(prerequisiteCheck).toHaveBeenCalledTimes(8);

    // An in-place mutation of a mandatory helper item must not be served from
    // the stale replace snapshot: the base rebuilds and normalizes it again.
    // After that normalization, the effect/pose snapshot inputs match again.
    mandatoryItem.Property = null;
    expect(inventoryAllow(player, ropeA)).toBe(true);
    expect(replaceBase).toHaveBeenCalledTimes(3);
    expect(mandatoryItem.Property).toEqual({});
    expect(loadEffect).toHaveBeenCalledTimes(2);
    expect(poseRefresh).toHaveBeenCalledTimes(2);
    expect(replaceController.getStats()).toMatchObject({ fastPathHits: 6, baseCalls: 3 });
    expect(derivedController.getStats()).toMatchObject({
      effect: { fastPathHits: 7, baseCalls: 2 },
      pose: { fastPathHits: 7, baseCalls: 2 },
    });
    expect(prerequisiteCheck).toHaveBeenCalledTimes(9);
    expect(characterRefresh).toHaveBeenCalledTimes(2);
  });

  it('does not reuse a helper snapshot when the helper Appearance changes in place', () => {
    const world = createEquipWorld();
    const { player, helper, replaceController, derivedController, replaceBase, loadEffect, poseRefresh, inventoryAllow, shirtB } = world;

    inventoryAllow(player, shirtB);
    inventoryAllow(player, shirtB);
    expect(replaceBase).toHaveBeenCalledTimes(1);
    expect(replaceController.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 1 });
    expect(loadEffect).toHaveBeenCalledTimes(1);
    expect(poseRefresh).toHaveBeenCalledTimes(1);
    expect(derivedController.getStats()).toMatchObject({
      effect: { fastPathHits: 1, baseCalls: 1 },
      pose: { fastPathHits: 1, baseCalls: 1 },
    });

    // Simulate foreign code replacing an item in the helper's appearance. The
    // replace base restores the exact full appearance before effect/pose run,
    // so those two snapshots can still hit after the rebuild.
    helper._Appearance = helper.Appearance.slice(0, -1);
    inventoryAllow(player, shirtB);
    expect(replaceBase).toHaveBeenCalledTimes(2);
    expect(replaceController.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 2 });
    expect(helper.Appearance).toHaveLength(40);
    expect(loadEffect).toHaveBeenCalledTimes(1);
    expect(poseRefresh).toHaveBeenCalledTimes(1);
    expect(derivedController.getStats()).toMatchObject({
      effect: { fastPathHits: 2, baseCalls: 1 },
      pose: { fastPathHits: 2, baseCalls: 1 },
    });
  });

  it('invalidates only the effect or pose snapshot whose item property input changed', () => {
    const world = createEquipWorld();
    const {
      player,
      helper,
      derivedController,
      replaceBase,
      loadEffect,
      poseRefresh,
      prerequisiteCheck,
      inventoryAllow,
      shirtB,
      groupItems,
    } = world;
    const changedItem = groupItems[0];

    inventoryAllow(player, shirtB);
    inventoryAllow(player, shirtB);
    expect(replaceBase).toHaveBeenCalledTimes(1);
    expect(loadEffect).toHaveBeenCalledTimes(1);
    expect(poseRefresh).toHaveBeenCalledTimes(1);
    expect(derivedController.getStats()).toMatchObject({
      effect: { fastPathHits: 1, baseCalls: 1 },
      pose: { fastPathHits: 1, baseCalls: 1 },
    });

    // In-place effect/attribute array change: effect snapshot misses and
    // recomputes; pose inputs are unchanged so its snapshot still hits.
    changedItem.Property.Effect.push('Changed');
    changedItem.Property.Attribute.push('ChangedAttr');
    expect(inventoryAllow(player, shirtB)).toBe(true);
    expect(replaceBase).toHaveBeenCalledTimes(1);
    expect(loadEffect).toHaveBeenCalledTimes(2);
    expect(poseRefresh).toHaveBeenCalledTimes(1);
    expect(helper.Effect).toEqual(['Tape', 'Changed', 'AssetTape', 'Blind', 'AssetOnlyEffect']);
    expect(helper.Attribute).toEqual(['Harness', 'ChangedAttr', 'Pierced', 'AssetOnlyAttr']);
    expect(derivedController.getStats()).toMatchObject({
      effect: { fastPathHits: 1, baseCalls: 2 },
      pose: { fastPathHits: 2, baseCalls: 1 },
    });

    // The new effect snapshot hits on the next identical check.
    expect(inventoryAllow(player, shirtB)).toBe(true);
    expect(loadEffect).toHaveBeenCalledTimes(2);
    expect(derivedController.getStats()).toMatchObject({
      effect: { fastPathHits: 2, baseCalls: 2 },
      pose: { fastPathHits: 3, baseCalls: 1 },
    });

    // Pose input change: pose snapshot misses and recomputes; effect stays cached.
    changedItem.Property.AllowActivePose = ['BaseLower', 'Kneel', 'BaseUpper', 'BackCuffs', 'Hogtied'];
    expect(inventoryAllow(player, shirtB)).toBe(true);
    expect(replaceBase).toHaveBeenCalledTimes(1);
    expect(loadEffect).toHaveBeenCalledTimes(2);
    expect(poseRefresh).toHaveBeenCalledTimes(2);
    expect(helper.AllowedActivePoseMapping.BodyFull).toEqual(['Hogtied']);
    expect(helper.PoseMapping).toEqual({ BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' });
    expect(derivedController.getStats()).toMatchObject({
      effect: { fastPathHits: 3, baseCalls: 2 },
      pose: { fastPathHits: 3, baseCalls: 2 },
    });

    // The new pose snapshot hits on the next identical check.
    expect(inventoryAllow(player, shirtB)).toBe(true);
    expect(poseRefresh).toHaveBeenCalledTimes(2);
    expect(derivedController.getStats()).toMatchObject({
      effect: { fastPathHits: 4, baseCalls: 2 },
      pose: { fastPathHits: 4, baseCalls: 2 },
    });
    expect(prerequisiteCheck).toHaveBeenCalledTimes(6);
  });

  it('always delegates every helper check when an external addon hooks the targets', () => {
    const compat = { isTargetExclusive: vi.fn(() => false) };
    const world = createEquipWorld({ compat });
    const {
      player,
      helper,
      replaceController,
      derivedController,
      replaceBase,
      loadEffect,
      poseRefresh,
      prerequisiteCheck,
      inventoryAllow,
      shirtA,
      shirtB,
    } = world;

    inventoryAllow(player, shirtB);
    inventoryAllow(player, shirtA);
    inventoryAllow(player, shirtB);

    expect(replaceBase).toHaveBeenCalledTimes(3);
    expect(loadEffect).toHaveBeenCalledTimes(3);
    expect(poseRefresh).toHaveBeenCalledTimes(3);
    expect(prerequisiteCheck).toHaveBeenCalledTimes(3);
    expect(replaceController.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 3, estimatedBytes: 0 });
    expect(derivedController.getStats()).toEqual({
      effect: { fastPathHits: 0, baseCalls: 3 },
      pose: { fastPathHits: 0, baseCalls: 3 },
      estimatedBytes: 0,
    });
    expect(helper.Appearance.length).toBeGreaterThan(0);
    expect(helper.Effect).toEqual(['Tape', 'AssetTape', 'Blind', 'AssetOnlyEffect']);
    expect(helper.PoseMapping).toEqual({ BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' });
    const queried = compat.isTargetExclusive.mock.calls.map(([target]) => target);
    expect(queried.sort()).toEqual(
      [
        'InventoryReplaceAppearance',
        'InventoryReplaceAppearance',
        'InventoryReplaceAppearance',
        'CharacterLoadEffect',
        'CharacterLoadEffect',
        'CharacterLoadEffect',
        'PoseRefresh',
        'PoseRefresh',
        'PoseRefresh',
      ].sort(),
    );
  });

  it('resumes the fast path after one rebuild when the external hook is gone and delegates when it returns', () => {
    let exclusive = false;
    const compat = { isTargetExclusive: vi.fn(() => exclusive) };
    const world = createEquipWorld({ compat });
    const {
      player,
      replaceController,
      derivedController,
      replaceBase,
      loadEffect,
      poseRefresh,
      inventoryAllow,
      shirtA,
    } = world;

    inventoryAllow(player, shirtA);
    expect(replaceBase).toHaveBeenCalledTimes(1);
    expect(loadEffect).toHaveBeenCalledTimes(1);
    expect(poseRefresh).toHaveBeenCalledTimes(1);
    inventoryAllow(player, shirtA);
    expect(replaceBase).toHaveBeenCalledTimes(2);
    expect(loadEffect).toHaveBeenCalledTimes(2);
    expect(poseRefresh).toHaveBeenCalledTimes(2);
    expect(replaceController.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 2 });
    expect(derivedController.getStats()).toMatchObject({
      effect: { fastPathHits: 0, baseCalls: 2 },
      pose: { fastPathHits: 0, baseCalls: 2 },
    });

    // While an external hook is active, BCO does no snapshot bookkeeping.
    // After it is gone, the first call rebuilds and stores a fresh snapshot,
    // then later calls hit the fast path.
    exclusive = true;
    inventoryAllow(player, shirtA);
    expect(replaceBase).toHaveBeenCalledTimes(3);
    expect(loadEffect).toHaveBeenCalledTimes(3);
    expect(poseRefresh).toHaveBeenCalledTimes(3);
    inventoryAllow(player, shirtA);
    expect(replaceBase).toHaveBeenCalledTimes(3);
    expect(loadEffect).toHaveBeenCalledTimes(3);
    expect(poseRefresh).toHaveBeenCalledTimes(3);
    expect(replaceController.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 3 });
    expect(derivedController.getStats()).toMatchObject({
      effect: { fastPathHits: 1, baseCalls: 3 },
      pose: { fastPathHits: 1, baseCalls: 3 },
    });

    exclusive = false;
    inventoryAllow(player, shirtA);
    expect(replaceBase).toHaveBeenCalledTimes(4);
    expect(loadEffect).toHaveBeenCalledTimes(4);
    expect(poseRefresh).toHaveBeenCalledTimes(4);
    expect(replaceController.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 4 });
    expect(derivedController.getStats()).toMatchObject({
      effect: { fastPathHits: 1, baseCalls: 4 },
      pose: { fastPathHits: 1, baseCalls: 4 },
    });
  });

  it('keeps sorting DialogInventory in place like R135 across repeated equip rebuilds', () => {
    const world = createEquipWorld({ extraGroups: 5 });
    const { shirtA, shirtB, ropeA } = world;
    const win = {
      DialogInventory: [
        { Asset: shirtB, SortOrder: 'Cloth2', Worn: false },
        { Asset: shirtA, SortOrder: 'Cloth10', Worn: true },
        { Asset: ropeA, SortOrder: 'ItemArms1', Worn: false },
        { Asset: shirtA, SortOrder: 'cloth', Worn: false },
      ],
    };
    const controller = createInventorySortController({ win });
    const base = vi.fn();
    const reference = win.DialogInventory
      .slice()
      .sort((a, b) => a.SortOrder.localeCompare(b.SortOrder, undefined, { numeric: true, sensitivity: 'base' }));

    for (let i = 0; i < 3; i++) {
      // DialogInventoryBuild resets and re-sorts DialogInventory on each equip.
      win.DialogInventory = win.DialogInventory.slice().reverse();
      const expected = win.DialogInventory.slice().sort((a, b) =>
        a.SortOrder.localeCompare(b.SortOrder, undefined, { numeric: true, sensitivity: 'base' }),
      );
      expect(invokeHook(controller.hook, base, [])).toBeUndefined();
      expect(win.DialogInventory.map((item) => item.SortOrder)).toEqual(
        expected.map((item) => item.SortOrder),
      );
    }
    expect(base).not.toHaveBeenCalled();
    expect(controller.getStats()).toEqual({ fastSorts: 3, delegated: 0 });
    expect(reference.map((item) => item.SortOrder).sort()).toEqual(
      win.DialogInventory.map((item) => item.SortOrder).sort(),
    );
  });
});
