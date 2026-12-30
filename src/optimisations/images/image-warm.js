/**
 * BCO image warming controller (v1.4).
 *
 * Observation of R135 (`Scripts/ImageCache.js`, `Scripts/Drawing.js`):
 * - `DrawGetImage(url)` calls `DrawImageCache.get(url)` and returns decoded
 *   pixels only when loaded. `ImageCache.get(url)` returns the existing
 *   `CachedImage` entry (never starts a duplicate load) and starts one
 *   asynchronous fetch/decode.
 * - Entries expose `isLoaded()`, `isLoading()`, `isFailing()`,
 *   `isDoneLoading()`, `state` and `data` (`ImageBitmap` with width/height).
 * - The game owns fetch, decode, storage and purge (hourly timer, images
 *   unused for half a purge delay are removed).
 *
 * This controller never creates `Image` objects, never calls `.decode()`,
 * never writes to the game's image cache and never deletes/unloads game
 * cached images. It only asks the game's own loader to start loading
 * relative preview URLs that the game is about to draw, one URL per idle
 * callback, paced by the previous load, and stops while a screen is loading.
 *
 * Pending URLs are bounded (`maxPending`, `maxEntries`) and decoded bytes are
 * tracked as a rough `width * height * 4` estimate capped at
 * `maxEstimatedBytes`. The optional central cache manager records usage under
 * the `images` category; its `trimTo`/`clear` callbacks drop this controller's
 * queue/tracking only and never touch shared game resources.
 */
import { BCO_LIMITS } from '../../shared/constants.js';
import { CACHE_CATEGORIES, CACHE_PRIORITIES } from '../../shared/cache-manager.js';

/** Cache manager id for this controller's image tracking. */
export const IMAGE_WARM_CACHE_ID = 'image-warm.images';

/** Relative game image paths that may be warmed. */
const ALLOWED_PREFIXES = Object.freeze(['Assets/', 'Icons/']);

/** Maximum accepted URL length (defensive bound, not a game limit). */
const MAX_URL_LENGTH = 1024;

function resolveLimit(value, fallback) {
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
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
  if (typeof url !== 'string' || url.length === 0 || url.length > MAX_URL_LENGTH) return false;
  let allowed = false;
  for (const prefix of ALLOWED_PREFIXES) {
    if (url.startsWith(prefix)) {
      allowed = true;
      break;
    }
  }
  if (!allowed) return false;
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
 * Create the image warming controller.
 *
 * @param {{
 *   win?: any,
 *   cacheManager?: any,
 *   now?: () => number,
 *   maxEntries?: number,
 *   maxPending?: number,
 *   idleTimeoutMs?: number,
 *   busyRetryMs?: number,
 *   maxEstimatedBytes?: number,
 * }} [options]
 */
export function createImageWarmController({
  win = null,
  cacheManager = null,
  now = () => Date.now(),
  maxEntries = BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES,
  maxPending = BCO_LIMITS.IMAGE_WARM_MAX_PENDING,
  idleTimeoutMs = BCO_LIMITS.IMAGE_WARM_IDLE_TIMEOUT_MS,
  busyRetryMs = BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS,
  loadRetryMs = BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS,
  awaitTimeoutMs = BCO_LIMITS.IMAGE_WARM_AWAIT_TIMEOUT_MS,
  maxEstimatedBytes = BCO_LIMITS.IMAGE_WARM_MAX_ESTIMATED_BYTES,
} = {}) {
  const trackLimit = resolveLimit(maxEntries, BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES);
  const pendingLimit = resolveLimit(maxPending, BCO_LIMITS.IMAGE_WARM_MAX_PENDING);
  const idleTimeout = resolveLimit(idleTimeoutMs, BCO_LIMITS.IMAGE_WARM_IDLE_TIMEOUT_MS);
  const busyRetry = resolveLimit(busyRetryMs, BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS);
  const loadRetry = resolveLimit(loadRetryMs, BCO_LIMITS.IMAGE_WARM_LOAD_RETRY_MS);
  const awaitTimeout = resolveLimit(awaitTimeoutMs, BCO_LIMITS.IMAGE_WARM_AWAIT_TIMEOUT_MS);
  const byteCap = resolveLimit(maxEstimatedBytes, BCO_LIMITS.IMAGE_WARM_MAX_ESTIMATED_BYTES);
  const clock = typeof now === 'function' ? now : () => Date.now();
  function nowMs() {
    try {
      const value = clock();
      return Number.isFinite(value) ? value : Date.now();
    } catch {
      return Date.now();
    }
  }

  let disposed = false;
  let started = false;
  let unavailable = false;

  /** @type {string[]} */
  let queue = [];
  /** @type {Set<string>} */
  let pendingSet = new Set();
  /** @type {Map<string, { status: 'started' | 'loaded' | 'failed' }>} */
  let tracked = new Map();
  /** @type {Set<string>} */
  let existingSeen = new Set();
  /** @type {{ kind: 'idle' | 'timeout', handle: any, busy?: boolean } | null} */
  let pending = null;
  /** @type {string | null} */
  let awaitingUrl = null;
  let awaitingSince = 0;

  let warmed = 0;
  let loaded = 0;
  let failed = 0;
  let timedOut = 0;
  let skippedExisting = 0;
  let skippedBudget = 0;
  let deferred = 0;
  let errors = 0;
  let evictions = 0;
  let estimatedLoadedBytes = 0;

  /** @type {{ report?: (bytes: number, entries?: number) => void, unregister?: () => void } | null} */
  let managerHandle = null;

  // ---- game image cache access (all guarded) --------------------------------

  /**
   * @param {unknown} url
   * @returns {boolean}
   */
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
   * Read the game's CachedImage entry for a URL when the cache map is
   * available. Returns null when absent/unreadable.
   *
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
   * True when the game already knows this URL (loaded or loading).
   *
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

  // ---- cache manager --------------------------------------------------------

  function reportManager() {
    if (!managerHandle) return;
    try {
      if (typeof managerHandle.report === 'function') {
        // Queued URLs count as entries too, so room-scoped cleanup sees work
        // that has been enqueued but has not started yet.
        managerHandle.report(estimatedLoadedBytes, tracked.size + queue.length);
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
          entries: tracked.size + queue.length,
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

  // ---- scheduling -----------------------------------------------------------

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

  function clearQueue() {
    queue = [];
    pendingSet = new Set();
  }

  /**
   * Stop scheduling gracefully when no loader/scheduler API is usable. Queued
   * URLs are counted as skipped budget so pending never stays stuck.
   */
  function stopUnavailable() {
    unavailable = true;
    skippedBudget += queue.length;
    clearQueue();
    awaitingUrl = null;
    awaitingSince = 0;
    reportManager();
  }

  /**
   * Schedule one idle callback (or a 0 ms timeout fallback). Never creates a
   * second handle while one is pending.
   *
   * @returns {boolean}
   */
  function scheduleIdle() {
    if (disposed || unavailable || pending !== null) return false;
    if (queue.length === 0) return false;
    if (win && typeof win.requestIdleCallback === 'function') {
      const entry = { kind: /** @type {'idle'} */ ('idle'), handle: null, busy: false };
      pending = entry;
      try {
        const handle = win.requestIdleCallback(
          () => {
            if (pending === entry) pending = null;
            if (!disposed) runStep();
          },
          { timeout: idleTimeout },
        );
        entry.handle = handle;
        return true;
      } catch {
        if (pending === entry) pending = null;
        // Fall through to the timeout fallback.
      }
    }
    if (win && typeof win.setTimeout === 'function') {
      const entry = { kind: /** @type {'timeout'} */ ('timeout'), handle: null, busy: false };
      pending = entry;
      try {
        const handle = win.setTimeout(() => {
          if (pending === entry) pending = null;
          if (!disposed) runStep();
        }, 0);
        entry.handle = handle;
        return true;
      } catch {
        if (pending === entry) pending = null;
      }
    }
    stopUnavailable();
    return false;
  }

  /**
   * Schedule ONE busy retry timeout that requests idle again. Used while a
   * screen is loading or the previous image is still loading.
   *
   * @param {number} [delayMs]
   * @returns {boolean}
   */
  function scheduleBusyRetry(delayMs = busyRetry) {
    if (disposed || unavailable) return false;
    if (pending !== null) return true;
    if (!win || typeof win.setTimeout !== 'function') {
      stopUnavailable();
      return false;
    }
    const entry = { kind: /** @type {'timeout'} */ ('timeout'), handle: null, busy: true };
    pending = entry;
    try {
      const handle = win.setTimeout(() => {
        if (pending === entry) pending = null;
        if (!disposed) scheduleIdle();
      }, delayMs);
      entry.handle = handle;
      return true;
    } catch {
      if (pending === entry) pending = null;
      stopUnavailable();
      return false;
    }
  }

  // ---- outcomes and work ----------------------------------------------------

  /**
   * Resolve started records whose game image entries are now loaded or failed.
   * Bounded by the tracked entry cap. Safe to call from getStats().
   */
  function refreshOutcomes() {
    if (tracked.size === 0) return;
    let changed = false;
    let awaitingResolved = false;
    if (awaitingUrl !== null) {
      const awaitingRecord = tracked.get(awaitingUrl);
      if (!awaitingRecord || awaitingRecord.status !== 'started') awaitingResolved = true;
    }
    for (const [url, record] of tracked) {
      if (record.status !== 'started') continue;
      const entry = getCacheEntry(url);
      if (!entry) continue;
      let loadedNow = false;
      let failedNow = false;
      try {
        if (typeof entry.isLoaded === 'function') loadedNow = entry.isLoaded() === true;
        if (typeof entry.isFailing === 'function') failedNow = entry.isFailing() === true;
        if (!loadedNow && !failedNow && typeof entry.isLoaded !== 'function' && typeof entry.isFailing !== 'function') {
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
    if (awaitingResolved) {
      awaitingUrl = null;
      awaitingSince = 0;
      // Do not leave a no-op busy wake-up when the awaited image resolved and
      // nothing else is queued.
      if (pending && pending.busy && queue.length === 0) cancelPending();
    }
  }

  /**
   * Drop pending queue and tracking/estimation without touching the game's
   * image cache. Used by the cache manager's `trimTo`/`clear`/room cleanup.
   *
   * @param {boolean} countEviction
   */
  function dropWarmState(countEviction) {
    if (countEviction && tracked.size > 0) evictions += tracked.size;
    cancelPending();
    clearQueue();
    tracked = new Map();
    existingSeen = new Set();
    awaitingUrl = null;
    awaitingSince = 0;
    estimatedLoadedBytes = 0;
    reportManager();
  }

  function rememberExisting(url) {
    if (existingSeen.size < trackLimit) existingSeen.add(url);
  }

  function runStep() {
    if (disposed) return;
    refreshOutcomes();

    const awaitingRecord = awaitingUrl !== null ? tracked.get(awaitingUrl) : undefined;
    let awaitingPending =
      awaitingUrl !== null &&
      awaitingRecord !== undefined &&
      awaitingRecord.status === 'started' &&
      entryIsPending(getCacheEntry(awaitingUrl));
    if (awaitingUrl !== null && !awaitingPending) {
      awaitingUrl = null;
      awaitingSince = 0;
    }
    if (awaitingPending && awaitTimeout > 0 && nowMs() - awaitingSince >= awaitTimeout) {
      // One stalled or very slow image must not block the rest of the queue.
      // Keep the record tracked so the URL is never requested a second time.
      const stalled = tracked.get(awaitingUrl);
      if (stalled && stalled.status === 'started') {
        stalled.status = 'timedout';
        timedOut += 1;
      }
      awaitingUrl = null;
      awaitingSince = 0;
      awaitingPending = false;
    }

    if (isScreenLoading(win) || awaitingPending) {
      deferred += 1;
      scheduleBusyRetry(awaitingPending && !isScreenLoading(win) ? loadRetry : busyRetry);
      return;
    }

    if (queue.length === 0) return;

    if (!hasLoader()) {
      stopUnavailable();
      return;
    }

    if (estimatedLoadedBytes >= byteCap) {
      skippedBudget += queue.length;
      clearQueue();
      reportManager();
      return;
    }
    if (tracked.size >= trackLimit) {
      skippedBudget += queue.length;
      clearQueue();
      reportManager();
      return;
    }

    const url = queue.shift();
    pendingSet.delete(url);

    // The game may have started or loaded this URL since enqueue.
    if (gameHasUrl(url)) {
      skippedExisting += 1;
      rememberExisting(url);
      reportManager();
      if (queue.length > 0) scheduleIdle();
      return;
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
      if (queue.length > 0) scheduleIdle();
      return;
    }

    const entry = getCacheEntry(url);
    refreshOutcomes();
    const record = tracked.get(url);
    if (record && record.status === 'started' && entry && entryIsPending(entry)) {
      awaitingUrl = url;
      awaitingSince = nowMs();
      deferred += 1;
      scheduleBusyRetry(loadRetry);
      return;
    }
    awaitingUrl = null;
    awaitingSince = 0;
    if (queue.length > 0) scheduleIdle();
  }

  // ---- public API -----------------------------------------------------------

  /**
   * Queue relative preview URLs for warming. Does not create timers.
   *
   * @param {Iterable<string> | string[] | null | undefined} urls
   * @returns {number} Number of URLs queued.
   */
  function enqueue(urls) {
    if (disposed || unavailable) return 0;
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
    if (disposed || unavailable) return;
    if (queue.length === 0 && awaitingUrl === null) return;
    started = true;
    if (pending !== null) return;
    refreshOutcomes();
    if (awaitingUrl !== null) {
      const record = tracked.get(awaitingUrl);
      if (!(record && record.status === 'started' && entryIsPending(getCacheEntry(awaitingUrl)))) {
        awaitingUrl = null;
      }
    }
    if (awaitingUrl !== null) {
      if (awaitingSince === 0) awaitingSince = nowMs();
      scheduleBusyRetry(isScreenLoading(win) ? busyRetry : loadRetry);
      return;
    }
    if (queue.length > 0) scheduleIdle();
  }

  function clearPending() {
    cancelPending();
    clearQueue();
    reportManager();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelPending();
    clearQueue();
    tracked = new Map();
    existingSeen = new Set();
    awaitingUrl = null;
    awaitingSince = 0;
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
    deferred = 0;
    errors = 0;
    evictions = 0;
  }

  function getStats() {
    if (!disposed) refreshOutcomes();
    return {
      started,
      unavailable,
      pending: queue.length,
      warmed,
      loaded,
      failed,
      timedOut,
      skippedExisting,
      skippedBudget,
      deferred,
      errors,
      estimatedLoadedBytes,
      trackLimit,
      tracked: tracked.size,
      maxEstimatedBytes: byteCap,
    };
  }

  registerManager();

  return { enqueue, start, clearPending, dispose, getStats };
}
