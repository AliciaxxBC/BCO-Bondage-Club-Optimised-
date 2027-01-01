import { describe, expect, it, vi } from 'vitest';
import {
  CHARACTER_LOAD_EFFECT_TARGET,
  POSE_REFRESH_TARGET,
  createHelperDerivedCache,
} from '../../src/optimisations/menus/helper-derived-cache.js';

function invokeHook(callback, baseFn, args = [], thisArg = undefined) {
  const next = (nextArgs) => baseFn.apply(thisArg, nextArgs);
  return callback.call(thisArg, args, next);
}

function makeAsset(group, name, overrides = {}) {
  return {
    Group: { Name: group, Family: 'Female3DCG', AllowNone: true },
    Name: name,
    DefaultColor: ['#ffffff', '#000000'],
    Difficulty: 0,
    Effect: [],
    Attribute: [],
    ...overrides,
  };
}

function makeItem(asset, property = {}, overrides = {}) {
  return {
    Asset: asset,
    Property: property,
    Color: asset.DefaultColor.slice(),
    Difficulty: 0,
    ...overrides,
  };
}

function makeHelper(overrides = {}) {
  return {
    CharacterID: 'InventoryAllow',
    Type: 'simple',
    _Appearance: [],
    get Appearance() {
      return this._Appearance;
    },
    set Appearance(value) {
      this._Appearance = value;
    },
    ActivePoseMapping: { BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' },
    get ActivePose() {
      return Object.values(this.ActivePoseMapping);
    },
    PoseMapping: {},
    AllowedActivePoseMapping: {},
    Effect: [],
    Attribute: [],
    Tints: [],
    _BlindLevel: undefined,
    IsPlayer() {
      return this.Type === 'player';
    },
    ...overrides,
  };
}

function makeWin(overrides = {}) {
  const poseRecord = {
    BaseLower: { Name: 'BaseLower', Category: 'BodyLower', AllowMenu: true },
    BaseUpper: { Name: 'BaseUpper', Category: 'BodyUpper', AllowMenu: true },
    Kneel: { Name: 'Kneel', Category: 'BodyLower', AllowMenu: true },
    LegsClosed: { Name: 'LegsClosed', Category: 'BodyLower', AllowMenu: true },
    BackCuffs: { Name: 'BackCuffs', Category: 'BodyUpper', AllowMenu: true },
    Hogtied: { Name: 'Hogtied', Category: 'BodyFull', AllowMenu: true },
    TapedHands: { Name: 'TapedHands', Category: 'BodyHands', AllowMenu: true },
  };
  const poseCatalog = Object.values(poseRecord);
  return {
    win: { PoseRecord: poseRecord, PoseFemale3DCG: poseCatalog, ...overrides },
    poseRecord,
    poseCatalog,
  };
}

function concatDedupe(dest, src) {
  if (!Array.isArray(src) || !Array.isArray(dest)) return dest;
  for (const item of src) {
    if (!dest.includes(item)) dest.push(item);
  }
  return dest;
}

/**
 * R135 InventoryGetItemProperty for array-like item properties (CheckGroup=false):
 * Property first, then Asset, default empty array.
 */
function getItemPropertyBase(item, name) {
  const records = [item?.Property || {}, item?.Asset, {}];
  for (const record of records) {
    if (record[name] !== undefined && record[name] !== null) return record[name];
  }
  return [];
}

/** R135 CharacterLoadEffect for the non-player helper. */
function baseEffectImpl(C) {
  C._BlindLevel = undefined;
  const totalEffects = [];
  for (const item of C.Appearance) {
    let itemEffects = [];
    if (item.Property && Array.isArray(item.Property.Effect)) {
      concatDedupe(itemEffects, item.Property.Effect);
    }
    concatDedupe(itemEffects, item.Asset.Effect);
    concatDedupe(totalEffects, itemEffects);
  }
  C.Effect = totalEffects;
  // CharacterLoadTints returns early for non-players.
  const attributes = new Set();
  for (const item of C.Appearance) {
    const raw = getItemPropertyBase(item, 'Attribute') ?? [];
    for (const attribute of raw) attributes.add(attribute);
  }
  C.Attribute = Array.from(attributes);
}

function poseToMappingArrayBase(poses, poseRecord) {
  const mapping = {};
  if (!Array.isArray(poses)) {
    console.error(`Invalid pose array type: ${typeof poses}`);
    return mapping;
  }
  for (const poseName of poses) {
    const pose = poseRecord[poseName];
    if (!pose) {
      console.error(`Ignoring invalid "${poseName}" pose`);
      continue;
    }
    const list = mapping[pose.Category];
    if (list) list.push(poseName);
    else mapping[pose.Category] = [poseName];
  }
  return mapping;
}

/** R135 PoseRefresh (Pose.js lines 243-333). */
function basePoseImpl(C, poseRecord, poseCatalog) {
  C.AllowedActivePoseMapping = {};
  const setPose = {};
  for (const item of C.Appearance) {
    const allowList = getItemPropertyBase(item, 'AllowActivePose');
    if (!allowList || allowList.length === 0) continue;
    const itemAllowActivePose = poseToMappingArrayBase(allowList, poseRecord);
    const itemSetPose = poseToMappingArrayBase(getItemPropertyBase(item, 'SetPose') ?? [], poseRecord);
    for (const [category, poses] of Object.entries(itemAllowActivePose)) {
      if (!poses) continue;
      const poseList = C.AllowedActivePoseMapping[category];
      if (poseList) {
        C.AllowedActivePoseMapping[category] = poseList.filter((i) => poses.includes(i));
      } else {
        C.AllowedActivePoseMapping[category] = poses;
      }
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
  const activePose = poseToMappingArrayBase(C.ActivePose, poseRecord);
  for (const [category, poses] of Object.entries(setPose)) {
    if (!poses) continue;
    if (activePose[category]) activePose[category].push(...poses);
    else activePose[category] = [...poses];
  }
  const poseMapping = {};
  const categories = new Set(poseCatalog.map((p) => p.Category));
  for (const category of categories) {
    const poses = C.AllowedActivePoseMapping[category];
    const poseCandidate =
      activePose[category] && activePose[category].find((p) => !poses || poses.includes(p));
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
    delete C.PoseMapping[
      !C.PoseMapping.BodyUpper || C.PoseMapping.BodyUpper === 'BaseUpper' ? 'BodyUpper' : 'BodyHands'
    ];
  }
  C.PoseMapping = poseMapping;
}

function createEffectWorld({ baseEffect = null, ...controllerOptions } = {}) {
  const assetA = makeAsset('Cloth', 'Shirt', {
    Effect: ['ShirtEffect'],
    Attribute: ['ShirtAttr'],
  });
  const assetB = makeAsset('ClothLower', 'Skirt', { Effect: ['SkirtEffect'] });
  const itemA = makeItem(assetA, { Effect: ['PropEffect'] });
  const itemB = makeItem(assetB);
  const helper = makeHelper();
  helper._Appearance = [itemA, itemB];
  const { win } = makeWin();
  const effectBase = baseEffect || vi.fn(baseEffectImpl);
  const poseBase = vi.fn((C) => basePoseImpl(C, win.PoseRecord, win.PoseFemale3DCG));
  const controller = createHelperDerivedCache({ win, ...controllerOptions });
  return { assetA, assetB, itemA, itemB, helper, win, effectBase, poseBase, controller };
}

function createPoseWorld({ basePose = null, ...controllerOptions } = {}) {
  const assetA = makeAsset('Cloth', 'RestraintTop', {
    AllowActivePose: ['Kneel', 'BackCuffs'],
    SetPose: ['Kneel', 'BackCuffs'],
  });
  const assetB = makeAsset('ClothLower', 'PlainSkirt');
  const itemA = makeItem(assetA);
  const itemB = makeItem(assetB);
  const helper = makeHelper();
  helper._Appearance = [itemA, itemB];
  const { win } = makeWin();
  const effectBase = vi.fn(baseEffectImpl);
  const poseBase = basePose || vi.fn((C) => basePoseImpl(C, win.PoseRecord, win.PoseFemale3DCG));
  const controller = createHelperDerivedCache({ win, ...controllerOptions });
  return { assetA, assetB, itemA, itemB, helper, win, effectBase, poseBase, controller };
}

function expectPoseMappings(helper) {
  expect(helper.AllowedActivePoseMapping).toEqual({
    BodyLower: ['Kneel'],
    BodyUpper: ['BackCuffs'],
    BodyFull: [],
  });
  expect(helper.PoseMapping).toEqual({ BodyLower: 'Kneel', BodyUpper: 'BackCuffs' });
}

describe('helper derived-state cache exports and targets', () => {
  it('exports the exact targets and zeroed stats', () => {
    expect(CHARACTER_LOAD_EFFECT_TARGET).toBe('CharacterLoadEffect');
    expect(POSE_REFRESH_TARGET).toBe('PoseRefresh');
    const controller = createHelperDerivedCache({
      win: makeWin().win,
    });
    expect(controller.effectTarget).toBe('CharacterLoadEffect');
    expect(controller.poseTarget).toBe('PoseRefresh');
    expect(controller.getStats()).toEqual({
      effect: { fastPathHits: 0, baseCalls: 0 },
      pose: { fastPathHits: 0, baseCalls: 0 },
      estimatedBytes: 0,
    });
  });
});

describe('helper derived-state cache delegation', () => {
  it('delegates non-helper calls without compatibility or window reads', () => {
    let winReads = 0;
    const win = {
      get PoseRecord() {
        winReads += 1;
        return makeWin().win.PoseRecord;
      },
      get PoseFemale3DCG() {
        winReads += 1;
        return makeWin().win.PoseFemale3DCG;
      },
    };
    const compat = { isTargetExclusive: vi.fn(() => false) };
    const controller = createHelperDerivedCache({ win, compat });
    const effectBase = vi.fn(() => 'effect-base');
    const poseBase = vi.fn(() => 'pose-base');
    const thisArg = { marker: 'this' };

    for (const CharacterID of ['Player', 'InventoryAllow2', '', undefined]) {
      const other = { CharacterID, Type: 'player', Appearance: [], Effect: [], Attribute: [] };
      const effectArgs = [other];
      const poseArgs = [other];
      expect(invokeHook(controller.hookEffect, effectBase, effectArgs, thisArg)).toBe('effect-base');
      expect(invokeHook(controller.hookPose, poseBase, poseArgs, thisArg)).toBe('pose-base');
    }
    expect(effectBase).toHaveBeenCalledTimes(4);
    expect(poseBase).toHaveBeenCalledTimes(4);
    expect(effectBase.mock.instances[0]).toBe(thisArg);
    expect(poseBase.mock.instances[0]).toBe(thisArg);
    expect(compat.isTargetExclusive).not.toHaveBeenCalled();
    expect(winReads).toBe(0);
    expect(controller.getStats()).toEqual({
      effect: { fastPathHits: 0, baseCalls: 0 },
      pose: { fastPathHits: 0, baseCalls: 0 },
      estimatedBytes: 0,
    });
  });

  it('delegates hostile args getters once with the same args and no counters', () => {
    const controller = createHelperDerivedCache({ win: makeWin().win });
    const effectBase = vi.fn(() => 'effect-base');
    const poseBase = vi.fn(() => 'pose-base');
    const hostileEffect = [];
    Object.defineProperty(hostileEffect, 0, {
      get() {
        throw new Error('args getter failed');
      },
    });
    const hostilePose = [];
    Object.defineProperty(hostilePose, 0, {
      get() {
        throw new Error('args getter failed');
      },
    });

    expect(controller.hookEffect(hostileEffect, effectBase)).toBe('effect-base');
    expect(controller.hookPose(hostilePose, poseBase)).toBe('pose-base');
    expect(effectBase).toHaveBeenCalledTimes(1);
    expect(poseBase).toHaveBeenCalledTimes(1);
    expect(effectBase.mock.calls[0][0]).toBe(hostileEffect);
    expect(poseBase.mock.calls[0][0]).toBe(hostilePose);
    expect(controller.getStats()).toEqual({
      effect: { fastPathHits: 0, baseCalls: 0 },
      pose: { fastPathHits: 0, baseCalls: 0 },
      estimatedBytes: 0,
    });
  });

  it('preserves this and base return values on delegated calls', () => {
    const world = createEffectWorld();
    const thisArg = { marker: 'this' };
    const result = { custom: true };
    const base = vi.fn(() => result);

    expect(invokeHook(world.controller.hookEffect, base, [world.helper], thisArg)).toBe(result);
    expect(base.mock.instances[0]).toBe(thisArg);
    expect(base.mock.calls[0][0]).toBe(world.helper);
    expect(base.mock.calls[0]).toHaveLength(1);
    expect(world.controller.getStats().effect).toEqual({ fastPathHits: 0, baseCalls: 1 });
  });
});

describe('CharacterLoadEffect helper cache', () => {
  it('caches unchanged helper effect/attribute outputs with fresh arrays', () => {
    const w = createEffectWorld();
    const { helper, controller, effectBase, itemA } = w;
    helper.Tints = ['keep-tints'];
    const thisArg = { marker: 'this' };

    expect(invokeHook(controller.hookEffect, effectBase, [helper], thisArg)).toBeUndefined();
    expect(effectBase).toHaveBeenCalledTimes(1);
    expect(effectBase.mock.instances[0]).toBe(thisArg);
    expect(effectBase.mock.calls[0][0]).toBe(helper);
    expect(helper.Effect).toEqual(['PropEffect', 'ShirtEffect', 'SkirtEffect']);
    expect(helper.Attribute).toEqual(['ShirtAttr']);
    expect(helper._BlindLevel).toBeUndefined();
    expect(helper.Tints).toBe(helper.Tints);
    expect(controller.getStats()).toMatchObject({
      effect: { fastPathHits: 0, baseCalls: 1 },
      pose: { fastPathHits: 0, baseCalls: 0 },
      estimatedBytes: expect.any(Number),
    });
    expect(controller.getStats().estimatedBytes).toBeGreaterThan(0);

    helper.Tints = ['keep-tints'];
    helper._BlindLevel = 4;
    const firstEffectRef = helper.Effect;
    const firstAttributeRef = helper.Attribute;

    // New filtered array with the same item references/order is the normal
    // InventoryDisallow input shape.
    helper._Appearance = [itemA, helper.Appearance[1]];
    expect(invokeHook(controller.hookEffect, effectBase, [helper])).toBeUndefined();
    expect(effectBase).toHaveBeenCalledTimes(1);
    expect(helper.Effect).toEqual(['PropEffect', 'ShirtEffect', 'SkirtEffect']);
    expect(helper.Attribute).toEqual(['ShirtAttr']);
    expect(helper._BlindLevel).toBeUndefined();
    expect(helper.Tints).toEqual(['keep-tints']);
    expect(helper.Effect).not.toBe(firstEffectRef);
    expect(helper.Attribute).not.toBe(firstAttributeRef);
    expect(controller.getStats().effect).toEqual({ fastPathHits: 1, baseCalls: 1 });

    // Mutating caller-visible outputs must not corrupt the next hit.
    const hitEffectRef = helper.Effect;
    const hitAttributeRef = helper.Attribute;
    helper.Effect.push('CallerEffect');
    helper.Attribute.push('CallerAttribute');
    helper._Appearance = helper.Appearance.slice();
    expect(invokeHook(controller.hookEffect, effectBase, [helper])).toBeUndefined();
    expect(effectBase).toHaveBeenCalledTimes(1);
    expect(helper.Effect).toEqual(['PropEffect', 'ShirtEffect', 'SkirtEffect']);
    expect(helper.Attribute).toEqual(['ShirtAttr']);
    expect(helper.Effect).not.toBe(hitEffectRef);
    expect(helper.Attribute).not.toBe(hitAttributeRef);
    expect(controller.getStats().effect).toEqual({ fastPathHits: 2, baseCalls: 1 });
  });

  it('caches an empty helper appearance', () => {
    const w = createEffectWorld();
    w.helper._Appearance = [];
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    expect(w.helper.Effect).toEqual([]);
    expect(w.helper.Attribute).toEqual([]);
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    expect(w.effectBase).toHaveBeenCalledTimes(1);
    expect(w.controller.getStats().effect).toEqual({ fastPathHits: 1, baseCalls: 1 });
  });

  it.each([
    [
      'appended item',
      (w) => {
        w.helper._Appearance = [
          ...w.helper._Appearance,
          makeItem(makeAsset('ItemArms', 'Rope', { Effect: ['RopeEffect'] })),
        ];
      },
      (w) => expect(w.helper.Effect).toContain('RopeEffect'),
    ],
    [
      'reordered items',
      (w) => {
        w.helper._Appearance = [w.itemB, w.itemA];
      },
      (w) => expect(w.helper.Effect).toEqual(['SkirtEffect', 'PropEffect', 'ShirtEffect']),
    ],
    [
      'new item reference for the same asset',
      (w) => {
        w.helper._Appearance = [makeItem(w.assetA, { Effect: ['NewProp'] }), w.itemB];
      },
      (w) => expect(w.helper.Effect).toEqual(['NewProp', 'ShirtEffect', 'SkirtEffect']),
    ],
    [
      'changed item Asset reference',
      (w) => {
        w.itemA.Asset = w.assetB;
      },
      (w) => expect(w.helper.Effect).toEqual(['PropEffect', 'SkirtEffect']),
    ],
    [
      'replaced Property.Effect',
      (w) => {
        w.itemA.Property.Effect = ['NewEffect'];
      },
      (w) => expect(w.helper.Effect).toEqual(['NewEffect', 'ShirtEffect', 'SkirtEffect']),
    ],
    [
      'mutated Property.Effect in place',
      (w) => {
        w.itemA.Property.Effect.push('PushedEffect');
      },
      (w) => expect(w.helper.Effect).toContain('PushedEffect'),
    ],
    [
      'removed Property.Effect',
      (w) => {
        delete w.itemA.Property.Effect;
      },
      (w) => expect(w.helper.Effect).toEqual(['ShirtEffect', 'SkirtEffect']),
    ],
    [
      'non-array Property.Effect',
      (w) => {
        w.itemA.Property.Effect = 'ignored';
      },
      (w) => expect(w.helper.Effect).toEqual(['ShirtEffect', 'SkirtEffect']),
    ],
    [
      'mutated Asset.Effect in place',
      (w) => {
        w.assetA.Effect.push('AssetPushed');
      },
      (w) => expect(w.helper.Effect).toContain('AssetPushed'),
    ],
    [
      'Property.Attribute override',
      (w) => {
        w.itemA.Property.Attribute = ['PropAttr'];
      },
      (w) => expect(w.helper.Attribute).toEqual(['PropAttr']),
    ],
    [
      'mutated Asset.Attribute in place',
      (w) => {
        w.assetA.Attribute.push('MoreAttr');
      },
      (w) => expect(w.helper.Attribute).toEqual(['ShirtAttr', 'MoreAttr']),
    ],
  ])('misses and rebuilds after %s', (_name, mutate, checkOutput) => {
    const w = createEffectWorld();
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    expect(w.effectBase).toHaveBeenCalledTimes(1);
    expect(w.controller.getStats().effect).toEqual({ fastPathHits: 1, baseCalls: 1 });

    mutate(w);
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    expect(w.effectBase).toHaveBeenCalledTimes(2);
    expect(w.controller.getStats().effect).toEqual({ fastPathHits: 1, baseCalls: 2 });
    checkOutput(w);

    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    expect(w.effectBase).toHaveBeenCalledTimes(2);
    expect(w.controller.getStats().effect).toEqual({ fastPathHits: 2, baseCalls: 2 });
  });

  it('misses when Property.Attribute is removed and falls back to Asset.Attribute', () => {
    const w = createEffectWorld();
    w.itemA.Property.Attribute = ['PropAttr'];
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    expect(w.helper.Attribute).toEqual(['PropAttr']);
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    expect(w.effectBase).toHaveBeenCalledTimes(1);

    delete w.itemA.Property.Attribute;
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    expect(w.effectBase).toHaveBeenCalledTimes(2);
    expect(w.helper.Attribute).toEqual(['ShirtAttr']);
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    expect(w.effectBase).toHaveBeenCalledTimes(2);
    expect(w.controller.getStats().effect).toEqual({ fastPathHits: 2, baseCalls: 2 });
  });

  it.each([
    ['Attribute is not an array', (w) => { w.itemA.Property.Attribute = 'AB'; }],
    ['Property is null', (w) => { w.itemA.Property = null; }],
    ['Property is an array', (w) => { w.itemA.Property = []; }],
    ['item is null', (w) => { w.helper._Appearance = [null]; }],
    ['appearance is not an array', (w) => { w.helper._Appearance = { 0: w.itemA }; }],
  ])('delegates every time for malformed helper input (%s)', (_name, mutate) => {
    const w = createEffectWorld({ baseEffect: vi.fn(() => 'base-result') });
    mutate(w);
    expect(invokeHook(w.controller.hookEffect, w.effectBase, [w.helper])).toBe('base-result');
    expect(invokeHook(w.controller.hookEffect, w.effectBase, [w.helper])).toBe('base-result');
    expect(w.effectBase).toHaveBeenCalledTimes(2);
    expect(w.controller.getStats()).toEqual({
      effect: { fastPathHits: 0, baseCalls: 2 },
      pose: { fastPathHits: 0, baseCalls: 0 },
      estimatedBytes: 0,
    });
  });

  it('delegates when IsPlayer is true or throws', () => {
    const player = createEffectWorld();
    player.helper.Type = 'player';
    invokeHook(player.controller.hookEffect, player.effectBase, [player.helper]);
    invokeHook(player.controller.hookEffect, player.effectBase, [player.helper]);
    expect(player.effectBase).toHaveBeenCalledTimes(2);
    expect(player.controller.getStats().effect).toEqual({ fastPathHits: 0, baseCalls: 2 });
    expect(player.controller.getStats().estimatedBytes).toBe(0);

    const throwing = createEffectWorld();
    throwing.helper.IsPlayer = () => {
      throw new Error('IsPlayer failed');
    };
    expect(() => invokeHook(throwing.controller.hookEffect, throwing.effectBase, [throwing.helper])).not.toThrow();
    expect(() => invokeHook(throwing.controller.hookEffect, throwing.effectBase, [throwing.helper])).not.toThrow();
    expect(throwing.effectBase).toHaveBeenCalledTimes(2);
    expect(throwing.controller.getStats().effect).toEqual({ fastPathHits: 0, baseCalls: 2 });
    expect(throwing.controller.getStats().estimatedBytes).toBe(0);
  });

  it('propagates base errors, counts the base call and invalidates the effect snapshot', () => {
    const boom = new Error('base effect failed');
    let shouldThrow = false;
    const effectBase = vi.fn((C) => {
      if (shouldThrow) throw boom;
      baseEffectImpl(C);
    });
    const w = createEffectWorld({ baseEffect: effectBase });
    invokeHook(w.controller.hookEffect, effectBase, [w.helper]);
    invokeHook(w.controller.hookEffect, effectBase, [w.helper]);
    expect(effectBase).toHaveBeenCalledTimes(1);
    expect(w.controller.getStats().effect).toEqual({ fastPathHits: 1, baseCalls: 1 });

    shouldThrow = true;
    w.itemA.Property.Effect = ['Changed'];
    expect(() => invokeHook(w.controller.hookEffect, effectBase, [w.helper])).toThrow(boom);
    expect(effectBase).toHaveBeenCalledTimes(2);
    expect(w.controller.getStats().effect).toEqual({ fastPathHits: 1, baseCalls: 2 });

    // The old snapshot was invalidated: restoring the old input must run base
    // once more instead of hitting stale state.
    shouldThrow = false;
    w.itemA.Property.Effect = ['PropEffect'];
    invokeHook(w.controller.hookEffect, effectBase, [w.helper]);
    expect(effectBase).toHaveBeenCalledTimes(3);
    expect(w.controller.getStats().effect).toEqual({ fastPathHits: 1, baseCalls: 3 });
    invokeHook(w.controller.hookEffect, effectBase, [w.helper]);
    expect(effectBase).toHaveBeenCalledTimes(3);
    expect(w.controller.getStats().effect).toEqual({ fastPathHits: 2, baseCalls: 3 });
  });

  it('stores no snapshot when the first base call throws', () => {
    const boom = new Error('first base effect failed');
    const effectBase = vi.fn(() => {
      throw boom;
    });
    const w = createEffectWorld({ baseEffect: effectBase });
    expect(() => invokeHook(w.controller.hookEffect, effectBase, [w.helper])).toThrow(boom);
    expect(w.controller.getStats().effect).toEqual({ fastPathHits: 0, baseCalls: 1 });
    // Replace the base with a successful one; no snapshot may exist.
    const goodBase = vi.fn(baseEffectImpl);
    invokeHook(w.controller.hookEffect, goodBase, [w.helper]);
    invokeHook(w.controller.hookEffect, goodBase, [w.helper]);
    expect(goodBase).toHaveBeenCalledTimes(1);
    expect(w.controller.getStats().effect).toEqual({ fastPathHits: 1, baseCalls: 2 });
  });
});

describe('PoseRefresh helper cache', () => {
  it('caches unchanged helper pose mappings with fresh objects and arrays', () => {
    const w = createPoseWorld();
    const { helper, controller, poseBase, itemA, itemB } = w;

    expect(invokeHook(controller.hookPose, poseBase, [helper])).toBeUndefined();
    expect(poseBase).toHaveBeenCalledTimes(1);
    expect(poseBase.mock.calls[0][0]).toBe(helper);
    expectPoseMappings(helper);
    expect(controller.getStats()).toMatchObject({
      effect: { fastPathHits: 0, baseCalls: 0 },
      pose: { fastPathHits: 0, baseCalls: 1 },
      estimatedBytes: expect.any(Number),
    });
    expect(controller.getStats().estimatedBytes).toBeGreaterThan(0);

    const firstAllowedRef = helper.AllowedActivePoseMapping;
    const firstPoseRef = helper.PoseMapping;
    const firstAllowedArray = firstAllowedRef.BodyLower;
    helper._Appearance = [itemA, itemB];
    expect(invokeHook(controller.hookPose, poseBase, [helper])).toBeUndefined();
    expect(poseBase).toHaveBeenCalledTimes(1);
    expectPoseMappings(helper);
    expect(helper.AllowedActivePoseMapping).not.toBe(firstAllowedRef);
    expect(helper.PoseMapping).not.toBe(firstPoseRef);
    expect(helper.AllowedActivePoseMapping.BodyLower).not.toBe(firstAllowedArray);
    expect(controller.getStats().pose).toEqual({ fastPathHits: 1, baseCalls: 1 });

    // Caller mutation of returned mappings must not corrupt the snapshot.
    const hitAllowedRef = helper.AllowedActivePoseMapping;
    const hitPoseRef = helper.PoseMapping;
    helper.PoseMapping.BodyUpper = 'Changed';
    helper.AllowedActivePoseMapping.BodyLower.push('Extra');
    helper.AllowedActivePoseMapping.Extra = ['X'];
    helper._Appearance = helper.Appearance.slice();
    expect(invokeHook(controller.hookPose, poseBase, [helper])).toBeUndefined();
    expect(poseBase).toHaveBeenCalledTimes(1);
    expectPoseMappings(helper);
    expect(helper.AllowedActivePoseMapping).not.toBe(hitAllowedRef);
    expect(helper.PoseMapping).not.toBe(hitPoseRef);
    expect(controller.getStats().pose).toEqual({ fastPathHits: 2, baseCalls: 1 });
  });

  it('caches pose mappings when AllowActivePose is empty and ignores SetPose', () => {
    const w = createPoseWorld();
    w.itemA.Property.AllowActivePose = [];
    w.itemA.Property.SetPose = ['NotARealPose'];
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
      expect(w.helper.PoseMapping).toEqual({ BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' });
      expect(w.helper.AllowedActivePoseMapping).toEqual({});
      invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
      expect(w.poseBase).toHaveBeenCalledTimes(1);
      expect(w.controller.getStats().pose).toEqual({ fastPathHits: 1, baseCalls: 1 });
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('keeps previous BodyUpper/BodyLower fallback inputs in the snapshot key', () => {
    const w = createPoseWorld();
    w.helper._Appearance = [];
    w.helper.ActivePoseMapping = {};
    w.helper.PoseMapping = { BodyUpper: 'CustomUpper', BodyLower: 'CustomLower' };
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.helper.PoseMapping).toEqual({
      BodyUpper: 'CustomUpper',
      BodyLower: 'CustomLower',
    });
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(1);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 1, baseCalls: 1 });

    w.helper.PoseMapping.BodyUpper = 'Other';
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(2);
    expect(w.helper.PoseMapping).toEqual({ BodyUpper: 'Other', BodyLower: 'CustomLower' });
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(2);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 2, baseCalls: 2 });
  });

  it('hits when current PoseMapping.BodyHands is truthy and replays the legacy delete', () => {
    const w = createPoseWorld();
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(1);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 1, baseCalls: 1 });

    const oldMapping = w.helper.PoseMapping;
    oldMapping.BodyHands = 'TapedHands';
    oldMapping.BodyUpper = 'BackCuffs';
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(1);
    expect('BodyHands' in oldMapping).toBe(false);
    expect(w.helper.PoseMapping).not.toBe(oldMapping);
    expectPoseMappings(w.helper);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 2, baseCalls: 1 });
  });

  it('replays BodyUpper deletion when old BodyHands is truthy and BodyUpper is BaseUpper', () => {
    const w = createPoseWorld();
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    const oldMapping = w.helper.PoseMapping;
    oldMapping.BodyHands = 'TapedHands';
    oldMapping.BodyUpper = 'BaseUpper';
    oldMapping.BodyLower = 'Kneel';

    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(1);
    expect('BodyUpper' in oldMapping).toBe(false);
    expect(oldMapping.BodyHands).toBe('TapedHands');
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 1, baseCalls: 1 });
  });

  it('hits with real R135 BodyHands asset patterns and replays the delete every time', () => {
    const w = createPoseWorld();
    w.itemA.Property.AllowActivePose = ['TapedHands'];
    w.itemA.Property.SetPose = ['TapedHands'];
    w.helper.ActivePoseMapping = { BodyHands: 'TapedHands' };

    expect(invokeHook(w.controller.hookPose, w.poseBase, [w.helper])).toBeUndefined();
    expect(w.poseBase).toHaveBeenCalledTimes(1);
    expect(w.helper.PoseMapping).toEqual({
      BodyHands: 'TapedHands',
      BodyUpper: 'BaseUpper',
      BodyLower: 'BaseLower',
    });

    const firstOld = w.helper.PoseMapping;
    expect(invokeHook(w.controller.hookPose, w.poseBase, [w.helper])).toBeUndefined();
    expect(w.poseBase).toHaveBeenCalledTimes(1);
    expect('BodyUpper' in firstOld).toBe(false);
    expect(w.helper.PoseMapping).not.toBe(firstOld);
    expect(w.helper.PoseMapping.BodyHands).toBe('TapedHands');

    const secondOld = w.helper.PoseMapping;
    expect(invokeHook(w.controller.hookPose, w.poseBase, [w.helper])).toBeUndefined();
    expect(w.poseBase).toHaveBeenCalledTimes(1);
    expect('BodyUpper' in secondOld).toBe(false);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 2, baseCalls: 1 });
  });

  it('runs the base when replaying the legacy delete throws on a frozen old mapping', () => {
    const output = { BodyLower: 'Kneel', BodyUpper: 'BackCuffs' };
    const base = vi.fn((C) => {
      C.AllowedActivePoseMapping = { BodyLower: ['Kneel'] };
      C.PoseMapping = { ...output };
      return 'base-after-delete-failure';
    });
    const w = createPoseWorld({ basePose: base });
    expect(invokeHook(w.controller.hookPose, base, [w.helper])).toBe('base-after-delete-failure');
    expect(base).toHaveBeenCalledTimes(1);

    const frozenOld = Object.freeze({
      BodyLower: 'Kneel',
      BodyUpper: 'BackCuffs',
      BodyHands: 'TapedHands',
    });
    w.helper.PoseMapping = frozenOld;
    expect(invokeHook(w.controller.hookPose, base, [w.helper])).toBe('base-after-delete-failure');
    expect(base).toHaveBeenCalledTimes(2);
    expect('BodyHands' in frozenOld).toBe(true);
    expect(w.helper.PoseMapping).toEqual(output);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 0, baseCalls: 2 });
  });

  it.each([
    [
      'replaced appearance item',
      (w) => {
        w.helper._Appearance = [makeItem(w.assetA), w.itemB];
      },
    ],
    [
      'reordered items',
      (w) => {
        w.helper._Appearance = [w.itemB, w.itemA];
      },
    ],
    [
      'changed item Asset reference',
      (w) => {
        w.itemA.Asset = w.assetB;
      },
    ],
    [
      'changed AllowActivePose',
      (w) => {
        w.itemA.Property.AllowActivePose = ['Kneel'];
      },
    ],
    [
      'mutated AllowActivePose in place',
      (w) => {
        w.itemA.Property.AllowActivePose.push('LegsClosed');
      },
    ],
    [
      'changed SetPose',
      (w) => {
        w.itemA.Property.SetPose = ['Kneel'];
      },
    ],
    [
      'mutated SetPose in place',
      (w) => {
        w.itemA.Property.SetPose.push('LegsClosed');
      },
    ],
    [
      'changed ActivePose values',
      (w) => {
        w.helper.ActivePoseMapping = { BodyLower: 'LegsClosed', BodyUpper: 'BaseUpper' };
      },
    ],
    [
      'changed ActivePose order',
      (w) => {
        w.helper.ActivePoseMapping = { BodyUpper: 'BaseUpper', BodyLower: 'BaseLower' };
      },
    ],
  ])('misses and rebuilds after %s', (_name, mutate) => {
    const w = createPoseWorld();
    // Put the pose inputs in Property so in-place mutation is possible.
    w.itemA.Property.AllowActivePose = ['Kneel', 'BackCuffs'];
    w.itemA.Property.SetPose = ['Kneel', 'BackCuffs'];
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(1);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 1, baseCalls: 1 });

    mutate(w);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(2);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 1, baseCalls: 2 });

    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(2);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 2, baseCalls: 2 });
  });

  it('misses when AllowActivePose becomes empty or changes from empty to non-empty', () => {
    const toEmpty = createPoseWorld();
    invokeHook(toEmpty.controller.hookPose, toEmpty.poseBase, [toEmpty.helper]);
    expect(toEmpty.helper.PoseMapping).toEqual({ BodyLower: 'Kneel', BodyUpper: 'BackCuffs' });
    toEmpty.itemA.Property.AllowActivePose = [];
    invokeHook(toEmpty.controller.hookPose, toEmpty.poseBase, [toEmpty.helper]);
    expect(toEmpty.poseBase).toHaveBeenCalledTimes(2);
    expect(toEmpty.helper.PoseMapping).toEqual({ BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' });

    const fromEmpty = createPoseWorld();
    fromEmpty.assetA.AllowActivePose = [];
    fromEmpty.assetA.SetPose = [];
    invokeHook(fromEmpty.controller.hookPose, fromEmpty.poseBase, [fromEmpty.helper]);
    invokeHook(fromEmpty.controller.hookPose, fromEmpty.poseBase, [fromEmpty.helper]);
    expect(fromEmpty.poseBase).toHaveBeenCalledTimes(1);
    fromEmpty.assetA.AllowActivePose = ['Kneel'];
    invokeHook(fromEmpty.controller.hookPose, fromEmpty.poseBase, [fromEmpty.helper]);
    expect(fromEmpty.poseBase).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['invalid ActivePose pose name', (w) => { w.helper.ActivePoseMapping = { BodyLower: 'MissingPose' }; }],
    ['AllowActivePose is a string', (w) => { w.itemA.Property.AllowActivePose = 'Kneel'; }],
    ['AllowActivePose contains invalid pose', (w) => { w.itemA.Property.AllowActivePose = ['Kneel', 'MissingPose']; }],
    ['SetPose is a string', (w) => { w.itemA.Property.SetPose = 'BackCuffs'; }],
    ['SetPose contains invalid pose', (w) => { w.itemA.Property.SetPose = ['MissingPose']; }],
  ])('never caches invalid pose input (%s) and keeps base logging', (_name, mutate) => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const w = createPoseWorld();
      mutate(w);
      expect(invokeHook(w.controller.hookPose, w.poseBase, [w.helper])).toBeUndefined();
      expect(invokeHook(w.controller.hookPose, w.poseBase, [w.helper])).toBeUndefined();
      expect(w.poseBase).toHaveBeenCalledTimes(2);
      expect(w.controller.getStats()).toEqual({
        effect: { fastPathHits: 0, baseCalls: 0 },
        pose: { fastPathHits: 0, baseCalls: 2 },
        estimatedBytes: 0,
      });
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it.each([
    ['Property is null', (w) => { w.item.Property = null; }],
    ['item is null', (w) => { w.helper._Appearance = [null]; }],
    ['appearance is not an array', (w) => { w.helper._Appearance = { 0: w.itemA }; }],
    ['ActivePose getter throws', (w) => { Object.defineProperty(w.helper, 'ActivePose', { get() { throw new Error('pose getter'); } }); }],
  ])('delegates every time for malformed pose helper input (%s)', (_name, mutate) => {
    const w = createWorldForDelegation();
    mutate(w);
    expect(invokeHook(w.controller.hookPose, w.poseBase, [w.helper])).toBe('pose-base');
    expect(invokeHook(w.controller.hookPose, w.poseBase, [w.helper])).toBe('pose-base');
    expect(w.poseBase).toHaveBeenCalledTimes(2);
    expect(w.controller.getStats()).toEqual({
      effect: { fastPathHits: 0, baseCalls: 0 },
      pose: { fastPathHits: 0, baseCalls: 2 },
      estimatedBytes: 0,
    });
  });

  it('delegates when PoseRecord or PoseFemale3DCG is missing', () => {
    const helper = makeHelper();
    helper._Appearance = [makeItem(makeAsset('Cloth', 'Shirt'))];
    const { poseRecord, poseCatalog } = makeWin();
    for (const win of [{}, { PoseRecord: poseRecord }, { PoseFemale3DCG: poseCatalog }]) {
      const controller = createHelperDerivedCache({ win });
      const base = vi.fn(() => 'pose-base');
      expect(invokeHook(controller.hookPose, base, [helper])).toBe('pose-base');
      expect(invokeHook(controller.hookPose, base, [helper])).toBe('pose-base');
      expect(base).toHaveBeenCalledTimes(2);
      expect(controller.getStats()).toEqual({
        effect: { fastPathHits: 0, baseCalls: 0 },
        pose: { fastPathHits: 0, baseCalls: 2 },
        estimatedBytes: 0,
      });
    }
  });

  it('misses when a used PoseRecord entry or category changes', () => {
    const w = createPoseWorld();
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(1);

    w.win.PoseRecord.Kneel.Category = 'BodyUpper';
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(2);
    expect(w.helper.PoseMapping).toEqual({ BodyUpper: 'Kneel', BodyLower: 'BaseLower' });

    const replacement = { ...w.win.PoseRecord.BackCuffs };
    w.win.PoseRecord.BackCuffs = replacement;
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(3);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(3);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 2, baseCalls: 3 });
  });

  it('misses when PoseFemale3DCG is replaced, resized or its anchors change', () => {
    const w = createPoseWorld();
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(1);

    const original = w.win.PoseFemale3DCG;
    w.win.PoseFemale3DCG = original.slice();
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(2);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(2);

    w.win.PoseFemale3DCG.push({ Name: 'Extra', Category: 'BodyAddon' });
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(3);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(3);

    w.win.PoseFemale3DCG[0] = { Name: 'ChangedFirst', Category: 'BodyLower' };
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(4);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(4);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 4, baseCalls: 4 });
  });

  it('misses when a middle catalog category mutates in place or entries reorder', () => {
    const w = createPoseWorld();
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(1);

    // LegsClosed is not used by the helper pose inputs, so only the catalog
    // category sequence changes; the fast path must still notice it.
    w.win.PoseFemale3DCG[3].Category = 'BodyUpper';
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(2);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(2);

    // Reorder two middle entries while first/last anchors stay the same.
    const first = w.win.PoseFemale3DCG[1];
    w.win.PoseFemale3DCG[1] = w.win.PoseFemale3DCG[2];
    w.win.PoseFemale3DCG[2] = first;
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(3);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(3);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 3, baseCalls: 3 });
  });

  it('detects a PoseMapping fallback value change even when the old value is NaN', () => {
    const w = createPoseWorld();
    w.helper.ActivePoseMapping = {};
    w.itemA.Property.AllowActivePose = [];
    w.itemA.Property.SetPose = [];
    w.helper.PoseMapping = { BodyUpper: Number.NaN, BodyLower: 'BaseLower' };

    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(1);
    expect(Number.isNaN(w.helper.PoseMapping.BodyUpper)).toBe(true);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(1);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 1, baseCalls: 1 });

    w.helper.PoseMapping = { BodyUpper: 'Kneel', BodyLower: 'BaseLower' };
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(2);
    expect(w.helper.PoseMapping.BodyUpper).toBe('Kneel');
  });

  it('ignores old PoseMapping changes when active pose candidates supply both mappings', () => {
    const w = createPoseWorld();
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.helper.PoseMapping).toEqual({ BodyLower: 'Kneel', BodyUpper: 'BackCuffs' });
    expect(w.poseBase).toHaveBeenCalledTimes(1);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(1);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 1, baseCalls: 1 });

    w.helper.PoseMapping = { BodyUpper: 'BaseUpper', BodyLower: 'BaseLower' };
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(1);
    expect(w.helper.PoseMapping).toEqual({ BodyLower: 'Kneel', BodyUpper: 'BackCuffs' });
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 2, baseCalls: 1 });
  });

  it('ignores old upper/lower PoseMapping changes when BodyFull wins', () => {
    const w = createPoseWorld();
    w.itemA.Property.AllowActivePose = ['Hogtied'];
    w.itemA.Property.SetPose = ['Hogtied'];
    w.helper.ActivePoseMapping = { BodyFull: 'Hogtied' };
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.helper.PoseMapping).toEqual({ BodyFull: 'Hogtied' });
    expect(w.poseBase).toHaveBeenCalledTimes(1);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(1);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 1, baseCalls: 1 });

    w.helper.PoseMapping = { BodyUpper: 'OtherUpper', BodyLower: 'OtherLower' };
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(1);
    expect(w.helper.PoseMapping).toEqual({ BodyFull: 'Hogtied' });
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 2, baseCalls: 1 });
  });

  it('propagates base errors, counts the base call and invalidates the pose snapshot', () => {
    const boom = new Error('base pose failed');
    let shouldThrow = false;
    let w;
    const poseBase = vi.fn((C) => {
      if (shouldThrow) throw boom;
      basePoseImpl(C, w.win.PoseRecord, w.win.PoseFemale3DCG);
    });
    w = createPoseWorld({ basePose: poseBase });
    invokeHook(w.controller.hookPose, poseBase, [w.helper]);
    invokeHook(w.controller.hookPose, poseBase, [w.helper]);
    expect(poseBase).toHaveBeenCalledTimes(1);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 1, baseCalls: 1 });

    shouldThrow = true;
    w.itemA.Property.AllowActivePose = ['Kneel'];
    expect(() => invokeHook(w.controller.hookPose, poseBase, [w.helper])).toThrow(boom);
    expect(poseBase).toHaveBeenCalledTimes(2);

    shouldThrow = false;
    delete w.itemA.Property.AllowActivePose;
    invokeHook(w.controller.hookPose, poseBase, [w.helper]);
    expect(poseBase).toHaveBeenCalledTimes(3);
    invokeHook(w.controller.hookPose, poseBase, [w.helper]);
    expect(poseBase).toHaveBeenCalledTimes(3);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 2, baseCalls: 3 });
  });

  it('stores no pose snapshot when the first base call throws', () => {
    const boom = new Error('first base pose failed');
    const poseBase = vi.fn(() => {
      throw boom;
    });
    const w = createPoseWorld({ basePose: poseBase });
    expect(() => invokeHook(w.controller.hookPose, poseBase, [w.helper])).toThrow(boom);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 0, baseCalls: 1 });
    const goodBase = vi.fn((C) => basePoseImpl(C, w.win.PoseRecord, w.win.PoseFemale3DCG));
    invokeHook(w.controller.hookPose, goodBase, [w.helper]);
    invokeHook(w.controller.hookPose, goodBase, [w.helper]);
    expect(goodBase).toHaveBeenCalledTimes(1);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 1, baseCalls: 2 });
  });
});

function createWorldForDelegation() {
  const asset = makeAsset('Cloth', 'RestraintTop', {
    AllowActivePose: ['Kneel', 'BackCuffs'],
    SetPose: ['Kneel', 'BackCuffs'],
  });
  const item = makeItem(asset);
  const helper = makeHelper();
  helper._Appearance = [item];
  const { win } = makeWin();
  const poseBase = vi.fn(() => 'pose-base');
  const controller = createHelperDerivedCache({ win });
  return { asset, item, helper, win, poseBase, controller };
}

describe('helper derived-state cache compatibility gate', () => {
  it('queries the compatibility gate per target and counts delegated helper calls', () => {
    const allowed = new Set();
    const compat = {
      isTargetExclusive: vi.fn((target) => allowed.has(target)),
    };
    const w = createEffectWorld({ compat });

    // Both targets non-exclusive: both delegate and count helper base calls.
    allowed.clear();
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.effectBase).toHaveBeenCalledTimes(2);
    expect(w.poseBase).toHaveBeenCalledTimes(2);
    expect(w.controller.getStats()).toEqual({
      effect: { fastPathHits: 0, baseCalls: 2 },
      pose: { fastPathHits: 0, baseCalls: 2 },
      estimatedBytes: 0,
    });
    expect(compat.isTargetExclusive.mock.calls.map(([target]) => target)).toEqual([
      CHARACTER_LOAD_EFFECT_TARGET,
      CHARACTER_LOAD_EFFECT_TARGET,
      POSE_REFRESH_TARGET,
      POSE_REFRESH_TARGET,
    ]);

    // Only PoseRefresh is exclusive: it caches; CharacterLoadEffect still delegates.
    allowed.clear();
    allowed.add(POSE_REFRESH_TARGET);
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.effectBase).toHaveBeenCalledTimes(3);
    expect(w.poseBase).toHaveBeenCalledTimes(3);
    expect(w.controller.getStats()).toMatchObject({
      effect: { fastPathHits: 0, baseCalls: 3 },
      pose: { fastPathHits: 1, baseCalls: 3 },
    });

    // Both exclusive: effect first call stores, second hits; pose keeps hitting.
    allowed.add(CHARACTER_LOAD_EFFECT_TARGET);
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.effectBase).toHaveBeenCalledTimes(4);
    expect(w.poseBase).toHaveBeenCalledTimes(3);
    expect(w.controller.getStats()).toMatchObject({
      effect: { fastPathHits: 1, baseCalls: 4 },
      pose: { fastPathHits: 2, baseCalls: 3 },
    });
    expect(compat.isTargetExclusive).toHaveBeenCalledWith(CHARACTER_LOAD_EFFECT_TARGET);
    expect(compat.isTargetExclusive).toHaveBeenCalledWith(POSE_REFRESH_TARGET);
  });

  it('keeps snapshots while non-exclusive and validates exactly before resuming', () => {
    let effectExclusive = true;
    const effectCompat = { isTargetExclusive: vi.fn(() => effectExclusive) };
    const w = createEffectWorld({ compat: effectCompat });
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    expect(w.effectBase).toHaveBeenCalledTimes(1);
    const bytesWithSnapshot = w.controller.getStats().estimatedBytes;
    expect(bytesWithSnapshot).toBeGreaterThan(0);

    effectExclusive = false;
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    expect(w.effectBase).toHaveBeenCalledTimes(2);
    expect(w.controller.getStats().effect).toEqual({ fastPathHits: 1, baseCalls: 2 });
    expect(w.controller.getStats().estimatedBytes).toBe(bytesWithSnapshot);

    // The old snapshot is still valid for the unchanged input once exclusive.
    effectExclusive = true;
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    expect(w.effectBase).toHaveBeenCalledTimes(2);
    expect(w.controller.getStats().effect).toEqual({ fastPathHits: 2, baseCalls: 2 });

    // A change made while non-exclusive must invalidate on resume.
    effectExclusive = false;
    w.itemA.Property.Effect = ['ChangedWhileDelegated'];
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    expect(w.effectBase).toHaveBeenCalledTimes(3);
    effectExclusive = true;
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    expect(w.effectBase).toHaveBeenCalledTimes(4);
    expect(w.helper.Effect).toContain('ChangedWhileDelegated');
  });

  it('delegates when compat is malformed or throws and still caches when exclusive', () => {
    for (const compat of [
      { isTargetExclusive: true },
      { isTargetExclusive() { throw new Error('compat down'); } },
    ]) {
      const w = createEffectWorld({ compat });
      invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
      invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
      expect(w.effectBase).toHaveBeenCalledTimes(2);
      expect(w.controller.getStats().effect).toEqual({ fastPathHits: 0, baseCalls: 2 });
      expect(w.controller.getStats().estimatedBytes).toBe(0);
    }

    const exclusive = createPoseWorld({
      compat: { isTargetExclusive: vi.fn(() => true) },
    });
    invokeHook(exclusive.controller.hookPose, exclusive.poseBase, [exclusive.helper]);
    invokeHook(exclusive.controller.hookPose, exclusive.poseBase, [exclusive.helper]);
    expect(exclusive.poseBase).toHaveBeenCalledTimes(1);
    expect(exclusive.controller.getStats().pose).toEqual({ fastPathHits: 1, baseCalls: 1 });
  });
});

describe('helper derived-state cache manager and lifecycle', () => {
  function makeManager() {
    const definitions = [];
    const handles = [];
    const manager = {
      register: vi.fn((definition) => {
        definitions.push(definition);
        const handle = { id: definition.id, report: vi.fn(), unregister: vi.fn() };
        handles.push(handle);
        return handle;
      }),
    };
    return { manager, definitions, handles };
  }

  it('registers one cache provider, reports accounting and clears/unregisters', () => {
    const { manager, definitions, handles } = makeManager();
    const w = createEffectWorld({ cacheManager: manager });
    expect(manager.register).toHaveBeenCalledTimes(1);
    expect(definitions[0]).toMatchObject({
      id: 'menu-cache.helperDerived',
      category: 'appearance',
      priority: 3,
      scope: 'session',
    });
    expect(typeof definitions[0].getStats).toBe('function');
    expect(typeof definitions[0].trimTo).toBe('function');
    expect(typeof definitions[0].clear).toBe('function');
    expect(definitions[0].getStats()).toEqual({
      bytes: 0,
      entries: 0,
      hits: 0,
      misses: 0,
      evictions: 0,
    });

    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    expect(definitions[0].getStats()).toMatchObject({
      entries: 1,
      hits: 1,
      misses: 1,
      evictions: 0,
    });
    expect(definitions[0].getStats().bytes).toBeGreaterThan(0);
    expect(handles[0].report).toHaveBeenLastCalledWith(
      definitions[0].getStats().bytes,
      1,
    );

    // Add a pose snapshot for the same helper: still one helper entry, bytes grow.
    const pose = createPoseWorld({ cacheManager: manager });
    const poseManager = handles[1];
    invokeHook(pose.controller.hookPose, pose.poseBase, [pose.helper]);
    invokeHook(pose.controller.hookPose, pose.poseBase, [pose.helper]);
    expect(definitions[1].getStats()).toMatchObject({
      entries: 1,
      hits: 1,
      misses: 1,
    });
    expect(poseManager.report).toHaveBeenLastCalledWith(
      definitions[1].getStats().bytes,
      1,
    );

    // One helper with both effect and pose snapshots shares one WeakMap entry.
    const helper = makeHelper();
    const effectBase = vi.fn(baseEffectImpl);
    const poseBase = vi.fn((C) => basePoseImpl(C, pose.win.PoseRecord, pose.win.PoseFemale3DCG));
    const both = createHelperDerivedCache({ win: pose.win, cacheManager: manager });
    const bothDef = definitions[2];
    const bothHandle = handles[2];
    helper._Appearance = [makeItem(pose.assetA)];
    invokeHook(both.hookEffect, effectBase, [helper]);
    invokeHook(both.hookPose, poseBase, [helper]);
    expect(bothDef.getStats()).toMatchObject({ entries: 1, hits: 0, misses: 2 });
    const bytes = bothDef.getStats().bytes;
    expect(bytes).toBeGreaterThan(0);
    expect(bothHandle.report).toHaveBeenLastCalledWith(bytes, 1);
    invokeHook(both.hookEffect, effectBase, [helper]);
    invokeHook(both.hookPose, poseBase, [helper]);
    expect(bothDef.getStats()).toMatchObject({ entries: 1, hits: 2, misses: 2 });

    // Provider clear drops snapshots but keeps counters.
    bothDef.clear();
    expect(bothDef.getStats()).toMatchObject({ bytes: 0, entries: 0, hits: 2, misses: 2 });
    expect(bothHandle.report).toHaveBeenLastCalledWith(0, 0);
    invokeHook(both.hookEffect, effectBase, [helper]);
    expect(bothDef.getStats().entries).toBe(1);
    bothDef.trimTo(0);
    expect(bothDef.getStats().entries).toBe(0);
    expect(bothDef.getStats().bytes).toBe(0);

    invokeHook(both.hookPose, poseBase, [helper]);
    both.clear();
    expect(both.getStats().estimatedBytes).toBe(0);
    expect(bothDef.getStats().bytes).toBe(0);
    both.dispose();
    expect(bothHandle.unregister).toHaveBeenCalledTimes(1);
    expect(w.controller.getStats().estimatedBytes).toBeGreaterThan(0);
    w.controller.dispose();
    expect(handles[0].unregister).toHaveBeenCalledTimes(1);
  });

  it('tolerates missing, null, throwing and partially broken cache managers', () => {
    for (const cacheManager of [undefined, null, {}, { register: () => null }]) {
      const w = createEffectWorld({ cacheManager });
      invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
      invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
      expect(w.controller.getStats().effect).toEqual({ fastPathHits: 1, baseCalls: 1 });
      expect(w.controller.getStats().estimatedBytes).toBeGreaterThan(0);
      expect(() => w.controller.dispose()).not.toThrow();
    }

    const registerThrows = createEffectWorld({
      cacheManager: {
        register: () => {
          throw new Error('cache manager down');
        },
      },
    });
    invokeHook(registerThrows.controller.hookEffect, registerThrows.effectBase, [registerThrows.helper]);
    expect(registerThrows.controller.getStats().estimatedBytes).toBeGreaterThan(0);
    expect(() => registerThrows.controller.dispose()).not.toThrow();

    const handleThrows = createEffectWorld({
      cacheManager: {
        register: () => ({
          report() {
            throw new Error('report failed');
          },
          unregister() {
            throw new Error('unregister failed');
          },
        }),
      },
    });
    expect(() =>
      invokeHook(handleThrows.controller.hookEffect, handleThrows.effectBase, [handleThrows.helper]),
    ).not.toThrow();
    expect(handleThrows.controller.getStats().estimatedBytes).toBeGreaterThan(0);
    expect(() => handleThrows.controller.dispose()).not.toThrow();
  });

  it('reports bytes for two helpers and drops one entry when a snapshot is invalidated', () => {
    const { manager, definitions } = makeManager();
    const w = createEffectWorld({ cacheManager: manager });
    const helper2 = makeHelper();
    helper2._Appearance = [makeItem(makeAsset('ItemArms', 'Rope', { Effect: ['RopeEffect'] }))];
    invokeHook(w.controller.hookEffect, w.effectBase, [w.helper]);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    invokeHook(w.controller.hookEffect, w.effectBase, [helper2]);
    expect(definitions[0].getStats().entries).toBe(2);
    const bytesBefore = definitions[0].getStats().bytes;

    // A base error on one helper invalidates only that helper's effect snapshot;
    // its pose snapshot (if any) would stay. helper2 has no pose snapshot, so it
    // drops out of the provider entry count.
    const throwingBase = vi.fn(() => {
      throw new Error('fail after mutation');
    });
    helper2._Appearance.push(makeItem(makeAsset('Cloth', 'Shirt')));
    expect(() =>
      invokeHook(w.controller.hookEffect, throwingBase, [helper2]),
    ).toThrow('fail after mutation');
    expect(definitions[0].getStats().entries).toBe(1);
    expect(definitions[0].getStats().bytes).toBeLessThan(bytesBefore);
  });

  it('clear drops snapshots but keeps counters; dispose resets and late calls delegate', () => {
    const w = createPoseWorld();
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 1, baseCalls: 1 });
    expect(w.controller.getStats().estimatedBytes).toBeGreaterThan(0);

    w.controller.clear();
    expect(w.controller.getStats()).toMatchObject({
      pose: { fastPathHits: 1, baseCalls: 1 },
      estimatedBytes: 0,
    });
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(2);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 1, baseCalls: 2 });
    invokeHook(w.controller.hookPose, w.poseBase, [w.helper]);
    expect(w.poseBase).toHaveBeenCalledTimes(2);
    expect(w.controller.getStats().pose).toEqual({ fastPathHits: 2, baseCalls: 2 });

    w.controller.dispose();
    expect(w.controller.getStats()).toEqual({
      effect: { fastPathHits: 0, baseCalls: 0 },
      pose: { fastPathHits: 0, baseCalls: 0 },
      estimatedBytes: 0,
    });
    expect(() => w.controller.dispose()).not.toThrow();
    const lateBase = vi.fn(() => 'late-base');
    expect(invokeHook(w.controller.hookPose, lateBase, [w.helper])).toBe('late-base');
    expect(invokeHook(w.controller.hookEffect, lateBase, [w.helper])).toBe('late-base');
    expect(lateBase).toHaveBeenCalledTimes(2);
    expect(w.controller.getStats()).toEqual({
      effect: { fastPathHits: 0, baseCalls: 0 },
      pose: { fastPathHits: 0, baseCalls: 0 },
      estimatedBytes: 0,
    });

    // A fresh controller after dispose caches normally.
    const fresh = createPoseWorld();
    invokeHook(fresh.controller.hookPose, fresh.poseBase, [fresh.helper]);
    invokeHook(fresh.controller.hookPose, fresh.poseBase, [fresh.helper]);
    expect(fresh.poseBase).toHaveBeenCalledTimes(1);
    expect(fresh.controller.getStats().pose).toEqual({ fastPathHits: 1, baseCalls: 1 });
  });
});
