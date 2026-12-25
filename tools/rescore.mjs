#!/usr/bin/env node
// Re-rate every puzzle in the given CSV files (default: all books in data/ and pools in tools/library/)
// and rewrite their rules / tier / score columns in place. Run after changing costs/tiers in js/rating.js.
//
// Usage:
//   node tools/rescore.mjs [file.csv ...] [--dry] [--jobs N] [--min-tier Hard]
//                          [--for-rule id[,id...]] [--verify]
//
// Options:
//   --dry                 Compute changes without writing CSVs
//   --jobs N              Worker thread count (default: CPU parallelism)
//   --min-tier Tier       Skip puzzles currently below Tier (Beginner|Medium|Hard|Expert)
//   --for-rule id[,id...] Skip puzzles/files where none of the listed RULES ids can apply
//   --verify              Verify raw/compiled invariants, solution validity, independent exact `solve()`
//                         uniqueness, cross-book duplicates, and manifest counts before writing any CSV.
//                         (Full-board and hybrid mutual-necessity checks live in `tools/audit_books.mjs`,
//                         needed when generating/rebuilding books; pure rescoring never changes clues.)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import {
  compile, parseCsv, toCsv, solve, decodeSolution, encodeSolution, isSolved, symmetryKey,
} from '../js/logic.js';
import { VARIANTS_CANONICAL } from '../js/variants/index.js';
import { RULES, rate, ruleApplies } from '../js/rating.js';
import { repoRoot, byOrder, measureOrderDrift, verifyRawAndCompile, writeFileAtomic, assertKnownFlags } from './_cli.mjs';

if (!isMainThread) {
  parentPort.on('message', ({ id, p, verify }) => {
    if (!verify) {
      const r = rate(compile(p));
      parentPort.postMessage({ id, rules: r.rules, tier: r.tier, score: r.score });
      return;
    }
    const check = verifyRawAndCompile(p);
    if (check.err) {
      parentPort.postMessage({ id, err: check.err });
      return;
    }
    const { P } = check;
    if (!p.solution || p.solution.length !== P.N) {
      parentPort.postMessage({ id, err: 'missing or wrong-length stored solution' });
      return;
    }
    const sol = decodeSolution(P, p.solution);
    if (!isSolved(P, sol.e)) {
      parentPort.postMessage({ id, err: 'stored solution is not a valid single-loop solution' });
      return;
    }
    const ex = solve(P, { limit: 2, maxNodes: 2000000 });
    if (ex.exceeded) {
      parentPort.postMessage({ id, err: 'uniqueness not proved: exhaustive search hit node cap' });
      return;
    }
    if (ex.count !== 1) {
      parentPort.postMessage({ id, err: `found ${ex.count} solutions` });
      return;
    }
    if (encodeSolution(P, ex.solutions[0]) !== p.solution) {
      parentPort.postMessage({ id, err: 'unique solution differs from stored solution' });
      return;
    }
    const r = rate(P);
    if (r.solved && encodeSolution(P, r.state) !== p.solution) {
      parentPort.postMessage({ id, err: 'rate() solved to a different solution' });
      return;
    }
    parentPort.postMessage({ id, rules: r.rules, tier: r.tier, score: r.score, exhaustive: true });
  });
} else {
  assertKnownFlags(['dry', 'verify', 'jobs', 'min-tier', 'for-rule']);
  const t0 = Date.now();
  const root = repoRoot(import.meta.url);
  const args = process.argv.slice(2);
  const dry = args.includes('--dry');
  const verify = args.includes('--verify');
  const ji = args.indexOf('--jobs');
  const rawJobs = ji >= 0 ? Number(args[ji + 1]) : os.availableParallelism();
  if (!Number.isFinite(rawJobs) || rawJobs < 1) {
    console.error(`Invalid --jobs value: ${args[ji + 1]}`);
    process.exit(1);
  }
  const jobs = Math.max(1, Math.trunc(rawJobs));
  const mti = args.indexOf('--min-tier');
  const TIER_ORD = { Beginner: 0, Medium: 1, Hard: 2, Expert: 3 };
  const minTierOrd = mti >= 0 ? (TIER_ORD[args[mti + 1]] ?? 0) : 0;

  const fri = args.indexOf('--for-rule');
  let forRules = null;
  if (fri >= 0) {
    const rawIds = String(args[fri + 1] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!rawIds.length) { console.error('--for-rule requires one or more rule ids'); process.exit(1); }
    forRules = rawIds.map((id) => {
      const r = RULES.find((x) => x.id === id);
      if (!r) { console.error(`Unknown rule id for --for-rule: "${id}"`); process.exit(1); }
      return r;
    });
  }

  const valueIdx = new Set();
  if (ji >= 0) valueIdx.add(ji + 1);
  if (mti >= 0) valueIdx.add(mti + 1);
  if (fri >= 0) valueIdx.add(fri + 1);
  let files = args.filter((a, i) => !a.startsWith('--') && !valueIdx.has(i));

  if (!files.length) {
    const walk = (d) => (fs.existsSync(d)
      ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (
        e.isDirectory()
          ? (e.name.startsWith('_') ? [] : walk(path.join(d, e.name)))
          : e.name.endsWith('.csv') ? [path.join(d, e.name)] : []
      ))
      : []);
    files = [...walk(path.join(root, 'data')), ...walk(path.join(root, 'tools', 'library'))];
  }

  // Fast clue-type signature for --for-rule filtering (compiles at most 1 sample puzzle per unique signature)
  const sigCache = new Map();
  const puzzleMatchesRules = (p) => {
    if (!forRules) return true;
    let hasW = 0, hasB = 0, hasG = 0;
    if (p.clues) {
      for (let i = 0; i < p.clues.length; i++) {
        const t = p.clues[i].t;
        if (t === 'W') hasW = 1; else if (t === 'B') hasB = 1; else if (t === 'G') hasG = 1;
      }
    }
    const sig = [
      hasW, hasB, hasG,
      p.fullBoard ? 1 : 0,
      p.voids?.length ? 1 : 0,
      p.regions?.length ? 1 : 0,
      p.regionVisits?.[0]?.k || 0,
      ...VARIANTS_CANONICAL.map((v) => (p[v.field]?.length ? 1 : 0)),
    ].join(':');
    if (sigCache.has(sig)) return sigCache.get(sig);
    const P = compile(p);
    const ok = forRules.some((r) => ruleApplies(r, P, { hasGray: P.grays.length > 0 }));
    sigCache.set(sig, ok);
    return ok;
  };

  const isSorted = (ps) => ps.every((p, i) => !i || byOrder(ps[i - 1], p) <= 0);
  const dataDir = path.join(root, 'data') + path.sep;

  const books = [];
  const tasks = [];
  let skippedFiles = 0;
  for (const f of files) {
    const ps = parseCsv(fs.readFileSync(f, 'utf8'));
    if (!ps.length) continue;
    const isShippedBook = path.resolve(f).startsWith(dataDir);
    const book = { f, ps, isShippedBook, wasSorted: isSorted(ps), changed: 0, left: 0 };
    ps.forEach((p, i) => {
      const ord = p.rules === 'unsolved' ? 3 : (TIER_ORD[p.tier] ?? 3);
      if (ord < minTierOrd) return;
      if (!puzzleMatchesRules(p)) return;
      book.left++;
      tasks.push({ book, i, cells: p.rows * p.cols });
    });
    if (book.left === 0) {
      if (forRules) skippedFiles++;
      continue;
    }
    books.push(book);
  }
  if (skippedFiles) {
    console.log(`Skipped ${skippedFiles} file(s) where ${forRules.map((r) => r.id).join('/')} cannot apply.`);
  }
  if (!tasks.length) { console.log('No matching CSV puzzles found.'); process.exit(0); }
  tasks.sort((a, b) => b.cells - a.cells);

  const verifyBad = [];
  const pendingWrites = [];
  const highDriftBooks = [];
  let verifiedCount = 0;
  let exhaustiveCount = 0;
  let booksRemaining = books.length;

  const finishAll = () => {
    if (highDriftBooks.length) {
      console.log(`\nOrder-drift summary: ${highDriftBooks.length} shipped book(s) above 25% adjacent score inversions:`);
      for (const line of highDriftBooks) console.log(`  - ${line}`);
    }
    if (!verify) return;
    const shippedProcessed = books.filter((b) => b.isShippedBook);
    if (shippedProcessed.length) {
      const manifestPath = path.join(root, 'data', 'manifest.json');
      if (fs.existsSync(manifestPath)) {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const byRel = new Map(shippedProcessed.map((b) => [path.relative(root, b.f), b]));
        const globalKeys = new Map();
        for (const entry of manifest.books) {
          const b = byRel.get(entry.file);
          const ps = b ? b.ps : parseCsv(fs.readFileSync(path.join(root, entry.file), 'utf8'));
          if (b) {
            if (ps.length !== entry.count) verifyBad.push(`${entry.id}: manifest count ${entry.count} !== CSV rows ${ps.length}`);
            const names = new Set();
            const tiers = {};
            for (const p of ps) {
              if (names.has(p.name)) verifyBad.push(`${entry.id}: duplicate puzzle name ${p.name}`);
              names.add(p.name);
              tiers[p.tier] = (tiers[p.tier] || 0) + 1;
            }
            if (entry.tiers) {
              for (const t of new Set([...Object.keys(entry.tiers), ...Object.keys(tiers)])) {
                if ((entry.tiers[t] || 0) !== (tiers[t] || 0)) {
                  verifyBad.push(`${entry.id}: manifest tier ${t} count ${entry.tiers[t] || 0} !== CSV ${tiers[t] || 0}`);
                }
              }
            }
          }
          if (!entry.hidden) {
            ps.forEach((p, idx) => {
              const key = symmetryKey(p);
              if (globalKeys.has(key)) {
                const prev = globalKeys.get(key);
                if (b || byRel.has(prev.file)) {
                  verifyBad.push(`${entry.id} #${idx + 1} ${p.name}: duplicate of ${prev.id} #${prev.num} ${prev.name}`);
                }
              } else {
                globalKeys.set(key, { id: entry.id, file: entry.file, num: idx + 1, name: p.name });
              }
            });
          }
        }
      }
    }
    const sec = ((Date.now() - t0) / 1000).toFixed(2);
    if (verifyBad.length) {
      console.error(`\nVERIFY FAILED (${verifyBad.length} problem${verifyBad.length === 1 ? '' : 's'} in ${sec}s; no CSV files were written):`);
      verifyBad.slice(0, 40).forEach((s) => console.error(`  - ${s}`));
      if (verifyBad.length > 40) console.error(`  ... and ${verifyBad.length - 40} more`);
      process.exit(1);
    }
    if (!dry) {
      for (const { f, ps } of pendingWrites) writeFileAtomic(f, toCsv(ps));
    }
    console.log(`\nVERIFY PASSED: ${verifiedCount} puzzles verified (${exhaustiveCount} via exact solve) in ${sec}s.`);
  };

  const finish = (book) => {
    const { f, ps, isShippedBook, wasSorted, changed } = book;
    // Never reorder shipped books in data/ (preserves sequential BOOK-001..N names)
    let note = '';
    if (wasSorted && !isShippedBook) {
      ps.sort(byOrder);
      note = ', kept sorted';
    } else if (isShippedBook) {
      const drift = measureOrderDrift(ps);
      if (drift.inversions > 0 || drift.tierInversions > 0) {
        const tierNote = drift.tierInversions ? `, ${drift.tierInversions} tier inversions` : '';
        note = ` (drift: ${drift.inversions}/${drift.sameTierPairs} [${drift.pct.toFixed(1)}%] score inversions${tierNote})`;
        if (drift.pct > 25 || drift.tierInversions > 0) {
          highDriftBooks.push(`${path.relative(root, f)}: ${drift.inversions}/${drift.sameTierPairs} (${drift.pct.toFixed(1)}%)${tierNote}`);
        }
      }
    }
    if (!dry) {
      if (verify) pendingWrites.push({ f, ps });
      else writeFileAtomic(f, toCsv(ps));
    }
    console.log(`${path.relative(root, f)}: ${ps.length} puzzles, ${changed} changed${note}`);
    if (!--booksRemaining) finishAll();
  };

  let next = 0;
  const pending = new Map();
  const workersDone = new WeakSet();
  const feed = (w) => {
    if (next >= tasks.length) { workersDone.add(w); w.terminate(); return; }
    const id = next++;
    pending.set(id, tasks[id]);
    w.postMessage({ id, p: tasks[id].book.ps[tasks[id].i], verify });
  };

  for (let k = 0; k < Math.min(jobs, tasks.length); k++) {
    const w = new Worker(new URL(import.meta.url));
    w.on('message', ({ id, rules, tier, score, err, exhaustive }) => {
      const t = pending.get(id);
      pending.delete(id);
      const p = t.book.ps[t.i];
      if (verify) {
        verifiedCount++;
        if (exhaustive) exhaustiveCount++;
        if (err) {
          verifyBad.push(`${path.relative(root, t.book.f)} #${t.i + 1} ${p.name}: ${err}`);
        } else {
          if (p.rules !== rules || p.tier !== tier || p.score !== score) t.book.changed++;
          p.rules = rules; p.tier = tier; p.score = score;
        }
      } else {
        if (p.rules !== rules || p.tier !== tier || p.score !== score) t.book.changed++;
        p.rules = rules; p.tier = tier; p.score = score;
      }
      if (!--t.book.left) finish(t.book);
      feed(w);
    });
    w.on('error', (e) => { console.error(e); process.exit(1); });
    w.on('exit', (code) => {
      if (!workersDone.has(w)) {
        console.error(`rescore worker exited unexpectedly (code ${code})`);
        process.exit(1);
      }
    });
    feed(w);
  }
}
