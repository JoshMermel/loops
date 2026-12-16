// Tapa-Like Loop puzzle generator (solution-first + CEGIS + dynamic pruning).
import { compile, solve, E_ON, LOOP } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import { cyclicRuns, cyclicRunKey } from '../variants/tapaloop.js';
import {
  BEGINNER_UPTO, MEDIUM_UPTO,
  randomLoop, rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const TAPALOOP_STYLES = new Set(['tapaloop']);

const DR8 = [-1, -1, -1, 0, 1, 1, 1, 0];
const DC8 = [-1, 0, 1, 1, 1, 0, -1, -1];

function visitedFromEdges(rows, cols, edges) {
  const N = rows * cols;
  const vis = new Uint8Array(N);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if ((c + 1 < cols && edges[2 * i] === E_ON)
        || (c > 0 && edges[2 * (i - 1)] === E_ON)
        || (r + 1 < rows && edges[2 * i + 1] === E_ON)
        || (r > 0 && edges[2 * (i - cols) + 1] === E_ON)) {
        vis[i] = 1;
      }
    }
  }
  return vis;
}

function ringMaskOf(rows, cols, vis, r, c) {
  let mask = 0;
  for (let b = 0; b < 8; b++) {
    const nr = r + DR8[b], nc = c + DC8[b];
    if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && vis[nr * cols + nc]) mask |= (1 << b);
  }
  return mask;
}

/** Generate one verified, human-rated pure Tapa-Like Loop puzzle. */
export function generateTapaLoopPuzzle({
  rows, cols, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const N = rows * cols;
  const pruneNodeCap = N <= 64 ? 12000 : 25000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const targetFill = deepStrip ? (0.56 + rand() * 0.14) : (0.54 + rand() * 0.16);
  const maxClueFrac = N <= 42 ? 0.34 : 0.28;
  const maxClues = Math.max(4, Math.floor(N * maxClueFrac));

  const compileTl = (list) => compile({ name, rows, cols, clues: [], tapaloop: list });

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const lp = randomLoop(rows, cols, rand, { targetFill });
    if (!lp || lp.emptyBorders > 0 || lp.minQuadFill < 0.25) continue;
    const vis = visitedFromEdges(rows, cols, lp.edges);

    const offCells = [];
    let multiAvail = 0;
    for (let u = 0; u < N; u++) {
      if (vis[u]) continue;
      const r = (u / cols) | 0, c = u % cols;
      const mask = ringMaskOf(rows, cols, vis, r, c);
      const nums = cyclicRuns(mask);
      const key = nums.join('-');
      if (nums.length >= 2) multiAvail++;
      offCells.push({ u, r, c, nums, key, isZero: nums[0] === 0, isMulti: nums.length >= 2 });
    }
    if (offCells.length < 6 || multiAvail < 2) continue;
    for (let i = offCells.length - 1; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      const tmp = offCells[i]; offCells[i] = offCells[j]; offCells[j] = tmp;
    }

    // Seed ~16% of board prioritizing multi-number clues first, then spaced single-number clues
    const chosen = new Set();
    const clues = [];
    const addClue = (cand) => {
      if (chosen.has(cand.u)) return;
      chosen.add(cand.u);
      clues.push({ r: cand.r, c: cand.c, nums: cand.nums, u: cand.u, isMulti: cand.isMulti, isZero: cand.isZero });
    };
    const seedTarget = Math.min(offCells.length, Math.max(4, Math.round(N * 0.16)));
    for (let pass = 0; pass < 3 && clues.length < seedTarget; pass++) {
      for (let i = 0; i < offCells.length && clues.length < seedTarget; i++) {
        const cand = offCells[i];
        if (chosen.has(cand.u)) continue;
        if (pass === 0 && !cand.isMulti) continue;
        if (pass === 1 && cand.isZero) continue;
        if (pass < 2) {
          let tooClose = false;
          for (let j = 0; j < clues.length; j++) {
            if (Math.abs(clues[j].r - cand.r) + Math.abs(clues[j].c - cand.c) < 2) { tooClose = true; break; }
          }
          if (tooClose) continue;
        }
        addClue(cand);
      }
    }

    // CEGIS loop: add distinguishing clues until unique (preferring pattern-mismatch multi-number clues)
    let unique = false;
    for (let iter = 0; iter < 30 && clues.length <= maxClues + 8 && Date.now() < deadline; iter++) {
      const P = compileTl(clues.map(({ r, c, nums }) => ({ r, c, nums })));
      const res = solve(P, { limit: 2, maxNodes: pruneNodeCap });
      if (res.exceeded || res.count === 0) break;
      if (res.count === 1) { unique = true; break; }
      let alt = res.solutions[0];
      let same = true;
      for (let x = 0; x < P.numEdges; x++) {
        if ((alt.e[x] === E_ON) !== (lp.edges[x] === E_ON)) { same = false; break; }
      }
      if (same) alt = res.solutions[1];

      const multiDiff = [], singleDiff = [], visitedInAlt = [];
      for (let i = 0; i < offCells.length; i++) {
        const cand = offCells[i];
        if (chosen.has(cand.u)) continue;
        if (alt.cell[cand.u] === LOOP) {
          visitedInAlt.push(cand);
        } else {
          let altMask = 0;
          for (let b = 0; b < 8; b++) {
            const nr = cand.r + DR8[b], nc = cand.c + DC8[b];
            if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && alt.cell[nr * cols + nc] === LOOP) altMask |= (1 << b);
          }
          if (cyclicRunKey(altMask) !== cand.key) {
            if (cand.isMulti) multiDiff.push(cand);
            else singleDiff.push(cand);
          }
        }
      }
      const pool = multiDiff.length ? multiDiff : singleDiff.length ? singleDiff : visitedInAlt;
      if (!pool.length) break;
      addClue(pool[(rand() * pool.length) | 0]);
    }
    if (!unique) continue;

    // Prune redundant clues, preferring to try dropping single-number / 0 clues BEFORE multi-number clues
    const singles = [], multis = [];
    for (let i = 0; i < clues.length; i++) {
      if (clues[i].isMulti) multis.push(i);
      else singles.push(i);
    }
    const shuffle = (arr) => {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = (rand() * (i + 1)) | 0;
        const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
      }
    };
    shuffle(singles);
    shuffle(multis);
    const order = singles.concat(multis);

    const active = new Uint8Array(clues.length).fill(1);
    let activeCount = clues.length;
    const minKeep = Math.max(4, Math.floor(N * 0.11));
    const checkUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : (deepStrip ? null : FIRST_LOOKAHEAD);

    for (let oi = 0; oi < order.length && Date.now() < deadline; oi++) {
      if (activeCount <= minKeep) break;
      const idx = order[oi];
      active[idx] = 0;
      const sub = [];
      for (let k = 0; k < clues.length; k++) if (active[k]) sub.push({ r: clues[k].r, c: clues[k].c, nums: clues[k].nums });
      const P = compileTl(sub);
      const res = solve(P, { limit: 2, maxNodes: pruneNodeCap });
      if (res.exceeded || res.count !== 1) {
        active[idx] = 1;
        continue;
      }
      if (checkUpto) {
        const rr = rate(P);
        if (!isWithin(rr)) {
          active[idx] = 1;
          continue;
        }
      }
      activeCount--;
    }

    const finalClues = [];
    let finalMulti = 0, finalZero = 0;
    for (let k = 0; k < clues.length; k++) {
      if (!active[k]) continue;
      finalClues.push({ r: clues[k].r, c: clues[k].c, nums: clues[k].nums });
      if (clues[k].isMulti) finalMulti++;
      if (clues[k].isZero) finalZero++;
    }
    if (finalClues.length > maxClues) continue;
    if (offCells.length - finalClues.length < Math.max(2, Math.floor(N * 0.06))) continue;
    if (finalMulti < Math.max(2, Math.floor(finalClues.length * 0.25))) continue;
    if (finalZero > Math.ceil(finalClues.length * 0.20)) continue;

    finalClues.sort((a, b) => (a.r - b.r) || (a.c - b.c));
    const P = compileTl(finalClues);
    const verified = verifyUniqueSolution(P, verifyMaxNodes);
    if (!verified) continue;
    const rated = rate(P);
    if (!rateMatchesTarget(rated, { targetTier, wantUnsolved, allowUnsolved, maxTierIdx })) continue;
    attachPuzzleMeta(P, verified, rated);
    return P;
  }
  return null;
}
