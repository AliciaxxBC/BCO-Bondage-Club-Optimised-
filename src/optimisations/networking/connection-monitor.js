/**
 * Connection lifecycle monitor.
 *
 * Observes ServerConnect, ServerDisconnect and ServerReconnecting after the
 * base game handled them. It never changes connection handling, never clears
 * or resends queued messages, and never adds network traffic. A disconnect
 * with queued outgoing messages produces one concise warning with the count.
 */
import { readRateLimitQueue } from './server-state.js';

/**
 * @param {{ win: any, diagnostics: any }} deps
 */
export function createConnectionMonitor({ win, diagnostics }) {
  /** @type {boolean | null} */
  let connected = null;
  let disconnected = false;

  return {
    /** ServerConnect hook. @param {any[]} args @param {(args: any[]) => any} next */
    onConnect(args, next) {
      const result = next(args);
      try {
        diagnostics.counter('net.connects');
        if (disconnected) {
          diagnostics.counter('net.reconnects');
          diagnostics.event('Connection restored after a disconnect.');
        }
        disconnected = false;
        connected = true;
        diagnostics.note('net.connected', true);
      } catch {
        // Observation must never affect the game.
      }
      return result;
    },

    /** ServerDisconnect hook. @param {any[]} args @param {(args: any[]) => any} next */
    onDisconnect(args, next) {
      let pending = 0;
      let queueKnown = false;
      try {
        const queue = readRateLimitQueue(win);
        if (queue) {
          pending = queue.length;
          queueKnown = true;
        }
      } catch {
        // Ignore queue lookup errors; base disconnect still runs.
      }

      const result = next(args);

      try {
        disconnected = true;
        connected = false;
        diagnostics.note('net.connected', false);
        diagnostics.counter('net.disconnects');
        if (queueKnown && pending > 0) {
          diagnostics.counter('net.disconnectQueued', pending);
          diagnostics.event(`Disconnected with ${pending} outgoing message(s) still queued.`);
          diagnostics.warn(
            `Connection lost while ${pending} outgoing message(s) were still queued. ` +
            'BCO does not resend them automatically.'
          );
        }
      } catch {
        // Observation must never affect the game.
      }
      return result;
    },

    /** ServerReconnecting hook. @param {any[]} args @param {(args: any[]) => any} next */
    onReconnecting(args, next) {
      const result = next(args);
      try {
        diagnostics.counter('net.reconnectAttempts');
        diagnostics.event('Socket reconnect attempt started.');
      } catch {
        // Observation must never affect the game.
      }
      return result;
    },

    getStats() {
      return { connected, disconnected };
    },
  };
}
