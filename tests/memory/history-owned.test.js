import { describe, it, expect, vi } from 'vitest';

import { createMemoryModule } from '../../src/optimisations/memory/index.js';

/**
 * Minimal fake module context, matching docs/INTEGRATION-CONTRACT.md.
 */
function createFakeCtx(win, options = {}) {
  const hooks = {};
  const counters = [];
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
      note() {},
      event() {},
    },
    now: () => 0,
  };

  return { ctx, hooks, counters, errors };
}

/**
 * Models R135 `ChatRoomScrollHistory` + `ElementValue("InputChat", value)`.
 * `ElementValue` with a null/undefined value keeps the current input value.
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

/**
 * Models the core of R135 `Scripts/Property.js` PropertyAutoPunishDetectSpeech:
 * speech is detected when the game's history length changed since the item's
 * saved `LastMessageLen`; the newest history entry is then parsed.
 */
function detectSpeechLikeR135(win, lastMessageLen, pattern) {
  if (win.ChatRoomTargetMemberNumber >= 0 || !win.ChatRoomLastMessage || win.ChatRoomLastMessage.length === lastMessageLen) {
    return false;
  }
  const msg = win.ChatRoomLastMessage[win.ChatRoomLastMessage.length - 1];
  return pattern.test(msg);
}

describe('game-owned ChatRoomLastMessage history (R135 behaviour preserved)', () => {
  it('installs no ChatRoomSendChat hook and never mutates the game history', () => {
    const win = { ChatRoomLastMessage: [''], ChatRoomLastMessageIndex: 0, ChatRoomData: null };
    const { ctx, hooks, counters, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    expect(Object.keys(hooks)).toEqual(['ChatRoomLeave']);
    expect(hooks.ChatRoomSendChat).toBeUndefined();
    expect(win.ChatRoomLastMessage).toEqual(['']);
    expect(win.ChatRoomLastMessageIndex).toBe(0);
    expect(counters).toHaveLength(0);
    expect(errors).toHaveLength(0);
  });

  it('keeps every sent input beyond 200 and keeps auto-punish speech detection working', () => {
    const win = {
      ChatRoomLastMessage: [''],
      ChatRoomLastMessageIndex: 0,
      ChatRoomTargetMemberNumber: -1,
      ChatRoomData: null,
    };
    const { ctx, hooks, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);
    expect(hooks.ChatRoomSendChat).toBeUndefined();

    // Base R135 ChatRoomSendChat history push (no BCO hook is involved).
    const send = (msg) => {
      win.ChatRoomLastMessage.push(msg);
      win.ChatRoomLastMessageIndex = win.ChatRoomLastMessage.length;
    };

    let lastMessageLen = win.ChatRoomLastMessage.length;
    for (let i = 1; i <= 260; i++) {
      send(`message-${i}${i === 205 || i === 250 ? ' trigger' : ''}`);
      // The length keeps growing; it is not capped at 200.
      expect(win.ChatRoomLastMessage.length).toBe(i + 1);
      expect(detectSpeechLikeR135(win, lastMessageLen, /trigger/)).toBe(i === 205 || i === 250);
      lastMessageLen = win.ChatRoomLastMessage.length;
    }

    expect(win.ChatRoomLastMessage).toHaveLength(261);
    expect(win.ChatRoomLastMessage[0]).toBe('');
    expect(win.ChatRoomLastMessage[200]).toBe('message-200');
    expect(win.ChatRoomLastMessage[260]).toBe('message-260');
    expect(win.ChatRoomLastMessageIndex).toBe(261);
    expect(errors).toHaveLength(0);
  });

  it('leaves lower-priority addon history edits untouched (BCX-style push and splice)', () => {
    const win = {
      ChatRoomLastMessage: ['', 'hello'],
      ChatRoomLastMessageIndex: 2,
      ChatRoomData: null,
    };
    const { ctx, hooks, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);
    expect(hooks.ChatRoomSendChat).toBeUndefined();

    // BCX commands hook pattern: push a command entry without calling base.
    win.ChatRoomLastMessage.push('/command');
    win.ChatRoomLastMessageIndex = win.ChatRoomLastMessage.length;
    expect(win.ChatRoomLastMessage).toEqual(['', 'hello', '/command']);
    expect(win.ChatRoomLastMessageIndex).toBe(3);

    // BCX speech hook pattern: drop the last pushed entry.
    win.ChatRoomLastMessage.splice(win.ChatRoomLastMessage.length - 1, 1);
    win.ChatRoomLastMessageIndex = Math.min(win.ChatRoomLastMessageIndex, win.ChatRoomLastMessage.length);
    expect(win.ChatRoomLastMessage).toEqual(['', 'hello']);
    expect(win.ChatRoomLastMessageIndex).toBe(2);
    expect(errors).toHaveLength(0);
  });

  it('keeps PageUp/PageDown recall for the full unbounded history after 200+ sends', () => {
    const win = { ChatRoomLastMessage: [''], ChatRoomLastMessageIndex: 0, ChatRoomData: null };
    const recall = createRecallHarness(win);
    const { ctx, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    for (let i = 1; i <= 220; i++) {
      win.ChatRoomLastMessage.push(`m-${i}`);
      win.ChatRoomLastMessageIndex = win.ChatRoomLastMessage.length;
    }

    // Newest entry, then walk all the way back past the old 200 cap.
    expect(recall.scrollHistory(true)).toBe('m-220');
    expect(recall.scrollHistory(true)).toBe('m-219');
    for (let i = 0; i < 230; i++) recall.scrollHistory(true);
    expect(win.ChatRoomLastMessageIndex).toBe(0);
    expect(recall.value).toBe('');
    // Walk forward to m-1 (beyond the old cap's oldest kept entry).
    for (let i = 0; i < 50; i++) recall.scrollHistory(false);
    expect(win.ChatRoomLastMessageIndex).toBe(50);
    expect(recall.value).toBe('m-50');
    expect(errors).toHaveLength(0);
  });

  it('does not trim or reset history on room leave or hard leave', () => {
    const win = {
      ChatRoomLastMessage: [''],
      ChatRoomLastMessageIndex: 0,
      ChatRoomData: { Name: 'Room A' },
      Character: [],
      CharacterDeleteAllOnline: vi.fn(),
    };
    const recall = createRecallHarness(win);
    const { ctx, hooks, errors } = createFakeCtx(win);
    createMemoryModule().init(ctx);

    for (let i = 1; i <= 230; i++) {
      win.ChatRoomLastMessage.push(`room-a-${i}`);
      win.ChatRoomLastMessageIndex = win.ChatRoomLastMessage.length;
    }
    const listRef = win.ChatRoomLastMessage;

    // Normal leave: base clears room data; BCO room cleanup must not touch history.
    hooks.ChatRoomLeave.callback([], (args) => {
      void args;
      win.ChatRoomData = null;
      return 'left';
    });
    expect(win.ChatRoomLastMessage).toBe(listRef);
    expect(win.ChatRoomLastMessage).toHaveLength(231);
    expect(win.ChatRoomLastMessageIndex).toBe(231);
    expect(recall.scrollHistory(true)).toBe('room-a-230');
    expect(recall.scrollHistory(true)).toBe('room-a-229');

    // Hard leave: game already clears characters; history still untouched.
    win.ChatRoomData = { Name: 'Room B' };
    hooks.ChatRoomLeave.callback([true], (args) => {
      void args;
      win.ChatRoomData = null;
      win.CharacterDeleteAllOnline();
      return 'left';
    });
    expect(win.ChatRoomLastMessage).toBe(listRef);
    expect(win.ChatRoomLastMessage).toHaveLength(231);
    expect(win.ChatRoomLastMessageIndex).toBe(229);
    expect(errors).toHaveLength(0);
  });
});
