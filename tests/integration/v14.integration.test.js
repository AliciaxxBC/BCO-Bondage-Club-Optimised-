/**
 * Black-box v1.4/v1.5.1 integration tests for the built dist/bco.user.js userscript.
 *
 * Runs the real userscript bundle inside the simulated Bondage Club R135 page
 * (JSDOM + official Mod SDK v1.2.0). The simulation is not the live game and has
 * no layout engine or network. Coverage: cache-budget manager snapshot and
 * accounting, larger bounded caches, disabled production preview warm-up,
 * room-leave cleanup, dispose cleanup and traffic/history preservation.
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

describe('BCO v1.4 - startup, registry and cache-budget manager', () => {
  it('starts 7/7 modules with 18 hooks, no DialogInventoryBuild hook and a three-category cache snapshot', async () => {
    const sim = track(await bootSim());
    const { window: win } = sim;
    expect(win.BCO.version).toBe(BCO_VERSION);
    expect(BCO_VERSION).toMatch(/^\d+\.\d+\.\d+$/);

    const diag = win.BCO.getDiagnostics();
    expect(diag.modules.map((m) => m.id)).toEqual([
      'chat-retention',
      'memory',
      'rendering-text',
      'runtime',
      'networking',
      'menu-cache',
      'menu-preload',
    ]);
    expect(diag.modules.filter((m) => m.status !== 'active')).toEqual([]);
    expect(diag.hooks).toHaveLength(18);
    const byTarget = Object.fromEntries(diag.hooks.map((hook) => [hook.target, hook]));
    expect(byTarget.DialogInventoryBuild).toBeUndefined();
    expect(byTarget.CharacterLoadEffect).toMatchObject({ module: 'menu-cache', priority: 0 });
    expect(byTarget.PoseRefresh).toMatchObject({ module: 'menu-cache', priority: 0 });

    // One BCO registration, no direct patches, one startup line.
    expect(win.bcModSdk.getModsInfo().filter((mod) => mod.name === 'BCO')).toHaveLength(1);
    for (const info of win.bcModSdk.getPatchingInfo().values()) {
      expect(info.patchedByMods).toEqual([]);
    }
    const buildInfo = win.bcModSdk.getPatchingInfo().get('DialogInventoryBuild');
    expect(buildInfo ? buildInfo.hookedByMods.includes('BCO') : false).toBe(false);
    const infoLines = sim.capture.info.filter((line) => line.includes('[BCO]'));
    expect(infoLines).toHaveLength(1);
    expect(infoLines[0]).toContain(`v${BCO_VERSION} active: 7/7 modules.`);

    // Central cache manager snapshot shape and category budgets.
    expect(diag.caches).toBeTruthy();
    expect(diag.caches.budgetBytes).toBe(BCO_LIMITS.CACHE_BUDGET_BYTES);
    expect(diag.caches.budgetBytes).toBe(300 * 1024 * 1024);
    expect(diag.caches.categories.map((category) => category.id)).toEqual([
      'menu',
      'appearance',
      'text',
    ]);
    const categoryBudgets = Object.fromEntries(
      diag.caches.categories.map((category) => [category.id, category.budgetBytes]),
    );
    expect(categoryBudgets).toEqual({
      menu: BCO_LIMITS.CACHE_MENU_BUDGET_BYTES,
      appearance: BCO_LIMITS.CACHE_APPEARANCE_BUDGET_BYTES,
      text: BCO_LIMITS.CACHE_TEXT_BUDGET_BYTES,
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

    // Providers registered by the shipped modules.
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
    expect(cacheSnapshot(diag, 'menu-cache.helperDerived')).toMatchObject({
      category: 'appearance',
      priority: 3,
      scope: 'session',
    });
    // Only the five shipped cache providers are registered.
    const registeredCacheIds = diag.caches.categories
      .flatMap((category) => category.caches.map((cache) => cache.id))
      .sort();
    expect(registeredCacheIds).toEqual([
      'menu-cache.appearance',
      'menu-cache.helperDerived',
      'menu-cache.replaceAppearance',
      'rendering-text.wrap',
      'rendering-text.wrapSize',
    ]);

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
    expect(stats.helperDerived.estimatedBytes).toBeGreaterThanOrEqual(0);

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

describe('BCO v1.5.1 - production preview warm-up is disabled', () => {
  it('does not select, request or schedule preview warming after DialogInventoryBuild', async () => {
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
    expect(sim.idlePending()).toBe(0);

    // Repeat builds and user input do not schedule idle work or timers either.
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    sim.interact('pointerdown');
    sim.interact('keydown');
    expect(sim.idlePending()).toBe(0);
    expect(bcoErrors(sim)).toEqual([]);
    expect(sim.capture.windowErrors).toEqual([]);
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
    const gameImageUrl = 'Assets/Female3DCG/Cloth/Preview/Cloth1.png';
    win.DrawImageCache.get(gameImageUrl);
    const gameImagesBefore = win.DrawImageCache.totalImages();
    expect(gameImagesBefore).toBeGreaterThan(0);

    const beforeDiag = win.BCO.getDiagnostics();
    const sessionBytesBefore = cacheSnapshot(beforeDiag, 'rendering-text.wrap').bytes;
    expect(sessionBytesBefore).toBeGreaterThan(0);
    expect(cacheSnapshot(beforeDiag, 'menu-cache.appearance').bytes).toBeGreaterThan(0);

    const menuStatsBefore = sim.moduleStats('menu-cache');
    win.ChatRoomLeave();
    expect(win.ChatRoomData).toBeNull();

    const afterDiag = win.BCO.getDiagnostics();
    expect(afterDiag.caches.roomClears).toBeGreaterThanOrEqual(1);
    expect(cacheSnapshot(afterDiag, 'menu-cache.appearance')).toMatchObject({ bytes: 0, entries: 0 });
    expect(cacheSnapshot(afterDiag, 'rendering-text.wrap').bytes).toBe(sessionBytesBefore);
    const menuStatsAfter = sim.moduleStats('menu-cache');
    expect(menuStatsAfter.appearance.size).toBe(0);
    expect(menuStatsAfter.appearance.estimatedBytes).toBe(0);
    expect(menuStatsAfter.appearance.hits).toBe(menuStatsBefore.appearance.hits);
    expect(menuStatsAfter.appearance.misses).toBe(menuStatsBefore.appearance.misses);
    expect(sim.idlePending()).toBe(0);
    // Shared game cache entries are never deleted by BCO.
    expect(win.DrawImageCache.totalImages()).toBe(gameImagesBefore);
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
    const gameImageUrl = 'Assets/Female3DCG/Cloth/Preview/Cloth1.png';
    win.DrawImageCache.get(gameImageUrl);
    const gameImagesBefore = win.DrawImageCache.totalImages();
    expect(gameImagesBefore).toBeGreaterThan(0);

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
    expect(win.DrawImageCache.totalImages()).toBe(gameImagesBefore);
    expect(sim.state.imageDeletes).toEqual([]);
    expect(sim.state.imageClears).toBe(0);
    for (const info of win.bcModSdk.getPatchingInfo().values()) {
      expect(info.hookedByMods).not.toContain('BCO');
    }
    // Base game function still works after BCO unloads and does not schedule warm-up work.
    win.DialogInventoryBuild(win.Player, clothGroup(win));
    expect(win.DialogInventory).toHaveLength(12);
    expect(sim.idlePending()).toBe(0);
    expect(bcoErrors(sim)).toEqual([]);
  });

  it('adds no chat/network traffic and leaves ChatRoomLastMessage untrimmed past 200 entries', async () => {
    const sim = track(await bootSim());
    const { window: win, document: doc } = sim;
    setupAppearance(sim);

    const outboundBefore = sim.state.outboundSequence;
    const emittedBefore = sim.state.emitted.length;
    win.DialogInventoryBuild(win.Player, clothGroup(win));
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
