/**
 * BCO rendering optimisation: memoise word wrapping for canvas text.
 *
 * Verified against Bondage Club R135 (`Scripts/Drawing.js`):
 * - `DrawTextFit` already uses `DrawingGetTextSize`, which is memoised with
 *   `CommonMemoize` (Drawing.js:1058-1115). BCO must not wrap or duplicate it.
 * - `fragmentText(text, maxWidth)` (Drawing.js:899-931) is a top-level function
 *   declaration, so the Mod SDK can hook it. `GetWrapTextSize` and
 *   `DrawTextWrap` call it on every wrapped text draw, and each call runs
 *   `MainCanvas.measureText` in loops. Callers only read the returned array.
 *
 * This module caches the base `fragmentText` result. The cache key includes the
 * current `MainCanvas.font`, the text and the width, so font preferences and
 * font-size reductions (for example in `GetWrapTextSize`) can never reuse a
 * result measured with another font. It only stores recomputable line arrays
 * and never changes the drawing calls or the returned lines.
 *
 * No timers, observers or loops: work happens only inside the hooked call.
 */
import { BCO_LIMITS } from '../../shared/constants.js';

export const TEXT_WRAP_TARGET = 'fragmentText';
export const TEXT_WRAP_PRIORITY = 0;

/**
 * Create a bounded FIFO cache for wrapped-text line arrays.
 *
 * @param {{ limit?: number }} [options]
 */
export function createTextWrapCache({ limit = BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES } = {}) {
  const maxEntries =
    Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES;
  /** @type {Map<string, string[]>} */
  const entries = new Map();
  let hits = 0;
  let misses = 0;
  let evictions = 0;

  return {
    get limit() {
      return maxEntries;
    },
    get size() {
      return entries.size;
    },
    get hits() {
      return hits;
    },
    get misses() {
      return misses;
    },
    get evictions() {
      return evictions;
    },

    /**
     * Return the cached line array, or null on a miss.
     *
     * @param {string} key
     * @returns {string[] | null}
     */
    get(key) {
      if (!entries.has(key)) {
        misses += 1;
        return null;
      }
      hits += 1;
      return /** @type {string[]} */ (entries.get(key));
    },

    /**
     * Store a line array. Oldest entries are evicted when the bound is
     * exceeded. Returns the number of evicted entries.
     *
     * @param {string} key
     * @param {string[]} value
     * @returns {number}
     */
    set(key, value) {
      if (entries.has(key)) {
        entries.set(key, value);
        return 0;
      }
      entries.set(key, value);
      let removed = 0;
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
        evictions += 1;
        removed += 1;
      }
      return removed;
    },

    /** Release all cached line arrays. */
    clear() {
      entries.clear();
    },

    /** Reset hit/miss/eviction counters (used on module disposal). */
    resetStats() {
      hits = 0;
      misses = 0;
      evictions = 0;
    },
  };
}

/**
 * Create the `fragmentText` hook controller.
 *
 * @param {{
 *   win?: any,
 *   diagnostics?: { error?: (message: string, error?: unknown) => void },
 *   limit?: number,
 * }} [options]
 */
export function createTextWrapController({
  win,
  diagnostics,
  limit = BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES,
} = {}) {
  const cache = createTextWrapCache({ limit });
  let disposed = false;
  let reported = false;

  const reportError = (message, error) => {
    if (reported) return;
    reported = true;
    try {
      diagnostics?.error?.(message, error);
    } catch {
      // Diagnostics must never break the render path.
    }
  };

  const readFont = () => {
    try {
      // R135 keeps the drawing 2D context in a global lexical binding named
      // `MainCanvas` (Scripts/Drawing.js). Live R135 also exposes a different
      // `window.MainCanvas` object (the canvas element) that has no `.font`.
      // Try the window property first (tests and wrapped pages) and then the
      // game's lexical binding; accept only an object with a non-empty font
      // string so a truthy-but-wrong object cannot bypass the cache.
      const candidates = [];
      try {
        if (win && win.MainCanvas) candidates.push(win.MainCanvas);
      } catch {
        // Fall through to the lexical lookup.
      }
      try {
        if (typeof MainCanvas !== 'undefined' && MainCanvas) candidates.push(MainCanvas);
      } catch {
        // No lexical MainCanvas in this environment.
      }
      for (const canvas of candidates) {
        const font = canvas ? canvas.font : null;
        if (typeof font === 'string' && font.length > 0) return font;
      }
      return null;
    } catch {
      return null;
    }
  };

  /**
   * Length-prefixed key prevents delimiter collisions between font, text and
   * width (text can contain any character).
   *
   * @param {string} font
   * @param {string} text
   * @param {number} maxWidth
   * @returns {string}
   */
  const buildKey = (font, text, maxWidth) =>
    `${font.length}:${font}|${text.length}:${text}|${String(maxWidth)}`;

  /**
   * Hook for fragmentText (priority 0). On a miss the base function runs once
   * and its result is returned unchanged. Base errors propagate unchanged.
   *
   * @param {any[]} args
   * @param {(args: any[]) => any} next
   */
  function hook(args, next) {
    if (disposed) return next(args);

    /** @type {string | null} */
    let key = null;
    try {
      const text = args ? args[0] : undefined;
      const maxWidth = args ? args[1] : undefined;
      const font = readFont();
      if (
        typeof text === 'string' &&
        typeof maxWidth === 'number' &&
        Number.isFinite(maxWidth) &&
        font !== null
      ) {
        key = buildKey(font, text, maxWidth);
        const cached = cache.get(key);
        if (cached !== null) {
          // Hand callers a fresh array, matching the base function's contract.
          return cached.slice();
        }
      }
    } catch (error) {
      key = null;
      reportError('Text wrap cache lookup failed and was bypassed.', error);
    }

    const result = next(args);

    if (key !== null) {
      try {
        if (Array.isArray(result)) {
          cache.set(key, result.slice());
        }
      } catch (error) {
        reportError('Text wrap cache store failed and was bypassed.', error);
      }
    }
    return result;
  }

  function clearCache() {
    cache.clear();
  }

  function dispose() {
    disposed = true;
    cache.clear();
    cache.resetStats();
  }

  function getStats() {
    return {
      cacheSize: cache.size,
      cacheLimit: cache.limit,
      hits: cache.hits,
      misses: cache.misses,
      evictions: cache.evictions,
    };
  }

  return { hook, clearCache, dispose, getStats, cache };
}

/**
 * Create the BCO text-wrap rendering module (id: `rendering-text`).
 * The module factory is exported so tests and future modules can build a
 * fresh instance. The production instance lives in `renderingTextModules`.
 */
export function createRenderingTextModule() {
  /** @type {ReturnType<typeof createTextWrapController> | null} */
  let controller = null;
  let hookRegistered = false;

  const emptyStats = () => ({
    cacheSize: 0,
    cacheLimit: BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES,
    hits: 0,
    misses: 0,
    evictions: 0,
  });

  return {
    id: 'rendering-text',

    init(ctx) {
      try {
        if (controller) {
          controller.dispose();
          controller = null;
        }

        controller = createTextWrapController({
          win: ctx.win,
          diagnostics: ctx.diagnostics,
          limit: BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES,
        });

        const instance = controller;
        hookRegistered = ctx.hook(TEXT_WRAP_TARGET, TEXT_WRAP_PRIORITY, instance.hook) === true;

        if (typeof ctx.onDispose === 'function') {
          ctx.onDispose(() => {
            instance.dispose();
          });
        }
      } catch (error) {
        hookRegistered = false;
        controller = null;
        try {
          ctx.diagnostics?.error?.('Rendering text module failed to initialise', error);
        } catch {
          // init must not throw.
        }
      }
    },

    dispose() {
      hookRegistered = false;
      if (controller) {
        controller.dispose();
        controller = null;
      }
    },

    clearCache() {
      if (controller) controller.clearCache();
    },

    getStats() {
      const stats = controller ? controller.getStats() : emptyStats();
      return {
        hookRegistered,
        cacheSize: stats.cacheSize,
        cacheLimit: stats.cacheLimit,
        hits: stats.hits,
        misses: stats.misses,
        evictions: stats.evictions,
      };
    },
  };
}

/** Production module list for the rendering-text area. */
export const renderingTextModules = [createRenderingTextModule()];
