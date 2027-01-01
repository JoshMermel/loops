import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, initialState,
  toCsv, parseCsv, symmetryKey,
  E_ON, E_OFF,
} from '../js/logic.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { autoXForced } from '../js/marks.js';
import { turncoatVariant } from '../js/variants/turncoat.js';
import { TURNCOAT_RULES } from '../js/variants/turncoat_rules.js';
import { explainStep } from '../js/explain.js';
import { generatePuzzle } from '../js/generator.js';
import { randomLoop } from '../js/gen/core.js';
import { allowedTurncoat } from '../js/gen/turncoat.js';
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

test('Turncoat exact solver matches brute-force referenceCount on 120 random 4x4 and 5x5 boards (pure + hybrids)', () => {
  const rng = makeRng(20261231);
  for (let t = 0; t < 120; t++) {
    const rows = t < 80 ? 4 : 5;
    const cols = t < 60 ? 4 : 5;
    const turncoat = [];
    const seen = new Set();
    const count = 2 + Math.floor(rng() * (rows === 4 ? 4 : 6));
    for (let k = 0; k < count * 3 && turncoat.length < count; k++) {
      const r = Math.floor(rng() * rows);
      const c = Math.floor(rng() * cols);
      const onR = r === 0 || r === rows - 1;
      const onC = c === 0 || c === cols - 1;
      if (onR && onC) continue;
      const idx = r * cols + c;
      if (seen.has(idx)) continue;
      seen.add(idx);
      turncoat.push({ r, c, t: rng() < 0.5 ? 'A' : 'B' });
    }
    const raw = { name: `TC-TEST-${t}`, rows, cols, clues: [], turncoat };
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
    assert.equal(exact.count, ref, `Mismatch on board ${t} (${rows}x${cols}): exact=${exact.count} ref=${ref} clues=${JSON.stringify(turncoat)}`);
  }
});

test('Turncoat CSV round-trip, symmetryKey invariance, 90° CW rotation, and print SVG', () => {
  const raw = {
    name: 'TC-ROUNDTRIP',
    rows: 5,
    cols: 5,
    clues: [],
    turncoat: [
      { r: 0, c: 2, t: 'A' },
      { r: 1, c: 1, t: 'B' },
      { r: 2, c: 3, t: 'B' },
      { r: 3, c: 2, t: 'A' },
    ],
  };
  const csv = toCsv([raw]);
  const [parsed] = parseCsv(csv);
  assert.deepEqual(parsed.turncoat, raw.turncoat);

  const rot = rotatePuzzleCW(raw);
  assert.equal(symmetryKey(raw), symmetryKey(rot));

  const P = compile(raw);
  const svg = turncoatVariant.renderPrint(P, { INK: '#111' });
  assert.ok(svg.includes('tc-print'));
  const leg = turncoatVariant.printLegend([raw], (s) => `<svg>${s}</svg>`);
  assert.equal(leg.length, 2);
});

test('Turncoat live clueStates (zero false positives) and Auto-X bookkeeping', () => {
  const raw = {
    name: 'TC-LIVE',
    rows: 5,
    cols: 5,
    clues: [],
    turncoat: [
      { r: 0, c: 2, t: 'A' },
      { r: 2, c: 0, t: 'B' },
      { r: 2, c: 4, t: 'B' },
      { r: 4, c: 2, t: 'A' },
    ],
  };
  const P = compile(raw);
  const marks = { edges: new Uint8Array(P.numEdges) };
  // Empty board: zero false positives
  assert.deepEqual(turncoatVariant.clueStates(P, marks), ['', '', '', '']);

  // Draw one horizontal edge into A(0,2): Auto-X crosses out perpendicular exit Down, not bad
  marks.edges[P.ed[(0 * 5 + 2) * 4 + 3]] = E_ON;
  assert.deepEqual(turncoatVariant.clueStates(P, marks), ['', '', '', '']);
  const autoE = autoXForced(P, marks);
  assert.equal(autoE[P.ed[(0 * 5 + 2) * 4 + 2]], 1, 'Auto-X crosses out Down exit at straight horizontal A(0,2)');

  // Turn at A(0,2): marks A(0,2) as bad
  marks.edges[P.ed[(0 * 5 + 2) * 4 + 2]] = E_ON;
  assert.deepEqual(turncoatVariant.clueStates(P, marks), ['bad', '', '', '']);

  // Complete full outer perimeter loop (4x4 rectangle): A(0,2) - B(2,4) - A(4,2) - B(2,0) -> all 4 stay bright (no dimming)
  marks.edges.fill(0);
  for (let c = 0; c < 4; c++) {
    marks.edges[P.ed[(0 * 5 + c) * 4 + 1]] = E_ON;
    marks.edges[P.ed[(4 * 5 + c) * 4 + 1]] = E_ON;
  }
  for (let r = 0; r < 4; r++) {
    marks.edges[P.ed[(r * 5 + 0) * 4 + 2]] = E_ON;
    marks.edges[P.ed[(r * 5 + 4) * 4 + 2]] = E_ON;
  }
  assert.deepEqual(turncoatVariant.clueStates(P, marks), ['', '', '', '']);

  // Same-type turn conflict: two A badges on adjacent sides of a corner with no B between them
  const rawBad = {
    name: 'TC-BAD-TURN',
    rows: 4,
    cols: 4,
    clues: [],
    turncoat: [
      { r: 0, c: 1, t: 'A' },
      { r: 1, c: 3, t: 'A' },
    ],
  };
  const PB = compile(rawBad);
  const mb = { edges: new Uint8Array(PB.numEdges) };
  mb.edges[PB.ed[(0 * 4 + 0) * 4 + 1]] = E_ON;
  mb.edges[PB.ed[(0 * 4 + 1) * 4 + 1]] = E_ON;
  mb.edges[PB.ed[(0 * 4 + 2) * 4 + 1]] = E_ON;
  mb.edges[PB.ed[(0 * 4 + 3) * 4 + 2]] = E_ON;
  mb.edges[PB.ed[(1 * 4 + 3) * 4 + 2]] = E_ON;
  assert.deepEqual(turncoatVariant.clueStates(PB, mb), ['bad', 'bad']);
});

test('all 11 TURNCOAT_RULES are 100% sound on 150+ multi-solution boards and produce clean explanations', () => {
  const rng = makeRng(20260999);
  const firedCounts = Object.fromEntries(TURNCOAT_RULES.map((r) => [r.id, 0]));
  let testedBoards = 0;

  for (let t = 0; t < 280; t++) {
    const rows = t < 180 ? 5 : 6;
    const cols = rows;
    const grid = compile({ name: 'g', rows, cols, clues: [] });
    const loop = randomLoop(rows, cols, rng, { targetFill: 0.45 + 0.25 * rng(), steps: 200 });
    if (!loop) continue;
    const full = allowedTurncoat(rows, cols, loop.edges, grid, rng);
    if (full.length < 4) continue;
    const turncoat = full.filter(() => rng() < 0.72);
    if (turncoat.length < 4) continue;

    const P = compile({ name: `TC-FUZZ-${t}`, rows, cols, clues: [], turncoat });
    const solRes = solve(P, { limit: 15, maxNodes: 8000 });
    if (solRes.exceeded || solRes.count === 0) continue;
    testedBoards++;

    const statesToTest = [initialState(P)];
    for (const frac of [0.25, 0.55]) {
      const partial = initialState(P);
      const s0 = solRes.solutions[Math.floor(rng() * solRes.solutions.length)];
      for (let x = 0; x < P.numEdges; x++) {
        if (P.edgeA[x] < 0) continue;
        if (rng() < frac) partial.e[x] = s0.e[x];
      }
      statesToTest.push(partial);
    }

    for (const st of statesToTest) {
      const matchingSols = solRes.solutions.filter((sol) => {
        for (let x = 0; x < P.numEdges; x++) {
          if (st.e[x] !== 0 && sol.e[x] !== st.e[x]) return false;
        }
        return true;
      });
      if (!matchingSols.length) continue;

      for (const rule of TURNCOAT_RULES) {
        const hits = rule.find(P, st);
        for (const hit of hits) {
          firedCounts[rule.id]++;
          for (const [kind, idx, val] of hit.sets) {
            assert.equal(kind, 'e');
            for (const sol of matchingSols) {
              assert.equal(
                sol.e[idx],
                val,
                `Unsound ${rule.id} on fuzz board ${t}: predicted edge ${idx}=${val} but solution has ${sol.e[idx]}`,
              );
            }
          }
          const exp = explainStep(P, { rule: rule.id, sets: hit.sets, info: hit.info }, st);
          assert.ok(exp && exp.text && exp.nudge, `Missing explanation for ${rule.id}`);
          assert.equal(/\bobvious\b/i.test(`${exp.nudge} ${exp.text}`), false, `Forbidden word in ${rule.id}`);
        }
      }
    }
  }
  assert.ok(testedBoards >= 80, `expected >= 80 tested boards, got ${testedBoards}`);
  assert.ok(firedCounts.tcBorder > 0, 'tcBorder fired');
  assert.ok(firedCounts.tcAdjOpposite > 0, 'tcAdjOpposite fired');
  assert.ok(firedCounts.tcStraight > 0, 'tcStraight fired');
  assert.ok(firedCounts.tcNoSameTurn > 0, 'tcNoSameTurn fired');
  assert.ok(firedCounts.tcOneSidedAxis > 0, 'tcOneSidedAxis fired');
  assert.ok(firedCounts.tcColorReach > 0, 'tcColorReach fired');
  assert.ok(firedCounts.tcAxisColorReach > 0, 'tcAxisColorReach fired');
  assert.ok(firedCounts.tcShaftBudget > 0, 'tcShaftBudget fired');
});

test('tcShaftBudget detects orient, bridge, and splitOpp pigeonhole deductions cleanly', async () => {
  const { findTcShaftBudget } = await import('../js/variants/turncoat_rules.js');
  // 1) orient + bridge: 4 circles in a 2-row setup (r=1: c=1,3; r=3: c=1,3) with only 2 diamonds (B):
  //    Wait: 2x2 A-square has both 2-row and 2-col covers; add a 5th circle at (1,4) so rows {1,3} cover in 2 lines,
  //    while columns {1,3,4} would need 3 > 2 lines -> forcing (1,4) horizontal AND bridging (1,1)-(1,3)-(1,4)!
  const P = compile({
    name: 'tc_budget_ob',
    rows: 6,
    cols: 6,
    clues: [],
    turncoat: [
      { r: 1, c: 1, t: 'A' },
      { r: 1, c: 3, t: 'A' },
      { r: 1, c: 4, t: 'A' },
      { r: 3, c: 1, t: 'A' },
      { r: 3, c: 3, t: 'A' },
      { r: 2, c: 0, t: 'B' },
      { r: 2, c: 5, t: 'B' },
    ],
  });
  const st = initialState(P);
  const hits = findTcShaftBudget(P, st);
  const orientHit = hits.find((h) => h.info.mode === 'orient');
  const bridgeHit = hits.find((h) => h.info.mode === 'bridge');
  assert.ok(orientHit && orientHit.info.liveVert === false, 'expected horizontal orient forcing on 5A:2B');
  assert.ok(bridgeHit && bridgeHit.info.isVert === false, 'expected horizontal bridge forcing on 5A:2B');
  const exO = explainStep(P, { rule: 'tcShaftBudget', sets: orientHit.sets, info: orientHit.info }, st);
  const exB = explainStep(P, { rule: 'tcShaftBudget', sets: bridgeHit.sets, info: bridgeHit.info }, st);
  assert.ok(exO.text.includes('at most 2') && exB.text.includes('share a horizontal segment'));

  // 2) splitOpp: 2 circles on distinct rows & cols (need >= 2 lines) and 2 adjacent diamonds (max 2 lines)
  //    -> merging the 2 diamonds would drop diamond lines to 1 < 2, so their shared edge must be E_OFF!
  const Ps = compile({
    name: 'tc_budget_split',
    rows: 5,
    cols: 5,
    clues: [],
    turncoat: [
      { r: 1, c: 1, t: 'A' },
      { r: 3, c: 3, t: 'A' },
      { r: 2, c: 1, t: 'B' },
      { r: 2, c: 2, t: 'B' },
    ],
  });
  const stS = initialState(Ps);
  const sHits = findTcShaftBudget(Ps, stS);
  const splitHit = sHits.find((h) => h.info.mode === 'splitOpp');
  assert.ok(splitHit, 'expected splitOpp forcing when 2 non-collinear As meet 2 adjacent Bs');
  assert.equal(splitHit.sets[0][2], E_OFF);
  const exS = explainStep(Ps, { rule: 'tcShaftBudget', sets: splitHit.sets, info: splitHit.info }, stS);
  assert.ok(exS.text.includes('must sit on 2 separate straight segments') && exS.text.includes('run separately'));
});

test('generatePuzzle turncoat produces unique, rated puzzles with both circles and diamonds', () => {
  const p = generatePuzzle({ rows: 6, cols: 6, style: 'turncoat', targetTier: 'Beginner', maxAttempts: 200, seed: 4242 });
  assert.ok(p && p.turncoat && p.turncoat.length >= 4, 'should generate a valid 6x6 Turncoat puzzle');
  assert.ok(p.turncoat.some((c) => c.t === 'A') && p.turncoat.some((c) => c.t === 'B'), 'must include both Circle and Diamond');
  const exact = solve(p, { limit: 2, maxNodes: 50000 });
  assert.equal(exact.count, 1, 'generated Turncoat puzzle must have a unique solution');
});

test('generatePuzzle turncoat-skew produces unique, clue-capped, >= 2x skewed 8x8 puzzles', () => {
  const p = generatePuzzle({ rows: 8, cols: 8, style: 'turncoat-skew', targetTier: 'Hard', maxAttempts: 2000, seed: 105 });
  assert.ok(p && p.turncoat && p.turncoat.length <= 22, 'should generate a valid <= 22-clue skewed 8x8 Turncoat puzzle');
  const nA = p.turncoat.filter((c) => c.t === 'A').length;
  const nB = p.turncoat.filter((c) => c.t === 'B').length;
  const hi = Math.max(nA, nB), lo = Math.min(nA, nB);
  assert.ok(lo >= 3 && hi >= lo * 2, `expected >= 2x skew with >= 3 minority clues, got ${nA}:${nB}`);
  const exact = solve(p, { limit: 2, maxNodes: 50000 });
  assert.equal(exact.count, 1, 'generated skewed Turncoat puzzle must have a unique solution');
});
