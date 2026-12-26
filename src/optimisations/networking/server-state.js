/**
 * Read-only access to Bondage Club's outgoing server send queue and rate limit.
 *
 * In the game, `ServerSendRateLimitQueue` is declared as a top-level `const` in
 * Scripts/Server.js. It is a global lexical binding, not a property of `window`.
 * `typeof` on an undeclared identifier is safe, so these helpers never throw and
 * prefer the `window` property first (useful for tests and wrapped pages).
 */

/** @param {any} win @returns {any[] | null} */
export function readRateLimitQueue(win) {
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

/** @param {any} win @returns {number | null} */
export function readRateLimit(win) {
  try {
    const value = win ? win.ServerSendRateLimit : undefined;
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return value;
    }
  } catch {
    // Ignore lookup errors.
  }
  try {
    if (typeof ServerSendRateLimit !== 'undefined') {
      const value = ServerSendRateLimit;
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        return value;
      }
    }
  } catch {
    // Ignore lookup errors.
  }
  return null;
}
