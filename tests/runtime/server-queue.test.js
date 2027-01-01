import { describe, expect, it, vi } from 'vitest';
import {
  createQueuePumpSkipper,
  createRuntimeModule,
  readSendQueue,
  RUNTIME_QUEUE_PRIORITY,
  runtimeModules,
  SERVER_QUEUE_PROCESS_TARGET,
} from '../../src/optimisations/runtime/index.js';

/**
 * Minimal fake module context, matching docs/INTEGRATION-CONTRACT.md.
 * Runtime module unit tests do not import core files.
 */
function createFakeCtx(win, options = {}) {
  const hooks = {};
  const counters = new Map();
  const errors = [];
  const disposeCallbacks = [];

  const diagnostics = {
    info: vi.fn(),
    warn: vi.fn(),
    event: vi.fn(),
    note: vi.fn(),
    counter: vi.fn((name, delta = 1) => {
      counters.set(name, (counters.get(name) || 0) + delta);
    }),
    error: vi.fn((message, error) => errors.push({ message, error })),
    ...(options.diagnostics || {}),
  };

  const ctx = {
    win,
    api: {},
    hook: vi.fn((target, priority, callback) => {
      if (options.hookResult === false) return false;
      if (options.hookThrows) throw options.hookThrows;
      hooks[target] = { priority, callback };
      return true;
    }),
    onDispose: vi.fn((fn) => disposeCallbacks.push(fn)),
    diagnostics,
    compat: options.compat,
    now: () => 0,
  };

  return { ctx, hooks, counters, errors, diagnostics, disposeCallbacks };
}

/** Call a hook callback the same way the Mod SDK does. */
function invokeHook(callback, baseFn, args = [], thisArg = undefined) {
  const next = (nextArgs) => baseFn.apply(thisArg, nextArgs);
  return callback.call(thisArg, args, next);
}

describe('runtime module shape', () => {
  it('exports one production module with id "runtime"', () => {
    expect(Array.isArray(runtimeModules)).toBe(true);
    expect(runtimeModules).toHaveLength(1);
    const [module] = runtimeModules;
    expect(module.id).toBe('runtime');
    expect(typeof module.init).toBe('function');
    expect(typeof module.dispose).toBe('function');
    expect(typeof module.getStats).toBe('function');
  });

  it('registers ServerSendQueueProcess at priority -10000 and exposes bounded stats', () => {
    const win = { ServerSendRateLimitQueue: [] };
    const env = createFakeCtx(win);
    const module = createRuntimeModule();

    expect(() => module.init(env.ctx)).not.toThrow();
    expect(env.ctx.hook).toHaveBeenCalledTimes(1);
    expect(env.ctx.hook.mock.calls[0][0]).toBe(SERVER_QUEUE_PROCESS_TARGET);
    expect(env.ctx.hook.mock.calls[0][0]).toBe('ServerSendQueueProcess');
    expect(env.ctx.hook.mock.calls[0][1]).toBe(RUNTIME_QUEUE_PRIORITY);
    expect(env.ctx.hook.mock.calls[0][1]).toBe(-10000);
    expect(typeof env.hooks.ServerSendQueueProcess.callback).toBe('function');
    expect(env.ctx.onDispose).toHaveBeenCalledTimes(1);
    expect(module.getStats()).toEqual({ hookRegistered: true, skipped: 0, basePumps: 0 });
    expect(env.errors).toEqual([]);
  });

  it('handles a missing hook target without throwing', () => {
    const env = createFakeCtx({ ServerSendRateLimitQueue: [] }, { hookResult: false });
    const module = createRuntimeModule();

    expect(() => module.init(env.ctx)).not.toThrow();
    expect(module.getStats()).toEqual({ hookRegistered: false, skipped: 0, basePumps: 0 });
    expect(env.errors).toEqual([]);
  });

  it('reports a hook registration failure once and keeps stats empty', () => {
    const env = createFakeCtx({ ServerSendRateLimitQueue: [] }, { hookThrows: new Error('boom') });
    const module = createRuntimeModule();

    expect(() => module.init(env.ctx)).not.toThrow();
    expect(module.getStats()).toEqual({ hookRegistered: false, skipped: 0, basePumps: 0 });
    expect(env.errors).toHaveLength(1);
    expect(env.errors[0].message).toMatch(/runtime/i);
  });
});

describe('runtime ServerSendQueueProcess idle pump skip', () => {
  it('skips the base call when the queue is empty and counts the skipped pump', () => {
    const win = { ServerSendRateLimitQueue: [] };
    const env = createFakeCtx(win);
    const module = createRuntimeModule();
    module.init(env.ctx);

    const base = vi.fn(() => 'base-result');
    const args = [];
    const thisArg = { marker: 'this' };

    for (let i = 0; i < 5; i++) {
      const result = invokeHook(env.hooks.ServerSendQueueProcess.callback, base, args, thisArg);
      expect(result).toBeUndefined();
    }

    expect(base).not.toHaveBeenCalled();
    expect(env.counters.get('runtime.idlePumpsSkipped')).toBe(5);
    expect(env.counters.get('runtime.basePumps') || 0).toBe(0);
    expect(module.getStats()).toEqual({ hookRegistered: true, skipped: 5, basePumps: 0 });
    expect(win.ServerSendRateLimitQueue).toEqual([]);
    expect(args).toEqual([]);
  });

  it('calls the base once with the same args and this when messages are queued', () => {
    const win = { ServerSendRateLimitQueue: [{ Message: 'ChatRoomChat', args: [{}] }] };
    const env = createFakeCtx(win);
    const module = createRuntimeModule();
    module.init(env.ctx);

    const args = ['original-arg'];
    const thisArg = { marker: 'send-context' };
    const base = vi.fn(function baseProcess(a) {
      expect(this).toBe(thisArg);
      expect(a).toBe('original-arg');
      return 'base-result';
    });

    const returned = invokeHook(env.hooks.ServerSendQueueProcess.callback, base, args, thisArg);

    expect(returned).toBe('base-result');
    expect(base).toHaveBeenCalledTimes(1);
    expect(base.mock.instances[0]).toBe(thisArg);
    expect(base.mock.calls[0]).toEqual(['original-arg']);
    expect(args).toEqual(['original-arg']);
    expect(win.ServerSendRateLimitQueue).toHaveLength(1);
    expect(env.counters.get('runtime.basePumps')).toBe(1);
    expect(env.counters.get('runtime.idlePumpsSkipped') || 0).toBe(0);
    expect(module.getStats()).toEqual({ hookRegistered: true, skipped: 0, basePumps: 1 });
  });

  it('delegates to the base when the queue binding is not available', () => {
    const win = {};
    const env = createFakeCtx(win);
    const module = createRuntimeModule();
    module.init(env.ctx);

    const base = vi.fn(() => 'delegated');
    const returned = invokeHook(env.hooks.ServerSendQueueProcess.callback, base, [], undefined);

    expect(returned).toBe('delegated');
    expect(base).toHaveBeenCalledTimes(1);
    expect(module.getStats()).toEqual({ hookRegistered: true, skipped: 0, basePumps: 1 });
  });

  it('delegates when reading the queue throws', () => {
    const win = {};
    Object.defineProperty(win, 'ServerSendRateLimitQueue', {
      configurable: true,
      get() {
        throw new Error('queue read failed');
      },
    });
    const env = createFakeCtx(win);
    const module = createRuntimeModule();
    module.init(env.ctx);

    const base = vi.fn(() => 'ok');
    const returned = invokeHook(env.hooks.ServerSendQueueProcess.callback, base, [], undefined);

    expect(returned).toBe('ok');
    expect(base).toHaveBeenCalledTimes(1);
    expect(module.getStats()).toEqual({ hookRegistered: true, skipped: 0, basePumps: 1 });
  });

  it('propagates base-game errors unchanged', () => {
    const win = { ServerSendRateLimitQueue: [{ Message: 'Ping' }] };
    const env = createFakeCtx(win);
    const module = createRuntimeModule();
    module.init(env.ctx);

    const boom = new Error('base failed');
    const base = vi.fn(() => {
      throw boom;
    });

    expect(() => invokeHook(env.hooks.ServerSendQueueProcess.callback, base, [], undefined)).toThrow(boom);
    expect(base).toHaveBeenCalledTimes(1);
  });

  it('still skips idle pumps when diagnostics fail', () => {
    const win = { ServerSendRateLimitQueue: [] };
    const env = createFakeCtx(win, {
      diagnostics: {
        counter: () => {
          throw new Error('diagnostics failed');
        },
      },
    });
    const module = createRuntimeModule();
    expect(() => module.init(env.ctx)).not.toThrow();

    const base = vi.fn(() => 'never');
    expect(() => invokeHook(env.hooks.ServerSendQueueProcess.callback, base, [], undefined)).not.toThrow();
    expect(base).not.toHaveBeenCalled();
    expect(module.getStats()).toEqual({ hookRegistered: true, skipped: 1, basePumps: 0 });
  });

  it('follows a replaced or removed window queue without caching a stale array', () => {
    const win = { ServerSendRateLimitQueue: [] };
    const env = createFakeCtx(win);
    const module = createRuntimeModule();
    module.init(env.ctx);
    const callback = env.hooks.ServerSendQueueProcess.callback;
    const base = vi.fn(() => 'sent');

    // Idle on the first array.
    expect(invokeHook(callback, base)).toBeUndefined();

    // Replacing the window array with a non-empty one must be seen immediately.
    win.ServerSendRateLimitQueue = [{ Message: 'Ping' }];
    expect(invokeHook(callback, base)).toBe('sent');
    win.ServerSendRateLimitQueue.length = 0;
    expect(invokeHook(callback, base)).toBeUndefined();

    // A non-array window value is ignored; with no readable queue the base runs.
    win.ServerSendRateLimitQueue = { length: 0 };
    expect(invokeHook(callback, base)).toBe('sent');

    // Removing the window queue also falls back to the base (no lexical queue in Node).
    delete win.ServerSendRateLimitQueue;
    expect(invokeHook(callback, base)).toBe('sent');
    expect(base).toHaveBeenCalledTimes(3);
    expect(module.getStats()).toEqual({ hookRegistered: true, skipped: 2, basePumps: 3 });
  });

  it('prefers the game lexical queue over a window shadow so queued messages cannot stall', () => {
    const lexicalQueue = [];
    const shadowQueue = [{ Message: 'ChatRoomChat', args: [{}] }];
    globalThis.ServerSendRateLimitQueue = lexicalQueue;
    try {
      const win = { ServerSendRateLimitQueue: shadowQueue };
      const env = createFakeCtx(win);
      const module = createRuntimeModule();
      module.init(env.ctx);
      const base = vi.fn(() => 'sent');
      const callback = env.hooks.ServerSendQueueProcess.callback;

      // Lexical queue empty: idle skip is safe even with a window shadow.
      expect(invokeHook(callback, base)).toBeUndefined();
      expect(base).not.toHaveBeenCalled();

      // Lexical queue non-empty while the window shadow is empty: base must pump.
      lexicalQueue.push({ Message: 'ChatRoomChat', args: [{}] });
      win.ServerSendRateLimitQueue = [];
      expect(invokeHook(callback, base)).toBe('sent');
      expect(base).toHaveBeenCalledTimes(1);
      expect(module.getStats()).toEqual({ hookRegistered: true, skipped: 1, basePumps: 1 });
      module.dispose();
    } finally {
      delete globalThis.ServerSendRateLimitQueue;
    }
  });

  it('delegates when the window queue getter throws after earlier idle skips', () => {
    const win = { ServerSendRateLimitQueue: [] };
    const env = createFakeCtx(win);
    const module = createRuntimeModule();
    module.init(env.ctx);
    const callback = env.hooks.ServerSendQueueProcess.callback;
    const base = vi.fn(() => 'sent');
    expect(invokeHook(callback, base)).toBeUndefined();

    delete win.ServerSendRateLimitQueue;
    Object.defineProperty(win, 'ServerSendRateLimitQueue', {
      configurable: true,
      get() {
        throw new Error('queue read failed');
      },
    });
    expect(invokeHook(callback, base)).toBe('sent');
    expect(base).toHaveBeenCalledTimes(1);
  });

  it('binds the diagnostics counter once and stays safe if the counter is missing later', () => {
    const win = { ServerSendRateLimitQueue: [] };
    const env = createFakeCtx(win);
    const module = createRuntimeModule();
    module.init(env.ctx);
    const originalCounter = env.diagnostics.counter;

    // Replacing counter after init must not break the hot path (the bound one is used).
    env.ctx.diagnostics.counter = null;
    const base = vi.fn(() => 'sent');
    expect(invokeHook(env.hooks.ServerSendQueueProcess.callback, base)).toBeUndefined();
    expect(originalCounter).toHaveBeenCalledWith('runtime.idlePumpsSkipped', 1);
    expect(base).not.toHaveBeenCalled();
  });

  it('transitions between idle skip and real pump as the queue changes', () => {
    const win = { ServerSendRateLimitQueue: [] };
    const env = createFakeCtx(win);
    const module = createRuntimeModule();
    module.init(env.ctx);
    const base = vi.fn(() => 'sent');

    const callback = env.hooks.ServerSendQueueProcess.callback;
    invokeHook(callback, base);
    invokeHook(callback, base);
    win.ServerSendRateLimitQueue.push({ Message: 'ChatRoomChat', args: [{}] });
    expect(invokeHook(callback, base)).toBe('sent');
    win.ServerSendRateLimitQueue.length = 0;
    expect(invokeHook(callback, base)).toBeUndefined();
    expect(base).toHaveBeenCalledTimes(1);
    expect(module.getStats()).toEqual({ hookRegistered: true, skipped: 3, basePumps: 1 });
  });

  it('resets state when disposed through the module onDispose callback', () => {
    const win = { ServerSendRateLimitQueue: [] };
    const env = createFakeCtx(win);
    const module = createRuntimeModule();
    module.init(env.ctx);
    const callback = env.hooks.ServerSendQueueProcess.callback;
    const base = vi.fn(() => 'sent');
    invokeHook(callback, base);
    expect(module.getStats().skipped).toBe(1);

    expect(() => env.disposeCallbacks.forEach((fn) => fn())).not.toThrow();
    expect(module.getStats()).toEqual({ hookRegistered: false, skipped: 0, basePumps: 0 });

    // After disposal the late callback delegates to the base (fail-safe).
    expect(invokeHook(callback, base)).toBe('sent');
    expect(base).toHaveBeenCalledTimes(1);
  });

  it('dispose() is safe to call repeatedly', () => {
    const env = createFakeCtx({ ServerSendRateLimitQueue: [] });
    const module = createRuntimeModule();
    module.init(env.ctx);
    expect(() => {
      module.dispose();
      module.dispose();
    }).not.toThrow();
    expect(module.getStats()).toEqual({ hookRegistered: false, skipped: 0, basePumps: 0 });
  });
});

describe('readSendQueue helper', () => {
  it('prefers the lexical queue, falls back to the window property and ignores non-arrays', () => {
    const queue = [];
    expect(readSendQueue({ ServerSendRateLimitQueue: queue })).toBe(queue);
    expect(readSendQueue({ ServerSendRateLimitQueue: {} })).toBeNull();
    expect(readSendQueue(null)).toBeNull();
    expect(readSendQueue(undefined)).toBeNull();

    const lexicalQueue = [];
    const shadowQueue = [{ Message: 'shadow' }];
    globalThis.ServerSendRateLimitQueue = lexicalQueue;
    try {
      expect(readSendQueue({ ServerSendRateLimitQueue: shadowQueue })).toBe(lexicalQueue);
      expect(readSendQueue(null)).toBe(lexicalQueue);
      globalThis.ServerSendRateLimitQueue = {};
      expect(readSendQueue({ ServerSendRateLimitQueue: shadowQueue })).toBe(shadowQueue);
    } finally {
      delete globalThis.ServerSendRateLimitQueue;
    }
  });

  it('never throws for hostile windows', () => {
    const win = {};
    Object.defineProperty(win, 'ServerSendRateLimitQueue', {
      get() {
        throw new Error('nope');
      },
    });
    expect(readSendQueue(win)).toBeNull();
  });
});

describe('createQueuePumpSkipper direct API', () => {
  it('works without diagnostics and exposes counters', () => {
    const win = { ServerSendRateLimitQueue: [] };
    const skipper = createQueuePumpSkipper({ win });
    const base = vi.fn();
    expect(skipper.hook.call({}, [], base)).toBeUndefined();
    expect(base).not.toHaveBeenCalled();
    expect(skipper.getStats()).toEqual({ skipped: 1, basePumps: 0, disposed: false });
    skipper.dispose();
    expect(skipper.getStats().disposed).toBe(true);
  });
});

describe('runtime compatibility gate (external addon hooks)', () => {
  it('skips the idle pump when the compat service reports the target exclusive', () => {
    const win = { ServerSendRateLimitQueue: [] };
    const calls = [];
    const compat = {
      isTargetExclusive(target) {
        calls.push(target);
        return true;
      },
    };
    const env = createFakeCtx(win, { compat });
    const module = createRuntimeModule();
    module.init(env.ctx);
    const base = vi.fn(() => 'sent');

    expect(invokeHook(env.hooks.ServerSendQueueProcess.callback, base)).toBeUndefined();
    expect(calls).toEqual(['ServerSendQueueProcess']);
    expect(base).not.toHaveBeenCalled();
    expect(module.getStats()).toEqual({ hookRegistered: true, skipped: 1, basePumps: 0 });
  });

  it('delegates to the base chain when another mod hooks ServerSendQueueProcess', () => {
    const win = { ServerSendRateLimitQueue: [] };
    const compat = { isTargetExclusive: vi.fn(() => false) };
    const env = createFakeCtx(win, { compat });
    const module = createRuntimeModule();
    module.init(env.ctx);
    const args = ['original'];
    const thisArg = { marker: 'ctx' };
    const base = vi.fn(function baseProcess(a) {
      expect(this).toBe(thisArg);
      expect(a).toBe('original');
      return 'base-result';
    });

    // Even with an empty queue the base chain must run so the other addon's
    // hook (which may sit inside BCO, or around it expecting the base side
    // effects) still runs.
    expect(invokeHook(env.hooks.ServerSendQueueProcess.callback, base, args, thisArg)).toBe('base-result');
    expect(base).toHaveBeenCalledTimes(1);
    expect(base.mock.instances[0]).toBe(thisArg);
    expect(args).toEqual(['original']);
    expect(compat.isTargetExclusive).toHaveBeenCalledWith('ServerSendQueueProcess');
    expect(env.counters.get('runtime.idlePumpsSkipped') || 0).toBe(0);
    expect(env.counters.get('runtime.basePumps')).toBe(1);
    expect(module.getStats()).toEqual({ hookRegistered: true, skipped: 0, basePumps: 1 });
    expect(win.ServerSendRateLimitQueue).toEqual([]);
  });

  it('delegates when the compat service reports non-boolean, throws, or is malformed', () => {
    const cases = [
      { isTargetExclusive: () => undefined },
      { isTargetExclusive: () => 'yes' },
      { isTargetExclusive: () => { throw new Error('compat failed'); } },
      {},
      { isTargetExclusive: null },
    ];
    for (const compat of cases) {
      const win = { ServerSendRateLimitQueue: [] };
      const env = createFakeCtx(win, { compat });
      const module = createRuntimeModule();
      expect(() => module.init(env.ctx)).not.toThrow();
      const base = vi.fn(() => 'sent');
      expect(invokeHook(env.hooks.ServerSendQueueProcess.callback, base)).toBe('sent');
      expect(base).toHaveBeenCalledTimes(1);
      expect(module.getStats()).toEqual({ hookRegistered: true, skipped: 0, basePumps: 1 });
    }
  });

  it('propagates base errors unchanged when the compat gate delegates', () => {
    const win = { ServerSendRateLimitQueue: [] };
    const env = createFakeCtx(win, { compat: { isTargetExclusive: () => false } });
    const module = createRuntimeModule();
    module.init(env.ctx);
    const boom = new Error('base failed');
    const base = vi.fn(() => {
      throw boom;
    });
    expect(() => invokeHook(env.hooks.ServerSendQueueProcess.callback, base)).toThrow(boom);
    expect(base).toHaveBeenCalledTimes(1);
  });

  it('uses the gate on every call so a later addon load stops the skip', () => {
    const win = { ServerSendRateLimitQueue: [] };
    let exclusive = true;
    const env = createFakeCtx(win, { compat: { isTargetExclusive: () => exclusive } });
    const module = createRuntimeModule();
    module.init(env.ctx);
    const base = vi.fn(() => 'sent');
    const callback = env.hooks.ServerSendQueueProcess.callback;

    expect(invokeHook(callback, base)).toBeUndefined();
    expect(base).not.toHaveBeenCalled();
    exclusive = false;
    expect(invokeHook(callback, base)).toBe('sent');
    expect(base).toHaveBeenCalledTimes(1);
    exclusive = true;
    expect(invokeHook(callback, base)).toBeUndefined();
    expect(module.getStats()).toEqual({ hookRegistered: true, skipped: 2, basePumps: 1 });
  });

  it('does not consult the compatibility gate when the queue is non-empty', () => {
    const win = { ServerSendRateLimitQueue: [{ Message: 'Ping', args: [] }] };
    const compat = { isTargetExclusive: vi.fn(() => true) };
    const env = createFakeCtx(win, { compat });
    const module = createRuntimeModule();
    module.init(env.ctx);
    const base = vi.fn(() => 'sent');

    expect(invokeHook(env.hooks.ServerSendQueueProcess.callback, base)).toBe('sent');
    expect(base).toHaveBeenCalledTimes(1);
    expect(compat.isTargetExclusive).not.toHaveBeenCalled();
  });
});
