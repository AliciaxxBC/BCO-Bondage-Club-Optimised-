/**
 * Chat echo confirmation tracker (read-only diagnostics).
 *
 * Bondage Club R135 adds `{ Tag: "MsgId", MsgId: CommonGenerateUniqueID() }`
 * to a ChatRoomChat payload's Dictionary only when `ServerSendQueueProcess`
 * actually emits the message. The server echoes the message back with the
 * same MsgId entry in `data.Dictionary`, and `ChatRoomMessage` extracts it into
 * `metadata.MsgId`. Chat has no client acknowledgement, so the server echo is
 * the only confirmation available.
 *
 * R135 `ChatRoomSendWhisper` displays whispers to other members locally
 * (`ChatRoomMessage(data)`) and skips the local display only for a self-whisper,
 * which arrives later as a server echo. Therefore only Chat, Emote and
 * self-Whisper payloads are tracked while waiting for an echo; whispers to
 * other members are not tracked (no echo is expected for them).
 *
 * This tracker only observes:
 * - it holds bounded references (`BCO_LIMITS.NET_PENDING_CHAT_MAX`) to recent
 *   outbound Chat/Emote/self-Whisper payload objects while they wait for an echo;
 * - it compares an incoming own-message MsgId with the payload's current
 *   MsgId (which the game may add later when a queued message is emitted);
 * - it counts confirmed, queued, unconfirmed and at-disconnect pending
 *   messages for diagnostics.
 *
 * It never sends, resends, retries, drops, reorders or modifies any message,
 * dictionary, queue, rate limit or argument. This does not fix "random voids";
 * it only makes missing echoes and disconnects with unfinished chats visible.
 * There is no exactly-once delivery claim because the protocol has no ack.
 */
import { BCO_LIMITS } from '../../shared/constants.js';

/** Chat payload kinds tracked directly; Whisper is handled separately. */
const TRACKED_CHAT_TYPES = new Set(['Chat', 'Emote']);
const WHISPER_TYPE = 'Whisper';

/**
 * Read the player's MemberNumber without throwing.
 *
 * @param {any} win
 * @returns {number | null}
 */
function readPlayerMemberNumber(win) {
  try {
    const player = win && win.Player;
    if (player && typeof player === 'object') {
      const value = player.MemberNumber;
      if (typeof value === 'number' && Number.isFinite(value)) return value;
    }
  } catch {
    // Ignore exotic or throwing window objects.
  }
  try {
    if (typeof Player !== 'undefined' && Player && typeof Player === 'object') {
      const value = Player.MemberNumber;
      if (typeof value === 'number' && Number.isFinite(value)) return value;
    }
  } catch {
    // Ignore lookup errors.
  }
  return null;
}

/**
 * Read the last `Tag: "MsgId"` dictionary entry from a chat message or payload.
 * Mirrors the game's extractor, which lets the last matching entry win.
 *
 * @param {any} data
 * @returns {string | null}
 */
function readMsgId(data) {
  try {
    if (!data || typeof data !== 'object') return null;
    const dictionary = data.Dictionary;
    if (!Array.isArray(dictionary)) return null;
    let found = null;
    for (let i = 0; i < dictionary.length; i += 1) {
      const entry = dictionary[i];
      if (
        entry &&
        typeof entry === 'object' &&
        entry.Tag === 'MsgId' &&
        typeof entry.MsgId === 'string' &&
        entry.MsgId.length > 0
      ) {
        found = entry.MsgId;
      }
    }
    return found;
  } catch {
    return null;
  }
}

/**
 * Create a bounded chat echo tracker.
 *
 * @param {{
 *   win: any,
 *   diagnostics?: any,
 *   now?: () => number,
 * }} deps
 */
export function createChatEchoTracker({ win, diagnostics, now } = {}) {
  const clock = typeof now === 'function' ? now : () => Date.now();
  const cap =
    Number.isFinite(BCO_LIMITS.NET_PENDING_CHAT_MAX) && BCO_LIMITS.NET_PENDING_CHAT_MAX >= 1
      ? Math.floor(BCO_LIMITS.NET_PENDING_CHAT_MAX)
      : 32;

  /** @type {{ data: any, type: string, at: number }[]} */
  const pending = [];
  let tracking = true;
  let disposed = false;

  const counter = (name, delta = 1) => {
    try {
      if (diagnostics && typeof diagnostics.counter === 'function') diagnostics.counter(name, delta);
    } catch {
      // Diagnostics must never affect chat or networking.
    }
  };

  const event = (message) => {
    try {
      if (diagnostics && typeof diagnostics.event === 'function') diagnostics.event(message);
    } catch {
      // Diagnostics must never affect chat or networking.
    }
  };

  const notePending = () => {
    try {
      if (diagnostics && typeof diagnostics.note === 'function') {
        diagnostics.note('net.chat.pending', pending.length);
      }
    } catch {
      // Diagnostics must never affect chat or networking.
    }
  };

  /**
   * Match one incoming echo MsgId against the pending payloads. A call that
   * passes the very same payload object is the game's local display copy (for
   * example ChatRoomSendWhisper calls ChatRoomMessage(data) with the payload),
   * not a server echo, so it must not count as confirmation.
   *
   * @param {string} echoId
   * @param {unknown} sourceData
   * @returns {boolean}
   */
  function confirmEcho(echoId, sourceData) {
    for (let i = 0; i < pending.length; i += 1) {
      if (pending[i].data === sourceData) continue;
      if (readMsgId(pending[i].data) === echoId) {
        pending.splice(i, 1);
        counter('net.chat.confirmed');
        notePending();
        return true;
      }
    }
    return false;
  }

  return {
    get tracking() {
      return tracking;
    },

    get pendingCount() {
      return pending.length;
    },

    /**
     * Enable or disable pending tracking. The module disables it when the
     * ChatRoomMessage hook target is missing, so no false "unconfirmed"
     * counts can appear. Disabling also releases any pending references.
     *
     * @param {boolean} enabled
     */
    setTrackingEnabled(enabled) {
      tracking = enabled === true;
      if (!tracking) {
        pending.length = 0;
      }
      notePending();
    },

    /**
     * Called after a base ServerSend call returns. Adds a bounded pending
     * entry for tracked ChatRoomChat payloads. Never throws.
     *
     * @param {any[]} args
     */
    trackSend(args) {
      if (!tracking || disposed) return;
      if (!Array.isArray(args) || args[0] !== 'ChatRoomChat') return;
      const data = args[1];
      if (!data || typeof data !== 'object') return;
      const type = data.Type;
      if (typeof type !== 'string') return;
      if (type === WHISPER_TYPE) {
        // Only a self-whisper is echoed by the server; a whisper to another
        // member is displayed locally by R135 and has no echo to wait for.
        const self = readPlayerMemberNumber(win);
        let target = null;
        try {
          target = data.Target;
        } catch {
          target = null;
        }
        if (self === null || target !== self) return;
      } else if (!TRACKED_CHAT_TYPES.has(type)) {
        return;
      }

      let at = 0;
      try {
        const value = Number(clock());
        at = Number.isFinite(value) ? value : 0;
      } catch {
        at = 0;
      }

      pending.push({ data, type, at });
      if (readMsgId(data) === null) {
        counter('net.chat.queued');
      }

      while (pending.length > cap) {
        pending.shift();
        counter('net.chat.unconfirmed');
        event(`An outbound chat message left the ${cap}-entry confirmation window without a server echo.`);
      }
      notePending();
    },

    /**
     * ChatRoomMessage hook (priority 0, read-only). Reads the echo metadata
     * before the base call, calls next(args) once so base errors propagate,
     * and updates counters only after the base call succeeded.
     *
     * @param {any[]} args
     * @param {(args: any[]) => any} next
     */
    onChatRoomMessageHook(args, next) {
      let echoId = null;
      let sourceData = null;
      if (tracking && !disposed) {
        try {
          const data = Array.isArray(args) ? args[0] : undefined;
          if (data && typeof data === 'object') {
            const self = readPlayerMemberNumber(win);
            if (self !== null && data.Sender === self) {
              echoId = readMsgId(data);
              sourceData = data;
            }
          }
        } catch {
          echoId = null;
          sourceData = null;
        }
      }

      const result = next(args);

      if (echoId !== null) {
        try {
          confirmEcho(echoId, sourceData);
        } catch {
          // Observation must never affect the chat pipeline.
        }
      }
      return result;
    },

    /**
     * Called after a base ServerDisconnect completes. Counts pending chat
     * messages that are at risk and returns the current pending count.
     * Pending entries stay so a later echo after reconnect can still confirm
     * them; nothing is resent or cleared here.
     *
     * @returns {number}
     */
    countAtRisk() {
      if (!tracking || disposed) return 0;
      const count = pending.length;
      if (count > 0) counter('net.chat.atRisk', count);
      return count;
    },

    /** Release every held payload reference and ignore later events. */
    dispose() {
      disposed = true;
      pending.length = 0;
      notePending();
    },

    getStats() {
      return {
        pending: pending.length,
        tracking: tracking && !disposed,
      };
    },
  };
}
