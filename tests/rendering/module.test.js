import { describe, it, expect, vi } from 'vitest';
import { renderingModules } from '../../src/optimisations/rendering/index.js';

function createFakeCtx() {
  const hooks = {};
  const disposeCallbacks = [];
  const diagnostics = {
    info: vi.fn(),
    warn: vi.fn(),
    event: vi.fn(),
    counter: vi.fn(),
    note: vi.fn(),
    error: vi.fn(),
  };
  const win = {
    requestAnimationFrame: vi.fn(),
    setTimeout: vi.fn(),
    clearTimeout: vi.fn(),
  };
  const ctx = {
    win,
    caches: null,
    compat: null,
    diagnostics,
    now: () => 777,
    hook: vi.fn((target, priority, callback) => {
      hooks[target] = { priority, callback };
      return true;
    }),
    onDispose: vi.fn((fn) => disposeCallbacks.push(fn)),
  };
  return { ctx, win, hooks, diagnostics, disposeCallbacks };
}

describe('rendering production modules', () => {
  it('exports only the rendering-text production module', () => {
    expect(Array.isArray(renderingModules)).toBe(true);
    expect(renderingModules).toHaveLength(1);
    const [textModule] = renderingModules;
    expect(textModule.id).toBe('rendering-text');
    expect(typeof textModule.init).toBe('function');
    expect(typeof textModule.dispose).toBe('function');
    expect(typeof textModule.getStats).toBe('function');
  });

  it('does not hook ChatRoomChatInputChangeHandler or schedule animation frames', () => {
    const env = createFakeCtx();
    for (const module of renderingModules) {
      expect(() => module.init(env.ctx)).not.toThrow();
    }
    expect(Object.keys(env.hooks).sort()).toEqual(['GetWrapTextSize', 'fragmentText']);
    expect(env.hooks.fragmentText.priority).toBe(0);
    expect(env.hooks.GetWrapTextSize.priority).toBe(0);
    expect(env.hooks.ChatRoomChatInputChangeHandler).toBeUndefined();
    expect(env.win.requestAnimationFrame).not.toHaveBeenCalled();
    expect(env.win.setTimeout).not.toHaveBeenCalled();
    expect(env.ctx.onDispose).toHaveBeenCalledTimes(renderingModules.length);
    expect(env.diagnostics.error).not.toHaveBeenCalled();
  });

  it('disposes the text-wrap module cleanly', () => {
    const env = createFakeCtx();
    for (const module of renderingModules) {
      module.init(env.ctx);
    }
    for (const module of renderingModules) {
      expect(() => module.dispose()).not.toThrow();
    }
    const stats = renderingModules[0].getStats();
    expect(stats.hookRegistered).toBe(false);
    expect(stats.wrapSizeHookRegistered).toBe(false);
  });
});
