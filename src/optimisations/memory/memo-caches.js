/**
 * Bounded cleanup of Bondage Club's unbounded pure-computation memo caches.
 *
 * R135 `Common.js` `CommonMemoize(func)` stores every result in a plain object
 * that is never pruned and attaches a `clearCache()` method. Three long-lived
 * instances use it:
 *
 * - `Scripts/Drawing.js`: `const DrawingGetTextSize = CommonMemoize(...)` -
 *   canvas text-fit results keyed by text and width. Text changes with timers,
 *   counters, names and room labels.
 * - `Scripts/Drawing.js`: `const RectFitIntoRect = CommonMemoize(...)` -
 *   geometry results keyed by serialized source/destination rects and mode.
 * - `Scripts/ExtendedItem.js`: `const ExtendedItemRequirementCheckMessageMemo =
 *   CommonMemoize(...)` - requirement messages keyed by archetype, character
 *   ID, item and option names. Different characters and items add new keys.
 *
 * These are top-level `const` global lexical bindings, not window properties.
 * BCO reads them with safe `typeof NAME !== 'undefined'` checks inside
 * try/catch (the same technique `server-state.js` uses for the game's send
 * queue). Tests may also provide the caches as window properties.
 *
 * Clearing these caches only drops recomputable strings, arrays and numbers;
 * the next draw or requirement check recalculates the same value. This never
 * unloads images, audio, characters, outfits or any addon-owned state, and it
 * does not touch `DrawImageCache` / `GLDrawImageCache` (the game purges those
 * hourly and CRABS prunes them on room transitions).
 */

/** Game memo caches that are pure computation caches and safe to clear. */
export const GAME_MEMO_CACHE_NAMES = Object.freeze([
  'DrawingGetTextSize',
  'RectFitIntoRect',
  'ExtendedItemRequirementCheckMessageMemo',
]);

/**
 * Resolve one game memo cache without ever throwing.
 *
 * @param {unknown} win - Game window (or test double).
 * @param {string} name - Global binding name.
 * @returns {unknown}
 */
export function resolveGameMemoCache(win, name) {
  try {
    if (win && win[name] !== undefined) return win[name];
  } catch {
    // Ignore exotic or cross-origin window objects.
  }

  try {
    switch (name) {
      case 'DrawingGetTextSize':
        return typeof DrawingGetTextSize !== 'undefined' ? DrawingGetTextSize : undefined;
      case 'RectFitIntoRect':
        return typeof RectFitIntoRect !== 'undefined' ? RectFitIntoRect : undefined;
      case 'ExtendedItemRequirementCheckMessageMemo':
        return typeof ExtendedItemRequirementCheckMessageMemo !== 'undefined'
          ? ExtendedItemRequirementCheckMessageMemo
          : undefined;
      default:
        return undefined;
    }
  } catch {
    return undefined;
  }
}

/**
 * Clear every available game memo cache. Never throws.
 *
 * @param {unknown} win - Game window (or test double).
 * @param {{ counter?: (name: string, delta?: number) => void } | null} [diagnostics]
 * @returns {number} Number of caches cleared.
 */
export function clearGameMemoCaches(win, diagnostics = null) {
  let cleared = 0;

  for (const name of GAME_MEMO_CACHE_NAMES) {
    try {
      const cache = resolveGameMemoCache(win, name);
      if (cache === null || cache === undefined) continue;
      if (typeof cache !== 'function' && typeof cache !== 'object') continue;
      const clear = cache.clearCache;
      if (typeof clear !== 'function') continue;
      clear.call(cache);
      cleared += 1;
    } catch {
      // A failing optional cache must never break room leave or other caches.
    }
  }

  if (cleared > 0 && diagnostics && typeof diagnostics.counter === 'function') {
    try {
      diagnostics.counter('memory.memoCachesCleared', cleared);
    } catch {
      // Diagnostics must never break cleanup.
    }
  }
  return cleared;
}
