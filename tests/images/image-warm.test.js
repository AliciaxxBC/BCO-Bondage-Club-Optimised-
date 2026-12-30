import { describe, it, expect, vi } from 'vitest';
import { BCO_LIMITS } from '../../src/shared/constants.js';
import {
  IMAGE_WARM_CACHE_ID,
  createImageWarmController,
  selectPreviewUrls,
} from '../../src/optimisations/images/index.js';
import { createCacheManager } from '../../src/shared/cache-manager.js';

const ZERO_STATS = {
  started: false,
  unavailable: false,
  pending: 0,
  warmed: 0,
  loaded: 0,
  failed: 0,
  timedOut: 0,
  skippedExisting: 0,
  skippedBudget: 0,
  deferred: 0,
  errors: 0,
  estimatedLoadedBytes: 0,
  trackLimit: BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES,
  tracked: 0,
  maxEstimatedBytes: BCO_LIMITS.IMAGE_WARM_MAX_ESTIMATED_BYTES,
  selectionPending: 0,
  selectionCancelled: 0,
  taskSlices: 0,
  maxTaskMs: 0,
  avgTaskMs: 0,
  budgetExceeded: 0,
  deferredInteraction: 0,
  deferredBusy: 0,
  deferredNoIdle: 0,
};

const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Fake R135-shaped window with controllable idle callbacks, timers, input
 * listeners, a clock and a DrawImageCache whose entries stay 'loading' until a
 * test completes them.
 */
function createEnv(options = {}) {
  const {
    withIdle = true,
    withTimeout = true,
    withEvents = true,
    withDrawGetImage = true,
    withImageCache = true,
    withCacheMap = true,
    withCacheHas = true,
    withPromise = false,
    autoComplete = null, // null | { width, height } | 'fail'
    start = 1000,
  } = options;
  let nextId = 1;
  const idleCallbacks = new Map();
  const timers = new Map();
  const requests = [];
  const entries = new Map();
  const listeners = new Map();
  const clock = {
    t: start,
    now() {
      return clock.t;
    },
    advance(ms) {
      clock.t += ms;
    },
  };

  const cacheMap = withCacheMap ? new Map() : undefined;

  const makeEntry = (url = 'entry') => {
    let resolveLoaded;
    let rejectLoaded;
    let promise = null;
    if (withPromise) {
      promise = new Promise((resolve, reject) => {
        resolveLoaded = resolve;
        rejectLoaded = reject;
      });
    }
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
      unload: vi.fn(() => {
        throw new Error('controller must not unload game cache entries');
      }),
    };
    if (withPromise) {
      entry.loaded = vi.fn(() => {
        if (entry.state === 'loaded') return Promise.resolve(entry);
        if (entry.state === 'failed') return Promise.reject(new Error('failed image'));
        return promise;
      });
      entry.__resolve = () => resolveLoaded(entry);
      entry.__reject = () => rejectLoaded(new Error('failed image'));
    }
    return entry;
  };

  const drawImageCache = {
    delete: vi.fn(() => {
      throw new Error('controller must not delete game cache entries');
    }),
    clear: vi.fn(() => {
      throw new Error('controller must not clear the game cache');
    }),
  };
  if (withCacheMap) drawImageCache.cache = cacheMap;
  if (withCacheHas) {
    drawImageCache.has = vi.fn((url) => {
      if (cacheMap) return cacheMap.has(url);
      return entries.has(url);
    });
  }
  if (withImageCache) {
    drawImageCache.get = vi.fn((url) => {
      requests.push(url);
      if (cacheMap) {
        let entry = cacheMap.get(url);
        if (!entry) {
          entry = makeEntry(url);
          cacheMap.set(url, entry);
        }
        return entry;
      }
      return null;
    });
  }

  const win = {
    ScreenIsLoading: false,
    CurrentModule: 'Character',
    CurrentScreen: 'Appearance',
    DialogInventory: [],
    AssetGetPreviewPath: vi.fn(
      (A) => `Assets/${A.Group?.Family || 'Female3DCG'}/${A.DynamicGroupName || A.Group?.Name}/Preview`,
    ),
    CharacterAppearanceItemIsHidden: vi.fn(() => false),
  };
  if (withDrawGetImage) {
    win.DrawGetImage = vi.fn((url) => {
      requests.push(url);
      if (!cacheMap) return undefined;
      let entry = cacheMap.get(url);
      if (!entry) {
        entry = makeEntry(url);
        cacheMap.set(url, entry);
      }
      if (autoComplete === 'fail') {
        entry.state = 'failed';
      } else if (autoComplete) {
        entry.data = { width: autoComplete.width, height: autoComplete.height };
        entry.state = 'loaded';
      }
      return entry.isLoaded() ? entry.data : undefined;
    });
  }
  if (withImageCache) win.DrawImageCache = drawImageCache;

  if (withTimeout) {
    win.setTimeout = vi.fn((cb, delay) => {
      const id = nextId++;
      timers.set(id, { cb, delay });
      return id;
    });
    win.clearTimeout = vi.fn((id) => {
      timers.delete(id);
    });
  }
  if (withIdle) {
    win.requestIdleCallback = vi.fn((cb, opts) => {
      const id = nextId++;
      idleCallbacks.set(id, { cb, opts });
      return id;
    });
    win.cancelIdleCallback = vi.fn((id) => {
      idleCallbacks.delete(id);
    });
  }
  if (withEvents) {
    win.addEventListener = vi.fn((type, handler, opts) => {
      if (!listeners.has(type)) listeners.set(type, new Map());
      listeners.get(type).set(handler, opts);
    });
    win.removeEventListener = vi.fn((type, handler) => {
      listeners.get(type)?.delete(handler);
    });
  }

  function resolveEntry(url, state) {
    const entry = cacheMap ? cacheMap.get(url) : entries.get(url);
    if (!entry) throw new Error(`no entry for ${url}`);
    entry.state = state;
    return entry;
  }

  return {
    win,
    clock,
    entries,
    requests,
    cacheMap,
    drawImageCache,
    idleCallbacks,
    timers,
    listeners,
    makeEntry,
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
    complete(url, width = 100, height = 50) {
      const entry = resolveEntry(url, 'loaded');
      entry.data = { width, height };
      if (typeof entry.__resolve === 'function') entry.__resolve();
      return entry;
    },
    fail(url) {
      const entry = resolveEntry(url, 'failed');
      entry.data = null;
      if (typeof entry.__reject === 'function') entry.__reject();
      return entry;
    },
  };
}

function makeController(env, options = {}) {
  return createImageWarmController({ win: env.win, now: env.clock.now, ...options });
}

function createFakeManager(options = {}) {
  const defs = [];
  const handles = [];
  const manager = {
    register: vi.fn((definition) => {
      if (options.registerThrows) throw new Error('register failed');
      if (options.registerNull) return null;
      defs.push(definition);
      const handle = {
        id: definition.id,
        report: vi.fn(() => {
          if (options.reportThrows) throw new Error('report failed');
        }),
        unregister: vi.fn(() => {
          if (options.unregisterThrows) throw new Error('unregister failed');
        }),
      };
      handles.push(handle);
      return handle;
    }),
  };
  return { manager, defs, handles };
}

function makeAsset(name, groupName = 'Cloth') {
  return {
    Name: name,
    DynamicGroupName: groupName,
    Group: { Name: groupName, Family: 'Female3DCG' },
    DynamicPreviewImage: () => '',
  };
}

function makeItems(prefix, count) {
  return Array.from({ length: count }, (_, index) => ({
    Asset: makeAsset(`${prefix}${index}`),
    Worn: false,
  }));
}

const TEST_CHARACTER = { CharacterID: 'C1', Tag: 'C1' };

function requestItems(env, controller, items, focusGroup = 'Cloth', C = TEST_CHARACTER) {
  env.win.DialogInventory = items;
  return controller.requestSelection({ C, items, focusGroup });
}

function finishSelection(env, controller) {
  let guard = 0;
  while (controller.getStats().selectionPending > 0) {
    if (env.idleCallbacks.size === 0) throw new Error('no idle callback scheduled during selection');
    env.nextIdle();
    guard += 1;
    if (guard > 100) throw new Error('selection did not finish');
  }
}

describe('image-warm controller exports and defaults', () => {
  it('creates a controller with the documented methods and empty stats', () => {
    const controller = createImageWarmController({});
    expect(typeof controller.requestSelection).toBe('function');
    expect(typeof controller.enqueue).toBe('function');
    expect(typeof controller.start).toBe('function');
    expect(typeof controller.clearPending).toBe('function');
    expect(typeof controller.dispose).toBe('function');
    expect(typeof controller.getStats).toBe('function');
    expect(controller.getStats()).toEqual(ZERO_STATS);
    expect(IMAGE_WARM_CACHE_ID).toBe('image-warm.images');
    expect(() => controller.dispose()).not.toThrow();
  });

  it('does not throw with no options at all', () => {
    const controller = createImageWarmController();
    expect(() => controller.enqueue(['Assets/Female3DCG/Cloth/Preview/Hoodie.png'])).not.toThrow();
    expect(() => controller.start()).not.toThrow();
    expect(() => controller.getStats()).not.toThrow();
    expect(() => controller.clearPending()).not.toThrow();
    expect(() => controller.dispose()).not.toThrow();
  });

  it('exposes selectPreviewUrls from the shared selection helper', () => {
    const env = createEnv();
    const items = makeItems('I', 3);
    expect(selectPreviewUrls(env.win, {}, items)).toEqual([
      'Assets/Female3DCG/Cloth/Preview/I0.png',
      'Assets/Female3DCG/Cloth/Preview/I1.png',
      'Assets/Female3DCG/Cloth/Preview/I2.png',
    ]);
  });
});

describe('image-warm incremental selection', () => {
  it('records a build request without synchronous URL work and inspects bounded batches per idle slice', () => {
    const env = createEnv();
    const controller = makeController(env);
    const items = makeItems('I', 20);
    env.win.AssetGetPreviewPath.mockClear();
    env.win.CharacterAppearanceItemIsHidden.mockClear();

    expect(requestItems(env, controller, items)).toBe(true);
    // No synchronous selection, URL construction or queue work in the request.
    expect(env.win.AssetGetPreviewPath).not.toHaveBeenCalled();
    expect(env.win.CharacterAppearanceItemIsHidden).not.toHaveBeenCalled();
    expect(env.win.DrawGetImage).not.toHaveBeenCalled();
    expect(controller.getStats()).toMatchObject({
      started: true,
      selectionPending: 20,
      pending: 0,
      warmed: 0,
      taskSlices: 0,
    });
    expect(env.idleCallbacks.size).toBe(1);
    expect(env.idleOptions()).toEqual([{ timeout: BCO_LIMITS.IMAGE_WARM_IDLE_TIMEOUT_MS }]);

    // Slice 1: one batch of WARMUP_SELECT_BATCH_ITEMS candidates.
    env.nextIdle();
    expect(env.win.AssetGetPreviewPath).toHaveBeenCalledTimes(BCO_LIMITS.WARMUP_SELECT_BATCH_ITEMS);
    expect(controller.getStats()).toMatchObject({
      selectionPending: 12,
      pending: BCO_LIMITS.WARMUP_SELECT_BATCH_ITEMS,
      warmed: 0,
      taskSlices: 1,
    });
    expect(env.idleCallbacks.size).toBe(1);

    // Slice 2: next batch.
    env.nextIdle();
    expect(controller.getStats()).toMatchObject({ selectionPending: 4, pending: 16 });
    // Slice 3: remaining candidates complete selection; queue now holds all 20.
    env.nextIdle();
    const afterSelection = controller.getStats();
    expect(afterSelection).toMatchObject({
      selectionPending: 0,
      pending: 20,
      warmed: 0,
      selectionCancelled: 0,
    });
    expect(afterSelection.taskSlices).toBe(3);
    expect(env.win.DrawGetImage).not.toHaveBeenCalled();

    // Next idle slice starts one URL (never more).
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/Female3DCG/Cloth/Preview/I0.png']);
    expect(controller.getStats()).toMatchObject({ pending: 19, warmed: 1, tracked: 1 });
  });

  it('keeps selection order, hidden/malformed/dynamic handling and duplicates identical to selectPreviewUrls', () => {
    const env = createEnv();
    env.win.CharacterAppearanceItemIsHidden.mockImplementation((name) => name === 'Hidden');
    const hidden = { Asset: makeAsset('Hidden') };
    const dynamic = {
      Asset: { ...makeAsset('Dynamic'), DynamicPreviewImage: (C) => `_${C ? C.Tag : 'none'}` },
    };
    const bad = { Asset: { Name: 42 } };
    const throwing = {
      Asset: {
        ...makeAsset('Throwing'),
        DynamicPreviewImage: () => {
          throw new Error('dynamic failed');
        },
      },
    };
    const items = [
      { Asset: makeAsset('First') },
      null,
      hidden,
      bad,
      { Asset: makeAsset('First') },
      dynamic,
      throwing,
      { Asset: makeAsset('Last', 'ClothLower') },
    ];
    const controller = makeController(env);
    expect(requestItems(env, controller, items, 'Cloth')).toBe(true);
    finishSelection(env, controller);
    const expected = selectPreviewUrls(env.win, { Tag: 'C1' }, items);
    expect(controller.getStats().pending).toBe(expected.length);
    expect(expected).toEqual([
      'Assets/Female3DCG/Cloth/Preview/First.png',
      'Assets/Female3DCG/Cloth/Preview/Dynamic_C1.png',
      'Assets/Female3DCG/ClothLower/Preview/Last.png',
    ]);
    // Warming starts with the first selected URL in display order.
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/Female3DCG/Cloth/Preview/First.png']);
  });

  it('caps selection at IMAGE_WARM_MAX_PER_BUILD candidates', () => {
    const env = createEnv();
    const controller = makeController(env);
    const items = makeItems('Item', 60);
    requestItems(env, controller, items, 'Cloth');
    finishSelection(env, controller);
    expect(controller.getStats().selectionPending).toBe(0);
    expect(controller.getStats().pending).toBe(BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD);
    expect(env.win.AssetGetPreviewPath).toHaveBeenCalledTimes(BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD);
  });

  it('ignores repeated requests for the exact same inventory reference', () => {
    const env = createEnv();
    const controller = makeController(env);
    const items = makeItems('I', 5);
    requestItems(env, controller, items, 'Cloth');
    expect(requestItems(env, controller, items, 'Cloth')).toBe(false);
    env.nextIdle();
    const callsAfterSlice = env.win.AssetGetPreviewPath.mock.calls.length;
    // Still in progress: another identical request is ignored.
    expect(requestItems(env, controller, items, 'Cloth')).toBe(false);
    expect(env.win.AssetGetPreviewPath.mock.calls.length).toBe(callsAfterSlice);
    finishSelection(env, controller);
    // Completed selection with the same array reference/context is a no-op.
    const pendingBefore = controller.getStats().pending;
    expect(requestItems(env, controller, items, 'Cloth')).toBe(false);
    expect(controller.getStats().pending).toBe(pendingBefore);
    expect(env.win.AssetGetPreviewPath).toHaveBeenCalledTimes(5);
  });

  it('rescans a new inventory array and cancels an unfinished selection', () => {
    const env = createEnv();
    const controller = makeController(env);
    const first = makeItems('A', 20);
    requestItems(env, controller, first, 'Cloth');
    env.nextIdle(); // 8 inspected, 12 pending, 8 queued
    expect(controller.getStats()).toMatchObject({ selectionPending: 12, pending: 8 });

    const second = makeItems('B', 4);
    expect(requestItems(env, controller, second, 'Cloth')).toBe(true);
    expect(controller.getStats()).toMatchObject({
      selectionPending: 4,
      selectionCancelled: 12,
      pending: 8, // same group: queued URLs stay and are deduplicated by enqueue
    });
    env.nextIdle();
    expect(controller.getStats()).toMatchObject({ selectionPending: 0, pending: 12 });
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/Female3DCG/Cloth/Preview/A0.png']);
  });

  it('drops stale queued URLs when the focus group changes', () => {
    const env = createEnv();
    const controller = makeController(env);
    const cloth = makeItems('Cloth', 20);
    requestItems(env, controller, cloth, 'Cloth');
    env.nextIdle();
    expect(controller.getStats()).toMatchObject({ selectionPending: 12, pending: 8 });

    const hairItems = [{ Asset: makeAsset('Hair1', 'Hair') }];
    env.win.AssetGetPreviewPath.mockClear();
    expect(requestItems(env, controller, hairItems, 'Hair')).toBe(true);
    const cancelled = controller.getStats();
    expect(cancelled.pending).toBe(0);
    expect(cancelled.selectionPending).toBe(1);
    expect(cancelled.selectionCancelled).toBe(12);
    finishSelection(env, controller);
    expect(controller.getStats().pending).toBe(1);
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/Female3DCG/Hair/Preview/Hair1.png']);
  });

  it('cancels stale work when the screen, module or inventory context changes', () => {
    const env = createEnv();
    const controller = makeController(env);
    const items = makeItems('I', 20);
    requestItems(env, controller, items, 'Cloth');
    env.nextIdle();
    expect(controller.getStats()).toMatchObject({ pending: 8, selectionPending: 12 });

    env.win.CurrentScreen = 'ChatRoom';
    env.nextIdle();
    const stale = controller.getStats();
    expect(stale).toMatchObject({
      pending: 0,
      selectionPending: 0,
      selectionCancelled: 12,
      tracked: 0,
      warmed: 0,
    });
    expect(env.requests).toEqual([]);
    expect(env.idleCallbacks.size).toBe(0);

    // Back on Appearance, a new build request is accepted again.
    env.win.CurrentScreen = 'Appearance';
    const fresh = makeItems('Fresh', 2);
    expect(requestItems(env, controller, fresh, 'Cloth')).toBe(true);
    finishSelection(env, controller);
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/Female3DCG/Cloth/Preview/Fresh0.png']);
  });

  it('treats a replaced DialogInventory array during selection as stale', () => {
    const env = createEnv();
    const controller = makeController(env);
    const items = makeItems('I', 20);
    requestItems(env, controller, items, 'Cloth');
    env.nextIdle();
    env.win.DialogInventory = makeItems('Other', 2);
    env.nextIdle();
    expect(controller.getStats()).toMatchObject({ pending: 0, selectionPending: 0, selectionCancelled: 12 });
    expect(env.requests).toEqual([]);
  });

  it('cancels stale queued work when the module changes before a warming step', () => {
    const env = createEnv();
    const controller = makeController(env);
    const items = makeItems('I', 2);
    requestItems(env, controller, items, 'Cloth');
    env.nextIdle(); // selection complete, 2 queued, one idle armed for warming
    expect(controller.getStats()).toMatchObject({ selectionPending: 0, pending: 2 });
    env.win.CurrentModule = 'Online';
    env.nextIdle();
    expect(controller.getStats()).toMatchObject({ pending: 0, selectionPending: 0, tracked: 0 });
    expect(env.requests).toEqual([]);
    expect(env.idleCallbacks.size).toBe(0);
  });

  it('rejects requests outside Character/Appearance or without items/helpers', () => {
    const env = createEnv();
    const controller = makeController(env);
    const items = makeItems('I', 2);
    env.win.CurrentModule = 'Online';
    env.win.DialogInventory = items;
    expect(controller.requestSelection({ C: {}, items, focusGroup: 'Cloth' })).toBe(false);
    env.win.CurrentModule = 'Character';
    env.win.CurrentScreen = 'Wardrobe';
    expect(controller.requestSelection({ C: {}, items, focusGroup: 'Cloth' })).toBe(false);
    env.win.CurrentScreen = 'Appearance';
    expect(controller.requestSelection({ C: {}, items: [], focusGroup: 'Cloth' })).toBe(false);
    expect(controller.requestSelection({ C: {}, items: 'nope', focusGroup: 'Cloth' })).toBe(false);
    expect(controller.requestSelection(null)).toBe(false);
    const noHelper = makeController(env);
    env.win.AssetGetPreviewPath = undefined;
    expect(noHelper.requestSelection({ C: {}, items, focusGroup: 'Cloth' })).toBe(false);
    noHelper.dispose();
    expect(env.idleCallbacks.size).toBe(0);
  });
});

describe('image-warm interaction pause and idle policy', () => {
  it('pauses selection and warming while the user interacts and resumes after the quiet window', () => {
    const env = createEnv();
    const controller = makeController(env);
    const items = makeItems('I', 3);
    requestItems(env, controller, items, 'Cloth');
    expect(env.idleCallbacks.size).toBe(1);

    env.fire('pointerdown');
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS]);
    expect(controller.getStats()).toMatchObject({ deferredInteraction: 1, selectionPending: 3 });
    expect(env.win.AssetGetPreviewPath).not.toHaveBeenCalled();

    env.clock.advance(700);
    env.nextTimer();
    // 50 ms of quiet remain: one more bounded wait, still no work.
    expect(env.timerDelays()).toEqual([50]);
    expect(env.win.AssetGetPreviewPath).not.toHaveBeenCalled();

    env.clock.advance(50);
    env.nextTimer();
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle();
    expect(controller.getStats()).toMatchObject({ selectionPending: 0, pending: 3, deferredInteraction: 2 });
    expect(env.requests).toEqual([]);
  });

  it('cancels an armed idle step when input arrives before it runs', () => {
    const env = createEnv();
    const controller = makeController(env);
    requestItems(env, controller, makeItems('I', 2), 'Cloth');
    const [id] = env.idleCallbacks.keys();
    env.fire('keydown');
    expect(env.win.cancelIdleCallback).toHaveBeenCalledWith(id);
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.win.AssetGetPreviewPath).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('defers while a screen is loading or the document is hidden', () => {
    const env = createEnv();
    const controller = makeController(env);
    requestItems(env, controller, makeItems('I', 2), 'Cloth');
    expect(env.idleCallbacks.size).toBe(1);

    env.win.ScreenIsLoading = true;
    env.nextIdle();
    expect(controller.getStats()).toMatchObject({ deferredBusy: 1, deferred: 1, selectionPending: 2 });
    expect(env.win.AssetGetPreviewPath).not.toHaveBeenCalled();
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS]);

    env.win.ScreenIsLoading = false;
    env.win.document = { hidden: true };
    env.nextTimer();
    expect(env.idleCallbacks.size).toBe(0);
    expect(controller.getStats()).toMatchObject({ deferredBusy: 2, deferred: 2 });
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS]);

    env.win.document = { hidden: false };
    env.nextTimer();
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle();
    expect(controller.getStats()).toMatchObject({ selectionPending: 0, pending: 2 });
    expect(env.win.AssetGetPreviewPath).toHaveBeenCalledTimes(2);
  });

  it('uses a smaller slice budget when idle time is short and defers when below the minimum', () => {
    const env = createEnv();
    const controller = makeController(env);
    env.win.AssetGetPreviewPath.mockImplementation(() => {
      env.clock.advance(1);
      return 'Assets/Female3DCG/Cloth/Preview/I.png';
    });
    const items = makeItems('I', 10);
    requestItems(env, controller, items, 'Cloth');
    // Budget is min(WARMUP_TASK_BUDGET_MS, timeRemaining) = 1.5 ms: stops after
    // the elapsed time exceeds it even though the batch target is 8.
    env.nextIdle({ didTimeout: false, timeRemaining: () => 1.5 });
    const inspected = env.win.AssetGetPreviewPath.mock.calls.length;
    expect(inspected).toBeGreaterThanOrEqual(2);
    expect(inspected).toBeLessThan(8);
    expect(controller.getStats().budgetExceeded).toBe(0);

    // No usable idle time left: defer without work and without a retry timer.
    const before = controller.getStats().selectionPending;
    env.nextIdle({ didTimeout: false, timeRemaining: () => 0.2 });
    expect(controller.getStats()).toMatchObject({
      selectionPending: before,
      deferredNoIdle: 1,
    });
    expect(env.win.AssetGetPreviewPath.mock.calls.length).toBe(inspected);
    expect(env.timerDelays()).toEqual([]);
    expect(env.idleCallbacks.size).toBe(0);

    // A fresh request (or start()) arms a new idle opportunity and resumes.
    controller.start();
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle();
    expect(controller.getStats().selectionPending).toBeLessThan(before);
  });

  it('adapts the selection batch down after an over-budget slice and grows it back when cheap', () => {
    const env = createEnv();
    const controller = makeController(env);
    let slow = true;
    env.win.AssetGetPreviewPath.mockImplementation((A) => {
      if (slow) {
        slow = false;
        env.clock.advance(10);
      }
      return `Assets/Female3DCG/Cloth/Preview/${A.Name}.png`;
    });
    const items = makeItems('I', 12);
    requestItems(env, controller, items, 'Cloth');

    // Slice 1 inspects one item, overruns 10 ms > 4 ms budget, halves 8 -> 4.
    env.nextIdle({ didTimeout: false, timeRemaining: () => 50 });
    expect(env.win.AssetGetPreviewPath).toHaveBeenCalledTimes(1);
    expect(controller.getStats().budgetExceeded).toBe(1);

    // Slice 2 is cheap: inspects the reduced batch of 4 and grows 4 -> 5.
    env.nextIdle({ didTimeout: false, timeRemaining: () => 50 });
    expect(env.win.AssetGetPreviewPath).toHaveBeenCalledTimes(5);

    // Slice 3 inspects the grown batch of 5 and grows 5 -> 6.
    env.nextIdle({ didTimeout: false, timeRemaining: () => 50 });
    expect(env.win.AssetGetPreviewPath).toHaveBeenCalledTimes(10);

    // Slice 4 inspects the final 2 of 12 (limit reached; 2 < batch target).
    env.nextIdle({ didTimeout: false, timeRemaining: () => 50 });
    expect(env.win.AssetGetPreviewPath).toHaveBeenCalledTimes(12);
    expect(controller.getStats()).toMatchObject({
      selectionPending: 0,
      pending: 12,
      budgetExceeded: 1,
    });
  });

  it('defers every didTimeout callback without work or timers, then resumes on a new request when genuine idle returns', () => {
    const env = createEnv();
    const controller = makeController(env);
    const items = makeItems('I', 12);
    requestItems(env, controller, items, 'Cloth');

    // Timeout-only idle callback: no genuine idle, so no work and no timer.
    env.nextIdle({ didTimeout: true, timeRemaining: () => 0 });
    expect(env.win.AssetGetPreviewPath).not.toHaveBeenCalled();
    expect(controller.getStats()).toMatchObject({
      selectionPending: 12,
      pending: 0,
      deferredNoIdle: 1,
      deferred: 1,
      taskSlices: 0,
      budgetExceeded: 0,
    });
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timerDelays()).toEqual([]);

    // The next DialogInventoryBuild request for the same inventory is still a
    // duplicate (no rescan) but re-arms one idle request.
    expect(requestItems(env, controller, items, 'Cloth')).toBe(false);
    expect(env.idleCallbacks.size).toBe(1);

    // It defers again while the browser offers only timeout callbacks.
    env.nextIdle({ didTimeout: true, timeRemaining: () => 0 });
    expect(controller.getStats()).toMatchObject({
      deferredNoIdle: 2,
      selectionPending: 12,
      taskSlices: 0,
    });
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timerDelays()).toEqual([]);

    // Genuine idle resumes selection with the normal adaptive batch.
    requestItems(env, controller, items, 'Cloth');
    env.nextIdle({ didTimeout: false, timeRemaining: () => 50 });
    expect(env.win.AssetGetPreviewPath).toHaveBeenCalledTimes(8);
    expect(controller.getStats()).toMatchObject({ selectionPending: 4, budgetExceeded: 0 });
    expect(env.idleCallbacks.size).toBe(1);
    controller.dispose();
  });
});

describe('image-warm enqueue validation, dedupe and bounds', () => {
  it('accepts only relative Assets/ and Icons/ paths and does not schedule work', () => {
    const env = createEnv();
    const controller = makeController(env, { maxPending: 20 });
    const urls = [
      'Assets/Female3DCG/Cloth/Preview/Hoodie.png',
      'Icons/Exit.png',
      'https://example.test/Assets/a.png',
      'http://example.test/Icons/a.png',
      '/Assets/a.png',
      'Assets\\a.png',
      'Assets/../secret.png',
      'Assets/Female3DCG/../../../x.png',
      'Other/a.png',
      'Assets//a.png',
      'Assets/a\u0000.png',
      '',
      42,
      null,
    ];
    expect(controller.enqueue(urls)).toBe(2);
    expect(controller.getStats().pending).toBe(2);
    expect(controller.getStats().warmed).toBe(0);
    expect(env.win.requestIdleCallback).not.toHaveBeenCalled();
    expect(env.win.setTimeout).not.toHaveBeenCalled();
    expect(env.requests).toEqual([]);
  });

  it('rejects string, null and non-iterable inputs', () => {
    const env = createEnv();
    const controller = makeController(env);
    expect(controller.enqueue('Assets/a.png')).toBe(0);
    expect(controller.enqueue(null)).toBe(0);
    expect(controller.enqueue(undefined)).toBe(0);
    expect(controller.enqueue(42)).toBe(0);
    expect(controller.enqueue({})).toBe(0);
    expect(controller.getStats().pending).toBe(0);
  });

  it('accepts any iterable and tolerates an iterable that throws mid-way', () => {
    const env = createEnv();
    const controller = makeController(env);
    expect(controller.enqueue(new Set(['Assets/a.png', 'Assets/b.png']))).toBe(2);
    function* broken() {
      yield 'Assets/c.png';
      throw new Error('iterator failed');
    }
    expect(() => controller.enqueue(broken())).not.toThrow();
    expect(controller.getStats().pending).toBe(3);
  });

  it('deduplicates pending and tracked URLs', () => {
    const env = createEnv();
    const controller = makeController(env);
    expect(controller.enqueue(['Assets/a.png', 'Assets/a.png'])).toBe(1);
    expect(controller.enqueue(['Assets/a.png'])).toBe(0);
    controller.start();
    env.nextIdle();
    expect(controller.getStats().tracked).toBe(1);
    expect(controller.enqueue(['Assets/a.png'])).toBe(0);
    expect(env.win.DrawGetImage).toHaveBeenCalledTimes(1);
  });

  it('stops adding at maxPending and counts dropped URLs as skippedBudget', () => {
    const env = createEnv();
    const controller = makeController(env, { maxPending: 2 });
    expect(controller.enqueue(['Assets/a.png', 'Assets/b.png', 'Assets/c.png', 'Assets/d.png'])).toBe(2);
    expect(controller.getStats().pending).toBe(2);
    expect(controller.getStats().skippedBudget).toBe(2);
  });

  it('bounds tracked plus pending URLs by maxEntries', () => {
    const env = createEnv();
    const controller = makeController(env, { maxEntries: 2, maxPending: 10 });
    expect(controller.enqueue(['Assets/a.png', 'Assets/b.png', 'Assets/c.png'])).toBe(2);
    expect(controller.getStats().tracked).toBe(0);
    expect(controller.getStats().trackLimit).toBe(2);
    expect(controller.getStats().skippedBudget).toBe(1);

    controller.start();
    env.nextIdle();
    expect(controller.getStats().tracked).toBe(1);
    expect(controller.getStats().pending).toBe(1);
    expect(controller.enqueue(['Assets/d.png'])).toBe(0);
    expect(controller.getStats().skippedBudget).toBe(2);
  });
});

describe('image-warm existing game cache entries', () => {
  it('skips URLs already known to DrawImageCache (loaded or loading) without requesting them', () => {
    const env = createEnv();
    env.cacheMap.set('Assets/loaded.png', env.makeEntry('Assets/loaded.png'));
    env.cacheMap.get('Assets/loaded.png').state = 'loaded';
    env.cacheMap.get('Assets/loaded.png').data = { width: 10, height: 10 };
    env.cacheMap.set('Assets/loading.png', env.makeEntry('Assets/loading.png'));
    const controller = makeController(env);
    expect(controller.enqueue(['Assets/loaded.png', 'Assets/loading.png', 'Assets/new.png'])).toBe(1);
    expect(controller.getStats().skippedExisting).toBe(2);
    expect(controller.getStats().pending).toBe(1);
    expect(controller.enqueue(['Assets/loaded.png', 'Assets/loading.png'])).toBe(0);
    expect(controller.getStats().skippedExisting).toBe(2);
    controller.start();
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/new.png']);
    expect(controller.getStats().skippedExisting).toBe(2);
  });

  it('falls back to cache.cache.get when ImageCache.has is absent', () => {
    const env = createEnv({ withCacheHas: false });
    env.cacheMap.set('Assets/loaded.png', env.makeEntry('Assets/loaded.png'));
    const controller = makeController(env);
    expect(controller.enqueue(['Assets/loaded.png', 'Assets/new.png'])).toBe(1);
    expect(controller.getStats().skippedExisting).toBe(1);
  });

  it('skips a URL that the game starts loading between enqueue and the idle step', () => {
    const env = createEnv();
    const controller = makeController(env);
    expect(controller.enqueue(['Assets/a.png', 'Assets/b.png'])).toBe(2);
    controller.start();
    env.cacheMap.set('Assets/a.png', env.makeEntry('Assets/a.png'));
    env.nextIdle();
    expect(env.requests).toEqual([]);
    expect(controller.getStats().skippedExisting).toBe(1);
    expect(controller.getStats().pending).toBe(1);
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/b.png']);
    expect(controller.getStats().warmed).toBe(1);
  });
});

describe('image-warm idle scheduling, loading and pacing', () => {
  it('loads one URL per idle callback with the documented timeout option', () => {
    const env = createEnv();
    const controller = makeController(env);
    expect(controller.enqueue(['Assets/a.png', 'Assets/b.png', 'Assets/c.png'])).toBe(3);
    controller.start();
    expect(controller.getStats().started).toBe(true);
    expect(env.win.requestIdleCallback).toHaveBeenCalledTimes(1);
    expect(env.idleOptions()).toEqual([{ timeout: BCO_LIMITS.IMAGE_WARM_IDLE_TIMEOUT_MS }]);
    expect(env.requests).toEqual([]);

    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(controller.getStats().warmed).toBe(1);
    expect(controller.getStats().pending).toBe(2);
    // No Promise on this entry: one paced retry timer is the fallback.
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS]);
  });

  it('waits for the previous image before starting the next and counts decoded bytes', () => {
    const env = createEnv();
    const controller = makeController(env);
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(controller.getStats().tracked).toBe(1);

    env.nextTimer(BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS);
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS]);

    env.complete('Assets/a.png', 100, 50);
    env.nextTimer(BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS);
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/b.png']);
    const stats = controller.getStats();
    expect(stats.loaded).toBe(1);
    expect(stats.estimatedLoadedBytes).toBe(100 * 50 * 4);
    expect(stats.warmed).toBe(2);
    expect(stats.tracked).toBe(2);
    expect(stats.pending).toBe(0);

    // getStats() resolves outcomes even when no further step runs, clears the
    // await wait and leaves no timers or idle callbacks behind.
    env.complete('Assets/b.png', 10, 20);
    expect(controller.getStats().loaded).toBe(2);
    expect(controller.getStats().estimatedLoadedBytes).toBe(100 * 50 * 4 + 10 * 20 * 4);
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timers.size).toBe(0);
  });

  it('uses the game entry loaded() Promise instead of polling when available', async () => {
    const env = createEnv({ withPromise: true });
    const controller = makeController(env, { awaitTimeoutMs: 5000 });
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png']);
    const entryA = env.cacheMap.get('Assets/a.png');
    expect(entryA.loaded).toHaveBeenCalledTimes(1);
    // Only the single bounded await timeout is armed; no 100 ms polling timer.
    expect(env.timerDelays()).toEqual([5000]);
    expect(env.idleCallbacks.size).toBe(0);

    env.complete('Assets/a.png', 100, 50);
    await flushMicrotasks();
    expect(env.timers.size).toBe(0);
    expect(controller.getStats()).toMatchObject({ loaded: 1, pending: 1, tracked: 1 });
    // Completion scheduled the next idle slice through the Promise.
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/b.png']);
    env.complete('Assets/b.png', 10, 20);
    await flushMicrotasks();
    const stats = controller.getStats();
    expect(stats).toMatchObject({ loaded: 2, warmed: 2, pending: 0, tracked: 2 });
    expect(stats.estimatedLoadedBytes).toBe(100 * 50 * 4 + 10 * 20 * 4);
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timers.size).toBe(0);
  });

  it('resolves a failed loaded() Promise as failed and continues the queue', async () => {
    const env = createEnv({ withPromise: true });
    const controller = makeController(env, { awaitTimeoutMs: 5000 });
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    env.fail('Assets/a.png');
    await flushMicrotasks();
    expect(controller.getStats()).toMatchObject({ failed: 1, loaded: 0, pending: 1 });
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/b.png']);
    expect(controller.enqueue(['Assets/a.png'])).toBe(0);
  });

  it('falls back to the paced retry timer when loaded() throws or is unavailable', () => {
    const env = createEnv();
    env.win.DrawGetImage = vi.fn((url) => {
      env.requests.push(url);
      let entry = env.cacheMap.get(url);
      if (!entry) {
        entry = env.makeEntry(url);
        entry.loaded = undefined;
        env.cacheMap.set(url, entry);
      }
      return undefined;
    });
    const controller = makeController(env);
    controller.enqueue(['Assets/no-promise.png']);
    controller.start();
    env.nextIdle();
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS]);

    const env2 = createEnv({ withPromise: true });
    env2.win.DrawGetImage = vi.fn((url) => {
      env2.requests.push(url);
      let entry = env2.cacheMap.get(url);
      if (!entry) {
        entry = env2.makeEntry(url);
        entry.loaded = () => {
          throw new Error('loaded failed');
        };
        env2.cacheMap.set(url, entry);
      }
      return undefined;
    });
    const controller2 = makeController(env2);
    controller2.enqueue(['Assets/throwing-loaded.png']);
    controller2.start();
    env2.nextIdle();
    expect(env2.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS]);
  });

  it('starts the next URL right away on the next idle when the game entry is already done', () => {
    const env = createEnv({ autoComplete: { width: 10, height: 10 } });
    const controller = makeController(env);
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(controller.getStats()).toMatchObject({ loaded: 1, deferred: 0 });
    expect(env.idleCallbacks.size).toBe(1);
    expect(env.timers.size).toBe(0);

    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/b.png']);
    expect(controller.getStats()).toMatchObject({ loaded: 2, estimatedLoadedBytes: 2 * 10 * 10 * 4 });
    expect(env.idleCallbacks.size).toBe(0);
  });

  it('does not schedule a second handle when start() is called repeatedly', () => {
    const env = createEnv();
    const controller = makeController(env);
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    controller.start();
    expect(env.win.requestIdleCallback).toHaveBeenCalledTimes(1);
    controller.start();
    expect(env.win.requestIdleCallback).toHaveBeenCalledTimes(1);
  });

  it('start() does nothing when the queue is empty', () => {
    const env = createEnv();
    const controller = makeController(env);
    controller.start();
    expect(controller.getStats().started).toBe(false);
    expect(env.win.requestIdleCallback).not.toHaveBeenCalled();
    expect(env.win.setTimeout).not.toHaveBeenCalled();
  });

  it('stops waiting for a stuck image after awaitTimeoutMs and starts the next URL', () => {
    const env = createEnv();
    const controller = makeController(env, { awaitTimeoutMs: 500 });
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    expect(controller.getStats().timedOut).toBe(0);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS]);

    // Still inside the wait window: retry timer only, no new URL.
    env.clock.advance(499);
    env.nextTimer(BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS);
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(controller.getStats().timedOut).toBe(0);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS]);

    // Wait window elapsed: abandon the wait, keep the URL tracked and start b.
    env.clock.advance(1);
    env.nextTimer(BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS);
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/b.png']);
    expect(controller.getStats()).toMatchObject({
      timedOut: 1,
      loaded: 0,
      failed: 0,
      warmed: 2,
      pending: 0,
      tracked: 2,
    });

    // a.png completing later does not change timed-out accounting and is never
    // requested again.
    env.complete('Assets/a.png', 10, 10);
    expect(controller.getStats().loaded).toBe(0);
    expect(controller.getStats().timedOut).toBe(1);
    controller.enqueue(['Assets/a.png']);
    expect(controller.getStats().pending).toBe(0);
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/b.png']);
    controller.dispose();
    expect(controller.getStats().timedOut).toBe(0);
  });

  it('marks a stalled loaded() Promise timedOut after the single timeout and never re-requests it', async () => {
    const env = createEnv({ withPromise: true });
    const controller = makeController(env, { awaitTimeoutMs: 500 });
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    expect(env.timerDelays()).toEqual([500]);
    env.nextTimer(500);
    expect(controller.getStats()).toMatchObject({ timedOut: 1, pending: 1 });
    expect(env.idleCallbacks.size).toBe(1);

    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/b.png']);
    // A late Promise settlement is ignored (token invalidated).
    env.complete('Assets/a.png', 10, 10);
    await flushMicrotasks();
    expect(controller.getStats()).toMatchObject({ timedOut: 1, loaded: 0 });
    expect(controller.getStats().tracked).toBe(2);
    controller.dispose();
  });

  it('uses DrawImageCache.get when DrawGetImage is missing', () => {
    const env = createEnv({ withDrawGetImage: false });
    const controller = makeController(env);
    controller.enqueue(['Assets/a.png']);
    controller.start();
    env.nextIdle();
    expect(env.drawImageCache.get).toHaveBeenCalledTimes(1);
    expect(env.drawImageCache.get).toHaveBeenCalledWith('Assets/a.png');
    expect(env.requests).toEqual(['Assets/a.png']);
  });

  it('does not pace when the image cache map is unreadable', () => {
    const env = createEnv({ withCacheMap: false });
    const controller = makeController(env);
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(controller.getStats().warmed).toBe(1);
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/b.png']);
  });
});

describe('image-warm budget, failures and errors', () => {
  it('caps estimated decoded bytes and drops remaining queued URLs', () => {
    const env = createEnv();
    const controller = makeController(env, { maxEstimatedBytes: 1000 });
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    env.complete('Assets/a.png', 20, 20); // 1600 bytes > 1000 cap
    env.nextTimer(BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS);
    env.nextIdle();
    const stats = controller.getStats();
    expect(stats.estimatedLoadedBytes).toBe(1000);
    expect(stats.maxEstimatedBytes).toBe(1000);
    expect(stats.loaded).toBe(1);
    expect(stats.pending).toBe(0);
    expect(stats.skippedBudget).toBe(1);
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timers.size).toBe(0);
  });

  it('stops accepting new URLs after the byte cap is reached', () => {
    const env = createEnv();
    const controller = makeController(env, { maxEstimatedBytes: 100 });
    controller.enqueue(['Assets/a.png']);
    controller.start();
    env.nextIdle();
    env.complete('Assets/a.png', 10, 10); // 400 > 100 -> clamped
    expect(controller.getStats().estimatedLoadedBytes).toBe(100);
    expect(controller.enqueue(['Assets/b.png'])).toBe(0);
    expect(controller.getStats().skippedBudget).toBe(1);
  });

  it('ignores invalid data dimensions when estimating bytes', () => {
    const env = createEnv();
    const controller = makeController(env);
    controller.enqueue(['Assets/a.png']);
    controller.start();
    env.nextIdle();
    env.complete('Assets/a.png', 0, 50);
    expect(controller.getStats().loaded).toBe(1);
    expect(controller.getStats().estimatedLoadedBytes).toBe(0);

    const env2 = createEnv();
    const controller2 = makeController(env2);
    controller2.enqueue(['Assets/a.png']);
    controller2.start();
    env2.nextIdle();
    const entry = env2.cacheMap.get('Assets/a.png');
    entry.data = { width: Number.NaN, height: 50 };
    entry.state = 'loaded';
    expect(controller2.getStats().loaded).toBe(1);
    expect(controller2.getStats().estimatedLoadedBytes).toBe(0);
  });

  it('counts failed image loads without retrying and continues with the queue', () => {
    const env = createEnv();
    const controller = makeController(env);
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    env.fail('Assets/a.png');
    env.nextTimer(BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS);
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/b.png']);
    expect(controller.getStats().failed).toBe(1);
    expect(controller.getStats().loaded).toBe(0);
    expect(controller.enqueue(['Assets/a.png'])).toBe(0);
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/b.png']);
  });

  it('counts a throwing DrawGetImage as an error and continues', () => {
    const env = createEnv();
    env.win.DrawGetImage.mockImplementationOnce(() => {
      throw new Error('loader failed');
    });
    const controller = makeController(env);
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    expect(env.requests).toEqual([]);
    const stats = controller.getStats();
    expect(stats.errors).toBe(1);
    expect(stats.failed).toBe(1);
    expect(stats.warmed).toBe(1);
    expect(stats.tracked).toBe(1);
    expect(stats.pending).toBe(1);
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/b.png']);
    expect(controller.getStats().warmed).toBe(2);
  });

  it('tolerates throwing game cache getters and counts the error', () => {
    const env = createEnv();
    env.drawImageCache.has = vi.fn(() => {
      throw new Error('has failed');
    });
    const controller = makeController(env);
    expect(() => controller.enqueue(['Assets/a.png'])).not.toThrow();
    expect(controller.getStats().errors).toBe(1);
    expect(controller.getStats().pending).toBe(1);
    controller.start();
    expect(() => env.nextIdle()).not.toThrow();
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(controller.getStats().errors).toBeGreaterThanOrEqual(2);
  });

  it('counts per-step outcome errors without throwing', () => {
    const env = createEnv();
    const controller = makeController(env);
    controller.enqueue(['Assets/a.png']);
    controller.start();
    env.nextIdle();
    const entry = env.cacheMap.get('Assets/a.png');
    entry.isLoaded = () => {
      throw new Error('bad entry');
    };
    expect(() => controller.getStats()).not.toThrow();
    expect(controller.getStats().errors).toBeGreaterThanOrEqual(1);
  });
});

describe('image-warm busy deferral (ScreenIsLoading) and missing APIs', () => {
  it('defers with one retry timer while ScreenIsLoading is true and consumes no URL', () => {
    const env = createEnv();
    const controller = makeController(env);
    controller.enqueue(['Assets/a.png']);
    controller.start();
    env.win.ScreenIsLoading = true;
    env.nextIdle();
    expect(env.requests).toEqual([]);
    expect(controller.getStats()).toMatchObject({
      pending: 1,
      warmed: 0,
      deferred: 1,
      deferredBusy: 1,
    });
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS]);

    // Still busy when the retry fires: one more bounded wait, no idle work.
    env.nextTimer(BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS);
    expect(env.idleCallbacks.size).toBe(0);
    expect(controller.getStats()).toMatchObject({ deferred: 2, deferredBusy: 2 });
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS]);

    env.win.ScreenIsLoading = false;
    env.nextTimer(BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS);
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(controller.getStats().warmed).toBe(1);
    // Pacing for the loading image uses the fallback retry timer, not a deferral.
    expect(controller.getStats().deferred).toBe(2);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS]);
  });

  it('falls back to the lexical ScreenIsLoading value when the window value is not boolean', () => {
    const env = createEnv();
    env.win.ScreenIsLoading = undefined;
    const hadGlobal = Object.prototype.hasOwnProperty.call(globalThis, 'ScreenIsLoading');
    const previous = globalThis.ScreenIsLoading;
    const controller = makeController(env);
    globalThis.ScreenIsLoading = true;
    try {
      controller.enqueue(['Assets/a.png']);
      controller.start();
      expect(env.idleCallbacks.size).toBe(0);
      expect(controller.getStats()).toMatchObject({ deferredBusy: 1, pending: 1 });
      expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS]);
    } finally {
      globalThis.ScreenIsLoading = false;
      controller.dispose();
      if (hadGlobal) globalThis.ScreenIsLoading = previous;
      else delete globalThis.ScreenIsLoading;
    }
  });

  it('marks unavailable and stops when no loader exists', () => {
    const env = createEnv({ withDrawGetImage: false, withImageCache: false });
    const controller = makeController(env);
    expect(controller.enqueue(['Assets/a.png', 'Assets/b.png'])).toBe(2);
    controller.start();
    expect(() => env.nextIdle()).not.toThrow();
    expect(controller.getStats()).toEqual({
      ...ZERO_STATS,
      started: true,
      unavailable: true,
      skippedBudget: 2,
      taskSlices: 1,
    });
    expect(env.idleCallbacks.size).toBe(0);
    expect(controller.enqueue(['Assets/c.png'])).toBe(0);
  });

  it('marks unavailable and runs no timer work slices when requestIdleCallback is missing', () => {
    const env = createEnv({ withIdle: false });
    const controller = makeController(env);
    expect(controller.enqueue(['Assets/a.png'])).toBe(1);
    controller.start();
    expect(env.timerDelays()).toEqual([]);
    expect(env.requests).toEqual([]);
    expect(controller.getStats()).toMatchObject({
      started: true,
      unavailable: true,
      pending: 0,
      skippedBudget: 1,
      taskSlices: 0,
    });
  });

  it('stops gracefully when no timer or idle API is usable', () => {
    const env = createEnv({ withIdle: false, withTimeout: false });
    const controller = makeController(env);
    controller.enqueue(['Assets/a.png']);
    controller.start();
    expect(controller.getStats()).toMatchObject({ unavailable: true, pending: 0, skippedBudget: 1 });
  });

  it('stops gracefully when a busy retry is needed but setTimeout is missing', () => {
    const env = createEnv({ withTimeout: false });
    const controller = makeController(env);
    controller.enqueue(['Assets/a.png']);
    controller.start();
    env.win.ScreenIsLoading = true;
    expect(() => env.nextIdle()).not.toThrow();
    expect(controller.getStats()).toMatchObject({
      unavailable: true,
      pending: 0,
      deferredBusy: 1,
      skippedBudget: 1,
    });
  });

  it('marks unavailable and runs no timer work slices when requestIdleCallback throws', () => {
    const env = createEnv();
    env.win.requestIdleCallback.mockImplementationOnce(() => {
      throw new Error('idle unavailable');
    });
    const controller = makeController(env);
    controller.enqueue(['Assets/a.png']);
    controller.start();
    expect(env.timerDelays()).toEqual([]);
    expect(env.requests).toEqual([]);
    expect(controller.getStats()).toMatchObject({
      unavailable: true,
      pending: 0,
      skippedBudget: 1,
      taskSlices: 0,
    });
  });

  it('tolerates a throwing loader lookup (DrawImageCache getter throws)', () => {
    const env = createEnv();
    delete env.win.DrawGetImage;
    Object.defineProperty(env.win, 'DrawImageCache', {
      configurable: true,
      get() {
        throw new Error('hostile getter');
      },
    });
    const controller = makeController(env);
    expect(() => controller.enqueue(['Assets/a.png'])).not.toThrow();
    controller.start();
    if (env.idleCallbacks.size > 0) env.nextIdle();
    expect(controller.getStats().unavailable).toBe(true);
    expect(controller.getStats().pending).toBe(0);
  });
});

describe('image-warm clearPending and dispose lifecycle', () => {
  it('clearPending cancels the pending idle handle and clears selection/queue only', () => {
    const env = createEnv({ autoComplete: { width: 10, height: 10 } });
    const controller = makeController(env);
    controller.enqueue(['Assets/a.png', 'Assets/b.png', 'Assets/c.png']);
    controller.start();
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(controller.getStats().loaded).toBe(1);
    expect(env.idleCallbacks.size).toBe(1);
    const [id] = env.idleCallbacks.keys();

    controller.clearPending();
    expect(env.win.cancelIdleCallback).toHaveBeenCalledWith(id);
    expect(env.idleCallbacks.size).toBe(0);
    expect(controller.getStats().pending).toBe(0);
    expect(controller.getStats().loaded).toBe(1);
    expect(controller.getStats().estimatedLoadedBytes).toBe(400);

    expect(controller.enqueue(['Assets/d.png'])).toBe(1);
    controller.start();
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/d.png']);
  });

  it('clearPending cancels pending selection and an active await retry timer', () => {
    const env = createEnv();
    const controller = makeController(env);
    requestItems(env, controller, makeItems('I', 2), 'Cloth');
    expect(controller.getStats().selectionPending).toBe(2);
    controller.clearPending();
    expect(controller.getStats()).toMatchObject({ selectionPending: 0, pending: 0 });
    expect(env.idleCallbacks.size).toBe(0);

    const env2 = createEnv();
    const controller2 = makeController(env2);
    controller2.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller2.start();
    env2.nextIdle();
    expect(env2.timers.size).toBe(1);
    const [id, timerEntry] = env2.timers.entries().next().value;
    controller2.clearPending();
    expect(env2.win.clearTimeout).toHaveBeenCalledWith(id);
    expect(env2.timers.size).toBe(0);
    expect(controller2.getStats().pending).toBe(0);
    timerEntry.cb();
    expect(env2.idleCallbacks.size).toBe(0);
    expect(env2.requests).toEqual(['Assets/a.png']);
  });

  it('dispose cancels a pending idle callback, removes listeners, resets stats and is idempotent', () => {
    const env = createEnv();
    const controller = makeController(env);
    controller.enqueue(['Assets/a.png']);
    controller.start();
    expect(env.idleCallbacks.size).toBe(1);
    const [id, entry] = env.idleCallbacks.entries().next().value;

    controller.dispose();
    expect(env.win.cancelIdleCallback).toHaveBeenCalledTimes(1);
    expect(env.win.cancelIdleCallback).toHaveBeenCalledWith(id);
    expect(env.idleCallbacks.size).toBe(0);
    expect(controller.getStats()).toEqual(ZERO_STATS);
    expect(env.win.removeEventListener).toHaveBeenCalledTimes(4);

    entry.cb({ didTimeout: false, timeRemaining: () => 50 });
    expect(env.requests).toEqual([]);
    expect(env.win.requestIdleCallback).toHaveBeenCalledTimes(1);
    expect(controller.enqueue(['Assets/b.png'])).toBe(0);
    controller.start();
    expect(env.win.requestIdleCallback).toHaveBeenCalledTimes(1);

    controller.dispose();
    expect(env.win.cancelIdleCallback).toHaveBeenCalledTimes(1);
  });

  it('dispose cancels an await retry timer and drops tracked state', () => {
    const env = createEnv();
    const controller = makeController(env);
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    expect(env.timers.size).toBe(1);
    const [id, timerEntry] = env.timers.entries().next().value;

    controller.dispose();
    expect(env.win.clearTimeout).toHaveBeenCalledWith(id);
    expect(env.timers.size).toBe(0);
    expect(controller.getStats()).toEqual(ZERO_STATS);
    timerEntry.cb();
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.requests).toEqual(['Assets/a.png']);
  });
});

describe('image-warm cache manager integration', () => {
  it('reports selection-pending and queued work so clearRoomScoped cancels warming before the first idle step', () => {
    const env = createEnv();
    const manager = createCacheManager({ now: () => 1000 });
    const controller = makeController(env, { cacheManager: manager });
    const items = makeItems('I', 5);
    requestItems(env, controller, items, 'Cloth');
    const imagesOf = () =>
      manager.snapshot().categories.find((category) => category.id === 'images');
    expect(imagesOf().caches[0]).toMatchObject({
      id: IMAGE_WARM_CACHE_ID,
      bytes: 0,
      entries: 5,
    });

    manager.clearRoomScoped();
    expect(controller.getStats()).toMatchObject({
      pending: 0,
      tracked: 0,
      selectionPending: 0,
      taskSlices: 0,
    });
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.win.cancelIdleCallback).toHaveBeenCalled();
    expect(imagesOf().caches[0]).toMatchObject({ bytes: 0, entries: 0 });
    expect(imagesOf().bytes).toBe(0);
    expect(env.win.DrawImageCache.delete).not.toHaveBeenCalled();
    expect(env.win.DrawImageCache.clear).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('reports queued URLs so clearRoomScoped cancels warming before the first idle step', () => {
    const env = createEnv();
    const manager = createCacheManager({ now: () => 1000 });
    const controller = makeController(env, { cacheManager: manager });
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    const imagesOf = () =>
      manager.snapshot().categories.find((category) => category.id === 'images');
    expect(imagesOf().caches[0]).toMatchObject({ id: IMAGE_WARM_CACHE_ID, bytes: 0, entries: 2 });

    manager.clearRoomScoped();
    expect(controller.getStats().pending).toBe(0);
    expect(controller.getStats().tracked).toBe(0);
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.win.cancelIdleCallback).toHaveBeenCalled();
    expect(imagesOf().caches[0]).toMatchObject({ bytes: 0, entries: 0 });
    expect(env.win.DrawImageCache.delete).not.toHaveBeenCalled();
    expect(env.win.DrawImageCache.clear).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('registers under the images category and reports bytes and entries', () => {
    const env = createEnv();
    const fake = createFakeManager();
    const controller = makeController(env, { cacheManager: fake.manager });
    expect(fake.manager.register).toHaveBeenCalledTimes(1);
    const def = fake.defs[0];
    expect(def).toMatchObject({
      id: IMAGE_WARM_CACHE_ID,
      category: 'images',
      priority: 1,
      scope: 'room',
    });
    expect(def.getStats()).toEqual({ bytes: 0, entries: 0, hits: 0, misses: 0, evictions: 0 });

    controller.enqueue(['Assets/a.png']);
    controller.start();
    env.nextIdle();
    expect(fake.handles[0].report).toHaveBeenLastCalledWith(0, 1);

    env.complete('Assets/a.png', 100, 50);
    expect(controller.getStats().loaded).toBe(1);
    expect(fake.handles[0].report).toHaveBeenLastCalledWith(100 * 50 * 4, 1);
    expect(def.getStats()).toEqual({
      bytes: 100 * 50 * 4,
      entries: 1,
      hits: 0,
      misses: 0,
      evictions: 0,
    });
  });

  it('manager trimTo/clear drop BCO selection/queue/tracking only', () => {
    const env = createEnv();
    const fake = createFakeManager();
    const controller = makeController(env, { cacheManager: fake.manager });
    const def = fake.defs[0];
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    env.complete('Assets/a.png', 10, 10);
    expect(controller.getStats().estimatedLoadedBytes).toBe(400);
    expect(controller.getStats().pending).toBe(1);

    def.trimTo(0);
    expect(controller.getStats()).toMatchObject({
      pending: 0,
      tracked: 0,
      estimatedLoadedBytes: 0,
      loaded: 1,
    });
    expect(fake.handles[0].report).toHaveBeenLastCalledWith(0, 0);
    expect(env.drawImageCache.delete).not.toHaveBeenCalled();
    expect(env.drawImageCache.clear).not.toHaveBeenCalled();
    for (const entry of env.cacheMap.values()) expect(entry.unload).not.toHaveBeenCalled();
    expect(env.timers.size).toBe(0);
    expect(env.idleCallbacks.size).toBe(0);
    expect(def.getStats().evictions).toBe(1);

    expect(controller.enqueue(['Assets/c.png'])).toBe(1);
    controller.start();
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/c.png']);

    def.clear();
    expect(controller.getStats()).toMatchObject({ pending: 0, tracked: 0 });
    expect(def.getStats().bytes).toBe(0);
    expect(env.drawImageCache.delete).not.toHaveBeenCalled();
  });

  it('unregisters on dispose and tolerates a throwing manager handle', () => {
    const env = createEnv();
    const fake = createFakeManager({ reportThrows: true, unregisterThrows: true });
    const controller = makeController(env, { cacheManager: fake.manager });
    controller.enqueue(['Assets/a.png']);
    controller.start();
    expect(() => env.nextIdle()).not.toThrow();
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(() => controller.dispose()).not.toThrow();
    expect(fake.handles[0].unregister).toHaveBeenCalledTimes(1);
    expect(() => controller.dispose()).not.toThrow();
    expect(fake.handles[0].unregister).toHaveBeenCalledTimes(1);
  });

  it('tolerates missing, throwing or null-returning cache managers', () => {
    for (const cacheManager of [
      null,
      undefined,
      {},
      { register: () => { throw new Error('register failed'); } },
      { register: () => null },
    ]) {
      const env = createEnv();
      const controller = makeController(env, { cacheManager });
      expect(controller.enqueue(['Assets/a.png'])).toBe(1);
      controller.start();
      env.nextIdle();
      expect(controller.getStats().warmed).toBe(1);
      controller.dispose();
    }
  });
});

describe('image-warm shared resource safety', () => {
  it('never mutates or deletes game image cache entries and never calls Image/decode', () => {
    const env = createEnv();
    const controller = makeController(env);
    const originalAdd = env.cacheMap.set.bind(env.cacheMap);
    const setSpy = vi.fn((url, entry) => originalAdd(url, entry));
    env.cacheMap.set = setSpy;

    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    env.complete('Assets/a.png', 10, 10);
    env.nextTimer(BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS);
    env.nextIdle();
    env.complete('Assets/b.png', 10, 10);
    expect(controller.getStats().loaded).toBe(2);

    expect(setSpy).toHaveBeenCalledTimes(2);
    expect(env.drawImageCache.delete).not.toHaveBeenCalled();
    expect(env.drawImageCache.clear).not.toHaveBeenCalled();
    for (const entry of env.cacheMap.values()) {
      expect(entry.unload).not.toHaveBeenCalled();
      expect(entry.data).toEqual({ width: 10, height: 10 });
      expect(entry.state).toBe('loaded');
    }
    controller.dispose();
    expect(env.cacheMap.size).toBe(2);
    expect(env.drawImageCache.delete).not.toHaveBeenCalled();
  });

  it('never loads synchronously from requestSelection or enqueue (idle-only warming)', () => {
    const env = createEnv();
    const controller = makeController(env);
    const items = makeItems('I', 2);
    requestItems(env, controller, items, 'Cloth');
    expect(env.win.AssetGetPreviewPath).not.toHaveBeenCalled();
    expect(env.win.DrawGetImage).not.toHaveBeenCalled();
    expect(env.drawImageCache.get).not.toHaveBeenCalled();
    env.nextIdle(); // selection slice only
    expect(env.win.DrawGetImage).not.toHaveBeenCalled();
    expect(controller.getStats()).toMatchObject({ selectionPending: 0, pending: 2 });
    env.nextIdle(); // first warming slice
    expect(env.win.DrawGetImage).toHaveBeenCalledTimes(1);
  });
});
