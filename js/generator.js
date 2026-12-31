// Solution-first single-loop puzzle generator facade (pure JS; Node + browser worker).
//
// Modular implementation lives under js/gen/:
//   * js/gen/core.js        — PRNG, random/symmetric/shaped loop samplers, clue extractors, tightLoop
//   * js/gen/masyu.js       — Masyu, Gray circles, Patterns (masks), Hamilton cycle, Shaped/Swiss cheese
//   * js/gen/slitherlink.js — Slitherlink & Slitherlink hybrids
//   * js/gen/midloop.js     — Mid-loop & Mid-loop hybrids
//   * js/gen/castlewall.js  — Castle Wall & Castle Wall hybrids
//   * js/gen/corral.js      — Corral & Corral hybrids
//   * js/gen/myopia.js      — Myopia & Myopia hybrids
import { TIERS } from './rating.js';
import { makeRng, swissCheeseVoids } from './gen/core.js';
import {
  maskPoints, FULL_STYLES, generateMaskPuzzle, generateFullBoardPuzzle,
  generateShapedPuzzle, generateMasyuPuzzle,
} from './gen/masyu.js';
import { SLITHER_STYLES, generateSlitherPuzzle } from './gen/slitherlink.js';
import { MIDLOOP_STYLES, generateMidloopPuzzle } from './gen/midloop.js';
import { CASTLE_STYLES, generateCastlePuzzle } from './gen/castlewall.js';
import { CORRAL_STYLES, generateCorralPuzzle } from './gen/corral.js';
import { MYOPIA_STYLES, generateMyopiaPuzzle } from './gen/myopia.js';
import { GERADEWEG_STYLES, generateGeradewegPuzzle } from './gen/geradeweg.js';
import { SHINGOKI_STYLES, generateShingokiPuzzle } from './gen/shingoki.js';
import { BALANCE_STYLES, generateBalancePuzzle } from './gen/balance.js';
import { REGION_VISITS_STYLES, generateRegionVisitsPuzzle } from './gen/regionvisits.js';
import { DETOUR_STYLES, generateDetourPuzzle } from './gen/detour.js';
import { BLOCK_SLITHER_STYLES, generateBlockSlitherPuzzle } from './gen/blockslither.js';
import { DOTCHI_STYLES, generateDotchiPuzzle } from './gen/dotchi.js';
import { WATERWALK_STYLES, generateWaterwalkPuzzle } from './gen/waterwalk.js';
import { VSLITHER_STYLES, generateVslitherPuzzle } from './gen/vslither.js';
import { MUKKONN_STYLES, generateMukkonnPuzzle } from './gen/mukkonn.js';
import { MAXILOOP_STYLES, generateMaxiloopPuzzle } from './gen/maxiloop.js';
import { SWITCHBACK_STYLES, generateSwitchbackPuzzle } from './gen/switchback.js';
import { INNIEOUTIE_STYLES, generateInnieOutiePuzzle } from './gen/innieoutie.js';
import { TURNCOAT_STYLES, generateTurncoatPuzzle } from './gen/turncoat.js';
import { CORRIDOR_ELBOW_STYLES, generateCorridorElbowPuzzle } from './gen/corridorelbow.js';
import { VERTEX_HYBRID_STYLES, generateVertexHybridPuzzle } from './gen/vertex_hybrids.js';

export {
  makeRng, quadrantStats, randomLoop, allowedClues, allowedSlither, allowedMidloop,
  tightLoop, swissCheeseVoids, randomShapedLoop,
} from './gen/core.js';
export { maskPoints } from './gen/masyu.js';
export { allowedCorral } from './gen/corral.js';
export { allowedMyopia } from './gen/myopia.js';
export { allowedGeradeweg } from './gen/geradeweg.js';
export { allowedShingoki } from './gen/shingoki.js';
export { allowedBalance } from './gen/balance.js';
export { allowedSwitchback } from './gen/switchback.js';
export { allowedInnieOutie } from './gen/innieoutie.js';
export { allowedTurncoat } from './gen/turncoat.js';
export { allowedCorridorElbow } from './gen/corridorelbow.js';

const STYLE_DISPATCH = [
  { styles: FULL_STYLES, run: generateFullBoardPuzzle },
  { styles: SLITHER_STYLES, run: generateSlitherPuzzle },
  { styles: MIDLOOP_STYLES, run: generateMidloopPuzzle },
  { styles: CASTLE_STYLES, run: generateCastlePuzzle },
  { styles: CORRAL_STYLES, run: generateCorralPuzzle },
  { styles: MYOPIA_STYLES, run: generateMyopiaPuzzle },
  { styles: GERADEWEG_STYLES, run: generateGeradewegPuzzle },
  { styles: SHINGOKI_STYLES, run: generateShingokiPuzzle },
  { styles: BALANCE_STYLES, run: generateBalancePuzzle },
  { styles: REGION_VISITS_STYLES, run: generateRegionVisitsPuzzle },
  { styles: DETOUR_STYLES, run: generateDetourPuzzle },
  { styles: BLOCK_SLITHER_STYLES, run: generateBlockSlitherPuzzle },
  { styles: DOTCHI_STYLES, run: generateDotchiPuzzle },
  { styles: WATERWALK_STYLES, run: generateWaterwalkPuzzle },
  { styles: VSLITHER_STYLES, run: generateVslitherPuzzle },
  { styles: MUKKONN_STYLES, run: generateMukkonnPuzzle },
  { styles: MAXILOOP_STYLES, run: generateMaxiloopPuzzle },
  { styles: SWITCHBACK_STYLES, run: generateSwitchbackPuzzle },
  { styles: INNIEOUTIE_STYLES, run: generateInnieOutiePuzzle },
  { styles: TURNCOAT_STYLES, run: generateTurncoatPuzzle },
  { styles: CORRIDOR_ELBOW_STYLES, run: generateCorridorElbowPuzzle },
  { styles: VERTEX_HYBRID_STYLES, run: generateVertexHybridPuzzle },
];

export const ALL_STYLES = new Set([
  'balanced', 'white', 'black', 'sparse', 'gray-mixed', 'gray-all',
  'shaped', 'swiss-cheese',
  ...STYLE_DISPATCH.flatMap((entry) => [...entry.styles]),
]);

/**
 * Generate one verified, rated single-loop puzzle.
 * Options:
 *   rows, cols           board dimensions (each >= 4)
 *   seed                 PRNG seed (or pass `rng` directly)
 *   style                'balanced' | 'white' | 'black' | 'sparse' | 'gray-mixed' | 'gray-all'
 *                        | 'full-*' | 'shaped' | 'swiss-cheese'
 *                        | 'slither*' | 'midloop*' | 'castle*' | 'corral*' | 'myopia*'
 *   voids                optional explicit array of `{ r, c }` cutout voids
 *   layout               clue filter or geometric pattern mask name (default 'none')
 *   minFill              minimum loop fill fraction (e.g. 1.0 for Full board)
 *   maxTier              'Beginner' | 'Medium' | 'Hard' | 'Expert' (default 'Expert')
 *   targetTier           'Beginner' | 'Medium' | 'Hard' | 'Expert' | 'Expert+' | null
 *   stripMode            'beginner' | 'medium' | 'deep' | null
 *   allowUnsolved        allow Expert+ puzzles beyond the human rater
 *   keepFrac             0..1: optional minimum fraction of initial clues to keep
 *   budgetMs             time budget in ms (default 15000, or Infinity when maxAttempts is set)
 *   maxAttempts          deterministic outer-attempt cap (default Infinity); when set without budgetMs, disables wall-clock cutoff
 *   verifyMaxNodes       node cap for complete uniqueness check (default 500000)
 *   name                 puzzle name
 */
export function generatePuzzle({
  rows,
  cols,
  seed = 1,
  rng = null,
  style = 'balanced',
  layout = 'none',
  voids = null,
  minFill = null,
  maxTier = 'Expert',
  targetTier = null,
  stripMode = null,
  allowUnsolved = false,
  keepFrac = null,
  targetMix = null,
  budgetMs = null,
  maxAttempts = Infinity,
  verifyMaxNodes = 500000,
  name = `loop_${cols}x${rows}_${seed}`,
} = {}) {
  const rand = rng || makeRng(seed);
  const hasMaxAttempts = Number.isFinite(maxAttempts) && maxAttempts > 0;
  const effectiveBudget = budgetMs ?? (hasMaxAttempts ? Infinity : 15000);
  const deadline = Number.isFinite(effectiveBudget) ? Date.now() + effectiveBudget : Infinity;
  if (style === 'swiss-cheese' && (!voids || !voids.length)) {
    voids = swissCheeseVoids(rows, cols, rand);
  }
  const N = rows * cols;
  const fillRatio = minFill ?? (N >= 25 ? 0.55 : 0.48);
  const minLoopCells = Math.max(8, Math.floor(N * fillRatio));
  const reqQuadFill = rows >= 12 && cols >= 12 ? Math.min(0.50, fillRatio * 0.85)
    : rows >= 8 && cols >= 8 ? Math.min(0.35, fillRatio * 0.8)
    : 0;
  const reqQuadClues = (rows >= 12 && cols >= 12 && layout !== 'frame' && style !== 'sparse')
    ? Math.max(2, Math.floor((N / 4) * 0.08))
    : 0;
  const wantUnsolved = targetTier === 'Expert+';
  const maxTierIdx = wantUnsolved ? TIERS.length - 1 : TIERS.indexOf(maxTier);
  const effectiveMaxTier = targetTier && !wantUnsolved ? Math.min(maxTierIdx, TIERS.indexOf(targetTier)) : maxTierIdx;
  const beginnerOnly = stripMode === 'beginner' || (stripMode === null && effectiveMaxTier === 0);
  const mediumOnly = stripMode === 'medium' || (stripMode === null && effectiveMaxTier === 1);

  const ctx = {
    rows, cols, style, layout, voids, rand, deadline, maxAttempts, maxTierIdx, effectiveMaxTier,
    targetTier: wantUnsolved ? null : targetTier,
    wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
    minLoopCells, minFill, keepFrac, targetMix, reqQuadFill, reqQuadClues,
  };

  for (const entry of STYLE_DISPATCH) {
    if (entry.styles.has(style)) return entry.run(ctx);
  }
  if ((voids && voids.length) || style === 'shaped' || style === 'swiss-cheese') {
    return generateShapedPuzzle({ ...ctx, voids: voids || [] });
  }
  const pts = maskPoints(layout, rows, cols);
  if (pts) {
    return generateMaskPuzzle({
      rows, cols, pts, rand, deadline, maxAttempts, maxTierIdx, targetTier: ctx.targetTier,
      wantUnsolved, allowUnsolved, verifyMaxNodes, name, minLoopCells,
    });
  }
  return generateMasyuPuzzle(ctx);
}
