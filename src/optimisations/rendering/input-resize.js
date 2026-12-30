/**
 * BCO rendering optimisation: coalesce the chat input auto-resize handler.
 *
 * Bondage Club's `ChatRoomChatInputChangeHandler` runs on every `input` event
 * (each keystroke, paste and programmatic input event). It writes the length
 * label, writes `style.height`, reads `scrollHeight` (forced synchronous
 * layout), writes the height again, reads `clientHeight`, and then calls
 * `ChatRoomInputResize`, which reads and writes several element geometries.
 *
 * Typing quickly can fire several input events per animation frame, so the
 * base game repeats that layout work even though only the final value matters
 * for the frame that will be painted. This module defers the base handler to
 * the next animation frame and keeps only the latest pending call. Multiple
 * input events inside one frame become one resize pass. Events that arrive
 * after the flush schedule a new frame. No loop or timer exists unless an
 * input event is pending.
 *
 * Behaviour preserved:
 * - The base handler still runs with the textarea as `this` (the ModSDK hook
 *   wrapper binds `next` to the invoking `this`).
 * - The base handler reads the current textarea value when it runs.
 * - A synchronous base error still propagates for the direct pass-through path.
 * - The hook never throws from deferred work; deferred errors are reported
 *   through diagnostics so BCO cannot break chat input.
 * - When another addon hooks or patches `ChatRoomChatInputChangeHandler`, the
 *   shared compatibility gate reports the target as not exclusive. BCO then
 *   delegates every event synchronously with `next(args)` so the other addon
 *   sees every event, arguments, `this`, return value and error unchanged.
 */

import { targetIsExclusive } from '../../shared/addon-compat.js';

const TARGET_FUNCTION = 'ChatRoomChatInputChangeHandler';
const HOOK_PRIORITY = 0;
const FRAME_FALLBACK_MS = 16;

/**
 * Create a per-hook coalescer for `ChatRoomChatInputChangeHandler`.
 *
 * @param {object} options
 * @param {Window} options.win - Game window (provides rAF/setTimeout).
 * @param {{ counter?: Function, error?: Function }} [options.diagnostics]
 * @param {() => number} [options.now]
 * @param {{ isTargetExclusive?: (target: string) => boolean } | null} [options.compat]
 * @returns {{ hook: Function, dispose: () => void, getStats: () => { pending: boolean, scheduled: boolean, lastPassAt: number } }}
 */
export function createInputResizeCoalescer({
  win,
  diagnostics,
  now = Date.now,
  compat = null,
} = {}) {
  /** @type {Function | null} */
  let pendingNext = null;
  /** @type {any[] | null} */
  let pendingArgs = null;
  let scheduled = false;
  /** @type {null | (() => void)} */
  let cancelScheduled = null;
  let disposed = false;
  let lastPassAt = 0;

  const count = (name, delta = 1) => {
    try {
      diagnostics?.counter?.(name, delta);
    } catch {
      // Diagnostics must never break the render path.
    }
  };

  const reportError = (message, error) => {
    try {
      diagnostics?.error?.(message, error);
    } catch {
      // Ignore diagnostics failures.
    }
  };

  const clearScheduled = () => {
    if (typeof cancelScheduled === 'function') {
      try {
        cancelScheduled();
      } catch {
        // Cancelling is best effort.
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

    count('rendering.inputPasses');
    lastPassAt = now();

    try {
      workNext(workArgs);
    } catch (error) {
      // Deferred base-handler errors must not escape into the animation frame
      // callback (that would surface as an unrelated uncaught error). Report
      // them once per failed pass and keep future input events working.
      count('rendering.inputErrors');
      reportError('Deferred chat input resize pass failed', error);
    }
  }

  function schedule() {
    scheduled = true;

    // Preferred path: one animation frame callback.
    if (win && typeof win.requestAnimationFrame === 'function') {
      try {
        const id = win.requestAnimationFrame(flush);
        if (!scheduled) {
          return; // Flushed synchronously by a non-standard scheduler.
        }
        cancelScheduled = () => {
          if (typeof win.cancelAnimationFrame === 'function') {
            win.cancelAnimationFrame(id);
          } else if (typeof win.clearTimeout === 'function') {
            win.clearTimeout(id);
          }
        };
        return;
      } catch {
        // Fall through to the timer fallback.
      }
    }

    // Fallback for environments without requestAnimationFrame.
    if (win && typeof win.setTimeout === 'function') {
      try {
        const id = win.setTimeout(flush, FRAME_FALLBACK_MS);
        if (!scheduled) {
          return;
        }
        cancelScheduled = () => {
          if (typeof win.clearTimeout === 'function') {
            win.clearTimeout(id);
          }
        };
        return;
      } catch {
        // Fall through to the microtask/synchronous fallback.
      }
    }

    // Last-resort fallbacks: run once, never loop.
    if (win && typeof win.queueMicrotask === 'function') {
      try {
        cancelScheduled = null;
        win.queueMicrotask(flush);
        return;
      } catch {
        // Fall through to synchronous flush.
      }
    }

    cancelScheduled = null;
    flush();
  }

  /**
   * ModSDK hook callback for ChatRoomChatInputChangeHandler.
   * Must be a regular function so `this` is the invoking textarea.
   *
   * @this {HTMLTextAreaElement | unknown}
   * @param {any[]} args
   * @param {(args: any[]) => any} next
   */
  function hook(args, next) {
    const self = this;

    // Unexpected call context (for example a direct call without an element):
    // run the base handler synchronously and keep its return value/errors.
    if (!self || typeof self !== 'object' || disposed) {
      return next(args);
    }

    // Another addon owns this target: never defer or skip its hooks. Every
    // event reaches the full hook chain synchronously.
    if (!targetIsExclusive(compat, TARGET_FUNCTION)) {
      return next(args);
    }

    count('rendering.inputEvents');

    // Keep only the latest call without allocating a wrapper object per input
    // event. `next` is bound to the invoking textarea by the ModSDK wrapper, so
    // the latest call also carries the latest `this`.
    pendingNext = next;
    pendingArgs = args;

    if (!scheduled) {
      schedule();
    }

    return undefined;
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
      lastPassAt,
    };
  }

  return { hook, dispose, getStats };
}

/**
 * Create the BCO rendering module (id: 'rendering').
 * The module factory is exported so tests and future modules can build a
 * fresh instance. The production instances live in `renderingModules` in
 * `src/optimisations/rendering/index.js`.
 */
export function createRenderingModule() {
  /** @type {ReturnType<typeof createInputResizeCoalescer> | null} */
  let coalescer = null;
  let hookRegistered = false;

  return {
    id: 'rendering',

    init(ctx) {
      try {
        if (coalescer) {
          coalescer.dispose();
          coalescer = null;
        }

        coalescer = createInputResizeCoalescer({
          win: ctx.win,
          diagnostics: ctx.diagnostics,
          now: typeof ctx.now === 'function' ? ctx.now : Date.now,
          compat: ctx.compat || null,
        });

        const instance = coalescer;
        hookRegistered = ctx.hook(TARGET_FUNCTION, HOOK_PRIORITY, instance.hook) === true;

        if (typeof ctx.onDispose === 'function') {
          ctx.onDispose(() => {
            instance.dispose();
          });
        }
      } catch (error) {
        hookRegistered = false;
        coalescer = null;
        try {
          ctx.diagnostics?.error?.('Rendering module failed to initialise', error);
        } catch {
          // init must not throw.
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
        lastPassAt: stats.lastPassAt,
      };
    },
  };
}
