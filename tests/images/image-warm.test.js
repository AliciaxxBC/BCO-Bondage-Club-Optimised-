import { describe, it, expect, vi } from 'vitest';
import { BCO_LIMITS } from '../../src/shared/constants.js';
import {
  IMAGE_WARM_CACHE_ID,
  createImageWarmController,
} from '../../src/optimisations/images/index.js';
import { createCacheManager } from '../../src/shared/cache-manager.js';

const BASE_STATS = {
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
};

/**
 * Fake R135-shaped window with controllable idle callbacks, timeouts and a
 * DrawImageCache whose entries stay 'loading' until a test completes them.
 */
function createEnv(options = {}) {
  const {
    withIdle = true,
    withTimeout = true,
    withDrawGetImage = true,
    withImageCache = true,
    withCacheMap = true,
    withCacheHas = true,
    autoComplete = null, // null | { width, height } | 'fail'
  } = options;
  let nextId = 1;
  const idleCallbacks = new Map();
  const timers = new Map();
  const entries = new Map();
  const requests = [];

  const makeEntry = (state = 'loading', data = null) => ({
    state,
    data,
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
    unload: vi.fn(() => {
      throw new Error('controller must not unload game cache entries');
    }),
  });

  const cacheMap = withCacheMap ? new Map() : undefined;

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
          entry = makeEntry('loading');
          cacheMap.set(url, entry);
        }
        return entry;
      }
      return null;
    });
  }

  const win = { ScreenIsLoading: false };
  if (withDrawGetImage) {
    win.DrawGetImage = vi.fn((url) => {
      requests.push(url);
      if (!cacheMap) return undefined;
      let entry = cacheMap.get(url);
      if (!entry) {
        entry = makeEntry('loading');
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

  return {
    win,
    entries,
    requests,
    cacheMap,
    drawImageCache,
    idleCallbacks,
    timers,
    makeEntry,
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
    complete(url, width = 100, height = 50) {
      const entry = cacheMap ? cacheMap.get(url) : entries.get(url);
      if (!entry) throw new Error(`no entry for ${url}`);
      entry.data = { width, height };
      entry.state = 'loaded';
    },
    fail(url) {
      const entry = cacheMap ? cacheMap.get(url) : entries.get(url);
      if (!entry) throw new Error(`no entry for ${url}`);
      entry.state = 'failed';
    },
  };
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

describe('image-warm controller exports and defaults', () => {
  it('creates a controller with the documented methods and empty stats', () => {
    const controller = createImageWarmController({});
    expect(typeof controller.enqueue).toBe('function');
    expect(typeof controller.start).toBe('function');
    expect(typeof controller.clearPending).toBe('function');
    expect(typeof controller.dispose).toBe('function');
    expect(typeof controller.getStats).toBe('function');
    expect(controller.getStats()).toEqual(BASE_STATS);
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
});

describe('image-warm enqueue validation, dedupe and bounds', () => {
  it('accepts only relative Assets/ and Icons/ paths', () => {
    const env = createEnv();
    const controller = createImageWarmController({ win: env.win, maxPending: 20 });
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
    const controller = createImageWarmController({ win: env.win });
    expect(controller.enqueue('Assets/a.png')).toBe(0);
    expect(controller.enqueue(null)).toBe(0);
    expect(controller.enqueue(undefined)).toBe(0);
    expect(controller.enqueue(42)).toBe(0);
    expect(controller.enqueue({})).toBe(0);
    expect(controller.getStats().pending).toBe(0);
  });

  it('accepts any iterable and tolerates an iterable that throws mid-way', () => {
    const env = createEnv();
    const controller = createImageWarmController({ win: env.win });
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
    const controller = createImageWarmController({ win: env.win });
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
    const controller = createImageWarmController({ win: env.win, maxPending: 2 });
    expect(controller.enqueue(['Assets/a.png', 'Assets/b.png', 'Assets/c.png', 'Assets/d.png'])).toBe(2);
    expect(controller.getStats().pending).toBe(2);
    expect(controller.getStats().skippedBudget).toBe(2);
  });

  it('bounds tracked plus pending URLs by maxEntries', () => {
    const env = createEnv();
    const controller = createImageWarmController({ win: env.win, maxEntries: 2, maxPending: 10 });
    expect(controller.enqueue(['Assets/a.png', 'Assets/b.png', 'Assets/c.png'])).toBe(2);
    expect(controller.getStats().tracked).toBe(0);
    expect(controller.getStats().trackLimit).toBe(2);
    expect(controller.getStats().skippedBudget).toBe(1);

    // One queued URL starts loading: tracked 1 + pending 1 = 2, no room yet.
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
    env.cacheMap.set('Assets/loaded.png', env.makeEntry('loaded', { width: 10, height: 10 }));
    env.cacheMap.set('Assets/loading.png', env.makeEntry('loading'));
    const controller = createImageWarmController({ win: env.win });
    expect(controller.enqueue(['Assets/loaded.png', 'Assets/loading.png', 'Assets/new.png'])).toBe(1);
    expect(controller.getStats().skippedExisting).toBe(2);
    expect(controller.getStats().pending).toBe(1);
    // Re-enqueueing the skipped URLs still does not request them.
    expect(controller.enqueue(['Assets/loaded.png', 'Assets/loading.png'])).toBe(0);
    expect(controller.getStats().skippedExisting).toBe(2);
    controller.start();
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/new.png']);
    expect(controller.getStats().skippedExisting).toBe(2);
  });

  it('falls back to cache.cache.get when ImageCache.has is absent', () => {
    const env = createEnv({ withCacheHas: false });
    env.cacheMap.set('Assets/loaded.png', env.makeEntry('loaded'));
    const controller = createImageWarmController({ win: env.win });
    expect(controller.enqueue(['Assets/loaded.png', 'Assets/new.png'])).toBe(1);
    expect(controller.getStats().skippedExisting).toBe(1);
  });

  it('skips a URL that the game starts loading between enqueue and the idle step', () => {
    const env = createEnv();
    const controller = createImageWarmController({ win: env.win });
    expect(controller.enqueue(['Assets/a.png', 'Assets/b.png'])).toBe(2);
    controller.start();
    // The game draws/loads a.png before BCO's idle step runs.
    env.cacheMap.set('Assets/a.png', env.makeEntry('loading'));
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
    const controller = createImageWarmController({ win: env.win });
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
    // a.png is still loading: a single paced retry timer is scheduled.
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS]);
  });

  it('waits for the previous image before starting the next one and counts decoded bytes', () => {
    const env = createEnv();
    const controller = createImageWarmController({ win: env.win });
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(controller.getStats().deferred).toBe(1);

    // Retry timer only requests idle again; it does not load during the timer.
    env.nextTimer();
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(env.idleCallbacks.size).toBe(1);

    // Still loading: defer again without starting b.png.
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(controller.getStats().deferred).toBe(2);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS]);

    // Complete a.png: next idle counts loaded bytes and starts b.png.
    env.complete('Assets/a.png', 100, 50);
    env.nextTimer();
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/b.png']);
    const stats = controller.getStats();
    expect(stats.loaded).toBe(1);
    expect(stats.estimatedLoadedBytes).toBe(100 * 50 * 4);
    expect(stats.warmed).toBe(2);
    expect(stats.tracked).toBe(2);
    expect(stats.pending).toBe(0);

    // getStats() resolves outcomes even when no further step runs.
    env.complete('Assets/b.png', 10, 20);
    expect(controller.getStats().loaded).toBe(2);
    expect(controller.getStats().estimatedLoadedBytes).toBe(100 * 50 * 4 + 10 * 20 * 4);
    // No more work scheduled.
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timers.size).toBe(0);
  });

  it('starts the next URL right away on the next idle when the game entry is already done', () => {
    const env = createEnv({ autoComplete: { width: 10, height: 10 } });
    const controller = createImageWarmController({ win: env.win });
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(controller.getStats().loaded).toBe(1);
    expect(controller.getStats().deferred).toBe(0);
    expect(env.idleCallbacks.size).toBe(1);
    expect(env.timers.size).toBe(0);

    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/b.png']);
    expect(controller.getStats().loaded).toBe(2);
    expect(controller.getStats().estimatedLoadedBytes).toBe(2 * 10 * 10 * 4);
  });

  it('does not schedule a second handle when start() is called repeatedly', () => {
    const env = createEnv();
    const controller = createImageWarmController({ win: env.win });
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    controller.start();
    expect(env.win.requestIdleCallback).toHaveBeenCalledTimes(1);
    controller.start();
    expect(env.win.requestIdleCallback).toHaveBeenCalledTimes(1);
  });

  it('start() does nothing when the queue is empty', () => {
    const env = createEnv();
    const controller = createImageWarmController({ win: env.win });
    controller.start();
    expect(controller.getStats().started).toBe(false);
    expect(env.win.requestIdleCallback).not.toHaveBeenCalled();
    expect(env.win.setTimeout).not.toHaveBeenCalled();
  });

  it('stops waiting for a stuck image after awaitTimeoutMs and starts the next URL', () => {
    let clock = 1000;
    const env = createEnv();
    const controller = createImageWarmController({
      win: env.win,
      now: () => clock,
      awaitTimeoutMs: 500,
    });
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(controller.getStats().timedOut).toBe(0);

    // Still inside the wait window: normal paced retry.
    env.nextTimer();
    clock += 499;
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(controller.getStats().timedOut).toBe(0);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS]);

    // Wait window elapsed: abandon the wait, keep the URL tracked and start b.
    env.nextTimer();
    clock += 1;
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

    // a.png completing later does not change the timed-out accounting and is
    // never requested again.
    env.complete('Assets/a.png', 10, 10);
    expect(controller.getStats().loaded).toBe(0);
    expect(controller.getStats().timedOut).toBe(1);
    controller.enqueue(['Assets/a.png']);
    expect(controller.getStats().pending).toBe(0);
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/b.png']);
    controller.dispose();
    expect(controller.getStats().timedOut).toBe(0);
  });

  it('uses DrawImageCache.get when DrawGetImage is missing', () => {
    const env = createEnv({ withDrawGetImage: false });
    const controller = createImageWarmController({ win: env.win });
    controller.enqueue(['Assets/a.png']);
    controller.start();
    env.nextIdle();
    expect(env.drawImageCache.get).toHaveBeenCalledTimes(1);
    expect(env.drawImageCache.get).toHaveBeenCalledWith('Assets/a.png');
    expect(env.requests).toEqual(['Assets/a.png']);
  });

  it('does not pace when the image cache map is unreadable', () => {
    const env = createEnv({ withCacheMap: false });
    // DrawGetImage records the request but exposes no cache.cache Map.
    const controller = createImageWarmController({ win: env.win });
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(controller.getStats().warmed).toBe(1);
    expect(controller.getStats().deferred).toBe(0);
    // The next idle is scheduled for the next URL without waiting.
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/b.png']);
  });
});

describe('image-warm busy deferral (ScreenIsLoading)', () => {
  it('defers with one retry timer while ScreenIsLoading is true and consumes no URL', () => {
    const env = createEnv();
    const controller = createImageWarmController({ win: env.win });
    controller.enqueue(['Assets/a.png']);
    controller.start();
    env.win.ScreenIsLoading = true;
    env.nextIdle();
    expect(env.requests).toEqual([]);
    expect(controller.getStats().pending).toBe(1);
    expect(controller.getStats().warmed).toBe(0);
    expect(controller.getStats().deferred).toBe(1);
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS]);

    env.nextTimer();
    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle();
    expect(env.requests).toEqual([]);
    expect(controller.getStats().deferred).toBe(2);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS]);

    env.win.ScreenIsLoading = false;
    env.nextTimer();
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(controller.getStats().warmed).toBe(1);
    // Two screen-loading deferrals plus one pacing deferral while the image loads.
    expect(controller.getStats().deferred).toBe(3);
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS]);
  });

  it('falls back to the lexical ScreenIsLoading value when the window value is not boolean', () => {
    const env = createEnv();
    env.win.ScreenIsLoading = undefined;
    const hadGlobal = Object.prototype.hasOwnProperty.call(globalThis, 'ScreenIsLoading');
    const previous = globalThis.ScreenIsLoading;
    const controller = createImageWarmController({ win: env.win });
    globalThis.ScreenIsLoading = true;
    try {
      controller.enqueue(['Assets/a.png']);
      controller.start();
      env.nextIdle();
      expect(env.requests).toEqual([]);
      expect(controller.getStats().deferred).toBe(1);
      expect(controller.getStats().pending).toBe(1);
    } finally {
      globalThis.ScreenIsLoading = false;
      controller.dispose();
      if (hadGlobal) globalThis.ScreenIsLoading = previous;
      else delete globalThis.ScreenIsLoading;
    }
  });
});

describe('image-warm budget, failures and errors', () => {
  it('caps estimated decoded bytes and drops remaining queued URLs', () => {
    const env = createEnv();
    const controller = createImageWarmController({ win: env.win, maxEstimatedBytes: 1000 });
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    env.complete('Assets/a.png', 20, 20); // 1600 bytes > 1000 cap
    env.nextTimer();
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
    const controller = createImageWarmController({ win: env.win, maxEstimatedBytes: 100 });
    controller.enqueue(['Assets/a.png']);
    controller.start();
    env.nextIdle();
    env.complete('Assets/a.png', 10, 10); // 400 > 100 → clamped to 100
    expect(controller.getStats().estimatedLoadedBytes).toBe(100);
    expect(controller.enqueue(['Assets/b.png'])).toBe(0);
    expect(controller.getStats().skippedBudget).toBe(1);
  });

  it('ignores invalid data dimensions when estimating bytes', () => {
    const env = createEnv();
    const controller = createImageWarmController({ win: env.win });
    controller.enqueue(['Assets/a.png']);
    controller.start();
    env.nextIdle();
    env.complete('Assets/a.png', 0, 50);
    expect(controller.getStats().loaded).toBe(1);
    expect(controller.getStats().estimatedLoadedBytes).toBe(0);

    const env2 = createEnv();
    const controller2 = createImageWarmController({ win: env2.win });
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
    const controller = createImageWarmController({ win: env.win });
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    env.fail('Assets/a.png');
    env.nextTimer();
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/b.png']);
    expect(controller.getStats().failed).toBe(1);
    expect(controller.getStats().loaded).toBe(0);
    // Failed URL stays tracked and is never retried.
    expect(controller.enqueue(['Assets/a.png'])).toBe(0);
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/b.png']);
  });

  it('counts a throwing DrawGetImage as an error and continues', () => {
    const env = createEnv();
    env.win.DrawGetImage.mockImplementationOnce(() => {
      throw new Error('loader failed');
    });
    const controller = createImageWarmController({ win: env.win });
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
    const controller = createImageWarmController({ win: env.win });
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
    const controller = createImageWarmController({ win: env.win });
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

describe('image-warm missing APIs and fallbacks', () => {
  it('marks unavailable and stops when no loader exists', () => {
    const env = createEnv({ withDrawGetImage: false, withImageCache: false });
    const controller = createImageWarmController({ win: env.win });
    expect(controller.enqueue(['Assets/a.png', 'Assets/b.png'])).toBe(2);
    controller.start();
    expect(() => env.nextIdle()).not.toThrow();
    expect(controller.getStats()).toEqual({
      ...BASE_STATS,
      started: true,
      unavailable: true,
      skippedBudget: 2,
    });
    expect(env.idleCallbacks.size).toBe(0);
    expect(controller.enqueue(['Assets/c.png'])).toBe(0);
  });

  it('uses setTimeout(0) steps when requestIdleCallback is missing', () => {
    const env = createEnv({ withIdle: false });
    const controller = createImageWarmController({ win: env.win });
    controller.enqueue(['Assets/a.png']);
    controller.start();
    expect(env.timerDelays()).toEqual([0]);
    env.nextTimer();
    expect(env.requests).toEqual(['Assets/a.png']);
    expect(controller.getStats().warmed).toBe(1);
  });

  it('stops gracefully when no timer or idle API is usable', () => {
    const env = createEnv({ withIdle: false, withTimeout: false });
    const controller = createImageWarmController({ win: env.win });
    controller.enqueue(['Assets/a.png']);
    controller.start();
    expect(controller.getStats().unavailable).toBe(true);
    expect(controller.getStats().pending).toBe(0);
    expect(controller.getStats().skippedBudget).toBe(1);
  });

  it('stops gracefully when a busy retry is needed but setTimeout is missing', () => {
    const env = createEnv({ withTimeout: false });
    const controller = createImageWarmController({ win: env.win });
    controller.enqueue(['Assets/a.png']);
    controller.start();
    env.win.ScreenIsLoading = true;
    expect(() => env.nextIdle()).not.toThrow();
    expect(controller.getStats().unavailable).toBe(true);
    expect(controller.getStats().pending).toBe(0);
    expect(controller.getStats().deferred).toBe(1);
  });

  it('falls back to the timeout path when requestIdleCallback throws', () => {
    const env = createEnv();
    env.win.requestIdleCallback.mockImplementationOnce(() => {
      throw new Error('idle unavailable');
    });
    const controller = createImageWarmController({ win: env.win });
    controller.enqueue(['Assets/a.png']);
    controller.start();
    expect(env.timerDelays()).toEqual([0]);
    env.nextTimer();
    expect(env.requests).toEqual(['Assets/a.png']);
  });

  it('tolerates a throwing loader lookup (DrawImageCache getter throws)', () => {
    const win = {};
    Object.defineProperty(win, 'DrawImageCache', {
      get() {
        throw new Error('hostile getter');
      },
    });
    const controller = createImageWarmController({ win });
    controller.enqueue(['Assets/a.png']);
    controller.start();
    expect(controller.getStats().unavailable).toBe(true);
    expect(controller.getStats().pending).toBe(0);
  });
});

describe('image-warm clearPending and dispose lifecycle', () => {
  it('clearPending cancels the pending idle handle and clears the queue only', () => {
    const env = createEnv({ autoComplete: { width: 10, height: 10 } });
    const controller = createImageWarmController({ win: env.win });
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

    // New work can be queued and started again.
    expect(controller.enqueue(['Assets/d.png'])).toBe(1);
    controller.start();
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/d.png']);
  });

  it('clearPending cancels a busy retry timeout', () => {
    const env = createEnv();
    const controller = createImageWarmController({ win: env.win });
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    expect(env.timers.size).toBe(1);
    const [id, timerEntry] = env.timers.entries().next().value;

    controller.clearPending();
    expect(env.win.clearTimeout).toHaveBeenCalledWith(id);
    expect(env.timers.size).toBe(0);
    expect(controller.getStats().pending).toBe(0);
    // A late timer callback must not schedule new work.
    timerEntry.cb();
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.requests).toEqual(['Assets/a.png']);
  });

  it('dispose cancels a pending idle callback, resets stats and is idempotent', () => {
    const env = createEnv();
    const controller = createImageWarmController({ win: env.win });
    controller.enqueue(['Assets/a.png']);
    controller.start();
    expect(env.idleCallbacks.size).toBe(1);
    const [id, entry] = env.idleCallbacks.entries().next().value;

    controller.dispose();
    expect(env.win.cancelIdleCallback).toHaveBeenCalledTimes(1);
    expect(env.win.cancelIdleCallback).toHaveBeenCalledWith(id);
    expect(env.idleCallbacks.size).toBe(0);
    expect(controller.getStats()).toEqual(BASE_STATS);

    // A late callback that escaped cancellation does nothing.
    entry.cb({ didTimeout: false, timeRemaining: () => 50 });
    expect(env.requests).toEqual([]);
    expect(env.win.requestIdleCallback).toHaveBeenCalledTimes(1);
    expect(controller.enqueue(['Assets/b.png'])).toBe(0);
    controller.start();
    expect(env.win.requestIdleCallback).toHaveBeenCalledTimes(1);

    controller.dispose();
    expect(env.win.cancelIdleCallback).toHaveBeenCalledTimes(1);
  });

  it('dispose cancels a busy retry timeout and drops tracked state', () => {
    const env = createEnv();
    const controller = createImageWarmController({ win: env.win });
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    expect(env.timers.size).toBe(1);
    const [id, timerEntry] = env.timers.entries().next().value;

    controller.dispose();
    expect(env.win.clearTimeout).toHaveBeenCalledWith(id);
    expect(env.timers.size).toBe(0);
    expect(controller.getStats()).toEqual(BASE_STATS);
    timerEntry.cb();
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.requests).toEqual(['Assets/a.png']);
  });
});

describe('image-warm cache manager integration', () => {
  it('reports queued URLs so clearRoomScoped cancels warming before the first idle step', () => {
    const env = createEnv();
    const manager = createCacheManager({ now: () => 1000 });
    const controller = createImageWarmController({
      win: env.win,
      cacheManager: manager,
      now: () => 1000,
    });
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
    expect(imagesOf().bytes).toBe(0);
    expect(env.win.DrawImageCache.delete).not.toHaveBeenCalled();
    expect(env.win.DrawImageCache.clear).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('registers under the images category and reports bytes and entries', () => {
    const env = createEnv();
    const fake = createFakeManager();
    const controller = createImageWarmController({ win: env.win, cacheManager: fake.manager });
    expect(fake.manager.register).toHaveBeenCalledTimes(1);
    expect(fake.defs).toHaveLength(1);
    const def = fake.defs[0];
    expect(def).toMatchObject({
      id: IMAGE_WARM_CACHE_ID,
      category: 'images',
      priority: 1,
      scope: 'room',
    });
    expect(typeof def.getStats).toBe('function');
    expect(typeof def.trimTo).toBe('function');
    expect(typeof def.clear).toBe('function');
    expect(def.getStats()).toEqual({ bytes: 0, entries: 0, hits: 0, misses: 0, evictions: 0 });

    controller.enqueue(['Assets/a.png']);
    controller.start();
    env.nextIdle();
    expect(fake.handles[0].report).toHaveBeenLastCalledWith(0, 1);

    env.complete('Assets/a.png', 100, 50);
    expect(controller.getStats().loaded).toBe(1);
    expect(fake.handles[0].report).toHaveBeenLastCalledWith(100 * 50 * 4, 1);
    expect(def.getStats()).toEqual({ bytes: 100 * 50 * 4, entries: 1, hits: 0, misses: 0, evictions: 0 });
  });

  it('manager trimTo/clear drop BCO queue and tracking only', () => {
    const env = createEnv();
    const fake = createFakeManager();
    const controller = createImageWarmController({ win: env.win, cacheManager: fake.manager });
    const def = fake.defs[0];
    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    env.complete('Assets/a.png', 10, 10);
    expect(controller.getStats().estimatedLoadedBytes).toBe(400);
    expect(controller.getStats().pending).toBe(1);

    def.trimTo(0);
    expect(controller.getStats().pending).toBe(0);
    expect(controller.getStats().tracked).toBe(0);
    expect(controller.getStats().estimatedLoadedBytes).toBe(0);
    expect(controller.getStats().loaded).toBe(1);
    expect(fake.handles[0].report).toHaveBeenLastCalledWith(0, 0);
    expect(env.drawImageCache.delete).not.toHaveBeenCalled();
    expect(env.drawImageCache.clear).not.toHaveBeenCalled();
    for (const entry of env.cacheMap.values()) expect(entry.unload).not.toHaveBeenCalled();
    expect(env.timers.size).toBe(0);
    expect(env.idleCallbacks.size).toBe(0);
    expect(def.getStats().evictions).toBe(1);

    // Cleared state can warm new URLs again.
    expect(controller.enqueue(['Assets/c.png'])).toBe(1);
    controller.start();
    env.nextIdle();
    expect(env.requests).toEqual(['Assets/a.png', 'Assets/c.png']);

    def.clear();
    expect(controller.getStats().pending).toBe(0);
    expect(controller.getStats().tracked).toBe(0);
    expect(def.getStats().bytes).toBe(0);
    expect(env.drawImageCache.delete).not.toHaveBeenCalled();
  });

  it('unregisters on dispose and tolerates a throwing manager handle', () => {
    const env = createEnv();
    const fake = createFakeManager({ reportThrows: true, unregisterThrows: true });
    const controller = createImageWarmController({ win: env.win, cacheManager: fake.manager });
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
      const controller = createImageWarmController({ win: env.win, cacheManager });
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
    const controller = createImageWarmController({ win: env.win });
    const originalAdd = env.cacheMap.set.bind(env.cacheMap);
    const setSpy = vi.fn((url, entry) => originalAdd(url, entry));
    env.cacheMap.set = setSpy;

    controller.enqueue(['Assets/a.png', 'Assets/b.png']);
    controller.start();
    env.nextIdle();
    env.complete('Assets/a.png', 10, 10);
    env.nextTimer();
    env.nextIdle();
    env.complete('Assets/b.png', 10, 10);
    expect(controller.getStats().loaded).toBe(2);

    // Only the fake game loader created entries (via its own set call).
    expect(setSpy).toHaveBeenCalledTimes(2);
    expect(env.drawImageCache.delete).not.toHaveBeenCalled();
    expect(env.drawImageCache.clear).not.toHaveBeenCalled();
    for (const entry of env.cacheMap.values()) {
      expect(entry.unload).not.toHaveBeenCalled();
      expect(entry.data).toEqual({ width: 10, height: 10 });
    }
    // Entries keep their state and are left to the game's own purge.
    expect([...env.cacheMap.values()].every((entry) => entry.state === 'loaded')).toBe(true);
    controller.dispose();
    expect(env.cacheMap.size).toBe(2);
    expect(env.drawImageCache.delete).not.toHaveBeenCalled();
  });

  it('never loads synchronously from enqueue (idle-only warming)', () => {
    const env = createEnv();
    const controller = createImageWarmController({ win: env.win });
    controller.enqueue(['Assets/a.png']);
    controller.start();
    // Before any idle callback fires, the game loader has not been called.
    expect(env.win.DrawGetImage).not.toHaveBeenCalled();
    expect(env.drawImageCache.get).not.toHaveBeenCalled();
    env.nextIdle();
    expect(env.win.DrawGetImage).toHaveBeenCalledTimes(1);
  });
});
