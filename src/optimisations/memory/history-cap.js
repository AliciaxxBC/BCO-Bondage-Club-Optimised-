/**
 * Bounded sent-message recall history.
 *
 * Bondage Club pushes every sent chat input onto `ChatRoomLastMessage` for
 * PageUp/PageDown recall (`ChatRoomScrollHistory`) and never trims the array.
 * The array grows for the whole session. This helper keeps the newest entries
 * and moves `ChatRoomLastMessageIndex` so recall still points at the newest
 * position. No other game data is touched.
 */
import { BCO_LIMITS } from '../../shared/constants.js';

/** Priority used for the ChatRoomSendChat post-processing hook. */
export const HISTORY_CAP_PRIORITY = -100;

/**
 * Trim the game's sent-input history to the configured limit.
 *
 * @param {Window & typeof globalThis} win - Game window (uses ChatRoomLastMessage*).
 * @param {{ counter?: (name: string, delta?: number) => void } | null} [diagnostics]
 * @returns {number} Number of removed entries (0 when nothing was removed).
 */
export function capSentMessageHistory(win, diagnostics = null) {
  const history = win && win.ChatRoomLastMessage;
  if (!Array.isArray(history)) return 0;

  const limit = BCO_LIMITS.SENT_MESSAGE_HISTORY;
  const excess = history.length - limit;
  if (excess <= 0) return 0;

  history.splice(0, excess);

  const index = win.ChatRoomLastMessageIndex;
  if (typeof index === 'number' && Number.isFinite(index)) {
    const clamped = Math.min(Math.max(index, 0), history.length);
    if (clamped !== index) win.ChatRoomLastMessageIndex = clamped;
  }

  if (diagnostics && typeof diagnostics.counter === 'function') {
    diagnostics.counter('memory.historyTrimmed', excess);
  }
  return excess;
}

/**
 * Register the ChatRoomSendChat hook on the module context.
 *
 * The base call runs first, so a base-game error propagates unchanged and no
 * trim happens when sending failed. Internal failures are reported once and
 * disable only this cleanup; the game call result is still returned.
 *
 * @param {object} ctx - BCO module context.
 * @returns {boolean} True when the hook was registered.
 */
export function installHistoryCap(ctx) {
  let failed = false;

  return ctx.hook('ChatRoomSendChat', HISTORY_CAP_PRIORITY, function bcoHistoryCapHook(args, next) {
    const result = next(args);

    if (failed) return result;

    try {
      capSentMessageHistory(ctx.win, ctx.diagnostics);
    } catch (error) {
      failed = true;
      if (ctx.diagnostics && typeof ctx.diagnostics.error === 'function') {
        ctx.diagnostics.error('Sent-message history cap failed and was disabled.', error);
      }
    }
    return result;
  });
}
