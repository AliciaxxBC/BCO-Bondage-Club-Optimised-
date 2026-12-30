import { describe, it, expect, vi } from 'vitest';
import { BCO_LIMITS } from '../../src/shared/constants.js';
import { createWarmupModule } from '../../src/optimisations/warmup/index.js';
import { IMAGE_WARM_CACHE_ID } from '../../src/optimisations/images/index.js';

/**
 * End-to-end tests for the warmup module using the real image warming
 * controller, warm-up scheduler and preview selection helpers with a fake
 * R135-style window. No src/core imports.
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
  const listeners = new Map();
  const imageCacheMap = new Map();
  const clock = { t: 1000, now: () => clock.t, advance: (ms) => { clock.t += ms; } };

  for (const url of options.preexisting || []) {
    imageCacheMap.set(url, makeEntry(url));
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
      }
      return entry;
    },
    delete: vi.fn(() => {
      throw new Error('controller must not delete game cache entries');
    }),
    clear: vi.fn(() => {
      throw new Error('controller must not clear the game cache');
    }),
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
    performance: { now: () => clock.t },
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
    addEventListener: vi.fn((type, handler) => {
      if (!listeners.has(type)) listeners.set(type, new Map());
      listeners.get(type).set(handler, true);
    }),
    removeEventListener: vi.fn((type, handler) => {
      listeners.get(type)?.delete(handler);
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

  function finishSelection(module) {
    let guard = 0;
    while (module.getStats().selectionPending > 0) {
      if (idleCallbacks.size === 0) throw new Error('no idle callback scheduled during selection');
      this.nextIdle();
      guard += 1;
      if (guard > 100) throw new Error('selection did not finish');
    }
  }

  return {
    win,
    clock,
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
    listeners,
    finishSelection,
    nextIdle(deadline = { didTimeout: false, timeRemaining: () => 50 }) {
      const first = idleCallbacks.entries().next().value;
      if (!first) throw new Error('no idle callback scheduled');
      const [id, entry] = first;
      idleCallbacks.delete(id);
      entry.cb(deadline);
      return { id, ...entry };
    },
    nextTimer(delay = null) {
      let found = null;
      for (const [id, entry] of timers.entries()) {
        if (delay === null || entry.delay === delay) {
          found = [id, entry];
          break;
        }
      }
      if (!found) throw new Error(`no timer scheduled${delay === null ? '' : ` with delay ${delay}`}`);
      timers.delete(found[0]);
      found[1].cb();
      return { id: found[0], ...found[1] };
    },
    timerDelays() {
      return [...timers.values()].map((entry) => entry.delay);
    },
    idleOptions() {
      return [...idleCallbacks.values()].map((entry) => entry.opts);
    },
    fire(type) {
      const set = listeners.get(type);
      if (!set) return;
      for (const handler of [...set.keys()]) handler({ type });
    },
    complete(url, width = 225, height = 275) {
      const entry = imageCacheMap.get(url);
      if (!entry) throw new Error(`no image entry ${url}`);
      entry.data = { width, height };
      entry.state = 'loaded';
    },
  };
}

function invokeHook(callback, args, base) {
  const next = (nextArgs) => base.apply(undefined, nextArgs);
  return callback(args, next);
}

function previewItems(count, prefix = 'Item', groupName = 'Cloth') {
  return Array.from({ length: count }, (_, index) => ({
    Asset: makeAsset(`${prefix}${index}`, { groupName }),
  }));
}

describe('warmup module with the real image warming controller', () => {
  it('records a build request after the base and warms through bounded idle slices', () => {
    const env = createImagesEnv();
    const order = [];
    const module = createWarmupModule();
    const items = previewItems(3);
    module.init(env.ctx);
    env.win.DrawGetImage.mockImplementation((url) => {
      order.push(`load:${url}`);
      return env.rawDrawGetImage(url);
    });
    let pathCalls = 0;
    env.win.AssetGetPreviewPath.mockImplementation((A) => {
      pathCalls += 1;
      order.push(`preview:${A.Name}`);
      return `Assets/Female3DCG/${A.DynamicGroupName}/Preview`;
    });

    const base = vi.fn(() => {
      order.push('base');
      env.win.DialogInventory = items;
    });

    const result = invokeHook(env.hooks.DialogInventoryBuild.callback, [{ CharacterID: 'C' }], base);
    expect(result).toBeUndefined();
    expect(base).toHaveBeenCalledTimes(1);
    // The hook only recorded a request: no preview path or image loader call.
    expect(pathCalls).toBe(0);
    expect(env.win.DrawGetImage).not.toHaveBeenCalled();
    expect(order).toEqual(['base']);
    expect(env.idleCallbacks.size).toBe(1);
    expect(env.idleOptions()).toEqual([{ timeout: BCO_LIMITS.IMAGE_WARM_IDLE_TIMEOUT_MS }]);
    expect(module.getStats()).toMatchObject({
      hookRegistered: true,
      started: true,
      selectionPending: 3,
      pending: 0,
      warmed: 0,
      taskSlices: 0,
    });

    // Idle step 1 selects the candidates and queues three URLs (no load yet).
    env.nextIdle();
    expect(pathCalls).toBe(3);
    expect(env.win.DrawGetImage).not.toHaveBeenCalled();
    expect(module.getStats()).toMatchObject({
      selectionPending: 0,
      pending: 3,
      warmed: 0,
      taskSlices: 1,
    });
    expect(env.idleCallbacks.size).toBe(1);

    // Idle step 2 starts exactly the first preview image.
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/Female3DCG/Cloth/Preview/Item0.png']);
    expect(module.getStats()).toMatchObject({ pending: 2, warmed: 1, loaded: 0 });
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS]);

    // Complete image 1, let the retry request a slice, then start image 2.
    env.complete('Assets/Female3DCG/Cloth/Preview/Item0.png', 10, 20);
    env.nextTimer(BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS);
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle();
    expect(env.requests).toEqual([
      'Assets/Female3DCG/Cloth/Preview/Item0.png',
      'Assets/Female3DCG/Cloth/Preview/Item1.png',
    ]);
    expect(module.getStats()).toMatchObject({ loaded: 1, pending: 1, warmed: 2 });
    expect(module.getStats().estimatedLoadedBytes).toBe(10 * 20 * 4);

    env.complete('Assets/Female3DCG/Cloth/Preview/Item1.png', 30, 40);
    env.nextTimer(BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS);
    env.nextIdle();
    expect(env.requests).toEqual([
      'Assets/Female3DCG/Cloth/Preview/Item0.png',
      'Assets/Female3DCG/Cloth/Preview/Item1.png',
      'Assets/Female3DCG/Cloth/Preview/Item2.png',
    ]);
    env.complete('Assets/Female3DCG/Cloth/Preview/Item2.png', 5, 5);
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

    expect(env.registrations).toHaveLength(1);
    expect(env.registrations[0]).toMatchObject({
      id: IMAGE_WARM_CACHE_ID,
      category: 'images',
      priority: 1,
      scope: 'room',
    });
    expect(env.managerHandles[0].report).toHaveBeenCalled();
    expect(env.errors).toEqual([]);
    module.dispose();
  });

  it('does not request a preview URL the game image cache already knows', () => {
    const env = createImagesEnv({
      preexisting: ['Assets/Female3DCG/Cloth/Preview/Item0.png'],
    });
    const module = createWarmupModule();
    const items = previewItems(2);
    module.init(env.ctx);
    invokeHook(env.hooks.DialogInventoryBuild.callback, [{ CharacterID: 'C' }], () => {
      env.win.DialogInventory = items;
    });
    env.finishSelection(module);
    expect(module.getStats()).toMatchObject({ pending: 1, skippedExisting: 1 });
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/Female3DCG/Cloth/Preview/Item1.png']);
    expect(env.win.DrawGetImage).toHaveBeenCalledTimes(1);
    expect(env.win.DrawGetImage).toHaveBeenCalledWith('Assets/Female3DCG/Cloth/Preview/Item1.png');
    module.dispose();
  });

  it('defers while ScreenIsLoading is true and consumes no candidate', () => {
    const env = createImagesEnv();
    const module = createWarmupModule();
    const items = previewItems(1);
    module.init(env.ctx);
    invokeHook(env.hooks.DialogInventoryBuild.callback, [{ CharacterID: 'C' }], () => {
      env.win.DialogInventory = items;
    });
    expect(env.idleCallbacks.size).toBe(1);

    env.win.ScreenIsLoading = true;
    env.nextIdle();
    expect(env.win.AssetGetPreviewPath).not.toHaveBeenCalled();
    expect(module.getStats()).toMatchObject({
      deferred: 1,
      deferredBusy: 1,
      selectionPending: 1,
      pending: 0,
    });
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS]);

    env.win.ScreenIsLoading = false;
    env.nextTimer(BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS);
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle();
    expect(module.getStats()).toMatchObject({ selectionPending: 0, pending: 1 });
    env.nextIdle();
    expect(env.win.DrawGetImage).toHaveBeenCalledTimes(1);
    expect(env.win.DrawGetImage).toHaveBeenCalledWith('Assets/Female3DCG/Cloth/Preview/Item0.png');
    module.dispose();
  });

  it('pauses on user interaction and resumes after the quiet window', () => {
    const env = createImagesEnv();
    const module = createWarmupModule();
    module.init(env.ctx);
    invokeHook(env.hooks.DialogInventoryBuild.callback, [{ CharacterID: 'C' }], () => {
      env.win.DialogInventory = previewItems(2);
    });
    expect(env.idleCallbacks.size).toBe(1);
    env.fire('pointerdown');
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS]);
    expect(env.win.AssetGetPreviewPath).not.toHaveBeenCalled();
    expect(module.getStats().deferredInteraction).toBe(1);

    env.clock.advance(BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS);
    env.nextTimer(BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS);
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle();
    expect(module.getStats()).toMatchObject({ selectionPending: 0, pending: 2 });
    module.dispose();
  });

  it('cancels stale queued work when a new build selects another group', () => {
    const env = createImagesEnv();
    const module = createWarmupModule();
    module.init(env.ctx);
    const callback = env.hooks.DialogInventoryBuild.callback;
    const cloth = previewItems(10, 'Cloth');
    invokeHook(callback, [{ CharacterID: 'C' }, { Name: 'Cloth' }], () => {
      env.win.DialogInventory = cloth;
    });
    env.nextIdle(); // 8 selected and queued, 2 candidates left
    expect(module.getStats()).toMatchObject({ pending: 8, selectionPending: 2 });

    const hair = previewItems(1, 'Hair', 'Hair');
    invokeHook(callback, [{ CharacterID: 'C' }, { Name: 'Hair' }], () => {
      env.win.DialogInventory = hair;
    });
    expect(module.getStats()).toMatchObject({
      pending: 0,
      selectionPending: 1,
      selectionCancelled: 2,
    });
    env.nextIdle(); // select Hair
    expect(module.getStats()).toMatchObject({ selectionPending: 0, pending: 1 });
    env.nextIdle(); // warm Hair
    expect(env.requests).toEqual(['Assets/Female3DCG/Hair/Preview/Hair0.png']);
    module.dispose();
  });

  it('clearCache drops pending selection and queued URLs without touching the game image cache', () => {
    const env = createImagesEnv({
      preexisting: ['Assets/Female3DCG/Cloth/Preview/Item0.png'],
    });
    const module = createWarmupModule();
    module.init(env.ctx);
    invokeHook(env.hooks.DialogInventoryBuild.callback, [{ CharacterID: 'C' }], () => {
      env.win.DialogInventory = previewItems(2);
    });
    expect(env.idleCallbacks.size).toBe(1);

    module.clearCache();
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.win.cancelIdleCallback).toHaveBeenCalledTimes(1);
    expect(module.getStats()).toMatchObject({ pending: 0, selectionPending: 0 });
    expect(env.win.DrawGetImage).not.toHaveBeenCalled();
    expect(env.imageCacheMap.has('Assets/Female3DCG/Cloth/Preview/Item0.png')).toBe(true);
    expect(env.win.DrawImageCache.delete).not.toHaveBeenCalled();
    module.dispose();
  });

  it('dispose cancels pending idle work, removes listeners, unregisters the manager cache and ignores late callbacks', () => {
    const env = createImagesEnv();
    const module = createWarmupModule();
    module.init(env.ctx);
    invokeHook(env.hooks.DialogInventoryBuild.callback, [{ CharacterID: 'C' }], () => {
      env.win.DialogInventory = previewItems(2);
    });
    const [id, escaped] = env.idleCallbacks.entries().next().value;
    expect(env.idleCallbacks.size).toBe(1);

    module.dispose();
    expect(env.win.cancelIdleCallback).toHaveBeenCalledWith(id);
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.managerHandles[0].unregister).toHaveBeenCalledTimes(1);
    expect(env.win.removeEventListener).toHaveBeenCalledTimes(4);
    expect(module.getStats()).toMatchObject({
      hookRegistered: false,
      pending: 0,
      warmed: 0,
      tracked: 0,
      selectionPending: 0,
      estimatedLoadedBytes: 0,
    });

    escaped.cb({ didTimeout: false, timeRemaining: () => 50 });
    expect(env.win.DrawGetImage).not.toHaveBeenCalled();
    expect(env.requests).toEqual([]);
  });

  it('re-init cancels the previous pending idle callback and starts fresh', () => {
    const env = createImagesEnv();
    const module = createWarmupModule();
    module.init(env.ctx);
    const firstCallback = env.hooks.DialogInventoryBuild.callback;
    invokeHook(firstCallback, [{ CharacterID: 'C' }], () => {
      env.win.DialogInventory = previewItems(2);
    });
    expect(env.idleCallbacks.size).toBe(1);

    module.init(env.ctx);
    expect(env.win.cancelIdleCallback).toHaveBeenCalledTimes(1);
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.managerHandles[0].unregister).toHaveBeenCalledTimes(1);
    expect(env.registrations).toHaveLength(2);
    expect(module.getStats()).toMatchObject({ hookRegistered: true, pending: 0, warmed: 0 });

    // Stale callback from the first init must not request selection or warm anything.
    invokeHook(firstCallback, [{ CharacterID: 'C' }], () => {
      env.win.DialogInventory = previewItems(1);
    });
    expect(env.idleCallbacks.size).toBe(0);

    invokeHook(env.hooks.DialogInventoryBuild.callback, [{ CharacterID: 'C' }], () => {
      env.win.DialogInventory = previewItems(1);
    });
    expect(env.idleCallbacks.size).toBe(1);
    env.finishSelection(module);
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/Female3DCG/Cloth/Preview/Item0.png']);
    module.dispose();
  });

  it('stops gracefully when neither DrawGetImage nor DrawImageCache is available', () => {
    const env = createImagesEnv({ withoutLoader: true });
    const module = createWarmupModule();
    module.init(env.ctx);
    invokeHook(env.hooks.DialogInventoryBuild.callback, [{ CharacterID: 'C' }], () => {
      env.win.DialogInventory = previewItems(2);
    });
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle(); // selection slice queues two URLs, arms warming slice
    expect(module.getStats()).toMatchObject({ selectionPending: 0, pending: 2 });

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
    invokeHook(env.hooks.DialogInventoryBuild.callback, [{ CharacterID: 'C' }], () => {
      env.win.DialogInventory = previewItems(2);
    });
    expect(env.idleCallbacks.size).toBe(0);
    module.dispose();
  });

  it('keeps warming bounded by the controller pending limit on a large dialog', () => {
    const env = createImagesEnv();
    const module = createWarmupModule();
    module.init(env.ctx);
    invokeHook(env.hooks.DialogInventoryBuild.callback, [{ CharacterID: 'C' }], () => {
      env.win.DialogInventory = previewItems(BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD * 2);
    });
    env.finishSelection(module);
    const stats = module.getStats();
    expect(stats.pending).toBe(BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD);
    expect(stats.pending).toBeLessThanOrEqual(BCO_LIMITS.IMAGE_WARM_MAX_PENDING);
    expect(env.win.AssetGetPreviewPath).toHaveBeenCalledTimes(BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD);
    module.dispose();
  });

  it('stops when the screen context changes before warming', () => {
    const env = createImagesEnv();
    const module = createWarmupModule();
    module.init(env.ctx);
    invokeHook(env.hooks.DialogInventoryBuild.callback, [{ CharacterID: 'C' }], () => {
      env.win.DialogInventory = previewItems(2);
    });
    env.nextIdle(); // selection complete, 2 queued, one idle armed
    env.win.CurrentScreen = 'ChatRoom';
    env.nextIdle();
    expect(module.getStats()).toMatchObject({ pending: 0, selectionPending: 0, tracked: 0 });
    expect(env.requests).toEqual([]);
    expect(env.idleCallbacks.size).toBe(0);
    module.dispose();
  });
});
