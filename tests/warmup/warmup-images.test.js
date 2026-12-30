import { describe, it, expect, vi } from 'vitest';
import { BCO_LIMITS } from '../../src/shared/constants.js';
import { createWarmupModule } from '../../src/optimisations/warmup/index.js';
import { IMAGE_WARM_CACHE_ID } from '../../src/optimisations/images/index.js';

/**
 * End-to-end tests for the warmup module using the real image warming
 * controller with a fake R135-style window, DrawImageCache and manual idle /
 * timeout APIs. No src/core imports.
 */

function makeEntry(url) {
  const entry = {
    url,
    state: 'loading',
    data: null,
    isLoaded() {
      return entry.state === 'loaded';
    },
    isLoading() {
      return entry.state === 'loading';
    },
    isFailing() {
      return entry.state === 'failed';
    },
    isDoneLoading() {
      return entry.state === 'loaded' || entry.state === 'failed';
    },
  };
  return entry;
}

function makeAsset(name, options = {}) {
  return {
    Name: name,
    DynamicGroupName: options.groupName ?? 'Cloth',
    Group: { Name: options.groupName ?? 'Cloth', Family: 'Female3DCG' },
    DynamicPreviewImage: options.dynamicPreviewImage ?? (() => ''),
  };
}

function createImagesEnv(options = {}) {
  let nextId = 1;
  const idleCallbacks = new Map();
  const timers = new Map();
  const requests = [];
  const imageCacheMap = new Map();
  const loadEntries = [];

  for (const url of options.preexisting || []) {
    const entry = makeEntry(url);
    entry.state = 'loading';
    imageCacheMap.set(url, entry);
  }

  const drawImageCache = {
    cache: imageCacheMap,
    has(url) {
      return imageCacheMap.has(url);
    },
    get(url) {
      let entry = imageCacheMap.get(url);
      if (!entry) {
        entry = makeEntry(url);
        imageCacheMap.set(url, entry);
        requests.push(url);
        loadEntries.push(entry);
      }
      return entry;
    },
  };

  const rawDrawGetImage = (url) => {
    const entry = drawImageCache.get(url);
    return entry.isLoaded() ? entry.data : undefined;
  };
  const win = {
    CurrentModule: 'Character',
    CurrentScreen: 'Appearance',
    ScreenIsLoading: false,
    DialogInventory: [],
    AssetGetPreviewPath: vi.fn(
      (A) => `Assets/${A.Group.Family}/${A.DynamicGroupName || A.Group.Name}/Preview`,
    ),
    CharacterAppearanceItemIsHidden: vi.fn(() => false),
    DrawImageCache: options.withoutLoader ? undefined : drawImageCache,
    DrawGetImage: options.withoutLoader ? undefined : vi.fn(rawDrawGetImage),
    requestIdleCallback: vi.fn((cb, opts) => {
      const id = nextId++;
      idleCallbacks.set(id, { cb, opts });
      return id;
    }),
    cancelIdleCallback: vi.fn((id) => {
      idleCallbacks.delete(id);
    }),
    setTimeout: vi.fn((cb, delay) => {
      const id = nextId++;
      timers.set(id, { cb, delay });
      return id;
    }),
    clearTimeout: vi.fn((id) => {
      timers.delete(id);
    }),
  };

  const hooks = {};
  const disposeFns = [];
  const registrations = [];
  const managerHandles = [];
  const errors = [];
  const diagnostics = {
    info: vi.fn(),
    warn: vi.fn(),
    event: vi.fn(),
    counter: vi.fn(),
    note: vi.fn(),
    error: vi.fn((message, error) => errors.push({ message, error })),
  };
  const caches = {
    register: vi.fn((definition) => {
      const handle = { report: vi.fn(), unregister: vi.fn() };
      registrations.push(definition);
      managerHandles.push(handle);
      return handle;
    }),
  };
  let activeDisposed = false;
  const ctx = {
    win,
    caches,
    hook: vi.fn((target, priority, callback) => {
      hooks[target] = { priority, callback };
      return true;
    }),
    onDispose: vi.fn((fn) => disposeFns.push(fn)),
    diagnostics,
    now: () => 0,
  };

  return {
    win,
    rawDrawGetImage,
    ctx,
    hooks,
    caches,
    registrations,
    managerHandles,
    disposeFns,
    diagnostics,
    errors,
    requests,
    imageCacheMap,
    idleCallbacks,
    timers,
    nextIdle() {
      const first = idleCallbacks.entries().next().value;
      if (!first) throw new Error('no idle callback scheduled');
      const [id, entry] = first;
      idleCallbacks.delete(id);
      entry.cb({ didTimeout: false, timeRemaining: () => 50 });
      return { id, ...entry };
    },
    nextTimer() {
      const first = timers.entries().next().value;
      if (!first) throw new Error('no timer scheduled');
      const [id, entry] = first;
      timers.delete(id);
      entry.cb();
      return { id, ...entry };
    },
    timerDelays() {
      return [...timers.values()].map((entry) => entry.delay);
    },
    idleOptions() {
      return [...idleCallbacks.values()].map((entry) => entry.opts);
    },
  };
}

function invokeHook(callback, args, base) {
  const next = (nextArgs) => base.apply(undefined, nextArgs);
  return callback(args, next);
}

function previewAssets(count) {
  return Array.from({ length: count }, (_, index) => ({
    Asset: makeAsset(`Item${index}`),
  }));
}

describe('warmup module with the real image warming controller', () => {
  it('queues preview URLs only after DialogInventoryBuild returns and warms one per idle step', () => {
    const env = createImagesEnv();
    const order = [];
    const module = createWarmupModule();
    const items = previewAssets(3);
    env.win.DialogInventory = [];
    module.init(env.ctx);

    const rawDrawGetImage = env.rawDrawGetImage;
    env.win.DrawGetImage.mockImplementation((url) => {
      order.push(`load:${url}`);
      return rawDrawGetImage(url);
    });

    const base = vi.fn((C) => {
      order.push('base');
      env.win.DialogInventory = items;
    });

    const result = invokeHook(env.hooks.DialogInventoryBuild.callback, [{ CharacterID: 'C' }], base);
    expect(result).toBeUndefined();
    expect(base).toHaveBeenCalledTimes(1);
    expect(env.win.DrawGetImage).not.toHaveBeenCalled();
    expect(env.idleCallbacks.size).toBe(1);
    expect(env.idleOptions()).toEqual([{ timeout: BCO_LIMITS.IMAGE_WARM_IDLE_TIMEOUT_MS }]);
    expect(order).toEqual(['base']);
    expect(module.getStats()).toMatchObject({
      hookRegistered: true,
      started: true,
      pending: 3,
      warmed: 0,
    });

    // One idle step starts the first image.
    env.nextIdle();
    expect(order).toEqual(['base', 'load:Assets/Female3DCG/Cloth/Preview/Item0.png']);
    expect(env.requests).toEqual(['Assets/Female3DCG/Cloth/Preview/Item0.png']);
    expect(module.getStats()).toMatchObject({
      started: true,
      pending: 2,
      warmed: 1,
      loaded: 0,
    });

    // The first image is still loading: a bounded paced retry timer is scheduled.
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS]);

    // Finish image 1, let the retry request idle, then start image 2.
    env.imageCacheMap.get('Assets/Female3DCG/Cloth/Preview/Item0.png').state = 'loaded';
    env.imageCacheMap.get('Assets/Female3DCG/Cloth/Preview/Item0.png').data = { width: 10, height: 20 };
    env.nextTimer();
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle();
    expect(order).toEqual([
      'base',
      'load:Assets/Female3DCG/Cloth/Preview/Item0.png',
      'load:Assets/Female3DCG/Cloth/Preview/Item1.png',
    ]);
    expect(module.getStats().loaded).toBe(1);
    expect(module.getStats().estimatedLoadedBytes).toBe(10 * 20 * 4);
    expect(module.getStats().pending).toBe(1);
    expect(module.getStats().warmed).toBe(2);

    env.imageCacheMap.get('Assets/Female3DCG/Cloth/Preview/Item1.png').state = 'loaded';
    env.imageCacheMap.get('Assets/Female3DCG/Cloth/Preview/Item1.png').data = { width: 30, height: 40 };
    env.nextTimer();
    env.nextIdle();
    expect(env.requests).toEqual([
      'Assets/Female3DCG/Cloth/Preview/Item0.png',
      'Assets/Female3DCG/Cloth/Preview/Item1.png',
      'Assets/Female3DCG/Cloth/Preview/Item2.png',
    ]);

    env.imageCacheMap.get('Assets/Female3DCG/Cloth/Preview/Item2.png').state = 'loaded';
    env.imageCacheMap.get('Assets/Female3DCG/Cloth/Preview/Item2.png').data = { width: 5, height: 5 };
    // The last URL is started; the busy retry timer fires, but there is no
    // further queued URL, so no extra idle step is scheduled.
    env.nextTimer();
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timers.size).toBe(0);
    const stats = module.getStats();
    expect(stats).toMatchObject({
      hookRegistered: true,
      started: true,
      unavailable: false,
      pending: 0,
      warmed: 3,
      loaded: 3,
      failed: 0,
      errors: 0,
      tracked: 3,
    });
    expect(stats.estimatedLoadedBytes).toBe(10 * 20 * 4 + 30 * 40 * 4 + 5 * 5 * 4);
    // The controller registers its image tracking as a speculative room-scoped
    // images cache and reports decoded bytes/entries through the manager handle.
    expect(env.registrations).toHaveLength(1);
    expect(env.registrations[0]).toMatchObject({
      id: IMAGE_WARM_CACHE_ID,
      category: 'images',
      priority: 1,
      scope: 'room',
    });
    expect(env.managerHandles[0].report).toHaveBeenCalled();
    expect(env.errors).toEqual([]);
  });

  it('does not request a preview URL the game image cache already knows', () => {
    const env = createImagesEnv({
      preexisting: ['Assets/Female3DCG/Cloth/Preview/Item0.png'],
    });
    const module = createWarmupModule();
    const items = previewAssets(2);
    env.win.DialogInventory = items;
    module.init(env.ctx);
    invokeHook(env.hooks.DialogInventoryBuild.callback, [{}], () => undefined);

    expect(module.getStats()).toMatchObject({ pending: 1, skippedExisting: 1 });
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/Female3DCG/Cloth/Preview/Item1.png']);
    expect(env.win.DrawGetImage).toHaveBeenCalledTimes(1);
    expect(env.win.DrawGetImage).toHaveBeenCalledWith('Assets/Female3DCG/Cloth/Preview/Item1.png');
  });

  it('defers while ScreenIsLoading is true and consumes no URL', () => {
    const env = createImagesEnv();
    const module = createWarmupModule();
    env.win.DialogInventory = previewAssets(1);
    module.init(env.ctx);
    invokeHook(env.hooks.DialogInventoryBuild.callback, [{}], () => undefined);
    expect(env.idleCallbacks.size).toBe(1);

    env.win.ScreenIsLoading = true;
    env.nextIdle();
    expect(env.win.DrawGetImage).not.toHaveBeenCalled();
    expect(module.getStats()).toMatchObject({ deferred: 1, pending: 1, warmed: 0 });
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS]);

    env.nextTimer();
    expect(env.idleCallbacks.size).toBe(1);
    env.win.ScreenIsLoading = false;
    env.nextIdle();
    expect(env.win.DrawGetImage).toHaveBeenCalledTimes(1);
    expect(env.win.DrawGetImage).toHaveBeenCalledWith('Assets/Female3DCG/Cloth/Preview/Item0.png');
    // One deferral while the screen loaded, one while the started image is loading.
    expect(module.getStats()).toMatchObject({ deferred: 2, pending: 0, warmed: 1 });
  });

  it('deduplicates repeated DialogInventoryBuild calls while URLs are pending', () => {
    const env = createImagesEnv();
    const module = createWarmupModule();
    env.win.DialogInventory = previewAssets(2);
    module.init(env.ctx);
    const callback = env.hooks.DialogInventoryBuild.callback;
    invokeHook(callback, [{}], () => undefined);
    invokeHook(callback, [{}], () => undefined);
    expect(env.idleCallbacks.size).toBe(1);
    expect(module.getStats().pending).toBe(2);

    env.nextIdle();
    env.imageCacheMap.get('Assets/Female3DCG/Cloth/Preview/Item0.png').state = 'loaded';
    env.nextTimer();
    env.nextIdle();
    expect(env.requests).toEqual([
      'Assets/Female3DCG/Cloth/Preview/Item0.png',
      'Assets/Female3DCG/Cloth/Preview/Item1.png',
    ]);
  });

  it('clearCache drops pending warm URLs without touching the game image cache', () => {
    const env = createImagesEnv({
      preexisting: ['Assets/Female3DCG/Cloth/Preview/Item0.png'],
    });
    const module = createWarmupModule();
    env.win.DialogInventory = previewAssets(2);
    module.init(env.ctx);
    invokeHook(env.hooks.DialogInventoryBuild.callback, [{}], () => undefined);
    expect(env.idleCallbacks.size).toBe(1);

    module.clearCache();
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.win.cancelIdleCallback).toHaveBeenCalledTimes(1);
    expect(module.getStats().pending).toBe(0);
    expect(env.win.DrawGetImage).not.toHaveBeenCalled();
    // Shared game cache entries are never deleted/unloaded.
    expect(env.imageCacheMap.has('Assets/Female3DCG/Cloth/Preview/Item0.png')).toBe(true);
  });

  it('dispose cancels pending idle work, unregisters the manager cache and ignores late callbacks', () => {
    const env = createImagesEnv();
    const module = createWarmupModule();
    env.win.DialogInventory = previewAssets(2);
    module.init(env.ctx);
    invokeHook(env.hooks.DialogInventoryBuild.callback, [{}], () => undefined);
    const [id, escaped] = env.idleCallbacks.entries().next().value;
    expect(env.idleCallbacks.size).toBe(1);

    module.dispose();
    expect(env.win.cancelIdleCallback).toHaveBeenCalledWith(id);
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.managerHandles[0].unregister).toHaveBeenCalledTimes(1);
    expect(module.getStats()).toMatchObject({
      hookRegistered: false,
      pending: 0,
      warmed: 0,
      tracked: 0,
      estimatedLoadedBytes: 0,
    });

    escaped.cb({ didTimeout: false, timeRemaining: () => 50 });
    expect(env.win.DrawGetImage).not.toHaveBeenCalled();
    expect(env.requests).toEqual([]);
  });

  it('re-init cancels the previous pending idle callback and starts fresh', () => {
    const env = createImagesEnv();
    const module = createWarmupModule();
    env.win.DialogInventory = previewAssets(2);
    module.init(env.ctx);
    const firstCallback = env.hooks.DialogInventoryBuild.callback;
    invokeHook(firstCallback, [{}], () => undefined);
    expect(env.idleCallbacks.size).toBe(1);

    module.init(env.ctx);
    expect(env.win.cancelIdleCallback).toHaveBeenCalledTimes(1);
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.managerHandles[0].unregister).toHaveBeenCalledTimes(1);
    expect(env.registrations).toHaveLength(2);
    expect(module.getStats()).toMatchObject({ hookRegistered: true, pending: 0, warmed: 0 });

    // Stale callback from the first init must not warm anything.
    invokeHook(firstCallback, [{}], () => undefined);
    expect(env.idleCallbacks.size).toBe(0);

    invokeHook(env.hooks.DialogInventoryBuild.callback, [{}], () => undefined);
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/Female3DCG/Cloth/Preview/Item0.png']);
  });

  it('stops gracefully when neither DrawGetImage nor DrawImageCache is available', () => {
    const env = createImagesEnv({ withoutLoader: true });
    const module = createWarmupModule();
    env.win.DialogInventory = previewAssets(2);
    module.init(env.ctx);
    invokeHook(env.hooks.DialogInventoryBuild.callback, [{}], () => undefined);
    expect(env.idleCallbacks.size).toBe(1);

    expect(() => env.nextIdle()).not.toThrow();
    expect(module.getStats()).toMatchObject({
      unavailable: true,
      pending: 0,
      warmed: 0,
      errors: 0,
    });
    expect(env.errors).toEqual([]);
    expect(env.idleCallbacks.size).toBe(0);

    // Later builds do nothing and never throw.
    invokeHook(env.hooks.DialogInventoryBuild.callback, [{}], () => undefined);
    expect(env.idleCallbacks.size).toBe(0);
  });

  it('keeps warming bounded by the controller pending limit on a large dialog', () => {
    const env = createImagesEnv();
    const module = createWarmupModule();
    env.win.DialogInventory = previewAssets(BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD);
    module.init(env.ctx);
    invokeHook(env.hooks.DialogInventoryBuild.callback, [{}], () => undefined);
    expect(module.getStats().pending).toBe(BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD);
    expect(module.getStats().pending).toBeLessThanOrEqual(BCO_LIMITS.IMAGE_WARM_MAX_PENDING);
  });
});
