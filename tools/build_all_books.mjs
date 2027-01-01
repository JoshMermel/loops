#!/usr/bin/env node
// Build all shipped books in data/ from pools in tools/library/ and write data/manifest.json.
// Guarantees zero duplicates across books (--exclude).
import fs from 'node:fs';
import path from 'node:path';
import { parseCsv, symmetryKey } from '../js/logic.js';
import { buildBook } from './build_book.mjs';
import { MANIFEST_META, BOOK_RECIPES } from './catalog.mjs';
import { repoRoot, writeFileIfChanged, assertKnownFlags } from './_cli.mjs';

assertKnownFlags(['only', 'allow-short', 'manifest-only']);

const root = repoRoot(import.meta.url);
const manifestPath = path.join(root, 'data', 'manifest.json');
const allowShort = process.argv.includes('--allow-short');
const manifestOnly = process.argv.includes('--manifest-only');

fs.mkdirSync(path.join(root, 'data'), { recursive: true });

const manifest = MANIFEST_META;
const recipes = BOOK_RECIPES;

const onlyArg = process.argv.find((a, i) => process.argv[i - 1] === '--only')
  || (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7);
const onlySet = onlyArg ? new Set(onlyArg.split(',').map((s) => s.trim()).filter(Boolean)) : null;
if (onlySet) {
  const knownIds = new Set(recipes.map((r) => r.id));
  const unknown = [...onlySet].filter((id) => !knownIds.has(id));
  if (unknown.length) {
    console.error(`Unknown --only book id(s): ${unknown.join(', ')}`);
    process.exit(1);
  }
}

const finalManifest = fs.existsSync(manifestPath)
  ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  : { groups: [], books: [] };
finalManifest.books = finalManifest.books || [];

if (!manifestOnly) {
  const libDir = path.join(root, 'tools', 'library');
  if (!fs.existsSync(libDir)) {
    console.error(`Pool directory not found: ${libDir} (tools/library/ is gitignored). Aborting before modifying data/.`);
    process.exit(1);
  }
  const dirFiles = fs.readdirSync(libDir).filter((f) => f.endsWith('.csv')).sort();
  if (!dirFiles.length) {
    console.error(`Pool directory ${libDir} contains no CSV files. Aborting before modifying data/.`);
    process.exit(1);
  }
  const poolCache = new Map();
  const excludedKeys = new Set();

  if (onlySet) {
    for (const r of recipes) {
      const csvPath = path.join(root, 'data', `${r.id}.csv`);
      if (!onlySet.has(r.id) && fs.existsSync(csvPath)) {
        for (const p of parseCsv(fs.readFileSync(csvPath, 'utf8'))) excludedKeys.add(symmetryKey(p));
      }
    }
  }

  const buildCtx = {
    root,
    excludedKeys,
    poolCache,
    dirFiles,
    manifest: finalManifest,
    writeManifest: false,
    allowShort,
  };

  for (const r of recipes) {
    if (onlySet && !onlySet.has(r.id)) continue;
    buildBook({
      ...r,
      sub: r.sub || '',
      sub2: r.sub2 || '',
      alsoIn: r.alsoIn || [],
    }, buildCtx);
  }
}

// Re-order manifest.books so non-hidden books appear in recipe order, hidden at the end,
// and sync recipe metadata (name/label/group/sub/sub2/alsoIn/blurb) even for skipped untouched books.
const byId = new Map(finalManifest.books.map((b) => [b.id, b]));
for (const r of recipes) {
  const entry = byId.get(r.id);
  if (!entry) continue;
  entry.name = r.name;
  entry.label = r.label;
  entry.group = r.group;
  entry.blurb = r.blurb;
  if (r.sub) entry.sub = r.sub;
  else delete entry.sub;
  if (r.sub2) entry.sub2 = r.sub2;
  else delete entry.sub2;
  if (r.alsoIn?.length) entry.alsoIn = r.alsoIn;
  else delete entry.alsoIn;
}
finalManifest.default = manifest.default;
finalManifest.groups = manifest.groups;
finalManifest.books = [
  ...recipes.map((r) => byId.get(r.id)).filter(Boolean),
  ...finalManifest.books.filter((b) => b.hidden),
];
const wroteManifest = writeFileIfChanged(manifestPath, JSON.stringify(finalManifest, null, 2) + '\n');
console.log(`\n${wroteManifest ? 'Updated' : 'Unchanged'} data/manifest.json with ${finalManifest.books.length} books.`);
