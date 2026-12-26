/**
 * Shared BCO identity and limits.
 *
 * This file is owned by the lead integrator. Modules may import it read-only.
 * `BCO_VERSION` must match package.json (scripts/build.mjs enforces this).
 */
export const BCO_VERSION = '1.0.0';
export const BCO_NAME = 'BCO';
export const BCO_FULL_NAME = 'Bondage Club Optimised';
export const BCO_REPOSITORY = 'https://github.com/AliciaxxBC/BCO-Bondage-Club-Optimised-';
export const BCO_RAW_BASE = 'https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main';
export const BCO_ARTIFACT_URL = `${BCO_RAW_BASE}/dist/bco.user.js`;

/**
 * Hard bounds used by optimisation modules. Keep every long-lived cache bounded.
 */
export const BCO_LIMITS = Object.freeze({
  /** Maximum number of dialogue/system messages kept as rendered DOM entries. */
  CHAT_ACTIVE_MESSAGES: 50,
  /** Maximum number of retired (detached) message entries kept for reply lookups. */
  CHAT_ARCHIVE_ENTRIES: 300,
  /** Maximum number of sent chat inputs kept by the game for PageUp/PageDown recall. */
  SENT_MESSAGE_HISTORY: 200,
  /** Maximum diagnostic events kept in the in-memory ring buffer. */
  DIAGNOSTIC_EVENTS: 50,
  /** Maximum distinct counter/state keys tracked by diagnostics. */
  DIAGNOSTIC_KEYS: 64,
});
