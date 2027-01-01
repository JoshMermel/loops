import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCsv, compile, solve, initialState, cloneState,
  E_ON, E_OFF, LOOP, OFF, WHITE, BLACK, FACE_IN, FACE_OUT,
} from '../js/logic.js';
import { RULES, nextSteps, rate, ruleApplies } from '../js/rating.js';
import { bestImagine } from '../js/imagine.js';
import { computeClosedLoopParity } from '../js/dual.js';
import { emptyMarks } from '../js/session.js';
import { reconcileAutoX, reconcileAutoShade, reconcileAutoGray } from '../js/marks.js';
import { clueStates, earlyLoopEdges } from '../js/clues.js';
import { VARIANTS, VARIANTS_CANONICAL } from '../js/variants/index.js';
import { resolveTurncoatColorsFromLoop } from '../js/variants/turncoat.js';

const root = fileURLToPath(new URL('..', import.meta.url));

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const CLUE_FIELDS = ['clues', 'givens', ...VARIANTS_CANONICAL.map((v) => v.field)];

function dropClues(raw, k, rand) {
  const copy = structuredClone(raw);
  for (let t = 0; t < k; t++) {
    const active = CLUE_FIELDS.filter((f) => Array.isArray(copy[f]) && copy[f].length > 2);
    if (!active.length) break;
    const f = active[(rand() * active.length) | 0];
    if (f === 'waterwalk') {
      const numIdxs = copy.waterwalk.map((w, i) => (w.n > 0 ? i : -1)).filter((i) => i >= 0);
      if (numIdxs.length <= 2) continue;
      copy.waterwalk.splice(numIdxs[(rand() * numIdxs.length) | 0], 1);
    } else if (f === 'blocks') {
      const numIdxs = copy.blocks.map((b, i) => (b.n !== null && b.n !== undefined && b.n >= 0 ? i : -1)).filter((i) => i >= 0);
      if (numIdxs.length <= 2) continue;
      copy.blocks[numIdxs[(rand() * numIdxs.length) | 0]].n = null;
    } else {
      copy[f].splice((rand() * copy[f].length) | 0, 1);
    }
  }
  copy.solution = null;
  return copy;
}

function solDetails(P, sol) {
  const on = new Uint8Array(P.N);
  for (let x = 0; x < P.numEdges; x++) if (sol.e[x] === E_ON) { on[P.edgeA[x]]++; on[P.edgeB[x]]++; }
  const F = Math.max(0, (P.rows - 1) * (P.cols - 1));
  const rawPar = computeClosedLoopParity(P, sol.e);
  let face = null;
  if (rawPar && F > 0) {
    face = new Uint8Array(F);
    for (let f = 0; f < F; f++) face[f] = rawPar[f] === 1 ? FACE_IN : FACE_OUT;
  }
  const isTurnCell = (i) => {
    const i4 = i * 4;
    const u = P.ed[i4] >= 0 && sol.e[P.ed[i4]] === E_ON;
    const d = P.ed[i4 + 2] >= 0 && sol.e[P.ed[i4 + 2]] === E_ON;
    const r = P.ed[i4 + 1] >= 0 && sol.e[P.ed[i4 + 1]] === E_ON;
    const l = P.ed[i4 + 3] >= 0 && sol.e[P.ed[i4 + 3]] === E_ON;
    return !((u && d) || (r && l));
  };
  let tcColor = null;
  if (P.hasGrayTurncoat) {
    tcColor = new Uint8Array(P.N);
    resolveTurncoatColorsFromLoop(P, sol.e, tcColor);
  }
  return { e: sol.e, on, face, isTurnCell, tcColor };
}

function ruleAppliesTo(rule, P, st) {
  if (rule.free || rule.usesUniqueness) return false;
  if (rule.grayOnly && !st.hasGray) return false;
  if (rule.active && !rule.active(P, st)) return false;
  return ruleApplies(rule, P, st);
}

function checkSetAgainstSols(P, sols, [kind, idx, val]) {
  for (let si = 0; si < sols.length; si++) {
    const s = sols[si];
    if (kind === 'e') {
      if (val === E_ON && s.e[idx] !== E_ON) return `e[${idx}]=ON disagreed with sol#${si}`;
      if (val === E_OFF && s.e[idx] === E_ON) return `e[${idx}]=OFF disagreed with sol#${si}`;
    } else if (kind === 'c') {
      if (val === LOOP && s.on[idx] === 0) return `c[${idx}]=LOOP disagreed with sol#${si}`;
      if (val === OFF && s.on[idx] > 0) return `c[${idx}]=OFF disagreed with sol#${si}`;
    } else if (kind === 'f') {
      if (s.face && s.face[idx] !== val) return `f[${idx}]=${val} disagreed with sol#${si} (${s.face[idx]})`;
    } else if (kind === 'g' || kind === 'sg') {
      const turn = s.isTurnCell(idx);
      if (val === WHITE && turn) return `${kind}[${idx}]=WHITE disagreed (turn)`;
      if (val === BLACK && !turn) return `${kind}[${idx}]=BLACK disagreed (straight)`;
    } else if (kind === 'tcg') {
      if (s.tcColor && (s.tcColor[idx] === WHITE || s.tcColor[idx] === BLACK) && s.tcColor[idx] !== val) {
        return `tcg[${idx}]=${val} disagreed with sol#${si} (${s.tcColor[idx]})`;
      }
    }
  }
  return null;
}

const SAMPLE_BOOK_IDS = [
  'masyu-8x8-hard', 'masyu-gray', 'masyu-swiss-10x10',
  'simple-mixed-8x8',
  'slither-7x7-hard', 'slither-sheep-7x7',
  'midloop-7x7-hard', 'castle-7x7-hard', 'castle-allgray-8x8',
  'corral-7x7-hard', 'corral-inout-7x7',
  'geradeweg-8x8-hard',
  'shingoki-8x8-hard', 'shingoki-gray-8x8',
  'balance-8x8-hard', 'balance-unnumbered-8x8',
  'blockslither-jigsaw-8x8', 'blockslither-jigsaw-10x10', 'blockslither-pentomino', 'blockslither-quad-12x12',
  'myopia-8x8', 'simple-uchisoto-8x8',
  'entryexit-8x8', 'doubleback-8x8', 'detour-8x8', 'dotchi-8x8', 'waterwalk-8x8', 'vslither-7x7', 'mukkonn-8x8', 'maxiloop-8x8', 'switchback-8x8', 'innieoutie-8x8', 'turncoat-8x8', 'turncoat-gray-8x8', 'corridorelbow-8x8',
  'hybrid-corral-slither', 'hybrid-castle-masyu',
];

test('cross-genre soundness: Auto-X/Auto-Shade, live clueStates, and multi-solution human rules hold across all variants', () => {
  const rand = makeRng(20261228);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'data', 'manifest.json'), 'utf8'));
  const byId = new Map(manifest.books.map((b) => [b.id, b.file]));
  const files = SAMPLE_BOOK_IDS.map((id) => {
    const file = byId.get(id);
    assert.ok(file, `SAMPLE_BOOK_IDS entry "${id}" is missing from data/manifest.json`);
    return file;
  });

  let multiBoards = 0;
  let ruleChecks = 0;
  let imagineChecks = 0;
  let autoChecks = 0;
  let cascadeDeductions = 0;
  const rulesExercised = new Set();

  for (const relFile of files) {
    const rows = parseCsv(fs.readFileSync(path.join(root, relFile), 'utf8'));
    const picks = rows.slice(0, Math.min(3, rows.length));

    // 1. Auto-X, Auto-Shade, Auto-Gray soundness + zero-false-positive live clueStates on partial valid solutions
    for (const raw of picks) {
      const P = compile({ ...raw });
      const sol = solve(P, { limit: 1 });
      assert.ok(sol.solutions.length >= 1, `${relFile} ${raw.name} must have a solution`);
      const sd = solDetails(P, sol.solutions[0]);
      const onEdges = [];
      const offEdges = [];
      for (let x = 0; x < P.numEdges; x++) {
        if (P.edgeA[x] < 0) continue;
        if (sd.e[x] === E_ON) onEdges.push(x);
        else offEdges.push(x);
      }

      for (const frac of [0.3, 0.7]) {
        const m = emptyMarks(P);
        for (const x of onEdges) if (rand() < frac) m.edges[x] = 1;
        for (const x of offEdges) if (rand() < frac * 0.4) m.edges[x] = 2;
        if (P.hasGivens) for (const gv of P.givens) m.edges[gv.edge] = gv.v ? 1 : 2;
        if (P.hasMidloop) for (const ml of P.midloop) if (ml.dir !== 'C') m.edges[ml.edge] = 1;
        reconcileAutoGray(P, m);
        const pre = reconcileAutoX(P, m, true, { useShade: true });
        reconcileAutoShade(P, m, true, pre);

        autoChecks++;
        for (let x = 0; x < P.numEdges; x++) {
          assert.notEqual(m.edges[x] === 2 && sd.e[x] === E_ON, true, `[AutoX] ${relFile} ${raw.name} crossed out solution edge ${x}`);
        }
        if (sd.face) {
          const faceExt = P.hasVoids ? P.faceExterior : null;
          for (let f = 0; f < m.faces.length; f++) {
            if (faceExt && faceExt[f]) continue;
            if (m.faces[f]) {
              assert.equal(m.faces[f], sd.face[f], `[AutoShade] ${relFile} ${raw.name} wrong shade at face ${f}`);
            }
          }
        }
        if (P.hasGrayTurncoat && sd.tcColor && m.tcGrays) {
          for (let k = 0; k < P.tcGrays.length; k++) {
            if (m.tcGrays[k]) {
              assert.equal(m.tcGrays[k], sd.tcColor[P.tcGrays[k]], `[AutoGray-Turncoat] ${relFile} ${raw.name} wrong autoTCG at k=${k}`);
            }
          }
        }
        assert.equal(clueStates(P, m).includes('bad'), false, `[clueStates-Masyu] ${relFile} ${raw.name} false bad`);
        const allDrawn = onEdges.every((x) => m.edges[x] === 1);
        if (!allDrawn) {
          assert.equal(earlyLoopEdges(P, m).size, 0, `[earlyLoop] ${relFile} ${raw.name} false earlyLoop`);
        }
        for (const v of VARIANTS) {
          if (!v.active(P)) continue;
          assert.equal(v.clueStates(P, m).includes('bad'), false, `[clueStates-${v.id}] ${relFile} ${raw.name} false bad`);
        }
      }
    }

    // 2. Multi-solution human-rule soundness: drop clues until >= 2 solutions, verify all non-uniqueness rules, imagine, and full rate() cascade
    let gotMulti = false;
    for (let pi = 0; pi < picks.length && !gotMulti; pi++) {
      const raw = picks[pi];
      if (raw.rows * raw.cols > 100) continue;
      for (let drops = 1; drops <= 4 && !gotMulti; drops++) {
        const P = compile(dropClues(raw, drops, rand));
        const res = solve(P, { limit: 25, maxNodes: 15000 });
        if (res.exceeded || res.solutions.length < 2) continue;
        gotMulti = true;
        multiBoards++;
        const allSols = res.solutions.map((s) => solDetails(P, s));

        const cases = [{ st: initialState(P), sols: allSols, tag: 'init' }];
        const s0 = allSols[0];
        const part = initialState(P);
        for (let x = 0; x < P.numEdges; x++) {
          if (P.edgeA[x] < 0) continue;
          if (s0.e[x] === E_ON && rand() < 0.35) part.e[x] = E_ON;
          else if (s0.e[x] !== E_ON && rand() < 0.25) part.e[x] = E_OFF;
        }
        const sub = allSols.filter((s) => {
          for (let x = 0; x < P.numEdges; x++) {
            if (part.e[x] === E_ON && s.e[x] !== E_ON) return false;
            if (part.e[x] === E_OFF && s.e[x] === E_ON) return false;
          }
          return true;
        });
        if (sub.length >= 2) cases.push({ st: part, sols: sub, tag: 'partial' });

        for (const { st, sols, tag } of cases) {
          const work = cloneState(st);
          const F = Math.max(0, (P.rows - 1) * (P.cols - 1));
          work.face = new Uint8Array(F);
          nextSteps(P, work, null, null, 0);
          const stepCache = {};
          for (const rule of RULES) {
            if (!ruleAppliesTo(rule, P, work)) continue;
            const firings = rule.find(P, work, { stepCache });
            ruleChecks++;
            if (firings.length) rulesExercised.add(rule.id);
            for (const f of firings) {
              for (const s of f.sets) {
                const bad = checkSetAgainstSols(P, sols, s);
                assert.equal(bad, null, `[RULE ${rule.id}] ${relFile} ${raw.name} (${tag}, ${sols.length} sols): ${bad}`);
              }
            }
          }
          const img = bestImagine(P, work, { costCap: 90, stepCache });
          if (img) {
            imagineChecks++;
            rulesExercised.add(img.rule);
            const isGray = img.grayCell !== undefined && img.grayCell >= 0;
            const isShGray = isGray && P.hasGrayShingoki && P.shGrayAt[img.grayCell] >= 0;
            const isTcGray = isGray && !isShGray && P.hasGrayTurncoat && P.tcGrayAt[img.grayCell] >= 0;
            const imgSet = isGray
              ? [isTcGray ? 'tcg' : isShGray ? 'sg' : 'g', img.grayCell, img.deduce]
              : ['e', img.edge, img.deduce];
            const bad = checkSetAgainstSols(P, sols, imgSet);
            assert.equal(bad, null, `[IMAGINE ${img.rule}] ${relFile} ${raw.name} (${tag}, ${sols.length} sols): ${bad}`);
          }
        }

        // Full multi-step rate() cascade on the multi-solution board (catches chained rule interactions;
        // skips tryEdge since multi-solution boards cannot finish and tryEdge would scan every undecided edge)
        const rated = rate(P, { without: ['symmetry', 'tryEdge'] });
        for (const step of rated.steps) {
          if (!step.sets || !step.sets.length) continue;
          rulesExercised.add(step.rule);
          for (const s of step.sets) {
            cascadeDeductions++;
            const bad = checkSetAgainstSols(P, allSols, s);
            assert.equal(bad, null, `[CASCADE ${step.rule}] ${relFile} ${raw.name} (${allSols.length} sols): ${bad}`);
          }
        }
      }
    }
  }

  assert.ok(multiBoards >= 20, `expected >= 20 multi-solution boards checked, got ${multiBoards}`);
  assert.ok(ruleChecks >= 500, `expected >= 500 rule checks, got ${ruleChecks}`);
  assert.ok(imagineChecks > 0, `expected > 0 lookahead checks, got ${imagineChecks}`);
  assert.ok(cascadeDeductions >= 300, `expected >= 300 cascaded multi-solution deductions, got ${cascadeDeductions}`);
  assert.ok(rulesExercised.size >= 35, `expected >= 35 distinct rules exercised, got ${rulesExercised.size}`);
  assert.ok(autoChecks >= 150, `expected >= 150 autoX/clueState checks, got ${autoChecks}`);
});
