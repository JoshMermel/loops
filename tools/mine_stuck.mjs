#!/usr/bin/env node
// Mine pre-filled "almost solved, stuck" endgame puzzles across each top-level genre:
//   - Section 1 (`Expert`, up to `--target`, default 24): tight stall states right before
//     `imagineChain` / `tryEdge` where all named human rules stalled.
//   - Section 2 (`Expert+`, up to `--ep-target`, default 12): genuinely `unsolved` ("beyond hints")
//     puzzles pre-filled right up to the point where the entire solver (including `imagineChain`
//     and `tryEdge`) gives up with 0 deductive steps left.
//
// Pre-fills already-proved loop segments and non-trivial ✕ walls as locked `givens`, verifies
// exact uniqueness, genre-clue necessity, zero hash collisions with existing shipped books,
// and exact re-rating (`imagineChain`/`tryEdge` for Expert, `unsolved` for Expert+).
//
// Writes pools to `tools/library/stuck_<genre>.csv` for `tools/build_all_books.mjs`.
import fs from 'node:fs';
import path from 'node:path';
import {
  compile, parseCsv, toCsv, initialState, solve, isSolved, decodeSolution, encodeSolution,
  symmetryKey, puzzleHash, E_UNKNOWN, E_ON, E_OFF,
} from '../js/logic.js';
import { applySets } from '../js/topology.js';
import { rate, nextSteps } from '../js/rating.js';
import { emptyMarks } from '../js/session.js';
import { reconcileAutoX } from '../js/marks.js';
import { computeHint } from '../js/hintstep.js';
import { VARIANTS_CANONICAL } from '../js/variants/index.js';
import { checkHybridNecessity, makeRng } from '../js/gen/core.js';
import { repoRoot, arg, writeFileAtomic, verifyRawAndCompile, assertKnownFlags } from './_cli.mjs';

assertKnownFlags(['only', 'target', 'ep-target', 'report', 'clean-existing']);

const root = repoRoot(import.meta.url);
const libDir = path.join(root, 'tools', 'library');
fs.mkdirSync(libDir, { recursive: true });

const TARGET = Math.max(4, Number(arg('target', 24)));
const EP_TARGET = Math.max(0, Number(arg('ep-target', 12)));
const ONLY = arg('only', '') ? new Set(arg('only', '').split(',').filter(Boolean)) : null;
const REPORT_PATH = arg('report', '');
const CLEAN_EXISTING = process.argv.includes('--clean-existing');

const GENRE_SPECS = [
  {
    id: 'masyu',
    pool: 'stuck_masyu',
    title: 'Masyu',
    sources: ['data/masyu-8x8-expert.csv', 'data/masyu-12x12-expert.csv', 'data/masyu-8x8-hard.csv'],
    epSources: [
      'tools/library/balanced_8x8.csv',
      'tools/library/white_8x8.csv',
      'tools/library/black_10x10.csv',
      'tools/library/shaped_swiss_10x10.csv',
      'tools/library/sym_mirror_10x10.csv',
      'tools/library/sym_rot180_10x10.csv',
      'tools/library/sym_transpose_10x10.csv',
      'tools/library/balanced_12x12.csv',
      'tools/library/sky_6x20.csv',
    ],
  },
  {
    id: 'slither',
    pool: 'stuck_slither',
    title: 'Slitherlink',
    sources: ['data/slither-7x7-expert.csv', 'data/slither-10x10-expert.csv', 'data/slither-7x7-hard.csv'],
    epSources: [
      'tools/library/hunt_slither_ep.csv',
      'tools/library/slither_sym_transpose_9x9.csv',
      'tools/library/slither_sym_mirror_9x9.csv',
      'tools/library/slither_sym_rot180_9x9.csv',
      'tools/library/slither_swiss_10x10.csv',
      'tools/library/slither_sky_6x18.csv',
    ],
  },
  {
    id: 'midloop',
    pool: 'stuck_midloop',
    title: 'Mid-loop',
    sources: ['data/midloop-7x7-expert.csv', 'data/midloop-10x10-expert.csv', 'data/midloop-7x7-hard.csv'],
    epSources: [
      'tools/library/midloop_even_7x7.csv',
      'tools/library/midloop_odd_9x9.csv',
      'tools/library/midloop_sym_mirror_9x9.csv',
      'tools/library/midloop_sym_rot180_9x9.csv',
      'tools/library/midloop_sym_transpose_9x9.csv',
      'tools/library/midloop_swiss_10x10.csv',
      'tools/library/midloop_sky_6x18.csv',
    ],
  },
  {
    id: 'castle',
    pool: 'stuck_castle',
    title: 'Castle Wall',
    sources: ['data/castle-7x7-expert.csv', 'data/castle-10x10-expert.csv', 'data/castle-7x7-hard.csv'],
    epSources: [
      'tools/library/castle_allgray_8x8.csv',
      'tools/library/castle_allblack_8x8.csv',
      'tools/library/castle_sym_mirror_9x9.csv',
      'tools/library/castle_sym_rot180_9x9.csv',
      'tools/library/castle_sym_transpose_9x9.csv',
      'tools/library/castle_sky_6x18.csv',
    ],
  },
  {
    id: 'corral',
    pool: 'stuck_corral',
    title: 'Corral',
    sources: [
      'data/corral-7x7-expert.csv',
      'tools/library/hunt_corral_ep.csv',
      'data/corral-10x10-expert.csv',
      'data/corral-7x7-hard.csv',
      'tools/library/corral_8x8.csv',
      'tools/library/corral_11x11.csv',
      'tools/library/corral_sym_mirror_9x9.csv',
      'tools/library/corral_sym_rot180_9x9.csv',
      'tools/library/corral_sym_transpose_9x9.csv',
      'tools/library/corral_sky_6x18.csv',
    ],
    epSources: [
      'tools/library/hunt_corral_ep.csv',
      'tools/library/corral_8x8.csv',
      'tools/library/corral_11x11.csv',
      'tools/library/corral_13x13.csv',
      'tools/library/corral_sym_mirror_9x9.csv',
      'tools/library/corral_sym_rot180_9x9.csv',
      'tools/library/corral_sym_transpose_9x9.csv',
      'tools/library/corral_sky_6x18.csv',
    ],
  },
  {
    id: 'geradeweg',
    pool: 'stuck_geradeweg',
    title: 'Geradeweg',
    sources: ['data/geradeweg-8x8-expert.csv', 'data/geradeweg-10x10-expert.csv', 'data/geradeweg-8x8-hard.csv'],
    epSources: [
      'tools/library/geradeweg_8x8.csv',
      'tools/library/geradeweg_10x10.csv',
      'tools/library/geradeweg_12x12.csv',
      'tools/library/geradeweg_sym_mirror_9x9.csv',
      'tools/library/geradeweg_sym_rot180_9x9.csv',
      'tools/library/geradeweg_sym_transpose_9x9.csv',
      'tools/library/geradeweg_sky_6x18.csv',
    ],
  },
  {
    id: 'shingoki',
    pool: 'stuck_shingoki',
    title: 'Shingoki',
    sources: ['data/shingoki-8x8-expert.csv', 'data/shingoki-10x10-expert.csv', 'data/shingoki-8x8-hard.csv'],
    epSources: [
      'tools/library/shingoki_8x8.csv',
      'tools/library/shingoki_10x10.csv',
      'tools/library/shingoki_12x12.csv',
      'tools/library/shingoki_sym_mirror_9x9.csv',
      'tools/library/shingoki_sym_rot180_9x9.csv',
      'tools/library/shingoki_sym_transpose_9x9.csv',
      'tools/library/shingoki_sky_6x18.csv',
    ],
  },
  {
    id: 'balance',
    pool: 'stuck_balance',
    title: 'Balance Loop',
    sources: ['data/balance-8x8-expert.csv', 'data/balance-10x10-expert.csv', 'data/balance-8x8-hard.csv'],
    epSources: [
      'tools/library/balance_8x8.csv',
      'tools/library/balance_unnum_8x8.csv',
      'tools/library/balance_10x10.csv',
      'tools/library/balance_12x12.csv',
      'tools/library/balance_sym_mirror_9x9.csv',
      'tools/library/balance_sym_rot180_9x9.csv',
      'tools/library/balance_sym_transpose_9x9.csv',
      'tools/library/balance_sky_6x18.csv',
    ],
  },
  {
    id: 'simple',
    pool: 'stuck_simple',
    title: 'Simple Loop',
    sources: ['data/simple-mixed-8x8.csv', 'data/simple-lines-8x8.csv', 'data/simple-walls-8x8.csv'],
    epSources: [
      'tools/library/hunt_simple_ep.csv',
    ],
  },
];

const STALL_RULES = new Set(['imagineChain', 'tryEdge']);

/** Collect puzzleHashes from all non-stuck shipped books so mined endgames never collide. */
function loadShippedHashes() {
  const hashes = new Set();
  const dataDir = path.join(root, 'data');
  if (!fs.existsSync(dataDir)) return hashes;
  for (const f of fs.readdirSync(dataDir)) {
    if (!f.endsWith('.csv') || f.endsWith('-stuck.csv')) continue;
    for (const p of parseCsv(fs.readFileSync(path.join(dataDir, f), 'utf8'))) {
      hashes.add(puzzleHash(p));
    }
  }
  return hashes;
}

/**
 * Build clean pre-filled `givens` from solver state `st`:
 *   - All proved `E_ON` loop segments (except Mid-loop edge dots)
 *   - Fixed-point Auto-X-reduced `E_OFF` (`×`) edges: drops every `×` that `reconcileAutoX`
 *     (`useShade: false`) already derives from `ON + remaining locked ×s`, while guaranteeing
 *     `ON ∪ lockedOff ∪ AutoX(ON ∪ lockedOff)` equals the exact solver edge state `st.e`.
 */
function buildCleanGivens(P, st) {
  const midEdges = new Set();
  if (P.hasMidloop) {
    for (const ml of P.midloop) if (ml.dir !== 'C' && ml.edge >= 0) midEdges.add(ml.edge);
  }
  const onGivens = [];
  const fullOff = [];
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] < 0 || midEdges.has(x)) continue;
    const i = x >> 1;
    const r = (i / P.cols) | 0;
    const c = i % P.cols;
    const dir = (x & 1) ? 'V' : 'H';
    if (st.e[x] === E_ON) onGivens.push({ r, c, dir, v: 1 });
    else if (st.e[x] === E_OFF) fullOff.push({ r, c, dir, v: 0, _x: x });
  }
  const evalAuto = (offList) => {
    const cleanOff = offList.map(({ r, c, dir, v }) => ({ r, c, dir, v }));
    const Ptest = compile(cloneRawWithGivens(P, [...onGivens, ...cleanOff]));
    const m = emptyMarks(Ptest);
    reconcileAutoX(Ptest, m, true, { useShade: false });
    return m;
  };
  const m0 = evalAuto([]);
  let kept = fullOff.filter((g) => m0.edges[g._x] !== 2);
  const dropped = fullOff.filter((g) => m0.edges[g._x] === 2);

  let changed = true;
  while (changed) {
    changed = false;
    for (let i = kept.length - 1; i >= 0; i--) {
      const cand = kept[i];
      const trial = kept.filter((_, j) => j !== i);
      const m = evalAuto(trial);
      if (m.edges[cand._x] === 2 && dropped.every((d) => m.edges[d._x] === 2)) {
        kept = trial;
        dropped.push(cand);
        changed = true;
      }
    }
  }
  return [...onGivens, ...kept.map(({ r, c, dir, v }) => ({ r, c, dir, v }))];
}

function sameEdgeState(P, eA, eB) {
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] < 0) continue;
    if (eA[x] !== eB[x]) return false;
  }
  return true;
}

function cloneRawWithGivens(raw, givens, name = raw.name) {
  const out = {
    name,
    rows: raw.rows,
    cols: raw.cols,
    clues: raw.clues || [],
    ...(givens && givens.length ? { givens } : {}),
    ...(raw.voids && raw.voids.length ? { voids: raw.voids } : {}),
    ...(raw.fullBoard ? { fullBoard: true } : {}),
    ...(raw.regions && raw.regions.length ? { regions: raw.regions } : {}),
  };
  for (const v of VARIANTS_CANONICAL) {
    if (raw[v.field] && raw[v.field].length) out[v.field] = raw[v.field];
  }
  return out;
}

/** Verify the genre's own clues (or fullBoard on Simple Loop) are genuinely required to finish the prefilled endgame. */
function genreCluesStillNeeded(P2, raw2, rand) {
  if (P2.fullBoard) {
    return checkHybridNecessity(P2, rand, { maxNodes: 40000 });
  }
  const hasClues = P2.clueCells.length > 0;
  const activeVars = VARIANTS_CANONICAL.filter((v) => v.active(P2));
  if (activeVars.length >= 2 || (hasClues && activeVars.length >= 1)) {
    return checkHybridNecessity(P2, rand, { maxNodes: 40000 });
  }
  const dropOpts = {
    name: `${raw2.name}_drop`,
    rows: raw2.rows,
    cols: raw2.cols,
    clues: [],
    ...(raw2.voids && raw2.voids.length ? { voids: raw2.voids } : {}),
    ...(raw2.givens && raw2.givens.length ? { givens: raw2.givens } : {}),
  };
  if (activeVars.length === 1 && activeVars[0].auditDropClues) {
    activeVars[0].auditDropClues(raw2, dropOpts);
  }
  const alt = solve(compile(dropOpts), { limit: 2, maxNodes: 40000, rng: rand });
  return alt.count >= 2;
}

function countStateEdges(P, st, sol) {
  let totalActive = 0, decided = 0, unk = 0, unkOn = 0;
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] < 0) continue;
    totalActive++;
    if (st.e[x] === E_UNKNOWN) {
      unk++;
      if (sol.e[x] === E_ON) unkOn++;
    } else {
      decided++;
    }
  }
  const pct = totalActive > 0 ? decided / totalActive : 0;
  return { totalActive, decided, unk, unkOn, pct };
}

/** Extract the tightest "almost solved, stalled on named rules" Expert endgame snapshot from one puzzle. */
function extractBestEndgame(raw, rand, shippedHashes) {
  const P = compile(raw);
  const sol = decodeSolution(P, raw.solution);
  const rated = rate(P);

  const st = initialState(P);
  const snapshots = [];

  const recordSnap = (stallRule) => {
    const { decided, unk, unkOn, pct } = countStateEdges(P, st, sol);
    if (pct >= 0.45 && unk >= 6 && unk <= 44 && unkOn >= 3) {
      snapshots.push({ stallRule, e: st.e.slice(), decided, unk, unkOn, pct });
    }
  };

  for (let i = 0; i < rated.steps.length; i++) {
    const step = rated.steps[i];
    if (step.info && step.info.bookkeeping) {
      nextSteps(P, st, null, null, 0);
      continue;
    }
    if (STALL_RULES.has(step.rule)) {
      nextSteps(P, st, null, null, 0);
      recordSnap(step.rule);
    }
    if (step.sets && step.sets.length) {
      applySets(st, step.sets);
    }
  }

  if (!snapshots.length) return null;

  const rankRule = (r) => (r === 'tryEdge' ? 2 : 1);
  snapshots.sort((a, b) => (
    rankRule(b.stallRule) - rankRule(a.stallRule)
    || Math.abs(a.unk - 16) - Math.abs(b.unk - 16)
    || b.pct - a.pct
  ));

  for (const snap of snapshots.slice(0, 2)) {
    const stSnap = initialState(P);
    stSnap.e.set(snap.e);
    const givens = buildCleanGivens(P, stSnap);
    if (givens.length < 4) continue;

    const raw2 = cloneRawWithGivens(raw, givens, `${raw.name}_STUCK`);
    const { P: P2, err } = verifyRawAndCompile(raw2);
    if (err) continue;
    if (shippedHashes.has(puzzleHash(P2))) continue;

    const ex = solve(P2, { limit: 2, maxNodes: 250000 });
    if (ex.exceeded || ex.count !== 1) continue;
    const solStr = encodeSolution(P2, ex.solutions[0]);
    if (solStr !== raw.solution) continue;

    const r2 = rate(P2);
    if (!r2.solved || !STALL_RULES.has(r2.rules)) continue;
    const mAuto = emptyMarks(P2);
    reconcileAutoX(P2, mAuto, true, { useShade: false });
    const firstHint = computeHint(P2, mAuto);
    const firstRule = firstHint.hints?.[0]?.rule || r2.rules;
    if (!STALL_RULES.has(firstRule)) continue;

    if (!genreCluesStillNeeded(P2, raw2, rand)) continue;

    P2.solution = solStr;
    P2.tier = r2.tier;
    P2.rules = r2.rules;
    P2.score = r2.score;
    return {
      puzzle: P2,
      meta: {
        source: raw.name,
        size: `${raw.cols}x${raw.rows}`,
        pct: Math.round(snap.pct * 100),
        unk: snap.unk,
        unkOn: snap.unkOn,
        givens: givens.length,
        stallRule: r2.rules,
        firstRule,
        score: r2.score,
        isExpertPlus: false,
      },
    };
  }
  return null;
}

/**
 * Extract a genuinely "truly stuck" (`Expert+` / `rules === 'unsolved'`) pre-filled endgame from a raw
 * `Expert+` puzzle. Freezes all solver-proved edges into clean `givens` and polishes up to 2 passes if
 * freezing `givens` unlocks any further edge deductions, requiring 0 remaining edge deductions and
 * `!r2.solved` (`rules === 'unsolved'`). Prefers instant-stuck (`nonBk === 0`) when ranking.
 */
function extractExpertPlusEndgame(raw, rand, shippedHashes) {
  const P0 = compile(raw);
  const sol = decodeSolution(P0, raw.solution);
  const r0 = rate(P0);
  if (r0.solved) return null;

  let curSt = r0.state;
  if (isSolved(P0, curSt.e)) return null;

  let finalP = null;
  let finalRaw = null;
  let finalRated = null;
  let finalGivens = null;
  let finalStats = null;
  let finalNonBk = 0;

  for (let pass = 0; pass < 2; pass++) {
    const givens = buildCleanGivens(P0, curSt);
    const raw2 = cloneRawWithGivens(raw, givens, `${raw.name}_EP`);
    const { P: P2, err } = verifyRawAndCompile(raw2);
    if (err) return null;

    const r2 = rate(P2);
    if (r2.solved) return null; // freezing givens let the solver break through

    const mAuto = emptyMarks(P2);
    reconcileAutoX(P2, mAuto, true, { useShade: false });
    const hAuto = computeHint(P2, mAuto);
    const nonBk = r2.steps.filter((s) => !(s.info && s.info.bookkeeping));
    const stats = countStateEdges(P0, r2.state, sol);
    if (stats.unk < 6 || stats.unkOn < 3) return null;

    finalP = P2;
    finalRaw = raw2;
    finalRated = r2;
    finalGivens = givens;
    finalStats = stats;
    finalNonBk = hAuto.kind === 'stuck' ? 0 : nonBk.length;

    if (sameEdgeState(P0, r2.state.e, curSt.e)) break;
    // Polish: absorb newly unlocked edge deductions so the starting board has 0 provable non-Auto-X edges left
    curSt = r2.state;
  }

  if (!finalP || finalRated.solved) return null;
  if (!sameEdgeState(P0, finalRated.state.e, curSt.e)) return null;
  if (shippedHashes.has(puzzleHash(finalP))) return null;

  const ex = solve(finalP, { limit: 2, maxNodes: 300000 });
  if (ex.exceeded || ex.count !== 1) return null;
  const solStr = encodeSolution(finalP, ex.solutions[0]);
  if (solStr !== raw.solution) return null;

  if (!genreCluesStillNeeded(finalP, finalRaw, rand)) return null;

  finalP.solution = solStr;
  finalP.tier = finalRated.tier;
  finalP.rules = finalRated.rules;
  finalP.score = finalRated.score;
  return {
    puzzle: finalP,
    meta: {
      source: raw.name,
      size: `${raw.cols}x${raw.rows}`,
      pct: Math.round(finalStats.pct * 100),
      unk: finalStats.unk,
      unkOn: finalStats.unkOn,
      givens: finalGivens.length,
      stallRule: finalRated.rules,
      firstRule: finalNonBk === 0 ? 'unsolved' : `unsolved (${finalNonBk} face-only)`,
      faceOnlySteps: finalNonBk,
      score: finalRated.score,
      isExpertPlus: true,
    },
  };
}

const shippedHashes = loadShippedHashes();
const reportLines = ['# Stuck Endgames — Expert-Solver Review Summary\n'];
const rand = makeRng(20261226);

for (const spec of GENRE_SPECS) {
  if (ONLY && !ONLY.has(spec.id)) continue;
  const t0 = Date.now();
  const outPath = path.join(libDir, `${spec.pool}.csv`);

  if (CLEAN_EXISTING) {
    if (!fs.existsSync(outPath)) {
      console.log(`[${spec.id}] skipped (missing ${spec.pool}.csv)`);
      continue;
    }
    const existing = parseCsv(fs.readFileSync(outPath, 'utf8'));
    const cleaned = [];
    let beforeOff = 0, afterOff = 0, keptOrig = 0;
    for (const raw of existing) {
      const origOffCount = (raw.givens || []).filter((g) => g.v === 0).length;
      beforeOff += origOffCount;
      const P = compile(raw);
      const st0 = initialState(P);
      nextSteps(P, st0, null, null, 0);
      const givens = buildCleanGivens(P, st0);
      const raw2 = cloneRawWithGivens(raw, givens, raw.name);
      const { P: P2, err } = verifyRawAndCompile(raw2);
      let ok = !err && !shippedHashes.has(puzzleHash(P2));
      let r2 = null;
      if (ok) {
        const ex = solve(P2, { limit: 2, maxNodes: 300000 });
        ok = !ex.exceeded && ex.count === 1 && encodeSolution(P2, ex.solutions[0]) === raw.solution;
      }
      if (ok) {
        r2 = rate(P2);
        const wantUnsolved = raw.rules === 'unsolved';
        ok = wantUnsolved ? !r2.solved : (r2.solved && STALL_RULES.has(r2.rules));
      }
      if (ok && !genreCluesStillNeeded(P2, raw2, rand)) ok = false;
      if (ok) {
        P2.solution = raw.solution;
        P2.tier = r2.tier;
        P2.rules = r2.rules;
        P2.score = r2.score;
        cleaned.push(P2);
        afterOff += givens.filter((g) => g.v === 0).length;
      } else {
        cleaned.push(raw);
        afterOff += origOffCount;
        keptOrig++;
      }
    }
    writeFileAtomic(outPath, toCsv(cleaned));
    const dt = ((Date.now() - t0) / 1000).toFixed(1);
    const pctDrop = beforeOff > 0 ? Math.round(((beforeOff - afterOff) * 100) / beforeOff) : 0;
    console.log(`[${spec.id}] cleaned ${cleaned.length} puzzles in ${dt}s: locked × ${beforeOff} -> ${afterOff} (-${pctDrop}%)${keptOrig ? ` (${keptOrig} kept original)` : ''}`);
    continue;
  }

  const expCandidates = [];
  const epCandidates = [];
  const seenKey = new Set();

  // 1. Mine Expert (named-rule-stalled) endgames
  for (const rel of spec.sources) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) continue;
    const rows = parseCsv(fs.readFileSync(full, 'utf8'));
    const interesting = rows
      .filter((p) => p.rules !== 'unsolved' && (p.tier === 'Expert' || p.tier === 'Hard'))
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    const cap = interesting.length > 320 ? 320 : interesting.length;
    for (let k = 0; k < cap && expCandidates.length < TARGET * 3; k++) {
      const hit = extractBestEndgame(interesting[k], rand, shippedHashes);
      if (!hit) continue;
      const sk = symmetryKey(hit.puzzle);
      if (seenKey.has(sk)) continue;
      seenKey.add(sk);
      expCandidates.push(hit);
    }
    if (expCandidates.length >= TARGET * 2) break;
  }

  // 2. Mine Expert+ (truly stuck — beyond hints) endgames
  if (EP_TARGET > 0 && spec.epSources) {
    const seenEpSrc = new Set();
    for (const rel of spec.epSources) {
      if (epCandidates.length >= EP_TARGET * 2) break;
      const full = path.join(root, rel);
      if (!fs.existsSync(full)) continue;
      const rows = parseCsv(fs.readFileSync(full, 'utf8')).filter((p) => p.rules === 'unsolved');
      for (const raw of rows) {
        if (epCandidates.length >= EP_TARGET * 2) break;
        const srcSk = symmetryKey(raw);
        if (seenEpSrc.has(srcSk)) continue;
        seenEpSrc.add(srcSk);
        const hit = extractExpertPlusEndgame(raw, rand, shippedHashes);
        if (!hit) continue;
        const sk = symmetryKey(hit.puzzle);
        if (seenKey.has(sk)) continue;
        seenKey.add(sk);
        epCandidates.push(hit);
      }
    }
  }

  const scoreExp = (c) => (
    (c.puzzle.rows * c.puzzle.cols <= 81 ? 0 : 12)
    + Math.abs(c.meta.unk - 16)
    - (c.meta.stallRule === 'tryEdge' ? 4 : 0)
    - (c.meta.pct * 0.15)
  );
  const scoreEp = (c) => (
    (c.meta.faceOnlySteps === 0 ? 0 : 8 + Math.min(12, c.meta.faceOnlySteps * 0.5))
    + (c.meta.givens >= 4 ? 0 : c.meta.givens >= 1 ? 15 : 40)
    + (c.puzzle.rows * c.puzzle.cols <= 100 ? 0 : 12)
    + Math.abs(c.meta.unk - 36) * 0.5
    - (c.meta.pct * 0.3)
  );
  expCandidates.sort((a, b) => scoreExp(a) - scoreExp(b));
  epCandidates.sort((a, b) => scoreEp(a) - scoreEp(b));

  const expTake = expCandidates.slice(0, TARGET);
  const epTake = epCandidates.slice(0, EP_TARGET);
  const picked = [...expTake, ...epTake];

  writeFileAtomic(outPath, toCsv(picked.map((c) => c.puzzle)));

  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`[${spec.id}] mined ${picked.length} (${expTake.length} Expert, ${epTake.length} Expert+ from ${epCandidates.length} EP hits) in ${dt}s -> ${spec.pool}.csv`);
  reportLines.push(`## ${spec.title} (\`${spec.id}-stuck\`, ${picked.length} puzzles: ${expTake.length} Expert, ${epTake.length} Expert+)\n`);
  reportLines.push('| # | Section | Source | Size | Pre-filled | Undecided (loop) | Stall rule | Score |');
  reportLines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  picked.forEach((c, idx) => {
    const m = c.meta;
    const sec = m.isExpertPlus ? 'Expert+' : 'Expert';
    reportLines.push(`| ${idx + 1} | ${sec} | ${m.source} | ${m.size} | ${m.pct}% (${m.givens} givens) | ${m.unk} (${m.unkOn} on) | \`${m.stallRule}\` | ${m.score} |`);
  });
  reportLines.push('');
}

if (REPORT_PATH) {
  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  writeFileAtomic(REPORT_PATH, reportLines.join('\n'));
  console.log(`\nWrote summary report -> ${REPORT_PATH}`);
}
