#!/usr/bin/env node
/**
 * BCO v1.3 synthetic menu benchmark.
 *
 * Measures the actual v1.3 menu-cache and menu-preload module code against
 * v1.2-equivalent base behaviour on deterministic, synthetic R135-shaped
 * workloads in Node.js. No JSDOM, no browser, no live network and no live
 * Bondage Club runtime is used here.
 *
 * Output: benchmarks/v1.3-synthetic-results.md
 *
 * Usage:
 *   node scripts/benchmark-v13.mjs
 * Environment:
 *   BCO_V13_REPS=25           repetitions for appearance-map / sort / hook-overhead timings
 *   BCO_V13_BUILD_REPS=15     repetitions for the 268-call helper rebuild workload
 *   BCO_V13_OVERHEAD_ITERS=200000
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { createMenuCacheModule } from '../src/optimisations/menus/index.js';
import {
  MENU_PREFETCH_TARGETS,
  createMenuPreloadModule,
} from '../src/optimisations/preload/index.js';
import { BCO_LIMITS } from '../src/shared/constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RESULTS_PATH = path.join(ROOT, 'benchmarks', 'v1.3-synthetic-results.md');

const REPS = Math.max(5, Number.parseInt(process.env.BCO_V13_REPS || '25', 10) || 25);
const BUILD_REPS = Math.max(3, Number.parseInt(process.env.BCO_V13_BUILD_REPS || '15', 10) || 15);
const OVERHEAD_ITERS = Math.max(1000, Number.parseInt(process.env.BCO_V13_OVERHEAD_ITERS || '200000', 10) || 200000);

/** @param {number[]} values */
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

/** Fake BCO module context for direct module-factory benchmarks. */
function createCtx(win) {
  const hooks = {};
  const errors = [];
  const dispose = [];
  const diagnostics = {
    info() {},
    warn() {},
    event() {},
    note() {},
    counter() {},
    error(message, error) {
      errors.push({ message, error });
    },
  };
  const ctx = {
    win,
    api: {},
    hook(target, priority, callback) {
      hooks[target] = { priority, callback };
      return true;
    },
    onDispose(fn) {
      dispose.push(fn);
    },
    diagnostics,
    now: () => Date.now(),
  };
  return { ctx, hooks, errors, dispose };
}

function invokeHook(callback, baseFn, args = [], thisArg = undefined) {
  const next = (nextArgs) => baseFn.apply(thisArg, nextArgs);
  return callback.call(thisArg, args, next);
}

function createMenuCache(win) {
  const env = createCtx(win);
  const module = createMenuCacheModule();
  module.init(env.ctx);
  return { module, env };
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Menu text preloading (virtual idle clock + synthetic per-file latency model)
// ─────────────────────────────────────────────────────────────────────────────
const PREFETCH_LATENCY_MODEL_MS = {
  'Screens/Character/Appearance/Text_Appearance.csv': 438,
  'Screens/Character/Wardrobe/Text_Wardrobe.csv': 735,
  'Screens/Character/InformationSheet/Text_InformationSheet.csv': 678,
  'Screens/Character/Preference/Text_Preference.csv': 154,
  'Assets/LayerNames.csv': 500,
  'Assets/ColorGroups.csv': 455,
  'Screens/Character/FriendList/Text_FriendList.csv': 107,
  'Screens/Character/Title/Text_Title.csv': 105,
  'Screens/Character/OnlineProfile/Text_OnlineProfile.csv': 107,
  'Screens/Character/BackgroundSelection/Text_BackgroundSelection.csv': 104,
  'Screens/Character/Relog/Text_Relog.csv': 111,
};

function targetPath(target) {
  return target.file ?? `Screens/${target.module}/${target.screen}/Text_${target.screen}.csv`;
}

async function runPreloadModel({ idleIntervalMs = 16, clickTimeMs = 3000 } = {}) {
  let now = 0;
  let nextId = 1;
  const idleQueue = [];
  const timers = [];
  const fetchCalls = [];

  const win = {
    CurrentModule: 'Character',
    CurrentScreen: 'Login',
    ScreenIsLoading: false,
    setTimeout(fn, delay) {
      const id = nextId++;
      timers.push({ id, fn, at: now + delay, cancelled: false });
      return id;
    },
    clearTimeout(id) {
      const timer = timers.find((entry) => entry.id === id);
      if (timer) timer.cancelled = true;
    },
    requestIdleCallback(callback, options) {
      const id = nextId++;
      idleQueue.push({ id, callback, options, at: now + idleIntervalMs });
      return id;
    },
    cancelIdleCallback(id) {
      const index = idleQueue.findIndex((entry) => entry.id === id);
      if (index >= 0) idleQueue.splice(index, 1);
    },
    TextPrefetch(module, screen) {
      recordFetch(`Screens/${module}/${screen}/Text_${screen}.csv`);
      return {};
    },
    TextPrefetchFile(file) {
      recordFetch(String(file));
      return {};
    },
  };

  function recordFetch(filePath) {
    const latency = PREFETCH_LATENCY_MODEL_MS[filePath];
    if (latency === undefined) throw new Error(`Unexpected prefetch path: ${filePath}`);
    fetchCalls.push({
      path: filePath,
      start: now,
      latency,
      complete: now + latency,
    });
  }

  let resolveGameReady;
  win.GameReadyState = {
    load: new Promise((resolve) => {
      resolveGameReady = resolve;
    }),
  };

  const { module, env } = (() => {
    const created = createMenuPreloadModule();
    const ctxEnv = createCtx(win);
    created.init(ctxEnv.ctx);
    return { module: created, env: ctxEnv };
  })();

  resolveGameReady();
  await Promise.resolve();
  await Promise.resolve();

  let guard = 0;
  while (idleQueue.length > 0 || timers.some((timer) => !timer.cancelled && timer.at <= now)) {
    if (++guard > 1000) throw new Error('preload model did not settle');
    const dueTimers = timers.filter((timer) => !timer.cancelled && timer.at <= now);
    if (idleQueue.length > 0) {
      idleQueue.sort((a, b) => a.at - b.at || a.id - b.id);
      const nextIdle = idleQueue[0];
      const nextTimer = dueTimers.sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!nextTimer || nextIdle.at <= nextTimer.at) {
        idleQueue.shift();
        now = nextIdle.at;
        nextIdle.callback({ didTimeout: false, timeRemaining: () => 50 });
        continue;
      }
      timers.splice(timers.indexOf(nextTimer), 1);
      now = nextTimer.at;
      nextTimer.fn();
      continue;
    }
    const nextTimer = dueTimers.sort((a, b) => a.at - b.at || a.id - b.id)[0];
    timers.splice(timers.indexOf(nextTimer), 1);
    now = nextTimer.at;
    nextTimer.fn();
  }

  const expectedPaths = MENU_PREFETCH_TARGETS.map(targetPath);
  const actualPaths = fetchCalls.map((call) => call.path);
  const orderMatches =
    actualPaths.length === expectedPaths.length && actualPaths.every((value, index) => value === expectedPaths[index]);
  const statsSnapshot = module.getStats();
  module.dispose();
  if (env.errors.length) throw new Error(`Preload module reported errors: ${JSON.stringify(env.errors)}`);
  if (!orderMatches) throw new Error('Preload order did not match MENU_PREFETCH_TARGETS');
  if (statsSnapshot.prefetched !== expectedPaths.length || statsSnapshot.errors !== 0) {
    throw new Error(`Unexpected preload stats: ${JSON.stringify(statsSnapshot)}`);
  }

  const rows = fetchCalls.map((call) => ({
    path: call.path,
    baselineWaitMs: call.latency,
    prefetchStartMs: call.start,
    prefetchCompleteMs: call.complete,
    v13WaitAtClickMs: Math.max(0, call.complete - clickTimeMs),
  }));
  return {
    rows,
    stats: statsSnapshot,
    totalBaselineWaitMs: rows.reduce((sum, row) => sum + row.baselineWaitMs, 0),
    totalV13WaitMs: rows.reduce((sum, row) => sum + row.v13WaitAtClickMs, 0),
    lastCompleteMs: Math.max(...fetchCalls.map((call) => call.complete)),
    clickTimeMs,
    idleIntervalMs,
    expectedPathCount: expectedPaths.length,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. AssetGetAllAppearanceForCharacter cache
// ─────────────────────────────────────────────────────────────────────────────
const APPEARANCE_GROUP_NAMES = [
  'Hair', 'Cloth', 'ClothLower', 'ClothOuter', 'ItemArms', 'ItemFeet', 'ItemLegs', 'ItemHands',
  'ItemTorso', 'ItemNeck', 'HairFront', 'HairBack', 'Socks', 'Shoes', 'Gloves', 'Mask', 'Hat',
  'Eyes', 'Ears', 'Tail', 'Bracelet', 'Anklet', 'Belt', 'Bra', 'Panty', 'Garters', 'Corset',
  'Apron', 'Jewelry', 'ItemMisc', 'ItemHead', 'ItemHood', 'ItemMouth', 'ItemMouth2', 'ItemMouth3',
  'ItemVulva', 'ItemVulvaPiercings', 'ItemNipples', 'ItemNipplesPiercings', 'ItemPelvis',
  'BodyUpper', 'BodyLower', 'BodyFull', 'Pussy', 'Penis',
];

function createAppearanceWorld() {
  const assets = [];
  const groups = [];
  let index = 0;
  for (const name of APPEARANCE_GROUP_NAMES) {
    groups.push({
      Name: name,
      Family: 'Female3DCG',
      AllowNone: true,
      Asset: [],
      IsAppearance() {
        return true;
      },
    });
  }
  const assetMap = new Map();
  while (assets.length < 3000) {
    for (const group of groups) {
      if (assets.length >= 3000) break;
      const i = index++;
      const asset = {
        Name: `Asset${i}`,
        Description: `Asset${i}`,
        Group: group,
        Gender: i % 7 === 0 ? 'F' : i % 11 === 0 ? 'M' : undefined,
        AvailableLocations: i % 13 === 0 ? ['ChatRoom'] : ['Appearance'],
        Value: i % 5 === 0 ? 5 : 0,
        BuyGroup: null,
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
  const char = { AssetFamily: 'Female3DCG', Inventory: inventory };
  const win = {
    Asset: assets,
    AssetGroup: groups,
    CurrentModule: 'Character',
    CurrentScreen: 'Appearance',
    ChatRoomData: { Space: 'X' },
    ChatSearchSpace: undefined,
    ChatSearchGetSpace() {
      return win.ChatRoomData?.Space ?? win.ChatSearchSpace ?? 'X';
    },
    ServerPlayerIsInChatRoom() {
      return win.CurrentModule === 'Online' && win.CurrentScreen === 'ChatRoom';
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
      if (
        asset.AvailableLocations.some(
          (loc) => win.CurrentScreen.startsWith(loc) || win.ChatSearchGetSpace() === loc,
        )
      ) {
        return true;
      }
      if (asset.Value === 0) return true;
      return false;
    },
  };
  return { win, char };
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

function runAppearanceBenchmark() {
  const { win, char } = createAppearanceWorld();
  const { module, env, hooks } = (() => {
    const created = createMenuCache(win);
    return { module: created.module, env: created.env, hooks: created.env.hooks };
  })();
  const cachedHook = hooks.AssetGetAllAppearanceForCharacter.callback;
  const baseWithWin = (charArg) => baseAppearanceMap(win, charArg);

  // Warm up both variants and verify equal output.
  const baselineWarmup = baseAppearanceMap(win, char);
  const firstCached = invokeHook(cachedHook, baseWithWin, [char]);
  if (JSON.stringify(appearanceNames(baselineWarmup)) !== JSON.stringify(appearanceNames(firstCached))) {
    throw new Error('Appearance map cache output differs from base output');
  }
  const baseResult = baseAppearanceMap(win, char);
  const hitResult = invokeHook(cachedHook, baseWithWin, [char]);
  if (JSON.stringify(appearanceNames(baseResult)) !== JSON.stringify(appearanceNames(hitResult))) {
    throw new Error('Appearance map cache hit output differs from base output');
  }

  const baselineTimes = [];
  for (let i = 0; i < REPS; i++) {
    const start = performance.now();
    baseAppearanceMap(win, char);
    baselineTimes.push(performance.now() - start);
  }

  const hitTimes = [];
  for (let i = 0; i < REPS; i++) {
    const start = performance.now();
    invokeHook(cachedHook, baseWithWin, [char]);
    hitTimes.push(performance.now() - start);
  }

  // Miss cost: use a distinct chat-space value for every call so every call misses.
  // (The base result is unchanged because the player is not in a chat room.)
  const missTimes = [];
  for (let i = 0; i < REPS; i++) {
    win.ChatRoomData.Space = `MissSpace${i}`;
    const start = performance.now();
    invokeHook(cachedHook, baseWithWin, [char]);
    missTimes.push(performance.now() - start);
  }
  win.ChatRoomData.Space = 'X';

  const statsSnapshot = module.getStats();
  const sizeAfter = statsSnapshot.appearance.size;
  if (sizeAfter > BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES) {
    throw new Error('Appearance map cache exceeded its bound');
  }
  if (env.errors.length) throw new Error(`menu-cache errors: ${JSON.stringify(env.errors)}`);
  module.dispose();
  return {
    assetCount: win.Asset.length,
    groupCount: win.AssetGroup.length,
    inventoryCount: char.Inventory.length,
    baseline: stats(baselineTimes),
    hit: stats(hitTimes),
    miss: stats(missTimes),
    cache: {
      sizeAfter,
      limit: BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES,
      hits: statsSnapshot.appearance.hits,
      misses: statsSnapshot.appearance.misses,
      evictions: statsSnapshot.appearance.evictions,
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. DialogInventorySort
// ─────────────────────────────────────────────────────────────────────────────
function deterministicRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function shuffledIndices(length, random) {
  const indices = Array.from({ length }, (_, i) => i);
  for (let i = length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const tmp = indices[i];
    indices[i] = indices[j];
    indices[j] = tmp;
  }
  return indices;
}

function runSortBenchmark() {
  const names = [];
  for (let i = 1; i <= 120; i++) names.push(`Cloth${i}`);
  names.push(
    'cloth', 'ClothIE', 'ClothIe', 'Cloth02', 'Cloth10x', 'ClothA', 'ClothB', 'Éclair1', 'Éclair2',
    'eclair10', 'Éclair10', 'Cloth-1', 'Cloth 2', 'Cloth 10',
  );
  while (names.length < 134) names.push(`Extra${names.length}`);
  const items = names.map((name, index) => ({
    Asset: { Name: name },
    Description: name,
    SortOrder: `6${name}`,
    index,
  }));
  const win = { DialogInventory: [] };
  const { module, env, hooks } = (() => {
    const created = createMenuCache(win);
    return { module: created.module, env: created.env, hooks: created.env.hooks };
  })();
  const sortHook = hooks.DialogInventorySort.callback;
  const baseSort = function baseDialogInventorySort() {
    win.DialogInventory.sort((a, b) =>
      a.SortOrder.localeCompare(b.SortOrder, undefined, { numeric: true, sensitivity: 'base' }),
    );
  };

  const random = deterministicRandom(0x5eed1234);
  const orders = [];
  for (let i = 0; i < REPS + 5; i++) orders.push(shuffledIndices(items.length, random));

  // Warm up both variants + compare ordering.
  const warmOrder = orders[0].map((index) => items[index]);
  win.DialogInventory = warmOrder.slice();
  baseSort();
  const baselineOrder = win.DialogInventory.map((item) => item.Asset.Name);
  const warmOrderB = orders[0].map((index) => items[index]);
  win.DialogInventory = warmOrderB.slice();
  invokeHook(sortHook, baseSort, []);
  const cachedOrder = win.DialogInventory.map((item) => item.Asset.Name);
  if (JSON.stringify(baselineOrder) !== JSON.stringify(cachedOrder)) {
    throw new Error('DialogInventorySort collator order differs from base localeCompare order');
  }

  const baselineTimes = [];
  const cachedTimes = [];
  for (let i = 0; i < REPS; i++) {
    const order = orders[5 + i];
    win.DialogInventory = order.map((index) => items[index]);
    const start = performance.now();
    baseSort();
    baselineTimes.push(performance.now() - start);
    win.DialogInventory = order.map((index) => items[index]);
    const startCached = performance.now();
    invokeHook(sortHook, baseSort, []);
    cachedTimes.push(performance.now() - startCached);
    if (win.DialogInventory.length !== items.length) throw new Error('DialogInventorySort changed the item count');
  }
  const statsSnapshot = module.getStats();
  if (env.errors.length) throw new Error(`menu-cache errors: ${JSON.stringify(env.errors)}`);
  module.dispose();
  return {
    itemCount: items.length,
    baseline: stats(baselineTimes),
    cached: stats(cachedTimes),
    fastSorts: statsSnapshot.inventorySort.fastSorts,
    delegated: statsSnapshot.inventorySort.delegated,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. InventoryReplaceAppearance helper rebuild ×268
// ─────────────────────────────────────────────────────────────────────────────
function createReplaceWorld() {
  const groups = [];
  const assets = [];
  for (let i = 0; i < 30; i++) {
    const name = i < 8 ? `Mandatory${i}` : `Group${i}`;
    groups.push({
      Name: name,
      Family: 'Female3DCG',
      AllowNone: !name.startsWith('Mandatory'),
      Asset: [],
      IsAppearance() {
        return true;
      },
    });
  }
  for (let i = 0; i < 400; i++) {
    const group = groups[i % groups.length];
    const asset = {
      Name: `A${i}`,
      Description: `A${i}`,
      Group: group,
      Gender: i % 9 === 0 ? 'F' : undefined,
      AvailableLocations: ['Appearance'],
      Value: 0,
      DefaultColor: ['#ffffff'],
      Difficulty: 0,
    };
    group.Asset.push(asset);
    assets.push(asset);
  }
  const win = {
    Asset: assets,
    AssetGroup: groups,
    CurrentModule: 'Character',
    CurrentScreen: 'Appearance',
    ChatRoomData: { Space: 'X' },
    ChatSearchGetSpace() {
      return 'X';
    },
    ServerPlayerIsInChatRoom() {
      return false;
    },
    ChatSelectGendersAllowed() {
      return true;
    },
    CharacterAppearanceGenderAllowed() {
      return true;
    },
    InventoryAvailable() {
      return true;
    },
    InventoryIsPermissionBlocked() {
      return false;
    },
  };
  return { win, groups, assets };
}

function makeBaseReplace(win) {
  return function baseInventoryReplaceAppearance(C, items, options = undefined) {
    const { neverFallback = false } = options ?? {};
    const mandatoryItems = [];
    const newGroups = new Set(items.map((item) => item.Asset.Group.Name));
    for (const group of win.AssetGroup) {
      if (group.AllowNone || newGroups.has(group.Name)) continue;
      let fallbackCandidate = !neverFallback ? C.Appearance.find((i) => i.Asset.Group.Name === group.Name) : undefined;
      if (!fallbackCandidate) {
        const asset = group.Asset.find(
          (a) =>
            win.CharacterAppearanceGenderAllowed(a) &&
            win.InventoryAvailable(C, a.Name, a.Group.Name) &&
            !win.InventoryIsPermissionBlocked(C, a.Name, a.Group.Name),
        );
        fallbackCandidate = {
          Asset: asset ?? group.Asset[0],
          Property: {},
          Color: ['#ffffff'],
          Difficulty: 0,
        };
      }
      mandatoryItems.push(fallbackCandidate);
    }
    C._Appearance = [];
    const merged = [...mandatoryItems, ...items];
    const deduplicated = new Map();
    for (const item of merged) {
      if (item && typeof item === 'object' && !Array.isArray(item)) deduplicated.set(item.Asset?.Group, item);
    }
    const validated = [];
    for (const item of deduplicated.values()) {
      if (!win.Asset.includes(item.Asset)) continue;
      if (!item.Property || typeof item.Property !== 'object' || Array.isArray(item.Property)) item.Property = {};
      if (!Array.isArray(item.Color)) item.Color = ['#ffffff'];
      if (typeof item.Difficulty !== 'number' || !Number.isFinite(item.Difficulty)) item.Difficulty = 0;
      if (!(item.Craft === undefined || (item.Craft && typeof item.Craft === 'object' && !Array.isArray(item.Craft)))) {
        delete item.Craft;
      }
      validated.push(item);
    }
    if (!validated.length) return undefined;
    const removeGroups = new Set(validated.map((item) => item.Asset.Group.Name));
    C._Appearance = C.Appearance.filter((item) => !removeGroups.has(item.Asset.Group.Name));
    C._Appearance.push(...validated);
    return undefined;
  };
}

function makeHelperCharacter() {
  return {
    CharacterID: 'InventoryAllow',
    AssetFamily: 'Female3DCG',
    Type: 'simple',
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
}

function runReplaceBenchmark() {
  const { win } = createReplaceWorld();
  const baseReplace = makeBaseReplace(win);

  // 28 items across 20 non-mandatory + all 8 mandatory groups (R135 clothes-icon count).
  const appearanceItems = [];
  for (let i = 0; i < 30; i++) {
    const group = win.AssetGroup[i];
    if (i >= 8 && i >= 28) continue;
    const asset = group.Asset[0];
    appearanceItems.push({
      Asset: asset,
      Property: {},
      Color: ['#ffffff'],
      Difficulty: 0,
    });
  }
  const filteredItems = appearanceItems.filter((item) => item.Asset.Group.Name !== 'Group8');

  const { module, env, hooks } = (() => {
    const created = createMenuCache(win);
    return { module: created.module, env: created.env, hooks: created.env.hooks };
  })();
  const replaceHook = hooks.InventoryReplaceAppearance.callback;

  const baselineHelper = makeHelperCharacter();
  const cachedHelper = makeHelperCharacter();

  const runBaseBuild = (helper) => {
    const start = performance.now();
    for (let call = 0; call < 268; call++) baseReplace(helper, filteredItems.slice());
    return performance.now() - start;
  };
  const runCachedBuild = (helper) => {
    const next = (args) => baseReplace(args[0], args[1], args[2]);
    const start = performance.now();
    for (let call = 0; call < 268; call++) {
      replaceHook.call(undefined, [helper, filteredItems.slice()], next);
    }
    return performance.now() - start;
  };

  // First v1.3 build: one base rebuild, then 267 fast hits.
  const firstCachedBuild = runCachedBuild(cachedHelper);

  // Warm up both variants.
  for (let i = 0; i < 2; i++) runBaseBuild(baselineHelper);
  for (let i = 0; i < 2; i++) runCachedBuild(cachedHelper);

  const baselineTimes = [];
  for (let i = 0; i < BUILD_REPS; i++) baselineTimes.push(runBaseBuild(baselineHelper));

  const cachedTimes = [];
  for (let i = 0; i < BUILD_REPS; i++) cachedTimes.push(runCachedBuild(cachedHelper));

  const baselineOutput = baselineHelper.Appearance.map((item) => item.Asset.Name);
  const cachedOutput = cachedHelper.Appearance.map((item) => item.Asset.Name);
  if (JSON.stringify(baselineOutput) !== JSON.stringify(cachedOutput)) {
    throw new Error('InventoryReplaceAppearance fast path changed the helper appearance');
  }
  const statsSnapshot = module.getStats();
  if (env.errors.length) throw new Error(`menu-cache errors: ${JSON.stringify(env.errors)}`);
  module.dispose();
  return {
    callsPerBuild: 268,
    inputItems: filteredItems.length,
    assetCount: win.Asset.length,
    baseline: stats(baselineTimes),
    cachedSteady: stats(cachedTimes),
    firstCachedBuild,
    replaceStats: statsSnapshot.replaceAppearance,
    outputNames: baselineOutput,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Hook overhead on bypass/delegate paths (no-op base)
// ─────────────────────────────────────────────────────────────────────────────
function runHookOverheadBenchmark() {
  const win = {
    Asset: [],
    CurrentModule: 'Character',
    CurrentScreen: 'Appearance',
    ChatRoomData: { Space: 'X' },
    ChatSearchGetSpace() {
      return 'X';
    },
    ServerPlayerIsInChatRoom() {
      return false;
    },
    DialogInventory: null,
  };
  const { module, env, hooks } = (() => {
    const created = createMenuCache(win);
    return { module: created.module, env: created.env, hooks: created.env.hooks };
  })();
  const noop = () => 'ok';
  const measure = (fn) => {
    for (let i = 0; i < 1000; i++) {
      if (fn() !== 'ok') throw new Error('unexpected hook result during warmup');
    }
    const start = performance.now();
    let count = 0;
    for (let i = 0; i < OVERHEAD_ITERS; i++) {
      if (fn() === 'ok') count++;
    }
    const elapsed = performance.now() - start;
    if (count !== OVERHEAD_ITERS) throw new Error('unexpected hook result');
    return elapsed / OVERHEAD_ITERS;
  };
  const appearanceHook = hooks.AssetGetAllAppearanceForCharacter.callback;
  const sortHook = hooks.DialogInventorySort.callback;
  const replaceHook = hooks.InventoryReplaceAppearance.callback;

  const directMsPerOp = measure(noop);
  const appearanceMsPerOp = measure(() => appearanceHook([null], noop));
  const sortMsPerOp = measure(() => sortHook([], noop));
  const replaceMsPerOp = measure(() => replaceHook([{ CharacterID: 'Other' }, []], noop));
  const statsSnapshot = module.getStats();
  if (env.errors.length) throw new Error(`menu-cache errors: ${JSON.stringify(env.errors)}`);
  module.dispose();
  return {
    iterations: OVERHEAD_ITERS,
    directMsPerOp,
    appearanceMsPerOp,
    appearanceOverheadMsPerOp: Math.max(0, appearanceMsPerOp - directMsPerOp),
    sortMsPerOp,
    sortOverheadMsPerOp: Math.max(0, sortMsPerOp - directMsPerOp),
    replaceMsPerOp,
    replaceOverheadMsPerOp: Math.max(0, replaceMsPerOp - directMsPerOp),
    appearanceBypasses: statsSnapshot.appearance.bypasses,
    sortDelegated: statsSnapshot.inventorySort.delegated,
    replaceBaseCalls: statsSnapshot.replaceAppearance.baseCalls,
  };
}

function buildMarkdown({ preload, appearance, sort, replace, overhead }) {
  const lines = [];
  lines.push('# BCO v1.3 synthetic menu benchmark results');
  lines.push('');
  lines.push(
    '**Scope warning:** These are synthetic Node.js microbenchmarks on R135-shaped test data. ' +
      'They exercise the actual v1.3 `menu-cache` and `menu-preload` module factories and ' +
      'v1.2-equivalent base implementations. They do **not** measure live Bondage Club, real ' +
      'network latency, browser layout, canvas rendering, image loading/decoding, logged-in gameplay or ' +
      'long-session memory. Absolute times are machine-specific.',
  );
  lines.push('');
  lines.push('## Environment');
  lines.push('');
  lines.push(`- Generated: ${new Date().toISOString()}`);
  lines.push(`- Node: \`${process.version}\` on \`${os.platform()} ${os.release()} ${os.arch()}\``);
  lines.push(`- CPU: ${os.cpus()[0]?.model ?? 'unknown'} (${os.cpus().length} logical cores)`);
  lines.push(`- Repetitions: appearance/sort/overhead ${REPS}; helper-build ${BUILD_REPS}; no-op overhead ${OVERHEAD_ITERS} iterations`);
  lines.push('- Method: `performance.now()` around each call/build after warm-up; p50/p95/p99 from the sample set.');
  lines.push('');

  lines.push('## 1. Menu text preloading (synthetic virtual-idle + latency model)');
  lines.push('');
  lines.push(
    'The actual `menu-preload` module runs against a virtual clock: `GameReadyState.load` resolves at t=0, ' +
      '`requestIdleCallback` steps run every ' +
      `${preload.idleIntervalMs} ms, and the module calls the fake ` +
      '`TextPrefetch`/`TextPrefetchFile` in contract order. Per-file completion times use an **illustrative ' +
      'latency model** from earlier live R135 observations (not measured in this run). "v1.3 wait at click" ' +
      `assumes the player opens each menu at t=${preload.clickTimeMs} ms after startup (time spent on the login/main screens).`,
  );
  lines.push('');
  lines.push('| Target CSV | v1.2 cold text wait (ms) | v1.3 prefetch start (ms) | v1.3 fetch complete (ms) | v1.3 wait at click (ms) |');
  lines.push('| --- | ---: | ---: | ---: | ---: |');
  for (const row of preload.rows) {
    lines.push(
      `| \`${row.path}\` | ${ms(row.baselineWaitMs, 0)} | ${ms(row.prefetchStartMs, 0)} | ${ms(row.prefetchCompleteMs, 0)} | ${ms(row.v13WaitAtClickMs, 0)} |`,
    );
  }
  lines.push(
    `| **Total** | **${ms(preload.totalBaselineWaitMs, 0)}** | — | — | **${ms(preload.totalV13WaitMs, 0)}** |`,
  );
  lines.push('');
  lines.push(
    `- Module check: prefetched ${preload.stats.prefetched}/${preload.expectedPathCount} targets in contract order; ` +
      `errors ${preload.stats.errors}; deferred ${preload.stats.deferred}; remaining ${preload.stats.remaining}; ` +
      `last fetch scheduled to complete at t=${ms(preload.lastCompleteMs, 0)} ms.`,
  );
  lines.push(
    '- This table models only the text-CSV waiting removed by prefetch. Warm menu construction time ' +
      '(roughly 3–30 ms for these menus in live profiling) is unchanged and is not part of this table.',
  );
  lines.push('');

  lines.push('## 2. `AssetGetAllAppearanceForCharacter` cache');
  lines.push('');
  lines.push(
    `Synthetic world: ${appearance.assetCount} appearance assets across ${appearance.groupCount} groups, ` +
      `inventory with ${appearance.inventoryCount} owned items, screen \`Character/Appearance\`.`,
  );
  lines.push('');
  lines.push('| Variant | p50 (ms) | p95 (ms) | p99 (ms) |');
  lines.push('| --- | ---: | ---: | ---: |');
  lines.push(`| v1.2-equivalent base (no cache) | ${ms(appearance.baseline.p50)} | ${ms(appearance.baseline.p95)} | ${ms(appearance.baseline.p99)} |`);
  lines.push(`| v1.3 cache hit | ${ms(appearance.hit.p50)} | ${ms(appearance.hit.p95)} | ${ms(appearance.hit.p99)} |`);
  lines.push(`| v1.3 cache miss (distinct chat-space value per call) | ${ms(appearance.miss.p50)} | ${ms(appearance.miss.p95)} | ${ms(appearance.miss.p99)} |`);
  lines.push('');
  lines.push(
    `- Output equality verified against base before timing. Cache bound: ${BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES} entries; ` +
      `observed entries ${appearance.cache.sizeAfter}, hits ${appearance.cache.hits}, misses ${appearance.cache.misses}, ` +
      `evictions ${appearance.cache.evictions}.`,
  );
  lines.push('');

  lines.push('## 3. `DialogInventorySort` reused collator');
  lines.push('');
  lines.push(`Synthetic workload: ${sort.itemCount} inventory items with mixed numeric/case/accented sort orders, same shuffled input for both variants.`);
  lines.push('');
  lines.push('| Variant | p50 (ms) | p95 (ms) | p99 (ms) |');
  lines.push('| --- | ---: | ---: | ---: |');
  lines.push(`| v1.2-equivalent base \`localeCompare\` per comparison | ${ms(sort.baseline.p50)} | ${ms(sort.baseline.p95)} | ${ms(sort.baseline.p99)} |`);
  lines.push(`| v1.3 reused \`Intl.Collator\` hook | ${ms(sort.cached.p50)} | ${ms(sort.cached.p95)} | ${ms(sort.cached.p99)} |`);
  lines.push('');
  lines.push(
    `- Sorted order checked identical to the base on the sample; fast sorts ${sort.fastSorts}, delegated calls ${sort.delegated}.`,
  );
  lines.push('');

  lines.push('## 4. `InventoryReplaceAppearance` helper fast path (268 calls per group build)');
  lines.push('');
  lines.push(
    `Synthetic world: ${replace.assetCount} assets across 30 groups, ${replace.inputItems} filtered appearance items, ` +
      `${replace.callsPerBuild} calls per build with fresh input arrays holding the same Item references ` +
      '(the R135 `InventoryDisallow` helper pattern).',
  );
  lines.push('');
  lines.push('| Variant | p50 (ms) | p95 (ms) | p99 (ms) |');
  lines.push('| --- | ---: | ---: | ---: |');
  lines.push(`| v1.2-equivalent base (268 helper rebuilds per build) | ${ms(replace.baseline.p50)} | ${ms(replace.baseline.p95)} | ${ms(replace.baseline.p99)} |`);
  lines.push(`| v1.3 hook, steady-state builds (268 fast hits) | ${ms(replace.cachedSteady.p50)} | ${ms(replace.cachedSteady.p95)} | ${ms(replace.cachedSteady.p99)} |`);
  lines.push(`| v1.3 hook, first build (1 base call + 267 fast hits) | ${ms(replace.firstCachedBuild, 3)} | — | — |`);
  lines.push('');
  lines.push(
    `- Helper appearance after the build matched the base exactly (${replace.outputNames.length} items). ` +
      `Stats: fastPathHits ${replace.replaceStats.fastPathHits}, baseCalls ${replace.replaceStats.baseCalls}.`,
  );
  lines.push(
    '- The first-build row includes the key/snapshot cost for the initial base rebuild; later identical builds ' +
      'skip all 268 helper rebuilds. This measures only `InventoryReplaceAppearance` calls, not the rest of ' +
      '`DialogInventoryBuild` (sorting, item creation, duplicate scan).',
  );
  lines.push('');

  lines.push('## 5. Hook overhead on bypass/delegate paths (synthetic no-op base)');
  lines.push('');
  lines.push('| Path | Direct call (µs/op) | Wrapped call (µs/op) | Added overhead (µs/op) |');
  lines.push('| --- | ---: | ---: | ---: |');
  lines.push(`| Direct no-op baseline | ${us(overhead.directMsPerOp)} | — | — |`);
  lines.push(`| \`AssetGetAllAppearanceForCharacter\` bypass (invalid input) | ${us(overhead.directMsPerOp)} | ${us(overhead.appearanceMsPerOp)} | ${us(overhead.appearanceOverheadMsPerOp)} |`);
  lines.push(`| \`DialogInventorySort\` delegate (non-array \`DialogInventory\`) | ${us(overhead.directMsPerOp)} | ${us(overhead.sortMsPerOp)} | ${us(overhead.sortOverheadMsPerOp)} |`);
  lines.push(`| \`InventoryReplaceAppearance\` delegate (non-helper character) | ${us(overhead.directMsPerOp)} | ${us(overhead.replaceMsPerOp)} | ${us(overhead.replaceOverheadMsPerOp)} |`);
  lines.push('');
  lines.push(
    `- ${overhead.iterations} iterations per row after warm-up. Bypass/delegate counts: appearance bypasses ` +
      `${overhead.appearanceBypasses}, sort delegated ${overhead.sortDelegated}, replace base calls ${overhead.replaceBaseCalls}.`,
  );
  lines.push('');

  lines.push('## Limitations');
  lines.push('');
  lines.push('- Synthetic data, Node.js runtime and microbenchmark isolation only. No claim of live game FPS, logged-in latency, browser layout or real network wait.');
  lines.push('- Prefetch latency inputs are illustrative values from earlier live R135 observations; real fetch latency depends on network, server and browser scheduling.');
  lines.push('- The helper benchmark covers only `InventoryReplaceAppearance`; the live `CharacterLoadEffect`/`PoseRefresh` calls inside `InventoryDisallow` still run on every prerequisite asset and are not cached by v1.3.');
  lines.push('- The collator benchmark uses Node ICU; the live Chrome R135 check earlier in the v1.3 work confirmed equal order on sampled strings.');
  lines.push('- Small sample sets include JIT/GC noise (visible in occasional p95 outliers, for example the cache-miss row).');
  lines.push('- No long-session memory or real addon compatibility measurement is made by this script.');
  lines.push('');
  return lines.join('\n');
}

const preload = await runPreloadModel();
const appearance = runAppearanceBenchmark();
const sort = runSortBenchmark();
const replace = runReplaceBenchmark();
const overhead = runHookOverheadBenchmark();

const markdown = buildMarkdown({ preload, appearance, sort, replace, overhead });
fs.mkdirSync(path.dirname(RESULTS_PATH), { recursive: true });
fs.writeFileSync(RESULTS_PATH, `${markdown}\n`, 'utf8');

console.log(`Wrote ${path.relative(ROOT, RESULTS_PATH)}`);
console.log(
  `Text prefetch model: v1.2 total cold text wait ${ms(preload.totalBaselineWaitMs, 0)} ms -> v1.3 ${ms(preload.totalV13WaitMs, 0)} ms at click t=${preload.clickTimeMs} ms (${preload.stats.prefetched}/${preload.expectedPathCount} targets).`,
);
console.log(
  `Appearance map: base p50 ${ms(appearance.baseline.p50)} ms -> hit p50 ${ms(appearance.hit.p50)} ms (miss p50 ${ms(appearance.miss.p50)} ms).`,
);
console.log(
  `DialogInventorySort: base p50 ${ms(sort.baseline.p50)} ms -> hook p50 ${ms(sort.cached.p50)} ms.`,
);
console.log(
  `ReplaceAppearance x268: base p50 ${ms(replace.baseline.p50)} ms -> steady p50 ${ms(replace.cachedSteady.p50)} ms (first build ${ms(replace.firstCachedBuild)} ms; fast hits ${replace.replaceStats.fastPathHits}).`,
);
console.log(
  `Hook bypass overhead: appearance ${us(overhead.appearanceOverheadMsPerOp)} us/op, sort ${us(overhead.sortOverheadMsPerOp)} us/op, replace ${us(overhead.replaceOverheadMsPerOp)} us/op.`,
);
