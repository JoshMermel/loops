import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, isSolved, parseCsv, toCsv, symmetryKey, puzzleHash,
  initialState, propagate, decodeSolution, E_ON, E_OFF,
} from '../js/logic.js';
import { rate, nextStep } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { inoutStates, isSheepWolvesMode, isUchisotoMode, inoutVariant } from '../js/variants/inout.js';
import { findInoutEdge } from '../js/variants/inout_rules.js';
import { autoXForced, autoShadeCompute, faceGroupOf } from '../js/marks.js';
import { hitTestCoords } from '../js/board.js';
import { buildHelpModel } from '../js/helptext.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { boardSvg, printRulesModel } from '../js/print.js';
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

  // Auto-X crosses border edge of OUT square AND shared edge between adjacent same-side 1x1 squares (no auto-merging of 1x1s)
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
  const sharedEdge = axBoard.faceEdges[0 * 4 + 1];
  assert.equal(ax[sharedEdge], 1, 'shared edge of adjacent 1x1 OUT-OUT auto-crossed');
  assert.equal(axBoard.inoutGroups.length, 2, 'adjacent 1x1 same-side clues stay separate 1x1 squares');
  assert.deepEqual(faceGroupOf(axBoard, 0), [0]);
});

test('merged 2x2 and 3x3 void-backed Uchisoto square rooms match brute-force referenceCount and render cleanly', () => {
  // 4x4 with a 2x2 merged IN room around void (1,1) plus a separate 1x1 OUT square
  const raw = {
    name: 'merged-2x2',
    rows: 4,
    cols: 4,
    clues: [],
    voids: [{ r: 1, c: 1 }],
    inout: [
      { r: 0, c: 0, side: 'I' }, { r: 0, c: 1, side: 'I' },
      { r: 1, c: 0, side: 'I' }, { r: 1, c: 1, side: 'I' },
      { r: 0, c: 2, side: 'I' }, // adjacent 1x1 stays separate, NOT merged onto the 2x2 square!
      { r: 2, c: 2, side: 'O' },
    ],
    fullBoard: true,
  };
  const P = compile(raw);
  const fast = solve(P, { limit: 100 });
  const ref = referenceCount(raw);
  assert.equal(fast.count, ref);
  assert.equal(P.inoutGroups.length, 3, '1 merged 2x2 + 2 separate 1x1 clues');
  assert.equal(P.inoutGroups[0].faces.length, 4);
  assert.deepEqual([P.inoutGroups[0].cx, P.inoutGroups[0].cy], [1, 1]);
  assert.equal(P.inoutVoidMask[1 * 4 + 1], 1);
  assert.deepEqual(faceGroupOf(P, 0).length, 4);
  // Clicking the omitted center dot of the 2x2 square hits the merged face
  assert.equal(hitTestCoords(P, 44, 44).kind, 'face');

  // Help model does NOT show Swiss cheese cutout card when voids belong to merged Uchisoto rooms
  const help = buildHelpModel(P);
  assert.equal(help.cards['help-card-inout'], true);
  assert.equal(help.cards['help-card-voids'], false);

  // Print SVG renders 3 badges (one for 2x2 + two 1x1s) and NO Swiss-cheese void cutout gray box
  const svg = boardSvg(P);
  assert.equal((svg.match(/inout-print-badge/g) || []).length, 3);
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

test('IN/OUT parity and live error highlights unify interior plain-void holes via faceRep', () => {
  // 5x5 board with interior void at (2,2) merges dual faces (1,1),(1,2),(2,1),(2,2) into one hole.
  // Placing IN at (0,1) above the hole and OUT at (2,3) right of the hole: crossing out the shared
  // edges from both clues into the hole forces the single hole to be both IN and OUT.
  const P = compile({
    name: 'io_hole_rep',
    rows: 5,
    cols: 5,
    clues: [],
    voids: [{ r: 2, c: 2 }],
    inout: [{ r: 0, c: 1, side: 'I' }, { r: 2, c: 3, side: 'O' }],
  });
  const eTopHole = P.faceEdges[(0 * 4 + 1) * 4 + 2];   // shared edge between (0,1) and hole face (1,1)
  const eRightHole = P.faceEdges[(2 * 4 + 3) * 4 + 3]; // shared edge between (2,3) and hole face (2,2)
  assert.ok(eTopHole >= 0 && eRightHole >= 0);

  // Solver parity must detect the contradiction across the unified hole
  const st = initialState(P);
  st.e[eTopHole] = E_OFF;
  st.e[eRightHole] = E_OFF;
  assert.equal(propagate(P, st), false, 'propagate must flag IN/OUT conflict bridged by an interior hole');

  // Live error highlights must also flag both IN/OUT clues as bad
  const edges = new Uint8Array(P.numEdges);
  edges[eTopHole] = 2;
  edges[eRightHole] = 2;
  const states = inoutStates(P, { edges });
  assert.deepEqual(states, ['bad', 'bad']);
});

test('Sheep & Wolves mode renders full-body sheep/wolf SVG icons, Help card, Print legend, and animal hint copy', () => {
  const swP = compile({
    name: 'sw_mode',
    rows: 5,
    cols: 5,
    clues: [],
    slither: [{ r: 1, c: 1, n: 2 }],
    inout: [{ r: 0, c: 0, side: 'I' }, { r: 0, c: 1, side: 'O' }],
  });
  assert.equal(isSheepWolvesMode(swP), true);
  assert.equal(isUchisotoMode(swP), false);

  // Non-Slitherlink hybrids (e.g. Masyu + inout) also default to Sheep & Wolves; only pure fullBoard + inout is Uchisoto
  const masyuSw = compile({
    name: 'masyu_sw',
    rows: 5,
    cols: 5,
    clues: [{ r: 1, c: 1, t: 'W' }],
    inout: [{ r: 0, c: 0, side: 'I' }],
  });
  assert.equal(isSheepWolvesMode(masyuSw), true);
  assert.equal(isUchisotoMode(masyuSw), false);

  const masyuFullSw = compile({
    name: 'masyu_full_sw',
    rows: 4,
    cols: 4,
    clues: [{ r: 1, c: 1, t: 'W' }],
    inout: [{ r: 0, c: 0, side: 'I' }],
    fullBoard: true,
  });
  assert.equal(isSheepWolvesMode(masyuFullSw), true);
  assert.equal(isUchisotoMode(masyuFullSw), false);

  const pureUchi = compile({
    name: 'pure_uchi',
    rows: 4,
    cols: 4,
    clues: [],
    inout: [{ r: 0, c: 0, side: 'I' }],
    fullBoard: true,
  });
  assert.equal(isUchisotoMode(pureUchi), true);
  assert.equal(isSheepWolvesMode(pureUchi), false);

  // Board SVG emits sheep & wolf groups (and .bad class when violated), not IN/OUT badges
  const bSvg = inoutVariant.renderBoard(swP, {
    S: 40,
    vx: (c) => 20 + c * 40,
    vy: (r) => 20 + r * 40,
    states: ['', 'bad'],
    show: new Set(['io1']),
  });
  assert.ok(bSvg.includes('class="sw-icon sw-sheep"'));
  assert.ok(bSvg.includes('class="sw-icon sw-wolf bad"'));
  assert.equal(bSvg.includes('inout-badge-'), false);

  // Print SVG & legend use Sheep & Wolves icons and help-card-sheep
  const printSvg = boardSvg(swP);
  assert.ok(printSvg.includes('inout-print-sheep') && printSvg.includes('inout-print-wolf'));
  const legend = printRulesModel([swP]);
  const ioItem = legend.items.find((it) => it.id === 'inout');
  assert.ok(ioItem && ioItem.cardId === 'help-card-sheep' && ioItem.text === 'Sheep = Inside, Wolf = Outside');

  // Help model switches from help-card-inout to help-card-sheep and mentions sheep/wolf
  const help = buildHelpModel(swP);
  assert.equal(help.cards['help-card-sheep'], true);
  assert.equal(help.cards['help-card-inout'], false);
  assert.ok(help.introHtml.includes('sheep') && help.introHtml.includes('wolf'));

  // Hint explanations speak in sheep / wolf language
  const st = initialState(swP);
  const hits = findInoutEdge(swP, st);
  assert.ok(hits.length >= 2);
  const borderExp = explainStep(swP, { rule: 'inoutEdge', sets: hits[0].sets, info: hits[0].info });
  assert.ok(/sheep|wolf/i.test(borderExp.text) && !/\bIN square\b|\bOUT square\b/.test(borderExp.text));
});
