import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, propagate, cloneState, isSolved, initialState, E_ON, E_OFF, E_UNKNOWN,
  parseCsv, toCsv, symmetryKey, puzzleHash, decodeSolution,
} from '../js/logic.js';
import { captureCorralParityBase, setCorralParityBase } from '../js/variants/corral_rules.js';
import { variantWithRulesById } from '../js/variants/rules_index.js';

const corralVariant = variantWithRulesById('corral');
import { faceName, edgeName } from '../js/hintcheck.js';
import { rate, RULES } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { corralStates, earlyLoopEdges } from '../js/clues.js';
import { computeHint } from '../js/hintstep.js';
import { applyAutoShade, applyAutoX, reconcileAutoX, shadeConflicts, facesFromSolvedLoop, FACE_IN, FACE_OUT } from '../js/marks.js';
import { emptyMarks, edgeBetween, analyseBoard } from '../js/session.js';
import { Board } from '../js/board.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { makeRng, randomLoop, generatePuzzle } from '../js/generator.js';
import { boardSvg } from '../js/print.js';
import { referenceCount } from './reference_solver.mjs';

function corralValuesForLoop(rows, cols, edges, faceExt = null, faceHole = null) {
  const fr = rows - 1, fc = cols - 1;
  const inside = Array.from({ length: fr }, (_, r) => {
    const row = new Uint8Array(fc);
    for (let c = 0; c < fc; c++) {
      let cr = 0;
      for (let cc = c + 1; cc < cols; cc++) {
        if (edges[2 * (r * cols + cc) + 1] === E_ON) cr++;
      }
      row[c] = cr & 1;
    }
    return row;
  });
  const out = [];
  const DR = [-1, 0, 1, 0], DC = [0, 1, 0, -1];
  for (let r = 0; r < fr; r++) {
    for (let c = 0; c < fc; c++) {
      const f = r * fc + c;
      if (!inside[r][c]) continue;
      if (faceExt && faceExt[f]) continue;
      if (faceHole && faceHole[f] >= 0) continue;
      let vis = 1;
      for (let d = 0; d < 4; d++) {
        let rr = r + DR[d], cc = c + DC[d];
        while (rr >= 0 && rr < fr && cc >= 0 && cc < fc && inside[rr][cc]) {
          vis++;
          rr += DR[d]; cc += DC[d];
        }
      }
      out.push({ r, c, n: vis });
    }
  }
  return out;
}

test('Corral exact solver matches independent brute-force reference across 150 random pure & hybrid boards', () => {
  const rng = makeRng(20261127);
  let checked = 0;
  for (let t = 0; t < 150; t++) {
    const rows = 4 + ((rng() * 2) | 0); // 4..5 vertices (3..4 squares)
    const cols = 4 + ((rng() * 2) | 0);
    const fr = rows - 1, fc = cols - 1;
    const mode = t % 6; // 0: pure, 1: +masyu, 2: +slither, 3: +midloop, 4: +castle, 5: +fullBoard

    const raw = { name: `kref_${t}`, rows, cols, clues: [] };
    if (mode === 5) raw.fullBoard = true;

    // Generate random Corral clues (some solvable, some over/under-constrained, some impossible!)
    const usedFaces = new Set();
    const nK = 1 + ((rng() * 4) | 0);
    const corral = [];
    for (let i = 0; i < nK * 3 && corral.length < nK; i++) {
      const r = (rng() * fr) | 0, c = (rng() * fc) | 0;
      const f = r * fc + c;
      if (usedFaces.has(f)) continue;
      usedFaces.add(f);
      const n = 2 + ((rng() * (fr + fc - 1)) | 0);
      corral.push({ r, c, n });
    }
    raw.corral = corral;

    if (mode === 1) {
      const r = (rng() * rows) | 0, c = (rng() * cols) | 0;
      raw.clues.push({ r, c, t: rng() < 0.5 ? 'W' : 'B' });
    } else if (mode === 2) {
      const slither = [];
      for (let i = 0; i < 6 && slither.length < 2; i++) {
        const r = (rng() * fr) | 0, c = (rng() * fc) | 0;
        const f = r * fc + c;
        if (usedFaces.has(f)) continue;
        usedFaces.add(f);
        slither.push({ r, c, n: (rng() * 4) | 0 });
      }
      if (slither.length) raw.slither = slither;
    } else if (mode === 3) {
      const r = 1 + ((rng() * (rows - 2)) | 0), c = 1 + ((rng() * (cols - 2)) | 0);
      raw.midloop = [{ r, c, dir: 'C' }];
    } else if (mode === 4) {
      // Place 1 Castle Wall vertex not touching any Corral clue face
      const badVerts = new Set();
      for (const kr of corral) {
        badVerts.add(kr.r * cols + kr.c);
        badVerts.add(kr.r * cols + kr.c + 1);
        badVerts.add((kr.r + 1) * cols + kr.c);
        badVerts.add((kr.r + 1) * cols + kr.c + 1);
      }
      const cands = [];
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        if (!badVerts.has(r * cols + c)) cands.push([r, c]);
      }
      if (cands.length) {
        const [vr, vc] = cands[(rng() * cands.length) | 0];
        const isExt = vr === 0 || vr === rows - 1 || vc === 0 || vc === cols - 1;
        const wall = isExt ? 'B' : (rng() < 0.5 ? 'W' : 'B');
        raw.castle = [{ r: vr, c: vc, wall, dir: '', n: -1 }];
      }
    }

    let P;
    try { P = compile(raw); } catch { continue; }
    const got = solve(P, { limit: Infinity });
    const want = referenceCount(raw);
    assert.equal(got.count, want, `mismatch on test ${t} (mode=${mode}, ${rows}x${cols}): got=${got.count} want=${want} raw=${JSON.stringify(raw)}`);
    for (const sol of got.solutions) {
      assert.equal(isSolved(P, sol.e), true, `solution invalid on test ${t}`);
    }
    checked++;
  }
  assert.ok(checked >= 120, `expected >= 120 checked boards, got ${checked}`);
});

test('Corral CSV round-trip, symmetryKey dihedral invariance, puzzleHash, and 90° CW rotation', () => {
  const origCorral = [{ r: 0, c: 0, n: 4 }, { r: 2, c: 3, n: 5 }, { r: 3, c: 4, n: 3 }];
  const raw = {
    name: 'corral_rt',
    rows: 5,
    cols: 6,
    clues: [],
    corral: origCorral.map((k) => ({ ...k })),
  };
  const P = compile(raw);
  const csv = toCsv([P]);
  const [parsed] = parseCsv(csv);
  assert.deepEqual(parsed.corral, origCorral);

  const P2 = rotatePuzzleCW(P);
  assert.equal(P2.rows, 6);
  assert.equal(P2.cols, 5);
  assert.equal(symmetryKey(P), symmetryKey(P2));
  assert.equal(puzzleHash(P2), puzzleHash(P));
  assert.equal(solve(P, { limit: 20 }).count, solve(P2, { limit: 20 }).count);
});

test('Corral human rules (corralEdge, corralBound, corralSameLine, corralParityBound) are 100% sound and hints solve end-to-end', () => {
  const rng = makeRng(7711);
  let uniqueFound = 0;
  const firedRules = new Set();

  for (let attempt = 0; attempt < 180 && uniqueFound < 30; attempt++) {
    const rows = 6, cols = 6;
    const loop = randomLoop(rows, cols, rng, { targetFill: 0.55, steps: 200 });
    const allK = corralValuesForLoop(rows, cols, loop.edges);
    if (allK.length < 4) continue;
    // Shuffle and prune down while staying unique
    const active = allK.slice();
    for (let i = active.length - 1; i > 0; i--) {
      const j = (rng() * (i + 1)) | 0;
      [active[i], active[j]] = [active[j], active[i]];
    }
    const P0 = compile({ name: `ks_${attempt}`, rows, cols, clues: [], corral: active });
    if (solve(P0, { limit: 2, maxNodes: 5000 }).count !== 1) continue;
    for (let i = active.length - 1; i >= 0 && active.length > 3; i--) {
      const rem = active.splice(i, 1)[0];
      const testP = compile({ name: `ks_${attempt}`, rows, cols, clues: [], corral: active });
      const ex = solve(testP, { limit: 2, maxNodes: 5000 });
      if (ex.exceeded || ex.count !== 1) active.splice(i, 0, rem);
    }
    const P = compile({ name: `ks_${attempt}`, rows, cols, clues: [], corral: active });
    const sol = solve(P, { limit: 2, maxNodes: 20000 });
    if (sol.exceeded || sol.count !== 1) continue;
    uniqueFound++;
    const trueE = sol.solutions[0].e;

    // Verify every single rule firing along rate() matches the unique exact solution!
    const r = rate(P);
    if (r.solved) {
      assert.equal(isSolved(P, r.state.e), true);
      for (let x = 0; x < P.numEdges; x++) {
        if (P.edgeA[x] >= 0) assert.equal(r.state.e[x], trueE[x], `rate() disagreed with exact solution on ${P.name}`);
      }
      for (const s of r.steps) firedRules.add(s.rule);
    }

    // Verify step-by-step hints work on at least the first 8 Beginner/Medium puzzles
    if (r.solved && (r.tier === 'Beginner' || r.tier === 'Medium') && uniqueFound <= 12) {
      const trueFaces = facesFromSolvedLoop(P, trueE);
      const marks = { edges: new Uint8Array(P.numEdges), autoE: new Uint8Array(P.numEdges), faces: new Uint8Array((rows - 1) * (cols - 1)), autoF: new Uint8Array((rows - 1) * (cols - 1)) };
      for (let step = 0; step < 200; step++) {
        if (isSolved(P, marks.edges)) break;
        const h = computeHint(P, marks);
        assert.notEqual(h.kind, 'wrong', `unexpected wrong hint on ${P.name}`);
        assert.notEqual(h.kind, 'stuck', `unexpected stuck hint on ${P.name}`);
        const s0 = h.hints[0];
        assert.ok(s0 && s0.nudge && s0.text, `missing nudge/text for rule ${h.rule}`);
        for (const x of s0.targets.segOn) { assert.equal(trueE[x], E_ON); marks.edges[x] = 1; }
        for (const x of s0.targets.segOff) { assert.equal(trueE[x], E_OFF); marks.edges[x] = 2; }
        for (const f of s0.targets.faceIn || []) { assert.equal(trueFaces[f], FACE_IN); marks.faces[f] = FACE_IN; }
        for (const f of s0.targets.faceOut || []) { assert.equal(trueFaces[f], FACE_OUT); marks.faces[f] = FACE_OUT; }
      }
      assert.equal(isSolved(P, marks.edges), true, `hints failed to finish ${P.name}`);
    }
  }

  assert.ok(uniqueFound >= 20, `expected >= 20 unique boards, got ${uniqueFound}`);
  assert.ok(firedRules.has('corralEdge'), 'expected corralEdge to fire');
  assert.ok(firedRules.has('corralBound'), 'expected corralBound to fire');
});

test('Corral Medium rules (corralWallCap, corralSeparate, corralSameLine tie-break) fire accurately and never self-compare', () => {
  // 1. corralWallCap: a 2 on the top edge at (0, 1) with top edge ON; drawing (0,2)-(0,3) completes
  // degree 2 at (0,2) and (0,3) (when (0,3)-(0,4) is ON), crossing out both vertical edges so the 2 sees 3 > 2.
  const Pwc = compile({
    name: 'kwc',
    rows: 5,
    cols: 5,
    clues: [],
    corral: [{ r: 0, c: 1, n: 2 }],
  });
  const stWc = initialState(Pwc);
  // Draw top border of (0,1): vertex (0,1)-(0,2), and draw (0,3)-(0,4) and cross out (0,2)-(1,2)?
  // Even simpler: top border (0,1)-(0,2) is ON; cross out right-of-(0,2) = (0,3)-(1,3) is OFF!
  // Then drawing (0,2)-(0,3) finishes deg 2 at (0,2), crossing out (0,2)-(1,2), so (0,1) sees (0,1)+(0,2)+(0,3) = 3 > 2!
  const eTop1 = Pwc.faceEdges[1 * 4 + 0];     // (0,1)-(0,2)
  const eTop2 = Pwc.faceEdges[2 * 4 + 0];     // (0,2)-(0,3)
  const eSep23 = Pwc.faceEdges[2 * 4 + 1];    // (0,3)-(1,3)
  stWc.e[eTop1] = E_ON;
  stWc.e[eSep23] = E_OFF;
  const wcRule = RULES.find((r) => r.id === 'corralWallCap');
  assert.ok(wcRule, 'corralWallCap must be registered in RULES');
  const wcHits = wcRule.find(Pwc, stWc);
  const hitTop2 = wcHits.find((h) => h.sets.some(([k, x, v]) => k === 'e' && x === eTop2 && v === E_OFF));
  assert.ok(hitTop2, 'corralWallCap must cross out eTop2 when drawing it would open 3 squares for a 2');
  assert.equal(hitTop2.info.got, 3);

  // Verify hint text/nudge for corralWallCap
  const marksWc = {
    edges: new Uint8Array(Pwc.numEdges),
    autoE: new Uint8Array(Pwc.numEdges),
    faces: new Uint8Array(16),
    autoF: new Uint8Array(16),
  };
  marksWc.edges[eTop1] = 1;
  marksWc.edges[eSep23] = 2;
  // Also cap left & bottom of (0,1) so corralBound doesn't preempt corralWallCap? No, just test explain directly via computeHint on full board or verify hint works.
  const eLeft1 = Pwc.faceEdges[1 * 4 + 3];
  const eBot1 = Pwc.faceEdges[1 * 4 + 2];
  marksWc.edges[eLeft1] = 1;
  marksWc.edges[eBot1] = 1;
  // With left & bottom ON, (0,1) sees 1 square; right edge (0,2)-(1,2) is UNKNOWN and eSep23 is OFF -> corralBound caps right edge.
  // Instead leave bottom UNKNOWN so corralBound cannot cap right edge (jump=2, 1+2=3 > 2 WOULD cap right edge!).
  // Use a 3 at (0,1): totalMin=1, jump=2 -> 1+2=3 <= 3 so corralBound does NOT cap!
  // Add another OFF at bottom of (0,1) -> totalMin=2, jump=2 -> 2+2=4 > 3 would cap right edge;
  // Instead test a 2 at (0,0) with (0,0)-(0,1) ON, (0,1)-(0,2) UNKNOWN, (0,2)-(0,3) ON:
  // Drawing (0,1)-(0,2) finishes deg 2 at BOTH (0,1) and (0,2), crossing out BOTH (0,1)-(1,1) AND (0,2)-(1,2) simultaneously -> sees 3 > 2!
  const Pwc2 = compile({
    name: 'kwc2',
    rows: 5,
    cols: 5,
    clues: [],
    corral: [{ r: 0, c: 0, n: 2 }, { r: 3, c: 3, n: 4 }],
  });
  const stWc2 = initialState(Pwc2);
  const f0Top = Pwc2.faceEdges[0 * 4 + 0];   // (0,0)-(0,1)
  const f0Left = Pwc2.faceEdges[0 * 4 + 3];  // (0,0)-(1,0)
  const f1Top = Pwc2.faceEdges[1 * 4 + 0];   // (0,1)-(0,2)
  const f2Top = Pwc2.faceEdges[2 * 4 + 0];   // (0,2)-(0,3)
  stWc2.e[f0Top] = E_ON;
  stWc2.e[f0Left] = E_ON;
  stWc2.e[f2Top] = E_ON;
  const wcHits2 = wcRule.find(Pwc2, stWc2);
  const hitF1Top = wcHits2.find((h) => h.sets.some(([k, x, v]) => k === 'e' && x === f1Top && v === E_OFF));
  assert.ok(hitF1Top, 'corralWallCap must catch dual-endpoint degree-2 opening 3 squares for a corner 2');
  assert.equal(hitF1Top.info.verts.length, 2);
  assert.equal(hitF1Top.info.got, 3);

  // 2. corralSeparate (Hard, dist-2 gap law): a 4 at (0,0) and a 2 at (0,2) in a 4x4 square grid:
  //    If (0,0) and (0,2) connected, span >= 3 > 2 -> impossible!
  //    By the dist-2 gap law, (0,1) between them MUST be Outside (cap = 2-2 = 0), dropping (0,0)'s
  //    totalMax from 1+3+3=7 to 1+0+3=4 -> (0,0) MUST shade (0,1) Outside and all 3 down squares Inside!
  const Psep = compile({
    name: 'ksep',
    rows: 5,
    cols: 5,
    clues: [],
    corral: [{ r: 0, c: 0, n: 4 }, { r: 0, c: 2, n: 2 }],
  });
  const stSep = initialState(Psep);
  const sepRule = RULES.find((r) => r.id === 'corralSeparate');
  assert.ok(sepRule, 'corralSeparate must be registered in RULES');
  const sepHits = sepRule.find(Psep, stSep);
  assert.ok(
    sepHits.some((h) => h.info.mode === 'gap' && h.sets.some(([k, f, v]) => k === 'f' && f === 1 && v === FACE_OUT)),
    'corralSeparate dist-2 law must prove gap square (0,1) Outside when (0,0) and (0,2) cannot connect',
  );
  const downFaces = Array.from(Psep.corral[0].rayFaces[2]);
  assert.ok(
    sepHits.some((h) => h.info.mode === 'extend' && downFaces.every((df) => h.sets.some(([k, f, v]) => k === 'f' && f === df && v === FACE_IN))),
    'corralSeparate must force 4 at (0,0) to shade all 3 down squares Inside in one step',
  );
  assert.ok(sepHits.every((h) => h.info.corralIdx !== h.info.corralIdx2), 'corralSeparate must reference two distinct clues');

  // 3. corralSameLine tie-break & distinct-clue guard:
  // Two tied 4s at (0,1) and (0,2) in a 5x5 grid (4x4 squares), connected by E_OFF, with top row closed
  // and (0,1)'s down blocked (maxDown=0) and (0,2)'s down blocked (maxDown=0)?
  // Better: two 3s at (0,1) and (0,2) connected by E_OFF, both with down open (maxDown=3),
  // left of (0,1) closed (maxLeft=0), right of (0,2) closed (maxRight=0) -> axisMax = 2,
  // wait: both 3s have pMin=0 -> sMax = min(3, 3) = 3. To test a tie on sMin:
  // Two 4s at (0,0) and (0,1) connected by E_OFF; cap down on both to maxDown=1 -> BOTH require sMin = 4 - 1 = 3!
  // Even though both tie at sMin=3, each should force the other's perpendicular/axis bounds with ci !== ci2!
  const Psl = compile({
    name: 'ksl_tie',
    rows: 5,
    cols: 5,
    clues: [],
    corral: [{ r: 0, c: 0, n: 4 }, { r: 0, c: 1, n: 4 }],
  });
  const stSl = initialState(Psl);
  stSl.e[Psl.faceEdges[0 * 4 + 1]] = E_OFF; // connect (0,0) and (0,1)
  stSl.e[Psl.corral[0].rays[2][1]] = E_ON;  // cap (0,0) down at 1 -> cMin = 4 - 1 = 3
  stSl.e[Psl.corral[1].rays[2][1]] = E_ON;  // cap (0,1) down at 1 -> cMin = 4 - 1 = 3 (TIE!)
  const slRule = RULES.find((r) => r.id === 'corralSameLine');
  const slHits = slRule.find(Psl, stSl);
  const extRightFace = Psl.corral[1].rayFaces[1][0]; // (0,2) must be shaded Inside since sMin=3 > spanLen=2
  const hitTie = slHits.find((h) => h.sets.some(([k, f, v]) => k === 'f' && f === extRightFace && v === FACE_IN));
  assert.ok(hitTie, 'corralSameLine must still fire when two clues tie for sMin');
  assert.notEqual(hitTie.info.corralIdx, hitTie.info.corralIdx2, 'corralSameLine must never compare a clue with itself');
});

test('Corral live error highlights have zero false positives on partial solutions and catch all violation types', () => {
  const rng = makeRng(9901);
  // 1. Zero false positives across 200 random partial subsets of valid solutions
  for (let t = 0; t < 20; t++) {
    const rows = 6, cols = 6;
    const loop = randomLoop(rows, cols, rng, { targetFill: 0.55, steps: 180 });
    const allK = corralValuesForLoop(rows, cols, loop.edges);
    if (allK.length < 3) continue;
    const P = compile({ name: `kfp_${t}`, rows, cols, clues: [], corral: allK.slice(0, 5) });
    for (let s = 0; s < 10; s++) {
      const e = new Uint8Array(P.numEdges);
      for (let x = 0; x < P.numEdges; x++) {
        if (P.edgeA[x] >= 0 && rng() < 0.65) e[x] = loop.edges[x] === E_ON ? 1 : 2;
      }
      const st = corralStates(P, { edges: e });
      assert.ok(st.every((v) => v !== 'bad'), `false positive in corralStates on partial valid solution: ${JSON.stringify(st)}`);
    }
  }

  // 2. Intentional violations are caught immediately
  const P = compile({
    name: 'kerr',
    rows: 5,
    cols: 5,
    clues: [],
    corral: [{ r: 0, c: 0, n: 3 }, { r: 0, c: 1, n: 4 }],
  });
  // Border X on (0, 0) top edge -> bad
  const eBorder = new Uint8Array(P.numEdges);
  eBorder[P.faceEdges[0 * 4 + 0]] = 2;
  assert.equal(corralStates(P, { edges: eBorder })[0], 'bad');

  // Line between adjacent Corral squares (0,0) and (0,1) -> both bad
  const eSplit = new Uint8Array(P.numEdges);
  eSplit[P.faceEdges[0 * 4 + 1]] = 1;
  assert.deepEqual(corralStates(P, { edges: eSplit }), ['bad', 'bad']);

  // Too-low maxVis on (0,0) (n=3): surround (0,0) with 3 walls leaving only 1 square
  const eLow = new Uint8Array(P.numEdges);
  eLow[P.faceEdges[0 * 4 + 0]] = 1;
  eLow[P.faceEdges[0 * 4 + 1]] = 1;
  eLow[P.faceEdges[0 * 4 + 2]] = 1;
  eLow[P.faceEdges[0 * 4 + 3]] = 1;
  assert.equal(corralStates(P, { edges: eLow })[0], 'bad');
  assert.ok(earlyLoopEdges(P, { edges: eLow }).size === 4, 'early closed 1x1 loop violating Corral should highlight bad');

  // Overshoot minVis on (0,0) (n=3): 3 consecutive X's going right -> sees >= 4 > 3
  const eHigh = new Uint8Array(P.numEdges);
  eHigh[P.corral[0].rays[1][0]] = 2;
  eHigh[P.corral[0].rays[1][1]] = 2;
  eHigh[P.corral[0].rays[1][2]] = 2;
  assert.equal(corralStates(P, { edges: eHigh })[0], 'bad');
});

test('Corral Auto-Shade automatically shades Corral squares Inside, unwinds cleanly, and flags Outside conflicts', () => {
  const P = compile({
    name: 'kshade',
    rows: 5,
    cols: 5,
    clues: [],
    corral: [{ r: 1, c: 1, n: 4 }, { r: 1, c: 2, n: 3 }],
  });
  const F = (P.rows - 1) * (P.cols - 1);
  const m = {
    edges: new Uint8Array(P.numEdges),
    autoE: new Uint8Array(P.numEdges),
    faces: new Uint8Array(F),
    autoF: new Uint8Array(F),
  };

  // Auto-Shade ON shades both Corral squares Inside
  applyAutoShade(P, m, true);
  assert.equal(m.faces[P.corral[0].f], FACE_IN);
  assert.equal(m.autoF[P.corral[0].f], 1);
  assert.equal(m.faces[P.corral[1].f], FACE_IN);
  assert.equal(m.autoF[P.corral[1].f], 1);

  // Auto-X crosses out the shared edge between the two adjacent Corral clues
  applyAutoX(P, m, true, true);
  const sharedEdge = P.faceEdges[P.corral[0].f * 4 + 1];
  assert.equal(m.edges[sharedEdge], 2);
  assert.equal(m.autoE[sharedEdge], 1);

  // Toggling Auto-Shade OFF unwinds auto-placed Inside tints cleanly
  applyAutoShade(P, m, false);
  assert.equal(m.faces[P.corral[0].f], 0);
  assert.equal(m.faces[P.corral[1].f], 0);

  // Manual Outside shade on a Corral square triggers shadeConflicts
  m.faces[P.corral[0].f] = FACE_OUT;
  const bad = shadeConflicts(P, m, true);
  assert.ok(bad.has(P.corral[0].f));
});

test('generatePuzzle supports corral pure and all 5 hybrids with mutual necessity and print SVG', () => {
  const styles = ['corral', 'corral-masyu', 'corral-slither', 'corral-midloop', 'corral-castle', 'corral-full'];
  for (let i = 0; i < styles.length; i++) {
    const style = styles[i];
    const p = generatePuzzle({ rows: 8, cols: 8, style, seed: 5100 + i * 73, maxAttempts: 5000 });
    assert.ok(p, `failed to generate ${style}`);
    assert.ok(p.corral && p.corral.length >= 4, `${style} should have >= 4 Corral clues`);
    const sol = decodeSolution(p, p.solution);
    assert.equal(isSolved(p, sol.e), true, `${style} stored solution invalid`);
    const ex = solve(p, { limit: 2, maxNodes: 50000 });
    assert.equal(ex.count, 1, `${style} must be unique`);
    const r = rate(p);
    assert.equal(r.tier, p.tier);
    assert.equal(r.score, p.score);
    assert.equal(r.rules, p.rules);
    const svg = boardSvg(p, sol);
    assert.ok(svg.includes('corral-print-badge') && svg.includes('corral-print-num'), `${style} print SVG missing Corral badges`);
  }
});

test('Corral named Hard rules (generalized corralSeparate connCap, corralCorridor, corralDiagShare) fire accurately with clean explanations', () => {
  // 1. corralAxisCap (two-branch combined axis cap): 6 at (0,0) and 3 at (0,2) in a 4x4 square board.
  //    (0,0) and (0,2) CAN connect (minSpan = 3 <= 3), BUT whether or not they connect, (0,0) can see
  //    at most 3 squares horizontally (combCap = max(3-1, 0+0) = 2), so it must shade all 3 down squares Inside!
  const Pcc = compile({
    name: 'ksep_conn',
    rows: 5,
    cols: 5,
    clues: [],
    corral: [{ r: 0, c: 0, n: 6 }, { r: 0, c: 2, n: 3 }],
  });
  const stCc = initialState(Pcc);
  const axisRule = RULES.find((r) => r.id === 'corralAxisCap');
  assert.ok(axisRule, 'corralAxisCap must be registered in RULES');
  const ccHits = axisRule.find(Pcc, stCc);
  const downF0 = Pcc.corral[0].rayFaces[2][0];
  const hitCc = ccHits.find((h) => h.sets.some(([k, f, v]) => k === 'f' && f === downF0 && v === FACE_IN));
  assert.ok(hitCc && hitCc.sets.length === 3, 'corralAxisCap must cap horizontal reach and shade all 3 down squares');
  const expCc = explainStep(Pcc, { rule: 'corralAxisCap', sets: hitCc.sets, info: hitCc.info });
  assert.ok(expCc.text.includes('Whether or not') && expCc.faces.clue.length === 2);

  // 2. corralCorridor (overshoot -> E_ON): 2 at face (0,0) on 4x4 vertices (3x3 squares), with top/left border
  //    drawn and bottom/right of (0,0) still open; isolate vertex (1,1) as a 2-exit corner whose ONLY 2 exits
  //    are the right edge (0,1)-(1,1) and bottom edge (1,0)-(1,1) of face (0,0) by crossing out (1,1)-(1,2) and (1,1)-(2,1).
  //    Wait: if both exits of (1,1) are E_OFF, (0,0) sees right + down (at least 1+1+1 = 3 > 2)!
  //    So the 2-exit corridor through (1,1) MUST be E_ON!
  const Pcorr = compile({
    name: 'kcorr',
    rows: 4,
    cols: 4,
    clues: [],
    corral: [{ r: 0, c: 0, n: 2 }],
  });
  const stCorr = initialState(Pcorr);
  // Make vertex (1,1) a 2-exit corridor corner with exits U=(0,1)-(1,1) and L=(1,0)-(1,1)
  stCorr.e[Pcorr.ed[(1 * 4 + 1) * 4 + 1]] = E_OFF; // R
  stCorr.e[Pcorr.ed[(1 * 4 + 1) * 4 + 2]] = E_OFF; // D
  const corrRule = RULES.find((r) => r.id === 'corralCorridor');
  assert.ok(corrRule, 'corralCorridor must be registered in RULES');
  const corrHits = corrRule.find(Pcorr, stCorr);
  const ovHit = corrHits.find((h) => h.info.mode === 'overshoot');
  assert.ok(ovHit, 'corralCorridor must detect the 2-exit overshoot corridor at (1,1)');
  assert.equal(ovHit.info.val, E_ON);
  const expCorr = explainStep(Pcorr, { rule: 'corralCorridor', sets: ovHit.sets, info: ovHit.info });
  assert.ok(expCorr.text.includes('two-exit corridor') && expCorr.nudgeRoles.area.includes(5));

  // 3. corralCapPinch retired; corralDiagShare catches the diagonally adjacent 2 & 2 pair cleanly!
  assert.equal(RULES.find((r) => r.id === 'corralCapPinch'), undefined, 'corralCapPinch should be retired');
  const Pds = compile({
    name: 'kds_diag',
    rows: 4,
    cols: 4,
    clues: [],
    corral: [{ r: 0, c: 0, n: 2 }, { r: 1, c: 1, n: 2 }],
  });
  const stDs = initialState(Pds);
  stDs.face = new Uint8Array(9);
  const dsRule = RULES.find((r) => r.id === 'corralDiagShare');
  assert.ok(dsRule && dsRule.tier === 'Hard', 'corralDiagShare must be registered as Hard');
  const dsHits = dsRule.find(Pds, stDs);
  const hitDown = dsHits.find((h) => h.info.mode === 'atLeast1Cap' && h.info.f0 === 2 * 3 + 1);
  assert.ok(hitDown, 'corralDiagShare must cap (2,1) Outside via diagonal (0,0) 2 & (1,1) 2');
  assert.deepEqual(hitDown.sets, [['f', 2 * 3 + 1, FACE_OUT]]);
  const expDs = explainStep(Pds, { rule: 'corralDiagShare', sets: hitDown.sets, info: hitDown.info }, stDs);
  assert.ok(expDs.text.includes('must take at least one of') && expDs.faces.clue.length === 2);

  // 4. Regression: corralCorridor must NOT fire border/split checks on Outside ('O') or Gray ('G') Corral clues
  const PoutBorder = compile({
    name: 'kcorr_out_border',
    rows: 4,
    cols: 4,
    clues: [],
    corral: [{ r: 0, c: 0, n: 5, side: 'O' }, { r: 0, c: 1, n: 5, side: 'G' }],
  });
  const stOB = initialState(PoutBorder);
  const obHits = corrRule.find(PoutBorder, stOB);
  assert.equal(obHits.filter((h) => h.info.mode === 'border' || h.info.mode === 'split').length, 0,
    'corralCorridor must not treat Outside/Gray clues as Inside for border or split');
});

test('captureCorralParityBase incremental snapshot matches full propagate() bit-for-bit (pure, voids, and Castle hybrid)', () => {
  const boards = [
    compile({
      name: 'snap_kr_pure',
      rows: 6,
      cols: 6,
      clues: [],
      corral: [{ r: 0, c: 1, n: 4 }, { r: 2, c: 2, n: 5 }, { r: 2, c: 4, n: 3 }, { r: 4, c: 1, n: 3 }],
    }),
    compile({
      name: 'snap_kr_voids',
      rows: 6,
      cols: 6,
      clues: [],
      voids: [{ r: 0, c: 0 }, { r: 2, c: 2 }],
      corral: [{ r: 0, c: 2, n: 3 }, { r: 3, c: 1, n: 4 }, { r: 3, c: 3, n: 3 }],
    }),
    compile({
      name: 'snap_kr_cw',
      rows: 6,
      cols: 6,
      clues: [],
      castle: [{ r: 1, c: 1, wall: 'W', dir: 'R', n: 1 }, { r: 4, c: 4, wall: 'B', dir: 'U', n: 1 }],
      corral: [{ r: 0, c: 3, n: 3 }, { r: 3, c: 1, n: 4 }],
    }),
  ];

  for (const P of boards) {
    const stBase = initialState(P);
    assert.equal(propagate(P, stBase), true, `${P.name} base propagate`);
    const snap = captureCorralParityBase(P, stBase);
    assert.ok(snap, `${P.name} must capture parity snapshot`);
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] < 0 || stBase.e[x] !== E_UNKNOWN) continue;
      for (const val of [E_ON, E_OFF]) {
        const stFull = cloneState(stBase);
        stFull.e[x] = val;
        const okFull = propagate(P, stFull, x, -1);

        const stSnap = cloneState(stBase);
        stSnap.e[x] = val;
        let okSnap;
        setCorralParityBase(snap);
        try {
          okSnap = propagate(P, stSnap, x, -1);
        } finally {
          setCorralParityBase(null);
        }
        assert.equal(okSnap, okFull, `${P.name} edge=${x} val=${val} ok mismatch`);
        if (okFull) {
          assert.deepEqual(stSnap.e, stFull.e, `${P.name} edge=${x} val=${val} edge state mismatch`);
          assert.deepEqual(stSnap.cell, stFull.cell, `${P.name} edge=${x} val=${val} cell state mismatch`);
        }
      }
    }
  }
});

test('corralStates flags violated Corral clues on a complete closed loop even with no X marks', () => {
  const P = compile({
    name: 'kr_closed_no_x',
    rows: 4,
    cols: 4,
    clues: [],
    corral: [{ r: 1, c: 1, n: 3 }],
  });
  // Draw a 1x1 closed loop around face (1,1) only (visible Inside count = 1 !== 3), with zero X marks
  const edges = new Uint8Array(P.numEdges);
  const f = 1 * 3 + 1;
  for (let d = 0; d < 4; d++) edges[P.faceEdges[f * 4 + d]] = 1;
  const states = corralStates(P, { edges });
  assert.deepEqual(states, ['bad']);
});

test('corralStates marks a Corral clue done only when all 4 sightlines are bounded by loop lines/borders with count n', () => {
  const P = compile({
    name: 'kr_done',
    rows: 4,
    cols: 4,
    clues: [],
    corral: [{ r: 1, c: 1, n: 2 }],
  });
  const edges = new Uint8Array(P.numEdges);
  // Visible faces: (1,1) and (1,2), separated by an interior X; bounded by E_ON on all outer sides
  const f1 = 1 * 3 + 1;
  const f2 = 1 * 3 + 2;
  const shared = P.faceEdges[f1 * 4 + 1]; // R edge of (1,1)
  edges[shared] = 2;
  for (let d = 0; d < 4; d++) {
    const e1 = P.faceEdges[f1 * 4 + d];
    const e2 = P.faceEdges[f2 * 4 + d];
    if (e1 >= 0 && e1 !== shared) edges[e1] = 1;
    if (e2 >= 0 && e2 !== shared) edges[e2] = 1;
  }
  assert.deepEqual(corralStates(P, { edges }), ['done']);
  // Removing the outer board border at the far end of an Inside ray drops 'done' until that wall is drawn
  edges[P.faceEdges[f2 * 4 + 1]] = 0;
  assert.deepEqual(corralStates(P, { edges }), ['']);
  edges[P.faceEdges[f2 * 4 + 1]] = 1;
  assert.deepEqual(corralStates(P, { edges }), ['done']);
  // Removing one interior bounding E_ON (leaving E_UNKNOWN) drops 'done'
  edges[P.faceEdges[f1 * 4 + 0]] = 0;
  assert.deepEqual(corralStates(P, { edges }), ['']);

  // Outside Corral reaching the outer board border does NOT require an outer E_ON wall to fade 'done'
  const POut = compile({ name: 'kr_done_out', rows: 4, cols: 4, clues: [], corral: [{ r: 1, c: 2, n: 1, side: 'O' }] });
  const eOut = new Uint8Array(POut.numEdges);
  const fOut = 1 * 3 + 2;
  eOut[POut.faceEdges[fOut * 4 + 0]] = 1; // Up
  eOut[POut.faceEdges[fOut * 4 + 2]] = 1; // Down
  eOut[POut.faceEdges[fOut * 4 + 3]] = 1; // Left
  // Right edge is outer board border (blank/X, NOT E_ON)
  assert.deepEqual(corralStates(POut, { edges: eOut }), ['done']);
});

test('Inside/Outside/Gray Corral exact solver matches referenceCount across random boards', () => {
  const rng = makeRng(20261204);
  const sides = ['I', 'O', 'G'];
  for (let trial = 0; trial < 40; trial++) {
    const rows = trial < 20 ? 4 : 5;
    const cols = trial < 20 ? 4 : 5;
    const fr = rows - 1, fc = cols - 1;
    const corral = [];
    const used = new Set();
    const nClues = 2 + Math.floor(rng() * 3);
    for (let k = 0; k < nClues; k++) {
      const r = Math.floor(rng() * fr), c = Math.floor(rng() * fc);
      const key = r * fc + c;
      if (used.has(key)) continue;
      used.add(key);
      const side = sides[Math.floor(rng() * 3)];
      const n = 2 + Math.floor(rng() * (fr + fc - 2));
      corral.push(side === 'I' ? { r, c, n } : { r, c, n, side });
    }
    const raw = { name: `kgray_ref_${trial}`, rows, cols, clues: [], corral };
    const P = compile(raw);
    const res = solve(P, { limit: 10000 });
    const ref = referenceCount(raw);
    assert.equal(res.count, ref, `mismatch on trial ${trial}: solver=${res.count}, ref=${ref}`);
  }
});

test('Inside/Outside/Gray Corral CSV round-trip, rotation, Auto-Shade, print SVG, and corral-gray generator', () => {
  const raw = {
    name: 'kgray_rt',
    rows: 5,
    cols: 5,
    clues: [],
    corral: [{ r: 0, c: 0, n: 2, side: 'O' }, { r: 1, c: 1, n: 3, side: 'G' }, { r: 2, c: 2, n: 4 }],
  };
  const csv = toCsv([raw]);
  assert.ok(csv.includes('0:0:KO2;1:1:KG3;2:2:K4'));
  const [parsed] = parseCsv(csv);
  assert.deepEqual(parsed.corral, raw.corral);
  assert.equal(symmetryKey(raw), symmetryKey(rotatePuzzleCW(raw)));

  const P = compile(raw);
  const faces = new Uint8Array(16);
  applyAutoShade(P, { edges: new Uint8Array(P.numEdges), faces }, true);
  assert.equal(faces[0 * 4 + 0], FACE_OUT); // KO -> Outside
  assert.equal(faces[1 * 4 + 1], 0);        // KG -> unanchored
  assert.equal(faces[2 * 4 + 2], FACE_IN);  // K  -> Inside
  assert.ok(boardSvg(P, null, { showSolution: false }).includes('corral-print-badge'));

  const gen = generatePuzzle({ rows: 7, cols: 7, style: 'corral-gray', seed: 777, maxAttempts: 200 });
  assert.ok(gen, 'expected corral-gray generator to produce a puzzle on 7x7');
  assert.ok(gen.corral.every((kr) => kr.side === 'G'));
  assert.equal(solve(compile(gen), { limit: 2 }).count, 1);
  assert.ok(rate(compile(gen)).solved || gen.rules === 'unsolved');
});

test('corralGraySide (reach & parity) and oppMaxLen opposite-side sightline cap', () => {
  // 1. reach: (0,0) G6 next to (0,1) O2 on 4x4 dual grid -> if Inside, oppMaxLen[R]=0 limits max reach to 4 < 6, so must be Outside
  const pReach = compile({
    name: 'kgray_reach',
    rows: 5,
    cols: 5,
    clues: [],
    corral: [{ r: 0, c: 0, n: 6, side: 'G' }, { r: 0, c: 1, n: 2, side: 'O' }],
  });
  const stReach = initialState(pReach);
  const grayRule = RULES.find((r) => r.id === 'corralGraySide');
  assert.ok(grayRule, 'corralGraySide must be registered in RULES');
  const reachHits = grayRule.find(pReach, stReach);
  const hitReach = reachHits.find((h) => h.info.corralIdx === 0 && h.info.reason === 'reach');
  assert.ok(hitReach, 'corralGraySide must force (0,0) Outside via reach');
  assert.equal(hitReach.info.forcedSide, 'O');
  assert.deepEqual(hitReach.sets, [['f', 0, FACE_OUT]], 'corralGraySide must shade the gray square directly');
  const expReach = explainStep(pReach, { rule: 'corralGraySide', sets: hitReach.sets, info: hitReach.info });
  assert.ok(expReach.text.includes('Outside') && expReach.text.includes('①'));

  // 2. parity-resolved gray clue: (0,0) G3 connected via E_OFF to (0,2) I2 -> Auto-Shade marks (0,0) Inside,
  //    so faceBorder (Beginner w=2) immediately draws its border fence and corralBound treats it as Inside.
  const pParity = compile({
    name: 'kgray_parity',
    rows: 5,
    cols: 5,
    clues: [],
    corral: [{ r: 0, c: 0, n: 3, side: 'G' }, { r: 0, c: 2, n: 2 }],
  });
  const stParity = initialState(pParity);
  stParity.e[pParity.faceEdges[0 * 4 + 1]] = E_OFF; // (0,0)-(0,1)
  stParity.e[pParity.faceEdges[1 * 4 + 1]] = E_OFF; // (0,1)-(0,2)
  const bpParity = captureCorralParityBase(pParity, stParity);
  setCorralParityBase(bpParity);
  try {
    // Gray (0,0) is already resolved Inside by parity -> corralGraySide does not re-shade it,
    // and corralBound sees (0,0) as Inside (already seeing 3 horizontally -> caps down at (0,0)-(1,0) E_ON!).
    assert.equal(grayRule.find(pParity, stParity).length, 0);
    const bHits = RULES.find((r) => r.id === 'corralBound').find(pParity, stParity);
    const capHit = bHits.find((h) => h.info.corralIdx === 0 && h.info.mode === 'exactCap');
    assert.ok(capHit && capHit.sets[0][2] === E_ON, 'parity-resolved gray clue must fire corralBound exactCap');
  } finally {
    setCorralParityBase(null);
  }

  // 3. oppMaxLen: (0,0) I4 next to (0,1) O2 -> right ray capped at 0, so corralBound extends 3 squares down
  const pOpp = compile({
    name: 'k_opp_cap',
    rows: 5,
    cols: 5,
    clues: [],
    corral: [{ r: 0, c: 0, n: 4 }, { r: 0, c: 1, n: 2, side: 'O' }],
  });
  assert.equal(pOpp.corral[0].oppMaxLen[1], 0);
  const stOpp = initialState(pOpp);
  const boundRule = RULES.find((r) => r.id === 'corralBound');
  const oppHits = boundRule.find(pOpp, stOpp);
  const hitOpp = oppHits.find((h) => h.info.corralIdx === 0 && h.info.dir === 2 && h.info.mode === 'extend');
  assert.ok(hitOpp && hitOpp.info.need === 3, 'oppMaxLen[R]=0 must force (0,0) I4 to extend 3 squares down');
});

test('new Hard & Expert Corral rules (corralChunkSum, corralDiagShare, corralSameLineLink, corralEscape, corralReachCut, corralSameLineBreak)', () => {
  // 1. corralChunkSum (Hard, w=30): parity forces 1 square right when down & left only add {0, 2}
  //    5x5 vertices (4x4 squares): Inside 4 at (0,2):
  //    Left: (0,0)-(0,1) glued by E_OFF -> extra lengths {0, 2}
  //    Down: (1,2)-(2,2) glued by E_OFF, (3,2)=OUT -> extra lengths {0, 2}
  //    Right: (0,3) blank -> extra lengths {0, 1}
  //    Needs rem=3 -> parity forces Right (0,3) Inside!
  const Pcs = compile({ name: 'k_chunk', rows: 5, cols: 5, clues: [], corral: [{ r: 0, c: 2, n: 4 }] });
  const stCs = initialState(Pcs);
  stCs.face = new Uint8Array(16);
  stCs.face[3 * 4 + 2] = FACE_OUT;
  stCs.e[Pcs.faceEdges[(0 * 4 + 1) * 4 + 3]] = E_OFF; // between (0,0) and (0,1)
  stCs.e[Pcs.faceEdges[(1 * 4 + 2) * 4 + 2]] = E_OFF; // between (1,2) and (2,2)
  const csRule = RULES.find((r) => r.id === 'corralChunkSum');
  assert.ok(csRule && csRule.tier === 'Hard' && csRule.weight === 30);
  const csHits = csRule.find(Pcs, stCs);
  const csHit = csHits.find((h) => h.info.mode === 'extend' && h.info.dir === 1);
  assert.ok(csHit && csHit.info.isParity, 'corralChunkSum must detect parity extension right');
  assert.deepEqual(csHit.sets, [['f', 0 * 4 + 3, FACE_IN]]);
  const expCs = explainStep(Pcs, { rule: 'corralChunkSum', sets: csHit.sets, info: csHit.info }, stCs);
  assert.ok(expCs.text.includes('even number of squares'), `unexpected corralChunkSum text: ${expCs.text}`);

  // 2. corralDiagShare atMost1Ext (Hard, w=38): B=(0,1) is 2 -> can take at most one of {(0,0),(1,1)}.
  //    A=(1,0) is 4 with (2,0) blank, (3,0)=OUT (maxDown=1), (0,0) maxUp=1, (1,1) maxRight=2 (with (1,2) blank, (1,3)=OUT).
  //    Wait: maxUp=1, maxRight=2 -> totalMax = 1+1+2+1 = 5; without min(1,2)=1 -> tightMax = 4 -> needDown = 1!
  const Pds2 = compile({
    name: 'k_diag_ext',
    rows: 5,
    cols: 5,
    clues: [],
    corral: [{ r: 1, c: 0, n: 4 }, { r: 0, c: 1, n: 2 }],
  });
  const stDs2 = initialState(Pds2);
  stDs2.face = new Uint8Array(16);
  stDs2.face[3 * 4 + 0] = FACE_OUT;
  stDs2.face[1 * 4 + 3] = FACE_OUT;
  const ds2Hits = RULES.find((r) => r.id === 'corralDiagShare').find(Pds2, stDs2);
  const extHit = ds2Hits.find((h) => h.info.mode === 'atMost1Ext' && h.info.dir === 2);
  assert.ok(extHit, 'corralDiagShare must catch atMost1Ext down');
  assert.deepEqual(extHit.sets, [['f', 2 * 4 + 0, FACE_IN]]);
  const expDs2 = explainStep(Pds2, { rule: 'corralDiagShare', sets: extHit.sets, info: extHit.info }, stDs2);
  assert.ok(expDs2.text.includes('can take at most one of'), `unexpected diagShare ext text: ${expDs2.text}`);

  // 3. corralSameLineLink (Hard, w=54) & corralSameLineBreak (Expert, w=82):
  //    5x4 vertices (4x3 squares): col 1 has Inside 5 at (1,1) and Inside 5 at (2,1), both blocked right (col 2 = OUT).
  //    Left frontier squares (1,0) and (2,0) must match -> corralSameLineLink crosses out edge between (1,0) and (2,0)!
  //    Add Inside 2 at (3,0): making both (1,0) and (2,0) Inside gives (3,0) >= 3 -> corralSameLineBreak shades both OUT!
  const Psl = compile({
    name: 'k_sll',
    rows: 5,
    cols: 4,
    clues: [],
    corral: [{ r: 1, c: 1, n: 4 }, { r: 2, c: 1, n: 4 }, { r: 3, c: 0, n: 2 }],
  });
  const stSl = initialState(Psl);
  stSl.face = new Uint8Array(12);
  stSl.face[1 * 3 + 2] = FACE_OUT;
  stSl.face[2 * 3 + 2] = FACE_OUT;
  stSl.e[Psl.faceEdges[(1 * 3 + 1) * 4 + 2]] = E_OFF; // (1,1) sees (2,1)
  const sllRule = RULES.find((r) => r.id === 'corralSameLineLink');
  const slbRule = RULES.find((r) => r.id === 'corralSameLineBreak');
  assert.ok(sllRule && sllRule.tier === 'Hard' && sllRule.weight === 54);
  assert.ok(slbRule && slbRule.tier === 'Expert' && slbRule.weight === 82);
  const sllHits = sllRule.find(Psl, stSl);
  const eBetween = Psl.faceEdges[(1 * 3 + 0) * 4 + 2];
  assert.ok(sllHits.some((h) => h.sets[0][1] === eBetween && h.sets[0][2] === E_OFF), 'corralSameLineLink must cross out edge between (1,0) and (2,0)');
  const expSll = explainStep(Psl, { rule: 'corralSameLineLink', sets: sllHits[0].sets, info: sllHits[0].info }, stSl);
  assert.ok(expSll.text.includes('must add the same number of squares'), `unexpected sll text: ${expSll.text}`);

  const slbHits = slbRule.find(Psl, stSl);
  assert.ok(slbHits.length >= 1, 'corralSameLineBreak must shade both (1,0) and (2,0) Outside');
  const slbFaces = slbHits[0].sets.map(([, f]) => f).sort((a, b) => a - b);
  assert.deepEqual(slbFaces, [3, 6]);
  const expSlb = explainStep(Psl, { rule: 'corralSameLineBreak', sets: slbHits[0].sets, info: slbHits[0].info }, stSl);
  assert.ok(expSlb.text.includes('both-or-neither'), `unexpected slb text: ${expSlb.text}`);

  // 4. corralEscape (Expert, w=80): 5x4 vertices (4x3 squares), Inside 2 at (2,0) and Inside 2 at (0,2).
  //    Shade (2,2)=OUT, (3,2)=OUT, (1,2)=IN. If (2,0) extends down to (3,0), it hits 2 and caps (1,0)=OUT & (2,1)=OUT,
  //    splitting {(2,0),(3,0),(3,1)} from (0,2)/(1,2) -> (3,0) must be Outside!
  const Pesc = compile({
    name: 'k_esc',
    rows: 5,
    cols: 4,
    clues: [],
    corral: [{ r: 2, c: 0, n: 2 }, { r: 0, c: 2, n: 2 }],
  });
  const stEsc = initialState(Pesc);
  stEsc.face = new Uint8Array(12);
  stEsc.face[2 * 3 + 2] = FACE_OUT;
  stEsc.face[3 * 3 + 2] = FACE_OUT;
  const escRule = RULES.find((r) => r.id === 'corralEscape');
  assert.ok(escRule && escRule.tier === 'Expert' && escRule.weight === 80);
  const escHits = escRule.find(Pesc, stEsc);
  const escHit = escHits.find((h) => h.info.f0 === 3 * 3 + 0 && h.info.reason === 'splitIn');
  assert.ok(escHit, 'corralEscape must force (3,0) Outside to avoid splitting Inside');
  assert.deepEqual(escHit.sets, [['f', 3 * 3 + 0, FACE_OUT]]);
  const expEsc = explainStep(Pesc, { rule: 'corralEscape', sets: escHit.sets, info: escHit.info }, stEsc);
  assert.ok(expEsc.text.includes('splits Inside') && expEsc.faces.problem.length >= 2);

  // 5. corralReachCut (Expert, w=81): 5x5 vertices (4x4 squares):
  //    Inside 2 at (3,0) (rem=1) and Inside 3 at (0,3).
  //    Block center: (1,1)=OUT, (2,1)=OUT, (1,2)=OUT, (2,2)=OUT, (3,2)=OUT.
  //    Actually simpler 2x4 corridor (3x5 vertices = 2x4 faces):
  //    Inside 2 at (1,0) and Inside 2 at (0,3).
  //    (1,0) cannot extend right past (1,1) into (1,2) (gives 3 > 2), so no Inside path can cross edge (1,1)|(1,2)!
  //    Therefore (0,1) and (0,2) are bottlenecks that must be Inside!
  const Prc = compile({
    name: 'k_rcut',
    rows: 3,
    cols: 5,
    clues: [],
    corral: [{ r: 1, c: 0, n: 2 }, { r: 0, c: 3, n: 2 }],
  });
  const stRc = initialState(Prc);
  stRc.face = new Uint8Array(8);
  const rcRule = RULES.find((r) => r.id === 'corralReachCut');
  assert.ok(rcRule && rcRule.tier === 'Expert' && rcRule.weight === 81);
  const rcHits = rcRule.find(Prc, stRc);
  assert.ok(rcHits.length >= 1, 'corralReachCut must detect overshoot-barrier bottleneck');
  const rcFaces = rcHits[0].sets.map(([, f]) => f).sort((a, b) => a - b);
  assert.ok(rcFaces.includes(1) && rcFaces.includes(2), `expected bottlenecks (0,1) and (0,2), got ${rcFaces}`);
  const expRc = explainStep(Prc, { rule: 'corralReachCut', sets: rcHits[0].sets, info: rcHits[0].info }, stRc);
  assert.ok(expRc.chain.length >= 1, 'corralReachCut explanation must expose dashed barrier edge(s) in chain');
  assert.ok(expRc.text.includes('dashed edge'), `unexpected reachCut text: ${expRc.text}`);
});

test('localized parity conflict highlights offending square in badFaces without turning distant Corral clues red', () => {
  // 5x5 vertices (4x4 squares): top-left I2 at (0,0), bottom-right I3 at (3,3), bottom-left Slitherlink 1 at (3,0)
  const P = compile({
    name: 'kr_local_par',
    rows: 5,
    cols: 5,
    clues: [],
    corral: [{ r: 0, c: 0, n: 2 }, { r: 3, c: 3, n: 3 }],
    slither: [{ r: 3, c: 0, n: 1 }],
  });
  const m = emptyMarks(P);
  // Valid border lines on both Corral clues (puts both in extCid)
  m.edges[edgeBetween(P, 0, 1)] = 1; // top of I2
  m.edges[edgeBetween(P, 4 * 5 + 3, 4 * 5 + 4)] = 1; // bottom of I3
  // Contradiction at bottom-left Slitherlink 1 (face r=3,c=0 = face 12): line on bottom border + Auto-X on left border
  m.edges[edgeBetween(P, 4 * 5 + 0, 4 * 5 + 1)] = 1;
  reconcileAutoX(P, m, true, { useShade: true });

  const info = analyseBoard(P, m, { solved: false, autoX: true, autoShade: true });
  assert.deepEqual(info.corralState, ['', ''], 'innocent Corral clues in extCid must not turn red');
  assert.deepEqual([...info.badFaces], [12], 'only the directly conflicted bottom-left square must be flagged in badFaces');

  // Board renders .face-bad on the unshaded conflicted square (bypassing grace delay via _graceNow)
  const fakeEl = { innerHTML: '', addEventListener() {} };
  const b = new Board(fakeEl, {});
  b.setPuzzle(P);
  b._graceNow = true;
  b.render(m, info);
  assert.match(fakeEl.innerHTML, /class="face-bad"/, 'unshaded conflicted square must render .face-bad outline');

  // If top-left I2 actually violates EXT (X on top border), ONLY I2 turns red while I3 stays clean
  m.edges[edgeBetween(P, 0, 1)] = 2;
  const info2 = analyseBoard(P, m, { solved: false, autoX: true, autoShade: true });
  assert.deepEqual(info2.corralState, ['bad', '']);
  assert.deepEqual([...info2.badFaces], [12]);
});

test('corralSeparate with mode: cap and connCap: true explains connected span cap instead of claiming separation', () => {
  const P = compile({
    name: 'kr_conncap_cap',
    rows: 5,
    cols: 5,
    clues: [],
    corral: [{ r: 0, c: 0, n: 4 }, { r: 0, c: 2, n: 3 }],
  });
  const x = P.corral[0].rays[1][1];
  const exp = explainStep(P, {
    rule: 'corralSeparate',
    tier: 'Medium',
    weight: 14,
    sets: [['e', x, E_ON]],
    info: { ci: 0, ci2: 1, face: P.corral[0].f, face2: P.corral[1].f, n: 4, n2: 3, dir: 1, blockDir: 1, axis: 'row', mode: 'cap', connCap: true },
  });
  assert.equal(exp.text.includes('must separate them'), false, `misleading separation copy: ${exp.text}`);
  assert.ok(exp.text.includes('caps'), `expected span-cap copy: ${exp.text}`);
});

test('shading-first Corral rules (corralExact, corralOvershoot tie-breaker, Outside amber highlights) and multi-solution soundness fuzz', () => {
  // 1. corralExact emits ALL blank squares across all open rays in one step
  const Pex = compile({
    name: 'k_exact',
    rows: 5,
    cols: 5,
    clues: [],
    corral: [{ r: 0, c: 0, n: 5, side: 'O' }],
  });
  const stEx = initialState(Pex);
  stEx.face = new Uint8Array(16);
  stEx.face[0 * 4 + 2] = FACE_IN; // blocks right ray at len 1 -> maxRight=1
  stEx.face[0 * 4 + 3] = FACE_IN;
  // down ray has max 3 -> totalMax = 1 + 1 + 3 = 5 === n!
  const exRule = RULES.find((r) => r.id === 'corralExact');
  const exHits = exRule.find(Pex, stEx);
  assert.equal(exHits.length, 1);
  assert.equal(exHits[0].sets.length, 4, 'corralExact must emit all 4 blank reachable squares');
  assert.ok(exHits[0].sets.every(([k, , v]) => k === 'f' && v === FACE_OUT));
  const expEx = explainStep(Pex, { rule: 'corralExact', sets: exHits[0].sets, info: exHits[0].info }, stEx);
  assert.ok(expEx.text.includes('Outside 5') && expEx.text.includes('only has 5 reachable squares left'));
  // Outside clue must highlight in amber `faces.out`, NEVER blue `faces.clue`!
  assert.ok(expEx.faces.out.includes(0) && !expEx.faces.clue.includes(0), 'Outside Corral clue must not be placed in blue faces.clue');

  // 2. corralOvershoot tie-breaker: closest distance first, then smallest clue number
  //    On 5x5 faces (6x6 verts), blank square f0 = (0,2):
  //    - Inside 3 at (0,0) sees (0,1) Inside? Set (0,1) Inside and (0,3)+(0,4) Inside -> dist 2, n=3 -> total 1+1+(1+2)=5 > 3
  //    - Inside 2 at (1,2) with (0,2) blank and (0,1)/(0,3) irrelevant? Put Inside 2 at (1,2) and (2,2) Inside? No, put (0,2) at dist 1 from (0,1)=I2!
  const Pov = compile({
    name: 'k_overshoot',
    rows: 5,
    cols: 6,
    clues: [],
    corral: [{ r: 0, c: 0, n: 5 }, { r: 1, c: 2, n: 2 }],
  });
  const stOv = initialState(Pov);
  stOv.face = new Uint8Array(20);
  // Make (0,2) overshoot BOTH clues:
  // - For 5 at (0,0): (0,1) IN, (0,3) IN, (0,4) IN, (1,0) IN, (2,0) IN -> min=4, jump at (0,2)=3 -> 7 > 5 (dist=2, n=5)
  // - For 2 at (1,2): (2,2) IN -> min=2? No, keep min=1, put (0,2) blank? Wait: put (1,2) as I3 with (0,2) blank & (0,2) isn't extending further up!
  // Put (0,0)=I4 (dist=2 to (0,2), (0,1) IN, (0,3)+(0,4) IN -> 1+1+3=5>4) and (0,4)=I3 (dist=2 to (0,2), (0,3) IN, (0,1)+(0,0) IN -> 1+1+3=5>3)!
  const Pov2 = compile({
    name: 'k_overshoot_tie',
    rows: 5,
    cols: 6,
    clues: [],
    corral: [{ r: 0, c: 0, n: 4 }, { r: 0, c: 4, n: 3 }],
  });
  const stOv2 = initialState(Pov2);
  stOv2.face = new Uint8Array(20);
  stOv2.face[0 * 5 + 1] = FACE_IN;
  stOv2.face[0 * 5 + 3] = FACE_IN;
  const ovRule = RULES.find((r) => r.id === 'corralOvershoot');
  const ovHits = ovRule.find(Pov2, stOv2);
  const f0Hit = ovHits.find((h) => h.info.f0 === 2);
  assert.ok(f0Hit, 'expected corralOvershoot on (0,2)');
  assert.equal(f0Hit.info.n, 3, 'tied at dist=2, corralOvershoot must prefer smaller clue number (3 over 4)');
  assert.deepEqual(f0Hit.sets, [['f', 2, FACE_OUT]]);
  const expOv = explainStep(Pov2, { rule: 'corralOvershoot', sets: f0Hit.sets, info: f0Hit.info }, stOv2);
  assert.ok(expOv.text.includes('①') && expOv.text.includes('see too many squares'), `unexpected overshoot text: ${expOv.text}`);

  // 3. Multi-solution soundness fuzz across 120 random boards (Inside, Outside, In/Out, Gray, +Slitherlink, +Masyu):
  //    Verify EVERY deduction made by our new rules agrees with ALL solutions returned by exact solve()!
  const rng = makeRng(20261226);
  const checkRules = [
    'faceBorder', 'corralEdge', 'corralExact', 'corralBound', 'corralOvershoot',
    'corralGraySide', 'corralGrayCommon', 'corralSameLine', 'shadePocket', 'corralSeparate', 'corralAxisCap',
    'corralChunkSum', 'corralDiagShare', 'corralSameLineLink', 'corralEscape', 'corralReachCut', 'corralSameLineBreak',
    'shadePocketWall', 'shadeConnect',
  ].map((id) => RULES.find((r) => r.id === id));
  const hitCounts = new Map();
  let multiSolBoards = 0;

  for (let t = 0; t < 160; t++) {
    const rows = 5, cols = 5;
    const loop = randomLoop(rows, cols, rng, { targetFill: 0.5, steps: 120 });
    if (!loop) continue;
    const fr = rows - 1, fc = cols - 1;
    const solFaces = facesFromSolvedLoop(compile({ rows, cols, clues: [] }), loop.edges);
    const mode = t % 5; // 0: Inside, 1: Outside, 2: In/Out, 3: Gray, 4: +Masyu
    const cands = [];
    for (let r = 0; r < fr; r++) {
      for (let c = 0; c < fc; c++) {
        const f = r * fc + c;
        const sideCol = solFaces[f];
        if (mode === 0 && sideCol !== FACE_IN) continue;
        if (mode === 1 && sideCol !== FACE_OUT) continue;
        let vis = 1;
        for (let d = 0; d < 4; d++) {
          let rr = r + [-1, 0, 1, 0][d], cc = c + [0, 1, 0, -1][d];
          while (rr >= 0 && rr < fr && cc >= 0 && cc < fc && solFaces[rr * fc + cc] === sideCol) {
            vis++;
            rr += [-1, 0, 1, 0][d];
            cc += [0, 1, 0, -1][d];
          }
        }
        const side = mode === 3
          ? (rng() < 0.5 ? 'G' : (sideCol === FACE_OUT ? 'O' : 'I'))
          : (sideCol === FACE_OUT ? 'O' : 'I');
        cands.push({ r, c, n: vis, ...(side !== 'I' ? { side } : {}) });
      }
    }
    if (cands.length < 3) continue;
    for (let i = cands.length - 1; i > 0; i--) {
      const j = (rng() * (i + 1)) | 0;
      [cands[i], cands[j]] = [cands[j], cands[i]];
    }
    const corral = cands.slice(0, Math.min(cands.length, 3 + ((rng() * 4) | 0)));
    const clues = [];
    if (mode === 4) {
      const r = 1 + ((rng() * 3) | 0), c = 1 + ((rng() * 3) | 0);
      const deg = [0, 1, 2, 3].filter((d) => {
        const nr = r + [-1, 0, 1, 0][d], nc = c + [0, 1, 0, -1][d];
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) return false;
        const ex = d === 0 ? 2 * (nr * cols + nc) + 1 : d === 1 ? 2 * (r * cols + c) : d === 2 ? 2 * (r * cols + c) + 1 : 2 * (nr * cols + nc);
        return loop.edges[ex] === E_ON;
      });
      if (deg.length === 2) {
        const straight = (deg[0] ^ 2) === deg[1];
        if (straight) clues.push({ r, c, t: 'W' });
      }
    }
    const P = compile({ name: `mfuzz_${t}`, rows, cols, clues, corral });
    const exact = solve(P, { limit: 40, maxNodes: 8000 });
    if (exact.exceeded || exact.count < 1) continue;
    if (exact.count > 1) multiSolBoards++;
    const allSolFaces = exact.solutions.map((s) => facesFromSolvedLoop(P, s.e));

    // Advance state through valid deductions and test every rule on each board snapshot
    const st = initialState(P);
    st.face = new Uint8Array(fr * fc);
    for (let step = 0; step < 30; step++) {
      let progressed = false;
      for (const rule of checkRules) {
        const hits = rule.find(P, st, {});
        for (const h of hits) {
          hitCounts.set(rule.id, (hitCounts.get(rule.id) || 0) + 1);
          for (const [kind, idx, val] of h.sets) {
            for (let si = 0; si < exact.solutions.length; si++) {
              if (kind === 'e') {
                assert.equal(val, exact.solutions[si].e[idx], `UNSOUND ${rule.id} edge ${idx} on mfuzz_${t} (sol ${si}/${exact.count})`);
              } else if (kind === 'f') {
                assert.equal(val, allSolFaces[si][idx], `UNSOUND ${rule.id} face ${idx} on mfuzz_${t} (sol ${si}/${exact.count})`);
              }
            }
          }
        }
        if (hits.length && !progressed) {
          for (const [kind, idx, val] of hits[0].sets) {
            if (kind === 'e') st.e[idx] = val;
            else if (kind === 'f') st.face[idx] = val;
          }
          progressed = true;
        }
      }
      if (!progressed) break;
    }
  }
  assert.ok(multiSolBoards >= 30, `expected >= 30 multi-solution boards in soundness fuzz, got ${multiSolBoards}`);
  for (const id of ['faceBorder', 'corralExact', 'corralBound', 'corralOvershoot', 'corralGraySide', 'corralSameLine', 'shadePocket', 'corralSeparate']) {
    assert.ok((hitCounts.get(id) || 0) >= 1, `expected ${id} to fire in soundness fuzz`);
  }
});

test('Outside/Gray Corral explanations, nudge spoiler guard, hole expansion, and dual-blocker attribution', () => {
  // 1b. Outside Corral Stage-1 nudge must not leak target edge endpoints into nudgeRoles.focus
  const Pout = compile({ name: 'k_out_nudge', rows: 5, cols: 5, clues: [], corral: [{ r: 0, c: 1, n: 2, side: 'O' }] });
  const stOut = initialState(Pout);
  stOut.face = new Uint8Array(16);
  stOut.face[1] = FACE_OUT;
  stOut.face[2] = FACE_OUT;
  const bHits = RULES.find((r) => r.id === 'corralBound').find(Pout, stOut);
  const capHit = bHits.find((h) => h.info.mode === 'exactCap');
  assert.ok(capHit);
  const expOut = explainStep(Pout, { rule: 'corralBound', sets: capHit.sets, info: capHit.info }, stOut);
  assert.deepEqual(expOut.nudgeRoles.focus, [], 'Outside Corral exactCap nudge must not spoil target edge endpoints');

  // 1c. Corral shading rules expand 4-face interior void holes (Castle Wall / Swiss cheese) + faceBorder explain expands holes
  const Phole = compile({
    name: 'k_cw_hole_ov',
    rows: 6,
    cols: 6,
    clues: [],
    castle: [{ r: 2, c: 2, wall: 'G', dir: '', n: -1 }],
    corral: [{ r: 2, c: 4, n: 3 }],
  });
  const stHole = initialState(Phole);
  stHole.face = new Uint8Array(25);
  stHole.face[2 * 5 + 3] = FACE_IN;
  const ovHits = RULES.find((r) => r.id === 'corralOvershoot').find(Phole, stHole);
  assert.equal(ovHits.length, 1);
  const holeFaces = ovHits[0].sets.map(([, f]) => f).sort((a, b) => a - b);
  assert.deepEqual(holeFaces, [6, 7, 11, 12], 'corralOvershoot must shade all 4 quadrants of a Castle Wall interior hole');

  const stFbHole = initialState(Phole);
  stFbHole.face = new Uint8Array(25);
  for (const hf of [6, 7, 11, 12]) stFbHole.face[hf] = FACE_IN;
  stFbHole.face[13] = FACE_OUT;
  const fbHits = RULES.find((r) => r.id === 'faceBorder').find(Phole, stFbHole);
  const fbHit = fbHits.find((h) => (h.info.fA === 6 && h.info.fB === 13) || (h.info.fA === 13 && h.info.fB === 6));
  assert.ok(fbHit);
  const expFb = explainStep(Phole, { rule: 'faceBorder', sets: fbHit.sets, info: fbHit.info }, stFbHole);
  assert.deepEqual([...expFb.faces.in].sort((a, b) => a - b), [6, 7, 11, 12], 'faceBorder explain must expand interior void holes');

  // 1d. describeCorralChainStep, describeBroke, describeCloseTarget, and corralFaces on Outside/Gray clues
  const Pout2 = compile({
    name: 'k_out_meta',
    rows: 5,
    cols: 5,
    clues: [],
    corral: [{ r: 0, c: 0, n: 2, side: 'O' }, { r: 0, c: 1, n: 3, side: 'I' }],
  });
  const chainDesc = corralVariant.describeChainStep(Pout2, {
    rule: 'corralEdge',
    info: { corralIdx: 0, corralIdx2: -1, face: 0, val: E_OFF },
  }, { faceName, edgeName });
  assert.ok(!chainDesc.includes('adjacent') && !chainDesc.includes('1–2'), `bad Outside border chain step: ${chainDesc}`);

  const brokeOut = corralVariant.describeBroke(Pout2, { kind: 'corralOutside', corralIdx: 0, face: 0, n: 2 }, { faceName });
  assert.ok(brokeOut.text.includes('inside'), `Outside clue broke text should say inside: ${brokeOut.text}`);
  const brokeSplit = corralVariant.describeBroke(Pout2, { kind: 'corralSplit', corralIdx: 0, face: 0, face2: 1 }, { faceName });
  assert.ok(brokeSplit.text.includes('no loop fence separates opposite-side'), `unexpected opposite-side split broke text: ${brokeSplit.text}`);

  const closeTarget = corralVariant.describeCloseTarget(Pout2, { corralIdx: 0 }, { faceName });
  assert.ok(closeTarget.faces.out.includes(0) && !closeTarget.faces.clue.includes(0), 'Outside closeTarget must not use blue faces.clue');

  // Gray clue resolved Outside via info.wantCol when st.face[f] === 0 must highlight amber, not blue
  const Pgray = compile({ name: 'k_gray_col', rows: 5, cols: 5, clues: [], corral: [{ r: 0, c: 0, n: 2, side: 'G' }] });
  const stGray = initialState(Pgray);
  stGray.face = new Uint8Array(16); // st.face[0] === 0
  const expGray = explainStep(Pgray, {
    rule: 'corralExact',
    sets: [['f', 1, FACE_OUT]],
    info: { corralIdx: 0, face: 0, n: 2, wantCol: FACE_OUT, count: 1 },
  }, stGray);
  assert.ok(expGray.faces.out.includes(0) && !expGray.faces.clue.includes(0), 'Gray clue with info.wantCol=FACE_OUT must highlight amber');

  // Dual-blocker attribution in findCorralSeparate: both blockers are jointly needed for need=3 down
  // 5x8 vertices (4x7 faces): row 0 has 2 at (0,1), 5 at (0,3), 3 at (0,6).
  //   - totalMax for 5 at (0,3) = 1 + 3 (L) + 3 (R) + 3 (D) = 10
  //   - posBlocker alone (R: 3->1, saves 2): 10 - 2 = 8 -> needDown = 5 - (8 - 3) = 0
  //   - negBlocker alone (L: 3->0, saves 3): 10 - 3 = 7 -> needDown = 5 - (7 - 3) = 1
  //   - Both together (saves 5): tightTotalMax = 5 -> needDown = 3 (both blockers required!)
  const Pdual = compile({
    name: 'k_sep_dual',
    rows: 5,
    cols: 8,
    clues: [],
    corral: [{ r: 0, c: 1, n: 2 }, { r: 0, c: 3, n: 5 }, { r: 0, c: 6, n: 3 }],
  });
  const stDual = initialState(Pdual);
  stDual.face = new Uint8Array(28);
  const sepHits = RULES.find((r) => r.id === 'corralSeparate').find(Pdual, stDual);
  const downHit = sepHits.find((h) => h.info.corralIdx === 1 && h.info.mode === 'extend' && h.info.dir === 2);
  assert.ok(downHit, 'expected corralSeparate down extension on 5 at (0,3)');
  assert.equal(downHit.info.need, 3);
  assert.equal(downHit.info.corralIdx2, 0, 'stronger blocker (negBlocker idx 0) should be primary');
  assert.equal(downHit.info.corralIdx3, 2, 'second required blocker (posBlocker idx 2) should be recorded in corralIdx3');
  const expDual = explainStep(Pdual, { rule: 'corralSeparate', sets: downHit.sets, info: downHit.info }, stDual);
  assert.equal(expDual.faces.clue.length, 3, 'dual-blocker corralSeparate hint must highlight all 3 clues');

  // 1e. _krAnchorF includes P.inout anchors & scanWallCapCorral recognizes resolved Gray Inside clues
  const Pio = compile({
    name: 'k_io_anc',
    rows: 5,
    cols: 5,
    clues: [],
    corral: [{ r: 0, c: 0, n: 4 }],
    inout: [{ r: 0, c: 1, side: 'O' }],
  });
  assert.ok(Pio._krAnchorF.includes(1), 'compileCorral _krAnchorF must include P.inout anchors');

  const PwcGray = compile({
    name: 'k_wc_gray',
    rows: 4,
    cols: 4,
    clues: [],
    corral: [{ r: 0, c: 0, n: 4, side: 'G' }],
  });
  const stWcGray = initialState(PwcGray);
  stWcGray.face = new Uint8Array(9);
  stWcGray.face[0] = FACE_IN; // resolved Gray clue Inside
  // Draw left border (0,0)-(1,0) ON so vertex (0,0) has deg 1 -> wait: (0,0) only has top & left, so top is forced.
  // Instead draw (0,1)-(1,1) ON (deg 1 at (0,1)); vertex (0,1) has top-of-(0,0) (0,0)-(0,1) and (0,1)-(0,2) unknown.
  // Drawing (0,1)-(0,2) finishes deg 2 at (0,1), crossing out top border (0,0)-(0,1) of the resolved-Inside Gray clue!
  stWcGray.e[PwcGray.ed[1 * 4 + 2]] = E_ON; // (0,1)-(1,1)
  const wcHits = RULES.find((r) => r.id === 'corralWallCap').find(PwcGray, stWcGray);
  const topRight = PwcGray.ed[1 * 4 + 1]; // (0,1)-(0,2)
  assert.ok(
    wcHits.some((h) => h.info.mode === 'border' && h.sets.some(([, x, v]) => x === topRight && v === E_OFF)),
    'corralWallCap must catch border violation on a Gray Corral clue resolved Inside in st.face',
  );
});

test('corralGrayCommon: extend, cap, and shade consensus + explanations and hole expansion', () => {
  const rule = RULES.find((r) => r.id === 'corralGrayCommon');
  assert.ok(rule && rule.tier === 'Medium', 'corralGrayCommon must be registered as a Medium rule');

  // 1. mode: 'extend' — 5x5 vertices (4x4 faces), gray 4 at (1,1):
  //    Up (0,1) is FACE_IN, Left (1,0) is FACE_OUT, Down (2,1) is blank, (3,1) is blank,
  //    Right (1,2) is blank, (1,3) is blank.
  //    Let's put Up=(0,1) FACE_IN, Down=(2,1) FACE_OUT, Left=(1,0) E_ON (blocked):
  //      If IN:  Up max=1, Down max=0, Left max=0, Right max=2 -> totalMax=4 -> needRight = 2!
  //      If OUT: Up max=0, Down max=2, Left max=0, Right max=2 -> totalMax=5 -> needRight = 1!
  //    Common right extension = min(2, 1) = 1 -> edge between (1,1) and (1,2) must be E_OFF!
  const Pext = compile({ name: 'k_gc_ext', rows: 5, cols: 5, clues: [], corral: [{ r: 1, c: 1, n: 4, side: 'G' }] });
  const stExt = initialState(Pext);
  stExt.face = new Uint8Array(16);
  stExt.face[0 * 4 + 1] = FACE_IN;
  stExt.face[2 * 4 + 1] = FACE_OUT;
  stExt.e[Pext.faceEdges[(1 * 4 + 1) * 4 + 3]] = E_ON; // block left of (1,1)
  const extHits = rule.find(Pext, stExt);
  const extHit = extHits.find((h) => h.info.mode === 'extend' && h.info.dir === 1);
  assert.ok(extHit, 'expected corralGrayCommon extend hit right');
  assert.equal(extHit.info.needIn, 2);
  assert.equal(extHit.info.needOut, 1);
  assert.equal(extHit.info.commonNeed, 1);
  assert.deepEqual(extHit.sets, [['e', Pext.corral[0].rays[1][0], E_OFF]]);
  const expExt = explainStep(Pext, { rule: 'corralGrayCommon', sets: extHit.sets, info: extHit.info }, stExt);
  assert.ok(expExt.text.includes('if Inside') && expExt.text.includes('if Outside'), `unexpected extend copy: ${expExt.text}`);
  assert.deepEqual(expExt.faces.focus, [1 * 4 + 1]);

  // 2. mode: 'cap' — 5x5 vertices (4x4 faces), gray 2 at (1,1):
  //    Up (0,1)=FACE_IN (so if IN, min=2 -> exactCap on Right!),
  //    Left (1,0)=FACE_OUT (so if OUT, min=2 -> exactCap on Right!).
  //    Both IN and OUT cap Right edge (1,1)-(1,2) with E_ON!
  const Pcap = compile({ name: 'k_gc_cap', rows: 5, cols: 5, clues: [], corral: [{ r: 1, c: 1, n: 2, side: 'G' }] });
  const stCap = initialState(Pcap);
  stCap.face = new Uint8Array(16);
  stCap.face[0 * 4 + 1] = FACE_IN;
  stCap.face[1 * 4 + 0] = FACE_OUT;
  const capHits = rule.find(Pcap, stCap);
  const capHit = capHits.find((h) => h.info.mode === 'cap' && h.info.dir === 1);
  assert.ok(capHit, 'expected corralGrayCommon cap hit right');
  assert.deepEqual(capHit.sets, [['e', Pcap.corral[0].rays[1][0], E_ON]]);
  const expCap = explainStep(Pcap, { rule: 'corralGrayCommon', sets: capHit.sets, info: capHit.info }, stCap);
  assert.ok(expCap.text.includes('already sees 2') && expCap.text.includes('close off'), `unexpected cap copy: ${expCap.text}`);

  // 3. mode: 'shade' (Extend vs. Overshoot -> same face color) — 5x5 vertices (4x4 faces), gray 3 at (0,0):
  //    Right: (0,1)=blank, (0,2)=FACE_OUT, (0,3)=FACE_OUT (block of 2 OUT squares).
  //    Down:  (1,0)=FACE_OUT, (2,0)=blank, (3,0)=blank.
  //    Check IN:  Right max=1 (stops at (0,2) OUT), Down max=0 (stops at (1,0) OUT) -> wait, totalMax=2 < 3 (invalid).
  //    Give (0,0) room Down for IN: put (1,0)=blank, (2,0)=FACE_IN, (3,0)=FACE_OUT; and Right (0,1)=blank, (0,2)=FACE_OUT, (0,3)=FACE_OUT.
  //    Better: gray 3 at (1,0) on 5x5 (4x4 faces):
  //      Up=(0,0) FACE_OUT (1 square), Left=wall.
  //      Right: (1,1)=blank, (1,2)=FACE_IN, (1,3)=FACE_OUT.
  //      Down:  (2,0)=blank, (3,0)=FACE_OUT.
  //      Check IN:  Up max=0, Down max=1, Right max=2 -> totalMax = 1+0+1+2 = 4 -> needRight = 3 - (4 - 2) = 1 -> (1,1) = FACE_IN!
  //                 (Wait: jumpRight under IN: (1,1) connects to (1,2) FACE_IN -> jump=2, totalMin=1, 1+2=3 <= 3, ok!)
  //      Check OUT: Up min=1 (0,0 OUT), Right max=1 (stops at (1,2) IN), Down max=2 -> totalMin=2, totalMax=5.
  //                 Wait: to force OUT to overshoot on Right (1,1), make (0,0) & (2,0) already OUT:
  //      Gray 3 at (1,0) with Up=(0,0) FACE_OUT, Down=(2,0) FACE_OUT, (3,0)=FACE_IN, Right=(1,1) blank, (1,2)=FACE_IN, (1,3)=FACE_IN:
  //        If IN:  Up max=0, Down max=0, Right max=3 -> totalMax=4 -> needRight = 3 - (4-3) = 2 -> (1,1) = FACE_IN!
  //        If OUT: Up min=1, Down min=1, Right max=1 -> totalMin=3 (already 3!) -> exactCap on Right -> (1,1) = FACE_IN!
  //      Either way, (1,1) MUST be FACE_IN!
  const Psh = compile({ name: 'k_gc_shade', rows: 5, cols: 5, clues: [], corral: [{ r: 1, c: 0, n: 3, side: 'G' }] });
  const stSh = initialState(Psh);
  stSh.face = new Uint8Array(16);
  stSh.face[0 * 4 + 0] = FACE_OUT;
  stSh.face[2 * 4 + 0] = FACE_OUT;
  stSh.face[3 * 4 + 0] = FACE_IN;
  stSh.face[1 * 4 + 2] = FACE_IN;
  stSh.face[1 * 4 + 3] = FACE_IN;
  const shHits = rule.find(Psh, stSh);
  const shHit = shHits.find((h) => h.info.mode === 'shade' && h.info.f0 === 1 * 4 + 1);
  assert.ok(shHit, 'expected corralGrayCommon shade hit on (1,1)');
  assert.equal(shHit.info.wantCol, FACE_IN);
  assert.deepEqual(shHit.sets, [['f', 1 * 4 + 1, FACE_IN]]);
  const expSh = explainStep(Psh, { rule: 'corralGrayCommon', sets: shHit.sets, info: shHit.info }, stSh);
  assert.ok(expSh.text.includes('Whether the gray 3') && expSh.text.includes('must be Inside'), `unexpected shade copy: ${expSh.text}`);
  assert.deepEqual(expSh.faces.focus, [1 * 4 + 0]);

  // 4. Castle Wall interior void hole expansion on mode: 'shade'
  //    6x6 vertices (5x5 faces): gray Castle Wall tile at vertex (2,2) -> 4-face hole {(1,1),(1,2),(2,1),(2,2)}.
  //    Gray Corral 3 at (1,0): Up=(0,0) FACE_OUT, Down=(2,0) FACE_OUT, (3,0)=FACE_IN,
  //    Right ray faces: (1,1) [hole], (1,2) [same hole], (1,3)=FACE_IN, (1,4)=FACE_OUT.
  //    If IN:  Up max=0, Down max=0, Right max=3 -> totalMax=4 -> needRight=2 -> (1,1) = FACE_IN!
  //    If OUT: Up min=1, Down min=1 -> totalMin=3 -> exactCap at (1,1) -> (1,1) = FACE_IN!
  //    Must expand all 4 quadrants of the Castle Wall hole!
  const Ph = compile({
    name: 'k_gc_hole',
    rows: 6,
    cols: 6,
    clues: [],
    castle: [{ r: 2, c: 2, wall: 'G', dir: '', n: -1 }],
    corral: [{ r: 1, c: 0, n: 3, side: 'G' }],
  });
  const stH = initialState(Ph);
  stH.face = new Uint8Array(25);
  stH.face[0 * 5 + 0] = FACE_OUT;
  stH.face[2 * 5 + 0] = FACE_OUT;
  stH.face[3 * 5 + 0] = FACE_IN;
  stH.face[1 * 5 + 3] = FACE_IN;
  stH.face[1 * 5 + 4] = FACE_OUT;
  const hHits = rule.find(Ph, stH);
  const hHit = hHits.find((h) => h.info.mode === 'shade' && h.info.f0 === 1 * 5 + 1);
  assert.ok(hHit, 'expected corralGrayCommon shade hit on Castle Wall hole face (1,1)');
  const shadedFaces = hHit.sets.map(([, f]) => f).sort((a, b) => a - b);
  assert.deepEqual(shadedFaces, [6, 7, 11, 12], 'corralGrayCommon shade must expand all 4 quadrants of an interior void hole');
});

test('corralCapStarve fires on forced-cap starvation/overshoot and explains cleanly', () => {
  const rule = RULES.find((r) => r.id === 'corralCapStarve');
  assert.ok(rule && rule.tier === 'Expert' && rule.weight === 82);

  // 5x5 vertices (4x4 faces):
  // Clue A: Corral 3 at (1,0). Up=(0,0) FACE_OUT, Left=border, Down=(2,0) FACE_OUT.
  //   Wait: if we want extending A right to (1,1) to cap (1,2) and starve Clue B:
  //   Clue A: Corral 2 at (0,0) on 5x5 vertices (4x4 faces), with Down=(1,0) blank, Right=(0,1) blank.
  //   If A extends right to (0,1), then A already has totalMin=2 -> forces caps at (0,2) [far end] AND (1,0) [down]!
  //   Put Clue B: Corral 3 at (2,0) with Left=wall, Right=(2,1) FACE_OUT, Down=(3,0) blank (1 square), Up=(1,0) blank & (0,0) A.
  //   Normally B can reach Up (1,0)+(0,0) + Down (3,0) -> max=4 >= 3.
  //   If A extends right to (0,1), A caps (1,0) -> B's Up becomes 0 -> B's totalMax = 1 (self) + 1 (down) = 2 < 3 (starved)!
  //   So A cannot extend right -> (0,1) must be FACE_OUT (and edge between (0,0) and (0,1) = E_ON)!
  const P = compile({
    name: 'k_cap_starve',
    rows: 5,
    cols: 5,
    clues: [],
    corral: [
      { r: 0, c: 0, n: 2 },
      { r: 2, c: 0, n: 3 },
    ],
  });
  const st = initialState(P);
  st.face = new Uint8Array(16);
  st.face[0 * 4 + 0] = FACE_IN;
  st.face[2 * 4 + 0] = FACE_IN;
  st.face[2 * 4 + 1] = FACE_OUT;
  st.face[1 * 4 + 1] = FACE_OUT;
  st.face[3 * 4 + 1] = FACE_OUT;
  const hits = rule.find(P, st);
  const hit = hits.find((h) => h.info.face === 0 && h.info.brokeFace === 8 && h.info.brokeKind === 'starve');
  assert.ok(hit, 'expected corralCapStarve starve hit when extending 2 at (0,0) right caps (1,0) and starves 3 at (2,0)');
  assert.ok(hit.sets.some(([k, f, v]) => k === 'f' && f === 1 && v === FACE_OUT), 'must shade (0,1) Outside');
  const exp = explainStep(P, { rule: 'corralCapStarve', sets: hit.sets, info: hit.info }, st);
  assert.ok(exp.text.includes('at most 2 reachable squares (< 3)'), `unexpected starve copy: ${exp.text}`);
  assert.deepEqual(exp.faces.clue, [0, 8]);
  assert.deepEqual(exp.faces.problem, [4]);

  // Overshoot mode (same board: extending 3 at (2,0) up into (1,0) makes 2 at (0,0) see 3 > 2):
  const oHit = hits.find((h) => h.info.face === 8 && h.info.brokeFace === 0 && h.info.brokeKind === 'over');
  assert.ok(oHit, 'expected corralCapStarve overshoot hit when extending 3 at (2,0) up pushes 2 at (0,0) past 2');
  const expO = explainStep(P, { rule: 'corralCapStarve', sets: oHit.sets, info: oHit.info }, st);
  assert.ok(expO.text.includes('at least 3 squares (> 2)'), `unexpected overshoot copy: ${expO.text}`);
});

test('corralReachCut handles rem>=2 walled tunnels and X-linked blank domino super-nodes with reframed prose', () => {
  const rule = RULES.find((r) => r.id === 'corralReachCut');
  assert.ok(rule && rule.tier === 'Expert' && rule.weight === 81);

  // 1. rem >= 2 walled 1-wide straight tunnel:
  //    5x6 vertices (4x5 faces). Corral 3 at (0,0) (Inside, rem=2), other Inside anchor at (0,4).
  //    Row 0 has 2 blank walled squares (0,1) & (0,2) (walled below by (1,1)=(1,2)=FACE_OUT),
  //    then blank (0,3) opening down to (1,3), then (0,4)=FACE_IN.
  //    Non-tunnel Loop 1 cannot fire at (0,1)-(0,2) since 1+1 = 2 <= rem (2),
  //    so generalized rem>=2 tunnel Loop 2 cuts edge (0,2)-(0,3) (2+1 = 3 > 2),
  //    forcing (1,0) [face 5] Inside to keep (0,0) connected to (0,4).
  const Pt = compile({ name: 'k_rc_tunnel', rows: 5, cols: 6, clues: [], corral: [{ r: 0, c: 0, n: 3 }] });
  const stT = initialState(Pt);
  stT.face = new Uint8Array(20);
  stT.face[0 * 5 + 0] = FACE_IN;
  stT.face[0 * 5 + 4] = FACE_IN;
  stT.face[1 * 5 + 1] = FACE_OUT;
  stT.face[1 * 5 + 2] = FACE_OUT;
  const tHits = rule.find(Pt, stT);
  const tHit = tHits.find((h) => h.info.tunnel && h.sets.some(([k, f, v]) => k === 'f' && f === 5 && v === FACE_IN));
  assert.ok(tHit, 'corralReachCut must cut rem=2 walled tunnel and force (1,0) Inside');
  const expT = explainStep(Pt, { rule: 'corralReachCut', sets: tHit.sets, info: tHit.info }, stT);
  assert.ok(expT.text.includes('walled corridor') && !expT.text.includes('leaving only'), `tunnel prose: ${expT.text}`);
  assert.ok(!expT.nudge.includes('so '), `nudge should stay concise without giving away conclusion: ${expT.nudge}`);

  // 2. X-linked blank domino super-node bottleneck + reframed "If ① and ② were Outside..." prose:
  //    5x5 vertices (4x4 faces). Corral 2 at (0,0) (Inside), other Inside anchor at (3,3).
  //    Top ray of (0,0) right: (0,1) blank, (0,2) FACE_IN -> rem=1, barrier at edge (0,1)-(0,2).
  //    Actually put other Inside at (0,2) and (3,0)? Even simpler:
  //    (0,0) = Corral 2 (Inside), (0,2) = Inside, (1,2) = FACE_OUT, (2,2) = FACE_OUT.
  //    Below (0,0): (1,0) blank and (1,1) blank joined by E_OFF between (1,0) and (1,1)!
  //    Row 2: (2,0) = FACE_OUT, (2,1) = FACE_OUT -> Wait, we need (1,0)-(1,1) domino to separate (0,0) from (0,2)
  //    if we cut (0,1)-(0,2)!
  //    Make 4x4 faces:
  //      (0,0) = Corral 2 (Inside), (0,1) = blank, (0,2) = Inside, (0,3) = FACE_OUT
  //      (1,0) = blank, (1,1) = blank, E_OFF between (1,0) and (1,1)!
  //      (1,2) = blank, (1,3) = FACE_OUT
  //      (2,0) = FACE_OUT, (2,1) = FACE_OUT, (2,2) = FACE_OUT, (2,3) = FACE_OUT
  //    Check: without barrier (0,1)-(0,2), (0,0) connects to (0,2) via (0,1) (not through the domino).
  //    Wait: (0,0) -> (0,1) -> (1,1) -> (1,2) -> (0,2) ALSO goes through (1,1) of the domino!
  //    And (0,0) -> (1,0) -> (1,1) -> (1,2) -> (0,2) goes through the domino!
  //    Wait: if (1,1) alone is removed, (0,0) is ALREADY cut from (0,2) without needing the domino!
  //    To require the DOMINO (neither square alone disconnects, only BOTH together):
  //      Put TWO paths around the barrier: one through (1,0) -> (2,0) -> (2,1) -> (2,2) -> (1,2) -> (0,2),
  //      and one through (0,1) -> (1,1) -> (1,2) -> (0,2), with E_OFF joining (1,0) and (1,1)!
  //      Removing (1,0) alone leaves (0,0)-(0,1)-(1,1)-(1,2)-(0,2) open!
  //      Removing (1,1) alone leaves (0,0)-(1,0)-(2,0)-(2,1)-(2,2)-(1,2)-(0,2) open!
  //      Removing BOTH {(1,0), (1,1)} together disconnects (0,0) from (0,2) once (0,1)-(0,2) is cut!
  //    Make (0,0) = Corral 3 (rem=2) with (0,2) and (0,3) both Inside so right edge (0,1)-(0,2) is the SOLE cut edge (1+2=3 > 2)
  //    while down ray (1,0)-(2,0) stays <= 2 (not cut!).
  const Pd = compile({ name: 'k_rc_domino', rows: 5, cols: 5, clues: [], corral: [{ r: 0, c: 0, n: 3 }] });
  const stD = initialState(Pd);
  stD.face = new Uint8Array(16);
  stD.face[0 * 4 + 0] = FACE_IN;
  stD.face[0 * 4 + 2] = FACE_IN;
  stD.face[0 * 4 + 3] = FACE_IN;
  stD.face[1 * 4 + 3] = FACE_OUT;
  stD.face[2 * 4 + 3] = FACE_OUT;
  stD.face[3 * 4 + 0] = FACE_OUT;
  stD.face[3 * 4 + 1] = FACE_OUT;
  stD.face[3 * 4 + 2] = FACE_OUT;
  stD.face[3 * 4 + 3] = FACE_OUT;
  // Glue (1,0) [f=4] and (1,1) [f=5] with E_OFF on their shared right/left edge:
  stD.e[Pd.faceEdges[4 * 4 + 1]] = E_OFF;
  const dHits = rule.find(Pd, stD);
  const dHit = dHits.find((h) => h.info.linked && h.sets.some(([k, f, v]) => k === 'f' && f === 4 && v === FACE_IN)
    && h.sets.some(([k, f, v]) => k === 'f' && f === 5 && v === FACE_IN));
  assert.ok(dHit, 'corralReachCut must contract X-linked domino {(1,0),(1,1)} and force both Inside');
  const expD = explainStep(Pd, { rule: 'corralReachCut', sets: dHit.sets, info: dHit.info }, stD);
  assert.ok(expD.text.includes('were Outside') && expD.text.includes('both Inside'), `reframed prose: ${expD.text}`);
  assert.deepEqual(expD.faces.problem, [1, 2], 'must highlight nearF and farF across the cut edge');
});

test('imagineLocal Corral lookahead respects known Outside shading in st.face (CORRAL-7X7-EXPERT-046 regression)', () => {
  // Reproduces the old R4 state on CORRAL-7X7-EXPERT-046: C5-D6..C7-D8 are already FACE_OUT
  // with E_OFF edges between them. When imagineLocal tests C4-C5 = E_ON (which crosses C5-D5),
  // Corral lookahead must NOT treat C5-D6..C7-D8 as a +4 Inside jump on the 6 at C1-D2.
  const row = parseCsv(
    'name,rows,cols,clues,solution,rules,tier,score\n'
    + 'CORRAL-7X7-EXPERT-046,8,8,0:2:K6;1:1:K4;1:2:K6;2:2:K5;2:3:K5;3:6:K7;4:5:K5;5:0:K4;6:1:K4;6:3:K2;6:5:K5;6:6:K3,6c6aa96c53a95#555#6c3a95555##6c553aa9#553a96c3a95#3a9#69539#3aa939,corralReachCut,Expert,81\n',
  )[0];
  const P = compile(row);
  const res = rate(P, { recordTrace: true, without: ['corralReachCut', 'corralCapStarve', 'shadeConnectLinked'] });
  const step = res.steps.find((s) => s.rule === 'imagineLocal' && s.sets.some(([k, x, v]) => k === 'e' && edgeName(P, x) === 'C4–C5' && v === E_OFF));
  assert.ok(step, 'expected imagineLocal to cross out C4–C5 when Expert Corral rules are disabled');
  const bogus = step.info.steps.find((inner) => inner.rule === 'corralBound' && inner.info.face === 2 && inner.info.mode === 'overshootCap');
  assert.equal(bogus, undefined, 'imagineLocal must not falsely claim 6 at C1-D2 overshoots into already-Outside C5-D6..C7-D8');
});

test('face-aware Corral propagate and bestImagineCore pre-filter respect explicit st.face shading', () => {
  // 1. Direct propagate + captureCorralParityBase check:
  //    Corral clue 2 at (0,0) (Inside). Mark (0,1) Outside and (1,0) Outside in st.face only (no edges set).
  //    Both orthogonal exits from (0,0) are now blocked by Outside squares, so max visible is 1 < 2 -> contradiction!
  const P = compile({ name: 'kr_prop_face', rows: 4, cols: 4, clues: [], corral: [{ r: 0, c: 0, n: 2 }] });
  const st = initialState(P);
  st.face = new Uint8Array(9);
  st.face[0 * 3 + 1] = FACE_OUT;
  st.face[1 * 3 + 0] = FACE_OUT;
  assert.equal(propagate(P, st), false, 'propagate must detect Corral contradiction from explicit st.face shading');

  // 2. Real puzzle regression (CORRAL-7X7-EXPERT-465):
  //    Right after corralReachCut shades F4-G5 Inside (face-only), imagineChain must catch F6-F7=OFF
  //    directly instead of missing it in the pre-filter and falling back to an extra tryEdge step.
  const row = parseCsv(
    'name,rows,cols,clues,solution,rules,tier,score\n'
    + 'CORRAL-7X7-EXPERT-465,8,8,0:0:K3;0:5:K4;2:1:K4;2:3:K4;2:6:K3;3:0:K7;3:2:K10;5:5:K4;5:6:K4;6:3:K2,6aac#6c#3ac5#55##693c53c69##39#53aaac6a9###693ac###56aa9###39###,tryEdge,Expert,1084\n',
  )[0];
  const r = rate(compile(row));
  assert.equal(r.counts.tryEdge || 0, 1, `expected face-aware pre-filter to replace 1 tryEdge with imagineChain, got tryEdge=${r.counts.tryEdge}`);
});
