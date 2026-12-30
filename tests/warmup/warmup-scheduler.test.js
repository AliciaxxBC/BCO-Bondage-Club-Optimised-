import { describe, it, expect, vi } from 'vitest';
import { BCO_LIMITS } from '../../src/shared/constants.js';
import { createWarmupScheduler } from '../../src/shared/warmup-scheduler.js';

/**
 * Fake window with controllable idle callbacks, timeouts, input listeners and
 * an injectable clock. No src/core imports.
 */
function createEnv(options = {}) {
  const { withIdle = true, withTimeout = true, withEvents = true, start = 1000 } = options;
  let nextId = 1;
  const idle = new Map();
  const timers = new Map();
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
  const win = {};
  if (withIdle) {
    win.requestIdleCallback = vi.fn((cb, opts) => {
      const id = nextId++;
      idle.set(id, { cb, opts });
      return id;
    });
    win.cancelIdleCallback = vi.fn((id) => {
      idle.delete(id);
    });
  }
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
  if (withEvents) {
    win.addEventListener = vi.fn((type, handler, opts) => {
      if (!listeners.has(type)) listeners.set(type, new Map());
      listeners.get(type).set(handler, opts);
    });
    win.removeEventListener = vi.fn((type, handler) => {
      listeners.get(type)?.delete(handler);
    });
  }
  return {
    win,
    clock,
    idle,
    timers,
    listeners,
    fireIdle(deadline = { didTimeout: false, timeRemaining: () => 50 }) {
      const first = idle.entries().next().value;
      if (!first) throw new Error('no idle callback scheduled');
      idle.delete(first[0]);
      first[1].cb(deadline);
      return first[1];
    },
    fireTimer(delay = null) {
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
      return found[1];
    },
    timerDelays() {
      return [...timers.values()].map((entry) => entry.delay);
    },
    idleOptions() {
      return [...idle.values()].map((entry) => entry.opts);
    },
    fire(type) {
      const set = listeners.get(type);
      if (!set) return;
      for (const handler of [...set.keys()]) handler({ type });
    },
    listenerCount() {
      let total = 0;
      for (const set of listeners.values()) total += set.size;
      return total;
    },
  };
}

describe('warmup scheduler - idle slices and budgets', () => {
  it('schedules one idle callback with the timeout option and budgets each slice', () => {
    const env = createEnv();
    const budgets = [];
    const metas = [];
    const scheduler = createWarmupScheduler({ win: env.win, now: env.clock.now });
    const cb = vi.fn((budget, meta) => {
      budgets.push(budget);
      metas.push(meta);
      env.clock.advance(1);
      return true;
    });

    expect(scheduler.schedule(cb)).toBe(true);
    expect(env.idle.size).toBe(1);
    expect(env.idleOptions()).toEqual([{ timeout: BCO_LIMITS.IMAGE_WARM_IDLE_TIMEOUT_MS }]);
    expect(cb).not.toHaveBeenCalled();
    expect(scheduler.getStats().pendingKind).toBe('idle');

    env.fireIdle({ didTimeout: false, timeRemaining: () => 50 });
    expect(budgets).toEqual([BCO_LIMITS.WARMUP_TASK_BUDGET_MS]);
    expect(metas[0]).toMatchObject({ didTimeout: false, timeRemaining: 50, budgetMs: 4 });
    expect(scheduler.getStats()).toMatchObject({
      tasks: 1,
      totalTaskMs: 1,
      maxTaskMs: 1,
      avgTaskMs: 1,
      budgetExceeded: 0,
    });
    // Returned true, so exactly one follow-up idle callback is armed.
    expect(env.idle.size).toBe(1);

    // A small remaining idle time limits the slice budget.
    env.fireIdle({ didTimeout: false, timeRemaining: () => 2.5 });
    expect(budgets[1]).toBe(2.5);

    // Returning false stops scheduling.
    cb.mockReturnValueOnce(false);
    // The previous call still returned true and re-armed; run it once more.
    env.fireIdle({ didTimeout: false, timeRemaining: () => 50 });
    expect(env.idle.size).toBe(0);
    expect(scheduler.getStats().pendingKind).toBeNull();

    scheduler.dispose();
  });

  it('defers without a retry timer when a deadline has too little idle time remaining', () => {
    const env = createEnv();
    const cb = vi.fn(() => true);
    const scheduler = createWarmupScheduler({ win: env.win, now: env.clock.now });
    scheduler.schedule(cb);

    env.fireIdle({ didTimeout: false, timeRemaining: () => 0.5 });
    expect(cb).not.toHaveBeenCalled();
    expect(env.idle.size).toBe(0);
    expect(env.timerDelays()).toEqual([]);
    expect(scheduler.getStats()).toMatchObject({
      deferredNoIdle: 1,
      tasks: 0,
      pendingKind: null,
      pendingReason: null,
    });

    // Input events must not re-arm the cleared request; a fresh schedule() does.
    env.fire('keydown');
    expect(env.timerDelays()).toEqual([]);
    expect(env.idle.size).toBe(0);
    env.clock.advance(BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS);
    expect(scheduler.schedule(cb)).toBe(true);
    expect(env.idle.size).toBe(1);
    env.fireIdle();
    expect(cb).toHaveBeenCalledTimes(1);
    scheduler.dispose();
  });

  it('defers didTimeout callbacks without work or a retry timer and re-arms on the next schedule', () => {
    const env = createEnv();
    const cb = vi.fn(() => true);
    const scheduler = createWarmupScheduler({ win: env.win, now: env.clock.now });
    scheduler.schedule(cb);

    env.fireIdle({ didTimeout: true, timeRemaining: () => 0 });
    expect(cb).not.toHaveBeenCalled();
    expect(env.idle.size).toBe(0);
    expect(env.timerDelays()).toEqual([]);
    expect(scheduler.getStats()).toMatchObject({
      tasks: 0,
      deferredNoIdle: 1,
      pendingKind: null,
      pendingReason: null,
    });

    // The next schedule() call arms one fresh idle request.
    expect(scheduler.schedule(cb)).toBe(true);
    expect(env.idle.size).toBe(1);
    env.fireIdle({ didTimeout: false, timeRemaining: () => 50 });
    expect(cb).toHaveBeenCalledTimes(1);
    expect(scheduler.getStats()).toMatchObject({ tasks: 1, deferredNoIdle: 1 });
    scheduler.dispose();
  });

  it('does not re-arm deferred work on input events after a didTimeout deferral', () => {
    const env = createEnv();
    const cb = vi.fn(() => true);
    const scheduler = createWarmupScheduler({ win: env.win, now: env.clock.now });
    scheduler.schedule(cb);
    env.fireIdle({ didTimeout: true, timeRemaining: () => 0 });
    expect(scheduler.getStats().deferredNoIdle).toBe(1);
    expect(env.idle.size).toBe(0);
    expect(env.timerDelays()).toEqual([]);

    // Repeated input after a timeout-only idle callback must not create quiet
    // timers or idle requests; the deferred request is dropped until a fresh
    // schedule() call from a new warm-up request.
    for (const type of ['keydown', 'pointerdown', 'wheel', 'keydown']) {
      env.fire(type);
      env.clock.advance(20);
      expect(env.idle.size).toBe(0);
      expect(env.timerDelays()).toEqual([]);
    }
    expect(scheduler.getStats()).toMatchObject({ tasks: 0, deferredNoIdle: 1, deferredInteraction: 0 });
    expect(cb).not.toHaveBeenCalled();

    env.clock.advance(BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS);
    expect(scheduler.schedule(cb)).toBe(true);
    expect(env.idle.size).toBe(1);
    env.fireIdle({ didTimeout: false, timeRemaining: () => 50 });
    expect(cb).toHaveBeenCalledTimes(1);
    scheduler.dispose();
  });

  it('measures overruns and isolates callback errors', () => {
    const env = createEnv();
    let advance = 6;
    const scheduler = createWarmupScheduler({ win: env.win, now: env.clock.now });
    scheduler.schedule(() => {
      env.clock.advance(advance);
      return true;
    });
    env.fireIdle();
    advance = 2;
    env.fireIdle();
    expect(scheduler.getStats()).toMatchObject({
      tasks: 2,
      totalTaskMs: 8,
      maxTaskMs: 6,
      avgTaskMs: 4,
      budgetExceeded: 1,
    });

    // A throwing callback is counted and stops scheduling.
    scheduler.schedule(() => {
      throw new Error('slice failed');
    });
    env.fireIdle();
    expect(scheduler.getStats().errors).toBe(1);
    expect(env.idle.size).toBe(0);
    scheduler.dispose();
  });

  it('replaces the callback and keeps a single pending handle', () => {
    const env = createEnv();
    const first = vi.fn(() => true);
    const second = vi.fn(() => false);
    const scheduler = createWarmupScheduler({ win: env.win, now: env.clock.now });
    scheduler.schedule(first);
    scheduler.schedule(second);
    expect(env.idle.size).toBe(1);
    env.fireIdle();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(env.idle.size).toBe(0);
    scheduler.dispose();
  });
});

describe('warmup scheduler - interaction awareness', () => {
  it('pauses for the quiet window after input and resumes in idle time', () => {
    const env = createEnv();
    const cb = vi.fn(() => true);
    const scheduler = createWarmupScheduler({ win: env.win, now: env.clock.now });

    env.fire('pointerdown');
    scheduler.schedule(cb);
    expect(env.idle.size).toBe(0);
    expect(cb).not.toHaveBeenCalled();
    expect(env.timerDelays()).toEqual([BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS]);
    expect(scheduler.getStats().deferredInteraction).toBe(1);
    expect(scheduler.isQuiet()).toBe(false);

    // 300 ms later the timer fires; the quiet window still has 450 ms left.
    env.clock.advance(300);
    env.fireTimer();
    expect(env.idle.size).toBe(0);
    expect(env.timerDelays()).toEqual([450]);
    expect(scheduler.getStats().deferredInteraction).toBe(2);

    env.clock.advance(450);
    env.fireTimer();
    expect(env.idle.size).toBe(1);
    expect(scheduler.isQuiet()).toBe(true);
    env.fireIdle();
    expect(cb).toHaveBeenCalledTimes(1);
    scheduler.dispose();
  });

  it('cancels a pending idle step when new input arrives', () => {
    const env = createEnv();
    const cb = vi.fn(() => true);
    const scheduler = createWarmupScheduler({ win: env.win, now: env.clock.now });
    scheduler.schedule(cb);
    expect(env.idle.size).toBe(1);
    const [id] = env.idle.keys();

    env.fire('keydown');
    expect(env.win.cancelIdleCallback).toHaveBeenCalledWith(id);
    expect(env.idle.size).toBe(0);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS]);

    env.clock.advance(BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS);
    env.fireTimer();
    expect(env.idle.size).toBe(1);
    env.fireIdle();
    expect(cb).toHaveBeenCalledTimes(1);
    scheduler.dispose();
  });

  it('treats pointerdown, keydown, wheel and touchstart as interaction', () => {
    for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
      const env = createEnv();
      const scheduler = createWarmupScheduler({ win: env.win, now: env.clock.now });
      expect(env.win.addEventListener).toHaveBeenCalledWith(type, expect.any(Function), {
        capture: true,
        passive: true,
      });
      env.fire(type);
      const cb = vi.fn(() => false);
      scheduler.schedule(cb);
      expect(env.idle.size).toBe(0);
      expect(env.timerDelays()).toEqual([BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS]);
      scheduler.dispose();
    }
  });

  it('removes all interaction listeners on dispose and ignores events afterwards', () => {
    const env = createEnv();
    const scheduler = createWarmupScheduler({ win: env.win, now: env.clock.now });
    expect(env.listenerCount()).toBe(4);
    scheduler.dispose();
    expect(env.win.removeEventListener).toHaveBeenCalledTimes(4);
    expect(env.listenerCount()).toBe(0);
    const cb = vi.fn(() => true);
    expect(scheduler.schedule(cb)).toBe(false);
    expect(env.idle.size).toBe(0);
    env.fire('pointerdown');
    scheduler.dispose();
    expect(env.idle.size).toBe(0);
  });

  it('records interaction without work and reports quiet state', () => {
    const env = createEnv();
    const scheduler = createWarmupScheduler({ win: env.win, now: env.clock.now });
    expect(scheduler.isQuiet()).toBe(true);
    env.fire('wheel');
    expect(scheduler.isQuiet()).toBe(false);
    env.clock.advance(BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS);
    expect(scheduler.isQuiet()).toBe(true);
    scheduler.dispose();
  });
});

describe('warmup scheduler - busy deferral, fallbacks and lifecycle', () => {
  it('defers while busy without consuming work and resumes after one retry timer', () => {
    const env = createEnv();
    let busy = true;
    const cb = vi.fn(() => false);
    const scheduler = createWarmupScheduler({
      win: env.win,
      now: env.clock.now,
      isBusy: () => busy,
    });
    scheduler.schedule(cb);
    expect(env.idle.size).toBe(0);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS]);
    expect(scheduler.getStats().deferredBusy).toBe(1);

    busy = false;
    env.fireTimer();
    expect(env.idle.size).toBe(1);
    // Busy again when the idle callback fires: still no work.
    busy = true;
    env.fireIdle();
    expect(cb).not.toHaveBeenCalled();
    expect(scheduler.getStats().deferredBusy).toBe(2);
    expect(env.timerDelays()).toEqual([BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS]);

    busy = false;
    env.fireTimer();
    env.fireIdle();
    expect(cb).toHaveBeenCalledTimes(1);
    scheduler.dispose();
  });

  it('treats a throwing busy check as not busy', () => {
    const env = createEnv();
    const cb = vi.fn(() => false);
    const scheduler = createWarmupScheduler({
      win: env.win,
      now: env.clock.now,
      isBusy: () => {
        throw new Error('busy check failed');
      },
    });
    scheduler.schedule(cb);
    expect(env.idle.size).toBe(1);
    env.fireIdle();
    expect(cb).toHaveBeenCalledTimes(1);
    scheduler.dispose();
  });

  it('reports unavailability when requestIdleCallback is missing and runs no timer work slices', () => {
    const env = createEnv({ withIdle: false });
    const onUnavailable = vi.fn();
    const cb = vi.fn(() => false);
    const scheduler = createWarmupScheduler({ win: env.win, now: env.clock.now, onUnavailable });
    expect(scheduler.schedule(cb)).toBe(false);
    expect(cb).not.toHaveBeenCalled();
    expect(env.timerDelays()).toEqual([]);
    expect(onUnavailable).toHaveBeenCalledTimes(1);
    expect(scheduler.isUnavailable()).toBe(true);
    expect(scheduler.getStats().unavailable).toBe(true);
    scheduler.dispose();
  });

  it('reports unavailability when requestIdleCallback throws and runs no timer work slices', () => {
    const env = createEnv();
    env.win.requestIdleCallback.mockImplementationOnce(() => {
      throw new Error('idle unavailable');
    });
    const onUnavailable = vi.fn();
    const cb = vi.fn(() => false);
    const scheduler = createWarmupScheduler({ win: env.win, now: env.clock.now, onUnavailable });
    expect(scheduler.schedule(cb)).toBe(false);
    expect(cb).not.toHaveBeenCalled();
    expect(env.timerDelays()).toEqual([]);
    expect(onUnavailable).toHaveBeenCalledTimes(1);
    expect(scheduler.getStats().unavailable).toBe(true);
    scheduler.dispose();
  });

  it('reports unavailability once when no scheduler API is usable', () => {
    const env = createEnv({ withIdle: false, withTimeout: false });
    const onUnavailable = vi.fn();
    const scheduler = createWarmupScheduler({
      win: env.win,
      now: env.clock.now,
      onUnavailable,
    });
    expect(scheduler.schedule(() => true)).toBe(false);
    expect(onUnavailable).toHaveBeenCalledTimes(1);
    expect(scheduler.isUnavailable()).toBe(true);
    expect(scheduler.getStats().unavailable).toBe(true);
    scheduler.dispose();
  });

  it('reports unavailability when a required wait timer cannot be scheduled', () => {
    const env = createEnv({ withTimeout: false });
    const onUnavailable = vi.fn();
    const scheduler = createWarmupScheduler({
      win: env.win,
      now: env.clock.now,
      isBusy: () => true,
      onUnavailable,
    });
    expect(scheduler.schedule(() => true)).toBe(false);
    expect(onUnavailable).toHaveBeenCalledTimes(1);
    expect(scheduler.getStats().deferredBusy).toBe(1);
    scheduler.dispose();
  });

  it('cancels pending handles and is idempotent on dispose', () => {
    const env = createEnv();
    const cb = vi.fn(() => true);
    const scheduler = createWarmupScheduler({ win: env.win, now: env.clock.now });
    scheduler.schedule(cb);
    const [id, escaped] = env.idle.entries().next().value;

    scheduler.cancel();
    expect(env.win.cancelIdleCallback).toHaveBeenCalledWith(id);
    expect(env.idle.size).toBe(0);
    // A late escaped callback does nothing after cancel.
    escaped.cb({ didTimeout: false, timeRemaining: () => 50 });
    expect(cb).not.toHaveBeenCalled();

    expect(scheduler.schedule(cb)).toBe(true);
    expect(env.idle.size).toBe(1);
    scheduler.dispose();
    expect(env.idle.size).toBe(0);
    expect(scheduler.getStats()).toMatchObject({ tasks: 0, pendingKind: null, unavailable: false });
    scheduler.dispose();
    expect(env.win.cancelIdleCallback).toHaveBeenCalledTimes(2);
  });
});
