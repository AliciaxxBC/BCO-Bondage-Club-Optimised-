import { describe, expect, it } from 'vitest';
import { createNetworkingModule } from '../../src/optimisations/networking/index.js';
import { createSendMonitor } from '../../src/optimisations/networking/send-monitor.js';

function createFakeCtx(win, overrides = {}) {
  const hooks = {};
  const log = { info: [], warn: [], error: [], counters: {}, notes: {}, events: [] };
  const diagnostics = {
    info: (m) => log.info.push(m),
    warn: (m) => log.warn.push(m),
    error: (m, e) => log.error.push({ message: m, error: e }),
    counter: (name, delta = 1) => {
      log.counters[name] = (log.counters[name] || 0) + delta;
    },
    note: (name, value) => {
      log.notes[name] = value;
    },
    event: (m) => log.events.push(m),
    ...(overrides.diagnostics || {}),
  };
  const ctx = {
    win,
    api: {},
    hook(target, priority, callback) {
      hooks[target] = { priority, callback };
      return true;
    },
    onDispose() {},
    diagnostics,
    now: overrides.now || (() => 1234),
  };
  return { ctx, hooks, log };
}

/** Calls a registered hook the way the Mod SDK does: next(args) applies to the same `this`. */
function invoke(hookEntry, baseFn, thisArg, args) {
  const next = (nextArgs) => baseFn.apply(thisArg, nextArgs);
  return hookEntry.callback.call(thisArg, args, next);
}

/**
 * Fake ServerSend modelled on R135: the base function pushes the message onto
 * the rate-limit queue and calls its queue processor. In normal mode the
 * processor has room and emits the message at once (the queue ends empty);
 * with holdInQueue the rate window is full and the message stays queued.
 */
function setupSend(options = {}) {
  const limit = 'limit' in options ? options.limit : 5;
  const queueAccessible = options.queueAccessible !== false;
  const state = { holdInQueue: options.holdInQueue === true };
  const queue = [];
  const win = {
    sentCalls: [],
    pushed: [],
    ServerSend(message, ...args) {
      win.sentCalls.push({ message, args });
      if (queueAccessible) {
        const item = { Message: message, args };
        queue.push(item);
        win.pushed.push(item);
        if (!state.holdInQueue) queue.shift();
      }
      return 'send-result';
    },
  };
  if (limit !== undefined) win.ServerSendRateLimit = limit;
  if (queueAccessible) win.ServerSendRateLimitQueue = queue;
  const { ctx, hooks, log } = createFakeCtx(win);
  const module = createNetworkingModule();
  module.init(ctx);
  return { win, queue, hooks, log, module, state };
}

function send(hooks, win, payload) {
  const args = payload === undefined ? ['ChatRoomChat'] : ['ChatRoomChat', payload];
  return invoke(hooks.ServerSend, win.ServerSend, win, args);
}

describe('networking send monitor', () => {
  it('calls the base ServerSend once with the same arguments and returns its result unchanged', () => {
    const { win, queue, hooks, log, module } = setupSend({ limit: 5 });
    const payload = { Type: 'Chat', Content: 'hello', Dictionary: [{ Tag: 'MsgId', MsgId: 'm1' }] };
    const snapshot = JSON.stringify(payload);
    const args = ['ChatRoomChat', payload];

    const result = invoke(hooks.ServerSend, win.ServerSend, win, args);

    expect(result).toBe('send-result');
    expect(hooks.ServerSend.priority).toBe(0);
    expect(win.sentCalls).toHaveLength(1);
    expect(win.sentCalls[0].message).toBe('ChatRoomChat');
    expect(win.sentCalls[0].args).toHaveLength(1);
    expect(win.sentCalls[0].args[0]).toBe(payload);
    expect(JSON.stringify(payload)).toBe(snapshot);
    expect(args[0]).toBe('ChatRoomChat');
    // The base game pushed the message and emitted it at once; BCO added nothing.
    expect(win.pushed).toHaveLength(1);
    expect(win.pushed[0].Message).toBe('ChatRoomChat');
    expect(win.pushed[0].args[0]).toBe(payload);
    expect(queue).toHaveLength(0);

    expect(log.counters['net.outbound.total']).toBe(1);
    expect(log.counters['net.outbound.chat']).toBe(1);
    expect(log.counters['net.outbound.chat.kind.chat']).toBe(1);
    expect(log.notes['net.lastChatQueuedAt']).toBe(1234);
    expect(log.notes['net.queueSize']).toBe(0);
    expect(log.warn).toHaveLength(0);
    expect(module.getStats()).toMatchObject({ saturated: false, connected: null, lastChatQueuedAt: 1234 });
  });

  it('counts only the fixed Chat, Whisper and Emote chat kinds and other message types', () => {
    const { win, hooks, log } = setupSend({ limit: 100 });

    send(hooks, win, { Type: 'Chat', Content: 'a' });
    send(hooks, win, { Type: 'Whisper', Content: 'b' });
    send(hooks, win, { Type: 'Emote', Content: 'c' });
    send(hooks, win, { Type: 'Action', Content: 'd' });
    send(hooks, win, { Type: 'UnexpectedKind', Content: 'e' });
    send(hooks, win, { Type: 'toString', Content: 'f' });
    send(hooks, win, undefined);
    invoke(hooks.ServerSend, win.ServerSend, win, ['AccountBeep', { MemberNumber: 1 }]);
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomLeave', '']);

    expect(log.counters['net.outbound.total']).toBe(9);
    expect(log.counters['net.outbound.chat']).toBe(7);
    expect(log.counters['net.outbound.chat.kind.chat']).toBe(1);
    expect(log.counters['net.outbound.chat.kind.whisper']).toBe(1);
    expect(log.counters['net.outbound.chat.kind.emote']).toBe(1);
    expect(Object.keys(log.counters).filter((k) => k.includes('Unexpected'))).toHaveLength(0);
    expect(win.sentCalls).toHaveLength(9);
    expect(log.warn).toHaveLength(0);
  });

  it('warns once per backpressure episode when the base send leaves messages queued', () => {
    const { win, queue, hooks, log, module, state } = setupSend({ limit: 3, holdInQueue: true });

    // Rate window full: the first send that remains queued starts one episode.
    send(hooks, win, { Type: 'Chat' });
    expect(queue).toHaveLength(1);
    expect(log.warn).toHaveLength(1);
    expect(log.warn[0]).toContain('rate limit');
    expect(log.warn[0]).toContain('3');
    expect(log.warn[0]).toContain('1 message');
    expect(log.counters['net.rateLimitEpisodes']).toBe(1);
    expect(log.events).toHaveLength(1);
    expect(module.getStats().saturated).toBe(true);
    expect(log.notes['net.queueMax']).toBe(1);

    // More sends while the queue is still held: no repeated warning.
    send(hooks, win, { Type: 'Chat' });
    send(hooks, win, { Type: 'Chat' });
    expect(queue).toHaveLength(3);
    expect(log.warn).toHaveLength(1);
    expect(log.counters['net.rateLimitEpisodes']).toBe(1);
    expect(log.notes['net.queueMax']).toBe(3);
    expect(log.events).toHaveLength(1);

    // The game drains the queue and has room again: this send ends the episode.
    queue.length = 0;
    state.holdInQueue = false;
    send(hooks, win, { Type: 'Chat' });
    expect(queue).toHaveLength(0);
    expect(log.warn).toHaveLength(1);
    expect(module.getStats().saturated).toBe(false);
    expect(log.notes['net.queueMax']).toBe(3);

    // A later send that is held again starts exactly one new episode.
    state.holdInQueue = true;
    send(hooks, win, { Type: 'Chat' });
    expect(log.warn).toHaveLength(2);
    expect(log.counters['net.rateLimitEpisodes']).toBe(2);
    expect(module.getStats().saturated).toBe(true);
    expect(queue).toHaveLength(1);

    // BCO did not add to the queue: all five entries were pushed by the base fake.
    expect(win.pushed).toHaveLength(5);
  });

  it('stays silent and safe when the queue or limit is unavailable', () => {
    // No queue at all (window property absent, no page-global binding in tests).
    const noQueue = setupSend({ limit: 5, queueAccessible: false });
    send(noQueue.hooks, noQueue.win, { Type: 'Chat' });
    send(noQueue.hooks, noQueue.win, { Type: 'Chat' });
    expect(noQueue.log.warn).toHaveLength(0);
    expect(noQueue.log.notes['net.queueSize']).toBeUndefined();
    expect(noQueue.log.notes['net.queueMax']).toBeUndefined();
    expect(noQueue.log.counters['net.outbound.chat']).toBe(2);
    expect(noQueue.module.getStats().saturated).toBe(false);

    // Queue readable, limit missing: record sizes, never warn or invent a limit.
    const noLimit = setupSend({ limit: undefined, queueAccessible: true, holdInQueue: true });
    noLimit.queue.push({}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {});
    send(noLimit.hooks, noLimit.win, { Type: 'Chat' });
    expect(noLimit.log.warn).toHaveLength(0);
    expect(noLimit.log.counters['net.rateLimitEpisodes']).toBeUndefined();
    expect(noLimit.log.notes['net.queueMax']).toBe(17);
  });

  it('propagates base ServerSend errors unchanged and skips observation', () => {
    const boom = new Error('base send failed');
    const win = {
      ServerSendRateLimit: 2,
      ServerSendRateLimitQueue: [],
      ServerSend() {
        throw boom;
      },
    };
    const { ctx, hooks, log } = createFakeCtx(win);
    const module = createNetworkingModule();
    module.init(ctx);

    let caught = null;
    try {
      invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', { Type: 'Chat' }]);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBe(boom);
    expect(log.counters['net.outbound.total']).toBeUndefined();
    expect(log.warn).toHaveLength(0);
  });

  it('reads the rate-limit constant only when a backpressure episode starts', () => {
    const queue = [];
    let limitReads = 0;
    const win = {
      ServerSendRateLimitQueue: queue,
      ServerSend() {
        return 'send-result';
      },
    };
    Object.defineProperty(win, 'ServerSendRateLimit', {
      configurable: true,
      enumerable: true,
      get() {
        limitReads += 1;
        return 3;
      },
    });
    const { ctx, hooks, log } = createFakeCtx(win);
    const module = createNetworkingModule();
    module.init(ctx);
    const invokeSend = () => invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', { Type: 'Chat' }]);

    // The base fake holds the message in the queue (rate window full).
    queue.push({ Message: 'Held' });
    invokeSend();
    expect(limitReads).toBe(1);
    expect(log.warn).toHaveLength(1);
    expect(module.getStats().saturated).toBe(true);

    // Sustained backpressure: more held sends must not re-read the constant or
    // warn again, but queue size/max notes still track the queue.
    queue.push({ Message: 'Held2' });
    invokeSend();
    queue.push({ Message: 'Held3' });
    invokeSend();
    expect(limitReads).toBe(1);
    expect(log.warn).toHaveLength(1);
    expect(log.notes['net.queueSize']).toBe(3);
    expect(log.notes['net.queueMax']).toBe(3);
    expect(module.getStats().saturated).toBe(true);

    // Queue drains, then a new held send starts a new episode and reads once.
    queue.length = 0;
    invokeSend();
    expect(module.getStats().saturated).toBe(false);
    expect(limitReads).toBe(1);

    queue.push({ Message: 'Held4' });
    invokeSend();
    expect(limitReads).toBe(2);
    expect(log.warn).toHaveLength(2);
    expect(log.counters['net.rateLimitEpisodes']).toBe(2);
    // BCO still never added to or removed from the game's queue.
    expect(queue.map((item) => item.Message)).toEqual(['Held4']);
  });

  it('never breaks the base send when observation throws', () => {
    const win = {
      ServerSend(message, ...args) {
        win.received = { message, args };
        return 42;
      },
    };
    const monitor = createSendMonitor({
      win,
      diagnostics: {
        counter() {
          throw new Error('diagnostics exploded');
        },
        note() {
          throw new Error('diagnostics exploded');
        },
        event() {
          throw new Error('diagnostics exploded');
        },
        warn() {
          throw new Error('diagnostics exploded');
        },
      },
      now: () => 10,
    });
    const payload = { Type: 'Chat' };
    const args = ['ChatRoomChat', payload];
    const result = monitor.hook(args, (a) => win.ServerSend(...a));
    expect(result).toBe(42);
    expect(win.received.message).toBe('ChatRoomChat');
    expect(win.received.args[0]).toBe(payload);
  });
});
