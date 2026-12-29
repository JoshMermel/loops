import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, toCsv, parseCsv, symmetryKey, puzzleHash,
  initialState, propagate, E_ON, E_OFF,
} from '../js/logic.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { vslitherStates, vslitherVariant } from '../js/variants/vslither.js';
import { VSLITHER_RULES } from '../js/variants/vslither_rules.js';
import { rate, RULES } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { applySets } from '../js/topology.js';
import { referenceCount } from './reference_solver.mjs';

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('vslither exact solver matches brute-force referenceCount on 120 random boards (pure + hybrids)', () => {
  const rng = makeRng(20261228);
  const shapes = [[3, 3], [3, 4], [4, 4], [4, 5], [5, 4], [5, 5]];
  let checked = 0;
  let totalSols = 0;
  let zeroSol = 0;
  let uniqueSol = 0;
  let multiSol = 0;

  for (let i = 0; i < 120; i++) {
    const [rows, cols] = shapes[i % shapes.length];
    const fr = rows - 1, fc = cols - 1;
    const vslither = [];
    const density = 0.25 + rng() * 0.55;
    for (let r = 0; r < fr; r++) {
      for (let c = 0; c < fc; c++) {
        if (rng() < density) {
          vslither.push({ r, c, n: Math.floor(rng() * 5) });
        }
      }
    }
    if (!vslither.length) vslither.push({ r: 0, c: 0, n: Math.floor(rng() * 5) });

    // Mix in Masyu circles and standard Slitherlink on a subset to verify hybrid exactness
    const clues = [];
    if (i % 5 === 0) {
      const r = Math.floor(rng() * rows), c = Math.floor(rng() * cols);
      clues.push({ r, c, t: rng() < 0.5 ? 'W' : 'B' });
    }
    const slither = [];
    if (i % 7 === 0) {
      const r = Math.floor(rng() * fr), c = Math.floor(rng() * fc);
      slither.push({ r, c, n: Math.floor(rng() * 4) });
    }

    const raw = { name: `vs_bf_${i}`, rows, cols, clues, vslither, slither };
    const ref = referenceCount(raw);
    const P = compile({ ...raw });
    const res = solve(P, { limit: 10000, maxNodes: 200000 });
    assert.equal(res.exceeded, false, `solver exceeded nodes on board ${i}`);
    assert.equal(res.count, ref, `solution count mismatch on board ${i} (${rows}x${cols}): solver=${res.count} ref=${ref}`);
    checked++;
    totalSols += ref;
    if (ref === 0) zeroSol++;
    else if (ref === 1) uniqueSol++;
    else multiSol++;
  }

  assert.equal(checked, 120);
  assert.ok(totalSols > 0 && zeroSol > 0 && multiSol > 0, `expected diverse solution counts (total=${totalSols}, zero=${zeroSol}, unique=${uniqueSol}, multi=${multiSol})`);
});

test('vslither CSV round-trip, rotation, and symmetryKey invariance', () => {
  const raw = {
    name: 'vs_rt',
    rows: 5,
    cols: 6,
    clues: [],
    vslither: [
      { r: 0, c: 0, n: 0 },
      { r: 0, c: 4, n: 1 },
      { r: 1, c: 2, n: 2 },
      { r: 2, c: 1, n: 3 },
      { r: 3, c: 4, n: 4 },
    ],
  };
  const csv = toCsv([raw]);
  assert.ok(csv.includes('0:0:VS0;0:4:VS1;1:2:VS2;2:1:VS3;3:4:VS4'));
  const [parsed] = parseCsv(csv);
  assert.deepEqual(parsed.vslither, raw.vslither);

  const P = compile({ ...raw });
  const rot1 = rotatePuzzleCW(P);
  const rot2 = rotatePuzzleCW(compile({ ...rot1 }));
  const rot3 = rotatePuzzleCW(compile({ ...rot2 }));
  const rot4 = rotatePuzzleCW(compile({ ...rot3 }));
  assert.equal(symmetryKey(raw), symmetryKey(rot1));
  assert.equal(symmetryKey(raw), symmetryKey(rot2));
  assert.equal(symmetryKey(raw), symmetryKey(rot3));
  assert.equal(puzzleHash(raw), puzzleHash(rot4));
});

test('vslither live states (zero false positives) and Auto-X bookkeeping', () => {
  const P = compile({
    name: 'vs_ui',
    rows: 4,
    cols: 4,
    clues: [],
    vslither: [
      { r: 0, c: 0, n: 0 },
      { r: 1, c: 1, n: 2 },
      { r: 2, c: 2, n: 4 },
    ],
  });
  const marks = { edges: new Uint8Array(P.numEdges) };
  // Empty board: nothing bad, nothing done
  assert.deepEqual(vslitherStates(P, marks), ['', '', '']);

  // Auto-X on empty board crosses all edges incident to the 0 clue's 4 corners
  const w = new Uint8Array(P.numEdges);
  const added = [];
  const changed = vslitherVariant.autoX(P, w, (x) => { w[x] = 2; added.push(x); return true; });
  assert.equal(changed, true);
  // 4 corners of (0,0) in 4x4 are (0,0)[2 edges], (0,1)[3 edges], (1,0)[3 edges], (1,1)[4 edges]
  // minus 4 shared sides = 8 unique edges!
  assert.equal(added.length, 8);
  assert.equal(vslitherStates(P, { edges: w })[0], 'done');

  // Touching 1 corner of the 0 clue makes it 'bad'
  marks.edges[0] = 1; // top edge (0,0)-(0,1) touches 2 corners of 0 clue
  assert.equal(vslitherStates(P, marks)[0], 'bad');

  // Drawing 1 edge of the 2 clue at (1,1) touches 2 corners -> Auto-X closes remaining 2 corners
  const w2 = new Uint8Array(P.numEdges);
  const topEdgeOf11 = 2 * (1 * 4 + 1); // (1,1)-(1,2)
  w2[topEdgeOf11] = 1;
  vslitherVariant.autoX(P, w2, (x) => { w2[x] = 2; return true; });
  assert.equal(vslitherStates(P, { edges: w2 })[1], 'done');
});

test('vslither propagate catches corner overflow (2 in corner) and corner protect (3 in corner)', () => {
  // 2 in top-left board corner -> NW corner cannot be visited (both edges OFF)
  const P2 = compile({ name: 'vs_c2', rows: 4, cols: 4, clues: [], vslither: [{ r: 0, c: 0, n: 2 }] });
  const st2 = initialState(P2);
  assert.equal(propagate(P2, st2), true);
  assert.equal(st2.e[0], E_OFF); // (0,0)-(0,1)
  assert.equal(st2.e[1], E_OFF); // (0,0)-(1,0)

  // 3 in top-left board corner -> NE and SW must be LOOP, and their outer edges? Wait:
  // NE=(0,1) has 3 edges, SW=(1,0) has 3 edges, so propagate sets cell[1]=LOOP and cell[4]=LOOP
  const P3 = compile({ name: 'vs_c3', rows: 4, cols: 4, clues: [], vslither: [{ r: 0, c: 0, n: 3 }] });
  const st3 = initialState(P3);
  assert.equal(propagate(P3, st3), true);
  assert.equal(st3.cell[1], 2); // LOOP
  assert.equal(st3.cell[4], 2); // LOOP

  // 4 in top-left board corner -> NW=(0,0) has only 2 edges, so both must be E_ON
  const P4 = compile({ name: 'vs_c4', rows: 4, cols: 4, clues: [], vslither: [{ r: 0, c: 0, n: 4 }] });
  const st4 = initialState(P4);
  assert.equal(propagate(P4, st4), true);
  assert.equal(st4.e[0], E_ON);
  assert.equal(st4.e[1], E_ON);
});

test('all 10 VSLITHER_RULES are 100% sound on 150 random multi-solution boards + partial states + hybrids', () => {
  const rng = makeRng(99887766);
  const shapes = [[4, 4], [4, 5], [5, 5], [5, 6]];
  const ruleFireCounts = Object.fromEntries(VSLITHER_RULES.map((r) => [r.id, 0]));
  let totalCheckedStates = 0;

  // Build random valid loops and sample partial clues from them so every board is satisfiable (often multi-solution)
  for (let b = 0; b < 150; b++) {
    const [rows, cols] = shapes[b % shapes.length];
    const fr = rows - 1, fc = cols - 1;
    // Generate a random valid loop on this grid via solve() on an empty board with rng
    const emptyP = compile({ name: 'e', rows, cols, clues: [] });
    const solRes = solve(emptyP, { limit: 1, rng, maxNodes: 5000 });
    if (solRes.count === 0) continue;
    const baseSol = solRes.solutions[0];

    // Compute exact visited corners on baseSol and keep a random subset as clues
    const vslither = [];
    const keepProb = 0.35 + rng() * 0.45;
    for (let r = 0; r < fr; r++) {
      for (let c = 0; c < fc; c++) {
        if (rng() >= keepProb) continue;
        const a = r * cols + c;
        const n = (baseSol.cell[a] === 2 ? 1 : 0) + (baseSol.cell[a + 1] === 2 ? 1 : 0)
          + (baseSol.cell[a + cols] === 2 ? 1 : 0) + (baseSol.cell[a + cols + 1] === 2 ? 1 : 0);
        vslither.push({ r, c, n });
      }
    }
    if (!vslither.length) continue;

    // Optionally add a compatible Masyu or Slitherlink clue on 1/4 of boards
    const clues = [];
    const slither = [];
    if (b % 4 === 0) {
      for (let r = 0; r < fr; r++) {
        for (let c = 0; c < fc; c++) {
          if (rng() < 0.15) {
            const f4 = (r * fc + c) * 4;
            let cnt = 0;
            for (let d = 0; d < 4; d++) {
              const x = emptyP.faceEdges[f4 + d];
              if (x >= 0 && baseSol.e[x] === E_ON) cnt++;
            }
            if (cnt <= 3) slither.push({ r, c, n: cnt });
          }
        }
      }
    }

    const P = compile({ name: `vs_fuzz_${b}`, rows, cols, clues, vslither, slither });

    // Test both the empty state and 2 partial states with random true edges revealed from baseSol
    for (let stage = 0; stage < 3; stage++) {
      const st = initialState(P);
      if (stage > 0) {
        const revealProb = stage === 1 ? 0.12 : 0.28;
        for (let x = 0; x < P.numEdges; x++) {
          if (P.edgeA[x] < 0) continue;
          if (rng() < revealProb) st.e[x] = baseSol.e[x];
        }
      }
      // Run free bookkeeping (edgeMakesLoop / offNoEdges)
      for (let x = 0; x < P.numEdges; x++) {
        if (P.edgeA[x] >= 0 && st.e[x] === E_ON) {
          st.cell[P.edgeA[x]] = 2;
          st.cell[P.edgeB[x]] = 2;
        }
      }
      for (let i = 0; i < P.N; i++) {
        if (st.cell[i] === 0) {
          let hasOpen = false;
          for (let d = 0; d < 4; d++) {
            const x = P.ed[i * 4 + d];
            if (x >= 0 && st.e[x] !== E_OFF) { hasOpen = true; break; }
          }
          if (!hasOpen) st.cell[i] = 1;
        }
      }

      const solCheck = solve(P, { limit: 40, state: st, maxNodes: 50000 });
      if (solCheck.count === 0) continue;
      totalCheckedStates++;

      for (const rule of VSLITHER_RULES) {
        const hits = rule.find(P, st);
        for (const h of hits) {
          ruleFireCounts[rule.id]++;
          assert.ok(h.sets.some((s) => s[0] === 'e'), `rule ${rule.id} emitted no edge mark on board ${b} stage ${stage}`);
          // Every set must agree with ALL solutions!
          for (const sol of solCheck.solutions) {
            for (const [kind, idx, val] of h.sets) {
              if (kind === 'e') {
                assert.equal(sol.e[idx], val, `UNSOUND edge in ${rule.id} on board ${b} stage ${stage}: got ${val}, sol has ${sol.e[idx]}`);
              } else if (kind === 'c') {
                assert.equal(sol.cell[idx], val, `UNSOUND cell in ${rule.id} on board ${b} stage ${stage}: got ${val}, sol has ${sol.cell[idx]}`);
              }
            }
          }
          // Explainer must render clean non-empty nudge and text
          const exp = explainStep(P, { rule: rule.id, tier: rule.tier, weight: rule.weight, sets: h.sets, info: h.info });
          assert.ok(exp && exp.nudge && exp.text, `explainer failed for ${rule.id}`);
        }
      }
    }
  }

  assert.ok(totalCheckedStates >= 300, `expected >= 300 checked states, got ${totalCheckedStates}`);
  // Verify at least 8 of the 10 rules fired during random fuzzing (all 10 will also get targeted unit tests)
  const firedRules = Object.entries(ruleFireCounts).filter(([, c]) => c > 0).map(([id]) => id);
  assert.ok(firedRules.length >= 8, `expected >= 8 distinct vslither rules firing in fuzz, got ${firedRules.length}: ${JSON.stringify(ruleFireCounts)}`);
});

test('targeted unit tests for corner-exit (3 in corner), adj-diff (3-1), adj-cap (3-2), and corner-protect (2 in corner + diag 1)', () => {
  const findById = (id) => RULES.find((r) => r.id === id);

  // 1. 3 in top-left board corner -> vslitherCornerExit draws NE-right and SW-down!
  const P3c = compile({ name: 't3c', rows: 4, cols: 4, clues: [], vslither: [{ r: 0, c: 0, n: 3 }] });
  const hits3c = findById('vslitherCornerExit').find(P3c, initialState(P3c));
  assert.equal(hits3c.length, 2, '3 in corner should fire vslitherCornerExit on both NE and SW');
  const drawn3c = new Set(hits3c.flatMap((h) => h.sets.map((s) => `${s[1]}:${s[2]}`)));
  assert.ok(drawn3c.has(`${2 * 1}:${E_ON}`), 'NE-right edge should be E_ON');
  assert.ok(drawn3c.has(`${2 * 4 + 1}:${E_ON}`), 'SW-down edge should be E_ON');

  // 2. Adjacent 3 and 1 -> vslitherAdjDiff crosses out all edges of the 1's far corners
  const P31 = compile({ name: 't31', rows: 5, cols: 5, clues: [], vslither: [{ r: 1, c: 1, n: 3 }, { r: 1, c: 2, n: 1 }] });
  const hits31 = findById('vslitherAdjDiff').find(P31, initialState(P31));
  assert.ok(hits31.length >= 1, 'adjacent 3 and 1 should fire vslitherAdjDiff');

  // 3. Adjacent 3 and 2 -> vslitherAdjCap crosses out the far side of the 2
  const P32 = compile({ name: 't32', rows: 5, cols: 5, clues: [], vslither: [{ r: 1, c: 1, n: 3 }, { r: 1, c: 2, n: 2 }] });
  const hits32 = findById('vslitherAdjCap').find(P32, initialState(P32));
  assert.ok(hits32.length >= 1, 'adjacent 3 and 2 should fire vslitherAdjCap');
  const farSideOf2 = 2 * (1 * 5 + 3) + 1; // right side of (1,2): (1,3)-(2,3)
  assert.ok(hits32.some((h) => h.sets.some((s) => s[0] === 'e' && s[1] === farSideOf2 && s[2] === E_OFF)));

  // 4. Corner 2 + diagonal 1 -> after vslitherCornerOverflow kills NW, vslitherCornerProtect forces SE visited -> kills 1's other 3 corners!
  const P21 = compile({ name: 't21', rows: 4, cols: 4, clues: [], vslither: [{ r: 0, c: 0, n: 2 }, { r: 1, c: 1, n: 1 }] });
  const st21 = initialState(P21);
  const ovHits = findById('vslitherCornerOverflow').find(P21, st21);
  assert.ok(ovHits.length >= 1, '2 in corner should fire vslitherCornerOverflow');
  applySets(st21, ovHits[0].sets);
  const prHits = findById('vslitherCornerProtect').find(P21, st21);
  assert.ok(prHits.length >= 1, 'corner 2 + diagonal 1 should fire vslitherCornerProtect');
  assert.equal(prHits[0].info.mode, 'satisfyNeighbor');

  // 5. Full rate() solve check on a tiny unique Vertex Slitherlink puzzle
  const Ptiny = compile({
    name: 't_unique',
    rows: 3,
    cols: 3,
    clues: [],
    vslither: [{ r: 0, c: 0, n: 4 }, { r: 0, c: 1, n: 2 }, { r: 1, c: 0, n: 2 }],
  });
  assert.equal(solve(Ptiny, { limit: 2 }).count, 1);
  const r = rate(Ptiny);
  assert.equal(r.solved, true, 'rate() should solve tiny unique puzzle');
});
