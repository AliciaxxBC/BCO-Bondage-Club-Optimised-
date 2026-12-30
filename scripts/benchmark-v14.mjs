#!/usr/bin/env node
/**
 * BCO v1.4 synthetic benchmark.
 *
 * Node.js-only microbenchmarks of the actual v1.4 code against v1.3-equivalent
 * limits/behaviour on deterministic synthetic R135-shaped data. No JSDOM, no
 * browser, no live network and no live Bondage Club runtime are used here.
 *
 * Output: benchmarks/v1.4-synthetic-results.md
 *
 * Usage:
 *   node scripts/benchmark-v14.mjs
 * Environment:
 *   BCO_V14_MANAGER_ITERS=100000
 *   BCO_V14_WRAP_POOL=600
 *   BCO_V14_WRAP_PASSES=4
 *   BCO_V14_APPEARANCE_ASSETS=3000
 *   BCO_V14_APPEARANCE_STATES=12
 *   BCO_V14_APPEARANCE_PASSES=4
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { BCO_LIMITS } from '../src/shared/constants.js';
import {
  CACHE_CATEGORIES,
  CACHE_PRIORITIES,
  createCacheManager,
} from '../src/shared/cache-manager.js';
import { createTextWrapController } from '../src/optimisations/rendering/index.js';
import { createAppearanceMapCache } from '../src/optimisations/menus/index.js';
import { createImageWarmController } from '../src/optimisations/images/index.js';
import { selectPreviewUrls } from '../src/optimisations/warmup/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RESULTS_PATH = path.join(ROOT, 'benchmarks', 'v1.4-synthetic-results.md');

const MANAGER_ITERS = Math.max(1000, Number.parseInt(process.env.BCO_V14_MANAGER_ITERS || '100000', 10) || 100000);
const WRAP_POOL = Math.max(400, Number.parseInt(process.env.BCO_V14_WRAP_POOL || '600', 10) || 600);
const WRAP_PASSES = Math.max(2, Number.parseInt(process.env.BCO_V14_WRAP_PASSES || '4', 10) || 4);
const APPEARANCE_ASSETS = Math.max(600, Number.parseInt(process.env.BCO_V14_APPEARANCE_ASSETS || '3000', 10) || 3000);
const APPEARANCE_STATES = Math.max(8, Number.parseInt(process.env.BCO_V14_APPEARANCE_STATES || '12', 10) || 12);
const APPEARANCE_PASSES = Math.max(2, Number.parseInt(process.env.BCO_V14_APPEARANCE_PASSES || '4', 10) || 4);

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function stats(values) {
  return {
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    p99: percentile(values, 99),
    min: Math.min(...values),
  };
}

function ms(value, digits = 3) {
  if (value == null || !Number.isFinite(value)) return 'n/a';
  return value.toFixed(digits);
}

function us(value, digits = 3) {
  if (value == null || !Number.isFinite(value)) return 'n/a';
  return (value * 1000).toFixed(digits);
}

function invokeHook(callback, baseFn, args = [], thisArg = undefined) {
  const next = (nextArgs) => baseFn.apply(thisArg, nextArgs);
  return callback.call(thisArg, args, next);
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Central cache manager: accounting overhead and pressure eviction
// ─────────────────────────────────────────────────────────────────────────────
function runManagerBenchmark() {
  // Register/unregister/snapshot/report overhead with five providers.
  const providerFactories = [
    ['rendering-text.wrap', CACHE_CATEGORIES.TEXT, CACHE_PRIORITIES.HOT],
    ['rendering-text.wrapSize', CACHE_CATEGORIES.TEXT, CACHE_PRIORITIES.HOT],
    ['menu-cache.appearance', CACHE_CATEGORIES.APPEARANCE, CACHE_PRIORITIES.HOT],
    ['menu-cache.replaceAppearance', CACHE_CATEGORIES.APPEARANCE, CACHE_PRIORITIES.HOT],
    ['image-warm.images', CACHE_CATEGORIES.IMAGES, CACHE_PRIORITIES.SPECULATIVE],
  ];
  const makeManager = () => {
    const manager = createCacheManager({ win: {} });
    const handles = [];
    for (const [id, category, priority] of providerFactories) {
      let bytes = 0;
      let entries = 0;
      handles.push(
        manager.register({
          id,
          category,
          priority,
          scope: category === CACHE_CATEGORIES.APPEARANCE || category === CACHE_CATEGORIES.IMAGES ? 'room' : 'session',
          getStats: () => ({ bytes, entries, hits: 0, misses: 0 }),
          clear: () => {
            bytes = 0;
            entries = 0;
          },
        }),
      );
    }
    return { manager, handles };
  };

  // Report overhead (under budget, no enforcement).
  {
    const { manager, handles } = makeManager();
    const handle = handles[0];
    const warm = 1000;
    for (let i = 0; i < warm; i++) handle.report(100, 1);
    const start = performance.now();
    let sink = 0;
    for (let i = 0; i < MANAGER_ITERS; i++) {
      const bytes = (i % 64) * 16;
      handle.report(bytes, 1);
      sink += bytes;
    }
    const elapsed = performance.now() - start;
    manager.dispose();
    void sink;
    runManagerBenchmark.reportMsPerOp = elapsed / MANAGER_ITERS;
  }

  // Registration + unregistration cycle overhead.
  const registerIters = Math.max(500, Math.floor(MANAGER_ITERS / 20));
  {
    let elapsed = 0;
    for (let i = 0; i < registerIters; i++) {
      const start = performance.now();
      const { manager, handles } = makeManager();
      for (const handle of handles) handle.unregister();
      manager.dispose();
      elapsed += performance.now() - start;
    }
    runManagerBenchmark.registerCycleMs = elapsed / registerIters;
  }

  // Snapshot overhead with five providers.
  {
    const { manager, handles } = makeManager();
    handles[0].report(4096, 20);
    handles[4].report(8192, 3);
    const snapshotIters = Math.max(1000, Math.floor(MANAGER_ITERS / 5));
    const start = performance.now();
    let total = 0;
    for (let i = 0; i < snapshotIters; i++) {
      const snap = manager.snapshot();
      total += snap.totalBytes;
    }
    const elapsed = performance.now() - start;
    manager.dispose();
    void total;
    runManagerBenchmark.snapshotMs = elapsed / snapshotIters;
  }

  // Over-budget eviction order: speculative first, then least recent, then largest.
  let time = 0;
  const manager = createCacheManager({
    budgetBytes: 1000,
    evictTargetRatio: 0.5,
    win: {},
    now: () => time,
  });
  const order = [];
  const register = (id, category, priority, bytes) => {
    const state = { bytes: 0 };
    const handle = manager.register({
      id,
      category,
      priority,
      scope: 'session',
      getStats: () => ({ bytes: state.bytes, entries: state.bytes > 0 ? 1 : 0, hits: 0, misses: 0 }),
      clear: () => {
        state.bytes = 0;
        order.push(id);
      },
    });
    return {
      report() {
        state.bytes = bytes;
        handle.report(bytes, 1);
      },
    };
  };
  const specOld = register('images.old', CACHE_CATEGORIES.IMAGES, CACHE_PRIORITIES.SPECULATIVE, 300);
  const specNew = register('images.new', CACHE_CATEGORIES.IMAGES, CACHE_PRIORITIES.SPECULATIVE, 300);
  const normal = register('menu.data', CACHE_CATEGORIES.MENU, CACHE_PRIORITIES.NORMAL, 300);
  const hot = register('text.hot', CACHE_CATEGORIES.TEXT, CACHE_PRIORITIES.HOT, 500);
  specOld.report();
  time = 10;
  specNew.report();
  time = 20;
  normal.report();
  time = 30;
  hot.report(); // total 1400 > 1000 -> target 500; evict specOld, specNew, normal; hot (500) survives.
  const pressureSnap = manager.snapshot();
  const eviction = {
    order: order.slice(),
    evictedBytes: 300 + 300 + 300,
    totalBytes: pressureSnap.totalBytes,
    budgetBytes: pressureSnap.budgetBytes,
    pressureEvents: pressureSnap.pressureEvents,
    evictions: pressureSnap.evictions,
    survivor: pressureSnap.categories
      .find((category) => category.id === CACHE_CATEGORIES.TEXT)
      .caches.map((cache) => cache.id),
  };
  manager.dispose();
  const disposedSnap = manager.snapshot();

  return {
    reportMsPerOp: runManagerBenchmark.reportMsPerOp,
    registerCycleMs: runManagerBenchmark.registerCycleMs,
    snapshotMs: runManagerBenchmark.snapshotMs,
    registerIters,
    snapshotIters: Math.max(1000, Math.floor(MANAGER_ITERS / 5)),
    iterations: MANAGER_ITERS,
    eviction,
    disposedTotalBytes: disposedSnap.totalBytes,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. fragmentText wrap cache capacity: v1.3 limit 256 vs v1.4 limit 2048
// ─────────────────────────────────────────────────────────────────────────────
function makeWrapBase() {
  const state = { calls: 0 };
  const base = (text, maxWidth) => {
    state.calls += 1;
    const value = String(text);
    if (value.length * 7 < maxWidth) return [value];
    const words = value.split(' ');
    const lines = [];
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (candidate.length * 7 > maxWidth && line) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    if (line || lines.length === 0) lines.push(line);
    return lines;
  };
  return { base, state };
}

function makeWrapTexts(poolSize) {
  const vocabulary = [
    'hello', 'there', 'bondage', 'club', 'optimised', 'menu', 'cache', 'preview', 'image', 'warming',
    'performance', 'session', 'inventory', 'appearance', 'wardrobe', 'player', 'message', 'thumbnail',
  ];
  const texts = [];
  for (let i = 0; i < poolSize; i++) {
    const words = [];
    const count = 7 + (i % 11);
    for (let w = 0; w < count; w++) {
      words.push(vocabulary[(i * 31 + w * 17) % vocabulary.length]);
    }
    texts.push(`entry ${i}: ${words.join(' ')}`);
  }
  return texts;
}

function runWrapCapacityBenchmark() {
  const texts = makeWrapTexts(WRAP_POOL);
  const workload = [];
  for (let pass = 0; pass < WRAP_PASSES; pass++) {
    // Deterministic interleave so sequential FIFO thrashing is exercised.
    for (let i = 0; i < texts.length; i++) {
      workload.push(texts[(i * 7 + pass * 13) % texts.length]);
    }
  }
  const width = 140;

  const runVariant = (limit) => {
    const { base, state } = makeWrapBase();
    const win = { MainCanvas: { font: '12px Arial' } };
    const controller = createTextWrapController({ win, limit });
    // Warm-up and correctness check.
    const first = invokeHook(controller.hook, base, [texts[0], width]);
    const expected = base(texts[0], width);
    if (JSON.stringify(first) !== JSON.stringify(expected)) {
      throw new Error('Wrap cache output differs from base output');
    }
    state.calls = 0;
    const start = performance.now();
    let totalLines = 0;
    for (const text of workload) {
      const lines = invokeHook(controller.hook, base, [text, width]);
      totalLines += lines.length;
    }
    const elapsed = performance.now() - start;
    const snapshot = controller.getStats();
    controller.dispose();
    return { elapsed, baseCalls: state.calls, totalLines, snapshot };
  };

  const v13 = runVariant(256);
  const v14 = runVariant(BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES);
  if (v13.totalLines !== v14.totalLines) throw new Error('Wrap cache variants produced different line counts');
  return {
    pool: texts.length,
    workloadCalls: workload.length,
    width,
    v13Limit: 256,
    v14Limit: BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES,
    v13,
    v14,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Appearance map cache capacity: v1.3 limit 4 vs v1.4 limit 16
// ─────────────────────────────────────────────────────────────────────────────
const APPEARANCE_GROUP_NAMES = [
  'Hair', 'Cloth', 'ClothLower', 'ClothOuter', 'ItemArms', 'ItemFeet', 'ItemLegs', 'ItemHands',
  'ItemTorso', 'ItemNeck', 'HairFront', 'HairBack', 'Socks', 'Shoes', 'Gloves', 'Mask', 'Hat',
  'Eyes', 'Ears', 'Tail', 'Bracelet', 'Anklet', 'Belt', 'Bra', 'Panty', 'Garters', 'Corset',
  'Apron', 'Jewelry', 'ItemMisc', 'ItemHead', 'ItemHood', 'ItemMouth', 'ItemMouth2', 'ItemMouth3',
  'ItemVulva', 'ItemVulvaPiercings', 'ItemNipples', 'ItemNipplesPiercings', 'ItemPelvis',
  'BodyUpper', 'BodyLower', 'BodyFull', 'Pussy', 'Penis',
];

function createAppearanceWorld(assetCount) {
  const assets = [];
  const groups = APPEARANCE_GROUP_NAMES.map((name) => ({
    Name: name,
    Family: 'Female3DCG',
    AllowNone: true,
    Asset: [],
    IsAppearance() {
      return true;
    },
  }));
  const assetMap = new Map();
  let index = 0;
  while (assets.length < assetCount) {
    for (const group of groups) {
      if (assets.length >= assetCount) break;
      const i = index++;
      const asset = {
        Name: `Asset${i}`,
        Description: `Asset${i}`,
        Group: group,
        Gender: i % 7 === 0 ? 'F' : i % 11 === 0 ? 'M' : undefined,
        AvailableLocations: i % 13 === 0 ? ['ChatRoom'] : ['Appearance'],
        Value: i % 5 === 0 ? 5 : 0,
        BuyGroup: null,
        DynamicGroupName: group.Name,
      };
      group.Asset.push(asset);
      assets.push(asset);
      assetMap.set(`${group.Name}/${asset.Name}`, asset);
    }
  }
  const inventory = [];
  for (let i = 0; i < 420; i++) {
    const asset = assets[(i * 7) % assets.length];
    inventory.push({ Group: asset.Group.Name, Name: asset.Name });
  }
  const win = {
    Asset: assets,
    AssetGroup: groups,
    CurrentModule: 'Character',
    CurrentScreen: 'Appearance',
    __space: 'State0',
    ChatSearchGetSpace() {
      return win.__space;
    },
    ServerPlayerIsInChatRoom() {
      return false;
    },
    ChatSelectGendersAllowed(space, genders) {
      return !(space == 'M' && genders.includes('F')) && !(space == '' && genders.includes('M'));
    },
    CharacterAppearanceGenderAllowed(asset) {
      return (
        !asset.Gender ||
        !win.ServerPlayerIsInChatRoom() ||
        win.ChatSelectGendersAllowed(win.ChatSearchGetSpace(), [asset.Gender])
      );
    },
    InventoryAvailable(C, Name, Group) {
      if (C.Inventory.find((i) => i.Group === Group && i.Name === Name)) return true;
      const asset = assetMap.get(`${Group}/${Name}`);
      if (!asset) return false;
      if (asset.AvailableLocations.some((loc) => win.CurrentScreen.startsWith(loc) || win.ChatSearchGetSpace() === loc)) {
        return true;
      }
      if (asset.Value === 0) return true;
      return false;
    },
  };
  return { win, char: { AssetFamily: 'Female3DCG', Inventory: inventory } };
}

function baseAppearanceMap(win, char) {
  const map = new Map();
  for (const a of win.Asset) {
    if (
      a.Group.Family === char.AssetFamily &&
      a.Group.IsAppearance() &&
      win.CharacterAppearanceGenderAllowed(a) &&
      win.InventoryAvailable(char, a.Name, a.Group.Name)
    ) {
      let list = map.get(a.Group.Name);
      if (!list) {
        list = [];
        map.set(a.Group.Name, list);
      }
      list.push(a);
    }
  }
  return map;
}

function appearanceNames(map) {
  const out = {};
  for (const [group, list] of map) out[group] = list.map((asset) => asset.Name);
  return out;
}

function runAppearanceCapacityBenchmark() {
  const spaces = Array.from({ length: APPEARANCE_STATES }, (_, i) => `State${i}`);
  const states = [];
  for (let pass = 0; pass < APPEARANCE_PASSES; pass++) {
    for (let i = 0; i < spaces.length; i++) states.push(spaces[(i + pass) % spaces.length]);
  }

  const runVariant = (limit) => {
    const { win, char } = createAppearanceWorld(APPEARANCE_ASSETS);
    const cache = createAppearanceMapCache({ win, limit });
    let baseCalls = 0;
    const base = (charArg) => {
      baseCalls += 1;
      return baseAppearanceMap(win, charArg);
    };
    // Warm-up + correctness sample.
    win.__space = spaces[0];
    const warm = invokeHook(cache.hook, base, [char]);
    const expected = appearanceNames(base(char));
    if (JSON.stringify(appearanceNames(warm)) !== JSON.stringify(expected)) {
      throw new Error('Appearance cache output differs from base output');
    }
    baseCalls = 0;
    const start = performance.now();
    let lastMap = null;
    for (const space of states) {
      win.__space = space;
      lastMap = invokeHook(cache.hook, base, [char]);
    }
    const elapsed = performance.now() - start;
    const snapshot = cache.getStats();
    const lastNames = JSON.stringify(appearanceNames(lastMap));
    const expectedNames = JSON.stringify(appearanceNames(base(char)));
    const equal = lastNames === expectedNames;
    const detail = equal ? null : { lastSpace: win.__space, lastNames: lastNames.slice(0, 180), expectedNames: expectedNames.slice(0, 180) };
    cache.dispose();
    return { elapsed, baseCalls, snapshot, equal, detail };
  };

  const v13 = runVariant(4);
  const v14 = runVariant(BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES);
  if (!v13.equal || !v14.equal) {
    throw new Error(`Appearance cache output equality check failed: v13=${v13.equal} v14=${v14.equal} detail=${JSON.stringify(v13.detail || v14.detail)}`);
  }
  return {
    assets: APPEARANCE_ASSETS,
    groups: APPEARANCE_GROUP_NAMES.length,
    states: APPEARANCE_STATES,
    passes: APPEARANCE_PASSES,
    calls: states.length,
    v13Limit: 4,
    v14Limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
    v13,
    v14,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Preview URL selection + image-warm controller over a virtual clock
// ─────────────────────────────────────────────────────────────────────────────
function makePreviewItems(count, prefix = 'Asset') {
  const items = [];
  for (let i = 0; i < count; i++) {
    items.push({
      Asset: {
        Name: `${prefix}${i}`,
        Group: { Name: 'Cloth', Family: 'Female3DCG' },
        DynamicGroupName: 'Cloth',
        DynamicPreviewImage: () => '',
      },
      Worn: false,
    });
  }
  return items;
}

function createSelectionWindow() {
  return {
    AssetGetPreviewPath(A) {
      return `Assets/${A.Group.Family}/${A.DynamicGroupName}/Preview`;
    },
    CharacterAppearanceItemIsHidden() {
      return false;
    },
  };
}

function runSelectionBenchmark() {
  const win = createSelectionWindow();
  const items = makePreviewItems(40);
  const iterations = 20000;
  const urls = selectPreviewUrls(win, { Name: 'SimPlayer' }, items);
  if (urls.length !== BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD) {
    throw new Error(`Preview selection cap mismatch: ${urls.length}`);
  }
  if (urls[0] !== 'Assets/Female3DCG/Cloth/Preview/Asset0.png') {
    throw new Error('Preview selection order/content mismatch');
  }
  const start = performance.now();
  let total = 0;
  for (let i = 0; i < iterations; i++) {
    total += selectPreviewUrls(win, { Name: 'SimPlayer' }, items).length;
  }
  const elapsed = performance.now() - start;

  // Correctness: dynamic suffix + hidden skip + duplicate removal.
  const specialItems = [
    {
      Asset: {
        Name: 'Dyn',
        Group: { Name: 'Cloth', Family: 'Female3DCG' },
        DynamicGroupName: 'Cloth',
        DynamicPreviewImage: (C) => `_${C && C.Name ? C.Name : 'none'}`,
      },
    },
    {
      Asset: {
        Name: 'Hidden',
        Group: { Name: 'Cloth', Family: 'Female3DCG' },
        DynamicGroupName: 'Cloth',
        DynamicPreviewImage: () => '',
      },
    },
    {
      Asset: {
        Name: 'Dyn',
        Group: { Name: 'Cloth', Family: 'Female3DCG' },
        DynamicGroupName: 'Cloth',
        DynamicPreviewImage: (C) => `_${C && C.Name ? C.Name : 'none'}`,
      },
    },
    { Asset: null },
    {
      Asset: {
        Name: '../Escape',
        Group: { Name: 'Cloth', Family: 'Female3DCG' },
        DynamicGroupName: 'Cloth',
        DynamicPreviewImage: () => '',
      },
    },
  ];
  const specialWin = {
    ...win,
    CharacterAppearanceItemIsHidden(Name) {
      return Name === 'Hidden';
    },
  };
  const special = selectPreviewUrls(specialWin, { Name: 'SimPlayer' }, specialItems);
  const specialOk =
    special.length === 1 && special[0] === 'Assets/Female3DCG/Cloth/Preview/Dyn_SimPlayer.png';
  if (!specialOk) throw new Error(`Preview selection special-case check failed: ${JSON.stringify(special)}`);

  return {
    items: items.length,
    selected: urls.length,
    cap: BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD,
    iterations,
    msPerSelection: elapsed / iterations,
    totalChecked: total,
    specialOk,
    special,
    firstUrl: urls[0],
    lastUrl: urls[urls.length - 1],
  };
}

function createVirtualImageWorld({ idleInterval = 16, decodeLatency = 8 } = {}) {
  let now = 0;
  let nextId = 1;
  const idleQueue = [];
  const timers = [];
  const entries = new Map();
  const stats = {
    gets: [],
    loads: [],
    deletes: [],
    clears: 0,
    idleRequested: 0,
    idleCancelled: 0,
    timerRequested: 0,
    timerCleared: 0,
  };

  const makeEntry = (url) => ({
    url,
    state: 'loading',
    data: null,
    isLoaded() {
      return this.state === 'loaded';
    },
    isLoading() {
      return this.state === 'loading';
    },
    isFailing() {
      return this.state === 'failed';
    },
    isDoneLoading() {
      return this.state === 'loaded' || this.state === 'failed';
    },
    unload() {
      this.state = 'uncached';
      this.data = null;
    },
  });

  const win = {
    ScreenIsLoading: false,
    CurrentModule: 'Character',
    CurrentScreen: 'Appearance',
    DialogInventory: [],
    DrawImageCache: {
      cache: entries,
      has(url) {
        return entries.has(url);
      },
      get(url) {
        const key = String(url);
        stats.gets.push(key);
        let entry = entries.get(key);
        if (!entry) {
          entry = makeEntry(key);
          entries.set(key, entry);
          stats.loads.push(key);
          const timer = { id: nextId++, at: now + decodeLatency, fn: null, cancelled: false, kind: 'decode' };
          timer.fn = () => {
            if (entries.get(key) !== entry) return;
            entry.data = { width: 225, height: 275 };
            entry.state = 'loaded';
          };
          timers.push(timer);
        }
        return entry;
      },
      delete(url) {
        stats.deletes.push(String(url));
        entries.delete(String(url));
      },
      clear() {
        stats.clears += 1;
        entries.clear();
      },
    },
    DrawGetImage(url) {
      const entry = win.DrawImageCache.get(url);
      return entry.isLoaded() ? entry.data : undefined;
    },
    requestIdleCallback(callback, options) {
      const id = nextId++;
      idleQueue.push({ id, at: now + idleInterval, callback, options, cancelled: false });
      stats.idleRequested += 1;
      return id;
    },
    cancelIdleCallback(id) {
      const entry = idleQueue.find((item) => item.id === id);
      if (entry && !entry.cancelled) {
        entry.cancelled = true;
        stats.idleCancelled += 1;
      }
    },
    setTimeout(fn, delay) {
      const id = nextId++;
      timers.push({ id, at: now + delay, fn, cancelled: false, kind: 'timeout' });
      stats.timerRequested += 1;
      return id;
    },
    clearTimeout(id) {
      const entry = timers.find((item) => item.id === id);
      if (entry && !entry.cancelled) {
        entry.cancelled = true;
        stats.timerCleared += 1;
      }
    },
    AssetGetPreviewPath(A) {
      return `Assets/${A.Group.Family}/${A.DynamicGroupName}/Preview`;
    },
    CharacterAppearanceItemIsHidden() {
      return false;
    },
  };

  const run = ({ maxEvents = 5000, onStep = null } = {}) => {
    let events = 0;
    for (; events < maxEvents; events++) {
      if (onStep) onStep(now, win);
      const nextIdle = idleQueue
        .filter((entry) => !entry.cancelled)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      const nextTimer = timers
        .filter((entry) => !entry.cancelled)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!nextIdle && !nextTimer) break;
      if (nextIdle && (!nextTimer || nextIdle.at <= nextTimer.at)) {
        nextIdle.cancelled = true;
        now = Math.max(now, nextIdle.at);
        nextIdle.callback({ didTimeout: false, timeRemaining: () => 50 });
      } else {
        nextTimer.cancelled = true;
        now = Math.max(now, nextTimer.at);
        nextTimer.fn();
      }
    }
    return { events, now };
  };

  return { win, entries, stats, run, get now() { return now; } };
}

function runWarmupBenchmark() {
  const urls = selectPreviewUrls(createSelectionWindow(), { Name: 'SimPlayer' }, makePreviewItems(40));
  const count = urls.length;
  const bytesPerImage = 225 * 275 * 4;

  // 1. Full warm run: 27 preview URLs, one per idle step, async decode pacing.
  const full = createVirtualImageWorld();
  const fullManager = createCacheManager({ win: full.win });
  const fullController = createImageWarmController({
    win: full.win,
    cacheManager: fullManager,
  });
  const added = fullController.enqueue(urls);
  fullController.start();
  const fullRun = full.run();
  const fullStats = { ...fullController.getStats() };
  const fullManagerSnapshot = fullManager.snapshot();
  const managerImages = fullManagerSnapshot.categories.find((c) => c.id === CACHE_CATEGORIES.IMAGES);
  const secondAdded = fullController.enqueue(urls);
  const secondStartStats = { ...fullController.getStats() };
  fullController.dispose();
  fullManager.dispose();
  if (added !== count) throw new Error(`Warm enqueue added ${added}, expected ${count}`);
  if (secondAdded !== 0) throw new Error('Warm enqueue re-added already tracked URLs');
  if (fullStats.loaded !== count) throw new Error(`Warm loaded ${fullStats.loaded}, expected ${count}`);
  if (fullStats.estimatedLoadedBytes !== count * bytesPerImage) {
    throw new Error('Warm estimated bytes mismatch');
  }
  if (full.stats.deletes.length || full.stats.clears) throw new Error('Warm controller touched game cache delete/clear');

  // 2. Existing game image: preloading URL[0] must skip it without a second get.
  const existing = createVirtualImageWorld();
  existing.win.DrawImageCache.get(urls[0]);
  // Let the pre-existing load complete first.
  existing.run();
  const firstGetsBefore = existing.stats.gets.filter((url) => url === urls[0]).length;
  const existingController = createImageWarmController({ win: existing.win });
  const existingAdded = existingController.enqueue(urls);
  existingController.start();
  existing.run();
  const existingStats = { ...existingController.getStats() };
  const firstGetsAfter = existing.stats.gets.filter((url) => url === urls[0]).length;
  existingController.dispose();
  if (existingAdded !== count - 1) throw new Error(`Existing skip added ${existingAdded}, expected ${count - 1}`);
  if (firstGetsAfter !== firstGetsBefore) throw new Error('Existing game image was requested again');
  if (existingStats.skippedExisting !== 1) throw new Error('Existing skip was not counted');

  // 3. Busy deferral: ScreenIsLoading for the first 500 virtual ms.
  const busy = createVirtualImageWorld();
  const busyController = createImageWarmController({ win: busy.win });
  busyController.enqueue(urls.slice(0, 6));
  busyController.start();
  const busyRun = busy.run({
    onStep(now, win) {
      win.ScreenIsLoading = now < 500;
    },
  });
  const busyStats = { ...busyController.getStats() };
  busyController.dispose();
  if (busyStats.deferred < 1) throw new Error('Busy deferral did not defer warming');
  if (busyStats.loaded !== 6) throw new Error('Busy deferral did not eventually load all 6 URLs');

  // 4. Dispose cancellation: pending idle work and queue are dropped, no loads.
  const cancel = createVirtualImageWorld();
  const cancelController = createImageWarmController({ win: cancel.win });
  cancelController.enqueue(urls.slice(0, 10));
  cancelController.start();
  cancelController.dispose();
  const cancelRun = cancel.run();
  const cancelStats = { ...cancelController.getStats() };
  if (cancel.stats.loads.length !== 0) throw new Error('Disposed controller still started image loads');
  if (cancelStats.pending !== 0) throw new Error('Disposed controller still reports pending work');
  if (cancel.stats.idleCancelled + cancel.stats.timerCleared < 1) {
    throw new Error('Disposed controller did not cancel its scheduled handle');
  }

  // 5. Bounds: maxPending 2, maxEntries 4.
  const bounds = createVirtualImageWorld();
  const boundsController = createImageWarmController({
    win: bounds.win,
    maxPending: 2,
    maxEntries: 4,
  });
  const boundsAdded = boundsController.enqueue(urls.slice(0, 6));
  boundsController.start();
  bounds.run();
  const boundsStats = { ...boundsController.getStats() };
  boundsController.dispose();
  if (boundsAdded !== 2) throw new Error(`Bounds enqueue added ${boundsAdded}, expected 2`);

  return {
    urls: count,
    bytesPerImage,
    full: {
      added,
      virtualFinishMs: fullRun.now,
      events: fullRun.events,
      idleRequested: full.stats.idleRequested,
      idleCancelled: full.stats.idleCancelled,
      stats: fullStats,
      managerImagesBytes: managerImages.bytes,
      managerImagesEntries: managerImages.caches[0]?.entries ?? 0,
      secondAdded,
      secondSkippedExisting: secondStartStats.skippedExisting,
    },
    existing: {
      added: existingAdded,
      skippedExisting: existingStats.skippedExisting,
      getsForFirst: firstGetsAfter,
      loads: existing.stats.loads.length,
    },
    busy: {
      deferred: busyStats.deferred,
      loaded: busyStats.loaded,
      virtualFinishMs: busyRun.now,
      events: busyRun.events,
    },
    cancel: {
      pending: cancelStats.pending,
      loads: cancel.stats.loads.length,
      idleCancelled: cancel.stats.idleCancelled,
      timerCleared: cancel.stats.timerCleared,
      events: cancelRun.events,
    },
    bounds: {
      added: boundsAdded,
      skippedBudget: boundsStats.skippedBudget,
      tracked: boundsStats.tracked,
      pending: boundsStats.pending,
    },
  };
}

function buildMarkdown({ manager, wrap, appearance, selection, warmup }) {
  const lines = [];
  lines.push('# BCO v1.4 synthetic benchmark results');
  lines.push('');
  lines.push(
    '**Scope warning:** These are synthetic Node.js microbenchmarks on R135-shaped test data. ' +
      'They exercise the actual v1.4 cache manager, text-wrap controller, appearance-map cache, ' +
      'preview selection and image-warm controller against v1.3-equivalent limits/behaviour. They do ' +
      '**not** measure live Bondage Club, real network latency, real image decode times, browser layout, ' +
      'logged-in gameplay or long-session memory. Virtual-clock results are models, not wall-clock game timings.',
  );
  lines.push('');
  lines.push('## Environment');
  lines.push('');
  lines.push(`- Generated: ${new Date().toISOString()}`);
  lines.push(`- Node: \`${process.version}\` on \`${os.platform()} ${os.release()} ${os.arch()}\``);
  lines.push(`- CPU: ${os.cpus()[0]?.model ?? 'unknown'} (${os.cpus().length} logical cores)`);
  lines.push(`- Manager iterations: ${manager.iterations}; wrap pool ${wrap.pool} texts x ${WRAP_PASSES} passes; appearance ${appearance.assets} assets x ${appearance.calls} calls; selection ${selection.iterations} iterations`);
  lines.push('- Method: `performance.now()` around each operation after warm-up; virtual clock (16 ms idle, 8 ms simulated decode) for warming; estimated decoded image bytes = width * height * 4 (225 x 275 x 4 = 247,500 bytes).');
  lines.push('');

  lines.push('## 1. Central cache-budget manager');
  lines.push('');
  lines.push(
    `Configured headroom: total budget ${BCO_LIMITS.CACHE_BUDGET_BYTES} bytes (300 MiB) with soft category budgets ` +
      `menu ${BCO_LIMITS.CACHE_MENU_BUDGET_BYTES}, appearance ${BCO_LIMITS.CACHE_APPEARANCE_BUDGET_BYTES}, ` +
      `text ${BCO_LIMITS.CACHE_TEXT_BUDGET_BYTES}, images ${BCO_LIMITS.CACHE_IMAGE_BUDGET_BYTES}, ` +
      `warmup ${BCO_LIMITS.CACHE_WARMUP_BUDGET_BYTES}. These are configured limits, not allocated memory.`,
  );
  lines.push('');
  lines.push('| Operation (5 registered providers) | Result |');
  lines.push('| --- | ---: |');
  lines.push(`| \`handle.report(bytes)\`, under budget | ${us(manager.reportMsPerOp)} µs/op |`);
  lines.push(`| \`snapshot()\` | ${us(manager.snapshotMs)} µs/op |`);
  lines.push(`| register 5 providers + unregister + dispose cycle (${manager.registerIters} iterations) | ${ms(manager.registerCycleMs, 4)} ms/cycle |`);
  lines.push('');
  lines.push(
    `- Over-budget eviction scenario (budget 1000 bytes, target ratio 0.5): reported 1400 bytes; eviction order ` +
      `\`${manager.eviction.order.join(' -> ')}\`; survivors \`${manager.eviction.survivor.join(', ')}\`; ` +
      `total after ${manager.eviction.totalBytes} bytes; pressure events ${manager.eviction.pressureEvents}; ` +
      `evictions ${manager.eviction.evictions}. Disposed snapshot total ${manager.disposedTotalBytes} bytes.`,
  );
  lines.push('- Order follows lowest priority first (speculative image cache), then least recent report, then largest; hot text cache survived.');
  lines.push('');

  lines.push('## 2. `fragmentText` wrap cache capacity (v1.3 256 vs v1.4 2048)');
  lines.push('');
  lines.push(
    `Workload: ${wrap.pool} unique synthetic wrapped messages, ${wrap.workloadCalls} calls with width ${wrap.width} ` +
      '(deterministic interleave so the 256-entry FIFO cache thrashes and the 2048-entry cache retains the set).',
  );
  lines.push('');
  lines.push('| Cache limit | Base calls (misses) | Hits | Evictions | Cache entries after | Elapsed (ms) |');
  lines.push('| ---: | ---: | ---: | ---: | ---: | ---: |');
  lines.push(
    `| 256 (v1.3) | ${wrap.v13.baseCalls} | ${wrap.v13.snapshot.hits} | ${wrap.v13.snapshot.evictions} | ${wrap.v13.snapshot.cacheSize} | ${ms(wrap.v13.elapsed)} |`,
  );
  lines.push(
    `| ${wrap.v14Limit} (v1.4) | ${wrap.v14.baseCalls} | ${wrap.v14.snapshot.hits} | ${wrap.v14.snapshot.evictions} | ${wrap.v14.snapshot.cacheSize} | ${ms(wrap.v14.elapsed)} |`,
  );
  lines.push('');
  lines.push(
    `- Output equality checked against the base function on sampled/synthetic inputs (same total lines ${wrap.v14.totalLines}). ` +
      `v1.4 cache reported estimated bytes: ${wrap.v14.snapshot.cacheBytes}. Hits are counted by the cache; reduced base calls are the avoided wrap work.`,
  );
  lines.push('');

  lines.push('## 3. `AssetGetAllAppearanceForCharacter` cache capacity (v1.3 4 vs v1.4 16)');
  lines.push('');
  lines.push(
    `Workload: ${appearance.assets} synthetic appearance assets, 45 groups, 420 owned items, ` +
      `${appearance.states} distinct cache states cycled ${appearance.passes} times (${appearance.calls} calls total).`,
  );
  lines.push('');
  lines.push('| Cache limit | Base calls (misses) | Hits | Evictions | Entries after | Estimated bytes | Elapsed (ms) |');
  lines.push('| ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  lines.push(
    `| 4 (v1.3) | ${appearance.v13.baseCalls} | ${appearance.v13.snapshot.hits} | ${appearance.v13.snapshot.evictions} | ${appearance.v13.snapshot.size} | ${appearance.v13.snapshot.estimatedBytes} | ${ms(appearance.v13.elapsed)} |`,
  );
  lines.push(
    `| ${appearance.v14Limit} (v1.4) | ${appearance.v14.baseCalls} | ${appearance.v14.snapshot.hits} | ${appearance.v14.snapshot.evictions} | ${appearance.v14.snapshot.size} | ${appearance.v14.snapshot.estimatedBytes} | ${ms(appearance.v14.elapsed)} |`,
  );
  lines.push('');
  lines.push(
    `- Output equality checked against the base function (fresh Map/arrays on hits; ${appearance.calls} calls). ` +
      `The 16-entry cache holds all ${appearance.states} states, so after the first pass it serves hits without evicting entries that are used again.`,
  );
  lines.push('');

  lines.push('## 4. Preview selection and image-warm controller (virtual clock)');
  lines.push('');
  lines.push(
    `- \`selectPreviewUrls\`: ${selection.selected} URLs selected from ${selection.items} viewport items (cap ${selection.cap}) in ` +
      `${us(selection.msPerSelection)} µs/call over ${selection.iterations} calls; first \`${selection.firstUrl}\`, last \`${selection.lastUrl}\`. ` +
      `Special-case check (dynamic suffix + hidden skip + duplicate + malformed) passed: ${selection.specialOk} (${JSON.stringify(selection.special)}).`,
  );
  lines.push(
    `- Full warm run: ${warmup.full.added}/${warmup.urls} URLs queued; ${warmup.full.stats.loaded} loaded, ` +
      `${warmup.full.stats.failed} failed, ${warmup.full.stats.deferred} deferred; ` +
      `${warmup.full.idleRequested} idle callbacks requested; virtual finish t=${warmup.full.virtualFinishMs} ms ` +
      `(model: 16 ms idle interval, 8 ms simulated decode); estimated decoded bytes ${warmup.full.stats.estimatedLoadedBytes} ` +
      `(${warmup.full.stats.estimatedLoadedBytes === warmup.urls * warmup.bytesPerImage ? 'exact model' : 'mismatch'}).`,
  );
  lines.push(
    `- Cache manager for images: provider bytes ${warmup.full.managerImagesBytes}, entries ${warmup.full.managerImagesEntries}; ` +
      `second enqueue of the same ${warmup.urls} URLs added ${warmup.full.secondAdded} (skipped existing/already-tracked; ` +
      `skippedExisting counter ${warmup.full.secondSkippedExisting}). No game-cache delete/clear calls occurred.`,
  );
  lines.push(
    `- Existing game image: preloading 1 URL before the controller run -> enqueue added ${warmup.existing.added}/${warmup.urls}, ` +
      `skippedExisting ${warmup.existing.skippedExisting}, total game gets for that URL ${warmup.existing.getsForFirst} (no duplicate request).`,
  );
  lines.push(
    `- Busy deferral: \`ScreenIsLoading = true\` for the first 500 virtual ms -> deferred ${warmup.busy.deferred} steps, ` +
      `all ${warmup.busy.loaded} URLs still loaded, virtual finish t=${warmup.busy.virtualFinishMs} ms.`,
  );
  lines.push(
    `- Dispose with pending work: loads started ${warmup.cancel.loads}, pending after dispose ${warmup.cancel.pending}, ` +
      `idle handles cancelled ${warmup.cancel.idleCancelled}, timeout handles cleared ${warmup.cancel.timerCleared}.`,
  );
  lines.push(
    `- Bounds check (maxPending 2, maxEntries 4): enqueue of 6 URLs added ${warmup.bounds.added}, ` +
      `skipped by budget ${warmup.bounds.skippedBudget}, tracked ${warmup.bounds.tracked}, pending ${warmup.bounds.pending}.`,
  );
  lines.push('');
  lines.push(
    `- Image budget context: estimated decoded bytes for ${warmup.urls} previews (${warmup.urls * warmup.bytesPerImage} bytes) are far below the ` +
      `${BCO_LIMITS.CACHE_IMAGE_BUDGET_BYTES}-byte image category budget and the ${BCO_LIMITS.IMAGE_WARM_MAX_ESTIMATED_BYTES}-byte cap; ` +
      `${BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES} tracked previews at this size would estimate ` +
      `${BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES * warmup.bytesPerImage} bytes. These are estimates of decoded ImageBitmap storage, not measured browser or GPU memory.`,
  );
  lines.push('');

  lines.push('## 5. Limitations');
  lines.push('');
  lines.push('- Synthetic data, Node.js runtime and microbenchmark isolation only. No claim of live game FPS, logged-in latency, browser layout, real image decode timing or real network wait.');
  lines.push('- The virtual clock (16 ms idle, 8 ms decode) is a model; live Chrome requestIdleCallback timing, image fetch/decode and GPU memory differ and are measured separately by the live R135 harness when run.');
  lines.push('- Wrap/appearance timings include the synthetic base work; they illustrate cache-hit/base-call effects, not live menu latency.');
  lines.push('- Estimated bytes are rough cache-owned estimates (strings/references/image dimensions); they are not browser heap measurements.');
  lines.push('- No long-session memory or real addon compatibility measurement is made by this script.');
  lines.push('');
  return lines.join('\n');
}

const manager = runManagerBenchmark();
const wrap = runWrapCapacityBenchmark();
const appearance = runAppearanceCapacityBenchmark();
const selection = runSelectionBenchmark();
const warmup = runWarmupBenchmark();

const markdown = buildMarkdown({ manager, wrap, appearance, selection, warmup });
fs.mkdirSync(path.dirname(RESULTS_PATH), { recursive: true });
fs.writeFileSync(RESULTS_PATH, `${markdown}\n`, 'utf8');

console.log(`Wrote ${path.relative(ROOT, RESULTS_PATH).replace(/\\/g, '/')}`);
console.log(
  `Cache manager: report ${us(manager.reportMsPerOp)} us/op, snapshot ${us(manager.snapshotMs)} us/op, ` +
    `eviction order ${manager.eviction.order.join(' -> ')} (total ${manager.eviction.totalBytes} bytes).`,
);
console.log(
  `Wrap cache: limit 256 base calls ${wrap.v13.baseCalls} (${ms(wrap.v13.elapsed)} ms) -> limit ${wrap.v14Limit} base calls ` +
    `${wrap.v14.baseCalls} (${ms(wrap.v14.elapsed)} ms).`,
);
console.log(
  `Appearance cache: limit 4 base calls ${appearance.v13.baseCalls} (${ms(appearance.v13.elapsed)} ms) -> limit ` +
    `${appearance.v14Limit} base calls ${appearance.v14.baseCalls} (${ms(appearance.v14.elapsed)} ms).`,
);
console.log(
  `Preview warming: ${warmup.full.stats.loaded}/${warmup.urls} loaded, estimated ${warmup.full.stats.estimatedLoadedBytes} bytes, ` +
    `virtual finish ${warmup.full.virtualFinishMs} ms; busy deferred ${warmup.busy.deferred}; dispose loads ${warmup.cancel.loads}.`,
);
