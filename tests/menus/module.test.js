import { describe, expect, it, vi } from 'vitest';
import { BCO_LIMITS } from '../../src/shared/constants.js';
import {
  APPEARANCE_MAP_TARGET,
  CHARACTER_LOAD_EFFECT_TARGET,
  INVENTORY_SORT_TARGET,
  MENU_CACHE_PRIORITY,
  POSE_REFRESH_TARGET,
  REPLACE_APPEARANCE_TARGET,
  createMenuCacheModule,
  menuCacheModules,
} from '../../src/optimisations/menus/index.js';
import { createFakeCtx, invokeHook } from './fake-ctx.js';

const HOOK_TARGETS = [
  APPEARANCE_MAP_TARGET,
  INVENTORY_SORT_TARGET,
  REPLACE_APPEARANCE_TARGET,
  CHARACTER_LOAD_EFFECT_TARGET,
  POSE_REFRESH_TARGET,
];

const ALL_HOOK_FLAGS = {
  appearanceMap: true,
  inventorySort: true,
  replaceAppearance: true,
  characterLoadEffect: true,
  poseRefresh: true,
};

function makeAsset(group, name) {
  return { Group: group, Name: name, DefaultColor: ['#fff'], Difficulty: 0 };
}

function makeWin() {
  const assets = [makeAsset('Cloth', 'Shirt')];
  return {
    Asset: assets,
    CurrentModule: 'Character',
    CurrentScreen: 'Appearance',
    ChatSearchGetSpace: vi.fn(() => 'X'),
    ServerPlayerIsInChatRoom: vi.fn(() => false),
    DialogInventory: [],
    PoseRecord: {
      BaseLower: { Name: 'BaseLower', Category: 'BodyLower' },
      BaseUpper: { Name: 'BaseUpper', Category: 'BodyUpper' },
    },
    PoseFemale3DCG: [
      { Name: 'BaseLower', Category: 'BodyLower' },
      { Name: 'BaseUpper', Category: 'BodyUpper' },
    ],
  };
}

function makeChar() {
  return {
    AssetFamily: 'Female3DCG',
    Inventory: [{ Group: 'Cloth', Name: 'Shirt' }],
  };
}

function makeHelper(win) {
  const asset = win.Asset[0];
  const item = { Asset: asset, Property: {}, Color: ['#fff'], Difficulty: 0 };
  return {
    CharacterID: 'InventoryAllow',
    Type: 'simple',
    IsPlayer() {
      return this.Type === 'player';
    },
    _Appearance: [item],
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

function makeEffectBase() {
  return vi.fn((C) => {
    C._BlindLevel = undefined;
    C.Effect = ['Tape'];
    C.Attribute = ['Attached'];
    return undefined;
  });
}

function makePoseBase() {
  return vi.fn((C) => {
    C.AllowedActivePoseMapping = { BodyLower: ['BaseLower'], BodyUpper: ['BaseUpper'] };
    C.PoseMapping = { BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' };
    return undefined;
  });
}

function emptyStats() {
  return {
    hooks: {
      appearanceMap: false,
      inventorySort: false,
      replaceAppearance: false,
      characterLoadEffect: false,
      poseRefresh: false,
    },
    appearance: {
      size: 0,
      limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
      hits: 0,
      misses: 0,
      evictions: 0,
      bypasses: 0,
      estimatedBytes: 0,
    },
    inventorySort: { fastSorts: 0, delegated: 0 },
    replaceAppearance: { fastPathHits: 0, baseCalls: 0, estimatedBytes: 0 },
    helperDerived: {
      effect: { fastPathHits: 0, baseCalls: 0 },
      pose: { fastPathHits: 0, baseCalls: 0 },
      estimatedBytes: 0,
    },
  };
}

describe('menu-cache module shape and registration', () => {
  it('exports one production module with id menu-cache and the contract constants', () => {
    expect(Array.isArray(menuCacheModules)).toBe(true);
    expect(menuCacheModules).toHaveLength(1);
    const [module] = menuCacheModules;
    expect(module.id).toBe('menu-cache');
    expect(typeof module.init).toBe('function');
    expect(typeof module.dispose).toBe('function');
    expect(typeof module.clearCache).toBe('function');
    expect(typeof module.getStats).toBe('function');
    expect(module.publicApi).toBeUndefined();
    expect(MENU_CACHE_PRIORITY).toBe(0);
    expect(APPEARANCE_MAP_TARGET).toBe('AssetGetAllAppearanceForCharacter');
    expect(INVENTORY_SORT_TARGET).toBe('DialogInventorySort');
    expect(REPLACE_APPEARANCE_TARGET).toBe('InventoryReplaceAppearance');
    expect(CHARACTER_LOAD_EFFECT_TARGET).toBe('CharacterLoadEffect');
    expect(POSE_REFRESH_TARGET).toBe('PoseRefresh');
  });

  it('reports exact zeroed stats before init', () => {
    const module = createMenuCacheModule();
    expect(module.getStats()).toEqual(emptyStats());
  });

  it('registers all five hooks at priority 0 in order and one dispose cleanup', () => {
    const env = createFakeCtx(makeWin());
    const module = createMenuCacheModule();

    expect(() => module.init(env.ctx)).not.toThrow();

    expect(env.ctx.hook).toHaveBeenCalledTimes(5);
    const registrations = env.ctx.hook.mock.calls.map(([target, priority]) => [target, priority]);
    expect(registrations).toEqual(HOOK_TARGETS.map((target) => [target, 0]));
    const calls = Object.fromEntries(env.ctx.hook.mock.calls.map(([target, priority, callback]) => [target, { priority, callback }]));
    expect(Object.keys(calls).sort()).toEqual([...HOOK_TARGETS].sort());
    for (const target of HOOK_TARGETS) {
      expect(calls[target].priority).toBe(0);
      expect(typeof calls[target].callback).toBe('function');
    }
    expect(env.hooks[APPEARANCE_MAP_TARGET].priority).toBe(0);
    expect(env.ctx.onDispose).toHaveBeenCalledTimes(1);
    expect(env.errors).toEqual([]);
    expect(env.diagnostics.info).not.toHaveBeenCalled();
    expect(env.diagnostics.warn).not.toHaveBeenCalled();
    expect(env.diagnostics.counter).not.toHaveBeenCalled();
    expect(env.diagnostics.note).not.toHaveBeenCalled();
    expect(env.diagnostics.event).not.toHaveBeenCalled();
    expect(module.getStats()).toEqual({
      ...emptyStats(),
      hooks: ALL_HOOK_FLAGS,
    });
  });

  it('registers each hook independently when hooks fail', () => {
    const env = createFakeCtx(makeWin(), {
      onHook(target) {
        if (target === INVENTORY_SORT_TARGET) return false;
        if (target === CHARACTER_LOAD_EFFECT_TARGET) return false;
        if (target === POSE_REFRESH_TARGET) return 'throw';
        return true;
      },
    });
    const module = createMenuCacheModule();
    module.init(env.ctx);

    expect(env.ctx.hook).toHaveBeenCalledTimes(5);
    expect(env.errors).toHaveLength(1);
    expect(env.errors[0].message).toMatch(/PoseRefresh/);
    expect(env.disposeCallbacks).toHaveLength(1);
    expect(module.getStats().hooks).toEqual({
      ...ALL_HOOK_FLAGS,
      inventorySort: false,
      characterLoadEffect: false,
      poseRefresh: false,
    });
  });

  it('does not throw and reports errors when every hook fails', () => {
    const env = createFakeCtx(makeWin(), { onHook: () => 'throw' });
    env.diagnostics.error = vi.fn(() => {
      throw new Error('diagnostics down');
    });
    const module = createMenuCacheModule();

    expect(() => module.init(env.ctx)).not.toThrow();
    expect(module.getStats().hooks).toEqual({
      ...ALL_HOOK_FLAGS,
      appearanceMap: false,
      inventorySort: false,
      replaceAppearance: false,
      characterLoadEffect: false,
      poseRefresh: false,
    });
    expect(env.disposeCallbacks).toHaveLength(1);
  });

  it('handles a missing ctx, hook or onDispose without throwing', () => {
    const module = createMenuCacheModule();

    expect(() => module.init({})).not.toThrow();
    expect(module.getStats().hooks).toEqual({
      ...ALL_HOOK_FLAGS,
      appearanceMap: false,
      inventorySort: false,
      replaceAppearance: false,
      characterLoadEffect: false,
      poseRefresh: false,
    });
    expect(() => module.init(null)).not.toThrow();
    expect(module.getStats()).toEqual(emptyStats());

    const env = createFakeCtx(makeWin());
    env.ctx.onDispose = () => {
      throw new Error('onDispose failed');
    };
    env.ctx.diagnostics.error = vi.fn(() => {
      throw new Error('diagnostics failed');
    });
    const module2 = createMenuCacheModule();
    expect(() => module2.init(env.ctx)).not.toThrow();
    expect(module2.getStats().hooks).toEqual(ALL_HOOK_FLAGS);
  });
});

describe('menu-cache module integration through hooks', () => {
  it('updates the exact stats shape for hits in all five controllers', () => {
    const win = makeWin();
    const env = createFakeCtx(win);
    const module = createMenuCacheModule();
    module.init(env.ctx);

    const char = makeChar();
    const map = new Map([['Cloth', [{ Name: 'Shirt' }]]]);
    const appearanceBase = vi.fn(() => map);
    invokeHook(env.hooks[APPEARANCE_MAP_TARGET].callback, appearanceBase, [char]);
    const appearanceHit = invokeHook(env.hooks[APPEARANCE_MAP_TARGET].callback, appearanceBase, [char]);
    expect(appearanceHit).toEqual(map);
    expect(appearanceBase).toHaveBeenCalledTimes(1);

    win.DialogInventory = [{ SortOrder: 'Cloth2' }, { SortOrder: 'Cloth10' }, { SortOrder: 'Cloth1' }];
    const sortBase = vi.fn();
    invokeHook(env.hooks[INVENTORY_SORT_TARGET].callback, sortBase, []);
    expect(sortBase).not.toHaveBeenCalled();
    expect(win.DialogInventory.map((item) => item.SortOrder)).toEqual(['Cloth1', 'Cloth2', 'Cloth10']);

    const asset = win.Asset[0];
    const item = { Asset: asset, Property: {}, Color: ['#fff'], Difficulty: 0 };
    const replaceHelper = { CharacterID: 'InventoryAllow', _Appearance: [], get Appearance() { return this._Appearance; } };
    const replaceBase = vi.fn((C, items) => {
      C._Appearance = items.slice();
      return undefined;
    });
    invokeHook(env.hooks[REPLACE_APPEARANCE_TARGET].callback, replaceBase, [replaceHelper, [item]]);
    invokeHook(env.hooks[REPLACE_APPEARANCE_TARGET].callback, replaceBase, [replaceHelper, [item]]);
    expect(replaceBase).toHaveBeenCalledTimes(1);

    const helper = makeHelper(win);
    const effectBase = makeEffectBase();
    invokeHook(env.hooks[CHARACTER_LOAD_EFFECT_TARGET].callback, effectBase, [helper]);
    invokeHook(env.hooks[CHARACTER_LOAD_EFFECT_TARGET].callback, effectBase, [helper]);
    expect(effectBase).toHaveBeenCalledTimes(1);
    expect(helper.Effect).toEqual(['Tape']);
    expect(helper.Attribute).toEqual(['Attached']);
    expect(helper._BlindLevel).toBeUndefined();

    const poseBase = makePoseBase();
    invokeHook(env.hooks[POSE_REFRESH_TARGET].callback, poseBase, [helper]);
    invokeHook(env.hooks[POSE_REFRESH_TARGET].callback, poseBase, [helper]);
    expect(poseBase).toHaveBeenCalledTimes(1);
    expect(helper.PoseMapping).toEqual({ BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' });

    expect(module.getStats()).toEqual({
      hooks: ALL_HOOK_FLAGS,
      appearance: {
        size: 1,
        limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
        hits: 1,
        misses: 1,
        evictions: 0,
        bypasses: 0,
        estimatedBytes: expect.any(Number),
      },
      inventorySort: { fastSorts: 1, delegated: 0 },
      replaceAppearance: { fastPathHits: 1, baseCalls: 1, estimatedBytes: expect.any(Number) },
      helperDerived: {
        effect: { fastPathHits: 1, baseCalls: 1 },
        pose: { fastPathHits: 1, baseCalls: 1 },
        estimatedBytes: expect.any(Number),
      },
    });
    expect(module.getStats().appearance.estimatedBytes).toBeGreaterThan(0);
    expect(module.getStats().replaceAppearance.estimatedBytes).toBeGreaterThan(0);
    expect(module.getStats().helperDerived.estimatedBytes).toBeGreaterThan(0);
    expect(env.errors).toEqual([]);
  });

  it('delegates non-helper effect and pose calls without touching helperDerived stats', () => {
    const win = makeWin();
    const compat = { isTargetExclusive: vi.fn(() => true) };
    const env = createFakeCtx(win, { compat });
    const module = createMenuCacheModule();
    module.init(env.ctx);

    const player = { CharacterID: 'Player', Type: 'player', IsPlayer() { return true; }, Appearance: [] };
    const effectBase = vi.fn(() => 'player-effect');
    const poseBase = vi.fn(() => 'player-pose');
    expect(invokeHook(env.hooks[CHARACTER_LOAD_EFFECT_TARGET].callback, effectBase, [player])).toBe('player-effect');
    expect(invokeHook(env.hooks[CHARACTER_LOAD_EFFECT_TARGET].callback, effectBase, [player])).toBe('player-effect');
    expect(invokeHook(env.hooks[POSE_REFRESH_TARGET].callback, poseBase, [player])).toBe('player-pose');
    expect(invokeHook(env.hooks[POSE_REFRESH_TARGET].callback, poseBase, [player])).toBe('player-pose');
    expect(effectBase).toHaveBeenCalledTimes(2);
    expect(poseBase).toHaveBeenCalledTimes(2);
    expect(compat.isTargetExclusive).not.toHaveBeenCalled();
    expect(module.getStats().helperDerived).toEqual({
      effect: { fastPathHits: 0, baseCalls: 0 },
      pose: { fastPathHits: 0, baseCalls: 0 },
      estimatedBytes: 0,
    });
  });

  it('delegates and exposes the contract stats when a base call throws', () => {
    const win = makeWin();
    const env = createFakeCtx(win);
    const module = createMenuCacheModule();
    module.init(env.ctx);

    const boom = new Error('base down');
    const appearanceBase = vi.fn(() => {
      throw boom;
    });
    expect(() =>
      invokeHook(env.hooks[APPEARANCE_MAP_TARGET].callback, appearanceBase, [makeChar()]),
    ).toThrow(boom);

    win.DialogInventory = [{ SortOrder: 'b' }, { SortOrder: 3 }];
    const sortBase = vi.fn(() => {
      throw boom;
    });
    expect(() => invokeHook(env.hooks[INVENTORY_SORT_TARGET].callback, sortBase, [])).toThrow(boom);

    const helper = { CharacterID: 'InventoryAllow', _Appearance: [], get Appearance() { return this._Appearance; } };
    const item = { Asset: win.Asset[0], Property: {}, Color: ['#fff'], Difficulty: 0 };
    const replaceBase = vi.fn(() => {
      throw boom;
    });
    expect(() =>
      invokeHook(env.hooks[REPLACE_APPEARANCE_TARGET].callback, replaceBase, [helper, [item]]),
    ).toThrow(boom);

    const derivedHelper = makeHelper(win);
    const effectBase = vi.fn(() => {
      throw boom;
    });
    expect(() =>
      invokeHook(env.hooks[CHARACTER_LOAD_EFFECT_TARGET].callback, effectBase, [derivedHelper]),
    ).toThrow(boom);
    expect(effectBase).toHaveBeenCalledTimes(1);
    const poseBase = vi.fn(() => {
      throw boom;
    });
    expect(() =>
      invokeHook(env.hooks[POSE_REFRESH_TARGET].callback, poseBase, [derivedHelper]),
    ).toThrow(boom);
    expect(poseBase).toHaveBeenCalledTimes(1);

    expect(module.getStats()).toMatchObject({
      appearance: { size: 0, hits: 0, misses: 0, bypasses: 0 },
      inventorySort: { fastSorts: 0, delegated: 1 },
      replaceAppearance: { fastPathHits: 0, baseCalls: 1 },
      helperDerived: {
        effect: { fastPathHits: 0, baseCalls: 1 },
        pose: { fastPathHits: 0, baseCalls: 1 },
        estimatedBytes: 0,
      },
    });
  });

  it('clearCache drops entries and snapshots but keeps hook flags and counters', () => {
    const win = makeWin();
    const env = createFakeCtx(win);
    const module = createMenuCacheModule();
    module.init(env.ctx);

    const char = makeChar();
    const map = new Map([['Cloth', [{ Name: 'Shirt' }]]]);
    const appearanceBase = vi.fn(() => map);
    invokeHook(env.hooks[APPEARANCE_MAP_TARGET].callback, appearanceBase, [char]);
    invokeHook(env.hooks[APPEARANCE_MAP_TARGET].callback, appearanceBase, [char]);

    const helper = { CharacterID: 'InventoryAllow', _Appearance: [], get Appearance() { return this._Appearance; } };
    const item = { Asset: win.Asset[0], Property: {}, Color: ['#fff'], Difficulty: 0 };
    const replaceBase = vi.fn((C, items) => {
      C._Appearance = items.slice();
    });
    invokeHook(env.hooks[REPLACE_APPEARANCE_TARGET].callback, replaceBase, [helper, [item]]);
    invokeHook(env.hooks[REPLACE_APPEARANCE_TARGET].callback, replaceBase, [helper, [item]]);
    expect(replaceBase).toHaveBeenCalledTimes(1);

    const derivedHelper = makeHelper(win);
    const effectBase = makeEffectBase();
    invokeHook(env.hooks[CHARACTER_LOAD_EFFECT_TARGET].callback, effectBase, [derivedHelper]);
    invokeHook(env.hooks[CHARACTER_LOAD_EFFECT_TARGET].callback, effectBase, [derivedHelper]);
    expect(effectBase).toHaveBeenCalledTimes(1);
    const poseBase = makePoseBase();
    invokeHook(env.hooks[POSE_REFRESH_TARGET].callback, poseBase, [derivedHelper]);
    invokeHook(env.hooks[POSE_REFRESH_TARGET].callback, poseBase, [derivedHelper]);
    expect(poseBase).toHaveBeenCalledTimes(1);

    const before = module.getStats();
    expect(before.appearance).toMatchObject({ size: 1, hits: 1, misses: 1 });
    expect(before.replaceAppearance).toEqual({
      fastPathHits: 1,
      baseCalls: 1,
      estimatedBytes: expect.any(Number),
    });
    expect(before.replaceAppearance.estimatedBytes).toBeGreaterThan(0);
    expect(before.helperDerived).toEqual({
      effect: { fastPathHits: 1, baseCalls: 1 },
      pose: { fastPathHits: 1, baseCalls: 1 },
      estimatedBytes: expect.any(Number),
    });
    expect(before.helperDerived.estimatedBytes).toBeGreaterThan(0);

    module.clearCache();

    expect(module.getStats()).toEqual({
      ...before,
      appearance: { ...before.appearance, size: 0, estimatedBytes: 0 },
      replaceAppearance: { ...before.replaceAppearance, estimatedBytes: 0 },
      helperDerived: { ...before.helperDerived, estimatedBytes: 0 },
    });
    expect(module.getStats().appearance.size).toBe(0);
    expect(module.getStats().hooks).toEqual(ALL_HOOK_FLAGS);

    invokeHook(env.hooks[APPEARANCE_MAP_TARGET].callback, appearanceBase, [char]);
    expect(appearanceBase).toHaveBeenCalledTimes(2);
    invokeHook(env.hooks[REPLACE_APPEARANCE_TARGET].callback, replaceBase, [helper, [item]]);
    expect(replaceBase).toHaveBeenCalledTimes(2);
    invokeHook(env.hooks[CHARACTER_LOAD_EFFECT_TARGET].callback, effectBase, [derivedHelper]);
    invokeHook(env.hooks[POSE_REFRESH_TARGET].callback, poseBase, [derivedHelper]);
    expect(module.getStats().appearance).toMatchObject({ size: 1, hits: 1, misses: 2 });
    expect(module.getStats().replaceAppearance).toEqual({
      fastPathHits: 1,
      baseCalls: 2,
      estimatedBytes: 288,
    });
    expect(module.getStats().helperDerived).toEqual({
      effect: { fastPathHits: 1, baseCalls: 2 },
      pose: { fastPathHits: 1, baseCalls: 2 },
      estimatedBytes: expect.any(Number),
    });
    expect(module.getStats().helperDerived.estimatedBytes).toBeGreaterThan(0);
  });

  it('clearCache is safe before init and after dispose', () => {
    const module = createMenuCacheModule();
    expect(() => module.clearCache()).not.toThrow();
    const env = createFakeCtx(makeWin());
    module.init(env.ctx);
    module.dispose();
    expect(() => module.clearCache()).not.toThrow();
  });

  it('dispose resets stats and flags, is idempotent and makes stale callbacks delegate', () => {
    const win = makeWin();
    const env = createFakeCtx(win);
    const module = createMenuCacheModule();
    module.init(env.ctx);

    // Populate every controller.
    const char = makeChar();
    const appearanceBase = vi.fn(() => new Map([['Cloth', [{ Name: 'Shirt' }]]]));
    invokeHook(env.hooks[APPEARANCE_MAP_TARGET].callback, appearanceBase, [char]);
    win.DialogInventory = [{ SortOrder: 'b' }, { SortOrder: 'a' }];
    invokeHook(env.hooks[INVENTORY_SORT_TARGET].callback, vi.fn(), []);
    const helper = { CharacterID: 'InventoryAllow', _Appearance: [], get Appearance() { return this._Appearance; } };
    const item = { Asset: win.Asset[0], Property: {}, Color: ['#fff'], Difficulty: 0 };
    const replaceBase = vi.fn((C, items) => {
      C._Appearance = items.slice();
    });
    invokeHook(env.hooks[REPLACE_APPEARANCE_TARGET].callback, replaceBase, [helper, [item]]);
    invokeHook(env.hooks[REPLACE_APPEARANCE_TARGET].callback, replaceBase, [helper, [item]]);

    const derivedHelper = makeHelper(win);
    const effectBase = makeEffectBase();
    invokeHook(env.hooks[CHARACTER_LOAD_EFFECT_TARGET].callback, effectBase, [derivedHelper]);
    const poseBase = makePoseBase();
    invokeHook(env.hooks[POSE_REFRESH_TARGET].callback, poseBase, [derivedHelper]);

    expect(module.getStats().appearance.size).toBe(1);
    expect(module.getStats().inventorySort.fastSorts).toBe(1);
    expect(module.getStats().replaceAppearance.fastPathHits).toBe(1);
    expect(module.getStats().helperDerived).toMatchObject({
      effect: { baseCalls: 1 },
      pose: { baseCalls: 1 },
    });
    expect(module.getStats().helperDerived.estimatedBytes).toBeGreaterThan(0);

    module.dispose();
    expect(module.getStats()).toEqual(emptyStats());
    expect(() => module.dispose()).not.toThrow();
    expect(module.getStats()).toEqual(emptyStats());

    // Stale SDK callbacks (before the remover takes effect) delegate safely.
    const staleAppearance = vi.fn(() => new Map());
    const staleSort = vi.fn(() => 'base-sort');
    const staleReplace = vi.fn(() => 'base-replace');
    const staleEffect = vi.fn(() => 'base-effect');
    const stalePose = vi.fn(() => 'base-pose');
    expect(invokeHook(env.hooks[APPEARANCE_MAP_TARGET].callback, staleAppearance, [char])).toBeInstanceOf(Map);
    expect(invokeHook(env.hooks[INVENTORY_SORT_TARGET].callback, staleSort, [])).toBe('base-sort');
    expect(invokeHook(env.hooks[REPLACE_APPEARANCE_TARGET].callback, staleReplace, [helper, [item]])).toBe('base-replace');
    expect(invokeHook(env.hooks[CHARACTER_LOAD_EFFECT_TARGET].callback, staleEffect, [derivedHelper])).toBe('base-effect');
    expect(invokeHook(env.hooks[POSE_REFRESH_TARGET].callback, stalePose, [derivedHelper])).toBe('base-pose');
    expect(staleAppearance).toHaveBeenCalledTimes(1);
    expect(staleSort).toHaveBeenCalledTimes(1);
    expect(staleReplace).toHaveBeenCalledTimes(1);
    expect(staleEffect).toHaveBeenCalledTimes(1);
    expect(stalePose).toHaveBeenCalledTimes(1);
    expect(module.getStats()).toEqual(emptyStats());
  });

  it('runs dispose cleanup callbacks without throwing and allows re-init', () => {
    const env1 = createFakeCtx(makeWin());
    const module = createMenuCacheModule();
    module.init(env1.ctx);
    expect(module.getStats().hooks).toEqual(ALL_HOOK_FLAGS);

    expect(() => env1.disposeCallbacks.forEach((fn) => fn())).not.toThrow();
    expect(module.getStats()).toEqual(emptyStats());
    expect(() => env1.disposeCallbacks.forEach((fn) => fn())).not.toThrow();

    const env2 = createFakeCtx(makeWin());
    module.init(env2.ctx);
    expect(module.getStats().hooks).toEqual(ALL_HOOK_FLAGS);

    // An old cleanup must not disturb the new initialisation.
    env1.disposeCallbacks.forEach((fn) => fn());
    expect(module.getStats().hooks).toEqual(ALL_HOOK_FLAGS);
    const char = makeChar();
    const base = vi.fn(() => new Map());
    invokeHook(env2.hooks[APPEARANCE_MAP_TARGET].callback, base, [char]);
    invokeHook(env2.hooks[APPEARANCE_MAP_TARGET].callback, base, [char]);
    expect(base).toHaveBeenCalledTimes(1);
    expect(module.getStats().appearance.hits).toBe(1);
  });

  it('re-init without dispose replaces old controllers and resets stats', () => {
    const env1 = createFakeCtx(makeWin());
    const module = createMenuCacheModule();
    module.init(env1.ctx);
    const char = makeChar();
    const firstBase = vi.fn(() => new Map([['Cloth', [{ Name: 'Shirt' }]]]));
    invokeHook(env1.hooks[APPEARANCE_MAP_TARGET].callback, firstBase, [char]);
    expect(module.getStats().appearance.misses).toBe(1);

    const wire2 = makeWin();
    const env2 = createFakeCtx(wire2);
    module.init(env2.ctx);

    expect(module.getStats()).toEqual({
      ...emptyStats(),
      hooks: ALL_HOOK_FLAGS,
    });

    // Old hook callback is now disposed and delegates to base.
    const lateBase = vi.fn(() => 'late');
    expect(invokeHook(env1.hooks[APPEARANCE_MAP_TARGET].callback, lateBase, [char])).toBe('late');
    expect(lateBase).toHaveBeenCalledTimes(1);

    // New controller caches normally.
    const secondBase = vi.fn(() => new Map([['Cloth', [{ Name: 'Shirt' }]]]));
    invokeHook(env2.hooks[APPEARANCE_MAP_TARGET].callback, secondBase, [char]);
    invokeHook(env2.hooks[APPEARANCE_MAP_TARGET].callback, secondBase, [char]);
    expect(secondBase).toHaveBeenCalledTimes(1);
    expect(module.getStats().appearance).toMatchObject({ size: 1, hits: 1, misses: 1 });
  });

  it('registers appearance, replace and helper-derived caches with ctx.caches and reports cleanup', () => {
    const win = makeWin();
    const definitions = new Map();
    const handles = [];
    const caches = {
      register: vi.fn((definition) => {
        definitions.set(definition.id, definition);
        const handle = {
          id: definition.id,
          report: vi.fn(),
          unregister: vi.fn(),
        };
        handles.push(handle);
        return handle;
      }),
    };
    const env = createFakeCtx(win, { caches });
    const module = createMenuCacheModule();
    module.init(env.ctx);

    expect(caches.register).toHaveBeenCalledTimes(3);
    expect([...definitions.keys()].sort()).toEqual([
      'menu-cache.appearance',
      'menu-cache.helperDerived',
      'menu-cache.replaceAppearance',
    ]);
    expect(definitions.get('menu-cache.appearance')).toMatchObject({
      category: 'appearance',
      priority: 3,
      scope: 'room',
    });
    expect(definitions.get('menu-cache.replaceAppearance')).toMatchObject({
      category: 'appearance',
      priority: 3,
      scope: 'session',
    });
    expect(definitions.get('menu-cache.helperDerived')).toMatchObject({
      category: 'appearance',
      priority: 3,
      scope: 'session',
    });

    const char = makeChar();
    const appearanceBase = vi.fn(() => new Map([['Cloth', [{ Name: 'Shirt' }]]]));
    invokeHook(env.hooks[APPEARANCE_MAP_TARGET].callback, appearanceBase, [char]);
    const helper = { CharacterID: 'InventoryAllow', _Appearance: [], get Appearance() { return this._Appearance; } };
    const item = { Asset: win.Asset[0], Property: {}, Color: ['#fff'], Difficulty: 0 };
    const replaceBase = vi.fn((C, items) => {
      C._Appearance = items.slice();
    });
    invokeHook(env.hooks[REPLACE_APPEARANCE_TARGET].callback, replaceBase, [helper, [item]]);
    const derivedHelper = makeHelper(win);
    invokeHook(env.hooks[CHARACTER_LOAD_EFFECT_TARGET].callback, makeEffectBase(), [derivedHelper]);
    invokeHook(env.hooks[POSE_REFRESH_TARGET].callback, makePoseBase(), [derivedHelper]);

    const appearanceDefinition = definitions.get('menu-cache.appearance');
    const replaceDefinition = definitions.get('menu-cache.replaceAppearance');
    const helperDefinition = definitions.get('menu-cache.helperDerived');
    expect(appearanceDefinition.getStats()).toMatchObject({ entries: 1, misses: 1 });
    expect(appearanceDefinition.getStats().bytes).toBeGreaterThan(0);
    expect(replaceDefinition.getStats()).toMatchObject({ entries: 1, misses: 1 });
    expect(replaceDefinition.getStats().bytes).toBeGreaterThan(0);
    expect(helperDefinition.getStats()).toMatchObject({ misses: 2 });
    expect(helperDefinition.getStats().entries).toBeGreaterThan(0);
    expect(helperDefinition.getStats().bytes).toBe(module.getStats().helperDerived.estimatedBytes);
    expect(helperDefinition.getStats().bytes).toBeGreaterThan(0);

    module.clearCache();
    expect(appearanceDefinition.getStats()).toMatchObject({ bytes: 0, entries: 0 });
    expect(replaceDefinition.getStats()).toMatchObject({ bytes: 0, entries: 0 });
    expect(helperDefinition.getStats()).toMatchObject({ bytes: 0, entries: 0 });
    expect(module.getStats().appearance.estimatedBytes).toBe(0);
    expect(module.getStats().replaceAppearance.estimatedBytes).toBe(0);
    expect(module.getStats().helperDerived.estimatedBytes).toBe(0);

    module.dispose();
    for (const handle of handles) {
      expect(handle.unregister).toHaveBeenCalledTimes(1);
    }
    expect(module.getStats().appearance.estimatedBytes).toBe(0);
    expect(module.getStats().helperDerived.estimatedBytes).toBe(0);
  });

  it('tolerates a throwing ctx.caches.register without affecting hooks or stats', () => {
    const win = makeWin();
    const caches = {
      register: vi.fn(() => {
        throw new Error('cache manager failed');
      }),
    };
    const env = createFakeCtx(win, { caches });
    const module = createMenuCacheModule();

    expect(() => module.init(env.ctx)).not.toThrow();
    expect(caches.register).toHaveBeenCalledTimes(3);
    expect(module.getStats().hooks).toEqual(ALL_HOOK_FLAGS);

    const char = makeChar();
    const base = vi.fn(() => new Map([['Cloth', [{ Name: 'Shirt' }]]]));
    invokeHook(env.hooks[APPEARANCE_MAP_TARGET].callback, base, [char]);
    invokeHook(env.hooks[APPEARANCE_MAP_TARGET].callback, base, [char]);
    expect(base).toHaveBeenCalledTimes(1);
    expect(module.getStats().appearance).toMatchObject({ hits: 1, misses: 1 });
    expect(module.getStats().appearance.estimatedBytes).toBeGreaterThan(0);
  });

  it('passes ctx.compat to all five controllers and delegates when not exclusive', () => {
    const win = makeWin();
    const compat = { isTargetExclusive: vi.fn(() => false) };
    const env = createFakeCtx(win, { compat });
    const module = createMenuCacheModule();
    module.init(env.ctx);

    const char = makeChar();
    const map = new Map([['Cloth', [{ Name: 'Shirt' }]]]);
    const appearanceBase = vi.fn(() => map);
    invokeHook(env.hooks[APPEARANCE_MAP_TARGET].callback, appearanceBase, [char]);
    invokeHook(env.hooks[APPEARANCE_MAP_TARGET].callback, appearanceBase, [char]);
    expect(appearanceBase).toHaveBeenCalledTimes(2);

    win.DialogInventory = [{ SortOrder: 'b' }, { SortOrder: 'a' }];
    const sortBase = vi.fn(() => 'base-sort');
    expect(invokeHook(env.hooks[INVENTORY_SORT_TARGET].callback, sortBase, [])).toBe('base-sort');
    expect(sortBase).toHaveBeenCalledTimes(1);
    expect(win.DialogInventory.map((item) => item.SortOrder)).toEqual(['b', 'a']);

    const helper = { CharacterID: 'InventoryAllow', _Appearance: [], get Appearance() { return this._Appearance; } };
    const item = { Asset: win.Asset[0], Property: {}, Color: ['#fff'], Difficulty: 0 };
    const replaceBase = vi.fn((C, items) => {
      C._Appearance = items.slice();
      return 'base-replace';
    });
    expect(invokeHook(env.hooks[REPLACE_APPEARANCE_TARGET].callback, replaceBase, [helper, [item]])).toBe('base-replace');
    expect(invokeHook(env.hooks[REPLACE_APPEARANCE_TARGET].callback, replaceBase, [helper, [item]])).toBe('base-replace');
    expect(replaceBase).toHaveBeenCalledTimes(2);

    const derivedHelper = makeHelper(win);
    const effectBase = vi.fn(() => 'base-effect');
    expect(invokeHook(env.hooks[CHARACTER_LOAD_EFFECT_TARGET].callback, effectBase, [derivedHelper])).toBe('base-effect');
    expect(invokeHook(env.hooks[CHARACTER_LOAD_EFFECT_TARGET].callback, effectBase, [derivedHelper])).toBe('base-effect');
    expect(effectBase).toHaveBeenCalledTimes(2);
    const poseBase = vi.fn(() => 'base-pose');
    expect(invokeHook(env.hooks[POSE_REFRESH_TARGET].callback, poseBase, [derivedHelper])).toBe('base-pose');
    expect(invokeHook(env.hooks[POSE_REFRESH_TARGET].callback, poseBase, [derivedHelper])).toBe('base-pose');
    expect(poseBase).toHaveBeenCalledTimes(2);

    const queried = compat.isTargetExclusive.mock.calls.map(([target]) => target);
    expect(queried.sort()).toEqual(
      [
        APPEARANCE_MAP_TARGET,
        APPEARANCE_MAP_TARGET,
        INVENTORY_SORT_TARGET,
        REPLACE_APPEARANCE_TARGET,
        REPLACE_APPEARANCE_TARGET,
        CHARACTER_LOAD_EFFECT_TARGET,
        CHARACTER_LOAD_EFFECT_TARGET,
        POSE_REFRESH_TARGET,
        POSE_REFRESH_TARGET,
      ].sort(),
    );
    expect(module.getStats()).toEqual({
      hooks: ALL_HOOK_FLAGS,
      appearance: {
        size: 0,
        limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
        hits: 0,
        misses: 0,
        evictions: 0,
        bypasses: 2,
        estimatedBytes: 0,
      },
      inventorySort: { fastSorts: 0, delegated: 1 },
      // No snapshot bookkeeping while an external hook owns the target.
      replaceAppearance: { fastPathHits: 0, baseCalls: 2, estimatedBytes: 0 },
      helperDerived: {
        effect: { fastPathHits: 0, baseCalls: 2 },
        pose: { fastPathHits: 0, baseCalls: 2 },
        estimatedBytes: 0,
      },
    });
    expect(env.errors).toEqual([]);
  });
});
