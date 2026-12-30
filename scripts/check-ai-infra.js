/**
 * Lightweight validator for the BCO AI engineering system (v1.5).
 * Zero dependencies. Run with: node scripts/check-ai-infra.js
 *
 * Checks:
 * - required AI docs, workflows, skills and checkpoint files exist;
 * - line budgets (concise AGENTS.md, short checkpoint, bounded docs/workflows/skills);
 * - skill frontmatter (name == folder, description, non-trivial body);
 * - relative markdown links resolve (AGENTS.md, AI/, .agents/skills/);
 * - backticked repository paths exist;
 * - current version facts match source/package/dist and CURRENT-STATE.md;
 * - no DRAFT marker remains in the v1.5/v1.5.1/v1.6 live results.
 *
 * Read-only: never edits files and never touches the runtime or dist.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const REQUIRED_SKILLS = [
  'performance-engineering',
  'chat-performance',
  'action-appearance-performance',
  'bc-source-analysis',
  'mod-sdk-compatibility',
  'cache-and-memory',
  'browser-runtime-profiling',
  'benchmarking',
  'code-auditing',
  'release-management',
];

const REQUIRED_AI_FILES = [
  'AI/CURRENT-STATE.md',
  'AI/ARCHITECTURE.md',
  'AI/OPTIMISATION-MAP.md',
  'AI/HOOK-COMPATIBILITY.md',
  'AI/PERFORMANCE-RULES.md',
  'AI/KNOWN-PITFALLS.md',
  'AI/DECISIONS/README.md',
  'AI/TASK-HANDOFF.md',
  'AI/workflows/task-investigation.md',
  'AI/workflows/bug-investigation.md',
  'AI/workflows/performance-investigation.md',
  'AI/workflows/performance-implementation.md',
  'AI/workflows/addon-compatibility-review.md',
  'AI/workflows/benchmark-and-regression.md',
  'AI/workflows/independent-review.md',
  'AI/workflows/release-verification.md',
  'AI/workflows/agent-handoff.md',
];

const REQUIRED_ROOT_FILES = ['AGENTS.md', 'AI_STATE.txt', 'PROGRESS.md', 'README.md', 'QUICKSTART.md'];

const DOC_BUDGETS = {
  'AI/CURRENT-STATE.md': 110,
  'AI/ARCHITECTURE.md': 220,
  'AI/OPTIMISATION-MAP.md': 220,
  'AI/HOOK-COMPATIBILITY.md': 160,
  'AI/PERFORMANCE-RULES.md': 200,
  'AI/KNOWN-PITFALLS.md': 220,
  'AI/DECISIONS/README.md': 100,
  'AI/TASK-HANDOFF.md': 80,
};

const AGENTS_MIN_LINES = 60;
const AGENTS_MAX_LINES = 200;
const WORKFLOW_MAX_LINES = 120;
const SKILL_MAX_LINES = 160;

const failures = [];
const passes = [];

const pass = (message) => passes.push(message);
const fail = (message) => failures.push(message);
const rel = (full) => path.relative(ROOT, full).replace(/\\/g, '/');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const exists = (file) => fs.existsSync(path.join(ROOT, file));
const lineCount = (text) =>
  text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length;
const stripCodeFences = (text) => text.replace(/```[\s\S]*?```/g, (block) => block.replace(/[^\n]/g, ''));

function walkMarkdown(dir) {
  const results = [];
  const base = path.join(ROOT, dir);
  if (!fs.existsSync(base)) return results;
  const stack = [base];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name.endsWith('.md')) results.push(full);
    }
  }
  return results.sort();
}

function checkFiles() {
  for (const file of REQUIRED_ROOT_FILES) {
    if (!exists(file)) fail(`required root file missing: ${file}`);
  }
  for (const file of REQUIRED_AI_FILES) {
    if (!exists(file)) fail(`required AI file missing: ${file}`);
    else if (lineCount(read(file)) < 5) fail(`required AI file is too short: ${file}`);
  }
  if (REQUIRED_ROOT_FILES.every(exists) && REQUIRED_AI_FILES.every(exists)) {
    pass(`${REQUIRED_ROOT_FILES.length} root files and ${REQUIRED_AI_FILES.length} AI files exist`);
  }
  if (!exists('scripts/check-ai-infra.js')) fail('scripts/check-ai-infra.js is missing');
}

function parseFrontmatter(text, file) {
  const normalized = text.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    fail(`${file}: missing YAML frontmatter opener`);
    return null;
  }
  const end = normalized.indexOf('\n---', 4);
  if (end === -1) {
    fail(`${file}: YAML frontmatter is not closed`);
    return null;
  }
  const data = {};
  for (const line of normalized.slice(4, end).split('\n')) {
    if (!line.trim()) continue;
    const match = /^([A-Za-z0-9-]+):\s*(.*)$/.exec(line);
    if (!match) {
      fail(`${file}: unsupported frontmatter line: ${line}`);
      continue;
    }
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    data[match[1]] = value;
  }
  return { data, body: normalized.slice(end + 4) };
}

function checkSkills() {
  const dir = path.join(ROOT, '.agents', 'skills');
  if (!fs.existsSync(dir)) {
    fail('.agents/skills directory is missing');
    return;
  }
  const names = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const name of REQUIRED_SKILLS) {
    if (!names.includes(name)) fail(`required skill missing: .agents/skills/${name}/SKILL.md`);
  }
  for (const name of names) {
    const file = `.agents/skills/${name}/SKILL.md`;
    const full = path.join(ROOT, file);
    if (!fs.existsSync(full)) {
      fail(`${file}: SKILL.md missing in skill directory`);
      continue;
    }
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) {
      fail(`${file}: invalid skill directory name`);
    }
    const text = fs.readFileSync(full, 'utf8');
    const parsed = parseFrontmatter(text, file);
    if (!parsed) continue;
    if (!parsed.data.name) fail(`${file}: frontmatter name is required`);
    else if (parsed.data.name !== name) {
      fail(`${file}: frontmatter name "${parsed.data.name}" must equal "${name}"`);
    }
    if (!parsed.data.description) fail(`${file}: frontmatter description is required`);
    else if (parsed.data.description.length > 1024) fail(`${file}: description exceeds 1024 chars`);
    if (parsed.body.replace(/\s/g, '').length < 300) fail(`${file}: skill body is too short`);
    const lines = lineCount(text);
    if (lines > SKILL_MAX_LINES) fail(`${file}: ${lines} lines exceeds budget ${SKILL_MAX_LINES}`);
  }
  if (REQUIRED_SKILLS.every((name) => names.includes(name))) {
    pass(`${REQUIRED_SKILLS.length} required skills present and valid`);
  }
}

function checkBudgets() {
  if (exists('AGENTS.md')) {
    const lines = lineCount(read('AGENTS.md'));
    if (lines < AGENTS_MIN_LINES) fail(`AGENTS.md: ${lines} lines is unexpectedly short`);
    if (lines > AGENTS_MAX_LINES) fail(`AGENTS.md: ${lines} lines exceeds budget ${AGENTS_MAX_LINES}`);
    else pass(`AGENTS.md line count ${lines} is within budget`);
  }
  for (const [file, budget] of Object.entries(DOC_BUDGETS)) {
    if (!exists(file)) continue;
    const lines = lineCount(read(file));
    if (lines > budget) fail(`${file}: ${lines} lines exceeds budget ${budget}`);
  }
  for (const full of walkMarkdown('AI/workflows')) {
    const lines = lineCount(fs.readFileSync(full, 'utf8'));
    if (lines > WORKFLOW_MAX_LINES) fail(`${rel(full)}: ${lines} lines exceeds budget ${WORKFLOW_MAX_LINES}`);
  }
  pass(`line budgets checked for AGENTS.md, ${Object.keys(DOC_BUDGETS).length} AI docs, workflows and skills`);
}

function checkContent() {
  if (!exists('AGENTS.md')) return;
  const agents = read('AGENTS.md');
  for (const skill of REQUIRED_SKILLS) {
    if (!agents.includes('`' + skill + '`')) fail(`AGENTS.md does not mention specialist skill: ${skill}`);
  }
  for (const reference of [
    'AI/CURRENT-STATE.md',
    'AI/TASK-HANDOFF.md',
    'AI/ARCHITECTURE.md',
    'AI/HOOK-COMPATIBILITY.md',
    'AI/PERFORMANCE-RULES.md',
    'AI/KNOWN-PITFALLS.md',
    'AI/DECISIONS/README.md',
    'AI/OPTIMISATION-MAP.md',
    'PROGRESS.md',
    'AI_STATE.txt',
    'npm run check',
    'node scripts/check-ai-infra.js',
    'NOT TESTED',
  ]) {
    if (!agents.includes(reference)) fail(`AGENTS.md is missing required reference: ${reference}`);
  }
  if (exists('AI/TASK-HANDOFF.md')) {
    const handoff = read('AI/TASK-HANDOFF.md');
    for (const field of [
      'Objective',
      'Status',
      'Files changed',
      'Next action',
      'Verification',
      'Evidence level',
    ]) {
      if (!handoff.includes(field)) fail(`AI/TASK-HANDOFF.md is missing checkpoint field: ${field}`);
    }
  }
  for (const workflow of REQUIRED_AI_FILES.filter((file) => file.startsWith('AI/workflows/'))) {
    if (!exists(workflow)) continue;
    const text = read(workflow);
    if (!text.includes('Completion criteria') && !text.includes('completion criteria')) {
      fail(`${workflow}: missing completion criteria`);
    }
  }
  pass('AGENTS.md references all skills/docs/commands; checkpoint template and workflow completion criteria exist');
}

function markdownFiles() {
  const files = [];
  if (exists('AGENTS.md')) files.push(path.join(ROOT, 'AGENTS.md'));
  files.push(...walkMarkdown('AI'));
  files.push(...walkMarkdown('.agents/skills'));
  return files;
}

function checkLinks() {
  let count = 0;
  for (const full of markdownFiles()) {
    const file = rel(full);
    const text = stripCodeFences(fs.readFileSync(full, 'utf8'));
    const pattern = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
    let match;
    while ((match = pattern.exec(text))) {
      const target = match[1];
      if (/^(https?:|mailto:|#)/i.test(target)) continue;
      const withoutAnchor = target.split('#')[0];
      if (!withoutAnchor) continue;
      const resolved = path.resolve(path.dirname(full), decodeURIComponent(withoutAnchor));
      count += 1;
      if (!fs.existsSync(resolved)) fail(`${file}: broken markdown link target: ${target}`);
    }
  }
  pass(`checked ${count} relative markdown links`);
}

const PATH_PREFIX = /^(?:\.agents|AI|benchmarks|dist|docs|scripts|src|tests)\/[A-Za-z0-9_./-]+$/;
const ROOT_FILES = new Set([
  'AGENTS.md',
  'AI_STATE.txt',
  'ARCHITECTURE-MAP.md',
  'LICENSE',
  'PROGRESS.md',
  'QUICKSTART.md',
  'README.md',
  'package-lock.json',
  'package.json',
  'vitest.config.mjs',
]);

function checkPaths() {
  let checked = 0;
  for (const full of markdownFiles()) {
    const file = rel(full);
    const text = stripCodeFences(fs.readFileSync(full, 'utf8'));
    const pattern = /`([^`\n]+)`/g;
    let match;
    while ((match = pattern.exec(text))) {
      const raw = match[1].trim();
      if (!raw || /[\s*<>{}|?$\\]/.test(raw) || raw.includes('...') || raw.includes('://')) continue;
      let token = raw.replace(/[.,;:]+$/, '');
      if (!token) continue;
      const isPrefixed = PATH_PREFIX.test(token);
      const isRoot = ROOT_FILES.has(token);
      if (!isPrefixed && !isRoot) continue;
      if (token.endsWith('/')) token = token.slice(0, -1);
      checked += 1;
      if (!fs.existsSync(path.join(ROOT, token))) fail(`${file}: missing referenced path: ${raw}`);
    }
  }
  pass(`checked ${checked} backticked repository paths`);
}

function countTestFiles() {
  let count = 0;
  const base = path.join(ROOT, 'tests');
  if (!fs.existsSync(base)) return 0;
  const stack = [base];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && /\.test\.js$/.test(entry.name)) count += 1;
    }
  }
  return count;
}

function checkVersionFacts() {
  if (!exists('src/shared/constants.js') || !exists('package.json')) {
    fail('cannot check version facts: source or package.json missing');
    return;
  }
  const constants = read('src/shared/constants.js');
  const match = /BCO_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(constants);
  if (!match) {
    fail('cannot read BCO_VERSION from src/shared/constants.js');
    return;
  }
  const version = match[1];
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  if (pkg.version !== version) fail(`package.json version ${pkg.version} != BCO_VERSION ${version}`);
  if (lock.version !== version) fail(`package-lock.json version ${lock.version} != BCO_VERSION ${version}`);
  if (lock.packages && lock.packages[''] && lock.packages[''].version !== version) {
    fail(`package-lock.json packages[""].version != BCO_VERSION ${version}`);
  }
  if (!exists('dist/bco.user.js')) {
    fail('dist/bco.user.js is missing');
    return;
  }
  const dist = read('dist/bco.user.js');
  const distVersion = /@version\s+(\d+\.\d+\.\d+)/.exec(dist.slice(0, 2000));
  if (!distVersion) fail('cannot read @version from dist/bco.user.js');
  else if (distVersion[1] !== version) fail(`dist/bco.user.js @version ${distVersion[1]} != ${version}`);

  const statePath = 'AI/CURRENT-STATE.md';
  if (exists(statePath)) {
    const state = read(statePath);
    if (!state.includes(version)) fail(`AI/CURRENT-STATE.md does not mention current version ${version}`);
    if (!state.includes('8 modules')) fail('AI/CURRENT-STATE.md does not mention 8 modules');
    if (!state.includes('17 SDK hooks')) fail('AI/CURRENT-STATE.md does not mention 17 SDK hooks');
    if (!state.includes('NOT TESTED')) fail('AI/CURRENT-STATE.md must state what is NOT TESTED');
    const bytes = fs.statSync(path.join(ROOT, 'dist/bco.user.js')).size;
    const withCommas = bytes.toLocaleString('en-US');
    if (!state.includes(String(bytes)) && !state.includes(withCommas)) {
      fail(`AI/CURRENT-STATE.md does not record current artifact bytes (${bytes})`);
    }
    const testFiles = countTestFiles();
    if (!state.includes(`${testFiles} test files`)) {
      fail(`AI/CURRENT-STATE.md does not record current test file count (${testFiles} test files)`);
    }
  }

  // Stale "current version" claims in maintained entry/contract docs.
  const checkedFiles = [
    'AGENTS.md',
    'README.md',
    'QUICKSTART.md',
    'ARCHITECTURE-MAP.md',
    'docs/INTEGRATION-CONTRACT.md',
  ].filter(exists);
  for (const file of checkedFiles) {
    const text = read(file);
    const currentMatch = /Current version[^0-9]{0,16}(\d+\.\d+\.\d+)/i.exec(text);
    if (currentMatch && currentMatch[1] !== version) {
      fail(`${file}: states stale current version ${currentMatch[1]} (expected ${version})`);
    }
    const versionLine = /^Version:\s*`?(\d+\.\d+\.\d+)/im.exec(text);
    if (versionLine && versionLine[1] !== version) {
      fail(`${file}: "Version:" states stale version ${versionLine[1]} (expected ${version})`);
    }
    const activeLine = /v(\d+\.\d+\.\d+) active:/g;
    let active;
    while ((active = activeLine.exec(text))) {
      if (active[1] !== version) fail(`${file}: startup example uses stale version v${active[1]}`);
    }
  }

  for (const report of ['benchmarks/v1.5-live-results.md', 'benchmarks/v1.5.1-live-results.md', 'benchmarks/v1.6-live-results.md']) {
    if (exists(report)) {
      const live = read(report);
      if (live.includes('STATUS: DRAFT')) fail(`${report} still contains a DRAFT marker`);
    }
  }

  pass(`version facts consistent for ${version}; CURRENT-STATE reflects artifact and ${countTestFiles()} test files`);
}

function main() {
  checkFiles();
  checkSkills();
  checkBudgets();
  checkContent();
  checkLinks();
  checkPaths();
  checkVersionFacts();

  if (process.argv.includes('--verbose')) {
    for (const line of passes) console.log('PASS ' + line);
  }
  for (const line of failures) console.log('FAIL ' + line);
  const summary = `${passes.length} checks passed, ${failures.length} failed`;
  if (failures.length > 0) {
    console.error(`AI infrastructure check: ${summary}`);
    process.exit(1);
  }
  console.log(`AI infrastructure check: ${summary}`);
}

main();
