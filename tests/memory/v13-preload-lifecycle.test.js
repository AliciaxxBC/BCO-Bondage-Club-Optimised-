/**
 * Independent v1.3 menu-preload lifecycle and cleanup tests.
 *
 * These tests exercise the public `menu-preload` module contract with a fake
 * ctx/window and controllable idle callbacks/timers, without `src/core` imports.
 * They are independent of the module's own unit tests: they check the frozen
 * 11-target preload list, readiness waiting, one target per idle step, busy
 * deferral, the setTimeout fallback, graceful unavailability, disposal of every
 * pending handle, re-initialisation and repeated init/dispose cycles.
 *
 * These are synthetic unit simulations, not live-game network measurements.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { BCO_LIMITS } from '../../src/shared/constants.js';
import {
  MENU_PREFETCH_TARGETS,
  createMenuPreloadModule,
  menuPreloadModules,
} from '../../src/optimisations/preload/index.js';

const EXPECTED_TARGETS = [
  { type: 'screen', module: 'Character', screen: 'Appearance' },
  { type: 'screen', module: 'Character', screen: 'Wardrobe' },
  { type: 'screen', module: 'Character', screen: 'InformationSheet' },
  { type: 'screen', module: 'Character', screen: 'Preference' },
  { type: 'file', file: 'Assets/LayerNames.csv' },
  { type: 'file', file: 'Assets/ColorGroups.csv' },
  { type: 'screen', module: 'Character', screen: 'FriendList' },
  { type: 'screen', module: 'Character', screen: 'Title' },
  { type: 'screen', module: 'Character', screen: 'OnlineProfile' },
  { type: 'screen', module: 'Character', screen: 'BackgroundSelection' },
  { type: 'screen', module: 'Character', screen: 'Relog' },
];

const EMPTY_STATS = {
  started: false,
  finished: false,
  unavailable: false,
  prefetched: 0,
  deferred: 0,
  errors: 0,
  remaining: 0,
};

function expectStatsShape(stats) {
  expect(Object.keys(stats).sort()).toEqual([
    'deferred',
    'errors',
    'finished',
    'prefetched',
    'remaining',
    'started',
    'unavailable',
  ]);
  expect(typeof stats.started).toBe('boolean');
  expect(typeof stats.finished).toBe('boolean');
  expect(typeof stats.unavailable).toBe('boolean');
  expect(typeof stats.prefetched).toBe('number');
  expect(typeof stats.deferred).toBe('number');
  expect(typeof stats.errors).toBe('number');
  expect(typeof stats.remaining).toBe('number');
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks() {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

function createFakeCtx(win, options = {}) {
  const hooks = {};
  const counters = [];
  const errors = [];
  const events = [];
  const disposeCallbacks = [];

  const diagnostics = {
    info: vi.fn(),
    warn: vi.fn(),
    event: vi.fn((message) => events.push(message)),
    note: vi.fn(),
    counter: vi.fn((name, delta = 1) => counters.push({ name, delta })),
    error: vi.fn((message, error) => errors.push({ message, error })),
  };

  const ctx = {
    win,
    api: {},
    hook: vi.fn((target, priority, callback) => {
      hooks[target] = { priority, callback };
      return true;
    }),
    onDispose: vi.fn((fn) => {
      if (typeof options.onDispose === 'function') options.onDispose(fn);
      else disposeCallbacks.push(fn);
    }),
    diagnostics,
    now: () => 0,
  };

  return { ctx, hooks, counters, errors, events, disposeCallbacks, diagnostics };
}

function createPreloadHarness(options = {}) {
  const opts = {
    load: 'resolved',
    withIdle: true,
    withTimeout: true,
    withTextPrefetch: true,
    withTextPrefetchFile: true,
    onScreen: null,
    onFile: null,
    ...options,
  };

  const idleQueue = new Map();
  const timeouts = new Map();
  const cancelledIdle = [];
  const clearedTimeouts = [];
  const screenCalls = [];
  const fileCalls = [];
  const calls = [];
  let nextIdleId = 1;
  let nextTimeoutId = 1;

  const win = { ScreenIsLoading: false };
  if (opts.load !== 'none' && opts.load !== null) {
    const loadValue = opts.load === 'resolved' ? Promise.resolve() : opts.load;
    win.GameReadyState = { load: loadValue };
  }

  if (opts.withTimeout) {
    win.setTimeout = vi.fn((fn, delay) => {
      const id = nextTimeoutId++;
      timeouts.set(id, { fn, delay });
      return id;
    });
    win.clearTimeout = vi.fn((id) => {
      clearedTimeouts.push(id);
      timeouts.delete(id);
    });
  }

  if (opts.withIdle) {
    win.requestIdleCallback = vi.fn((cb, idleOptions) => {
      const id = nextIdleId++;
      idleQueue.set(id, { cb, options: idleOptions });
      return id;
    });
    win.cancelIdleCallback = vi.fn((id) => {
      cancelledIdle.push(id);
      idleQueue.delete(id);
    });
  }

  if (opts.withTextPrefetch) {
    win.TextPrefetch = vi.fn((module, screen) => {
      screenCalls.push([module, screen]);
      calls.push({ type: 'screen', module, screen });
      if (typeof opts.onScreen === 'function') opts.onScreen(module, screen);
      return { module, screen };
    });
  }

  if (opts.withTextPrefetchFile) {
    win.TextPrefetchFile = vi.fn((file) => {
      fileCalls.push(file);
      calls.push({ type: 'file', file });
      if (typeof opts.onFile === 'function') opts.onFile(file);
      return { file };
    });
  }

  const env = createFakeCtx(win);
  const module = createMenuPreloadModule();

  function start() {
    module.init(env.ctx);
    return { env, module };
  }

  function runNextIdle() {
    const first = idleQueue.entries().next();
    if (first.done) return null;
    const [id, entry] = first.value;
    idleQueue.delete(id);
    if (typeof entry.cb === 'function') {
      entry.cb({ didTimeout: false, timeRemaining: () => 50 });
    }
    return id;
  }

  function runAllIdle(maxSteps = 60) {
    let steps = 0;
    while (idleQueue.size > 0) {
      if (steps >= maxSteps) throw new Error('idle callback chain did not finish');
      runNextIdle();
      steps += 1;
    }
    return steps;
  }

  function runNextTimeout() {
    const first = timeouts.entries().next();
    if (first.done) return null;
    const [id, entry] = first.value;
    timeouts.delete(id);
    entry.fn();
    return { id, delay: entry.delay };
  }

  function runAllTimeouts(maxSteps = 30) {
    const ran = [];
    let steps = 0;
    while (timeouts.size > 0) {
      if (steps >= maxSteps) throw new Error('timeout chain did not finish');
      ran.push(runNextTimeout());
      steps += 1;
    }
    return ran;
  }

  function timeoutsWithDelay(delay) {
    return Array.from(timeouts.entries())
      .filter(([, entry]) => entry.delay === delay)
      .map(([id, entry]) => ({ id, ...entry }));
  }

  function peekIdleCallback() {
    const first = idleQueue.entries().next();
    return first.done ? null : first.value[1].cb;
  }

  function peekTimeout() {
    const first = timeouts.entries().next();
    return first.done ? null : { id: first.value[0], ...first.value[1] };
  }

  function totalPrefetched() {
    return screenCalls.length + fileCalls.length;
  }

  return {
    win,
    env,
    module,
    start,
    idleQueue,
    timeouts,
    cancelledIdle,
    clearedTimeouts,
    screenCalls,
    fileCalls,
    calls,
    runNextIdle,
    runAllIdle,
    runNextTimeout,
    runAllTimeouts,
    timeoutsWithDelay,
    peekIdleCallback,
    peekTimeout,
    totalPrefetched,
  };
}

let savedGlobals = null;

beforeEach(() => {
  // Ensure real/global game bindings never shadow the fake window fallbacks.
  savedGlobals = {};
  for (const name of ['GameReadyState', 'ScreenIsLoading']) {
    if (Object.prototype.hasOwnProperty.call(globalThis, name)) {
      savedGlobals[name] = globalThis[name];
      try {
        delete globalThis[name];
      } catch {
        // Ignore non-configurable bindings.
      }
    }
  }
});

afterEach(() => {
  for (const name of ['GameReadyState', 'ScreenIsLoading']) {
    try {
      delete globalThis[name];
    } catch {
      // Ignore non-configurable bindings.
    }
    if (savedGlobals && Object.prototype.hasOwnProperty.call(savedGlobals, name)) {
      try {
        globalThis[name] = savedGlobals[name];
      } catch {
        // Ignore non-writable bindings.
      }
    }
  }
  savedGlobals = null;
});

describe('v1.3 menu-preload module shape and target list', () => {
  it('exports the production module and the exact 11-entry frozen target list', () => {
    expect(Array.isArray(menuPreloadModules)).toBe(true);
    expect(menuPreloadModules).toHaveLength(1);
    expect(menuPreloadModules[0].id).toBe('menu-preload');

    const module = createMenuPreloadModule();
    expect(module.id).toBe('menu-preload');
    expect(typeof module.init).toBe('function');
    expect(typeof module.dispose).toBe('function');
    expect(typeof module.getStats).toBe('function');
    expect(module.getStats()).toEqual(EMPTY_STATS);
    expectStatsShape(module.getStats());

    expect(Array.isArray(MENU_PREFETCH_TARGETS)).toBe(true);
    expect(MENU_PREFETCH_TARGETS).toHaveLength(11);
    expect(Object.isFrozen(MENU_PREFETCH_TARGETS)).toBe(true);
    expect(MENU_PREFETCH_TARGETS).toEqual(
      EXPECTED_TARGETS.map(({ type, ...target }) => target),
    );
    for (const target of MENU_PREFETCH_TARGETS) {
      expect(Object.isFrozen(target)).toBe(true);
    }
  });

  it('registers no game hooks, no diagnostic counters and no timers before init', () => {
    const harness = createPreloadHarness();
    const { env } = harness.start();
    expect(env.ctx.hook).not.toHaveBeenCalled();
    expect(env.hooks).toEqual({});
    expect(env.counters).toEqual([]);
    expect(env.ctx.onDispose).toHaveBeenCalledTimes(1);
    expect(env.disposeCallbacks).toHaveLength(1);
    expect(env.errors).toEqual([]);
    expect(env.events).toEqual([]);
  });
});

describe('v1.3 menu-preload scheduling and readiness', () => {
  it('waits for GameReadyState.load, then prefetches one target per idle step in order', async () => {
    const deferred = createDeferred();
    const harness = createPreloadHarness({ load: deferred.promise });
    const { env, module } = harness.start();

    await flushMicrotasks();
    // Not started yet: the game-load promise is still pending.
    expect(module.getStats()).toEqual({ ...EMPTY_STATS, remaining: 11 });
    expect(harness.idleQueue.size).toBe(0);
    expect(harness.timeouts.size).toBe(0);
    expect(harness.totalPrefetched()).toBe(0);

    deferred.resolve();
    await flushMicrotasks();
    expect(module.getStats()).toEqual({
      started: true,
      finished: false,
      unavailable: false,
      prefetched: 0,
      deferred: 0,
      errors: 0,
      remaining: 11,
    });
    expect(harness.idleQueue.size).toBe(1);
    expect(harness.win.requestIdleCallback).toHaveBeenCalledTimes(1);
    const idleCall = harness.win.requestIdleCallback.mock.calls[0];
    expect(typeof idleCall[0]).toBe('function');
    expect(idleCall[1]).toEqual({ timeout: BCO_LIMITS.MENU_PRELOAD_IDLE_TIMEOUT_MS });

    let remaining = 11;
    for (let step = 0; step < 11; step++) {
      expect(harness.idleQueue.size).toBe(1);
      expect(harness.totalPrefetched()).toBe(step);
      const idleId = harness.runNextIdle();
      expect(idleId).not.toBeNull();
      expect(harness.totalPrefetched()).toBe(step + 1);
      remaining -= 1;
      expect(module.getStats().remaining).toBe(remaining);
      expect(module.getStats().prefetched).toBe(step + 1);
      expect(module.getStats().finished).toBe(step === 10);
      expect(harness.idleQueue.size).toBe(step === 10 ? 0 : 1);
      if (step < 10) {
        const nextIdleCall = harness.win.requestIdleCallback.mock.calls[step + 1];
        expect(nextIdleCall[1]).toEqual({ timeout: BCO_LIMITS.MENU_PRELOAD_IDLE_TIMEOUT_MS });
      }
    }

    expect(harness.calls).toEqual(EXPECTED_TARGETS);
    expect(harness.screenCalls).toEqual([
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
    expect(harness.fileCalls).toEqual(['Assets/LayerNames.csv', 'Assets/ColorGroups.csv']);
    expect(harness.win.requestIdleCallback).toHaveBeenCalledTimes(11);
    expect(harness.timeouts.size).toBe(0);
    expect(module.getStats()).toEqual({
      started: true,
      finished: true,
      unavailable: false,
      prefetched: 11,
      deferred: 0,
      errors: 0,
      remaining: 0,
    });
    expect(MENU_PREFETCH_TARGETS).toHaveLength(11);
    expect(env.errors).toEqual([]);
    expect(env.counters).toEqual([]);
  });

  it('does not start when disposed while the game-load promise is still pending', async () => {
    const deferred = createDeferred();
    const harness = createPreloadHarness({ load: deferred.promise });
    const { env, module } = harness.start();

    await flushMicrotasks();
    expect(harness.idleQueue.size).toBe(0);
    module.dispose();
    deferred.resolve();
    await flushMicrotasks();

    expect(harness.idleQueue.size).toBe(0);
    expect(harness.timeouts.size).toBe(0);
    expect(harness.totalPrefetched()).toBe(0);
    expect(module.getStats().remaining).toBe(0);
    expect(env.errors).toEqual([]);

    // Also verify cleanup through the registered onDispose callback.
    const harness2 = createPreloadHarness({ load: createDeferred().promise });
    const second = harness2.start();
    await flushMicrotasks();
    for (const fn of second.env.disposeCallbacks) fn();
    expect(harness2.idleQueue.size).toBe(0);
    expect(second.module.getStats().remaining).toBe(0);
  });

  it('stops quietly when the game-load promise rejects', async () => {
    const deferred = createDeferred();
    const harness = createPreloadHarness({ load: deferred.promise });
    const { module } = harness.start();

    deferred.reject(new Error('startup failed'));
    await flushMicrotasks();

    expect(harness.idleQueue.size).toBe(0);
    expect(harness.timeouts.size).toBe(0);
    expect(harness.totalPrefetched()).toBe(0);
    expect(module.getStats().remaining).toBe(0);
    expect(Object.keys(module.getStats()).sort()).toEqual([
      'deferred',
      'errors',
      'finished',
      'prefetched',
      'remaining',
      'started',
      'unavailable',
    ]);
  });

  it('uses one MENU_PRELOAD_START_DELAY_MS timeout when no game-load promise exists', async () => {
    const harness = createPreloadHarness({ load: 'none' });
    const { env, module } = harness.start();
    await flushMicrotasks();

    expect(module.getStats().started).toBe(false);
    expect(module.getStats().remaining).toBe(11);
    expect(harness.idleQueue.size).toBe(0);
    expect(harness.timeoutsWithDelay(BCO_LIMITS.MENU_PRELOAD_START_DELAY_MS)).toHaveLength(1);
    expect(harness.timeouts.size).toBe(1);

    const ran = harness.runNextTimeout();
    expect(ran.delay).toBe(BCO_LIMITS.MENU_PRELOAD_START_DELAY_MS);
    expect(module.getStats().started).toBe(true);
    expect(module.getStats().remaining).toBe(11);
    expect(harness.idleQueue.size).toBe(1);

    expect(harness.runAllIdle()).toBe(11);
    expect(harness.calls).toEqual(EXPECTED_TARGETS);
    expect(module.getStats()).toMatchObject({
      started: true,
      finished: true,
      prefetched: 11,
      remaining: 0,
    });
    expect(harness.timeouts.size).toBe(0);
    expect(env.errors).toEqual([]);
  });

  it('falls back to setTimeout(0) steps when requestIdleCallback is unavailable', async () => {
    const harness = createPreloadHarness({ withIdle: false });
    const { module } = harness.start();
    await flushMicrotasks();

    expect(module.getStats().started).toBe(true);
    expect(module.getStats().remaining).toBe(11);
    expect(harness.timeoutsWithDelay(0)).toHaveLength(1);

    let steps = 0;
    while (harness.timeouts.size > 0 && steps < 20) {
      const before = harness.totalPrefetched();
      const ran = harness.runNextTimeout();
      expect(ran.delay).toBe(0);
      expect(harness.totalPrefetched()).toBe(before + 1);
      steps += 1;
    }
    expect(steps).toBe(11);
    expect(harness.timeouts.size).toBe(0);
    expect(harness.calls).toEqual(EXPECTED_TARGETS);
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

  it('falls back to setTimeout(0) steps when requestIdleCallback throws', async () => {
    const harness = createPreloadHarness();
    harness.win.requestIdleCallback = vi.fn(() => {
      throw new Error('idle callback unavailable');
    });
    harness.win.cancelIdleCallback = vi.fn();
    const { module } = harness.start();
    await flushMicrotasks();

    expect(module.getStats().started).toBe(true);
    expect(harness.timeoutsWithDelay(0)).toHaveLength(1);
    harness.runAllTimeouts(20);
    expect(harness.calls).toEqual(EXPECTED_TARGETS);
    expect(module.getStats()).toMatchObject({
      started: true,
      finished: true,
      prefetched: 11,
      remaining: 0,
    });
  });
});

describe('v1.3 menu-preload busy deferral, unavailability and errors', () => {
  it('defers without consuming the queue while ScreenIsLoading is true and resumes after one retry', async () => {
    const harness = createPreloadHarness();
    const { module } = harness.start();
    await flushMicrotasks();

    harness.win.ScreenIsLoading = true;
    expect(harness.idleQueue.size).toBe(1);
    harness.runNextIdle();
    expect(harness.totalPrefetched()).toBe(0);
    expect(module.getStats()).toMatchObject({ deferred: 1, remaining: 11 });
    expect(harness.idleQueue.size).toBe(0);
    expect(harness.timeoutsWithDelay(BCO_LIMITS.MENU_PRELOAD_BUSY_RETRY_MS)).toHaveLength(1);

    // The retry timeout only requests another idle callback; still busy -> defer again.
    harness.runNextTimeout();
    expect(harness.idleQueue.size).toBe(1);
    expect(harness.totalPrefetched()).toBe(0);
    expect(module.getStats().deferred).toBe(1);
    harness.runNextIdle();
    expect(harness.totalPrefetched()).toBe(0);
    expect(module.getStats()).toMatchObject({ deferred: 2, remaining: 11 });
    expect(harness.timeoutsWithDelay(BCO_LIMITS.MENU_PRELOAD_BUSY_RETRY_MS)).toHaveLength(1);

    harness.runNextTimeout();
    expect(harness.idleQueue.size).toBe(1);
    harness.win.ScreenIsLoading = false;
    harness.runNextIdle();
    expect(harness.totalPrefetched()).toBe(1);
    expect(harness.calls[0]).toEqual(EXPECTED_TARGETS[0]);
    expect(module.getStats()).toMatchObject({
      deferred: 2,
      prefetched: 1,
      remaining: 10,
    });
    expect(harness.idleQueue.size).toBe(1);

    // Busy deferral in the middle of the queue must keep the unconsumed target.
    harness.runNextIdle();
    expect(harness.totalPrefetched()).toBe(2);
    expect(module.getStats().remaining).toBe(9);
    harness.win.ScreenIsLoading = true;
    harness.runNextIdle();
    expect(harness.totalPrefetched()).toBe(2);
    expect(module.getStats()).toMatchObject({ deferred: 3, remaining: 9 });
    expect(harness.timeoutsWithDelay(BCO_LIMITS.MENU_PRELOAD_BUSY_RETRY_MS)).toHaveLength(1);
    harness.runNextTimeout();
    harness.win.ScreenIsLoading = false;
    harness.runNextIdle();
    expect(harness.totalPrefetched()).toBe(3);
    expect(harness.calls[2]).toEqual(EXPECTED_TARGETS[2]);

    expect(harness.runAllIdle()).toBe(8);
    expect(harness.calls).toEqual(EXPECTED_TARGETS);
    expect(module.getStats()).toEqual({
      started: true,
      finished: true,
      unavailable: false,
      prefetched: 11,
      deferred: 3,
      errors: 0,
      remaining: 0,
    });
    expect(harness.idleQueue.size).toBe(0);
    expect(harness.timeouts.size).toBe(0);
  });

  it('stops gracefully when the needed prefetch function is missing', async () => {
    const noScreenPrefetch = createPreloadHarness({ withTextPrefetch: false });
    const first = noScreenPrefetch.start();
    await flushMicrotasks();
    noScreenPrefetch.runNextIdle();
    expect(noScreenPrefetch.totalPrefetched()).toBe(0);
    expect(first.module.getStats()).toEqual({
      started: true,
      finished: true,
      unavailable: true,
      prefetched: 0,
      deferred: 0,
      errors: 0,
      remaining: 0,
    });
    expect(noScreenPrefetch.idleQueue.size).toBe(0);
    expect(noScreenPrefetch.timeouts.size).toBe(0);
    expect(first.env.errors).toEqual([]);

    const noFilePrefetch = createPreloadHarness({ withTextPrefetchFile: false });
    const second = noFilePrefetch.start();
    await flushMicrotasks();
    noFilePrefetch.runAllIdle();
    expect(noFilePrefetch.screenCalls).toHaveLength(4);
    expect(second.module.getStats()).toEqual({
      started: true,
      finished: true,
      unavailable: true,
      prefetched: 4,
      deferred: 0,
      errors: 0,
      remaining: 0,
    });
    expect(noFilePrefetch.idleQueue.size).toBe(0);
    expect(noFilePrefetch.timeouts.size).toBe(0);
  });

  it('counts per-item errors and continues with the remaining targets', async () => {
    const harness = createPreloadHarness({
      onScreen: (module, screen) => {
        if (screen === 'InformationSheet') throw new Error('one screen failed');
      },
      onFile: (file) => {
        if (file === 'Assets/ColorGroups.csv') throw new Error('one file failed');
      },
    });
    const { module, env } = harness.start();
    await flushMicrotasks();

    expect(harness.runAllIdle()).toBe(11);
    expect(harness.calls).toEqual(EXPECTED_TARGETS);
    expect(module.getStats()).toEqual({
      started: true,
      finished: true,
      unavailable: false,
      prefetched: 9,
      deferred: 0,
      errors: 2,
      remaining: 0,
    });
    expect(harness.idleQueue.size).toBe(0);
    expect(env.errors).toEqual([]);
  });
});

describe('v1.3 menu-preload disposal, re-init and repeated cycles', () => {
  it('cancels a pending idle callback on dispose and ignores the stale callback', async () => {
    const harness = createPreloadHarness();
    const { module } = harness.start();
    await flushMicrotasks();

    expect(harness.idleQueue.size).toBe(1);
    const staleCallback = harness.peekIdleCallback();
    expect(typeof staleCallback).toBe('function');
    const pendingId = harness.idleQueue.keys().next().value;

    module.dispose();
    expect(harness.cancelledIdle).toEqual([pendingId]);
    expect(harness.idleQueue.size).toBe(0);
    expect(harness.timeouts.size).toBe(0);
    expect(module.getStats().remaining).toBe(0);
    expect(harness.totalPrefetched()).toBe(0);

    // A stale SDK/browser callback firing after dispose must be a no-op.
    expect(() => staleCallback({ didTimeout: false, timeRemaining: () => 50 })).not.toThrow();
    expect(harness.totalPrefetched()).toBe(0);
    expect(harness.idleQueue.size).toBe(0);
    expect(() => {
      module.dispose();
      module.dispose();
    }).not.toThrow();
  });

  it('cancels a pending busy retry timeout and a pending fallback-start timeout on dispose', async () => {
    const busyHarness = createPreloadHarness();
    const busy = busyHarness.start();
    await flushMicrotasks();
    busyHarness.win.ScreenIsLoading = true;
    busyHarness.runNextIdle();
    expect(busyHarness.timeouts.size).toBe(1);
    const pendingTimeout = busyHarness.peekTimeout();
    expect(pendingTimeout.delay).toBe(BCO_LIMITS.MENU_PRELOAD_BUSY_RETRY_MS);

    busy.module.dispose();
    expect(busyHarness.clearedTimeouts).toEqual([pendingTimeout.id]);
    expect(busyHarness.timeouts.size).toBe(0);
    expect(busyHarness.idleQueue.size).toBe(0);
    expect(busyHarness.totalPrefetched()).toBe(0);
    expect(() => pendingTimeout.fn()).not.toThrow();
    expect(busyHarness.totalPrefetched()).toBe(0);
    expect(busyHarness.idleQueue.size).toBe(0);

    // Fallback-start timeout path (no GameReadyState.load).
    const fallbackHarness = createPreloadHarness({ load: 'none' });
    const fallback = fallbackHarness.start();
    await flushMicrotasks();
    expect(fallbackHarness.timeouts.size).toBe(1);
    const fallbackTimeout = fallbackHarness.peekTimeout();
    expect(fallbackTimeout.delay).toBe(BCO_LIMITS.MENU_PRELOAD_START_DELAY_MS);
    for (const fn of fallback.env.disposeCallbacks) fn();
    expect(fallbackHarness.clearedTimeouts).toEqual([fallbackTimeout.id]);
    expect(fallbackHarness.timeouts.size).toBe(0);
    expect(fallback.module.getStats().started).toBe(false);
    expect(fallback.module.getStats().remaining).toBe(0);
    expect(() => fallbackTimeout.fn()).not.toThrow();
    expect(fallbackHarness.idleQueue.size).toBe(0);
    expect(fallbackHarness.totalPrefetched()).toBe(0);
  });

  it('dispose after completion is safe and keeps the completed stats', async () => {
    const harness = createPreloadHarness();
    const { env, module } = harness.start();
    await flushMicrotasks();
    harness.runAllIdle();
    expect(module.getStats()).toMatchObject({
      started: true,
      finished: true,
      prefetched: 11,
      remaining: 0,
    });

    expect(env.disposeCallbacks).toHaveLength(1);
    expect(() => {
      for (const fn of env.disposeCallbacks) fn();
      module.dispose();
    }).not.toThrow();
    expect(module.getStats()).toEqual({
      started: true,
      finished: true,
      unavailable: false,
      prefetched: 11,
      deferred: 0,
      errors: 0,
      remaining: 0,
    });
    expect(harness.idleQueue.size).toBe(0);
    expect(harness.timeouts.size).toBe(0);
    expect(harness.cancelledIdle).toEqual([]);
  });

  it('re-init resets state and cancels the previous pending idle handle', async () => {
    const harness = createPreloadHarness();
    const { env, module } = harness.start();
    await flushMicrotasks();
    expect(harness.idleQueue.size).toBe(1);
    const firstId = harness.idleQueue.keys().next().value;

    module.init(env.ctx);
    await flushMicrotasks();
    expect(harness.cancelledIdle).toEqual([firstId]);
    expect(harness.idleQueue.size).toBe(1);
    expect(module.getStats()).toMatchObject({
      started: true,
      finished: false,
      prefetched: 0,
      remaining: 11,
    });
    expect(harness.totalPrefetched()).toBe(0);

    expect(harness.runAllIdle()).toBe(11);
    expect(harness.calls).toEqual(EXPECTED_TARGETS);
    expect(module.getStats()).toMatchObject({ prefetched: 11, finished: true, remaining: 0 });
    expect(harness.idleQueue.size).toBe(0);
    // Old callbacks from the first init must not disturb the completed state.
    for (const fn of env.disposeCallbacks.slice(0, 1)) fn();
    expect(module.getStats()).toMatchObject({ prefetched: 11, finished: true });
  });

  it('leaves no pending handles across 30 init/dispose cycles and still completes a fresh run', async () => {
    const harness = createPreloadHarness();
    const module = createMenuPreloadModule();
    const previousEnvs = [];

    for (let cycle = 0; cycle < 30; cycle++) {
      const env = createFakeCtx(harness.win);
      previousEnvs.push(env);
      module.init(env.ctx);
      await flushMicrotasks();
      expect(harness.idleQueue.size).toBe(1);
      const prefetchedBefore = harness.totalPrefetched();

      if (cycle % 3 === 0) {
        // Dispose while a busy retry timeout is pending.
        harness.win.ScreenIsLoading = true;
        harness.runNextIdle();
        expect(harness.totalPrefetched()).toBe(prefetchedBefore);
        expect(harness.timeouts.size).toBe(1);
      } else if (cycle % 3 === 1) {
        // Consume one target, leaving the next idle callback pending.
        harness.win.ScreenIsLoading = false;
        harness.runNextIdle();
        expect(harness.totalPrefetched()).toBe(prefetchedBefore + 1);
      } // cycle % 3 === 2: dispose with the initial idle callback pending.
      harness.win.ScreenIsLoading = false;

      module.dispose();
      expect(harness.idleQueue.size).toBe(0);
      expect(harness.timeouts.size).toBe(0);
      expect(module.getStats().remaining).toBe(0);
      expect(env.errors).toEqual([]);
    }

    // After all cycles, a fresh init still performs the full verified list.
    const lastEnv = createFakeCtx(harness.win);
    previousEnvs.push(lastEnv);
    module.init(lastEnv.ctx);
    await flushMicrotasks();
    const callsBefore = harness.calls.length;
    expect(harness.runAllIdle()).toBe(11);
    expect(harness.calls.slice(callsBefore)).toEqual(EXPECTED_TARGETS);
    expect(module.getStats()).toMatchObject({
      started: true,
      finished: true,
      prefetched: 11,
      remaining: 0,
    });
    expect(harness.idleQueue.size).toBe(0);
    expect(harness.timeouts.size).toBe(0);

    // Stale onDispose callbacks from earlier init calls must only dispose their
    // own already-disposed controllers and must not disturb the final run.
    for (const env of previousEnvs.slice(0, -1)) {
      for (const fn of env.disposeCallbacks) fn();
    }
    expect(module.getStats()).toMatchObject({
      prefetched: 11,
      finished: true,
      remaining: 0,
    });
    expect(harness.idleQueue.size).toBe(0);
    expect(harness.timeouts.size).toBe(0);

    // The final context's onDispose callback leaves no pending handles.
    for (const fn of lastEnv.disposeCallbacks) fn();
    expect(harness.idleQueue.size).toBe(0);
    expect(harness.timeouts.size).toBe(0);
    expect(module.getStats().remaining).toBe(0);
  });

  it('init degrades gracefully without a window or timer APIs', async () => {
    const nullWinEnv = createFakeCtx(null);
    const module = createMenuPreloadModule();
    expect(() => module.init(nullWinEnv.ctx)).not.toThrow();
    expect(module.getStats()).toEqual({
      started: false,
      finished: true,
      unavailable: true,
      prefetched: 0,
      deferred: 0,
      errors: 0,
      remaining: 0,
    });
    expect(nullWinEnv.errors).toEqual([]);

    const bareWinEnv = createFakeCtx({});
    const module2 = createMenuPreloadModule();
    expect(() => module2.init(bareWinEnv.ctx)).not.toThrow();
    expect(module2.getStats()).toEqual({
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
