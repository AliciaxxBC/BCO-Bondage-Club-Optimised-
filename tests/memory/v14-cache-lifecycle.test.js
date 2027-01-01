/**
 * Independent v1.4 cache-manager and warm-cache lifecycle tests.
 *
 * Exercises the real `menu-cache`, `rendering-text` and `warmup` modules
 * together with the central cache-budget manager using a fake ctx/window and no
 * `src/core` imports. These are synthetic unit simulations, not live-game
 * measurements.
 */
import { describe, it, expect, vi } from 'vitest';

import {
  CACHE_CATEGORIES,
  CACHE_PRIORITIES,
  createCacheManager,
} from '../../src/shared/cache-manager.js';
import { BCO_LIMITS } from '../../src/shared/constants.js';
import { createMenuCacheModule } from '../../src/optimisations/menus/index.js';
import { createRenderingTextModule } from '../../src/optimisations/rendering/index.js';
import { createWarmupModule } from '../../src/optimisations/warmup/index.js';

function createImageCacheMock() {
  const stats = { gets: [], getsByUrl: Object.create(null), loads: [], deletes: [] };
  const makeEntry = (url) => ({
    url,
    state: 'uncached',
    data: null,
    isLoaded() {
      return this.state === 'loaded';
    },
    isLoading() {
      return this.state === 'loading';
    },
    isFailing() {
      return this.state === 'failed';
    },
    isDoneLoading() {
      return this.state === 'loaded' || this.state === 'failed';
    },
    unload() {
      this.state = 'uncached';
      this.data = null;
    },
  });
  const cache = {
    name: 'draw',
    cache: new Map(),
    has(url) {
      return this.cache.has(url);
    },
    get(url) {
      const key = String(url);
      stats.gets.push(key);
      stats.getsByUrl[key] = (stats.getsByUrl[key] || 0) + 1;
      let entry = this.cache.get(key);
      if (!entry) {
        entry = makeEntry(key);
        this.cache.set(key, entry);
      }
      if (entry.state === 'uncached') {
        stats.loads.push(key);
        // Simulated synchronous decode completion (R135 async, same end state).
        entry.data = { width: 225, height: 275 };
        entry.state = 'loaded';
      }
      return entry;
    },
    delete(url) {
      stats.deletes.push(String(url));
      this.cache.delete(String(url));
    },
    clear() {
      this.cache.clear();
    },
    totalImages() {
      return this.cache.size;
    },
  };
  return { cache, stats };
}

function createFakeWindow() {
  const image = createImageCacheMock();
  const idleQueue = new Map();
  let nextIdleId = 1;
  let nextTimerId = 10;
  const timers = new Map();
  const hidden = new Set();

  const groups = [
    { Name: 'Hair', Family: 'Female3DCG', AllowNone: false, Asset: [], IsAppearance: () => true },
    { Name: 'Cloth', Family: 'Female3DCG', AllowNone: true, Asset: [], IsAppearance: () => true },
  ];
  const assets = [];
  const addAsset = (group, name) => {
    const asset = {
      Name: name,
      Description: name,
      Group: group,
      Family: 'Female3DCG',
      DynamicGroupName: group.Name,
      DynamicPreviewImage: () => '',
      DefaultColor: ['#fff'],
      Difficulty: 0,
    };
    group.Asset.push(asset);
    assets.push(asset);
    return asset;
  };
  addAsset(groups[0], 'HairDefault');
  addAsset(groups[1], 'ClothA');
  addAsset(groups[1], 'ClothB');
  addAsset(groups[1], 'ClothC');

  const win = {
    Asset: assets,
    AssetGroup: groups,
    CurrentModule: 'Character',
    CurrentScreen: 'Appearance',
    ScreenIsLoading: false,
    DialogInventory: [],
    PoseRecord: {
      BaseLower: { Name: 'BaseLower', Category: 'BodyLower' },
      BaseUpper: { Name: 'BaseUpper', Category: 'BodyUpper' },
    },
    PoseFemale3DCG: [
      { Name: 'BaseLower', Category: 'BodyLower' },
      { Name: 'BaseUpper', Category: 'BodyUpper' },
    ],
    DrawImageCache: image.cache,
    DrawGetImage(url) {
      const entry = win.DrawImageCache.get(url);
      return entry.isLoaded() ? entry.data : undefined;
    },
    MainCanvas: { font: '12px Arial' },
    __space: 'X',
    ChatRoomData: { Space: 'X' },
    ChatSearchGetSpace() {
      return win.__space;
    },
    ServerPlayerIsInChatRoom() {
      return false;
    },
    AssetGetPreviewPath(A) {
      return `Assets/${A.Group.Family}/${A.DynamicGroupName}/Preview`;
    },
    CharacterAppearanceItemIsHidden(Name, GroupName) {
      return hidden.has(`${GroupName}/${Name}`);
    },
    setTimeout(fn, delay) {
      const id = nextTimerId++;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    requestIdleCallback(callback, options) {
      const id = nextIdleId++;
      idleQueue.set(id, { callback, options });
      return id;
    },
    cancelIdleCallback(id) {
      idleQueue.delete(id);
    },
  };

  const flushIdle = (max = 2000) => {
    let steps = 0;
    while (idleQueue.size > 0 && steps < max) {
      const entries = Array.from(idleQueue.entries());
      idleQueue.clear();
      for (const [, entry] of entries) entry.callback({ didTimeout: false, timeRemaining: () => 50 });
      steps += 1;
      if (timers.size > 0) {
        const pendingTimers = Array.from(timers.entries());
        timers.clear();
        for (const [, timer] of pendingTimers) timer.fn();
      }
    }
    return steps;
  };

  return {
    win,
    image,
    idleQueue,
    flushIdle,
    hidden,
    addAsset,
    resetSpace(space) {
      win.__space = space;
    },
  };
}

function createCtx(win, caches, hooks, disposeCallbacks) {
  const errors = [];
  const diagnostics = {
    info: vi.fn(),
    warn: vi.fn(),
    event: vi.fn(),
    note: vi.fn(),
    counter: vi.fn(),
    error: vi.fn((message, error) => errors.push({ message, error })),
  };
  const ctx = {
    win,
    api: {},
    caches,
    hook: vi.fn((target, priority, callback) => {
      hooks[target] = { priority, callback };
      return true;
    }),
    onDispose: vi.fn((fn) => disposeCallbacks.push(fn)),
    diagnostics,
    now: () => Date.now(),
  };
  return { ctx, errors };
}

function invokeHook(callback, baseFn, args = [], thisArg = undefined) {
  const next = (nextArgs) => baseFn.apply(thisArg, nextArgs);
  return callback.call(thisArg, args, next);
}

function createHarness() {
  const fake = createFakeWindow();
  const caches = createCacheManager({ win: fake.win });
  const hooks = {};
  const disposeCallbacks = [];
  const menu = createMenuCacheModule();
  const rendering = createRenderingTextModule();
  const warmup = createWarmupModule();
  const errors = [];

  const initModule = (module) => {
    const env = createCtx(fake.win, caches, hooks, disposeCallbacks);
    module.init(env.ctx);
    errors.push(...env.errors);
  };
  initModule(menu);
  initModule(rendering);
  initModule(warmup);

  const fragmentBase = vi.fn((text) => [String(text)]);
  const wrapSizeBase = vi.fn(() => {});
  const appearanceBase = vi.fn(() => {
    const map = new Map();
    map.set('Cloth', [fake.win.Asset[1], fake.win.Asset[2]]);
    return map;
  });
  const replaceBase = vi.fn((C, items) => {
    C._Appearance = items.slice();
    return undefined;
  });
  const buildBase = vi.fn((C, group) => {
    void C;
    void group;
    fake.win.DialogInventory = fake.win.__nextItems || [];
    return undefined;
  });
  const effectBase = vi.fn((C) => {
    C._BlindLevel = undefined;
    C.Effect = ['Tape'];
    C.Attribute = ['Attached'];
    return undefined;
  });
  const poseBase = vi.fn((C) => {
    C.AllowedActivePoseMapping = { BodyLower: ['BaseLower'], BodyUpper: ['BaseUpper'] };
    C.PoseMapping = { BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' };
    return undefined;
  });

  const player = {
    AssetFamily: 'Female3DCG',
    Inventory: [{ Group: 'Cloth', Name: 'ClothA' }],
    Name: 'SimPlayer',
  };
  const helper = {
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
      this._Appearance = Array.isArray(value) ? value : [];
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

  return {
    ...fake,
    caches,
    hooks,
    disposeCallbacks,
    menu,
    rendering,
    warmup,
    errors,
    fragmentBase,
    wrapSizeBase,
    appearanceBase,
    replaceBase,
    buildBase,
    effectBase,
    poseBase,
    player,
    helper,
    callFragment(text, width = 100) {
      return invokeHook(hooks.fragmentText.callback, fragmentBase, [text, width]);
    },
    callWrapSize(text, width = 100, maxLine = 2) {
      return invokeHook(hooks.GetWrapTextSize.callback, wrapSizeBase, [text, width, maxLine]);
    },
    callAppearance(char = this.player) {
      return invokeHook(hooks.AssetGetAllAppearanceForCharacter.callback, appearanceBase, [char]);
    },
    callReplace(C, items) {
      return invokeHook(hooks.InventoryReplaceAppearance.callback, replaceBase, [C, items]);
    },
    callEffect(C = this.helper) {
      return invokeHook(hooks.CharacterLoadEffect.callback, effectBase, [C]);
    },
    callPose(C = this.helper) {
      return invokeHook(hooks.PoseRefresh.callback, poseBase, [C]);
    },
    callBuild(C, group, items) {
      this.win.__nextItems = items;
      return invokeHook(hooks.DialogInventoryBuild.callback, buildBase, [C, group]);
    },
    makeItems(prefix, count) {
      const items = [];
      for (let i = 0; i < count; i++) {
        const asset = {
          Name: `${prefix}${i}`,
          Group: { Name: 'Cloth', Family: 'Female3DCG' },
          DynamicGroupName: 'Cloth',
          DynamicPreviewImage: () => '',
        };
        items.push({ Asset: asset, Worn: false, SortOrder: `6${asset.Name}` });
      }
      return items;
    },
    disposeAll() {
      for (const module of [warmup, rendering, menu]) module.dispose();
      while (disposeCallbacks.length > 0) disposeCallbacks.pop()();
    },
  };
}

function cacheIsRegistered(caches, id) {
  const snap = caches.snapshot();
  for (const category of snap.categories) {
    if (category.caches.some((cache) => cache.id === id)) return true;
  }
  return false;
}

describe('v1.4 cache lifecycle - registration and bounded use of real modules', () => {
  it('registers all module caches once, reports bytes, and stays within bounds across repeated cycles', () => {
    const h = createHarness();
    const snap = h.caches.snapshot();
    const ids = snap.categories.flatMap((category) => category.caches.map((cache) => cache.id));
    expect(ids.sort()).toEqual(
      [
        'image-warm.images',
        'menu-cache.appearance',
        'menu-cache.helperDerived',
        'menu-cache.replaceAppearance',
        'rendering-text.wrap',
        'rendering-text.wrapSize',
      ].sort(),
    );
    expect(h.caches.size()).toBe(6);
    expect(h.caches.getBudgetBytes()).toBe(BCO_LIMITS.CACHE_BUDGET_BYTES);

    // Populate every cache at least once.
    h.callFragment('alpha beta gamma delta epsilon', 80);
    h.callWrapSize('alpha beta gamma delta epsilon', 80, 2);
    h.callAppearance();
    h.callReplace(
      h.helper,
      [{ Asset: h.win.Asset[1], Property: {}, Color: ['#fff'], Difficulty: 0 }],
    );
    h.callEffect(h.helper);
    h.callPose(h.helper);
    h.callBuild(h.player, { Name: 'Cloth' }, h.makeItems('Cycle0_', 4));
    h.flushIdle();

    const after = h.caches.snapshot();
    const wrap = after.categories.find((c) => c.id === 'text').caches.find((c) => c.id === 'rendering-text.wrap');
    const wrapStats = h.rendering.getStats();
    expect(wrap.bytes).toBe(wrapStats.cacheBytes);
    expect(wrapStats.cacheBytes).toBeGreaterThan(0);
    expect(wrap.entries).toBe(1);
    const appearance = after.categories
      .find((c) => c.id === 'appearance')
      .caches.find((c) => c.id === 'menu-cache.appearance');
    expect(appearance.bytes).toBe(h.menu.getStats().appearance.estimatedBytes);
    expect(appearance.bytes).toBeGreaterThan(0);
    const helperDerived = after.categories
      .find((c) => c.id === 'appearance')
      .caches.find((c) => c.id === 'menu-cache.helperDerived');
    expect(helperDerived.bytes).toBe(h.menu.getStats().helperDerived.estimatedBytes);
    expect(helperDerived.bytes).toBeGreaterThan(0);
    expect(helperDerived.entries).toBe(1);
    const images = after.categories
      .find((c) => c.id === 'images')
      .caches.find((c) => c.id === 'image-warm.images');
    expect(images.bytes).toBe(h.warmup.getStats().estimatedLoadedBytes);
    expect(images.bytes).toBe(4 * 225 * 275 * 4);
    expect(after.totalBytes).toBe(after.categories.reduce((sum, c) => sum + c.bytes, 0));
    expect(after.totalBytes).toBeLessThanOrEqual(after.budgetBytes);

    // Repeated appearance misses cycle through more than the 16-entry limit.
    for (let i = 0; i < 20; i++) {
      h.resetSpace(`Space${i}`);
      h.callAppearance();
      expect(h.menu.getStats().appearance.size).toBeLessThanOrEqual(
        BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
      );
    }
    expect(h.menu.getStats().appearance.size).toBe(BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES);
    expect(h.menu.getStats().appearance.evictions).toBeGreaterThanOrEqual(1);

    // Warm 20 builds x 27 preview URLs: tracking stops at IMAGE_WARM_MAX_ENTRIES.
    for (let cycle = 1; cycle <= 20; cycle++) {
      h.callBuild(h.player, { Name: 'Cloth' }, h.makeItems(`Cycle${cycle}_`, 40));
      h.flushIdle();
      expect(h.warmup.getStats().pending).toBe(0);
      expect(h.warmup.getStats().tracked).toBeLessThanOrEqual(BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES);
    }
    const finalStats = h.warmup.getStats();
    expect(finalStats.tracked).toBe(BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES);
    expect(finalStats.skippedBudget).toBeGreaterThan(0);
    expect(h.image.stats.deletes).toEqual([]);
    expect(h.image.stats.loads.length).toBeLessThanOrEqual(BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES);
    expect(new Set(h.image.stats.loads).size).toBe(h.image.stats.loads.length);

    const finalSnap = h.caches.snapshot();
    expect(finalSnap.totalBytes).toBe(finalSnap.categories.reduce((sum, c) => sum + c.bytes, 0));
    expect(finalSnap.totalBytes).toBeLessThanOrEqual(finalSnap.budgetBytes);
    expect(finalSnap.categories.find((c) => c.id === 'images').bytes).toBeLessThanOrEqual(
      BCO_LIMITS.IMAGE_WARM_MAX_ESTIMATED_BYTES,
    );
    expect(h.errors).toEqual([]);
    h.disposeAll();
  });

  it('does not duplicate cache registrations when modules are re-initialised', () => {
    const h = createHarness();
    expect(h.caches.size()).toBe(6);
    const env = createCtx(h.win, h.caches, h.hooks, h.disposeCallbacks);
    h.menu.init(env.ctx);
    h.rendering.init(env.ctx);
    h.warmup.init(env.ctx);
    expect(h.caches.size()).toBe(6);
    const snap = h.caches.snapshot();
    const ids = snap.categories.flatMap((category) => category.caches.map((cache) => cache.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(h.errors).toEqual([]);
    h.disposeAll();
  });
});

describe('v1.4 cache lifecycle - room cleanup, clearCache and disposal', () => {
  it('clears room-scoped caches only, keeps session caches and counters, and never deletes shared game images', () => {
    const h = createHarness();
    h.callFragment('session scoped text with words', 70);
    h.callWrapSize('session scoped wrap size text', 70, 2);
    h.callAppearance();
    h.callEffect(h.helper);
    h.callPose(h.helper);
    h.callBuild(h.player, { Name: 'Cloth' }, h.makeItems('Room_', 5));
    // First idle slice selects the 5 preview URLs (incremental, no load yet);
    // the next idle slice warms/tracks one image and the rest stays pending.
    expect(h.idleQueue.size).toBe(1);
    const first = Array.from(h.idleQueue.entries());
    h.idleQueue.clear();
    first[0][1].callback({ didTimeout: false, timeRemaining: () => 50 });
    expect(h.warmup.getStats()).toMatchObject({ pending: 5, tracked: 0, selectionPending: 0 });
    expect(h.idleQueue.size).toBe(1);
    const second = Array.from(h.idleQueue.entries());
    h.idleQueue.clear();
    second[0][1].callback({ didTimeout: false, timeRemaining: () => 50 });
    expect(h.warmup.getStats().pending).toBe(4);
    expect(h.warmup.getStats().tracked).toBe(1);
    expect(h.idleQueue.size).toBe(1);

    const menuBefore = h.menu.getStats();
    const renderingBefore = h.rendering.getStats();
    const imagesBefore = h.image.cache.totalImages();

    h.caches.clearRoomScoped();

    const menuAfter = h.menu.getStats();
    expect(menuAfter.appearance.size).toBe(0);
    expect(menuAfter.appearance.estimatedBytes).toBe(0);
    expect(menuAfter.appearance.hits).toBe(menuBefore.appearance.hits);
    expect(menuAfter.appearance.misses).toBe(menuBefore.appearance.misses);
    expect(menuAfter.hooks).toEqual(menuBefore.hooks);
    // helperDerived snapshots are session-scoped and survive room cleanup.
    expect(menuBefore.helperDerived.estimatedBytes).toBeGreaterThan(0);
    expect(menuAfter.helperDerived).toEqual(menuBefore.helperDerived);

    const warmupAfter = h.warmup.getStats();
    expect(warmupAfter.pending).toBe(0);
    expect(warmupAfter.tracked).toBe(0);
    expect(warmupAfter.estimatedLoadedBytes).toBe(0);
    expect(h.idleQueue.size).toBe(0);

    const renderingAfter = h.rendering.getStats();
    expect(renderingAfter.cacheSize).toBe(renderingBefore.cacheSize);
    expect(renderingAfter.cacheBytes).toBe(renderingBefore.cacheBytes);
    expect(renderingAfter.hits).toBe(renderingBefore.hits);
    expect(renderingAfter.misses).toBe(renderingBefore.misses);

    const snap = h.caches.snapshot();
    expect(snap.roomClears).toBeGreaterThanOrEqual(1);
    const appearanceCategory = snap.categories.find((c) => c.id === 'appearance');
    expect(appearanceCategory.caches.find((c) => c.id === 'menu-cache.appearance').bytes).toBe(0);
    expect(appearanceCategory.bytes).toBe(menuAfter.helperDerived.estimatedBytes);
    expect(appearanceCategory.bytes).toBeGreaterThan(0);
    expect(snap.categories.find((c) => c.id === 'images').bytes).toBe(0);
    expect(snap.categories.find((c) => c.id === 'text').bytes).toBeGreaterThan(0);
    // Shared game cache entries remain for the game's own purge.
    expect(h.image.cache.totalImages()).toBe(imagesBefore);
    expect(h.image.stats.deletes).toEqual([]);

    // Room-scoped caches work again after cleanup.
    h.callAppearance();
    expect(h.menu.getStats().appearance.size).toBe(1);
    expect(h.menu.getStats().appearance.misses).toBe(menuBefore.appearance.misses + 1);
    expect(h.errors).toEqual([]);
    h.disposeAll();
  });

  it('clearCache drops entries and reports zero bytes without changing hook state or counters', () => {
    const h = createHarness();
    h.callFragment('clear me wrap text with some words', 60);
    h.callWrapSize('clear me wrap size text with words', 60, 2);
    h.callAppearance();
    h.callEffect(h.helper);
    h.callPose(h.helper);
    h.callBuild(h.player, { Name: 'Cloth' }, h.makeItems('Clear_', 6));
    const menuBefore = h.menu.getStats();
    const renderingBefore = h.rendering.getStats();
    expect(menuBefore.appearance.size).toBe(1);
    expect(menuBefore.helperDerived.estimatedBytes).toBeGreaterThan(0);
    expect(renderingBefore.cacheSize).toBe(1);
    expect(h.warmup.getStats().selectionPending).toBeGreaterThan(0);
    expect(h.warmup.getStats().pending).toBe(0);

    h.menu.clearCache();
    h.rendering.clearCache();
    h.warmup.clearCache();

    const menuAfter = h.menu.getStats();
    expect(menuAfter.appearance.size).toBe(0);
    expect(menuAfter.appearance.estimatedBytes).toBe(0);
    expect(menuAfter.appearance.misses).toBe(menuBefore.appearance.misses);
    expect(menuAfter.hooks).toEqual(menuBefore.hooks);
    expect(menuAfter.helperDerived).toEqual({
      ...menuBefore.helperDerived,
      estimatedBytes: 0,
    });
    const renderingAfter = h.rendering.getStats();
    expect(renderingAfter.cacheSize).toBe(0);
    expect(renderingAfter.cacheBytes).toBe(0);
    expect(renderingAfter.hookRegistered).toBe(true);
    expect(renderingAfter.misses).toBe(renderingBefore.misses);
    expect(h.warmup.getStats().pending).toBe(0);
    expect(h.warmup.getStats().selectionPending).toBe(0);
    expect(h.idleQueue.size).toBe(0);

    const snap = h.caches.snapshot();
    expect(snap.categories.find((c) => c.id === 'appearance').bytes).toBe(0);
    expect(snap.categories.find((c) => c.id === 'text').bytes).toBe(0);
    expect(snap.totalBytes).toBe(0);
    expect(h.errors).toEqual([]);
    h.disposeAll();
  });

  it('dispose unregisters caches, zeroes totals, cancels idle work and allows clean re-init', () => {
    const h = createHarness();
    h.callFragment('dispose wrap text with enough words', 60);
    h.callAppearance();
    h.callEffect(h.helper);
    h.callPose(h.helper);
    h.callBuild(h.player, { Name: 'Cloth' }, h.makeItems('Dispose_', 5));
    expect(h.menu.getStats().helperDerived.estimatedBytes).toBeGreaterThan(0);
    expect(h.idleQueue.size).toBe(1);
    const imagesBefore = h.image.cache.totalImages();

    h.menu.dispose();
    h.rendering.dispose();
    h.warmup.dispose();
    expect(h.idleQueue.size).toBe(0);
    expect(h.menu.getStats().helperDerived.estimatedBytes).toBe(0);
    expect(h.caches.size()).toBe(0);
    expect(h.caches.getBytes()).toBe(0);
    const disposedSnap = h.caches.snapshot();
    expect(disposedSnap.totalBytes).toBe(0);
    for (const category of disposedSnap.categories) {
      expect(category.caches).toEqual([]);
      expect(category.bytes).toBe(0);
    }
    expect(h.image.stats.deletes).toEqual([]);
    expect(h.image.cache.totalImages()).toBe(imagesBefore);

    h.caches.dispose();
    expect(h.caches.snapshot().totalBytes).toBe(0);
    expect(h.caches.register({ id: 'late', category: CACHE_CATEGORIES.TEXT, clear() {} })).toBeNull();

    // Re-init with a fresh manager and contexts.
    const fresh = createHarness();
    expect(fresh.caches.size()).toBe(6);
    fresh.callFragment('fresh text after re-init', 60);
    fresh.callAppearance();
    expect(fresh.caches.getBytes()).toBeGreaterThan(0);
    expect(fresh.rendering.getStats().hits).toBe(0);
    expect(fresh.menu.getStats().appearance.misses).toBe(1);
    expect(fresh.errors).toEqual([]);
    fresh.disposeAll();
  });
});

describe('v1.4 cache manager - eviction under budget pressure', () => {
  it('evicts speculative caches before hot caches and reaches the pressure target', () => {
    let time = 0;
    const order = [];
    const manager = createCacheManager({
      budgetBytes: 1000,
      evictTargetRatio: 0.5,
      win: {},
      now: () => time,
    });
    const makeProvider = (id, category, priority, bytes) => {
      const state = { bytes: 0 };
      const handle = manager.register({
        id,
        category,
        priority,
        scope: 'session',
        getStats: () => ({ bytes: state.bytes, entries: state.bytes > 0 ? 1 : 0, hits: 0, misses: 0 }),
        clear: () => {
          state.bytes = 0;
          order.push(id);
        },
      });
      expect(handle).toBeTruthy();
      return {
        report() {
          state.bytes = bytes;
          handle.report(bytes, 1);
        },
      };
    };
    const spec = makeProvider('spec', CACHE_CATEGORIES.IMAGES, CACHE_PRIORITIES.SPECULATIVE, 300);
    const normal = makeProvider('normal', CACHE_CATEGORIES.MENU, CACHE_PRIORITIES.NORMAL, 300);
    const hot = makeProvider('hot', CACHE_CATEGORIES.TEXT, CACHE_PRIORITIES.HOT, 500);
    spec.report();
    time = 10;
    normal.report();
    time = 20;
    hot.report(); // total 1100 > 1000 -> enforce to target 500

    expect(order).toEqual(['spec', 'normal']);
    const snap = manager.snapshot();
    expect(snap.totalBytes).toBe(500);
    expect(snap.evictions).toBe(2);
    expect(snap.pressureEvents).toBe(1);
    expect(snap.categories.find((c) => c.id === 'text').caches.find((c) => c.id === 'hot').bytes).toBe(500);
    expect(snap.browserMemory).toBeNull();
    manager.dispose();
    expect(manager.snapshot().totalBytes).toBe(0);
    expect(manager.getBytes()).toBe(0);
  });

  it('unregister subtracts the provider bytes from the running total', () => {
    const manager = createCacheManager({ win: {} });
    let bytes = 0;
    const handle = manager.register({
      id: 'unregister.check',
      category: CACHE_CATEGORIES.TEXT,
      getStats: () => ({ bytes, entries: bytes > 0 ? 1 : 0, hits: 0, misses: 0 }),
      clear: () => {
        bytes = 0;
      },
    });
    bytes = 250;
    handle.report(250, 1);
    expect(manager.getBytes()).toBe(250);
    handle.unregister();
    expect(manager.size()).toBe(0);
    expect(manager.getBytes()).toBe(0);
    expect(manager.snapshot().totalBytes).toBe(0);
    manager.dispose();
  });
});
