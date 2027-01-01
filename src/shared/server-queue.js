/**
 * Read-only access to Bondage Club's outgoing server send queue.
 *
 * In R135 `ServerSendRateLimitQueue` is a top-level `const` in
 * Scripts/Server.js, so it is a global lexical binding rather than a window
 * property. The lexical binding is preferred because it is the game's real
 * queue; the window property is a fallback for tests and wrapped pages. Never
 * throws and never modifies the queue.
 */

/**
 * @param {any} win
 * @returns {any[] | null}
 */
export function readServerSendQueue(win) {
  try {
    if (typeof ServerSendRateLimitQueue !== 'undefined' && Array.isArray(ServerSendRateLimitQueue)) {
      return ServerSendRateLimitQueue;
    }
  } catch {
    // Ignore lookup errors.
  }
  try {
    if (win && Array.isArray(win.ServerSendRateLimitQueue)) {
      return win.ServerSendRateLimitQueue;
    }
  } catch {
    // Ignore cross-origin or exotic window objects.
  }
  return null;
}
