// Entry-Exit (k=1) & Double Back (k=2) puzzle generators (pure Node-side solution-first generators).
import { compile, solve, E_ON } from '../logic.js';
import { rate, solvedByRules, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import { canonicalizeRegions } from '../variants/_regions.js';
import {
  shuffle,
  BEGINNER_UPTO, MEDIUM_UPTO,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';
import {
  extractCycleOrder, randomEntryExitPartition, randomOrganicRegions, buildRegionVisitsClues,
} from './regions.js';

export const REGION_VISITS_STYLES = new Set(['entry-exit', 'double-back']);

/** Build a canonical `regions` array from an ordered ring of contiguous cycle arcs. */
function regionsFromArcs(N, arcs) {
  const reg = new Int16Array(N);
  for (let a = 0; a < arcs.length; a++) {
    const arc = arcs[a];
    for (let j = 0; j < arc.length; j++) reg[arc[j]] = a;
  }
  return canonicalizeRegions(Array.from(reg));
}

/** Generate one verified, human-rated Entry-Exit (`k = 1`) puzzle via split-to-unique + merge-to-harden. */
function generateEntryExit({
  rows, cols, rand, deadline, maxAttempts, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const N = rows * cols;
  const pruneNodeCap = N <= 48 ? 10000 : N <= 64 ? 15000 : 25000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const emptyFull = compile({ name: 'ef_ee', rows, cols, clues: [], fullBoard: true });

  const minRegions = Math.max(4, Math.floor(N / 9));
  const maxRoomSize = N >= 64 ? 10 : 8;

  const compileArcs = (arcs) => {
    const regions = regionsFromArcs(N, arcs);
    const regionVisits = buildRegionVisitsClues(rows, cols, regions, 1);
    return compile({ name, rows, cols, clues: [], fullBoard: true, regions, regionVisits });
  };

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const sample = solve(emptyFull, { limit: 1, maxNodes: 4000, rng: rand });
    if (sample.count === 0) continue;
    const solEdges = sample.solutions[0].e;
    const cycle = extractCycleOrder(emptyFull, solEdges);
    if (cycle.length !== N) continue;

    // Start with a moderately fine partition along the cycle
    const avgSz = beginnerOnly ? (2.6 + rand() * 0.9) : (2.8 + rand() * 1.4);
    const init = randomEntryExitPartition(rows, cols, cycle, rand, {
      numRegions: Math.max(4, Math.round(N / avgSz)),
      minSize: 2,
      maxSize: 6,
    });
    if (!init) continue;
    let arcs = init.arcs;

    // Split-to-unique: if multiple solutions exist, split an arc where the alternate solution differs
    let P = compileArcs(arcs);
    let unique = false;
    for (let sp = 0; sp < 8 && Date.now() < deadline; sp++) {
      const check = solve(P, { limit: 2, maxNodes: pruneNodeCap });
      if (check.exceeded || check.count === 0) break;
      if (check.count === 1) { unique = true; break; }
      const alt = check.solutions[0].e === solEdges ? check.solutions[1].e : check.solutions[0].e;
      // Find a splittable arc (length >= 4) containing a disagreement between solEdges and alt
      const candidates = [];
      for (let ai = 0; ai < arcs.length; ai++) {
        const arc = arcs[ai];
        if (arc.length < 4) continue;
        // Prefer splitting at an internal cycle step that alt broke (not ON in alt)
        let splitAt = -1;
        for (let j = 2; j <= arc.length - 2; j++) {
          const u = arc[j - 1], v = arc[j];
          // Look up grid edge between u and v
          let x = -1;
          for (let d = 0; d < 4; d++) if (emptyFull.nb[u * 4 + d] === v) { x = emptyFull.ed[u * 4 + d]; break; }
          if (x >= 0 && alt[x] !== E_ON) { splitAt = j; break; }
        }
        if (splitAt >= 0) candidates.push({ ai, splitAt, pref: 0 });
        else candidates.push({ ai, splitAt: (arc.length >> 1), pref: 1 });
      }
      if (!candidates.length) break;
      candidates.sort((a, b) => a.pref - b.pref || (rand() - 0.5));
      const pick = candidates[0];
      const arc = arcs[pick.ai];
      const left = arc.slice(0, pick.splitAt);
      const right = arc.slice(pick.splitAt);
      arcs = [...arcs.slice(0, pick.ai), left, right, ...arcs.slice(pick.ai + 1)];
      P = compileArcs(arcs);
    }
    if (!unique) continue;

    // If beginner/medium requested and initial is already too hard, skip early
    if (beginnerOnly && !solvedByRules(P, fastUpto)) continue;

    // Merge-to-harden: remove redundant walls between consecutive cycle arcs
    // Pass 1: fast rule-preserving merges
    let changed = true;
    while (changed && arcs.length > minRegions && Date.now() < deadline) {
      changed = false;
      const idxs = shuffle(Array.from({ length: arcs.length }, (_, i) => i), rand);
      for (const i of idxs) {
        if (arcs.length <= minRegions) break;
        const j = (i + 1) % arcs.length;
        if (arcs[i].length + arcs[j].length > maxRoomSize) continue;
        const mergedArc = arcs[i].concat(arcs[j]);
        const nextArcs = j === 0
          ? [mergedArc, ...arcs.slice(1, i)]
          : [...arcs.slice(0, i), mergedArc, ...arcs.slice(j + 1)];
        const candP = compileArcs(nextArcs);
        if (solvedByRules(candP, fastUpto)) {
          arcs = nextArcs;
          P = candP;
          changed = true;
          break;
        }
      }
    }

    // Pass 2: exact uniqueness merges (for Medium/Hard/Expert) with tier rollback
    let cachedRated = null;
    if (!beginnerOnly && arcs.length > minRegions) {
      const maxMerges = deepStrip ? arcs.length : Math.max(1, Math.min(4, Math.floor(arcs.length * 0.35)));
      let mergesDone = 0;
      const tried = new Set();
      while (mergesDone < maxMerges && arcs.length > minRegions && Date.now() < deadline) {
        let didOne = false;
        const idxs = shuffle(Array.from({ length: arcs.length }, (_, i) => i), rand);
        for (const i of idxs) {
          const j = (i + 1) % arcs.length;
          if (arcs[i].length + arcs[j].length > maxRoomSize) continue;
          const key = `${arcs[i][0]}:${arcs[j][0]}`;
          if (tried.has(key)) continue;
          tried.add(key);
          const mergedArc = arcs[i].concat(arcs[j]);
          const nextArcs = j === 0
            ? [mergedArc, ...arcs.slice(1, i)]
            : [...arcs.slice(0, i), mergedArc, ...arcs.slice(j + 1)];
          const candP = compileArcs(nextArcs);
          const check = solve(candP, { limit: 2, maxNodes: pruneNodeCap });
          if (check.exceeded || check.count !== 1) continue;
          if (mediumOnly && !solvedByRules(candP, MEDIUM_UPTO)) continue;
          const r = rate(candP);
          if (!isWithin(r)) continue;
          arcs = nextArcs;
          P = candP;
          cachedRated = r;
          mergesDone++;
          didOne = true;
          break;
        }
        if (!didOne) break;
      }
    }

    if (Date.now() >= deadline) break;
    // Aesthetic check: at least 4 rooms and not all 2-cell rooms
    if (arcs.length < minRegions) continue;
    const maxLen = Math.max(...arcs.map((a) => a.length));
    if (maxLen < 3) continue;

    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}

/** Check whether region `rid` in `reg` has >= 2 cells and stays orthogonally connected. */
function isRegionConnectedGe2(rows, cols, reg, rid) {
  let start = -1, count = 0;
  for (let i = 0; i < reg.length; i++) {
    if (reg[i] === rid) { if (start < 0) start = i; count++; }
  }
  if (count < 2) return false;
  const vis = new Uint8Array(reg.length);
  const q = [start];
  vis[start] = 1;
  let seen = 1;
  for (let qi = 0; qi < q.length; qi++) {
    const u = q[qi], r = (u / cols) | 0, c = u % cols;
    if (r > 0 && !vis[u - cols] && reg[u - cols] === rid) { vis[u - cols] = 1; seen++; q.push(u - cols); }
    if (r + 1 < rows && !vis[u + cols] && reg[u + cols] === rid) { vis[u + cols] = 1; seen++; q.push(u + cols); }
    if (c > 0 && !vis[u - 1] && reg[u - 1] === rid) { vis[u - 1] = 1; seen++; q.push(u - 1); }
    if (c + 1 < cols && !vis[u + 1] && reg[u + 1] === rid) { vis[u + 1] = 1; seen++; q.push(u + 1); }
  }
  return seen === count;
}

/** Count loop border crossings of region `rid` under full-board solution `e`. */
function countBorderCrossings(P, e, reg, rid) {
  let cross = 0;
  for (let x = 0; x < P.numEdges; x++) {
    if (e[x] !== E_ON) continue;
    const a = P.edgeA[x], b = P.edgeB[x];
    if (a >= 0 && (reg[a] === rid) !== (reg[b] === rid)) cross++;
  }
  return cross;
}

/**
 * Generate one verified, human-rated Double Back (`k = 2`) puzzle via organic polyomino partitions
 * plus solution-preserving boundary-cell hill-climbing (keeps `sol1` valid while killing `sol2`).
 */
function generateDoubleBack({
  rows, cols, rand, deadline, maxAttempts, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, verifyMaxNodes, name,
}) {
  const N = rows * cols;
  const pruneNodeCap = N <= 48 ? 8000 : N <= 64 ? 10000 : 18000;
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const emptyFull = compile({ name: 'ef_db', rows, cols, clues: [], fullBoard: true });

  const compileDB = (regions) => compile({
    name, rows, cols, clues: [], fullBoard: true,
    regions,
    regionVisits: buildRegionVisitsClues(rows, cols, regions, 2),
  });

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    // Higher room density yields more Beginner/Medium puzzles; lower density yields Hard/Expert
    const avgSz = beginnerOnly ? (2.5 + rand() * 0.9)
      : mediumOnly ? (2.8 + rand() * 1.1)
      : (targetTier === 'Hard') ? (3.2 + rand() * 1.4)
      : (targetTier === 'Expert') ? (3.5 + rand() * 2.0)
      : (2.7 + rand() * 2.2);
    const numRegions = Math.max(4, Math.min(Math.floor(N / 2.2), Math.round(N / avgSz)));
    let regions = randomOrganicRegions(rows, cols, rand, { numRegions, minSize: 2 });
    if (!regions) continue;

    let P = compileDB(regions);
    if (P.regionVisitsImpossible) continue;

    let check = solve(P, { limit: 2, maxNodes: 6000 });
    if (check.exceeded || check.count === 0) continue;

    // Hill-climb to uniqueness: flip a boundary cell (u: r1 -> r2) that preserves sol1 (4 crossings on both) and kills sol2
    let sol1 = check.solutions[0].e;
    for (let step = 0; step < 24 && check.count > 1 && Date.now() < deadline; step++) {
      const sol2 = check.solutions[1].e;
      const moves = [];
      for (let u = 0; u < N; u++) {
        const r1 = regions[u];
        const ur = (u / cols) | 0, uc = u % cols;
        const nbRegs = [];
        if (ur > 0 && regions[u - cols] !== r1) nbRegs.push(regions[u - cols]);
        if (ur + 1 < rows && regions[u + cols] !== r1 && !nbRegs.includes(regions[u + cols])) nbRegs.push(regions[u + cols]);
        if (uc > 0 && regions[u - 1] !== r1 && !nbRegs.includes(regions[u - 1])) nbRegs.push(regions[u - 1]);
        if (uc + 1 < cols && regions[u + 1] !== r1 && !nbRegs.includes(regions[u + 1])) nbRegs.push(regions[u + 1]);
        for (let ni = 0; ni < nbRegs.length; ni++) {
          const r2 = nbRegs[ni];
          regions[u] = r2;
          if (countBorderCrossings(emptyFull, sol1, regions, r1) === 4
            && countBorderCrossings(emptyFull, sol1, regions, r2) === 4
            && isRegionConnectedGe2(rows, cols, regions, r1)) {
            if (countBorderCrossings(emptyFull, sol2, regions, r1) !== 4
              || countBorderCrossings(emptyFull, sol2, regions, r2) !== 4) {
              moves.push([u, r2]);
            }
          }
          regions[u] = r1;
        }
      }
      if (!moves.length) break;
      const [u, r2] = moves[(rand() * moves.length) | 0];
      regions[u] = r2;
      regions = canonicalizeRegions(regions);
      P = compileDB(regions);
      if (P.regionVisitsImpossible) break;
      check = solve(P, { limit: 2, maxNodes: pruneNodeCap });
      if (check.exceeded || check.count === 0) break;
      sol1 = check.solutions[0].e;
    }

    if (check.exceeded || check.count !== 1) continue;

    // Fast tier filter before full rate()
    if (beginnerOnly && !solvedByRules(P, fastUpto)) continue;
    if (mediumOnly && !solvedByRules(P, MEDIUM_UPTO)) continue;

    const rated = rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}

/** Dispatcher for Entry-Exit & Double Back styles. */
export function generateRegionVisitsPuzzle(opts) {
  if (((opts.rows * opts.cols) & 1) !== 0) return null;
  if (opts.style === 'double-back') return generateDoubleBack(opts);
  return generateEntryExit(opts);
}
