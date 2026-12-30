import { describe, it, expect, vi } from 'vitest';
import { BCO_LIMITS } from '../../src/shared/constants.js';
import {
  MENU_PREFETCH_TARGETS,
  createMenuPreloadController,
  createMenuPreloadModule,
  menuPreloadModules,
} from '../../src/optimisations/preload/index.js';

const EMPTY_STATS = {
  started: false,
  finished: false,
  unavailable: false,
  prefetched: 0,
  deferred: 0,
  errors: 0,
  remaining: 0,
};

const EXPECTED_ORDER = [
  'screen:Character/Appearance',
  'screen:Character/Wardrobe',
  'screen:Character/InformationSheet',
  'screen:Character/Preference',
  'file:Assets/LayerNames.csv',
  'file:Assets/ColorGroups.csv',
  'screen:Character/FriendList',
  'screen:Character/Title',
  'screen:Character/OnlineProfile',
  'screen:Character/BackgroundSelection',
  'screen:Character/Relog',
];

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Fake window/ctx environment with controllable idle callbacks and timeouts.
 */
function createEnv(options = {}) {
  const {
    withIdle = true,
    withTimeout = true,
    ready = 'pending',
    winOverrides = {},
  } = options;
  let nextId = 1;
  const idleCallbacks = new Map();
  const timers = new Map();
  const deferred = ready === 'pending' ? createDeferred() : null;
  const order = [];

  const win = {
    TextPrefetch: vi.fn((module, screen) => {
      order.push(`screen:${module}/${screen}`);
    }),
    TextPrefetchFile: vi.fn((file) => {
      order.push(`file:${file}`);
    }),
    ScreenIsLoading: false,
  };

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

  if (ready === 'pending') win.GameReadyState = { load: deferred.promise };
  else if (ready === 'resolved') win.GameReadyState = { load: Promise.resolve() };
  // ready === 'none': no GameReadyState property at all.

  Object.assign(win, winOverrides);

  const disposeCallbacks = [];
  const errors = [];
  const diagnostics = {
    info: vi.fn(),
    warn: vi.fn(),
    event: vi.fn(),
    counter: vi.fn(),
    note: vi.fn(),
    error: vi.fn((message, error) => errors.push({ message, error })),
  };
  const ctx = {
    win,
    hook: vi.fn(),
    onDispose: vi.fn((fn) => disposeCallbacks.push(fn)),
    diagnostics,
    now: () => 0,
  };

  return {
    win,
    ctx,
    deferred,
    idleCallbacks,
    timers,
    disposeCallbacks,
    diagnostics,
    errors,
    order,
    nextIdle(deadline = { didTimeout: false, timeRemaining: () => 50 }) {
      const first = idleCallbacks.entries().next().value;
      if (!first) throw new Error('no idle callback scheduled');
      const [id, entry] = first;
      idleCallbacks.delete(id);
      entry.cb(deadline);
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

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function runAllIdle(env, count) {
  for (let i = 0; i < count; i++) env.nextIdle();
}

describe('menu-preload exports and target list', () => {
  it('exports one production module with the contract shape', () => {
    expect(Array.isArray(menuPreloadModules)).toBe(true);
    expect(menuPreloadModules).toHaveLength(1);
    const [module] = menuPreloadModules;
    expect(module.id).toBe('menu-preload');
    expect(typeof module.init).toBe('function');
    expect(typeof module.dispose).toBe('function');
    expect(typeof module.getStats).toBe('function');
    expect(createMenuPreloadModule().getStats()).toEqual(EMPTY_STATS);
    expect(typeof createMenuPreloadController).toBe('function');
  });

  it('lists the 11 verified R135 targets in order as frozen entries', () => {
    expect(Array.isArray(MENU_PREFETCH_TARGETS)).toBe(true);
    expect(MENU_PREFETCH_TARGETS).toHaveLength(11);
    expect(Object.isFrozen(MENU_PREFETCH_TARGETS)).toBe(true);
    for (const target of MENU_PREFETCH_TARGETS) {
      expect(Object.isFrozen(target)).toBe(true);
      const hasFile = typeof target.file === 'string';
      const hasScreen = typeof target.module === 'string' && typeof target.screen === 'string';
      expect(hasFile !== hasScreen).toBe(true);
    }
    const mapped = MENU_PREFETCH_TARGETS.map((target) =>
      target.file ? `file:${target.file}` : `screen:${target.module}/${target.screen}`,
    );
    expect(mapped).toEqual(EXPECTED_ORDER);
    // No nonexistent ItemColor / ActivityDictionary files.
    expect(mapped).not.toContain('screen:Character/ItemColor');
    expect(mapped.some((entry) => entry.includes('ActivityDictionary'))).toBe(false);
    expect(mapped.some((entry) => entry.includes('Text_ItemColor'))).toBe(false);
  });
});

describe('menu-preload scheduling', () => {
  it('waits for GameReadyState.load, registers no hooks, and prefetches one target per idle step in order', async () => {
    const env = createEnv({ ready: 'pending' });
    const module = createMenuPreloadModule();

    expect(() => module.init(env.ctx)).not.toThrow();
    expect(env.ctx.onDispose).toHaveBeenCalledTimes(1);
    expect(env.ctx.hook).not.toHaveBeenCalled();
    expect(env.win.requestIdleCallback).not.toHaveBeenCalled();
    expect(env.timers.size).toBe(0);
    expect(env.win.TextPrefetch).not.toHaveBeenCalled();
    expect(env.win.TextPrefetchFile).not.toHaveBeenCalled();
    expect(module.getStats()).toEqual({
      started: false,
      finished: false,
      unavailable: false,
      prefetched: 0,
      deferred: 0,
      errors: 0,
      remaining: 11,
    });

    env.deferred.resolve();
    await flushMicrotasks();

    expect(module.getStats().started).toBe(true);
    expect(env.win.requestIdleCallback).toHaveBeenCalledTimes(1);
    expect(env.idleOptions()).toEqual([{ timeout: BCO_LIMITS.MENU_PRELOAD_IDLE_TIMEOUT_MS }]);
    expect(env.win.TextPrefetch).not.toHaveBeenCalled();

    for (let i = 0; i < 11; i++) {
      // Exactly one target was prefetched per previous idle step.
      expect(env.order).toHaveLength(i);
      env.nextIdle();
      if (i < 10) {
        expect(env.idleCallbacks.size).toBe(1);
        expect(env.win.requestIdleCallback).toHaveBeenCalledTimes(i + 2);
        expect(module.getStats().finished).toBe(false);
        expect(module.getStats().prefetched).toBe(i + 1);
        expect(module.getStats().remaining).toBe(10 - i);
      }
    }

    expect(env.order).toEqual(EXPECTED_ORDER);
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timers.size).toBe(0);
    expect(env.win.requestIdleCallback).toHaveBeenCalledTimes(11);
    expect(env.win.TextPrefetch).toHaveBeenCalledTimes(9);
    expect(env.win.TextPrefetchFile).toHaveBeenCalledTimes(2);
    expect(env.win.TextPrefetchFile.mock.calls).toEqual([
      ['Assets/LayerNames.csv'],
      ['Assets/ColorGroups.csv'],
    ]);
    expect(env.win.TextPrefetch.mock.calls).toEqual([
      ['Character', 'Appearance'],
      ['Character', 'Wardrobe'],
      ['Character', 'InformationSheet'],
      ['Character', 'Preference'],
      ['Character', 'FriendList'],
      ['Character', 'Title'],
      ['Character', 'OnlineProfile'],
      ['Character', 'BackgroundSelection'],
      ['Character', 'Relog'],
    ]);
    expect(module.getStats()).toEqual({
      started: true,
      finished: true,
      unavailable: false,
      prefetched: 11,
      deferred: 0,
      errors: 0,
      remaining: 0,
    });
    expect(env.diagnostics.error).not.toHaveBeenCalled();
    expect(env.errors).toEqual([]);
    // The frozen target list is not mutated by the controller.
    expect(MENU_PREFETCH_TARGETS).toHaveLength(11);
  });

  it('stops without prefetching when requestIdleCallback reports didTimeout (no genuine idle)', async () => {
    const env = createEnv({ ready: 'resolved' });
    const module = createMenuPreloadModule();
    module.init(env.ctx);
    await flushMicrotasks();

    expect(env.idleCallbacks.size).toBe(1);
    env.nextIdle({ didTimeout: true, timeRemaining: () => 0 });

    expect(env.win.TextPrefetch).not.toHaveBeenCalled();
    expect(env.win.TextPrefetchFile).not.toHaveBeenCalled();
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timers.size).toBe(0);
    expect(env.win.requestIdleCallback).toHaveBeenCalledTimes(1);
    expect(module.getStats()).toEqual({
      started: true,
      finished: true,
      unavailable: false,
      prefetched: 0,
      deferred: 1,
      errors: 0,
      remaining: 0,
    });
  });

  it('stops the remaining queue when a later idle callback reports didTimeout', async () => {
    const env = createEnv({ ready: 'resolved' });
    const module = createMenuPreloadModule();
    module.init(env.ctx);
    await flushMicrotasks();

    env.nextIdle();
    env.nextIdle();
    expect(env.order).toEqual(EXPECTED_ORDER.slice(0, 2));
    expect(env.idleCallbacks.size).toBe(1);

    env.nextIdle({ didTimeout: true, timeRemaining: () => 0 });

    expect(env.order).toEqual(EXPECTED_ORDER.slice(0, 2));
    expect(env.win.TextPrefetch).toHaveBeenCalledTimes(2);
    expect(env.win.TextPrefetchFile).not.toHaveBeenCalled();
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timers.size).toBe(0);
    expect(module.getStats()).toEqual({
      started: true,
      finished: true,
      unavailable: false,
      prefetched: 2,
      deferred: 1,
      errors: 0,
      remaining: 0,
    });
  });

  it('treats a missing idle deadline as no genuine idle and does not prefetch', async () => {
    const env = createEnv({ ready: 'resolved' });
    const module = createMenuPreloadModule();
    module.init(env.ctx);
    await flushMicrotasks();

    const [id, entry] = env.idleCallbacks.entries().next().value;
    env.idleCallbacks.delete(id);
    entry.cb(undefined);

    expect(env.win.TextPrefetch).not.toHaveBeenCalled();
    expect(env.win.TextPrefetchFile).not.toHaveBeenCalled();
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timers.size).toBe(0);
    expect(module.getStats()).toMatchObject({
      finished: true,
      prefetched: 0,
      deferred: 1,
      errors: 0,
      remaining: 0,
    });
  });

  it('allows a fresh init to preload again after a didTimeout stop', async () => {
    const env = createEnv({ ready: 'resolved' });
    const module = createMenuPreloadModule();
    module.init(env.ctx);
    await flushMicrotasks();

    env.nextIdle({ didTimeout: true, timeRemaining: () => 0 });
    expect(env.win.TextPrefetch).not.toHaveBeenCalled();

    module.init(env.ctx);
    await flushMicrotasks();
    expect(env.idleCallbacks.size).toBe(1);
    expect(env.win.requestIdleCallback).toHaveBeenCalledTimes(2);

    runAllIdle(env, 11);
    expect(env.order).toEqual(EXPECTED_ORDER);
    expect(module.getStats()).toEqual({
      started: true,
      finished: true,
      unavailable: false,
      prefetched: 11,
      deferred: 0,
      errors: 0,
      remaining: 0,
    });
  });

  it('uses a single start delay timer and timer steps when no load promise or idle API exists', () => {
    const env = createEnv({ ready: 'none', withIdle: false });
    const module = createMenuPreloadModule();

    module.init(env.ctx);
    expect(env.win.setTimeout).toHaveBeenCalledTimes(1);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.MENU_PRELOAD_START_DELAY_MS]);
    expect(module.getStats().started).toBe(false);
    expect(module.getStats().remaining).toBe(11);

    env.nextTimer();
    expect(module.getStats().started).toBe(true);
    expect(env.timerDelays()).toEqual([0]);

    // Start delay + one timeout step per target.
    for (let i = 0; i < 11; i++) {
      expect(env.timers.size).toBe(1);
      env.nextTimer();
      if (i < 10) expect(env.timerDelays()).toEqual([0]);
    }
    expect(env.timers.size).toBe(0);
    expect(env.order).toEqual(EXPECTED_ORDER);
    expect(module.getStats()).toEqual({
      started: true,
      finished: true,
      unavailable: false,
      prefetched: 11,
      deferred: 0,
      errors: 0,
      remaining: 0,
    });
  });

  it('starts after the fallback delay and then uses idle callbacks when GameReadyState is absent', () => {
    const env = createEnv({ ready: 'none' });
    const module = createMenuPreloadModule();

    module.init(env.ctx);
    expect(env.win.requestIdleCallback).not.toHaveBeenCalled();
    expect(env.timerDelays()).toEqual([BCO_LIMITS.MENU_PRELOAD_START_DELAY_MS]);

    env.nextTimer();
    expect(module.getStats().started).toBe(true);
    expect(env.win.requestIdleCallback).toHaveBeenCalledTimes(1);
    expect(env.idleOptions()).toEqual([{ timeout: BCO_LIMITS.MENU_PRELOAD_IDLE_TIMEOUT_MS }]);

    env.nextIdle();
    expect(env.order).toEqual(['screen:Character/Appearance']);
    expect(module.getStats().prefetched).toBe(1);
    expect(module.getStats().remaining).toBe(10);
  });

  it('uses the timer fallback for idle steps when requestIdleCallback is missing', async () => {
    const env = createEnv({ ready: 'resolved', withIdle: false });
    const module = createMenuPreloadModule();
    module.init(env.ctx);
    await flushMicrotasks();

    expect(module.getStats().started).toBe(true);
    expect(env.timerDelays()).toEqual([0]);
    env.nextTimer();
    expect(env.order).toEqual(['screen:Character/Appearance']);
    expect(module.getStats().prefetched).toBe(1);
  });

  it('defers with one retry timer while ScreenIsLoading is true and consumes no item', async () => {
    const env = createEnv({ ready: 'resolved' });
    const module = createMenuPreloadModule();
    module.init(env.ctx);
    await flushMicrotasks();
    expect(env.idleCallbacks.size).toBe(1);

    env.win.ScreenIsLoading = true;
    env.nextIdle();
    expect(env.win.TextPrefetch).not.toHaveBeenCalled();
    expect(module.getStats().prefetched).toBe(0);
    expect(module.getStats().deferred).toBe(1);
    expect(module.getStats().remaining).toBe(11);
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.MENU_PRELOAD_BUSY_RETRY_MS]);

    env.nextTimer();
    expect(env.idleCallbacks.size).toBe(1);
    expect(env.win.requestIdleCallback).toHaveBeenCalledTimes(2);

    // Still loading: defer again without consuming the first target.
    env.nextIdle();
    expect(module.getStats().deferred).toBe(2);
    expect(module.getStats().prefetched).toBe(0);
    expect(module.getStats().remaining).toBe(11);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.MENU_PRELOAD_BUSY_RETRY_MS]);

    env.nextTimer();
    env.win.ScreenIsLoading = false;
    env.nextIdle();
    expect(env.win.TextPrefetch).toHaveBeenCalledTimes(1);
    expect(env.win.TextPrefetch).toHaveBeenCalledWith('Character', 'Appearance');
    expect(module.getStats().prefetched).toBe(1);
    expect(module.getStats().deferred).toBe(2);
    expect(module.getStats().remaining).toBe(10);
  });

  it('falls back to the lexical ScreenIsLoading value when the window value is not boolean', async () => {
    const env = createEnv({ ready: 'resolved' });
    const hadGlobal = Object.prototype.hasOwnProperty.call(globalThis, 'ScreenIsLoading');
    const previous = globalThis.ScreenIsLoading;
    const module = createMenuPreloadModule();
    globalThis.ScreenIsLoading = true;
    env.win.ScreenIsLoading = undefined;
    try {
      module.init(env.ctx);
      await flushMicrotasks();
      env.nextIdle();
      expect(env.win.TextPrefetch).not.toHaveBeenCalled();
      expect(module.getStats().deferred).toBe(1);
      expect(module.getStats().remaining).toBe(11);
    } finally {
      module.dispose();
      if (hadGlobal) globalThis.ScreenIsLoading = previous;
      else delete globalThis.ScreenIsLoading;
    }
  });
});

describe('menu-preload missing functions and errors', () => {
  it('stops gracefully when the needed prefetch function is missing', async () => {
    const env = createEnv({ ready: 'resolved', winOverrides: { TextPrefetch: undefined } });
    const module = createMenuPreloadModule();
    expect(() => module.init(env.ctx)).not.toThrow();
    await flushMicrotasks();
    expect(env.idleCallbacks.size).toBe(1);

    expect(() => env.nextIdle()).not.toThrow();
    expect(module.getStats()).toEqual({
      started: true,
      finished: true,
      unavailable: true,
      prefetched: 0,
      deferred: 0,
      errors: 0,
      remaining: 0,
    });
    expect(env.idleCallbacks.size).toBe(0);
    expect(env.win.TextPrefetchFile).not.toHaveBeenCalled();
    expect(env.diagnostics.error).not.toHaveBeenCalled();
    expect(env.errors).toEqual([]);
  });

  it('stops gracefully at the first file target when TextPrefetchFile is missing', async () => {
    const env = createEnv({ ready: 'resolved', winOverrides: { TextPrefetchFile: undefined } });
    const module = createMenuPreloadModule();
    module.init(env.ctx);
    await flushMicrotasks();

    for (let i = 0; i < 4; i++) env.nextIdle();
    expect(module.getStats().prefetched).toBe(4);
    expect(module.getStats().finished).toBe(false);
    expect(env.order).toEqual(EXPECTED_ORDER.slice(0, 4));

    env.nextIdle();
    expect(module.getStats()).toEqual({
      started: true,
      finished: true,
      unavailable: true,
      prefetched: 4,
      deferred: 0,
      errors: 0,
      remaining: 0,
    });
    expect(env.order).toEqual(EXPECTED_ORDER.slice(0, 4));
    expect(env.idleCallbacks.size).toBe(0);
  });

  it('stops gracefully without a window or context and never throws', () => {
    const noWindowStats = {
      started: false,
      finished: true,
      unavailable: true,
      prefetched: 0,
      deferred: 0,
      errors: 0,
      remaining: 0,
    };
    const module = createMenuPreloadModule();
    expect(() => module.init({})).not.toThrow();
    expect(module.getStats()).toEqual(noWindowStats);
    expect(() => module.dispose()).not.toThrow();
    expect(() => module.dispose()).not.toThrow();

    const moduleNullCtx = createMenuPreloadModule();
    expect(() => moduleNullCtx.init(null)).not.toThrow();
    expect(moduleNullCtx.getStats()).toEqual(noWindowStats);
    expect(() => moduleNullCtx.dispose()).not.toThrow();
  });

  it('counts per-item prefetch errors and continues with the remaining targets', async () => {
    const env = createEnv({ ready: 'resolved' });
    env.win.TextPrefetch.mockImplementationOnce(() => {
      throw new Error('prefetch failed');
    });
    const module = createMenuPreloadModule();
    module.init(env.ctx);
    await flushMicrotasks();

    runAllIdle(env, 11);
    expect(module.getStats()).toEqual({
      started: true,
      finished: true,
      unavailable: false,
      prefetched: 10,
      deferred: 0,
      errors: 1,
      remaining: 0,
    });
    expect(env.win.TextPrefetch).toHaveBeenCalledTimes(9);
    expect(env.win.TextPrefetchFile).toHaveBeenCalledTimes(2);
    expect(env.diagnostics.error).not.toHaveBeenCalled();
  });

  it('stops quietly when the game load promise rejects', async () => {
    const env = createEnv({ ready: 'pending' });
    const module = createMenuPreloadModule();
    module.init(env.ctx);
    env.deferred.reject(new Error('startup failed'));
    await flushMicrotasks();

    expect(module.getStats()).toEqual({
      started: false,
      finished: true,
      unavailable: false,
      prefetched: 0,
      deferred: 0,
      errors: 0,
      remaining: 0,
    });
    expect(env.win.requestIdleCallback).not.toHaveBeenCalled();
    expect(env.diagnostics.error).not.toHaveBeenCalled();
  });

  it('stops without scheduling when no timer or idle API is usable', () => {
    const env = createEnv({ ready: 'none', withIdle: false, withTimeout: false });
    const module = createMenuPreloadModule();
    expect(() => module.init(env.ctx)).not.toThrow();
    expect(module.getStats()).toEqual({
      started: false,
      finished: true,
      unavailable: false,
      prefetched: 0,
      deferred: 0,
      errors: 0,
      remaining: 0,
    });
  });
});

describe('menu-preload cleanup and lifecycle', () => {
  it('dispose cancels a pending idle callback and late callbacks do nothing', async () => {
    const env = createEnv({ ready: 'resolved' });
    const module = createMenuPreloadModule();
    module.init(env.ctx);
    await flushMicrotasks();

    expect(env.idleCallbacks.size).toBe(1);
    const [id, entry] = env.idleCallbacks.entries().next().value;
    module.dispose();
    expect(env.win.cancelIdleCallback).toHaveBeenCalledTimes(1);
    expect(env.win.cancelIdleCallback).toHaveBeenCalledWith(id);
    expect(env.idleCallbacks.size).toBe(0);
    expect(module.getStats()).toEqual({
      started: true,
      finished: false,
      unavailable: false,
      prefetched: 0,
      deferred: 0,
      errors: 0,
      remaining: 0,
    });

    // A late callback that escaped cancellation must be ignored.
    entry.cb({ didTimeout: false, timeRemaining: () => 50 });
    expect(env.win.TextPrefetch).not.toHaveBeenCalled();
    expect(env.win.requestIdleCallback).toHaveBeenCalledTimes(1);
    expect(module.getStats().prefetched).toBe(0);

    expect(() => module.dispose()).not.toThrow();
    expect(env.win.cancelIdleCallback).toHaveBeenCalledTimes(1);
  });

  it('ctx.onDispose cleanup cancels pending work', async () => {
    const env = createEnv({ ready: 'resolved' });
    const module = createMenuPreloadModule();
    module.init(env.ctx);
    await flushMicrotasks();

    expect(env.disposeCallbacks).toHaveLength(1);
    for (const fn of env.disposeCallbacks) fn();
    expect(env.win.cancelIdleCallback).toHaveBeenCalledTimes(1);
    expect(env.idleCallbacks.size).toBe(0);
    expect(module.getStats().remaining).toBe(0);
  });

  it('dispose before the load promise resolves prevents any scheduling', async () => {
    const env = createEnv({ ready: 'pending' });
    const module = createMenuPreloadModule();
    module.init(env.ctx);
    module.dispose();
    env.deferred.resolve();
    await flushMicrotasks();

    expect(env.win.requestIdleCallback).not.toHaveBeenCalled();
    expect(env.win.setTimeout).not.toHaveBeenCalled();
    expect(env.win.TextPrefetch).not.toHaveBeenCalled();
    expect(module.getStats()).toEqual({
      started: false,
      finished: false,
      unavailable: false,
      prefetched: 0,
      deferred: 0,
      errors: 0,
      remaining: 0,
    });
  });

  it('dispose cancels the fallback start timeout', () => {
    const env = createEnv({ ready: 'none' });
    const module = createMenuPreloadModule();
    module.init(env.ctx);
    expect(env.timers.size).toBe(1);
    const [id, entry] = env.timers.entries().next().value;

    module.dispose();
    expect(env.win.clearTimeout).toHaveBeenCalledWith(id);
    expect(env.timers.size).toBe(0);
    // Late timer callback is ignored.
    entry.cb();
    expect(env.win.requestIdleCallback).not.toHaveBeenCalled();
    expect(module.getStats().started).toBe(false);
    expect(module.getStats().remaining).toBe(0);
  });

  it('dispose cancels a busy retry timeout', async () => {
    const env = createEnv({ ready: 'resolved' });
    const module = createMenuPreloadModule();
    module.init(env.ctx);
    await flushMicrotasks();

    env.win.ScreenIsLoading = true;
    env.nextIdle();
    expect(env.timers.size).toBe(1);
    const [id, entry] = env.timers.entries().next().value;

    module.dispose();
    expect(env.win.clearTimeout).toHaveBeenCalledWith(id);
    expect(env.timers.size).toBe(0);
    entry.cb();
    expect(env.win.requestIdleCallback).toHaveBeenCalledTimes(1);
    expect(module.getStats().remaining).toBe(0);
  });

  it('can be initialised again after dispose with fresh stats and a full queue', async () => {
    const env = createEnv({ ready: 'resolved' });
    const module = createMenuPreloadModule();
    module.init(env.ctx);
    await flushMicrotasks();
    env.nextIdle();
    expect(module.getStats().prefetched).toBe(1);

    module.dispose();
    expect(env.idleCallbacks.size).toBe(0);
    module.init(env.ctx);
    await flushMicrotasks();
    expect(env.idleCallbacks.size).toBe(1);
    expect(module.getStats()).toEqual({
      started: true,
      finished: false,
      unavailable: false,
      prefetched: 0,
      deferred: 0,
      errors: 0,
      remaining: 11,
    });

    runAllIdle(env, 11);
    expect(env.order.slice(-11)).toEqual(EXPECTED_ORDER);
    expect(module.getStats()).toEqual({
      started: true,
      finished: true,
      unavailable: false,
      prefetched: 11,
      deferred: 0,
      errors: 0,
      remaining: 0,
    });
  });

  it('init while active disposes the previous pending work before restarting', async () => {
    const env = createEnv({ ready: 'resolved' });
    const module = createMenuPreloadModule();
    module.init(env.ctx);
    await flushMicrotasks();
    expect(env.idleCallbacks.size).toBe(1);

    module.init(env.ctx);
    await flushMicrotasks();
    expect(env.win.cancelIdleCallback).toHaveBeenCalledTimes(1);
    expect(env.idleCallbacks.size).toBe(1);
    expect(module.getStats().prefetched).toBe(0);
    expect(module.getStats().remaining).toBe(11);
  });
});
