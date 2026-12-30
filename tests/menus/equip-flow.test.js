import { describe, expect, it, vi } from 'vitest';
import {
  createInventorySortController,
  createReplaceAppearanceController,
} from '../../src/optimisations/menus/index.js';
import { invokeHook } from './fake-ctx.js';

function makeGroup(name, overrides = {}) {
  return { Name: name, Family: 'Female3DCG', AllowNone: true, ...overrides };
}

function makeAsset(group, name) {
  return {
    Group: group,
    Name: name,
    DefaultColor: ['#ffffff'],
    Difficulty: 1,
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
 * Here the hook under test is InventoryReplaceAppearance; CharacterLoadEffect
 * and PoseRefresh are game-owned spies that must still run on every check.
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
    const asset = makeAsset(makeGroup(`Group${i}`), `Asset${i}`);
    groupAssets.push(asset);
    assetTable.push(asset);
  }

  const mandatoryItem = makeItem(bodyAsset);
  const player = {
    AssetFamily: 'Female3DCG',
    Appearance: [makeItem(shirtA), ...groupAssets.map((asset) => makeItem(asset))],
  };
  const helper = {
    CharacterID: 'InventoryAllow',
    _Appearance: [],
    get Appearance() {
      return this._Appearance;
    },
    set Appearance(value) {
      this._Appearance = value;
    },
  };
  const win = { Asset: assetTable };
  const replaceBase = createReplaceBase(assetTable, mandatoryItem);
  const controller = createReplaceAppearanceController({ win, compat });
  const loadEffect = vi.fn();
  const poseRefresh = vi.fn();

  const inventoryDisallow = (C, asset) => {
    // R135 Inventory.js:610-666: filter out the target asset's group, replace
    // the helper's appearance through the hooked function, then update effects.
    const filtered = C.Appearance.filter((item) => item.Asset.Group.Name !== asset.Group.Name);
    invokeHook(controller.hook, replaceBase, [helper, filtered]);
    loadEffect(helper);
    poseRefresh(helper);
    return null;
  };

  const inventoryAllow = (C, asset) => inventoryDisallow(C, asset) === null;

  const equip = (asset) => {
    // R135 CharacterAppearanceSetItem + CharacterRefresh: remove the previous
    // item(s) in that group, append the new Item object at the end.
    player.Appearance = player.Appearance.filter((item) => item.Asset.Group.Name !== asset.Group.Name);
    player.Appearance.push(makeItem(asset));
  };

  return {
    assetTable,
    bodyAsset,
    shirtA,
    shirtB,
    ropeA,
    ropeB,
    mandatoryItem,
    player,
    helper,
    controller,
    replaceBase,
    loadEffect,
    poseRefresh,
    inventoryAllow,
    equip,
  };
}

describe('Appearance equip flow through menu-cache hooks', () => {
  it('fast-paths repeated helper checks for the same group and stays valid after equipping', () => {
    const world = createEquipWorld();
    const {
      player,
      helper,
      controller,
      replaceBase,
      loadEffect,
      poseRefresh,
      inventoryAllow,
      equip,
      shirtA,
      shirtB,
      ropeA,
      ropeB,
      mandatoryItem,
    } = world;

    // Click a Cloth item (applies to the candidate in the grid). The check
    // builds the helper without Cloth items; the first call runs the base once.
    expect(inventoryAllow(player, shirtB)).toBe(true);
    expect(replaceBase).toHaveBeenCalledTimes(1);
    expect(replaceBase.mock.calls[0][0]).toBe(helper);
    expect(helper.Appearance[0]).toBe(mandatoryItem);
    expect(helper.Appearance).toHaveLength(40);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 1 });
    expect(loadEffect).toHaveBeenCalledTimes(1);
    expect(poseRefresh).toHaveBeenCalledTimes(1);

    // The grid's GetClickStatus runs InventoryAllow for every item of the same
    // group with a fresh filtered array holding the same item references.
    expect(inventoryAllow(player, shirtA)).toBe(true);
    expect(inventoryAllow(player, shirtB)).toBe(true);
    expect(replaceBase).toHaveBeenCalledTimes(1);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 2, baseCalls: 1 });
    expect(helper.Appearance).toHaveLength(40);
    expect(helper.Appearance.some((item) => item.Asset.Group.Name === 'Cloth')).toBe(false);
    // Game-owned effect/pose refresh still ran for every check.
    expect(loadEffect).toHaveBeenCalledTimes(3);
    expect(poseRefresh).toHaveBeenCalledTimes(3);

    // Equip ShirtB on the player (CharacterAppearanceSetItem + CharacterRefresh).
    equip(shirtB);
    expect(player.Appearance.some((item) => item.Asset === shirtB)).toBe(true);

    // Helper checks for Cloth still exclude all Cloth items, so the filtered
    // input is unchanged and the hook must keep hitting.
    expect(inventoryAllow(player, shirtA)).toBe(true);
    expect(inventoryAllow(player, shirtB)).toBe(true);
    expect(replaceBase).toHaveBeenCalledTimes(1);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 4, baseCalls: 1 });
    expect(helper.Appearance.some((item) => item.Asset.Group.Name === 'Cloth')).toBe(false);
    expect(loadEffect).toHaveBeenCalledTimes(5);
    expect(poseRefresh).toHaveBeenCalledTimes(5);

    // Equip a restraint in another group. The helper check for ItemArms now
    // includes the new worn ShirtB item, so the input changed: base runs once,
    // rebuilds the helper appearance with ShirtB, and caches the new snapshot.
    equip(ropeA);
    expect(inventoryAllow(player, ropeB)).toBe(true);
    expect(replaceBase).toHaveBeenCalledTimes(2);
    expect(helper.Appearance.some((item) => item.Asset === shirtB)).toBe(true);
    expect(helper.Appearance.some((item) => item.Asset.Group.Name === 'ItemArms')).toBe(false);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 4, baseCalls: 2 });

    // Repeated checks for the same ItemArms group hit the new snapshot.
    expect(inventoryAllow(player, ropeA)).toBe(true);
    expect(replaceBase).toHaveBeenCalledTimes(2);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 5, baseCalls: 2 });

    // An in-place mutation of a mandatory helper item must not be served from
    // the stale snapshot: the base rebuilds and normalizes it again.
    mandatoryItem.Property = null;
    expect(inventoryAllow(player, ropeA)).toBe(true);
    expect(replaceBase).toHaveBeenCalledTimes(3);
    expect(mandatoryItem.Property).toEqual({});
    expect(controller.getStats()).toMatchObject({ fastPathHits: 5, baseCalls: 3 });
  });

  it('does not reuse a helper snapshot when the helper Appearance changes in place', () => {
    const world = createEquipWorld();
    const { player, helper, controller, replaceBase, inventoryAllow, shirtB } = world;

    inventoryAllow(player, shirtB);
    inventoryAllow(player, shirtB);
    expect(replaceBase).toHaveBeenCalledTimes(1);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 1 });

    // Simulate foreign code replacing an item in the helper's appearance.
    helper._Appearance = helper.Appearance.slice(0, -1);
    inventoryAllow(player, shirtB);
    expect(replaceBase).toHaveBeenCalledTimes(2);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 2 });
    expect(helper.Appearance).toHaveLength(40);
  });

  it('always delegates every helper check when an external addon hooks the target', () => {
    const compat = { isTargetExclusive: vi.fn(() => false) };
    const world = createEquipWorld({ compat });
    const { player, helper, controller, replaceBase, loadEffect, poseRefresh, inventoryAllow, shirtA, shirtB } = world;

    inventoryAllow(player, shirtB);
    inventoryAllow(player, shirtA);
    inventoryAllow(player, shirtB);

    expect(replaceBase).toHaveBeenCalledTimes(3);
    expect(compat.isTargetExclusive).toHaveBeenCalledTimes(3);
    expect(compat.isTargetExclusive).toHaveBeenCalledWith('InventoryReplaceAppearance');
    expect(controller.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 3, estimatedBytes: 0 });
    expect(helper.Appearance.length).toBeGreaterThan(0);
    expect(loadEffect).toHaveBeenCalledTimes(3);
    expect(poseRefresh).toHaveBeenCalledTimes(3);
  });

  it('resumes the fast path after one rebuild when the external hook is gone and delegates when it returns', () => {
    let exclusive = false;
    const compat = { isTargetExclusive: vi.fn(() => exclusive) };
    const world = createEquipWorld({ compat });
    const { player, controller, replaceBase, inventoryAllow, shirtA } = world;

    inventoryAllow(player, shirtA);
    expect(replaceBase).toHaveBeenCalledTimes(1);
    inventoryAllow(player, shirtA);
    expect(replaceBase).toHaveBeenCalledTimes(2);

    // While an external hook is active, BCO does no snapshot bookkeeping.
    // After it is gone, the first call rebuilds and stores a fresh snapshot,
    // then later calls hit the fast path.
    exclusive = true;
    inventoryAllow(player, shirtA);
    expect(replaceBase).toHaveBeenCalledTimes(3);
    inventoryAllow(player, shirtA);
    expect(replaceBase).toHaveBeenCalledTimes(3);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 3 });

    exclusive = false;
    inventoryAllow(player, shirtA);
    expect(replaceBase).toHaveBeenCalledTimes(4);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 4 });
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
