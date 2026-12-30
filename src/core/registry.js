/**
 * Optimisation module registry.
 *
 * Each module owns its hooks and optional cleanup. A failing module is
 * disabled without affecting any other module.
 */

/**
 * @param {{
 *   win: Window,
 *   api: object,
 *   diagnostics: ReturnType<typeof import('./diagnostics.js').createDiagnostics>,
 *   hookManager: ReturnType<typeof import('./hooks.js').createHookManager>,
 *   now?: () => number,
 *   caches?: ReturnType<typeof import('../shared/cache-manager.js').createCacheManager> | null,
 *   compat?: ReturnType<typeof import('../shared/addon-compat.js').createAddonCompatGate> | null,
 * }} options
 */
export function createRegistry({
  win,
  api,
  diagnostics,
  hookManager,
  now,
  caches = null,
  compat = null,
}) {
  const clock = typeof now === 'function' ? now : () => Date.now();
  /**
   * @typedef {{
   *   id: string,
   *   status: 'pending' | 'active' | 'failed' | 'disposed',
   *   module: { id: string, init: (ctx: object) => void, dispose?: () => void, getStats?: () => object },
   *   ctx: object,
   *   cleanups: (() => void)[],
   * }} ModuleRecord
   */
  /** @type {ModuleRecord[]} */
  const records = [];
  /** @type {Set<string>} */
  const ids = new Set();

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
      if (typeof fn === 'function') record.cleanups.push(fn);
    },
    diagnostics,
    now: clock,
  });

  /**
   * Validate and add a module. Returns false for invalid or duplicate modules.
   *
   * @param {unknown} module
   * @returns {boolean}
   */
  function register(module) {
    if (
      !module ||
      typeof module !== 'object' ||
      typeof module.id !== 'string' ||
      module.id.length === 0 ||
      typeof module.init !== 'function'
    ) {
      diagnostics.warn('Skipped an invalid optimisation module.');
      return false;
    }
    if (ids.has(module.id)) {
      diagnostics.warn(`Skipped duplicate optimisation module '${module.id}'.`);
      return false;
    }
    ids.add(module.id);

    /** @type {ModuleRecord} */
    const record = {
      id: module.id,
      status: 'pending',
      module,
      ctx: null,
      cleanups: [],
    };
    record.ctx = createContext(record);
    records.push(record);
    return true;
  }

  /**
   * Initialise all pending modules in registration order.
   *
   * @returns {{ id: string, status: string, stats: object | null }[]}
   */
  function initAll() {
    for (const record of records) {
      if (record.status !== 'pending') continue;
      try {
        record.module.init(record.ctx);
        record.status = 'active';
      } catch (error) {
        record.status = 'failed';
        diagnostics.counter('modules.failed');
        diagnostics.error(`Module '${record.id}' failed to initialise and was disabled.`, error);
        hookManager.removeModule(record.id);
        runCleanups(record);
      }
    }
    return list();
  }

  /** Dispose all modules in reverse order. Safe to call more than once. */
  function disposeAll() {
    for (let i = records.length - 1; i >= 0; i--) {
      const record = records[i];
      if (record.status === 'disposed') continue;
      try {
        if (typeof record.module.dispose === 'function') record.module.dispose();
      } catch {
        diagnostics.event(`Dispose failed for module '${record.id}'.`);
      }
      runCleanups(record);
      hookManager.removeModule(record.id);
      record.status = 'disposed';
    }
  }

  /**
   * Collect optional public API functions from active modules. Names are
   * merged in registration order; a duplicate name is skipped and recorded as
   * an event. Bootstrap filters reserved and invalid names.
   *
   * @returns {Record<string, Function>}
   */
  function getPublicApi() {
    /** @type {Record<string, Function>} */
    const api = {};
    for (const record of records) {
      if (record.status !== 'active') continue;
      const exposed = record.module.publicApi;
      if (!exposed || typeof exposed !== 'object') continue;
      for (const [name, fn] of Object.entries(exposed)) {
        if (typeof fn !== 'function') continue;
        if (Object.prototype.hasOwnProperty.call(api, name)) {
          diagnostics.event(`Skipped duplicate public API '${name}'.`);
          continue;
        }
        api[name] = fn;
      }
    }
    return api;
  }

  /**
   * Snapshot module status and optional per-module statistics.
   *
   * @returns {{ id: string, status: string, stats: object | null }[]}
   */
  function list() {
    return records.map((record) => {
      let stats = null;
      if (
        record.status !== 'failed' &&
        record.status !== 'disposed' &&
        typeof record.module.getStats === 'function'
      ) {
        try {
          const value = record.module.getStats();
          stats = value && typeof value === 'object' ? value : null;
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
    getPublicApi,
  };
}
