#!/usr/bin/env node
// Lightweight performance & startup-weight benchmark for Loops.
//
// Usage:
//   node tools/bench.mjs [--startup] [--hints] [--genre <name>] [--json]
//
// Reports:
//   1. Main-thread static ES module startup graph from js/main.js (file count & uncompressed KB).
//   2. Per-genre rate() and exact solve() timings on tough Hard/Expert + BIG samples.
//   3. Single-step Hint (nextStep()) p95 & max latency on tough BIG / Expert+ boards.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, parseCsv, solve, initialState, isSolved } from '../js/logic.js';
import { rate, nextStep } from '../js/rating.js';
import { applySets } from '../js/topology.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const onlyStartup = args.includes('--startup');
const onlyHints = args.includes('--hints');
const asJson = args.includes('--json');
const genreIdx = args.indexOf('--genre');
const genreFilter = genreIdx >= 0 ? args[genreIdx + 1] : null;

/** Measure static ES import graph rooted at `entryRel` (relative to repo root). */
function measureStartupGraph(entryRel = 'js/main.js') {
  const visited = new Set();
  const files = [];
  const re = /(?:import|export)\s+(?:[^"'`]*?\s+from\s+)?['"](\.[^'"]+)['"]/g;
  const walk = (rel) => {
    const norm = path.normalize(rel);
    if (visited.has(norm)) return;
    const abs = path.join(ROOT, norm);
    if (!fs.existsSync(abs)) return;
    visited.add(norm);
    const src = fs.readFileSync(abs, 'utf8');
    files.push({ file: norm, bytes: Buffer.byteLength(src, 'utf8') });
    for (const m of src.matchAll(re)) {
      walk(path.join(path.dirname(norm), m[1]));
    }
  };
  walk(entryRel);
  files.sort((a, b) => b.bytes - a.bytes);
  const totalBytes = files.reduce((a, f) => a + f.bytes, 0);
  return { fileCount: files.length, totalBytes, totalKB: +(totalBytes / 1024).toFixed(1), top: files.slice(0, 8) };
}

/** Benchmark a book's toughest standard H/E slice (tail) + BIG slice. */
function benchBook(label, relPath, heCount = 10, bigCount = 5) {
  const abs = path.join(ROOT, relPath);
  if (!fs.existsSync(abs)) return null;
  const rows = parseCsv(fs.readFileSync(abs, 'utf8'));
  const big = rows.filter((r) => r.rows > 8 || r.cols > 8).slice(0, bigCount);
  const he = rows.filter((r) => !(r.rows > 8 || r.cols > 8) && (r.tier === 'Hard' || r.tier === 'Expert')).slice(-heCount);

  const runSlice = (slice) => {
    if (!slice.length) return null;
    let rateMs = 0, rateMax = 0, solveMs = 0, solveMax = 0;
    for (let i = 0; i < slice.length; i++) {
      const P = compile(slice[i]);
      let t = performance.now();
      rate(P);
      let dt = performance.now() - t;
      rateMs += dt;
      if (dt > rateMax) rateMax = dt;
      t = performance.now();
      solve(P);
      dt = performance.now() - t;
      solveMs += dt;
      if (dt > solveMax) solveMax = dt;
    }
    return {
      n: slice.length,
      rateAvg: +(rateMs / slice.length).toFixed(1),
      rateMax: +rateMax.toFixed(1),
      solveAvg: +(solveMs / slice.length).toFixed(2),
      solveMax: +solveMax.toFixed(1),
    };
  };

  return { label, he: runSlice(he), big: runSlice(big) };
}

/** Measure single-step Hint (`nextStep()`) latency distribution across a puzzle's full human solve. */
function benchSingleStepHints(label, relPath, pickFn) {
  const abs = path.join(ROOT, relPath);
  if (!fs.existsSync(abs)) return null;
  const rows = parseCsv(fs.readFileSync(abs, 'utf8'));
  const picks = pickFn(rows);
  const times = [];
  let maxMs = 0, maxRule = '';
  for (let pi = 0; pi < picks.length; pi++) {
    const P = compile(picks[pi]);
    const st = initialState(P);
    const F = Math.max(0, (P.rows - 1) * (P.cols - 1));
    if (F > 0) st.face = new Uint8Array(F);
    for (let guard = 0; guard < 1500; guard++) {
      if (isSolved(P, st.e)) break;
      const t = performance.now();
      const step = nextStep(P, st);
      const dt = performance.now() - t;
      times.push(dt);
      if (dt > maxMs) { maxMs = dt; maxRule = step ? step.rule : 'none'; }
      if (!step || !applySets(st, step.sets)) break;
    }
  }
  times.sort((a, b) => a - b);
  const n = times.length;
  const p50 = n ? times[Math.floor(n * 0.5)] : 0;
  const p95 = n ? times[Math.floor(n * 0.95)] : 0;
  const p99 = n ? times[Math.floor(n * 0.99)] : 0;
  return {
    label,
    puzzles: picks.length,
    steps: n,
    p50: +p50.toFixed(2),
    p95: +p95.toFixed(1),
    p99: +p99.toFixed(1),
    max: +maxMs.toFixed(1),
    maxRule,
  };
}

const BOOKS = [
  ['masyu', 'data/masyu-8x8-hard.csv'],
  ['slither', 'data/slither-7x7-hard.csv'],
  ['detour', 'data/detour-8x8.csv'],
  ['doubleback', 'data/doubleback-8x8.csv'],
  ['maxiloop', 'data/maxiloop-8x8.csv'],
  ['vslither', 'data/vslither-7x7.csv'],
  ['waterwalk', 'data/waterwalk-8x8.csv'],
  ['switchback', 'data/switchback-8x8.csv'],
  ['turncoat', 'data/turncoat-8x8.csv'],
  ['innieoutie', 'data/innieoutie-8x8.csv'],
  ['corridorelbow', 'data/corridorelbow-8x8.csv'],
  ['dotchi', 'data/dotchi-8x8.csv'],
  ['mukkonn', 'data/mukkonn-8x8.csv'],
];

const HINT_TARGETS = [
  ['detour BIG', 'data/detour-8x8.csv', (rows) => rows.filter((r) => r.rows > 8 || r.cols > 8).slice(-3)],
  ['doubleback BIG', 'data/doubleback-8x8.csv', (rows) => rows.filter((r) => r.rows > 8 || r.cols > 8).slice(-3)],
  ['switchback BIG', 'data/switchback-8x8.csv', (rows) => rows.filter((r) => r.rows > 8 || r.cols > 8).slice(-3)],
  ['vslither BIG', 'data/vslither-7x7.csv', (rows) => rows.filter((r) => r.rows > 8 || r.cols > 8).slice(-3)],
  ['waterwalk BIG', 'data/waterwalk-8x8.csv', (rows) => rows.filter((r) => r.rows > 8 || r.cols > 8).slice(-3)],
  ['turncoat E+', 'data/turncoat-8x8.csv', (rows) => rows.filter((r) => r.tier === 'Expert').slice(-3)],
];

const result = {};
result.startup = measureStartupGraph('js/main.js');

if (!onlyStartup && !onlyHints) {
  result.genres = [];
  for (const [label, rel] of BOOKS) {
    if (genreFilter && label !== genreFilter) continue;
    const rec = benchBook(label, rel);
    if (rec) result.genres.push(rec);
  }
}

if (!onlyStartup) {
  result.hints = [];
  for (const [label, rel, pick] of HINT_TARGETS) {
    if (genreFilter && !label.startsWith(genreFilter)) continue;
    const rec = benchSingleStepHints(label, rel, pick);
    if (rec) result.hints.push(rec);
  }
}

if (asJson) {
  console.log(JSON.stringify(result, null, 2));
} else {
  const s = result.startup;
  console.log(`=== Startup Static JS Graph (js/main.js) ===`);
  console.log(`  ${s.fileCount} files, ${s.totalKB} KB uncompressed`);
  for (const f of s.top) console.log(`    ${(f.bytes / 1024).toFixed(1).padStart(6)} KB  ${f.file}`);

  if (result.genres) {
    console.log('\n=== Per-Genre rate() & solve() (tail H/E + BIG sample) ===');
    for (const g of result.genres) {
      const he = g.he ? `H/E(${g.he.n}): rate ${String(g.he.rateAvg).padStart(5)}ms (max ${String(g.he.rateMax).padStart(5)}ms), solve ${String(g.he.solveAvg).padStart(5)}ms` : '';
      const big = g.big ? ` | BIG(${g.big.n}): rate ${String(g.big.rateAvg).padStart(6)}ms (max ${String(g.big.rateMax).padStart(6)}ms), solve ${String(g.big.solveAvg).padStart(5)}ms` : '';
      console.log(`  ${g.label.padEnd(14)} ${he}${big}`);
    }
  }

  if (result.hints) {
    console.log('\n=== Single-Step Hint (nextStep) Latency ===');
    for (const h of result.hints) {
      console.log(`  ${h.label.padEnd(16)} (${h.steps} steps): p50=${String(h.p50).padStart(5)}ms  p95=${String(h.p95).padStart(5)}ms  p99=${String(h.p99).padStart(5)}ms  max=${String(h.max).padStart(6)}ms (${h.maxRule})`);
    }
  }
}
