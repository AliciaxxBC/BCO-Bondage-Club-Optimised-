import { BCO_LIMITS } from '../shared/constants.js';

/**
 * Small, bounded diagnostics store shared by all BCO modules.
 *
 * Console output is deliberately quiet: one concise line per real incident.
 * Per-message work only touches bounded counters. Nothing here polls or logs
 * on a timer.
 *
 * @param {{
 *   logger?: Pick<Console, 'info' | 'warn' | 'error'>,
 *   now?: () => number,
 *   maxEvents?: number,
 *   maxKeys?: number,
 * }} [options]
 */
export function createDiagnostics({
  logger = console,
  now = Date.now,
  maxEvents = BCO_LIMITS.DIAGNOSTIC_EVENTS,
  maxKeys = BCO_LIMITS.DIAGNOSTIC_KEYS,
} = {}) {
  /** @type {Map<string, number>} */
  const counters = new Map();
  /** @type {Map<string, unknown>} */
  const state = new Map();
  /** @type {{ time: number, level: string, message: string }[]} */
  const events = [];
  const eventLimit = Math.max(1, Number.isFinite(maxEvents) ? Math.floor(maxEvents) : BCO_LIMITS.DIAGNOSTIC_EVENTS);
  const keyLimit = Math.max(1, Number.isFinite(maxKeys) ? Math.floor(maxKeys) : BCO_LIMITS.DIAGNOSTIC_KEYS);
  const prefix = '[BCO] ';

  const log = (method, ...args) => {
    try {
      const fn = logger && logger[method];
      if (typeof fn === 'function') fn.call(logger, ...args);
    } catch {
      // Logging must never break the game or a BCO module.
    }
  };

  const readNow = () => {
    try {
      const value = Number(now());
      return Number.isFinite(value) ? value : 0;
    } catch {
      return 0;
    }
  };

  const pushEvent = (level, message) => {
    events.push({ time: readNow(), level, message: String(message) });
    if (events.length > eventLimit) {
      events.splice(0, events.length - eventLimit);
    }
  };

  const keyFor = (map, name) => {
    const key = String(name);
    if (map.has(key)) return key;
    if (map.size >= keyLimit) return null;
    return key;
  };

  return {
    /** @param {string} message */
    info(message) {
      log('info', prefix + String(message));
    },

    /** @param {string} message */
    warn(message) {
      const text = String(message);
      log('warn', prefix + text);
      pushEvent('warn', text);
    },

    /**
     * @param {string} message
     * @param {unknown} [error]
     */
    error(message, error) {
      const text = String(message);
      if (error === undefined) log('error', prefix + text);
      else log('error', prefix + text, error);
      pushEvent('error', text);
    },

    /** @param {string} message */
    event(message) {
      pushEvent('event', String(message));
    },

    /**
     * @param {string} name
     * @param {number} [delta]
     */
    counter(name, delta = 1) {
      const key = keyFor(counters, name);
      if (key === null) return;
      const step = Number.isFinite(delta) ? delta : 1;
      counters.set(key, (counters.get(key) || 0) + step);
    },

    /**
     * @param {string} name
     * @param {unknown} value
     */
    note(name, value) {
      const key = keyFor(state, name);
      if (key === null) return;
      state.set(key, value);
    },

    /**
     * Return a detached copy of all diagnostics data.
     *
     * @returns {{ counters: Record<string, number>, state: Record<string, unknown>, events: { time: number, level: string, message: string }[] }}
     */
    snapshot() {
      /** @type {Record<string, unknown>} */
      const stateCopy = {};
      for (const [key, value] of state) {
        stateCopy[key] = cloneValue(value);
      }
      return {
        counters: Object.fromEntries(counters),
        state: stateCopy,
        events: events.map((entry) => ({ ...entry })),
      };
    },
  };
}

/**
 * Clone JSON-like diagnostic values so callers cannot mutate internal state.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
function cloneValue(value) {
  if (value === null || typeof value !== 'object') return value;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return String(value);
  }
}
