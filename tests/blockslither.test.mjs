import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, initialState, isSolved, encodeSolution, decodeSolution,
  toCsvRow, parseCsv, symmetryKey, puzzleHash, E_ON, E_OFF,
} from '../js/logic.js';
import { rate, nextStep } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { computeHint } from '../js/hintstep.js';
import { blockSlitherStates } from '../js/variants/blockslither.js';
import { autoXForced, applyAutoShade, facesFromSolvedLoop } from '../js/marks.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { boardSvg } from '../js/print.js';
import { makeRng, generatePuzzle } from '../js/generator.js';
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
  const p = generatePuzzle({ style: 'blockslither', rows: 7, cols: 7, targetTier: 'Medium', seed: 303, budgetMs: 3000 });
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
