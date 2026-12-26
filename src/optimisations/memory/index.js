/**
 * BCO memory and resource module.
 *
 * Implemented optimisations:
 * 1. Bound the game's sent-input recall history (`ChatRoomLastMessage`).
 * 2. Release room-only `Online-*` character cache entries on normal room leave
 *    using the game's own `CharacterDeleteAllOnline()`.
 * 3. Provide on-demand resource statistics for diagnostics.
 *
 * Intentionally not done here: clearing BC image caches. BC already purges them
 * from `TimerProcess`, and CRABS already prunes caches on room transitions.
 */
import { BCO_LIMITS } from '../../shared/constants.js';
import { installHistoryCap } from './history-cap.js';
import { installRoomCleanup } from './room-cleanup.js';
import { collectResourceStats } from './resource-report.js';

/**
 * @param {unknown} diagnostics
 * @param {string} message
 * @param {unknown} error
 */
function reportError(diagnostics, message, error) {
  try {
    if (diagnostics && typeof diagnostics.error === 'function') {
      diagnostics.error(message, error);
    }
  } catch {
    // Diagnostics must never make a module fail.
  }
}

/**
 * @returns {{ sentHistory: { length: null, limit: number }, onlineCharacters: null, imageCaches: { draw: null, glDraw: null }, heapMB: null }}
 */
function emptyResourceStats() {
  return {
    sentHistory: { length: null, limit: BCO_LIMITS.SENT_MESSAGE_HISTORY },
    onlineCharacters: null,
    imageCaches: { draw: null, glDraw: null },
    heapMB: null,
  };
}

/**
 * Create the memory optimisation module.
 *
 * @returns {{ id: string, init: (ctx: object) => void, getStats: () => object }}
 */
export function createMemoryModule() {
  let win = null;
  let diagnostics = null;

  return {
    id: 'memory',

    init(ctx) {
      win = ctx && ctx.win ? ctx.win : null;
      diagnostics = ctx && ctx.diagnostics ? ctx.diagnostics : null;

      try {
        installHistoryCap(ctx);
      } catch (error) {
        reportError(diagnostics, 'Memory module could not install the sent-history cap.', error);
      }

      try {
        installRoomCleanup(ctx);
      } catch (error) {
        reportError(diagnostics, 'Memory module could not install the room cleanup hook.', error);
      }
    },

    getStats() {
      const limits = { sentMessageHistory: BCO_LIMITS.SENT_MESSAGE_HISTORY };
      if (!win) {
        return { limits, ...emptyResourceStats() };
      }
      try {
        return { limits, ...collectResourceStats(win) };
      } catch (error) {
        reportError(diagnostics, 'Memory resource report failed.', error);
        return { limits, ...emptyResourceStats() };
      }
    },
  };
}

/** Modules exported to the BCO registry. */
export const memoryModules = [createMemoryModule()];
