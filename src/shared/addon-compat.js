/**
 * Addon hook compatibility gate (v1.5).
 *
 * BCO hooks can run through the official Mod SDK v1.2.0. The SDK orders hooks
 * by priority (higher priority wraps lower priority) and keeps registration
 * order for equal priorities. A BCO hook that skips `next(args)` also skips
 * every hook that is inner to it (lower priority, or equal priority registered
 * after BCO). That is safe only while no other addon hooked the target.
 *
 * The official SDK (v1.2.0) exposes `window.bcModSdk.getPatchingInfo()`, which
 * returns a Map keyed by hooked target name with:
 * - `hookedByMods`: names of mods that registered a hook on the function;
 * - `patchedByMods`: names of mods that applied SDK source patches.
 *
 * This gate reads that metadata lazily (at most once per `refreshMs` using the
 * injected clock, only when a BCO fast path asks). If the SDK metadata is
 * missing, malformed or throws, the gate is conservative and reports every
 * target as not exclusive, so BCO delegates to the normal hook chain. It never
 * registers hooks, never patches functions, never writes to the SDK and never
 * creates timers, listeners or DOM work.
 */
import { BCO_LIMITS, BCO_NAME } from './constants.js';

/** Mod name BCO registers with the Mod SDK. */
export const ADDON_COMPAT_SELF_NAME = BCO_NAME;

/**
 * Shared fast-path gate used by every BCO controller that can skip `next(args)`.
 *
 * - Missing compat service (`null`/`undefined`, standalone unit tests): true,
 *   keeping the historical fast path for direct controller tests. Production
 *   always wires `ctx.compat` from `createAddonCompatGate`.
 * - Present but malformed service or a throwing check: false (delegate).
 * - Otherwise the result of `compat.isTargetExclusive(target) === true`.
 *
 * @param {any} compat
 * @param {string} target
 * @returns {boolean}
 */
export function targetIsExclusive(compat, target) {
  if (compat === null || compat === undefined) return true;
  try {
    if (typeof compat.isTargetExclusive !== 'function') return false;
    return compat.isTargetExclusive(target) === true;
  } catch {
    return false;
  }
}

/**
 * Normalise the lazy refresh interval.
 *
 * @param {unknown} value
 * @returns {number}
 */
function normalizeRefreshMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return BCO_LIMITS.ADDON_COMPAT_REFRESH_MS;
}

/**
 * Read the injected clock as a finite number, or null when unavailable.
 *
 * @param {() => number} clock
 * @returns {number | null}
 */
function readClock(clock) {
  try {
    const value = Number(clock());
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Create one addon compatibility gate.
 *
 * @param {{
 *   win?: any,
 *   now?: () => number,
 *   refreshMs?: number,
 *   selfName?: string,
 * }} [options]
 * @returns {{
 *   isTargetExclusive: (target: unknown) => boolean,
 *   hasExternalHooks: (target: unknown) => boolean,
 *   refresh: () => void,
 *   snapshot: () => { available: boolean, checkedAt: number | null, externalTargets: string[] },
 *   dispose: () => void,
 * }}
 */
export function createAddonCompatGate({
  win = null,
  now = () => Date.now(),
  refreshMs = BCO_LIMITS.ADDON_COMPAT_REFRESH_MS,
  selfName = ADDON_COMPAT_SELF_NAME,
} = {}) {
  const interval = normalizeRefreshMs(refreshMs);
  const self = typeof selfName === 'string' && selfName.length > 0 ? selfName : ADDON_COMPAT_SELF_NAME;
  const clock = typeof now === 'function' ? now : () => Date.now();
  /** Targets that have at least one external hook or SDK patch. */
  const externalTargets = new Set();
  let available = false;
  let lastCheckedAt = null;
  let disposed = false;

  /**
   * Read the SDK patching metadata. Returns null when unavailable.
   *
   * @returns {Map<unknown, unknown> | { forEach: Function } | null}
   */
  function readPatchingInfo() {
    try {
      if (!win) return null;
      const sdk = win.bcModSdk;
      if (!sdk || typeof sdk !== 'object' || typeof sdk.getPatchingInfo !== 'function') return null;
      const info = sdk.getPatchingInfo();
      return info && typeof info === 'object' ? info : null;
    } catch {
      return null;
    }
  }

  /**
   * Collect `[key, entry]` pairs from a Map-like SDK result. Returns null when
   * the value is not iterable as a Map or when iteration throws.
   *
   * @param {any} info
   * @returns {[unknown, unknown][] | null}
   */
  function collectEntries(info) {
    /** @type {[unknown, unknown][]} */
    const entries = [];
    try {
      if (typeof info.forEach === 'function') {
        info.forEach((entry, key) => {
          entries.push([key, entry]);
        });
        return entries;
      }
      if (typeof info[Symbol.iterator] === 'function') {
        for (const pair of info) {
          if (!Array.isArray(pair) || pair.length < 2) return null;
          entries.push([pair[0], pair[1]]);
        }
        return entries;
      }
    } catch {
      return null;
    }
    return null;
  }

  /**
   * True when a mod-name list has an entry that is not BCO. Malformed values
   * are treated as external so the fast path stays conservative.
   *
   * @param {unknown[]} names
   * @returns {boolean}
   */
  function hasExternalName(names) {
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      if (typeof name !== 'string' || name !== self) return true;
    }
    return false;
  }

  /**
   * Rebuild the cached external-hook map from the SDK metadata.
   *
   * @param {number | null} checkedAt
   */
  function readFromSdk(checkedAt) {
    externalTargets.clear();
    available = false;
    lastCheckedAt = checkedAt;
    const info = readPatchingInfo();
    if (info === null) return;
    const entries = collectEntries(info);
    if (entries === null) return;

    /** @type {Set<string>} */
    const nextExternal = new Set();
    for (let i = 0; i < entries.length; i++) {
      const key = entries[i][0];
      const entry = entries[i][1];
      let target = typeof key === 'string' && key.length > 0 ? key : null;
      if (target === null && entry && typeof entry === 'object' && typeof entry.name === 'string') {
        target = entry.name.length > 0 ? entry.name : null;
      }
      if (target === null) continue;
      if (!entry || typeof entry !== 'object') {
        nextExternal.add(target);
        continue;
      }
      const hooked = Array.isArray(entry.hookedByMods) ? entry.hookedByMods : null;
      const patched = Array.isArray(entry.patchedByMods) ? entry.patchedByMods : null;
      if (hooked === null || patched === null) {
        nextExternal.add(target);
        continue;
      }
      if (hasExternalName(hooked) || hasExternalName(patched)) {
        nextExternal.add(target);
      }
    }
    for (const target of nextExternal) externalTargets.add(target);
    available = true;
  }

  /** Refresh when the cached metadata is missing or older than refreshMs. */
  function ensureCurrent() {
    if (disposed) return;
    // Inline clock read: this runs on every fast-path call, so skip the helper
    // call and keep the same conservative throw/NaN handling.
    let current = null;
    try {
      const value = Number(clock());
      if (Number.isFinite(value)) current = value;
    } catch {
      current = null;
    }
    if (lastCheckedAt === null) {
      readFromSdk(current);
      return;
    }
    if (current === null || current < lastCheckedAt || current - lastCheckedAt >= interval) {
      readFromSdk(current);
    }
  }

  return {
    /**
     * True only when the SDK metadata is available and reports no external
     * hook or patch for this target. Unavailable or malformed metadata returns
     * false so BCO keeps the normal hook chain.
     *
     * @param {unknown} target
     * @returns {boolean}
     */
    isTargetExclusive(target) {
      if (disposed || typeof target !== 'string' || target.length === 0) return false;
      ensureCurrent();
      if (!available) return false;
      return !externalTargets.has(target);
    },

    /**
     * True when the target has external hooks or patches, or when that cannot
     * be ruled out (SDK metadata unavailable or gate disposed).
     *
     * @param {unknown} target
     * @returns {boolean}
     */
    hasExternalHooks(target) {
      if (typeof target !== 'string' || target.length === 0 || disposed) return true;
      ensureCurrent();
      if (!available) return true;
      return externalTargets.has(target);
    },

    /** Force an immediate metadata read (even inside the refresh interval). */
    refresh() {
      if (disposed) return;
      readFromSdk(readClock(clock));
    },

    /**
     * Detached diagnostics snapshot. Reads fresh metadata when due so the
     * snapshot reflects the current SDK state.
     *
     * @returns {{ available: boolean, checkedAt: number | null, externalTargets: string[] }}
     */
    snapshot() {
      if (disposed) {
        return { available: false, checkedAt: null, externalTargets: [] };
      }
      ensureCurrent();
      return {
        available,
        checkedAt: lastCheckedAt,
        externalTargets: Array.from(externalTargets).sort(),
      };
    },

    /** Release cached metadata. Later calls stay conservative. Idempotent. */
    dispose() {
      if (disposed) return;
      disposed = true;
      externalTargets.clear();
      available = false;
      lastCheckedAt = null;
    },
  };
}
