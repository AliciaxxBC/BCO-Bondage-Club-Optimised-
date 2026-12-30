/**
 * Black-box v1.5 integration tests for the built dist/bco.user.js userscript.
 *
 * Runs the real userscript bundle inside the simulated Bondage Club R135 page
 * (JSDOM + official Mod SDK v1.2.0). This is a simulation, not the live game.
 *
 * v1.5 coverage:
 * - 9 modules / 18 hooks and the warmup v1.5 stats shape.
 * - DialogInventoryBuild hook performs no synchronous selection/URL work;
 *   preview selection and image warming happen later in idle slices.
 * - Warm-up pauses while a real user input happened recently and resumes
 *   after the quiet window; stale work is cancelled on screen change, room
 *   leave and dispose.
 * - Appearance equip call order through the real R135 sequence
 *   (InventoryAllow -> InventoryReplaceAppearance/CharacterLoadEffect/
 *   PoseRefresh, CharacterAppearanceSetItem -> CharacterRefresh ->
 *   DialogInventoryBuild), with fast paths and invalidation.
 * - External addon hooks on every BCO fast-path target are preserved both when
 *   the addon loads before BCO and when it loads after BCO (compat gate).
 * - Base-game errors propagate unchanged; missing optional game functions are
 *   skipped gracefully; dispose/re-init cleanup works; no extra traffic.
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
  for (const sim of activeSims) {
    try {
      sim.close();
    } catch {
      // Ignore teardown errors.
    }
  }
  activeSims = [];
});

function bcoErrors(sim) {
  return sim.capture.error.filter((line) => line.includes('[BCO]'));
}

function cacheSnapshot(diag, id) {
  if (!diag || !diag.caches || !Array.isArray(diag.caches.categories)) return null;
  for (const category of diag.caches.categories) {
    for (const cache of category.caches || []) {
      if (cache.id === id) return cache;
    }
  }
  return null;
}

function setupAppearance(sim) {
  const { window: win } = sim;
  sim.setScreen('Character', 'Appearance');
  win.Player.Inventory = [];
  win.Player._Appearance = [sim.createItem('HairDefault')];
}

function clothGroup(win) {
  return win.AssetGroup.find((group) => group.Name === 'Cloth');
}

function asset(win, group, name) {
  return win.AssetGet(win.Player.AssetFamily, group, name);
}

/** Flush simulated idle callbacks until no idle work stays queued. */
function drainIdle(sim, maxSteps = 120) {
  let steps = 0;
  while (sim.idlePending() > 0 && steps < maxSteps) {
    sim.flushIdle();
    steps += 1;
  }
  return steps;
}

/** Install a controllable timer queue on the simulation window. */
function captureTimeouts(win) {
  const realSetTimeout = win.setTimeout.bind(win);
  const realClearTimeout = win.clearTimeout.bind(win);
  const scheduled = [];
  let nextId = 900000;
  win.setTimeout = (fn, delay) => {
    const id = nextId++;
    scheduled.push({ id, fn, delay, cleared: false });
    return id;
  };
  win.clearTimeout = (id) => {
    const entry = scheduled.find((item) => item.id === id);
    if (entry) entry.cleared = true;
  };
  return {
    scheduled,
    restore() {
      win.setTimeout = realSetTimeout;
      win.clearTimeout = realClearTimeout;
    },
  };
}

/** Override JSDOM performance.now with a controllable clock (restored by close()). */
function setFakePerformanceNow(win, getNow) {
  const original = win.performance.now.bind(win.performance);
  Object.defineProperty(win.performance, 'now', {
    value: () => getNow(),
    configurable: true,
  });
  return () => {
    Object.defineProperty(win.performance, 'now', {
      value: original,
      configurable: true,
    });
  };
}

/** Register one external mod with hooks on the BCO fast-path targets. */
function registerExternalMod(win, { name = 'ExternalAddon', targets }) {
  const api = win.bcModSdk.registerMod({
    name,
    fullName: `${name} Test Addon`,
    version: '1.0.0',
  });
  const counts = {};
  for (const { target, priority } of targets) {
    counts[target] = 0;
    api.hookFunction(target, priority, (args, next) => {
      counts[target] += 1;
      return next(args);
    });
  }
  return { api, counts };
}

const FAST_PATH_TARGETS = [
  'AssetGetAllAppearanceForCharacter',
  'DialogInventorySort',
  'InventoryReplaceAppearance',
  'fragmentText',
  'GetWrapTextSize',
  'ServerSendQueueProcess',
];

function fastPathPriorities(mode) {
  // mode 'before': external hook is inner to BCO (lower priority).
  // mode 'after': equal priority registered after BCO is inner to BCO's hook.
  return FAST_PATH_TARGETS.map((target) => {
    const bcoPriority = target === 'ServerSendQueueProcess' ? -10000 : 0;
    return {
      target,
      priority: mode === 'before' ? bcoPriority - 50 : bcoPriority,
    };
  });
}

/** Exercise every fast-path target once/twice after external hooks are active. */
function exerciseFastPathTargets(sim) {
  const { window: win } = sim;
  sim.setScreen('Character', 'Appearance');
  win.Player.Inventory = [];
  win.Player._Appearance = [sim.createItem('HairDefault')];

  const mapA = win.AssetGetAllAppearanceForCharacter(win.Player);
  const mapB = win.AssetGetAllAppearanceForCharacter(win.Player);
  const dump = (m) => JSON.stringify([...m.entries()].map(([k, v]) => [k, v.map((a) => a.Name)]));
  const appearanceEqual = dump(mapA) === dump(mapB) && mapA.size > 0;

  const expectedOrder = ['Cloth10', 'Cloth2', 'cloth1', 'École', 'ecole'];
  const sortedExpected = expectedOrder
    .slice()
    .sort((x, y) => x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' }));
  win.DialogInventory = expectedOrder.map((SortOrder, id) => ({ SortOrder, id }));
  win.DialogInventorySort();
  win.DialogInventorySort();
  const sortEqual = win.DialogInventory.map((item) => item.SortOrder).join('|') === sortedExpected.join('|');

  const helper = win.CharacterLoadSimple('InventoryAllow');
  const items = [sim.createItem('HairDefault')];
  win.InventoryReplaceAppearance(helper, items);
  win.InventoryReplaceAppearance(helper, items);
  const helperBuilt = helper.Appearance.some((item) => item.Asset.Name === 'HairDefault');

  sim.setMainCanvasFont('12px Arial');
  const wrapText = 'hello world this is a wrapped chat line for the external hook test';
  const textA = win.fragmentText(wrapText, 80);
  const textB = win.fragmentText(wrapText, 80);
  const wrapEqual = Array.isArray(textA) && JSON.stringify(textA) === JSON.stringify(textB);

  // Single-line text fits its width, so the simulated base returns without
  // shrinking MainCanvas.font (the simulation's measureText ignores the font).
  win.GetWrapTextSize('short', 400, 3);
  win.GetWrapTextSize('short', 400, 3);

  win.ServerSendQueueProcess();
  win.ServerSendQueueProcess();

  return { appearanceEqual, sortEqual, helperBuilt, wrapEqual };
}

describe('BCO v1.5 - startup, hooks and warmup stats', () => {
  it('starts 9/9 modules with 18 hooks, one registration, no patches and v1.5 warmup counters', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    expect(win.BCO.version).toBe('1.5.0');
    const diag = win.BCO.getDiagnostics();
    expect(diag.modules.map((m) => m.id)).toEqual([
      'chat-retention',
      'memory',
      'rendering',
      'rendering-text',
      'runtime',
      'networking',
      'menu-cache',
      'menu-preload',
      'warmup',
    ]);
    expect(diag.modules.filter((m) => m.status !== 'active')).toEqual([]);
    expect(diag.hooks).toHaveLength(18);
    expect(diag.hooks.find((hook) => hook.target === 'DialogInventoryBuild')).toMatchObject({
      owner: 'BCO',
      module: 'warmup',
      priority: 0,
      lifecycle: 'active',
    });

    expect(win.bcModSdk.getModsInfo().filter((mod) => mod.name === 'BCO')).toHaveLength(1);
    for (const info of win.bcModSdk.getPatchingInfo().values()) {
      expect(info.patchedByMods).toEqual([]);
    }
    expect(diag.compat).toMatchObject({ available: true, externalTargets: [] });
    expect(typeof diag.compat.checkedAt).toBe('number');
    const infoLines = sim.capture.info.filter((line) => line.includes('[BCO]'));
    expect(infoLines).toHaveLength(1);
    expect(infoLines[0]).toContain('active: 9/9 modules.');

    expect(diag.caches.categories.map((category) => category.id)).toEqual([
      'menu',
      'appearance',
      'text',
      'images',
      'warmup',
    ]);
    const warmupStats = sim.moduleStats('warmup');
    expect(warmupStats).toMatchObject({
      hookRegistered: true,
      selectionPending: 0,
      selectionCancelled: 0,
      taskSlices: 0,
      deferredInteraction: 0,
      deferredBusy: 0,
      deferredNoIdle: 0,
    });
    expect(typeof warmupStats.maxTaskMs).toBe('number');
    expect(typeof warmupStats.avgTaskMs).toBe('number');
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });
});

describe('BCO v1.5 - deferred, budgeted warm-up selection', () => {
  it('does no preview-path, hidden-check or image work in the synchronous DialogInventoryBuild hook', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);

    const calls = { previewPath: 0, hidden: 0 };
    const originalPreview = win.AssetGetPreviewPath;
    const originalHidden = win.CharacterAppearanceItemIsHidden;
    win.AssetGetPreviewPath = function assetGetPreviewPath(A) {
      calls.previewPath += 1;
      return originalPreview(A);
    };
    win.CharacterAppearanceItemIsHidden = function characterAppearanceItemIsHidden(...args) {
      calls.hidden += 1;
      return originalHidden(...args);
    };

    win.DialogInventoryBuild(win.Player, clothGroup(win));
    expect(win.DialogInventory).toHaveLength(12);
    expect(calls.previewPath).toBe(0);
    expect(calls.hidden).toBe(0);
    expect(sim.state.imageGets).toEqual([]);
    expect(sim.state.imageLoads).toEqual([]);

    const afterBuild = sim.moduleStats('warmup');
    expect(afterBuild.selectionPending).toBe(12);
    expect(afterBuild.pending).toBe(0);
    expect(afterBuild.warmed).toBe(0);
    expect(sim.idlePending()).toBe(1);

    // First idle slice inspects one bounded batch (<= WARMUP_SELECT_BATCH_ITEMS)
    // and does not start any image in the same slice.
    expect(sim.flushIdle()).toBe(1);
    expect(calls.previewPath).toBeGreaterThan(0);
    expect(calls.previewPath).toBeLessThanOrEqual(BCO_LIMITS.WARMUP_SELECT_BATCH_ITEMS);
    expect(sim.state.imageLoads).toEqual([]);
    const afterSlice = sim.moduleStats('warmup');
    expect(afterSlice.selectionPending).toBe(12 - calls.previewPath);
    expect(afterSlice.pending).toBe(calls.previewPath);

    drainIdle(sim);
    expect(sim.state.imageLoads).toHaveLength(12);
    expect(new Set(sim.state.imageLoads).size).toBe(12);
    expect(sim.state.imageDeletes).toEqual([]);
    expect(sim.state.imageClears).toBe(0);
    const warmed = sim.moduleStats('warmup');
    expect(warmed.selectionPending).toBe(0);
    expect(warmed.pending).toBe(0);
    expect(warmed.warmed).toBe(12);
    expect(warmed.loaded).toBeGreaterThanOrEqual(12);
    expect(warmed.tracked).toBe(12);
    expect(warmed.estimatedLoadedBytes).toBe(12 * 225 * 275 * 4);
    expect(warmed.taskSlices).toBeGreaterThan(0);
    expect(warmed.maxTaskMs).toBeGreaterThanOrEqual(0);
    expect(sim.idlePending()).toBe(0);

    // A rebuild with a new DialogInventory reference re-selects without
    // re-requesting any already tracked preview image.
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    drainIdle(sim);
    expect(sim.state.imageLoads).toHaveLength(12);
    for (const url of sim.state.imageLoads) {
      expect(sim.state.imageGetsByUrl[url]).toBe(1);
    }
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('does not warm hidden or non-Appearance items and skips previews the game already has', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);

    const preUrl = 'Assets/Female3DCG/Cloth/Preview/Cloth1.png';
    win.DrawImageCache.get(preUrl);
    sim.setHiddenItem('Cloth2', 'Cloth', true);

    // Off the Appearance screen the hook records nothing.
    win.CurrentModule = 'Online';
    win.CurrentScreen = 'ChatRoom';
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    expect(sim.moduleStats('warmup').selectionPending).toBe(0);
    expect(sim.idlePending()).toBe(0);

    setupAppearance(sim);
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    drainIdle(sim);
    expect(sim.state.imageLoads).toHaveLength(11); // pre-existing Cloth1 + 10 warmed
    expect(sim.state.imageGetsByUrl[preUrl]).toBe(1);
    expect(sim.state.imageLoadsByUrl['Assets/Female3DCG/Cloth/Preview/Cloth2.png']).toBeUndefined();
    expect(sim.state.imageLoadsByUrl['Icons/HiddenItem.png']).toBeUndefined();
    expect(sim.moduleStats('warmup').skippedExisting).toBeGreaterThanOrEqual(1);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('pauses while the user is interacting and resumes after the quiet window', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);

    let fakeNow = 100000;
    const restoreClock = setFakePerformanceNow(win, () => fakeNow);
    const calls = { previewPath: 0 };
    const originalPreview = win.AssetGetPreviewPath;
    win.AssetGetPreviewPath = function assetGetPreviewPath(A) {
      calls.previewPath += 1;
      return originalPreview(A);
    };
    const timers = captureTimeouts(win);
    try {
      win.DialogInventoryBuild(win.Player, clothGroup(win));
      expect(sim.idlePending()).toBe(1);
      expect(calls.previewPath).toBe(0);

      // A real input event cancels the pending idle callback and starts the
      // quiet wait instead of doing warm-up work.
      expect(sim.interact('pointerdown')).toBe(true);
      expect(sim.idlePending()).toBe(0);
      const quietTimer = timers.scheduled[timers.scheduled.length - 1];
      expect(quietTimer).toBeTruthy();
      expect(quietTimer.delay).toBeGreaterThan(0);
      expect(quietTimer.delay).toBeLessThanOrEqual(BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS);
      expect(sim.flushIdle()).toBe(0);
      expect(calls.previewPath).toBe(0);
      expect(sim.state.imageGets).toEqual([]);
      expect(sim.moduleStats('warmup').deferredInteraction).toBeGreaterThanOrEqual(1);

      // After the quiet window, the retry schedules idle work again and warm-up
      // resumes normally.
      fakeNow += BCO_LIMITS.WARMUP_INTERACTION_QUIET_MS + 50;
      quietTimer.fn();
      expect(sim.idlePending()).toBe(1);
      drainIdle(sim);
      expect(calls.previewPath).toBeGreaterThan(0);
      expect(sim.state.imageLoads).toHaveLength(12);
      expect(sim.moduleStats('warmup').selectionPending).toBe(0);
      expect(sim.moduleStats('warmup').warmed).toBe(12);
      expect(bcoErrors(sim)).toEqual([]);
    } finally {
      timers.restore();
      restoreClock();
    }
  });

  it('cancels stale selection when the screen changes and leaves the state empty', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    expect(sim.moduleStats('warmup').selectionPending).toBe(12);
    expect(sim.idlePending()).toBe(1);

    sim.setScreen('Character', 'Wardrobe');
    expect(sim.flushIdle()).toBe(1);
    const stats = sim.moduleStats('warmup');
    expect(stats.selectionPending).toBe(0);
    expect(stats.selectionCancelled).toBeGreaterThanOrEqual(12);
    expect(stats.pending).toBe(0);
    expect(stats.warmed).toBe(0);
    expect(sim.state.imageGets).toEqual([]);
    expect(sim.state.imageLoads).toEqual([]);
    expect(sim.idlePending()).toBe(0);
    expect(bcoErrors(sim)).toEqual([]);
  });
});

describe('BCO v1.5 - item application call order and fast paths', () => {
  it('runs the R135 Appearance equip sequence in order while skipping only the redundant helper rebuild', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);
    const group = clothGroup(win);
    // Cloth2/Cloth8 carry the 'NoItemArms' prerequisite, so InventoryAllow runs
    // the full helper check (assets without prerequisites return before the
    // helper in the simulated R135 InventoryDisallow).
    const clothA = asset(win, 'Cloth', 'Cloth2');
    const clothB = asset(win, 'Cloth', 'Cloth8');
    expect(clothA && clothB).toBeTruthy();

    // Status check for one item: InventoryAllow -> InventoryDisallow ->
    // InventoryReplaceAppearance (base once) -> CharacterLoadEffect -> PoseRefresh.
    sim.clearCallOrder();
    expect(win.InventoryAllow(win.Player, clothA)).toBe(true);
    let order = sim.callOrder();
    expect(order.slice(0, 6)).toEqual([
      'InventoryDisallow',
      'InventoryReplaceAppearance',
      'InventoryWearItems',
      'InventoryRemove',
      'CharacterLoadEffect',
      'PoseRefresh',
    ]);
    let menuStats = sim.moduleStats('menu-cache');
    expect(menuStats.replaceAppearance).toMatchObject({ fastPathHits: 0, baseCalls: 1 });

    // Repeated check for the same group: fresh filtered input with the same
    // item references hits the snapshot; game-owned effect/pose refresh still runs.
    sim.clearCallOrder();
    expect(win.InventoryAllow(win.Player, clothB)).toBe(true);
    order = sim.callOrder();
    expect(order).toEqual(['InventoryDisallow', 'CharacterLoadEffect', 'PoseRefresh']);
    menuStats = sim.moduleStats('menu-cache');
    expect(menuStats.replaceAppearance).toMatchObject({ fastPathHits: 1, baseCalls: 1 });

    // Equip click sequence from R135 Appearance.js:1541-1563.
    sim.clearCallOrder();
    expect(win.InventoryAllow(win.Player, clothB)).toBe(true);
    win.CharacterAppearanceSetItem(win.Player, 'Cloth', clothB);
    win.CharacterRefresh(win.Player);
    const buildReturn = win.DialogInventoryBuild(win.Player, group);
    expect(buildReturn).toBeUndefined();

    order = sim.callOrder();
    const setIndex = order.indexOf('CharacterAppearanceSetItem');
    const refreshIndex = order.indexOf('CharacterRefresh');
    const buildIndex = order.indexOf('DialogInventoryBuild');
    expect(setIndex).toBeGreaterThanOrEqual(0);
    expect(refreshIndex).toBeGreaterThan(setIndex);
    expect(order.indexOf('CharacterLoadEffect', refreshIndex)).toBeGreaterThan(refreshIndex);
    expect(order.indexOf('PoseRefresh', refreshIndex)).toBeGreaterThan(refreshIndex);
    expect(buildIndex).toBeGreaterThan(refreshIndex);
    // DialogInventorySort ran via the BCO fast path (base function not called).
    expect(order.indexOf('DialogInventorySort')).toBe(-1);
    menuStats = sim.moduleStats('menu-cache');
    expect(menuStats.inventorySort.fastSorts).toBeGreaterThanOrEqual(1);

    // The item is worn and the rebuilt dialog shows it as Worn.
    expect(win.InventoryGet(win.Player, 'Cloth').Asset).toBe(clothB);
    const wornEntry = win.DialogInventory.find((entry) => entry.Worn === true);
    expect(wornEntry && wornEntry.Asset).toBe(clothB);
    const sortKeys = win.DialogInventory.map((entry) => entry.SortOrder);
    const expected = sortKeys
      .slice()
      .sort((x, y) => x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' }));
    expect(sortKeys).toEqual(expected);

    // Warm-up selection was requested by the build hook but did not run or
    // touch preview paths synchronously.
    expect(sim.moduleStats('warmup').selectionPending).toBeGreaterThan(0);
    expect(sim.state.imageGets).toEqual([]);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('invalidates helper snapshots on in-place helper changes and menu caches on inventory changes', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);
    const helper = win.CharacterLoadSimple('InventoryAllow');
    const items = [sim.createItem('HairDefault')];

    win.InventoryReplaceAppearance(helper, items);
    win.InventoryReplaceAppearance(helper, items);
    let stats = sim.moduleStats('menu-cache');
    expect(stats.replaceAppearance).toMatchObject({ fastPathHits: 1, baseCalls: 1 });

    // Foreign in-place change to the helper appearance forces a base rebuild.
    helper._Appearance = helper.Appearance.slice(0, -1);
    win.InventoryReplaceAppearance(helper, items);
    stats = sim.moduleStats('menu-cache');
    expect(stats.replaceAppearance.baseCalls).toBe(2);
    expect(helper.Appearance.some((item) => item.Asset.Name === 'HairDefault')).toBe(true);

    // Appearance map cache: miss then hit with fresh copies; inventory change misses.
    const mapA = win.AssetGetAllAppearanceForCharacter(win.Player);
    const mapB = win.AssetGetAllAppearanceForCharacter(win.Player);
    expect(mapB).not.toBe(mapA);
    stats = sim.moduleStats('menu-cache');
    expect(stats.appearance.hits).toBe(1);
    expect(stats.appearance.misses).toBe(1);
    win.Player.Inventory.push({ Group: 'Hair', Name: 'HairOwnedOnly' });
    win.AssetGetAllAppearanceForCharacter(win.Player);
    stats = sim.moduleStats('menu-cache');
    expect(stats.appearance.misses).toBe(2);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('propagates base-game errors unchanged through the menu fast-path hooks', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    win.DialogInventory = [{ SortOrder: 123 }, { SortOrder: 456 }];
    expect(() => win.DialogInventorySort()).toThrow(TypeError);
    expect(() => win.InventoryReplaceAppearance(win.CharacterLoadSimple('InventoryAllow'), null)).toThrow();
    expect(bcoErrors(sim)).toEqual([]);
  });
});

describe('BCO v1.5 - addon compatibility gate', () => {
  for (const mode of ['before', 'after']) {
    it(`preserves external addon hooks registered ${mode} BCO on every fast-path target`, async () => {
      let sim;
      let counts;
      if (mode === 'before') {
        sim = createSim();
        const external = registerExternalMod(sim.window, { targets: fastPathPriorities('before') });
        counts = external.counts;
        sim.loadBco();
        const bco = await sim.waitForBco();
        expect(bco).toBeTruthy();
      } else {
        sim = await bootSim();
        const external = registerExternalMod(sim.window, { targets: fastPathPriorities('after') });
        counts = external.counts;
      }
      track(sim);

      const results = exerciseFastPathTargets(sim);
      expect(results).toEqual({ appearanceEqual: true, sortEqual: true, helperBuilt: true, wrapEqual: true });

      // Every external hook (inner to BCO in this setup) must have run for
      // both calls on each target: BCO delegated instead of skipping next().
      for (const target of FAST_PATH_TARGETS) {
        expect(counts[target]).toBe(2);
      }
      const runtimeStats = sim.moduleStats('runtime');
      expect(runtimeStats.skipped).toBe(0);
      expect(sim.state.serverQueueProcessCalls).toBe(2);
      expect(bcoErrors(sim)).toEqual([]);
    });
  }

  it('propagates an external addon hook error unchanged', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    const api = win.bcModSdk.registerMod({
      name: 'ThrowingAddon',
      fullName: 'Throwing Test Addon',
      version: '1.0.0',
    });
    api.hookFunction('InventoryReplaceAppearance', -50, () => {
      throw new Error('external hook failure');
    });
    const helper = win.CharacterLoadSimple('InventoryAllow');
    expect(() => win.InventoryReplaceAppearance(helper, [sim.createItem('HairDefault')])).toThrow(
      'external hook failure',
    );
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('keeps the fast paths working when the SDK reports no external hooks', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);
    win.DialogInventory = [
      { SortOrder: 'b' },
      { SortOrder: 'a' },
    ];
    expect(win.DialogInventorySort()).toBeUndefined();
    expect(win.DialogInventory.map((item) => item.SortOrder)).toEqual(['a', 'b']);
    const stats = sim.moduleStats('menu-cache');
    expect(stats.inventorySort).toMatchObject({ fastSorts: 1, delegated: 0 });
    expect(bcoErrors(sim)).toEqual([]);
  });
});

describe('BCO v1.5 - lifecycle, cleanup and traffic preservation', () => {
  it('clears room-scoped warm state on ChatRoomLeave including queued selection', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);
    win.DialogInventoryBuild(win.Player, clothGroup(win));

    const before = cacheSnapshot(win.BCO.getDiagnostics(), 'image-warm.images');
    expect(before.entries).toBe(12);

    win.ChatRoomLeave();
    expect(win.ChatRoomData).toBeNull();
    const after = win.BCO.getDiagnostics();
    expect(after.caches.roomClears).toBeGreaterThanOrEqual(1);
    expect(cacheSnapshot(after, 'image-warm.images')).toMatchObject({ bytes: 0, entries: 0 });
    const warmStats = sim.moduleStats('warmup');
    expect(warmStats.pending).toBe(0);
    expect(warmStats.selectionPending).toBe(0);
    expect(warmStats.warmed).toBe(0);
    expect(sim.idlePending()).toBe(0);
    expect(sim.state.imageGets).toEqual([]);
    expect(sim.state.imageDeletes).toEqual([]);
    expect(sim.state.imageClears).toBe(0);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('disposes cleanly, removes all hooks and allows a clean re-initialisation', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    expect(sim.idlePending()).toBe(1);

    win.BCO.dispose();
    expect(win.BCO.status).toBe('disposed');
    expect(win.__BCO_LOADED__).toBe(false);
    const diag = win.BCO.getDiagnostics();
    expect(diag.caches.totalBytes).toBe(0);
    expect(diag.hooks).toEqual([]);
    expect(diag.modules.every((mod) => mod.status === 'disposed')).toBe(true);
    expect(sim.idlePending()).toBe(0);
    for (const info of win.bcModSdk.getPatchingInfo().values()) {
      expect(info.hookedByMods).not.toContain('BCO');
    }
    // Base game function still works after unload and does not schedule warm-up.
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    expect(win.DialogInventory).toHaveLength(12);
    expect(sim.idlePending()).toBe(0);

    // Re-initialise in the same page (window.__BCO_LOADED__ was cleared).
    delete win.BCO;
    sim.loadBco();
    const second = await sim.waitForBco();
    expect(second).toBeTruthy();
    expect(second.status).toBe('active');
    expect(second.getDiagnostics().hooks).toHaveLength(18);
    expect(second.getDiagnostics().modules.every((mod) => mod.status === 'active')).toBe(true);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('starts with missing optional game functions and skips only their hooks', async () => {
    const sim = track(await bootSim({ withOptionalFunctions: false }));
    const { window: win } = sim;
    const diag = win.BCO.getDiagnostics();
    expect(diag.modules.filter((m) => m.status !== 'active')).toEqual([]);
    expect(diag.hooks.length).toBeLessThan(18);
    expect(diag.diagnostics.counters['hooks.skipped']).toBeGreaterThan(0);
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });

  it('adds no network traffic during warm-up and leaves ChatRoomLastMessage untrimmed', async () => {
    const sim = track(await bootSim());
    const { window: win, document: doc } = sim;
    setupAppearance(sim);
    const outboundBefore = sim.state.outboundSequence;
    const emittedBefore = sim.state.emitted.length;
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    drainIdle(sim);
    expect(sim.state.outboundSequence).toBe(outboundBefore);
    expect(sim.state.emitted).toHaveLength(emittedBefore);
    expect(sim.state.sentChat).toEqual([]);

    const input = doc.getElementById('InputChat');
    for (let i = 0; i < 205; i++) {
      input.value = `v15-history-${i}`;
      win.ChatRoomSendChat();
    }
    expect(win.ChatRoomLastMessage).toHaveLength(206);
    expect(win.ChatRoomLastMessage[205]).toBe('v15-history-204');
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });
});
