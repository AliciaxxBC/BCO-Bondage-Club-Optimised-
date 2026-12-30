#!/usr/bin/env node
/**
 * BCO v1.5 live R135 equip/responsiveness comparison harness (v1.4.0 vs v1.5.0).
 *
 * Runs the real, live Bondage Club R135 page in headless Chrome (CDP), NOT
 * logged in, with the same seeded synthetic player in both variants (420 owned
 * appearance items, 8 wardrobe outfits, fixed Math.random seed). It measures
 * the real R135 Appearance equip call sequence (InventoryAllow ->
 * CharacterAppearanceSetItem -> CharacterRefresh -> DialogInventoryBuild ->
 * AppearancePreviewBuild -> AppearanceMenuBuild), a scripted dialog item-grid
 * / struggle-apply sequence, warm-up overhead/counters, menu steps, memory
 * checkpoints and smoothness proxies.
 *
 * Scope: this is NOT logged-in gameplay, not a real user session and not a
 * real FPS or gameplay frame-time profile. Every timing is headless Chrome on
 * one machine in the browser's default logged-out state. See
 * benchmarks/v1.5-live-results.md for the final results and limits.
 *
 * Usage:
 *   node scripts/benchmark-live-v15.mjs
 *
 * Historical defaults: without env overrides this compares v1.4.0 (6eebf7d)
 * against the candidate and writes benchmarks/v1.5-live-raw.json, which is the
 * historical v1.5.0 report path. For the v1.2.0-vs-v1.5.1 comparison set
 * BCO_V14_GIT_REF=cf895db and BCO_V15_LIVE_OUT=benchmarks/v1.5.1-live-raw.json
 * (and BCO_V15_ARTIFACT if needed). Do not overwrite historical reports.
 *
 * Environment:
 *   BCO_BROWSER               Chrome/Edge executable path (auto-detected)
 *   BCO_V14_ARTIFACT          baseline file (default: `git show <rev>:dist/bco.user.js`); v1.4 by default, v1.2.0 with cf895db
 *   BCO_V14_GIT_REF           git ref for the baseline (default 6eebf7d = v1.4.0; cf895db = v1.2.0 for v1.5.1)
 *   BCO_V15_ARTIFACT          candidate artifact path (default dist/bco.user.js)
 *   BCO_V15_LIVE_OUT          raw JSON output path (default benchmarks/v1.5-live-raw.json, historical v1.5.0 path)
 *   BCO_V15_APPLY_SAMPLES     equip samples per scenario (default 12, 3..40)
 *   BCO_V15_APPLY_GAP_MS      pause between equip samples (default 300 ms)
 *   BCO_V15_WARM_WAIT_MS      max wait for idle warming to settle (default 45000 ms)
 *   BCO_V15_WARM_STALL_MS     stop waiting when no warm-up progress for this long (default 8000 ms)
 *   BCO_V15_SKIP_WARMING_PROBE=1  skip the separate warm-off/warm-on preview probe
 *   BCO_V15_ONLY_EQUIP=1      run only the main comparison (skip menu steps/proxy/probe)
 *   BCO_V15_SIMULATE_INPUT=0  do not dispatch synthetic pointerdown before samples
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const LIVE_URL = 'https://www.bondageprojects.elementfx.com/R135/BondageClub/';
const V14_REF = process.env.BCO_V14_GIT_REF || '6eebf7d';
const V15_PATH = path.resolve(ROOT, process.env.BCO_V15_ARTIFACT || 'dist/bco.user.js');
const OUT_PATH = path.resolve(ROOT, process.env.BCO_V15_LIVE_OUT || 'benchmarks/v1.5-live-raw.json');

function readIntEnv(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

const APPLY_SAMPLES = readIntEnv('BCO_V15_APPLY_SAMPLES', 12, 3, 40);
const APPLY_GAP_MS = readIntEnv('BCO_V15_APPLY_GAP_MS', 300, 0, 5000);
const WARM_WAIT_MS = readIntEnv('BCO_V15_WARM_WAIT_MS', 45000, 1000, 600000);
const WARM_STALL_MS = readIntEnv('BCO_V15_WARM_STALL_MS', 8000, 1000, 120000);
const SKIP_WARMING_PROBE = process.env.BCO_V15_SKIP_WARMING_PROBE === '1';
const ONLY_EQUIP = process.env.BCO_V15_ONLY_EQUIP === '1';
const SIMULATE_INPUT = process.env.BCO_V15_SIMULATE_INPUT !== '0';

const BROWSER_CANDIDATES = [
  process.env.BCO_BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
].filter(Boolean);
const BROWSER = BROWSER_CANDIDATES.find((candidate) => fs.existsSync(candidate));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Read the verified v1.4.0 artifact from a git ref or a file override. */
function readBaseline() {
  if (process.env.BCO_V14_ARTIFACT) {
    const file = path.resolve(ROOT, process.env.BCO_V14_ARTIFACT);
    if (!fs.existsSync(file)) throw new Error(`BCO_V14_ARTIFACT not found: ${file}`);
    return fs.readFileSync(file, 'utf8');
  }
  const result = spawnSync('git', ['show', `${V14_REF}:dist/bco.user.js`], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0 || !result.stdout) {
    throw new Error(
      `Could not read the v1.4 baseline with 'git show ${V14_REF}:dist/bco.user.js'. ` +
        'Set BCO_V14_ARTIFACT to a v1.4.0 dist/bco.user.js file instead.',
    );
  }
  return result.stdout;
}

/** Launch headless Chrome on the live R135 page and wait for Character/Login. */
async function openLiveGame() {
  if (!BROWSER) {
    throw new Error('No Chrome/Edge browser found. Set BCO_BROWSER to a Chromium executable.');
  }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bco-live15-'));
  const chrome = spawn(
    BROWSER,
    [
      '--headless=new',
      '--disable-gpu',
      '--mute-audio',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--window-size=1600,1000',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  const consoleLines = [];
  let ws = null;
  let msgId = 0;
  const pending = new Map();

  const cleanup = () => {
    try {
      if (ws && ws.readyState === 1) ws.close();
    } catch {}
    try {
      chrome.kill();
    } catch {}
    // Chrome releases its profile files asynchronously; retry removal briefly.
    for (let i = 0; i < 5; i++) {
      try {
        fs.rmSync(profile, { recursive: true, force: true });
        break;
      } catch {
        // Retry below.
      }
    }
  };

  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    let port = null;
    for (let i = 0; i < 100 && !port; i++) {
      if (fs.existsSync(portFile)) {
        const text = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
        if (text[0]) port = Number(text[0]);
      }
      if (!port) await sleep(150);
    }
    if (!port) throw new Error('Chrome DevTools port not found');
    let target = null;
    for (let i = 0; i < 50 && !target; i++) {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find((entry) => entry.type === 'page');
      if (!target) await sleep(150);
    }
    if (!target) throw new Error('No page target');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error('DevTools WebSocket connection failed'));
    });
    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.id) {
        const entry = pending.get(msg.id);
        if (entry) {
          pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)));
          else entry.resolve(msg.result);
        }
        return;
      }
      if (msg.method === 'Runtime.consoleAPICalled') {
        const text = (msg.params.args || [])
          .map((a) => {
            if (a.value !== undefined) return typeof a.value === 'string' ? a.value : JSON.stringify(a.value);
            return a.description ?? a.type;
          })
          .join(' ');
        consoleLines.push({ type: msg.params.type, text });
      } else if (msg.method === 'Runtime.exceptionThrown') {
        consoleLines.push({
          type: 'exception',
          text: (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text || '').slice(0, 700),
        });
      }
    };
    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++msgId;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    const evaluate = async (expression, awaitPromise = false) => {
      const response = await send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise,
        userGesture: true,
      });
      if (response.exceptionDetails) {
        throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
      }
      return response.result?.value;
    };
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Page.navigate', { url: LIVE_URL });
    let ready = false;
    for (let i = 0; i < 300 && !ready; i++) {
      await sleep(400);
      try {
        const state = JSON.parse(
          await evaluate(`JSON.stringify({
            ready: document.readyState,
            sdk: typeof window.bcModSdk === 'object' && typeof window.bcModSdk.registerMod === 'function',
            screen: typeof CurrentScreen !== 'undefined' ? CurrentModule + '/' + CurrentScreen : null
          })`),
        );
        if (state.ready === 'complete' && state.sdk && state.screen === 'Character/Login') ready = true;
      } catch {
        // Page still navigating.
      }
    }
    if (!ready) throw new Error('Live game did not reach Character/Login');
    return { evaluate, send, consoleLines, close: cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

/**
 * Synthetic player seeded identically in both variants so appearance and
 * inventory contents match. Created in the login page only; no server sends.
 */
const SETUP_SEEDED = `(() => {
  try {
    if (!window.__bcoSetupDone) {
      ServerPlayerAppearanceSync = function () {};
      const C = CharacterCreate('Female3DCG', 'player', 'BCO-MENU-TEST');
      C.Name = 'BCO Tester'; C.Nickname = 'BCO Tester'; C.MemberNumber = 12345;
      C.AccountName = 'bco_tester'; C.CharacterID = 'BCO-MENU-TEST'; C.Money = 999999;
      C.Log = []; C.Wardrobe = []; C.WardrobeCharacterNames = [];
      C.FriendList = []; C.WhiteList = []; C.BlackList = []; C.GhostList = [];
      C.FriendNames = new Map(); C.SubmissivesList = new Set();
      C.SavedExpressions = [null, null, null, null, null]; C.SavedColors = [];
      C.Crafting = []; C.Ownership = null; C.Lovership = []; C.Lover = '';
      C.Title = 'None'; C.Description = ''; C.Reputation = []; C.Skill = [];
      C.ExtensionSettings = {}; C.KeybindingSettings = ''; C.ConfiscatedItems = [];
      C.RecentlyUsedMapElements = []; C.LastMapData = undefined; C.LastChatRoom = null;
      C.Difficulty = { Level: 0, LastChange: 0 }; C.Creation = Date.now() - 100 * 86400000;
      C.PrivateCharacter = []; C.ItemPermission = 2; C.AllowedInteractions = 2;
      PreferenceInitPlayer(C, {});
      Player = C; Character[0] = C;
      WardrobeFixLength();
      C.Inventory = [];
      let owned = 0;
      for (const a of Asset) {
        if (a.Group.Family !== 'Female3DCG' || !a.Group.IsAppearance()) continue;
        if (owned >= 420) break;
        const item = InventoryItemCreate(C, a.Group.Name, a.Name);
        if (item) { C.Inventory.push(item); owned += 1; }
      }
      const origRandom = Math.random;
      let seed = 0x5eed1234;
      Math.random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
      try { CharacterAppearanceFullRandom(C, false, false); } finally { Math.random = origRandom; }
      CharacterRefresh(C, false, false);
      for (let i = 0; i < 8; i++) {
        Player.Wardrobe[i] = WardrobeBuildAppearanceBundle(C);
        Player.WardrobeCharacterNames[i] = 'Outfit ' + (i + 1);
      }
      WardrobeFixLength();
      window.__bcoSetupDone = true;
    }
    return JSON.stringify({ ok: true, owned: Player.Inventory.length, appearance: Player.Appearance.length, wardrobe: Player.Wardrobe.length });
  } catch (e) { return JSON.stringify({ ok: false, error: String(e && e.stack || e) }); }
})()`;

async function waitForPreload(evaluate, timeoutMs = 6000) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = JSON.parse(
      await evaluate(`(() => {
        const m = window.BCO && BCO.getDiagnostics().modules.find((x) => x.id === 'menu-preload');
        return JSON.stringify(m ? m.stats : null);
      })()`),
    );
    if (last && (last.finished || last.unavailable)) return last;
    await sleep(200);
  }
  return last;
}

/** Reads preview image cache state for the current DialogInventory (first 27 items). */
const PREVIEW_STATE_EXPR = `(() => {
  try {
    const cache = window.DrawImageCache && window.DrawImageCache.cache;
    if (!cache) return JSON.stringify({ available: false });
    const items = Array.isArray(DialogInventory) ? DialogInventory.slice(0, 27) : [];
    let candidates = 0, present = 0, loaded = 0, failed = 0;
    for (const item of items) {
      const A = item && item.Asset;
      if (!A || typeof A.Name !== 'string' || typeof AssetGetPreviewPath !== 'function') continue;
      let suffix = '';
      try { suffix = typeof A.DynamicPreviewImage === 'function' ? (A.DynamicPreviewImage(Player) || '') : ''; } catch (e) { suffix = ''; }
      if (typeof suffix !== 'string') suffix = '';
      const url = AssetGetPreviewPath(A) + '/' + A.Name + suffix + '.png';
      candidates += 1;
      const entry = cache.get(url);
      if (!entry) continue;
      present += 1;
      try {
        if (typeof entry.isLoaded === 'function' ? entry.isLoaded() : entry.state === 'loaded') loaded += 1;
        else if (typeof entry.isFailing === 'function' ? entry.isFailing() : entry.state === 'failed') failed += 1;
      } catch (e) {}
    }
    return JSON.stringify({ available: true, candidates, present, loaded, failed, cacheTotal: typeof cache.size === 'number' ? cache.size : null });
  } catch (e) { return JSON.stringify({ available: false, error: String(e) }); }
})()`;

/** Opens the Cloth dialog grid the same way the R135 Appearance group click does. */
const CLOTH_OPEN_EXPR = `(() => {
  const g = AssetGroup.find((x) => x.Name === 'Cloth');
  const t0 = performance.now();
  CharacterAppearanceSelectedGroup = g;
  AppearanceUseCharacterInPreviewsSetting = false;
  DialogInventoryBuild(Player, g, true, false);
  AppearancePreviewBuild(Player, g, true);
  CharacterAppearanceCloth = InventoryGet(Player, 'Cloth');
  CharacterAppearanceMode = 'Cloth';
  DialogInventoryOffset = 0;
  AppearanceMenuBuild(Player, g);
  return JSON.stringify({
    ok: true,
    buildMs: Math.round((performance.now() - t0) * 100) / 100,
    count: DialogInventory.length,
    mode: CharacterAppearanceMode,
    previewSetting: AppearanceUseCharacterInPreviewsSetting
  });
})()`;

/** Pre-computes Cloth assets that InventoryAllow accepts, outside the timed samples. */
const USABLE_CLOTH_EXPR = `(() => {
  try {
    const g = AssetGroup.find((x) => x.Name === 'Cloth');
    const assets = Asset.filter((a) => a.Group === g && a.Group.Family === Player.AssetFamily);
    const usable = [];
    const rejected = [];
    for (const a of assets) {
      let ok = false;
      try { ok = InventoryAllow(Player, a, undefined, false) === true; } catch (e) { ok = false; }
      if (ok) usable.push(a.Name); else rejected.push(a.Name);
    }
    if (usable.length === 0) return JSON.stringify({ ok: false, error: 'no usable Cloth assets', total: assets.length });
    window.__bcoClothUsable = usable;
    return JSON.stringify({ ok: true, total: assets.length, usable: usable.length, rejected: rejected.length, first: usable.slice(0, 5) });
  } catch (e) { return JSON.stringify({ ok: false, error: String(e && e.stack || e).slice(0, 500) }); }
})()`;

/** Timed AppearanceClick equip sequence: the exact R135 calls from Appearance.js:1541-1563. */
function equipSequenceExpr(samples, gapMs, simulateInput) {
  return `(async () => {
  try {
    const C = Player;
    const g = AssetGroup.find((x) => x.Name === 'Cloth');
    const names = Array.isArray(window.__bcoClothUsable) && window.__bcoClothUsable.length ? window.__bcoClothUsable : Asset.filter((a) => a.Group === g).map((a) => a.Name);
    const times = { allow: [], setItem: [], refresh: [], build: [], preview: [], menu: [], total: [] };
    const picks = [];
    const allowResults = [];
    let verified = true;
    for (let i = 0; i < ${samples}; i++) {
      const cur = InventoryGet(C, 'Cloth');
      let nextName = null;
      for (let attempt = 0; attempt < names.length && !nextName; attempt++) {
        const cand = names[(i * 7 + 3 + attempt) % names.length];
        if (!cur || cur.Asset.Name !== cand) nextName = cand;
      }
      const next = AssetGet(C.AssetFamily, 'Cloth', nextName);
      if (!next) return JSON.stringify({ ok: false, error: 'missing next asset ' + nextName });
      if (${simulateInput ? 'true' : 'false'}) {
        // Synthetic untrusted pointerdown represents the user click that starts
        // the equip handler; it is not part of the timed sequence.
        try { window.dispatchEvent(new Event('pointerdown')); } catch (e) {}
      }
      const t0 = performance.now();
      const allow = InventoryAllow(C, next);
      const t1 = performance.now();
      CharacterAppearanceSetItem(C, 'Cloth', next);
      const t2 = performance.now();
      CharacterRefresh(C);
      const t3 = performance.now();
      DialogInventoryBuild(C, g);
      const t4 = performance.now();
      AppearancePreviewBuild(C, g, true);
      const t5 = performance.now();
      AppearanceMenuBuild(C, g);
      const t6 = performance.now();
      times.allow.push(t1 - t0);
      times.setItem.push(t2 - t1);
      times.refresh.push(t3 - t2);
      times.build.push(t4 - t3);
      times.preview.push(t5 - t4);
      times.menu.push(t6 - t5);
      times.total.push(t6 - t0);
      allowResults.push(allow === true);
      picks.push(nextName);
      const worn = InventoryGet(C, 'Cloth');
      if (!worn || worn.Asset !== next) verified = false;
      if (i < ${samples} - 1 && ${gapMs} > 0) await new Promise((r) => setTimeout(r, ${gapMs}));
    }
    return JSON.stringify({ ok: true, times, picks, allowResults, verified });
  } catch (e) { return JSON.stringify({ ok: false, error: String(e && e.stack || e).slice(0, 700) }); }
})()`;
}

/** Timed scripted dialog item-grid/struggle-apply workload from R135 Dialog.js. */
function dialogGridExpr(samples, gapMs, simulateInput) {
  return `(async () => {
  try {
    const C = Player;
    const g = AssetGroup.find((x) => x.Name === 'Cloth');
    const names = Array.isArray(window.__bcoClothUsable) && window.__bcoClothUsable.length ? window.__bcoClothUsable : Asset.filter((a) => a.Group === g).map((a) => a.Name);
    const times = { build: [], disallowLoop: [], disallowItems: [], remove: [], wear: [], refresh: [], rebuild: [], total: [] };
    const picks = [];
    let verified = true;
    let skill = 0;
    try { skill = typeof SkillGetWithRatio === 'function' ? SkillGetWithRatio(Player, 'Bondage') : 0; } catch (e) { skill = 0; }
    for (let i = 0; i < ${samples}; i++) {
      const cur = InventoryGet(C, 'Cloth');
      let nextName = null;
      for (let attempt = 0; attempt < names.length && !nextName; attempt++) {
        const cand = names[(i * 5 + 1 + attempt) % names.length];
        if (!cur || cur.Asset.Name !== cand) nextName = cand;
      }
      const next = AssetGet(C.AssetFamily, 'Cloth', nextName);
      if (!next) return JSON.stringify({ ok: false, error: 'missing next asset ' + nextName });
      if (${simulateInput ? 'true' : 'false'}) {
        try { window.dispatchEvent(new Event('pointerdown')); } catch (e) {}
      }
      const t0 = performance.now();
      DialogInventoryBuild(C, g, false, false, false);
      const t1 = performance.now();
      const count = Math.min(20, DialogInventory.length);
      for (let k = 0; k < count; k++) InventoryDisallow(C, DialogInventory[k].Asset);
      const t2 = performance.now();
      InventoryRemove(C, 'Cloth', false);
      const t3 = performance.now();
      InventoryWear(C, next.Name, 'Cloth', 'Default', skill, Player.MemberNumber, null, false);
      const t4 = performance.now();
      CharacterRefresh(C, true, true);
      const t5 = performance.now();
      DialogInventoryBuild(C, g);
      const t6 = performance.now();
      times.build.push(t1 - t0);
      times.disallowLoop.push(t2 - t1);
      times.disallowItems.push(count);
      times.remove.push(t3 - t2);
      times.wear.push(t4 - t3);
      times.refresh.push(t5 - t4);
      times.rebuild.push(t6 - t5);
      times.total.push(t6 - t0);
      picks.push(next.Name);
      const worn = InventoryGet(C, 'Cloth');
      if (!worn || worn.Asset !== next) verified = false;
      if (i < ${samples} - 1 && ${gapMs} > 0) await new Promise((r) => setTimeout(r, ${gapMs}));
    }
    return JSON.stringify({ ok: true, times, picks, verified });
  } catch (e) { return JSON.stringify({ ok: false, error: String(e && e.stack || e).slice(0, 700) }); }
})()`;
}

/** rAF interval proxy around repeated workload (headless proxy, not gameplay FPS). */
function rafProxyExpr(kind, iterations) {
  return `(async () => {
    try {
      const intervals = [];
      let running = true;
      let last = performance.now();
      const tick = (t) => {
        if (!running) return;
        intervals.push(t - last);
        last = t;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      const g = AssetGroup.find((x) => x.Name === 'Cloth');
      const t0 = performance.now();
      if (${JSON.stringify(kind)} === 'build') {
        for (let i = 0; i < ${iterations}; i++) {
          DialogInventoryBuild(Player, g, true, false);
          await new Promise((r) => setTimeout(r, 0));
        }
      } else {
        const names = Array.isArray(window.__bcoClothUsable) && window.__bcoClothUsable.length ? window.__bcoClothUsable : Asset.filter((a) => a.Group === g).map((a) => a.Name);
        AppearanceUseCharacterInPreviewsSetting = false;
        for (let i = 0; i < ${iterations}; i++) {
          const cur = InventoryGet(Player, 'Cloth');
          const cand = names[(i * 3 + 2) % names.length];
          const next = AssetGet(Player.AssetFamily, 'Cloth', (!cur || cur.Asset.Name !== cand) ? cand : names[(i * 3 + 3) % names.length]);
          if (next) {
            InventoryAllow(Player, next, undefined, false);
            CharacterAppearanceSetItem(Player, 'Cloth', next);
            CharacterRefresh(Player);
            DialogInventoryBuild(Player, g);
            AppearancePreviewBuild(Player, g, true);
            AppearanceMenuBuild(Player, g);
          }
          await new Promise((r) => setTimeout(r, 0));
        }
      }
      const elapsed = performance.now() - t0;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      running = false;
      const sorted = intervals.slice().sort((a, b) => a - b);
      const pick = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] : null);
      const round = (v) => (v == null ? null : Math.round(v * 100) / 100);
      return JSON.stringify({
        ok: true,
        kind: ${JSON.stringify(kind)},
        iterations: ${iterations},
        elapsedMs: round(elapsed),
        samples: intervals.length,
        medianMs: round(pick(50)),
        p95Ms: round(pick(95)),
        maxMs: round(sorted.length ? sorted[sorted.length - 1] : null),
        over50ms: intervals.filter((v) => v > 50).length,
      });
    } catch (e) {
      return JSON.stringify({ ok: false, error: String(e && e.stack || e).slice(0, 400) });
    }
  })()`;
}

function analyze(values) {
  const list = (Array.isArray(values) ? values : []).filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (list.length === 0) return { n: 0, median: null, mean: null, min: null, max: null, p95: null };
  const sorted = list.slice().sort((a, b) => a - b);
  const round = (v) => Math.round(v * 1000) / 1000;
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
  return {
    n: sorted.length,
    median: round(sorted[Math.floor(sorted.length / 2)]),
    mean: round(sorted.reduce((a, b) => a + b, 0) / sorted.length),
    min: round(sorted[0]),
    max: round(sorted[sorted.length - 1]),
    p95: round(at(95)),
  };
}

function summarizeTimed(result) {
  if (!result || result.ok !== true || !result.times) return result;
  const summary = {};
  for (const [key, values] of Object.entries(result.times)) summary[key] = analyze(values);
  return { ...result, summary };
}

async function prepareVariant(label, source) {
  const game = await openLiveGame();
  const { evaluate } = game;
  try {
    await evaluate(`(() => {
      window.__origGameFns = {
        agaa: AssetGetAllAppearanceForCharacter,
        sort: DialogInventorySort,
        ira: InventoryReplaceAppearance
      };
      window.__startInfo = {
        gameVersion: typeof GameVersion !== 'undefined' ? GameVersion : null,
        sdkVersion: window.bcModSdk.version,
        apiVersion: window.bcModSdk.apiVersion,
        assetIsArray: Array.isArray(Asset),
        assetLength: Asset.length
      };
      return 'saved';
    })()`);
    await evaluate(source, true);
    await sleep(2500);
    const diag = JSON.parse(
      await evaluate(`JSON.stringify({
        bcoVersion: window.BCO && BCO.version,
        status: window.BCO && BCO.status,
        modules: BCO.getDiagnostics().modules.map((m) => ({ id: m.id, status: m.status, stats: m.stats })),
        hooks: BCO.getDiagnostics().hooks.map((h) => ({ target: h.target, module: h.module, priority: h.priority, lifecycle: h.lifecycle })),
        compat: BCO.getDiagnostics().compat,
        patches: [...window.bcModSdk.getPatchingInfo().values()].filter((v) => v.patchedByMods.length > 0).length,
        bcoRegs: window.bcModSdk.getModsInfo().filter((m) => m.name === 'BCO').length
      })`),
    );
    const preload = await waitForPreload(evaluate);
    const setup = JSON.parse(await evaluate(SETUP_SEEDED));
    if (!setup.ok) throw new Error(`${label} setup failed: ${setup.error}`);
    await sleep(400);
    return { game, evaluate, diag, preload, setup };
  } catch (error) {
    game.close();
    throw error;
  }
}

async function runComparison(label, source) {
  const prepared = await prepareVariant(label, source);
  const { game, evaluate, diag, preload, setup } = prepared;
  try {
    const results = {
      label,
      start: JSON.parse(await evaluate('JSON.stringify(window.__startInfo)')),
      diag,
      preload,
      setup,
      steps: {},
      warmup: {},
      previews: {},
      equipCold: null,
      equipWarm: null,
      warmWait: null,
      dialogGrid: null,
      frameProxy: null,
      equipFrameProxy: null,
      cacheChecks: null,
      finalModules: null,
      memory: {},
      longTasks: null,
      errors: [],
    };

    async function step(name, expr, repeat = 1) {
      const samples = [];
      let lastResult = null;
      for (let i = 0; i < repeat; i++) {
        const out = JSON.parse(
          await evaluate(
            `(async () => {
              const t0 = performance.now();
              let value;
              try { value = await (async () => { ${expr} })(); }
              catch (e) { return JSON.stringify({ ok: false, error: String(e && e.stack || e).slice(0, 600) }); }
              return JSON.stringify({ ok: true, ms: Math.round((performance.now() - t0) * 100) / 100, value });
            })()`,
            true,
          ),
        );
        if (!out.ok) {
          results.steps[name] = { ok: false, error: out.error };
          return out;
        }
        samples.push(out.ms);
        lastResult = out.value;
      }
      results.steps[name] = {
        ok: true,
        samples,
        ...analyze(samples),
        value: lastResult,
      };
      return { ok: true, value: lastResult };
    }

    results.longTasks = JSON.parse(
      await evaluate(`(() => {
        try {
          const state = { supported: typeof PerformanceObserver === 'function', count: 0, totalMs: 0, maxMs: 0 };
          if (state.supported) {
            try {
              const observer = new PerformanceObserver((list) => {
                for (const entry of list.getEntries()) {
                  state.count += 1;
                  state.totalMs += entry.duration;
                  if (entry.duration > state.maxMs) state.maxMs = entry.duration;
                }
              });
              observer.observe({ entryTypes: ['longtask'] });
              window.__bcoLongTaskObserver = observer;
            } catch (e) { state.supported = false; state.error = String(e); }
          }
          window.__bcoLongTasks = state;
          return JSON.stringify(state);
        } catch (e) { return JSON.stringify({ supported: false, error: String(e) }); }
      })()`),
    );

    const captureMemory = async (point) => {
      const out = { point };
      try {
        const heap = await game.send('Runtime.getHeapUsage');
        out.cdpHeap = { usedSize: heap.usedSize, totalSize: heap.totalSize };
      } catch (e) {
        out.cdpHeapError = String((e && e.message) || e);
      }
      try {
        const dom = await game.send('Memory.getDOMCounters');
        out.domCounters = { documents: dom.documents, nodes: dom.nodes, jsEventListeners: dom.jsEventListeners };
      } catch (e) {
        out.domCountersError = String((e && e.message) || e);
      }
      try {
        out.performanceMemory = JSON.parse(
          await evaluate(`(() => {
            try {
              const m = performance.memory;
              return JSON.stringify(m ? { usedJSHeapSize: m.usedJSHeapSize, totalJSHeapSize: m.totalJSHeapSize, jsHeapSizeLimit: m.jsHeapSizeLimit } : null);
            } catch (e) { return JSON.stringify({ error: String(e) }); }
          })()`),
        );
      } catch (e) {
        out.performanceMemoryError = String((e && e.message) || e);
      }
      try {
        out.bcoCaches = JSON.parse(
          await evaluate(`(() => {
            try {
              const d = window.BCO && BCO.getDiagnostics ? BCO.getDiagnostics() : null;
              return JSON.stringify(d && d.caches ? d.caches : null);
            } catch (e) { return JSON.stringify({ error: String(e) }); }
          })()`),
        );
      } catch (e) {
        out.bcoCachesError = String((e && e.message) || e);
      }
      return out;
    };

    const captureWarmup = async () =>
      JSON.parse(
        await evaluate(`(() => {
          try {
            const d = window.BCO && BCO.getDiagnostics ? BCO.getDiagnostics() : null;
            const m = d && Array.isArray(d.modules) ? d.modules.find((x) => x.id === 'warmup') : null;
            return JSON.stringify(m ? { status: m.status, stats: m.stats } : null);
          } catch (e) { return JSON.stringify({ error: String(e) }); }
        })()`),
      );
    const capturePreviewState = async () => JSON.parse(await evaluate(PREVIEW_STATE_EXPR));
    const snapshotWarmState = async (key) => {
      results.warmup[key] = await captureWarmup();
      results.previews[key] = await capturePreviewState();
    };

    const waitForWarmup = async (baselineProgress = 0) => {
      const start = Date.now();
      let last = null;
      let lastProgress = null;
      let lastProgressAt = Date.now();
      let stall = false;
      while (Date.now() - start < WARM_WAIT_MS) {
        last = await captureWarmup();
        if (!last || last.status !== 'active' || !last.stats) {
          return { waitedMs: Date.now() - start, supported: false, timedOut: false, stalled: false, final: last };
        }
        const s = last.stats;
        if (s.unavailable) {
          return { waitedMs: Date.now() - start, supported: false, timedOut: false, stalled: false, final: last };
        }
        const pending = (s.pending || 0) + (s.selectionPending || 0);
        const progressed = (s.warmed || 0) + (s.skippedExisting || 0) + (s.skippedBudget || 0);
        const done = (s.loaded || 0) + (s.failed || 0);
        const warmed = s.warmed || 0;
        const settled = done >= warmed;
        const activity = `${s.warmed || 0}/${s.loaded || 0}/${s.failed || 0}/${s.skippedExisting || 0}/${s.selectionPending || 0}/${s.pending || 0}`;
        if (activity !== lastProgress) {
          lastProgress = activity;
          lastProgressAt = Date.now();
        }
        if (pending === 0 && settled && progressed > baselineProgress) {
          return { waitedMs: Date.now() - start, supported: true, timedOut: false, stalled: false, final: last };
        }
        if (Date.now() - lastProgressAt >= WARM_STALL_MS) {
          stall = true;
          break;
        }
        await sleep(200);
      }
      last = await captureWarmup();
      return { waitedMs: Date.now() - start, supported: true, timedOut: !stall, stalled: stall, final: last };
    };

    results.memory.afterStartup = await captureMemory('afterStartup');

    // Health probe: does CharacterRefresh(C) (default Push=true) work logged out?
    results.refreshProbe = JSON.parse(
      await evaluate(`(() => {
        try {
          CharacterRefresh(Player);
          return JSON.stringify({ ok: true });
        } catch (e) {
          return JSON.stringify({ ok: false, error: String(e && e.stack || e).slice(0, 400) });
        }
      })()`),
    );

    // 1. Open Appearance screen (real R135 entry point).
    await step('appearance_open_1', `CharacterAppearanceLoadCharacter(Player); await ScreenIsLoadingPromise; return CurrentModule + '/' + CurrentScreen;`);

    // 2. Open Cloth group exactly like the Appearance screen's group click.
    const clothOpen = JSON.parse(await evaluate(CLOTH_OPEN_EXPR));
    results.steps.cloth_open = {
      ok: clothOpen.ok === true,
      samples: clothOpen.ok ? [clothOpen.buildMs] : [],
      ...analyze(clothOpen.ok ? [clothOpen.buildMs] : []),
      value: clothOpen,
    };
    await snapshotWarmState('afterClothOpen');
    const usable = JSON.parse(await evaluate(USABLE_CLOTH_EXPR));
    results.usableCloth = usable;
    if (!usable.ok) throw new Error(`${label} usable Cloth setup failed: ${usable.error}`);
    await snapshotWarmState('afterUsableSetup');

    // 3. Scenario A: equip samples directly after opening Cloth (warm-up pending in v1.4 / queued in v1.5).
    results.equipCold = summarizeTimed(
      JSON.parse(await evaluate(equipSequenceExpr(APPLY_SAMPLES, APPLY_GAP_MS, SIMULATE_INPUT), true)),
    );
    await snapshotWarmState('afterEquipCold');
    results.memory.afterEquipCold = await captureMemory('afterEquipCold');

    // 4. Let warming settle (bounded; v1.5 may defer under headless load).
    const coldStats = results.warmup.afterEquipCold && results.warmup.afterEquipCold.stats ? results.warmup.afterEquipCold.stats : {};
    const baselineProgress = (coldStats.warmed || 0) + (coldStats.skippedExisting || 0) + (coldStats.skippedBudget || 0);
    results.warmWait = await waitForWarmup(baselineProgress);
    await snapshotWarmState('afterWarmWait');
    results.memory.afterWarmWait = await captureMemory('afterWarmWait');

    // 5. Scenario B: same equip samples after warming settled (or after the bounded wait).
    results.equipWarm = summarizeTimed(
      JSON.parse(await evaluate(equipSequenceExpr(APPLY_SAMPLES, APPLY_GAP_MS, SIMULATE_INPUT), true)),
    );
    await snapshotWarmState('afterEquipWarm');
    results.memory.afterEquipWarm = await captureMemory('afterEquipWarm');

    // 6. Scripted dialog item-grid / struggle-apply workload (R135 Dialog.js approximations).
    results.dialogGrid = summarizeTimed(
      JSON.parse(
        await evaluate(dialogGridExpr(APPLY_SAMPLES, Math.min(250, APPLY_GAP_MS), SIMULATE_INPUT), true),
      ),
    );
    await snapshotWarmState('afterDialogGrid');
    results.memory.afterDialogGrid = await captureMemory('afterDialogGrid');

    if (!ONLY_EQUIP) {
      // 7. Menu regression checks with repeated samples.
      await step(
        'appearance_reopen_1',
        `CharacterAppearanceLoadCharacter(Player); await ScreenIsLoadingPromise; return CurrentModule + '/' + CurrentScreen;`,
        3,
      );
      await step(
        'cloth_build_repeat_1',
        `const g = AssetGroup.find(x => x.Name === 'Cloth'); DialogInventoryBuild(Player, g, true, false); return { count: DialogInventory.length };`,
        5,
      );
      await step(
        'cloth_sort_1',
        `DialogInventorySort(); return { count: DialogInventory.length, first: DialogInventory[0] && DialogInventory[0].Asset ? DialogInventory[0].Asset.Name : null };`,
        5,
      );

      // 8. Headless rAF interval proxies around repeated dialog builds and repeated equips.
      results.frameProxy = JSON.parse(await evaluate(rafProxyExpr('build', 10), true));
      results.equipFrameProxy = JSON.parse(await evaluate(rafProxyExpr('equip', 6), true));
    }

    // 9. Correctness checks against the captured original R135 functions.
    results.cacheChecks = JSON.parse(
      await evaluate(`(() => {
        const out = {};
        try {
          const a = AssetGetAllAppearanceForCharacter(Player);
          const b = window.__origGameFns.agaa(Player);
          const dump = (m) => JSON.stringify([...m.entries()].map(([k, v]) => [k, v.map(x => x.Name)]));
          out.appearanceEqual = dump(a) === dump(b);
          out.appearanceGroups = a.size;
          const c = AssetGetAllAppearanceForCharacter(Player);
          out.appearanceFreshMap = c !== a;
          out.appearanceFreshArray = (() => { const k = [...a.keys()][0]; return k ? a.get(k) !== c.get(k) : true; })();
        } catch (e) { out.appearanceError = String(e).slice(0, 300); }
        try {
          const saved = DialogInventory;
          const sample = ['Cloth10','Cloth2','cloth1','École','ecole','ItemArms3','ItemArms12','a','A','b2','b10'];
          const expected = sample.slice().sort((x, y) => x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' }));
          DialogInventory = sample.map((s) => ({ SortOrder: s, id: s }));
          const r = DialogInventorySort();
          out.sortReturn = r === undefined ? 'undefined' : typeof r;
          out.sortEqual = DialogInventory.map(i => i.SortOrder).join('|') === expected.join('|');
          DialogInventory = saved;
        } catch (e) { out.sortError = String(e).slice(0, 300); }
        try {
          out.assetIsArray = Array.isArray(Asset);
          out.dialogInventoryArray = Array.isArray(DialogInventory);
        } catch (e) {}
        return JSON.stringify(out);
      })()`),
    );

    results.finalModules = JSON.parse(
      await evaluate(`JSON.stringify(BCO.getDiagnostics().modules.map((m) => ({ id: m.id, stats: m.stats })))`),
    );
    results.longTasks = JSON.parse(await evaluate('JSON.stringify(window.__bcoLongTasks)'));
    results.memory.final = await captureMemory('final');
    results.errors = game.consoleLines.filter((line) => line.type === 'exception' || line.type === 'error');
    results.errorCount = results.errors.length;
    results.consoleWarningCount = game.consoleLines.filter((line) => line.type === 'warning').length;
    return results;
  } finally {
    game.close();
  }
}

/** Visible Cloth preview URLs (first page) and their cache state. */
const VISIBLE_PREVIEW_EXPR = (offset) => `(() => {
  try {
    const offset = ${offset};
    const cache = window.DrawImageCache && window.DrawImageCache.cache;
    const inventory = typeof AppearanceInventoryBuild === 'function' ? AppearanceInventoryBuild() : (Array.isArray(DialogInventory) ? DialogInventory : []);
    const urls = [];
    for (let I = offset; I < inventory.length && I < offset + CharacterAppearanceNumClothPerPage; I++) {
      const item = inventory[I];
      const A = item && item.Asset;
      if (!A || typeof AssetGetPreviewPath !== 'function') continue;
      let hidden = false;
      try { hidden = CharacterAppearanceItemIsHidden(A.Name, A.Group.Name); } catch (e) { hidden = false; }
      if (hidden) continue;
      let suffix = '';
      try { suffix = typeof A.DynamicPreviewImage === 'function' ? (A.DynamicPreviewImage(Player) || '') : ''; } catch (e) { suffix = ''; }
      if (typeof suffix !== 'string') suffix = '';
      urls.push(AssetGetPreviewPath(A) + '/' + A.Name + suffix + '.png');
    }
    let loaded = 0;
    for (const url of urls) {
      const entry = cache && cache.get(url);
      if (!entry) continue;
      try { if (typeof entry.isLoaded === 'function' ? entry.isLoaded() : entry.state === 'loaded') loaded += 1; } catch (e) {}
    }
    const diag = window.BCO && BCO.getDiagnostics ? BCO.getDiagnostics() : null;
    const m = diag && Array.isArray(diag.modules) ? diag.modules.find((x) => x.id === 'warmup') : null;
    return JSON.stringify({ ok: true, offset, visible: urls.length, loaded, warmup: m ? { status: m.status, stats: m.stats } : null });
  } catch (e) { return JSON.stringify({ ok: false, error: String(e && e.stack || e).slice(0, 400) }); }
})()`;

/** Calls the real R135 AppearanceRun in Cloth mode at one offset and times until all visible previews load. */
const VISIBLE_PREVIEW_MEASURE_EXPR = (offset) => `(async () => {
  try {
    const offset = ${offset};
    const cache = window.DrawImageCache && window.DrawImageCache.cache;
    const inventory = typeof AppearanceInventoryBuild === 'function' ? AppearanceInventoryBuild() : (Array.isArray(DialogInventory) ? DialogInventory : []);
    const urls = [];
    for (let I = offset; I < inventory.length && I < offset + CharacterAppearanceNumClothPerPage; I++) {
      const item = inventory[I];
      const A = item && item.Asset;
      if (!A || typeof AssetGetPreviewPath !== 'function') continue;
      let hidden = false;
      try { hidden = CharacterAppearanceItemIsHidden(A.Name, A.Group.Name); } catch (e) { hidden = false; }
      if (hidden) continue;
      let suffix = '';
      try { suffix = typeof A.DynamicPreviewImage === 'function' ? (A.DynamicPreviewImage(Player) || '') : ''; } catch (e) { suffix = ''; }
      if (typeof suffix !== 'string') suffix = '';
      urls.push(AssetGetPreviewPath(A) + '/' + A.Name + suffix + '.png');
    }
    DialogInventoryOffset = offset;
    const isLoaded = (url) => {
      const entry = cache && cache.get(url);
      if (!entry) return false;
      try { return typeof entry.isLoaded === 'function' ? entry.isLoaded() : entry.state === 'loaded'; } catch (e) { return false; }
    };
    const loadedBefore = urls.filter(isLoaded).length;
    const t0 = performance.now();
    let drawError = null;
    try { AppearanceRun(); } catch (e) { drawError = String(e && e.stack || e).slice(0, 300); }
    const drawMs = Math.round((performance.now() - t0) * 100) / 100;
    const triggered = urls.filter((url) => cache && cache.get(url)).length;
    while (performance.now() - t0 < 15000 && urls.some((url) => !isLoaded(url))) {
      await new Promise((r) => setTimeout(r, 25));
    }
    const timeMs = Math.round((performance.now() - t0) * 100) / 100;
    const loadedAfter = urls.filter(isLoaded).length;
    return JSON.stringify({
      ok: !drawError,
      drawError,
      offset,
      visible: urls.length,
      loadedBefore,
      triggered,
      loadedAfter,
      allLoaded: urls.length > 0 && loadedAfter === urls.length,
      drawMs,
      timeToVisibleLoadedMs: timeMs,
    });
  } catch (e) { return JSON.stringify({ ok: false, error: String(e && e.stack || e).slice(0, 400) }); }
})()`;

async function runWarmingSession(label, source, warm) {
  const game = await openLiveGame();
  const { evaluate } = game;
  const pages = {};
  try {
    await evaluate(source, true);
    await sleep(2500);
    await waitForPreload(evaluate);
    const setup = JSON.parse(await evaluate(SETUP_SEEDED));
    if (!setup.ok) throw new Error(`${label} warming probe setup failed: ${setup.error}`);
    await sleep(300);
    if (!warm) {
      // Warm-off: keep the game's own screen/preview work normal and suppress
      // only BCO's idle warm-up by stubbing requestIdleCallback before any BCO
      // warm-up slice can be scheduled on this fresh page.
      await evaluate(`(() => {
        const pending = new Map();
        let next = 1;
        window.requestIdleCallback = function (cb) { const id = next++; pending.set(id, cb); return id; };
        window.cancelIdleCallback = function (id) { pending.delete(id); };
        return 'warming idle callbacks suppressed';
      })()`);
    }
    const screen = JSON.parse(
      await evaluate(
        `(async () => {
          try {
            CharacterAppearanceLoadCharacter(Player);
            await ScreenIsLoadingPromise;
            return JSON.stringify({ ok: true, screen: CurrentModule + '/' + CurrentScreen });
          } catch (e) { return JSON.stringify({ ok: false, error: String(e && e.stack || e).slice(0, 400) }); }
        })()`,
        true,
      ),
    );
    if (!screen.ok) throw new Error(`${label} warming probe Appearance open failed: ${screen.error}`);
    await sleep(300);
    const open = JSON.parse(
      await evaluate(`(() => {
        const g = AssetGroup.find((x) => x.Name === 'Cloth');
        const t0 = performance.now();
        CharacterAppearanceSelectedGroup = g;
        AppearanceUseCharacterInPreviewsSetting = false;
        // Both variants run the normal game open sequence. The warm-off page
        // only has BCO's idle warm-up suppressed (requestIdleCallback stub).
        DialogInventoryBuild(Player, g, true, false);
        AppearancePreviewBuild(Player, g, true);
        CharacterAppearanceCloth = InventoryGet(Player, 'Cloth');
        CharacterAppearanceMode = 'Cloth';
        DialogInventoryOffset = 0;
        AppearanceMenuBuild(Player, g);
        return JSON.stringify({ count: DialogInventory.length, mode: CharacterAppearanceMode, buildMs: Math.round((performance.now() - t0) * 100) / 100 });
      })()`),
    );
    let warmWait = null;
    let openWaitMs = null;
    if (warm) {
      const start = Date.now();
      let last = null;
      let lastProgress = null;
      let lastProgressAt = Date.now();
      let page0LoadedAtMs = null;
      while (Date.now() - start < WARM_WAIT_MS) {
        last = JSON.parse(await evaluate(VISIBLE_PREVIEW_EXPR(0)));
        const stats = last.warmup && last.warmup.stats ? last.warmup.stats : null;
        if (page0LoadedAtMs == null && last.ok && last.visible > 0 && last.loaded >= last.visible) {
          page0LoadedAtMs = Date.now() - start;
        }
        const pending = stats ? (stats.pending || 0) + (stats.selectionPending || 0) : null;
        const progressed = stats ? (stats.warmed || 0) + (stats.skippedExisting || 0) + (stats.skippedBudget || 0) : 0;
        const done = stats ? (stats.loaded || 0) + (stats.failed || 0) : 0;
        const settled = stats ? done >= (stats.warmed || 0) : false;
        const activity = stats ? `${stats.warmed || 0}/${stats.loaded || 0}/${stats.failed || 0}/${stats.selectionPending || 0}/${stats.pending || 0}` : 'none';
        if (activity !== lastProgress) {
          lastProgress = activity;
          lastProgressAt = Date.now();
        }
        if (stats && stats.unavailable) {
          warmWait = { waitedMs: Date.now() - start, page0LoadedAtMs, pending, progressed, done, timedOut: false, stalled: false, unsupported: true, stats };
          break;
        }
        if (pending === 0 && settled && (progressed > 0 || done > 0)) {
          warmWait = { waitedMs: Date.now() - start, page0LoadedAtMs, pending, progressed, done, timedOut: false, stalled: false, stats };
          break;
        }
        if (Date.now() - lastProgressAt >= WARM_STALL_MS) {
          warmWait = { waitedMs: Date.now() - start, page0LoadedAtMs, pending, progressed, done, timedOut: false, stalled: true, stats };
          break;
        }
        await sleep(200);
      }
      if (!warmWait) {
        last = JSON.parse(await evaluate(VISIBLE_PREVIEW_EXPR(0)));
        warmWait = { waitedMs: Date.now() - start, page0LoadedAtMs, timedOut: true, stalled: false, stats: last.warmup ? last.warmup.stats : null };
      }
    } else {
      // Warm-off: wait for the game's own Cloth-open page-0 previews to finish
      // loading (bounded) so the visible-page baseline is comparable.
      const start = Date.now();
      let last = null;
      while (Date.now() - start < WARM_STALL_MS) {
        last = JSON.parse(await evaluate(VISIBLE_PREVIEW_EXPR(0)));
        if (last.ok && last.visible > 0 && last.loaded >= last.visible) break;
        await sleep(50);
      }
      openWaitMs = Date.now() - start;
    }
    for (const offset of [0, 9, 18]) {
      const before = JSON.parse(await evaluate(VISIBLE_PREVIEW_EXPR(offset)));
      const measure = JSON.parse(await evaluate(VISIBLE_PREVIEW_MEASURE_EXPR(offset), true));
      pages[offset] = { before, measure };
    }
    return {
      label,
      warm,
      open,
      openWaitMs,
      warmWait,
      pages,
      errorCount: game.consoleLines.filter((line) => line.type === 'exception' || line.type === 'error').length,
    };
  } finally {
    game.close();
  }
}

function fmt(v) {
  return v === null || v === undefined ? 'n/a' : Number(v).toFixed(2);
}

function printComparison(comparison) {
  const a = comparison.v14;
  const b = comparison.v15;
  console.log('\nEquip flow (R135 AppearanceClick sequence, median ms; n samples per step):');
  const rows = [
    ['allow', 'InventoryAllow'],
    ['setItem', 'CharacterAppearanceSetItem'],
    ['refresh', 'CharacterRefresh'],
    ['build', 'DialogInventoryBuild'],
    ['preview', 'AppearancePreviewBuild'],
    ['menu', 'AppearanceMenuBuild'],
    ['total', 'TOTAL'],
  ];
  for (const [scenarioKey, scenarioLabel] of [
    ['equipCold', 'cold/warming-active'],
    ['equipWarm', 'after warm wait'],
  ]) {
    const sa = a[scenarioKey] && a[scenarioKey].summary ? a[scenarioKey].summary : {};
    const sb = b[scenarioKey] && b[scenarioKey].summary ? b[scenarioKey].summary : {};
    console.log(`-- ${scenarioLabel}`);
    for (const [key, name] of rows) {
      const va = sa[key] ? sa[key].median : null;
      const vb = sb[key] ? sb[key].median : null;
      const ratio = va && vb ? (vb / va).toFixed(2) + 'x' : 'n/a';
      console.log(`   ${name.padEnd(28)} v1.4 ${fmt(va).padStart(8)}  v1.5 ${fmt(vb).padStart(8)}  v1.5/v1.4 ${ratio}`);
    }
  }
  console.log('\nDialog item-grid / struggle-apply workload (median ms):');
  const da = a.dialogGrid && a.dialogGrid.summary ? a.dialogGrid.summary : {};
  const db = b.dialogGrid && b.dialogGrid.summary ? b.dialogGrid.summary : {};
  for (const [key, name] of [
    ['build', 'DialogInventoryBuild'],
    ['disallowLoop', 'InventoryDisallow x items'],
    ['remove', 'InventoryRemove'],
    ['wear', 'InventoryWear'],
    ['refresh', 'CharacterRefresh'],
    ['rebuild', 'DialogInventoryBuild after'],
    ['total', 'TOTAL'],
  ]) {
    const va = da[key] ? da[key].median : null;
    const vb = db[key] ? db[key].median : null;
    console.log(`   ${name.padEnd(28)} v1.4 ${fmt(va).padStart(8)}  v1.5 ${fmt(vb).padStart(8)}`);
  }
  console.log('\nMenu steps (median ms, n):');
  for (const key of Object.keys(a.steps || {})) {
    if (!a.steps[key] || a.steps[key].ok !== true) continue;
    const sa = a.steps[key];
    const sb = b.steps[key] && b.steps[key].ok === true ? b.steps[key] : null;
    console.log(
      `   ${key.padEnd(28)} v1.4 ${fmt(sa.median).padStart(8)} (${sa.n})  v1.5 ${sb ? fmt(sb.median).padStart(8) : 'n/a'} (${sb ? sb.n : 0})`,
    );
  }
}

async function main() {
  if (!fs.existsSync(V15_PATH)) throw new Error(`v1.5 candidate artifact not found: ${V15_PATH}`);
  const v14 = readBaseline();
  const v15 = fs.readFileSync(V15_PATH, 'utf8');
  const sha256 = (text) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
  const artifacts = {
    v14: { bytes: Buffer.byteLength(v14, 'utf8'), sha256: sha256(v14) },
    v15: { bytes: Buffer.byteLength(v15, 'utf8'), sha256: sha256(v15) },
  };
  console.log('BCO v1.5 live R135 equip/responsiveness comparison (headless Chrome, real R135 page, NOT logged in, synthetic player).');
  console.log('This is not logged-in gameplay, not a real user session and not a real FPS/heap/gameplay-frame-time measurement.');
  console.log(`v1.4 baseline: git ${V14_REF} dist/bco.user.js (${Buffer.byteLength(v14)} bytes) or BCO_V14_ARTIFACT`);
  console.log(`v1.5 candidate: ${path.relative(ROOT, V15_PATH)} (${Buffer.byteLength(v15)} bytes)`);
  console.log(`browser: ${BROWSER || 'not found'}; equip samples: ${APPLY_SAMPLES}; gap: ${APPLY_GAP_MS} ms; warm wait: ${WARM_WAIT_MS} ms`);

  const startedAt = new Date().toISOString();
  const out = {
    startedAt,
    url: LIVE_URL,
    browser: BROWSER,
    settings: {
      samples: APPLY_SAMPLES,
      gapMs: APPLY_GAP_MS,
      warmWaitMs: WARM_WAIT_MS,
      warmStallMs: WARM_STALL_MS,
      simulateInput: SIMULATE_INPUT,
    },
    artifacts,
    comparison: {},
    warmingBenefit: null,
  };
  out.comparison.v14 = await runComparison('v14', v14);
  out.comparison.v15 = await runComparison('v15', v15);
  printComparison(out.comparison);

  if (!SKIP_WARMING_PROBE) {
    console.log('\nWarming benefit probe (v1.5 candidate warm-off vs warm-on, fresh pages)...');
    out.warmingBenefit = {
      candidateWarmOff: await runWarmingSession('v15-warm-off', v15, false),
      candidateWarmOn: await runWarmingSession('v15-warm-on', v15, true),
    };
    for (const key of ['candidateWarmOff', 'candidateWarmOn']) {
      const r = out.warmingBenefit[key];
      console.log(`-- ${key}: errors=${r.errorCount} warmWaitMs=${r.warmWait ? r.warmWait.waitedMs : 0} openBuildMs=${r.open.buildMs}`);
      for (const offset of ['0', '9', '18']) {
        const p = r.pages[offset];
        console.log(
          `   page offset=${offset}: visible=${p.before.visible} loadedBefore=${p.measure.loadedBefore} ` +
            `loadedAfter=${p.measure.loadedAfter} drawMs=${p.measure.drawMs} ` +
            `timeToVisibleLoadedMs=${p.measure.timeToVisibleLoadedMs}` +
            `${p.measure.drawError ? ` drawError=${p.measure.drawError}` : ''}`,
        );
      }
    }
  }

  out.finishedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(out, null, 2));
  console.log(`\nWrote ${path.relative(ROOT, OUT_PATH).replace(/\\/g, '/')}`);
}

main().catch((error) => {
  console.error('benchmark-live-v15 failed:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
