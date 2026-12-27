#!/usr/bin/env node
/**
 * BCO v1.1 benchmark and report generator.
 *
 * Measures the v1.1 additions that can be measured honestly without the live game:
 * 1. JSDOM chat append workload (unbounded baseline vs built dist/bco.user.js) at 50/500/1000/5000
 *    messages, including rendered messages, DOM nodes, archive record count and optional heap delta.
 * 2. Collapsed-separator workload: 500 messages in a collapsed section (correctness keeps those
 *    messages in the DOM, so no DOM reduction is claimed there; time is reported honestly).
 * 3. fragmentText wrap workload: 60 frames x 40 wrapped labels with a synthetic measureText canvas.
 * 4. Idle ServerSendQueueProcess workload: many game-frame pump calls with an empty send queue.
 *
 * Writes benchmarks/v1.1-report.md with the 10 required report sections, clearly separating
 * source analysis, unit/integration tests (run separately by `npm run check`), simulated workloads,
 * the headless browser proxy results (from benchmarks/browser-results.md, if present), live-game
 * status and real-addon compatibility status.
 *
 * No new dependencies. JSDOM has no layout engine; absolute timings are machine-specific.
 *
 * Usage:
 *   node scripts/benchmark-v11.mjs
 *   node --expose-gc scripts/benchmark-v11.mjs
 * Environment:
 *   BCO_V11_SIZES=50,500,1000,5000
 *   BCO_V11_REPS=3
 *   BCO_V11_IDLE_FRAMES=60000
 *   BCO_V11_MICRO_REPS=5
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';
import {
  createSim,
  resolveDistPath,
  PROJECT_ROOT,
  ALICE_MEMBER_NUMBER,
  BOB_MEMBER_NUMBER,
} from '../tests/helpers/bc-chat-sim.js';
import { BCO_VERSION, BCO_LIMITS } from '../src/shared/constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const JSDOM_VERSION = require('jsdom/package.json').version;
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const SIZES = (process.env.BCO_V11_SIZES || '50,500,1000,5000')
  .split(',')
  .map((part) => Number.parseInt(part.trim(), 10))
  .filter((value) => Number.isFinite(value) && value > 0);
const CHAT_REPS = Math.max(1, Number.parseInt(process.env.BCO_V11_REPS || '3', 10) || 3);
const IDLE_FRAMES = Math.max(1, Number.parseInt(process.env.BCO_V11_IDLE_FRAMES || '60000', 10) || 60000);
const MICRO_REPS = Math.max(2, Number.parseInt(process.env.BCO_V11_MICRO_REPS || '5', 10) || 5);
const WARMUP = 20;
const COLLAPSED_MESSAGES = 500;
const WRAP_LABELS = 40;
const WRAP_FRAMES = 60;
const HAS_GC = typeof global.gc === 'function';
const CHAT_TEXT = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt';
const REPORT_PATH = path.join(ROOT, 'benchmarks', 'v1.1-report.md');

function round(value, digits = 2) {
  if (value == null || Number.isNaN(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function fmt(value, digits = 2, suffix = '') {
  if (value == null || Number.isNaN(value)) return 'n/a';
  return `${round(value, digits)}${suffix}`;
}

function sortedCopy(values) {
  return [...values].filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
}

function median(values) {
  const sorted = sortedCopy(values);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/** Nearest-rank percentile on an already sorted array. */
function percentileSorted(sorted, p) {
  if (sorted.length === 0) return null;
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(sorted.length, rank) - 1];
}

function percentile(values, p) {
  return percentileSorted(sortedCopy(values), p);
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function bootBcoSim() {
  const sim = createSim({ withSdk: true });
  sim.loadBco();
  const bco = await sim.waitForBco();
  if (!bco || bco.status !== 'active') {
    sim.close();
    throw new Error(`BCO did not activate in the simulation: ${JSON.stringify(sim.capture || {})}`);
  }
  return sim;
}

// ── 1. Chat append workload ─────────────────────────────────────────────────
async function runChatOnce(variant, n, rep) {
  const isBco = variant === 'bco';
  const sim = isBco ? await bootBcoSim() : createSim({ withSdk: false });
  try {
    const { window: win } = sim;
    const prefix = `b${rep}`;

    for (let i = 0; i < WARMUP; i++) {
      sim.sendMessage({
        sender: i % 2 === 0 ? ALICE_MEMBER_NUMBER : BOB_MEMBER_NUMBER,
        text: `warmup ${i} ${CHAT_TEXT}`,
        msgId: `${prefix}-warm-${i}`,
      });
    }

    if (HAS_GC) global.gc();
    const heapBefore = HAS_GC ? process.memoryUsage().heapUsed : null;

    const start = performance.now();
    for (let i = 0; i < n; i++) {
      sim.sendMessage({
        sender: i % 2 === 0 ? ALICE_MEMBER_NUMBER : BOB_MEMBER_NUMBER,
        text: `bench ${i} ${CHAT_TEXT}`,
        msgId: `${prefix}-${i}`,
      });
    }
    const totalMs = performance.now() - start;

    const rendered = sim.countRenderedMessages();
    const chatNodes = sim.chatLogNodeCount();
    const stats = isBco ? sim.chatModule()?.stats ?? null : null;

    if (HAS_GC) global.gc();
    const heapAfter = HAS_GC ? process.memoryUsage().heapUsed : null;

    return {
      totalMs,
      rendered,
      chatNodes,
      archiveEntries: stats && typeof stats.archiveSize === 'number' ? stats.archiveSize : null,
      heapDeltaMB: HAS_GC ? (heapAfter - heapBefore) / (1024 * 1024) : null,
    };
  } finally {
    sim.close();
  }
}

async function measureChat(variant, n) {
  const runs = [];
  for (let rep = 0; rep < CHAT_REPS; rep++) runs.push(await runChatOnce(variant, n, rep));
  const last = runs[runs.length - 1];
  return {
    variant,
    n,
    runs: CHAT_REPS,
    medianMs: median(runs.map((r) => r.totalMs)),
    meanMsPerMessage: median(runs.map((r) => r.totalMs)) / n,
    minMs: Math.min(...runs.map((r) => r.totalMs)),
    maxMs: Math.max(...runs.map((r) => r.totalMs)),
    rendered: last.rendered,
    chatNodes: last.chatNodes,
    archiveEntries: last.archiveEntries,
    heapDeltaMB: HAS_GC ? median(runs.map((r) => r.heapDeltaMB)) : null,
    rawTotals: runs.map((r) => round(r.totalMs, 2)),
  };
}

// ── 2. Collapsed-separator workload ─────────────────────────────────────────
async function runCollapsedOnce(variant) {
  const isBco = variant === 'bco';
  const sim = isBco ? await bootBcoSim() : createSim({ withSdk: false });
  try {
    const sep = sim.addRoomSeparator('CollapsedRoom');
    sim.collapseSeparator(sep);
    const start = performance.now();
    for (let i = 0; i < COLLAPSED_MESSAGES; i++) {
      sim.sendMessage({
        sender: BOB_MEMBER_NUMBER,
        text: `collapsed ${i} ${CHAT_TEXT}`,
        msgId: `col-${i}`,
      });
    }
    const totalMs = performance.now() - start;
    return {
      totalMs,
      rendered: sim.countRenderedMessages(),
      hidden: sim.hiddenRenderedMessages().length,
      header: sim.separatorMessageCount(sep),
      restored: sim.restoredMessages().length,
    };
  } finally {
    sim.close();
  }
}

async function measureCollapsed(variant) {
  const runs = [];
  for (let rep = 0; rep < CHAT_REPS; rep++) runs.push(await runCollapsedOnce(variant));
  const last = runs[runs.length - 1];
  return {
    variant,
    runs: CHAT_REPS,
    medianMs: median(runs.map((r) => r.totalMs)),
    minMs: Math.min(...runs.map((r) => r.totalMs)),
    maxMs: Math.max(...runs.map((r) => r.totalMs)),
    rendered: last.rendered,
    hidden: last.hidden,
    header: last.header,
    restored: last.restored,
  };
}

// ── 3. fragmentText wrap workload ───────────────────────────────────────────
function makeWrapLabels() {
  const words = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet'];
  const labels = [];
  for (let i = 0; i < WRAP_LABELS; i++) {
    const text = `Label ${i} ${words[i % words.length]} ${words[(i * 3 + 1) % words.length]} ${words[(i * 7 + 2) % words.length]} lorem ipsum dolor sit amet consectetur adipiscing elit ${'word '.repeat(1 + (i % 4))}`.trim();
    labels.push({ text, width: 90 + (i % 6) * 25 });
  }
  return labels;
}

async function measureWrap(variant) {
  const isBco = variant === 'bco';
  const sim = isBco ? await bootBcoSim() : createSim({ withSdk: false });
  try {
    const { window: win } = sim;
    const labels = makeWrapLabels();

    // JIT warm-up with labels outside the measured set.
    for (let w = 0; w < 5; w++) {
      for (let j = 0; j < 5; j++) {
        win.fragmentText(`warmup-${w}-${j} lorem ipsum dolor sit amet consectetur`, 100 + j * 10);
      }
    }

    const runs = [];
    for (let rep = 0; rep < MICRO_REPS; rep++) {
      const baseBefore = sim.state.fragmentTextBaseCalls;
      const measureBefore = sim.state.measureTextCalls;
      const start = performance.now();
      let lastResult = null;
      for (let frame = 0; frame < WRAP_FRAMES; frame++) {
        for (const label of labels) {
          lastResult = win.fragmentText(label.text, label.width);
          if (!Array.isArray(lastResult)) throw new Error('fragmentText did not return an array');
        }
      }
      runs.push({
        ms: performance.now() - start,
        baseCalls: sim.state.fragmentTextBaseCalls - baseBefore,
        measureCalls: sim.state.measureTextCalls - measureBefore,
        lastLines: lastResult ? lastResult.length : 0,
      });
    }

    const stats = isBco ? sim.moduleStats('rendering-text') : null;
    const runsMs = runs.map((r) => r.ms);
    return {
      variant,
      runs: MICRO_REPS,
      calls: WRAP_FRAMES * WRAP_LABELS,
      labels: WRAP_LABELS,
      frames: WRAP_FRAMES,
      medianMs: median(runsMs),
      p95Ms: percentile(runsMs, 95),
      coldMs: runs[0].ms,
      coldBaseCalls: runs[0].baseCalls,
      steadyBaseCalls: runs.length > 1 ? median(runs.slice(1).map((r) => r.baseCalls)) : runs[0].baseCalls,
      coldMeasureCalls: runs[0].measureCalls,
      steadyMeasureCalls: runs.length > 1 ? median(runs.slice(1).map((r) => r.measureCalls)) : runs[0].measureCalls,
      perCallBaseCalls: runs.map((r) => r.baseCalls),
      moduleStats: stats,
    };
  } finally {
    sim.close();
  }
}

// ── 4. Idle queue pump workload ─────────────────────────────────────────────
async function measureIdlePump(variant) {
  const isBco = variant === 'bco';
  const sim = isBco ? await bootBcoSim() : createSim({ withSdk: false });
  try {
    const { window: win } = sim;
    const runs = [];
    for (let rep = 0; rep < MICRO_REPS; rep++) {
      sim.state.serverQueueProcessCalls = 0;
      const start = performance.now();
      for (let i = 0; i < IDLE_FRAMES; i++) win.ServerSendQueueProcess();
      runs.push({
        ms: performance.now() - start,
        baseCalls: sim.state.serverQueueProcessCalls,
      });
    }
    const runsMs = runs.map((r) => r.ms);
    const runtimeStats = isBco ? sim.moduleStats('runtime') : null;
    return {
      variant,
      runs: MICRO_REPS,
      frames: IDLE_FRAMES,
      medianMs: median(runsMs),
      p95Ms: percentile(runsMs, 95),
      medianUsPerFrame: (median(runsMs) * 1000) / IDLE_FRAMES,
      baseCallsPerRun: runs.map((r) => r.baseCalls),
      moduleStats: runtimeStats,
    };
  } finally {
    sim.close();
  }
}

function readBrowserResults() {
  const browserPath = path.join(ROOT, 'benchmarks', 'browser-results.md');
  if (!fs.existsSync(browserPath)) return null;
  try {
    const text = fs.readFileSync(browserPath, 'utf8');
    const generated = /Generated by[^\n]*on ([^\n.]+(?:\.[0-9]+Z)?)/.exec(text);
    const browserLine = /- Browser: ([^\n]+)/.exec(text);
    const cores = /- Logical cores: ([^\n]+)/.exec(text);
    // Keep the full browser results (tables, method, limits and reproduce
    // commands) as a quoted excerpt so its headings and code blocks cannot be
    // confused with sections of this report.
    const excerpt = text
      .replace(/^# .*(?:\r?\n)+/, '')
      .trimEnd()
      .split(/\r?\n/)
      .map((line) => (line.length > 0 ? `> ${line}` : '>'))
      .join('\n');
    return {
      path: browserPath,
      generated: generated ? generated[1] : null,
      browser: browserLine ? browserLine[1].trim() : null,
      cores: cores ? cores[1].trim() : null,
      excerpt,
    };
  } catch {
    return null;
  }
}

function buildReport(data) {
  const {
    startedAt,
    artifact,
    chatRows,
    collapsedRows,
    wrapRows,
    idleRows,
    browser,
    bcoModuleIds,
  } = data;

  const chatBy = (variant, n) => chatRows.find((row) => row.variant === variant && row.n === n);
  const browserSection = browser
    ? `Headless Chromium layout proxy result (\`benchmarks/browser-results.md\`, generated ${browser.generated ?? 'unknown date'}).\nIt was produced by \`scripts/benchmark-browser.mjs\` and is a layout proxy, not the game.\n\nBrowser: ${browser.browser ?? 'n/a'}; logical cores: ${browser.cores ?? 'n/a'}\n\n${browser.excerpt}`
    : 'No `benchmarks/browser-results.md` file was present. Run `npm run benchmark:browser` first.';

  const chatComparisonLines = SIZES.map((n) => {
    const base = chatBy('baseline', n);
    const bco = chatBy('bco', n);
    if (!base || !bco) return null;
    return `- ${n} messages: append median ${fmt(base.medianMs, 1)} ms (baseline) vs ${fmt(bco.medianMs, 1)} ms (BCO); rendered ${base.rendered} vs ${bco.rendered}; chat log DOM nodes ${base.chatNodes} vs ${bco.chatNodes}; archive records ${base.archiveEntries ?? 'n/a'} vs ${bco.archiveEntries ?? 'n/a'}; heap delta ${fmt(base.heapDeltaMB, 2)} MB vs ${fmt(bco.heapDeltaMB, 2)} MB.`;
  }).filter(Boolean);

  const wrapBase = wrapRows.find((r) => r.variant === 'baseline');
  const wrapBco = wrapRows.find((r) => r.variant === 'bco');
  const idleBase = idleRows.find((r) => r.variant === 'baseline');
  const idleBco = idleRows.find((r) => r.variant === 'bco');
  const collapsedBase = collapsedRows.find((r) => r.variant === 'baseline');
  const collapsedBco = collapsedRows.find((r) => r.variant === 'bco');

  const wrapCacheActive =
    wrapBco && wrapBco.coldBaseCalls < wrapBco.calls && wrapBco.steadyBaseCalls < wrapBco.calls;
  const wrapFinding = wrapCacheActive
    ? `fragmentText cache was active: base calls dropped from ${wrapBase.coldBaseCalls} (baseline, ${wrapBco.calls} calls) to ${wrapBco.coldBaseCalls} on the cold pass and ${wrapBco.steadyBaseCalls} on steady passes; canvas measureText calls dropped from ${wrapBase.coldMeasureCalls} to ${wrapBco.coldMeasureCalls} cold / ${wrapBco.steadyMeasureCalls} steady.`
    : `fragmentText cache did NOT take effect in this run: BCO still made ${wrapBco ? wrapBco.steadyBaseCalls : 'n/a'} base calls per ${wrapBco ? wrapBco.calls : 'n/a'} calls. This happens when the current font cannot be read (R135 declares MainCanvas as a top-level lexical let, not a window property). Do not claim a wrap speedup until this is fixed and re-measured.`;

  const idleFinding =
    idleBco && idleBase
      ? `Idle queue pump: baseline called the base function ${idleBase.baseCallsPerRun[0]} times for ${idleBase.frames} frames; BCO called it ${idleBco.baseCallsPerRun[0]} times (median ${fmt(idleBco.medianUsPerFrame, 3)} µs/frame vs baseline ${fmt(idleBase.medianUsPerFrame, 3)} µs/frame). Base calls skipped: ${idleBase.frames} per run.`
      : 'Idle queue pump measurement unavailable.';

  const chatRegressionLines = SIZES.map((n) => {
    const base = chatBy('baseline', n);
    const bco = chatBy('bco', n);
    if (!base || !bco || base.medianMs <= 0) return null;
    const ratio = bco.medianMs / base.medianMs;
    return `- ${n} messages: BCO JSDOM script time is ${fmt(ratio, 2)}x the unbounded baseline (${fmt(bco.medianMs, 1)} ms vs ${fmt(base.medianMs, 1)} ms). This layout-less simulation measures script/DOM work only; the unbounded DOM's layout cost is measured separately by the headless browser proxy.`;
  }).filter(Boolean);

  return `# BCO v1.1 benchmark report

Generated by \`scripts/benchmark-v11.mjs\` on ${startedAt.toISOString()}.
BCO version: ${BCO_VERSION} (package.json ${pkg.version}); modules active: ${bcoModuleIds.join(', ') || 'n/a'}.

This report is generated from the current artifact (${artifact.label}). ${artifact.usingOverride ? '**DRAFT:** this run used a development override bundle (BCO_DIST_OVERRIDE), not the final `dist/bco.user.js`. ' : ''}Rebuild and re-run \`npm run benchmark:browser\`, \`npm run benchmark\`, and \`node --expose-gc scripts/benchmark-v11.mjs\` after the final integration commit before quoting these numbers as final.

## 1. Environment and game version

- Game target: Bondage Club R135 (live), master source R136Alpha1; game-bundled official Mod SDK v1.2.0 (\`window.bcModSdk\`).
- BCO artifact: ${artifact.label}, ${artifact.bytes} bytes, sha256 \`${artifact.sha256}\`.
- Date (UTC): ${startedAt.toISOString()}
- Node.js: ${process.version}
- jsdom: ${JSDOM_VERSION}
- Platform: ${process.platform} ${process.arch}
- CPU: ${data.cpuModel || 'n/a'}; logical cores: ${data.logicalCores}
- Total memory: ${data.totalMemGB} GB
- Heap measurement: ${HAS_GC ? 'enabled (node --expose-gc; forced GC before/after the timed append loop)' : 'not enabled (run with node --expose-gc)'}
- BCO limits in this build: active chat ${BCO_LIMITS.CHAT_ACTIVE_MESSAGES}, archive records ${BCO_LIMITS.CHAT_ARCHIVE_ENTRIES}, wrap cache ${BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES}, pending echo entries ${BCO_LIMITS.NET_PENDING_CHAT_MAX}. (This is the historical v1.1 script; the v1.1 sent-history cap was removed in v1.2 because R135 auto-punish items rely on ChatRoomLastMessage growing. Use scripts/benchmark-v12.mjs for current numbers.)

## 2. Browser and hardware

- The JSDOM workloads below use Node.js (V8), not a browser layout engine.
- Headless browser layout proxy results are in \`benchmarks/browser-results.md\` (Chromium headless; layout engine only, not the game, not \`dist/bco.user.js\`). Browser line from that file: ${browser?.browser ?? 'not available'}.
- No live Bondage Club frame-time, FPS, GPU or idle-CPU measurement was taken for this report. Live-game measurements are separated in section 5.

## 3. Baseline results

Baseline = the same simulation without BCO loaded (no Mod SDK hooks).

### 3.1 JSDOM chat append (unbounded chat log)

| Messages | Variant | Median total (ms) | Min–max (ms) | Mean (ms/msg) | Rendered messages | Chat log DOM nodes | Archive records | Heap delta (MB) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
${chatRows
  .filter((row) => row.variant === 'baseline')
  .map(
    (row) =>
      `| ${row.n} | Baseline (unbounded) | ${fmt(row.medianMs, 2)} | ${fmt(row.minMs, 2)}–${fmt(row.maxMs, 2)} | ${fmt(row.meanMsPerMessage, 4)} | ${row.rendered} | ${row.chatNodes} | n/a | ${HAS_GC ? fmt(row.heapDeltaMB, 2) : 'n/a'} |`,
  )
  .join('\n')}

### 3.2 Collapsed separator workload (${COLLAPSED_MESSAGES} messages in a collapsed section)

| Variant | Median total (ms) | Min–max (ms) | Rendered messages | Hidden messages | Header counter | Restored nodes |
| --- | --- | --- | --- | --- | --- | --- |
${collapsedRows
  .map(
    (row) =>
      `| ${row.variant === 'baseline' ? 'Baseline (unbounded)' : 'BCO'} | ${fmt(row.medianMs, 2)} | ${fmt(row.minMs, 2)}–${fmt(row.maxMs, 2)} | ${row.rendered} | ${row.hidden} | ${row.header} | ${row.restored} |`,
  )
  .join('\n')}

### 3.3 fragmentText wrap workload (${WRAP_LABELS} labels x ${WRAP_FRAMES} frames = ${wrapBase.calls} calls per repetition; synthetic canvas measuring 7 px per character)

| Variant | Median time (ms) | p95 (ms) | Cold time (ms) | Cold base calls | Steady base calls (median) | Cold measureText calls | Steady measureText calls (median) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Baseline (no BCO) | ${fmt(wrapBase.medianMs, 2)} | ${fmt(wrapBase.p95Ms, 2)} | ${fmt(wrapBase.coldMs, 2)} | ${wrapBase.coldBaseCalls} | ${wrapBase.steadyBaseCalls} | ${wrapBase.coldMeasureCalls} | ${wrapBase.steadyMeasureCalls} |

### 3.4 Idle ServerSendQueueProcess workload (${IDLE_FRAMES} empty-queue calls per repetition)

| Variant | Median time (ms) | p95 (ms) | Median µs per frame | Base function calls per repetition |
| --- | --- | --- | --- | --- |
| Baseline (no BCO) | ${fmt(idleBase.medianMs, 2)} | ${fmt(idleBase.p95Ms, 2)} | ${fmt(idleBase.medianUsPerFrame, 3)} | ${idleBase.baseCallsPerRun.join(', ')} |

## 4. BCO results

BCO = built \`dist/bco.user.js\` loaded with the official Mod SDK v1.2.0 in the same simulation.

### 4.1 JSDOM chat append

| Messages | Variant | Median total (ms) | Min–max (ms) | Mean (ms/msg) | Rendered messages | Chat log DOM nodes | Archive records | Heap delta (MB) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
${chatRows
  .filter((row) => row.variant === 'bco')
  .map(
    (row) =>
      `| ${row.n} | BCO | ${fmt(row.medianMs, 2)} | ${fmt(row.minMs, 2)}–${fmt(row.maxMs, 2)} | ${fmt(row.meanMsPerMessage, 4)} | ${row.rendered} | ${row.chatNodes} | ${row.archiveEntries ?? 'n/a'} | ${HAS_GC ? fmt(row.heapDeltaMB, 2) : 'n/a'} |`,
  )
  .join('\n')}

Comparison:

${chatComparisonLines.join('\n')}

### 4.2 Collapsed separator workload

| Variant | Median total (ms) | Min–max (ms) | Rendered messages | Hidden messages | Header counter | Restored nodes |
| --- | --- | --- | --- | --- | --- | --- |
${collapsedRows
  .filter((row) => row.variant === 'bco')
  .map(
    (row) =>
      `| BCO | ${fmt(row.medianMs, 2)} | ${fmt(row.minMs, 2)}–${fmt(row.maxMs, 2)} | ${row.rendered} | ${row.hidden} | ${row.header} | ${row.restored} |`,
  )
  .join('\n')}

Both variants retain all ${COLLAPSED_MESSAGES} messages of the collapsed section (by design, so uncollapse shows the game's own messages with their listeners and the header counter stays exact). BCO time vs baseline: ${fmt(collapsedBco.medianMs, 2)} ms vs ${fmt(collapsedBase.medianMs, 2)} ms (${fmt(collapsedBco.medianMs / collapsedBase.medianMs, 2)}x).

### 4.3 fragmentText wrap workload

| Variant | Median time (ms) | p95 (ms) | Cold time (ms) | Cold base calls | Steady base calls (median) | Cold measureText calls | Steady measureText calls (median) | Cache hits / misses | Cache size / limit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| BCO | ${fmt(wrapBco.medianMs, 2)} | ${fmt(wrapBco.p95Ms, 2)} | ${fmt(wrapBco.coldMs, 2)} | ${wrapBco.coldBaseCalls} | ${wrapBco.steadyBaseCalls} | ${wrapBco.coldMeasureCalls} | ${wrapBco.steadyMeasureCalls} | ${wrapBco.moduleStats ? `${wrapBco.moduleStats.hits} / ${wrapBco.moduleStats.misses}` : 'n/a'} | ${wrapBco.moduleStats ? `${wrapBco.moduleStats.cacheSize} / ${wrapBco.moduleStats.cacheLimit}` : 'n/a'} |

${wrapFinding}

### 4.4 Idle ServerSendQueueProcess workload

| Variant | Median time (ms) | p95 (ms) | Median µs per frame | Base function calls per repetition |
| --- | --- | --- | --- | --- |
| BCO | ${fmt(idleBco.medianMs, 2)} | ${fmt(idleBco.p95Ms, 2)} | ${fmt(idleBco.medianUsPerFrame, 3)} | ${idleBco.baseCallsPerRun.join(', ')} |

${idleFinding}

## 5. Measurement methodology

Evidence classes, kept separate:

- **Static source analysis (not measured runtime).** The R135 source research copy shows: \`DrawTextFit\` already uses the memoised \`DrawingGetTextSize\`; \`CommonMemoize\` caches never evict; \`fragmentText\` repeatedly calls \`MainCanvas.measureText\`; \`ServerSendQueueProcess\` runs every frame and filters/allocates even with an empty queue; BCX \`ChatRoomSendChat\` hooks write \`ChatRoomLastMessage\` at priorities 5 and 10. These facts justify the v1.1 modules; they are not performance numbers.
- **Unit and integration tests (simulated, JSDOM).** Run separately by \`npm run check\` / \`npm test\`. Not measured by this script; no real browser or live game is involved.
- **Simulated workloads (this report).** JSDOM has no layout engine. Append timings cover message element creation, hook chains, DOM insertion and BCO retention work only; they exclude layout, paint, GPU, network and server time.
- **Headless browser layout proxy.** \`scripts/benchmark-browser.mjs\` runs a real Chromium layout engine on a Bondage-Club-like chat log (not the game, its CSS, its Mod SDK or \`dist/bco.user.js\`). Results are separate from this script; see the excerpt below.
- **Live-game measurements.** No locked-in live gameplay, frame-time, FPS, idle CPU or memory measurement was taken for this report. A v1.1 startup smoke test on the live R135 page without login was done separately (headless Chromium, CDP-injected \`dist/bco.user.js\` after page load): 6/6 modules active, 14 Mod SDK hooks, 0 direct patches, one startup line, no console errors or SDK warnings, \`runtime.idlePumpsSkipped\` rose during idle frames and a repeated \`fragmentText\` call returned a cache hit. That smoke test did not log in or exercise chat, replies, room changes, real addons or frame timing, so live v1.1 gameplay, FPS, frame times, idle CPU and memory remain unmeasured here.
- **Actual addon compatibility tests.** None with installed CRABS/BCX/BCTweaks. CRABS 3.1.0.11 and BCX master source were inspected and compatibility is simulated in JSDOM only.

Specific measurement details:

- **Chat append:** fresh simulation per repetition; ${WARMUP} warm-up messages; timed loop of N \`sendMessage\` calls (element creation -> display hooks -> \`ChatRoomAppendChat\` -> retention -> DOM insert); median of ${CHAT_REPS} repetitions. Rendered messages and DOM nodes are counted after the loop. Archive records come from the BCO chat module stats (\`archiveSize\`). Heap delta (only with \`--expose-gc\`) is a rough Node heap reading after forced GC.
- **Collapsed separator:** a real separator is created and collapsed through the simulation; ${COLLAPSED_MESSAGES} non-player messages are appended; rendered/hidden/header counts and time are reported. The DOM intentionally keeps collapsed-section messages, so rendered count is not expected to fall.
- **fragmentText wrap:** synthetic \`MainCanvas.measureText\` returns 7 px per character (increments a counter). ${WRAP_LABELS} labels x ${WRAP_FRAMES} frames per repetition, ${MICRO_REPS} repetitions in one simulation; p95 is nearest-rank over ${MICRO_REPS} repetitions. "Cold" is repetition 1; "steady" is the median of later repetitions. The BCO cache persists between repetitions, as it does in the game.
- **Idle queue pump:** ${IDLE_FRAMES} consecutive \`ServerSendQueueProcess()\` calls with an empty queue, ${MICRO_REPS} repetitions; base invocations are counted inside the simulated game function; p95 is nearest-rank over ${MICRO_REPS} repetitions.
- **Browser proxy excerpt:**

${browserSection}

## 6. Sample counts

- Chat append: sizes ${SIZES.join(', ')} messages; ${CHAT_REPS} repetitions per variant and size (fresh JSDOM per run); ${WARMUP} warm-up messages per run.
- Collapsed separator: ${COLLAPSED_MESSAGES} messages; ${CHAT_REPS} repetitions per variant.
- fragmentText wrap: ${WRAP_LABELS} labels x ${WRAP_FRAMES} frames = ${wrapBase.calls} calls per repetition; ${MICRO_REPS} repetitions per variant.
- Idle queue pump: ${IDLE_FRAMES} frames per repetition; ${MICRO_REPS} repetitions per variant.
- Lookup/latency, network round-trip and real frame-time samples were not collected (no live game).

## 7. Median and percentile values

- Chat and collapsed tables: median and min–max over ${CHAT_REPS} repetitions (too few samples for a meaningful p95).
- fragmentText and idle-pump tables: median and p95 (nearest-rank) over ${MICRO_REPS} repetitions.
- All timings are wall-clock \`performance.now()\` around synchronous JavaScript in Node.js/JSDOM; timer resolution and JIT warm-up still add noise. Use the medians for comparisons and treat small differences as noise.

## 8. Limitations

- JSDOM does not implement CSS layout, paint, scrolling, GPU canvas or real event dispatch timing. A smaller DOM still matters most in a real browser; that is what the headless browser proxy estimates separately.
- The browser proxy is not Bondage Club and does not load \`dist/bco.user.js\`; it isolates the cost of a bounded vs unbounded chat DOM.
- The fragmentText workload uses a synthetic canvas where width is 7 px per character; real font metrics differ. The source-level saving is the number of \`measureText\` calls, not this synthetic time.
- The idle-pump workload is a tight loop, not the game's real 60 fps frame loop with other work; it shows per-call cost only.
- Heap deltas are rough; negative values can occur when GC frees earlier allocations during the run.
- Collapsed sections keep their messages in the DOM by design (correctness and listener preservation); BCO does not bound that section while it is collapsed. The cost is visible in section 4.2.
- No live-game FPS, frame-time percentiles, idle CPU, GPU or network results exist for v1.1. Do not present these synthetic numbers as real-game FPS results.
- No real CRABS, BCX or BCTweaks installation was tested; compatibility evidence is source inspection plus JSDOM simulations.
- BCO's own hooks add per-call overhead (SDK router + hook logic). The benchmarks show net effects for the measured workloads, not each hook in isolation.

## 9. Regression findings

${chatRegressionLines.join('\n')}

- Collapsed separator workload: BCO ${fmt(collapsedBco.medianMs, 2)} ms vs baseline ${fmt(collapsedBase.medianMs, 2)} ms (${fmt(collapsedBco.medianMs / collapsedBase.medianMs, 2)}x). The DOM size is equal by design (${collapsedBco.rendered} messages retained, ${collapsedBco.hidden} hidden, header ${collapsedBco.header}); the extra time is BCO's protection check and retention hook overhead.
- ${wrapFinding}
- ${idleFinding}
- The JSDOM script-time trade-off from v1.0 remains: BCO's append loop takes more script time than a plain unbounded append in a layout-less simulation because of retention bookkeeping; the bounded DOM benefit appears in real layout (browser results) and in the simulated lookup/memory results from \`benchmarks/results.md\` (regenerate it with \`npm run benchmark\` for the same build).

## 10. Conclusions

- **Chat display bound and lightweight history (JSDOM):** BCO keeps 50 rendered messages and ${BCO_LIMITS.CHAT_ARCHIVE_ENTRIES} plain records while the baseline keeps every message; measured rendered messages, DOM nodes and archive record counts are in section 4.1. In this layout-less simulation the bounded append loop is slower in script time than the baseline (see section 9); in the separate real-browser layout proxy, bounding the chat log reduced append+autoscroll cost substantially at large message counts.
- **Collapsed separator correctness:** all ${COLLAPSED_MESSAGES} messages and the header counter are preserved while collapsed (measured counts in section 4.2), at the cost of retaining that section's DOM until uncollapse, as designed.
- **fragmentText wrap cache:** ${wrapCacheActive ? 'measured reduction in base calls, measureText calls and time as shown in section 4.3.' : 'not active in this build run (see section 9); fix the MainCanvas font lookup and re-run before claiming a benefit.'}
- **Runtime idle pump skip:** ${idleBco && idleBase && idleBco.baseCallsPerRun.every((v) => v === 0) ? 'the base ServerSendQueueProcess function was not called for any empty-queue frame (0 vs ' + idleBase.baseCallsPerRun[0] + ' base calls per repetition); per-frame timing is in section 4.4.' : 'base calls were not eliminated in this run; inspect section 4.4.'}
- **Networking:** echo confirmation tracking (Chat, Emote and self-Whisper; whispers to other members are displayed locally by R135 and are not tracked) and disconnect warnings are diagnostics only; no protocol, resend or rate-limit behaviour changes were introduced or benchmarked. Random voids are not fixed.
- **Memory:** archive records replace detached DOM nodes; sent-history cap, room leave cleanup and memo-cache clearing are covered by simulated tests, not by live heap profiling.

## Source analysis summary (not measured runtime)

| Area | Verified R135 fact | v1.1 response |
| --- | --- | --- |
| Rendering | \`DrawTextFit\` -> \`DrawingGetTextSize\` already uses \`CommonMemoize\` | No duplicate memoisation added |
| Rendering | \`fragmentText\` re-measures text on every wrapped draw | Bounded result cache keyed by font, text, width |
| Runtime | \`ServerSendQueueProcess\` runs every frame and filters/allocates even when the queue is empty | Base call skipped only while the queue is readable and empty |
| Memory | \`CommonMemoize\` plain-object caches never evict (\`DrawingGetTextSize\`, \`RectFitIntoRect\`, \`ExtendedItemRequirementCheckMessageMemo\`) | Pure caches cleared after room leave and on dispose |
| Memory | BCX writes \`ChatRoomLastMessage\` in \`ChatRoomSendChat\` hooks at priorities 5 and 10 | History cap runs at priority 20 (outer) |
| Chat | Separator collapse hides messages and keeps them in the DOM; header counter counts arrivals | Collapsed sections are protected from retirement |
| Chat | Reply indicator queries the active DOM directly; reply helpers use \`ChatRoomMessageGetById\` | Lightweight records + materialised reply elements + temporary restored node |
| Networking | \`MsgId\` is added on emission; the server echoes Chat, Emote and self-Whisper (whispers to others are displayed locally by R135); no client ack | Bounded read-only echo tracking for Chat/Emote/self-Whisper; no resend |

## How to reproduce

\`\`\`bash
npm run build
node --expose-gc scripts/benchmark-v11.mjs
# optional environment:
BCO_V11_SIZES=50,500,1000,5000 BCO_V11_REPS=3 BCO_V11_IDLE_FRAMES=60000 BCO_V11_MICRO_REPS=5 node --expose-gc scripts/benchmark-v11.mjs
npm run benchmark            # JSDOM chat benchmark -> benchmarks/results.md
npm run benchmark:browser    # headless Chromium layout proxy -> benchmarks/browser-results.md
\`\`\`
`;
}

async function main() {
  const artifactPath = resolveDistPath();
  if (!fs.existsSync(artifactPath)) {
    console.error('dist/bco.user.js not found. Run `npm run build` before the v1.1 benchmark.');
    process.exitCode = 1;
    return;
  }
  const artifactBuffer = fs.readFileSync(artifactPath);
  const usingOverride = path.resolve(artifactPath) !== path.resolve(ROOT, 'dist', 'bco.user.js');
  const artifact = {
    path: artifactPath,
    label: usingOverride ? 'development override bundle (BCO_DIST_OVERRIDE; not dist/bco.user.js)' : 'dist/bco.user.js',
    usingOverride,
    bytes: artifactBuffer.length,
    sha256: sha256(artifactBuffer),
  };

  const startedAt = new Date();
  console.log('BCO v1.1 benchmark');
  console.log(`Artifact: ${artifactPath} (${artifact.bytes} bytes, sha256 ${artifact.sha256.slice(0, 16)}...)`);
  console.log(`Sizes: ${SIZES.join(', ')}; chat reps: ${CHAT_REPS}; micro reps: ${MICRO_REPS}; idle frames: ${IDLE_FRAMES}; GC heap: ${HAS_GC ? 'yes' : 'no'}`);

  let bcoModuleIds = [];
  {
    const sim = await bootBcoSim();
    try {
      bcoModuleIds = sim.diagnostics().modules.map((m) => m.id);
    } finally {
      sim.close();
    }
  }
  console.log(`BCO modules: ${bcoModuleIds.join(', ')}`);

  const chatRows = [];
  for (const n of SIZES) {
    for (const variant of ['baseline', 'bco']) {
      const row = await measureChat(variant, n);
      chatRows.push(row);
      console.log(
        `  chat ${variant.padEnd(8)} n=${String(n).padStart(5)} median=${fmt(row.medianMs, 2)} ms rendered=${row.rendered} nodes=${row.chatNodes} archive=${row.archiveEntries ?? 'n/a'}`,
      );
    }
  }

  const collapsedRows = [];
  for (const variant of ['baseline', 'bco']) {
    const row = await measureCollapsed(variant);
    collapsedRows.push(row);
    console.log(
      `  collapsed ${variant.padEnd(8)} median=${fmt(row.medianMs, 2)} ms rendered=${row.rendered} hidden=${row.hidden} header=${row.header}`,
    );
  }

  const wrapRows = [];
  for (const variant of ['baseline', 'bco']) {
    const row = await measureWrap(variant);
    wrapRows.push(row);
    console.log(
      `  wrap ${variant.padEnd(8)} median=${fmt(row.medianMs, 2)} ms p95=${fmt(row.p95Ms, 2)} ms baseCalls(cold/steady)=${row.coldBaseCalls}/${row.steadyBaseCalls} measureCalls(cold/steady)=${row.coldMeasureCalls}/${row.steadyMeasureCalls}`,
    );
  }

  const idleRows = [];
  for (const variant of ['baseline', 'bco']) {
    const row = await measureIdlePump(variant);
    idleRows.push(row);
    console.log(
      `  idle ${variant.padEnd(8)} median=${fmt(row.medianMs, 2)} ms (${fmt(row.medianUsPerFrame, 3)} us/frame) baseCalls=${row.baseCallsPerRun.join(',')}`,
    );
  }

  const cpus = os.cpus();
  const data = {
    startedAt,
    artifact,
    chatRows,
    collapsedRows,
    wrapRows,
    idleRows,
    browser: readBrowserResults(),
    bcoModuleIds,
    cpuModel: cpus.length > 0 ? cpus[0].model : null,
    logicalCores: cpus.length,
    totalMemGB: round(os.totalmem() / (1024 ** 3), 1),
  };

  const report = buildReport(data);
  fs.mkdirSync(path.join(ROOT, 'benchmarks'), { recursive: true });
  fs.writeFileSync(REPORT_PATH, report, 'utf8');
  console.log(`\nWrote ${path.relative(ROOT, REPORT_PATH)}`);
}

main().catch((error) => {
  console.error('benchmark-v11 failed:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
