#!/usr/bin/env node
/**
 * Real-browser layout benchmark (headless Chromium via --dump-dom).
 *
 * JSDOM has no layout engine, so scripts/benchmark.mjs cannot measure the
 * cost of a growing chat DOM. This harness runs in headless Chrome or Edge,
 * renders a Bondage-Club-like chat log with real CSS, and measures, for an
 * unbounded log and a 50-message bounded log:
 *   1. append + autoscroll (scrollHeight read forces layout) per message,
 *   2. container resize relayout cost at the final DOM size,
 *   3. active message count and chat DOM node count.
 *
 * It is a layout proxy, not the real game: it does not load Bondage Club,
 * its CSS, its Mod SDK or dist/bco.user.js. See benchmarks/methodology.md.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SIZES = (process.env.BCO_BROWSER_SIZES || '500,1000,2000,5000')
  .split(',')
  .map((value) => Number.parseInt(value.trim(), 10))
  .filter((value) => Number.isFinite(value) && value > 0);
const REPS = Math.max(1, Number.parseInt(process.env.BCO_BROWSER_REPS || '3', 10) || 3);
const ACTIVE_LIMIT = 50;
const RESIZE_TOGGLES = 20;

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

const HARNESS = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>BCO browser layout benchmark</title>
<style>
  html, body { margin: 0; padding: 0; background: #1b1b1f; }
  body { font: 14px/1.4 Arial, Helvetica, sans-serif; }
  #chatLog {
    width: 560px; height: 320px; overflow-y: auto; box-sizing: border-box;
    padding: 4px; background: #101014; color: #e8e8ee;
  }
  .ChatMessage { display: flex; align-items: flex-start; gap: 8px; padding: 3px 4px; margin-bottom: 2px; border-radius: 4px; }
  .ChatMessage.CRABS_mention_highlight { background: #2a2a48; }
  .ChatMessage .avatar { width: 32px; height: 32px; flex: 0 0 32px; border-radius: 50%; background: linear-gradient(#456, #123); }
  .ChatMessage .body { flex: 1 1 auto; min-width: 0; }
  .ChatMessageName { font-weight: bold; color: #8cf; margin-right: 4px; }
  .chat-room-message-content { overflow-wrap: anywhere; }
  .ChatMessage .meta { display: block; font-size: 10px; color: #888; }
</style>
</head>
<body>
<div id="chatLog" class="ChatMessage chat-room-sep-free"></div>
<script>
(function () {
  'use strict';
  var SIZES = ${JSON.stringify(SIZES)};
  var REPS = ${REPS};
  var LIMIT = ${ACTIVE_LIMIT};
  var RESIZE_TOGGLES = ${RESIZE_TOGGLES};
  var FILLER = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore ';

  var log = document.getElementById('chatLog');

  function appendMessage(prefix, i) {
    var msg = document.createElement('div');
    msg.className = 'ChatMessage';
    var avatar = document.createElement('div');
    avatar.className = 'avatar';
    var body = document.createElement('div');
    body.className = 'body';
    var name = document.createElement('span');
    name.className = 'ChatMessageName';
    name.textContent = 'Player ' + (i % 40);
    var content = document.createElement('span');
    content.className = 'chat-room-message-content';
    content.setAttribute('msgid', prefix + '-' + i);
    content.textContent = 'message ' + i + ' ' + FILLER.slice(0, 40 + ((i * 37) % 150));
    var meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = '12:00';
    body.appendChild(name);
    body.appendChild(content);
    body.appendChild(meta);
    msg.appendChild(avatar);
    msg.appendChild(body);
    log.appendChild(msg);
  }

  function measureAppendLoop(n, bounded, prefix) {
    log.innerHTML = '';
    log.style.height = '320px';
    var start = performance.now();
    for (var i = 0; i < n; i++) {
      if (bounded) {
        // Same boundary as BCO: retire the oldest message before the append.
        var count = 0;
        for (var c = log.firstElementChild; c; c = c.nextElementSibling) {
          if (c.classList.contains('ChatMessage')) count++;
        }
        if (count + 1 > LIMIT) {
          for (var d = log.firstElementChild; d; d = d.nextElementSibling) {
            if (d.classList.contains('ChatMessage')) { d.remove(); break; }
          }
        }
      }
      appendMessage(prefix, i);
      // Reading scrollHeight forces layout; writing scrollTop mirrors autoscroll.
      log.scrollTop = log.scrollHeight;
    }
    var total = performance.now() - start;
    return total;
  }

  function measureResizeRelayout() {
    // A container height change invalidates layout of the whole chat log, like
    // an input resize or window/sidebar change in the real game.
    var start = performance.now();
    for (var r = 0; r < RESIZE_TOGGLES; r++) {
      log.style.height = (r % 2 === 0) ? '318px' : '320px';
      // Force synchronous layout after each style change.
      void log.scrollHeight;
    }
    var total = performance.now() - start;
    log.style.height = '320px';
    void log.scrollHeight;
    return total / RESIZE_TOGGLES;
  }

  function countNodes(root) {
    return root.getElementsByTagName('*').length + 1;
  }

  // Warm up the JIT and Blink style/layout paths.
  measureAppendLoop(200, false, 'warmup');
  measureAppendLoop(200, true, 'warmup');

  var rows = [];
  for (var s = 0; s < SIZES.length; s++) {
    var n = SIZES[s];
    var variants = ['baseline', 'bounded'];
    for (var v = 0; v < variants.length; v++) {
      var variant = variants[v];
      var totals = [];
      var resize = [];
      var active = 0;
      var nodes = 0;
      for (var rep = 0; rep < REPS; rep++) {
        totals.push(measureAppendLoop(n, variant === 'bounded', variant + '-' + n + '-' + rep));
        resize.push(measureResizeRelayout());
        active = log.querySelectorAll('.ChatMessage').length;
        nodes = countNodes(log);
      }
      totals.sort(function (a, b) { return a - b; });
      resize.sort(function (a, b) { return a - b; });
      var mid = Math.floor(REPS / 2);
      rows.push({
        n: n,
        variant: variant,
        medianTotalMs: totals[mid],
        meanMsPerMessage: totals[mid] / n,
        resizeLayoutMs: resize[mid],
        active: active,
        nodes: nodes,
        rawTotals: totals
      });
    }
  }

  var output = {
    userAgent: navigator.userAgent,
    hardwareConcurrency: navigator.hardwareConcurrency || null,
    sizes: SIZES,
    reps: REPS,
    resizeToggles: RESIZE_TOGGLES,
    activeLimit: LIMIT,
    rows: rows
  };
  var pre = document.createElement('pre');
  pre.id = 'bco-browser-result';
  pre.textContent = JSON.stringify(output);
  document.body.innerHTML = '';
  document.body.appendChild(pre);
})();
</script>
</body>
</html>
`;

function findBrowser() {
  for (const candidate of BROWSER_CANDIDATES) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function fmt(value, digits = 3) {
  return value == null || Number.isNaN(value) ? 'n/a' : round(value, digits).toString();
}

function main() {
  const browser = findBrowser();
  if (!browser) {
    console.error('No Chromium-based browser found. Set BCO_BROWSER to a Chrome or Edge executable.');
    process.exitCode = 1;
    return;
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bco-browser-'));
  const harnessPath = path.join(tempDir, 'harness.html');
  const profileDir = path.join(tempDir, 'profile');
  fs.writeFileSync(harnessPath, HARNESS, 'utf8');
  const url = 'file:///' + harnessPath.replace(/\\/g, '/').replace(/^\/+/, '');

  let stdout = '';
  let stderr = '';
  try {
    const args = [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-extensions',
      '--no-first-run',
      '--no-default-browser-check',
      '--mute-audio',
      '--user-data-dir=' + profileDir,
      '--dump-dom',
      url,
    ];
    const result = spawnSync(browser, args, {
      encoding: 'utf8',
      timeout: 240000,
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    });
    if (result.error) throw result.error;
    stdout = result.stdout || '';
    stderr = result.stderr || '';
    if (result.status !== 0) {
      throw new Error(`Browser exited with status ${result.status}: ${stderr.slice(0, 500)}`);
    }
    const match = stdout.match(/<pre id="bco-browser-result">([\s\S]*?)<\/pre>/);
    if (!match) {
      throw new Error(`No result found in browser output. stderr: ${stderr.slice(0, 500)} stdout: ${stdout.slice(0, 300)}`);
    }
    const data = JSON.parse(match[1]);

    const startedAt = new Date();
    const lines = [];
    lines.push('| Messages | Variant | Median total (ms) | Mean append+autoscroll (ms/msg) | Resize relayout (ms) | Active messages | Chat DOM nodes |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const row of data.rows) {
      lines.push(
        `| ${row.n} | ${row.variant === 'bounded' ? 'Bounded (50)' : 'Unbounded baseline'} | ${fmt(row.medianTotalMs, 1)} | ${fmt(row.meanMsPerMessage, 4)} | ${fmt(row.resizeLayoutMs, 3)} | ${row.active} | ${row.nodes} |`,
      );
    }
    const table = lines.join('\n');

    const speedupLines = [];
    for (const n of SIZES) {
      const base = data.rows.find((row) => row.n === n && row.variant === 'baseline');
      const bounded = data.rows.find((row) => row.n === n && row.variant === 'bounded');
      if (base && bounded && bounded.medianTotalMs > 0) {
        speedupLines.push(
          `- ${n} messages: append+autoscroll median ${fmt(base.medianTotalMs, 1)} ms unbounded vs ${fmt(bounded.medianTotalMs, 1)} ms bounded (${fmt(base.medianTotalMs / bounded.medianTotalMs, 2)}x faster); resize relayout ${fmt(base.resizeLayoutMs, 3)} ms vs ${fmt(bounded.resizeLayoutMs, 3)} ms; final DOM nodes ${base.nodes} vs ${bounded.nodes}.`,
        );
      }
    }

    const doc = `# BCO real-browser layout benchmark

Generated by \`scripts/benchmark-browser.mjs\` on ${startedAt.toISOString()}.

## Environment

- Browser: ${data.userAgent}
- Logical cores: ${data.hardwareConcurrency ?? 'n/a'}
- Platform (Node): ${process.platform} ${process.arch}
- Sizes: ${data.sizes.join(', ')} messages
- Repetitions per cell: ${data.reps} (median shown; fresh chat log per run)
- Resize relayout: mean over ${data.resizeToggles} height toggles (320px <-> 318px) after the append loop

## Results

${table}

${speedupLines.join('\n')}

## Method

- The harness renders a Bondage-Club-like chat log: \`.ChatMessage\` rows with a 32px avatar, bold name, \`.chat-room-message-content\` text, timestamp, fixed-height scrolling container and wrapping text.
- **Append+autoscroll**: each message is built and appended, then \`log.scrollTop = log.scrollHeight\` forces synchronous layout and autoscroll, once per message.
- **Bounded (50)**: before each append, the oldest \`.ChatMessage\` is removed when 50 are already rendered, at the same boundary as BCO (retire before append). Archive bookkeeping is not included; this measures layout/DOM cost only.
- **Resize relayout**: the chat container height is toggled and \`scrollHeight\` is read to force a full relayout at the final DOM size. This approximates the cost of container resizes (for example the chat input growing) with a large rendered log.
- The script is in \`scripts/benchmark-browser.mjs\`. It runs a real headless Chromium layout engine and reports measured values only.

## Limits

- This is a layout proxy, not Bondage Club. It does not load the real game, its CSS, its Mod SDK, CRABS, BCX or \`dist/bco.user.js\`. It isolates the cost of a growing chat DOM versus a 50-message DOM.
- Game script time inside the retention hook is measured separately (JSDOM) in \`benchmarks/results.md\`; paint/raster time, GPU work, live networking and multi-addon behaviour are not measured here.
- Absolute numbers depend on the machine, browser version and power settings. Compare the two variants in the same run.

## How to reproduce

\`\`\`bash
npm run benchmark:browser
# optional:
BCO_BROWSER="C:/path/to/chrome.exe" BCO_BROWSER_SIZES=500,1000,5000 BCO_BROWSER_REPS=3 npm run benchmark:browser
\`\`\`
`;

    fs.mkdirSync(path.join(ROOT, 'benchmarks'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'benchmarks', 'browser-results.md'), doc, 'utf8');
    console.log(`Browser: ${data.userAgent}`);
    console.log(table);
    console.log('\n' + speedupLines.join('\n'));
    console.log('\nWrote benchmarks/browser-results.md');
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Temporary files are cleaned up on a best-effort basis.
    }
  }
}

try {
  main();
} catch (error) {
  console.error('Browser benchmark failed:', error && error.message ? error.message : error);
  process.exitCode = 1;
}
