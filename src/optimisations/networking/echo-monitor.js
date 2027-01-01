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
 * - pending entries are lazily expired after `BCO_LIMITS.NET_PENDING_CHAT_TTL_MS`
 *   on the next observation (send, echo, disconnect or stats read). No timer is
 *   created. An entry without a MsgId expires only when the game's send queue
 *   is readable and no longer holds that payload; while the queue is
 *   unreadable it is kept conservatively. The 32-entry FIFO bound still applies.
 *
 * It never sends, resends, retries, drops, reorders or modifies any message,
 * dictionary, queue, rate limit or argument. This does not fix "random voids";
 * it only makes missing echoes and disconnects with unfinished chats visible.
 * There is no exactly-once delivery claim because the protocol has no ack.
 */
import { BCO_LIMITS } from '../../shared/constants.js';
import { readServerSendQueue } from '../../shared/server-queue.js';

/** Chat payload kinds tracked directly; Whisper is handled separately. */
const CHAT_TYPE = 'Chat';
const EMOTE_TYPE = 'Emote';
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
 * Mirrors the game's extractor, which lets the last matching entry win. The
 * game appends its own MsgId at the end, so scanning from the end returns the
 * same value and usually inspects only one entry.
 *
 * @param {any} data
 * @returns {string | null}
 */
function readMsgId(data) {
  try {
    if (!data || typeof data !== 'object') return null;
    const dictionary = data.Dictionary;
    if (!Array.isArray(dictionary)) return null;
    for (let i = dictionary.length - 1; i >= 0; i -= 1) {
      const entry = dictionary[i];
      if (
        entry &&
        typeof entry === 'object' &&
        entry.Tag === 'MsgId' &&
        typeof entry.MsgId === 'string' &&
        entry.MsgId.length > 0
      ) {
        return entry.MsgId;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * True when a readable game send queue still holds this exact payload object.
 * R135 queue entries are `{ Message, args: [data] }`.
 *
 * @param {any[]} queue
 * @param {unknown} data
 * @returns {boolean}
 */
function queueHasPayload(queue, data) {
  for (let i = 0; i < queue.length; i += 1) {
    const item = queue[i];
    if (item && typeof item === 'object') {
      const args = item.args;
      if (Array.isArray(args) && args[0] === data) return true;
    }
  }
  return false;
}

/**
 * Create a bounded chat echo tracker.
 *
 * @param {{
 *   win: any,
 *   diagnostics?: any,
 *   now?: () => number,
 *   ttlMs?: number,
 * }} deps
 */
export function createChatEchoTracker({ win, diagnostics, now, ttlMs } = {}) {
  const clock = typeof now === 'function' ? now : () => Date.now();
  const cap =
    Number.isFinite(BCO_LIMITS.NET_PENDING_CHAT_MAX) && BCO_LIMITS.NET_PENDING_CHAT_MAX >= 1
      ? Math.floor(BCO_LIMITS.NET_PENDING_CHAT_MAX)
      : 32;
  const defaultTtl =
    Number.isFinite(BCO_LIMITS.NET_PENDING_CHAT_TTL_MS) && BCO_LIMITS.NET_PENDING_CHAT_TTL_MS > 0
      ? Math.floor(BCO_LIMITS.NET_PENDING_CHAT_TTL_MS)
      : 30000;
  const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? Math.floor(ttlMs) : defaultTtl;
  /** Fixed text for a full-list eviction, built once instead of per message. */
  const EVICTED_EVENT = `An outbound chat message left the ${cap}-entry confirmation window without a server echo.`;

  /** @type {{ data: any, at: number | null }[]} */
  const pending = [];
  let tracking = true;
  let disposed = false;
  let notedPending = -1;

  const bind = (name) => {
    try {
      if (diagnostics && typeof diagnostics[name] === 'function') {
        return diagnostics[name].bind(diagnostics);
      }
    } catch {
      // Diagnostics must never affect chat or networking.
    }
    return null;
  };
  const counterFn = bind('counter');
  const eventFn = bind('event');
  const noteFn = bind('note');

  const counter = (name, delta = 1) => {
    if (counterFn === null) return;
    try {
      counterFn(name, delta);
    } catch {
      // Diagnostics must never affect chat or networking.
    }
  };

  const event = (message) => {
    if (eventFn === null) return;
    try {
      eventFn(message);
    } catch {
      // Diagnostics must never affect chat or networking.
    }
  };

  const notePending = () => {
    if (noteFn === null) return;
    const count = pending.length;
    // A send at the 32-entry cap shifts one entry and pushes one entry, so the
    // pending count does not change; skip the redundant diagnostic write.
    if (count === notedPending) return;
    notedPending = count;
    try {
      noteFn('net.chat.pending', count);
    } catch {
      // Diagnostics must never affect chat or networking.
    }
  };

  /**
   * Read the clock as a finite number, or null when it is unavailable.
   *
   * @returns {number | null}
   */
  const readClock = () => {
    try {
      const value = Number(clock());
      return Number.isFinite(value) ? value : null;
    } catch {
      return null;
    }
  };

  /**
   * Lazily expire pending entries older than the bounded confirmation window.
   * Entries with a MsgId expire directly. Entries without a MsgId expire only
   * when the game send queue is readable and no longer holds that payload; an
   * unreadable queue keeps them conservatively. No timer is created; this runs
   * only when another observation happens. Removes entries in place, keeping
   * FIFO order.
   *
   * @param {number | null} [nowMs]
   * @returns {number} Number of expired entries.
   */
  function pruneExpired(nowMs) {
    if (disposed || !tracking || pending.length === 0) return 0;
    if (nowMs === undefined) nowMs = readClock();
    if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) return 0;
    // Pending entries are appended in send order, so when the oldest entry is
    // younger than the TTL, no later entry can be expired. This keeps the
    // common path (recent messages) to one timestamp comparison.
    const oldest = pending[0];
    if (oldest.at !== null && nowMs - oldest.at < ttl) return 0;
    let queueRead = false;
    let queue = null;
    let expired = 0;
    let write = 0;
    for (let i = 0; i < pending.length; i += 1) {
      const entry = pending[i];
      if (entry.at !== null && nowMs - entry.at >= ttl) {
        let expiredEntry = readMsgId(entry.data) !== null;
        if (!expiredEntry) {
          if (!queueRead) {
            queue = readServerSendQueue(win);
            queueRead = true;
          }
          if (Array.isArray(queue) && !queueHasPayload(queue, entry.data)) expiredEntry = true;
        }
        if (expiredEntry) {
          expired += 1;
          continue;
        }
      }
      if (write !== i) pending[write] = entry;
      write += 1;
    }
    if (expired === 0) return 0;
    pending.length = write;
    counter('net.chat.unconfirmed', expired);
    event(
      `${expired} outbound chat message(s) left the ${ttl} ms confirmation window without a server echo.`
    );
    notePending();
    return expired;
  }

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
      } else if (type !== CHAT_TYPE && type !== EMOTE_TYPE) {
        return;
      }

      // Inline the clock read on this hot path (no extra helper call).
      let nowMs = null;
      try {
        const value = Number(clock());
        if (Number.isFinite(value)) nowMs = value;
      } catch {
        nowMs = null;
      }
      // A clock value of 0 is valid; only an unavailable clock stores at = null.
      const at = nowMs;

      // Expire stale emitted entries before adding the new one (inline due check
      // keeps the common recent-message path to one comparison). If the clock
      // is unavailable the new entry gets at = null and is only bounded by the cap.
      if (nowMs !== null && pending.length > 0) {
        const oldest = pending[0];
        if (oldest.at === null || nowMs - oldest.at >= ttl) pruneExpired(nowMs);
      }

      pending.push({ data, at });
      if (readMsgId(data) === null) {
        counter('net.chat.queued');
      }

      while (pending.length > cap) {
        pending.shift();
        counter('net.chat.unconfirmed');
        event(EVICTED_EVENT);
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
      // With no outbound messages waiting for an echo there is nothing to
      // confirm and nothing to expire. Most room messages arrive in this
      // state, so skip the sender/Player/Dictionary reads entirely. The base
      // call and its result/error handling are unchanged.
      if (tracking && !disposed && pending.length > 0) {
        try {
          const data = Array.isArray(args) ? args[0] : undefined;
          if (data && typeof data === 'object' && typeof data.Sender === 'number') {
            // Most room messages are from other players; a numeric sender is
            // required to match the numeric player MemberNumber, so skip the
            // player lookup for malformed/non-numeric senders (v1.5).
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

      // Match the incoming echo first so a real (even late) echo counts as
      // confirmed, then lazily expire other stale emitted entries.
      if (echoId !== null) {
        try {
          confirmEcho(echoId, sourceData);
        } catch {
          // Observation must never affect the chat pipeline.
        }
      }
      // Most room messages have no pending outbound chat. Skip the expiry
      // check and its guard block when there is nothing to inspect.
      if (pending.length > 0) {
        try {
          let nowMs = null;
          try {
            const value = Number(clock());
            if (Number.isFinite(value)) nowMs = value;
          } catch {
            nowMs = null;
          }
          if (nowMs !== null) {
            const oldest = pending[0];
            if (oldest.at === null || nowMs - oldest.at >= ttl) pruneExpired(nowMs);
          }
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
      try {
        pruneExpired();
      } catch {
        // Observation must never affect disconnect handling.
      }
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
      try {
        pruneExpired();
      } catch {
        // Reading stats must never throw.
      }
      return {
        pending: pending.length,
        tracking: tracking && !disposed,
      };
    },
  };
}
