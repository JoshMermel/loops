import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, toCsv, parseCsv, symmetryKey, puzzleHash, isSolved,
  initialState, E_ON,
} from '../js/logic.js';
import { rate, applySets } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { emptyMarks } from '../js/session.js';
import { cyclicRuns, tapaLoopStates } from '../js/variants/tapaloop.js';
import { boardSvg } from '../js/print.js';
import { buildHelpModel } from '../js/helptext.js';
import { generatePuzzle } from '../js/generator.js';
import { referenceCount } from './reference_solver.mjs';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const VALID_TAPA_PATTERNS = [
  [0], [1], [2], [3], [4], [5], [6], [7], [8],
  [1, 1], [1, 2], [1, 3], [1, 4], [1, 5],
  [2, 2], [2, 3], [2, 4], [3, 3],
  [1, 1, 1], [1, 1, 2], [1, 1, 3], [1, 2, 2],
  [1, 1, 1, 1],
];

test('Tapa-Like Loop exact solver matches brute-force referenceCount on 120 random 4x4 and 5x5 boards', () => {
  const rng = mulberry32(0x7A9A1009);
  let totalZero = 0, totalUnique = 0, totalMulti = 0;

  for (let trial = 0; trial < 120; trial++) {
    const rows = trial < 60 ? 4 : 5;
    const cols = trial < 35 ? 4 : 5;
    const N = rows * cols;
    const kClues = 2 + Math.floor(rng() * (rows === 4 ? 3 : 5));
    const used = new Set();
    const tapaloop = [];
    // Mix purely random patterns and loop-derived patterns so we hit 0, 1, and multi-solution boards
    if (trial % 2 === 0) {
      for (let k = 0; k < kClues; k++) {
        let cell = Math.floor(rng() * N);
        let tries = 0;
        while (used.has(cell) && tries++ < 30) cell = Math.floor(rng() * N);
        if (used.has(cell)) continue;
        used.add(cell);
        const nums = VALID_TAPA_PATTERNS[Math.floor(rng() * VALID_TAPA_PATTERNS.length)];
        tapaloop.push({ r: (cell / cols) | 0, c: cell % cols, nums });
      }
    } else {
      const blank = compile({ name: 'b', rows, cols, clues: [] });
      const loopRes = solve(blank, { limit: 1, rng });
      const sol = loopRes.solutions[0];
      const off = [];
      for (let i = 0; i < N; i++) if (sol.cell[i] !== 2) off.push(i);
      for (let i = off.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [off[i], off[j]] = [off[j], off[i]];
      }
      const dr8 = [-1, -1, -1, 0, 1, 1, 1, 0];
      const dc8 = [-1, 0, 1, 1, 1, 0, -1, -1];
      for (let k = 0; k < Math.min(kClues, off.length); k++) {
        const u = off[k];
        const r = (u / cols) | 0, c = u % cols;
        let mask = 0;
        for (let b = 0; b < 8; b++) {
          const nr = r + dr8[b], nc = c + dc8[b];
          if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && sol.cell[nr * cols + nc] === 2) mask |= (1 << b);
        }
        tapaloop.push({ r, c, nums: cyclicRuns(mask) });
      }
    }
    const raw = { name: `TL-REF-${trial}`, rows, cols, clues: [], tapaloop };
    const P = compile(raw);
    const got = solve(P, { limit: 200 });
    const ref = referenceCount(raw);
    assert.equal(got.count, Math.min(ref, 200), `trial ${trial} (${rows}x${cols}) solver=${got.count} ref=${ref}`);
    if (got.count === 0) totalZero++;
    else if (got.count === 1) totalUnique++;
    else totalMulti++;
    for (const sol of got.solutions) {
      assert.ok(isSolved(P, sol.e), `trial ${trial} solution failed isSolved`);
    }
  }
  assert.ok(totalZero > 0 && totalUnique > 0 && totalMulti > 0, `expected mix of 0/1/multi: ${totalZero}/${totalUnique}/${totalMulti}`);
});

test('Tapa-Like Loop CSV round-trip, dihedral symmetryKey invariance, 90° rotation, help card, and multi-number print SVG', () => {
  const raw = {
    name: 'TL-UNIT-1',
    rows: 6,
    cols: 6,
    clues: [],
    tapaloop: [
      { r: 1, c: 1, nums: [5] },
      { r: 1, c: 4, nums: [1, 3] },
      { r: 4, c: 1, nums: [1, 1, 2] },
      { r: 4, c: 4, nums: [1, 1, 1, 1] },
    ],
  };
  const P = compile(raw);

  // CSV round-trip
  const csv = toCsv([P]);
  const [parsed] = parseCsv(csv);
  const P2 = compile(parsed);
  assert.equal(puzzleHash(P), puzzleHash(P2));
  assert.equal(symmetryKey(P), symmetryKey(P2));

  // 90° CW rotation preserves symmetryKey
  const rotP = rotatePuzzleCW(P);
  assert.equal(symmetryKey(P), symmetryKey(rotP));

  // Help card & cell-note control enabled
  const hm = buildHelpModel(P);
  assert.equal(hm.cards['help-card-tapaloop'], true);
  assert.equal(hm.controls['help-ctrl-cellnotes'], true);

  // Print SVG renders all 1/2/3/4-number layouts cleanly
  const svg = boardSvg(P);
  assert.ok(svg.includes('>5<') && svg.includes('>3<') && svg.includes('>2<') && svg.includes('>1<'));
});

test('Tapa-Like Loop human rules and live error highlights (zero false positives) on unique 5x5 boards', () => {
  const rng = mulberry32(0x42424242);
  const dr8 = [-1, -1, -1, 0, 1, 1, 1, 0];
  const dc8 = [-1, 0, 1, 1, 1, 0, -1, -1];
  const blank5 = compile({ name: 'blank5', rows: 5, cols: 5, clues: [] });
  const found = [];

  for (let attempt = 0; attempt < 80 && found.length < 15; attempt++) {
    const loopRes = solve(blank5, { limit: 1, rng });
    if (loopRes.count < 1) continue;
    const solLoop = loopRes.solutions[0];
    const offCells = [];
    for (let i = 0; i < 25; i++) if (solLoop.cell[i] !== 2) offCells.push(i);
    if (offCells.length < 3) continue;
    const tapaloop = offCells.map((u) => {
      const r = (u / 5) | 0, c = u % 5;
      let mask = 0;
      for (let b = 0; b < 8; b++) {
        const nr = r + dr8[b], nc = c + dc8[b];
        if (nr >= 0 && nr < 5 && nc >= 0 && nc < 5 && solLoop.cell[nr * 5 + nc] === 2) mask |= (1 << b);
      }
      return { r, c, nums: cyclicRuns(mask) };
    });
    const P = compile({ name: `TL-U-${attempt}`, rows: 5, cols: 5, clues: [], tapaloop });
    const sol = solve(P, { limit: 2 });
    if (sol.count === 1) found.push({ P, sol: sol.solutions[0] });
  }
  assert.ok(found.length >= 10, `expected >=10 unique 5x5 boards, got ${found.length}`);

  for (const { P, sol } of found) {
    const r = rate(P);
    const st = initialState(P);
    for (const step of r.steps) {
      if (!step.sets || !step.sets.length) continue;
      for (const [kind, idx, val] of step.sets) {
        if (kind === 'e') assert.equal(sol.e[idx], val, `${P.name} rule ${step.rule} wrong edge ${idx}`);
        else if (kind === 'c') assert.equal(sol.cell[idx], val, `${P.name} rule ${step.rule} wrong cell ${idx}`);
      }
      const exp = explainStep(P, step, st);
      assert.ok(exp.text && exp.text.length > 5 && exp.nudge && exp.nudge.length > 5, `${P.name} ${step.rule} explain`);
      assert.ok(applySets(st, step.sets));
    }

    // Zero false positives on partial solution edges
    const m = emptyMarks(P);
    for (let x = 0; x < P.numEdges; x++) {
      if (sol.e[x] !== E_ON) continue;
      m.edges[x] = 1;
      const states = tapaLoopStates(P, m);
      assert.ok(!states.includes('bad'), `${P.name} false-positive bad at edge ${x}`);
    }
  }
});

test('generatePuzzle tapaloop produces unique, sound, hint-solvable puzzles with multi-number clues', () => {
  const P = generatePuzzle({ rows: 8, cols: 8, style: 'tapaloop', seed: 101, maxAttempts: 120 });
  assert.ok(P, 'expected generated Tapa-Like Loop puzzle');
  assert.equal(solve(P, { limit: 2 }).count, 1);
  const r = rate(P);
  assert.ok(r.solved, 'expected hint-solvable puzzle');
  assert.ok(P.tapaloop.some((c) => c.nums.length >= 2), 'expected at least one multi-number Tapa clue');
});
