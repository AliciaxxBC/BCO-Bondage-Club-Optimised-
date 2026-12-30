import { describe, expect, it, vi } from 'vitest';
import { createHookManager, isFunctionPath, resolvePath, HOOK_POLICIES } from '../../src/core/hooks.js';

function makeDiagnostics() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    event: vi.fn(),
    counter: vi.fn(),
    note: vi.fn(),
  };
}

function makeApi({ throwOnHook = false } = {}) {
  const registrations = [];
  const removed = [];
  const api = {
    registrations,
    removed,
    hookFunction: vi.fn((target, priority, hook) => {
      if (throwOnHook) throw new Error('SDK refused hook');
      const record = { target, priority, hook, active: true };
      registrations.push(record);
      return vi.fn(() => {
        record.active = false;
        removed.push(target);
      });
    }),
  };
  return api;
}

describe('function path helpers', () => {
  it('resolves plain and dotted paths', () => {
    const win = { A: () => 1, Nested: { B: () => 2, Value: 3 } };
    expect(isFunctionPath(win, 'A')).toBe(true);
    expect(isFunctionPath(win, 'Nested.B')).toBe(true);
    expect(isFunctionPath(win, 'Nested.Value')).toBe(false);
    expect(isFunctionPath(win, 'Missing')).toBe(false);
    expect(isFunctionPath(win, 'Nested.Missing.Deep')).toBe(false);
    expect(isFunctionPath(null, 'A')).toBe(false);
    expect(resolvePath(win, 'Nested.B').found).toBe(true);
  });
});

describe('createHookManager', () => {
  it('skips missing targets without calling the SDK and logs once', () => {
    const win = {};
    const api = makeApi();
    const diagnostics = makeDiagnostics();
    const manager = createHookManager({ win, api, diagnostics });

    expect(manager.hook('ChatRoomAppendChat', 0, () => 1, 'm1')).toBe(false);
    expect(manager.hook('ChatRoomAppendChat', 0, () => 1, 'm2')).toBe(false);
    expect(manager.hook('Nope.NotThere', 0, () => 1)).toBe(false);

    expect(api.hookFunction).not.toHaveBeenCalled();
    expect(diagnostics.counter).toHaveBeenCalledWith('hooks.skipped');
    expect(diagnostics.info).toHaveBeenCalledTimes(2);
    expect(diagnostics.info.mock.calls[0][0]).toContain('ChatRoomAppendChat');
    expect(manager.size()).toBe(0);
  });

  it('rejects invalid hook arguments', () => {
    const api = makeApi();
    const diagnostics = makeDiagnostics();
    const manager = createHookManager({ win: { Fn() {} }, api, diagnostics });
    expect(manager.hook('', 0, () => 1)).toBe(false);
    expect(manager.hook('Fn', Number.NaN, () => 1)).toBe(false);
    expect(manager.hook('Fn', 0, null)).toBe(false);
    expect(diagnostics.counter).toHaveBeenCalledWith('hooks.invalid');
    expect(api.hookFunction).not.toHaveBeenCalled();
  });

  it('registers through the SDK, preserves context/args/result, and passes next once', () => {
    const win = { Game: { Append() {} } };
    const api = makeApi();
    const diagnostics = makeDiagnostics();
    const manager = createHookManager({ win, api, diagnostics });
    const context = { tag: 'ctx' };
    const result = { appended: true };
    const next = vi.fn(() => result);
    const callback = vi.fn(function (args, nextFn) {
      expect(this).toBe(context);
      expect(args).toEqual(['x', 2]);
      return nextFn(args);
    });

    expect(manager.hook('Game.Append', 7, callback, 'chat')).toBe(true);
    expect(api.hookFunction).toHaveBeenCalledTimes(1);
    const registration = api.registrations[0];
    expect(registration.target).toBe('Game.Append');
    expect(registration.priority).toBe(7);
    expect(manager.size()).toBe(1);

    const returned = registration.hook.call(context, ['x', 2], next);
    expect(returned).toBe(result);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(['x', 2]);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(diagnostics.error).not.toHaveBeenCalled();
  });

  it('allows a hook to filter by returning without calling next', () => {
    const api = makeApi();
    const manager = createHookManager({ win: { Filter: () => {} }, api, diagnostics: makeDiagnostics() });
    manager.hook('Filter', 1, () => 'blocked', 'm1');
    const wrapped = api.registrations[0].hook;
    const next = vi.fn(() => 'base');
    expect(wrapped.call(null, [], next)).toBe('blocked');
    expect(next).not.toHaveBeenCalled();
  });

  it('disables a callback that throws before next, still runs the base function, and reports once', () => {
    const api = makeApi();
    const diagnostics = makeDiagnostics();
    const manager = createHookManager({ win: { Chat: () => {} }, api, diagnostics });
    const error = new Error('callback bug');
    const callback = vi.fn(() => { throw error; });
    manager.hook('Chat', 0, callback, 'mod-a');
    const wrapped = api.registrations[0].hook;
    const next = vi.fn(() => 'base-result');

    expect(wrapped.call(null, [1], next)).toBe('base-result');
    expect(next).toHaveBeenCalledTimes(1);
    expect(diagnostics.error).toHaveBeenCalledTimes(1);
    expect(diagnostics.error).toHaveBeenCalledWith(expect.stringContaining("Hook 'Chat' failed"), error);
    expect(diagnostics.counter).toHaveBeenCalledWith('hooks.errors');

    // The central registry records the failure/lifecycle state.
    expect(manager.describe()).toEqual([
      expect.objectContaining({
        owner: 'BCO',
        module: 'mod-a',
        target: 'Chat',
        lifecycle: 'disabled',
        failure: 'callback bug',
        cleanup: 'sdk-remover',
        purpose: expect.stringContaining('Unregistered'),
        dependencies: [],
      }),
    ]);

    // Second call: BCO callback is bypassed, base still runs, no extra error.
    expect(wrapped.call(null, [2], next)).toBe('base-result');
    expect(callback).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(2);
    expect(diagnostics.error).toHaveBeenCalledTimes(1);
  });

  it('returns the base result when a callback throws after next was called', () => {
    const api = makeApi();
    const diagnostics = makeDiagnostics();
    const manager = createHookManager({ win: { Chat: () => {} }, api, diagnostics });
    const callback = vi.fn((args, next) => {
      next(args);
      throw new Error('post-processing bug');
    });
    manager.hook('Chat', 0, callback, 'mod-a');
    const wrapped = api.registrations[0].hook;
    const next = vi.fn(() => 'base-result');

    expect(wrapped.call(null, [1], next)).toBe('base-result');
    expect(next).toHaveBeenCalledTimes(1);
    expect(diagnostics.error).toHaveBeenCalledTimes(1);
  });

  it('rethrows base-game errors unchanged and keeps the hook enabled', () => {
    const api = makeApi();
    const diagnostics = makeDiagnostics();
    const manager = createHookManager({ win: { Chat: () => {} }, api, diagnostics });
    const callback = vi.fn((args, next) => next(args));
    manager.hook('Chat', 0, callback, 'mod-a');
    const wrapped = api.registrations[0].hook;
    const baseError = new Error('base game exploded');
    const next = vi.fn(() => { throw baseError; });

    expect(() => wrapped.call(null, [1], next)).toThrow(baseError);
    expect(diagnostics.error).not.toHaveBeenCalled();
    expect(diagnostics.counter).not.toHaveBeenCalledWith('hooks.errors');

    // The hook remains active for later calls.
    const nextOk = vi.fn(() => 'ok');
    expect(wrapped.call(null, [2], nextOk)).toBe('ok');
    expect(callback).toHaveBeenCalledTimes(2);
  });

  it('light hooks call the callback with the real next once and preserve this/args/result without tracking state', () => {
    const win = { Chat: () => {} };
    const api = makeApi();
    const diagnostics = makeDiagnostics();
    const manager = createHookManager({ win, api, diagnostics, lightHooks: true });
    const context = { tag: 'light-ctx' };
    const result = { light: true };
    const next = vi.fn(() => result);
    let receivedNext = null;
    const callback = vi.fn(function (args, nextFn) {
      expect(this).toBe(context);
      expect(args).toEqual(['a', 2]);
      receivedNext = nextFn;
      return nextFn(args);
    });

    expect(manager.hook('Chat', 0, callback, 'm1')).toBe(true);
    const wrapped = api.registrations[0].hook;
    expect(wrapped.call(context, ['a', 2], next)).toBe(result);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(receivedNext).toBe(next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(['a', 2]);
    expect(diagnostics.error).not.toHaveBeenCalled();
    expect(diagnostics.counter).not.toHaveBeenCalledWith('hooks.errors');
  });

  it('light hooks allow a guarded fast path and keep base errors propagating unchanged', () => {
    const api = makeApi();
    const diagnostics = makeDiagnostics();
    const manager = createHookManager({ win: { Chat: () => {} }, api, diagnostics, lightHooks: true });
    let mode = 'next';
    manager.hook(
      'Chat',
      1,
      (args, nextFn) => (mode === 'skip' ? 'fast-result' : nextFn(args)),
      'm1',
    );
    const wrapped = api.registrations[0].hook;

    const skipNext = vi.fn(() => 'base');
    mode = 'skip';
    expect(wrapped.call(null, [], skipNext)).toBe('fast-result');
    expect(skipNext).not.toHaveBeenCalled();

    mode = 'next';
    const baseError = new Error('base failed');
    const throwingNext = vi.fn(() => { throw baseError; });
    expect(() => wrapped.call(null, [1], throwingNext)).toThrow(baseError);
    expect(diagnostics.error).not.toHaveBeenCalled();
    expect(diagnostics.counter).not.toHaveBeenCalledWith('hooks.errors');
    expect(manager.describe()[0].lifecycle).toBe('active');

    // The hook remains active for the next call.
    const okNext = vi.fn(() => 'ok');
    expect(wrapped.call(null, [2], okNext)).toBe('ok');
    expect(okNext).toHaveBeenCalledTimes(1);
  });

  it('light hooks do not add central callback error isolation (callbacks must self-isolate)', () => {
    const api = makeApi();
    const diagnostics = makeDiagnostics();
    const manager = createHookManager({ win: { Chat: () => {} }, api, diagnostics, lightHooks: true });
    const next = vi.fn(() => 'base');
    manager.hook('Chat', 0, () => { throw new Error('unisolated callback bug'); }, 'm1');
    const wrapped = api.registrations[0].hook;
    expect(() => wrapped.call(null, [], next)).toThrow('unisolated callback bug');
    expect(next).not.toHaveBeenCalled();
    expect(diagnostics.error).not.toHaveBeenCalled();
    expect(manager.describe()[0].lifecycle).toBe('active');
  });

  it('catches SDK registration failures without throwing', () => {
    const api = makeApi({ throwOnHook: true });
    const diagnostics = makeDiagnostics();
    const manager = createHookManager({ win: { Chat: () => {} }, api, diagnostics });
    expect(manager.hook('Chat', 0, () => 1, 'm')).toBe(false);
    expect(diagnostics.counter).toHaveBeenCalledWith('hooks.failed');
    expect(diagnostics.warn).toHaveBeenCalledTimes(1);
    expect(manager.size()).toBe(0);
  });

  it('enforces one hook per target and records central ownership metadata', () => {
    const win = { ChatRoomAppendChat() {}, fragmentText() {} };
    const api = makeApi();
    const diagnostics = makeDiagnostics();
    const manager = createHookManager({ win, api, diagnostics });

    expect(manager.hook('ChatRoomAppendChat', -10000, (args, next) => next(args), 'chat-retention')).toBe(true);
    // Duplicate target (same or different module) is rejected, not wrapped twice.
    expect(manager.hook('ChatRoomAppendChat', 0, (args, next) => next(args), 'chat-retention')).toBe(false);
    expect(manager.hook('ChatRoomAppendChat', 0, (args, next) => next(args), 'memory')).toBe(false);
    expect(manager.size()).toBe(1);
    expect(api.hookFunction).toHaveBeenCalledTimes(1);
    expect(diagnostics.counter).toHaveBeenCalledWith('hooks.conflicts');
    expect(diagnostics.event).toHaveBeenCalledWith(expect.stringContaining('Hook conflict'));

    // A module that does not own a policy target is rejected; the owner is accepted.
    expect(manager.hook('fragmentText', 0, (args, next) => next(args), 'chat-retention')).toBe(false);
    expect(manager.hook('fragmentText', 0, (args, next) => next(args), 'rendering-text')).toBe(true);
    expect(manager.size()).toBe(2);

    expect(HOOK_POLICIES.ChatRoomAppendChat.module).toBe('chat-retention');
    expect(manager.describe()).toEqual([
      expect.objectContaining({
        owner: 'BCO',
        module: 'chat-retention',
        target: 'ChatRoomAppendChat',
        priority: -10000,
        purpose: expect.stringContaining('Retire or protect'),
        dependencies: [],
        lifecycle: 'active',
        failure: null,
        cleanup: 'sdk-remover',
      }),
      expect.objectContaining({
        owner: 'BCO',
        module: 'rendering-text',
        target: 'fragmentText',
        priority: 0,
        purpose: expect.stringContaining('wrapped text'),
        dependencies: ['MainCanvas'],
        lifecycle: 'active',
        failure: null,
        cleanup: 'sdk-remover',
      }),
    ]);

    manager.removeModule('chat-retention');
    expect(manager.describe().map((entry) => entry.target)).toEqual(['fragmentText']);
  });

  it('removes hooks per module and all together, tolerating remover errors', () => {
    const api = makeApi();
    const diagnostics = makeDiagnostics();
    const manager = createHookManager({ win: { A: () => {}, B: () => {}, C: () => {} }, api, diagnostics });
    manager.hook('A', 0, () => {}, 'm1');
    manager.hook('B', 0, () => {}, 'm2');
    manager.hook('C', 0, () => {}, 'm1');
    expect(manager.size()).toBe(3);

    manager.removeModule('m1');
    expect(manager.size()).toBe(1);
    expect(api.removed).toEqual(['C', 'A']);

    manager.removeModule('m2');
    expect(manager.size()).toBe(0);

    // Register a hook whose SDK remover throws, then confirm removeAll tolerates it.
    const realHookFunction = api.hookFunction;
    api.hookFunction = vi.fn(() => () => { throw new Error('remover failed'); });
    manager.hook('B', 0, () => {}, 'm4');
    api.hookFunction = realHookFunction;
    expect(() => manager.removeAll()).not.toThrow();
    expect(manager.size()).toBe(0);
    expect(diagnostics.event).toHaveBeenCalledWith(expect.stringContaining('Hook removal failed'));
  });
});
