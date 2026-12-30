#!/usr/bin/env node
/**
 * BCO v1.6.1 live R135 end-to-end chat/action responsiveness benchmark harness.
 *
 * Measures real R135 game functions and user-visible DOM/frame paths in
 * headless Chrome (CDP) on the live R135 page, NOT logged in, with a seeded
 * synthetic player and a real chat DOM / synthetic chat room. Compares
 * artifact variants from git refs or files.
 *
 * Evidence level: headless Chrome on the live R135 page with a synthetic
 * player, not logged-in gameplay, not a real user session, not real addons.
 * Every number is local main-thread execution time for scripted calls; network
 * and server latency are excluded. Run each variant in a fresh browser profile.
 *
 * Usage:
 *   BCO_V161_VARIANTS='plain=none;v1.6.0=git:633fee1;candidate=file:dist/bco.user.js' \
 *   BCO_V161_OUT=/tmp/bco-v161-raw.json node scripts/benchmark-live-v161.mjs
 *
 * Environment:
 *   BCO_BROWSER                 Chrome/Edge executable path (auto-detected)
 *   BCO_V161_VARIANTS           ';'-separated specs: name=none, name=git:<ref>[:path], name=file:<path>
 *                               (default: plain; v1.6.0 from 633fee1; candidate from dist/bco.user.js)
 *   BCO_V161_OUT                raw JSON output path (default OS temp / bco-v161-raw.json)
 *   BCO_V161_CHAT_SAMPLES       input/append/display/receive samples (default 24; 5..80)
 *   BCO_V161_WRAP_ROUNDS        rounds of base text calls for wrap workloads (default 8; 2..30)
 *   BCO_V161_ACTION_SAMPLES     equip/dialog/selection/remove samples (default 12; 3..30)
 *   BCO_V161_GAP_MS             pause between action samples (default 250 ms; 0..3000)
 *   BCO_V161_ADDON=1            register a simulated external Mod SDK addon before the BCO variant
 *                               and verify external hooks + base still run on fast-path targets
 *   BCO_V161_SKIP_CHAT=1        skip chat workloads (not for final reports)
 *   BCO_V161_SKIP_ACTION=1      skip action workloads (not for final reports)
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
const LIVE_R135_HEAD = 'https://www.bondageprojects.elementfx.com/R135/BondageClub/';

function readIntEnv(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

const CHAT_SAMPLES = readIntEnv('BCO_V161_CHAT_SAMPLES', 24, 5, 80);
const WRAP_ROUNDS = readIntEnv('BCO_V161_WRAP_ROUNDS', 8, 2, 30);
const ACTION_SAMPLES = readIntEnv('BCO_V161_ACTION_SAMPLES', 12, 3, 30);
const GAP_MS = readIntEnv('BCO_V161_GAP_MS', 250, 0, 3000);
const SKIP_CHAT = process.env.BCO_V161_SKIP_CHAT === '1';
const SKIP_ACTION = process.env.BCO_V161_SKIP_ACTION === '1';
const ADDON_MODE = process.env.BCO_V161_ADDON === '1';
const DEFAULT_VARIANTS = 'plain=none;v1.6.0=git:633fee1;candidate=file:dist/bco.user.js';
const VARIANTS_SPEC = process.env.BCO_V161_VARIANTS || DEFAULT_VARIANTS;
const OUT_PATH = process.env.BCO_V161_OUT
  ? path.resolve(ROOT, process.env.BCO_V161_OUT)
  : path.join(os.tmpdir(), 'bco-v161-raw.json');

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
  'ChatRoomChatInputChangeHandler',
  'ChatRoomInputResize',
  'ChatRoomAppendChat',
  'ChatRoomMessageDisplay',
  'ChatRoomMessage',
  'fragmentText',
  'GetWrapTextSize',
  'DrawTextWrap',
  'ServerSend',
  'ServerSendQueueProcess',
  'InventoryAllow',
  'InventoryDisallow',
  'InventoryWear',
  'InventoryRemove',
  'InventoryReplaceAppearance',
  'CharacterAppearanceSetItem',
  'CharacterRefresh',
  'CharacterLoadCanvas',
  'DialogInventoryBuild',
  'DialogInventorySort',
  'AssetGetAllAppearanceForCharacter',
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
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bco-live16-'));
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
  window.__benchMeasureCalls = 0;
  const origFns = {};
  for (const name of names) {
    const orig = window[name];
    if (typeof orig !== 'function') continue;
    origFns[name] = orig;
  }
  window.__origGameFns = {
    agaa: origFns.AssetGetAllAppearanceForCharacter || window.AssetGetAllAppearanceForCharacter,
    sort: origFns.DialogInventorySort || window.DialogInventorySort,
    ira: origFns.InventoryReplaceAppearance || window.InventoryReplaceAppearance,
    fragmentText: origFns.fragmentText || window.fragmentText,
    getWrapTextSize: origFns.GetWrapTextSize || window.GetWrapTextSize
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
  return JSON.stringify({ wrapped: Object.keys(window.__benchBase), count: Object.keys(window.__benchBase).length });
})()`;

const ADDON_TARGETS = [
  'ChatRoomChatInputChangeHandler',
  'ChatRoomAppendChat',
  'ChatRoomMessageDisplay',
  'DialogInventorySort',
  'InventoryReplaceAppearance',
  'AssetGetAllAppearanceForCharacter',
  'ServerSendQueueProcess',
  'fragmentText',
  'GetWrapTextSize',
];

const INSTALL_ADDON_EXPR = `(() => {
  try {
    window.__addonCalls = {};
    const targets = ${JSON.stringify(ADDON_TARGETS)};
    if (!window.bcModSdk || typeof window.bcModSdk.registerMod !== 'function') {
      return JSON.stringify({ ok: false, error: 'bcModSdk missing' });
    }
    const mod = window.bcModSdk.registerMod({
      name: 'BCOBenchAddon',
      fullName: 'BCO Benchmark Simulated Addon',
      version: '1.0.0-sim',
    });
    for (const target of targets) {
      window.__addonCalls[target] = 0;
      if (typeof window[target] !== 'function') continue;
      mod.hookFunction(target, -10, (args, next) => {
        window.__addonCalls[target] += 1;
        return next(args);
      });
    }
    return JSON.stringify({ ok: true, mod: 'BCOBenchAddon', priority: -10, targets, calls: window.__addonCalls });
  } catch (e) {
    return JSON.stringify({ ok: false, error: String(e && e.stack || e) });
  }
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

/** Browser-side helper library installed after the synthetic player exists. */
const PAGE_LIBRARY = `window.__v161 = (() => {
  const round3 = (v) => Math.round(v * 1000) / 1000;

  function resetBase() {
    for (const rec of Object.values(window.__benchBase)) {
      rec.calls = 0;
      rec.totalMs = 0;
      rec.maxMs = 0;
    }
    window.__benchMeasureCalls = 0;
  }

  function readBase() {
    const base = {};
    for (const [name, rec] of Object.entries(window.__benchBase)) {
      base[name] = { calls: rec.calls, totalMs: rec.totalMs };
    }
    return { base, measureCalls: window.__benchMeasureCalls || 0 };
  }

  function diffBase(start) {
    const now = readBase();
    const out = { base: {}, measureCalls: now.measureCalls - (start.measureCalls || 0) };
    for (const name of Object.keys(now.base)) {
      const a = start.base[name] || { calls: 0, totalMs: 0 };
      out.base[name] = {
        calls: now.base[name].calls - a.calls,
        totalMs: round3(now.base[name].totalMs - a.totalMs),
      };
    }
    return out;
  }

  function installMeasureWrapper() {
    if (window.__measureWrapperInstalled) return window.__measureWrapperOk;
    window.__measureWrapperInstalled = true;
    try {
      const ctx = MainCanvas;
      const orig = ctx.measureText;
      const bound = orig.bind(ctx);
      ctx.measureText = function (text) {
        window.__benchMeasureCalls = (window.__benchMeasureCalls || 0) + 1;
        return bound(text);
      };
      window.__measureWrapperOk = true;
    } catch (e) {
      window.__measureWrapperOk = false;
    }
    return window.__measureWrapperOk;
  }

  function setupChat() {
    try {
      installMeasureWrapper();
      if (!document.getElementById('TextAreaChatLog')) ChatRoomCreateElement();
      // The login-page DOM has no chat room layout, so give the real chat DOM
      // a visible, fixed-size box. This makes scroll/append/input resize work
      // exercise real browser layout as it does in the chat room.
      try {
        const wrapper = document.getElementById('chat-room-wrapper');
        if (wrapper) {
          wrapper.removeAttribute('hidden');
          wrapper.style.cssText = 'position:fixed;left:0;top:0;width:900px;height:700px;z-index:2147483000;display:block;visibility:visible;';
        }
        const roomDiv = document.getElementById('chat-room-div');
        if (roomDiv) {
          roomDiv.removeAttribute('hidden');
          roomDiv.style.cssText = 'position:absolute;left:0;top:0;width:900px;height:650px;display:flex;flex-direction:column;visibility:visible;';
        }
        const logEl = document.getElementById('TextAreaChatLog');
        if (logEl) logEl.style.cssText = 'display:block;width:900px;height:480px;min-height:480px;overflow-y:auto;visibility:visible;';
      } catch (e) {}
      const S = CharacterCreate('Female3DCG', 'online', 'BCO-SENDER');
      S.Name = 'Sender'; S.Nickname = 'Sender'; S.MemberNumber = 54321;
      S.AccountName = 'sender'; S.CharacterID = 'BCO-SENDER'; S.LabelColor = '#ff0000';
      try { S.IsPlayer = function () { return false; }; } catch (e) {}
      window.__benchSender = S;
      ChatRoomData = {
        Name: 'BCO Benchmark', Description: '', Admin: [12345], Whitelist: [], Ban: [],
        Background: 'MainHall', Limit: 10, Game: null, Visibility: [], Access: [],
        BlockCategory: [], Character: [], Language: 'EN', Space: 'F'
      };
      ChatRoomCharacter = [Player, S];
      try { Player.ChatSettings.DisableReplies = false; } catch (e) {}
      try { Player.ChatSettings.PreserveChat = true; } catch (e) {}
      ChatRoomLastMessage.length = 0;
      ChatRoomLastMessage.push('');
      ChatRoomLastMessageIndex = 0;
      const log = document.getElementById('TextAreaChatLog');
      const input = document.getElementById('InputChat');
      const logRect = log ? log.getBoundingClientRect() : null;
      const inputRect = input ? input.getBoundingClientRect() : null;
      return {
        ok: true,
        hasLog: !!log,
        hasInput: !!input,
        logRect: logRect ? { width: round3(logRect.width), height: round3(logRect.height) } : null,
        inputRect: inputRect ? { width: round3(inputRect.width), height: round3(inputRect.height) } : null,
        measureWrapper: !!window.__measureWrapperOk,
        chatFunctions: {
          input: typeof ChatRoomChatInputChangeHandler,
          display: typeof ChatRoomMessageDisplay,
          message: typeof ChatRoomMessage,
          append: typeof ChatRoomAppendChat,
          wrap: typeof fragmentText,
          wrapSize: typeof GetWrapTextSize
        }
      };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  function freshLog(leadingSeparator) {
    const old = document.getElementById('TextAreaChatLog');
    if (!old) throw new Error('No TextAreaChatLog');
    const log = old.cloneNode(false);
    log.id = 'TextAreaChatLog';
    old.replaceWith(log);
    try { ChatRoomSep.ActiveElem = null; } catch (e) {}
    if (leadingSeparator) {
      const sep = ChatRoomSep.Create();
      if (sep && !sep.isConnected) log.appendChild(sep);
    }
    return log;
  }

  function makeMessageDiv(id, text) {
    const div = document.createElement('div');
    div.className = 'ChatMessage ChatMessageChat';
    div.dataset.time = '12:00';
    div.dataset.sender = '54321';
    const meta = document.createElement('div');
    meta.className = 'chat-room-metadata';
    const time = document.createElement('time');
    time.className = 'chat-room-time';
    time.textContent = '12:00';
    meta.appendChild(time);
    const sender = document.createElement('span');
    sender.className = 'chat-room-sender';
    sender.textContent = '54321';
    meta.appendChild(sender);
    const name = document.createElement('button');
    name.className = 'ChatMessageName';
    name.textContent = 'Sender';
    const content = document.createElement('span');
    content.className = 'chat-room-message-content';
    content.setAttribute('msgid', id);
    content.textContent = text;
    div.appendChild(meta);
    div.appendChild(name);
    div.appendChild(document.createTextNode(': '));
    div.appendChild(content);
    return div;
  }

  function makeData(id, text) {
    return {
      Type: 'Chat',
      Content: text,
      Sender: 54321,
      Dictionary: [{ Tag: 'MsgId', MsgId: id }]
    };
  }

  function countMessages(log) {
    if (!log) return 0;
    let count = 0;
    for (const child of log.children) {
      if (child.classList && child.classList.contains('ChatMessage') && !child.classList.contains('chat-room-sep')) count += 1;
    }
    return count;
  }

  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const twoFrames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const flushFrames = () => Promise.race([twoFrames(), sleep(250)]);

  const heightApplied = (input, prepHeight) =>
    input.style.height.endsWith('px') && input.style.height !== '100%' && input.style.height !== prepHeight;

  async function waitUntilApplied(input, prepHeight, maxFrames) {
    for (let i = 0; i < maxFrames; i++) {
      if (heightApplied(input, prepHeight)) return i;
      await nextFrame();
    }
    return heightApplied(input, prepHeight) ? maxFrames : -1;
  }

  async function inputBench(singleSamples, burstSamples, burstSize) {
    try {
      const input = document.getElementById('InputChat');
      const label = document.getElementById('InputChatLength');
      if (!input || !label) throw new Error('chat input DOM missing');
      input.value = 'warmup';
      input.dispatchEvent(new InputEvent('input', { bubbles: true }));
      await flushFrames();
      await flushFrames();
      const times = {
        syncSingle: [], frameWaitSingle: [], syncBurst: [], frameWaitBurst: [],
        timeToVisibleSingle: [], timeToVisibleBurst: []
      };
      const counts = {
        basePassesSingle: [], resizePassesSingle: [], baseMsSingle: [],
        basePassesBurst: [], resizePassesBurst: [], baseMsBurst: []
      };
      let singleApplied = 0;
      let burstApplied = 0;
      let singleImmediateApplied = 0;
      let burstImmediateApplied = 0;
      let singleVisibleByFirstFrame = 0;
      let burstVisibleByFirstFrame = 0;
      let singleValueImmediate = 0;
      let burstValueImmediate = 0;
      let singleNeverVisible = 0;
      let burstNeverVisible = 0;
      for (let s = 0; s < singleSamples; s++) {
        input.value = 'x';
        input.dispatchEvent(new InputEvent('input', { bubbles: true }));
        await flushFrames();
        await flushFrames();
        const prepHeight = input.style.height;
        input.value = 'Single typing sample ' + s + '\\nsecond line\\nthird line';
        const expectedValue = input.value;
        resetBase();
        const start = readBase();
        const t0 = performance.now();
        input.dispatchEvent(new InputEvent('input', { bubbles: true }));
        const t1 = performance.now();
        const immediateApplied = heightApplied(input, prepHeight);
        if (immediateApplied) singleImmediateApplied += 1;
        if (input.value === expectedValue) singleValueImmediate += 1;
        await nextFrame();
        const t2 = performance.now();
        const firstFrameApplied = heightApplied(input, prepHeight);
        if (firstFrameApplied) singleVisibleByFirstFrame += 1;
        let visibleAt = immediateApplied ? 0 : firstFrameApplied ? t2 - t0 : null;
        const extra = await waitUntilApplied(input, prepHeight, 4);
        const t3 = performance.now();
        if (visibleAt === null) visibleAt = extra >= 0 ? t3 - t0 : 0;
        if (extra < 0) singleNeverVisible += 1;
        await flushFrames();
        const d = diffBase(start);
        times.syncSingle.push(t1 - t0);
        times.frameWaitSingle.push(t2 - t1);
        times.timeToVisibleSingle.push(visibleAt);
        counts.basePassesSingle.push(d.base.ChatRoomChatInputChangeHandler ? d.base.ChatRoomChatInputChangeHandler.calls : 0);
        counts.resizePassesSingle.push(d.base.ChatRoomInputResize ? d.base.ChatRoomInputResize.calls : 0);
        counts.baseMsSingle.push(d.base.ChatRoomChatInputChangeHandler ? d.base.ChatRoomChatInputChangeHandler.totalMs : 0);
        if (heightApplied(input, prepHeight)) singleApplied += 1;
      }
      for (let s = 0; s < burstSamples; s++) {
        input.value = 'x';
        input.dispatchEvent(new InputEvent('input', { bubbles: true }));
        await flushFrames();
        await flushFrames();
        const prepHeight = input.style.height;
        const values = [];
        for (let k = 0; k < burstSize; k++) {
          values.push('Burst ' + s + ' line ' + k + '\\n' + 'some words here '.repeat(6 + (k % 4)) + 'end ' + k);
        }
        resetBase();
        const start = readBase();
        const t0 = performance.now();
        for (let k = 0; k < burstSize; k++) {
          input.value = values[k];
          input.dispatchEvent(new InputEvent('input', { bubbles: true }));
        }
        const t1 = performance.now();
        const expectedValue = values[values.length - 1];
        const immediateApplied = heightApplied(input, prepHeight);
        if (immediateApplied) burstImmediateApplied += 1;
        if (input.value === expectedValue) burstValueImmediate += 1;
        await nextFrame();
        const t2 = performance.now();
        const firstFrameApplied = heightApplied(input, prepHeight);
        if (firstFrameApplied) burstVisibleByFirstFrame += 1;
        let visibleAt = immediateApplied ? 0 : firstFrameApplied ? t2 - t0 : null;
        const extra = await waitUntilApplied(input, prepHeight, 4);
        const t3 = performance.now();
        if (visibleAt === null) visibleAt = extra >= 0 ? t3 - t0 : 0;
        if (extra < 0) burstNeverVisible += 1;
        await flushFrames();
        const d = diffBase(start);
        times.syncBurst.push(t1 - t0);
        times.frameWaitBurst.push(t2 - t1);
        times.timeToVisibleBurst.push(visibleAt);
        counts.basePassesBurst.push(d.base.ChatRoomChatInputChangeHandler ? d.base.ChatRoomChatInputChangeHandler.calls : 0);
        counts.resizePassesBurst.push(d.base.ChatRoomInputResize ? d.base.ChatRoomInputResize.calls : 0);
        counts.baseMsBurst.push(d.base.ChatRoomChatInputChangeHandler ? d.base.ChatRoomChatInputChangeHandler.totalMs : 0);
        const applied = input.value === expectedValue && heightApplied(input, prepHeight);
        if (applied) burstApplied += 1;
      }
      const maxLen = ServerChatMessageMaxLength;
      const longText = 'a'.repeat(maxLen - 50);
      input.value = longText;
      input.dispatchEvent(new InputEvent('input', { bubbles: true }));
      const expectedLabel = String(maxLen - longText.length);
      const longImmediateLabel = label.textContent;
      const longImmediateLabelOk = longImmediateLabel === expectedLabel;
      await flushFrames();
      await flushFrames();
      const labelOk = label.textContent === expectedLabel;
      const longHeightOk = input.style.height.endsWith('px') && input.style.height !== '100%';
      input.value = '';
      input.dispatchEvent(new InputEvent('input', { bubbles: true }));
      await flushFrames();
      return {
        ok: true,
        times,
        counts,
        singleSamples,
        burstSamples,
        burstSize,
        singleApplied,
        burstApplied,
        singleImmediateApplied,
        burstImmediateApplied,
        singleVisibleByFirstFrame,
        burstVisibleByFirstFrame,
        singleValueImmediate,
        burstValueImmediate,
        singleNeverVisible,
        burstNeverVisible,
        labelOk,
        expectedLabel,
        actualLabel: label.textContent,
        longImmediateLabel,
        longImmediateLabelOk,
        longHeightOk
      };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  const BASE_TEXTS = [
    'short message',
    'Hello everyone, how is your day going?',
    'A typical chat message with several words that should wrap across a couple of lines in the chat log.',
    'This is a longer roleplay message. It has punctuation, several sentences, and enough words to wrap across multiple lines inside the chat window so text measurement is exercised properly.',
    'Very long message: ' + 'the quick brown fox jumps over the lazy dog while the chat remains responsive. '.repeat(8),
    'supercalifragilisticexpialidocious_without_spaces_that_should_break_across_lines_for_wrapping_test ' + 'more words '.repeat(8),
    'Mixed text with OOC (out of character) comments, numbers 1234567890, symbols !@#$%^&*(), and normal conversation.',
    'Whisper: a quiet message that is still wrapped and measured by the chat renderer, with a reply context and extra detail.'
  ];

  function checksum(values) {
    let h = 2166136261;
    for (const value of values) {
      const s = String(value);
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      h ^= 31;
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }

  function fragmentBench(unique, rounds) {
    try {
      installMeasureWrapper();
      MainCanvas.font = '14px arial';
      const widths = [180, 240, 320];
      const calls = [];
      for (let r = 0; r < rounds; r++) {
        for (let i = 0; i < BASE_TEXTS.length; i++) {
          const suffix = unique ? ' [u' + r + '_' + i + ']' : '';
          calls.push({ text: BASE_TEXTS[i] + suffix, width: widths[i % widths.length] });
        }
      }
      if (!unique) {
        for (const call of calls.slice(0, BASE_TEXTS.length)) fragmentText(call.text, call.width);
      }
      resetBase();
      const start = readBase();
      const times = [];
      const results = [];
      for (const call of calls) {
        const t0 = performance.now();
        const res = fragmentText(call.text, call.width);
        times.push(performance.now() - t0);
        results.push(res);
      }
      const d = diffBase(start);
      let valid = true;
      for (const res of results) {
        if (!Array.isArray(res) || res.some((line) => typeof line !== 'string')) valid = false;
      }
      return {
        ok: true,
        unique,
        callsCount: calls.length,
        times: { calls: times },
        baseCalls: d.base.fragmentText ? d.base.fragmentText.calls : 0,
        baseMs: d.base.fragmentText ? d.base.fragmentText.totalMs : 0,
        measureCalls: d.measureCalls,
        signature: checksum(results.map((res) => (Array.isArray(res) ? res.join('\\u0001') : 'invalid'))),
        valid,
        sampleLines: Array.isArray(results[2]) ? results[2].length : null
      };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  function wrapSizeBench(unique, rounds) {
    try {
      installMeasureWrapper();
      const width = 240;
      const maxLine = 3;
      const calls = [];
      for (let r = 0; r < rounds; r++) {
        for (let i = 0; i < BASE_TEXTS.length; i++) {
          // Prefix w (not u) keeps wrap-size misses independent from the
          // fragmentText unique workload's cache entries in BCO.
          const suffix = unique ? ' [w' + r + '_' + i + ']' : '';
          calls.push({ text: BASE_TEXTS[i] + suffix, width: width, maxLine: maxLine });
        }
      }
      const runOne = (call) => {
        MainCanvas.font = '14px arial';
        const t0 = performance.now();
        GetWrapTextSize(call.text, call.width, call.maxLine);
        const dt = performance.now() - t0;
        return { dt, font: MainCanvas.font };
      };
      if (!unique) {
        for (const call of calls.slice(0, BASE_TEXTS.length)) runOne(call);
      }
      resetBase();
      const start = readBase();
      const times = [];
      const fonts = [];
      for (const call of calls) {
        MainCanvas.font = '14px arial';
        const t0 = performance.now();
        GetWrapTextSize(call.text, call.width, call.maxLine);
        times.push(performance.now() - t0);
        fonts.push(MainCanvas.font);
      }
      const d = diffBase(start);
      return {
        ok: true,
        unique,
        callsCount: calls.length,
        times: { calls: times },
        baseCalls: d.base.GetWrapTextSize ? d.base.GetWrapTextSize.calls : 0,
        baseMs: d.base.GetWrapTextSize ? d.base.GetWrapTextSize.totalMs : 0,
        measureCalls: d.measureCalls,
        signature: checksum(fonts),
        fonts: fonts.slice(0, BASE_TEXTS.length),
        lastFont: fonts[fonts.length - 1]
      };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  function drawWrapBench(rounds) {
    try {
      installMeasureWrapper();
      const calls = [];
      for (let r = 0; r < rounds; r++) {
        for (let i = 0; i < BASE_TEXTS.length; i++) calls.push(BASE_TEXTS[i]);
      }
      for (let i = 0; i < BASE_TEXTS.length; i++) {
        MainCanvas.font = '14px arial';
        DrawTextWrap(BASE_TEXTS[i], 100, 100, 240, 100, '#ffffff', null, 3);
      }
      resetBase();
      const start = readBase();
      const times = [];
      for (const text of calls) {
        MainCanvas.font = '14px arial';
        const t0 = performance.now();
        DrawTextWrap(text, 100, 100, 240, 100, '#ffffff', null, 3);
        times.push(performance.now() - t0);
      }
      const d = diffBase(start);
      return {
        ok: true,
        callsCount: calls.length,
        times: { calls: times },
        baseCallsFragment: d.base.fragmentText ? d.base.fragmentText.calls : 0,
        baseCallsWrapSize: d.base.GetWrapTextSize ? d.base.GetWrapTextSize.calls : 0,
        baseCallsDraw: d.base.DrawTextWrap ? d.base.DrawTextWrap.calls : 0,
        measureCalls: d.measureCalls,
        lastFont: MainCanvas.font
      };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  function resetQueue() {
    try {
      if (typeof ServerSendRateLimitQueue !== 'undefined' && Array.isArray(ServerSendRateLimitQueue)) ServerSendRateLimitQueue.length = 0;
    } catch (e) {}
    try {
      if (typeof ServerSendRateLimitTimes !== 'undefined' && Array.isArray(ServerSendRateLimitTimes)) ServerSendRateLimitTimes.length = 0;
    } catch (e) {}
  }

  function queuePumpBench(iterationsPerSample, samples) {
    try {
      resetQueue();
      for (let i = 0; i < 100; i++) ServerSendQueueProcess();
      resetBase();
      const start = readBase();
      const times = [];
      for (let s = 0; s < samples; s++) {
        const t0 = performance.now();
        for (let i = 0; i < iterationsPerSample; i++) ServerSendQueueProcess();
        times.push(performance.now() - t0);
      }
      const d = diffBase(start);
      return {
        ok: true,
        iterationsPerSample,
        times: { samples: times },
        baseCalls: d.base.ServerSendQueueProcess ? d.base.ServerSendQueueProcess.calls : 0,
        baseMs: d.base.ServerSendQueueProcess ? d.base.ServerSendQueueProcess.totalMs : 0,
        queueLength: typeof ServerSendRateLimitQueue !== 'undefined' ? ServerSendRateLimitQueue.length : null
      };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  function sendPrepBench(samples) {
    try {
      const times = [];
      let valid = true;
      for (let s = 0; s < samples; s++) {
        const msg = 'Benchmark chat message ' + s + ' with some words and (an OOC note).';
        const t0 = performance.now();
        const result = ChatRoomGenerateChatRoomChatMessage('Chat', msg);
        times.push(performance.now() - t0);
        if (!result || result.Type !== 'Chat' || typeof result.Content !== 'string' || !Array.isArray(result.Dictionary)) valid = false;
      }
      return { ok: true, samples, times: { samples: times }, valid };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  function sendLocalBench(samples) {
    try {
      const savedId = Player.CharacterID;
      Player.CharacterID = '';
      resetQueue();
      resetBase();
      const start = readBase();
      const times = [];
      let okCount = 0;
      try {
        for (let s = 0; s < samples; s++) {
          const msg = 'Local send preparation ' + s + ' with some words.';
          const t0 = performance.now();
          const ok = ChatRoomSendChatMessage(msg);
          times.push(performance.now() - t0);
          if (ok === true) okCount += 1;
        }
      } finally {
        Player.CharacterID = savedId;
      }
      const d = diffBase(start);
      return {
        ok: true,
        samples,
        times: { samples: times },
        okCount,
        baseCalls: d.base.ServerSend ? d.base.ServerSend.calls : 0,
        baseMs: d.base.ServerSend ? d.base.ServerSend.totalMs : 0,
        queueLength: typeof ServerSendRateLimitQueue !== 'undefined' ? ServerSendRateLimitQueue.length : null
      };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  function serverSendIdleBench(iterationsPerSample, samples) {
    try {
      const savedId = Player.CharacterID;
      Player.CharacterID = '';
      resetQueue();
      const payload = { Content: 'x', Type: 'Chat', Dictionary: [] };
      for (let i = 0; i < 50; i++) ServerSend('ChatRoomChat', payload);
      resetBase();
      const start = readBase();
      const times = [];
      try {
        for (let s = 0; s < samples; s++) {
          const t0 = performance.now();
          for (let i = 0; i < iterationsPerSample; i++) ServerSend('ChatRoomChat', payload);
          times.push(performance.now() - t0);
        }
      } finally {
        Player.CharacterID = savedId;
        resetQueue();
      }
      const d = diffBase(start);
      return {
        ok: true,
        iterationsPerSample,
        times: { samples: times },
        baseCalls: d.base.ServerSend ? d.base.ServerSend.calls : 0,
        baseMs: d.base.ServerSend ? d.base.ServerSend.totalMs : 0
      };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  function appendBench(leadingSeparator, prefillCount, trialCount) {
    try {
      const log = freshLog(leadingSeparator);
      for (let i = 0; i < prefillCount; i++) {
        ChatRoomAppendChat(makeMessageDiv('pre-' + i, 'Prefill appended message ' + i + ' with a few words.'));
      }
      const trialDivs = [];
      for (let i = 0; i < trialCount; i++) {
        trialDivs.push(makeMessageDiv('trial-' + i, 'Timed appended message ' + i + ' with some content for the chat log.'));
      }
      resetBase();
      const start = readBase();
      const times = [];
      for (let i = 0; i < trialCount; i++) {
        const t0 = performance.now();
        ChatRoomAppendChat(trialDivs[i]);
        times.push(performance.now() - t0);
      }
      const d = diffBase(start);
      const lastId = 'trial-' + (trialCount - 1);
      const lastEl = ChatRoomMessageGetById(lastId);
      const oldEl = ChatRoomMessageGetById('pre-0');
      const activeCount = countMessages(log);
      const sep = ChatRoomSep.ActiveElem;
      const sepOk = leadingSeparator ? !!(sep && sep.isConnected && sep.classList.contains('chat-room-sep')) : true;
      const lastConnected = !!(lastEl && lastEl.isConnected);
      return {
        ok: true,
        leadingSeparator,
        prefillCount,
        trialCount,
        times: { calls: times },
        baseCalls: d.base.ChatRoomAppendChat ? d.base.ChatRoomAppendChat.calls : 0,
        baseMs: d.base.ChatRoomAppendChat ? d.base.ChatRoomAppendChat.totalMs : 0,
        activeCount,
        logChildren: log.children.length,
        lastLookupOk: !!lastEl,
        lastConnected,
        oldLookupOk: !!oldEl,
        sepOk
      };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  function displayBench(prefillCount, trialCount) {
    try {
      const log = freshLog(false);
      const sender = window.__benchSender;
      for (let i = 0; i < prefillCount; i++) {
        const content = 'Prefill chat message ' + i + ' with typical words for the room.';
        ChatRoomMessageDisplay(makeData('pre-' + i, content), content, sender, { MsgId: 'pre-' + i });
      }
      resetBase();
      const start = readBase();
      const times = [];
      let failed = 0;
      const longText = 'Long chat message: ' + 'the quick brown fox jumps over the lazy dog. '.repeat(12);
      for (let i = 0; i < trialCount; i++) {
        const id = 'display-' + i;
        const content = i % 4 === 0 ? longText + ' #' + i : 'Timed chat message ' + i + ' with some words and punctuation.';
        const t0 = performance.now();
        const node = ChatRoomMessageDisplay(makeData(id, content), content, sender, { MsgId: id });
        times.push(performance.now() - t0);
        if (!node) failed += 1;
      }
      const d = diffBase(start);
      const lastEl = ChatRoomMessageGetById('display-' + (trialCount - 1));
      const oldEl = ChatRoomMessageGetById('pre-0');
      const activeCount = countMessages(log);
      const longEl = ChatRoomMessageGetById('display-0');
      return {
        ok: true,
        prefillCount,
        trialCount,
        times: { calls: times },
        failed,
        baseCallsDisplay: d.base.ChatRoomMessageDisplay ? d.base.ChatRoomMessageDisplay.calls : 0,
        baseCallsAppend: d.base.ChatRoomAppendChat ? d.base.ChatRoomAppendChat.calls : 0,
        baseMsDisplay: d.base.ChatRoomMessageDisplay ? d.base.ChatRoomMessageDisplay.totalMs : 0,
        baseMsAppend: d.base.ChatRoomAppendChat ? d.base.ChatRoomAppendChat.totalMs : 0,
        activeCount,
        logChildren: log.children.length,
        lastLookupOk: !!lastEl,
        oldLookupOk: !!oldEl,
        longRendered: !!longEl && longEl.textContent.indexOf('Long chat message') >= 0
      };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  function receiveBench(prefillCount, trialCount) {
    try {
      const log = freshLog(false);
      const sender = window.__benchSender;
      for (let i = 0; i < prefillCount; i++) {
        const content = 'Prefill receive message ' + i + ' with typical words.';
        ChatRoomMessageDisplay(makeData('pre-' + i, content), content, sender, { MsgId: 'pre-' + i });
      }
      resetBase();
      const start = readBase();
      const times = [];
      let errors = 0;
      const longText = 'Long incoming message: ' + 'a long message body with several words. '.repeat(12);
      for (let i = 0; i < trialCount; i++) {
        const id = 'receive-' + i;
        const content = i % 5 === 0 ? longText + ' #' + i : 'Incoming server chat message ' + i + ' for the room.';
        const t0 = performance.now();
        try {
          ChatRoomMessage(makeData(id, content));
        } catch (e) {
          errors += 1;
        }
        times.push(performance.now() - t0);
      }
      const d = diffBase(start);
      const lastEl = ChatRoomMessageGetById('receive-' + (trialCount - 1));
      const oldEl = ChatRoomMessageGetById('pre-0');
      const activeCount = countMessages(log);
      return {
        ok: true,
        prefillCount,
        trialCount,
        times: { calls: times },
        errors,
        baseCallsMessage: d.base.ChatRoomMessage ? d.base.ChatRoomMessage.calls : 0,
        baseCallsDisplay: d.base.ChatRoomMessageDisplay ? d.base.ChatRoomMessageDisplay.calls : 0,
        baseCallsAppend: d.base.ChatRoomAppendChat ? d.base.ChatRoomAppendChat.calls : 0,
        baseMsMessage: d.base.ChatRoomMessage ? d.base.ChatRoomMessage.totalMs : 0,
        baseMsDisplay: d.base.ChatRoomMessageDisplay ? d.base.ChatRoomMessageDisplay.totalMs : 0,
        baseMsAppend: d.base.ChatRoomAppendChat ? d.base.ChatRoomAppendChat.totalMs : 0,
        activeCount,
        logChildren: log.children.length,
        lastLookupOk: !!lastEl,
        oldLookupOk: !!oldEl
      };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  function chatIntegrity() {
    try {
      const out = {};
      const savedHistory = ChatRoomLastMessage.slice();
      const savedIndex = ChatRoomLastMessageIndex;
      try {
        ChatRoomLastMessage.length = 0;
        ChatRoomLastMessage.push('', 'first history entry', 'second history entry');
        ChatRoomLastMessageIndex = ChatRoomLastMessage.length;
        ChatRoomScrollHistory(true);
        out.historyValue = document.getElementById('InputChat') ? document.getElementById('InputChat').value : null;
        ChatRoomScrollHistory(true);
        out.historyFirst = document.getElementById('InputChat') ? document.getElementById('InputChat').value : null;
        ChatRoomScrollHistory(false);
        out.historyBack = document.getElementById('InputChat') ? document.getElementById('InputChat').value : null;
        out.historyOk = out.historyValue === 'second history entry' && out.historyFirst === 'first history entry' && out.historyBack === 'second history entry';
      } finally {
        ChatRoomLastMessage.length = 0;
        for (const item of savedHistory) ChatRoomLastMessage.push(item);
        ChatRoomLastMessageIndex = savedIndex;
      }
      out.senderKnown = !!(window.__benchSender && ChatRoomCharacter.indexOf(window.__benchSender) >= 0);
      return out;
    } catch (e) {
      return { error: String(e && e.stack || e).slice(0, 800) };
    }
  }

  async function actionSetup() {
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
      const g = AssetGroup.find((x) => x.Name === 'Cloth');
      if (!g) throw new Error('No Cloth group');
      const assets = Asset.filter((a) => a.Group === g && a.Group.Family === Player.AssetFamily);
      const usable = [];
      const rejected = [];
      for (const a of assets) {
        let ok = false;
        try { ok = InventoryAllow(Player, a, undefined, false) === true; } catch (e) { ok = false; }
        if (ok) usable.push(a.Name); else rejected.push(a.Name);
      }
      if (usable.length === 0) throw new Error('No usable Cloth assets');
      window.__benchClothUsable = usable;
      window.__benchClothRejected = rejected;
      CharacterAppearanceSelectedGroup = g;
      AppearanceUseCharacterInPreviewsSetting = false;
      AppearanceSelectedItem = null;
      DialogInventoryBuild(Player, g, true, false);
      AppearancePreviewBuild(Player, g, true);
      CharacterAppearanceCloth = InventoryGet(Player, 'Cloth');
      CharacterAppearanceMode = 'Cloth';
      DialogInventoryOffset = 0;
      AppearanceMenuBuild(Player, g);
      return {
        ok: true,
        screen: CurrentModule + '/' + CurrentScreen,
        totalAssets: assets.length,
        usable: usable.length,
        rejected: rejected.length,
        dialogCount: DialogInventory.length
      };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  async function equipBench(samples, gapMs, simulateInput) {
    try {
      const C = Player;
      const g = AssetGroup.find((x) => x.Name === 'Cloth');
      const names = window.__benchClothUsable || [];
      if (!g || names.length === 0) throw new Error('Cloth setup missing');
      const times = { allow: [], setItem: [], refresh: [], build: [], preview: [], menu: [], total: [] };
      const picks = [];
      const allowResults = [];
      const refreshCalls = [];
      let verified = true;
      resetBase();
      const start = readBase();
      for (let i = 0; i < samples; i++) {
        const cur = InventoryGet(C, 'Cloth');
        let nextName = null;
        for (let attempt = 0; attempt < names.length && !nextName; attempt++) {
          const cand = names[(i * 7 + 3 + attempt) % names.length];
          if (!cur || cur.Asset.Name !== cand) nextName = cand;
        }
        const next = AssetGet(C.AssetFamily, 'Cloth', nextName);
        if (!next) return { ok: false, error: 'missing next asset ' + nextName };
        if (simulateInput) {
          try { window.dispatchEvent(new Event('pointerdown')); } catch (e) {}
        }
        const refreshBefore = window.__benchBase.CharacterRefresh ? window.__benchBase.CharacterRefresh.calls : 0;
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
        const refreshAfter = window.__benchBase.CharacterRefresh ? window.__benchBase.CharacterRefresh.calls : 0;
        times.allow.push(t1 - t0);
        times.setItem.push(t2 - t1);
        times.refresh.push(t3 - t2);
        times.build.push(t4 - t3);
        times.preview.push(t5 - t4);
        times.menu.push(t6 - t5);
        times.total.push(t6 - t0);
        refreshCalls.push(refreshAfter - refreshBefore);
        allowResults.push(allow === true);
        picks.push(nextName);
        const worn = InventoryGet(C, 'Cloth');
        if (!worn || worn.Asset !== next) verified = false;
        if (i < samples - 1 && gapMs > 0) await new Promise((r) => setTimeout(r, gapMs));
      }
      const d = diffBase(start);
      return { ok: true, samples, times, refreshCalls, picks, allowResults, verified, counters: d };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  async function dialogBuildBench(samples, gapMs) {
    try {
      const g = AssetGroup.find((x) => x.Name === 'Cloth');
      if (!g) throw new Error('No Cloth group');
      const times = [];
      let count = 0;
      resetBase();
      const start = readBase();
      for (let i = 0; i < samples; i++) {
        const t0 = performance.now();
        DialogInventoryBuild(Player, g, true, false);
        times.push(performance.now() - t0);
        count = DialogInventory.length;
        if (i < samples - 1 && gapMs > 0) await new Promise((r) => setTimeout(r, gapMs));
      }
      const d = diffBase(start);
      const first = DialogInventory[0] && DialogInventory[0].SortOrder ? DialogInventory[0].SortOrder : null;
      const last = DialogInventory.length ? DialogInventory[DialogInventory.length - 1].SortOrder : null;
      const ordered = (() => {
        for (let i = 1; i < DialogInventory.length; i++) {
          if (String(DialogInventory[i - 1].SortOrder).localeCompare(String(DialogInventory[i].SortOrder), undefined, { numeric: true, sensitivity: 'base' }) > 0) return false;
        }
        return true;
      })();
      return { ok: true, samples, times: { samples: times }, count, first, last, ordered, counters: d };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  function directAllowBench(samples) {
    try {
      const names = window.__benchClothUsable || [];
      if (names.length === 0) throw new Error('Cloth setup missing');
      resetBase();
      const start = readBase();
      const times = [];
      const results = [];
      for (let i = 0; i < samples; i++) {
        const name = names[(i * 3 + 1) % names.length];
        const asset = AssetGet(Player.AssetFamily, 'Cloth', name);
        if (!asset) return { ok: false, error: 'missing asset ' + name };
        const t0 = performance.now();
        const ok = InventoryAllow(Player, asset, undefined, false);
        times.push(performance.now() - t0);
        results.push(ok === true);
      }
      const d = diffBase(start);
      return { ok: true, samples, times: { samples: times }, results, counters: d };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  function appearanceMapBench(samples) {
    try {
      resetBase();
      const start = readBase();
      const times = [];
      const maps = [];
      for (let i = 0; i < samples; i++) {
        const t0 = performance.now();
        maps.push(AssetGetAllAppearanceForCharacter(Player));
        times.push(performance.now() - t0);
      }
      const d = diffBase(start);
      const dump = (m) => JSON.stringify([...m.entries()].map(([k, v]) => [k, v.map((x) => x.Name)]));
      let equal = false;
      try {
        const expected = window.__origGameFns.agaa(Player);
        equal = maps.length > 0 && dump(maps[maps.length - 1]) === dump(expected);
      } catch (e) {}
      const a = maps[maps.length - 1];
      const b = maps[maps.length - 2];
      let freshMap = false;
      let freshArray = false;
      try {
        freshMap = !!(a && b && a !== b);
        const key = a ? [...a.keys()][0] : null;
        freshArray = !!(a && b && key && a.get(key) !== b.get(key));
      } catch (e) {}
      return {
        ok: true,
        samples,
        times: { samples: times },
        equal,
        freshMap,
        freshArray,
        groups: a ? a.size : 0,
        counters: d
      };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  function sortBench(samples) {
    try {
      const saved = DialogInventory;
      DialogInventoryCreateForBench: {
        const g = AssetGroup.find((x) => x.Name === 'Cloth');
        DialogInventoryBuild(Player, g, true, false);
      }
      const real = DialogInventory.slice();
      let seed = 0x1234567;
      const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
      const shuffled = real.slice();
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        const tmp = shuffled[i]; shuffled[i] = shuffled[j]; shuffled[j] = tmp;
      }
      DialogInventory = shuffled.slice();
      window.__origGameFns.sort();
      const expected = DialogInventory.map((i) => i.SortOrder).join('\\u0001');
      let equal = true;
      let returnType = 'undefined';
      resetBase();
      const start = readBase();
      const times = [];
      for (let i = 0; i < samples; i++) {
        DialogInventory = shuffled.slice();
        const t0 = performance.now();
        const r = DialogInventorySort();
        times.push(performance.now() - t0);
        if (r !== undefined) returnType = typeof r;
        if (DialogInventory.map((x) => x.SortOrder).join('\\u0001') !== expected) equal = false;
      }
      const d = diffBase(start);
      DialogInventory = real;
      return { ok: true, samples, times: { samples: times }, equal, returnType, count: real.length, counters: d };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  async function selectionBench(samples, gapMs) {
    try {
      const C = Player;
      const g = AssetGroup.find((x) => x.Name === 'Cloth');
      if (!g) throw new Error('No Cloth group');
      const times = { build: [], disallowLoop: [], total: [] };
      const itemCounts = [];
      resetBase();
      const start = readBase();
      for (let i = 0; i < samples; i++) {
        const t0 = performance.now();
        DialogInventoryBuild(C, g, false, false, false);
        const t1 = performance.now();
        const count = Math.min(20, DialogInventory.length);
        for (let k = 0; k < count; k++) InventoryDisallow(C, DialogInventory[k].Asset);
        const t2 = performance.now();
        times.build.push(t1 - t0);
        times.disallowLoop.push(t2 - t1);
        times.total.push(t2 - t0);
        itemCounts.push(count);
        if (i < samples - 1 && gapMs > 0) await new Promise((r) => setTimeout(r, gapMs));
      }
      const d = diffBase(start);
      return { ok: true, samples, times, itemCounts, counters: d };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  async function dialogGridBench(samples, gapMs, simulateInput) {
    try {
      const C = Player;
      const g = AssetGroup.find((x) => x.Name === 'Cloth');
      const names = window.__benchClothUsable || [];
      if (!g || names.length === 0) throw new Error('Cloth setup missing');
      const times = { build: [], disallowLoop: [], disallowItems: [], remove: [], wear: [], refresh: [], rebuild: [], total: [] };
      const picks = [];
      const refreshCalls = [];
      let verified = true;
      let skill = 0;
      try { skill = typeof SkillGetWithRatio === 'function' ? SkillGetWithRatio(Player, 'Bondage') : 0; } catch (e) { skill = 0; }
      resetBase();
      const start = readBase();
      for (let i = 0; i < samples; i++) {
        const cur = InventoryGet(C, 'Cloth');
        let nextName = null;
        for (let attempt = 0; attempt < names.length && !nextName; attempt++) {
          const cand = names[(i * 5 + 1 + attempt) % names.length];
          if (!cur || cur.Asset.Name !== cand) nextName = cand;
        }
        const next = AssetGet(C.AssetFamily, 'Cloth', nextName);
        if (!next) return { ok: false, error: 'missing next asset ' + nextName };
        if (simulateInput) {
          try { window.dispatchEvent(new Event('pointerdown')); } catch (e) {}
        }
        const t0 = performance.now();
        DialogInventoryBuild(C, g, false, false, false);
        const t1 = performance.now();
        const count = Math.min(20, DialogInventory.length);
        for (let k = 0; k < count; k++) InventoryDisallow(C, DialogInventory[k].Asset);
        const t2 = performance.now();
        const refreshBefore = window.__benchBase.CharacterRefresh ? window.__benchBase.CharacterRefresh.calls : 0;
        InventoryRemove(C, 'Cloth', false);
        const t3 = performance.now();
        InventoryWear(C, next.Name, 'Cloth', 'Default', skill, Player.MemberNumber, null, false);
        const t4 = performance.now();
        CharacterRefresh(C, true, true);
        const t5 = performance.now();
        DialogInventoryBuild(C, g);
        const t6 = performance.now();
        const refreshAfter = window.__benchBase.CharacterRefresh ? window.__benchBase.CharacterRefresh.calls : 0;
        times.build.push(t1 - t0);
        times.disallowLoop.push(t2 - t1);
        times.disallowItems.push(count);
        times.remove.push(t3 - t2);
        times.wear.push(t4 - t3);
        times.refresh.push(t5 - t4);
        times.rebuild.push(t6 - t5);
        times.total.push(t6 - t0);
        refreshCalls.push(refreshAfter - refreshBefore);
        picks.push(next.Name);
        const worn = InventoryGet(C, 'Cloth');
        if (!worn || worn.Asset !== next) verified = false;
        if (i < samples - 1 && gapMs > 0) await new Promise((r) => setTimeout(r, gapMs));
      }
      const d = diffBase(start);
      return { ok: true, samples, times, refreshCalls, picks, verified, counters: d };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  async function equipVisibleBench(samples, gapMs, simulateInput) {
    try {
      const C = Player;
      const g = AssetGroup.find((x) => x.Name === 'Cloth');
      const names = window.__benchClothUsable || [];
      if (!g || names.length === 0) throw new Error('Cloth setup missing');
      const times = { sync: [], frameWait: [], total: [] };
      const picks = [];
      const allowResults = [];
      const refreshCalls = [];
      let verified = true;
      for (let i = 0; i < samples; i++) {
        const cur = InventoryGet(C, 'Cloth');
        let nextName = null;
        for (let attempt = 0; attempt < names.length && !nextName; attempt++) {
          const cand = names[(i * 11 + 5 + attempt) % names.length];
          if (!cur || cur.Asset.Name !== cand) nextName = cand;
        }
        const next = AssetGet(C.AssetFamily, 'Cloth', nextName);
        if (!next) return { ok: false, error: 'missing next asset ' + nextName };
        if (simulateInput) {
          try { window.dispatchEvent(new Event('pointerdown')); } catch (e) {}
        }
        const refreshBefore = window.__benchBase.CharacterRefresh ? window.__benchBase.CharacterRefresh.calls : 0;
        const t0 = performance.now();
        const allow = InventoryAllow(C, next);
        CharacterAppearanceSetItem(C, 'Cloth', next);
        CharacterRefresh(C);
        DialogInventoryBuild(C, g);
        AppearancePreviewBuild(C, g, true);
        AppearanceMenuBuild(C, g);
        const t1 = performance.now();
        await nextFrame();
        const t2 = performance.now();
        const refreshAfter = window.__benchBase.CharacterRefresh ? window.__benchBase.CharacterRefresh.calls : 0;
        times.sync.push(t1 - t0);
        times.frameWait.push(t2 - t1);
        times.total.push(t2 - t0);
        refreshCalls.push(refreshAfter - refreshBefore);
        allowResults.push(allow === true);
        picks.push(nextName);
        const worn = InventoryGet(C, 'Cloth');
        if (!worn || worn.Asset !== next) verified = false;
        if (i < samples - 1 && gapMs > 0) await new Promise((r) => setTimeout(r, gapMs));
      }
      return { ok: true, samples, times, refreshCalls, picks, allowResults, verified };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  async function restraintBench(samples, gapMs) {
    try {
      const C = Player;
      const g = AssetGroup.find((x) => x.Name === 'Cloth');
      const names = window.__benchClothUsable || [];
      if (!g || names.length === 0) throw new Error('Cloth setup missing');
      const times = {
        buildBefore: [], disallowLoop: [], remove: [], wear: [], refresh: [], rebuild: [],
        syncTotal: [], frameWait: [], total: []
      };
      const refreshCalls = [];
      let verified = true;
      let skill = 0;
      try { skill = typeof SkillGetWithRatio === 'function' ? SkillGetWithRatio(Player, 'Bondage') : 0; } catch (e) { skill = 0; }
      for (let i = 0; i < samples; i++) {
        const cur = InventoryGet(C, 'Cloth');
        let nextName = null;
        for (let attempt = 0; attempt < names.length && !nextName; attempt++) {
          const cand = names[(i * 9 + 2 + attempt) % names.length];
          if (!cur || cur.Asset.Name !== cand) nextName = cand;
        }
        const next = AssetGet(C.AssetFamily, 'Cloth', nextName);
        if (!next) return { ok: false, error: 'missing next asset ' + nextName };
        const t0 = performance.now();
        DialogInventoryBuild(C, g, false, false, false);
        const t1 = performance.now();
        const count = Math.min(20, DialogInventory.length);
        for (let k = 0; k < count; k++) InventoryDisallow(C, DialogInventory[k].Asset);
        const t2 = performance.now();
        const refreshBefore = window.__benchBase.CharacterRefresh ? window.__benchBase.CharacterRefresh.calls : 0;
        InventoryRemove(C, 'Cloth', false);
        const t3 = performance.now();
        InventoryWear(C, next.Name, 'Cloth', 'Default', skill, Player.MemberNumber, null, false);
        const t4 = performance.now();
        CharacterRefresh(C, true, true);
        const t5 = performance.now();
        DialogInventoryBuild(C, g);
        const t6 = performance.now();
        await nextFrame();
        const t7 = performance.now();
        const refreshAfter = window.__benchBase.CharacterRefresh ? window.__benchBase.CharacterRefresh.calls : 0;
        times.buildBefore.push(t1 - t0);
        times.disallowLoop.push(t2 - t1);
        times.remove.push(t3 - t2);
        times.wear.push(t4 - t3);
        times.refresh.push(t5 - t4);
        times.rebuild.push(t6 - t5);
        times.syncTotal.push(t6 - t0);
        times.frameWait.push(t7 - t6);
        times.total.push(t7 - t0);
        refreshCalls.push(refreshAfter - refreshBefore);
        const worn = InventoryGet(C, 'Cloth');
        if (!worn || worn.Asset !== next) verified = false;
        if (i < samples - 1 && gapMs > 0) await new Promise((r) => setTimeout(r, gapMs));
      }
      return { ok: true, samples, times, refreshCalls, verified };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  async function addonCheck() {
    try {
      if (!window.__addonCalls) return { ok: false, error: 'addon mode is not enabled' };
      const base = window.__benchBase;
      const results = {};
      const beforeCalls = {};
      const beforeBase = {};
      const track = (name) => {
        beforeCalls[name] = window.__addonCalls[name] || 0;
        beforeBase[name] = base[name] ? base[name].calls : 0;
      };
      const record = (name) => {
        const hooked = typeof window[name] === 'function';
        const addonCalls = (window.__addonCalls[name] || 0) - beforeCalls[name];
        const baseCalls = base[name] ? base[name].calls - beforeBase[name] : 0;
        results[name] = { hooked, addonCalls, baseCalls, ok: hooked && addonCalls >= 1 && baseCalls >= 1 };
      };
      const input = document.getElementById('InputChat');
      if (input) {
        track('ChatRoomChatInputChangeHandler');
        input.value = 'addon check input';
        input.dispatchEvent(new InputEvent('input', { bubbles: true }));
        await flushFrames();
        record('ChatRoomChatInputChangeHandler');
      }
      track('ChatRoomAppendChat');
      freshLog(false);
      ChatRoomAppendChat(makeMessageDiv('addon-append-1', 'Addon delegation append check'));
      record('ChatRoomAppendChat');
      const sender = window.__benchSender;
      if (sender && typeof ChatRoomMessageDisplay === 'function') {
        track('ChatRoomMessageDisplay');
        ChatRoomMessageDisplay(makeData('addon-display-1', 'Addon delegation display check'), 'Addon delegation display check', sender, { MsgId: 'addon-display-1' });
        record('ChatRoomMessageDisplay');
      }
      if (typeof DialogInventorySort === 'function') {
        const saved = DialogInventory;
        DialogInventory = [{ SortOrder: 'b' }, { SortOrder: 'a' }];
        track('DialogInventorySort');
        DialogInventorySort();
        record('DialogInventorySort');
        DialogInventory = saved;
      }
      if (typeof InventoryReplaceAppearance === 'function' && typeof CharacterLoadSimple === 'function') {
        try {
          const helper = CharacterLoadSimple('InventoryAllow');
          track('InventoryReplaceAppearance');
          InventoryReplaceAppearance(helper, helper.Appearance.slice());
          record('InventoryReplaceAppearance');
        } catch (e) {
          results.InventoryReplaceAppearance = { ok: false, error: String(e) };
        }
      }
      if (typeof AssetGetAllAppearanceForCharacter === 'function') {
        track('AssetGetAllAppearanceForCharacter');
        AssetGetAllAppearanceForCharacter(Player);
        record('AssetGetAllAppearanceForCharacter');
      }
      if (typeof ServerSendQueueProcess === 'function') {
        try {
          if (typeof ServerSendRateLimitQueue !== 'undefined' && Array.isArray(ServerSendRateLimitQueue)) ServerSendRateLimitQueue.length = 0;
        } catch (e) {}
        track('ServerSendQueueProcess');
        ServerSendQueueProcess();
        record('ServerSendQueueProcess');
      }
      if (typeof MainCanvas !== 'undefined') MainCanvas.font = '14px arial';
      if (typeof fragmentText === 'function') {
        track('fragmentText');
        fragmentText('addon delegation wrapped text', 200);
        record('fragmentText');
      }
      if (typeof GetWrapTextSize === 'function') {
        if (typeof MainCanvas !== 'undefined') MainCanvas.font = '14px arial';
        track('GetWrapTextSize');
        GetWrapTextSize('addon delegation wrap size', 200, 1);
        record('GetWrapTextSize');
      }
      if (input) {
        input.value = '';
        input.dispatchEvent(new InputEvent('input', { bubbles: true }));
      }
      await flushFrames();
      const names = Object.keys(results);
      return {
        ok: names.every((n) => results[n].ok === true),
        targets: names,
        results,
        addonCalls: { ...window.__addonCalls }
      };
    } catch (e) {
      return { ok: false, error: String(e && e.stack || e).slice(0, 1200) };
    }
  }

  return {
    setupChat,
    inputBench,
    addonCheck,
    equipVisibleBench,
    restraintBench,
    fragmentBench,
    wrapSizeBench,
    drawWrapBench,
    queuePumpBench,
    sendPrepBench,
    sendLocalBench,
    serverSendIdleBench,
    appendBench,
    displayBench,
    receiveBench,
    chatIntegrity,
    actionSetup,
    equipBench,
    dialogBuildBench,
    directAllowBench,
    appearanceMapBench,
    sortBench,
    selectionBench,
    dialogGridBench,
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

const CACHE_EXPR = `(() => {
  try {
    if (!window.BCO || !window.BCO.getDiagnostics) return JSON.stringify(null);
    const d = BCO.getDiagnostics();
    return JSON.stringify(d && d.caches ? d.caches : null);
  } catch (e) {
    return JSON.stringify({ error: String(e).slice(0, 400) });
  }
})()`;

async function waitForPreload(evaluate, timeoutMs = 8000) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    try {
      last = JSON.parse(
        await evaluate(`(() => {
          const d = window.BCO && BCO.getDiagnostics ? BCO.getDiagnostics() : null;
          const m = d && Array.isArray(d.modules) ? d.modules.find((x) => x.id === 'menu-preload') : null;
          return JSON.stringify(m ? m.stats : null);
        })()`),
      );
    } catch {
      last = null;
    }
    if (last && (last.finished || last.unavailable)) return { state: last, waitedMs: Date.now() - start };
    if (!last && Date.now() - start > 3000) return { state: null, waitedMs: Date.now() - start };
    await sleep(200);
  }
  return { state: last, waitedMs: Date.now() - start };
}

async function captureMemory(game, evaluate) {
  const out = {};
  try {
    const heap = await game.send('Runtime.getHeapUsage');
    out.cdpHeap = { usedSize: heap.usedSize, totalSize: heap.totalSize };
  } catch (e) {
    out.cdpHeapError = String((e && e.message) || e);
  }
  try {
    out.bcoCaches = JSON.parse(await evaluate(CACHE_EXPR));
  } catch (e) {
    out.bcoCachesError = String((e && e.message) || e);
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
  return out;
}

async function callPage(game, name, ...args) {
  const expr = `window.__v161[${JSON.stringify(name)}].apply(null, ${JSON.stringify(args)})`;
  const value = await game.evaluate(expr, true);
  if (!value || typeof value !== 'object') {
    return { ok: false, error: `page call ${name} returned no object: ${String(value)}` };
  }
  return value;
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

function summarizeObject(result) {
  if (!result || result.ok !== true) return result;
  const out = { ...result };
  if (result.times && typeof result.times === 'object') {
    out.summary = {};
    for (const [key, values] of Object.entries(result.times)) out.summary[key] = analyze(values);
  }
  if (result.counts && typeof result.counts === 'object') {
    out.countStats = {};
    for (const [key, values] of Object.entries(result.counts)) out.countStats[key] = analyze(values);
  }
  return out;
}

function summarizeError(result) {
  return result && result.ok === true ? result : result;
}

async function prepareVariant(variant) {
  const game = await openLiveGame();
  const { evaluate } = game;
  try {
    const wrapInfo = JSON.parse(await evaluate(INSTALL_WRAPPERS_EXPR));
    let addonInstall = null;
    if (ADDON_MODE) {
      addonInstall = JSON.parse(await evaluate(INSTALL_ADDON_EXPR));
      if (!addonInstall.ok) throw new Error(`${variant.name} simulated addon failed: ${addonInstall.error}`);
    }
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
    let preload = null;
    if (variant.source) preload = await waitForPreload(evaluate, 8000);
    const setup = JSON.parse(await evaluate(SETUP_SEEDED));
    if (!setup.ok) throw new Error(`${variant.name} setup failed: ${setup.error}`);
    await sleep(300);
    await evaluate(PAGE_LIBRARY);
    const chatSetup = await callPage(game, 'setupChat');
    if (!chatSetup.ok) throw new Error(`${variant.name} chat setup failed: ${chatSetup.error}`);
    return { game, wrapInfo, addonInstall, startInfo, startupDiag, preload, setup, chatSetup };
  } catch (error) {
    game.close();
    throw error;
  }
}

async function runVariant(variant) {
  console.log(`\n=== Variant ${variant.name} (${variant.kind}${variant.label ? ': ' + variant.label : ''}) ===`);
  const prepared = await prepareVariant(variant);
  const { game, wrapInfo, addonInstall, startInfo, startupDiag, preload, setup, chatSetup } = prepared;
  const { evaluate } = game;
  const result = {
    label: variant.name,
    sourceKind: variant.kind,
    sourceLabel: variant.label || null,
    bytes: variant.source ? Buffer.byteLength(variant.source, 'utf8') : 0,
    sha256: variant.source ? createHash('sha256').update(Buffer.from(variant.source, 'utf8')).digest('hex') : null,
    browserProduct: game.browserVersion || null,
    addonMode: ADDON_MODE,
    addonInstall,
    startInfo,
    wrapInfo,
    startupDiag,
    preload,
    setup,
    chatSetup,
    chat: {},
    actions: {},
    integrity: {},
    memory: {},
    errors: [],
    consoleWarnings: 0,
  };

  try {
    if (ADDON_MODE) {
      console.log('  addon: external hook delegation check');
      result.addonCheck = await callPage(game, 'addonCheck');
      if (!result.addonCheck.ok) {
        console.log('  addon: check FAILED ' + JSON.stringify(result.addonCheck.results || result.addonCheck.error));
      }
    }
    if (!SKIP_CHAT) {
      console.log('  chat: input');
      result.chat.input = summarizeObject(await callPage(game, 'inputBench', CHAT_SAMPLES, CHAT_SAMPLES, 8));
      console.log('  chat: fragmentText');
      result.chat.fragmentUnique = summarizeObject(await callPage(game, 'fragmentBench', true, WRAP_ROUNDS));
      result.chat.fragmentRepeat = summarizeObject(await callPage(game, 'fragmentBench', false, WRAP_ROUNDS));
      console.log('  chat: GetWrapTextSize');
      result.chat.wrapSizeUnique = summarizeObject(await callPage(game, 'wrapSizeBench', true, WRAP_ROUNDS));
      result.chat.wrapSizeRepeat = summarizeObject(await callPage(game, 'wrapSizeBench', false, WRAP_ROUNDS));
      console.log('  chat: DrawTextWrap');
      result.chat.drawTextWrap = summarizeObject(await callPage(game, 'drawWrapBench', WRAP_ROUNDS));
      console.log('  chat: send prep / queue pump / ServerSend idle');
      result.chat.sendPrep = summarizeObject(await callPage(game, 'sendPrepBench', Math.min(CHAT_SAMPLES * 4, 96)));
      result.chat.sendLocal = summarizeObject(await callPage(game, 'sendLocalBench', Math.min(CHAT_SAMPLES * 4, 96)));
      result.chat.queuePump = summarizeObject(await callPage(game, 'queuePumpBench', 2000, Math.min(CHAT_SAMPLES, 12)));
      result.chat.serverSendIdle = summarizeObject(await callPage(game, 'serverSendIdleBench', 2000, Math.min(CHAT_SAMPLES, 12)));
      console.log('  chat: append pure / leading separator');
      result.chat.appendPure = summarizeObject(await callPage(game, 'appendBench', false, 55, 40));
      result.chat.appendLeadingSep = summarizeObject(await callPage(game, 'appendBench', true, 55, 40));
      console.log('  chat: display / receive pipeline');
      result.chat.display = summarizeObject(await callPage(game, 'displayBench', 60, 30));
      result.chat.receive = summarizeObject(await callPage(game, 'receiveBench', 60, 30));
      result.integrity.chat = await callPage(game, 'chatIntegrity');
      result.integrity.input = {
        labelOk: result.chat.input.labelOk,
        longHeightOk: result.chat.input.longHeightOk,
        singleApplied: result.chat.input.singleApplied,
        singleSamples: result.chat.input.singleSamples,
        burstApplied: result.chat.input.burstApplied,
        burstSamples: result.chat.input.burstSamples,
        singleImmediateApplied: result.chat.input.singleImmediateApplied,
        burstImmediateApplied: result.chat.input.burstImmediateApplied,
        singleVisibleByFirstFrame: result.chat.input.singleVisibleByFirstFrame,
        burstVisibleByFirstFrame: result.chat.input.burstVisibleByFirstFrame,
        singleValueImmediate: result.chat.input.singleValueImmediate,
        burstValueImmediate: result.chat.input.burstValueImmediate,
        singleNeverVisible: result.chat.input.singleNeverVisible,
        burstNeverVisible: result.chat.input.burstNeverVisible,
        longImmediateLabel: result.chat.input.longImmediateLabel,
        longImmediateLabelOk: result.chat.input.longImmediateLabelOk,
      };
      result.integrity.chatFlow = {
        displayFailed: result.chat.display.failed,
        displayOldLookupOk: result.chat.display.oldLookupOk,
        displayLastLookupOk: result.chat.display.lastLookupOk,
        displayLongRendered: result.chat.display.longRendered,
        receiveErrors: result.chat.receive.errors,
        receiveOldLookupOk: result.chat.receive.oldLookupOk,
        receiveLastLookupOk: result.chat.receive.lastLookupOk,
        appendPureLastConnected: result.chat.appendPure.lastConnected,
        appendSepOk: result.chat.appendLeadingSep.sepOk,
        historyOk: result.integrity.chat.historyOk,
      };
    }

    if (!SKIP_ACTION) {
      console.log('  actions: setup');
      const actionSetup = await callPage(game, 'actionSetup');
      result.actions.setup = actionSetup;
      if (!actionSetup.ok) throw new Error(`${variant.name} action setup failed: ${actionSetup.error}`);
      console.log('  actions: equip sequence');
      result.actions.equip = summarizeObject(await callPage(game, 'equipBench', ACTION_SAMPLES, Math.min(300, GAP_MS), true));
      console.log('  actions: dialog build repeat');
      result.actions.dialogBuild = summarizeObject(await callPage(game, 'dialogBuildBench', Math.min(ACTION_SAMPLES, 15), 40));
      console.log('  actions: direct InventoryAllow');
      result.actions.directAllow = summarizeObject(await callPage(game, 'directAllowBench', Math.min(ACTION_SAMPLES * 2, 24)));
      console.log('  actions: appearance map / sort');
      result.actions.appearanceMap = summarizeObject(await callPage(game, 'appearanceMapBench', Math.min(ACTION_SAMPLES, 12)));
      result.actions.sort = summarizeObject(await callPage(game, 'sortBench', Math.min(ACTION_SAMPLES, 12)));
      console.log('  actions: selection / status');
      result.actions.selection = summarizeObject(await callPage(game, 'selectionBench', ACTION_SAMPLES, 100));
      console.log('  actions: remove / wear / refresh / rebuild (scripted struggle-apply approximation)');
      result.actions.dialogGrid = summarizeObject(await callPage(game, 'dialogGridBench', ACTION_SAMPLES, Math.min(250, GAP_MS), true));
      console.log('  actions: equip sync + first-frame wait');
      result.actions.equipVisible = summarizeObject(await callPage(game, 'equipVisibleBench', ACTION_SAMPLES, Math.min(300, GAP_MS), true));
      console.log('  actions: restraint apply approximation sync + first-frame wait');
      result.actions.restraint = summarizeObject(await callPage(game, 'restraintBench', ACTION_SAMPLES, Math.min(250, GAP_MS)));
      result.integrity.actions = {
        equipVerified: result.actions.equip.verified,
        equipAllowAllTrue: Array.isArray(result.actions.equip.allowResults) && result.actions.equip.allowResults.every(Boolean),
        equipRefreshCalls: result.actions.equip.refreshCalls,
        equipVisibleVerified: result.actions.equipVisible.verified,
        equipVisibleRefreshCalls: result.actions.equipVisible.refreshCalls,
        restraintVerified: result.actions.restraint.verified,
        restraintRefreshCalls: result.actions.restraint.refreshCalls,
        dialogBuildOrdered: result.actions.dialogBuild.ordered,
        directAllowAllTrue: Array.isArray(result.actions.directAllow.results) && result.actions.directAllow.results.every(Boolean),
        appearanceMapEqual: result.actions.appearanceMap.equal,
        appearanceMapFreshMap: result.actions.appearanceMap.freshMap,
        appearanceMapFreshArray: result.actions.appearanceMap.freshArray,
        sortEqual: result.actions.sort.equal,
        sortReturnUndefined: result.actions.sort.returnType === 'undefined',
        dialogGridVerified: result.actions.dialogGrid.verified,
        dialogGridRefreshCalls: result.actions.dialogGrid.refreshCalls,
      };
    }

    console.log('  final diagnostics / memory');
    result.finalDiag = JSON.parse(await evaluate(DIAG_EXPR));
    result.memory.afterAll = await captureMemory(game, evaluate);
    result.errors = game.consoleLines.filter((line) => line.type === 'exception' || line.type === 'error');
    result.consoleWarnings = game.consoleLines.filter((line) => line.type === 'warning').length;
    result.ok = true;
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

function printVariantSummary(variants) {
  const names = Object.keys(variants);
  console.log('\n=== Summary (median ms unless noted; n in brackets) ===');
  const rows = [
    ['input sync single', (r) => r.chat.input && r.chat.input.summary && r.chat.input.summary.syncSingle, true],
    ['input sync burst(8)', (r) => r.chat.input && r.chat.input.summary && r.chat.input.summary.syncBurst, true],
    ['input immediate single (count)', (r) => r.chat.input && r.chat.input.singleSamples ? { median: r.chat.input.singleImmediateApplied, n: r.chat.input.singleSamples } : null, true],
    ['input immediate burst (count)', (r) => r.chat.input && r.chat.input.burstSamples ? { median: r.chat.input.burstImmediateApplied, n: r.chat.input.burstSamples } : null, true],
    ['input 1st-frame single (count)', (r) => r.chat.input && r.chat.input.singleSamples ? { median: r.chat.input.singleVisibleByFirstFrame, n: r.chat.input.singleSamples } : null, true],
    ['input 1st-frame burst (count)', (r) => r.chat.input && r.chat.input.burstSamples ? { median: r.chat.input.burstVisibleByFirstFrame, n: r.chat.input.burstSamples } : null, true],
    ['input time-to-visible single', (r) => r.chat.input && r.chat.input.summary && r.chat.input.summary.timeToVisibleSingle, true],
    ['input time-to-visible burst', (r) => r.chat.input && r.chat.input.summary && r.chat.input.summary.timeToVisibleBurst, true],
    ['input base passes/burst', (r) => r.chat.input && r.chat.input.countStats && r.chat.input.countStats.basePassesBurst, false],
    ['fragmentText unique', (r) => r.chat.fragmentUnique && r.chat.fragmentUnique.summary && r.chat.fragmentUnique.summary.calls, true],
    ['fragmentText repeat', (r) => r.chat.fragmentRepeat && r.chat.fragmentRepeat.summary && r.chat.fragmentRepeat.summary.calls, true],
    ['GetWrapTextSize unique', (r) => r.chat.wrapSizeUnique && r.chat.wrapSizeUnique.summary && r.chat.wrapSizeUnique.summary.calls, true],
    ['GetWrapTextSize repeat', (r) => r.chat.wrapSizeRepeat && r.chat.wrapSizeRepeat.summary && r.chat.wrapSizeRepeat.summary.calls, true],
    ['DrawTextWrap', (r) => r.chat.drawTextWrap && r.chat.drawTextWrap.summary && r.chat.drawTextWrap.summary.calls, true],
    ['send prep', (r) => r.chat.sendPrep && r.chat.sendPrep.summary && r.chat.sendPrep.summary.samples, true],
    ['send local prep', (r) => r.chat.sendLocal && r.chat.sendLocal.summary && r.chat.sendLocal.summary.samples, true],
    ['queue pump empty x2000', (r) => r.chat.queuePump && r.chat.queuePump.summary && r.chat.queuePump.summary.samples, true],
    ['ServerSend idle x2000', (r) => r.chat.serverSendIdle && r.chat.serverSendIdle.summary && r.chat.serverSendIdle.summary.samples, true],
    ['append pure', (r) => r.chat.appendPure && r.chat.appendPure.summary && r.chat.appendPure.summary.calls, true],
    ['append leading sep', (r) => r.chat.appendLeadingSep && r.chat.appendLeadingSep.summary && r.chat.appendLeadingSep.summary.calls, true],
    ['message display', (r) => r.chat.display && r.chat.display.summary && r.chat.display.summary.calls, true],
    ['message receive', (r) => r.chat.receive && r.chat.receive.summary && r.chat.receive.summary.calls, true],
    ['equip total', (r) => r.actions.equip && r.actions.equip.summary && r.actions.equip.summary.total, true],
    ['equip sync + first-frame', (r) => r.actions.equipVisible && r.actions.equipVisible.summary && r.actions.equipVisible.summary.total, true],
    ['equip refresh calls/action', (r) => r.actions.equip && Array.isArray(r.actions.equip.refreshCalls) ? { median: Math.max(...r.actions.equip.refreshCalls), n: r.actions.equip.refreshCalls.length } : null, true],
    ['restraint approx total', (r) => r.actions.restraint && r.actions.restraint.summary && r.actions.restraint.summary.total, true],
    ['restraint refresh calls/action', (r) => r.actions.restraint && Array.isArray(r.actions.restraint.refreshCalls) ? { median: Math.max(...r.actions.restraint.refreshCalls), n: r.actions.restraint.refreshCalls.length } : null, true],
    ['equip CharacterRefresh', (r) => r.actions.equip && r.actions.equip.summary && r.actions.equip.summary.refresh, true],
    ['equip DialogInventoryBuild', (r) => r.actions.equip && r.actions.equip.summary && r.actions.equip.summary.build, true],
    ['dialog build repeat', (r) => r.actions.dialogBuild && r.actions.dialogBuild.summary && r.actions.dialogBuild.summary.samples, true],
    ['direct InventoryAllow', (r) => r.actions.directAllow && r.actions.directAllow.summary && r.actions.directAllow.summary.samples, true],
    ['appearance map', (r) => r.actions.appearanceMap && r.actions.appearanceMap.summary && r.actions.appearanceMap.summary.samples, true],
    ['inventory sort', (r) => r.actions.sort && r.actions.sort.summary && r.actions.sort.summary.samples, true],
    ['selection disallow loop', (r) => r.actions.selection && r.actions.selection.summary && r.actions.selection.summary.disallowLoop, true],
    ['remove/wear/refresh/rebuild total', (r) => r.actions.dialogGrid && r.actions.dialogGrid.summary && r.actions.dialogGrid.summary.total, true],
    ['  remove', (r) => r.actions.dialogGrid && r.actions.dialogGrid.summary && r.actions.dialogGrid.summary.remove, true],
    ['  wear', (r) => r.actions.dialogGrid && r.actions.dialogGrid.summary && r.actions.dialogGrid.summary.wear, true],
    ['  refresh', (r) => r.actions.dialogGrid && r.actions.dialogGrid.summary && r.actions.dialogGrid.summary.refresh, true],
    ['addon check (1=ok)', (r) => r.addonCheck ? { median: r.addonCheck.ok ? 1 : 0, n: r.addonCheck.targets ? r.addonCheck.targets.length : 1 } : null, true],
  ];
  for (const [label, getter, ms] of rows) {
    let line = label.padEnd(34);
    for (const n of names) {
      const s = getter(variants[n]);
      const v = s ? (ms ? s.median : s.median) : null;
      line += ' ' + n + '=' + fmt(v) + (s ? '(' + s.n + ')' : '');
    }
    console.log(line);
  }
}

async function main() {
  const variants = parseVariants(VARIANTS_SPEC);
  for (const variant of variants) {
    console.log(`queued ${variant.name}: ${variant.kind}${variant.label ? ' ' + variant.label : ''} ${variant.source ? Buffer.byteLength(variant.source) + ' bytes' : ''}`);
  }
  console.log(`BCO v1.6.1 live R135 end-to-end chat/action benchmark (headless Chrome, real R135 page, NOT logged in, synthetic player/room).`);
  console.log(`This is not logged-in gameplay and excludes network/server latency. browser: ${BROWSER || 'not found'}`);
  console.log(`settings: chatSamples=${CHAT_SAMPLES}, wrapRounds=${WRAP_ROUNDS}, actionSamples=${ACTION_SAMPLES}, gapMs=${GAP_MS}, skipChat=${SKIP_CHAT}, skipAction=${SKIP_ACTION}, addonMode=${ADDON_MODE}`);

  const out = {
    startedAt: new Date().toISOString(),
    url: LIVE_URL,
    evidenceLevel: 'headless Chrome on live R135 page, not logged in, seeded synthetic player and synthetic chat room; local scripted call timings, not logged-in gameplay; network/server excluded',
    node: process.version,
    platform: `${os.platform()} ${os.release()} ${os.arch()}`,
    browserPath: BROWSER || null,
    browserProduct: null,
    settings: {
      chatSamples: CHAT_SAMPLES,
      wrapRounds: WRAP_ROUNDS,
      actionSamples: ACTION_SAMPLES,
      gapMs: GAP_MS,
      skipChat: SKIP_CHAT,
      skipAction: SKIP_ACTION,
      addonMode: ADDON_MODE,
      addonTargets: ADDON_MODE ? ADDON_TARGETS : [],
      variantsSpec: VARIANTS_SPEC,
    },
    variants: {},
    notes: [
      'All times are synchronous main-thread execution on the live R135 page, measured with performance.now(); they exclude network and server processing.',
      'Base wrapper call counters/times measure the wrapped original game functions; BCO hook/SDK overhead is the difference between wall time and base time where the outer function is wrapped.',
      'Input syncSingle is the synchronous dispatch cost. singleImmediateApplied counts events whose Label/height state was already updated when dispatch returned (vanilla synchronous behavior); BCO rAF deferral can report 0 immediately and update in the next frame. timeToVisibleSingle/Burst is 0 when immediate, otherwise elapsed time until the state was observed applied at a rAF (includes display refresh wait, not pure JS work). frameWaitSingle/frameWaitBurst is the wait to the next frame, not pure JS work.',
      'ChatRoomSendChatMessage local prep runs with Player.CharacterID temporarily empty so ServerSend returns before queueing/socket traffic. No network message is sent.',
      'equipVisible and restraint add one requestAnimationFrame wait after the synchronous action work as a first-frame/paint-readiness proxy; it includes display refresh wait and is not a paint timestamp or logged-in feel measurement.',
      'CharacterRefresh call counts per action are measured by the pre-BCO base wrapper; they show whether BCO adds refresh calls relative to vanilla for the same scripted action. The restraint sequence is a scripted R135 Dialog.js approximation of the struggle success apply path, not the real minigame.',
      'BCO_V161_ADDON=1 registers one simulated external Mod SDK addon (priority -10, inner to BCO fast paths) before the variant. That is a hook-chain simulation, not a real CRABS/BCX/BCTweaks install.',
      'ServerSendQueueProcess empty-queue and ServerSend idle measurements use an emptied queue and run with CharacterID empty; no network traffic is generated.',
      'The remove/wear/refresh/rebuild sequence is a scripted R135 Dialog.js approximation of the struggle success apply path, not a real minigame or dialog session.',
      'Live page headless Chrome without GPU; one fresh browser profile per variant; not logged in; no real addons or Violentmonkey installation.',
    ],
  };

  for (const variant of variants) {
    const res = await runVariant(variant);
    out.variants[variant.name] = res;
    if (variant.name === variants[0].name || !out.browserProduct) out.browserProduct = res.browserProduct || out.browserProduct;
    console.log(`  -> ${variant.name}: ok=${res.ok}${res.error ? ' error=' + res.error.split('\n')[0] : ''} errors=${res.errors.length}`);
    if (!res.ok) {
      console.log(`     ${res.error}`);
    }
  }
  const firstGame = Object.values(out.variants).find((r) => r.ok);
  if (firstGame && firstGame.browserProduct) out.browserProduct = firstGame.browserProduct;
  // Browser product was not attached to variant results; fetch from first variant's page is
  // recorded only in the process output. Keep browserPath; per-run product is optional.
  out.finishedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(out, null, 2));
  printVariantSummary(out.variants);
  console.log(`\nWrote ${OUT_PATH}`);
}

main().catch((error) => {
  console.error('benchmark-live-v161 failed:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
