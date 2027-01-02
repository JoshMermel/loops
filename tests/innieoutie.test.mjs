import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, parseCsv, toCsv, symmetryKey, puzzleHash,
  initialState, E_ON, E_OFF, FACE_IN, FACE_OUT,
} from '../js/logic.js';
import { innieOutieStates } from '../js/variants/innieoutie.js';
import { autoXForced } from '../js/marks.js';
import { INNIEOUTIE_RULES, findIioQuadComplete } from '../js/variants/innieoutie_rules.js';
import { bestImagine } from '../js/imagine.js';
import { explainStep } from '../js/explain.js';
import { generatePuzzle } from '../js/generator.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { boardSvg } from '../js/print.js';
import { referenceCount } from './reference_solver.mjs';

const makeRng = (seed) => {
  let s = seed >>> 0;
  return () => { s = (Math.imul(1664525, s) + 1013904223) >>> 0; return s / 4294967296; };
};

const emptyMarks = (P) => ({
  edges: new Uint8Array(P.numEdges),
  autoE: new Uint8Array(P.numEdges),
  faces: new Uint8Array((P.rows - 1) * (P.cols - 1)),
  autoF: new Uint8Array((P.rows - 1) * (P.cols - 1)),
});

test('Innie & Outie exact solver matches brute-force referenceCount on 120 random 4x4 and 5x5 boards', () => {
  const rng = makeRng(20261230);
  let zeroCount = 0, uniqueCount = 0, multiCount = 0;
  for (let i = 0; i < 120; i++) {
    const rows = i < 70 ? 4 : 5;
    const cols = i < 70 ? 4 : 5;
    const innieoutie = [];
    const nClues = 2 + Math.floor(rng() * (rows === 4 ? 5 : 6));
    const used = new Set();
    for (let k = 0; k < nClues; k++) {
      const r = Math.floor(rng() * rows);
      const c = Math.floor(rng() * cols);
      const cell = r * cols + c;
      if (used.has(cell)) continue;
      used.add(cell);
      const onBorder = r === 0 || r === rows - 1 || c === 0 || c === cols - 1;
      const t = (onBorder && rng() < 0.9) ? 'O' : (rng() < 0.55 ? 'O' : 'I');
      innieoutie.push({ r, c, t });
    }
    const raw = { name: `iio_ref_${i}`, rows, cols, clues: [], innieoutie };
    const P = compile(raw);
    const ref = referenceCount(raw);
    const sol = solve(P, { limit: 10000 });
    assert.equal(sol.exceeded, false, `solver should not exceed on tiny board #${i}`);
    assert.equal(sol.count, ref, `exact count mismatch on board #${i} (${JSON.stringify(innieoutie)}): got ${sol.count}, ref ${ref}`);
    if (ref === 0) zeroCount++;
    else if (ref === 1) uniqueCount++;
    else multiCount++;
  }
  assert.ok(zeroCount > 0 && uniqueCount > 0 && multiCount > 0, `expected mix of 0/1/multi boards, got ${zeroCount}/${uniqueCount}/${multiCount}`);
});

test('Innie & Outie CSV round-trip, dihedral symmetryKey invariance, 90° CW rotation, live states, Auto-X, and print SVG', () => {
  const raw = {
    name: 'iio_roundtrip',
    rows: 5,
    cols: 5,
    clues: [],
    innieoutie: [
      { r: 0, c: 0, t: 'O' },
      { r: 0, c: 3, t: 'O' },
      { r: 1, c: 2, t: 'I' },
      { r: 2, c: 1, t: 'I' },
      { r: 4, c: 4, t: 'O' },
    ],
  };
  const csv = toCsv([raw]);
  assert.ok(csv.includes('0:0:IOO') && csv.includes('1:2:IOI'), 'CSV must serialize IOI/IOO tokens');
  const parsed = parseCsv(csv)[0];
  assert.deepEqual(parsed.innieoutie, raw.innieoutie);

  const P = compile(raw);
  const rot = rotatePuzzleCW(P);
  assert.equal(symmetryKey(P), symmetryKey(compile(rot)), 'symmetryKey must be rotation invariant');
  assert.ok(puzzleHash(P).length > 0);

  // Live states: zero false positives on empty board; straight-through -> bad; dead axis -> bad
  const m = emptyMarks(P);
  assert.deepEqual(innieOutieStates(P, m), ['', '', '', '', '']);
  // Draw both horizontal edges at (0, 3) Outie -> straight -> bad
  const v03 = 3;
  const eW = P.ed[v03 * 4 + 3], eE = P.ed[v03 * 4 + 1];
  m.edges[eW] = 1; m.edges[eE] = 1;
  assert.equal(innieOutieStates(P, m)[1], 'bad', 'straight-through Outie must flag bad');

  // Satisfied corner Outie stays bright (never dims to 'done')
  const mSat = emptyMarks(P);
  mSat.edges[P.ed[0 * 4 + 1]] = 1; // E
  mSat.edges[P.ed[0 * 4 + 2]] = 1; // S
  mSat.faces[0] = 1; // Inside
  assert.equal(innieOutieStates(P, mSat)[0], '', 'satisfied Innie & Outie badge must stay bright');

  // Auto-X: drawing one edge at (1, 2) Innie crosses out the opposite edge on the same axis
  const m2 = emptyMarks(P);
  const v12 = 1 * 5 + 2;
  m2.edges[P.ed[v12 * 4 + 0]] = 1; // N drawn
  const ax = autoXForced(P, m2);
  assert.equal(ax[P.ed[v12 * 4 + 2]], 1, 'Auto-X must cross out opposite S edge on Innie');
  assert.equal(ax[P.ed[v12 * 4 + 1]], 0, 'Auto-X must not cross perpendicular E edge');

  // Print SVG renders cleanly
  const svg = boardSvg(P);
  assert.ok(svg.includes('class="io-print"'), 'print SVG should include Innie & Outie badges');
});

test('all 8 INNIEOUTIE_RULES are 100% sound on 150 random multi-solution boards + partial states and explain cleanly', () => {
  const rng = makeRng(20261231);
  const firedCounts = Object.fromEntries(INNIEOUTIE_RULES.map((r) => [r.id, 0]));

  function faceSides(P, e) {
    const fr = P.rows - 1, fc = P.cols - 1;
    const s = new Uint8Array(fr * fc);
    for (let r = 0; r < fr; r++) {
      let inside = 0;
      for (let c = 0; c < fc; c++) {
        const x = P.ed[(r * P.cols + c) * 4 + 2];
        if (x >= 0 && e[x] === E_ON) inside ^= 1;
        s[r * fc + c] = inside ? FACE_IN : FACE_OUT;
      }
    }
    return s;
  }

  let checkedBoards = 0;
  for (let b = 0; b < 300 && checkedBoards < 150; b++) {
    const rows = b < 100 ? 4 : 5;
    const cols = b < 100 ? 4 : 5;
    const innieoutie = [];
    const used = new Set();
    const nClues = 2 + Math.floor(rng() * (rows === 4 ? 5 : 7));
    for (let k = 0; k < nClues; k++) {
      const r = Math.floor(rng() * rows);
      const c = Math.floor(rng() * cols);
      const cell = r * cols + c;
      if (used.has(cell)) continue;
      used.add(cell);
      const onBorder = r === 0 || r === rows - 1 || c === 0 || c === cols - 1;
      const t = onBorder ? 'O' : (rng() < 0.55 ? 'O' : 'I');
      innieoutie.push({ r, c, t });
    }
    const P = compile({ name: `iio_fuzz_${b}`, rows, cols, clues: [], innieoutie });
    const sol = solve(P, { limit: 200 });
    if (sol.count === 0 || sol.exceeded) continue;
    checkedBoards++;

    const solFaces = sol.solutions.map((s) => faceSides(P, s.e));
    const st = initialState(P);
    st.face = new Uint8Array((rows - 1) * (cols - 1));

    // Seed 0..3 random valid partial marks shared by at least 1 solution (pick a reference solution and reveal a few marks, then filter solutions matching those marks!)
    const refIdx = Math.floor(rng() * sol.solutions.length);
    const refE = sol.solutions[refIdx].e;
    const refF = solFaces[refIdx];
    const nReveal = Math.floor(rng() * 5);
    for (let rv = 0; rv < nReveal; rv++) {
      if (rng() < 0.5) {
        const x = Math.floor(rng() * P.numEdges);
        if (P.edgeA[x] >= 0) st.e[x] = refE[x];
      } else {
        const f = Math.floor(rng() * refF.length);
        st.face[f] = refF[f];
      }
    }

    // Filter to all solutions consistent with partial state `st`
    const matching = [];
    for (let si = 0; si < sol.solutions.length; si++) {
      const se = sol.solutions[si].e;
      const sf = solFaces[si];
      let ok = true;
      for (let x = 0; x < P.numEdges && ok; x++) {
        if (st.e[x] !== 0 && st.e[x] !== se[x]) ok = false;
      }
      for (let f = 0; f < sf.length && ok; f++) {
        if (st.face[f] !== 0 && st.face[f] !== sf[f]) ok = false;
      }
      if (ok) matching.push({ e: se, f: sf });
    }
    assert.ok(matching.length >= 1);

    // Every single deduction from every rule in INNIEOUTIE_RULES must hold in ALL `matching` solutions!
    for (const rule of INNIEOUTIE_RULES) {
      const hits = rule.find(P, st);
      for (const hit of hits) {
        firedCounts[rule.id]++;
        for (const [kind, idx, val] of hit.sets) {
          for (const ms of matching) {
            if (kind === 'e') {
              assert.equal(ms.e[idx], val, `UNSOUND ${rule.id} edge ${idx}=${val} on board ${b} (${JSON.stringify(innieoutie)})`);
            } else if (kind === 'f') {
              assert.equal(ms.f[idx], val, `UNSOUND ${rule.id} face ${idx}=${val} on board ${b} (${JSON.stringify(innieoutie)})`);
            }
          }
        }
        const exp = explainStep(P, { rule: rule.id, sets: hit.sets, info: hit.info }, st);
        assert.ok(exp && exp.text && exp.text.length > 10, `explainer missing for ${rule.id}`);
        assert.ok(!exp.text.toLowerCase().includes('obvious'), `forbidden word in ${rule.id}: ${exp.text}`);
      }
    }
  }

  assert.equal(checkedBoards, 150, 'should fuzz 150 valid multi-solution boards');
  for (const r of INNIEOUTIE_RULES) {
    assert.ok(firedCounts[r.id] > 0, `expected rule ${r.id} to fire during 150-board fuzz (got ${JSON.stringify(firedCounts)})`);
  }
});

test('generatePuzzle innieoutie produces unique, rated puzzles with both Innie and Outie clues', () => {
  const p = generatePuzzle({ rows: 6, cols: 6, style: 'innieoutie', targetTier: 'Beginner', maxAttempts: 200, seed: 4242 });
  assert.ok(p && p.innieoutie && p.innieoutie.length >= 5, 'should generate a valid 6x6 Innie & Outie puzzle');
  assert.ok(p.innieoutie.some((c) => c.t === 'I') && p.innieoutie.some((c) => c.t === 'O'), 'must include both Innie and Outie');
  const sol = solve(compile(p), { limit: 2 });
  assert.equal(sol.count, 1, 'generated puzzle must have exact unique solution');
});

test('iioQuadComplete reads Auto-Shade (getAutoFaceView) and emits both forced squares and touching badge edges', () => {
  // 5x5 board with Cape ('O') at (2,2); border edge (0,2)-(1,2)? Draw top border (0,2)-(0,3) ON so (0,2) is Inside,
  // and X on (1,2)-(1,3) so (1,2) is also Inside via Auto-Shade (even with st.face completely empty!).
  const P = compile({
    name: 'IIO-AUTOSHADE', rows: 5, cols: 5, clues: [],
    innieoutie: [{ r: 2, c: 2, t: 'O' }],
  });
  const st = initialState(P);
  st.face = new Uint8Array(16); // raw st.face completely empty!
  st.e[P.ed[(0 * 5 + 2) * 4 + 1]] = E_ON;  // C1-D1 ON -> square (0,2) is Inside via Auto-Shade
  st.e[P.ed[(1 * 5 + 2) * 4 + 1]] = E_OFF; // C2-D2 X -> square (1,2) (NE of Cape at C3) is Inside via Auto-Shade!
  const hits = findIioQuadComplete(P, st);
  assert.equal(hits.length, 1);
  // Must shade the other 3 quadrants around (2,2) Outside AND draw the 2 edges bordering NE (1,2) + X the other 2!
  const sets = hits[0].sets;
  assert.equal(sets.filter(([k, , v]) => k === 'f' && v === FACE_OUT).length, 3);
  assert.ok(sets.some(([k, x, v]) => k === 'e' && x === P.ed[(2 * 5 + 2) * 4 + 0] && v === E_ON));
  assert.ok(sets.some(([k, x, v]) => k === 'e' && x === P.ed[(2 * 5 + 2) * 4 + 1] && v === E_ON));
  assert.ok(sets.some(([k, x, v]) => k === 'e' && x === P.ed[(2 * 5 + 2) * 4 + 2] && v === E_OFF));
  assert.ok(sets.some(([k, x, v]) => k === 'e' && x === P.ed[(2 * 5 + 2) * 4 + 3] && v === E_OFF));
});

test('bestImagine never mutates caller st.face when hypothetical rules shade faces', () => {
  // 5x5 board with Cape at (1,1) and Cove at (1,3) linked across crossed-out column-2 edges:
  // trying (0,0)-(0,1) ON triggers iioQuadComplete inside runHypothesis, which must not leak into st.face.
  const P = compile({
    rows: 5,
    cols: 5,
    clues: [],
    innieoutie: [
      { r: 1, c: 1, t: 'O' },
      { r: 1, c: 3, t: 'I' },
    ],
  });
  const st = initialState(P);
  st.face = new Uint8Array(16);
  st.e[P.ed[(0 * 5 + 2) * 4 + 2]] = E_OFF;
  st.e[P.ed[(1 * 5 + 2) * 4 + 2]] = E_OFF;
  const before = new Uint8Array(st.face);
  const res = bestImagine(P, st, { costCap: Infinity });
  assert.ok(res, 'expected bestImagine to find a contradiction');
  assert.deepEqual(st.face, before, 'bestImagine must never mutate caller st.face');
});
