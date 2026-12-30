import { describe, it, expect, vi } from 'vitest';
import {
  createTextWrapCache,
  createKeyedTextWrapCache,
  createKeyedWrapSizeCache,
  createTextWrapController,
  createWrapSizeController,
  createRenderingTextModule,
  renderingTextModules,
  TEXT_WRAP_PRIORITY,
  TEXT_WRAP_TARGET,
  TEXT_WRAP_SIZE_PRIORITY,
  TEXT_WRAP_SIZE_TARGET,
} from '../../src/optimisations/rendering/text-wrap.js';
import { renderingModules } from '../../src/optimisations/rendering/index.js';
import { BCO_LIMITS } from '../../src/shared/constants.js';

function createFakeEnv({ hookResult = true, font = '12px Arial', denyTargets = [] } = {}) {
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
      if (!hookResult || denyTargets.includes(target)) return false;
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

/** Canvas whose measureText width scales with the font size (7 px per char at 12px). */
function createMeasureCanvas(font = '36px Arial') {
  const stats = { measureCalls: 0 };
  const canvas = {
    font,
    measureText(text) {
      stats.measureCalls += 1;
      const size = Number.parseInt(this.font, 10) || 12;
      return { width: String(text).length * 7 * (size / 12) };
    },
  };
  return { canvas, stats };
}

/** Exact R135 fragmentText algorithm (Drawing.js:899-931). */
function r135FragmentText(canvas, text, maxWidth) {
  let words = text.split(' ');
  const lines = [];
  let line = '';
  if (canvas.measureText(text).width < maxWidth) return [text];
  while (words.length > 0) {
    while (canvas.measureText(words[0]).width >= maxWidth) {
      const temp = words[0];
      words[0] = temp.slice(0, -1);
      if (words.length > 1) words[1] = temp.slice(-1) + words[1];
      else words.push(temp.slice(-1));
    }
    if (canvas.measureText(line + words[0]).width < maxWidth) {
      line += `${words.shift()} `;
    } else {
      lines.push(line);
      line = '';
    }
    if (words.length === 0) lines.push(line);
  }
  return lines;
}

const EMPTY_WRAP_SIZE = {
  hookRegistered: false,
  cacheSize: 0,
  cacheLimit: BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES,
  cacheBytes: 0,
  hits: 0,
  misses: 0,
  evictions: 0,
};

function expectedModuleStats(overrides = {}) {
  return {
    hookRegistered: true,
    cacheSize: 0,
    cacheLimit: BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES,
    cacheBytes: 0,
    hits: 0,
    misses: 0,
    evictions: 0,
    wrapSizeHookRegistered: true,
    wrapSize: {
      hookRegistered: true,
      cacheSize: 0,
      cacheLimit: BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES,
      cacheBytes: 0,
      hits: 0,
      misses: 0,
      evictions: 0,
    },
    ...overrides,
  };
}

describe('createTextWrapCache (string-key API)', () => {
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

describe('createKeyedTextWrapCache', () => {
  it('keys entries by font, text and width without delimiter collisions', () => {
    const cache = createKeyedTextWrapCache({ limit: 8 });
    cache.set('12px Arial', 'a|b', 100, ['one']);
    cache.set('12px Arial', 'a', 'b|100', ['not-a-collision']);

    expect(cache.get('12px Arial', 'a|b', 100)).toEqual(['one']);
    expect(cache.get('12px Arial', 'a', 'b|100')).toEqual(['not-a-collision']);
    expect(cache.get('12px Arial', 'a|b', 101)).toBeNull();
    expect(cache.get('13px Arial', 'a|b', 100)).toBeNull();
    expect(cache.size).toBe(2);
    expect(cache.hits).toBe(2);
    expect(cache.misses).toBe(2);
  });

  it('counts misses per key part and keeps numeric keys distinct', () => {
    const cache = createKeyedTextWrapCache({ limit: 4 });
    cache.set('f', 't', 100, ['a']);
    expect(cache.get('x', 't', 100)).toBeNull();
    expect(cache.get('f', 'x', 100)).toBeNull();
    expect(cache.get('f', 't', 200)).toBeNull();
    expect(cache.get('f', 't', 100)).toEqual(['a']);
    expect(cache.get('f', 't', '100')).toBeNull();
    expect(cache.misses).toBe(4);
    expect(cache.hits).toBe(1);
  });

  it('evicts the oldest entry at the limit, updates in place and cleans empty branches', () => {
    const cache = createKeyedTextWrapCache({ limit: 2 });
    cache.set('f1', 't1', 10, ['A']);
    cache.set('f1', 't1', 20, ['B']);
    expect(cache.evictions).toBe(0);

    // Replacing an existing key does not evict and keeps its FIFO position.
    cache.set('f1', 't1', 10, ['A2']);
    expect(cache.size).toBe(2);
    expect(cache.evictions).toBe(0);
    expect(cache.get('f1', 't1', 10)).toEqual(['A2']);

    // Third distinct key evicts the oldest ('t1', 10).
    expect(cache.set('f2', 't2', 30, ['C'])).toBe(1);
    expect(cache.size).toBe(2);
    expect(cache.evictions).toBe(1);
    expect(cache.get('f1', 't1', 10)).toBeNull();
    expect(cache.get('f1', 't1', 20)).toEqual(['B']);
    expect(cache.get('f2', 't2', 30)).toEqual(['C']);

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.get('f2', 't2', 30)).toBeNull();
  });

  it('handles a limit of one and uses the safe default limit', () => {
    const cache = createKeyedTextWrapCache({ limit: 1 });
    cache.set('f', 'a', 1, ['A']);
    cache.set('f', 'b', 2, ['B']);
    expect(cache.size).toBe(1);
    expect(cache.get('f', 'a', 1)).toBeNull();
    expect(cache.get('f', 'b', 2)).toEqual(['B']);

    const fallback = createKeyedTextWrapCache({ limit: 0 });
    expect(fallback.limit).toBe(BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES);
  });

  it('re-inserts correctly when eviction prunes the same font and text branch at limit one', () => {
    const cache = createKeyedTextWrapCache({ limit: 1 });
    cache.set('f', 't', 10, ['A']);
    expect(cache.get('f', 't', 10)).toEqual(['A']);
    expect(cache.set('f', 't', 20, ['B'])).toBe(1);
    expect(cache.size).toBe(1);
    expect(cache.get('f', 't', 10)).toBeNull();
    expect(cache.get('f', 't', 20)).toEqual(['B']);
    expect(cache.set('f', 't', 30, ['C'])).toBe(1);
    expect(cache.get('f', 't', 20)).toBeNull();
    expect(cache.get('f', 't', 30)).toEqual(['C']);
  });
});

describe('createKeyedWrapSizeCache', () => {
  it('keys entries by starting font, text, width and maxLine', () => {
    const cache = createKeyedWrapSizeCache({ limit: 8 });
    cache.set('36px Arial', 'text', 200, 2, '20px arial');
    expect(cache.get('36px Arial', 'text', 200, 2)).toBe('20px arial');
    expect(cache.get('36px Arial', 'text', 200, 3)).toBeNull();
    expect(cache.get('36px Arial', 'text', 201, 2)).toBeNull();
    expect(cache.get('36px Arial', 'other', 200, 2)).toBeNull();
    expect(cache.get('30px Arial', 'text', 200, 2)).toBeNull();
    expect(cache.hits).toBe(1);
    expect(cache.misses).toBe(4);
  });

  it('evicts oldest entries at the limit, updates in place and clears', () => {
    const cache = createKeyedWrapSizeCache({ limit: 2 });
    cache.set('36px Arial', 'a', 100, 2, '18px arial');
    cache.set('36px Arial', 'a', 100, 3, '24px arial');
    expect(cache.size).toBe(2);
    expect(cache.evictions).toBe(0);

    cache.set('36px Arial', 'a', 100, 2, '16px arial');
    expect(cache.evictions).toBe(0);
    expect(cache.get('36px Arial', 'a', 100, 2)).toBe('16px arial');

    expect(cache.set('36px Arial', 'b', 100, 2, '10px arial')).toBe(1);
    expect(cache.size).toBe(2);
    expect(cache.evictions).toBe(1);
    expect(cache.get('36px Arial', 'a', 100, 2)).toBeNull();
    expect(cache.get('36px Arial', 'a', 100, 3)).toBe('24px arial');
    expect(cache.get('36px Arial', 'b', 100, 2)).toBe('10px arial');

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.get('36px Arial', 'b', 100, 2)).toBeNull();

    const fallback = createKeyedWrapSizeCache({ limit: Number.NaN });
    expect(fallback.limit).toBe(BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES);
  });

  it('re-inserts correctly when eviction prunes the same font, text and width branch at limit one', () => {
    const cache = createKeyedWrapSizeCache({ limit: 1 });
    cache.set('f', 't', 100, 2, '20px arial');
    expect(cache.get('f', 't', 100, 2)).toBe('20px arial');
    expect(cache.set('f', 't', 100, 3, '24px arial')).toBe(1);
    expect(cache.size).toBe(1);
    expect(cache.get('f', 't', 100, 2)).toBeNull();
    expect(cache.get('f', 't', 100, 3)).toBe('24px arial');
    expect(cache.set('f', 't', 100, 4, '18px arial')).toBe(1);
    expect(cache.get('f', 't', 100, 3)).toBeNull();
    expect(cache.get('f', 't', 100, 4)).toBe('18px arial');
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
      cacheBytes: expect.any(Number),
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
      cacheBytes: expect.any(Number),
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
        cacheBytes: expect.any(Number),
        hits: 1,
        misses: 1,
        evictions: 0,
      });
    } finally {
      if (hadGlobal) globalThis.MainCanvas = previousGlobal;
      else delete globalThis.MainCanvas;
    }
  });

  it('prefers the global lexical drawing context when both canvases expose a font', () => {
    const env = createFakeEnv({ font: '10px WindowFont' });
    const controller = createTextWrapController({ win: env.win, diagnostics: env.diagnostics });
    const base = vi.fn(function baseFragmentText(text, maxWidth) {
      return [`${globalThis.MainCanvas.font}|${text}|${maxWidth}`];
    });
    const hadGlobal = Object.prototype.hasOwnProperty.call(globalThis, 'MainCanvas');
    const previousGlobal = globalThis.MainCanvas;
    globalThis.MainCanvas = { font: '20px LexicalFont' };
    try {
      const result = invoke(controller.hook, ['both fonts', 50], base);
      expect(result[0]).toBe('20px LexicalFont|both fonts|50');
      globalThis.MainCanvas.font = '22px LexicalFont';
      const after = invoke(controller.hook, ['both fonts', 50], base);
      expect(after[0]).toBe('22px LexicalFont|both fonts|50');
      expect(base).toHaveBeenCalledTimes(2);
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

  it('bypasses the cache safely if only cache store fails', () => {
    const env = createFakeEnv();
    const controller = createTextWrapController({ win: env.win, diagnostics: env.diagnostics });
    const base = createBase(env.win);
    controller.cache.set = () => {
      throw new Error('cache set failed');
    };

    expect(invoke(controller.hook, ['text', 20], base)).toEqual(['12px Arial|text', 'w=20']);
    expect(invoke(controller.hook, ['text', 20], base)).toEqual(['12px Arial|text', 'w=20']);
    expect(base).toHaveBeenCalledTimes(2);
    expect(env.errors).toHaveLength(1);
    expect(env.errors[0].message).toMatch(/store/i);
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
      cacheBytes: expect.any(Number),
      hits: 0,
      misses: 0,
      evictions: 0,
    });

    invoke(controller.hook, ['cached', 30], base);
    expect(base).toHaveBeenCalledTimes(2);
    expect(controller.getStats().cacheSize).toBe(0);
  });

  it('clearCache drops entries but keeps statistics', () => {
    const env = createFakeEnv();
    const controller = createTextWrapController({ win: env.win, diagnostics: env.diagnostics });
    const base = createBase(env.win);
    invoke(controller.hook, ['x', 10], base);
    invoke(controller.hook, ['x', 10], base);
    controller.clearCache();
    expect(controller.getStats()).toMatchObject({ cacheSize: 0, hits: 1, misses: 1 });
    invoke(controller.hook, ['x', 10], base);
    expect(base).toHaveBeenCalledTimes(2);
  });
});

describe('GetWrapTextSize cache controller', () => {
  it('caches the resulting font and skips the base call on hits', () => {
    const env = createFakeEnv({ font: '36px Arial' });
    const controller = createWrapSizeController({ win: env.win, diagnostics: env.diagnostics });
    const base = vi.fn(function baseGetWrapTextSize() {
      env.win.MainCanvas.font = '20px arial';
      return undefined;
    });
    const next = vi.fn((nextArgs) => base(...nextArgs));

    const first = controller.hook(['long text', 200, 2], next);
    expect(first).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
    expect(env.win.MainCanvas.font).toBe('20px arial');

    // Reset the font to the starting font; a hit reproduces the final font
    // without calling the base function.
    env.win.MainCanvas.font = '36px Arial';
    const second = controller.hook(['long text', 200, 2], next);
    expect(second).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
    expect(env.win.MainCanvas.font).toBe('20px arial');

    expect(controller.getStats()).toEqual({
      cacheSize: 1,
      cacheLimit: BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES,
      cacheBytes: expect.any(Number),
      hits: 1,
      misses: 1,
      evictions: 0,
    });
  });

  it('caches an unchanged font and returns the base return value unchanged', () => {
    const env = createFakeEnv({ font: '14px Arial' });
    const controller = createWrapSizeController({ win: env.win, diagnostics: env.diagnostics });
    const marker = { from: 'base' };
    const base = vi.fn(() => marker);
    const next = vi.fn((nextArgs) => base(...nextArgs));

    const first = controller.hook(['short', 800, 2], next);
    expect(first).toBe(marker);
    expect(env.win.MainCanvas.font).toBe('14px Arial');

    env.win.MainCanvas.font = '14px Arial';
    const second = controller.hook(['short', 800, 2], next);
    expect(second).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
    expect(env.win.MainCanvas.font).toBe('14px Arial');
    expect(controller.getStats()).toMatchObject({ hits: 1, misses: 1, cacheSize: 1 });
  });

  it('treats starting font, text, width and maxLine changes as misses', () => {
    const env = createFakeEnv({ font: '36px Arial' });
    const controller = createWrapSizeController({ win: env.win, diagnostics: env.diagnostics });
    const base = vi.fn(function baseGetWrapTextSize(text, width, maxLine) {
      env.win.MainCanvas.font = `${maxLine}-${width}-${text.length}px arial`;
      return undefined;
    });
    const next = vi.fn((args) => base(...args));
    const call = (text, width, maxLine) => controller.hook([text, width, maxLine], next);

    call('alpha', 200, 2);
    call('beta', 200, 2);
    call('alpha', 220, 2);
    call('alpha', 200, 3);
    env.win.MainCanvas.font = '30px Arial';
    call('alpha', 200, 2);
    expect(base).toHaveBeenCalledTimes(5);

    // Repeating the first key at its starting font is a hit.
    env.win.MainCanvas.font = '36px Arial';
    call('alpha', 200, 2);
    expect(base).toHaveBeenCalledTimes(5);
    expect(env.win.MainCanvas.font).toBe('2-200-5px arial');
    expect(controller.getStats()).toMatchObject({ hits: 1, misses: 5, cacheSize: 5 });
  });

  it('keeps the cache bounded and evicts the oldest entry', () => {
    const env = createFakeEnv({ font: '36px Arial' });
    const controller = createWrapSizeController({ win: env.win, diagnostics: env.diagnostics, limit: 2 });
    const base = vi.fn(function baseGetWrapTextSize(text) {
      env.win.MainCanvas.font = '20px arial';
      return text;
    });
    const next = vi.fn((args) => base(...args));

    controller.hook(['one', 100, 2], next);
    controller.hook(['two', 100, 2], next);
    controller.hook(['three', 100, 2], next);
    expect(controller.getStats()).toEqual({
      cacheSize: 2,
      cacheLimit: 2,
      cacheBytes: expect.any(Number),
      hits: 0,
      misses: 3,
      evictions: 1,
    });

    env.win.MainCanvas.font = '36px Arial';
    controller.hook(['one', 100, 2], next);
    expect(base).toHaveBeenCalledTimes(4);
    expect(controller.getStats().evictions).toBe(2);
  });

  it('bypasses non-finite/missing arguments, missing canvas or font, and non-string text', () => {
    const env = createFakeEnv({ font: '36px Arial' });
    const controller = createWrapSizeController({ win: env.win, diagnostics: env.diagnostics });
    const base = vi.fn(function baseGetWrapTextSize() {
      if (env.win.MainCanvas) env.win.MainCanvas.font = '20px arial';
      return 'ok';
    });
    const next = vi.fn((args) => base(...args));

    expect(controller.hook([42, 100, 2], next)).toBe('ok');
    expect(controller.hook(['text', Number.NaN, 2], next)).toBe('ok');
    expect(controller.hook(['text', 100, Infinity], next)).toBe('ok');
    expect(controller.hook(['text', 100, '2'], next)).toBe('ok');
    expect(next).toHaveBeenCalledTimes(4);
    expect(controller.getStats().cacheSize).toBe(0);

    env.win.MainCanvas = { font: '' };
    controller.hook(['text', 100, 2], next);
    delete env.win.MainCanvas;
    controller.hook(['text', 100, 2], next);
    expect(next).toHaveBeenCalledTimes(6);
    expect(controller.getStats().cacheSize).toBe(0);
    expect(env.errors).toEqual([]);
  });

  it('propagates base errors unchanged and caches nothing', () => {
    const env = createFakeEnv({ font: '36px Arial' });
    const controller = createWrapSizeController({ win: env.win, diagnostics: env.diagnostics });
    const error = new Error('GetWrapTextSize exploded');
    const base = vi.fn(() => {
      throw error;
    });
    const next = vi.fn((args) => base(...args));

    expect(() => controller.hook(['boom', 100, 2], next)).toThrow(error);
    expect(() => controller.hook(['boom', 100, 2], next)).toThrow(error);
    expect(base).toHaveBeenCalledTimes(2);
    expect(controller.getStats().cacheSize).toBe(0);
    expect(env.errors).toEqual([]);
  });

  it('bypasses the cache safely if its operations fail', () => {
    const env = createFakeEnv({ font: '36px Arial' });
    const controller = createWrapSizeController({ win: env.win, diagnostics: env.diagnostics });
    const base = vi.fn(function baseGetWrapTextSize() {
      env.win.MainCanvas.font = '20px arial';
      return undefined;
    });
    const next = vi.fn((args) => base(...args));
    controller.cache.get = () => {
      throw new Error('size cache get failed');
    };
    controller.cache.set = () => {
      throw new Error('size cache set failed');
    };

    controller.hook(['text', 100, 2], next);
    controller.hook(['text', 100, 2], next);
    expect(base).toHaveBeenCalledTimes(2);
    expect(env.errors).toHaveLength(1);
    expect(env.errors[0].message).toMatch(/cache/i);
  });

  it('clears entries on dispose and delegates afterwards without changing the font', () => {
    const env = createFakeEnv({ font: '36px Arial' });
    const controller = createWrapSizeController({ win: env.win, diagnostics: env.diagnostics });
    const base = vi.fn(function baseGetWrapTextSize() {
      env.win.MainCanvas.font = '20px arial';
      return undefined;
    });
    const next = vi.fn((args) => base(...args));

    controller.hook(['text', 100, 2], next);
    controller.clearCache();
    expect(controller.getStats()).toMatchObject({ cacheSize: 0, hits: 0, misses: 1 });

    controller.hook(['text', 100, 2], next);
    expect(base).toHaveBeenCalledTimes(2);

    controller.dispose();
    expect(controller.getStats()).toEqual({
      cacheSize: 0,
      cacheLimit: BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES,
      cacheBytes: expect.any(Number),
      hits: 0,
      misses: 0,
      evictions: 0,
    });
    env.win.MainCanvas.font = '36px Arial';
    controller.hook(['text', 100, 2], next);
    expect(base).toHaveBeenCalledTimes(3);
    expect(env.win.MainCanvas.font).toBe('20px arial');
  });

  it('matches R135 GetWrapTextSize final fonts across recursive shrink steps and reuses results', () => {
    const canvasEnv = createMeasureCanvas('36px Arial');
    const canvas = canvasEnv.canvas;
    const texts = [
      'A hint that might wrap over two lines in the padlock dialog',
      'Password hint: the secret word is in the sentence, think',
      'ClubCard title text that shrinks to fit two lines neatly',
    ];
    const widths = [190, 220, 280];
    const maxLine = 2;

    /** Raw R135 base with recursion going through `callSize`. */
    function makeBase(callSize) {
      function baseGetWrapTextSize(text, width, limit) {
        if (canvas.measureText(text).width <= width) return;
        const words = r135FragmentText(canvas, text, width);
        let line = '';
        let lineCount = 1;
        for (let n = 0; n < words.length; n++) {
          const testLine = line + words[n] + ' ';
          if (canvas.measureText(testLine).width > width && n > 0) {
            line = words[n] + ' ';
            lineCount++;
          } else line = testLine;
        }
        if (lineCount > limit) {
          canvas.font = `${Number.parseInt(canvas.font.substring(0, 2), 10) - 2}px arial`;
          callSize(text, width, limit);
        }
      }
      return baseGetWrapTextSize;
    }

    const rawFonts = [];
    const rawBase = makeBase((text, width, limit) => rawBase(text, width, limit));
    for (let i = 0; i < texts.length; i++) {
      canvas.font = '36px Arial';
      rawBase(texts[i], widths[i], maxLine);
      rawFonts.push(canvas.font);
    }
    expect(rawFonts.every((font) => font !== '36px Arial')).toBe(true);

    const env = createFakeEnv({ font: '36px Arial' });
    env.win.MainCanvas = canvas;
    const controller = createWrapSizeController({ win: env.win, diagnostics: env.diagnostics });
    const hookedBase = makeBase((text, width, limit) =>
      controller.hook([text, width, limit], (args) => hookedBase(args[0], args[1], args[2])),
    );
    const callSize = (text, width, limit) =>
      controller.hook([text, width, limit], (args) => hookedBase(args[0], args[1], args[2]));

    const cachedFonts = [];
    for (let i = 0; i < texts.length; i++) {
      canvas.font = '36px Arial';
      callSize(texts[i], widths[i], maxLine);
      cachedFonts.push(canvas.font);
    }
    expect(cachedFonts).toEqual(rawFonts);

    // Second pass through the same inputs must not measure or call the base again.
    const measureBefore = canvasEnv.stats.measureCalls;
    const statsBefore = controller.getStats();
    for (let i = 0; i < texts.length; i++) {
      canvas.font = '36px Arial';
      callSize(texts[i], widths[i], maxLine);
      expect(canvas.font).toBe(rawFonts[i]);
    }
    expect(canvasEnv.stats.measureCalls).toBe(measureBefore);
    expect(controller.getStats().misses).toBe(statsBefore.misses);
    expect(controller.getStats().hits).toBe(statsBefore.hits + texts.length);

    // A different starting font is a miss and produces the raw result for that font.
    canvas.font = '24px Arial';
    const raw24 = (() => {
      const base24 = makeBase((text, width, limit) => base24(text, width, limit));
      base24(texts[0], widths[0], maxLine);
      return canvas.font;
    })();
    canvas.font = '24px Arial';
    callSize(texts[0], widths[0], maxLine);
    expect(canvas.font).toBe(raw24);
  });
});

describe('rendering-text module', () => {
  it('exports one production module and registers fragmentText and GetWrapTextSize at priority 0', () => {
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
    expect(TEXT_WRAP_SIZE_TARGET).toBe('GetWrapTextSize');
    expect(TEXT_WRAP_SIZE_PRIORITY).toBe(0);
    expect(env.ctx.hook).toHaveBeenCalledTimes(2);
    expect(env.ctx.hook.mock.calls[0][0]).toBe('fragmentText');
    expect(env.ctx.hook.mock.calls[0][1]).toBe(0);
    expect(typeof env.ctx.hook.mock.calls[0][2]).toBe('function');
    expect(env.ctx.hook.mock.calls[1][0]).toBe('GetWrapTextSize');
    expect(env.ctx.hook.mock.calls[1][1]).toBe(0);
    expect(typeof env.ctx.hook.mock.calls[1][2]).toBe('function');
    expect(env.ctx.onDispose).toHaveBeenCalledTimes(1);
    expect(fresh.getStats()).toEqual(expectedModuleStats());
  });

  it('caches through the registered hooks and exposes stats', () => {
    const env = createFakeEnv();
    const module = createRenderingTextModule();
    module.init(env.ctx);
    const hook = env.hooks.fragmentText.callback;
    const sizeHook = env.hooks.GetWrapTextSize.callback;
    const base = createBase(env.win);

    invoke(hook, ['wrapped label', 120], base);
    invoke(hook, ['wrapped label', 120], base);
    expect(base).toHaveBeenCalledTimes(1);

    const sizeBase = vi.fn(function baseSize() {
      env.win.MainCanvas.font = '24px arial';
      return undefined;
    });
    const next = (args) => sizeBase(...args);
    sizeHook(['size label', 200, 2], next);
    env.win.MainCanvas.font = '12px Arial';
    sizeHook(['size label', 200, 2], next);
    expect(sizeBase).toHaveBeenCalledTimes(1);
    expect(env.win.MainCanvas.font).toBe('24px arial');

    expect(module.getStats()).toEqual(
      expectedModuleStats({
        cacheSize: 1,
        cacheBytes: expect.any(Number),
        hits: 1,
        misses: 1,
        wrapSize: {
          hookRegistered: true,
          cacheSize: 1,
          cacheLimit: BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES,
          cacheBytes: expect.any(Number),
          hits: 1,
          misses: 1,
          evictions: 0,
        },
      }),
    );

    module.clearCache();
    expect(module.getStats().cacheSize).toBe(0);
    expect(module.getStats().wrapSize.cacheSize).toBe(0);
    invoke(hook, ['wrapped label', 120], base);
    expect(base).toHaveBeenCalledTimes(2);
  });

  it('stays active when GetWrapTextSize is missing while caching fragmentText', () => {
    const env = createFakeEnv({ denyTargets: ['GetWrapTextSize'] });
    const module = createRenderingTextModule();
    expect(() => module.init(env.ctx)).not.toThrow();
    expect(module.getStats()).toEqual(
      expectedModuleStats({
        wrapSizeHookRegistered: false,
        wrapSize: { ...EMPTY_WRAP_SIZE, hookRegistered: false },
      }),
    );
    expect(env.errors).toEqual([]);
    expect(env.hooks.fragmentText).toBeTruthy();
    expect(env.hooks.GetWrapTextSize).toBeUndefined();
  });

  it('reports hookRegistered false without errors when all targets are missing', () => {
    const env = createFakeEnv({ hookResult: false });
    const module = createRenderingTextModule();
    expect(() => module.init(env.ctx)).not.toThrow();
    expect(module.getStats()).toEqual(
      expectedModuleStats({
        hookRegistered: false,
        wrapSizeHookRegistered: false,
        wrapSize: { ...EMPTY_WRAP_SIZE, hookRegistered: false },
      }),
    );
    expect(env.errors).toEqual([]);
  });

  it('clears caches and resets stats on dispose and can be re-initialised', () => {
    const env = createFakeEnv();
    const module = createRenderingTextModule();
    module.init(env.ctx);
    const base = createBase(env.win);
    invoke(env.hooks.fragmentText.callback, ['label', 90], base);
    expect(module.getStats().cacheSize).toBe(1);

    for (const fn of env.disposeCallbacks) fn();
    expect(module.getStats()).toEqual(expectedModuleStats());

    module.dispose();
    expect(module.getStats()).toEqual(
      expectedModuleStats({
        hookRegistered: false,
        wrapSizeHookRegistered: false,
        wrapSize: { ...EMPTY_WRAP_SIZE, hookRegistered: false },
      }),
    );

    expect(() => module.init(env.ctx)).not.toThrow();
    expect(module.getStats().hookRegistered).toBe(true);
    expect(module.getStats().wrapSizeHookRegistered).toBe(true);
  });

  it('does not throw when the hook manager throws during init', () => {
    const env = createFakeEnv();
    env.ctx.hook.mockImplementation(() => {
      throw new Error('hook manager failed');
    });
    const module = createRenderingTextModule();

    expect(() => module.init(env.ctx)).not.toThrow();
    expect(module.getStats()).toEqual(
      expectedModuleStats({
        hookRegistered: false,
        wrapSizeHookRegistered: false,
        wrapSize: { ...EMPTY_WRAP_SIZE, hookRegistered: false },
      }),
    );
    expect(env.errors).toHaveLength(1);
  });

  it('is included in the rendering area module list after the input module', () => {
    expect(renderingModules.map((module) => module.id)).toEqual(['rendering', 'rendering-text']);
  });
});


describe('v1.4 cache byte accounting and cache-manager registration', () => {
  function createFakeCacheManager() {
    const definitions = [];
    const handles = [];
    const manager = {
      register: vi.fn((definition) => {
        definitions.push(definition);
        const handle = {
          id: definition.id,
          report: vi.fn(),
          unregister: vi.fn(),
        };
        handles.push(handle);
        return handle;
      }),
    };
    return { manager, definitions, handles };
  }

  it('tracks approximate estimatedBytes in the string-key cache', () => {
    const cache = createTextWrapCache({ limit: 2 });
    expect(cache.estimatedBytes).toBe(0);
    cache.set('alpha', ['line one', 'line two']);
    const afterFirst = cache.estimatedBytes;
    expect(afterFirst).toBeGreaterThan(0);
    cache.set('beta', ['other']);
    expect(cache.estimatedBytes).toBeGreaterThan(afterFirst);
    cache.set('gamma', ['third']);
    expect(cache.size).toBe(2);
    expect(cache.estimatedBytes).toBeGreaterThan(0);
    cache.clear();
    expect(cache.estimatedBytes).toBe(0);
  });

  it('tracks estimatedBytes in the keyed wrap cache and resets on clear and eviction', () => {
    const cache = createKeyedTextWrapCache({ limit: 2 });
    cache.set('12px Arial', 'hello', 100, ['hello']);
    const first = cache.estimatedBytes;
    expect(first).toBeGreaterThan(0);
    cache.set('12px Arial', 'world!!', 100, ['world!!']);
    expect(cache.estimatedBytes).toBeGreaterThan(first);
    cache.set('12px Arial', 'third', 100, ['third']);
    expect(cache.size).toBe(2);
    expect(cache.evictions).toBe(1);
    expect(cache.estimatedBytes).toBeGreaterThan(0);
    cache.get('12px Arial', 'world!!', 100);
    expect(cache.estimatedBytes).toBeGreaterThan(0);
    cache.clear();
    expect(cache.estimatedBytes).toBe(0);
  });

  it('tracks estimatedBytes in the keyed wrap-size cache', () => {
    const cache = createKeyedWrapSizeCache({ limit: 2 });
    cache.set('36px Arial', 'long text', 200, 2, '20px arial');
    const first = cache.estimatedBytes;
    expect(first).toBeGreaterThan(0);
    cache.set('36px Arial', 'other text', 200, 2, '20px arial');
    cache.set('36px Arial', 'third text', 200, 2, '20px arial');
    expect(cache.size).toBe(2);
    expect(cache.estimatedBytes).toBeGreaterThan(0);
    cache.clear();
    expect(cache.estimatedBytes).toBe(0);
  });

  it('registers the fragmentText cache with the manager and reports bytes', () => {
    const env = createFakeEnv();
    const fake = createFakeCacheManager();
    const controller = createTextWrapController({
      win: env.win,
      diagnostics: env.diagnostics,
      cacheManager: fake.manager,
    });
    expect(fake.manager.register).toHaveBeenCalledTimes(1);
    const definition = fake.definitions[0];
    expect(definition).toMatchObject({
      id: 'rendering-text.wrap',
      category: 'text',
      priority: 3,
      scope: 'session',
    });
    expect(definition.getStats()).toMatchObject({ bytes: 0, entries: 0 });

    const base = createBase(env.win);
    invoke(controller.hook, ['hello', 80], base);
    expect(fake.handles[0].report).toHaveBeenLastCalledWith(expect.any(Number), 1);
    expect(controller.getStats().cacheBytes).toBeGreaterThan(0);
    expect(definition.getStats().bytes).toBe(controller.getStats().cacheBytes);

    invoke(controller.hook, ['hello', 80], base);
    expect(base).toHaveBeenCalledTimes(1);
    expect(controller.getStats().hits).toBe(1);

    // Provider-driven clear/trim empties the cache without touching hook state.
    definition.trimTo(0);
    expect(controller.getStats().cacheSize).toBe(0);
    expect(controller.getStats().cacheBytes).toBe(0);
    expect(controller.getStats().hits).toBe(1);
    expect(fake.handles[0].report).toHaveBeenLastCalledWith(0, 0);

    invoke(controller.hook, ['again', 80], base);
    definition.clear();
    expect(controller.getStats().cacheSize).toBe(0);
    expect(controller.getStats().cacheBytes).toBe(0);

    controller.clearCache();
    expect(fake.handles[0].report).toHaveBeenLastCalledWith(0, 0);
    controller.dispose();
    expect(fake.handles[0].unregister).toHaveBeenCalledTimes(1);
    controller.dispose();
    expect(fake.handles[0].unregister).toHaveBeenCalledTimes(1);
  });

  it('registers the GetWrapTextSize cache with the manager and reports bytes', () => {
    const env = createFakeEnv({ font: '36px Arial' });
    const fake = createFakeCacheManager();
    const controller = createWrapSizeController({
      win: env.win,
      diagnostics: env.diagnostics,
      cacheManager: fake.manager,
    });
    expect(fake.definitions[0]).toMatchObject({
      id: 'rendering-text.wrapSize',
      category: 'text',
      priority: 3,
      scope: 'session',
    });
    const base = vi.fn(function baseSize() {
      env.win.MainCanvas.font = '20px arial';
      return undefined;
    });
    const next = vi.fn((args) => base(...args));
    controller.hook(['long text', 200, 2], next);
    expect(fake.handles[0].report).toHaveBeenLastCalledWith(expect.any(Number), 1);
    expect(controller.getStats().cacheBytes).toBeGreaterThan(0);

    controller.dispose();
    expect(fake.handles[0].unregister).toHaveBeenCalledTimes(1);
  });

  it('never breaks the render path when the manager or its handle throws', () => {
    const env = createFakeEnv();
    const throwingManager = {
      register: vi.fn(() => {
        throw new Error('register failed');
      }),
    };
    const controller = createTextWrapController({
      win: env.win,
      diagnostics: env.diagnostics,
      cacheManager: throwingManager,
    });
    const base = createBase(env.win);
    expect(invoke(controller.hook, ['x', 10], base)).toEqual(['12px Arial|x', 'w=10']);
    expect(invoke(controller.hook, ['x', 10], base)).toEqual(['12px Arial|x', 'w=10']);
    expect(base).toHaveBeenCalledTimes(1);
    expect(env.errors).toEqual([]);
    expect(() => controller.dispose()).not.toThrow();

    const handle = { report: vi.fn(() => { throw new Error('report failed'); }), unregister: vi.fn(() => { throw new Error('unregister failed'); }) };
    const reportingManager = { register: vi.fn(() => handle) };
    const controller2 = createTextWrapController({
      win: env.win,
      diagnostics: env.diagnostics,
      cacheManager: reportingManager,
    });
    const base2 = createBase(env.win);
    expect(invoke(controller2.hook, ['y', 10], base2)).toEqual(['12px Arial|y', 'w=10']);
    expect(controller2.getStats().cacheSize).toBe(1);
    expect(env.errors).toEqual([]);
    expect(() => controller2.dispose()).not.toThrow();
  });

  it('passes ctx.caches to both module controllers and exposes cacheBytes', () => {
    const env = createFakeEnv();
    const fake = createFakeCacheManager();
    env.ctx.caches = fake.manager;
    const module = createRenderingTextModule();
    module.init(env.ctx);
    expect(fake.definitions.map((definition) => definition.id)).toEqual([
      'rendering-text.wrap',
      'rendering-text.wrapSize',
    ]);
    expect(module.getStats()).toMatchObject({ cacheBytes: 0, wrapSize: { cacheBytes: 0 } });

    const base = createBase(env.win);
    invoke(env.hooks.fragmentText.callback, ['label', 80], base);
    expect(module.getStats().cacheBytes).toBeGreaterThan(0);
    for (const fn of env.disposeCallbacks) fn();
    expect(module.getStats()).toMatchObject({ cacheSize: 0, cacheBytes: 0, wrapSize: { cacheSize: 0, cacheBytes: 0 } });
    expect(fake.handles[0].unregister).toHaveBeenCalledTimes(1);
    expect(fake.handles[1].unregister).toHaveBeenCalledTimes(1);
  });
});

describe('addon compatibility gate (v1.5)', () => {
  it('delegates fragmentText to next once when compat is not exclusive, then uses the fast path when exclusive', () => {
    const env = createFakeEnv();
    let exclusive = false;
    const compat = { isTargetExclusive: vi.fn(() => exclusive) };
    const controller = createTextWrapController({
      win: env.win,
      diagnostics: env.diagnostics,
      compat,
    });
    const base = createBase(env.win);
    const thisArg = { token: 1 };
    const next = vi.fn((args) => base.apply(thisArg, args));

    const delegated = controller.hook.call(thisArg, ['hello', 80], next);
    expect(delegated).toEqual(['12px Arial|hello', 'w=80']);
    expect(next).toHaveBeenCalledTimes(1);
    expect(compat.isTargetExclusive).toHaveBeenCalledWith('fragmentText');
    expect(controller.getStats()).toMatchObject({ hits: 0, misses: 0, cacheSize: 0 });

    exclusive = true;
    const missed = invoke(controller.hook, ['hello', 80], base, thisArg);
    expect(missed).toEqual(['12px Arial|hello', 'w=80']);
    const hit = invoke(controller.hook, ['hello', 80], base, thisArg);
    expect(hit).toEqual(missed);
    expect(hit).not.toBe(missed);
    expect(base).toHaveBeenCalledTimes(2); // one delegated call + one fast-path miss
    expect(controller.getStats()).toMatchObject({ hits: 1, misses: 1, cacheSize: 1 });
    controller.dispose();
  });

  it('delegates fragmentText when compat throws and lets base errors propagate unchanged', () => {
    const env = createFakeEnv();
    const compat = {
      isTargetExclusive: vi.fn(() => {
        throw new Error('gate failed');
      }),
    };
    const controller = createTextWrapController({
      win: env.win,
      diagnostics: env.diagnostics,
      compat,
    });
    const thisArg = { token: 2 };
    const baseError = new Error('base fragmentText failed');
    const base = vi.fn(() => {
      throw baseError;
    });
    const next = vi.fn((args) => base.apply(thisArg, args));
    expect(() => controller.hook.call(thisArg, ['boom', 40], next)).toThrow(baseError);
    expect(next).toHaveBeenCalledTimes(1);
    expect(base).toHaveBeenCalledTimes(1);
    expect(env.errors).toEqual([]);
    controller.dispose();
  });

  it('delegates GetWrapTextSize to next once when compat is not exclusive and keeps the fast path when exclusive', () => {
    const env = createFakeEnv();
    let exclusive = false;
    const compat = { isTargetExclusive: vi.fn(() => exclusive) };
    const controller = createWrapSizeController({
      win: env.win,
      diagnostics: env.diagnostics,
      compat,
    });
    const base = vi.fn(function baseGetWrapTextSize() {
      env.win.MainCanvas.font = '10px Arial';
      return 'base-wrap-result';
    });
    const thisArg = { token: 3 };
    const next = vi.fn((args) => base.apply(thisArg, args));

    const delegated = controller.hook.call(thisArg, ['wrap me', 100, 2], next);
    expect(delegated).toBe('base-wrap-result');
    expect(next).toHaveBeenCalledTimes(1);
    expect(compat.isTargetExclusive).toHaveBeenCalledWith('GetWrapTextSize');
    expect(env.win.MainCanvas.font).toBe('10px Arial');
    expect(controller.getStats()).toMatchObject({ hits: 0, misses: 0, cacheSize: 0 });

    exclusive = true;
    env.win.MainCanvas.font = '12px Arial';
    const missResult = invoke(controller.hook, ['wrap me', 100, 2], base);
    expect(missResult).toBe('base-wrap-result');
    expect(base).toHaveBeenCalledTimes(2);
    env.win.MainCanvas.font = '12px Arial';
    const hitResult = invoke(controller.hook, ['wrap me', 100, 2], base);
    expect(hitResult).toBeUndefined();
    expect(env.win.MainCanvas.font).toBe('10px Arial');
    expect(controller.getStats()).toMatchObject({ hits: 1, misses: 1, cacheSize: 1 });
    controller.dispose();
  });
});
