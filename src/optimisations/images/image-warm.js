/**
 * BCO image warming controller (v1.4, redesigned in v1.5).
 *
 * Observation of R135 (`Scripts/ImageCache.js`, `Scripts/Drawing.js`):
 * - `DrawGetImage(url)` calls `DrawImageCache.get(url)` and returns decoded
 *   pixels only when loaded. `ImageCache.get(url)` returns the existing
 *   `CachedImage` entry (never starts a duplicate load) and starts one
 *   asynchronous fetch/decode.
 * - Entries expose `isLoaded()`, `isLoading()`, `isFailing()`,
 *   `isDoneLoading()`, `state`, `data` (`ImageBitmap` with width/height) and
 *   `loaded()` (a Promise that settles when the load finishes).
 * - The game owns fetch, decode, storage and purge (hourly timer, images
 *   unused for half a purge delay are removed).
 *
 * This controller never creates `Image` objects, never calls `.decode()`,
 * never writes to the game's image cache and never deletes/unloads game
 * cached images. It only asks the game's own loader to start loading relative
 * preview URLs that the game is about to draw.
 *
 * v1.5 scheduling (see `../shared/warmup-scheduler.js`):
 * - The `DialogInventoryBuild` hook no longer selects URLs synchronously. It
 *   calls `requestSelection({ C, items, focusGroup })`, which only records the
 *   request and schedules one bounded idle slice. An equip click therefore
 *   does no preview-path, hidden-check or queue work inside the hook.
 * - Selection is incremental: up to an adaptive batch of preview candidates
 *   (default `WARMUP_SELECT_BATCH_ITEMS`, halved when a slice exceeds
 *   `WARMUP_TASK_BUDGET_MS`) is inspected per idle slice. A new build request
 *   supersedes an unfinished selection; queued URLs are dropped when the
 *   focus group changes. Repeating the exact same inventory reference is a
 *   no-op.
 * - Warm-up pauses while the user is interacting (passive input listeners and
 *   `WARMUP_INTERACTION_QUIET_MS`), while a screen is loading or the document
 *   is hidden, and when the browser gives no genuine idle period. Timeout-only
 *   idle callbacks and too-short deadlines clear the callback with no work and
 *   no retry timer; input events do not re-arm; only a fresh `schedule()` call
 *   (a new warm-up request) arms again. This source is optional and disabled in
 *   production since v1.5.1. Warm-up stops when the
 *   screen context is no longer `Character/Appearance` or the inventory array
 *   changed underneath it.
 * - One URL is started per idle slice. When the game entry exposes `loaded()`,
 *   the next slice is scheduled by that Promise (event-driven, no 100 ms
 *   polling); a single bounded timeout (`IMAGE_WARM_AWAIT_TIMEOUT_MS`) marks a
 *   stalled image `timedOut` and lets the queue continue. The retry timer
 *   (`IMAGE_WARM_LOAD_RETRY_MS`) is only a fallback for entries without a
 *   `loaded()` Promise.
 *
 * Pending URLs are bounded (`maxPending`, `maxEntries`) and decoded bytes are
 * tracked as a rough `width * height * 4` estimate capped at
 * `maxEstimatedBytes`. The optional central cache manager records usage under
 * the `images` category (entries = queued + tracked + selected-but-not-yet-
 * inspected candidates); its `trimTo`/`clear` callbacks drop this controller's
 * selection/queue/tracking only and never touch shared game resources.
 */
import { BCO_LIMITS } from '../../shared/constants.js';
import { CACHE_CATEGORIES, CACHE_PRIORITIES } from '../../shared/cache-manager.js';
import { createWarmupScheduler } from '../../shared/warmup-scheduler.js';
import { selectPreviewUrl } from './preview-url.js';

/** Cache manager id for this controller's image tracking. */
export const IMAGE_WARM_CACHE_ID = 'image-warm.images';

/**
 * Normalise a non-negative numeric limit.
 *
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
function resolveLimit(value, fallback) {
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

/**
 * High-resolution clock fallback for slice measurement.
 *
 * @param {any} win
 * @returns {number}
 */
function defaultNowMs(win) {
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
 * True when a URL is a relative game image path suitable for warming.
 * Rejects absolute paths, schemes, backslashes, parent segments and control
 * characters.
 *
 * @param {unknown} url
 * @returns {boolean}
 */
function isValidUrl(url) {
  if (
    typeof url !== 'string' ||
    url.length === 0 ||
    url.length > BCO_LIMITS.IMAGE_WARM_MAX_URL_LENGTH
  ) {
    return false;
  }
  if (!url.startsWith('Assets/') && !url.startsWith('Icons/')) return false;
  if (url.includes('\\') || url.includes('..') || url.includes(':') || url.includes('//')) return false;
  for (let i = 0; i < url.length; i++) {
    const code = url.charCodeAt(i);
    if (code < 32 || code === 127) return false;
  }
  return true;
}

/**
 * True while the game is loading a screen. Uses the window boolean (R135
 * top-level `var ScreenIsLoading`) with the lexical binding fallback.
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
 * True while the page is hidden. Hidden tabs are not an active context for
 * speculative warm-up.
 *
 * @param {any} win
 * @returns {boolean}
 */
function isDocumentHidden(win) {
  try {
    const doc = win && win.document;
    if (!doc) return false;
    if (doc.hidden === true) return true;
    if (doc.visibilityState === 'hidden') return true;
  } catch {
    // Treat an unreadable document as visible.
  }
  return false;
}

/** Empty stats returned before init, after disposal or for a disposed controller. */
function zeroStats({
  maxEntries,
  maxEstimatedBytes,
} = {}) {
  return {
    started: false,
    unavailable: false,
    pending: 0,
    warmed: 0,
    loaded: 0,
    failed: 0,
    timedOut: 0,
    skippedExisting: 0,
    skippedBudget: 0,
    deferred: 0,
    errors: 0,
    estimatedLoadedBytes: 0,
    trackLimit: resolveLimit(maxEntries, BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES),
    tracked: 0,
    maxEstimatedBytes: resolveLimit(maxEstimatedBytes, BCO_LIMITS.IMAGE_WARM_MAX_ESTIMATED_BYTES),
    selectionPending: 0,
    selectionCancelled: 0,
    taskSlices: 0,
    maxTaskMs: 0,
    avgTaskMs: 0,
    budgetExceeded: 0,
    deferredInteraction: 0,
    deferredBusy: 0,
    deferredNoIdle: 0,
  };
}

/**
 * Create the image warming controller.
 *
 * @param {{
 *   win?: any,
 *   cacheManager?: any,
 *   now?: (() => number) | null,
 *   maxEntries?: number,
 *   maxPending?: number,
 *   idleTimeoutMs?: number,
 *   busyRetryMs?: number,
 *   loadRetryMs?: number,
 *   awaitTimeoutMs?: number,
 *   maxEstimatedBytes?: number,
 *   taskBudgetMs?: number,
 *   quietMs?: number,
 *   minRemainingMs?: number,
 *   selectBatchItems?: number,
 * }} [options]
 */
export function createImageWarmController({
  win = null,
  cacheManager = null,
  now = null,
  maxEntries = BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES,
  maxPending = BCO_LIMITS.IMAGE_WARM_MAX_PENDING,
  idleTimeoutMs = BCO_LIMITS.IMAGE_WARM_IDLE_TIMEOUT_MS,
  busyRetryMs = BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS,
  loadRetryMs = BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS,
  awaitTimeoutMs = BCO_LIMITS.IMAGE_WARM_AWAIT_TIMEOUT_MS,
  maxEstimatedBytes = BCO_LIMITS.IMAGE_WARM_MAX_ESTIMATED_BYTES,
  taskBudgetMs = BCO_LIMITS.WARMUP_TASK_BUDGET_MS,
  quietMs = BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS,
  minRemainingMs = BCO_LIMITS.WARMUP_IDLE_MIN_REMAINING_MS,
  selectBatchItems = BCO_LIMITS.WARMUP_SELECT_BATCH_ITEMS,
} = {}) {
  const trackLimit = resolveLimit(maxEntries, BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES);
  const pendingLimit = resolveLimit(maxPending, BCO_LIMITS.IMAGE_WARM_MAX_PENDING);
  const idleTimeout = resolveLimit(idleTimeoutMs, BCO_LIMITS.IMAGE_WARM_IDLE_TIMEOUT_MS);
  const busyRetry = resolveLimit(busyRetryMs, BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS);
  const loadRetry = resolveLimit(loadRetryMs, BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS);
  const awaitTimeout = resolveLimit(awaitTimeoutMs, BCO_LIMITS.IMAGE_WARM_AWAIT_TIMEOUT_MS);
  const byteCap = resolveLimit(maxEstimatedBytes, BCO_LIMITS.IMAGE_WARM_MAX_ESTIMATED_BYTES);
  const taskBudget = Math.max(
    1,
    typeof taskBudgetMs === 'number' && Number.isFinite(taskBudgetMs) && taskBudgetMs > 0
      ? taskBudgetMs
      : BCO_LIMITS.WARMUP_TASK_BUDGET_MS,
  );
  const quietWindow = resolveLimit(quietMs, BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS);
  const minRemaining = resolveLimit(minRemainingMs, BCO_LIMITS.WARMUP_IDLE_MIN_REMAINING_MS);
  const maxPerBuild = BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD;
  const maxSelectBatch = Math.max(1, resolveLimit(selectBatchItems, BCO_LIMITS.WARMUP_SELECT_BATCH_ITEMS));
  const clock = typeof now === 'function' ? now : () => defaultNowMs(win);

  let disposed = false;
  let started = false;
  let unavailable = false;

  /** @type {string[]} */
  let queue = [];
  /** @type {Set<string>} */
  let pendingSet = new Set();
  /** @type {Map<string, { status: 'started' | 'loaded' | 'failed' | 'timedout' }>} */
  let tracked = new Map();
  /** @type {Set<string>} */
  let existingSeen = new Set();

  /**
   * Incremental selection request recorded by the warmup hook. No preview URL
   * work happens until an idle slice runs.
   *
   * @type {{ C: unknown, items: unknown[], index: number, limit: number, focusGroup: string | null, seen: Set<string> } | null}
   */
  let selection = null;
  /** Last completed selection identity (duplicate-request suppression). */
  /** @type {{ items: unknown[], C: unknown, focusGroup: string | null, module: string | null, screen: string | null } | null} */
  let lastSelection = null;
  /** @type {{ module: string | null, screen: string | null, focusGroup: string | null } | null} */
  let activeContext = null;
  let selectBatch = maxSelectBatch;

  /** @type {string | null} */
  let awaitingUrl = null;
  let awaitingSince = 0;
  let awaitToken = 0;
  /** @type {{ kind: 'timeout' | 'retry', handle: any, token: number } | null} */
  let awaitTimer = null;

  let warmed = 0;
  let loaded = 0;
  let failed = 0;
  let timedOut = 0;
  let skippedExisting = 0;
  let skippedBudget = 0;
  let errors = 0;
  let evictions = 0;
  let selectionCancelled = 0;
  let estimatedLoadedBytes = 0;

  /** @type {{ report?: (bytes: number, entries?: number) => void, unregister?: () => void } | null} */
  let managerHandle = null;

  /** @returns {number} */
  function nowMs() {
    try {
      const value = Number(clock());
      return Number.isFinite(value) ? value : Date.now();
    } catch {
      return Date.now();
    }
  }

  // ---- game image cache access (all guarded) --------------------------------

  /** @returns {boolean} */
  function hasLoader() {
    try {
      if (win && typeof win.DrawGetImage === 'function') return true;
      if (win && win.DrawImageCache && typeof win.DrawImageCache.get === 'function') return true;
    } catch {
      // Treat throwing getters as unavailable.
    }
    return false;
  }

  /**
   * @param {string} url
   * @returns {any}
   */
  function getCacheEntry(url) {
    try {
      const cache = win ? win.DrawImageCache : null;
      if (!cache) return null;
      const map = cache.cache;
      if (!map || typeof map.get !== 'function') return null;
      return map.get(url) ?? null;
    } catch {
      errors += 1;
      return null;
    }
  }

  /**
   * @param {string} url
   * @returns {boolean}
   */
  function gameHasUrl(url) {
    try {
      const cache = win ? win.DrawImageCache : null;
      if (!cache) return false;
      if (typeof cache.has === 'function') return cache.has(url) === true;
      const map = cache.cache;
      if (map && typeof map.get === 'function') return !!map.get(url);
      return false;
    } catch {
      errors += 1;
      return false;
    }
  }

  /**
   * @param {any} entry
   * @returns {boolean}
   */
  function entryIsPending(entry) {
    if (!entry) return false;
    try {
      if (typeof entry.isDoneLoading === 'function') return entry.isDoneLoading() !== true;
      const loadedNow = typeof entry.isLoaded === 'function' ? entry.isLoaded() === true : false;
      const failingNow = typeof entry.isFailing === 'function' ? entry.isFailing() === true : false;
      if (loadedNow || failingNow) return false;
      if (typeof entry.isLoading === 'function') return entry.isLoading() === true;
      if (entry.state === 'loading' || entry.state === 'uncached') return true;
      return false;
    } catch {
      errors += 1;
      return false;
    }
  }

  /**
   * @param {string} url
   * @returns {boolean}
   */
  function callLoader(url) {
    try {
      if (win && typeof win.DrawGetImage === 'function') {
        win.DrawGetImage(url);
        return true;
      }
      if (win && win.DrawImageCache && typeof win.DrawImageCache.get === 'function') {
        win.DrawImageCache.get(url);
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  // ---- context / selection helpers ------------------------------------------

  /** @returns {{ module: string | null, screen: string | null } | null} */
  function readModuleScreen() {
    try {
      if (!win) return null;
      const module = typeof win.CurrentModule === 'string' ? win.CurrentModule : null;
      const screen = typeof win.CurrentScreen === 'string' ? win.CurrentScreen : null;
      return { module, screen };
    } catch {
      return null;
    }
  }

  /** @returns {number} */
  function selectionPendingCount() {
    if (!selection) return 0;
    const remaining = selection.limit - selection.index;
    return remaining > 0 ? remaining : 0;
  }

  /** @returns {boolean} */
  function isContextCurrent() {
    if (!activeContext) return true;
    const ms = readModuleScreen();
    if (!ms || ms.module !== 'Character' || ms.screen !== 'Appearance') return false;
    if (selection !== null) {
      try {
        if (Array.isArray(win.DialogInventory) && win.DialogInventory !== selection.items) return false;
      } catch {
        // An unreadable inventory cannot prove staleness.
      }
    }
    return true;
  }

  /** @returns {boolean} */
  function hasWorkToSchedule() {
    return selection !== null || queue.length > 0;
  }

  function clearQueue() {
    queue = [];
    pendingSet = new Set();
  }

  /**
   * Drop the active selection state.
   *
   * @param {boolean} countCancelled
   */
  function clearSelectionState(countCancelled) {
    if (selection !== null && countCancelled) {
      const remaining = selectionPendingCount();
      if (remaining > 0) selectionCancelled += remaining;
    }
    selection = null;
    lastSelection = null;
  }

  // ---- cache manager --------------------------------------------------------

  function reportManager() {
    if (!managerHandle) return;
    try {
      if (typeof managerHandle.report === 'function') {
        // Queued URLs and candidates that are still waiting for selection count
        // as entries too, so room-scoped cleanup sees work that has not reached
        // its first idle step yet.
        managerHandle.report(estimatedLoadedBytes, tracked.size + queue.length + selectionPendingCount());
      }
    } catch {
      // Manager failures must never break warming.
    }
  }

  function unregisterManager() {
    const handle = managerHandle;
    managerHandle = null;
    if (!handle) return;
    try {
      if (typeof handle.unregister === 'function') handle.unregister();
    } catch {
      // Ignore per-manager cleanup errors.
    }
  }

  function registerManager() {
    if (!cacheManager || typeof cacheManager.register !== 'function') return;
    try {
      const handle = cacheManager.register({
        id: IMAGE_WARM_CACHE_ID,
        category: CACHE_CATEGORIES.IMAGES,
        priority: CACHE_PRIORITIES.SPECULATIVE,
        scope: 'room',
        getStats: () => ({
          bytes: estimatedLoadedBytes,
          entries: tracked.size + queue.length + selectionPendingCount(),
          hits: 0,
          misses: 0,
          evictions,
        }),
        trimTo: () => {
          dropWarmState(true);
        },
        clear: () => {
          dropWarmState(true);
        },
      });
      if (handle && typeof handle === 'object') managerHandle = handle;
    } catch {
      managerHandle = null;
    }
  }

  // ---- scheduling and await handling ----------------------------------------

  function clearAwaitTimer(onlyToken) {
    const timer = awaitTimer;
    if (!timer) return;
    if (onlyToken !== undefined && timer.token !== onlyToken) return;
    awaitTimer = null;
    if (!win || typeof win.clearTimeout !== 'function') return;
    try {
      win.clearTimeout(timer.handle);
    } catch {
      // Timer cancellation must never throw.
    }
  }

  /** Stop waiting for the current image. The URL stays tracked. */
  function cancelAwaitWait() {
    awaitToken += 1;
    clearAwaitTimer();
    awaitingUrl = null;
    awaitingSince = 0;
  }

  /**
   * Stop scheduling gracefully when no loader/scheduler API is usable. Queued
   * URLs are counted as skipped budget so pending never stays stuck.
   */
  function stopUnavailable() {
    if (disposed || unavailable) return;
    unavailable = true;
    scheduler.cancel();
    cancelAwaitWait();
    skippedBudget += queue.length;
    clearQueue();
    if (selection !== null) {
      const remaining = selectionPendingCount();
      if (remaining > 0) selectionCancelled += remaining;
    }
    selection = null;
    lastSelection = null;
    activeContext = null;
    reportManager();
  }

  function scheduleWork() {
    if (disposed || unavailable) return;
    if (scheduler.isUnavailable()) return;
    if (selection === null && queue.length === 0) return;
    // While one image loads, do not schedule another warming slice. Selection
    // slices are still allowed because they only build URLs.
    if (selection === null && awaitingUrl !== null) return;
    started = true;
    scheduler.schedule(runSlice);
  }

  const scheduler = createWarmupScheduler({
    win,
    now: clock,
    taskBudgetMs: taskBudget,
    idleTimeoutMs: idleTimeout,
    busyRetryMs: busyRetry,
    quietMs: quietWindow,
    minRemainingMs: minRemaining,
    isBusy: () => isScreenLoading(win) || isDocumentHidden(win),
    onUnavailable: () => stopUnavailable(),
  });

  // ---- outcomes and work ----------------------------------------------------

  /**
   * Resolve started records whose game image entries are now loaded or failed.
   * Bounded by the tracked entry cap. Safe to call from getStats().
   */
  function refreshOutcomes() {
    if (tracked.size === 0) return;
    let changed = false;
    for (const [url, record] of tracked) {
      if (record.status !== 'started') continue;
      const entry = getCacheEntry(url);
      if (!entry) continue;
      let loadedNow = false;
      let failedNow = false;
      try {
        if (typeof entry.isLoaded === 'function') loadedNow = entry.isLoaded() === true;
        if (typeof entry.isFailing === 'function') failedNow = entry.isFailing() === true;
        if (
          !loadedNow &&
          !failedNow &&
          typeof entry.isLoaded !== 'function' &&
          typeof entry.isFailing !== 'function'
        ) {
          if (entry.state === 'loaded') loadedNow = true;
          else if (entry.state === 'failed') failedNow = true;
          else if (typeof entry.isDoneLoading === 'function' && entry.isDoneLoading() === true) loadedNow = true;
        }
      } catch {
        errors += 1;
        continue;
      }
      if (loadedNow) {
        record.status = 'loaded';
        loaded += 1;
        changed = true;
        try {
          const data = entry.data;
          const width = data ? data.width : 0;
          const height = data ? data.height : 0;
          if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
            const bytes = width * height * 4;
            estimatedLoadedBytes = Math.min(byteCap, estimatedLoadedBytes + bytes);
          }
        } catch {
          errors += 1;
        }
      } else if (failedNow) {
        record.status = 'failed';
        failed += 1;
        changed = true;
      }
    }
    if (changed) reportManager();
    settleAwaitIfResolved();
  }

  /**
   * If the awaited URL already resolved (for example via getStats()), clear
   * the wait and continue with remaining work. Never re-requests the URL.
   *
   * @returns {boolean}
   */
  function settleAwaitIfResolved() {
    if (disposed || awaitingUrl === null) return false;
    const record = tracked.get(awaitingUrl);
    if (record && record.status === 'started') return false;
    clearAwaitTimer();
    awaitToken += 1;
    awaitingUrl = null;
    awaitingSince = 0;
    reportManager();
    if (!disposed && !unavailable && hasWorkToSchedule()) scheduleWork();
    return true;
  }

  /**
   * Drop pending selection, queue, tracking and estimation without touching
   * the game's image cache. Used by the cache manager's `trimTo`/`clear`/room
   * cleanup.
   *
   * @param {boolean} countEviction
   */
  function dropWarmState(countEviction) {
    scheduler.cancel();
    cancelAwaitWait();
    if (countEviction && tracked.size > 0) evictions += tracked.size;
    clearQueue();
    clearSelectionState(false);
    tracked = new Map();
    existingSeen = new Set();
    estimatedLoadedBytes = 0;
    activeContext = null;
    reportManager();
  }

  function rememberExisting(url) {
    if (existingSeen.size < trackLimit) existingSeen.add(url);
  }

  /**
   * Invalidate stale selection/queued work when the screen, module or
   * inventory context changed. Already-started game loads stay tracked and are
   * never re-requested; only BCO's own pending work is dropped.
   */
  function invalidateStaleContext() {
    scheduler.cancel();
    cancelAwaitWait();
    clearQueue();
    clearSelectionState(true);
    activeContext = null;
    reportManager();
  }

  /**
   * Inspect at most one adaptive batch of preview candidates in display order
   * and enqueue newly selected URLs. Bounded by the slice budget.
   *
   * @param {number} budgetMs
   */
  function runSelectionSlice(budgetMs) {
    const current = selection;
    if (!current) return;
    const sliceStart = nowMs();
    const batchTarget = Math.max(1, Math.min(maxSelectBatch, selectBatch));
    const budget = Math.max(0.5, Number.isFinite(budgetMs) ? budgetMs : taskBudget);
    const sliceUrls = [];
    let inspected = 0;
    let timeLimited = false;

    while (current.index < current.limit && inspected < batchTarget) {
      let result = null;
      try {
        result = selectPreviewUrl(win, current.C, current.items[current.index]);
      } catch {
        result = null;
      }
      current.index += 1;
      inspected += 1;
      if (result !== null && !current.seen.has(result)) {
        current.seen.add(result);
        sliceUrls.push(result);
      }
      if (current.index >= current.limit) break;
      if (inspected < batchTarget && nowMs() - sliceStart >= budget) {
        timeLimited = true;
        break;
      }
    }

    if (sliceUrls.length > 0) enqueue(sliceUrls);
    const elapsed = Math.max(0, nowMs() - sliceStart);
    if (elapsed > taskBudget) {
      selectBatch = Math.max(1, Math.floor(selectBatch / 2));
    } else if (!timeLimited && inspected >= batchTarget && elapsed <= taskBudget / 2) {
      selectBatch = Math.min(maxSelectBatch, selectBatch + 1);
    }

    if (current.index >= current.limit) {
      const context = activeContext;
      lastSelection = {
        items: current.items,
        C: current.C,
        focusGroup: current.focusGroup,
        module: context ? context.module : null,
        screen: context ? context.screen : null,
      };
      selection = null;
    }
    reportManager();
  }

  /**
   * Wait for the current image using the game entry's `loaded()` Promise when
   * available. A single bounded timeout guards the wait; the retry timer is a
   * fallback only for entries that cannot supply a Promise.
   *
   * @param {string} url
   * @param {any} entry
   */
  function beginAwait(url, entry) {
    awaitingUrl = url;
    awaitingSince = nowMs();
    const token = ++awaitToken;
    let attached = false;
    try {
      if (typeof entry.loaded === 'function') {
        const promise = entry.loaded();
        if (promise && typeof promise.then === 'function') {
          attached = true;
          try {
            promise.then(
              () => onAwaitSettled(token),
              () => onAwaitSettled(token),
            );
          } catch {
            attached = false;
          }
        }
      }
    } catch {
      attached = false;
    }

    if (attached) {
      if (awaitTimeout > 0 && win && typeof win.setTimeout === 'function') {
        try {
          const handle = win.setTimeout(() => {
            if (awaitTimer && awaitTimer.token === token) awaitTimer = null;
            if (token === awaitToken) onAwaitTimeout(token);
          }, awaitTimeout);
          awaitTimer = { kind: 'timeout', handle, token };
        } catch {
          awaitTimer = null;
        }
      }
    } else {
      scheduleLoadRetry(token, loadRetry);
    }
  }

  /**
   * @param {number} token
   * @param {number} delay
   */
  function scheduleLoadRetry(token, delay) {
    if (disposed || token !== awaitToken) return;
    if (!win || typeof win.setTimeout !== 'function') {
      onAwaitTimeout(token);
      return;
    }
    try {
      const handle = win.setTimeout(() => {
        if (awaitTimer && awaitTimer.token === token) awaitTimer = null;
        if (token !== awaitToken) return;
        onAwaitRetry(token);
      }, Math.max(0, delay));
      awaitTimer = { kind: 'retry', handle, token };
    } catch {
      onAwaitTimeout(token);
    }
  }

  /** @param {number} token */
  function onAwaitRetry(token) {
    if (disposed || token !== awaitToken || awaitingUrl === null) return;
    refreshOutcomes();
    if (disposed || token !== awaitToken || awaitingUrl === null) return;
    const url = awaitingUrl;
    const record = tracked.get(url);
    if (!record || record.status !== 'started') {
      finishAwait(token);
      return;
    }
    const entry = getCacheEntry(url);
    if (!entry || !entryIsPending(entry)) {
      refreshOutcomes();
      finishAwait(token);
      return;
    }
    if (awaitTimeout > 0 && nowMs() - awaitingSince >= awaitTimeout) {
      onAwaitTimeout(token);
      return;
    }
    scheduleLoadRetry(token, loadRetry);
  }

  /** @param {number} token */
  function onAwaitSettled(token) {
    if (disposed || token !== awaitToken) return;
    refreshOutcomes();
    finishAwait(token);
  }

  /**
   * End the current await after the image settled, then continue warming.
   *
   * @param {number} token
   */
  function finishAwait(token) {
    if (token !== awaitToken) return;
    clearAwaitTimer(token);
    awaitingUrl = null;
    awaitingSince = 0;
    reportManager();
    if (!disposed && !unavailable && hasWorkToSchedule()) scheduleWork();
  }

  /** @param {number} token */
  function onAwaitTimeout(token) {
    if (disposed || token !== awaitToken) return;
    clearAwaitTimer(token);
    const url = awaitingUrl;
    awaitingUrl = null;
    awaitingSince = 0;
    // Invalidate any late Promise/retry callback for this URL.
    awaitToken += 1;
    if (url !== null) {
      const record = tracked.get(url);
      if (record && record.status === 'started') {
        record.status = 'timedout';
        timedOut += 1;
      }
    }
    reportManager();
    if (!disposed && !unavailable && hasWorkToSchedule()) scheduleWork();
  }

  /**
   * One scheduler slice: finish selection first, then start one preview image.
   *
   * @param {number} budgetMs
   * @returns {boolean} True when more work should be scheduled.
   */
  function runSlice(budgetMs) {
    if (disposed) return false;
    refreshOutcomes();
    if (activeContext !== null && !isContextCurrent()) {
      invalidateStaleContext();
      return false;
    }
    if (selection !== null) {
      runSelectionSlice(budgetMs);
      if (selection !== null) return true;
      return hasWorkToSchedule();
    }
    if (awaitingUrl !== null) return false;
    if (queue.length === 0) return false;
    return warmOneUrl();
  }

  /**
   * Start one queued preview URL with the game's own loader.
   *
   * @returns {boolean} True when another slice should follow.
   */
  function warmOneUrl() {
    if (queue.length === 0) return false;
    if (!hasLoader()) {
      stopUnavailable();
      return false;
    }
    if (estimatedLoadedBytes >= byteCap) {
      skippedBudget += queue.length;
      clearQueue();
      reportManager();
      return false;
    }
    if (tracked.size >= trackLimit) {
      skippedBudget += queue.length;
      clearQueue();
      reportManager();
      return false;
    }

    const url = queue.shift();
    pendingSet.delete(url);

    // The game may have started or loaded this URL since enqueue.
    if (gameHasUrl(url)) {
      skippedExisting += 1;
      rememberExisting(url);
      reportManager();
      return hasWorkToSchedule();
    }

    tracked.set(url, { status: 'started' });
    warmed += 1;
    reportManager();

    if (!callLoader(url)) {
      errors += 1;
      const record = tracked.get(url);
      if (record) record.status = 'failed';
      failed += 1;
      reportManager();
      return hasWorkToSchedule();
    }

    const entry = getCacheEntry(url);
    refreshOutcomes();
    const record = tracked.get(url);
    if (record && record.status === 'started' && entry && entryIsPending(entry)) {
      beginAwait(url, entry);
      return false;
    }
    awaitingUrl = null;
    awaitingSince = 0;
    return hasWorkToSchedule();
  }

  // ---- public API -----------------------------------------------------------

  /**
   * Record a DialogInventoryBuild selection request. Does not inspect items or
   * build URLs synchronously; work starts in bounded idle slices.
   *
   * @param {{ C?: unknown, items?: unknown, focusGroup?: unknown }} [request]
   * @returns {boolean} True when a new selection was accepted.
   */
  function requestSelection(request) {
    if (disposed || unavailable || scheduler.isUnavailable()) return false;
    if (!request || typeof request !== 'object') return false;
    const items = request.items;
    if (!win || typeof win.AssetGetPreviewPath !== 'function') return false;
    if (!Array.isArray(items) || items.length === 0) return false;
    const ms = readModuleScreen();
    if (!ms || ms.module !== 'Character' || ms.screen !== 'Appearance') return false;
    const C = request.C;
    const focusGroup =
      typeof request.focusGroup === 'string' && request.focusGroup.length > 0 ? request.focusGroup : null;

    // A request for the exact same inventory reference/context is already in
    // progress or complete; do not rescan unchanged data.
    if (selection !== null) {
      if (selection.items === items && selection.C === C && selection.focusGroup === focusGroup) {
        scheduleWork();
        return false;
      }
    } else if (
      lastSelection !== null &&
      lastSelection.items === items &&
      lastSelection.C === C &&
      lastSelection.focusGroup === focusGroup &&
      lastSelection.module === ms.module &&
      lastSelection.screen === ms.screen
    ) {
      scheduleWork();
      return false;
    }

    // Supersede any unfinished selection.
    if (selection !== null) {
      const remaining = selectionPendingCount();
      if (remaining > 0) selectionCancelled += remaining;
      selection = null;
    }
    lastSelection = null;

    const previousContext = activeContext;
    if (previousContext !== null) {
      const groupChanged =
        previousContext.focusGroup !== null && focusGroup !== null && previousContext.focusGroup !== focusGroup;
      const screenChanged =
        previousContext.module !== ms.module || previousContext.screen !== ms.screen;
      if (groupChanged || screenChanged) {
        // Queued previews from another group/screen are stale.
        clearQueue();
      }
    }

    activeContext = { module: ms.module, screen: ms.screen, focusGroup };
    selection = {
      C,
      items,
      focusGroup,
      index: 0,
      limit: Math.min(items.length, maxPerBuild),
      seen: new Set(),
    };
    selectBatch = maxSelectBatch;
    reportManager();
    scheduleWork();
    return true;
  }

  /**
   * Queue relative preview URLs for warming. Does not create timers.
   *
   * @param {Iterable<string> | string[] | null | undefined} urls
   * @returns {number} Number of URLs queued.
   */
  function enqueue(urls) {
    if (disposed || unavailable || scheduler.isUnavailable()) return 0;
    if (!urls || typeof urls === 'string') return 0;
    let added = 0;
    try {
      const iterator = urls[Symbol.iterator];
      if (typeof iterator !== 'function') return 0;
    } catch {
      return 0;
    }
    try {
      for (const url of urls) {
        if (disposed || unavailable) break;
        if (!isValidUrl(url)) continue;
        if (pendingSet.has(url) || tracked.has(url) || existingSeen.has(url)) continue;
        if (gameHasUrl(url)) {
          skippedExisting += 1;
          rememberExisting(url);
          continue;
        }
        if (estimatedLoadedBytes >= byteCap) {
          skippedBudget += 1;
          continue;
        }
        if (queue.length >= pendingLimit) {
          skippedBudget += 1;
          continue;
        }
        if (tracked.size + queue.length >= trackLimit) {
          skippedBudget += 1;
          continue;
        }
        queue.push(url);
        pendingSet.add(url);
        added += 1;
      }
    } catch {
      // A broken iterable must never throw into the caller.
    }
    if (added > 0) reportManager();
    return added;
  }

  function start() {
    if (disposed || unavailable || scheduler.isUnavailable()) return;
    if (activeContext !== null && !isContextCurrent()) {
      invalidateStaleContext();
      return;
    }
    if (selection === null && queue.length === 0) return;
    scheduleWork();
  }

  function clearPending() {
    scheduler.cancel();
    cancelAwaitWait();
    clearQueue();
    clearSelectionState(false);
    reportManager();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    scheduler.dispose();
    cancelAwaitWait();
    clearQueue();
    selection = null;
    lastSelection = null;
    activeContext = null;
    tracked = new Map();
    existingSeen = new Set();
    estimatedLoadedBytes = 0;
    unregisterManager();
    started = false;
    unavailable = false;
    warmed = 0;
    loaded = 0;
    failed = 0;
    timedOut = 0;
    skippedExisting = 0;
    skippedBudget = 0;
    errors = 0;
    evictions = 0;
    selectionCancelled = 0;
    selectBatch = maxSelectBatch;
  }

  function getStats() {
    if (disposed) {
      return zeroStats({ maxEntries: trackLimit, maxEstimatedBytes: byteCap });
    }
    refreshOutcomes();
    const sched = scheduler.getStats();
    const deferred = sched.deferredInteraction + sched.deferredBusy + sched.deferredNoIdle;
    return {
      started,
      unavailable: unavailable || sched.unavailable,
      pending: queue.length,
      warmed,
      loaded,
      failed,
      timedOut,
      skippedExisting,
      skippedBudget,
      deferred,
      errors: errors + sched.errors,
      estimatedLoadedBytes,
      trackLimit,
      tracked: tracked.size,
      maxEstimatedBytes: byteCap,
      selectionPending: selectionPendingCount(),
      selectionCancelled,
      taskSlices: sched.tasks,
      maxTaskMs: sched.maxTaskMs,
      avgTaskMs: sched.avgTaskMs,
      budgetExceeded: sched.budgetExceeded,
      deferredInteraction: sched.deferredInteraction,
      deferredBusy: sched.deferredBusy,
      deferredNoIdle: sched.deferredNoIdle,
    };
  }

  registerManager();

  return { requestSelection, enqueue, start, clearPending, dispose, getStats };
}
