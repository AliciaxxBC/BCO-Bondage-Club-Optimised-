// ==UserScript==
// @name         BCO - Bondage Club Optimised
// @namespace    https://github.com/AliciaxxBC/BCO-Bondage-Club-Optimised-
// @version      1.8.0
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
  var BCO_VERSION = "1.8.0";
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
    CHAT_RESTORE_VISIBLE_MS: 6e3,
    /** Maximum entries in the bounded fragmentText wrap cache. */
    RENDER_TEXT_CACHE_ENTRIES: 2048,
    /** Maximum entries in the bounded GetWrapTextSize result-font cache. */
    RENDER_WRAP_SIZE_CACHE_ENTRIES: 2048,
    /** Maximum outbound chat payloads tracked while waiting for a server echo. */
    NET_PENDING_CHAT_MAX: 32,
    /** Lazy expiry (ms) for emitted pending chat entries that still have no echo. */
    NET_PENDING_CHAT_TTL_MS: 3e4,
    /** Maximum Online-* character entries BCO keeps cached across normal room leaves. */
    ONLINE_CHARACTER_CACHE_LIMIT: 128,
    /** Maximum cached AssetGetAllAppearanceForCharacter result maps. */
    MENU_APPEARANCE_CACHE_ENTRIES: 16,
    /** Soft total budget (bytes) for BCO-managed warm caches (300 MiB headroom). */
    CACHE_BUDGET_BYTES: 300 * 1024 * 1024,
    /** Soft category budget (bytes): menu and inventory metadata. */
    CACHE_MENU_BUDGET_BYTES: 120 * 1024 * 1024,
    /** Soft category budget (bytes): appearance and asset lookup data. */
    CACHE_APPEARANCE_BUDGET_BYTES: 120 * 1024 * 1024,
    /** Soft category budget (bytes): text and layout preparation. */
    CACHE_TEXT_BUDGET_BYTES: 60 * 1024 * 1024,
    /** Under budget pressure, evict down to this fraction of the total budget. */
    CACHE_EVICT_TARGET_RATIO: 0.9,
    /** Maximum age (ms) of the addon-hook compatibility cache before a lazy refresh. */
    ADDON_COMPAT_REFRESH_MS: 2e3,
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
        const key = typeof name === "string" ? name : String(name);
        const current = counters.get(key);
        const step = delta === 1 ? 1 : Number.isFinite(delta) ? delta : 1;
        if (current !== void 0) {
          counters.set(key, current + step);
          return;
        }
        if (counters.size >= keyLimit) return;
        counters.set(key, step);
      },
      /**
       * @param {string} name
       * @param {unknown} value
       */
      note(name, value) {
        const key = typeof name === "string" ? name : String(name);
        if (state.size >= keyLimit && !state.has(key)) return;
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
      purpose: "Retire or protect chat messages after the base append in bounded batches",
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
    CharacterLoadEffect: Object.freeze({
      module: "menu-cache",
      purpose: "Reuse the InventoryAllow helper Effect and Attribute results only for an unchanged helper appearance snapshot",
      dependencies: Object.freeze(["InventoryAllow helper character", "Character.IsPlayer", "Item.Property", "Item.Asset"])
    }),
    PoseRefresh: Object.freeze({
      module: "menu-cache",
      purpose: "Reuse the InventoryAllow helper pose mappings only for an unchanged helper appearance and pose input snapshot",
      dependencies: Object.freeze(["InventoryAllow helper character", "Character.ActivePose", "Character.PoseMapping", "Item.Property", "Item.Asset", "PoseRecord", "PoseFemale3DCG"])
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
  function createHookManager({ win, api, diagnostics, lightHooks = false }) {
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
      const isolatedHook = function bcoIsolatedHook(args, next) {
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
      const lightHook = function bcoLightHook(args, next) {
        if (record.state === "disabled") return next(args);
        return callback.call(this, args, next);
      };
      const wrapped = lightHooks === true ? lightHook : isolatedHook;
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
    TEXT: "text"
  });
  var CACHE_PRIORITIES = Object.freeze({
    SPECULATIVE: 1,
    NORMAL: 2,
    HOT: 3
  });
  var CATEGORY_ORDER = Object.freeze([
    CACHE_CATEGORIES.MENU,
    CACHE_CATEGORIES.APPEARANCE,
    CACHE_CATEGORIES.TEXT
  ]);
  var DEFAULT_CATEGORY_BUDGETS = Object.freeze({
    [CACHE_CATEGORIES.MENU]: BCO_LIMITS.CACHE_MENU_BUDGET_BYTES,
    [CACHE_CATEGORIES.APPEARANCE]: BCO_LIMITS.CACHE_APPEARANCE_BUDGET_BYTES,
    [CACHE_CATEGORIES.TEXT]: BCO_LIMITS.CACHE_TEXT_BUDGET_BYTES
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
      let current = null;
      try {
        const value = Number(clock());
        if (Number.isFinite(value)) current = value;
      } catch {
        current = null;
      }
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
      const hookManager = createHookManager({ win, api, diagnostics, lightHooks: true });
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
    function insertEntry(entry) {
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
    }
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
        return insertEntry(entry);
      },
      /**
       * Internal fast path for records just built by `extractRecord` (all fields
       * are already normalised strings or null and the object is not shared).
       * Takes ownership of the record and avoids a second allocation per retired
       * message. Returns the number of evicted entries (0 or 1).
       *
       * @param {MessageRecord | null | undefined} record
       * @returns {number}
       */
      putExtracted(record) {
        if (!record || typeof record !== "object") return 0;
        return insertEntry(record);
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
  function toNullableText(value) {
    if (value === null || value === void 0) return null;
    const text = String(value);
    return text === "" ? null : text;
  }
  function readLastText(el, selector) {
    try {
      if (!el || typeof el.querySelectorAll !== "function") return null;
      const nodes = el.querySelectorAll(selector);
      if (!nodes || nodes.length === 0) return null;
      const text = nodes[nodes.length - 1].textContent;
      return toNullableText(text);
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
      content = toNullableText(contentNode.textContent);
    } else {
      content = readLastText(el, `.${CONTENT_CLASS}`);
    }
    let name = null;
    if (nameNode) {
      name = toNullableText(nameNode.textContent);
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
    restoreVisibleMs = BCO_LIMITS.CHAT_RESTORE_VISIBLE_MS,
    pruneBatch = null
  }) {
    const limit = Number.isFinite(activeLimit) && activeLimit >= 1 ? Math.floor(activeLimit) : BCO_LIMITS.CHAT_ACTIVE_MESSAGES;
    const defaultBatch = limit >= BCO_LIMITS.CHAT_ACTIVE_MESSAGES ? BCO_LIMITS.CHAT_PRUNE_BATCH_MESSAGES : 1;
    const batch = Number.isFinite(pruneBatch) && pruneBatch >= 1 ? Math.min(Math.floor(pruneBatch), Math.max(1, limit)) : defaultBatch;
    const restoreMs = Number.isFinite(restoreVisibleMs) && restoreVisibleMs > 0 ? Math.floor(restoreVisibleMs) : BCO_LIMITS.CHAT_RESTORE_VISIBLE_MS;
    const archive = createMessageArchive({ limit: archiveLimit });
    let owner = null;
    const archivedNodes = /* @__PURE__ */ new WeakSet();
    let restoredNode = null;
    let restoreTimer = null;
    let listenerAttached = false;
    let listenerTarget = null;
    let indicatorListenerPending = true;
    let disposed = false;
    let pruningDisabled = false;
    let protectedFastPath = null;
    let pureState = null;
    let leadingSeparatorState = null;
    const retireScratch = [];
    const collapseButtons = /* @__PURE__ */ new WeakMap();
    const NO_SEPARATORS = Object.freeze([]);
    let reported = false;
    let lastNotedArchiveSize = -1;
    let appended = 0;
    let retired = 0;
    let separatorsRetired = 0;
    let restored = 0;
    let searchCalls = 0;
    let lastNotedEvicted = 0;
    let counterFn = null;
    let noteFn = null;
    let errorFn = null;
    try {
      if (diagnostics && typeof diagnostics.counter === "function") {
        counterFn = diagnostics.counter.bind(diagnostics);
      }
      if (diagnostics && typeof diagnostics.note === "function") {
        noteFn = diagnostics.note.bind(diagnostics);
      }
      if (diagnostics && typeof diagnostics.error === "function") {
        errorFn = diagnostics.error.bind(diagnostics);
      }
    } catch {
    }
    function counter(name, delta = 1) {
      if (counterFn === null) return;
      try {
        counterFn(name, delta);
      } catch {
      }
    }
    function note(name, value) {
      if (noteFn === null) return;
      try {
        noteFn(name, value);
      } catch {
      }
    }
    function syncArchiveSizeNote() {
      const size = archive.size;
      if (size === lastNotedArchiveSize) return;
      lastNotedArchiveSize = size;
      note("chat.archiveSize", size);
    }
    function reportError2(message, error) {
      if (reported) return;
      reported = true;
      if (errorFn === null) return;
      try {
        errorFn(message, error);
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
      leadingSeparatorState = null;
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
      leadingSeparatorState = null;
      lastNotedEvicted = archive.evicted;
      removeRestoredNode();
      lastNotedArchiveSize = 0;
      note("chat.archiveSize", 0);
    }
    function ensureOwner(chatLog) {
      if (owner !== chatLog) {
        archive.clear();
        protectedFastPath = null;
        pureState = null;
        leadingSeparatorState = null;
        removeRestoredNode();
        owner = chatLog;
        lastNotedEvicted = archive.evicted;
        lastNotedArchiveSize = 0;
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
      leadingSeparatorState = null;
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
        listenerTarget = doc;
        listenerAttached = true;
      } catch {
        listenerAttached = false;
        listenerTarget = null;
      }
    }
    function bindIndicatorListener() {
      if (disposed || !listenerAttached || !indicatorListenerPending) return;
      try {
        const doc = getDocument();
        const indicator = doc && typeof doc.getElementById === "function" ? doc.getElementById(REPLY_INDICATOR_ID) : null;
        if (!indicator || indicator === listenerTarget) {
          if (indicator && indicator === listenerTarget) indicatorListenerPending = false;
          return;
        }
        if (listenerTarget && typeof listenerTarget.removeEventListener === "function") {
          listenerTarget.removeEventListener("click", onDocumentClick, true);
        }
        if (typeof indicator.addEventListener !== "function") return;
        indicator.addEventListener("click", onDocumentClick, true);
        listenerTarget = indicator;
        indicatorListenerPending = false;
      } catch {
      }
    }
    function detachListener() {
      if (!listenerAttached) return;
      listenerAttached = false;
      const target = listenerTarget;
      listenerTarget = null;
      try {
        if (target && typeof target.removeEventListener === "function") {
          target.removeEventListener("click", onDocumentClick, true);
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
        archive.putExtracted(extractRecord(el));
        el.remove();
        removedMessages += 1;
        retired += 1;
      }
      let removedSeparators = 0;
      for (let i = 0; i < plannedSeparators.length; i += 1) {
        const sep = plannedSeparators[i];
        if (sep.parentNode !== chatLog) continue;
        sep.remove();
        removedSeparators += 1;
        separatorsRetired += 1;
      }
      if (removedMessages > 0) counter("chat.retired", removedMessages);
      if (removedSeparators > 0) counter("chat.separatorsRetired", removedSeparators);
      if (!wasAtEnd && removedHeight > 0) {
        chatLog.scrollTop = Math.max(0, previousScrollTop - removedHeight);
      }
      const evictedDelta = archive.evicted - lastNotedEvicted;
      if (evictedDelta > 0) {
        lastNotedEvicted = archive.evicted;
        counter("chat.archiveEvicted", evictedDelta);
      }
      syncArchiveSizeNote();
      return removedMessages;
    }
    function prunePureAfterAppend(chatLog, appendedEl) {
      const state = pureState;
      let valid = false;
      try {
        valid = !!state && appendedEl !== null && appendedEl.parentNode === chatLog && chatLog.lastElementChild === appendedEl && chatLog.children.length === state.count + 1 && isMessageElement(appendedEl) && !(typeof appendedEl.hasAttribute === "function" && appendedEl.hasAttribute("hidden")) && (state.count === 0 ? chatLog.firstElementChild === appendedEl : chatLog.firstElementChild === state.first && state.first !== null && state.first.parentNode === chatLog);
      } catch {
        valid = false;
      }
      if (!valid) {
        pureState = null;
        return false;
      }
      const excess = state.count + 1 - limit;
      if (excess >= batch) {
        retireScratch.length = 0;
        try {
          let el = chatLog.firstElementChild;
          while (el && retireScratch.length < excess) {
            const next = el.nextElementSibling;
            retireScratch.push(el);
            el = next;
          }
          if (retireScratch.length > 0) retireElements(chatLog, retireScratch, NO_SEPARATORS);
        } finally {
          retireScratch.length = 0;
        }
      }
      protectedFastPath = null;
      leadingSeparatorState = null;
      pureState = {
        count: chatLog.children.length,
        first: chatLog.firstElementChild,
        last: chatLog.lastElementChild
      };
      return true;
    }
    function pruneLeadingAfterAppend(chatLog, appendedEl) {
      const state = leadingSeparatorState;
      const sep = state ? state.separator : null;
      let valid = false;
      try {
        valid = !!state && !!sep && sep.parentNode === chatLog && chatLog.firstElementChild === sep && sep.isConnected !== false && appendedEl !== null && appendedEl.parentNode === chatLog && chatLog.lastElementChild === appendedEl && chatLog.children.length === state.messageCount + 2 && isMessageElement(appendedEl) && !(typeof appendedEl.hasAttribute === "function" && appendedEl.hasAttribute("hidden"));
      } catch {
        valid = false;
      }
      if (!valid) {
        leadingSeparatorState = null;
        return false;
      }
      try {
        const button = state.button;
        if (!button || button.isConnected === false || button.getAttribute("aria-expanded") !== "true") {
          leadingSeparatorState = null;
          return false;
        }
      } catch {
        leadingSeparatorState = null;
        return false;
      }
      const excess = state.messageCount + 1 - limit;
      let retireSeparator = false;
      if (excess >= batch) {
        retireSeparator = state.messageCount - excess <= 0 && sep !== getActiveSeparator();
        retireScratch.length = 0;
        try {
          let el = sep.nextElementSibling;
          while (el && retireScratch.length < excess) {
            const next = el.nextElementSibling;
            if (!isMessageElement(el)) {
              leadingSeparatorState = null;
              return false;
            }
            retireScratch.push(el);
            el = next;
          }
          if (retireScratch.length < excess) {
            leadingSeparatorState = null;
            return false;
          }
          retireElements(chatLog, retireScratch, retireSeparator ? [sep] : NO_SEPARATORS);
        } finally {
          retireScratch.length = 0;
        }
      }
      protectedFastPath = null;
      pureState = null;
      if (retireSeparator) {
        leadingSeparatorState = null;
        if (chatLog.firstElementChild) {
          pureState = {
            count: chatLog.children.length,
            first: chatLog.firstElementChild,
            last: chatLog.lastElementChild
          };
        }
        return true;
      }
      leadingSeparatorState = {
        separator: sep,
        button: state.button,
        messageCount: chatLog.children.length - 1,
        last: chatLog.lastElementChild
      };
      return true;
    }
    function protectedShapeMatches(chatLog) {
      const state = protectedFastPath;
      const sep = state ? state.separator : null;
      let valid = false;
      try {
        valid = !!state && !!sep && sep.parentNode === chatLog && chatLog.firstElementChild === sep && sep.isConnected !== false && chatLog.children.length === state.childCount;
      } catch {
        valid = false;
      }
      if (!valid) return false;
      try {
        const button = state.button;
        if (button && button.isConnected !== false && typeof button.getAttribute === "function") {
          return button.getAttribute("aria-expanded") === "false";
        }
        return isSeparatorCollapsed(sep);
      } catch {
        return false;
      }
    }
    function keepProtectedAfterAppend(chatLog, appendedEl) {
      const state = protectedFastPath;
      const sep = state ? state.separator : null;
      let valid = false;
      try {
        valid = !!state && !!sep && sep.parentNode === chatLog && chatLog.firstElementChild === sep && sep.isConnected !== false && appendedEl !== null && appendedEl.parentNode === chatLog && chatLog.lastElementChild === appendedEl && chatLog.children.length === state.childCount + 1 && isMessageElement(appendedEl);
      } catch {
        valid = false;
      }
      if (valid) {
        try {
          const button = state.button;
          if (button && button.isConnected !== false && typeof button.getAttribute === "function") {
            valid = button.getAttribute("aria-expanded") === "false";
          } else {
            valid = isSeparatorCollapsed(sep);
            state.button = readCollapseButton(sep);
          }
        } catch {
          valid = false;
        }
      }
      if (!valid) {
        protectedFastPath = null;
        return false;
      }
      state.childCount += 1;
      pureState = null;
      leadingSeparatorState = null;
      return true;
    }
    function pruneAfterAppend(chatLog, appendedEl) {
      if (pruningDisabled) {
        protectedFastPath = null;
        pureState = null;
        leadingSeparatorState = null;
        return;
      }
      if (pureState && prunePureAfterAppend(chatLog, appendedEl)) return;
      if (leadingSeparatorState && pruneLeadingAfterAppend(chatLog, appendedEl)) return;
      if (protectedFastPath && keepProtectedAfterAppend(chatLog, appendedEl)) return;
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
      const excess = retirableCount - limit;
      if (excess < batch) {
        protectedFastPath = null;
        pureState = null;
        leadingSeparatorState = null;
        if (allMessages) {
          pureState = {
            count: childCount,
            first: chatLog.firstElementChild,
            last: chatLog.lastElementChild
          };
        } else {
          const first = chatLog.firstElementChild;
          if (retirableCount === 0 && separatorCount === 1 && isSeparator(first) && isSeparatorCollapsed(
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
          } else if (messageCount > 0 && separatorCount === 1 && retirableCount === messageCount && childCount === messageCount + 1 && isSeparator(first)) {
            const sep = (
              /** @type {Element} */
              first
            );
            const button = readCollapseButton(sep);
            let expanded = false;
            try {
              expanded = !!button && button.isConnected !== false && typeof button.getAttribute === "function" && button.getAttribute("aria-expanded") === "true";
            } catch {
              expanded = false;
            }
            if (expanded && button) {
              leadingSeparatorState = {
                separator: sep,
                button,
                messageCount,
                last: chatLog.lastElementChild
              };
            }
          }
        }
        return;
      }
      const firstBeforePrune = chatLog.firstElementChild;
      const leadingShapeBeforePrune = !allMessages && separatorCount === 1 && retirableCount === messageCount && childCount === messageCount + 1 && !collapsed && isSeparator(firstBeforePrune);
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
      if (retiring.length === 0) return;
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
      protectedFastPath = null;
      pureState = null;
      leadingSeparatorState = null;
      if (allMessages) {
        pureState = {
          count: Math.max(0, childCount - removedMessages),
          first: chatLog.firstElementChild,
          last: chatLog.lastElementChild
        };
        return;
      }
      if (leadingShapeBeforePrune) {
        const first = chatLog.firstElementChild;
        const sep = first && isSeparator(first) ? (
          /** @type {Element} */
          first
        ) : null;
        const button = sep ? readCollapseButton(sep) : null;
        let expanded = false;
        try {
          expanded = !!button && button.isConnected !== false && typeof button.getAttribute === "function" && button.getAttribute("aria-expanded") === "true";
        } catch {
          expanded = false;
        }
        if (sep && button && expanded) {
          leadingSeparatorState = {
            separator: sep,
            button,
            messageCount: Math.max(0, messageCount - removedMessages),
            last: chatLog.lastElementChild
          };
        }
      }
    }
    function handlePruneFailure(error) {
      pruningDisabled = true;
      pureState = null;
      protectedFastPath = null;
      leadingSeparatorState = null;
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
      let wasProtected = false;
      let collapsedActiveBefore = null;
      if (chatLog) {
        try {
          ensureOwner(chatLog);
          if (restoredNode !== null) removeRestoredNode();
          if (protectedFastPath) {
            wasProtected = protectedShapeMatches(chatLog);
            if (!wasProtected) protectedFastPath = null;
          }
          if (!wasProtected) {
            try {
              const activeSep = getActiveSeparator();
              if (activeSep) {
                const leading = leadingSeparatorState;
                if (leading !== null && activeSep === leading.separator && leading.button && leading.button.isConnected !== false && leading.button.getAttribute("aria-expanded") === "true") {
                } else if (isSeparatorCollapsed(activeSep)) {
                  collapsedActiveBefore = activeSep;
                }
              }
            } catch {
              collapsedActiveBefore = null;
            }
          }
        } catch (error) {
          handlePruneFailure(error);
          chatLog = null;
        }
      }
      let result;
      try {
        result = next(args);
      } catch (error) {
        pureState = null;
        leadingSeparatorState = null;
        protectedFastPath = null;
        throw error;
      }
      appended += 1;
      if (indicatorListenerPending) bindIndicatorListener();
      counter("chat.appended");
      if (!chatLog) return result;
      try {
        let currentLog = null;
        try {
          if (owner === chatLog && chatLog.isConnected !== false && chatLog.id === CHAT_LOG_ID) {
            currentLog = chatLog;
          }
        } catch {
          currentLog = null;
        }
        if (currentLog === null) currentLog = getChatLog();
        if (currentLog && currentLog === chatLog && currentLog.isConnected !== false) {
          const appendedEl = args && args.length ? args[0] : null;
          if (collapsedActiveBefore) {
            let uncollapsed = false;
            try {
              uncollapsed = getActiveSeparator() !== collapsedActiveBefore || !isSeparatorCollapsed(collapsedActiveBefore);
            } catch {
              uncollapsed = false;
            }
            if (uncollapsed) {
              protectedFastPath = null;
              pureState = null;
              leadingSeparatorState = null;
              return result;
            }
          }
          if (wasProtected && protectedFastPath) {
            if (keepProtectedAfterAppend(currentLog, appendedEl)) return result;
            protectedFastPath = null;
            pureState = null;
            leadingSeparatorState = null;
            return result;
          }
          pruneAfterAppend(currentLog, appendedEl);
        } else {
          pureState = null;
          leadingSeparatorState = null;
          protectedFastPath = null;
        }
      } catch (error) {
        handlePruneFailure(error);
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
        indicatorListenerPending = true;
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
            restoreVisibleMs: options.restoreVisibleMs ?? BCO_LIMITS.CHAT_RESTORE_VISIBLE_MS,
            pruneBatch: options.pruneBatch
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
  function releaseOnlineCharacters(win, diagnostics = null, limit = BCO_LIMITS.ONLINE_CHARACTER_CACHE_LIMIT) {
    if (win == null || win.ChatRoomData != null) return 0;
    if (typeof win.CharacterDeleteAllOnline !== "function") return 0;
    const threshold = typeof limit === "number" && Number.isFinite(limit) && limit >= 0 ? Math.floor(limit) : BCO_LIMITS.ONLINE_CHARACTER_CACHE_LIMIT;
    let all = null;
    try {
      all = win.Character;
    } catch {
      all = null;
    }
    if (Array.isArray(all)) {
      let online = 0;
      for (let i = 0; i < all.length; i++) {
        const character = all[i];
        if (character && typeof character.AccountName === "string" && character.AccountName.startsWith("Online-")) {
          online += 1;
          if (online > threshold) break;
        }
      }
      if (online <= threshold) return 0;
    }
    const before = Array.isArray(all) ? all.length : null;
    win.CharacterDeleteAllOnline();
    let remaining = null;
    try {
      remaining = win.Character;
    } catch {
      remaining = null;
    }
    const after = Array.isArray(remaining) ? remaining.length : null;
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
            const sizeBefore = cache.size;
            const bytesBefore = cache.estimatedBytes;
            cache.set(font, text, maxWidth, result.slice());
            if (cache.size !== sizeBefore || cache.estimatedBytes !== bytesBefore) managed.sync();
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
            const sizeBefore = cache.size;
            const bytesBefore = cache.estimatedBytes;
            cache.set(startFont, text, width, maxLine, finalFont);
            if (cache.size !== sizeBefore || cache.estimatedBytes !== bytesBefore) managed.sync();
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
  var renderingModules = [...renderingTextModules];

  // src/shared/server-queue.js
  function readServerSendQueue(win) {
    try {
      if (typeof ServerSendRateLimitQueue !== "undefined" && Array.isArray(ServerSendRateLimitQueue)) {
        return ServerSendRateLimitQueue;
      }
    } catch {
    }
    try {
      if (win && Array.isArray(win.ServerSendRateLimitQueue)) {
        return win.ServerSendRateLimitQueue;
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
    let isExclusiveFn = null;
    try {
      if (compat && typeof compat.isTargetExclusive === "function") {
        isExclusiveFn = compat.isTargetExclusive.bind(compat);
      }
    } catch {
      isExclusiveFn = null;
    }
    function fastPathAllowed() {
      if (compat === null || compat === void 0) return targetIsExclusive(compat, SERVER_QUEUE_PROCESS_TARGET);
      if (isExclusiveFn === null) return false;
      try {
        return isExclusiveFn(SERVER_QUEUE_PROCESS_TARGET) === true;
      } catch {
        return false;
      }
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
      if (lexicalQueue === null) {
        lexicalQueue = readLexicalQueue();
      }
      if (lexicalQueue !== null) return lexicalQueue;
      if (win) {
        try {
          const windowQueue = win.ServerSendRateLimitQueue;
          if (Array.isArray(windowQueue)) return windowQueue;
        } catch {
        }
      }
      return null;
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
        if (!disposed) {
          let queue = lexicalQueue;
          if (queue === null) queue = readQueue();
          if (queue !== null && queue.length === 0 && fastPathAllowed()) {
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
  var CHAT_KIND_CHAT = "net.outbound.chat.kind.chat";
  var CHAT_KIND_WHISPER = "net.outbound.chat.kind.whisper";
  var CHAT_KIND_EMOTE = "net.outbound.chat.kind.emote";
  function createSendMonitor({ win, diagnostics, now, chatTracker = null }) {
    const clock = typeof now === "function" ? now : () => Date.now();
    const bind = (name) => {
      try {
        if (diagnostics && typeof diagnostics[name] === "function") {
          return diagnostics[name].bind(diagnostics);
        }
      } catch {
      }
      return null;
    };
    const counter = bind("counter");
    const note = bind("note");
    const event = bind("event");
    const warn = bind("warn");
    let trackSend = null;
    try {
      if (chatTracker && typeof chatTracker.trackSend === "function") {
        trackSend = chatTracker.trackSend.bind(chatTracker);
      }
    } catch {
    }
    let saturated = false;
    let queueMax = 0;
    let lastQueueSize = -1;
    let lastChatQueuedAt = null;
    function observe(args) {
      const type = args[0];
      if (counter !== null) counter("net.outbound.total");
      if (type === "ChatRoomChat") {
        if (counter !== null) counter("net.outbound.chat");
        const payload = args[1];
        const kind = payload && typeof payload === "object" ? payload.Type : void 0;
        if (kind === "Chat") {
          if (counter !== null) counter(CHAT_KIND_CHAT);
        } else if (kind === "Whisper") {
          if (counter !== null) counter(CHAT_KIND_WHISPER);
        } else if (kind === "Emote") {
          if (counter !== null) counter(CHAT_KIND_EMOTE);
        }
        lastChatQueuedAt = clock();
        if (note !== null) note("net.lastChatQueuedAt", lastChatQueuedAt);
      }
      const queue = readRateLimitQueue(win);
      if (!queue) return;
      const length = queue.length;
      if (length !== lastQueueSize) {
        lastQueueSize = length;
        if (note !== null) note("net.queueSize", length);
      }
      if (length > queueMax) {
        queueMax = length;
        if (note !== null) note("net.queueMax", queueMax);
      }
      if (length > 0) {
        if (saturated) return;
        const limit = readRateLimit(win);
        if (limit === null) return;
        saturated = true;
        if (counter !== null) counter("net.rateLimitEpisodes");
        if (event !== null) {
          event(
            `Outgoing queue is holding ${length} message(s) after a send; the game rate limit (${limit} messages per window) is full.`
          );
        }
        if (warn !== null) {
          warn(
            `Outgoing message queue is holding ${length} message(s): the game rate limit (${limit} messages per window) is full. BCO leaves queueing to the game and does not resend messages.`
          );
        }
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
        if (trackSend !== null && args && args[0] === "ChatRoomChat") {
          try {
            trackSend(args);
          } catch {
          }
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
    const bind = (name) => {
      try {
        if (diagnostics && typeof diagnostics[name] === "function") {
          return diagnostics[name].bind(diagnostics);
        }
      } catch {
      }
      return null;
    };
    const counter = bind("counter");
    const note = bind("note");
    const event = bind("event");
    const warn = bind("warn");
    let connected = null;
    let disconnected = false;
    let inDisconnect = false;
    return {
      /** ServerConnect hook. @param {any[]} args @param {(args: any[]) => any} next */
      onConnect(args, next) {
        const result = next(args);
        try {
          if (counter !== null) counter("net.connects");
          if (disconnected) {
            if (counter !== null) counter("net.reconnects");
            if (event !== null) event("Connection restored after a disconnect.");
          }
          disconnected = false;
          connected = true;
          if (note !== null) note("net.connected", true);
        } catch {
        }
        return result;
      },
      /** ServerDisconnect hook. @param {any[]} args @param {(args: any[]) => any} next */
      onDisconnect(args, next) {
        if (inDisconnect) return next(args);
        let reason = null;
        let close = false;
        try {
          if (Array.isArray(args)) {
            const rawReason = args[0];
            if (typeof rawReason === "string" && rawReason.length > 0) reason = rawReason.slice(0, 200);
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
            note("net.connected", false);
            note("net.lastDisconnectClose", close);
            if (reason !== null) note("net.lastDisconnectReason", reason);
          }
          if (counter !== null) counter("net.disconnects");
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
            if (counter !== null) counter("net.disconnectQueued", pending);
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
            const reasonSuffix = reason !== null ? ` (reason: ${reason})` : "";
            if (event !== null) event(`Disconnected with ${eventParts.join(" and ")}${reasonSuffix}.`);
            if (warn !== null) {
              warn(
                `Connection lost while ${warnParts.join(" and ")}${reasonSuffix}. BCO does not resend them automatically.`
              );
            }
          }
        } catch {
        }
        return result;
      },
      /** ServerReconnecting hook. @param {any[]} args @param {(args: any[]) => any} next */
      onReconnecting(args, next) {
        const result = next(args);
        try {
          if (counter !== null) counter("net.reconnectAttempts");
          if (event !== null) event("Socket reconnect attempt started.");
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
  var CHAT_TYPE = "Chat";
  var EMOTE_TYPE = "Emote";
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
      for (let i = dictionary.length - 1; i >= 0; i -= 1) {
        const entry = dictionary[i];
        if (entry && typeof entry === "object" && entry.Tag === "MsgId" && typeof entry.MsgId === "string" && entry.MsgId.length > 0) {
          return entry.MsgId;
        }
      }
      return null;
    } catch {
      return null;
    }
  }
  function queueHasPayload(queue, data) {
    for (let i = 0; i < queue.length; i += 1) {
      const item = queue[i];
      if (item && typeof item === "object") {
        const args = item.args;
        if (Array.isArray(args) && args[0] === data) return true;
      }
    }
    return false;
  }
  function createChatEchoTracker({ win, diagnostics, now, ttlMs } = {}) {
    const clock = typeof now === "function" ? now : () => Date.now();
    const cap = Number.isFinite(BCO_LIMITS.NET_PENDING_CHAT_MAX) && BCO_LIMITS.NET_PENDING_CHAT_MAX >= 1 ? Math.floor(BCO_LIMITS.NET_PENDING_CHAT_MAX) : 32;
    const defaultTtl = Number.isFinite(BCO_LIMITS.NET_PENDING_CHAT_TTL_MS) && BCO_LIMITS.NET_PENDING_CHAT_TTL_MS > 0 ? Math.floor(BCO_LIMITS.NET_PENDING_CHAT_TTL_MS) : 3e4;
    const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? Math.floor(ttlMs) : defaultTtl;
    const EVICTED_EVENT = `An outbound chat message left the ${cap}-entry confirmation window without a server echo.`;
    const pending = [];
    let tracking = true;
    let disposed = false;
    let notedPending = -1;
    const bind = (name) => {
      try {
        if (diagnostics && typeof diagnostics[name] === "function") {
          return diagnostics[name].bind(diagnostics);
        }
      } catch {
      }
      return null;
    };
    const counterFn = bind("counter");
    const eventFn = bind("event");
    const noteFn = bind("note");
    const counter = (name, delta = 1) => {
      if (counterFn === null) return;
      try {
        counterFn(name, delta);
      } catch {
      }
    };
    const event = (message) => {
      if (eventFn === null) return;
      try {
        eventFn(message);
      } catch {
      }
    };
    const notePending = () => {
      if (noteFn === null) return;
      const count = pending.length;
      if (count === notedPending) return;
      notedPending = count;
      try {
        noteFn("net.chat.pending", count);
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
      let queueRead = false;
      let queue = null;
      let expired = 0;
      let write = 0;
      for (let i = 0; i < pending.length; i += 1) {
        const entry = pending[i];
        if (entry.at !== null && nowMs - entry.at >= ttl) {
          let expiredEntry = readMsgId(entry.data) !== null;
          if (!expiredEntry) {
            if (!queueRead) {
              queue = readServerSendQueue(win);
              queueRead = true;
            }
            if (Array.isArray(queue) && !queueHasPayload(queue, entry.data)) expiredEntry = true;
          }
          if (expiredEntry) {
            expired += 1;
            continue;
          }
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
        } else if (type !== CHAT_TYPE && type !== EMOTE_TYPE) {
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
        pending.push({ data, at });
        if (readMsgId(data) === null) {
          counter("net.chat.queued");
        }
        while (pending.length > cap) {
          pending.shift();
          counter("net.chat.unconfirmed");
          event(EVICTED_EVENT);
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
        if (tracking && !disposed && pending.length > 0) {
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
        if (pending.length > 0) {
          try {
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
          } catch {
          }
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
  function inventoryIsValid(inventory) {
    for (let i = 0; i < inventory.length; i++) {
      const item = inventory[i];
      if (!isObject(item) || typeof item.Group !== "string" || typeof item.Name !== "string") {
        return false;
      }
    }
    return true;
  }
  function entryMatchesInventory(entry, inventory) {
    const groups = entry.groups;
    const names = entry.names;
    for (let i = 0; i < inventory.length; i++) {
      const item = inventory[i];
      if (!isObject(item) || typeof item.Group !== "string" || typeof item.Name !== "string") {
        return false;
      }
      if (item.Group !== groups[i] || item.Name !== names[i]) return false;
    }
    return true;
  }
  function buildStoredKey(assetFamily, currentModule, currentScreen, spaceText, roomFlag, assetTable, inventory, inventoryLength) {
    const groups = new Array(inventoryLength);
    const names = new Array(inventoryLength);
    let inventorySignature = "";
    for (let i = 0; i < inventoryLength; i++) {
      const item = inventory[i];
      groups[i] = item.Group;
      names[i] = item.Name;
      inventorySignature += item.Group + "" + item.Name + "";
    }
    return {
      key: [
        assetFamily,
        currentModule,
        currentScreen,
        spaceText,
        roomFlag,
        String(assetTable.length),
        inventorySignature
      ].join(""),
      groups,
      names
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
    function moveToNewest(index) {
      const last = entries.length - 1;
      if (index === last) return;
      const entry = entries[index];
      for (let i = index; i < last; i++) entries[i] = entries[i + 1];
      entries[last] = entry;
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
        let assetTable = null;
        let assetFamily = "";
        let currentModule = "";
        let currentScreen = "";
        let spaceText = "";
        let roomFlag = "";
        let inventory = null;
        let inventoryLength = 0;
        let readable = false;
        try {
          const char = args ? args[0] : void 0;
          if (win && isObject(char)) {
            assetTable = win.Asset;
            currentModule = win.CurrentModule;
            currentScreen = win.CurrentScreen;
            const getSpace = win.ChatSearchGetSpace;
            const isInChatRoom = win.ServerPlayerIsInChatRoom;
            if (Array.isArray(assetTable) && typeof char.AssetFamily === "string" && Array.isArray(char.Inventory) && typeof currentModule === "string" && typeof currentScreen === "string" && typeof getSpace === "function" && typeof isInChatRoom === "function") {
              inventory = char.Inventory;
              assetFamily = char.AssetFamily;
              inventoryLength = inventory.length;
              spaceText = String(getSpace.call(win));
              roomFlag = isInChatRoom.call(win) ? "1" : "0";
              readable = true;
            }
          }
        } catch {
          readable = false;
        }
        if (!readable) {
          bypasses += 1;
          return next(args);
        }
        try {
          const assetLength = assetTable.length;
          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            if (entry.assetTable !== assetTable || entry.assetLength !== assetLength || entry.assetFamily !== assetFamily || entry.currentModule !== currentModule || entry.currentScreen !== currentScreen || entry.spaceText !== spaceText || entry.roomFlag !== roomFlag || entry.inventoryLength !== inventoryLength) {
              continue;
            }
            if (!entryMatchesInventory(entry, inventory)) continue;
            const copy = copyMap(entry.map);
            moveToNewest(i);
            hits += 1;
            return copy;
          }
        } catch {
        }
        let valid = false;
        try {
          valid = inventoryIsValid(inventory);
        } catch {
          valid = false;
        }
        if (!valid) {
          bypasses += 1;
          return next(args);
        }
        const result = next(args);
        misses += 1;
        try {
          if (result instanceof Map) {
            const stored = buildStoredKey(
              assetFamily,
              currentModule,
              currentScreen,
              spaceText,
              roomFlag,
              assetTable,
              inventory,
              inventoryLength
            );
            for (let i = entries.length - 1; i >= 0; i--) {
              if (entries[i].key === stored.key) {
                estimatedBytes -= entries[i].bytes;
                entries.splice(i, 1);
              }
            }
            const bytes = estimateEntryBytes(stored.key, result);
            entries.push({
              key: stored.key,
              groups: stored.groups,
              names: stored.names,
              inventoryLength,
              assetTable,
              assetLength: assetTable.length,
              assetFamily,
              currentModule,
              currentScreen,
              spaceText,
              roomFlag,
              map: copyMap(result),
              bytes
            });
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
    function compareItems(a, b) {
      return compare(a.SortOrder, b.SortOrder);
    }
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
                list.sort(compareItems);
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
  function readAssetLookup(lookup, assetTable) {
    const length = assetTable.length;
    const first = assetTable[0];
    const last = assetTable[length - 1];
    if (lookup.set !== null && lookup.table === assetTable && lookup.length === length && lookup.first === first && lookup.last === last) {
      return lookup.set;
    }
    const set = new Set(assetTable);
    lookup.table = assetTable;
    lookup.length = length;
    lookup.first = first;
    lookup.last = last;
    lookup.set = set;
    return set;
  }
  function itemsAreValid(items, assetTable, lookup) {
    if (!Array.isArray(items) || !Array.isArray(assetTable)) return false;
    const validAssets = readAssetLookup(lookup, assetTable);
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!isObject2(item) || !validAssets.has(item.Asset)) return false;
    }
    return true;
  }
  function snapshotMatchesInput(items, snapshotInput, snapshotAssets) {
    const length = items.length;
    if (length !== snapshotInput.length || length !== snapshotAssets.length) return false;
    for (let i = 0; i < length; i++) {
      const item = items[i];
      if (item !== snapshotInput[i]) return false;
      if (item.Asset !== snapshotAssets[i]) return false;
      if (!isObject2(item.Property) || !Array.isArray(item.Color) || !Number.isFinite(item.Difficulty) || item.Craft !== void 0 && !isObject2(item.Craft)) {
        return false;
      }
    }
    return true;
  }
  function snapshotMatchesOutput(appearance, snapshotOutput, snapshotOutputAssets, sharedWithInput) {
    const length = appearance.length;
    if (length !== snapshotOutput.length || length !== snapshotOutputAssets.length) return false;
    for (let i = 0; i < length; i++) {
      const item = appearance[i];
      if (item !== snapshotOutput[i]) return false;
      if (sharedWithInput[i]) continue;
      if (item.Asset !== snapshotOutputAssets[i]) return false;
      if (!isObject2(item.Property) || !Array.isArray(item.Color) || !Number.isFinite(item.Difficulty) || item.Craft !== void 0 && !isObject2(item.Craft)) {
        return false;
      }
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
    const assetLookup = {
      table: null,
      length: -1,
      first: void 0,
      last: void 0,
      set: null
    };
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
        let C;
        let items;
        let options;
        let helperCandidate = false;
        let appearance = null;
        try {
          C = args ? args[0] : void 0;
          items = args ? args[1] : void 0;
          options = args ? args[2] : void 0;
          if (isObject2(C) && C.CharacterID === HELPER_CHARACTER_ID && (options === void 0 || options === null) && Array.isArray(items)) {
            appearance = C.Appearance;
            helperCandidate = Array.isArray(appearance);
          }
        } catch {
          C = void 0;
          items = void 0;
          options = void 0;
          helperCandidate = false;
          appearance = null;
        }
        let exclusive = false;
        if (helperCandidate) {
          exclusive = targetIsExclusive(compat, REPLACE_APPEARANCE_TARGET);
        }
        let assetTable = null;
        if (exclusive) {
          try {
            assetTable = win ? win.Asset : void 0;
          } catch {
            assetTable = null;
          }
        }
        try {
          if (exclusive && Array.isArray(assetTable)) {
            const snapshot = helperSnapshots.get(C);
            if (snapshot && snapshot.assetTable === assetTable && snapshot.assetLength === assetTable.length && snapshot.assetFirst === assetTable[0] && snapshot.assetLast === assetTable[assetTable.length - 1] && snapshotMatchesInput(items, snapshot.input, snapshot.assets) && snapshotMatchesOutput(
              appearance,
              snapshot.output,
              snapshot.outputAssets,
              snapshot.sharedWithInput
            )) {
              fastPathHits += 1;
              return void 0;
            }
          }
        } catch {
        }
        let eligible = false;
        if (exclusive && Array.isArray(assetTable)) {
          try {
            eligible = itemsAreValid(items, assetTable, assetLookup);
          } catch {
            eligible = false;
          }
        }
        baseCalls += 1;
        const result = next(args);
        if (eligible) {
          try {
            const output = C.Appearance;
            if (Array.isArray(output)) {
              const assets = new Array(items.length);
              for (let i = 0; i < items.length; i++) assets[i] = items[i].Asset;
              const outputAssets = new Array(output.length);
              const sharedWithInput = new Array(output.length);
              const inputIndexByItem = /* @__PURE__ */ new Map();
              for (let i = 0; i < items.length; i++) {
                if (!inputIndexByItem.has(items[i])) inputIndexByItem.set(items[i], i);
              }
              for (let i = 0; i < output.length; i++) {
                const outputItem = output[i];
                const outputAsset = isObject2(outputItem) ? outputItem.Asset : void 0;
                outputAssets[i] = outputAsset;
                const inputIndex = inputIndexByItem.get(outputItem);
                sharedWithInput[i] = inputIndex !== void 0 && outputItem === items[inputIndex] && outputAsset === assets[inputIndex];
              }
              const previous = helperSnapshots.get(C);
              const previousBytes = previous && typeof previous.bytes === "number" ? previous.bytes : 0;
              const bytes = 256 + (items.length + output.length) * 16;
              helperSnapshots.set(C, {
                input: items.slice(),
                output: output.slice(),
                assets,
                outputAssets,
                sharedWithInput,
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

  // src/optimisations/menus/helper-derived-cache.js
  var CHARACTER_LOAD_EFFECT_TARGET = "CharacterLoadEffect";
  var POSE_REFRESH_TARGET = "PoseRefresh";
  var HELPER_CHARACTER_ID2 = "InventoryAllow";
  var EMPTY_ARRAY = Object.freeze([]);
  var CACHE_ID3 = "menu-cache.helperDerived";
  var CACHE_SCOPE3 = "session";
  function isObject3(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }
  function sameValue(a, b) {
    return a === b || a !== a && b !== b;
  }
  function sameArray(actual, expected) {
    const length = actual.length;
    if (length !== expected.length) return false;
    for (let i = 0; i < length; i++) {
      if (!sameValue(actual[i], expected[i])) return false;
    }
    return true;
  }
  function sameNullableArray(actual, expected) {
    if (actual === null) return expected === null;
    if (expected === null) return false;
    return sameArray(actual, expected);
  }
  function isNonPlayer(C) {
    try {
      return typeof C.IsPlayer === "function" && C.IsPlayer() === false;
    } catch {
      return false;
    }
  }
  function resolveArrayProperty(item, name) {
    const property = item.Property;
    if (isObject3(property)) {
      const value = property[name];
      if (value !== void 0 && value !== null) return value;
    }
    const asset = item.Asset;
    if (isObject3(asset)) {
      const value = asset[name];
      if (value !== void 0 && value !== null) return value;
    }
    return EMPTY_ARRAY;
  }
  function readPoseRecord(win) {
    try {
      if (win && win.PoseRecord !== void 0 && win.PoseRecord !== null) return win.PoseRecord;
    } catch {
    }
    try {
      return typeof PoseRecord !== "undefined" ? PoseRecord : void 0;
    } catch {
      return void 0;
    }
  }
  function readPoseCatalog(win) {
    try {
      if (win && win.PoseFemale3DCG !== void 0 && win.PoseFemale3DCG !== null) return win.PoseFemale3DCG;
    } catch {
    }
    try {
      return typeof PoseFemale3DCG !== "undefined" ? PoseFemale3DCG : void 0;
    } catch {
      return void 0;
    }
  }
  function poseNamesAreCacheable(list, poseRecord, usedNames) {
    for (let i = 0; i < list.length; i++) {
      const name = list[i];
      if (typeof name !== "string") return false;
      const entry = poseRecord[name];
      if (!isObject3(entry) || typeof entry.Category !== "string") return false;
      usedNames.add(name);
    }
    return true;
  }
  function readEffectInputs(C) {
    if (!isObject3(C) || C.CharacterID !== HELPER_CHARACTER_ID2) return null;
    if (!isNonPlayer(C)) return null;
    const appearance = C.Appearance;
    if (!Array.isArray(appearance)) return null;
    const length = appearance.length;
    const items = new Array(length);
    const assets = new Array(length);
    const propEffects = new Array(length);
    const assetEffects = new Array(length);
    const attributes = new Array(length);
    for (let i = 0; i < length; i++) {
      const item = appearance[i];
      if (!isObject3(item)) return null;
      const asset = item.Asset;
      const property = item.Property;
      if (!isObject3(asset) || !isObject3(property)) return null;
      const propEffect = Array.isArray(property.Effect) ? property.Effect : null;
      const assetEffect = Array.isArray(asset.Effect) ? asset.Effect : null;
      let attribute = property.Attribute;
      if (attribute === void 0 || attribute === null) attribute = asset.Attribute;
      if (attribute === void 0 || attribute === null) attribute = EMPTY_ARRAY;
      if (!Array.isArray(attribute)) return null;
      items[i] = item;
      assets[i] = asset;
      propEffects[i] = propEffect === null ? null : propEffect.length === 0 ? EMPTY_ARRAY : propEffect.slice();
      assetEffects[i] = assetEffect === null ? null : assetEffect.length === 0 ? EMPTY_ARRAY : assetEffect.slice();
      attributes[i] = attribute.length === 0 ? EMPTY_ARRAY : attribute.slice();
    }
    return { items, assets, propEffects, assetEffects, attributes };
  }
  function effectSnapshotMatches(snapshot, C) {
    if (!isNonPlayer(C)) return false;
    const appearance = C.Appearance;
    if (!Array.isArray(appearance) || appearance.length !== snapshot.items.length) return false;
    const items = snapshot.items;
    const assets = snapshot.assets;
    const propEffects = snapshot.propEffects;
    const assetEffects = snapshot.assetEffects;
    const attributes = snapshot.attributes;
    for (let i = 0; i < items.length; i++) {
      const item = appearance[i];
      if (item !== items[i] || !isObject3(item)) return false;
      const asset = item.Asset;
      if (!isObject3(asset) || asset !== assets[i]) return false;
      const property = item.Property;
      if (!isObject3(property)) return false;
      const propEffect = Array.isArray(property.Effect) ? property.Effect : null;
      if (!sameNullableArray(propEffect, propEffects[i])) return false;
      const assetEffect = Array.isArray(asset.Effect) ? asset.Effect : null;
      if (!sameNullableArray(assetEffect, assetEffects[i])) return false;
      let attribute = property.Attribute;
      if (attribute === void 0 || attribute === null) attribute = asset.Attribute;
      if (attribute === void 0 || attribute === null) {
        if (attributes[i].length !== 0) return false;
      } else {
        if (!Array.isArray(attribute) || !sameArray(attribute, attributes[i])) return false;
      }
    }
    return true;
  }
  function readPoseInputs(C, win) {
    if (!isObject3(C) || C.CharacterID !== HELPER_CHARACTER_ID2) return null;
    const appearance = C.Appearance;
    if (!Array.isArray(appearance)) return null;
    const poseRecord = readPoseRecord(win);
    const catalog = readPoseCatalog(win);
    if (!isObject3(poseRecord) || !Array.isArray(catalog)) return null;
    const catalogCategories = new Array(catalog.length);
    for (let i = 0; i < catalog.length; i++) {
      catalogCategories[i] = catalog[i].Category;
    }
    const length = appearance.length;
    const items = new Array(length);
    const assets = new Array(length);
    const itemPoseInputs = new Array(length);
    const usedPoseNames = /* @__PURE__ */ new Set();
    for (let i = 0; i < length; i++) {
      const item = appearance[i];
      if (!isObject3(item)) return null;
      const asset = item.Asset;
      const property = item.Property;
      if (!isObject3(asset) || !isObject3(property)) return null;
      items[i] = item;
      assets[i] = asset;
      let allow = resolveArrayProperty(item, "AllowActivePose");
      if (!allow) {
        itemPoseInputs[i] = null;
        continue;
      }
      if (allow.length === 0) {
        itemPoseInputs[i] = null;
        continue;
      }
      if (!Array.isArray(allow) || !poseNamesAreCacheable(allow, poseRecord, usedPoseNames)) {
        return null;
      }
      let setPose = resolveArrayProperty(item, "SetPose");
      if (!Array.isArray(setPose) || !poseNamesAreCacheable(setPose, poseRecord, usedPoseNames)) {
        return null;
      }
      itemPoseInputs[i] = { allow: allow.slice(), set: setPose.slice() };
    }
    let activePose;
    try {
      activePose = C.ActivePose;
    } catch {
      return null;
    }
    if (!Array.isArray(activePose) || !poseNamesAreCacheable(activePose, poseRecord, usedPoseNames)) {
      return null;
    }
    const poseDefs = [];
    for (const name of usedPoseNames) {
      const entry = poseRecord[name];
      if (!isObject3(entry) || typeof entry.Category !== "string") return null;
      poseDefs.push({ name, entry, category: entry.Category });
    }
    return {
      items,
      assets,
      itemPoseInputs,
      activePose: activePose.slice(),
      poseDefs,
      catalogRef: catalog,
      catalogLength: catalog.length,
      catalogFirst: catalog[0],
      catalogLast: catalog[catalog.length - 1],
      catalogCategories
    };
  }
  function poseSnapshotMatches(snapshot, C, win, poseMapping) {
    if (!isObject3(C) || C.CharacterID !== HELPER_CHARACTER_ID2) return false;
    const appearance = C.Appearance;
    const items = snapshot.items;
    if (!Array.isArray(appearance) || appearance.length !== items.length) return false;
    const length = items.length;
    if (length > 0 && appearance[length - 1] !== items[length - 1]) return false;
    const assets = snapshot.assets;
    const inputs = snapshot.itemPoseInputs;
    for (let i = 0; i < length; i++) {
      const item = appearance[i];
      if (item !== items[i] || !isObject3(item)) return false;
      const asset = item.Asset;
      const property = item.Property;
      if (asset !== assets[i] || !isObject3(asset) || !isObject3(property)) return false;
      const allow = resolveArrayProperty(item, "AllowActivePose");
      const storedInput = inputs[i];
      if (!allow || allow.length === 0) {
        if (storedInput !== null) return false;
        continue;
      }
      if (storedInput === null || !Array.isArray(allow) || !sameArray(allow, storedInput.allow)) {
        return false;
      }
      const setPose = resolveArrayProperty(item, "SetPose");
      if (!Array.isArray(setPose) || !sameArray(setPose, storedInput.set)) return false;
    }
    const activePose = C.ActivePose;
    if (!Array.isArray(activePose) || !sameArray(activePose, snapshot.activePose)) return false;
    if (!isObject3(poseMapping)) return false;
    if (!snapshot.pose.BodyFull) {
      if (snapshot.upperDependsOnOld && !sameValue(poseMapping.BodyUpper ?? "BaseUpper", snapshot.pose.BodyUpper)) {
        return false;
      }
      if (snapshot.lowerDependsOnOld && !sameValue(poseMapping.BodyLower ?? "BaseLower", snapshot.pose.BodyLower)) {
        return false;
      }
    }
    const poseRecord = readPoseRecord(win);
    if (!isObject3(poseRecord)) return false;
    const poseDefs = snapshot.poseDefs;
    for (let i = 0; i < poseDefs.length; i++) {
      const def = poseDefs[i];
      const entry = poseRecord[def.name];
      if (entry !== def.entry || !isObject3(entry) || entry.Category !== def.category) {
        return false;
      }
    }
    const catalog = readPoseCatalog(win);
    if (!Array.isArray(catalog)) return false;
    if (catalog !== snapshot.catalogRef || catalog.length !== snapshot.catalogLength || catalog[0] !== snapshot.catalogFirst || catalog[catalog.length - 1] !== snapshot.catalogLast || catalog.length !== snapshot.catalogCategories.length) {
      return false;
    }
    for (let i = 0; i < catalog.length; i++) {
      if (catalog[i] === null || catalog[i] === void 0) return false;
      if (!sameValue(catalog[i].Category, snapshot.catalogCategories[i])) return false;
    }
    return true;
  }
  function copyAllowedMapping(mapping) {
    if (!isObject3(mapping)) return null;
    const keys = Object.keys(mapping);
    const copy = {};
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const value = mapping[key];
      if (!Array.isArray(value)) return null;
      copy[key] = value.slice();
    }
    return copy;
  }
  function copyPoseMapping(mapping) {
    if (!isObject3(mapping)) return null;
    const keys = Object.keys(mapping);
    const copy = {};
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      copy[key] = mapping[key];
    }
    return copy;
  }
  function estimateEffectBytes(snapshot) {
    let elements = snapshot.effect.length + snapshot.attribute.length;
    for (let i = 0; i < snapshot.items.length; i++) {
      if (snapshot.propEffects[i] !== null) elements += snapshot.propEffects[i].length;
      if (snapshot.assetEffects[i] !== null) elements += snapshot.assetEffects[i].length;
      elements += snapshot.attributes[i].length;
    }
    return 160 + snapshot.items.length * 48 + elements * 8;
  }
  function estimatePoseBytes(snapshot) {
    let elements = snapshot.activePose.length + snapshot.poseDefs.length * 3 + snapshot.catalogCategories.length;
    for (let i = 0; i < snapshot.items.length; i++) {
      const input = snapshot.itemPoseInputs[i];
      if (input !== null) elements += input.allow.length + input.set.length;
    }
    const allowedKeys = Object.keys(snapshot.allowed);
    for (let i = 0; i < allowedKeys.length; i++) {
      elements += snapshot.allowed[allowedKeys[i]].length + 1;
    }
    elements += Object.keys(snapshot.pose).length;
    return 224 + snapshot.items.length * 64 + elements * 8;
  }
  function createHelperDerivedCache({ win = null, cacheManager = null, compat = null } = {}) {
    let snapshots = /* @__PURE__ */ new WeakMap();
    let trackedHelpers = /* @__PURE__ */ new WeakSet();
    let snapshotCount = 0;
    let estimatedBytes = 0;
    let effectHits = 0;
    let effectBaseCalls = 0;
    let poseHits = 0;
    let poseBaseCalls = 0;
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
      snapshots = /* @__PURE__ */ new WeakMap();
      trackedHelpers = /* @__PURE__ */ new WeakSet();
      snapshotCount = 0;
      estimatedBytes = 0;
      reportToManager();
    }
    function readHelperCandidate(args) {
      try {
        const C = args ? args[0] : void 0;
        if (isObject3(C) && C.CharacterID === HELPER_CHARACTER_ID2) return C;
      } catch {
      }
      return null;
    }
    function setSnapshot(C, key, snapshot) {
      const existing = snapshots.get(C);
      const previousBytes = existing && typeof existing.bytes === "number" ? existing.bytes : 0;
      const entry = existing || { effect: null, pose: null, bytes: 0 };
      entry[key] = snapshot;
      entry.bytes = (entry.effect ? entry.effect.bytes : 0) + (entry.pose ? entry.pose.bytes : 0);
      snapshots.set(C, entry);
      if (!trackedHelpers.has(C)) {
        trackedHelpers.add(C);
        snapshotCount += 1;
      }
      estimatedBytes += entry.bytes - previousBytes;
      if (estimatedBytes < 0) estimatedBytes = 0;
      reportToManager();
    }
    function deleteSnapshot(C, key) {
      const entry = snapshots.get(C);
      if (!entry || !entry[key]) return;
      const previousBytes = entry.bytes;
      entry[key] = null;
      entry.bytes = (entry.effect ? entry.effect.bytes : 0) + (entry.pose ? entry.pose.bytes : 0);
      if (!entry.effect && !entry.pose) {
        snapshots.delete(C);
        if (trackedHelpers.has(C)) {
          trackedHelpers.delete(C);
          snapshotCount -= 1;
        }
      }
      estimatedBytes += entry.bytes - previousBytes;
      if (estimatedBytes < 0) estimatedBytes = 0;
      reportToManager();
    }
    if (cacheManager && typeof cacheManager.register === "function") {
      try {
        managerHandle = cacheManager.register({
          id: CACHE_ID3,
          category: CACHE_CATEGORIES.APPEARANCE,
          priority: CACHE_PRIORITIES.HOT,
          scope: CACHE_SCOPE3,
          getStats: () => ({
            bytes: estimatedBytes,
            entries: snapshotCount,
            hits: effectHits + poseHits,
            misses: effectBaseCalls + poseBaseCalls,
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
    function hookEffect(args, next) {
      if (disposed) return next(args);
      const C = readHelperCandidate(args);
      if (C === null) return next(args);
      let exclusive = false;
      try {
        exclusive = targetIsExclusive(compat, CHARACTER_LOAD_EFFECT_TARGET);
      } catch {
        exclusive = false;
      }
      if (!exclusive) {
        effectBaseCalls += 1;
        return next(args);
      }
      let hitSnapshot = null;
      try {
        const existing = snapshots.get(C);
        const candidate = existing ? existing.effect : null;
        if (candidate && effectSnapshotMatches(candidate, C)) hitSnapshot = candidate;
      } catch {
        hitSnapshot = null;
      }
      if (hitSnapshot !== null) {
        try {
          const effect = hitSnapshot.effect.slice();
          const attribute = hitSnapshot.attribute.slice();
          C._BlindLevel ?? (C._BlindLevel = 0);
          C._BlindLevel = void 0;
          C.Effect = effect;
          C.Attribute = attribute;
          effectHits += 1;
          return void 0;
        } catch {
        }
      }
      effectBaseCalls += 1;
      let result;
      try {
        result = next(args);
      } catch (error) {
        try {
          deleteSnapshot(C, "effect");
        } catch {
        }
        throw error;
      }
      try {
        const effect = C.Effect;
        const attribute = C.Attribute;
        if (Array.isArray(effect) && Array.isArray(attribute)) {
          const inputs = readEffectInputs(C);
          if (inputs !== null) {
            const snapshot = {
              items: inputs.items,
              assets: inputs.assets,
              propEffects: inputs.propEffects,
              assetEffects: inputs.assetEffects,
              attributes: inputs.attributes,
              effect: effect.slice(),
              attribute: attribute.slice(),
              bytes: 0
            };
            snapshot.bytes = estimateEffectBytes(snapshot);
            setSnapshot(C, "effect", snapshot);
          }
        }
      } catch {
      }
      return result;
    }
    function hookPose(args, next) {
      if (disposed) return next(args);
      const C = readHelperCandidate(args);
      if (C === null) return next(args);
      let exclusive = false;
      try {
        exclusive = targetIsExclusive(compat, POSE_REFRESH_TARGET);
      } catch {
        exclusive = false;
      }
      if (!exclusive) {
        poseBaseCalls += 1;
        return next(args);
      }
      let hitSnapshot = null;
      let validatedOldMapping = null;
      try {
        const existing = snapshots.get(C);
        const candidate = existing ? existing.pose : null;
        if (candidate) {
          const mapping = C.PoseMapping;
          if (poseSnapshotMatches(candidate, C, win, mapping)) {
            hitSnapshot = candidate;
            validatedOldMapping = mapping;
          }
        }
      } catch {
        hitSnapshot = null;
        validatedOldMapping = null;
      }
      if (hitSnapshot !== null) {
        try {
          const allowed = copyAllowedMapping(hitSnapshot.allowed);
          const pose = copyPoseMapping(hitSnapshot.pose);
          if (allowed !== null && pose !== null && isObject3(validatedOldMapping)) {
            if (validatedOldMapping.BodyHands) {
              delete validatedOldMapping[!validatedOldMapping.BodyUpper || validatedOldMapping.BodyUpper === "BaseUpper" ? "BodyUpper" : "BodyHands"];
            }
            C.AllowedActivePoseMapping = allowed;
            C.PoseMapping = pose;
            poseHits += 1;
            return void 0;
          }
        } catch {
        }
      }
      let oldPoseInputsValid = false;
      let prevUpper;
      let prevLower;
      try {
        const oldMapping = C.PoseMapping;
        if (isObject3(oldMapping)) {
          prevUpper = oldMapping.BodyUpper;
          prevLower = oldMapping.BodyLower;
          oldPoseInputsValid = true;
        }
      } catch {
        oldPoseInputsValid = false;
      }
      poseBaseCalls += 1;
      let result;
      try {
        result = next(args);
      } catch (error) {
        try {
          deleteSnapshot(C, "pose");
        } catch {
        }
        throw error;
      }
      if (oldPoseInputsValid) {
        try {
          const inputs = readPoseInputs(C, win);
          if (inputs !== null) {
            const allowed = copyAllowedMapping(C.AllowedActivePoseMapping);
            const pose = copyPoseMapping(C.PoseMapping);
            if (allowed !== null && pose !== null) {
              const hasBodyFull = !!pose.BodyFull;
              const snapshot = {
                items: inputs.items,
                assets: inputs.assets,
                itemPoseInputs: inputs.itemPoseInputs,
                activePose: inputs.activePose,
                upperDependsOnOld: !hasBodyFull && sameValue(pose.BodyUpper, prevUpper ?? "BaseUpper"),
                lowerDependsOnOld: !hasBodyFull && sameValue(pose.BodyLower, prevLower ?? "BaseLower"),
                poseDefs: inputs.poseDefs,
                catalogRef: inputs.catalogRef,
                catalogLength: inputs.catalogLength,
                catalogFirst: inputs.catalogFirst,
                catalogLast: inputs.catalogLast,
                catalogCategories: inputs.catalogCategories,
                allowed,
                pose,
                bytes: 0
              };
              snapshot.bytes = estimatePoseBytes(snapshot);
              setSnapshot(C, "pose", snapshot);
            }
          }
        } catch {
        }
      }
      return result;
    }
    return {
      effectTarget: CHARACTER_LOAD_EFFECT_TARGET,
      poseTarget: POSE_REFRESH_TARGET,
      hookEffect,
      hookPose,
      /** Drop all helper snapshots without touching counters or hook state. */
      clear() {
        clearSnapshots();
      },
      /** Drop snapshots and reset stats. Idempotent. */
      dispose() {
        if (disposed) return;
        disposed = true;
        clearSnapshots();
        effectHits = 0;
        effectBaseCalls = 0;
        poseHits = 0;
        poseBaseCalls = 0;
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
          effect: { fastPathHits: effectHits, baseCalls: effectBaseCalls },
          pose: { fastPathHits: poseHits, baseCalls: poseBaseCalls },
          estimatedBytes
        };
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
    let helperDerived = null;
    let hooks = {
      appearanceMap: false,
      inventorySort: false,
      replaceAppearance: false,
      characterLoadEffect: false,
      poseRefresh: false
    };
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
      try {
        if (set.helperDerived) set.helperDerived.dispose();
      } catch {
      }
    }
    function disposeControllers() {
      const set = { appearance, inventorySort, replaceAppearance, helperDerived };
      appearance = null;
      inventorySort = null;
      replaceAppearance = null;
      helperDerived = null;
      hooks = {
        appearanceMap: false,
        inventorySort: false,
        replaceAppearance: false,
        characterLoadEffect: false,
        poseRefresh: false
      };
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
          helperDerived = createHelperDerivedCache({ win, cacheManager, compat });
          localSet = { appearance, inventorySort, replaceAppearance, helperDerived };
          hooks = {
            appearanceMap: false,
            inventorySort: false,
            replaceAppearance: false,
            characterLoadEffect: false,
            poseRefresh: false
          };
          const hookFn = ctx && typeof ctx.hook === "function" ? ctx.hook : null;
          const register = (target, controller, key) => {
            if (hookFn === null) return;
            try {
              const ok = hookFn.call(ctx, target, MENU_CACHE_PRIORITY, controller);
              hooks[key] = ok === true;
            } catch (error) {
              hooks[key] = false;
              reportError2(`Menu cache hook '${target}' failed to register.`, error);
            }
          };
          register(APPEARANCE_MAP_TARGET, appearance.hook, "appearanceMap");
          register(INVENTORY_SORT_TARGET, inventorySort.hook, "inventorySort");
          register(REPLACE_APPEARANCE_TARGET, replaceAppearance.hook, "replaceAppearance");
          register(CHARACTER_LOAD_EFFECT_TARGET, helperDerived.hookEffect, "characterLoadEffect");
          register(POSE_REFRESH_TARGET, helperDerived.hookPose, "poseRefresh");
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
        try {
          if (helperDerived) helperDerived.clear();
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
        const helperStats = helperDerived ? helperDerived.getStats() : {
          effect: { fastPathHits: 0, baseCalls: 0 },
          pose: { fastPathHits: 0, baseCalls: 0 },
          estimatedBytes: 0
        };
        return {
          hooks: {
            appearanceMap: hooks.appearanceMap === true,
            inventorySort: hooks.inventorySort === true,
            replaceAppearance: hooks.replaceAppearance === true,
            characterLoadEffect: hooks.characterLoadEffect === true,
            poseRefresh: hooks.poseRefresh === true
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
          },
          helperDerived: {
            effect: {
              fastPathHits: helperStats.effect.fastPathHits,
              baseCalls: helperStats.effect.baseCalls
            },
            pose: {
              fastPathHits: helperStats.pose.fastPathHits,
              baseCalls: helperStats.pose.baseCalls
            },
            estimatedBytes: helperStats.estimatedBytes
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
            (deadline) => {
              if (pending === entry) pending = null;
              if (disposed) return;
              if (!deadline || deadline.didTimeout === true) {
                stats.deferred += 1;
                stopWithoutWork();
                return;
              }
              runStep();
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

  // src/entry/userscript.js
  var modules = [
    ...chatModules,
    ...memoryModules,
    ...renderingModules,
    ...runtimeModules,
    ...networkingModules,
    ...menuCacheModules,
    ...menuPreloadModules
  ];
  void startBco({ modules });
})();
