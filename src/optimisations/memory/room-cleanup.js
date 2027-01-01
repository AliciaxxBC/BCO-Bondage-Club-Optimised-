/**
 * Room-scoped memory cleanup on chat room leave.
 *
 * Two independent cleanups run after the base `ChatRoomLeave`:
 *
 * 1. Bound retained `Online-*` character cache entries on normal room leave.
 *    Bondage Club loads every visible player as an "Online-*" entry in the
 *    global `Character` array. `ChatRoomLeave(true)` (hard exits) calls
 *    `CharacterDeleteAllOnline()`. Normal exits (`ChatRoomLeave()`) keep these
 *    entries cached so R135 `CharacterLoadOnline` can reuse unchanged
 *    characters on re-entry. BCO preserves that reuse while the cached count is
 *    at most `BCO_LIMITS.ONLINE_CHARACTER_CACHE_LIMIT`, and calls the game's
 *    own `CharacterDeleteAllOnline()` only when `ChatRoomData` is null and the
 *    count exceeds the limit. It never deletes characters itself and never
 *    mutates character objects.
 * 2. Clear the game's unbounded pure-computation memo caches (canvas text
 *    sizing, rectangle fitting and extended-item requirement messages) once
 *    the room is gone. See `memo-caches.js` for the source evidence and the
 *    safety boundary.
 *
 * Each cleanup has its own failure latch so one failing cleanup cannot disable
 * the other. Base-game errors propagate unchanged.
 */
import { BCO_LIMITS } from '../../shared/constants.js';
import { clearGameMemoCaches } from './memo-caches.js';

export const ROOM_CLEANUP_PRIORITY = -100;

/**
 * Call the game's own online-character cleanup when the room is really gone
 * and the cached Online-* count exceeds the retention limit.
 *
 * @param {Window & typeof globalThis} win - Game window.
 * @param {{ counter?: (name: string, delta?: number) => void } | null} [diagnostics]
 * @param {number} [limit] - Maximum Online-* entries kept across a normal leave.
 * @returns {number} Number of released Character entries (0 when nothing changed).
 */
export function releaseOnlineCharacters(
  win,
  diagnostics = null,
  limit = BCO_LIMITS.ONLINE_CHARACTER_CACHE_LIMIT
) {
  if (win == null || win.ChatRoomData != null) return 0;
  if (typeof win.CharacterDeleteAllOnline !== 'function') return 0;
  const threshold =
    typeof limit === 'number' && Number.isFinite(limit) && limit >= 0
      ? Math.floor(limit)
      : BCO_LIMITS.ONLINE_CHARACTER_CACHE_LIMIT;

  let all = null;
  try {
    all = win.Character;
  } catch {
    all = null;
  }
  if (Array.isArray(all)) {
    let online = 0;
    for (let i = 0; i < all.length; i++) {
      const character = all[i];
      if (
        character &&
        typeof character.AccountName === 'string' &&
        character.AccountName.startsWith('Online-')
      ) {
        online += 1;
        if (online > threshold) break;
      }
    }
    if (online <= threshold) return 0;
  }

  const before = Array.isArray(all) ? all.length : null;
  win.CharacterDeleteAllOnline();
  let remaining = null;
  try {
    remaining = win.Character;
  } catch {
    remaining = null;
  }
  const after = Array.isArray(remaining) ? remaining.length : null;

  const removed = before != null && after != null && before > after ? before - after : 0;
  if (removed > 0 && diagnostics && typeof diagnostics.counter === 'function') {
    diagnostics.counter('memory.onlineCharactersReleased', removed);
  }
  return removed;
}

/**
 * Register the ChatRoomLeave hook on the module context.
 *
 * Hard exits (`clearCharacters === true`) already run the game's character
 * cleanup and are skipped for characters; memo caches are still cleared when
 * the room is gone. Base-game errors propagate unchanged; internal failures
 * are reported once per cleanup and disable only that cleanup.
 *
 * @param {object} ctx - BCO module context.
 * @returns {boolean} True when the hook was registered.
 */
export function installRoomCleanup(ctx) {
  let charactersFailed = false;
  let cachesFailed = false;
  let roomCachesFailed = false;

  return ctx.hook('ChatRoomLeave', ROOM_CLEANUP_PRIORITY, function bcoRoomCleanupHook(args, next) {
    const result = next(args);

    if (!charactersFailed) {
      try {
        if (args[0] !== true) {
          releaseOnlineCharacters(ctx.win, ctx.diagnostics);
        }
      } catch (error) {
        charactersFailed = true;
        try {
          if (ctx.diagnostics && typeof ctx.diagnostics.error === 'function') {
            ctx.diagnostics.error('Room character cleanup failed and was disabled.', error);
          }
        } catch {
          // Diagnostics must never break the hook.
        }
      }
    }

    if (!cachesFailed) {
      try {
        // R135 ChatRoomLeave sets ChatRoomData = null before clearing the UI.
        // Only drop the pure memo caches once the room is really gone.
        if (ctx.win == null || ctx.win.ChatRoomData == null) {
          clearGameMemoCaches(ctx.win, ctx.diagnostics);
        }
      } catch (error) {
        cachesFailed = true;
        try {
          if (ctx.diagnostics && typeof ctx.diagnostics.error === 'function') {
            ctx.diagnostics.error('Room memo cache cleanup failed and was disabled.', error);
          }
        } catch {
          // Diagnostics must never break the hook.
        }
      }
    }

    // v1.4: drop BCO room-scoped warm caches once the room is really gone.
    // Shared game caches (images, characters, memo caches above) are not part
    // of the cache manager and are never cleared here.
    if (!roomCachesFailed) {
      try {
        if (
          ctx.caches &&
          typeof ctx.caches.clearRoomScoped === 'function' &&
          (ctx.win == null || ctx.win.ChatRoomData == null)
        ) {
          ctx.caches.clearRoomScoped();
        }
      } catch (error) {
        roomCachesFailed = true;
        try {
          if (ctx.diagnostics && typeof ctx.diagnostics.error === 'function') {
            ctx.diagnostics.error('Room warm-cache cleanup failed and was disabled.', error);
          }
        } catch {
          // Diagnostics must never break the hook.
        }
      }
    }

    return result;
  });
}
