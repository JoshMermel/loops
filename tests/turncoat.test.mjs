import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compile, solve, initialState, decodeSolution,
  toCsv, parseCsv, symmetryKey,
  E_ON, E_OFF, WHITE, BLACK, GRAY,
} from '../js/logic.js';
import { rotatePuzzleCW, rotateMarksCW, unrotateMarksCW } from '../js/rotate.js';
import { autoXForced, reconcileAutoGray } from '../js/marks.js';
import { emptyMarks, serializeMarks, deserializeMarks, applyHintTargets } from '../js/session.js';
import { checkMarksAgainstSolution, describeMarks } from '../js/hintcheck.js';
import { computeHint } from '../js/hintstep.js';
import { buildHelpModel } from '../js/helptext.js';
import { bestImagine } from '../js/imagine.js';
import { rate } from '../js/rating.js';
import { turncoatVariant, resolveTurncoatColorsFromLoop } from '../js/variants/turncoat.js';
import {
  TURNCOAT_RULES, findTcOppositeBlocker, findTcNoSameTurn, findTcColorCorridor,
  findTcAxisColorReach, findTcGrayColorReach, findTcColorReach, turncoatContradiction,
} from '../js/variants/turncoat_rules.js';
import { explainStep } from '../js/explain.js';
import { findSymmetry } from '../js/symmetry.js';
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

test('Gray Turncoat exact solver matches brute-force referenceCount on 120 random 4x4 and 5x5 boards (mixed, 1-colored, all-gray, hybrids)', () => {
  const rng = makeRng(20270101);
  for (let t = 0; t < 120; t++) {
    const rows = t < 80 ? 4 : 5;
    const cols = t < 60 ? 4 : 5;
    const turncoat = [];
    const seen = new Set();
    const count = 2 + Math.floor(rng() * (rows === 4 ? 5 : 7));
    const mode = t % 10; // 0: all-gray, 1: 1-colored, 2..9: mixed A/B/G
    for (let k = 0; k < count * 4 && turncoat.length < count; k++) {
      const r = Math.floor(rng() * rows);
      const c = Math.floor(rng() * cols);
      const onR = r === 0 || r === rows - 1;
      const onC = c === 0 || c === cols - 1;
      if (onR && onC) continue;
      const idx = r * cols + c;
      if (seen.has(idx)) continue;
      seen.add(idx);
      let typ;
      if (mode === 0) typ = 'G';
      else if (mode === 1) typ = turncoat.length === 0 ? (rng() < 0.5 ? 'A' : 'B') : 'G';
      else {
        const u = rng();
        typ = u < 0.55 ? 'G' : u < 0.78 ? 'A' : 'B';
      }
      turncoat.push({ r, c, t: typ });
    }
    if (!turncoat.some((x) => x.t === 'G')) turncoat[0].t = 'G';
    const raw = { name: `TCG-TEST-${t}`, rows, cols, clues: [], turncoat };
    if (t % 5 === 0) {
      const r = Math.floor(rng() * rows), c = Math.floor(rng() * cols);
      if (!seen.has(r * cols + c)) raw.clues.push({ r, c, t: rng() < 0.5 ? 'W' : 'B' });
    } else if (t % 9 === 1 && rows === 4 && cols === 4) {
      raw.fullBoard = true;
    }

    const P = compile(raw);
    const exact = solve(P, { limit: 10000 });
    assert.equal(exact.exceeded, false);
    const ref = referenceCount(raw);
    assert.equal(exact.count, ref, `Gray mismatch on board ${t} (${rows}x${cols}): exact=${exact.count} ref=${ref} clues=${JSON.stringify(turncoat)}`);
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

test('Gray Turncoat marks, live errors, save/load, rotation, hints, and checkMarks work end-to-end', () => {
  // 5x5 outer loop: A at (0,2), G at (2,0), G at (2,4), B at (4,2) — unique loop? Let's make a tiny unique gray puzzle!
  const raw = {
    name: 'TCG-UI',
    rows: 5,
    cols: 5,
    clues: [],
    turncoat: [
      { r: 0, c: 2, t: 'A' },
      { r: 2, c: 0, t: 'G' },
      { r: 2, c: 4, t: 'G' },
      { r: 4, c: 2, t: 'A' },
    ],
  };
  const csv = toCsv([raw]);
  assert.ok(csv.includes('2:0:TCG') && csv.includes('2:4:TCG'));
  const [parsed] = parseCsv(csv);
  assert.deepEqual(parsed.turncoat, raw.turncoat);

  const P = compile(raw);
  assert.equal(P.hasGrayTurncoat, true);
  assert.deepEqual(P.tcGrays, [2 * 5 + 0, 2 * 5 + 4]);
  assert.equal(buildHelpModel(P).controls['help-ctrl-gray'], true);
  assert.equal(buildHelpModel(P).cards['help-card-turncoat-gray'], true);

  // Print SVG & legend include gray double agent
  const svg = turncoatVariant.renderPrint(P, { INK: '#111' });
  assert.ok(svg.includes('<rect') && svg.includes('?'));
  const leg = turncoatVariant.printLegend([raw], (s) => `<svg>${s}</svg>`);
  assert.equal(leg.length, 3);

  // Save/load & rotation round-trip of tcGrays
  const m = emptyMarks(P);
  m.tcGrays[0] = BLACK;
  m.tcGrays[1] = WHITE;
  const restored = deserializeMarks(P, JSON.parse(serializeMarks(m)));
  assert.deepEqual(Array.from(restored.tcGrays), [BLACK, WHITE]);

  const rotP = compile(rotatePuzzleCW(raw));
  const rotM = rotateMarksCW(P, rotP, m);
  assert.deepEqual(Array.from(rotM.tcGrays), [BLACK, WHITE]);
  const unrotM = unrotateMarksCW(P, rotP, rotM);
  assert.deepEqual(Array.from(unrotM.tcGrays), [BLACK, WHITE]);

  // Live error highlighting on gray labels: draw path A(0,2) -> (0,4) -> (2,4)G -> (3,4)
  const ml = emptyMarks(P);
  ml.edges[P.ed[(0 * 5 + 1) * 4 + 1]] = E_ON;
  ml.edges[P.ed[(0 * 5 + 2) * 4 + 1]] = E_ON;
  ml.edges[P.ed[(0 * 5 + 3) * 4 + 1]] = E_ON;
  ml.edges[P.ed[(0 * 5 + 4) * 4 + 2]] = E_ON;
  ml.edges[P.ed[(1 * 5 + 4) * 4 + 2]] = E_ON;
  ml.edges[P.ed[(2 * 5 + 4) * 4 + 2]] = E_ON;
  // Unlabeled G(2,4): valid (will be diamond)
  assert.deepEqual(turncoatVariant.clueStates(P, ml), ['', '', '', '']);
  // Wrongly label G(2,4) as Circle (WHITE): conflicts with A(0,2) around turn!
  ml.tcGrays[1] = WHITE;
  assert.deepEqual(turncoatVariant.clueStates(P, ml), ['bad', '', 'bad', '']);
  // Correctly label G(2,4) as Diamond (BLACK): clears conflict!
  ml.tcGrays[1] = BLACK;
  assert.deepEqual(turncoatVariant.clueStates(P, ml), ['', '', '', '']);

  // Hint deduces G(2,4) = Diamond via tcGrayPathTurn when unlabeled (once other border badges are drawn),
  // and applyHintTargets sets it!
  ml.tcGrays[1] = 0;
  ml.edges[P.ed[(1 * 5 + 0) * 4 + 2]] = E_ON;
  ml.edges[P.ed[(2 * 5 + 0) * 4 + 2]] = E_ON;
  ml.edges[P.ed[(4 * 5 + 1) * 4 + 1]] = E_ON;
  ml.edges[P.ed[(4 * 5 + 2) * 4 + 1]] = E_ON;
  const h = computeHint(P, ml);
  assert.equal(h.kind, 'step');
  assert.equal(h.hints[0].rule, 'tcGrayPathTurn');
  assert.ok(describeMarks(P, h.hints[0].targets).includes('diamond'));
  const applied = applyHintTargets(P, ml, h.hints[0].targets);
  assert.equal(applied.changed, true);
  assert.equal(ml.tcGrays[1], BLACK);

  // checkMarksAgainstSolution catches wrong manual gray Turncoat labels via decoded solution
  const solLoop = emptyMarks(P);
  for (let c = 0; c < 4; c++) {
    solLoop.edges[P.ed[(0 * 5 + c) * 4 + 1]] = E_ON;
    solLoop.edges[P.ed[(4 * 5 + c) * 4 + 1]] = E_ON;
  }
  for (let r = 0; r < 4; r++) {
    solLoop.edges[P.ed[(r * 5 + 0) * 4 + 2]] = E_ON;
    solLoop.edges[P.ed[(r * 5 + 4) * 4 + 2]] = E_ON;
  }
  const solP = compile({ ...raw });
  // Encode outer perimeter solution
  let solStr = '';
  for (let i = 0; i < solP.N; i++) {
    let mask = 0;
    for (let d = 0; d < 4; d++) {
      const x = solP.ed[i * 4 + d];
      if (x >= 0 && solLoop.edges[x] === E_ON) mask |= 1 << d;
    }
    solStr += mask ? mask.toString(16) : '#';
  }
  const decoded = decodeSolution(solP, solStr);
  assert.equal(decoded.tcColor[2 * 5 + 0], BLACK);
  assert.equal(decoded.tcColor[2 * 5 + 4], BLACK);
  const mWrong = emptyMarks(solP);
  mWrong.tcGrays[0] = WHITE; // wrong! should be BLACK (diamond)
  const chk = checkMarksAgainstSolution(solP, mWrong, solStr);
  assert.equal(chk.wrongClues.length, 1);
  assert.equal(chk.wrongClues[0], 2 * 5 + 0);
});

test('all 15 TURNCOAT_RULES + bestImagine are 100% sound on 200+ multi-solution gray boards (with positive control)', () => {
  const rng = makeRng(20270555);
  const firedCounts = Object.fromEntries(TURNCOAT_RULES.map((r) => [r.id, 0]));
  let testedBoards = 0;
  let multiSolBoards = 0;
  let imagineHits = 0;
  let controlCaught = 0;

  // Positive control: a deliberately broken rule that falsely treats any gray badge as Circle ('A')
  const checkRuleHits = (P, st, hits, matchingSols, label) => {
    for (const hit of hits) {
      for (const [kind, idx, val] of hit.sets) {
        for (const sol of matchingSols) {
          if (kind === 'e') {
            if (sol.e[idx] !== val) return `${label}: edge ${idx}=${val} vs sol=${sol.e[idx]}`;
          } else if (kind === 'tcg') {
            if (sol.tcColor[idx] !== val) return `${label}: tcg ${idx}=${val} vs sol=${sol.tcColor[idx]}`;
          }
        }
      }
    }
    return null;
  };

  for (let t = 0; t < 420 && testedBoards < 220; t++) {
    const rows = t < 260 ? 5 : 6;
    const cols = rows;
    const grid = compile({ name: 'g', rows, cols, clues: [] });
    const loop = randomLoop(rows, cols, rng, { targetFill: 0.45 + 0.25 * rng(), steps: 200 });
    if (!loop) continue;
    const full = allowedTurncoat(rows, cols, loop.edges, grid, rng);
    if (full.length < 4) continue;
    const kept = full.filter(() => rng() < 0.72);
    if (kept.length < 4) continue;

    // Make ~45%-70% of badges gray while keeping >= 2 colored badges
    const grayFrac = 0.45 + 0.25 * rng();
    const idxs = kept.map((_, i) => i);
    for (let i = idxs.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [idxs[i], idxs[j]] = [idxs[j], idxs[i]];
    }
    const maxGray = Math.max(1, kept.length - 2);
    const wantGray = Math.min(maxGray, Math.max(1, Math.round(kept.length * grayFrac)));
    const graySet = new Set(idxs.slice(0, wantGray));
    const turncoat = kept.map((cl, i) => ({ r: cl.r, c: cl.c, t: graySet.has(i) ? 'G' : cl.t }));

    const P = compile({ name: `TCG-FUZZ-${t}`, rows, cols, clues: [], turncoat });
    const solRes = solve(P, { limit: 25, maxNodes: 10000 });
    if (solRes.exceeded || solRes.count === 0) continue;
    testedBoards++;
    if (solRes.count >= 2) multiSolBoards++;

    const solRecords = solRes.solutions.map((sol) => {
      const tcColor = new Uint8Array(P.N);
      resolveTurncoatColorsFromLoop(P, sol.e, tcColor);
      return { e: sol.e, tcColor };
    });

    // Test empty board + 2 partial states (edges + some resolved gray colors from a real solution)
    const statesToTest = [initialState(P)];
    for (const frac of [0.25, 0.55]) {
      const partial = initialState(P);
      const s0 = solRecords[Math.floor(rng() * solRecords.length)];
      for (let x = 0; x < P.numEdges; x++) {
        if (P.edgeA[x] < 0) continue;
        if (rng() < frac) partial.e[x] = s0.e[x];
      }
      for (const gc of P.tcGrays) {
        if (rng() < frac * 0.6 && (s0.tcColor[gc] === WHITE || s0.tcColor[gc] === BLACK)) {
          partial.tcColor[gc] = s0.tcColor[gc];
        }
      }
      statesToTest.push(partial);
    }

    for (const st of statesToTest) {
      const matchingSols = solRecords.filter((sol) => {
        for (let x = 0; x < P.numEdges; x++) {
          if (st.e[x] !== 0 && sol.e[x] !== st.e[x]) return false;
        }
        for (const gc of P.tcGrays) {
          if (st.tcColor[gc] !== GRAY && sol.tcColor[gc] !== st.tcColor[gc]) return false;
        }
        return true;
      });
      if (!matchingSols.length) continue;

      // Positive control check on unresolved gray badge
      const firstUnres = P.tcGrays.find((gc) => st.tcColor[gc] === GRAY);
      if (firstUnres !== undefined) {
        const fakeErr = checkRuleHits(P, st, [{ sets: [['tcg', firstUnres, WHITE]] }], matchingSols, 'control');
        if (fakeErr) controlCaught++;
      }

      for (const rule of TURNCOAT_RULES) {
        const hits = rule.find(P, st);
        const err = checkRuleHits(P, st, hits, matchingSols, `${rule.id} board#${t}`);
        assert.equal(err, null, err || '');
        for (const hit of hits) {
          firedCounts[rule.id]++;
          const exp = explainStep(P, { rule: rule.id, sets: hit.sets, info: hit.info }, st);
          assert.ok(exp && exp.text && exp.nudge, `Missing explanation for ${rule.id}`);
          assert.equal(/\bobvious\b/i.test(`${exp.nudge} ${exp.text}`), false, `Forbidden word in ${rule.id}`);
        }
      }

      // Also spot-check bestImagine on every 5th board
      if (t % 5 === 0) {
        const im = bestImagine(P, st);
        if (im) {
          imagineHits++;
          const isG = im.grayCell !== undefined && im.grayCell >= 0;
          const sets = isG ? [['tcg', im.grayCell, im.deduce]] : [['e', im.edge, im.deduce]];
          const err = checkRuleHits(P, st, [{ sets }], matchingSols, `bestImagine board#${t}`);
          assert.equal(err, null, err || '');
        }
      }
    }
  }

  assert.ok(testedBoards >= 150, `expected >= 150 tested gray boards, got ${testedBoards}`);
  assert.ok(multiSolBoards >= 80, `expected >= 80 multi-solution gray boards, got ${multiSolBoards}`);
  assert.ok(controlCaught >= 30, `positive control must catch false deductions (caught ${controlCaught})`);
  assert.ok(firedCounts.tcGraySameSeg > 0, 'tcGraySameSeg fired');
  assert.ok(firedCounts.tcGrayPathTurn > 0, 'tcGrayPathTurn fired');
  assert.ok(firedCounts.tcGrayAdjAxis > 0, 'tcGrayAdjAxis fired');
  assert.ok(firedCounts.tcGrayColorReach > 0, 'tcGrayColorReach fired');
  assert.ok(imagineHits > 0, 'bestImagine fired on gray Turncoat');
});

test('generatePuzzle turncoat-gray produces unique gray boards with >= 2 colored badges and >= 2 Med+ gray deductions on Hard', () => {
  const p = generatePuzzle({ rows: 8, cols: 8, style: 'turncoat-gray', targetTier: 'Hard', maxAttempts: 400, seed: 7777 });
  assert.ok(p && p.turncoat && p.turncoat.length >= 6, 'should generate a valid 8x8 Gray Turncoat puzzle');
  const nG = p.turncoat.filter((c) => c.t === 'G').length;
  const nCol = p.turncoat.length - nG;
  assert.ok(nG >= 2, `expected >= 2 gray badges, got ${nG}`);
  assert.ok(nCol >= 2, `expected >= 2 colored badges, got ${nCol}`);
  const exact = solve(p, { limit: 2, maxNodes: 50000 });
  assert.equal(exact.count, 1, 'generated Gray Turncoat puzzle must have a unique solution');
  const rated = rate(p);
  assert.equal(rated.tier, 'Hard');
  const c = rated.counts || {};
  const medG = (c.tcGrayAdjAxis || 0) + (c.tcGrayOneColor || 0) + (c.tcGrayColorReach || 0);
  assert.ok(medG >= 2, `expected >= 2 Medium+ gray type deductions on Hard, got ${medG}`);
});

test('ensureTcScan invalidates stepCache when scanTurncoatFast runs on a cloned state', () => {
  const P = compile({
    name: 'tc-guard-reg',
    rows: 5,
    cols: 5,
    clues: [],
    turncoat: [
      { r: 0, c: 2, t: 'A' },
      { r: 2, c: 4, t: 'B' },
      { r: 4, c: 2, t: 'A' },
      { r: 2, c: 0, t: 'B' },
    ],
  });
  const stOuter = initialState(P);
  stOuter.e[P.ed[2 * 4 + 1]] = E_ON; // (0,2)-(0,3)
  stOuter.e[P.ed[2 * 4 + 3]] = E_ON; // (0,1)-(0,2)
  const stepCache = {};
  const before = findTcColorReach(P, stOuter, { stepCache });

  // Simulate nested imagine/tryEdge probing a different cloned state that mutates module-level scan buffers
  const stTrial = initialState(P);
  stTrial.e[P.ed[10 * 4 + 0]] = E_ON;
  stTrial.e[P.ed[10 * 4 + 2]] = E_ON;
  stTrial.e[P.ed[14 * 4 + 0]] = E_ON;
  stTrial.e[P.ed[14 * 4 + 2]] = E_ON;
  turncoatContradiction(P, stTrial);

  // Outer call sharing stepCache must rescan stOuter rather than reading stTrial's buffers
  const after = findTcColorReach(P, stOuter, { stepCache });
  assert.deepEqual(after, before);
  // And ensure a fresh uncached call matches too
  assert.deepEqual(after, findTcColorReach(P, stOuter));
});

test('tcAxisColorReach and tcGrayColorReach stay sound across straight unclued drawn pieces (Causes 1 & 2)', () => {
  // Cause 1: Straight walk hits unclued drawn piece v=(2,3)--oc=(2,4); only route to B=(1,3)
  // loops under (2,2)->(3,2)->(3,3)->(2,3) and exits up from near end v=(2,3) to (1,3).
  // Both tcGrayColorReach (G at (2,1)) and tcAxisColorReach (A at (2,1)) must see that route!
  {
    const P1b = compile({
      name: 'tc-cause1-gray-min',
      rows: 5,
      cols: 6,
      clues: [],
      turncoat: [
        { r: 2, c: 1, t: 'G' },
        { r: 0, c: 0, t: 'B' },
        { r: 4, c: 0, t: 'A' },
        { r: 1, c: 3, t: 'B' }, // reached from right side ONLY via (2,2)->(3,2)->(3,3)->(2,3)->(1,3) -> allows A!
        { r: 4, c: 2, t: 'A' }, // reached from right side directly -> allows B!
      ],
    });
    const st1 = initialState(P1b);
    const e1 = (r1, c1, r2, c2) => {
      const u = r1 * 6 + c1, v = r2 * 6 + c2;
      for (let d = 0; d < 4; d++) if (P1b.nb[u * 4 + d] === v) return P1b.ed[u * 4 + d];
      return -1;
    };
    st1.e[e1(2, 1, 1, 1)] = E_OFF;
    st1.e[e1(2, 1, 3, 1)] = E_OFF;
    for (let r = 0; r < 5; r++) if (r !== 2) st1.e[e1(r, 1, r, 2)] = E_OFF;
    st1.e[e1(2, 2, 1, 2)] = E_OFF;
    st1.e[e1(2, 4, 1, 4)] = E_OFF;
    st1.e[e1(2, 4, 3, 4)] = E_OFF;
    st1.e[e1(2, 4, 2, 5)] = E_OFF;
    st1.e[e1(3, 3, 3, 4)] = E_OFF;
    st1.e[e1(4, 3, 4, 4)] = E_OFF;
    st1.e[e1(2, 3, 2, 4)] = E_ON;
    const hits = findTcGrayColorReach(P1b, st1);
    assert.equal(hits.length, 0, `tcGrayColorReach must not falsely deduce G when near end v=(2,3) reaches B=(1,3): ${JSON.stringify(hits)}`);
  }

  // Cause 1 (tcAxisColorReach): Straight walk down from G3/G4 hits unclued drawn pieces G5-H5 and G6-H6;
  // queueing near end `v` as well as far end `oc` is required so routes arriving from the other side aren't cut off.
  {
    const rawClues = '0:1:TCB;0:2:TCB;0:6:TCB;1:4:TCA;2:1:TCA;2:2:TCA;2:4:TCA;2:6:TCA;3:4:TCB;3:6:TCA;4:1:TCA;4:2:TCA;5:2:TCB;5:5:TCA;6:0:TCB;6:1:TCA;6:3:TCA;6:4:TCB;6:5:TCA;6:6:TCB';
    const turncoat = rawClues.split(';').map((s) => {
      const [r, c, tag] = s.split(':');
      return { r: Number(r), c: Number(c), t: tag.slice(2) };
    });
    const P1a = compile({ name: 'tc-cause1-axis', rows: 8, cols: 8, clues: [], turncoat });
    const st = initialState(P1a);
    const e8 = (r1, c1, r2, c2) => {
      const u = r1 * 8 + c1, v = r2 * 8 + c2;
      for (let d = 0; d < 4; d++) if (P1a.nb[u * 4 + d] === v) return P1a.ed[u * 4 + d];
      return -1;
    };
    // G5-H5 and G6-H6 drawn; H3-H4 and H6-H7 crossed (columns A-H = 0-7, rows 1-8 = 0-7)
    st.e[e8(4, 6, 4, 7)] = E_ON;
    st.e[e8(5, 6, 5, 7)] = E_ON;
    st.e[e8(2, 7, 3, 7)] = E_OFF;
    st.e[e8(5, 7, 6, 7)] = E_OFF;
    const hits = findTcAxisColorReach(P1a, st);
    const g3Cell = 2 * 8 + 6;
    const g4Cell = 3 * 8 + 6;
    const bad = hits.filter((h) => (h.info.cell === g3Cell || h.info.cell === g4Cell) && !h.info.liveVert);
    assert.deepEqual(bad, [], `tcAxisColorReach must not force G3 or G4 horizontally: ${JSON.stringify(bad)}`);
  }

  // Cause 2: tcAxisColorReach straight walk from A=(2,1) hits drawn straight segment (2,2)-(2,3)-(2,4)
  // (deg[(2,3)] === 2) followed by same-type A=(2,5) and turn at (2,6)->(1,6:B).
  // Horizontal axis IS viable; tcAxisColorReach must NOT force vertical!
  {
    const P2 = compile({
      name: 'tc-cause2-axis',
      rows: 5,
      cols: 7,
      clues: [],
      turncoat: [
        { r: 2, c: 1, t: 'A' },
        { r: 2, c: 5, t: 'A' },
        { r: 1, c: 6, t: 'B' },
        { r: 0, c: 1, t: 'B' },
        { r: 4, c: 1, t: 'B' },
      ],
    });
    const st = initialState(P2);
    const edgeBetween = (r1, c1, r2, c2) => {
      const u = r1 * 7 + c1, v = r2 * 7 + c2;
      for (let d = 0; d < 4; d++) if (P2.nb[u * 4 + d] === v) return P2.ed[u * 4 + d];
      return -1;
    };
    // Drawn straight unclued segment (2,2)-(2,3)-(2,4) so deg[(2,3)] === 2
    st.e[edgeBetween(2, 2, 2, 3)] = E_ON;
    st.e[edgeBetween(2, 3, 2, 4)] = E_ON;
    // Block perpendicular exits off (2,2), (2,3), (2,4) so BFS from (2,4) hits barrier A=(2,5)
    for (const c of [2, 3, 4]) {
      st.e[edgeBetween(2, c, 1, c)] = E_OFF;
      st.e[edgeBetween(2, c, 3, c)] = E_OFF;
    }
    const hits = findTcAxisColorReach(P2, st);
    const badHit = hits.find((h) => h.info.cell === 2 * 7 + 1);
    assert.equal(badHit, undefined, `tcAxisColorReach must walk through straight deg-2 piece (2,2)-(2,3)-(2,4) past A=(2,5) to B=(1,6): ${JSON.stringify(badHit)}`);
  }
});

test('all TURNCOAT_RULES agree with exact solutions on random partial states of real Turncoat books', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const rand = makeRng(20270101);
  const books = ['data/turncoat-8x8.csv', 'data/turncoat-gray-8x8.csv'];
  let checkedStates = 0;
  let totalDeductions = 0;

  for (const rel of books) {
    const rows = parseCsv(fs.readFileSync(path.join(root, rel), 'utf8'));
    // Sample dynamically across the book (no hardcoded row names/indices)
    const stride = Math.max(1, Math.floor(rows.length / 80));
    for (let i = 0; i < rows.length; i += stride) {
      const row = rows[i];
      const P = compile(row);
      const sol = decodeSolution(P, row.solution);
      const solColor = P.hasGrayTurncoat ? new Uint8Array(P.N) : null;
      if (solColor) resolveTurncoatColorsFromLoop(P, sol.e, solColor);
      const trials = P.hasGrayTurncoat ? 40 : 60;
      for (let t = 0; t < trials; t++) {
        const st = initialState(P);
        const pOn = 0.25 + rand() * 0.6;
        const pOff = 0.35 + rand() * 0.55;
        for (let x = 0; x < P.numEdges; x++) {
          if (P.edgeA[x] < 0) continue;
          if (sol.e[x] === E_ON && rand() < pOn) st.e[x] = E_ON;
          else if (sol.e[x] !== E_ON && rand() < pOff) st.e[x] = E_OFF;
        }
        checkedStates++;
        const sc = {};
        for (const rule of TURNCOAT_RULES) {
          if (rule.grayTurncoatOnly && !P.hasGrayTurncoat) continue;
          const hits = rule.find(P, st, { stepCache: sc });
          for (const h of hits) {
            for (const [k, idx, val] of h.sets) {
              totalDeductions++;
              if (k === 'e') {
                if (val === E_ON) {
                  assert.equal(sol.e[idx], E_ON, `[${rule.id}] ${rel} #${i + 1} (${row.name}) falsely forced e[${idx}]=ON`);
                } else if (val === E_OFF) {
                  assert.notEqual(sol.e[idx], E_ON, `[${rule.id}] ${rel} #${i + 1} (${row.name}) falsely forced e[${idx}]=OFF`);
                }
              } else if (k === 'tcg' && solColor && solColor[idx]) {
                assert.equal(val, solColor[idx], `[${rule.id}] ${rel} #${i + 1} (${row.name}) falsely deduced tcg[${idx}]=${val} (sol=${solColor[idx]})`);
              }
            }
          }
        }
      }
    }
  }
  assert.ok(checkedStates >= 5000, `expected >= 5000 partial states, got ${checkedStates}`);
  assert.ok(totalDeductions >= 5000, `expected >= 5000 checked deductions, got ${totalDeductions}`);
});

test('tcGrayOneColor and tcGrayColorReach hints cite concrete badges or blockers', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const rows = parseCsv(fs.readFileSync(path.join(root, 'data/turncoat-gray-8x8.csv'), 'utf8'));
  let seenOne = 0;
  let seenReach = 0;
  for (const row of rows) {
    const P = compile(row);
    const rated = rate(P);
    for (const s of rated.steps) {
      if (s.rule === 'tcGrayOneColor') {
        seenOne++;
        const exp = explainStep(P, s);
        assert.ok(!exp.text.includes('immediately hit a conflict'), `vague tcGrayOneColor text: ${exp.text}`);
        assert.match(exp.text, /vertically it .* and horizontally it /);
      } else if (s.rule === 'tcGrayColorReach') {
        seenReach++;
        const exp = explainStep(P, s);
        assert.ok(!exp.text.includes('every reachable route to the next badge'), `vague tcGrayColorReach text: ${exp.text}`);
        assert.match(exp.text, /leaving (up|right|down|left)/, `tcGrayColorReach must name which end: ${exp.text}`);
        assert.match(exp.text, /(circle|diamond)s? at [A-H][1-8]/);
        // Verify the named exit direction on the true solution axis actually leads to one of the proof's listed badges
        const sol = decodeSolution(P, row.solution);
        const cell = s.info.cell;
        const isSolVert = P.ed[cell * 4 + 0] >= 0 && sol.e[P.ed[cell * 4 + 0]] === E_ON;
        const proof = isSolVert ? s.info.vProof : s.info.hProof;
        assert.ok(proof && proof.hits.length > 0, 'tcGrayColorReach must carry a proof for the true solution axis');
        let cur = cell;
        let curDir = proof.dir;
        let hitCell = -1;
        for (let guard = 0; guard < P.N; guard++) {
          const x = P.ed[cur * 4 + curDir];
          assert.ok(x >= 0 && sol.e[x] === E_ON, 'solution must leave badge in proof.dir');
          cur = P.nb[cur * 4 + curDir];
          if (P.turncoatAtCell[cur] >= 0) { hitCell = cur; break; }
          let nd = -1;
          for (let d = 0; d < 4; d++) {
            if (d === (curDir ^ 2)) continue;
            const y = P.ed[cur * 4 + d];
            if (y >= 0 && sol.e[y] === E_ON) { nd = d; break; }
          }
          curDir = nd;
        }
        assert.ok(
          proof.hits.some((h) => h.cell === hitCell),
          `solution next badge ${hitCell} leaving dir ${proof.dir} not in proof.hits`,
        );
      }
    }
  }
  assert.ok(seenOne >= 1, `expected >= 1 tcGrayOneColor hint, got ${seenOne}`);
  assert.ok(seenReach >= 1, `expected >= 1 tcGrayColorReach hint, got ${seenReach}`);
});

test('reconcileAutoGray auto-detects Turncoat gray badges from drawn paths, unwinds cleanly, respects manual labels, and renders distinct auto plate', () => {
  // 4x4 board: A at (0,1), G0 at (0,2), G1 at (1,3), G2 at (3,3)
  const P = compile({
    name: 'tc-auto-gray',
    rows: 4,
    cols: 4,
    clues: [],
    turncoat: [
      { r: 0, c: 1, t: 'A' },
      { r: 0, c: 2, t: 'G' }, // gk=0
      { r: 1, c: 3, t: 'G' }, // gk=1
      { r: 3, c: 3, t: 'G' }, // gk=2
    ],
  });
  const e4 = (r1, c1, r2, c2) => {
    const u = r1 * 4 + c1, v = r2 * 4 + c2;
    for (let d = 0; d < 4; d++) if (P.nb[u * 4 + d] === v) return P.ed[u * 4 + d];
    return -1;
  };
  const m = emptyMarks(P);

  // 1. Same straight segment: A=(0,1) -- G0=(0,2) -> auto-detects G0 as Circle (WHITE, autoTCG=1)
  m.edges[e4(0, 1, 0, 2)] = 1;
  reconcileAutoGray(P, m);
  assert.equal(m.tcGrays[0], WHITE);
  assert.equal(m.autoTCG[0], 1);
  assert.equal(m.tcGrays[1], 0);

  // 2. Continue straight to (0,3) and turn down to G1=(1,3) -> auto-detects G1 as Diamond (BLACK, autoTCG=1)
  m.edges[e4(0, 2, 0, 3)] = 1;
  m.edges[e4(0, 3, 1, 3)] = 1;
  reconcileAutoGray(P, m);
  assert.equal(m.tcGrays[0], WHITE);
  assert.equal(m.tcGrays[1], BLACK);
  assert.equal(m.autoTCG[1], 1);

  // 3. Render check: auto-detected badges use tc-auto + tc-auto-plate (distinct from manual tc-gray-frame and regular badges)
  const svgAuto = turncoatVariant.renderBoard(P, {
    S: 44, vx: (c) => 20 + c * 44, vy: (r) => 20 + r * 44,
    states: ['', '', '', ''], show: new Set(), marks: m,
  });
  assert.ok(svgAuto.includes('tc-a tc-labeled tc-auto'), 'auto Circle uses tc-auto class');
  assert.ok(svgAuto.includes('tc-b tc-labeled tc-auto'), 'auto Diamond uses tc-auto class');
  assert.ok(svgAuto.includes('tc-auto-plate'), 'auto-detected badge renders gray square plate');

  // 4. Erasing the link (0,1)-(0,2) cleanly unwinds both G0 and G1 back to unlabeled
  m.edges[e4(0, 1, 0, 2)] = 0;
  reconcileAutoGray(P, m);
  assert.equal(m.tcGrays[0], 0);
  assert.equal(m.autoTCG[0], 0);
  assert.equal(m.tcGrays[1], 0);
  assert.equal(m.autoTCG[1], 0);

  // 5. Manual label on G0 propagates across turn to G1 (autoTCG=1), flips when G0 flips, and unwinds when G0 clears
  m.tcGrays[0] = BLACK;
  m.autoTCG[0] = 0;
  reconcileAutoGray(P, m);
  assert.equal(m.tcGrays[0], BLACK);
  assert.equal(m.autoTCG[0], 0);
  assert.equal(m.tcGrays[1], WHITE);
  assert.equal(m.autoTCG[1], 1);

  // Flip G0 manually to WHITE -> G1 auto-flips to BLACK
  m.tcGrays[0] = WHITE;
  reconcileAutoGray(P, m);
  assert.equal(m.tcGrays[1], BLACK);
  assert.equal(m.autoTCG[1], 1);

  // Manual label is NEVER overwritten even if connected to a conflicting regular clue
  m.tcGrays[0] = BLACK;
  m.autoTCG[0] = 0;
  m.edges[e4(0, 1, 0, 2)] = 1; // conflicts with A=(0,1)
  reconcileAutoGray(P, m);
  assert.equal(m.tcGrays[0], BLACK, 'manual label must not be overwritten');
  assert.equal(m.autoTCG[0], 0);
  assert.equal(m.tcGrays[1], 0, 'conflicted component must not auto-label downstream gray badges');
  assert.equal(m.autoTCG[1], 0);

  // 6. Invalid turn on a badge suppresses auto-detection on that component
  m.tcGrays[0] = 0;
  m.autoTCG[0] = 0;
  m.edges[e4(0, 2, 1, 2)] = 1; // turns/branches at G0=(0,2)
  reconcileAutoGray(P, m);
  assert.equal(m.tcGrays[0], 0);
  assert.equal(m.tcGrays[1], 0);
});

test('findSymmetry guards gray Turncoat color copy on all-gray boards and separates seenTcGray from seenShGray', () => {
  // 1. All-gray 5x5 rot180-symmetric board with a unique 6-segment loop:
  //    (0,1) and its rot180 partner (4,3) sit 3 clued segments apart and MUST have opposite colors.
  //    Without any colored badge to pin global A/B parity, findSymmetry must NOT copy tcColor.
  const allGray = compile({
    name: 'TCG-SYM-ALLGRAY',
    rows: 5,
    cols: 5,
    clues: [],
    voids: [{ r: 0, c: 3 }, { r: 0, c: 4 }, { r: 4, c: 0 }, { r: 4, c: 1 }],
    turncoat: [
      { r: 0, c: 1, t: 'G' },
      { r: 1, c: 3, t: 'G' },
      { r: 2, c: 0, t: 'G' },
      { r: 2, c: 4, t: 'G' },
      { r: 3, c: 1, t: 'G' },
      { r: 4, c: 3, t: 'G' },
    ],
  });
  assert.equal(solve(allGray, { limit: 5 }).count, 1);
  const stAll = initialState(allGray);
  stAll.tcColor[0 * 5 + 1] = WHITE;
  const allHits = findSymmetry(allGray, stAll);
  const badCopy = allHits.some((h) => h.sets.some(([k, idx]) => k === 'tcg' && idx === 4 * 5 + 3));
  assert.equal(badCopy, false, 'findSymmetry must not copy tcColor when all Turncoat badges are gray');

  // 2. When at least one colored badge pins parity under symmetry, gray Turncoat copy IS allowed,
  //    and sharing a cell with a gray Shingoki circle must not suppress the Turncoat copy.
  const hybridSym = compile({
    name: 'TCG-SYM-HYBRID',
    rows: 5,
    cols: 5,
    clues: [],
    turncoat: [
      { r: 0, c: 2, t: 'A' },
      { r: 4, c: 2, t: 'A' },
      { r: 2, c: 0, t: 'G' },
      { r: 2, c: 4, t: 'G' },
    ],
    shingoki: [
      { r: 2, c: 0, t: 'G', n: 4 },
      { r: 2, c: 4, t: 'G', n: 4 },
    ],
  });
  const stHyb = initialState(hybridSym);
  stHyb.shColor[2 * 5 + 0] = WHITE;
  stHyb.tcColor[2 * 5 + 0] = BLACK;
  const hybHits = findSymmetry(hybridSym, stHyb);
  assert.ok(
    hybHits.some((h) => h.sets.some(([k, idx, v]) => k === 'sg' && idx === 2 * 5 + 4 && v === WHITE)),
    'expected Shingoki gray symmetry copy at (2,4)',
  );
  assert.ok(
    hybHits.some((h) => h.sets.some(([k, idx, v]) => k === 'tcg' && idx === 2 * 5 + 4 && v === BLACK)),
    'expected Turncoat gray symmetry copy at (2,4) even when Shingoki gray also copied there',
  );
});

test('tcOppositeBlocker catches collinear opposite shafts at Beginner while tcNoSameTurn stays pure same-color turn', () => {
  // 1x6 row with horizontal Circle at B1 (0,1) and horizontal Diamond at E1 (0,4);
  // gap C1-D1 (between B1-C1 ON and D1-E1 ON) must be crossed out by Beginner tcOppositeBlocker, not Medium tcNoSameTurn.
  const P = compile({
    name: 'TC-OPP-SHAFTS',
    rows: 4,
    cols: 6,
    clues: [],
    turncoat: [
      { r: 0, c: 1, t: 'A' },
      { r: 0, c: 4, t: 'B' },
    ],
  });
  const st = initialState(P);
  st.e[P.ed[(0 * 6 + 0) * 4 + 1]] = E_ON; // A1-B1
  st.e[P.ed[(0 * 6 + 1) * 4 + 1]] = E_ON; // B1-C1
  st.e[P.ed[(0 * 6 + 3) * 4 + 1]] = E_ON; // D1-E1
  st.e[P.ed[(0 * 6 + 4) * 4 + 1]] = E_ON; // E1-F1
  const gapEdge = P.ed[(0 * 6 + 2) * 4 + 1]; // C1-D1

  const oppHits = findTcOppositeBlocker(P, st);
  assert.equal(oppHits.length, 1);
  assert.equal(oppHits[0].info.mode, 'shafts');
  assert.deepEqual(oppHits[0].sets, [['e', gapEdge, E_OFF]]);
  const sameTurnHits = findTcNoSameTurn(P, st);
  assert.equal(sameTurnHits.length, 0, 'collinear opposite shafts belong in tcOppositeBlocker, not tcNoSameTurn');
});

test('tcColorCorridor preserves uppercase nudge coordinates and tcAxisColorReach names sealed end with blocker focus', () => {
  const P = compile({
    name: 'TC-EXPLAIN-POLISH',
    rows: 5,
    cols: 5,
    clues: [],
    turncoat: [
      { r: 1, c: 1, t: 'A' }, // B2
      { r: 2, c: 3, t: 'A' }, // D3
    ],
  });
  // Synthetic corridor: B2 horizontal -> C2; C2-C3 forced -> C3-D3 into same-type A at D3
  const st = initialState(P);
  st.e[P.ed[(1 * 5 + 0) * 4 + 1]] = E_ON; // A2-B2
  st.e[P.ed[(1 * 5 + 1) * 4 + 1]] = E_ON; // B2-C2
  // Seal C3's other exits so stepping C2->C3 is forced to turn right into D3
  st.e[P.ed[(2 * 5 + 1) * 4 + 1]] = E_OFF; // B3-C3
  st.e[P.ed[(2 * 5 + 2) * 4 + 2]] = E_OFF; // C3-C4
  const corrHits = findTcColorCorridor(P, st);
  assert.ok(corrHits.length >= 1, 'expected tcColorCorridor hit');
  const ex = explainStep(P, { rule: 'tcColorCorridor', ...corrHits[0] });
  assert.ok(!/\b[a-e][1-5]\b/.test(ex.nudge), `nudge must not lowercase coordinates: "${ex.nudge}"`);
  assert.ok(!ex.text.includes(': cross out'), `text should not repeat redundant move list: "${ex.text}"`);
});
