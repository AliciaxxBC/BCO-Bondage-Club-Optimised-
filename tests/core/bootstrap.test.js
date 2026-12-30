import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startBco } from '../../src/core/bootstrap.js';
import { BCO_VERSION } from '../../src/shared/constants.js';

function makeLogger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeFakeSdk({ mods = [], throwRegister = false } = {}) {
  const registered = mods.map((mod) => ({ ...mod }));
  const api = {
    hookFunction: vi.fn(() => vi.fn()),
    unload: vi.fn(),
    patchFunction: vi.fn(),
  };
  const sdk = {
    version: '1.2.0',
    apiVersion: 1,
    getModsInfo: vi.fn(() => registered.map((mod) => ({ ...mod }))),
    registerMod: vi.fn((info) => {
      if (throwRegister) throw new Error('register failed');
      registered.push({ ...info });
      return api;
    }),
  };
  return { sdk, api, registered };
}

function defineGameFunctions() {
  window.ChatRoomAppendChat = function ChatRoomAppendChat() {};
  window.ChatRoomMessageDisplay = function ChatRoomMessageDisplay() {};
}

beforeEach(() => {
  delete window.bcModSdk;
  delete window.ChatRoomAppendChat;
  delete window.ChatRoomMessageDisplay;
  delete window.BCO;
  delete window.__BCO_LOADED__;
});

afterEach(() => {
  delete window.bcModSdk;
  delete window.ChatRoomAppendChat;
  delete window.ChatRoomMessageDisplay;
  delete window.BCO;
  delete window.__BCO_LOADED__;
});

describe('startBco', () => {
  it('registers once, starts modules, exposes a frozen BCO handle, and disposes cleanly', async () => {
    defineGameFunctions();
    const { sdk, api, registered } = makeFakeSdk();
    window.bcModSdk = sdk;
    const logger = makeLogger();
    const init = vi.fn();
    const dispose = vi.fn();
    const moduleA = { id: 'mod-a', init, dispose, getStats: () => ({ ok: true }) };

    const controller = await startBco({
      win: window,
      modules: [moduleA],
      logger,
      readyTimeoutMs: 50,
      readyIntervalMs: 5,
    });

    expect(controller.status).toBe('active');
    expect(sdk.registerMod).toHaveBeenCalledTimes(1);
    expect(sdk.registerMod.mock.calls[0]).toHaveLength(1);
    expect(sdk.registerMod).toHaveBeenCalledWith({
      name: 'BCO',
      fullName: 'Bondage Club Optimised',
      version: BCO_VERSION,
      repository: 'https://github.com/AliciaxxBC/BCO-Bondage-Club-Optimised-',
    });
    expect(registered).toHaveLength(1);
    expect(init).toHaveBeenCalledTimes(1);
    expect(window.__BCO_LOADED__).toBe(true);
    expect(Object.isFrozen(window.BCO)).toBe(true);
    expect(window.BCO.version).toBe(BCO_VERSION);
    expect(window.BCO.status).toBe('active');
    expect(typeof window.BCO.dispose).toBe('function');
    expect(typeof window.BCO.getDiagnostics).toBe('function');

    const diagnostics = window.BCO.getDiagnostics();
    expect(diagnostics.version).toBe(BCO_VERSION);
    expect(diagnostics.status).toBe('active');
    expect(diagnostics.modules).toEqual([{ id: 'mod-a', status: 'active', stats: { ok: true } }]);
    expect(diagnostics.diagnostics.state).toEqual({ 'game.ready': true, 'modules.active': 1, 'modules.total': 1 });

    expect(logger.info).toHaveBeenCalledWith(`[BCO] v${BCO_VERSION} active: 1/1 modules.`);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();

    controller.dispose();
    controller.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(api.unload).toHaveBeenCalledTimes(1);
    expect(window.__BCO_LOADED__).toBe(false);
    expect(controller.status).toBe('disposed');
    expect(window.BCO.status).toBe('disposed');
    const disposedDiagnostics = window.BCO.getDiagnostics();
    expect(disposedDiagnostics.status).toBe('disposed');
    expect(disposedDiagnostics.modules).toEqual([{ id: 'mod-a', status: 'disposed', stats: null }]);
  });

  it('keeps other modules active when one module fails to initialise', async () => {
    defineGameFunctions();
    const { sdk } = makeFakeSdk();
    window.bcModSdk = sdk;
    const logger = makeLogger();
    const error = new Error('module boom');
    const goodInit = vi.fn();
    const controller = await startBco({
      win: window,
      modules: [
        { id: 'bad', init() { throw error; } },
        { id: 'good', init: goodInit },
      ],
      logger,
      readyTimeoutMs: 50,
      readyIntervalMs: 5,
    });
    expect(controller.status).toBe('active');
    expect(goodInit).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("Module 'bad'"), error);
    const diagnostics = window.BCO.getDiagnostics();
    expect(diagnostics.modules.map((m) => [m.id, m.status])).toEqual([
      ['bad', 'failed'],
      ['good', 'active'],
    ]);
  });

  it('skips cleanly when the Mod SDK is missing', async () => {
    defineGameFunctions();
    const logger = makeLogger();
    const controller = await startBco({ win: window, modules: [], logger, readyTimeoutMs: 20 });
    expect(controller.status).toBe('skipped');
    expect(window.BCO.status).toBe('skipped');
    expect(window.BCO.version).toBe(BCO_VERSION);
    expect(window.__BCO_LOADED__).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('[BCO] Mod SDK (window.bcModSdk) not found. BCO did not start.');
    expect(logger.error).not.toHaveBeenCalled();
    const diagnostics = window.BCO.getDiagnostics();
    expect(diagnostics).toMatchObject({ status: 'skipped', modules: [] });
  });

  it('ignores duplicate initialisation and registers only once', async () => {
    defineGameFunctions();
    const { sdk } = makeFakeSdk();
    window.bcModSdk = sdk;
    const first = await startBco({ win: window, modules: [], logger: makeLogger(), readyTimeoutMs: 20 });
    expect(first.status).toBe('active');

    const logger = makeLogger();
    const second = await startBco({ win: window, modules: [], logger, readyTimeoutMs: 20 });
    expect(second).toBeNull();
    expect(sdk.registerMod).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('[BCO] Already loaded in this page; skipping duplicate initialisation.');
    expect(window.BCO.status).toBe('active');
  });

  it('does not register again when the SDK already lists BCO', async () => {
    defineGameFunctions();
    const { sdk } = makeFakeSdk({ mods: [{ name: 'BCO', fullName: 'Bondage Club Optimised', version: BCO_VERSION }] });
    window.bcModSdk = sdk;
    const logger = makeLogger();
    const controller = await startBco({ win: window, modules: [], logger, readyTimeoutMs: 20 });
    expect(controller).toBeNull();
    expect(sdk.registerMod).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith('[BCO] BCO is already registered with the Mod SDK; skipping duplicate initialisation.');
    expect(window.__BCO_LOADED__).toBeUndefined();
    expect(window.BCO).toBeUndefined();
  });

  it('reports a failed status when SDK registration throws', async () => {
    defineGameFunctions();
    const { sdk } = makeFakeSdk({ throwRegister: true });
    window.bcModSdk = sdk;
    const logger = makeLogger();
    const controller = await startBco({ win: window, modules: [], logger, readyTimeoutMs: 20 });
    expect(controller.status).toBe('failed');
    expect(window.BCO.status).toBe('failed');
    expect(window.__BCO_LOADED__).toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith('[BCO] Mod SDK registration failed. BCO did not start.', expect.any(Error));
    expect(() => controller.dispose()).not.toThrow();
  });

  it('never overwrites an existing global BCO handle', async () => {
    defineGameFunctions();
    const { sdk } = makeFakeSdk();
    window.bcModSdk = sdk;
    const original = Object.freeze({ custom: true });
    window.BCO = original;
    const logger = makeLogger();
    const controller = await startBco({ win: window, modules: [], logger, readyTimeoutMs: 20 });
    expect(controller.status).toBe('active');
    expect(window.BCO).toBe(original);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][0]).toContain('global BCO name already exists');
  });

  it('starts even when the game functions are missing and skips only optional hooks', async () => {
    const { sdk } = makeFakeSdk();
    window.bcModSdk = sdk;
    const logger = makeLogger();
    const moduleWithHooks = {
      id: 'hook-user',
      init(ctx) {
        expect(ctx.hook('ChatRoomAppendChat', 0, (args, next) => next(args))).toBe(false);
        expect(ctx.hook('ChatRoomMessageDisplay', 0, (args, next) => next(args))).toBe(false);
      },
    };
    const controller = await startBco({
      win: window,
      modules: [moduleWithHooks],
      logger,
      readyTimeoutMs: 20,
      readyIntervalMs: 5,
    });
    expect(controller.status).toBe('active');
    expect(window.BCO.getDiagnostics().diagnostics.counters['hooks.skipped']).toBe(2);
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('Optional hook skipped: ChatRoomAppendChat'));
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('registers production module hooks through the light adapter', async () => {
    defineGameFunctions();
    const { sdk, api } = makeFakeSdk();
    window.bcModSdk = sdk;
    let receivedNext = null;
    const moduleWithHook = {
      id: 'light-hook-user',
      init(ctx) {
        expect(
          ctx.hook('ChatRoomMessageDisplay', -10000, (args, next) => {
            receivedNext = next;
            return next(args);
          }),
        ).toBe(true);
      },
    };
    const controller = await startBco({
      win: window,
      modules: [moduleWithHook],
      logger: makeLogger(),
      readyTimeoutMs: 20,
      readyIntervalMs: 5,
    });
    expect(controller.status).toBe('active');
    const call = api.hookFunction.mock.calls.find((entry) => entry[0] === 'ChatRoomMessageDisplay');
    expect(call).toBeTruthy();
    const wrapped = call[2];
    const next = vi.fn(() => 'base-result');
    expect(wrapped.call(null, ['x'], next)).toBe('base-result');
    // Light adapter passes the original next through (no trackedNext closure).
    expect(receivedNext).toBe(next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(['x']);
  });

  it('returns null without throwing when there is no window', async () => {
    await expect(startBco({ win: null, modules: [], logger: makeLogger() })).resolves.toBeNull();
  });
});
