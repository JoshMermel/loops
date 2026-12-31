#!/usr/bin/env node
// Independently re-verify every shipped puzzle in data/manifest.json before publishing.
//
// Usage:
//   node tools/audit_books.mjs [--book id[,id...]] [--jobs N] [--chunk 25] [--rate] [--all]
//
// Checks per puzzle:
//   - all clues, voids, givens, and variant constraints in bounds and valid
//   - stored solution is valid (isSolved)
//   - exactly ONE solution proved independently via exact `solve()` (never trusting human rules)
//   - with --rate: stored tier, rules, and score match a fresh rate(P) and agree with stored solution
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
  parseCsv, compile, solve, decodeSolution, encodeSolution, isSolved, symmetryKey, solutionSymmetryKey,
} from '../js/logic.js';
import { VARIANTS_WITH_RULES as VARIANTS_CANONICAL } from '../js/variants/rules_index.js';
import { hasSwastika2x2Puzzle } from '../js/variants/_regions.js';
import { rate } from '../js/rating.js';
import { makeRng } from '../js/generator.js';
import { repoRoot, arg, verifyRawAndCompile, assertKnownFlags } from './_cli.mjs';

assertKnownFlags(['book', 'all', 'chunk', 'jobs', 'rate', 'worker', 'range']);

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

    const { P, err: rawErr } = verifyRawAndCompile(raw);
    if (rawErr) return fail(rawErr);
    if (!raw.solution || raw.solution.length !== P.N) return fail('missing or wrong-length stored solution');

    const sol = decodeSolution(P, raw.solution);
    if (!isSolved(P, sol.e)) return fail('stored solution is not a valid single-loop solution');

    // Always prove uniqueness independently with exact `solve()` — never let human rules vouch for themselves.
    out.exhaustive++;
    const r = solve(P, { limit: 2, maxNodes: 2000000 });
    if (r.exceeded) return fail('uniqueness not proved: exhaustive search hit node cap');
    if (r.count !== 1) return fail(`found ${r.count} solutions`);
    if (encodeSolution(P, r.solutions[0]) !== raw.solution) return fail('unique solution differs from stored solution');

    if (hasSwastika2x2Puzzle(P)) {
      return fail('contains 2x2 swastika border motif');
    }

    if (withRating) {
      const q = rate(P);
      if (q.tier !== raw.tier || q.score !== raw.score || q.rules !== raw.rules) {
        return fail(`stored ${raw.tier}/${raw.rules}/${raw.score} but rates ${q.tier}/${q.rules}/${q.score}`);
      }
      if (q.solved && encodeSolution(P, q.state) !== raw.solution) {
        return fail('human rules solved to a different solution');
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
    // (skip for inherently full-board region genres like Entry-Exit, Double Back, and Detour)
    if (P.fullBoard && !P.hasRegionVisits && !P.hasDetour && !entry.hidden) {
      const noFull = compile({
        name: raw.name,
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
          ...(raw.regions && raw.regions.length ? { regions: raw.regions } : {}),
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
const problems = [], warnings = [], tasks = [];
const everywhere = new Map();
let total = 0;

for (const entry of booksToAudit) {
  const filePath = path.join(root, entry.file);
  if (!fs.existsSync(filePath)) { problems.push(`${entry.id}: missing file ${entry.file}`); continue; }
  const ps = loadBook(entry);
  total += ps.length;
  if (ps.length !== entry.count) problems.push(`${entry.id}: manifest count ${entry.count} !== file rows ${ps.length}`);
  const names = new Set(), hashes = new Map();
  const solLastIdx = new Map();
  let solRepeats = 0, minSolGap = Infinity;
  const checkSolRepeats = !entry.hidden && ps.length >= 40 && ps[0].rows * ps[0].cols > 36;
  ps.forEach((p, idx) => {
    if (names.has(p.name)) problems.push(`${entry.id}: duplicate puzzle name ${p.name}`);
    names.add(p.name);
    const sk = symmetryKey(p);
    if (hashes.has(sk)) problems.push(`${entry.id}: ${p.name} duplicates ${hashes.get(sk)} (up to symmetry)`);
    else if (!entry.hidden && everywhere.has(sk)) problems.push(`${entry.id}: ${p.name} duplicates ${everywhere.get(sk)} (up to symmetry)`);
    hashes.set(sk, p.name);
    if (!entry.hidden && !everywhere.has(sk)) everywhere.set(sk, `${entry.id}:${p.name}`);
    if (checkSolRepeats) {
      const solK = solutionSymmetryKey(p);
      if (solK) {
        if (solLastIdx.has(solK)) {
          solRepeats++;
          const gap = idx - solLastIdx.get(solK);
          if (gap < minSolGap) minSolGap = gap;
        }
        solLastIdx.set(solK, idx);
      }
    }
  });
  if (checkSolRepeats && solRepeats > 0) {
    warnings.push(`${entry.id}: ${solLastIdx.size}/${ps.length} distinct solution loops (${solRepeats} repeats, min gap ${minSolGap})`);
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
      let done = false;
      child.stdout.on('data', (d) => { buf += d; });
      child.on('error', (err) => {
        if (done) return;
        done = true;
        running--;
        problems.push(`worker spawn failed on ${t.id} ${t.range}: ${err.message}`);
        next();
      });
      child.on('close', (code) => {
        if (done) return;
        done = true;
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
if (warnings.length) {
  console.log(`\nRepeated solution-loop warnings (${warnings.length} book${warnings.length === 1 ? '' : 's'}):`);
  for (const w of warnings) console.log('  - WARN:', w);
}
console.log(`AUDIT PASSED: ${checked} puzzles verified (${exhaustive} via exhaustive search) in ${sec}s.`);
