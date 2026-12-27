/**
 * BCO memory and resource module.
 *
 * Implemented optimisations:
 * 1. Release room-only `Online-*` character cache entries on normal room leave
 *    using the game's own `CharacterDeleteAllOnline()`.
 * 2. Clear the game's unbounded pure-computation memo caches when a room is
 *    left (and on module dispose).
 * 3. Provide on-demand resource statistics for diagnostics.
 *
 * Intentionally not done here:
 * - `ChatRoomLastMessage` is game-owned and is NOT trimmed. v1.1 capped it at
 *   200 entries, but R135 uses the growing array length as a "player spoke"
 *   counter (`PropertyAutoPunishDetectSpeech` and several auto-punish item
 *   scripts compare it with a saved `LastMessageLen`), so trimming stops those
 *   items from reacting to speech after 200 sends. v1.2 restores the game's
 *   unbounded recall history. It stores one string per sent input, so its
 *   memory cost is small.
 * - BC image caches (`DrawImageCache`, `GLDrawImageCache`) are not cleared:
 *   the game purges them from `TimerProcess` (hourly, 30 minute unused
 *   threshold) and CRABS prunes them on room transitions.
 */
import { installRoomCleanup } from './room-cleanup.js';
import { collectResourceStats } from './resource-report.js';
import { clearGameMemoCaches } from './memo-caches.js';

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
 * @returns {{ sentHistory: { length: null }, onlineCharacters: null, imageCaches: { draw: null, glDraw: null }, heapMB: null }}
 */
function emptyResourceStats() {
  return {
    sentHistory: { length: null },
    onlineCharacters: null,
    imageCaches: { draw: null, glDraw: null },
    heapMB: null,
  };
}

/**
 * Create the memory optimisation module.
 *
 * @returns {{ id: string, init: (ctx: object) => void, dispose: () => void, getStats: () => object }}
 */
export function createMemoryModule() {
  let win = null;
  let diagnostics = null;

  return {
    id: 'memory',

    init(ctx) {
      win = ctx && ctx.win ? ctx.win : null;
      diagnostics = ctx && ctx.diagnostics ? ctx.diagnostics : null;

      // One hook only: room-leave cleanup. ChatRoomLastMessage is game-owned
      // and is never modified by BCO (see the module comment above).
      try {
        installRoomCleanup(ctx);
      } catch (error) {
        reportError(diagnostics, 'Memory module could not install the room cleanup hook.', error);
      }
    },

    dispose() {
      // Disposal may happen while the player is still in a room. The memo
      // caches are pure computations, so clearing them is always safe and
      // releases whatever they accumulated during the session.
      try {
        clearGameMemoCaches(win, diagnostics);
      } catch (error) {
        reportError(diagnostics, 'Memory module disposal could not clear memo caches.', error);
      }
    },

    getStats() {
      if (!win) {
        return emptyResourceStats();
      }
      try {
        return collectResourceStats(win);
      } catch (error) {
        reportError(diagnostics, 'Memory resource report failed.', error);
        return emptyResourceStats();
      }
    },
  };
}

export { clearGameMemoCaches } from './memo-caches.js';

/** Modules exported to the BCO registry. */
export const memoryModules = [createMemoryModule()];
