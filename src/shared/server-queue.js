/**
 * Read-only access to Bondage Club's outgoing server send queue.
 *
 * In R135 `ServerSendRateLimitQueue` is a top-level `const` in
 * Scripts/Server.js, so it is a global lexical binding rather than a window
 * property. The window property is checked first (tests and wrapped pages),
 * then the safe `typeof` lookup. Never throws and never modifies the queue.
 */

/**
 * @param {any} win
 * @returns {any[] | null}
 */
export function readServerSendQueue(win) {
  try {
    if (win && Array.isArray(win.ServerSendRateLimitQueue)) {
      return win.ServerSendRateLimitQueue;
    }
  } catch {
    // Ignore cross-origin or exotic window objects.
  }
  try {
    if (typeof ServerSendRateLimitQueue !== 'undefined' && Array.isArray(ServerSendRateLimitQueue)) {
      return ServerSendRateLimitQueue;
    }
  } catch {
    // Ignore lookup errors.
  }
  return null;
}
