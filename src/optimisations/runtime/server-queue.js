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
 * @param {{ win: any, diagnostics?: any }} deps
 */
export function createQueuePumpSkipper({ win, diagnostics }) {
  let skipped = 0;
  let basePumps = 0;
  let disposed = false;

  const count = (name) => {
    try {
      if (diagnostics && typeof diagnostics.counter === 'function') {
        diagnostics.counter(name, 1);
      }
    } catch {
      // Diagnostics must never affect the send pump.
    }
  };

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
        let idle = false;
        try {
          const queue = readSendQueue(win);
          idle = Array.isArray(queue) && queue.length === 0;
        } catch {
          idle = false;
        }
        if (idle) {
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
        skipper = createQueuePumpSkipper({ win: ctx.win, diagnostics: ctx.diagnostics });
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
