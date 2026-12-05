import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  compile, solve, parseCsv, toCsv, symmetryKey, puzzleHash, initialState, E_ON, E_OFF,
} from '../js/logic.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { rate } from '../js/rating.js';
import { computeHint } from '../js/hintstep.js';
import { explainStep } from '../js/explain.js';
import { generatePuzzle, makeRng } from '../js/generator.js';
import { creekStates } from '../js/variants/creek.js';
import { referenceCount } from './reference_solver.mjs';
import { boardSvg } from '../js/print.js';

test('Modified Creek exact solver matches independent brute-force reference across 60 random pure & hybrid boards', () => {
  const rng = makeRng(20261205);
  for (let t = 0; t < 60; t++) {
    const rows = 4 + (t % 2);
    const cols = 4 + ((t >> 1) % 2);
    const creek = [];
    for (let r = 1; r <= rows - 2; r++) {
      for (let c = 1; c <= cols - 2; c++) {
        if (rng() < 0.55) creek.push({ r, c, n: Math.floor(rng() * 5) });
      }
    }
    const clues = [];
    if (t % 3 === 0) {
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (rng() < 0.15) clues.push({ r, c, t: rng() < 0.5 ? 'W' : 'B' });
        }
      }
    }
    const slither = [];
    if (t % 4 === 0) {
      for (let r = 0; r < rows - 1; r++) {
        for (let c = 0; c < cols - 1; c++) {
          if (rng() < 0.2) slither.push({ r, c, n: Math.floor(rng() * 4) });
        }
      }
    }
    const raw = { name: `ck_ref_${t}`, rows, cols, clues, creek, slither };
    const P = compile(raw);
    const got = solve(P, { limit: 10 });
    const want = referenceCount(raw);
    if (want >= 10) assert.equal(got.count, 10);
    else assert.equal(got.count, want, `Mismatch on board ${t} (${rows}x${cols})`);
  }
});

test('Modified Creek CSV round-trip, symmetryKey, puzzleHash, 90° CW rotation, and print SVG', () => {
  const p = generatePuzzle({ rows: 8, cols: 8, style: 'creek', seed: 101 });
  assert.ok(p && p.creek && p.creek.length >= 4);
  const csv = toCsv([p]);
  const [back] = parseCsv(csv);
  assert.equal(back.creek.length, p.creek.length);
  assert.equal(symmetryKey(back), symmetryKey(p));
  assert.equal(puzzleHash(back), puzzleHash(p));

  const rot = rotatePuzzleCW(p);
  assert.equal(symmetryKey(rot), symmetryKey(p));
  const P = compile(rot);
  const res = solve(P, { limit: 2 });
  assert.equal(res.count, 1);

  const svg = boardSvg(compile(p));
  assert.ok(svg.includes('<svg') && svg.includes('<text'));
});

test('Modified Creek human rules and hints solve tasting book puzzles end-to-end', () => {
  const csv = fs.readFileSync('data/creek-8x8-tasting.csv', 'utf8');
  const rows = parseCsv(csv);
  assert.equal(rows.length, 24);
  for (const row of rows.slice(0, 12)) {
    const P = compile(row);
    const r = rate(P);
    assert.ok(r.solved, `Expected ${row.name} (${row.tier}) to be human-solved`);
    assert.ok(r.steps.length > 0, `Expected rating steps on ${row.name}`);
    const ex = explainStep(P, r.steps[0]);
    assert.ok(ex && ex.text, `Expected explanation for first step on ${row.name}`);
  }
});

test('Modified Creek live error highlights have zero false positives on true solution', () => {
  const csv = fs.readFileSync('data/creek-8x8-tasting.csv', 'utf8');
  const rows = parseCsv(csv);
  for (const row of rows) {
    const P = compile(row);
    const sol = solve(P, { limit: 2 });
    assert.equal(sol.count, 1);
    const fullEdges = new Uint8Array(P.numEdges);
    for (let x = 0; x < P.numEdges; x++) fullEdges[x] = sol.solutions[0].e[x] === E_ON ? 1 : 0;
    const statesFull = creekStates(P, { edges: fullEdges });
    assert.ok(statesFull.every((s) => s === 'done'), `Expected all clues done on solution of ${row.name}`);

    // Partial empty board must have zero 'bad' states
    const emptyStates = creekStates(P, { edges: new Uint8Array(P.numEdges) });
    assert.ok(emptyStates.every((s) => s !== 'bad'), `False positive on empty board of ${row.name}`);
  }
});
