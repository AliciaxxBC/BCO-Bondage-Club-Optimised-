import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isGameReady, waitForGame } from '../../src/core/lifecycle.js';

function defineReadyFunctions() {
  window.ChatRoomAppendChat = function ChatRoomAppendChat() {};
  window.ChatRoomMessageDisplay = function ChatRoomMessageDisplay() {};
}

beforeEach(() => {
  delete window.ChatRoomAppendChat;
  delete window.ChatRoomMessageDisplay;
});

afterEach(() => {
  delete window.ChatRoomAppendChat;
  delete window.ChatRoomMessageDisplay;
});

describe('isGameReady', () => {
  it('requires both chat display functions', () => {
    expect(isGameReady(window)).toBe(false);
    window.ChatRoomAppendChat = function ChatRoomAppendChat() {};
    expect(isGameReady(window)).toBe(false);
    window.ChatRoomMessageDisplay = function ChatRoomMessageDisplay() {};
    expect(isGameReady(window)).toBe(true);
    window.ChatRoomAppendChat = 'not a function';
    expect(isGameReady(window)).toBe(false);
    expect(isGameReady(null)).toBe(false);
    expect(isGameReady(undefined)).toBe(false);
  });
});

describe('waitForGame', () => {
  it('resolves true immediately without timers when the game is ready', async () => {
    defineReadyFunctions();
    const addSpy = vi.spyOn(window, 'addEventListener');
    await expect(waitForGame(window, { timeoutMs: 50, intervalMs: 10 })).resolves.toBe(true);
    expect(addSpy).not.toHaveBeenCalled();
  });

  it('resolves false on timeout and cleans up listeners and timers', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const clearIntervalSpy = vi.spyOn(window, 'clearInterval');
    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');

    const ready = await waitForGame(window, { timeoutMs: 30, intervalMs: 10 });
    expect(ready).toBe(false);
    expect(addSpy).toHaveBeenCalledWith('DOMContentLoaded', expect.any(Function));
    expect(addSpy).toHaveBeenCalledWith('load', expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith('DOMContentLoaded', expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith('load', expect.any(Function));
    expect(clearIntervalSpy).toHaveBeenCalled();
    expect(clearTimeoutSpy).toHaveBeenCalled();
  });

  it('resolves true when the game functions appear before the timeout', async () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const promise = waitForGame(window, { timeoutMs: 300, intervalMs: 5 });
    setTimeout(defineReadyFunctions, 15);
    await expect(promise).resolves.toBe(true);
    expect(removeSpy).toHaveBeenCalledWith('DOMContentLoaded', expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith('load', expect.any(Function));
  });

  it('re-checks on DOMContentLoaded without waiting for the retry interval', async () => {
    const promise = waitForGame(window, { timeoutMs: 2000, intervalMs: 1000 });
    defineReadyFunctions();
    window.dispatchEvent(new Event('DOMContentLoaded'));
    await expect(promise).resolves.toBe(true);
  });

  it('resolves false when the window is missing and never rejects', async () => {
    await expect(waitForGame(undefined)).resolves.toBe(false);
    await expect(waitForGame(null, { timeoutMs: 1 })).resolves.toBe(false);
  });

  it('handles a window whose timer APIs throw', async () => {
    const brokenWindow = {
      addEventListener() {},
      removeEventListener() {},
      setInterval() { throw new Error('no timers'); },
      setTimeout() { throw new Error('no timers'); },
      clearInterval() {},
      clearTimeout() {},
    };
    await expect(waitForGame(brokenWindow, { timeoutMs: 10, intervalMs: 5 })).resolves.toBe(false);
  });
});
