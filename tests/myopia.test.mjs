import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, isSolved, parseCsv, toCsv, symmetryKey, puzzleHash,
  initialState, propagate, decodeSolution, E_ON, E_OFF,
} from '../js/logic.js';
import { rate, nextStep } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { myopiaStates } from '../js/variants/myopia.js';
import { findMyopiaRay, findMyopiaLocalDist, findMyopiaDistElim, findMyopiaCommon } from '../js/variants/myopia_rules.js';
import { autoXForced } from '../js/marks.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { boardSvg } from '../js/print.js';
import { generatePuzzle, makeRng } from '../js/generator.js';
import { referenceCount } from './reference_solver.mjs';

const emptyMarks = (P) => ({
  edges: new Array(P.numEdges).fill(0),
  faces: new Array((P.rows - 1) * (P.cols - 1)).fill(0),
  autoX: new Array(P.numEdges).fill(0),
  autoFace: new Array((P.rows - 1) * (P.cols - 1)).fill(0),
  grays: {},
});

test('Myopia exact solver matches brute-force referenceCount on 60 random pure and hybrid 4x4 boards', () => {
  const rand = makeRng(20261203);
  // 40 random pure 4x4 Myopia boards
  for (let t = 0; t < 40; t++) {
    const myopia = [];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        if (rand() < 0.45) myopia.push({ r, c, mask: 1 + Math.floor(rand() * 15) });
      }
    }
    if (!myopia.length) myopia.push({ r: 1, c: 1, mask: 3 });
    const raw = { name: `my_pure_${t}`, rows: 4, cols: 4, clues: [], myopia };
    const P = compile(raw);
    const fast = solve(P, { limit: 200 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on 4x4 pure myopia #${t}: fast=${fast.count} ref=${ref}`);
    for (const s of fast.solutions) assert.equal(isSolved(P, s.e), true);
  }

  // 20 random 4x4 Masyu + Myopia hybrid boards
  for (let t = 0; t < 20; t++) {
    const myopia = [];
    const clues = [];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        if (rand() < 0.35) myopia.push({ r, c, mask: 1 + Math.floor(rand() * 15) });
      }
    }
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        if (rand() < 0.12) clues.push({ r, c, t: rand() < 0.5 ? 'W' : 'B' });
      }
    }
    if (!myopia.length) myopia.push({ r: 1, c: 1, mask: 5 });
    const raw = { name: `my_hyb_${t}`, rows: 4, cols: 4, clues, myopia };
    const P = compile(raw);
    const fast = solve(P, { limit: 200 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on 4x4 masyu+myopia #${t}: fast=${fast.count} ref=${ref}`);
  }
});

test('Myopia CSV round-trip, symmetryKey invariance, 90° CW rotation, and print SVG', () => {
  const raw = {
    name: 'MYOPIA-TEST',
    rows: 5,
    cols: 5,
    clues: [],
    myopia: [
      { r: 0, c: 0, mask: 2 },   // R
      { r: 1, c: 2, mask: 5 },   // UD
      { r: 3, c: 1, mask: 11 },  // URL
    ],
    solution: '',
    rules: '',
    tier: 'Beginner',
    score: 10,
  };
  const csv = toCsv([raw]);
  assert.ok(csv.includes('0:0:AR'));
  assert.ok(csv.includes('1:2:AUD'));
  assert.ok(csv.includes('3:1:AURL'));
  const [parsed] = parseCsv(csv);
  assert.deepEqual(parsed.myopia, raw.myopia);

  const k0 = symmetryKey(raw);
  const h0 = puzzleHash(raw);
  const rot1 = rotatePuzzleCW(raw);
  assert.equal(symmetryKey(rot1), k0);
  assert.equal(puzzleHash(rot1), h0);
  // R(2) -> D(4), UD(5) -> RL(10), URL(11) -> RDU(7)
  assert.deepEqual(rot1.myopia.map(({ r, c, mask }) => ({ r, c, mask })), [
    { r: 0, c: 3, mask: 4 },
    { r: 2, c: 2, mask: 10 },
    { r: 1, c: 0, mask: 7 },
  ]);
  const rot4 = rotatePuzzleCW(rotatePuzzleCW(rotatePuzzleCW(rot1)));
  assert.deepEqual(rot4.myopia.map(({ r, c, mask }) => ({ r, c, mask })), raw.myopia);

  const P = compile(raw);
  const svg = boardSvg(P);
  assert.equal((svg.match(/myopia-print-arrow/g) || []).length, 3);
});

test('myopiaStates has zero false positives, catches violations, and Auto-X cascades non-arrow rays', () => {
  const gen = generatePuzzle({ rows: 6, cols: 6, seed: 12, style: 'myopia', maxAttempts: 80 });
  assert.ok(gen, 'expected generated 6x6 myopia puzzle');
  const P = compile(gen);
  const solEdges = decodeSolution(P, gen.solution).e;

  // Zero false positives across 50 random subsets of the true solution
  const rand = makeRng(77);
  for (let trial = 0; trial < 50; trial++) {
    const marks = emptyMarks(P);
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] < 0) continue;
      if (rand() < 0.65) marks.edges[x] = solEdges[x] === E_ON ? 1 : 2;
    }
    const st = myopiaStates(P, marks);
    assert.ok(st.every((s) => s === ''), `false positive on partial solution trial ${trial}`);
  }

  // Violation & Auto-X check on a tiny 4x4 board with single Right arrow at (1, 1)
  const tiny = compile({ name: 'my-tiny', rows: 4, cols: 4, clues: [], myopia: [{ r: 1, c: 1, mask: 2 }] });
  const m0 = emptyMarks(tiny);
  const ax0 = autoXForced(tiny, m0);
  // Distance 1 on non-arrow directions (U, D, L) must be auto-crossed immediately!
  assert.equal(ax0[tiny.myopia[0].rays[0][0]], 1, 'U dist 1 auto-crossed');
  assert.equal(ax0[tiny.myopia[0].rays[2][0]], 1, 'D dist 1 auto-crossed');
  assert.equal(ax0[tiny.myopia[0].rays[3][0]], 1, 'L dist 1 auto-crossed');
  assert.equal(ax0[tiny.myopia[0].rays[1][0]], 0, 'R dist 1 stays open');

  // Crossing out R dist 1 cascades Auto-X to distance 2 on U, D, L!
  const m1 = emptyMarks(tiny);
  m1.edges[tiny.myopia[0].rays[1][0]] = 2;
  const ax1 = autoXForced(tiny, m1);
  assert.equal(ax1[tiny.myopia[0].rays[0][1]], 1, 'U dist 2 auto-crossed on cascade');
  assert.equal(ax1[tiny.myopia[0].rays[2][1]], 1, 'D dist 2 auto-crossed on cascade');
  assert.equal(ax1[tiny.myopia[0].rays[3][1]], 1, 'L dist 2 auto-crossed on cascade');

  // Drawing a segment on a non-arrow direction at dist 1 triggers 'bad'
  const mBad = emptyMarks(tiny);
  mBad.edges[tiny.myopia[0].rays[0][0]] = 1;
  assert.deepEqual(myopiaStates(tiny, mBad), ['bad']);

  // 4-way arrow (+) on a multi-clue board forbids dist 1 (would close an invalid 1x1 loop):
  // Auto-X crosses all 4 bordering edges immediately, and drawing on a bordering edge triggers 'bad'.
  const fourWay = compile({
    name: 'my-4way',
    rows: 5,
    cols: 5,
    clues: [],
    myopia: [{ r: 1, c: 1, mask: 15 }, { r: 3, c: 3, mask: 1 }],
  });
  assert.equal(fourWay.myopia[0].forbidDist1, true);
  const ax4 = autoXForced(fourWay, emptyMarks(fourWay));
  for (let d = 0; d < 4; d++) assert.equal(ax4[fourWay.myopia[0].rays[d][0]], 1, `4-way border dir ${d} auto-crossed`);
  const m4Bad = emptyMarks(fourWay);
  m4Bad.edges[fourWay.myopia[0].rays[0][0]] = 1;
  assert.equal(myopiaStates(fourWay, m4Bad)[0], 'bad');

  // Degenerate 1-clue 4-way board where 1x1 loop IS a valid solution keeps forbidDist1 === false (matches referenceCount!)
  const solo4 = { name: 'my-solo4', rows: 4, cols: 4, clues: [], myopia: [{ r: 1, c: 1, mask: 15 }] };
  const Psolo4 = compile(solo4);
  assert.equal(Psolo4.myopia[0].forbidDist1, false);
  assert.equal(solve(Psolo4, { limit: 100 }).count, referenceCount(solo4));
});

test('generatePuzzle myopia produces unique, sound, hint-solvable puzzles with explanations', () => {
  const gen = generatePuzzle({ rows: 6, cols: 6, seed: 3, style: 'myopia', maxAttempts: 80 });
  assert.ok(gen, 'expected generated myopia puzzle');
  assert.ok(gen.myopia && gen.myopia.length >= 4);

  const P = compile(gen);
  const sol = decodeSolution(P, gen.solution).e;
  const rated = rate(P);
  assert.equal(rated.solved, true);
  assert.equal(rated.tier, gen.tier);
  assert.equal(rated.score, gen.score);

  const st = initialState(P);
  let steps = 0;
  while (steps < 250) {
    const step = nextStep(P, st);
    if (!step) break;
    const exp = explainStep(P, step);
    assert.ok(exp && exp.text && exp.text.length > 10, `missing explanation for ${step.rule}`);
    for (const [k, idx, val] of step.sets) {
      if (k === 'e') {
        assert.equal(sol[idx], val, `unsound step ${step.rule} on edge ${idx}`);
        st.e[idx] = val;
      } else if (k === 'c') {
        st.cell[idx] = val;
      }
    }
    steps++;
  }
  assert.equal(isSolved(P, st.e), true);

  // Verify findMyopiaRay soundness on initial state
  const st0 = initialState(P);
  for (const h of findMyopiaRay(P, st0)) {
    for (const [, idx, val] of h.sets) assert.equal(sol[idx], val);
  }
  assert.equal(propagate(P, st0), true);
});

test('Myopia hybrids match referenceCount and generate unique mutual-necessity puzzles', () => {
  // Brute-force cross-check on 4x4 Myopia + Slitherlink, Mid-loop, Castle Wall, Corral, and Full-board
  const rand = makeRng(20261204);
  for (let t = 0; t < 10; t++) {
    const myopia = [{ r: 0, c: 0, mask: 1 + Math.floor(rand() * 15) }, { r: 2, c: 2, mask: 1 + Math.floor(rand() * 15) }];
    const slither = [{ r: 1, c: 1, n: Math.floor(rand() * 4) }];
    const raw = { name: `my_sl_${t}`, rows: 4, cols: 4, clues: [], slither, myopia };
    assert.equal(solve(compile(raw), { limit: 200 }).count, referenceCount(raw));
  }
  for (let t = 0; t < 10; t++) {
    const myopia = [{ r: 0, c: 2, mask: 1 + Math.floor(rand() * 15) }, { r: 2, c: 0, mask: 1 + Math.floor(rand() * 15) }];
    const raw = { name: `my_full_${t}`, rows: 4, cols: 4, clues: [], myopia, fullBoard: true };
    assert.equal(solve(compile(raw), { limit: 200 }).count, referenceCount(raw));
  }

  // Generate 1 verified mutual-necessity puzzle for each of the 7 Myopia hybrid styles on 6x6
  for (const style of ['myopia-masyu', 'myopia-gray', 'myopia-slither', 'myopia-midloop', 'myopia-castle', 'myopia-corral', 'myopia-full']) {
    const p = generatePuzzle({ rows: 6, cols: 6, seed: 101, style, maxAttempts: 120 });
    assert.ok(p, `expected generated ${style} puzzle`);
    assert.ok(p.myopia && p.myopia.length >= 4, `${style} should have >=4 myopia clues`);
    if (style === 'myopia-gray') assert.ok(p.clues.length >= 3 && p.clues.every((c) => c.t === 'G'), 'myopia-gray clues must all be G');
    const P = compile(p);
    assert.equal(solve(P, { limit: 2 }).count, 1, `${style} must be unique`);
    // Verify mutual necessity: removing myopia leaves >= 2 solutions
    const withoutMy = compile({
      name: 'nomy', rows: p.rows, cols: p.cols, clues: p.clues || [],
      ...(p.slither ? { slither: p.slither } : {}),
      ...(p.midloop ? { midloop: p.midloop } : {}),
      ...(p.castle ? { castle: p.castle } : {}),
      ...(p.corral ? { corral: p.corral } : {}),
      ...(p.fullBoard ? { fullBoard: true } : {}),
    });
    assert.equal(solve(withoutMy, { limit: 2 }).count, 2, `${style} must require myopia`);
  }
});

test('myopiaLocalDist and myopiaCommon fire accurately and are 100% sound', () => {
  // 1. myopiaLocalDist: 3-arrow clue URD at (1,1) with an existing outer segment entering its top-right corner (1,2)
  //    makes k=1 impossible (would cause 3 lines at (1,2)), so kMin jumps to 2 -> crosses out U1/R1/D1 and L2!
  const P1 = compile({
    name: 'my-local-dist',
    rows: 5,
    cols: 5,
    clues: [],
    myopia: [{ r: 1, c: 1, mask: 7 }], // URD
  });
  const st1 = initialState(P1);
  // Pre-block non-arrow L1 and draw an outer edge into vertex (1,2) from above: (0,2)-(1,2)
  st1.e[P1.myopia[0].rays[3][0]] = E_OFF;
  st1.e[2 * (0 * 5 + 2) + 1] = E_ON;
  const h1 = findMyopiaLocalDist(P1, st1);
  assert.ok(h1.length >= 1, 'myopiaLocalDist should eliminate k=1 due to deg3 at (1,2)');
  assert.equal(h1[0].info.why, 'deg3');
  assert.equal(h1[0].info.newMin, 2);

  // 2. myopiaDistElim: top-border RD clue at (0,2) on 4x5 board with U1=X, L1=X, k in {1,2}:
  //    k=2 blocks U1,R1 so (0,3) becomes a 1-exit dead end blocking (0,3)-(0,4), which traps R2=(0,4)-(1,4) at corner (0,4) -> pins k=1!
  const P2 = compile({
    name: 'my-dist-elim-corner',
    rows: 4,
    cols: 5,
    clues: [],
    myopia: [{ r: 0, c: 2, mask: 6 }], // RD: R ray length = 2, D ray length = 3
  });
  const st2 = initialState(P2);
  st2.e[P2.myopia[0].rays[0][0]] = E_OFF; // U1 = X
  st2.e[P2.myopia[0].rays[3][0]] = E_OFF; // L1 = X
  assert.equal(findMyopiaLocalDist(P2, st2).length, 0, '0-hop myopiaLocalDist should not see 1-hop deadEnd at (0,4)');
  const hDE0 = findMyopiaDistElim(P2, st2);
  assert.ok(hDE0.length >= 1, 'myopiaDistElim should eliminate k=2 via 1-hop deadEnd at (0,4) and pin k=1');
  assert.equal(hDE0[0].info.pinned, true);
  assert.equal(hDE0[0].info.newMin, 1);
  const expDE = explainStep(P2, { rule: 'myopiaDistElim', ...hDE0[0] });
  assert.ok(expDE.text.includes('forced exits'), `unexpected distElim text: ${expDE.text}`);

  // 3. myopiaCommon (genuine multi-distance agreement): 5x5 RD clue at (1,1) with R3/D3=X (cands={1,2})
  //    and (2,2)-(3,2)=X:
  //    - k=1 draws R1=(1,2)-(2,2) and D1=(2,1)-(2,2), filling (2,2) to deg 2 -> hop 0 forces (2,2)-(2,3)=OFF.
  //    - k=2 crosses out R1 and D1; with (2,2)-(3,2)=X, (2,2) has only 1 exit left -> hop 0 forces (2,2)-(2,3)=OFF.
  //    Both k=1 and k=2 survive 1 hop and agree that (2,2)-(2,3) MUST be OFF!
  const P2c = compile({
    name: 'my-common-genuine',
    rows: 5,
    cols: 5,
    clues: [],
    myopia: [{ r: 1, c: 1, mask: 6 }], // RD: R1=(1,2)-(2,2), D1=(2,1)-(2,2)
  });
  const stC = initialState(P2c);
  stC.e[P2c.myopia[0].rays[0][0]] = E_OFF; // U1=(1,1)-(1,2) X
  stC.e[P2c.myopia[0].rays[3][0]] = E_OFF; // L1=(1,1)-(2,1) X
  stC.e[P2c.myopia[0].rays[1][2]] = E_OFF; // R3 X -> cands={1,2}
  stC.e[P2c.myopia[0].rays[2][2]] = E_OFF; // D3 X
  stC.e[P2c.ed[(2 * 5 + 2) * 4 + 2]] = E_OFF; // (2,2)-(3,2) X
  const h2 = findMyopiaCommon(P2c, stC);
  assert.ok(h2.length >= 1, 'myopiaCommon should find common forced edge across surviving k=1 and k=2');
  assert.deepEqual(h2[0].info.dists, [1, 2]);
  const sharedOff = P2c.ed[(2 * 5 + 2) * 4 + 1]; // (2,2)-(2,3)
  assert.ok(h2[0].sets.some(([k, idx, val]) => k === 'e' && idx === sharedOff && val === E_OFF), 'common edge (2,2)-(2,3) must be OFF');
  const expC = explainStep(P2c, { rule: 'myopiaCommon', ...h2[0] });
  assert.ok(expC.text.includes('Whether'));
});

test('generatePuzzle myopia-farsighted produces unique puzzles with balanced d=1 / d>=2 / d>=3 / multi-dir arrows', () => {
  const gen = generatePuzzle({ rows: 8, cols: 8, seed: 42, style: 'myopia-farsighted', maxAttempts: 80 });
  assert.ok(gen, 'expected generated 8x8 myopia-farsighted puzzle');
  const P = compile(gen);
  assert.equal(solve(P, { limit: 2 }).count, 1, 'myopia-farsighted must be unique');
  const sol = decodeSolution(P, gen.solution).e;
  let nD1 = 0, nFar = 0, nD3 = 0, nMultiD2 = 0;
  for (const m of P.myopia) {
    let best = Infinity, dirs = 0;
    for (let d = 0; d < 4; d++) {
      if (!(m.mask & (1 << d))) continue;
      dirs++;
      for (let k = 0; k < m.rays[d].length; k++) {
        if (sol[m.rays[d][k]] === E_ON) { best = Math.min(best, k + 1); break; }
      }
    }
    if (best === 1) nD1++;
    else {
      nFar++;
      if (best >= 3) nD3++;
      if (dirs >= 2) nMultiD2++;
    }
  }
  assert.ok(nD1 >= 2, `expected >=2 d=1 clues, got ${nD1}`);
  assert.ok(nFar >= Math.ceil(0.45 * P.myopia.length), `expected >=45% d>=2 clues, got ${nFar}/${P.myopia.length}`);
  assert.ok(nD3 >= 1, `expected >=1 d>=3 clue, got ${nD3}`);
  assert.ok(nMultiD2 >= 1, `expected >=1 multi-direction d>=2 clue, got ${nMultiD2}`);
});
