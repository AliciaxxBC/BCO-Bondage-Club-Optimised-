import { describe, it, expect, vi } from 'vitest';
import { createInputResizeCoalescer } from '../../src/optimisations/rendering/input-resize.js';

/**
 * Deterministic fake window with a manual animation-frame queue and timer
 * queue. No real timers are involved, so tests are synchronous and stable.
 */
function createFakeWin({ raf = true, cancelRaf = true, timer = true } = {}) {
  const frames = new Map();
  const timers = new Map();
  let nextId = 1;
  const win = {};

  if (raf) {
    win.requestAnimationFrame = vi.fn((cb) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    });
    if (cancelRaf) {
      win.cancelAnimationFrame = vi.fn((id) => {
        frames.delete(id);
      });
    }
  }

  if (timer) {
    win.setTimeout = vi.fn((cb, ms) => {
      const id = nextId++;
      timers.set(id, { cb, ms });
      return id;
    });
    win.clearTimeout = vi.fn((id) => {
      timers.delete(id);
    });
  }

  return {
    win,
    frames,
    timers,
    flushFrames() {
      const callbacks = Array.from(frames.values());
      frames.clear();
      for (const cb of callbacks) cb(16);
    },
    flushTimers() {
      const entries = Array.from(timers.values());
      timers.clear();
      for (const entry of entries) entry.cb();
    },
  };
}

function createDiagnostics() {
  const counters = new Map();
  const errors = [];
  const diagnostics = {
    info: vi.fn(),
    warn: vi.fn(),
    event: vi.fn(),
    counter: vi.fn((name, delta = 1) => {
      counters.set(name, (counters.get(name) || 0) + delta);
    }),
    note: vi.fn(),
    error: vi.fn((message, error) => {
      errors.push({ message, error });
    }),
  };
  return {
    diagnostics,
    counters,
    errors,
    count(name) {
      return counters.get(name) || 0;
    },
  };
}

/**
 * Models the ModSDK hook wrapper: `next` is created inside a call that is
 * bound to the textarea used as `this`, so `next` keeps that context even
 * when it is called later from an animation frame.
 */
function invokeHook(hook, textarea, args, base) {
  const next = (nextArgs) => base.call(textarea, nextArgs);
  return hook.call(textarea, args, next);
}

describe('createInputResizeCoalescer', () => {
  it('defers the base handler and runs it once for many events in one frame', () => {
    const env = createFakeWin();
    const diag = createDiagnostics();
    let currentNow = 0;
    const coalescer = createInputResizeCoalescer({
      win: env.win,
      diagnostics: diag.diagnostics,
      now: () => currentNow,
    });

    const textarea = { id: 'InputChat', value: 'hello' };
    const base = vi.fn(function () {
      return 'base-result';
    });
    const events = [
      { type: 'input', data: 'h' },
      { type: 'input', data: 'he' },
      { type: 'input', data: 'hel' },
      { type: 'input', data: 'hell' },
      { type: 'input', data: 'hello' },
    ];

    for (const event of events) {
      const result = invokeHook(coalescer.hook, textarea, [event], base);
      expect(result).toBeUndefined();
    }

    expect(base).not.toHaveBeenCalled();
    expect(env.win.requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(env.frames.size).toBe(1);
    expect(diag.count('rendering.inputEvents')).toBe(5);
    expect(diag.count('rendering.inputPasses')).toBe(0);

    currentNow = 1234;
    env.flushFrames();

    expect(base).toHaveBeenCalledTimes(1);
    expect(base.mock.instances[0]).toBe(textarea);
    expect(base.mock.calls[0][0]).toEqual([events[4]]);
    expect(diag.count('rendering.inputPasses')).toBe(1);
    expect(coalescer.getStats()).toEqual({
      pending: false,
      scheduled: false,
      lastPassAt: 1234,
    });

    // Flushing again with no pending work must not call the base handler.
    env.flushFrames();
    expect(base).toHaveBeenCalledTimes(1);
    expect(diag.count('rendering.inputPasses')).toBe(1);
  });

  it('uses the latest invocation context when several textareas call before a frame', () => {
    const env = createFakeWin();
    const coalescer = createInputResizeCoalescer({ win: env.win });
    const base = vi.fn();
    const first = { id: 'first', value: 'one' };
    const second = { id: 'second', value: 'two' };
    const firstEvent = { type: 'input' };
    const secondEvent = { type: 'input' };

    invokeHook(coalescer.hook, first, [firstEvent], base);
    invokeHook(coalescer.hook, second, [secondEvent], base);
    expect(env.win.requestAnimationFrame).toHaveBeenCalledTimes(1);

    env.flushFrames();

    expect(base).toHaveBeenCalledTimes(1);
    expect(base.mock.instances[0]).toBe(second);
    expect(base.mock.calls[0][0]).toEqual([secondEvent]);
  });

  it('runs one pass per frame for events that arrive in different frames', () => {
    const env = createFakeWin();
    const coalescer = createInputResizeCoalescer({ win: env.win });
    const textarea = { value: 'a' };
    const base = vi.fn();

    invokeHook(coalescer.hook, textarea, [{ type: 'input', n: 1 }], base);
    env.flushFrames();
    expect(base).toHaveBeenCalledTimes(1);
    expect(env.win.requestAnimationFrame).toHaveBeenCalledTimes(1);

    invokeHook(coalescer.hook, textarea, [{ type: 'input', n: 2 }], base);
    expect(base).toHaveBeenCalledTimes(1);
    expect(env.win.requestAnimationFrame).toHaveBeenCalledTimes(2);

    env.flushFrames();
    expect(base).toHaveBeenCalledTimes(2);
    expect(base.mock.calls[0][0][0].n).toBe(1);
    expect(base.mock.calls[1][0][0].n).toBe(2);
  });

  it('passes through synchronously when called without an object context', () => {
    const env = createFakeWin();
    const diag = createDiagnostics();
    const coalescer = createInputResizeCoalescer({ win: env.win, diagnostics: diag.diagnostics });
    const args = [{ type: 'input' }];
    const next = vi.fn(() => 'sync-result');

    const result = coalescer.hook.call(undefined, args, next);

    expect(result).toBe('sync-result');
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(args);
    expect(env.win.requestAnimationFrame).not.toHaveBeenCalled();
    expect(diag.count('rendering.inputEvents')).toBe(0);
  });

  it('lets synchronous base errors propagate for the pass-through path', () => {
    const env = createFakeWin();
    const coalescer = createInputResizeCoalescer({ win: env.win });
    const error = new Error('base failed immediately');
    const next = vi.fn(() => {
      throw error;
    });

    expect(() => coalescer.hook.call(null, [{ type: 'input' }], next)).toThrow(error);
    expect(env.win.requestAnimationFrame).not.toHaveBeenCalled();
  });

  it('reports deferred base errors and keeps later frames working', () => {
    const env = createFakeWin();
    const diag = createDiagnostics();
    const coalescer = createInputResizeCoalescer({ win: env.win, diagnostics: diag.diagnostics });
    const textarea = { value: 'x' };
    const error = new Error('base failed during frame');
    const base = vi.fn().mockImplementationOnce(() => {
      throw error;
    }).mockImplementation(() => 'ok');

    invokeHook(coalescer.hook, textarea, [{ type: 'input', n: 1 }], base);
    expect(() => env.flushFrames()).not.toThrow();

    expect(base).toHaveBeenCalledTimes(1);
    expect(diag.diagnostics.error).toHaveBeenCalledTimes(1);
    expect(diag.diagnostics.error.mock.calls[0][0]).toMatch(/ChatRoomChatInputChangeHandler|chat input/i);
    expect(diag.errors[0].error).toBe(error);
    expect(diag.count('rendering.inputErrors')).toBe(1);
    expect(diag.count('rendering.inputPasses')).toBe(1);
    expect(coalescer.getStats().pending).toBe(false);
    expect(coalescer.getStats().scheduled).toBe(false);

    invokeHook(coalescer.hook, textarea, [{ type: 'input', n: 2 }], base);
    env.flushFrames();
    expect(base).toHaveBeenCalledTimes(2);
    expect(diag.count('rendering.inputErrors')).toBe(1);
    expect(diag.count('rendering.inputPasses')).toBe(2);
  });

  it('falls back to setTimeout(16) when requestAnimationFrame is missing', () => {
    const env = createFakeWin({ raf: false });
    const coalescer = createInputResizeCoalescer({ win: env.win });
    const textarea = { value: 'x' };
    const base = vi.fn();

    invokeHook(coalescer.hook, textarea, [{ type: 'input' }], base);

    expect(base).not.toHaveBeenCalled();
    expect(env.win.setTimeout).toHaveBeenCalledTimes(1);
    expect(env.win.setTimeout.mock.calls[0][1]).toBe(16);
    expect(env.timers.size).toBe(1);

    env.flushTimers();
    expect(base).toHaveBeenCalledTimes(1);
  });

  it('falls back to setTimeout when requestAnimationFrame throws', () => {
    const env = createFakeWin({ raf: false });
    env.win.requestAnimationFrame = vi.fn(() => {
      throw new Error('rAF unavailable');
    });
    const coalescer = createInputResizeCoalescer({ win: env.win });
    const base = vi.fn();

    invokeHook(coalescer.hook, { value: 'x' }, [{ type: 'input' }], base);

    expect(base).not.toHaveBeenCalled();
    expect(env.win.setTimeout).toHaveBeenCalledTimes(1);
    env.flushTimers();
    expect(base).toHaveBeenCalledTimes(1);
    expect(coalescer.getStats().scheduled).toBe(false);
  });

  it('runs synchronously as a last resort when no scheduler is available', () => {
    const env = createFakeWin({ raf: false, timer: false });
    const coalescer = createInputResizeCoalescer({ win: env.win, now: () => 555 });
    const textarea = { value: 'x' };
    const base = vi.fn(() => 'done');

    const result = invokeHook(coalescer.hook, textarea, [{ type: 'input' }], base);

    expect(result).toBeUndefined();
    expect(base).toHaveBeenCalledTimes(1);
    expect(coalescer.getStats()).toEqual({ pending: false, scheduled: false, lastPassAt: 555 });
  });

  it('cancels a pending animation frame on dispose and cancels nothing afterwards', () => {
    const env = createFakeWin();
    const coalescer = createInputResizeCoalescer({ win: env.win });
    const textarea = { value: 'x' };
    const base = vi.fn();

    invokeHook(coalescer.hook, textarea, [{ type: 'input' }], base);
    expect(env.frames.size).toBe(1);
    const frameId = Array.from(env.frames.keys())[0];

    coalescer.dispose();

    expect(env.win.cancelAnimationFrame).toHaveBeenCalledWith(frameId);
    expect(env.frames.size).toBe(0);
    expect(coalescer.getStats()).toEqual({ pending: false, scheduled: false, lastPassAt: 0 });

    // A cancelled callback must not run the base handler, even if some
    // scheduler still invokes it later.
    env.flushFrames();
    expect(base).not.toHaveBeenCalled();

    // Calls that reach the hook after dispose run the base handler directly.
    const result = invokeHook(coalescer.hook, textarea, [{ type: 'input' }], base);
    expect(result).toBeUndefined();
    expect(base).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending timer on dispose when using the timer fallback', () => {
    const env = createFakeWin({ raf: false });
    const coalescer = createInputResizeCoalescer({ win: env.win });
    const base = vi.fn();

    invokeHook(coalescer.hook, { value: 'x' }, [{ type: 'input' }], base);
    const timerId = Array.from(env.timers.keys())[0];
    coalescer.dispose();

    expect(env.win.clearTimeout).toHaveBeenCalledWith(timerId);
    env.flushTimers();
    expect(base).not.toHaveBeenCalled();
  });

  it('keeps working when diagnostics throw', () => {
    const env = createFakeWin();
    const diagnostics = {
      counter: vi.fn(() => {
        throw new Error('counter broke');
      }),
      error: vi.fn(() => {
        throw new Error('error reporter broke');
      }),
    };
    const coalescer = createInputResizeCoalescer({ win: env.win, diagnostics });
    const base = vi.fn(() => {
      throw new Error('base broke');
    });

    expect(() => invokeHook(coalescer.hook, { value: 'x' }, [{ type: 'input' }], base)).not.toThrow();
    expect(() => env.flushFrames()).not.toThrow();
    expect(base).toHaveBeenCalledTimes(1);
  });

  it('treats a scheduler that flushes synchronously as complete', () => {
    const win = {
      requestAnimationFrame: vi.fn((cb) => {
        cb(1);
        return 42;
      }),
      cancelAnimationFrame: vi.fn(),
    };
    const coalescer = createInputResizeCoalescer({ win });
    const base = vi.fn();

    invokeHook(coalescer.hook, { value: 'x' }, [{ type: 'input' }], base);

    expect(base).toHaveBeenCalledTimes(1);
    expect(coalescer.getStats().scheduled).toBe(false);
    expect(coalescer.getStats().pending).toBe(false);
    expect(win.cancelAnimationFrame).not.toHaveBeenCalled();
  });

  it('delegates every event synchronously when the compatibility gate is not exclusive', () => {
    const env = createFakeWin();
    const diag = createDiagnostics();
    const compat = { isTargetExclusive: vi.fn(() => false) };
    const coalescer = createInputResizeCoalescer({
      win: env.win,
      diagnostics: diag.diagnostics,
      compat,
    });
    const textarea = { value: 'x' };
    const base = vi.fn((nextArgs) => `result-${nextArgs[0].id}`);
    const argsA = [{ id: 'a' }];
    const argsB = [{ id: 'b' }];

    const resultA = invokeHook(coalescer.hook, textarea, argsA, base);
    const resultB = invokeHook(coalescer.hook, textarea, argsB, base);

    expect(resultA).toBe('result-a');
    expect(resultB).toBe('result-b');
    expect(base).toHaveBeenCalledTimes(2);
    expect(base.mock.calls[0][0]).toBe(argsA);
    expect(base.mock.calls[1][0]).toBe(argsB);
    expect(env.win.requestAnimationFrame).not.toHaveBeenCalled();
    expect(compat.isTargetExclusive).toHaveBeenCalledTimes(2);
    expect(compat.isTargetExclusive).toHaveBeenCalledWith('ChatRoomChatInputChangeHandler');
    expect(diag.count('rendering.inputEvents')).toBe(0);
    expect(diag.count('rendering.inputPasses')).toBe(0);
  });

  it('delegates synchronously when the compatibility gate throws and keeps base errors', () => {
    const env = createFakeWin();
    const compat = {
      isTargetExclusive: vi.fn(() => {
        throw new Error('metadata failed');
      }),
    };
    const coalescer = createInputResizeCoalescer({ win: env.win, compat });
    const error = new Error('base failed');
    const base = vi.fn(() => {
      throw error;
    });
    const args = [{ type: 'input' }];

    expect(() => invokeHook(coalescer.hook, { value: 'x' }, args, base)).toThrow(error);
    expect(base).toHaveBeenCalledTimes(1);
    expect(base).toHaveBeenCalledWith(args);
    expect(env.win.requestAnimationFrame).not.toHaveBeenCalled();
  });

  it('uses the rAF coalescing fast path when the compatibility gate is exclusive', () => {
    const env = createFakeWin();
    const compat = { isTargetExclusive: vi.fn(() => true) };
    const coalescer = createInputResizeCoalescer({ win: env.win, compat });
    const textarea = { value: 'x' };
    const base = vi.fn();

    invokeHook(coalescer.hook, textarea, [{ type: 'input', n: 1 }], base);
    invokeHook(coalescer.hook, textarea, [{ type: 'input', n: 2 }], base);
    expect(base).not.toHaveBeenCalled();
    expect(env.frames.size).toBe(1);
    expect(compat.isTargetExclusive).toHaveBeenCalledTimes(2);

    env.flushFrames();
    expect(base).toHaveBeenCalledTimes(1);
    expect(base.mock.calls[0][0][0].n).toBe(2);
  });
});
