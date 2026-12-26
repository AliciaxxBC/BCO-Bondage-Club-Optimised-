// ==UserScript==
// @name         BCO - Bondage Club Optimised
// @namespace    https://github.com/AliciaxxBC/BCO-Bondage-Club-Optimised-
// @version      1.0.0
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
  var BCO_VERSION = "1.0.0";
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
    /** Maximum number of retired (detached) message entries kept for reply lookups. */
    CHAT_ARCHIVE_ENTRIES: 300,
    /** Maximum number of sent chat inputs kept by the game for PageUp/PageDown recall. */
    SENT_MESSAGE_HISTORY: 200,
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
      const record = {
        target,
        priority,
        moduleId: moduleId ?? null,
        remover: null,
        inactive: false
      };
      const wrapped = function bcoIsolatedHook(args, next) {
        if (record.inactive) return next(args);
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
          record.inactive = true;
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
        callRemover(record);
      }
    }
    function removeAll() {
      for (let i = records.length - 1; i >= 0; i--) {
        const record = records[i];
        records.splice(i, 1);
        callRemover(record);
      }
    }
    return {
      hook,
      removeModule,
      removeAll,
      size: () => records.length
    };
  }

  // src/core/registry.js
  function createRegistry({ win, api, diagnostics, hookManager, now }) {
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
      list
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
          getDiagnostics: () => controller.getDiagnostics()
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
      const hookManager = createHookManager({ win, api, diagnostics });
      const registry = createRegistry({ win, api, diagnostics, hookManager, now });
      for (const module of modules2) {
        try {
          registry.register(module);
        } catch {
          diagnostics.event("Module registration failed for an invalid module entry.");
        }
      }
      const moduleList = registry.initAll();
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
    const entries = [];
    const byMsgId = /* @__PURE__ */ new Map();
    const elements = /* @__PURE__ */ new Set();
    let evicted = 0;
    return {
      get limit() {
        return maxEntries;
      },
      get size() {
        return entries.length;
      },
      get evicted() {
        return evicted;
      },
      /**
       * Add a retired element. Returns how many entries were evicted.
       * Re-adding an element that is already archived is ignored.
       *
       * @param {Element} el
       * @param {string | null} [msgId]
       * @returns {number}
       */
      put(el, msgId = null) {
        if (!el || elements.has(el)) return 0;
        const entry = {
          el,
          msgId: msgId == null || msgId === "" ? null : String(msgId)
        };
        entries.push(entry);
        elements.add(el);
        if (entry.msgId !== null) {
          byMsgId.set(entry.msgId, entry);
        }
        let removed = 0;
        while (entries.length > maxEntries) {
          const old = entries.shift();
          if (!old) break;
          elements.delete(old.el);
          if (old.msgId !== null && byMsgId.get(old.msgId) === old) {
            byMsgId.delete(old.msgId);
          }
          evicted += 1;
          removed += 1;
        }
        return removed;
      },
      /**
       * Look up an archived message element by its message id.
       *
       * @param {string | number | null | undefined} msgId
       * @returns {Element | null}
       */
      get(msgId) {
        if (msgId == null || msgId === "") return null;
        const entry = byMsgId.get(String(msgId));
        return entry ? entry.el : null;
      },
      /**
       * @param {Element | null | undefined} el
       * @returns {boolean}
       */
      has(el) {
        return !!el && elements.has(el);
      },
      /** Release every held element reference. */
      clear() {
        entries.length = 0;
        byMsgId.clear();
        elements.clear();
      }
    };
  }

  // src/optimisations/chat/retention.js
  var CHAT_LOG_ID = "TextAreaChatLog";
  var MESSAGE_CLASS = "ChatMessage";
  var SEPARATOR_CLASS = "chat-room-sep";
  function isSeparator(el) {
    return !!el && !!el.classList && el.classList.contains(SEPARATOR_CLASS);
  }
  function isMessageElement(el) {
    return !!el && !!el.classList && el.classList.contains(MESSAGE_CLASS) && !el.classList.contains(SEPARATOR_CLASS);
  }
  function extractMsgId(el) {
    try {
      const node = typeof el.querySelector === "function" ? el.querySelector("[msgid]") : null;
      const id = node && typeof node.getAttribute === "function" ? node.getAttribute("msgid") : null;
      return id == null || id === "" ? null : id;
    } catch {
      return null;
    }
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
  function createChatRetention({
    win,
    diagnostics = {},
    activeLimit = BCO_LIMITS.CHAT_ACTIVE_MESSAGES,
    archiveLimit = BCO_LIMITS.CHAT_ARCHIVE_ENTRIES
  }) {
    const limit = Number.isFinite(activeLimit) && activeLimit >= 1 ? Math.floor(activeLimit) : BCO_LIMITS.CHAT_ACTIVE_MESSAGES;
    const archive = createMessageArchive({ limit: archiveLimit });
    let owner = null;
    let pruningDisabled = false;
    let reported = false;
    let appended = 0;
    let retired = 0;
    let separatorsRetired = 0;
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
      return doc.getElementById(CHAT_LOG_ID);
    }
    function resetArchive() {
      archive.clear();
      owner = null;
      lastNotedEvicted = archive.evicted;
      note("chat.archiveSize", 0);
    }
    function ensureOwner(chatLog) {
      if (owner !== chatLog) {
        archive.clear();
        owner = chatLog;
        lastNotedEvicted = archive.evicted;
        note("chat.archiveSize", 0);
      }
    }
    function getActiveSeparator() {
      try {
        const sep = win && win.ChatRoomSep;
        return sep && sep.ActiveElem ? sep.ActiveElem : null;
      } catch {
        return null;
      }
    }
    function pruneBeforeAppend(chatLog) {
      ensureOwner(chatLog);
      if (pruningDisabled) return;
      const children = chatLog.children;
      let messageCount = 0;
      for (let i = 0; i < children.length; i += 1) {
        if (isMessageElement(children[i])) messageCount += 1;
      }
      const excess = messageCount + 1 - limit;
      if (excess <= 0) return;
      const retiring = [];
      for (let i = 0; i < children.length && retiring.length < excess; i += 1) {
        if (isMessageElement(children[i])) retiring.push(children[i]);
      }
      const activeSeparator = getActiveSeparator();
      const planned = new Set(retiring);
      const plannedSeparators = [];
      for (const el of retiring) {
        let prev = el.previousElementSibling;
        while (prev && planned.has(prev)) prev = prev.previousElementSibling;
        let next = el.nextElementSibling;
        while (next && planned.has(next)) next = next.nextElementSibling;
        if (isSeparator(prev) && prev !== activeSeparator && (!next || isSeparator(next))) {
          planned.add(prev);
          plannedSeparators.push(prev);
        }
      }
      const previousScrollTop = chatLog.scrollTop;
      const wasAtEnd = chatLog.scrollHeight - previousScrollTop - chatLog.clientHeight <= 1;
      let removedHeight = 0;
      if (!wasAtEnd) {
        for (const el of retiring) removedHeight += measureHeight(el);
        for (const sep of plannedSeparators) removedHeight += measureHeight(sep);
      }
      for (const el of retiring) {
        if (el.parentNode !== chatLog) continue;
        archive.put(el, extractMsgId(el));
        el.remove();
        retired += 1;
        counter("chat.retired");
      }
      for (const sep of plannedSeparators) {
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
    }
    function handlePruneFailure(error) {
      pruningDisabled = true;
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
      if (chatLog) {
        try {
          pruneBeforeAppend(chatLog);
        } catch (error) {
          handlePruneFailure(error);
        }
      }
      const result = next(args);
      appended += 1;
      counter("chat.appended");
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
        const archived = archive.get(
          /** @type {string} */
          String(id)
        );
        return archived || result;
      } catch (error) {
        reportError2("Chat retention reply lookup failed.", error);
        return result;
      }
    }
    function onScrollToReply(args, next) {
      try {
        const target = (
          /** @type {Element | null} */
          args[0] || null
        );
        if (target && archive.has(target) && target.isConnected !== true) {
          return void 0;
        }
      } catch {
      }
      return next(args);
    }
    function onClearAllElements(args, next) {
      const result = next(args);
      try {
        const chatLog = getChatLog();
        if (!chatLog || chatLog.isConnected === false) {
          resetArchive();
        }
      } catch (error) {
        reportError2("Chat retention cleanup failed.", error);
      }
      return result;
    }
    return {
      archive,
      onAppend,
      onGetById,
      onScrollToReply,
      onClearAllElements,
      resetArchive,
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
      init(ctx) {
        try {
          controller = createChatRetention({
            win: ctx.win,
            diagnostics: ctx.diagnostics,
            activeLimit: options.activeLimit ?? BCO_LIMITS.CHAT_ACTIVE_MESSAGES,
            archiveLimit: options.archiveLimit ?? BCO_LIMITS.CHAT_ARCHIVE_ENTRIES
          });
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
              if (controller) controller.resetArchive();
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
      getStats() {
        return controller ? controller.getStats() : null;
      }
    };
  }

  // src/optimisations/chat/index.js
  var chatModules = [createChatRetentionModule()];

  // src/optimisations/memory/history-cap.js
  var HISTORY_CAP_PRIORITY = -100;
  function capSentMessageHistory(win, diagnostics = null) {
    const history = win && win.ChatRoomLastMessage;
    if (!Array.isArray(history)) return 0;
    const limit = BCO_LIMITS.SENT_MESSAGE_HISTORY;
    const excess = history.length - limit;
    if (excess <= 0) return 0;
    history.splice(0, excess);
    const index = win.ChatRoomLastMessageIndex;
    if (typeof index === "number" && Number.isFinite(index)) {
      const clamped = Math.min(Math.max(index, 0), history.length);
      if (clamped !== index) win.ChatRoomLastMessageIndex = clamped;
    }
    if (diagnostics && typeof diagnostics.counter === "function") {
      diagnostics.counter("memory.historyTrimmed", excess);
    }
    return excess;
  }
  function installHistoryCap(ctx) {
    let failed = false;
    return ctx.hook("ChatRoomSendChat", HISTORY_CAP_PRIORITY, function bcoHistoryCapHook(args, next) {
      const result = next(args);
      if (failed) return result;
      try {
        capSentMessageHistory(ctx.win, ctx.diagnostics);
      } catch (error) {
        failed = true;
        if (ctx.diagnostics && typeof ctx.diagnostics.error === "function") {
          ctx.diagnostics.error("Sent-message history cap failed and was disabled.", error);
        }
      }
      return result;
    });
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
    let failed = false;
    return ctx.hook("ChatRoomLeave", ROOM_CLEANUP_PRIORITY, function bcoRoomCleanupHook(args, next) {
      const result = next(args);
      if (failed) return result;
      try {
        if (args[0] !== true) {
          releaseOnlineCharacters(ctx.win, ctx.diagnostics);
        }
      } catch (error) {
        failed = true;
        if (ctx.diagnostics && typeof ctx.diagnostics.error === "function") {
          ctx.diagnostics.error("Room character cleanup failed and was disabled.", error);
        }
      }
      return result;
    });
  }

  // src/optimisations/memory/resource-report.js
  function readSentHistory(win) {
    const limit = BCO_LIMITS.SENT_MESSAGE_HISTORY;
    try {
      const history = win ? win.ChatRoomLastMessage : null;
      return { length: Array.isArray(history) ? history.length : null, limit };
    } catch {
      return { length: null, limit };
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
      sentHistory: { length: null, limit: BCO_LIMITS.SENT_MESSAGE_HISTORY },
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
          installHistoryCap(ctx);
        } catch (error) {
          reportError(diagnostics, "Memory module could not install the sent-history cap.", error);
        }
        try {
          installRoomCleanup(ctx);
        } catch (error) {
          reportError(diagnostics, "Memory module could not install the room cleanup hook.", error);
        }
      },
      getStats() {
        const limits = { sentMessageHistory: BCO_LIMITS.SENT_MESSAGE_HISTORY };
        if (!win) {
          return { limits, ...emptyResourceStats() };
        }
        try {
          return { limits, ...collectResourceStats(win) };
        } catch (error) {
          reportError(diagnostics, "Memory resource report failed.", error);
          return { limits, ...emptyResourceStats() };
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
    let pending = null;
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
      const work = pending;
      pending = null;
      if (disposed || !work) {
        return;
      }
      count("rendering.inputPasses");
      lastPassAt = now();
      try {
        work.next(work.args);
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
      pending = { next, args };
      if (!scheduled) {
        schedule();
      }
      return void 0;
    }
    function dispose() {
      disposed = true;
      pending = null;
      if (scheduled) {
        clearScheduled();
      }
      cancelScheduled = null;
    }
    function getStats() {
      return {
        pending: pending !== null,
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
  var renderingModules = [createRenderingModule()];

  // src/optimisations/networking/server-state.js
  function readRateLimitQueue(win) {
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
  function createSendMonitor({ win, diagnostics, now }) {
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
        if (typeof kind === "string" && Object.prototype.hasOwnProperty.call(CHAT_KIND_COUNTERS, kind)) {
          diagnostics.counter(CHAT_KIND_COUNTERS[kind]);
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
      const limit = readRateLimit(win);
      if (limit === null) return;
      if (length > 0) {
        if (!saturated) {
          saturated = true;
          diagnostics.counter("net.rateLimitEpisodes");
          diagnostics.event(
            `Outgoing queue is holding ${length} message(s) after a send; the game rate limit (${limit} messages per window) is full.`
          );
          diagnostics.warn(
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
        try {
          const before = readRateLimitQueue(win);
          if (saturated && (!before || before.length === 0)) saturated = false;
        } catch {
        }
        const result = next(args);
        try {
          observe(args);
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
  function createConnectionMonitor({ win, diagnostics }) {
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
          if (queueKnown && pending > 0) {
            diagnostics.counter("net.disconnectQueued", pending);
            diagnostics.event(`Disconnected with ${pending} outgoing message(s) still queued.`);
            diagnostics.warn(
              `Connection lost while ${pending} outgoing message(s) were still queued. BCO does not resend them automatically.`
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
          const sendMonitor = createSendMonitor({ win: ctx.win, diagnostics: ctx.diagnostics, now });
          const connectionMonitor = createConnectionMonitor({ win: ctx.win, diagnostics: ctx.diagnostics });
          runtime = { sendMonitor, connectionMonitor };
          ctx.hook("ServerSend", 0, sendMonitor.hook);
          ctx.hook("ServerConnect", 0, connectionMonitor.onConnect);
          ctx.hook("ServerDisconnect", 0, connectionMonitor.onDisconnect);
          ctx.hook("ServerReconnecting", 0, connectionMonitor.onReconnecting);
        } catch (err) {
          try {
            ctx.diagnostics.error("Networking diagnostics module could not initialise.", err);
          } catch {
          }
        }
      },
      getStats() {
        if (!runtime) {
          return { saturated: false, connected: null, lastChatQueuedAt: null };
        }
        try {
          const send = runtime.sendMonitor.getStats();
          const connection = runtime.connectionMonitor.getStats();
          return {
            saturated: !!send.saturated,
            connected: connection.connected,
            lastChatQueuedAt: send.lastChatQueuedAt
          };
        } catch {
          return null;
        }
      }
    };
  }
  var networkingModule = createNetworkingModule();
  var networkingModules = [networkingModule];

  // src/entry/userscript.js
  var modules = [
    ...chatModules,
    ...memoryModules,
    ...renderingModules,
    ...networkingModules
  ];
  void startBco({ modules });
})();
