import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BCO_LIMITS } from '../../src/shared/constants.js';

const mocks = vi.hoisted(() => ({
  factory: null,
  calls: [],
}));

vi.mock('../../src/optimisations/images/index.js', () => ({
  createImageWarmController: (options) => {
    mocks.calls.push(options);
    return mocks.factory(options);
  },
}));

import {
  WARMUP_PRIORITY,
  WARMUP_TARGET,
  createWarmupModule,
  warmupModules,
} from '../../src/optimisations/warmup/index.js';

const BASE_STATS = {
  started: false,
  unavailable: false,
  pending: 0,
  warmed: 0,
  loaded: 0,
  failed: 0,
  timedOut: 0,
  skippedExisting: 0,
  skippedBudget: 0,
  deferred: 0,
  errors: 0,
  estimatedLoadedBytes: 0,
  trackLimit: BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES,
  tracked: 0,
  maxEstimatedBytes: BCO_LIMITS.IMAGE_WARM_MAX_ESTIMATED_BYTES,
};

function makeController(overrides = {}) {
  const stats = { ...BASE_STATS, ...(overrides.stats || {}) };
  return {
    enqueue: vi.fn((urls) => (overrides.enqueueResult !== undefined ? overrides.enqueueResult : urls.length)),
    start: vi.fn(),
    clearPending: vi.fn(),
    dispose: vi.fn(),
    getStats: vi.fn(() => stats),
    ...overrides,
  };
}

function makeAsset(name, options = {}) {
  return {
    Name: name,
    DynamicGroupName: options.groupName ?? 'Cloth',
    Group: { Name: options.fallbackGroupName ?? 'Cloth', Family: 'Female3DCG' },
    DynamicPreviewImage: options.dynamicPreviewImage ?? (() => ''),
  };
}

function makeWin(overrides = {}) {
  return {
    CurrentModule: 'Character',
    CurrentScreen: 'Appearance',
    DialogInventory: [
      { Asset: makeAsset('Hoodie') },
      { Asset: makeAsset('Dress', { groupName: 'ClothLower' }) },
    ],
    AssetGetPreviewPath: vi.fn(
      (A) => `Assets/${A.Group?.Family || 'Female3DCG'}/${A.DynamicGroupName || A.Group?.Name}/Preview`,
    ),
    CharacterAppearanceItemIsHidden: vi.fn(() => false),
    ...overrides,
  };
}

function createCtx(win, options = {}) {
  const hooks = {};
  const disposeFns = [];
  const errors = [];
  const diagnostics = {
    info: vi.fn(),
    warn: vi.fn(),
    event: vi.fn(),
    counter: vi.fn(),
    note: vi.fn(),
    error: vi.fn((message, error) => errors.push({ message, error })),
  };
  const ctx = {
    win,
    caches: options.caches,
    hook: vi.fn((target, priority, callback) => {
      if (options.hookOutcome === 'throw') throw new Error('hook registration failed');
      if (options.hookOutcome === false) return false;
      hooks[target] = { priority, callback };
      return true;
    }),
    onDispose: vi.fn((fn) => disposeFns.push(fn)),
    diagnostics,
    now: () => 0,
  };
  return { ctx, hooks, disposeFns, diagnostics, errors };
}

function invoke(callback, args, base, thisArg) {
  const next = (nextArgs) => base.apply(thisArg, nextArgs);
  return callback.call(thisArg, args, next);
}

beforeEach(() => {
  mocks.calls.length = 0;
  mocks.factory = () => makeController();
});

describe('warmup module shape and init', () => {
  it('exports one production module with the contract shape', () => {
    expect(Array.isArray(warmupModules)).toBe(true);
    expect(warmupModules).toHaveLength(1);
    const [mod] = warmupModules;
    expect(mod.id).toBe('warmup');
    expect(typeof mod.init).toBe('function');
    expect(typeof mod.dispose).toBe('function');
    expect(typeof mod.clearCache).toBe('function');
    expect(typeof mod.getStats).toBe('function');
    expect(WARMUP_TARGET).toBe('DialogInventoryBuild');
    expect(WARMUP_PRIORITY).toBe(0);
    expect(createWarmupModule().getStats()).toEqual({ hookRegistered: false, ...BASE_STATS });
  });

  it('creates the image warm controller with win and caches and registers the hook', () => {
    const win = makeWin();
    const caches = { register: vi.fn() };
    const { ctx } = createCtx(win, { caches });
    const controller = makeController();
    mocks.factory = () => controller;
    const module = createWarmupModule();

    expect(() => module.init(ctx)).not.toThrow();
    expect(mocks.calls).toHaveLength(1);
    expect(mocks.calls[0]).toEqual({ win, cacheManager: caches });
    expect(ctx.hook).toHaveBeenCalledTimes(1);
    expect(ctx.hook.mock.calls[0][0]).toBe('DialogInventoryBuild');
    expect(ctx.hook.mock.calls[0][1]).toBe(0);
    expect(typeof ctx.hook.mock.calls[0][2]).toBe('function');
    expect(ctx.onDispose).toHaveBeenCalledTimes(1);
    expect(module.getStats()).toEqual({ hookRegistered: true, ...BASE_STATS });
  });

  it('passes null cacheManager when ctx.caches is absent', () => {
    const win = makeWin();
    const { ctx } = createCtx(win);
    const module = createWarmupModule();
    module.init(ctx);
    expect(mocks.calls[0]).toEqual({ win, cacheManager: null });
  });

  it('records hookRegistered false when ctx.hook rejects or throws without failing init', () => {
    const win = makeWin();
    const envFalse = createCtx(win, { hookOutcome: false });
    const moduleA = createWarmupModule();
    expect(() => moduleA.init(envFalse.ctx)).not.toThrow();
    expect(moduleA.getStats().hookRegistered).toBe(false);
    expect(envFalse.diagnostics.error).not.toHaveBeenCalled();

    const envThrow = createCtx(win, { hookOutcome: 'throw' });
    const moduleB = createWarmupModule();
    expect(() => moduleB.init(envThrow.ctx)).not.toThrow();
    expect(moduleB.getStats().hookRegistered).toBe(false);
    expect(envThrow.diagnostics.error).toHaveBeenCalledTimes(1);
    expect(envThrow.errors[0].message).toContain('DialogInventoryBuild');
  });

  it('reports and recovers if the controller factory throws', () => {
    const win = makeWin();
    const { ctx, disposeFns } = createCtx(win);
    mocks.factory = () => {
      throw new Error('controller failed');
    };
    const module = createWarmupModule();
    expect(() => module.init(ctx)).not.toThrow();
    expect(ctx.diagnostics.error).toHaveBeenCalledTimes(1);
    expect(ctx.hook).not.toHaveBeenCalled();
    expect(disposeFns).toHaveLength(0);
    expect(module.getStats()).toEqual({ hookRegistered: false, ...BASE_STATS });
  });

  it('init with no context or window never throws', () => {
    const module = createWarmupModule();
    expect(() => module.init(null)).not.toThrow();
    expect(mocks.calls[0]).toEqual({ win: null, cacheManager: null });
    expect(module.getStats().hookRegistered).toBe(false);
    expect(() => module.dispose()).not.toThrow();
  });
});

describe('warmup hook behaviour', () => {
  it('calls next once with the same args, preserves this, and returns the base result', () => {
    const win = makeWin();
    const { ctx, hooks } = createCtx(win);
    const module = createWarmupModule();
    module.init(ctx);
    const callback = hooks.DialogInventoryBuild.callback;

    const baseResult = { ok: true };
    let received = null;
    const base = vi.fn(function (...receivedArgs) {
      expect(this).toBe(thisArg);
      received = receivedArgs;
      return baseResult;
    });
    const thisArg = { token: 'this' };
    const args = [{ CharacterID: 'C' }, { Name: 'Cloth' }, true];
    const result = invoke(callback, args, base, thisArg);

    expect(result).toBe(baseResult);
    expect(received).toEqual(args);
    expect(base).toHaveBeenCalledTimes(1);
    expect(module.getStats().hookRegistered).toBe(true);
  });

  it('runs warming only after the base returns, with selection order and a single start', () => {
    const win = makeWin();
    const order = [];
    const controller = makeController();
    controller.enqueue = vi.fn((urls) => {
      order.push('enqueue');
      return urls.length;
    });
    controller.start = vi.fn(() => order.push('start'));
    mocks.factory = () => controller;

    const { ctx, hooks } = createCtx(win);
    const module = createWarmupModule();
    module.init(ctx);
    const callback = hooks.DialogInventoryBuild.callback;
    const base = vi.fn(() => {
      order.push('base');
      return 'result';
    });

    const result = invoke(callback, [{ CharacterID: 'C1' }], base);
    expect(result).toBe('result');
    expect(base).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['base', 'enqueue', 'start']);
    expect(controller.enqueue).toHaveBeenCalledTimes(1);
    expect(controller.enqueue).toHaveBeenCalledWith([
      'Assets/Female3DCG/Cloth/Preview/Hoodie.png',
      'Assets/Female3DCG/ClothLower/Preview/Dress.png',
    ]);
    expect(controller.start).toHaveBeenCalledTimes(1);
  });

  it('does not call start when the controller adds no new URLs', () => {
    const win = makeWin();
    const controller = makeController({ enqueueResult: 0 });
    mocks.factory = () => controller;
    const { ctx, hooks } = createCtx(win);
    const module = createWarmupModule();
    module.init(ctx);

    const result = invoke(hooks.DialogInventoryBuild.callback, [{}], () => 'ok');
    expect(result).toBe('ok');
    expect(controller.enqueue).toHaveBeenCalledTimes(1);
    expect(controller.start).not.toHaveBeenCalled();
  });

  it('does not warm when DialogInventory is empty or not an array', () => {
    for (const bad of [[], null, undefined, {}, 'nope']) {
      const win = makeWin({ DialogInventory: bad });
      mocks.calls.length = 0;
      const controller = makeController();
      mocks.factory = () => controller;
      const { ctx, hooks } = createCtx(win);
      const module = createWarmupModule();
      module.init(ctx);
      const result = invoke(hooks.DialogInventoryBuild.callback, [{}], () => 'r');
      expect(result).toBe('r');
      expect(controller.enqueue).not.toHaveBeenCalled();
      expect(controller.start).not.toHaveBeenCalled();
    }
  });

  it('only warms on the Character/Appearance screen', () => {
    for (const overrides of [
      { CurrentModule: 'Room', CurrentScreen: 'Appearance' },
      { CurrentModule: 'Character', CurrentScreen: 'Wardrobe' },
      { CurrentModule: undefined, CurrentScreen: 'Appearance' },
      { CurrentModule: 'Character', CurrentScreen: undefined },
    ]) {
      const win = makeWin(overrides);
      const controller = makeController();
      mocks.factory = () => controller;
      const { ctx, hooks } = createCtx(win);
      const module = createWarmupModule();
      module.init(ctx);
      const result = invoke(hooks.DialogInventoryBuild.callback, [{}], () => 'r');
      expect(result).toBe('r');
      expect(controller.enqueue).not.toHaveBeenCalled();
    }
  });

  it('skips warming when AssetGetPreviewPath or the inventory helper is unavailable', () => {
    const winMissingHelper = makeWin({ AssetGetPreviewPath: undefined });
    const controllerA = makeController();
    mocks.factory = () => controllerA;
    const envA = createCtx(winMissingHelper);
    const moduleA = createWarmupModule();
    moduleA.init(envA.ctx);
    expect(invoke(envA.hooks.DialogInventoryBuild.callback, [{}], () => 'a')).toBe('a');
    expect(controllerA.enqueue).not.toHaveBeenCalled();

    const winMissingHidden = makeWin({ CharacterAppearanceItemIsHidden: undefined });
    const controllerB = makeController();
    mocks.factory = () => controllerB;
    const envB = createCtx(winMissingHidden);
    const moduleB = createWarmupModule();
    moduleB.init(envB.ctx);
    expect(invoke(envB.hooks.DialogInventoryBuild.callback, [{}], () => 'b')).toBe('b');
    expect(controllerB.enqueue).toHaveBeenCalledTimes(1);
  });

  it('skips hidden items in the hook selection', () => {
    const win = makeWin({
      DialogInventory: [
        { Asset: makeAsset('Hidden') },
        { Asset: makeAsset('Visible') },
      ],
      CharacterAppearanceItemIsHidden: vi.fn((name) => name === 'Hidden'),
    });
    const controller = makeController();
    mocks.factory = () => controller;
    const { ctx, hooks } = createCtx(win);
    const module = createWarmupModule();
    module.init(ctx);
    invoke(hooks.DialogInventoryBuild.callback, [{}], () => undefined);
    expect(controller.enqueue).toHaveBeenCalledWith([
      'Assets/Female3DCG/Cloth/Preview/Visible.png',
    ]);
  });

  it('caps a large dialog to IMAGE_WARM_MAX_PER_BUILD URLs', () => {
    const win = makeWin({
      DialogInventory: Array.from({ length: 60 }, (_, index) => ({
        Asset: makeAsset(`Item${index}`),
      })),
    });
    const controller = makeController();
    mocks.factory = () => controller;
    const { ctx, hooks } = createCtx(win);
    const module = createWarmupModule();
    module.init(ctx);
    invoke(hooks.DialogInventoryBuild.callback, [{}], () => undefined);
    const urls = controller.enqueue.mock.calls[0][0];
    expect(urls).toHaveLength(BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD);
    expect(urls[0]).toBe('Assets/Female3DCG/Cloth/Preview/Item0.png');
  });

  it('propagates base errors unchanged and does not warm', () => {
    const win = makeWin();
    const controller = makeController();
    mocks.factory = () => controller;
    const { ctx, hooks } = createCtx(win);
    const module = createWarmupModule();
    module.init(ctx);
    const baseError = new Error('base failed');
    const base = vi.fn(() => {
      throw baseError;
    });
    expect(() => invoke(hooks.DialogInventoryBuild.callback, [{}], base)).toThrow(baseError);
    expect(base).toHaveBeenCalledTimes(1);
    expect(controller.enqueue).not.toHaveBeenCalled();
    expect(controller.start).not.toHaveBeenCalled();
  });

  it('swallows its own selection/enqueue errors and returns the base result', () => {
    const win = makeWin();
    const controller = makeController();
    controller.enqueue = vi.fn(() => {
      throw new Error('enqueue failed');
    });
    mocks.factory = () => controller;
    const { ctx, hooks } = createCtx(win);
    const module = createWarmupModule();
    module.init(ctx);

    const result = invoke(hooks.DialogInventoryBuild.callback, [{}], () => 'base-result');
    expect(result).toBe('base-result');
    expect(controller.start).not.toHaveBeenCalled();
  });

  it('tolerates hostile game getters after the base call', () => {
    const win = makeWin();
    Object.defineProperty(win, 'CurrentScreen', {
      configurable: true,
      get() {
        throw new Error('hostile screen');
      },
    });
    const controller = makeController();
    mocks.factory = () => controller;
    const { ctx, hooks } = createCtx(win);
    const module = createWarmupModule();
    module.init(ctx);
    expect(invoke(hooks.DialogInventoryBuild.callback, [{}], () => 'ok')).toBe('ok');
    expect(controller.enqueue).not.toHaveBeenCalled();
  });

  it('does not touch a controller that was disposed during the base call', () => {
    const win = makeWin();
    const controller = makeController();
    mocks.factory = () => controller;
    const { ctx, hooks } = createCtx(win);
    const module = createWarmupModule();
    module.init(ctx);

    const result = invoke(hooks.DialogInventoryBuild.callback, [{}], () => {
      module.dispose();
      return 'after-dispose';
    });
    expect(result).toBe('after-dispose');
    expect(controller.dispose).toHaveBeenCalledTimes(1);
    expect(controller.enqueue).not.toHaveBeenCalled();
  });
});

describe('warmup lifecycle and stats', () => {
  it('clearCache clears pending warm URLs without disposing the controller', () => {
    const win = makeWin();
    const controller = makeController();
    mocks.factory = () => controller;
    const { ctx } = createCtx(win);
    const module = createWarmupModule();
    module.init(ctx);
    module.clearCache();
    expect(controller.clearPending).toHaveBeenCalledTimes(1);
    expect(controller.dispose).not.toHaveBeenCalled();
  });

  it('dispose is idempotent and resets stats', () => {
    const win = makeWin();
    const controller = makeController({ stats: { warmed: 3, loaded: 2 } });
    mocks.factory = () => controller;
    const { ctx } = createCtx(win);
    const module = createWarmupModule();
    module.init(ctx);
    expect(module.getStats().warmed).toBe(3);

    module.dispose();
    expect(controller.dispose).toHaveBeenCalledTimes(1);
    expect(module.getStats()).toEqual({ hookRegistered: false, ...BASE_STATS });

    module.dispose();
    expect(controller.dispose).toHaveBeenCalledTimes(1);
  });

  it('ctx.onDispose cleanup disposes the current controller', () => {
    const win = makeWin();
    const controller = makeController();
    mocks.factory = () => controller;
    const { ctx, disposeFns } = createCtx(win);
    const module = createWarmupModule();
    module.init(ctx);
    expect(disposeFns).toHaveLength(1);
    disposeFns[0]();
    expect(controller.dispose).toHaveBeenCalledTimes(1);
    expect(module.getStats().hookRegistered).toBe(false);
  });

  it('re-init disposes the previous controller and old cleanups do not disturb the new one', () => {
    const win = makeWin();
    const first = makeController();
    const second = makeController();
    let call = 0;
    mocks.factory = () => (++call === 1 ? first : second);
    const { ctx, hooks, disposeFns } = createCtx(win);
    const module = createWarmupModule();

    module.init(ctx);
    const firstCallback = hooks.DialogInventoryBuild.callback;
    module.init(ctx);
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(module.getStats().hookRegistered).toBe(true);
    expect(disposeFns).toHaveLength(2);

    // Stale cleanup from the first init must not dispose the new controller.
    disposeFns[0]();
    expect(second.dispose).not.toHaveBeenCalled();
    expect(module.getStats().hookRegistered).toBe(true);

    // A stale hook callback reference also must not enqueue to the new controller.
    invoke(firstCallback, [{}], () => 'stale');
    expect(first.enqueue).not.toHaveBeenCalled();
    expect(second.enqueue).not.toHaveBeenCalled();

    // New callback drives the new controller.
    invoke(hooks.DialogInventoryBuild.callback, [{}], () => 'fresh');
    expect(second.enqueue).toHaveBeenCalledTimes(1);
    expect(second.start).toHaveBeenCalledTimes(1);
  });

  it('getStats spreads controller stats with hookRegistered and tolerates failures', () => {
    const win = makeWin();
    const controller = makeController();
    mocks.factory = () => controller;
    const { ctx } = createCtx(win);
    const module = createWarmupModule();
    module.init(ctx);
    expect(module.getStats()).toEqual({
      hookRegistered: true,
      started: false,
      unavailable: false,
      pending: 0,
      warmed: 0,
      loaded: 0,
      failed: 0,
      timedOut: 0,
      skippedExisting: 0,
      skippedBudget: 0,
      deferred: 0,
      errors: 0,
      estimatedLoadedBytes: 0,
      trackLimit: BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES,
      tracked: 0,
      maxEstimatedBytes: BCO_LIMITS.IMAGE_WARM_MAX_ESTIMATED_BYTES,
    });

    controller.getStats = vi.fn(() => {
      throw new Error('stats failed');
    });
    expect(module.getStats()).toEqual({ hookRegistered: true, ...BASE_STATS });
  });
});
