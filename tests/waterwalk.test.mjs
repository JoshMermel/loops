import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, toCsv, parseCsv, symmetryKey,
  initialState, E_ON, E_OFF,
} from '../js/logic.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { waterwalkStates } from '../js/variants/waterwalk.js';
import { autoXForced } from '../js/marks.js';
import { buildHelpModel } from '../js/helptext.js';
import { generatePuzzle } from '../js/generator.js';
import { rate, nextStep } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { boardSvg } from '../js/print.js';
import { referenceCount } from './reference_solver.mjs';

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('Water Walk exact solver matches brute-force referenceCount on 150 random 4x4 and 5x5 boards', () => {
  const rng = makeRng(20261228);
  let solvedCases = 0;
  let zeroCases = 0;
  let multiCases = 0;

  for (let trial = 0; trial < 150; trial++) {
    const rows = trial < 75 ? 4 : 5;
    const cols = trial < 45 ? 4 : (trial < 75 ? 5 : 4);
    const N = rows * cols;
    const waterwalk = [];
    const used = new Set();

    // Place 0..8 water cells (include zero-water edge cases on trials 0..3!)
    const nWater = trial < 4 ? 0 : (1 + ((rng() * Math.min(8, Math.floor(N * 0.45))) | 0));
    for (let i = 0; i < nWater; i++) {
      const cell = (rng() * N) | 0;
      if (used.has(cell)) continue;
      used.add(cell);
      waterwalk.push({ r: (cell / cols) | 0, c: cell % cols, n: 0 });
    }

    // Place 1..5 numbered land clues (n in 1..6, plus a few larger for all-land loops)
    const nNum = 1 + ((rng() * 5) | 0);
    for (let i = 0; i < nNum; i++) {
      const cell = (rng() * N) | 0;
      if (used.has(cell)) continue;
      used.add(cell);
      const n = trial < 4 ? (4 + ((rng() * 5) | 0) * 2) : (1 + ((rng() * 6) | 0));
      waterwalk.push({ r: (cell / cols) | 0, c: cell % cols, n });
    }

    // Mix in occasional Masyu / Slitherlink / Voids hybrids on ~20% of trials
    const clues = [];
    const slither = [];
    if (trial >= 95 && trial < 108) {
      const cell = (rng() * N) | 0;
      if (!used.has(cell)) clues.push({ r: (cell / cols) | 0, c: cell % cols, t: rng() < 0.5 ? 'W' : 'B' });
    }
    if (trial >= 108) {
      const fr = rows - 1, fc = cols - 1;
      slither.push({ r: (rng() * fr) | 0, c: (rng() * fc) | 0, n: (rng() * 4) | 0 });
    }

    const raw = { name: `ww_ref_${trial}`, rows, cols, clues, slither, waterwalk };
    const ref = referenceCount(raw);
    const P = compile(raw);
    const res = solve(P, { limit: 200, maxNodes: 500000 });
    assert.equal(res.exceeded, false, `trial ${trial} exceeded maxNodes`);
    const got = res.solutions.length;
    if (ref < 200) {
      assert.equal(got, ref, `trial ${trial} (${rows}x${cols}) mismatch: solver=${got}, ref=${ref}, ww=${JSON.stringify(waterwalk)}`);
    } else {
      assert.equal(got, 200);
    }
    if (ref === 0) zeroCases++;
    else if (ref === 1) solvedCases++;
    else multiCases++;
  }

  assert.ok(zeroCases >= 10 && solvedCases >= 3 && multiCases >= 10, `expected mix of 0/1/multi solutions, got zero=${zeroCases} unique=${solvedCases} multi=${multiCases}`);
});

test('Water Walk edge cases: all-water rejected, all-land loop counts full length, multiple equal numbers allowed', () => {
  // 1. All-water 2x2 has 0 solutions (4 consecutive water > 2)
  const allW = {
    name: 'all_w', rows: 2, cols: 2, clues: [],
    waterwalk: [
      { r: 0, c: 0, n: 0 }, { r: 0, c: 1, n: 0 },
      { r: 1, c: 0, n: 0 }, { r: 1, c: 1, n: 0 },
    ],
  };
  assert.equal(referenceCount(allW), 0);
  assert.equal(solve(compile(allW), { limit: 5 }).solutions.length, 0);

  // 2. 2x2 with 2 water cells and 2 land cells both numbered 2 -> 1 unique loop (2 water, 2 land)
  const twoTwo = {
    name: 'two_two', rows: 2, cols: 2, clues: [],
    waterwalk: [
      { r: 0, c: 0, n: 0 }, { r: 0, c: 1, n: 0 },
      { r: 1, c: 0, n: 2 }, { r: 1, c: 1, n: 2 },
    ],
  };
  assert.equal(referenceCount(twoTwo), 1);
  assert.equal(solve(compile(twoTwo), { limit: 5 }).solutions.length, 1);

  // 3. 2x2 with 3 water cells and 1 land cell numbered 1 -> 0 solutions (3 consecutive water!)
  const threeOne = {
    name: 'three_one', rows: 2, cols: 2, clues: [],
    waterwalk: [
      { r: 0, c: 0, n: 0 }, { r: 0, c: 1, n: 0 },
      { r: 1, c: 0, n: 0 }, { r: 1, c: 1, n: 1 },
    ],
  };
  assert.equal(referenceCount(threeOne), 0);
  assert.equal(solve(compile(threeOne), { limit: 5 }).solutions.length, 0);

  // 4. 2x2 with 0 water cells and two land 4s -> 1 unique all-land loop of length 4
  const allLand4 = {
    name: 'all_land_4', rows: 2, cols: 2, clues: [],
    waterwalk: [{ r: 0, c: 0, n: 4 }, { r: 1, c: 1, n: 4 }],
  };
  assert.equal(referenceCount(allLand4), 1);
  assert.equal(solve(compile(allLand4), { limit: 5 }).solutions.length, 1);

  // 5. 2x2 with 0 water cells and a land 3 -> 0 solutions (2x2 loop has length 4 != 3)
  const allLand3 = {
    name: 'all_land_3', rows: 2, cols: 2, clues: [],
    waterwalk: [{ r: 0, c: 0, n: 3 }],
  };
  assert.equal(referenceCount(allLand3), 0);
  assert.equal(solve(compile(allLand3), { limit: 5 }).solutions.length, 0);
});

test('Water Walk CSV round-trip, symmetryKey invariance, 90° CW rotation, live states, Auto-X, and print SVG', () => {
  const raw = {
    name: 'ww_rt', rows: 4, cols: 5, clues: [],
    waterwalk: [
      { r: 0, c: 1, n: 0 },
      { r: 1, c: 1, n: 0 },
      { r: 0, c: 2, n: 3 },
      { r: 2, c: 4, n: 1 },
    ],
  };
  const csv = toCsv([raw]);
  const parsed = parseCsv(csv)[0];
  assert.deepEqual(parsed.waterwalk, raw.waterwalk);

  const P = compile(raw);
  const rot = rotatePuzzleCW(P);
  assert.equal(symmetryKey(raw), symmetryKey(rot), 'symmetryKey must be invariant under 90° CW rotation');

  // Print SVG renders both water tiles and numbered circles
  const svg = boardSvg(P);
  assert.ok(svg.includes('class="ww-water-print"'));
  assert.ok(svg.includes('class="ww-num-print"'));

  // Live states: zero false positives on partial valid solution, flags water-3 and overshoot/undershoot
  const P2 = compile({
    name: 'ww_states', rows: 3, cols: 3, clues: [],
    waterwalk: [
      { r: 0, c: 0, n: 0 }, { r: 0, c: 1, n: 0 }, { r: 0, c: 2, n: 0 },
      { r: 1, c: 0, n: 2 }, { r: 2, c: 0, n: 2 },
    ],
  });
  const eIdx = (r1, c1, r2, c2) => (
    r1 === r2 ? 2 * (r1 * P2.cols + Math.min(c1, c2)) : 2 * (Math.min(r1, r2) * P2.cols + c1) + 1
  );
  const marks = { edges: new Uint8Array(P2.numEdges) };
  // 2 consecutive water (0,0)-(0,1) is OK
  marks.edges[eIdx(0, 0, 0, 1)] = 1;
  assert.equal(waterwalkStates(P2, marks).includes('bad'), false);
  // Auto-X must cross out (0,1)-(0,2) to prevent 3 consecutive water
  const forcedX = autoXForced(P2, marks);
  assert.equal(forcedX[eIdx(0, 1, 0, 2)], 1, 'Auto-X must block 3rd consecutive water edge');

  // Help model activates help-card-waterwalk
  const hm = buildHelpModel(P2);
  assert.equal(hm.cards['help-card-waterwalk'], true);
  assert.equal(hm.cards['help-card-voids'], false);

  // Generator produces a unique, sound, hint-solvable Water Walk puzzle that meaningfully crosses water
  const gen = generatePuzzle({ rows: 6, cols: 6, style: 'waterwalk', targetTier: 'Beginner', seed: 95123, maxMs: 5000 });
  assert.ok(gen, 'generatePuzzle waterwalk must succeed');
  const Pgen = compile(gen);
  const rated = rate(Pgen);
  assert.equal(rated.solved, true);
  const st0 = initialState(Pgen);
  const s0 = nextStep(Pgen, st0);
  assert.ok(s0 && explainStep(Pgen, s0, st0)?.text, 'first Water Walk hint must explain cleanly');

  // 3 consecutive water (0,0)-(0,1)-(0,2) flags all 3 water tiles bad
  marks.edges[eIdx(0, 1, 0, 2)] = 1;
  const stBad = waterwalkStates(P2, marks);
  assert.equal(stBad[0], 'bad');
  assert.equal(stBad[1], 'bad');
  assert.equal(stBad[2], 'bad');
});

test('waterwalkContradiction catches trapped water tile (0 open land exits on a visited water cell)', async () => {
  const { waterwalkContradiction } = await import('../js/variants/waterwalk_rules.js');
  const { LOOP, E_ON, E_OFF } = await import('../js/constants.js');
  const P = compile({
    name: 'ww_trapped_water', rows: 3, cols: 3, clues: [],
    waterwalk: [
      { r: 0, c: 0, n: 0 }, { r: 0, c: 1, n: 0 }, { r: 0, c: 2, n: 0 },
      { r: 1, c: 0, n: 2 }, { r: 1, c: 2, n: 2 },
    ],
  });
  const eIdx = (r1, c1, r2, c2) => (
    r1 === r2 ? 2 * (r1 * P.cols + Math.min(c1, c2)) : 2 * (Math.min(r1, r2) * P.cols + c1) + 1
  );
  const st = initialState(P);
  // Water tile (0,1) has one land neighbor (1,1); cross it out and force the loop onto (0,1) via water (0,0)-(0,1)
  st.e[eIdx(0, 1, 1, 1)] = E_OFF;
  st.e[eIdx(0, 0, 0, 1)] = E_ON;
  st.cell[0 * P.cols + 1] = LOOP;
  const c = waterwalkContradiction(P, st);
  assert.ok(c && c.kind === 'waterwalk' && c.mode === 'water3', `expected water3 contradiction, got ${JSON.stringify(c)}`);
});

test('wwForcedWaterExit explains short-merge and invalid-loop causes accurately instead of always claiming overshoot', async () => {
  const { findWwForcedWaterExit } = await import('../js/variants/waterwalk_rules.js');
  const edgeBetween = (P, r1, c1, r2, c2) => {
    const u = r1 * P.cols + c1, v = r2 * P.cols + c2;
    for (let d = 0; d < 4; d++) if (P.nb[u * 4 + d] === v) return P.ed[u * 4 + d];
    return -1;
  };

  // Case 1 (shortMerge): clue 4 at (1,1), water at (0,1), (0,0), (0,2), (2,1).
  // Left land neighbor (1,0) already enters water (0,0); right land neighbor (1,2) already enters water (0,2).
  // Bottom edge (1,1)-(2,1) is crossed out so (1,1)-(0,1) is the sole open water exit.
  // Joining (1,0)-(1,1)-(1,2) seals a water-capped stretch of 3 < 4 (too short, NOT overshoot!).
  const Pshort = compile({
    name: 'ww_fwe_short',
    rows: 3,
    cols: 3,
    clues: [],
    waterwalk: [
      { r: 0, c: 0, n: 0 }, { r: 0, c: 1, n: 0 }, { r: 0, c: 2, n: 0 },
      { r: 1, c: 1, n: 4 }, { r: 2, c: 1, n: 0 },
    ],
  });
  const stShort = initialState(Pshort);
  stShort.e[edgeBetween(Pshort, 1, 0, 0, 0)] = E_ON;
  stShort.e[edgeBetween(Pshort, 1, 2, 0, 2)] = E_ON;
  stShort.e[edgeBetween(Pshort, 1, 1, 2, 1)] = E_OFF;
  const hitsShort = findWwForcedWaterExit(Pshort, stShort);
  assert.equal(hitsShort.length, 1);
  const expShort = explainStep(Pshort, { rule: 'wwForcedWaterExit', sets: hitsShort[0].sets, info: hitsShort[0].info });
  assert.match(expShort.text, /shorter than 4/i, `shortMerge text should mention shorter than 4, got: ${expShort.text}`);
  assert.doesNotMatch(expShort.text, /exceed 4/i, `shortMerge text must not claim overshoot: ${expShort.text}`);

  // Case 2 (badLoop): clue 5 at (1,1), water at (0,1) and (1,2) (with (1,1)-(1,2) crossed out).
  // Open land neighbors (1,0) and (2,1) are opposite ends of the same 3-dot land chain (1,0)-(2,0)-(2,1).
  // Connecting both through (1,1) would close an invalid 4-dot all-land loop (not 5!).
  const Ploop = compile({
    name: 'ww_fwe_loop',
    rows: 3,
    cols: 3,
    clues: [],
    waterwalk: [
      { r: 0, c: 1, n: 0 }, { r: 1, c: 2, n: 0 }, { r: 1, c: 1, n: 5 },
    ],
  });
  const stLoop = initialState(Ploop);
  stLoop.e[edgeBetween(Ploop, 1, 0, 2, 0)] = E_ON;
  stLoop.e[edgeBetween(Ploop, 2, 0, 2, 1)] = E_ON;
  stLoop.e[edgeBetween(Ploop, 1, 1, 1, 2)] = E_OFF;
  const hitsLoop = findWwForcedWaterExit(Ploop, stLoop);
  assert.equal(hitsLoop.length, 1);
  const expLoop = explainStep(Ploop, { rule: 'wwForcedWaterExit', sets: hitsLoop[0].sets, info: hitsLoop[0].info });
  assert.match(expLoop.text, /all-land loop/i, `badLoop text should mention invalid all-land loop, got: ${expLoop.text}`);
  assert.doesNotMatch(expLoop.text, /exceed 5/i, `badLoop text must not claim overshoot: ${expLoop.text}`);
});

test('wwForcedPair and wwExactTrap fire cleanly with explanations and are 100% sound on multi-solution boards', async () => {
  const { findWwForcedPair, findWwExactTrap } = await import('../js/variants/waterwalk_rules.js');
  const { solve, LOOP } = await import('../js/logic.js');
  const edgeBetween = (P, r1, c1, r2, c2) => {
    const u = r1 * P.cols + c1, v = r2 * P.cols + c2;
    for (let d = 0; d < 4; d++) if (P.nb[u * 4 + d] === v) return P.ed[u * 4 + d];
    return -1;
  };

  // Targeted test 1: wwForcedPair (skipBroke) — 3-exit clue 4 at (0,1) with water at (0,0) and a water-capped
  // 2-dot land neighbor (0,2)-(0,3)-(1,3 water); skipping (0,1)-(1,1) forces (0,0)-(0,1)-(0,2) capped at 3 < 4.
  const Pfp = compile({
    name: 'ww_fp_test', rows: 3, cols: 4, clues: [],
    waterwalk: [
      { r: 0, c: 0, n: 0 }, { r: 0, c: 1, n: 4 }, { r: 1, c: 3, n: 0 },
    ],
  });
  const stFp = initialState(Pfp);
  stFp.e[edgeBetween(Pfp, 0, 2, 0, 3)] = E_ON;
  stFp.e[edgeBetween(Pfp, 0, 3, 1, 3)] = E_ON;
  const fpHits = findWwForcedPair(Pfp, stFp);
  assert.ok(fpHits.length >= 1, 'wwForcedPair should fire when skipping exit caps stretch < n');
  const fpDown = fpHits.find((h) => h.sets[0][1] === edgeBetween(Pfp, 0, 1, 1, 1) && h.sets[0][2] === E_ON);
  assert.ok(fpDown, 'wwForcedPair should force (0,1)-(1,1) ON');
  const fpExp = explainStep(Pfp, { rule: 'wwForcedPair', sets: fpDown.sets, info: fpDown.info });
  assert.match(fpExp.text, /short of 4/i);

  // Targeted test 2: wwExactTrap (stepComplete) — clue 2 at (0,1) with water at (0,0) already ON,
  // water at (0,3) available at (0,2); stepping onto (0,2) completes 2 land dots and blocks (0,2)-(1,2),
  // stranding required clue 3 at (1,2) which only has 2 exits left ((0,2)-(1,2) and (1,2)-(2,2)).
  const Pet = compile({
    name: 'ww_et_test', rows: 3, cols: 4, clues: [],
    waterwalk: [
      { r: 0, c: 0, n: 0 }, { r: 0, c: 1, n: 2 }, { r: 0, c: 3, n: 0 }, { r: 1, c: 2, n: 3 },
    ],
  });
  const stEt = initialState(Pet);
  stEt.e[edgeBetween(Pet, 0, 0, 0, 1)] = E_ON;
  stEt.e[edgeBetween(Pet, 1, 1, 1, 2)] = E_OFF;
  stEt.e[edgeBetween(Pet, 1, 2, 1, 3)] = E_OFF;
  const etHits = findWwExactTrap(Pet, stEt);
  const etHit = etHits.find((h) => h.sets[0][1] === edgeBetween(Pet, 0, 1, 0, 2) && h.sets[0][2] === E_OFF);
  assert.ok(etHit, 'wwExactTrap should block (0,1)-(0,2) when exact-cap strands (1,2)');
  const etExp = explainStep(Pet, { rule: 'wwExactTrap', sets: etHit.sets, info: etHit.info });
  assert.match(etExp.text, /stranding/i);

  // Multi-solution soundness fuzz on 100 random 5x5 Water Walk partial boards
  let seed = 20261230;
  const rng = () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const base5 = compile({ name: 'ww_b5', rows: 5, cols: 5, clues: [] });
  let fpTotal = 0, etTotal = 0;
  for (let trial = 0; trial < 100; trial++) {
    const s = solve(base5, { limit: 1, maxNodes: 2000, rng });
    if (!s.count) continue;
    const e = s.solutions[0].e;
    const N = 25;
    const deg = new Uint8Array(N);
    for (let x = 0; x < base5.numEdges; x++) if (e[x] === E_ON) { deg[base5.edgeA[x]]++; deg[base5.edgeB[x]]++; }
    let start = -1;
    for (let i = 0; i < N; i++) if (deg[i] === 2) { start = i; break; }
    const seq = [];
    let cur = start, prev = -1;
    do {
      seq.push(cur);
      for (let d = 0; d < 4; d++) {
        const x = base5.ed[cur * 4 + d];
        if (x >= 0 && e[x] === E_ON && base5.nb[cur * 4 + d] !== prev) { prev = cur; cur = base5.nb[cur * 4 + d]; break; }
      }
    } while (cur !== start && seq.length <= N);
    const isW = new Uint8Array(N);
    for (let i = 0; i < N; i++) if (deg[i] === 0 && rng() < 0.35) isW[i] = 1;
    for (let i = 0; i < seq.length; i++) {
      if (rng() < 0.35) {
        isW[seq[i]] = 1;
        let run = 0, bad = false;
        for (let j = 0; j < seq.length * 2; j++) {
          if (isW[seq[j % seq.length]]) { run++; if (run >= 3) { bad = true; break; } } else run = 0;
        }
        if (bad) isW[seq[i]] = 0;
      }
    }
    const firstW = seq.findIndex((u) => isW[u]);
    const landLen = new Int16Array(N);
    if (firstW < 0) {
      for (const u of seq) landLen[u] = seq.length;
    } else if (!seq.every((u) => isW[u])) {
      let i = 0;
      while (i < seq.length) {
        if (isW[seq[(firstW + i) % seq.length]]) { i++; continue; }
        const run = [];
        while (i < seq.length && !isW[seq[(firstW + i) % seq.length]]) { run.push(seq[(firstW + i) % seq.length]); i++; }
        for (const v of run) landLen[v] = run.length;
      }
    }
    const waterwalk = [];
    for (let i = 0; i < N; i++) {
      const r = (i / 5) | 0, c = i % 5;
      if (isW[i]) waterwalk.push({ r, c, n: 0 });
      else if (deg[i] === 2 && rng() < 0.35) waterwalk.push({ r, c, n: landLen[i] });
    }
    if (!waterwalk.some((w) => w.n > 0)) continue;
    const P = compile({ name: `ww_fuzz_${trial}`, rows: 5, cols: 5, clues: [], waterwalk });
    const st = initialState(P);
    const frac = 0.2 + rng() * 0.5;
    for (let x = 0; x < P.numEdges; x++) if (P.edgeA[x] >= 0 && st.e[x] === 0 && rng() < frac) st.e[x] = e[x];
    for (let x = 0; x < P.numEdges; x++) if (st.e[x] === E_ON) { st.cell[P.edgeA[x]] = LOOP; st.cell[P.edgeB[x]] = LOOP; }
    const sub = solve(P, { limit: 30, maxNodes: 6000, state: st });
    if (sub.count === 0) continue;
    for (const [label, fn] of [['wwForcedPair', findWwForcedPair], ['wwExactTrap', findWwExactTrap]]) {
      for (const h of fn(P, st)) {
        if (label === 'wwForcedPair') fpTotal++; else etTotal++;
        for (const [k, idx, val] of h.sets) {
          if (k !== 'e') continue;
          for (const sl of sub.solutions) {
            assert.equal(sl.e[idx], val, `${label} unsound on trial ${trial} (sub.count=${sub.count})`);
          }
        }
      }
    }
  }
  assert.ok(fpTotal > 0 && etTotal > 0, `expected both rules to fire in fuzz (got fp=${fpTotal}, et=${etTotal})`);
});
