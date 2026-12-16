import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, isSolved, toCsv, parseCsv, symmetryKey,
  initialState, E_ON, E_OFF, E_UNKNOWN,
} from '../js/logic.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { rate, nextStep } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { nagareruStates, autoXNagareru, nagareruDrawnDirs } from '../js/variants/nagareru.js';
import { loopOrder } from '../js/lineends.js';
import { referenceCount } from './reference_solver.mjs';

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const DIRS = ['U', 'R', 'D', 'L'];

test('Nagareru exact solver matches brute-force referenceCount on 120 random 4x4 and 5x5 boards', () => {
  const rng = makeRng(20261215);
  let checked = 0, withUnique = 0, withMulti = 0, withZero = 0;
  for (let trial = 0; trial < 120; trial++) {
    const rows = trial < 80 ? 4 : 5;
    const cols = trial < 80 ? 4 : 5;
    const N = rows * cols;
    const used = new Set();
    const nagareru = [];
    // Include boards with 0, 1, or 2 route arrows and 1..4 black wind blocks
    const nWinds = 1 + ((rng() * (rows === 4 ? 3 : 4)) | 0);
    const nArrows = trial % 10 === 0 ? 0 : 1 + ((rng() * 2) | 0);
    for (let i = 0; i < nWinds; i++) {
      const idx = (rng() * N) | 0;
      if (used.has(idx)) continue;
      used.add(idx);
      nagareru.push({ r: (idx / cols) | 0, c: idx % cols, t: 'B', dir: DIRS[(rng() * 4) | 0] });
    }
    for (let i = 0; i < nArrows; i++) {
      const idx = (rng() * N) | 0;
      if (used.has(idx)) continue;
      used.add(idx);
      nagareru.push({ r: (idx / cols) | 0, c: idx % cols, t: 'A', dir: DIRS[(rng() * 4) | 0] });
    }
    const raw = { name: `NG-REF-${trial}`, rows, cols, clues: [], nagareru };
    const P = compile(raw);
    const ref = referenceCount(raw);
    const { solutions } = solve(P, { limit: Math.max(ref + 5, 20), maxNodes: 200000 });
    assert.equal(solutions.length, ref, `mismatch on trial ${trial} (${rows}x${cols}): ${JSON.stringify(nagareru)}`);
    for (const sol of solutions) {
      assert.equal(isSolved(P, sol.e), true, `solution failed isSolved on trial ${trial}`);
    }
    checked++;
    if (ref === 0) withZero++;
    else if (ref === 1) withUnique++;
    else withMulti++;
  }
  assert.equal(checked, 120);
  assert.ok(withZero > 0 && withUnique > 0 && withMulti > 0, `expected 0/1/2+ mix, got ${withZero}/${withUnique}/${withMulti}`);
});

test('Nagareru CSV round-trip, rotation, symmetryKey, live highlights, and Auto-X invariants', () => {
  // Simple valid 4x4 Nagareru puzzle: CW perimeter loop around a wind block at (1,1) blowing R
  // (1,1) B->R blows onto (1,2) and (1,3). CW loop: (0,0)->(0,3)->(3,3)->(3,0)->(0,0).
  // At (1,3): entering D, exiting D -> wait, wind R hits (1,3) crosswind! Entering D into R wind must turn R (blocked by edge!) -> invalid!
  // Let's blow wind DOWN from (1,1) onto (2,1) and (3,1); and route arrow at (0,1) -> R:
  // Perimeter loop: (0,0)->(0,3)->(3,3)->(3,0)->(0,0). At (3,1) traveling L across D wind -> invalid!
  // Instead, route arrow (0,1) -> L (CCW loop!): (0,0)->(3,0)->(3,3)->(0,3)->(0,0).
  // Wind block (1,1) -> D blows onto (2,1) and (3,1). At (3,1), loop moves R across D wind -> must turn D (off board!) -> invalid.
  // Wind block (1,1) -> U blows onto (0,1) — wait, (0,1) is L arrow!
  // Let's put wind block (1,2) -> R blowing onto (1,3): CW loop goes D at (1,3) -> invalid;
  // CCW loop goes U at (1,3) -> invalid! Wait: on border (1,3), wind R can ONLY be entered from (1,2) (which is the block itself!).
  // So a wind block blowing R at (1,2) makes (1,3) a DEAD cell! That's a classic Nagareru pattern!
  // Then CW loop: (0,0)->(0,2)->(0,3) can't go down to (1,3) -> so (0,0)->(0,1)->(0,2)->(1,2 blocked!)...
  // Let's build a clean 4x4 with block at (2,1)->U (blows on (1,1) and (0,1)) and arrow at (1,0)->D (CCW loop):
  // Loop: (0,0)->(3,0)->(3,3)->(0,3)->(0,2)->(1,2)->(1,1)->(0,1)->(0,0) — at (1,1) enters L (crosswind U) turns U to (0,1) (with U) turns L to (0,0)! VALID!
  const raw = {
    name: 'NG-UNIT-1',
    rows: 4,
    cols: 4,
    clues: [],
    nagareru: [
      { r: 1, c: 0, t: 'A', dir: 'D' },
      { r: 2, c: 1, t: 'B', dir: 'U' },
      { r: 3, c: 2, t: 'A', dir: 'R' },
    ],
  };
  const P = compile(raw);
  const ref = referenceCount(raw);
  const { solutions } = solve(P, { limit: 10 });
  assert.equal(solutions.length, ref);
  assert.ok(ref >= 1, 'sample puzzle should have >= 1 solution');

  // CSV round-trip
  const csv = toCsv([raw]);
  const parsed = parseCsv(csv);
  assert.equal(parsed.length, 1);
  assert.deepEqual(parsed[0].nagareru, raw.nagareru.map(({ r, c, t, dir }) => ({ r, c, t, dir })));

  // Rotation preserves solution count and symmetryKey
  const rot = rotatePuzzleCW(raw);
  assert.equal(symmetryKey(raw), symmetryKey(rot));
  assert.equal(solve(compile(rot), { limit: 10 }).solutions.length, ref);

  // Zero false positives on nagareruStates along the true solution
  const sol = solutions[0];
  const marks = { edges: new Uint8Array(P.numEdges) };
  for (let x = 0; x < P.numEdges; x++) {
    if (sol.e[x] === E_ON) {
      marks.edges[x] = 1;
      const st = nagareruStates(P, marks);
      assert.equal(st.includes('bad'), false, `false positive bad highlight at edge ${x}`);
    }
  }
  const finalSt = nagareruStates(P, marks);
  assert.equal(finalSt[0], 'done', 'route arrow should dim to done once both straight edges are drawn');

  // Auto-X never crosses out a true solution edge
  const autoMarks = new Uint8Array(P.numEdges);
  for (let x = 0; x < P.numEdges; x++) if (sol.e[x] === E_ON) autoMarks[x] = 1;
  const xAdded = [];
  autoXNagareru(P, autoMarks, (x) => { xAdded.push(x); });
  for (const x of xAdded) {
    assert.notEqual(sol.e[x], E_ON, `autoXNagareru crossed out true solution edge ${x}`);
  }
});

test('Nagareru human rules & explanations are sound on unique 5x5 boards', () => {
  const rng = makeRng(998877);
  let solvedUnique = 0;
  for (let trial = 0; trial < 3000 && solvedUnique < 20; trial++) {
    const rows = 5, cols = 5, N = 25;
    const used = new Set();
    const nagareru = [];
    const nWinds = 3 + ((rng() * 3) | 0);
    for (let i = 0; i < nWinds; i++) {
      const idx = (rng() * N) | 0;
      if (used.has(idx)) continue;
      used.add(idx);
      nagareru.push({ r: (idx / cols) | 0, c: idx % cols, t: 'B', dir: DIRS[(rng() * 4) | 0] });
    }
    const nArrows = 1 + ((rng() * 2) | 0);
    for (let i = 0; i < nArrows; i++) {
      const idx = (rng() * N) | 0;
      if (used.has(idx)) continue;
      used.add(idx);
      nagareru.push({ r: (idx / cols) | 0, c: idx % cols, t: 'A', dir: DIRS[(rng() * 4) | 0] });
    }
    const raw = { name: `NG-R-${trial}`, rows, cols, clues: [], nagareru };
    const P = compile(raw);
    const { solutions } = solve(P, { limit: 2, maxNodes: 50000 });
    if (solutions.length !== 1) continue;
    const sol = solutions[0];
    const r = rate(P);
    assert.equal(r.solved, true, `rate() failed on unique puzzle ${trial}`);
    // Replay step-by-step and verify every single human step matches the unique solution and explains cleanly!
    const st = initialState(P);
    for (let guard = 0; guard < 200; guard++) {
      const step = nextStep(P, st);
      if (!step) break;
      for (const [kind, id, val] of step.sets) {
        if (kind === 'e') {
          assert.equal(sol.e[id], val, `unsound step ${step.rule} on trial ${trial}`);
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
  assert.ok(solvedUnique >= 10, `expected >= 10 unique 5x5 boards, got ${solvedUnique}`);
});

test('nagareruStates highlights only the actually violated wind block at 2-wind intersections', () => {
  // 5x4 board: wind block 0 at (4,0) blows UP onto (3,0),(2,0),(1,0),(0,0);
  // wind block 1 at (2,2) blows LEFT onto (2,1),(2,0).
  const P = compile({
    name: 'NG-2WIND',
    rows: 5,
    cols: 4,
    clues: [],
    nagareru: [
      { r: 4, c: 0, t: 'B', dir: 'U' },
      { r: 2, c: 2, t: 'B', dir: 'L' },
    ],
  });
  // Going straight vertically through (2,0) via (3,0)-(2,0)-(1,0) obeys (4,0) UP wind, violates ONLY (2,2) LEFT wind!
  const edges = new Uint8Array(P.numEdges);
  edges[P.ed[(2 * 4 + 0) * 4 + 0]] = 1; // (1,0)-(2,0)
  edges[P.ed[(2 * 4 + 0) * 4 + 2]] = 1; // (2,0)-(3,0)
  const st = nagareruStates(P, { edges });
  assert.equal(st[0], '', 'upward wind block (4,0) should NOT be flagged bad');
  assert.equal(st[1], 'bad', 'leftward wind block (2,2) SHOULD be flagged bad');

  // Opposing winds meeting at (2,1): entering from (1,1)-(2,1) violates them jointly -> both flagged bad
  const P2 = compile({
    name: 'NG-OPP',
    rows: 4,
    cols: 4,
    clues: [],
    nagareru: [
      { r: 2, c: 0, t: 'B', dir: 'R' },
      { r: 2, c: 2, t: 'B', dir: 'L' },
    ],
  });
  const e2 = new Uint8Array(P2.numEdges);
  e2[P2.ed[(2 * 4 + 1) * 4 + 0]] = 1; // (1,1)-(2,1)
  const st2 = nagareruStates(P2, { edges: e2 });
  assert.equal(st2[0], 'bad');
  assert.equal(st2[1], 'bad');
});

test('loopOrder orients Nagareru win wave along the wind and route-arrow flow direction', () => {
  // 4x4 perimeter loop: route arrow at (0,1) pointing L forces CCW: (0,1) -> (0,0) -> (1,0) ...
  // whereas route arrow at (0,1) pointing R forces CW: (0,1) -> (0,2) -> (0,3) ...
  for (const dir of ['L', 'R']) {
    const P = compile({
      name: `NG-WAVE-${dir}`,
      rows: 4,
      cols: 4,
      clues: [],
      nagareru: [{ r: 0, c: 1, t: 'A', dir }],
    });
    const edges = new Uint8Array(P.numEdges);
    const ring = [0, 1, 2, 3, 7, 11, 15, 14, 13, 12, 8, 4];
    for (let k = 0; k < ring.length; k++) {
      const a = ring[k], b = ring[(k + 1) % ring.length];
      for (let d = 0; d < 4; d++) if (P.nb[a * 4 + d] === b) edges[P.ed[a * 4 + d]] = 1;
    }
    const ord = loopOrder(P, edges, 1); // start at (0,1)
    assert.equal(ord.length, ring.length);
    assert.equal(ord[0], 1);
    assert.equal(ord[1], dir === 'R' ? 2 : 0, `expected wave to move ${dir} from (0,1)`);
  }
});

test('nagareruDrawnDirs orients route-arrow strands and 1-way drawn wind bends without peeking at X marks', () => {
  // 4x4 board: route arrow (0,1) -> R, black wind block (2,0) -> R (blows onto (2,1),(2,2),(2,3))
  const P = compile({
    name: 'NG-FLOW-UI',
    rows: 4,
    cols: 4,
    clues: [],
    nagareru: [
      { r: 0, c: 1, t: 'A', dir: 'R' },
      { r: 2, c: 0, t: 'B', dir: 'R' },
    ],
  });
  const edges = new Uint8Array(P.numEdges);
  // 1. Strand connected to route arrow (0,1)->R: (0,0)-(0,1)-(0,2)-(1,2)
  const e01 = P.ed[0 * 4 + 1]; // (0,0)-(0,1) horizontal, A=0 -> B=1 (bit 1 = R)
  const e12 = P.ed[1 * 4 + 1]; // (0,1)-(0,2) horizontal, A=1 -> B=2 (bit 1 = R)
  const e26 = P.ed[2 * 4 + 2]; // (0,2)-(1,2) vertical, A=2 -> B=6 (bit 1 = D)
  edges[e01] = 1; edges[e12] = 1; edges[e26] = 1;
  // 2. Disconnected 2-edge bend into wind R at (2,1): (1,1)-(2,1)-(2,2) -> MUST flow D then R!
  const e59 = P.ed[5 * 4 + 2];  // (1,1)-(2,1) vertical, bit 1 = D
  const e910 = P.ed[9 * 4 + 1]; // (2,1)-(2,2) horizontal, bit 1 = R
  edges[e59] = 1; edges[e910] = 1;
  // 3. Disconnected un-oriented segment far from arrows/wind: (3,0)-(3,1)
  const eUnk = P.ed[12 * 4 + 1];
  edges[eUnk] = 1;
  // Add an X mark that should be completely ignored by nagareruDrawnDirs
  edges[P.ed[12 * 4 + 0]] = 2;

  const dirs = nagareruDrawnDirs(P, edges);
  assert.equal(dirs[e01], 1);
  assert.equal(dirs[e12], 1);
  assert.equal(dirs[e26], 1);
  assert.equal(dirs[e59], 1);
  assert.equal(dirs[e910], 1);
  assert.equal(dirs[eUnk], 0, 'unconstrained strand far from arrows/wind must stay unoriented');
});

test('nagareruStates propagates route-arrow flow first so the actually violated downstream wind block turns red', () => {
  // Mirrors NAGARERU-8X8-23: F3 (2,5) blows UP onto F1, G4 (3,6) blows UP onto G2/G1, G7 (6,6) points R.
  // Strand F7->G7->H7->...->H2->G2->G1->F1 obeys G4 at G2 & G1, and violates F3 at F1!
  const P = compile({
    name: 'NG-ORDER-BAD',
    rows: 8,
    cols: 8,
    clues: [],
    nagareru: [
      { r: 2, c: 5, t: 'B', dir: 'U' }, // idx 0: F3
      { r: 3, c: 6, t: 'B', dir: 'U' }, // idx 1: G4
      { r: 6, c: 6, t: 'A', dir: 'R' }, // idx 2: G7
    ],
  });
  const edges = new Uint8Array(P.numEdges);
  const add = (r1, c1, r2, c2) => {
    const a = r1 * 8 + c1, b = r2 * 8 + c2;
    for (let d = 0; d < 4; d++) if (P.nb[a * 4 + d] === b) edges[P.ed[a * 4 + d]] = 1;
  };
  add(6, 5, 6, 6); add(6, 6, 6, 7); add(6, 7, 5, 7); add(5, 7, 4, 7);
  add(4, 7, 3, 7); add(3, 7, 2, 7); add(2, 7, 1, 7); add(1, 7, 1, 6);
  add(1, 6, 0, 6); add(0, 6, 0, 5);
  const st = nagareruStates(P, { edges });
  assert.equal(st[0], 'bad', 'F3 (violated at F1) should be flagged bad');
  assert.equal(st[1], '', 'G4 (obeyed at G2 and G1) should NOT be flagged bad');
  assert.equal(st[2], 'done', 'G7 route arrow should be done');
});
