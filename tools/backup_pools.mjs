#!/usr/bin/env node
// Archive the gitignored tools/library/ puzzle pools to a dated .tar.gz outside the repo.
// Usage: node tools/backup_pools.mjs [--out /path/to/archive.tar.gz]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { repoRoot } from './_cli.mjs';

const root = repoRoot(import.meta.url);
const libDir = path.join(root, 'tools', 'library');

let outPath = null;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--out' && args[i + 1]) {
    outPath = path.resolve(args[++i]);
  } else if (args[i] === '-h' || args[i] === '--help') {
    console.log('Usage: node tools/backup_pools.mjs [--out /path/to/archive.tar.gz]');
    process.exit(0);
  }
}

if (!fs.existsSync(libDir)) {
  console.error(`Pool directory not found: ${libDir}`);
  process.exit(1);
}
const csvFiles = fs.readdirSync(libDir).filter((f) => f.endsWith('.csv'));
if (!csvFiles.length) {
  console.error(`No .csv pool files found in ${libDir}`);
  process.exit(1);
}

if (!outPath) {
  const stamp = new Date().toISOString().slice(0, 10);
  outPath = path.join(os.homedir(), `loops-pools-backup-${stamp}.tar.gz`);
}
fs.mkdirSync(path.dirname(outPath), { recursive: true });
execFileSync('tar', ['-czf', outPath, '-C', root, 'tools/library'], { stdio: 'inherit' });
const sizeMb = (fs.statSync(outPath).size / (1024 * 1024)).toFixed(1);
console.log(`Backed up ${csvFiles.length} pool files to ${outPath} (${sizeMb} MB).`);
