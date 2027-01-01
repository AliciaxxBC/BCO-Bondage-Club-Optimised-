/**
 * Black-box v1.5 addon compatibility integration tests for the built
 * dist/bco.user.js userscript (JSDOM simulation + official Mod SDK v1.2.0).
 *
 * These tests use a simulated external addon that registers hooks on BCO's
 * fast-path targets. The BCO compatibility gate must delegate to the normal
 * hook chain while an external hook exists, so the external hook and the base
 * function both run. They also check that BCO fast paths still work with no
 * external addon, that base/external errors propagate, that missing optional
 * game functions are skipped, and that disposal leaves external hooks intact.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { bootSim, createSim } from '../helpers/bc-chat-sim.js';
import { BCO_LIMITS } from '../../src/shared/constants.js';

let activeSims = [];

function track(sim) {
  activeSims.push(sim);
  return sim;
}

afterEach(() => {
  for (const sim of activeSims) sim.close();
  activeSims = [];
});

function setupAppearance(sim) {
  const { window: win } = sim;
  sim.setScreen('Character', 'Appearance');
  win.Player.Inventory = [];
  win.Player._Appearance = [sim.createItem('HairDefault')];
}

function clothGroup(win) {
  return win.AssetGroup.find((group) => group.Name === 'Cloth');
}

const FAST_PATH_TARGETS = [
  'InventoryReplaceAppearance',
  'DialogInventorySort',
  'CharacterLoadEffect',
  'PoseRefresh',
  'fragmentText',
  'GetWrapTextSize',
  'ServerSendQueueProcess',
  'AssetGetAllAppearanceForCharacter',
];

function registerExternal(win, name = 'TestAddon') {
  return win.bcModSdk.registerMod({
    name,
    fullName: `${name} External Addon`,
    version: '1.0.0',
  });
}

function wrapBaseFunctions(win, targets, log) {
  for (const target of targets) {
    const original = win[target];
    if (typeof original !== 'function') continue;
    win[target] = function wrappedBase(...args) {
      log.push(`base:${target}`);
      return original.apply(this, args);
    };
  }
}

function addExternalHooks(api, targets, log, priority = -10, label = 'inner') {
  const removers = {};
  for (const target of targets) {
    removers[target] = api.hookFunction(target, priority, (args, next) => {
      log.push(`${label}:${target}`);
      return next(args);
    });
  }
  return removers;
}

function count(log, entry) {
  return log.filter((item) => item === entry).length;
}

async function bootWithExternalAddon() {
  const sim = track(createSim());
  const { window: win } = sim;
  const log = [];
  setupAppearance(sim);
  wrapBaseFunctions(win, FAST_PATH_TARGETS, log);
  const ext = registerExternal(win);
  for (const target of FAST_PATH_TARGETS) {
    ext.hookFunction(target, -10, (args, next) => {
      log.push(`inner:${target}`);
      return next(args);
    });
  }
  sim.loadBco();
  const bco = await sim.waitForBco();
  if (!bco) {
    throw new Error(`BCO did not boot with an external addon: ${JSON.stringify(sim.capture)}`);
  }
  return { sim, win, log, ext };
}

describe('BCO v1.5 - addon hooks are preserved on fast-path targets', () => {
  it('delegates to the normal chain for every fast-path target when an addon hooked it before BCO', async () => {
    const { sim, win, log } = await bootWithExternalAddon();
    expect(win.BCO.status).toBe('active');
    const diag = win.BCO.getDiagnostics();
    expect(diag.modules.filter((mod) => mod.status !== 'active')).toEqual([]);

    // Menu hooks: InventoryReplaceAppearance and DialogInventorySort run through
    // DialogInventoryBuild -> InventoryAllow per prerequisite asset.
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    expect(count(log, 'inner:InventoryReplaceAppearance')).toBeGreaterThan(0);
    expect(count(log, 'base:InventoryReplaceAppearance')).toBeGreaterThan(0);
    expect(count(log, 'inner:DialogInventorySort')).toBeGreaterThan(0);
    expect(count(log, 'base:DialogInventorySort')).toBeGreaterThan(0);
    expect(count(log, 'inner:CharacterLoadEffect')).toBeGreaterThan(0);
    expect(count(log, 'base:CharacterLoadEffect')).toBeGreaterThan(0);
    expect(count(log, 'inner:PoseRefresh')).toBeGreaterThan(0);
    expect(count(log, 'base:PoseRefresh')).toBeGreaterThan(0);
    const orders = win.DialogInventory.map((item) => item.SortOrder);
    expect(orders).toEqual(
      [...orders].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })),
    );

    // fragmentText: external inner hook and base both run on every call.
    sim.setMainCanvasFont('12px Arial');
    const wrapText = 'addon compatibility wrapped text with several words';
    const baseFragBefore = count(log, 'base:fragmentText');
    const innerFragBefore = count(log, 'inner:fragmentText');
    const linesA = win.fragmentText(wrapText, 140);
    const linesB = win.fragmentText(wrapText, 140);
    expect(linesB).toEqual(linesA);
    expect(Array.isArray(linesA)).toBe(true);
    expect(count(log, 'base:fragmentText')).toBe(baseFragBefore + 2);
    expect(count(log, 'inner:fragmentText')).toBe(innerFragBefore + 2);

    // GetWrapTextSize: external inner hook and base both run on every call.
    sim.setMainCanvasFont('12px Arial');
    const baseWrapSizeBefore = count(log, 'base:GetWrapTextSize');
    const innerWrapSizeBefore = count(log, 'inner:GetWrapTextSize');
    win.GetWrapTextSize('short', 200, 1);
    sim.setMainCanvasFont('12px Arial');
    win.GetWrapTextSize('short', 200, 1);
    expect(count(log, 'base:GetWrapTextSize')).toBe(baseWrapSizeBefore + 2);
    expect(count(log, 'inner:GetWrapTextSize')).toBe(innerWrapSizeBefore + 2);

    // AssetGetAllAppearanceForCharacter: no cache hit; both calls reach base.
    const baseMapBefore = count(log, 'base:AssetGetAllAppearanceForCharacter');
    const innerMapBefore = count(log, 'inner:AssetGetAllAppearanceForCharacter');
    const mapA = win.AssetGetAllAppearanceForCharacter(win.Player);
    const mapB = win.AssetGetAllAppearanceForCharacter(win.Player);
    expect(Object.prototype.toString.call(mapA)).toBe('[object Map]');
    expect(mapB).not.toBe(mapA);
    expect(count(log, 'base:AssetGetAllAppearanceForCharacter')).toBe(baseMapBefore + 2);
    expect(count(log, 'inner:AssetGetAllAppearanceForCharacter')).toBe(innerMapBefore + 2);

    // ServerSendQueueProcess: even with an empty queue the external hook runs
    // and the base pump is called because BCO must not skip the chain.
    win.ServerSendRateLimitQueue = [];
    const basePumpBefore = count(log, 'base:ServerSendQueueProcess');
    const innerPumpBefore = count(log, 'inner:ServerSendQueueProcess');
    win.ServerSendQueueProcess();
    expect(count(log, 'base:ServerSendQueueProcess')).toBe(basePumpBefore + 1);
    expect(count(log, 'inner:ServerSendQueueProcess')).toBe(innerPumpBefore + 1);

    const bcoErrors = sim.capture.error.filter((line) => line.includes('[BCO]'));
    expect(bcoErrors).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });

  it('delegates even when the external hook wraps BCO from a higher priority', async () => {
    const sim = track(createSim());
    const { window: win } = sim;
    const log = [];
    setupAppearance(sim);
    wrapBaseFunctions(win, ['DialogInventorySort', 'fragmentText'], log);
    // Priority +50 is outer to BCO's priority-0 hook. The external hook still
    // runs without delegation, but the base function only runs when BCO calls
    // next(args) instead of taking its own fast path.
    const ext = registerExternal(win);
    addExternalHooks(ext, ['DialogInventorySort', 'fragmentText'], log, 50, 'outer');
    sim.loadBco();
    await sim.waitForBco();

    win.DialogInventory = [{ SortOrder: 'b' }, { SortOrder: 'a' }];
    const baseSortBefore = count(log, 'base:DialogInventorySort');
    win.DialogInventorySort();
    expect(count(log, 'outer:DialogInventorySort')).toBe(1);
    expect(count(log, 'base:DialogInventorySort')).toBe(baseSortBefore + 1);
    expect(win.DialogInventory.map((item) => item.SortOrder)).toEqual(['a', 'b']);

    sim.setMainCanvasFont('12px Arial');
    const baseFragBefore = count(log, 'base:fragmentText');
    const text = 'delegated external outer priority text';
    win.fragmentText(text, 140);
    win.fragmentText(text, 140);
    expect(count(log, 'outer:fragmentText')).toBe(2);
    expect(count(log, 'base:fragmentText')).toBe(baseFragBefore + 2);
    expect(sim.capture.error.filter((line) => line.includes('[BCO]'))).toEqual([]);
  });

  it('propagates an external hook error unchanged and keeps BCO active', async () => {
    const sim = track(createSim());
    const { window: win } = sim;
    setupAppearance(sim);
    const ext = registerExternal(win);
    const error = new Error('external hook failed');
    ext.hookFunction('DialogInventorySort', -10, () => {
      throw error;
    });
    sim.loadBco();
    await sim.waitForBco();
    expect(win.BCO.status).toBe('active');

    win.DialogInventory = [{ SortOrder: 'b' }, { SortOrder: 'a' }];
    expect(() => win.DialogInventorySort()).toThrow(error);

    // BCO's hook stays enabled and does not count the external error as its own.
    const diag = win.BCO.getDiagnostics();
    const hook = diag.hooks.find((record) => record.target === 'DialogInventorySort');
    expect(hook).toMatchObject({ owner: 'BCO', module: 'menu-cache', lifecycle: 'active' });
    expect(diag.diagnostics.counters['hooks.errors'] ?? 0).toBe(0);
    expect(sim.capture.error.filter((line) => line.includes('[BCO]'))).toEqual([]);
  });

  it('delegates CharacterLoadEffect and PoseRefresh to external hooks and propagates their errors', async () => {
    const sim = track(createSim());
    const { window: win } = sim;
    const ext = registerExternal(win, 'HelperAddon');
    const effectError = new Error('external effect failure');
    const poseError = new Error('external pose failure');
    let effectCalls = 0;
    let poseCalls = 0;
    ext.hookFunction('CharacterLoadEffect', -10, () => {
      effectCalls += 1;
      throw effectError;
    });
    ext.hookFunction('PoseRefresh', -10, () => {
      poseCalls += 1;
      throw poseError;
    });
    sim.loadBco();
    await sim.waitForBco();
    expect(win.BCO.status).toBe('active');

    const helper = win.CharacterLoadSimple('InventoryAllow');
    expect(() => win.CharacterLoadEffect(helper)).toThrow(effectError);
    expect(() => win.PoseRefresh(helper)).toThrow(poseError);
    expect(effectCalls).toBe(1);
    expect(poseCalls).toBe(1);

    const diag = win.BCO.getDiagnostics();
    expect(diag.hooks.find((record) => record.target === 'CharacterLoadEffect')).toMatchObject({
      owner: 'BCO',
      module: 'menu-cache',
      lifecycle: 'active',
    });
    expect(diag.hooks.find((record) => record.target === 'PoseRefresh')).toMatchObject({
      owner: 'BCO',
      module: 'menu-cache',
      lifecycle: 'active',
    });
    expect(diag.diagnostics.counters['hooks.errors'] ?? 0).toBe(0);
    expect(sim.capture.error.filter((line) => line.includes('[BCO]'))).toEqual([]);
  });

  it('propagates base CharacterLoadEffect and PoseRefresh errors unchanged', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    expect(() => win.CharacterLoadEffect(null)).toThrow(TypeError);
    expect(() => win.PoseRefresh(null)).toThrow(TypeError);
    expect(sim.diagnostics().diagnostics.counters['hooks.errors'] ?? 0).toBe(0);
    expect(sim.capture.error.filter((line) => line.includes('[BCO]'))).toEqual([]);
  });

  it('sees an external hook added after BCO after the lazy compatibility refresh interval', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);

    // Prime the compatibility cache while no external addon is loaded.
    win.DialogInventory = [{ SortOrder: 'b' }, { SortOrder: 'a' }];
    win.DialogInventorySort();
    expect(win.DialogInventory.map((item) => item.SortOrder)).toEqual(['a', 'b']);
    const fastSortsBefore = sim.moduleStats('menu-cache').inventorySort.fastSorts;
    expect(fastSortsBefore).toBeGreaterThanOrEqual(1);

    const ext = registerExternal(win, 'LateAddon');
    let innerCalls = 0;
    ext.hookFunction('DialogInventorySort', -10, (args, next) => {
      innerCalls += 1;
      return next(args);
    });

    // Allow the lazy metadata refresh interval to elapse (event-driven, no scan
    // happens between target calls).
    await new Promise((resolve) =>
      setTimeout(resolve, BCO_LIMITS.ADDON_COMPAT_REFRESH_MS + 150),
    );

    win.DialogInventory = [{ SortOrder: 'd' }, { SortOrder: 'c' }];
    win.DialogInventorySort();
    expect(innerCalls).toBeGreaterThanOrEqual(1);
    expect(win.DialogInventory.map((item) => item.SortOrder)).toEqual(['c', 'd']);
    expect(sim.capture.error.filter((line) => line.includes('[BCO]'))).toEqual([]);
  });

  it('keeps external hooks working after BCO dispose and does not leave BCO hooks behind', async () => {
    const sim = track(createSim());
    const { window: win } = sim;
    setupAppearance(sim);
    const ext = registerExternal(win);
    let innerCalls = 0;
    ext.hookFunction('DialogInventorySort', -10, (args, next) => {
      innerCalls += 1;
      return next(args);
    });
    sim.loadBco();
    await sim.waitForBco();

    win.BCO.dispose();
    expect(win.BCO.status).toBe('disposed');
    const info = win.bcModSdk.getPatchingInfo().get('DialogInventorySort');
    expect(info.hookedByMods).toEqual(['TestAddon']);
    expect(info.hookedByMods).not.toContain('BCO');

    win.DialogInventory = [{ SortOrder: 'z' }, { SortOrder: 'm' }];
    win.DialogInventorySort();
    expect(innerCalls).toBeGreaterThanOrEqual(1);
    expect(win.DialogInventory.map((item) => item.SortOrder)).toEqual(['m', 'z']);
    for (const entry of win.bcModSdk.getPatchingInfo().values()) {
      expect(entry.hookedByMods).not.toContain('BCO');
    }
    expect(sim.capture.error.filter((line) => line.includes('[BCO]'))).toEqual([]);
  });
});

describe('BCO v1.5 - fast paths still work with no external addon', () => {
  it('keeps menu, text, appearance and idle-pump fast paths active when no addon hooked them', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);

    // Menu fast paths run through DialogInventoryBuild.
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    const menuStats = sim.moduleStats('menu-cache');
    expect(menuStats.inventorySort.fastSorts).toBeGreaterThanOrEqual(1);
    expect(menuStats.inventorySort.delegated).toBe(0);
    expect(menuStats.replaceAppearance.fastPathHits).toBeGreaterThanOrEqual(1);
    expect(menuStats.helperDerived.effect.fastPathHits).toBeGreaterThanOrEqual(1);
    expect(menuStats.helperDerived.pose.fastPathHits).toBeGreaterThanOrEqual(1);

    // Appearance map cache hit returns a fresh Map without recomputing.
    const firstMap = win.AssetGetAllAppearanceForCharacter(win.Player);
    const secondMap = win.AssetGetAllAppearanceForCharacter(win.Player);
    expect(secondMap).not.toBe(firstMap);
    const appearanceStats = sim.moduleStats('menu-cache').appearance;
    expect(appearanceStats.hits).toBeGreaterThanOrEqual(1);

    // fragmentText cache hit skips the base on the second call.
    sim.setMainCanvasFont('12px Arial');
    const wrapText = 'unique cached wrapping text for the no-addon fast path';
    const fragBaseBefore = sim.state.fragmentTextBaseCalls;
    win.fragmentText(wrapText, 140);
    win.fragmentText(wrapText, 140);
    expect(sim.state.fragmentTextBaseCalls - fragBaseBefore).toBe(1);

    // GetWrapTextSize cache hit skips the base on the second call.
    const sizeBaseBefore = sim.state.getWrapTextSizeBaseCalls;
    sim.setMainCanvasFont('12px Arial');
    win.GetWrapTextSize('short', 200, 1);
    sim.setMainCanvasFont('12px Arial');
    win.GetWrapTextSize('short', 200, 1);
    expect(sim.state.getWrapTextSizeBaseCalls - sizeBaseBefore).toBe(1);

    // ServerSendQueueProcess idle skip runs no base pump with an empty queue.
    win.ServerSendRateLimitQueue = [];
    const pumpBefore = sim.state.serverQueueProcessCalls;
    win.ServerSendQueueProcess();
    expect(sim.state.serverQueueProcessCalls).toBe(pumpBefore);

    expect(sim.capture.error.filter((line) => line.includes('[BCO]'))).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });

  it('skips missing optional hook targets without errors', async () => {
    const sim = track(
      await bootSim({ withOptionalFunctions: false, withMenuFunctions: false }),
    );
    const { window: win } = sim;
    expect(win.BCO.status).toBe('active');
    const diag = win.BCO.getDiagnostics();
    expect(diag.modules.every((mod) => mod.status === 'active')).toBe(true);
    expect(diag.diagnostics.counters['hooks.skipped']).toBeGreaterThan(0);
    expect(win.bcModSdk.getModsInfo().filter((mod) => mod.name === 'BCO')).toHaveLength(1);
    expect(sim.capture.error.filter((line) => line.includes('[BCO]'))).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });
});
