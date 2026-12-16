// Linesweeper puzzle generator (solution-first + CEGIS + dynamic pruning).
import { compile, solve, E_ON, LOOP } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  BEGINNER_UPTO, MEDIUM_UPTO,
  randomLoop, rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const LINESWEEPER_STYLES = new Set(['linesweeper']);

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

function countNbrs(rows, cols, vis, r, c) {
  let cnt = 0;
  for (let k = 0; k < 8; k++) {
    const nr = r + DR8[k], nc = c + DC8[k];
    if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && vis[nr * cols + nc]) cnt++;
  }
  return cnt;
}

/** Generate one verified, human-rated pure Linesweeper puzzle. */
export function generateLinesweeperPuzzle({
  rows, cols, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const N = rows * cols;
  const pruneNodeCap = N <= 64 ? 12000 : 25000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const targetFill = deepStrip ? (0.58 + rand() * 0.14) : (0.55 + rand() * 0.16);
  const maxClueFrac = N <= 42 ? 0.34 : 0.30;
  const maxClues = Math.max(4, Math.floor(N * maxClueFrac));

  const compileLs = (list) => compile({ name, rows, cols, clues: [], linesweeper: list });

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const lp = randomLoop(rows, cols, rand, { targetFill });
    if (!lp || lp.emptyBorders > 0 || lp.minQuadFill < 0.25) continue;
    const vis = visitedFromEdges(rows, cols, lp.edges);

    const offCells = [];
    for (let u = 0; u < N; u++) {
      if (vis[u]) continue;
      const r = (u / cols) | 0, c = u % cols;
      const n = countNbrs(rows, cols, vis, r, c);
      offCells.push({ u, r, c, n });
    }
    if (offCells.length < 6) continue;
    // Shuffle candidates
    for (let i = offCells.length - 1; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      const tmp = offCells[i]; offCells[i] = offCells[j]; offCells[j] = tmp;
    }

    // Seed ~18% of board with well-spread off-loop clues (prefer non-zero clues so boards feel lively)
    const chosen = new Set();
    const clues = [];
    const addClue = (cand) => {
      if (chosen.has(cand.u)) return;
      chosen.add(cand.u);
      clues.push({ r: cand.r, c: cand.c, n: cand.n, u: cand.u });
    };
    const seedTarget = Math.min(offCells.length, Math.max(4, Math.round(N * 0.18)));
    for (let pass = 0; pass < 2 && clues.length < seedTarget; pass++) {
      for (let i = 0; i < offCells.length && clues.length < seedTarget; i++) {
        const cand = offCells[i];
        if (chosen.has(cand.u)) continue;
        if (pass === 0 && cand.n === 0) continue;
        if (pass === 0) {
          // Prefer spacing out initial seed clues (Manhattan distance >= 2)
          let tooClose = false;
          for (let j = 0; j < clues.length; j++) {
            if (Math.abs(clues[j].r - cand.r) + Math.abs(clues[j].c - cand.c) < 2) { tooClose = true; break; }
          }
          if (tooClose) continue;
        }
        addClue(cand);
      }
    }

    // CEGIS loop: add distinguishing clues until unique (preferring count-mismatch over direct void-blocking)
    let unique = false;
    for (let iter = 0; iter < 30 && clues.length <= maxClues + 8 && Date.now() < deadline; iter++) {
      const P = compileLs(clues.map(({ r, c, n }) => ({ r, c, n })));
      const res = solve(P, { limit: 2, maxNodes: pruneNodeCap });
      if (res.exceeded) break;
      if (res.count === 0) break;
      if (res.count === 1) { unique = true; break; }
      // Pick the solution that differs from our target loop
      let alt = res.solutions[0];
      let same = true;
      for (let x = 0; x < P.numEdges; x++) {
        if ((alt.e[x] === E_ON) !== (lp.edges[x] === E_ON)) { same = false; break; }
      }
      if (same) alt = res.solutions[1];

      const countDiff = [];
      const visitedInAlt = [];
      for (let i = 0; i < offCells.length; i++) {
        const cand = offCells[i];
        if (chosen.has(cand.u)) continue;
        if (alt.cell[cand.u] === LOOP) {
          visitedInAlt.push(cand);
        } else {
          // Check if alt has a different 8-neighbor count around cand
          let altCnt = 0;
          for (let k = 0; k < 8; k++) {
            const nr = cand.r + DR8[k], nc = cand.c + DC8[k];
            if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && alt.cell[nr * cols + nc] === LOOP) altCnt++;
          }
          if (altCnt !== cand.n) countDiff.push(cand);
        }
      }
      const pool = countDiff.length ? countDiff : visitedInAlt;
      if (!pool.length) break;
      addClue(pool[(rand() * pool.length) | 0]);
    }
    if (!unique) continue;

    // Shuffle removal order and prune redundant clues
    const order = clues.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      const tmp = order[i]; order[i] = order[j]; order[j] = tmp;
    }
    const active = new Uint8Array(clues.length).fill(1);
    let activeCount = clues.length;
    const minKeep = Math.max(4, Math.floor(N * 0.12));
    const checkUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : (deepStrip ? null : FIRST_LOOKAHEAD);

    for (let oi = 0; oi < order.length && Date.now() < deadline; oi++) {
      if (activeCount <= minKeep) break;
      const idx = order[oi];
      active[idx] = 0;
      const sub = [];
      for (let k = 0; k < clues.length; k++) if (active[k]) sub.push({ r: clues[k].r, c: clues[k].c, n: clues[k].n });
      const P = compileLs(sub);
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
    for (let k = 0; k < clues.length; k++) {
      if (active[k]) finalClues.push({ r: clues[k].r, c: clues[k].c, n: clues[k].n });
    }
    if (finalClues.length > maxClues) continue;
    // Leave at least a few open unvisited dots so it plays like true Linesweeper (not Simple Loop)
    if (offCells.length - finalClues.length < Math.max(2, Math.floor(N * 0.06))) continue;
    // Avoid overly repetitive all-0 or single-number boards
    const zeroCount = finalClues.filter((c) => c.n === 0).length;
    if (zeroCount > Math.ceil(finalClues.length * 0.25)) continue;

    finalClues.sort((a, b) => (a.r - b.r) || (a.c - b.c));
    const P = compileLs(finalClues);
    const verified = verifyUniqueSolution(P, verifyMaxNodes);
    if (!verified) continue;
    const rated = rate(P);
    if (!rateMatchesTarget(rated, { targetTier, wantUnsolved, allowUnsolved, maxTierIdx })) continue;
    attachPuzzleMeta(P, verified, rated);
    return P;
  }
  return null;
}
