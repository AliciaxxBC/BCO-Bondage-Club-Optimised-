/**
 * Release room-scoped online character cache entries when leaving a room.
 *
 * Bondage Club loads every visible player as an "Online-*" entry in the global
 * `Character` array. `ChatRoomLeave(true)` (hard exits) calls
 * `CharacterDeleteAllOnline()`, but normal room exits call `ChatRoomLeave()`
 * with no argument, so these entries stay cached for the whole session.
 *
 * This helper runs after the base leave has reset the room state and uses the
 * game's own `CharacterDeleteAllOnline()` only when `ChatRoomData` is null.
 * It never deletes characters itself and never mutates character objects.
 */
export const ROOM_CLEANUP_PRIORITY = -100;

/**
 * Call the game's own online-character cleanup when the room is really gone.
 *
 * @param {Window & typeof globalThis} win - Game window.
 * @param {{ counter?: (name: string, delta?: number) => void } | null} [diagnostics]
 * @returns {number} Number of released Character entries (0 when nothing changed).
 */
export function releaseOnlineCharacters(win, diagnostics = null) {
  if (win == null || win.ChatRoomData != null) return 0;
  if (typeof win.CharacterDeleteAllOnline !== 'function') return 0;

  const before = Array.isArray(win.Character) ? win.Character.length : null;
  win.CharacterDeleteAllOnline();
  const after = Array.isArray(win.Character) ? win.Character.length : null;

  const removed = before != null && after != null && before > after ? before - after : 0;
  if (removed > 0 && diagnostics && typeof diagnostics.counter === 'function') {
    diagnostics.counter('memory.onlineCharactersReleased', removed);
  }
  return removed;
}

/**
 * Register the ChatRoomLeave hook on the module context.
 *
 * Hard exits (`clearCharacters === true`) already run the game's cleanup and
 * are skipped. Base-game errors propagate unchanged; internal failures are
 * reported once and disable only this cleanup.
 *
 * @param {object} ctx - BCO module context.
 * @returns {boolean} True when the hook was registered.
 */
export function installRoomCleanup(ctx) {
  let failed = false;

  return ctx.hook('ChatRoomLeave', ROOM_CLEANUP_PRIORITY, function bcoRoomCleanupHook(args, next) {
    const result = next(args);

    if (failed) return result;

    try {
      if (args[0] !== true) {
        releaseOnlineCharacters(ctx.win, ctx.diagnostics);
      }
    } catch (error) {
      failed = true;
      if (ctx.diagnostics && typeof ctx.diagnostics.error === 'function') {
        ctx.diagnostics.error('Room character cleanup failed and was disabled.', error);
      }
    }
    return result;
  });
}
