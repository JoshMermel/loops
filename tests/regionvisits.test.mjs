import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, isSolved, parseCsv, toCsv, symmetryKey, puzzleHash,
  initialState, propagate, E_ON, E_OFF,
} from '../js/logic.js';
import { explainStep } from '../js/explain.js';
import { regionVisitStates } from '../js/variants/regionvisits.js';
import {
  findRegionCrossCount, findRegionMinCells, findRegionMustConnect,
  findRegionBorderCap, findRegionBorderFloor, findRegionBorderCouple, findRegionQuotaConflict, findRegionMaxSpan, findRegionNoEarlyExit,
} from '../js/variants/regionvisits_rules.js';
import { rate, nextStep } from '../js/rating.js';
import { canonicalizeRegions, encodeRegions, decodeRegions } from '../js/variants/_regions.js';
import { buildHelpModel } from '../js/helptext.js';
import { autoXForced } from '../js/marks.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { boardSvg } from '../js/print.js';
import { generatePuzzle, makeRng } from '../js/generator.js';
import { referenceCount } from './reference_solver.mjs';

const emptyMarks = (P) => ({
  edges: new Array(P.numEdges).fill(0),
  faces: new Array((P.rows - 1) * (P.cols - 1)).fill(0),
  autoX: new Array(P.numEdges).fill(0),
  autoFace: new Array((P.rows - 1) * (P.cols - 1)).fill(0),
  grays: {},
});

/** Build a random connected grid partition into `numRegions` polyominoes (for brute-force solver verification). */
function randomPartition(rows, cols, numRegions, rand) {
  const N = rows * cols;
  const reg = new Int16Array(N).fill(-1);
  const seeds = [];
  const pool = Array.from({ length: N }, (_, i) => i);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const frontier = [];
  for (let r = 0; r < numRegions; r++) {
    const s = pool[r];
    reg[s] = r;
    seeds.push(s);
    frontier.push(s);
  }
  let assigned = numRegions;
  while (assigned < N) {
    const idx = Math.floor(rand() * frontier.length);
    const u = frontier[idx];
    const ur = (u / cols) | 0, uc = u % cols;
    const nbs = [];
    if (ur > 0 && reg[u - cols] < 0) nbs.push(u - cols);
    if (ur + 1 < rows && reg[u + cols] < 0) nbs.push(u + cols);
    if (uc > 0 && reg[u - 1] < 0) nbs.push(u - 1);
    if (uc + 1 < cols && reg[u + 1] < 0) nbs.push(u + 1);
    if (!nbs.length) {
      frontier[idx] = frontier[frontier.length - 1];
      frontier.pop();
      continue;
    }
    const v = nbs[Math.floor(rand() * nbs.length)];
    reg[v] = reg[u];
    frontier.push(v);
    assigned++;
  }
  return canonicalizeRegions(Array.from(reg));
}

function makeRegionVisitsFor(rows, cols, regions, kFn) {
  const seen = new Set();
  const list = [];
  for (let i = 0; i < regions.length; i++) {
    const rid = regions[i];
    if (seen.has(rid)) continue;
    seen.add(rid);
    const k = kFn(rid);
    if (k > 0) list.push({ r: (i / cols) | 0, c: i % cols, k });
  }
  return list;
}

test('Region encoding/decoding and canonicalization round-trip cleanly', () => {
  const raw = [5, 5, 2, 2, 5, 0, 2, 0];
  const canon = canonicalizeRegions(raw);
  assert.deepEqual(canon, [0, 0, 1, 1, 0, 2, 1, 2]);
  const enc = encodeRegions(canon);
  assert.equal(enc, '00110212');
  assert.deepEqual(decodeRegions(enc, 8), canon);
});

test('Entry-Exit & Double Back exact solver matches brute-force referenceCount on 100 random 4x4 and 5x5 boards', () => {
  const rand = makeRng(20261215);

  // 40 random 4x4 Entry-Exit (k=1) boards
  for (let t = 0; t < 40; t++) {
    const numR = 3 + Math.floor(rand() * 4); // 3..6 regions
    const regions = randomPartition(4, 4, numR, rand);
    const regionVisits = makeRegionVisitsFor(4, 4, regions, () => 1);
    const raw = { name: `ee4_${t}`, rows: 4, cols: 4, clues: [], fullBoard: true, regions, regionVisits };
    const P = compile(raw);
    const fast = solve(P, { limit: 300 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on 4x4 Entry-Exit #${t}: fast=${fast.count} ref=${ref}`);
    for (const s of fast.solutions) assert.equal(isSolved(P, s.e), true);
  }

  // 40 random 4x4 Double Back (k=2) and mixed k=1/k=2 boards
  for (let t = 0; t < 40; t++) {
    const numR = 2 + Math.floor(rand() * 3); // 2..4 regions
    const regions = randomPartition(4, 4, numR, rand);
    const mixed = t >= 25;
    const regionVisits = makeRegionVisitsFor(4, 4, regions, () => (mixed ? (rand() < 0.5 ? 1 : 2) : 2));
    const raw = { name: `db4_${t}`, rows: 4, cols: 4, clues: [], fullBoard: true, regions, regionVisits };
    const P = compile(raw);
    const fast = solve(P, { limit: 300 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on 4x4 Double Back #${t}: fast=${fast.count} ref=${ref}`);
    for (const s of fast.solutions) assert.equal(isSolved(P, s.e), true);
  }

  // 20 random 5x5 Entry-Exit & Double Back boards (note: 5x5 fullBoard has no Hamiltonian cycle since 25 is odd -> both must agree on 0! Use 4x5 = 20 cells for rich non-zero counts)
  for (let t = 0; t < 20; t++) {
    const isDb = t >= 10;
    const numR = isDb ? (2 + Math.floor(rand() * 3)) : (4 + Math.floor(rand() * 4));
    const regions = randomPartition(4, 5, numR, rand);
    const regionVisits = makeRegionVisitsFor(4, 5, regions, () => (isDb ? 2 : 1));
    const raw = { name: `rv45_${t}`, rows: 4, cols: 5, clues: [], fullBoard: true, regions, regionVisits };
    const P = compile(raw);
    const fast = solve(P, { limit: 500 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on 4x5 ${isDb ? 'DB' : 'EE'} #${t}: fast=${fast.count} ref=${ref}`);
    for (const s of fast.solutions) assert.equal(isSolved(P, s.e), true);
  }
});

test('Region Visits CSV round-trip, dihedral symmetryKey/puzzleHash invariance, 90° CW rotation, help cards, and print SVG', () => {
  // 4x4 partitioned into 4 2x2 quadrants, rotated into a non-symmetric L+block layout
  const regions = canonicalizeRegions([
    0, 0, 0, 1,
    0, 2, 1, 1,
    2, 2, 3, 1,
    2, 3, 3, 3,
  ]);
  const rawEE = {
    name: 'EE-TEST',
    rows: 4,
    cols: 4,
    clues: [],
    fullBoard: true,
    regions,
    regionVisits: makeRegionVisitsFor(4, 4, regions, () => 1),
    solution: '',
    rules: '',
    tier: 'Beginner',
    score: 10,
  };
  const csv = toCsv([rawEE]);
  assert.ok(csv.includes('RG:0001021122312333'), `missing RG token in ${csv}`);
  assert.ok(csv.includes('0:0:RV1'));
  const [parsed] = parseCsv(csv);
  assert.deepEqual(parsed.regions, rawEE.regions);
  assert.deepEqual(parsed.regionVisits, rawEE.regionVisits);
  assert.equal(parsed.fullBoard, true);

  // Dihedral invariance under 90° CW rotations
  const k0 = symmetryKey(rawEE);
  const h0 = puzzleHash(rawEE);
  const rot1 = rotatePuzzleCW(rawEE);
  assert.equal(symmetryKey(rot1), k0);
  assert.equal(puzzleHash(rot1), h0);
  const rot4 = rotatePuzzleCW(rotatePuzzleCW(rotatePuzzleCW(rot1)));
  assert.deepEqual(rot4.regions, rawEE.regions);
  assert.deepEqual(rot4.regionVisits.map(({ r, c, k }) => ({ r, c, k })), rawEE.regionVisits);

  // Help model switches between Entry-Exit and Double Back cards cleanly
  const PEE = compile(rawEE);
  const mEE = buildHelpModel(PEE);
  assert.equal(mEE.cards['help-card-entryexit'], true);
  assert.equal(mEE.cards['help-card-doubleback'], false);
  assert.ok(mEE.introHtml.includes('every region once'));

  const rawDB = { ...rawEE, name: 'DB-TEST', regionVisits: makeRegionVisitsFor(4, 4, regions, () => 2) };
  const PDB = compile(rawDB);
  const mDB = buildHelpModel(PDB);
  assert.equal(mDB.cards['help-card-entryexit'], false);
  assert.equal(mDB.cards['help-card-doubleback'], true);
  assert.ok(mDB.introHtml.includes('every region twice'));

  // Print SVG renders region borders and tailored legend
  const svg = boardSvg(PEE);
  assert.ok(svg.includes('region-borders'), 'print SVG should contain region borders path');
});

test('Region Visits live errors (zero false positives), Auto-X, human rules, and explanations', () => {
  // Unique 4x4 Entry-Exit puzzle: 4 regions
  // 0 0 1 1
  // 0 2 2 1
  // 0 3 2 1
  // 3 3 3 1 -> let's pick a known unique 4x4 Entry-Exit or find one deterministically
  const rand = makeRng(4242);
  let uniqueEE = null;
  for (let t = 0; t < 200; t++) {
    const regions = randomPartition(4, 4, 4, rand);
    const regionVisits = makeRegionVisitsFor(4, 4, regions, () => 1);
    const raw = { name: `u_ee_${t}`, rows: 4, cols: 4, clues: [], fullBoard: true, regions, regionVisits };
    const P = compile(raw);
    const res = solve(P, { limit: 2 });
    if (res.count === 1) { uniqueEE = { raw, P, sol: res.solutions[0].e }; break; }
  }
  assert.ok(uniqueEE, 'should find a unique 4x4 Entry-Exit puzzle');

  // Zero false positives across 50 random partial subsets of the solution
  const { P, sol } = uniqueEE;
  for (let trial = 0; trial < 50; trial++) {
    const marks = emptyMarks(P);
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] < 0) continue;
      if (rand() < 0.65) marks.edges[x] = sol[x] === E_ON ? 1 : 2;
    }
    const st = regionVisitStates(P, marks);
    assert.ok(st.every((s) => s !== 'bad'), `false positive on partial solution trial ${trial}`);
  }

  // Test regionMinCells on a 2-cell Double Back room (0,0)-(0,1)
  const regions2 = canonicalizeRegions([
    0, 0, 1, 1,
    1, 1, 1, 1,
    2, 2, 2, 2,
    2, 2, 2, 2,
  ]);
  const P2 = compile({
    name: 'db-min',
    rows: 4,
    cols: 4,
    clues: [],
    fullBoard: true,
    regions: regions2,
    regionVisits: makeRegionVisitsFor(4, 4, regions2, () => 2),
  });
  const st2 = initialState(P2);
  const minSteps = findRegionMinCells(P2, st2);
  assert.ok(minSteps.length >= 1, '2-cell Double Back region must trigger regionMinCells');
  const expMin = explainStep(P2, { rule: 'regionMinCells', ...minSteps[0] });
  assert.ok(expMin.text.includes('must be visited twice'), `unexpected text: ${expMin.text}`);

  // Auto-X does NOT spoil the 2-cell Double Back room deduction on an empty board,
  // and DOES cross out remaining border edges once all 2k border crossings are drawn
  const axEmpty = autoXForced(P2, emptyMarks(P2));
  const innerE = P2.regionVisits[0].innerEdges[0];
  assert.equal(axEmpty[innerE], 0, 'Auto-X should not pre-cross internal edge of 2-cell Double Back room');
  const mFullB = emptyMarks(P);
  const rv0 = P.regionVisits[0];
  mFullB.edges[rv0.borderEdges[0]] = 1;
  mFullB.edges[rv0.borderEdges[1]] = 1;
  const axFullB = autoXForced(P, mFullB);
  if (rv0.borderEdges.length > 2) {
    assert.equal(axFullB[rv0.borderEdges[2]], 1, 'Auto-X should cross remaining border edges once 2k crossings are drawn');
  }

  // Test regionCrossCount when 2 border crossings of an Entry-Exit region are drawn
  const stCC = initialState(P);
  stCC.e[rv0.borderEdges[0]] = E_ON;
  stCC.e[rv0.borderEdges[1]] = E_ON;
  const ccSteps = findRegionCrossCount(P, stCC);
  if (rv0.borderEdges.length > 2) {
    assert.ok(ccSteps.some((s) => s.info.rvIdx === 0 && s.info.mode === 'full'));
    const expCC = explainStep(P, { rule: 'regionCrossCount', ...ccSteps[0] });
    assert.ok(expCC.text.includes('region'), `unexpected crossCount text: ${expCC.text}`);
    assert.deepEqual(expCC.roles.area, Array.from(rv0.cells), 'regionCrossCount must highlight region cells in roles.area');
    assert.deepEqual(expCC.nudgeRoles.area, Array.from(rv0.cells), 'regionCrossCount nudge must highlight region cells in nudgeRoles.area');
    assert.deepEqual(expCC.nudgeRoles.focus, [], 'regionCrossCount nudge must not spoil target edge endpoints in nudgeRoles.focus');
  }

  // Test regionNoEarlyExit on a 3-cell Entry-Exit L-region:
  // Cells (0,0), (0,1), (1,0) form region 0 (k=1).
  // If (0,1) enters across border (0,1)-(0,2) and (1,0) enters across border (1,0)-(2,0),
  // connecting (0,1) to (0,0)? Wait: (0,0) and (0,1) connected across (0,0)-(0,1) is fine if (0,0) hasn't exited;
  // instead if (0,0) enters across border (0,0)-(0,1)? No, let region 0 be 4 cells: (0,0),(0,1),(1,0),(1,1).
  // Suppose (0,1) has border ON to (0,2), and (1,1) has border ON to (1,2).
  // Then internal edge (0,1)-(1,1) connects two border-anchored strands of total size 2 < 4, leaving 2 unvisited cells with 0 visits left!
  const reg4 = canonicalizeRegions([
    0, 0, 1, 1,
    0, 0, 2, 1,
    3, 2, 2, 1,
    3, 3, 3, 1,
  ]);
  const P4 = compile({
    name: 'ee-early',
    rows: 4,
    cols: 4,
    clues: [],
    fullBoard: true,
    regions: reg4,
    regionVisits: makeRegionVisitsFor(4, 4, reg4, () => 1),
  });
  const st4 = initialState(P4);
  // Border edges: (0,1)-(0,2) and (1,1)-(1,2)
  const b1 = P4.ed[(0 * 4 + 1) * 4 + 1]; // right of (0,1)
  const b2 = P4.ed[(1 * 4 + 1) * 4 + 1]; // right of (1,1)
  const inner = P4.ed[(0 * 4 + 1) * 4 + 2]; // down from (0,1) to (1,1)
  st4.e[b1] = E_ON;
  st4.e[b2] = E_ON;
  const earlySteps = findRegionNoEarlyExit(P4, st4);
  assert.ok(earlySteps.some((s) => s.sets.some(([t, x, v]) => t === 'e' && x === inner && v === E_OFF)),
    'connecting two border entries leaving unvisited cells must trigger regionNoEarlyExit');
  const expEarly = explainStep(P4, { rule: 'regionNoEarlyExit', ...earlySteps[0] });
  assert.ok(expEarly.text.includes('unvisited'), `unexpected earlyExit text: ${expEarly.text}`);
  // And propagate() must also deduce it
  assert.equal(propagate(P4, st4), true);
  assert.equal(st4.e[inner], E_OFF);

  // Live error catches over-crossing (> 2k) and internal early-exit violation
  const mBad = emptyMarks(P4);
  mBad.edges[b1] = 1;
  mBad.edges[b2] = 1;
  mBad.edges[inner] = 1;
  assert.equal(regionVisitStates(P4, mBad)[0], 'bad');

  // Verify findRegionMustConnect, findRegionBorderCap, findRegionBorderFloor, findRegionMaxSpan run cleanly
  assert.ok(Array.isArray(findRegionMustConnect(P, initialState(P))));
  assert.ok(Array.isArray(findRegionBorderCap(P2, initialState(P2))));
  assert.ok(Array.isArray(findRegionBorderFloor(P2, initialState(P2))));
  assert.ok(Array.isArray(findRegionMaxSpan(P2, initialState(P2))));

  // Dedicated regionBorderFloor test: 4-cell L-ish/2x2 region {(0,0),(0,1),(1,0),(1,1)} on 4x4 with k = 1 (need 2 crossings):
  // If (0,0)-(0,1) and (0,0)-(1,0) are crossed out? Better: 1x3 region {(0,0),(0,1),(0,2)} with k = 1 (need 2 crossings):
  // (0,0) has unkIn=1 -> minB=1; (0,2) has unkIn=1 -> minB=1 -> onB(0)+floor(2)===2!
  // So (0,1)'s border edge (0,1)-(1,1) MUST be E_OFF and both internal edges (0,0)-(0,1) & (0,1)-(0,2) MUST be E_ON!
  const regFl = canonicalizeRegions([
    0, 0, 0, 1,
    1, 1, 1, 1,
    1, 1, 1, 1,
    1, 1, 1, 1,
  ]);
  const PFl = compile({
    name: 'rv-floor',
    rows: 4,
    cols: 4,
    clues: [],
    fullBoard: true,
    regions: regFl,
    regionVisits: [{ r: 0, c: 0, k: 1 }, { r: 1, c: 0, k: 1 }],
  });
  const stFl = initialState(PFl);
  const flSteps = findRegionBorderFloor(PFl, stFl);
  const midBorder = PFl.ed[(0 * 4 + 1) * 4 + 2]; // (0,1)-(1,1)
  const in1 = PFl.ed[(0 * 4 + 0) * 4 + 1];       // (0,0)-(0,1)
  const in2 = PFl.ed[(0 * 4 + 1) * 4 + 1];       // (0,1)-(0,2)
  assert.ok(flSteps.length >= 1, '1x3 k=1 region must trigger regionBorderFloor');
  const fl0 = flSteps.find((s) => s.info.regId === 0);
  assert.ok(fl0, 'region 0 must fire regionBorderFloor');
  assert.ok(fl0.sets.some(([t, x, v]) => t === 'e' && x === midBorder && v === E_OFF), 'middle border must be crossed out');
  assert.ok(fl0.sets.some(([t, x, v]) => t === 'e' && x === in1 && v === E_ON), 'left internal edge must be drawn');
  assert.ok(fl0.sets.some(([t, x, v]) => t === 'e' && x === in2 && v === E_ON), 'right internal edge must be drawn');
  const expFl = explainStep(PFl, { rule: 'regionBorderFloor', ...fl0 });
  assert.ok(expFl.text.includes('border crossing'), `unexpected floor text: ${expFl.text}`);
  assert.equal(propagate(PFl, stFl), true);
  assert.equal(stFl.e[midBorder], E_OFF);
  assert.equal(stFl.e[in1], E_ON);
  assert.equal(stFl.e[in2], E_ON);
  // Live error stays quiet on single border edge (no border-floor lookahead spoiler); flags bad once >2 crossings drawn
  const mFlBad = emptyMarks(PFl);
  mFlBad.edges[midBorder] = 1;
  assert.equal(regionVisitStates(PFl, mFlBad)[0], '');
  mFlBad.edges[PFl.ed[(0 * 4 + 0) * 4 + 2]] = 1;
  mFlBad.edges[PFl.ed[(0 * 4 + 2) * 4 + 2]] = 1;
  assert.equal(regionVisitStates(PFl, mFlBad)[0], 'bad');

  // Dedicated regionBorderCouple test: interior 2x2 k=1 region {(1,1),(1,2),(2,1),(2,2)} on 5x5 (need 2 crossings):
  // Draw (1,2)-(1,3) = ON (onB=1, floor=0, slack=1).
  // Crossing out internal edge (1,1)-(2,1) leaves BOTH (1,1) and (2,1) with unkIn=1 and unkOut=2 (both alive!),
  // so floor jumps 0 -> 2 and onB(1) + floor(2) = 3 > 2! Therefore (1,1)-(2,1) MUST be E_ON via regionBorderCouple!
  const regCp = canonicalizeRegions([
    1, 1, 1, 1, 1,
    1, 0, 0, 1, 1,
    1, 0, 0, 1, 1,
    1, 1, 1, 1, 1,
    1, 1, 1, 1, 1,
  ]);
  const PCp = compile({
    name: 'rv-couple',
    rows: 5,
    cols: 5,
    clues: [],
    fullBoard: true,
    regions: regCp,
    regionVisits: [{ r: 1, c: 1, k: 1 }, { r: 0, c: 0, k: 1 }],
  });
  const stCp = initialState(PCp);
  stCp.e[PCp.ed[(1 * 5 + 2) * 4 + 1]] = E_ON; // (1,2)-(1,3) border ON -> onB=1, slack=1
  const eInner = PCp.ed[(1 * 5 + 1) * 4 + 2]; // (1,1)-(2,1)
  const cpSteps = findRegionBorderCouple(PCp, stCp);
  const cpHit = cpSteps.find((s) => s.sets.some(([t, x, v]) => t === 'e' && x === eInner && v === E_ON));
  assert.ok(cpHit, 'crossing out (1,1)-(2,1) must push onB+floor above 2, forcing E_ON via regionBorderCouple');
  const expCp = explainStep(PCp, { rule: 'regionBorderCouple', ...cpHit });
  assert.ok(expCp.text.includes('crossing limit'), `unexpected couple text: ${expCp.text}`);

  // Test regionQuotaConflict: Entry-Exit 2x2 room {(1,1),(1,2),(2,1),(2,2)} with 1 border crossing drawn ((1,0)-(1,1) ON).
  // Vertex (0,2) on top border has (0,1)-(0,2) OFF -> only 2 exits left: (0,2)-(0,3) and (0,2)-(1,2).
  // Drawing border (1,2)-(1,3) fills the room's 2 border crossings, closing its remaining borders including
  // (0,2)-(1,2) -> stranding (0,2) with only 1 exit! So (1,2)-(1,3) must be crossed out.
  const regQc = canonicalizeRegions([
    0, 0, 0, 0,
    0, 1, 1, 0,
    0, 1, 1, 0,
    0, 0, 0, 0,
  ]);
  const PQc = compile({
    name: 'ee-quota', rows: 4, cols: 4, clues: [], fullBoard: true,
    regions: regQc, regionVisits: [{ r: 1, c: 1, k: 1 }],
  });
  const stQc = initialState(PQc);
  stQc.e[PQc.ed[(1 * 4 + 1) * 4 + 3]] = E_ON;  // (1,0)-(1,1) border ON (1 of 2 crossings)
  stQc.e[PQc.ed[(0 * 4 + 1) * 4 + 1]] = E_OFF; // (0,1)-(0,2) OFF -> (0,2) has only 2 exits left
  const eTest = PQc.ed[(1 * 4 + 2) * 4 + 1];   // (1,2)-(1,3) border edge
  const qcHits = findRegionQuotaConflict(PQc, stQc);
  const qcHit = qcHits.find((h) => h.sets.some(([t, x, v]) => t === 'e' && x === eTest && v === E_OFF));
  assert.ok(qcHit, 'regionQuotaConflict must cross out (1,2)-(1,3) when filling borders strands (0,2)');
  const expQc = explainStep(PQc, { rule: 'regionQuotaConflict', ...qcHit });
  assert.ok(expQc.text.includes('fills all 2 border crossings') && expQc.text.includes('fewer than two exits'), expQc.text);
});

test('generatePuzzle entry-exit and double-back produce unique, sound, hint-solvable puzzles', () => {
  for (const style of ['entry-exit', 'double-back']) {
    const gen = generatePuzzle({
      rows: 6, cols: 6, seed: 42, style,
      maxAttempts: 200,
    });
    assert.ok(gen, `failed to generate 6x6 ${style}`);
    const P = compile(gen);
    const res = solve(P, { limit: 2 });
    assert.equal(res.count, 1, `${style} puzzle must have unique solution`);
    const sol = res.solutions[0].e;
    const rated = rate(P);
    assert.equal(rated.solved, true, `${style} puzzle should be human-solvable`);
    const st = initialState(P);
    for (let guard = 0; guard < 200; guard++) {
      const step = nextStep(P, st);
      if (!step) break;
      const exp = explainStep(P, step);
      assert.ok(exp && exp.text && exp.text.length > 10, `missing explanation for ${step.rule}`);
      for (const [k, idx, val] of step.sets) {
        if (k === 'e') {
          assert.equal(sol[idx], val, `unsound ${style} step ${step.rule} on edge ${idx}`);
          st.e[idx] = val;
        } else if (k === 'c') st.cell[idx] = val;
        else if (k === 'f') st.face[idx] = val;
      }
    }
    assert.equal(isSolved(P, st.e), true);
  }
});
