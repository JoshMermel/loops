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
import zlib from 'node:zlib';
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

const fmtMb = (bytes) => {
  const mb = bytes / 1_000_000;
  return mb < 10 ? (Math.round(mb * 2) / 2).toString() : String(Math.round(mb));
};

/** Compute offline download (gzip) and stored (raw) byte totals and formatted label. */
export function computeOfflineSizes(root = ROOT, swSrc = null) {
  const src = swSrc ?? fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  const files = new Set(parseAppShell(src).filter((p) => p !== './'));
  const docPath = path.join(root, 'docs/how_to_solve.html');
  if (files.has('docs/how_to_solve.html') && fs.existsSync(docPath)) {
    const html = fs.readFileSync(docPath, 'utf8');
    for (const img of extractDocImages(html)) {
      if (fs.existsSync(path.join(root, img))) files.add(img);
    }
  }
  const manifestPath = path.join(root, 'data', 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    for (const b of manifest.books || []) {
      if (b.file && fs.existsSync(path.join(root, b.file))) files.add(b.file);
    }
  }
  let rawBytes = 0;
  let gzBytes = 0;
  for (const rel of files) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) continue;
    const buf = fs.readFileSync(full);
    rawBytes += buf.length;
    gzBytes += zlib.gzipSync(buf, { level: 6 }).length;
  }
  return { rawBytes, gzBytes, label: `~${fmtMb(gzBytes)} MB download, ~${fmtMb(rawBytes)} MB stored` };
}

/** Compute rounded offline download (gzip) and stored (raw) MB sizes across app shell, doc images, and books. */
export function computeOfflineSizeLabel(root = ROOT, swSrc = null) {
  return computeOfflineSizes(root, swSrc).label;
}

/**
 * True if `label` has the exact deterministic raw stored MB and a gzip download MB within ±5% of
 * `gzBytes` (accommodating minor ~1-2% compression-ratio variance across zlib/Node versions on
 * rounding boundaries, while still catching genuinely stale size labels).
 */
export function isOfflineSizeLabelAcceptable(label, { rawBytes, gzBytes }) {
  const m = /^~(\d+(?:\.5)?) MB download, ~(\d+(?:\.5)?) MB stored$/.exec(label || '');
  if (!m) return false;
  if (m[2] !== fmtMb(rawBytes)) return false;
  const dl = Number(m[1]);
  const lo = Number(fmtMb(gzBytes * 0.95));
  const hi = Number(fmtMb(gzBytes * 1.05));
  return dl >= lo && dl <= hi;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  assertKnownFlags(['check']);
  const checkOnly = process.argv.includes('--check');
  const swPath = path.join(ROOT, 'sw.js');
  const swSrc = fs.readFileSync(swPath, 'utf8');

  // 1. Keep offline size estimates in js/offline_ui.js and index.html in sync with actual corpus/shell sizes.
  const sizes = computeOfflineSizes(ROOT, swSrc);
  const expectedSizeLabel = sizes.label;
  const sizeTargets = [
    {
      rel: 'js/offline_ui.js',
      re: /export const OFFLINE_SIZE_LABEL = '([^']+)';/,
      replace: (src) => src.replace(/export const OFFLINE_SIZE_LABEL = '[^']+';/, `export const OFFLINE_SIZE_LABEL = '${expectedSizeLabel}';`),
    },
    {
      rel: 'index.html',
      re: /id="offline-desc">Save the app and all puzzle books \(([^)]+)\)/,
      replace: (src) => src.replace(
        /(id="offline-desc">Save the app and all puzzle books \()[^)]+(\))/,
        `$1${expectedSizeLabel}$2`,
      ),
    },
  ];
  const staleSizes = [];
  const seenLabels = new Set();
  for (const t of sizeTargets) {
    const full = path.join(ROOT, t.rel);
    const cur = fs.readFileSync(full, 'utf8');
    const m = cur.match(t.re);
    if (!m) {
      console.error(`Missing offline size label in ${t.rel}`);
      process.exit(1);
    }
    seenLabels.add(m[1]);
    if (checkOnly) {
      if (!isOfflineSizeLabelAcceptable(m[1], sizes)) {
        staleSizes.push(`${t.rel}: got "${m[1]}", expected "${expectedSizeLabel}"`);
      }
    } else if (m[1] !== expectedSizeLabel) {
      writeFileAtomic(full, t.replace(cur));
      console.log(`Updated ${t.rel} offline size label: ${m[1]} -> ${expectedSizeLabel}`);
    }
  }
  if (checkOnly && seenLabels.size > 1) {
    staleSizes.push(`mismatched offline size labels across files: ${[...seenLabels].join(' vs ')}`);
  }
  if (staleSizes.length) {
    console.error(`Offline size label is stale (${staleSizes.join('; ')}). Run: node tools/stamp_sw.mjs`);
    process.exit(1);
  }

  // 2. Compute SHELL_VERSION after any size-label edits to js/offline_ui.js or index.html.
  const nextVer = computeShellVersion(ROOT, swSrc);
  const m = swSrc.match(/const SHELL_VERSION = '([a-f0-9]+)';/);
  if (!m) {
    console.error('Missing `const SHELL_VERSION = ...;` in sw.js');
    process.exit(1);
  }
  if (m[1] === nextVer) {
    console.log(`sw.js SHELL_VERSION is up to date (${nextVer}; ${expectedSizeLabel})`);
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
