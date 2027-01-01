import { describe, expect, it, vi } from 'vitest';
import { BCO_LIMITS } from '../../src/shared/constants.js';
import {
  createChatEchoTracker,
  createNetworkingModule,
} from '../../src/optimisations/networking/index.js';

/**
 * Minimal fake module context, matching docs/INTEGRATION-CONTRACT.md.
 * `presentTargets` lets a test simulate a game version that lacks optional
 * functions; a missing target makes ctx.hook return false, as the core does.
 */
function createFakeCtx(win, { presentTargets = null, now = null } = {}) {
  const hooks = {};
  const skipped = [];
  const log = { info: [], warn: [], error: [], counters: {}, notes: {}, events: [] };
  const diagnostics = {
    info: (message) => log.info.push(message),
    warn: (message) => log.warn.push(message),
    error: (message, error) => log.error.push({ message, error }),
    counter: (name, delta = 1) => {
      log.counters[name] = (log.counters[name] || 0) + delta;
    },
    note: (name, value) => {
      log.notes[name] = value;
    },
    event: (message) => log.events.push(message),
  };
  const ctx = {
    win,
    api: {},
    hook(target, priority, callback) {
      if (presentTargets && !presentTargets.includes(target)) {
        skipped.push(target);
        return false;
      }
      hooks[target] = { priority, callback };
      return true;
    },
    onDispose() {},
    diagnostics,
    now: typeof now === 'function' ? now : () => 4321,
  };
  return { ctx, hooks, log, skipped };
}

/** Calls a registered hook the way the Mod SDK does: next(args) applies to the same `this`. */
function invoke(hookEntry, baseFn, thisArg, args) {
  const next = (nextArgs) => baseFn.apply(thisArg, nextArgs);
  return hookEntry.callback.call(thisArg, args, next);
}

function setupModule({ presentTargets = null, queue = [], player = true, now = null } = {}) {
  const calls = { send: 0, connect: 0, disconnect: 0, reconnecting: 0, chatMessage: 0 };
  const win = {
    ServerSendRateLimit: 14,
    ServerSendRateLimitQueue: queue,
    ServerSend(...args) {
      calls.send += 1;
      win.sendArgs = args;
      return 'send-result';
    },
    ServerConnect(...args) {
      calls.connect += 1;
      win.connectArgs = args;
      return 'connect-result';
    },
    ServerDisconnect(...args) {
      calls.disconnect += 1;
      win.disconnectArgs = args;
      return 'disconnect-result';
    },
    ServerReconnecting(...args) {
      calls.reconnecting += 1;
      return 'reconnecting-result';
    },
    ChatRoomMessage(...args) {
      calls.chatMessage += 1;
      win.chatArgs = args;
      return 'message-result';
    },
  };
  if (player) win.Player = { MemberNumber: 1000 };
  const { ctx, hooks, log, skipped } = createFakeCtx(win, { presentTargets, now });
  const module = createNetworkingModule();
  module.init(ctx);
  return { win, calls, hooks, log, skipped, module };
}

/**
 * Small direct tracker harness with a mutable clock, for TTL tests that do not
 * need the full module hooks.
 */
function createTrackerHarness({ ttlMs, queue } = {}) {
  const clock = { value: 1000 };
  const log = { counters: {}, notes: {}, events: [], warn: [] };
  const diagnostics = {
    counter(name, delta = 1) {
      log.counters[name] = (log.counters[name] || 0) + delta;
    },
    note(name, value) {
      log.notes[name] = value;
    },
    event(message) {
      log.events.push(message);
    },
    warn(message) {
      log.warn.push(message);
    },
  };
  const win = { Player: { MemberNumber: 1000 } };
  if (Array.isArray(queue)) win.ServerSendRateLimitQueue = queue;
  const tracker = createChatEchoTracker({
    win,
    diagnostics,
    now: () => clock.value,
    ttlMs,
  });
  return { tracker, log, clock };
}

const msgEntry = (msgId) => ({ Tag: 'MsgId', MsgId: msgId });

function chatPayload(type = 'Chat', dictionary = undefined, extra = {}) {
  const payload = { Type: type, Content: 'hello', ...extra };
  if (dictionary !== undefined) payload.Dictionary = dictionary;
  return payload;
}

function echoData(msgId, sender = 1000, extra = {}) {
  return { Sender: sender, Type: 'Chat', Content: 'hello', Dictionary: [msgEntry(msgId)], ...extra };
}

describe('chat echo confirmation tracker', () => {
  it('is exported and registers the read-only ChatRoomMessage hook at priority 0', () => {
    expect(typeof createChatEchoTracker).toBe('function');
    const { hooks, module, log } = setupModule();
    for (const name of ['ServerSend', 'ServerConnect', 'ServerDisconnect', 'ServerReconnecting', 'ChatRoomMessage']) {
      expect(hooks[name]).toBeDefined();
      expect(hooks[name].priority).toBe(0);
    }
    expect(module.getStats()).toMatchObject({ chatPending: 0, echoTracking: true });
    expect(log.notes['net.chat.pending']).toBe(0);
  });

  it('tracks Chat, Emote and self-Whisper payloads and ignores other payloads, types and other-target whispers', () => {
    const { win, hooks, log, module } = setupModule();

    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', chatPayload('Chat')]);
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', chatPayload('Whisper', undefined, { Target: 1000 })]);
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', chatPayload('Emote')]);
    expect(module.getStats().chatPending).toBe(3);
    expect(log.counters['net.chat.queued']).toBe(3);
    expect(log.notes['net.chat.pending']).toBe(3);

    // Whisper to another member: R135 displays it locally and the server does
    // not echo it back, so it must not become an unconfirmed pending entry.
    invoke(hooks.ServerSend, win.ServerSend, win, [
      'ChatRoomChat',
      chatPayload('Whisper', undefined, { Target: 2001 }),
    ]);
    // Missing/non-numeric target or unavailable Player cannot prove self-whisper.
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', chatPayload('Whisper')]);
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', chatPayload('Whisper', undefined, { Target: '1000' })]);
    const savedPlayer = win.Player;
    delete win.Player;
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', chatPayload('Whisper', undefined, { Target: 1000 })]);
    win.Player = savedPlayer;
    expect(module.getStats().chatPending).toBe(3);
    expect(log.counters['net.chat.queued']).toBe(3);

    // Immediate emission (the game already added a MsgId) is not "queued".
    invoke(hooks.ServerSend, win.ServerSend, win, [
      'ChatRoomChat',
      chatPayload('Chat', [msgEntry('imed-1')]),
    ]);
    expect(module.getStats().chatPending).toBe(4);
    expect(log.counters['net.chat.queued']).toBe(3);

    // Untracked types and other messages do not add pending entries.
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', chatPayload('Action')]);
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', chatPayload('LocalMessage')]);
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', { Content: 'no type' }]);
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', null]);
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat']);
    invoke(hooks.ServerSend, win.ServerSend, win, ['AccountBeep', { MemberNumber: 1 }]);
    expect(module.getStats().chatPending).toBe(4);
    expect(log.warn).toHaveLength(0);
    expect(log.events).toHaveLength(0);
  });

  it('confirms an immediately emitted chat when its own server echo arrives', () => {
    const { win, calls, hooks, log, module } = setupModule();
    const payload = chatPayload('Chat', [msgEntry('a-1')]);

    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', payload]);
    expect(module.getStats().chatPending).toBe(1);
    expect(log.counters['net.chat.queued']).toBeUndefined();

    const data = echoData('a-1');
    const snapshot = JSON.stringify(data);
    const args = [data];
    const result = invoke(hooks.ChatRoomMessage, win.ChatRoomMessage, win, args);

    expect(result).toBe('message-result');
    expect(calls.chatMessage).toBe(1);
    expect(win.chatArgs[0]).toBe(data);
    expect(args[0]).toBe(data);
    expect(JSON.stringify(data)).toBe(snapshot);
    expect(log.counters['net.chat.confirmed']).toBe(1);
    expect(log.counters['net.chat.unconfirmed']).toBeUndefined();
    expect(module.getStats()).toMatchObject({ chatPending: 0, echoTracking: true });
    expect(log.notes['net.chat.pending']).toBe(0);
    // Confirmations are counters only: no per-message console output or events.
    expect(log.warn).toHaveLength(0);
    expect(log.events).toHaveLength(0);
  });

  it('confirms a rate-limit-queued chat after the game later adds its MsgId', () => {
    const { win, hooks, log, module } = setupModule();
    // A queued self-whisper has no MsgId yet when ServerSend returns.
    const payload = chatPayload('Whisper', [], { Target: 1000 });
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', payload]);
    expect(log.counters['net.chat.queued']).toBe(1);
    expect(module.getStats().chatPending).toBe(1);

    // The game's ServerSendQueueProcess adds the MsgId when it emits the item.
    payload.Dictionary.push(msgEntry('q-1'));
    invoke(hooks.ChatRoomMessage, win.ChatRoomMessage, win, [echoData('q-1', 1000, { Type: 'Whisper' })]);

    expect(log.counters['net.chat.confirmed']).toBe(1);
    expect(module.getStats().chatPending).toBe(0);

    // A duplicate echo for the same MsgId cannot confirm twice.
    invoke(hooks.ChatRoomMessage, win.ChatRoomMessage, win, [echoData('q-1')]);
    expect(log.counters['net.chat.confirmed']).toBe(1);
  });

  it('does not treat a same-object local display copy as a server echo', () => {
    const { win, hooks, log, module } = setupModule();
    // Identity guard: a ChatRoomMessage call with the very same payload object
    // (as ChatRoomSendWhisper does for local display) is not a server echo.
    const payload = chatPayload('Whisper', [msgEntry('w-1')], { Target: 1000 });
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', payload]);
    expect(module.getStats().chatPending).toBe(1);

    payload.Sender = 1000;
    invoke(hooks.ChatRoomMessage, win.ChatRoomMessage, win, [payload]);
    expect(log.counters['net.chat.confirmed']).toBeUndefined();
    expect(module.getStats().chatPending).toBe(1);

    // The real server echo is a different object carrying the same MsgId.
    const echo = echoData('w-1', 1000, { Type: 'Whisper' });
    invoke(hooks.ChatRoomMessage, win.ChatRoomMessage, win, [echo]);
    expect(log.counters['net.chat.confirmed']).toBe(1);
    expect(module.getStats().chatPending).toBe(0);
  });

  it('reads the last MsgId entry like the game extractor', () => {
    const { win, hooks, log, module } = setupModule();
    const payload = chatPayload('Chat', [msgEntry('old-id'), msgEntry('new-id')]);
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', payload]);
    expect(module.getStats().chatPending).toBe(1);
    expect(log.counters['net.chat.queued']).toBeUndefined();

    invoke(hooks.ChatRoomMessage, win.ChatRoomMessage, win, [
      echoData('new-id', 1000, { Dictionary: [msgEntry('old-id'), msgEntry('new-id')] }),
    ]);
    expect(log.counters['net.chat.confirmed']).toBe(1);
    expect(module.getStats().chatPending).toBe(0);
  });

  it('ignores unrelated echoes, other senders, missing Player and malformed data', () => {
    const { win, hooks, log, module } = setupModule();
    const payload = chatPayload('Chat', [msgEntry('own-1')]);
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', payload]);
    expect(module.getStats().chatPending).toBe(1);

    // Another sender echoing the same MsgId is not our confirmation.
    invoke(hooks.ChatRoomMessage, win.ChatRoomMessage, win, [echoData('own-1', 2001)]);
    // Unknown MsgId from the player is ignored.
    invoke(hooks.ChatRoomMessage, win.ChatRoomMessage, win, [echoData('unknown-9')]);
    // Malformed shapes must stay safe and still return the base result.
    for (const bad of [
      null,
      undefined,
      'text',
      { Sender: 1000 },
      { Sender: 1000, Dictionary: 'not-an-array' },
      { Sender: 1000, Dictionary: [null, { Tag: 'MsgId' }, { Tag: 'MsgId', MsgId: 42 }, { Tag: 'MsgId', MsgId: '' }] },
    ]) {
      expect(invoke(hooks.ChatRoomMessage, win.ChatRoomMessage, win, [bad])).toBe('message-result');
    }
    // A throwing Dictionary getter is contained.
    const throwing = { Sender: 1000 };
    Object.defineProperty(throwing, 'Dictionary', {
      get() {
        throw new Error('blocked dictionary');
      },
    });
    expect(invoke(hooks.ChatRoomMessage, win.ChatRoomMessage, win, [throwing])).toBe('message-result');
    expect(module.getStats().chatPending).toBe(1);
    expect(log.counters['net.chat.confirmed']).toBeUndefined();

    // Without a readable Player the player's own echo cannot be identified.
    const savedPlayer = win.Player;
    delete win.Player;
    invoke(hooks.ChatRoomMessage, win.ChatRoomMessage, win, [echoData('own-1')]);
    expect(module.getStats().chatPending).toBe(1);
    win.Player = savedPlayer;

    // With the player readable again the real echo confirms exactly once.
    invoke(hooks.ChatRoomMessage, win.ChatRoomMessage, win, [echoData('own-1')]);
    expect(log.counters['net.chat.confirmed']).toBe(1);
    expect(module.getStats().chatPending).toBe(0);
  });

  it('evicts the oldest pending entry at the bounded cap without console warnings', () => {
    const cap = BCO_LIMITS.NET_PENDING_CHAT_MAX;
    expect(cap).toBe(32);
    const { win, hooks, log, module } = setupModule();

    for (let i = 0; i < cap; i += 1) {
      invoke(hooks.ServerSend, win.ServerSend, win, [
        'ChatRoomChat',
        chatPayload('Chat', [msgEntry(`cap-${i}`)]),
      ]);
    }
    expect(module.getStats().chatPending).toBe(cap);
    expect(log.counters['net.chat.unconfirmed']).toBeUndefined();

    invoke(hooks.ServerSend, win.ServerSend, win, [
      'ChatRoomChat',
      chatPayload('Chat', [msgEntry('cap-overflow')]),
    ]);
    expect(module.getStats().chatPending).toBe(cap);
    expect(log.counters['net.chat.unconfirmed']).toBe(1);
    expect(log.events).toHaveLength(1);
    expect(log.events[0]).toContain('confirmation window');
    expect(log.warn).toHaveLength(0);

    // The evicted oldest entry can no longer confirm.
    invoke(hooks.ChatRoomMessage, win.ChatRoomMessage, win, [echoData('cap-0')]);
    expect(log.counters['net.chat.confirmed']).toBeUndefined();
    expect(module.getStats().chatPending).toBe(cap);

    // The next entry still confirms and frees one slot.
    invoke(hooks.ChatRoomMessage, win.ChatRoomMessage, win, [echoData('cap-1')]);
    expect(log.counters['net.chat.confirmed']).toBe(1);
    expect(module.getStats().chatPending).toBe(cap - 1);
  });

  it('counts pending chats at disconnect, warns once, and keeps them across reconnect', () => {
    const { win, calls, hooks, log, module } = setupModule({ queue: [] });

    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', chatPayload('Chat', [msgEntry('d-1')])]);
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', chatPayload('Emote', [msgEntry('d-2')])]);
    expect(module.getStats().chatPending).toBe(2);

    expect(invoke(hooks.ServerDisconnect, win.ServerDisconnect, win, [])).toBe('disconnect-result');
    expect(calls.disconnect).toBe(1);
    expect(log.warn).toHaveLength(1);
    expect(log.warn[0]).toContain('2');
    expect(log.warn[0]).toContain('awaiting server confirmation');
    expect(log.warn[0]).toContain('does not resend');
    expect(log.events.at(-1)).toContain('2 chat message(s) awaiting server confirmation');
    expect(log.counters['net.chat.atRisk']).toBe(2);
    expect(log.counters['net.disconnectQueued']).toBeUndefined();
    // Pending entries stay so a later echo can still confirm them.
    expect(module.getStats().chatPending).toBe(2);
    expect(win.ServerSendRateLimitQueue).toHaveLength(0);

    // Reconnect observes only; it does not send, clear or recreate anything.
    expect(invoke(hooks.ServerConnect, win.ServerConnect, win, [])).toBe('connect-result');
    expect(calls.connect).toBe(1);
    expect(calls.send).toBe(2);
    expect(module.getStats().chatPending).toBe(2);

    // One echo after reconnect confirms its message; the other stays pending.
    invoke(hooks.ChatRoomMessage, win.ChatRoomMessage, win, [echoData('d-1')]);
    expect(log.counters['net.chat.confirmed']).toBe(1);
    expect(module.getStats().chatPending).toBe(1);

    // A second disconnect warns once for that incident and counts the remainder.
    invoke(hooks.ServerDisconnect, win.ServerDisconnect, win, []);
    expect(log.warn).toHaveLength(2);
    expect(log.warn[1]).toContain('1 chat message');
    expect(log.counters['net.chat.atRisk']).toBe(3);
    expect(calls.send).toBe(2);
  });

  it('keeps the single queue-only disconnect warning wording and combines both counts', () => {
    const queueOnly = setupModule({ queue: [{ Message: 'A' }, { Message: 'B' }] });
    invoke(queueOnly.hooks.ServerDisconnect, queueOnly.win.ServerDisconnect, queueOnly.win, []);
    expect(queueOnly.log.warn).toHaveLength(1);
    expect(queueOnly.log.warn[0]).toContain('2 outgoing message(s) were still queued');
    expect(queueOnly.log.warn[0]).not.toContain('chat message');
    expect(queueOnly.log.counters['net.disconnectQueued']).toBe(2);
    expect(queueOnly.log.counters['net.chat.atRisk']).toBeUndefined();
    expect(queueOnly.log.events.at(-1)).toBe('Disconnected with 2 outgoing message(s) still queued.');

    const both = setupModule({ queue: [{ Message: 'A' }] });
    invoke(both.hooks.ServerSend, both.win.ServerSend, both.win, [
      'ChatRoomChat',
      chatPayload('Chat', [msgEntry('both-1')]),
    ]);
    // The pre-filled queue also triggers the send's normal backpressure warning.
    const warnBeforeDisconnect = both.log.warn.length;
    invoke(both.hooks.ServerDisconnect, both.win.ServerDisconnect, both.win, []);
    const connectionWarnings = both.log.warn.slice(warnBeforeDisconnect).filter((line) => line.includes('Connection lost'));
    expect(connectionWarnings).toHaveLength(1);
    expect(connectionWarnings[0]).toContain('1 outgoing message(s) were still queued');
    expect(connectionWarnings[0]).toContain('1 chat message(s) were awaiting server confirmation');
    expect(connectionWarnings[0]).toContain('does not resend');
    expect(both.log.counters['net.disconnectQueued']).toBe(1);
    expect(both.log.counters['net.chat.atRisk']).toBe(1);
    const lastEvent = both.log.events.at(-1);
    expect(lastEvent).toContain('1 outgoing message(s) still queued');
    expect(lastEvent).toContain('1 chat message(s) awaiting server confirmation');
  });

  it('calls next once, preserves arguments and return values, and propagates base errors', () => {
    const { win, hooks, log, module } = setupModule();
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', chatPayload('Chat', [msgEntry('err-1')])]);
    expect(module.getStats().chatPending).toBe(1);

    const boom = new Error('base chat failed');
    const data = echoData('err-1');
    const snapshot = JSON.stringify(data);
    const args = [data];
    let nextCalls = 0;
    const throwingNext = (nextArgs) => {
      nextCalls += 1;
      expect(nextArgs).toBe(args);
      throw boom;
    };
    let caught = null;
    try {
      hooks.ChatRoomMessage.callback.call(win, args, throwingNext);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(boom);
    expect(nextCalls).toBe(1);
    expect(log.counters['net.chat.confirmed']).toBeUndefined();
    expect(module.getStats().chatPending).toBe(1);
    expect(JSON.stringify(data)).toBe(snapshot);
    expect(args[0]).toBe(data);

    // The same echo confirms only after a successful base call.
    let okCalls = 0;
    const result = hooks.ChatRoomMessage.callback.call(win, args, (nextArgs) => {
      okCalls += 1;
      expect(nextArgs).toBe(args);
      return 'ok-result';
    });
    expect(result).toBe('ok-result');
    expect(okCalls).toBe(1);
    expect(log.counters['net.chat.confirmed']).toBe(1);
    expect(module.getStats().chatPending).toBe(0);
    expect(JSON.stringify(data)).toBe(snapshot);
  });

  it('disables pending tracking when ChatRoomMessage is unavailable', () => {
    const { win, hooks, log, module, skipped } = setupModule({
      presentTargets: ['ServerSend', 'ServerConnect', 'ServerDisconnect', 'ServerReconnecting'],
    });
    expect(skipped).toEqual(['ChatRoomMessage']);
    expect(hooks.ChatRoomMessage).toBeUndefined();
    expect(module.getStats()).toMatchObject({ chatPending: 0, echoTracking: false });
    expect(log.notes['net.chat.pending']).toBe(0);

    // Sends are still observed, but no pending entries or false unconfirmed counts appear.
    for (let i = 0; i < 40; i += 1) {
      invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', chatPayload('Chat', [msgEntry(`x-${i}`)])]);
    }
    expect(module.getStats().chatPending).toBe(0);
    expect(log.counters['net.chat.queued']).toBeUndefined();
    expect(log.counters['net.chat.unconfirmed']).toBeUndefined();
    expect(log.counters['net.outbound.chat']).toBe(40);
    expect(log.notes['net.chat.pending']).toBe(0);
    expect(log.warn).toHaveLength(0);

    // A disconnect with an empty queue stays silent without echo tracking.
    invoke(hooks.ServerDisconnect, win.ServerDisconnect, win, []);
    expect(log.warn).toHaveLength(0);
    expect(log.counters['net.chat.atRisk']).toBeUndefined();
  });

  it('releases pending references on dispose and ignores later observation', () => {
    const { win, hooks, log, module } = setupModule();
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', chatPayload('Chat', [msgEntry('z-1')])]);
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', chatPayload('Chat', [msgEntry('z-2')])]);
    expect(module.getStats().chatPending).toBe(2);

    module.dispose();
    expect(module.getStats()).toMatchObject({ chatPending: 0, echoTracking: false });
    expect(log.notes['net.chat.pending']).toBe(0);

    // Even if a hook callback is invoked after disposal it must not retain or confirm anything.
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', chatPayload('Chat', [msgEntry('z-3')])]);
    invoke(hooks.ChatRoomMessage, win.ChatRoomMessage, win, [echoData('z-1')]);
    expect(module.getStats().chatPending).toBe(0);
    expect(log.counters['net.chat.confirmed']).toBeUndefined();
    expect(log.counters['net.chat.unconfirmed']).toBeUndefined();

    invoke(hooks.ServerDisconnect, win.ServerDisconnect, win, []);
    expect(log.warn).toHaveLength(0);
    expect(log.counters['net.chat.atRisk']).toBeUndefined();

    // Repeated disposal is harmless.
    expect(() => module.dispose()).not.toThrow();
  });

  it('lazily expires emitted pending entries after the TTL without creating timers', () => {
    const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const intervalSpy = vi.spyOn(globalThis, 'setInterval');
    try {
      const { tracker, log, clock } = createTrackerHarness();
      const emitted = chatPayload('Chat', [msgEntry('ttl-emitted')]);
      const queued = chatPayload('Chat');

      // Emitted entry (has a MsgId) and a queued entry (no MsgId yet).
      tracker.trackSend(['ChatRoomChat', emitted]);
      tracker.trackSend(['ChatRoomChat', queued]);
      expect(log.counters['net.chat.queued']).toBe(1);
      expect(tracker.getStats().pending).toBe(2);

      // One millisecond before the limit nothing expires.
      clock.value = 1000 + BCO_LIMITS.NET_PENDING_CHAT_TTL_MS - 1;
      expect(tracker.getStats().pending).toBe(2);
      expect(log.counters['net.chat.unconfirmed']).toBeUndefined();
      expect(log.events).toHaveLength(0);

      // At the limit the emitted entry expires; the queued entry stays.
      clock.value = 1000 + BCO_LIMITS.NET_PENDING_CHAT_TTL_MS;
      expect(tracker.getStats()).toEqual({ pending: 1, tracking: true });
      expect(log.counters['net.chat.unconfirmed']).toBe(1);
      expect(log.events).toHaveLength(1);
      expect(log.events[0]).toContain(`${BCO_LIMITS.NET_PENDING_CHAT_TTL_MS} ms confirmation window`);
      expect(log.notes['net.chat.pending']).toBe(1);
      expect(log.warn).toHaveLength(0);

      // Repeated observation does not expire the same entry twice.
      expect(tracker.getStats().pending).toBe(1);
      expect(log.counters['net.chat.unconfirmed']).toBe(1);
      expect(log.events).toHaveLength(1);

      // Much later, the still-queued entry without a MsgId is kept, not expired.
      clock.value = 1000 + BCO_LIMITS.NET_PENDING_CHAT_TTL_MS * 100;
      expect(tracker.getStats().pending).toBe(1);
      expect(log.counters['net.chat.unconfirmed']).toBe(1);

      // Once the game emits it (adds a MsgId), the stale entry expires on the
      // next observation because its send time is already past the TTL.
      queued.Dictionary = [msgEntry('ttl-late-emit')];
      expect(tracker.getStats().pending).toBe(0);
      expect(log.counters['net.chat.unconfirmed']).toBe(2);
      expect(log.events).toHaveLength(2);
      expect(log.notes['net.chat.pending']).toBe(0);
      expect(timeoutSpy).not.toHaveBeenCalled();
      expect(intervalSpy).not.toHaveBeenCalled();
    } finally {
      timeoutSpy.mockRestore();
      intervalSpy.mockRestore();
    }
  });

  it('expires a queued entry without MsgId only after a readable send queue no longer holds it', () => {
    const queue = [];
    const { tracker, log, clock } = createTrackerHarness({ queue });
    const queued = chatPayload('Chat');
    queue.push({ Message: 'ChatRoomChat', args: [queued] });

    tracker.trackSend(['ChatRoomChat', queued]);
    expect(tracker.getStats().pending).toBe(1);

    // Still in the readable game queue: kept even after the TTL.
    clock.value = 1000 + BCO_LIMITS.NET_PENDING_CHAT_TTL_MS;
    expect(tracker.getStats().pending).toBe(1);
    expect(log.counters['net.chat.unconfirmed']).toBeUndefined();
    clock.value = 1000 + BCO_LIMITS.NET_PENDING_CHAT_TTL_MS * 100;
    expect(tracker.getStats().pending).toBe(1);

    // Another payload in the queue does not keep this one alive.
    queue[0] = { Message: 'ChatRoomChat', args: [chatPayload('Chat')] };
    expect(tracker.getStats().pending).toBe(0);
    expect(log.counters['net.chat.unconfirmed']).toBe(1);
    expect(log.events).toHaveLength(1);
    expect(log.events[0]).toContain('confirmation window');
    expect(log.notes['net.chat.pending']).toBe(0);
  });

  it('expires on send and batches several expired entries into one event', () => {
    const { tracker, log, clock } = createTrackerHarness();
    const ids = ['batch-1', 'batch-2', 'batch-3'];
    for (const id of ids) {
      tracker.trackSend(['ChatRoomChat', chatPayload('Chat', [msgEntry(id)])]);
    }
    tracker.trackSend(['ChatRoomChat', chatPayload('Emote')]);
    expect(tracker.getStats().pending).toBe(4);

    // A new send at t = 1000 + TTL is the next observation: the three emitted
    // entries expire together, one event is recorded, and the new entry stays.
    clock.value = 1000 + BCO_LIMITS.NET_PENDING_CHAT_TTL_MS;
    tracker.trackSend(['ChatRoomChat', chatPayload('Chat', [msgEntry('fresh')])]);

    expect(tracker.getStats().pending).toBe(2); // queued emote + fresh chat
    expect(log.counters['net.chat.unconfirmed']).toBe(3);
    expect(log.events).toHaveLength(1);
    expect(log.events[0]).toContain('3 outbound chat message(s)');
    expect(log.notes['net.chat.pending']).toBe(2);

    // Expired ids can no longer confirm; the fresh one still can.
    tracker.onChatRoomMessageHook([echoData('batch-1')], (args) => args);
    expect(log.counters['net.chat.confirmed']).toBeUndefined();
    tracker.onChatRoomMessageHook([echoData('fresh')], (args) => args);
    expect(log.counters['net.chat.confirmed']).toBe(1);
    expect(tracker.getStats().pending).toBe(1); // queued emote without MsgId
  });

  it('expires on echo observation, but a late matching echo confirms first', () => {
    const { tracker, log, clock } = createTrackerHarness();
    tracker.trackSend(['ChatRoomChat', chatPayload('Chat', [msgEntry('late-1')])]);
    tracker.trackSend(['ChatRoomChat', chatPayload('Chat', [msgEntry('late-2')])]);

    clock.value = 1000 + BCO_LIMITS.NET_PENDING_CHAT_TTL_MS;
    // A non-matching incoming chat message is an observation point: both stale
    // entries expire and one bounded event is recorded.
    let nextCalls = 0;
    const result = tracker.onChatRoomMessageHook([echoData('unrelated-9')], (args) => {
      nextCalls += 1;
      return args;
    });
    expect(Array.isArray(result)).toBe(true);
    expect(nextCalls).toBe(1);
    expect(tracker.getStats().pending).toBe(0);
    expect(log.counters['net.chat.unconfirmed']).toBe(2);
    expect(log.events).toHaveLength(1);

    // A late echo that actually matches is counted as confirmed, not expired.
    tracker.trackSend(['ChatRoomChat', chatPayload('Chat', [msgEntry('late-3')])]);
    clock.value += BCO_LIMITS.NET_PENDING_CHAT_TTL_MS;
    tracker.onChatRoomMessageHook([echoData('late-3')], (args) => args);
    expect(log.counters['net.chat.confirmed']).toBe(1);
    expect(log.counters['net.chat.unconfirmed']).toBe(2);
    expect(tracker.getStats().pending).toBe(0);
  });

  it('expires before disconnect counts at-risk chat and before module stats', () => {
    const clock = { value: 1000 };
    const { win, calls, hooks, log, module } = setupModule({ queue: [], now: () => clock.value });

    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', chatPayload('Chat', [msgEntry('d-ttl-1')])]);
    expect(module.getStats().chatPending).toBe(1);

    // Stats observation before the limit keeps the entry.
    clock.value = 1000 + BCO_LIMITS.NET_PENDING_CHAT_TTL_MS - 1;
    expect(module.getStats().chatPending).toBe(1);

    // At the limit getStats expires it lazily and updates counters/events/notes.
    clock.value = 1000 + BCO_LIMITS.NET_PENDING_CHAT_TTL_MS;
    expect(module.getStats().chatPending).toBe(0);
    expect(log.counters['net.chat.unconfirmed']).toBe(1);
    expect(log.events).toHaveLength(1);
    expect(log.notes['net.chat.pending']).toBe(0);

    // A second emitted message is stale by disconnect time: countAtRisk prunes
    // it, so no connection warning is raised and no at-risk count is added.
    clock.value = 1000 + BCO_LIMITS.NET_PENDING_CHAT_TTL_MS * 3;
    invoke(hooks.ServerSend, win.ServerSend, win, ['ChatRoomChat', chatPayload('Emote', [msgEntry('d-ttl-2')])]);
    expect(module.getStats().chatPending).toBe(1);
    clock.value += BCO_LIMITS.NET_PENDING_CHAT_TTL_MS;
    expect(invoke(hooks.ServerDisconnect, win.ServerDisconnect, win, [])).toBe('disconnect-result');
    expect(log.warn).toHaveLength(0);
    expect(log.counters['net.chat.atRisk']).toBeUndefined();
    expect(log.counters['net.chat.unconfirmed']).toBe(2);
    expect(module.getStats().chatPending).toBe(0);

    // Observation only: only the base ServerSend fake was called, never BCO.
    expect(calls.send).toBe(2);
    expect(calls.disconnect).toBe(1);
    expect(win.ServerSendRateLimitQueue).toHaveLength(0);
  });

  it('never expires entries or throws when the clock is invalid', () => {
    const clock = { value: 1000, valid: true };
    const log = { counters: {}, notes: {}, events: [] };
    const tracker = createChatEchoTracker({
      win: { Player: { MemberNumber: 1000 } },
      diagnostics: {
        counter: (name, delta = 1) => {
          log.counters[name] = (log.counters[name] || 0) + delta;
        },
        note: (name, value) => {
          log.notes[name] = value;
        },
        event: (message) => log.events.push(message),
      },
      now: () => {
        if (!clock.valid) throw new Error('clock unavailable');
        return clock.value;
      },
    });

    tracker.trackSend(['ChatRoomChat', chatPayload('Chat', [msgEntry('clock-1')])]);
    clock.valid = false;
    expect(() => tracker.getStats()).not.toThrow();
    expect(tracker.getStats().pending).toBe(1);
    expect(log.counters['net.chat.unconfirmed']).toBeUndefined();

    // A send while the clock fails stores no timestamp (at = null); it is
    // never TTL-expired by the time rule (only the 32-entry cap applies). The
    // earlier entry with a valid timestamp expires once a valid clock is
    // readable again.
    tracker.trackSend(['ChatRoomChat', chatPayload('Chat', [msgEntry('clock-2')])]);
    clock.valid = true;
    clock.value = 1_000_000_000;
    expect(tracker.getStats().pending).toBe(1);
    expect(log.counters['net.chat.unconfirmed']).toBe(1);
    expect(log.events).toHaveLength(1);
  });

  it('treats a clock value of 0 as a valid timestamp for lazy expiry', () => {
    const { tracker, log, clock } = createTrackerHarness();
    clock.value = 0;
    tracker.trackSend(['ChatRoomChat', chatPayload('Chat', [msgEntry('zero-1')])]);
    expect(tracker.getStats().pending).toBe(1);

    clock.value = BCO_LIMITS.NET_PENDING_CHAT_TTL_MS - 1;
    expect(tracker.getStats().pending).toBe(1);
    expect(log.counters['net.chat.unconfirmed']).toBeUndefined();

    clock.value = BCO_LIMITS.NET_PENDING_CHAT_TTL_MS;
    expect(tracker.getStats().pending).toBe(0);
    expect(log.counters['net.chat.unconfirmed']).toBe(1);
  });

  it('does not read Player for non-numeric message senders', () => {
    let playerReads = 0;
    const win = {};
    Object.defineProperty(win, 'Player', {
      configurable: true,
      get() {
        playerReads += 1;
        return { MemberNumber: 1000 };
      },
    });
    const tracker = createChatEchoTracker({ win, now: () => 1000 });
    let nextCalls = 0;
    const next = () => {
      nextCalls += 1;
      return 'ok';
    };

    // Malformed/missing/non-numeric Sender values cannot equal the numeric
    // MemberNumber, so the tracker skips the player lookup entirely.
    for (const bad of [
      { Sender: '1000', Dictionary: [msgEntry('s-1')] },
      { Sender: null, Dictionary: [msgEntry('s-2')] },
      { Sender: undefined, Dictionary: [msgEntry('s-3')] },
      { Dictionary: [msgEntry('s-4')] },
    ]) {
      expect(tracker.onChatRoomMessageHook([bad], next)).toBe('ok');
    }
    expect(nextCalls).toBe(4);
    expect(playerReads).toBe(0);

    // A numeric sender still reads Player and confirms the player's own echo.
    // (trackSend for Chat does not need Player; only the echo hook reads it.)
    tracker.trackSend(['ChatRoomChat', chatPayload('Chat', [msgEntry('own-num')])]);
    expect(playerReads).toBe(0);
    tracker.onChatRoomMessageHook([echoData('own-num', 1000)], next);
    expect(playerReads).toBe(1);
    expect(tracker.getStats().pending).toBe(0);
  });

  it('skips Player and Dictionary reads when no outbound message is pending', () => {
    let playerReads = 0;
    let dictionaryReads = 0;
    const win = {};
    Object.defineProperty(win, 'Player', {
      configurable: true,
      get() {
        playerReads += 1;
        return { MemberNumber: 1000 };
      },
    });
    const tracker = createChatEchoTracker({ win, now: () => 1000 });
    let nextCalls = 0;
    const next = () => {
      nextCalls += 1;
      return 'ok';
    };
    const message = { Sender: 1000, Type: 'Chat' };
    Object.defineProperty(message, 'Dictionary', {
      configurable: true,
      get() {
        dictionaryReads += 1;
        return [msgEntry('none-1')];
      },
    });

    // Nothing is waiting for an echo, so there is nothing to confirm or expire.
    // The hook must not touch Player or the message Dictionary.
    expect(tracker.onChatRoomMessageHook([message], next)).toBe('ok');
    expect(nextCalls).toBe(1);
    expect(playerReads).toBe(0);
    expect(dictionaryReads).toBe(0);

    // Once an outbound chat is pending, the same message shape is inspected.
    tracker.trackSend(['ChatRoomChat', chatPayload('Chat', [msgEntry('none-1')])]);
    expect(tracker.getStats().pending).toBe(1);
    tracker.onChatRoomMessageHook([echoData('none-1', 1000)], next);
    expect(nextCalls).toBe(2);
    expect(playerReads).toBe(1);
    expect(tracker.getStats().pending).toBe(0);
  });

  it('never throws from tracker observation when diagnostics fail', () => {
    const throwingDiagnostics = {
      warn() {
        throw new Error('diagnostics exploded');
      },
      counter() {
        throw new Error('diagnostics exploded');
      },
      note() {
        throw new Error('diagnostics exploded');
      },
      event() {
        throw new Error('diagnostics exploded');
      },
    };
    const win = { Player: { MemberNumber: 1000 } };
    const tracker = createChatEchoTracker({ win, diagnostics: throwingDiagnostics, now: () => 1 });
    const payload = chatPayload('Chat', [msgEntry('t-1')]);
    expect(() => tracker.trackSend(['ChatRoomChat', payload])).not.toThrow();
    expect(tracker.getStats()).toMatchObject({ pending: 1, tracking: true });

    let nextCalls = 0;
    const result = tracker.onChatRoomMessageHook([echoData('t-1')], () => {
      nextCalls += 1;
      return 'echo-result';
    });
    expect(result).toBe('echo-result');
    expect(nextCalls).toBe(1);
    expect(tracker.getStats().pending).toBe(0);

    expect(tracker.countAtRisk()).toBe(0);
    expect(() => tracker.dispose()).not.toThrow();
    expect(tracker.getStats()).toEqual({ pending: 0, tracking: false });
  });
});
