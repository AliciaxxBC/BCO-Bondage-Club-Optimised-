/**
 * BCO bootstrap.
 *
 * Entry point flow: duplicate guard -> resolve game Mod SDK -> wait for game
 * functions -> register BCO -> initialise modules -> expose diagnostics.
 * `startBco` never rejects and never alerts.
 */
import {
  BCO_VERSION,
  BCO_NAME,
  BCO_FULL_NAME,
  BCO_REPOSITORY,
} from '../shared/constants.js';
import { getGameSdk, registerBcoMod } from './sdk.js';
import { createDiagnostics } from './diagnostics.js';
import { createHookManager } from './hooks.js';
import { createRegistry } from './registry.js';
import { createCacheManager } from '../shared/cache-manager.js';
import { createAddonCompatGate } from '../shared/addon-compat.js';
import { waitForGame } from './lifecycle.js';

/**
 * Start BCO in the given game window.
 *
 * @param {{
 *   win?: Window,
 *   modules?: unknown[],
 *   logger?: Pick<Console, 'info' | 'warn' | 'error'>,
 *   now?: () => number,
 *   readyTimeoutMs?: number,
 *   readyIntervalMs?: number,
 * }} [options]
 * @returns {Promise<{
 *   status: 'active' | 'skipped' | 'failed' | 'disposed',
 *   dispose: () => void,
 *   getDiagnostics: () => { version: string, status: string, modules: object[], diagnostics: object },
 * } | null>}
 */
export async function startBco(options = {}) {
  let win;
  try {
    if (options && Object.prototype.hasOwnProperty.call(options, 'win') && options.win !== undefined) {
      win = options.win;
    } else {
      win = typeof window !== 'undefined' ? window : undefined;
    }
  } catch {
    win = undefined;
  }
  const logger =
    options && options.logger && typeof options.logger === 'object' ? options.logger : console;
  const now = options && typeof options.now === 'function' ? options.now : Date.now;
  const modules = options && Array.isArray(options.modules) ? options.modules : [];
  const readyTimeoutMs = options && options.readyTimeoutMs !== undefined ? options.readyTimeoutMs : 15000;
  const readyIntervalMs = options && options.readyIntervalMs !== undefined ? options.readyIntervalMs : 250;
  const diagnostics = createDiagnostics({ logger, now });
  /** @type {Record<string, Function>} */
  let publicApiMethods = {};
  /** @type {ReturnType<typeof createAddonCompatGate> | null} */
  let compat = null;
  const RESERVED_PUBLIC_NAMES = new Set(['version', 'status', 'dispose', 'getDiagnostics']);

  /**
   * Keep only valid, non-reserved module API functions.
   *
   * @param {unknown} candidate
   * @returns {Record<string, Function>}
   */
  const collectPublicApi = (candidate) => {
    /** @type {Record<string, Function>} */
    const result = {};
    if (!candidate || typeof candidate !== 'object') return result;
    for (const [name, value] of Object.entries(candidate)) {
      if (
        typeof value !== 'function' ||
        RESERVED_PUBLIC_NAMES.has(name) ||
        !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)
      ) {
        diagnostics.event(`Skipped public API name '${name}'.`);
        continue;
      }
      result[name] = value;
    }
    return result;
  };

  /**
   * Expose the frozen public handle unless another BCO value already exists.
   *
   * @param {'active' | 'skipped' | 'failed'} status
   * @param {{ dispose: () => void, getDiagnostics: () => object }} controller
   */
  const exposePublic = (status, controller) => {
    try {
      if (win && win.BCO !== undefined && win.BCO !== null) {
        diagnostics.warn('A global BCO name already exists; keeping the existing value.');
        return;
      }
      if (!win) return;
      win.BCO = Object.freeze({
        version: BCO_VERSION,
        // Live status of the controller (for example 'disposed' after dispose()).
        get status() {
          return typeof controller.getStatus === 'function' ? controller.getStatus() : status;
        },
        dispose: () => controller.dispose(),
        getDiagnostics: () => controller.getDiagnostics(),
        ...publicApiMethods,
      });
    } catch {
      diagnostics.event('Could not expose the BCO diagnostics handle.');
    }
  };

  /**
   * Build a controller that has no active Mod SDK registration.
   *
   * @param {'skipped' | 'failed'} status
   */
  const standaloneController = (status) => ({
    status,
    getStatus() {
      return status;
    },
    dispose() {},
    getDiagnostics() {
      return {
        version: BCO_VERSION,
        status,
        modules: [],
        caches: null,
        compat: null,
        diagnostics: diagnostics.snapshot(),
      };
    },
  });

  try {
    if (!win) {
      diagnostics.warn('No game window found. BCO did not start.');
      return null;
    }

    if (win.__BCO_LOADED__ === true) {
      diagnostics.warn('Already loaded in this page; skipping duplicate initialisation.');
      return null;
    }

    const sdk = getGameSdk(win);
    if (!sdk) {
      diagnostics.warn('Mod SDK (window.bcModSdk) not found. BCO did not start.');
      const controller = standaloneController('skipped');
      exposePublic('skipped', controller);
      return controller;
    }

    let ready = false;
    try {
      ready = await waitForGame(win, { timeoutMs: readyTimeoutMs, intervalMs: readyIntervalMs });
    } catch {
      ready = false;
    }
    diagnostics.note('game.ready', ready);

    const registration = registerBcoMod(sdk, {
      name: BCO_NAME,
      fullName: BCO_FULL_NAME,
      version: BCO_VERSION,
      repository: BCO_REPOSITORY,
    });

    if (!registration.ok) {
      if (registration.reason === 'duplicate') {
        diagnostics.warn('BCO is already registered with the Mod SDK; skipping duplicate initialisation.');
        return null;
      }
      diagnostics.error('Mod SDK registration failed. BCO did not start.', registration.error);
      const controller = standaloneController('failed');
      exposePublic('failed', controller);
      return controller;
    }

    const api = registration.api;
    const cacheManager = createCacheManager({ win, now });
    compat = createAddonCompatGate({ win, now });
    // Production module callbacks are audited to isolate their own BCO work
    // errors and delegate to next(args) once (or take an internally guarded
    // fast path). The light adapter avoids a per-call trackedNext closure while
    // preserving this, arguments, return values and base/external exceptions.
    const hookManager = createHookManager({ win, api, diagnostics, lightHooks: true });
    const registry = createRegistry({
      win,
      api,
      diagnostics,
      hookManager,
      now,
      caches: cacheManager,
      compat,
    });
    for (const module of modules) {
      try {
        registry.register(module);
      } catch {
        diagnostics.event('Module registration failed for an invalid module entry.');
      }
    }

    const moduleList = registry.initAll();
    publicApiMethods = collectPublicApi(
      typeof registry.getPublicApi === 'function' ? registry.getPublicApi() : {},
    );
    win.__BCO_LOADED__ = true;

    let disposed = false;
    const activeController = {
      get status() {
        return disposed ? 'disposed' : 'active';
      },
      getStatus() {
        return disposed ? 'disposed' : 'active';
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        try {
          registry.disposeAll();
        } catch {
          diagnostics.event('Module disposal failed.');
        }
        try {
          cacheManager.dispose();
        } catch {
          diagnostics.event('Cache manager disposal failed.');
        }
        try {
          if (compat) compat.dispose();
        } catch {
          diagnostics.event('Addon compatibility gate disposal failed.');
        }
        try {
          if (typeof api.unload === 'function') api.unload();
        } catch {
          diagnostics.event('Mod SDK unload failed.');
        }
        try {
          if (win.__BCO_LOADED__ === true) win.__BCO_LOADED__ = false;
        } catch {
          // Ignore cleanup problems.
        }
      },
      getDiagnostics() {
        return {
          version: BCO_VERSION,
          status: disposed ? 'disposed' : 'active',
          modules: registry.list(),
          hooks: typeof hookManager.describe === 'function' ? hookManager.describe() : [],
          caches: cacheManager.snapshot(),
          compat: compat ? compat.snapshot() : null,
          diagnostics: diagnostics.snapshot(),
        };
      },
    };

    exposePublic('active', activeController);

    const activeCount = moduleList.filter((entry) => entry.status === 'active').length;
    diagnostics.note('modules.active', activeCount);
    diagnostics.note('modules.total', moduleList.length);
    diagnostics.info(`v${BCO_VERSION} active: ${activeCount}/${moduleList.length} modules.`);
    return activeController;
  } catch (error) {
    try {
      diagnostics.error('Unexpected bootstrap failure. BCO did not start.', error);
    } catch {
      // Ignore logging problems.
    }
    try {
      const controller = standaloneController('failed');
      exposePublic('failed', controller);
      return controller;
    } catch {
      return null;
    }
  }
}
