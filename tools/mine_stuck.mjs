#!/usr/bin/env node
// Mine pre-filled "almost solved, stuck on named rules" endgame puzzles across each top-level genre.
//
// For every source puzzle, replays the human solver's exact trace and snapshots tight stall states right
// before `imagineChain` / `tryEdge` (or at the final stalled state of `Expert+` puzzles). Pre-fills the
// already-proved loop segments and non-trivial ✕ walls as locked `givens`, verifies exact uniqueness,
// genre-clue necessity, and that the resulting board still immediately requires `imagineChain`/`tryEdge`
// or stays `unsolved` (`Expert+`).
//
// Writes pools to `tools/library/stuck_<genre>.csv` for `tools/build_all_books.mjs`.
import fs from 'node:fs';
import path from 'node:path';
import {
  compile, parseCsv, toCsv, initialState, solve, isSolved, decodeSolution, encodeSolution,
  symmetryKey, E_UNKNOWN, E_ON, E_OFF,
} from '../js/logic.js';
import { applySets } from '../js/topology.js';
import { rate, nextSteps } from '../js/rating.js';
import { VARIANTS_CANONICAL } from '../js/variants/index.js';
import { checkHybridNecessity, makeRng } from '../js/gen/core.js';
import { repoRoot, arg, writeFileAtomic, verifyRawAndCompile, assertKnownFlags } from './_cli.mjs';

assertKnownFlags(['only', 'target', 'report']);

const root = repoRoot(import.meta.url);
const libDir = path.join(root, 'tools', 'library');
fs.mkdirSync(libDir, { recursive: true });

const TARGET = Math.max(4, Number(arg('target', 24)));
const ONLY = arg('only', '') ? new Set(arg('only', '').split(',').filter(Boolean)) : null;
const REPORT_PATH = arg('report', '');

const GENRE_SPECS = [
  {
    id: 'masyu',
    pool: 'stuck_masyu',
    title: 'Masyu',
    sources: ['data/masyu-8x8-expert.csv', 'data/masyu-12x12-expert.csv', 'data/masyu-8x8-hard.csv'],
  },
  {
    id: 'slither',
    pool: 'stuck_slither',
    title: 'Slitherlink',
    sources: ['data/slither-7x7-expert.csv', 'data/slither-10x10-expert.csv', 'data/slither-7x7-hard.csv'],
  },
  {
    id: 'midloop',
    pool: 'stuck_midloop',
    title: 'Mid-loop',
    sources: ['data/midloop-7x7-expert.csv', 'data/midloop-10x10-expert.csv', 'data/midloop-7x7-hard.csv'],
  },
  {
    id: 'castle',
    pool: 'stuck_castle',
    title: 'Castle Wall',
    sources: ['data/castle-7x7-expert.csv', 'data/castle-10x10-expert.csv', 'data/castle-7x7-hard.csv'],
  },
  {
    id: 'corral',
    pool: 'stuck_corral',
    title: 'Corral',
    sources: ['data/corral-7x7-expert.csv', 'data/corral-10x10-expert.csv', 'data/corral-7x7-hard.csv'],
  },
  {
    id: 'geradeweg',
    pool: 'stuck_geradeweg',
    title: 'Geradeweg',
    sources: ['data/geradeweg-8x8-expert.csv', 'data/geradeweg-10x10-expert.csv', 'data/geradeweg-8x8-hard.csv'],
  },
  {
    id: 'shingoki',
    pool: 'stuck_shingoki',
    title: 'Shingoki',
    sources: ['data/shingoki-8x8-expert.csv', 'data/shingoki-10x10-expert.csv', 'data/shingoki-8x8-hard.csv'],
  },
  {
    id: 'balance',
    pool: 'stuck_balance',
    title: 'Balance Loop',
    sources: ['data/balance-8x8-expert.csv', 'data/balance-10x10-expert.csv', 'data/balance-8x8-hard.csv'],
  },
  {
    id: 'simple',
    pool: 'stuck_simple',
    title: 'Simple Loop',
    sources: ['data/simple-mixed-8x8.csv', 'data/simple-lines-8x8.csv', 'data/simple-walls-8x8.csv'],
  },
];

const STALL_RULES = new Set(['imagineChain', 'tryEdge', 'unsolved']);

/** Build clean pre-filled `givens` from solver state `st`: all ON edges (except Mid-loop edge dots) + non-free-implied OFF edges. */
function buildCleanGivens(P, st) {
  const midEdges = new Set();
  if (P.hasMidloop) {
    for (const ml of P.midloop) if (ml.dir !== 'C' && ml.edge >= 0) midEdges.add(ml.edge);
  }
  const onGivens = [];
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] < 0 || midEdges.has(x)) continue;
    if (st.e[x] === E_ON) {
      const i = x >> 1;
      onGivens.push({ r: (i / P.cols) | 0, c: i % P.cols, dir: (x & 1) ? 'V' : 'H', v: 1 });
    }
  }
  // Probe which OFF edges are already implied by free bookkeeping (e.g. degree-2 saturated vertices)
  const probeRaw = cloneRawWithGivens(P, onGivens);
  const Pprobe = compile(probeRaw);
  const stProbe = initialState(Pprobe);
  nextSteps(Pprobe, stProbe, null, null, 0);

  const givens = onGivens.slice();
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] < 0 || midEdges.has(x)) continue;
    if (st.e[x] === E_OFF && stProbe.e[x] !== E_OFF) {
      const i = x >> 1;
      givens.push({ r: (i / P.cols) | 0, c: i % P.cols, dir: (x & 1) ? 'V' : 'H', v: 0 });
    }
  }
  return givens;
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
  // Single clue family + givens: verify dropping the genre clues leaves >= 2 solutions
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

/** Extract the tightest "almost solved, stalled on named rules" endgame snapshot from one puzzle. */
function extractBestEndgame(raw, rand) {
  const P = compile(raw);
  const sol = decodeSolution(P, raw.solution);
  const rated = rate(P);

  // Collect candidate stall states right before `imagineChain`/`tryEdge`, or at the end if `Expert+` (`!rated.solved`)
  const st = initialState(P);
  const snapshots = [];
  let totalActive = 0;
  for (let x = 0; x < P.numEdges; x++) if (P.edgeA[x] >= 0) totalActive++;

  const recordSnap = (stallRule) => {
    let decided = 0, unk = 0, unkOn = 0;
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] < 0) continue;
      if (st.e[x] === E_UNKNOWN) {
        unk++;
        if (sol.e[x] === E_ON) unkOn++;
      } else {
        decided++;
      }
    }
    const pct = totalActive > 0 ? decided / totalActive : 0;
    // Want genuinely almost-solved pockets: >= 45% decided, 6..44 undecided edges, >= 3 loop edges left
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
  nextSteps(P, st, null, null, 0);
  if (!rated.solved && !isSolved(P, st.e)) {
    recordSnap('unsolved');
  }

  if (!snapshots.length) return null;

  // Prefer the tightest snapshot: unsolved > tryEdge > imagineChain, then closest to sweet-spot ~14 undecided edges & higher % decided
  const rankRule = (r) => (r === 'unsolved' ? 3 : r === 'tryEdge' ? 2 : 1);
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

    const ex = solve(P2, { limit: 2, maxNodes: 250000 });
    if (ex.exceeded || ex.count !== 1) continue;
    const solStr = encodeSolution(P2, ex.solutions[0]);
    if (solStr !== raw.solution) continue;

    const r2 = rate(P2);
    const nonBkSteps = r2.steps.filter((s) => !(s.info && s.info.bookkeeping));
    const firstRule = !r2.solved ? 'unsolved' : (nonBkSteps[0]?.rule || r2.rules);
    if (!STALL_RULES.has(r2.rules)) continue;
    // Ensure the player hits the stall immediately (at most 2 tiny shading/setup steps before imagineChain/tryEdge/unsolved)
    const firstStallIdx = !r2.solved
      ? nonBkSteps.length
      : nonBkSteps.findIndex((s) => STALL_RULES.has(s.rule));
    if (firstStallIdx < 0 || firstStallIdx > 2) continue;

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
        isExpertPlus: !r2.solved,
      },
    };
  }
  return null;
}

const reportLines = ['# Stuck Endgames — Expert-Solver Review Summary\n'];
const rand = makeRng(20261226);

for (const spec of GENRE_SPECS) {
  if (ONLY && !ONLY.has(spec.id)) continue;
  const t0 = Date.now();
  const candidates = [];
  const seenKey = new Set();

  for (const rel of spec.sources) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) continue;
    const rows = parseCsv(fs.readFileSync(full, 'utf8'));
    // Prioritize Expert+ first, then Expert, then Hard
    const interesting = rows
      .filter((p) => p.rules === 'unsolved' || p.tier === 'Expert' || p.tier === 'Hard')
      .sort((a, b) => ((b.rules === 'unsolved' ? 1 : 0) - (a.rules === 'unsolved' ? 1 : 0)) || (b.score ?? 0) - (a.score ?? 0));
    const cap = interesting.length > 320 ? 320 : interesting.length;
    for (let k = 0; k < cap && candidates.length < TARGET * 3; k++) {
      const raw = interesting[k];
      const hit = extractBestEndgame(raw, rand);
      if (!hit) continue;
      const sk = symmetryKey(hit.puzzle);
      if (seenKey.has(sk)) continue;
      seenKey.add(sk);
      candidates.push(hit);
    }
    if (candidates.length >= TARGET * 2) break;
  }

  // Rank candidates: Expert+ first (up to 6), then compact boards + tightest ~12-24 undecided pocket + highest % solved
  const eps = candidates.filter((c) => c.meta.isExpertPlus);
  const exps = candidates.filter((c) => !c.meta.isExpertPlus);
  const scoreCand = (c) => (
    (c.puzzle.rows * c.puzzle.cols <= 81 ? 0 : 12)
    + Math.abs(c.meta.unk - 16)
    - (c.meta.stallRule === 'tryEdge' ? 4 : 0)
    - (c.meta.pct * 0.15)
  );
  eps.sort((a, b) => scoreCand(a) - scoreCand(b));
  exps.sort((a, b) => scoreCand(a) - scoreCand(b));

  const epTake = eps.slice(0, Math.min(8, Math.floor(TARGET / 3)));
  const expTake = exps.slice(0, Math.max(0, TARGET - epTake.length));
  const picked = [...expTake, ...epTake];

  const outPath = path.join(libDir, `${spec.pool}.csv`);
  writeFileAtomic(outPath, toCsv(picked.map((c) => c.puzzle)));

  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`[${spec.id}] mined ${picked.length} (${expTake.length} Expert, ${epTake.length} Expert+) from ${candidates.length} candidates in ${dt}s -> ${spec.pool}.csv`);
  reportLines.push(`## ${spec.title} (\`${spec.id}-stuck\`, ${picked.length} puzzles: ${expTake.length} Expert, ${epTake.length} Expert+)\n`);
  reportLines.push('| # | Source | Size | Pre-filled | Undecided (loop) | Stall rule | Score |');
  reportLines.push('| --- | --- | --- | --- | --- | --- | --- |');
  picked.forEach((c, idx) => {
    const m = c.meta;
    reportLines.push(`| ${idx + 1} | ${m.source} | ${m.size} | ${m.pct}% (${m.givens} givens) | ${m.unk} (${m.unkOn} on) | \`${m.stallRule}\` | ${m.score} |`);
  });
  reportLines.push('');
}

if (REPORT_PATH) {
  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  writeFileAtomic(REPORT_PATH, reportLines.join('\n'));
  console.log(`\nWrote summary report -> ${REPORT_PATH}`);
}
