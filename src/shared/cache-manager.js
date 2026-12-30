/**
 * BCO central cache-budget manager (v1.4).
 *
 * A plain synchronous accounting and eviction service shared by BCO's
 * recomputable caches. It owns no cache data itself: each cache registers a
 * provider with a byte estimate, stats accessor, clear function and optional
 * trim function.
 *
 * Design rules:
 * - Lightweight: no timers, hooks, DOM access, observers or background work.
 * - `register`/`report`/`unregister` are O(1); eviction only runs when the
 *   configured soft total budget is exceeded.
 * - The 300 MiB budget is headroom, never an allocation target. Caches report
 *   approximate retained bytes; nothing allocates dummy data.
 * - All estimates and browser memory readings are approximate and isolated in
 *   try/catch. The manager never controls behaviour with browser memory APIs.
 * - Provider callbacks, stats getters and browser memory getters may throw or
 *   be missing; none of those failures can escape the manager.
 */
import { BCO_LIMITS } from './constants.js';

/** Cache categories and their meaning. */
export const CACHE_CATEGORIES = Object.freeze({
  MENU: 'menu',
  APPEARANCE: 'appearance',
  TEXT: 'text',
  IMAGES: 'images',
  WARMUP: 'warmup',
});

/** Provider priority used for eviction order (lowest is evicted first). */
export const CACHE_PRIORITIES = Object.freeze({
  SPECULATIVE: 1,
  NORMAL: 2,
  HOT: 3,
});

const CATEGORY_ORDER = Object.freeze([
  CACHE_CATEGORIES.MENU,
  CACHE_CATEGORIES.APPEARANCE,
  CACHE_CATEGORIES.TEXT,
  CACHE_CATEGORIES.IMAGES,
  CACHE_CATEGORIES.WARMUP,
]);

const DEFAULT_CATEGORY_BUDGETS = Object.freeze({
  [CACHE_CATEGORIES.MENU]: BCO_LIMITS.CACHE_MENU_BUDGET_BYTES,
  [CACHE_CATEGORIES.APPEARANCE]: BCO_LIMITS.CACHE_APPEARANCE_BUDGET_BYTES,
  [CACHE_CATEGORIES.TEXT]: BCO_LIMITS.CACHE_TEXT_BUDGET_BYTES,
  [CACHE_CATEGORIES.IMAGES]: BCO_LIMITS.CACHE_IMAGE_BUDGET_BYTES,
  [CACHE_CATEGORIES.WARMUP]: BCO_LIMITS.CACHE_WARMUP_BUDGET_BYTES,
});

const VALID_CATEGORIES = new Set(CATEGORY_ORDER);

/**
 * Normalise a byte/count estimate to a non-negative finite integer.
 *
 * @param {unknown} value
 * @returns {number}
 */
function normalizeBytes(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/**
 * Normalise a non-negative count.
 *
 * @param {unknown} value
 * @returns {number}
 */
function normalizeCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/**
 * Read the optional non-standard `performance.memory` values. Returns null when
 * the API is missing, throws or reports non-finite values. Never uses these
 * values for control flow.
 *
 * @param {any} win
 * @returns {{ source: string, usedJSHeapSize: number, totalJSHeapSize: number, jsHeapSizeLimit: number } | null}
 */
export function readBrowserMemory(win) {
  try {
    const target = win || (typeof globalThis !== 'undefined' ? globalThis.window : null);
    if (!target || !target.performance) return null;
    const memory = target.performance.memory;
    if (!memory || typeof memory !== 'object') return null;
    const { usedJSHeapSize, totalJSHeapSize, jsHeapSizeLimit } = memory;
    if (
      !Number.isFinite(usedJSHeapSize) ||
      !Number.isFinite(totalJSHeapSize) ||
      !Number.isFinite(jsHeapSizeLimit)
    ) {
      return null;
    }
    return {
      source: 'performance.memory',
      usedJSHeapSize,
      totalJSHeapSize,
      jsHeapSizeLimit,
    };
  } catch {
    return null;
  }
}

/**
 * Create one cache-budget manager.
 *
 * @param {{
 *   budgetBytes?: number,
 *   categoryBudgets?: Partial<Record<string, number>>,
 *   evictTargetRatio?: number,
 *   win?: any,
 *   now?: () => number,
 * }} [options]
 */
export function createCacheManager({
  budgetBytes = BCO_LIMITS.CACHE_BUDGET_BYTES,
  categoryBudgets = DEFAULT_CATEGORY_BUDGETS,
  evictTargetRatio = BCO_LIMITS.CACHE_EVICT_TARGET_RATIO,
  win = null,
  now = () => Date.now(),
} = {}) {
  const clock = typeof now === 'function' ? now : () => Date.now();
  const totalBudget = normalizeBytes(budgetBytes) || BCO_LIMITS.CACHE_BUDGET_BYTES;
  const targetRatio =
    typeof evictTargetRatio === 'number' && Number.isFinite(evictTargetRatio)
      ? Math.min(1, Math.max(0, evictTargetRatio))
      : BCO_LIMITS.CACHE_EVICT_TARGET_RATIO;

  /** @type {Record<string, number>} */
  const budgets = {};
  for (const category of CATEGORY_ORDER) {
    let value = DEFAULT_CATEGORY_BUDGETS[category];
    if (categoryBudgets && typeof categoryBudgets === 'object') {
      const custom = categoryBudgets[category];
      if (typeof custom === 'number' && Number.isFinite(custom) && custom >= 0) {
        value = Math.floor(custom);
      }
    }
    budgets[category] = value;
  }

  /**
   * @typedef {{
   *   id: string,
   *   category: string,
   *   priority: number,
   *   scope: 'session' | 'room',
   *   getStats: (() => object) | null,
   *   trimTo: ((targetBytes: number) => void) | null,
   *   clear: () => void,
   *   bytes: number,
   *   entries: number,
   *   lastUsed: number,
   *   clearedCount: number,
   *   active: boolean,
   * }} Provider
   */
  /** @type {Provider[]} */
  const providers = [];
  let totalBytes = 0;
  let pressureEvents = 0;
  let evictions = 0;
  let roomClears = 0;
  let disposed = false;
  let enforcing = false;

  /**
   * @param {Provider} provider
   * @returns {object | null}
   */
  function readProviderStats(provider) {
    if (!provider.getStats) return null;
    try {
      const value = provider.getStats();
      return value && typeof value === 'object' ? value : null;
    } catch {
      return null;
    }
  }

  /**
   * Clear one provider immediately. Zeroes its accounting before calling the
   * provider so a provider that reports inside `clear()` cannot double-count.
   *
   * @param {Provider} provider
   */
  function clearProvider(provider) {
    const previousBytes = provider.bytes;
    provider.bytes = 0;
    provider.entries = 0;
    totalBytes -= previousBytes;
    if (totalBytes < 0) totalBytes = 0;
    provider.clearedCount += 1;
    try {
      provider.clear();
    } catch {
      // A throwing provider is still treated as cleared.
    }
  }

  /**
   * Trim one provider toward `need` bytes. Returns true when the provider
   * reduced its reported bytes; otherwise the caller clears it.
   *
   * @param {Provider} provider
   * @param {number} need
   * @returns {boolean}
   */
  function trimProvider(provider, need) {
    if (!provider.trimTo) return false;
    const bytesBefore = provider.bytes;
    const target = Math.max(0, bytesBefore - Math.max(0, need));
    let callFailed = false;
    try {
      provider.trimTo(target);
    } catch {
      callFailed = true;
    }
    const stats = readProviderStats(provider);
    let newBytes = null;
    if (stats && typeof stats.bytes === 'number' && Number.isFinite(stats.bytes)) {
      newBytes = normalizeBytes(stats.bytes);
    } else if (!callFailed) {
      // The provider did not expose stats; trust the requested trim target.
      newBytes = target;
    }
    if (newBytes === null || newBytes >= bytesBefore) return false;

    // `trimTo` may have called `report()` itself; reconcile against the
    // provider's current stored bytes so totals stay exact.
    totalBytes += newBytes - provider.bytes;
    provider.bytes = newBytes;
    if (stats && typeof stats.entries === 'number' && Number.isFinite(stats.entries)) {
      provider.entries = normalizeCount(stats.entries);
    }
    return true;
  }

  /**
   * Evict providers until the total is at or below the pressure target.
   * Order: lowest priority first, then least recently reported, then largest.
   *
   * @returns {{ evictedBytes: number, evictedCaches: number }}
   */
  function enforce() {
    if (disposed || enforcing) return { evictedBytes: 0, evictedCaches: 0 };
    if (totalBytes <= totalBudget) return { evictedBytes: 0, evictedCaches: 0 };

    enforcing = true;
    let evictedBytes = 0;
    let evictedCaches = 0;
    try {
      const targetBudget = Math.max(0, Math.floor(totalBudget * targetRatio));
      const maxIterations = providers.length * 2 + 4;
      for (let i = 0; i < maxIterations && totalBytes > targetBudget; i++) {
        /** @type {Provider | null} */
        let candidate = null;
        for (const provider of providers) {
          if (!provider.active || provider.bytes <= 0) continue;
          if (
            candidate === null ||
            provider.priority < candidate.priority ||
            (provider.priority === candidate.priority &&
              (provider.lastUsed < candidate.lastUsed ||
                (provider.lastUsed === candidate.lastUsed && provider.bytes > candidate.bytes)))
          ) {
            candidate = provider;
          }
        }
        if (candidate === null) break;

        const before = totalBytes;
        const need = totalBytes - targetBudget;
        let reduced = false;
        if (candidate.trimTo) reduced = trimProvider(candidate, need);
        if (!reduced) clearProvider(candidate);
        if (totalBytes >= before) {
          // Defensive: a provider that claimed a trim without changing bytes
          // is cleared so eviction always makes progress.
          clearProvider(candidate);
        }
        const removedBytes = Math.max(0, before - totalBytes);
        evictedBytes += removedBytes;
        evictedCaches += 1;
        evictions += 1;
        if (removedBytes > 0 || evictedCaches === 1) {
          // One pressure event per enforce call that actually evicted.
          if (i === 0) pressureEvents += 1;
        }
      }
    } finally {
      enforcing = false;
    }
    return { evictedBytes, evictedCaches };
  }

  /**
   * Register a cache provider.
   *
   * @param {{
   *   id: string,
   *   category: string,
   *   priority?: number,
   *   scope?: 'session' | 'room',
   *   getStats?: () => object,
   *   trimTo?: (targetBytes: number) => void,
   *   clear: () => void,
   * }} definition
   * @returns {{ id: string, report: (bytes: number, entries?: number) => void, unregister: () => void } | null}
   */
  function register(definition) {
    if (disposed) return null;
    if (!definition || typeof definition !== 'object') return null;
    const id = definition.id;
    if (typeof id !== 'string' || id.length === 0) return null;
    if (typeof definition.category !== 'string' || !VALID_CATEGORIES.has(definition.category)) return null;
    if (typeof definition.clear !== 'function') return null;
    if (providers.some((provider) => provider.active && provider.id === id)) return null;

    let priority = CACHE_PRIORITIES.NORMAL;
    if (typeof definition.priority === 'number' && Number.isFinite(definition.priority)) {
      priority = Math.min(
        CACHE_PRIORITIES.HOT,
        Math.max(CACHE_PRIORITIES.SPECULATIVE, Math.trunc(definition.priority)),
      );
    }
    const scope = definition.scope === 'room' ? 'room' : 'session';

    /** @type {Provider} */
    const provider = {
      id,
      category: definition.category,
      priority,
      scope,
      getStats: typeof definition.getStats === 'function' ? definition.getStats : null,
      trimTo: typeof definition.trimTo === 'function' ? definition.trimTo : null,
      clear: definition.clear,
      bytes: 0,
      entries: 0,
      lastUsed: clock(),
      clearedCount: 0,
      active: true,
    };
    const seeded = readProviderStats(provider);
    if (seeded) {
      if (typeof seeded.bytes === 'number') provider.bytes = normalizeBytes(seeded.bytes);
      if (typeof seeded.entries === 'number') provider.entries = normalizeCount(seeded.entries);
    }
    providers.push(provider);
    totalBytes += provider.bytes;
    if (totalBytes > totalBudget) enforce();

    const handle = {
      id,
      report(bytes, entries) {
        if (!provider.active || disposed) return;
        const nextBytes = normalizeBytes(bytes);
        totalBytes += nextBytes - provider.bytes;
        if (totalBytes < 0) totalBytes = 0;
        provider.bytes = nextBytes;
        if (entries !== undefined) provider.entries = normalizeCount(entries);
        provider.lastUsed = clock();
        if (totalBytes > totalBudget) enforce();
      },
      unregister() {
        if (!provider.active) return;
        provider.active = false;
        const removedBytes = provider.bytes;
        provider.bytes = 0;
        provider.entries = 0;
        const index = providers.indexOf(provider);
        if (index >= 0) {
          totalBytes -= removedBytes;
          providers.splice(index, 1);
        }
        if (totalBytes < 0) totalBytes = 0;
      },
    };
    return handle;
  }

  /**
   * Clear every provider in one category.
   *
   * @param {string} category
   */
  function clearCategory(category) {
    if (disposed || !VALID_CATEGORIES.has(category)) return;
    for (const provider of providers) {
      if (provider.active && provider.category === category) clearProvider(provider);
    }
  }

  /** Clear every room-scoped provider (called on confirmed room leave). */
  function clearRoomScoped() {
    if (disposed) return;
    let cleared = 0;
    for (const provider of providers) {
      if (!provider.active || provider.scope !== 'room') continue;
      // Skip providers that are already empty; a second leave must not churn.
      if (provider.bytes === 0 && provider.entries === 0) continue;
      clearProvider(provider);
      cleared += 1;
    }
    if (cleared > 0) roomClears += 1;
  }

  /** Clear every registered provider. */
  function clearAll() {
    if (disposed) return;
    for (const provider of providers) {
      if (provider.active) clearProvider(provider);
    }
  }

  /**
   * Return a read-only snapshot for diagnostics and tests.
   */
  function snapshot() {
    const categories = CATEGORY_ORDER.map((category) => {
      const caches = [];
      let bytes = 0;
      for (const provider of providers) {
        if (!provider.active || provider.category !== category) continue;
        const stats = readProviderStats(provider);
        bytes += provider.bytes;
        caches.push({
          id: provider.id,
          category: provider.category,
          priority: provider.priority,
          scope: provider.scope,
          bytes: provider.bytes,
          entries: provider.entries,
          hits: stats && Number.isFinite(stats.hits) ? stats.hits : 0,
          misses: stats && Number.isFinite(stats.misses) ? stats.misses : 0,
          evictions: stats && Number.isFinite(stats.evictions) ? stats.evictions : 0,
          lastUsed: provider.lastUsed,
          cleared: provider.clearedCount,
        });
      }
      return {
        id: category,
        budgetBytes: budgets[category],
        bytes,
        caches,
      };
    });
    return {
      budgetBytes: totalBudget,
      totalBytes: categories.reduce((sum, category) => sum + category.bytes, 0),
      pressureEvents,
      evictions,
      roomClears,
      categories,
      browserMemory: readBrowserMemory(win),
    };
  }

  /** Dispose the manager: clear providers, detach them and reset state. Idempotent. */
  function dispose() {
    if (disposed) return;
    clearAll();
    for (const provider of providers) {
      provider.active = false;
    }
    providers.length = 0;
    totalBytes = 0;
    disposed = true;
  }

  return {
    register,
    enforce,
    clearCategory,
    clearRoomScoped,
    clearAll,
    snapshot,
    getBytes: () => totalBytes,
    getBudgetBytes: () => totalBudget,
    size: () => providers.length,
    dispose,
  };
}
