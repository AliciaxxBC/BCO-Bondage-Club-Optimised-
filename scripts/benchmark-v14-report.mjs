#!/usr/bin/env node
/**
 * BCO v1.4 benchmark and report generator.
 *
 * Measures the v1.4 build against the same R135-faithful JSDOM simulation used by the
 * other BCO benchmarks, and writes benchmarks/v1.4-report.md. The v1.4 menu-specific
 * synthetic benchmark is scripts/benchmark-v14.mjs (benchmarks/v1.4-synthetic-results.md);
 * the live R135 v1.3-vs-v1.4 comparison is summarised in benchmarks/v1.4-live-results.md.
 * No new dependencies. JSDOM has no layout engine; absolute timings are
 * machine-specific and this is NOT live Bondage Club gameplay.
 *
 * Workloads:
 *  - Chat append at 50/500/1000/5000 messages + active/archived lookup + heap delta.
 *  - Collapsed separator workload (500 hidden messages, correctness keeps the DOM).
 *  - fragmentText wrap cache workload (base calls, measureText calls, timing).
 *  - GetWrapTextSize workload (measured only when the game function exists; reports
 *    whether BCO hooks it and whether output fonts are identical to baseline).
 *  - Idle ServerSendQueueProcess workload (baseline, pass-through SDK hook, BCO).
 *  - SDK pass-through hook overhead on ChatRoomAppendChat.
 *  - Simulated room-entry/transition cycles (separator, collapse/uncollapse, leave/re-enter).
 *  - Accelerated long-session simulation (heap/DOM/cache/counter trends; NOT a real-time
 *     15 min / 30 min / 1 h / 3 h / 6 h test).
 *  - Correctness/compatibility checks: one SDK mod, no patchFunction, no history trim,
 *    archive bounds, no extra traffic, dispose cleanup.
 *  - Micro-profile of the DOM operations that dominated v1.1 retention overhead.
 *
 * Usage:
 *   node --expose-gc scripts/benchmark-v14-report.mjs
 * Environment:
 *   BCO_V14_SIZES=50,500,1000,5000
 *   BCO_V14_CHAT_REPS=3
 *   BCO_V14_MICRO_REPS=5
 *   BCO_V14_IDLE_FRAMES=60000
 *   BCO_V14_ROOM_CYCLES=8
 *   BCO_V14_ROOM_MESSAGES=60
 *   BCO_V14_SESSION_CYCLES=12
 *   BCO_V14_SESSION_MESSAGES=150
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';
import {
  createSim,
  resolveDistPath,
  DIST_PATH,
  PROJECT_ROOT,
  PLAYER_MEMBER_NUMBER,
  ALICE_MEMBER_NUMBER,
  BOB_MEMBER_NUMBER,
} from '../tests/helpers/bc-chat-sim.js';
import { BCO_VERSION, BCO_LIMITS } from '../src/shared/constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const JSDOM_VERSION = require('jsdom/package.json').version;
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const SIZES = (process.env.BCO_V14_SIZES || '50,500,1000,5000')
  .split(',')
  .map((part) => Number.parseInt(part.trim(), 10))
  .filter((value) => Number.isFinite(value) && value > 0);
const CHAT_REPS = Math.max(1, Number.parseInt(process.env.BCO_V14_CHAT_REPS || '3', 10) || 3);
const MICRO_REPS = Math.max(2, Number.parseInt(process.env.BCO_V14_MICRO_REPS || '5', 10) || 5);
const IDLE_FRAMES = Math.max(1, Number.parseInt(process.env.BCO_V14_IDLE_FRAMES || '60000', 10) || 60000);
const ROOM_CYCLES = Math.max(1, Number.parseInt(process.env.BCO_V14_ROOM_CYCLES || '8', 10) || 8);
const ROOM_MESSAGES = Math.max(10, Number.parseInt(process.env.BCO_V14_ROOM_MESSAGES || '60', 10) || 60);
const SESSION_CYCLES = Math.max(2, Number.parseInt(process.env.BCO_V14_SESSION_CYCLES || '12', 10) || 12);
const SESSION_MESSAGES = Math.max(20, Number.parseInt(process.env.BCO_V14_SESSION_MESSAGES || '150', 10) || 150);

const WARMUP = 20;
const LOOKUP_ITERATIONS = 60;
const COLLAPSED_MESSAGES = 500;
const WRAP_LABELS = 40;
const WRAP_FRAMES = 60;
const WRAP_SIZE_LABELS = 20;
const WRAP_SIZE_FRAMES = 60;
const CHAT_TEXT = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt';
const REPORT_PATH = path.join(ROOT, 'benchmarks', 'v1.4-report.md');
const BROWSER_RESULTS_PATH = path.join(ROOT, 'benchmarks', 'browser-results.md');
const LIVE_SMOKE_PATH = path.join(ROOT, 'benchmarks', 'v1.4-live-results.md');
const HAS_GC = typeof global.gc === 'function';

const REQUIRED_HOOK_TARGETS = [
  'ChatRoomAppendChat',
  'ChatRoomMessageGetById',
  'ChatRoomScrollToReplyID',
  'ChatRoomClearAllElements',
  'ChatRoomLeave',
  'ChatRoomChatInputChangeHandler',
  'fragmentText',
  'ServerSendQueueProcess',
  'ServerSend',
  'ChatRoomMessage',
  'ServerConnect',
  'ServerDisconnect',
  'ServerReconnecting',
  'GetWrapTextSize',
  'AssetGetAllAppearanceForCharacter',
  'DialogInventorySort',
  'InventoryReplaceAppearance',
  'DialogInventoryBuild',
];

// ── Utilities ────────────────────────────────────────────────────────────────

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

function intEnv(name, fallback) {
  const raw = process.env[name];
  if (raw == null || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function readGitState() {
  const run = (args) => {
    try {
      return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', timeout: 15000 }).trim();
    } catch {
      return '';
    }
  };
  return {
    head: run(['rev-parse', 'HEAD']) || null,
    branch: run(['rev-parse', '--abbrev-ref', 'HEAD']) || null,
    dirty: (run(['status', '--porcelain']) || '').length > 0,
  };
}

function readArtifact() {
  const distPath = resolveDistPath();
  if (!fs.existsSync(distPath)) {
    throw new Error('dist/bco.user.js not found. Run `npm run build` before the benchmark.');
  }
  const buffer = fs.readFileSync(distPath);
  const code = buffer.toString('utf8');
  const versionMatch = /^\/\/ @version\s+(.+)$/m.exec(code);
  return {
    path: distPath,
    label: path.relative(ROOT, distPath).replace(/\\/g, '/') || 'dist/bco.user.js',
    usingOverride: distPath !== DIST_PATH,
    bytes: buffer.length,
    sha256: sha256(buffer),
    version: versionMatch ? versionMatch[1].trim() : null,
  };
}

function readBrowserResults() {
  if (!fs.existsSync(BROWSER_RESULTS_PATH)) return null;
  try {
    const text = fs.readFileSync(BROWSER_RESULTS_PATH, 'utf8');
    const generated = /Generated by[^\n]*on ([^\n.]+(?:\.[0-9]+Z)?)/.exec(text);
    const browserLine = /- Browser: ([^\n]+)/.exec(text);
    const cores = /- Logical cores: ([^\n]+)/.exec(text);
    const excerpt = text
      .replace(/^# .*(?:\r?\n)+/, '')
      .trimEnd()
      .split(/\r?\n/)
      .map((line) => (line.length > 0 ? `> ${line}` : '>'))
      .join('\n');
    return {
      generated: generated ? generated[1] : null,
      browser: browserLine ? browserLine[1].trim() : null,
      cores: cores ? cores[1].trim() : null,
      excerpt,
    };
  } catch {
    return null;
  }
}

function readLiveSmoke() {
  if (!fs.existsSync(LIVE_SMOKE_PATH)) return null;
  try {
    return fs.readFileSync(LIVE_SMOKE_PATH, 'utf8').trim();
  } catch {
    return null;
  }
}

function mdTable(headers, rows) {
  const lines = [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`];
  for (const row of rows) lines.push(`| ${row.join(' | ')} |`);
  return lines.join('\n');
}

function countersOf(sim) {
  return sim.diagnostics()?.diagnostics?.counters || {};
}

function counterOf(sim, name) {
  return countersOf(sim)[name] || 0;
}

function noteOf(sim, name) {
  return sim.diagnostics()?.diagnostics?.state?.[name];
}

function bcoErrorLines(sim) {
  return sim.capture.error.filter((line) => line.includes('[BCO]'));
}

// ── Simulation boot helpers ─────────────────────────────────────────────────

async function bootBcoSim() {
  const sim = createSim({ withSdk: true });
  sim.loadBco();
  const bco = await sim.waitForBco();
  if (!bco || bco.status !== 'active') {
    const details = JSON.stringify(sim.capture || {});
    sim.close();
    throw new Error(`BCO did not activate in the simulation: ${details}`);
  }
  return sim;
}

/** Create a simulation with a pass-through Mod SDK hook for overhead isolation. */
function createPassThroughSim(hookTarget) {
  const sim = createSim({ withSdk: true });
  const mod = sim.window.bcModSdk.registerMod({
    name: 'ProfilePassThrough',
    fullName: 'Benchmark pass-through hook (not BCO)',
    version: '1.0.0-bench',
  });
  mod.hookFunction(hookTarget, -10000, (args, next) => next(args));
  return sim;
}

function sendFrom(sim, sender, text, msgId, extra = {}) {
  return sim.sendMessage({ sender, text, msgId, ...extra });
}

function measureLookup(win, msgId) {
  if (!msgId) return null;
  const fn = win.ChatRoomMessageGetById;
  if (typeof fn !== 'function') return null;
  if (!fn(msgId)) return null;
  for (let i = 0; i < 5; i++) fn(msgId);
  const samples = [];
  let total = 0;
  for (let i = 0; i < LOOKUP_ITERATIONS; i++) {
    const start = performance.now();
    const result = fn(msgId);
    const elapsedUs = (performance.now() - start) * 1000;
    if (!result) return null;
    if (i >= 0) {
      total += elapsedUs;
      samples.push(elapsedUs);
    }
  }
  return {
    meanUs: total / LOOKUP_ITERATIONS,
    medianUs: median(samples),
    p95Us: percentile(samples, 95),
  };
}

// ── 1. Chat append + lookups ────────────────────────────────────────────────

async function runChatOnce(variant, n, rep) {
  let sim;
  if (variant === 'bco') sim = await bootBcoSim();
  else if (variant === 'sdk-noop') sim = createPassThroughSim('ChatRoomAppendChat');
  else sim = createSim({ withSdk: false });
  try {
    const { window: win } = sim;
    const prefix = `b${variant[0]}${rep}`;

    for (let i = 0; i < WARMUP; i++) {
      sendFrom(sim, i % 2 ? BOB_MEMBER_NUMBER : ALICE_MEMBER_NUMBER, `warmup ${i} ${CHAT_TEXT}`, `${prefix}-warm-${i}`);
    }
    if (HAS_GC) global.gc();
    const heapBefore = HAS_GC ? process.memoryUsage().heapUsed : null;

    const start = performance.now();
    for (let i = 0; i < n; i++) {
      sendFrom(sim, i % 2 ? BOB_MEMBER_NUMBER : ALICE_MEMBER_NUMBER, `bench ${i} ${CHAT_TEXT}`, `${prefix}-${i}`);
    }
    const totalMs = performance.now() - start;

    const rendered = sim.countRenderedMessages();
    const chatNodes = sim.chatLogNodeCount();
    const stats = variant === 'bco' ? sim.chatModule()?.stats ?? null : null;
    const activeLookup = measureLookup(win, `${prefix}-${n - 5}`);
    const oldLookup = n >= 100 ? measureLookup(win, `${prefix}-${n - 80}`) : null;

    if (HAS_GC) global.gc();
    const heapAfter = HAS_GC ? process.memoryUsage().heapUsed : null;

    return {
      totalMs,
      rendered,
      chatNodes,
      archiveEntries: stats && typeof stats.archiveSize === 'number' ? stats.archiveSize : null,
      retired: stats && typeof stats.retired === 'number' ? stats.retired : null,
      heapDeltaMB: HAS_GC ? (heapAfter - heapBefore) / (1024 * 1024) : null,
      activeLookup,
      oldLookup,
    };
  } finally {
    sim.close();
  }
}

async function measureChat(variant, n) {
  const runs = [];
  for (let rep = 0; rep < CHAT_REPS; rep++) runs.push(await runChatOnce(variant, n, rep));
  const last = runs[runs.length - 1];
  const totals = runs.map((r) => r.totalMs);
  const medianMs = median(totals);
  return {
    variant,
    n,
    runs: CHAT_REPS,
    medianMs,
    minMs: Math.min(...totals),
    maxMs: Math.max(...totals),
    meanMsPerMessage: medianMs / n,
    rendered: last.rendered,
    chatNodes: last.chatNodes,
    archiveEntries: last.archiveEntries,
    heapDeltaMB: HAS_GC ? median(runs.map((r) => r.heapDeltaMB)) : null,
    activeLookup: medianLookup(runs.map((r) => r.activeLookup)),
    oldLookup: medianLookup(runs.map((r) => r.oldLookup)),
  };
}

function medianLookup(list) {
  const present = list.filter(Boolean);
  if (present.length === 0) return null;
  return {
    meanUs: median(present.map((l) => l.meanUs)),
    medianUs: median(present.map((l) => l.medianUs)),
    p95Us: median(present.map((l) => l.p95Us)),
  };
}

// ── 2. Collapsed separator workload ─────────────────────────────────────────

async function runCollapsedOnce(variant) {
  const sim = variant === 'bco' ? await bootBcoSim() : createSim({ withSdk: false });
  try {
    const sep = sim.addRoomSeparator('CollapsedRoom');
    sim.collapseSeparator(sep);
    const start = performance.now();
    for (let i = 0; i < COLLAPSED_MESSAGES; i++) {
      sendFrom(sim, BOB_MEMBER_NUMBER, `collapsed ${i} ${CHAT_TEXT}`, `col-${i}`);
    }
    const totalMs = performance.now() - start;
    return {
      totalMs,
      rendered: sim.countRenderedMessages(),
      hidden: sim.hiddenRenderedMessages().length,
      header: sim.separatorMessageCount(sep),
      restored: sim.restoredMessages().length,
      archiveEntries: variant === 'bco' ? sim.moduleStats('chat-retention')?.archiveSize ?? null : null,
    };
  } finally {
    sim.close();
  }
}

async function measureCollapsed(variant) {
  const runs = [];
  for (let rep = 0; rep < CHAT_REPS; rep++) runs.push(await runCollapsedOnce(variant));
  const last = runs[runs.length - 1];
  const totals = runs.map((r) => r.totalMs);
  return {
    variant,
    runs: CHAT_REPS,
    medianMs: median(totals),
    minMs: Math.min(...totals),
    maxMs: Math.max(...totals),
    rendered: last.rendered,
    hidden: last.hidden,
    header: last.header,
    restored: last.restored,
    archiveEntries: last.archiveEntries,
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
  const sim = variant === 'bco' ? await bootBcoSim() : createSim({ withSdk: false });
  try {
    const { window: win } = sim;
    const labels = makeWrapLabels();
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
      });
    }
    const runsMs = runs.map((r) => r.ms);
    const stats = variant === 'bco' ? sim.moduleStats('rendering-text') : null;
    return {
      variant,
      runs: MICRO_REPS,
      calls: WRAP_FRAMES * WRAP_LABELS,
      medianMs: median(runsMs),
      p95Ms: percentile(runsMs, 95),
      coldMs: runs[0].ms,
      coldBaseCalls: runs[0].baseCalls,
      steadyBaseCalls: runs.length > 1 ? median(runs.slice(1).map((r) => r.baseCalls)) : runs[0].baseCalls,
      coldMeasureCalls: runs[0].measureCalls,
      steadyMeasureCalls: runs.length > 1 ? median(runs.slice(1).map((r) => r.measureCalls)) : runs[0].measureCalls,
      moduleStats: stats,
    };
  } finally {
    sim.close();
  }
}

// ── 4. GetWrapTextSize workload (v1.2 result-font cache) ────────────────────

function makeWrapSizeLabels() {
  const words = ['harbour', 'lantern', 'meadow', 'cobalt', 'velvet', 'orchard', 'signal', 'thicket', 'marble', 'quartz'];
  const labels = [];
  for (let i = 0; i < WRAP_SIZE_LABELS; i++) {
    const text = `Hint ${i}: ${words[i % words.length]} ${words[(i + 3) % words.length]} lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod`;
    labels.push({ text, width: 150 + (i % 4) * 20, maxLine: 50 });
  }
  return labels;
}

function fontSignature(fonts) {
  return fonts.join('|');
}

async function measureWrapSize(variant) {
  const sim = variant === 'bco' ? await bootBcoSim() : createSim({ withSdk: false });
  try {
    const { window: win } = sim;
    if (typeof win.GetWrapTextSize !== 'function') {
      return { variant, available: false };
    }
    const hooked =
      variant === 'bco'
        ? (win.BCO.getDiagnostics().hooks || []).some((h) => h.target === 'GetWrapTextSize')
        : false;
    const labels = makeWrapSizeLabels();
    const startFont = '36px Arial';
    sim.setMainCanvasFont(startFont);
    for (let w = 0; w < 3; w++) {
      for (let j = 0; j < 3; j++) {
        win.GetWrapTextSize(`warmup-${w}-${j} lorem ipsum dolor sit amet consectetur`, 120, 50);
        sim.setMainCanvasFont(startFont);
      }
    }
    const runs = [];
    let signature = '';
    for (let rep = 0; rep < MICRO_REPS; rep++) {
      const baseBefore = sim.state.getWrapTextSizeBaseCalls;
      const measureBefore = sim.state.measureTextCalls;
      const start = performance.now();
      const fonts = [];
      for (let frame = 0; frame < WRAP_SIZE_FRAMES; frame++) {
        for (const label of labels) {
          sim.setMainCanvasFont(startFont);
          win.GetWrapTextSize(label.text, label.width, label.maxLine);
          fonts.push(sim.mainCanvas.font);
        }
      }
      const ms = performance.now() - start;
      signature = fontSignature(fonts);
      runs.push({
        ms,
        baseCalls: sim.state.getWrapTextSizeBaseCalls - baseBefore,
        measureCalls: sim.state.measureTextCalls - measureBefore,
      });
    }
    const runsMs = runs.map((r) => r.ms);
    return {
      variant,
      available: true,
      hooked,
      runs: MICRO_REPS,
      calls: WRAP_SIZE_FRAMES * WRAP_SIZE_LABELS,
      medianMs: median(runsMs),
      p95Ms: percentile(runsMs, 95),
      coldBaseCalls: runs[0].baseCalls,
      steadyBaseCalls: runs.length > 1 ? median(runs.slice(1).map((r) => r.baseCalls)) : runs[0].baseCalls,
      coldMeasureCalls: runs[0].measureCalls,
      steadyMeasureCalls: runs.length > 1 ? median(runs.slice(1).map((r) => r.measureCalls)) : runs[0].measureCalls,
      signature,
    };
  } finally {
    sim.close();
  }
}

// ── 5. Idle ServerSendQueueProcess workload ─────────────────────────────────

async function measureIdlePump(variant) {
  let sim;
  if (variant === 'bco') sim = await bootBcoSim();
  else if (variant === 'sdk-noop') sim = createPassThroughSim('ServerSendQueueProcess');
  else sim = createSim({ withSdk: false });
  try {
    const { window: win } = sim;
    const runs = [];
    for (let rep = 0; rep < MICRO_REPS; rep++) {
      sim.state.serverQueueProcessCalls = 0;
      const start = performance.now();
      for (let i = 0; i < IDLE_FRAMES; i++) win.ServerSendQueueProcess();
      runs.push({ ms: performance.now() - start, baseCalls: sim.state.serverQueueProcessCalls });
    }
    const runsMs = runs.map((r) => r.ms);
    return {
      variant,
      frames: IDLE_FRAMES,
      runs: MICRO_REPS,
      medianMs: median(runsMs),
      p95Ms: percentile(runsMs, 95),
      medianUsPerFrame: (median(runsMs) * 1000) / IDLE_FRAMES,
      baseCallsPerRun: runs.map((r) => r.baseCalls),
    };
  } finally {
    sim.close();
  }
}

// ── 6. Simulated room-entry / transition cycles ─────────────────────────────

async function runRoomCyclesOnce(variant) {
  const sim = variant === 'bco' ? await bootBcoSim() : createSim({ withSdk: false });
  try {
    const { window: win } = sim;
    const characters = win.ChatRoomCharacter.slice();
    let messageCounter = 0;
    const start = performance.now();
    for (let cycle = 0; cycle < ROOM_CYCLES; cycle++) {
      const sep = sim.addRoomSeparator(`Room${cycle}`);
      for (let i = 0; i < ROOM_MESSAGES; i++) {
        sendFrom(sim, i % 2 ? BOB_MEMBER_NUMBER : ALICE_MEMBER_NUMBER, `room ${cycle} msg ${i}`, `r${cycle}-${messageCounter++}`);
      }
      sim.collapseSeparator(sep);
      for (let i = 0; i < 10; i++) {
        sendFrom(sim, ALICE_MEMBER_NUMBER, `room ${cycle} collapsed ${i}`, `r${cycle}-col-${i}`);
      }
      sendFrom(sim, PLAYER_MEMBER_NUMBER, `player uncollapse ${cycle}`, `r${cycle}-player`);
      win.ChatRoomLeave();
      win.ChatRoomData = { Name: 'SimRoom', Character: [] };
      win.ChatRoomCharacter = characters.slice();
      win.ChatRoomDrawFocusList = [];
      win.ChatRoomTargetMemberNumber = -1;
    }
    const totalMs = performance.now() - start;
    return {
      variant,
      totalMs,
      cycles: ROOM_CYCLES,
      messagesPerCycle: ROOM_MESSAGES + 11,
      rendered: sim.countRenderedMessages(),
      chatNodes: sim.chatLogNodeCount(),
      archiveEntries: variant === 'bco' ? sim.moduleStats('chat-retention')?.archiveSize ?? null : null,
      cacheClears: { ...sim.state.cacheClears },
      deletedOnline: sim.state.deletedOnline,
      leaves: sim.state.leaves,
      restored: sim.restoredMessages().length,
      retired: variant === 'bco' ? sim.moduleStats('chat-retention')?.retired ?? null : null,
    };
  } finally {
    sim.close();
  }
}

async function measureRoomCycles(variant) {
  const runs = [];
  for (let rep = 0; rep < CHAT_REPS; rep++) runs.push(await runRoomCyclesOnce(variant));
  const last = runs[runs.length - 1];
  const totals = runs.map((r) => r.totalMs);
  return {
    ...last,
    runs: CHAT_REPS,
    medianMs: median(totals),
    minMs: Math.min(...totals),
    maxMs: Math.max(...totals),
    perCycleMs: median(totals) / ROOM_CYCLES,
  };
}

// ── 7. Accelerated long-session simulation ──────────────────────────────────

async function runLongSession(variant) {
  const sim = variant === 'bco' ? await bootBcoSim() : createSim({ withSdk: false });
  try {
    const { window: win } = sim;
    const characters = win.ChatRoomCharacter.slice();
    const snapshots = [];
    let msgIndex = 0;
    const start = performance.now();
    for (let cycle = 0; cycle < SESSION_CYCLES; cycle++) {
      // Outbound chat + server echoes (keeps echo tracking and rate-limit queue active).
      sim.advanceRateLimitWindow();
      const emittedBefore = sim.state.emitted.length;
      for (let j = 0; j < 6; j++) {
        win.ServerSend('ChatRoomChat', { Content: `out ${cycle}-${j}`, Type: 'Chat', Dictionary: [] });
      }
      const fresh = sim.state.emitted.slice(emittedBefore);
      for (let j = 0; j < fresh.length; j++) {
        // Leave one pending on even cycles; echo the rest.
        if (cycle % 2 === 0 && j === fresh.length - 1) continue;
        sim.receiveServerEcho(fresh[j].args[0]);
      }

      // Canvas wrap workload (fills and rotates the bounded wrap cache over the session).
      for (let w = 0; w < 30; w++) {
        win.fragmentText(`session ${cycle} wrap ${w} lorem ipsum dolor sit amet consectetur adipiscing elit`, 140 + (w % 5) * 10);
      }

      // Room activity: separator, collapsed burst, uncollapse, more messages.
      const sep = sim.addRoomSeparator(`Session${cycle}`);
      sim.collapseSeparator(sep);
      const collapsedCount = Math.floor(SESSION_MESSAGES / 3);
      const types = ['Chat', 'Emote', 'Whisper'];
      for (let i = 0; i < collapsedCount; i++) {
        sendFrom(sim, i % 2 ? BOB_MEMBER_NUMBER : ALICE_MEMBER_NUMBER, `session ${cycle} collapsed ${i} ${CHAT_TEXT}`, `s-${msgIndex++}`, {
          type: types[i % types.length],
          target: types[i % types.length] === 'Whisper' ? PLAYER_MEMBER_NUMBER : undefined,
        });
      }
      sendFrom(sim, PLAYER_MEMBER_NUMBER, `player uncollapse ${cycle}`, `s-player-${cycle}`);
      for (let i = collapsedCount; i < SESSION_MESSAGES; i++) {
        sendFrom(sim, i % 2 ? BOB_MEMBER_NUMBER : ALICE_MEMBER_NUMBER, `session ${cycle} msg ${i} ${CHAT_TEXT}`, `s-${msgIndex++}`, {
          type: types[i % types.length],
          target: types[i % types.length] === 'Whisper' ? PLAYER_MEMBER_NUMBER : undefined,
        });
      }

      if (cycle % 3 === 2) {
        win.ChatRoomLeave();
        win.ChatRoomData = { Name: 'SimRoom', Character: [] };
        win.ChatRoomCharacter = characters.slice();
        win.ChatRoomDrawFocusList = [];
        win.ChatRoomTargetMemberNumber = -1;
      }

      if (HAS_GC) global.gc();
      const heapMB = HAS_GC ? round(process.memoryUsage().heapUsed / (1024 * 1024), 2) : null;
      const diag = variant === 'bco' ? win.BCO.getDiagnostics() : null;
      snapshots.push({
        cycle,
        heapMB,
        nodes: sim.chatLogNodeCount(),
        rendered: sim.countRenderedMessages(),
        archive: variant === 'bco' ? sim.moduleStats('chat-retention')?.archiveSize ?? null : null,
        wrapCache: variant === 'bco' ? sim.moduleStats('rendering-text')?.cacheSize ?? null : null,
        pending: variant === 'bco' ? noteOf(sim, 'net.chat.pending') ?? null : null,
        hooks: diag ? diag.hooks.length : null,
        counterKeys: diag ? Object.keys(diag.diagnostics.counters).length : null,
        events: diag ? diag.diagnostics.events.length : null,
        confirmed: diag ? diag.diagnostics.counters['net.chat.confirmed'] || 0 : null,
        unconfirmed: diag ? diag.diagnostics.counters['net.chat.unconfirmed'] || 0 : null,
        archiveEvicted: diag ? diag.diagnostics.counters['chat.archiveEvicted'] || 0 : null,
        memoClears: sim.state.cacheClears.extendedItemRequirement,
      });
    }
    const totalMs = performance.now() - start;
    const finalSnapshot = snapshots[snapshots.length - 1];
    const first = snapshots[0];
    const bounded = {
      maxRendered: Math.max(...snapshots.map((s) => s.rendered)),
      maxNodes: Math.max(...snapshots.map((s) => s.nodes)),
      maxArchive: snapshots.some((s) => s.archive != null) ? Math.max(...snapshots.map((s) => s.archive ?? 0)) : null,
      maxWrapCache: snapshots.some((s) => s.wrapCache != null) ? Math.max(...snapshots.map((s) => s.wrapCache ?? 0)) : null,
      maxPending: snapshots.some((s) => s.pending != null) ? Math.max(...snapshots.map((s) => s.pending ?? 0)) : null,
      hookCounts: [...new Set(snapshots.map((s) => s.hooks).filter((h) => h != null))],
      maxCounterKeys: snapshots.some((s) => s.counterKeys != null) ? Math.max(...snapshots.map((s) => s.counterKeys ?? 0)) : null,
      maxEvents: snapshots.some((s) => s.events != null) ? Math.max(...snapshots.map((s) => s.events ?? 0)) : null,
    };
    return {
      variant,
      cycles: SESSION_CYCLES,
      messagesPerCycle: SESSION_MESSAGES,
      totalMs,
      snapshots,
      first,
      final: finalSnapshot,
      bounded,
      confirmed: finalSnapshot.confirmed || 0,
      unconfirmed: finalSnapshot.unconfirmed || 0,
    };
  } finally {
    sim.close();
  }
}

// ── 8. Correctness / compatibility checks ────────────────────────────────────

async function runIntegrityChecks() {
  const checks = [];
  const add = (name, pass, detail = '') => checks.push({ name, pass: !!pass, detail: String(detail) });

  // SDK registration, hook registry, startup line, diagnostics bounds.
  {
    const sim = await bootBcoSim();
    try {
      const diag = sim.window.BCO.getDiagnostics();
      const patching = sim.window.bcModSdk.getPatchingInfo();
      const bcoMods = sim.window.bcModSdk.getModsInfo().filter((m) => m.name === 'BCO');
      const patchedTargets = [...patching.values()].filter((info) => info.patchedByMods.length > 0);
      const targets = diag.hooks.map((h) => h.target);
      add('One BCO Mod SDK registration', bcoMods.length === 1, `${bcoMods.length} registration(s)`);
      add('No direct function patches (patchFunction unused)', patchedTargets.length === 0, `${patchedTargets.length} patched target(s)`);
      add(
        'v1.4 hook registry contains all 18 required targets',
        REQUIRED_HOOK_TARGETS.length === 18 &&
          targets.length === 18 &&
          REQUIRED_HOOK_TARGETS.every((target) => targets.includes(target)),
        `${targets.length} hook(s): ${targets.join(', ')}`,
      );
      const moduleIds = diag.modules.map((m) => m.id);
      add(
        'v1.4 module registry has 9 active modules including menu-cache, menu-preload and warmup',
        diag.modules.length === 9 &&
          diag.modules.every((m) => m.status === 'active') &&
          moduleIds.includes('menu-cache') &&
          moduleIds.includes('menu-preload') &&
          moduleIds.includes('warmup'),
        `${diag.modules.length} module(s): ${moduleIds.join(', ')}`,
      );
      add(
        'menu-cache owns the three menu hooks and warmup owns the observational DialogInventoryBuild hook',
        ['AssetGetAllAppearanceForCharacter', 'DialogInventorySort', 'InventoryReplaceAppearance'].every((target) =>
          diag.hooks.some((h) => h.target === target && h.module === 'menu-cache' && h.priority === 0),
        ) &&
          diag.hooks.some(
            (h) => h.target === 'DialogInventoryBuild' && h.module === 'warmup' && h.priority === 0,
          ),
        diag.hooks
          .filter((h) =>
            ['AssetGetAllAppearanceForCharacter', 'DialogInventorySort', 'InventoryReplaceAppearance', 'DialogInventoryBuild'].includes(
              h.target,
            ),
          )
          .map((h) => `${h.target}@${h.priority}:${h.module}`)
          .join(', '),
      );
      const caches = diag.caches;
      const cacheCategoryIds = caches && Array.isArray(caches.categories) ? caches.categories.map((c) => c.id) : [];
      const cacheIds = caches
        ? caches.categories.flatMap((c) => (c.caches || []).map((cache) => cache.id))
        : [];
      add(
        'Cache manager snapshot has five categories, consistent totals and registered v1.4 caches',
        !!caches &&
          caches.budgetBytes === BCO_LIMITS.CACHE_BUDGET_BYTES &&
          cacheCategoryIds.join(',') === 'menu,appearance,text,images,warmup' &&
          caches.categories.reduce((sum, c) => sum + c.bytes, 0) === caches.totalBytes &&
          ['rendering-text.wrap', 'rendering-text.wrapSize', 'menu-cache.appearance', 'menu-cache.replaceAppearance', 'image-warm.images'].every(
            (id) => cacheIds.includes(id),
          ),
        caches
          ? `budget=${caches.budgetBytes}, total=${caches.totalBytes}, caches=${cacheIds.join(', ')}`
          : 'missing getDiagnostics().caches snapshot',
      );
      add(
        'v1.4 bounded cache limits and cache bytes are active',
        BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES === 2048 &&
          BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES === 2048 &&
          BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES === 16 &&
          BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD === 27 &&
          caches.totalBytes <= caches.budgetBytes,
        `wrap=${BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES}, wrapSize=${BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES}, appearance=${BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES}, imageWarmPerBuild=${BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD}`,
      );
      add('ChatRoomSendChat is not hooked by BCO', !targets.includes('ChatRoomSendChat'), 'sent-history trim removed');
      add(
        'GetWrapTextSize is hooked by rendering-text',
        diag.hooks.some((h) => h.target === 'GetWrapTextSize' && h.module === 'rendering-text'),
        targets.includes('GetWrapTextSize')
          ? `hooked by ${diag.hooks.find((h) => h.target === 'GetWrapTextSize')?.module}`
          : 'not hooked in this build',
      );
      add('No duplicate hook targets', new Set(targets).size === targets.length, `${targets.length} unique target(s)`);
      const startupLines = sim.capture.info.filter((line) => line.includes('[BCO]'));
      add('Exactly one startup info line', startupLines.length === 1, startupLines[0] || '');
      add(
        'No BCO errors, window errors or alerts',
        bcoErrorLines(sim).length === 0 && sim.capture.windowErrors.length === 0 && sim.capture.alerts.length === 0,
        `errors=${bcoErrorLines(sim).length}, windowErrors=${sim.capture.windowErrors.length}, alerts=${sim.capture.alerts.length}`,
      );
      add(
        'Diagnostics stay within key/event budgets',
        Object.keys(countersOf(sim)).length <= BCO_LIMITS.DIAGNOSTIC_KEYS &&
          sim.diagnostics().diagnostics.events.length <= BCO_LIMITS.DIAGNOSTIC_EVENTS,
        `${Object.keys(countersOf(sim)).length}/${BCO_LIMITS.DIAGNOSTIC_KEYS} keys, ${sim.diagnostics().diagnostics.events.length}/${BCO_LIMITS.DIAGNOSTIC_EVENTS} events`,
      );
    } finally {
      sim.close();
    }
  }

  // ChatRoomLastMessage must not be trimmed (R135 auto-punish items rely on its length).
  {
    const sim = await bootBcoSim();
    try {
      const { window: win, document: doc } = sim;
      const input = doc.getElementById('InputChat');
      for (let i = 0; i < 250; i++) {
        input.value = `hist-${i}`;
        win.ChatRoomSendChat();
      }
      const history = win.ChatRoomLastMessage;
      const lastLen = history.length;
      input.value = 'auto-punish speech';
      win.ChatRoomSendChat();
      const recallInput = doc.getElementById('InputChat');
      win.ChatRoomScrollHistory(true);
      const recalled = recallInput.value;
      add(
        'ChatRoomLastMessage is not trimmed past 200 entries',
        history.length === 252 && history[1] === 'hist-0' && history[250] === 'hist-249',
        `length=${history.length} (expected 252), index=${win.ChatRoomLastMessageIndex}`,
      );
      add(
        'Auto-punish-style speech length check still changes',
        history.length === lastLen + 1 && history[history.length - 1] === 'auto-punish speech',
        `lastLen ${lastLen} -> ${history.length}, last=${JSON.stringify(history[history.length - 1])}`,
      );
      add('PageUp recall reaches the newest sent message', recalled === 'auto-punish speech', `InputChat=${JSON.stringify(recalled)}`);
      add('No BCO errors during history sends', bcoErrorLines(sim).length === 0, `${bcoErrorLines(sim).length} error line(s)`);
    } finally {
      sim.close();
    }
  }

  // Archive bounds/order and duplicate-id lookup (v1.2 ring/eviction).
  {
    const sim = await bootBcoSim();
    try {
      const { window: win } = sim;
      for (let i = 0; i < 400; i++) sendFrom(sim, ALICE_MEMBER_NUMBER, `dup ${i}`, 'dup');
      for (let i = 0; i < 50; i++) sendFrom(sim, BOB_MEMBER_NUMBER, `unique ${i}`, `uniq-${i}`);
      const stats = sim.moduleStats('chat-retention');
      const dup = win.ChatRoomMessageGetById('dup');
      add(
        'Chat active window stays at 50 rendered messages',
        sim.countRenderedMessages() === BCO_LIMITS.CHAT_ACTIVE_MESSAGES,
        `rendered=${sim.countRenderedMessages()}`,
      );
      add(
        'Chat archive stays at its 300-record bound',
        stats.archiveSize === BCO_LIMITS.CHAT_ARCHIVE_ENTRIES && sim.chatLogNodeCount() <= 310,
        `archive=${stats.archiveSize}, DOM nodes=${sim.chatLogNodeCount()}`,
      );
      add(
        'Newest duplicate msgId lookup still resolves after ring eviction',
        !!dup && dup.textContent.includes('dup 399'),
        dup ? dup.textContent.slice(0, 40) : 'null',
      );
    } finally {
      sim.close();
    }
  }

  // Traffic parity: identical outbound payload count/order/queue as baseline, nothing extra on reconnect.
  {
    const base = createSim({ withSdk: false });
    const bco = await bootBcoSim();
    try {
      for (let i = 0; i < 20; i++) {
        base.window.ServerSend('ChatRoomChat', { Content: `traffic-${i}`, Type: 'Chat', Dictionary: [] });
        bco.window.ServerSend('ChatRoomChat', { Content: `traffic-${i}`, Type: 'Chat', Dictionary: [] });
      }
      const baseContents = base.state.emitted.map((item) => item.args[0].Content);
      const bcoContents = bco.state.emitted.map((item) => item.args[0].Content);
      add(
        'Outbound traffic is identical to baseline (no resend/duplicate/reorder)',
        baseContents.length === bcoContents.length && baseContents.join('|') === bcoContents.join('|') && base.window.ServerSendRateLimitQueue.length === bco.window.ServerSendRateLimitQueue.length,
        `emitted ${baseContents.length} vs ${bcoContents.length}; queued ${base.window.ServerSendRateLimitQueue.length} vs ${bco.window.ServerSendRateLimitQueue.length}`,
      );
      const beforeReconnect = bco.state.emitted.length;
      bco.window.ServerConnect();
      add(
        'Reconnect does not send or resend any message',
        bco.state.emitted.length === beforeReconnect && bco.window.ServerSendRateLimitQueue.length === base.window.ServerSendRateLimitQueue.length,
        `emitted ${beforeReconnect} -> ${bco.state.emitted.length}`,
      );
    } finally {
      base.close();
      bco.close();
    }
  }

  // Dispose removes hooks, stops runtime skip and releases pending references.
  {
    const sim = await bootBcoSim();
    try {
      const { window: win } = sim;
      win.ServerSend('ChatRoomChat', { Content: 'pending-dispose', Type: 'Chat', Dictionary: [] });
      const pendingBefore = noteOf(sim, 'net.chat.pending') || 0;
      win.BCO.dispose();
      sim.state.serverQueueProcessCalls = 0;
      for (let i = 0; i < 5; i++) win.ServerSendQueueProcess();
      const hooksLeft = [...win.bcModSdk.getPatchingInfo().values()].filter((info) => info.hookedByMods.includes('BCO')).length;
      add(
        'dispose() removes all BCO hooks and restores the base pump',
        win.BCO.status === 'disposed' && hooksLeft === 0 && sim.state.serverQueueProcessCalls === 5,
        `status=${win.BCO.status}, hooksLeft=${hooksLeft}, basePumps=${sim.state.serverQueueProcessCalls}/5`,
      );
      add(
        'dispose() releases pending chat references',
        (noteOf(sim, 'net.chat.pending') || 0) === 0,
        `pending ${pendingBefore} -> ${noteOf(sim, 'net.chat.pending')}`,
      );
    } finally {
      sim.close();
    }
  }

  return checks;
}

// ── 9. Micro-profile of DOM work that dominated v1.1 overhead ───────────────

function runDomMicroProfile() {
  const sim = createSim({ withSdk: false });
  try {
    const { window: win, document: doc } = sim;
    for (let i = 0; i < 50; i++) sendFrom(sim, ALICE_MEMBER_NUMBER, `micro ${i} ${CHAT_TEXT}`, `micro-${i}`);
    const chatLog = doc.getElementById('TextAreaChatLog');
    const sep = sim.addRoomSeparator('Micro');
    const collapseButton = sep.querySelector('.chat-room-sep-collapse');
    const loops = 5000;
    let sink = 0;

    let start = performance.now();
    for (let r = 0; r < loops; r++) {
      for (let i = 0; i < chatLog.children.length; i++) {
        const el = chatLog.children[i];
        if (el.classList.contains('chat-room-sep')) continue;
        if (!el.classList.contains('ChatMessage')) continue;
        if (el.getAttribute('data-bco-restored') === 'true') continue;
        if (el.classList.contains('bco-restored-message')) continue;
        sink += 1;
      }
    }
    const classListScanMs = performance.now() - start;

    start = performance.now();
    for (let r = 0; r < loops; r++) {
      const n = chatLog.children.length;
      for (let i = 0; i < n; i++) {
        const el = chatLog.children[i];
        const cls = el.className;
        if (typeof cls === 'string' && cls.indexOf('chat-room-sep') !== -1) continue;
        sink += 1;
      }
    }
    const classNameScanMs = performance.now() - start;

    start = performance.now();
    for (let r = 0; r < loops; r++) {
      const button = sep.querySelector('.chat-room-sep-collapse');
      if (button && button.getAttribute('aria-expanded') === 'false') sink += 1;
    }
    const querySelectorCollapseMs = performance.now() - start;

    start = performance.now();
    for (let r = 0; r < loops; r++) {
      if (collapseButton.getAttribute('aria-expanded') === 'false') sink += 1;
    }
    const cachedButtonMs = performance.now() - start;

    const sample = chatLog.lastElementChild;
    start = performance.now();
    for (let r = 0; r < 3000; r++) {
      const id = sample.querySelector('[msgid]');
      const content = sample.querySelectorAll('.chat-room-message-content');
      const names = sample.querySelectorAll('.ChatMessageName');
      sink += (id ? 1 : 0) + content.length + names.length;
    }
    const selectorExtractMs = performance.now() - start;

    start = performance.now();
    for (let r = 0; r < 3000; r++) {
      const contents = sample.getElementsByClassName('chat-room-message-content');
      const names = sample.getElementsByClassName('ChatMessageName');
      const content = contents.length ? contents[contents.length - 1] : null;
      const id = content ? content.getAttribute('msgid') : null;
      sink += (id ? 1 : 0) + names.length;
    }
    const classCollectionExtractMs = performance.now() - start;

    void win;
    return {
      loops,
      classListScanMs,
      classNameScanMs,
      querySelectorCollapseMs,
      cachedButtonMs,
      selectorExtractMs,
      classCollectionExtractMs,
      sink,
    };
  } finally {
    sim.close();
  }
}

// ── Report ──────────────────────────────────────────────────────────────────

function buildReport(data) {
  const {
    startedAt,
    artifact,
    git,
    browser,
    liveSmoke,
    chatRows,
    noopChatRow,
    collapsedRows,
    wrapRows,
    wrapSizeRows,
    idleRows,
    roomRows,
    sessionBco,
    sessionBase,
    integrity,
    micro,
  } = data;
  const L = [];
  const push = (...lines) => L.push(...lines);
  const chatBy = (variant, n) => chatRows.find((row) => row.variant === variant && row.n === n);
  const collapsedBy = (variant) => collapsedRows.find((r) => r.variant === variant);
  const wrapBy = (variant) => wrapRows.find((r) => r.variant === variant);
  const wrapSizeBy = (variant) => wrapSizeRows.find((r) => r.variant === variant);
  const idleBy = (variant) => idleRows.find((r) => r.variant === variant);
  const roomBy = (variant) => roomRows.find((r) => r.variant === variant);
  const baseB = collapsedBy('baseline');
  const bcoB = collapsedBy('bco');
  const baseW = wrapBy('baseline');
  const bcoW = wrapBy('bco');
  const baseWS = wrapSizeBy('baseline');
  const bcoWS = wrapSizeBy('bco');
  const baseI = idleBy('baseline');
  const bcoI = idleBy('bco');
  const noopI = idleBy('sdk-noop');
  const baseR = roomBy('baseline');
  const bcoR = roomBy('bco');
  const draft =
    artifact.version !== BCO_VERSION ||
    pkg.version !== artifact.version ||
    artifact.usingOverride;

  push('# BCO v1.4 benchmark report', '');
  push(`Generated by \`scripts/benchmark-v14-report.mjs\` on ${startedAt.toISOString()}.`, '');
  push(
    `Artifact: \`${artifact.label}\` — version \`${artifact.version ?? 'unknown'}\`, ${artifact.bytes} bytes, sha256 \`${artifact.sha256}\`. Package version \`${pkg.version}\`; source constant \`${BCO_VERSION}\`; modules in artifact: ${data.moduleIds.join(', ')}.`,
    '',
  );
  if (draft) {
    push(
      '**DRAFT / WRONG ARTIFACT WARNING:** this run used ' +
        (artifact.usingOverride ? 'a development override bundle' : `an artifact reporting version ${artifact.version}`) +
        ` while the source expects ${BCO_VERSION}. Rebuild with \`npm run build\` and re-run this script (after \`npm run benchmark:browser\`) for final v1.4 numbers.`,
      '',
    );
  }
  push(
    'Numbers below are from the JSDOM simulation unless explicitly marked otherwise. They are not live Bondage Club frame times, FPS or heap measurements.',
    '',
  );

  // 1
  push('## 1. Exact BCO version and commit', '');
  push(`- BCO version (source constant): \`${BCO_VERSION}\`; package.json: \`${pkg.version}\`; artifact header: \`${artifact.version ?? 'missing'}\`.`);
  push(`- Artifact: \`${artifact.label}\`, ${artifact.bytes} bytes, sha256 \`${artifact.sha256}\`.`);
  push(`- Git HEAD at generation: \`${git.head ?? 'unavailable'}\` (branch \`${git.branch ?? 'unknown'}\`, working tree ${git.dirty ? '**dirty**' : 'clean'}).`);
  if (git.dirty) {
    push('- The working tree had uncommitted changes when this report was generated. The release commit that contains this artifact and report is the authoritative commit; verify its artifact sha256 matches the value above.');
  }
  push(`- Generated (UTC): ${startedAt.toISOString()}.`, '');

  // 2
  push('## 2. Game version', '');
  push('- Target: Bondage Club **R135** (live), master source R136Alpha1.');
  push('- Game-bundled official Mod SDK: **v1.2.0** (`window.bcModSdk`, `apiVersion === 1`). BCO never bundles an SDK copy.');
  push('- The JSDOM simulation (`tests/helpers/bc-chat-sim.js`) models the inspected R135 chat, separator, reply, wrap, memo-cache and server-queue behaviour. It is not the game.', '');

  // 3
  push('## 3. Browser', '');
  push('- JSDOM workloads below run in Node.js (V8), not a browser engine.');
  push(`- Headless browser layout proxy: ${browser?.browser ?? 'benchmarks/browser-results.md not present (run `npm run benchmark:browser`)'}.`);
  push(`- Browser proxy generated: ${browser?.generated ?? 'n/a'}; logical cores: ${browser?.cores ?? 'n/a'}.`);
  push('- No logged-in live browser gameplay session was run for this report. The separate headless R135 v1.3-vs-v1.4 comparison with a synthetic player (not signed in) is recorded in `benchmarks/v1.4-live-results.md`; it is not logged-in gameplay.', '');

  // 4
  push('## 4. Hardware and test environment', '');
  push(`- CPU: ${data.cpuModel || 'n/a'}; logical cores: ${data.logicalCores}; total memory: ${data.totalMemGB} GB.`);
  push(`- Platform: ${process.platform} ${process.arch}; Node.js: ${process.version}; jsdom: ${JSDOM_VERSION}; heap probe: ${HAS_GC ? 'enabled (`--expose-gc`)' : 'disabled (run with `node --expose-gc`)'}.`);
  push('- Timings are wall-clock `performance.now()` in one Node process; other CPU load on the machine, JIT warm-up and GC add noise. Compare variants within the same run only.');
  push(`- BCO limits in source: active chat ${BCO_LIMITS.CHAT_ACTIVE_MESSAGES}, archive ${BCO_LIMITS.CHAT_ARCHIVE_ENTRIES}, search results ${BCO_LIMITS.CHAT_SEARCH_RESULTS}, restore ${BCO_LIMITS.CHAT_RESTORE_VISIBLE_MS} ms, wrap cache ${BCO_LIMITS.RENDER_TEXT_CACHE_ENTRIES}, wrap-size cache ${BCO_LIMITS.RENDER_WRAP_SIZE_CACHE_ENTRIES}, pending echo ${BCO_LIMITS.NET_PENDING_CHAT_MAX} / TTL ${BCO_LIMITS.NET_PENDING_CHAT_TTL_MS} ms, menu appearance cache ${BCO_LIMITS.MENU_APPEARANCE_CACHE_ENTRIES}, preload start delay ${BCO_LIMITS.MENU_PRELOAD_START_DELAY_MS} ms, idle timeout ${BCO_LIMITS.MENU_PRELOAD_IDLE_TIMEOUT_MS} ms, busy retry ${BCO_LIMITS.MENU_PRELOAD_BUSY_RETRY_MS} ms, soft cache budget ${BCO_LIMITS.CACHE_BUDGET_BYTES} bytes (menu ${BCO_LIMITS.CACHE_MENU_BUDGET_BYTES}, appearance ${BCO_LIMITS.CACHE_APPEARANCE_BUDGET_BYTES}, text ${BCO_LIMITS.CACHE_TEXT_BUDGET_BYTES}, images ${BCO_LIMITS.CACHE_IMAGE_BUDGET_BYTES}, warmup ${BCO_LIMITS.CACHE_WARMUP_BUDGET_BYTES}), image warm max entries ${BCO_LIMITS.IMAGE_WARM_MAX_ENTRIES} / pending ${BCO_LIMITS.IMAGE_WARM_MAX_PENDING} / per build ${BCO_LIMITS.IMAGE_WARM_MAX_PER_BUILD} / est. cap ${BCO_LIMITS.IMAGE_WARM_MAX_ESTIMATED_BYTES} bytes, diagnostics ${BCO_LIMITS.DIAGNOSTIC_KEYS} keys / ${BCO_LIMITS.DIAGNOSTIC_EVENTS} events.`, '');

  // Chat tables helper
  const chatHeaders = [
    'Messages',
    'Variant',
    'Median total (ms)',
    'Min–max (ms)',
    'Mean (ms/msg)',
    'Rendered',
    'Chat DOM nodes',
    'Archive records',
    'Heap delta (MB)',
    'Active lookup median / p95 (µs)',
    'Old/archived lookup median / p95 (µs)',
  ];
  const chatRow = (row) => [
    row.n,
    row.variant === 'baseline' ? 'Baseline (unbounded)' : row.variant === 'bco' ? 'BCO' : 'SDK pass-through',
    fmt(row.medianMs, 2),
    `${fmt(row.minMs, 2)}–${fmt(row.maxMs, 2)}`,
    fmt(row.meanMsPerMessage, 4),
    row.rendered,
    row.chatNodes,
    row.archiveEntries ?? 'n/a',
    HAS_GC ? fmt(row.heapDeltaMB, 2) : 'n/a',
    row.activeLookup ? `${fmt(row.activeLookup.medianUs, 2)} / ${fmt(row.activeLookup.p95Us, 2)}` : 'n/a',
    row.n < 100 ? 'n/a' : row.oldLookup ? `${fmt(row.oldLookup.medianUs, 2)} / ${fmt(row.oldLookup.p95Us, 2)}` : 'n/a',
  ];
  const baseChatRows = chatRows.filter((r) => r.variant === 'baseline');
  const bcoChatRows = chatRows.filter((r) => r.variant === 'bco');

  // 5
  push('## 5. Baseline results', '');
  push('Baseline = the same R135-faithful simulation without BCO and without the Mod SDK loaded.', '');
  push('### 5.1 JSDOM chat append (unbounded baseline)', '');
  push(mdTable(chatHeaders, baseChatRows.map(chatRow)), '');
  push(`### 5.2 Collapsed separator (${COLLAPSED_MESSAGES} messages in a collapsed section, baseline)`, '');
  push(
    mdTable(
      ['Variant', 'Median total (ms)', 'Min–max (ms)', 'Rendered', 'Hidden', 'Header counter', 'Restored nodes'],
      [[
        'Baseline (unbounded)',
        fmt(baseB.medianMs, 2),
        `${fmt(baseB.minMs, 2)}–${fmt(baseB.maxMs, 2)}`,
        baseB.rendered,
        baseB.hidden,
        baseB.header,
        baseB.restored,
      ]],
    ),
    '',
  );
  push(`### 5.3 fragmentText wrap (${WRAP_LABELS} labels × ${WRAP_FRAMES} frames = ${baseW.calls} calls per repetition; synthetic canvas measuring 7 px per character)`, '');
  push(
    mdTable(
      ['Variant', 'Median time (ms)', 'p95 (ms)', 'Cold ms', 'Cold base calls', 'Steady base calls (median)', 'Cold measureText calls', 'Steady measureText calls (median)'],
      [[
        'Baseline (no BCO)',
        fmt(baseW.medianMs, 2),
        fmt(baseW.p95Ms, 2),
        fmt(baseW.coldMs, 2),
        baseW.coldBaseCalls,
        baseW.steadyBaseCalls,
        baseW.coldMeasureCalls,
        baseW.steadyMeasureCalls,
      ]],
    ),
    '',
  );
  if (baseWS?.available) {
    push(`### 5.4 GetWrapTextSize workload (${WRAP_SIZE_LABELS} labels × ${WRAP_SIZE_FRAMES} frames = ${baseWS.calls} calls per repetition; no font shrink path needed)`, '');
    push(
      mdTable(
        ['Variant', 'Hooked', 'Median time (ms)', 'p95 (ms)', 'Cold base calls', 'Steady base calls (median)', 'Cold measureText calls', 'Steady measureText calls (median)'],
        [[
          'Baseline (no BCO)',
          'no',
          fmt(baseWS.medianMs, 2),
          fmt(baseWS.p95Ms, 2),
          baseWS.coldBaseCalls,
          baseWS.steadyBaseCalls,
          baseWS.coldMeasureCalls,
          baseWS.steadyMeasureCalls,
        ]],
      ),
      '',
    );
  } else {
    push('### 5.4 GetWrapTextSize workload', '', '`GetWrapTextSize` is not available in the simulation environment for this run.', '');
  }
  push(`### 5.5 Idle ServerSendQueueProcess (${IDLE_FRAMES} empty-queue calls per repetition)`, '');
  push(
    mdTable(
      ['Variant', 'Median time (ms)', 'p95 (ms)', 'Median µs per frame', 'Base function calls per repetition'],
      [['Baseline (no BCO)', fmt(baseI.medianMs, 2), fmt(baseI.p95Ms, 2), fmt(baseI.medianUsPerFrame, 3), baseI.baseCallsPerRun.join(', ')]],
    ),
    '',
  );
  push(`### 5.6 Simulated room transitions (${ROOM_CYCLES} cycles × ${baseR.messagesPerCycle} messages; separator + collapse/uncollapse + leave/re-enter; baseline)`, '');
  push(
    mdTable(
      ['Variant', 'Median total (ms)', 'Min–max (ms)', 'Median per cycle (ms)', 'Final rendered', 'Chat DOM nodes', 'Archive records'],
      [[
        'Baseline',
        fmt(baseR.medianMs, 2),
        `${fmt(baseR.minMs, 2)}–${fmt(baseR.maxMs, 2)}`,
        fmt(baseR.perCycleMs, 2),
        baseR.rendered,
        baseR.chatNodes,
        'n/a',
      ]],
    ),
    '',
  );

  // 6
  push('## 6. Updated results', '');
  push(`BCO = the built \`${artifact.label}\` loaded with the official Mod SDK v1.2.0 in the same simulation (run id ${data.runId}).`, '');
  push('### 6.1 JSDOM chat append (BCO)', '');
  push(mdTable(chatHeaders, bcoChatRows.map(chatRow)), '');
  push('### 6.2 Collapsed separator workload (BCO)', '');
  push(
    mdTable(
      ['Variant', 'Median total (ms)', 'Min–max (ms)', 'Rendered', 'Hidden', 'Header counter', 'Restored nodes', 'Archive records'],
      [[
        'BCO',
        fmt(bcoB.medianMs, 2),
        `${fmt(bcoB.minMs, 2)}–${fmt(bcoB.maxMs, 2)}`,
        bcoB.rendered,
        bcoB.hidden,
        bcoB.header,
        bcoB.restored,
        bcoB.archiveEntries ?? 'n/a',
      ]],
    ),
    '',
  );
  push('### 6.3 fragmentText wrap workload (BCO)', '');
  push(
    mdTable(
      ['Variant', 'Median time (ms)', 'p95 (ms)', 'Cold ms', 'Cold base calls', 'Steady base calls (median)', 'Cold measureText calls', 'Steady measureText calls (median)', 'Cache hits / misses', 'Cache size / limit'],
      [[
        'BCO',
        fmt(bcoW.medianMs, 2),
        fmt(bcoW.p95Ms, 2),
        fmt(bcoW.coldMs, 2),
        bcoW.coldBaseCalls,
        bcoW.steadyBaseCalls,
        bcoW.coldMeasureCalls,
        bcoW.steadyMeasureCalls,
        bcoW.moduleStats ? `${bcoW.moduleStats.hits ?? 'n/a'} / ${bcoW.moduleStats.misses ?? 'n/a'}` : 'n/a',
        bcoW.moduleStats ? `${bcoW.moduleStats.cacheSize ?? 'n/a'} / ${bcoW.moduleStats.cacheLimit ?? 'n/a'}` : 'n/a',
      ]],
    ),
    '',
  );
  if (bcoWS?.available) {
    push('### 6.4 GetWrapTextSize workload (BCO)', '');
    push(
      mdTable(
        ['Variant', 'Hooked', 'Median time (ms)', 'p95 (ms)', 'Cold base calls', 'Steady base calls (median)', 'Cold measureText calls', 'Steady measureText calls (median)', 'Output font signature matches baseline'],
        [[
          'BCO',
          bcoWS.hooked ? 'yes' : 'no',
          fmt(bcoWS.medianMs, 2),
          fmt(bcoWS.p95Ms, 2),
          bcoWS.coldBaseCalls,
          bcoWS.steadyBaseCalls,
          bcoWS.coldMeasureCalls,
          bcoWS.steadyMeasureCalls,
          bcoWS.signature === baseWS.signature ? 'yes' : 'NO',
        ]],
      ),
      '',
    );
  } else {
    push('### 6.4 GetWrapTextSize workload (BCO)', '', '`GetWrapTextSize` is not available in the simulation environment for this run.', '');
  }
  push('### 6.5 Idle ServerSendQueueProcess workload (BCO)', '');
  push(
    mdTable(
      ['Variant', 'Median time (ms)', 'p95 (ms)', 'Median µs per frame', 'Base function calls per repetition'],
      [['BCO', fmt(bcoI.medianMs, 2), fmt(bcoI.p95Ms, 2), fmt(bcoI.medianUsPerFrame, 3), bcoI.baseCallsPerRun.join(', ')]],
    ),
    '',
  );
  push(`### 6.6 Simulated room transitions (BCO, ${ROOM_CYCLES} cycles × ${bcoR.messagesPerCycle} messages)`, '');
  push(
    mdTable(
      ['Variant', 'Median total (ms)', 'Min–max (ms)', 'Median per cycle (ms)', 'Final rendered', 'Chat DOM nodes', 'Archive records', 'Leaves', 'Online chars cleaned', 'Memo-cache clears', 'Restored nodes'],
      [[
        'BCO',
        fmt(bcoR.medianMs, 2),
        `${fmt(bcoR.minMs, 2)}–${fmt(bcoR.maxMs, 2)}`,
        fmt(bcoR.perCycleMs, 2),
        bcoR.rendered,
        bcoR.chatNodes,
        bcoR.archiveEntries ?? 'n/a',
        bcoR.leaves,
        bcoR.deletedOnline,
        bcoR.cacheClears.extendedItemRequirement,
        bcoR.restored,
      ]],
    ),
    '',
  );

  // 7
  push('## 7. Methodology', '');
  push('Evidence classes, kept separate:', '');
  push('- **Static source analysis (not a runtime measurement):** R135 scripts (`/tmp` research copy), CRABS Stable and BCX master source were inspected for the functions BCO changes. Source facts are listed at the end of this report.');
  push('- **Unit and integration tests (simulated, JSDOM):** run separately with `npm run check`. They verify behaviour, ordering, separators, replies, wrap cache, networking diagnostics and hook ownership; they are not timing benchmarks.');
  push('- **Simulated workloads (this report):** JSDOM has no layout engine. Append timings cover message element creation, hook chains, BCO retention work and DOM insertion in JSDOM, excluding layout, paint, GPU, network and server time.');
  push('- **Headless browser layout proxy:** `scripts/benchmark-browser.mjs` measures a real Chromium layout engine on a Bondage-Club-like chat log. It does not load Bondage Club, its CSS, its Mod SDK or `dist/bco.user.js`; it isolates bounded vs unbounded chat DOM layout cost. Results are quoted below and in `benchmarks/browser-results.md`.');
  push('- **Live-game measurements:** none for v1.4 in this JSDOM report. No locked-in live FPS, frame-time, GPU, idle-CPU or heap profile was taken. The separate live R135 comparison note (headless Chrome, not logged in, synthetic player) covers only the v1.4 menu changes and startup/hook/cache observables; menu-specific microbenchmarks are in `benchmarks/v1.4-synthetic-results.md`.');
  push('- **Real addon installs:** no installed CRABS, BCX or BCTweaks session was run. Compatibility evidence is source inspection plus JSDOM simulations with CRABS/BCX-style hooks.', '');
  push('Workload details:', '');
  push(`- **Chat append:** fresh simulation per repetition; ${WARMUP} warm-up messages; timed loop of N \`sendMessage\` calls (element creation → display → hook chain → \`ChatRoomAppendChat\` → retention → DOM insert); median of ${CHAT_REPS} repetitions. Rendered messages = direct \`.ChatMessage\` children excluding separators; DOM nodes = element nodes inside \`#TextAreaChatLog\` including the log itself. Archive records come from the chat module stats. Heap delta (with \`--expose-gc\`) is a rough Node heap reading after forced GC.`);
  push(`- **Lookups:** \`ChatRoomMessageGetById\` for the active message at index N-5 and the older message at index N-80 (archived for BCO, still in the DOM for baseline); 5 warm-up calls, then ${LOOKUP_ITERATIONS} timed calls; median and nearest-rank p95 of per-call microseconds, median across repetitions.`);
  push(`- **Collapsed separator:** a real separator is created and collapsed through the simulation; ${COLLAPSED_MESSAGES} non-player messages are appended. The DOM intentionally keeps collapsed-section messages, so rendered count does not fall; time and exact counts are reported.`);
  push(`- **fragmentText wrap:** synthetic \`MainCanvas.measureText\` returns 7 px per character and counts calls; ${WRAP_LABELS} labels × ${WRAP_FRAMES} frames per repetition, ${MICRO_REPS} repetitions in one simulation; p95 is nearest-rank over repetitions. "Cold" is repetition 1; "steady" is the median of later repetitions. BCO's cache persists between repetitions, as in the game.`);
  push(`- **GetWrapTextSize:** R135-faithful simulation function; ${WRAP_SIZE_LABELS} labels × ${WRAP_SIZE_FRAMES} frames per repetition, starting font reset before each call; max line count 50 avoids the font-shrink recursion in the synthetic 7 px/character canvas. Report shows whether BCO hooks it and whether output fonts match baseline exactly.`);
  push(`- **Idle queue pump:** ${IDLE_FRAMES} consecutive \`ServerSendQueueProcess()\` calls with an empty queue, ${MICRO_REPS} repetitions; base invocations counted inside the simulated function. Baseline, a pass-through Mod SDK hook (no BCO) and BCO are measured in the same run.`);
  push(`- **Simulated room transitions:** ${ROOM_CYCLES} cycles per repetition; each cycle adds a room separator, appends ${ROOM_MESSAGES} messages, collapses the separator, appends 10 hidden messages, sends one player message (which uncollapses), calls \`ChatRoomLeave()\` and re-enters the simulated room. This measures simulation hooks and BCO cleanup cost only; it does not measure real room loading, network sync, layout or painting.`);
  push(`- **Accelerated long-session simulation:** ${SESSION_CYCLES} cycles × ${SESSION_MESSAGES} incoming messages plus 6 outbound chats with server echoes, 30 wrap calls and (every third cycle) a room leave/re-enter, in one JSDOM page per variant. Snapshots after each cycle record heap after forced GC (when enabled), DOM nodes, rendered messages, archive size, wrap-cache size, pending echo count, hook count, diagnostics counters/events and memo-cache clears. This is an accelerated simulation, **not** a real-time 15 min / 30 min / 1 h / 3 h / 6 h session.`);
  push(`- **Micro-profile:** ${micro.loops} iterations of direct-child scanning (classList vs className string), collapse-state reads (querySelector vs cached button attribute) and record extraction (selector queries vs getElementsByClassName) in the same JSDOM simulation; adapter micro-costs, not live browser costs.` );
  push(`- **Integrity checks:** black-box checks in the built userscript: SDK registration, hook registry, no \`patchFunction\`, no history trim, archive bound/duplicate lookup, traffic parity with baseline, reconnect no-resend and dispose cleanup.`, '');
  push('Browser proxy excerpt:', '');
  if (browser) {
    push(
      `Headless Chromium layout proxy result (\`benchmarks/browser-results.md\`, generated ${browser.generated ?? 'unknown date'}). It was produced by \`scripts/benchmark-browser.mjs\`; it is a layout proxy, not the game.`,
      '',
      browser.excerpt,
      '',
    );
  } else {
    push('No `benchmarks/browser-results.md` file was present. Run `npm run benchmark:browser` first.', '');
  }

  // 8
  push('## 8. Sample sizes', '');
  push(`- Chat append: sizes ${SIZES.join(', ')}; ${CHAT_REPS} repetitions per variant and size (fresh JSDOM per run); ${WARMUP} warm-up messages per run; ${LOOKUP_ITERATIONS} lookup iterations after 5 warm-ups.`);
  push(`- SDK pass-through append overhead: ${noopChatRow.n} messages; ${CHAT_REPS} repetitions; same warm-up.`);
  push(`- Collapsed separator: ${COLLAPSED_MESSAGES} messages; ${CHAT_REPS} repetitions per variant.`);
  push(`- fragmentText wrap: ${WRAP_LABELS} labels × ${WRAP_FRAMES} frames = ${bcoW.calls} calls per repetition; ${MICRO_REPS} repetitions per variant.`);
  if (baseWS?.available) push(`- GetWrapTextSize: ${WRAP_SIZE_LABELS} labels × ${WRAP_SIZE_FRAMES} frames = ${baseWS.calls} calls per repetition; ${MICRO_REPS} repetitions per variant.`);
  push(`- Idle queue pump: ${IDLE_FRAMES} frames per repetition; ${MICRO_REPS} repetitions per variant (3 variants).`);
  push(`- Room transitions: ${ROOM_CYCLES} cycles × ${bcoR.messagesPerCycle} messages = ${ROOM_CYCLES * bcoR.messagesPerCycle} messages per repetition; ${CHAT_REPS} repetitions per variant.`);
  push(`- Long-session simulation: ${SESSION_CYCLES} cycles per variant; 1 run each (accelerated simulation).`);
  push(`- Integrity checks: one or more fresh simulations per check; deterministic checks, no timing statistics.`, '');

  // 9
  push('## 9. Median and percentile values', '');
  push(`- Chat, collapsed, room-transition and pass-through overhead tables: median and min–max over ${CHAT_REPS} repetitions. ` + (CHAT_REPS < 5 ? 'With fewer than 5 samples, p95 across repetitions is not reported (too few samples); lookup p95 is computed over the 60 per-call samples inside each run and then median across runs.' : 'p95 across repetitions is computed where shown.'));
  push(`- Wrap, GetWrapTextSize, idle-pump tables: median and nearest-rank p95 over ${MICRO_REPS} repetitions.`);
  push('- Lookup columns: median and nearest-rank p95 of per-call microseconds (60 samples); the median across runs is shown.');
  push('- All timings are wall-clock `performance.now()` in Node.js/JSDOM; timer resolution, JIT warm-up and GC add noise. Treat small differences as noise.', '');

  // 10
  push('## 10. Memory results', '');
  push('### 10.1 JSDOM chat heap deltas', '');
  push(
    mdTable(
      ['Messages', 'Baseline heap delta (MB)', 'BCO heap delta (MB)', 'Baseline DOM nodes', 'BCO DOM nodes', 'BCO archive records'],
      SIZES.map((n) => {
        const b = chatBy('baseline', n);
        const c = chatBy('bco', n);
        return [n, HAS_GC ? fmt(b.heapDeltaMB, 2) : 'n/a', HAS_GC ? fmt(c.heapDeltaMB, 2) : 'n/a', b.chatNodes, c.chatNodes, c.archiveEntries ?? 'n/a'];
      }),
    ),
    '',
  );
  push('Heap deltas are rough Node/JSDOM readings after forced GC; negative values can occur when GC frees earlier allocations during the run. They are not live-game memory measurements.', '');
  push('### 10.2 Accelerated long-session trend (simulated)', '');
  push(
    mdTable(
      ['Cycle', 'Baseline heap (MB)', 'BCO heap (MB)', 'Baseline DOM nodes', 'BCO DOM nodes', 'BCO archive', 'BCO wrap cache', 'BCO pending', 'BCO hooks', 'BCO diag keys / events', 'BCO memo clears'],
      Array.from({ length: SESSION_CYCLES }, (_, i) => {
        const b = sessionBase.snapshots[i];
        const c = sessionBco.snapshots[i];
        return [
          i + 1,
          HAS_GC ? fmt(b.heapMB, 2) : 'n/a',
          HAS_GC ? fmt(c.heapMB, 2) : 'n/a',
          b.nodes,
          c.nodes,
          c.archive ?? 'n/a',
          c.wrapCache ?? 'n/a',
          c.pending ?? 'n/a',
          c.hooks ?? 'n/a',
          `${c.counterKeys ?? 'n/a'} / ${c.events ?? 'n/a'}`,
          c.memoClears,
        ];
      }),
    ),
    '',
  );
  push(
    `- BCO maxima across cycles: rendered ${sessionBco.bounded.maxRendered}, DOM nodes ${sessionBco.bounded.maxNodes}, archive ${sessionBco.bounded.maxArchive ?? 'n/a'}, wrap cache ${sessionBco.bounded.maxWrapCache ?? 'n/a'}, pending echo ${sessionBco.bounded.maxPending ?? 'n/a'}, hooks ${sessionBco.bounded.hookCounts.join('/') || 'n/a'}, diagnostic keys ${sessionBco.bounded.maxCounterKeys ?? 'n/a'}, diagnostic events ${sessionBco.bounded.maxEvents ?? 'n/a'}.`,
  );
  if (HAS_GC) {
    push(`- JSDOM heap (after GC): baseline first/last ${fmt(sessionBase.first.heapMB, 2)} / ${fmt(sessionBase.final.heapMB, 2)} MB; BCO first/last ${fmt(sessionBco.first.heapMB, 2)} / ${fmt(sessionBco.final.heapMB, 2)} MB. This is simulation heap in one Node process, not browser/game memory.`);
  } else {
    push('- Heap trend was not measured (run with `node --expose-gc`).');
  }
  push(`- Baseline DOM grew to ${sessionBase.final.nodes} nodes vs BCO ${sessionBco.final.nodes} nodes at the end of the simulated session. BCO sent ${sessionBco.confirmed} confirmed and counted ${sessionBco.unconfirmed} unconfirmed chat echo entries (bounded diagnostic tracking; no resend).`);
  push('- BCO releases room-scoped `Online-*` characters and pure memo caches on simulated room leave (memo clears shown above); image/audio/outfit caches are intentionally untouched.');
  push('- No live 6-hour heap profile or browser memory measurement exists; see section 17.', '');

  // 11
  push('## 11. Frame-time results', '');
  push('- **No live Bondage Club frame-time, FPS, GPU or idle-CPU measurement was taken.** No FPS numbers are fabricated or inferred from JSDOM timings.');
  push('- Measured proxy data that relates to per-frame or layout cost is reported only as such:');
  push(`  - Idle \`ServerSendQueueProcess\` per call: baseline ${fmt(baseI.medianUsPerFrame, 3)} µs/frame, SDK pass-through ${fmt(noopI.medianUsPerFrame, 3)} µs/frame, BCO ${fmt(bcoI.medianUsPerFrame, 3)} µs/frame (${IDLE_FRAMES} frames per repetition, JSDOM, empty queue). BCO base calls per repetition: ${bcoI.baseCallsPerRun.join(', ')}.`);
  push('  - Headless Chromium layout proxy append+autoscroll and resize relayout numbers are in the quoted `benchmarks/browser-results.md` excerpt in section 7. That proxy measures layout engine cost for bounded vs unbounded chat DOM and excludes the game and BCO script time; it is not an FPS measurement.');
  push('- `fragmentText` wrap timing (section 5.3/6.3) is a JSDOM microbenchmark of repeated wrap calls, not a frame-time profile.', '');

  // 12
  push('## 12. Chat results', '');
  push('Comparison (same-run JSDOM, medians):', '');
  for (const n of SIZES) {
    const b = chatBy('baseline', n);
    const c = chatBy('bco', n);
    push(
      `- **${n} messages:** append median ${fmt(b.medianMs, 1)} ms baseline vs ${fmt(c.medianMs, 1)} ms BCO (${fmt(c.medianMs / b.medianMs, 2)}×); rendered ${b.rendered} vs ${c.rendered}; DOM nodes ${b.chatNodes} vs ${c.chatNodes}; archive ${b.archiveEntries ?? 'n/a'} vs ${c.archiveEntries ?? 'n/a'}; active lookup median ${fmt(b.activeLookup?.medianUs, 2)} vs ${fmt(c.activeLookup?.medianUs, 2)} µs; old lookup median ${b.n < 100 ? 'n/a' : `${fmt(b.oldLookup?.medianUs, 2)} vs ${fmt(c.oldLookup?.medianUs, 2)} µs`}.`,
    );
  }
  push('');
  push(
    `- **Collapsed section (${COLLAPSED_MESSAGES} messages):** BCO ${fmt(bcoB.medianMs, 2)} ms vs baseline ${fmt(baseB.medianMs, 2)} ms (${fmt(bcoB.medianMs / baseB.medianMs, 2)}×). Both keep ${bcoB.rendered} messages, ${bcoB.hidden} hidden, header counter ${bcoB.header}, restored nodes ${bcoB.restored}; this DOM retention is intentional so uncollapse shows the original messages/listeners.`,
  );
  push(
    `- **fragmentText wrap:** base calls per repetition dropped from ${baseW.coldBaseCalls} (baseline) to ${bcoW.coldBaseCalls} cold and ${bcoW.steadyBaseCalls} steady for BCO; measureText calls from ${baseW.coldMeasureCalls} to ${bcoW.coldMeasureCalls} cold / ${bcoW.steadyMeasureCalls} steady; median time ${fmt(baseW.medianMs, 2)} vs ${fmt(bcoW.medianMs, 2)} ms.`,
  );
  if (bcoWS?.available) {
    const active = bcoWS.hooked;
    push(
      `- **GetWrapTextSize:** BCO ${active ? 'hooks' : 'does not hook'} \`GetWrapTextSize\` in this build; base calls ${baseWS.coldBaseCalls} baseline vs ${bcoWS.coldBaseCalls} cold / ${bcoWS.steadyBaseCalls} steady BCO; median time ${fmt(baseWS.medianMs, 2)} vs ${fmt(bcoWS.medianMs, 2)} ms; output font signatures ${bcoWS.signature === baseWS.signature ? 'match' : 'DIFFER'}.${active ? '' : ' Without a GetWrapTextSize hook, any lower BCO time here comes only from the separate fragmentText cache; no GetWrapTextSize speedup is claimed for this build.'}`,
    );
  }
  push(`- **Idle queue pump:** base calls per repetition ${baseI.baseCallsPerRun.join(', ')} baseline vs ${bcoI.baseCallsPerRun.join(', ')} BCO; median ${fmt(baseI.medianMs, 2)} ms vs ${fmt(bcoI.medianMs, 2)} ms.`);
  push(`- **History integrity:** ${integrityRow(integrity, 'ChatRoomLastMessage is not trimmed past 200 entries')}`, '');
  push('Correctness invariants are checked by the integration suite (50 active messages, 300 archived records, ordering, replies, collapsed counters/uncollapse, search, wrappers, archive ring) and by the integrity table in section 16.', '');

  // 13
  push('## 13. Room-entry results (simulated transitions)', '');
  push(`No live room-entry/network measurement was taken. The tables in sections 5.6 and 6.6 measure a JSDOM simulation of repeated room transitions (separator creation, collapse/uncollapse, ${ROOM_MESSAGES + 11} messages per cycle, \`ChatRoomLeave()\` and simulated re-entry).`, '');
  push(
    `- Baseline ${fmt(baseR.medianMs, 1)} ms total (${fmt(baseR.perCycleMs, 2)} ms/cycle), final rendered ${baseR.rendered}, DOM nodes ${baseR.chatNodes}.`,
  );
  push(
    `- BCO ${fmt(bcoR.medianMs, 1)} ms total (${fmt(bcoR.perCycleMs, 2)} ms/cycle; ${fmt(bcoR.medianMs / baseR.medianMs, 2)}× baseline), final rendered ${bcoR.rendered}, DOM nodes ${bcoR.chatNodes}, archive ${bcoR.archiveEntries ?? 'n/a'}, online characters cleaned ${bcoR.deletedOnline}, memo-cache clears ${bcoR.cacheClears.extendedItemRequirement}, restored nodes ${bcoR.restored}.`,
  );
  push('- The cleanup counters confirm room-leave cleanup still runs in every simulated transition; the timing is JSDOM hook/retention cost only and excludes real room loading, rendering, network sync and asset work. Do not treat it as live room-entry latency.', '');

  // 14
  push('## 14. BCO overhead', '');
  push('Measured BCO/SDK overhead in the same run:', '');
  push(
    mdTable(
      ['Overhead item', 'Measurement'],
      [
        ['SDK Mod SDK pass-through hook on ChatRoomAppendChat (no BCO)', `${fmt(noopChatRow.medianMs, 1)} ms vs ${fmt(chatBy('baseline', noopChatRow.n)?.medianMs, 1)} ms baseline at ${noopChatRow.n} messages (${fmt(noopChatRow.medianMs / chatBy('baseline', noopChatRow.n)?.medianMs, 2)}×); the SDK router + a pass-through hook adds little compared with retention logic`],
        ['SDK pass-through hook on ServerSendQueueProcess', `${fmt(noopI.medianUsPerFrame, 3)} µs/frame vs ${fmt(baseI.medianUsPerFrame, 3)} µs/frame baseline and ${fmt(bcoI.medianUsPerFrame, 3)} µs/frame BCO`],
        ['Pure-log chat append (BCO vs baseline)', `${fmt(chatBy('bco', SIZES[SIZES.length - 1])?.medianMs, 1)} ms vs ${fmt(chatBy('baseline', SIZES[SIZES.length - 1])?.medianMs, 1)} ms at ${SIZES[SIZES.length - 1]} messages (${fmt((chatBy('bco', SIZES[SIZES.length - 1])?.medianMs || 0) / (chatBy('baseline', SIZES[SIZES.length - 1])?.medianMs || 1), 2)}×); includes retention, archive, diagnostics and hook logic`],
        ['Collapsed protection (BCO vs baseline)', `${fmt(bcoB.medianMs, 1)} ms vs ${fmt(baseB.medianMs, 1)} ms at ${COLLAPSED_MESSAGES} hidden messages (${fmt(bcoB.medianMs / baseB.medianMs, 2)}×)`],
        ['Hook registry and modules', `${data.hookCount} hook(s) across ${data.moduleIds.length} active module(s); 1 Mod SDK registration; 0 direct patches`],
        ['Diagnostics bounds', `${data.diagKeyCount} counter key(s) and ${data.diagEventCount} event(s) after sample activity (caps ${BCO_LIMITS.DIAGNOSTIC_KEYS} keys / ${BCO_LIMITS.DIAGNOSTIC_EVENTS} events); no timers or polling loops`],
        ['Room-leave cleanup (simulated)', `${bcoR.leaves} leave(s) → ${bcoR.deletedOnline} online character entries released, ${bcoR.cacheClears.extendedItemRequirement} memo-cache clears (3 caches per leave)`],
        ['Memory bounds (long session)', `archive max ${sessionBco.bounded.maxArchive ?? 'n/a'}, wrap cache max ${sessionBco.bounded.maxWrapCache ?? 'n/a'}, pending echo max ${sessionBco.bounded.maxPending ?? 'n/a'}, hooks stable ${sessionBco.bounded.hookCounts.join('/')}`],
      ],
    ),
    '',
  );
  push('Independent DOM micro-profile (JSDOM, current run — explains where v1.1 retention overhead came from; adapter costs, not live browser costs):', '');
  push(
    mdTable(
      ['Micro operation', 'Iterations', 'Time (ms)'],
      [
        ['Direct-child scan of 50 messages using classList checks (v1.1 path)', micro.loops, fmt(micro.classListScanMs, 1)],
        ['Same scan using className string checks', micro.loops, fmt(micro.classNameScanMs, 1)],
        ['Collapse-state check via querySelector per append (v1.1 path)', micro.loops, fmt(micro.querySelectorCollapseMs, 1)],
        ['Collapse-state check via cached button attribute', micro.loops, fmt(micro.cachedButtonMs, 2)],
        ['Record extraction via 3 selector queries (v1.1 path)', 3000, fmt(micro.selectorExtractMs, 1)],
        ['Record extraction via getElementsByClassName', 3000, fmt(micro.classCollectionExtractMs, 1)],
      ],
    ),
    '',
  );
  push('- In v1.1 the per-append child scan with `classList.contains` checks dominated the BCO append overhead in JSDOM. The v1.2 pure-log fast path and cached separator state target that work; compare the current build numbers above with the v1.1 report (`benchmarks/v1.1-report.md`).', '');

  // 15
  push('## 15. Regression findings', '');
  const maxN = SIZES[SIZES.length - 1];
  const baseMax = chatBy('baseline', maxN);
  const bcoMax = chatBy('bco', maxN);
  const appendRatio = bcoMax.medianMs / baseMax.medianMs;
  push(`- **Chat append script time at ${maxN} messages:** BCO ${fmt(bcoMax.medianMs, 1)} ms vs unbounded baseline ${fmt(baseMax.medianMs, 1)} ms (${fmt(appendRatio, 2)}×). ` + (appendRatio > 1 ? 'BCO still costs more JSDOM script time than a plain unbounded append because it performs retention, archiving and diagnostics work; this layout-less simulation excludes the layout savings measured separately by the headless browser proxy.' : 'BCO is at or below unbounded baseline script time in this run.'));
  push(`- **Per-size append ratios (BCO/baseline):** ${SIZES.map((n) => `${n}: ${fmt(chatBy('bco', n).medianMs / chatBy('baseline', n).medianMs, 2)}×`).join(', ')}.`);
  push(`- **Collapsed section:** BCO ${fmt(bcoB.medianMs, 2)} ms vs baseline ${fmt(baseB.medianMs, 2)} ms (${fmt(bcoB.medianMs / baseB.medianMs, 2)}×) with identical DOM/content counts by design; remaining extra time is hook and protection-check overhead.`);
  push(`- **fragmentText wrap:** ${bcoW.steadyBaseCalls === 0 ? 'cache active; steady-state base and measureText calls are zero (see section 6.3).' : `cache did not reach zero steady base calls (steady ${bcoW.steadyBaseCalls}); inspect the rendering-text hook.`}`);
  if (bcoWS?.available) {
    push(`- **GetWrapTextSize:** ${bcoWS.hooked ? (bcoWS.steadyBaseCalls < baseWS.steadyBaseCalls ? 'cache active; steady base calls reduced.' : 'hooked but base calls were not reduced in this run; investigate before claiming a benefit.') : 'not hooked in this build; no benefit claimed. Output fonts ' + (bcoWS.signature === baseWS.signature ? 'still match baseline.' : 'DIFFER — investigate.')}`);
  }
  push(`- **Idle queue pump:** BCO base calls per run ${bcoI.baseCallsPerRun.join(', ')} vs baseline ${baseI.baseCallsPerRun.join(', ')}; ${bcoI.baseCallsPerRun.every((v) => v === 0) ? 'no empty-queue base pump ran.' : 'base pump still ran while idle — investigate.'}`);
  push(`- **Room transitions:** BCO ${fmt(bcoR.medianMs, 2)} ms vs baseline ${fmt(baseR.medianMs, 2)} ms (${fmt(bcoR.medianMs / baseR.medianMs, 2)}×) in the simulated transition workload; see section 13.`);
  push(`- **v1.1 history-cap regression:** ${integrityRow(integrity, 'ChatRoomLastMessage is not trimmed past 200 entries')} ${integrityRow(integrity, 'Auto-punish-style speech length check still changes')}`);
  push('- **Negative results kept:** JSDOM append script time remains higher than the unbounded baseline when the layout savings are excluded; JSDOM has no layout engine, paint, GPU, network or real addon execution. No live FPS/frame-time improvement is claimed.', '');

  // 16
  push('## 16. Compatibility results', '');
  push('Automated integrity/compatibility checks executed in the built userscript simulation for this run:', '');
  push(
    mdTable(
      ['Check', 'Result', 'Detail'],
      integrity.map((check) => [check.name, check.pass ? 'PASS' : 'FAIL', check.detail.replace(/\|/g, '\\|')]),
    ),
    '',
  );
  const failedChecks = integrity.filter((c) => !c.pass);
  push(
    failedChecks.length === 0
      ? '- All automated checks in this run passed.'
      : `- **${failedChecks.length} automated check(s) FAILED:** ${failedChecks.map((c) => c.name).join('; ')}. Do not release until fixed.`,
  );
  push('');
  push('Compatibility scope:', '');
  push('- **Simulated / source-inspected:** R135 script facts (chat DOM, separators, reply helpers, wrap functions, memo caches, send queue, MsgId echo flow), CRABS Stable and BCX master hook usage were inspected; JSDOM simulations use the official Mod SDK v1.2.0 release file and CRABS/BCX-style hooks (see `docs/INTEGRATION-CONTRACT.md`).');
  push('- **Not tested:** real installed CRABS, BCX or BCTweaks sessions; automatic Violentmonkey installation; live logged-in gameplay (chat, replies, room transitions, 6-hour session).');
  if (liveSmoke) {
    push('- **Live R135 v1.3 vs v1.4 comparison note (not logged-in gameplay)** (`benchmarks/v1.4-live-results.md`):', '', liveSmoke.split(/\r?\n/).map((line) => `  > ${line}`).join('\n'), '');
  } else {
    push('- **Live R135 comparison:** no `benchmarks/v1.4-live-results.md` note was present when this report was generated. Record live R135 evidence separately; it is not logged-in gameplay.');
  }
  push('');

  // 17
  push('## 17. Remaining limitations', '');
  push('- Granting a live frame-time, FPS, GPU or idle-CPU figure is not possible from these JSDOM/proxy measurements; none is claimed. Only a real logged-in session on the user’s machine/browser can measure those.');
  push('- JSDOM has no CSS layout, paint, scrolling, GPU canvas or real event dispatch timing; absolute timings and ratios are machine/run specific. The browser proxy is not Bondage Club and excludes BCO script time and the game.');
  push('- Long-session evidence is an accelerated simulation of minutes, not a real-time 15 min/30 min/1 h/3 h/6 h session; it checks BCO bounds and trends, not browser/OS/game degradation.');
  push('- Collapsed room sections keep their real messages in the DOM by design, so the DOM can exceed 50 messages while a section is collapsed; the 50-message bound applies to unprotected messages. Uncollapsing and later appends trim back to 50.');
  push('- Archived messages are lightweight plain records (50 active + up to 300 archived); older messages use the game’s normal missing-message behaviour. Browser Ctrl+F only sees the active DOM; use `BCO.searchChat` for the retained window. Archived reply targets restore one temporary plain-text node (up to 6 s, removed on next append/clear/dispose).');
  push('- `ChatRoomLastMessage` stays unbounded in v1.2 and v1.4: R135 auto-punish items rely on its length growing, so trimming it broke gameplay. It stores one string per sent input for the whole session (small linear cost) and preserves full PageUp/PageDown recall.');
  push('- Networking is observation-only. Random voids are not proven fixed; BCO does not resend, retry, duplicate, drop or change the protocol. Echo tracking covers Chat, Emote and self-Whisper (R135 displays whispers to other members locally and the server does not echo them). Emitted pending entries expire lazily after the TTL on a later observation; queued entries without a `MsgId` are kept until emitted/evicted; the pending list is bounded to 32 entries.');
  push('- Memo-cache clearing after room leave and dispose covers verified pure-computation caches (`DrawingGetTextSize`, `RectFitIntoRect`, `ExtendedItemRequirementCheckMessageMemo`); it is not a live heap profile and does not clear image/audio/outfit/character caches. Clearing pure caches may cause a small one-time recompute cost after leave.');
  push('- Real installed CRABS/BCX/BCTweaks, Violentmonkey installation and live logged-in gameplay remain unverified here. GetWrapTextSize caching applies only to `MaxLine` call sites (for example ClubCard/padlock/item hints and dialogs), not per-message chat rendering, and must keep visual output identical; the report checks output fonts in its synthetic workload only.');
  push('- v1.4 menu/cache work is not measured by this JSDOM report: `menu-cache`, `menu-preload`, the cache manager and preview warming results are in `benchmarks/v1.4-synthetic-results.md` (Node.js synthetic microbenchmarks) and `benchmarks/v1.4-live-results.md` (live R135 headless Chrome with a synthetic player, not signed in). Those measurements are not logged-in gameplay or live frame-time/FPS/heap data.');
  push('- v1.4 cache limits: the 300 MiB total / category budgets are soft headroom, never allocated memory, and the 300 MiB total is an upper guardrail rather than an expected usage level because shipped caches are hard-capped far below it (text 2048 entries per cache, appearance 16 entries, image warming 256 tracked / 110 MiB estimated decoded bytes; menu and warmup have no byte providers). Caches report approximate estimated bytes and the manager evicts lowest-priority caches first only when the budget is exceeded. Preload is still best-effort and text-CSV-only (11 verified files); preview warming queues at most 27 URLs per `DialogInventoryBuild`, 64 pending / 256 tracked and an estimated decoded-bytes cap, uses only the game’s own `DrawGetImage`/`DrawImageCache`, never deletes shared game images, and counts queued URLs as manager entries so room leave cancels warming queued before the first idle step; the `InventoryReplaceAppearance` fast path is limited to the shared `InventoryAllow` helper with unchanged inputs/output, and `CharacterLoadEffect`/`PoseRefresh` are not skipped. No rendering/DOM hook, UI or public API was added. Actual browser/GPU memory is not measured by this JSDOM report.');
  push('- JSDOM `performance.now()`/GC noise and concurrent machine load can move absolute timings; compare only same-run variants and treat small differences as noise. No overall “game is X% faster” claim follows from any single benchmark.', '');
  if (failedChecks.length > 0) {
    push(`**Release gate:** ${failedChecks.length} integrity check(s) failed in this run; do not present this report as a passing release benchmark.`, '');
  }

  // Source analysis summary
  push('## Source analysis summary (not measured runtime)', '');
  push(
    mdTable(
      ['Area', 'Verified R135 / addon fact', 'v1.4 response'],
      [
        [
          'Cache manager (v1.4)',
          'BCO caches were independently bounded by small fixed entry counts; browser memory reporting is not universally available; game image caches are owned and purged by the game',
          'One central manager registers all BCO caches with approximate byte accounting/soft category budgets (300 MiB total headroom, five categories), evicts speculative caches first under pressure, clears room-scoped caches on confirmed room leave and zeroes totals on dispose; no timers/hooks; browser memory APIs optional and never used for control flow',
        ],
        ['Chat', '`ChatRoomAppendChat` appends and never prunes; `.ChatMessage` rows hold name/content/metadata nodes; collapsed sections stay in the DOM with hidden attributes and a header counter', 'Bounded 50-message active window, plain-record archive, collapsed-section protection, pure-log and collapsed fast paths, lightweight reply lookup/restore'],
        ['Chat / history', 'R135 item scripts compare `ChatRoomLastMessage.length` to a saved value to detect player speech (`PropertyAutoPunishDetectSpeech`); the array also backs PageUp/PageDown recall', 'Production history trim removed in v1.2; array is never mutated; full recall and auto-punish length checks preserved'],
        ['Rendering', '`fragmentText` re-measures text on every wrapped draw; `DrawTextFit` already uses memoised `DrawingGetTextSize`; `GetWrapTextSize` is called by `DrawTextWrap` for max-line text', 'Bounded `fragmentText` cache; no duplicate `DrawTextFit` memoisation; bounded `GetWrapTextSize` result-font cache with font equality checks'],
        ['Runtime', '`ServerSendQueueProcess` runs every game frame and after every send; it filters the rate-time array even when the queue is empty', 'Skip the base pump only when the queue is readable and empty; cached lexical queue reference; otherwise delegate unchanged'],
        ['Memory', '`CommonMemoize` caches never evict; normal `ChatRoomLeave()` does not call `CharacterDeleteAllOnline()`; v1.1 trimmed `ChatRoomLastMessage` (gameplay regression)', 'Clear verified pure memo caches and release online characters after normal leave; leave sent history untouched; bounded BCO structures'],
        ['Networking', '`MsgId` is added when a chat payload is emitted; server echoes carry it; R135 displays whispers to other members locally; no client ack', 'Read-only echo tracking for Chat/Emote/self-Whisper with lazy TTL for emitted pending entries; no resend or protocol change'],
        ['Menus / preload', 'Cold first menu opens wait for CSV text files (`CommonSetScreen` -> `TextLoad`; `InformationSheetLoad` awaits FriendList/Preference/Title); `ItemColorLoad` lazily fetches `Assets/LayerNames.csv` + `Assets/ColorGroups.csv`; `TextPrefetch`/`TextPrefetchFile` reuse the game text/CSV caches', '`menu-preload` prefetches 11 verified text CSVs after startup, one per idle callback, pausing while a screen loads; stops on dispose/missing function; no new text targets and no protocol changes in v1.4'],
        ['Menus / cache', '`AssetGetAllAppearanceForCharacter` rebuilds the grouped appearance map on each call; `DialogInventorySort` calls `localeCompare` with options per comparison; `InventoryDisallow` repeatedly calls `InventoryReplaceAppearance` for the shared `InventoryAllow` helper; `fragmentText` re-measures text per draw', '16-entry input-keyed appearance map cache with fresh copies and byte estimates; reused `Intl.Collator`; narrow helper snapshot fast path; 2048-entry wrap/wrap-size caches; all controller caches registered with approximate bytes; all other calls use base and `CharacterLoadEffect`/`PoseRefresh` are not skipped'],
        ['Menus / warmup', '`DialogInventoryBuild` fills `DialogInventory`; the Appearance screen draws item previews via `DrawAssetPreview` -> `DrawGetImage` using `Assets/<Family>/<DynamicGroup>/Preview/<Name><suffix>.png`; `DrawImageCache` is the game-owned image cache with hourly/30-minute purge', 'Observational priority-0 `DialogInventoryBuild` hook selects up to 27 preview URLs for the built dialog (hidden/malformed items skipped) and queues them for the image-warm controller; one idle step per URL, paced while loading, deferred while `ScreenIsLoading`, bounded pending/tracked/bytes, cancelled on room leave/dispose; never creates images, forces GPU uploads or deletes game-cache entries'],
        ['Addons', 'CRABS relies on rendered message elements; BCX writes `ChatRoomLastMessage` at priorities 5/10; neither inspected addon hooks BCO-changed reply/wrap/queue/menu functions or `DialogInventoryBuild`', 'Retire messages only after display-time consumers; no history hook in v1.2+; addon classes preserved in archived records; three menu hooks plus the observational `DialogInventoryBuild` hook are not used by inspected addons (BCTweaks not inspected)'],
      ],
    ),
    '',
  );

  // Reproduce
  push('## How to reproduce', '');
  push('```bash');
  push('npm run build');
  push('node scripts/benchmark-v14.mjs');
  push('# full release sequence (browser proxy first so this report embeds current results):');
  push('npm run benchmark:browser');
  push('node --expose-gc scripts/benchmark.mjs');
  push('node scripts/benchmark-v14.mjs');
  push('node scripts/benchmark-live-v14.mjs   # live R135, not logged in, needs network + Chrome');
  push('node --expose-gc scripts/benchmark-v14-report.mjs');
  push('npm run check');
  push('```');
  push('');
  push('Optional environment overrides: `BCO_V14_SIZES=50,500,1000,5000 BCO_V14_CHAT_REPS=3 BCO_V14_MICRO_REPS=5 BCO_V14_IDLE_FRAMES=60000 BCO_V14_ROOM_CYCLES=8 BCO_V14_ROOM_MESSAGES=60 BCO_V14_SESSION_CYCLES=12 BCO_V14_SESSION_MESSAGES=150`.');
  push('');

  return L.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

function integrityRow(checks, name) {
  const check = checks.find((c) => c.name === name);
  if (!check) return `not checked (${name})`;
  return `${check.pass ? 'PASS' : 'FAIL'} — ${check.name} (${check.detail}).`;
}

// ── Main ────────────────────────────────────────────────────────────────────

async function main() {
  const startedAt = new Date();
  const artifact = readArtifact();
  const git = readGitState();
  const browser = readBrowserResults();
  const liveSmoke = readLiveSmoke();

  console.log('BCO v1.4 benchmark (JSDOM simulation + optional browser proxy excerpt)');
  console.log(`Artifact: ${artifact.label} v${artifact.version} ${artifact.bytes} bytes sha256 ${artifact.sha256.slice(0, 16)}...`);
  console.log(`Sizes: ${SIZES.join(', ')}; chat reps ${CHAT_REPS}; micro reps ${MICRO_REPS}; idle frames ${IDLE_FRAMES}; heap probe ${HAS_GC ? 'on' : 'off'}`);
  console.log('NOTE: JSDOM has no layout engine; these are not live Bondage Club frame times.');

  const moduleIds = [];
  let hookCount = 0;
  let diagCounters = {};
  let diagKeyCount = 0;
  let diagEventCount = 0;
  try {
    const probe = await bootBcoSim();
    const diag = probe.window.BCO.getDiagnostics();
    for (const mod of diag.modules) if (mod.status === 'active') moduleIds.push(mod.id);
    hookCount = (diag.hooks || []).length;
    for (let i = 0; i < 5; i++) sendFrom(probe, ALICE_MEMBER_NUMBER, `probe ${i}`, `probe-${i}`);
    probe.window.ServerSend('ChatRoomChat', { Content: 'probe out', Type: 'Chat', Dictionary: [] });
    probe.window.ChatRoomLeave();
    const after = probe.window.BCO.getDiagnostics();
    diagCounters = { ...after.diagnostics.counters };
    diagKeyCount = Object.keys(diagCounters).length;
    diagEventCount = after.diagnostics.events.length;
    probe.close();
  } catch (error) {
    console.error('BCO did not boot for the report probe:', error.message);
    process.exitCode = 1;
    return;
  }

  // Chat append rows.
  const chatRows = [];
  for (const n of SIZES) {
    for (const variant of ['baseline', 'bco']) {
      const row = await measureChat(variant, n);
      chatRows.push(row);
      console.log(`  chat ${variant.padEnd(8)} n=${String(n).padStart(5)} median=${fmt(row.medianMs, 1)} ms rendered=${row.rendered} nodes=${row.chatNodes} archive=${row.archiveEntries ?? 'n/a'}`);
    }
  }

  // SDK pass-through append overhead at the largest size.
  const overheadN = SIZES[SIZES.length - 1];
  const noopChatRow = await measureChat('sdk-noop', overheadN);
  console.log(`  chat sdk-noop n=${overheadN} median=${fmt(noopChatRow.medianMs, 1)} ms`);

  // Collapsed separator.
  const collapsedRows = [];
  for (const variant of ['baseline', 'bco']) {
    const row = await measureCollapsed(variant);
    collapsedRows.push(row);
    console.log(`  collapsed ${variant.padEnd(8)} median=${fmt(row.medianMs, 1)} ms rendered=${row.rendered} hidden=${row.hidden} header=${row.header}`);
  }

  // Wrap workloads.
  const wrapRows = [];
  for (const variant of ['baseline', 'bco']) {
    const row = await measureWrap(variant);
    wrapRows.push(row);
    console.log(`  wrap ${variant.padEnd(8)} median=${fmt(row.medianMs, 2)} ms baseCalls=${row.coldBaseCalls}/${row.steadyBaseCalls} measure=${row.coldMeasureCalls}/${row.steadyMeasureCalls}`);
  }
  const wrapSizeRows = [];
  for (const variant of ['baseline', 'bco']) wrapSizeRows.push(await measureWrapSize(variant));
  const bcoWrapSize = wrapSizeRows.find((r) => r.variant === 'bco');
  if (bcoWrapSize?.available) {
    console.log(`  GetWrapTextSize median=${fmt(bcoWrapSize.medianMs, 2)} ms hooked=${bcoWrapSize.hooked} baseCalls=${bcoWrapSize.coldBaseCalls}/${bcoWrapSize.steadyBaseCalls}`);
  } else {
    console.log('  GetWrapTextSize: not available in simulation');
  }

  // Idle pump.
  const idleRows = [];
  for (const variant of ['baseline', 'sdk-noop', 'bco']) {
    const row = await measureIdlePump(variant);
    idleRows.push(row);
    console.log(`  idle ${variant.padEnd(8)} median=${fmt(row.medianMs, 2)} ms (${fmt(row.medianUsPerFrame, 3)} us/frame) baseCalls=${row.baseCallsPerRun[0]}`);
  }

  // Simulated room transitions.
  const roomRows = [];
  for (const variant of ['baseline', 'bco']) {
    const row = await measureRoomCycles(variant);
    roomRows.push(row);
    console.log(`  room ${variant.padEnd(8)} median=${fmt(row.medianMs, 1)} ms finalNodes=${row.chatNodes} rendered=${row.rendered}`);
  }

  // Long-session simulation.
  console.log(`  long session: ${SESSION_CYCLES} cycles x ${SESSION_MESSAGES} messages (baseline and BCO)...`);
  const sessionBase = await runLongSession('baseline');
  const sessionBco = await runLongSession('bco');
  console.log(
    `  long session done: baseline nodes=${sessionBase.final.nodes}, BCO nodes=${sessionBco.final.nodes}; max archive=${sessionBco.bounded.maxArchive}, max wrap cache=${sessionBco.bounded.maxWrapCache}, max pending=${sessionBco.bounded.maxPending}`,
  );

  // Integrity checks and DOM micro-profile.
  const integrity = await runIntegrityChecks();
  const failed = integrity.filter((c) => !c.pass);
  console.log(`  integrity checks: ${integrity.length - failed.length}/${integrity.length} passed`);
  for (const check of failed) console.log(`    FAIL: ${check.name} (${check.detail})`);
  const micro = runDomMicroProfile();

  const data = {
    runId: startedAt.getTime().toString(36),
    startedAt,
    artifact,
    git,
    browser,
    liveSmoke,
    moduleIds,
    hookCount,
    diagCounters,
    diagKeyCount,
    diagEventCount,
    cpuModel: os.cpus()?.[0]?.model || '',
    logicalCores: os.cpus()?.length || null,
    totalMemGB: Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10,
    chatRows,
    noopChatRow,
    collapsedRows,
    wrapRows,
    wrapSizeRows,
    idleRows,
    roomRows,
    sessionBase,
    sessionBco,
    integrity,
    micro,
  };

  const report = buildReport(data);
  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  fs.writeFileSync(REPORT_PATH, report, 'utf8');
  console.log(`Wrote ${path.relative(ROOT, REPORT_PATH).replace(/\\/g, '/')} (${Buffer.byteLength(report, 'utf8')} bytes)`);
  if (artifact.version !== BCO_VERSION || pkg.version !== artifact.version) {
    console.log(`WARNING: artifact version ${artifact.version} does not match source/package ${BCO_VERSION}; this report is a draft until rebuilt.`);
  }
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error('benchmark-v14-report failed:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
