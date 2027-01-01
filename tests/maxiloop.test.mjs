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
import { maxiloopStates, maxiloopVariant } from '../js/variants/maxiloop.js';
import { MAXILOOP_RULES } from '../js/variants/maxiloop_rules.js';
import { hasSwastika2x2Puzzle } from '../js/variants/_regions.js';
import { randomOrganicRegions } from '../js/gen/regions.js';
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

function randomMaxiloopBoard(rows, cols, rand) {
  const N = rows * cols;
  const numRegions = 3 + ((rand() * Math.max(2, Math.floor(N / 3) - 2)) | 0);
  const regions = randomOrganicRegions(rows, cols, rand, { numRegions, minSize: 2 });
  if (!regions) return null;
  const firstOf = new Map();
  const sizeOf = new Map();
  for (let i = 0; i < N; i++) {
    const rid = regions[i];
    if (!firstOf.has(rid)) firstOf.set(rid, i);
    sizeOf.set(rid, (sizeOf.get(rid) || 0) + 1);
  }
  const maxiloop = [];
  for (const [rid, tl] of firstOf.entries()) {
    if (rand() < 0.72) {
      const sz = sizeOf.get(rid);
      const n = 1 + ((rand() * sz) | 0);
      maxiloop.push({ r: (tl / cols) | 0, c: tl % cols, n });
    }
  }
  if (!maxiloop.length) {
    const [rid, tl] = firstOf.entries().next().value;
    maxiloop.push({ r: (tl / cols) | 0, c: tl % cols, n: Math.min(2, sizeOf.get(rid)) });
  }
  return { name: 'rand_mx', rows, cols, clues: [], fullBoard: true, regions, maxiloop };
}

test('Maxi Loop exact solver matches brute-force referenceCount on 150 random 4x4 and 4x5 boards', () => {
  const rand = makeRng(202612311);
  let checked = 0;
  let zeroCount = 0;
  let uniqueCount = 0;
  let multiCount = 0;

  for (let attempt = 0; attempt < 300 && checked < 150; attempt++) {
    const rows = 4;
    const cols = checked % 3 === 0 ? 5 : 4;
    const raw = randomMaxiloopBoard(rows, cols, rand);
    if (!raw) continue;
    const P = compile({ ...raw });
    const fast = solve(P, { limit: 500 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on board #${checked} (${rows}x${cols}): regions=${raw.regions.join(',')} mx=${JSON.stringify(raw.maxiloop)}`);
    checked++;
    if (ref === 0) zeroCount++;
    else if (ref === 1) uniqueCount++;
    else multiCount++;
  }
  assert.equal(checked, 150);
  assert.ok(zeroCount > 0 && multiCount > 0, `expected diverse solution counts (0:${zeroCount}, 1:${uniqueCount}, 2+:${multiCount})`);
});

test('Maxi Loop CSV round-trip, 90° CW rotation, symmetryKey invariance, and printLegend', () => {
  const raw = {
    name: 'mx_rt',
    rows: 4,
    cols: 4,
    clues: [],
    fullBoard: true,
    regions: [
      0, 0, 1, 1,
      0, 0, 1, 1,
      2, 2, 2, 3,
      2, 3, 3, 3,
    ],
    maxiloop: [
      { r: 0, c: 0, n: 2 },
      { r: 0, c: 2, n: 4 },
      { r: 2, c: 0, n: 3 },
      { r: 2, c: 3, n: 1 },
    ],
  };
  const P = compile({ ...raw });
  const csv = toCsvRow(P);
  assert.ok(csv.includes('0:0:MX2') && csv.includes('0:2:MX4') && csv.includes('2:3:MX1'), `unexpected CSV: ${csv}`);

  const parsed = parseCsv(csv)[0];
  assert.deepEqual(parsed.maxiloop, raw.maxiloop);
  assert.deepEqual(parsed.regions, raw.regions);
  assert.equal(parsed.fullBoard, true);

  const key0 = symmetryKey(P);
  let cur = P;
  for (let rot = 1; rot <= 4; rot++) {
    cur = compile(rotatePuzzleCW(cur));
    assert.equal(symmetryKey(cur), key0, `symmetryKey changed on rotation ${rot}`);
  }
  const leg = maxiloopVariant.printLegend([P], (s) => `<svg>${s}</svg>`);
  assert.ok(leg && leg.id === 'maxiloop' && leg.text.includes('Maxi Loop'));
});

test('Maxi Loop live states (zero false positives), .done dimming, and Auto-X bookkeeping', () => {
  const raw = {
    name: 'mx_live',
    rows: 4,
    cols: 4,
    clues: [],
    fullBoard: true,
    regions: [
      0, 0, 1, 1,
      0, 0, 1, 1,
      2, 2, 3, 3,
      2, 2, 3, 3,
    ],
    maxiloop: [
      { r: 0, c: 0, n: 3 },
      { r: 0, c: 2, n: 3 },
      { r: 2, c: 0, n: 4 },
    ],
  };
  const P = compile({ ...raw });
  const res = solve(P, { limit: 1 });
  assert.ok(res.solutions.length >= 1);
  const sol = res.solutions[0];

  const m = emptyMarks(P);
  assert.deepEqual(maxiloopStates(P, m), ['', '', '']);

  // Partial solution + Auto-X: zero false positives, never crosses a solution edge
  const rand = makeRng(7744);
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] >= 0 && sol.e[x] === E_ON && rand() < 0.65) m.edges[x] = 1;
  }
  reconcileAutoX(P, m, true);
  assert.equal(maxiloopStates(P, m).includes('bad'), false);
  for (let x = 0; x < P.numEdges; x++) {
    assert.notEqual(m.edges[x] === 2 && sol.e[x] === E_ON, true, `Auto-X crossed solution edge ${x}`);
  }

  // Full solution -> all 'done'
  const mDone = emptyMarks(P);
  for (let x = 0; x < P.numEdges; x++) if (sol.e[x] === E_ON) mDone.edges[x] = 1;
  assert.deepEqual(maxiloopStates(P, mDone), ['done', 'done', 'done']);

  // Intentional overshoot in region 0 (n=3): draw 4-dot path (1,0)-(0,0)-(0,1)-(1,1) -> bad!
  const mBad = emptyMarks(P);
  mBad.edges[P.ed[0 * 4 + 2]] = 1;
  mBad.edges[P.ed[0 * 4 + 1]] = 1;
  mBad.edges[P.ed[1 * 4 + 2]] = 1;
  assert.equal(maxiloopStates(P, mBad)[0], 'bad');

  // Auto-X caps size-3 path in region 0 (n=3): draw (1,0)-(0,0)-(0,1) -> (1,0)-(1,1) and (0,1)-(1,1) auto-X'd
  const mAx = emptyMarks(P);
  mAx.edges[P.ed[0 * 4 + 2]] = 1;
  mAx.edges[P.ed[0 * 4 + 1]] = 1;
  reconcileAutoX(P, mAx, true);
  assert.equal(mAx.edges[P.ed[4 * 4 + 1]], 2, 'Auto-X must cap bottom end of length-3 run');
  assert.equal(mAx.edges[P.ed[1 * 4 + 2]], 2, 'Auto-X must cap right end of length-3 run');
});

test('all 11 MAXILOOP_RULES + imagineLocal are 100% sound on 150 random multi-solution boards', () => {
  const rand = makeRng(202612312);
  let multiBoards = 0;
  let totalDeductions = 0;
  let imagineChecks = 0;
  const firedRules = new Map();

  for (let attempt = 0; attempt < 2500 && multiBoards < 150; attempt++) {
    const rows = 4;
    const cols = attempt % 2 === 0 ? 4 : 5;
    const raw = randomMaxiloopBoard(rows, cols, rand);
    if (!raw) continue;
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
      for (const rule of MAXILOOP_RULES) {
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
  assert.ok(firedRules.size >= 8, `expected >= 8 distinct rules exercised, got ${[...firedRules.keys()].join(', ')}`);
});

test('generatePuzzle maxiloop produces unique, swastika-free, human-solvable puzzles with rich explanations', () => {
  const p = generatePuzzle({
    rows: 6, cols: 6, style: 'maxiloop', seed: 5151, maxMs: 6000,
  });
  assert.ok(p, 'expected generated 6x6 Maxi Loop puzzle');
  assert.equal(p.fullBoard, true);
  assert.ok(p.maxiloop && p.maxiloop.length >= 3);
  const P = compile({ ...p });
  assert.equal(hasSwastika2x2Puzzle(P), false, 'Maxi Loop regions must never contain 2x2 swastika borders');
  const sol = solve(P, { limit: 2 });
  assert.equal(sol.count, 1, 'generated Maxi Loop puzzle must be unique');
  const r = rate(P);
  assert.equal(r.solved, true, 'generated Maxi Loop puzzle should be human-solvable');
  for (const step of r.steps) {
    if (!step.rule.startsWith('maxi')) continue;
    const exp = explainStep(P, step);
    assert.ok(exp && exp.text && exp.nudge, `missing explanation for ${step.rule}`);
  }
});
