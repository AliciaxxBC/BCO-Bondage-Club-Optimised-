/**
 * Independent v1.3 menu-cache lifecycle, invalidation and long-session tests.
 *
 * These tests exercise the public `menu-cache` module contract from the outside
 * with a fake ctx/window and no `src/core` imports. They are independent of the
 * module's own unit tests: they check bounded growth, LRU behaviour, cache
 * invalidation for every documented input, helper fast-path equivalence with a
 * reference base implementation, disposal/re-init behaviour and repeated
 * long-session cycles. They are synthetic unit simulations, not live-game
 * measurements.
 */
import { describe, it, expect, vi } from 'vitest';

import {
  createMenuCacheModule,
  menuCacheModules,
} from '../../src/optimisations/menus/index.js';
import { BCO_LIMITS } from '../../src/shared/constants.js';

function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function createFakeCtx(win, options = {}) {
  const hooks = {};
  const errors = [];
  const disposeCallbacks = [];
  const counters = [];

  const diagnostics = {
    info: vi.fn(),
    warn: vi.fn(),
    event: vi.fn(),
    note: vi.fn(),
    counter: vi.fn((name, delta = 1) => counters.push({ name, delta })),
    error: vi.fn((message, error) => errors.push({ message, error })),
  };

  const ctx = {
    win,
    api: {},
    hook: vi.fn((target, priority, callback) => {
      if (options.missing && options.missing.includes(target)) return false;
      if (options.throwOn && options.throwOn.includes(target)) {
        throw new Error(`hook registration failed: ${target}`);
      }
      hooks[target] = { priority, callback };
      return true;
    }),
    onDispose: vi.fn((fn) => disposeCallbacks.push(fn)),
    diagnostics,
    now: () => 0,
  };

  return { ctx, hooks, errors, disposeCallbacks, counters, diagnostics };
}

/** Invoke a captured hook callback the same way the Mod SDK does. */
function invokeHook(callback, baseFn, args = [], thisArg = undefined) {
  const next = (nextArgs) => baseFn.apply(thisArg, nextArgs);
  return callback.call(thisArg, args, next);
}

function createMenuWindow(overrides = {}) {
  return {
    Asset: [{ Name: 'AssetA' }, { Name: 'AssetB' }],
    CurrentModule: 'Character',
    CurrentScreen: 'Appearance',
    ChatSearchGetSpace: () => 'Mixed',
    ServerPlayerIsInChatRoom: () => false,
    DialogInventory: [],
    PoseRecord: {
      BaseLower: { Name: 'BaseLower', Category: 'BodyLower' },
      BaseUpper: { Name: 'BaseUpper', Category: 'BodyUpper' },
    },
    PoseFemale3DCG: [
      { Name: 'BaseLower', Category: 'BodyLower' },
      { Name: 'BaseUpper', Category: 'BodyUpper' },
    ],
    ...overrides,
  };
}

function createChar(overrides = {}) {
  return {
    AssetFamily: 'Female3DCG',
    Inventory: [{ Group: 'Cloth', Name: 'Shirt' }],
    ...overrides,
  };
}

function createDerivedHelper() {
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

function createDerivedEffectBase() {
  return vi.fn((C) => {
    C._BlindLevel = undefined;
    C.Effect = ['Tape'];
    C.Attribute = ['Attached'];
    return undefined;
  });
}

function createDerivedPoseBase() {
  return vi.fn((C) => {
    C.AllowedActivePoseMapping = { BodyLower: ['BaseLower'], BodyUpper: ['BaseUpper'] };
    C.PoseMapping = { BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' };
    return undefined;
  });
}

function createMenuHarness(win, options = {}) {
  const env = createFakeCtx(win, options);
  const module = createMenuCacheModule();
  module.init(env.ctx);
  return { ...env, module };
}

const EXPECTED_STATS_SHAPE = {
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

const ALL_HOOK_FLAGS = {
  appearanceMap: true,
  inventorySort: true,
  replaceAppearance: true,
  characterLoadEffect: true,
  poseRefresh: true,
};

function createAppearanceBase(win) {
  const state = { calls: 0, lastResult: null };
  const base = vi.fn((char) => {
    state.calls += 1;
    const map = new Map();
    map.set('Cloth', [
      {
        call: state.calls,
        family: char && char.AssetFamily,
        screen: win.CurrentScreen,
        assetCount: win.Asset ? win.Asset.length : -1,
      },
    ]);
    map.set('Mark', [char]);
    state.lastResult = map;
    return map;
  });
  return { base, state };
}

describe('v1.3 menu-cache module shape and registration', () => {
  it('exports the production module and the exact pre-init stats shape', () => {
    expect(Array.isArray(menuCacheModules)).toBe(true);
    expect(menuCacheModules).toHaveLength(1);
    expect(menuCacheModules[0].id).toBe('menu-cache');

    const module = createMenuCacheModule();
    expect(module.id).toBe('menu-cache');
    expect(typeof module.init).toBe('function');
    expect(typeof module.dispose).toBe('function');
    expect(typeof module.getStats).toBe('function');
    expect(typeof module.clearCache).toBe('function');
    expect(module.getStats()).toEqual(EXPECTED_STATS_SHAPE);
    expect(module.getStats().appearance.limit).toBe(BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES);
  });

  it('registers exactly the five priority-0 hooks in order and registers a dispose callback', () => {
    const win = createMenuWindow();
    const env = createFakeCtx(win);
    const module = createMenuCacheModule();

    expect(() => module.init(env.ctx)).not.toThrow();
    expect(env.ctx.hook).toHaveBeenCalledTimes(5);
    const registrations = env.ctx.hook.mock.calls.map(([target, priority]) => [target, priority]);
    expect(registrations).toEqual([
      ['AssetGetAllAppearanceForCharacter', 0],
      ['DialogInventorySort', 0],
      ['InventoryReplaceAppearance', 0],
      ['CharacterLoadEffect', 0],
      ['PoseRefresh', 0],
    ]);
    expect(Object.keys(env.hooks).sort()).toEqual([
      'AssetGetAllAppearanceForCharacter',
      'CharacterLoadEffect',
      'DialogInventorySort',
      'InventoryReplaceAppearance',
      'PoseRefresh',
    ]);
    for (const hook of Object.values(env.hooks)) {
      expect(typeof hook.callback).toBe('function');
    }
    expect(env.ctx.onDispose).toHaveBeenCalledTimes(1);
    expect(env.errors).toEqual([]);
    expect(env.counters).toEqual([]);
    expect(module.getStats()).toEqual({
      ...EXPECTED_STATS_SHAPE,
      hooks: ALL_HOOK_FLAGS,
    });
  });

  it('keeps registering the other hooks when targets are missing or throw', () => {
    const win = createMenuWindow();
    const env = createFakeCtx(win, {
      missing: ['DialogInventorySort', 'CharacterLoadEffect'],
      throwOn: ['InventoryReplaceAppearance', 'PoseRefresh'],
    });
    const module = createMenuCacheModule();

    expect(() => module.init(env.ctx)).not.toThrow();
    const stats = module.getStats();
    expect(stats.hooks).toEqual({
      appearanceMap: true,
      inventorySort: false,
      replaceAppearance: false,
      characterLoadEffect: false,
      poseRefresh: false,
    });
    expect(env.hooks.AssetGetAllAppearanceForCharacter).toBeTruthy();
    expect(env.hooks.DialogInventorySort).toBeUndefined();
    expect(env.hooks.CharacterLoadEffect).toBeUndefined();
    expect(env.errors.length).toBeGreaterThanOrEqual(2);
    expect(env.errors.some((entry) => /InventoryReplaceAppearance/.test(entry.message))).toBe(true);
    expect(env.errors.some((entry) => /PoseRefresh/.test(entry.message))).toBe(true);

    // The working hook still caches.
    const { base } = createAppearanceBase(win);
    const char = createChar();
    const hook = env.hooks.AssetGetAllAppearanceForCharacter.callback;
    invokeHook(hook, base, [char]);
    invokeHook(hook, base, [char]);
    expect(base).toHaveBeenCalledTimes(1);
    expect(module.getStats().appearance.hits).toBe(1);
  });

  it('does not throw and reports errors when every hook registration throws', () => {
    const win = createMenuWindow();
    const env = createFakeCtx(win, {
      throwOn: [
        'AssetGetAllAppearanceForCharacter',
        'DialogInventorySort',
        'InventoryReplaceAppearance',
        'CharacterLoadEffect',
        'PoseRefresh',
      ],
    });
    const module = createMenuCacheModule();

    expect(() => module.init(env.ctx)).not.toThrow();
    expect(module.getStats().hooks).toEqual({
      appearanceMap: false,
      inventorySort: false,
      replaceAppearance: false,
      characterLoadEffect: false,
      poseRefresh: false,
    });
    expect(env.errors.length).toBeGreaterThanOrEqual(1);
    expect(env.hooks).toEqual({});
  });
});

describe('v1.3 menu-cache AssetGetAllAppearanceForCharacter lifecycle', () => {
  it('returns the base Map unchanged on a miss and fresh Maps/arrays on a hit', () => {
    const win = createMenuWindow();
    const env = createMenuHarness(win);
    const { base, state } = createAppearanceBase(win);
    const hook = env.hooks.AssetGetAllAppearanceForCharacter.callback;
    const char = createChar();

    const first = invokeHook(hook, base, [char]);
    expect(first).toBe(state.lastResult);
    expect(base).toHaveBeenCalledTimes(1);
    expect(Array.from(first.keys())).toEqual(['Cloth', 'Mark']);
    expect(env.module.getStats().appearance).toEqual({
      size: 1,
      limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
      hits: 0,
      misses: 1,
      evictions: 0,
      bypasses: 0,
      estimatedBytes: expect.any(Number),
    });

    // A caller mutating the returned Map/array must never poison the cache.
    first.set('Injected', []);
    first.get('Cloth').push({ call: 999 });
    first.delete('Mark');

    const second = invokeHook(hook, base, [char]);
    expect(base).toHaveBeenCalledTimes(1);
    expect(second).not.toBe(first);
    expect(second).not.toBe(state.lastResult);
    expect(Array.from(second.keys())).toEqual(['Cloth', 'Mark']);
    expect(second.get('Cloth')).not.toBe(first.get('Cloth'));
    expect(second.get('Cloth')).toHaveLength(1);
    expect(second.get('Cloth')[0]).toEqual({
      call: 1,
      family: 'Female3DCG',
      screen: 'Appearance',
      assetCount: 2,
    });
    expect(second.get('Mark')[0]).toBe(char);
    expect(env.module.getStats().appearance).toMatchObject({
      size: 1,
      hits: 1,
      misses: 1,
      evictions: 0,
    });

    second.get('Cloth').splice(0, 1);
    const third = invokeHook(hook, base, [char]);
    expect(base).toHaveBeenCalledTimes(1);
    expect(third.get('Cloth')).toHaveLength(1);
    expect(third.get('Cloth')[0].call).toBe(1);
    expect(env.module.getStats().appearance.hits).toBe(2);
  });

  it('bounds the cache and evicts the least-recently-used entry', () => {
    const win = createMenuWindow();
    const env = createMenuHarness(win);
    const { base } = createAppearanceBase(win);
    const hook = env.hooks.AssetGetAllAppearanceForCharacter.callback;
    const char = createChar();
    const limit = BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES;
    const call = () => invokeHook(hook, base, [char]);
    const screens = Array.from({ length: limit }, (_, i) => `S${i}`);
    const [first, second] = screens;

    for (const screen of screens) {
      win.CurrentScreen = screen;
      call();
    }
    expect(base).toHaveBeenCalledTimes(limit);
    expect(env.module.getStats().appearance).toMatchObject({
      size: limit,
      hits: 0,
      misses: limit,
      evictions: 0,
    });

    // Touch the first screen so it becomes the newest entry.
    win.CurrentScreen = first;
    const hitFirst = call();
    expect(base).toHaveBeenCalledTimes(limit);
    expect(hitFirst.get('Cloth')[0].screen).toBe(first);

    // New state evicts the oldest untouched entry (the second), not the first.
    win.CurrentScreen = 'Extra';
    call();
    expect(base).toHaveBeenCalledTimes(limit + 1);
    expect(env.module.getStats().appearance).toEqual({
      size: limit,
      limit,
      hits: 1,
      misses: limit + 1,
      evictions: 1,
      bypasses: 0,
      estimatedBytes: expect.any(Number),
    });

    win.CurrentScreen = first;
    call();
    expect(base).toHaveBeenCalledTimes(limit + 1);
    expect(env.module.getStats().appearance.hits).toBe(2);

    win.CurrentScreen = second;
    call();
    expect(base).toHaveBeenCalledTimes(limit + 2);
    expect(env.module.getStats().appearance).toMatchObject({
      size: limit,
      hits: 2,
      misses: limit + 2,
      evictions: 2,
    });
  });

  it('invalidates the cached map when any documented input changes', () => {
    const cases = [
      {
        name: 'AssetFamily',
        mutate: (win, char) => {
          char.AssetFamily = 'Male3DCG';
        },
      },
      {
        name: 'inventory item name',
        mutate: (win, char) => {
          char.Inventory[0].Name = 'Dress';
        },
      },
      {
        name: 'inventory item group',
        mutate: (win, char) => {
          char.Inventory[0].Group = 'ClothLower';
        },
      },
      {
        name: 'inventory item added',
        mutate: (win, char) => {
          char.Inventory.push({ Group: 'Hair', Name: 'Long' });
        },
      },
      {
        name: 'inventory item removed',
        mutate: (win, char) => {
          char.Inventory.pop();
        },
      },
      {
        name: 'inventory order changed',
        mutate: (win, char) => {
          char.Inventory.unshift({ Group: 'Hair', Name: 'Long' });
        },
      },
      {
        name: 'CurrentModule',
        mutate: (win) => {
          win.CurrentModule = 'Room';
        },
      },
      {
        name: 'CurrentScreen',
        mutate: (win) => {
          win.CurrentScreen = 'Wardrobe';
        },
      },
      {
        name: 'chat search space',
        mutate: (win) => {
          win.ChatSearchGetSpace = () => 'Femdom';
        },
      },
      {
        name: 'in-chat-room flag',
        mutate: (win) => {
          win.ServerPlayerIsInChatRoom = () => true;
        },
      },
      {
        name: 'Asset table length (append)',
        mutate: (win) => {
          win.Asset.push({ Name: 'AssetC' });
        },
      },
      {
        name: 'Asset table length (remove)',
        mutate: (win) => {
          win.Asset.pop();
        },
      },
    ];

    for (const testCase of cases) {
      const win = createMenuWindow({
        Asset: [{ Name: 'AssetA' }, { Name: 'AssetB' }],
      });
      const env = createMenuHarness(win);
      const { base } = createAppearanceBase(win);
      const hook = env.hooks.AssetGetAllAppearanceForCharacter.callback;
      const char = createChar();
      const args = [char];

      invokeHook(hook, base, args); // miss
      invokeHook(hook, base, args); // hit
      expect(base, testCase.name).toHaveBeenCalledTimes(1);

      testCase.mutate(win, char);
      const changed = invokeHook(hook, base, args);
      expect(base, testCase.name).toHaveBeenCalledTimes(2);
      expect(changed.get('Cloth')[0].call, testCase.name).toBe(2);

      invokeHook(hook, base, args);
      expect(base, testCase.name).toHaveBeenCalledTimes(2);
      expect(env.module.getStats().appearance, testCase.name).toMatchObject({
        misses: 2,
        hits: 2,
      });
    }
  });

  it('bypasses the cache when any required input is unavailable or throws', () => {
    const cases = [
      { name: 'null character', build: () => ({ win: createMenuWindow(), args: [null] }) },
      { name: 'undefined character', build: () => ({ win: createMenuWindow(), args: [undefined] }) },
      { name: 'primitive character', build: () => ({ win: createMenuWindow(), args: [42] }) },
      {
        name: 'inventory not an array',
        build: () => ({
          win: createMenuWindow(),
          args: [createChar({ Inventory: null })],
        }),
      },
      {
        name: 'AssetFamily not a string',
        build: () => ({ win: createMenuWindow(), args: [createChar({ AssetFamily: 7 })] }),
      },
      {
        name: 'null inventory entry',
        build: () => ({ win: createMenuWindow(), args: [createChar({ Inventory: [null] })] }),
      },
      {
        name: 'inventory entry missing Name',
        build: () => ({
          win: createMenuWindow(),
          args: [createChar({ Inventory: [{ Group: 'Cloth' }] })],
        }),
      },
      {
        name: 'Asset table unavailable',
        build: () => ({ win: createMenuWindow({ Asset: undefined }), args: [createChar()] }),
      },
      {
        name: 'CurrentModule unavailable',
        build: () => ({ win: createMenuWindow({ CurrentModule: undefined }), args: [createChar()] }),
      },
      {
        name: 'CurrentScreen not a string',
        build: () => ({ win: createMenuWindow({ CurrentScreen: 9 }), args: [createChar()] }),
      },
      {
        name: 'ChatSearchGetSpace missing',
        build: () => ({ win: createMenuWindow({ ChatSearchGetSpace: undefined }), args: [createChar()] }),
      },
      {
        name: 'ChatSearchGetSpace throws',
        build: () => ({
          win: createMenuWindow({
            ChatSearchGetSpace: () => {
              throw new Error('space failed');
            },
          }),
          args: [createChar()],
        }),
      },
      {
        name: 'ServerPlayerIsInChatRoom missing',
        build: () => ({
          win: createMenuWindow({ ServerPlayerIsInChatRoom: undefined }),
          args: [createChar()],
        }),
      },
      {
        name: 'ServerPlayerIsInChatRoom throws',
        build: () => ({
          win: createMenuWindow({
            ServerPlayerIsInChatRoom: () => {
              throw new Error('room check failed');
            },
          }),
          args: [createChar()],
        }),
      },
    ];

    for (const testCase of cases) {
      const { win, args } = testCase.build();
      const env = createMenuHarness(win);
      const { base, state } = createAppearanceBase(win);
      const hook = env.hooks.AssetGetAllAppearanceForCharacter.callback;

      const first = invokeHook(hook, base, args);
      expect(first, testCase.name).toBe(state.lastResult);
      expect(base, testCase.name).toHaveBeenCalledTimes(1);
      expect(env.module.getStats().appearance, testCase.name).toMatchObject({
        size: 0,
        hits: 0,
        misses: 0,
        bypasses: 1,
      });

      const second = invokeHook(hook, base, args);
      expect(base, testCase.name).toHaveBeenCalledTimes(2);
      expect(second, testCase.name).toBe(state.lastResult);
      expect(env.module.getStats().appearance, testCase.name).toMatchObject({
        size: 0,
        hits: 0,
        misses: 0,
        bypasses: 2,
      });
    }
  });

  it('propagates base errors unchanged and does not cache a failed call', () => {
    const win = createMenuWindow();
    const env = createMenuHarness(win);
    const hook = env.hooks.AssetGetAllAppearanceForCharacter.callback;
    const char = createChar();
    const boom = new Error('base appearance failed');
    const throwingBase = vi.fn(() => {
      throw boom;
    });

    expect(() => invokeHook(hook, throwingBase, [char])).toThrow(boom);
    expect(throwingBase).toHaveBeenCalledTimes(1);
    expect(env.module.getStats().appearance).toMatchObject({
      size: 0,
      hits: 0,
      misses: 0,
      evictions: 0,
      bypasses: 0,
    });

    const { base, state } = createAppearanceBase(win);
    const first = invokeHook(hook, base, [char]);
    expect(first).toBe(state.lastResult);
    expect(base).toHaveBeenCalledTimes(1);
    invokeHook(hook, base, [char]);
    expect(base).toHaveBeenCalledTimes(1);
    expect(env.module.getStats().appearance).toMatchObject({
      size: 1,
      hits: 1,
      misses: 1,
    });
  });

  it('preserves this and arguments when delegating or calling the base', () => {
    const win = createMenuWindow();
    const env = createMenuHarness(win);
    const hook = env.hooks.AssetGetAllAppearanceForCharacter.callback;
    const thisArg = { marker: 'this' };
    const seen = [];
    function recordingBase(char) {
      seen.push({ thisValue: this, char });
      return new Map([['Mark', [char]]]);
    }

    const char = createChar();
    const args = [char];
    const first = invokeHook(hook, recordingBase, args, thisArg);
    expect(first).toBeInstanceOf(Map);
    expect(seen).toHaveLength(1);
    expect(seen[0].thisValue).toBe(thisArg);
    expect(seen[0].char).toBe(char);
    expect(args).toEqual([char]);

    // Bypass path (invalid character) preserves this and args too.
    const bypassArgs = [null];
    const bypassResult = invokeHook(hook, recordingBase, bypassArgs, thisArg);
    expect(bypassResult).toBeInstanceOf(Map);
    expect(seen).toHaveLength(2);
    expect(seen[1].thisValue).toBe(thisArg);
    expect(seen[1].char).toBeNull();
  });

  it('clearCache drops cached entries but keeps hook state and counters', () => {
    const win = createMenuWindow();
    const env = createMenuHarness(win);
    const { base } = createAppearanceBase(win);
    const hook = env.hooks.AssetGetAllAppearanceForCharacter.callback;
    const char = createChar();

    invokeHook(hook, base, [char]);
    invokeHook(hook, base, [char]);
    expect(base).toHaveBeenCalledTimes(1);
    expect(env.module.getStats().appearance).toMatchObject({ size: 1, hits: 1, misses: 1 });

    env.module.clearCache();
    expect(env.module.getStats().hooks.appearanceMap).toBe(true);
    expect(env.module.getStats().appearance).toMatchObject({
      size: 0,
      hits: 1,
      misses: 1,
    });

    invokeHook(hook, base, [char]);
    expect(base).toHaveBeenCalledTimes(2);
    invokeHook(hook, base, [char]);
    expect(base).toHaveBeenCalledTimes(2);
    expect(env.module.getStats().appearance).toMatchObject({
      size: 1,
      hits: 2,
      misses: 2,
    });
  });

  it('stays bounded across a 2000-call long-session simulation', () => {
    const win = createMenuWindow();
    const env = createMenuHarness(win);
    const { base, state } = createAppearanceBase(win);
    const hook = env.hooks.AssetGetAllAppearanceForCharacter.callback;
    const char = createChar();
    const limit = BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES;

    // Phase 1: repeated working set of `limit` screens; only the first `limit` miss.
    for (let i = 0; i < 1000; i++) {
      win.CurrentScreen = `Main-${i % limit}`;
      const result = invokeHook(hook, base, [char]);
      expect(result.get('Cloth')[0].screen).toBe(win.CurrentScreen);
      expect(env.module.getStats().appearance.size).toBeLessThanOrEqual(limit);
    }
    expect(env.module.getStats().appearance).toEqual({
      size: limit,
      limit,
      hits: 1000 - limit,
      misses: limit,
      evictions: 0,
      bypasses: 0,
      estimatedBytes: expect.any(Number),
    });
    expect(base).toHaveBeenCalledTimes(limit);
    expect(state.calls).toBe(limit);

    // Phase 2: 1000 calls over 100 other screens (more than the limit) must miss,
    // evict and never grow past the limit.
    for (let i = 0; i < 1000; i++) {
      win.CurrentScreen = `Other-${i % 100}`;
      const result = invokeHook(hook, base, [char]);
      expect(result.get('Cloth')[0].screen).toBe(win.CurrentScreen);
      expect(result.get('Cloth')[0].call).toBe(state.calls);
      expect(env.module.getStats().appearance.size).toBeLessThanOrEqual(limit);
    }
    const stats = env.module.getStats().appearance;
    expect(stats.size).toBe(limit);
    expect(stats.limit).toBe(limit);
    expect(stats.hits).toBe(1000 - limit);
    expect(stats.misses).toBe(limit + 1000);
    expect(stats.evictions).toBe(1000);
    // Every miss adds one entry and evicts exactly one once the cache is full.
    expect(stats.evictions).toBe(stats.misses - limit);
    expect(base).toHaveBeenCalledTimes(limit + 1000);
    expect(env.module.getStats().hooks).toEqual(ALL_HOOK_FLAGS);
  });
});

describe('v1.3 menu-cache DialogInventorySort lifecycle', () => {
  const localeCompare = (a, b) =>
    a.SortOrder.localeCompare(b.SortOrder, undefined, { numeric: true, sensitivity: 'base' });

  function sampleItems() {
    const orders = [
      'Cloth', 'Cloth1', 'Cloth2', 'Cloth10', 'cloth', 'Cloth', 'École', 'ecole',
      'ItemArms', 'ItemArms2', '10', '2', '_x', '-y', '  a', 'a b', 'ab', 'a1b10', 'a1b2',
    ];
    return orders.map((SortOrder, index) => ({ id: index, SortOrder }));
  }

  it('sorts in place with an order identical to the R135 localeCompare comparator', () => {
    const items = sampleItems();
    const expectedIds = items
      .slice()
      .sort(localeCompare)
      .map((item) => item.id);
    const win = createMenuWindow({ DialogInventory: items.slice() });
    const env = createMenuHarness(win);
    const listRef = win.DialogInventory;
    const base = vi.fn(() => 'base-must-not-run');

    const result = invokeHook(env.hooks.DialogInventorySort.callback, base, []);
    expect(result).toBeUndefined();
    expect(base).not.toHaveBeenCalled();
    expect(win.DialogInventory).toBe(listRef);
    expect(win.DialogInventory.map((item) => item.id)).toEqual(expectedIds);
    expect(win.DialogInventory).toHaveLength(items.length);
    expect(new Set(win.DialogInventory)).toEqual(new Set(items));
    expect(env.module.getStats().inventorySort).toEqual({ fastSorts: 1, delegated: 0 });
  });

  it('delegates when DialogInventory is not an array of string SortOrders', () => {
    const win = createMenuWindow();
    const env = createMenuHarness(win);
    const hook = env.hooks.DialogInventorySort.callback;
    const base = vi.fn((...received) => ({ delegated: true, received }));
    const thisArg = { token: 'this' };

    const cases = [
      { name: 'null', value: null },
      { name: 'undefined', value: undefined },
      { name: 'object', value: { length: 1, 0: { SortOrder: 'a' } } },
      { name: 'string', value: 'not-an-array' },
      { name: 'numeric SortOrder', value: [{ SortOrder: 2 }, { SortOrder: 'a' }] },
      { name: 'missing SortOrder', value: [{}, { SortOrder: 'a' }] },
      { name: 'undefined SortOrder', value: [{ SortOrder: undefined }] },
      { name: 'null element', value: [null] },
    ];

    for (const testCase of cases) {
      win.DialogInventory = testCase.value;
      const args = [];
      const result = invokeHook(hook, base, args, thisArg);
      expect(result, testCase.name).toEqual({ delegated: true, received: [] });
    }
    expect(base).toHaveBeenCalledTimes(cases.length);
    expect(base.mock.instances.every((instance) => instance === thisArg)).toBe(true);
    const stats = env.module.getStats().inventorySort;
    expect(stats.fastSorts).toBe(0);
    expect(stats.delegated).toBe(cases.length);
  });

  it('delegates when the collator cannot be created', () => {
    const win = createMenuWindow({
      DialogInventory: [{ SortOrder: 'b' }, { SortOrder: 'a' }],
      Intl: {
        Collator: function ThrowingCollator() {
          throw new Error('collator unavailable');
        },
      },
    });
    const env = createMenuHarness(win);
    const base = vi.fn(() => 'base-after-collator-failure');

    const result = invokeHook(env.hooks.DialogInventorySort.callback, base, []);
    expect(result).toBe('base-after-collator-failure');
    expect(base).toHaveBeenCalledTimes(1);
    expect(env.module.getStats().inventorySort).toEqual({ fastSorts: 0, delegated: 1 });
  });

  it('delegates once when validation or the fast sort throws, and propagates base errors', () => {
    const win = createMenuWindow();
    const env = createMenuHarness(win);
    const hook = env.hooks.DialogInventorySort.callback;

    let reads = 0;
    const tricky = {
      get SortOrder() {
        reads += 1;
        if (reads === 1) return 'b';
        throw new Error('sort comparator failed');
      },
    };
    win.DialogInventory = [tricky, { SortOrder: 'a' }];
    const base = vi.fn(() => 'delegated-after-sort-error');
    const result = invokeHook(hook, base, []);
    expect(result).toBe('delegated-after-sort-error');
    expect(base).toHaveBeenCalledTimes(1);
    expect(env.module.getStats().inventorySort.fastSorts).toBe(0);
    expect(env.module.getStats().inventorySort.delegated).toBeGreaterThanOrEqual(1);

    // Base error on the delegated path propagates unchanged.
    win.DialogInventory = null;
    const boom = new Error('base sort failed');
    const throwingBase = vi.fn(() => {
      throw boom;
    });
    expect(() => invokeHook(hook, throwingBase, [])).toThrow(boom);
    expect(throwingBase).toHaveBeenCalledTimes(1);
  });

  it('delegates after dispose and resets stats', () => {
    const win = createMenuWindow({
      DialogInventory: [{ SortOrder: 'b' }, { SortOrder: 'a' }],
    });
    const env = createMenuHarness(win);
    const hook = env.hooks.DialogInventorySort.callback;
    const base = vi.fn(() => 'base-after-dispose');

    expect(invokeHook(hook, base, [])).toBeUndefined();
    expect(base).not.toHaveBeenCalled();
    expect(env.module.getStats().inventorySort.fastSorts).toBe(1);

    env.module.dispose();
    expect(env.module.getStats().inventorySort).toEqual({ fastSorts: 0, delegated: 0 });
    win.DialogInventory = [{ SortOrder: 'b' }, { SortOrder: 'a' }];
    expect(invokeHook(hook, base, [])).toBe('base-after-dispose');
    expect(base).toHaveBeenCalledTimes(1);
    expect(env.module.getStats().inventorySort).toEqual({ fastSorts: 0, delegated: 0 });
  });
});

describe('v1.3 menu-cache InventoryReplaceAppearance helper fast path', () => {
  const GROUPS = {
    Body: { Name: 'Body', Family: 'Female3DCG' },
    Cloth: { Name: 'Cloth', Family: 'Female3DCG' },
    ClothLower: { Name: 'ClothLower', Family: 'Female3DCG' },
    Shoes: { Name: 'Shoes', Family: 'Female3DCG' },
  };

  function makeAsset(name, groupName) {
    return {
      Name: name,
      Group: GROUPS[groupName],
      DefaultColor: ['#ffffff'],
      Difficulty: 0,
    };
  }

  function makeItem(asset, overrides = {}) {
    return {
      Asset: asset,
      Property: {},
      Color: Array.isArray(asset.DefaultColor) ? asset.DefaultColor.slice() : [],
      Difficulty: Number.isFinite(asset.Difficulty) ? asset.Difficulty : 0,
      ...overrides,
    };
  }

  function normalizeReferenceItem(item, assetTable) {
    if (!isObject(item) || !Array.isArray(assetTable) || !assetTable.includes(item.Asset)) return false;
    if (!isObject(item.Property)) item.Property = {};
    if (!Array.isArray(item.Color)) {
      item.Color = Array.isArray(item.Asset.DefaultColor) ? item.Asset.DefaultColor.slice() : [];
    }
    if (typeof item.Difficulty !== 'number' || !Number.isFinite(item.Difficulty)) {
      item.Difficulty = Number.isFinite(item.Asset.Difficulty) ? item.Asset.Difficulty : 0;
    }
    if (!(item.Craft === undefined || isObject(item.Craft))) delete item.Craft;
    return true;
  }

  /**
   * Deterministic fixture base matching the inspected R135 semantics needed
   * here: Body is the only mandatory fixture group, valid items are normalized
   * and de-duplicated by group keeping the last item in first-seen order.
   */
  function referenceBaseFor(win) {
    const bodyAsset = win.Asset.find((asset) => asset.Group && asset.Group.Name === 'Body');
    return function referenceBase(C, items, options) {
      const neverFallback = !!(options && options.neverFallback);
      const valid = [];
      const inputGroups = new Set();
      if (Array.isArray(items)) {
        for (const item of items) {
          if (!isObject(item)) continue;
          if (item.Asset && item.Asset.Group && typeof item.Asset.Group.Name === 'string') {
            inputGroups.add(item.Asset.Group.Name);
          }
          if (normalizeReferenceItem(item, win.Asset)) valid.push(item);
        }
      }
      const mandatory = [];
      if (isObject(C) && C.CharacterID === 'InventoryAllow' && bodyAsset && !inputGroups.has('Body')) {
        let candidate;
        if (!neverFallback && Array.isArray(C.Appearance)) {
          candidate = C.Appearance.find(
            (item) => isObject(item) && item.Asset && item.Asset.Group === bodyAsset.Group,
          );
        }
        if (!candidate) {
          candidate = makeItem(bodyAsset);
          normalizeReferenceItem(candidate, win.Asset);
        }
        mandatory.push(candidate);
      }
      const byGroup = new Map();
      for (const item of [...mandatory, ...valid]) byGroup.set(item.Asset.Group, item);
      const output = Array.from(byGroup.values());
      C.Appearance = output;
      C._Appearance = output;
      return undefined;
    };
  }

  function createReplaceFixture() {
    const bodyAsset = makeAsset('Body', 'Body');
    const shirtA = makeAsset('ShirtA', 'Cloth');
    const shirtB = makeAsset('ShirtB', 'Cloth');
    const pantsAsset = makeAsset('Pants', 'ClothLower');
    const shoesAsset = makeAsset('Shoes', 'Shoes');
    const assets = [bodyAsset, shirtA, shirtB, pantsAsset, shoesAsset];
    const win = createMenuWindow({ Asset: assets.slice() });
    const referenceBase = referenceBaseFor(win);
    const helper = { CharacterID: 'InventoryAllow', Appearance: [] };
    const refHelper = { CharacterID: 'InventoryAllow', Appearance: [] };
    const bodyItem = makeItem(bodyAsset);
    const shirtAItem = makeItem(shirtA);
    const shirtBItem = makeItem(shirtB);
    const pantsItem = makeItem(pantsAsset);
    const shoesItem = makeItem(shoesAsset);
    return {
      win,
      assets,
      bodyAsset,
      shirtA,
      shirtB,
      pantsAsset,
      shoesAsset,
      referenceBase,
      helper,
      refHelper,
      bodyItem,
      shirtAItem,
      shirtBItem,
      pantsItem,
      shoesItem,
    };
  }

  function createReplaceHarness(fixture = createReplaceFixture()) {
    const env = createFakeCtx(fixture.win);
    const module = createMenuCacheModule();
    module.init(env.ctx);
    const base = vi.fn((C, items, options) => fixture.referenceBase(C, items, options));
    const hook = env.hooks.InventoryReplaceAppearance.callback;
    const call = (C, items, options, thisArg) => invokeHook(hook, base, [C, items, options], thisArg);
    return { ...env, module, fixture, base, hook, call };
  }

  function expectMatchesReference(fixture, items) {
    // Run the reference base on its own helper with the same item references.
    fixture.referenceBase(fixture.refHelper, items.slice(), undefined);
    expect(fixture.helper.Appearance).toHaveLength(fixture.refHelper.Appearance.length);
    for (let i = 0; i < fixture.helper.Appearance.length; i++) {
      expect(fixture.helper.Appearance[i]).toBe(fixture.refHelper.Appearance[i]);
    }
  }

  it('matches the reference base over repeated group builds and hits the fast path', () => {
    const env = createReplaceHarness();
    const { fixture } = env;
    const items = [fixture.bodyItem, fixture.pantsItem, fixture.shoesItem];

    for (let i = 0; i < 50; i++) {
      env.call(fixture.helper, items.slice(), undefined);
      if (i === 0 || i === 25 || i === 49) expectMatchesReference(fixture, items);
    }
    expect(env.base).toHaveBeenCalledTimes(1);
    expect(env.module.getStats().replaceAppearance).toEqual({ fastPathHits: 49, baseCalls: 1, estimatedBytes: expect.any(Number) });
    expect(fixture.helper.Appearance).toHaveLength(3);

    // Add a new item reference: rebuild once, then hit again.
    const withShirt = [...items, fixture.shirtAItem];
    env.call(fixture.helper, withShirt.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(2);
    expectMatchesReference(fixture, withShirt);
    for (let i = 0; i < 5; i++) env.call(fixture.helper, withShirt.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(2);
    expect(env.module.getStats().replaceAppearance).toEqual({ fastPathHits: 54, baseCalls: 2, estimatedBytes: expect.any(Number) });

    // Reordering the same item references must rebuild to preserve order.
    const reordered = [fixture.shoesItem, fixture.pantsItem, fixture.shirtAItem, fixture.bodyItem];
    env.call(fixture.helper, reordered.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(3);
    expectMatchesReference(fixture, reordered);
    expect(fixture.helper.Appearance.map((item) => item.Asset.Name)).toEqual([
      'Shoes',
      'Pants',
      'ShirtA',
      'Body',
    ]);
    env.call(fixture.helper, reordered.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(3);

    // Duplicate groups keep the last item, as R135 InventoryWearItems does.
    const withDuplicate = [
      fixture.bodyItem,
      fixture.pantsItem,
      fixture.shirtAItem,
      fixture.shirtBItem,
    ];
    env.call(fixture.helper, withDuplicate.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(4);
    expectMatchesReference(fixture, withDuplicate);
    expect(fixture.helper.Appearance.map((item) => item.Asset.Name)).toEqual([
      'Body',
      'Pants',
      'ShirtB',
    ]);
    env.call(fixture.helper, withDuplicate.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(4);
    expect(env.module.getStats().replaceAppearance).toEqual({ fastPathHits: 56, baseCalls: 4, estimatedBytes: expect.any(Number) });
  });

  it('normalizes items through the base once and skips only already-normalized input', () => {
    const env = createReplaceHarness();
    const { fixture } = env;
    const item = { Asset: fixture.bodyAsset };
    const items = [item];

    env.call(fixture.helper, items, undefined);
    expect(env.base).toHaveBeenCalledTimes(1);
    expect(env.module.getStats().replaceAppearance).toEqual({ fastPathHits: 0, baseCalls: 1, estimatedBytes: expect.any(Number) });
    expect(item.Property).toEqual({});
    expect(Array.isArray(item.Color)).toBe(true);
    expect(item.Color).toEqual(fixture.bodyAsset.DefaultColor);
    expect(item.Difficulty).toBe(0);

    // Same item references, now normalized: fast path.
    env.call(fixture.helper, [item], undefined);
    expect(env.base).toHaveBeenCalledTimes(1);
    expect(env.module.getStats().replaceAppearance).toEqual({ fastPathHits: 1, baseCalls: 1, estimatedBytes: expect.any(Number) });

    // Every normalization branch must force the base when tampered in place.
    const tampers = [
      { name: 'Property', apply: () => { item.Property = null; }, check: () => expect(item.Property).toEqual({}) },
      {
        name: 'Color',
        apply: () => { item.Color = 'not-an-array'; },
        check: () => expect(Array.isArray(item.Color)).toBe(true),
      },
      {
        name: 'Difficulty NaN',
        apply: () => { item.Difficulty = Number.NaN; },
        check: () => expect(item.Difficulty).toBe(0),
      },
      {
        name: 'Difficulty Infinity',
        apply: () => { item.Difficulty = Number.POSITIVE_INFINITY; },
        check: () => expect(item.Difficulty).toBe(0),
      },
      { name: 'Craft array', apply: () => { item.Craft = []; }, check: () => expect('Craft' in item).toBe(false) },
      { name: 'Craft string', apply: () => { item.Craft = 'bad'; }, check: () => expect('Craft' in item).toBe(false) },
    ];
    let baseCalls = 1;
    for (const tamper of tampers) {
      tamper.apply();
      env.call(fixture.helper, [item], undefined);
      baseCalls += 1;
      expect(env.base, tamper.name).toHaveBeenCalledTimes(baseCalls);
      tamper.check();
      env.call(fixture.helper, [item], undefined);
      expect(env.base, tamper.name).toHaveBeenCalledTimes(baseCalls);
    }
    expect(env.module.getStats().replaceAppearance.baseCalls).toBe(baseCalls);
    expect(env.module.getStats().replaceAppearance.fastPathHits).toBe(1 + tampers.length);
  });

  it('rebuilds when the helper Appearance was changed externally and restores identical output', () => {
    const env = createReplaceHarness();
    const { fixture } = env;
    const items = [fixture.bodyItem, fixture.pantsItem, fixture.shoesItem];

    env.call(fixture.helper, items.slice(), undefined);
    env.call(fixture.helper, items.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(1);
    expect(fixture.helper.Appearance).toHaveLength(3);

    fixture.helper.Appearance = fixture.helper.Appearance.slice(0, 1);
    env.call(fixture.helper, items.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(2);
    expectMatchesReference(fixture, items);
    expect(fixture.helper.Appearance).toHaveLength(3);
    env.call(fixture.helper, items.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(2);

    fixture.helper.Appearance[0] = fixture.shirtBItem;
    env.call(fixture.helper, items.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(3);
    expectMatchesReference(fixture, items);
    expect(fixture.helper.Appearance[0]).toBe(fixture.bodyItem);
    env.call(fixture.helper, items.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(3);
    expect(env.module.getStats().replaceAppearance).toEqual({ fastPathHits: 3, baseCalls: 3, estimatedBytes: expect.any(Number) });
  });

  it('only fast-paths the helper with default options; other options and characters use the base', () => {
    const env = createReplaceHarness();
    const { fixture } = env;
    const items = [fixture.bodyItem, fixture.pantsItem];

    env.call(fixture.helper, items.slice(), undefined); // base
    env.call(fixture.helper, items.slice(), null); // null options are default -> fast hit
    expect(env.base).toHaveBeenCalledTimes(1);
    expect(env.module.getStats().replaceAppearance).toEqual({ fastPathHits: 1, baseCalls: 1, estimatedBytes: expect.any(Number) });

    env.call(fixture.helper, items.slice(), { neverFallback: true });
    expect(env.base).toHaveBeenCalledTimes(2);
    env.call(fixture.helper, items.slice(), { neverFallback: false });
    expect(env.base).toHaveBeenCalledTimes(3);
    expect(env.module.getStats().replaceAppearance).toEqual({ fastPathHits: 1, baseCalls: 3, estimatedBytes: expect.any(Number) });

    // Non-helper characters always call the base, even for identical repeated input.
    const player = { CharacterID: 'Player', Appearance: [] };
    const plainBase = vi.fn(() => undefined);
    const hook = env.hook;
    for (let i = 0; i < 3; i++) {
      invokeHook(hook, plainBase, [player, items.slice(), undefined]);
    }
    expect(plainBase).toHaveBeenCalledTimes(3);
    expect(env.module.getStats().replaceAppearance.fastPathHits).toBe(1);

    // A helper without an Appearance array also always calls the base.
    const brokenHelper = { CharacterID: 'InventoryAllow', Appearance: null };
    for (let i = 0; i < 2; i++) {
      invokeHook(hook, plainBase, [brokenHelper, items.slice(), undefined]);
    }
    expect(plainBase).toHaveBeenCalledTimes(5);
    expect(env.module.getStats().replaceAppearance.fastPathHits).toBe(1);
  });

  it('creates and keeps the mandatory Body fallback item when it is absent from the input', () => {
    const env = createReplaceHarness();
    const { fixture } = env;
    const items = [fixture.pantsItem, fixture.shoesItem];

    env.call(fixture.helper, items.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(1);
    expect(fixture.helper.Appearance).toHaveLength(3);
    const bodyItem = fixture.helper.Appearance[0];
    expect(bodyItem.Asset).toBe(fixture.bodyAsset);
    expect(bodyItem.Property).toEqual({});
    expect(fixture.helper.Appearance.slice(1)).toEqual([fixture.pantsItem, fixture.shoesItem]);

    // Identical repeat input is a fast-path hit and keeps the same Body item.
    env.call(fixture.helper, items.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(1);
    expect(fixture.helper.Appearance[0]).toBe(bodyItem);
    expect(env.module.getStats().replaceAppearance).toEqual({ fastPathHits: 1, baseCalls: 1, estimatedBytes: expect.any(Number) });
  });

  it('always uses the base for invalid or non-object items and skips them like the base', () => {
    const env = createReplaceHarness();
    const { fixture } = env;
    const invalidItem = {
      Asset: { Name: 'Fake', Group: { Name: 'Fake' } },
      Property: {},
      Color: [],
      Difficulty: 0,
    };
    const items = [fixture.bodyItem, invalidItem];
    env.call(fixture.helper, items.slice(), undefined);
    env.call(fixture.helper, items.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(2);
    expect(env.module.getStats().replaceAppearance).toEqual({ fastPathHits: 0, baseCalls: 2, estimatedBytes: expect.any(Number) });
    expect(fixture.helper.Appearance).toHaveLength(1);
    expect(fixture.helper.Appearance[0]).toBe(fixture.bodyItem);

    const withNull = [fixture.bodyItem, null];
    env.call(fixture.helper, withNull.slice(), undefined);
    env.call(fixture.helper, withNull.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(4);
    expect(fixture.helper.Appearance).toHaveLength(1);
    expect(env.module.getStats().replaceAppearance).toEqual({ fastPathHits: 0, baseCalls: 4, estimatedBytes: expect.any(Number) });
  });

  it('invalidates the helper snapshot when the Asset table or an item Asset changes', () => {
    const env = createReplaceHarness();
    const { fixture } = env;
    const items = [fixture.bodyItem, fixture.pantsItem];

    env.call(fixture.helper, items.slice(), undefined);
    env.call(fixture.helper, items.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(1);

    // Appending an asset changes Asset.length/anchors -> snapshot must miss.
    fixture.win.Asset.push(makeAsset('Extra', 'Cloth'));
    env.call(fixture.helper, items.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(2);
    env.call(fixture.helper, items.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(2);

    // Reassigning an item's Asset in place invalidates the cached Asset refs.
    const pants = items[1];
    pants.Asset = fixture.shirtB;
    env.call(fixture.helper, items.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(3);
    expectMatchesReference(fixture, items);
    expect(fixture.helper.Appearance[1].Asset).toBe(fixture.shirtB);
    env.call(fixture.helper, items.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(3);
    expect(env.module.getStats().replaceAppearance).toEqual({ fastPathHits: 3, baseCalls: 3, estimatedBytes: expect.any(Number) });
  });

  it('propagates base errors, keeps the previous snapshot, and preserves this and args', () => {
    const env = createReplaceHarness();
    const { fixture } = env;
    const itemsA = [fixture.bodyItem, fixture.pantsItem];
    const itemsB = [fixture.bodyItem, fixture.shoesItem];

    env.call(fixture.helper, itemsA.slice(), undefined);
    env.call(fixture.helper, itemsA.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(1);

    const boom = new Error('replace base failed');
    const throwingBase = vi.fn(() => {
      throw boom;
    });
    expect(() =>
      invokeHook(env.hook, throwingBase, [fixture.helper, itemsB.slice(), undefined]),
    ).toThrow(boom);
    expect(throwingBase).toHaveBeenCalledTimes(1);
    expect(env.module.getStats().replaceAppearance.baseCalls).toBe(2);

    // The failed base call must not replace the valid snapshot for itemsA.
    const ok = invokeHook(env.hook, env.base, [fixture.helper, itemsA.slice(), undefined]);
    expect(ok).toBeUndefined();
    expect(env.base).toHaveBeenCalledTimes(1);
    expect(env.module.getStats().replaceAppearance.fastPathHits).toBe(2);

    // `this` and the argument list are preserved on both base paths.
    let seenThis = null;
    let seenArgs = null;
    function recordingBase(C, incomingItems, options) {
      seenThis = this;
      seenArgs = [C, incomingItems, options];
      return undefined;
    }
    const thisArg = { marker: 'this' };
    const player = { CharacterID: 'Player', Appearance: [] };
    const args = [player, [fixture.bodyItem], undefined];
    const result = invokeHook(env.hook, recordingBase, args, thisArg);
    expect(result).toBeUndefined();
    expect(seenThis).toBe(thisArg);
    expect(seenArgs).toHaveLength(3);
    expect(seenArgs[0]).toBe(player);
    expect(seenArgs[1]).toBe(args[1]);
    expect(seenArgs[2]).toBeUndefined();
  });

  it('clearCache drops helper snapshots without changing counters or hook state', () => {
    const env = createReplaceHarness();
    const { fixture } = env;
    const items = [fixture.bodyItem, fixture.pantsItem];

    env.call(fixture.helper, items.slice(), undefined);
    env.call(fixture.helper, items.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(1);
    expect(env.module.getStats().replaceAppearance).toEqual({ fastPathHits: 1, baseCalls: 1, estimatedBytes: expect.any(Number) });

    env.module.clearCache();
    expect(env.module.getStats().hooks.replaceAppearance).toBe(true);
    expect(env.module.getStats().replaceAppearance).toEqual({ fastPathHits: 1, baseCalls: 1, estimatedBytes: expect.any(Number) });

    env.call(fixture.helper, items.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(2);
    env.call(fixture.helper, items.slice(), undefined);
    expect(env.base).toHaveBeenCalledTimes(2);
    expect(env.module.getStats().replaceAppearance).toEqual({ fastPathHits: 2, baseCalls: 2, estimatedBytes: expect.any(Number) });
  });

  it('matches reference output and stays bounded across a 2000-iteration long session', () => {
    const env = createReplaceHarness();
    const { fixture } = env;
    let items = [fixture.bodyItem, fixture.pantsItem, fixture.shoesItem];
    let expectedBaseCalls = 1;

    env.call(fixture.helper, items.slice(), undefined);
    for (let i = 0; i < 2000; i++) {
      if (i > 0 && i % 100 === 0) {
        const replacement = i % 200 === 0 ? fixture.shirtBItem : fixture.shirtAItem;
        items = [fixture.bodyItem, fixture.pantsItem, replacement];
        expectedBaseCalls += 1;
      }
      env.call(fixture.helper, items.slice(), undefined);
      if (i % 97 === 0) {
        expectMatchesReference(fixture, items);
        expect(fixture.helper.Appearance).toHaveLength(3);
      }
    }
    expect(env.base).toHaveBeenCalledTimes(expectedBaseCalls);
    const stats = env.module.getStats().replaceAppearance;
    expect(stats.baseCalls).toBe(expectedBaseCalls);
    // One initial call + 2000 loop calls; every call either called the base or hit.
    expect(stats.fastPathHits + stats.baseCalls).toBe(2001);
    expect(stats.baseCalls).toBe(expectedBaseCalls);
    expect(env.module.getStats().appearance.size).toBeLessThanOrEqual(
      BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
    );
    expectMatchesReference(fixture, items);
  });
});

describe('v1.3 menu-cache dispose, re-init and repeated cycles', () => {
  it('disposes through ctx.onDispose and module.dispose, delegating post-dispose calls', () => {
    const bodyAsset = { Name: 'Body', Group: { Name: 'Body' }, DefaultColor: ['#ffffff'], Difficulty: 0 };
    const win = createMenuWindow({ Asset: [bodyAsset] });
    const env = createMenuHarness(win);
    const helper = { CharacterID: 'InventoryAllow', Appearance: [] };
    const bodyItem = { Asset: bodyAsset, Property: {}, Color: ['#ffffff'], Difficulty: 0 };
    const items = [bodyItem];
    const appearanceChar = createChar();
    const replaceHook = env.hooks.InventoryReplaceAppearance.callback;
    const replaceBase = vi.fn((C, incomingItems) => {
      C.Appearance = incomingItems.slice();
      return undefined;
    });
    const derivedHelper = createDerivedHelper();
    const effectHook = env.hooks.CharacterLoadEffect.callback;
    const poseHook = env.hooks.PoseRefresh.callback;
    const effectBase = createDerivedEffectBase();
    const poseBase = createDerivedPoseBase();

    // Prime every controller so caches and counters are non-zero.
    const appearanceHook = env.hooks.AssetGetAllAppearanceForCharacter.callback;
    const primingAppearanceBase = vi.fn((char) => new Map([['Mark', [char]]]));
    invokeHook(appearanceHook, primingAppearanceBase, [appearanceChar]);
    invokeHook(appearanceHook, primingAppearanceBase, [appearanceChar]);
    invokeHook(replaceHook, replaceBase, [helper, items.slice(), undefined]);
    invokeHook(replaceHook, replaceBase, [helper, items.slice(), undefined]);
    win.DialogInventory = [{ SortOrder: 'b' }, { SortOrder: 'a' }];
    invokeHook(env.hooks.DialogInventorySort.callback, vi.fn(), []);
    invokeHook(effectHook, effectBase, [derivedHelper]);
    invokeHook(effectHook, effectBase, [derivedHelper]);
    invokeHook(poseHook, poseBase, [derivedHelper]);
    invokeHook(poseHook, poseBase, [derivedHelper]);
    expect(env.module.getStats()).toMatchObject({
      hooks: ALL_HOOK_FLAGS,
      appearance: { size: 1, hits: 1, misses: 1 },
      inventorySort: { fastSorts: 1, delegated: 0 },
      replaceAppearance: { fastPathHits: 1, baseCalls: 1 },
      helperDerived: {
        effect: { fastPathHits: 1, baseCalls: 1 },
        pose: { fastPathHits: 1, baseCalls: 1 },
      },
    });
    expect(env.module.getStats().helperDerived.estimatedBytes).toBeGreaterThan(0);

    expect(env.disposeCallbacks).toHaveLength(1);
    expect(() => {
      for (const fn of env.disposeCallbacks) fn();
      env.module.dispose();
      env.module.dispose();
    }).not.toThrow();
    expect(env.module.getStats()).toEqual(EXPECTED_STATS_SHAPE);

    // Captured callbacks must delegate to the base after disposal, without caching.
    const appearanceBase = vi.fn((char) => new Map([['Mark', [char]]]));
    const postAppearance = invokeHook(appearanceHook, appearanceBase, [appearanceChar]);
    expect(postAppearance).toBeInstanceOf(Map);
    expect(appearanceBase).toHaveBeenCalledTimes(1);
    invokeHook(appearanceHook, appearanceBase, [appearanceChar]);
    expect(appearanceBase).toHaveBeenCalledTimes(2);

    const sortBase = vi.fn(() => 'sort-base-after-dispose');
    win.DialogInventory = [{ SortOrder: 'b' }, { SortOrder: 'a' }];
    expect(invokeHook(env.hooks.DialogInventorySort.callback, sortBase, [])).toBe(
      'sort-base-after-dispose',
    );
    expect(sortBase).toHaveBeenCalledTimes(1);

    const postReplaceBase = vi.fn((C, incomingItems) => {
      C.Appearance = incomingItems.slice();
      return 'replace-after-dispose';
    });
    const postReplace = invokeHook(replaceHook, postReplaceBase, [helper, items.slice(), undefined]);
    expect(postReplace).toBe('replace-after-dispose');
    expect(postReplaceBase).toHaveBeenCalledTimes(1);

    const staleEffectBase = vi.fn(() => 'effect-after-dispose');
    const stalePoseBase = vi.fn(() => 'pose-after-dispose');
    expect(invokeHook(effectHook, staleEffectBase, [derivedHelper])).toBe('effect-after-dispose');
    expect(invokeHook(poseHook, stalePoseBase, [derivedHelper])).toBe('pose-after-dispose');
    expect(staleEffectBase).toHaveBeenCalledTimes(1);
    expect(stalePoseBase).toHaveBeenCalledTimes(1);

    expect(env.module.getStats()).toEqual(EXPECTED_STATS_SHAPE);
  });

  it('caches helper effect and pose results, drops snapshots on clearCache and resets on dispose', () => {
    const win = createMenuWindow();
    const env = createMenuHarness(win);
    const helper = createDerivedHelper();
    const effectBase = createDerivedEffectBase();
    const poseBase = createDerivedPoseBase();
    const effectHook = env.hooks.CharacterLoadEffect.callback;
    const poseHook = env.hooks.PoseRefresh.callback;

    expect(invokeHook(effectHook, effectBase, [helper])).toBeUndefined();
    expect(helper.Effect).toEqual(['Tape']);
    expect(helper.Attribute).toEqual(['Attached']);
    expect(helper._BlindLevel).toBeUndefined();
    expect(invokeHook(effectHook, effectBase, [helper])).toBeUndefined();
    expect(effectBase).toHaveBeenCalledTimes(1);
    expect(invokeHook(poseHook, poseBase, [helper])).toBeUndefined();
    expect(helper.PoseMapping).toEqual({ BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' });
    expect(helper.AllowedActivePoseMapping).toEqual({
      BodyLower: ['BaseLower'],
      BodyUpper: ['BaseUpper'],
    });
    expect(invokeHook(poseHook, poseBase, [helper])).toBeUndefined();
    expect(poseBase).toHaveBeenCalledTimes(1);
    expect(env.module.getStats().helperDerived).toEqual({
      effect: { fastPathHits: 1, baseCalls: 1 },
      pose: { fastPathHits: 1, baseCalls: 1 },
      estimatedBytes: expect.any(Number),
    });
    expect(env.module.getStats().helperDerived.estimatedBytes).toBeGreaterThan(0);

    // Mutating hit outputs must not corrupt later hits.
    const effectRef = helper.Effect;
    const poseRef = helper.PoseMapping;
    const allowedRef = helper.AllowedActivePoseMapping;
    helper.Effect.push('Poison');
    helper.AllowedActivePoseMapping.BodyLower.push('Poison');
    helper.PoseMapping.Extra = 'Poison';
    expect(invokeHook(effectHook, effectBase, [helper])).toBeUndefined();
    expect(effectBase).toHaveBeenCalledTimes(1);
    expect(helper.Effect).not.toBe(effectRef);
    expect(helper.Effect).toEqual(['Tape']);
    expect(invokeHook(poseHook, poseBase, [helper])).toBeUndefined();
    expect(poseBase).toHaveBeenCalledTimes(1);
    expect(helper.PoseMapping).not.toBe(poseRef);
    expect(helper.AllowedActivePoseMapping).not.toBe(allowedRef);
    expect(helper.PoseMapping).toEqual({ BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' });
    expect(helper.AllowedActivePoseMapping).toEqual({
      BodyLower: ['BaseLower'],
      BodyUpper: ['BaseUpper'],
    });
    expect(env.module.getStats().helperDerived).toMatchObject({
      effect: { fastPathHits: 2, baseCalls: 1 },
      pose: { fastPathHits: 2, baseCalls: 1 },
    });

    // clearCache drops snapshots and bytes but keeps hook state and counters.
    env.module.clearCache();
    expect(env.module.getStats().hooks).toEqual(ALL_HOOK_FLAGS);
    expect(env.module.getStats().helperDerived).toEqual({
      effect: { fastPathHits: 2, baseCalls: 1 },
      pose: { fastPathHits: 2, baseCalls: 1 },
      estimatedBytes: 0,
    });
    expect(invokeHook(effectHook, effectBase, [helper])).toBeUndefined();
    expect(invokeHook(poseHook, poseBase, [helper])).toBeUndefined();
    expect(effectBase).toHaveBeenCalledTimes(2);
    expect(poseBase).toHaveBeenCalledTimes(2);
    expect(env.module.getStats().helperDerived).toMatchObject({
      effect: { fastPathHits: 2, baseCalls: 2 },
      pose: { fastPathHits: 2, baseCalls: 2 },
    });
    expect(env.module.getStats().helperDerived.estimatedBytes).toBeGreaterThan(0);

    // dispose resets stats; captured callbacks delegate without counting.
    env.module.dispose();
    expect(env.module.getStats()).toEqual(EXPECTED_STATS_SHAPE);
    const lateEffectBase = vi.fn(() => 'late-effect');
    const latePoseBase = vi.fn(() => 'late-pose');
    expect(invokeHook(effectHook, lateEffectBase, [helper])).toBe('late-effect');
    expect(invokeHook(poseHook, latePoseBase, [helper])).toBe('late-pose');
    expect(lateEffectBase).toHaveBeenCalledTimes(1);
    expect(latePoseBase).toHaveBeenCalledTimes(1);
    expect(env.module.getStats()).toEqual(EXPECTED_STATS_SHAPE);

    // Fresh init after dispose caches helper derived state again.
    const env2 = createMenuHarness(createMenuWindow());
    const helper2 = createDerivedHelper();
    const effectBase2 = createDerivedEffectBase();
    const poseBase2 = createDerivedPoseBase();
    invokeHook(env2.hooks.CharacterLoadEffect.callback, effectBase2, [helper2]);
    invokeHook(env2.hooks.CharacterLoadEffect.callback, effectBase2, [helper2]);
    invokeHook(env2.hooks.PoseRefresh.callback, poseBase2, [helper2]);
    invokeHook(env2.hooks.PoseRefresh.callback, poseBase2, [helper2]);
    expect(effectBase2).toHaveBeenCalledTimes(1);
    expect(poseBase2).toHaveBeenCalledTimes(1);
    expect(env2.module.getStats().helperDerived).toMatchObject({
      effect: { fastPathHits: 1, baseCalls: 1 },
      pose: { fastPathHits: 1, baseCalls: 1 },
    });
    env2.module.dispose();
  });

  it('allows re-initialisation after dispose and isolates stale dispose callbacks', () => {
    const win = createMenuWindow();
    const env = createFakeCtx(win);
    const module = createMenuCacheModule();
    module.init(env.ctx);
    const { base } = createAppearanceBase(win);
    const char = createChar();
    const firstHook = env.hooks.AssetGetAllAppearanceForCharacter.callback;
    invokeHook(firstHook, base, [char]);
    invokeHook(firstHook, base, [char]);
    expect(base).toHaveBeenCalledTimes(1);
    module.dispose();

    // Re-init with a fresh context/window.
    const win2 = createMenuWindow();
    const env2 = createFakeCtx(win2);
    const { base: base2 } = createAppearanceBase(win2);
    module.init(env2.ctx);
    expect(module.getStats().hooks).toEqual(ALL_HOOK_FLAGS);
    expect(module.getStats().appearance).toMatchObject({ size: 0, hits: 0, misses: 0 });
    const secondHook = env2.hooks.AssetGetAllAppearanceForCharacter.callback;
    invokeHook(secondHook, base2, [char]);
    invokeHook(secondHook, base2, [char]);
    expect(base2).toHaveBeenCalledTimes(1);
    expect(module.getStats().appearance).toMatchObject({ size: 1, hits: 1, misses: 1 });

    // Running the old context's cleanup must not disturb the new controllers.
    env.disposeCallbacks.forEach((fn) => fn());
    expect(module.getStats().hooks).toEqual(ALL_HOOK_FLAGS);
    invokeHook(secondHook, base2, [char]);
    expect(base2).toHaveBeenCalledTimes(1);

    // Running the new context's cleanup disposes the new controllers once.
    env2.disposeCallbacks.forEach((fn) => fn());
    expect(module.getStats()).toEqual(EXPECTED_STATS_SHAPE);
  });

  it('survives many init/dispose cycles with bounded state and no leaked errors', () => {
    const win = createMenuWindow();
    const module = createMenuCacheModule();
    for (let cycle = 0; cycle < 25; cycle++) {
      const env = createFakeCtx(win);
      module.init(env.ctx);
      const { base } = createAppearanceBase(win);
      const char = createChar();
      const hook = env.hooks.AssetGetAllAppearanceForCharacter.callback;
      for (let i = 0; i < 10; i++) invokeHook(hook, base, [char]);
      expect(base).toHaveBeenCalledTimes(1);
      expect(module.getStats().appearance).toMatchObject({ size: 1, hits: 9, misses: 1 });
      expect(module.getStats().appearance.size).toBeLessThanOrEqual(
        BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
      );
      expect(env.errors).toEqual([]);
      module.dispose();
      expect(module.getStats()).toEqual(EXPECTED_STATS_SHAPE);
      // Old captured callback continues to delegate safely.
      const post = invokeHook(hook, base, [char]);
      expect(post).toBeInstanceOf(Map);
    }
  });
});
