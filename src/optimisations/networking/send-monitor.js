/**
 * Outgoing send monitor.
 *
 * Observes ServerSend after the base game call. It never changes arguments,
 * the queue, the rate limit, or the return value, and it never sends anything
 * itself.
 *
 * Backpressure detection (verified against Bondage Club R135 / R136Alpha1):
 * `ServerSend` pushes the message onto `ServerSendRateLimitQueue` and calls
 * `ServerSendQueueProcess()`, which emits queued messages while the rate
 * window has room. A message that is still in the queue after `ServerSend`
 * returns therefore means the rate window is full. BCO emits one concise
 * warning per backpressure episode and resets the episode once the queue is
 * observed empty (before or after a send). When the networking module passes
 * an optional chat echo tracker, it also records outbound chat payloads after
 * the base call so the tracker can match the game's own server echo. That is
 * observation only as well.
 */
import { readRateLimit, readRateLimitQueue } from './server-state.js';

/** Fixed, bounded set of chat payload kinds that matter for void diagnosis. */
const CHAT_KIND_CHAT = 'net.outbound.chat.kind.chat';
const CHAT_KIND_WHISPER = 'net.outbound.chat.kind.whisper';
const CHAT_KIND_EMOTE = 'net.outbound.chat.kind.emote';

/**
 * @param {{ win: any, diagnostics: any, now?: () => number, chatTracker?: any }} deps
 */
export function createSendMonitor({ win, diagnostics, now, chatTracker = null }) {
  const clock = typeof now === 'function' ? now : () => Date.now();
  const bind = (name) => {
    try {
      if (diagnostics && typeof diagnostics[name] === 'function') {
        return diagnostics[name].bind(diagnostics);
      }
    } catch {
      // Missing or throwing diagnostics access must never affect the game.
    }
    return null;
  };
  const counter = bind('counter');
  const note = bind('note');
  const event = bind('event');
  const warn = bind('warn');
  let trackSend = null;
  try {
    if (chatTracker && typeof chatTracker.trackSend === 'function') {
      trackSend = chatTracker.trackSend.bind(chatTracker);
    }
  } catch {
    // Echo observation must never affect the game or the base send.
  }
  let saturated = false;
  let queueMax = 0;
  let lastQueueSize = -1;
  let lastChatQueuedAt = null;

  function observe(args) {
    const type = args[0];
    if (counter !== null) counter('net.outbound.total');

    if (type === 'ChatRoomChat') {
      if (counter !== null) counter('net.outbound.chat');
      const payload = args[1];
      const kind = payload && typeof payload === 'object' ? payload.Type : undefined;
      if (kind === 'Chat') {
        if (counter !== null) counter(CHAT_KIND_CHAT);
      } else if (kind === 'Whisper') {
        if (counter !== null) counter(CHAT_KIND_WHISPER);
      } else if (kind === 'Emote') {
        if (counter !== null) counter(CHAT_KIND_EMOTE);
      }
      lastChatQueuedAt = clock();
      if (note !== null) note('net.lastChatQueuedAt', lastChatQueuedAt);
    }

    const queue = readRateLimitQueue(win);
    if (!queue) return;

    const length = queue.length;
    if (length !== lastQueueSize) {
      lastQueueSize = length;
      if (note !== null) note('net.queueSize', length);
    }
    if (length > queueMax) {
      queueMax = length;
      if (note !== null) note('net.queueMax', queueMax);
    }

    if (length > 0) {
      // While an episode is already active no new diagnostic work is done for
      // this send, so the rate-limit constant is only read when an episode
      // starts (v1.5: avoids a repeated window/lexical lookup per held send).
      if (saturated) return;
      const limit = readRateLimit(win);
      if (limit === null) return;
      saturated = true;
      if (counter !== null) counter('net.rateLimitEpisodes');
      if (event !== null) {
        event(
          `Outgoing queue is holding ${length} message(s) after a send; the game rate limit (${limit} messages per window) is full.`
        );
      }
      if (warn !== null) {
        warn(
          `Outgoing message queue is holding ${length} message(s): the game rate limit (${limit} messages per window) is full. ` +
            'BCO leaves queueing to the game and does not resend messages.'
        );
      }
    } else if (saturated) {
      saturated = false;
    }
  }

  return {
    /**
     * ServerSend hook. The base call runs first, without a wrapper try/catch,
     * so base errors propagate unchanged. Observation is isolated afterwards.
     * @param {any[]} args
     * @param {(args: any[]) => any} next
     */
    hook(args, next) {
      // Only read the queue before the send while an episode is active: if the
      // game drained it between sends, that backpressure episode has ended.
      if (saturated) {
        try {
          const before = readRateLimitQueue(win);
          if (!before || before.length === 0) saturated = false;
        } catch {
          // The pre-send check is optional.
        }
      }
      const result = next(args);
      try {
        observe(args);
      } catch {
        // Observation must never affect the game or the base send.
      }
      // Only chat payloads can be echoed back; skip the echo-tracker call (and
      // its guard) for every other ServerSend type.
      if (trackSend !== null && args && args[0] === 'ChatRoomChat') {
        try {
          trackSend(args);
        } catch {
          // Echo observation must never affect the game or the base send.
        }
      }
      return result;
    },

    getStats() {
      return { saturated, queueMax, lastChatQueuedAt };
    },
  };
}
