import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, initialState,
  toCsv, parseCsv, symmetryKey,
  E_ON, E_OFF, FACE_IN, FACE_OUT,
} from '../js/logic.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { autoXForced, facesFromSolvedLoop } from '../js/marks.js';
import { switchbackVariant } from '../js/variants/switchback.js';
import {
  SWITCHBACK_RULES, findSbOppositeBlocker, findSbOppositeRuns, findSbEndCaps,
  findSbFarEndNext, findSbOneSidedAxis, findSbFarEndStop, findSbForcedEndSide,
  findSbForcedAxis, findSbWallToWall, findSbUHairpin, findSbShadedAxis, findSbCapStop,
} from '../js/variants/switchback_rules.js';
import { explainStep } from '../js/explain.js';
import { generatePuzzle } from '../js/generator.js';
import { rate } from '../js/rating.js';
import { referenceCount } from './reference_solver.mjs';

function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('Switchback exact solver matches brute-force referenceCount on 120 random 4x4 and 5x5 boards (pure + hybrids)', () => {
  const rng = makeRng(20261231);
  for (let t = 0; t < 120; t++) {
    const rows = t < 80 ? 4 : 5;
    const cols = t < 60 ? 4 : 5;
    const switchback = [];
    const seen = new Set();
    const count = 2 + Math.floor(rng() * (rows === 4 ? 4 : 6));
    for (let k = 0; k < count * 3 && switchback.length < count; k++) {
      const r = Math.floor(rng() * rows);
      const c = Math.floor(rng() * cols);
      const onR = r === 0 || r === rows - 1;
      const onC = c === 0 || c === cols - 1;
      if (onR && onC) continue;
      const idx = r * cols + c;
      if (seen.has(idx)) continue;
      seen.add(idx);
      const type = (onR || onC) ? 'U' : (rng() < 0.5 ? 'U' : 'S');
      switchback.push({ r, c, t: type });
    }
    const raw = { name: `SB-TEST-${t}`, rows, cols, clues: [], switchback };
    // Mix in Masyu circles and fullBoard hybrids on 25% of boards
    if (t % 4 === 0) {
      const r = Math.floor(rng() * rows), c = Math.floor(rng() * cols);
      if (!seen.has(r * cols + c)) raw.clues.push({ r, c, t: rng() < 0.5 ? 'W' : 'B' });
    } else if (t % 8 === 1 && rows === 4 && cols === 4) {
      raw.fullBoard = true;
    }

    const P = compile(raw);
    const exact = solve(P, { limit: 10000 });
    assert.equal(exact.exceeded, false);
    const ref = referenceCount(raw);
    assert.equal(exact.count, ref, `Mismatch on board ${t} (${rows}x${cols}): exact=${exact.count} ref=${ref} clues=${JSON.stringify(switchback)}`);
  }
});

test('Switchback CSV round-trip, symmetryKey invariance, 90° CW rotation, and print SVG', () => {
  const raw = {
    name: 'SB-ROUNDTRIP',
    rows: 5,
    cols: 5,
    clues: [],
    switchback: [
      { r: 0, c: 2, t: 'U' },
      { r: 1, c: 1, t: 'S' },
      { r: 1, c: 3, t: 'S' },
      { r: 3, c: 2, t: 'U' },
    ],
  };
  const csv = toCsv([raw]);
  const [parsed] = parseCsv(csv);
  assert.deepEqual(parsed.switchback, raw.switchback);

  const rot = rotatePuzzleCW(raw);
  assert.equal(symmetryKey(raw), symmetryKey(rot));

  const P = compile(raw);
  const svg = switchbackVariant.renderPrint(P, { INK: '#111' });
  assert.ok(svg.includes('sb-print'));
  assert.ok(svg.includes('fill="#111"'), 'U renders as filled disc in print');
  assert.ok(svg.includes('fill="#fff"'), 'Z renders as open ring in print');
  const leg = switchbackVariant.printLegend([raw], (s) => `<svg>${s}</svg>`);
  assert.equal(leg.length, 2);
});

test('Switchback exact solver matches brute-force referenceCount on boards with border cutouts and interior holes', () => {
  const rng = makeRng(20270101);
  // Test 60 boards: 30 with exterior border/corner cutouts and 30 with interior void holes (e.g. (2,2) on 5x5)
  for (let t = 0; t < 60; t++) {
    const rows = 5, cols = 5;
    const voids = [];
    const voidSet = new Set();
    if (t < 30) {
      // Exterior cutouts (border/corner)
      const candidates = [[0, 0], [0, 4], [4, 0], [4, 4], [0, 2], [2, 0], [4, 2], [2, 4]];
      const nV = 1 + (t % 3);
      for (let k = 0; k < nV; k++) {
        const [vr, vc] = candidates[Math.floor(rng() * candidates.length)];
        const idx = vr * cols + vc;
        if (!voidSet.has(idx)) { voidSet.add(idx); voids.push({ r: vr, c: vc }); }
      }
    } else {
      // Interior hole (strictly inside the 5x5 grid so it is NOT exterior EXT)
      const hole = [[2, 2], [2, 1], [1, 2], [2, 3], [3, 2]][t % 5];
      voidSet.add(hole[0] * cols + hole[1]);
      voids.push({ r: hole[0], c: hole[1] });
      // Occasionally combine interior hole with an exterior corner cutout
      if (t % 3 === 0) {
        voidSet.add(0);
        voids.push({ r: 0, c: 0 });
      }
    }
    const switchback = [];
    const seen = new Set(voidSet);
    const nClues = 2 + Math.floor(rng() * 4);
    for (let k = 0; k < nClues * 4 && switchback.length < nClues; k++) {
      const r = Math.floor(rng() * rows);
      const c = Math.floor(rng() * cols);
      const idx = r * cols + c;
      if (seen.has(idx)) continue;
      seen.add(idx);
      switchback.push({ r, c, t: rng() < 0.5 ? 'U' : 'S' });
    }
    const raw = { name: `SB-VOID-${t}`, rows, cols, clues: [], voids, switchback };
    const P = compile(raw);
    const exact = solve(P, { limit: 10000 });
    assert.equal(exact.exceeded, false);
    const ref = referenceCount(raw);
    assert.equal(
      exact.count,
      ref,
      `Void/hole mismatch on board ${t}: exact=${exact.count} ref=${ref} voids=${JSON.stringify(voids)} sb=${JSON.stringify(switchback)}`,
    );
  }
});

test('Switchback live clueStates (zero false positives) and Auto-X bookkeeping', () => {
  const raw = {
    name: 'SB-LIVE',
    rows: 5,
    cols: 5,
    clues: [],
    switchback: [
      { r: 0, c: 2, t: 'U' },
      { r: 2, c: 2, t: 'S' },
    ],
  };
  const P = compile(raw);
  const marks = { edges: new Uint8Array(P.numEdges) };
  // Empty board: neither bad nor done
  assert.deepEqual(switchbackVariant.clueStates(P, marks), ['', '']);

  // Draw one horizontal edge into S at (2,2): Auto-X crosses out Up and Down at (2,2), not bad
  const eLeft = P.ed[(2 * 5 + 2) * 4 + 3];
  marks.edges[eLeft] = E_ON;
  assert.deepEqual(switchbackVariant.clueStates(P, marks), ['', '']);
  const autoE = autoXForced(P, marks);
  assert.equal(autoE[P.ed[(2 * 5 + 2) * 4 + 0]], 1, 'Auto-X crosses out Up exit at S');
  assert.equal(autoE[P.ed[(2 * 5 + 2) * 4 + 2]], 1, 'Auto-X crosses out Down exit at S');

  // Turn at S (2,2): marks S as bad
  marks.edges[P.ed[(2 * 5 + 2) * 4 + 0]] = E_ON;
  assert.deepEqual(switchbackVariant.clueStates(P, marks), ['', 'bad']);

  // Clear and complete a valid U segment at (0,2): (1,1)-(0,1)-(0,2)-(0,3)-(1,3) -> done without X marks!
  marks.edges.fill(0);
  marks.edges[P.ed[(0 * 5 + 1) * 4 + 2]] = E_ON; // (0,1)-(1,1)
  marks.edges[P.ed[(0 * 5 + 1) * 4 + 1]] = E_ON; // (0,1)-(0,2)
  marks.edges[P.ed[(0 * 5 + 2) * 4 + 1]] = E_ON; // (0,2)-(0,3)
  marks.edges[P.ed[(0 * 5 + 3) * 4 + 2]] = E_ON; // (0,3)-(1,3)
  assert.deepEqual(switchbackVariant.clueStates(P, marks), ['done', '']);
});

test('all 16 SWITCHBACK_RULES are 100% sound on 250 random multi-solution boards (edges + faces, with negative control)', () => {
  const rng = makeRng(777333);
  const firedCounts = Object.fromEntries(SWITCHBACK_RULES.map((r) => [r.id, 0]));

  const checkHitsSound = (P, hits, matchingSols, matchingFaces) => {
    for (const hit of hits) {
      for (const [kind, idx, val] of hit.sets) {
        for (let mi = 0; mi < matchingSols.length; mi++) {
          const actual = kind === 'e' ? matchingSols[mi].e[idx] : matchingFaces[mi][idx];
          if (actual !== val) {
            return { kind, idx, val, actual };
          }
        }
      }
    }
    return null;
  };

  let multiSolStates = 0;
  let negControlCaught = 0;

  for (let t = 0; t < 250; t++) {
    const rows = t < 150 ? 5 : 6;
    const cols = rows;
    const switchback = [];
    const seen = new Set();
    const nClues = 4 + Math.floor(rng() * (rows === 5 ? 5 : 7));
    for (let k = 0; k < nClues * 3 && switchback.length < nClues; k++) {
      const r = Math.floor(rng() * rows);
      const c = Math.floor(rng() * cols);
      const onR = r === 0 || r === rows - 1;
      const onC = c === 0 || c === cols - 1;
      if (onR && onC) continue;
      const idx = r * cols + c;
      if (seen.has(idx)) continue;
      seen.add(idx);
      const type = (onR || onC) ? 'U' : (rng() < 0.5 ? 'U' : 'S');
      switchback.push({ r, c, t: type });
    }
    const P = compile({ name: `SB-FUZZ-${t}`, rows, cols, clues: [], switchback });
    const solRes = solve(P, { limit: 30, maxNodes: 8000 });
    if (solRes.exceeded || solRes.count < 2) continue;

    const F = (rows - 1) * (cols - 1);
    const solFaces = solRes.solutions.map((s) => facesFromSolvedLoop(P, s.e));

    // Test empty state + two partial states (with both known edges and known face shading)
    const statesToTest = [];
    const emptySt = initialState(P);
    emptySt.face = new Uint8Array(F);
    statesToTest.push(emptySt);

    for (let si = 0; si < 2; si++) {
      const partial = initialState(P);
      partial.face = new Uint8Array(F);
      const s0 = solRes.solutions[0];
      const f0 = solFaces[0];
      const pE = si === 0 ? 0.28 : 0.48;
      const pF = si === 0 ? 0.15 : 0.30;
      for (let x = 0; x < P.numEdges; x++) {
        if (P.edgeA[x] >= 0 && rng() < pE) partial.e[x] = s0.e[x];
      }
      for (let f = 0; f < F; f++) {
        if (rng() < pF) partial.face[f] = f0[f];
      }
      statesToTest.push(partial);
    }

    for (const st of statesToTest) {
      const matchingSols = [];
      const matchingFaces = [];
      for (let mi = 0; mi < solRes.solutions.length; mi++) {
        const sol = solRes.solutions[mi];
        const sf = solFaces[mi];
        let ok = true;
        for (let x = 0; x < P.numEdges; x++) {
          if (st.e[x] !== 0 && sol.e[x] !== st.e[x]) { ok = false; break; }
        }
        if (ok) {
          for (let f = 0; f < F; f++) {
            if (st.face[f] !== 0 && sf[f] !== st.face[f]) { ok = false; break; }
          }
        }
        if (ok) {
          matchingSols.push(sol);
          matchingFaces.push(sf);
        }
      }
      if (matchingSols.length < 2) continue;
      multiSolStates++;

      for (const rule of SWITCHBACK_RULES) {
        const hits = rule.find(P, st);
        const bad = checkHitsSound(P, hits, matchingSols, matchingFaces);
        assert.equal(
          bad,
          null,
          `Unsound ${rule.id} on fuzz board ${t}: ${JSON.stringify(bad)}`,
        );
        for (const hit of hits) {
          firedCounts[rule.id]++;
          // Negative control: inverting a deduced mark must be caught by checkHitsSound
          if (negControlCaught < 5) {
            const [k0, i0, v0] = hit.sets[0];
            const wrongVal = k0 === 'e' ? (v0 === E_ON ? E_OFF : E_ON) : (v0 === FACE_IN ? FACE_OUT : FACE_IN);
            const caught = checkHitsSound(P, [{ sets: [[k0, i0, wrongVal]] }], matchingSols, matchingFaces);
            if (caught) negControlCaught++;
          }
          // Explainer check: produces non-empty nudge & text, never uses "obvious" or tautology
          const exp = explainStep(P, { rule: rule.id, sets: hit.sets, info: hit.info }, st);
          assert.ok(exp && exp.text && exp.nudge, `Missing explanation for ${rule.id}`);
          assert.equal(/\bobvious\b/i.test(`${exp.nudge} ${exp.text}`), false, `Forbidden word in ${rule.id}`);
          assert.equal(/all placements agree/i.test(`${exp.nudge} ${exp.text}`), false, `Tautology in ${rule.id}`);
        }
      }
    }
  }
  assert.ok(multiSolStates >= 50, `expected >= 50 multi-solution states, got ${multiSolStates}`);
  assert.ok(negControlCaught >= 5, `negative control must catch inverted deductions, caught ${negControlCaught}`);
  // Confirm core rules actually exercised in fuzz
  assert.ok(firedCounts.sbBorderHairpin > 0, 'sbBorderHairpin fired');
  assert.ok(firedCounts.sbAdjOpposite > 0, 'sbAdjOpposite fired');
  assert.ok(firedCounts.sbStraight > 0, 'sbStraight fired');
  assert.ok(firedCounts.sbFarEndTurn > 0, 'sbFarEndTurn fired');
  assert.ok(firedCounts.sbOneSidedAxis > 0 || firedCounts.sbForcedAxis > 0, 'axis elimination fired');
  assert.ok(firedCounts.sbFarEndNext > 0 || firedCounts.sbFarEndStop > 0 || firedCounts.sbForcedEndSide > 0, 'oriented Hard/Med Switchback rules fired');
  assert.ok(firedCounts.sbShadedAxis > 0 || firedCounts.sbCapStop > 0, 'shaded Switchback rules fired');
});

test('sbEndCaps fires strictly when both ends are fixed and shades opposite/matching caps cleanly', () => {
  // 5x5 board with Z at (1,1) running horizontally from left wall (1,0) to (1,2)
  const rawZ = { name: 'SB-CAP-Z', rows: 5, cols: 5, clues: [], switchback: [{ r: 1, c: 1, t: 'S' }] };
  const PZ = compile(rawZ);
  const st = initialState(PZ);
  st.face = new Uint8Array(16);
  // Draw horizontal segment (1,0)-(1,1)-(1,2); right end (1,2) is NOT yet blocked -> sbEndCaps must NOT fire
  st.e[PZ.ed[(1 * 5 + 0) * 4 + 1]] = E_ON;
  st.e[PZ.ed[(1 * 5 + 1) * 4 + 1]] = E_ON;
  assert.equal(findSbEndCaps(PZ, st).length, 0, 'must not fire while right end can still extend');

  // Block continuing straight past (1,2): now both ends are fixed (left wall + right X)
  st.e[PZ.ed[(1 * 5 + 2) * 4 + 1]] = E_OFF;
  const hitsZ = findSbEndCaps(PZ, st);
  assert.equal(hitsZ.length, 1);
  // Right cap squares past (1,2) are (0,2)=f2 and (1,2)=f6 -> both must be FACE_IN for Z
  assert.deepEqual(
    hitsZ[0].sets.slice().sort((a, b) => a[1] - b[1]),
    [['f', 2, FACE_IN], ['f', 6, FACE_IN]],
  );
  const expZ = explainStep(PZ, { rule: 'sbEndCaps', sets: hitsZ[0].sets, info: hitsZ[0].info }, st);
  assert.ok(expZ.text.includes('left wall') && expZ.text.includes('Inside'), expZ.text);

  // Same setup with U at (1,1) -> right cap squares must be FACE_OUT
  const rawU = { name: 'SB-CAP-U', rows: 5, cols: 5, clues: [], switchback: [{ r: 1, c: 1, t: 'U' }] };
  const PU = compile(rawU);
  const stU = initialState(PU);
  stU.face = new Uint8Array(16);
  stU.e[PU.ed[(1 * 5 + 0) * 4 + 1]] = E_ON;
  stU.e[PU.ed[(1 * 5 + 1) * 4 + 1]] = E_ON;
  stU.e[PU.ed[(1 * 5 + 2) * 4 + 1]] = E_OFF;
  const hitsU = findSbEndCaps(PU, stU);
  assert.equal(hitsU.length, 1);
  assert.deepEqual(
    hitsU[0].sets.slice().sort((a, b) => a[1] - b[1]),
    [['f', 2, FACE_OUT], ['f', 6, FACE_OUT]],
  );
  const expU = explainStep(PU, { rule: 'sbEndCaps', sets: hitsU[0].sets, info: hitsU[0].info }, stU);
  assert.ok(expU.text.includes('left wall') && expU.text.includes('Outside'), expU.text);
});

test('sbWallToWall catches both wall-to-wall Z axes and wall-joining bridges cleanly', () => {
  // 5x3 grid: Z at (2,1) has horizontal length only 2 (left wall (2,0) to right wall (2,2)),
  // so running horizontally is purely eliminated by wall-to-wall Z -> forced vertical!
  const raw = { name: 'SB-W2W', rows: 5, cols: 3, clues: [], switchback: [{ r: 2, c: 1, t: 'S' }] };
  const P = compile(raw);
  assert.ok(P.switchback[0].droppedWallToWall & 2, 'horizontal wall-to-wall Z dropped');
  const st = initialState(P);
  st.face = new Uint8Array(8);
  assert.equal(findSbOneSidedAxis(P, st).length, 0, 'wall-to-wall Z belongs in sbWallToWall, not Medium sbOneSidedAxis');
  const hits = findSbWallToWall(P, st);
  assert.equal(hits.length, 1);
  const exp = explainStep(P, { rule: 'sbWallToWall', sets: hits[0].sets, info: hits[0].info }, st);
  assert.ok(/edge-to-edge/i.test(exp.text), `expected edge-to-edge explanation, got: ${exp.text}`);

  // 5x4 grid: Z at (2,1) already running horizontally to left wall (2,0) cannot extend to right wall (2,3)
  const raw2 = { name: 'SB-W2W-BRIDGE', rows: 5, cols: 4, clues: [], switchback: [{ r: 2, c: 1, t: 'S' }] };
  const P2 = compile(raw2);
  const st2 = initialState(P2);
  st2.face = new Uint8Array(12);
  st2.e[P2.ed[(2 * 4 + 0) * 4 + 1]] = E_ON; // (2,0)-(2,1)
  st2.e[P2.ed[(2 * 4 + 1) * 4 + 1]] = E_ON; // (2,1)-(2,2)
  const rHits = findSbWallToWall(P2, st2);
  assert.equal(rHits.length, 1);
  const eWall = P2.ed[(2 * 4 + 2) * 4 + 1]; // (2,2)-(2,3) reaching right wall
  assert.deepEqual(rHits[0].sets, [['e', eWall, E_OFF]]);
  const exp2 = explainStep(P2, { rule: 'sbWallToWall', sets: rHits[0].sets, info: rHits[0].info }, st2);
  assert.ok(/edge-to-edge/i.test(exp2.text), `expected edge-to-edge explanation, got: ${exp2.text}`);
});

test('named Switchback Hard rules (sbFarEndStop, sbForcedAxis, sbShadedAxis, sbCapStop) fire with minimal moves', () => {
  // 1. sbFarEndStop: vertical U at (2,2) turned right at (3,2); above (1,2) only (0,2) exists and right exit at (0,2) is X'd
  const P1 = compile({ name: 'SB-FES', rows: 5, cols: 5, clues: [], switchback: [{ r: 2, c: 2, t: 'U' }] });
  const st1 = initialState(P1);
  st1.e[P1.ed[(1 * 5 + 2) * 4 + 2]] = E_ON; // (1,2)-(2,2)
  st1.e[P1.ed[(2 * 5 + 2) * 4 + 2]] = E_ON; // (2,2)-(3,2)
  // 1a. sbFarEndNext (Medium 1-step): vertical U at (2,2) turning right at (3,2), top tip (1,2), single step (0,2) blocked right
  st1.e[P1.ed[(3 * 5 + 2) * 4 + 1]] = E_ON; // turn right at (3,2)
  st1.e[P1.ed[(0 * 5 + 2) * 4 + 1]] = E_OFF; // block right turn at (0,2)
  const fen = findSbFarEndNext(P1, st1);
  assert.equal(fen.length, 1);
  assert.equal(findSbFarEndStop(P1, st1).length, 0, '1-step case belongs to Medium sbFarEndNext');
  assert.ok(fen[0].sets.some(([k, x, v]) => k === 'e' && x === P1.ed[(0 * 5 + 2) * 4 + 2] && v === E_OFF));
  assert.ok(fen[0].sets.some(([k, x, v]) => k === 'e' && x === P1.ed[(1 * 5 + 2) * 4 + 1] && v === E_ON));

  // 1b. sbFarEndStop (Hard multi-step): 6x5 vertical U at (3,2) turning right at (4,2), top tip (2,2), BOTH (1,2) and (0,2) blocked right
  const P1b = compile({ name: 'SB-FES-MULTI', rows: 6, cols: 5, clues: [], switchback: [{ r: 3, c: 2, t: 'U' }] });
  const st1b = initialState(P1b);
  st1b.e[P1b.ed[(2 * 5 + 2) * 4 + 2]] = E_ON;
  st1b.e[P1b.ed[(3 * 5 + 2) * 4 + 2]] = E_ON;
  st1b.e[P1b.ed[(4 * 5 + 2) * 4 + 1]] = E_ON; // turn right at (4,2)
  st1b.e[P1b.ed[(1 * 5 + 2) * 4 + 1]] = E_OFF; // block right at (1,2)
  st1b.e[P1b.ed[(0 * 5 + 2) * 4 + 1]] = E_OFF; // block right at (0,2)
  assert.equal(findSbFarEndNext(P1b, st1b).length, 0, 'multi-step case belongs to Hard sbFarEndStop');
  const fes = findSbFarEndStop(P1b, st1b);
  assert.equal(fes.length, 1);
  assert.ok(fes[0].sets.some(([k, x, v]) => k === 'e' && x === P1b.ed[(1 * 5 + 2) * 4 + 2] && v === E_OFF));
  assert.ok(fes[0].sets.some(([k, x, v]) => k === 'e' && x === P1b.ed[(2 * 5 + 2) * 4 + 1] && v === E_ON));

  // 2. sbForcedAxis: Z at (2,3) with right stop (2,4) drawn UP, left stop (2,2) X'd down, opposite U at (2,1) -> Hard sbForcedAxis (not Medium!)
  const P2 = compile({
    name: 'SB-FA', rows: 5, cols: 5, clues: [],
    switchback: [{ r: 2, c: 3, t: 'S' }, { r: 2, c: 1, t: 'U' }],
  });
  const st2 = initialState(P2);
  st2.e[P2.ed[(1 * 5 + 4) * 4 + 2]] = E_ON; // (1,4)-(2,4) up turn at right stop
  st2.e[P2.ed[(2 * 5 + 2) * 4 + 2]] = E_OFF; // X down at (2,2)
  assert.equal(findSbOneSidedAxis(P2, st2).length, 0, 'opposite-badge blocker belongs in Hard sbForcedAxis');
  const fa = findSbForcedAxis(P2, st2);
  assert.equal(fa.length, 1);
  const expFa = explainStep(P2, { rule: 'sbForcedAxis', sets: fa[0].sets, info: fa[0].info }, st2);
  assert.ok(expFa.text.includes('B3'), expFa.text);

  // 3. sbShadedAxis: Z at (3,2) on 5x5 with top stop (2,2) X'd above and cap face (1,2) Outside + bottom wall (4,2) Outside -> emits ONLY 4 axis edges!
  const P3 = compile({ name: 'SB-SA', rows: 5, cols: 5, clues: [], switchback: [{ r: 3, c: 2, t: 'S' }] });
  const st3 = initialState(P3);
  st3.face = new Uint8Array(16);
  st3.e[P3.ed[(1 * 5 + 2) * 4 + 2]] = E_OFF; // X above (2,2)
  st3.face[1 * 4 + 2] = FACE_OUT; // cap above (2,2) is Outside -> matches bottom wall (4,2) Outside!
  const sa = findSbShadedAxis(P3, st3);
  assert.equal(sa.length, 1);
  assert.equal(sa[0].sets.length, 4, 'sbShadedAxis must emit only the 4 axis edges');

  // 4. sbCapStop: horizontal U at (2,2) touching left wall (2,0) (Outside) with right tip (2,3) having Inside cap -> must extend past (2,3)!
  const P4 = compile({ name: 'SB-CS', rows: 5, cols: 6, clues: [], switchback: [{ r: 2, c: 2, t: 'U' }] });
  const st4 = initialState(P4);
  st4.face = new Uint8Array(20);
  st4.e[P4.ed[(2 * 6 + 0) * 4 + 1]] = E_ON;
  st4.e[P4.ed[(2 * 6 + 1) * 4 + 1]] = E_ON;
  st4.e[P4.ed[(2 * 6 + 2) * 4 + 1]] = E_ON;
  st4.face[1 * 5 + 3] = FACE_IN; // cap square past (2,3) is Inside -> forbidden for U with Outside wall cap!
  const cs = findSbCapStop(P4, st4);
  assert.equal(cs.length, 1);
  assert.deepEqual(cs[0].sets, [['e', P4.ed[(2 * 6 + 3) * 4 + 1], E_ON]]);
});

test('generatePuzzle switchback Medium polish caps 8x8 density (<= 18) and leaves no single removable same-tier clue', () => {
  const p = generatePuzzle({ rows: 8, cols: 8, style: 'switchback', targetTier: 'Medium', maxAttempts: 2500, seed: 42 });
  assert.ok(p, 'generated Medium 8x8 switchback');
  assert.equal(p.tier, 'Medium');
  const sb = p.switchback;
  assert.ok(sb.length <= 18, `expected <= 18 badges for 8x8 Medium, got ${sb.length}`);
  const nU = sb.filter((c) => c.t === 'U').length;
  const nS = sb.filter((c) => c.t === 'S').length;
  assert.ok(nU >= 3 && nS >= 3);
  for (let i = 0; i < sb.length; i++) {
    const remU = nU - (sb[i].t === 'U' ? 1 : 0);
    const remS = nS - (sb[i].t === 'S' ? 1 : 0);
    if (remU < 3 || remS < 3) continue;
    const sub = sb.filter((_, j) => j !== i).map(({ r, c, t }) => ({ r, c, t }));
    const Psub = compile({ name: 'sub', rows: 8, cols: 8, clues: [], switchback: sub });
    const res = solve(Psub, { limit: 2, maxNodes: 12000 });
    if (!res.exceeded && res.count === 1) {
      const rt = rate(Psub);
      assert.notEqual(rt.solved && rt.tier, 'Medium', `clue ${i} was removable while staying Medium`);
    }
  }
});

test('generatePuzzle switchback Hard polish leaves no single removable same-tier clue', () => {
  const p = generatePuzzle({ rows: 8, cols: 8, style: 'switchback', targetTier: 'Hard', maxAttempts: 800, seed: 42 });
  assert.ok(p, 'generated Hard 8x8 switchback');
  assert.equal(p.tier, 'Hard');
  const sb = p.switchback;
  assert.ok(sb.length <= 17, `expected <= 17 badges for 8x8 Hard, got ${sb.length}`);
  const nU = sb.filter((c) => c.t === 'U').length;
  const nS = sb.filter((c) => c.t === 'S').length;
  assert.ok(nU >= 3 && nS >= 3);
  for (let i = 0; i < sb.length; i++) {
    const remU = nU - (sb[i].t === 'U' ? 1 : 0);
    const remS = nS - (sb[i].t === 'S' ? 1 : 0);
    if (remU < 3 || remS < 3) continue;
    const sub = sb.filter((_, j) => j !== i).map(({ r, c, t }) => ({ r, c, t }));
    const Psub = compile({ name: 'sub', rows: 8, cols: 8, clues: [], switchback: sub });
    const res = solve(Psub, { limit: 2, maxNodes: 12000 });
    if (!res.exceeded && res.count === 1) {
      const rt = rate(Psub);
      assert.notEqual(rt.solved && rt.tier, 'Hard', `clue ${i} was removable while staying Hard`);
    }
  }
});

test('generatePuzzle switchback-skew produces unique, >= 2.5x skewed 8x8 puzzles', () => {
  const p = generatePuzzle({ rows: 8, cols: 8, style: 'switchback-skew', targetTier: 'Hard', maxAttempts: 2000, seed: 105 });
  assert.ok(p, 'generated Hard 8x8 switchback-skew');
  assert.equal(p.tier, 'Hard');
  const sb = p.switchback;
  const nU = sb.filter((c) => c.t === 'U').length;
  const nS = sb.filter((c) => c.t === 'S').length;
  const lo = Math.min(nU, nS);
  const hi = Math.max(nU, nS);
  assert.ok(lo >= 2, `expected >= 2 minority clues, got U=${nU} S=${nS}`);
  assert.ok(hi >= lo * 2.5, `expected >= 2.5x skew, got U=${nU} S=${nS}`);
  const exact = solve(compile({ name: p.name, rows: 8, cols: 8, clues: [], switchback: sb.map(({ r, c, t }) => ({ r, c, t })) }), { limit: 2 });
  assert.equal(exact.exceeded, false);
  assert.equal(exact.count, 1);
});

test('sbOppositeRuns crosses out a 1-edge gap between collinear opposite Switchback runs without duplicating or overlapping sbOppositeBlocker', () => {
  // 5x6 grid: Z at B3=(2,1) and U at E3=(2,4) with horizontal runs A3-B3-C3 and D3-E3-F3
  const P = compile({
    name: 'SB-OPP-RUNS',
    rows: 5,
    cols: 6,
    clues: [],
    switchback: [
      { r: 2, c: 1, t: 'S' },
      { r: 2, c: 4, t: 'U' },
    ],
  });
  const st = initialState(P);
  st.e[P.ed[(2 * 6 + 0) * 4 + 1]] = E_ON; // A3-B3
  st.e[P.ed[(2 * 6 + 1) * 4 + 1]] = E_ON; // B3-C3
  st.e[P.ed[(2 * 6 + 3) * 4 + 1]] = E_ON; // D3-E3
  st.e[P.ed[(2 * 6 + 4) * 4 + 1]] = E_ON; // E3-F3
  const gapEdge = P.ed[(2 * 6 + 2) * 4 + 1]; // C3-D3

  // Direct sbOppositeBlocker must NOT fire (neither C3 nor D3 holds a badge)
  assert.equal(findSbOppositeBlocker(P, st).length, 0);
  // sbOppositeRuns must fire exactly once (deduplicated from both ends) on C3-D3
  const hits = findSbOppositeRuns(P, st);
  assert.equal(hits.length, 1);
  assert.deepEqual(hits[0].sets, [['e', gapEdge, E_OFF]]);
  const exp = explainStep(P, { rule: 'sbOppositeRuns', sets: hits[0].sets, info: hits[0].info }, st);
  assert.ok(exp.text.includes('Z run through B3') && exp.text.includes('U run through E3'), exp.text);
  assert.ok(exp.roles.clue.includes(2 * 6 + 1) && exp.roles.clue.includes(2 * 6 + 4));

  // If the gap is 2 edges wide (D3-E3 not drawn), sbOppositeRuns must NOT fire
  st.e[P.ed[(2 * 6 + 3) * 4 + 1]] = 0;
  assert.equal(findSbOppositeRuns(P, st).length, 0);

  // Restore D3-E3, but turn up at D3 (D3-D2 ON) -> D3 is already a corner, sbOppositeRuns must NOT fire
  st.e[P.ed[(2 * 6 + 3) * 4 + 1]] = E_ON;
  st.e[P.ed[(2 * 6 + 3) * 4 + 0]] = E_ON;
  assert.equal(findSbOppositeRuns(P, st).length, 0);
});

test('switchbackStates never flags untouched badges red via remote lookahead, and flags direct violations only', () => {
  // Reproduces SWITCHBACK-8X8-252: untouched U at (2,2), adjacent Z at (2,3),
  // with (1,2)-(1,3) turning right above and (3,1)-(3,2) turning left below.
  const P = compile({
    name: 'SB-LIVE-DIRECT',
    rows: 5,
    cols: 5,
    clues: [],
    switchback: [
      { r: 2, c: 2, t: 'U' },
      { r: 2, c: 3, t: 'S' },
    ],
  });
  const marks = { edges: new Uint8Array(P.numEdges) };
  marks.edges[P.ed[(1 * 5 + 2) * 4 + 1]] = E_ON; // (1,2)-(1,3) right turn above U
  marks.edges[P.ed[(3 * 5 + 1) * 4 + 1]] = E_ON; // (3,1)-(3,2) left turn below U
  // Untouched U at (2,2) must NOT turn red from remote edges not touching it
  assert.deepEqual(switchbackVariant.clueStates(P, marks), ['', '']);

  // Once the player actually draws the vertical run through U connecting those opposite turns -> U turns bad
  marks.edges[P.ed[(1 * 5 + 2) * 4 + 2]] = E_ON; // (1,2)-(2,2)
  marks.edges[P.ed[(2 * 5 + 2) * 4 + 2]] = E_ON; // (2,2)-(3,2)
  assert.deepEqual(switchbackVariant.clueStates(P, marks), ['bad', '']);

  // Directly joining U (2,2) and Z (2,3) with a drawn edge flags both bad
  marks.edges.fill(0);
  marks.edges[P.ed[(2 * 5 + 2) * 4 + 1]] = E_ON; // (2,2)-(2,3)
  assert.deepEqual(switchbackVariant.clueStates(P, marks), ['bad', 'bad']);

  // Blocking both axes of U (2,2) with explicit X marks flags U bad
  marks.edges.fill(0);
  marks.edges[P.ed[(2 * 5 + 2) * 4 + 0]] = E_OFF; // Up X
  marks.edges[P.ed[(2 * 5 + 2) * 4 + 1]] = E_OFF; // Right X
  assert.deepEqual(switchbackVariant.clueStates(P, marks), ['bad', '']);
});

test('sbUHairpin crosses out a 1-edge hairpin from a blocked U into any parallel path (mini-loop or Z violation)', () => {
  // 1. Plain parallel drawn path (NO Z badge!) + another badge elsewhere on the board -> illegal mini-loop!
  const Pplain = compile({
    name: 'SB-U-HAIRPIN-PLAIN',
    rows: 5,
    cols: 5,
    clues: [],
    switchback: [
      { r: 2, c: 2, t: 'U' },
      { r: 4, c: 2, t: 'U' }, // outside the mini-loop so closing row 1-2 is unconditionally illegal
    ],
  });
  const stP = initialState(Pplain);
  stP.e[Pplain.ed[(1 * 5 + 1) * 4 + 1]] = E_ON; // B2-C2 (plain path, no badge!)
  stP.e[Pplain.ed[(1 * 5 + 2) * 4 + 1]] = E_ON; // C2-D2
  stP.e[Pplain.ed[(2 * 5 + 1) * 4 + 1]] = E_ON; // B3-C3 (U run)
  stP.e[Pplain.ed[(2 * 5 + 2) * 4 + 1]] = E_ON; // C3-D3
  // Without blocking B3 left, sbUHairpin must NOT fire
  assert.equal(findSbUHairpin(Pplain, stP).length, 0);

  stP.e[Pplain.ed[(2 * 5 + 0) * 4 + 1]] = E_OFF; // block B3 left
  const hitsP = findSbUHairpin(Pplain, stP);
  assert.equal(hitsP.length, 1);
  const linkEdge = Pplain.ed[(1 * 5 + 3) * 4 + 2]; // D2-D3
  assert.deepEqual(hitsP[0].sets, [['e', linkEdge, E_OFF]]);
  const expP = explainStep(Pplain, { rule: 'sbUHairpin', sets: hitsP[0].sets, info: hitsP[0].info }, stP);
  assert.ok(expP.text.includes('close the loop early') && expP.text.includes('D2–D3'), expP.text);
  assert.ok(!expP.nudge.toLowerCase().includes('parallel'), 'nudge must not spoil parallel');

  // 2. Tiny 2-clue U+Z board with NO outside clues: still fires because closing forces Z into a U
  const Pz = compile({
    name: 'SB-U-HAIRPIN-Z',
    rows: 5,
    cols: 5,
    clues: [],
    switchback: [{ r: 1, c: 2, t: 'S' }, { r: 2, c: 2, t: 'U' }],
  });
  const stZ = initialState(Pz);
  stZ.e[Pz.ed[(1 * 5 + 1) * 4 + 1]] = E_ON;
  stZ.e[Pz.ed[(1 * 5 + 2) * 4 + 1]] = E_ON;
  stZ.e[Pz.ed[(2 * 5 + 1) * 4 + 1]] = E_ON;
  stZ.e[Pz.ed[(2 * 5 + 2) * 4 + 1]] = E_ON;
  stZ.e[Pz.ed[(2 * 5 + 0) * 4 + 1]] = E_OFF;
  const hitsZ = findSbUHairpin(Pz, stZ);
  assert.equal(hitsZ.length, 1);
  assert.equal(hitsZ[0].info.reason, 'zBroken');
});

test('sbForcedEndSide also stops and turns at a tip when continuing past it leaves no valid turn', () => {
  // 5x5 board: vertical U at (2,2) running (1,2)-(2,2)-(3,2).
  // Bottom (3,2) is blocked left (3,1)-(3,2) X and bottom (3,2)-(4,2) X -> bottom can ONLY turn right.
  // Top (1,2) is open right, and above it (0,2) already turns left (0,1)-(0,2) ON -> continuing up to (0,2) has no right turn!
  const P = compile({
    name: 'SB-FES-STOP',
    rows: 5,
    cols: 5,
    clues: [],
    switchback: [{ r: 2, c: 2, t: 'U' }],
  });
  const st = initialState(P);
  st.e[P.ed[(1 * 5 + 2) * 4 + 2]] = E_ON; // C2-C3
  st.e[P.ed[(2 * 5 + 2) * 4 + 2]] = E_ON; // C3-C4
  st.e[P.ed[(3 * 5 + 1) * 4 + 1]] = E_OFF; // B4-C4 X
  st.e[P.ed[(3 * 5 + 2) * 4 + 2]] = E_OFF; // C4-C5 X
  st.e[P.ed[(0 * 5 + 1) * 4 + 1]] = E_ON; // B1-C1 ON (forces left at C1)
  const hits = findSbForcedEndSide(P, st);
  assert.equal(hits.length, 1);
  const eUp = P.ed[(0 * 5 + 2) * 4 + 2]; // C1-C2
  const eRight = P.ed[(1 * 5 + 2) * 4 + 1]; // C2-D2
  assert.ok(hits[0].sets.some(([k, idx, v]) => k === 'e' && idx === eUp && v === E_OFF));
  assert.ok(hits[0].sets.some(([k, idx, v]) => k === 'e' && idx === eRight && v === E_ON));
  const exp = explainStep(P, { rule: 'sbForcedEndSide', sets: hits[0].sets, info: hits[0].info }, st);
  assert.ok(exp.text.includes('C2') && exp.text.includes('right'), exp.text);
});

test('sbFarEndStop guards opposite-badge blockers directly ahead and Masyu white circles at farEnd', () => {
  // 1. Opposite Z directly ahead of U run tip (openChecked === 0): belongs to sbOppositeBlocker, not sbFarEndStop
  const P1 = compile({
    name: 'SB-GUARD-OPP', rows: 5, cols: 5, clues: [],
    switchback: [{ r: 2, c: 2, t: 'U' }, { r: 0, c: 2, t: 'S' }],
  });
  const st1 = initialState(P1);
  st1.e[P1.ed[(1 * 5 + 2) * 4 + 2]] = E_ON; // C2-C3
  st1.e[P1.ed[(2 * 5 + 2) * 4 + 2]] = E_ON; // C3-C4
  st1.e[P1.ed[(3 * 5 + 2) * 4 + 1]] = E_ON; // turn right at C4
  assert.equal(findSbFarEndStop(P1, st1).length, 0, 'opposite badge immediately ahead must not fire sbFarEndStop');
  assert.equal(findSbFarEndNext(P1, st1).length, 0, 'opposite badge immediately ahead must not fire sbFarEndNext');

  // 2. Masyu WHITE circle sitting at farEnd (cannot turn there): must NOT emit a 90° turn at farEnd
  const P2 = compile({
    name: 'SB-GUARD-WHITE', rows: 5, cols: 5,
    clues: [{ r: 1, c: 2, t: 'W' }],
    switchback: [{ r: 2, c: 2, t: 'U' }],
  });
  const st2 = initialState(P2);
  st2.e[P2.ed[(1 * 5 + 2) * 4 + 2]] = E_ON;
  st2.e[P2.ed[(2 * 5 + 2) * 4 + 2]] = E_ON;
  st2.e[P2.ed[(3 * 5 + 2) * 4 + 1]] = E_ON;
  st2.e[P2.ed[(0 * 5 + 2) * 4 + 1]] = E_OFF;
  assert.equal(findSbFarEndNext(P2, st2).length, 0, 'cannot force turn at Masyu WHITE circle');
  assert.equal(findSbFarEndStop(P2, st2).length, 0, 'cannot force turn at Masyu WHITE circle');
});
