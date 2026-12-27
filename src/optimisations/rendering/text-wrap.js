/**
 * BCO rendering optimisation: memoise wrapped canvas text.
 *
 * Verified against Bondage Club R135 (`Scripts/Drawing.js`):
 * - `DrawTextFit` already uses `DrawingGetTextSize`, which is memoised with
 *   `CommonMemoize` (Drawing.js:1058-1115). BCO must not wrap or duplicate it.
 * - `fragmentText(text, maxWidth)` (Drawing.js:899-931) is a top-level function
 *   declaration, so the Mod SDK can hook it. `GetWrapTextSize` and
 *   `DrawTextWrap` call it on every wrapped text draw, and each call runs
 *   `MainCanvas.measureText` in loops. Callers only read the returned array.
 * - `GetWrapTextSize(Text, Width, MaxLine)` (Drawing.js:938-962) is called by
 *   `DrawTextWrap` whenever `MaxLine` is provided (8 call sites in R135,
 *   including per-frame UI such as ClubCard, ChatSearch help, PlatformDialog,
 *   PlatformProfile, Poker and the padlock hint). It repeatedly calls
 *   `measureText` and shrinks `MainCanvas.font` by 2px until the wrapped line
 *   count fits `MaxLine`. Its only observable effect is the resulting
 *   `MainCanvas.font` string: `DrawTextWrap` saves the font before the call,
 *   draws with the shrunk font and restores the saved font afterwards.
 *
 * BCO caches:
 * 1. `fragmentText` line arrays keyed by the current `MainCanvas.font`, text
 *    and maxWidth. Callers receive fresh array copies.
 * 2. `GetWrapTextSize` resulting font strings keyed by the starting font,
 *    text, width and MaxLine. On a hit BCO sets `MainCanvas.font` to the
 *    cached final font and returns without measuring; on a miss the base
 *    function runs once and the resulting font is stored. Base errors
 *    propagate unchanged and nothing is stored on error.
 *
 * Both caches are bounded FIFO maps (BCO_LIMITS) and use nested Maps instead of
 * concatenated string keys, so cache hits allocate only the returned array
 * copy (no key strings, no per-call helper arrays). No timers, observers or
 * loops: work happens only inside the hooked calls.
 *
 * Font lookup: live R135 has a `MainCanvas` drawing 2D context in a global
 * lexical binding (`Scripts/Drawing.js: let MainCanvas`) and a different
 * `window.MainCanvas` object (the canvas element) without `.font`. The game's
 * functions use the lexical context, so BCO prefers the lexical object when it
 * exposes a non-empty font string and otherwise falls back to `win.MainCanvas`.
 */
import { BCO_LIMITS } from '../../shared/constants.js';

export const TEXT_WRAP_TARGET = 'fragmentText';
export const TEXT_WRAP_PRIORITY = 0;
export const TEXT_WRAP_SIZE_TARGET = 'GetWrapTextSize';
export const TEXT_WRAP_SIZE_PRIORITY = 0;

/**
 * Normalise a cache entry limit.
 *
 * @param {unknown} limit
 * @param {number} fallback
 * @returns {number}
 */
function resolveLimit(limit, fallback) {
  return Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : fallback;
}

/**
 * Create a bounded FIFO cache for wrapped-text line arrays (string-key API).
 * Kept for callers that build their own keys; the hook controller uses the
 * allocation-free keyed cache below.
 *
 * @param {{ limit?: number }} [options]
 */
export function createTextWrapCache({ limit = BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES } = {}) {
  const maxEntries = resolveLimit(limit, BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES);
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
      const value = entries.get(key);
      if (value === undefined) {
        misses += 1;
        return null;
      }
      hits += 1;
      return value;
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
      const existing = entries.get(key);
      if (existing !== undefined) {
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
 * Create a bounded FIFO cache for wrapped-text line arrays keyed by
 * (font, text, maxWidth) without building a composite string key.
 *
 * Hit path: three Map.get calls and no allocations (the controller copies the
 * returned array for the caller). Misses allocate one small order record.
 *
 * @param {{ limit?: number }} [options]
 */
export function createKeyedTextWrapCache({ limit = BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES } = {}) {
  const maxEntries = resolveLimit(limit, BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES);
  /** @type {Map<string, Map<string, Map<number, string[]>>>} */
  const byFont = new Map();
  /** @type {({ font: string, text: string, width: number } | null)[]} */
  const order = new Array(maxEntries).fill(null);
  let head = 0;
  let count = 0;
  let hits = 0;
  let misses = 0;
  let evictions = 0;

  /**
   * @param {string} font
   * @param {string} text
   * @param {number} width
   */
  function removeOrdered(font, text, width) {
    const byText = byFont.get(font);
    if (byText === undefined) return;
    const byWidth = byText.get(text);
    if (byWidth === undefined) return;
    byWidth.delete(width);
    if (byWidth.size === 0) {
      byText.delete(text);
      if (byText.size === 0) byFont.delete(font);
    }
  }

  return {
    get limit() {
      return maxEntries;
    },
    get size() {
      return count;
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
     * @param {string} font
     * @param {string} text
     * @param {number} width
     * @returns {string[] | null}
     */
    get(font, text, width) {
      const byText = byFont.get(font);
      if (byText === undefined) {
        misses += 1;
        return null;
      }
      const byWidth = byText.get(text);
      if (byWidth === undefined) {
        misses += 1;
        return null;
      }
      const lines = byWidth.get(width);
      if (lines === undefined) {
        misses += 1;
        return null;
      }
      hits += 1;
      return lines;
    },

    /**
     * @param {string} font
     * @param {string} text
     * @param {number} width
     * @param {string[]} value
     * @returns {number} Number of evicted entries (0 or 1).
     */
    set(font, text, width, value) {
      let byText = byFont.get(font);
      let byWidth = byText === undefined ? undefined : byText.get(text);
      if (byWidth !== undefined && byWidth.has(width)) {
        // Replacing an existing entry keeps its FIFO position.
        byWidth.set(width, value);
        return 0;
      }

      let removed = 0;
      if (count === maxEntries) {
        const oldest = order[head];
        order[head] = null;
        head = (head + 1) % maxEntries;
        count -= 1;
        if (oldest !== null) {
          removeOrdered(oldest.font, oldest.text, oldest.width);
          evictions += 1;
          removed = 1;
        }
      }

      // Re-fetch after eviction: removing the oldest entry may have pruned the
      // same font/text branch this new entry belongs to.
      byText = byFont.get(font);
      if (byText === undefined) {
        byText = new Map();
        byFont.set(font, byText);
      }
      byWidth = byText.get(text);
      if (byWidth === undefined) {
        byWidth = new Map();
        byText.set(text, byWidth);
      }
      byWidth.set(width, value);
      order[(head + count) % maxEntries] = { font, text, width };
      count += 1;
      return removed;
    },

    /** Release all cached entries. */
    clear() {
      byFont.clear();
      order.fill(null);
      head = 0;
      count = 0;
    },

    /** Reset hit/miss/eviction counters. */
    resetStats() {
      hits = 0;
      misses = 0;
      evictions = 0;
    },
  };
}

/**
 * Create a bounded FIFO cache for `GetWrapTextSize` resulting font strings
 * keyed by (starting font, text, width, maxLine).
 *
 * @param {{ limit?: number }} [options]
 */
export function createKeyedWrapSizeCache({
  limit = BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES,
} = {}) {
  const maxEntries = resolveLimit(limit, BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES);
  /** @type {Map<string, Map<string, Map<number, Map<number, string>>>>} */
  const byFont = new Map();
  /** @type {({ font: string, text: string, width: number, maxLine: number } | null)[]} */
  const order = new Array(maxEntries).fill(null);
  let head = 0;
  let count = 0;
  let hits = 0;
  let misses = 0;
  let evictions = 0;

  /**
   * @param {string} font
   * @param {string} text
   * @param {number} width
   * @param {number} maxLine
   */
  function removeOrdered(font, text, width, maxLine) {
    const byText = byFont.get(font);
    if (byText === undefined) return;
    const byWidth = byText.get(text);
    if (byWidth === undefined) return;
    const byMaxLine = byWidth.get(width);
    if (byMaxLine === undefined) return;
    byMaxLine.delete(maxLine);
    if (byMaxLine.size === 0) {
      byWidth.delete(width);
      if (byWidth.size === 0) {
        byText.delete(text);
        if (byText.size === 0) byFont.delete(font);
      }
    }
  }

  return {
    get limit() {
      return maxEntries;
    },
    get size() {
      return count;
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
     * @param {string} font
     * @param {string} text
     * @param {number} width
     * @param {number} maxLine
     * @returns {string | null}
     */
    get(font, text, width, maxLine) {
      const byText = byFont.get(font);
      if (byText === undefined) {
        misses += 1;
        return null;
      }
      const byWidth = byText.get(text);
      if (byWidth === undefined) {
        misses += 1;
        return null;
      }
      const byMaxLine = byWidth.get(width);
      if (byMaxLine === undefined) {
        misses += 1;
        return null;
      }
      const finalFont = byMaxLine.get(maxLine);
      if (finalFont === undefined) {
        misses += 1;
        return null;
      }
      hits += 1;
      return finalFont;
    },

    /**
     * @param {string} font
     * @param {string} text
     * @param {number} width
     * @param {number} maxLine
     * @param {string} finalFont
     * @returns {number} Number of evicted entries (0 or 1).
     */
    set(font, text, width, maxLine, finalFont) {
      let byText = byFont.get(font);
      let byWidth = byText === undefined ? undefined : byText.get(text);
      let byMaxLine = byWidth === undefined ? undefined : byWidth.get(width);
      if (byMaxLine !== undefined && byMaxLine.has(maxLine)) {
        byMaxLine.set(maxLine, finalFont);
        return 0;
      }

      let removed = 0;
      if (count === maxEntries) {
        const oldest = order[head];
        order[head] = null;
        head = (head + 1) % maxEntries;
        count -= 1;
        if (oldest !== null) {
          removeOrdered(oldest.font, oldest.text, oldest.width, oldest.maxLine);
          evictions += 1;
          removed = 1;
        }
      }

      // Re-fetch after eviction: pruning the oldest entry may have removed the
      // same font/text/width branch this new entry belongs to.
      byText = byFont.get(font);
      if (byText === undefined) {
        byText = new Map();
        byFont.set(font, byText);
      }
      byWidth = byText.get(text);
      if (byWidth === undefined) {
        byWidth = new Map();
        byText.set(text, byWidth);
      }
      byMaxLine = byWidth.get(width);
      if (byMaxLine === undefined) {
        byMaxLine = new Map();
        byWidth.set(width, byMaxLine);
      }
      byMaxLine.set(maxLine, finalFont);
      order[(head + count) % maxEntries] = { font, text, width, maxLine };
      count += 1;
      return removed;
    },

    /** Release all cached entries. */
    clear() {
      byFont.clear();
      order.fill(null);
      head = 0;
      count = 0;
    },

    /** Reset hit/miss/eviction counters. */
    resetStats() {
      hits = 0;
      misses = 0;
      evictions = 0;
    },
  };
}

/**
 * Resolve the canvas-like object that holds the current drawing font.
 * Prefers the game's lexical `MainCanvas` drawing context (what the base
 * functions use), then `win.MainCanvas` (tests and wrapped pages). Accepts
 * only an object whose `.font` is a non-empty string.
 *
 * @param {any} win
 * @returns {{ font: string } | null}
 */
function readFontCanvas(win) {
  try {
    if (typeof MainCanvas !== 'undefined' && MainCanvas) {
      const font = MainCanvas.font;
      if (typeof font === 'string' && font.length > 0) return MainCanvas;
    }
  } catch {
    // Fall through to the window property.
  }
  try {
    const canvas = win ? win.MainCanvas : null;
    if (canvas) {
      const font = canvas.font;
      if (typeof font === 'string' && font.length > 0) return canvas;
    }
  } catch {
    // Treat an exotic or throwing window as unavailable.
  }
  return null;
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
  const cache = createKeyedTextWrapCache({ limit });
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
    let font = null;
    let text;
    let maxWidth;
    let cacheable = false;
    try {
      text = args ? args[0] : undefined;
      maxWidth = args ? args[1] : undefined;
      if (typeof text === 'string' && typeof maxWidth === 'number' && Number.isFinite(maxWidth)) {
        const canvas = readFontCanvas(win);
        if (canvas !== null) {
          font = canvas.font;
          const cached = cache.get(font, text, maxWidth);
          if (cached !== null) {
            // Hand callers a fresh array, matching the base function's contract.
            return cached.slice();
          }
          cacheable = true;
        }
      }
    } catch (error) {
      cacheable = false;
      font = null;
      reportError('Text wrap cache lookup failed and was bypassed.', error);
    }

    const result = next(args);

    if (cacheable && font !== null) {
      try {
        if (Array.isArray(result)) {
          cache.set(font, text, maxWidth, result.slice());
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
 * Create the `GetWrapTextSize` hook controller.
 *
 * The base R135 function has one observable result: the final
 * `MainCanvas.font`. BCO keys the cache on the starting font plus all three
 * arguments, so a hit reproduces the exact final font without any
 * `measureText` calls and returns `undefined` like the base function.
 *
 * @param {{
 *   win?: any,
 *   diagnostics?: { error?: (message: string, error?: unknown) => void },
 *   limit?: number,
 * }} [options]
 */
export function createWrapSizeController({
  win,
  diagnostics,
  limit = BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES,
} = {}) {
  const cache = createKeyedWrapSizeCache({ limit });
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

  /**
   * Hook for GetWrapTextSize (priority 0).
   *
   * @param {any[]} args
   * @param {(args: any[]) => any} next
   */
  function hook(args, next) {
    if (disposed) return next(args);

    /** @type {{ font: string } | null} */
    let canvas = null;
    /** @type {string | null} */
    let startFont = null;
    let text;
    let width;
    let maxLine;
    let cacheable = false;
    try {
      text = args ? args[0] : undefined;
      width = args ? args[1] : undefined;
      maxLine = args ? args[2] : undefined;
      if (
        typeof text === 'string' &&
        typeof width === 'number' &&
        Number.isFinite(width) &&
        typeof maxLine === 'number' &&
        Number.isFinite(maxLine)
      ) {
        canvas = readFontCanvas(win);
        if (canvas !== null) {
          startFont = canvas.font;
          const finalFont = cache.get(startFont, text, width, maxLine);
          if (finalFont !== null) {
            if (finalFont !== canvas.font) canvas.font = finalFont;
            return undefined;
          }
          cacheable = true;
        }
      }
    } catch (error) {
      cacheable = false;
      canvas = null;
      startFont = null;
      reportError('Text wrap size cache lookup failed and was bypassed.', error);
    }

    const result = next(args);

    if (cacheable && canvas !== null && startFont !== null) {
      try {
        const finalFont = canvas.font;
        if (typeof finalFont === 'string' && finalFont.length > 0) {
          cache.set(startFont, text, width, maxLine, finalFont);
        }
      } catch (error) {
        reportError('Text wrap size cache store failed and was bypassed.', error);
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
  /** @type {ReturnType<typeof createWrapSizeController> | null} */
  let sizeController = null;
  let hookRegistered = false;
  let wrapSizeHookRegistered = false;

  const emptyWrapStats = () => ({
    cacheSize: 0,
    cacheLimit: BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES,
    hits: 0,
    misses: 0,
    evictions: 0,
  });

  const emptyWrapSizeStats = () => ({
    hookRegistered: false,
    cacheSize: 0,
    cacheLimit: BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES,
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
        if (sizeController) {
          sizeController.dispose();
          sizeController = null;
        }

        controller = createTextWrapController({
          win: ctx.win,
          diagnostics: ctx.diagnostics,
          limit: BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES,
        });
        sizeController = createWrapSizeController({
          win: ctx.win,
          diagnostics: ctx.diagnostics,
          limit: BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES,
        });

        const instance = controller;
        const sizeInstance = sizeController;
        hookRegistered = ctx.hook(TEXT_WRAP_TARGET, TEXT_WRAP_PRIORITY, instance.hook) === true;
        wrapSizeHookRegistered =
          ctx.hook(TEXT_WRAP_SIZE_TARGET, TEXT_WRAP_SIZE_PRIORITY, sizeInstance.hook) === true;

        if (typeof ctx.onDispose === 'function') {
          ctx.onDispose(() => {
            instance.dispose();
            sizeInstance.dispose();
          });
        }
      } catch (error) {
        hookRegistered = false;
        wrapSizeHookRegistered = false;
        if (controller) {
          controller.dispose();
          controller = null;
        }
        if (sizeController) {
          sizeController.dispose();
          sizeController = null;
        }
        try {
          ctx.diagnostics?.error?.('Rendering text module failed to initialise', error);
        } catch {
          // init must not throw.
        }
      }
    },

    dispose() {
      hookRegistered = false;
      wrapSizeHookRegistered = false;
      if (controller) {
        controller.dispose();
        controller = null;
      }
      if (sizeController) {
        sizeController.dispose();
        sizeController = null;
      }
    },

    clearCache() {
      if (controller) controller.clearCache();
      if (sizeController) sizeController.clearCache();
    },

    getStats() {
      const stats = controller ? controller.getStats() : emptyWrapStats();
      const wrapSize = sizeController
        ? { hookRegistered: wrapSizeHookRegistered, ...sizeController.getStats() }
        : emptyWrapSizeStats();
      return {
        hookRegistered,
        cacheSize: stats.cacheSize,
        cacheLimit: stats.cacheLimit,
        hits: stats.hits,
        misses: stats.misses,
        evictions: stats.evictions,
        wrapSizeHookRegistered,
        wrapSize,
      };
    },
  };
}

/** Production module list for the rendering-text area. */
export const renderingTextModules = [createRenderingTextModule()];
