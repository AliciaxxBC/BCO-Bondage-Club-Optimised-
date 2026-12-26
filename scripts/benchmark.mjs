#!/usr/bin/env node
/**
 * BCO simulated chat benchmark.
 *
 * Compares the unbounded R135-style chat log (baseline) with the built BCO userscript
 * inside the same JSDOM-based Bondage Club simulation (tests/helpers/bc-chat-sim.js).
 * JSDOM has no layout engine, so this measures script/DOM-node work only, not layout/paint.
 *
 * Usage:
 *   node scripts/benchmark.mjs
 *   node --expose-gc scripts/benchmark.mjs     (also reports rough retained heap delta)
 * Environment:
 *   BCO_BENCH_SIZES=50,500,1000,5000
 *   BCO_BENCH_REPS=3
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';
import {
  createSim,
  resolveDistPath,
  ALICE_MEMBER_NUMBER,
  BOB_MEMBER_NUMBER,
} from '../tests/helpers/bc-chat-sim.js';
import { BCO_LIMITS } from '../src/shared/constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const JSDOM_VERSION = require('jsdom/package.json').version;

const SIZES = (process.env.BCO_BENCH_SIZES || '50,500,1000,5000')
  .split(',')
  .map((part) => Number.parseInt(part.trim(), 10))
  .filter((value) => Number.isFinite(value) && value > 0);
const REPS = Math.max(1, Number.parseInt(process.env.BCO_BENCH_REPS || '3', 10) || 3);
const WARMUP = 20;
const LOOKUP_ITERATIONS = 60;
const TEXT = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt';
const HAS_GC = typeof global.gc === 'function';

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function round(value, digits = 2) {
  if (value == null || Number.isNaN(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function findChatStats(sim) {
  const chatModule = sim.chatModule();
  if (chatModule && chatModule.stats && typeof chatModule.stats.archiveSize === 'number') {
    return chatModule.stats;
  }
  return null;
}

function measureLookup(win, msgId) {
  if (!msgId) return null;
  const fn = win.ChatRoomMessageGetById;
  if (typeof fn !== 'function') return null;
  if (!fn(msgId)) return null;
  // Warm up without timing.
  for (let i = 0; i < 5; i++) fn(msgId);
  let found = 0;
  const start = performance.now();
  for (let i = 0; i < LOOKUP_ITERATIONS; i++) {
    if (fn(msgId)) found++;
  }
  const elapsedMs = performance.now() - start;
  if (found !== LOOKUP_ITERATIONS) return null;
  return (elapsedMs * 1000) / LOOKUP_ITERATIONS;
}

async function runOnce(variant, n, rep) {
  const isBco = variant === 'bco';
  const sim = createSim({ withSdk: isBco });
  try {
    if (isBco) {
      sim.loadBco();
      const bco = await sim.waitForBco();
      if (!bco || bco.status !== 'active') {
        throw new Error(`BCO failed to initialise in benchmark sim: ${JSON.stringify(sim.capture)}`);
      }
    }

    const { window: win } = sim;
    const prefix = `b${rep}`;

    for (let i = 0; i < WARMUP; i++) {
      sim.sendMessage({
        sender: i % 2 === 0 ? ALICE_MEMBER_NUMBER : BOB_MEMBER_NUMBER,
        text: `warmup ${i} ${TEXT}`,
        msgId: `${prefix}-warm-${i}`,
      });
    }

    if (HAS_GC) global.gc();
    const heapBefore = HAS_GC ? process.memoryUsage().heapUsed : null;

    const start = performance.now();
    for (let i = 0; i < n; i++) {
      sim.sendMessage({
        sender: i % 2 === 0 ? ALICE_MEMBER_NUMBER : BOB_MEMBER_NUMBER,
        text: `bench ${i} ${TEXT}`,
        msgId: `${prefix}-${i}`,
      });
    }
    const totalMs = performance.now() - start;

    const rendered = sim.countRenderedMessages();
    const chatNodes = sim.chatLogNodeCount();
    const stats = isBco ? findChatStats(sim) : null;
    const archiveEntries = stats ? stats.archiveSize : null;

    // Newest active message and an older message (archived for BCO, still in DOM for baseline).
    const activeLookupUs = measureLookup(win, `${prefix}-${n - 5}`);
    const oldId = n >= 100 ? `${prefix}-${n - 80}` : null;
    const oldLookupUs = oldId ? measureLookup(win, oldId) : null;

    if (HAS_GC) global.gc();
    const heapAfter = HAS_GC ? process.memoryUsage().heapUsed : null;

    return {
      totalMs,
      rendered,
      chatNodes,
      archiveEntries,
      activeLookupUs,
      oldLookupUs,
      heapDeltaMB: HAS_GC ? (heapAfter - heapBefore) / (1024 * 1024) : null,
    };
  } finally {
    sim.close();
  }
}

async function measureVariant(variant, n) {
  const runs = [];
  for (let rep = 0; rep < REPS; rep++) {
    runs.push(await runOnce(variant, n, rep));
  }
  const last = runs[runs.length - 1];
  const medianTotalMs = median(runs.map((run) => run.totalMs));
  return {
    variant,
    n,
    runs: REPS,
    medianTotalMs,
    meanMsPerMessage: medianTotalMs / n,
    rendered: last.rendered,
    chatNodes: last.chatNodes,
    archiveEntries: last.archiveEntries,
    activeLookupUs: median(runs.map((run) => run.activeLookupUs).filter((v) => v != null)),
    oldLookupUs: median(runs.map((run) => run.oldLookupUs).filter((v) => v != null)),
    heapDeltaMB: median(runs.map((run) => run.heapDeltaMB).filter((v) => v != null)),
    rawTotals: runs.map((run) => round(run.totalMs, 2)),
  };
}

function fmt(value, digits = 2, suffix = '') {
  if (value == null || Number.isNaN(value)) return 'n/a';
  return `${round(value, digits)}${suffix}`;
}

function markdownTable(rows) {
  const headers = [
    'Messages',
    'Variant',
    'Median total (ms)',
    'Mean (ms/msg)',
    'Rendered messages',
    'Chat log DOM nodes',
    'Archive entries',
    'Active lookup (µs)',
    'Old/archived lookup (µs)',
    `Heap delta MB${HAS_GC ? '' : ' (n/a without --expose-gc)'}`,
  ];
  const lines = [];
  lines.push(`| ${headers.join(' | ')} |`);
  lines.push(`| ${headers.map(() => '---').join(' | ')} |`);
  for (const row of rows) {
    lines.push(
      `| ${[
        row.n,
        row.variant === 'bco' ? 'BCO' : 'Baseline (unbounded)',
        fmt(row.medianTotalMs, 2),
        fmt(row.meanMsPerMessage, 4),
        row.rendered,
        row.chatNodes,
        row.archiveEntries == null ? 'n/a' : row.archiveEntries,
        fmt(row.activeLookupUs, 2),
        row.n < 100 ? 'n/a (no old message)' : fmt(row.oldLookupUs, 2),
        HAS_GC ? fmt(row.heapDeltaMB, 2) : 'n/a',
      ].join(' | ')} |`,
    );
  }
  return lines.join('\n');
}

async function main() {
  const artifactPath = resolveDistPath();
  if (!fs.existsSync(artifactPath)) {
    console.error('dist/bco.user.js not found. Run `npm run build` before the benchmark.');
    process.exitCode = 1;
    return;
  }

  const startedAt = new Date();
  console.log('BCO simulated chat benchmark');
  console.log('Environment: JSDOM simulation of the R135 chat pipeline. No layout engine: layout/paint is NOT measured.');
  console.log(`Sizes: ${SIZES.join(', ')}; repetitions: ${REPS}; warmed-up messages: ${WARMUP}; lookup iterations: ${LOOKUP_ITERATIONS}`);
  console.log(`GC-exposed heap measurement: ${HAS_GC ? 'yes' : 'no (run with node --expose-gc to enable)'}`);

  const rows = [];
  for (const n of SIZES) {
    for (const variant of ['baseline', 'bco']) {
      const result = await measureVariant(variant, n);
      rows.push(result);
      console.log(
        `  ${variant.padEnd(8)} n=${String(n).padStart(5)} median=${fmt(result.medianTotalMs, 2)} ms  rendered=${result.rendered}  nodes=${result.chatNodes}  archive=${result.archiveEntries ?? 'n/a'}`,
      );
    }
  }

  const table = markdownTable(rows);
  const envLines = [
    `- Date (UTC): ${startedAt.toISOString()}`,
    `- Node.js: ${process.version}`,
    `- jsdom: ${JSDOM_VERSION}`,
    `- Platform: ${process.platform} ${process.arch}`,
    `- Sizes: ${SIZES.join(', ')} messages`,
    `- Repetitions per cell: ${REPS} (fresh simulation per run)`,
    `- Warm-up per run: ${WARMUP} messages; lookup timing: ${LOOKUP_ITERATIONS} iterations after 5 warm-up calls`,
    `- BCO limits: active ${BCO_LIMITS.CHAT_ACTIVE_MESSAGES} messages, archive ${BCO_LIMITS.CHAT_ARCHIVE_ENTRIES} entries`,
    `- Heap delta: ${HAS_GC ? 'measured with forced GC between warm-up and end of run (median of runs)' : 'not measured (run with node --expose-gc to enable)'}`,
  ];

  const notes = [
    'This benchmark runs the built `dist/bco.user.js` (loaded with the official Mod SDK v1.2.0) and an unmodified baseline inside the JSDOM simulation from `tests/helpers/bc-chat-sim.js`.',
    'The baseline uses the same simulated R135-style `ChatRoomAppendChat` / `ChatRoomMessageDisplay` pipeline without BCO, so the only difference is the BCO userscript and its hooks.',
    'JSDOM does not implement CSS layout, paint, or real scrolling. "Chat log DOM nodes" is the number of element nodes in `#TextAreaChatLog` (including the log element itself); it is a proxy for DOM size, not a layout measurement.',
    'Append timing covers message element creation, hook chains, DOM insertion and BCO retention work inside JSDOM. It excludes layout/paint and network time.',
    'Lookup timing measures `ChatRoomMessageGetById(id)` for an active message near the end of the run and for an older message (index N-80). With BCO, the older message is outside the active window and is served from the bounded archive; without BCO it stays in the DOM.',
    'Heap deltas are rough Node.js heap readings and depend on garbage collection and JIT warm-up; treat them as indicative only (negative values can occur when GC frees earlier allocations during the run).',
    'In this layout-less simulation, BCO\'s append loop takes more script time per message than the baseline: after the 50-message window fills, every append runs bounded retention work (child scan, archive insertion, node detachment), while the baseline append is a plain DOM append. The browser layout cost that the bounded DOM avoids is measured separately with a real headless Chromium layout engine (see benchmarks/browser-results.md).',
    'Not measured here: live Bondage Club behaviour, real CRABS/BCX add-ons, browser layout/paint cost, server/network latency. Layout cost is covered separately in benchmarks/browser-results.md.',
  ];

  const resultsDoc = `# BCO benchmark results

Generated by \`scripts/benchmark.mjs\` on ${startedAt.toISOString()}.

## Environment

${envLines.join('\n')}

## Results

${table}

## Method and limits

${notes.map((note) => `- ${note}`).join('\n')}

## How to reproduce

\`\`\`bash
npm run build
node scripts/benchmark.mjs
# optional heap readings:
node --expose-gc scripts/benchmark.mjs
\`\`\`
`;

  fs.mkdirSync(path.join(ROOT, 'benchmarks'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'benchmarks', 'results.md'), resultsDoc, 'utf8');
  console.log(`\nWrote benchmarks/results.md`);
  console.log(table);
}

main().catch((error) => {
  console.error('benchmark failed:', error);
  process.exitCode = 1;
});
