import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, initialState, toCsv, parseCsv, symmetryKey,
  E_ON, E_OFF, FACE_IN, FACE_OUT,
} from '../js/logic.js';
import { corridorElbowStates, autoXCorridorElbow } from '../js/variants/corridorelbow.js';
import { findCeElbowSideCap } from '../js/variants/corridorelbow_rules.js';
import { RULES, rate } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { generatePuzzle, makeRng } from '../js/generator.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { referenceCount } from './reference_solver.mjs';

function faceSides(P, e) {
  const fr = P.rows - 1, fc = P.cols - 1;
  const s = new Uint8Array(fr * fc);
  for (let r = 0; r < fr; r++) {
    let ins = 0;
    for (let c = 0; c < fc; c++) {
      const x = P.ed[(r * P.cols + c) * 4 + 2];
      if (x >= 0 && e[x] === E_ON) ins ^= 1;
      s[r * fc + c] = ins ? FACE_IN : FACE_OUT;
    }
  }
  return s;
}

test('Corridor & Elbow exact solver matches brute-force reference solver on 100 random boards (full-board & free-loop)', () => {
  const rand = makeRng(20261231);
  const sizes = [[4, 4, true], [4, 5, true], [5, 4, true], [4, 4, false], [4, 5, false], [5, 5, false]];
  let withSols = 0;
  let multiSol = 0;
  for (let i = 0; i < 100; i++) {
    const [rows, cols, fullBoard] = sizes[i % sizes.length];
    const fr = rows - 1, fc = cols - 1;
    const corridorelbow = [];
    const k = 1 + Math.floor(rand() * Math.min(5, fr * fc));
    const used = new Set();
    for (let j = 0; j < k; j++) {
      const r = Math.floor(rand() * fr), c = Math.floor(rand() * fc);
      if (used.has(r * fc + c)) continue;
      used.add(r * fc + c);
      corridorelbow.push({ r, c, t: rand() < 0.5 ? 'C' : 'E' });
    }
    const raw = { name: `ce_ref_${i}`, rows, cols, clues: [], fullBoard, corridorelbow };
    const P = compile(raw);
    const sol = solve(P, { limit: 10000 });
    const ref = referenceCount(raw);
    assert.equal(sol.count, ref, `exact count mismatch on board #${i} (${JSON.stringify(corridorelbow)}): got ${sol.count}, ref ${ref}`);
    if (ref > 0) withSols++;
    if (ref > 1) multiSol++;
  }
  assert.ok(withSols >= 30, `expected >= 30 solvable boards, got ${withSols}`);
  assert.ok(multiSol >= 20, `expected >= 20 multi-solution boards, got ${multiSol}`);
});

test('Corridor & Elbow CSV round-trip, rotation, and dihedral symmetry key invariance', () => {
  const raw = {
    name: 'ce_rt',
    rows: 6,
    cols: 6,
    clues: [],
    fullBoard: true,
    corridorelbow: [
      { r: 0, c: 1, t: 'C' },
      { r: 1, c: 3, t: 'E' },
      { r: 3, c: 2, t: 'C' },
      { r: 4, c: 4, t: 'E' },
    ],
  };
  const csv = toCsv([raw]);
  assert.ok(csv.includes('0:1:CEC'));
  assert.ok(csv.includes('1:3:CEE'));
  const [parsed] = parseCsv(csv);
  assert.equal(parsed.fullBoard, true);
  assert.deepEqual(parsed.corridorelbow, raw.corridorelbow);

  const P = compile(raw);
  const rot = rotatePuzzleCW(P);
  assert.equal(symmetryKey(raw), symmetryKey(rot));
});

test('corridorElbowStates is zero-false-positive (manual mode) and autoXCorridorElbow crosses opposite/perpendicular edges', () => {
  const P = compile({
    name: 'ce_ui',
    rows: 4,
    cols: 4,
    clues: [],
    fullBoard: true,
    corridorelbow: [
      { r: 0, c: 1, t: 'C' },
      { r: 1, c: 1, t: 'E' },
    ],
  });
  const emptyMarks = { edges: new Uint8Array(P.numEdges) };
  assert.deepEqual(corridorElbowStates(P, emptyMarks), ['open', 'open']);

  // Drawing 2 adjacent edges on Corridor -> bad; drawing 2 opposite -> stays bright ('open')
  const fC = P.corridorelbow[0].f * 4;
  const mAdjC = { edges: new Uint8Array(P.numEdges) };
  mAdjC.edges[P.faceEdges[fC + 0]] = 1; // N
  mAdjC.edges[P.faceEdges[fC + 1]] = 1; // E
  assert.deepEqual(corridorElbowStates(P, mAdjC), ['bad', 'open']);

  const mOppC = { edges: new Uint8Array(P.numEdges) };
  mOppC.edges[P.faceEdges[fC + 0]] = 1; // N
  mOppC.edges[P.faceEdges[fC + 2]] = 1; // S
  assert.deepEqual(corridorElbowStates(P, mOppC), ['open', 'open']);

  // Drawing 2 opposite edges on Elbow -> bad; drawing 2 adjacent -> stays bright ('open')
  const fE = P.corridorelbow[1].f * 4;
  const mOppE = { edges: new Uint8Array(P.numEdges) };
  mOppE.edges[P.faceEdges[fE + 0]] = 1; // N
  mOppE.edges[P.faceEdges[fE + 2]] = 1; // S
  assert.deepEqual(corridorElbowStates(P, mOppE), ['open', 'bad']);

  // Auto-X: 1 edge ON on Corridor crosses perpendicular E & W; 1 edge ON on Elbow crosses opposite S
  const w = new Uint8Array(P.numEdges);
  w[P.faceEdges[fC + 0]] = 1;
  w[P.faceEdges[fE + 0]] = 1;
  const added = [];
  autoXCorridorElbow(P, w, (x) => { added.push(x); return true; });
  assert.ok(added.includes(P.faceEdges[fC + 1]));
  assert.ok(added.includes(P.faceEdges[fC + 3]));
  assert.ok(added.includes(P.faceEdges[fE + 2]));
});

test('Corridor & Elbow human rules are 100% sound across 100 multi-solution partial states', () => {
  const rand = makeRng(771133);
  const empty6 = compile({ name: 'e6', rows: 6, cols: 6, clues: [], fullBoard: true });
  const testRules = RULES.filter((r) => r.corridorelbowOnly || r.id === 'faceClue' || r.id === 'imagineLocal');
  let checked = 0;
  let totalDeds = 0;

  for (let b = 0; b < 100; b++) {
    const s0 = solve(empty6, { limit: 1, rng: rand, maxNodes: 8000 });
    if (!s0.count) continue;
    const e0 = s0.solutions[0].e;
    const pool = [];
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) {
        const f4 = (r * 5 + c) * 4;
        let m = 0;
        for (let d = 0; d < 4; d++) if (e0[empty6.faceEdges[f4 + d]] === E_ON) m |= (1 << d);
        if (m === 0b0101 || m === 0b1010) pool.push({ r, c, t: 'C' });
        else if (m === 0b0011 || m === 0b0110 || m === 0b1100 || m === 0b1001) pool.push({ r, c, t: 'E' });
      }
    }
    for (let i = pool.length - 1; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const kept = pool.slice(0, 2 + ((rand() * 4) | 0));
    const P = compile({ name: `ce_fuzz_${b}`, rows: 6, cols: 6, clues: [], fullBoard: true, corridorelbow: kept });
    const sol = solve(P, { limit: 20, maxNodes: 15000 });
    if (!sol.count) continue;
    checked++;
    const solFaces = sol.solutions.map((s) => faceSides(P, s.e));

    const st = initialState(P);
    st.face = new Uint8Array(25);
    const validEdges = [];
    for (let x = 0; x < P.numEdges; x++) if (P.edgeA[x] >= 0) validEdges.push(x);
    for (let i = validEdges.length - 1; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      [validEdges[i], validEdges[j]] = [validEdges[j], validEdges[i]];
    }
    const refSol = sol.solutions[0].e;
    const rev = (rand() * 12) | 0;
    for (let i = 0; i < rev; i++) st.e[validEdges[i]] = refSol[validEdges[i]];

    const matching = sol.solutions
      .map((s, idx) => ({ e: s.e, f: solFaces[idx] }))
      .filter((ms) => {
        for (let x = 0; x < P.numEdges; x++) if (st.e[x] && st.e[x] !== ms.e[x]) return false;
        return true;
      });
    assert.ok(matching.length >= 1);

    for (const rule of testRules) {
      if (rule.active && !rule.active(P)) continue;
      const steps = rule.find(P, st, {});
      for (const step of steps) {
        for (const [kind, idx, val] of step.sets) {
          totalDeds++;
          for (const ms of matching) {
            if (kind === 'e') {
              assert.equal(ms.e[idx], val, `UNSOUND ${rule.id} edge ${idx}=${val} on board ${b}`);
            } else if (kind === 'f') {
              assert.equal(ms.f[idx], val, `UNSOUND ${rule.id} face ${idx}=${val} on board ${b}`);
            }
          }
        }
      }
    }
  }
  assert.ok(checked >= 80 && totalDeds >= 500, `expected broad fuzz coverage, got boards=${checked} deds=${totalDeds}`);
});

test('generatePuzzle corridorelbow produces unique, rated full-board puzzles with clear explanations', () => {
  const p = generatePuzzle({ rows: 6, cols: 6, style: 'corridorelbow', targetTier: 'Beginner', maxAttempts: 200, seed: 4242 });
  assert.ok(p && p.fullBoard && p.corridorelbow && p.corridorelbow.length >= 4);
  assert.equal(p.tier, 'Beginner');
  assert.ok(Number.isFinite(p.score) && p.solution && p.solution.length === 36);
  assert.ok(p.corridorelbow.some((c) => c.t === 'C') && p.corridorelbow.some((c) => c.t === 'E'));
  const P = compile(p);
  const sol = solve(P, { limit: 2 });
  assert.equal(sol.count, 1);
  const r = rate(P);
  assert.equal(r.solved, true);
  assert.equal(r.tier, 'Beginner');
  for (const step of r.steps) {
    const exp = explainStep(P, step);
    assert.ok(exp && exp.text && !/obvious/i.test(exp.text), `clean explanation for ${step.rule}: ${exp?.text}`);
  }
});

test('ceElbowSideCap crosses out an Elbow side whose two corners both have outer segments entering them', () => {
  // 5x5 board with Elbow at face (1,1) (corners B2, C2, C3, B3). Outer segments enter B2 (A2-B2) and B3 (A3-B3).
  // Drawing B2-B3 (west side) would cap both B2 and B3 and block both north (B2-C2) and south (B3-C3)!
  const P = compile({
    name: 'CE-SIDE-CAP', rows: 5, cols: 5, clues: [], fullBoard: true,
    corridorelbow: [{ r: 1, c: 1, t: 'E' }],
  });
  const st = initialState(P);
  st.e[P.ed[(1 * 5 + 0) * 4 + 1]] = E_ON; // A2-B2
  st.e[P.ed[(2 * 5 + 0) * 4 + 1]] = E_ON; // A3-B3
  const hits = findCeElbowSideCap(P, st);
  assert.equal(hits.length, 1);
  const f = 1 * 4 + 1;
  const westEdge = P.faceEdges[f * 4 + 3];
  const eastEdge = P.faceEdges[f * 4 + 1];
  assert.ok(hits[0].sets.some(([k, x, v]) => k === 'e' && x === westEdge && v === E_OFF));
  assert.ok(hits[0].sets.some(([k, x, v]) => k === 'e' && x === eastEdge && v === E_ON));
  const exp = explainStep(P, { rule: 'ceElbowSideCap', sets: hits[0].sets, info: hits[0].info }, st);
  assert.ok(exp.text.includes('B2') && exp.text.includes('B3'), exp.text);
});
