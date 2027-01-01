import { describe, expect, it } from 'vitest';
import { createNetworkingModule } from '../../src/optimisations/networking/index.js';
import { createConnectionMonitor } from '../../src/optimisations/networking/connection-monitor.js';

function createFakeCtx(win, { presentTargets = null } = {}) {
  const hooks = {};
  const skipped = [];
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
    now: () => 555,
  };
  return { ctx, hooks, log, skipped };
}

function invoke(hookEntry, baseFn, thisArg, args) {
  const next = (nextArgs) => baseFn.apply(thisArg, nextArgs);
  return hookEntry.callback.call(thisArg, args, next);
}

function setupConnection({ queue = [], queueAccessible = true } = {}) {
  const calls = { connect: 0, disconnect: 0, reconnecting: 0 };
  const win = {
    ServerConnect(...args) {
      calls.connect++;
      win.connectArgs = args;
      return 'connect-result';
    },
    ServerDisconnect(...args) {
      calls.disconnect++;
      win.disconnectArgs = args;
      return 'disconnect-result';
    },
    ServerReconnecting(...args) {
      calls.reconnecting++;
      win.reconnectingArgs = args;
      return 'reconnecting-result';
    },
  };
  if (queueAccessible) win.ServerSendRateLimitQueue = queue;
  const { ctx, hooks, log, skipped } = createFakeCtx(win);
  const module = createNetworkingModule();
  module.init(ctx);
  return { win, queue, calls, hooks, log, module, skipped };
}

describe('networking connection monitor', () => {
  it('registers observation hooks on all five network/chat functions at priority 0', () => {
    const { hooks, skipped } = setupConnection();
    expect(skipped).toHaveLength(0);
    for (const name of ['ServerSend', 'ServerConnect', 'ServerDisconnect', 'ServerReconnecting', 'ChatRoomMessage']) {
      expect(hooks[name]).toBeDefined();
      expect(hooks[name].priority).toBe(0);
    }
  });

  it('keeps working when ServerReconnecting is unavailable', () => {
    const win = {
      ServerSend() {
        return 'send';
      },
      ServerConnect() {
        return 'connect';
      },
      ServerDisconnect() {
        return 'disconnect';
      },
    };
    const { ctx, hooks, skipped, log } = createFakeCtx(win, {
      presentTargets: ['ServerSend', 'ServerConnect', 'ServerDisconnect'],
    });
    const module = createNetworkingModule();
    expect(() => module.init(ctx)).not.toThrow();
    expect(skipped).toEqual(['ServerReconnecting', 'ChatRoomMessage']);
    expect(Object.keys(hooks).sort()).toEqual(['ServerConnect', 'ServerDisconnect', 'ServerSend']);
    expect(log.error).toHaveLength(0);
    expect(invoke(hooks.ServerDisconnect, win.ServerDisconnect, win, [])).toBe('disconnect');
    expect(log.warn).toHaveLength(0);
    expect(module.getStats().echoTracking).toBe(false);
  });

  it('counts a disconnect with queued messages, warns once, and neither resends nor clears the queue', () => {
    const queue = [{ Message: 'A' }, { Message: 'B' }, { Message: 'C' }];
    const { win, calls, hooks, log, module } = setupConnection({ queue });
    const queueRef = win.ServerSendRateLimitQueue;
    const before = queue.slice();

    const result = invoke(hooks.ServerDisconnect, win.ServerDisconnect, win, ['ErrorTest', false]);

    expect(result).toBe('disconnect-result');
    expect(calls.disconnect).toBe(1);
    expect(win.disconnectArgs).toEqual(['ErrorTest', false]);
    expect(log.counters['net.disconnects']).toBe(1);
    expect(log.counters['net.disconnectQueued']).toBe(3);
    expect(log.warn).toHaveLength(1);
    expect(log.warn[0]).toContain('3');
    expect(log.warn[0]).toContain('does not resend');
    expect(log.events.some((e) => e.includes('3'))).toBe(true);
    expect(log.events.some((e) => e.includes('reason: ErrorTest'))).toBe(true);
    expect(log.warn[0]).toContain('reason: ErrorTest');
    expect(log.notes['net.connected']).toBe(false);
    expect(log.notes['net.lastDisconnectReason']).toBe('ErrorTest');
    expect(log.notes['net.lastDisconnectClose']).toBe(false);
    expect(module.getStats().connected).toBe(false);

    // Nothing was cleared, reordered, or replaced; nothing was emitted by BCO.
    expect(win.ServerSendRateLimitQueue).toBe(queueRef);
    expect(queue).toEqual(before);
    expect(queue).toHaveLength(3);
    expect(calls.connect).toBe(0);
    expect(calls.reconnecting).toBe(0);
  });

  it('does not warn on a disconnect with an empty or unreadable queue', () => {
    const empty = setupConnection({ queue: [] });
    invoke(empty.hooks.ServerDisconnect, empty.win.ServerDisconnect, empty.win, []);
    expect(empty.log.warn).toHaveLength(0);
    expect(empty.log.counters['net.disconnectQueued']).toBeUndefined();
    expect(empty.log.counters['net.disconnects']).toBe(1);

    const missing = setupConnection({ queueAccessible: false });
    expect(() => invoke(missing.hooks.ServerDisconnect, missing.win.ServerDisconnect, missing.win, [])).not.toThrow();
    expect(missing.log.warn).toHaveLength(0);
    expect(missing.log.counters['net.disconnectQueued']).toBeUndefined();
    expect(missing.log.counters['net.disconnects']).toBe(1);
  });

  it('tracks connects, disconnects and reconnects without changing return values', () => {
    const { win, calls, hooks, log, module } = setupConnection({ queue: [] });

    expect(invoke(hooks.ServerConnect, win.ServerConnect, win, [])).toBe('connect-result');
    expect(log.counters['net.connects']).toBe(1);
    expect(log.counters['net.reconnects']).toBeUndefined();
    expect(log.notes['net.connected']).toBe(true);
    expect(module.getStats().connected).toBe(true);

    expect(invoke(hooks.ServerDisconnect, win.ServerDisconnect, win, [])).toBe('disconnect-result');
    expect(module.getStats().connected).toBe(false);

    expect(invoke(hooks.ServerConnect, win.ServerConnect, win, [])).toBe('connect-result');
    expect(log.counters['net.connects']).toBe(2);
    expect(log.counters['net.reconnects']).toBe(1);
    expect(log.events.some((e) => e.includes('Connection restored'))).toBe(true);
    expect(module.getStats().connected).toBe(true);

    // A normal connect without a prior disconnect is not a reconnect.
    expect(invoke(hooks.ServerConnect, win.ServerConnect, win, [])).toBe('connect-result');
    expect(log.counters['net.connects']).toBe(3);
    expect(log.counters['net.reconnects']).toBe(1);

    expect(invoke(hooks.ServerReconnecting, win.ServerReconnecting, win, [])).toBe('reconnecting-result');
    expect(log.counters['net.reconnectAttempts']).toBe(1);
    expect(calls).toEqual({ connect: 3, disconnect: 1, reconnecting: 1 });
    // High-frequency events stay in the event ring; no warnings were produced.
    expect(log.warn).toHaveLength(0);
    expect(log.error).toHaveLength(0);
  });

  it('propagates base connection errors unchanged and skips observation', () => {
    const disconnectError = new Error('disconnect failed');
    const connectError = new Error('connect failed');
    const win = {
      ServerDisconnect() {
        throw disconnectError;
      },
      ServerConnect() {
        throw connectError;
      },
    };
    win.ServerSendRateLimitQueue = [{}, {}];
    const { ctx, hooks, log } = createFakeCtx(win);
    createNetworkingModule().init(ctx);

    let caughtDisconnect = null;
    try {
      invoke(hooks.ServerDisconnect, win.ServerDisconnect, win, []);
    } catch (err) {
      caughtDisconnect = err;
    }
    expect(caughtDisconnect).toBe(disconnectError);
    expect(log.counters['net.disconnects']).toBeUndefined();
    expect(log.warn).toHaveLength(0);

    let caughtConnect = null;
    try {
      invoke(hooks.ServerConnect, win.ServerConnect, win, []);
    } catch (err) {
      caughtConnect = err;
    }
    expect(caughtConnect).toBe(connectError);
    expect(log.counters['net.connects']).toBeUndefined();
  });

  it('counts and warns once when base disconnect re-enters ServerDisconnect', () => {
    const { win, hooks, log, module } = setupConnection({ queue: [{ Message: 'A' }] });
    let depth = 0;
    let nestedResult = null;
    const base = (args) => {
      if (depth === 0) {
        depth += 1;
        // Simulates R135 ForceDisconnect closing the socket, which fires the
        // socket disconnect handler synchronously and calls ServerDisconnect().
        nestedResult = invoke(hooks.ServerDisconnect, base, win, []);
      }
      win.disconnectArgs = args;
      return 'outer-result';
    };

    const result = invoke(hooks.ServerDisconnect, base, win, ['ErrorTest', true]);
    expect(result).toBe('outer-result');
    expect(nestedResult).toBe('outer-result');
    expect(depth).toBe(1);
    expect(log.counters['net.disconnects']).toBe(1);
    expect(log.warn).toHaveLength(1);
    expect(log.events.filter((e) => e.includes('Disconnected with'))).toHaveLength(1);
    expect(log.notes['net.lastDisconnectReason']).toBe('ErrorTest');
    expect(log.notes['net.lastDisconnectClose']).toBe(true);
    expect(module.getStats().connected).toBe(false);

    // A later independent disconnect is still observed.
    depth = 1;
    invoke(hooks.ServerDisconnect, base, win, []);
    expect(log.counters['net.disconnects']).toBe(2);
  });

  it('records a bounded disconnect reason without warning when nothing is at risk', () => {
    const { win, hooks, log } = setupConnection({ queue: [] });
    const longReason = `Error${'x'.repeat(400)}`;
    invoke(hooks.ServerDisconnect, win.ServerDisconnect, win, [longReason, true]);
    expect(log.warn).toHaveLength(0);
    expect(log.notes['net.lastDisconnectReason']).toBe(longReason.slice(0, 200));
    expect(log.notes['net.lastDisconnectClose']).toBe(true);

    invoke(hooks.ServerDisconnect, win.ServerDisconnect, win, [null, false]);
    expect(log.notes['net.lastDisconnectReason']).toBe(longReason.slice(0, 200));
    expect(log.notes['net.lastDisconnectClose']).toBe(false);
  });

  it('never breaks connection handling when diagnostics throw', () => {
    const throwingDiagnostics = {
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
    };
    const win = {
      ServerSendRateLimitQueue: [{}, {}],
      ServerConnect() {
        return 'c';
      },
      ServerDisconnect() {
        return 'd';
      },
      ServerReconnecting() {
        return 'r';
      },
    };
    const monitor = createConnectionMonitor({ win, diagnostics: throwingDiagnostics });

    expect(monitor.onConnect([], (a) => win.ServerConnect(...a))).toBe('c');
    expect(monitor.onDisconnect([], (a) => win.ServerDisconnect(...a))).toBe('d');
    expect(monitor.onReconnecting([], (a) => win.ServerReconnecting(...a))).toBe('r');
    expect(monitor.getStats()).toEqual({ connected: false, disconnected: true });
  });
});
