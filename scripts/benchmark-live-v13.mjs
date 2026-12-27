#!/usr/bin/env node
/**
 * BCO v1.3 live R135 menu comparison harness (v1.2.0 vs v1.3.0).
 *
 * Runs the real, live Bondage Club R135 page in headless Chrome (CDP) in the
 * browser's default state: NOT logged in. It creates the same seeded synthetic
 * player in both variants (420 owned appearance items, 8 wardrobe outfits,
 * fixed Math.random seed) and measures menu opens, cache correctness and
 * startup/hook/console state. See benchmarks/v1.3-live-results.md for results
 * and scope limits.
 *
 * This is NOT logged-in gameplay, not a real user session and not a frame-time,
 * FPS or heap profile. It needs network access to the live R135 page and a
 * local Chrome/Edge browser. No dependencies are used (raw CDP over WebSocket).
 *
 * Usage:
 *   node scripts/benchmark-live-v13.mjs
 *
 * Environment:
 *   BCO_BROWSER        Chrome/Edge executable path (auto-detected if unset)
 *   BCO_V13_ARTIFACT   v1.3 artifact path (default dist/bco.user.js)
 *   BCO_V12_ARTIFACT   v1.2 artifact file path; default reads
 *                      `git show cf895db:dist/bco.user.js` (v1.2.0 baseline)
 *   BCO_V12_GIT_REF    git ref for the v1.2 baseline (default cf895db)
 *   BCO_LIVE_OUT       raw JSON output path (default benchmarks/v1.3-live-raw.json)
 *   BCO_LIVE_PROBE=0   skip the focused warm-open probe (default runs it)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const LIVE_URL = 'https://www.bondageprojects.elementfx.com/R135/BondageClub/';
const V13_PATH = path.resolve(ROOT, process.env.BCO_V13_ARTIFACT || 'dist/bco.user.js');
const V12_REF = process.env.BCO_V12_GIT_REF || 'cf895db';
const OUT_PATH = path.resolve(ROOT, process.env.BCO_LIVE_OUT || 'benchmarks/v1.3-live-raw.json');
const RUN_PROBE = process.env.BCO_LIVE_PROBE !== '0';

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
  if (process.env.BCO_V12_ARTIFACT) {
    return fs.readFileSync(path.resolve(ROOT, process.env.BCO_V12_ARTIFACT), 'utf8');
  }
  const result = spawnSync('git', ['show', `${V12_REF}:dist/bco.user.js`], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0 || !result.stdout) {
    throw new Error(
      `Could not read the v1.2 baseline with 'git show ${V12_REF}:dist/bco.user.js'. ` +
        'Set BCO_V12_ARTIFACT to a v1.2.0 dist/bco.user.js file instead.',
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
    return { evaluate, consoleLines, close: cleanup };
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
    const preload = label === 'v1.3' ? await waitForPreload(evaluate) : null;
    const setup = JSON.parse(await evaluate(SETUP_SEEDED));
    if (!setup.ok) throw new Error(`${label} setup failed: ${setup.error}`);
    if (label === 'v1.3') await sleep(500);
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

    // 1. Appearance first open (cold text in v1.2; prefetched in v1.3).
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

    // 11. Cache correctness checks against captured original functions (v1.3).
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

function printComparison(out) {
  for (const key of ['v12', 'v13']) {
    const run = out[key];
    console.log(
      `${key}: version=${run.diag.bcoVersion} modules=${run.diag.modules.length} hooks=${run.diag.hooks.length} ` +
        `patches=${run.diag.patches} registrations=${run.diag.bcoRegs} errors=${run.errorCount} ` +
        `preload=${run.preload ? JSON.stringify(run.preload) : 'n/a'}`,
    );
    const cache = run.finalModules.find((module) => module.id === 'menu-cache');
    if (cache) console.log(`  menu-cache: ${JSON.stringify(cache.stats)}`);
  }
  console.log('\nStep medians (ms): step | v1.2 median | v1.3 median | change');
  for (const name of Object.keys(out.v12.steps)) {
    const a = out.v12.steps[name];
    const b = out.v13.steps[name];
    if (!a || !b || !a.ok || !b.ok) continue;
    const change = b.median > 0 ? `${(a.median / b.median).toFixed(2)}x` : 'n/a';
    console.log(`${name.padEnd(24)} ${String(a.median).padStart(8)} ${String(b.median).padStart(8)} ${change.padStart(8)}`);
  }
}

async function main() {
  if (!fs.existsSync(V13_PATH)) throw new Error(`v1.3 artifact not found: ${V13_PATH}`);
  const v12 = readBaseline();
  const v13 = fs.readFileSync(V13_PATH, 'utf8');
  console.log('BCO v1.3 live R135 comparison (headless Chrome, real R135 page, NOT logged in, synthetic player).');
  console.log('This is not logged-in gameplay, not a real user session and not a frame-time/FPS/heap measurement.');
  console.log(`v1.2 baseline: git ${V12_REF} dist/bco.user.js (${Buffer.byteLength(v12)} bytes) or BCO_V12_ARTIFACT`);
  console.log(`v1.3 artifact: ${path.relative(ROOT, V13_PATH)} (${Buffer.byteLength(v13)} bytes)`);
  console.log(`browser: ${BROWSER || 'not found'}`);

  const startedAt = new Date().toISOString();
  const out = { startedAt, url: LIVE_URL, browser: BROWSER, comparison: {}, probe: null };
  out.comparison.v12 = await runComparison('v1.2', v12);
  out.comparison.v13 = await runComparison('v1.3', v13);
  printComparison(out.comparison);

  if (RUN_PROBE) {
    console.log('\nFocused warm-open probe (8 samples each)...');
    out.probe = { v12: await runProbe('v1.2', v12), v13: await runProbe('v1.3', v13) };
    for (const key of ['v12', 'v13']) {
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
  console.error('benchmark-live-v13 failed:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
