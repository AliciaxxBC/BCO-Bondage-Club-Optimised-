#!/usr/bin/env node
/**
 * BCO v1.5 synthetic benchmark (Node.js only).
 *
 * Measures the actual v1.5 menu-cache/text/cache-manager code and the change
 * that matters most for item equipping on deterministic R135-shaped synthetic
 * data: the cost of the InventoryReplaceAppearance fast-path validation
 * (v1.4-equivalent checks vs the v1.5 single-pass check + hook) and the cost
 * of synchronous preview-URL selection (which v1.4 ran inside every
 * DialogInventoryBuild and v1.5 moves into idle slices).
 *
 * No browser, no JSDOM, no live game, no network. Synthetic data only.
 * Output: benchmarks/v1.5-synthetic-results.md
 *
 * Usage:
 *   node scripts/benchmark-v15.mjs
 * Environment:
 *   BCO_V15_HELPER_ITERS=20000
 *   BCO_V15_SORT_ITERS=300
 *   BCO_V15_APPEARANCE_PASSES=4
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { BCO_LIMITS } from '../src/shared/constants.js';
import { CACHE_CATEGORIES, CACHE_PRIORITIES, createCacheManager } from '../src/shared/cache-manager.js';
import {
  createAppearanceMapCache,
  createInventorySortController,
  createReplaceAppearanceController,
} from '../src/optimisations/menus/index.js';
import { createTextWrapController } from '../src/optimisations/rendering/index.js';
import { createImageWarmController } from '../src/optimisations/images/index.js';
import { selectPreviewUrls } from '../src/optimisations/warmup/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RESULTS_PATH = path.join(ROOT, 'benchmarks', 'v1.5-synthetic-results.md');

function intEnv(name, fallback, min, max) {
  const value = Number.parseInt(process.env[name] || '', 10);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

const HELPER_ITERS = intEnv('BCO_V15_HELPER_ITERS', 20000, 1000, 500000);
const SORT_ITERS = intEnv('BCO_V15_SORT_ITERS', 300, 20, 5000);
const APPEARANCE_PASSES = intEnv('BCO_V15_APPEARANCE_PASSES', 4, 2, 20);
const WARM_SELECT_ITERS = intEnv('BCO_V15_WARM_SELECT_ITERS', 2000, 100, 50000);

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

function stats(values) {
  return {
    n: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

function round(value, digits = 3) {
  if (value == null || !Number.isFinite(value)) return 'n/a';
  return value.toFixed(digits);
}

function us(value, digits = 3) {
  return value == null || !Number.isFinite(value) ? 'n/a' : (value * 1000).toFixed(digits);
}

function invokeHook(callback, baseFn, args, thisArg = undefined) {
  const next = (nextArgs) => baseFn.apply(thisArg, nextArgs);
  return callback.call(thisArg, args, next);
}

function createFakeWin(assetTable) {
  return {
    Asset: assetTable,
    get document() {
      return undefined;
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. InventoryReplaceAppearance fast path: v1.4-equivalent checks vs v1.5 hook
// ─────────────────────────────────────────────────────────────────────────────
function makeAsset(group, name) {
  return { Group: group, Name: name, DefaultColor: ['#ffffff'], Difficulty: 1 };
}
function makeItem(asset, overrides = {}) {
  return { Asset: asset, Property: {}, Color: asset.DefaultColor.slice(), Difficulty: 0, ...overrides };
}

function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** v1.4-equivalent snapshot check, copied from the verified v1.4.0 source logic. */
function makeV14FastPathCheck() {
  const sameRefs = (left, right) => {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
    return true;
  };
  const normalized = (items, assets) => {
    if (!Array.isArray(items) || !Array.isArray(assets) || items.length !== assets.length) return false;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!isObject(item)) return false;
      if (item.Asset !== assets[i]) return false;
      if (!isObject(item.Property)) return false;
      if (!Array.isArray(item.Color)) return false;
      if (typeof item.Difficulty !== 'number' || !Number.isFinite(item.Difficulty)) return false;
      if (!(item.Craft === undefined || isObject(item.Craft))) return false;
    }
    return true;
  };
  return function checkV14(snapshot, C, items, assetTable) {
    if (
      !isObject(C) ||
      C.CharacterID !== 'InventoryAllow' ||
      !Array.isArray(C.Appearance) ||
      !Array.isArray(items) ||
      !Array.isArray(assetTable)
    )
      return false;
    if (
      !snapshot ||
      snapshot.assetTable !== assetTable ||
      snapshot.assetLength !== assetTable.length ||
      snapshot.assetFirst !== assetTable[0] ||
      snapshot.assetLast !== assetTable[assetTable.length - 1]
    )
      return false;
    return (
      sameRefs(snapshot.input, items) &&
      sameRefs(snapshot.output, C.Appearance) &&
      normalized(items, snapshot.assets) &&
      normalized(C.Appearance, snapshot.outputAssets)
    );
  };
}

function makeReplaceWorld() {
  const bodyGroup = { Name: 'Body', Family: 'Female3DCG', AllowNone: false };
  const clothGroup = { Name: 'Cloth', Family: 'Female3DCG', AllowNone: true };
  const assetTable = [];
  const bodyAsset = makeAsset(bodyGroup, 'Body');
  assetTable.push(bodyAsset);
  const clothAssets = [];
  for (let i = 0; i < 6; i++) {
    const asset = makeAsset(clothGroup, `Cloth${i}`);
    clothAssets.push(asset);
    assetTable.push(asset);
  }
  const extraItems = [];
  for (let i = 0; i < 38; i++) {
    const group = { Name: `Group${i}`, Family: 'Female3DCG', AllowNone: true };
    const asset = makeAsset(group, `Asset${i}`);
    assetTable.push(asset);
    extraItems.push(makeItem(asset));
  }
  const mandatoryItem = makeItem(bodyAsset);
  const playerItems = [...extraItems, makeItem(clothAssets[0])];
  const helper = {
    CharacterID: 'InventoryAllow',
    _Appearance: [],
    get Appearance() {
      return this._Appearance;
    },
    set Appearance(value) {
      this._Appearance = value;
    },
  };
  const base = (C, items) => {
    const deduped = new Map();
    for (const item of [mandatoryItem, ...items]) {
      if (!isObject(item) || !assetTable.includes(item.Asset)) continue;
      if (!isObject(item.Property)) item.Property = {};
      if (!Array.isArray(item.Color)) item.Color = [...item.Asset.DefaultColor];
      if (typeof item.Difficulty !== 'number' || !Number.isFinite(item.Difficulty)) item.Difficulty = item.Asset.Difficulty;
      if (!(item.Craft === undefined || isObject(item.Craft))) delete item.Craft;
      deduped.set(item.Asset.Group, item);
    }
    C._Appearance = Array.from(deduped.values());
    return undefined;
  };
  const win = createFakeWin(assetTable);
  return { assetTable, playerItems, helper, mandatoryItem, base, win, clothGroup };
}

function runHelperFastPathBenchmark() {
  const world = makeReplaceWorld();
  const { assetTable, playerItems, helper, base, win, clothGroup } = world;
  const controller = createReplaceAppearanceController({ win });
  const filtered = playerItems.filter((item) => item.Asset.Group.Name !== clothGroup.Name);

  // First call: base runs and snapshot is stored.
  invokeHook(controller.hook, base, [helper, filtered], undefined);
  const snapshot = {
    input: filtered.slice(),
    output: helper.Appearance.slice(),
    assets: filtered.map((item) => item.Asset),
    outputAssets: helper.Appearance.map((item) => item.Asset),
    assetTable,
    assetLength: assetTable.length,
    assetFirst: assetTable[0],
    assetLast: assetTable[assetTable.length - 1],
  };
  const checkV14 = makeV14FastPathCheck();
  if (!checkV14(snapshot, helper, filtered, assetTable)) {
    throw new Error('v1.4 comparison check failed on the stored snapshot');
  }
  const baselineOutput = helper.Appearance.slice();

  // Warm up JIT.
  for (let i = 0; i < 2000; i++) {
    const fresh = playerItems.filter((item) => item.Asset.Group.Name !== clothGroup.Name);
    invokeHook(controller.hook, base, [helper, fresh], undefined);
    checkV14(snapshot, helper, fresh, assetTable);
  }
  const statsAfterWarm = controller.getStats();
  if (statsAfterWarm.baseCalls !== 1) throw new Error('v1.5 fast path did not hit after warm-up');

  // v1.4-equivalent validation check, with the same fresh filtered array the
  // game passes to InventoryReplaceAppearance on every check.
  const v14Samples = [];
  const v14Rounds = 5;
  for (let r = 0; r < v14Rounds; r++) {
    const t0 = performance.now();
    let hits = 0;
    for (let i = 0; i < HELPER_ITERS; i++) {
      const fresh = playerItems.filter((item) => item.Asset.Group.Name !== clothGroup.Name);
      if (checkV14(snapshot, helper, fresh, assetTable)) hits += 1;
    }
    const elapsed = performance.now() - t0;
    if (hits !== HELPER_ITERS) throw new Error('v1.4 comparison check missed');
    v14Samples.push(elapsed / HELPER_ITERS);
  }

  // v1.5 hook (includes hook dispatch, snapshot lookup and single-pass check).
  const v15Samples = [];
  const v15Rounds = 5;
  for (let r = 0; r < v15Rounds; r++) {
    const t0 = performance.now();
    for (let i = 0; i < HELPER_ITERS; i++) {
      const fresh = playerItems.filter((item) => item.Asset.Group.Name !== clothGroup.Name);
      invokeHook(controller.hook, base, [helper, fresh], undefined);
    }
    const elapsed = performance.now() - t0;
    v15Samples.push(elapsed / HELPER_ITERS);
  }
  const finalStats = controller.getStats();
  const outputEqual =
    helper.Appearance.length === baselineOutput.length &&
    helper.Appearance.every((item, index) => item === baselineOutput[index]);

  controller.dispose();
  return {
    items: filtered.length,
    helperItems: baselineOutput.length,
    itersPerRound: HELPER_ITERS,
    rounds: v14Rounds,
    v14MsPerCall: stats(v14Samples),
    v15MsPerCall: stats(v15Samples),
    v14BaseCalls: 1,
    v15BaseCalls: finalStats.baseCalls,
    v15FastPathHits: finalStats.fastPathHits,
    outputEqual,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. DialogInventorySort: localeCompare per comparison vs reused collator hook
// ─────────────────────────────────────────────────────────────────────────────
function runSortBenchmark() {
  const base = ['Cloth10', 'Cloth2', 'cloth1', 'École', 'ecole', 'ItemArms3', 'ItemArms12', 'a', 'A', 'b2', 'b10'];
  const values = [];
  for (let i = 0; i < 12; i++) for (const value of base) values.push(`${value}-${i % 3}`);
  const expected = values.slice().sort((x, y) => x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' }));
  const win = {};
  const controller = createInventorySortController({ win });
  win.DialogInventory = values.map((SortOrder, id) => ({ SortOrder, id }));
  const fast = invokeHook(controller.hook, () => {
    win.DialogInventory.sort((a, b) =>
      a.SortOrder.localeCompare(b.SortOrder, undefined, { numeric: true, sensitivity: 'base' }),
    );
  }, []);
  const orderEqual = win.DialogInventory.map((item) => item.SortOrder).join('|') === expected.join('|');
  const returnUndefined = fast === undefined;

  const baseSamples = [];
  const hookSamples = [];
  for (let r = 0; r < 5; r++) {
    const list = values.map((SortOrder, id) => ({ SortOrder, id }));
    const t0 = performance.now();
    for (let i = 0; i < SORT_ITERS; i++) {
      list.sort((a, b) => a.SortOrder.localeCompare(b.SortOrder, undefined, { numeric: true, sensitivity: 'base' }));
    }
    baseSamples.push((performance.now() - t0) / SORT_ITERS);

    const t1 = performance.now();
    for (let i = 0; i < SORT_ITERS; i++) {
      win.DialogInventory = list;
      controller.hook([], () => {
        list.sort((a, b) => a.SortOrder.localeCompare(b.SortOrder, undefined, { numeric: true, sensitivity: 'base' }));
      });
    }
    hookSamples.push((performance.now() - t1) / SORT_ITERS);
  }
  const statsResult = controller.getStats();
  controller.dispose();
  return {
    items: values.length,
    itersPerRound: SORT_ITERS,
    baseMsPerSort: stats(baseSamples),
    hookMsPerSort: stats(hookSamples),
    orderEqual,
    returnUndefined,
    fastSorts: statsResult.fastSorts,
    delegated: statsResult.delegated,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Presentation helpers used by the remaining benchmarks
// ─────────────────────────────────────────────────────────────────────────────
function buildSyntheticAssets() {
  const assets = [];
  const groups = [];
  const groupCount = 45;
  for (let g = 0; g < groupCount; g++) {
    const group = {
      Name: `Group${g}`,
      Family: 'Female3DCG',
      AllowNone: true,
      Asset: [],
      IsAppearance() {
        return true;
      },
    };
    groups.push(group);
    for (let i = 0; i < 66; i++) {
      const asset = {
        Name: `Asset_${g}_${i}`,
        Description: `Synthetic asset ${g}-${i}`,
        Group: group,
        DefaultColor: ['#ffffff'],
        Difficulty: 0,
        Prerequisite: undefined,
        DynamicGroupName: group.Name,
        DynamicPreviewImage() {
          return '';
        },
        AvailableLocations: ['Appearance'],
        Value: 0,
        BuyGroup: null,
      };
      group.Asset.push(asset);
      assets.push(asset);
    }
  }
  return { assets, groups };
}

function runAppearanceCacheBenchmark() {
  const { assets, groups } = buildSyntheticAssets();
  const owned = [];
  for (let i = 0; i < 420; i++) {
    const asset = assets[(i * 7) % assets.length];
    owned.push({ Group: asset.Group.Name, Name: asset.Name });
  }
  const char = { AssetFamily: 'Female3DCG', Inventory: owned };
  const win = {
    Asset: assets,
    CurrentModule: 'Character',
    CurrentScreen: 'Appearance',
    ChatSearchGetSpace: () => 'X',
    ServerPlayerIsInChatRoom: () => false,
  };
  // R135-faithful availability check cost: owned inventory search, then
  // available-location/space/value checks (Scripts/Inventory.js:244).
  const inventoryAvailable = (C, a) => {
    for (let i = 0; i < C.Inventory.length; i++) {
      const item = C.Inventory[i];
      if (item.Group === a.Group.Name && item.Name === a.Name) return true;
    }
    const locations = a.AvailableLocations || [];
    for (let i = 0; i < locations.length; i++) {
      if (win.CurrentScreen.startsWith(locations[i]) || win.ChatSearchGetSpace() === locations[i]) return true;
    }
    if (a.Value === 0) return true;
    return false;
  };
  const base = (C) => {
    const map = new Map();
    for (const a of win.Asset) {
      if (a.Group.Family === C.AssetFamily && a.Group.IsAppearance() && inventoryAvailable(C, a)) {
        let list = map.get(a.Group.Name);
        if (!list) {
          list = [];
          map.set(a.Group.Name, list);
        }
        list.push(a);
      }
    }
    return map;
  };
  const controller = createAppearanceMapCache({ win });
  const dump = (m) => JSON.stringify([...m.entries()].map(([k, v]) => [k, v.map((a) => a.Name)]));
  const expectedDump = dump(base(char));

  // First call: miss (base). Then 12 cycling states x passes of hits.
  const first = invokeHook(controller.hook, base, [char]);
  const equalOnMiss = dump(first) === expectedDump;
  const hitStart = performance.now();
  let equalOnHit = true;
  for (let pass = 0; pass < APPEARANCE_PASSES; pass++) {
    for (let state = 0; state < 12; state++) {
      const result = invokeHook(controller.hook, base, [char]);
      if (dump(result) !== expectedDump) equalOnHit = false;
    }
  }
  const hitElapsed = performance.now() - hitStart;
  const hits = APPEARANCE_PASSES * 12;
  const freshCopy = invokeHook(controller.hook, base, [char]) !== first;
  const statsResult = controller.getStats();

  // Base recompute cost for the same number of calls (fresh state ignored).
  const baseStart = performance.now();
  for (let i = 0; i < hits; i++) base(char);
  const baseElapsed = performance.now() - baseStart;

  controller.dispose();
  return {
    assets: assets.length,
    groups: groups.length,
    owned: owned.length,
    hits,
    firstCallMs: null,
    hitMsPerCall: hitElapsed / hits,
    baseMsPerCall: baseElapsed / hits,
    equalOnMiss,
    equalOnHit,
    freshCopy,
    stats: statsResult,
    limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
  };
}

function runWrapCacheBenchmark() {
  const vocabulary = ['hello', 'world', 'bondage', 'club', 'optimised', 'menu', 'render', 'text', 'wrap', 'cache', 'fast', 'test'];
  const texts = [];
  for (let i = 0; i < 600; i++) {
    let text = '';
    let seed = i + 1;
    for (let w = 0; w < 10; w++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      text += (w ? ' ' : '') + vocabulary[seed % vocabulary.length] + (seed % 97 === 0 ? ` #${i}` : '');
    }
    texts.push(text);
  }
  const withUnique = [];
  for (let i = 0; i < texts.length; i++) withUnique.push(`${texts[i]} u${i}`);
  let measureCalls = 0;
  const mainCanvas = {
    font: '12px Arial',
    measureText(value) {
      measureCalls += 1;
      return { width: String(value).length * 7 };
    },
  };
  // R135 fragmentText (Scripts/Drawing.js:899-931) shape: one measureText for
  // the whole text plus per-word and per-line measurements.
  const base = (text, maxWidth) => {
    const value = String(text);
    const words = value.split(' ');
    const lines = [];
    let line = '';
    if (mainCanvas.measureText(value).width < maxWidth) return [value];
    while (words.length > 0) {
      while (mainCanvas.measureText(words[0]).width >= maxWidth) {
        const temp = words[0];
        words[0] = temp.slice(0, -1);
        if (words.length > 1) words[1] = temp.slice(-1) + words[1];
        else words.push(temp.slice(-1));
      }
      if (mainCanvas.measureText(line + words[0]).width < maxWidth) {
        line += words.shift() + ' ';
      } else {
        lines.push(line);
        line = '';
      }
      if (words.length === 0) lines.push(line);
    }
    return lines;
  };
  const win = { MainCanvas: mainCanvas };
  const controller = createTextWrapController({ win, diagnostics: null });
  const passes = 4;

  measureCalls = 0;
  const baseStart = performance.now();
  for (let pass = 0; pass < passes; pass++) for (const text of texts) base(text, 140);
  const baseElapsed = performance.now() - baseStart;
  const baseMeasureCalls = measureCalls;
  const expectedResults = texts.map((text) => JSON.stringify(base(text, 140)));

  // Populate the cache (first pass = misses), then measure hit passes.
  let equal = true;
  measureCalls = 0;
  for (let i = 0; i < texts.length; i++) {
    const result = invokeHook(controller.hook, base, [texts[i], 140]);
    if (JSON.stringify(result) !== expectedResults[i]) equal = false;
  }
  measureCalls = 0;
  let hits = 0;
  const hitStart = performance.now();
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < texts.length; i++) {
      const result = invokeHook(controller.hook, base, [texts[i], 140]);
      if (JSON.stringify(result) !== expectedResults[i]) equal = false;
      hits += 1;
    }
  }
  const hitElapsed = performance.now() - hitStart;
  const hitMeasureCalls = measureCalls;
  // Insert unique texts to exercise eviction at the 2048 bound.
  for (const text of withUnique.slice(0, 1800)) invokeHook(controller.hook, base, [text, 140]);
  const statsResult = controller.getStats();
  controller.dispose();
  return {
    texts: texts.length,
    passes,
    baseMsTotal: baseElapsed,
    cachedMsTotal: hitElapsed,
    calls: hits,
    equal,
    baseMeasureCalls,
    hitMeasureCalls,
    limit: statsResult.cacheLimit,
    sizeAfter: statsResult.cacheSize,
    capacityLimit: BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES,
    cacheBytes: statsResult.cacheBytes,
  };
}

function runManagerBenchmark() {
  const manager = createCacheManager({ win: {} });
  const handles = [];
  let time = 0;
  for (const [id, category, priority] of [
    ['rendering-text.wrap', CACHE_CATEGORIES.TEXT, CACHE_PRIORITIES.HOT],
    ['rendering-text.wrapSize', CACHE_CATEGORIES.TEXT, CACHE_PRIORITIES.HOT],
    ['menu-cache.appearance', CACHE_CATEGORIES.APPEARANCE, CACHE_PRIORITIES.HOT],
    ['menu-cache.replaceAppearance', CACHE_CATEGORIES.APPEARANCE, CACHE_PRIORITIES.HOT],
    ['image-warm.images', CACHE_CATEGORIES.IMAGES, CACHE_PRIORITIES.SPECULATIVE],
  ]) {
    const state = { bytes: 0, entries: 0 };
    handles.push({
      state,
      handle: manager.register({
        id,
        category,
        priority,
        scope: 'session',
        getStats: () => ({ bytes: state.bytes, entries: state.entries, hits: 0, misses: 0 }),
        clear: () => {
          state.bytes = 0;
          state.entries = 0;
        },
      }),
    });
  }
  const iters = 50000;
  const handle = handles[0].handle;
  handle.report(100, 1);
  const t0 = performance.now();
  for (let i = 0; i < iters; i++) handle.report((i % 64) * 16, 1);
  const reportMs = (performance.now() - t0) / iters;
  const t1 = performance.now();
  const snapIters = 10000;
  let total = 0;
  for (let i = 0; i < snapIters; i++) total += manager.snapshot().totalBytes;
  const snapshotMs = (performance.now() - t1) / snapIters;
  const snap = manager.snapshot();
  void time;
  manager.dispose();
  return {
    reportMsPerOp: reportMs,
    snapshotMsPerOp: snapshotMs,
    providers: 5,
    lastTotalBytes: snap.totalBytes,
    budgetBytes: snap.budgetBytes,
    pressureEvents: snap.pressureEvents,
    evictions: snap.evictions,
    totalSunk: total,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Preview selection cost: v1.4 synchronous selection vs idle slicing
// ─────────────────────────────────────────────────────────────────────────────
function makePreviewWorld() {
  const group = {
    Name: 'Cloth',
    Family: 'Female3DCG',
    AllowNone: true,
    IsAppearance() {
      return true;
    },
    Asset: [],
  };
  const assets = [];
  for (let i = 0; i < 40; i++) {
    const asset = {
      Name: `Cloth${i}`,
      Group: group,
      DynamicGroupName: 'Cloth',
      DefaultColor: ['#ffffff'],
      Difficulty: 0,
      DynamicPreviewImage(C) {
        return i % 11 === 0 ? `_${C && C.Name}` : '';
      },
    };
    assets.push(asset);
    group.Asset.push(asset);
  }
  const win = {
    AssetGetPreviewPath(A) {
      return `Assets/${A.Group.Family}/${A.DynamicGroupName}/Preview`;
    },
    CharacterAppearanceItemIsHidden() {
      return false;
    },
  };
  const C = { Name: 'Player' };
  const items = assets.map((asset) => ({ Asset: asset, SortOrder: 'x', Worn: false }));
  return { win, C, items };
}

function runPreviewSelectionBenchmark() {
  const { win, C, items } = makePreviewWorld();
  const urls = selectPreviewUrls(win, C, items);
  if (urls.length !== BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD) {
    throw new Error(`selectPreviewUrls expected ${BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD} URLs, got ${urls.length}`);
  }
  // Warm up JIT.
  for (let i = 0; i < 500; i++) selectPreviewUrls(win, C, items);
  const samples = [];
  for (let r = 0; r < 5; r++) {
    const t0 = performance.now();
    for (let i = 0; i < WARM_SELECT_ITERS; i++) selectPreviewUrls(win, C, items);
    samples.push((performance.now() - t0) / WARM_SELECT_ITERS);
  }
  const selectStats = stats(samples);
  const perItem = selectStats.p50 / BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD;
  return {
    items: items.length,
    selected: urls.length,
    limit: BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD,
    itersPerRound: WARM_SELECT_ITERS,
    selectMsPerCall: selectStats,
    usPerItem: perItem * 1000,
    sampleUrls: urls.slice(0, 3),
    // v1.4 ran the equivalent of one full selectPreviewUrls inside every
    // DialogInventoryBuild on Character/Appearance; the v1.5 budget splits the
    // same work into WARMUP_SELECT_BATCH_ITEMS-item idle slices.
    fullSelectionUs: selectStats.p50 * 1000,
    perItemSliceUsApprox: perItem * 1000 * BCO_LIMITS.WARMUP_SELECT_BATCH_ITEMS,
    budgetMs: BCO_LIMITS.WARMUP_TASK_BUDGET_MS,
    batchItems: BCO_LIMITS.WARMUP_SELECT_BATCH_ITEMS,
  };
}

// Virtual-clock smoke of the v1.5 image-warm controller: incremental selection
// slices, one URL per idle slice, event-driven loaded() settle, interaction
// pause and quiet resume. Entirely synthetic (no game/browser).
async function runImageWarmVirtualSmoke() {
  try {
    const { win, C, items } = makePreviewWorld();
    let nowMs = 1000;
    const listeners = new Map();
    const idleTimers = new Map();
    const timeouts = new Map();
    let nextId = 1;
    const cache = new Map();
    const pendingLoads = new Map();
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
      loaded() {
        return new Promise((resolve, reject) => {
          pendingLoads.set(url, { resolve, reject });
        });
      },
    });
    const completeLoad = (url) => {
      const entry = cache.get(url);
      if (!entry || entry.state !== 'loading') return false;
      entry.data = { width: 225, height: 275 };
      entry.state = 'loaded';
      const pending = pendingLoads.get(url);
      if (pending) {
        pendingLoads.delete(url);
        pending.resolve(entry);
      }
      return true;
    };
    const fakeWin = {
      ...win,
      CurrentModule: 'Character',
      CurrentScreen: 'Appearance',
      DialogInventory: items,
      ScreenIsLoading: false,
      document: { hidden: false, visibilityState: 'visible' },
      performance: { now: () => nowMs },
      DrawImageCache: {
        cache,
        has(url) {
          return cache.has(url);
        },
        get(url) {
          let entry = cache.get(url);
          if (!entry) {
            entry = makeEntry(url);
            cache.set(url, entry);
          }
          return entry;
        },
      },
      DrawGetImage(url) {
        const entry = fakeWin.DrawImageCache.get(url);
        return entry && entry.isLoaded() ? entry.data : undefined;
      },
      requestIdleCallback(cb) {
        const id = nextId++;
        idleTimers.set(id, cb);
        return id;
      },
      cancelIdleCallback(id) {
        idleTimers.delete(id);
      },
      setTimeout(cb, delay) {
        const id = nextId++;
        timeouts.set(id, { cb, delay: Number(delay) || 0 });
        return id;
      },
      clearTimeout(id) {
        timeouts.delete(id);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        const set = listeners.get(type);
        if (set) set.delete(fn);
      },
    };
    const controller = createImageWarmController({
      win: fakeWin,
      cacheManager: null,
      now: () => nowMs,
    });
    if (!controller || typeof controller.requestSelection !== 'function') {
      return { supported: false, reason: 'controller has no requestSelection API' };
    }
    const accepted = controller.requestSelection({ C, items, focusGroup: 'Cloth' });
    let steps = 0;
    let idleCalls = 0;
    let timeoutCalls = 0;
    let interactionInjected = false;
    const flushMicrotasks = async () => {
      for (let i = 0; i < 4; i++) await Promise.resolve();
    };
    while ((idleTimers.size > 0 || timeouts.size > 0 || pendingLoads.size > 0) && steps < 500) {
      // Complete one in-flight image before advancing otherwise.
      if (pendingLoads.size > 0) {
        const url = pendingLoads.keys().next().value;
        completeLoad(url);
        await flushMicrotasks();
        continue;
      }
      if (idleTimers.size > 0) {
        const [id, cb] = idleTimers.entries().next().value;
        idleTimers.delete(id);
        idleCalls += 1;
        cb({ didTimeout: false, timeRemaining: () => 12 });
        steps += 1;
        // Inject one interaction event right after the selection slice to
        // exercise the quiet pause while a further idle step is pending.
        if (!interactionInjected && idleCalls === 4) {
          interactionInjected = true;
          for (const fn of listeners.get('pointerdown') || []) fn();
        }
        continue;
      }
      const [id, entry] = timeouts.entries().next().value;
      timeouts.delete(id);
      if (entry.delay >= 5000) {
        // Long await guard timer: the image completed first in this simulation.
        continue;
      }
      timeoutCalls += 1;
      nowMs += entry.delay;
      entry.cb();
      steps += 1;
    }
    const statsResult = controller.getStats();
    controller.dispose();
    return {
      supported: true,
      accepted,
      steps,
      idleCalls,
      timeoutCalls,
      stats: statsResult,
    };
  } catch (error) {
    return { supported: false, error: String((error && error.message) || error) };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Report
// ─────────────────────────────────────────────────────────────────────────────
function buildReport(results) {
  const env = {
    date: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    cpu: os.cpus().length,
  };
  const lines = [];
  lines.push('# BCO v1.5 synthetic results (Node.js only)');
  lines.push('');
  lines.push('**Scope warning:** These numbers come from **Node.js microbenchmarks on synthetic R135-shaped data**. There is no browser, no JSDOM, no layout engine, no network and no live Bondage Club runtime. Timings depend on the machine, JIT and GC; compare only within the same run. They do not prove live gameplay latency, FPS or memory use.');
  lines.push('');
  lines.push(`- Date: ${env.date}`);
  lines.push(`- Node.js: ${env.node}; platform: ${env.platform}; logical CPUs: ${env.cpu}`);
  lines.push(`- Script: \`node scripts/benchmark-v15.mjs\` (${results.env.helperIters} helper iterations, ${results.env.sortIters} sort iterations, ${results.env.warmSelectIters} preview-selection iterations)`);
  lines.push('- This report is separate from `benchmarks/v1.5-live-results.md` (headless Chrome on the real R135 page with a synthetic player, not logged in) and from real user gameplay.');
  lines.push('');
  lines.push('## 1. InventoryReplaceAppearance helper fast path (equip path validation cost)');
  lines.push('');
  lines.push('The R135 `InventoryAllow` -> `InventoryDisallow` path calls `InventoryReplaceAppearance` for the shared `"InventoryAllow"` helper on every item check (grid status scan and equip click). v1.4 validated the stored snapshot with two reference passes and two normalization passes; v1.5 checks the same conditions in one combined pass. The v1.4 column re-implements the verified v1.4.0 validation logic; the v1.5 column runs the actual v1.5 controller hook (including hook dispatch). Both are measured on the same 40-item helper snapshot.');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('| --- | ---: |');
  lines.push(`| Input items / helper appearance items | ${results.helper.items} / ${results.helper.helperItems} |`);
  lines.push(`| v1.4-equivalent validation, µs/call (p50, p95, n=${results.helper.v14MsPerCall.n}) | ${us(results.helper.v14MsPerCall.p50)} / ${us(results.helper.v14MsPerCall.p95)} |`);
  lines.push(`| v1.5 controller hook, µs/call (p50, p95, n=${results.helper.v15MsPerCall.n}) | ${us(results.helper.v15MsPerCall.p50)} / ${us(results.helper.v15MsPerCall.p95)} |`);
  lines.push(`| Relative change in validation cost | ${results.helper.v14MsPerCall.p50 > 0 ? (results.helper.v15MsPerCall.p50 / results.helper.v14MsPerCall.p50).toFixed(2) + 'x' : 'n/a'} |`);
  lines.push(`| Base calls in v1.5 steady state (expected 1: first miss only) | ${results.helper.v15BaseCalls} |`);
  lines.push(`| v1.5 fast-path hits | ${results.helper.v15FastPathHits} |`);
  lines.push(`| Helper appearance unchanged and equal to base output | ${results.helper.outputEqual ? 'yes' : 'NO'} |`);
  lines.push('');
  lines.push('Note: this isolates validation cost. It is not a measurement of total equip time; see `benchmarks/v1.5-live-results.md` for headless R135 step timings. A single fast-path call is a few microseconds; the important equip-path change is that the synchronous warm-up selection and background image loading no longer run during the click, which the live harness measures.');
  lines.push('');
  lines.push('## 2. DialogInventorySort: reused collator vs per-comparison localeCompare');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('| --- | ---: |');
  lines.push(`| Sort items | ${results.sort.items} |`);
  lines.push(`| Base localeCompare sort, ms/sort (p50, p95) | ${round(results.sort.baseMsPerSort.p50)} / ${round(results.sort.baseMsPerSort.p95)} |`);
  lines.push(`| v1.5 reused-collator hook sort, ms/sort (p50, p95) | ${round(results.sort.hookMsPerSort.p50)} / ${round(results.sort.hookMsPerSort.p95)} |`);
  lines.push(`| Same order as base | ${results.sort.orderEqual ? 'yes' : 'NO'} |`);
  lines.push(`| Returns undefined like R135 | ${results.sort.returnUndefined ? 'yes' : 'NO'} |`);
  lines.push(`| Fast sorts / delegated calls | ${results.sort.fastSorts} / ${results.sort.delegated} |`);
  lines.push('');
  lines.push('## 3. Appearance map cache (v1.5, 16-entry limit)');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('| --- | ---: |');
  lines.push(`| Synthetic assets / groups / owned items | ${results.appearance.assets} / ${results.appearance.groups} / ${results.appearance.owned} |`);
  lines.push(`| Cached hit, ms/call | ${round(results.appearance.hitMsPerCall, 4)} |`);
  lines.push(`| Base recompute, ms/call | ${round(results.appearance.baseMsPerCall, 4)} |`);
  lines.push(`| Hits measured | ${results.appearance.hits} |`);
  lines.push(`| Cached output equals base on miss / on hits | ${results.appearance.equalOnMiss ? 'yes' : 'NO'} / ${results.appearance.equalOnHit ? 'yes' : 'NO'} |`);
  lines.push(`| Hits return a fresh Map | ${results.appearance.freshCopy ? 'yes' : 'NO'} |`);
  lines.push(`| Controller limit / stored entries / estimated bytes | ${results.appearance.limit} / ${results.appearance.stats.size} / ${results.appearance.stats.estimatedBytes} |`);
  lines.push(`| Controller hits / misses | ${results.appearance.stats.hits} / ${results.appearance.stats.misses} |`);
  lines.push('');
  lines.push('## 4. fragmentText wrap cache (2,048-entry limit, R135-shaped measureText cost)');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('| --- | ---: |');
  lines.push(`| Unique texts / passes | ${results.wrap.texts} / ${results.wrap.passes} |`);
  lines.push(`| Base total ms / cached hook hit-pass total ms (one timed run each) | ${round(results.wrap.baseMsTotal)} / ${round(results.wrap.cachedMsTotal)} |`);
  lines.push(`| measureText calls: base ${results.wrap.passes} passes / cached hit passes | ${results.wrap.baseMeasureCalls} / ${results.wrap.hitMeasureCalls} |`);
  lines.push(`| Cached hit calls | ${results.wrap.calls} |`);
  lines.push(`| Result arrays equal to base | ${results.wrap.equal ? 'yes' : 'NO'} |`);
  lines.push(`| Limit / entries after extra inserts / estimated bytes | ${results.wrap.limit} / ${results.wrap.sizeAfter} / ${results.wrap.cacheBytes} |`);
  lines.push('');
  lines.push('## 5. Central cache manager overhead (5 providers)');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('| --- | ---: |');
  lines.push(`| report(bytes), µs/op | ${us(results.manager.reportMsPerOp)} |`);
  lines.push(`| snapshot(), µs/op | ${us(results.manager.snapshotMsPerOp)} |`);
  lines.push(`| Total bytes / budget bytes | ${results.manager.lastTotalBytes} / ${results.manager.budgetBytes} |`);
  lines.push(`| Pressure events / evictions | ${results.manager.pressureEvents} / ${results.manager.evictions} |`);
  lines.push('');
  lines.push('## 6. Preview URL selection cost (work v1.4 ran synchronously in every DialogInventoryBuild)');
  lines.push('');
  lines.push('`selectPreviewUrls` is the v1.4 synchronous selection over the first 27 `DialogInventory` items. v1.5 keeps the same selection rules but runs them in idle slices of `WARMUP_SELECT_BATCH_ITEMS` items and never inside the synchronous `DialogInventoryBuild` return path.');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('| --- | ---: |');
  lines.push(`| Inventory items / selected URLs (cap) | ${results.preview.items} / ${results.preview.selected} (${results.preview.limit}) |`);
  lines.push(`| Full synchronous selection, µs/call (p50, p95, n=${results.preview.selectMsPerCall.n}) | ${us(results.preview.selectMsPerCall.p50)} / ${us(results.preview.selectMsPerCall.p95)} |`);
  lines.push(`| Per candidate item, µs | ${round(results.preview.usPerItem, 3)} |`);
  lines.push(`| Estimated one 8-item selection slice, µs | ${round(results.preview.perItemSliceUsApprox, 3)} |`);
  lines.push(`| Warm-up task budget target | ${results.preview.budgetMs} ms |`);
  lines.push('');
  lines.push(`- Virtual-clock image-warm smoke: ${results.imageWarm.supported ? `requestSelection accepted=${results.imageWarm.accepted}; ${results.imageWarm.steps} loop steps (${results.imageWarm.idleCalls} idle callbacks, ${results.imageWarm.timeoutCalls} timers); stats pending=${results.imageWarm.stats.pending} selectionPending=${results.imageWarm.stats.selectionPending} warmed=${results.imageWarm.stats.warmed} loaded=${results.imageWarm.stats.loaded} taskSlices=${results.imageWarm.stats.taskSlices} deferredInteraction=${results.imageWarm.stats.deferredInteraction} maxTaskMs=${round(results.imageWarm.stats.maxTaskMs, 3)}` : `not available in this build (${results.imageWarm.reason || results.imageWarm.error || 'unknown'})`}.`);
  lines.push('');
  lines.push('## Limits');
  lines.push('');
  lines.push('- Node.js and synthetic data only: no browser engine, layout, canvas measurement, image decode, network, DOM or game loop.');
  lines.push('- The helper fast-path comparison isolates validation checks on a synthetic snapshot; it does not include `CharacterLoadEffect`, `PoseRefresh`, `CharacterRefresh` or any game drawing work.');
  lines.push('- v1.4 numbers in section 1 are a re-implementation of the verified v1.4.0 validation logic, not the old bundle running; they are a like-for-like check of the changed code, not a live regression measurement.');
  lines.push('- The preview-selection cost is the work removed from the synchronous path, not a claim that the total idle warm-up becomes free: idle slices still spend the same per-item work, spread over time and deferred during interaction.');
  lines.push('- Warm-up scheduling, interaction pause and live equip timings are measured in `benchmarks/v1.5-live-results.md` (headless Chrome on live R135 with a synthetic player, not logged in) and in the integration tests; real logged-in gameplay and real addon installs are not measured.');
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const results = {
    env: { helperIters: HELPER_ITERS, sortIters: SORT_ITERS, warmSelectIters: WARM_SELECT_ITERS },
    helper: null,
    sort: null,
    appearance: null,
    wrap: null,
    manager: null,
    preview: null,
    imageWarm: null,
  };
  results.helper = runHelperFastPathBenchmark();
  results.sort = runSortBenchmark();
  results.appearance = runAppearanceCacheBenchmark();
  results.wrap = runWrapCacheBenchmark();
  results.manager = runManagerBenchmark();
  results.preview = runPreviewSelectionBenchmark();
  results.imageWarm = await runImageWarmVirtualSmoke();

  const markdown = buildReport(results);
  fs.mkdirSync(path.dirname(RESULTS_PATH), { recursive: true });
  fs.writeFileSync(RESULTS_PATH, markdown);
  console.log(markdown);
  console.log(`Wrote ${path.relative(ROOT, RESULTS_PATH).replace(/\\/g, '/')}`);
}

main().catch((error) => {
  console.error('benchmark-v15 failed:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
