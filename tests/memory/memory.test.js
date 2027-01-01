import { afterEach, describe, it, expect, vi } from 'vitest';

import { BCO_LIMITS } from '../../src/shared/constants.js';
import { createMemoryModule, memoryModules } from '../../src/optimisations/memory/index.js';
import { releaseOnlineCharacters, ROOM_CLEANUP_PRIORITY } from '../../src/optimisations/memory/room-cleanup.js';
import { collectResourceStats } from '../../src/optimisations/memory/resource-report.js';
import { clearGameMemoCaches, GAME_MEMO_CACHE_NAMES } from '../../src/optimisations/memory/memo-caches.js';

afterEach(() => {
  // The resolver also checks global lexical/window bindings; never leak test caches.
  for (const name of GAME_MEMO_CACHE_NAMES) {
    try {
      delete globalThis[name];
    } catch {
      // Ignore cleanup problems.
    }
  }
});

/**
 * Minimal fake module context, matching docs/INTEGRATION-CONTRACT.md.
 */
function createFakeCtx(win, options = {}) {
  const hooks = {};
  const counters = [];
  const notes = [];
  const events = [];
  const errors = [];

  const ctx = {
    win,
    api: {},
    hook(target, priority, callback) {
      if (options.missing && options.missing.includes(target)) return false;
      if (options.throwOn && options.throwOn.includes(target)) throw new Error(`hook registration failed: ${target}`);
      hooks[target] = { priority, callback };
      return true;
    },
    onDispose() {},
    diagnostics: {
      info() {},
      warn() {},
      error(message, error) {
        errors.push({ message, error });
      },
      counter(name, delta = 1) {
        counters.push({ name, delta });
      },
      note(name, value) {
        notes.push({ name, value });
      },
      event(message) {
        events.push(message);
      },
    },
    now: () => 0,
  };

  return { ctx, hooks, counters, notes, events, errors };
}

/** Invoke a captured hook callback the same way the ModSDK does. */
function invokeHook(callback, baseFn, args = [], thisArg = undefined) {
  const next = (nextArgs) => baseFn.apply(thisArg, nextArgs);
  return callback.call(thisArg, args, next);
}

function counterTotal(counters, name) {
  return counters.filter((entry) => entry.name === name).reduce((sum, entry) => sum + entry.delta, 0);
}

/**
 * Models R135 `ChatRoomScrollHistory` + `ElementValue("InputChat", value)`.
 * `ElementValue` with a null/undefined value returns the current input value
 * without changing the input, which is what PageDown past the end does.
 */
function createRecallHarness(win) {
  let inputValue = '';
  function scrollHistory(up) {
    if (up && win.ChatRoomLastMessageIndex > 0) {
      win.ChatRoomLastMessageIndex--;
    } else if (!up && win.ChatRoomLastMessageIndex < win.ChatRoomLastMessage.length) {
      win.ChatRoomLastMessageIndex++;
    }
    const value = win.ChatRoomLastMessage[win.ChatRoomLastMessageIndex];
    if (value != null) inputValue = value;
    return inputValue;
  }
  return {
    scrollHistory,
    get value() {
      return inputValue;
    },
  };
}

function makeMemoCaches() {
  return {
    DrawingGetTextSize: { clearCache: vi.fn() },
    RectFitIntoRect: { clearCache: vi.fn() },
    ExtendedItemRequirementCheckMessageMemo: { clearCache: vi.fn() },
  };
}

describe('memory module', () => {
  it('exports one module with id "memory"', () => {
    expect(Array.isArray(memoryModules)).toBe(true);
    expect(memoryModules).toHaveLength(1);
    expect(memoryModules[0].id).toBe('memory');
    expect(typeof memoryModules[0].init).toBe('function');
    expect(typeof memoryModules[0].getStats).toBe('function');
    expect(typeof memoryModules[0].dispose).toBe('function');
  });
});

describe('room character cleanup', () => {
  function makeRoomWin() {
    const win = {
      ChatRoomData: { Name: 'Main Hall' },
      Character: [
        { AccountName: 'Online-101', MemberNumber: 101 },
        { AccountName: 'Online-102', MemberNumber: 102 },
        { AccountName: 'Maid', MemberNumber: -1 },
        { AccountName: 'Alicia', MemberNumber: 1 },
      ],
      CharacterDeleteAllOnline: vi.fn(() => {
        win.Character = win.Character.filter((character) => !character.AccountName.startsWith('Online-'));
      }),
    };
    const baseLeave = () => {
      win.ChatRoomData = null;
      return 'left';
    };
    return { win, baseLeave };
  }

  it('keeps Online-* character entries cached after a normal room leave within the limit', () => {
    const { win, baseLeave } = makeRoomWin();
    const { ctx, hooks, counters, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    expect(hooks.ChatRoomLeave.priority).toBe(ROOM_CLEANUP_PRIORITY);
    expect(invokeHook(hooks.ChatRoomLeave.callback, baseLeave, [])).toBe('left');

    expect(win.CharacterDeleteAllOnline).not.toHaveBeenCalled();
    expect(win.Character.map((character) => character.AccountName)).toEqual([
      'Online-101',
      'Online-102',
      'Maid',
      'Alicia',
    ]);
    expect(counters).toHaveLength(0);
    expect(errors).toHaveLength(0);
  });

  it('releases Online-* character entries when the cache exceeds the limit', () => {
    const { win, baseLeave } = makeRoomWin();
    for (let i = 0; i < BCO_LIMITS.ONLINE_CHARACTER_CACHE_LIMIT; i++) {
      win.Character.push({ AccountName: `Online-extra-${i}`, MemberNumber: 300 + i });
    }
    const { ctx, hooks, counters, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    expect(invokeHook(hooks.ChatRoomLeave.callback, baseLeave, [])).toBe('left');
    expect(win.CharacterDeleteAllOnline).toHaveBeenCalledTimes(1);
    expect(win.Character.map((character) => character.AccountName)).toEqual(['Maid', 'Alicia']);
    expect(counterTotal(counters, 'memory.onlineCharactersReleased')).toBe(
      BCO_LIMITS.ONLINE_CHARACTER_CACHE_LIMIT + 2,
    );
    expect(errors).toHaveLength(0);
  });

  it('does not clean up when the room is still active after the base call', () => {
    const { win } = makeRoomWin();
    const { ctx, hooks, counters, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    const keepRoom = () => 'left';
    expect(invokeHook(hooks.ChatRoomLeave.callback, keepRoom, [])).toBe('left');

    expect(win.CharacterDeleteAllOnline).not.toHaveBeenCalled();
    expect(win.Character).toHaveLength(4);
    expect(counters).toHaveLength(0);
    expect(errors).toHaveLength(0);
  });

  it('skips hard exits where the base game already clears characters', () => {
    const { win, baseLeave } = makeRoomWin();
    const { ctx, hooks, counters } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    expect(invokeHook(hooks.ChatRoomLeave.callback, baseLeave, [true])).toBe('left');

    expect(win.ChatRoomData).toBeNull();
    expect(win.CharacterDeleteAllOnline).not.toHaveBeenCalled();
    expect(counters).toHaveLength(0);
  });

  it('does nothing when CharacterDeleteAllOnline is unavailable', () => {
    const { win, baseLeave } = makeRoomWin();
    delete win.CharacterDeleteAllOnline;
    const { ctx, hooks, counters, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    expect(invokeHook(hooks.ChatRoomLeave.callback, baseLeave, [])).toBe('left');
    expect(win.Character).toHaveLength(4);
    expect(counters).toHaveLength(0);
    expect(errors).toHaveLength(0);
  });

  it('does not count when the game cleanup removes nothing', () => {
    const { win, baseLeave } = makeRoomWin();
    for (let i = 0; i < BCO_LIMITS.ONLINE_CHARACTER_CACHE_LIMIT; i++) {
      win.Character.push({ AccountName: `Online-extra-${i}`, MemberNumber: 300 + i });
    }
    win.CharacterDeleteAllOnline = vi.fn(() => {});
    const { ctx, hooks, counters, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    expect(invokeHook(hooks.ChatRoomLeave.callback, baseLeave, [])).toBe('left');
    expect(win.CharacterDeleteAllOnline).toHaveBeenCalledTimes(1);
    expect(counters).toHaveLength(0);
    expect(errors).toHaveLength(0);
  });

  it('handles a missing Character array without counting', () => {
    const win = {
      ChatRoomData: null,
      CharacterDeleteAllOnline: vi.fn(),
    };
    const { ctx, hooks, counters } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    expect(invokeHook(hooks.ChatRoomLeave.callback, () => 'left', [])).toBe('left');
    expect(win.CharacterDeleteAllOnline).toHaveBeenCalledTimes(1);
    expect(counters).toHaveLength(0);
  });

  it('returns 0 from the helper when the room is not clear or the count is within the limit', () => {
    const win = { ChatRoomData: { Name: 'Room' }, CharacterDeleteAllOnline: vi.fn() };
    expect(releaseOnlineCharacters(win)).toBe(0);
    expect(win.CharacterDeleteAllOnline).not.toHaveBeenCalled();
    expect(releaseOnlineCharacters(null)).toBe(0);

    const cached = {
      ChatRoomData: null,
      Character: [
        { AccountName: 'Online-1' },
        { AccountName: 'Online-2' },
        { AccountName: 'Maid' },
      ],
      CharacterDeleteAllOnline: vi.fn(function deleteOnline() {
        cached.Character = cached.Character.filter(
          (character) => !character.AccountName.startsWith('Online-'),
        );
      }),
    };
    expect(releaseOnlineCharacters(cached, null, 2)).toBe(0);
    expect(cached.CharacterDeleteAllOnline).not.toHaveBeenCalled();
    expect(releaseOnlineCharacters(cached, null, 1)).toBe(2);
    expect(cached.CharacterDeleteAllOnline).toHaveBeenCalledTimes(1);
    expect(cached.Character.map((character) => character.AccountName)).toEqual(['Maid']);
  });

  it('lets a base-game error propagate unchanged without calling cleanup', () => {
    const { win } = makeRoomWin();
    const { ctx, hooks, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    const baseError = new Error('leave failed');
    expect(() => invokeHook(hooks.ChatRoomLeave.callback, () => { throw baseError; }, [])).toThrow(baseError);

    expect(win.CharacterDeleteAllOnline).not.toHaveBeenCalled();
    expect(errors).toHaveLength(0);
  });

  it('reports a cleanup error once and still returns the base result', () => {
    const { win, baseLeave } = makeRoomWin();
    for (let i = 0; i < BCO_LIMITS.ONLINE_CHARACTER_CACHE_LIMIT; i++) {
      win.Character.push({ AccountName: `Online-extra-${i}`, MemberNumber: 300 + i });
    }
    win.CharacterDeleteAllOnline = vi.fn(() => {
      throw new Error('cleanup failed');
    });
    const { ctx, hooks, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    expect(invokeHook(hooks.ChatRoomLeave.callback, baseLeave, [])).toBe('left');
    win.ChatRoomData = { Name: 'Room 2' };
    expect(invokeHook(hooks.ChatRoomLeave.callback, baseLeave, [])).toBe('left');

    expect(errors).toHaveLength(1);
    expect(errors[0].error).toBeInstanceOf(Error);
    expect(errors[0].message).toMatch(/cleanup/i);
    expect(win.CharacterDeleteAllOnline).toHaveBeenCalledTimes(1);
  });

  it('keeps the full unbounded recall history unchanged across a room change', () => {
    const win = {
      ChatRoomLastMessage: [''],
      ChatRoomLastMessageIndex: 0,
      ChatRoomData: { Name: 'Room A' },
      CharacterDeleteAllOnline: vi.fn(),
      Character: [],
    };
    const recall = createRecallHarness(win);
    const leaveBase = () => {
      win.ChatRoomData = null;
      return 'left';
    };
    const { ctx, hooks, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);
    expect(Object.keys(hooks)).toEqual(['ChatRoomLeave']);

    // Base R135 ChatRoomSendChat appends every sent input; BCO adds no hook.
    for (let i = 1; i <= 230; i++) {
      win.ChatRoomLastMessage.push(`room-a-${i}`);
      win.ChatRoomLastMessageIndex = win.ChatRoomLastMessage.length;
    }
    expect(win.ChatRoomLastMessage).toHaveLength(231);
    expect(invokeHook(hooks.ChatRoomLeave.callback, leaveBase, [])).toBe('left');

    // ChatRoomLeave does not reset the game's recall array; BCO must not either.
    expect(win.ChatRoomLastMessage).toHaveLength(231);
    expect(win.ChatRoomLastMessageIndex).toBe(231);
    expect(recall.scrollHistory(true)).toBe('room-a-230');
    expect(recall.scrollHistory(false)).toBe('room-a-230');
    expect(errors).toHaveLength(0);
  });
});

describe('memo cache cleanup', () => {
  it('clears the three game pure memo caches when a room is left', () => {
    const win = {
      ChatRoomData: { Name: 'Room' },
      CharacterDeleteAllOnline: vi.fn(),
      ...makeMemoCaches(),
    };
    const baseLeave = () => {
      win.ChatRoomData = null;
      return 'left';
    };
    const { ctx, hooks, counters, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    expect(invokeHook(hooks.ChatRoomLeave.callback, baseLeave, [])).toBe('left');
    expect(win.DrawingGetTextSize.clearCache).toHaveBeenCalledTimes(1);
    expect(win.RectFitIntoRect.clearCache).toHaveBeenCalledTimes(1);
    expect(win.ExtendedItemRequirementCheckMessageMemo.clearCache).toHaveBeenCalledTimes(1);
    expect(counterTotal(counters, 'memory.memoCachesCleared')).toBe(3);
    expect(errors).toHaveLength(0);
  });

  it('clears memo caches on a hard exit without repeating character cleanup', () => {
    const win = {
      ChatRoomData: { Name: 'Room' },
      CharacterDeleteAllOnline: vi.fn(),
      ...makeMemoCaches(),
    };
    const baseLeave = (clearCharacters) => {
      win.ChatRoomData = null;
      if (clearCharacters === true) win.CharacterDeleteAllOnline();
      return 'left';
    };
    const { ctx, hooks, counters, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    expect(invokeHook(hooks.ChatRoomLeave.callback, baseLeave, [true])).toBe('left');
    // Only the base game's hard-exit call ran; BCO did not add a second one.
    expect(win.CharacterDeleteAllOnline).toHaveBeenCalledTimes(1);
    expect(win.DrawingGetTextSize.clearCache).toHaveBeenCalledTimes(1);
    expect(win.RectFitIntoRect.clearCache).toHaveBeenCalledTimes(1);
    expect(win.ExtendedItemRequirementCheckMessageMemo.clearCache).toHaveBeenCalledTimes(1);
    expect(counterTotal(counters, 'memory.memoCachesCleared')).toBe(3);
    expect(errors).toHaveLength(0);
  });

  it('does not clear memo caches while the room is still present', () => {
    const win = { ChatRoomData: { Name: 'Room' }, CharacterDeleteAllOnline: vi.fn(), ...makeMemoCaches() };
    const { ctx, hooks, counters, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    // A base function that keeps the room (e.g. a cancelled leave path).
    expect(invokeHook(hooks.ChatRoomLeave.callback, () => 'left', [])).toBe('left');
    expect(win.DrawingGetTextSize.clearCache).not.toHaveBeenCalled();
    expect(win.RectFitIntoRect.clearCache).not.toHaveBeenCalled();
    expect(win.ExtendedItemRequirementCheckMessageMemo.clearCache).not.toHaveBeenCalled();
    expect(counterTotal(counters, 'memory.memoCachesCleared')).toBe(0);
    expect(errors).toHaveLength(0);
  });

  it('clears other caches and counts only successes when one cache fails', () => {
    const win = {
      ChatRoomData: null,
      DrawingGetTextSize: {
        clearCache: vi.fn(() => {
          throw new Error('cache unavailable');
        }),
      },
      RectFitIntoRect: { clearCache: vi.fn() },
      ExtendedItemRequirementCheckMessageMemo: { clearCache: vi.fn() },
    };
    const counters = [];
    const diagnostics = { counter: (name, delta = 1) => counters.push({ name, delta }) };

    expect(() => clearGameMemoCaches(win, diagnostics)).not.toThrow();
    expect(clearGameMemoCaches(win, diagnostics)).toBe(2);
    expect(win.RectFitIntoRect.clearCache).toHaveBeenCalledTimes(2);
    expect(win.ExtendedItemRequirementCheckMessageMemo.clearCache).toHaveBeenCalledTimes(2);
    expect(counterTotal(counters, 'memory.memoCachesCleared')).toBe(4);
  });

  it('ignores missing, non-callable and throwing cache lookups', () => {
    const throwingWin = {
      get DrawingGetTextSize() {
        throw new Error('blocked');
      },
      RectFitIntoRect: { clearCache: 'not-a-function' },
      ExtendedItemRequirementCheckMessageMemo: null,
    };
    expect(clearGameMemoCaches(throwingWin)).toBe(0);
    expect(clearGameMemoCaches(undefined)).toBe(0);
    expect(clearGameMemoCaches(null)).toBe(0);
    expect(clearGameMemoCaches({})).toBe(0);
  });

  it('finds caches through the global lexical binding fallback', () => {
    const cache = { clearCache: vi.fn() };
    globalThis.DrawingGetTextSize = cache;
    const counters = [];

    expect(clearGameMemoCaches({}, { counter: (name, delta = 1) => counters.push({ name, delta }) })).toBe(1);
    expect(cache.clearCache).toHaveBeenCalledTimes(1);
    expect(counterTotal(counters, 'memory.memoCachesCleared')).toBe(1);
  });

  it('clears memo caches on module dispose even while still in a room', () => {
    const win = { ChatRoomData: { Name: 'Room' }, ...makeMemoCaches() };
    const { ctx, counters, errors } = createFakeCtx(win);
    const module = createMemoryModule();
    module.init(ctx);

    expect(() => module.dispose()).not.toThrow();
    expect(win.DrawingGetTextSize.clearCache).toHaveBeenCalledTimes(1);
    expect(win.RectFitIntoRect.clearCache).toHaveBeenCalledTimes(1);
    expect(win.ExtendedItemRequirementCheckMessageMemo.clearCache).toHaveBeenCalledTimes(1);
    expect(counterTotal(counters, 'memory.memoCachesCleared')).toBe(3);
    expect(errors).toHaveLength(0);
  });
});

describe('module resilience', () => {
  it('reports a failed room-cleanup hook registration once without throwing', () => {
    const win = { ChatRoomLastMessage: ['a'], ChatRoomLastMessageIndex: 1, ChatRoomData: null };
    const { ctx, hooks, errors } = createFakeCtx(win, { throwOn: ['ChatRoomLeave'] });
    const module = createMemoryModule();

    expect(() => module.init(ctx)).not.toThrow();
    expect(Object.keys(hooks)).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toMatch(/room cleanup hook/i);
    expect(module.getStats().sentHistory.length).toBe(1);
    // The game history is not touched when the cleanup hook cannot register.
    expect(win.ChatRoomLastMessage).toEqual(['a']);
  });

  it('tolerates a missing ChatRoomLeave target and still reports resources', () => {
    const win = { ChatRoomLastMessage: ['a'], ChatRoomLastMessageIndex: 1 };
    const { ctx, hooks, errors } = createFakeCtx(win, { missing: ['ChatRoomLeave'] });
    const module = createMemoryModule();

    expect(() => module.init(ctx)).not.toThrow();
    expect(Object.keys(hooks)).toHaveLength(0);
    expect(errors).toHaveLength(0);
    expect(module.getStats().sentHistory.length).toBe(1);
  });
});

describe('resource report', () => {
  it('collects available statistics without clearing caches', () => {
    const fakeWin = {
      ChatRoomLastMessage: new Array(12).fill('x'),
      Character: [
        { AccountName: 'Online-1' },
        { AccountName: 'Online-2' },
        { AccountName: 'Online-3' },
        { AccountName: 'Maid' },
        { AccountName: 'Player' },
      ],
      DrawImageCache: { totalImages: () => 7 },
      GLDrawImageCache: { cache: new Map([['a', 1], ['b', 2], ['c', 3], ['d', 4]]) },
      performance: { memory: { usedJSHeapSize: 12.34 * 1024 * 1024 } },
    };

    expect(collectResourceStats(fakeWin)).toEqual({
      sentHistory: { length: 12 },
      onlineCharacters: 3,
      imageCaches: { draw: 7, glDraw: 4 },
      heapMB: 12.3,
    });

    expect(typeof fakeWin.DrawImageCache.totalImages).toBe('function');
    expect(fakeWin.GLDrawImageCache.cache.size).toBe(4);
  });

  it('returns null fields when APIs are missing', () => {
    const empty = {
      sentHistory: { length: null },
      onlineCharacters: null,
      imageCaches: { draw: null, glDraw: null },
      heapMB: null,
    };
    expect(collectResourceStats({})).toEqual(empty);
    expect(collectResourceStats(null)).toEqual(empty);
  });

  it('never throws when resource getters throw', () => {
    const throwingWin = {
      get ChatRoomLastMessage() {
        throw new Error('no history');
      },
      get Character() {
        throw new Error('no characters');
      },
      DrawImageCache: {
        totalImages() {
          throw new Error('no cache');
        },
      },
      GLDrawImageCache: {
        get cache() {
          throw new Error('no gl cache');
        },
      },
      get performance() {
        throw new Error('no performance');
      },
    };

    expect(() => collectResourceStats(throwingWin)).not.toThrow();
    expect(collectResourceStats(throwingWin)).toEqual({
      sentHistory: { length: null },
      onlineCharacters: null,
      imageCaches: { draw: null, glDraw: null },
      heapMB: null,
    });
  });

  it('module getStats reports live values and survives before init', () => {
    const module = createMemoryModule();
    expect(module.id).toBe('memory');

    const before = module.getStats();
    expect(before.sentHistory).toEqual({ length: null });
    expect(before.onlineCharacters).toBeNull();
    expect(before.imageCaches).toEqual({ draw: null, glDraw: null });
    expect(before.heapMB).toBeNull();

    const win = {
      ChatRoomLastMessage: ['a'],
      ChatRoomLastMessageIndex: 1,
      Character: [{ AccountName: 'Online-9' }, { AccountName: 'Maid' }],
      DrawImageCache: { totalImages: () => 2 },
    };
    const { ctx } = createFakeCtx(win);
    module.init(ctx);

    const stats = module.getStats();
    expect(stats.sentHistory).toEqual({ length: 1 });
    expect(stats.onlineCharacters).toBe(1);
    expect(stats.imageCaches).toEqual({ draw: 2, glDraw: null });
    expect(stats.heapMB).toBeNull();
  });
});
