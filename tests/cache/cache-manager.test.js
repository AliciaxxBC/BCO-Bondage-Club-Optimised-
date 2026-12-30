import { describe, it, expect, vi } from 'vitest';
import {
  CACHE_CATEGORIES,
  CACHE_PRIORITIES,
  createCacheManager,
  readBrowserMemory,
} from '../../src/shared/cache-manager.js';
import { BCO_LIMITS } from '../../src/shared/constants.js';

function makeProvider(id, category, extra = {}) {
  const state = {
    id,
    category,
    priority: CACHE_PRIORITIES.NORMAL,
    scope: 'session',
    bytes: 0,
    entries: 0,
    hits: 0,
    misses: 0,
    evictions: 0,
    clears: 0,
    trims: [],
    ...extra,
  };
  const definition = {
    id,
    category,
    priority: state.priority,
    scope: state.scope,
    getStats: () => ({
      bytes: state.bytes,
      entries: state.entries,
      hits: state.hits,
      misses: state.misses,
      evictions: state.evictions,
    }),
    clear: () => {
      state.clears += 1;
      state.bytes = 0;
      state.entries = 0;
    },
  };
  if (state.trim) {
    definition.trimTo = (target) => {
      state.trims.push(target);
      if (state.trim === 'throw') throw new Error('trim failed');
      const next = Math.min(state.bytes, target);
      state.bytes = next;
      state.entries = next > 0 ? 1 : 0;
    };
  }
  return { state, definition };
}

function categoryOf(snapshot, id) {
  return snapshot.categories.find((category) => category.id === id);
}

describe('createCacheManager', () => {
  it('uses the 300 MiB total and five category budgets by default', () => {
    const manager = createCacheManager({ now: () => 1 });
    expect(manager.getBudgetBytes()).toBe(BCO_LIMITS.CACHE_BUDGET_BYTES);
    expect(BCO_LIMITS.CACHE_BUDGET_BYTES).toBe(300 * 1024 * 1024);
    const snapshot = manager.snapshot();
    expect(snapshot.budgetBytes).toBe(300 * 1024 * 1024);
    expect(snapshot.totalBytes).toBe(0);
    expect(snapshot.categories.map((category) => category.id)).toEqual([
      'menu',
      'appearance',
      'text',
      'images',
      'warmup',
    ]);
    expect(categoryOf(snapshot, 'menu').budgetBytes).toBe(BCO_LIMITS.CACHE_MENU_BUDGET_BYTES);
    expect(categoryOf(snapshot, 'appearance').budgetBytes).toBe(BCO_LIMITS.CACHE_APPEARANCE_BUDGET_BYTES);
    expect(categoryOf(snapshot, 'text').budgetBytes).toBe(BCO_LIMITS.CACHE_TEXT_BUDGET_BYTES);
    expect(categoryOf(snapshot, 'images').budgetBytes).toBe(BCO_LIMITS.CACHE_IMAGE_BUDGET_BYTES);
    expect(categoryOf(snapshot, 'warmup').budgetBytes).toBe(BCO_LIMITS.CACHE_WARMUP_BUDGET_BYTES);
    const sum =
      categoryOf(snapshot, 'menu').budgetBytes +
      categoryOf(snapshot, 'appearance').budgetBytes +
      categoryOf(snapshot, 'text').budgetBytes +
      categoryOf(snapshot, 'images').budgetBytes +
      categoryOf(snapshot, 'warmup').budgetBytes;
    expect(sum).toBe(300 * 1024 * 1024);
    for (const category of snapshot.categories) {
      expect(category.caches).toEqual([]);
    }
  });

  it('registers providers, seeds accounting from getStats and reports changes', () => {
    const manager = createCacheManager({ budgetBytes: 1000, now: () => 10 });
    const { state, definition } = makeProvider('cache.a', CACHE_CATEGORIES.TEXT, { bytes: 100, entries: 2 });
    const handle = manager.register(definition);
    expect(handle).not.toBeNull();
    expect(manager.size()).toBe(1);
    expect(manager.getBytes()).toBe(100);

    handle.report(250, 3);
    expect(manager.getBytes()).toBe(250);
    const snapshot = manager.snapshot();
    expect(snapshot.totalBytes).toBe(250);
    expect(categoryOf(snapshot, 'text').bytes).toBe(250);
    const cache = categoryOf(snapshot, 'text').caches[0];
    expect(cache).toMatchObject({
      id: 'cache.a',
      category: 'text',
      priority: CACHE_PRIORITIES.NORMAL,
      scope: 'session',
      bytes: 250,
      entries: 3,
      hits: 0,
      misses: 0,
      evictions: 0,
    });
    expect(state.bytes).toBe(100); // manager accounting is independent of provider state

    handle.report(-5, Number.NaN);
    expect(manager.getBytes()).toBe(0);
    expect(manager.snapshot().categories.find((c) => c.id === 'text').caches[0].entries).toBe(0);

    handle.unregister();
    expect(manager.size()).toBe(0);
    expect(manager.getBytes()).toBe(0);
    handle.unregister();
    handle.report(999);
    expect(manager.getBytes()).toBe(0);
  });

  it('rejects invalid, duplicate and disposed registrations without throwing', () => {
    const manager = createCacheManager({ now: () => 1 });
    expect(manager.register(null)).toBeNull();
    expect(manager.register({ id: '', category: 'text', clear() {} })).toBeNull();
    expect(manager.register({ id: 'x', category: 'unknown', clear() {} })).toBeNull();
    expect(manager.register({ id: 'x', category: 'text' })).toBeNull();
    const first = manager.register({ id: 'x', category: 'text', clear() {} });
    expect(first).not.toBeNull();
    expect(manager.register({ id: 'x', category: 'text', clear() {} })).toBeNull();
    expect(manager.size()).toBe(1);
    manager.dispose();
    expect(manager.register({ id: 'y', category: 'text', clear() {} })).toBeNull();
    expect(manager.size()).toBe(0);
  });

  it('clamps priority and normalises scope', () => {
    const manager = createCacheManager({ now: () => 1 });
    manager.register({ id: 'low', category: 'text', priority: -100, scope: 'room', clear() {} });
    manager.register({ id: 'high', category: 'text', priority: 500, clear() {} });
    const caches = categoryOf(manager.snapshot(), 'text').caches;
    expect(caches[0]).toMatchObject({ id: 'low', priority: 1, scope: 'room' });
    expect(caches[1]).toMatchObject({ id: 'high', priority: 3, scope: 'session' });
  });

  it('does not enforce or evict while within the budget', () => {
    const manager = createCacheManager({ budgetBytes: 1000, now: () => 1 });
    const a = makeProvider('a', CACHE_CATEGORIES.TEXT, { priority: CACHE_PRIORITIES.SPECULATIVE, trim: true });
    const handleA = manager.register(a.definition);
    handleA.report(1000, 1);
    expect(a.state.trims).toEqual([]);
    expect(a.state.clears).toBe(0);
    const snapshot = manager.snapshot();
    expect(snapshot.pressureEvents).toBe(0);
    expect(snapshot.evictions).toBe(0);
    expect(snapshot.totalBytes).toBe(1000);
  });

  it('evicts lowest priority first, then least recently used, then largest', () => {
    let clock = 100;
    const manager = createCacheManager({ budgetBytes: 1000, evictTargetRatio: 0.6, now: () => clock });
    const hot = makeProvider('hot', CACHE_CATEGORIES.TEXT, { priority: CACHE_PRIORITIES.HOT });
    const normalOld = makeProvider('normal-old', CACHE_CATEGORIES.MENU, { priority: CACHE_PRIORITIES.NORMAL });
    const normalNew = makeProvider('normal-new', CACHE_CATEGORIES.MENU, { priority: CACHE_PRIORITIES.NORMAL });
    const speculative = makeProvider('spec', CACHE_CATEGORIES.IMAGES, { priority: CACHE_PRIORITIES.SPECULATIVE });
    const hotHandle = manager.register(hot.definition);
    const oldHandle = manager.register(normalOld.definition);
    const newHandle = manager.register(normalNew.definition);
    const specHandle = manager.register(speculative.definition);

    hotHandle.report(300, 1);
    oldHandle.report(300, 1);
    clock = 200;
    newHandle.report(300, 1);
    clock = 300;
    specHandle.report(300, 1);
    // 1200 > 1000: evict to 600. Speculative (300) is cleared first, then
    // normal-old (older lastUsed than normal-new).
    expect(manager.snapshot().totalBytes).toBeLessThanOrEqual(600);
    expect(manager.snapshot().pressureEvents).toBe(1);
    expect(manager.snapshot().evictions).toBe(2);
    expect(speculative.state.clears).toBe(1);
    expect(normalOld.state.clears).toBe(1);
    expect(normalNew.state.clears).toBe(0);
    expect(hot.state.clears).toBe(0);
    expect(manager.getBytes()).toBe(600);
    expect(categoryOf(manager.snapshot(), 'text').bytes).toBe(300);
    expect(categoryOf(manager.snapshot(), 'menu').bytes).toBe(300);
  });

  it('uses trimTo when available and falls back to clear when it fails or does not reduce', () => {
    const manager = createCacheManager({ budgetBytes: 1000, evictTargetRatio: 0.7, now: () => 1 });
    const trimmer = makeProvider('trimmer', CACHE_CATEGORIES.TEXT, { priority: CACHE_PRIORITIES.SPECULATIVE, trim: true });
    const thrower = makeProvider('thrower', CACHE_CATEGORIES.MENU, { priority: CACHE_PRIORITIES.NORMAL, trim: 'throw' });
    const noop = makeProvider('noop', CACHE_CATEGORIES.WARMUP, { priority: CACHE_PRIORITIES.HOT });
    noop.definition.trimTo = () => {};
    const trimHandle = manager.register(trimmer.definition);
    const throwHandle = manager.register(thrower.definition);
    const noopHandle = manager.register(noop.definition);

    const reportState = (handle, state, bytes, entries) => {
      state.bytes = bytes;
      state.entries = entries;
      handle.report(bytes, entries);
    };
    reportState(trimHandle, trimmer.state, 400, 2);
    reportState(throwHandle, thrower.state, 400, 2);
    reportState(noopHandle, noop.state, 400, 2);
    // 1200 -> target 700, need 500. trimmer trims from 400 to 0 first,
    // then the throwing trim provider falls back to clear. HOT is untouched.
    expect(trimmer.state.trims).toEqual([0]);
    expect(thrower.state.clears).toBe(1);
    expect(noop.state.clears).toBe(0);
    expect(noopHandle).not.toBeNull();
    expect(manager.getBytes()).toBe(400);
    expect(categoryOf(manager.snapshot(), 'images').caches).toEqual([]);
    expect(categoryOf(manager.snapshot(), 'warmup').bytes).toBe(400);

    // A trimTo that does not reduce reported bytes is cleared defensively.
    const stuckManager = createCacheManager({ budgetBytes: 100, evictTargetRatio: 0, now: () => 1 });
    let stuckBytes = 0;
    let stuckClears = 0;
    const stuckHandle = stuckManager.register({
      id: 'stuck',
      category: 'text',
      priority: CACHE_PRIORITIES.SPECULATIVE,
      getStats: () => ({ bytes: stuckBytes, entries: 1 }),
      trimTo: () => {},
      clear: () => { stuckClears += 1; stuckBytes = 0; },
    });
    stuckBytes = 200;
    stuckHandle.report(200, 1);
    expect(stuckClears).toBe(1);
    expect(stuckManager.getBytes()).toBe(0);
  });

  it('handles providers whose getStats or clear throws', () => {
    const manager = createCacheManager({ budgetBytes: 1000, evictTargetRatio: 0, now: () => 1 });
    const broken = {
      id: 'broken',
      category: 'text',
      priority: CACHE_PRIORITIES.SPECULATIVE,
      getStats: () => {
        throw new Error('stats failed');
      },
      clear: () => {
        throw new Error('clear failed');
      },
    };
    const handle = manager.register(broken);
    expect(handle).not.toBeNull();
    handle.report(1500, 1);
    expect(manager.getBytes()).toBe(0);
    expect(manager.snapshot().pressureEvents).toBe(1);
    expect(manager.snapshot().evictions).toBe(1);
    expect(() => manager.dispose()).not.toThrow();
  });

  it('handles a provider whose report throws or has no stats', () => {
    const manager = createCacheManager({ budgetBytes: 1000, now: () => 1 });
    const handle = manager.register({
      id: 'no-stats',
      category: 'warmup',
      clear() {},
    });
    handle.report(100, 4);
    expect(manager.getBytes()).toBe(100);
    const snapshot = manager.snapshot();
    const cache = categoryOf(snapshot, 'warmup').caches[0];
    expect(cache).toMatchObject({ bytes: 100, entries: 4, hits: 0, misses: 0, evictions: 0 });
  });

  it('clears by category, room scope and all, with guarded failure handling', () => {
    const manager = createCacheManager({ now: () => 1 });
    const room = makeProvider('room', CACHE_CATEGORIES.APPEARANCE, { scope: 'room' });
    const session = makeProvider('session', CACHE_CATEGORIES.TEXT, { scope: 'session' });
    const another = makeProvider('another', CACHE_CATEGORIES.TEXT, { scope: 'session' });
    const roomHandle = manager.register(room.definition);
    const sessionHandle = manager.register(session.definition);
    const anotherHandle = manager.register(another.definition);
    roomHandle.report(200, 1);
    sessionHandle.report(300, 1);
    anotherHandle.report(100, 1);

    manager.clearRoomScoped();
    expect(room.state.clears).toBe(1);
    expect(roomHandle).toBeTruthy();
    expect(manager.getBytes()).toBe(400);
    expect(manager.snapshot().roomClears).toBe(1);
    expect(categoryOf(manager.snapshot(), 'appearance').bytes).toBe(0);

    manager.clearCategory('text');
    expect(session.state.clears).toBe(1);
    expect(another.state.clears).toBe(1);
    expect(manager.getBytes()).toBe(0);

    sessionHandle.report(50, 1);
    manager.clearAll();
    expect(session.state.clears).toBe(2);
    expect(manager.getBytes()).toBe(0);
    manager.clearRoomScoped();
    expect(manager.snapshot().roomClears).toBe(1);
  });

  it('disposes idempotently, clears providers and resets accounting', () => {
    const manager = createCacheManager({ now: () => 1 });
    const a = makeProvider('a', CACHE_CATEGORIES.TEXT);
    const handle = manager.register(a.definition);
    handle.report(500, 2);
    manager.dispose();
    expect(a.state.clears).toBe(1);
    expect(manager.getBytes()).toBe(0);
    expect(manager.size()).toBe(0);
    expect(manager.snapshot().totalBytes).toBe(0);
    expect(manager.snapshot().categories.every((category) => category.caches.length === 0)).toBe(true);
    manager.dispose();
    expect(a.state.clears).toBe(1);
    handle.report(100);
    expect(manager.getBytes()).toBe(0);
  });

  it('reads browser memory safely only when all values are finite', () => {
    expect(readBrowserMemory(null)).toBeNull();
    expect(readBrowserMemory({ performance: {} })).toBeNull();
    expect(readBrowserMemory({ performance: { memory: { usedJSHeapSize: Number.NaN, totalJSHeapSize: 1, jsHeapSizeLimit: 2 } } })).toBeNull();
    const throwingWin = {
      get performance() {
        throw new Error('blocked');
      },
    };
    expect(readBrowserMemory(throwingWin)).toBeNull();
    const win = {
      performance: {
        memory: { usedJSHeapSize: 11, totalJSHeapSize: 22, jsHeapSizeLimit: 33 },
      },
    };
    expect(readBrowserMemory(win)).toEqual({
      source: 'performance.memory',
      usedJSHeapSize: 11,
      totalJSHeapSize: 22,
      jsHeapSizeLimit: 33,
    });
    const manager = createCacheManager({ win, now: () => 1 });
    expect(manager.snapshot().browserMemory).toEqual({
      source: 'performance.memory',
      usedJSHeapSize: 11,
      totalJSHeapSize: 22,
      jsHeapSizeLimit: 33,
    });
  });

  it('supports custom budgets, clock and repeated init/dispose cycles', () => {
    let clock = 5;
    const manager = createCacheManager({
      budgetBytes: 500,
      categoryBudgets: { text: 123, images: -5, unknown: 1 },
      evictTargetRatio: 1,
      now: () => clock,
    });
    expect(manager.getBudgetBytes()).toBe(500);
    const snapshot = manager.snapshot();
    expect(categoryOf(snapshot, 'text').budgetBytes).toBe(123);
    expect(categoryOf(snapshot, 'images').budgetBytes).toBe(BCO_LIMITS.CACHE_IMAGE_BUDGET_BYTES);
    expect(snapshot.categories.some((category) => category.id === 'unknown')).toBe(false);

    for (let i = 0; i < 3; i++) {
      const manager2 = createCacheManager({ now: () => clock });
      const provider = makeProvider('cycle', CACHE_CATEGORIES.TEXT);
      const handle = manager2.register(provider.definition);
      handle.report(10, 1);
      clock += 1;
      expect(manager2.snapshot().categories[2].caches[0].lastUsed).toBe(clock - 1);
      manager2.dispose();
      expect(manager2.snapshot().totalBytes).toBe(0);
    }
  });

  it('exposes live hits/misses/evictions from provider stats in snapshots', () => {
    const manager = createCacheManager({ now: () => 1 });
    const provider = makeProvider('stats', CACHE_CATEGORIES.TEXT);
    provider.state.hits = 7;
    provider.state.misses = 3;
    provider.state.evictions = 2;
    const handle = manager.register(provider.definition);
    handle.report(64, 1);
    const cache = categoryOf(manager.snapshot(), 'text').caches[0];
    expect(cache).toMatchObject({ hits: 7, misses: 3, evictions: 2, bytes: 64, entries: 1 });
  });

  it('enforce is a no-op under budget and re-entrant reports cannot recurse forever', () => {
    const manager = createCacheManager({ budgetBytes: 100, evictTargetRatio: 0, now: () => 1 });
    expect(manager.enforce()).toEqual({ evictedBytes: 0, evictedCaches: 0 });
    const state = { bytes: 0 };
    const handle = manager.register({
      id: 'recursive',
      category: 'text',
      priority: CACHE_PRIORITIES.SPECULATIVE,
      getStats: () => ({ bytes: state.bytes }),
      trimTo: () => {
        // Deliberately report during trim.
        state.bytes = 0;
        handle.report(0, 0);
      },
      clear: () => {
        state.bytes = 0;
      },
    });
    handle.report(250, 1);
    expect(manager.getBytes()).toBe(0);
    expect(manager.snapshot().pressureEvents).toBe(1);
  });
});
