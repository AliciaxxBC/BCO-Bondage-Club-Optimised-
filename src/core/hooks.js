/**
 * Mod SDK hook registration with safety guards and error isolation.
 *
 * Rules:
 * - Only hooks that already exist as functions are registered.
 * - Only `api.hookFunction` is used. BCO never patches function source text.
 * - A failing BCO callback is reported once and disabled; the base game call
 *   still runs. Base game errors propagate unchanged.
 */

/**
 * Resolve a dotted function path against the game window.
 *
 * @param {Window | undefined | null} win
 * @param {unknown} target
 * @returns {{ found: boolean, value: unknown }}
 */
export function resolvePath(win, target) {
  if (!win || typeof target !== 'string' || target.length === 0) {
    return { found: false, value: undefined };
  }
  const parts = target.split('.');
  let context = win;
  for (const part of parts) {
    if (context === null || context === undefined || part.length === 0) {
      return { found: false, value: undefined };
    }
    try {
      context = context[part];
    } catch {
      return { found: false, value: undefined };
    }
  }
  return { found: true, value: context };
}

/**
 * True when the dotted path resolves to a function on the game window.
 *
 * @param {Window | undefined | null} win
 * @param {string} target
 * @returns {boolean}
 */
export function isFunctionPath(win, target) {
  return typeof resolvePath(win, target).value === 'function';
}

/**
 * @param {{ win: Window, api: object, diagnostics: ReturnType<typeof import('./diagnostics.js').createDiagnostics> }} options
 */
export function createHookManager({ win, api, diagnostics }) {
  /**
   * @typedef {{
   *   target: string,
   *   priority: number,
   *   moduleId: string | null,
   *   remover: (() => void) | null,
   *   inactive: boolean,
   * }} HookRecord
   */
  /** @type {HookRecord[]} */
  const records = [];
  /** @type {Set<string>} */
  const skippedLogged = new Set();

  const callRemover = (record) => {
    if (typeof record.remover !== 'function') return;
    try {
      record.remover();
    } catch {
      diagnostics.event(`Hook removal failed for '${record.target}'.`);
    }
  };

  /**
   * Register one hook. Returns true when registered, false when skipped.
   *
   * @param {string} target
   * @param {number} priority
   * @param {(args: unknown[], next: (args: unknown[]) => unknown) => unknown} callback
   * @param {string | null} [moduleId]
   * @returns {boolean}
   */
  function hook(target, priority, callback, moduleId = null) {
    if (typeof target !== 'string' || target.length === 0 || typeof callback !== 'function' || !Number.isFinite(priority)) {
      diagnostics.counter('hooks.invalid');
      return false;
    }
    if (!api || typeof api.hookFunction !== 'function') {
      diagnostics.counter('hooks.failed');
      return false;
    }
    if (!isFunctionPath(win, target)) {
      diagnostics.counter('hooks.skipped');
      if (!skippedLogged.has(target)) {
        skippedLogged.add(target);
        diagnostics.info(`Optional hook skipped: ${target} is not available in this game version.`);
      }
      return false;
    }

    /** @type {HookRecord} */
    const record = {
      target,
      priority,
      moduleId: moduleId ?? null,
      remover: null,
      inactive: false,
    };

    /**
     * Error-isolating hook adapter. It mirrors the Mod SDK hook signature and
     * preserves `this`, arguments, `next`, and the return value.
     *
     * @this {unknown}
     * @param {unknown[]} args
     * @param {(args: unknown[]) => unknown} next
     */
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
        diagnostics.counter('hooks.errors');
        diagnostics.error(`Hook '${target}' failed and was disabled for this session.`, error);
        if (nextCalled) return nextResult;
        return next(args);
      }
    };

    try {
      const remover = api.hookFunction(target, priority, wrapped);
      record.remover = typeof remover === 'function' ? remover : null;
      records.push(record);
      return true;
    } catch (error) {
      diagnostics.counter('hooks.failed');
      const detail = error && typeof error.message === 'string' ? error.message : String(error);
      diagnostics.warn(`Could not register hook '${target}': ${detail}`);
      return false;
    }
  }

  /**
   * Remove every hook owned by one module.
   *
   * @param {string | null} moduleId
   */
  function removeModule(moduleId) {
    if (moduleId === null || moduleId === undefined) return;
    for (let i = records.length - 1; i >= 0; i--) {
      const record = records[i];
      if (record.moduleId !== moduleId) continue;
      records.splice(i, 1);
      callRemover(record);
    }
  }

  /** Remove every hook registered through this manager. */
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
    size: () => records.length,
  };
}
