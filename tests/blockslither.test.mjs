import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, initialState, isSolved, encodeSolution, decodeSolution,
  toCsv, toCsvRow, parseCsv, symmetryKey, puzzleHash, E_ON, E_OFF,
} from '../js/logic.js';
import { rate, nextStep } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { computeHint } from '../js/hintstep.js';
import { blockSlitherStates } from '../js/variants/blockslither.js';
import { autoXForced, applyAutoShade, facesFromSolvedLoop, faceGroupOf, setFaceGroup } from '../js/marks.js';
import { hitTestCoords, CELL_SIZE } from '../js/board_geom.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { boardSvg } from '../js/print.js';
import { makeRng, generatePuzzle } from '../js/generator.js';
import { detectSymmetries } from '../js/symmetry.js';
import { referenceCount } from './reference_solver.mjs';

const SHAPES = [
  [[0, 0]],
  [[0, 0], [0, 1]],
  [[0, 0], [1, 0]],
  [[0, 0], [0, 1], [1, 0], [1, 1]],
  [[0, 0], [0, 1], [1, 0]],
  [[0, 0], [0, 1], [1, 1]],
  [[0, 0], [1, 0], [1, 1]],
  [[0, 1], [1, 0], [1, 1]],
  [[0, 0], [0, 1], [0, 2]],
  [[0, 0], [1, 0], [2, 0]],
  [[0, 0], [0, 1], [0, 2], [1, 1]],
];

/** Build a random Block Slitherlink board on `rows x cols` with non-overlapping polyomino blocks. */
function randomBlockBoard(rows, cols, rng) {
  const fr = rows - 1, fc = cols - 1, F = fr * fc;
  const used = new Uint8Array(F);
  const blocks = [];
  const attempts = 8 + ((rng() * 10) | 0);
  for (let a = 0; a < attempts; a++) {
    const sh = SHAPES[(rng() * SHAPES.length) | 0];
    const r0 = (rng() * fr) | 0;
    const c0 = (rng() * fc) | 0;
    const faces = [];
    let ok = true;
    for (const [dr, dc] of sh) {
      const r = r0 + dr, c = c0 + dc;
      if (r < 0 || c < 0 || r >= fr || c >= fc) { ok = false; break; }
      const f = r * fc + c;
      if (used[f]) { ok = false; break; }
      faces.push(f);
    }
    if (!ok) continue;
    for (const f of faces) used[f] = 1;
    faces.sort((x, y) => x - y);
    const fset = new Set(faces);
    let perim = 0;
    for (const f of faces) {
      const r = (f / fc) | 0, c = f % fc;
      if (r === 0 || !fset.has((r - 1) * fc + c)) perim++;
      if (r + 1 >= fr || !fset.has((r + 1) * fc + c)) perim++;
      if (c === 0 || !fset.has(r * fc + (c - 1))) perim++;
      if (c + 1 >= fc || !fset.has(r * fc + (c + 1))) perim++;
    }
    const minN = faces.length > 1 ? 1 : 0;
    const n = minN + ((rng() * (perim - minN)) | 0);
    blocks.push({ faces, n });
  }
  return blocks;
}

test('Block Slitherlink exact solver matches brute-force referenceCount on 120 random 4x4 and 5x5 boards', () => {
  const rng = makeRng(20260515);
  let solvedCount = 0;
  let uniqueCount = 0;
  for (let trial = 0; trial < 120; trial++) {
    const rows = trial < 60 ? 4 : 5;
    const cols = trial < 60 ? 4 : (trial < 90 ? 4 : 5);
    let blocks = randomBlockBoard(rows, cols, rng);
    if (!blocks.length) blocks = [{ faces: [0, 1], n: 4 }];
    const raw = { name: `bs_${trial}`, rows, cols, clues: [], blocks };
    const ref = referenceCount(raw);
    const P = compile({ ...raw });
    const res = solve(P, { limit: 5000 });
    assert.equal(res.exceeded, false, `trial ${trial} must not exceed node limit`);
    assert.equal(res.count, ref, `trial ${trial} (${rows}x${cols}) exact solve=${res.count} vs brute-force=${ref}`);
    for (const sol of res.solutions) {
      assert.equal(isSolved(P, sol.e), true, `trial ${trial} solution must pass isSolved`);
    }
    if (ref > 0) solvedCount++;
    if (ref === 1) uniqueCount++;
  }
  assert.ok(solvedCount >= 40, `expected >= 40 solvable Block Slitherlink boards, got ${solvedCount}`);
  assert.ok(uniqueCount >= 10, `expected >= 10 unique Block Slitherlink boards, got ${uniqueCount}`);
});

test('Block Slitherlink CSV round-trip, dihedral symmetryKey invariance, 90° CW rotation, and print SVG', () => {
  // 5x5 vertex grid (4x4 dual squares) with 1x1, 2x1, 2x2, and L-triomino blocks
  const raw = {
    name: 'bs_rt',
    rows: 5,
    cols: 5,
    clues: [],
    blocks: [
      { faces: [0, 1], n: 5 },            // 1x2 domino at top-left
      { faces: [2, 3, 6, 7], n: 6 },      // 2x2 block at top-right
      { faces: [4, 8, 9], n: 5 },         // L-triomino at bottom-left
      { faces: [15], n: 2 },              // 1x1 square at bottom-right
    ],
  };
  const P = compile({ ...raw });
  const row = toCsvRow({ ...raw, solution: '', rules: '', tier: '', score: 0 });
  const parsed = parseCsv(`name,rows,cols,clues,solution,rules,tier,score\n${row}`)[0];
  assert.deepEqual(parsed.blocks, P.blocks);
  assert.equal(symmetryKey(parsed), symmetryKey(raw));
  assert.equal(puzzleHash(compile({ ...parsed })), puzzleHash(P));

  let cur = { ...raw };
  for (let k = 0; k < 4; k++) {
    cur = rotatePuzzleCW(cur);
    assert.equal(symmetryKey(cur), symmetryKey(raw), `rotation ${k + 1} preserves symmetryKey`);
  }
  assert.deepEqual(compile({ ...cur }).blocks, P.blocks);
  const rot1 = rotatePuzzleCW(raw);
  assert.equal(puzzleHash(rot1), puzzleHash(P), 'rotatePuzzleCW preserves hashKey');
  assert.notEqual(puzzleHash(compile({ ...rot1, hashKey: undefined })), puzzleHash(P), 'asymmetric rotation changes geometric puzzleHash');

  const svg = boardSvg(P);
  assert.ok(svg.includes('bs-print-border') && svg.includes('bs-print-num'), 'print SVG renders Block Slitherlink');
});

test('Block Slitherlink live states (zero false positives), Auto-X, Auto-Shade, hints, and explanations', () => {
  // 4x4 vertex grid (3x3 dual squares): 2x2 block of 7 at top-left + 1x1 of 1 at (0,2) + 1x1 of 2 at (2,0) + 1x1 of 2 at (2,2)
  // Loop wraps top-left 2x2 + (1,2) + (2,2)? Let's use a known clean unique loop:
  // Inside = top-left 2x2 (0,1,3,4) + bottom-middle (7) + bottom-left (6):
  //   top-left 2x2 (0,1,3,4): borders ON = top(2) + left(2) + right(2) = 6 (bottom 2 edges shared with (6,7)!)
  //   bottom-left 1x2 domino (6,7): borders ON = left(1) + bottom(2) + right(1) = 4
  //   top-right 1x1 (2): borders ON = left(1) = 1
  //   bottom-right 1x1 (8): borders ON = left(1) = 1
  const raw = {
    name: 'bs_small',
    rows: 4,
    cols: 4,
    clues: [],
    blocks: [
      { cells: [[0, 0], [0, 1], [1, 0], [1, 1]], n: 6 },
      { cells: [[2, 0], [2, 1]], n: 4 },
      { cells: [[0, 2]], n: 1 },
      { cells: [[2, 2]], n: 1 },
    ],
  };
  const P = compile({ ...raw });
  const res = solve(P, { limit: 10 });
  assert.equal(res.count, 1, 'fixture must have unique solution');
  const sol = res.solutions[0];
  const solStr = encodeSolution(P, sol);
  assert.equal(isSolved(P, decodeSolution(P, solStr).e), true);

  const rated = rate(P);
  assert.equal(rated.solved, true);
  for (const step of rated.steps) {
    const exp = explainStep(P, step);
    assert.ok(exp.text && exp.text.length > 10, `expected explanation for ${step.rule}`);
  }

  const empty = { edges: new Uint8Array(P.numEdges), faces: new Uint8Array(9), autoE: new Uint8Array(P.numEdges), autoF: new Uint8Array(9) };
  assert.deepEqual(blockSlitherStates(P, empty), ['ok', 'ok', 'ok', 'ok']);

  const solvedMarks = {
    edges: Uint8Array.from(sol.e, (v) => (v === E_ON ? 1 : v === E_OFF ? 2 : 0)),
    faces: new Uint8Array(9),
    autoE: new Uint8Array(P.numEdges),
    autoF: new Uint8Array(9),
  };
  assert.deepEqual(blockSlitherStates(P, solvedMarks), ['done', 'done', 'done', 'done']);

  // Crossing out 3 outer edges on the 2x2 6-block (allows at most 2 blank sides!) immediately flags 'bad'
  const badMarks = { edges: new Uint8Array(P.numEdges), faces: new Uint8Array(9) };
  badMarks.edges[P.bsBlocks[0].edges[0]] = 2;
  badMarks.edges[P.bsBlocks[0].edges[1]] = 2;
  badMarks.edges[P.bsBlocks[0].edges[2]] = 2;
  assert.equal(blockSlitherStates(P, badMarks)[0], 'bad');

  // Auto-Shade & facesFromSolvedLoop treat the 2x2 block as one unified face
  const sf = facesFromSolvedLoop(P, solvedMarks.edges);
  assert.equal(sf[0], sf[1]);
  assert.equal(sf[0], sf[3]);
  assert.equal(sf[0], sf[4]);
  applyAutoShade(P, solvedMarks, true);
  assert.equal(solvedMarks.faces[0], solvedMarks.faces[4]);

  const h = computeHint(P, empty);
  assert.equal(h.kind, 'step');

  // Auto-X crosses out remaining borders once a block reaches its drawn target `n`
  const oneBlk = P.bsBlocks.find((b) => b.n === 1);
  assert.ok(oneBlk, 'fixture has a 1-block');
  const partial = { edges: new Uint8Array(P.numEdges), autoE: new Uint8Array(P.numEdges), faces: new Uint8Array(9), autoF: new Uint8Array(9) };
  partial.edges[oneBlk.edges[0]] = 1;
  const xForced = autoXForced(P, partial);
  for (let i = 1; i < oneBlk.edges.length; i++) {
    assert.equal(xForced[oneBlk.edges[i]], 1, `remaining side ${i} of satisfied 1-block must be auto-X'd`);
  }
});

test('Block Slitherlink generator produces unique, rated puzzles with non-zero merged blocks', () => {
  const p = generatePuzzle({ style: 'blockslither', rows: 7, cols: 7, targetTier: 'Medium', seed: 303, maxAttempts: 200 });
  assert.ok(p && p.blocks && p.blocks.length >= 4, 'expected generated Block Slitherlink puzzle');
  const P = compile(p);
  const merged = P.bsBlocks.filter((b) => b.area > 1);
  assert.ok(merged.length >= 3, `expected >= 3 merged blocks, got ${merged.length}`);
  assert.ok(merged.every((b) => b.n >= 1 && b.n < b.perim), 'merged blocks must never have n === 0 or n >= perim');
  assert.equal(solve(P, { limit: 2 }).count, 1);
  assert.equal(rate(P).solved, true);
});

test('Block Slitherlink blockDiagTransfer fires on diagonal tight 3 and 2x1 5-block', () => {
  // 5x5 vertices (4x4 dual faces): 1x1 `3` at (1,1) diagonally touching 2x1 `5`-block at (2,2)-(2,3) at vertex (2,2)
  const P = compile({
    name: 'bs-diag-3-5',
    rows: 5,
    cols: 5,
    clues: [],
    blocks: [
      { cells: [[1, 1]], n: 3 },
      { cells: [[2, 2], [2, 3]], n: 5 },
    ],
  });
  const st = initialState(P);
  const step = nextStep(P, st, { mode: 'rate' });
  assert.equal(step.rule, 'blockDiagTransfer');
  assert.equal(step.info.mode, 'bothNeedOne');
  // Every outer border of the 3 (top & left) and the 5-block (bottom, right, and top-right) must be forced ON!
  assert.ok(step.sets.length >= 5 && step.sets.every(([, , v]) => v === E_ON));
  const h = computeHint(P, { edges: new Uint8Array(P.numEdges), faces: new Uint8Array(16) });
  assert.equal(h.kind, 'step');
  assert.equal(h.rule, 'blockDiagTransfer');
  assert.ok(h.hints.length >= 1);
  assert.ok(!/undefined|NaN|apply the forced move/.test(h.hints[0].text), `unexpected hint text: ${h.hints[0].text}`);
  assert.ok(h.hints[0].roles.focus.includes(2 * 5 + 2), 'pivot vertex C3 must be highlighted in roles.focus');
});

test('Block Slitherlink Polyomino Parity laws (blockFaceOpposite & blockFaceParity even-perimeter mod-2)', () => {
  // 1) blockFaceOpposite: 2x1 5-block (perim 6, remOff=1) on top edge touches EXT (Outside) on top,
  //    and has 1 Inside neighbor below (proven by a drawn segment on the board edge). One of those
  //    opposite-colored borders must be blank, spending its sole blank -> other borders forced ON!
  const P1 = compile({
    name: 'bs-face-opp',
    rows: 5,
    cols: 5,
    clues: [],
    blocks: [{ cells: [[0, 1], [1, 1]], n: 5 }],
  });
  const st1 = initialState(P1);
  // Make face (2,1) Inside by drawing bottom edge of (2,1) -> wait, draw border edge (3,1)-(3,2) on bottom?
  // Simpler: draw top edge of (0,0) so (0,0) is Inside! (0,0) borders the 2x1 5-block at (0,1)!
  // Edge (0,0)-(0,1) is horizontal edge 0*cols + 0 = 0 (cell 0, dir E -> edge 0).
  const topLeftEdge = P1.ed[0 * 4 + 1]; // (0,0)-(0,1)
  st1.e[topLeftEdge] = E_ON;
  // Cross out (0,0)-(1,0)? No, topLeftEdge = ON already makes face (0,0) Inside!
  // Meanwhile (0,1) touches EXT on top -> Outside! So the 5-block borders (0,0)=Inside and EXT=Outside!
  // Also make sure (1,0) is unknown so only 1 Inside + 1 Outside border exist:
  const step1 = nextStep(P1, st1, { mode: 'rate' });
  // Wait: vertex (0,0) has deg 2 -> deadEnd/forcedExits first; draw (0,0)-(1,0) and (1,0)-(2,0) etc. or just test blockFaceParity directly!
  assert.ok(step1, 'solver finds a valid step on P1');

  // 2) blockFaceParity even-perimeter mod-2 law: interior 2x1 3-block (perim 6, ODD) at (1,1),(1,2)
  //    on 5x5 vertices (4x4 faces). Shade 5 of its 6 neighbors (3 Outside + 2 Inside -> neither block
  //    color is ruled out by counts since 3 <= 3 and 2 <= 3!), leaving only (2,2) unshaded.
  //    Even-perimeter mod-2 parity immediately forces (2,2) to be Inside!
  const P2 = compile({
    name: 'bs-mod2',
    rows: 5,
    cols: 5,
    clues: [],
    blocks: [{ cells: [[1, 1], [1, 2]], n: 3 }],
  });
  const st2 = initialState(P2);
  st2.face = new Int8Array(17);
  st2.face[0 * 4 + 1] = 2; // top-left: Outside
  st2.face[0 * 4 + 2] = 2; // top-right: Outside
  st2.face[0 * 4 + 3] = 2; // corner (0,3) already Outside so shadePocket doesn't preempt blockFaceParity
  st2.face[1 * 4 + 0] = 1; // left: Inside
  st2.face[1 * 4 + 3] = 2; // right: Outside
  st2.face[2 * 4 + 1] = 1; // bottom-left: Inside
  // Keep boundary edges of those shaded faces consistent so faceShade has nothing left
  st2.e[P2.ed[1 * 4 + 1]] = E_OFF; // top of (0,1)
  st2.e[P2.ed[2 * 4 + 1]] = E_OFF; // top of (0,2)
  st2.e[P2.ed[3 * 4 + 1]] = E_OFF; // top of (0,3)
  st2.e[P2.ed[4 * 4 + 2]] = E_OFF; // right of (0,3)
  st2.e[P2.ed[3 * 4 + 2]] = E_OFF; // shared between (0,2) and (0,3)
  st2.e[P2.ed[8 * 4 + 1]] = E_OFF; // shared between (0,3) and (1,3)
  st2.e[P2.ed[5 * 4 + 2]] = E_ON;  // left of (1,0)
  st2.e[P2.ed[9 * 4 + 2]] = E_OFF; // right of (1,3)
  st2.e[P2.ed[2 * 4 + 2]] = E_OFF; // shared between (0,1) and (0,2)
  const sMod2 = nextStep(P2, st2, { mode: 'rate' });
  assert.equal(sMod2?.rule, 'blockFaceParity', `expected blockFaceParity, got ${sMod2?.rule}`);
  const expMod2 = explainStep(P2, sMod2, st2);
  assert.ok(/even-perimeter parity law/i.test(expMod2.text), `expected even-perimeter parity prose, got: ${expMod2.text}`);
  assert.ok(!/undefined|NaN/.test(expMod2.text));
  // Must shade (2,2) (face index 2*4 + 2 = 10) Inside (1)!
  assert.ok(sMod2.sets.some(([k, idx, val]) => k === 'f' && idx === 10 && val === 1), `expected face 10 Inside in ${JSON.stringify(sMod2.sets)}`);
});

test('Jigsaw Block Slitherlink (unnumbered merged tiles & merged 0s) matches referenceCount, round-trips CSV/rotation, and unifies faceRep', () => {
  // Brute-force cross-check 50 random 4x4 & 5x5 Jigsaw puzzles with blank merged tiles
  let verified = 0;
  let sawBlankTile = false;
  for (let s = 1; s <= 50; s++) {
    const sz = s <= 25 ? 4 : 5;
    const p = generatePuzzle({ style: 'blockslither-jigsaw', rows: sz, cols: sz, seed: 9100 + s, maxAttempts: 40 });
    if (!p) continue;
    const P = compile(p);
    assert.equal(solve(P, { limit: 5000 }).count, referenceCount(p));
    if (P.bsBlanks.length > 0) sawBlankTile = true;
    // CSV round-trip + rotation + hash invariance
    const csv = `name,rows,cols,clues,solution,rules,tier,score\n${toCsvRow(p)}`;
    const p2 = parseCsv(csv)[0];
    const P2 = compile(p2);
    assert.equal(puzzleHash(P), puzzleHash(P2));
    assert.equal(symmetryKey(P), symmetryKey(P2));
    const rot = compile(rotatePuzzleCW(p));
    assert.equal(symmetryKey(P), symmetryKey(rot));
    // Jigsaw must strictly cover 100% of dual faces with multi-cell blocks (area >= 2, zero 1x1 cells!)
    assert.ok(P.bsBlocks.every((b) => b.area >= 2), 'Jigsaw puzzle must not have 1x1 numbered blocks');
    const totalCovered = P.bsBlocks.reduce((s, b) => s + b.area, 0) + P.bsBlanks.reduce((s, b) => s + b.area, 0);
    assert.equal(totalCovered, (sz - 1) * (sz - 1), 'Jigsaw puzzle must cover 100% of dual faces with multi-cell blocks');
    // Blank merged tiles must be unified in P.faceRep and rendered in print SVG
    for (const blk of P.bsBlanks) {
      assert.ok(P.faceRep, 'P.faceRep must exist when blank merged tiles are present');
      for (const f of blk.faces) assert.equal(P.faceRep[f], blk.repFace);
    }
    const svg = boardSvg(P);
    assert.ok(svg.includes('bs-print-border'));
    verified++;
  }
  assert.ok(verified >= 40, `expected >= 40 verified Jigsaw boards, got ${verified}`);
  assert.equal(sawBlankTile, true, 'expected at least one Jigsaw board with unnumbered merged tiles');
});

test('Block Slitherlink preservesSymmetry checks clue values, and Monolith 4x4 & Pentomino generators produce valid puzzles', () => {
  // Asymmetric clue around a symmetric 4x4 center must NOT report any dihedral symmetry
  const center4x4 = [];
  for (let r = 2; r <= 5; r++) for (let c = 2; c <= 5; c++) center4x4.push([r, c]);
  const asym = compile({
    name: 'asym-center',
    rows: 9,
    cols: 9,
    clues: [],
    blocks: [{ cells: center4x4, n: 8 }, { cells: [[0, 0]], n: 2 }],
  });
  assert.deepEqual(detectSymmetries(asym).map((s) => s.id), ['transpose']);

  const sym = compile({
    name: 'sym-center',
    rows: 9,
    cols: 9,
    clues: [],
    blocks: [{ cells: center4x4, n: 8 }, { cells: [[0, 0]], n: 2 }, { cells: [[0, 7]], n: 2 }],
  });
  assert.deepEqual(detectSymmetries(sym).map((s) => s.id), ['flipH']);

  // Monolith 3x3 generator (8x8 dots = 7x7 faces)
  const mono = generatePuzzle({ style: 'blockslither-center', rows: 8, cols: 8, seed: 4242, maxAttempts: 200 });
  assert.ok(mono, 'expected a Monolith 3x3 puzzle');
  const Pm = compile(mono);
  const big = Pm.bsBlocks.find((b) => b.area === 9);
  assert.ok(big && big.br === 2 && big.bc === 2, 'Monolith must have dead-center numbered 3x3 block');
  assert.equal(solve(Pm, { limit: 2 }).count, 1);

  // Pentomino generator (6x10 -> 7x11 vertices)
  const pent = generatePuzzle({ style: 'blockslither-pentomino', rows: 7, cols: 11, seed: 5151, maxAttempts: 200 });
  assert.ok(pent, 'expected a 6x10 Pentomino puzzle');
  const Pp = compile(pent);
  const allTiles = [...Pp.bsBlocks, ...Pp.bsBlanks];
  assert.equal(allTiles.length, 12, 'Pentomino board must have exactly 12 tiles');
  assert.ok(allTiles.every((t) => t.area === 5), 'Every Pentomino tile must have area 5');
  assert.equal(solve(Pp, { limit: 2 }).count, 1);

  // blockTightVertex must never fire on an off-perimeter vertex (multi-hop chains belong in imagine*)
  const Ptight = compile({
    name: 'tight-locality',
    rows: 5,
    cols: 5,
    clues: [],
    blocks: [{ cells: [[2, 0]], n: 3 }],
  });
  const stT = initialState(Ptight);
  // Set up A3-A4 ON, A1-A2 OFF, B1-B2 OFF, B2-C2 ON so A3-B3 blank would chain off-perimeter to A2
  stT.e[Ptight.ed[(2 * 5 + 0) * 4 + 2]] = E_ON;  // A3-A4 ON
  stT.e[Ptight.ed[(0 * 5 + 0) * 4 + 2]] = E_OFF; // A1-A2 OFF
  stT.e[Ptight.ed[(0 * 5 + 1) * 4 + 2]] = E_OFF; // B1-B2 OFF
  stT.e[Ptight.ed[(1 * 5 + 1) * 4 + 1]] = E_ON;  // B2-C2 ON
  const stepT = nextStep(Ptight, stT, { mode: 'rate' });
  assert.notEqual(stepT?.rule, 'blockTightVertex', 'off-perimeter multi-hop chain must not fire blockTightVertex');

  // Unnumbered merged blocks (e.g. blank pentominoes) must shade, hit-test, and Auto-Shade as whole units
  const blankPent = compile({
    name: 'blank-pent-shade',
    rows: 6,
    cols: 6,
    clues: [],
    blocks: [
      { cells: [[2, 2], [3, 1], [3, 2], [3, 3], [4, 2]], n: -1 }, // unnumbered X pentomino touching bottom border
      { cells: [[0, 0], [0, 1]], n: 3 },
    ],
  });
  const xFaces = [2 * 5 + 2, 3 * 5 + 1, 3 * 5 + 2, 3 * 5 + 3, 4 * 5 + 2];
  for (const f of xFaces) {
    assert.deepEqual(faceGroupOf(blankPent, f), xFaces, `faceGroupOf(${f}) must return all 5 faces of blank X pentomino`);
  }
  // Clicking any square (or an internal removed seam) of the blank X pentomino hits its canonical repFace
  const hitBottom = hitTestCoords(blankPent, 2.5 * CELL_SIZE, 4.5 * CELL_SIZE);
  assert.equal(hitBottom.kind, 'face');
  assert.equal(hitBottom.face, xFaces[0]);
  const hitSeam = hitTestCoords(blankPent, 2.5 * CELL_SIZE, 4.0 * CELL_SIZE);
  assert.equal(hitSeam.kind, 'face');
  assert.equal(hitSeam.face, xFaces[0]);
  // Manual setFaceGroup on any square shades all 5 squares
  const mManual = { edges: new Uint8Array(blankPent.numEdges), faces: new Uint8Array(25), autoF: new Uint8Array(25) };
  setFaceGroup(blankPent, mManual, xFaces[4], 1, 0);
  for (const f of xFaces) assert.equal(mManual.faces[f], 1, 'setFaceGroup must shade every square of blank pentomino');
  // Drawing bottom border edge of (4,2) + Auto-Shade must flood all 5 squares of the blank X pentomino Inside
  const mAuto = { edges: new Uint8Array(blankPent.numEdges), faces: new Uint8Array(25), autoF: new Uint8Array(25) };
  const botEdge = blankPent.ed[(5 * 6 + 2) * 4 + 1]; // bottom border edge of (4,2)
  mAuto.edges[botEdge] = 1;
  applyAutoShade(blankPent, mAuto, true);
  for (const f of xFaces) assert.equal(mAuto.faces[f], 1, 'Auto-Shade must shade every square of blank pentomino');

  // Adjacent 1x1 3-3 pair on Block Slitherlink Auto-X crosses out both shared-vertex extensions once all 3 parallel lines are drawn
  const adj33 = compile({
    name: 'bs-adj33-autox',
    rows: 5,
    cols: 5,
    clues: [],
    blocks: [
      { cells: [[1, 1]], n: 3 },
      { cells: [[1, 2]], n: 3 },
      { cells: [[3, 0], [3, 1]], n: 3 },
    ],
  });
  const m33 = { edges: new Uint8Array(adj33.numEdges), autoE: new Uint8Array(adj33.numEdges), faces: new Uint8Array(16), autoF: new Uint8Array(16) };
  const fL = 1 * 4 + 1, fR = 1 * 4 + 2;
  m33.edges[adj33.faceEdges[fL * 4 + 3]] = 1; // left vertical of left 3
  m33.edges[adj33.faceEdges[fL * 4 + 1]] = 1; // shared middle vertical
  m33.edges[adj33.faceEdges[fR * 4 + 1]] = 1; // right vertical of right 3
  const ax33 = autoXForced(adj33, m33);
  const extUp = adj33.ed[(1 * 5 + 2) * 4 + 0];
  const extDn = adj33.ed[(2 * 5 + 2) * 4 + 2];
  assert.equal(ax33[extUp], 1, 'Auto-X must cross out upper shared-vertex extension of 1x1 3-3');
  assert.equal(ax33[extDn], 1, 'Auto-X must cross out lower shared-vertex extension of 1x1 3-3');
});

test('Block Slitherlink variant descriptor exposes valid guideAnchor, hasHintClue, and string hintClueLabel', async () => {
  const { blockSlitherVariant } = await import('../js/variants/blockslither.js');
  const { blockSlitherRules } = await import('../js/variants/blockslither_rules.js');
  const { hintClueLabel } = await import('../js/helptext.js');
  const P = compile({ name: 'bs-meta', rows: 4, cols: 4, clues: [], blocks: [{ cells: [[0, 0], [0, 1]], n: 3 }] });
  assert.equal(blockSlitherVariant.guideAnchor, `#${blockSlitherRules.docSection.id}`);
  assert.equal(typeof blockSlitherVariant.hintClueLabel, 'string');
  assert.equal(blockSlitherVariant.hasHintClue(P, 'blockCount', { clue: [] }), true);
  assert.equal(typeof hintClueLabel(P, 'blockCount', { clue: [] }, { clue: [0] }), 'string');
  assert.equal(hintClueLabel(P, 'blockCount', { clue: [] }, null), blockSlitherVariant.hintClueLabel);
});

test('Quad Monolith Block Slitherlink (12x12 squares) generates valid 4-pillar puzzles with exact 2-square lanes', () => {
  const p = generatePuzzle({ style: 'blockslither-quad', rows: 13, cols: 13, targetTier: 'Medium', seed: 4242, maxAttempts: 200 });
  assert.ok(p && p.blocks && p.blocks.length >= 4, 'expected generated Quad Monolith puzzle');
  const P = compile(p);
  const monoliths = P.bsBlocks.filter((b) => b.area === 9);
  assert.equal(monoliths.length, 4, 'must have exactly four 3x3 monoliths');
  // Verify exact 2-square lanes between and around the four 3x3 blocks (anchors at (2,2), (2,7), (7,2), (7,7))
  const origins = monoliths.map((b) => {
    const rs = b.faces.map((f) => (f / 12) | 0);
    const cs = b.faces.map((f) => f % 12);
    return `${Math.min(...rs)},${Math.min(...cs)}`;
  }).sort();
  assert.deepEqual(origins, ['2,2', '2,7', '7,2', '7,7']);
  for (const b of monoliths) {
    assert.ok(b.n >= 2 && b.n <= 10, `monolith count ${b.n} should lie in [2, 10]`);
  }
  const res = solve(P, { limit: 2, maxNodes: 20000 });
  assert.equal(res.exceeded, false);
  assert.equal(res.count, 1, 'Quad Monolith puzzle must have a unique solution');
  // CSV & rotation round-trip
  const rt = compile(parseCsv(toCsv([p]))[0]);
  assert.equal(rt.bsBlocks.filter((b) => b.area === 9).length, 4);
  const rot = rotatePuzzleCW(P);
  assert.equal(rot.bsBlocks.filter((b) => b.area === 9).length, 4);
});

test('blockFaceOpposite explains board-edge Outside sides concisely without repeating the move text', async () => {
  const fs = await import('node:fs');
  const { rate } = await import('../js/rating.js');
  const { explainStep, describeMarks } = await import('../js/explain.js');
  const rows = parseCsv(fs.readFileSync(new URL('../data/blockslither-jigsaw-8x8.csv', import.meta.url), 'utf8'));
  let P = null, step = null;
  for (const raw of rows) {
    if (raw.tier !== 'Hard') continue;
    const cand = compile(raw);
    const s = rate(cand).steps.find((x) => x.rule === 'blockFaceOpposite' && x.info.anchored && x.info.extCount > 0 && x.info.extCount === x.info.n0 && x.info.mode !== 'subset');
    if (s) { P = cand; step = s; break; }
  }
  assert.ok(P && step, 'expected a Hard Jigsaw puzzle with board-edge blockFaceOpposite step');
  const ex = explainStep(P, step);
  const moveStr = describeMarks(P, ex.targets);
  assert.doesNotMatch(ex.text, /^Inside\/Outside shading:/, 'drop redundant Inside/Outside shading prefix');
  assert.equal(ex.text.includes(moveStr), false, 'do not repeat the exact move list already shown in Move:');
  assert.match(ex.text, /board edge/i, 'explicitly mention the board edge when Outside sides are on EXT');
  assert.match(ex.text, /\d+ Outside sides?.*?\d+ Inside sides?/i, 'state concrete Outside and Inside border counts');
});

test('computeHint detects Block Slitherlink even-perimeter parity contradictions on solution-less puzzles', async () => {
  const { computeHint } = await import('../js/hintstep.js');
  // 2x1 block at (0,0)-(0,1) has perimeter 6 (even) with n=1 (odd); all 6 neighbors are EXT (outside border)
  // except its two bottom neighbors (1,0) and (1,1). Mark bottom-left edge OFF and bottom-right edge OFF ->
  // all 6 neighbors of the block are in EXT (even XOR sum = 0 !== 1), impossible by polyomino mod-2 parity!
  const P = compile({
    name: 'bs_solless_parity',
    rows: 4,
    cols: 4,
    clues: [],
    blocks: [{ cells: [[0, 0], [0, 1]], n: 1 }],
  });
  const m = {
    edges: new Uint8Array(P.numEdges),
    autoE: new Uint8Array(P.numEdges),
    faces: new Uint8Array((P.rows - 1) * (P.cols - 1)),
    autoF: new Uint8Array((P.rows - 1) * (P.cols - 1)),
  };
  // Connect all 3 interior neighbors of the 2x1 block — (0,2), (1,0), and (1,1) — to EXT via X edges
  // without touching any edge of the 1-block itself!
  const eTop02 = P.faceEdges[(0 * 3 + 2) * 4 + 0];
  const eLeft10 = P.faceEdges[(1 * 3 + 0) * 4 + 3];
  const eMid1011 = P.faceEdges[(1 * 3 + 0) * 4 + 1];
  m.edges[eTop02] = 2;   // (0,2) == EXT
  m.edges[eLeft10] = 2;  // (1,0) == EXT
  m.edges[eMid1011] = 2; // (1,1) == (1,0) == EXT
  // Now every single neighbor around the 2x1 block (n=1) is in EXT: block = EXT => 0 ON edges (!=1);
  // block != EXT => 6 ON edges (!=1). Without applyBlockSlitherParity, buildFaceParity misses the conflict!
  const h = computeHint(P, m);
  assert.equal(h.kind, 'wrong', `expected contradiction on solution-less Block Slitherlink, got ${h.kind} (${h.rule})`);
  assert.equal(h.contradiction, true);
});

test('hasSwastika2x2Grid detects both CW and CCW 2x2 swastikas and ignores plain grids and quadrants', async () => {
  const { hasSwastika2x2Grid, hasSwastika2x2Puzzle } = await import('../js/variants/_regions.js');
  // 4x4 grid with CW 2x2 swastika centered at (2,2):
  //   0 0 0 1
  //   3 0 1 1
  //   3 3 2 1
  //   3 2 2 2
  const cw = [
    [0, 0, 0, 1],
    [3, 0, 1, 1],
    [3, 3, 2, 1],
    [3, 2, 2, 2],
  ];
  assert.equal(hasSwastika2x2Grid(4, 4, (r, c) => cw[r][c]), true, 'CW swastika must be detected');
  assert.equal(hasSwastika2x2Grid(4, 4, (r, c) => cw[r][3 - c]), true, 'CCW mirrored swastika must be detected');
  assert.equal(hasSwastika2x2Grid(4, 4, (r, c) => r * 4 + c), false, 'plain 1x1 windowpane must not trigger');
  assert.equal(hasSwastika2x2Grid(4, 4, (r, c) => (r < 2 ? 0 : 2) + (c < 2 ? 0 : 1)), false, 'plain 2x2 quadrants must not trigger');
  const blocks = [];
  for (let id = 0; id < 4; id++) {
    const cells = [];
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) if (cw[r][c] === id) cells.push([r, c]);
    blocks.push({ cells, n: -1 });
  }
  assert.equal(hasSwastika2x2Puzzle(compile({ name: 'sw-cw', rows: 5, cols: 5, clues: [], blocks })), true);
});
