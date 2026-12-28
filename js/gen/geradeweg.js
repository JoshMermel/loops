// Geradeweg ("Straight Path") puzzle generator (pure Node-side solution-first generator).
import { compile } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  randomLoop, randomSymmetricLoop, clueOrbitKeys, forEachLoopVertexArms,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const GERADEWEG_STYLES = new Set(['geradeweg']);

/**
 * Compute every valid Geradeweg clue `{ r, c, n, isCorner }` for loop `edges` on `rows x cols`.
 *   - Straight vertex: `n = lenNeg + lenPos` (`isCorner: false`).
 *   - Turn vertex: valid iff both orthogonal arms have equal length `l1 === l2`, giving `n = l1` (`isCorner: true`).
 */
export function allowedGeradeweg(rows, cols, edges) {
  const out = [];
  forEachLoopVertexArms(rows, cols, edges, (r, c, d1, d2, l1, l2) => {
    if ((d1 ^ 2) === d2) out.push({ r, c, n: l1 + l2, isCorner: false });
    else if (l1 === l2) out.push({ r, c, n: l1, isCorner: true });
  });
  return out;
}

/** Generate one verified, human-rated pure Geradeweg puzzle (`layout`: `'none'|'rot180'|'mirror'|'transpose'`). */
export function generateGeradewegPuzzle({
  rows, cols, layout = 'none', rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const symLayout = (layout === 'rot180' || layout === 'mirror' || layout === 'transpose') ? layout : null;
  if (layout && layout !== 'none' && !symLayout) return null;
  if (symLayout === 'transpose' && rows !== cols) return null;
  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1;
  const pruneNodeCap = N >= 200 ? 12000 : N <= 64 ? 12000 : 25000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const minClues = N >= 64 ? 5 : 4;
  const minDistinctN = N >= 64 ? 3 : 2;

  const sortCell = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c)) : list);
  const compileG = (geradeweg) => compile({ name, rows, cols, clues: [], geradeweg });

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const loopOpts = {
      targetFill: 0.36 + 0.18 * rand(),
      steps: Math.max(180, fr * fc * 26),
    };
    const loop = symLayout
      ? randomSymmetricLoop(rows, cols, rand, symLayout, loopOpts)
      : randomLoop(rows, cols, rand, loopOpts);
    if (!loop || loop.loopCells < Math.max(12, Math.floor(N * 0.36)) || loop.emptyBorders > 0) continue;

    const gwInit = allowedGeradeweg(rows, cols, loop.edges);
    if (gwInit.length < minClues) continue;
    const initNums = new Set(gwInit.map((g) => g.n));
    if (initNums.size < minDistinctN) continue;

    // Gentle pruning bias: strip n=1 slightly earlier and keep larger numbers (n>=3) & equal corners longer
    const pruneBiasOf = (g) => {
      if (g.n >= 4) return g.isCorner ? -0.55 : -0.40;
      if (g.n === 3) return g.isCorner ? -0.35 : -0.20;
      if (g.n === 2) return g.isCorner ? -0.15 : 0.0;
      return 0.20; // n === 1
    };

    // Group into symmetry orbits (singletons when symLayout is null)
    const byCell = new Map();
    for (let i = 0; i < gwInit.length; i++) byCell.set(gwInit[i].r * cols + gwInit[i].c, i);
    const seenOrbit = new Uint8Array(gwInit.length);
    const units = [];
    for (let i = 0; i < gwInit.length; i++) {
      if (seenOrbit[i]) continue;
      const g = gwInit[i];
      const idxs = [];
      if (symLayout) {
        for (const ck of clueOrbitKeys(symLayout, rows, cols, g.r, g.c)) {
          const j = byCell.get(ck);
          if (j !== undefined && !seenOrbit[j]) { seenOrbit[j] = 1; idxs.push(j); }
        }
      } else {
        seenOrbit[i] = 1;
        idxs.push(i);
      }
      if (idxs.length) units.push({ idxs, bias: pruneBiasOf(g), key: rand() * 0.45 + pruneBiasOf(g) });
    }
    units.sort((a, b) => a.key - b.key);

    const p0 = checkFullPoolSolvable(compileG(sortCell(gwInit.map(({ r, c, n }) => ({ r, c, n })))), {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, skipPropagateForBeginner: true,
    });
    if (!p0.ok) continue;

    const activeU = new Uint8Array(units.length).fill(1);
    let activeCount = gwInit.length;
    const compileCurrent = () => {
      const cur = [];
      for (let ui = 0; ui < units.length; ui++) {
        if (!activeU[ui]) continue;
        for (const idx of units[ui].idxs) {
          const it = gwInit[idx];
          cur.push({ r: it.r, c: it.c, n: it.n });
        }
      }
      return compileG(sortCell(cur));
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
        .map((ui) => ({ ui, key: rand() * 0.45 + units[ui].bias }))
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
      isWithin,
      beginnerOnly,
      mediumOnly,
      effectiveMaxTier,
      mediumPolicy: 'skipGe1',
    });

    if (Date.now() >= deadline) break;
    const fin = [];
    let hasCorner = false, hasStraight = false;
    for (let ui = 0; ui < units.length; ui++) {
      if (!activeU[ui]) continue;
      for (const idx of units[ui].idxs) {
        const it = gwInit[idx];
        if (it.isCorner) hasCorner = true;
        else hasStraight = true;
        fin.push({ r: it.r, c: it.c, n: it.n });
      }
    }
    if (fin.length < minClues || !hasCorner || !hasStraight) continue;
    if (new Set(fin.map((g) => g.n)).size < minDistinctN) continue;

    const P = compileG(sortCell(fin));
    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}
