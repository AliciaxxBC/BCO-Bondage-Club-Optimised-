import { describe, it, expect, vi } from 'vitest';
import {
  createTextWrapCache,
  createTextWrapController,
  createRenderingTextModule,
  renderingTextModules,
  TEXT_WRAP_PRIORITY,
  TEXT_WRAP_TARGET,
} from '../../src/optimisations/rendering/text-wrap.js';
import { renderingModules } from '../../src/optimisations/rendering/index.js';
import { BCO_LIMITS } from '../../src/shared/constants.js';

function createFakeEnv({ hookResult = true, font = '12px Arial' } = {}) {
  const hooks = {};
  const counters = new Map();
  const errors = [];
  const disposeCallbacks = [];

  const win = {
    MainCanvas: {
      font,
    },
  };

  const diagnostics = {
    info: vi.fn(),
    warn: vi.fn(),
    event: vi.fn(),
    counter: vi.fn((name, delta = 1) => counters.set(name, (counters.get(name) || 0) + delta)),
    note: vi.fn(),
    error: vi.fn((message, error) => errors.push({ message, error })),
  };

  const ctx = {
    win,
    hook: vi.fn((target, priority, callback) => {
      if (!hookResult) return false;
      hooks[target] = { priority, callback };
      return true;
    }),
    onDispose: vi.fn((fn) => disposeCallbacks.push(fn)),
    diagnostics,
    now: () => 0,
  };

  return { ctx, win, hooks, diagnostics, errors, disposeCallbacks };
}

/**
 * Fake R135-like fragmentText base function that counts calls and reads the
 * current font (so tests can prove that a font change causes a new base call).
 */
function createBase(win) {
  const base = vi.fn(function baseFragmentText(text, maxWidth) {
    const font = win.MainCanvas ? win.MainCanvas.font : 'none';
    return [`${font}|${text.slice(0, 5)}`, `w=${maxWidth}`];
  });
  return base;
}

function invoke(hook, args, base, thisArg = undefined) {
  const next = (nextArgs) => base.apply(thisArg, nextArgs);
  return hook.call(thisArg, args, next);
}

describe('createTextWrapCache', () => {
  it('stores, counts hits/misses and evicts the oldest entries at the limit', () => {
    const cache = createTextWrapCache({ limit: 2 });
    expect(cache.limit).toBe(2);

    expect(cache.get('a')).toBeNull();
    expect(cache.misses).toBe(1);
    cache.set('a', ['A']);
    cache.set('b', ['B']);
    expect(cache.get('a')).toEqual(['A']);
    expect(cache.hits).toBe(1);
    expect(cache.size).toBe(2);

    expect(cache.set('c', ['C'])).toBe(1);
    expect(cache.size).toBe(2);
    expect(cache.evictions).toBe(1);
    expect(cache.get('a')).toBeNull();
    expect(cache.get('b')).toEqual(['B']);
    expect(cache.get('c')).toEqual(['C']);

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.get('b')).toBeNull();
  });

  it('does not evict when replacing an existing key and uses a safe default limit', () => {
    const cache = createTextWrapCache({ limit: 2 });
    cache.set('a', ['A1']);
    cache.set('a', ['A2']);
    expect(cache.size).toBe(1);
    expect(cache.evictions).toBe(0);
    expect(cache.get('a')).toEqual(['A2']);

    const fallback = createTextWrapCache({ limit: 0 });
    expect(fallback.limit).toBe(BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES);
  });
});

describe('fragmentText wrap cache controller', () => {
  it('caches the base result and returns fresh array copies on hits', () => {
    const env = createFakeEnv();
    const controller = createTextWrapController({ win: env.win, diagnostics: env.diagnostics });
    const base = createBase(env.win);
    const args = ['hello world', 100];

    const first = invoke(controller.hook, args, base);
    expect(base).toHaveBeenCalledTimes(1);
    expect(base).toHaveBeenCalledWith('hello world', 100);
    expect(first).toEqual(['12px Arial|hello', 'w=100']);

    const second = invoke(controller.hook, ['hello world', 100], base);
    expect(base).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    expect(second).not.toBe(first);

    // Mutating a caller's result must not corrupt the cached entry.
    second.push('mutated');
    const third = invoke(controller.hook, ['hello world', 100], base);
    expect(base).toHaveBeenCalledTimes(1);
    expect(third).toEqual(['12px Arial|hello', 'w=100']);

    expect(controller.getStats()).toEqual({
      cacheSize: 1,
      cacheLimit: BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES,
      hits: 2,
      misses: 1,
      evictions: 0,
    });
  });

  it('treats a font change as a miss so wrapping is never stale', () => {
    const env = createFakeEnv({ font: '12px Arial' });
    const controller = createTextWrapController({ win: env.win, diagnostics: env.diagnostics });
    const base = createBase(env.win);

    invoke(controller.hook, ['same text', 80], base);
    invoke(controller.hook, ['same text', 80], base);
    expect(base).toHaveBeenCalledTimes(1);

    env.win.MainCanvas.font = '36px "Courier New", monospace';
    const afterChange = invoke(controller.hook, ['same text', 80], base);
    expect(base).toHaveBeenCalledTimes(2);
    expect(afterChange[0]).toContain('36px "Courier New", monospace');
    expect(controller.getStats().cacheSize).toBe(2);
  });

  it('treats text and width changes as different entries', () => {
    const env = createFakeEnv();
    const controller = createTextWrapController({ win: env.win, diagnostics: env.diagnostics });
    const base = createBase(env.win);

    invoke(controller.hook, ['alpha', 100], base);
    invoke(controller.hook, ['alpha', 140], base);
    invoke(controller.hook, ['beta', 100], base);
    expect(base).toHaveBeenCalledTimes(3);
    expect(controller.getStats().cacheSize).toBe(3);

    invoke(controller.hook, ['alpha', 100], base);
    expect(base).toHaveBeenCalledTimes(3);
    expect(controller.getStats().hits).toBe(1);
  });

  it('keeps the cache bounded and evicts the oldest entry', () => {
    const env = createFakeEnv();
    const controller = createTextWrapController({ win: env.win, diagnostics: env.diagnostics, limit: 2 });
    const base = createBase(env.win);

    invoke(controller.hook, ['one', 10], base);
    invoke(controller.hook, ['two', 10], base);
    invoke(controller.hook, ['three', 10], base);
    expect(controller.getStats()).toEqual({
      cacheSize: 2,
      cacheLimit: 2,
      hits: 0,
      misses: 3,
      evictions: 1,
    });

    // 'one' was evicted, so it must run the base function again.
    invoke(controller.hook, ['one', 10], base);
    expect(base).toHaveBeenCalledTimes(4);
    expect(controller.getStats().evictions).toBe(2);
  });

  it('does not cache non-array results or non-finite widths', () => {
    const env = createFakeEnv();
    const controller = createTextWrapController({ win: env.win, diagnostics: env.diagnostics });
    const nonArray = vi.fn(() => 'not-an-array');
    invoke(controller.hook, ['x', 50], nonArray);
    invoke(controller.hook, ['x', 50], nonArray);
    expect(nonArray).toHaveBeenCalledTimes(2);
    expect(controller.getStats().cacheSize).toBe(0);

    const base = createBase(env.win);
    invoke(controller.hook, ['x', Number.NaN], base);
    invoke(controller.hook, ['x', Infinity], base);
    expect(base).toHaveBeenCalledTimes(2);
    expect(controller.getStats().cacheSize).toBe(0);
  });

  it('propagates base errors unchanged and does not cache them', () => {
    const env = createFakeEnv();
    const controller = createTextWrapController({ win: env.win, diagnostics: env.diagnostics });
    const error = new Error('measureText exploded');
    const base = vi.fn(() => {
      throw error;
    });

    expect(() => invoke(controller.hook, ['boom', 10], base)).toThrow(error);
    expect(base).toHaveBeenCalledTimes(1);
    expect(controller.getStats().cacheSize).toBe(0);

    expect(() => invoke(controller.hook, ['boom', 10], base)).toThrow(error);
    expect(base).toHaveBeenCalledTimes(2);
  });

  it('falls back to the base function when MainCanvas or its font is missing', () => {
    const env = createFakeEnv();
    const controller = createTextWrapController({ win: env.win, diagnostics: env.diagnostics });
    const base = vi.fn(() => ['line']);

    delete env.win.MainCanvas;
    invoke(controller.hook, ['no canvas', 10], base);
    invoke(controller.hook, ['no canvas', 10], base);
    expect(base).toHaveBeenCalledTimes(2);
    expect(controller.getStats().cacheSize).toBe(0);

    env.win.MainCanvas = { font: undefined };
    invoke(controller.hook, ['no font', 10], base);
    invoke(controller.hook, ['no font', 10], base);
    expect(base).toHaveBeenCalledTimes(4);
    expect(controller.getStats().cacheSize).toBe(0);
    expect(env.errors).toEqual([]);
  });

  it('skips a truthy window MainCanvas without font and uses the global lexical MainCanvas font', () => {
    const env = createFakeEnv();
    const controller = createTextWrapController({ win: env.win, diagnostics: env.diagnostics });
    const base = vi.fn(() => ['line']);
    const hadGlobal = Object.prototype.hasOwnProperty.call(globalThis, 'MainCanvas');
    const previousGlobal = globalThis.MainCanvas;

    // Live R135 has window.MainCanvas (canvas element, no font) and a separate
    // global lexical MainCanvas (2D context with font).
    env.win.MainCanvas = { tagName: 'CANVAS' };
    globalThis.MainCanvas = { font: '36px Arial' };
    try {
      invoke(controller.hook, ['lexical fallback', 80], base);
      invoke(controller.hook, ['lexical fallback', 80], base);
      expect(base).toHaveBeenCalledTimes(1);
      expect(controller.getStats()).toEqual({
        cacheSize: 1,
        cacheLimit: BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES,
        hits: 1,
        misses: 1,
        evictions: 0,
      });
    } finally {
      if (hadGlobal) globalThis.MainCanvas = previousGlobal;
      else delete globalThis.MainCanvas;
    }
  });

  it('preserves this, arguments and return values and calls next once per miss', () => {
    const env = createFakeEnv();
    const controller = createTextWrapController({ win: env.win, diagnostics: env.diagnostics });
    const thisArg = { marker: 'this' };
    const args = ['keep me', 64];
    const expected = ['keep me'];
    // Like the Mod SDK wrapper, `next` is bound to the hook's `this`.
    const base = vi.fn(() => expected);
    const next = vi.fn((nextArgs) => base.apply(thisArg, nextArgs));

    const result = controller.hook.call(thisArg, args, next);
    expect(result).toBe(expected);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(args);
    expect(base.mock.instances[0]).toBe(thisArg);
    expect(args).toEqual(['keep me', 64]);

    const hitResult = controller.hook.call(thisArg, args, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(hitResult).toEqual(expected);
    expect(hitResult).not.toBe(expected);
  });

  it('bypasses the cache safely if cache operations fail', () => {
    const env = createFakeEnv();
    const controller = createTextWrapController({ win: env.win, diagnostics: env.diagnostics });
    const base = vi.fn(() => ['ok']);
    const brokenCache = controller.cache;
    brokenCache.get = () => {
      throw new Error('cache get failed');
    };
    brokenCache.set = () => {
      throw new Error('cache set failed');
    };

    expect(invoke(controller.hook, ['text', 20], base)).toEqual(['ok']);
    expect(invoke(controller.hook, ['text', 20], base)).toEqual(['ok']);
    expect(base).toHaveBeenCalledTimes(2);
    expect(env.errors).toHaveLength(1);
    expect(env.errors[0].message).toMatch(/cache/i);
  });

  it('clears cached entries on dispose and delegates afterwards', () => {
    const env = createFakeEnv();
    const controller = createTextWrapController({ win: env.win, diagnostics: env.diagnostics });
    const base = createBase(env.win);

    invoke(controller.hook, ['cached', 30], base);
    expect(controller.getStats().cacheSize).toBe(1);

    controller.dispose();
    expect(controller.getStats()).toEqual({
      cacheSize: 0,
      cacheLimit: BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES,
      hits: 0,
      misses: 0,
      evictions: 0,
    });

    invoke(controller.hook, ['cached', 30], base);
    expect(base).toHaveBeenCalledTimes(2);
    expect(controller.getStats().cacheSize).toBe(0);
  });
});

describe('rendering-text module', () => {
  it('exports one production module and registers fragmentText at priority 0', () => {
    expect(Array.isArray(renderingTextModules)).toBe(true);
    expect(renderingTextModules).toHaveLength(1);
    const [module] = renderingTextModules;
    expect(module.id).toBe('rendering-text');
    expect(typeof module.init).toBe('function');
    expect(typeof module.dispose).toBe('function');
    expect(typeof module.getStats).toBe('function');
    expect(typeof module.clearCache).toBe('function');

    const env = createFakeEnv();
    const fresh = createRenderingTextModule();
    expect(fresh.id).toBe('rendering-text');
    expect(() => fresh.init(env.ctx)).not.toThrow();
    expect(TEXT_WRAP_TARGET).toBe('fragmentText');
    expect(TEXT_WRAP_PRIORITY).toBe(0);
    expect(env.ctx.hook).toHaveBeenCalledTimes(1);
    expect(env.ctx.hook.mock.calls[0][0]).toBe('fragmentText');
    expect(env.ctx.hook.mock.calls[0][1]).toBe(0);
    expect(typeof env.ctx.hook.mock.calls[0][2]).toBe('function');
    expect(env.ctx.onDispose).toHaveBeenCalledTimes(1);
    expect(fresh.getStats()).toEqual({
      hookRegistered: true,
      cacheSize: 0,
      cacheLimit: BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES,
      hits: 0,
      misses: 0,
      evictions: 0,
    });
  });

  it('caches through the registered hook and exposes stats', () => {
    const env = createFakeEnv();
    const module = createRenderingTextModule();
    module.init(env.ctx);
    const hook = env.hooks.fragmentText.callback;
    const base = createBase(env.win);

    invoke(hook, ['wrapped label', 120], base);
    invoke(hook, ['wrapped label', 120], base);
    expect(base).toHaveBeenCalledTimes(1);
    expect(module.getStats()).toEqual({
      hookRegistered: true,
      cacheSize: 1,
      cacheLimit: BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES,
      hits: 1,
      misses: 1,
      evictions: 0,
    });

    module.clearCache();
    expect(module.getStats().cacheSize).toBe(0);
    invoke(hook, ['wrapped label', 120], base);
    expect(base).toHaveBeenCalledTimes(2);
  });

  it('reports hookRegistered false without errors when the target is missing', () => {
    const env = createFakeEnv({ hookResult: false });
    const module = createRenderingTextModule();
    expect(() => module.init(env.ctx)).not.toThrow();
    expect(module.getStats().hookRegistered).toBe(false);
    expect(module.getStats().cacheSize).toBe(0);
    expect(env.errors).toEqual([]);
  });

  it('clears the cache and resets stats on dispose and can be re-initialised', () => {
    const env = createFakeEnv();
    const module = createRenderingTextModule();
    module.init(env.ctx);
    const base = createBase(env.win);
    invoke(env.hooks.fragmentText.callback, ['label', 90], base);
    expect(module.getStats().cacheSize).toBe(1);

    for (const fn of env.disposeCallbacks) fn();
    expect(module.getStats()).toEqual({
      hookRegistered: true,
      cacheSize: 0,
      cacheLimit: BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES,
      hits: 0,
      misses: 0,
      evictions: 0,
    });

    module.dispose();
    expect(module.getStats()).toEqual({
      hookRegistered: false,
      cacheSize: 0,
      cacheLimit: BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES,
      hits: 0,
      misses: 0,
      evictions: 0,
    });

    expect(() => module.init(env.ctx)).not.toThrow();
    expect(module.getStats().hookRegistered).toBe(true);
  });

  it('does not throw when the hook manager throws during init', () => {
    const env = createFakeEnv();
    env.ctx.hook.mockImplementation(() => {
      throw new Error('hook manager failed');
    });
    const module = createRenderingTextModule();

    expect(() => module.init(env.ctx)).not.toThrow();
    expect(module.getStats().hookRegistered).toBe(false);
    expect(env.errors).toHaveLength(1);
  });

  it('is included in the rendering area module list after the input module', () => {
    expect(renderingModules.map((module) => module.id)).toEqual(['rendering', 'rendering-text']);
  });
});
