import { describe, it, expect, vi } from 'vitest';
import {
  createRenderingModule,
  renderingModules,
} from '../../src/optimisations/rendering/index.js';

function createFakeCtx({ hookResult = true } = {}) {
  const frames = new Map();
  let nextFrameId = 1;
  const win = {
    requestAnimationFrame: vi.fn((cb) => {
      const id = nextFrameId++;
      frames.set(id, cb);
      return id;
    }),
    cancelAnimationFrame: vi.fn((id) => frames.delete(id)),
    setTimeout: vi.fn(() => 1),
    clearTimeout: vi.fn(),
  };

  const counters = new Map();
  const errors = [];
  const hooks = {};
  const disposeCallbacks = [];

  const diagnostics = {
    info: vi.fn(),
    warn: vi.fn(),
    event: vi.fn(),
    counter: vi.fn((name, delta = 1) => counters.set(name, (counters.get(name) || 0) + delta)),
    note: vi.fn(),
    error: vi.fn((message, error) => errors.push({ message, error })),
  };

  const ctx = {
    win,
    hook: vi.fn((target, priority, callback) => {
      if (!hookResult) return false;
      hooks[target] = { priority, callback };
      return true;
    }),
    onDispose: vi.fn((fn) => disposeCallbacks.push(fn)),
    diagnostics,
    now: () => 777,
  };

  return {
    ctx,
    win,
    frames,
    hooks,
    counters,
    errors,
    disposeCallbacks,
    flushFrames() {
      const callbacks = Array.from(frames.values());
      frames.clear();
      for (const cb of callbacks) cb(16);
    },
  };
}

describe('rendering module', () => {
  it('exports the production modules from renderingModules', () => {
    expect(Array.isArray(renderingModules)).toBe(true);
    expect(renderingModules).toHaveLength(2);
    const [module, textModule] = renderingModules;
    expect(module.id).toBe('rendering');
    expect(typeof module.init).toBe('function');
    expect(typeof module.dispose).toBe('function');
    expect(typeof module.getStats).toBe('function');
    expect(textModule.id).toBe('rendering-text');
  });

  it('registers ChatRoomChatInputChangeHandler at priority 0', () => {
    const env = createFakeCtx();
    const module = createRenderingModule();

    expect(() => module.init(env.ctx)).not.toThrow();
    expect(env.ctx.hook).toHaveBeenCalledTimes(1);
    expect(env.ctx.hook.mock.calls[0][0]).toBe('ChatRoomChatInputChangeHandler');
    expect(env.ctx.hook.mock.calls[0][1]).toBe(0);
    expect(typeof env.ctx.hook.mock.calls[0][2]).toBe('function');
    expect(env.ctx.onDispose).toHaveBeenCalledTimes(1);
    expect(module.getStats()).toEqual({
      hookRegistered: true,
      pending: false,
      scheduled: false,
      lastPassAt: 0,
    });
  });

  it('coalesces input events through the registered hook', () => {
    const env = createFakeCtx();
    const module = createRenderingModule();
    module.init(env.ctx);

    const hook = env.hooks.ChatRoomChatInputChangeHandler;
    const textarea = { id: 'InputChat', value: 'abc' };
    const base = vi.fn();
    const secondEvent = { type: 'input', marker: 2 };

    // SDK-style invocation: next is bound to the invoking textarea.
    const invoke = (event) => {
      const next = (nextArgs) => base.call(textarea, nextArgs);
      return hook.callback.call(textarea, [event], next);
    };

    invoke({ type: 'input', marker: 1 });
    invoke(secondEvent);
    expect(base).not.toHaveBeenCalled();
    expect(module.getStats().pending).toBe(true);
    expect(module.getStats().scheduled).toBe(true);

    env.flushFrames();

    expect(base).toHaveBeenCalledTimes(1);
    expect(base.mock.instances[0]).toBe(textarea);
    expect(base.mock.calls[0][0]).toEqual([secondEvent]);
    expect(module.getStats()).toEqual({
      hookRegistered: true,
      pending: false,
      scheduled: false,
      lastPassAt: 777,
    });
  });

  it('stays active without a hook when the game function is unavailable', () => {
    const env = createFakeCtx({ hookResult: false });
    const module = createRenderingModule();

    expect(() => module.init(env.ctx)).not.toThrow();
    expect(module.getStats().hookRegistered).toBe(false);
    expect(env.ctx.onDispose).toHaveBeenCalledTimes(1);
    expect(env.ctx.diagnostics.error).not.toHaveBeenCalled();
  });

  it('cancels pending work through the onDispose callback', () => {
    const env = createFakeCtx();
    const module = createRenderingModule();
    module.init(env.ctx);

    const textarea = { value: 'x' };
    const base = vi.fn();
    env.hooks.ChatRoomChatInputChangeHandler.callback.call(
      textarea,
      [{ type: 'input' }],
      (nextArgs) => base.call(textarea, nextArgs),
    );
    expect(module.getStats().pending).toBe(true);
    expect(env.frames.size).toBe(1);

    // The core registry runs onDispose callbacks during module disposal.
    for (const fn of env.disposeCallbacks) fn();

    expect(env.win.cancelAnimationFrame).toHaveBeenCalledTimes(1);
    expect(env.frames.size).toBe(0);
    expect(module.getStats()).toEqual({
      hookRegistered: true,
      pending: false,
      scheduled: false,
      lastPassAt: 0,
    });

    env.flushFrames();
    expect(base).not.toHaveBeenCalled();
  });

  it('dispose cancels pending work and resets stats', () => {
    const env = createFakeCtx();
    const module = createRenderingModule();
    module.init(env.ctx);

    const textarea = { value: 'x' };
    const base = vi.fn();
    env.hooks.ChatRoomChatInputChangeHandler.callback.call(
      textarea,
      [{ type: 'input' }],
      (nextArgs) => base.call(textarea, nextArgs),
    );

    module.dispose();

    expect(env.win.cancelAnimationFrame).toHaveBeenCalledTimes(1);
    expect(module.getStats()).toEqual({
      hookRegistered: false,
      pending: false,
      scheduled: false,
      lastPassAt: 0,
    });
    env.flushFrames();
    expect(base).not.toHaveBeenCalled();
  });

  it('can be initialised again after dispose', () => {
    const env = createFakeCtx();
    const module = createRenderingModule();
    module.init(env.ctx);
    module.dispose();
    expect(() => module.init(env.ctx)).not.toThrow();
    expect(module.getStats().hookRegistered).toBe(true);
  });

  it('passes ctx.compat to the coalescer and delegates synchronously when not exclusive', () => {
    const env = createFakeCtx();
    env.ctx.compat = { isTargetExclusive: vi.fn(() => false) };
    const module = createRenderingModule();
    module.init(env.ctx);

    const hook = env.hooks.ChatRoomChatInputChangeHandler;
    const textarea = { id: 'InputChat', value: 'abc' };
    const base = vi.fn(() => 'sync');
    const invoke = (event) => {
      const next = (nextArgs) => base.call(textarea, nextArgs);
      return hook.callback.call(textarea, [event], next);
    };

    expect(invoke({ type: 'input', marker: 1 })).toBe('sync');
    expect(invoke({ type: 'input', marker: 2 })).toBe('sync');
    expect(base).toHaveBeenCalledTimes(2);
    expect(env.frames.size).toBe(0);
    expect(env.ctx.compat.isTargetExclusive).toHaveBeenCalledWith('ChatRoomChatInputChangeHandler');
  });

  it('does not throw when the hook manager throws during init', () => {
    const env = createFakeCtx();
    env.ctx.hook.mockImplementation(() => {
      throw new Error('hook manager failed');
    });
    const module = createRenderingModule();

    expect(() => module.init(env.ctx)).not.toThrow();
    expect(env.ctx.diagnostics.error).toHaveBeenCalledTimes(1);
    expect(module.getStats().hookRegistered).toBe(false);
  });
});
