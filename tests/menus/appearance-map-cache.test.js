import { describe, expect, it, vi } from 'vitest';
import { BCO_LIMITS } from '../../src/shared/constants.js';
import {
  APPEARANCE_MAP_TARGET,
  createAppearanceMapCache,
} from '../../src/optimisations/menus/index.js';
import { invokeHook } from './fake-ctx.js';

function makeWin(overrides = {}) {
  return {
    Asset: [{ Name: 'Shirt' }, { Name: 'Skirt' }],
    CurrentModule: 'Character',
    CurrentScreen: 'Appearance',
    ChatSearchGetSpace: vi.fn(() => 'X'),
    ServerPlayerIsInChatRoom: vi.fn(() => false),
    ...overrides,
  };
}

function makeChar(overrides = {}) {
  return {
    AssetFamily: 'Female3DCG',
    Inventory: [
      { Group: 'Cloth', Name: 'Shirt' },
      { Group: 'Cloth', Name: 'Skirt' },
    ],
    ...overrides,
  };
}

describe('appearance map cache', () => {
  it('uses the contract target and default bound', () => {
    expect(APPEARANCE_MAP_TARGET).toBe('AssetGetAllAppearanceForCharacter');
    const cache = createAppearanceMapCache({ win: makeWin() });
    expect(cache.getStats()).toEqual({
      size: 0,
      limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
      hits: 0,
      misses: 0,
      evictions: 0,
      bypasses: 0,
      estimatedBytes: 0,
    });
  });

  it('returns the base result unchanged on a miss and serves fresh copies on hits', () => {
    const win = makeWin();
    const assetA = { Name: 'Shirt' };
    const assetB = { Name: 'Skirt' };
    const baseResult = new Map([
      ['Cloth', [assetA, assetB]],
      ['Empty', []],
    ]);
    const thisArg = { marker: 'this' };
    const base = vi.fn(function baseAppearanceMap(char) {
      expect(this).toBe(thisArg);
      expect(char).toBe(charArg);
      return baseResult;
    });
    const charArg = makeChar();
    const cache = createAppearanceMapCache({ win });
    const args = [charArg];

    const first = invokeHook(cache.hook, base, args, thisArg);

    expect(first).toBe(baseResult);
    expect(base).toHaveBeenCalledTimes(1);
    expect(base.mock.instances[0]).toBe(thisArg);
    expect(base.mock.calls[0][0]).toBe(charArg);
    expect(args[0]).toBe(charArg);
    expect(cache.getStats()).toEqual({
      size: 1,
      limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
      hits: 0,
      misses: 1,
      evictions: 0,
      bypasses: 0,
      estimatedBytes: 284,
    });

    // Mutating the base result must not poison the cached copy.
    baseResult.get('Cloth').push({ Name: 'Injected' });
    baseResult.set('Cloth', []);
    baseResult.set('Extra', []);

    const second = invokeHook(cache.hook, base, args, thisArg);

    expect(base).toHaveBeenCalledTimes(1);
    expect(second).not.toBe(baseResult);
    expect(second).toBeInstanceOf(Map);
    expect([...second.keys()]).toEqual(['Cloth', 'Empty']);
    expect(second.get('Cloth')).toEqual([assetA, assetB]);
    expect(second.get('Cloth')).not.toBe(baseResult.get('Cloth'));
    expect(second.get('Cloth')[0]).toBe(assetA);
    expect(second.get('Cloth')[1]).toBe(assetB);
    expect(second.get('Empty')).toEqual([]);

    // Mutating a hit copy must not poison the cache either.
    second.get('Cloth').push({ Name: 'HitInjected' });
    second.set('Empty', ['changed']);
    second.delete('Cloth');

    const third = invokeHook(cache.hook, base, args, thisArg);
    expect(base).toHaveBeenCalledTimes(1);
    expect(third).not.toBe(second);
    expect([...third.keys()]).toEqual(['Cloth', 'Empty']);
    expect(third.get('Cloth')).toEqual([assetA, assetB]);
    expect(third.get('Empty')).toEqual([]);
    expect(cache.getStats()).toEqual({
      size: 1,
      limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
      hits: 2,
      misses: 1,
      evictions: 0,
      bypasses: 0,
      estimatedBytes: 284,
    });
  });

  it('counts a miss but does not cache non-Map base results', () => {
    const win = makeWin();
    const base = vi.fn(() => ({ not: 'a-map' }));
    const cache = createAppearanceMapCache({ win });
    const args = [makeChar()];

    const first = invokeHook(cache.hook, base, args);
    const second = invokeHook(cache.hook, base, args);

    expect(first).toEqual({ not: 'a-map' });
    expect(second).toEqual({ not: 'a-map' });
    expect(base).toHaveBeenCalledTimes(2);
    expect(cache.getStats()).toEqual({
      size: 0,
      limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
      hits: 0,
      misses: 2,
      evictions: 0,
      bypasses: 0,
      estimatedBytes: 0,
    });
  });

  it.each([
    ['AssetFamily', (win, char) => { char.AssetFamily = 'Male3DCG'; }],
    ['CurrentModule', (win) => { win.CurrentModule = 'Online'; }],
    ['CurrentScreen', (win) => { win.CurrentScreen = 'Wardrobe'; }],
    ['ChatSearchGetSpace', (win) => { win.ChatSearchGetSpace = vi.fn(() => 'Asylum'); }],
    ['ServerPlayerIsInChatRoom', (win) => { win.ServerPlayerIsInChatRoom = vi.fn(() => true); }],
    ['Asset.length', (win) => { win.Asset = win.Asset.concat([{ Name: 'NewAsset' }]); }],
  ])('invalidates the cache when %s changes', (_name, mutate) => {
    const win = makeWin();
    const char = makeChar();
    const cache = createAppearanceMapCache({ win });
    const base = vi.fn(() => new Map([['Cloth', [{ Name: 'Shirt' }]]]));
    const args = [char];

    invokeHook(cache.hook, base, args);
    invokeHook(cache.hook, base, args);
    expect(base).toHaveBeenCalledTimes(1);

    mutate(win, char);
    const changed = invokeHook(cache.hook, base, args);
    expect(base).toHaveBeenCalledTimes(2);
    expect(changed).toBeInstanceOf(Map);

    // The new state is cached under its own key.
    invokeHook(cache.hook, base, args);
    expect(base).toHaveBeenCalledTimes(2);
    expect(cache.getStats()).toMatchObject({ size: 2, hits: 2, misses: 2, evictions: 0, bypasses: 0 });
  });

  it.each([
    ['added item', (char) => { char.Inventory.push({ Group: 'Cloth', Name: 'New' }); }],
    ['removed item', (char) => { char.Inventory.pop(); }],
    ['changed item Name', (char) => { char.Inventory[0].Name = 'OtherShirt'; }],
    ['changed item Group', (char) => { char.Inventory[0].Group = 'OtherGroup'; }],
    ['reordered items', (char) => { char.Inventory.reverse(); }],
  ])('invalidates the cache when inventory changes (%s)', (_name, mutate) => {
    const win = makeWin();
    const char = makeChar();
    const cache = createAppearanceMapCache({ win });
    const base = vi.fn(() => new Map([['Cloth', [{ Name: 'Shirt' }]]]));
    const args = [char];

    invokeHook(cache.hook, base, args);
    invokeHook(cache.hook, base, args);
    expect(base).toHaveBeenCalledTimes(1);

    mutate(char);
    invokeHook(cache.hook, base, args);
    expect(base).toHaveBeenCalledTimes(2);

    invokeHook(cache.hook, base, args);
    expect(base).toHaveBeenCalledTimes(2);
    expect(cache.getStats()).toMatchObject({ hits: 2, misses: 2, bypasses: 0 });
  });

  it('keeps the cache bounded with LRU eviction', () => {
    const win = makeWin();
    const cache = createAppearanceMapCache({ win, limit: 4 });
    const char = makeChar();
    let call = 0;
    const base = vi.fn(() => new Map([['Cloth', [{ Call: ++call }]]]));
    const args = [char];

    for (let i = 0; i < 4; i++) {
      win.CurrentScreen = `Screen${i}`;
      invokeHook(cache.hook, base, args);
    }
    expect(base).toHaveBeenCalledTimes(4);
    expect(cache.getStats()).toMatchObject({ size: 4, misses: 4, evictions: 0 });

    // Touch the oldest entry: Screen0 becomes the newest (LRU).
    win.CurrentScreen = 'Screen0';
    const screen0Hit = invokeHook(cache.hook, base, args);
    expect(screen0Hit.get('Cloth')[0].Call).toBe(1);
    expect(base).toHaveBeenCalledTimes(4);
    expect(cache.getStats().hits).toBe(1);

    // Adding a fifth entry evicts the least recently used one (Screen1).
    win.CurrentScreen = 'Screen4';
    invokeHook(cache.hook, base, args);
    expect(base).toHaveBeenCalledTimes(5);
    expect(cache.getStats()).toMatchObject({ size: 4, evictions: 1, limit: 4 });

    // Screen0 survived; Screen1 was evicted.
    win.CurrentScreen = 'Screen0';
    const screen0Again = invokeHook(cache.hook, base, args);
    expect(screen0Again.get('Cloth')[0].Call).toBe(1);
    expect(base).toHaveBeenCalledTimes(5);

    win.CurrentScreen = 'Screen1';
    invokeHook(cache.hook, base, args);
    expect(base).toHaveBeenCalledTimes(6);
    expect(cache.getStats()).toMatchObject({ size: 4, evictions: 2, misses: 6, hits: 2 });
  });

  it('honours a custom limit and normalises invalid limits', () => {
    const win = makeWin();
    const cache = createAppearanceMapCache({ win, limit: 2 });
    let call = 0;
    const base = vi.fn(() => new Map([['Cloth', [{ Call: ++call }]]]));
    const char = makeChar();
    const args = [char];

    for (let i = 0; i < 3; i++) {
      win.CurrentScreen = `S${i}`;
      invokeHook(cache.hook, base, args);
    }
    expect(cache.getStats()).toEqual({
      size: 2,
      limit: 2,
      hits: 0,
      misses: 3,
      evictions: 1,
      bypasses: 0,
      estimatedBytes: expect.any(Number),
    });
    expect(cache.getStats().estimatedBytes).toBeGreaterThan(0);

    for (const [input, expected] of [
      [0, BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES],
      [-3, BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES],
      [Number.NaN, BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES],
      [1.9, 1],
      [Number.POSITIVE_INFINITY, BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES],
    ]) {
      const controller = createAppearanceMapCache({ win, limit: input });
      expect(controller.getStats().limit).toBe(expected);
    }
  });

  it.each([
    ['null char', (win) => ({ args: [null] })],
    ['primitive char', (win) => ({ args: [42] })],
    ['Asset is not an array', (win) => { win.Asset = { length: 2 }; return { args: [makeChar()] }; }],
    ['AssetFamily is not a string', (win) => ({ args: [makeChar({ AssetFamily: 7 })] })],
    ['Inventory is not an array', (win) => ({ args: [makeChar({ Inventory: {} })] })],
    ['CurrentModule is not a string', (win) => { win.CurrentModule = null; return { args: [makeChar()] }; }],
    ['CurrentScreen is not a string', (win) => { win.CurrentScreen = 9; return { args: [makeChar()] }; }],
    ['ChatSearchGetSpace missing', (win) => { delete win.ChatSearchGetSpace; return { args: [makeChar()] }; }],
    ['ServerPlayerIsInChatRoom missing', (win) => { delete win.ServerPlayerIsInChatRoom; return { args: [makeChar()] }; }],
    ['ChatSearchGetSpace throws', (win) => { win.ChatSearchGetSpace = () => { throw new Error('space'); }; return { args: [makeChar()] }; }],
    ['ServerPlayerIsInChatRoom throws', (win) => { win.ServerPlayerIsInChatRoom = () => { throw new Error('room'); }; return { args: [makeChar()] }; }],
    ['inventory item null', (win) => ({ args: [makeChar({ Inventory: [null] })] })],
    ['inventory item primitive', (win) => ({ args: [makeChar({ Inventory: ['x'] })] })],
    ['inventory item missing Name', (win) => ({ args: [makeChar({ Inventory: [{ Group: 'Cloth' }] })] })],
    ['inventory item missing Group', (win) => ({ args: [makeChar({ Inventory: [{ Name: 'Shirt' }] })] })],
    ['inventory item non-string Name', (win) => ({ args: [makeChar({ Inventory: [{ Group: 'Cloth', Name: 3 }] })] })],
  ])('bypasses the cache safely: %s', (_name, setup) => {
    const win = makeWin();
    const { args } = setup(win);
    const cache = createAppearanceMapCache({ win });
    const expected = new Map([['Cloth', [{ Name: 'Shirt' }]]]);
    const base = vi.fn(() => expected);

    const first = invokeHook(cache.hook, base, args);
    const second = invokeHook(cache.hook, base, args);

    expect(first).toBe(expected);
    expect(second).toBe(expected);
    expect(base).toHaveBeenCalledTimes(2);
    expect(cache.getStats()).toEqual({
      size: 0,
      limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
      hits: 0,
      misses: 0,
      evictions: 0,
      bypasses: 2,
      estimatedBytes: 0,
    });
  });

  it('never serves a stale hit after the cached inventory becomes malformed', () => {
    const win = makeWin();
    const char = makeChar();
    const cache = createAppearanceMapCache({ win });
    const expected = new Map([['Cloth', [{ Name: 'Shirt' }]]]);
    const base = vi.fn(() => expected);
    const args = [char];

    invokeHook(cache.hook, base, args);
    expect(invokeHook(cache.hook, base, args)).not.toBe(expected);
    expect(base).toHaveBeenCalledTimes(1);

    // The cached entry has the same header/length, but the hit validation
    // must reject malformed items and delegate to the base without a hit.
    char.Inventory[1] = { Group: 'Cloth' };
    expect(invokeHook(cache.hook, base, args)).toBe(expected);
    expect(base).toHaveBeenCalledTimes(2);
    expect(cache.getStats()).toMatchObject({ hits: 1, misses: 1, bypasses: 1 });

    char.Inventory[1] = null;
    expect(invokeHook(cache.hook, base, args)).toBe(expected);
    expect(base).toHaveBeenCalledTimes(3);
    expect(cache.getStats()).toMatchObject({ hits: 1, misses: 1, bypasses: 2 });
  });

  it('bypasses when window getters throw', () => {
    const win = {};
    Object.defineProperty(win, 'Asset', {
      configurable: true,
      get() {
        throw new Error('asset read failed');
      },
    });
    const cache = createAppearanceMapCache({ win });
    const base = vi.fn(() => new Map());
    const args = [makeChar()];

    expect(() => invokeHook(cache.hook, base, args)).not.toThrow();
    expect(base).toHaveBeenCalledTimes(1);
    expect(cache.getStats()).toMatchObject({ bypasses: 1, size: 0, hits: 0, misses: 0 });
  });

  it('bypasses when no window is available', () => {
    const cache = createAppearanceMapCache({ win: null });
    const base = vi.fn(() => new Map());
    const args = [makeChar()];

    invokeHook(cache.hook, base, args);
    invokeHook(cache.hook, base, args);

    expect(base).toHaveBeenCalledTimes(2);
    expect(cache.getStats()).toEqual({
      size: 0,
      limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
      hits: 0,
      misses: 0,
      evictions: 0,
      bypasses: 2,
      estimatedBytes: 0,
    });
  });

  it('propagates base errors unchanged and does not cache the failed call', () => {
    const win = makeWin();
    const cache = createAppearanceMapCache({ win });
    const boom = new Error('base failed');
    let shouldThrow = true;
    const base = vi.fn(() => {
      if (shouldThrow) throw boom;
      return new Map([['Cloth', [{ Name: 'Shirt' }]]]);
    });
    const args = [makeChar()];

    expect(() => invokeHook(cache.hook, base, args)).toThrow(boom);
    expect(() => invokeHook(cache.hook, base, args)).toThrow(boom);
    expect(cache.getStats()).toEqual({
      size: 0,
      limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
      hits: 0,
      misses: 0,
      evictions: 0,
      bypasses: 0,
      estimatedBytes: 0,
    });

    shouldThrow = false;
    const ok = invokeHook(cache.hook, base, args);
    expect(ok).toBeInstanceOf(Map);
    invokeHook(cache.hook, base, args);

    expect(base).toHaveBeenCalledTimes(3);
    expect(cache.getStats()).toMatchObject({ size: 1, hits: 1, misses: 1, bypasses: 0 });
  });

  it('clear drops entries but keeps counters and hook behaviour', () => {
    const win = makeWin();
    const cache = createAppearanceMapCache({ win });
    const base = vi.fn(() => new Map([['Cloth', [{ Name: 'Shirt' }]]]));
    const args = [makeChar()];

    invokeHook(cache.hook, base, args);
    invokeHook(cache.hook, base, args);
    expect(cache.getStats()).toMatchObject({ size: 1, hits: 1, misses: 1 });
    expect(cache.getStats().estimatedBytes).toBeGreaterThan(0);

    cache.clear();
    expect(cache.getStats()).toMatchObject({ size: 0, hits: 1, misses: 1, estimatedBytes: 0 });

    invokeHook(cache.hook, base, args);
    expect(base).toHaveBeenCalledTimes(2);
    expect(cache.getStats()).toMatchObject({ size: 1, hits: 1, misses: 2 });
  });

  it('dispose clears entries, resets stats and delegates late calls to base', () => {
    const win = makeWin();
    const cache = createAppearanceMapCache({ win });
    const base = vi.fn(() => new Map([['Cloth', [{ Name: 'Shirt' }]]]));
    const args = [makeChar()];

    invokeHook(cache.hook, base, args);
    invokeHook(cache.hook, base, args);
    expect(cache.getStats()).toMatchObject({ size: 1, hits: 1, misses: 1 });

    cache.dispose();
    expect(cache.getStats()).toEqual({
      size: 0,
      limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
      hits: 0,
      misses: 0,
      evictions: 0,
      bypasses: 0,
      estimatedBytes: 0,
    });

    // Late calls after dispose always delegate and never touch stats.
    const late1 = invokeHook(cache.hook, base, args);
    const late2 = invokeHook(cache.hook, base, args);
    expect(late1).toBeInstanceOf(Map);
    expect(late2).toBeInstanceOf(Map);
    expect(base).toHaveBeenCalledTimes(3);
    expect(cache.getStats()).toEqual({
      size: 0,
      limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
      hits: 0,
      misses: 0,
      evictions: 0,
      bypasses: 0,
      estimatedBytes: 0,
    });

    expect(() => cache.dispose()).not.toThrow();
  });

  it('treats a replaced Asset table of equal length as a miss, never a stale hit', () => {
    const oldAsset = { Name: 'Shirt' };
    const newAsset = { Name: 'Shirt' };
    const win = makeWin({ Asset: [oldAsset, { Name: 'Skirt' }] });
    const base = vi.fn(() => new Map([['Cloth', [win.Asset[0]]]]));
    const cache = createAppearanceMapCache({ win });
    const args = [makeChar()];

    const first = invokeHook(cache.hook, base, args);
    expect(base).toHaveBeenCalledTimes(1);
    expect(first.get('Cloth')[0]).toBe(oldAsset);

    // R135 AssetLoadAll can reassign Asset = []; an equal-length replacement
    // table must invalidate the previous cache entry.
    win.Asset = [newAsset, { Name: 'Skirt' }];
    const second = invokeHook(cache.hook, base, args);
    expect(base).toHaveBeenCalledTimes(2);
    expect(second.get('Cloth')[0]).toBe(newAsset);
    expect(cache.getStats()).toMatchObject({ size: 1, hits: 0, misses: 2, evictions: 0 });

    // The entry for the new table is reused and the old entry was replaced.
    const third = invokeHook(cache.hook, base, args);
    expect(base).toHaveBeenCalledTimes(2);
    expect(third.get('Cloth')[0]).toBe(newAsset);
    expect(cache.getStats()).toMatchObject({ size: 1, hits: 1, misses: 2, evictions: 0 });
  });

  it('tracks estimated bytes across store, replacement, eviction and clear', () => {
    const win = makeWin();
    const char = makeChar({ Inventory: [{ Group: 'Cloth', Name: 'Shirt' }] });
    let result = new Map([['Cloth', [{ Name: 'Shirt' }]]]);
    const base = vi.fn(() => result);
    const cache = createAppearanceMapCache({ win, limit: 2 });
    const args = [char];

    // key length 50, map size 1, one reference: 50*2 + 96 + 24 + 8 = 228.
    invokeHook(cache.hook, base, args);
    expect(cache.getStats()).toMatchObject({ size: 1, estimatedBytes: 228 });

    // A hit does not change the estimate.
    invokeHook(cache.hook, base, args);
    expect(cache.getStats()).toMatchObject({ size: 1, estimatedBytes: 228, hits: 1 });

    // Replacing the table stores the same key again: the old entry is removed,
    // so bytes are not double counted (map size 2, two references = 260).
    result = new Map([
      ['Cloth', [{ Name: 'Shirt' }, { Name: 'Skirt' }]],
      ['Empty', []],
    ]);
    win.Asset = win.Asset.slice();
    invokeHook(cache.hook, base, args);
    expect(cache.getStats()).toMatchObject({ size: 1, evictions: 0, misses: 2, estimatedBytes: 260 });

    // Two screens with a one-group/one-reference result: key length 47 -> 222 bytes each.
    result = new Map([['Cloth', [{ Name: 'Shirt' }]]]);
    cache.clear();
    expect(cache.getStats().estimatedBytes).toBe(0);
    win.CurrentScreen = 'Screen1';
    invokeHook(cache.hook, base, args);
    win.CurrentScreen = 'Screen2';
    invokeHook(cache.hook, base, args);
    expect(cache.getStats()).toMatchObject({ size: 2, estimatedBytes: 444, evictions: 0 });

    // Adding a third entry evicts the oldest and subtracts its estimate.
    win.CurrentScreen = 'Screen3';
    invokeHook(cache.hook, base, args);
    expect(cache.getStats()).toMatchObject({ size: 2, estimatedBytes: 444, evictions: 1 });

    cache.clear();
    expect(cache.getStats()).toMatchObject({ size: 0, estimatedBytes: 0, evictions: 1 });
    cache.dispose();
    expect(cache.getStats().estimatedBytes).toBe(0);
  });

  it('registers with an optional cache manager and reports lifecycle changes', () => {
    const win = makeWin();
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
    const cache = createAppearanceMapCache({ win, cacheManager: manager });

    expect(manager.register).toHaveBeenCalledTimes(1);
    expect(definitions[0]).toMatchObject({
      id: 'menu-cache.appearance',
      category: 'appearance',
      priority: 3,
      scope: 'room',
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

    const base = vi.fn(() => new Map([['Cloth', [{ Name: 'Shirt' }]]]));
    const args = [makeChar()];
    invokeHook(cache.hook, base, args);
    expect(handles[0].report).toHaveBeenLastCalledWith(252, 1);
    expect(definitions[0].getStats()).toMatchObject({ bytes: 252, entries: 1, misses: 1 });

    cache.clear();
    expect(handles[0].report).toHaveBeenLastCalledWith(0, 0);
    expect(definitions[0].getStats()).toMatchObject({ bytes: 0, entries: 0 });

    invokeHook(cache.hook, base, args);
    definitions[0].trimTo(0);
    expect(cache.getStats()).toMatchObject({ size: 0, estimatedBytes: 0, misses: 2 });
    expect(handles[0].report).toHaveBeenLastCalledWith(0, 0);

    invokeHook(cache.hook, base, args);
    definitions[0].clear();
    expect(cache.getStats()).toMatchObject({ size: 0, estimatedBytes: 0 });

    cache.dispose();
    expect(handles[0].unregister).toHaveBeenCalledTimes(1);
    expect(cache.getStats().estimatedBytes).toBe(0);
  });

  it('tolerates a missing, null-returning or throwing cache manager', () => {
    for (const cacheManager of [null, {}, { register: () => null }]) {
      const cache = createAppearanceMapCache({ win: makeWin(), cacheManager });
      const base = vi.fn(() => new Map([['Cloth', [{ Name: 'Shirt' }]]]));
      const args = [makeChar()];
      invokeHook(cache.hook, base, args);
      invokeHook(cache.hook, base, args);
      expect(cache.getStats()).toMatchObject({ size: 1, hits: 1, misses: 1 });
      expect(() => cache.dispose()).not.toThrow();
    }

    const broken = createAppearanceMapCache({
      win: makeWin(),
      cacheManager: {
        register: () => {
          throw new Error('manager unavailable');
        },
      },
    });
    const base = vi.fn(() => new Map([['Cloth', [{ Name: 'Shirt' }]]]));
    expect(() => invokeHook(broken.hook, base, [makeChar()])).not.toThrow();
    expect(broken.getStats().size).toBe(1);

    let reportCalls = 0;
    const throwingHandle = createAppearanceMapCache({
      win: makeWin(),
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
    const throwingBase = vi.fn(() => new Map([['Cloth', [{ Name: 'Shirt' }]]]));
    expect(() => invokeHook(throwingHandle.hook, throwingBase, [makeChar()])).not.toThrow();
    expect(reportCalls).toBeGreaterThan(0);
    expect(throwingHandle.getStats().size).toBe(1);
    expect(() => throwingHandle.dispose()).not.toThrow();
  });
});

describe('appearance map cache addon compatibility gate', () => {
  it('delegates every call and skips cache work when compat reports external hooks', () => {
    const win = makeWin();
    const char = makeChar();
    const compat = { isTargetExclusive: vi.fn(() => false) };
    const cache = createAppearanceMapCache({ win, compat });
    const map = new Map([['Cloth', [{ Name: 'Shirt' }]]]);
    const thisArg = { marker: 'gate-this' };
    const base = vi.fn(function baseAppearanceMap(arg) {
      expect(this).toBe(thisArg);
      expect(arg).toBe(char);
      return map;
    });
    const args = [char];

    expect(invokeHook(cache.hook, base, args, thisArg)).toBe(map);
    expect(invokeHook(cache.hook, base, args, thisArg)).toBe(map);

    expect(base).toHaveBeenCalledTimes(2);
    expect(base.mock.instances[0]).toBe(thisArg);
    expect(compat.isTargetExclusive).toHaveBeenCalledTimes(2);
    expect(compat.isTargetExclusive).toHaveBeenCalledWith(APPEARANCE_MAP_TARGET);
    // The key helpers are not called when the gate already delegates.
    expect(win.ChatSearchGetSpace).not.toHaveBeenCalled();
    expect(win.ServerPlayerIsInChatRoom).not.toHaveBeenCalled();
    expect(cache.getStats()).toEqual({
      size: 0,
      limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
      hits: 0,
      misses: 0,
      evictions: 0,
      bypasses: 2,
      estimatedBytes: 0,
    });
  });

  it('caches normally when compat reports the target is exclusive', () => {
    const win = makeWin();
    const char = makeChar();
    const compat = { isTargetExclusive: vi.fn(() => true) };
    const cache = createAppearanceMapCache({ win, compat });
    const map = new Map([['Cloth', [{ Name: 'Shirt' }]]]);
    const base = vi.fn(() => map);
    const args = [char];

    invokeHook(cache.hook, base, args);
    const hit = invokeHook(cache.hook, base, args);

    expect(base).toHaveBeenCalledTimes(1);
    expect(hit).toEqual(map);
    expect(hit).not.toBe(map);
    expect(compat.isTargetExclusive).toHaveBeenCalledWith(APPEARANCE_MAP_TARGET);
    expect(cache.getStats()).toMatchObject({ size: 1, hits: 1, misses: 1, bypasses: 0 });
  });

  it('delegates conservatively when the compat check throws and base errors propagate', () => {
    const win = makeWin();
    const char = makeChar();
    const compat = {
      isTargetExclusive() {
        throw new Error('compat unavailable');
      },
    };
    const cache = createAppearanceMapCache({ win, compat });
    const boom = new Error('base failed');
    const base = vi.fn(() => {
      throw boom;
    });

    expect(() => invokeHook(cache.hook, base, [char])).toThrow(boom);
    expect(base).toHaveBeenCalledTimes(1);
    expect(cache.getStats()).toMatchObject({ size: 0, hits: 0, misses: 0, bypasses: 1 });
  });
});
