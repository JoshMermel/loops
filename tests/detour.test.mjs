import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, isSolved, parseCsv, toCsv, symmetryKey, puzzleHash,
  initialState, propagate, E_ON, E_OFF,
} from '../js/logic.js';
import { rate, nextStep } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { detourStates } from '../js/variants/detour.js';
import {
  findDetourStraight, findDetourAllTurn, findDetourEdgeCount, findDetourTurnParity, findDetourQuotaConflict,
} from '../js/variants/detour_rules.js';
import { canonicalizeRegions } from '../js/variants/_regions.js';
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

function randomPartition(rows, cols, numRegions, rand) {
  const N = rows * cols;
  const reg = new Int16Array(N).fill(-1);
  const pool = Array.from({ length: N }, (_, i) => i);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const frontier = [];
  for (let r = 0; r < numRegions; r++) {
    reg[pool[r]] = r;
    frontier.push(pool[r]);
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

function makeRandomDetour(rows, cols, regions, rand, keepProb = 0.75) {
  const sizes = new Map();
  const topLeft = new Map();
  for (let i = 0; i < regions.length; i++) {
    const rid = regions[i];
    sizes.set(rid, (sizes.get(rid) || 0) + 1);
    if (!topLeft.has(rid)) topLeft.set(rid, i);
  }
  const out = [];
  for (const [rid, sz] of sizes.entries()) {
    if (rand() < keepProb) {
      const idx = topLeft.get(rid);
      const n = Math.floor(rand() * (sz + 1)); // 0..sz inclusive
      out.push({ r: (idx / cols) | 0, c: idx % cols, n });
    }
  }
  if (!out.length) {
    const idx = topLeft.get(0);
    out.push({ r: (idx / cols) | 0, c: idx % cols, n: Math.min(2, sizes.get(0)) });
  }
  return out;
}

test('Detour exact solver matches brute-force referenceCount on 100 random 4x4 and 4x5 boards', () => {
  const rand = makeRng(20261216);

  // 70 random 4x4 Detour boards (mixing numbered 0..|R| and unnumbered regions)
  for (let t = 0; t < 70; t++) {
    const numR = 3 + Math.floor(rand() * 5); // 3..7 regions
    const regions = randomPartition(4, 4, numR, rand);
    const detour = makeRandomDetour(4, 4, regions, rand, 0.75);
    const raw = { name: `dt4_${t}`, rows: 4, cols: 4, clues: [], fullBoard: true, regions, detour };
    const P = compile(raw);
    const fast = solve(P, { limit: 300 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on 4x4 Detour #${t}: fast=${fast.count} ref=${ref}`);
    for (const s of fast.solutions) assert.equal(isSolved(P, s.e), true);
  }

  // 30 random 4x5 Detour boards
  for (let t = 0; t < 30; t++) {
    const numR = 4 + Math.floor(rand() * 5); // 4..8 regions
    const regions = randomPartition(4, 5, numR, rand);
    const detour = makeRandomDetour(4, 5, regions, rand, 0.7);
    const raw = { name: `dt45_${t}`, rows: 4, cols: 5, clues: [], fullBoard: true, regions, detour };
    const P = compile(raw);
    const fast = solve(P, { limit: 500 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on 4x5 Detour #${t}: fast=${fast.count} ref=${ref}`);
    for (const s of fast.solutions) assert.equal(isSolved(P, s.e), true);
  }
});

test('Detour CSV round-trip, dihedral symmetryKey/puzzleHash invariance, 90° CW rotation, help card, and print SVG', () => {
  const regions = canonicalizeRegions([
    0, 0, 1, 1,
    0, 2, 2, 1,
    0, 2, 3, 1,
    3, 3, 3, 1,
  ]);
  const raw = {
    name: 'DT-TEST',
    rows: 4,
    cols: 4,
    clues: [],
    fullBoard: true,
    regions,
    detour: [
      { r: 0, c: 0, n: 2 },
      { r: 0, c: 2, n: 3 },
      { r: 1, c: 1, n: 0 },
    ],
    solution: '',
    rules: '',
    tier: 'Beginner',
    score: 10,
  };
  const csv = toCsv([raw]);
  assert.ok(csv.includes('RG:'));
  assert.ok(csv.includes('0:0:DT2'));
  assert.ok(csv.includes('1:1:DT0'));
  const [parsed] = parseCsv(csv);
  assert.deepEqual(parsed.regions, raw.regions);
  assert.deepEqual(parsed.detour, raw.detour);
  assert.equal(parsed.fullBoard, true);

  const k0 = symmetryKey(raw);
  const h0 = puzzleHash(raw);
  const rot1 = rotatePuzzleCW(raw);
  assert.equal(symmetryKey(rot1), k0);
  assert.equal(puzzleHash(rot1), h0);
  const rot4 = rotatePuzzleCW(rotatePuzzleCW(rotatePuzzleCW(rot1)));
  assert.deepEqual(rot4.regions, raw.regions);
  assert.deepEqual(rot4.detour.map(({ r, c, n }) => ({ r, c, n })), raw.detour);

  const P = compile(raw);
  const m = buildHelpModel(P);
  assert.equal(m.cards['help-card-detour'], true);
  assert.ok(m.introHtml.includes('90° turns'));

  const svg = boardSvg(P);
  assert.ok(svg.includes('region-borders'));
  assert.equal((svg.match(/detour-num/g) || []).length, 3);
});

test('Detour live errors (zero false positives), .done dimming, Auto-X, human rules, and explanations', () => {
  const rand = makeRng(314159);
  let uniqueDT = null;
  for (let t = 0; t < 200; t++) {
    const regions = randomPartition(4, 4, 5, rand);
    const detour = makeRandomDetour(4, 4, regions, rand, 0.8);
    const raw = { name: `u_dt_${t}`, rows: 4, cols: 4, clues: [], fullBoard: true, regions, detour };
    const P = compile(raw);
    const res = solve(P, { limit: 2 });
    if (res.count === 1) { uniqueDT = { raw, P, sol: res.solutions[0].e }; break; }
  }
  assert.ok(uniqueDT, 'should find a unique 4x4 Detour puzzle');

  const { P, sol } = uniqueDT;
  // Zero false positives across 50 random partial subsets of the solution
  for (let trial = 0; trial < 50; trial++) {
    const marks = emptyMarks(P);
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] < 0) continue;
      if (rand() < 0.65) marks.edges[x] = sol[x] === E_ON ? 1 : 2;
    }
    const st = detourStates(P, marks);
    assert.ok(st.every((s) => s !== 'bad'), `false positive on partial solution trial ${trial}`);
  }

  // Complete solved board marks every Detour region 'done'
  const mFull = emptyMarks(P);
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] >= 0) mFull.edges[x] = sol[x] === E_ON ? 1 : 2;
  }
  assert.ok(detourStates(P, mFull).every((s) => s === 'done'), 'every satisfied Detour region should be done');

  // Test detourStraight (n=0 on top border cell (0,1)) & detourAllTurn (n=|R|) & Auto-X
  const reg = canonicalizeRegions([
    0, 1, 1, 2,
    0, 3, 3, 2,
    0, 3, 3, 2,
    0, 4, 4, 2,
  ]);
  const P2 = compile({
    name: 'dt-rules',
    rows: 4,
    cols: 4,
    clues: [],
    fullBoard: true,
    regions: reg,
    detour: [
      { r: 0, c: 1, n: 0 }, // region 1: (0,1),(0,2) both on top border -> must go straight horizontally!
      { r: 1, c: 1, n: 4 }, // region 3: 2x2 all turn
    ],
  });
  const st2 = initialState(P2);
  const strSteps = findDetourStraight(P2, st2);
  assert.ok(strSteps.length >= 1, 'Detour 0 on top border must trigger detourStraight');
  const expStr = explainStep(P2, { rule: 'detourStraight', ...strSteps[0] });
  assert.ok(expStr.text.includes('Detour 0'));
  assert.ok(expStr.roles.area.length > 0 && expStr.nudgeRoles.area.length > 0, 'detourStraight must highlight region area');
  assert.deepEqual(expStr.nudgeRoles.focus, [], 'detourStraight nudge must not spoil target edge endpoints');

  // On all-turn region 3, drawing UP into (1,1) forces DOWN OFF via detourAllTurn AND Auto-X
  const stTurn = initialState(P2);
  const eUp = P2.ed[(1 * 4 + 1) * 4 + 0];
  const eDn = P2.ed[(1 * 4 + 1) * 4 + 2];
  stTurn.e[eUp] = E_ON;
  const turnSteps = findDetourAllTurn(P2, stTurn);
  assert.ok(turnSteps.some((s) => s.sets.some(([t, x, v]) => t === 'e' && x === eDn && v === E_OFF)),
    'all-turn region must block straight-ahead edge');
  const expTurn = explainStep(P2, { rule: 'detourAllTurn', ...turnSteps[0] });
  assert.ok(expTurn.text.includes('must turn 90°'));

  const mAx = emptyMarks(P2);
  mAx.edges[eUp] = 1;
  const ax = autoXForced(P2, mAx);
  assert.equal(ax[eDn], 1, 'Auto-X on all-turn Detour region should cross out opposite edge');

  // Test detourEdgeCount (Medium): top-border 1x2 region {(0,2),(0,3)} on a 4x6 board with n = 1 ->
  // crossing out (0,2)-(0,3) forces BOTH (0,2) and (0,3) to turn (2 > 1), so (0,2)-(0,3) MUST be E_ON!
  const reg6 = canonicalizeRegions([
    0, 0, 1, 1, 2, 2,
    0, 0, 3, 3, 2, 2,
    0, 0, 3, 3, 2, 2,
    0, 0, 4, 4, 2, 2,
  ]);
  const P3 = compile({
    name: 'dt-edgecount',
    rows: 4,
    cols: 6,
    clues: [],
    fullBoard: true,
    regions: reg6,
    detour: [{ r: 0, c: 2, n: 1 }],
  });
  const st3 = initialState(P3);
  const midE = P3.ed[(0 * 6 + 2) * 4 + 1]; // (0,2)-(0,3)
  const ecSteps = findDetourEdgeCount(P3, st3);
  assert.ok(ecSteps.some((s) => s.sets.some(([t, x, v]) => t === 'e' && x === midE && v === E_ON)),
    'top-border 1x2 Detour 1 must force internal edge E_ON via detourEdgeCount');
  const expEC = explainStep(P3, { rule: 'detourEdgeCount', ...ecSteps[0] });
  assert.ok(expEC.text.includes('exceeding'));
  assert.equal(propagate(P3, st3), true);
  assert.equal(st3.e[midE], E_ON);

  // Violation check: drawing (0,2)-(1,2) and (0,3)-(1,3) into top-border Detour 1 creates 2 turns -> 'bad'
  const mBad = emptyMarks(P3);
  mBad.edges[P3.ed[(0 * 6 + 2) * 4 + 2]] = 1;
  mBad.edges[P3.ed[(0 * 6 + 3) * 4 + 2]] = 1;
  assert.equal(detourStates(P3, mBad)[0], 'bad');

  // Test detourTurnParity (Medium): singleEdge mode & sameCell mode & live parity violation
  // On P3, region 1 = {(0,2),(0,3)} has n = 1 (odd), borderH = {(0,1)-(0,2), (0,3)-(0,4)}, borderV = {(0,2)-(1,2), (0,3)-(1,3)}.
  const stPar = initialState(P3);
  const hLeft = P3.ed[(0 * 6 + 2) * 4 + 3];  // (0,1)-(0,2)
  const hRight = P3.ed[(0 * 6 + 3) * 4 + 1]; // (0,3)-(0,4)
  stPar.e[hLeft] = E_OFF; // 0 ON H-border crossings, 1 unknown (hRight) -> odd n=1 forces hRight ON!
  const parSteps = findDetourTurnParity(P3, stPar);
  assert.ok(parSteps.some((s) => s.info.mode === 'singleEdge' && s.info.axis === 'horizontal'
    && s.sets.some(([t, x, v]) => t === 'e' && x === hRight && v === E_ON)),
    'detourTurnParity must force sole remaining H-border edge ON for odd n');
  const expPar = explainStep(P3, { rule: 'detourTurnParity', ...parSteps[0] });
  assert.ok(expPar.text.includes('horizontal border crossings'));
  // Zero-unknown parity violation in live marks: both H-border edges crossed out (0 even != 1 odd) -> 'bad'
  const mParBad = emptyMarks(P3);
  mParBad.edges[hLeft] = 2;
  mParBad.edges[hRight] = 2;
  assert.equal(detourStates(P3, mParBad)[0], 'bad');

  // sameCell mode: 1x1 region {(1,1)} on 4x4 grid with n = 1 -> both H-border edges on (1,1) are unknown,
  // and if (0,1)-(1,1) is ON, parity forces (1,1) to turn -> vertical opposite (1,1)-(2,1) OFF!
  const regSame = canonicalizeRegions([
    0, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 0, 0,
    0, 0, 0, 0,
  ]);
  const P4 = compile({
    name: 'dt-parity-samecell',
    rows: 4,
    cols: 4,
    clues: [],
    fullBoard: true,
    regions: regSame,
    detour: [{ r: 1, c: 1, n: 1 }],
  });
  const stSame = initialState(P4);
  stSame.e[P4.ed[(1 * 4 + 1) * 4 + 0]] = E_ON; // (0,1)-(1,1)
  const sameSteps = findDetourTurnParity(P4, stSame);
  const dnE = P4.ed[(1 * 4 + 1) * 4 + 2]; // (1,1)-(2,1)
  assert.ok(sameSteps.some((s) => s.info.mode === 'sameCell'
    && s.sets.some(([t, x, v]) => t === 'e' && x === dnE && v === E_OFF)),
    'detourTurnParity sameCell mode must force turn and block straight opposite');

  // Test detourQuotaConflict: 3-cell L-region {(1,1),(1,2),(2,2)} with n = 1 on 4x4 board.
  // Set (0,1)-(1,1) ON and (1,0)-(1,1) OFF -> (1,1) goes down (straight) or right (turn).
  // Set (2,1)-(2,2) ON and (2,2)-(3,2) OFF -> (2,2) goes right (straight) or up (turn).
  // Leave (1,2) open with (0,2)-(1,2) OFF and (1,2)-(1,3) ON -> if (1,1)-(1,2) is drawn ON,
  // (1,1) turns (using the region's ONLY turn!), forcing (1,2) straight horizontally AND (2,2) straight horizontally,
  // which blocks (1,2)-(2,2) AND wait: even simpler, if (0,2)-(1,2) is ON and (1,2)-(2,2) is OFF, (1,2) MUST turn too (handled by edgeCount).
  // Use a real strand case: region {(0,1),(1,1),(1,2)} with n = 1 on 4x4, (0,1)-(0,2) ON and (0,0)-(0,1) OFF:
  // If (0,1)-(1,1) is drawn ON, (0,1) turns (last turn!), forcing (1,1) straight -> (1,1) has (1,0)-(1,1) OFF & (1,1)-(1,2) OFF?
  // Better: region {(1,1),(1,2)} with n = 1, (0,1)-(1,1) ON, (1,0)-(1,1) OFF, and (0,2)-(1,2) OFF, (1,2)-(2,2) OFF -> wait (1,2) already forced straight!
  // Make (1,2) undecided with (0,2)-(1,2) OFF and (1,2)-(1,3) OFF: no, then (1,2) must turn!
  // Make (1,2) undecided with (0,2)-(1,2) ON (can go straight down OR turn left/right) and (2,2) has only 2 exits left (1,2)-(2,2) and (2,2)-(2,3), plus (1,2)-(1,3) OFF:
  // Actually simpler: (0,1)-(1,1) ON, (1,0)-(1,1) OFF -> drawing (1,1)-(1,2) makes (1,1) turn (uses last turn!),
  // forcing (1,2) straight horizontally (since (1,1)-(1,2) is ON -> draws (1,2)-(1,3) and blocks (0,2)-(1,2) and (1,2)-(2,2)).
  // Put (0,2) on top border with (0,1)-(0,2) OFF -> blocking (0,2)-(1,2) leaves (0,2) with only 1 exit ((0,2)-(0,3)) -> STRANDED!
  const regQ = canonicalizeRegions([
    0, 0, 0, 0,
    0, 1, 1, 0,
    0, 0, 0, 0,
    0, 0, 0, 0,
  ]);
  const PQ = compile({
    name: 'dt-quota', rows: 4, cols: 4, clues: [], fullBoard: true,
    regions: regQ, detour: [{ r: 1, c: 1, n: 1 }],
  });
  const stQ = initialState(PQ);
  stQ.e[PQ.ed[(1 * 4 + 1) * 4 + 0]] = E_ON;  // (0,1)-(1,1) ON
  stQ.e[PQ.ed[(1 * 4 + 1) * 4 + 3]] = E_OFF; // (1,0)-(1,1) OFF -> (1,1) goes down (straight) or right (turn)
  stQ.e[PQ.ed[(0 * 4 + 1) * 4 + 1]] = E_OFF; // (0,1)-(0,2) OFF -> (0,2) has only 2 exits left: right (0,3) and down (1,2)!
  const qMidE = PQ.ed[(1 * 4 + 1) * 4 + 1];  // (1,1)-(1,2)
  const qHits = findDetourQuotaConflict(PQ, stQ);
  const qHit = qHits.find((h) => h.sets.some(([k, x, v]) => k === 'e' && x === qMidE && v === E_OFF));
  assert.ok(qHit, 'detourQuotaConflict must reject drawing (1,1)-(1,2) when forcing (1,2) straight strands (0,2)');
  const expQ = explainStep(PQ, { rule: 'detourQuotaConflict', sets: qHit.sets, info: qHit.info });
  assert.ok(expQ.text.includes('last turn') && expQ.text.includes('stranding'), expQ.text);
});

test('generatePuzzle detour produces unique, sound, hint-solvable puzzles with explanations', () => {
  const gen = generatePuzzle({
    rows: 6, cols: 6, seed: 19, style: 'detour',
    maxAttempts: 80, budgetMs: 8000,
  });
  assert.ok(gen, 'failed to generate 6x6 detour');
  const P = compile(gen);
  const res = solve(P, { limit: 2 });
  assert.equal(res.count, 1, 'detour puzzle must have unique solution');
  const sol = res.solutions[0].e;
  const rated = rate(P);
  assert.equal(rated.solved, true, 'detour puzzle should be human-solvable');
  const st = initialState(P);
  for (let guard = 0; guard < 200; guard++) {
    const step = nextStep(P, st);
    if (!step) break;
    const exp = explainStep(P, step);
    assert.ok(exp && exp.text && exp.text.length > 10, `missing explanation for ${step.rule}`);
    for (const [k, idx, val] of step.sets) {
      if (k === 'e') {
        assert.equal(sol[idx], val, `unsound detour step ${step.rule} on edge ${idx}`);
        st.e[idx] = val;
      } else if (k === 'c') st.cell[idx] = val;
      else if (k === 'f') st.face[idx] = val;
    }
  }
  assert.equal(isSolved(P, st.e), true);
});
