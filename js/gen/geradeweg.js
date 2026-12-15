// Geradeweg ("Straight Path") puzzle generator (pure Node-side solution-first generator).
import { compile, E_ON } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  randomLoop,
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
  const edgeOf = (r, c, d) => {
    if (d === 0) return r > 0 ? 2 * ((r - 1) * cols + c) + 1 : -1;
    if (d === 1) return c < cols - 1 ? 2 * (r * cols + c) : -1;
    if (d === 2) return r < rows - 1 ? 2 * (r * cols + c) + 1 : -1;
    return c > 0 ? 2 * (r * cols + (c - 1)) : -1;
  };
  const DR = [-1, 0, 1, 0], DC = [0, 1, 0, -1];
  const armLen = (r, c, d) => {
    let len = 0, rr = r, cc = c;
    while (true) {
      const x = edgeOf(rr, cc, d);
      if (x < 0 || edges[x] !== E_ON) break;
      len++;
      rr += DR[d];
      cc += DC[d];
    }
    return len;
  };

  const out = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let d1 = -1, d2 = -1, cnt = 0;
      for (let d = 0; d < 4; d++) {
        const x = edgeOf(r, c, d);
        if (x >= 0 && edges[x] === E_ON) {
          if (cnt === 0) d1 = d;
          else if (cnt === 1) d2 = d;
          cnt++;
        }
      }
      if (cnt !== 2) continue;
      const l1 = armLen(r, c, d1);
      const l2 = armLen(r, c, d2);
      if ((d1 ^ 2) === d2) {
        out.push({ r, c, n: l1 + l2, isCorner: false });
      } else if (l1 === l2) {
        out.push({ r, c, n: l1, isCorner: true });
      }
    }
  }
  return out;
}

/** Generate one verified, human-rated pure Geradeweg puzzle. */
export function generateGeradewegPuzzle({
  rows, cols, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1;
  const pruneNodeCap = N <= 64 ? 12000 : 25000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const minClues = N >= 64 ? 5 : 4;
  const minDistinctN = N >= 64 ? 3 : 2;

  const sortCell = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c)) : list);
  const compileG = (geradeweg) => compile({ name, rows, cols, clues: [], geradeweg });

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const loop = randomLoop(rows, cols, rand, {
      targetFill: 0.36 + 0.18 * rand(),
      steps: Math.max(180, fr * fc * 26),
    });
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
    const orderForPrune = (list) => list
      .map((item) => ({ item, key: rand() * 0.45 + pruneBiasOf(item) }))
      .sort((a, b) => a.key - b.key)
      .map((x) => x.item);

    const ordered = orderForPrune(gwInit);
    const p0 = checkFullPoolSolvable(compileG(sortCell(ordered.map(({ r, c, n }) => ({ r, c, n })))), {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, skipPropagateForBeginner: true,
    });
    if (!p0.ok) continue;

    const active = new Uint8Array(ordered.length).fill(1);
    let activeCount = ordered.length;
    const compileCurrent = () => {
      const cur = [];
      for (let i = 0; i < ordered.length; i++) {
        if (active[i]) cur.push({ r: ordered[i].r, c: ordered[i].c, n: ordered[i].n });
      }
      return compileG(sortCell(cur));
    };
    const canDropIdx = () => activeCount > minClues;
    const applyDropIdx = (idx) => {
      active[idx] = 0;
      activeCount--;
      return () => { active[idx] = 1; activeCount++; };
    };
    const buildActiveIdxs = (reOrder) => {
      const rem = [];
      for (let i = 0; i < ordered.length; i++) if (active[i]) rem.push(i);
      if (!reOrder) { rem.reverse(); return rem; }
      return rem
        .map((idx) => ({ idx, key: rand() * 0.45 + pruneBiasOf(ordered[idx]) }))
        .sort((a, b) => b.key - a.key)
        .map((x) => x.idx);
    };

    if (p0.baseTight) {
      pruneRulePass(buildActiveIdxs(false), {
        deadline, canAct: canDropIdx, applyAct: applyDropIdx, compileCurrent, mode: 'propagate',
      });
    }
    pruneRulePass(buildActiveIdxs(true), {
      deadline, canAct: canDropIdx, applyAct: applyDropIdx, compileCurrent, mode: 'rules', fastUpto,
    });

    const { cachedRated } = pruneExactWithRollback({
      buildPass2Actions: () => buildActiveIdxs(true),
      deadline,
      canAct: canDropIdx,
      applyAct: applyDropIdx,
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
    for (let i = 0; i < ordered.length; i++) {
      if (active[i]) {
        if (ordered[i].isCorner) hasCorner = true;
        else hasStraight = true;
        fin.push({ r: ordered[i].r, c: ordered[i].c, n: ordered[i].n });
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
