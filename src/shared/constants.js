/**
 * Shared BCO identity and limits.
 *
 * This file is owned by the lead integrator. Modules may import it read-only.
 * `BCO_VERSION` must match package.json (scripts/build.mjs enforces this).
 */
export const BCO_VERSION = '1.6.1';
export const BCO_NAME = 'BCO';
export const BCO_FULL_NAME = 'Bondage Club Optimised';
export const BCO_REPOSITORY = 'https://github.com/AliciaxxBC/BCO-Bondage-Club-Optimised-';
export const BCO_RAW_BASE = 'https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main';
export const BCO_ARTIFACT_URL = `${BCO_RAW_BASE}/dist/bco.user.js`;

/** Userscript description written into the metadata block by scripts/build.mjs. */
export const BCO_DESCRIPTION =
  'Makes Bondage Club faster and more stable in long sessions. Same game, same look, same features.';

/**
 * Canonical @match patterns for the official Bondage Club game pages (HTTPS
 * only). The launcher page is not matched. scripts/build.mjs writes these into
 * the userscript header; scripts/verify-dist.mjs checks the artifact against
 * this list and separately validates hosts against its own allow-list.
 */
export const BCO_MATCH_PATTERNS = Object.freeze([
  'https://bondageprojects.elementfx.com/R*/BondageClub/*',
  'https://www.bondageprojects.elementfx.com/R*/BondageClub/*',
  'https://bondageeurope.com/R*/BondageClub/*',
  'https://www.bondageeurope.com/R*/BondageClub/*',
  'https://bondage-europe.com/R*/BondageClub/*',
  'https://www.bondage-europe.com/R*/BondageClub/*',
  'https://bondage-asia.com/club/R*/*',
  'https://www.bondage-asia.com/club/R*/*',
]);

/**
 * Hard bounds used by optimisation modules. Keep every long-lived cache bounded.
 */
export const BCO_LIMITS = Object.freeze({
  /** Maximum number of dialogue/system messages kept as rendered DOM entries after a prune. */
  CHAT_ACTIVE_MESSAGES: 50,
  /**
   * Number of excess rendered messages that triggers one prune. Batching DOM
   * removals avoids an extra browser layout after every single chat message.
   * The rendered log therefore holds between CHAT_ACTIVE_MESSAGES and
   * CHAT_ACTIVE_MESSAGES + CHAT_PRUNE_BATCH_MESSAGES - 1 messages.
   */
  CHAT_PRUNE_BATCH_MESSAGES: 25,
  /** Maximum number of lightweight retired-message records kept for replies and search. */
  CHAT_ARCHIVE_ENTRIES: 300,
  /** Maximum number of results returned by BCO.searchChat. */
  CHAT_SEARCH_RESULTS: 50,
  /** How long a temporarily restored archived message stays in the chat log (ms). */
  CHAT_RESTORE_VISIBLE_MS: 6000,
  /** Maximum entries in the bounded fragmentText wrap cache. */
  RENDER_TEXT_CACHE_ENTRIES: 2048,
  /** Maximum entries in the bounded GetWrapTextSize result-font cache. */
  RENDER_WRAP_SIZE_CACHE_ENTRIES: 2048,
  /** Maximum outbound chat payloads tracked while waiting for a server echo. */
  NET_PENDING_CHAT_MAX: 32,
  /** Lazy expiry (ms) for emitted pending chat entries that still have no echo. */
  NET_PENDING_CHAT_TTL_MS: 30000,
  /** Maximum cached AssetGetAllAppearanceForCharacter result maps. */
  MENU_APPEARANCE_CACHE_ENTRIES: 16,
  /** Soft total budget (bytes) for BCO-managed warm caches (300 MiB headroom). */
  CACHE_BUDGET_BYTES: 300 * 1024 * 1024,
  /** Soft category budget (bytes): menu and inventory metadata. */
  CACHE_MENU_BUDGET_BYTES: 60 * 1024 * 1024,
  /** Soft category budget (bytes): appearance and asset lookup data. */
  CACHE_APPEARANCE_BUDGET_BYTES: 60 * 1024 * 1024,
  /** Soft category budget (bytes): text and layout preparation. */
  CACHE_TEXT_BUDGET_BYTES: 35 * 1024 * 1024,
  /** Soft category budget (bytes): selectively warmed image resources. */
  CACHE_IMAGE_BUDGET_BYTES: 110 * 1024 * 1024,
  /** Soft category budget (bytes): predictive preparation. */
  CACHE_WARMUP_BUDGET_BYTES: 35 * 1024 * 1024,
  /** Under budget pressure, evict down to this fraction of the total budget. */
  CACHE_EVICT_TARGET_RATIO: 0.9,
  /** Maximum preview image URLs tracked for warming per session. */
  IMAGE_WARM_MAX_ENTRIES: 256,
  /** Maximum preview image URLs queued for warming. */
  IMAGE_WARM_MAX_PENDING: 64,
  /** Maximum preview image URLs selected from one DialogInventoryBuild (3 pages of 9). */
  IMAGE_WARM_MAX_PER_BUILD: 27,
  /** Cap (bytes) for estimated decoded bytes of tracked warmed images. */
  IMAGE_WARM_MAX_ESTIMATED_BYTES: 110 * 1024 * 1024,
  /** Defensive maximum accepted length of a preview URL passed to warming. */
  IMAGE_WARM_MAX_URL_LENGTH: 1024,
  /** Defensive maximum length of a constructed preview URL accepted by selection. */
  IMAGE_WARM_MAX_PREVIEW_URL_LENGTH: 512,
  /** requestIdleCallback timeout (ms) for one image warming step. */
  IMAGE_WARM_IDLE_TIMEOUT_MS: 2000,
  /** Soft target (ms) of main-thread work per warm-up idle slice. */
  WARMUP_TASK_BUDGET_MS: 4,
  /** Minimum remaining idle time (ms) before a warm-up slice may start. */
  WARMUP_IDLE_MIN_REMAINING_MS: 1,
  /** Maximum preview candidates inspected per selection slice (adaptive: 1..N). */
  WARMUP_SELECT_BATCH_ITEMS: 8,
  /** Quiet time (ms) after the last user input before warm-up may run. */
  WARMUP_INTERACTION_QUIET_MS: 750,
  /** Maximum age (ms) of the addon-hook compatibility cache before a lazy refresh. */
  ADDON_COMPAT_REFRESH_MS: 2000,
  /** Retry delay (ms) while a screen is loading. */
  IMAGE_WARM_BUSY_RETRY_MS: 750,
  /** Recheck delay (ms) while the previous warmed image is still decoding. */
  IMAGE_WARM_LOAD_RETRY_MS: 100,
  /** Maximum time (ms) to wait for one started image before starting the next. */
  IMAGE_WARM_AWAIT_TIMEOUT_MS: 8000,
  /** Initial delay (ms) before menu text prefetch when no game-load promise exists. */
  MENU_PRELOAD_START_DELAY_MS: 1000,
  /** requestIdleCallback timeout (ms) for one menu text prefetch step. */
  MENU_PRELOAD_IDLE_TIMEOUT_MS: 2000,
  /** Delay (ms) before retrying a busy menu text prefetch step. */
  MENU_PRELOAD_BUSY_RETRY_MS: 750,
  /** Maximum diagnostic events kept in the in-memory ring buffer. */
  DIAGNOSTIC_EVENTS: 50,
  /** Maximum distinct counter/state keys tracked by diagnostics. */
  DIAGNOSTIC_KEYS: 64,
});
