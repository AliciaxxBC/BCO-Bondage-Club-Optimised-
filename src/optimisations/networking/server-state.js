/**
 * Read-only access to Bondage Club's outgoing server send queue and rate limit.
 *
 * In the game, `ServerSendRateLimitQueue` is declared as a top-level `const` in
 * Scripts/Server.js. It is a global lexical binding, not a property of `window`.
 * `typeof` on an undeclared identifier is safe, so these helpers never throw and
 * prefer the lexical binding first, with the `window` property as a fallback
 * (useful for tests and wrapped pages).
 */

import { readServerSendQueue } from '../../shared/server-queue.js';

/**
 * Read the queue through the shared helper. No module-global queue reference
 * is kept here, so different windows and controller lifetimes cannot share or
 * observe stale state; the R135 lexical binding is resolved by the helper.
 *
 * @param {any} win
 * @returns {any[] | null}
 */
export function readRateLimitQueue(win) {
  return readServerSendQueue(win);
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
