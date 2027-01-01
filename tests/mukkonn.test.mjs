import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, toCsvRow, parseCsv, symmetryKey, initialState, cloneState,
  E_ON, E_OFF, LOOP, OFF,
} from '../js/logic.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { rate, nextSteps } from '../js/rating.js';
import { bestImagine } from '../js/imagine.js';
import { explainStep } from '../js/explain.js';
import { generatePuzzle } from '../js/generator.js';
import { mukkonnStates, mukkonnVariant } from '../js/variants/mukkonn.js';
import { MUKKONN_RULES } from '../js/variants/mukkonn_rules.js';
import { reconcileAutoX } from '../js/marks.js';
import { emptyMarks } from '../js/session.js';
import { referenceCount } from './reference_solver.mjs';

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function randomMukkonnBoard(rows, cols, rand, fullBoard = true) {
  const numClues = 2 + ((rand() * 5) | 0);
  const used = new Set();
  const mukkonn = [];
  const maxN = Math.max(rows, cols) - 1;
  for (let i = 0; i < numClues; i++) {
    const r = (rand() * rows) | 0;
    const c = (rand() * cols) | 0;
    const idx = r * cols + c;
    if (used.has(idx)) continue;
    used.add(idx);
    const dirs = [0, 0, 0, 0];
    let any = false;
    for (let d = 0; d < 4; d++) {
      if (rand() < 0.48) {
        dirs[d] = 1 + ((rand() * maxN) | 0);
        any = true;
      }
    }
    if (!any) dirs[(rand() * 4) | 0] = 1 + ((rand() * Math.min(2, maxN)) | 0);
    mukkonn.push({ r, c, dirs });
  }
  return { name: 'rand_mk', rows, cols, clues: [], fullBoard, mukkonn };
}

test('Mukkonn Enn exact solver matches brute-force referenceCount on 150 random 4x4 and 5x5 boards', () => {
  const rand = makeRng(202612301);
  let checked = 0;
  let zeroCount = 0;
  let uniqueCount = 0;
  let multiCount = 0;

  for (let t = 0; t < 150; t++) {
    // 4x4 fullBoard, 4x5 fullBoard, and non-fullBoard 4x4/5x5 mixes
    const fullBoard = t < 120;
    const rows = fullBoard ? 4 : (t % 2 === 0 ? 4 : 5);
    const cols = fullBoard ? (t % 3 === 0 ? 5 : 4) : 4;
    const raw = randomMukkonnBoard(rows, cols, rand, fullBoard);
    const P = compile({ ...raw });
    const fast = solve(P, { limit: 2000 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on board #${t} (${rows}x${cols} full=${fullBoard}): ${JSON.stringify(raw.mukkonn)}`);
    checked++;
    if (ref === 0) zeroCount++;
    else if (ref === 1) uniqueCount++;
    else multiCount++;
  }
  assert.equal(checked, 150);
  assert.ok(zeroCount > 0 && multiCount > 0, `expected diverse solution counts (0:${zeroCount}, 1:${uniqueCount}, 2+:${multiCount})`);
});

test('Mukkonn Enn CSV round-trip, 90° CW rotation, symmetryKey invariance, and printLegend', () => {
  const raw = {
    name: 'mk_rt',
    rows: 6,
    cols: 6,
    clues: [],
    fullBoard: true,
    mukkonn: [
      { r: 0, c: 1, dirs: [0, 2, 1, 0] },
      { r: 2, c: 3, dirs: [2, 1, 3, 2] },
      { r: 4, c: 2, dirs: [1, 0, 0, 2] },
    ],
  };
  const P = compile({ ...raw });
  const csv = toCsvRow(P);
  assert.ok(csv.includes('0:1:MKR2D1'), `expected MKR2D1 in CSV: ${csv}`);
  assert.ok(csv.includes('2:3:MKU2R1D3L2'), `expected MKU2R1D3L2 in CSV: ${csv}`);

  const parsed = parseCsv(csv)[0];
  assert.deepEqual(parsed.mukkonn, raw.mukkonn);
  assert.equal(parsed.fullBoard, true);

  const key0 = symmetryKey(P);
  let cur = P;
  for (let rot = 1; rot <= 4; rot++) {
    cur = compile(rotatePuzzleCW(cur));
    assert.equal(symmetryKey(cur), key0, `symmetryKey changed on rotation ${rot}`);
  }
  // After 4 rotations, clues must return to original positions & directions
  const sortFn = (a, b) => (a.r * 6 + a.c) - (b.r * 6 + b.c);
  assert.deepEqual([...cur.mukkonn].map((x) => ({ r: x.r, c: x.c, dirs: x.dirs })).sort(sortFn), [...raw.mukkonn].sort(sortFn));

  const leg = mukkonnVariant.printLegend([P], (s) => `<svg>${s}</svg>`);
  assert.ok(leg && leg.id === 'mukkonn' && leg.text.includes('Mukkonn Enn'));
});

test('Mukkonn Enn live states (zero false positives), .done dimming, and Auto-X bookkeeping', () => {
  const raw = {
    name: 'mk_live',
    rows: 4,
    cols: 4,
    clues: [],
    fullBoard: true,
    mukkonn: [
      { r: 0, c: 0, dirs: [0, 3, 1, 0] },
      { r: 2, c: 1, dirs: [1, 2, 1, 1] },
    ],
  };
  const P = compile({ ...raw });
  const res = solve(P, { limit: 1 });
  assert.ok(res.solutions.length >= 1);
  const sol = res.solutions[0];

  // Empty board: never bad
  const m = emptyMarks(P);
  assert.deepEqual(mukkonnStates(P, m), ['', '']);

  // Partial solution + Auto-X: never bad, never crosses out a solution edge
  const rand = makeRng(9911);
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] >= 0 && sol.e[x] === E_ON && rand() < 0.65) m.edges[x] = 1;
  }
  reconcileAutoX(P, m, true);
  assert.equal(mukkonnStates(P, m).includes('bad'), false);
  for (let x = 0; x < P.numEdges; x++) {
    assert.notEqual(m.edges[x] === 2 && sol.e[x] === E_ON, true, `Auto-X crossed solution edge ${x}`);
  }

  // Full solution -> all 'done'
  const mDone = emptyMarks(P);
  for (let x = 0; x < P.numEdges; x++) if (sol.e[x] === E_ON) mDone.edges[x] = 1;
  reconcileAutoX(P, mDone, true);
  assert.deepEqual(mukkonnStates(P, mDone), ['done', 'done']);

  // Intentional overshoot: clue (0,0) has D=1; draw D two steps -> bad!
  const mBad = emptyMarks(P);
  const eDown0 = P.ed[0 * 4 + 2];
  const eDown1 = P.ed[4 * 4 + 2];
  mBad.edges[eDown0] = 1;
  mBad.edges[eDown1] = 1;
  assert.equal(mukkonnStates(P, mBad)[0], 'bad');

  // Auto-X caps arm when drawn to exact length n: draw (0,0) D=1 -> next edge down is auto-X'd
  const mAx = emptyMarks(P);
  mAx.edges[eDown0] = 1;
  reconcileAutoX(P, mAx, true);
  assert.equal(mAx.edges[eDown1], 2, 'Auto-X should cap length-1 arm at step 1');
});

test('all 8 MUKKONN_RULES + imagineLocal are 100% sound on 150 random multi-solution boards', () => {
  const rand = makeRng(202612302);
  let multiBoards = 0;
  let totalDeductions = 0;
  let imagineChecks = 0;
  const firedRules = new Map();

  for (let attempt = 0; attempt < 2500 && multiBoards < 150; attempt++) {
    const rows = 4;
    const cols = attempt % 2 === 0 ? 4 : 5;
    const raw = randomMukkonnBoard(rows, cols, rand, true);
    const P = compile({ ...raw });
    const res = solve(P, { limit: 60, maxNodes: 8000 });
    if (res.exceeded || res.solutions.length < 2) continue;
    multiBoards++;
    const allSols = res.solutions;

    const statesToTest = [{ st: initialState(P), sols: allSols, tag: 'init' }];
    const s0 = allSols[0];
    const part = initialState(P);
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] < 0) continue;
      if (s0.e[x] === E_ON && rand() < 0.3) part.e[x] = E_ON;
      else if (s0.e[x] !== E_ON && rand() < 0.2) part.e[x] = E_OFF;
    }
    const sub = allSols.filter((s) => {
      for (let x = 0; x < P.numEdges; x++) {
        if (part.e[x] === E_ON && s.e[x] !== E_ON) return false;
        if (part.e[x] === E_OFF && s.e[x] === E_ON) return false;
      }
      return true;
    });
    if (sub.length >= 2) statesToTest.push({ st: part, sols: sub, tag: 'partial' });

    for (const { st, sols, tag } of statesToTest) {
      const work = cloneState(st);
      work.face = new Uint8Array((P.rows - 1) * (P.cols - 1));
      nextSteps(P, work, null, null, 0);
      const stepCache = {};
      for (const rule of MUKKONN_RULES) {
        const firings = rule.find(P, work, { stepCache });
        for (const f of firings) {
          firedRules.set(rule.id, (firedRules.get(rule.id) || 0) + 1);
          const exp = explainStep(P, { rule: rule.id, sets: f.sets, info: f.info });
          assert.ok(exp && exp.text && exp.text.length > 10, `bad explanation for ${rule.id}`);
          for (const [kind, idx, val] of f.sets) {
            totalDeductions++;
            for (let si = 0; si < sols.length; si++) {
              if (kind === 'e') {
                if (val === E_ON) assert.equal(sols[si].e[idx], E_ON, `[${rule.id}] ${tag} e[${idx}]=ON disagreed`);
                if (val === E_OFF) assert.notEqual(sols[si].e[idx], E_ON, `[${rule.id}] ${tag} e[${idx}]=OFF disagreed`);
              } else if (kind === 'c') {
                assert.ok(val === LOOP || val === OFF);
              }
            }
          }
        }
      }
      const img = bestImagine(P, work, { costCap: 63, stepCache });
      if (img && img.edge >= 0) {
        imagineChecks++;
        firedRules.set(img.rule, (firedRules.get(img.rule) || 0) + 1);
        totalDeductions++;
        for (let si = 0; si < sols.length; si++) {
          if (img.deduce === E_ON) assert.equal(sols[si].e[img.edge], E_ON, `[${img.rule}] ${tag} e[${img.edge}]=ON disagreed`);
          if (img.deduce === E_OFF) assert.notEqual(sols[si].e[img.edge], E_ON, `[${img.rule}] ${tag} e[${img.edge}]=OFF disagreed`);
        }
      }
    }
  }

  assert.ok(multiBoards >= 150, `expected >= 150 multi-solution boards, got ${multiBoards}`);
  assert.ok(totalDeductions >= 300, `expected >= 300 sound deductions, got ${totalDeductions}`);
  assert.ok(imagineChecks > 0, `expected > 0 lookahead checks, got ${imagineChecks}`);
  assert.ok(firedRules.size >= 6, `expected >= 6 distinct rules exercised, got ${[...firedRules.keys()].join(', ')}`);
});

test('generatePuzzle mukkonn produces unique, human-solvable puzzles with rich explanations', () => {
  const p = generatePuzzle({
    rows: 6, cols: 6, style: 'mukkonn', seed: 4242, maxMs: 6000,
  });
  assert.ok(p, 'expected generated 6x6 Mukkonn Enn puzzle');
  assert.equal(p.fullBoard, true);
  assert.ok(p.mukkonn && p.mukkonn.length >= 4);
  const P = compile({ ...p });
  const sol = solve(P, { limit: 2 });
  assert.equal(sol.count, 1, 'generated Mukkonn Enn puzzle must be unique');
  const r = rate(P);
  assert.equal(r.solved, true, 'generated Mukkonn Enn puzzle should be human-solvable');
  for (const step of r.steps) {
    if (!step.rule.startsWith('mukkonn')) continue;
    const exp = explainStep(P, step);
    assert.ok(exp && exp.text && exp.nudge, `missing explanation for ${step.rule}`);
  }
});
