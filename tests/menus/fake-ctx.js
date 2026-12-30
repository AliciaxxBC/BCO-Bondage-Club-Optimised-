import { vi } from 'vitest';

/**
 * Minimal fake module context, matching docs/INTEGRATION-CONTRACT.md.
 * Menu-cache unit tests do not import core files.
 */
export function createFakeCtx(win, options = {}) {
  const hooks = {};
  const errors = [];
  const disposeCallbacks = [];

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
    hook: vi.fn((target, priority, callback) => {
      if (typeof options.onHook === 'function') {
        const outcome = options.onHook(target, priority, callback);
        if (outcome === false) return false;
        if (outcome === 'throw') throw new Error(`hook registration failed for ${target}`);
      }
      hooks[target] = { priority, callback };
      return true;
    }),
    onDispose: vi.fn((fn) => disposeCallbacks.push(fn)),
    diagnostics,
    caches: options.caches,
    compat: options.compat,
    now: () => 0,
  };

  return { ctx, hooks, errors, disposeCallbacks, diagnostics };
}

/** Call a hook callback the same way the Mod SDK does. */
export function invokeHook(callback, baseFn, args = [], thisArg = undefined) {
  const next = (nextArgs) => baseFn.apply(thisArg, nextArgs);
  return callback.call(thisArg, args, next);
}
