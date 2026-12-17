#!/usr/bin/env node
// Compute and stamp the deterministic SHA-256 content hash of sw.js APP_SHELL files
// into `const SHELL_VERSION = '...';` in sw.js so any shell code/UI change automatically
// triggers an atomic Service Worker reinstall for offline users.
//
// Usage:
//   node tools/stamp_sw.mjs          # update SHELL_VERSION in sw.js if needed
//   node tools/stamp_sw.mjs --check  # exit 1 if SHELL_VERSION in sw.js is stale
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic, assertKnownFlags } from './_cli.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function parseAppShell(swSrc) {
  const m = swSrc.match(/const APP_SHELL = \[([\s\S]*?)\];/);
  if (!m) throw new Error('Could not locate APP_SHELL array in sw.js');
  const out = [];
  const re = /['"]([^'"]+)['"]/g;
  let item;
  while ((item = re.exec(m[1]))) out.push(item[1]);
  return out;
}

export function extractDocImages(html) {
  const seen = new Set();
  const re = /src="(images\/[^"]+)"/g;
  let m;
  while ((m = re.exec(html))) seen.add(`docs/${m[1]}`);
  return [...seen];
}

export function computeShellVersion(root = ROOT, swSrc = null) {
  const src = swSrc ?? fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  const assetSet = new Set(
    parseAppShell(src).filter((p) => p !== './' && p !== 'data/manifest.json' && p !== 'changelog.md'),
  );
  if (assetSet.has('docs/how_to_solve.html')) {
    const docPath = path.join(root, 'docs/how_to_solve.html');
    if (fs.existsSync(docPath)) {
      const html = fs.readFileSync(docPath, 'utf8');
      for (const img of extractDocImages(html)) {
        if (fs.existsSync(path.join(root, img))) assetSet.add(img);
      }
    }
  }
  const assets = [...assetSet].sort();
  const h = crypto.createHash('sha256');
  for (const rel of assets) {
    h.update(rel);
    h.update('\0');
    h.update(fs.readFileSync(path.join(root, rel)));
    h.update('\0');
  }
  return h.digest('hex').slice(0, 10);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  assertKnownFlags(['check']);
  const checkOnly = process.argv.includes('--check');
  const swPath = path.join(ROOT, 'sw.js');
  const swSrc = fs.readFileSync(swPath, 'utf8');
  const nextVer = computeShellVersion(ROOT, swSrc);
  const m = swSrc.match(/const SHELL_VERSION = '([a-f0-9]+)';/);
  if (!m) {
    console.error('Missing `const SHELL_VERSION = ...;` in sw.js');
    process.exit(1);
  }
  if (m[1] === nextVer) {
    console.log(`sw.js SHELL_VERSION is up to date (${nextVer})`);
    process.exit(0);
  }
  if (checkOnly) {
    console.error(`sw.js SHELL_VERSION is stale: got ${m[1]}, expected ${nextVer}. Run: node tools/stamp_sw.mjs`);
    process.exit(1);
  }
  const updated = swSrc.replace(/const SHELL_VERSION = '[a-f0-9]+';/, `const SHELL_VERSION = '${nextVer}';`);
  writeFileAtomic(swPath, updated);
  console.log(`Updated sw.js SHELL_VERSION: ${m[1]} -> ${nextVer}`);
}
