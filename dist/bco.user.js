// ==UserScript==
// @name         BCO - Bondage Club Optimised
// @namespace    https://github.com/AliciaxxBC/BCO-Bondage-Club-Optimised-
// @version      1.5.0
// @description  Makes Bondage Club faster and more stable in long sessions. Same game, same look, same features.
// @author       AliciaxxBC
// @homepageURL  https://github.com/AliciaxxBC/BCO-Bondage-Club-Optimised-
// @supportURL   https://github.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/issues
// @match        https://bondageprojects.elementfx.com/R*/BondageClub/*
// @match        https://www.bondageprojects.elementfx.com/R*/BondageClub/*
// @match        https://bondageeurope.com/R*/BondageClub/*
// @match        https://www.bondageeurope.com/R*/BondageClub/*
// @match        https://bondage-europe.com/R*/BondageClub/*
// @match        https://www.bondage-europe.com/R*/BondageClub/*
// @match        https://bondage-asia.com/club/R*/*
// @match        https://www.bondage-asia.com/club/R*/*
// @run-at       document-end
// @grant        none
// @downloadURL  https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main/dist/bco.user.js
// @updateURL    https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main/dist/bco.user.js
// ==/UserScript==

// BCO - Bondage Club Optimised
// Built by scripts/build.mjs from src/entry/userscript.js. Do not edit dist/bco.user.js directly.
// Uses the official Bondage Club Mod SDK (window.bcModSdk) shipped with the game.
// License: MIT. Source: https://github.com/AliciaxxBC/BCO-Bondage-Club-Optimised-
(() => {
  // src/shared/constants.js
  var BCO_VERSION = "1.5.0";
  var BCO_NAME = "BCO";
  var BCO_FULL_NAME = "Bondage Club Optimised";
  var BCO_REPOSITORY = "https://github.com/AliciaxxBC/BCO-Bondage-Club-Optimised-";
  var BCO_RAW_BASE = "https://raw.githubusercontent.com/AliciaxxBC/BCO-Bondage-Club-Optimised-/main";
  var BCO_ARTIFACT_URL = `${BCO_RAW_BASE}/dist/bco.user.js`;
  var BCO_MATCH_PATTERNS = Object.freeze([
    "https://bondageprojects.elementfx.com/R*/BondageClub/*",
    "https://www.bondageprojects.elementfx.com/R*/BondageClub/*",
    "https://bondageeurope.com/R*/BondageClub/*",
    "https://www.bondageeurope.com/R*/BondageClub/*",
    "https://bondage-europe.com/R*/BondageClub/*",
    "https://www.bondage-europe.com/R*/BondageClub/*",
    "https://bondage-asia.com/club/R*/*",
    "https://www.bondage-asia.com/club/R*/*"
  ]);
  var BCO_LIMITS = Object.freeze({
    /** Maximum number of dialogue/system messages kept as rendered DOM entries. */
    CHAT_ACTIVE_MESSAGES: 50,
    /** Maximum number of lightweight retired-message records kept for replies and search. */
    CHAT_ARCHIVE_ENTRIES: 300,
    /** Maximum number of results returned by BCO.searchChat. */
    CHAT_SEARCH_RESULTS: 50,
    /** How long a temporarily restored archived message stays in the chat log (ms). */
    CHAT_RESTORE_VISIBLE_MS: 6e3,
    /** Maximum entries in the bounded fragmentText wrap cache. */
    RENDER_TEXT_CACHE_ENTRIES: 2048,
    /** Maximum entries in the bounded GetWrapTextSize result-font cache. */
    RENDER_WRAP_SIZE_CACHE_ENTRIES: 2048,
    /** Maximum outbound chat payloads tracked while waiting for a server echo. */
    NET_PENDING_CHAT_MAX: 32,
    /** Lazy expiry (ms) for emitted pending chat entries that still have no echo. */
    NET_PENDING_CHAT_TTL_MS: 3e4,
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
    IMAGE_WARM_IDLE_TIMEOUT_MS: 2e3,
    /** Soft target (ms) of main-thread work per warm-up idle slice. */
    WARMUP_TASK_BUDGET_MS: 4,
    /** Minimum remaining idle time (ms) before a warm-up slice may start. */
    WARMUP_IDLE_MIN_REMAINING_MS: 1,
    /** Maximum preview candidates inspected per selection slice (adaptive: 1..N). */
    WARMUP_SELECT_BATCH_ITEMS: 8,
    /** Quiet time (ms) after the last user input before warm-up may run. */
    WARMUP_INTERACTION_QUIET_MS: 750,
    /** Maximum age (ms) of the addon-hook compatibility cache before a lazy refresh. */
    ADDON_COMPAT_REFRESH_MS: 2e3,
    /** Retry delay (ms) while a screen is loading. */
    IMAGE_WARM_BUSY_RETRY_MS: 750,
    /** Recheck delay (ms) while the previous warmed image is still decoding. */
    IMAGE_WARM_LOAD_RETRY_MS: 100,
    /** Maximum time (ms) to wait for one started image before starting the next. */
    IMAGE_WARM_AWAIT_TIMEOUT_MS: 8e3,
    /** Initial delay (ms) before menu text prefetch when no game-load promise exists. */
    MENU_PRELOAD_START_DELAY_MS: 1e3,
    /** requestIdleCallback timeout (ms) for one menu text prefetch step. */
    MENU_PRELOAD_IDLE_TIMEOUT_MS: 2e3,
    /** Delay (ms) before retrying a busy menu text prefetch step. */
    MENU_PRELOAD_BUSY_RETRY_MS: 750,
    /** Maximum diagnostic events kept in the in-memory ring buffer. */
    DIAGNOSTIC_EVENTS: 50,
    /** Maximum distinct counter/state keys tracked by diagnostics. */
    DIAGNOSTIC_KEYS: 64
  });

  // src/core/sdk.js
  function getGameSdk(win) {
    try {
      const sdk = win && win.bcModSdk;
      if (!sdk || typeof sdk !== "object") return null;
      if (typeof sdk.registerMod !== "function") return null;
      if (sdk.apiVersion !== 1) return null;
      return sdk;
    } catch {
      return null;
    }
  }
  function registerBcoMod(sdk, info) {
    if (!sdk || typeof sdk.registerMod !== "function") {
      return { ok: false, reason: "sdk-unavailable" };
    }
    try {
      if (typeof sdk.getModsInfo === "function") {
        const mods = sdk.getModsInfo();
        if (Array.isArray(mods) && mods.some((mod) => mod && mod.name === info.name)) {
          return { ok: false, reason: "duplicate" };
        }
      }
      const modInfo = {
        name: info.name,
        fullName: info.fullName,
        version: info.version
      };
      if (typeof info.repository === "string" && info.repository.length > 0) {
        modInfo.repository = info.repository;
      }
      const api = sdk.registerMod(modInfo);
      if (!api || typeof api !== "object") {
        return { ok: false, reason: "sdk-error", error: new Error("Mod SDK returned no API object") };
      }
      return { ok: true, api };
    } catch (error) {
      return { ok: false, reason: "sdk-error", error };
    }
  }

  // src/core/diagnostics.js
  function createDiagnostics({
    logger = console,
    now = Date.now,
    maxEvents = BCO_LIMITS.DIAGNOSTIC_EVENTS,
    maxKeys = BCO_LIMITS.DIAGNOSTIC_KEYS
  } = {}) {
    const counters = /* @__PURE__ */ new Map();
    const state = /* @__PURE__ */ new Map();
    const events = [];
    const eventLimit = Math.max(1, Number.isFinite(maxEvents) ? Math.floor(maxEvents) : BCO_LIMITS.DIAGNOSTIC_EVENTS);
    const keyLimit = Math.max(1, Number.isFinite(maxKeys) ? Math.floor(maxKeys) : BCO_LIMITS.DIAGNOSTIC_KEYS);
    const prefix = "[BCO] ";
    const log = (method, ...args) => {
      try {
        const fn = logger && logger[method];
        if (typeof fn === "function") fn.call(logger, ...args);
      } catch {
      }
    };
    const readNow = () => {
      try {
        const value = Number(now());
        return Number.isFinite(value) ? value : 0;
      } catch {
        return 0;
      }
    };
    const pushEvent = (level, message) => {
      events.push({ time: readNow(), level, message: String(message) });
      if (events.length > eventLimit) {
        events.splice(0, events.length - eventLimit);
      }
    };
    const keyFor = (map, name) => {
      const key = String(name);
      if (map.has(key)) return key;
      if (map.size >= keyLimit) return null;
      return key;
    };
    return {
      /** @param {string} message */
      info(message) {
        log("info", prefix + String(message));
      },
      /** @param {string} message */
      warn(message) {
        const text = String(message);
        log("warn", prefix + text);
        pushEvent("warn", text);
      },
      /**
       * @param {string} message
       * @param {unknown} [error]
       */
      error(message, error) {
        const text = String(message);
        if (error === void 0) log("error", prefix + text);
        else log("error", prefix + text, error);
        pushEvent("error", text);
      },
      /** @param {string} message */
      event(message) {
        pushEvent("event", String(message));
      },
      /**
       * @param {string} name
       * @param {number} [delta]
       */
      counter(name, delta = 1) {
        const key = keyFor(counters, name);
        if (key === null) return;
        const step = Number.isFinite(delta) ? delta : 1;
        counters.set(key, (counters.get(key) || 0) + step);
      },
      /**
       * @param {string} name
       * @param {unknown} value
       */
      note(name, value) {
        const key = keyFor(state, name);
        if (key === null) return;
        state.set(key, value);
      },
      /**
       * Return a detached copy of all diagnostics data.
       *
       * @returns {{ counters: Record<string, number>, state: Record<string, unknown>, events: { time: number, level: string, message: string }[] }}
       */
      snapshot() {
        const stateCopy = {};
        for (const [key, value] of state) {
          stateCopy[key] = cloneValue(value);
        }
        return {
          counters: Object.fromEntries(counters),
          state: stateCopy,
          events: events.map((entry) => ({ ...entry }))
        };
      }
    };
  }
  function cloneValue(value) {
    if (value === null || typeof value !== "object") return value;
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return String(value);
    }
  }

  // src/core/hooks.js
  var HOOK_POLICIES = Object.freeze({
    ChatRoomAppendChat: Object.freeze({
      module: "chat-retention",
      purpose: "Retire or protect chat messages before the base append",
      dependencies: Object.freeze([])
    }),
    ChatRoomMessageGetById: Object.freeze({
      module: "chat-retention",
      purpose: "Resolve retained archived messages as lightweight elements after the base DOM lookup",
      dependencies: Object.freeze(["chat archive"])
    }),
    ChatRoomScrollToReplyID: Object.freeze({
      module: "chat-retention",
      purpose: "Restore a retained archived reply target before scrolling",
      dependencies: Object.freeze(["chat archive"])
    }),
    ChatRoomClearAllElements: Object.freeze({
      module: "chat-retention",
      purpose: "Clear archive state and any temporary restored reply node",
      dependencies: Object.freeze([])
    }),
    ChatRoomLeave: Object.freeze({
      module: "memory",
      purpose: "Release online characters and clear R135 memo caches when the room is gone",
      dependencies: Object.freeze(["ChatRoomData"])
    }),
    ChatRoomChatInputChangeHandler: Object.freeze({
      module: "rendering",
      purpose: "Coalesce chat input resize handling to one animation frame",
      dependencies: Object.freeze([])
    }),
    fragmentText: Object.freeze({
      module: "rendering-text",
      purpose: "Cache wrapped text line arrays keyed by font, text and width",
      dependencies: Object.freeze(["MainCanvas"])
    }),
    GetWrapTextSize: Object.freeze({
      module: "rendering-text",
      purpose: "Cache the resulting canvas font for wrapped text that fits a maximum line count",
      dependencies: Object.freeze(["MainCanvas", "fragmentText"])
    }),
    ServerSendQueueProcess: Object.freeze({
      module: "runtime",
      purpose: "Skip the base queue pump while the send queue is readable and empty",
      dependencies: Object.freeze(["ServerSendRateLimitQueue"])
    }),
    ServerSend: Object.freeze({
      module: "networking",
      purpose: "Observe outbound sends and add bounded pending chat echo entries",
      dependencies: Object.freeze([])
    }),
    ChatRoomMessage: Object.freeze({
      module: "networking",
      purpose: "Observe own message echoes to confirm pending chat entries",
      dependencies: Object.freeze(["networking echo tracker"])
    }),
    ServerConnect: Object.freeze({
      module: "networking",
      purpose: "Track connection state and reconnect observations",
      dependencies: Object.freeze([])
    }),
    ServerDisconnect: Object.freeze({
      module: "networking",
      purpose: "Count at-risk pending chat and warn once with queue/pending counts",
      dependencies: Object.freeze(["networking echo tracker"])
    }),
    ServerReconnecting: Object.freeze({
      module: "networking",
      purpose: "Count reconnect attempts without sending or altering traffic",
      dependencies: Object.freeze([])
    }),
    AssetGetAllAppearanceForCharacter: Object.freeze({
      module: "menu-cache",
      purpose: "Cache the grouped appearance asset map keyed by inventory, screen and chat-space state",
      dependencies: Object.freeze(["Character.Inventory", "CurrentModule", "CurrentScreen", "ChatSearchGetSpace", "ServerPlayerIsInChatRoom", "Asset"])
    }),
    DialogInventorySort: Object.freeze({
      module: "menu-cache",
      purpose: "Sort the inventory dialog with a reused ICU collator for string sort orders",
      dependencies: Object.freeze(["DialogInventory"])
    }),
    InventoryReplaceAppearance: Object.freeze({
      module: "menu-cache",
      purpose: "Skip redundant rebuilds of the shared InventoryAllow check character for identical valid input",
      dependencies: Object.freeze(["InventoryAllow helper character", "Asset"])
    }),
    DialogInventoryBuild: Object.freeze({
      module: "warmup",
      purpose: "Observe built inventory dialogs and queue bounded idle warming of likely preview images",
      dependencies: Object.freeze(["DialogInventory", "AssetGetPreviewPath", "DrawGetImage", "DrawImageCache"])
    })
  });
  function resolvePath(win, target) {
    if (!win || typeof target !== "string" || target.length === 0) {
      return { found: false, value: void 0 };
    }
    const parts = target.split(".");
    let context = win;
    for (const part of parts) {
      if (context === null || context === void 0 || part.length === 0) {
        return { found: false, value: void 0 };
      }
      try {
        context = context[part];
      } catch {
        return { found: false, value: void 0 };
      }
    }
    return { found: true, value: context };
  }
  function isFunctionPath(win, target) {
    return typeof resolvePath(win, target).value === "function";
  }
  function createHookManager({ win, api, diagnostics }) {
    const records = [];
    const skippedLogged = /* @__PURE__ */ new Set();
    const callRemover = (record) => {
      if (typeof record.remover !== "function") return;
      try {
        record.remover();
      } catch {
        diagnostics.event(`Hook removal failed for '${record.target}'.`);
      } finally {
        record.remover = null;
      }
    };
    function hook(target, priority, callback, moduleId = null) {
      if (typeof target !== "string" || target.length === 0 || typeof callback !== "function" || !Number.isFinite(priority)) {
        diagnostics.counter("hooks.invalid");
        return false;
      }
      if (!api || typeof api.hookFunction !== "function") {
        diagnostics.counter("hooks.failed");
        return false;
      }
      if (!isFunctionPath(win, target)) {
        diagnostics.counter("hooks.skipped");
        if (!skippedLogged.has(target)) {
          skippedLogged.add(target);
          diagnostics.info(`Optional hook skipped: ${target} is not available in this game version.`);
        }
        return false;
      }
      const existing = records.find((record2) => record2.target === target);
      if (existing) {
        diagnostics.counter("hooks.conflicts");
        diagnostics.event(
          `Hook conflict: '${target}' is already owned by '${existing.moduleId ?? "unknown"}'; '${moduleId ?? "unknown"}' was rejected.`
        );
        return false;
      }
      const policy = HOOK_POLICIES[target];
      if (policy && moduleId !== null && policy.module !== moduleId) {
        diagnostics.counter("hooks.conflicts");
        diagnostics.event(
          `Hook ownership mismatch: '${target}' belongs to '${policy.module}', not '${moduleId}'.`
        );
        return false;
      }
      const record = {
        owner: "BCO",
        target,
        priority,
        moduleId: moduleId ?? null,
        purpose: policy ? policy.purpose : "Unregistered hook target (no central policy entry)",
        dependencies: policy ? [...policy.dependencies] : [],
        remover: null,
        state: "active",
        failure: null
      };
      const wrapped = function bcoIsolatedHook(args, next) {
        if (record.state === "disabled") return next(args);
        let nextCalled = false;
        let nextResult;
        let baseErrorThrown = false;
        let baseError;
        const trackedNext = (nextArgs) => {
          nextCalled = true;
          try {
            nextResult = next(nextArgs);
            return nextResult;
          } catch (error) {
            baseErrorThrown = true;
            baseError = error;
            throw error;
          }
        };
        try {
          return callback.call(this, args, trackedNext);
        } catch (error) {
          if (baseErrorThrown) throw baseError;
          record.state = "disabled";
          record.failure = error && typeof error.message === "string" ? error.message : String(error);
          diagnostics.counter("hooks.errors");
          diagnostics.error(`Hook '${target}' failed and was disabled for this session.`, error);
          if (nextCalled) return nextResult;
          return next(args);
        }
      };
      try {
        const remover = api.hookFunction(target, priority, wrapped);
        record.remover = typeof remover === "function" ? remover : null;
        records.push(record);
        return true;
      } catch (error) {
        diagnostics.counter("hooks.failed");
        const detail = error && typeof error.message === "string" ? error.message : String(error);
        diagnostics.warn(`Could not register hook '${target}': ${detail}`);
        return false;
      }
    }
    function removeModule(moduleId) {
      if (moduleId === null || moduleId === void 0) return;
      for (let i = records.length - 1; i >= 0; i--) {
        const record = records[i];
        if (record.moduleId !== moduleId) continue;
        records.splice(i, 1);
        record.state = "removed";
        callRemover(record);
      }
    }
    function removeAll() {
      for (let i = records.length - 1; i >= 0; i--) {
        const record = records[i];
        records.splice(i, 1);
        record.state = "removed";
        callRemover(record);
      }
    }
    function describe() {
      return records.map((record) => ({
        owner: record.owner,
        module: record.moduleId,
        target: record.target,
        priority: record.priority,
        purpose: record.purpose,
        dependencies: [...record.dependencies],
        lifecycle: record.state,
        failure: record.failure,
        cleanup: record.remover ? "sdk-remover" : "none"
      }));
    }
    return {
      hook,
      removeModule,
      removeAll,
      describe,
      size: () => records.length
    };
  }

  // src/core/registry.js
  function createRegistry({
    win,
    api,
    diagnostics,
    hookManager,
    now,
    caches = null,
    compat = null
  }) {
    const clock = typeof now === "function" ? now : () => Date.now();
    const records = [];
    const ids = /* @__PURE__ */ new Set();
    const runCleanups = (record) => {
      while (record.cleanups.length > 0) {
        const cleanup = record.cleanups.pop();
        try {
          cleanup();
        } catch {
          diagnostics.event(`Cleanup failed for module '${record.id}'.`);
        }
      }
    };
    const createContext = (record) => ({
      win,
      api,
      caches,
      compat: compat ?? null,
      hook(target, priority, callback) {
        return hookManager.hook(target, priority, callback, record.id);
      },
      onDispose(fn) {
        if (typeof fn === "function") record.cleanups.push(fn);
      },
      diagnostics,
      now: clock
    });
    function register(module) {
      if (!module || typeof module !== "object" || typeof module.id !== "string" || module.id.length === 0 || typeof module.init !== "function") {
        diagnostics.warn("Skipped an invalid optimisation module.");
        return false;
      }
      if (ids.has(module.id)) {
        diagnostics.warn(`Skipped duplicate optimisation module '${module.id}'.`);
        return false;
      }
      ids.add(module.id);
      const record = {
        id: module.id,
        status: "pending",
        module,
        ctx: null,
        cleanups: []
      };
      record.ctx = createContext(record);
      records.push(record);
      return true;
    }
    function initAll() {
      for (const record of records) {
        if (record.status !== "pending") continue;
        try {
          record.module.init(record.ctx);
          record.status = "active";
        } catch (error) {
          record.status = "failed";
          diagnostics.counter("modules.failed");
          diagnostics.error(`Module '${record.id}' failed to initialise and was disabled.`, error);
          hookManager.removeModule(record.id);
          runCleanups(record);
        }
      }
      return list();
    }
    function disposeAll() {
      for (let i = records.length - 1; i >= 0; i--) {
        const record = records[i];
        if (record.status === "disposed") continue;
        try {
          if (typeof record.module.dispose === "function") record.module.dispose();
        } catch {
          diagnostics.event(`Dispose failed for module '${record.id}'.`);
        }
        runCleanups(record);
        hookManager.removeModule(record.id);
        record.status = "disposed";
      }
    }
    function getPublicApi() {
      const api2 = {};
      for (const record of records) {
        if (record.status !== "active") continue;
        const exposed = record.module.publicApi;
        if (!exposed || typeof exposed !== "object") continue;
        for (const [name, fn] of Object.entries(exposed)) {
          if (typeof fn !== "function") continue;
          if (Object.prototype.hasOwnProperty.call(api2, name)) {
            diagnostics.event(`Skipped duplicate public API '${name}'.`);
            continue;
          }
          api2[name] = fn;
        }
      }
      return api2;
    }
    function list() {
      return records.map((record) => {
        let stats = null;
        if (record.status !== "failed" && record.status !== "disposed" && typeof record.module.getStats === "function") {
          try {
            const value = record.module.getStats();
            stats = value && typeof value === "object" ? value : null;
          } catch {
            stats = null;
          }
        }
        return { id: record.id, status: record.status, stats };
      });
    }
    return {
      register,
      initAll,
      disposeAll,
      list,
      getPublicApi
    };
  }

  // src/shared/cache-manager.js
  var CACHE_CATEGORIES = Object.freeze({
    MENU: "menu",
    APPEARANCE: "appearance",
    TEXT: "text",
    IMAGES: "images",
    WARMUP: "warmup"
  });
  var CACHE_PRIORITIES = Object.freeze({
    SPECULATIVE: 1,
    NORMAL: 2,
    HOT: 3
  });
  var CATEGORY_ORDER = Object.freeze([
    CACHE_CATEGORIES.MENU,
    CACHE_CATEGORIES.APPEARANCE,
    CACHE_CATEGORIES.TEXT,
    CACHE_CATEGORIES.IMAGES,
    CACHE_CATEGORIES.WARMUP
  ]);
  var DEFAULT_CATEGORY_BUDGETS = Object.freeze({
    [CACHE_CATEGORIES.MENU]: BCO_LIMITS.CACHE_MENU_BUDGET_BYTES,
    [CACHE_CATEGORIES.APPEARANCE]: BCO_LIMITS.CACHE_APPEARANCE_BUDGET_BYTES,
    [CACHE_CATEGORIES.TEXT]: BCO_LIMITS.CACHE_TEXT_BUDGET_BYTES,
    [CACHE_CATEGORIES.IMAGES]: BCO_LIMITS.CACHE_IMAGE_BUDGET_BYTES,
    [CACHE_CATEGORIES.WARMUP]: BCO_LIMITS.CACHE_WARMUP_BUDGET_BYTES
  });
  var VALID_CATEGORIES = new Set(CATEGORY_ORDER);
  function normalizeBytes(value) {
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  }
  function normalizeCount(value) {
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  }
  function readBrowserMemory(win) {
    try {
      const target = win || (typeof globalThis !== "undefined" ? globalThis.window : null);
      if (!target || !target.performance) return null;
      const memory = target.performance.memory;
      if (!memory || typeof memory !== "object") return null;
      const { usedJSHeapSize, totalJSHeapSize, jsHeapSizeLimit } = memory;
      if (!Number.isFinite(usedJSHeapSize) || !Number.isFinite(totalJSHeapSize) || !Number.isFinite(jsHeapSizeLimit)) {
        return null;
      }
      return {
        source: "performance.memory",
        usedJSHeapSize,
        totalJSHeapSize,
        jsHeapSizeLimit
      };
    } catch {
      return null;
    }
  }
  function createCacheManager({
    budgetBytes = BCO_LIMITS.CACHE_BUDGET_BYTES,
    categoryBudgets = DEFAULT_CATEGORY_BUDGETS,
    evictTargetRatio = BCO_LIMITS.CACHE_EVICT_TARGET_RATIO,
    win = null,
    now = () => Date.now()
  } = {}) {
    const clock = typeof now === "function" ? now : () => Date.now();
    const totalBudget = normalizeBytes(budgetBytes) || BCO_LIMITS.CACHE_BUDGET_BYTES;
    const targetRatio = typeof evictTargetRatio === "number" && Number.isFinite(evictTargetRatio) ? Math.min(1, Math.max(0, evictTargetRatio)) : BCO_LIMITS.CACHE_EVICT_TARGET_RATIO;
    const budgets = {};
    for (const category of CATEGORY_ORDER) {
      let value = DEFAULT_CATEGORY_BUDGETS[category];
      if (categoryBudgets && typeof categoryBudgets === "object") {
        const custom = categoryBudgets[category];
        if (typeof custom === "number" && Number.isFinite(custom) && custom >= 0) {
          value = Math.floor(custom);
        }
      }
      budgets[category] = value;
    }
    const providers = [];
    let totalBytes = 0;
    let pressureEvents = 0;
    let evictions = 0;
    let roomClears = 0;
    let disposed = false;
    let enforcing = false;
    function readProviderStats(provider) {
      if (!provider.getStats) return null;
      try {
        const value = provider.getStats();
        return value && typeof value === "object" ? value : null;
      } catch {
        return null;
      }
    }
    function clearProvider(provider) {
      const previousBytes = provider.bytes;
      provider.bytes = 0;
      provider.entries = 0;
      totalBytes -= previousBytes;
      if (totalBytes < 0) totalBytes = 0;
      provider.clearedCount += 1;
      try {
        provider.clear();
      } catch {
      }
    }
    function trimProvider(provider, need) {
      if (!provider.trimTo) return false;
      const bytesBefore = provider.bytes;
      const target = Math.max(0, bytesBefore - Math.max(0, need));
      let callFailed = false;
      try {
        provider.trimTo(target);
      } catch {
        callFailed = true;
      }
      const stats = readProviderStats(provider);
      let newBytes = null;
      if (stats && typeof stats.bytes === "number" && Number.isFinite(stats.bytes)) {
        newBytes = normalizeBytes(stats.bytes);
      } else if (!callFailed) {
        newBytes = target;
      }
      if (newBytes === null || newBytes >= bytesBefore) return false;
      totalBytes += newBytes - provider.bytes;
      provider.bytes = newBytes;
      if (stats && typeof stats.entries === "number" && Number.isFinite(stats.entries)) {
        provider.entries = normalizeCount(stats.entries);
      }
      return true;
    }
    function enforce() {
      if (disposed || enforcing) return { evictedBytes: 0, evictedCaches: 0 };
      if (totalBytes <= totalBudget) return { evictedBytes: 0, evictedCaches: 0 };
      enforcing = true;
      let evictedBytes = 0;
      let evictedCaches = 0;
      try {
        const targetBudget = Math.max(0, Math.floor(totalBudget * targetRatio));
        const maxIterations = providers.length * 2 + 4;
        for (let i = 0; i < maxIterations && totalBytes > targetBudget; i++) {
          let candidate = null;
          for (const provider of providers) {
            if (!provider.active || provider.bytes <= 0) continue;
            if (candidate === null || provider.priority < candidate.priority || provider.priority === candidate.priority && (provider.lastUsed < candidate.lastUsed || provider.lastUsed === candidate.lastUsed && provider.bytes > candidate.bytes)) {
              candidate = provider;
            }
          }
          if (candidate === null) break;
          const before = totalBytes;
          const need = totalBytes - targetBudget;
          let reduced = false;
          if (candidate.trimTo) reduced = trimProvider(candidate, need);
          if (!reduced) clearProvider(candidate);
          if (totalBytes >= before) {
            clearProvider(candidate);
          }
          const removedBytes = Math.max(0, before - totalBytes);
          evictedBytes += removedBytes;
          evictedCaches += 1;
          evictions += 1;
          if (removedBytes > 0 || evictedCaches === 1) {
            if (i === 0) pressureEvents += 1;
          }
        }
      } finally {
        enforcing = false;
      }
      return { evictedBytes, evictedCaches };
    }
    function register(definition) {
      if (disposed) return null;
      if (!definition || typeof definition !== "object") return null;
      const id = definition.id;
      if (typeof id !== "string" || id.length === 0) return null;
      if (typeof definition.category !== "string" || !VALID_CATEGORIES.has(definition.category)) return null;
      if (typeof definition.clear !== "function") return null;
      if (providers.some((provider2) => provider2.active && provider2.id === id)) return null;
      let priority = CACHE_PRIORITIES.NORMAL;
      if (typeof definition.priority === "number" && Number.isFinite(definition.priority)) {
        priority = Math.min(
          CACHE_PRIORITIES.HOT,
          Math.max(CACHE_PRIORITIES.SPECULATIVE, Math.trunc(definition.priority))
        );
      }
      const scope = definition.scope === "room" ? "room" : "session";
      const provider = {
        id,
        category: definition.category,
        priority,
        scope,
        getStats: typeof definition.getStats === "function" ? definition.getStats : null,
        trimTo: typeof definition.trimTo === "function" ? definition.trimTo : null,
        clear: definition.clear,
        bytes: 0,
        entries: 0,
        lastUsed: clock(),
        clearedCount: 0,
        active: true
      };
      const seeded = readProviderStats(provider);
      if (seeded) {
        if (typeof seeded.bytes === "number") provider.bytes = normalizeBytes(seeded.bytes);
        if (typeof seeded.entries === "number") provider.entries = normalizeCount(seeded.entries);
      }
      providers.push(provider);
      totalBytes += provider.bytes;
      if (totalBytes > totalBudget) enforce();
      const handle = {
        id,
        report(bytes, entries) {
          if (!provider.active || disposed) return;
          const nextBytes = normalizeBytes(bytes);
          totalBytes += nextBytes - provider.bytes;
          if (totalBytes < 0) totalBytes = 0;
          provider.bytes = nextBytes;
          if (entries !== void 0) provider.entries = normalizeCount(entries);
          provider.lastUsed = clock();
          if (totalBytes > totalBudget) enforce();
        },
        unregister() {
          if (!provider.active) return;
          provider.active = false;
          const removedBytes = provider.bytes;
          provider.bytes = 0;
          provider.entries = 0;
          const index = providers.indexOf(provider);
          if (index >= 0) {
            totalBytes -= removedBytes;
            providers.splice(index, 1);
          }
          if (totalBytes < 0) totalBytes = 0;
        }
      };
      return handle;
    }
    function clearCategory(category) {
      if (disposed || !VALID_CATEGORIES.has(category)) return;
      for (const provider of providers) {
        if (provider.active && provider.category === category) clearProvider(provider);
      }
    }
    function clearRoomScoped() {
      if (disposed) return;
      let cleared = 0;
      for (const provider of providers) {
        if (!provider.active || provider.scope !== "room") continue;
        if (provider.bytes === 0 && provider.entries === 0) continue;
        clearProvider(provider);
        cleared += 1;
      }
      if (cleared > 0) roomClears += 1;
    }
    function clearAll() {
      if (disposed) return;
      for (const provider of providers) {
        if (provider.active) clearProvider(provider);
      }
    }
    function snapshot() {
      const categories = CATEGORY_ORDER.map((category) => {
        const caches = [];
        let bytes = 0;
        for (const provider of providers) {
          if (!provider.active || provider.category !== category) continue;
          const stats = readProviderStats(provider);
          bytes += provider.bytes;
          caches.push({
            id: provider.id,
            category: provider.category,
            priority: provider.priority,
            scope: provider.scope,
            bytes: provider.bytes,
            entries: provider.entries,
            hits: stats && Number.isFinite(stats.hits) ? stats.hits : 0,
            misses: stats && Number.isFinite(stats.misses) ? stats.misses : 0,
            evictions: stats && Number.isFinite(stats.evictions) ? stats.evictions : 0,
            lastUsed: provider.lastUsed,
            cleared: provider.clearedCount
          });
        }
        return {
          id: category,
          budgetBytes: budgets[category],
          bytes,
          caches
        };
      });
      return {
        budgetBytes: totalBudget,
        totalBytes: categories.reduce((sum, category) => sum + category.bytes, 0),
        pressureEvents,
        evictions,
        roomClears,
        categories,
        browserMemory: readBrowserMemory(win)
      };
    }
    function dispose() {
      if (disposed) return;
      clearAll();
      for (const provider of providers) {
        provider.active = false;
      }
      providers.length = 0;
      totalBytes = 0;
      disposed = true;
    }
    return {
      register,
      enforce,
      clearCategory,
      clearRoomScoped,
      clearAll,
      snapshot,
      getBytes: () => totalBytes,
      getBudgetBytes: () => totalBudget,
      size: () => providers.length,
      dispose
    };
  }

  // src/shared/addon-compat.js
  var ADDON_COMPAT_SELF_NAME = BCO_NAME;
  function targetIsExclusive(compat, target) {
    if (compat === null || compat === void 0) return true;
    try {
      if (typeof compat.isTargetExclusive !== "function") return false;
      return compat.isTargetExclusive(target) === true;
    } catch {
      return false;
    }
  }
  function normalizeRefreshMs(value) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      return Math.floor(value);
    }
    return BCO_LIMITS.ADDON_COMPAT_REFRESH_MS;
  }
  function readClock(clock) {
    try {
      const value = Number(clock());
      return Number.isFinite(value) ? value : null;
    } catch {
      return null;
    }
  }
  function createAddonCompatGate({
    win = null,
    now = () => Date.now(),
    refreshMs = BCO_LIMITS.ADDON_COMPAT_REFRESH_MS,
    selfName = ADDON_COMPAT_SELF_NAME
  } = {}) {
    const interval = normalizeRefreshMs(refreshMs);
    const self = typeof selfName === "string" && selfName.length > 0 ? selfName : ADDON_COMPAT_SELF_NAME;
    const clock = typeof now === "function" ? now : () => Date.now();
    const externalTargets = /* @__PURE__ */ new Set();
    let available = false;
    let lastCheckedAt = null;
    let disposed = false;
    function readPatchingInfo() {
      try {
        if (!win) return null;
        const sdk = win.bcModSdk;
        if (!sdk || typeof sdk !== "object" || typeof sdk.getPatchingInfo !== "function") return null;
        const info = sdk.getPatchingInfo();
        return info && typeof info === "object" ? info : null;
      } catch {
        return null;
      }
    }
    function collectEntries(info) {
      const entries = [];
      try {
        if (typeof info.forEach === "function") {
          info.forEach((entry, key) => {
            entries.push([key, entry]);
          });
          return entries;
        }
        if (typeof info[Symbol.iterator] === "function") {
          for (const pair of info) {
            if (!Array.isArray(pair) || pair.length < 2) return null;
            entries.push([pair[0], pair[1]]);
          }
          return entries;
        }
      } catch {
        return null;
      }
      return null;
    }
    function hasExternalName(names) {
      for (let i = 0; i < names.length; i++) {
        const name = names[i];
        if (typeof name !== "string" || name !== self) return true;
      }
      return false;
    }
    function readFromSdk(checkedAt) {
      externalTargets.clear();
      available = false;
      lastCheckedAt = checkedAt;
      const info = readPatchingInfo();
      if (info === null) return;
      const entries = collectEntries(info);
      if (entries === null) return;
      const nextExternal = /* @__PURE__ */ new Set();
      for (let i = 0; i < entries.length; i++) {
        const key = entries[i][0];
        const entry = entries[i][1];
        let target = typeof key === "string" && key.length > 0 ? key : null;
        if (target === null && entry && typeof entry === "object" && typeof entry.name === "string") {
          target = entry.name.length > 0 ? entry.name : null;
        }
        if (target === null) continue;
        if (!entry || typeof entry !== "object") {
          nextExternal.add(target);
          continue;
        }
        const hooked = Array.isArray(entry.hookedByMods) ? entry.hookedByMods : null;
        const patched = Array.isArray(entry.patchedByMods) ? entry.patchedByMods : null;
        if (hooked === null || patched === null) {
          nextExternal.add(target);
          continue;
        }
        if (hasExternalName(hooked) || hasExternalName(patched)) {
          nextExternal.add(target);
        }
      }
      for (const target of nextExternal) externalTargets.add(target);
      available = true;
    }
    function ensureCurrent() {
      if (disposed) return;
      const current = readClock(clock);
      if (lastCheckedAt === null) {
        readFromSdk(current);
        return;
      }
      if (current === null || current < lastCheckedAt || current - lastCheckedAt >= interval) {
        readFromSdk(current);
      }
    }
    return {
      /**
       * True only when the SDK metadata is available and reports no external
       * hook or patch for this target. Unavailable or malformed metadata returns
       * false so BCO keeps the normal hook chain.
       *
       * @param {unknown} target
       * @returns {boolean}
       */
      isTargetExclusive(target) {
        if (disposed || typeof target !== "string" || target.length === 0) return false;
        ensureCurrent();
        if (!available) return false;
        return !externalTargets.has(target);
      },
      /**
       * True when the target has external hooks or patches, or when that cannot
       * be ruled out (SDK metadata unavailable or gate disposed).
       *
       * @param {unknown} target
       * @returns {boolean}
       */
      hasExternalHooks(target) {
        if (typeof target !== "string" || target.length === 0 || disposed) return true;
        ensureCurrent();
        if (!available) return true;
        return externalTargets.has(target);
      },
      /** Force an immediate metadata read (even inside the refresh interval). */
      refresh() {
        if (disposed) return;
        readFromSdk(readClock(clock));
      },
      /**
       * Detached diagnostics snapshot. Reads fresh metadata when due so the
       * snapshot reflects the current SDK state.
       *
       * @returns {{ available: boolean, checkedAt: number | null, externalTargets: string[] }}
       */
      snapshot() {
        if (disposed) {
          return { available: false, checkedAt: null, externalTargets: [] };
        }
        ensureCurrent();
        return {
          available,
          checkedAt: lastCheckedAt,
          externalTargets: Array.from(externalTargets).sort()
        };
      },
      /** Release cached metadata. Later calls stay conservative. Idempotent. */
      dispose() {
        if (disposed) return;
        disposed = true;
        externalTargets.clear();
        available = false;
        lastCheckedAt = null;
      }
    };
  }

  // src/core/lifecycle.js
  function isGameReady(win) {
    try {
      return !!win && typeof win.ChatRoomAppendChat === "function" && typeof win.ChatRoomMessageDisplay === "function";
    } catch {
      return false;
    }
  }
  function waitForGame(win, { timeoutMs = 15e3, intervalMs = 250 } = {}) {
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
          }
          deadlineTimer = null;
        }
        if (retryTimer !== null) {
          try {
            win.clearInterval(retryTimer);
          } catch {
          }
          retryTimer = null;
        }
      };
      const removeListeners = () => {
        try {
          win.removeEventListener("DOMContentLoaded", check);
        } catch {
        }
        try {
          win.removeEventListener("load", check);
        } catch {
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
      const timeout = Number.isFinite(timeoutMs) && timeoutMs >= 0 ? timeoutMs : 15e3;
      const retryEvery = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : 250;
      try {
        win.addEventListener("DOMContentLoaded", check);
        win.addEventListener("load", check);
        retryTimer = win.setInterval(check, retryEvery);
        deadlineTimer = win.setTimeout(() => finish(isGameReady(win)), timeout);
      } catch {
        finish(isGameReady(win));
      }
    });
  }

  // src/core/bootstrap.js
  async function startBco(options = {}) {
    let win;
    try {
      if (options && Object.prototype.hasOwnProperty.call(options, "win") && options.win !== void 0) {
        win = options.win;
      } else {
        win = typeof window !== "undefined" ? window : void 0;
      }
    } catch {
      win = void 0;
    }
    const logger = options && options.logger && typeof options.logger === "object" ? options.logger : console;
    const now = options && typeof options.now === "function" ? options.now : Date.now;
    const modules2 = options && Array.isArray(options.modules) ? options.modules : [];
    const readyTimeoutMs = options && options.readyTimeoutMs !== void 0 ? options.readyTimeoutMs : 15e3;
    const readyIntervalMs = options && options.readyIntervalMs !== void 0 ? options.readyIntervalMs : 250;
    const diagnostics = createDiagnostics({ logger, now });
    let publicApiMethods = {};
    let compat = null;
    const RESERVED_PUBLIC_NAMES = /* @__PURE__ */ new Set(["version", "status", "dispose", "getDiagnostics"]);
    const collectPublicApi = (candidate) => {
      const result = {};
      if (!candidate || typeof candidate !== "object") return result;
      for (const [name, value] of Object.entries(candidate)) {
        if (typeof value !== "function" || RESERVED_PUBLIC_NAMES.has(name) || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) {
          diagnostics.event(`Skipped public API name '${name}'.`);
          continue;
        }
        result[name] = value;
      }
      return result;
    };
    const exposePublic = (status, controller) => {
      try {
        if (win && win.BCO !== void 0 && win.BCO !== null) {
          diagnostics.warn("A global BCO name already exists; keeping the existing value.");
          return;
        }
        if (!win) return;
        win.BCO = Object.freeze({
          version: BCO_VERSION,
          // Live status of the controller (for example 'disposed' after dispose()).
          get status() {
            return typeof controller.getStatus === "function" ? controller.getStatus() : status;
          },
          dispose: () => controller.dispose(),
          getDiagnostics: () => controller.getDiagnostics(),
          ...publicApiMethods
        });
      } catch {
        diagnostics.event("Could not expose the BCO diagnostics handle.");
      }
    };
    const standaloneController = (status) => ({
      status,
      getStatus() {
        return status;
      },
      dispose() {
      },
      getDiagnostics() {
        return {
          version: BCO_VERSION,
          status,
          modules: [],
          caches: null,
          compat: null,
          diagnostics: diagnostics.snapshot()
        };
      }
    });
    try {
      if (!win) {
        diagnostics.warn("No game window found. BCO did not start.");
        return null;
      }
      if (win.__BCO_LOADED__ === true) {
        diagnostics.warn("Already loaded in this page; skipping duplicate initialisation.");
        return null;
      }
      const sdk = getGameSdk(win);
      if (!sdk) {
        diagnostics.warn("Mod SDK (window.bcModSdk) not found. BCO did not start.");
        const controller = standaloneController("skipped");
        exposePublic("skipped", controller);
        return controller;
      }
      let ready = false;
      try {
        ready = await waitForGame(win, { timeoutMs: readyTimeoutMs, intervalMs: readyIntervalMs });
      } catch {
        ready = false;
      }
      diagnostics.note("game.ready", ready);
      const registration = registerBcoMod(sdk, {
        name: BCO_NAME,
        fullName: BCO_FULL_NAME,
        version: BCO_VERSION,
        repository: BCO_REPOSITORY
      });
      if (!registration.ok) {
        if (registration.reason === "duplicate") {
          diagnostics.warn("BCO is already registered with the Mod SDK; skipping duplicate initialisation.");
          return null;
        }
        diagnostics.error("Mod SDK registration failed. BCO did not start.", registration.error);
        const controller = standaloneController("failed");
        exposePublic("failed", controller);
        return controller;
      }
      const api = registration.api;
      const cacheManager = createCacheManager({ win, now });
      compat = createAddonCompatGate({ win, now });
      const hookManager = createHookManager({ win, api, diagnostics });
      const registry = createRegistry({
        win,
        api,
        diagnostics,
        hookManager,
        now,
        caches: cacheManager,
        compat
      });
      for (const module of modules2) {
        try {
          registry.register(module);
        } catch {
          diagnostics.event("Module registration failed for an invalid module entry.");
        }
      }
      const moduleList = registry.initAll();
      publicApiMethods = collectPublicApi(
        typeof registry.getPublicApi === "function" ? registry.getPublicApi() : {}
      );
      win.__BCO_LOADED__ = true;
      let disposed = false;
      const activeController = {
        get status() {
          return disposed ? "disposed" : "active";
        },
        getStatus() {
          return disposed ? "disposed" : "active";
        },
        dispose() {
          if (disposed) return;
          disposed = true;
          try {
            registry.disposeAll();
          } catch {
            diagnostics.event("Module disposal failed.");
          }
          try {
            cacheManager.dispose();
          } catch {
            diagnostics.event("Cache manager disposal failed.");
          }
          try {
            if (compat) compat.dispose();
          } catch {
            diagnostics.event("Addon compatibility gate disposal failed.");
          }
          try {
            if (typeof api.unload === "function") api.unload();
          } catch {
            diagnostics.event("Mod SDK unload failed.");
          }
          try {
            if (win.__BCO_LOADED__ === true) win.__BCO_LOADED__ = false;
          } catch {
          }
        },
        getDiagnostics() {
          return {
            version: BCO_VERSION,
            status: disposed ? "disposed" : "active",
            modules: registry.list(),
            hooks: typeof hookManager.describe === "function" ? hookManager.describe() : [],
            caches: cacheManager.snapshot(),
            compat: compat ? compat.snapshot() : null,
            diagnostics: diagnostics.snapshot()
          };
        }
      };
      exposePublic("active", activeController);
      const activeCount = moduleList.filter((entry) => entry.status === "active").length;
      diagnostics.note("modules.active", activeCount);
      diagnostics.note("modules.total", moduleList.length);
      diagnostics.info(`v${BCO_VERSION} active: ${activeCount}/${moduleList.length} modules.`);
      return activeController;
    } catch (error) {
      try {
        diagnostics.error("Unexpected bootstrap failure. BCO did not start.", error);
      } catch {
      }
      try {
        const controller = standaloneController("failed");
        exposePublic("failed", controller);
        return controller;
      } catch {
        return null;
      }
    }
  }

  // src/optimisations/chat/archive.js
  function createMessageArchive({ limit = 300 } = {}) {
    const maxEntries = Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : 300;
    const slots = new Array(maxEntries).fill(null);
    const byMsgId = /* @__PURE__ */ new Map();
    let start = 0;
    let count = 0;
    let evicted = 0;
    const toNullableString = (value) => {
      if (value === null || value === void 0) return null;
      const text = String(value);
      return text === "" ? null : text;
    };
    return {
      get limit() {
        return maxEntries;
      },
      get size() {
        return count;
      },
      get evicted() {
        return evicted;
      },
      /**
       * Add a retired message record. Returns how many entries were evicted.
       * Non-object input is ignored.
       *
       * @param {Partial<MessageRecord> | null | undefined} record
       * @returns {number}
       */
      put(record) {
        if (!record || typeof record !== "object") return 0;
        const entry = {
          msgId: toNullableString(record.msgId),
          className: typeof record.className === "string" ? record.className : "",
          sender: toNullableString(record.sender),
          target: toNullableString(record.target),
          time: toNullableString(record.time),
          name: toNullableString(record.name),
          content: toNullableString(record.content)
        };
        let removed = 0;
        if (count === maxEntries) {
          const old = slots[start];
          if (old) {
            if (old.msgId !== null && byMsgId.get(old.msgId) === old) {
              byMsgId.delete(old.msgId);
            }
            evicted += 1;
            removed = 1;
          }
          slots[start] = entry;
          start = (start + 1) % maxEntries;
        } else {
          slots[(start + count) % maxEntries] = entry;
          count += 1;
        }
        if (entry.msgId !== null) {
          byMsgId.set(entry.msgId, entry);
        }
        return removed;
      },
      /**
       * Look up an archived message record by its message id.
       *
       * @param {string | number | null | undefined} msgId
       * @returns {MessageRecord | null}
       */
      get(msgId) {
        if (msgId === null || msgId === void 0 || msgId === "") return null;
        const entry = byMsgId.get(String(msgId));
        return entry || null;
      },
      /**
       * @param {string | number | null | undefined} msgId
       * @returns {boolean}
       */
      hasRecord(msgId) {
        return this.get(msgId) !== null;
      },
      /**
       * Visit records newest first without exposing the internal record objects.
       * The visitor may return `false` to stop early. Each visitor call receives
       * a shallow copy, so callers cannot mutate stored records.
       *
       * @param {(record: MessageRecord) => boolean | void} visitor
       */
      scanNewest(visitor) {
        for (let offset = count - 1; offset >= 0; offset -= 1) {
          const entry = slots[(start + offset) % maxEntries];
          if (!entry) continue;
          if (visitor({ ...entry }) === false) return;
        }
      },
      /**
       * Internal zero-copy newest-first scan for BCO-owned read-only callers
       * (chat search). The visitor must not mutate the record it receives.
       *
       * @param {(record: MessageRecord) => boolean | void} visitor
       */
      scanNewestReadOnly(visitor) {
        for (let offset = count - 1; offset >= 0; offset -= 1) {
          const entry = slots[(start + offset) % maxEntries];
          if (!entry) continue;
          if (visitor(entry) === false) return;
        }
      },
      /** Release every held record reference. */
      clear() {
        slots.fill(null);
        start = 0;
        count = 0;
        byMsgId.clear();
      }
    };
  }

  // src/optimisations/chat/retention.js
  var CHAT_LOG_ID = "TextAreaChatLog";
  var MESSAGE_CLASS = "ChatMessage";
  var SEPARATOR_CLASS = "chat-room-sep";
  var SEPARATOR_COLLAPSE_CLASS = "chat-room-sep-collapse";
  var RESTORED_CLASS = "bco-restored-message";
  var RESTORED_ATTR = "data-bco-restored";
  var NAME_CLASS = "ChatMessageName";
  var CONTENT_CLASS = "chat-room-message-content";
  var REPLY_INDICATOR_ID = "chat-room-reply-indicator-text";
  var INPUT_ID = "InputChat";
  var DEFAULT_SEARCH_LIMIT = 20;
  var MESSAGE_TOKEN_RE = /(?:^|\s)ChatMessage(?:\s|$)/;
  var SEPARATOR_TOKEN_RE = /(?:^|\s)chat-room-sep(?:\s|$)/;
  var RESTORED_TOKEN_RE = /(?:^|\s)bco-restored-message(?:\s|$)/;
  function isSeparator(el) {
    if (!el) return false;
    const cn = el.className;
    if (typeof cn === "string" && cn.length > 0) return SEPARATOR_TOKEN_RE.test(cn);
    return !!(el.classList && el.classList.contains(SEPARATOR_CLASS));
  }
  function isRestoredElement(el) {
    if (!el) return false;
    try {
      const cn = el.className;
      if (typeof cn === "string" && cn.length > 0) {
        if (RESTORED_TOKEN_RE.test(cn)) return true;
      } else if (el.classList && el.classList.contains(RESTORED_CLASS)) {
        return true;
      }
      return typeof el.getAttribute === "function" && el.getAttribute(RESTORED_ATTR) === "true";
    } catch {
      return false;
    }
  }
  function isMessageElement(el) {
    if (!el) return false;
    const cn = el.className;
    if (typeof cn === "string" && cn.length > 0) {
      if (!MESSAGE_TOKEN_RE.test(cn) || SEPARATOR_TOKEN_RE.test(cn) || RESTORED_TOKEN_RE.test(cn)) {
        return false;
      }
      try {
        return !(typeof el.getAttribute === "function" && el.getAttribute(RESTORED_ATTR) === "true");
      } catch {
        return true;
      }
    }
    if (!el.classList) return false;
    if (!el.classList.contains(MESSAGE_CLASS) || el.classList.contains(SEPARATOR_CLASS)) return false;
    return !isRestoredElement(el);
  }
  function getAttributeText(el, name) {
    try {
      if (!el || typeof el.getAttribute !== "function") return null;
      const value = el.getAttribute(name);
      return value === null || value === void 0 || value === "" ? null : String(value);
    } catch {
      return null;
    }
  }
  function extractMsgId(el) {
    try {
      if (!el || typeof el.querySelector !== "function") return null;
      const node = el.querySelector("[msgid]");
      const id = node && typeof node.getAttribute === "function" ? node.getAttribute("msgid") : null;
      return id == null || id === "" ? null : String(id);
    } catch {
      return null;
    }
  }
  function readLastText(el, selector) {
    try {
      if (!el || typeof el.querySelectorAll !== "function") return null;
      const nodes = el.querySelectorAll(selector);
      if (!nodes || nodes.length === 0) return null;
      const text = nodes[nodes.length - 1].textContent;
      return text == null ? null : String(text);
    } catch {
      return null;
    }
  }
  function extractRecord(el) {
    const className = typeof el.className === "string" ? el.className : "";
    let contentNode = null;
    let nameNode = null;
    try {
      if (el && typeof el.getElementsByClassName === "function") {
        const contents = el.getElementsByClassName(CONTENT_CLASS);
        if (contents && contents.length > 0) contentNode = contents[contents.length - 1];
        const names = el.getElementsByClassName(NAME_CLASS);
        if (names && names.length > 0) nameNode = names[names.length - 1];
      }
    } catch {
      contentNode = null;
      nameNode = null;
    }
    let msgId = null;
    if (contentNode && typeof contentNode.getAttribute === "function") {
      try {
        const id = contentNode.getAttribute("msgid");
        if (id !== null && id !== void 0 && id !== "") msgId = String(id);
      } catch {
        msgId = null;
      }
    }
    if (msgId === null) msgId = extractMsgId(el);
    let content = null;
    if (contentNode) {
      const text = contentNode.textContent;
      content = text == null ? null : String(text);
    } else {
      content = readLastText(el, `.${CONTENT_CLASS}`);
    }
    let name = null;
    if (nameNode) {
      const text = nameNode.textContent;
      name = text == null ? null : String(text);
    } else {
      name = readLastText(el, `.${NAME_CLASS}`);
    }
    return {
      msgId,
      className,
      sender: getAttributeText(el, "data-sender"),
      target: getAttributeText(el, "data-target"),
      time: getAttributeText(el, "data-time"),
      name,
      content
    };
  }
  function materialiseRecord(doc, record, restore = false) {
    const source = record || {};
    const div = doc.createElement("div");
    const tokens = String(source.className || "").split(/\s+/).filter(Boolean);
    if (!tokens.includes(MESSAGE_CLASS)) tokens.unshift(MESSAGE_CLASS);
    if (restore && !tokens.includes(RESTORED_CLASS)) tokens.push(RESTORED_CLASS);
    div.className = tokens.join(" ");
    if (source.sender !== null && source.sender !== void 0) {
      div.setAttribute("data-sender", String(source.sender));
    }
    if (source.target !== null && source.target !== void 0) {
      div.setAttribute("data-target", String(source.target));
    }
    if (source.time !== null && source.time !== void 0) {
      div.setAttribute("data-time", String(source.time));
    }
    if (restore) {
      div.setAttribute(RESTORED_ATTR, "true");
      if (source.time !== null && source.time !== void 0 && source.time !== "") {
        const meta = doc.createElement("div");
        meta.className = "chat-room-metadata";
        const timeEl = doc.createElement("time");
        timeEl.className = "chat-room-time";
        timeEl.setAttribute("datetime", String(source.time));
        timeEl.textContent = String(source.time);
        meta.appendChild(timeEl);
        if (source.sender !== null && source.sender !== void 0) {
          const senderEl = doc.createElement("span");
          senderEl.className = "chat-room-sender";
          senderEl.textContent = String(source.sender);
          meta.appendChild(senderEl);
        }
        div.appendChild(meta);
      }
    }
    const nameEl = doc.createElement("button");
    nameEl.className = NAME_CLASS;
    nameEl.setAttribute("tabindex", "-1");
    nameEl.textContent = source.name === null || source.name === void 0 ? "" : String(source.name);
    div.appendChild(nameEl);
    div.appendChild(doc.createTextNode(": "));
    const contentEl = doc.createElement("span");
    contentEl.className = CONTENT_CLASS;
    if (source.msgId !== null && source.msgId !== void 0 && source.msgId !== "") {
      contentEl.setAttribute("msgid", String(source.msgId));
    }
    contentEl.textContent = source.content === null || source.content === void 0 ? "" : String(source.content);
    div.appendChild(contentEl);
    return div;
  }
  function measureHeight(el) {
    try {
      if (typeof el.getBoundingClientRect === "function") {
        const rect = el.getBoundingClientRect();
        if (rect && typeof rect.height === "number" && rect.height > 0) return rect.height;
      }
      const height = el.offsetHeight;
      return typeof height === "number" && height > 0 ? height : 0;
    } catch {
      return 0;
    }
  }
  function countRenderedMessages(chatLog) {
    if (!chatLog) return 0;
    let count = 0;
    const children = chatLog.children;
    for (let i = 0; i < children.length; i += 1) {
      if (isMessageElement(children[i])) count += 1;
    }
    return count;
  }
  function escapeAttributeSelectorValue(id) {
    return String(id).replace(/["\\]/g, "\\$&");
  }
  function createChatRetention({
    win,
    diagnostics = {},
    activeLimit = BCO_LIMITS.CHAT_ACTIVE_MESSAGES,
    archiveLimit = BCO_LIMITS.CHAT_ARCHIVE_ENTRIES,
    restoreVisibleMs = BCO_LIMITS.CHAT_RESTORE_VISIBLE_MS
  }) {
    const limit = Number.isFinite(activeLimit) && activeLimit >= 1 ? Math.floor(activeLimit) : BCO_LIMITS.CHAT_ACTIVE_MESSAGES;
    const restoreMs = Number.isFinite(restoreVisibleMs) && restoreVisibleMs > 0 ? Math.floor(restoreVisibleMs) : BCO_LIMITS.CHAT_RESTORE_VISIBLE_MS;
    const archive = createMessageArchive({ limit: archiveLimit });
    let owner = null;
    const archivedNodes = /* @__PURE__ */ new WeakSet();
    let restoredNode = null;
    let restoreTimer = null;
    let listenerAttached = false;
    let disposed = false;
    let pruningDisabled = false;
    let protectedFastPath = null;
    let pureState = null;
    const collapseButtons = /* @__PURE__ */ new WeakMap();
    const NO_SEPARATORS = Object.freeze([]);
    let reported = false;
    let appended = 0;
    let retired = 0;
    let separatorsRetired = 0;
    let restored = 0;
    let searchCalls = 0;
    let lastNotedEvicted = 0;
    function counter(name, delta = 1) {
      try {
        if (typeof diagnostics.counter === "function") diagnostics.counter(name, delta);
      } catch {
      }
    }
    function note(name, value) {
      try {
        if (typeof diagnostics.note === "function") diagnostics.note(name, value);
      } catch {
      }
    }
    function reportError2(message, error) {
      if (reported) return;
      reported = true;
      try {
        if (typeof diagnostics.error === "function") diagnostics.error(message, error);
      } catch {
      }
    }
    function getDocument() {
      try {
        return win && win.document ? win.document : null;
      } catch {
        return null;
      }
    }
    function getChatLog() {
      const doc = getDocument();
      if (!doc || typeof doc.getElementById !== "function") return null;
      if (owner) {
        try {
          if (owner.id === CHAT_LOG_ID && owner.ownerDocument === doc && owner.isConnected !== false) {
            return owner;
          }
        } catch {
        }
      }
      return doc.getElementById(CHAT_LOG_ID);
    }
    function getActiveSeparator() {
      try {
        const sep = win && win.ChatRoomSep;
        return sep && sep.ActiveElem ? sep.ActiveElem : null;
      } catch {
        return null;
      }
    }
    function readCollapseButton(sep) {
      if (!sep) return null;
      try {
        const cached = collapseButtons.get(sep);
        if (cached && typeof cached.getAttribute === "function") {
          if (cached.isConnected !== false || sep.isConnected === false) return cached;
        }
      } catch {
      }
      let found = null;
      try {
        if (typeof sep.querySelector === "function") {
          found = sep.querySelector(`.${SEPARATOR_COLLAPSE_CLASS}`);
        }
      } catch {
        found = null;
      }
      if (found) {
        try {
          collapseButtons.set(sep, found);
        } catch {
        }
      }
      return found;
    }
    function isSeparatorCollapsed(sep) {
      if (!sep) return false;
      try {
        const button = readCollapseButton(sep);
        if (button && typeof button.getAttribute === "function") {
          const expanded = button.getAttribute("aria-expanded");
          if (expanded === "false") return true;
          if (expanded === "true") return false;
        }
      } catch {
      }
      try {
        const sepApi = win && win.ChatRoomSep;
        if (sepApi && typeof sepApi.IsCollapsed === "function") return !!sepApi.IsCollapsed(sep);
      } catch {
      }
      return false;
    }
    function clearRestoreTimer() {
      if (restoreTimer === null) return;
      const id = restoreTimer;
      restoreTimer = null;
      try {
        if (win && typeof win.clearTimeout === "function") win.clearTimeout(id);
      } catch {
      }
    }
    function removeRestoredNode() {
      clearRestoreTimer();
      if (!restoredNode) return;
      const node = restoredNode;
      restoredNode = null;
      pureState = null;
      protectedFastPath = null;
      try {
        if (node.parentNode) node.parentNode.removeChild(node);
      } catch {
      }
    }
    function scheduleRestoreTimer() {
      clearRestoreTimer();
      if (!win || typeof win.setTimeout !== "function") return;
      try {
        restoreTimer = win.setTimeout(() => {
          restoreTimer = null;
          removeRestoredNode();
        }, restoreMs);
      } catch {
        restoreTimer = null;
      }
    }
    function resetArchive() {
      archive.clear();
      owner = null;
      protectedFastPath = null;
      pureState = null;
      lastNotedEvicted = archive.evicted;
      removeRestoredNode();
      note("chat.archiveSize", 0);
    }
    function ensureOwner(chatLog) {
      if (owner !== chatLog) {
        archive.clear();
        protectedFastPath = null;
        pureState = null;
        removeRestoredNode();
        owner = chatLog;
        lastNotedEvicted = archive.evicted;
        note("chat.archiveSize", 0);
      }
    }
    function findRenderedMessageElement(chatLog, id) {
      try {
        const found = chatLog.querySelector(`[msgid="${escapeAttributeSelectorValue(id)}"]`);
        return found ? found.parentElement : null;
      } catch {
        return null;
      }
    }
    function restoreRecord(record) {
      if (disposed || !record) return null;
      const chatLog = getChatLog();
      const doc = getDocument();
      if (!chatLog || !doc || chatLog.isConnected === false) return null;
      if (owner !== chatLog) return null;
      removeRestoredNode();
      const node = materialiseRecord(doc, record, true);
      archivedNodes.add(node);
      pureState = null;
      protectedFastPath = null;
      const first = chatLog.firstElementChild;
      if (first) chatLog.insertBefore(node, first);
      else chatLog.appendChild(node);
      restoredNode = node;
      restored += 1;
      counter("chat.restored");
      scheduleRestoreTimer();
      return node;
    }
    function scrollToRestored(node) {
      if (!node) return;
      try {
        if (win && typeof win.ChatRoomScrollToReplyID === "function") {
          win.ChatRoomScrollToReplyID(node);
          return;
        }
      } catch {
      }
      try {
        if (typeof node.scrollIntoView === "function") node.scrollIntoView({ behavior: "instant" });
      } catch {
      }
    }
    function recordForDetachedTarget(target) {
      if (!target || typeof target !== "object") return null;
      try {
        if (target.isConnected === true) return null;
        if (typeof target.querySelector !== "function") return null;
        const id = extractMsgId(
          /** @type {Element} */
          target
        );
        if (!id) return null;
        return archive.get(id);
      } catch {
        return null;
      }
    }
    function getReplyId() {
      try {
        if (win && typeof win.ChatRoomMessageGetReplyId === "function") {
          const id = win.ChatRoomMessageGetReplyId();
          return id === null || id === void 0 || String(id) === "" ? null : String(id);
        }
      } catch {
      }
      try {
        const doc = getDocument();
        const input = doc && typeof doc.getElementById === "function" ? doc.getElementById(INPUT_ID) : null;
        const id = input && typeof input.getAttribute === "function" ? input.getAttribute("reply-id") : null;
        return id === null || id === void 0 || id === "" ? null : String(id);
      } catch {
        return null;
      }
    }
    function onDocumentClick(event) {
      if (disposed) return;
      try {
        let target = event ? (
          /** @type {any} */
          event.target
        ) : null;
        if (target && target.nodeType !== 1) target = target.parentElement || null;
        if (!target || typeof target.closest !== "function") return;
        const indicator = target.closest(`#${REPLY_INDICATOR_ID}`);
        if (!indicator) return;
        const id = getReplyId();
        if (!id) return;
        const chatLog = getChatLog();
        if (!chatLog || chatLog.isConnected === false || owner !== chatLog) return;
        if (findRenderedMessageElement(chatLog, id)) return;
        const record = archive.get(id);
        if (!record) return;
        const node = restoreRecord(record);
        if (node) scrollToRestored(node);
      } catch (error) {
        reportError2("Chat retention reply navigation failed.", error);
      }
    }
    function attachListener() {
      if (disposed || listenerAttached) return;
      const doc = getDocument();
      if (!doc || typeof doc.addEventListener !== "function") return;
      try {
        doc.addEventListener("click", onDocumentClick, true);
        listenerAttached = true;
      } catch {
        listenerAttached = false;
      }
    }
    function detachListener() {
      if (!listenerAttached) return;
      listenerAttached = false;
      try {
        const doc = getDocument();
        if (doc && typeof doc.removeEventListener === "function") {
          doc.removeEventListener("click", onDocumentClick, true);
        }
      } catch {
      }
    }
    function retireElements(chatLog, retiring, plannedSeparators) {
      const previousScrollTop = chatLog.scrollTop;
      const wasAtEnd = chatLog.scrollHeight - previousScrollTop - chatLog.clientHeight <= 1;
      let removedHeight = 0;
      if (!wasAtEnd) {
        for (let i = 0; i < retiring.length; i += 1) removedHeight += measureHeight(retiring[i]);
        for (let i = 0; i < plannedSeparators.length; i += 1) {
          removedHeight += measureHeight(plannedSeparators[i]);
        }
      }
      let removedMessages = 0;
      for (let i = 0; i < retiring.length; i += 1) {
        const el = retiring[i];
        if (el.parentNode !== chatLog) continue;
        archive.put(extractRecord(el));
        el.remove();
        removedMessages += 1;
        retired += 1;
        counter("chat.retired");
      }
      for (let i = 0; i < plannedSeparators.length; i += 1) {
        const sep = plannedSeparators[i];
        if (sep.parentNode !== chatLog) continue;
        sep.remove();
        separatorsRetired += 1;
        counter("chat.separatorsRetired");
      }
      if (!wasAtEnd && removedHeight > 0) {
        chatLog.scrollTop = Math.max(0, previousScrollTop - removedHeight);
      }
      const evictedDelta = archive.evicted - lastNotedEvicted;
      if (evictedDelta > 0) {
        lastNotedEvicted = archive.evicted;
        counter("chat.archiveEvicted", evictedDelta);
      }
      note("chat.archiveSize", archive.size);
      return removedMessages;
    }
    function prunePure(chatLog) {
      const countBefore = pureState.count;
      const excess = countBefore + 1 - limit;
      if (excess <= 0) return;
      const retiring = [];
      let el = chatLog.firstElementChild;
      while (el && retiring.length < excess) {
        const next = el.nextElementSibling;
        retiring.push(el);
        el = next;
      }
      if (retiring.length === 0) return;
      const removed = retireElements(chatLog, retiring, NO_SEPARATORS);
      const remaining = countBefore - removed;
      pureState.count = remaining;
      if (remaining <= 0) {
        pureState.first = null;
        pureState.last = null;
      } else {
        pureState.first = chatLog.firstElementChild;
        pureState.last = chatLog.lastElementChild;
      }
    }
    function pruneBeforeAppend(chatLog) {
      ensureOwner(chatLog);
      removeRestoredNode();
      if (pruningDisabled) {
        protectedFastPath = null;
        pureState = null;
        return false;
      }
      if (pureState) {
        let stillValid = false;
        if (pureState.count === 0) {
          stillValid = chatLog.children.length === 0;
        } else {
          stillValid = chatLog.children.length === pureState.count && chatLog.firstElementChild === pureState.first && chatLog.lastElementChild === pureState.last && pureState.first.parentNode === chatLog && pureState.last.parentNode === chatLog;
        }
        if (stillValid) {
          protectedFastPath = null;
          prunePure(chatLog);
          return true;
        }
        pureState = null;
      }
      if (protectedFastPath) {
        const sep = protectedFastPath.separator;
        let stillValid = !!sep && chatLog.firstElementChild === sep && sep.parentNode === chatLog && sep.isConnected !== false && chatLog.children.length === protectedFastPath.childCount;
        if (stillValid) {
          const button = protectedFastPath.button;
          try {
            if (button && button.isConnected !== false && typeof button.getAttribute === "function") {
              stillValid = button.getAttribute("aria-expanded") === "false";
            } else {
              stillValid = isSeparatorCollapsed(sep);
              protectedFastPath.button = readCollapseButton(sep);
            }
          } catch {
            stillValid = false;
          }
        }
        if (stillValid) return false;
        protectedFastPath = null;
      }
      const children = chatLog.children;
      const childCount = children.length;
      let messageCount = 0;
      let retirableCount = 0;
      let separatorCount = 0;
      let collapsed = false;
      for (let i = 0; i < childCount; i += 1) {
        const el = children[i];
        if (isSeparator(el)) {
          separatorCount += 1;
          collapsed = isSeparatorCollapsed(el);
          continue;
        }
        if (!isMessageElement(el)) continue;
        messageCount += 1;
        if (!collapsed) retirableCount += 1;
      }
      const allMessages = separatorCount === 0 && messageCount === childCount;
      const excess = retirableCount + 1 - limit;
      if (excess <= 0) {
        if (allMessages) {
          protectedFastPath = null;
          pureState = {
            count: childCount,
            first: chatLog.firstElementChild,
            last: chatLog.lastElementChild
          };
          return true;
        }
        const first = chatLog.firstElementChild;
        if (retirableCount === 0 && separatorCount === 1 && isSeparator(first) && first === children[0] && isSeparatorCollapsed(
          /** @type {Element} */
          first
        )) {
          protectedFastPath = {
            separator: (
              /** @type {Element} */
              first
            ),
            button: readCollapseButton(
              /** @type {Element} */
              first
            ),
            childCount
          };
          pureState = null;
        }
        return false;
      }
      const retiring = [];
      let inCollapsedSection = false;
      for (let i = 0; i < childCount && retiring.length < excess; i += 1) {
        const el = children[i];
        if (isSeparator(el)) {
          inCollapsedSection = isSeparatorCollapsed(el);
          continue;
        }
        if (!isMessageElement(el)) continue;
        if (inCollapsedSection) continue;
        retiring.push(el);
      }
      if (retiring.length === 0) return false;
      const activeSeparator = getActiveSeparator();
      const planned = new Set(retiring);
      const plannedSeparators = [];
      for (const el of retiring) {
        let prev = el.previousElementSibling;
        while (prev && planned.has(prev)) prev = prev.previousElementSibling;
        let next = el.nextElementSibling;
        while (next && planned.has(next)) next = next.nextElementSibling;
        if (isSeparator(prev) && prev !== activeSeparator && !isSeparatorCollapsed(prev) && (!next || isSeparator(next))) {
          planned.add(prev);
          plannedSeparators.push(prev);
        }
      }
      const removedMessages = retireElements(chatLog, retiring, plannedSeparators);
      if (allMessages) {
        protectedFastPath = null;
        pureState = {
          count: Math.max(0, childCount - removedMessages),
          first: chatLog.firstElementChild,
          last: chatLog.lastElementChild
        };
        return true;
      }
      return false;
    }
    function handlePruneFailure(error) {
      pruningDisabled = true;
      pureState = null;
      protectedFastPath = null;
      reportError2(
        "Chat retention pruning failed; pruning is disabled for this session.",
        error
      );
    }
    function onAppend(args, next) {
      let chatLog = null;
      try {
        chatLog = getChatLog();
      } catch {
        chatLog = null;
      }
      let pureExpect = false;
      if (chatLog) {
        try {
          pureExpect = pruneBeforeAppend(chatLog) === true;
        } catch (error) {
          handlePruneFailure(error);
          pureExpect = false;
        }
      }
      let result;
      try {
        result = next(args);
      } catch (error) {
        if (pureExpect) pureState = null;
        throw error;
      }
      appended += 1;
      counter("chat.appended");
      const appendedEl = args && args.length ? args[0] : null;
      if (protectedFastPath) {
        if (isMessageElement(appendedEl)) {
          protectedFastPath.childCount += 1;
        } else {
          protectedFastPath = null;
        }
      }
      if (pureExpect && pureState && chatLog) {
        let ok = false;
        try {
          ok = !!appendedEl && appendedEl.nodeType === 1 && appendedEl.parentNode === chatLog && chatLog.lastElementChild === appendedEl && chatLog.children.length === pureState.count + 1 && isMessageElement(appendedEl) && !(typeof appendedEl.hasAttribute === "function" && appendedEl.hasAttribute("hidden"));
        } catch {
          ok = false;
        }
        if (ok) {
          if (pureState.count === 0) pureState.first = appendedEl;
          pureState.last = appendedEl;
          pureState.count += 1;
        } else {
          pureState = null;
        }
      } else if (pureExpect) {
        pureState = null;
      }
      return result;
    }
    function onGetById(args, next) {
      const result = next(args);
      if (result) return result;
      try {
        const id = args[0];
        if (id == null || id === "") return result;
        const chatLog = getChatLog();
        if (!chatLog || chatLog.isConnected === false) {
          if (owner) resetArchive();
          return result;
        }
        if (owner !== chatLog) {
          resetArchive();
          return result;
        }
        const record = archive.get(String(id));
        if (!record) return result;
        const doc = getDocument();
        if (!doc) return result;
        const node = materialiseRecord(doc, record, false);
        archivedNodes.add(node);
        return node;
      } catch (error) {
        reportError2("Chat retention reply lookup failed.", error);
        return result;
      }
    }
    function onScrollToReply(args, next) {
      let restoredTarget = null;
      try {
        const target = args && args.length ? args[0] : null;
        if (target && typeof target === "object" && /** @type {any} */
        target.isConnected !== true) {
          const chatLog = getChatLog();
          if (chatLog && chatLog.isConnected !== false && owner === chatLog) {
            const record = recordForDetachedTarget(target);
            if (record) restoredTarget = restoreRecord(record);
          }
        }
      } catch (error) {
        reportError2("Chat retention reply navigation failed.", error);
        restoredTarget = null;
      }
      if (restoredTarget) return next([restoredTarget]);
      return next(args);
    }
    function onClearAllElements(args, next) {
      const result = next(args);
      try {
        removeRestoredNode();
        const chatLog = getChatLog();
        if (!chatLog || chatLog.isConnected === false) {
          resetArchive();
        }
      } catch (error) {
        reportError2("Chat retention cleanup failed.", error);
      }
      return result;
    }
    function searchChat(query, options = {}) {
      const results = [];
      try {
        if (disposed || typeof query !== "string") return results;
        const needle = query.trim().toLowerCase();
        if (!needle) return results;
        let requested = DEFAULT_SEARCH_LIMIT;
        if (options && typeof options === "object" && options.limit !== void 0) {
          requested = Number(options.limit);
        }
        if (!Number.isFinite(requested)) requested = DEFAULT_SEARCH_LIMIT;
        requested = Math.floor(requested);
        const maxLimit = BCO_LIMITS.CHAT_SEARCH_RESULTS;
        const limit2 = Math.min(Math.max(requested, 1), maxLimit);
        searchCalls += 1;
        counter("chat.searchCalls");
        const matches = (name, content) => {
          if (typeof name === "string" && name.toLowerCase().includes(needle)) return true;
          if (typeof content === "string" && content.toLowerCase().includes(needle)) return true;
          return false;
        };
        const chatLog = getChatLog();
        if (chatLog && chatLog.children) {
          for (let i = chatLog.children.length - 1; i >= 0 && results.length < limit2; i -= 1) {
            const el = chatLog.children[i];
            if (!isMessageElement(el)) continue;
            const record = extractRecord(el);
            if (matches(record.name, record.content)) {
              results.push({
                msgId: record.msgId,
                name: record.name,
                content: record.content,
                time: record.time,
                archived: false
              });
            }
          }
        }
        if (results.length < limit2) {
          archive.scanNewestReadOnly((record) => {
            if (matches(record.name, record.content)) {
              results.push({
                msgId: record.msgId,
                name: record.name,
                content: record.content,
                time: record.time,
                archived: true
              });
            }
            return results.length < limit2;
          });
        }
        return results;
      } catch (error) {
        reportError2("Chat history search failed.", error);
        return results;
      }
    }
    function start() {
      attachListener();
    }
    function dispose() {
      if (disposed) return;
      disposed = true;
      detachListener();
      removeRestoredNode();
      resetArchive();
    }
    return {
      archive,
      start,
      dispose,
      onAppend,
      onGetById,
      onScrollToReply,
      onClearAllElements,
      resetArchive,
      searchChat,
      isArchivedNode: (el) => !!el && archivedNodes.has(el),
      countActive: () => countRenderedMessages(getChatLog()),
      getStats() {
        try {
          return {
            activeRendered: countRenderedMessages(getChatLog()),
            activeLimit: limit,
            archiveSize: archive.size,
            archiveLimit: archive.limit,
            archiveEvicted: archive.evicted,
            appended,
            retired,
            separatorsRetired,
            restored,
            restoredVisible: restoredNode !== null,
            searchCalls,
            pruningDisabled
          };
        } catch {
          return {
            activeRendered: 0,
            activeLimit: limit,
            archiveSize: archive.size,
            archiveLimit: archive.limit,
            archiveEvicted: archive.evicted,
            appended,
            retired,
            separatorsRetired,
            restored,
            restoredVisible: restoredNode !== null,
            searchCalls,
            pruningDisabled
          };
        }
      }
    };
  }
  function createChatRetentionModule(options = {}) {
    let controller = null;
    return {
      id: "chat-retention",
      publicApi: {
        searchChat(query, searchOptions) {
          return controller ? controller.searchChat(query, searchOptions) : [];
        }
      },
      init(ctx) {
        try {
          if (controller) controller.dispose();
          controller = createChatRetention({
            win: ctx.win,
            diagnostics: ctx.diagnostics,
            activeLimit: options.activeLimit ?? BCO_LIMITS.CHAT_ACTIVE_MESSAGES,
            archiveLimit: options.archiveLimit ?? BCO_LIMITS.CHAT_ARCHIVE_ENTRIES,
            restoreVisibleMs: options.restoreVisibleMs ?? BCO_LIMITS.CHAT_RESTORE_VISIBLE_MS
          });
          controller.start();
          ctx.hook(
            "ChatRoomAppendChat",
            -1e4,
            (args, next) => controller.onAppend(args, next)
          );
          ctx.hook(
            "ChatRoomMessageGetById",
            0,
            (args, next) => controller.onGetById(args, next)
          );
          ctx.hook(
            "ChatRoomScrollToReplyID",
            0,
            (args, next) => controller.onScrollToReply(args, next)
          );
          ctx.hook(
            "ChatRoomClearAllElements",
            0,
            (args, next) => controller.onClearAllElements(args, next)
          );
          if (typeof ctx.onDispose === "function") {
            ctx.onDispose(() => {
              if (controller) controller.dispose();
            });
          }
        } catch (error) {
          try {
            if (ctx.diagnostics && typeof ctx.diagnostics.error === "function") {
              ctx.diagnostics.error("Chat retention failed to initialise.", error);
            }
          } catch {
          }
        }
      },
      dispose() {
        if (controller) controller.dispose();
      },
      getStats() {
        return controller ? controller.getStats() : null;
      }
    };
  }

  // src/optimisations/chat/index.js
  var chatModules = [createChatRetentionModule()];

  // src/optimisations/memory/memo-caches.js
  var GAME_MEMO_CACHE_NAMES = Object.freeze([
    "DrawingGetTextSize",
    "RectFitIntoRect",
    "ExtendedItemRequirementCheckMessageMemo"
  ]);
  function resolveGameMemoCache(win, name) {
    try {
      if (win && win[name] !== void 0) return win[name];
    } catch {
    }
    try {
      switch (name) {
        case "DrawingGetTextSize":
          return typeof DrawingGetTextSize !== "undefined" ? DrawingGetTextSize : void 0;
        case "RectFitIntoRect":
          return typeof RectFitIntoRect !== "undefined" ? RectFitIntoRect : void 0;
        case "ExtendedItemRequirementCheckMessageMemo":
          return typeof ExtendedItemRequirementCheckMessageMemo !== "undefined" ? ExtendedItemRequirementCheckMessageMemo : void 0;
        default:
          return void 0;
      }
    } catch {
      return void 0;
    }
  }
  function clearGameMemoCaches(win, diagnostics = null) {
    let cleared = 0;
    for (const name of GAME_MEMO_CACHE_NAMES) {
      try {
        const cache = resolveGameMemoCache(win, name);
        if (cache === null || cache === void 0) continue;
        if (typeof cache !== "function" && typeof cache !== "object") continue;
        const clear = cache.clearCache;
        if (typeof clear !== "function") continue;
        clear.call(cache);
        cleared += 1;
      } catch {
      }
    }
    if (cleared > 0 && diagnostics && typeof diagnostics.counter === "function") {
      try {
        diagnostics.counter("memory.memoCachesCleared", cleared);
      } catch {
      }
    }
    return cleared;
  }

  // src/optimisations/memory/room-cleanup.js
  var ROOM_CLEANUP_PRIORITY = -100;
  function releaseOnlineCharacters(win, diagnostics = null) {
    if (win == null || win.ChatRoomData != null) return 0;
    if (typeof win.CharacterDeleteAllOnline !== "function") return 0;
    const before = Array.isArray(win.Character) ? win.Character.length : null;
    win.CharacterDeleteAllOnline();
    const after = Array.isArray(win.Character) ? win.Character.length : null;
    const removed = before != null && after != null && before > after ? before - after : 0;
    if (removed > 0 && diagnostics && typeof diagnostics.counter === "function") {
      diagnostics.counter("memory.onlineCharactersReleased", removed);
    }
    return removed;
  }
  function installRoomCleanup(ctx) {
    let charactersFailed = false;
    let cachesFailed = false;
    let roomCachesFailed = false;
    return ctx.hook("ChatRoomLeave", ROOM_CLEANUP_PRIORITY, function bcoRoomCleanupHook(args, next) {
      const result = next(args);
      if (!charactersFailed) {
        try {
          if (args[0] !== true) {
            releaseOnlineCharacters(ctx.win, ctx.diagnostics);
          }
        } catch (error) {
          charactersFailed = true;
          try {
            if (ctx.diagnostics && typeof ctx.diagnostics.error === "function") {
              ctx.diagnostics.error("Room character cleanup failed and was disabled.", error);
            }
          } catch {
          }
        }
      }
      if (!cachesFailed) {
        try {
          if (ctx.win == null || ctx.win.ChatRoomData == null) {
            clearGameMemoCaches(ctx.win, ctx.diagnostics);
          }
        } catch (error) {
          cachesFailed = true;
          try {
            if (ctx.diagnostics && typeof ctx.diagnostics.error === "function") {
              ctx.diagnostics.error("Room memo cache cleanup failed and was disabled.", error);
            }
          } catch {
          }
        }
      }
      if (!roomCachesFailed) {
        try {
          if (ctx.caches && typeof ctx.caches.clearRoomScoped === "function" && (ctx.win == null || ctx.win.ChatRoomData == null)) {
            ctx.caches.clearRoomScoped();
          }
        } catch (error) {
          roomCachesFailed = true;
          try {
            if (ctx.diagnostics && typeof ctx.diagnostics.error === "function") {
              ctx.diagnostics.error("Room warm-cache cleanup failed and was disabled.", error);
            }
          } catch {
          }
        }
      }
      return result;
    });
  }

  // src/optimisations/memory/resource-report.js
  function readSentHistory(win) {
    try {
      const history = win ? win.ChatRoomLastMessage : null;
      return { length: Array.isArray(history) ? history.length : null };
    } catch {
      return { length: null };
    }
  }
  function readOnlineCharacters(win) {
    try {
      const characters = win ? win.Character : null;
      if (!Array.isArray(characters)) return null;
      let count = 0;
      for (const character of characters) {
        if (character && typeof character.AccountName === "string" && character.AccountName.startsWith("Online-")) {
          count++;
        }
      }
      return count;
    } catch {
      return null;
    }
  }
  function readCacheEntries(cache) {
    try {
      if (!cache) return null;
      if (typeof cache.totalImages === "function") {
        const total = cache.totalImages();
        if (typeof total === "number" && Number.isFinite(total)) return total;
      }
      if (cache.cache && typeof cache.cache.size === "number" && Number.isFinite(cache.cache.size)) {
        return cache.cache.size;
      }
      return null;
    } catch {
      return null;
    }
  }
  function readImageCache(win, key) {
    try {
      return readCacheEntries(win ? win[key] : null);
    } catch {
      return null;
    }
  }
  function readHeapMB(win) {
    try {
      const bytes = win && win.performance && win.performance.memory ? win.performance.memory.usedJSHeapSize : null;
      if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return null;
      return Math.round(bytes / (1024 * 1024) * 10) / 10;
    } catch {
      return null;
    }
  }
  function collectResourceStats(win) {
    return {
      sentHistory: readSentHistory(win),
      onlineCharacters: readOnlineCharacters(win),
      imageCaches: {
        draw: readImageCache(win, "DrawImageCache"),
        glDraw: readImageCache(win, "GLDrawImageCache")
      },
      heapMB: readHeapMB(win)
    };
  }

  // src/optimisations/memory/index.js
  function reportError(diagnostics, message, error) {
    try {
      if (diagnostics && typeof diagnostics.error === "function") {
        diagnostics.error(message, error);
      }
    } catch {
    }
  }
  function emptyResourceStats() {
    return {
      sentHistory: { length: null },
      onlineCharacters: null,
      imageCaches: { draw: null, glDraw: null },
      heapMB: null
    };
  }
  function createMemoryModule() {
    let win = null;
    let diagnostics = null;
    return {
      id: "memory",
      init(ctx) {
        win = ctx && ctx.win ? ctx.win : null;
        diagnostics = ctx && ctx.diagnostics ? ctx.diagnostics : null;
        try {
          installRoomCleanup(ctx);
        } catch (error) {
          reportError(diagnostics, "Memory module could not install the room cleanup hook.", error);
        }
      },
      dispose() {
        try {
          clearGameMemoCaches(win, diagnostics);
        } catch (error) {
          reportError(diagnostics, "Memory module disposal could not clear memo caches.", error);
        }
      },
      getStats() {
        if (!win) {
          return emptyResourceStats();
        }
        try {
          return collectResourceStats(win);
        } catch (error) {
          reportError(diagnostics, "Memory resource report failed.", error);
          return emptyResourceStats();
        }
      }
    };
  }
  var memoryModules = [createMemoryModule()];

  // src/optimisations/rendering/input-resize.js
  var TARGET_FUNCTION = "ChatRoomChatInputChangeHandler";
  var HOOK_PRIORITY = 0;
  var FRAME_FALLBACK_MS = 16;
  function createInputResizeCoalescer({ win, diagnostics, now = Date.now } = {}) {
    let pendingNext = null;
    let pendingArgs = null;
    let scheduled = false;
    let cancelScheduled = null;
    let disposed = false;
    let lastPassAt = 0;
    const count = (name, delta = 1) => {
      try {
        diagnostics?.counter?.(name, delta);
      } catch {
      }
    };
    const reportError2 = (message, error) => {
      try {
        diagnostics?.error?.(message, error);
      } catch {
      }
    };
    const clearScheduled = () => {
      if (typeof cancelScheduled === "function") {
        try {
          cancelScheduled();
        } catch {
        }
      }
      cancelScheduled = null;
      scheduled = false;
    };
    function flush() {
      scheduled = false;
      cancelScheduled = null;
      const workNext = pendingNext;
      const workArgs = pendingArgs;
      pendingNext = null;
      pendingArgs = null;
      if (disposed || workNext === null) {
        return;
      }
      count("rendering.inputPasses");
      lastPassAt = now();
      try {
        workNext(workArgs);
      } catch (error) {
        count("rendering.inputErrors");
        reportError2("Deferred chat input resize pass failed", error);
      }
    }
    function schedule() {
      scheduled = true;
      if (win && typeof win.requestAnimationFrame === "function") {
        try {
          const id = win.requestAnimationFrame(flush);
          if (!scheduled) {
            return;
          }
          cancelScheduled = () => {
            if (typeof win.cancelAnimationFrame === "function") {
              win.cancelAnimationFrame(id);
            } else if (typeof win.clearTimeout === "function") {
              win.clearTimeout(id);
            }
          };
          return;
        } catch {
        }
      }
      if (win && typeof win.setTimeout === "function") {
        try {
          const id = win.setTimeout(flush, FRAME_FALLBACK_MS);
          if (!scheduled) {
            return;
          }
          cancelScheduled = () => {
            if (typeof win.clearTimeout === "function") {
              win.clearTimeout(id);
            }
          };
          return;
        } catch {
        }
      }
      if (win && typeof win.queueMicrotask === "function") {
        try {
          cancelScheduled = null;
          win.queueMicrotask(flush);
          return;
        } catch {
        }
      }
      cancelScheduled = null;
      flush();
    }
    function hook(args, next) {
      const self = this;
      if (!self || typeof self !== "object" || disposed) {
        return next(args);
      }
      count("rendering.inputEvents");
      pendingNext = next;
      pendingArgs = args;
      if (!scheduled) {
        schedule();
      }
      return void 0;
    }
    function dispose() {
      disposed = true;
      pendingNext = null;
      pendingArgs = null;
      if (scheduled) {
        clearScheduled();
      }
      cancelScheduled = null;
    }
    function getStats() {
      return {
        pending: pendingNext !== null,
        scheduled,
        lastPassAt
      };
    }
    return { hook, dispose, getStats };
  }
  function createRenderingModule() {
    let coalescer = null;
    let hookRegistered = false;
    return {
      id: "rendering",
      init(ctx) {
        try {
          if (coalescer) {
            coalescer.dispose();
            coalescer = null;
          }
          coalescer = createInputResizeCoalescer({
            win: ctx.win,
            diagnostics: ctx.diagnostics,
            now: typeof ctx.now === "function" ? ctx.now : Date.now
          });
          const instance = coalescer;
          hookRegistered = ctx.hook(TARGET_FUNCTION, HOOK_PRIORITY, instance.hook) === true;
          if (typeof ctx.onDispose === "function") {
            ctx.onDispose(() => {
              instance.dispose();
            });
          }
        } catch (error) {
          hookRegistered = false;
          coalescer = null;
          try {
            ctx.diagnostics?.error?.("Rendering module failed to initialise", error);
          } catch {
          }
        }
      },
      dispose() {
        hookRegistered = false;
        if (coalescer) {
          coalescer.dispose();
          coalescer = null;
        }
      },
      getStats() {
        const stats = coalescer ? coalescer.getStats() : { pending: false, scheduled: false, lastPassAt: 0 };
        return {
          hookRegistered,
          pending: stats.pending,
          scheduled: stats.scheduled,
          lastPassAt: stats.lastPassAt
        };
      }
    };
  }

  // src/optimisations/rendering/text-wrap.js
  var TEXT_WRAP_TARGET = "fragmentText";
  var TEXT_WRAP_PRIORITY = 0;
  var TEXT_WRAP_SIZE_TARGET = "GetWrapTextSize";
  var TEXT_WRAP_SIZE_PRIORITY = 0;
  function resolveLimit(limit, fallback) {
    return Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : fallback;
  }
  function estimateTextWrapEntryBytes(font, text) {
    return 96 + (typeof font === "string" ? font.length * 2 : 0) + (typeof text === "string" ? text.length * 2 : 0) + 24;
  }
  function estimateWrapSizeEntryBytes(font, text) {
    return 104 + (typeof font === "string" ? font.length * 2 : 0) + (typeof text === "string" ? text.length * 2 : 0) + 32;
  }
  function registerManagedTextCache(cacheManager, id, cache) {
    let handle = null;
    function sync() {
      if (!handle || typeof handle.report !== "function") return;
      try {
        handle.report(cache.estimatedBytes, cache.size);
      } catch {
      }
    }
    if (cacheManager && typeof cacheManager.register === "function") {
      try {
        handle = cacheManager.register({
          id,
          category: CACHE_CATEGORIES.TEXT,
          priority: CACHE_PRIORITIES.HOT,
          scope: "session",
          getStats: () => ({
            bytes: cache.estimatedBytes,
            entries: cache.size,
            hits: cache.hits,
            misses: cache.misses,
            evictions: cache.evictions
          }),
          trimTo: () => {
            cache.clear();
            sync();
          },
          clear: () => {
            cache.clear();
            sync();
          }
        });
      } catch {
        handle = null;
      }
    }
    function unregister() {
      const current = handle;
      handle = null;
      if (!current || typeof current.unregister !== "function") return;
      try {
        current.unregister();
      } catch {
      }
    }
    return { sync, unregister };
  }
  function createKeyedTextWrapCache({ limit = BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES } = {}) {
    const maxEntries = resolveLimit(limit, BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES);
    const byFont = /* @__PURE__ */ new Map();
    const order = new Array(maxEntries).fill(null);
    let head = 0;
    let count = 0;
    let hits = 0;
    let misses = 0;
    let evictions = 0;
    let estimatedBytes = 0;
    function removeOrdered(font, text, width) {
      const byText = byFont.get(font);
      if (byText === void 0) return;
      const byWidth = byText.get(text);
      if (byWidth === void 0) return;
      byWidth.delete(width);
      if (byWidth.size === 0) {
        byText.delete(text);
        if (byText.size === 0) byFont.delete(font);
      }
    }
    return {
      get limit() {
        return maxEntries;
      },
      get size() {
        return count;
      },
      get hits() {
        return hits;
      },
      get misses() {
        return misses;
      },
      get evictions() {
        return evictions;
      },
      get estimatedBytes() {
        return estimatedBytes;
      },
      /**
       * @param {string} font
       * @param {string} text
       * @param {number} width
       * @returns {string[] | null}
       */
      get(font, text, width) {
        const byText = byFont.get(font);
        if (byText === void 0) {
          misses += 1;
          return null;
        }
        const byWidth = byText.get(text);
        if (byWidth === void 0) {
          misses += 1;
          return null;
        }
        const lines = byWidth.get(width);
        if (lines === void 0) {
          misses += 1;
          return null;
        }
        hits += 1;
        return lines;
      },
      /**
       * @param {string} font
       * @param {string} text
       * @param {number} width
       * @param {string[]} value
       * @returns {number} Number of evicted entries (0 or 1).
       */
      set(font, text, width, value) {
        let byText = byFont.get(font);
        let byWidth = byText === void 0 ? void 0 : byText.get(text);
        if (byWidth !== void 0 && byWidth.has(width)) {
          byWidth.set(width, value);
          return 0;
        }
        let removed = 0;
        if (count === maxEntries) {
          const oldest = order[head];
          order[head] = null;
          head = (head + 1) % maxEntries;
          count -= 1;
          if (oldest !== null) {
            const oldByText = byFont.get(oldest.font);
            const oldByWidth = oldByText === void 0 ? void 0 : oldByText.get(oldest.text);
            if (oldByWidth !== void 0 && oldByWidth.has(oldest.width)) {
              estimatedBytes -= estimateTextWrapEntryBytes(oldest.font, oldest.text);
            }
            removeOrdered(oldest.font, oldest.text, oldest.width);
            evictions += 1;
            removed = 1;
          }
        }
        if (estimatedBytes < 0) estimatedBytes = 0;
        byText = byFont.get(font);
        if (byText === void 0) {
          byText = /* @__PURE__ */ new Map();
          byFont.set(font, byText);
        }
        byWidth = byText.get(text);
        if (byWidth === void 0) {
          byWidth = /* @__PURE__ */ new Map();
          byText.set(text, byWidth);
        }
        byWidth.set(width, value);
        estimatedBytes += estimateTextWrapEntryBytes(font, text);
        order[(head + count) % maxEntries] = { font, text, width };
        count += 1;
        return removed;
      },
      /** Release all cached entries. */
      clear() {
        byFont.clear();
        order.fill(null);
        head = 0;
        count = 0;
        estimatedBytes = 0;
      },
      /** Reset hit/miss/eviction counters. */
      resetStats() {
        hits = 0;
        misses = 0;
        evictions = 0;
      }
    };
  }
  function createKeyedWrapSizeCache({
    limit = BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES
  } = {}) {
    const maxEntries = resolveLimit(limit, BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES);
    const byFont = /* @__PURE__ */ new Map();
    const order = new Array(maxEntries).fill(null);
    let head = 0;
    let count = 0;
    let hits = 0;
    let misses = 0;
    let evictions = 0;
    let estimatedBytes = 0;
    function removeOrdered(font, text, width, maxLine) {
      const byText = byFont.get(font);
      if (byText === void 0) return;
      const byWidth = byText.get(text);
      if (byWidth === void 0) return;
      const byMaxLine = byWidth.get(width);
      if (byMaxLine === void 0) return;
      byMaxLine.delete(maxLine);
      if (byMaxLine.size === 0) {
        byWidth.delete(width);
        if (byWidth.size === 0) {
          byText.delete(text);
          if (byText.size === 0) byFont.delete(font);
        }
      }
    }
    return {
      get limit() {
        return maxEntries;
      },
      get size() {
        return count;
      },
      get hits() {
        return hits;
      },
      get misses() {
        return misses;
      },
      get evictions() {
        return evictions;
      },
      get estimatedBytes() {
        return estimatedBytes;
      },
      /**
       * @param {string} font
       * @param {string} text
       * @param {number} width
       * @param {number} maxLine
       * @returns {string | null}
       */
      get(font, text, width, maxLine) {
        const byText = byFont.get(font);
        if (byText === void 0) {
          misses += 1;
          return null;
        }
        const byWidth = byText.get(text);
        if (byWidth === void 0) {
          misses += 1;
          return null;
        }
        const byMaxLine = byWidth.get(width);
        if (byMaxLine === void 0) {
          misses += 1;
          return null;
        }
        const finalFont = byMaxLine.get(maxLine);
        if (finalFont === void 0) {
          misses += 1;
          return null;
        }
        hits += 1;
        return finalFont;
      },
      /**
       * @param {string} font
       * @param {string} text
       * @param {number} width
       * @param {number} maxLine
       * @param {string} finalFont
       * @returns {number} Number of evicted entries (0 or 1).
       */
      set(font, text, width, maxLine, finalFont) {
        let byText = byFont.get(font);
        let byWidth = byText === void 0 ? void 0 : byText.get(text);
        let byMaxLine = byWidth === void 0 ? void 0 : byWidth.get(width);
        if (byMaxLine !== void 0 && byMaxLine.has(maxLine)) {
          byMaxLine.set(maxLine, finalFont);
          return 0;
        }
        let removed = 0;
        if (count === maxEntries) {
          const oldest = order[head];
          order[head] = null;
          head = (head + 1) % maxEntries;
          count -= 1;
          if (oldest !== null) {
            const oldByText = byFont.get(oldest.font);
            const oldByWidth = oldByText === void 0 ? void 0 : oldByText.get(oldest.text);
            const oldByMaxLine = oldByWidth === void 0 ? void 0 : oldByWidth.get(oldest.width);
            if (oldByMaxLine !== void 0 && oldByMaxLine.has(oldest.maxLine)) {
              estimatedBytes -= estimateWrapSizeEntryBytes(oldest.font, oldest.text);
            }
            removeOrdered(oldest.font, oldest.text, oldest.width, oldest.maxLine);
            evictions += 1;
            removed = 1;
          }
        }
        if (estimatedBytes < 0) estimatedBytes = 0;
        byText = byFont.get(font);
        if (byText === void 0) {
          byText = /* @__PURE__ */ new Map();
          byFont.set(font, byText);
        }
        byWidth = byText.get(text);
        if (byWidth === void 0) {
          byWidth = /* @__PURE__ */ new Map();
          byText.set(text, byWidth);
        }
        byMaxLine = byWidth.get(width);
        if (byMaxLine === void 0) {
          byMaxLine = /* @__PURE__ */ new Map();
          byWidth.set(width, byMaxLine);
        }
        byMaxLine.set(maxLine, finalFont);
        estimatedBytes += estimateWrapSizeEntryBytes(font, text);
        order[(head + count) % maxEntries] = { font, text, width, maxLine };
        count += 1;
        return removed;
      },
      /** Release all cached entries. */
      clear() {
        byFont.clear();
        order.fill(null);
        head = 0;
        count = 0;
        estimatedBytes = 0;
      },
      /** Reset hit/miss/eviction counters. */
      resetStats() {
        hits = 0;
        misses = 0;
        evictions = 0;
      }
    };
  }
  function readFontCanvas(win) {
    try {
      if (typeof MainCanvas !== "undefined" && MainCanvas) {
        const font = MainCanvas.font;
        if (typeof font === "string" && font.length > 0) return MainCanvas;
      }
    } catch {
    }
    try {
      const canvas = win ? win.MainCanvas : null;
      if (canvas) {
        const font = canvas.font;
        if (typeof font === "string" && font.length > 0) return canvas;
      }
    } catch {
    }
    return null;
  }
  function createTextWrapController({
    win,
    diagnostics,
    limit = BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES,
    cacheManager = null,
    compat = null
  } = {}) {
    const cache = createKeyedTextWrapCache({ limit });
    const managed = registerManagedTextCache(cacheManager, "rendering-text.wrap", cache);
    let disposed = false;
    let reported = false;
    const reportError2 = (message, error) => {
      if (reported) return;
      reported = true;
      try {
        diagnostics?.error?.(message, error);
      } catch {
      }
    };
    function hook(args, next) {
      if (disposed) return next(args);
      if (!targetIsExclusive(compat, TEXT_WRAP_TARGET)) return next(args);
      let font = null;
      let text;
      let maxWidth;
      let cacheable = false;
      try {
        text = args ? args[0] : void 0;
        maxWidth = args ? args[1] : void 0;
        if (typeof text === "string" && typeof maxWidth === "number" && Number.isFinite(maxWidth)) {
          const canvas = readFontCanvas(win);
          if (canvas !== null) {
            font = canvas.font;
            const cached = cache.get(font, text, maxWidth);
            if (cached !== null) {
              return cached.slice();
            }
            cacheable = true;
          }
        }
      } catch (error) {
        cacheable = false;
        font = null;
        reportError2("Text wrap cache lookup failed and was bypassed.", error);
      }
      const result = next(args);
      if (cacheable && font !== null) {
        try {
          if (Array.isArray(result)) {
            cache.set(font, text, maxWidth, result.slice());
            managed.sync();
          }
        } catch (error) {
          reportError2("Text wrap cache store failed and was bypassed.", error);
        }
      }
      return result;
    }
    function clearCache() {
      cache.clear();
      managed.sync();
    }
    function dispose() {
      disposed = true;
      cache.clear();
      cache.resetStats();
      managed.sync();
      managed.unregister();
    }
    function getStats() {
      return {
        cacheSize: cache.size,
        cacheLimit: cache.limit,
        cacheBytes: cache.estimatedBytes,
        hits: cache.hits,
        misses: cache.misses,
        evictions: cache.evictions
      };
    }
    return { hook, clearCache, dispose, getStats, cache };
  }
  function createWrapSizeController({
    win,
    diagnostics,
    limit = BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES,
    cacheManager = null,
    compat = null
  } = {}) {
    const cache = createKeyedWrapSizeCache({ limit });
    const managed = registerManagedTextCache(cacheManager, "rendering-text.wrapSize", cache);
    let disposed = false;
    let reported = false;
    const reportError2 = (message, error) => {
      if (reported) return;
      reported = true;
      try {
        diagnostics?.error?.(message, error);
      } catch {
      }
    };
    function hook(args, next) {
      if (disposed) return next(args);
      if (!targetIsExclusive(compat, TEXT_WRAP_SIZE_TARGET)) return next(args);
      let canvas = null;
      let startFont = null;
      let text;
      let width;
      let maxLine;
      let cacheable = false;
      try {
        text = args ? args[0] : void 0;
        width = args ? args[1] : void 0;
        maxLine = args ? args[2] : void 0;
        if (typeof text === "string" && typeof width === "number" && Number.isFinite(width) && typeof maxLine === "number" && Number.isFinite(maxLine)) {
          canvas = readFontCanvas(win);
          if (canvas !== null) {
            startFont = canvas.font;
            const finalFont = cache.get(startFont, text, width, maxLine);
            if (finalFont !== null) {
              if (finalFont !== canvas.font) canvas.font = finalFont;
              return void 0;
            }
            cacheable = true;
          }
        }
      } catch (error) {
        cacheable = false;
        canvas = null;
        startFont = null;
        reportError2("Text wrap size cache lookup failed and was bypassed.", error);
      }
      const result = next(args);
      if (cacheable && canvas !== null && startFont !== null) {
        try {
          const finalFont = canvas.font;
          if (typeof finalFont === "string" && finalFont.length > 0) {
            cache.set(startFont, text, width, maxLine, finalFont);
            managed.sync();
          }
        } catch (error) {
          reportError2("Text wrap size cache store failed and was bypassed.", error);
        }
      }
      return result;
    }
    function clearCache() {
      cache.clear();
      managed.sync();
    }
    function dispose() {
      disposed = true;
      cache.clear();
      cache.resetStats();
      managed.sync();
      managed.unregister();
    }
    function getStats() {
      return {
        cacheSize: cache.size,
        cacheLimit: cache.limit,
        cacheBytes: cache.estimatedBytes,
        hits: cache.hits,
        misses: cache.misses,
        evictions: cache.evictions
      };
    }
    return { hook, clearCache, dispose, getStats, cache };
  }
  function createRenderingTextModule() {
    let controller = null;
    let sizeController = null;
    let hookRegistered = false;
    let wrapSizeHookRegistered = false;
    const emptyWrapStats = () => ({
      cacheSize: 0,
      cacheLimit: BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES,
      cacheBytes: 0,
      hits: 0,
      misses: 0,
      evictions: 0
    });
    const emptyWrapSizeStats = () => ({
      hookRegistered: false,
      cacheSize: 0,
      cacheLimit: BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES,
      cacheBytes: 0,
      hits: 0,
      misses: 0,
      evictions: 0
    });
    return {
      id: "rendering-text",
      init(ctx) {
        try {
          if (controller) {
            controller.dispose();
            controller = null;
          }
          if (sizeController) {
            sizeController.dispose();
            sizeController = null;
          }
          controller = createTextWrapController({
            win: ctx.win,
            diagnostics: ctx.diagnostics,
            limit: BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES,
            cacheManager: ctx.caches,
            compat: ctx.compat || null
          });
          sizeController = createWrapSizeController({
            win: ctx.win,
            diagnostics: ctx.diagnostics,
            limit: BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES,
            cacheManager: ctx.caches,
            compat: ctx.compat || null
          });
          const instance = controller;
          const sizeInstance = sizeController;
          hookRegistered = ctx.hook(TEXT_WRAP_TARGET, TEXT_WRAP_PRIORITY, instance.hook) === true;
          wrapSizeHookRegistered = ctx.hook(TEXT_WRAP_SIZE_TARGET, TEXT_WRAP_SIZE_PRIORITY, sizeInstance.hook) === true;
          if (typeof ctx.onDispose === "function") {
            ctx.onDispose(() => {
              instance.dispose();
              sizeInstance.dispose();
            });
          }
        } catch (error) {
          hookRegistered = false;
          wrapSizeHookRegistered = false;
          if (controller) {
            controller.dispose();
            controller = null;
          }
          if (sizeController) {
            sizeController.dispose();
            sizeController = null;
          }
          try {
            ctx.diagnostics?.error?.("Rendering text module failed to initialise", error);
          } catch {
          }
        }
      },
      dispose() {
        hookRegistered = false;
        wrapSizeHookRegistered = false;
        if (controller) {
          controller.dispose();
          controller = null;
        }
        if (sizeController) {
          sizeController.dispose();
          sizeController = null;
        }
      },
      clearCache() {
        if (controller) controller.clearCache();
        if (sizeController) sizeController.clearCache();
      },
      getStats() {
        const stats = controller ? controller.getStats() : emptyWrapStats();
        const wrapSize = sizeController ? { hookRegistered: wrapSizeHookRegistered, ...sizeController.getStats() } : emptyWrapSizeStats();
        return {
          hookRegistered,
          cacheSize: stats.cacheSize,
          cacheLimit: stats.cacheLimit,
          cacheBytes: stats.cacheBytes,
          hits: stats.hits,
          misses: stats.misses,
          evictions: stats.evictions,
          wrapSizeHookRegistered,
          wrapSize
        };
      }
    };
  }
  var renderingTextModules = [createRenderingTextModule()];

  // src/optimisations/rendering/index.js
  var renderingModules = [createRenderingModule(), ...renderingTextModules];

  // src/shared/server-queue.js
  function readServerSendQueue(win) {
    try {
      if (win && Array.isArray(win.ServerSendRateLimitQueue)) {
        return win.ServerSendRateLimitQueue;
      }
    } catch {
    }
    try {
      if (typeof ServerSendRateLimitQueue !== "undefined" && Array.isArray(ServerSendRateLimitQueue)) {
        return ServerSendRateLimitQueue;
      }
    } catch {
    }
    return null;
  }

  // src/optimisations/runtime/server-queue.js
  var SERVER_QUEUE_PROCESS_TARGET = "ServerSendQueueProcess";
  var RUNTIME_QUEUE_PRIORITY = -1e4;
  function createQueuePumpSkipper({ win, diagnostics, compat = null }) {
    let skipped = 0;
    let basePumps = 0;
    let disposed = false;
    function fastPathAllowed() {
      return targetIsExclusive(compat, SERVER_QUEUE_PROCESS_TARGET);
    }
    let counter = null;
    try {
      if (diagnostics && typeof diagnostics.counter === "function") {
        counter = diagnostics.counter.bind(diagnostics);
      }
    } catch {
      counter = null;
    }
    function readLexicalQueue() {
      try {
        if (typeof ServerSendRateLimitQueue !== "undefined" && Array.isArray(ServerSendRateLimitQueue)) {
          return ServerSendRateLimitQueue;
        }
      } catch {
      }
      return null;
    }
    let lexicalQueue = readLexicalQueue();
    function readQueue() {
      if (win) {
        try {
          const windowQueue = win.ServerSendRateLimitQueue;
          if (Array.isArray(windowQueue)) return windowQueue;
        } catch {
        }
      }
      if (lexicalQueue === null) {
        lexicalQueue = readLexicalQueue();
      }
      return lexicalQueue;
    }
    function count(name) {
      if (counter === null) return;
      try {
        counter(name, 1);
      } catch {
      }
    }
    return {
      /**
       * Mod SDK hook callback for `ServerSendQueueProcess`.
       *
       * Empty queue -> return undefined without calling the base function.
       * Otherwise -> call `next(args)` exactly once and return its result.
       * Base-game errors propagate unchanged.
       *
       * @this {unknown}
       * @param {unknown[]} args
       * @param {(args: unknown[]) => unknown} next
       */
      hook(args, next) {
        if (!disposed && fastPathAllowed()) {
          const queue = readQueue();
          if (queue !== null && queue.length === 0) {
            skipped += 1;
            count("runtime.idlePumpsSkipped");
            return void 0;
          }
        }
        basePumps += 1;
        count("runtime.basePumps");
        return next(args);
      },
      dispose() {
        disposed = true;
      },
      getStats() {
        return { skipped, basePumps, disposed };
      }
    };
  }
  function createRuntimeModule() {
    let skipper = null;
    let hookRegistered = false;
    return {
      id: "runtime",
      init(ctx) {
        try {
          if (skipper) skipper.dispose();
          skipper = createQueuePumpSkipper({
            win: ctx.win,
            diagnostics: ctx.diagnostics,
            compat: ctx.compat || null
          });
          const instance = skipper;
          hookRegistered = ctx.hook(SERVER_QUEUE_PROCESS_TARGET, RUNTIME_QUEUE_PRIORITY, instance.hook) === true;
          if (typeof ctx.onDispose === "function") {
            ctx.onDispose(() => {
              hookRegistered = false;
              instance.dispose();
              if (skipper === instance) skipper = null;
            });
          }
        } catch (error) {
          hookRegistered = false;
          skipper = null;
          try {
            if (ctx.diagnostics && typeof ctx.diagnostics.error === "function") {
              ctx.diagnostics.error("Runtime module failed to initialise.", error);
            }
          } catch {
          }
        }
      },
      dispose() {
        hookRegistered = false;
        if (skipper) {
          skipper.dispose();
          skipper = null;
        }
      },
      getStats() {
        if (!skipper) {
          return { hookRegistered, skipped: 0, basePumps: 0 };
        }
        const stats = skipper.getStats();
        return { hookRegistered, skipped: stats.skipped, basePumps: stats.basePumps };
      }
    };
  }
  var runtimeModule = createRuntimeModule();
  var runtimeModules = [runtimeModule];

  // src/optimisations/networking/server-state.js
  function readRateLimitQueue(win) {
    return readServerSendQueue(win);
  }
  function readRateLimit(win) {
    try {
      const value = win ? win.ServerSendRateLimit : void 0;
      if (typeof value === "number" && Number.isFinite(value) && value > 0) {
        return value;
      }
    } catch {
    }
    try {
      if (typeof ServerSendRateLimit !== "undefined") {
        const value = ServerSendRateLimit;
        if (typeof value === "number" && Number.isFinite(value) && value > 0) {
          return value;
        }
      }
    } catch {
    }
    return null;
  }

  // src/optimisations/networking/send-monitor.js
  var CHAT_KIND_COUNTERS = Object.freeze({
    Chat: "net.outbound.chat.kind.chat",
    Whisper: "net.outbound.chat.kind.whisper",
    Emote: "net.outbound.chat.kind.emote"
  });
  function createSendMonitor({ win, diagnostics, now, chatTracker = null }) {
    const clock = typeof now === "function" ? now : () => Date.now();
    let saturated = false;
    let queueMax = 0;
    let lastQueueSize = -1;
    let lastChatQueuedAt = null;
    function observe(args) {
      const type = args[0];
      diagnostics.counter("net.outbound.total");
      if (type === "ChatRoomChat") {
        diagnostics.counter("net.outbound.chat");
        const payload = args[1];
        const kind = payload && typeof payload === "object" ? payload.Type : void 0;
        if (kind === "Chat") {
          diagnostics.counter(CHAT_KIND_COUNTERS.Chat);
        } else if (kind === "Whisper") {
          diagnostics.counter(CHAT_KIND_COUNTERS.Whisper);
        } else if (kind === "Emote") {
          diagnostics.counter(CHAT_KIND_COUNTERS.Emote);
        }
        lastChatQueuedAt = clock();
        diagnostics.note("net.lastChatQueuedAt", lastChatQueuedAt);
      }
      const queue = readRateLimitQueue(win);
      if (!queue) return;
      const length = queue.length;
      if (length !== lastQueueSize) {
        lastQueueSize = length;
        diagnostics.note("net.queueSize", length);
      }
      if (length > queueMax) {
        queueMax = length;
        diagnostics.note("net.queueMax", queueMax);
      }
      if (length > 0) {
        if (saturated) return;
        const limit = readRateLimit(win);
        if (limit === null) return;
        saturated = true;
        diagnostics.counter("net.rateLimitEpisodes");
        diagnostics.event(
          `Outgoing queue is holding ${length} message(s) after a send; the game rate limit (${limit} messages per window) is full.`
        );
        diagnostics.warn(
          `Outgoing message queue is holding ${length} message(s): the game rate limit (${limit} messages per window) is full. BCO leaves queueing to the game and does not resend messages.`
        );
      } else if (saturated) {
        saturated = false;
      }
    }
    return {
      /**
       * ServerSend hook. The base call runs first, without a wrapper try/catch,
       * so base errors propagate unchanged. Observation is isolated afterwards.
       * @param {any[]} args
       * @param {(args: any[]) => any} next
       */
      hook(args, next) {
        if (saturated) {
          try {
            const before = readRateLimitQueue(win);
            if (!before || before.length === 0) saturated = false;
          } catch {
          }
        }
        const result = next(args);
        try {
          observe(args);
        } catch {
        }
        try {
          if (chatTracker && typeof chatTracker.trackSend === "function") {
            chatTracker.trackSend(args);
          }
        } catch {
        }
        return result;
      },
      getStats() {
        return { saturated, queueMax, lastChatQueuedAt };
      }
    };
  }

  // src/optimisations/networking/connection-monitor.js
  function createConnectionMonitor({ win, diagnostics, chatTracker = null }) {
    let connected = null;
    let disconnected = false;
    return {
      /** ServerConnect hook. @param {any[]} args @param {(args: any[]) => any} next */
      onConnect(args, next) {
        const result = next(args);
        try {
          diagnostics.counter("net.connects");
          if (disconnected) {
            diagnostics.counter("net.reconnects");
            diagnostics.event("Connection restored after a disconnect.");
          }
          disconnected = false;
          connected = true;
          diagnostics.note("net.connected", true);
        } catch {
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
        }
        const result = next(args);
        try {
          disconnected = true;
          connected = false;
          diagnostics.note("net.connected", false);
          diagnostics.counter("net.disconnects");
          const hadQueued = queueKnown && pending > 0;
          let chatPending = 0;
          if (chatTracker && typeof chatTracker.countAtRisk === "function") {
            try {
              chatPending = Number(chatTracker.countAtRisk()) || 0;
            } catch {
              chatPending = 0;
            }
          }
          if (hadQueued) {
            diagnostics.counter("net.disconnectQueued", pending);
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
            diagnostics.event(`Disconnected with ${eventParts.join(" and ")}.`);
            diagnostics.warn(
              `Connection lost while ${warnParts.join(" and ")}. BCO does not resend them automatically.`
            );
          }
        } catch {
        }
        return result;
      },
      /** ServerReconnecting hook. @param {any[]} args @param {(args: any[]) => any} next */
      onReconnecting(args, next) {
        const result = next(args);
        try {
          diagnostics.counter("net.reconnectAttempts");
          diagnostics.event("Socket reconnect attempt started.");
        } catch {
        }
        return result;
      },
      getStats() {
        return { connected, disconnected };
      }
    };
  }

  // src/optimisations/networking/echo-monitor.js
  var TRACKED_CHAT_TYPES = /* @__PURE__ */ new Set(["Chat", "Emote"]);
  var WHISPER_TYPE = "Whisper";
  function readPlayerMemberNumber(win) {
    try {
      const player = win && win.Player;
      if (player && typeof player === "object") {
        const value = player.MemberNumber;
        if (typeof value === "number" && Number.isFinite(value)) return value;
      }
    } catch {
    }
    try {
      if (typeof Player !== "undefined" && Player && typeof Player === "object") {
        const value = Player.MemberNumber;
        if (typeof value === "number" && Number.isFinite(value)) return value;
      }
    } catch {
    }
    return null;
  }
  function readMsgId(data) {
    try {
      if (!data || typeof data !== "object") return null;
      const dictionary = data.Dictionary;
      if (!Array.isArray(dictionary)) return null;
      let found = null;
      for (let i = 0; i < dictionary.length; i += 1) {
        const entry = dictionary[i];
        if (entry && typeof entry === "object" && entry.Tag === "MsgId" && typeof entry.MsgId === "string" && entry.MsgId.length > 0) {
          found = entry.MsgId;
        }
      }
      return found;
    } catch {
      return null;
    }
  }
  function createChatEchoTracker({ win, diagnostics, now, ttlMs } = {}) {
    const clock = typeof now === "function" ? now : () => Date.now();
    const cap = Number.isFinite(BCO_LIMITS.NET_PENDING_CHAT_MAX) && BCO_LIMITS.NET_PENDING_CHAT_MAX >= 1 ? Math.floor(BCO_LIMITS.NET_PENDING_CHAT_MAX) : 32;
    const defaultTtl = Number.isFinite(BCO_LIMITS.NET_PENDING_CHAT_TTL_MS) && BCO_LIMITS.NET_PENDING_CHAT_TTL_MS > 0 ? Math.floor(BCO_LIMITS.NET_PENDING_CHAT_TTL_MS) : 3e4;
    const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? Math.floor(ttlMs) : defaultTtl;
    const pending = [];
    let tracking = true;
    let disposed = false;
    const counter = (name, delta = 1) => {
      try {
        if (diagnostics && typeof diagnostics.counter === "function") diagnostics.counter(name, delta);
      } catch {
      }
    };
    const event = (message) => {
      try {
        if (diagnostics && typeof diagnostics.event === "function") diagnostics.event(message);
      } catch {
      }
    };
    const notePending = () => {
      try {
        if (diagnostics && typeof diagnostics.note === "function") {
          diagnostics.note("net.chat.pending", pending.length);
        }
      } catch {
      }
    };
    const readClock2 = () => {
      try {
        const value = Number(clock());
        return Number.isFinite(value) ? value : null;
      } catch {
        return null;
      }
    };
    function pruneExpired(nowMs) {
      if (disposed || !tracking || pending.length === 0) return 0;
      if (nowMs === void 0) nowMs = readClock2();
      if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) return 0;
      const oldest = pending[0];
      if (oldest.at !== null && nowMs - oldest.at < ttl) return 0;
      let expired = 0;
      let write = 0;
      for (let i = 0; i < pending.length; i += 1) {
        const entry = pending[i];
        if (entry.at !== null && nowMs - entry.at >= ttl && readMsgId(entry.data) !== null) {
          expired += 1;
          continue;
        }
        if (write !== i) pending[write] = entry;
        write += 1;
      }
      if (expired === 0) return 0;
      pending.length = write;
      counter("net.chat.unconfirmed", expired);
      event(
        `${expired} outbound chat message(s) left the ${ttl} ms confirmation window without a server echo.`
      );
      notePending();
      return expired;
    }
    function confirmEcho(echoId, sourceData) {
      for (let i = 0; i < pending.length; i += 1) {
        if (pending[i].data === sourceData) continue;
        if (readMsgId(pending[i].data) === echoId) {
          pending.splice(i, 1);
          counter("net.chat.confirmed");
          notePending();
          return true;
        }
      }
      return false;
    }
    return {
      get tracking() {
        return tracking;
      },
      get pendingCount() {
        return pending.length;
      },
      /**
       * Enable or disable pending tracking. The module disables it when the
       * ChatRoomMessage hook target is missing, so no false "unconfirmed"
       * counts can appear. Disabling also releases any pending references.
       *
       * @param {boolean} enabled
       */
      setTrackingEnabled(enabled) {
        tracking = enabled === true;
        if (!tracking) {
          pending.length = 0;
        }
        notePending();
      },
      /**
       * Called after a base ServerSend call returns. Adds a bounded pending
       * entry for tracked ChatRoomChat payloads. Never throws.
       *
       * @param {any[]} args
       */
      trackSend(args) {
        if (!tracking || disposed) return;
        if (!Array.isArray(args) || args[0] !== "ChatRoomChat") return;
        const data = args[1];
        if (!data || typeof data !== "object") return;
        const type = data.Type;
        if (typeof type !== "string") return;
        if (type === WHISPER_TYPE) {
          const self = readPlayerMemberNumber(win);
          let target = null;
          try {
            target = data.Target;
          } catch {
            target = null;
          }
          if (self === null || target !== self) return;
        } else if (!TRACKED_CHAT_TYPES.has(type)) {
          return;
        }
        let nowMs = null;
        try {
          const value = Number(clock());
          if (Number.isFinite(value)) nowMs = value;
        } catch {
          nowMs = null;
        }
        const at = nowMs;
        if (nowMs !== null && pending.length > 0) {
          const oldest = pending[0];
          if (oldest.at === null || nowMs - oldest.at >= ttl) pruneExpired(nowMs);
        }
        pending.push({ data, type, at });
        if (readMsgId(data) === null) {
          counter("net.chat.queued");
        }
        while (pending.length > cap) {
          pending.shift();
          counter("net.chat.unconfirmed");
          event(`An outbound chat message left the ${cap}-entry confirmation window without a server echo.`);
        }
        notePending();
      },
      /**
       * ChatRoomMessage hook (priority 0, read-only). Reads the echo metadata
       * before the base call, calls next(args) once so base errors propagate,
       * and updates counters only after the base call succeeded.
       *
       * @param {any[]} args
       * @param {(args: any[]) => any} next
       */
      onChatRoomMessageHook(args, next) {
        let echoId = null;
        let sourceData = null;
        if (tracking && !disposed) {
          try {
            const data = Array.isArray(args) ? args[0] : void 0;
            if (data && typeof data === "object" && typeof data.Sender === "number") {
              const self = readPlayerMemberNumber(win);
              if (self !== null && data.Sender === self) {
                echoId = readMsgId(data);
                sourceData = data;
              }
            }
          } catch {
            echoId = null;
            sourceData = null;
          }
        }
        const result = next(args);
        if (echoId !== null) {
          try {
            confirmEcho(echoId, sourceData);
          } catch {
          }
        }
        try {
          if (pending.length > 0) {
            let nowMs = null;
            try {
              const value = Number(clock());
              if (Number.isFinite(value)) nowMs = value;
            } catch {
              nowMs = null;
            }
            if (nowMs !== null) {
              const oldest = pending[0];
              if (oldest.at === null || nowMs - oldest.at >= ttl) pruneExpired(nowMs);
            }
          }
        } catch {
        }
        return result;
      },
      /**
       * Called after a base ServerDisconnect completes. Counts pending chat
       * messages that are at risk and returns the current pending count.
       * Pending entries stay so a later echo after reconnect can still confirm
       * them; nothing is resent or cleared here.
       *
       * @returns {number}
       */
      countAtRisk() {
        if (!tracking || disposed) return 0;
        try {
          pruneExpired();
        } catch {
        }
        const count = pending.length;
        if (count > 0) counter("net.chat.atRisk", count);
        return count;
      },
      /** Release every held payload reference and ignore later events. */
      dispose() {
        disposed = true;
        pending.length = 0;
        notePending();
      },
      getStats() {
        try {
          pruneExpired();
        } catch {
        }
        return {
          pending: pending.length,
          tracking: tracking && !disposed
        };
      }
    };
  }

  // src/optimisations/networking/index.js
  function createNetworkingModule() {
    let runtime = null;
    return {
      id: "networking",
      /**
       * @param {any} ctx
       */
      init(ctx) {
        try {
          const now = typeof ctx.now === "function" ? ctx.now : () => Date.now();
          const chatTracker = createChatEchoTracker({ win: ctx.win, diagnostics: ctx.diagnostics, now });
          const sendMonitor = createSendMonitor({ win: ctx.win, diagnostics: ctx.diagnostics, now, chatTracker });
          const connectionMonitor = createConnectionMonitor({ win: ctx.win, diagnostics: ctx.diagnostics, chatTracker });
          runtime = { sendMonitor, connectionMonitor, chatTracker };
          ctx.hook("ServerSend", 0, sendMonitor.hook);
          ctx.hook("ServerConnect", 0, connectionMonitor.onConnect);
          ctx.hook("ServerDisconnect", 0, connectionMonitor.onDisconnect);
          ctx.hook("ServerReconnecting", 0, connectionMonitor.onReconnecting);
          let echoTracked = false;
          try {
            echoTracked = ctx.hook("ChatRoomMessage", 0, chatTracker.onChatRoomMessageHook) === true;
          } catch {
            echoTracked = false;
          }
          chatTracker.setTrackingEnabled(echoTracked);
        } catch (err) {
          try {
            if (runtime && runtime.chatTracker) runtime.chatTracker.dispose();
          } catch {
          }
          runtime = null;
          try {
            ctx.diagnostics.error("Networking diagnostics module could not initialise.", err);
          } catch {
          }
        }
      },
      /** Release pending payload references when BCO is disposed. */
      dispose() {
        if (runtime && runtime.chatTracker) {
          try {
            runtime.chatTracker.dispose();
          } catch {
          }
        }
      },
      getStats() {
        if (!runtime) {
          return {
            saturated: false,
            connected: null,
            lastChatQueuedAt: null,
            chatPending: 0,
            echoTracking: false
          };
        }
        try {
          const send = runtime.sendMonitor.getStats();
          const connection = runtime.connectionMonitor.getStats();
          const echo = runtime.chatTracker.getStats();
          return {
            saturated: !!send.saturated,
            connected: connection.connected,
            lastChatQueuedAt: send.lastChatQueuedAt,
            chatPending: echo.pending,
            echoTracking: echo.tracking
          };
        } catch {
          return null;
        }
      }
    };
  }
  var networkingModule = createNetworkingModule();
  var networkingModules = [networkingModule];

  // src/optimisations/menus/appearance-map-cache.js
  var APPEARANCE_MAP_TARGET = "AssetGetAllAppearanceForCharacter";
  var CACHE_ID = "menu-cache.appearance";
  var CACHE_SCOPE = "room";
  function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }
  function copyMap(map) {
    const copy = /* @__PURE__ */ new Map();
    for (const [key, value] of map) {
      copy.set(key, Array.isArray(value) ? value.slice() : value);
    }
    return copy;
  }
  function estimateEntryBytes(key, map) {
    let references = 0;
    for (const value of map.values()) {
      references += Array.isArray(value) ? value.length : value === void 0 || value === null ? 0 : 1;
    }
    return key.length * 2 + 96 + map.size * 24 + references * 8;
  }
  function computeKey(win, char) {
    if (!win || !isObject(char)) return null;
    const assetTable = win.Asset;
    const currentModule = win.CurrentModule;
    const currentScreen = win.CurrentScreen;
    const getSpace = win.ChatSearchGetSpace;
    const isInChatRoom = win.ServerPlayerIsInChatRoom;
    if (!Array.isArray(assetTable)) return null;
    if (typeof char.AssetFamily !== "string" || !Array.isArray(char.Inventory)) return null;
    if (typeof currentModule !== "string" || typeof currentScreen !== "string") return null;
    if (typeof getSpace !== "function" || typeof isInChatRoom !== "function") return null;
    const space = getSpace.call(win);
    const inChatRoom = isInChatRoom.call(win);
    let inventorySignature = "";
    const inventory = char.Inventory;
    for (let i = 0; i < inventory.length; i++) {
      const item = inventory[i];
      if (!isObject(item) || typeof item.Group !== "string" || typeof item.Name !== "string") {
        return null;
      }
      inventorySignature += item.Group + "" + item.Name + "";
    }
    return {
      key: [
        char.AssetFamily,
        currentModule,
        currentScreen,
        String(space),
        inChatRoom ? "1" : "0",
        String(assetTable.length),
        inventorySignature
      ].join(""),
      assetTable
    };
  }
  function createAppearanceMapCache({
    win = null,
    limit = BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
    cacheManager = null,
    compat = null
  } = {}) {
    const maxEntries = Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES;
    let entries = [];
    let estimatedBytes = 0;
    let hits = 0;
    let misses = 0;
    let evictions = 0;
    let bypasses = 0;
    let disposed = false;
    let managerHandle = null;
    function reportToManager() {
      if (!managerHandle || typeof managerHandle.report !== "function") return;
      try {
        managerHandle.report(estimatedBytes, entries.length);
      } catch {
      }
    }
    function clearEntries() {
      entries = [];
      estimatedBytes = 0;
      reportToManager();
    }
    if (cacheManager && typeof cacheManager.register === "function") {
      try {
        managerHandle = cacheManager.register({
          id: CACHE_ID,
          category: CACHE_CATEGORIES.APPEARANCE,
          priority: CACHE_PRIORITIES.HOT,
          scope: CACHE_SCOPE,
          getStats: () => ({
            bytes: estimatedBytes,
            entries: entries.length,
            hits,
            misses,
            evictions,
            bypasses
          }),
          trimTo: () => {
            clearEntries();
          },
          clear: () => {
            clearEntries();
          }
        });
        if (!managerHandle) managerHandle = null;
      } catch {
        managerHandle = null;
      }
    }
    function lookup(key, assetTable) {
      for (let i = 0; i < entries.length; i++) {
        if (entries[i].key !== key || entries[i].assetTable !== assetTable) continue;
        const [entry] = entries.splice(i, 1);
        entries.push(entry);
        return entry;
      }
      return null;
    }
    return {
      target: APPEARANCE_MAP_TARGET,
      /**
       * Mod SDK hook callback.
       *
       * @this {unknown}
       * @param {unknown[]} args
       * @param {(args: unknown[]) => unknown} next
       */
      hook(args, next) {
        if (disposed) return next(args);
        if (!targetIsExclusive(compat, APPEARANCE_MAP_TARGET)) {
          bypasses += 1;
          return next(args);
        }
        let computed = null;
        try {
          computed = computeKey(win, args ? args[0] : void 0);
        } catch {
          computed = null;
        }
        if (computed === null) {
          bypasses += 1;
          return next(args);
        }
        const { key, assetTable } = computed;
        try {
          const entry = lookup(key, assetTable);
          if (entry !== null) {
            const copy = copyMap(entry.map);
            hits += 1;
            return copy;
          }
        } catch {
        }
        const result = next(args);
        misses += 1;
        try {
          if (result instanceof Map) {
            for (let i = entries.length - 1; i >= 0; i--) {
              if (entries[i].key === key) {
                estimatedBytes -= entries[i].bytes;
                entries.splice(i, 1);
              }
            }
            const bytes = estimateEntryBytes(key, result);
            entries.push({ key, assetTable, map: copyMap(result), bytes });
            estimatedBytes += bytes;
            if (entries.length > maxEntries) {
              const evicted = entries.shift();
              if (evicted) estimatedBytes -= evicted.bytes;
              evictions += 1;
            }
            if (estimatedBytes < 0) estimatedBytes = 0;
            reportToManager();
          }
        } catch {
        }
        return result;
      },
      /** Drop cached entries without touching counters or hook state. */
      clear() {
        clearEntries();
      },
      /** Clear entries and reset all stats. Idempotent. */
      dispose() {
        disposed = true;
        clearEntries();
        hits = 0;
        misses = 0;
        evictions = 0;
        bypasses = 0;
        if (managerHandle) {
          const handle = managerHandle;
          managerHandle = null;
          try {
            if (typeof handle.unregister === "function") handle.unregister();
          } catch {
          }
        }
      },
      getStats() {
        return {
          size: entries.length,
          limit: maxEntries,
          hits,
          misses,
          evictions,
          bypasses,
          estimatedBytes
        };
      }
    };
  }

  // src/optimisations/menus/inventory-sort.js
  var INVENTORY_SORT_TARGET = "DialogInventorySort";
  var COLLATOR_OPTIONS = Object.freeze({ numeric: true, sensitivity: "base" });
  function createInventorySortController({ win = null, compat = null } = {}) {
    let compare = null;
    let collatorReady = false;
    let fastSorts = 0;
    let delegated = 0;
    let disposed = false;
    function getCompare() {
      if (collatorReady) return compare;
      collatorReady = true;
      try {
        let intl = null;
        if (win && win.Intl && typeof win.Intl.Collator === "function") {
          intl = win.Intl;
        } else if (typeof Intl !== "undefined" && Intl && typeof Intl.Collator === "function") {
          intl = Intl;
        }
        if (intl) {
          const collator = new intl.Collator(void 0, COLLATOR_OPTIONS);
          if (collator && typeof collator.compare === "function") {
            compare = collator.compare.bind(collator);
          }
        }
      } catch {
        compare = null;
      }
      return compare;
    }
    return {
      target: INVENTORY_SORT_TARGET,
      /**
       * Mod SDK hook callback.
       *
       * @this {unknown}
       * @param {unknown[]} args
       * @param {(args: unknown[]) => unknown} next
       */
      hook(args, next) {
        if (disposed) return next(args);
        if (!targetIsExclusive(compat, INVENTORY_SORT_TARGET)) {
          delegated += 1;
          return next(args);
        }
        try {
          const list = win ? win.DialogInventory : void 0;
          if (Array.isArray(list)) {
            let allStringSortOrders = true;
            for (let i = 0; i < list.length; i++) {
              const item = list[i];
              if (!item || typeof item !== "object" || typeof item.SortOrder !== "string") {
                allStringSortOrders = false;
                break;
              }
            }
            if (allStringSortOrders) {
              const activeCompare = getCompare();
              if (activeCompare !== null) {
                list.sort((a, b) => activeCompare(a.SortOrder, b.SortOrder));
                fastSorts += 1;
                return void 0;
              }
            }
          }
        } catch {
          delegated += 1;
          return next(args);
        }
        delegated += 1;
        return next(args);
      },
      /** No cached entries; kept for symmetry with other controllers. */
      clear() {
      },
      /** Disable the fast path and reset stats. Idempotent. */
      dispose() {
        disposed = true;
        compare = null;
        collatorReady = false;
        fastSorts = 0;
        delegated = 0;
      },
      getStats() {
        return { fastSorts, delegated };
      }
    };
  }

  // src/optimisations/menus/replace-appearance.js
  var REPLACE_APPEARANCE_TARGET = "InventoryReplaceAppearance";
  var HELPER_CHARACTER_ID = "InventoryAllow";
  function isObject2(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }
  function itemsAreValid(items, assetTable) {
    if (!Array.isArray(items) || !Array.isArray(assetTable)) return false;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!isObject2(item) || !assetTable.includes(item.Asset)) return false;
    }
    return true;
  }
  function snapshotMatchesItems(items, snapshotInput, snapshotAssets) {
    if (!Array.isArray(items) || items.length !== snapshotInput.length || items.length !== snapshotAssets.length) {
      return false;
    }
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item !== snapshotInput[i]) return false;
      if (!isObject2(item)) return false;
      if (item.Asset !== snapshotAssets[i]) return false;
      if (!isObject2(item.Property)) return false;
      if (!Array.isArray(item.Color)) return false;
      const difficulty = item.Difficulty;
      if (typeof difficulty !== "number" || !Number.isFinite(difficulty)) return false;
      const craft = item.Craft;
      if (!(craft === void 0 || isObject2(craft))) return false;
    }
    return true;
  }
  var CACHE_ID2 = "menu-cache.replaceAppearance";
  var CACHE_SCOPE2 = "session";
  function createReplaceAppearanceController({
    win = null,
    cacheManager = null,
    compat = null
  } = {}) {
    let helperSnapshots = /* @__PURE__ */ new WeakMap();
    let trackedHelpers = /* @__PURE__ */ new WeakSet();
    let snapshotCount = 0;
    let estimatedBytes = 0;
    let fastPathHits = 0;
    let baseCalls = 0;
    let disposed = false;
    let managerHandle = null;
    function reportToManager() {
      if (!managerHandle || typeof managerHandle.report !== "function") return;
      try {
        managerHandle.report(estimatedBytes, snapshotCount);
      } catch {
      }
    }
    function clearSnapshots() {
      helperSnapshots = /* @__PURE__ */ new WeakMap();
      trackedHelpers = /* @__PURE__ */ new WeakSet();
      snapshotCount = 0;
      estimatedBytes = 0;
      reportToManager();
    }
    if (cacheManager && typeof cacheManager.register === "function") {
      try {
        managerHandle = cacheManager.register({
          id: CACHE_ID2,
          category: CACHE_CATEGORIES.APPEARANCE,
          priority: CACHE_PRIORITIES.HOT,
          scope: CACHE_SCOPE2,
          getStats: () => ({
            bytes: estimatedBytes,
            entries: snapshotCount,
            hits: fastPathHits,
            misses: baseCalls,
            evictions: 0
          }),
          trimTo: () => {
            clearSnapshots();
          },
          clear: () => {
            clearSnapshots();
          }
        });
        if (!managerHandle) managerHandle = null;
      } catch {
        managerHandle = null;
      }
    }
    return {
      target: REPLACE_APPEARANCE_TARGET,
      /**
       * Mod SDK hook callback.
       *
       * @this {unknown}
       * @param {unknown[]} args
       * @param {(args: unknown[]) => unknown} next
       */
      hook(args, next) {
        if (disposed) return next(args);
        const C = args ? args[0] : void 0;
        const items = args ? args[1] : void 0;
        const options = args ? args[2] : void 0;
        let assetTable = null;
        try {
          assetTable = win ? win.Asset : void 0;
        } catch {
          assetTable = null;
        }
        try {
          if (isObject2(C) && C.CharacterID === HELPER_CHARACTER_ID && Array.isArray(C.Appearance) && (options === void 0 || options === null) && Array.isArray(items) && Array.isArray(assetTable) && targetIsExclusive(compat, REPLACE_APPEARANCE_TARGET)) {
            const snapshot = helperSnapshots.get(C);
            if (snapshot && snapshot.assetTable === assetTable && snapshot.assetLength === assetTable.length && snapshot.assetFirst === assetTable[0] && snapshot.assetLast === assetTable[assetTable.length - 1] && snapshotMatchesItems(items, snapshot.input, snapshot.assets) && snapshotMatchesItems(C.Appearance, snapshot.output, snapshot.outputAssets)) {
              fastPathHits += 1;
              return void 0;
            }
          }
        } catch {
        }
        let eligible = false;
        try {
          eligible = isObject2(C) && C.CharacterID === HELPER_CHARACTER_ID && Array.isArray(C.Appearance) && (options === void 0 || options === null) && Array.isArray(items) && Array.isArray(assetTable) && itemsAreValid(items, assetTable);
        } catch {
          eligible = false;
        }
        baseCalls += 1;
        const result = next(args);
        if (eligible) {
          try {
            if (Array.isArray(C.Appearance)) {
              const assets = new Array(items.length);
              for (let i = 0; i < items.length; i++) assets[i] = items[i].Asset;
              const outputAssets = new Array(C.Appearance.length);
              for (let i = 0; i < C.Appearance.length; i++) {
                outputAssets[i] = isObject2(C.Appearance[i]) ? C.Appearance[i].Asset : void 0;
              }
              const previous = helperSnapshots.get(C);
              const previousBytes = previous && typeof previous.bytes === "number" ? previous.bytes : 0;
              const bytes = 256 + (items.length + C.Appearance.length) * 16;
              helperSnapshots.set(C, {
                input: items.slice(),
                output: C.Appearance.slice(),
                assets,
                outputAssets,
                assetTable,
                assetLength: assetTable.length,
                assetFirst: assetTable[0],
                assetLast: assetTable[assetTable.length - 1],
                bytes
              });
              if (!trackedHelpers.has(C)) {
                trackedHelpers.add(C);
                snapshotCount += 1;
              }
              estimatedBytes += bytes - previousBytes;
              if (estimatedBytes < 0) estimatedBytes = 0;
              reportToManager();
            }
          } catch {
          }
        }
        return result;
      },
      /** Drop helper snapshots without touching counters or hook state. */
      clear() {
        clearSnapshots();
      },
      /** Drop snapshots and reset stats. Idempotent. */
      dispose() {
        disposed = true;
        clearSnapshots();
        fastPathHits = 0;
        baseCalls = 0;
        if (managerHandle) {
          const handle = managerHandle;
          managerHandle = null;
          try {
            if (typeof handle.unregister === "function") handle.unregister();
          } catch {
          }
        }
      },
      getStats() {
        return { fastPathHits, baseCalls, estimatedBytes };
      }
    };
  }

  // src/optimisations/menus/index.js
  var MENU_CACHE_PRIORITY = 0;
  function createMenuCacheModule() {
    let win = null;
    let diagnostics = null;
    let appearance = null;
    let inventorySort = null;
    let replaceAppearance = null;
    let hooks = { appearanceMap: false, inventorySort: false, replaceAppearance: false };
    function reportError2(message, error) {
      try {
        if (diagnostics && typeof diagnostics.error === "function") {
          diagnostics.error(message, error);
        }
      } catch {
      }
    }
    function disposeSet(set) {
      if (!set) return;
      try {
        if (set.appearance) set.appearance.dispose();
      } catch {
      }
      try {
        if (set.inventorySort) set.inventorySort.dispose();
      } catch {
      }
      try {
        if (set.replaceAppearance) set.replaceAppearance.dispose();
      } catch {
      }
    }
    function disposeControllers() {
      const set = { appearance, inventorySort, replaceAppearance };
      appearance = null;
      inventorySort = null;
      replaceAppearance = null;
      hooks = { appearanceMap: false, inventorySort: false, replaceAppearance: false };
      disposeSet(set);
    }
    return {
      id: "menu-cache",
      init(ctx) {
        let localSet = null;
        try {
          disposeControllers();
          win = ctx && ctx.win ? ctx.win : null;
          diagnostics = ctx && ctx.diagnostics ? ctx.diagnostics : null;
          const cacheManager = ctx && ctx.caches ? ctx.caches : null;
          const compat = ctx && ctx.compat ? ctx.compat : null;
          appearance = createAppearanceMapCache({ win, cacheManager, compat });
          inventorySort = createInventorySortController({ win, compat });
          replaceAppearance = createReplaceAppearanceController({ win, cacheManager, compat });
          localSet = { appearance, inventorySort, replaceAppearance };
          hooks = { appearanceMap: false, inventorySort: false, replaceAppearance: false };
          const hookFn = ctx && typeof ctx.hook === "function" ? ctx.hook : null;
          const register = (target, controller, key) => {
            if (hookFn === null) return;
            try {
              const ok = hookFn.call(ctx, target, MENU_CACHE_PRIORITY, controller.hook);
              hooks[key] = ok === true;
            } catch (error) {
              hooks[key] = false;
              reportError2(`Menu cache hook '${target}' failed to register.`, error);
            }
          };
          register(APPEARANCE_MAP_TARGET, appearance, "appearanceMap");
          register(INVENTORY_SORT_TARGET, inventorySort, "inventorySort");
          register(REPLACE_APPEARANCE_TARGET, replaceAppearance, "replaceAppearance");
          if (ctx && typeof ctx.onDispose === "function") {
            const capturedSet = localSet;
            try {
              ctx.onDispose(() => {
                if (appearance === capturedSet.appearance) {
                  disposeControllers();
                } else {
                  disposeSet(capturedSet);
                }
              });
            } catch (error) {
              reportError2("Menu cache dispose cleanup could not be registered.", error);
            }
          }
        } catch (error) {
          disposeControllers();
          if (localSet) disposeSet(localSet);
          reportError2("Menu cache module failed to initialise.", error);
        }
      },
      dispose() {
        disposeControllers();
      },
      clearCache() {
        try {
          if (appearance) appearance.clear();
        } catch {
        }
        try {
          if (replaceAppearance) replaceAppearance.clear();
        } catch {
        }
      },
      getStats() {
        const appearanceStats = appearance ? appearance.getStats() : {
          size: 0,
          limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
          hits: 0,
          misses: 0,
          evictions: 0,
          bypasses: 0,
          estimatedBytes: 0
        };
        const sortStats = inventorySort ? inventorySort.getStats() : { fastSorts: 0, delegated: 0 };
        const replaceStats = replaceAppearance ? replaceAppearance.getStats() : { fastPathHits: 0, baseCalls: 0, estimatedBytes: 0 };
        return {
          hooks: {
            appearanceMap: hooks.appearanceMap === true,
            inventorySort: hooks.inventorySort === true,
            replaceAppearance: hooks.replaceAppearance === true
          },
          appearance: {
            size: appearanceStats.size,
            limit: appearanceStats.limit,
            hits: appearanceStats.hits,
            misses: appearanceStats.misses,
            evictions: appearanceStats.evictions,
            bypasses: appearanceStats.bypasses,
            estimatedBytes: appearanceStats.estimatedBytes
          },
          inventorySort: {
            fastSorts: sortStats.fastSorts,
            delegated: sortStats.delegated
          },
          replaceAppearance: {
            fastPathHits: replaceStats.fastPathHits,
            baseCalls: replaceStats.baseCalls,
            estimatedBytes: replaceStats.estimatedBytes
          }
        };
      }
    };
  }
  var menuCacheModules = [createMenuCacheModule()];

  // src/optimisations/preload/menu-preload.js
  var MENU_PREFETCH_TARGETS = Object.freeze([
    Object.freeze({ module: "Character", screen: "Appearance" }),
    Object.freeze({ module: "Character", screen: "Wardrobe" }),
    Object.freeze({ module: "Character", screen: "InformationSheet" }),
    Object.freeze({ module: "Character", screen: "Preference" }),
    Object.freeze({ file: "Assets/LayerNames.csv" }),
    Object.freeze({ file: "Assets/ColorGroups.csv" }),
    Object.freeze({ module: "Character", screen: "FriendList" }),
    Object.freeze({ module: "Character", screen: "Title" }),
    Object.freeze({ module: "Character", screen: "OnlineProfile" }),
    Object.freeze({ module: "Character", screen: "BackgroundSelection" }),
    Object.freeze({ module: "Character", screen: "Relog" })
  ]);
  function emptyStats() {
    return {
      started: false,
      finished: false,
      unavailable: false,
      prefetched: 0,
      deferred: 0,
      errors: 0,
      remaining: 0
    };
  }
  function readGameLoadPromise(win) {
    try {
      if (typeof GameReadyState !== "undefined" && GameReadyState && GameReadyState.load && typeof GameReadyState.load.then === "function") {
        return GameReadyState.load;
      }
    } catch {
    }
    try {
      const state = win && win.GameReadyState;
      if (state && state.load && typeof state.load.then === "function") return state.load;
    } catch {
    }
    return null;
  }
  function isScreenLoading(win) {
    try {
      if (win && typeof win.ScreenIsLoading === "boolean") return win.ScreenIsLoading;
    } catch {
    }
    try {
      return typeof ScreenIsLoading !== "undefined" && ScreenIsLoading === true;
    } catch {
      return false;
    }
  }
  function createMenuPreloadController({ win = null, targets = MENU_PREFETCH_TARGETS } = {}) {
    const stats = {
      started: false,
      finished: false,
      unavailable: false,
      prefetched: 0,
      deferred: 0,
      errors: 0
    };
    let queue = Array.isArray(targets) ? targets.slice() : [];
    let pending = null;
    let disposed = false;
    function cancelPending() {
      const entry = pending;
      pending = null;
      if (!entry || !win) return;
      try {
        if (entry.kind === "idle") {
          if (typeof win.cancelIdleCallback === "function") win.cancelIdleCallback(entry.handle);
        } else if (typeof win.clearTimeout === "function") {
          win.clearTimeout(entry.handle);
        }
      } catch {
      }
    }
    function scheduleTimeout(fn, delay) {
      if (disposed || !win || typeof win.setTimeout !== "function") return false;
      cancelPending();
      const entry = { kind: (
        /** @type {'timeout'} */
        "timeout"
      ), handle: null };
      pending = entry;
      try {
        const handle = win.setTimeout(() => {
          if (pending === entry) pending = null;
          if (!disposed) fn();
        }, delay);
        entry.handle = handle;
        return true;
      } catch {
        if (pending === entry) pending = null;
        return false;
      }
    }
    function stopWithoutWork() {
      queue = [];
      stats.finished = true;
    }
    function scheduleIdle() {
      if (disposed || stats.finished) return;
      if (queue.length === 0) {
        stats.finished = true;
        return;
      }
      if (win && typeof win.requestIdleCallback === "function") {
        cancelPending();
        const entry = { kind: (
          /** @type {'idle'} */
          "idle"
        ), handle: null };
        pending = entry;
        try {
          const handle = win.requestIdleCallback(
            () => {
              if (pending === entry) pending = null;
              if (!disposed) runStep();
            },
            { timeout: BCO_LIMITS.MENU_PRELOAD_IDLE_TIMEOUT_MS }
          );
          entry.handle = handle;
          return;
        } catch {
          if (pending === entry) pending = null;
        }
      }
      if (!scheduleTimeout(runStep, 0)) {
        stopWithoutWork();
      }
    }
    function runStep() {
      if (disposed || stats.finished) return;
      if (isScreenLoading(win)) {
        stats.deferred += 1;
        if (!scheduleTimeout(() => {
          if (!disposed) scheduleIdle();
        }, BCO_LIMITS.MENU_PRELOAD_BUSY_RETRY_MS)) {
          stopWithoutWork();
        }
        return;
      }
      if (queue.length === 0) {
        stats.finished = true;
        return;
      }
      const target = queue[0];
      const isFile = !!target && typeof target.file === "string";
      const isScreen = !!target && !isFile && typeof target.module === "string" && typeof target.screen === "string";
      if (!isFile && !isScreen) {
        queue.shift();
        stats.errors += 1;
        if (queue.length === 0) {
          stats.finished = true;
        } else {
          scheduleIdle();
        }
        return;
      }
      const fnName = isFile ? "TextPrefetchFile" : "TextPrefetch";
      if (!win || typeof win[fnName] !== "function") {
        stats.unavailable = true;
        stopWithoutWork();
        return;
      }
      queue.shift();
      try {
        if (isFile) {
          win.TextPrefetchFile(target.file);
        } else {
          win.TextPrefetch(target.module, target.screen);
        }
        stats.prefetched += 1;
      } catch {
        stats.errors += 1;
      }
      if (queue.length === 0) {
        stats.finished = true;
        return;
      }
      scheduleIdle();
    }
    function beginScheduling() {
      if (disposed) return;
      stats.started = true;
      if (queue.length === 0) {
        stats.finished = true;
        return;
      }
      scheduleIdle();
    }
    function scheduleFallbackStart() {
      if (disposed) return;
      if (!scheduleTimeout(beginScheduling, BCO_LIMITS.MENU_PRELOAD_START_DELAY_MS)) {
        stopWithoutWork();
      }
    }
    function start() {
      if (disposed) return;
      if (!win) {
        stats.unavailable = true;
        stopWithoutWork();
        return;
      }
      const load = readGameLoadPromise(win);
      if (load) {
        try {
          load.then(
            () => {
              if (!disposed) beginScheduling();
            },
            () => {
              if (!disposed) stopWithoutWork();
            }
          );
        } catch {
          scheduleFallbackStart();
        }
        return;
      }
      scheduleFallbackStart();
    }
    function dispose() {
      if (disposed) return;
      disposed = true;
      cancelPending();
      queue = [];
    }
    function getStats() {
      return {
        started: stats.started,
        finished: stats.finished,
        unavailable: stats.unavailable,
        prefetched: stats.prefetched,
        deferred: stats.deferred,
        errors: stats.errors,
        remaining: disposed ? 0 : queue.length
      };
    }
    return { start, dispose, getStats };
  }
  function createMenuPreloadModule() {
    let controller = null;
    return {
      id: "menu-preload",
      init(ctx) {
        let next = null;
        try {
          if (controller) controller.dispose();
          const win = ctx && ctx.win ? ctx.win : null;
          next = createMenuPreloadController({ win });
          controller = next;
          next.start();
          if (ctx && typeof ctx.onDispose === "function") {
            try {
              ctx.onDispose(() => {
                next.dispose();
              });
            } catch {
            }
          }
        } catch (error) {
          if (next) next.dispose();
          if (controller === next) controller = null;
          try {
            if (ctx && ctx.diagnostics && typeof ctx.diagnostics.error === "function") {
              ctx.diagnostics.error("Menu preload module failed to initialise.", error);
            }
          } catch {
          }
        }
      },
      dispose() {
        if (controller) controller.dispose();
      },
      getStats() {
        return controller ? controller.getStats() : emptyStats();
      }
    };
  }
  var menuPreloadModules = [createMenuPreloadModule()];

  // src/shared/warmup-scheduler.js
  function resolveNumber(value, fallback) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
  }
  function defaultNow(win) {
    try {
      if (win && win.performance && typeof win.performance.now === "function") {
        const value = win.performance.now();
        if (Number.isFinite(value)) return value;
      }
    } catch {
    }
    return Date.now();
  }
  function createWarmupScheduler({
    win = null,
    now = null,
    taskBudgetMs = BCO_LIMITS.WARMUP_TASK_BUDGET_MS,
    idleTimeoutMs = BCO_LIMITS.IMAGE_WARM_IDLE_TIMEOUT_MS,
    busyRetryMs = BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS,
    quietMs = BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS,
    minRemainingMs = BCO_LIMITS.WARMUP_IDLE_MIN_REMAINING_MS,
    isBusy = null,
    onUnavailable = null
  } = {}) {
    const clock = typeof now === "function" ? now : () => defaultNow(win);
    const budgetLimit = resolveNumber(taskBudgetMs, BCO_LIMITS.WARMUP_TASK_BUDGET_MS);
    const timeoutMs = resolveNumber(idleTimeoutMs, BCO_LIMITS.IMAGE_WARM_IDLE_TIMEOUT_MS);
    const retryMs = resolveNumber(busyRetryMs, BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS);
    const quietLimit = resolveNumber(quietMs, BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS);
    const minRemaining = resolveNumber(minRemainingMs, BCO_LIMITS.WARMUP_IDLE_MIN_REMAINING_MS);
    const busyCheck = typeof isBusy === "function" ? isBusy : null;
    const unavailableHandler = typeof onUnavailable === "function" ? onUnavailable : null;
    let disposed = false;
    let unavailable = false;
    let callback = null;
    let pending = null;
    let lastInteractionAt = null;
    let tasks = 0;
    let totalTaskMs = 0;
    let maxTaskMs = 0;
    let lastTaskMs = 0;
    let budgetExceeded = 0;
    let deferredInteraction = 0;
    let deferredBusy = 0;
    let deferredNoIdle = 0;
    let errors = 0;
    const listeners = [];
    function nowMs() {
      try {
        const value = Number(clock());
        return Number.isFinite(value) ? value : Date.now();
      } catch {
        return Date.now();
      }
    }
    function isBusyNow() {
      if (!busyCheck) return false;
      try {
        return busyCheck() === true;
      } catch {
        return false;
      }
    }
    function interactionRecent() {
      if (lastInteractionAt === null) return false;
      return nowMs() - lastInteractionAt < quietLimit;
    }
    function quietRemaining() {
      if (lastInteractionAt === null) return 0;
      const remaining = quietLimit - (nowMs() - lastInteractionAt);
      return remaining > 0 ? Math.ceil(remaining) : 0;
    }
    function markUnavailable() {
      if (unavailable) return;
      unavailable = true;
      if (unavailableHandler !== null) {
        try {
          unavailableHandler();
        } catch {
        }
      }
    }
    function cancelPending() {
      const entry = pending;
      pending = null;
      if (!entry || !win) return;
      try {
        if (entry.kind === "idle") {
          if (typeof win.cancelIdleCallback === "function") win.cancelIdleCallback(entry.handle);
        } else if (typeof win.clearTimeout === "function") {
          win.clearTimeout(entry.handle);
        }
      } catch {
      }
    }
    function scheduleWait(delay, reason) {
      if (disposed || unavailable) return false;
      if (pending !== null) return true;
      if (!win || typeof win.setTimeout !== "function") {
        markUnavailable();
        return false;
      }
      const entry = { kind: "timeout", reason, handle: null };
      pending = entry;
      try {
        entry.handle = win.setTimeout(() => {
          if (pending === entry) pending = null;
          if (!disposed && !unavailable) arm();
        }, Math.max(0, delay));
        return true;
      } catch {
        if (pending === entry) pending = null;
        markUnavailable();
        return false;
      }
    }
    function scheduleIdle() {
      if (disposed || unavailable) return false;
      if (pending !== null) return true;
      if (win && typeof win.requestIdleCallback === "function") {
        const entry = { kind: "idle", reason: "idle", handle: null };
        pending = entry;
        try {
          entry.handle = win.requestIdleCallback(
            (deadline) => {
              onIdle(entry, deadline);
            },
            { timeout: timeoutMs }
          );
          return true;
        } catch {
          if (pending === entry) pending = null;
        }
      }
      markUnavailable();
      return false;
    }
    function arm() {
      if (disposed || unavailable || callback === null || pending !== null) return false;
      if (isBusyNow()) {
        deferredBusy += 1;
        return scheduleWait(retryMs, "busy");
      }
      if (interactionRecent()) {
        deferredInteraction += 1;
        return scheduleWait(Math.max(1, quietRemaining()), "quiet");
      }
      return scheduleIdle();
    }
    function onIdle(entry, deadline) {
      if (pending === entry) pending = null;
      if (disposed || unavailable || callback === null) return;
      if (isBusyNow()) {
        deferredBusy += 1;
        scheduleWait(retryMs, "busy");
        return;
      }
      if (interactionRecent()) {
        deferredInteraction += 1;
        scheduleWait(Math.max(1, quietRemaining()), "quiet");
        return;
      }
      const didTimeout = !deadline || deadline.didTimeout === true;
      let remaining = 0;
      if (!didTimeout) {
        try {
          remaining = typeof deadline.timeRemaining === "function" ? Number(deadline.timeRemaining()) : 0;
        } catch {
          remaining = 0;
        }
        if (!Number.isFinite(remaining) || remaining < 0) remaining = 0;
      }
      if (didTimeout) {
        deferredNoIdle += 1;
        return;
      }
      if (remaining < minRemaining) {
        deferredNoIdle += 1;
        scheduleWait(retryMs, "noidle");
        return;
      }
      const budget = Math.min(budgetLimit, remaining);
      const current = callback;
      const start = nowMs();
      let more = false;
      try {
        more = current(budget, {
          didTimeout,
          timeRemaining: remaining,
          budgetMs: budget
        }) === true;
      } catch {
        errors += 1;
        more = false;
      }
      const elapsed = Math.max(0, nowMs() - start);
      tasks += 1;
      totalTaskMs += elapsed;
      lastTaskMs = elapsed;
      if (elapsed > maxTaskMs) maxTaskMs = elapsed;
      if (elapsed > budgetLimit) budgetExceeded += 1;
      if (disposed || unavailable) return;
      if (callback === current) {
        if (more) {
          arm();
        } else {
          callback = null;
        }
      }
    }
    function noteInteraction() {
      if (disposed) return;
      lastInteractionAt = nowMs();
      if (callback === null) return;
      if (pending !== null && (pending.kind === "idle" || pending.reason === "quiet")) {
        cancelPending();
      }
      if (pending === null && !unavailable) {
        deferredInteraction += 1;
        scheduleWait(Math.max(1, quietRemaining()), "quiet");
      }
    }
    function bindInteractionListeners() {
      const events = ["pointerdown", "keydown", "wheel", "touchstart"];
      let target = null;
      try {
        if (win && typeof win.addEventListener === "function") {
          target = win;
        } else if (win && win.document && typeof win.document.addEventListener === "function") {
          target = win.document;
        }
      } catch {
        target = null;
      }
      if (!target) return;
      for (const type of events) {
        const handler = () => noteInteraction();
        let options = { capture: true, passive: true };
        try {
          target.addEventListener(type, handler, options);
        } catch {
          try {
            options = true;
            target.addEventListener(type, handler, true);
          } catch {
            continue;
          }
        }
        listeners.push({ target, type, handler, options });
      }
    }
    function removeInteractionListeners() {
      while (listeners.length > 0) {
        const entry = listeners.pop();
        try {
          entry.target.removeEventListener(entry.type, entry.handler, entry.options);
        } catch {
        }
      }
    }
    bindInteractionListeners();
    return {
      /**
       * Request one idle slice for `runCallback`. Replaces the previous callback.
       * At most one idle callback or timer is pending at any time.
       *
       * @param {(budgetMs: number, meta: { didTimeout: boolean, timeRemaining: number, budgetMs: number }) => boolean} runCallback
       * @returns {boolean}
       */
      schedule(runCallback) {
        if (disposed || unavailable) return false;
        if (typeof runCallback !== "function") return false;
        callback = runCallback;
        if (pending !== null) return true;
        return arm();
      },
      /** Cancel the pending handle and forget the callback. Idempotent. */
      cancel() {
        cancelPending();
        callback = null;
      },
      noteInteraction,
      /** True when no user input happened within the quiet window. */
      isQuiet() {
        return !interactionRecent();
      },
      isUnavailable() {
        return unavailable;
      },
      getStats() {
        return {
          tasks,
          totalTaskMs,
          maxTaskMs,
          lastTaskMs,
          avgTaskMs: tasks > 0 ? totalTaskMs / tasks : 0,
          budgetExceeded,
          deferredInteraction,
          deferredBusy,
          deferredNoIdle,
          errors,
          unavailable,
          pendingKind: pending ? pending.kind : null,
          pendingReason: pending ? pending.reason : null
        };
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        cancelPending();
        callback = null;
        removeInteractionListeners();
        lastInteractionAt = null;
        tasks = 0;
        totalTaskMs = 0;
        maxTaskMs = 0;
        lastTaskMs = 0;
        budgetExceeded = 0;
        deferredInteraction = 0;
        deferredBusy = 0;
        deferredNoIdle = 0;
        errors = 0;
      }
    };
  }

  // src/optimisations/images/preview-url.js
  function isObject3(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }
  function isWarmablePreviewPath(url) {
    if (typeof url !== "string" || url.length === 0 || url.length > BCO_LIMITS.IMAGE_WARM_MAX_PREVIEW_URL_LENGTH) {
      return false;
    }
    if (!url.startsWith("Assets/") && !url.startsWith("Icons/")) return false;
    if (url.includes("\\") || url.includes("..") || url.includes("://")) return false;
    for (let i = 0; i < url.length; i++) {
      const code = url.charCodeAt(i);
      if (code < 32 || code === 127) return false;
    }
    return true;
  }
  function selectPreviewUrl(win, C, item) {
    if (!win || typeof win.AssetGetPreviewPath !== "function") return null;
    try {
      if (!item || typeof item !== "object") return null;
      const A = item.Asset;
      if (!isObject3(A)) return null;
      if (typeof A.Name !== "string" || A.Name.length === 0) return null;
      if (typeof win.CharacterAppearanceItemIsHidden === "function") {
        let hidden = false;
        try {
          const dynamicGroup = typeof A.DynamicGroupName === "string" && A.DynamicGroupName.length > 0 ? A.DynamicGroupName : isObject3(A.Group) && typeof A.Group.Name === "string" ? A.Group.Name : "";
          hidden = win.CharacterAppearanceItemIsHidden(A.Name, dynamicGroup) === true;
        } catch {
          hidden = false;
        }
        if (hidden) return null;
      }
      let basePath;
      try {
        basePath = win.AssetGetPreviewPath(A);
      } catch {
        return null;
      }
      if (typeof basePath !== "string" || basePath.length === 0) return null;
      if (basePath.includes("..") || basePath.includes("\\")) return null;
      let suffix = "";
      if (typeof A.DynamicPreviewImage === "function") {
        let dynamic;
        try {
          dynamic = A.DynamicPreviewImage(C);
        } catch {
          return null;
        }
        if (typeof dynamic !== "string") return null;
        suffix = dynamic;
      }
      const url = `${basePath}/${A.Name}${suffix}.png`;
      if (!isWarmablePreviewPath(url)) return null;
      return url;
    } catch {
      return null;
    }
  }

  // src/optimisations/images/image-warm.js
  var IMAGE_WARM_CACHE_ID = "image-warm.images";
  function resolveLimit2(value, fallback) {
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
  }
  function defaultNowMs(win) {
    try {
      if (win && win.performance && typeof win.performance.now === "function") {
        const value = win.performance.now();
        if (Number.isFinite(value)) return value;
      }
    } catch {
    }
    return Date.now();
  }
  function isValidUrl(url) {
    if (typeof url !== "string" || url.length === 0 || url.length > BCO_LIMITS.IMAGE_WARM_MAX_URL_LENGTH) {
      return false;
    }
    if (!url.startsWith("Assets/") && !url.startsWith("Icons/")) return false;
    if (url.includes("\\") || url.includes("..") || url.includes(":") || url.includes("//")) return false;
    for (let i = 0; i < url.length; i++) {
      const code = url.charCodeAt(i);
      if (code < 32 || code === 127) return false;
    }
    return true;
  }
  function isScreenLoading2(win) {
    try {
      if (win && typeof win.ScreenIsLoading === "boolean") return win.ScreenIsLoading;
    } catch {
    }
    try {
      return typeof ScreenIsLoading !== "undefined" && ScreenIsLoading === true;
    } catch {
      return false;
    }
  }
  function isDocumentHidden(win) {
    try {
      const doc = win && win.document;
      if (!doc) return false;
      if (doc.hidden === true) return true;
      if (doc.visibilityState === "hidden") return true;
    } catch {
    }
    return false;
  }
  function zeroStats({
    maxEntries,
    maxEstimatedBytes
  } = {}) {
    return {
      started: false,
      unavailable: false,
      pending: 0,
      warmed: 0,
      loaded: 0,
      failed: 0,
      timedOut: 0,
      skippedExisting: 0,
      skippedBudget: 0,
      deferred: 0,
      errors: 0,
      estimatedLoadedBytes: 0,
      trackLimit: resolveLimit2(maxEntries, BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES),
      tracked: 0,
      maxEstimatedBytes: resolveLimit2(maxEstimatedBytes, BCO_LIMITS.IMAGE_WARM_MAX_ESTIMATED_BYTES),
      selectionPending: 0,
      selectionCancelled: 0,
      taskSlices: 0,
      maxTaskMs: 0,
      avgTaskMs: 0,
      budgetExceeded: 0,
      deferredInteraction: 0,
      deferredBusy: 0,
      deferredNoIdle: 0
    };
  }
  function createImageWarmController({
    win = null,
    cacheManager = null,
    now = null,
    maxEntries = BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES,
    maxPending = BCO_LIMITS.IMAGE_WARM_MAX_PENDING,
    idleTimeoutMs = BCO_LIMITS.IMAGE_WARM_IDLE_TIMEOUT_MS,
    busyRetryMs = BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS,
    loadRetryMs = BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS,
    awaitTimeoutMs = BCO_LIMITS.IMAGE_WARM_AWAIT_TIMEOUT_MS,
    maxEstimatedBytes = BCO_LIMITS.IMAGE_WARM_MAX_ESTIMATED_BYTES,
    taskBudgetMs = BCO_LIMITS.WARMUP_TASK_BUDGET_MS,
    quietMs = BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS,
    minRemainingMs = BCO_LIMITS.WARMUP_IDLE_MIN_REMAINING_MS,
    selectBatchItems = BCO_LIMITS.WARMUP_SELECT_BATCH_ITEMS
  } = {}) {
    const trackLimit = resolveLimit2(maxEntries, BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES);
    const pendingLimit = resolveLimit2(maxPending, BCO_LIMITS.IMAGE_WARM_MAX_PENDING);
    const idleTimeout = resolveLimit2(idleTimeoutMs, BCO_LIMITS.IMAGE_WARM_IDLE_TIMEOUT_MS);
    const busyRetry = resolveLimit2(busyRetryMs, BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS);
    const loadRetry = resolveLimit2(loadRetryMs, BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS);
    const awaitTimeout = resolveLimit2(awaitTimeoutMs, BCO_LIMITS.IMAGE_WARM_AWAIT_TIMEOUT_MS);
    const byteCap = resolveLimit2(maxEstimatedBytes, BCO_LIMITS.IMAGE_WARM_MAX_ESTIMATED_BYTES);
    const taskBudget = Math.max(
      1,
      typeof taskBudgetMs === "number" && Number.isFinite(taskBudgetMs) && taskBudgetMs > 0 ? taskBudgetMs : BCO_LIMITS.WARMUP_TASK_BUDGET_MS
    );
    const quietWindow = resolveLimit2(quietMs, BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS);
    const minRemaining = resolveLimit2(minRemainingMs, BCO_LIMITS.WARMUP_IDLE_MIN_REMAINING_MS);
    const maxPerBuild = BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD;
    const maxSelectBatch = Math.max(1, resolveLimit2(selectBatchItems, BCO_LIMITS.WARMUP_SELECT_BATCH_ITEMS));
    const clock = typeof now === "function" ? now : () => defaultNowMs(win);
    let disposed = false;
    let started = false;
    let unavailable = false;
    let queue = [];
    let pendingSet = /* @__PURE__ */ new Set();
    let tracked = /* @__PURE__ */ new Map();
    let existingSeen = /* @__PURE__ */ new Set();
    let selection = null;
    let lastSelection = null;
    let activeContext = null;
    let selectBatch = maxSelectBatch;
    let awaitingUrl = null;
    let awaitingSince = 0;
    let awaitToken = 0;
    let awaitTimer = null;
    let warmed = 0;
    let loaded = 0;
    let failed = 0;
    let timedOut = 0;
    let skippedExisting = 0;
    let skippedBudget = 0;
    let errors = 0;
    let evictions = 0;
    let selectionCancelled = 0;
    let estimatedLoadedBytes = 0;
    let managerHandle = null;
    function nowMs() {
      try {
        const value = Number(clock());
        return Number.isFinite(value) ? value : Date.now();
      } catch {
        return Date.now();
      }
    }
    function hasLoader() {
      try {
        if (win && typeof win.DrawGetImage === "function") return true;
        if (win && win.DrawImageCache && typeof win.DrawImageCache.get === "function") return true;
      } catch {
      }
      return false;
    }
    function getCacheEntry(url) {
      try {
        const cache = win ? win.DrawImageCache : null;
        if (!cache) return null;
        const map = cache.cache;
        if (!map || typeof map.get !== "function") return null;
        return map.get(url) ?? null;
      } catch {
        errors += 1;
        return null;
      }
    }
    function gameHasUrl(url) {
      try {
        const cache = win ? win.DrawImageCache : null;
        if (!cache) return false;
        if (typeof cache.has === "function") return cache.has(url) === true;
        const map = cache.cache;
        if (map && typeof map.get === "function") return !!map.get(url);
        return false;
      } catch {
        errors += 1;
        return false;
      }
    }
    function entryIsPending(entry) {
      if (!entry) return false;
      try {
        if (typeof entry.isDoneLoading === "function") return entry.isDoneLoading() !== true;
        const loadedNow = typeof entry.isLoaded === "function" ? entry.isLoaded() === true : false;
        const failingNow = typeof entry.isFailing === "function" ? entry.isFailing() === true : false;
        if (loadedNow || failingNow) return false;
        if (typeof entry.isLoading === "function") return entry.isLoading() === true;
        if (entry.state === "loading" || entry.state === "uncached") return true;
        return false;
      } catch {
        errors += 1;
        return false;
      }
    }
    function callLoader(url) {
      try {
        if (win && typeof win.DrawGetImage === "function") {
          win.DrawGetImage(url);
          return true;
        }
        if (win && win.DrawImageCache && typeof win.DrawImageCache.get === "function") {
          win.DrawImageCache.get(url);
          return true;
        }
      } catch {
        return false;
      }
      return false;
    }
    function readModuleScreen() {
      try {
        if (!win) return null;
        const module = typeof win.CurrentModule === "string" ? win.CurrentModule : null;
        const screen = typeof win.CurrentScreen === "string" ? win.CurrentScreen : null;
        return { module, screen };
      } catch {
        return null;
      }
    }
    function selectionPendingCount() {
      if (!selection) return 0;
      const remaining = selection.limit - selection.index;
      return remaining > 0 ? remaining : 0;
    }
    function isContextCurrent() {
      if (!activeContext) return true;
      const ms = readModuleScreen();
      if (!ms || ms.module !== "Character" || ms.screen !== "Appearance") return false;
      if (selection !== null) {
        try {
          if (Array.isArray(win.DialogInventory) && win.DialogInventory !== selection.items) return false;
        } catch {
        }
      }
      return true;
    }
    function hasWorkToSchedule() {
      return selection !== null || queue.length > 0;
    }
    function clearQueue() {
      queue = [];
      pendingSet = /* @__PURE__ */ new Set();
    }
    function clearSelectionState(countCancelled) {
      if (selection !== null && countCancelled) {
        const remaining = selectionPendingCount();
        if (remaining > 0) selectionCancelled += remaining;
      }
      selection = null;
      lastSelection = null;
    }
    function reportManager() {
      if (!managerHandle) return;
      try {
        if (typeof managerHandle.report === "function") {
          managerHandle.report(estimatedLoadedBytes, tracked.size + queue.length + selectionPendingCount());
        }
      } catch {
      }
    }
    function unregisterManager() {
      const handle = managerHandle;
      managerHandle = null;
      if (!handle) return;
      try {
        if (typeof handle.unregister === "function") handle.unregister();
      } catch {
      }
    }
    function registerManager() {
      if (!cacheManager || typeof cacheManager.register !== "function") return;
      try {
        const handle = cacheManager.register({
          id: IMAGE_WARM_CACHE_ID,
          category: CACHE_CATEGORIES.IMAGES,
          priority: CACHE_PRIORITIES.SPECULATIVE,
          scope: "room",
          getStats: () => ({
            bytes: estimatedLoadedBytes,
            entries: tracked.size + queue.length + selectionPendingCount(),
            hits: 0,
            misses: 0,
            evictions
          }),
          trimTo: () => {
            dropWarmState(true);
          },
          clear: () => {
            dropWarmState(true);
          }
        });
        if (handle && typeof handle === "object") managerHandle = handle;
      } catch {
        managerHandle = null;
      }
    }
    function clearAwaitTimer(onlyToken) {
      const timer = awaitTimer;
      if (!timer) return;
      if (onlyToken !== void 0 && timer.token !== onlyToken) return;
      awaitTimer = null;
      if (!win || typeof win.clearTimeout !== "function") return;
      try {
        win.clearTimeout(timer.handle);
      } catch {
      }
    }
    function cancelAwaitWait() {
      awaitToken += 1;
      clearAwaitTimer();
      awaitingUrl = null;
      awaitingSince = 0;
    }
    function stopUnavailable() {
      if (disposed || unavailable) return;
      unavailable = true;
      scheduler.cancel();
      cancelAwaitWait();
      skippedBudget += queue.length;
      clearQueue();
      if (selection !== null) {
        const remaining = selectionPendingCount();
        if (remaining > 0) selectionCancelled += remaining;
      }
      selection = null;
      lastSelection = null;
      activeContext = null;
      reportManager();
    }
    function scheduleWork() {
      if (disposed || unavailable) return;
      if (scheduler.isUnavailable()) return;
      if (selection === null && queue.length === 0) return;
      if (selection === null && awaitingUrl !== null) return;
      started = true;
      scheduler.schedule(runSlice);
    }
    const scheduler = createWarmupScheduler({
      win,
      now: clock,
      taskBudgetMs: taskBudget,
      idleTimeoutMs: idleTimeout,
      busyRetryMs: busyRetry,
      quietMs: quietWindow,
      minRemainingMs: minRemaining,
      isBusy: () => isScreenLoading2(win) || isDocumentHidden(win),
      onUnavailable: () => stopUnavailable()
    });
    function refreshOutcomes() {
      if (tracked.size === 0) return;
      let changed = false;
      for (const [url, record] of tracked) {
        if (record.status !== "started") continue;
        const entry = getCacheEntry(url);
        if (!entry) continue;
        let loadedNow = false;
        let failedNow = false;
        try {
          if (typeof entry.isLoaded === "function") loadedNow = entry.isLoaded() === true;
          if (typeof entry.isFailing === "function") failedNow = entry.isFailing() === true;
          if (!loadedNow && !failedNow && typeof entry.isLoaded !== "function" && typeof entry.isFailing !== "function") {
            if (entry.state === "loaded") loadedNow = true;
            else if (entry.state === "failed") failedNow = true;
            else if (typeof entry.isDoneLoading === "function" && entry.isDoneLoading() === true) loadedNow = true;
          }
        } catch {
          errors += 1;
          continue;
        }
        if (loadedNow) {
          record.status = "loaded";
          loaded += 1;
          changed = true;
          try {
            const data = entry.data;
            const width = data ? data.width : 0;
            const height = data ? data.height : 0;
            if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
              const bytes = width * height * 4;
              estimatedLoadedBytes = Math.min(byteCap, estimatedLoadedBytes + bytes);
            }
          } catch {
            errors += 1;
          }
        } else if (failedNow) {
          record.status = "failed";
          failed += 1;
          changed = true;
        }
      }
      if (changed) reportManager();
      settleAwaitIfResolved();
    }
    function settleAwaitIfResolved() {
      if (disposed || awaitingUrl === null) return false;
      const record = tracked.get(awaitingUrl);
      if (record && record.status === "started") return false;
      clearAwaitTimer();
      awaitToken += 1;
      awaitingUrl = null;
      awaitingSince = 0;
      reportManager();
      if (!disposed && !unavailable && hasWorkToSchedule()) scheduleWork();
      return true;
    }
    function dropWarmState(countEviction) {
      scheduler.cancel();
      cancelAwaitWait();
      if (countEviction && tracked.size > 0) evictions += tracked.size;
      clearQueue();
      clearSelectionState(false);
      tracked = /* @__PURE__ */ new Map();
      existingSeen = /* @__PURE__ */ new Set();
      estimatedLoadedBytes = 0;
      activeContext = null;
      reportManager();
    }
    function rememberExisting(url) {
      if (existingSeen.size < trackLimit) existingSeen.add(url);
    }
    function invalidateStaleContext() {
      scheduler.cancel();
      cancelAwaitWait();
      clearQueue();
      clearSelectionState(true);
      activeContext = null;
      reportManager();
    }
    function runSelectionSlice(budgetMs) {
      const current = selection;
      if (!current) return;
      const sliceStart = nowMs();
      const batchTarget = Math.max(1, Math.min(maxSelectBatch, selectBatch));
      const budget = Math.max(0.5, Number.isFinite(budgetMs) ? budgetMs : taskBudget);
      const sliceUrls = [];
      let inspected = 0;
      let timeLimited = false;
      while (current.index < current.limit && inspected < batchTarget) {
        let result = null;
        try {
          result = selectPreviewUrl(win, current.C, current.items[current.index]);
        } catch {
          result = null;
        }
        current.index += 1;
        inspected += 1;
        if (result !== null && !current.seen.has(result)) {
          current.seen.add(result);
          sliceUrls.push(result);
        }
        if (current.index >= current.limit) break;
        if (inspected < batchTarget && nowMs() - sliceStart >= budget) {
          timeLimited = true;
          break;
        }
      }
      if (sliceUrls.length > 0) enqueue(sliceUrls);
      const elapsed = Math.max(0, nowMs() - sliceStart);
      if (elapsed > taskBudget) {
        selectBatch = Math.max(1, Math.floor(selectBatch / 2));
      } else if (!timeLimited && inspected >= batchTarget && elapsed <= taskBudget / 2) {
        selectBatch = Math.min(maxSelectBatch, selectBatch + 1);
      }
      if (current.index >= current.limit) {
        const context = activeContext;
        lastSelection = {
          items: current.items,
          C: current.C,
          focusGroup: current.focusGroup,
          module: context ? context.module : null,
          screen: context ? context.screen : null
        };
        selection = null;
      }
      reportManager();
    }
    function beginAwait(url, entry) {
      awaitingUrl = url;
      awaitingSince = nowMs();
      const token = ++awaitToken;
      let attached = false;
      try {
        if (typeof entry.loaded === "function") {
          const promise = entry.loaded();
          if (promise && typeof promise.then === "function") {
            attached = true;
            try {
              promise.then(
                () => onAwaitSettled(token),
                () => onAwaitSettled(token)
              );
            } catch {
              attached = false;
            }
          }
        }
      } catch {
        attached = false;
      }
      if (attached) {
        if (awaitTimeout > 0 && win && typeof win.setTimeout === "function") {
          try {
            const handle = win.setTimeout(() => {
              if (awaitTimer && awaitTimer.token === token) awaitTimer = null;
              if (token === awaitToken) onAwaitTimeout(token);
            }, awaitTimeout);
            awaitTimer = { kind: "timeout", handle, token };
          } catch {
            awaitTimer = null;
          }
        }
      } else {
        scheduleLoadRetry(token, loadRetry);
      }
    }
    function scheduleLoadRetry(token, delay) {
      if (disposed || token !== awaitToken) return;
      if (!win || typeof win.setTimeout !== "function") {
        onAwaitTimeout(token);
        return;
      }
      try {
        const handle = win.setTimeout(() => {
          if (awaitTimer && awaitTimer.token === token) awaitTimer = null;
          if (token !== awaitToken) return;
          onAwaitRetry(token);
        }, Math.max(0, delay));
        awaitTimer = { kind: "retry", handle, token };
      } catch {
        onAwaitTimeout(token);
      }
    }
    function onAwaitRetry(token) {
      if (disposed || token !== awaitToken || awaitingUrl === null) return;
      refreshOutcomes();
      if (disposed || token !== awaitToken || awaitingUrl === null) return;
      const url = awaitingUrl;
      const record = tracked.get(url);
      if (!record || record.status !== "started") {
        finishAwait(token);
        return;
      }
      const entry = getCacheEntry(url);
      if (!entry || !entryIsPending(entry)) {
        refreshOutcomes();
        finishAwait(token);
        return;
      }
      if (awaitTimeout > 0 && nowMs() - awaitingSince >= awaitTimeout) {
        onAwaitTimeout(token);
        return;
      }
      scheduleLoadRetry(token, loadRetry);
    }
    function onAwaitSettled(token) {
      if (disposed || token !== awaitToken) return;
      refreshOutcomes();
      finishAwait(token);
    }
    function finishAwait(token) {
      if (token !== awaitToken) return;
      clearAwaitTimer(token);
      awaitingUrl = null;
      awaitingSince = 0;
      reportManager();
      if (!disposed && !unavailable && hasWorkToSchedule()) scheduleWork();
    }
    function onAwaitTimeout(token) {
      if (disposed || token !== awaitToken) return;
      clearAwaitTimer(token);
      const url = awaitingUrl;
      awaitingUrl = null;
      awaitingSince = 0;
      awaitToken += 1;
      if (url !== null) {
        const record = tracked.get(url);
        if (record && record.status === "started") {
          record.status = "timedout";
          timedOut += 1;
        }
      }
      reportManager();
      if (!disposed && !unavailable && hasWorkToSchedule()) scheduleWork();
    }
    function runSlice(budgetMs) {
      if (disposed) return false;
      refreshOutcomes();
      if (activeContext !== null && !isContextCurrent()) {
        invalidateStaleContext();
        return false;
      }
      if (selection !== null) {
        runSelectionSlice(budgetMs);
        if (selection !== null) return true;
        return hasWorkToSchedule();
      }
      if (awaitingUrl !== null) return false;
      if (queue.length === 0) return false;
      return warmOneUrl();
    }
    function warmOneUrl() {
      if (queue.length === 0) return false;
      if (!hasLoader()) {
        stopUnavailable();
        return false;
      }
      if (estimatedLoadedBytes >= byteCap) {
        skippedBudget += queue.length;
        clearQueue();
        reportManager();
        return false;
      }
      if (tracked.size >= trackLimit) {
        skippedBudget += queue.length;
        clearQueue();
        reportManager();
        return false;
      }
      const url = queue.shift();
      pendingSet.delete(url);
      if (gameHasUrl(url)) {
        skippedExisting += 1;
        rememberExisting(url);
        reportManager();
        return hasWorkToSchedule();
      }
      tracked.set(url, { status: "started" });
      warmed += 1;
      reportManager();
      if (!callLoader(url)) {
        errors += 1;
        const record2 = tracked.get(url);
        if (record2) record2.status = "failed";
        failed += 1;
        reportManager();
        return hasWorkToSchedule();
      }
      const entry = getCacheEntry(url);
      refreshOutcomes();
      const record = tracked.get(url);
      if (record && record.status === "started" && entry && entryIsPending(entry)) {
        beginAwait(url, entry);
        return false;
      }
      awaitingUrl = null;
      awaitingSince = 0;
      return hasWorkToSchedule();
    }
    function requestSelection(request) {
      if (disposed || unavailable || scheduler.isUnavailable()) return false;
      if (!request || typeof request !== "object") return false;
      const items = request.items;
      if (!win || typeof win.AssetGetPreviewPath !== "function") return false;
      if (!Array.isArray(items) || items.length === 0) return false;
      const ms = readModuleScreen();
      if (!ms || ms.module !== "Character" || ms.screen !== "Appearance") return false;
      const C = request.C;
      const focusGroup = typeof request.focusGroup === "string" && request.focusGroup.length > 0 ? request.focusGroup : null;
      if (selection !== null) {
        if (selection.items === items && selection.C === C && selection.focusGroup === focusGroup) {
          scheduleWork();
          return false;
        }
      } else if (lastSelection !== null && lastSelection.items === items && lastSelection.C === C && lastSelection.focusGroup === focusGroup && lastSelection.module === ms.module && lastSelection.screen === ms.screen) {
        scheduleWork();
        return false;
      }
      if (selection !== null) {
        const remaining = selectionPendingCount();
        if (remaining > 0) selectionCancelled += remaining;
        selection = null;
      }
      lastSelection = null;
      const previousContext = activeContext;
      if (previousContext !== null) {
        const groupChanged = previousContext.focusGroup !== null && focusGroup !== null && previousContext.focusGroup !== focusGroup;
        const screenChanged = previousContext.module !== ms.module || previousContext.screen !== ms.screen;
        if (groupChanged || screenChanged) {
          clearQueue();
        }
      }
      activeContext = { module: ms.module, screen: ms.screen, focusGroup };
      selection = {
        C,
        items,
        focusGroup,
        index: 0,
        limit: Math.min(items.length, maxPerBuild),
        seen: /* @__PURE__ */ new Set()
      };
      selectBatch = maxSelectBatch;
      reportManager();
      scheduleWork();
      return true;
    }
    function enqueue(urls) {
      if (disposed || unavailable || scheduler.isUnavailable()) return 0;
      if (!urls || typeof urls === "string") return 0;
      let added = 0;
      try {
        const iterator = urls[Symbol.iterator];
        if (typeof iterator !== "function") return 0;
      } catch {
        return 0;
      }
      try {
        for (const url of urls) {
          if (disposed || unavailable) break;
          if (!isValidUrl(url)) continue;
          if (pendingSet.has(url) || tracked.has(url) || existingSeen.has(url)) continue;
          if (gameHasUrl(url)) {
            skippedExisting += 1;
            rememberExisting(url);
            continue;
          }
          if (estimatedLoadedBytes >= byteCap) {
            skippedBudget += 1;
            continue;
          }
          if (queue.length >= pendingLimit) {
            skippedBudget += 1;
            continue;
          }
          if (tracked.size + queue.length >= trackLimit) {
            skippedBudget += 1;
            continue;
          }
          queue.push(url);
          pendingSet.add(url);
          added += 1;
        }
      } catch {
      }
      if (added > 0) reportManager();
      return added;
    }
    function start() {
      if (disposed || unavailable || scheduler.isUnavailable()) return;
      if (activeContext !== null && !isContextCurrent()) {
        invalidateStaleContext();
        return;
      }
      if (selection === null && queue.length === 0) return;
      scheduleWork();
    }
    function clearPending() {
      scheduler.cancel();
      cancelAwaitWait();
      clearQueue();
      clearSelectionState(false);
      reportManager();
    }
    function dispose() {
      if (disposed) return;
      disposed = true;
      scheduler.dispose();
      cancelAwaitWait();
      clearQueue();
      selection = null;
      lastSelection = null;
      activeContext = null;
      tracked = /* @__PURE__ */ new Map();
      existingSeen = /* @__PURE__ */ new Set();
      estimatedLoadedBytes = 0;
      unregisterManager();
      started = false;
      unavailable = false;
      warmed = 0;
      loaded = 0;
      failed = 0;
      timedOut = 0;
      skippedExisting = 0;
      skippedBudget = 0;
      errors = 0;
      evictions = 0;
      selectionCancelled = 0;
      selectBatch = maxSelectBatch;
    }
    function getStats() {
      if (disposed) {
        return zeroStats({ maxEntries: trackLimit, maxEstimatedBytes: byteCap });
      }
      refreshOutcomes();
      const sched = scheduler.getStats();
      const deferred = sched.deferredInteraction + sched.deferredBusy + sched.deferredNoIdle;
      return {
        started,
        unavailable: unavailable || sched.unavailable,
        pending: queue.length,
        warmed,
        loaded,
        failed,
        timedOut,
        skippedExisting,
        skippedBudget,
        deferred,
        errors: errors + sched.errors,
        estimatedLoadedBytes,
        trackLimit,
        tracked: tracked.size,
        maxEstimatedBytes: byteCap,
        selectionPending: selectionPendingCount(),
        selectionCancelled,
        taskSlices: sched.tasks,
        maxTaskMs: sched.maxTaskMs,
        avgTaskMs: sched.avgTaskMs,
        budgetExceeded: sched.budgetExceeded,
        deferredInteraction: sched.deferredInteraction,
        deferredBusy: sched.deferredBusy,
        deferredNoIdle: sched.deferredNoIdle
      };
    }
    registerManager();
    return { requestSelection, enqueue, start, clearPending, dispose, getStats };
  }

  // src/optimisations/warmup/warmup.js
  var WARMUP_TARGET = "DialogInventoryBuild";
  var WARMUP_PRIORITY = 0;
  function emptyStats2() {
    return {
      started: false,
      unavailable: false,
      pending: 0,
      warmed: 0,
      loaded: 0,
      failed: 0,
      timedOut: 0,
      skippedExisting: 0,
      skippedBudget: 0,
      deferred: 0,
      errors: 0,
      estimatedLoadedBytes: 0,
      trackLimit: BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES,
      tracked: 0,
      maxEstimatedBytes: BCO_LIMITS.IMAGE_WARM_MAX_ESTIMATED_BYTES,
      selectionPending: 0,
      selectionCancelled: 0,
      taskSlices: 0,
      maxTaskMs: 0,
      avgTaskMs: 0,
      budgetExceeded: 0,
      deferredInteraction: 0,
      deferredBusy: 0,
      deferredNoIdle: 0
    };
  }
  function createWarmupModule() {
    let controller = null;
    let hookRegistered = false;
    function reportError2(diagnostics, message, error) {
      try {
        if (diagnostics && typeof diagnostics.error === "function") {
          diagnostics.error(message, error);
        }
      } catch {
      }
    }
    function disposeController() {
      const current = controller;
      controller = null;
      hookRegistered = false;
      if (current) {
        try {
          current.dispose();
        } catch {
        }
      }
    }
    return {
      id: "warmup",
      init(ctx) {
        let localController = null;
        try {
          disposeController();
          const win = ctx && ctx.win ? ctx.win : null;
          const diagnostics = ctx && ctx.diagnostics ? ctx.diagnostics : null;
          const cacheManager = ctx && ctx.caches ? ctx.caches : null;
          localController = createImageWarmController({
            win,
            cacheManager
          });
          controller = localController;
          hookRegistered = false;
          const hookFn = ctx && typeof ctx.hook === "function" ? ctx.hook : null;
          if (hookFn !== null) {
            const hookCallback = function bcoWarmupDialogInventoryBuild(args, next) {
              const result = next(args);
              try {
                if (controller !== localController) return result;
                if (!win) return result;
                if (win.CurrentModule !== "Character" || win.CurrentScreen !== "Appearance") {
                  return result;
                }
                let inventory;
                try {
                  inventory = win.DialogInventory;
                } catch {
                  return result;
                }
                if (!Array.isArray(inventory) || inventory.length === 0) return result;
                if (typeof win.AssetGetPreviewPath !== "function") return result;
                let focusGroup = null;
                try {
                  const group = Array.isArray(args) ? args[1] : void 0;
                  if (group && typeof group === "object" && typeof group.Name === "string") {
                    focusGroup = group.Name;
                  } else if (typeof group === "string" && group.length > 0) {
                    focusGroup = group;
                  }
                } catch {
                  focusGroup = null;
                }
                const C = Array.isArray(args) ? args[0] : void 0;
                if (typeof localController.requestSelection === "function") {
                  localController.requestSelection({ C, items: inventory, focusGroup });
                }
              } catch {
              }
              return result;
            };
            try {
              const ok = hookFn.call(ctx, WARMUP_TARGET, WARMUP_PRIORITY, hookCallback);
              hookRegistered = ok === true;
            } catch (error) {
              hookRegistered = false;
              reportError2(diagnostics, `Warmup hook '${WARMUP_TARGET}' failed to register.`, error);
            }
          }
          if (ctx && typeof ctx.onDispose === "function") {
            try {
              ctx.onDispose(() => {
                if (controller === localController) {
                  disposeController();
                } else {
                  try {
                    localController.dispose();
                  } catch {
                  }
                }
              });
            } catch (error) {
              reportError2(diagnostics, "Warmup dispose cleanup could not be registered.", error);
            }
          }
        } catch (error) {
          try {
            if (localController) localController.dispose();
          } catch {
          }
          if (controller === localController) {
            controller = null;
            hookRegistered = false;
          }
          reportError2(ctx && ctx.diagnostics, "Warmup module failed to initialise.", error);
        }
      },
      dispose() {
        disposeController();
      },
      clearCache() {
        try {
          if (controller) controller.clearPending();
        } catch {
        }
      },
      getStats() {
        if (!controller) return { ...emptyStats2(), hookRegistered };
        let base = null;
        try {
          base = controller.getStats();
        } catch {
          base = null;
        }
        if (!base || typeof base !== "object") {
          return { ...emptyStats2(), hookRegistered };
        }
        return { hookRegistered, ...base };
      }
    };
  }
  var warmupModules = [createWarmupModule()];

  // src/entry/userscript.js
  var modules = [
    ...chatModules,
    ...memoryModules,
    ...renderingModules,
    ...runtimeModules,
    ...networkingModules,
    ...menuCacheModules,
    ...menuPreloadModules,
    ...warmupModules
  ];
  void startBco({ modules });
})();
