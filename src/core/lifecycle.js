/**
 * Game readiness detection.
 *
 * BCO waits for the chat functions that every optimisation depends on. The
 * wait is event-driven with a bounded retry timer; it never polls forever and
 * cleans up every listener and timer on exit.
 */

/**
 * @param {Window | undefined | null} win
 * @returns {boolean}
 */
export function isGameReady(win) {
  try {
    return (
      !!win &&
      typeof win.ChatRoomAppendChat === 'function' &&
      typeof win.ChatRoomMessageDisplay === 'function'
    );
  } catch {
    return false;
  }
}

/**
 * Resolve true once the game chat functions exist, or false after the timeout.
 * Never rejects.
 *
 * @param {Window | undefined | null} win
 * @param {{ timeoutMs?: number, intervalMs?: number }} [options]
 * @returns {Promise<boolean>}
 */
export function waitForGame(win, { timeoutMs = 15000, intervalMs = 250 } = {}) {
  return new Promise((resolve) => {
    if (!win) {
      resolve(false);
      return;
    }

    let settled = false;
    let deadlineTimer = null;
    let retryTimer = null;

    const clearTimers = () => {
      if (deadlineTimer !== null) {
        try {
          win.clearTimeout(deadlineTimer);
        } catch {
          // Ignore cleanup problems.
        }
        deadlineTimer = null;
      }
      if (retryTimer !== null) {
        try {
          win.clearInterval(retryTimer);
        } catch {
          // Ignore cleanup problems.
        }
        retryTimer = null;
      }
    };

    const removeListeners = () => {
      try {
        win.removeEventListener('DOMContentLoaded', check);
      } catch {
        // Ignore cleanup problems.
      }
      try {
        win.removeEventListener('load', check);
      } catch {
        // Ignore cleanup problems.
      }
    };

    function finish(ready) {
      if (settled) return;
      settled = true;
      clearTimers();
      removeListeners();
      resolve(ready);
    }

    function check() {
      if (settled) return;
      if (isGameReady(win)) finish(true);
    }

    if (isGameReady(win)) {
      finish(true);
      return;
    }

    const timeout = Number.isFinite(timeoutMs) && timeoutMs >= 0 ? timeoutMs : 15000;
    const retryEvery = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : 250;

    try {
      win.addEventListener('DOMContentLoaded', check);
      win.addEventListener('load', check);
      retryTimer = win.setInterval(check, retryEvery);
      deadlineTimer = win.setTimeout(() => finish(isGameReady(win)), timeout);
    } catch {
      finish(isGameReady(win));
    }
  });
}
