#!/usr/bin/env node
/**
 * BCO focused other-player helper cache benchmark harness.
 *
 * Measures the shared "InventoryAllow" helper validation path on the live R135
 * page in headless Chrome (CDP), NOT logged in, with a seeded synthetic player
 * and a seeded synthetic online target. It covers the v1.7.0 helper cache target
 * and, with BCO_V17_EXTRA=1, the v1.7.1 real BodyHands hit and cold helper-miss
 * probes.
 *
 * Evidence level: headless Chrome on the live R135 page with synthetic player
 * and synthetic online target, not logged-in gameplay, not a real user session,
 * not the real struggle minigame and not real addons. Every number is local
 * main-thread script execution time; network and server latency are excluded.
 * The scripted benches do not call network functions; ambient wrapped
 * `ServerSend` calls from the live page (if any) are counted in `integrity.network`.
 *
 * Usage:
 *   BCO_V17_VARIANTS='plain=none;v1.6.1=git:f75b40f;candidate=file:dist/bco.user.js' \
 *   BCO_V17_SAMPLES=12 BCO_V17_FRAMES=120 BCO_V17_OUT=/tmp/bco-v17-raw.json \
 *   node scripts/benchmark-live-v17.mjs
 *
 * Environment:
 *   BCO_BROWSER        Chrome/Edge executable path (auto-detected)
 *   BCO_V17_VARIANTS   ';'-separated specs: name=none, name=git:<ref>[:path], name=file:<path>
 *                      (default: plain=none;v1.6.1=git:f75b40f;candidate=file:dist/bco.user.js)
 *   BCO_V17_OUT        raw JSON output path (default OS temp / bco-v17-raw.json)
 *   BCO_V17_SAMPLES    helper-loop/apply samples (default 12; 3..30)
 *   BCO_V17_GAP_MS     pause between samples (default 50 ms; 0..3000)
 *   BCO_V17_FRAMES     StruggleMinigameWasInterrupted frames per sample (default 120; 20..600)
 *   BCO_V17_EXTRA      '1' adds focused v1.7.1 BodyHands-helper and cold-miss loops
 *   BCO_V17_EXTRA_ONLY '1' runs only the focused v1.7.1 loops (requires BCO_V17_EXTRA=1)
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

function readIntEnv(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

const SAMPLES = readIntEnv('BCO_V17_SAMPLES', 12, 3, 30);
const GAP_MS = readIntEnv('BCO_V17_GAP_MS', 50, 0, 3000);
const FRAMES = readIntEnv('BCO_V17_FRAMES', 120, 20, 600);
const EXTRA = process.env.BCO_V17_EXTRA === '1';
const EXTRA_ONLY = EXTRA && process.env.BCO_V17_EXTRA_ONLY === '1';
const DEFAULT_VARIANTS = 'plain=none;v1.6.1=git:f75b40f;candidate=file:dist/bco.user.js';
const VARIANTS_SPEC = process.env.BCO_V17_VARIANTS || DEFAULT_VARIANTS;
const OUT_PATH = process.env.BCO_V17_OUT
  ? path.resolve(ROOT, process.env.BCO_V17_OUT)
  : path.join(os.tmpdir(), 'bco-v17-raw.json');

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

const WRAP_NAMES = [
  'InventoryAllow',
  'InventoryDisallow',
  'InventoryReplaceAppearance',
  'CharacterLoadEffect',
  'PoseRefresh',
  'CharacterRefresh',
  'InventoryWear',
  'InventoryRemove',
  'DialogInventoryBuild',
  'DialogInventorySort',
  'AssetGetAllAppearanceForCharacter',
  'StruggleMinigameWasInterrupted',
  'ChatRoomPublishAction',
  'ServerSend',
];

function parseVariants(spec) {
  const variants = [];
  for (const rawPart of spec.split(';')) {
    const part = rawPart.trim();
    if (!part) continue;
    const eq = part.indexOf('=');
    if (eq < 0) {
      variants.push({ name: part, kind: 'none', source: null });
      continue;
    }
    const name = part.slice(0, eq).trim();
    const rhs = part.slice(eq + 1).trim();
    if (rhs === 'none' || rhs === '') {
      variants.push({ name, kind: 'none', source: null });
      continue;
    }
    if (rhs.startsWith('git:')) {
      const rest = rhs.slice(4);
      const colon = rest.indexOf(':');
      const ref = colon >= 0 ? rest.slice(0, colon) : rest;
      const file = colon >= 0 ? rest.slice(colon + 1) : 'dist/bco.user.js';
      const res = spawnSync('git', ['show', `${ref}:${file}`], {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
      });
      if (res.status !== 0 || !res.stdout) {
        throw new Error(`Could not read ${ref}:${file} with git show: ${res.stderr || 'not found'}`);
      }
      variants.push({ name, kind: 'git', label: `${ref}:${file}`, source: res.stdout });
      continue;
    }
    if (rhs.startsWith('file:')) {
      const file = rhs.slice(5);
      const resolved = path.resolve(ROOT, file);
      if (!fs.existsSync(resolved)) throw new Error(`Variant file not found: ${resolved}`);
      variants.push({ name, kind: 'file', label: file, source: fs.readFileSync(resolved, 'utf8') });
      continue;
    }
    throw new Error(`Unsupported variant spec: ${part}`);
  }
  if (variants.length === 0) throw new Error('No variants configured');
  return variants;
}

/** Launch headless Chrome on the live R135 page and wait for Character/Login. */
async function openLiveGame() {
  if (!BROWSER) {
    throw new Error('No Chrome/Edge browser found. Set BCO_BROWSER to a Chromium executable.');
  }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bco-live17-'));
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
    for (let i = 0; i < 5; i++) {
      try {
        fs.rmSync(profile, { recursive: true, force: true });
        break;
      } catch {
        // Chrome may still hold profile files briefly.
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
    let browserVersion = null;
    try {
      const v = await send('Browser.getVersion');
      browserVersion = v.product || null;
    } catch {
      browserVersion = null;
    }
    return { evaluate, send, consoleLines, browserVersion, close: cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

const INSTALL_WRAPPERS_EXPR = `(() => {
  const names = ${JSON.stringify(WRAP_NAMES)};
  window.__benchBase = {};
  const origFns = {};
  for (const name of names) {
    const orig = window[name];
    if (typeof orig !== 'function') continue;
    origFns[name] = orig;
  }
  window.__origGameFns = {
    loadEffect: origFns.CharacterLoadEffect || window.CharacterLoadEffect,
    poseRefresh: origFns.PoseRefresh || window.PoseRefresh,
    replace: origFns.InventoryReplaceAppearance || window.InventoryReplaceAppearance,
    allow: origFns.InventoryAllow || window.InventoryAllow,
    disallow: origFns.InventoryDisallow || window.InventoryDisallow,
    refresh: origFns.CharacterRefresh || window.CharacterRefresh
  };
  for (const name of names) {
    const orig = origFns[name];
    if (typeof orig !== 'function') continue;
    const rec = { calls: 0, totalMs: 0, maxMs: 0 };
    window.__benchBase[name] = rec;
    const wrapped = function () {
      const t0 = performance.now();
      try {
        return orig.apply(this, arguments);
      } finally {
        const dt = performance.now() - t0;
        rec.calls += 1;
        rec.totalMs += dt;
        if (dt > rec.maxMs) rec.maxMs = dt;
      }
    };
    try { Object.defineProperty(wrapped, 'name', { value: name }); } catch (e) {}
    window[name] = wrapped;
  }
  return JSON.stringify({ wrapped: Object.keys(window.__benchBase), missing: names.filter((n) => !(n in window.__benchBase)), count: Object.keys(window.__benchBase).length });
})()`;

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

const PAGE_LIBRARY = `window.__v17 = (() => {
  const round3 = (v) => Math.round(v * 1000) / 1000;
  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function resetBase() {
    for (const rec of Object.values(window.__benchBase)) {
      rec.calls = 0;
      rec.totalMs = 0;
      rec.maxMs = 0;
    }
  }

  function readBase() {
    const base = {};
    for (const [name, rec] of Object.entries(window.__benchBase)) {
      base[name] = { calls: rec.calls, totalMs: rec.totalMs };
    }
    return { base };
  }

  function diffBase(start) {
    const now = readBase();
    const out = { base: {} };
    for (const name of Object.keys(now.base)) {
      const a = start.base[name] || { calls: 0, totalMs: 0 };
      out.base[name] = {
        calls: now.base[name].calls - a.calls,
        totalMs: round3(now.base[name].totalMs - a.totalMs)
      };
    }
    return out;
  }

  function helperState() {
    const h = CharacterLoadSimple('InventoryAllow');
    const copyMapping = (m) => {
      if (!m || typeof m !== 'object') return m;
      const out = {};
      for (const k of Object.keys(m)) out[k] = Array.isArray(m[k]) ? m[k].slice() : m[k];
      return out;
    };
    return {
      appearanceLength: h && Array.isArray(h.Appearance) ? h.Appearance.length : -1,
      effect: h && Array.isArray(h.Effect) ? h.Effect.slice() : h ? h.Effect : null,
      attribute: h && Array.isArray(h.Attribute) ? h.Attribute.slice() : h ? h.Attribute : null,
      allowedActivePoseMapping: h ? copyMapping(h.AllowedActivePoseMapping) : null,
      poseMapping: h && h.PoseMapping && typeof h.PoseMapping === 'object' ? Object.assign({}, h.PoseMapping) : h ? h.PoseMapping : null
    };
  }

  async function targetSetup() {
    try {
      try {
        const chatWrapper = document.getElementById('chat-room-wrapper');
        if (chatWrapper) chatWrapper.style.display = 'none';
      } catch (e) {}
      if (typeof CharacterAppearanceLoadCharacter === 'function') {
        const maybe = CharacterAppearanceLoadCharacter(Player);
        if (maybe && typeof maybe.then === 'function') await maybe;
      }
      try { if (typeof ScreenIsLoadingPromise !== 'undefined') await ScreenIsLoadingPromise; } catch (e) {}
      await sleep(60);
      AppearanceUseCharacterInPreviewsSetting = false;

      let T = window.__benchTarget;
      if (!T) {
        T = CharacterCreate('Female3DCG', 'online', 'BCO-TARGET');
        T.Name = 'BCO Target'; T.Nickname = 'BCO Target'; T.MemberNumber = 67890;
        T.AccountName = 'bco_target'; T.CharacterID = 'BCO-TARGET'; T.LabelColor = '#00bb00';
        T.Crafting = []; T.Inventory = []; T.WhiteList = []; T.BlackList = []; T.FriendList = []; T.GhostList = [];
        T.SavedExpressions = [null, null, null, null, null]; T.SavedColors = [];
        T.Ownership = null; T.Lovership = []; T.Lover = ''; T.Title = 'None'; T.Description = '';
        T.Reputation = []; T.Skill = []; T.ExtensionSettings = {}; T.ConfiscatedItems = [];
        T.RecentlyUsedMapElements = []; T.LastMapData = undefined; T.LastChatRoom = null;
        T.Difficulty = { Level: 0, LastChange: 0 }; T.Creation = Date.now() - 100 * 86400000;
        T.PrivateCharacter = []; T.ItemPermission = 2; T.AllowedInteractions = 2; T.Owner = ''; T.Money = 0; T.Log = [];
        T.OnlineSharedSettings = { ItemsAffectExpressions: false, BlockBodyCosplay: false, LockTimerLimit: 0, DisablePickingLocksOnSelf: false, AllowRename: true };
        T.GraphicsSettings = {}; T.GameplaySettings = {}; T.ArousalSettings = {}; T.RestrictionSettings = {}; T.ImmersionSettings = {}; T.ChatSettings = {};
        const origRandom = Math.random;
        let seed = 0x7a27e7;
        Math.random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
        try { CharacterAppearanceFullRandom(T, false, false); } finally { Math.random = origRandom; }
        window.__benchTarget = T;
      }

      // Dress the target with real assets that carry effects and attributes when possible.
      const realProps = { effectsAdded: 0, attributesAdded: 0, names: [] };
      const assetList = typeof Asset !== 'undefined' && Array.isArray(Asset) ? Asset : [];
      const eligiblePropAsset = (a) => a && a.Enable !== false && a.Wear !== false && !a.IsLock
        && a.Group && a.Group.Family === T.AssetFamily && a.Group.IsAppearance()
        && a.Group.AllowNone === true && typeof a.Name === 'string' && typeof a.Group.Name === 'string'
        && !['Cloth', 'ClothLower', 'ClothOuter'].includes(a.Group.Name);
      const usedPropGroups = new Set();
      const tryWearProp = (a) => {
        try {
          const made = InventoryWear(T, a.Name, a.Group.Name, 'Default', undefined, undefined, undefined, false);
          if (made) {
            realProps.names.push(a.Group.Name + '/' + a.Name);
            usedPropGroups.add(a.Group.Name);
            return true;
          }
        } catch (e) {}
        return false;
      };
      for (const a of assetList) {
        if (realProps.effectsAdded >= 2) break;
        if (!eligiblePropAsset(a) || usedPropGroups.has(a.Group.Name)) continue;
        if (!Array.isArray(a.Effect) || a.Effect.length === 0) continue;
        if (tryWearProp(a)) realProps.effectsAdded += 1;
      }
      for (const a of assetList) {
        if (realProps.attributesAdded >= 2) break;
        if (!eligiblePropAsset(a) || usedPropGroups.has(a.Group.Name)) continue;
        if (!Array.isArray(a.Attribute) || a.Attribute.length === 0) continue;
        if (tryWearProp(a)) realProps.attributesAdded += 1;
      }

      // Prefer Cloth (many free assets), then other appearance groups with enough usable assets.
      const groups = [];
      const cloth = AssetGroup.find((g) => g.Name === 'Cloth');
      if (cloth) groups.push(cloth);
      for (const g of AssetGroup) {
        if (g.Name === 'Cloth' || !g.IsAppearance()) continue;
        groups.push(g);
      }
      let chosenGroup = null;
      let usable = [];
      let usableNames = [];
      let rejected = 0;
      for (const g of groups) {
        const assets = Asset.filter((a) => a.Group === g && a.Group.Family === T.AssetFamily && a.Wear !== false && a.Enable !== false);
        if (assets.length < 3) continue;
        const okAssets = [];
        let bad = 0;
        for (const a of assets) {
          let ok = false;
          try { ok = InventoryAllow(T, a, undefined, false) === true; } catch (e) { ok = false; }
          if (ok) okAssets.push(a); else bad += 1;
        }
        if (okAssets.length >= 3) {
          chosenGroup = g;
          usable = okAssets;
          usableNames = okAssets.map((a) => a.Name);
          rejected = bad;
          break;
        }
      }
      if (!chosenGroup || usable.length < 3) {
        throw new Error('Could not find an appearance group with at least 3 usable assets for target');
      }

      // Keep target empty in the chosen group so adding an item is always a clean add path.
      T._Appearance = T.Appearance.filter((item) => item.Asset.Group.Name !== chosenGroup.Name);

      // Report helper-relevant target items and ensure pose-related inputs exist.
      const relevant = T.Appearance;
      const countProp = (item, prop) => {
        try {
          const v = InventoryGetItemProperty(item, prop);
          return Array.isArray(v) ? v.length : v ? 1 : 0;
        } catch (e) { return 0; }
      };
      const countItems = () => {
        let allowPose = 0; let setPose = 0; let effects = 0; let attrs = 0;
        for (const item of T.Appearance) {
          if (countProp(item, 'AllowActivePose') > 0) allowPose += 1;
          if (countProp(item, 'SetPose') > 0) setPose += 1;
          if (countProp(item, 'Effect') > 0) effects += 1;
          if (countProp(item, 'Attribute') > 0) attrs += 1;
        }
        return { allowPose, setPose, effects, attrs };
      };
      const beforeSynthetic = countItems();
      const host = T.Appearance.find((item) => item && item.Asset && item.Asset.Group && item.Asset.Group.Name !== chosenGroup.Name) || T.Appearance[0];
      let syntheticPose = false;
      let syntheticEffect = false;
      let syntheticAttribute = false;
      if (beforeSynthetic.allowPose === 0 && host) {
        if (!host.Property || typeof host.Property !== 'object') host.Property = {};
        const poseNames = [];
        if (typeof PoseRecord !== 'undefined' && PoseRecord.BaseUpper) poseNames.push('BaseUpper');
        if (typeof PoseRecord !== 'undefined' && PoseRecord.BaseLower) poseNames.push('BaseLower');
        if (poseNames.length === 0) {
          const list = (typeof PoseFemale3DCG !== 'undefined' && Array.isArray(PoseFemale3DCG)) ? PoseFemale3DCG : [];
          for (const p of list.slice(0, 2)) if (p && p.Name) poseNames.push(p.Name);
        }
        if (poseNames.length > 0) {
          host.Property.AllowActivePose = poseNames.slice();
          let setNames = [];
          if (typeof PoseFemale3DCG !== 'undefined' && Array.isArray(PoseFemale3DCG)) {
            const lower = PoseFemale3DCG.find((p) => p && p.Category === 'BodyLower' && p.Name && p.Name !== 'BaseLower');
            if (lower) setNames = [lower.Name];
          }
          if (setNames.length > 0) host.Property.SetPose = setNames;
          syntheticPose = true;
        }
      }
      if (beforeSynthetic.effects === 0 && host) {
        if (!host.Property || typeof host.Property !== 'object') host.Property = {};
        host.Property.Effect = ['Lifted'];
        syntheticEffect = true;
      }
      if (beforeSynthetic.attrs === 0 && host) {
        if (!host.Property || typeof host.Property !== 'object') host.Property = {};
        host.Property.Attribute = ['IsChestHarness'];
        syntheticAttribute = true;
      }

      // Initialize target derived state through the real game functions (outside timed benches).
      CharacterRefresh(T, false, false);
      window.__benchTarget = T;
      window.__benchGroup = chosenGroup;
      window.__benchUsable = usable;
      window.__benchUsableNames = usableNames;

      const afterSynthetic = countItems();
      return {
        ok: true,
        group: chosenGroup.Name,
        usableCount: usable.length,
        rejectedCount: rejected,
        usableSample: usableNames.slice(0, 8),
        target: {
          characterID: T.CharacterID,
          memberNumber: T.MemberNumber,
          isPlayer: T.IsPlayer(),
          appearance: T.Appearance.length,
          effect: Array.isArray(T.Effect) ? T.Effect.slice() : T.Effect,
          attribute: Array.isArray(T.Attribute) ? T.Attribute.slice() : T.Attribute,
          poseMapping: Object.assign({}, T.PoseMapping),
          allowedActivePoseMapping: JSON.parse(JSON.stringify(T.AllowedActivePoseMapping || {}))
        },
        helperRelevant: {
          items: T.Appearance.length,
          beforeSynthetic,
          effectItems: afterSynthetic.effects,
          attrItems: afterSynthetic.attrs,
          allowPoseItems: afterSynthetic.allowPose,
          setPoseItems: afterSynthetic.setPose,
          syntheticPose,
          syntheticEffect,
          syntheticAttribute,
          realPropNames: realProps.names
        }
      };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1400) };
    }
  }

  async function helperLoopBench(samples, gapMs) {
    try {
      const T = window.__benchTarget;
      const assets = window.__benchUsable || [];
      if (!T || assets.length === 0) throw new Error('Target setup missing');

      const expected = InventoryAllow(T, assets[0], undefined, false);
      resetBase();
      const start = readBase();
      const times = [];
      const results = [];
      let digestStable = true;
      let firstDigest = null;
      for (let i = 0; i < samples; i++) {
        const a = assets[(i * 7 + 3) % assets.length];
        const t0 = performance.now();
        const res = InventoryAllow(T, a, undefined, false);
        const dt = performance.now() - t0;
        times.push(dt);
        results.push(res);
        const digest = JSON.stringify(helperState());
        if (firstDigest === null) firstDigest = digest;
        else if (digest !== firstDigest) digestStable = false;
        if (i < samples - 1 && gapMs > 0) await sleep(gapMs);
      }
      const d = diffBase(start);

      let digestMatchesBase = false;
      let baseDigestError = null;
      try {
        const h = CharacterLoadSimple('InventoryAllow');
        const before = JSON.stringify(helperState());
        if (typeof window.__origGameFns.loadEffect === 'function') window.__origGameFns.loadEffect(h);
        if (typeof window.__origGameFns.poseRefresh === 'function') window.__origGameFns.poseRefresh(h);
        const after = JSON.stringify(helperState());
        digestMatchesBase = before === after;
      } catch (e) {
        baseDigestError = String(e && e.stack || e).slice(0, 700);
      }

      return {
        ok: true,
        samples,
        times: { samples: times },
        results,
        expected,
        allExpected: results.every((r) => r === expected),
        digestStable,
        helperDigest: firstDigest ? JSON.parse(firstDigest) : null,
        digestMatchesBase,
        baseDigestError,
        counters: d
      };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1400) };
    }
  }

  async function struggleBench(frames, samples, gapMs) {
    const T = window.__benchTarget;
    const group = window.__benchGroup;
    const assets = window.__benchUsable || [];
    if (!T || !group || assets.length === 0) {
      return { ok: false, error: 'Target setup missing' };
    }
    const saved = {
      prev: StruggleProgressPrevItem,
      next: StruggleProgressNextItem,
      minigame: StruggleProgressCurrentMinigame,
      focus: T.FocusGroup,
      playerEffect: Player.Effect
    };
    let result;
    try {
      const asset = assets[0];
      const nextItem = {
        Asset: asset,
        Property: {},
        Color: Array.isArray(asset.DefaultColor) ? asset.DefaultColor.slice() : [],
        Difficulty: 0
      };
      StruggleProgressPrevItem = null;
      StruggleProgressNextItem = nextItem;
      StruggleProgressCurrentMinigame = 'Strength';
      T.FocusGroup = null;
      T._Appearance = T.Appearance.filter((item) => item.Asset.Group.Name !== group.Name);

      const canInteractBefore = Player.CanInteract();
      if (!canInteractBefore) {
        Player.Effect = (Array.isArray(Player.Effect) ? Player.Effect : []).filter((e) => e !== 'Block');
      }
      const canInteractAfter = Player.CanInteract();
      if (!canInteractAfter) {
        throw new Error('Player.CanInteract() is still false after clearing Block');
      }

      const warmupInterrupted = StruggleMinigameWasInterrupted(T);
      if (warmupInterrupted !== false) {
        throw new Error('StruggleMinigameWasInterrupted returned true on warmup; group/asset/focus state is interrupting');
      }

      resetBase();
      const start = readBase();
      const times = [];
      let allFalse = true;
      let interruptedFrames = 0;
      for (let s = 0; s < samples; s++) {
        const t0 = performance.now();
        for (let f = 0; f < frames; f++) {
          const interrupted = StruggleMinigameWasInterrupted(T);
          if (interrupted !== false) {
            allFalse = false;
            interruptedFrames += 1;
            break;
          }
        }
        times.push(performance.now() - t0);
        if (s < samples - 1 && gapMs > 0) await sleep(gapMs);
      }
      const d = diffBase(start);
      result = {
        ok: true,
        samples,
        frames,
        times: { samples: times },
        allFalse,
        interruptedFrames,
        warmupInterrupted,
        canInteractBefore,
        canInteractAfter,
        nextAsset: asset.Name,
        group: group.Name,
        counters: d
      };
    } catch (e) {
      result = { ok: false, error: String(e && e.stack || e).slice(0, 1400) };
    } finally {
      try {
        StruggleProgressPrevItem = saved.prev;
        StruggleProgressNextItem = saved.next;
        StruggleProgressCurrentMinigame = saved.minigame;
        T.FocusGroup = saved.focus;
        Player.Effect = saved.playerEffect;
      } catch (e) {
        if (result && result.ok) {
          result.ok = false;
          result.error = 'Failed to restore struggle globals: ' + String(e);
        }
      }
    }
    return result;
  }

  async function applyBench(samples, gapMs) {
    try {
      const T = window.__benchTarget;
      const g = window.__benchGroup;
      const assets = window.__benchUsable || [];
      if (!T || !g || assets.length === 0) throw new Error('Target setup missing');
      const times = {
        buildBefore: [], disallowLoop: [], remove: [], wear: [], refresh: [], rebuild: [], total: []
      };
      const picks = [];
      const refreshCalls = [];
      let verified = true;
      let skill = 0;
      try { if (typeof SkillGetWithRatio === 'function') skill = SkillGetWithRatio(Player, 'Bondage'); } catch (e) { skill = 0; }
      resetBase();
      const start = readBase();
      for (let i = 0; i < samples; i++) {
        const cur = InventoryGet(T, g.Name);
        let next = assets[(i * 5 + 1) % assets.length];
        if (cur && cur.Asset === next && assets.length > 1) next = assets[(i * 5 + 2) % assets.length];
        const refreshBefore = window.__benchBase.CharacterRefresh ? window.__benchBase.CharacterRefresh.calls : 0;
        const t0 = performance.now();
        DialogInventoryBuild(T, g, false, false, false);
        const t1 = performance.now();
        const count = Math.min(20, DialogInventory.length);
        for (let k = 0; k < count; k++) InventoryDisallow(T, DialogInventory[k].Asset);
        const t2 = performance.now();
        InventoryRemove(T, g.Name, false);
        const t3 = performance.now();
        InventoryWear(T, next.Name, g.Name, 'Default', skill, Player.MemberNumber, null, false);
        const t4 = performance.now();
        CharacterRefresh(T, true, true);
        const t5 = performance.now();
        DialogInventoryBuild(T, g);
        const t6 = performance.now();
        const refreshAfter = window.__benchBase.CharacterRefresh ? window.__benchBase.CharacterRefresh.calls : 0;
        times.buildBefore.push(t1 - t0);
        times.disallowLoop.push(t2 - t1);
        times.remove.push(t3 - t2);
        times.wear.push(t4 - t3);
        times.refresh.push(t5 - t4);
        times.rebuild.push(t6 - t5);
        times.total.push(t6 - t0);
        refreshCalls.push(refreshAfter - refreshBefore);
        picks.push(next.Name);
        const worn = InventoryGet(T, g.Name);
        if (!worn || worn.Asset !== next) verified = false;
        if (i < samples - 1 && gapMs > 0) await sleep(gapMs);
      }
      const d = diffBase(start);
      return { ok: true, samples, times, picks, refreshCalls, verified, dialogCount: DialogInventory.length, counters: d };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1400) };
    }
  }

  async function prepareBodyHandsTarget() {
    const T = window.__benchTarget;
    if (!T) throw new Error('Target setup missing');
    const assetList = Array.isArray(Asset) ? Asset : [];
    const isWearable = (a) => a && a.Enable !== false && a.Wear !== false && !a.IsLock
      && a.Group && a.Group.Family === T.AssetFamily && a.Group.IsAppearance();
    const getProp = (a, key) => {
      if (!a) return undefined;
      if (Array.isArray(a[key])) return a[key];
      if (a.Property && Array.isArray(a.Property[key])) return a.Property[key];
      return undefined;
    };
    const isMittAsset = (a) => a && a.Group && a.Group.Name === 'ItemHands'
      && a.Group.Family === T.AssetFamily && a.Enable !== false
      && (getProp(a, 'SetPose') || []).includes('TapedHands');
    const isCoatAsset = (a) => a && a.Group && a.Group.IsAppearance()
      && a.Group.Family === T.AssetFamily && a.Enable !== false
      && (getProp(a, 'AllowActivePose') || []).includes('TapedHands');
    const mitt = assetList.find((a) => isMittAsset(a) && a.Name === 'FuturisticMittens')
      || assetList.find(isMittAsset);
    const coat = assetList.find((a) => isCoatAsset(a) && a.Name === 'Transparentraincoat')
      || assetList.find(isCoatAsset);
    if (!mitt || !coat) {
      throw new Error('Real BodyHands asset pair not found; ' + JSON.stringify({ family: T.AssetFamily, mitt: !!mitt, coat: !!coat }).slice(0, 300));
    }
    const mittItem = InventoryWear(T, mitt.Name, mitt.Group.Name, 'Default', undefined, undefined, undefined, false);
    const coatItem = InventoryWear(T, coat.Name, coat.Group.Name, 'Default', undefined, undefined, undefined, false);
    if (!mittItem || !coatItem) throw new Error('Could not wear real BodyHands asset pair');
    const blocked = new Set([mitt.Group.Name, coat.Group.Name]);
    const candidateGroups = [];
    const feet = AssetGroup.find((g) => g && g.Name === 'ItemFeet');
    if (feet) candidateGroups.push(feet);
    for (const g of AssetGroup) {
      if (g && g.IsAppearance() && !blocked.has(g.Name) && g !== feet) candidateGroups.push(g);
    }
    let group = null;
    let usable = [];
    for (const g of candidateGroups) {
      const assets = assetList.filter((a) => a && isWearable(a) && a.Group === g);
      if (assets.length === 0) continue;
      const ok = [];
      for (const a of assets) {
        try { if (InventoryAllow(T, a, undefined, false) === true) ok.push(a); } catch (e) {}
        if (ok.length >= 3) break;
      }
      if (ok.length > 0) { group = g; usable = ok; break; }
    }
    if (!group || usable.length === 0) throw new Error('No usable candidate asset with BodyHands pair');
    try { InventoryRemove(T, group.Name, false); } catch (e) {}
    return { T, mitt, coat, group, usable };
  }

  async function bodyHandsBench(samples, gapMs) {
    try {
      const prep = await prepareBodyHandsTarget();
      const { T, mitt, coat, group, usable } = prep;
      InventoryAllow(T, usable[0], undefined, false);
      const h = CharacterLoadSimple('InventoryAllow');
      const bodyHands = h && h.PoseMapping ? (h.PoseMapping.BodyHands || null) : null;
      resetBase();
      const start = readBase();
      const times = [];
      const results = [];
      const sampleBodyHands = [];
      let digestStable = true;
      let firstDigest = null;
      for (let i = 0; i < samples; i++) {
        const a = usable[(i * 3 + 1) % usable.length];
        const t0 = performance.now();
        const res = InventoryAllow(T, a, undefined, false);
        times.push(performance.now() - t0);
        results.push(res);
        const hh = CharacterLoadSimple('InventoryAllow');
        sampleBodyHands.push(hh && hh.PoseMapping ? (hh.PoseMapping.BodyHands || null) : null);
        const digest = JSON.stringify(helperState());
        if (firstDigest === null) firstDigest = digest;
        else if (digest !== firstDigest) digestStable = false;
        if (i < samples - 1 && gapMs > 0) await sleep(gapMs);
      }
      const d = diffBase(start);
      let digestMatchesBase = false;
      let baseDigestError = null;
      try {
        const hd = CharacterLoadSimple('InventoryAllow');
        const before = JSON.stringify(helperState());
        if (typeof window.__origGameFns.loadEffect === 'function') window.__origGameFns.loadEffect(hd);
        if (typeof window.__origGameFns.poseRefresh === 'function') window.__origGameFns.poseRefresh(hd);
        digestMatchesBase = before === JSON.stringify(helperState());
      } catch (e) {
        baseDigestError = String(e && e.stack || e).slice(0, 700);
      }
      return {
        ok: true,
        samples,
        group: group.Name,
        candidateCount: usable.length,
        mitt: mitt.Group.Name + '/' + mitt.Name,
        coat: coat.Group.Name + '/' + coat.Name,
        bodyHands,
        sampleBodyHands,
        times: { samples: times },
        results,
        allExpected: results.every((r) => r === true),
        bodyHandsAll: sampleBodyHands.length === samples && sampleBodyHands.every((b) => b === bodyHands),
        digestStable,
        helperDigest: firstDigest ? JSON.parse(firstDigest) : null,
        digestMatchesBase,
        baseDigestError,
        counters: d,
      };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1400) };
    }
  }

  async function coldMissBench(samples, gapMs) {
    try {
      const prep = await prepareBodyHandsTarget();
      const { T, coat, group, usable } = prep;
      const asset = usable[0];
      const coatName = coat.Group.Name;
      InventoryAllow(T, asset, undefined, false);
      resetBase();
      const start = readBase();
      const times = [];
      const results = [];
      const perSampleBase = [];
      let verified = true;
      for (let i = 0; i < samples; i++) {
        // Toggle the retained coat so the helper appearance changes every sample.
        if (i % 2 === 0) {
          InventoryRemove(T, coatName, false);
        } else if (!InventoryWear(T, coat.Name, coatName, 'Default', undefined, undefined, undefined, false)) {
          verified = false;
        }
        const b = window.__benchBase;
        const before = {
          CharacterLoadEffect: b.CharacterLoadEffect ? b.CharacterLoadEffect.calls : 0,
          PoseRefresh: b.PoseRefresh ? b.PoseRefresh.calls : 0,
          InventoryReplaceAppearance: b.InventoryReplaceAppearance ? b.InventoryReplaceAppearance.calls : 0,
        };
        const t0 = performance.now();
        const res = InventoryAllow(T, asset, undefined, false);
        times.push(performance.now() - t0);
        results.push(res);
        if (res !== true) verified = false;
        const after = {
          CharacterLoadEffect: b.CharacterLoadEffect ? b.CharacterLoadEffect.calls : 0,
          PoseRefresh: b.PoseRefresh ? b.PoseRefresh.calls : 0,
          InventoryReplaceAppearance: b.InventoryReplaceAppearance ? b.InventoryReplaceAppearance.calls : 0,
        };
        perSampleBase.push({
          CharacterLoadEffect: after.CharacterLoadEffect - before.CharacterLoadEffect,
          PoseRefresh: after.PoseRefresh - before.PoseRefresh,
          InventoryReplaceAppearance: after.InventoryReplaceAppearance - before.InventoryReplaceAppearance,
        });
        if (i < samples - 1 && gapMs > 0) await sleep(gapMs);
      }
      try {
        if (!InventoryGet(T, coatName)) {
          InventoryWear(T, coat.Name, coatName, 'Default', undefined, undefined, undefined, false);
        }
      } catch (e) {}
      return {
        ok: true,
        samples,
        group: group.Name,
        asset: group.Name + '/' + asset.Name,
        times: { samples: times },
        results,
        verified,
        perSampleBase,
        counters: diffBase(start),
      };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1400) };
    }
  }

  return {
    targetSetup,
    helperLoopBench,
    struggleBench,
    applyBench,
    bodyHandsBench,
    coldMissBench,
    resetBase,
    readBase,
    diffBase,
    round3
  };
})();`;

const DIAG_EXPR = `(() => {
  try {
    if (!window.BCO || !window.BCO.getDiagnostics) return JSON.stringify(null);
    const d = BCO.getDiagnostics();
    const info = [...window.bcModSdk.getPatchingInfo().values()];
    return JSON.stringify({
      bcoVersion: BCO.version,
      status: BCO.status,
      modules: (d.modules || []).map((m) => ({ id: m.id, status: m.status, stats: m.stats })),
      hooks: (d.hooks || []).map((h) => ({ target: h.target, module: h.module, priority: h.priority, lifecycle: h.lifecycle })),
      compat: d.compat,
      caches: d.caches,
      patches: info.filter((v) => v.patchedByMods && v.patchedByMods.length > 0).length,
      bcoRegs: window.bcModSdk.getModsInfo().filter((m) => m.name === 'BCO').length,
      hookCount: (d.hooks || []).length,
      moduleCount: (d.modules || []).length
    });
  } catch (e) {
    return JSON.stringify({ error: String(e && e.stack || e).slice(0, 800) });
  }
})()`;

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

function summarizeObject(result) {
  if (!result || result.ok !== true) return result;
  const out = { ...result };
  if (result.times && typeof result.times === 'object') {
    out.summary = {};
    for (const [key, values] of Object.entries(result.times)) out.summary[key] = analyze(values);
  }
  return out;
}

function countOf(result, name) {
  const base = result && result.counters && result.counters.base;
  return base && base[name] ? base[name].calls : 0;
}
function msOf(result, name) {
  const base = result && result.counters && result.counters.base;
  return base && base[name] ? base[name].totalMs : 0;
}

function summaryCounts(result, names) {
  const out = {};
  for (const name of names) out[name] = { calls: countOf(result, name), totalMs: msOf(result, name) };
  return out;
}

async function callPage(game, name, ...args) {
  const expr = `window.__v17[${JSON.stringify(name)}].apply(null, ${JSON.stringify(args)})`;
  const value = await game.evaluate(expr, true);
  if (!value || typeof value !== 'object') {
    return { ok: false, error: `page call ${name} returned no object: ${String(value)}` };
  }
  return value;
}

async function prepareVariant(variant) {
  const game = await openLiveGame();
  const { evaluate } = game;
  try {
    const wrapInfo = JSON.parse(await evaluate(INSTALL_WRAPPERS_EXPR));
    const startInfo = JSON.parse(
      await evaluate(`JSON.stringify({
        gameVersion: typeof GameVersion !== 'undefined' ? GameVersion : null,
        sdkVersion: window.bcModSdk.version,
        apiVersion: window.bcModSdk.apiVersion,
        assetIsArray: Array.isArray(Asset),
        assetLength: Asset.length
      })`),
    );
    if (variant.source) {
      await evaluate(variant.source, true);
      await sleep(2500);
    }
    const startupDiag = JSON.parse(await evaluate(DIAG_EXPR));
    const setup = JSON.parse(await evaluate(SETUP_SEEDED));
    if (!setup.ok) throw new Error(`${variant.name} setup failed: ${setup.error}`);
    await sleep(300);
    await evaluate(PAGE_LIBRARY);
    const targetSetup = await callPage(game, 'targetSetup');
    if (!targetSetup.ok) throw new Error(`${variant.name} target setup failed: ${targetSetup.error}`);
    return { game, wrapInfo, startInfo, startupDiag, setup, targetSetup };
  } catch (error) {
    game.close();
    throw error;
  }
}

async function runVariant(variant) {
  console.log(`\n=== Variant ${variant.name} (${variant.kind}${variant.label ? ': ' + variant.label : ''}) ===`);
  const prepared = await prepareVariant(variant);
  const { game, wrapInfo, startInfo, startupDiag, setup, targetSetup } = prepared;
  const { evaluate } = game;
  const result = {
    label: variant.name,
    sourceKind: variant.kind,
    sourceLabel: variant.label || null,
    bytes: variant.source ? Buffer.byteLength(variant.source, 'utf8') : 0,
    sha256: variant.source ? createHash('sha256').update(Buffer.from(variant.source, 'utf8')).digest('hex') : null,
    browserProduct: game.browserVersion || null,
    startInfo,
    wrapInfo,
    startupDiag,
    setup,
    targetSetup,
    actions: {},
    integrity: {},
    errors: [],
    consoleWarnings: 0,
  };

  try {
    if (!EXTRA_ONLY) {
      console.log('  actions: helper validation loop');
      result.actions.helperLoop = summarizeObject(await callPage(game, 'helperLoopBench', SAMPLES, GAP_MS));
      console.log('  actions: struggle frame checks');
      result.actions.struggle = summarizeObject(await callPage(game, 'struggleBench', FRAMES, SAMPLES, GAP_MS));
      console.log('  actions: scripted apply approximation');
      result.actions.apply = summarizeObject(await callPage(game, 'applyBench', SAMPLES, GAP_MS));

      result.integrity.helperLoop = {
        ok: result.actions.helperLoop.ok === true,
        resultsAllExpected: result.actions.helperLoop.allExpected === true,
        digestStable: result.actions.helperLoop.digestStable === true,
        digestMatchesBase: result.actions.helperLoop.digestMatchesBase === true,
        baseDigestError: result.actions.helperLoop.baseDigestError || null,
        perCheckBase: summaryCounts(result.actions.helperLoop, [
          'InventoryAllow', 'InventoryDisallow', 'InventoryReplaceAppearance',
          'CharacterLoadEffect', 'PoseRefresh', 'CharacterRefresh'
        ]),
      };
      result.integrity.struggle = {
        ok: result.actions.struggle.ok === true,
        allFalse: result.actions.struggle.allFalse === true,
        frames: result.actions.struggle.frames || 0,
        samples: result.actions.struggle.samples || 0,
        perFrameBase: (() => {
          const frames = result.actions.struggle.frames || 1;
          const samples = result.actions.struggle.samples || 1;
          const out = {};
          for (const name of ['InventoryAllow', 'InventoryDisallow', 'InventoryReplaceAppearance', 'CharacterLoadEffect', 'PoseRefresh']) {
            out[name] = Math.round((countOf(result.actions.struggle, name) / (frames * samples)) * 100) / 100;
          }
          return out;
        })(),
      };
      const applySamples = result.actions.apply.samples || 0;
      const refreshCalls = result.actions.apply.refreshCalls || [];
      result.integrity.apply = {
        ok: result.actions.apply.ok === true,
        verified: result.actions.apply.verified === true,
        refreshCalls,
        oneRefreshPerSample: applySamples > 0
          && refreshCalls.length === applySamples
          && refreshCalls.every((n) => n === 1),
        perSampleBase: summaryCounts(result.actions.apply, [
          'CharacterRefresh', 'InventoryReplaceAppearance', 'CharacterLoadEffect', 'PoseRefresh',
          'ChatRoomPublishAction', 'ServerSend'
        ]),
      };
      result.integrity.network = {
        serverSendCalls: countOf(result.actions.helperLoop, 'ServerSend') + countOf(result.actions.struggle, 'ServerSend') + countOf(result.actions.apply, 'ServerSend'),
        chatRoomPublishActionCalls: countOf(result.actions.helperLoop, 'ChatRoomPublishAction') + countOf(result.actions.struggle, 'ChatRoomPublishAction') + countOf(result.actions.apply, 'ChatRoomPublishAction'),
      };
    }

    if (EXTRA) {
      console.log('  actions: focused BodyHands helper loop');
      result.actions.bodyHands = summarizeObject(await callPage(game, 'bodyHandsBench', SAMPLES, GAP_MS));
      if (result.actions.bodyHands.ok !== true) console.log(`    BodyHands probe error: ${result.actions.bodyHands.error || 'unknown'}`);
      console.log('  actions: focused cold helper miss loop');
      result.actions.coldMiss = summarizeObject(await callPage(game, 'coldMissBench', SAMPLES, GAP_MS));
      if (result.actions.coldMiss.ok !== true) console.log(`    cold-miss probe error: ${result.actions.coldMiss.error || 'unknown'}`);
      result.integrity.bodyHands = {
        ok: result.actions.bodyHands.ok === true,
        bodyHands: result.actions.bodyHands.bodyHands || null,
        bodyHandsAll: result.actions.bodyHands.bodyHandsAll === true,
        resultsAllExpected: result.actions.bodyHands.allExpected === true,
        digestStable: result.actions.bodyHands.digestStable === true,
        digestMatchesBase: result.actions.bodyHands.digestMatchesBase === true,
        baseDigestError: result.actions.bodyHands.baseDigestError || null,
        perCheckBase: summaryCounts(result.actions.bodyHands, [
          'InventoryAllow', 'InventoryDisallow', 'InventoryReplaceAppearance',
          'CharacterLoadEffect', 'PoseRefresh', 'CharacterRefresh'
        ]),
      };
      const coldBase = result.actions.coldMiss.perSampleBase || [];
      const coldSum = (name) => coldBase.reduce((total, row) => total + (row && row[name] || 0), 0);
      result.integrity.coldMiss = {
        ok: result.actions.coldMiss.ok === true,
        verified: result.actions.coldMiss.verified === true,
        samples: result.actions.coldMiss.samples || 0,
        perSampleBaseCalls: {
          CharacterLoadEffect: coldSum('CharacterLoadEffect'),
          PoseRefresh: coldSum('PoseRefresh'),
          InventoryReplaceAppearance: coldSum('InventoryReplaceAppearance'),
        },
        oneEffectPosePerSample: coldBase.length === (result.actions.coldMiss.samples || 0)
          && coldBase.length > 0
          && coldBase.every((row) => row && row.CharacterLoadEffect === 1 && row.PoseRefresh === 1),
      };
    }

    console.log('  final diagnostics');
    result.finalDiag = JSON.parse(await evaluate(DIAG_EXPR));
    result.errors = game.consoleLines.filter((line) => line.type === 'exception' || line.type === 'error');
    result.consoleWarnings = game.consoleLines.filter((line) => line.type === 'warning').length;
    const helperIntegrityOk = EXTRA_ONLY || (result.integrity.helperLoop.ok
      && result.integrity.helperLoop.resultsAllExpected
      && result.integrity.helperLoop.digestStable
      && result.integrity.helperLoop.digestMatchesBase);
    const struggleIntegrityOk = EXTRA_ONLY || (result.integrity.struggle.ok
      && result.integrity.struggle.allFalse
      && result.integrity.struggle.frames > 0
      && result.integrity.struggle.samples > 0);
    const applyIntegrityOk = EXTRA_ONLY || (result.integrity.apply.ok
      && result.integrity.apply.verified
      && result.integrity.apply.oneRefreshPerSample);
    const extraIntegrityOk = !EXTRA || (result.integrity.bodyHands.ok
      && result.integrity.bodyHands.bodyHandsAll
      && result.integrity.bodyHands.resultsAllExpected
      && result.integrity.bodyHands.digestStable
      && result.integrity.bodyHands.digestMatchesBase
      && result.integrity.coldMiss.ok
      && result.integrity.coldMiss.verified
      && result.integrity.coldMiss.oneEffectPosePerSample);
    result.ok = helperIntegrityOk
      && struggleIntegrityOk
      && applyIntegrityOk
      && extraIntegrityOk
      && result.errors.length === 0
      && result.consoleWarnings === 0;
    return result;
  } catch (error) {
    result.ok = false;
    result.error = String(error && error.stack ? error.stack : error).slice(0, 1500);
    result.errors = game.consoleLines.filter((line) => line.type === 'exception' || line.type === 'error');
    return result;
  } finally {
    game.close();
  }
}

function fmt(v) {
  return v === null || v === undefined ? 'n/a' : Number(v).toFixed(3);
}

function helperDerivedFromDiag(diag) {
  try {
    const menu = diag && Array.isArray(diag.modules) ? diag.modules.find((m) => m.id === 'menu-cache') : null;
    return menu && menu.stats && menu.stats.helperDerived ? menu.stats.helperDerived : null;
  } catch {
    return null;
  }
}

function printVariantSummary(variants, crossVariant) {
  const names = Object.keys(variants);
  console.log('\n=== Focused summary (ms unless noted) ===');
  const rows = [
    ['helper loop ms/check', (r) => r.actions.helperLoop && r.actions.helperLoop.summary && r.actions.helperLoop.summary.samples || null],
    ['helper loop InventoryAllow calls', (r) => ({ median: countOf(r.actions.helperLoop, 'InventoryAllow'), n: r.actions.helperLoop.samples || 1 })],
    ['helper loop InventoryDisallow calls', (r) => ({ median: countOf(r.actions.helperLoop, 'InventoryDisallow'), n: r.actions.helperLoop.samples || 1 })],
    ['helper loop ReplaceAppearance calls', (r) => ({ median: countOf(r.actions.helperLoop, 'InventoryReplaceAppearance'), n: r.actions.helperLoop.samples || 1 })],
    ['helper loop CharacterLoadEffect calls', (r) => ({ median: countOf(r.actions.helperLoop, 'CharacterLoadEffect'), n: r.actions.helperLoop.samples || 1 })],
    ['helper loop PoseRefresh calls', (r) => ({ median: countOf(r.actions.helperLoop, 'PoseRefresh'), n: r.actions.helperLoop.samples || 1 })],
    ['helper loop results/digest/base ok', (r) => ({ median: r.integrity.helperLoop && r.integrity.helperLoop.resultsAllExpected && r.integrity.helperLoop.digestStable && r.integrity.helperLoop.digestMatchesBase ? 1 : 0, n: 1 })],
    ['struggle ms/frame', (r) => {
      const s = r.actions.struggle && r.actions.struggle.times && r.actions.struggle.times.samples;
      if (!Array.isArray(s) || !r.actions.struggle.frames) return null;
      return analyze(s.map((v) => v / r.actions.struggle.frames));
    }],
    ['struggle InventoryAllow per frame', (r) => ({ median: r.integrity.struggle && r.integrity.struggle.perFrameBase ? r.integrity.struggle.perFrameBase.InventoryAllow : null, n: r.actions.struggle.samples || 1 })],
    ['struggle InventoryDisallow per frame', (r) => ({ median: r.integrity.struggle && r.integrity.struggle.perFrameBase ? r.integrity.struggle.perFrameBase.InventoryDisallow : null, n: r.actions.struggle.samples || 1 })],
    ['struggle ReplaceAppearance per frame', (r) => ({ median: r.integrity.struggle && r.integrity.struggle.perFrameBase ? r.integrity.struggle.perFrameBase.InventoryReplaceAppearance : null, n: r.actions.struggle.samples || 1 })],
    ['struggle CharacterLoadEffect per frame', (r) => ({ median: r.integrity.struggle && r.integrity.struggle.perFrameBase ? r.integrity.struggle.perFrameBase.CharacterLoadEffect : null, n: r.actions.struggle.samples || 1 })],
    ['struggle PoseRefresh per frame', (r) => ({ median: r.integrity.struggle && r.integrity.struggle.perFrameBase ? r.integrity.struggle.perFrameBase.PoseRefresh : null, n: r.actions.struggle.samples || 1 })],
    ['struggle all interrupted=false', (r) => ({ median: r.integrity.struggle && r.integrity.struggle.allFalse ? 1 : 0, n: 1 })],
    ['apply approx total ms', (r) => r.actions.apply && r.actions.apply.summary && r.actions.apply.summary.total],
    ['apply CharacterRefresh calls/sample', (r) => {
      const calls = r.integrity.apply && r.integrity.apply.refreshCalls;
      if (!Array.isArray(calls) || calls.length === 0) return null;
      return { median: Math.max(...calls), n: calls.length };
    }],
    ['apply verified', (r) => ({ median: r.integrity.apply && r.integrity.apply.verified ? 1 : 0, n: 1 })],
    ['apply ReplaceAppearance calls (total)', (r) => ({ median: countOf(r.actions.apply, 'InventoryReplaceAppearance'), n: r.actions.apply.samples || 1 })],
    ['apply CharacterLoadEffect calls (incl target)', (r) => ({ median: countOf(r.actions.apply, 'CharacterLoadEffect'), n: r.actions.apply.samples || 1 })],
    ['apply PoseRefresh calls (incl target)', (r) => ({ median: countOf(r.actions.apply, 'PoseRefresh'), n: r.actions.apply.samples || 1 })],
    ['apply ServerSend/PublishAction calls', (r) => ({ median: countOf(r.actions.apply, 'ServerSend') + countOf(r.actions.apply, 'ChatRoomPublishAction'), n: 1 })],
    ['startup hook count', (r) => ({ median: r.startupDiag ? r.startupDiag.hookCount : null, n: 1 })],
    ['startup module count', (r) => ({ median: r.startupDiag ? r.startupDiag.moduleCount : null, n: 1 })],
    ['helperDerived effect hits', (r) => {
      const h = helperDerivedFromDiag(r.finalDiag);
      return h ? { median: h.effect.fastPathHits, n: 1 } : null;
    }],
    ['helperDerived effect base calls', (r) => {
      const h = helperDerivedFromDiag(r.finalDiag);
      return h ? { median: h.effect.baseCalls, n: 1 } : null;
    }],
    ['helperDerived pose hits', (r) => {
      const h = helperDerivedFromDiag(r.finalDiag);
      return h ? { median: h.pose.fastPathHits, n: 1 } : null;
    }],
    ['helperDerived pose base calls', (r) => {
      const h = helperDerivedFromDiag(r.finalDiag);
      return h ? { median: h.pose.baseCalls, n: 1 } : null;
    }],
    ['BodyHands loop ms/check', (r) => r.actions.bodyHands && r.actions.bodyHands.summary && r.actions.bodyHands.summary.samples],
    ['BodyHands loop Effect base calls', (r) => r.actions.bodyHands && r.actions.bodyHands.ok ? { median: countOf(r.actions.bodyHands, 'CharacterLoadEffect'), n: r.actions.bodyHands.samples || 1 } : null],
    ['BodyHands loop Pose base calls', (r) => r.actions.bodyHands && r.actions.bodyHands.ok ? { median: countOf(r.actions.bodyHands, 'PoseRefresh'), n: r.actions.bodyHands.samples || 1 } : null],
    ['BodyHands loop all BodyHands=true', (r) => r.integrity.bodyHands ? { median: r.integrity.bodyHands.bodyHandsAll ? 1 : 0, n: 1 } : null],
    ['cold miss ms/check', (r) => r.actions.coldMiss && r.actions.coldMiss.summary && r.actions.coldMiss.summary.samples],
    ['cold miss base calls CharacterLoadEffect', (r) => r.integrity.coldMiss ? { median: r.integrity.coldMiss.perSampleBaseCalls.CharacterLoadEffect, n: r.actions.coldMiss.samples || 1 } : null],
    ['cold miss base calls PoseRefresh', (r) => r.integrity.coldMiss ? { median: r.integrity.coldMiss.perSampleBaseCalls.PoseRefresh, n: r.actions.coldMiss.samples || 1 } : null],
  ];
  for (const [label, getter] of rows) {
    let line = label.padEnd(40);
    for (const n of names) {
      const r = variants[n];
      let s = null;
      try { s = getter(r); } catch { s = null; }
      const v = s ? s.median : null;
      line += ' ' + n + '=' + fmt(v) + (s && s.n ? '(' + s.n + ')' : '');
    }
    console.log(line);
  }
  if (crossVariant) {
    console.log(
      'cross-variant helper digest equal=' + crossVariant.helperDigestEqual +
      ' target group=' + crossVariant.groupEqual +
      ' target usable count=' + crossVariant.usableEqual,
    );
  }
}

async function main() {
  const variants = parseVariants(VARIANTS_SPEC);
  for (const variant of variants) {
    console.log(`queued ${variant.name}: ${variant.kind}${variant.label ? ' ' + variant.label : ''} ${variant.source ? Buffer.byteLength(variant.source) + ' bytes' : ''}`);
  }
  console.log('BCO focused other-player helper cache benchmark (headless Chrome, real R135 page, NOT logged in, synthetic player + synthetic online target).');
  console.log('Not logged-in gameplay; not the real struggle minigame; excludes network/server latency; scripted benches make no network calls (ambient wrapped ServerSend counts are recorded).');
  console.log(`browser: ${BROWSER || 'not found'}; settings: samples=${SAMPLES}, frames=${FRAMES}, gapMs=${GAP_MS}`);

  const out = {
    startedAt: new Date().toISOString(),
    url: LIVE_URL,
    evidenceLevel: 'headless Chrome on live R135 page, not logged in, seeded synthetic player and seeded synthetic online target; local scripted call timings, network/server excluded; synthetic pose/effect properties only if noted in targetSetup.helperRelevant',
    node: process.version,
    platform: `${os.platform()} ${os.release()} ${os.arch()}`,
    browserPath: BROWSER || null,
    settings: {
      samples: SAMPLES,
      frames: FRAMES,
      gapMs: GAP_MS,
      extra: EXTRA,
      extraOnly: EXTRA_ONLY,
      variantsSpec: VARIANTS_SPEC,
    },
    notes: [
      'All times are synchronous main-thread execution on the live R135 page, measured with performance.now(); they exclude network and server processing.',
      'Base wrapper counts/times measure the wrapped original game functions. On a BCO fast-path hit, BCO skips next(args), so InventoryReplaceAppearance / CharacterLoadEffect / PoseRefresh base counters stay flat; InventoryAllow and InventoryDisallow are not hooked and still run.',
      'The synthetic online target is not logged in and not in a chat room; the scripted benches do not call ServerSend or ChatRoomPublishAction, though the live page may produce ambient wrapped ServerSend calls, which are recorded in integrity.network.',
      'The struggle bench calls the real StruggleMinigameWasInterrupted(target) with saved/restored struggle globals and a candidate asset in a group the target has empty; it is not the real minigame UI or timing.',
      'The apply bench is a scripted R135 DialogInventoryBuild -> InventoryDisallow loop -> InventoryRemove -> InventoryWear -> CharacterRefresh(target, true, true) -> DialogInventoryBuild approximation; it is not the real DialogStruggleStop network publish path. One base CharacterLoadEffect/PoseRefresh call per sample is expected from the target CharacterRefresh itself; helper calls should collapse on v1.7.0 hits.',
      'BCO helper Effect/Attribute/AllowedActivePoseMapping/PoseMapping are checked for stability across samples and compared with direct calls to the unwrapped original base functions on the same helper state.',
      'Live page headless Chrome without GPU; one fresh browser profile per variant; not logged in; no real addons or Violentmonkey installation.'
    ],
    browserProduct: null,
    variants: {},
  };

  for (const variant of variants) {
    const res = await runVariant(variant);
    out.variants[variant.name] = res;
    if (!out.browserProduct && res.browserProduct) out.browserProduct = res.browserProduct;
    console.log(`  -> ${variant.name}: ok=${res.ok}${res.error ? ' error=' + res.error.split('\n')[0] : ''} errors=${res.errors.length} warnings=${res.consoleWarnings}`);
    if (!res.ok) console.log(`     ${res.error}`);
  }

const okVariants = Object.values(out.variants).filter((r) => r.ok);
  const extraDigestList = okVariants.map((r) => r.actions.bodyHands && r.actions.bodyHands.helperDigest).filter(Boolean);
  const digests = EXTRA_ONLY
    ? extraDigestList.map((d) => JSON.stringify(d))
    : okVariants.map((r) => JSON.stringify((r.actions.helperLoop || r.actions.bodyHands || {}).helperDigest));
  const groups = okVariants.map((r) => (r.actions.bodyHands && r.actions.bodyHands.group) || (r.targetSetup && r.targetSetup.group));
  const usable = okVariants.map((r) => (r.actions.bodyHands && r.actions.bodyHands.candidateCount) || (r.targetSetup && r.targetSetup.usableCount));
  out.crossVariant = {
    okVariantCount: okVariants.length,
    helperDigestEqual: digests.length > 1 && digests.every((d) => d === digests[0]),
    groupEqual: groups.length > 1 && groups.every((g) => g === groups[0]),
    usableEqual: usable.length > 1 && usable.every((u) => u === usable[0]),
  };
  out.finishedAt = new Date().toISOString();

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(out, null, 2));
  printVariantSummary(out.variants, out.crossVariant);
  const crossOk = out.crossVariant.okVariantCount === variants.length
    && (variants.length < 2 || (out.crossVariant.helperDigestEqual
      && out.crossVariant.groupEqual
      && out.crossVariant.usableEqual));
  const failedVariants = Object.values(out.variants).filter((r) => !r.ok).map((r) => r.label);
  if (failedVariants.length > 0 || !crossOk) {
    console.error(`\nFAILED: variants=${failedVariants.join(',') || 'none'} crossVariant=${crossOk}`);
    process.exitCode = 1;
  }
  console.log(`\nWrote ${OUT_PATH}`);
}

main().catch((error) => {
  console.error('benchmark-live-v17 failed:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
