import { describe, expect, it, vi } from 'vitest';
import { BCO_LIMITS } from '../../src/shared/constants.js';
import {
  APPEARANCE_MAP_TARGET,
  INVENTORY_SORT_TARGET,
  MENU_CACHE_PRIORITY,
  REPLACE_APPEARANCE_TARGET,
  createMenuCacheModule,
  menuCacheModules,
} from '../../src/optimisations/menus/index.js';
import { createFakeCtx, invokeHook } from './fake-ctx.js';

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
  };
}

function makeChar() {
  return {
    AssetFamily: 'Female3DCG',
    Inventory: [{ Group: 'Cloth', Name: 'Shirt' }],
  };
}

function emptyStats() {
  return {
    hooks: { appearanceMap: false, inventorySort: false, replaceAppearance: false },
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
  });

  it('reports exact zeroed stats before init', () => {
    const module = createMenuCacheModule();
    expect(module.getStats()).toEqual(emptyStats());
  });

  it('registers all three hooks at priority 0 and one dispose cleanup', () => {
    const env = createFakeCtx(makeWin());
    const module = createMenuCacheModule();

    expect(() => module.init(env.ctx)).not.toThrow();

    expect(env.ctx.hook).toHaveBeenCalledTimes(3);
    const calls = Object.fromEntries(env.ctx.hook.mock.calls.map(([target, priority, callback]) => [target, { priority, callback }]));
    expect(Object.keys(calls).sort()).toEqual(
      [APPEARANCE_MAP_TARGET, INVENTORY_SORT_TARGET, REPLACE_APPEARANCE_TARGET].sort(),
    );
    for (const target of [APPEARANCE_MAP_TARGET, INVENTORY_SORT_TARGET, REPLACE_APPEARANCE_TARGET]) {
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
      hooks: { appearanceMap: true, inventorySort: true, replaceAppearance: true },
    });
  });

  it('registers each hook independently when one returns false', () => {
    const env = createFakeCtx(makeWin(), {
      onHook(target) {
        return target === INVENTORY_SORT_TARGET ? false : true;
      },
    });
    const module = createMenuCacheModule();
    module.init(env.ctx);

    expect(env.ctx.hook).toHaveBeenCalledTimes(3);
    expect(env.errors).toEqual([]);
    expect(module.getStats().hooks).toEqual({
      appearanceMap: true,
      inventorySort: false,
      replaceAppearance: true,
    });
  });

  it('registers each hook independently when one throws', () => {
    const env = createFakeCtx(makeWin(), {
      onHook(target) {
        return target === REPLACE_APPEARANCE_TARGET ? 'throw' : true;
      },
    });
    const module = createMenuCacheModule();

    expect(() => module.init(env.ctx)).not.toThrow();
    expect(env.ctx.hook).toHaveBeenCalledTimes(3);
    expect(env.errors).toHaveLength(1);
    expect(env.errors[0].message).toMatch(/InventoryReplaceAppearance/);
    expect(module.getStats().hooks).toEqual({
      appearanceMap: true,
      inventorySort: true,
      replaceAppearance: false,
    });
    expect(env.disposeCallbacks).toHaveLength(1);
  });

  it('does not throw and reports errors when every hook fails', () => {
    const env = createFakeCtx(makeWin(), { onHook: () => 'throw' });
    env.diagnostics.error = vi.fn(() => {
      throw new Error('diagnostics down');
    });
    const module = createMenuCacheModule();

    expect(() => module.init(env.ctx)).not.toThrow();
    expect(module.getStats().hooks).toEqual({
      appearanceMap: false,
      inventorySort: false,
      replaceAppearance: false,
    });
    expect(env.disposeCallbacks).toHaveLength(1);
  });

  it('handles a missing ctx, hook or onDispose without throwing', () => {
    const module = createMenuCacheModule();

    expect(() => module.init({})).not.toThrow();
    expect(module.getStats().hooks).toEqual({
      appearanceMap: false,
      inventorySort: false,
      replaceAppearance: false,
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
    expect(module2.getStats().hooks).toEqual({
      appearanceMap: true,
      inventorySort: true,
      replaceAppearance: true,
    });
  });
});

describe('menu-cache module integration through hooks', () => {
  it('updates the exact stats shape for hits in all three controllers', () => {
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
    const helper = { CharacterID: 'InventoryAllow', _Appearance: [], get Appearance() { return this._Appearance; } };
    const replaceBase = vi.fn((C, items) => {
      C._Appearance = items.slice();
      return undefined;
    });
    invokeHook(env.hooks[REPLACE_APPEARANCE_TARGET].callback, replaceBase, [helper, [item]]);
    invokeHook(env.hooks[REPLACE_APPEARANCE_TARGET].callback, replaceBase, [helper, [item]]);
    expect(replaceBase).toHaveBeenCalledTimes(1);

    expect(module.getStats()).toEqual({
      hooks: { appearanceMap: true, inventorySort: true, replaceAppearance: true },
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
    });
    expect(module.getStats().appearance.estimatedBytes).toBeGreaterThan(0);
    expect(module.getStats().replaceAppearance.estimatedBytes).toBeGreaterThan(0);
    expect(env.errors).toEqual([]);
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

    expect(module.getStats()).toMatchObject({
      appearance: { size: 0, hits: 0, misses: 0, bypasses: 0 },
      inventorySort: { fastSorts: 0, delegated: 1 },
      replaceAppearance: { fastPathHits: 0, baseCalls: 1 },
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

    const before = module.getStats();
    expect(before.appearance).toMatchObject({ size: 1, hits: 1, misses: 1 });
    expect(before.replaceAppearance).toEqual({
      fastPathHits: 1,
      baseCalls: 1,
      estimatedBytes: expect.any(Number),
    });
    expect(before.replaceAppearance.estimatedBytes).toBeGreaterThan(0);

    module.clearCache();

    expect(module.getStats()).toEqual({
      ...before,
      appearance: { ...before.appearance, size: 0, estimatedBytes: 0 },
      replaceAppearance: { ...before.replaceAppearance, estimatedBytes: 0 },
    });
    expect(module.getStats().appearance.size).toBe(0);
    expect(module.getStats().hooks).toEqual({
      appearanceMap: true,
      inventorySort: true,
      replaceAppearance: true,
    });

    invokeHook(env.hooks[APPEARANCE_MAP_TARGET].callback, appearanceBase, [char]);
    expect(appearanceBase).toHaveBeenCalledTimes(2);
    invokeHook(env.hooks[REPLACE_APPEARANCE_TARGET].callback, replaceBase, [helper, [item]]);
    expect(replaceBase).toHaveBeenCalledTimes(2);
    expect(module.getStats().appearance).toMatchObject({ size: 1, hits: 1, misses: 2 });
    expect(module.getStats().replaceAppearance).toEqual({
      fastPathHits: 1,
      baseCalls: 2,
      estimatedBytes: 288,
    });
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

    expect(module.getStats().appearance.size).toBe(1);
    expect(module.getStats().inventorySort.fastSorts).toBe(1);
    expect(module.getStats().replaceAppearance.fastPathHits).toBe(1);

    module.dispose();
    expect(module.getStats()).toEqual(emptyStats());
    expect(() => module.dispose()).not.toThrow();
    expect(module.getStats()).toEqual(emptyStats());

    // Stale SDK callbacks (before the remover takes effect) delegate safely.
    const staleAppearance = vi.fn(() => new Map());
    const staleSort = vi.fn(() => 'base-sort');
    const staleReplace = vi.fn(() => 'base-replace');
    expect(invokeHook(env.hooks[APPEARANCE_MAP_TARGET].callback, staleAppearance, [char])).toBeInstanceOf(Map);
    expect(invokeHook(env.hooks[INVENTORY_SORT_TARGET].callback, staleSort, [])).toBe('base-sort');
    expect(invokeHook(env.hooks[REPLACE_APPEARANCE_TARGET].callback, staleReplace, [helper, [item]])).toBe('base-replace');
    expect(staleAppearance).toHaveBeenCalledTimes(1);
    expect(staleSort).toHaveBeenCalledTimes(1);
    expect(staleReplace).toHaveBeenCalledTimes(1);
    expect(module.getStats()).toEqual(emptyStats());
  });

  it('runs dispose cleanup callbacks without throwing and allows re-init', () => {
    const env1 = createFakeCtx(makeWin());
    const module = createMenuCacheModule();
    module.init(env1.ctx);
    expect(module.getStats().hooks).toEqual({
      appearanceMap: true,
      inventorySort: true,
      replaceAppearance: true,
    });

    expect(() => env1.disposeCallbacks.forEach((fn) => fn())).not.toThrow();
    expect(module.getStats()).toEqual(emptyStats());
    expect(() => env1.disposeCallbacks.forEach((fn) => fn())).not.toThrow();

    const env2 = createFakeCtx(makeWin());
    module.init(env2.ctx);
    expect(module.getStats().hooks).toEqual({
      appearanceMap: true,
      inventorySort: true,
      replaceAppearance: true,
    });

    // An old cleanup must not disturb the new initialisation.
    env1.disposeCallbacks.forEach((fn) => fn());
    expect(module.getStats().hooks).toEqual({
      appearanceMap: true,
      inventorySort: true,
      replaceAppearance: true,
    });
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
      hooks: { appearanceMap: true, inventorySort: true, replaceAppearance: true },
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

  it('registers appearance and helper caches with ctx.caches and reports cleanup', () => {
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

    expect(caches.register).toHaveBeenCalledTimes(2);
    expect([...definitions.keys()].sort()).toEqual([
      'menu-cache.appearance',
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

    const char = makeChar();
    const appearanceBase = vi.fn(() => new Map([['Cloth', [{ Name: 'Shirt' }]]]));
    invokeHook(env.hooks[APPEARANCE_MAP_TARGET].callback, appearanceBase, [char]);
    const helper = { CharacterID: 'InventoryAllow', _Appearance: [], get Appearance() { return this._Appearance; } };
    const item = { Asset: win.Asset[0], Property: {}, Color: ['#fff'], Difficulty: 0 };
    const replaceBase = vi.fn((C, items) => {
      C._Appearance = items.slice();
    });
    invokeHook(env.hooks[REPLACE_APPEARANCE_TARGET].callback, replaceBase, [helper, [item]]);

    const appearanceDefinition = definitions.get('menu-cache.appearance');
    const replaceDefinition = definitions.get('menu-cache.replaceAppearance');
    expect(appearanceDefinition.getStats()).toMatchObject({ entries: 1, misses: 1 });
    expect(appearanceDefinition.getStats().bytes).toBeGreaterThan(0);
    expect(replaceDefinition.getStats()).toMatchObject({ entries: 1, misses: 1 });
    expect(replaceDefinition.getStats().bytes).toBeGreaterThan(0);

    module.clearCache();
    expect(appearanceDefinition.getStats()).toMatchObject({ bytes: 0, entries: 0 });
    expect(replaceDefinition.getStats()).toMatchObject({ bytes: 0, entries: 0 });
    expect(module.getStats().appearance.estimatedBytes).toBe(0);
    expect(module.getStats().replaceAppearance.estimatedBytes).toBe(0);

    module.dispose();
    for (const handle of handles) {
      expect(handle.unregister).toHaveBeenCalledTimes(1);
    }
    expect(module.getStats().appearance.estimatedBytes).toBe(0);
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
    expect(caches.register).toHaveBeenCalledTimes(2);
    expect(module.getStats().hooks).toEqual({
      appearanceMap: true,
      inventorySort: true,
      replaceAppearance: true,
    });

    const char = makeChar();
    const base = vi.fn(() => new Map([['Cloth', [{ Name: 'Shirt' }]]]));
    invokeHook(env.hooks[APPEARANCE_MAP_TARGET].callback, base, [char]);
    invokeHook(env.hooks[APPEARANCE_MAP_TARGET].callback, base, [char]);
    expect(base).toHaveBeenCalledTimes(1);
    expect(module.getStats().appearance).toMatchObject({ hits: 1, misses: 1 });
    expect(module.getStats().appearance.estimatedBytes).toBeGreaterThan(0);
  });

  it('passes ctx.compat to all three controllers and delegates when not exclusive', () => {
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

    const queried = compat.isTargetExclusive.mock.calls.map(([target]) => target);
    expect(queried.sort()).toEqual(
      [
        APPEARANCE_MAP_TARGET,
        APPEARANCE_MAP_TARGET,
        INVENTORY_SORT_TARGET,
        REPLACE_APPEARANCE_TARGET,
        REPLACE_APPEARANCE_TARGET,
      ].sort(),
    );
    expect(module.getStats()).toEqual({
      hooks: { appearanceMap: true, inventorySort: true, replaceAppearance: true },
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
      replaceAppearance: { fastPathHits: 0, baseCalls: 2, estimatedBytes: expect.any(Number) },
    });
    expect(module.getStats().replaceAppearance.estimatedBytes).toBeGreaterThan(0);
    expect(env.errors).toEqual([]);
  });
});
