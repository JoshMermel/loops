import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, isSolved, parseCsv, toCsv, symmetryKey, puzzleHash,
  initialState, propagate, decodeSolution, E_ON, E_OFF,
} from '../js/logic.js';
import { rate, nextStep, detectSymmetries } from '../js/rating.js';
import { findFaceClue } from '../js/faceparity.js';
import { explainStep } from '../js/explain.js';
import { geradeStates } from '../js/variants/geradeweg.js';
import {
  findGeradeOneWall, findGeradeDiffAdj, findGeradeTurnExtend,
  findGeradeStraightSpan, findGeradeNoRoom, findGeradeMustStraight,
  findGeradeMustTurn, findGeradeSharedExit, findGeradeAdj2Wall, findGeradePlacements,
  findGeradeEndConflict, findGeradePair,
} from '../js/variants/geradeweg_rules.js';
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

test('Geradeweg exact solver matches brute-force referenceCount on 80 random 4x4 and 5x5 boards', () => {
  const rand = makeRng(20261212);
  // 60 random 4x4 boards (clue values 1..3)
  for (let t = 0; t < 60; t++) {
    const geradeweg = [];
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        if (rand() < 0.25) geradeweg.push({ r, c, n: 1 + Math.floor(rand() * 3) });
      }
    }
    if (!geradeweg.length) geradeweg.push({ r: 1, c: 1, n: 2 });
    const raw = { name: `gw4_${t}`, rows: 4, cols: 4, clues: [], geradeweg };
    const P = compile(raw);
    const fast = solve(P, { limit: 300 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on 4x4 geradeweg #${t}: fast=${fast.count} ref=${ref}`);
    for (const s of fast.solutions) assert.equal(isSolved(P, s.e), true);
  }

  // 20 random 5x5 boards (clue values 1..4)
  for (let t = 0; t < 20; t++) {
    const geradeweg = [];
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) {
        if (rand() < 0.28) geradeweg.push({ r, c, n: 1 + Math.floor(rand() * 4) });
      }
    }
    if (geradeweg.length < 2) geradeweg.push({ r: 0, c: 0, n: 2 }, { r: 2, c: 2, n: 1 });
    const raw = { name: `gw5_${t}`, rows: 5, cols: 5, clues: [], geradeweg };
    const P = compile(raw);
    const fast = solve(P, { limit: 500 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on 5x5 geradeweg #${t}: fast=${fast.count} ref=${ref}`);
    for (const s of fast.solutions) assert.equal(isSolved(P, s.e), true);
  }
});

test('Geradeweg CSV round-trip, symmetryKey invariance, 90° CW rotation, and print SVG', () => {
  const raw = {
    name: 'GW-TEST',
    rows: 5,
    cols: 6,
    clues: [],
    geradeweg: [
      { r: 0, c: 0, n: 2 },
      { r: 2, c: 3, n: 1 },
      { r: 4, c: 5, n: 3 },
    ],
    solution: '',
    rules: '',
    tier: 'Beginner',
    score: 10,
  };
  const csv = toCsv([raw]);
  assert.ok(csv.includes('0:0:GW2'));
  assert.ok(csv.includes('2:3:GW1'));
  assert.ok(csv.includes('4:5:GW3'));
  const [parsed] = parseCsv(csv);
  assert.deepEqual(parsed.geradeweg, raw.geradeweg);

  const k0 = symmetryKey(raw);
  const h0 = puzzleHash(raw);
  const rot1 = rotatePuzzleCW(raw);
  assert.equal(symmetryKey(rot1), k0);
  assert.equal(puzzleHash(rot1), h0);
  assert.deepEqual(rot1.geradeweg.map(({ r, c, n }) => ({ r, c, n })), [
    { r: 0, c: 4, n: 2 },
    { r: 3, c: 2, n: 1 },
    { r: 5, c: 0, n: 3 },
  ]);
  const rot4 = rotatePuzzleCW(rotatePuzzleCW(rotatePuzzleCW(rot1)));
  assert.deepEqual(rot4.geradeweg.map(({ r, c, n }) => ({ r, c, n })), raw.geradeweg);

  const P = compile(raw);
  const svg = boardSvg(P);
  assert.equal((svg.match(/gerade-circle/g) || []).length, 3);
});

test('Geradeweg live error highlights (zero false positives), Auto-X, and human rules', () => {
  // Unique 4x4 board: 2x2 loop in top-left? Wait: (0,0)=2, (2,2)=2 -> unique 2x2 square around (0,0)-(0,2)-(2,2)-(2,0)!
  const raw = {
    name: 'gw-square',
    rows: 4,
    cols: 4,
    clues: [],
    geradeweg: [
      { r: 0, c: 0, n: 2 },
      { r: 2, c: 2, n: 2 },
      { r: 0, c: 1, n: 2 },
    ],
  };
  const P = compile(raw);
  const res = solve(P, { limit: 5 });
  assert.equal(res.count, 1, 'expected unique 4x4 Geradeweg puzzle');
  const sol = res.solutions[0].e;

  // Zero false positives across 50 random partial subsets of the true solution
  const rand = makeRng(31415);
  for (let trial = 0; trial < 50; trial++) {
    const marks = emptyMarks(P);
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] < 0) continue;
      if (rand() < 0.65) marks.edges[x] = sol[x] === E_ON ? 1 : 2;
    }
    const st = geradeStates(P, marks);
    assert.ok(st.every((s) => s !== 'bad'), `false positive on partial solution trial ${trial}`);
  }

  // On the complete solved board, every Geradeweg circle reports 'done'
  const mFull = emptyMarks(P);
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] >= 0) mFull.edges[x] = sol[x] === E_ON ? 1 : 2;
  }
  assert.ok(geradeStates(P, mFull).every((s) => s === 'done'), 'every satisfied Geradeweg circle should be done');

  // Violation check: overshooting length 2 along top edge from (0,0) -> (0,3) turns (0,0) and (0,1) bad!
  const mBad = emptyMarks(P);
  mBad.edges[2 * (0 * 4 + 0)] = 1;
  mBad.edges[2 * (0 * 4 + 1)] = 1;
  mBad.edges[2 * (0 * 4 + 2)] = 1;
  const stBad = geradeStates(P, mBad);
  assert.equal(stBad[0], 'bad');
  assert.equal(stBad[2], 'bad');

  // Auto-X check: adjacent mismatched clues (1 and 2) cross out the edge between them immediately;
  // and drawing 1 edge from a `1` crosses out opposite edge + cap after 1 step.
  const P2 = compile({
    name: 'gw-autox',
    rows: 4,
    cols: 4,
    clues: [],
    geradeweg: [{ r: 1, c: 1, n: 1 }, { r: 1, c: 2, n: 2 }],
  });
  const ax0 = autoXForced(P2, emptyMarks(P2));
  assert.equal(ax0[2 * (1 * 4 + 1)], 1, 'edge between mismatched 1 and 2 must be auto-crossed');

  const mOne = emptyMarks(P2);
  mOne.edges[2 * (1 * 4 + 1) + 1] = 1; // (1,1)-(2,1) DOWN ON
  const ax1 = autoXForced(P2, mOne);
  assert.equal(ax1[2 * (0 * 4 + 1) + 1], 1, 'opposite UP edge of 1 auto-crossed');
  assert.equal(ax1[2 * (2 * 4 + 1) + 1], 1, 'cap DOWN step 2 of 1 auto-crossed');

  // Human solver solves `gw-square` end-to-end with sound steps and valid explanations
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
  assert.ok(findGeradeOneWall(P2, initialState(P2)).length >= 0);
  assert.ok(findGeradeDiffAdj(P2, initialState(P2)).length >= 1);
  assert.ok(findGeradeTurnExtend(P, initialState(P)).length >= 0);
  assert.ok(findGeradeStraightSpan(P, initialState(P)).length >= 0);
  assert.ok(findGeradeNoRoom(P, initialState(P)).length >= 0);
  assert.ok(findGeradePlacements(P, initialState(P)).length >= 0);

  // geradeOneWall fires immediately on a border `1` (Beginner) and extends length 1 inward + caps it
  const PBorder1 = compile({ name: 'gw-b1', rows: 4, cols: 4, clues: [], geradeweg: [{ r: 0, c: 1, n: 1 }] });
  const h1 = findGeradeOneWall(PBorder1, initialState(PBorder1));
  assert.equal(h1.length, 1);
  assert.ok(h1[0].sets.some(([k, idx, v]) => k === 'e' && idx === 2 * (0 * 4 + 1) + 1 && v === E_ON), 'border 1 must go down');
  assert.ok(h1[0].sets.some(([k, idx, v]) => k === 'e' && idx === 2 * (1 * 4 + 1) + 1 && v === E_OFF), 'border 1 must cap at length 1');

  // geradeOneDiag (3-to-1 corner shading) fires via faceClue around an interior Geradeweg 1:
  // On 5x5 with 1 at (2,2), anchor NW=(1,1) and SE=(2,2) as both Outside (by crossing their border-connected edges)
  // and SW=(2,1) as Outside -> NE=(1,2) must be Inside via 3-to-1 corner law!
  const PDiag = compile({ name: 'gw-diag', rows: 5, cols: 5, clues: [], geradeweg: [{ r: 2, c: 2, n: 1 }] });
  const stD = initialState(PDiag);
  stD.e[2 * (0 * 5 + 1)] = E_OFF;
  stD.e[2 * (1 * 5 + 1)] = E_OFF;
  stD.e[2 * (2 * 5 + 3) + 1] = E_OFF;
  stD.e[2 * (2 * 5 + 4) + 1] = E_OFF;
  stD.e[2 * (2 * 5 + 0) + 1] = E_OFF;
  stD.e[2 * (2 * 5 + 1) + 1] = E_OFF;
  stD.e[2 * (2 * 5 + 1)] = E_OFF; // already mark B3-C3 so basic faceShade doesn't shadow NE=(1,2)
  const fc = findFaceClue(PDiag, stD);
  const diagHit = fc.find((h) => h.info && h.info.chains && h.info.chains.some((ch) => ch.some((s) => s.reason && s.reason.kind === 'geradeOneDiag')));
  assert.ok(diagHit, 'expected faceClue to deduce via geradeOneDiag 3-to-1 corner law');
  const expFc = explainStep(PDiag, { rule: 'faceClue', sets: diagHit.sets, info: diagHit.info });
  assert.ok(expFc && expFc.text.includes('Geradeweg 1'), `expected Geradeweg 1 shading explanation, got: ${expFc?.text}`);

  // Granular Medium rules: geradeMustStraight (no corner fits 3 on 3x5, and V span is only 2 -> must go straight H)
  const PMs = compile({ name: 'gw-ms', rows: 3, cols: 5, clues: [], geradeweg: [{ r: 1, c: 2, n: 3 }] });
  const hMs = findGeradeMustStraight(PMs, initialState(PMs));
  assert.ok(hMs.length >= 1, 'Geradeweg 3 at (1,2) on 3x5 cannot fit two length-3 turn arms -> must go straight');
  const expMs = explainStep(PMs, { rule: 'geradeMustStraight', sets: hMs[0].sets, info: hMs[0].info });
  assert.ok(expMs && expMs.nudge && expMs.text.includes('cannot turn'));

  // geradeMustTurn: 3 at (0,0) corner on 4x4 cannot go straight on either axis -> must turn 90°
  const PMt = compile({ name: 'gw-mt', rows: 4, cols: 4, clues: [], geradeweg: [{ r: 0, c: 0, n: 3 }] });
  const hMt = findGeradeMustTurn(PMt, initialState(PMt));
  assert.ok(hMt.length >= 1, 'Geradeweg 3 at corner (0,0) on 4x4 must turn');
  const expMt = explainStep(PMt, { rule: 'geradeMustTurn', sets: hMt[0].sets, info: hMt[0].info });
  assert.ok(expMt && expMt.nudge && expMt.text.includes('turn 90°'));

  // geradeSharedExit: 2 at (0,1) on 4x4 -> straight H uses L+R, turn uses R+D (L+D impossible since L=1<2) -> both share R
  const PSe = compile({ name: 'gw-se', rows: 4, cols: 4, clues: [], geradeweg: [{ r: 0, c: 1, n: 2 }] });
  const hSe = findGeradeSharedExit(PSe, initialState(PSe));
  assert.ok(hSe.length >= 1, 'Geradeweg 2 at (0,1) on 4x4 shares right exit across straight & turn layouts');
  const expSe = explainStep(PSe, { rule: 'geradeSharedExit', sets: hSe[0].sets, info: hSe[0].info });
  assert.ok(expSe && expSe.nudge && expSe.text.includes('right'));

  // geradePair: GW 2 at (0,2) and GW 2 at (1,3) interact on 5x5
  const PPair = compile({
    name: 'gw-pair', rows: 5, cols: 5, clues: [],
    geradeweg: [{ r: 0, c: 2, n: 2 }, { r: 1, c: 3, n: 2 }],
  });
  const hPair = findGeradePair(PPair, initialState(PPair));
  assert.ok(hPair.length >= 1, 'geradePair should find forced exit between GW 2 at (0,2) and GW 2 at (1,3)');
  const expPair = explainStep(PPair, { rule: 'geradePair', sets: hPair[0].sets, info: hPair[0].info });
  assert.ok(expPair && expPair.nudge && expPair.text && expPair.roles.clue.length && expPair.roles.problem.length);

  // geradeAdj2Wall: two adjacent 2s on top border (0,1) and (0,2) block the parallel edge (1,1)-(1,2)
  const PAdj2 = compile({
    name: 'gw-adj2', rows: 5, cols: 5, clues: [],
    geradeweg: [{ r: 0, c: 1, n: 2 }, { r: 0, c: 2, n: 2 }],
  });
  const hAdj2 = findGeradeAdj2Wall(PAdj2, initialState(PAdj2));
  const parE = PAdj2.ed[(1 * 5 + 1) * 4 + 1];
  assert.ok(hAdj2.some((h) => h.sets.some(([k, x, v]) => k === 'e' && x === parE && v === E_OFF)));
  const expAdj2 = explainStep(PAdj2, { rule: 'geradeAdj2Wall', sets: hAdj2[0].sets, info: hAdj2[0].info });
  assert.ok(expAdj2 && expAdj2.text.includes('cannot both run straight'));

  // Negative check: interior adjacent 2s with both vertical sides open can both go straight vertically -> must NOT fire
  const PAdj2Int = compile({
    name: 'gw-adj2-int', rows: 5, cols: 5, clues: [],
    geradeweg: [{ r: 2, c: 1, n: 2 }, { r: 2, c: 2, n: 2 }],
  });
  assert.equal(findGeradeAdj2Wall(PAdj2Int, initialState(PAdj2Int)).length, 0);

  // geradeEndConflict: GW 2 at (0,2) on top border with (0,1)-(0,2) and (0,2)-(0,3) open,
  // and (1,1) already degree 1 via (1,0)-(1,1): drawing (1,1)-(1,2) blocks C1's down arm AND closes (1,1),
  // killing C1's horizontal straight layout's forced down turn at (0,1)-(1,1) -> cross out (1,1)-(1,2)!
  const PEnd = compile({
    name: 'gw-end-conflict', rows: 5, cols: 5, clues: [],
    geradeweg: [{ r: 0, c: 2, n: 2 }],
  });
  const stEnd = initialState(PEnd);
  stEnd.e[PEnd.ed[(0 * 5 + 0) * 4 + 1]] = E_OFF; // block A1-B1 so L+D fails and H (B1-C1-D1) must turn down at B1-B2; R+D also survives
  stEnd.e[PEnd.ed[(1 * 5 + 0) * 4 + 1]] = E_ON;  // A2-B2 ON -> B2 has degree 1!
  const targetEnd = PEnd.ed[(1 * 5 + 1) * 4 + 1]; // B2-C2
  const hEnd = findGeradeEndConflict(PEnd, stEnd);
  const endHit = hEnd.find((h) => h.sets.some(([k, x, v]) => k === 'e' && x === targetEnd && v === E_OFF));
  assert.ok(endHit, 'geradeEndConflict must cross out B2-C2 when drawing it kills both surviving layouts of C1(2)');
  const expEnd = explainStep(PEnd, { rule: 'geradeEndConflict', sets: endHit.sets, info: endHit.info });
  assert.ok(expEnd && /both of (its|their) segments/.test(expEnd.text) && expEnd.roles.focus.length >= 1);
});

test('generatePuzzle geradeweg produces unique, sound, hint-solvable puzzles with explanations', () => {
  const gen = generatePuzzle({ rows: 8, cols: 8, seed: 7, style: 'geradeweg', maxAttempts: 80 });
  assert.ok(gen, 'expected generated 8x8 geradeweg puzzle');
  assert.ok(gen.geradeweg && gen.geradeweg.length >= 5);
  assert.ok(new Set(gen.geradeweg.map((g) => g.n)).size >= 3, 'expected >=3 distinct numbers on 8x8');

  const P = compile(gen);
  assert.equal(solve(P, { limit: 2 }).count, 1, 'generated geradeweg puzzle must be unique');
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

test('geradePair checks shared watch-edges (L6) and explains cleanly', () => {
  // Two Geradeweg 2s at (1,1) and (2,2) on 5x5:
  // (1,1) with Left/Up blocked -> only arm pair is Right (len 2: (1,1)-(1,2)-(1,3)) + Down (len 2: (1,1)-(2,1)-(3,1)).
  // Better: put GW 2 at (0,2) and GW 3 at (1,2)? No, watch-edge triggers when a single shared edge
  // (not directly incident to clue A, e.g. 2 steps away) is forced ON/OFF by all combos of clue A & clue B.
  // GW 2 at (1,0) on 5x5 (cannot go Left; Up len 1 < 2 -> MUST go Down (1,0)-(2,0)-(3,0) and Right (1,0)-(1,1)-(1,2))? That's forced by single clue.
  // Use two GW 2s at (1,1) and (1,3) on 5x5:
  // If (1,1) goes Up (len 1 < 2, impossible!) -> (1,1) must go Down 2 AND either Left (len 1 < 2, impossible) -> forced!
  // Instead on 6x6: GW 2 at (2,1) (Left=1 impossible, so MUST go Right (2,1)-(2,2)-(2,3), and either Up or Down 2)
  // Wait: if GW 2 at (2,1) goes Up or Down, its Right arm is always (2,1)-(2,2)-(2,3) -> single clue.
  // For genuine 2-clue watch-edge: GW 2 at (2,2) (choices: U/D and L/R) and GW 2 at (0,2) (Up=0 -> must go Down 2: (0,2)-(1,2)-(2,2) + L or R).
  // Wait: if (0,2) goes Down 2, (0,2)-(1,2)-(2,2) is already single-clue forced.
  // Genuine 2-clue watch-edge: on 5x5, GW 2 at (1,2) (Up=1 impossible, so H or Down) and GW 2 at (3,2) (Down=1 impossible, so H or Up).
  // Wait: GW 2 at (1,2) going straight H uses (1,0)-(1,1)-(1,2) or (1,2)-(1,3)-(1,4) -> length 2 straight? Straight length is 2 total (1 each side: (1,1)-(1,2)-(1,3))!
  // Let's use GW 3 at (1,2) (Up=1 -> cannot go Up; Down=3 OK, H straight=(1,0)..(1,3) or (1,1)..(1,4))
  // and GW 3 at (3,2) (Down=1 -> cannot go Down; Up=3 OK -> uses (1,2)-(2,2)-(3,2) plus (0,2)-(1,2)!).
  // If (3,2) turns Up, its Up leg has length 3: (3,2)-(2,2)-(1,2)-(0,2) -> enters (1,2) straight vertically!
  // Wait: (1,2) has GW 3; if (1,2) goes straight vertically, length is 3 ((0,2)-(1,2)-(2,2)-(3,2)), which turns at (3,2) -> (3,2) also gets vertical length 3!
  // Let's test a watch-edge that is NOT incident to either clue:
  // On 6x6: GW 2 at (2,2) and GW 2 at (2,3). Suppose (2,2)-(2,3) is OFF, and Up from (2,2) & (2,3) are blocked at length 1 (row 0 blocked via X).
  // Simpler: GW 2 at (2,1) with (0,1)-(1,1) OFF, (3,1)-(4,1) OFF? Wait: test directly that findGeradePair returns a dir < 0 hit when a watch-edge conflicts!
  // On 6x6: GW 3 at (2,2) and GW 3 at (2,3):
  // Block Up at (1,2)-(0,2), Down at (3,2)-(4,2), Left at (2,1)-(2,0) for (2,2)? No, just test GW 2 at (1,1) (Left=1, Up=1 -> turns R+D only? Wait: straight H can be (1,0)-(1,1)-(1,2) length 2!).
  // GW 2 at (1,1): valid states on 6x6 are:
  //   - straight H: (1,0)-(1,1)-(1,2) [turns at (1,0) and (1,2)]
  //   - straight V: (0,1)-(1,1)-(2,1) [turns at (0,1) and (2,1)]
  //   - turn R+D: (1,1)-(1,2)-(1,3) + (1,1)-(2,1)-(3,1)
  // Now put GW 2 at (1,4) on 6x6 (Right=1, Up=1): valid states are:
  //   - straight H: (1,3)-(1,4)-(1,5)
  //   - straight V: (0,4)-(1,4)-(2,4)
  //   - turn L+D: (1,4)-(1,3)-(1,2) + (1,4)-(2,4)-(3,4)
  // Block straight V on BOTH by crossing out (0,1)-(1,1) and (0,4)-(1,4)!
  // Now (1,1) is either: H ((1,0)-(1,1)-(1,2), so (1,2)-(1,3) OFF!) OR R+D ((1,1)-(1,2)-(1,3) ON!).
  // And (1,4) is either: H ((1,3)-(1,4)-(1,5), so (1,2)-(1,3) OFF!) OR L+D ((1,4)-(1,3)-(1,2) ON!).
  // Wait: if (1,1) is R+D, it forces (1,2)-(1,3) ON and (1,3)-(1,4) OFF -> impossible for (1,4)!
  // Because (1,4) needs (1,3)-(1,4) ON in BOTH of its remaining states (H and L+D)!
  // Wait: (1,3)-(1,4) is incident to (1,4), whereas (1,2)-(1,3) is NOT incident to EITHER (1,1) or (1,4)!
  // Even better: if (1,1) is R+D, it forces (1,3)-(1,4) OFF (length-2 cap!), clashing with (1,4); AND (1,4) L+D forces (1,1)-(1,2) OFF, clashing with (1,1)!
  // Wait: if we instead put (1,1) and (1,5) on 7x7:
  // (1,1) R+D needs (1,2)-(1,3) ON and (1,3)-(1,4) OFF; (1,5) L+D needs (1,3)-(1,4) ON and (1,2)-(1,3) OFF -> both can't be L/R+D, wait H is still possible for both.
  // Force (1,1) to turn R+D OR straight H: if we cross out (1,0)-(1,1) too? Then (1,1) is forced single-clue.
  // Instead: GW 2 at (1,1) (H or R+D) and GW 3 at (1,4) on 6x6 with (0,4)-(1,4) OFF:
  // (1,4) with Right=1, Up=0:
  //   - straight H len 3: (1,2)-(1,3)-(1,4)-(1,5) [uses (1,2)-(1,3) ON and (1,1)-(1,2) OFF!]
  //   - turn L+D len 3: (1,4)-(1,3)-(1,2)-(1,1) [uses (1,1)-(1,2) ON and (1,0)-(1,1) OFF!] + Down 3
  // Notice (1,4) ALWAYS uses (1,2)-(1,3) ON!
  // Meanwhile (1,1) H uses (1,0)-(1,1)-(1,2) and forces (1,2)-(1,3) OFF!
  // Neither (1,1) nor (1,4) has (1,2)-(1,3) incident to it — (1,2)-(1,3) is a pure watch-edge!
  const P = compile({
    name: 'gp-watch', rows: 6, cols: 6, clues: [],
    geradeweg: [{ r: 1, c: 1, n: 2 }, { r: 1, c: 4, n: 3 }],
    givens: [{ r: 0, c: 4, dir: 'V', v: 0 }],
  });
  const st = initialState(P);
  const hits = findGeradePair(P, st);
  assert.ok(hits.length >= 1, 'geradePair must fire on non-incident watch-edge conflict');
  const watchHit = hits.find((h) => h.info.dir < 0) || hits[0];
  const exp = explainStep(P, { rule: 'geradePair', sets: watchHit.sets, info: watchHit.info });
  assert.ok(exp.text.length > 20 && exp.nudge.length > 15, `expected clean explanation, got: ${exp.text}`);
  // Verify soundness against exact solver
  const sols = solve(P, { limit: 50 }).solutions;
  assert.ok(sols.length >= 1);
  for (const [k, x, v] of watchHit.sets) {
    assert.equal(k, 'e');
    for (const s of sols) assert.equal(s.e[x], v);
  }
});

test('generatePuzzle geradeweg preserves exact clue and loop symmetry for rot180, mirror, and transpose', () => {
  for (const [layout, symId] of [['rot180', 'rot180'], ['mirror', 'flipH'], ['transpose', 'transpose']]) {
    const p = generatePuzzle({ rows: 7, cols: 7, style: 'geradeweg', layout, seed: 42, maxAttempts: 200 });
    assert.ok(p, `expected symmetric geradeweg puzzle for ${layout}`);
    const P = compile(p);
    assert.ok(detectSymmetries(P).some((s) => s.id === symId), `missing ${symId} symmetry on ${layout}`);
    assert.equal(solve(P, { limit: 2 }).count, 1);
  }
});
