/**
 * BCO central bounded idle scheduler for warm-up work (v1.5).
 *
 * One scheduler instance owns at most one pending idle callback or retry
 * timer. It never polls and never creates a permanent timer or animation-frame
 * loop: work is scheduled only when a caller asks for a slice, and every wait
 * is a single bounded timeout.
 *
 * Policy:
 * - Work runs only on genuine idle time: a `requestIdleCallback` deadline with
 *   `didTimeout !== true` and at least `minRemainingMs` remaining. The slice
 *   budget is the smaller of `taskBudgetMs` and the remaining idle time.
 * - Timeout-only callbacks (`didTimeout === true`) mean the browser offered no
 *   genuine idle period. The scheduler defers without running any work,
 *   clears the pending callback and arms no retry timer. Input events do not
 *   re-arm deferred work; only a new `schedule()` call (a fresh warm-up
 *   request) arms one new idle request.
 * - No work while the page reports a busy state (`isBusy`), e.g. a screen is
 *   loading or the document is hidden. One bounded retry timer is scheduled.
 * - No work while the user is actively interacting. Passive capture listeners
 *   for `pointerdown`, `keydown`, `wheel` and `touchstart` record the last
 *   input time. Until `quietMs` has passed since that input, the scheduler
 *   defers with one quiet-wait timer for the remaining quiet time. A new input
 *   event cancels a pending idle step and restarts the quiet wait.
 * - A non-timeout deadline with less than `minRemainingMs` remaining is not
 *   usable idle time either: the request is deferred and cleared like a
 *   timeout-only callback (no work slice, no retry timer).
 * - When `requestIdleCallback` is missing or throws, the scheduler reports
 *   unavailability once and runs no work (no `setTimeout` work slices).
 * - Every slice is measured with the injected clock; `stats` exposes `tasks`,
 *   `totalTaskMs`, `maxTaskMs`, `avgTaskMs`, `budgetExceeded`,
 *   `deferredInteraction`, `deferredBusy`, `deferredNoIdle` and `errors`.
 *
 * `schedule(callback)` runs `callback(budgetMs, meta)` once per genuine idle
 * opportunity. The callback returns `true` to request another idle slice;
 * anything else stops scheduling until `schedule()` is called again. Callback
 * errors are counted and never escape.
 *
 * Listeners and pending handles are removed by `cancel()` / `dispose()`.
 */
import { BCO_LIMITS } from './constants.js';

/**
 * Read a finite, non-negative number from options, falling back when invalid.
 *
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
function resolveNumber(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * High resolution wall clock for slice measurement when no clock was injected.
 *
 * @param {any} win
 * @returns {number}
 */
function defaultNow(win) {
  try {
    if (win && win.performance && typeof win.performance.now === 'function') {
      const value = win.performance.now();
      if (Number.isFinite(value)) return value;
    }
  } catch {
    // Fall through to Date.now().
  }
  return Date.now();
}

/**
 * Create one bounded warm-up scheduler.
 *
 * @param {{
 *   win?: any,
 *   now?: (() => number) | null,
 *   taskBudgetMs?: number,
 *   idleTimeoutMs?: number,
 *   busyRetryMs?: number,
 *   quietMs?: number,
 *   minRemainingMs?: number,
 *   isBusy?: (() => boolean) | null,
 *   onUnavailable?: (() => void) | null,
 * }} [options]
 */
export function createWarmupScheduler({
  win = null,
  now = null,
  taskBudgetMs = BCO_LIMITS.WARMUP_TASK_BUDGET_MS,
  idleTimeoutMs = BCO_LIMITS.IMAGE_WARM_IDLE_TIMEOUT_MS,
  busyRetryMs = BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS,
  quietMs = BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS,
  minRemainingMs = BCO_LIMITS.WARMUP_IDLE_MIN_REMAINING_MS,
  isBusy = null,
  onUnavailable = null,
} = {}) {
  const clock = typeof now === 'function' ? now : () => defaultNow(win);
  const budgetLimit = resolveNumber(taskBudgetMs, BCO_LIMITS.WARMUP_TASK_BUDGET_MS);
  const timeoutMs = resolveNumber(idleTimeoutMs, BCO_LIMITS.IMAGE_WARM_IDLE_TIMEOUT_MS);
  const retryMs = resolveNumber(busyRetryMs, BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS);
  const quietLimit = resolveNumber(quietMs, BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS);
  const minRemaining = resolveNumber(minRemainingMs, BCO_LIMITS.WARMUP_IDLE_MIN_REMAINING_MS);
  const busyCheck = typeof isBusy === 'function' ? isBusy : null;
  const unavailableHandler = typeof onUnavailable === 'function' ? onUnavailable : null;

  let disposed = false;
  let unavailable = false;
  /** @type {((budgetMs: number, meta: object) => boolean) | null} */
  let callback = null;
  /** @type {{ kind: 'idle' | 'timeout', reason: string, handle: any } | null} */
  let pending = null;
  /** @type {number | null} */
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

  /** @type {{ target: any, type: string, handler: () => void, options: any }[]} */
  const listeners = [];

  /** @returns {number} */
  function nowMs() {
    try {
      const value = Number(clock());
      return Number.isFinite(value) ? value : Date.now();
    } catch {
      return Date.now();
    }
  }

  /** @returns {boolean} */
  function isBusyNow() {
    if (!busyCheck) return false;
    try {
      return busyCheck() === true;
    } catch {
      return false;
    }
  }

  /** @returns {boolean} */
  function interactionRecent() {
    if (lastInteractionAt === null) return false;
    return nowMs() - lastInteractionAt < quietLimit;
  }

  /** @returns {number} */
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
        // The caller's handler must never break the scheduler.
      }
    }
  }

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
      // Cancellation must never throw.
    }
  }

  /**
   * Schedule one bounded wait timer that re-evaluates the policy.
   *
   * @param {number} delay
   * @param {string} reason
   * @returns {boolean}
   */
  function scheduleWait(delay, reason) {
    if (disposed || unavailable) return false;
    if (pending !== null) return true;
    if (!win || typeof win.setTimeout !== 'function') {
      markUnavailable();
      return false;
    }
    /** @type {{ kind: 'timeout', reason: string, handle: any }} */
    const entry = { kind: 'timeout', reason, handle: null };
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

  /** @returns {boolean} */
  function scheduleIdle() {
    if (disposed || unavailable) return false;
    if (pending !== null) return true;
    if (win && typeof win.requestIdleCallback === 'function') {
      /** @type {{ kind: 'idle', reason: string, handle: any }} */
      const entry = { kind: 'idle', reason: 'idle', handle: null };
      pending = entry;
      try {
        entry.handle = win.requestIdleCallback(
          (deadline) => {
            onIdle(entry, deadline);
          },
          { timeout: timeoutMs },
        );
        return true;
      } catch {
        if (pending === entry) pending = null;
      }
    }
    markUnavailable();
    return false;
  }

  /** @returns {boolean} */
  function arm() {
    if (disposed || unavailable || callback === null || pending !== null) return false;
    if (isBusyNow()) {
      deferredBusy += 1;
      return scheduleWait(retryMs, 'busy');
    }
    if (interactionRecent()) {
      deferredInteraction += 1;
      return scheduleWait(Math.max(1, quietRemaining()), 'quiet');
    }
    return scheduleIdle();
  }

  /**
   * Run one idle opportunity after Chrome calls back.
   *
   * @param {{ kind: string, reason: string, handle: any }} entry
   * @param {{ didTimeout?: boolean, timeRemaining?: () => number } | null} deadline
   */
  function onIdle(entry, deadline) {
    if (pending === entry) pending = null;
    if (disposed || unavailable || callback === null) return;

    if (isBusyNow()) {
      deferredBusy += 1;
      scheduleWait(retryMs, 'busy');
      return;
    }
    if (interactionRecent()) {
      deferredInteraction += 1;
      scheduleWait(Math.max(1, quietRemaining()), 'quiet');
      return;
    }

    const didTimeout = !deadline || deadline.didTimeout === true;
    let remaining = 0;
    if (!didTimeout) {
      try {
        remaining = typeof deadline.timeRemaining === 'function' ? Number(deadline.timeRemaining()) : 0;
      } catch {
        remaining = 0;
      }
      if (!Number.isFinite(remaining) || remaining < 0) remaining = 0;
    }

    if (didTimeout) {
      // Timeout-only callback: no genuine idle period was offered. Defer
      // without work, clear the request and arm no retry timer. Input events
      // must not keep re-arming idle attempts; a new schedule() call (from a
      // fresh warm-up request) is needed to try again.
      deferredNoIdle += 1;
      callback = null;
      return;
    }
    if (remaining < minRemaining) {
      // A genuine idle deadline with too little time is not usable for work.
      // Drop the request instead of retrying forever with bounded timers;
      // the next schedule() call from a fresh warm-up request tries again.
      deferredNoIdle += 1;
      callback = null;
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
        budgetMs: budget,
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

  /**
   * Record a real user input event. Cancels a pending idle/quiet wait and
   * restarts the quiet period; bounded retry timers are left to finish.
   */
  function noteInteraction() {
    if (disposed) return;
    lastInteractionAt = nowMs();
    if (callback === null) return;
    if (pending !== null && (pending.kind === 'idle' || pending.reason === 'quiet')) {
      cancelPending();
    }
    if (pending === null && !unavailable) {
      deferredInteraction += 1;
      scheduleWait(Math.max(1, quietRemaining()), 'quiet');
    }
  }

  function bindInteractionListeners() {
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
    let target = null;
    try {
      if (win && typeof win.addEventListener === 'function') {
        target = win;
      } else if (win && win.document && typeof win.document.addEventListener === 'function') {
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
        // Removal must never throw.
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
      if (typeof runCallback !== 'function') return false;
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
        pendingReason: pending ? pending.reason : null,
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
    },
  };
}
