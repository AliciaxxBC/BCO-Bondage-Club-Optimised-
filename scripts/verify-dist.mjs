#!/usr/bin/env node
/**
 * Verifies the production userscript dist/bco.user.js against BCO release requirements.
 *
 * Usage:
 *   node scripts/verify-dist.mjs            (local checks)
 *   node scripts/verify-dist.mjs --remote   (also fetch the published artifact and compare bytes)
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { BCO_ARTIFACT_URL, BCO_MATCH_PATTERNS } from '../src/shared/constants.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST_PATH = path.join(ROOT, 'dist', 'bco.user.js');
const EXPECTED_URL = BCO_ARTIFACT_URL;
const ALLOWED_HOSTS = [
  'bondageprojects.com',
  'bondageprojects.elementfx.com',
  'bondageeurope.com',
  'bondage-europe.com',
  'bondage-asia.com',
];
const REQUIRED_HOST_FAMILIES = [
  'bondageprojects.elementfx.com',
  'bondageeurope.com',
  'bondage-europe.com',
  'bondage-asia.com',
];
/**
 * Upper size guard for the readable (non-minified) userscript artifact.
 * Raised from 200 KB to 256 KB in v1.5 while scripts/build.mjs keeps
 * minify:false for maintainability. v1.5.1 disables production preview warm-up
 * registration (source stays optional) and the artifact is about 176 KB;
 * 256 KB stays as headroom for the unminified build.
 */
const MAX_BYTES = 256 * 1024;

const results = [];
function check(name, condition, detail = '') {
  results.push({ name, ok: !!condition, detail });
  const label = condition ? 'PASS' : 'FAIL';
  console.log(`${label}  ${name}${detail ? `  ${detail}` : ''}`);
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function parseMetadata(code) {
  const match = code.match(/\/\/ ==UserScript==([\s\S]*?)\/\/ ==\/UserScript==/);
  if (!match) return null;
  const fields = new Map();
  for (const rawLine of match[1].split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('//')) continue;
    const body = line.slice(2).trim();
    const fieldMatch = body.match(/^@([A-Za-z0-9_-]+)(?:\s+(.*))?$/);
    if (!fieldMatch) continue;
    const key = fieldMatch[1];
    const value = (fieldMatch[2] || '').trim();
    if (!fields.has(key)) fields.set(key, []);
    fields.get(key).push(value);
  }
  return { match, fields };
}

function hostnameOf(pattern) {
  const match = /^https:\/\/([^/]+)\//.exec(pattern);
  if (!match) return '';
  const host = match[1].toLowerCase();
  return host.includes('*') ? '' : host;
}

function hostIsAllowed(host) {
  return ALLOWED_HOSTS.some((allowed) => host === allowed || host === `www.${allowed}`);
}

function isOverlyBroadMatch(pattern) {
  const normalized = pattern.trim();
  if (normalized === '<all_urls>') return true;
  if (/^\*:\/\/\*\/?\*?$/.test(normalized)) return true;
  if (/^https?:\/\/\*\/\*$/.test(normalized)) return true;
  if (/^https?:\/\/\*\/(\*)?$/.test(normalized)) return true;
  return false;
}

async function run() {
  const remoteRequested = process.argv.includes('--remote');
  console.log('BCO distribution verification');
  console.log(`Artifact: ${DIST_PATH}`);

  if (!fs.existsSync(DIST_PATH)) {
    check('dist/bco.user.js exists', false, 'missing file');
    finish();
    return;
  }

  const buffer = fs.readFileSync(DIST_PATH);
  const code = buffer.toString('utf8');
  check('dist/bco.user.js exists', true, `${buffer.length} bytes, sha256 ${sha256(buffer).slice(0, 16)}...`);
  check('artifact size under 256 KB', buffer.length <= MAX_BYTES, `${buffer.length} bytes`);

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const meta = parseMetadata(code);
  check('userscript metadata block present', !!meta);

  if (meta) {
    const { fields } = meta;
    const one = (key) => (fields.get(key) || [])[0] ?? '';
    const all = (key) => fields.get(key) || [];

    const name = one('name');
    check('@name present and mentions BCO', /bco/i.test(name), name ? `"${name}"` : 'missing');
    check('@namespace present', one('namespace').length > 0, one('namespace'));
    check(
      '@version matches package.json',
      one('version') === pkg.version,
      `header "${one('version')}" vs package "${pkg.version}"`,
    );
    check('@description present', one('description').length >= 10, one('description') || 'missing');

    const matches = all('match');
    check('@match present', matches.length > 0, `${matches.length} pattern(s)`);
    if (matches.length > 0) {
      const broad = matches.filter(isOverlyBroadMatch);
      check('no overly broad @match patterns', broad.length === 0, broad.join(', '));
      const valid = matches.filter((pattern) => {
        const host = hostnameOf(pattern);
        return host.length > 0 && hostIsAllowed(host);
      });
      check(
        'every @match targets a Bondage Club host over https',
        valid.length === matches.length,
        matches.filter((pattern) => !valid.includes(pattern)).join(', '),
      );
      const missingFamilies = REQUIRED_HOST_FAMILIES.filter(
        (family) =>
          !matches.some((pattern) => {
            const host = hostnameOf(pattern);
            return host === family || host === `www.${family}`;
          }),
      );
      check('@match covers every official game server family', missingFamilies.length === 0, missingFamilies.join(', '));
      const canonical = [...BCO_MATCH_PATTERNS];
      const canonicalMatch =
        matches.length === canonical.length && matches.every((pattern, index) => pattern === canonical[index]);
      check(
        '@match list matches the canonical BCO match patterns',
        canonicalMatch,
        canonicalMatch
          ? `${canonical.length} canonical patterns from src/shared/constants.js`
          : `header has ${matches.length} pattern(s); see src/shared/constants.js`,
      );
    }

    check('@run-at is document-end', one('run-at') === 'document-end', one('run-at') || 'missing');
    const grants = all('grant');
    check('@grant is exactly none', grants.length === 1 && grants[0] === 'none', JSON.stringify(grants));
    check('@downloadURL is the published artifact URL', one('downloadURL') === EXPECTED_URL, one('downloadURL') || 'missing');
    check('@updateURL is the published artifact URL', one('updateURL') === EXPECTED_URL, one('updateURL') || 'missing');
    check('no @require (no runtime download step)', all('require').length === 0, all('require').join(', '));
  }

  // Syntax check of the complete userscript as a classic script.
  let parsed = true;
  let parseError = '';
  try {
    new vm.Script(code, { filename: 'bco.user.js' });
  } catch (error) {
    parsed = false;
    parseError = String((error && error.message) || error);
  }
  check('userscript body parses as a classic script', parsed, parseError);

  const metaEnd = code.indexOf('// ==/UserScript==');
  const body = metaEnd >= 0 ? code.slice(metaEnd + '// ==/UserScript=='.length) : code;
  check('no direct eval() call in the userscript body', !/(^|[^A-Za-z0-9_$.])eval\s*\(/.test(body));

  if (remoteRequested) {
    console.log('\nRemote verification (--remote)');
    try {
      const response = await fetch(EXPECTED_URL, {
        signal: AbortSignal.timeout(20000),
        headers: { 'cache-control': 'no-cache', pragma: 'no-cache' },
      });
      check('published URL returns HTTP 200', response.status === 200, `HTTP ${response.status}`);
      if (response.status === 200) {
        const remoteBuffer = Buffer.from(await response.arrayBuffer());
        const same = remoteBuffer.equals(buffer);
        check(
          'published artifact bytes equal local dist/bco.user.js',
          same,
          `remote ${remoteBuffer.length} bytes sha256 ${sha256(remoteBuffer)} / local ${buffer.length} bytes sha256 ${sha256(buffer)}`,
        );
        const remoteMeta = parseMetadata(remoteBuffer.toString('utf8'));
        const remoteVersion = remoteMeta ? (remoteMeta.fields.get('version') || [])[0] : '';
        check('published artifact reports package version', remoteVersion === pkg.version, `remote "${remoteVersion}"`);
      }
    } catch (error) {
      check('published URL is reachable', false, String((error && error.message) || error));
    }
  }

  finish();
}

function finish() {
  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length > 0) {
    console.error('FAILED checks:');
    for (const item of failed) console.error(` - ${item.name}${item.detail ? ` (${item.detail})` : ''}`);
    process.exitCode = 1;
  } else {
    console.log('Distribution verification PASSED.');
  }
}

run().catch((error) => {
  console.error('verify-dist crashed:', error);
  process.exitCode = 1;
});
