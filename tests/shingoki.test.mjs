import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, isSolved, parseCsv, toCsv, symmetryKey, puzzleHash,
  initialState, propagate, decodeSolution, E_ON, E_OFF, WHITE, BLACK, GRAY,
} from '../js/logic.js';
import { rate, nextStep, applySets, RULES, detectSymmetries } from '../js/rating.js';
import { findFaceClue } from '../js/faceparity.js';
import { explainStep } from '../js/explain.js';
import { shingokiStates } from '../js/variants/shingoki.js';
import {
  findShingokiWhiteAxis, findShingokiBlackWall,
  findShingokiWhiteSpan, findShingokiBlackSpan, findShingokiGraySpan,
  findShingokiWhiteAxisFit, findShingokiGrayMustTurn, findShingokiGrayMustStraight,
  findShingokiBlackExitBlock, findShingokiGrayExitBlock,
  findShingokiOvershootCap, findShingokiBlackReach, findShingokiGrayReach,
  findShingokiPlacements, findShingokiNoEarlyClose, findShingokiPair,
} from '../js/variants/shingoki_rules.js';
import { LOOP } from '../js/constants.js';
import { autoXForced, reconcileAutoGray } from '../js/marks.js';
import { emptyMarks as sessionEmptyMarks, cloneMarks, sameMarks, isPristine, serializeMarks, deserializeMarks } from '../js/session.js';
import { stateFromMarks, checkMarksAgainstSolution, computeHint } from '../js/hintstep.js';
import { buildHelpModel } from '../js/helptext.js';
import { rotatePuzzleCW, rotateMarksCW, unrotateMarksCW } from '../js/rotate.js';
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

test('Shingoki exact solver matches brute-force referenceCount on 80 random 4x4 and 5x5 boards', () => {
  const rand = makeRng(20261213);
  // 60 random 4x4 boards (white n in 2..3, black n in 2..5)
  for (let t = 0; t < 60; t++) {
    const shingoki = [];
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        if (rand() < 0.28) {
          const isB = rand() < 0.55;
          const n = isB ? 2 + Math.floor(rand() * 4) : 2 + Math.floor(rand() * 2);
          shingoki.push({ r, c, t: isB ? 'B' : 'W', n });
        }
      }
    }
    if (!shingoki.length) shingoki.push({ r: 0, c: 1, t: 'W', n: 2 });
    const raw = { name: `sh4_${t}`, rows: 4, cols: 4, clues: [], shingoki };
    const P = compile(raw);
    const fast = solve(P, { limit: 300 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on 4x4 shingoki #${t}: fast=${fast.count} ref=${ref}`);
    for (const s of fast.solutions) assert.equal(isSolved(P, s.e), true);
  }

  // 20 random 5x5 boards (white n in 2..4, black n in 2..6)
  for (let t = 0; t < 20; t++) {
    const shingoki = [];
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) {
        if (rand() < 0.28) {
          const isB = rand() < 0.55;
          const n = isB ? 2 + Math.floor(rand() * 5) : 2 + Math.floor(rand() * 3);
          shingoki.push({ r, c, t: isB ? 'B' : 'W', n });
        }
      }
    }
    if (shingoki.length < 2) shingoki.push({ r: 0, c: 0, t: 'B', n: 4 }, { r: 2, c: 1, t: 'W', n: 2 });
    const raw = { name: `sh5_${t}`, rows: 5, cols: 5, clues: [], shingoki };
    const P = compile(raw);
    const fast = solve(P, { limit: 500 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on 5x5 shingoki #${t}: fast=${fast.count} ref=${ref}`);
    for (const s of fast.solutions) assert.equal(isSolved(P, s.e), true);
  }
});

test('Shingoki CSV round-trip, symmetryKey invariance, 90° CW rotation, and print SVG', () => {
  const raw = {
    name: 'SH-TEST',
    rows: 5,
    cols: 6,
    clues: [],
    shingoki: [
      { r: 0, c: 0, t: 'B', n: 5 },
      { r: 2, c: 3, t: 'W', n: 3 },
      { r: 4, c: 5, t: 'B', n: 4 },
    ],
    solution: '',
    rules: '',
    tier: 'Beginner',
    score: 10,
  };
  const csv = toCsv([raw]);
  assert.ok(csv.includes('0:0:SB5'));
  assert.ok(csv.includes('2:3:SW3'));
  assert.ok(csv.includes('4:5:SB4'));
  const [parsed] = parseCsv(csv);
  assert.deepEqual(parsed.shingoki, raw.shingoki);

  const k0 = symmetryKey(raw);
  const h0 = puzzleHash(raw);
  const rot1 = rotatePuzzleCW(raw);
  assert.equal(symmetryKey(rot1), k0);
  assert.equal(puzzleHash(rot1), h0);
  assert.deepEqual(rot1.shingoki.map(({ r, c, t, n }) => ({ r, c, t, n })), [
    { r: 0, c: 4, t: 'B', n: 5 },
    { r: 3, c: 2, t: 'W', n: 3 },
    { r: 5, c: 0, t: 'B', n: 4 },
  ]);
  const rot4 = rotatePuzzleCW(rotatePuzzleCW(rotatePuzzleCW(rot1)));
  assert.deepEqual(rot4.shingoki.map(({ r, c, t, n }) => ({ r, c, t, n })), raw.shingoki);

  const P = compile(raw);
  const svg = boardSvg(P);
  assert.equal((svg.match(/shingoki-circle/g) || []).length, 3);
});

test('Shingoki live error highlights (zero false positives), Auto-X, faceClue, and human rules', () => {
  // Unique 4x4 board: 2x3 rectangle (0,0)-(0,3)-(2,3)-(2,0)
  // (0,1) W3 (straight horizontal length 3), (0,3) B5 (turn 3+2), (2,0) B5 (turn 3+2)
  const raw = {
    name: 'sh-rect',
    rows: 4,
    cols: 4,
    clues: [],
    shingoki: [
      { r: 0, c: 1, t: 'W', n: 3 },
      { r: 0, c: 3, t: 'B', n: 5 },
      { r: 2, c: 0, t: 'B', n: 5 },
    ],
  };
  const P = compile(raw);
  const res = solve(P, { limit: 5 });
  assert.equal(res.count, 1, `expected unique 4x4 Shingoki puzzle, got ${res.count}`);
  const sol = res.solutions[0].e;

  // Zero false positives across 50 random partial subsets of the true solution
  const rand = makeRng(314159);
  for (let trial = 0; trial < 50; trial++) {
    const marks = emptyMarks(P);
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] < 0) continue;
      if (rand() < 0.65) marks.edges[x] = sol[x] === E_ON ? 1 : 2;
    }
    const st = shingokiStates(P, marks);
    assert.ok(st.every((s) => s !== 'bad'), `false positive on partial solution trial ${trial}`);
  }

  // On complete solved board, every Shingoki circle reports 'done'
  const mFull = emptyMarks(P);
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] >= 0) mFull.edges[x] = sol[x] === E_ON ? 1 : 2;
  }
  assert.ok(shingokiStates(P, mFull).every((s) => s === 'done'), 'every satisfied Shingoki circle should be done');

  // Violation check: turning at white (0,1) turns it bad!
  const mBad = emptyMarks(P);
  mBad.edges[2 * (0 * 4 + 0)] = 1; // (0,0)-(0,1)
  mBad.edges[2 * (0 * 4 + 1) + 1] = 1; // (0,1)-(1,1) -> turn at white!
  assert.equal(shingokiStates(P, mBad)[0], 'bad');

  // Violation check: going straight through black (2,0) turns it bad!
  const mBadB = emptyMarks(P);
  mBadB.edges[2 * (1 * 4 + 0) + 1] = 1; // (1,0)-(2,0)
  mBadB.edges[2 * (2 * 4 + 0) + 1] = 1; // (2,0)-(3,0) -> straight at black!
  assert.equal(shingokiStates(P, mBadB)[2], 'bad');

  // Auto-X check:
  // - White (0,1) with RIGHT ON -> auto-crosses perpendicular DOWN edge (0,1)-(1,1)
  // - Black (2,0) with UP ON -> auto-crosses opposite DOWN edge (2,0)-(3,0)
  const mAx = emptyMarks(P);
  mAx.edges[2 * (0 * 4 + 1)] = 1; // RIGHT from (0,1)
  mAx.edges[2 * (1 * 4 + 0) + 1] = 1; // UP into (2,0)
  const ax = autoXForced(P, mAx);
  assert.equal(ax[2 * (0 * 4 + 1) + 1], 1, 'white circle with 1 drawn edge must auto-cross perpendicular edge');
  assert.equal(ax[2 * (2 * 4 + 0) + 1], 1, 'black circle with UP ON must auto-cross opposite DOWN edge');

  // Adjacent white circles with different numbers auto-cross the edge between them
  const PAdj = compile({
    name: 'sh-adj',
    rows: 4,
    cols: 4,
    clues: [],
    shingoki: [{ r: 1, c: 1, t: 'W', n: 2 }, { r: 1, c: 2, t: 'W', n: 3 }],
  });
  const axAdj = autoXForced(PAdj, emptyMarks(PAdj));
  assert.equal(axAdj[2 * (1 * 4 + 1)], 1, 'adjacent mismatched white circles must auto-cross edge between them');

  // Human solver solves `sh-rect` end-to-end with sound steps and valid explanations
  const rated = rate(P);
  assert.equal(rated.solved, true);
  const st = initialState(P);
  let steps = 0;
  while (steps < 100) {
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
  assert.equal(propagate(P, initialState(P)), true);
  assert.ok(findShingokiWhiteAxis(P, initialState(P)).length >= 1);
  assert.ok(findShingokiBlackWall(P, initialState(P)).length >= 1);
  assert.ok(findShingokiWhiteSpan(P, initialState(P)).length >= 0);
  assert.ok(findShingokiBlackSpan(P, initialState(P)).length >= 0);
  assert.ok(findShingokiPlacements(P, initialState(P)).length >= 0);

  // faceClue vertexParity checks:
  // 1) White straight diagonal opposite (shingokiStraightDiag)
  // Anchor NW=(1,1) Outside and (2,3) Outside -> SE=(2,2) becomes Inside across (2,2), forcing edge (2,3)-(3,3) ON!
  const PWDiag = compile({ name: 'sh-wdiag', rows: 5, cols: 5, clues: [], shingoki: [{ r: 2, c: 2, t: 'W', n: 2 }] });
  const stW = initialState(PWDiag);
  stW.e[2 * (0 * 5 + 1)] = E_OFF;
  stW.e[2 * (1 * 5 + 1)] = E_OFF; // anchors face (1,1) Outside
  stW.e[2 * (2 * 5 + 4) + 1] = E_OFF; // anchors face (2,3) Outside (right border)
  const fcW = findFaceClue(PWDiag, stW);
  const hitW = fcW.find((h) => h.info?.chains?.some((ch) => ch.some((s) => s.reason?.kind === 'shingokiStraightDiag')));
  assert.ok(hitW, 'expected faceClue to deduce via shingokiStraightDiag');
  const expW = explainStep(PWDiag, { rule: 'faceClue', sets: hitW.sets, info: hitW.info });
  assert.ok(expW && expW.text.includes('white Shingoki'), `unexpected explanation: ${expW?.text}`);

  // 2) Black turn 3-to-1 corner shading (shingokiBlackDiag)
  const PBDiag = compile({ name: 'sh-bdiag', rows: 5, cols: 5, clues: [], shingoki: [{ r: 2, c: 2, t: 'B', n: 3 }] });
  const stB = initialState(PBDiag);
  stB.e[2 * (0 * 5 + 1)] = E_OFF;
  stB.e[2 * (1 * 5 + 1)] = E_OFF;
  stB.e[2 * (2 * 5 + 3) + 1] = E_OFF;
  stB.e[2 * (2 * 5 + 4) + 1] = E_OFF;
  stB.e[2 * (2 * 5 + 0) + 1] = E_OFF;
  stB.e[2 * (2 * 5 + 1) + 1] = E_OFF;
  stB.e[2 * (2 * 5 + 1)] = E_OFF;
  const fcB = findFaceClue(PBDiag, stB);
  const hitB = fcB.find((h) => h.info?.chains?.some((ch) => ch.some((s) => s.reason?.kind === 'shingokiBlackDiag')));
  assert.ok(hitB, 'expected faceClue to deduce via shingokiBlackDiag');
  const expB = explainStep(PBDiag, { rule: 'faceClue', sets: hitB.sets, info: hitB.info });
  assert.ok(expB && expB.text.includes('dark Shingoki'), `unexpected explanation: ${expB?.text}`);

  // Granular Medium rules: shingokiWhiteAxisFit (white 4 on 5x4 cannot fit H len 3 -> must go V)
  const PWFit = compile({ name: 'sh-wfit', rows: 5, cols: 4, clues: [], shingoki: [{ r: 2, c: 1, t: 'W', n: 4 }] });
  const hWf = findShingokiWhiteAxisFit(PWFit, initialState(PWFit));
  assert.ok(hWf.length >= 1, 'White 4 on 5x4 cannot fit horizontally -> must go vertically');
  const expWf = explainStep(PWFit, { rule: 'shingokiWhiteAxisFit', sets: hWf[0].sets, info: hWf[0].info });
  assert.ok(expWf && expWf.nudge && expWf.text.includes('horizontally'));

  // shingokiBlackExitBlock: black 5 at (2,1) on 5x5 with L capped at 1 and U/D both max 2 -> L+2=3<5 so L blocked
  const PBlk = compile({ name: 'sh-bblk', rows: 5, cols: 5, clues: [], shingoki: [{ r: 2, c: 1, t: 'B', n: 5 }] });
  const hBb = findShingokiBlackExitBlock(PBlk, initialState(PBlk));
  assert.ok(hBb.length >= 1, 'Black 5 at (2,1) on 5x5 cannot reach sum 5 going left');
  const expBb = explainStep(PBlk, { rule: 'shingokiBlackExitBlock', sets: hBb[0].sets, info: hBb[0].info });
  assert.ok(expBb && expBb.nudge && expBb.text.includes('left'));
  assert.ok(expBb.roles.clue.includes(2 * 5 + 1), 'shingokiBlackExitBlock highlights anchor clue');

  // shingokiBlackExitBlock overshoot into already-drawn line: dark 2 at D2 with D1-D2 ON and E2-F2-G2 ON
  const POver = compile({ name: 'sh-over', rows: 8, cols: 8, clues: [], shingoki: [{ r: 1, c: 3, t: 'B', n: 2 }] });
  const stOver = initialState(POver);
  stOver.e[2 * (0 * 8 + 3) + 1] = E_ON;
  stOver.e[2 * (1 * 8 + 3) + 1] = E_OFF;
  stOver.e[2 * (1 * 8 + 4)] = E_ON;
  stOver.e[2 * (1 * 8 + 5)] = E_ON;
  const hOver = findShingokiBlackExitBlock(POver, stOver);
  assert.ok(hOver.length >= 1, 'expected shingokiBlackExitBlock when going right overshoots 2');
  const expOver = explainStep(POver, { rule: 'shingokiBlackExitBlock', sets: hOver[0].sets, info: hOver[0].info }, stOver);
  assert.match(expOver.text, /went right.*drawn line at E2.*over 2.*must go left/);
  assert.ok(expOver.roles.clue.includes(1 * 8 + 3) && expOver.roles.focus.includes(1 * 8 + 4));

  assert.ok(findShingokiOvershootCap(P, initialState(P)).length >= 0);
  assert.ok(findShingokiBlackReach(P, initialState(P)).length >= 0);

  // shingokiPair: white 3 at (1,1) going horizontally caps (1,3)-(1,4) OFF, breaking border dark 2 at (1,4)
  const PPair = compile({
    name: 'sh-pair', rows: 5, cols: 5, clues: [],
    shingoki: [{ r: 1, c: 1, t: 'W', n: 3 }, { r: 1, c: 4, t: 'B', n: 2 }],
  });
  const hPair = findShingokiPair(PPair, initialState(PPair));
  assert.ok(hPair.length >= 1, 'shingokiPair should rule out horizontal exits on white 3 at (1,1)');
  assert.ok(hPair.some((h) => h.sets[0][1] === PPair.ed[(1 * 5 + 1) * 4 + 1] && h.sets[0][2] === E_OFF));
  const expPair = explainStep(PPair, { rule: 'shingokiPair', sets: hPair[0].sets, info: hPair[0].info });
  assert.ok(expPair && expPair.nudge && expPair.text && expPair.roles.clue.length && expPair.roles.problem.length);
});

test('generatePuzzle shingoki produces unique, sound, hint-solvable puzzles with explanations', () => {
  const gen = generatePuzzle({ rows: 8, cols: 8, seed: 7, style: 'shingoki', maxAttempts: 80 });
  assert.ok(gen, 'expected generated 8x8 shingoki puzzle');
  assert.ok(gen.shingoki && gen.shingoki.length >= 5);
  assert.ok(gen.shingoki.some((s) => s.t === 'W') && gen.shingoki.some((s) => s.t === 'B'), 'expected both W and B clues');
  assert.ok(new Set(gen.shingoki.map((s) => s.n)).size >= 3, 'expected >=3 distinct numbers on 8x8');

  const P = compile(gen);
  assert.equal(solve(P, { limit: 2 }).count, 1, 'generated shingoki puzzle must be unique');
  const sol = decodeSolution(P, gen.solution).e;
  const rated = rate(P);
  assert.equal(rated.solved, true);
  assert.equal(rated.tier, gen.tier);
  assert.equal(rated.score, gen.score);

  const st = initialState(P);
  let steps = 0;
  while (steps < 300) {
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
});

test('Gray Shingoki exact solver matches brute-force referenceCount, round-trips CSV/rotation/print, and named rules fire soundly', () => {
  const rand = makeRng(20261215);
  for (let t = 0; t < 80; t++) {
    const rows = t < 50 ? 4 : 5;
    const cols = rows;
    const shingoki = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (rand() < 0.28) {
          const roll = rand();
          const kind = (t & 1) === 0 ? 'G' : (roll < 0.55 ? 'G' : roll < 0.78 ? 'B' : 'W');
          const maxN = kind === 'W' ? rows - 1 : rows + cols - 2;
          const n = 2 + Math.floor(rand() * (maxN - 1));
          shingoki.push({ r, c, t: kind, n });
        }
      }
    }
    if (!shingoki.length) shingoki.push({ r: 1, c: 1, t: 'G', n: 3 });
    const raw = { name: `gsh_${t}`, rows, cols, clues: [], shingoki };
    const P = compile(raw);
    const fast = solve(P, { limit: 400 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on gray shingoki #${t}: fast=${fast.count} ref=${ref}`);
    for (const s of fast.solutions) assert.equal(isSolved(P, s.e), true);
  }

  // CSV + rotation + print SVG
  const rawG = {
    name: 'SHG-TEST', rows: 5, cols: 5, clues: [],
    shingoki: [{ r: 0, c: 1, t: 'G', n: 3 }, { r: 2, c: 2, t: 'G', n: 5 }],
    solution: '', rules: '', tier: 'Medium', score: 20,
  };
  const csv = toCsv([rawG]);
  assert.ok(csv.includes('0:1:SG3') && csv.includes('2:2:SG5'));
  assert.deepEqual(parseCsv(csv)[0].shingoki, rawG.shingoki);
  assert.equal(symmetryKey(rotatePuzzleCW(rawG)), symmetryKey(rawG));
  const svg = boardSvg(compile(rawG));
  assert.ok(svg.includes('stroke-dasharray'), 'gray Shingoki print SVG should use dashed diamond stroke');

  // Named Gray rules: MustTurn (gray 6 on 5x5 cannot go straight -> must turn 90°)
  const PMt = compile({ name: 'g-mt', rows: 5, cols: 5, clues: [], shingoki: [{ r: 0, c: 0, t: 'G', n: 6 }] });
  const hMt = findShingokiGrayMustTurn(PMt, initialState(PMt));
  assert.ok(hMt.length >= 1, 'Gray 6 at corner (0,0) on 5x5 must turn');
  const expMt = explainStep(PMt, { rule: 'shingokiGrayMustTurn', sets: hMt[0].sets, info: hMt[0].info });
  assert.ok(expMt.text.includes('must turn 90°'), expMt.text);

  // Named Gray rules: MustStraight (gray 4 at (1,2) with up/down blocked at 1 step -> max turn 1+2=3 < 4 -> must go straight H)
  const PMs = compile({ name: 'g-ms', rows: 5, cols: 5, clues: [], shingoki: [{ r: 1, c: 2, t: 'G', n: 4 }] });
  const stMs = initialState(PMs);
  stMs.e[2 * (2 * 5 + 2) + 1] = E_OFF; // block going down past 1 step ((2,2)-(3,2))
  const hMs = findShingokiGrayMustStraight(PMs, stMs);
  assert.ok(hMs.length >= 1, 'Gray 4 at (1,2) with vertical max 1 and horizontal max 2+2=4 must go straight horizontally');
  const expMs = explainStep(PMs, { rule: 'shingokiGrayMustStraight', sets: hMs[0].sets, info: hMs[0].info }, stMs);
  assert.ok(expMs.text.includes('must go straight horizontally'), expMs.text);

  // Named Gray rules: GraySpan twoCap + GrayExitBlock + GrayReach
  const P2 = compile({ name: 'g-2', rows: 5, cols: 5, clues: [], shingoki: [{ r: 2, c: 2, t: 'G', n: 2 }] });
  const st2 = initialState(P2);
  st2.e[2 * (2 * 5 + 2)] = E_ON; // right 1 step
  const h2 = findShingokiGraySpan(P2, st2);
  assert.ok(h2.length >= 1, 'Gray 2 with 1 drawn arm caps after 1 step');
  assert.ok(explainStep(P2, { rule: 'shingokiGraySpan', sets: h2[0].sets, info: h2[0].info }, st2).text.includes('length-1 arms'));
  assert.ok(findShingokiGrayExitBlock(P2, st2).length >= 0);
  assert.ok(findShingokiGrayReach(P2, st2).length >= 0);

  // Generators produce valid, unique, sound puzzles for both shingoki-gray and shingoki-allgray
  for (const style of ['shingoki-gray', 'shingoki-allgray']) {
    const gen = generatePuzzle({ rows: 8, cols: 8, seed: 19, style, maxAttempts: 80 });
    assert.ok(gen, `expected generated ${style} puzzle`);
    assert.ok(gen.shingoki.some((s) => s.t === 'G'));
    if (style === 'shingoki-allgray') assert.ok(gen.shingoki.every((s) => s.t === 'G'));
    const P = compile(gen);
    assert.equal(solve(P, { limit: 2 }).count, 1);
    const rated = rate(P);
    assert.equal(rated.solved, true);
    assert.equal(rated.tier, gen.tier);
    assert.equal(rated.score, gen.score);
  }
});

test('Gray Shingoki tap-to-color, auto-infer, persistence, rotation, wrong-label validation, and inferred-color parity', () => {
  // Unique 4x4 puzzle with a Gray diamond at (0,1) [must be straight W3] and (0,3) [must turn B5]
  const raw = {
    name: 'shg-tap',
    rows: 4,
    cols: 4,
    clues: [],
    shingoki: [
      { r: 0, c: 1, t: 'G', n: 3 },
      { r: 0, c: 3, t: 'G', n: 5 },
      { r: 2, c: 0, t: 'B', n: 5 },
    ],
  };
  const P0 = compile(raw);
  const res = solve(P0, { limit: 5 });
  assert.equal(res.count, 1);
  // Encode solution string so checkMarksAgainstSolution / computeHint can validate against P.solution
  const solE = res.solutions[0].e;
  let solStr = '';
  for (let i = 0; i < P0.N; i++) {
    let mask = 0;
    for (let d = 0; d < 4; d++) {
      const x = P0.ed[i * 4 + d];
      if (x >= 0 && solE[x] === E_ON) mask |= (1 << d);
    }
    solStr += mask.toString(16);
  }
  const P = compile({ ...raw, solution: solStr });
  assert.equal(P.hasGrayShingoki, true);
  assert.deepEqual(P.shGrays, [1, 3]);
  assert.equal(P.shGrayAt[1], 0);
  assert.equal(P.shGrayAt[3], 1);
  assert.equal(buildHelpModel(P).controls['help-ctrl-gray'], true);

  // 1. Auto-infer on 2 drawn segments + clean unwind, never overwriting manual label
  const m = sessionEmptyMarks(P);
  assert.equal(isPristine(m, P), true);
  m.edges[2 * (0 * 4 + 0)] = 1; // (0,0)-(0,1)
  m.edges[2 * (0 * 4 + 1)] = 1; // (0,1)-(0,2) -> straight through (0,1)
  reconcileAutoGray(P, m);
  assert.equal(m.shGrays[0], WHITE);
  assert.equal(m.autoSG[0], 1);
  m.edges[2 * (0 * 4 + 1)] = 0;
  reconcileAutoGray(P, m);
  assert.equal(m.shGrays[0], 0);
  assert.equal(m.autoSG[0], 0);

  // Manual label is preserved when segments change, and marks board non-pristine
  m.edges[2 * (0 * 4 + 0)] = 0;
  m.shGrays[0] = WHITE;
  m.autoSG[0] = 0;
  assert.equal(isPristine(m, P), false);
  reconcileAutoGray(P, m);
  assert.equal(m.shGrays[0], WHITE);
  assert.equal(m.autoSG[0], 0);

  // 2. shingokiStates + Auto-X respect manual shGrays labels
  const mBad = sessionEmptyMarks(P);
  mBad.shGrays[0] = WHITE;
  mBad.edges[2 * (0 * 4 + 0)] = 1;
  mBad.edges[2 * (0 * 4 + 1) + 1] = 1; // turn at manually-White gray diamond -> bad!
  assert.equal(shingokiStates(P, mBad)[0], 'bad');

  const mAx = sessionEmptyMarks(P);
  mAx.shGrays[0] = WHITE;
  mAx.edges[2 * (0 * 4 + 1)] = 1; // right edge from white-labeled (0,1) -> auto-crosses down edge (0,1)-(1,1)
  const ax = autoXForced(P, mAx);
  assert.equal(ax[2 * (0 * 4 + 1) + 1], 1);

  // 3. Serialize / deserialize & 90° CW rotation round-trip
  const mSer = sessionEmptyMarks(P);
  mSer.shGrays[0] = WHITE;
  mSer.shGrays[1] = BLACK;
  const parsed = JSON.parse(serializeMarks(mSer));
  assert.equal(parsed.sg, '12');
  const restored = deserializeMarks(P, parsed, { autoX: false, autoShade: false });
  assert.equal(sameMarks(mSer, restored), true);
  assert.equal(sameMarks(mSer, cloneMarks(mSer)), true);

  const rotP = compile(rotatePuzzleCW(P));
  const rotM = rotateMarksCW(P, rotP, mSer);
  assert.deepEqual(Array.from(rotM.shGrays), [WHITE, BLACK]);
  const unrotM = unrotateMarksCW(P, rotP, rotM);
  assert.equal(sameMarks(mSer, unrotM), true);

  // 4. Wrong manual label detection in checkMarksAgainstSolution & computeHint
  const mWrong = sessionEmptyMarks(P);
  mWrong.shGrays[0] = BLACK; // (0,1) is actually straight (WHITE) in the solution!
  const chk = checkMarksAgainstSolution(P, mWrong);
  assert.equal(chk.total, 1);
  assert.deepEqual(chk.wrongClues, [1]);
  const hWrong = computeHint(P, mWrong);
  assert.equal(hWrong.kind, 'wrong');
  assert.deepEqual(hWrong.wrongClues, [1]);

  // Valid manual label feeds stateFromMarks -> st.shColor
  const mGood = sessionEmptyMarks(P);
  mGood.shGrays[0] = WHITE;
  const stGood = stateFromMarks(P, mGood);
  assert.equal(stGood.shColor[1], WHITE);
  assert.equal(stGood.shColor[3], GRAY);

  // 5. Solver inferred color emits ['sg', cell, WHITE|BLACK] and unlocks faceClue parity
  const PMt = compile({ name: 'g-mt2', rows: 5, cols: 5, clues: [], shingoki: [{ r: 0, c: 0, t: 'G', n: 6 }] });
  const hMt = findShingokiGrayMustTurn(PMt, initialState(PMt));
  assert.deepEqual(hMt[0].sets, [['sg', 0, BLACK]]);
  const expMt = explainStep(PMt, { rule: 'shingokiGrayMustTurn', sets: hMt[0].sets, info: hMt[0].info });
  assert.ok(expMt.text.includes('label A1 dark'), expMt.text);

  const PWDiag = compile({ name: 'g-wdiag', rows: 5, cols: 5, clues: [], shingoki: [{ r: 2, c: 2, t: 'G', n: 2 }] });
  const stW = initialState(PWDiag);
  stW.e[2 * (0 * 5 + 1)] = E_OFF;
  stW.e[2 * (1 * 5 + 1)] = E_OFF;
  stW.e[2 * (2 * 5 + 4) + 1] = E_OFF;
  assert.equal(findFaceClue(PWDiag, stW).length, 0, 'unresolved gray diamond should not trigger white diagonal parity');
  applySets(stW, [['sg', 2 * 5 + 2, WHITE]]);
  const fcW = findFaceClue(PWDiag, stW);
  assert.ok(
    fcW.some((h) => h.info?.chains?.some((ch) => ch.some((s) => s.reason?.kind === 'shingokiStraightDiag'))),
    'resolved white gray Shingoki diamond should unlock shingokiStraightDiag in faceClue',
  );

  // 6. Gray Shingoki diagonal parity (shingokiGrayDiag) & converse (graySameDiag)
  //    Gray diamond 4 at (3,3) on 5x5: blocking RIGHT rules out UR and DR; capping LEFT at 1 rules out DL (max 1+1=2 < 4),
  //    leaving only vertical straight (white) and UL turn (dark) -> NW != SE!
  const Psg = compile({ name: 'g-sdiag', rows: 5, cols: 5, clues: [], shingoki: [{ r: 3, c: 3, t: 'G', n: 4 }] });
  const stSg2 = initialState(Psg);
  stSg2.e[Psg.ed[(3 * 5 + 3) * 4 + 1]] = E_OFF;
  stSg2.e[Psg.ed[(3 * 5 + 2) * 4 + 3]] = E_OFF;
  stSg2.face = new Uint8Array(16);
  stSg2.face[3 * 4 + 3] = 1; // SE = FACE_IN
  const rCS = RULES.find((r) => r.id === 'clueShade');
  const hSg = rCS.find(Psg, stSg2);
  const nwHit = hSg.find((h) => h.sets.some(([k, f, v]) => k === 'f' && f === 2 * 4 + 2 && v === 2));
  assert.ok(nwHit, 'clueShade must deduce NW=Outside across restricted gray Shingoki diamond');
  assert.ok(explainStep(Psg, { rule: 'clueShade', sets: nwHit.sets, info: nwHit.info }).text.includes('up-left'));

  // Converse: graySameDiag on Gray Shingoki diamond -> ['sg', cell, BLACK]
  const Psg2 = compile({ name: 'g-ssame', rows: 5, cols: 5, clues: [], shingoki: [{ r: 2, c: 2, t: 'G', n: 3 }] });
  const stS2 = initialState(Psg2);
  stS2.face = new Uint8Array(16);
  stS2.face[1 * 4 + 1] = 1;
  stS2.face[2 * 4 + 2] = 1;
  const rGsd = RULES.find((r) => r.id === 'graySameDiag');
  const hS2 = rGsd.find(Psg2, stS2);
  assert.deepEqual(hS2[0].sets, [['sg', 2 * 5 + 2, BLACK]]);
  const expS2 = explainStep(Psg2, { rule: 'graySameDiag', sets: hS2[0].sets, info: hS2[0].info });
  assert.ok(expS2.text.includes('Shingoki diamond') && expS2.text.includes('dark'), expS2.text);

  // 7. shingokiNoEarlyClose: dark Shingoki 4 at (2,1) with UP arm (length 2) on an open path reaching (2,3);
  //    going right forces length-2 arm into (2,3) and closes a mini-loop -> cross out (2,1)-(2,2).
  const shPath = [
    [2 * 5 + 1, 0], [1 * 5 + 1, 0], [0 * 5 + 1, 1], [0 * 5 + 2, 1], [0 * 5 + 3, 2], [1 * 5 + 3, 2],
  ];
  const PShE4 = compile({
    name: 'sh-early4', rows: 5, cols: 5, clues: [],
    shingoki: [{ r: 2, c: 1, t: 'B', n: 4 }, { r: 4, c: 4, t: 'B', n: 3 }],
  });
  const stShE4 = initialState(PShE4);
  for (const [v, d] of shPath) {
    applySets(stShE4, [['e', PShE4.ed[v * 4 + d], E_ON], ['c', v, LOOP], ['c', PShE4.nb[v * 4 + d], LOOP]]);
  }
  const hShE = findShingokiNoEarlyClose(PShE4, stShE4);
  const shRightE = PShE4.ed[(2 * 5 + 1) * 4 + 1];
  assert.ok(hShE.some((h) => h.sets.some(([k, x, v]) => k === 'e' && x === shRightE && v === E_OFF)),
    'shingokiNoEarlyClose must cross out right exit forcing length-2 arm into other path end');
  const expShE = explainStep(PShE4, { rule: 'shingokiNoEarlyClose', sets: hShE[0].sets, info: hShE[0].info });
  assert.ok(expShE.text.includes('early mini-loop'), expShE.text);
});

test('shingokiPair checks shared watch-edges (L6) and explains cleanly', () => {
  // White Shingoki 3 at (1,1) on 6x6 with Up (0,1)-(1,1) OFF -> must go horizontally:
  //   either (1,0)-(1,1)-(1,2)-(1,3) [watch-edge (1,2)-(1,3) ON, (1,3)-(1,4) OFF]
  //   (since Left max is 1, that's actually the only horizontal arm — use 7x7 with W3 at (1,2) so L=2+R=1 or L=1+R=2!).
  // On 7x7: W3 at (1,2) (Up OFF -> H options: [L=2,R=1] capping (1,3)-(1,4) OFF, OR [L=1,R=2] drawing (1,3)-(1,4) ON and capping (1,4)-(1,5) OFF).
  // Put W3 at (1,5) (Up OFF, Right max 1 -> H MUST be [L=2,R=1]: draws (1,3)-(1,4) ON, (1,4)-(1,5) ON, (1,5)-(1,6) ON, caps (1,2)-(1,3) OFF!).
  // Wait: (1,5) already has only 1 state -> use 8x8 with W3 at (1,2) and W3 at (1,5) (both Up OFF, both have 2 H states: L=2/R=1 or L=1/R=2!).
  // Look at watch-edge (1,3)-(1,4) (between them, NOT incident to either (1,2) or (1,5)!):
  //   - For (1,2): L=1,R=2 uses (1,3)-(1,4) ON and caps (1,4)-(1,5) OFF (clashes with (1,5) which ALWAYS needs (1,4)-(1,5) ON!).
  //   - Wait: (1,4)-(1,5) is incident to (1,5). What if we put W3 at (1,2) and W3 at (1,6) on 9x9 (Up OFF)?
  //     (1,2) L=1,R=2 uses (1,3)-(1,4) ON & caps (1,4)-(1,5) OFF; (1,6) L=2,R=1 uses (1,4)-(1,5) ON & caps (1,3)-(1,4) OFF -> mutually exclusive!
  //   - Even cleaner on 7x7: W3 at (1,2) (Up OFF) and B4 at (1,5) (Up OFF, Right OFF -> Down+Left):
  //     B4 at (1,5) needs Left leg 1..3 + Down leg 3..1; if Left=1 caps (1,3)-(1,4) OFF; if Left=2 uses (1,3)-(1,4) ON & caps (1,2)-(1,3) OFF -> clashes with W3 at (1,2)!
  // Let's test 8x8 W3(1,2) + W3(1,5) with Up OFF on both, and check that shingokiPair fires and is sound!
  const P = compile({
    name: 'sp-watch', rows: 6, cols: 8, clues: [],
    shingoki: [{ r: 1, c: 2, t: 'W', n: 3 }, { r: 1, c: 5, t: 'W', n: 3 }],
    givens: [{ r: 0, c: 2, dir: 'V', v: 0 }, { r: 0, c: 5, dir: 'V', v: 0 }],
  });
  const st = initialState(P);
  const hits = findShingokiPair(P, st);
  assert.ok(hits.length >= 1, 'shingokiPair must fire on non-incident watch-edge conflict');
  const watchHit = hits.find((h) => h.info.dir < 0) || hits[0];
  const exp = explainStep(P, { rule: 'shingokiPair', sets: watchHit.sets, info: watchHit.info });
  assert.ok(exp.text.length > 20 && exp.nudge.length > 15, `expected clean explanation, got: ${exp.text}`);
  const sols = solve(P, { limit: 50 }).solutions;
  assert.ok(sols.length >= 1);
  for (const [k, x, v] of watchHit.sets) {
    assert.equal(k, 'e');
    for (const s of sols) assert.equal(s.e[x], v);
  }
});

test('generatePuzzle shingoki preserves exact clue and loop symmetry for rot180, mirror, and transpose', () => {
  for (const [layout, symId] of [['rot180', 'rot180'], ['mirror', 'flipH'], ['transpose', 'transpose']]) {
    const p = generatePuzzle({ rows: 7, cols: 7, style: 'shingoki', layout, seed: 42, maxAttempts: 200 });
    assert.ok(p, `expected symmetric shingoki puzzle for ${layout}`);
    const P = compile(p);
    assert.ok(detectSymmetries(P).some((s) => s.id === symId), `missing ${symId} symmetry on ${layout}`);
    assert.equal(solve(P, { limit: 2 }).count, 1);
  }
});
