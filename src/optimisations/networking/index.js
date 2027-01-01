/**
 * BCO networking diagnostics module.
 *
 * Purely observational: it wraps ServerSend and the connection lifecycle
 * callbacks at priority 0 to collect bounded counters and emit at most one
 * concise warning per rate-limit episode or disconnect with queued messages.
 * It also hooks ChatRoomMessage read-only to match the game's own server echo
 * for recent outbound chat messages (bounded pending list) and expose whether
 * an echo was seen. Emitted pending entries lazily expire after
 * `BCO_LIMITS.NET_PENDING_CHAT_TTL_MS` on the next observation (no timer);
 * entries without a MsgId expire after that window only when the readable game
 * send queue no longer holds the payload, and an unreadable queue keeps them. It
 * never changes the game's protocol, rate limits, queue, ordering, or delivery
 * behaviour, and it never sends or resends anything.
 *
 * "Random voids" are not fixed: BCO only makes rate-limit backpressure,
 * disconnects with unfinished messages and missing echoes visible. Chat has
 * no client acknowledgement, so no exactly-once delivery claim is made.
 */
import { createSendMonitor } from './send-monitor.js';
import { createConnectionMonitor } from './connection-monitor.js';
import { createChatEchoTracker } from './echo-monitor.js';

export { createSendMonitor } from './send-monitor.js';
export { createConnectionMonitor } from './connection-monitor.js';
export { createChatEchoTracker } from './echo-monitor.js';
export { readRateLimit, readRateLimitQueue } from './server-state.js';

export function createNetworkingModule() {
  /**
   * @type {{
   *   sendMonitor: ReturnType<typeof createSendMonitor>,
   *   connectionMonitor: ReturnType<typeof createConnectionMonitor>,
   *   chatTracker: ReturnType<typeof createChatEchoTracker>,
   * } | null}
   */
  let runtime = null;

  return {
    id: 'networking',

    /**
     * @param {any} ctx
     */
    init(ctx) {
      try {
        const now = typeof ctx.now === 'function' ? ctx.now : () => Date.now();
        const chatTracker = createChatEchoTracker({ win: ctx.win, diagnostics: ctx.diagnostics, now });
        const sendMonitor = createSendMonitor({ win: ctx.win, diagnostics: ctx.diagnostics, now, chatTracker });
        const connectionMonitor = createConnectionMonitor({ win: ctx.win, diagnostics: ctx.diagnostics, chatTracker });
        runtime = { sendMonitor, connectionMonitor, chatTracker };

        // Observation-only hooks at neutral priority. Missing targets are
        // skipped by ctx.hook with a concise diagnostic.
        ctx.hook('ServerSend', 0, sendMonitor.hook);
        ctx.hook('ServerConnect', 0, connectionMonitor.onConnect);
        ctx.hook('ServerDisconnect', 0, connectionMonitor.onDisconnect);
        ctx.hook('ServerReconnecting', 0, connectionMonitor.onReconnecting);

        // Echo confirmation tracking needs the incoming message stream. If
        // this optional target is not available, disable pending tracking so
        // no false "unconfirmed" counts can appear.
        let echoTracked = false;
        try {
          echoTracked = ctx.hook('ChatRoomMessage', 0, chatTracker.onChatRoomMessageHook) === true;
        } catch {
          echoTracked = false;
        }
        chatTracker.setTrackingEnabled(echoTracked);
      } catch (err) {
        try {
          if (runtime && runtime.chatTracker) runtime.chatTracker.dispose();
        } catch {
          // Ignore partial cleanup problems.
        }
        runtime = null;
        try {
          ctx.diagnostics.error('Networking diagnostics module could not initialise.', err);
        } catch {
          // Never throw from init.
        }
      }
    },

    /** Release pending payload references when BCO is disposed. */
    dispose() {
      if (runtime && runtime.chatTracker) {
        try {
          runtime.chatTracker.dispose();
        } catch {
          // Disposal must never throw.
        }
      }
    },

    getStats() {
      if (!runtime) {
        return {
          saturated: false,
          connected: null,
          lastChatQueuedAt: null,
          chatPending: 0,
          echoTracking: false,
        };
      }
      try {
        const send = runtime.sendMonitor.getStats();
        const connection = runtime.connectionMonitor.getStats();
        const echo = runtime.chatTracker.getStats();
        return {
          saturated: !!send.saturated,
          connected: connection.connected,
          lastChatQueuedAt: send.lastChatQueuedAt,
          chatPending: echo.pending,
          echoTracking: echo.tracking,
        };
      } catch {
        return null;
      }
    },
  };
}

export const networkingModule = createNetworkingModule();
export const networkingModules = [networkingModule];
