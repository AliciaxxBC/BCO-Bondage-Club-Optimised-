/**
 * Accelerated simulated long-session stress test for the BCO memory module.
 *
 * IMPORTANT: this is a JSDOM-free simulation running in milliseconds. It
 * models repeated room entry/leave, chat sends, Online-* character churn,
 * pure memo-cache growth and separator/collapse UI churn over hundreds of
 * synthetic "room cycles". It is NOT a real-time 15 minute / 30 minute / 1 h /
 * 3 h / 6 h session and does not measure live game heap, GPU or DOM layout.
 * BCO-wide built-userscript long-session measurements live in the benchmark /
 * integration suites owned by the verification specialist.
 */
import { describe, it, expect } from 'vitest';

import { BCO_LIMITS } from '../../src/shared/constants.js';
import { createMemoryModule } from '../../src/optimisations/memory/index.js';

function makeMemoCaches() {
  const make = () => ({
    size: 0,
    clears: 0,
    clearCache() {
      this.size = 0;
      this.clears += 1;
    },
  });
  return {
    DrawingGetTextSize: make(),
    RectFitIntoRect: make(),
    ExtendedItemRequirementCheckMessageMemo: make(),
  };
}

function createSimWindow() {
  const memo = makeMemoCaches();
  const win = {
    ChatRoomLastMessage: [''],
    ChatRoomLastMessageIndex: 0,
    ChatRoomTargetMemberNumber: -1,
    ChatRoomData: null,
    Character: [],
    ChatRoomSep: { ActiveElem: null },
    ...memo,
    // Track any listener/timer registrations a memory module might add.
    registration: { listeners: 0, intervals: 0, timeouts: 0 },
    addEventListener() {
      win.registration.listeners += 1;
    },
    removeEventListener() {},
    setInterval() {
      win.registration.intervals += 1;
      return 1;
    },
    clearInterval() {},
    setTimeout() {
      win.registration.timeouts += 1;
      return 1;
    },
    clearTimeout() {},
    CharacterDeleteAllOnline() {
      const before = win.Character.length;
      win.Character = win.Character.filter(
        (character) => !(character.AccountName && character.AccountName.startsWith('Online-')),
      );
      return before - win.Character.length;
    },
  };
  return win;
}

function createSessionHarness(win) {
  const hooks = {};
  const counters = new Map();
  const errors = [];
  const disposeCallbacks = [];

  const ctx = {
    win,
    api: {},
    hook(target, priority, callback) {
      hooks[target] = { priority, callback };
      return true;
    },
    onDispose(fn) {
      disposeCallbacks.push(fn);
    },
    diagnostics: {
      info() {},
      warn() {},
      error(message, error) {
        errors.push({ message, error });
      },
      counter(name, delta = 1) {
        counters.set(name, (counters.get(name) || 0) + delta);
      },
      note() {},
      event() {},
    },
    now: () => Date.now(),
  };

  return { ctx, hooks, counters, errors, disposeCallbacks };
}

/**
 * Mirrors R135 PropertyAutoPunishDetectSpeech: returns false when no new chat
 * message arrived (length === saved length), otherwise checks the newest one.
 */
function detectSpeech(win, savedLen, pattern) {
  if (!win.ChatRoomLastMessage || win.ChatRoomLastMessage.length === savedLen) return false;
  return pattern.test(win.ChatRoomLastMessage[win.ChatRoomLastMessage.length - 1]);
}

describe('simulated long-session memory stability (accelerated simulation, not real-time)', () => {
  it('keeps resources bounded and history game-owned across 300 room cycles', () => {
    const win = createSimWindow();
    const { ctx, hooks, counters, errors, disposeCallbacks } = createSessionHarness(win);
    const module = createMemoryModule();
    const hasGc = typeof global.gc === 'function';
    if (hasGc) global.gc();
    const heapBefore = hasGc ? process.memoryUsage().heapUsed : 0;

    module.init(ctx);
    expect(Object.keys(hooks)).toEqual(['ChatRoomLeave']);
    expect(hooks.ChatRoomLeave.priority).toBe(-100);
    expect(disposeCallbacks).toHaveLength(0);
    expect(win.registration).toEqual({ listeners: 0, intervals: 0, timeouts: 0 });

    const CYCLES = 300;
    let totalSent = 0;
    let normalReleases = 0;
    let onlineInCache = 0;
    let expectedClears = 0;
    const listRef = win.ChatRoomLastMessage;
    let savedSpeechLen = win.ChatRoomLastMessage.length;
    let triggerChecks = 0;

    for (let cycle = 0; cycle < CYCLES; cycle++) {
      // ── Enter a new room: the game caches Online-* characters and fills
      // pure computation memo caches while the room is active. ─────────────
      win.ChatRoomData = { Name: `SimRoom-${cycle}` };
      const onlineCount = 1 + (cycle % 12);
      for (let i = 0; i < onlineCount; i++) {
        win.Character.push({ AccountName: `Online-${cycle}-${i}`, MemberNumber: 1000 + i });
      }
      onlineInCache += onlineCount;
      win.Character.push({ AccountName: `Fixed-${cycle % 3}`, MemberNumber: 0 });
      win.DrawingGetTextSize.size += 20 + (cycle % 37);
      win.RectFitIntoRect.size += 10 + (cycle % 19);
      win.ExtendedItemRequirementCheckMessageMemo.size += 5 + (cycle % 11);

      // Unrelated separator/collapse UI churn in the room: the memory module
      // must not register hooks, listeners or timers for it.
      const sep = { expanded: true };
      win.ChatRoomSep.ActiveElem = sep;
      for (let toggle = 0; toggle < 4; toggle++) sep.expanded = !sep.expanded;
      win.ChatRoomSep.ActiveElem = null;

      // ── Chat sends: game history grows and auto-punish speech checks work. ─
      const sends = 1 + (cycle % 5);
      for (let s = 0; s < sends; s++) {
        const text = `cycle-${cycle}-msg-${s}${s === sends - 1 && cycle % 7 === 0 ? ' trigger' : ''}`;
        win.ChatRoomLastMessage.push(text);
        win.ChatRoomLastMessageIndex = win.ChatRoomLastMessage.length;
        totalSent += 1;
        expect(win.ChatRoomLastMessage.length).toBe(totalSent + 1);
        const shouldTrigger = s === sends - 1 && cycle % 7 === 0;
        expect(detectSpeech(win, savedSpeechLen, /trigger/)).toBe(shouldTrigger);
        savedSpeechLen = win.ChatRoomLastMessage.length;
        if (shouldTrigger) triggerChecks += 1;
        // R135 auto-punish items reset their saved length after checking it.
        savedSpeechLen = win.ChatRoomLastMessage.length;
      }

      // ── Leave the room: every 25th exit is a hard exit (base clears
      // characters itself); BCO clears caches on both paths, keeps Online-*
      // entries while the cached count is within the limit, and releases them
      // only when the cache exceeds it. History is never touched. ─────────────
      const hardExit = cycle % 25 === 24;
      const baseLeave = (args) => {
        win.ChatRoomData = null;
        if (args && args[0] === true) win.CharacterDeleteAllOnline();
        return 'left';
      };
      const result = hooks.ChatRoomLeave.callback([hardExit ? true : undefined], (args) => baseLeave(args));
      expect(result).toBe('left');
      if (hardExit) {
        onlineInCache = 0;
      } else if (onlineInCache > BCO_LIMITS.ONLINE_CHARACTER_CACHE_LIMIT) {
        normalReleases += onlineInCache;
        onlineInCache = 0;
      }
      expectedClears += 3;

      const onlineRemaining = win.Character.filter((character) =>
        character.AccountName.startsWith('Online-'),
      ).length;
      expect(onlineRemaining).toBe(onlineInCache);
      expect(onlineRemaining).toBeLessThanOrEqual(BCO_LIMITS.ONLINE_CHARACTER_CACHE_LIMIT);
      expect(win.DrawingGetTextSize.size).toBe(0);
      expect(win.RectFitIntoRect.size).toBe(0);
      expect(win.ExtendedItemRequirementCheckMessageMemo.size).toBe(0);
      expect(win.ChatRoomLastMessage).toBe(listRef);
      expect(win.ChatRoomLastMessage.length).toBe(totalSent + 1);
      expect(win.ChatRoomLastMessageIndex).toBe(totalSent + 1);
    }

    // ── Long-session invariants ───────────────────────────────────────────────
    expect(CYCLES).toBe(300);
    expect(triggerChecks).toBeGreaterThan(10);
    expect(totalSent).toBeGreaterThan(800);
    expect(win.ChatRoomLastMessage.length).toBe(totalSent + 1);
    expect(win.ChatRoomLastMessage[1]).toBe('cycle-0-msg-0 trigger');
    expect(win.ChatRoomLastMessage[win.ChatRoomLastMessage.length - 1]).toBe(
      `cycle-${CYCLES - 1}-msg-${(CYCLES - 1) % 5}`,
    );
    expect(normalReleases).toBeGreaterThan(0);
    expect(counters.get('memory.onlineCharactersReleased')).toBe(normalReleases);
    expect(counters.get('memory.memoCachesCleared')).toBe(expectedClears);
    expect(errors).toHaveLength(0);

    // Stable hook/listener/timer counts: one hook, no listeners, no timers.
    expect(Object.keys(hooks)).toEqual(['ChatRoomLeave']);
    expect(disposeCallbacks).toHaveLength(0);
    expect(win.registration).toEqual({ listeners: 0, intervals: 0, timeouts: 0 });

    // Old entries beyond 200 are still reachable through game recall order.
    const oldIndex = win.ChatRoomLastMessage.indexOf('cycle-0-msg-0 trigger');
    expect(oldIndex).toBe(1);
    expect(win.ChatRoomLastMessage.indexOf('cycle-100-msg-0')).toBeGreaterThan(200);

    // Dispose clears the pure memo caches once more and never throws.
    expect(() => module.dispose()).not.toThrow();
    expect(win.DrawingGetTextSize.clears).toBe(CYCLES + 1);
    expect(win.RectFitIntoRect.clears).toBe(CYCLES + 1);
    expect(win.ExtendedItemRequirementCheckMessageMemo.clears).toBe(CYCLES + 1);
    expect(counters.get('memory.memoCachesCleared')).toBe(expectedClears + 3);
    expect(errors).toHaveLength(0);
    expect(win.registration).toEqual({ listeners: 0, intervals: 0, timeouts: 0 });

    // Optional rough heap check when the test runner is started with
    // --expose-gc. It is only a coarse leak smoke check for this simulation;
    // it is not a live game memory measurement.
    if (hasGc) {
      global.gc();
      const heapDeltaMB = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);
      expect(heapDeltaMB).toBeLessThan(64);
    }
  }, 20000);
});
