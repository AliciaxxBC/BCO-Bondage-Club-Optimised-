import { afterEach, describe, it, expect, vi } from 'vitest';

import { BCO_LIMITS } from '../../src/shared/constants.js';
import { createMemoryModule, memoryModules } from '../../src/optimisations/memory/index.js';
import { capSentMessageHistory, HISTORY_CAP_PRIORITY } from '../../src/optimisations/memory/history-cap.js';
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

describe('sent-message history cap', () => {
  it('keeps the newest 200 sent inputs, preserves order and clamps the recall index', () => {
    const win = {
      ChatRoomLastMessage: [''],
      ChatRoomLastMessageIndex: 0,
    };
    let nextMessage = '';
    const base = () => {
      win.ChatRoomLastMessage.push(nextMessage);
      win.ChatRoomLastMessageIndex = win.ChatRoomLastMessage.length;
      return 'sent';
    };

    const { ctx, hooks, counters, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    expect(hooks.ChatRoomSendChat.priority).toBe(HISTORY_CAP_PRIORITY);

    for (let i = 1; i <= 260; i++) {
      nextMessage = `message-${i}`;
      expect(invokeHook(hooks.ChatRoomSendChat.callback, base, [])).toBe('sent');
    }

    expect(BCO_LIMITS.SENT_MESSAGE_HISTORY).toBe(200);
    expect(win.ChatRoomLastMessage).toHaveLength(200);
    expect(win.ChatRoomLastMessage[0]).toBe('message-61');
    expect(win.ChatRoomLastMessage[199]).toBe('message-260');
    expect(win.ChatRoomLastMessageIndex).toBe(200);
    expect(counterTotal(counters, 'memory.historyTrimmed')).toBe(61);
    expect(errors).toHaveLength(0);
  });

  it('does not trim or count when the history is within the limit', () => {
    const win = { ChatRoomLastMessage: ['a', 'b'], ChatRoomLastMessageIndex: 2 };
    const { ctx, hooks, counters, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    const result = invokeHook(hooks.ChatRoomSendChat.callback, () => 'ok', []);

    expect(result).toBe('ok');
    expect(win.ChatRoomLastMessage).toEqual(['a', 'b']);
    expect(win.ChatRoomLastMessageIndex).toBe(2);
    expect(counters).toHaveLength(0);
    expect(errors).toHaveLength(0);
  });

  it('clamps an index above the new length and an index below zero', () => {
    const high = { ChatRoomLastMessage: new Array(205).fill('x'), ChatRoomLastMessageIndex: 999 };
    expect(capSentMessageHistory(high)).toBe(5);
    expect(high.ChatRoomLastMessage).toHaveLength(200);
    expect(high.ChatRoomLastMessageIndex).toBe(200);

    const low = { ChatRoomLastMessage: new Array(205).fill('x'), ChatRoomLastMessageIndex: -4 };
    expect(capSentMessageHistory(low)).toBe(5);
    expect(low.ChatRoomLastMessageIndex).toBe(0);

    const middle = { ChatRoomLastMessage: new Array(205).fill('x'), ChatRoomLastMessageIndex: 3 };
    expect(capSentMessageHistory(middle)).toBe(5);
    expect(middle.ChatRoomLastMessageIndex).toBe(3);
  });

  it('ignores a missing or non-array history', () => {
    const { ctx, hooks, counters, errors } = createFakeCtx({ ChatRoomLastMessage: null });
    createMemoryModule().init(ctx);

    expect(invokeHook(hooks.ChatRoomSendChat.callback, () => 'ok', [])).toBe('ok');
    expect(capSentMessageHistory({})).toBe(0);
    expect(capSentMessageHistory(null)).toBe(0);
    expect(counters).toHaveLength(0);
    expect(errors).toHaveLength(0);
  });

  it('lets a base-game error propagate unchanged and skips trimming', () => {
    const win = { ChatRoomLastMessage: new Array(300).fill('x'), ChatRoomLastMessageIndex: 300 };
    const { ctx, hooks, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    const baseError = new Error('send failed');
    expect(() => invokeHook(hooks.ChatRoomSendChat.callback, () => { throw baseError; }, [])).toThrow(baseError);

    expect(win.ChatRoomLastMessage).toHaveLength(300);
    expect(errors).toHaveLength(0);
  });

  it('reports an internal error once and still returns the base result', () => {
    const history = new Array(205).fill('x');
    history.splice = () => {
      throw new Error('splice unavailable');
    };
    const win = { ChatRoomLastMessage: history, ChatRoomLastMessageIndex: 205 };
    const { ctx, hooks, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    const base = () => 'still-sent';
    expect(invokeHook(hooks.ChatRoomSendChat.callback, base, [])).toBe('still-sent');
    expect(invokeHook(hooks.ChatRoomSendChat.callback, base, [])).toBe('still-sent');

    expect(errors).toHaveLength(1);
    expect(errors[0].error).toBeInstanceOf(Error);
    expect(errors[0].message).toMatch(/history cap/i);
  });

  it('uses priority 20 so it wraps lower-priority addon history writes', () => {
    expect(HISTORY_CAP_PRIORITY).toBe(20);
    // BCX commands hook at 10 and can return without calling next; BCX speech
    // (5), BCX chatroom (0) and CRABS (10) also write history.
    expect(HISTORY_CAP_PRIORITY).toBeGreaterThan(10);

    const win = {
      ChatRoomLastMessage: Array.from({ length: 200 }, (_, i) => `old-${i}`),
      ChatRoomLastMessageIndex: 200,
    };
    const { ctx, hooks, counters, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    // Lower-priority command hook: pushes a command input and returns without
    // calling next. From BCO's hook this is the value returned by next(args).
    const innerCommandHook = () => {
      win.ChatRoomLastMessage.push('/command');
      win.ChatRoomLastMessageIndex = win.ChatRoomLastMessage.length;
      return 'command-handled';
    };
    expect(invokeHook(hooks.ChatRoomSendChat.callback, innerCommandHook, [])).toBe('command-handled');
    expect(win.ChatRoomLastMessage).toHaveLength(200);
    expect(win.ChatRoomLastMessage[0]).toBe('old-1');
    expect(win.ChatRoomLastMessage[199]).toBe('/command');
    expect(win.ChatRoomLastMessageIndex).toBe(200);

    // Lower-priority after-next mutation: a reverse substitution runs after the
    // push but before BCO's outer post-processing trims.
    const innerAfterNextHook = () => {
      win.ChatRoomLastMessage.push('substitute-back');
      win.ChatRoomLastMessageIndex = win.ChatRoomLastMessage.length;
      win.ChatRoomLastMessage[win.ChatRoomLastMessage.length - 1] =
        '.' + win.ChatRoomLastMessage[win.ChatRoomLastMessage.length - 1];
      return 'sent';
    };
    expect(invokeHook(hooks.ChatRoomSendChat.callback, innerAfterNextHook, [])).toBe('sent');
    expect(win.ChatRoomLastMessage).toHaveLength(200);
    expect(win.ChatRoomLastMessage[199]).toBe('.substitute-back');
    expect(win.ChatRoomLastMessageIndex).toBe(200);
    expect(counterTotal(counters, 'memory.historyTrimmed')).toBe(2);
    expect(errors).toHaveLength(0);
  });

  it('preserves PageUp/PageDown recall for empty and repeated histories', () => {
    const win = { ChatRoomLastMessage: [''], ChatRoomLastMessageIndex: 0 };
    const recall = createRecallHarness(win);

    // Empty starting history: PageUp stays at the blank entry, PageDown past
    // the end keeps the current input value (R135 ElementValue(null)).
    expect(recall.scrollHistory(true)).toBe('');
    expect(win.ChatRoomLastMessageIndex).toBe(0);
    expect(recall.scrollHistory(false)).toBe('');
    expect(win.ChatRoomLastMessageIndex).toBe(1);

    // Repeated messages are all kept in order; recall stops at both ends.
    win.ChatRoomLastMessage = ['same', 'same', 'other'];
    win.ChatRoomLastMessageIndex = 3;
    expect(recall.scrollHistory(true)).toBe('other');
    expect(recall.scrollHistory(true)).toBe('same');
    expect(recall.scrollHistory(true)).toBe('same');
    expect(recall.scrollHistory(true)).toBe('same');
    expect(win.ChatRoomLastMessageIndex).toBe(0);
    expect(recall.scrollHistory(false)).toBe('same');
    expect(recall.scrollHistory(false)).toBe('other');
    expect(win.ChatRoomLastMessageIndex).toBe(2);
    expect(recall.scrollHistory(false)).toBe('other');
    expect(win.ChatRoomLastMessageIndex).toBe(3);
    expect(recall.scrollHistory(false)).toBe('other');
  });

  it('keeps recall working when the history is trimmed during navigation', () => {
    const win = { ChatRoomLastMessage: [''], ChatRoomLastMessageIndex: 0 };
    const recall = createRecallHarness(win);
    let sent = 0;
    const base = () => {
      sent += 1;
      win.ChatRoomLastMessage.push(`m-${sent}`);
      win.ChatRoomLastMessageIndex = win.ChatRoomLastMessage.length;
      return 'sent';
    };
    const { ctx, hooks, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    // 199 sends: history is ['', m-1..m-199], length 200, index at the end.
    for (let i = 0; i < 199; i++) invokeHook(hooks.ChatRoomSendChat.callback, base, []);
    expect(win.ChatRoomLastMessage).toHaveLength(200);
    expect(win.ChatRoomLastMessageIndex).toBe(200);

    // Navigate up, then send while the cursor points at an older entry.
    expect(recall.scrollHistory(true)).toBe('m-199');
    expect(recall.scrollHistory(true)).toBe('m-198');
    expect(recall.scrollHistory(true)).toBe('m-197');
    expect(win.ChatRoomLastMessageIndex).toBe(197);

    invokeHook(hooks.ChatRoomSendChat.callback, base, []); // m-200 forces a trim
    expect(win.ChatRoomLastMessage).toHaveLength(200);
    expect(win.ChatRoomLastMessage[0]).toBe('m-1');
    expect(win.ChatRoomLastMessage[199]).toBe('m-200');
    expect(win.ChatRoomLastMessageIndex).toBe(200);

    expect(recall.scrollHistory(true)).toBe('m-200');
    expect(recall.scrollHistory(true)).toBe('m-199');
    expect(recall.scrollHistory(false)).toBe('m-200');

    // Fill well past the cap; recall covers exactly the newest 200 entries.
    while (sent < 260) invokeHook(hooks.ChatRoomSendChat.callback, base, []);
    expect(win.ChatRoomLastMessage).toHaveLength(200);
    expect(win.ChatRoomLastMessage[0]).toBe('m-61');
    expect(win.ChatRoomLastMessage[199]).toBe('m-260');
    expect(win.ChatRoomLastMessageIndex).toBe(200);

    expect(recall.scrollHistory(true)).toBe('m-260');
    expect(recall.scrollHistory(true)).toBe('m-259');
    for (let i = 0; i < 260; i++) recall.scrollHistory(true);
    expect(win.ChatRoomLastMessageIndex).toBe(0);
    expect(recall.value).toBe('m-61');
    for (let i = 0; i < 260; i++) recall.scrollHistory(false);
    expect(win.ChatRoomLastMessageIndex).toBe(200);
    expect(recall.value).toBe('m-260');
    expect(errors).toHaveLength(0);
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

  it('releases Online-* character entries after a normal room leave', () => {
    const { win, baseLeave } = makeRoomWin();
    const { ctx, hooks, counters, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    expect(hooks.ChatRoomLeave.priority).toBe(ROOM_CLEANUP_PRIORITY);
    expect(invokeHook(hooks.ChatRoomLeave.callback, baseLeave, [])).toBe('left');

    expect(win.CharacterDeleteAllOnline).toHaveBeenCalledTimes(1);
    expect(win.Character.map((character) => character.AccountName)).toEqual(['Maid', 'Alicia']);
    expect(counterTotal(counters, 'memory.onlineCharactersReleased')).toBe(2);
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

  it('returns 0 from the helper when the room is not clear', () => {
    const win = { ChatRoomData: { Name: 'Room' }, CharacterDeleteAllOnline: vi.fn() };
    expect(releaseOnlineCharacters(win)).toBe(0);
    expect(win.CharacterDeleteAllOnline).not.toHaveBeenCalled();
    expect(releaseOnlineCharacters(null)).toBe(0);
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

  it('keeps recall history unchanged across a room change', () => {
    const win = {
      ChatRoomLastMessage: [''],
      ChatRoomLastMessageIndex: 0,
      ChatRoomData: { Name: 'Room A' },
      CharacterDeleteAllOnline: vi.fn(),
      Character: [],
    };
    const recall = createRecallHarness(win);
    let sent = 0;
    const baseSend = () => {
      sent += 1;
      win.ChatRoomLastMessage.push(`room-a-${sent}`);
      win.ChatRoomLastMessageIndex = win.ChatRoomLastMessage.length;
      return 'sent';
    };
    const leaveBase = () => {
      win.ChatRoomData = null;
      return 'left';
    };
    const { ctx, hooks, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    for (let i = 0; i < 205; i++) invokeHook(hooks.ChatRoomSendChat.callback, baseSend, []);
    expect(win.ChatRoomLastMessage).toHaveLength(200);
    expect(invokeHook(hooks.ChatRoomLeave.callback, leaveBase, [])).toBe('left');

    // ChatRoomLeave does not reset the game's recall array; BCO must not either.
    expect(win.ChatRoomLastMessage).toHaveLength(200);
    expect(win.ChatRoomLastMessageIndex).toBe(200);
    expect(recall.scrollHistory(true)).toBe('room-a-205');
    expect(recall.scrollHistory(false)).toBe('room-a-205');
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
  it('keeps the other hook working when one registration fails', () => {
    const win = { ChatRoomLastMessage: ['a'], ChatRoomLastMessageIndex: 1, ChatRoomData: null };
    const { ctx, hooks, errors } = createFakeCtx(win, { throwOn: ['ChatRoomSendChat'] });
    const module = createMemoryModule();

    expect(() => module.init(ctx)).not.toThrow();
    expect(hooks.ChatRoomSendChat).toBeUndefined();
    expect(hooks.ChatRoomLeave).toBeDefined();
    expect(errors).toHaveLength(1);
  });

  it('tolerates missing hook targets', () => {
    const win = { ChatRoomLastMessage: ['a'], ChatRoomLastMessageIndex: 1 };
    const { ctx, hooks, errors } = createFakeCtx(win, { missing: ['ChatRoomSendChat', 'ChatRoomLeave'] });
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
      sentHistory: { length: 12, limit: 200 },
      onlineCharacters: 3,
      imageCaches: { draw: 7, glDraw: 4 },
      heapMB: 12.3,
    });

    expect(typeof fakeWin.DrawImageCache.totalImages).toBe('function');
    expect(fakeWin.GLDrawImageCache.cache.size).toBe(4);
  });

  it('returns null fields when APIs are missing', () => {
    const empty = {
      sentHistory: { length: null, limit: 200 },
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
      sentHistory: { length: null, limit: 200 },
      onlineCharacters: null,
      imageCaches: { draw: null, glDraw: null },
      heapMB: null,
    });
  });

  it('module getStats reports limits and live values, and survives before init', () => {
    const module = createMemoryModule();
    expect(module.id).toBe('memory');

    const before = module.getStats();
    expect(before.limits).toEqual({ sentMessageHistory: 200 });
    expect(before.sentHistory).toEqual({ length: null, limit: 200 });
    expect(before.onlineCharacters).toBeNull();

    const win = {
      ChatRoomLastMessage: ['a'],
      ChatRoomLastMessageIndex: 1,
      Character: [{ AccountName: 'Online-9' }, { AccountName: 'Maid' }],
      DrawImageCache: { totalImages: () => 2 },
    };
    const { ctx } = createFakeCtx(win);
    module.init(ctx);

    const stats = module.getStats();
    expect(stats.limits).toEqual({ sentMessageHistory: 200 });
    expect(stats.sentHistory).toEqual({ length: 1, limit: 200 });
    expect(stats.onlineCharacters).toBe(1);
    expect(stats.imageCaches).toEqual({ draw: 2, glDraw: null });
    expect(stats.heapMB).toBeNull();
  });
});
