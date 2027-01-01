/**
 * Black-box v1.3 integration tests for the built dist/bco.user.js userscript.
 *
 * These tests run the real userscript bundle inside the simulated Bondage Club
 * R135 page (JSDOM + official Mod SDK v1.2.0). The simulation is not the live
 * game and has no layout engine or network. Menu paths use the small
 * R135-shaped fixture in tests/helpers/bc-chat-sim.js.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { bootSim } from '../helpers/bc-chat-sim.js';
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

const EXPECTED_PREFETCH_PATHS = [
  'Screens/Character/Appearance/Text_Appearance.csv',
  'Screens/Character/Wardrobe/Text_Wardrobe.csv',
  'Screens/Character/InformationSheet/Text_InformationSheet.csv',
  'Screens/Character/Preference/Text_Preference.csv',
  'Assets/LayerNames.csv',
  'Assets/ColorGroups.csv',
  'Screens/Character/FriendList/Text_FriendList.csv',
  'Screens/Character/Title/Text_Title.csv',
  'Screens/Character/OnlineProfile/Text_OnlineProfile.csv',
  'Screens/Character/BackgroundSelection/Text_BackgroundSelection.csv',
  'Screens/Character/Relog/Text_Relog.csv',
];

function bcoErrors(sim) {
  return sim.capture.error.filter((line) => line.includes('[BCO]'));
}

function mapToNames(map) {
  const out = {};
  map.forEach((list, group) => {
    out[group] = list.map((asset) => asset.Name);
  });
  return out;
}

/** Reference R135 AssetGetAllAppearanceForCharacter built only from unhooked sim helpers. */
function referenceAppearanceNames(win, char) {
  const map = new Map();
  for (const a of win.Asset) {
    if (
      a.Group.Family === char.AssetFamily &&
      a.Group.IsAppearance() &&
      win.CharacterAppearanceGenderAllowed(a) &&
      win.InventoryAvailable(char, a.Name, a.Group.Name)
    ) {
      if (!map.has(a.Group.Name)) map.set(a.Group.Name, []);
      map.get(a.Group.Name).push(a);
    }
  }
  return mapToNames(map);
}

async function startPreload(sim) {
  expect(sim.moduleStats('menu-preload')).toEqual({
    started: false,
    finished: false,
    unavailable: false,
    prefetched: 0,
    deferred: 0,
    errors: 0,
    remaining: EXPECTED_PREFETCH_PATHS.length,
  });
  sim.resolveGameReady();
  await sim.sleep(5);
  expect(sim.moduleStats('menu-preload').started).toBe(true);
}

describe('BCO v1.3 - menu-preload integration', () => {
  it('waits for startup, prefetches the 11 verified targets one per idle step in order, and is idempotent', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;

    // Nothing fetched before essential startup (GameReadyState.load) resolves.
    expect(sim.textFetches()).toEqual([]);
    expect(sim.idlePending()).toBe(0);

    await startPreload(sim);
    expect(sim.idlePending()).toBe(1);
    expect(sim.textFetches()).toEqual([]);
    expect(sim.state.idle.options.at(-1)).toEqual({ timeout: BCO_LIMITS.MENU_PRELOAD_IDLE_TIMEOUT_MS });

    for (let i = 0; i < EXPECTED_PREFETCH_PATHS.length; i++) {
      expect(sim.idlePending()).toBe(1);
      expect(sim.flushIdle()).toBe(1);
      expect(sim.textFetches()).toEqual(EXPECTED_PREFETCH_PATHS.slice(0, i + 1));
      expect(sim.moduleStats('menu-preload').prefetched).toBe(i + 1);
      expect(sim.moduleStats('menu-preload').remaining).toBe(EXPECTED_PREFETCH_PATHS.length - (i + 1));
    }

    expect(sim.idlePending()).toBe(0);
    expect(sim.moduleStats('menu-preload')).toEqual({
      started: true,
      finished: true,
      unavailable: false,
      prefetched: EXPECTED_PREFETCH_PATHS.length,
      deferred: 0,
      errors: 0,
      remaining: 0,
    });
    for (const path of EXPECTED_PREFETCH_PATHS) {
      expect(sim.state.textFetchCounts[path]).toBe(1);
    }
    // All idle requests used the bounded timeout from BCO_LIMITS.
    expect(sim.state.idle.requested).toBe(EXPECTED_PREFETCH_PATHS.length);
    for (const options of sim.state.idle.options) {
      expect(options).toEqual({ timeout: BCO_LIMITS.MENU_PRELOAD_IDLE_TIMEOUT_MS });
    }

    // Shared TextAllScreenCache semantics: a later game load/prefetch does not fetch again.
    const again = win.TextPrefetch('Character', 'Wardrobe');
    expect(again).toBe(win.TextPrefetchFile('Screens/Character/Wardrobe/Text_Wardrobe.csv'));
    expect(win.TextPrefetchFile('Assets/LayerNames.csv')).toBe(win.TextPrefetchFile('Assets/LayerNames.csv'));
    win.TextLoad('Appearance');
    expect(sim.textFetches()).toEqual(EXPECTED_PREFETCH_PATHS);
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });

  it('defers with one bounded retry while a screen is loading and does not consume the queue', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    await startPreload(sim);
    expect(sim.idlePending()).toBe(1);

    const realSetTimeout = win.setTimeout.bind(win);
    const realClearTimeout = win.clearTimeout.bind(win);
    const scheduled = [];
    let nextId = 500000;
    let cleared = 0;
    win.setTimeout = (fn, delay) => {
      const id = nextId++;
      scheduled.push({ id, fn, delay, cleared: false });
      return id;
    };
    win.clearTimeout = (id) => {
      cleared += 1;
      const entry = scheduled.find((item) => item.id === id);
      if (entry) entry.cleared = true;
    };
    try {
      win.ScreenIsLoading = true;
      expect(sim.flushIdle()).toBe(1);
      expect(sim.textFetches()).toEqual([]);
      expect(sim.moduleStats('menu-preload')).toMatchObject({
        started: true,
        finished: false,
        prefetched: 0,
        deferred: 1,
        remaining: EXPECTED_PREFETCH_PATHS.length,
      });
      expect(scheduled).toHaveLength(1);
      expect(scheduled[0].delay).toBe(BCO_LIMITS.MENU_PRELOAD_BUSY_RETRY_MS);
      expect(sim.idlePending()).toBe(0);

      // Screen finishes loading; the retry schedules an idle step, which prefetches one file.
      win.ScreenIsLoading = false;
      scheduled[0].fn();
      expect(sim.idlePending()).toBe(1);
      expect(sim.flushIdle()).toBe(1);
      expect(sim.textFetches()).toEqual([EXPECTED_PREFETCH_PATHS[0]]);
      expect(sim.moduleStats('menu-preload')).toMatchObject({
        prefetched: 1,
        deferred: 1,
        remaining: EXPECTED_PREFETCH_PATHS.length - 1,
      });

      // Disposal cancels the queued idle callback and clears any retry timeout.
      win.ScreenIsLoading = true;
      sim.flushIdle();
      expect(scheduled).toHaveLength(2);
      const retryBeforeDispose = cleared;
      win.BCO.dispose();
      expect(cleared).toBe(retryBeforeDispose + 1);
      expect(scheduled[1].cleared).toBe(true);
      expect(sim.idlePending()).toBe(0);
      expect(sim.textFetches()).toEqual([EXPECTED_PREFETCH_PATHS[0]]);
    } finally {
      win.setTimeout = realSetTimeout;
      win.clearTimeout = realClearTimeout;
    }
  });

  it('cancels pending prefetch work on BCO.dispose without fetching more files', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    await startPreload(sim);
    expect(sim.idlePending()).toBe(1);

    win.BCO.dispose();
    expect(win.BCO.status).toBe('disposed');
    expect(sim.idlePending()).toBe(0);
    expect(sim.state.idle.cancelled).toBeGreaterThanOrEqual(1);
    expect(sim.flushIdle()).toBe(0);
    expect(sim.textFetches()).toEqual([]);
    expect(sim.moduleStats('menu-preload')).toBeNull();
    const patching = win.bcModSdk.getPatchingInfo();
    for (const info of patching.values()) expect(info.hookedByMods).not.toContain('BCO');
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('stops gracefully without errors when menu functions are unavailable', async () => {
    const sim = track(await bootSim({ withMenuFunctions: false }));
    const { window: win } = sim;
    const diag = win.BCO.getDiagnostics();
    expect(diag.modules.filter((m) => m.status !== 'active')).toEqual([]);

    expect(sim.moduleStats('menu-cache').hooks).toEqual({
      appearanceMap: false,
      inventorySort: false,
      replaceAppearance: false,
      characterLoadEffect: false,
      poseRefresh: false,
    });
    expect(diag.diagnostics.counters['hooks.skipped'] || 0).toBeGreaterThanOrEqual(5);

    sim.resolveGameReady();
    await sim.sleep(5);
    expect(sim.idlePending()).toBe(1);
    expect(sim.flushIdle()).toBe(1);
    expect(sim.moduleStats('menu-preload')).toEqual({
      started: true,
      finished: true,
      unavailable: true,
      prefetched: 0,
      deferred: 0,
      errors: 0,
      remaining: 0,
    });
    expect(sim.idlePending()).toBe(0);
    expect(sim.textFetches()).toEqual([]);
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });
});

describe('BCO v1.3 - menu-cache AssetGetAllAppearanceForCharacter integration', () => {
  it('caches by inventory/screen/space/chat-room/asset inputs, returns fresh copies, and stays bounded', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    sim.setScreen('Character', 'Appearance');
    win.Player.Inventory = [{ Group: 'Hair', Name: 'HairOwnedOnly' }];
    win.Player._Appearance = [sim.createItem('HairDefault')];

    const stats = () => sim.moduleStats('menu-cache');
    expect(stats().appearance.limit).toBe(BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES);
    expect(stats().hooks).toEqual({
      appearanceMap: true,
      inventorySort: true,
      replaceAppearance: true,
      characterLoadEffect: true,
      poseRefresh: true,
    });

    // First call: miss, correct R135 result.
    const first = win.AssetGetAllAppearanceForCharacter(win.Player);
    expect(stats().appearance).toMatchObject({ size: 1, hits: 0, misses: 1, evictions: 0, bypasses: 0 });
    expect(mapToNames(first)).toEqual(referenceAppearanceNames(win, win.Player));
    expect(mapToNames(first).Hair).toEqual([
      'HairDefault',
      'HairPonytail',
      'HairShort',
      'HairOwnedOnly',
      'HairAppearanceBought',
    ]);
    expect(mapToNames(first).Cloth).toHaveLength(12);
    expect(mapToNames(first).Cloth).not.toContain('ClothOwnedOnly');

    // Hit: caller mutations must not poison the cache; each hit returns fresh Map and arrays.
    first.get('Hair').push({ Name: 'InjectedByCaller' });
    first.set('Bogus', []);
    first.delete('Cloth');
    const second = win.AssetGetAllAppearanceForCharacter(win.Player);
    expect(second).not.toBe(first);
    expect(mapToNames(second)).toEqual(referenceAppearanceNames(win, win.Player));
    expect(mapToNames(second).Cloth).toHaveLength(12);
    const hairFromSecond = second.get('Hair');
    const third = win.AssetGetAllAppearanceForCharacter(win.Player);
    expect(third.get('Hair')).not.toBe(hairFromSecond);
    expect(Array.from(third.keys())).toEqual(Array.from(second.keys()));
    expect(stats().appearance).toMatchObject({ size: 1, hits: 2, misses: 1 });

    // Inventory change invalidates.
    win.Player.Inventory.push({ Group: 'Cloth', Name: 'ClothOwnedOnly' });
    const withOwned = win.AssetGetAllAppearanceForCharacter(win.Player);
    expect(mapToNames(withOwned)).toEqual(referenceAppearanceNames(win, win.Player));
    expect(mapToNames(withOwned).Cloth).toContain('ClothOwnedOnly');
    expect(stats().appearance).toMatchObject({ hits: 2, misses: 2 });

    // Screen + chat-room flag + chat space changes invalidate and affect availability/gender.
    sim.setScreen('Online', 'ChatRoom');
    sim.setChatSpace('X');
    const inRoomMixed = win.AssetGetAllAppearanceForCharacter(win.Player);
    expect(mapToNames(inRoomMixed)).toEqual(referenceAppearanceNames(win, win.Player));
    expect(mapToNames(inRoomMixed).Hair).toContain('HairChatOnly');
    expect(mapToNames(inRoomMixed).Hair).not.toContain('HairAppearanceBought');
    expect(mapToNames(inRoomMixed).Hair).toContain('HairPonytail');
    expect(mapToNames(inRoomMixed).Hair).toContain('HairShort');

    sim.setChatSpace('M');
    const inMaleOnly = win.AssetGetAllAppearanceForCharacter(win.Player);
    expect(mapToNames(inMaleOnly)).toEqual(referenceAppearanceNames(win, win.Player));
    expect(mapToNames(inMaleOnly).Hair).not.toContain('HairPonytail');
    expect(mapToNames(inMaleOnly).Hair).toContain('HairShort');
    expect(mapToNames(inMaleOnly).Cloth).not.toContain('Cloth3');

    sim.setChatSpace('');
    const inFemaleOnly = win.AssetGetAllAppearanceForCharacter(win.Player);
    expect(mapToNames(inFemaleOnly)).toEqual(referenceAppearanceNames(win, win.Player));
    expect(mapToNames(inFemaleOnly).Hair).toContain('HairPonytail');
    expect(mapToNames(inFemaleOnly).Hair).not.toContain('HairShort');
    expect(mapToNames(inFemaleOnly).Cloth).toContain('Cloth3');

    // In-chat-room flag alone changes the gender filter (override the game helper).
    sim.setScreen('Character', 'Appearance');
    sim.setChatSpace('M');
    const originalInRoom = win.ServerPlayerIsInChatRoom;
    try {
      win.ServerPlayerIsInChatRoom = () => true;
      const flagged = win.AssetGetAllAppearanceForCharacter(win.Player);
      expect(mapToNames(flagged)).toEqual(referenceAppearanceNames(win, win.Player));
      expect(mapToNames(flagged).Hair).not.toContain('HairPonytail');
    } finally {
      win.ServerPlayerIsInChatRoom = originalInRoom;
    }
    sim.setChatSpace('X');

    // Asset table growth changes the key and the result.
    const beforeGrowth = win.AssetGetAllAppearanceForCharacter(win.Player);
    expect(mapToNames(beforeGrowth).Cloth).not.toContain('ClothNew');
    sim.addAsset({
      group: 'Cloth',
      name: 'ClothNew',
      availableLocations: ['Appearance'],
      value: 0,
      prerequisite: ['NoItemArms'],
    });
    const afterGrowth = win.AssetGetAllAppearanceForCharacter(win.Player);
    expect(mapToNames(afterGrowth)).toEqual(referenceAppearanceNames(win, win.Player));
    expect(mapToNames(afterGrowth).Cloth).toContain('ClothNew');

    // Different family invalidates.
    const otherFamily = { AssetFamily: 'OtherFamily', Inventory: [] };
    const otherMap = win.AssetGetAllAppearanceForCharacter(otherFamily);
    expect(mapToNames(otherMap)).toEqual({});
    expect(stats().appearance.misses).toBeGreaterThanOrEqual(7);

    // Bypass path (unreadable context) delegates to base and is counted.
    const bypassBefore = stats().appearance.bypasses;
    const missesBefore = stats().appearance.misses;
    win.CurrentModule = undefined;
    const bypassed = win.AssetGetAllAppearanceForCharacter(win.Player);
    expect(mapToNames(bypassed)).toEqual(referenceAppearanceNames(win, win.Player));
    expect(stats().appearance.bypasses).toBe(bypassBefore + 1);
    expect(stats().appearance.misses).toBe(missesBefore);
    sim.setScreen('Character', 'Appearance');

    // Fill beyond the bound with distinct chat spaces; the cache stays at the limit.
    for (const space of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L']) {
      sim.setChatSpace(space);
      win.AssetGetAllAppearanceForCharacter(win.Player);
      expect(stats().appearance.size).toBeLessThanOrEqual(BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES);
    }
    expect(stats().appearance.size).toBe(BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES);
    expect(stats().appearance.evictions).toBeGreaterThanOrEqual(1);
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });
});

describe('BCO v1.3 - menu-cache DialogInventorySort integration', () => {
  it('sorts in place with identical ICU order and delegates invalid inputs to the base', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    const stats = () => sim.moduleStats('menu-cache').inventorySort;

    const source = [
      { id: 'a', SortOrder: '6Cloth10' },
      { id: 'b', SortOrder: '6Cloth2' },
      { id: 'c', SortOrder: '6Cloth1' },
      { id: 'd', SortOrder: '6clothing' },
      { id: 'e', SortOrder: '6Éclair' },
      { id: 'f', SortOrder: '6Eclair' },
      { id: 'g', SortOrder: '10Blocked' },
      { id: 'h', SortOrder: '2' },
      { id: 'i', SortOrder: '10' },
      { id: 'j', SortOrder: '6a1b10' },
      { id: 'k', SortOrder: '6a1b2' },
    ];
    const expectedOrder = source
      .slice()
      .sort((x, y) => x.SortOrder.localeCompare(y.SortOrder, undefined, { numeric: true, sensitivity: 'base' }))
      .map((item) => item.SortOrder);

    const originalRefs = source.slice();
    win.DialogInventory = source;
    const returned = win.DialogInventorySort();
    expect(returned).toBeUndefined();
    expect(win.DialogInventory).toBe(source);
    expect(source.map((item) => item.SortOrder)).toEqual(expectedOrder);
    // Same element objects, only order changed.
    expect(new Set(source)).toEqual(new Set(originalRefs));
    expect(stats()).toEqual({ fastSorts: 1, delegated: 0 });

    // Empty array is a valid fast sort.
    win.DialogInventory = [];
    expect(win.DialogInventorySort()).toBeUndefined();
    expect(stats()).toEqual({ fastSorts: 2, delegated: 0 });

    // Non-string SortOrder: delegate to the base, which throws just like R135.
    win.DialogInventory = [{ SortOrder: '2' }, { SortOrder: 5 }];
    expect(() => win.DialogInventorySort()).toThrow(TypeError);
    expect(stats()).toEqual({ fastSorts: 2, delegated: 1 });

    // Non-array DialogInventory: delegate to the base, which throws just like R135.
    win.DialogInventory = null;
    expect(() => win.DialogInventorySort()).toThrow(TypeError);
    expect(stats()).toEqual({ fastSorts: 2, delegated: 2 });

    // After dispose the hook is removed and the base function behaves as R135.
    win.BCO.dispose();
    expect(win.BCO.status).toBe('disposed');
    const patching = win.bcModSdk.getPatchingInfo();
    expect(patching.get('DialogInventorySort').hookedByMods).not.toContain('BCO');
    win.DialogInventory = [{ SortOrder: '6Cloth10' }, { SortOrder: '6Cloth2' }];
    win.DialogInventorySort();
    expect(win.DialogInventory.map((item) => item.SortOrder)).toEqual(['6Cloth2', '6Cloth10']);
    expect(bcoErrors(sim)).toEqual([]);
  });
});

describe('BCO v1.3 - menu-cache InventoryReplaceAppearance helper integration', () => {
  it('skips identical helper rebuilds, rebuilds on real changes, and keeps group-build results correct', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    sim.setScreen('Character', 'Appearance');
    win.Player.Inventory = [];
    const hair = sim.createItem('HairDefault');
    win.Player._Appearance = [hair];
    const helper = win.CharacterLoadSimple('InventoryAllow');
    const stats = () => sim.moduleStats('menu-cache').replaceAppearance;

    // Direct repeated calls with new arrays holding the same Item references.
    const itemsA = win.Player.Appearance.filter((item) => item.Asset.Group.Name !== 'Cloth');
    expect(win.InventoryReplaceAppearance(helper, itemsA)).toBeUndefined();
    expect(stats()).toMatchObject({ fastPathHits: 0, baseCalls: 1 });
    expect(helper.Appearance.map((item) => item.Asset.Name)).toEqual(['HairDefault']);
    const outputRefs = helper.Appearance.slice();

    const itemsB = win.Player.Appearance.filter((item) => item.Asset.Group.Name !== 'Cloth');
    expect(itemsB).not.toBe(itemsA);
    expect(win.InventoryReplaceAppearance(helper, itemsB)).toBeUndefined();
    expect(stats()).toMatchObject({ fastPathHits: 1, baseCalls: 1 });
    expect(helper.Appearance).toHaveLength(outputRefs.length);
    for (let i = 0; i < outputRefs.length; i++) expect(helper.Appearance[i]).toBe(outputRefs[i]);

    // Real Cloth group build: even assets have prerequisites and exercise the helper.
    const clothGroup = win.AssetGroup.find((group) => group.Name === 'Cloth');
    win.DialogInventoryBuild(win.Player, clothGroup);
    expect(win.DialogInventory.map((item) => item.Asset.Name)).toEqual([
      'Cloth1',
      'Cloth2',
      'Cloth3',
      'Cloth4',
      'Cloth5',
      'Cloth6',
      'Cloth7',
      'Cloth8',
      'Cloth9',
      'Cloth10',
      'Cloth11',
      'Cloth12',
    ]);
    // Six even Cloth assets hit the helper fast path; no base rebuilds were needed.
    expect(stats()).toMatchObject({ fastPathHits: 7, baseCalls: 1 });
    expect(sim.moduleStats('menu-cache').inventorySort.fastSorts).toBe(1);

    // A second identical build reuses everything.
    win.DialogInventoryBuild(win.Player, clothGroup);
    expect(stats()).toMatchObject({ fastPathHits: 13, baseCalls: 1 });
    expect(win.DialogInventory.map((item) => item.Asset.Name)).toHaveLength(12);

    // Non-Cloth appearance changes invalidate the helper snapshot; one base rebuild then hits again.
    win.Player._Appearance = [sim.createItem('HairPonytail')];
    win.DialogInventoryBuild(win.Player, clothGroup);
    expect(stats()).toMatchObject({ fastPathHits: 18, baseCalls: 2 });
    expect(helper.Appearance.map((item) => item.Asset.Name)).toEqual(['HairPonytail']);
    expect(win.DialogInventory.map((item) => item.Asset.Name)).toHaveLength(12);

    // Tampering with the helper Appearance forces a rebuild too.
    helper._Appearance = [sim.createItem('HairShort')];
    win.DialogInventoryBuild(win.Player, clothGroup);
    expect(stats()).toMatchObject({ fastPathHits: 23, baseCalls: 3 });
    expect(helper.Appearance.map((item) => item.Asset.Name)).toEqual(['HairPonytail']);
    expect(win.DialogInventory.map((item) => item.Asset.Name)).toHaveLength(12);

    // Wearing ItemArms makes prerequisite-gated Cloth items disallowed; fast hits still use a correct helper.
    win.Player._Appearance = [sim.createItem('HairPonytail'), sim.createItem('ArmRope')];
    win.DialogInventoryBuild(win.Player, clothGroup);
    expect(stats()).toMatchObject({ fastPathHits: 28, baseCalls: 4 });
    expect(win.DialogInventory.map((item) => item.Asset.Name)).toEqual([
      'Cloth1',
      'Cloth3',
      'Cloth5',
      'Cloth7',
      'Cloth9',
      'Cloth11',
    ]);
    expect(helper.Appearance.map((item) => item.Asset.Name)).toEqual(['HairPonytail', 'ArmRope']);

    // Custom options and non-helper characters always use the base.
    const filteredNow = win.Player.Appearance.filter((item) => item.Asset.Group.Name !== 'Cloth');
    win.InventoryReplaceAppearance(helper, filteredNow, { neverFallback: true });
    expect(stats()).toMatchObject({ fastPathHits: 28, baseCalls: 5 });
    const other = {
      CharacterID: 'OtherCharacter',
      AssetFamily: 'Female3DCG',
      Inventory: [],
      PermissionItems: {},
      _Appearance: [],
      get Appearance() {
        return this._Appearance;
      },
      set Appearance(value) {
        this._Appearance = Array.isArray(value) ? value : [];
      },
      IsPlayer() {
        return false;
      },
    };
    win.InventoryReplaceAppearance(other, filteredNow);
    expect(stats()).toMatchObject({ fastPathHits: 28, baseCalls: 6 });
    expect(other.Appearance.map((item) => item.Asset.Name)).toEqual(['HairPonytail', 'ArmRope']);

    // Invalid items take the base path and the game's normal error reporting is not suppressed.
    const errorsBefore = sim.capture.error.length;
    const bogus = { Asset: { Group: { Name: 'Cloth' }, Name: 'Bogus' }, Property: {}, Color: [], Difficulty: 0 };
    win.InventoryReplaceAppearance(helper, [bogus]);
    expect(stats()).toMatchObject({ fastPathHits: 28, baseCalls: 7 });
    expect(sim.capture.error.length).toBeGreaterThan(errorsBefore);
    expect(sim.capture.error.at(-1)).toContain('Skipping 1 invalid items');
    // The base rebuild drops the invalid Cloth item and keeps the mandatory Hair item.
    expect(helper.Appearance.map((item) => item.Asset.Name)).toEqual(['HairPonytail']);

    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });

  it('normalizes unnormalized items through the base once and hits on later identical calls', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    sim.setScreen('Character', 'Appearance');
    win.Player.Inventory = [];
    win.Player._Appearance = [sim.createItem('HairDefault')];
    const helper = win.CharacterLoadSimple('InventoryAllow');
    const stats = () => sim.moduleStats('menu-cache').replaceAppearance;

    const item = sim.createItem('HairPonytail', { Property: null, Color: null, Difficulty: 'bad' });
    expect(win.InventoryReplaceAppearance(helper, [item])).toBeUndefined();
    expect(item.Property).toEqual({});
    expect(Array.isArray(item.Color)).toBe(true);
    expect(typeof item.Difficulty).toBe('number');
    expect(Number.isFinite(item.Difficulty)).toBe(true);
    expect(stats()).toMatchObject({ fastPathHits: 0, baseCalls: 1 });

    // The stored snapshot was taken after normalization, so the identical call is a fast hit.
    expect(win.InventoryReplaceAppearance(helper, [item])).toBeUndefined();
    expect(stats()).toMatchObject({ fastPathHits: 1, baseCalls: 1 });
    expect(helper.Appearance.map((entry) => entry.Asset.Name)).toEqual(['HairPonytail']);

    // After dispose, hooks are gone and the base rebuilds normally.
    win.BCO.dispose();
    const patching = win.bcModSdk.getPatchingInfo();
    expect(patching.get('InventoryReplaceAppearance').hookedByMods).not.toContain('BCO');
    helper._Appearance = [sim.createItem('HairShort')];
    expect(win.InventoryReplaceAppearance(helper, [item])).toBeUndefined();
    expect(helper.Appearance.map((entry) => entry.Asset.Name)).toEqual(['HairPonytail']);
    expect(bcoErrors(sim)).toEqual([]);
  });
});
