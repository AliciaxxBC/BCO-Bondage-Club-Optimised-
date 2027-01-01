import { describe, expect, it, vi } from 'vitest';
import {
  REPLACE_APPEARANCE_TARGET,
  createReplaceAppearanceController,
} from '../../src/optimisations/menus/index.js';
import { invokeHook } from './fake-ctx.js';

function makeAsset(group, name, overrides = {}) {
  return {
    Group: group,
    Name: name,
    DefaultColor: ['#ffffff', '#000000'],
    Difficulty: 2,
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

function makeHelper(overrides = {}) {
  return {
    CharacterID: 'InventoryAllow',
    _Appearance: [],
    get Appearance() {
      return this._Appearance;
    },
    set Appearance(value) {
      this._Appearance = value;
    },
    ...overrides,
  };
}

/**
 * Test double that mirrors the parts of R135 InventoryReplaceAppearance /
 * InventoryWearItems that matter for the hook contract: it sets the helper
 * Appearance, runs the same normalization checks, de-duplicates by asset group
 * keeping the last item, and returns a configurable marker.
 */
function createFakeBase(assetTable, options = {}) {
  const base = vi.fn(function fakeReplaceAppearance(C, items) {
    if (options.throws) throw options.throws;
    const deduped = new Map();
    if (Array.isArray(items)) {
      for (const item of items) {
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
    }
    C._Appearance = Array.from(deduped.values());
    return options.returnValue !== undefined ? options.returnValue : 'base-result';
  });
  return base;
}

function setup(overrides = {}) {
  const assetA = makeAsset('Cloth', 'Shirt');
  const assetB = makeAsset('ClothLower', 'Skirt');
  const assetTable = [assetA, assetB];
  const itemA = makeItem(assetA);
  const itemB = makeItem(assetB);
  const helper = makeHelper();
  const win = { Asset: assetTable, ...(overrides.win || {}) };
  const base = overrides.base || createFakeBase(assetTable, overrides.baseOptions || {});
  const controller = createReplaceAppearanceController({ win });
  const items = overrides.items || [itemA, itemB];
  return { assetA, assetB, assetTable, itemA, itemB, helper, win, base, controller, items };
}

describe('InventoryReplaceAppearance helper fast path', () => {
  it('uses the contract target and exposes zeroed stats', () => {
    expect(REPLACE_APPEARANCE_TARGET).toBe('InventoryReplaceAppearance');
    const controller = createReplaceAppearanceController({ win: { Asset: [] } });
    expect(controller.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 0, estimatedBytes: 0 });
  });

  it('does not affect non-helper characters', () => {
    for (const CharacterID of ['Player', 'InventoryAllow2', '', undefined]) {
      const { helper, items, base, controller } = setup();
      helper.CharacterID = CharacterID;
      const thisArg = { marker: 'this' };
      const args = [helper, items, undefined];

      const first = invokeHook(controller.hook, base, args, thisArg);
      const second = invokeHook(controller.hook, base, args, thisArg);

      expect(first).toBe('base-result');
      expect(second).toBe('base-result');
      expect(base).toHaveBeenCalledTimes(2);
      expect(base.mock.instances[0]).toBe(thisArg);
      expect(base.mock.calls[0][0]).toBe(helper);
      expect(base.mock.calls[0][1]).toBe(items);
      expect(helper.Appearance).toEqual([items[0], items[1]]);
      expect(controller.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 2 });
    }
  });

  it('hits only for identical valid input and unchanged helper appearance', () => {
    const { helper, items, base, controller } = setup();
    const thisArg = { marker: 'this' };
    const args = [helper, items, undefined];

    const first = invokeHook(controller.hook, base, args, thisArg);
    expect(first).toBe('base-result');
    expect(base).toHaveBeenCalledTimes(1);
    expect(base.mock.instances[0]).toBe(thisArg);
    expect(base.mock.calls[0][0]).toBe(helper);
    expect(base.mock.calls[0][1]).toBe(items);
    expect(helper.Appearance).toEqual([items[0], items[1]]);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 1 });

    // A new array with the same item references and order is what
    // InventoryDisallow passes on the next asset of the same group.
    const secondArgs = [helper, items.slice(), undefined];
    const second = invokeHook(controller.hook, base, secondArgs, thisArg);
    expect(second).toBeUndefined();
    expect(base).toHaveBeenCalledTimes(1);
    expect(helper.Appearance).toEqual([items[0], items[1]]);
    expect(helper.Appearance[0]).toBe(items[0]);
    expect(helper.Appearance[1]).toBe(items[1]);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 1 });

    // The same array reference also hits, and null options are equivalent to
    // undefined (R135 `options ?? {}`).
    const third = invokeHook(controller.hook, base, [helper, items, null], thisArg);
    expect(third).toBeUndefined();
    expect(base).toHaveBeenCalledTimes(1);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 2, baseCalls: 1 });
  });

  it('delegates when options are provided (even an empty object)', () => {
    const { helper, items, base, controller } = setup();

    invokeHook(controller.hook, base, [helper, items, { neverFallback: true }]);
    invokeHook(controller.hook, base, [helper, items.slice(), { neverFallback: false }]);
    invokeHook(controller.hook, base, [helper, items.slice(), {}]);
    expect(base).toHaveBeenCalledTimes(3);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 3 });

    // Null options are eligible and establish the snapshot.
    invokeHook(controller.hook, base, [helper, items.slice(), null]);
    expect(base).toHaveBeenCalledTimes(4);
    invokeHook(controller.hook, base, [helper, items.slice(), undefined]);
    expect(base).toHaveBeenCalledTimes(4);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 4 });
  });

  it.each([
    ['reordered items', (ctx) => [ctx.itemB, ctx.itemA]],
    ['a different Item reference', (ctx) => [makeItem(ctx.assetA), ctx.itemB]],
    ['an added item', (ctx) => [ctx.itemA, ctx.itemB, makeItem(makeAsset('ItemArms', 'Rope'))]],
    ['a removed item', (ctx) => [ctx.itemA]],
    ['a duplicate group', (ctx) => [ctx.itemA, makeItem(ctx.assetA)]],
  ])('misses when the input changes (%s) and caches the new state', (_name, buildNext) => {
    const ctx = setup();
    const { helper, items, base, controller } = ctx;
    // Add any extra asset used by the scenario to the Asset table.
    const nextItems = buildNext(ctx);
    for (const item of nextItems) {
      if (item && item.Asset && !ctx.assetTable.includes(item.Asset)) ctx.assetTable.push(item.Asset);
    }

    invokeHook(controller.hook, base, [helper, items]);
    invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(base).toHaveBeenCalledTimes(1);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 1 });

    invokeHook(controller.hook, base, [helper, nextItems]);
    expect(base).toHaveBeenCalledTimes(2);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 2 });

    // The new input is now cached.
    invokeHook(controller.hook, base, [helper, nextItems.slice()]);
    expect(base).toHaveBeenCalledTimes(2);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 2, baseCalls: 2 });
  });

  it.each([
    ['replaced item in helper appearance', (helper, items) => {
      helper._Appearance = [items[0]];
    }],
    ['swapped helper appearance order', (helper, items) => {
      helper._Appearance = [items[1], items[0]];
    }],
    ['extra item in helper appearance', (helper, items) => {
      helper._Appearance = [items[0], items[1], items[0]];
    }],
    ['cleared helper appearance', (helper) => {
      helper._Appearance = [];
    }],
  ])('misses when the helper appearance changed (%s)', (_name, tamper) => {
    const { helper, items, base, controller } = setup();

    invokeHook(controller.hook, base, [helper, items]);
    invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(base).toHaveBeenCalledTimes(1);

    tamper(helper, items);
    invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(base).toHaveBeenCalledTimes(2);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 2 });
    expect(helper.Appearance).toEqual([items[0], items[1]]);

    invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(base).toHaveBeenCalledTimes(2);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 2, baseCalls: 2 });
  });

  it.each([
    ['Property is null', (item) => { item.Property = null; }, (item) => expect(item.Property).toEqual({})],
    ['Property is an array', (item) => { item.Property = []; }, (item) => expect(item.Property).toEqual({})],
    ['Color is not an array', (item) => { item.Color = '#fff'; }, (item) => expect(Array.isArray(item.Color)).toBe(true)],
    ['Difficulty is NaN', (item) => { item.Difficulty = Number.NaN; }, (item) => expect(item.Difficulty).toBe(2)],
    ['Difficulty is a string', (item) => { item.Difficulty = '3'; }, (item) => expect(item.Difficulty).toBe(2)],
    ['Craft is invalid', (item) => { item.Craft = 'bad'; }, (item) => expect(item.Craft).toBeUndefined()],
  ])('misses until the base has normalized items (%s)', (_name, mutate, checkNormalized) => {
    const { helper, items, base, controller } = setup();

    invokeHook(controller.hook, base, [helper, items]);
    invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(base).toHaveBeenCalledTimes(1);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 1 });

    mutate(items[0]);
    invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(base).toHaveBeenCalledTimes(2);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 2 });
    checkNormalized(items[0]);

    invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(base).toHaveBeenCalledTimes(2);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 2, baseCalls: 2 });
  });

  it.each([
    ['null item', (ctx) => [ctx.itemA, null]],
    ['primitive item', (ctx) => [ctx.itemA, 'bad']],
    ['item whose Asset is not in Asset[]', (ctx) => {
      const alien = makeAsset('Cloth', 'Alien');
      return [ctx.itemA, makeItem(alien)];
    }],
    ['item without Asset', (ctx) => [ctx.itemA, { Property: {}, Color: [], Difficulty: 0 }]],
    ['sparse array', (ctx) => {
      const sparse = new Array(2);
      sparse[0] = ctx.itemA;
      return sparse;
    }],
  ])('always delegates when an input item is invalid (%s)', (_name, buildItems) => {
    const ctx = setup();
    const { helper, base, controller } = ctx;
    const items = buildItems(ctx);

    invokeHook(controller.hook, base, [helper, items]);
    invokeHook(controller.hook, base, [helper, items]);
    invokeHook(controller.hook, base, [helper, items]);

    expect(base).toHaveBeenCalledTimes(3);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 3 });
  });

  it('delegates when win.Asset is not an array or no window exists', () => {
    for (const win of [null, { Asset: { length: 0 } }]) {
      const assetA = makeAsset('Cloth', 'Shirt');
      const itemA = makeItem(assetA);
      const helper = makeHelper();
      const controller = createReplaceAppearanceController({ win });
      const base = vi.fn((C, items) => {
        C._Appearance = items.slice();
        return 'base-result';
      });

      invokeHook(controller.hook, base, [helper, [itemA]]);
      invokeHook(controller.hook, base, [helper, [itemA]]);

      expect(base).toHaveBeenCalledTimes(2);
      expect(controller.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 2 });
    }
  });

  it('misses when an item Asset is reassigned in place', () => {
    const { itemA, items, helper, base, controller } = setup();

    invokeHook(controller.hook, base, [helper, items]);
    expect(invokeHook(controller.hook, base, [helper, items.slice()])).toBeUndefined();
    expect(base).toHaveBeenCalledTimes(1);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 1 });

    itemA.Asset = makeAsset('Cloth', 'Alien');
    expect(invokeHook(controller.hook, base, [helper, items.slice()])).toBe('base-result');
    expect(base).toHaveBeenCalledTimes(2);
    // The fake base rejected the invalid Asset, so the helper lost that item.
    expect(helper.Appearance).toEqual([items[1]]);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 2 });

    // Invalid input stays delegated until the base accepts it again.
    invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(base).toHaveBeenCalledTimes(3);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 3 });
  });

  it('validates membership with a Set and rebuilds it when table anchors change', () => {
    const { assetTable, helper, base, controller } = setup();
    const itemA = makeItem(assetTable[0]);
    const itemB = makeItem(assetTable[1]);
    const items = [itemA, itemB];

    invokeHook(controller.hook, base, [helper, items]);
    expect(base).toHaveBeenCalledTimes(1);

    // Replace the first anchor with a new Asset (same table length). The next
    // miss must rebuild membership from the current table and accept the new Asset.
    const alien = makeAsset('Cloth', 'Replacement');
    assetTable[0] = alien;
    const nextItems = [makeItem(alien), itemB];
    expect(invokeHook(controller.hook, base, [helper, nextItems])).toBe('base-result');
    expect(base).toHaveBeenCalledTimes(2);
    expect(helper.Appearance).toEqual(nextItems);

    // The rebuilt lookup cached the new Asset: this call hits the new snapshot.
    expect(invokeHook(controller.hook, base, [helper, nextItems.slice()])).toBeUndefined();
    expect(base).toHaveBeenCalledTimes(2);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 2 });
  });

  it('falls back safely and refreshes the snapshot when the Asset table changes', () => {
    const { win, helper, items, base, controller } = setup();

    invokeHook(controller.hook, base, [helper, items]);
    invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(base).toHaveBeenCalledTimes(1);

    // Adding an asset changes Asset.length: the snapshot's cached validity is
    // not trusted; the base runs once and a new snapshot is stored.
    win.Asset.push(makeAsset('ItemArms', 'NewAsset'));
    invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(base).toHaveBeenCalledTimes(2);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 2 });
    invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(base).toHaveBeenCalledTimes(2);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 2, baseCalls: 2 });

    // Replacing the Asset array with a different array (same items) also
    // delegates once rather than trusting an old table identity.
    win.Asset = win.Asset.slice();
    invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(base).toHaveBeenCalledTimes(3);
    invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(base).toHaveBeenCalledTimes(3);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 3, baseCalls: 3 });
  });

  it('delegates when the helper Appearance is not an array', () => {
    const helper = { CharacterID: 'InventoryAllow', Appearance: null };
    const assetA = makeAsset('Cloth', 'Shirt');
    const itemA = makeItem(assetA);
    const controller = createReplaceAppearanceController({ win: { Asset: [assetA] } });
    const base = vi.fn(() => 'base-result');

    invokeHook(controller.hook, base, [helper, [itemA]]);
    invokeHook(controller.hook, base, [helper, [itemA]]);
    expect(base).toHaveBeenCalledTimes(2);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 2 });
  });

  it('propagates base errors unchanged, counts the base call and stores no snapshot', () => {
    const { helper, items, controller } = setup();
    const boom = new Error('base replace failed');
    let shouldThrow = true;
    const base = vi.fn(function throwingBase(C, incoming) {
      if (shouldThrow) throw boom;
      C._Appearance = incoming.slice();
      return 'base-result';
    });

    expect(() => invokeHook(controller.hook, base, [helper, items])).toThrow(boom);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 1 });
    // No snapshot was stored by the failed call: this call also reaches base.
    expect(() => invokeHook(controller.hook, base, [helper, items])).toThrow(boom);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 2 });

    shouldThrow = false;
    expect(invokeHook(controller.hook, base, [helper, items])).toBe('base-result');
    expect(controller.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 3 });
    expect(invokeHook(controller.hook, base, [helper, items.slice()])).toBeUndefined();
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 3 });
  });

  it('works with duplicate groups (base de-duplicates, snapshot records the real output)', () => {
    const { assetA, helper, base, controller } = setup();
    const first = makeItem(assetA);
    const second = makeItem(assetA);
    const items = [first, second];

    invokeHook(controller.hook, base, [helper, items]);
    expect(base).toHaveBeenCalledTimes(1);
    expect(helper.Appearance).toEqual([second]);
    expect(helper.Appearance[0]).toBe(second);

    const result = invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(result).toBeUndefined();
    expect(base).toHaveBeenCalledTimes(1);
    expect(helper.Appearance).toEqual([second]);
    expect(helper.Appearance[0]).toBe(second);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 1 });
  });

  it('handles an empty item array', () => {
    const { helper, base, controller } = setup();
    const items = [];

    invokeHook(controller.hook, base, [helper, items]);
    expect(base).toHaveBeenCalledTimes(1);
    expect(helper.Appearance).toEqual([]);

    expect(invokeHook(controller.hook, base, [helper, items.slice()])).toBeUndefined();
    expect(base).toHaveBeenCalledTimes(1);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 1 });
  });

  it('preserves base return values, arguments and this on delegated calls', () => {
    const { assetA, itemA, helper, base, controller } = setup();
    helper.CharacterID = 'Player';
    const thisArg = { marker: 'this' };
    const args = [helper, [itemA], undefined];

    const result = invokeHook(controller.hook, base, args, thisArg);

    expect(result).toBe('base-result');
    expect(base).toHaveBeenCalledTimes(1);
    expect(base.mock.instances[0]).toBe(thisArg);
    expect(base.mock.calls[0]).toHaveLength(3);
    expect(base.mock.calls[0][0]).toBe(helper);
    expect(base.mock.calls[0][1]).toBe(args[1]);
    expect(base.mock.calls[0][1][0]).toBe(itemA);
    expect(base.mock.calls[0][2]).toBeUndefined();
    expect(assetA).toBe(itemA.Asset);
  });

  it('clear drops snapshots but keeps counters; dispose resets and late calls delegate', () => {
    const { helper, items, base, controller } = setup();

    invokeHook(controller.hook, base, [helper, items]);
    invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 1 });

    controller.clear();
    invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(base).toHaveBeenCalledTimes(2);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 2 });
    invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(base).toHaveBeenCalledTimes(2);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 2, baseCalls: 2 });

    controller.dispose();
    expect(controller.getStats()).toEqual({ fastPathHits: 0, baseCalls: 0, estimatedBytes: 0 });

    // Late calls after dispose always delegate and leave stats at zero.
    const late1 = invokeHook(controller.hook, base, [helper, items]);
    const late2 = invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(late1).toBe('base-result');
    expect(late2).toBe('base-result');
    expect(base).toHaveBeenCalledTimes(4);
    expect(controller.getStats()).toEqual({ fastPathHits: 0, baseCalls: 0, estimatedBytes: 0 });
    expect(() => controller.dispose()).not.toThrow();
  });

  it('works after re-creation following dispose', () => {
    const { helper, items, base, controller } = setup();
    controller.dispose();
    const fresh = createReplaceAppearanceController({ win: { Asset: [items[0].Asset, items[1].Asset] } });

    invokeHook(fresh.hook, base, [helper, items]);
    expect(base).toHaveBeenCalledTimes(1);
    expect(invokeHook(fresh.hook, base, [helper, items.slice()])).toBeUndefined();
    expect(base).toHaveBeenCalledTimes(1);
    expect(fresh.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 1 });
  });

  it('does not hit when a mandatory helper appearance item loses normalization', () => {
    const assetA = makeAsset('Cloth', 'Shirt');
    const assetB = makeAsset('ClothLower', 'Skirt');
    const assetTable = [assetA, assetB];
    const itemA = makeItem(assetA);
    const mandatory = makeItem(assetB);
    const helper = makeHelper();
    const win = { Asset: assetTable };
    const base = vi.fn(function fakeReplaceWithMandatory(C, items) {
      for (const item of [mandatory, ...items]) {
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
      }
      C._Appearance = [mandatory, ...items];
      return 'base-result';
    });
    const controller = createReplaceAppearanceController({ win });

    const first = invokeHook(controller.hook, base, [helper, [itemA], undefined]);
    expect(first).toBe('base-result');
    expect(base).toHaveBeenCalledTimes(1);
    expect(helper.Appearance).toEqual([mandatory, itemA]);

    const hit = invokeHook(controller.hook, base, [helper, [itemA], undefined]);
    expect(hit).toBeUndefined();
    expect(base).toHaveBeenCalledTimes(1);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 1 });

    // Mutate only the mandatory (non-input) appearance item in place. The base
    // rebuild would normalize it again, so the hook must not take the fast path.
    helper.Appearance[0].Property = null;
    const rebuilt = invokeHook(controller.hook, base, [helper, [itemA], undefined]);
    expect(rebuilt).toBe('base-result');
    expect(base).toHaveBeenCalledTimes(2);
    expect(helper.Appearance[0].Property).toEqual({});
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 2 });

    // An in-place asset reference change on a mandatory item is also a miss.
    helper.Appearance[0].Asset = assetA;
    const rebuiltAgain = invokeHook(controller.hook, base, [helper, [itemA], undefined]);
    expect(rebuiltAgain).toBe('base-result');
    expect(base).toHaveBeenCalledTimes(3);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 3 });
  });

  it('tracks upper-bound estimated bytes per helper, replaces snapshots and clears', () => {
    const { helper, items, base, controller } = setup();

    // 256 + (2 input items + 2 output items) * 16 = 320.
    invokeHook(controller.hook, base, [helper, items]);
    expect(controller.getStats()).toMatchObject({ estimatedBytes: 320 });

    // Hits do not change the estimate.
    invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(controller.getStats()).toMatchObject({ estimatedBytes: 320 });

    // A smaller input replaces the same helper snapshot (base output de-dupes
    // to one item): 256 + (1 + 1) * 16 = 288, never added on top.
    const single = [items[0]];
    invokeHook(controller.hook, base, [helper, single]);
    expect(controller.getStats()).toMatchObject({ estimatedBytes: 288 });

    // A second helper character adds its own upper-bound estimate.
    const helper2 = makeHelper();
    invokeHook(controller.hook, base, [helper2, items]);
    expect(controller.getStats()).toMatchObject({ estimatedBytes: 288 + 320 });

    controller.clear();
    expect(controller.getStats()).toMatchObject({ estimatedBytes: 0 });
    invokeHook(controller.hook, base, [helper, items]);
    expect(controller.getStats().estimatedBytes).toBe(320);

    controller.dispose();
    expect(controller.getStats()).toEqual({ fastPathHits: 0, baseCalls: 0, estimatedBytes: 0 });
  });

  it('registers with an optional cache manager and reports lifecycle changes', () => {
    const assetA = makeAsset('Cloth', 'Shirt');
    const assetB = makeAsset('ClothLower', 'Skirt');
    const assetTable = [assetA, assetB];
    const itemA = makeItem(assetA);
    const itemB = makeItem(assetB);
    const helper = makeHelper();
    const win = { Asset: assetTable };
    const base = createFakeBase(assetTable);
    const definitions = [];
    const handles = [];
    const manager = {
      register: vi.fn((definition) => {
        definitions.push(definition);
        const handle = {
          id: definition.id,
          report: vi.fn(),
          unregister: vi.fn(),
        };
        handles.push(handle);
        return handle;
      }),
    };
    const controller = createReplaceAppearanceController({ win, cacheManager: manager });

    expect(manager.register).toHaveBeenCalledTimes(1);
    expect(definitions[0]).toMatchObject({
      id: 'menu-cache.replaceAppearance',
      category: 'appearance',
      priority: 3,
      scope: 'session',
    });
    expect(typeof definitions[0].getStats).toBe('function');
    expect(typeof definitions[0].trimTo).toBe('function');
    expect(typeof definitions[0].clear).toBe('function');
    expect(definitions[0].getStats()).toMatchObject({
      bytes: 0,
      entries: 0,
      hits: 0,
      misses: 0,
      evictions: 0,
    });

    const items = [itemA, itemB];
    invokeHook(controller.hook, base, [helper, items]);
    expect(handles[0].report).toHaveBeenLastCalledWith(320, 1);
    expect(definitions[0].getStats()).toMatchObject({
      bytes: 320,
      entries: 1,
      hits: 0,
      misses: 1,
    });

    invokeHook(controller.hook, base, [helper, items.slice()]);
    expect(definitions[0].getStats()).toMatchObject({ bytes: 320, entries: 1, hits: 1 });

    definitions[0].clear();
    expect(controller.getStats()).toEqual({ fastPathHits: 1, baseCalls: 1, estimatedBytes: 0 });
    expect(handles[0].report).toHaveBeenLastCalledWith(0, 0);

    invokeHook(controller.hook, base, [helper, items]);
    definitions[0].trimTo(0);
    expect(controller.getStats()).toMatchObject({ estimatedBytes: 0 });
    expect(handles[0].report).toHaveBeenLastCalledWith(0, 0);

    controller.dispose();
    expect(handles[0].unregister).toHaveBeenCalledTimes(1);
  });

  it('tolerates a missing, null-returning or throwing cache manager', () => {
    for (const cacheManager of [null, {}, { register: () => null }]) {
      const { helper, items, base } = setup();
      const controller = createReplaceAppearanceController({
        win: { Asset: [items[0].Asset, items[1].Asset] },
        cacheManager,
      });
      invokeHook(controller.hook, base, [helper, items]);
      invokeHook(controller.hook, base, [helper, items.slice()]);
      expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 1, estimatedBytes: 320 });
      expect(() => controller.dispose()).not.toThrow();
    }

    const throwing = setup();
    const brokenController = createReplaceAppearanceController({
      win: throwing.win,
      cacheManager: {
        register: () => {
          throw new Error('manager unavailable');
        },
      },
    });
    invokeHook(brokenController.hook, throwing.base, [throwing.helper, throwing.items]);
    expect(brokenController.getStats().estimatedBytes).toBe(320);

    const throwingAgain = setup();
    let reportCalls = 0;
    const throwingHandleController = createReplaceAppearanceController({
      win: throwingAgain.win,
      cacheManager: {
        register: () => ({
          report: () => {
            reportCalls += 1;
            throw new Error('report failed');
          },
          unregister: () => {
            throw new Error('unregister failed');
          },
        }),
      },
    });
    expect(() =>
      invokeHook(throwingHandleController.hook, throwingAgain.base, [throwingAgain.helper, throwingAgain.items]),
    ).not.toThrow();
    expect(reportCalls).toBeGreaterThan(0);
    expect(throwingHandleController.getStats().estimatedBytes).toBe(320);
    expect(() => throwingHandleController.dispose()).not.toThrow();
  });
});

describe('InventoryReplaceAppearance addon compatibility gate', () => {
  it('delegates to the normal chain when compat reports external hooks', () => {
    const { helper, items, base, assetTable } = setup();
    const compat = { isTargetExclusive: vi.fn(() => false) };
    let assetReads = 0;
    const win = {
      get Asset() {
        assetReads += 1;
        return assetTable;
      },
    };
    const controller = createReplaceAppearanceController({ win, compat });

    const first = invokeHook(controller.hook, base, [helper, items, undefined]);
    const second = invokeHook(controller.hook, base, [helper, items.slice(), null]);

    expect(first).toBe('base-result');
    expect(second).toBe('base-result');
    expect(base).toHaveBeenCalledTimes(2);
    expect(compat.isTargetExclusive).toHaveBeenCalledWith(REPLACE_APPEARANCE_TARGET);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 2, estimatedBytes: 0 });
    expect(assetReads).toBe(0);
    expect(helper.Appearance).toEqual([items[0], items[1]]);
  });

  it('does not read the Asset table for non-helper calls', () => {
    const assetA = makeAsset('Cloth', 'Shirt');
    const itemA = makeItem(assetA);
    const helper = makeHelper();
    helper.CharacterID = 'Player';
    let assetReads = 0;
    const win = {
      get Asset() {
        assetReads += 1;
        return [assetA];
      },
    };
    const base = createFakeBase([assetA]);
    const controller = createReplaceAppearanceController({ win });

    invokeHook(controller.hook, base, [helper, [itemA], undefined]);

    expect(base).toHaveBeenCalledTimes(1);
    expect(assetReads).toBe(0);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 1, estimatedBytes: 0 });
  });

  it('delegates when reading hook arguments throws', () => {
    const { assetTable } = setup();
    const controller = createReplaceAppearanceController({
      win: { Asset: assetTable },
      compat: { isTargetExclusive: vi.fn(() => true) },
    });
    const hostileArgs = [];
    Object.defineProperty(hostileArgs, 0, {
      get() {
        throw new Error('args getter failed');
      },
    });
    const next = vi.fn(() => 'base-result');

    // BCO must not touch args outside its guard; next receives the same array once.
    expect(controller.hook(hostileArgs, next)).toBe('base-result');
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(hostileArgs);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 1, estimatedBytes: 0 });
  });

  it('skips the compat query for non-helper calls', () => {
    const { helper, items, base, assetTable } = setup();
    helper.CharacterID = 'Player';
    const compat = { isTargetExclusive: vi.fn(() => false) };
    const controller = createReplaceAppearanceController({
      win: { Asset: assetTable },
      compat,
    });

    expect(invokeHook(controller.hook, base, [helper, items.slice()])).toBe('base-result');
    expect(base).toHaveBeenCalledTimes(1);
    expect(compat.isTargetExclusive).not.toHaveBeenCalled();
  });

  it('delegates conservatively when the compat check throws and base errors propagate', () => {
    const { helper, items, assetTable } = setup();
    const compat = {
      isTargetExclusive() {
        throw new Error('compat failed');
      },
    };
    const controller = createReplaceAppearanceController({
      win: { Asset: assetTable },
      compat,
    });
    const boom = new Error('base replace failed');
    const base = vi.fn(() => {
      throw boom;
    });

    expect(() => invokeHook(controller.hook, base, [helper, items])).toThrow(boom);
    expect(base).toHaveBeenCalledTimes(1);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 0, baseCalls: 1 });
  });

  it('uses the fast path normally when compat reports the target is exclusive', () => {
    const { helper, items, base, assetTable } = setup();
    const compat = { isTargetExclusive: vi.fn(() => true) };
    const controller = createReplaceAppearanceController({
      win: { Asset: assetTable },
      compat,
    });

    invokeHook(controller.hook, base, [helper, items]);
    expect(invokeHook(controller.hook, base, [helper, items.slice()])).toBeUndefined();

    expect(base).toHaveBeenCalledTimes(1);
    expect(compat.isTargetExclusive).toHaveBeenCalledWith(REPLACE_APPEARANCE_TARGET);
    expect(controller.getStats()).toMatchObject({ fastPathHits: 1, baseCalls: 1 });
  });
});
