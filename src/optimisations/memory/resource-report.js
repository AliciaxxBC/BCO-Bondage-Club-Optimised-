/**
 * On-demand resource statistics.
 *
 * `sentHistory` reports the live length of the game-owned
 * `ChatRoomLastMessage` array. BCO does not cap or trim it: R135 uses its
 * length as a speech counter for auto-punish items as well as PageUp/PageDown
 * recall, so trimming it breaks gameplay.
 *
 * BCO intentionally does not clear Bondage Club image caches here:
 * BC already purges `DrawImageCache` and `GLDrawImageCache` from
 * `TimerProcess` (hourly purge with a 30 minute unused threshold), and CRABS
 * already prunes caches on room transitions. This report only observes sizes
 * when `getStats()` is requested, for debugging long-session growth.
 */

/**
 * @param {unknown} win
 * @returns {{ length: number | null }}
 */
function readSentHistory(win) {
  try {
    const history = win ? win.ChatRoomLastMessage : null;
    return { length: Array.isArray(history) ? history.length : null };
  } catch {
    return { length: null };
  }
}

/**
 * @param {unknown} win
 * @returns {number | null}
 */
function readOnlineCharacters(win) {
  try {
    const characters = win ? win.Character : null;
    if (!Array.isArray(characters)) return null;
    let count = 0;
    for (const character of characters) {
      if (character && typeof character.AccountName === 'string' && character.AccountName.startsWith('Online-')) {
        count++;
      }
    }
    return count;
  } catch {
    return null;
  }
}

/**
 * @param {unknown} cache
 * @returns {number | null}
 */
function readCacheEntries(cache) {
  try {
    if (!cache) return null;
    if (typeof cache.totalImages === 'function') {
      const total = cache.totalImages();
      if (typeof total === 'number' && Number.isFinite(total)) return total;
    }
    if (cache.cache && typeof cache.cache.size === 'number' && Number.isFinite(cache.cache.size)) {
      return cache.cache.size;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * @param {unknown} win
 * @param {string} key
 * @returns {number | null}
 */
function readImageCache(win, key) {
  try {
    return readCacheEntries(win ? win[key] : null);
  } catch {
    return null;
  }
}

/**
 * @param {unknown} win
 * @returns {number | null}
 */
function readHeapMB(win) {
  try {
    const bytes = win && win.performance && win.performance.memory
      ? win.performance.memory.usedJSHeapSize
      : null;
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return null;
    return Math.round((bytes / (1024 * 1024)) * 10) / 10;
  } catch {
    return null;
  }
}

/**
 * Collect bounded, read-only resource statistics. Never throws.
 *
 * @param {unknown} win - Game window (or a test double).
 * @returns {{
 *   sentHistory: { length: number | null },
 *   onlineCharacters: number | null,
 *   imageCaches: { draw: number | null, glDraw: number | null },
 *   heapMB: number | null,
 * }}
 */
export function collectResourceStats(win) {
  return {
    sentHistory: readSentHistory(win),
    onlineCharacters: readOnlineCharacters(win),
    imageCaches: {
      draw: readImageCache(win, 'DrawImageCache'),
      glDraw: readImageCache(win, 'GLDrawImageCache'),
    },
    heapMB: readHeapMB(win),
  };
}
