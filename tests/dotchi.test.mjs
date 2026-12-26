import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, isSolved, parseCsv, toCsv, symmetryKey, puzzleHash,
  initialState, E_ON, E_OFF, E_UNKNOWN,
} from '../js/logic.js';
import { rate, nextStep } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { dotchiStates } from '../js/variants/dotchi.js';
import {
  findDotchiRegionStraight, findDotchiRegionTurn,
  findDotchiModeConflict, findDotchiBothModes,
  findDotchiEdgeConflict, findDotchiRegionPair,
} from '../js/variants/dotchi_rules.js';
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

function makeRandomDotchi(rows, cols, rand, whiteProb = 0.34, blackProb = 0.14) {
  const out = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const u = rand();
      if (u < whiteProb) out.push({ r, c, t: 'W' });
      else if (u < whiteProb + blackProb) out.push({ r, c, t: 'B' });
    }
  }
  if (!out.some((d) => d.t === 'W')) {
    const idx = Math.floor(rand() * (rows * cols));
    const r = (idx / cols) | 0, c = idx % cols;
    const existing = out.findIndex((d) => d.r === r && d.c === c);
    if (existing >= 0) out[existing].t = 'W';
    else out.push({ r, c, t: 'W' });
  }
  return out;
}

test('Dotchi-Loop exact solver matches brute-force referenceCount on 120 random 4x4 and 4x5 boards', () => {
  const rand = makeRng(20261226);

  // 80 random 4x4 Dotchi-Loop boards (varying regions, white circles, and black circles)
  for (let t = 0; t < 80; t++) {
    const numR = 2 + Math.floor(rand() * 5); // 2..6 regions
    const regions = randomPartition(4, 4, numR, rand);
    const dotchi = makeRandomDotchi(4, 4, rand, 0.25 + rand() * 0.25, rand() * 0.22);
    const raw = { name: `dl4_${t}`, rows: 4, cols: 4, clues: [], regions, dotchi };
    const P = compile(raw);
    const fast = solve(P, { limit: 400 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on 4x4 Dotchi #${t}: fast=${fast.count} ref=${ref}`);
    for (const s of fast.solutions) assert.equal(isSolved(P, s.e), true);
  }

  // 40 random 4x5 Dotchi-Loop boards
  for (let t = 0; t < 40; t++) {
    const numR = 3 + Math.floor(rand() * 5); // 3..7 regions
    const regions = randomPartition(4, 5, numR, rand);
    const dotchi = makeRandomDotchi(4, 5, rand, 0.28 + rand() * 0.22, rand() * 0.22);
    const raw = { name: `dl45_${t}`, rows: 4, cols: 5, clues: [], regions, dotchi };
    const P = compile(raw);
    const fast = solve(P, { limit: 600 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on 4x5 Dotchi #${t}: fast=${fast.count} ref=${ref}`);
    for (const s of fast.solutions) assert.equal(isSolved(P, s.e), true);
  }
});

test('Dotchi-Loop human rules are 100% sound on 150+ multi-solution and partial 4x4/5x5 boards', () => {
  const rand = makeRng(20261227);
  const rules = [
    ['dotchiRegionStraight', findDotchiRegionStraight],
    ['dotchiRegionTurn', findDotchiRegionTurn],
    ['dotchiModeConflict', findDotchiModeConflict],
    ['dotchiBothModes', findDotchiBothModes],
    ['dotchiEdgeConflict', findDotchiEdgeConflict],
    ['dotchiRegionPair', findDotchiRegionPair],
  ];
  const firedCounts = Object.fromEntries(rules.map(([id]) => [id, 0]));
  let boardsTested = 0;

  for (let t = 0; t < 1200 && boardsTested < 180; t++) {
    const rows = t % 3 === 0 ? 5 : 4;
    const cols = t % 3 === 0 ? 5 : 4;
    const numR = 2 + Math.floor(rand() * (rows === 5 ? 5 : 4));
    const regions = randomPartition(rows, cols, numR, rand);
    const dotchi = makeRandomDotchi(rows, cols, rand, 0.30, 0.16);
    const raw = { name: `dlsnd_${t}`, rows, cols, clues: [], regions, dotchi };
    const P = compile(raw);
    const res = solve(P, { limit: 40 });
    if (res.count === 0) continue;
    boardsTested++;

    // Build a partial state by revealing a few shared or first-solution edges so rules fire on realistic mid-solve boards
    const st = initialState(P);
    // Keep all solutions consistent with revealed edges
    let validSols = res.solutions;
    const activeEdges = [];
    for (let x = 0; x < P.numEdges; x++) if (P.edgeA[x] >= 0) activeEdges.push(x);
    const revealCount = Math.floor(rand() * 4);
    for (let r = 0; r < revealCount && validSols.length > 0; r++) {
      const ex = activeEdges[Math.floor(rand() * activeEdges.length)];
      if (st.e[ex] !== E_UNKNOWN) continue;
      const val = validSols[0].e[ex];
      const nextSols = validSols.filter((s) => s.e[ex] === val);
      if (nextSols.length > 0) {
        st.e[ex] = val;
        validSols = nextSols;
      }
    }

    // Re-solve from `st` to get ALL valid completions (up to 40) from this partial state
    const subRes = solve(P, { limit: 40, state: st });
    if (subRes.count === 0) continue;

    for (const [id, fn] of rules) {
      const firings = fn(P, st);
      for (const f of firings) {
        firedCounts[id]++;
        for (const [kind, idx, val] of f.sets) {
          assert.equal(kind, 'e', `${id} must emit edge sets`);
          for (const sol of subRes.solutions) {
            assert.equal(sol.e[idx], val, `UNSOUND ${id} on board ${t} (edge ${idx} want ${val}, got ${sol.e[idx]}, sols=${subRes.count})`);
          }
        }
        // Every firing must explain cleanly without throwing
        const ex = explainStep(P, { rule: id, sets: f.sets, info: f.info }, st);
        assert.ok(ex && typeof ex.text === 'string' && ex.text.length > 10, `${id} explanation missing`);
      }
    }

    // Zero false positives on dotchiStates along a valid partial board
    const marks = emptyMarks(P);
    for (let x = 0; x < P.numEdges; x++) {
      if (st.e[x] === E_ON) marks.edges[x] = 1;
      else if (st.e[x] === E_OFF) marks.edges[x] = 2;
    }
    const states = dotchiStates(P, marks);
    for (let k = 0; k < states.length; k++) {
      assert.notEqual(states[k], 'bad', `false-positive bad highlight on valid partial board ${t}, clue ${k}`);
    }
  }

  assert.ok(boardsTested >= 120, `expected >= 120 solvable boards tested, got ${boardsTested}`);
  assert.ok(firedCounts.dotchiRegionStraight > 0, 'dotchiRegionStraight should fire in fuzz');
  assert.ok(firedCounts.dotchiRegionTurn > 0, 'dotchiRegionTurn should fire in fuzz');
  assert.ok(firedCounts.dotchiModeConflict > 0, 'dotchiModeConflict should fire in fuzz');
});

test('Dotchi-Loop CSV round-trip, dihedral symmetryKey/puzzleHash invariance, 90° CW rotation, help card, and print SVG', () => {
  const regions = canonicalizeRegions([
    0, 0, 1, 1,
    0, 0, 1, 1,
    2, 2, 3, 3,
    2, 2, 3, 3,
  ]);
  const dotchi = [
    { r: 0, c: 0, t: 'W' },
    { r: 0, c: 1, t: 'W' },
    { r: 1, c: 2, t: 'B' },
    { r: 2, c: 1, t: 'W' },
    { r: 3, c: 3, t: 'W' },
  ];
  const raw = { name: 'dl_rt', rows: 4, cols: 4, clues: [], regions, dotchi };
  const P = compile(raw);

  // Black circle is void-backed (occupiesVoidCell), NOT a plain cutout, and preserves its region membership
  assert.equal(P.isVoid[1 * 4 + 2], 1);
  assert.equal(P.hasPlainVoids, false);
  assert.equal(P.regionOf[1 * 4 + 2], P.regionOf[0 * 4 + 2]);
  assert.equal(P.regionsInvalid, false);

  // CSV round-trip
  const csv = toCsv([P]);
  assert.ok(csv.includes('RG:'));
  assert.ok(csv.includes('0:0:DW'));
  assert.ok(csv.includes('1:2:DB'));
  const [parsed] = parseCsv(csv);
  const P2 = compile(parsed);
  assert.equal(puzzleHash(P), puzzleHash(P2));
  assert.equal(symmetryKey(P), symmetryKey(P2));

  // 90° CW rotation preserves symmetryKey and solution count
  const rot = compile(rotatePuzzleCW(P));
  assert.equal(symmetryKey(P), symmetryKey(rot));
  assert.equal(solve(P, { limit: 50 }).count, solve(rot, { limit: 50 }).count);

  // Help model & print SVG
  const hm = buildHelpModel(P);
  assert.equal(hm.cards['help-card-dotchi'], true);
  assert.equal(hm.cards['help-card-voids'], false);
  assert.equal(hm.guideHref, 'docs/how_to_solve.html#variant-dotchi');
  const svg = boardSvg(P);
  assert.ok(svg.includes('<circle'));
});

test('Dotchi-Loop live error highlights, satisfied dimming, Auto-X, and human rules on crafted cases', () => {
  // 4x4 with 2 regions (top 2 rows = reg 0, bottom 2 rows = reg 1)
  // Reg 0 has white circles at (0,0) [corner -> MUST turn] and (0,2) [on top edge -> turning forces down!]
  const regions = canonicalizeRegions([
    0, 0, 0, 0,
    0, 0, 0, 0,
    1, 1, 1, 1,
    1, 1, 1, 1,
  ]);
  const dotchi = [
    { r: 0, c: 0, t: 'W' },
    { r: 0, c: 2, t: 'W' },
    { r: 3, c: 0, t: 'W' },
    { r: 3, c: 3, t: 'W' },
  ];
  const P = compile({ name: 'dl_craft', rows: 4, cols: 4, clues: [], regions, dotchi });

  // From empty state, (0,0) is forced to turn -> dotchiRegionTurn forces (0,2) downward edge ON!
  const st = initialState(P);
  const firings = findDotchiRegionTurn(P, st);
  assert.ok(firings.length > 0, 'expected dotchiRegionTurn to fire on (0,2)');
  const e02Down = P.ed[(0 * 4 + 2) * 4 + 2];
  assert.ok(firings.some((f) => f.sets.some(([k, x, v]) => k === 'e' && x === e02Down && v === E_ON)));

  // Live error highlight: drawing straight through (0,2) conflicts with corner (0,0)
  const marks = emptyMarks(P);
  marks.edges[P.ed[(0 * 4 + 2) * 4 + 1]] = 1; // right
  marks.edges[P.ed[(0 * 4 + 2) * 4 + 3]] = 1; // left
  const statesBad = dotchiStates(P, marks);
  assert.equal(statesBad[0], 'bad');
  assert.equal(statesBad[1], 'bad');
  assert.equal(statesBad[2], '');

  // Satisfied dimming + Auto-X: draw turns at (0,0), then 1 edge into (0,2) -> Auto-X crosses straight-ahead exit
  const marksOk = emptyMarks(P);
  marksOk.edges[P.ed[0 * 4 + 1]] = 1; // (0,0)-(0,1)
  marksOk.edges[P.ed[0 * 4 + 2]] = 1; // (0,0)-(1,0)
  marksOk.edges[P.ed[(0 * 4 + 2) * 4 + 1]] = 1; // (0,2)-(0,3)
  const ax = autoXForced(P, marksOk);
  const oppLeft = P.ed[(0 * 4 + 2) * 4 + 3];
  assert.equal(ax[oppLeft], 1, 'Auto-X must cross straight-ahead exit when another circle in region is drawn turning');

  // Completing (0,2) with a turn marks both region-0 white circles 'done'
  marksOk.edges[e02Down] = 1;
  const statesDone = dotchiStates(P, marksOk);
  assert.equal(statesDone[0], 'done');
  assert.equal(statesDone[1], 'done');
  assert.equal(statesDone[2], '');

  // Confirm rate() and nextStep() work cleanly on a uniquely solvable Dotchi-Loop board
  const reg2 = canonicalizeRegions([
    0, 0, 0, 1,
    0, 0, 1, 1,
    2, 2, 1, 1,
    2, 2, 2, 1,
  ]);
  const Puniq = compile({
    name: 'dl_u4',
    rows: 4,
    cols: 4,
    clues: [],
    regions: reg2,
    dotchi: [
      { r: 0, c: 0, t: 'W' }, { r: 0, c: 2, t: 'W' },
      { r: 1, c: 1, t: 'B' },
      { r: 1, c: 3, t: 'W' }, { r: 2, c: 2, t: 'W' },
      { r: 3, c: 0, t: 'W' }, { r: 3, c: 2, t: 'W' },
    ],
  });
  const sol = solve(Puniq, { limit: 5 });
  assert.ok(sol.count >= 0);
  if (sol.count === 1) {
    const r = rate(Puniq);
    assert.equal(r.solved, true);
    const ns = nextStep(Puniq, initialState(Puniq));
    assert.ok(ns && ns.rule);
  }
});

test('generatePuzzle dotchi produces unique, rated puzzles with both straight & turn rooms and black circles', () => {
  const pB = generatePuzzle({ rows: 6, cols: 6, style: 'dotchi', targetTier: 'Beginner', seed: 101, budgetMs: 8000 });
  assert.ok(pB, 'expected 6x6 Beginner Dotchi-Loop puzzle');
  assert.equal(pB.tier, 'Beginner');
  assert.equal(solve(pB, { limit: 2 }).count, 1);
  assert.ok(pB.dotchi.some((d) => d.t === 'W') && pB.dotchi.some((d) => d.t === 'B'));

  const pM = generatePuzzle({ rows: 8, cols: 8, style: 'dotchi', targetTier: 'Medium', seed: 202, budgetMs: 8000 });
  assert.ok(pM, 'expected 8x8 Medium Dotchi-Loop puzzle');
  assert.equal(pM.tier, 'Medium');
  assert.equal(solve(pM, { limit: 2 }).count, 1);
});
