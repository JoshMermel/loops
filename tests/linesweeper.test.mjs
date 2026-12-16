import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, toCsv, parseCsv, symmetryKey, puzzleHash, isSolved,
  initialState, OFF, E_ON,
} from '../js/logic.js';
import { rate, applySets } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { computeHint, checkMarksAgainstSolution } from '../js/hintstep.js';
import { rotatePuzzleCW, rotateMarksCW, unrotateMarksCW } from '../js/rotate.js';
import { emptyMarks, serializeMarks, deserializeMarks } from '../js/session.js';
import { cycleCellNote, toggleCellOff, reconcileCellNotes, reconcileAutoX, CELL_OFF, CELL_LOOP } from '../js/marks.js';
import { linesweeperStates } from '../js/variants/linesweeper.js';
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

test('Linesweeper exact solver matches brute-force referenceCount on 120 random 4x4 and 5x5 boards', () => {
  const rng = mulberry32(0x11223344);
  let totalUnique = 0, totalMulti = 0, totalZero = 0;

  for (let trial = 0; trial < 120; trial++) {
    const rows = trial < 70 ? 4 : 5;
    const cols = trial < 40 ? 4 : 5;
    const N = rows * cols;
    const kClues = 2 + Math.floor(rng() * (rows === 4 ? 4 : 6));
    const used = new Set();
    const linesweeper = [];
    for (let k = 0; k < kClues; k++) {
      let cell = Math.floor(rng() * N);
      let tries = 0;
      while (used.has(cell) && tries++ < 30) cell = Math.floor(rng() * N);
      if (used.has(cell)) continue;
      used.add(cell);
      const r = (cell / cols) | 0, c = cell % cols;
      // Pick realistic count in [0..8] (weighted toward 0..6, plus occasional 7..8 / over-cap to test impossible)
      const n = trial % 15 === 0 ? Math.floor(rng() * 9) : Math.floor(rng() * 7);
      linesweeper.push({ r, c, n });
    }
    const raw = { name: `LS-REF-${trial}`, rows, cols, clues: [], linesweeper };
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

test('Linesweeper CSV round-trip, dihedral symmetryKey invariance, 90° rotation, help card, print SVG, and dot notes', () => {
  // Hand-crafted 5x5 Linesweeper with unique solution (outer ring minus one notch)
  const raw = {
    name: 'LS-UNIT-1',
    rows: 5,
    cols: 5,
    clues: [],
    linesweeper: [
      { r: 1, c: 1, n: 5 },
      { r: 1, c: 3, n: 5 },
      { r: 3, c: 1, n: 5 },
      { r: 3, c: 3, n: 5 },
    ],
  };
  const P = compile(raw);
  const res = solve(P, { limit: 5 });
  assert.ok(res.count >= 1, 'expected solvable board');

  // CSV round-trip
  const csv = toCsv([P]);
  const [parsed] = parseCsv(csv);
  const P2 = compile(parsed);
  assert.equal(puzzleHash(P), puzzleHash(P2));
  assert.equal(symmetryKey(P), symmetryKey(P2));

  // 90° CW rotation preserves solution count & symmetryKey
  const rotP = rotatePuzzleCW(P);
  assert.equal(symmetryKey(P), symmetryKey(rotP));
  assert.equal(solve(rotP, { limit: 5 }).count, res.count);

  // Help card & cell-note control enabled
  const hm = buildHelpModel(P);
  assert.equal(hm.cards['help-card-linesweeper'], true);
  assert.equal(hm.controls['help-ctrl-cellnotes'], true);

  // Print SVG renders square tiles
  const svg = boardSvg(P);
  assert.ok(svg.includes('<rect') && svg.includes('>5<'));

  // Open-dot note-taking: tap cycle, right-click OFF, Auto-X sync + unwind, rotation, save/load
  assert.equal(cycleCellNote(0), CELL_LOOP);
  assert.equal(cycleCellNote(CELL_LOOP), CELL_OFF);
  assert.equal(cycleCellNote(CELL_OFF), 0);
  assert.equal(toggleCellOff(0), CELL_OFF);
  assert.equal(toggleCellOff(CELL_LOOP), CELL_OFF);
  assert.equal(toggleCellOff(CELL_OFF), 0);

  const m = emptyMarks(P);
  const dot = 0; // (0, 0) open corner
  m.cells[dot] = CELL_OFF;
  reconcileAutoX(P, m, true);
  // Both incident edges of (0,0) should now be auto-X'd
  const eR = P.ed[dot * 4 + 1], eD = P.ed[dot * 4 + 2];
  assert.equal(m.edges[eR], 2);
  assert.equal(m.autoE[eR], 1);
  assert.equal(m.edges[eD], 2);
  assert.equal(m.autoE[eD], 1);

  // Rotation round-trip preserves cell notes
  const rm = rotateMarksCW(P, rotP, m);
  assert.equal(rm.cells[0 * 5 + 4], CELL_OFF);
  const um = unrotateMarksCW(P, rotP, rm);
  assert.equal(um.cells[dot], CELL_OFF);

  // Serialize / deserialize round-trip
  const ser = serializeMarks(m);
  assert.ok(ser.includes('"c":'));
  const dm = deserializeMarks(P, JSON.parse(ser), { autoX: true, autoShade: false });
  assert.equal(dm.cells[dot], CELL_OFF);
  assert.equal(dm.edges[eR], 2);

  // Clearing OFF note cleanly unwinds Auto-X
  m.cells[dot] = 0;
  reconcileAutoX(P, m, true);
  assert.equal(m.edges[eR], 0);
  assert.equal(m.edges[eD], 0);

  // Drawing a segment into an OFF-marked dot clears the contradictory OFF note
  m.cells[dot] = CELL_OFF;
  m.edges[eR] = 1;
  reconcileCellNotes(P, m);
  assert.equal(m.cells[dot], 0);
});

test('Linesweeper human rules, live error highlights (zero false positives), and Hint/Check with cell notes', () => {
  // Sample random 5x5 loops and place exact Linesweeper clues on unvisited cells to get unique boards
  const rng = mulberry32(0x55AA1234);
  const found = [];
  const blank5 = compile({ name: 'blank5', rows: 5, cols: 5, clues: [] });
  for (let attempt = 0; attempt < 80 && found.length < 15; attempt++) {
    const loopRes = solve(blank5, { limit: 1, rng });
    if (loopRes.count < 1) continue;
    const solLoop = loopRes.solutions[0];
    const offCells = [];
    for (let i = 0; i < 25; i++) if (solLoop.cell[i] !== 2) offCells.push(i);
    if (offCells.length < 3) continue;
    const linesweeper = offCells.map((u) => {
      const r = (u / 5) | 0, c = u % 5;
      let cnt = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (!dr && !dc) continue;
          const nr = r + dr, nc = c + dc;
          if (nr >= 0 && nr < 5 && nc >= 0 && nc < 5 && solLoop.cell[nr * 5 + nc] === 2) cnt++;
        }
      }
      return { r, c, n: cnt };
    });
    const P = compile({ name: `LS-U-${attempt}`, rows: 5, cols: 5, clues: [], linesweeper });
    const sol = solve(P, { limit: 2 });
    if (sol.count === 1) found.push({ P, sol: sol.solutions[0] });
  }
  assert.ok(found.length >= 10, `expected >=10 unique 5x5 boards, got ${found.length}`);

  for (const { P, sol } of found) {
    // 1. Human-rule soundness: every step of rate() agrees with the unique solution
    const r = rate(P);
    const st = initialState(P);
    for (const step of r.steps) {
      if (!step.sets || !step.sets.length) continue;
      for (const [kind, idx, val] of step.sets) {
        if (kind === 'e') assert.equal(sol.e[idx], val, `${P.name} rule ${step.rule} wrong edge ${idx}`);
        else if (kind === 'c') assert.equal(sol.cell[idx], val, `${P.name} rule ${step.rule} wrong cell ${idx}`);
      }
      // Explain every non-bookkeeping step cleanly
      const exp = explainStep(P, step, st);
      assert.ok(exp.text && exp.text.length > 5 && exp.nudge && exp.nudge.length > 5, `${P.name} ${step.rule} explain`);
      assert.ok(applySets(st, step.sets));
    }

    // 2. Zero false positives on partial solution edges + done state on full solution
    const m = emptyMarks(P);
    const onEdges = [];
    for (let x = 0; x < P.numEdges; x++) if (sol.e[x] === E_ON) onEdges.push(x);
    for (let k = 0; k < onEdges.length; k++) {
      m.edges[onEdges[k]] = 1;
      const states = linesweeperStates(P, m);
      assert.ok(!states.includes('bad'), `${P.name} false-positive bad at step ${k}`);
    }
    // Check dot-note mistake detection against solution
    const Psol = compile({ ...P, solution: sol.e ? undefined : '' });
    void Psol;
    const wrongDot = sol.cell.findIndex((v, i) => !P.isVoid[i] && v === OFF);
    if (wrongDot >= 0) {
      const mBad = emptyMarks(P);
      mBad.cells[wrongDot] = CELL_LOOP;
      // Encode solution string to test checkMarksAgainstSolution
      let hex = '';
      for (let i = 0; i < P.N; i++) {
        if (P.isVoid[i]) { hex += '#'; continue; }
        let mask = 0;
        for (let d = 0; d < 4; d++) {
          const x = P.ed[i * 4 + d];
          if (x >= 0 && sol.e[x] === E_ON) mask |= (1 << d);
        }
        hex += mask.toString(16);
      }
      const chk = checkMarksAgainstSolution(P, mBad, hex);
      assert.equal(chk.total, 1);
      assert.ok(chk.wrongClues.includes(wrongDot));
      const h = computeHint(compile({ ...P, solution: hex }), mBad);
      assert.equal(h.kind, 'wrong');
    }
  }
});

test('generatePuzzle linesweeper produces unique, sound, hint-solvable puzzles with explanations', () => {
  const P = generatePuzzle({ rows: 8, cols: 8, style: 'linesweeper', seed: 101, maxAttempts: 120 });
  assert.ok(P, 'expected generated Linesweeper puzzle');
  assert.equal(solve(P, { limit: 2 }).count, 1);
  const r = rate(P);
  assert.ok(r.solved, 'expected hint-solvable puzzle');
  assert.ok(P.linesweeper.length >= 4);
});
