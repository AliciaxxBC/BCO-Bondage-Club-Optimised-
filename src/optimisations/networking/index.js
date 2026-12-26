/**
 * BCO networking diagnostics module.
 *
 * Purely observational: it wraps ServerSend and the connection lifecycle
 * callbacks at priority 0 to collect bounded counters and emit at most one
 * concise warning per rate-limit episode or disconnect with queued messages.
 * It never changes the game's protocol, rate limits, queue, ordering, or
 * delivery behaviour.
 */
import { createSendMonitor } from './send-monitor.js';
import { createConnectionMonitor } from './connection-monitor.js';

export { createSendMonitor } from './send-monitor.js';
export { createConnectionMonitor } from './connection-monitor.js';
export { readRateLimit, readRateLimitQueue } from './server-state.js';

export function createNetworkingModule() {
  /** @type {{ sendMonitor: ReturnType<typeof createSendMonitor>, connectionMonitor: ReturnType<typeof createConnectionMonitor> } | null} */
  let runtime = null;

  return {
    id: 'networking',

    /**
     * @param {any} ctx
     */
    init(ctx) {
      try {
        const now = typeof ctx.now === 'function' ? ctx.now : () => Date.now();
        const sendMonitor = createSendMonitor({ win: ctx.win, diagnostics: ctx.diagnostics, now });
        const connectionMonitor = createConnectionMonitor({ win: ctx.win, diagnostics: ctx.diagnostics });
        runtime = { sendMonitor, connectionMonitor };

        // Observation-only hooks at neutral priority. Missing targets are
        // skipped by ctx.hook with a concise diagnostic.
        ctx.hook('ServerSend', 0, sendMonitor.hook);
        ctx.hook('ServerConnect', 0, connectionMonitor.onConnect);
        ctx.hook('ServerDisconnect', 0, connectionMonitor.onDisconnect);
        ctx.hook('ServerReconnecting', 0, connectionMonitor.onReconnecting);
      } catch (err) {
        try {
          ctx.diagnostics.error('Networking diagnostics module could not initialise.', err);
        } catch {
          // Never throw from init.
        }
      }
    },

    getStats() {
      if (!runtime) {
        return { saturated: false, connected: null, lastChatQueuedAt: null };
      }
      try {
        const send = runtime.sendMonitor.getStats();
        const connection = runtime.connectionMonitor.getStats();
        return {
          saturated: !!send.saturated,
          connected: connection.connected,
          lastChatQueuedAt: send.lastChatQueuedAt,
        };
      } catch {
        return null;
      }
    },
  };
}

export const networkingModule = createNetworkingModule();
export const networkingModules = [networkingModule];
