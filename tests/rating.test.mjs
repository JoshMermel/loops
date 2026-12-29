import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, parseCsv, solve, initialState, isSolved, decodeSolution, encodeSolution,
  E_ON, E_OFF, OFF, LOOP, WHITE, BLACK, FACE_IN, FACE_OUT,
} from '../js/logic.js';
import { RULES, rate, solvedByRules, nextStep, nextSteps, applySets, TIERS, detectSymmetries, findSymmetry } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import {
  findFaceBorder, findFaceShade, findShadePocket, findShadePocketWall, findFaceClue, findFaceSlither, findShadeConnect, findShadeConnectClue, buildFaceParity,
} from '../js/faceparity.js';
import { facesFromSolvedLoop } from '../js/marks.js';
import { classifyImagine } from '../js/imagine.js';

const root = fileURLToPath(new URL('..', import.meta.url));

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('RULES table structure matches expected schema', () => {
  assert.ok(RULES.length >= 20);
  for (const r of RULES) {
    assert.equal(r.name, r.id);
    assert.equal(r.cost, r.weight);
    assert.ok(TIERS.includes(r.tier), `bad tier for ${r.id}`);
    assert.ok(Number.isInteger(r.cost) && r.cost >= 1, `bad cost for ${r.id}`);
    assert.equal(typeof r.apply, 'function');
    assert.equal(typeof r.find, 'function');
  }
});

test('Beginner puzzle: 3x3 opposite black corners solves cleanly at Beginner', () => {
  const P = compile({ name: 'b3', rows: 3, cols: 3, clues: [{ r: 0, c: 0, t: 'B' }, { r: 2, c: 2, t: 'B' }] });
  const r = rate(P);
  assert.equal(r.solved, true);
  assert.equal(r.tier, 'Beginner');
  assert.ok(r.score > 0);
  assert.equal(isSolved(P, r.state.e), true);
  assert.equal(solvedByRules(P).solved, true);
});

test('threeWhites fires on three consecutive white circles', () => {
  // 4x5 board with 3 horizontal white circles in row 1 cols 1,2,3
  const P = compile({
    name: 'w3row', rows: 4, cols: 5,
    clues: [{ r: 1, c: 1, t: 'W' }, { r: 1, c: 2, t: 'W' }, { r: 1, c: 3, t: 'W' }],
  });
  const st = initialState(P);
  const step = nextSteps(P, st);
  assert.equal(step.rule, 'threeWhites');
  assert.equal(step.tier, 'Beginner');
  // Every firing edge for the three whites must be vertical ON, horizontal OFF
  const s2 = initialState(P);
  applySets(s2, step.firings[0].sets);
  for (const c of [1, 2, 3]) {
    const i = 1 * 5 + c;
    assert.equal(s2.e[P.ed[i * 4 + 0]], E_ON);
    assert.equal(s2.e[P.ed[i * 4 + 2]], E_ON);
    assert.equal(s2.e[P.ed[i * 4 + 1]], E_OFF);
    assert.equal(s2.e[P.ed[i * 4 + 3]], E_OFF);
  }
});

test('blackAdjacent fires on two touching black circles', () => {
  // 5x6 board so neither center black circle is within 1 cell of a border (avoids blackWall firing first)
  const P2 = compile({
    name: 'bb_mid6', rows: 5, cols: 6,
    clues: [{ r: 2, c: 2, t: 'B' }, { r: 2, c: 3, t: 'B' }],
  });
  const st2 = initialState(P2);
  const step = nextSteps(P2, st2);
  assert.equal(step.rule, 'blackAdjacent');
  assert.equal(step.tier, 'Beginner');
});

test('whiteMustTurn fires when one end of a white circle continues straight', () => {
  const P = compile({
    name: 'w_turn', rows: 5, cols: 5,
    clues: [{ r: 2, c: 2, t: 'W' }],
  });
  const st = initialState(P);
  // Draw horizontal through (2,2) and extend straight left to (2,0)
  st.e[P.ed[(2 * 5 + 2) * 4 + 3]] = E_ON;
  st.e[P.ed[(2 * 5 + 2) * 4 + 1]] = E_ON;
  st.e[P.ed[(2 * 5 + 1) * 4 + 3]] = E_ON;
  const step = nextSteps(P, st);
  assert.equal(step.rule, 'whiteMustTurn');
  assert.deepEqual(step.firings[0].sets, [['e', P.ed[(2 * 5 + 3) * 4 + 1], E_OFF]]);
});

test('soundness fuzz: every rule deduction matches the unique exact solution on random unique boards', () => {
  const rng = mulberry32(777);
  let checkedUnique = 0;
  let solvedCount = 0;
  const rulesSeen = new Set();

  // Sample random valid loops on 4x4, 5x5, 6x6 and place valid circles on them
  for (let attempt = 0; attempt < 900 && checkedUnique < 45; attempt++) {
    const rows = 4 + (attempt % 3); // 4, 5, 6
    const cols = 4 + ((attempt / 3 | 0) % 3);
    const empty = compile({ name: 'e', rows, cols, clues: [] });
    const solRes = solve(empty, { limit: 1, maxNodes: 2000, rng });
    if (solRes.count === 0) continue;
    const loopSt = solRes.solutions[0];
    // Find all cells that can legally hold a W or B circle on this loop
    const candidates = [];
    for (let i = 0; i < empty.N; i++) {
      const dirs = [];
      for (let d = 0; d < 4; d++) {
        const x = empty.ed[i * 4 + d];
        if (x >= 0 && loopSt.e[x] === E_ON) dirs.push(d);
      }
      if (dirs.length !== 2) continue;
      const straight = ((dirs[0] ^ dirs[1]) & 1) === 0;
      const ext0 = empty.ed2[i * 4 + dirs[0]], ext1 = empty.ed2[i * 4 + dirs[1]];
      const s0 = ext0 >= 0 && loopSt.e[ext0] === E_ON;
      const s1 = ext1 >= 0 && loopSt.e[ext1] === E_ON;
      if (straight && !(s0 && s1)) candidates.push({ r: (i / cols) | 0, c: i % cols, t: 'W' });
      else if (!straight && s0 && s1) candidates.push({ r: (i / cols) | 0, c: i % cols, t: 'B' });
    }
    if (candidates.length < 3) continue;
    // Shuffle and take a random subset (65%..100%)
    for (let k = candidates.length - 1; k > 0; k--) {
      const j = (rng() * (k + 1)) | 0;
      [candidates[k], candidates[j]] = [candidates[j], candidates[k]];
    }
    const take = Math.max(2, Math.floor(candidates.length * (0.65 + 0.35 * rng())));
    const clues = candidates.slice(0, take);
    const P = compile({ name: `fuzz_${attempt}`, rows, cols, clues });
    const exact = solve(P, { limit: 2, maxNodes: 30000 });
    if (exact.exceeded || exact.count !== 1) continue;
    checkedUnique++;
    const truth = exact.solutions[0];

    // Step through the human rater and verify EVERY single deduction agrees with `truth`!
    const truthFaces = facesFromSolvedLoop(P, truth.e);
    const r = rate(P);
    for (const s of r.steps) {
      rulesSeen.add(s.rule);
      for (const [kind, idx, val] of s.sets) {
        if (kind === 'e') {
          assert.equal(val, truth.e[idx], `UNSOUND edge deduction by ${s.rule} on ${P.name} edge ${idx}: deduced ${val}, truth ${truth.e[idx]}`);
        } else if (kind === 'f') {
          assert.equal(val, truthFaces[idx], `UNSOUND face deduction by ${s.rule} on ${P.name} face ${idx}: deduced ${val}, truth ${truthFaces[idx]}`);
        } else {
          assert.equal(val, truth.cell[idx], `UNSOUND cell deduction by ${s.rule} on ${P.name} cell ${idx}: deduced ${val}, truth ${truth.cell[idx]}`);
        }
      }
    }
    if (r.solved) {
      solvedCount++;
      assert.equal(encodeSolution(P, r.state), encodeSolution(P, truth));
    }
  }

  assert.ok(checkedUnique >= 30, `expected >= 30 unique random boards, got ${checkedUnique}`);
  assert.ok(solvedCount >= checkedUnique * 0.85, `expected rules to solve most small unique boards, solved ${solvedCount}/${checkedUnique}`);
  assert.ok(rulesSeen.size >= 8, `expected diverse rules to fire, saw: ${[...rulesSeen].join(', ')}`);
});

test('stuck puzzle scores Expert with UNDETERMINED penalty', () => {
  // Ambiguous board (multiple solutions): human rules cannot solve it, must return Expert + penalty
  const P = compile({ name: 'ambig', rows: 4, cols: 4, clues: [{ r: 1, c: 1, t: 'W' }] });
  const r = rate(P);
  assert.equal(r.solved, false);
  assert.equal(r.rules, 'unsolved');
  assert.equal(r.tier, 'Expert');
  assert.ok(r.score >= 100);
});

test('shadeConnect detects trapped-Outside and split-Inside face bottlenecks', () => {
  const Pout = compile({
    name: 'sc_out',
    rows: 4,
    cols: 5,
    clues: [],
    inout: [
      { r: 1, c: 1, side: 'O' },
      { r: 0, c: 1, side: 'I' }, { r: 1, c: 0, side: 'I' }, { r: 2, c: 1, side: 'I' },
      { r: 0, c: 2, side: 'I' }, { r: 2, c: 2, side: 'I' },
    ],
  });
  const hOut = findShadeConnect(Pout, initialState(Pout));
  assert.ok(hOut.length >= 1, 'expected shadeConnect outFace bottleneck at (1,2)');
  assert.equal(hOut[0].info.mode, 'outFace');
  assert.equal(hOut[0].info.face, 1 * 4 + 2);
  const eDoor = Pout.faceEdges[(1 * 4 + 1) * 4 + 1];
  assert.ok(hOut[0].sets.some(([k, idx, val]) => k === 'e' && idx === eDoor && val === E_OFF));

  const Pin = compile({
    name: 'sc_in',
    rows: 4,
    cols: 4,
    clues: [],
    inout: [
      { r: 1, c: 0, side: 'I' }, { r: 1, c: 2, side: 'I' },
      { r: 0, c: 1, side: 'O' }, { r: 2, c: 1, side: 'O' },
    ],
  });
  const hIn = findShadeConnect(Pin, initialState(Pin));
  assert.ok(hIn.length >= 1, 'expected shadeConnect inFace bottleneck at (1,1)');
  assert.equal(hIn[0].info.mode, 'inFace');
  assert.equal(hIn[0].info.face, 1 * 3 + 1);

  // Unanchored relative bottleneck (shadeConnectClue): 5x6 board (4x5 faces), zero border edges marked.
  // Pocket (1,1) has E_ON on U/L/D (linking (1,1) != (0,1),(1,0),(2,1)); E_OFF along (0,1)-(0,2)-(0,3) and E_ON on (0,3)-(1,3)
  // puts (1,1) and (1,3) on the SAME unanchored side with (1,2) as the sole passage out of (1,1).
  const Prel = compile({ name: 'sc_rel', rows: 5, cols: 6, clues: [] });
  const stRel = initialState(Prel);
  const fc = 5;
  stRel.e[Prel.faceEdges[(1 * fc + 1) * 4 + 0]] = E_ON;  // U of (1,1)
  stRel.e[Prel.faceEdges[(1 * fc + 1) * 4 + 3]] = E_ON;  // L of (1,1)
  stRel.e[Prel.faceEdges[(1 * fc + 1) * 4 + 2]] = E_ON;  // D of (1,1)
  stRel.e[Prel.faceEdges[(0 * fc + 1) * 4 + 1]] = E_OFF; // (0,1)-(0,2)
  stRel.e[Prel.faceEdges[(0 * fc + 2) * 4 + 1]] = E_OFF; // (0,2)-(0,3)
  stRel.e[Prel.faceEdges[(0 * fc + 3) * 4 + 2]] = E_ON;  // (0,3)-(1,3)
  assert.equal(findShadeConnect(Prel, stRel).length, 0, 'basic shadeConnect should not fire when unanchored');
  const hRel = findShadeConnectClue(Prel, stRel);
  const hitRel = hRel.find((h) => h.info.mode === 'relFace' && h.info.face === 1 * fc + 2);
  assert.ok(hitRel, 'expected shadeConnectClue relFace bottleneck at (1,2)');
  const eDoorRel = Prel.faceEdges[(1 * fc + 1) * 4 + 1];
  assert.ok(hitRel.sets.some(([k, idx, val]) => k === 'e' && idx === eDoorRel && val === E_OFF));
  const expRel = explainStep(Prel, { rule: 'shadeConnectClue', sets: hitRel.sets, info: hitRel.info });
  assert.ok(expRel.text.includes('same side') && expRel.faces && expRel.faces.anchored === false);
});

test('shadePocket (Medium), shadePocketWall (Hard), shadeConnect, and shadeConnectClue split pure vs walled pockets and anchor relative groups', () => {
  // 1. Pure shade pocketIn (shadePocket, Medium): center square (1,1) surrounded on all 4 sides by Inside squares (zero E_ON walls)
  const PpIn = compile({
    name: 'sc_pocket_in',
    rows: 4,
    cols: 4,
    clues: [],
    inout: [
      { r: 0, c: 1, side: 'I' }, { r: 1, c: 0, side: 'I' },
      { r: 1, c: 2, side: 'I' }, { r: 2, c: 1, side: 'I' },
    ],
  });
  const stIn = initialState(PpIn);
  stIn.face = new Uint8Array(9);
  const hPIn = findShadePocket(PpIn, stIn);
  const hitPIn = hPIn.find((h) => h.info.mode === 'pocketIn');
  assert.ok(hitPIn, 'expected shadePocket pocketIn for center square surrounded by Inside squares');
  assert.equal(findShadePocketWall(PpIn, stIn).length, 0, 'pure shade pocket must not fire shadePocketWall');
  assert.deepEqual(hitPIn.sets, [['f', 4, 1]]);
  const expPIn = explainStep(PpIn, { rule: 'shadePocket', sets: hitPIn.sets, info: hitPIn.info });
  assert.ok(expPIn.text.includes('surrounded by Inside squares') && expPIn.nudge.includes('Inside squares'));
  assert.equal(expPIn.faces.anchored, true);

  // 2. Pure shade pocketOut (shadePocket, Medium): (1,0) is Inside, (0,1)+(1,1)+(2,1) are Outside -> right pocket (6 squares)
  //    cut off from Inside solely by Outside squares + board edge (zero E_ON walls)
  const PpOut = compile({
    name: 'sc_pocket_out',
    rows: 4,
    cols: 5,
    clues: [],
    inout: [
      { r: 1, c: 0, side: 'I' },
      { r: 0, c: 1, side: 'O' }, { r: 1, c: 1, side: 'O' }, { r: 2, c: 1, side: 'O' },
    ],
  });
  const stOut = initialState(PpOut);
  stOut.face = new Uint8Array(12);
  const hPOut = findShadePocket(PpOut, stOut);
  const hitPOut = hPOut.find((h) => h.info.mode === 'pocketOut');
  assert.ok(hitPOut, 'expected shadePocket pocketOut for 6-square pocket cut off from Inside');
  assert.equal(findShadePocketWall(PpOut, stOut).length, 0, 'pure shade pocketOut must not fire shadePocketWall');
  assert.equal(hitPOut.sets.length, 6);
  assert.ok(hitPOut.sets.every(([k, , v]) => k === 'f' && v === 2));
  const expPOut = explainStep(PpOut, { rule: 'shadePocket', sets: hitPOut.sets, info: hitPOut.info });
  assert.ok(expPOut.text.includes('Outside squares and the board edge') && expPOut.faces.anchored === true);

  // 2b. Wall-enclosed pocket (shadePocketWall, Hard): (0,0) is Inside, and an E_ON loop wall along the
  //     top/left/bottom of (1,1) plus Inside (1,2) seals (1,1) off from EXT? Even simpler:
  //     3x4 faces (4x5 verts), (0,0) Inside, (0,1) Outside, E_ON wall separating (1,1)-(1,2) and (2,1)-(2,2)
  //     with (0,2) Outside -> right pocket (1,2),(2,2),(1,3),(2,3) needs E_ON walls to be cut off from Inside!
  const PpWall = compile({
    name: 'sc_pocket_wall',
    rows: 4,
    cols: 5,
    clues: [],
    inout: [{ r: 1, c: 0, side: 'I' }, { r: 0, c: 1, side: 'O' }],
  });
  const stWall = initialState(PpWall);
  stWall.face = new Uint8Array(12);
  // Draw E_ON walls on right of (1,1) and right of (2,1), plus (0,2) Outside:
  // without the E_ON walls, Inside (1,0) can walk (1,0)->(1,1)->(1,2); with E_ON walls, right side is sealed off!
  stWall.face[0 * 4 + 2] = 2; // (0,2) Outside
  stWall.e[PpWall.faceEdges[(1 * 4 + 1) * 4 + 1]] = E_ON;
  stWall.e[PpWall.faceEdges[(2 * 4 + 1) * 4 + 1]] = E_ON;
  assert.equal(findShadePocket(PpWall, stWall).length, 0, 'wall-enclosed pocket must not fire Medium shadePocket');
  const hPWall = findShadePocketWall(PpWall, stWall);
  assert.ok(hPWall.some((h) => h.info.mode === 'pocketOut'), 'expected Hard shadePocketWall for wall-enclosed pocket');
  const expWall = explainStep(PpWall, { rule: 'shadePocketWall', sets: hPWall[0].sets, info: hPWall[0].info });
  assert.ok(expWall.text.includes('loop segments') && expWall.faces.anchored === true);

  // 2c. faceBorder (Beginner w=2) draws the fence between directly adjacent opposite-shaded squares in st.face
  const Pfb = compile({ name: 'fb_test', rows: 4, cols: 4, clues: [] });
  const stFb = initialState(Pfb);
  stFb.face = new Uint8Array(9);
  stFb.face[0] = 1; // (0,0) Inside -> borders EXT on top and left
  stFb.face[1] = 2; // (0,1) Outside -> opposite to (0,0)
  const fbHits = findFaceBorder(Pfb, stFb);
  assert.ok(fbHits.length >= 3, 'expected faceBorder on border edges of (0,0) and shared edge with (0,1)');
  assert.ok(fbHits.every((h) => h.sets.length === 1 && h.sets[0][0] === 'e' && h.sets[0][2] === E_ON));
  const expFb = explainStep(Pfb, { rule: 'faceBorder', sets: fbHits[0].sets, info: fbHits[0].info });
  assert.ok(expFb.text.includes('draw ') && expFb.faces.anchored === true);

  // 2d. shadeConnect emits 1 face shade when st.face is present (across all genres)
  const PscFace = compile({
    name: 'sc_in_face',
    rows: 4,
    cols: 4,
    clues: [],
    inout: [
      { r: 1, c: 0, side: 'I' }, { r: 1, c: 2, side: 'I' },
      { r: 0, c: 1, side: 'O' }, { r: 2, c: 1, side: 'O' },
    ],
  });
  const stScFace = initialState(PscFace);
  stScFace.face = new Uint8Array(9);
  const hScFace = findShadeConnect(PscFace, stScFace);
  assert.ok(hScFace.length >= 1 && hScFace[0].info.mode === 'inFace');
  assert.deepEqual(hScFace[0].sets, [['f', 1 * 3 + 1, 1]], 'shadeConnect must emit 1 face shade when st.face is tracked');

  // 3. anchorOutTrap: 4x4 board (3x3 faces), no border anchors; (1,1) has E_ON on all 4 sides? No, E_ON on 3 sides
  // + E_OFF linking its 3 opposite neighbors around the 4th side seals (1,1) away from EXT via its opposite side!
  const PaOut = compile({ name: 'sc_anchor_out', rows: 4, cols: 4, clues: [] });
  const stAOut = initialState(PaOut);
  stAOut.face = new Uint8Array(9);
  // (1,1) opposite to (0,1), (1,0), (2,1) via E_ON; (1,2) also opposite to (1,1) via E_OFF from (0,1)-(0,2)-(1,2)
  stAOut.e[PaOut.faceEdges[4 * 4 + 0]] = E_ON;  // U of (1,1)
  stAOut.e[PaOut.faceEdges[4 * 4 + 3]] = E_ON;  // L of (1,1)
  stAOut.e[PaOut.faceEdges[4 * 4 + 2]] = E_ON;  // D of (1,1)
  stAOut.e[PaOut.faceEdges[1 * 4 + 1]] = E_OFF; // (0,1)-(0,2)
  stAOut.e[PaOut.faceEdges[2 * 4 + 2]] = E_OFF; // (0,2)-(1,2)
  const hAOut = findShadeConnectClue(PaOut, stAOut);
  const hitAOut = hAOut.find((h) => h.info.mode === 'anchorOutTrap');
  assert.ok(hitAOut, 'expected anchorOutTrap when relative Side A (1,1) is surrounded by Side B');
  assert.ok(hitAOut.sets.some(([k, f, v]) => k === 'f' && f === 4 && v === 1), 'trapped (1,1) must anchor Inside');
  assert.ok(hitAOut.sets.some(([k, f, v]) => k === 'f' && f === 1 && v === 2), 'surrounding (0,1) must anchor Outside');
  const expAOut = explainStep(PaOut, { rule: 'shadeConnectClue', sets: hitAOut.sets, info: hitAOut.info });
  assert.ok(expAOut.text.includes('board border') && expAOut.faces.anchored === true);

  // 4. anchorInTrap: 4x5 board (3x4 faces), (1,0) is Inside, (0,1)+(1,1)+(2,1) are Outside,
  // and (1,2) has E_ON to (1,3) -> neither (1,2) nor (1,3) can reach Inside, wait: put (1,2) on left side of wall
  // and (1,3) on right side of Outside wall so only (1,3) is cut off from Inside!
  const PaIn = compile({
    name: 'sc_anchor_in',
    rows: 4,
    cols: 5,
    clues: [],
    inout: [
      { r: 0, c: 0, side: 'I' },
      { r: 0, c: 2, side: 'O' }, { r: 2, c: 2, side: 'O' },
    ],
  });
  const stAIn = initialState(PaIn);
  stAIn.face = new Uint8Array(12);
  // Relative pair: (1,2) [on the wall column] opposite to (1,3) [to the right] via E_ON on their shared edge.
  // If (1,3) were Inside, (1,2) would be Outside, completing the column-2 Outside wall and cutting (1,3) off from (0,0)!
  // Therefore (1,3) MUST be Outside and (1,2) MUST be Inside.
  stAIn.e[PaIn.faceEdges[(1 * 4 + 2) * 4 + 1]] = E_ON;
  const hAIn = findShadeConnectClue(PaIn, stAIn);
  const hitAIn = hAIn.find((h) => h.info.mode === 'anchorInTrap');
  assert.ok(hitAIn, 'expected anchorInTrap when (1,3) would be cut off from Inside by its opposite partner (1,2)');
  assert.ok(hitAIn.sets.some(([k, f, v]) => k === 'f' && f === 1 * 4 + 3 && v === 2), '(1,3) must anchor Outside');
  assert.ok(hitAIn.sets.some(([k, f, v]) => k === 'f' && f === 1 * 4 + 2 && v === 1), '(1,2) must anchor Inside');
  const expAIn = explainStep(PaIn, { rule: 'shadeConnectClue', sets: hitAIn.sets, info: hitAIn.info });
  assert.ok(expAIn.text.includes('cut off from the existing Inside squares') && expAIn.faces.anchored === true);
});

test('faceShade only uses border-anchored lines/X while faceClue adds white diagonals and black 3-to-1 corners', () => {
  // 5x5 board: border white at (0,2) forces faces (0,1) & (0,2) = IN; interior white at (1,1) flips (0,1)=IN -> (1,0)=OUT;
  // that puts OUT on both sides of left border edge (1,0)-(2,0) -> MUST be E_OFF!
  const P1 = compile({
    name: 'fp_w', rows: 5, cols: 5,
    clues: [{ r: 0, c: 2, t: 'W' }, { r: 1, c: 1, t: 'W' }],
  });
  const st1 = initialState(P1);
  // With no edges marked yet, faceShade (plain line/X shading) must find nothing
  assert.equal(findFaceShade(P1, st1).length, 0);
  const f1 = findFaceClue(P1, st1);
  const eLeft12 = P1.ed[(1 * 5 + 0) * 4 + 2]; // (1,0)-(2,0)
  const hit1 = f1.find((x) => x.info.edge === eLeft12);
  assert.ok(hit1, 'expected white-circle diagonal parity to deduce left border edge (1,0)-(2,0)');
  assert.deepEqual(hit1.sets, [['e', eLeft12, E_OFF]]);
  assert.equal(hit1.info.anchored, true);

  // Plain border shading test: top border (0,1)-(0,2) ON -> face(0,1)=IN; top border (0,2)-(0,3) OFF -> face(0,2)=OUT;
  // so vertical edge (0,2)-(1,2) separates IN and OUT -> faceShade must force it E_ON!
  const Pshade = compile({ name: 'fp_shade', rows: 5, cols: 5, clues: [] });
  const stShade = initialState(Pshade);
  stShade.e[Pshade.ed[(0 * 5 + 1) * 4 + 1]] = E_ON;
  stShade.e[Pshade.ed[(0 * 5 + 2) * 4 + 1]] = E_OFF;
  const fShade = findFaceShade(Pshade, stShade);
  const eMid = Pshade.ed[(0 * 5 + 2) * 4 + 2]; // (0,2)-(1,2)
  const hitShade = fShade.find((x) => x.info.edge === eMid);
  assert.ok(hitShade, 'expected faceShade to force vertical edge between IN and OUT border squares');
  assert.deepEqual(hitShade.sets, [['e', eMid, E_ON]]);

  // Black-circle 3-to-1 law: 5x5 board with black circle at (2,2), surrounding faces NW=(1,1), NE=(1,2), SW=(2,1), SE=(2,2).
  // Suppose border lines/X's make NW=IN, SE=IN, NE=OUT -> 3-to-1 law forces SW=IN, so edge (2,1)-(2,2) between NW(IN) and SW(IN) MUST be E_OFF!
  const P2 = compile({
    name: 'fp_b', rows: 5, cols: 5,
    clues: [{ r: 2, c: 2, t: 'B' }],
  });
  const st2 = initialState(P2);
  // Anchor NW=(1,1)=IN, NE=(1,2)=OUT, SE=(2,2)=IN using known edges from border:
  // Top border (0,1)-(0,2) ON -> (0,1)=IN; (1,1)-(1,2) OFF -> (1,1)=IN (NW)
  // Top border (0,2)-(0,3) OFF -> (0,2)=OUT; (1,2)-(1,3) OFF -> (1,2)=OUT (NE)
  // Right border (2,4)-(3,4) ON -> (2,3)=IN; (2,3)-(3,3) OFF -> (2,2)=IN (SE)
  st2.e[P2.ed[(0 * 5 + 1) * 4 + 1]] = E_ON;
  st2.e[P2.ed[(1 * 5 + 1) * 4 + 1]] = E_OFF;
  st2.e[P2.ed[(0 * 5 + 2) * 4 + 1]] = E_OFF;
  st2.e[P2.ed[(1 * 5 + 2) * 4 + 1]] = E_OFF;
  st2.e[P2.ed[(2 * 5 + 4) * 4 + 2]] = E_ON;
  st2.e[P2.ed[(2 * 5 + 3) * 4 + 2]] = E_OFF;
  const f2 = findFaceClue(P2, st2);
  const eLeftB = P2.ed[(2 * 5 + 2) * 4 + 3]; // (2,1)-(2,2)
  const hit2 = f2.find((x) => x.info.edge === eLeftB);
  assert.ok(hit2, 'expected black-circle 3-to-1 rule to force SW=IN and cross out (2,1)-(2,2)');
  assert.deepEqual(hit2.sets, [['e', eLeftB, E_OFF]]);

  // Unanchored relative coloring: 5x5 with two interior whites at (1,1) and (2,2) (no border edges marked).
  // (1,1) ties NW(0,0)!=SE(1,1) and NE(0,1)!=SW(1,0); (2,2) ties NW(1,1)!=SE(2,2) and NE(1,2)!=SW(2,1).
  // Plus a drawn segment (1,2)-(2,2) or X between (1,1) and (2,1) relates faces without touching the border!
  const P3 = compile({
    name: 'fp_rel', rows: 5, cols: 5,
    clues: [{ r: 1, c: 1, t: 'W' }, { r: 2, c: 2, t: 'W' }],
  });
  const st3 = initialState(P3);
  // Draw interior segment (1,1)-(1,2) -> face(0,1) != face(1,1); draw (1,2)-(2,2) -> face(1,1) != face(1,2).
  // White at (1,1) gives face(0,1) != face(1,0), so face(1,0) == face(1,1), forcing interior edge (1,1)-(2,1) OFF!
  st3.e[P3.ed[(1 * 5 + 1) * 4 + 1]] = E_ON;
  const f3 = findFaceClue(P3, st3);
  const eDown11 = P3.ed[(1 * 5 + 1) * 4 + 2]; // (1,1)-(2,1)
  const hit3 = f3.find((x) => x.info.edge === eDown11);
  assert.ok(hit3, 'expected unanchored relative coloring to deduce interior edge (1,1)-(2,1)');
  assert.equal(hit3.info.anchored, false);
  assert.deepEqual(hit3.sets, [['e', eDown11, E_OFF]]);
});

test('armory soundness sweep verifies 20+ human rules against unique solutions and checks no duplicate sets', () => {
  const armory = parseCsv(fs.readFileSync(path.join(root, 'data', 'armory.csv'), 'utf8'));
  const rulesSeen = new Set();
  for (const raw of armory) {
    const P = compile({ ...raw });
    const sol = decodeSolution(P, P.solution);
    const r = rate(P);
    assert.equal(r.solved, true, `armory puzzle ${raw.name} should solve`);
    for (const s of r.steps) {
      if (!s.info?.bookkeeping) rulesSeen.add(s.rule);
      const seenEdges = new Set();
      for (const [k, idx, v] of s.sets) {
        if (k === 'e') {
          assert.equal(seenEdges.has(idx), false, `duplicate edge ${idx} emitted by ${s.rule} on ${raw.name}`);
          seenEdges.add(idx);
          assert.equal(sol.e[idx], v, `unsound edge deduction by ${s.rule} on ${raw.name}`);
        } else if (k === 'c') {
          assert.equal(sol.cell[idx], v, `unsound cell deduction by ${s.rule} on ${raw.name}`);
        }
      }
    }
  }
  assert.ok(rulesSeen.size >= 22, `expected >= 22 distinct non-free rules across armory, saw ${rulesSeen.size}`);
});

test('difficulty tier assignments match the calibrated rule ladder', () => {
  const tier = (id) => RULES.find((r) => r.id === id)?.tier;
  assert.equal(tier('threeWhites'), 'Beginner');
  assert.equal(tier('whiteBothStraight'), 'Medium');
  assert.equal(tier('closingCell'), 'Medium');
  assert.equal(tier('samePathExits'), 'Medium');
  assert.equal(tier('twoWhitesStraight'), 'Medium');
  assert.equal(tier('whiteNoTurnAxis'), 'Medium');
  assert.equal(tier('blackNoEarlyClose'), 'Medium');
  assert.equal(tier('blackTwoDiagWhites'), 'Medium');
  assert.equal(tier('blackWhiteNoTurn'), 'Medium');
  assert.equal(tier('faceBorder'), 'Beginner');
  assert.equal(tier('corralExact'), 'Beginner');
  assert.equal(tier('corralBound'), 'Beginner');
  assert.equal(tier('corralOvershoot'), 'Beginner');
  assert.equal(tier('shadePocket'), 'Medium');
  assert.equal(tier('faceShade'), 'Medium');
  assert.equal(tier('corralSameLine'), 'Medium');
  assert.equal(tier('corralSeparate'), 'Hard');
  assert.equal(tier('corralAxisCap'), 'Hard');
  assert.equal(tier('shadePocketWall'), 'Hard');
  assert.equal(tier('boxStrand'), 'Hard');
  assert.equal(tier('whiteCornerPinch'), 'Hard');
  assert.equal(tier('whiteDeadEndPinch'), 'Hard');
  assert.equal(tier('corralWallCap'), 'Hard');
  assert.equal(tier('geradeEndConflict'), 'Hard');
  assert.equal(tier('balanceEndConflict'), 'Hard');
  assert.equal(tier('castleRayDP'), 'Hard');
  assert.equal(tier('castleCrossRay'), 'Hard');
  assert.ok(RULES.find((r) => r.id === 'castleRayDP').weight > RULES.find((r) => r.id === 'shadeConnect').weight);
  assert.ok(RULES.find((r) => r.id === 'castleCrossRay').weight > RULES.find((r) => r.id === 'shadeConnect').weight);
  assert.equal(tier('blockSubsetSumDeep'), 'Hard');
  assert.equal(tier('blockTightVertex'), 'Hard');
  assert.equal(tier('faceSlitherChain'), 'Expert');
  assert.equal(tier('faceClueChain'), 'Expert');
  assert.equal(tier('slither3Bounded'), 'Expert');
  assert.equal(tier('slither13Escape'), 'Expert');
  assert.equal(tier('castleRayEscape'), 'Expert');
  assert.equal(RULES.find((r) => r.id === 'balancePlacements'), undefined);
  assert.equal(tier('imagineLocal'), 'Hard');
  assert.equal(tier('corridorNoEarlyClose'), 'Hard');
  assert.equal(tier('faceClue'), 'Hard');
  assert.equal(tier('twoEndsJoin'), 'Hard');
  assert.equal(tier('chokepoint'), 'Hard');
  assert.equal(tier('parityPocket'), 'Hard');
  assert.equal(tier('imagineTrace'), 'Hard');
  assert.equal(tier('imagineChain'), 'Expert');
  assert.equal(tier('tryEdge'), 'Expert');
});

test('named Medium/Hard pattern rules fire cleanly and respect negative/boundary guards', () => {
  // 1. blackTwoDiagWhites: 6x6 with Black at (2,2) and NW/NE Whites at (1,1) & (1,3) -> cannot go Up, forces Down 2 cells
  const P2 = compile({
    name: 'b2dw', rows: 6, cols: 6,
    clues: [{ r: 2, c: 2, t: 'B' }, { r: 1, c: 1, t: 'W' }, { r: 1, c: 3, t: 'W' }],
  });
  const s2 = nextSteps(P2, initialState(P2));
  assert.equal(s2.rule, 'blackTwoDiagWhites');
  assert.ok(s2.firings[0].sets.some(([k, x, v]) => k === 'e' && x === P2.ed[(2 * 6 + 2) * 4 + 0] && v === E_OFF));
  assert.ok(s2.firings[0].sets.some(([k, x, v]) => k === 'e' && x === P2.ed[(2 * 6 + 2) * 4 + 2] && v === E_ON));
  assert.ok(s2.firings[0].sets.some(([k, x, v]) => k === 'e' && x === P2.ed2[(2 * 6 + 2) * 4 + 2] && v === E_ON));

  // 2. blackWhiteNoTurn: 7x7 with W(2,1), W(2,2), B(2,4) -> B cannot go Left into W(2,2) because W(2,1) can't turn -> goes Right 2 cells
  const P3 = compile({
    name: 'bwnt', rows: 7, cols: 7,
    clues: [{ r: 2, c: 1, t: 'W' }, { r: 2, c: 2, t: 'W' }, { r: 2, c: 4, t: 'B' }],
  });
  const s3 = nextSteps(P3, initialState(P3));
  assert.equal(s3.rule, 'blackWhiteNoTurn');
  assert.ok(s3.firings[0].sets.some(([k, x, v]) => k === 'e' && x === P3.ed[(2 * 7 + 4) * 4 + 3] && v === E_OFF));
  assert.ok(s3.firings[0].sets.some(([k, x, v]) => k === 'e' && x === P3.ed[(2 * 7 + 4) * 4 + 1] && v === E_ON));

  // 3. whiteCornerPinch: 6x6 with White at (3,1); corner (2,2) has only exits to (2,1) and (3,2), which both have 1 segment
  const P4 = compile({ name: 'wcp', rows: 6, cols: 6, clues: [{ r: 3, c: 1, t: 'W' }] });
  const st4 = initialState(P4);
  // Corner k=(2,2): block Up (1,2)-(2,2) and Right (2,2)-(2,3); active segments at u=(2,1) going Up and v=(3,2) going Right
  st4.e[P4.ed[(2 * 6 + 2) * 4 + 0]] = E_OFF;
  st4.e[P4.ed[(2 * 6 + 2) * 4 + 1]] = E_OFF;
  st4.e[P4.ed[(2 * 6 + 1) * 4 + 0]] = E_ON;
  st4.e[P4.ed[(3 * 6 + 2) * 4 + 1]] = E_ON;
  const s4 = nextSteps(P4, st4);
  assert.equal(s4.rule, 'whiteCornerPinch');
  assert.ok(s4.firings[0].sets.some(([k, x, v]) => k === 'e' && x === P4.ed[(2 * 6 + 2) * 4 + 3] && v === E_OFF));
  assert.ok(s4.firings[0].sets.some(([k, x, v]) => k === 'e' && x === P4.ed[(2 * 6 + 2) * 4 + 2] && v === E_OFF));

  // 4. blackNoEarlyClose: 7x7 with Black at (2,2), path going out to col 5 and back to (4,2), extra interior clue at (5,1)
  const P5 = compile({ name: 'bnec', rows: 7, cols: 7, clues: [{ r: 2, c: 2, t: 'B' }, { r: 5, c: 1, t: 'W' }] });
  const st5 = initialState(P5);
  const eBetween = (P, r1, c1, r2, c2) => {
    const a = r1 * P.cols + c1, b = r2 * P.cols + c2;
    for (let d = 0; d < 4; d++) if (P.nb[a * 4 + d] === b) return P.ed[a * 4 + d];
    return -1;
  };
  for (const [r1, c1, r2, c2] of [
    [2, 2, 2, 3], [2, 3, 2, 4], [2, 4, 2, 5], [2, 5, 3, 5], [3, 5, 4, 5], [4, 5, 4, 4], [4, 4, 4, 3], [4, 3, 4, 2],
  ]) {
    st5.e[eBetween(P5, r1, c1, r2, c2)] = E_ON;
  }
  st5.e[eBetween(P5, 2, 2, 2, 1)] = E_OFF;
  st5.cell[3 * 7 + 3] = OFF;
  st5.cell[3 * 7 + 4] = OFF;
  const s5 = nextSteps(P5, st5);
  assert.equal(s5.rule, 'blackNoEarlyClose');
  assert.ok(s5.firings[0].sets.some(([k, x, v]) => k === 'e' && x === eBetween(P5, 2, 2, 3, 2) && v === E_OFF));
  assert.ok(s5.firings[0].sets.some(([k, x, v]) => k === 'e' && x === eBetween(P5, 2, 2, 1, 2) && v === E_ON));

  // 5. whiteDeadEndPinch: 6x6 with White at (3,2); u=(2,2) has only exits to (3,2) & (2,3); v=(3,3) & k=(2,3) each have 1 segment
  const P6 = compile({ name: 'wdep', rows: 6, cols: 6, clues: [{ r: 3, c: 2, t: 'W' }] });
  const st6 = initialState(P6);
  st6.e[eBetween(P6, 2, 2, 1, 2)] = E_OFF;
  st6.e[eBetween(P6, 2, 2, 2, 1)] = E_OFF;
  st6.e[eBetween(P6, 2, 3, 2, 4)] = E_ON;
  st6.e[eBetween(P6, 3, 3, 4, 3)] = E_ON;
  const s6 = nextSteps(P6, st6);
  assert.equal(s6.rule, 'whiteDeadEndPinch');
  assert.deepEqual(s6.firings[0].sets, [['e', eBetween(P6, 2, 3, 3, 3), E_OFF]]);

  // 6. boxStrand: 6x6 with a=(2,2), b=(2,3) each having 1 segment; c=(3,2) has on=0,avail=2; d=(3,3) has on=1,avail=2
  const P7 = compile({ name: 'bstr', rows: 6, cols: 6, clues: [] });
  const st7 = initialState(P7);
  st7.e[eBetween(P7, 2, 2, 2, 1)] = E_ON;
  st7.e[eBetween(P7, 2, 3, 2, 4)] = E_ON;
  st7.e[eBetween(P7, 3, 2, 3, 1)] = E_OFF;
  st7.e[eBetween(P7, 3, 2, 4, 2)] = E_OFF;
  st7.e[eBetween(P7, 3, 3, 3, 4)] = E_ON;
  st7.e[eBetween(P7, 3, 3, 4, 3)] = E_OFF;
  const s7 = nextSteps(P7, st7);
  assert.equal(s7.rule, 'boxStrand');
  assert.deepEqual(s7.firings[0].sets, [['e', eBetween(P7, 2, 2, 2, 3), E_OFF]]);

  // 7. corridorNoEarlyClose: 6x6 with open path (2,2)-(1,2)-(1,3)-(2,3), 2-cell forced corridor (3,2)-(3,3), extra clue at (4,4)
  const P8 = compile({ name: 'cnec', rows: 6, cols: 6, clues: [{ r: 4, c: 4, t: 'W' }] });
  const st8 = initialState(P8);
  for (const [r1, c1, r2, c2] of [[2, 2, 1, 2], [1, 2, 1, 3], [1, 3, 2, 3]]) st8.e[eBetween(P8, r1, c1, r2, c2)] = E_ON;
  st8.e[eBetween(P8, 2, 2, 2, 3)] = E_OFF;
  st8.e[eBetween(P8, 3, 2, 3, 1)] = E_OFF;
  st8.e[eBetween(P8, 3, 2, 4, 2)] = E_OFF;
  st8.e[eBetween(P8, 3, 3, 3, 4)] = E_OFF;
  st8.e[eBetween(P8, 3, 3, 4, 3)] = E_OFF;
  const s8 = nextSteps(P8, st8);
  assert.equal(s8.rule, 'corridorNoEarlyClose');
  assert.ok(s8.firings[0].sets.some(([k, x, v]) => k === 'e' && x === eBetween(P8, 3, 2, 3, 3) && v === E_OFF));

  // Negative/boundary guards:
  // 8. blackNoEarlyClose must NOT fire when closing the final loop (no extra loop cells outside)
  const P5final = compile({ name: 'bnec_final', rows: 7, cols: 7, clues: [{ r: 2, c: 2, t: 'B' }] });
  const st5f = initialState(P5final);
  for (const [r1, c1, r2, c2] of [
    [2, 2, 2, 3], [2, 3, 2, 4], [2, 4, 2, 5], [2, 5, 3, 5], [3, 5, 4, 5], [4, 5, 4, 4], [4, 4, 4, 3], [4, 3, 4, 2],
  ]) st5f.e[eBetween(P5final, r1, c1, r2, c2)] = E_ON;
  st5f.e[eBetween(P5final, 2, 2, 2, 1)] = E_OFF;
  st5f.cell[3 * 7 + 3] = OFF;
  st5f.cell[3 * 7 + 4] = OFF;
  const rBnecFinal = RULES.find((r) => r.id === 'blackNoEarlyClose').find(P5final, st5f);
  assert.equal(rBnecFinal.length, 0, 'blackNoEarlyClose must not fire on final loop close');

  // 9. corridorNoEarlyClose must NOT fire when closing final loop
  const P8final = compile({ name: 'cnec_final', rows: 6, cols: 6, clues: [] });
  const st8f = initialState(P8final);
  for (const [r1, c1, r2, c2] of [[2, 2, 1, 2], [1, 2, 1, 3], [1, 3, 2, 3]]) st8f.e[eBetween(P8final, r1, c1, r2, c2)] = E_ON;
  for (const [r1, c1, r2, c2] of [[2, 2, 2, 3], [3, 2, 3, 1], [3, 2, 4, 2], [3, 3, 3, 4], [3, 3, 4, 3]]) {
    st8f.e[eBetween(P8final, r1, c1, r2, c2)] = E_OFF;
  }
  assert.equal(RULES.find((r) => r.id === 'corridorNoEarlyClose').find(P8final, st8f).length, 0);

  // 10. boxStrand must NOT fire when both c and d have on===1, or when c has 3 unknown exits, or when c is OFF
  const boxRule = RULES.find((r) => r.id === 'boxStrand');
  const st7both = { cell: st7.cell.slice(), e: st7.e.slice(), cycle: false };
  st7both.e[eBetween(P7, 3, 2, 3, 1)] = E_ON; // now both c and d have on===1
  assert.equal(boxRule.find(P7, st7both).length, 0);
  const st7three = { cell: st7.cell.slice(), e: st7.e.slice(), cycle: false };
  st7three.e[eBetween(P7, 3, 2, 3, 1)] = 0; // c now has 3 unknown exits
  assert.equal(boxRule.find(P7, st7three).length, 0);
  const st7off = { cell: st7.cell.slice(), e: st7.e.slice(), cycle: false };
  st7off.cell[3 * 6 + 2] = OFF; // standalone OFF cell guard
  assert.equal(boxRule.find(P7, st7off).length, 0);

  // 11. whiteDeadEndPinch deduplicates when two white circles flank the same edge vk
  const P6dup = compile({ name: 'wdep_dup', rows: 6, cols: 6, clues: [{ r: 3, c: 2, t: 'W' }, { r: 3, c: 4, t: 'W' }] });
  const st6d = initialState(P6dup);
  st6d.e[eBetween(P6dup, 2, 2, 1, 2)] = E_OFF;
  st6d.e[eBetween(P6dup, 2, 2, 2, 1)] = E_OFF;
  st6d.e[eBetween(P6dup, 2, 4, 1, 4)] = E_OFF;
  st6d.e[eBetween(P6dup, 2, 4, 2, 5)] = E_OFF;
  st6d.e[eBetween(P6dup, 2, 3, 1, 3)] = E_ON;
  st6d.e[eBetween(P6dup, 3, 3, 4, 3)] = E_ON;
  const wdepHits = RULES.find((r) => r.id === 'whiteDeadEndPinch').find(P6dup, st6d);
  assert.equal(wdepHits.length, 1, 'duplicate vk firing should be deduplicated');

  // 12. blackWhiteNoTurn fires on 'straight' and 'blocked' reasons as well as 'white'
  const P3s = compile({ name: 'bwnt_str', rows: 7, cols: 7, clues: [{ r: 2, c: 2, t: 'W' }, { r: 2, c: 4, t: 'B' }] });
  const st3s = initialState(P3s);
  st3s.e[eBetween(P3s, 2, 1, 2, 0)] = E_ON; // far cell (2,1) already continues straight left
  const s3s = RULES.find((r) => r.id === 'blackWhiteNoTurn').find(P3s, st3s);
  assert.equal(s3s.length, 1);
  assert.equal(s3s[0].info.reason, 'straight');
  const st3b = initialState(P3s);
  st3b.e[eBetween(P3s, 2, 1, 1, 1)] = E_OFF;
  st3b.e[eBetween(P3s, 2, 1, 3, 1)] = E_OFF; // far cell (2,1) has both turns blocked
  const s3b = RULES.find((r) => r.id === 'blackWhiteNoTurn').find(P3s, st3b);
  assert.equal(s3b.length, 1);
  assert.equal(s3b[0].info.reason, 'blocked');

  // 13. parityPocket and chokepoint bail with [] on already-contradictory states (never emit bogus/opposing edges)
  const Pbad = compile({ name: 'bad_topo', rows: 6, cols: 6, clues: [{ r: 2, c: 4, t: 'W' }, { r: 4, c: 4, t: 'W' }] });
  const stBad = initialState(Pbad);
  stBad.e[eBetween(Pbad, 1, 1, 2, 1)] = E_ON;
  stBad.e[eBetween(Pbad, 0, 1, 0, 2)] = E_OFF;
  stBad.e[eBetween(Pbad, 1, 1, 1, 2)] = E_OFF;
  stBad.e[eBetween(Pbad, 1, 0, 2, 0)] = E_OFF;
  assert.equal(RULES.find((r) => r.id === 'parityPocket').find(Pbad, stBad, {}).length, 0);
  assert.equal(RULES.find((r) => r.id === 'chokepoint').find(Pbad, stBad, {}).length, 0);

  // 14. nextSteps(..., without) filtering one imagine tier still finds costlier allowed imagine tiers
  const expLocal = parseCsv(fs.readFileSync(path.join(root, 'data', 'balance-8x8-hard.csv'), 'utf8'))
    .filter((r) => r.rules && r.rules.includes('imagineLocal'))
    .slice(0, 10);
  const withoutLocal = RULES
    .filter((r) => r.id !== 'imagineTrace' && r.id !== 'imagineChain' && r.weight >= 28 && r.weight <= 74)
    .map((r) => r.id)
    .concat(['tryEdge']);
  let sawFiltered = false;
  for (const row of expLocal) {
    const p11 = compile({ ...row });
    const st11 = initialState(p11);
    for (let k = 0; k < 200; k++) {
      const base = nextSteps(p11, { cell: st11.cell.slice(), e: st11.e.slice(), cycle: st11.cycle });
      if (!base) break;
      if (base.rule === 'imagineLocal') {
        const alt = nextSteps(p11, { cell: st11.cell.slice(), e: st11.e.slice(), cycle: st11.cycle }, null, withoutLocal);
        if (alt && (alt.rule === 'imagineTrace' || alt.rule === 'imagineChain')) { sawFiltered = true; break; }
      }
      for (const f of base.firings) applySets(st11, f.sets);
    }
    if (sawFiltered) break;
  }
  assert.equal(sawFiltered, true, 'excluding imagineLocal must still allow imagineTrace/imagineChain');
});

test('gray circle human rules fire cleanly and are 100% sound on random unique mixed & all-gray boards', () => {
  // 1. grayMustBeBlack on a corner
  const Pg1 = compile({ name: 'gmbb', rows: 4, cols: 4, clues: [{ r: 0, c: 0, t: 'G' }] });
  const s1 = nextSteps(Pg1, initialState(Pg1));
  assert.equal(s1.rule, 'grayMustBeBlack');
  assert.deepEqual(s1.firings[0].sets, [['g', 0, BLACK]]);

  // 2. grayMustBeWhite when an interior gray has both vertical 2-step extensions blocked by walls (3x5 board, gray at (1,2))
  const Pg2 = compile({ name: 'gmbw', rows: 3, cols: 5, clues: [{ r: 1, c: 2, t: 'G' }] });
  const s2 = nextSteps(Pg2, initialState(Pg2));
  assert.equal(s2.rule, 'grayMustBeWhite');
  assert.deepEqual(s2.firings[0].sets, [['g', 1 * 5 + 2, WHITE]]);

  // 3. grayFromShape resolves a gray circle with 2 drawn segments (bookkeeping) and unlocks blackExtend
  const Pg3 = compile({ name: 'gfs', rows: 5, cols: 5, clues: [{ r: 2, c: 2, t: 'G' }] });
  const st3 = initialState(Pg3);
  st3.e[Pg3.ed[(2 * 5 + 2) * 4 + 0]] = E_ON;
  st3.e[Pg3.ed[(2 * 5 + 2) * 4 + 1]] = E_ON;
  const f3 = RULES.find((r) => r.id === 'grayFromShape').find(Pg3, st3);
  assert.equal(f3.length, 1);
  assert.deepEqual(f3[0].sets, [['g', 2 * 5 + 2, BLACK]]);
  const s3 = nextSteps(Pg3, st3);
  assert.equal(s3.rule, 'blackExtend');

  // 4. grayWhiteNoTurn: gray on top border (0,2) flanked by (0,1) and (0,3) whose turns down are crossed out -> must be Black
  const Pg4 = compile({ name: 'gwnt', rows: 5, cols: 5, clues: [{ r: 0, c: 2, t: 'G' }] });
  const st4 = initialState(Pg4);
  st4.e[Pg4.ed[(0 * 5 + 1) * 4 + 2]] = E_OFF; // (0,1)-(1,1) OFF
  st4.e[Pg4.ed[(0 * 5 + 3) * 4 + 2]] = E_OFF; // (0,3)-(1,3) OFF
  const f4 = RULES.find((r) => r.id === 'grayWhiteNoTurn').find(Pg4, st4);
  assert.equal(f4.length, 1);
  assert.deepEqual(f4[0].sets, [['g', 2, BLACK]]);

  // 5. Soundness fuzz on 30+ unique random mixed-gray and all-gray 4x4 / 5x5 boards
  const rng = mulberry32(9090);
  let checked = 0;
  let solvedCount = 0;
  const grayRulesSeen = new Set();
  for (let attempt = 0; attempt < 900 && checked < 35; attempt++) {
    const rows = 4 + (attempt % 2);
    const cols = 4 + ((attempt >> 1) % 2);
    const allGray = attempt % 3 === 0;
    const empty = compile({ name: 'e', rows, cols, clues: [] });
    const solRes = solve(empty, { limit: 1, maxNodes: 2000, rng });
    if (solRes.count === 0) continue;
    const loopSt = solRes.solutions[0];
    const clues = [];
    for (let i = 0; i < empty.N; i++) {
      const dirs = [];
      for (let d = 0; d < 4; d++) {
        const x = empty.ed[i * 4 + d];
        if (x >= 0 && loopSt.e[x] === E_ON) dirs.push(d);
      }
      if (dirs.length !== 2) continue;
      const straight = ((dirs[0] ^ dirs[1]) & 1) === 0;
      const ext0 = empty.ed2[i * 4 + dirs[0]], ext1 = empty.ed2[i * 4 + dirs[1]];
      const s0 = ext0 >= 0 && loopSt.e[ext0] === E_ON;
      const s1 = ext1 >= 0 && loopSt.e[ext1] === E_ON;
      if (straight && !(s0 && s1)) clues.push({ r: (i / cols) | 0, c: i % cols, t: (allGray || rng() < 0.55) ? 'G' : 'W' });
      else if (!straight && s0 && s1) clues.push({ r: (i / cols) | 0, c: i % cols, t: (allGray || rng() < 0.55) ? 'G' : 'B' });
    }
    if (!clues.some((c) => c.t === 'G')) continue;
    const P = compile({ name: `gfuzz_${attempt}`, rows, cols, clues });
    const exact = solve(P, { limit: 2, maxNodes: 30000 });
    if (exact.exceeded || exact.count !== 1) continue;
    checked++;
    const truth = exact.solutions[0];
    const r = rate(P);
    for (const s of r.steps) {
      if (s.rule.startsWith('gray') || s.info?.grayCell >= 0) grayRulesSeen.add(s.rule);
      for (const [k, idx, val] of s.sets) {
        if (k === 'e') assert.equal(val, truth.e[idx], `UNSOUND edge by ${s.rule} on ${P.name}`);
        else if (k === 'c') assert.equal(val, truth.cell[idx], `UNSOUND cell by ${s.rule} on ${P.name}`);
        else if (k === 'g') assert.equal(val, truth.clue[idx], `UNSOUND gray label by ${s.rule} on ${P.name} cell ${idx}`);
      }
    }
    if (r.solved) {
      solvedCount++;
      assert.equal(encodeSolution(P, r.state), encodeSolution(P, truth));
    }
  }
  assert.ok(checked >= 25, `expected >= 25 unique gray boards, got ${checked}`);
  assert.ok(solvedCount >= checked * 0.8, `expected rules to solve most gray boards, solved ${solvedCount}/${checked}`);
  assert.ok(grayRulesSeen.size >= 2, `expected gray rules to fire, saw ${[...grayRulesSeen].join(', ')}`);
});

test('fullBoard rules (checkerPocket, checkerParity, givens) fire cleanly and are 100% sound on random unique boards', () => {
  // 1. Direct checkerPocket firing: 4x4 full board with a 3-cell pocket (0,0)-(0,1)-(0,2)
  // Wait: let's construct a clean 4x4 full-board where (0,0)-(0,1)-(0,2) has 2 light (0,0),(0,2) and 1 dark (0,1):
  // If right edge (0,2)-(0,3) is E_OFF and (0,0)-(1,0) is E_ON, (0,1)-(1,1) is unknown (dark), (0,2)-(1,2) is unknown (light):
  // Let's test on a clean 4x6 full board with top-left 1x3 rect (0,0)..(0,2) where (0,2)-(0,3) is E_OFF:
  // Inside rect: (0,0)=L need 2, (0,1)=D need 2, (0,2)=L need 2 -> needLight=4, needDark=2, diff=+2.
  // Exits downward: (0,0)-(1,0) (L), (0,1)-(1,1) (D), (0,2)-(1,2) (L) -> kL=2, kD=1!
  // Since diff === kL === 2, BOTH light exits (0,0)-(1,0) & (0,2)-(1,2) MUST be ON and dark exit (0,1)-(1,1) MUST be OFF!
  const Pc = compile({
    name: 'cp_test', rows: 4, cols: 6, fullBoard: true, clues: [],
    givens: [{ r: 0, c: 2, dir: 'H', v: 0 }],
  });
  const stc = initialState(Pc);
  const cpHits = RULES.find((r) => r.id === 'checkerPocket').find(Pc, stc);
  assert.ok(cpHits.length >= 1, 'expected checkerPocket to fire on 1x3 corner pocket');
  const hit = cpHits.find((f) => f.sets.some(([k, x, v]) => k === 'e' && x === Pc.ed[(0 * 6 + 1) * 4 + 2] && v === E_OFF));
  assert.ok(hit, 'expected checkerPocket to force dark exit (0,1)-(1,1) OFF');

  // 1b. Direct checkerParity firing on a larger (> 6 cell) 1x7 row band (0,0)..(0,6) on a 4x8 full board
  // where (0,6)-(0,7) is E_OFF: 4 Light + 3 Dark -> needLight=8, needDark=6, diff=+2; wait: downward exits have 4 L & 3 D,
  // so block 2 Light exits (0,2)-(1,2) and (0,4)-(1,4) -> remaining kL=2, kD=3 -> diff===kL===2 forces ALL 2 light exits ON and ALL 3 dark exits OFF!
  const Pcp = compile({
    name: 'cp_large', rows: 4, cols: 8, fullBoard: true, clues: [],
    givens: [
      { r: 0, c: 6, dir: 'H', v: 0 },
      { r: 0, c: 2, dir: 'V', v: 0 },
      { r: 0, c: 4, dir: 'V', v: 0 },
    ],
  });
  const cpLarge = RULES.find((r) => r.id === 'checkerParity').find(Pcp, initialState(Pcp));
  assert.ok(cpLarge.length >= 1, 'expected checkerParity to fire on 1x7 band');
  assert.ok(cpLarge.some((f) => f.info.area.length === 7 && f.sets.length === 5));

  // 2. Soundness fuzz across 35+ unique random 4x6 and 6x6 full-board puzzles (circles, lines, walls, mixed givens)
  const rng = mulberry32(8080);
  let checked = 0;
  let solvedCount = 0;
  const rulesSeen = new Set();
  for (let attempt = 0; attempt < 600 && checked < 35; attempt++) {
    const rows = attempt % 2 === 0 ? 4 : 6, cols = 6;
    const empty = compile({ name: 'ef', rows, cols, clues: [], fullBoard: true });
    const solRes = solve(empty, { limit: 1, maxNodes: 4000, rng });
    if (solRes.count === 0) continue;
    const truth = solRes.solutions[0];
    const mode = attempt % 4;
    const clues = [];
    const givens = [];
    if (mode === 0) {
      for (let i = 0; i < empty.N; i++) {
        const dirs = [];
        for (let d = 0; d < 4; d++) { const x = empty.ed[i * 4 + d]; if (x >= 0 && truth.e[x] === E_ON) dirs.push(d); }
        const straight = ((dirs[0] ^ dirs[1]) & 1) === 0;
        const ext0 = empty.ed2[i * 4 + dirs[0]], ext1 = empty.ed2[i * 4 + dirs[1]];
        const s0 = ext0 >= 0 && truth.e[ext0] === E_ON, s1 = ext1 >= 0 && truth.e[ext1] === E_ON;
        if (straight && !(s0 && s1) && rng() < 0.35) clues.push({ r: (i / cols) | 0, c: i % cols, t: 'W' });
        else if (!straight && s0 && s1 && rng() < 0.35) clues.push({ r: (i / cols) | 0, c: i % cols, t: 'B' });
      }
    } else {
      for (let x = 0; x < empty.numEdges; x++) {
        if (empty.edgeA[x] < 0) continue;
        const isOn = truth.e[x] === E_ON;
        if (mode === 1 && !isOn) continue;
        if (mode === 2 && isOn) continue;
        if (rng() < 0.28) {
          const i = x >> 1;
          givens.push({ r: (i / cols) | 0, c: i % cols, dir: (x & 1) ? 'V' : 'H', v: isOn ? 1 : 0 });
        }
      }
    }
    const P = compile({ name: `fbf_${attempt}`, rows, cols, clues, fullBoard: true, givens });
    const exact = solve(P, { limit: 2, maxNodes: 30000 });
    if (exact.exceeded || exact.count !== 1) continue;
    checked++;
    const exactSol = exact.solutions[0];
    const r = rate(P);
    for (const s of r.steps) {
      if (!s.info?.bookkeeping) rulesSeen.add(s.rule);
      for (const [k, idx, val] of s.sets) {
        if (k === 'e') assert.equal(val, exactSol.e[idx], `UNSOUND edge by ${s.rule} on ${P.name}`);
        else if (k === 'c') assert.equal(val, exactSol.cell[idx], `UNSOUND cell by ${s.rule} on ${P.name}`);
      }
    }
    if (r.solved) {
      solvedCount++;
      assert.equal(encodeSolution(P, r.state), encodeSolution(P, exactSol));
    }
  }
  assert.ok(checked >= 25, `expected >= 25 unique fullBoard boards, got ${checked}`);
  assert.ok(solvedCount >= checked * 0.85, `expected rules to solve most fullBoard boards, got ${solvedCount}/${checked}`);
  assert.ok(rulesSeen.size >= 3, `expected >= 3 rules on fullBoard fuzz, saw ${[...rulesSeen].join(', ')}`);
});

test('shaped / cutout boards: faceParity across holes & cutouts and soundness fuzz on random unique shaped boards', () => {
  // 1. faceShade bridges directly across an interior donut hole to force an edge on the far side!
  const donut = compile({
    name: 'fp_donut', rows: 6, cols: 6, clues: [],
    voids: [{ r: 2, c: 2 }, { r: 2, c: 3 }, { r: 3, c: 2 }, { r: 3, c: 3 }],
  });
  const st = initialState(donut);
  // Top border (0,2)-(0,3) ON -> face(0,2)=IN; inner top rim (1,2)-(1,3) OFF -> whole donut hole = IN.
  // Bottom border (5,2)-(5,3) OFF -> face(4,2)=OUT. So inner bottom rim (4,2)-(4,3) separates IN (hole) from OUT -> forced ON!
  st.e[2 * (0 * 6 + 2)] = E_ON;
  st.e[2 * (1 * 6 + 2)] = E_OFF;
  st.e[2 * (5 * 6 + 2)] = E_OFF;
  const fs = findFaceShade(donut, st);
  const eBotRim = 2 * (4 * 6 + 2);
  const hit = fs.find((x) => x.info.edge === eBotRim);
  assert.ok(hit, 'faceShade must propagate parity across the donut hole to force far rim edge');
  assert.deepEqual(hit.sets, [['e', eBotRim, E_ON]]);
  assert.ok(hit.info.facesIn.length >= 9, 'faceShade hint overlay should include all 9 squares of the donut hole');

  // 2. Soundness fuzz on random unique shaped boards (interior holes + exterior cutouts)
  const rng = mulberry32(202612);
  let checked = 0, solvedCount = 0;
  const rulesSeen = new Set();
  for (let attempt = 0; attempt < 900 && checked < 35; attempt++) {
    const rows = 6, cols = 6;
    const voids = attempt % 2 === 0
      // Donut / interior holes
      ? [{ r: 2, c: 2 }, { r: 2, c: 3 }, { r: 3, c: 2 }, { r: 3, c: 3 }]
      // Cut-off corners + interior hole
      : [{ r: 0, c: 0 }, { r: 0, c: 5 }, { r: 5, c: 0 }, { r: 5, c: 5 }, { r: 2, c: 2 }];
    const empty = compile({ name: 'sh_e', rows, cols, voids, clues: [] });
    const solRes = solve(empty, { limit: 1, maxNodes: 8000, rng });
    if (!solRes.count) continue;
    const truth = solRes.solutions[0];
    const clues = [];
    for (let i = 0; i < empty.N; i++) {
      if (empty.isVoid[i]) continue;
      const dirs = [];
      for (let d = 0; d < 4; d++) { const x = empty.ed[i * 4 + d]; if (x >= 0 && truth.e[x] === E_ON) dirs.push(d); }
      if (dirs.length !== 2) continue;
      const straight = ((dirs[0] ^ dirs[1]) & 1) === 0;
      const ext0 = empty.ed2[i * 4 + dirs[0]], ext1 = empty.ed2[i * 4 + dirs[1]];
      const s0 = ext0 >= 0 && truth.e[ext0] === E_ON, s1 = ext1 >= 0 && truth.e[ext1] === E_ON;
      if (straight && !(s0 && s1) && rng() < 0.85) clues.push({ r: (i / cols) | 0, c: i % cols, t: 'W' });
      else if (!straight && s0 && s1 && rng() < 0.85) clues.push({ r: (i / cols) | 0, c: i % cols, t: 'B' });
    }
    const P = compile({ name: `shf_${attempt}`, rows, cols, voids, clues });
    const exact = solve(P, { limit: 2, maxNodes: 25000 });
    if (exact.exceeded || exact.count !== 1) continue;
    checked++;
    const exactSol = exact.solutions[0];
    const r = rate(P);
    for (const s of r.steps) {
      if (!s.info?.bookkeeping) rulesSeen.add(s.rule);
      for (const [k, idx, val] of s.sets) {
        if (k === 'e') assert.equal(val, exactSol.e[idx], `UNSOUND edge by ${s.rule} on ${P.name}`);
        else if (k === 'c') assert.equal(val, exactSol.cell[idx], `UNSOUND cell by ${s.rule} on ${P.name}`);
      }
    }
    if (r.solved) {
      solvedCount++;
      assert.equal(encodeSolution(P, r.state), encodeSolution(P, exactSol));
    }
  }
  assert.ok(checked >= 25, `expected >= 25 unique shaped boards, got ${checked}`);
  assert.ok(solvedCount >= checked * 0.85, `expected rules to solve most shaped boards, got ${solvedCount}/${checked}`);
  assert.ok(rulesSeen.size >= 5, `expected >= 5 rules on shaped fuzz, saw ${[...rulesSeen].join(', ')}`);
});

test('symmetry uniqueness inference: copy, center, axisEdge, diagPair, twoCrossings, orbitClose, and safety', () => {
  // 1. Direct copy on flipH 4x4
  const pMirror = compile({
    name: 'sym_m', rows: 4, cols: 4,
    clues: [{ r: 0, c: 0, t: 'B' }, { r: 0, c: 3, t: 'B' }],
  });
  assert.ok(detectSymmetries(pMirror).some((s) => s.id === 'flipH'));
  const st1 = initialState(pMirror);
  st1.e[pMirror.ed[0 * 4 + 1]] = E_ON; // (0,0)-(0,1)
  const f1 = findSymmetry(pMirror, st1);
  assert.ok(f1.some((x) => x.info.kind === 'copy' && x.info.dst === pMirror.ed[3 * 4 + 3] && x.sets[0][2] === E_ON));

  // 2. rot180 oddxodd center avoidance (5x5 center (2,2) cannot be on the loop)
  const pRot = compile({
    name: 'sym_r', rows: 5, cols: 5,
    clues: [{ r: 0, c: 1, t: 'W' }, { r: 4, c: 3, t: 'W' }],
  });
  const fRot = findSymmetry(pRot, initialState(pRot));
  assert.ok(fRot.some((x) => x.info.kind === 'center' && x.sets.length === 4 && x.sets.every((s) => s[2] === E_OFF)));

  // 3. Odd-width flipH axisEdge (5x5 center column c=2 vertical edges cannot be ON)
  const pOddH = compile({
    name: 'sym_oh', rows: 5, cols: 5,
    clues: [{ r: 0, c: 1, t: 'W' }, { r: 0, c: 3, t: 'W' }],
  });
  const fOddH = findSymmetry(pOddH, initialState(pOddH));
  assert.ok(fOddH.some((x) => x.info.kind === 'axisEdge' && x.sets.length === 4));

  // 4. Diagonal transpose: diagPair + twoCrossings + orbitClose:earlyLoop
  const pDiag = compile({
    name: 'sym_d', rows: 6, cols: 6,
    clues: [{ r: 0, c: 0, t: 'B' }, { r: 5, c: 5, t: 'B' }, { r: 1, c: 4, t: 'W' }, { r: 4, c: 1, t: 'W' }],
  });
  // Two diagonal corners (0,0) and (5,5) are already LOOP -> twoCrossings forces all other 4 diagonal vertices OFF!
  const fDiag = findSymmetry(pDiag, initialState(pDiag));
  assert.ok(fDiag.some((x) => x.info.kind === 'twoCrossings' && x.info.onCount === 2 && x.sets.length >= 4));

  // Diagonal orbitClose:earlyLoop — draw (0,0)-(0,1)-(0,2) and its transpose (0,0)-(1,0)-(2,0);
  // adding (0,2)-(1,2) + its transpose (2,0)-(2,1) and then (1,2)-(2,2) + (2,1)-(2,2) closes a 3x3 box early!
  const pDiag2 = compile({
    name: 'sym_d2', rows: 6, cols: 6,
    clues: [{ r: 0, c: 0, t: 'B' }, { r: 4, c: 5, t: 'W' }, { r: 5, c: 4, t: 'W' }],
  });
  const stD = initialState(pDiag2);
  // Symmetric L-paths from (0,0): (0,0)-(0,1)-(0,2)-(1,2) and (0,0)-(1,0)-(2,0)-(2,1)
  const onD = [
    pDiag2.ed[(0 * 6 + 0) * 4 + 1], pDiag2.ed[(0 * 6 + 1) * 4 + 1], pDiag2.ed[(0 * 6 + 2) * 4 + 2],
    pDiag2.ed[(0 * 6 + 0) * 4 + 2], pDiag2.ed[(1 * 6 + 0) * 4 + 2], pDiag2.ed[(2 * 6 + 0) * 4 + 1],
  ];
  for (const x of onD) stD.e[x] = E_ON;
  // Leave other diagonal cells (2..5) open so twoCrossings does not fire first; (1,2)-(2,2) + (2,1)-(2,2) closes early!
  const fEarly = findSymmetry(pDiag2, stD);
  const hitEarly = fEarly.find((x) => x.info.kind === 'orbitClose' && x.info.reason === 'earlyLoop');
  assert.ok(hitEarly, 'expected symmetry orbitClose:earlyLoop to reject early closing across diagonal');
  assert.ok(hitEarly.sets.every((s) => s[2] === E_OFF));
  const expEarly = explainStep(pDiag2, { rule: 'symmetry', sets: hitEarly.sets, info: hitEarly.info });
  assert.ok(expEarly.text.includes('close a loop early'));

  // 5. Safety: solvedByRules MUST skip uniqueness-assuming symmetry rules
  const pAmbig = compile({ name: 'ambig_sym', rows: 4, cols: 4, clues: [] });
  assert.equal(findSymmetry(pAmbig, initialState(pAmbig), { noUniqueness: true }).length, 0);
  assert.equal(solvedByRules(pAmbig).solved, false);

  // 6. Soundness check on a sample of real masyu-symmetry puzzles where symmetry fires
  const symBook = parseCsv(fs.readFileSync(path.join(root, 'data', 'masyu-symmetry.csv'), 'utf8'));
  let symFired = 0;
  for (const raw of symBook.slice(440, 480)) {
    const P = compile({ ...raw });
    const sol = decodeSolution(P, raw.solution);
    const r = rate(P);
    for (const s of r.steps) {
      if (s.rule !== 'symmetry') continue;
      symFired++;
      for (const [k, idx, val] of s.sets) {
        if (k === 'e') assert.equal(val, sol.e[idx], `unsound symmetry edge on ${raw.name}`);
        else if (k === 'c') assert.equal(val, sol.cell[idx], `unsound symmetry cell on ${raw.name}`);
      }
      const exp = explainStep(P, s);
      assert.ok(exp.nudge && exp.text, `symmetry explanation missing on ${raw.name}`);
    }
  }
  assert.ok(symFired >= 5, `expected symmetry to fire on real masyu-symmetry puzzles, got ${symFired}`);
});

test('Slitherlink rules & faceSlither fire cleanly and are 100% sound on pure, +Masyu, and +Full-board puzzles', () => {
  // 1. Direct unit checks for named Slitherlink rules
  const P0 = compile({ name: 's0', rows: 4, cols: 4, clues: [], slither: [{ r: 1, c: 1, n: 0 }] });
  assert.equal(nextSteps(P0, initialState(P0)).rule, 'slitherZero');

  // Corner 3 forces both outer corner edges ON
  const Pc3 = compile({ name: 'sc3', rows: 4, cols: 4, clues: [], slither: [{ r: 0, c: 0, n: 3 }] });
  const rC3 = RULES.find((r) => r.id === 'slitherCorner').find(Pc3, initialState(Pc3));
  assert.equal(rC3.length, 1);
  assert.equal(rC3[0].sets.length, 2);
  assert.ok(rC3[0].sets.every((s) => s[2] === E_ON));

  // Corner 1 forces both outer corner edges OFF
  const Pc1 = compile({ name: 'sc1', rows: 4, cols: 4, clues: [], slither: [{ r: 0, c: 0, n: 1 }] });
  const rC1 = RULES.find((r) => r.id === 'slitherCorner').find(Pc1, initialState(Pc1));
  assert.equal(rC1.length, 1);
  assert.ok(rC1[0].sets.every((s) => s[2] === E_OFF));

  // Corner 2 (Medium slitherCorner2) forces outer extension edges along board border ON
  const Pc2 = compile({ name: 'sc2', rows: 4, cols: 4, clues: [], slither: [{ r: 0, c: 0, n: 2 }] });
  assert.equal(RULES.find((r) => r.id === 'slitherCorner').find(Pc2, initialState(Pc2)).length, 0);
  const rC2 = RULES.find((r) => r.id === 'slitherCorner2').find(Pc2, initialState(Pc2));
  assert.equal(rC2.length, 1);
  assert.equal(rC2[0].sets.length, 2);
  assert.ok(rC2[0].sets.every((s) => s[2] === E_ON));

  // Adjacent 3-3 negative guard: when ONLY two adjacent 3s exist, OR when surrounded ONLY by adjacent 1s
  // (which a 1x2 rectangle loop satisfies!), do NOT fire and do NOT report a face-parity conflict!
  const PadjOnly = compile({ name: 'sa_only', rows: 4, cols: 5, clues: [], slither: [{ r: 1, c: 1, n: 3 }, { r: 1, c: 2, n: 3 }] });
  assert.equal(RULES.find((r) => r.id === 'slitherAdjacent3').find(PadjOnly, initialState(PadjOnly)).length, 0);
  const PadjOnes = compile({
    name: 'sa_ones', rows: 4, cols: 5, clues: [],
    slither: [
      { r: 1, c: 1, n: 3 }, { r: 1, c: 2, n: 3 },
      { r: 0, c: 1, n: 1 }, { r: 0, c: 2, n: 1 },
      { r: 1, c: 0, n: 1 }, { r: 1, c: 3, n: 1 },
      { r: 2, c: 1, n: 1 }, { r: 2, c: 2, n: 1 },
    ],
  });
  assert.equal(solve(PadjOnes, { limit: 2 }).count, 1, '1x2 box must be the unique solution');
  assert.equal(RULES.find((r) => r.id === 'slitherAdjacent3').find(PadjOnes, initialState(PadjOnes)).length, 0);
  assert.equal(buildFaceParity(PadjOnes, initialState(PadjOnes), { useClues: true, useSlither: true }).conflict, false);
  assert.equal(rate(PadjOnes).solved, true, 'rate() must solve adjacent 3-3 surrounded by 1s cleanly');
  // With a third clue outside, adjacent 3-3 fires cleanly!
  const Padj = compile({ name: 'sa', rows: 5, cols: 5, clues: [], slither: [{ r: 1, c: 1, n: 3 }, { r: 1, c: 2, n: 3 }, { r: 3, c: 3, n: 1 }] });
  const rAdj = RULES.find((r) => r.id === 'slitherAdjacent3').find(Padj, initialState(Padj));
  assert.equal(rAdj.length, 1);
  assert.equal(rAdj[0].sets.length, 5);

  // Direct slitherLineIn (Beginner: open 3 with 0 X), slitherReducedLineIn (Medium: 2 with 1 X, 1 with 2 X), slither1LineIn, and faceSlither checks
  const P3in = compile({ name: 's3in', rows: 5, cols: 5, clues: [], slither: [{ r: 1, c: 1, n: 3 }] });
  const st3in = initialState(P3in);
  st3in.e[P3in.ed[(1 * 5 + 1) * 4 + 0]] = E_ON; // line enters NW corner (1,1) from north
  const r3in = RULES.find((r) => r.id === 'slitherLineIn').find(P3in, st3in);
  assert.equal(r3in.length, 1);
  assert.equal(r3in[0].sets.length, 3);
  assert.equal(RULES.find((r) => r.id === 'slitherReducedLineIn').find(P3in, st3in).length, 0);

  // Reduced slitherReducedLineIn (Medium) on a 2 with 1 X: incoming line at NW corner forces the other open opposite side ON and blocks W exit
  const P2in = compile({ name: 's2in', rows: 5, cols: 5, clues: [], slither: [{ r: 1, c: 1, n: 2 }] });
  const st2in = initialState(P2in);
  const f2in = 1 * 4 + 1;
  st2in.e[P2in.faceEdges[f2in * 4 + 1]] = E_OFF; // east side of 2 is X
  st2in.e[P2in.ed[(1 * 5 + 1) * 4 + 0]] = E_ON;  // line enters NW corner (1,1) from north
  assert.equal(RULES.find((r) => r.id === 'slitherLineIn').find(P2in, st2in).length, 0);
  const r2in = RULES.find((r) => r.id === 'slitherReducedLineIn').find(P2in, st2in);
  assert.equal(r2in.length, 1);
  assert.equal(r2in[0].sets.length, 2); // south side ON + west outside exit OFF
  assert.ok(r2in[0].sets.some(([k, x, v]) => k === 'e' && x === P2in.faceEdges[f2in * 4 + 2] && v === E_ON));
  assert.ok(r2in[0].sets.some(([k, x, v]) => k === 'e' && x === P2in.ed[(1 * 5 + 1) * 4 + 3] && v === E_OFF));

  // Reduced slitherReducedLineIn (Medium) on a 1 with 2 X's: incoming line at NW corner must enter the 1, blocking west outside exit
  const P1x = compile({ name: 's1x', rows: 5, cols: 5, clues: [], slither: [{ r: 1, c: 1, n: 1 }] });
  const st1x = initialState(P1x);
  st1x.e[P1x.faceEdges[f2in * 4 + 1]] = E_OFF;
  st1x.e[P1x.faceEdges[f2in * 4 + 2]] = E_OFF;
  st1x.e[P1x.ed[(1 * 5 + 1) * 4 + 0]] = E_ON;
  assert.equal(RULES.find((r) => r.id === 'slitherLineIn').find(P1x, st1x).length, 0);
  const r1x = RULES.find((r) => r.id === 'slitherReducedLineIn').find(P1x, st1x);
  assert.equal(r1x.length, 1);
  assert.deepEqual(r1x[0].sets, [['e', P1x.ed[(1 * 5 + 1) * 4 + 3], E_OFF]]);

  const P1in = compile({ name: 's1in', rows: 5, cols: 5, clues: [], slither: [{ r: 1, c: 1, n: 1 }] });
  const st1in = initialState(P1in);
  st1in.e[P1in.ed[(1 * 5 + 1) * 4 + 0]] = E_ON;
  st1in.e[P1in.ed[(1 * 5 + 1) * 4 + 3]] = E_OFF;
  const r1in = RULES.find((r) => r.id === 'slither1LineIn').find(P1in, st1in);
  assert.equal(r1in.length, 1);
  assert.equal(r1in[0].sets.length, 2);

  // faceSlither parity: 0 at (0,0) makes (0,1) Outside (same as top border) -> 2 at (0,1) has 2 SAME neighbors -> forces bottom & right ON
  const Pfs = compile({ name: 'sfs', rows: 4, cols: 4, clues: [], slither: [{ r: 0, c: 0, n: 0 }, { r: 0, c: 1, n: 2 }, { r: 2, c: 2, n: 2 }] });
  const rfs = findFaceSlither(Pfs, initialState(Pfs));
  assert.ok(rfs.length >= 2, 'findFaceSlither must deduce forced edges from 0-2 border parity');

  // slitherPair neighbor-pair laws for 2 (2 Inside / 2 Outside), 1 (3 match / 1 differs), and 3 (3 differ / 1 matches)
  // 1) Interior 2 with two Outside neighbors (top & left) forces both bottom and right neighbors Inside; 3 Outside neighbors -> conflict
  const Pp2 = compile({ name: 'sp2', rows: 5, cols: 5, clues: [], slither: [{ r: 1, c: 1, n: 2 }] });
  const stP2 = initialState(Pp2);
  // Anchor (0,1) Outside via top border X, and (1,0) Outside via left border X
  stP2.e[Pp2.faceEdges[1 * 4 + 0]] = E_OFF; // top edge of (0,1)
  stP2.e[Pp2.faceEdges[4 * 4 + 3]] = E_OFF; // left edge of (1,0)
  const fp2 = buildFaceParity(Pp2, stP2, { useClues: true, useSlither: true });
  assert.equal(fp2.conflict, false);
  assert.equal(fp2.relate(fp2.EXT, 1 * 4 + 2), 1, 'right neighbor of 2 must be Inside');
  assert.equal(fp2.relate(fp2.EXT, 2 * 4 + 1), 1, 'bottom neighbor of 2 must be Inside');
  // Adding a 3rd Outside neighbor on the 2 triggers immediate conflict
  stP2.e[Pp2.faceEdges[6 * 4 + 1]] = E_OFF; // (1,2)-(1,3) X
  stP2.e[Pp2.faceEdges[7 * 4 + 1]] = E_OFF; // (1,3) right border X -> (1,2) Outside
  assert.equal(buildFaceParity(Pp2, stP2, { useClues: true, useSlither: true }).conflict, true);

  // 2) Interior 1 with two opposite-colored neighbors forces its other two edges OFF; with two same-colored neighbors matches them
  const Pp1 = compile({ name: 'sp1', rows: 5, cols: 5, clues: [], slither: [{ r: 1, c: 1, n: 1 }] });
  const stP1 = initialState(Pp1);
  stP1.e[Pp1.faceEdges[1 * 4 + 0]] = E_ON;  // (0,1) Inside
  stP1.e[Pp1.faceEdges[4 * 4 + 3]] = E_OFF; // (1,0) Outside
  const fp1 = buildFaceParity(Pp1, stP1, { useClues: true, useSlither: true });
  assert.equal(fp1.relate(5, 6), 0, '1 with opposite top/left must match right neighbor (edge OFF)');
  assert.equal(fp1.relate(5, 9), 0, '1 with opposite top/left must match bottom neighbor (edge OFF)');

  // 3) Interior 3 with two same-colored neighbors is opposite them; with two opposite neighbors is opposite the other two
  const Pp3 = compile({ name: 'sp3', rows: 5, cols: 5, clues: [], slither: [{ r: 1, c: 1, n: 3 }] });
  const stP3 = initialState(Pp3);
  stP3.e[Pp3.faceEdges[1 * 4 + 0]] = E_OFF; // (0,1) Outside
  stP3.e[Pp3.faceEdges[4 * 4 + 3]] = E_OFF; // (1,0) Outside
  const fp3 = buildFaceParity(Pp3, stP3, { useClues: true, useSlither: true });
  assert.equal(fp3.relate(fp3.EXT, 5), 1, '3 with two Outside neighbors must be Inside');

  // Regression: classifyImagine with a 'g' (gray cell) step must treat idx as a cell, not an edge index
  const Pgray = compile({ name: 'gcls', rows: 5, cols: 5, clues: [{ r: 4, c: 4, t: 'G' }] });
  const clsG = classifyImagine(
    Pgray, initialState(Pgray), -1,
    [{ rule: 'grayMustBeBlack', sets: [['g', 24, BLACK]], info: { cell: 24 } }],
    { kind: 'blackBroken', cell: 24 }, false, 24,
  );
  assert.equal(clsG.rule, 'imagineLocal');
  assert.equal(clsG.maxDist, 0);

  // Diagonal 3-3 and diagonal 3-2-3
  const Pdiag3 = compile({ name: 'sd3', rows: 5, cols: 5, clues: [], slither: [{ r: 1, c: 1, n: 3 }, { r: 2, c: 2, n: 3 }] });
  assert.equal(RULES.find((r) => r.id === 'slitherDiag3').find(Pdiag3, initialState(Pdiag3)).length, 1);
  const Pdiag32 = compile({ name: 'sd32', rows: 6, cols: 6, clues: [], slither: [{ r: 1, c: 1, n: 3 }, { r: 2, c: 2, n: 2 }, { r: 3, c: 3, n: 3 }] });
  assert.equal(RULES.find((r) => r.id === 'slitherDiag32').find(Pdiag32, initialState(Pdiag32)).length, 1);

  // slitherReducedExit: reduced 3 (2 ON) and reduced 2 (1 ON + 1 OFF) at corner needing 1 of 2 sides (Medium, w=11)
  const Pre = compile({ name: 'sre', rows: 4, cols: 4, clues: [], slither: [{ r: 0, c: 2, n: 3 }, { r: 2, c: 1, n: 2 }] });
  const stRe = initialState(Pre);
  // Top-right 3 at (0,2): top & right ON, down from SW corner (1,2) OFF -> left (1,1)-(1,2) must be ON
  const f3 = 0 * 3 + 2;
  stRe.e[Pre.faceEdges[f3 * 4 + 0]] = E_ON;
  stRe.e[Pre.faceEdges[f3 * 4 + 1]] = E_ON;
  stRe.e[Pre.ed[(1 * 4 + 2) * 4 + 2]] = E_OFF;
  // Bottom-center 2 at (2,1): bottom ON, right OFF, up from NW corner (2,1) ON -> left (2,0)-(2,1) must be OFF
  const f2 = 2 * 3 + 1;
  stRe.e[Pre.faceEdges[f2 * 4 + 2]] = E_ON;
  stRe.e[Pre.faceEdges[f2 * 4 + 1]] = E_OFF;
  stRe.e[Pre.ed[(2 * 4 + 1) * 4 + 0]] = E_ON;
  const reRule = RULES.find((r) => r.id === 'slitherReducedExit');
  assert.equal(reRule.tier, 'Medium');
  assert.equal(reRule.weight, 11);
  const reSteps = reRule.find(Pre, stRe);
  const re3 = reSteps.find((s) => s.info.face === f3);
  const re2 = reSteps.find((s) => s.info.face === f2);
  assert.ok(re3 && re3.sets[0][1] === Pre.ed[(1 * 4 + 2) * 4 + 3] && re3.sets[0][2] === E_ON, 'reduced 3 must draw remaining outside exit');
  assert.ok(re2 && re2.sets[0][1] === Pre.ed[(2 * 4 + 1) * 4 + 3] && re2.sets[0][2] === E_OFF, 'reduced 2 must cross out second outside exit');
  const expRe3 = explainStep(Pre, { rule: reRule.id, tier: reRule.tier, weight: reRule.weight, ...re3 }, stRe);
  assert.ok(expRe3 && expRe3.text.includes('already has 2 sides drawn') && expRe3.nudge);

  // slitherPair: 2-clue bounded local lookahead (Hard, w=42)
  const Psp = compile({ name: 'spair', rows: 4, cols: 4, clues: [], slither: [{ r: 1, c: 1, n: 2 }, { r: 1, c: 2, n: 1 }] });
  const stSp = initialState(Psp);
  const fA = 1 * 3 + 1;
  stSp.e[Psp.faceEdges[fA * 4 + 0]] = E_ON;  // top of A: (1,1)-(1,2)
  stSp.e[Psp.faceEdges[(0 * 3 + 1) * 4 + 1]] = E_OFF; // (0,2)-(1,2)
  stSp.e[Psp.faceEdges[(2 * 3 + 1) * 4 + 1]] = E_OFF; // (2,2)-(3,2)
  const spRule = RULES.find((r) => r.id === 'slitherPair');
  assert.equal(spRule.tier, 'Hard');
  assert.equal(spRule.weight, 42);
  const spSteps = spRule.find(Psp, stSp);
  assert.equal(spSteps.length, 2, 'slitherPair should rule out both right and bottom edges of A');
  const ruledOut = new Set(spSteps.map((s) => s.sets[0][1]));
  assert.ok(ruledOut.has(Psp.faceEdges[fA * 4 + 1]), 'right edge of A should be ruled out');
  assert.ok(ruledOut.has(Psp.faceEdges[fA * 4 + 2]), 'bottom edge of A should be ruled out');
  for (const s of spSteps) assert.equal(s.sets[0][2], E_OFF);
  const spExp = explainStep(Psp, { rule: spRule.id, tier: spRule.tier, weight: spRule.weight, ...spSteps[0] }, stSp);
  assert.ok(spExp && spExp.text && spExp.nudge, 'slitherPair should produce text and nudge');
  assert.ok(spExp.faces && spExp.faces.clue && spExp.faces.problem, 'slitherPair should highlight both clues');

  // 2. Soundness fuzz across pure Slitherlink, Slitherlink+Masyu, and Slitherlink+Full-board
  const rng = mulberry32(20261125);
  let checkedPure = 0, checkedHybrid = 0, checkedFull = 0, solvedTotal = 0;
  const slitherRulesSeen = new Set();

  const faceCounts = (P, truth) => {
    const out = [];
    const fr = P.rows - 1, fc = P.cols - 1;
    for (let r = 0; r < fr; r++) {
      for (let c = 0; c < fc; c++) {
        const f4 = (r * fc + c) * 4;
        let cnt = 0;
        for (let d = 0; d < 4; d++) {
          const x = P.faceEdges[f4 + d];
          if (x >= 0 && truth.e[x] === E_ON) cnt++;
        }
        if (cnt <= 3) out.push({ r, c, n: cnt });
      }
    }
    return out;
  };

  for (let attempt = 0; attempt < 900 && (checkedPure < 25 || checkedHybrid < 20 || checkedFull < 15); attempt++) {
    const mode = attempt % 3; // 0: pure, 1: slither+masyu, 2: slither+full
    if (mode === 0 && checkedPure >= 25) continue;
    if (mode === 1 && checkedHybrid >= 20) continue;
    if (mode === 2 && checkedFull >= 15) continue;
    const rows = mode === 2 ? 4 : (4 + (attempt % 2));
    const cols = mode === 2 ? 6 : (4 + ((attempt >> 1) % 2));
    const empty = compile({ name: 'se', rows, cols, clues: [], fullBoard: mode === 2 });
    const solRes = solve(empty, { limit: 1, maxNodes: 4000, rng });
    if (!solRes.count) continue;
    const truth = solRes.solutions[0];

    const allFaces = faceCounts(empty, truth);
    const slither = allFaces.filter(() => rng() < (mode === 0 ? 0.65 : mode === 1 ? 0.35 : 0.45));
    if (!slither.length) continue;

    const clues = [];
    if (mode === 1) {
      for (let i = 0; i < empty.N; i++) {
        const dirs = [];
        for (let d = 0; d < 4; d++) { const x = empty.ed[i * 4 + d]; if (x >= 0 && truth.e[x] === E_ON) dirs.push(d); }
        if (dirs.length !== 2) continue;
        const straight = ((dirs[0] ^ dirs[1]) & 1) === 0;
        const ext0 = empty.ed2[i * 4 + dirs[0]], ext1 = empty.ed2[i * 4 + dirs[1]];
        const s0 = ext0 >= 0 && truth.e[ext0] === E_ON, s1 = ext1 >= 0 && truth.e[ext1] === E_ON;
        if (straight && !(s0 && s1) && rng() < 0.3) clues.push({ r: (i / cols) | 0, c: i % cols, t: 'W' });
        else if (!straight && s0 && s1 && rng() < 0.3) clues.push({ r: (i / cols) | 0, c: i % cols, t: 'B' });
      }
      if (!clues.length) continue;
    }

    const P = compile({ name: `slf_${mode}_${attempt}`, rows, cols, clues, slither, fullBoard: mode === 2 });
    const exact = solve(P, { limit: 2, maxNodes: 30000 });
    if (exact.exceeded || exact.count !== 1) continue;
    if (mode === 0) checkedPure++;
    else if (mode === 1) checkedHybrid++;
    else checkedFull++;

    const exactSol = exact.solutions[0];
    const exactFaces = facesFromSolvedLoop(P, exactSol.e);
    const r = rate(P);
    for (const s of r.steps) {
      if (s.rule.startsWith('slither') || s.rule === 'faceSlither') slitherRulesSeen.add(s.rule);
      for (const [k, idx, val] of s.sets) {
        if (k === 'e') assert.equal(val, exactSol.e[idx], `UNSOUND edge by ${s.rule} on ${P.name}`);
        else if (k === 'c') assert.equal(val, exactSol.cell[idx], `UNSOUND cell by ${s.rule} on ${P.name}`);
        else if (k === 'f') assert.equal(val, exactFaces[idx], `UNSOUND face by ${s.rule} on ${P.name}`);
      }
    }
    if (r.solved) {
      solvedTotal++;
      assert.equal(encodeSolution(P, r.state), encodeSolution(P, exactSol));
    }
  }
  const totalChecked = checkedPure + checkedHybrid + checkedFull;
  assert.ok(checkedPure >= 20, `expected >= 20 unique pure Slitherlink boards, got ${checkedPure}`);
  assert.ok(checkedHybrid >= 15, `expected >= 15 unique Slitherlink+Masyu boards, got ${checkedHybrid}`);
  assert.ok(checkedFull >= 10, `expected >= 10 unique Slitherlink+Full boards, got ${checkedFull}`);
  assert.ok(solvedTotal >= totalChecked * 0.9, `expected rules to solve >= 90% of Slitherlink boards, got ${solvedTotal}/${totalChecked}`);
  assert.ok(slitherRulesSeen.size >= 4, `expected >= 4 Slitherlink rules to fire, saw ${[...slitherRulesSeen].join(', ')}`);
});

test('findSlitherCorner2 handles blocked contDir via OFF cell symmetrically', () => {
  // Put a 2 at interior face (1,1) and block corner (1,1),
  // then at adjacent corner (1,2) block contDir (R -> (1,3)) via st.cell[(1,3)] = OFF while keeping edge (1,2)-(1,3) E_UNKNOWN!
  const P = compile({ name: 'sc2_off', rows: 5, cols: 5, clues: [], slither: [{ r: 1, c: 1, n: 2 }] });
  const st = initialState(P);
  // Block top-left corner (1,1) of face (1,1): U -> (0,1) and L -> (1,0)
  st.e[P.ed[(1 * 5 + 1) * 4 + 0]] = E_OFF;
  st.e[P.ed[(1 * 5 + 1) * 4 + 3]] = E_OFF;
  // At adjacent corner (1,2): contDir = R -> (1,3), perpOutDir = U -> (0,2).
  // Mark (1,3) OFF while leaving edge (1,2)-(1,3) E_UNKNOWN -> must force perpOutDir edge (1,2)-(0,2) ON!
  st.cell[1 * 5 + 3] = OFF;
  const cornerRule = RULES.find((r) => r.id === 'slitherCorner2');
  const fs = cornerRule.find(P, st);
  const perpEdge = P.ed[(1 * 5 + 2) * 4 + 0];
  assert.ok(fs.some((f) => f.sets.some(([k, x, v]) => k === 'e' && x === perpEdge && v === E_ON)),
    'expected blocked-via-OFF contDir to force perpendicular exit ON');
});

test('cross-family hybrid rules (slitherStraightCorner, slitherMustVisitCorner, blackMustVisitReach) fire cleanly', () => {
  // 1. slitherStraightCorner: white circle on TL corner (1,1) of 3 square (1,1) forces S & E sides ON
  const Psc3 = compile({ name: 'hsc3', rows: 4, cols: 4, clues: [{ r: 1, c: 1, t: 'W' }], slither: [{ r: 1, c: 1, n: 3 }] });
  const rSC = RULES.find((r) => r.id === 'slitherStraightCorner');
  const f3 = rSC.find(Psc3, initialState(Psc3));
  const f4 = (1 * 3 + 1) * 4;
  assert.ok(f3.some((f) => f.sets.some(([k, x, v]) => k === 'e' && x === Psc3.faceEdges[f4 + 1] && v === E_ON)
    && f.sets.some(([k, x, v]) => k === 'e' && x === Psc3.faceEdges[f4 + 2] && v === E_ON)),
    'white circle on corner of 3 square must force both opposite sides ON');

  // 1b. slitherStraightCorner with Mid-loop vertex dot on corner of 1 square forces both opposite sides OFF
  const Psc1 = compile({ name: 'hsc1', rows: 4, cols: 4, clues: [], midloop: [{ r: 1, c: 1, dir: 'C' }], slither: [{ r: 1, c: 1, n: 1 }] });
  const f1 = rSC.find(Psc1, initialState(Psc1));
  assert.ok(f1.some((f) => f.sets.some(([k, x, v]) => k === 'e' && x === Psc1.faceEdges[f4 + 1] && v === E_OFF)
    && f.sets.some(([k, x, v]) => k === 'e' && x === Psc1.faceEdges[f4 + 2] && v === E_OFF)),
    'Mid-loop vertex dot on corner of 1 square must force both opposite sides OFF');

  // 2. slitherMustVisitCorner: Hamilton cycle corner (0,1) on top border of 1 square (0,1) has only 1 outside exit (L -> (0,0)),
  // forcing L ON and both opposite sides (E and S of square (0,1)) OFF
  const Pmv = compile({ name: 'hmv', rows: 4, cols: 4, clues: [], slither: [{ r: 0, c: 1, n: 1 }], fullBoard: true });
  const rMV = RULES.find((r) => r.id === 'slitherMustVisitCorner');
  const fmv = rMV.find(Pmv, initialState(Pmv));
  const mvF4 = (0 * 3 + 1) * 4;
  const outL = Pmv.ed[(0 * 4 + 1) * 4 + 3];
  assert.ok(fmv.some((f) => f.sets.some(([k, x, v]) => k === 'e' && x === outL && v === E_ON)
    && f.sets.some(([k, x, v]) => k === 'e' && x === Pmv.faceEdges[mvF4 + 1] && v === E_OFF)
    && f.sets.some(([k, x, v]) => k === 'e' && x === Pmv.faceEdges[mvF4 + 2] && v === E_OFF)),
    'must-visit border corner of 1 square must force its single outside exit ON and opposite sides OFF');

  // 3. blackMustVisitReach: Black circle at (0,1) next to Hamilton cycle dot (0,2) on top border -> forces (0,2)-(0,3) ON
  const Pbm = compile({ name: 'hbm', rows: 4, cols: 4, clues: [{ r: 0, c: 1, t: 'B' }], fullBoard: true });
  const rBM = RULES.find((r) => r.id === 'blackMustVisitReach');
  const fbm = rBM.find(Pbm, initialState(Pbm));
  const farE = Pbm.ed[(0 * 4 + 2) * 4 + 1];
  assert.ok(fbm.some((f) => f.sets.some(([k, x, v]) => k === 'e' && x === farE && v === E_ON)),
    'must-visit border dot next to black circle must force far straight edge ON');
});

test('Area 51 hybrid rules (corralThroughSlither3, slitherBlackCorner) fire soundly and explain cleanly', () => {
  // 1. corralThroughSlither3: 5x5 faces (6x6 vertices), Corral 8 at (2,2), Slitherlink 3 at (2,3) caps Right at 1
  const Pcs = compile({
    name: 'hcs3', rows: 6, cols: 6, clues: [],
    corral: [{ r: 2, c: 2, n: 8 }],
    slither: [{ r: 2, c: 3, n: 3 }],
  });
  const rCS = RULES.find((r) => r.id === 'corralThroughSlither3');
  const fcs = rCS.find(Pcs, initialState(Pcs));
  assert.ok(fcs.length > 0, 'corralThroughSlither3 should fire when Slitherlink 3 caps a Corral ray');
  const step0 = { rule: 'corralThroughSlither3', info: fcs[0].info, sets: fcs[0].sets };
  const expCS = explainStep(Pcs, step0);
  assert.ok(expCS.text.includes('the 3 at') && expCS.nudge.includes('Corral 8'));

  // 2. slitherBlackCorner: 4x4 vertices, Slitherlink 2 at (1,1), Black circle at (1,1), Right edge drawn -> Top edge OFF
  const Psb = compile({
    name: 'hsb2', rows: 4, cols: 4,
    clues: [{ r: 1, c: 1, t: 'B' }],
    slither: [{ r: 1, c: 1, n: 2 }],
  });
  const stSb = initialState(Psb);
  const f4 = (1 * 3 + 1) * 4;
  stSb.e[Psb.faceEdges[f4 + 1]] = E_ON;
  const rSB = RULES.find((r) => r.id === 'slitherBlackCorner');
  const fsb = rSB.find(Psb, stSb);
  assert.ok(fsb.some((f) => f.sets.some(([k, x, v]) => k === 'e' && x === Psb.faceEdges[f4 + 0] && v === E_OFF)),
    'slitherBlackCorner must cross out Top edge when Right edge of 2 is drawn');
  const expSB = explainStep(Psb, { rule: 'slitherBlackCorner', info: fsb[0].info, sets: fsb[0].sets });
  assert.ok(expSB.text.includes('black circle') && expSB.nudge.includes('Slitherlink 2'));

  // 3. slither3GrayWhite: a gray circle on any corner of a Slitherlink 3 must be white
  // Exhaustive soundness check: a Black circle on any corner of an interior 3 has 0 valid loops on 5x5.
  for (const [r, c] of [[1, 1], [1, 2], [2, 2], [2, 1]]) {
    const Pimp = compile({ name: `imp_${r}_${c}`, rows: 5, cols: 5, clues: [{ r, c, t: 'B' }], slither: [{ r: 1, c: 1, n: 3 }] });
    assert.equal(solve(Pimp, { limit: 1 }).solutions.length, 0, `black circle at (${r},${c}) on Slitherlink 3 must be impossible`);
  }
  const Psg = compile({
    name: 'hsg3', rows: 6, cols: 6,
    clues: [{ r: 2, c: 2, t: 'G' }],
    slither: [{ r: 2, c: 2, n: 3 }],
  });
  const rSG = RULES.find((r) => r.id === 'slither3GrayWhite');
  const fsg = rSG.find(Psg, initialState(Psg));
  assert.ok(fsg.some((f) => f.sets.some(([k, i, v]) => k === 'g' && i === 2 * 6 + 2 && v === 1)),
    'slither3GrayWhite must resolve gray circle on corner of Slitherlink 3 to WHITE');
  const stepSG = nextStep(Psg, initialState(Psg));
  assert.equal(stepSG.rule, 'slither3GrayWhite');
  const expSG = explainStep(Psg, stepSG);
  assert.ok(expSG.text.includes('must be white') && expSG.nudge.includes('Slitherlink 3'));
  assert.deepEqual(expSG.roles.clue, [2 * 6 + 2]);
  assert.deepEqual(expSG.faces.clue, [2 * 5 + 2]);
});

test('cross-family hybrid rules (slither3Gerade2, blackTurnBlock, cap1StraightBlock, straightLenMismatch, cap1MustVisitTurn) fire soundly and explain cleanly', () => {
  // 1. slither3Gerade2: Geradeweg 2 on any corner of Slitherlink 3 cannot turn -> forces opposite 2 sides ON
  // Exhaustive soundness check: every valid 5x5 loop with Slitherlink 3 at (1,1) & Geradeweg 2 at (1,1) uses right & bot sides.
  const Psg2 = compile({
    name: 'sg2', rows: 5, cols: 5, clues: [],
    slither: [{ r: 1, c: 1, n: 3 }],
    geradeweg: [{ r: 1, c: 1, n: 2 }],
  });
  const rSG2 = RULES.find((r) => r.id === 'slither3Gerade2');
  const fsg2 = rSG2.find(Psg2, initialState(Psg2));
  assert.ok(fsg2.length > 0, 'slither3Gerade2 should fire');
  const f4 = (1 * 4 + 1) * 4;
  const rightE = Psg2.faceEdges[f4 + 1], botE = Psg2.faceEdges[f4 + 2];
  assert.ok(fsg2[0].sets.some(([k, x, v]) => k === 'e' && x === rightE && v === E_ON));
  assert.ok(fsg2[0].sets.some(([k, x, v]) => k === 'e' && x === botE && v === E_ON));
  const solsSG2 = solve(Psg2, { limit: 20 }).solutions;
  assert.ok(solsSG2.length > 0);
  for (const s of solsSG2) {
    assert.equal(s.e[rightE], E_ON, 'every valid loop must draw right side of 3');
    assert.equal(s.e[botE], E_ON, 'every valid loop must draw bottom side of 3');
  }
  const expSG2 = explainStep(Psg2, { rule: 'slither3Gerade2', info: fsg2[0].info, sets: fsg2[0].sets });
  assert.ok(expSG2.text.includes('Geradeweg 2') && expSG2.text.includes('Slitherlink 3'));

  // 2. blackTurnBlock: Black Masyu at (2,2) next to Dark Shingoki 3 at (2,3) cannot go right -> goes left 2 cells
  const Pbt = compile({
    name: 'bt1', rows: 5, cols: 5,
    clues: [{ r: 2, c: 2, t: 'B' }],
    shingoki: [{ r: 2, c: 3, t: 'B', n: 3 }],
  });
  const rBT = RULES.find((r) => r.id === 'blackTurnBlock');
  const fbt = rBT.find(Pbt, initialState(Pbt));
  assert.ok(fbt.length > 0, 'blackTurnBlock should fire');
  const eRight = Pbt.ed[(2 * 5 + 2) * 4 + 1];
  const eLeft1 = Pbt.ed[(2 * 5 + 2) * 4 + 3], eLeft2 = Pbt.ed2[(2 * 5 + 2) * 4 + 3];
  assert.ok(fbt[0].sets.some(([k, x, v]) => k === 'e' && x === eRight && v === E_OFF));
  assert.ok(fbt[0].sets.some(([k, x, v]) => k === 'e' && x === eLeft1 && v === E_ON));
  assert.ok(fbt[0].sets.some(([k, x, v]) => k === 'e' && x === eLeft2 && v === E_ON));
  const expBT = explainStep(Pbt, { rule: 'blackTurnBlock', info: fbt[0].info, sets: fbt[0].sets });
  assert.ok(expBT.text.includes('dark Shingoki 3'));

  // 3. cap1StraightBlock: White Balance Loop 2 at (2,2) next to White Masyu at (2,3) -> edge between them OFF
  const Pcs = compile({
    name: 'csb1', rows: 5, cols: 5,
    clues: [{ r: 2, c: 3, t: 'W' }],
    balance: [{ r: 2, c: 2, t: 'W', n: 2 }],
  });
  const rCSB = RULES.find((r) => r.id === 'cap1StraightBlock');
  const fcsb = rCSB.find(Pcs, initialState(Pcs));
  assert.ok(fcsb.some((f) => f.sets.some(([k, x, v]) => k === 'e' && x === Pcs.ed[(2 * 5 + 2) * 4 + 1] && v === E_OFF)));
  const expCSB = explainStep(Pcs, { rule: 'cap1StraightBlock', info: fcsb[0].info, sets: fcsb[0].sets });
  assert.ok(expCSB.text.includes('white Balance Loop 2') && expCSB.text.includes('white circle'));

  // 4. straightLenMismatch: Geradeweg 3 at (2,2) next to White Shingoki 2 at (2,3) -> edge OFF
  const Pslm = compile({
    name: 'slm1', rows: 5, cols: 5, clues: [],
    geradeweg: [{ r: 2, c: 2, n: 3 }],
    shingoki: [{ r: 2, c: 3, t: 'W', n: 2 }],
  });
  const rSLM = RULES.find((r) => r.id === 'straightLenMismatch');
  const fslm = rSLM.find(Pslm, initialState(Pslm));
  assert.ok(fslm.some((f) => f.sets.some(([k, x, v]) => k === 'e' && x === Pslm.ed[(2 * 5 + 2) * 4 + 1] && v === E_OFF)));
  const expSLM = explainStep(Pslm, { rule: 'straightLenMismatch', info: fslm[0].info, sets: fslm[0].sets });
  assert.ok(expSLM.text.includes('Geradeweg 3') && expSLM.text.includes('white Shingoki 2'));

  // 5. cap1MustVisitTurn: Simple Loop border dot (0,2) next to Geradeweg 1 at (0,3) -> vertical edge (0,2)-(1,2) ON
  const Pcmv = compile({
    name: 'cmv1', rows: 4, cols: 5, clues: [], fullBoard: true,
    geradeweg: [{ r: 0, c: 3, n: 1 }],
  });
  const rCMV = RULES.find((r) => r.id === 'cap1MustVisitTurn');
  const fcmv = rCMV.find(Pcmv, initialState(Pcmv));
  const eDown = Pcmv.ed[(0 * 5 + 2) * 4 + 2];
  assert.ok(fcmv.some((f) => f.sets.some(([k, x, v]) => k === 'e' && x === eDown && v === E_ON)));
  const expCMV = explainStep(Pcmv, { rule: 'cap1MustVisitTurn', info: fcmv[0].info, sets: fcmv[0].sets });
  assert.ok(expCMV.text.includes('Geradeweg 1'));

  // 6. Generalized slitherStraightCorner with White Shingoki diamond on corner of Slitherlink 3
  const Psws = compile({
    name: 'sws1', rows: 5, cols: 5, clues: [],
    slither: [{ r: 1, c: 1, n: 3 }],
    shingoki: [{ r: 1, c: 1, t: 'W', n: 2 }],
  });
  const rSSC = RULES.find((r) => r.id === 'slitherStraightCorner');
  const fsws = rSSC.find(Psws, initialState(Psws));
  assert.ok(fsws.length > 0, 'slitherStraightCorner must fire for white Shingoki diamond');
  const expSWS = explainStep(Psws, { rule: 'slitherStraightCorner', info: fsws[0].info, sets: fsws[0].sets });
  assert.ok(expSWS.text.includes('white Shingoki diamond'));
});

test('grayCommonEdge fires when both White and Black force an edge on a gray circle', () => {
  // Gray circle on top-border (0, 2) of 5x5 grid with (0, 1)-(0, 2) crossed out?
  // No: if (0, 1)-(0, 2) is OFF, White is impossible horizontally (can only go... wait: White on top border MUST go horizontally!
  // Put Gray circle at (1, 0) on left border, with (0, 0)-(1, 0) OFF -> White must go... wait:
  // On left border (1, 0), Left edge doesn't exist, Up=(0,0)-(1,0), Down=(1,0)-(2,0), Right=(1,0)-(1,1).
  // If Up is OFF -> White is impossible vertically (no Up), impossible horizontally (no Left).
  // Put Gray circle at (0, 2) (top border, Up missing), and cross out Left=(0,1)-(0,2)? No, that blocks White too.
  // Instead: Gray circle at (1, 1) in 5x5, Up=(0,1)-(1,1) OFF, Left=(1,0)-(1,1) OFF? Then it's a corner (Black only).
  // Put Gray circle at (1, 1) with Up=(0,1)-(1,1) OFF, Right=(1,1)-(1,2) ON? No, if Right is ON, White can ONLY go horizontally (Left+Right ON), and Black (since Up is OFF, Down is only V leg!) MUST go Down+Right!
  //Wait: if Right is already ON, Left is forced ON by White (not Black), Down is forced ON by Black (not White).
  // What if Gray circle at (0, 1) on top border (Up missing), and (0,1)-(0,2) is ON? No, at (0,1) on top border (0,0)-(0,1) is length 1, so Left CANNOT go 2 straight!
  // Let's test on (0, 1) of 5x5: Up missing, Left=(0,0)-(0,1) length 1 (so Black CANNOT go Left; Black MUST go Right or Down!).
  // Wait: if (0,1)-(1,1) (Down) is blocked/not White? On top border, White MUST go horizontally (Left+Right ON), while Black can go Down+Right (cannot go Left because length 1!).
  // So BOTH White and Black require Right=(0,1)-(0,2) ON!!
  const Pg = compile({ name: 'gce', rows: 5, cols: 5, clues: [{ r: 0, c: 1, t: 'G' }] });
  const rGCE = RULES.find((r) => r.id === 'grayCommonEdge');
  const fg = rGCE.find(Pg, initialState(Pg));
  const rightE = Pg.ed[(0 * 5 + 1) * 4 + 1];
  assert.ok(fg.some((f) => f.sets.some(([k, x, v]) => k === 'e' && x === rightE && v === E_ON)),
    'grayCommonEdge must force Right edge ON when both White (horiz) and Black (Right+Down) require it');
  const expG = explainStep(Pg, { rule: 'grayCommonEdge', info: fg[0].info, sets: fg[0].sets });
  assert.ok(expG.text.includes('white or black'));
});

test('Slitherlink converse rules (slither1Exit, slither2DiagExit, slitherCorner2 opposite) fire soundly and explain cleanly', () => {
  // 1. slither1Exit: 1 square at (1,1) with Bottom & Left OFF -> remaining open sides meet at NE corner (1,2).
  //    With Up from (1,2) blocked -> Right from (1,2) forced ON; with Up ON -> Right forced OFF.
  const P1 = compile({ name: 'sl1x', rows: 4, cols: 4, clues: [], slither: [{ r: 1, c: 1, n: 1 }] });
  const r1X = RULES.find((r) => r.id === 'slither1Exit');
  const f4 = (1 * 3 + 1) * 4;
  const st1a = initialState(P1);
  st1a.e[P1.faceEdges[f4 + 2]] = E_OFF;
  st1a.e[P1.faceEdges[f4 + 3]] = E_OFF;
  const vNE = 1 * 4 + 2;
  st1a.e[P1.ed[vNE * 4 + 0]] = E_OFF;
  const h1a = r1X.find(P1, st1a);
  const eRight = P1.ed[vNE * 4 + 1];
  assert.ok(h1a.some((h) => h.sets.some(([k, x, v]) => k === 'e' && x === eRight && v === E_ON)), 'slither1Exit draws unblocked exit');
  assert.ok(explainStep(P1, { rule: 'slither1Exit', info: h1a[0].info, sets: h1a[0].sets }).text.includes('other exit is blocked'));

  const st1b = initialState(P1);
  st1b.e[P1.faceEdges[f4 + 2]] = E_OFF;
  st1b.e[P1.faceEdges[f4 + 3]] = E_OFF;
  st1b.e[P1.ed[vNE * 4 + 0]] = E_ON;
  const h1b = r1X.find(P1, st1b);
  assert.ok(h1b.some((h) => h.sets.some(([k, x, v]) => k === 'e' && x === eRight && v === E_OFF)), 'slither1Exit blocks second exit');
  assert.ok(explainStep(P1, { rule: 'slither1Exit', info: h1b[0].info, sets: h1b[0].sets }).text.includes('already enters'));

  // 2. slither2DiagExit: 2 square at (1,1) with line forced into NW (1,1) (Up ON, Left OFF).
  //    At opposite corner SE (2,2), Down OFF -> Right forced ON; Down ON -> Right forced OFF.
  const P2 = compile({ name: 'sl2d', rows: 4, cols: 4, clues: [], slither: [{ r: 1, c: 1, n: 2 }] });
  const r2D = RULES.find((r) => r.id === 'slither2DiagExit');
  const vNW = 1 * 4 + 1, vSE = 2 * 4 + 2;
  const st2a = initialState(P2);
  st2a.e[P2.ed[vNW * 4 + 0]] = E_ON;
  st2a.e[P2.ed[vNW * 4 + 3]] = E_OFF;
  st2a.e[P2.ed[vSE * 4 + 2]] = E_OFF;
  const h2a = r2D.find(P2, st2a);
  const seRight = P2.ed[vSE * 4 + 1];
  assert.ok(h2a.some((h) => h.sets.some(([k, x, v]) => k === 'e' && x === seRight && v === E_ON)), 'slither2DiagExit draws opposite exit');
  assert.ok(explainStep(P2, { rule: 'slither2DiagExit', info: h2a[0].info, sets: h2a[0].sets }).text.includes('opposite corner'));

  const st2b = initialState(P2);
  st2b.e[P2.ed[vNW * 4 + 0]] = E_ON;
  st2b.e[P2.ed[vNW * 4 + 3]] = E_OFF;
  st2b.e[P2.ed[vSE * 4 + 2]] = E_ON;
  const h2b = r2D.find(P2, st2b);
  assert.ok(h2b.some((h) => h.sets.some(([k, x, v]) => k === 'e' && x === seRight && v === E_OFF)), 'slither2DiagExit blocks opposite exit');

  // 3. slitherCorner2 opposite-corner coupling: 2 square at (0,0) (NW blocked by board corner).
  //    At opposite corner SE (1,1), Down OFF -> Right OFF; Down ON -> Right ON.
  const P2c = compile({ name: 'sl2c', rows: 4, cols: 4, clues: [], slither: [{ r: 0, c: 0, n: 2 }] });
  const rC2 = RULES.find((r) => r.id === 'slitherCorner2');
  const oppV = 1 * 4 + 1;
  const st2c = initialState(P2c);
  st2c.e[P2c.ed[oppV * 4 + 2]] = E_OFF;
  const h2c = rC2.find(P2c, st2c);
  const oppHit = h2c.find((h) => h.info.oppCell === oppV);
  assert.ok(oppHit && oppHit.sets.some(([k, x, v]) => k === 'e' && x === P2c.ed[oppV * 4 + 1] && v === E_OFF));
  assert.ok(explainStep(P2c, { rule: 'slitherCorner2', info: oppHit.info, sets: oppHit.sets }).text.includes('opposite corner'));

  // 4. slitherReducedCorner (Medium 8): 2 square at blocked corner with 1 opposite side OFF (needCorner) or ON (skipCorner).
  {
    const rRC = RULES.find((r) => r.id === 'slitherReducedCorner');
    assert.ok(rRC && rRC.tier === 'Medium' && rRC.cost === 8);
    const f0 = 0; // (0,0) square on P2c (NW blocked by board corner)
    const rcTop = P2c.faceEdges[f0 * 4 + 0];
    const rcRight = P2c.faceEdges[f0 * 4 + 1];
    const rcBot = P2c.faceEdges[f0 * 4 + 2];
    const rcLeft = P2c.faceEdges[f0 * 4 + 3];

    // Case A (needCorner): bottom OFF -> top ON, left ON, right OFF
    const stNeed = initialState(P2c);
    stNeed.e[rcBot] = E_OFF;
    const hNeed = rRC.find(P2c, stNeed);
    assert.equal(hNeed.length, 1);
    assert.equal(hNeed[0].info.mode, 'needCorner');
    assert.deepEqual(hNeed[0].sets, [['e', rcTop, E_ON], ['e', rcLeft, E_ON], ['e', rcRight, E_OFF]]);
    // Verify soundness across all solutions on this multi-solution board
    const solsNeed = solve(P2c, { limit: 50 }).solutions.filter((s) => s.e[rcBot] === E_OFF);
    assert.ok(solsNeed.length >= 2, 'needCorner fixture should have multiple solutions');
    for (const sol of solsNeed) {
      assert.equal(sol.e[rcTop], E_ON);
      assert.equal(sol.e[rcLeft], E_ON);
      assert.equal(sol.e[rcRight], E_OFF);
    }
    const expNeed = explainStep(P2c, { rule: 'slitherReducedCorner', info: hNeed[0].info, sets: hNeed[0].sets });
    assert.ok(expNeed.text.includes('both sides or neither') && expNeed.text.includes('must be used'), expNeed.text);

    // Case B (skipCorner): bottom ON -> top OFF, left OFF, right ON
    const stSkip = initialState(P2c);
    stSkip.e[rcBot] = E_ON;
    const hSkip = rRC.find(P2c, stSkip);
    assert.equal(hSkip.length, 1);
    assert.equal(hSkip[0].info.mode, 'skipCorner');
    assert.deepEqual(hSkip[0].sets, [['e', rcTop, E_OFF], ['e', rcLeft, E_OFF], ['e', rcRight, E_ON]]);
    const solsSkip = solve(P2c, { limit: 50 }).solutions.filter((s) => s.e[rcBot] === E_ON);
    assert.ok(solsSkip.length >= 2, 'skipCorner fixture should have multiple solutions');
    for (const sol of solsSkip) {
      assert.equal(sol.e[rcTop], E_OFF);
      assert.equal(sol.e[rcLeft], E_OFF);
      assert.equal(sol.e[rcRight], E_ON);
    }
    const expSkip = explainStep(P2c, { rule: 'slitherReducedCorner', info: hSkip[0].info, sets: hSkip[0].sets });
    assert.ok(expSkip.text.includes('both sides or neither') && expSkip.text.includes('cannot be used'), expSkip.text);
  }
});

test('Gray circle rules (grayDiag, graySameDiag, grayNoEarlyClose, neighbor grayWhiteNoTurn) fire soundly and explain cleanly', () => {
  // 1. grayDiag (forward diagonal parity via clueShade): gray at (3,3) on 5x5 cannot go right or down 2 steps
  //    (distance 1 to right and bottom borders), so if black it can only turn up-left -> NW != SE.
  //    With SE=(3,3) shaded Inside, clueShade deduces NW=(2,2) Outside.
  const Pgd = compile({ name: 'gd', rows: 5, cols: 5, clues: [{ r: 3, c: 3, t: 'G' }] });
  const stGd = initialState(Pgd);
  stGd.face = new Uint8Array(16);
  stGd.face[3 * 4 + 3] = 1; // SE = FACE_IN
  const rCS = RULES.find((r) => r.id === 'clueShade');
  const hGd = rCS.find(Pgd, stGd);
  const nwHit = hGd.find((h) => h.sets.some(([k, f, v]) => k === 'f' && f === 2 * 4 + 2 && v === 2));
  assert.ok(nwHit, 'clueShade must deduce NW=Outside from SE=Inside across restricted gray circle');
  const expGd = explainStep(Pgd, { rule: 'clueShade', sets: nwHit.sets, info: nwHit.info });
  assert.ok(expGd.text.includes('up-left') && !expGd.text.includes('(('), expGd.text);

  // 2. graySameDiag (converse): gray at (2,2) on 5x5 with NW=(1,1) and SE=(2,2) both shaded Inside -> BLACK.
  const Pgs = compile({ name: 'gsd', rows: 5, cols: 5, clues: [{ r: 2, c: 2, t: 'G' }] });
  const stGs = initialState(Pgs);
  stGs.face = new Uint8Array(16);
  stGs.face[1 * 4 + 1] = 1; // NW = FACE_IN
  stGs.face[2 * 4 + 2] = 1; // SE = FACE_IN
  const rGsd = RULES.find((r) => r.id === 'graySameDiag');
  const hGs = rGsd.find(Pgs, stGs);
  assert.ok(hGs.some((h) => h.sets.some(([k, idx, v]) => k === 'g' && idx === 2 * 5 + 2 && v === BLACK)),
    'graySameDiag must resolve gray circle with same-side diagonal squares to BLACK');
  const expGs = explainStep(Pgs, { rule: 'graySameDiag', sets: hGs[0].sets, info: hGs[0].info });
  assert.ok(expGs.text.includes('both Inside') && expGs.text.includes('black'), expGs.text);

  // 3. grayNoEarlyClose: gray at (2,2) on 5x5 has an open path (2,2)-(1,2)-(0,2)-(0,3)-(0,4)-(1,4)-(2,4)
  //    plus another clue at (4,0). Turning right from (2,2) makes it black and extends 2 steps into (2,4),
  //    closing a mini-loop early -> cross out (2,2)-(2,3).
  const Pne = compile({ name: 'gne', rows: 5, cols: 5, clues: [{ r: 2, c: 2, t: 'G' }, { r: 4, c: 0, t: 'W' }] });
  const stNe = initialState(Pne);
  const pathPairs = [
    [2 * 5 + 2, 0], [1 * 5 + 2, 0], [0 * 5 + 2, 1], [0 * 5 + 3, 1], [0 * 5 + 4, 2], [1 * 5 + 4, 2],
  ];
  for (const [v, d] of pathPairs) {
    applySets(stNe, [['e', Pne.ed[v * 4 + d], E_ON], ['c', v, LOOP], ['c', Pne.nb[v * 4 + d], LOOP]]);
  }
  const rGne = RULES.find((r) => r.id === 'grayNoEarlyClose');
  const hNe = rGne.find(Pne, stNe);
  const rightE = Pne.ed[(2 * 5 + 2) * 4 + 1];
  assert.ok(hNe.some((h) => h.sets.some(([k, x, v]) => k === 'e' && x === rightE && v === E_OFF)),
    'grayNoEarlyClose must cross out perpendicular turn that closes a 2-step black-leg mini-loop');
  const expNe = explainStep(Pne, { rule: 'grayNoEarlyClose', sets: hNe[0].sets, info: hNe[0].info });
  assert.ok(expNe.text.includes('two-cell leg') && expNe.text.includes('closing the loop early'), expNe.text);

  // 4. Extended grayWhiteNoTurn: gray at (0,2) on 5x5 (vertical blocked by top border), adjacent to white at (0,3)
  //    whose far neighbor (0,4) has its only perpendicular exit blocked -> horizontal white makes (0,3) unable to turn -> BLACK.
  const Pnb = compile({ name: 'gnb', rows: 5, cols: 5, clues: [{ r: 0, c: 2, t: 'G' }, { r: 0, c: 3, t: 'W' }] });
  const stNb = initialState(Pnb);
  // Block downward turn at (0,4) so forcedStraightReason(P, st, (0,3), RIGHT) is 'blocked'
  applySets(stNb, [['e', Pnb.ed[(0 * 5 + 4) * 4 + 2], E_OFF]]);
  const rGwn = RULES.find((r) => r.id === 'grayWhiteNoTurn');
  const hNb = rGwn.find(Pnb, stNb);
  assert.ok(hNb.some((h) => h.sets.some(([k, idx, v]) => k === 'g' && idx === 2 && v === BLACK) && h.info.neighborCell === 3),
    'grayWhiteNoTurn must reject white axis when adjacent white circle cannot turn on its far side');
  const expNb = explainStep(Pnb, { rule: 'grayWhiteNoTurn', sets: hNb[0].sets, info: hNb[0].info });
  assert.ok(expNb.text.includes('white circle') && expNb.text.includes('black circle'), expNb.text);
});

test('multi-solution soundness fuzz: every non-uniqueness rule agrees with ALL solutions on 2..60-solution boards', () => {
  const rng = mulberry32(20261225);
  const sampleBooks = [
    'intro-masyu', 'masyu-gray', 'masyu-8x8-hard',
    'intro-slither', 'slither-7x7-hard',
    'intro-midloop', 'midloop-7x7-hard',
    'intro-castle', 'castle-7x7-hard',
    'intro-corral', 'corral-7x7-hard',
    'geradeweg-intro', 'geradeweg-8x8-hard',
    'shingoki-intro', 'shingoki-gray-8x8', 'shingoki-8x8-hard',
    'balance-intro', 'balance-8x8-hard',
    'intro-myopia', 'uchisoto-intro',
    'entryexit-intro', 'detour-intro', 'blockslither-intro',
    'hybrid-corral-slither', 'hybrid-slither-masyu',
  ];

  const clueArrayFields = [
    'clues', 'slither', 'midloop', 'castle', 'corral', 'geradeweg',
    'shingoki', 'balance', 'myopia', 'inout', 'detour', 'givens',
  ];

  const dropRandomClues = (raw, k) => {
    const copy = { ...raw };
    const pools = [];
    for (const f of clueArrayFields) {
      if (Array.isArray(raw[f]) && raw[f].length > 1) {
        copy[f] = raw[f].slice();
        for (let i = 0; i < copy[f].length; i++) pools.push([f, i]);
      }
    }
    if (pools.length <= k) return null;
    const dropByField = new Map();
    for (let t = 0; t < k && pools.length; t++) {
      const idx = (rng() * pools.length) | 0;
      const [f, pos] = pools.splice(idx, 1)[0];
      if (!dropByField.has(f)) dropByField.set(f, new Set());
      dropByField.get(f).add(pos);
    }
    for (const [f, dropSet] of dropByField) {
      copy[f] = copy[f].filter((_, idx) => !dropSet.has(idx));
    }
    delete copy.solution;
    delete copy.rules;
    delete copy.tier;
    delete copy.score;
    return copy;
  };

  const grayKindAt = (P, e, cell) => {
    const b = cell * 4;
    const u = P.ed[b] >= 0 && e[P.ed[b]] === E_ON;
    const d = P.ed[b + 2] >= 0 && e[P.ed[b + 2]] === E_ON;
    const l = P.ed[b + 3] >= 0 && e[P.ed[b + 3]] === E_ON;
    const r = P.ed[b + 1] >= 0 && e[P.ed[b + 1]] === E_ON;
    return (u && d) || (l && r) ? WHITE : BLACK;
  };

  let boardsChecked = 0;
  let deductionsChecked = 0;
  const rulesExercised = new Set();

  for (const bookId of sampleBooks) {
    const rows = parseCsv(fs.readFileSync(path.join(root, 'data', `${bookId}.csv`), 'utf8'));
    let gotForBook = 0;
    for (let attempt = 0; attempt < 25 && gotForBook < 3; attempt++) {
      const base = rows[(rng() * rows.length) | 0];
      if (!base || base.rows * base.cols > 100) continue;
      const dropped = dropRandomClues(base, 1 + ((rng() * 3) | 0));
      if (!dropped) continue;
      let P;
      try { P = compile(dropped); } catch { continue; }
      const ex = solve(P, { limit: 61, maxNodes: 60000 });
      if (ex.exceeded || ex.count < 2 || ex.count > 60) continue;

      gotForBook++;
      boardsChecked++;
      const sols = ex.solutions;
      const solFaces = sols.map((s) => facesFromSolvedLoop(P, s.e));

      const r = rate(P, { without: ['symmetry'] });
      for (const step of r.steps) {
        if (!step.sets || !step.sets.length) continue;
        rulesExercised.add(step.rule);
        for (const [kind, idx, val] of step.sets) {
          deductionsChecked++;
          if (kind === 'e') {
            for (let si = 0; si < sols.length; si++) {
              assert.equal(
                val,
                sols[si].e[idx],
                `UNSOUND edge deduction by ${step.rule} on ${bookId}/${P.name} (${sols.length} sols) edge ${idx}: deduced ${val}, sol#${si} has ${sols[si].e[idx]}`,
              );
            }
          } else if (kind === 'c') {
            for (let si = 0; si < sols.length; si++) {
              assert.equal(
                val,
                sols[si].cell[idx],
                `UNSOUND cell deduction by ${step.rule} on ${bookId}/${P.name} (${sols.length} sols) cell ${idx}: deduced ${val}, sol#${si} has ${sols[si].cell[idx]}`,
              );
            }
          } else if (kind === 'f') {
            for (let si = 0; si < sols.length; si++) {
              assert.equal(
                val,
                solFaces[si][idx],
                `UNSOUND face deduction by ${step.rule} on ${bookId}/${P.name} (${sols.length} sols) face ${idx}: deduced ${val}, sol#${si} has ${solFaces[si][idx]}`,
              );
            }
          } else if (kind === 'g' || kind === 'sg') {
            for (let si = 0; si < sols.length; si++) {
              const actual = grayKindAt(P, sols[si].e, idx);
              assert.equal(
                val,
                actual,
                `UNSOUND ${kind} deduction by ${step.rule} on ${bookId}/${P.name} (${sols.length} sols) cell ${idx}: deduced ${val}, sol#${si} has ${actual}`,
              );
            }
          }
        }
      }
    }
  }

  assert.ok(boardsChecked >= 40, `expected >= 40 multi-solution boards checked, got ${boardsChecked}`);
  assert.ok(deductionsChecked >= 500, `expected >= 500 multi-solution deductions checked, got ${deductionsChecked}`);
  assert.ok(rulesExercised.size >= 40, `expected >= 40 distinct rules exercised, got ${rulesExercised.size}`);
});

test('L1-L3 rules (blackSandwich, blackDiagWhite, slither23) fire soundly and explain cleanly', () => {
  // 1. blackSandwich: blacks at (0,1) and (0,3) on 5x5 -> midpoint (0,2) has Up=border -> cross out Down (0,2)-(1,2)
  const Pbs = compile({ name: 'bs', rows: 5, cols: 5, clues: [{ r: 0, c: 1, t: 'B' }, { r: 0, c: 3, t: 'B' }] });
  const rBS = RULES.find((r) => r.id === 'blackSandwich');
  const hbs = rBS.find(Pbs, initialState(Pbs));
  const bsDown = Pbs.ed[(0 * 5 + 2) * 4 + 2];
  assert.ok(hbs.some((h) => h.sets.some(([k, x, v]) => k === 'e' && x === bsDown && v === E_OFF)), 'blackSandwich crosses out open sideways exit on border');
  assert.ok(explainStep(Pbs, { rule: 'blackSandwich', sets: hbs[0].sets, info: hbs[0].info }).text.includes('cannot turn'));

  // Interior blackSandwich: blacks at (2,1) and (2,3), Up blocked at (2,2) -> cross out Down
  const Pbs2 = compile({ name: 'bs2', rows: 5, cols: 5, clues: [{ r: 2, c: 1, t: 'B' }, { r: 2, c: 3, t: 'B' }] });
  const stBs2 = initialState(Pbs2);
  assert.equal(rBS.find(Pbs2, stBs2).length, 0, 'blackSandwich must not fire when both sideways exits are open');
  stBs2.e[Pbs2.ed[(2 * 5 + 2) * 4 + 0]] = E_OFF;
  const hbs2 = rBS.find(Pbs2, stBs2);
  assert.ok(hbs2.some((h) => h.sets.some(([k, x, v]) => k === 'e' && x === Pbs2.ed[(2 * 5 + 2) * 4 + 2] && v === E_OFF)));

  // 2. blackDiagWhite: 3 subcases on 6x6 with B at (2,2) and W at (1,3) (quadrant Up+Right)
  const Pbd = compile({ name: 'bdw', rows: 6, cols: 6, clues: [{ r: 2, c: 2, t: 'B' }, { r: 1, c: 3, t: 'W' }] });
  const rBD = RULES.find((r) => r.id === 'blackDiagWhite');
  // 2a. forcedSide: Up ON at B(2,2) -> Right OFF, Left 2 steps ON
  const stFs = initialState(Pbd);
  stFs.e[Pbd.ed[(2 * 6 + 2) * 4 + 0]] = E_ON;
  const hFs = rBD.find(Pbd, stFs).filter((h) => h.info.mode === 'forcedSide');
  assert.ok(hFs.length >= 1, 'blackDiagWhite forcedSide fires');
  assert.ok(hFs[0].sets.some(([k, x, v]) => k === 'e' && x === Pbd.ed[(2 * 6 + 2) * 4 + 1] && v === E_OFF));
  assert.ok(hFs[0].sets.some(([k, x, v]) => k === 'e' && x === Pbd.ed[(2 * 6 + 2) * 4 + 3] && v === E_ON));
  assert.ok(explainStep(Pbd, { rule: 'blackDiagWhite', sets: hFs[0].sets, info: hFs[0].info }).text.includes('diagonal white circle'));

  // 2b. oppCorner: opposite corner C=(3,1), turn into (2,1) ON -> cross out C->(3,2)
  const stOc = initialState(Pbd);
  stOc.e[Pbd.ed[(3 * 6 + 1) * 4 + 0]] = E_ON; // (3,1)-(2,1)
  const hOc = rBD.find(Pbd, stOc).filter((h) => h.info.mode === 'oppCorner');
  assert.ok(hOc.length >= 1, 'blackDiagWhite oppCorner fires');
  assert.ok(hOc[0].sets.some(([k, x, v]) => k === 'e' && x === Pbd.ed[(3 * 6 + 1) * 4 + 1] && v === E_OFF));
  assert.ok(explainStep(Pbd, { rule: 'blackDiagWhite', sets: hOc[0].sets, info: hOc[0].info }).text.includes('Turning at'));

  // 2c. oppDiagWhites: B(2,2), W1(1,3), W2(3,1); block (3,2)-(3,3) -> force (3,2)-(4,2) ON
  const Pbd2 = compile({ name: 'bdw2', rows: 6, cols: 6, clues: [{ r: 2, c: 2, t: 'B' }, { r: 1, c: 3, t: 'W' }, { r: 3, c: 1, t: 'W' }] });
  const stOd = initialState(Pbd2);
  stOd.e[Pbd2.ed[(3 * 6 + 2) * 4 + 1]] = E_OFF; // (3,2)-(3,3) OFF
  const hOd = rBD.find(Pbd2, stOd).filter((h) => h.info.mode === 'oppDiagWhites');
  assert.ok(hOd.length >= 1, 'blackDiagWhite oppDiagWhites fires');
  assert.ok(hOd[0].sets.some(([k, x, v]) => k === 'e' && x === Pbd2.ed2[(2 * 6 + 2) * 4 + 2] && v === E_ON));
  assert.ok(explainStep(Pbd2, { rule: 'blackDiagWhite', sets: hOd[0].sets, info: hOd[0].info }).text.includes('cannot flank'));

  // 3. slither23: 2 at (1,1), 3 at (1,2) on 4x4 vertex grid (3x3 faces)
  //    far2 is Left side of (1,1): (1,1)-(2,1). Outward collinear extensions from shared edge (1,2)-(2,2):
  //    Up from (1,2) = (0,2)-(1,2), Down from (2,2) = (2,2)-(3,2).
  const Ps23 = compile({ name: 's23', rows: 4, cols: 4, clues: [], slither: [{ r: 1, c: 1, n: 2 }, { r: 1, c: 2, n: 3 }] });
  const rS23 = RULES.find((r) => r.id === 'slither23');
  const far2E = Ps23.faceEdges[(1 * 3 + 1) * 4 + 3];
  const extUp = Ps23.ed[(1 * 4 + 2) * 4 + 0];
  const extDn = Ps23.ed[(2 * 4 + 2) * 4 + 2];

  // 3a. farOff: far2 OFF -> both outward extensions OFF
  const st23a = initialState(Ps23);
  st23a.e[far2E] = E_OFF;
  const h23a = rS23.find(Ps23, st23a);
  assert.ok(h23a.length >= 1 && h23a[0].info.mode === 'farOff');
  assert.ok(h23a[0].sets.some(([k, x, v]) => k === 'e' && x === extUp && v === E_OFF));
  assert.ok(h23a[0].sets.some(([k, x, v]) => k === 'e' && x === extDn && v === E_OFF));
  assert.ok(explainStep(Ps23, { rule: 'slither23', sets: h23a[0].sets, info: h23a[0].info }).text.includes('far side'));

  // 3b. outOn (contrapositive): extUp ON -> far2 ON
  const st23b = initialState(Ps23);
  st23b.e[extUp] = E_ON;
  const h23b = rS23.find(Ps23, st23b);
  assert.ok(h23b.length >= 1 && h23b[0].info.mode === 'outOn');
  assert.ok(h23b[0].sets.some(([k, x, v]) => k === 'e' && x === far2E && v === E_ON));
  assert.ok(explainStep(Ps23, { rule: 'slither23', sets: h23b[0].sets, info: h23b[0].info }).text.includes('far side'));

  // 4. slitherCornerDiag3 (L9-3): two diagonal 3s flanking corner (0,0) with another clue outside
  const Pcd3 = compile({
    name: 'scd3', rows: 5, cols: 5, clues: [],
    slither: [{ r: 0, c: 1, n: 3 }, { r: 1, c: 0, n: 3 }, { r: 3, c: 3, n: 2 }],
  });
  const rCD3 = RULES.find((r) => r.id === 'slitherCornerDiag3');
  const hcd = rCD3.find(Pcd3, initialState(Pcd3));
  assert.ok(hcd.length >= 1, 'slitherCornerDiag3 fires when isolated corner loop is impossible');
  assert.ok(hcd[0].sets.some(([k, x, v]) => k === 'e' && x === Pcd3.ed[0 * 4 + 1] && v === E_OFF));
  assert.ok(hcd[0].sets.some(([k, x, v]) => k === 'e' && x === Pcd3.ed[(1 * 5 + 1) * 4 + 0] && v === E_ON));
  assert.ok(hcd[0].sets.some(([k, x, v]) => k === 'e' && x === Pcd3.ed[(1 * 5 + 1) * 4 + 1] && v === E_OFF));
  assert.ok(explainStep(Pcd3, { rule: 'slitherCornerDiag3', sets: hcd[0].sets, info: hcd[0].info }).text.includes('isolated corner loop'));
  // Negative guard: if ONLY the two corner 3s exist, the 8-edge corner L-loop IS a valid solution -> must NOT fire!
  const Pcd3Only = compile({ name: 'scd3-only', rows: 5, cols: 5, clues: [], slither: [{ r: 0, c: 1, n: 3 }, { r: 1, c: 0, n: 3 }] });
  assert.equal(rCD3.find(Pcd3Only, initialState(Pcd3Only)).length, 0, 'slitherCornerDiag3 must not fire when corner L-loop is valid');

  // 5. tryEdge face-trial fallback (Keelin's insight): explains cleanly and cracks MASYU-12X12-EXPERT-503
  const expTF = explainStep(Pcd3, {
    rule: 'tryEdge', tier: 'Expert', weight: 120,
    sets: [['f', 5, 1]],
    info: { face: 5, hyp: 2, steps: 4, trace: [] },
  });
  assert.ok(expTF.text.includes('Imagine shading') && expTF.text.includes('Outside') && expTF.text.includes('Inside'), expTF.text);
  assert.ok(expTF.faces && expTF.faces.focus.includes(5));
});

test('Expert Slitherlink shading rules (slither3Bounded, slither13Escape): soundness & declarative hints', async () => {
  const { findSlither3Bounded, findSlither13Escape } = await import('../js/variants/slitherlink_rules.js');
  const { FACE_IN } = await import('../js/constants.js');
  const { facesFromSolvedLoop } = await import('../js/marks.js');
  const { syncAutoFace } = await import('../js/faceparity.js');
  const { makeRng, randomLoop } = await import('../js/generator.js');
  const { nextStep, applySets } = await import('../js/rating.js');

  // 1. slither3Bounded pocketIn: blank interior square (1,1) is surrounded by 3s at (0,1), (1,0)
  //    and Inside squares at (1,2), (2,1) — so Outside shading can only reach (1,1) by passing through a 3!
  const Pb = compile({
    name: 's3b_pkt', rows: 5, cols: 5, clues: [],
    slither: [{ r: 0, c: 1, n: 3 }, { r: 1, c: 0, n: 3 }],
  });
  const stb = initialState(Pb);
  stb.face = new Uint8Array(16);
  stb.face[1 * 4 + 2] = FACE_IN; // (1,2)
  stb.face[2 * 4 + 1] = FACE_IN; // (2,1)
  const hb = findSlither3Bounded(Pb, stb);
  assert.ok(hb.length >= 1, 'slither3Bounded should detect pocket sealed by 3s');
  assert.ok(hb[0].sets.some(([k, f, v]) => k === 'f' && f === 5 && v === FACE_IN));
  const expB = explainStep(Pb, { rule: 'slither3Bounded', sets: hb[0].sets, info: hb[0].info }, stb);
  assert.ok(expB.text.includes('shading') && !expB.text.includes('crossed side'), expB.text);
  assert.ok(expB.nudge.includes('pass straight through a 3') && !expB.nudge.includes('shade'), expB.nudge);

  // 2. slither13Escape shadeClue (strictly 1-hop):
  //    5x5 grid (4x4 faces). Inside at (0,1), (0,2), (1,0), (2,1).
  //    1-clue at (1,1) unshaded, touching Inside at (1,0) and (2,1)? Wait: need only ONE Inside neighbor!
  //    Put 1-clue at (1,1) unshaded, Inside at (0,1) (top neighbor) and Inside at (3,1) (bottom);
  //    Outside at (1,3) & (2,3) and drawn wall on (2,0)-(2,1) isn't needed if (1,0),(1,2),(2,1) separate (0,1) from (3,1):
  //    Make column 0 & column 2 Outside at row 2? Easier: 4x4 grid (3x3 faces):
  //    Inside at (0,1) and (2,0); Outside at (2,2); 1 at (1,1) unshaded.
  //    If 1 at (1,1) were Outside, its sole Inside neighbor is (0,1), forcing (1,0), (1,2), (2,1) ALL Outside -> splits (0,1) from (2,0)!
  const Pe = compile({
    name: 's13_clue', rows: 4, cols: 4, clues: [],
    slither: [{ r: 1, c: 1, n: 1 }],
  });
  const ste = initialState(Pe);
  ste.face = new Uint8Array(9);
  ste.face[1] = FACE_IN; // (0,1)
  ste.face[6] = FACE_IN; // (2,0)
  const he = findSlither13Escape(Pe, ste);
  assert.ok(he.length >= 1 && he[0].info.mode === 'shadeClue', 'slither13Escape should fire in shadeClue mode');
  assert.ok(he[0].sets.some(([k, f, v]) => k === 'f' && f === 4 && v === FACE_IN));
  const expE = explainStep(Pe, { rule: 'slither13Escape', sets: he[0].sets, info: he[0].info }, ste);
  assert.ok(expE.text.includes('3 neighbors of one shade') && expE.text.includes('splitting Inside shading'), expE.text);
  assert.ok(!expE.faces.focus.includes(1), 'already-shaded neighbor must not be covered by solid focus fill');

  // 3. Multi-solution soundness fuzz on 40 random Slitherlink boards
  const rng = makeRng(20261231);
  for (let t = 0; t < 40; t++) {
    const rows = 5, cols = 5;
    const loop = randomLoop(rows, cols, rng, { targetFill: 0.5, steps: 80 });
    if (!loop) continue;
    const slither = [];
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        let cnt = 0;
        for (let d = 0; d < 4; d++) {
          const r0 = d === 2 ? r + 1 : r, c0 = d === 1 ? c + 1 : c;
          const x = (d === 0 || d === 2) ? 2 * (r0 * cols + c0) : 2 * (r0 * cols + c0) + 1;
          if (loop.edges[x] === E_ON) cnt++;
        }
        if (rng() < 0.45) slither.push({ r, c, n: cnt });
      }
    }
    if (slither.length < 4) continue;
    const P = compile({ name: `s_fuzz_${t}`, rows, cols, clues: [], slither });
    const exact = solve(P, { limit: 30, maxNodes: 5000 });
    if (exact.exceeded || exact.count < 1) continue;
    const allSolF = exact.solutions.map((s) => facesFromSolvedLoop(P, s.e));
    const st = initialState(P);
    st.face = new Uint8Array((rows - 1) * (cols - 1));
    for (let step = 0; step < 15; step++) {
      syncAutoFace(P, st);
      for (const fn of [findSlither3Bounded, findSlither13Escape]) {
        for (const h of fn(P, st)) {
          for (const [, f, val] of h.sets) {
            for (let si = 0; si < allSolF.length; si++) {
              assert.equal(val, allSolF[si][f], `unsound Slitherlink Expert rule on s_fuzz_${t}`);
            }
          }
        }
      }
      const s = nextStep(P, st, {});
      if (!s || !applySets(st, s.sets)) break;
    }
  }
});

test('findFaceClue compresses DSU path before reading target face parity on multi-hop chains', () => {
  // 5x5 vertices (4x4 faces, EXT=16).
  // Two white circles at (1,1) and (2,2):
  //   - White (1,1) runs FIRST: links unanchored 0 <-> 5 (xor 1) -> par[5]=0, diff[5]=1.
  //   - White (2,2) runs SECOND: links 5 <-> 10 (xor 1), where 10 is FACE_IN (par[10]=EXT, diff[10]=1).
  //     Union attaches root 0 to EXT with diff[0] = 1 ^ 1 ^ 1 = 1, leaving par[5]=0 and uncompressed diff[5]=1!
  //   - True parity(5, EXT) = diff[5] ^ diff[0] = 1 ^ 1 = 0 (FACE_OUT).
  //   - Anchor face 6 (adjacent to 5) Outside via border E_OFF so edge 5-6 triggers findFaceClue with firstStep.to = 5.
  //   - Reading diff[5] without compress(5) erroneously emits FACE_IN instead of FACE_OUT!
  const P = compile({
    name: 'fc_compress_diff',
    rows: 5,
    cols: 5,
    clues: [{ r: 1, c: 1, t: 'W' }, { r: 2, c: 2, t: 'W' }],
  });
  const st = initialState(P);
  st.face = new Uint8Array(16);
  st.face[10] = FACE_IN;
  st.face[6] = FACE_OUT;

  const hits = findFaceClue(P, st);
  const f5Hit = hits.find((h) => h.sets.some(([k, idx]) => k === 'f' && idx === 5));
  assert.ok(f5Hit, 'expected findFaceClue to emit a face shading step for face 5');
  const set5 = f5Hit.sets.find(([k, idx]) => k === 'f' && idx === 5);
  assert.equal(set5[2], FACE_OUT, 'face 5 flips from FACE_IN face 10 -> must be FACE_OUT, not uncompressed diff[5]=FACE_IN');
});

test('clueShade handles Slitherlink 1 and 3 with opposite-shade neighbors (one-split-sides)', () => {
  const rCS = RULES.find((r) => r.id === 'clueShade');

  // 1. Slitherlink 1 on top border (r=0,c=1) with south neighbor (1,1) shaded Inside and north = EXT (Outside):
  //    must cross out its left and right edges (E_OFF) directly in clueShade with clean 1-sentence prose.
  const P1 = compile({ name: 'split1', rows: 5, cols: 5, clues: [], slither: [{ r: 0, c: 1, n: 1 }] });
  const st1 = initialState(P1);
  st1.face = new Uint8Array(16);
  st1.face[1 * 4 + 1] = FACE_IN;
  const h1 = rCS.find(P1, st1);
  const f1 = 0 * 4 + 1;
  const eRight1 = P1.faceEdges[f1 * 4 + 1];
  const eLeft1 = P1.faceEdges[f1 * 4 + 3];
  const hit1 = h1.find((h) => h.sets.some(([k, x, v]) => k === 'e' && x === eRight1 && v === E_OFF)
    && h.sets.some(([k, x, v]) => k === 'e' && x === eLeft1 && v === E_OFF));
  assert.ok(hit1, 'clueShade must cross out the other two edges of a 1 touching both Inside and Outside border');
  const exp1 = explainStep(P1, { rule: 'clueShade', sets: hit1.sets, info: hit1.info }, st1);
  assert.ok(exp1.text.includes('outside border') && exp1.text.includes('cross out its other two edges'), exp1.text);
  assert.deepEqual(exp1.faces.in, [1 * 4 + 1]);
  assert.deepEqual(exp1.faces.clue, [f1]);

  // 2. Interior Slitherlink 3 at (1,1) with north (0,1) Inside and south (2,1) Outside:
  //    must draw its left and right edges (E_ON) directly in clueShade.
  const P3 = compile({ name: 'split3', rows: 5, cols: 5, clues: [], slither: [{ r: 1, c: 1, n: 3 }] });
  const st3 = initialState(P3);
  st3.face = new Uint8Array(16);
  st3.face[0 * 4 + 1] = FACE_IN;
  st3.face[2 * 4 + 1] = FACE_OUT;
  const h3 = rCS.find(P3, st3);
  const f3 = 1 * 4 + 1;
  const eRight3 = P3.faceEdges[f3 * 4 + 1];
  const eLeft3 = P3.faceEdges[f3 * 4 + 3];
  const hit3 = h3.find((h) => h.sets.some(([k, x, v]) => k === 'e' && x === eRight3 && v === E_ON)
    && h.sets.some(([k, x, v]) => k === 'e' && x === eLeft3 && v === E_ON));
  assert.ok(hit3, 'clueShade must draw the other two edges of a 3 with one Inside and one Outside neighbor');
  const exp3 = explainStep(P3, { rule: 'clueShade', sets: hit3.sets, info: hit3.info }, st3);
  assert.ok(exp3.text.includes('opposite-colored neighbors') && exp3.text.includes('draw its other two edges'), exp3.text);
  assert.deepEqual(exp3.faces.in, [0 * 4 + 1]);
  assert.deepEqual(exp3.faces.out, [2 * 4 + 1]);
  assert.deepEqual(exp3.faces.clue, [f3]);
});

test('shadeConnectLinked (w=50) fires after 1-square shadeConnect (w=34) on X-linked blank dominoes and explains cleanly', () => {
  const rSingle = RULES.find((r) => r.id === 'shadeConnect');
  const rLinked = RULES.find((r) => r.id === 'shadeConnectLinked');
  assert.ok(rSingle && rLinked && rSingle.weight === 34 && rLinked.weight === 50 && rLinked.tier === 'Hard');

  // 5x5 vertices (4x4 faces):
  // Inside anchors at (0,0) and (3,3). Middle wall of FACE_OUT across row 1/2 except two paths:
  //   (1,0) and (1,1) are blank and joined by E_OFF! (1,2) and (1,3) are FACE_OUT.
  //   Removing (1,0) alone leaves (0,0)-(0,1)-(1,1)-(2,1)-(2,2)-(3,2)-(3,3) open.
  //   Removing (1,1) alone leaves (0,0)-(1,0)-(2,0)-(2,1)-(2,2)-(3,2)-(3,3) open.
  //   Removing BOTH {(1,0),(1,1)} disconnects (0,0) from (3,3)!
  const P = compile({ name: 'linked_in', rows: 5, cols: 5, clues: [] });
  const st = initialState(P);
  st.face = new Uint8Array(16);
  st.face[0 * 4 + 0] = FACE_IN;
  st.face[3 * 4 + 3] = FACE_IN;
  st.face[1 * 4 + 2] = FACE_OUT;
  st.face[1 * 4 + 3] = FACE_OUT;
  // E_OFF between (1,0) [f=4] and (1,1) [f=5]
  st.e[P.faceEdges[4 * 4 + 1]] = E_OFF;

  assert.equal(rSingle.find(P, st).length, 0, '1-square shadeConnect must NOT fire when only a 2-square X-linked domino is a bottleneck');
  const hits = rLinked.find(P, st);
  const hit = hits.find((h) => h.info.linked && h.sets.some(([k, f, v]) => k === 'f' && f === 4 && v === FACE_IN)
    && h.sets.some(([k, f, v]) => k === 'f' && f === 5 && v === FACE_IN));
  assert.ok(hit, 'shadeConnectLinked must emit both squares of the X-linked domino as Inside in one step');
  const exp = explainStep(P, { rule: 'shadeConnectLinked', sets: hit.sets, info: hit.info }, st);
  assert.ok(exp.text.includes('joined by') && exp.text.includes('shade ① and ② Inside'), `linked prose: ${exp.text}`);
});

test('slither3Bounded contracts X-linked blank super-nodes while keeping 3 clues as individual leaves', () => {
  const rS3 = RULES.find((r) => r.id === 'slither3Bounded');
  assert.ok(rS3 && rS3.tier === 'Expert' && rS3.weight === 80);

  // 5x5 vertices (4x4 faces):
  // Inside anchor at (3,3), Slitherlink 3 at (0,0) (blank, leaf of Inside).
  // Put FACE_OUT at (1,2), (1,3) and E_OFF gluing (1,0) [f=4] and (1,1) [f=5]:
  // Wait: (0,0) is a 3 on top-left corner with Inside at (3,3).
  // Any Inside path from (3,3) to (0,0) must pass through {(1,0), (1,1)}, which is an X-linked domino!
  // Neither (1,0) nor (1,1) alone is a 1-square bottleneck, and (0,0) is a 3 so making {(1,0),(1,1)} Outside
  // traps (0,0) alone? Wait: if (0,0) is Inside, its sole way to connect to (3,3) is through {(1,0),(1,1)};
  // if (0,0) is Outside, it's ALREADY on the border!Wait: slither3Bounded needs a 3 surrounded by 3s or
  // needing Inside/Outside connectivity! Specifically, a 3 can have at most 1 same-color neighbor; if {(1,0),(1,1)}
  // is Outside, (0,0) has (0,1) blank and (1,0) Outside, plus border North/West ->Wait, make (0,0) an INTERIOR 3
  // (or put 3 at (0,0) with (0,1)=3 so (0,0)-(0,1) can't both be Outside/Inside? No: a 3 on border (0,0)
  // has North=EXT(Out) and West=EXT(Out), so it has 2 Outside neighbors -> (0,0) MUST be Inside already!).
  // Use interior 3 at (1,1) on 6x6 vertices (5x5 faces):
  //   (1,1) is a 3 (blank) whose top/left neighbors (0,1) and (1,0) are FACE_IN, and (3,3) is FACE_IN.
  //   No wait: if (0,1) and (1,0) are FACE_IN, (1,1) must be FACE_OUT (already forced by clueShade).
  //   Standard slither3Bounded setup: Inside anchor at (0,0) and (0,1)=3 (leaf blocker).
  //   Wait: if (0,0) is Inside, and the ONLY exits from (0,0) are (0,1)[3] and the X-linked domino {(1,0),(1,1)}:
  //   Since a 3 can have at most 1 Inside neighbor, Inside CANNOT pass *through* (0,1)[3] to reach (3,3)!
  //   So (0,1)[3] is a terminal leaf of Inside -> the X-linked domino {(1,0),(1,1)} is a bottleneck for Inside!
  //   Put (0,2)=FACE_OUT, (1,2)=FACE_OUT, (1,3)=FACE_OUT, (0,0)=FACE_IN, (3,3)=FACE_IN,
  //   Slitherlink 3 at (0,1), and E_OFF gluing (1,0) [f=4] and (1,1) [f=5] on 5x5 vertices (4x4 faces):
  //   Check: (0,0) can reach (3,3) via:
  //     - (0,0)->(0,1)[3]->(1,1)->... (blocked through 3 because 3 is a leaf — at most 1 Inside neighbor!)
  //     - (0,0)->(1,0)->(2,0)->(2,1)->...->(3,3)
  //   Wait: (0,0) only touches (0,1)[3] and (1,0), so (1,0) alone would already be a bottleneck!
  //   To make BOTH (1,0) and (1,1) needed as a domino, let (0,0) AND (0,1) both be Inside, (0,2) be Slitherlink 3
  //   (so Inside can't pass through (0,2) to reach (0,3)-(1,3)-(2,3)-(3,3)!), and below (0,0)-(0,1) sit the
  //   X-linked domino {(1,0),(1,1)}, with (1,2)=FACE_OUT!
  //   Then:
  //     - Removing (1,0) alone: (0,1)-(1,1)-(2,1)-(3,1)-(3,2)-(3,3) still connects!
  //     - Removing (1,1) alone: (0,0)-(1,0)-(2,0)-(3,0)-(3,1)-(3,2)-(3,3) still connects!
  //     - Removing {(1,0),(1,1)} together: ONLY way left is through the 3 at (0,2) — IMPOSSIBLE!
  //     - AND without treating (0,2)[3] as a leaf, (0,1)-(0,2)-(0,3)-(1,3)-(2,3)-(3,3) connects, so shadeConnectLinked does NOT fire!
  const Ps = compile({ name: 's3_linked', rows: 5, cols: 5, clues: [], slither: [{ r: 0, c: 2, n: 3 }] });
  const stS = initialState(Ps);
  stS.face = new Uint8Array(16);
  stS.face[0 * 4 + 0] = FACE_IN;
  stS.face[0 * 4 + 1] = FACE_IN;
  stS.face[3 * 4 + 3] = FACE_IN;
  stS.face[1 * 4 + 2] = FACE_OUT;
  // Glue (1,0) [f=4] and (1,1) [f=5] with E_OFF
  stS.e[Ps.faceEdges[4 * 4 + 1]] = E_OFF;

  const rLinked = RULES.find((r) => r.id === 'shadeConnectLinked');
  assert.equal(rLinked.find(Ps, stS).length, 0, 'shadeConnectLinked alone should not fire when path passes through a 3');
  const s3Hits = rS3.find(Ps, stS);
  const s3Hit = s3Hits.find((h) => h.info.linked && h.sets.some(([k, f, v]) => k === 'f' && f === 4 && v === FACE_IN)
    && h.sets.some(([k, f, v]) => k === 'f' && f === 5 && v === FACE_IN));
  assert.ok(s3Hit, 'slither3Bounded must contract X-linked domino {(1,0),(1,1)} and force both Inside');
  const expS3 = explainStep(Ps, { rule: 'slither3Bounded', sets: s3Hit.sets, info: s3Hit.info }, stS);
  assert.ok(expS3.text.includes('✕-linked squares') && expS3.text.includes('Inside shading'), `slither3Bounded linked prose: ${expS3.text}`);
});

test('straightFaceCut (w=54) resolves straight-through clues across Masyu, Mid-loop, and Shingoki without flood', () => {
  const rSFC = RULES.find((r) => r.id === 'straightFaceCut');
  assert.ok(rSFC && rSFC.tier === 'Hard' && rSFC.weight === 54);

  // 1. Masyu white circle at (2,2) on 5x5 vertices (4x4 faces):
  //    Inside anchors at (1,1) and (1,2) [left & right of vertical fence through (2,2)],
  //    blocked above by (0,1)=OUT and (0,2)=OUT, and below by (3,1)=OUT and (3,2)=OUT,
  //    leaving ONLY the 2 vertical edges (1,2)-(2,2) and (2,2)-(3,2) connecting left half to right half!
  //    Wait: vertical fence cuts (1,1)-(1,2) AND (2,1)-(2,2) -> splits Inside!
  //    Horizontal fence cuts (1,1)-(2,1) AND (1,2)-(2,2) -> Inside (1,1) and (1,2) STILL connect across (1,2)-(2,2)!
  const Pm = compile({ name: 'sfc_masyu', rows: 5, cols: 5, clues: [{ r: 2, c: 2, t: 'W' }] });
  const stM = initialState(Pm);
  stM.face = new Uint8Array(16);
  stM.face[1 * 4 + 1] = FACE_IN;
  stM.face[1 * 4 + 2] = FACE_IN;
  stM.face[0 * 4 + 1] = FACE_OUT;
  stM.face[0 * 4 + 2] = FACE_OUT;
  stM.face[3 * 4 + 1] = FACE_OUT;
  stM.face[3 * 4 + 2] = FACE_OUT;
  const hM = rSFC.find(Pm, stM);
  assert.equal(hM.length, 1);
  assert.equal(hM[0].info.forcedAxis, 'h');
  assert.equal(hM[0].info.reason, 'splitIn');
  const expM = explainStep(Pm, { rule: 'straightFaceCut', sets: hM[0].sets, info: hM[0].info }, stM);
  assert.ok(expM.text.includes('Imagine the white circle at C3 goes vertically (dashed fence)') && expM.text.includes('split Inside shading'), expM.text);
  assert.ok(!expM.nudge.includes('vertically') && !expM.nudge.includes('horizontally'), `nudge must not spoil axis: ${expM.nudge}`);
  assert.equal(expM.chain.length, 2, 'must highlight the 2 forbidden vertical fence edges');
  assert.ok(expM.faces && expM.faces.problem.length > 0, 'must highlight split Inside region');

  // 2. Mid-loop vertex dot at (2,2) on 5x5 vertices (4x4 faces) trapping Outside (trapOut):
  //    Put Outside at (1,1) surrounded by Inside on top/left/bottom ((0,1), (1,0), (2,0), (3,1) = IN; wait:
  //    need (1,1)=OUT to escape to border ONLY rightward across (1,2)-(2,2) OR downward across (2,1)-(2,2) ->
  //    put Inside wall at (0,0),(0,1),(0,2),(1,0),(2,0),(3,0),(3,1),(3,2) so (1,1)=OUT can escape ONLY right through
  //    (1,1)-(1,2) & (2,1)-(2,2)! Wait: if vertical fence through (2,2) blocks BOTH (1,1)-(1,2) and (2,1)-(2,2),
  //    then (1,1)=OUT is trapped away from the border! Meanwhile horizontal fence through (2,2) leaves (1,1)-(1,2)-(1,3)-EXT open!
  const Pd = compile({ name: 'sfc_mid', rows: 5, cols: 5, clues: [], midloop: [{ r: 2, c: 2, dir: 'C' }] });
  const stD = initialState(Pd);
  stD.face = new Uint8Array(16);
  stD.face[1 * 4 + 1] = FACE_OUT;
  for (const [r, c] of [[0, 0], [0, 1], [0, 2], [1, 0], [2, 0], [3, 0], [3, 1], [3, 2]]) stD.face[r * 4 + c] = FACE_IN;
  const hD = rSFC.find(Pd, stD);
  assert.equal(hD.length, 1);
  assert.equal(hD[0].info.forcedAxis, 'h');
  assert.equal(hD[0].info.reason, 'trapOut');
  const expD = explainStep(Pd, { rule: 'straightFaceCut', sets: hD[0].sets, info: hD[0].info }, stD);
  assert.ok(expD.text.includes('Imagine the Mid-loop dot at C3 goes vertically') && expD.text.includes('seal off Outside shading'), expD.text);
  assert.deepEqual(expD.faces.problem, [1 * 4 + 1]);

  // 3. White Shingoki diamond at (2,2) on same splitIn geometry:
  const Ps = compile({ name: 'sfc_shingoki', rows: 5, cols: 5, clues: [], shingoki: [{ r: 2, c: 2, t: 'W', n: 2 }] });
  const stS = initialState(Ps);
  stS.face = Uint8Array.from(stM.face);
  const hS = rSFC.find(Ps, stS);
  assert.equal(hS.length, 1);
  assert.equal(hS[0].info.kind, 'shingoki');
  assert.equal(hS[0].info.forcedAxis, 'h');
  const expS = explainStep(Ps, { rule: 'straightFaceCut', sets: hS[0].sets, info: hS[0].info }, stS);
  assert.ok(expS.text.includes('Imagine the white Shingoki 2 at C3 goes vertically'), expS.text);
});
