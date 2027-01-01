/**
 * Black-box v1.7 integration tests for the built dist/bco.user.js userscript.
 *
 * Runs the real bundle in the simulated R135 page (JSDOM + official Mod SDK
 * v1.2.0). This is a simulation, not the live game. Tests cover the
 * CharacterLoadEffect/PoseRefresh cache for the shared InventoryAllow helper:
 * registration, repeated helper hits, fresh output copies, prerequisite
 * validation, non-helper delegation, in-place invalidation, external addon
 * delegation and base error propagation.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { bootSim, createSim } from '../helpers/bc-chat-sim.js';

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

function helperStats(sim) {
  return sim.moduleStats('menu-cache').helperDerived;
}

describe('BCO v1.7 - helper derived state cache registration', () => {
  it('registers 18 hooks and the session-scoped helperDerived cache provider', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    const diag = win.BCO.getDiagnostics();
    expect(diag.hooks).toHaveLength(18);
    const byTarget = Object.fromEntries(diag.hooks.map((hook) => [hook.target, hook]));
    expect(byTarget.CharacterLoadEffect).toMatchObject({
      owner: 'BCO',
      module: 'menu-cache',
      priority: 0,
      lifecycle: 'active',
    });
    expect(byTarget.PoseRefresh).toMatchObject({
      owner: 'BCO',
      module: 'menu-cache',
      priority: 0,
      lifecycle: 'active',
    });
    expect(cacheSnapshot(diag, 'menu-cache.helperDerived')).toMatchObject({
      category: 'appearance',
      priority: 3,
      scope: 'session',
    });
    expect(sim.moduleStats('menu-cache').helperDerived).toEqual({
      effect: { fastPathHits: 0, baseCalls: 0 },
      pose: { fastPathHits: 0, baseCalls: 0 },
      estimatedBytes: 0,
    });
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });
});

describe('BCO v1.7 - helper effect/pose cache in InventoryAllow', () => {
  it('skips repeated helper derived work but still runs validation and prerequisites', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);
    const clothA = win.AssetGet(win.Player.AssetFamily, 'Cloth', 'Cloth2');
    const clothB = win.AssetGet(win.Player.AssetFamily, 'Cloth', 'Cloth4');
    expect(clothA && clothB).toBeTruthy();

    // First check: base helper rebuild, effect and pose run once.
    sim.clearCallOrder();
    expect(win.InventoryAllow(win.Player, clothA)).toBe(true);
    expect(helperStats(sim)).toMatchObject({
      effect: { fastPathHits: 0, baseCalls: 1 },
      pose: { fastPathHits: 0, baseCalls: 1 },
    });
    let order = sim.callOrder();
    expect(order.filter((name) => name === 'CharacterLoadEffect')).toHaveLength(1);
    expect(order.filter((name) => name === 'PoseRefresh')).toHaveLength(1);

    // Reference output from the unhooked simulated base for the same helper appearance.
    const helper = win.CharacterLoadSimple('InventoryAllow');
    const reference = {
      Appearance: helper.Appearance,
      IsPlayer: () => false,
      ActivePoseMapping: { BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' },
      get ActivePose() {
        return Object.values(this.ActivePoseMapping);
      },
      PoseMapping: {},
    };
    sim.fn.CharacterLoadEffect(reference);
    sim.fn.PoseRefresh(reference);
    expect(helper.Effect).toEqual(reference.Effect);
    expect(helper.Attribute).toEqual(reference.Attribute);
    expect(helper.PoseMapping).toEqual(reference.PoseMapping);
    expect(helper.AllowedActivePoseMapping).toEqual(reference.AllowedActivePoseMapping);

    // Repeated same-group check: only InventoryDisallow is recorded; helper
    // derived base functions and the helper rebuild are skipped.
    sim.clearCallOrder();
    expect(win.InventoryAllow(win.Player, clothB)).toBe(true);
    expect(sim.callOrder()).toEqual(['InventoryDisallow']);
    expect(helperStats(sim)).toMatchObject({
      effect: { fastPathHits: 1, baseCalls: 1 },
      pose: { fastPathHits: 1, baseCalls: 1 },
    });

    // Caller mutation of helper outputs must not poison later hits.
    helper.Effect.push('InjectedByCaller');
    helper.AllowedActivePoseMapping.BodyUpper = ['InjectedByCaller'];
    expect(win.InventoryAllow(win.Player, clothB)).toBe(true);
    expect(helperStats(sim)).toMatchObject({
      effect: { fastPathHits: 2, baseCalls: 1 },
      pose: { fastPathHits: 2, baseCalls: 1 },
    });
    expect(helper.Effect).toEqual(reference.Effect);
    expect(helper.AllowedActivePoseMapping).toEqual(reference.AllowedActivePoseMapping);

    // Wearing ItemArms changes the helper appearance and blocks Cloth assets
    // with the NoItemArms prerequisite. Validation must still return false and
    // show the prerequisite message instead of trusting an old helper snapshot.
    win.Player._Appearance = [sim.createItem('HairDefault'), sim.createItem('ArmRope')];
    expect(win.InventoryAllow(win.Player, clothB)).toBe(false);
    expect(sim.state.dialogStatus).toBe('PrerequisiteMustFreeArmsFirst');
    expect(helperStats(sim)).toMatchObject({
      effect: { fastPathHits: 2, baseCalls: 2 },
      pose: { fastPathHits: 2, baseCalls: 2 },
    });

    // A repeated blocked check caches the new helper state but still returns false.
    expect(win.InventoryAllow(win.Player, clothA)).toBe(false);
    expect(helperStats(sim)).toMatchObject({
      effect: { fastPathHits: 3, baseCalls: 2 },
      pose: { fastPathHits: 3, baseCalls: 2 },
    });
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });

  it('does not count or skip non-helper CharacterLoadEffect and PoseRefresh calls', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);
    const before = JSON.parse(JSON.stringify(helperStats(sim)));

    sim.clearCallOrder();
    win.CharacterRefresh(win.Player);
    let order = sim.callOrder();
    const refreshIndex = order.indexOf('CharacterRefresh');
    expect(refreshIndex).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('CharacterLoadEffect', refreshIndex)).toBeGreaterThan(refreshIndex);
    expect(order.indexOf('PoseRefresh', refreshIndex)).toBeGreaterThan(refreshIndex);
    expect(order.filter((name) => name === 'CharacterLoadEffect')).toHaveLength(1);
    expect(order.filter((name) => name === 'PoseRefresh')).toHaveLength(1);

    sim.clearCallOrder();
    win.CharacterLoadEffect(win.Player);
    win.PoseRefresh(win.Player);
    order = sim.callOrder();
    expect(order).toEqual(['CharacterLoadEffect', 'PoseRefresh']);
    expect(helperStats(sim)).toEqual(before);
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });

  it('invalidates effect and pose snapshots on in-place helper input changes', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);
    const helper = win.CharacterLoadSimple('InventoryAllow');
    const item = sim.createItem('HairDefault', {
      Property: { Effect: ['Shine'], Attribute: ['AttrA'] },
    });
    helper._Appearance = [item];

    win.CharacterLoadEffect(helper);
    win.PoseRefresh(helper);
    expect(helperStats(sim)).toMatchObject({
      effect: { fastPathHits: 0, baseCalls: 1 },
      pose: { fastPathHits: 0, baseCalls: 1 },
    });
    expect(helper.Effect).toEqual(['Shine']);
    expect(helper.Attribute).toEqual(['AttrA']);
    const expectedPoseMapping = JSON.parse(JSON.stringify(helper.PoseMapping));
    const expectedAllowedPoseMapping = JSON.parse(JSON.stringify(helper.AllowedActivePoseMapping));

    win.CharacterLoadEffect(helper);
    win.PoseRefresh(helper);
    expect(helperStats(sim)).toMatchObject({
      effect: { fastPathHits: 1, baseCalls: 1 },
      pose: { fastPathHits: 1, baseCalls: 1 },
    });

    // Mutate item property arrays in place: the next effect call must reach base.
    item.Property.Effect = ['Tight'];
    item.Property.Attribute = ['AttrB'];
    win.CharacterLoadEffect(helper);
    expect(helperStats(sim).effect).toMatchObject({ fastPathHits: 1, baseCalls: 2 });
    expect(helper.Effect).toEqual(['Tight']);
    expect(helper.Attribute).toEqual(['AttrB']);
    win.CharacterLoadEffect(helper);
    expect(helperStats(sim).effect).toMatchObject({ fastPathHits: 2, baseCalls: 2 });

    // Change the active pose input: the pose snapshot must miss.
    helper.ActivePoseMapping = { BodyLower: 'Kneel', BodyUpper: 'BaseUpper' };
    win.PoseRefresh(helper);
    expect(helperStats(sim).pose).toMatchObject({ fastPathHits: 1, baseCalls: 2 });
    expect(helper.PoseMapping).toEqual({ BodyLower: 'Kneel', BodyUpper: 'BaseUpper' });
    expect(helper.AllowedActivePoseMapping).toEqual(expectedAllowedPoseMapping);
    win.PoseRefresh(helper);
    expect(helperStats(sim).pose).toMatchObject({ fastPathHits: 2, baseCalls: 2 });

    // With no active pose input, the previous PoseMapping feeds the fallback.
    helper.ActivePoseMapping = {};
    win.PoseRefresh(helper);
    expect(helperStats(sim).pose).toMatchObject({ fastPathHits: 2, baseCalls: 3 });
    expect(helper.PoseMapping).toEqual({ BodyLower: 'Kneel', BodyUpper: 'BaseUpper' });
    win.PoseRefresh(helper);
    expect(helperStats(sim).pose).toMatchObject({ fastPathHits: 3, baseCalls: 3 });

    // Change the previous pose mapping input that the base fallback uses.
    helper.PoseMapping = { BodyLower: 'BaseLower', BodyUpper: 'Hogtied' };
    win.PoseRefresh(helper);
    expect(helperStats(sim).pose).toMatchObject({ fastPathHits: 3, baseCalls: 4 });
    expect(helper.PoseMapping).toEqual({ BodyLower: 'BaseLower', BodyUpper: 'Hogtied' });
    win.PoseRefresh(helper);
    expect(helperStats(sim).pose).toMatchObject({ fastPathHits: 4, baseCalls: 4 });
    expect(expectedPoseMapping).toEqual({ BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' });

    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });
});

describe('BCO v1.7 - helper cache addon compatibility and errors', () => {
  for (const target of ['CharacterLoadEffect', 'PoseRefresh']) {
    it(`external addon on ${target} disables only that target's helper fast path`, async () => {
      const sim = track(createSim());
      const { window: win } = sim;
      const ext = win.bcModSdk.registerMod({
        name: `Ext-${target}`,
        fullName: `External ${target} Addon`,
        version: '1.0.0',
      });
      let externalCalls = 0;
      ext.hookFunction(target, -50, (args, next) => {
        externalCalls += 1;
        return next(args);
      });
      sim.loadBco();
      await sim.waitForBco();
      expect(win.BCO.status).toBe('active');

      const helper = win.CharacterLoadSimple('InventoryAllow');
      helper._Appearance = [sim.createItem('HairDefault')];
      win.CharacterLoadEffect(helper);
      win.PoseRefresh(helper);
      win.CharacterLoadEffect(helper);
      win.PoseRefresh(helper);

      if (target === 'CharacterLoadEffect') {
        expect(helperStats(sim).effect).toMatchObject({ fastPathHits: 0, baseCalls: 2 });
        expect(helperStats(sim).pose).toMatchObject({ fastPathHits: 1, baseCalls: 1 });
      } else {
        expect(helperStats(sim).effect).toMatchObject({ fastPathHits: 1, baseCalls: 1 });
        expect(helperStats(sim).pose).toMatchObject({ fastPathHits: 0, baseCalls: 2 });
      }
      expect(externalCalls).toBe(2);
      expect(bcoErrors(sim)).toEqual([]);
      expect(sim.capture.windowErrors).toEqual([]);
    });
  }

  it('propagates base errors from CharacterLoadEffect and PoseRefresh unchanged', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    const effectError = new Error('base effect failure');
    const poseError = new Error('base pose failure');

    const effectItem = sim.createItem('HairDefault');
    Object.defineProperty(effectItem.Property, 'Effect', {
      get() {
        throw effectError;
      },
    });
    const effectHelper = win.CharacterLoadSimple('InventoryAllow');
    effectHelper._Appearance = [effectItem];
    expect(() => win.CharacterLoadEffect(effectHelper)).toThrow(effectError);

    const poseHelper = {
      CharacterID: 'InventoryAllow',
      Type: 'simple',
      _Appearance: [sim.createItem('HairDefault')],
      get Appearance() {
        return this._Appearance;
      },
      IsPlayer() {
        return false;
      },
      ActivePoseMapping: { BodyLower: 'BaseLower', BodyUpper: 'BaseUpper' },
      get ActivePose() {
        return Object.values(this.ActivePoseMapping);
      },
      PoseMapping: {},
      get AllowedActivePoseMapping() {
        return {};
      },
      set AllowedActivePoseMapping(_value) {
        throw poseError;
      },
    };
    expect(() => win.PoseRefresh(poseHelper)).toThrow(poseError);

    expect(sim.diagnostics().diagnostics.counters['hooks.errors'] ?? 0).toBe(0);
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });
});
