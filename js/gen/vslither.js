// Vertex Slitherlink puzzle generator (pure Node-side / worker solution-first generator).
import { compile, E_ON } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  randomLoop,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const VSLITHER_STYLES = new Set(['vslither']);

/** Compute exact visited-corner counts (0..4) for every dual square from a closed loop's `edges`. */
export function allVslitherClues(rows, cols, edges) {
  const N = rows * cols;
  const vis = new Uint8Array(N);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (c + 1 < cols && edges[2 * i] === E_ON) { vis[i] = 1; vis[i + 1] = 1; }
      if (r + 1 < rows && edges[2 * i + 1] === E_ON) { vis[i] = 1; vis[i + cols] = 1; }
    }
  }
  const fr = rows - 1, fc = cols - 1;
  const out = [];
  for (let r = 0; r < fr; r++) {
    for (let c = 0; c < fc; c++) {
      const a = r * cols + c;
      const n = vis[a] + vis[a + 1] + vis[a + cols] + vis[a + cols + 1];
      out.push({ r, c, n });
    }
  }
  return out;
}

/** Generate one verified, human-rated pure Vertex Slitherlink puzzle. */
export function generateVslitherPuzzle({
  rows, cols, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1, F = fr * fc;
  if (fr < 3 || fc < 3) return null;
  const pruneNodeCap = N <= 64 ? 14000 : 26000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const minClues = F >= 49 ? 10 : 6;
  const minDistinctN = F >= 49 ? 3 : 2;
  const minLoopCells = Math.max(12, Math.floor(N * 0.40));
  const reqQuadFill = (rows >= 8 && cols >= 8) ? 0.25 : 0;

  const sortFace = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * fc + a.c) - (b.r * fc + b.c)) : list);
  const compileV = (vslither) => compile({ name, rows, cols, clues: [], vslither });

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const loop = randomLoop(rows, cols, rand, {
      targetFill: 0.42 + 0.22 * rand(),
      steps: Math.max(180, F * 26),
    });
    if (!loop || loop.loopCells < minLoopCells || loop.emptyBorders > 0) continue;
    if (reqQuadFill > 0 && loop.minQuadFill < reqQuadFill) continue;

    const allClues = allVslitherClues(rows, cols, loop.edges);
    if (allClues.length < minClues) continue;

    // Gentle pruning bias: for Medium+ prefer stripping redundant 0s and 4s first so rich 1/2/3 interactions survive
    const pruneBiasOf = (item) => {
      if (beginnerOnly) return item.n === 2 ? 0.12 : 0;
      return (item.n === 0 || item.n === 4) ? 0.35 : (item.n === 1 || item.n === 3) ? -0.15 : 0;
    };
    const ordered = allClues
      .map((item) => ({ item, key: rand() * 0.65 + pruneBiasOf(item) }))
      .sort((a, b) => a.key - b.key)
      .map((x) => x.item);

    const buildList = (activeArr) => {
      const cur = [];
      for (let i = 0; i < ordered.length; i++) if (activeArr[i]) cur.push(ordered[i]);
      return sortFace(cur);
    };

    const allOn = new Uint8Array(ordered.length).fill(1);
    const p0 = checkFullPoolSolvable(compileV(buildList(allOn)), {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, skipPropagateForBeginner: true,
    });
    if (!p0.ok) continue;

    const active = allOn;
    let activeCount = ordered.length;
    const compileCurrent = () => compileV(buildList(active));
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
        .map((idx) => ({ idx, key: rand() * 0.65 + pruneBiasOf(ordered[idx]) }))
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
    const fin = buildList(active);
    if (fin.length < minClues) continue;
    if (new Set(fin.map((g) => g.n)).size < minDistinctN) continue;

    const P = compileCurrent();
    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}
