import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, isSolved, toCsv, parseCsv, symmetryKey,
  initialState, E_ON, E_OFF,
} from '../js/logic.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { rate, nextStep } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { slalomStates, autoXSlalom } from '../js/variants/slalom.js';
import { referenceCount } from './reference_solver.mjs';

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Build a small valid random Slalom board (4x4 or 5x5) with origin, blocks, 2-4 gates, and partial/full numbering. */
function randomSlalomBoard(rows, cols, rng, idx) {
  const N = rows * cols;
  const occ = new Uint8Array(N); // 1=block, 2=gate, 3=origin
  const slalom = [];
  const blocks = [];

  // Place 2-4 black blocks
  const nBlk = 2 + ((rng() * (rows === 4 ? 2 : 3)) | 0);
  for (let k = 0; k < nBlk * 3 && blocks.length < nBlk; k++) {
    const r = (rng() * rows) | 0, c = (rng() * cols) | 0;
    const u = r * cols + c;
    if (occ[u]) continue;
    occ[u] = 1;
    const blk = { r, c, t: 'B', dir: '', n: 0 };
    blocks.push(blk);
    slalom.push(blk);
  }

  // Place 2-3 non-overlapping gates anchored at black blocks or borders (len 1-2)
  const gates = [];
  for (let tries = 0; tries < 40 && gates.length < (rows === 4 ? 2 : 3); tries++) {
    const orient = rng() < 0.5 ? 'H' : 'V';
    const len = 1 + ((rng() * 2) | 0);
    // Horizontal gate needs rows 1..rows-2 so crossing vertically is on-board; vertical gate needs cols 1..cols-2
    const r = orient === 'H' ? 1 + ((rng() * (rows - 2)) | 0) : ((rng() * (rows - len + 1)) | 0);
    const c = orient === 'V' ? 1 + ((rng() * (cols - 2)) | 0) : ((rng() * (cols - len + 1)) | 0);
    let ok = true;
    const cells = [];
    for (let s = 0; s < len; s++) {
      const rr = r + (orient === 'V' ? s : 0), cc = c + (orient === 'H' ? s : 0);
      const u = rr * cols + cc;
      if (occ[u]) { ok = false; break; }
      cells.push(u);
    }
    if (!ok) continue;
    // Check ends are bounded by border or block (optional in math, standard in Slalom)
    const beforeR = r - (orient === 'V' ? 1 : 0), beforeC = c - (orient === 'H' ? 1 : 0);
    const afterR = r + (orient === 'V' ? len : 0), afterC = c + (orient === 'H' ? len : 0);
    const beforeBlock = beforeR >= 0 && beforeC >= 0 ? blocks.find((b) => b.r === beforeR && b.c === beforeC && !b.dir) : null;
    const afterBlock = afterR < rows && afterC < cols ? blocks.find((b) => b.r === afterR && b.c === afterC && !b.dir) : null;
    const beforeBound = beforeR < 0 || beforeC < 0 || occ[beforeR * cols + beforeC] === 1;
    const afterBound = afterR >= rows || afterC >= cols || occ[afterR * cols + afterC] === 1;
    if (!beforeBound || !afterBound) continue;
    for (const u of cells) occ[u] = 2;
    const g = { r, c, t: orient, len, beforeBlock, afterBlock };
    gates.push(g);
    slalom.push({ r, c, t: orient, len });
  }
  if (!gates.length) return null;

  // Assign random subset of unique order numbers 1..G to adjacent unlabeled blocks
  const orders = gates.map((_, i) => i + 1);
  for (let i = orders.length - 1; i > 0; i--) {
    const j = (rng() * (i + 1)) | 0;
    [orders[i], orders[j]] = [orders[j], orders[i]];
  }
  for (let gi = 0; gi < gates.length; gi++) {
    if (rng() < 0.35) continue;
    const g = gates[gi];
    if (g.beforeBlock && !g.beforeBlock.dir) {
      g.beforeBlock.dir = g.t === 'H' ? 'R' : 'D';
      g.beforeBlock.n = orders[gi];
    } else if (g.afterBlock && !g.afterBlock.dir) {
      g.afterBlock.dir = g.t === 'H' ? 'L' : 'U';
      g.afterBlock.n = orders[gi];
    }
  }

  // Place origin O on an unoccupied cell
  const open = [];
  for (let u = 0; u < N; u++) if (!occ[u]) open.push(u);
  if (!open.length) return null;
  const oCell = open[(rng() * open.length) | 0];
  slalom.push({ r: (oCell / cols) | 0, c: oCell % cols, t: 'O' });

  return { name: `SLM-REF-${idx}`, rows, cols, clues: [], slalom };
}

test('Slalom exact solver matches brute-force referenceCount on 110 random 4x4 and 5x5 boards', () => {
  const rng = makeRng(20261216);
  let checked = 0, withZero = 0, withUnique = 0, withMulti = 0;
  for (let trial = 0; trial < 500 && checked < 110; trial++) {
    const rows = checked < 65 ? 4 : 5;
    const cols = checked < 65 ? 4 : 5;
    const raw = randomSlalomBoard(rows, cols, rng, checked);
    if (!raw) continue;
    const P = compile(raw);
    const ref = referenceCount(raw);
    const { solutions } = solve(P, { limit: Math.max(ref + 5, 25), maxNodes: 200000 });
    assert.equal(solutions.length, ref, `mismatch on Slalom #${checked} (${rows}x${cols}): ${JSON.stringify(raw.slalom)}`);
    for (const sol of solutions) {
      assert.equal(isSolved(P, sol.e), true, `solution failed isSolved on #${checked}`);
    }
    checked++;
    if (ref === 0) withZero++;
    else if (ref === 1) withUnique++;
    else withMulti++;
  }
  assert.equal(checked, 110);
  assert.ok(withZero > 0 && withUnique > 0 && withMulti > 0, `expected 0/1/2+ mix, got ${withZero}/${withUnique}/${withMulti}`);
});

test('Slalom CSV round-trip, rotation, symmetryKey, live highlights, and Auto-X invariants', () => {
  // Clean 5x5 Slalom puzzle:
  // Blocks at (1,1) [R:1], (1,4) [plain], (3,1) [R:2], (3,4) [plain]
  // Horizontal gates: (1,2..3) len=2 (gate 1), (3,2..3) len=2 (gate 2)
  // Origin at (0,0)
  const raw = {
    name: 'SLM-UNIT-1',
    rows: 5,
    cols: 5,
    clues: [],
    slalom: [
      { r: 0, c: 0, t: 'O' },
      { r: 1, c: 1, t: 'B', dir: 'R', n: 1 },
      { r: 1, c: 4, t: 'B', dir: '', n: 0 },
      { r: 1, c: 2, t: 'H', len: 2 },
      { r: 3, c: 1, t: 'B', dir: 'R', n: 2 },
      { r: 3, c: 4, t: 'B', dir: '', n: 0 },
      { r: 3, c: 2, t: 'H', len: 2 },
    ],
  };
  const rawCopy = raw.slalom.map((s) => ({ ...s }));
  const P = compile(raw);
  const ref = referenceCount(raw);
  const { solutions } = solve(P, { limit: 20 });
  assert.equal(solutions.length, ref);
  assert.ok(ref >= 1);

  // CSV round-trip
  const csv = toCsv([raw]);
  const parsed = parseCsv(csv);
  assert.equal(parsed.length, 1);
  assert.deepEqual(parsed[0].slalom, rawCopy);

  // Rotation preserves solution count and symmetryKey
  const rot = rotatePuzzleCW(raw);
  assert.equal(symmetryKey(raw), symmetryKey(rot));
  assert.equal(solve(compile(rot), { limit: 20 }).solutions.length, ref);

  // Zero false positives on live error highlights along a true solution
  const sol = solutions[0];
  const marks = { edges: new Uint8Array(P.numEdges) };
  for (let x = 0; x < P.numEdges; x++) {
    if (sol.e[x] === E_ON) {
      marks.edges[x] = 1;
      assert.equal(slalomStates(P, marks).includes('bad'), false, `false positive bad highlight at edge ${x}`);
    }
  }
  const doneSt = slalomStates(P, marks);
  assert.equal(doneSt[P.slalomOrigin.stateIdx], 'done');
  assert.equal(doneSt[P.slalomGates[0].stateIdx], 'done');

  // Auto-X never crosses out a true solution edge
  const autoMarks = new Uint8Array(P.numEdges);
  for (let x = 0; x < P.numEdges; x++) if (sol.e[x] === E_ON) autoMarks[x] = 1;
  autoXSlalom(P, autoMarks, (x) => {
    assert.notEqual(sol.e[x], E_ON, `autoXSlalom crossed out true solution edge ${x}`);
  });
});

test('Slalom human rules & explanations are sound on unique 5x5 boards', () => {
  const rng = makeRng(334455);
  let solvedUnique = 0;
  for (let trial = 0; trial < 8000 && solvedUnique < 12; trial++) {
    const raw = randomSlalomBoard(4, 5, rng, trial);
    if (!raw) continue;
    const P = compile(raw);
    const { solutions } = solve(P, { limit: 2, maxNodes: 50000 });
    if (solutions.length !== 1) continue;
    const sol = solutions[0];
    const r = rate(P);
    assert.equal(r.solved, true, `rate() failed on unique Slalom #${trial}`);

    const st = initialState(P);
    for (let guard = 0; guard < 200; guard++) {
      const step = nextStep(P, st);
      if (!step) break;
      for (const [kind, id, val] of step.sets) {
        if (kind === 'e') {
          assert.equal(sol.e[id], val, `unsound step ${step.rule} on Slalom #${trial}`);
        }
      }
      const exp = explainStep(P, step, st);
      assert.ok(exp && typeof exp.text === 'string' && exp.text.length > 10, `missing explanation for ${step.rule}`);
      assert.ok(typeof exp.nudge === 'string' && exp.nudge.length > 5, `missing nudge for ${step.rule}`);
      for (const [kind, id, val] of step.sets) {
        if (kind === 'e') st.e[id] = val;
        else if (kind === 'c') st.cell[id] = val;
      }
      if (isSolved(P, st.e)) break;
    }
    assert.equal(isSolved(P, st.e), true);
    solvedUnique++;
  }
  assert.ok(solvedUnique >= 10, `expected >= 10 unique 5x5 Slalom boards, got ${solvedUnique}`);
});
