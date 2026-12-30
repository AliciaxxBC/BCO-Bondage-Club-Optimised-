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
const CHAT_KIND_COUNTERS = Object.freeze({
  Chat: 'net.outbound.chat.kind.chat',
  Whisper: 'net.outbound.chat.kind.whisper',
  Emote: 'net.outbound.chat.kind.emote',
});

/**
 * @param {{ win: any, diagnostics: any, now?: () => number, chatTracker?: any }} deps
 */
export function createSendMonitor({ win, diagnostics, now, chatTracker = null }) {
  const clock = typeof now === 'function' ? now : () => Date.now();
  let saturated = false;
  let queueMax = 0;
  let lastQueueSize = -1;
  let lastChatQueuedAt = null;

  function observe(args) {
    const type = args[0];
    diagnostics.counter('net.outbound.total');

    if (type === 'ChatRoomChat') {
      diagnostics.counter('net.outbound.chat');
      const payload = args[1];
      const kind = payload && typeof payload === 'object' ? payload.Type : undefined;
      if (kind === 'Chat') {
        diagnostics.counter(CHAT_KIND_COUNTERS.Chat);
      } else if (kind === 'Whisper') {
        diagnostics.counter(CHAT_KIND_COUNTERS.Whisper);
      } else if (kind === 'Emote') {
        diagnostics.counter(CHAT_KIND_COUNTERS.Emote);
      }
      lastChatQueuedAt = clock();
      diagnostics.note('net.lastChatQueuedAt', lastChatQueuedAt);
    }

    const queue = readRateLimitQueue(win);
    if (!queue) return;

    const length = queue.length;
    if (length !== lastQueueSize) {
      lastQueueSize = length;
      diagnostics.note('net.queueSize', length);
    }
    if (length > queueMax) {
      queueMax = length;
      diagnostics.note('net.queueMax', queueMax);
    }

    if (length > 0) {
      // While an episode is already active no new diagnostic work is done for
      // this send, so the rate-limit constant is only read when an episode
      // starts (v1.5: avoids a repeated window/lexical lookup per held send).
      if (saturated) return;
      const limit = readRateLimit(win);
      if (limit === null) return;
      saturated = true;
      diagnostics.counter('net.rateLimitEpisodes');
      diagnostics.event(
        `Outgoing queue is holding ${length} message(s) after a send; the game rate limit (${limit} messages per window) is full.`
      );
      diagnostics.warn(
        `Outgoing message queue is holding ${length} message(s): the game rate limit (${limit} messages per window) is full. ` +
        'BCO leaves queueing to the game and does not resend messages.'
      );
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
      try {
        if (chatTracker && typeof chatTracker.trackSend === 'function') {
          chatTracker.trackSend(args);
        }
      } catch {
        // Echo observation must never affect the game or the base send.
      }
      return result;
    },

    getStats() {
      return { saturated, queueMax, lastChatQueuedAt };
    },
  };
}
