import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, isSolved, parseCsv, toCsv, symmetryKey, puzzleHash,
  initialState, propagate, decodeSolution, E_ON, E_OFF,
} from '../js/logic.js';
import { rate, nextStep } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { inoutStates, findInoutEdge } from '../js/variants/inout.js';
import { autoXForced, autoShadeCompute, faceGroupOf } from '../js/marks.js';
import { hitTestCoords } from '../js/board.js';
import { buildHelpModel } from '../js/helptext.js';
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

test('exact solver matches brute-force referenceCount on random Uchisoto, pure IN/OUT, and Slitherlink+IN/OUT boards', () => {
  const rand = makeRng(20261202);
  // 1. 40 random 4x4 fullBoard + inout (Uchisoto) boards
  for (let t = 0; t < 40; t++) {
    const inout = [];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const u = rand();
        if (u < 0.25) inout.push({ r, c, side: 'I' });
        else if (u < 0.50) inout.push({ r, c, side: 'O' });
      }
    }
    const raw = { name: `io_full_${t}`, rows: 4, cols: 4, clues: [], inout, fullBoard: true };
    const P = compile(raw);
    const fast = solve(P, { limit: 100 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on 4x4 fullBoard+inout #${t}: fast=${fast.count} ref=${ref}`);
    for (const s of fast.solutions) {
      assert.equal(isSolved(P, s.e), true);
    }
  }

  // 2. 20 random 4x4 pure inout (non-fullBoard) boards
  for (let t = 0; t < 20; t++) {
    const inout = [];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const u = rand();
        if (u < 0.30) inout.push({ r, c, side: 'I' });
        else if (u < 0.55) inout.push({ r, c, side: 'O' });
      }
    }
    if (!inout.some((x) => x.side === 'I')) inout.push({ r: 1, c: 1, side: 'I' });
    const raw = { name: `io_pure_${t}`, rows: 4, cols: 4, clues: [], inout };
    const P = compile(raw);
    const fast = solve(P, { limit: 200 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on 4x4 pure inout #${t}: fast=${fast.count} ref=${ref}`);
  }

  // 3. 20 random 4x4 Slitherlink + inout (Sheep & Wolves style) boards
  for (let t = 0; t < 20; t++) {
    const inout = [];
    const slither = [];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        if (rand() < 0.35) inout.push({ r, c, side: rand() < 0.5 ? 'I' : 'O' });
        if (rand() < 0.35) slither.push({ r, c, n: Math.floor(rand() * 4) });
      }
    }
    const raw = { name: `io_sl_${t}`, rows: 4, cols: 4, clues: [], slither, inout };
    const P = compile(raw);
    const fast = solve(P, { limit: 200 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on 4x4 slither+inout #${t}: fast=${fast.count} ref=${ref}`);
  }
});

test('CSV round-trip, symmetryKey invariance, puzzleHash, 90° CW rotation, and print SVG for IN/OUT', () => {
  const raw = {
    name: 'UCHISOTO-TEST',
    rows: 4,
    cols: 4,
    clues: [],
    inout: [
      { r: 0, c: 0, side: 'I' },
      { r: 1, c: 1, side: 'O' },
      { r: 2, c: 2, side: 'I' },
    ],
    fullBoard: true,
    solution: '',
    rules: '',
    tier: 'Beginner',
    score: 10,
  };
  const csv = toCsv([raw]);
  assert.ok(csv.includes('0:0:FI'));
  assert.ok(csv.includes('1:1:FO'));
  const [parsed] = parseCsv(csv);
  assert.deepEqual(parsed.inout, raw.inout);
  assert.equal(parsed.fullBoard, true);

  // Dihedral rotation invariance of symmetryKey & round-trip of 4x 90° CW rotations
  const k0 = symmetryKey(raw);
  const h0 = puzzleHash(raw);
  const rot1 = rotatePuzzleCW(raw);
  assert.equal(symmetryKey(rot1), k0);
  assert.equal(puzzleHash(rot1), h0, 'rotatePuzzleCW preserves canonical save hashKey');
  assert.deepEqual(rot1.inout.map(({ r, c, side }) => ({ r, c, side })), [
    { r: 0, c: 2, side: 'I' },
    { r: 1, c: 1, side: 'O' },
    { r: 2, c: 0, side: 'I' },
  ]);
  const rot4 = rotatePuzzleCW(rotatePuzzleCW(rotatePuzzleCW(rot1)));
  assert.deepEqual(rot4.inout.map(({ r, c, side }) => ({ r, c, side })), raw.inout);

  // Print SVG renders IN and OUT pills cleanly
  const P = compile(raw);
  const svg = boardSvg(P);
  assert.ok(svg.includes('inout-print-badge'));
  assert.ok(svg.includes('>IN</text>'));
  assert.ok(svg.includes('>OUT</text>'));
});

test('inoutStates has zero false positives on partial solutions, detects violations, and Auto-Shade/Auto-X anchor IN/OUT', () => {
  const gen = generatePuzzle({ rows: 6, cols: 6, seed: 42, style: 'full-uchisoto', targetTier: 'Medium', maxAttempts: 80 });
  assert.ok(gen, 'expected 6x6 full-uchisoto puzzle');
  const P = compile(gen);
  const solEdges = decodeSolution(P, gen.solution).e;

  // Zero false positives across 50 random subsets of the true solution (lines + crosses)
  const rand = makeRng(99);
  for (let trial = 0; trial < 50; trial++) {
    const marks = emptyMarks(P);
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] < 0) continue;
      if (rand() < 0.65) marks.edges[x] = solEdges[x] === E_ON ? 1 : 2;
    }
    const st = inoutStates(P, marks);
    assert.ok(st.every((s) => s === ''), `false positive on partial solution trial ${trial}`);
  }

  // Direct border violation triggers 'bad'
  const ioIn = P.inout.find((io) => io.side === 'I');
  const ioOut = P.inout.find((io) => io.side === 'O');
  assert.ok(ioIn && ioOut);

  // Auto-Shade immediately shades IN as 1 (Inside) and OUT as 2 (Outside) on empty board
  const empty = emptyMarks(P);
  const { color: shaded } = autoShadeCompute(P, empty);
  assert.equal(shaded[ioIn.f], 1);
  assert.equal(shaded[ioOut.f], 2);

  // Explicit violation: cross out border edge of an IN border square or draw border edge of OUT border square
  const borderTest = compile({
    name: 'border-bad',
    rows: 4,
    cols: 4,
    clues: [],
    inout: [{ r: 0, c: 0, side: 'I' }, { r: 0, c: 1, side: 'O' }],
    fullBoard: true,
  });
  const mBad = emptyMarks(borderTest);
  const topEdge0 = borderTest.faceEdges[0 * 4 + 0];
  mBad.edges[topEdge0] = 2; // cross on border of IN square -> impossible
  assert.equal(inoutStates(borderTest, mBad)[0], 'bad');

  const mAdj = emptyMarks(borderTest);
  const shared = borderTest.faceEdges[0 * 4 + 1];
  mAdj.edges[shared] = 2; // cross between IN and OUT -> both bad
  const adjStates = inoutStates(borderTest, mAdj);
  assert.deepEqual(adjStates, ['bad', 'bad']);

  // Auto-X crosses border edge of OUT square and treats merged OUT-OUT seam as blocked without emitting a visible X
  const axBoard = compile({
    name: 'ax-test',
    rows: 4,
    cols: 4,
    clues: [],
    inout: [{ r: 0, c: 0, side: 'O' }, { r: 0, c: 1, side: 'O' }],
    fullBoard: true,
  });
  const ax = autoXForced(axBoard, emptyMarks(axBoard));
  assert.equal(ax[axBoard.faceEdges[0 * 4 + 0]], 1, 'border of OUT auto-crossed');
  const seamEdge = axBoard.faceEdges[0 * 4 + 1];
  assert.equal(axBoard.inoutSeamEdge[seamEdge], 1, 'shared edge of OUT-OUT is a merged seam');
  assert.equal(ax[seamEdge], 0, 'merged seam does not emit a visible Auto-X');
  assert.equal(axBoard.inoutGroups.length, 1, 'adjacent same-side clues merge into 1 room');
  assert.deepEqual([axBoard.inoutGroups[0].cx, axBoard.inoutGroups[0].cy], [1, 0.5]);
  assert.deepEqual(faceGroupOf(axBoard, 0), [0, 1]);
  // Clicking the erased seam hits the merged face, not an edge
  const hitSeam = hitTestCoords(axBoard, 44, 22);
  assert.equal(hitSeam.kind, 'face');
});

test('merged 2x2 / 2x3 Uchisoto rooms with interior voids match brute-force referenceCount and render cleanly', () => {
  // 4x4 with 2x3 merged IN room around voids (1,1) and (1,2)
  const raw = {
    name: 'merged-2x3',
    rows: 4,
    cols: 4,
    clues: [],
    voids: [{ r: 1, c: 1 }, { r: 1, c: 2 }],
    inout: [
      { r: 0, c: 0, side: 'I' }, { r: 0, c: 1, side: 'I' }, { r: 0, c: 2, side: 'I' },
      { r: 1, c: 0, side: 'I' }, { r: 1, c: 1, side: 'I' }, { r: 1, c: 2, side: 'I' },
    ],
    fullBoard: true,
  };
  const P = compile(raw);
  const fast = solve(P, { limit: 50 });
  const ref = referenceCount(raw);
  assert.equal(fast.count, ref);
  assert.equal(P.inoutGroups.length, 1);
  assert.deepEqual([P.inoutGroups[0].cx, P.inoutGroups[0].cy], [1.5, 1]);
  assert.equal(P.inoutVoidMask[1 * 4 + 1], 1);
  assert.equal(P.inoutVoidMask[1 * 4 + 2], 1);

  // Help model does NOT show Swiss cheese cutout card when voids belong to merged Uchisoto rooms
  const help = buildHelpModel(P);
  assert.equal(help.cards['help-card-inout'], true);
  assert.equal(help.cards['help-card-voids'], false);

  // Print SVG renders ONE IN badge and NO Swiss-cheese void cutout gray box
  const svg = boardSvg(P);
  assert.equal((svg.match(/inout-print-badge/g) || []).length, 1);
  assert.equal(svg.includes('void-hole-print'), false);
});

test('generatePuzzle full-uchisoto produces unique, sound, hint-solvable puzzles with valid explanations', () => {
  const gen = generatePuzzle({ rows: 6, cols: 6, seed: 7, style: 'full-uchisoto', maxAttempts: 80 });
  assert.ok(gen, 'expected generated full-uchisoto puzzle');
  assert.equal(gen.fullBoard, true);
  assert.ok(gen.inout.length >= 4);
  assert.ok(gen.inout.some((x) => x.side === 'I') && gen.inout.some((x) => x.side === 'O'));

  const P = compile(gen);
  const sol = decodeSolution(P, gen.solution).e;
  const rated = rate(P);
  assert.equal(rated.solved, true);
  assert.equal(rated.tier, gen.tier);
  assert.equal(rated.score, gen.score);

  // Walk hints to completion and verify every step matches the unique solution and produces text
  const st = initialState(P);
  let steps = 0;
  while (steps < 200) {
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

  // Verify findInoutEdge soundness on initial state
  const st0 = initialState(P);
  for (const h of findInoutEdge(P, st0)) {
    for (const [, idx, val] of h.sets) {
      assert.equal(sol[idx], val);
    }
  }
  assert.equal(propagate(P, st0), true);
});
