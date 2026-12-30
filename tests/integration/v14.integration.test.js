/**
 * Black-box v1.4 integration tests for the built dist/bco.user.js userscript.
 *
 * Runs the real userscript bundle inside the simulated Bondage Club R135 page
 * (JSDOM + official Mod SDK v1.2.0). The simulation is not the live game and has
 * no layout engine or network. v1.4 coverage: cache-budget manager snapshot and
 * accounting, larger bounded caches, warmup preview-image selection, idle-only
 * loading, existing-image dedupe, screen-loading deferral, room-leave cleanup,
 * dispose cleanup and traffic/history preservation.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { bootSim } from '../helpers/bc-chat-sim.js';
import { BCO_LIMITS, BCO_VERSION } from '../../src/shared/constants.js';

let activeSims = [];

function track(sim) {
  activeSims.push(sim);
  return sim;
}

afterEach(() => {
  for (const sim of activeSims) sim.close();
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

function categorySnapshot(diag, id) {
  if (!diag || !diag.caches || !Array.isArray(diag.caches.categories)) return null;
  return diag.caches.categories.find((category) => category.id === id) || null;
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

/** Flush simulated idle callbacks until the queue stays empty or the cap is reached. */
function drainIdle(sim, maxSteps = 80) {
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
  let nextId = 700000;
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
  return {
    scheduled,
    get cleared() {
      return cleared;
    },
    restore() {
      win.setTimeout = realSetTimeout;
      win.clearTimeout = realClearTimeout;
    },
  };
}

describe('BCO v1.4 - startup, registry and cache-budget manager', () => {
  it('starts 9/9 modules with 18 hooks, the warmup observational hook and a five-category cache snapshot', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    expect(win.BCO.version).toBe(BCO_VERSION);
    expect(BCO_VERSION).toBe('1.5.0');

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
    const byTarget = Object.fromEntries(diag.hooks.map((hook) => [hook.target, hook]));
    expect(byTarget.DialogInventoryBuild).toMatchObject({
      owner: 'BCO',
      module: 'warmup',
      priority: 0,
      lifecycle: 'active',
    });

    // One BCO registration, no direct patches, one startup line.
    expect(win.bcModSdk.getModsInfo().filter((mod) => mod.name === 'BCO')).toHaveLength(1);
    for (const info of win.bcModSdk.getPatchingInfo().values()) {
      expect(info.patchedByMods).toEqual([]);
    }
    const infoLines = sim.capture.info.filter((line) => line.includes('[BCO]'));
    expect(infoLines).toHaveLength(1);
    expect(infoLines[0]).toContain('v1.5.0 active: 9/9 modules.');

    // Central cache manager snapshot shape and category budgets.
    expect(diag.caches).toBeTruthy();
    expect(diag.caches.budgetBytes).toBe(BCO_LIMITS.CACHE_BUDGET_BYTES);
    expect(diag.caches.budgetBytes).toBe(300 * 1024 * 1024);
    expect(diag.caches.categories.map((category) => category.id)).toEqual([
      'menu',
      'appearance',
      'text',
      'images',
      'warmup',
    ]);
    const categoryBudgets = Object.fromEntries(
      diag.caches.categories.map((category) => [category.id, category.budgetBytes]),
    );
    expect(categoryBudgets).toEqual({
      menu: BCO_LIMITS.CACHE_MENU_BUDGET_BYTES,
      appearance: BCO_LIMITS.CACHE_APPEARANCE_BUDGET_BYTES,
      text: BCO_LIMITS.CACHE_TEXT_BUDGET_BYTES,
      images: BCO_LIMITS.CACHE_IMAGE_BUDGET_BYTES,
      warmup: BCO_LIMITS.CACHE_WARMUP_BUDGET_BYTES,
    });
    const categorySum = diag.caches.categories.reduce((sum, category) => sum + category.bytes, 0);
    expect(diag.caches.totalBytes).toBe(categorySum);
    expect(diag.caches.totalBytes).toBeLessThanOrEqual(diag.caches.budgetBytes);
    expect(typeof diag.caches.pressureEvents).toBe('number');
    expect(typeof diag.caches.evictions).toBe('number');
    expect(typeof diag.caches.roomClears).toBe('number');
    expect(
      diag.caches.browserMemory === null ||
        (typeof diag.caches.browserMemory === 'object' && diag.caches.browserMemory !== null),
    ).toBe(true);

    // Providers registered by the v1.4 modules.
    expect(cacheSnapshot(diag, 'rendering-text.wrap')).toMatchObject({
      category: 'text',
      priority: 3,
      scope: 'session',
    });
    expect(cacheSnapshot(diag, 'rendering-text.wrapSize')).toMatchObject({
      category: 'text',
      priority: 3,
      scope: 'session',
    });
    expect(cacheSnapshot(diag, 'menu-cache.appearance')).toMatchObject({
      category: 'appearance',
      priority: 3,
      scope: 'room',
    });
    expect(cacheSnapshot(diag, 'menu-cache.replaceAppearance')).toMatchObject({
      category: 'appearance',
      priority: 3,
      scope: 'session',
    });
    expect(cacheSnapshot(diag, 'image-warm.images')).toMatchObject({
      category: 'images',
      priority: 1,
      scope: 'room',
    });

    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });
});

describe('BCO v1.4 - larger bounded caches and byte accounting', () => {
  it('keeps more than 256 wrapped-text entries, reports bytes to the manager, and matches module stats', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    expect(BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES).toBe(2048);
    expect(BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES).toBe(2048);

    sim.setMainCanvasFont('12px Arial');
    const uniqueCount = 300;
    for (let i = 0; i < uniqueCount; i++) {
      const text = `wrapped message number ${i} with enough words to wrap in the canvas`;
      const result = win.fragmentText(text, 140);
      expect(Array.isArray(result)).toBe(true);
    }

    const stats = sim.moduleStats('rendering-text');
    expect(stats.hookRegistered).toBe(true);
    expect(stats.cacheLimit).toBe(2048);
    expect(stats.cacheSize).toBe(uniqueCount);
    expect(stats.hits).toBe(0);
    expect(stats.misses).toBe(uniqueCount);
    expect(stats.cacheBytes).toBeGreaterThan(0);

    const diag = win.BCO.getDiagnostics();
    const wrapCache = cacheSnapshot(diag, 'rendering-text.wrap');
    expect(wrapCache).toBeTruthy();
    expect(wrapCache.entries).toBe(stats.cacheSize);
    expect(wrapCache.bytes).toBe(stats.cacheBytes);
    expect(cacheSnapshot(diag, 'rendering-text.wrap')).toMatchObject({
      hits: stats.hits,
      misses: stats.misses,
      evictions: stats.evictions,
    });
    const textCategory = categorySnapshot(diag, 'text');
    expect(textCategory.bytes).toBeGreaterThanOrEqual(stats.cacheBytes);
    expect(diag.caches.categories.reduce((sum, category) => sum + category.bytes, 0)).toBe(
      diag.caches.totalBytes,
    );
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('uses the 16-entry appearance map cache and reports estimated bytes', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    expect(BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES).toBe(16);
    setupAppearance(sim);

    const map = win.AssetGetAllAppearanceForCharacter(win.Player);
    // The page-realm Map is not the Node-realm Map constructor, so check its tag.
    expect(Object.prototype.toString.call(map)).toBe('[object Map]');
    const stats = sim.moduleStats('menu-cache');
    expect(stats.appearance.limit).toBe(16);
    expect(stats.appearance.size).toBe(1);
    expect(stats.appearance.estimatedBytes).toBeGreaterThan(0);
    expect(stats.replaceAppearance.estimatedBytes).toBeGreaterThanOrEqual(0);

    const diag = win.BCO.getDiagnostics();
    const appearanceCache = cacheSnapshot(diag, 'menu-cache.appearance');
    expect(appearanceCache).toMatchObject({
      entries: stats.appearance.size,
      bytes: stats.appearance.estimatedBytes,
      hits: stats.appearance.hits,
      misses: stats.appearance.misses,
    });
    expect(categorySnapshot(diag, 'appearance').bytes).toBeGreaterThanOrEqual(
      stats.appearance.estimatedBytes,
    );

    // Hit accounting stays consistent in the manager snapshot.
    const second = win.AssetGetAllAppearanceForCharacter(win.Player);
    expect(second).not.toBe(map);
    const diagHit = win.BCO.getDiagnostics();
    expect(cacheSnapshot(diagHit, 'menu-cache.appearance').hits).toBe(1);
    expect(cacheSnapshot(diagHit, 'menu-cache.appearance').bytes).toBe(
      sim.moduleStats('menu-cache').appearance.estimatedBytes,
    );
    expect(bcoErrors(sim)).toEqual([]);
  });
});

describe('BCO v1.4 - warmup preview image queue', () => {
  it('selects preview URLs after DialogInventoryBuild and loads them one per idle step without duplicates', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);

    const warmupBefore = sim.moduleStats('warmup');
    expect(warmupBefore).toMatchObject({ hookRegistered: true, pending: 0, warmed: 0 });

    win.DialogInventoryBuild(win.Player, clothGroup(win));
    expect(win.DialogInventory).toHaveLength(12);

    // v1.5: the hook records a selection request only; URLs are selected in
    // adaptive idle slices and images start one per idle slice afterwards.
    expect(sim.state.imageLoads).toEqual([]);
    expect(sim.state.imageGets).toEqual([]);
    const afterBuild = sim.moduleStats('warmup');
    expect(afterBuild.pending).toBe(0);
    expect(afterBuild.selectionPending).toBe(12);
    expect(afterBuild.warmed).toBe(0);
    expect(sim.idlePending()).toBe(1);

    // First idle slice: incremental selection of up to 8 candidates, no load yet.
    expect(sim.flushIdle()).toBe(1);
    expect(sim.state.imageLoads).toEqual([]);
    expect(sim.moduleStats('warmup')).toMatchObject({ pending: 8, selectionPending: 4 });
    expect(sim.idlePending()).toBe(1);

    // Second slice finishes selection: 12 URLs queued in display order.
    expect(sim.flushIdle()).toBe(1);
    expect(sim.state.imageLoads).toEqual([]);
    expect(sim.moduleStats('warmup')).toMatchObject({ pending: 12, selectionPending: 0 });
    expect(sim.idlePending()).toBe(1);

    // One warming idle step starts at most one image.
    expect(sim.flushIdle()).toBe(1);
    expect(sim.state.imageLoads).toHaveLength(1);
    expect(sim.state.imageLoads[0]).toMatch(/^Assets\/Female3DCG\/Cloth\/Preview\/Cloth\d+\.png$/);
    expect(sim.moduleStats('warmup').pending).toBe(11);

    drainIdle(sim);
    expect(sim.state.imageLoads).toHaveLength(12);
    const expected = Array.from({ length: 12 }, (_, i) => i + 1).map((n) => {
      const name = `Cloth${n}`;
      return `Assets/Female3DCG/Cloth/Preview/${name}.png`;
    });
    expect(new Set(sim.state.imageLoads)).toEqual(new Set(expected));
    expect(sim.state.imageLoads).toEqual(expected);
    for (const url of sim.state.imageLoads) {
      expect(sim.state.imageLoadsByUrl[url]).toBe(1);
    }
    expect(sim.state.imageDeletes).toEqual([]);
    expect(sim.state.imageClears).toBe(0);
    const warmed = sim.moduleStats('warmup');
    expect(warmed.pending).toBe(0);
    expect(warmed.estimatedLoadedBytes).toBe(12 * 225 * 275 * 4);
    expect(warmed.loaded).toBeGreaterThanOrEqual(12);
    expect(warmed.tracked).toBe(12);

    // A second identical build rescans the new array in idle slices, but
    // tracked URLs deduplicate it and ImageCache is never touched again.
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    expect(sim.moduleStats('warmup').selectionPending).toBe(12);
    drainIdle(sim);
    expect(sim.moduleStats('warmup')).toMatchObject({
      pending: 0,
      selectionPending: 0,
      warmed: 12,
      skippedExisting: 0,
    });
    expect(sim.idlePending()).toBe(0);
    expect(sim.state.imageLoads).toHaveLength(12);
    for (const url of expected) {
      expect(sim.state.imageGetsByUrl[url]).toBe(1);
    }
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });

  it('does not request a preview already loaded by the game and skips hidden or non-Appearance items', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);

    // Simulate the game having already requested Cloth1.
    const preUrl = 'Assets/Female3DCG/Cloth/Preview/Cloth1.png';
    win.DrawImageCache.get(preUrl);
    expect(sim.state.imageGetsByUrl[preUrl]).toBe(1);

    sim.setHiddenItem('Cloth2', 'Cloth', true);

    // Not on the Appearance screen: the hook must not queue anything.
    win.CurrentScreen = 'ChatRoom';
    win.CurrentModule = 'Online';
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    expect(sim.moduleStats('warmup').pending).toBe(0);
    expect(sim.idlePending()).toBe(0);

    setupAppearance(sim);
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    // 12 Cloth items: Cloth1 pre-existing, Cloth2 hidden -> 10 selected.
    expect(sim.moduleStats('warmup')).toMatchObject({ pending: 0, selectionPending: 12 });
    drainIdle(sim);

    expect(sim.moduleStats('warmup').selectionPending).toBe(0);

    expect(sim.state.imageLoads).toHaveLength(11); // pre-existing Cloth1 + 10 warmed
    expect(sim.state.imageGetsByUrl[preUrl]).toBe(1);
    expect(sim.state.imageLoadsByUrl['Assets/Female3DCG/Cloth/Preview/Cloth2.png']).toBeUndefined();
    expect(sim.state.imageLoadsByUrl['Icons/HiddenItem.png']).toBeUndefined();
    expect(sim.moduleStats('warmup').skippedExisting).toBeGreaterThanOrEqual(1);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('defers with one bounded retry while a screen is loading and cancels pending work on dispose', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    expect(sim.idlePending()).toBe(1);
    expect(sim.moduleStats('warmup').selectionPending).toBe(12);
    const timers = captureTimeouts(win);
    try {
      sim.setScreenLoading(true);
      expect(sim.flushIdle()).toBe(1);
      expect(sim.state.imageLoads).toEqual([]);
      expect(sim.moduleStats('warmup')).toMatchObject({ pending: 0, selectionPending: 12, deferred: 1 });
      expect(timers.scheduled).toHaveLength(1);
      expect(timers.scheduled[0].delay).toBe(BCO_LIMITS.IMAGE_WARM_BUSY_RETRY_MS);
      expect(sim.idlePending()).toBe(0);

      // Screen finishes loading; the retry schedules idle work: two selection
      // slices (8 + 4 candidates) and then one image per warming slice.
      win.ScreenIsLoading = false;
      timers.scheduled[0].fn();
      expect(sim.idlePending()).toBe(1);
      expect(sim.flushIdle()).toBe(1);
      expect(sim.flushIdle()).toBe(1);
      expect(sim.flushIdle()).toBe(1);
      expect(sim.state.imageLoads).toHaveLength(1);
      expect(sim.moduleStats('warmup').pending).toBe(11);

      // Dispose cancels the next idle callback and drops queued previews.
      win.BCO.dispose();
      expect(sim.idlePending()).toBe(0);
      expect(sim.state.idle.cancelled).toBeGreaterThanOrEqual(1);
      expect(win.BCO.getDiagnostics().caches.totalBytes).toBe(0);
      expect(sim.flushIdle()).toBe(0);
      expect(sim.state.imageLoads).toHaveLength(1);
    } finally {
      timers.restore();
    }
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('caps preview selection per build, honours dynamic preview suffixes and keeps queue bounds', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);
    sim.addAsset({
      group: 'Cloth',
      name: 'ClothDynamic',
      value: 0,
      availableLocations: ['Appearance'],
      dynamicPreviewImage(C) {
        return `_${C && C.Name ? C.Name : 'none'}`;
      },
    });
    for (let i = 1; i <= 35; i++) {
      sim.addAsset({
        group: 'Cloth',
        name: `ClothExtra${String(i).padStart(2, '0')}`,
        value: 0,
        availableLocations: ['Appearance'],
      });
    }
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    expect(win.DialogInventory.length).toBeGreaterThan(BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD);

    const stats = sim.moduleStats('warmup');
    expect(stats.pending).toBe(0);
    expect(stats.selectionPending).toBe(BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD);
    expect(stats.selectionPending).toBeLessThanOrEqual(BCO_LIMITS.IMAGE_WARM_MAX_PENDING);
    expect(sim.idlePending()).toBeLessThanOrEqual(1);

    drainIdle(sim);
    expect(sim.moduleStats('warmup')).toMatchObject({ pending: 0, selectionPending: 0 });
    const loaded = sim.state.imageLoads;
    expect(loaded.length).toBeLessThanOrEqual(BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD);
    expect(loaded).toContain('Assets/Female3DCG/Cloth/Preview/ClothDynamic_SimPlayer.png');
    expect(loaded.every((url) => url.startsWith('Assets/Female3DCG/Cloth/Preview/'))).toBe(true);
    expect(sim.moduleStats('warmup').tracked).toBeLessThanOrEqual(BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES);
    expect(bcoErrors(sim)).toEqual([]);
  });
});

describe('BCO v1.4 - room cleanup, lifecycle and traffic preservation', () => {
  it('clears room-scoped caches on ChatRoomLeave but keeps session-scoped caches and shared game images', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);
    sim.setMainCanvasFont('12px Arial');
    win.fragmentText('session scoped wrap cache entry with several words', 120);
    win.AssetGetAllAppearanceForCharacter(win.Player);
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    // Two selection slices (8 + 4 candidates), then one warming slice.
    sim.flushIdle();
    sim.flushIdle();
    sim.flushIdle();
    expect(sim.moduleStats('warmup').tracked).toBe(1);

    const beforeDiag = win.BCO.getDiagnostics();
    const sessionBytesBefore = cacheSnapshot(beforeDiag, 'rendering-text.wrap').bytes;
    expect(sessionBytesBefore).toBeGreaterThan(0);
    expect(cacheSnapshot(beforeDiag, 'menu-cache.appearance').bytes).toBeGreaterThan(0);
    expect(cacheSnapshot(beforeDiag, 'image-warm.images').bytes).toBeGreaterThan(0);
    const gameImagesBefore = win.DrawImageCache.totalImages();

    const menuStatsBefore = sim.moduleStats('menu-cache');
    win.ChatRoomLeave();
    expect(win.ChatRoomData).toBeNull();

    const afterDiag = win.BCO.getDiagnostics();
    expect(afterDiag.caches.roomClears).toBeGreaterThanOrEqual(1);
    expect(cacheSnapshot(afterDiag, 'menu-cache.appearance')).toMatchObject({ bytes: 0, entries: 0 });
    expect(cacheSnapshot(afterDiag, 'image-warm.images')).toMatchObject({ bytes: 0, entries: 0 });
    expect(cacheSnapshot(afterDiag, 'rendering-text.wrap').bytes).toBe(sessionBytesBefore);
    const menuStatsAfter = sim.moduleStats('menu-cache');
    expect(menuStatsAfter.appearance.size).toBe(0);
    expect(menuStatsAfter.appearance.estimatedBytes).toBe(0);
    expect(menuStatsAfter.appearance.hits).toBe(menuStatsBefore.appearance.hits);
    expect(menuStatsAfter.appearance.misses).toBe(menuStatsBefore.appearance.misses);
    expect(sim.moduleStats('warmup').pending).toBe(0);
    expect(sim.idlePending()).toBe(0);
    // Shared game cache entries are never deleted by BCO.
    expect(win.DrawImageCache.totalImages()).toBe(gameImagesBefore);
    expect(sim.state.imageDeletes).toEqual([]);
    expect(sim.state.imageClears).toBe(0);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('drops warm URLs queued before any idle step on ChatRoomLeave', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);
    win.DialogInventoryBuild(win.Player, clothGroup(win));

    const pending = sim.moduleStats('warmup').selectionPending;
    expect(pending).toBeGreaterThan(0);
    expect(sim.moduleStats('warmup').pending).toBe(0);
    expect(sim.idlePending()).toBe(1);
    const before = cacheSnapshot(win.BCO.getDiagnostics(), 'image-warm.images');
    expect(before.entries).toBe(pending);
    expect(before.bytes).toBe(0);

    win.ChatRoomLeave();
    expect(win.ChatRoomData).toBeNull();
    expect(sim.moduleStats('warmup').pending).toBe(0);
    expect(sim.moduleStats('warmup').selectionPending).toBe(0);
    expect(sim.moduleStats('warmup').tracked).toBe(0);
    expect(sim.idlePending()).toBe(0);
    expect(cacheSnapshot(win.BCO.getDiagnostics(), 'image-warm.images')).toMatchObject({
      bytes: 0,
      entries: 0,
    });
    expect(sim.state.imageLoads).toEqual([]);
    expect(sim.state.imageDeletes).toEqual([]);
    expect(sim.state.imageClears).toBe(0);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('disposes cleanly: hooks removed, manager totals zero, shared images untouched, base build works again', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    setupAppearance(sim);
    sim.setMainCanvasFont('12px Arial');
    win.fragmentText('dispose wrap cache entry with enough words to wrap', 120);
    win.AssetGetAllAppearanceForCharacter(win.Player);
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    sim.flushIdle();
    sim.flushIdle();
    sim.flushIdle();
    expect(win.DrawImageCache.totalImages()).toBeGreaterThan(0);

    win.BCO.dispose();
    expect(win.BCO.status).toBe('disposed');
    expect(win.__BCO_LOADED__).toBe(false);
    const diag = win.BCO.getDiagnostics();
    expect(diag.caches.totalBytes).toBe(0);
    for (const category of diag.caches.categories) {
      expect(category.bytes).toBe(0);
      for (const cache of category.caches) {
        expect(cache.bytes).toBe(0);
      }
    }
    expect(diag.hooks).toEqual([]);
    expect(diag.modules.every((mod) => mod.status === 'disposed')).toBe(true);
    expect(sim.idlePending()).toBe(0);
    expect(sim.state.imageDeletes).toEqual([]);
    expect(sim.state.imageClears).toBe(0);
    for (const info of win.bcModSdk.getPatchingInfo().values()) {
      expect(info.hookedByMods).not.toContain('BCO');
    }
    // Base game function still works after BCO unloads and does not queue warmup work.
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    expect(win.DialogInventory).toHaveLength(12);
    expect(sim.idlePending()).toBe(0);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('adds no chat/network traffic during warmup and leaves ChatRoomLastMessage untrimmed past 200 entries', async () => {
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
      input.value = `v14-history-${i}`;
      win.ChatRoomSendChat();
    }
    expect(win.ChatRoomLastMessage).toHaveLength(206);
    expect(win.ChatRoomLastMessage[1]).toBe('v14-history-0');
    expect(win.ChatRoomLastMessage[205]).toBe('v14-history-204');
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
  });
});
