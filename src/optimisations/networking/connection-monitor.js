/**
 * Connection lifecycle monitor.
 *
 * Observes ServerConnect, ServerDisconnect and ServerReconnecting after the
 * base game handled them. It never changes connection handling, never clears
 * or resends queued messages, and never adds network traffic. A disconnect
 * with queued outgoing messages or chat messages still awaiting a server echo
 * produces one concise warning with the counts. Nothing is resent or cleared.
 */
import { readRateLimitQueue } from './server-state.js';

/**
 * @param {{ win: any, diagnostics: any, chatTracker?: any }} deps
 */
export function createConnectionMonitor({ win, diagnostics, chatTracker = null }) {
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
  /** @type {boolean | null} */
  let connected = null;
  let disconnected = false;
  let inDisconnect = false;

  return {
    /** ServerConnect hook. @param {any[]} args @param {(args: any[]) => any} next */
    onConnect(args, next) {
      const result = next(args);
      try {
        if (counter !== null) counter('net.connects');
        if (disconnected) {
          if (counter !== null) counter('net.reconnects');
          if (event !== null) event('Connection restored after a disconnect.');
        }
        disconnected = false;
        connected = true;
        if (note !== null) note('net.connected', true);
      } catch {
        // Observation must never affect the game.
      }
      return result;
    },

    /** ServerDisconnect hook. @param {any[]} args @param {(args: any[]) => any} next */
    onDisconnect(args, next) {
      // R135 ForceDisconnect calls ServerDisconnect(data, true), whose base
      // closes the socket and can synchronously trigger the socket disconnect
      // handler -> ServerDisconnect() again. Delegate nested calls only so one
      // disconnect is counted and warned once.
      if (inDisconnect) return next(args);

      let reason = null;
      let close = false;
      try {
        if (Array.isArray(args)) {
          const rawReason = args[0];
          if (typeof rawReason === 'string' && rawReason.length > 0) reason = rawReason.slice(0, 200);
          close = args[1] === true;
        }
      } catch {
        reason = null;
        close = false;
      }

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

      let result;
      inDisconnect = true;
      try {
        result = next(args);
      } finally {
        inDisconnect = false;
      }

      try {
        disconnected = true;
        connected = false;
        if (note !== null) {
          note('net.connected', false);
          note('net.lastDisconnectClose', close);
          if (reason !== null) note('net.lastDisconnectReason', reason);
        }
        if (counter !== null) counter('net.disconnects');
        const hadQueued = queueKnown && pending > 0;
        let chatPending = 0;
        if (chatTracker && typeof chatTracker.countAtRisk === 'function') {
          try {
            chatPending = Number(chatTracker.countAtRisk()) || 0;
          } catch {
            chatPending = 0;
          }
        }
        if (hadQueued) {
          if (counter !== null) counter('net.disconnectQueued', pending);
        }
        if (hadQueued || chatPending > 0) {
          const eventParts = [];
          const warnParts = [];
          if (hadQueued) {
            eventParts.push(`${pending} outgoing message(s) still queued`);
            warnParts.push(`${pending} outgoing message(s) were still queued`);
          }
          if (chatPending > 0) {
            eventParts.push(`${chatPending} chat message(s) awaiting server confirmation`);
            warnParts.push(`${chatPending} chat message(s) were awaiting server confirmation`);
          }
          const reasonSuffix = reason !== null ? ` (reason: ${reason})` : '';
          if (event !== null) event(`Disconnected with ${eventParts.join(' and ')}${reasonSuffix}.`);
          if (warn !== null) {
            warn(
              `Connection lost while ${warnParts.join(' and ')}${reasonSuffix}. ` +
                'BCO does not resend them automatically.'
            );
          }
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
        if (counter !== null) counter('net.reconnectAttempts');
        if (event !== null) event('Socket reconnect attempt started.');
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
