#!/usr/bin/env node
// Independently re-verify every shipped puzzle in data/manifest.json before publishing.
//
// Usage:
//   node tools/audit_books.mjs [--book id[,id...]] [--jobs N] [--chunk 25] [--rate] [--all]
//
// Checks per puzzle:
//   - all clues, voids, givens, and variant constraints in bounds and valid
//   - stored solution is valid (isSolved)
//   - exactly ONE solution proved independently (sound rules, or complete exhaustive search without hitting node cap)
//   - with --rate: stored tier, rules, and score match a fresh rate(P)
// Checks per book / across books:
//   - manifest count equals CSV row count
//   - distinct puzzle names
//   - no duplicates within or across non-hidden books (via symmetryKey)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import {
  parseCsv, compile, solve, decodeSolution, encodeSolution, isSolved, symmetryKey,
} from '../js/logic.js';
import { VARIANTS_CANONICAL } from '../js/variants/index.js';
import { rate, solvedByRules, FIRST_LOOKAHEAD } from '../js/rating.js';
import { makeRng } from '../js/generator.js';
import { repoRoot, arg } from './_cli.mjs';

const root = repoRoot(import.meta.url);
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'data', 'manifest.json'), 'utf8'));
const loadBook = (entry) => parseCsv(fs.readFileSync(path.join(root, entry.file), 'utf8'));

if (process.argv.includes('--worker')) {
  const entry = manifest.books.find((b) => b.id === arg('worker'));
  const [from, to] = arg('range').split('-').map(Number);
  const withRating = process.argv.includes('--rate');
  const out = { checked: 0, bad: [], exhaustive: 0 };

  loadBook(entry).slice(from, to).forEach((raw, k) => {
    const name = raw.name;
    const fail = (why) => out.bad.push(`${entry.id} #${from + k + 1} ${name}: ${why}`);
    out.checked++;

    const seenV = new Set();
    for (const v of raw.voids || []) {
      let idx;
      if (v.i !== undefined) {
        if (!Number.isInteger(v.i) || v.i < 0) return fail('void outside the board');
        idx = v.i;
      } else {
        if (v.r < 0 || v.c < 0 || v.r >= raw.rows || v.c >= raw.cols) return fail('void outside the board');
        idx = v.r * raw.cols + v.c;
      }
      if (seenV.has(idx)) return fail('duplicate void');
      seenV.add(idx);
    }
    const allVoids = new Set(seenV);
    for (const v of VARIANTS_CANONICAL) {
      if (!v.auditPreVoid) continue;
      const res = v.auditPreVoid(raw, seenV);
      if (res.err) return fail(res.err);
      for (const idx of res.cells) allVoids.add(idx);
    }
    const seen = new Set();
    for (const c of raw.clues) {
      if (c.r < 0 || c.c < 0 || c.r >= raw.rows || c.c >= raw.cols) return fail('clue outside the board');
      const idx = c.r * raw.cols + c.c;
      if (allVoids.has(idx)) return fail('clue on void/castle cell');
      if (seen.has(idx)) return fail('two clues on one cell');
      seen.add(idx);
      if (c.t !== 'W' && c.t !== 'B' && c.t !== 'G') return fail(`bad clue type "${c.t}"`);
    }
    const seenG = new Set();
    const givenWalls = new Set();
    for (const gv of raw.givens || []) {
      if (gv.v !== 0 && gv.v !== 1) return fail(`bad given value "${gv.v}"`);
      if (gv.edge !== undefined) {
        if (!Number.isInteger(gv.edge) || gv.edge < 0) return fail('given edge outside the board');
        const ek = `E${gv.edge}`;
        if (seenG.has(ek)) return fail('duplicate given edge');
        seenG.add(ek);
        if (gv.v === 0) givenWalls.add(ek);
        continue;
      }
      if (gv.dir !== 'H' && gv.dir !== 'V') return fail(`bad given dir "${gv.dir}"`);
      if (gv.r < 0 || gv.c < 0 || (gv.dir === 'H' ? (gv.r >= raw.rows || gv.c >= raw.cols - 1) : (gv.r >= raw.rows - 1 || gv.c >= raw.cols))) {
        return fail('given edge outside the board');
      }
      const a = gv.r * raw.cols + gv.c;
      const b = gv.dir === 'H' ? a + 1 : a + raw.cols;
      if (allVoids.has(a) || allVoids.has(b)) return fail('given edge touches a void/castle cell');
      const ek = `${gv.r}:${gv.c}:${gv.dir}`;
      if (seenG.has(ek)) return fail('duplicate given edge');
      seenG.add(ek);
      if (gv.v === 0) givenWalls.add(ek);
    }
    const rawAuditCtx = { allVoids, seenCircles: seen, givenWalls };
    for (const v of VARIANTS_CANONICAL) {
      if (!v.auditRaw) continue;
      const err = v.auditRaw(raw, rawAuditCtx);
      if (err) return fail(err);
    }

    let P;
    try { P = compile(raw); } catch (e) { return fail(`does not compile: ${e.message}`); }
    for (const v of VARIANTS_CANONICAL) {
      if (!v.active(P) || !v.auditCompiled) continue;
      const err = v.auditCompiled(P);
      if (err) return fail(err);
    }
    if (!raw.solution || raw.solution.length !== P.N) return fail('missing or wrong-length stored solution');

    const sol = decodeSolution(P, raw.solution);
    if (!isSolved(P, sol.e)) return fail('stored solution is not a valid single-loop solution');

    // Prove uniqueness independently (sound non-lookahead rules first, else complete exhaustive search)
    const byRules = solvedByRules(P, FIRST_LOOKAHEAD);
    if (byRules.solved) {
      if (encodeSolution(P, byRules.state) !== raw.solution) return fail('sound rules solved to a different solution');
    } else {
      out.exhaustive++;
      const r = solve(P, { limit: 2, maxNodes: 2000000 });
      if (r.exceeded) return fail('uniqueness not proved: exhaustive search hit node cap');
      if (r.count !== 1) return fail(`found ${r.count} solutions`);
      if (encodeSolution(P, r.solutions[0]) !== raw.solution) return fail('unique solution differs from stored solution');
    }

    if (withRating) {
      const q = rate(P);
      if (q.tier !== raw.tier || q.score !== raw.score || q.rules !== raw.rules) {
        return fail(`stored ${raw.tier}/${raw.rules}/${raw.score} but rates ${q.tier}/${q.rules}/${q.score}`);
      }
    }

    const proveNonUnique = (altP, baseSeed) => {
      let alt = solve(altP, { limit: 2, maxNodes: 50000 });
      for (let t = 0; t < 5 && alt.count < 2 && alt.exceeded; t++) {
        alt = solve(altP, { limit: 2, maxNodes: 100000, rng: makeRng(baseSeed + t * 997) });
      }
      return alt;
    };

    const variantFieldsOf = (src) => {
      const fields = {};
      for (const v of VARIANTS_CANONICAL) {
        if (src[v.field] && src[v.field].length) fields[v.field] = src[v.field];
      }
      return fields;
    };

    // Verify full-board necessity: dropping `fullBoard` must leave >= 2 valid solutions
    if (P.fullBoard && !entry.hidden) {
      const noFull = compile({
        name: raw.name,
        ...(raw.grid && raw.grid !== 'square' ? { grid: raw.grid } : {}),
        rows: raw.rows,
        cols: raw.cols,
        clues: raw.clues,
        ...variantFieldsOf(raw),
        ...(raw.voids && raw.voids.length ? { voids: raw.voids } : {}),
        ...(raw.givens && raw.givens.length ? { givens: raw.givens } : {}),
        fullBoard: false,
      });
      const alt = proveNonUnique(noFull, 12345 + from + k);
      if (alt.exceeded && alt.count < 2) return fail('fullBoard necessity not proved: hit node cap');
      if (alt.count < 2) return fail('fullBoard rule is redundant (uniquely solvable without fullBoard)');
      // For Castle Wall + Hamilton cycle, also verify Castle Wall clues themselves aren't redundant given plain voids + fullBoard
      const activeList = VARIANTS_CANONICAL.filter((v) => v.active(P));
      if (activeList.length === 1 && activeList[0].auditDropClues && P.clueCells.length === 0) {
        const dropOpts = {
          name: raw.name,
          ...(raw.grid && raw.grid !== 'square' ? { grid: raw.grid } : {}),
          rows: raw.rows,
          cols: raw.cols,
          clues: [],
          ...(raw.voids && raw.voids.length ? { voids: raw.voids } : {}),
          ...(raw.givens && raw.givens.length ? { givens: raw.givens } : {}),
          fullBoard: true,
        };
        activeList[0].auditDropClues(raw, dropOpts);
        const altCw = proveNonUnique(compile(dropOpts), 67890 + from + k);
        if (altCw.exceeded && altCw.count < 2) return fail(`${activeList[0].id}-full ${activeList[0].auditLabel} necessity not proved: hit node cap`);
        if (altCw.count < 2) return fail(`${activeList[0].auditLabel} are redundant on ${activeList[0].id}-full (plain voids + fullBoard already unique)`);
      }
    }

    // Verify mutual necessity across any 2-way or 3-way clue-family hybrid:
    // dropping any one active clue family (while keeping all others + fullBoard/voids/givens) must leave >= 2 solutions.
    if (!entry.hidden) {
      const families = [];
      if (P.clueCells.length > 0) families.push({ key: 'clues', label: 'Masyu circles', seed: 23456, v: null });
      for (const v of VARIANTS_CANONICAL) {
        if (v.active(P)) families.push({ key: v.field, label: v.auditLabel, seed: v.auditSeed, v });
      }
      if (families.length >= 2) {
        const fullOpts = {
          name: raw.name,
          rows: raw.rows,
          cols: raw.cols,
          clues: raw.clues,
          ...variantFieldsOf(raw),
          ...(P.fullBoard ? { fullBoard: true } : {}),
          ...(raw.voids && raw.voids.length ? { voids: raw.voids } : {}),
          ...(raw.givens && raw.givens.length ? { givens: raw.givens } : {}),
        };
        for (const fam of families) {
          const dropOpts = { ...fullOpts, [fam.key]: [] };
          if (fam.v && fam.v.auditDropClues) fam.v.auditDropClues(raw, dropOpts);
          const withoutFam = compile(dropOpts);
          const alt = proveNonUnique(withoutFam, fam.seed + from + k);
          if (alt.exceeded && alt.count < 2) return fail(`hybrid ${fam.label} necessity not proved: hit node cap`);
          if (alt.count < 2) return fail(`${fam.label} are redundant on hybrid (uniquely solvable without them)`);
        }
      }
    }
  });

  process.stdout.write(JSON.stringify(out) + '\n');
  process.exit(0);
}

// Main coordinator
const only = arg('book', '') ? arg('book').split(',').filter(Boolean) : null;
const includeHidden = process.argv.includes('--all');
const userChunk = arg('chunk', null);
const chunk = userChunk !== null ? Math.trunc(+userChunk) : 25;
if (!Number.isFinite(chunk) || chunk < 1) {
  console.error(`Invalid --chunk "${userChunk}" (must be a positive integer)`);
  process.exit(1);
}
const rawJobs = arg('jobs', null);
const jobs = rawJobs !== null ? Math.trunc(+rawJobs) : Math.max(2, os.availableParallelism() - 1);
if (!Number.isFinite(jobs) || jobs < 1) {
  console.error(`Invalid --jobs "${rawJobs}" (must be a positive integer)`);
  process.exit(1);
}
const withRating = process.argv.includes('--rate');

if (only) {
  const knownIds = new Set(manifest.books.map((b) => b.id));
  const unknown = only.filter((id) => !knownIds.has(id));
  if (unknown.length) {
    console.error(`Unknown --book id(s): ${unknown.join(', ')}. Known: ${[...knownIds].join(', ')}`);
    process.exit(1);
  }
}

const booksToAudit = manifest.books.filter((b) => (only ? only.includes(b.id) : includeHidden || !b.hidden));
if (!booksToAudit.length) {
  console.error('No books matched audit selection.');
  process.exit(1);
}
const problems = [], tasks = [];
const everywhere = new Map();
let total = 0;

for (const entry of booksToAudit) {
  const filePath = path.join(root, entry.file);
  if (!fs.existsSync(filePath)) { problems.push(`${entry.id}: missing file ${entry.file}`); continue; }
  const ps = loadBook(entry);
  total += ps.length;
  if (ps.length !== entry.count) problems.push(`${entry.id}: manifest count ${entry.count} !== file rows ${ps.length}`);
  const names = new Set(), hashes = new Map();
  for (const p of ps) {
    if (names.has(p.name)) problems.push(`${entry.id}: duplicate puzzle name ${p.name}`);
    names.add(p.name);
    const sk = symmetryKey(p);
    if (hashes.has(sk)) problems.push(`${entry.id}: ${p.name} duplicates ${hashes.get(sk)} (up to symmetry)`);
    else if (!entry.hidden && everywhere.has(sk)) problems.push(`${entry.id}: ${p.name} duplicates ${everywhere.get(sk)} (up to symmetry)`);
    hashes.set(sk, p.name);
    if (!entry.hidden && !everywhere.has(sk)) everywhere.set(sk, `${entry.id}:${p.name}`);
  }
  const bigBook = ps.length > 0 && ps[0].rows * ps[0].cols >= 225;
  const bookChunk = userChunk ? chunk
    : bigBook ? Math.min(chunk, 3)
    : booksToAudit.length === 1 ? Math.min(chunk, Math.max(4, Math.ceil(ps.length / jobs)))
    : chunk;
  for (let from = 0; from < ps.length; from += bookChunk) {
    tasks.push({ id: entry.id, range: `${from}-${Math.min(ps.length, from + bookChunk)}` });
  }
}

console.log(`Auditing ${total} puzzles across ${booksToAudit.length} books (${tasks.length} chunks, ${jobs} workers${withRating ? ', with --rate' : ''})...`);
let checked = 0, exhaustive = 0, running = 0;
const t0 = Date.now();

await new Promise((resolve) => {
  const next = () => {
    if (!tasks.length && !running) return resolve();
    while (running < jobs && tasks.length) {
      const t = tasks.shift();
      running++;
      const args = [fileURLToPath(import.meta.url), '--worker', t.id, '--range', t.range, ...(withRating ? ['--rate'] : [])];
      const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] });
      let buf = '';
      child.stdout.on('data', (d) => { buf += d; });
      child.on('close', (code) => {
        running--;
        if (code !== 0) {
          problems.push(`worker failed on ${t.id} ${t.range} (exit ${code})`);
        } else {
          try {
            const res = JSON.parse(buf.trim());
            checked += res.checked;
            exhaustive += res.exhaustive;
            problems.push(...res.bad);
          } catch (err) {
            problems.push(`worker output parse failed on ${t.id} ${t.range}: ${err.message}`);
          }
        }
        next();
      });
    }
  };
  next();
});

const sec = ((Date.now() - t0) / 1000).toFixed(2);
if (!problems.length && checked !== total) {
  problems.push(`checked ${checked} puzzles, expected ${total}`);
}
if (problems.length) {
  console.error(`\nAUDIT FAILED (${problems.length} problems in ${sec}s):`);
  for (const p of problems.slice(0, 40)) console.error('  -', p);
  process.exit(1);
}
console.log(`AUDIT PASSED: ${checked} puzzles verified (${exhaustive} via exhaustive search) in ${sec}s.`);
