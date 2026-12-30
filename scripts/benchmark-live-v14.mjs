#!/usr/bin/env node
/**
 * BCO v1.4 live R135 menu comparison harness (v1.3.0 vs v1.4.0).
 *
 * Runs the real, live Bondage Club R135 page in headless Chrome (CDP) in the
 * browser's default state: NOT logged in. It creates the same seeded synthetic
 * player in both variants (420 owned appearance items, 8 wardrobe outfits,
 * fixed Math.random seed) and measures menu opens, cache correctness, preview
 * warming, memory/heap checkpoints, DOM counters, long tasks and a headless rAF
 * frame-interval proxy. See benchmarks/v1.4-live-results.md for results and
 * scope limits.
 *
 * This is NOT logged-in gameplay, not a real user session and not a real FPS or
 * gameplay frame-time profile. It needs network access to the live R135 page and
 * a local Chrome/Edge browser. No dependencies are used (raw CDP over WebSocket).
 *
 * Usage:
 *   node scripts/benchmark-live-v14.mjs
 *
 * Environment:
 *   BCO_BROWSER           Chrome/Edge executable path (auto-detected if unset)
 *   BCO_V14_ARTIFACT      v1.4 artifact path (default dist/bco.user.js)
 *   BCO_V13_ARTIFACT      v1.3 artifact file path; default reads
 *                         `git show d3ad7eb:dist/bco.user.js` (v1.3.0 baseline)
 *   BCO_V13_GIT_REF       git ref for the v1.3 baseline (default d3ad7eb)
 *   BCO_V14_LIVE_OUT      raw JSON output path (default benchmarks/v1.4-live-raw.json)
 *   BCO_V14_WARM_WAIT_MS  max wait for idle preview warming (default 90000)
 *   BCO_V14_PROBE=1       run the optional focused warm-open probe (off by default)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const LIVE_URL = 'https://www.bondageprojects.elementfx.com/R135/BondageClub/';
const V14_PATH = path.resolve(ROOT, process.env.BCO_V14_ARTIFACT || 'dist/bco.user.js');
const V13_REF = process.env.BCO_V13_GIT_REF || 'd3ad7eb';
const OUT_PATH = path.resolve(ROOT, process.env.BCO_V14_LIVE_OUT || 'benchmarks/v1.4-live-raw.json');
const WARM_WAIT_MS_MAX = 600000;
const WARM_WAIT_MS = Math.min(
  WARM_WAIT_MS_MAX,
  Math.max(1000, Number.parseInt(process.env.BCO_V14_WARM_WAIT_MS || '90000', 10) || 90000),
);
const RUN_PROBE = process.env.BCO_V14_PROBE === '1';
const ONLY_WARMING = process.env.BCO_V14_ONLY_WARMING === '1';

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

function readBaseline() {
  if (process.env.BCO_V13_ARTIFACT) {
    return fs.readFileSync(path.resolve(ROOT, process.env.BCO_V13_ARTIFACT), 'utf8');
  }
  const result = spawnSync('git', ['show', `${V13_REF}:dist/bco.user.js`], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0 || !result.stdout) {
    throw new Error(
      `Could not read the v1.3 baseline with 'git show ${V13_REF}:dist/bco.user.js'. ` +
        'Set BCO_V13_ARTIFACT to a v1.3.0 dist/bco.user.js file instead.',
    );
  }
  return result.stdout;
}

/** Launch headless Chrome on the live R135 page and wait for Character/Login. */
async function openLiveGame() {
  if (!BROWSER) {
    throw new Error('No Chrome/Edge browser found. Set BCO_BROWSER to a Chromium executable.');
  }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bco-live-'));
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
        patches: [...window.bcModSdk.getPatchingInfo().values()].filter((v) => v.patchedByMods.length > 0).length,
        bcoRegs: window.bcModSdk.getModsInfo().filter((m) => m.name === 'BCO').length
      })`),
    );
    const preload = await waitForPreload(evaluate);
    const setup = JSON.parse(await evaluate(SETUP_SEEDED));
    if (!setup.ok) throw new Error(`${label} setup failed: ${setup.error}`);
    await sleep(500);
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
      previewWarm: null,
      frameProxy: null,
      cacheManager: null,
      memory: {},
      longTaskObserver: null,
      longTasks: null,
      cacheChecks: null,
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
      const sorted = samples.slice().sort((a, b) => a - b);
      results.steps[name] = {
        ok: true,
        samples,
        median: sorted[Math.floor(sorted.length / 2)],
        min: sorted[0],
        max: sorted[sorted.length - 1],
        value: lastResult,
      };
      return { ok: true, value: lastResult };
    }

    // Long-task observer (bounded to this page; label as headless proxy).
    results.longTaskObserver = JSON.parse(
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

    const capturePreviewState = async () => JSON.parse(await evaluate(PREVIEW_STATE_EXPR));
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

    const waitForWarmup = async (expected) => {
      const start = Date.now();
      let last = null;
      while (Date.now() - start < WARM_WAIT_MS) {
        last = await captureWarmup();
        if (!last || last.status !== 'active' || !last.stats) {
          return { waitedMs: Date.now() - start, supported: false, timedOut: false, final: last };
        }
        const s = last.stats;
        if (s.unavailable) {
          return { waitedMs: Date.now() - start, supported: false, timedOut: false, final: last };
        }
        const pending = s.pending || 0;
        const progressed = (s.warmed || 0) + (s.skippedExisting || 0) + (s.skippedBudget || 0);
        const done = (s.loaded || 0) + (s.failed || 0);
        const warmed = s.warmed || 0;
        // pending excludes the URL currently awaited; wait for it to settle too.
        const settled = done >= warmed;
        if (pending === 0 && settled && progressed >= expected) {
          if (progressed === 0 && done === 0) {
            return { waitedMs: Date.now() - start, supported: false, timedOut: false, final: last };
          }
          return { waitedMs: Date.now() - start, supported: true, timedOut: false, final: last };
        }
        await sleep(200);
      }
      last = await captureWarmup();
      return { waitedMs: Date.now() - start, supported: true, timedOut: true, final: last };
    };

    results.memory.afterStartup = await captureMemory('afterStartup');

    // 1. Appearance first open (cold text in v1.2/v1.3; prefetched in v1.4).
    await step('appearance_open_1', `CharacterAppearanceLoadCharacter(Player); await ScreenIsLoadingPromise; return CurrentModule + '/' + CurrentScreen;`);

    // 2. InformationSheet first open (also awaits FriendList/Preference/Title text).
    await step('information_open_1', `InformationSheetLoadCharacter(Player); await ScreenIsLoadingPromise; return CurrentModule + '/' + CurrentScreen;`);

    // 3. Appearance reopen after info (asset map cache hit in v1.3).
    await step('appearance_open_2', `CharacterAppearanceLoadCharacter(Player); await ScreenIsLoadingPromise; return CurrentModule + '/' + CurrentScreen;`, 3);

    // 4. Inventory group build: Cloth, first + repeated + item-apply rebuild.
    const groupExpr = `const g = AssetGroup.find(x => x.Name === 'Cloth');
      CharacterAppearanceSelectedGroup = g; AppearanceUseCharacterInPreviewsSetting = false;
      DialogInventoryBuild(Player, g, true, false);
      window.__lastClothSig = DialogInventory.map(i => (i.Asset.Group ? i.Asset.Group.Name : '') + '/' + (i.Asset ? i.Asset.Name : '') + ':' + (i.Worn ? 1 : 0)).join('|');
      return { count: DialogInventory.length, assets: Asset.filter(a => a.Group === g).length };`;
    await step('cloth_build_1', groupExpr);
    results.previewWarm = {
      cold: {
        previews: await capturePreviewState(),
        warmup: await captureWarmup(),
        build: results.steps.cloth_build_1 || null,
      },
    };
    await step('cloth_build_2', `const g = CharacterAppearanceSelectedGroup; DialogInventoryBuild(Player, g, true, false); return { count: DialogInventory.length, sig: window.__lastClothSig === DialogInventory.map(i => (i.Asset.Group ? i.Asset.Group.Name : '') + '/' + (i.Asset ? i.Asset.Name : '') + ':' + (i.Worn ? 1 : 0)).join('|') };`, 3);

    // 5. Apply a Cloth item (set + CharacterRefresh real drawing), then rebuild the same group list.
    await step('cloth_apply_item', `const C = Player; const g = AssetGroup.find(x => x.Name === 'Cloth');
      const assets = Asset.filter(a => a.Group === g && a.Group.Family === C.AssetFamily);
      const cur = InventoryGet(C, 'Cloth');
      const next = assets.find(a => !cur || a !== cur.Asset) || assets[0];
      CharacterAppearanceSetItem(C, 'Cloth', next);
      CharacterRefresh(C, false);
      return { item: next.Name };`);
    await step('cloth_build_after_apply', `const g = AssetGroup.find(x => x.Name === 'Cloth'); DialogInventoryBuild(Player, g, true, false); return { count: DialogInventory.length, sig: window.__lastClothSig === DialogInventory.map(i => (i.Asset.Group ? i.Asset.Group.Name : '') + '/' + (i.Asset ? i.Asset.Name : '') + ':' + (i.Worn ? 1 : 0)).join('|') };`, 3);

    // 6. Reopen Appearance after item change (asset map should miss once in v1.3 then hit).
    await step('appearance_open_3', `InformationSheetLoadCharacter(Player); await ScreenIsLoadingPromise; CharacterAppearanceLoadCharacter(Player); await ScreenIsLoadingPromise; return CurrentModule + '/' + CurrentScreen;`);

    // 7. Wardrobe first and repeat open.
    await step('wardrobe_open_1', `CharacterAppearanceLoadCharacter(Player); await ScreenIsLoadingPromise; WardrobeOpenCharacter(Player); await ScreenIsLoadingPromise; return CurrentModule + '/' + CurrentScreen;`);
    await step('wardrobe_open_2', `CharacterAppearanceLoadCharacter(Player); await ScreenIsLoadingPromise; WardrobeOpenCharacter(Player); await ScreenIsLoadingPromise; return CurrentModule + '/' + CurrentScreen;`, 3);

    // 8. Preference first open + tab switches.
    await step('preference_open_1', `CommonSetScreen('Character', 'Preference'); await ScreenIsLoadingPromise; return CurrentModule + '/' + CurrentScreen;`);
    for (const tab of ['General', 'Graphics', 'Chat', 'Visibility', 'Main']) {
      await step('preference_tab_' + tab, `await PreferenceOpenSubscreen('${tab}'); return 'Preference/' + '${tab}';`);
    }
    await step('preference_open_2', `CommonSetScreen('Character', 'Preference'); await ScreenIsLoadingPromise; return CurrentModule + '/' + CurrentScreen;`, 2);

    // 9. Title and OnlineProfile opens.
    await step('title_open_1', `CommonSetScreen('Character', 'Title'); await ScreenIsLoadingPromise; return CurrentModule + '/' + CurrentScreen;`);
    await step('title_open_2', `InformationSheetLoadCharacter(Player); await ScreenIsLoadingPromise; CommonSetScreen('Character', 'Title'); await ScreenIsLoadingPromise; return CurrentModule + '/' + CurrentScreen;`, 2);
    await step('profile_open_1', `InformationSheetLoadCharacter(Player); await ScreenIsLoadingPromise; OnlineProfileStart('description'); await ScreenIsLoadingPromise; return CurrentModule + '/' + CurrentScreen;`);
    await step('profile_open_2', `InformationSheetLoadCharacter(Player); await ScreenIsLoadingPromise; OnlineProfileStart('description'); await ScreenIsLoadingPromise; return CurrentModule + '/' + CurrentScreen;`, 2);

    // 10. Lazy LayerNames / ColorGroups CSV path (Layering first open).
    const layerBefore = JSON.parse(
      await evaluate(`JSON.stringify({ layerNames: !!CommonCSVCache['Assets/LayerNames.csv'], colorGroups: !!CommonCSVCache['Assets/ColorGroups.csv'] })`),
    );
    const layeringExpr = `CharacterAppearanceLoadCharacter(Player); await ScreenIsLoadingPromise;
      const item = InventoryGet(Player, 'Cloth') || Player.Appearance.find(i => i.Asset.ColorableLayerCount > 0);
      if (!item) return 'no-item';
      try { await Layering.Init(item, Player, null); } catch (e) { return 'err:' + String(e).slice(0, 200); }
      const active = typeof Layering.IsActive === 'function' ? Layering.IsActive() : null;
      if (typeof Layering.Exit === 'function') { try { Layering.Exit(false); } catch (e) {} }
      return { item: item.Asset.name || item.Asset.Name, active };`;
    await step('layering_init_1', layeringExpr);
    await step('layering_init_2', layeringExpr);
    const layerAfter = JSON.parse(
      await evaluate(`JSON.stringify({ layerNames: !!CommonCSVCache['Assets/LayerNames.csv'], colorGroups: !!CommonCSVCache['Assets/ColorGroups.csv'] })`),
    );

    // 10b. Preview warming probe: cold state was captured right after the first Cloth build.
    results.memory.afterMainSteps = await captureMemory('afterMainSteps');
    const afterStepsPreviews = await capturePreviewState();
    const expectedWarmTargets = Math.min(27, afterStepsPreviews.candidates || 0);
    const warmWait = await waitForWarmup(expectedWarmTargets);
    const afterWarmPreviews = await capturePreviewState();
    const afterWarmWarmup = await captureWarmup();
    await step(
      'warm_cloth_build',
      `const g = AssetGroup.find(x => x.Name === 'Cloth'); DialogInventoryBuild(Player, g, true, false); return { count: DialogInventory.length };`,
      3,
    );
    const afterWarmBuildPreviews = await capturePreviewState();
    results.previewWarm.afterSteps = { previews: afterStepsPreviews, expectedWarmTargets };
    results.previewWarm.afterWarmup = {
      wait: warmWait,
      previews: afterWarmPreviews,
      warmup: afterWarmWarmup,
      warmBuild: results.steps.warm_cloth_build || null,
      previewsAfterWarmBuild: afterWarmBuildPreviews,
    };

    // 10c. Headless rAF frame-interval proxy around repeated dialog builds (not gameplay/FPS).
    results.frameProxy = JSON.parse(
      await evaluate(
        `(async () => {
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
            for (let i = 0; i < 10; i++) {
              DialogInventoryBuild(Player, g, true, false);
              await new Promise((r) => setTimeout(r, 0));
            }
            const elapsed = performance.now() - t0;
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            running = false;
            const sorted = intervals.slice().sort((a, b) => a - b);
            const pick = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] : null);
            const round = (v) => (v == null ? null : Math.round(v * 100) / 100);
            return JSON.stringify({
              ok: true,
              builds: 10,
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
        })()`,
        true,
      ),
    );
    results.memory.afterWarming = await captureMemory('afterWarming');

    // 11. Cache correctness checks against captured original functions (v1.3/v1.4).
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
    results.cacheManager = JSON.parse(
      await evaluate(`(() => {
        try {
          const d = window.BCO && BCO.getDiagnostics ? BCO.getDiagnostics() : null;
          return JSON.stringify(d && d.caches ? d.caches : null);
        } catch (e) { return JSON.stringify({ error: String(e) }); }
      })()`),
    );
    results.memory.final = await captureMemory('final');
    results.longTasks = JSON.parse(await evaluate('JSON.stringify(window.__bcoLongTasks || null)'));
    results.layerCsv = { before: layerBefore, after: layerAfter };

    const consoleLines = game.consoleLines;
    const errors = consoleLines.filter((line) => line.type === 'exception' || line.type === 'error');
    results.errors = errors.slice(0, 12);
    results.errorCount = errors.length;
    results.bcoLines = consoleLines.filter((line) => /\[BCO\]/.test(line.text || '')).slice(0, 10);
    results.warningLines = consoleLines.filter((line) => line.type === 'warning').slice(0, 10);
    return results;
  } finally {
    game.close();
  }
}

/** Focused warm-open probe (8 samples per scenario) for InformationSheet, Title and OnlineProfile. */
async function runProbe(label, source) {
  const prepared = await prepareVariant(label, source);
  const { game, evaluate } = prepared;
  try {
    const measure = async (expr) => {
      const out = JSON.parse(
        await evaluate(
          `(async () => {
            const t0 = performance.now();
            try { await (async () => { ${expr} })(); } catch (e) { return JSON.stringify({ ok: false, error: String(e) }); }
            return JSON.stringify({ ok: true, ms: Math.round((performance.now() - t0) * 100) / 100 });
          })()`,
          true,
        ),
      );
      return out;
    };
    // Warm up all screens (prefetch already completed for v1.3).
    await measure(`CharacterAppearanceLoadCharacter(Player); await ScreenIsLoadingPromise;`);
    await measure(`InformationSheetLoadCharacter(Player); await ScreenIsLoadingPromise;`);
    await measure(`CommonSetScreen('Character', 'Preference'); await ScreenIsLoadingPromise;`);
    await measure(`CommonSetScreen('Character', 'Title'); await ScreenIsLoadingPromise;`);
    await measure(`CommonSetScreen('Character', 'Preference'); await ScreenIsLoadingPromise;`);
    await measure(`OnlineProfileStart('description'); await ScreenIsLoadingPromise;`);
    await measure(`CommonSetScreen('Character', 'Preference'); await ScreenIsLoadingPromise;`);

    const scenarios = {
      info_open: `InformationSheetLoadCharacter(Player); await ScreenIsLoadingPromise; return CurrentScreen;`,
      title_direct: `CommonSetScreen('Character', 'Title'); await ScreenIsLoadingPromise; return CurrentScreen;`,
      profile_direct: `OnlineProfileStart('description'); await ScreenIsLoadingPromise; return CurrentScreen;`,
      info_then_title: `InformationSheetLoadCharacter(Player); await ScreenIsLoadingPromise; CommonSetScreen('Character', 'Title'); await ScreenIsLoadingPromise; return CurrentScreen;`,
      info_then_profile: `InformationSheetLoadCharacter(Player); await ScreenIsLoadingPromise; OnlineProfileStart('description'); await ScreenIsLoadingPromise; return CurrentScreen;`,
    };
    const result = { label, scenarios: {} };
    for (const [name, expr] of Object.entries(scenarios)) {
      const samples = [];
      for (let i = 0; i < 8; i++) {
        await measure(`CommonSetScreen('Character', 'Preference'); await ScreenIsLoadingPromise;`);
        const sample = await measure(expr);
        if (!sample.ok) throw new Error(`${label} probe ${name}: ${sample.error}`);
        samples.push(sample.ms);
      }
      const sorted = samples.slice().sort((a, b) => a - b);
      result.scenarios[name] = {
        samples,
        median: sorted[Math.floor(sorted.length / 2)],
        mean: Math.round((samples.reduce((a, b) => a + b, 0) / samples.length) * 100) / 100,
      };
    }
    result.errorCount = game.consoleLines.filter((line) => line.type === 'exception' || line.type === 'error').length;
    return result;
  } finally {
    game.close();
  }
}

/** Opens the Cloth dialog grid the same way AppearanceRun does: set the Cloth mode state.
 *  For warm-off, AssetGetPreviewPath is made to throw only during the DialogInventoryBuild
 *  call, so the v1.4 warmup hook selects zero URLs without changing the shipped artifact. */
const WARMING_OPEN_EXPR = (disableWarming) => `(() => {
  const g = AssetGroup.find((x) => x.Name === 'Cloth');
  const t0 = performance.now();
  CharacterAppearanceSelectedGroup = g;
  AppearanceUseCharacterInPreviewsSetting = false;
  const original = window.AssetGetPreviewPath;
  ${disableWarming ? "window.AssetGetPreviewPath = function () { throw new Error('warming disabled for benchmark'); };" : ''}
  try {
    DialogInventoryBuild(Player, g, true, false);
    AppearancePreviewBuild(Player, g, true);
  } finally {
    ${disableWarming ? 'window.AssetGetPreviewPath = original;' : ''}
  }
  CharacterAppearanceCloth = InventoryGet(Player, 'Cloth');
  CharacterAppearanceMode = 'Cloth';
  DialogInventoryOffset = 0;
  AppearanceMenuBuild(Player, g);
  return JSON.stringify({ count: DialogInventory.length, mode: CharacterAppearanceMode, buildMs: Math.round((performance.now() - t0) * 100) / 100 });
})()`;

/** Visible Cloth preview URLs (up to CharacterAppearanceNumClothPerPage) and their cache state. */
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

/** Calls the real R135 AppearanceRun in Cloth mode at one offset and times until all visible preview entries are loaded. */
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

/**
 * Warming benefit probe: runs the shipped v1.4 artifact twice on fresh headless R135 pages.
 * Every session opens Appearance and the Cloth page 1 grid, then measures pages at offsets
 * 0, 9 and 18 by calling the real R135 AppearanceRun and timing until the 9 visible preview
 * entries are loaded in DrawImageCache.
 * - warm-off: DialogInventoryBuild runs while AssetGetPreviewPath throws, so the warmup hook
 *   observes the build but selects zero URLs. Everything else in the page is normal v1.4.
 * - warm-on: normal v1.4; waits until warming is finished (pending 0, up to WARM_WAIT_MS), then
 *   measures the pages. Page 1 loads through the game's own draw loop while warming waits.
 * Headless, synthetic player, not logged in.
 */
async function runWarmingSession(label, source, warm) {
  const game = await openLiveGame();
  const { evaluate } = game;
  try {
    await evaluate(source, true);
    await sleep(2500);
    await waitForPreload(evaluate);
    const setup = JSON.parse(await evaluate(SETUP_SEEDED));
    if (!setup.ok) throw new Error(`${label} warming probe setup failed: ${setup.error}`);
    await sleep(300);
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
    const open = JSON.parse(await evaluate(WARMING_OPEN_EXPR(!warm)));
    let warmWait = null;
    if (warm) {
      const start = Date.now();
      let last = null;
      let page0LoadedAtMs = null;
      while (Date.now() - start < WARM_WAIT_MS) {
        last = JSON.parse(await evaluate(VISIBLE_PREVIEW_EXPR(0)));
        const stats = last.warmup && last.warmup.stats ? last.warmup.stats : null;
        const pending = stats ? stats.pending : null;
        if (page0LoadedAtMs == null && last.ok && last.visible > 0 && last.loaded >= last.visible) {
          page0LoadedAtMs = Date.now() - start;
        }
        const progressed = stats ? (stats.warmed || 0) + (stats.skippedExisting || 0) + (stats.skippedBudget || 0) : 0;
        const done = stats ? (stats.loaded || 0) + (stats.failed || 0) : 0;
        const settled = stats ? done >= (stats.warmed || 0) : false;
        if (stats && stats.unavailable) {
          warmWait = { waitedMs: Date.now() - start, page0LoadedAtMs, pending, progressed, done, timedOut: false, unsupported: true, stats };
          break;
        }
        if (pending === 0 && settled && (progressed > 0 || done > 0)) {
          warmWait = { waitedMs: Date.now() - start, page0LoadedAtMs, pending, progressed, done, timedOut: false, stats };
          break;
        }
        await sleep(100);
      }
      if (!warmWait) {
        const stats = last && last.warmup && last.warmup.stats ? last.warmup.stats : null;
        warmWait = {
          waitedMs: Date.now() - start,
          page0LoadedAtMs,
          pending: stats ? stats.pending : null,
          progressed: stats ? (stats.warmed || 0) + (stats.skippedExisting || 0) + (stats.skippedBudget || 0) : null,
          done: stats ? (stats.loaded || 0) + (stats.failed || 0) : null,
          timedOut: true,
          stats,
        };
      }
    }
    const pages = {};
    for (const offset of [0, 9, 18]) {
      const before = JSON.parse(await evaluate(VISIBLE_PREVIEW_EXPR(offset)));
      const measure = JSON.parse(await evaluate(VISIBLE_PREVIEW_MEASURE_EXPR(offset), true));
      const after = JSON.parse(await evaluate(VISIBLE_PREVIEW_EXPR(offset)));
      pages[String(offset)] = { before, measure, after };
    }
    const errorLines = game.consoleLines.filter((line) => line.type === 'exception' || line.type === 'error');
    return {
      label,
      warm,
      screen: screen.screen,
      open,
      warmWait,
      pages,
      errorCount: errorLines.length,
      errors: errorLines.slice(0, 5),
    };
  } finally {
    game.close();
  }
}

function printComparison(out) {
  for (const key of ['v13', 'v14']) {
    const run = out[key];
    console.log(
      `${key}: version=${run.diag.bcoVersion} modules=${run.diag.modules.length} hooks=${run.diag.hooks.length} ` +
        `patches=${run.diag.patches} registrations=${run.diag.bcoRegs} errors=${run.errorCount} ` +
        `preload=${run.preload ? JSON.stringify(run.preload) : 'n/a'}`,
    );
    const cache = run.finalModules.find((module) => module.id === 'menu-cache');
    if (cache) console.log(`  menu-cache: ${JSON.stringify(cache.stats)}`);
    const warmup = run.finalModules.find((module) => module.id === 'warmup');
    if (warmup) console.log(`  warmup: ${JSON.stringify(warmup.stats)}`);
    if (run.cacheManager && !run.cacheManager.error) {
      console.log(
        `  caches: totalBytes=${run.cacheManager.totalBytes} budget=${run.cacheManager.budgetBytes} ` +
          `categories=${JSON.stringify((run.cacheManager.categories || []).map((c) => [c.id, c.bytes]))}`,
      );
    }
    if (run.previewWarm) {
      const cold = run.previewWarm.cold;
      const warm = run.previewWarm.afterWarmup;
      console.log(
        `  preview warm: cold loaded=${cold && cold.previews ? cold.previews.loaded : 'n/a'}/` +
          `${cold && cold.previews ? cold.previews.candidates : 'n/a'} coldBuildMs=` +
          `${cold && cold.build ? cold.build.median : 'n/a'} -> afterWarmup loaded=` +
          `${warm && warm.previews ? warm.previews.loaded : 'n/a'}/${warm && warm.previews ? warm.previews.candidates : 'n/a'} ` +
          `waitedMs=${warm && warm.wait ? warm.wait.waitedMs : 'n/a'} timedOut=${warm && warm.wait ? warm.wait.timedOut : 'n/a'}`,
      );
    }
    if (run.frameProxy && run.frameProxy.ok) {
      console.log(
        `  frame proxy (headless): samples=${run.frameProxy.samples} median=${run.frameProxy.medianMs}ms ` +
          `p95=${run.frameProxy.p95Ms}ms max=${run.frameProxy.maxMs}ms over50ms=${run.frameProxy.over50ms}`,
      );
    }
    if (run.memory && run.memory.final) {
      const heap = run.memory.final.cdpHeap;
      console.log(`  heap(final): ${heap ? `${heap.usedSize} used / ${heap.totalSize} total bytes` : 'unavailable'}`);
    }
  }
  console.log('\nStep medians (ms): step | v1.3 median | v1.4 median | change');
  for (const name of Object.keys(out.v13.steps)) {
    const a = out.v13.steps[name];
    const b = out.v14.steps[name];
    if (!a || !b || !a.ok || !b.ok) continue;
    const change = b.median > 0 ? `${(a.median / b.median).toFixed(2)}x` : 'n/a';
    console.log(`${name.padEnd(24)} ${String(a.median).padStart(8)} ${String(b.median).padStart(8)} ${change.padStart(8)}`);
  }
}

async function main() {
  if (!fs.existsSync(V14_PATH)) throw new Error(`v1.4 artifact not found: ${V14_PATH}`);
  const v13 = readBaseline();
  const v14 = fs.readFileSync(V14_PATH, 'utf8');
  console.log('BCO v1.4 live R135 comparison (headless Chrome, real R135 page, NOT logged in, synthetic player).');
  console.log('This is not logged-in gameplay, not a real user session and not a real FPS/heap/gameplay-frame-time measurement.');
  console.log(`v1.3 baseline: git ${V13_REF} dist/bco.user.js (${Buffer.byteLength(v13)} bytes) or BCO_V13_ARTIFACT`);
  console.log(`v1.4 artifact: ${path.relative(ROOT, V14_PATH)} (${Buffer.byteLength(v14)} bytes)`);
  console.log(`browser: ${BROWSER || 'not found'}`);

  const startedAt = new Date().toISOString();
  const out = { startedAt, url: LIVE_URL, browser: BROWSER, comparison: {}, warmingBenefit: null, probe: null };
  if (ONLY_WARMING) {
    out.warmingBenefit = {
      warmOff: await runWarmingSession('warm-off', v14, false),
      warmOn: await runWarmingSession('warm-on', v14, true),
    };
    console.log(JSON.stringify(out.warmingBenefit, null, 2));
    return;
  }
  out.comparison.v13 = await runComparison('v13', v13);
  out.comparison.v14 = await runComparison('v14', v14);
  printComparison(out.comparison);

  console.log('\nWarming benefit probe (v1.4 warm-off vs warm-on, fresh pages)...');
  out.warmingBenefit = {
    warmOff: await runWarmingSession('warm-off', v14, false),
    warmOn: await runWarmingSession('warm-on', v14, true),
  };
  for (const key of ['warmOff', 'warmOn']) {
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

  if (RUN_PROBE) {
    console.log('\nFocused warm-open probe (8 samples each)...');
    out.probe = { v13: await runProbe('v13', v13), v14: await runProbe('v14', v14) };
    for (const key of ['v13', 'v14']) {
      console.log(`-- ${key} probe errors=${out.probe[key].errorCount}`);
      for (const [name, result] of Object.entries(out.probe[key].scenarios)) {
        console.log(`${name.padEnd(20)} median=${String(result.median).padStart(6)} mean=${String(result.mean).padStart(6)}`);
      }
    }
  }

  out.finishedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(out, null, 2));
  console.log(`\nWrote ${path.relative(ROOT, OUT_PATH).replace(/\\/g, '/')}`);
}

main().catch((error) => {
  console.error('benchmark-live-v14 failed:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
