import { describe, expect, it, vi } from 'vitest';
import { createRegistry } from '../../src/core/registry.js';

function makeDiagnostics() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    event: vi.fn(),
    counter: vi.fn(),
    note: vi.fn(),
    snapshot: vi.fn(() => ({ counters: {}, state: {}, events: [] })),
  };
}

function makeHookManager() {
  return {
    hook: vi.fn(() => true),
    removeModule: vi.fn(),
    removeAll: vi.fn(),
    size: vi.fn(() => 0),
  };
}

describe('createRegistry', () => {
  it('rejects invalid modules and duplicate ids', () => {
    const diagnostics = makeDiagnostics();
    const registry = createRegistry({
      win: {}, api: {}, diagnostics, hookManager: makeHookManager(),
    });
    expect(registry.register(null)).toBe(false);
    expect(registry.register({ id: '', init() {} })).toBe(false);
    expect(registry.register({ id: 'no-init' })).toBe(false);
    expect(registry.register({ id: 'ok', init() {} })).toBe(true);
    expect(registry.register({ id: 'ok', init() {} })).toBe(false);
    expect(diagnostics.warn).toHaveBeenCalledTimes(4);
    expect(registry.list().map((m) => m.id)).toEqual(['ok']);
  });

  it('creates a context whose hooks carry the module id', () => {
    const hookManager = makeHookManager();
    const diagnostics = makeDiagnostics();
    const win = { marker: true };
    const api = { marker: 'api' };
    const registry = createRegistry({ win, api, diagnostics, hookManager });
    let capturedCtx;
    registry.register({
      id: 'mod-a',
      init(ctx) { capturedCtx = ctx; },
    });
    const result = registry.initAll();
    expect(result).toEqual([{ id: 'mod-a', status: 'active', stats: null }]);
    expect(capturedCtx.win).toBe(win);
    expect(capturedCtx.api).toBe(api);
    expect(capturedCtx.diagnostics).toBe(diagnostics);
    expect(typeof capturedCtx.now()).toBe('number');
    capturedCtx.hook('Some.Fn', 3, () => 1);
    expect(hookManager.hook).toHaveBeenCalledWith('Some.Fn', 3, expect.any(Function), 'mod-a');
  });

  it('isolates a failing module and keeps later modules running', () => {
    const hookManager = makeHookManager();
    const diagnostics = makeDiagnostics();
    const registry = createRegistry({
      win: {}, api: {}, diagnostics, hookManager,
    });
    const order = [];
    let cleanupRan = false;
    const failingError = new Error('init failed');
    registry.register({
      id: 'first',
      init(ctx) {
        order.push('first:init');
        ctx.hook('A', 0, () => {});
      },
    });
    registry.register({
      id: 'bad',
      init(ctx) {
        order.push('bad:init');
        ctx.hook('B', 0, () => {});
        ctx.onDispose(() => { cleanupRan = true; });
        throw failingError;
      },
      dispose: vi.fn(),
    });
    registry.register({
      id: 'last',
      init() { order.push('last:init'); },
      getStats: () => ({ value: 42 }),
    });

    const list = registry.initAll();
    expect(order).toEqual(['first:init', 'bad:init', 'last:init']);
    expect(list.map((m) => [m.id, m.status])).toEqual([
      ['first', 'active'],
      ['bad', 'failed'],
      ['last', 'active'],
    ]);
    expect(list[2].stats).toEqual({ value: 42 });
    expect(list[1].stats).toBeNull();
    expect(diagnostics.error).toHaveBeenCalledWith(expect.stringContaining("Module 'bad'"), failingError);
    expect(diagnostics.counter).toHaveBeenCalledWith('modules.failed');
    expect(hookManager.removeModule).toHaveBeenCalledWith('bad');
    expect(hookManager.removeModule).not.toHaveBeenCalledWith('first');
    expect(cleanupRan).toBe(true);
  });

  it('disposes modules in reverse order, runs cleanups, and is idempotent', () => {
    const hookManager = makeHookManager();
    const diagnostics = makeDiagnostics();
    const registry = createRegistry({
      win: {}, api: {}, diagnostics, hookManager,
    });
    const order = [];
    registry.register({
      id: 'a',
      init(ctx) { ctx.onDispose(() => order.push('a:cleanup')); },
      dispose() { order.push('a:dispose'); },
    });
    registry.register({
      id: 'b',
      init(ctx) {
        ctx.onDispose(() => order.push('b:cleanup-1'));
        ctx.onDispose(() => order.push('b:cleanup-2'));
      },
      dispose() { order.push('b:dispose'); },
    });
    registry.register({
      id: 'c',
      init() {},
      dispose() { throw new Error('dispose bug'); },
    });
    registry.initAll();
    registry.disposeAll();
    expect(order).toEqual(['b:dispose', 'b:cleanup-2', 'b:cleanup-1', 'a:dispose', 'a:cleanup']);
    expect(hookManager.removeModule).toHaveBeenCalledWith('a');
    expect(hookManager.removeModule).toHaveBeenCalledWith('b');
    expect(hookManager.removeModule).toHaveBeenCalledWith('c');
    expect(diagnostics.event).toHaveBeenCalledWith("Dispose failed for module 'c'.");
    expect(registry.list().every((m) => m.status === 'disposed')).toBe(true);

    const disposeCalls = hookManager.removeModule.mock.calls.length;
    registry.disposeAll();
    expect(hookManager.removeModule.mock.calls.length).toBe(disposeCalls);
  });

  it('hides stats for modules that throw from getStats and reports pending before init', () => {
    const registry = createRegistry({
      win: {}, api: {}, diagnostics: makeDiagnostics(), hookManager: makeHookManager(),
    });
    registry.register({ id: 'pending', init() {} });
    expect(registry.list()).toEqual([{ id: 'pending', status: 'pending', stats: null }]);
    registry.register({
      id: 'bad-stats',
      init() {},
      getStats() { throw new Error('stats bug'); },
    });
    registry.initAll();
    expect(registry.list().find((m) => m.id === 'bad-stats')).toEqual({
      id: 'bad-stats', status: 'active', stats: null,
    });
  });
});
