#!/usr/bin/env node
/**
 * BCO production build.
 *
 * Bundles src/entry/userscript.js (ESM, all optimisations) into one classic
 * userscript at dist/bco.user.js and prepends the Violentmonkey metadata block.
 * Runtime dependencies: none. The game's own window.bcModSdk is used at run time.
 *
 * The output is deterministic: no timestamps or build-specific data are added.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import {
  BCO_ARTIFACT_URL,
  BCO_FULL_NAME,
  BCO_REPOSITORY,
  BCO_VERSION,
} from '../src/shared/constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ENTRY = path.join(ROOT, 'src', 'entry', 'userscript.js');
const OUT_FILE = path.join(ROOT, 'dist', 'bco.user.js');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

if (pkg.version !== BCO_VERSION) {
  console.error(
    `Build failed: package.json version (${pkg.version}) does not match BCO_VERSION (${BCO_VERSION}) in src/shared/constants.js.`,
  );
  process.exit(1);
}

/**
 * @match patterns for every official Bondage Club game server family.
 * These cover the game page only (versioned /R<n>/BondageClub/ paths, and the
 * Asia server's /club/R<n>/ path). The launcher page is not matched.
 */
const MATCH_PATTERNS = [
  'https://bondageprojects.elementfx.com/R*/BondageClub/*',
  'https://www.bondageprojects.elementfx.com/R*/BondageClub/*',
  'https://bondageeurope.com/R*/BondageClub/*',
  'https://www.bondageeurope.com/R*/BondageClub/*',
  'https://bondage-europe.com/R*/BondageClub/*',
  'https://www.bondage-europe.com/R*/BondageClub/*',
  'https://bondage-asia.com/club/R*/*',
  'https://www.bondage-asia.com/club/R*/*',
];

const DESCRIPTION =
  'Makes Bondage Club faster and more stable in long sessions. Same game, same look, same features.';

const metadata = [
  '// ==UserScript==',
  `// @name         BCO - ${BCO_FULL_NAME}`,
  `// @namespace    ${BCO_REPOSITORY}`,
  `// @version      ${BCO_VERSION}`,
  `// @description  ${DESCRIPTION}`,
  '// @author       AliciaxxBC',
  `// @homepageURL  ${BCO_REPOSITORY}`,
  `// @supportURL   ${BCO_REPOSITORY}/issues`,
  ...MATCH_PATTERNS.map((pattern) => `// @match        ${pattern}`),
  '// @run-at       document-end',
  '// @grant        none',
  `// @downloadURL  ${BCO_ARTIFACT_URL}`,
  `// @updateURL    ${BCO_ARTIFACT_URL}`,
  '// ==/UserScript==',
].join('\n');

const result = await build({
  entryPoints: [ENTRY],
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: ['es2020'],
  charset: 'utf8',
  legalComments: 'none',
  minify: false,
  treeShaking: true,
  logLevel: 'warning',
});

if (result.errors.length > 0) {
  for (const error of result.errors) console.error(error);
  process.exit(1);
}

const bundled = result.outputFiles[0].text.replace(/\r\n/g, '\n').trimEnd();
const banner = [
  '// BCO - Bondage Club Optimised',
  '// Built by scripts/build.mjs from src/entry/userscript.js. Do not edit dist/bco.user.js directly.',
  '// Uses the official Bondage Club Mod SDK (window.bcModSdk) shipped with the game.',
  '// License: MIT. Source: ' + BCO_REPOSITORY,
].join('\n');

const output = `${metadata}\n\n${banner}\n${bundled}\n`;

fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
fs.writeFileSync(OUT_FILE, output, 'utf8');

const bytes = Buffer.byteLength(output, 'utf8');
const gzipBytes = zlib.gzipSync(Buffer.from(output, 'utf8')).length;
console.log(
  `Built dist/bco.user.js v${BCO_VERSION}: ${bytes} bytes (${gzipBytes} bytes gzip), ${output.split('\n').length} lines.`,
);
