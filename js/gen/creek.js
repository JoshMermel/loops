// Pure Modified Creek puzzle generator.
import { compile } from '../logic.js';
import { computeClosedLoopParity } from '../dual.js';
import { TIERS, rate } from '../rating.js';
import {
  shuffle, randomLoop, pruneRulePass, pruneExactWithRollback,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const CREEK_STYLES = new Set(['creek']);

/** Generate one verified, rated pure Modified Creek puzzle. */
export function generateCreekPuzzle({
  rows, cols, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name, minLoopCells,
}) {
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? 0 : mediumOnly ? 1 : -1;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const pruneNodeCap = (rows * cols >= 64 && deepStrip) ? 4000 : 12000;
  const minCreek = Math.max(4, Math.floor((rows - 2) * (cols - 2) * 0.20));

  const fr = rows - 1, fc = cols - 1;
  const minCells = minLoopCells || Math.max(12, Math.floor(rows * cols * 0.36));
  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const loop = randomLoop(rows, cols, rand, {
      targetFill: 0.36 + 0.18 * rand(),
      steps: Math.max(180, fr * fc * 26),
    });
    if (!loop || loop.loopCells < minCells || loop.emptyBorders > 0) continue;
    const loopEdges = loop.edges;
    const voids = [];
    const baseP = compile({ rows, cols, clues: [], voids });
    const side = computeClosedLoopParity(baseP, loopEdges);
    if (!side) continue;

    // Collect all vertices (4 faces inside -> 0..4, 2 faces on border -> 0..2, 1 face at corner -> 0..1)
    const ckInit = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let out = 0;
        for (const [dr, dc] of [[-1, -1], [-1, 0], [0, 0], [0, -1]]) {
          const rr = r + dr, cc = c + dc;
          if (rr < 0 || rr >= fr || cc < 0 || cc >= fc) continue;
          if (side[rr * fc + cc] === 0) out++;
        }
        ckInit.push({ r, c, n: out });
      }
    }
    if (ckInit.length < minCreek) continue;
    shuffle(ckInit, rand);

    const active = new Uint8Array(ckInit.length).fill(1);
    const compileCurrent = () => {
      const ck = [];
      for (let i = 0; i < ckInit.length; i++) if (active[i]) ck.push(ckInit[i]);
      return compile({ rows, cols, clues: [], voids, creek: ck, name });
    };
    const buildActiveIdxs = () => {
      const idxs = [];
      for (let i = 0; i < ckInit.length; i++) if (active[i]) idxs.push(i);
      return idxs;
    };
    const canDropIdx = (idx) => {
      if (!active[idx]) return false;
      let cnt = 0;
      for (let i = 0; i < ckInit.length; i++) if (active[i]) cnt++;
      return cnt - 1 >= minCreek;
    };
    const applyDropIdx = (idx) => { active[idx] = 0; return () => { active[idx] = 1; }; };

    // Pass 1: sound human-rule pruning
    pruneRulePass(buildActiveIdxs(), {
      deadline, canAct: canDropIdx, applyAct: applyDropIdx, compileCurrent, mode: 'rules', fastUpto,
    });

    // Pass 2: exact-search pruning + binary search back to effectiveMaxTier
    const { cachedRated } = pruneExactWithRollback({
      buildPass2Actions: buildActiveIdxs,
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
    const ckFinal = [];
    for (let i = 0; i < ckInit.length; i++) if (active[i]) ckFinal.push(ckInit[i]);
    if (ckFinal.length < minCreek) continue;

    const P = compile({ rows, cols, clues: [], voids, creek: ckFinal, name });
    const finalRated = cachedRated || rate(P);
    if (!rateMatchesTarget(finalRated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, finalRated);
  }
  return null;
}
