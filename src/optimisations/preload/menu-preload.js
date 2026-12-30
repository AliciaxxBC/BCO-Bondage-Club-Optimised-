/**
 * BCO menu text preloading.
 *
 * Verified against Bondage Club R135 (live 2026-12-27):
 * - `CommonSetScreen` -> `TextLoad()` awaits every screen's CSV text file on
 *   first open. Cold first opens in headless Chrome on live R135 took
 *   100-735 ms per menu while the CSVs are tiny (about 30 KB in total for all
 *   menu screens; `Assets/LayerNames.csv` is 175 KB).
 * - `TextPrefetch(module, screen)` and `TextPrefetchFile(file)` are the game's
 *   own idempotent prefetch helpers. They share `TextAllScreenCache` and
 *   `CommonCSVCache`, so prefetching never causes a duplicate fixed-path fetch
 *   when the game later needs the same file.
 * - `ItemColorLoad` creates fresh `TextCache` objects for
 *   `Assets/LayerNames.csv` and `Assets/ColorGroups.csv`; the game's CSV cache
 *   makes those loads instant once the files were fetched once.
 * - `GameReadyState.load` (top-level `const`, not on `window`) resolves after
 *   `GameStart()` finishes loading the Login screen. `ScreenIsLoading` is true
 *   while `CommonSetScreenWrapped` loads a screen.
 *
 * This module waits for essential startup, then asks the game's prefetch
 * helpers for one verified file per genuine idle callback. A timeout-only
 * `requestIdleCallback` (didTimeout === true) means the browser has no idle
 * time: the module stops without prefetching more files and arms no retry, so
 * it cannot compete with busy gameplay. It also never runs during screen
 * loading (it defers with one bounded retry timer), never uses polling or
 * permanent timers, and stops immediately on disposal. No game functions are
 * hooked and no UI or diagnostics counters are added.
 */
import { BCO_LIMITS } from '../../shared/constants.js';

/**
 * Verified R135 text targets, in prefetch order.
 *
 * Screen entries use `Screens/<module>/<screen>/Text_<screen>.csv`.
 * File entries are asset CSVs read lazily by ItemColor/Layering.
 * All 11 URLs were verified HTTP 200 on live R135. Do not add
 * `Text_ItemColor.csv` or `Text_ActivityDictionary.csv` (they do not exist).
 */
export const MENU_PREFETCH_TARGETS = Object.freeze([
  Object.freeze({ module: 'Character', screen: 'Appearance' }),
  Object.freeze({ module: 'Character', screen: 'Wardrobe' }),
  Object.freeze({ module: 'Character', screen: 'InformationSheet' }),
  Object.freeze({ module: 'Character', screen: 'Preference' }),
  Object.freeze({ file: 'Assets/LayerNames.csv' }),
  Object.freeze({ file: 'Assets/ColorGroups.csv' }),
  Object.freeze({ module: 'Character', screen: 'FriendList' }),
  Object.freeze({ module: 'Character', screen: 'Title' }),
  Object.freeze({ module: 'Character', screen: 'OnlineProfile' }),
  Object.freeze({ module: 'Character', screen: 'BackgroundSelection' }),
  Object.freeze({ module: 'Character', screen: 'Relog' }),
]);

/** Empty stats snapshot (also used before init). */
function emptyStats() {
  return {
    started: false,
    finished: false,
    unavailable: false,
    prefetched: 0,
    deferred: 0,
    errors: 0,
    remaining: 0,
  };
}

/**
 * Read the game's startup promise. `GameReadyState` is a top-level `const` in
 * R135 (lexical binding, not a window property), so try the lexical name first
 * and fall back to a window property for tests/other wrappers.
 *
 * @param {any} win
 * @returns {PromiseLike<unknown> | null}
 */
function readGameLoadPromise(win) {
  try {
    if (
      typeof GameReadyState !== 'undefined' &&
      GameReadyState &&
      GameReadyState.load &&
      typeof GameReadyState.load.then === 'function'
    ) {
      return GameReadyState.load;
    }
  } catch {
    // Ignore lookup/runtime errors and use the window fallback.
  }
  try {
    const state = win && win.GameReadyState;
    if (state && state.load && typeof state.load.then === 'function') return state.load;
  } catch {
    // Ignore hostile window getters.
  }
  return null;
}

/**
 * True while the game is loading a screen. Uses the window boolean when
 * present (it is a top-level `var` in R135), with a lexical fallback.
 *
 * @param {any} win
 * @returns {boolean}
 */
function isScreenLoading(win) {
  try {
    if (win && typeof win.ScreenIsLoading === 'boolean') return win.ScreenIsLoading;
  } catch {
    // Fall through to the lexical check.
  }
  try {
    return typeof ScreenIsLoading !== 'undefined' && ScreenIsLoading === true;
  } catch {
    return false;
  }
}

/**
 * Create a preload controller bound to one window. Exported for unit tests;
 * production code uses `createMenuPreloadModule`.
 *
 * @param {{ win?: any, targets?: readonly object[] }} [options]
 */
export function createMenuPreloadController({ win = null, targets = MENU_PREFETCH_TARGETS } = {}) {
  const stats = {
    started: false,
    finished: false,
    unavailable: false,
    prefetched: 0,
    deferred: 0,
    errors: 0,
  };
  /** @type {object[]} */
  let queue = Array.isArray(targets) ? targets.slice() : [];
  /** @type {{ kind: 'idle' | 'timeout', handle: any } | null} */
  let pending = null;
  let disposed = false;

  function cancelPending() {
    const entry = pending;
    pending = null;
    if (!entry || !win) return;
    try {
      if (entry.kind === 'idle') {
        if (typeof win.cancelIdleCallback === 'function') win.cancelIdleCallback(entry.handle);
      } else if (typeof win.clearTimeout === 'function') {
        win.clearTimeout(entry.handle);
      }
    } catch {
      // Cleanup must never throw.
    }
  }

  /**
   * Schedule one timeout. Returns false when no timer API is usable.
   *
   * @param {() => void} fn
   * @param {number} delay
   * @returns {boolean}
   */
  function scheduleTimeout(fn, delay) {
    if (disposed || !win || typeof win.setTimeout !== 'function') return false;
    cancelPending();
    const entry = { kind: /** @type {'timeout'} */ ('timeout'), handle: null };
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
    if (win && typeof win.requestIdleCallback === 'function') {
      cancelPending();
      const entry = { kind: /** @type {'idle'} */ ('idle'), handle: null };
      pending = entry;
      try {
        const handle = win.requestIdleCallback(
          (deadline) => {
            if (pending === entry) pending = null;
            if (disposed) return;
            if (!deadline || deadline.didTimeout === true) {
              // No genuine idle time. Stop quietly instead of starting network
              // work during active play; only a fresh init can schedule again.
              stats.deferred += 1;
              stopWithoutWork();
              return;
            }
            runStep();
          },
          { timeout: BCO_LIMITS.MENU_PRELOAD_IDLE_TIMEOUT_MS },
        );
        entry.handle = handle;
        return;
      } catch {
        if (pending === entry) pending = null;
        // Fall through to the timer fallback below.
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
      // Do not consume the queue item while a screen is loading. One bounded
      // retry timer; no polling when the game is idle.
      if (
        !scheduleTimeout(() => {
          if (!disposed) scheduleIdle();
        }, BCO_LIMITS.MENU_PRELOAD_BUSY_RETRY_MS)
      ) {
        stopWithoutWork();
      }
      return;
    }
    if (queue.length === 0) {
      stats.finished = true;
      return;
    }

    const target = queue[0];
    const isFile = !!target && typeof target.file === 'string';
    const isScreen =
      !!target &&
      !isFile &&
      typeof target.module === 'string' &&
      typeof target.screen === 'string';
    if (!isFile && !isScreen) {
      // Defensive: fixed targets are valid; skip a malformed entry rather than
      // stalling the whole queue.
      queue.shift();
      stats.errors += 1;
      if (queue.length === 0) {
        stats.finished = true;
      } else {
        scheduleIdle();
      }
      return;
    }

    const fnName = isFile ? 'TextPrefetchFile' : 'TextPrefetch';
    if (!win || typeof win[fnName] !== 'function') {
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
            // Game startup failed; do not compete with it. Stop quietly.
            if (!disposed) stopWithoutWork();
          },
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
      remaining: disposed ? 0 : queue.length,
    };
  }

  return { start, dispose, getStats };
}

/**
 * Create the BCO `menu-preload` module.
 *
 * @returns {{ id: string, init: (ctx: any) => void, dispose: () => void, getStats: () => object }}
 */
export function createMenuPreloadModule() {
  /** @type {ReturnType<typeof createMenuPreloadController> | null} */
  let controller = null;

  return {
    id: 'menu-preload',

    init(ctx) {
      let next = null;
      try {
        if (controller) controller.dispose();
        const win = ctx && ctx.win ? ctx.win : null;
        next = createMenuPreloadController({ win });
        controller = next;
        next.start();
        if (ctx && typeof ctx.onDispose === 'function') {
          try {
            ctx.onDispose(() => {
              next.dispose();
            });
          } catch {
            // Disposal registration failures must not break the module.
          }
        }
      } catch (error) {
        if (next) next.dispose();
        if (controller === next) controller = null;
        try {
          if (ctx && ctx.diagnostics && typeof ctx.diagnostics.error === 'function') {
            ctx.diagnostics.error('Menu preload module failed to initialise.', error);
          }
        } catch {
          // Diagnostics must never throw into the core registry.
        }
      }
    },

    dispose() {
      if (controller) controller.dispose();
    },

    getStats() {
      return controller ? controller.getStats() : emptyStats();
    },
  };
}

/** Modules exported to the BCO registry. */
export const menuPreloadModules = [createMenuPreloadModule()];
