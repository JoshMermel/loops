import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, initialState,
  toCsv, parseCsv, symmetryKey,
  E_ON,
} from '../js/logic.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { autoXForced } from '../js/marks.js';
import { switchbackVariant } from '../js/variants/switchback.js';
import { SWITCHBACK_RULES } from '../js/variants/switchback_rules.js';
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
  const leg = switchbackVariant.printLegend([raw], (s) => `<svg>${s}</svg>`);
  assert.equal(leg.length, 2);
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

test('all 8 SWITCHBACK_RULES are 100% sound on 150 random multi-solution boards and produce clean explanations', () => {
  const rng = makeRng(777333);
  const firedCounts = Object.fromEntries(SWITCHBACK_RULES.map((r) => [r.id, 0]));

  for (let t = 0; t < 150; t++) {
    const rows = t < 90 ? 5 : 6;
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
    const solRes = solve(P, { limit: 12, maxNodes: 8000 });
    if (solRes.exceeded || solRes.count === 0) continue;

    // Test both empty initial state and a partially-filled state taken from solution 0
    const statesToTest = [initialState(P)];
    const partial = initialState(P);
    const s0 = solRes.solutions[0];
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] < 0) continue;
      if (rng() < 0.32) partial.e[x] = s0.e[x];
    }
    statesToTest.push(partial);

    for (const st of statesToTest) {
      // Find all solutions matching `st`
      const matchingSols = solRes.solutions.filter((sol) => {
        for (let x = 0; x < P.numEdges; x++) {
          if (st.e[x] !== 0 && sol.e[x] !== st.e[x]) return false;
        }
        return true;
      });
      if (!matchingSols.length) continue;

      for (const rule of SWITCHBACK_RULES) {
        const hits = rule.find(P, st);
        for (const hit of hits) {
          firedCounts[rule.id]++;
          // Soundness: every matching solution MUST agree with every emitted edge mark!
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
          // Explainer check: produces non-empty nudge & text, never uses "obvious"
          const exp = explainStep(P, { rule: rule.id, sets: hit.sets, info: hit.info }, st);
          assert.ok(exp && exp.text && exp.nudge, `Missing explanation for ${rule.id}`);
          assert.equal(/\bobvious\b/i.test(`${exp.nudge} ${exp.text}`), false, `Forbidden word in ${rule.id}`);
        }
      }
    }
  }
  // Confirm core rules actually exercised in fuzz
  assert.ok(firedCounts.sbBorderHairpin > 0, 'sbBorderHairpin fired');
  assert.ok(firedCounts.sbAdjOpposite > 0, 'sbAdjOpposite fired');
  assert.ok(firedCounts.sbStraight > 0, 'sbStraight fired');
  assert.ok(firedCounts.sbFarEndTurn > 0, 'sbFarEndTurn fired');
  assert.ok(firedCounts.sbOneSidedAxis > 0, 'sbOneSidedAxis fired');
});

test('generatePuzzle switchback Hard polish leaves no single removable same-tier clue', () => {
  const p = generatePuzzle({ rows: 8, cols: 8, style: 'switchback', targetTier: 'Hard', maxAttempts: 800, seed: 42 });
  assert.ok(p, 'generated Hard 8x8 switchback');
  assert.equal(p.tier, 'Hard');
  const sb = p.switchback;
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
