/**
 * BCO runtime optimisation: skip idle per-frame send-queue pumps.
 *
 * Verified against Bondage Club R135 / R136Alpha1:
 * - `ServerSendQueueProcess()` (Scripts/Server.js) is called from `GameRun` and
 *   `GameRunBackground` on every animation frame (Scripts/Game.js), and after
 *   every `ServerSend`.
 * - Every call runs `ServerSendRateLimitTimes = ServerSendRateLimitTimes.filter(...)`,
 *   allocating a new array, before checking whether `ServerSendRateLimitQueue` has
 *   anything to emit.
 * - With an empty queue the call has no observable effect: the timestamp array is
 *   internal throttle bookkeeping and is filtered again on the next real send.
 *
 * This module therefore wraps `ServerSendQueueProcess` at priority -10000
 * (innermost, so all other Mod SDK hooks still wrap it and their code still runs)
 * and skips the base call only while the queue is readable and empty. With any
 * queued message, unknown queue, or internal error, it delegates to the base
 * function unchanged. It never modifies the queue, rate limits, timestamps,
 * arguments or ordering.
 */

/** Hook target name. */
import { readServerSendQueue } from '../../shared/server-queue.js';
import { targetIsExclusive } from '../../shared/addon-compat.js';

/** Hook target name. */
export const SERVER_QUEUE_PROCESS_TARGET = 'ServerSendQueueProcess';

/** Priority -10000 is innermost: directly around the base game function. */
export const RUNTIME_QUEUE_PRIORITY = -10000;

/**
 * Read the game's outgoing send queue without modifying it. Kept as an export
 * for tests; the implementation is shared with the networking module.
 *
 * @param {any} win
 * @returns {any[] | null}
 */
export function readSendQueue(win) {
  return readServerSendQueue(win);
}

/**
 * Create the `ServerSendQueueProcess` hook callback and its bounded counters.
 *
 * Fast path notes (v1.2):
 * - The diagnostics counter function is looked up and bound once at creation,
 *   so the per-frame skip does not repeat property/type checks.
 * - In R135/R136Alpha1 the game queue is a top-level `const` array in
 *   Scripts/Server.js. Its binding and identity never change, so the lexical
 *   array reference is resolved once and reused and takes precedence. A window
 *   property is only a fallback when no lexical queue exists (tests, wrapped
 *   pages); it is checked on every call so a replaced/removed window queue is
 *   always seen. Hostile getters fall back to the cached lexical queue, then to
 *   delegating to the base function.
 * - The skip rule is unchanged: skip only when the queue is readable and has
 *   length 0; otherwise call `next(args)` exactly once.
 * - v1.5 compatibility gate: when an optional `compat` service
 *   (`ctx.compat`, `isTargetExclusive(target)`) is present, the skip is only
 *   taken when the service reports no other mod hooks this target. When the
 *   service is absent (unit tests), throws, or reports an external hook, the
 *   hook delegates to `next(args)` once so the other addon's hook chain still
 *   runs. BCO never inspects or changes the queue in that case either.
 *
 * @param {{ win: any, diagnostics?: any, compat?: any }} deps
 */
export function createQueuePumpSkipper({ win, diagnostics, compat = null }) {
  let skipped = 0;
  let basePumps = 0;
  let disposed = false;

  /**
   * True when BCO may skip the idle base pump. Uses the shared compatibility
   * gate: with no compat service the historical skip rule applies; a present
   * service must report the target as exclusive, and errors delegate.
   *
   * @returns {boolean}
   */
  // Bind the compatibility check once: this runs on every idle frame. The
  // shared helper's conservative rules are preserved (missing service means
  // historical fast path; malformed/throwing service delegates).
  let isExclusiveFn = null;
  try {
    if (compat && typeof compat.isTargetExclusive === 'function') {
      isExclusiveFn = compat.isTargetExclusive.bind(compat);
    }
  } catch {
    isExclusiveFn = null;
  }

  function fastPathAllowed() {
    if (compat === null || compat === undefined) return targetIsExclusive(compat, SERVER_QUEUE_PROCESS_TARGET);
    if (isExclusiveFn === null) return false;
    try {
      return isExclusiveFn(SERVER_QUEUE_PROCESS_TARGET) === true;
    } catch {
      return false;
    }
  }

  /** Bound once; null when diagnostics has no counter. */
  let counter = null;
  try {
    if (diagnostics && typeof diagnostics.counter === 'function') {
      counter = diagnostics.counter.bind(diagnostics);
    }
  } catch {
    counter = null;
  }

  /**
   * Resolve the R135 top-level `const ServerSendRateLimitQueue` binding.
   * `typeof` on an undeclared identifier is safe; never throws.
   *
   * @returns {any[] | null}
   */
  function readLexicalQueue() {
    try {
      if (typeof ServerSendRateLimitQueue !== 'undefined' && Array.isArray(ServerSendRateLimitQueue)) {
        return ServerSendRateLimitQueue;
      }
    } catch {
      // Ignore lookup errors.
    }
    return null;
  }

  /** @type {any[] | null} */
  let lexicalQueue = readLexicalQueue();

  /**
   * Read the queue without allocating. The stable game lexical binding takes
   * precedence; the window property is only a fallback when no lexical queue
   * exists.
   *
   * @returns {any[] | null}
   */
  function readQueue() {
    if (lexicalQueue === null) {
      // The binding may not have existed at creation; try once more.
      lexicalQueue = readLexicalQueue();
    }
    if (lexicalQueue !== null) return lexicalQueue;
    if (win) {
      try {
        const windowQueue = win.ServerSendRateLimitQueue;
        if (Array.isArray(windowQueue)) return windowQueue;
      } catch {
        // No readable window fallback either.
      }
    }
    return null;
  }

  /**
   * @param {string} name
   */
  function count(name) {
    if (counter === null) return;
    try {
      counter(name, 1);
    } catch {
      // Diagnostics must never affect the send pump.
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
        // Common path: the resolved lexical queue is already cached.
        let queue = lexicalQueue;
        if (queue === null) queue = readQueue();
        // Only ask the addon compatibility gate when the queue is empty and a
        // skip is possible. On a non-empty queue the base always runs, so the
        // per-send gate call is unnecessary there.
        if (queue !== null && queue.length === 0 && fastPathAllowed()) {
          skipped += 1;
          count('runtime.idlePumpsSkipped');
          return undefined;
        }
      }
      basePumps += 1;
      count('runtime.basePumps');
      return next(args);
    },

    dispose() {
      disposed = true;
    },

    getStats() {
      return { skipped, basePumps, disposed };
    },
  };
}

/**
 * Create the BCO runtime module (id: 'runtime').
 */
export function createRuntimeModule() {
  /** @type {ReturnType<typeof createQueuePumpSkipper> | null} */
  let skipper = null;
  let hookRegistered = false;

  return {
    id: 'runtime',

    init(ctx) {
      try {
        if (skipper) skipper.dispose();
        skipper = createQueuePumpSkipper({
          win: ctx.win,
          diagnostics: ctx.diagnostics,
          compat: ctx.compat || null,
        });
        const instance = skipper;
        hookRegistered =
          ctx.hook(SERVER_QUEUE_PROCESS_TARGET, RUNTIME_QUEUE_PRIORITY, instance.hook) === true;

        if (typeof ctx.onDispose === 'function') {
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
          if (ctx.diagnostics && typeof ctx.diagnostics.error === 'function') {
            ctx.diagnostics.error('Runtime module failed to initialise.', error);
          }
        } catch {
          // init must never throw into the core registry.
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
    },
  };
}

/** Production module list consumed by the lead's entry point. */
export const runtimeModule = createRuntimeModule();
export const runtimeModules = [runtimeModule];
