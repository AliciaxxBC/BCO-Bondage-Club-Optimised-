import { describe, expect, it } from 'vitest';
import { readRateLimit, readRateLimitQueue } from '../../src/optimisations/networking/server-state.js';
import { createNetworkingModule, networkingModules } from '../../src/optimisations/networking/index.js';

describe('networking server-state helpers', () => {
  it('reads the queue from the window property when present', () => {
    const queue = [{ Message: 'A' }];
    const win = { ServerSendRateLimitQueue: queue };
    expect(readRateLimitQueue(win)).toBe(queue);
  });

  it('returns null for a missing or non-array queue without throwing', () => {
    expect(readRateLimitQueue({})).toBeNull();
    expect(readRateLimitQueue({ ServerSendRateLimitQueue: 'not-an-array' })).toBeNull();
    expect(readRateLimitQueue(null)).toBeNull();
    expect(readRateLimitQueue(undefined)).toBeNull();

    const exotic = {};
    Object.defineProperty(exotic, 'ServerSendRateLimitQueue', {
      get() {
        throw new Error('blocked');
      },
    });
    expect(readRateLimitQueue(exotic)).toBeNull();
  });

  it('follows a replaced window queue and ignores a later non-array value', () => {
    const first = [];
    const second = [{ Message: 'B' }];
    const win = { ServerSendRateLimitQueue: first };
    expect(readRateLimitQueue(win)).toBe(first);
    win.ServerSendRateLimitQueue = second;
    expect(readRateLimitQueue(win)).toBe(second);
    win.ServerSendRateLimitQueue = { length: 0 };
    expect(readRateLimitQueue(win)).toBeNull();
  });

  it('reads a positive numeric rate limit and ignores invalid values', () => {
    expect(readRateLimit({ ServerSendRateLimit: 14 })).toBe(14);
    expect(readRateLimit({ ServerSendRateLimit: 0 })).toBeNull();
    expect(readRateLimit({ ServerSendRateLimit: -3 })).toBeNull();
    expect(readRateLimit({ ServerSendRateLimit: '14' })).toBeNull();
    expect(readRateLimit({ ServerSendRateLimit: NaN })).toBeNull();
    expect(readRateLimit({})).toBeNull();
    expect(readRateLimit(null)).toBeNull();
  });
});

describe('networking module', () => {
  it('exposes the contract shape and a safe pre-init getStats', () => {
    expect(networkingModules).toHaveLength(1);
    expect(networkingModules[0].id).toBe('networking');
    expect(networkingModules[0]).not.toBe(createNetworkingModule());
    expect(Object.keys(networkingModules[0]).sort()).toEqual(['dispose', 'getStats', 'id', 'init']);
    const module = createNetworkingModule();
    expect(module.id).toBe('networking');
    expect(typeof module.init).toBe('function');
    expect(typeof module.dispose).toBe('function');
    expect(typeof module.getStats).toBe('function');
    expect(module.getStats()).toEqual({
      saturated: false,
      connected: null,
      lastChatQueuedAt: null,
      chatPending: 0,
      echoTracking: false,
    });
  });

  it('reports connect, disconnect, reconnect and queue state through getStats', () => {
    const queue = [];
    let emittedInWindow = 0;
    const win = {
      Player: { MemberNumber: 1000 },
      ServerSendRateLimit: 2,
      ServerSendRateLimitQueue: queue,
      ServerSend(message, ...args) {
        queue.push({ Message: message, args });
        // Simulated ServerSendQueueProcess: emit while the rate window has room.
        while (emittedInWindow < win.ServerSendRateLimit && queue.length > 0) {
          queue.shift();
          emittedInWindow += 1;
        }
        return 'send';
      },
      ServerConnect() {
        return 'connect';
      },
      ServerDisconnect() {
        return 'disconnect';
      },
    };
    const hooks = {};
    const counters = {};
    const notes = {};
    const ctx = {
      win,
      api: {},
      hook(target, priority, callback) {
        hooks[target] = { priority, callback };
        return true;
      },
      onDispose() {},
      diagnostics: {
        info() {},
        warn() {},
        error() {},
        counter(name, delta = 1) {
          counters[name] = (counters[name] || 0) + delta;
        },
        note(name, value) {
          notes[name] = value;
        },
        event() {},
      },
      now: () => 999,
    };
    const module = createNetworkingModule();
    module.init(ctx);

    const call = (name, args) => hooks[name].callback.call(win, args, (a) => win[name](...a));

    expect(call('ServerConnect', [])).toBe('connect');
    expect(call('ServerSend', ['ChatRoomChat', { Type: 'Whisper', Target: 1000 }])).toBe('send');
    expect(module.getStats()).toEqual({
      saturated: false,
      connected: true,
      lastChatQueuedAt: 999,
      chatPending: 1,
      echoTracking: true,
    });
    expect(counters['net.outbound.chat.kind.whisper']).toBe(1);
    expect(counters['net.chat.queued']).toBe(1);
    expect(notes['net.chat.pending']).toBe(1);

    // Second send fits in the rate window (2 per window) and is emitted at once.
    call('ServerSend', ['ChatRoomChat', { Type: 'Chat' }]);
    expect(queue).toHaveLength(0);
    expect(module.getStats().saturated).toBe(false);

    // Third send stays queued: the game rate window is full, so backpressure is reported.
    call('ServerSend', ['ChatRoomChat', { Type: 'Chat' }]);
    expect(queue).toHaveLength(1);
    expect(module.getStats().saturated).toBe(true);
    expect(notes['net.queueMax']).toBe(1);

    expect(call('ServerDisconnect', [])).toBe('disconnect');
    expect(module.getStats().connected).toBe(false);
    expect(counters['net.disconnectQueued']).toBe(1);
    // The queue is still exactly the one entry the game put there.
    expect(queue).toHaveLength(1);
  });

  it('reports a failed module initialisation instead of throwing', () => {
    const errors = [];
    const ctx = {
      win: {},
      api: {},
      hook() {
        throw new Error('hook manager broken');
      },
      onDispose() {},
      diagnostics: {
        info() {},
        warn() {},
        error(message, error) {
          errors.push({ message, error });
        },
        counter() {},
        note() {},
        event() {},
      },
      now: () => 1,
    };
    const module = createNetworkingModule();
    expect(() => module.init(ctx)).not.toThrow();
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toContain('Networking diagnostics');
    expect(module.getStats()).toEqual({
      saturated: false,
      connected: null,
      lastChatQueuedAt: null,
      chatPending: 0,
      echoTracking: false,
    });
  });
});
