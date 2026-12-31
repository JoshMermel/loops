// Corridor & Elbow puzzle generator (pure Node/worker solution-first generator).
// Produces verified, human-rated Full-board Corridor & Elbow puzzles (visit every dot;
// C = 2 opposite edges, E = 2 adjacent edges).
import { compile, solve, E_ON } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  faceOrbitKeys, sampleSymmetricFullLoop, isImpossibleSymFull,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const CORRIDOR_ELBOW_STYLES = new Set(['corridorelbow']);

/**
 * Compute every valid Corridor & Elbow clue `{ r, c, t: 'C' | 'E' }` on dual squares of `edges`.
 */
export function allowedCorridorElbow(rows, cols, edges, grid = null) {
  const empty = grid || compile({ name: 'tmp', rows, cols, clues: [] });
  const fr = rows - 1, fc = cols - 1;
  const fe = empty.faceEdges;
  const out = [];
  for (let r = 0; r < fr; r++) {
    for (let c = 0; c < fc; c++) {
      const f = r * fc + c;
      if (empty.hasVoids && ((empty.faceExterior && empty.faceExterior[f]) || (empty.faceHoleId && empty.faceHoleId[f] >= 0))) continue;
      const f4 = f * 4;
      let mask = 0;
      for (let d = 0; d < 4; d++) {
        const x = fe[f4 + d];
        if (x >= 0 && edges[x] === E_ON) mask |= (1 << d);
      }
      if (mask === 0b0101 || mask === 0b1010) out.push({ r, c, t: 'C' });
      else if (mask === 0b0011 || mask === 0b0110 || mask === 0b1100 || mask === 0b1001) out.push({ r, c, t: 'E' });
    }
  }
  return out;
}

/**
 * Generate one verified, human-rated Full-board Corridor & Elbow puzzle (`style: 'corridorelbow'`;
 * supports `layout`: `'rot180'|'mirror'`).
 */
export function generateCorridorElbowPuzzle({
  rows, cols, layout = 'none', rand, deadline, maxAttempts = Infinity,
  maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  if ((rows * cols) & 1) return null; // full-board Hamiltonian cycle requires even vertex count
  const symLayout = (layout === 'rot180' || layout === 'mirror') ? layout : null;
  if (layout && layout !== 'none' && !symLayout) return null;
  if (symLayout && isImpossibleSymFull(rows, cols, symLayout)) return null;

  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1, F = fr * fc;
  const pruneNodeCap = N >= 100 ? 22000 : 14000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Expert' || targetTier === 'Hard';
  const minClues = N >= 64 ? 6 : 4;
  const minEach = 2;
  const maxClues = beginnerOnly ? Math.floor(F * 0.50) : mediumOnly ? Math.floor(F * 0.42) : Math.floor(F * 0.36);

  const emptyFull = compile({ name: 'ef', rows, cols, clues: [], fullBoard: true });
  const sortFace = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * fc + a.c) - (b.r * fc + b.c)) : list);
  const compileCE = (corridorelbow) => compile({ name, rows, cols, clues: [], fullBoard: true, corridorelbow });

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    let edges = null;
    if (symLayout) {
      const sym = sampleSymmetricFullLoop(emptyFull, symLayout, rand, 6000);
      edges = sym ? sym.e : null;
    } else {
      const r = solve(emptyFull, { limit: 1, rng: rand, maxNodes: 8000 });
      edges = r.count ? r.solutions[0].e : null;
    }
    if (!edges) continue;

    const ceInit = allowedCorridorElbow(rows, cols, edges, emptyFull);
    if (ceInit.length < minClues) continue;
    let initC = 0, initE = 0;
    for (const cl of ceInit) if (cl.t === 'C') initC++; else initE++;
    if (initC < minEach || initE < minEach) continue;

    const byFace = new Map();
    for (let i = 0; i < ceInit.length; i++) byFace.set(ceInit[i].r * fc + ceInit[i].c, i);
    const seenOrbit = new Uint8Array(ceInit.length);
    const units = [];
    for (let i = 0; i < ceInit.length; i++) {
      if (seenOrbit[i]) continue;
      const cl = ceInit[i];
      const idxs = [];
      if (symLayout) {
        for (const fk of faceOrbitKeys(symLayout, fr, fc, cl.r, cl.c)) {
          const j = byFace.get(fk);
          if (j !== undefined && !seenOrbit[j]) { seenOrbit[j] = 1; idxs.push(j); }
        }
      } else {
        seenOrbit[i] = 1;
        idxs.push(i);
      }
      // Slightly prefer stripping corner Elbows early and keeping balanced C/E clues
      const onR = cl.r === 0 || cl.r === fr - 1;
      const onC = cl.c === 0 || cl.c === fc - 1;
      const isBoardCorner = onR && onC;
      const bias = (isBoardCorner ? 0.35 : 0.0) + (cl.t === 'C' ? -0.10 : 0.0);
      if (idxs.length) units.push({ idxs, bias, key: rand() * 0.55 + bias });
    }
    units.sort((a, b) => a.key - b.key);

    const p0 = checkFullPoolSolvable(compileCE(sortFace(ceInit)), {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, skipPropagateForBeginner: true,
    });
    if (!p0.ok) continue;

    const activeU = new Uint8Array(units.length).fill(1);
    let activeCount = ceInit.length;

    const compileCurrent = () => {
      const cur = [];
      for (let ui = 0; ui < units.length; ui++) {
        if (!activeU[ui]) continue;
        for (const idx of units[ui].idxs) cur.push(ceInit[idx]);
      }
      return compileCE(sortFace(cur));
    };
    const canDropUnit = (ui) => activeCount - units[ui].idxs.length >= minClues;
    const applyDropUnit = (ui) => {
      activeU[ui] = 0;
      activeCount -= units[ui].idxs.length;
      return () => { activeU[ui] = 1; activeCount += units[ui].idxs.length; };
    };
    const buildActiveUnits = (reOrder) => {
      const rem = [];
      for (let ui = 0; ui < units.length; ui++) if (activeU[ui]) rem.push(ui);
      if (!reOrder) { rem.reverse(); return rem; }
      return rem
        .map((ui) => ({ ui, key: rand() * 0.55 + units[ui].bias }))
        .sort((a, b) => b.key - a.key)
        .map((x) => x.ui);
    };

    if (p0.baseTight) {
      pruneRulePass(buildActiveUnits(false), {
        deadline, canAct: canDropUnit, applyAct: applyDropUnit, compileCurrent, mode: 'propagate',
      });
    }
    pruneRulePass(buildActiveUnits(true), {
      deadline, canAct: canDropUnit, applyAct: applyDropUnit, compileCurrent, mode: 'rules', fastUpto,
    });

    const { cachedRated } = pruneExactWithRollback({
      buildPass2Actions: () => buildActiveUnits(true),
      deadline,
      canAct: canDropUnit,
      applyAct: applyDropUnit,
      compileCurrent,
      pruneNodeCap,
      maxStrips: (rem) => (deepStrip ? rem.length : Math.max(2, Math.min(8, Math.ceil(rem.length * 0.45)))),
      wantUnsolved,
      beginnerOnly,
      mediumOnly,
      targetTier,
      maxTierIdx,
      isWithin,
    });

    if (activeCount < minClues || activeCount > maxClues) continue;
    const finalList = [];
    let cntC = 0, cntE = 0;
    for (let ui = 0; ui < units.length; ui++) {
      if (!activeU[ui]) continue;
      for (const idx of units[ui].idxs) {
        const cl = ceInit[idx];
        finalList.push(cl);
        if (cl.t === 'C') cntC++; else cntE++;
      }
    }
    if (cntC < minEach || cntE < minEach) continue;

    const finalSorted = sortFace(finalList);
    const P = compileCE(finalSorted);
    const rated = cachedRated || rate(P, { maxTierIdx: effectiveMaxTier, stopOnUnsolved: !wantUnsolved });
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    // Require genuine Corridor & Elbow rules to fire (not trivial Simple Loop)
    if (rated.solved && rated.steps) {
      let ownHits = 0;
      for (let i = 0; i < rated.steps.length; i++) {
        const rId = rated.steps[i].rule;
        if (rId.startsWith('ce') || rId === 'faceClue' || rId === 'faceClueChain') ownHits++;
      }
      if (ownHits < (N >= 64 ? 3 : 2)) continue;
    }

    // Verify Corridor vs Elbow distinction is load-bearing (downgrading to Slitherlink 2s breaks uniqueness)
    if (N >= 64) {
      const asSlither2 = compile({
        name: 'chk2', rows, cols, clues: [], fullBoard: true,
        slither: finalSorted.map((cl) => ({ r: cl.r, c: cl.c, n: 2 })),
      });
      const r2 = solve(asSlither2, { limit: 2, maxNodes: 12000 });
      if (!r2.exceeded && r2.count === 1) continue;
    }

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}
