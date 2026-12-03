// Masyu, Gray circles, Patterns (masks), Hamilton cycle (full-board), and Shaped/Swiss-cheese generators.
import {
  compile, propagate, initialState, solve, encodeSolution, E_ON, E_UNKNOWN,
} from '../logic.js';
import { RULES, rate, solvedByRules, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  shuffle, quadrantStats, allowedClues, clueOrbitKeys, tightLoop,
  BEGINNER_UPTO, MEDIUM_UPTO, symEdgeMapFor, isImpossibleSymFull, sampleSymmetricFullLoop,
  swissCheeseVoids, randomShapedLoop,
  solvedByPropagate, binarySearchMaxWithin, rateMatchesTarget,
  verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const FULL_STYLES = new Set(['full-masyu', 'full-gray', 'full-lines', 'full-walls', 'full-mixed', 'full-swiss', 'full-uchisoto']);

/**
 * Return the fixed dot coordinates [[r, c], ...] for a named geometric pattern mask, or null if not a mask layout.
 * All masks keep dots strictly inside the interior (1..rows-2, 1..cols-2) so loops route cleanly around them.
 */
export function maskPoints(layout, rows, cols) {
  const collect = (pred) => {
    const pts = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (pred(r, c)) pts.push([r, c]);
    return pts;
  };
  switch (layout) {
    case 'lattice':
      return collect((r, c) => r >= 1 && r <= rows - 2 && c >= 1 && c <= cols - 2 && (r & 1) === 1 && (c & 1) === 1);
    case 'blocks2x2': // 9x9: four inset 2x2 squares + center diamond
      return collect((r, c) => (
        r >= 1 && r <= rows - 2 && c >= 1 && c <= cols - 2
        && (((r === 1 || r === 2 || r === rows - 3 || r === rows - 2) && (c === 1 || c === 2 || c === cols - 3 || c === cols - 2))
          || (Math.abs(r - ((rows - 1) / 2)) + Math.abs(c - ((cols - 1) / 2)) === 1))
      ));
    case 'quilt2x2': // 10x10: five spaced 2x2 squares (4 corners + center) + 4 side accents
      if (rows !== 10 || cols !== 10) return [];
      return [
        [1, 1], [1, 2], [2, 1], [2, 2],
        [1, 7], [1, 8], [2, 7], [2, 8],
        [7, 1], [7, 2], [8, 1], [8, 2],
        [7, 7], [7, 8], [8, 7], [8, 8],
        [4, 4], [4, 5], [5, 4], [5, 5],
        [1, 4], [4, 8], [8, 5], [5, 1],
      ];
    case 'honeycomb': // 10x10: 3 symmetric staggered columns (1-2, 4-5, 7-8)
      return collect((r, c) => (
        r >= 1 && r <= rows - 2 && c >= 1 && c <= cols - 2
        && (((r & 1) === 1 && c % 3 === 1) || ((r & 1) === 0 && c % 3 === 2))
      ));
    case 'circle-ring': // 10x10: outer circular ring + central 2x2 bullseye
      if (rows !== 10 || cols !== 10) return [];
      return [
        [1, 3], [1, 4], [1, 5], [1, 6],
        [2, 2], [2, 7],
        [3, 1], [3, 8], [4, 1], [4, 8], [5, 1], [5, 8], [6, 1], [6, 8],
        [7, 2], [7, 7],
        [8, 3], [8, 4], [8, 5], [8, 6],
        [4, 4], [4, 5], [5, 4], [5, 5],
      ];
    case 'pillars': // 9x9: three bold solid vertical columns
      if (rows !== 9 || cols !== 9) return [];
      return collect((r, c) => r >= 1 && r <= rows - 2 && (c === 1 || c === 4 || c === 7));
    case 'hourglass': // 10x10: top & bottom solid bars + X diagonals
      if (rows !== 10 || cols !== 10) return [];
      return collect((r, c) => (
        r >= 1 && r <= rows - 2 && c >= 1 && c <= cols - 2
        && (r === 1 || r === rows - 2 || r === c || r + c === rows - 1)
      ));
    case 'brackets': // 10x10: four corner viewfinder brackets + 2x2 center reticle
      if (rows !== 10 || cols !== 10) return [];
      return collect((r, c) => (
        (r >= 1 && r <= 8 && c >= 1 && c <= 8 && (r === 1 || r === 8 || c === 1 || c === 8) && !(r === 4 || r === 5 || c === 4 || c === 5))
        || ((r === 4 || r === 5) && (c === 4 || c === 5))
      ));
    case 'x-bracket': // 9x9: giant diagonal X with heavy 2x2 corner anchors
      if (rows !== 9 || cols !== 9) return [];
      return collect((r, c) => (
        r >= 1 && r <= 7 && c >= 1 && c <= 7 && (
          r === c || r + c === 8
          || ((r === 1 || r === 7) && (c === 2 || c === 6))
          || ((c === 1 || c === 7) && (r === 2 || r === 6))
        )
      ));
    case 'spiral': // 10x10: continuous solid square spiral
      if (rows !== 10 || cols !== 10) return [];
      return [
        [1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7], [1, 8],
        [2, 8], [3, 8], [4, 8], [5, 8], [6, 8], [7, 8], [8, 8],
        [8, 7], [8, 6], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1],
        [7, 1], [6, 1], [5, 1], [4, 1],
        [4, 2], [4, 3], [4, 4], [4, 5], [5, 5],
      ];
    case 'stairs': // 9x9: parallel stepped diagonal staircases
      if (rows !== 9 || cols !== 9) return [];
      return collect((r, c) => (
        r >= 1 && r <= rows - 2 && c >= 1 && c <= cols - 2
        && (r - c === 0 || r - c === 1 || r - c === -4 || r - c === -3 || r - c === 4 || r - c === 5)
      ));
    case 'small-x': // 9x9: four 5-pearl X motifs
      if (rows !== 9 || cols !== 9) return [];
      return [
        [1, 1], [1, 3], [2, 2], [3, 1], [3, 3],
        [1, 5], [1, 7], [2, 6], [3, 5], [3, 7],
        [5, 1], [5, 3], [6, 2], [7, 1], [7, 3],
        [5, 5], [5, 7], [6, 6], [7, 5], [7, 7],
      ];
    case 'bricks': // 10x10: symmetric running-bond horizontal domino brickwork
      if (rows !== 10 || cols !== 10) return [];
      return collect((r, c) => (
        r >= 1 && r <= 8 && c >= 1 && c <= 8 && (
          ((r & 1) === 1 && (c === 1 || c === 2 || c === 5 || c === 6))
          || ((r & 1) === 0 && (c === 3 || c === 4 || c === 7 || c === 8))
        )
      ));
    case 'dominoes': // 10x10: symmetric 4x3 wallpaper of horizontal 2-pearl dominoes
      if (rows !== 10 || cols !== 10) return [];
      return collect((r, c) => (
        (r === 1 || r === 3 || r === 6 || r === 8)
        && (c === 1 || c === 2 || c === 4 || c === 5 || c === 7 || c === 8)
      ));
    case 'ltiles': // 10x10: 3x3 wallpaper of identical L-trominoes
      if (rows !== 10 || cols !== 10) return [];
      return collect((r, c) => {
        if (r < 1 || r > 8 || c < 1 || c > 8) return false;
        const lr = (r - 1) % 3, lc = (c - 1) % 3;
        return (lr === 0 && (lc === 0 || lc === 1)) || (lr === 1 && lc === 0);
      });
    case 'mirror-ltiles': // 10x10: 3x3 checkerboard of alternating ┌ and ┘ L-trominoes
      if (rows !== 10 || cols !== 10) return [];
      return collect((r, c) => {
        if (r < 1 || r > 8 || c < 1 || c > 8) return false;
        const tr = ((r - 1) / 3) | 0, tc = ((c - 1) / 3) | 0;
        const lr = (r - 1) % 3, lc = (c - 1) % 3;
        if (((tr + tc) & 1) === 0) return (lr === 0 && (lc === 0 || lc === 1)) || (lr === 1 && lc === 0);
        return (lr === 1 && (lc === 0 || lc === 1)) || (lr === 0 && lc === 1);
      });
    case 'herringbone': // 10x10: 3x3 wallpaper of alternating \ and / diagonal pairs
      if (rows !== 10 || cols !== 10) return [];
      return collect((r, c) => {
        if (r < 1 || r > 8 || c < 1 || c > 8) return false;
        const tr = ((r - 1) / 3) | 0, tc = ((c - 1) / 3) | 0;
        const lr = (r - 1) % 3, lc = (c - 1) % 3;
        if (((tr + tc) & 1) === 0) return (lr === 0 && lc === 0) || (lr === 1 && lc === 1);
        return (lr === 0 && lc === 1) || (lr === 1 && lc === 0);
      });
    case 'slashes': // 10x10: 3x3 wallpaper of parallel \ diagonal pairs
      if (rows !== 10 || cols !== 10) return [];
      return collect((r, c) => {
        if (r < 1 || r > 8 || c < 1 || c > 8) return false;
        const lr = (r - 1) % 3, lc = (c - 1) % 3;
        return (lr === 0 && lc === 0) || (lr === 1 && lc === 1);
      });
    case 'zigzags': // 10x10: three vertical stepped zigzag columns
      if (rows !== 10 || cols !== 10) return [];
      return collect((r, c) => {
        if (r < 1 || r > 8 || c < 1 || c > 8) return false;
        const shift = ((r - 1) >> 1) & 1;
        return (c - 1) % 3 === shift;
      });
    default:
      return null;
  }
}

/**
 * Generate a fixed-mask Masyu puzzle where every intersection in `pts` holds a W or B circle
 * (all dots present, none elsewhere) via guided W<->B hill-climbing toward uniqueness.
 */
export function generateMaskPuzzle({
  rows, cols, pts, rand, deadline, maxAttempts = Infinity, maxTierIdx, targetTier, wantUnsolved, allowUnsolved, verifyMaxNodes, name, minLoopCells,
}) {
  const K = pts.length;
  if (K < 4) return null;

  const ptIdxMap = new Map(pts.map(([r, c], i) => [r * cols + c, i]));
  const adjList = pts.map(([r, c]) => {
    const out = [];
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const j = ptIdxMap.get((r + dr) * cols + (c + dc));
      if (j !== undefined) out.push(j);
    }
    return out;
  });

  const unkCount = (P, st) => {
    let u = 0;
    for (let x = 0; x < P.numEdges; x++) if (P.edgeA[x] >= 0 && st.e[x] === E_UNKNOWN) u++;
    return u;
  };
  const checkBoundsAndFill = (solStr) => {
    let minR = rows, maxR = -1, minC = cols, maxC = -1, used = 0;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      if (solStr[r * cols + c] !== '#') {
        used++;
        if (r < minR) minR = r; if (r > maxR) maxR = r;
        if (c < minC) minC = c; if (c > maxC) maxC = c;
      }
    }
    return minR === 0 && maxR === rows - 1 && minC === 0 && maxC === cols - 1 && used >= minLoopCells;
  };
  const diffDots = (P, s0, s1) => {
    const out = [];
    for (let i = 0; i < K; i++) {
      const cell = pts[i][0] * cols + pts[i][1];
      for (let d = 0; d < 4; d++) {
        const x = P.ed[cell * 4 + d];
        if (x >= 0 && s0.e[x] !== s1.e[x]) { out.push(i); break; }
      }
    }
    return out;
  };
  const stepNodeCap = K <= 16 ? 8000 : K <= 20 ? 12000 : 16000;

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const pW = 0.36 + 0.28 * rand();
    const types = pts.map(() => (rand() < pW ? 'W' : 'B'));
    for (let i = 0; i < K; i++) {
      if (types[i] === 'B' && adjList[i].length >= 2 && rand() < 0.5) {
        if (adjList[i].some((j) => types[j] === 'B')) types[i] = 'W';
      }
    }
    let P = compile({ name, rows, cols, clues: pts.map(([r, c], i) => ({ r, c, t: types[i] })) });
    let st = initialState(P);
    if (!propagate(P, st)) continue;
    let res = solve(P, { state: st, limit: 2, maxNodes: stepNodeCap });
    if (res.exceeded || res.count === 0) continue;

    let curUnk = unkCount(P, st);
    for (let step = 0; step < 24 && res.count !== 1 && Date.now() < deadline; step++) {
      const preferred = res.solutions.length >= 2 ? diffDots(P, res.solutions[0], res.solutions[1]) : [];
      let best = null;
      for (let k = 0; k < 10; k++) {
        const idx = (preferred.length && rand() < 0.75)
          ? preferred[(rand() * preferred.length) | 0]
          : (rand() * K) | 0;
        types[idx] = types[idx] === 'W' ? 'B' : 'W';
        const P2 = compile({ name, rows, cols, clues: pts.map(([r, c], i) => ({ r, c, t: types[i] })) });
        const st2 = initialState(P2);
        if (propagate(P2, st2)) {
          const u2 = unkCount(P2, st2);
          if (u2 <= curUnk + 8) {
            const r2 = solve(P2, { state: st2, limit: 2, maxNodes: stepNodeCap });
            if (!r2.exceeded && r2.count >= 1) {
              if (r2.count === 1) { best = { idx, P: P2, res: r2, unk: u2 }; types[idx] = types[idx] === 'W' ? 'B' : 'W'; break; }
              if (!best || u2 < best.unk) best = { idx, P: P2, res: r2, unk: u2 };
            }
          }
        }
        types[idx] = types[idx] === 'W' ? 'B' : 'W';
      }
      if (!best) break;
      types[best.idx] = types[best.idx] === 'W' ? 'B' : 'W';
      P = best.P; res = best.res; curUnk = best.unk;
    }

    if (res.count !== 1) continue;
    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;
    const solStr = encodeSolution(P, sol);
    if (!checkBoundsAndFill(solStr)) continue;

    const rated = rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}

/**
 * Generate one verified, rated Full-board puzzle (`fullBoard: true`):
 *   - 'full-masyu': circles + full-board rule, verified to REQUIRE the full-board rule (non-unique without it).
 *   - 'full-gray':  all-gray circles + full-board rule, verified to REQUIRE the full-board rule (non-unique without it).
 *   - 'full-lines': zero circles, permanent given loop segments only.
 *   - 'full-walls': zero circles, permanent given walls (X) only.
 *   - 'full-mixed': zero circles, mix of permanent given segments and given walls (supports `layout`: 'rot180'|'mirror').
 *   - 'full-swiss': zero circles, mixed givens on a bipartite-balanced Swiss cheese cutout board.
 */
export function generateFullBoardPuzzle({
  rows, cols, style, layout = 'none', voids = null, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const hasExplicitVoids = Boolean(voids && voids.length > 0);
  if (!hasExplicitVoids && ((rows * cols) & 1)) return null;
  const isSwiss = style === 'full-swiss' || hasExplicitVoids;
  const isGray = style === 'full-gray';
  const isMasyu = style === 'full-masyu' || isGray;
  const isUchisoto = style === 'full-uchisoto';
  const symLayout = (!isSwiss && !isMasyu && !isUchisoto && (layout === 'rot180' || layout === 'mirror')) ? layout : null;
  if (symLayout && isImpossibleSymFull(rows, cols, symLayout)) return null;
  const N = rows * cols;
  const pruneNodeCap = N <= 64 ? 15000 : N <= 100 ? 25000 : 40000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const baseEmpty = (!isSwiss && !isUchisoto) ? compile({ name: 'ef', rows, cols, clues: [], fullBoard: true }) : null;
  const symEm = (symLayout && baseEmpty) ? symEdgeMapFor(baseEmpty, symLayout) : null;

  // Pick checkerboard-balanced interior void vertices for Inaba-style 2x2 / 2x3 merged Uchisoto rooms
  const pickUchisotoVoids = () => {
    if (rows < 6 || cols < 6) return [];
    const u = rand();
    if (u < 0.22) return []; // pure 1x2 / 1x3 / L + 1x1 rooms
    if (u < 0.60) {
      // One 2x3 or 3x2 merged room (2 adjacent interior vertices -> always 1 light + 1 dark)
      const horiz = rand() < 0.5;
      const rMax = horiz ? rows - 2 : rows - 3;
      const cMax = horiz ? cols - 3 : cols - 2;
      if (rMax < 1 || cMax < 1) return [];
      const r = 1 + Math.floor(rand() * rMax);
      const c = 1 + Math.floor(rand() * cMax);
      return horiz ? [{ r, c }, { r, c: c + 1 }] : [{ r, c }, { r: r + 1, c }];
    }
    // Two disjoint 2x2 merged rooms on opposite checkerboard parities (1 light + 1 dark)
    const lights = [], darks = [];
    for (let r = 1; r <= rows - 2; r++) {
      for (let c = 1; c <= cols - 2; c++) {
        if (((r + c) & 1) === 0) lights.push({ r, c });
        else darks.push({ r, c });
      }
    }
    for (let tries = 0; tries < 20; tries++) {
      const a = lights[Math.floor(rand() * lights.length)];
      const b = darks[Math.floor(rand() * darks.length)];
      if (Math.abs(a.r - b.r) >= 2 || Math.abs(a.c - b.c) >= 2) return [a, b];
    }
    return [];
  };

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const useVoids = isSwiss
      ? (hasExplicitVoids ? voids : swissCheeseVoids(rows, cols, rand, { balanced: true }))
      : isUchisoto ? pickUchisotoVoids()
      : [];
    if (isSwiss && !useVoids.length) continue;
    const emptyFull = (isSwiss || (isUchisoto && useVoids.length))
      ? compile({ name: 'ef', rows, cols, clues: [], voids: useVoids, fullBoard: true })
      : (baseEmpty || compile({ name: 'ef', rows, cols, clues: [], fullBoard: true }));
    if (emptyFull.activeLight !== emptyFull.activeDark) {
      if (hasExplicitVoids) return null;
      continue;
    }
    const isCornerEdge = (x) => {
      const a = emptyFull.edgeA[x], b = emptyFull.edgeB[x];
      const degOf = (i) => {
        let d = 0;
        for (let dir = 0; dir < 4; dir++) if (emptyFull.nb[i * 4 + dir] >= 0) d++;
        return d;
      };
      return degOf(a) === 2 || degOf(b) === 2;
    };

    // Sample a general (or symmetric) random Hamiltonian cycle on emptyFull
    let edges;
    if (symLayout) {
      edges = sampleSymmetricFullLoop(emptyFull, symLayout, rand);
      if (!edges) continue;
    } else {
      const sample = solve(emptyFull, { limit: 1, maxNodes: isSwiss ? 8000 : 4000, rng: rand });
      if (sample.count === 0) continue;
      edges = sample.solutions[0].e;
    }

    if (isMasyu) {
      const compileFM = (clues, extra = {}) => compile({
        name, rows, cols, clues,
        ...(useVoids.length ? { voids: useVoids } : {}),
        fullBoard: true,
        ...extra,
      });
      const { whites, blacks } = allowedClues(rows, cols, edges, emptyFull);
      const whiteSet = isGray ? new Set(whites.map((c) => c.r * cols + c.c)) : null;
      const rawClues = isGray
        ? whites.concat(blacks).map(({ r, c }) => ({ r, c, t: 'G' }))
        : whites.concat(blacks);
      let current = shuffle(rawClues, rand);
      if (current.length < 4) continue;
      const Pfull = compileFM(current);
      let baseTight = solvedByPropagate(Pfull);
      if (!baseTight) {
        if (beginnerOnly && !solvedByRules(Pfull, BEGINNER_UPTO).solved) continue;
        if (!beginnerOnly) {
          const chk = solve(Pfull, { limit: 2, maxNodes: pruneNodeCap });
          if (chk.exceeded || chk.count !== 1) continue;
        }
      }

      // Pass 0: propagation-only pruning
      if (baseTight) {
        for (let i = current.length - 1; i >= 0 && Date.now() < deadline && current.length > 2; i--) {
          const trial = current.slice(0, i).concat(current.slice(i + 1));
          if (solvedByPropagate(compileFM(trial))) current = trial;
        }
      }
      // Pass 1: sound human-rule pruning
      const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
      shuffle(current, rand);
      for (let i = current.length - 1; i >= 0 && Date.now() < deadline && current.length > 2; i--) {
        const trial = current.slice(0, i).concat(current.slice(i + 1));
        if (solvedByRules(compileFM(trial), fastUpto).solved) current = trial;
      }
      const sortClues = (list) => list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c));
      // Pass 2: exact-search pruning + binary search back to effectiveMaxTier
      let cachedRated = null;
      let skipPass2 = beginnerOnly;
      if (!skipPass2 && mediumOnly && Date.now() < deadline) {
        const r1 = rate(compileFM(sortClues(current)));
        if (!r1.solved || TIERS.indexOf(r1.tier) >= 1) { cachedRated = r1; skipPass2 = true; }
      }
      if (!skipPass2 && Date.now() < deadline) {
        shuffle(current, rand);
        const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
        const maxStrips = deepStrip ? current.length : Math.max(2, Math.min(8, Math.ceil(current.length * 0.4)));
        const removed = [];
        for (let i = current.length - 1; i >= 0 && Date.now() < deadline && current.length > 2 && removed.length < maxStrips; i--) {
          const trial = current.slice(0, i).concat(current.slice(i + 1));
          const ex = solve(compileFM(trial), { limit: 2, maxNodes: pruneNodeCap });
          if (ex.exceeded || ex.count !== 1) continue;
          removed.push(current[i]);
          current = trial;
        }
        const rated = rate(compileFM(sortClues(current)));
        if (wantUnsolved || isWithin(rated)) {
          cachedRated = rated;
        } else if (removed.length > 0 && Date.now() < deadline) {
          const base = current;
          const { bestMid, bestRated: bestR } = binarySearchMaxWithin(
            removed.length,
            deadline,
            (mid) => rate(compileFM(sortClues(base.concat(removed.slice(mid))))),
            isWithin,
          );
          current = base.concat(removed.slice(bestMid));
          cachedRated = bestR;
        }
      }

      if (Date.now() >= deadline) break;
      if (isGray) {
        if (current.length < 4 || !current.some((c) => whiteSet.has(c.r * cols + c.c)) || !current.some((c) => !whiteSet.has(c.r * cols + c.c))) continue;
      } else if (!current.some((c) => c.t === 'W') || !current.some((c) => c.t === 'B')) {
        continue;
      }
      current = sortClues(current);

      const P = compileFM(current);
      const rated = cachedRated || rate(P);
      if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

      // Must GENUINELY require the full-board rule (standard Masyu without fullBoard must have >= 2 solutions!)
      const withoutFull = solve(compileFM(current, { fullBoard: false }), { limit: 2, maxNodes: 50000, rng: rand });
      if (withoutFull.count < 2) continue;

      const sol = verifyUniqueSolution(P, verifyMaxNodes);
      if (!sol) continue;

      return attachPuzzleMeta(P, sol, rated);
    }

    if (isUchisoto) {
      const fr = rows - 1, fc = cols - 1, F = fr * fc;
      const compileIO = (inout) => compile({
        name, rows, cols, clues: [], inout,
        ...(useVoids.length ? { voids: useVoids } : {}),
        fullBoard: true,
      });
      // Extract exact Inside/Outside side for every non-exterior dual square via row ray-casting
      const sideOf = new Int8Array(F); // 1 = 'I', 2 = 'O'
      for (let r = 0; r < fr; r++) {
        for (let c = 0; c < fc; c++) {
          const f = r * fc + c;
          if (emptyFull.faceExterior && emptyFull.faceExterior[f]) continue;
          let crossings = 0;
          for (let cc = c + 1; cc < cols; cc++) {
            const x = (r * cols + cc) * 2 + 1;
            if (edges[x] === E_ON) crossings++;
          }
          sideOf[f] = (crossings & 1) === 1 ? 1 : 2;
        }
      }

      // Group faces into Inaba-style rooms: locked 2D void rooms (2x2 / 2x3) + carved 1x2 / 1x3 / L / 1x1 rooms
      const usedFace = new Uint8Array(F);
      const lockedRooms = []; // void-backed 2x2 / 2x3 rooms (never stripped so no unlabeled holes remain)
      const holeList = emptyFull.holeList || [];
      for (let hi = 0; hi < holeList.length; hi++) {
        const grp = holeList[hi];
        const s0 = sideOf[grp[0]];
        if (!s0) continue;
        const cells = [];
        for (let i = 0; i < grp.length; i++) {
          const f = grp[i];
          usedFace[f] = 1;
          cells.push({ r: (f / fc) | 0, c: f % fc, side: s0 === 1 ? 'I' : 'O' });
        }
        lockedRooms.push(cells);
      }
      // Mark faces adjacent to void holes so carved 1x2/L rooms stay cleanly separated from 2x2/2x3 rectangles
      const nearHole = new Uint8Array(F);
      const DIRS4 = [[-1, 0], [0, 1], [1, 0], [0, -1]];
      for (let f = 0; f < F; f++) {
        if (!usedFace[f]) continue;
        const r = (f / fc) | 0, c = f % fc;
        for (const [dr, dc] of DIRS4) {
          const nr = r + dr, nc = c + dc;
          if (nr >= 0 && nr < fr && nc >= 0 && nc < fc) nearHole[nr * fc + nc] = 1;
        }
      }

      const freeRooms = [];
      const order = [];
      for (let f = 0; f < F; f++) if (!usedFace[f] && sideOf[f]) order.push(f);
      shuffle(order, rand);
      for (let oi = 0; oi < order.length; oi++) {
        const f0 = order[oi];
        if (usedFace[f0]) continue;
        const s0 = sideOf[f0];
        const wantSize = rand() < 0.35 ? 1 : (rand() < 0.72 ? 2 : 3);
        const picked = [f0];
        usedFace[f0] = 1;
        while (picked.length < wantSize) {
          const cands = [];
          for (let pi = 0; pi < picked.length; pi++) {
            const pf = picked[pi];
            const pr = (pf / fc) | 0, pc = pf % fc;
            for (const [dr, dc] of DIRS4) {
              const nr = pr + dr, nc = pc + dc;
              if (nr < 0 || nr >= fr || nc < 0 || nc >= fc) continue;
              const nf = nr * fc + nc;
              if (usedFace[nf] || sideOf[nf] !== s0) continue;
              if (nearHole[nf] && nearHole[f0]) continue;
              cands.push(nf);
            }
          }
          if (!cands.length) break;
          const nxt = cands[Math.floor(rand() * cands.length)];
          usedFace[nxt] = 1;
          picked.push(nxt);
        }
        freeRooms.push(picked.map((f) => ({ r: (f / fc) | 0, c: f % fc, side: s0 === 1 ? 'I' : 'O' })));
      }

      const sortIo = (list) => list.slice().sort((a, b) => (a.r * fc + a.c) - (b.r * fc + b.c));
      const flatten = (rooms) => {
        const out = [];
        for (let i = 0; i < lockedRooms.length; i++) for (const x of lockedRooms[i]) out.push(x);
        for (let i = 0; i < rooms.length; i++) for (const x of rooms[i]) out.push(x);
        return out;
      };

      let curRooms = shuffle(freeRooms, rand);
      if (flatten(curRooms).length < 4) continue;

      // Pass 0: propagation-only room pruning (skipped for Beginner so we don't drop into Medium faceShade)
      if (!beginnerOnly) {
        for (let i = curRooms.length - 1; i >= 0 && Date.now() < deadline && curRooms.length > 2; i--) {
          const trial = curRooms.slice(0, i).concat(curRooms.slice(i + 1));
          if (solvedByPropagate(compileIO(flatten(trial)))) curRooms = trial;
        }
      }
      // Pass 1: sound human-rule room pruning
      const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
      shuffle(curRooms, rand);
      for (let i = curRooms.length - 1; i >= 0 && Date.now() < deadline && curRooms.length > 2; i--) {
        const trial = curRooms.slice(0, i).concat(curRooms.slice(i + 1));
        if (solvedByRules(compileIO(flatten(trial)), fastUpto).solved) curRooms = trial;
      }
      // Pass 2: exact-search room pruning + binary search back to effectiveMaxTier
      let cachedRated = null;
      let skipPass2 = beginnerOnly;
      if (!skipPass2 && mediumOnly && Date.now() < deadline) {
        const r1 = rate(compileIO(sortIo(flatten(curRooms))));
        if (!r1.solved || TIERS.indexOf(r1.tier) >= 1) { cachedRated = r1; skipPass2 = true; }
      }
      if (!skipPass2 && Date.now() < deadline) {
        shuffle(curRooms, rand);
        const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
        const maxStrips = deepStrip ? curRooms.length : Math.max(2, Math.min(8, Math.ceil(curRooms.length * 0.45)));
        const removed = [];
        for (let i = curRooms.length - 1; i >= 0 && Date.now() < deadline && curRooms.length > 2 && removed.length < maxStrips; i--) {
          const trial = curRooms.slice(0, i).concat(curRooms.slice(i + 1));
          const ex = solve(compileIO(flatten(trial)), { limit: 2, maxNodes: pruneNodeCap });
          if (ex.exceeded || ex.count !== 1) continue;
          removed.push(curRooms[i]);
          curRooms = trial;
        }
        const rated = rate(compileIO(sortIo(flatten(curRooms))));
        if (wantUnsolved || isWithin(rated)) {
          cachedRated = rated;
        } else if (removed.length > 0 && Date.now() < deadline) {
          const base = curRooms;
          const { bestMid, bestRated: bestR } = binarySearchMaxWithin(
            removed.length,
            deadline,
            (mid) => rate(compileIO(sortIo(flatten(base.concat(removed.slice(mid)))))),
            isWithin,
          );
          curRooms = base.concat(removed.slice(bestMid));
          cachedRated = bestR;
        }
      }

      if (Date.now() >= deadline) break;
      const current = sortIo(flatten(curRooms));
      if (!current.some((x) => x.side === 'I') || !current.some((x) => x.side === 'O')) continue;

      const P = compileIO(current);
      // Require at least one multi-square merged room and keep every merged room compact (<= 6 squares, no sprawling blobs)
      let hasMerged = false, tooBig = false;
      for (let gi = 0; gi < P.inoutGroups.length; gi++) {
        const len = P.inoutGroups[gi].faces.length;
        if (len >= 2) hasMerged = true;
        if (len > 6) { tooBig = true; break; }
      }
      if (!hasMerged || tooBig) continue;
      const rated = cachedRated || rate(P);
      if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

      const sol = verifyUniqueSolution(P, verifyMaxNodes);
      if (!sol) continue;

      return attachPuzzleMeta(P, sol, rated);
    }

    // Zero-circle Full-board puzzles: 'full-lines' | 'full-walls' | 'full-mixed' | 'full-swiss' (with optional symmetry)
    const givenObj = (x, isOn) => {
      const i = x >> 1;
      return { r: (i / cols) | 0, c: i % cols, dir: (x & 1) ? 'V' : 'H', v: isOn ? 1 : 0, _x: x };
    };
    const pool = [];
    for (let x = 0; x < emptyFull.numEdges; x++) {
      if (emptyFull.edgeA[x] < 0) continue;
      const isOn = edges[x] === E_ON;
      if (isOn && isCornerEdge(x)) continue; // corner edges are always forced on step 0
      if (style === 'full-lines' && !isOn) continue;
      if (style === 'full-walls' && isOn) continue;
      pool.push(givenObj(x, isOn));
    }
    const cmpG = (a, b) => ((a.r * cols + a.c) * 2 + (a.dir === 'V' ? 1 : 0)) - ((b.r * cols + b.c) * 2 + (b.dir === 'V' ? 1 : 0));
    const buildGivenUnits = (list) => {
      if (!symEm) return list.map((g) => ({ keys: [g._x], items: [g] }));
      const byX = new Map(list.map((g) => [g._x, g]));
      const used = new Set(), units = [];
      for (const g of list) {
        if (used.has(g._x)) continue;
        const tx = symEm[g._x];
        const orb = (tx >= 0 && tx !== g._x && byX.has(tx)) ? [g._x, tx] : [g._x];
        for (const ox of orb) used.add(ox);
        units.push({ keys: orb, items: orb.map((ox) => byX.get(ox)) });
      }
      return units;
    };
    const stripUnit = (list, u) => {
      const drop = new Set(u.keys);
      return list.filter((g) => !drop.has(g._x));
    };
    const compileG = (list) => compile({
      name, rows, cols, clues: [], voids: useVoids, fullBoard: true,
      givens: list.slice().sort(cmpG),
    });

    let current = pool.slice().sort(cmpG);
    // Pass 0: ultra-fast propagation-only pruning
    for (const u of shuffle(buildGivenUnits(current), rand)) {
      if (Date.now() >= deadline || current.length - u.keys.length < 2) break;
      const trial = stripUnit(current, u);
      if (solvedByPropagate(compileG(trial))) current = trial;
    }
    // Pass 1: sound human-rule pruning
    const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
    for (const u of shuffle(buildGivenUnits(current), rand)) {
      if (Date.now() >= deadline || current.length - u.keys.length < 2) break;
      const trial = stripUnit(current, u);
      if (solvedByRules(compileG(trial), fastUpto).solved) current = trial;
    }
    // Pass 2: exact-search pruning + binary search back to effectiveMaxTier
    let cachedRated = null;
    let skipPass2 = beginnerOnly;
    if (!skipPass2 && mediumOnly && Date.now() < deadline) {
      const r1 = rate(compileG(current));
      if (!r1.solved || TIERS.indexOf(r1.tier) >= 1) { cachedRated = r1; skipPass2 = true; }
    }
    if (!skipPass2 && Date.now() < deadline) {
      const remUnits = shuffle(buildGivenUnits(current), rand);
      const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
      const maxStrips = deepStrip ? remUnits.length : Math.max(2, Math.min(8, Math.ceil(remUnits.length * 0.4)));
      const removed = [];
      for (const u of remUnits) {
        if (Date.now() >= deadline || current.length - u.keys.length < 2 || removed.length >= maxStrips) break;
        const trial = stripUnit(current, u);
        const ex = solve(compileG(trial), { limit: 2, maxNodes: pruneNodeCap });
        if (ex.exceeded || ex.count !== 1) continue;
        removed.push(u.items);
        current = trial;
      }
      const rated = rate(compileG(current));
      if (wantUnsolved || isWithin(rated)) {
        cachedRated = rated;
      } else if (removed.length > 0 && Date.now() < deadline) {
        const base = current;
        const { bestMid, bestRated: bestR } = binarySearchMaxWithin(
          removed.length,
          deadline,
          (mid) => rate(compileG(base.concat(...removed.slice(mid)).sort(cmpG))),
          isWithin,
        );
        current = base.concat(...removed.slice(bestMid)).sort(cmpG);
        cachedRated = bestR;
      }
    }

    if (Date.now() >= deadline) break;
    if (style === 'full-mixed' || style === 'full-swiss') {
      let nOn = 0, nOff = 0;
      for (const gv of current) if (gv.v === 1) nOn++; else nOff++;
      if (nOn < 2 || nOff < 2) continue;
    }
    const cleanGivens = current.map(({ r, c, dir, v }) => ({ r, c, dir, v })).sort(cmpG);
    const P = compile({ name, rows, cols, clues: [], voids: useVoids, fullBoard: true, givens: cleanGivens });

    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;
    // Must genuinely require the full-board rule (non-fullBoard must have >= 2 solutions)
    const noFull = compile({ name: 'nf', rows, cols, clues: [], voids: useVoids, givens: cleanGivens });
    if (solve(noFull, { limit: 2, maxNodes: 50000, rng: rand }).count < 2) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}

/**
 * Generate one verified, rated Shaped / Cutout Masyu puzzle for explicit `voids` (or named shape / swiss-cheese).
 */
export function generateShapedPuzzle({
  rows, cols, voids, style, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name, minFill,
}) {
  const baseGrid = compile({ name: 'sh_empty', rows, cols, voids, clues: [] });
  const minLoopCells = Math.max(10, Math.floor(baseGrid.activeCount * (minFill ?? 0.58)));
  const pruneNodeCap = baseGrid.activeCount <= 64 ? 15000 : 25000;

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    // 1. Build and anneal a shaped loop until all allowed clues uniquely determine it
    const init = randomShapedLoop(baseGrid, rand, { targetFill: 0.45 + 0.25 * rand() });
    if (!init.valid) continue;
    const { fr, fc, inS, regFaces, holeList, canToggleReg, tryToggleHole, toEdges } = init.grid;

    const evalCur = () => {
      const { edges, loopCells, valid } = toEdges();
      if (!valid) return null;
      const { whites, blacks } = allowedClues(rows, cols, edges, baseGrid);
      const clues = whites.concat(blacks);
      const P = compile({ name: 'sh_a', rows, cols, voids, clues });
      const st = initialState(P);
      propagate(P, st);
      let unk = 0;
      const unkEdges = [];
      for (let x = 0; x < P.numEdges; x++) {
        if (P.edgeA[x] >= 0 && st.e[x] === E_UNKNOWN) { unk++; unkEdges.push(x); }
      }
      return { edges, loopCells, clues, P, unk, unkEdges };
    };

    let cur = evalCur();
    if (!cur) continue;
    const maxAnneal = Math.max(250, fr * fc * 4);
    for (let step = 0; step < maxAnneal && Date.now() < deadline; step++) {
      if (cur.unk === 0 && cur.loopCells >= minLoopCells) break;
      let toggledReg = -1, toggledHole = -1;
      if (holeList.length > 0 && rand() < 0.14) {
        const hid = (rand() * holeList.length) | 0;
        if (tryToggleHole(hid)) toggledHole = hid;
      } else if (regFaces.length > 0) {
        let f = -1;
        if (cur.unkEdges.length > 0 && rand() < 0.72) {
          const x = cur.unkEdges[(rand() * cur.unkEdges.length) | 0];
          const a = baseGrid.edgeA[x];
          const ar = (a / cols) | 0, ac = a % cols;
          const cr = Math.max(0, Math.min(fr - 1, ar + ((rand() * 3) | 0) - 1));
          const cc = Math.max(0, Math.min(fc - 1, ac + ((rand() * 3) | 0) - 1));
          const cand = cr * fc + cc;
          if (!baseGrid.faceExterior[cand] && baseGrid.faceHoleId[cand] < 0) f = cand;
        }
        if (f < 0) f = regFaces[(rand() * regFaces.length) | 0];
        const r = (f / fc) | 0, c = f % fc;
        if (canToggleReg(r, c)) {
          inS[f] = inS[f] ? 0 : 1;
          toggledReg = f;
        }
      }
      if (toggledReg < 0 && toggledHole < 0) continue;
      const next = evalCur();
      const curDef = Math.max(0, minLoopCells - cur.loopCells);
      const nextDef = next ? Math.max(0, minLoopCells - next.loopCells) : Infinity;
      const curScore = cur.unk * 4 + curDef * 3;
      const nextScore = next ? next.unk * 4 + nextDef * 3 : Infinity;
      if (next && (nextScore <= curScore || rand() < 0.05)) {
        cur = next;
      } else {
        if (toggledReg >= 0) inS[toggledReg] = inS[toggledReg] ? 0 : 1;
        else tryToggleHole(toggledHole);
      }
    }

    if (cur.unk > 0 || cur.loopCells < minLoopCells || cur.clues.length < 4) continue;
    if (rows >= 12 && cols >= 12) {
      const qs = quadrantStats(rows, cols, cur.edges, cur.clues);
      if (qs.minFill < 0.38 || qs.minClues < 2) continue;
    }

    // 2. Strip clues (Pass 1 fast rules + Pass 2 exact solve + binary search back to targetTier)
    let current = cur.clues.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c));
    const fastUpto = beginnerOnly ? RULES.findIndex((r) => r.tier !== 'Beginner') : FIRST_LOOKAHEAD;
    const order1 = shuffle(current.slice(), rand);
    for (const cl of order1) {
      if (Date.now() >= deadline || current.length <= 4) break;
      const trial = current.filter((x) => x !== cl);
      const P = compile({ name, rows, cols, voids, clues: trial });
      if (beginnerOnly ? solvedByRules(P, fastUpto).solved : solvedByPropagate(P)) current = trial;
    }
    if (!beginnerOnly && Date.now() < deadline) {
      const order1b = shuffle(current.slice(), rand);
      const p1Cap = baseGrid.activeCount >= 200 ? 22 : order1b.length;
      let p1Tried = 0;
      for (const cl of order1b) {
        if (Date.now() >= deadline || current.length <= 4 || p1Tried >= p1Cap) break;
        p1Tried++;
        const trial = current.filter((x) => x !== cl);
        if (solvedByRules(compile({ name, rows, cols, voids, clues: trial }), fastUpto).solved) current = trial;
      }
    }

    let cachedRated = null;
    let skipPass2 = beginnerOnly;
    if (!skipPass2 && mediumOnly && Date.now() < deadline) {
      const r1 = rate(compile({ name, rows, cols, voids, clues: current }));
      if (r1.solved && r1.tier === 'Medium') { cachedRated = r1; skipPass2 = true; }
    }
    if (!skipPass2 && Date.now() < deadline) {
      const order2 = shuffle(current.slice(), rand);
      const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
      const maxStrips = wantUnsolved
        ? order2.length
        : baseGrid.activeCount >= 200
          ? (deepStrip ? 14 : 5)
          : (deepStrip ? order2.length : Math.max(3, Math.min(10, Math.ceil(order2.length * 0.38))));
      const maxPass2Tries = (wantUnsolved || baseGrid.activeCount < 200) ? order2.length : 50;
      const removed = [];
      let p2Tried = 0;
      for (const cl of order2) {
        if (Date.now() >= deadline || current.length <= 4 || removed.length >= maxStrips || p2Tried >= maxPass2Tries) break;
        p2Tried++;
        const trial = current.filter((x) => x !== cl);
        const ex = solve(compile({ name, rows, cols, voids, clues: trial }), { limit: 2, maxNodes: pruneNodeCap });
        if (ex.exceeded || ex.count !== 1) continue;
        current = trial;
        removed.push(cl);
      }
      const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
      const rated = rate(compile({ name, rows, cols, voids, clues: current }));
      if (wantUnsolved || isWithin(rated)) {
        cachedRated = rated;
      } else if (removed.length > 0 && Date.now() < deadline) {
        const strippedBase = current;
        const { bestMid, bestRated } = binarySearchMaxWithin(
          removed.length,
          deadline,
          (mid) => {
            const cand = strippedBase.concat(removed.slice(mid))
              .sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c));
            return rate(compile({ name, rows, cols, voids, clues: cand }));
          },
          isWithin,
        );
        current = strippedBase.concat(removed.slice(bestMid))
          .sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c));
        cachedRated = bestRated;
      }
    }

    if (Date.now() >= deadline) break;
    if (!current.some((c) => c.t === 'W') || !current.some((c) => c.t === 'B')) continue;

    current.sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c));
    const P = compile({ name, rows, cols, voids, clues: current });

    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}

/**
 * Generate one verified, rated classic Masyu / Gray / White / Black / Sparse puzzle.
 */
export function generateMasyuPuzzle({
  rows, cols, style, layout, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, keepFrac, verifyMaxNodes,
  name, minFill, minLoopCells, reqQuadFill, reqQuadClues,
}) {
  const N = rows * cols;
  const pruneNodeCap = N <= 64 ? 15000 : N <= 100 ? 25000 : N < 320 ? 40000 : 6000;
  const pairedStrip = layout === 'rot180' || layout === 'mirror' || layout === 'transpose' || layout === 'rot90'
    || layout === 'yinyang' || layout === 'yinyang-mirror' || layout === 'yinyang-transpose';

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const base = tightLoop(rows, cols, rand, {
      style: (style === 'white' || style === 'black' || style === 'gray-all') ? style : 'balanced',
      layout,
      minFill,
      maxSteps: (style === 'black' || style === 'gray-all') ? Math.max(700, (rows - 1) * (cols - 1) * 6) : null,
    });
    if (base.loopCells < minLoopCells || base.emptyBorders > 0 || base.clues.length < 4) continue;
    if (reqQuadFill > 0 && base.minQuadFill < reqQuadFill) continue;

    // Check uniqueness of the full clue pool
    if (base.unk > 0) {
      if (N >= 320 && style === 'balanced' && layout === 'none') continue;
      if (base.unk > 48) continue;
      const checkFull = solve(base.P, { limit: 2, maxNodes: pruneNodeCap });
      if (checkFull.exceeded || checkFull.count !== 1) continue;
    }

    let current = base.clues.slice();
    let baseTight = base.unk === 0;

    // For gray-mixed, convert ~55% of the initial clue pool into mystery gray pearls while preserving uniqueness
    // (trying a fast batch flip first, then sub-ms propagation-guided greedy flips).
    if (style === 'gray-mixed' && !pairedStrip) {
      const targetG = Math.max(3, Math.round(current.length * (0.48 + 0.16 * rand())));
      const idxs = shuffle(current.map((_, idx) => idx), rand);
      const batch = current.map((c) => ({ ...c }));
      for (let j = 0; j < targetG && j < idxs.length; j++) batch[idxs[j]].t = 'G';
      const Pbatch = compile({ name, rows, cols, clues: batch });
      let batchOk = solvedByPropagate(Pbatch) ? 2 : 0;
      if (!batchOk && !beginnerOnly) {
        const ex = solve(Pbatch, { limit: 2, maxNodes: Math.min(2500, pruneNodeCap) });
        if (!ex.exceeded && ex.count === 1) batchOk = 1;
      }
      if (batchOk) {
        current = batch;
        baseTight = batchOk === 2;
      } else {
        // Sub-millisecond propagation-only greedy flips (never stalls on hard exact-search trees)
        current = current.map((c) => ({ ...c }));
        let flipped = 0;
        for (const idx of idxs) {
          if (Date.now() >= deadline || flipped >= targetG) break;
          const prev = current[idx].t;
          current[idx].t = 'G';
          if (solvedByPropagate(compile({ name, rows, cols, clues: current }))) {
            flipped++;
          } else {
            current[idx].t = prev;
          }
        }
        baseTight = true;
      }
    }

    // Keep canonical cell order so cachedRated matches final compile() even on gray-mixed/gray-all
    current.sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c));

    const minKeep = keepFrac != null
      ? Math.max(2, Math.floor(current.length * keepFrac))
      : (style === 'sparse' ? 2 : beginnerOnly ? Math.max(4, Math.floor(current.length * 0.22)) : 2);

    // Group clues into removable units (single clues normally, or whole symmetry orbits for symmetric layouts)
    const buildUnits = (list) => {
      if (!pairedStrip) return list.map((c) => ({ keys: [c.r * cols + c.c], items: [c] }));
      const byKey = new Map(list.map((c) => [c.r * cols + c.c, c]));
      const used = new Set(), units = [];
      for (const c of list) {
        const k = c.r * cols + c.c;
        if (used.has(k)) continue;
        const orb = clueOrbitKeys(layout, rows, cols, c.r, c.c).filter((ok) => byKey.has(ok));
        for (const ok of orb) used.add(ok);
        units.push({ keys: orb, items: orb.map((ok) => byKey.get(ok)) });
      }
      return units;
    };

    const units = shuffle(buildUnits(current), rand);
    if (!pairedStrip && style === 'balanced' && base.whites.length > 0 && base.blacks.length > 0) {
      const wRatio = base.whites.length / current.length;
      const overRep = wRatio > 0.65 ? 'W' : wRatio < 0.35 ? 'B' : null;
      if (overRep) {
        const keyed = units.map((u) => ({ u, k: (u.items[0].t === overRep ? 0 : 1) + rand() * 0.7 }));
        keyed.sort((a, b) => a.k - b.k);
        for (let i = 0; i < keyed.length; i++) units[i] = keyed[i].u;
      }
    } else if (style === 'gray-mixed') {
      // Gently prefer stripping regular W/B before gray clues so stripped puzzles keep a healthy gray mix
      const keyed = units.map((u) => ({ u, k: (u.items[0].t === 'G' ? 0.45 : 0) + rand() }));
      keyed.sort((a, b) => a.k - b.k);
      for (let i = 0; i < keyed.length; i++) units[i] = keyed[i].u;
    }

    // Pass 0: ultra-fast propagation-only pruning (sub-millisecond per clue, Beginner-sound).
    // Strips the bulk of redundant clues cheaply before running full human-rule or exact-search passes.
    const keepSet = new Set(current.map((c) => c.r * cols + c.c));
    if (baseTight) {
      for (const u of units) {
        if (Date.now() >= deadline || current.length - u.keys.length < minKeep) break;
        if (u.keys.some((k) => !keepSet.has(k))) continue;
        const drop = new Set(u.keys);
        const trial = current.filter((x) => !drop.has(x.r * cols + x.c));
        const P = compile({ name, rows, cols, clues: trial });
        if (solvedByPropagate(P)) {
          current = trial;
          for (const k of u.keys) keepSet.delete(k);
        }
      }
    }

    // Pass 1: sound human-rule pruning (no search needed) on remaining clues.
    // On giant boards (N >= 320), Pass 0 already stripped propagation-redundant clues cheaply;
    // skip Pass 1 when Pass 2 will strip directly with exact search, and cap it for beginnerOnly/mediumOnly.
    const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
    const remPass1 = (N >= 320 && !beginnerOnly && !mediumOnly && base.unk === 0) ? [] : shuffle(buildUnits(current), rand);
    const pass1Cap = N >= 320 ? 15 : remPass1.length;
    let pass1Tried = 0;
    for (const u of remPass1) {
      if (Date.now() >= deadline || current.length - u.keys.length < minKeep || pass1Tried >= pass1Cap) break;
      if (u.keys.some((k) => !keepSet.has(k))) continue;
      pass1Tried++;
      const drop = new Set(u.keys);
      const trial = current.filter((x) => !drop.has(x.r * cols + x.c));
      const P = compile({ name, rows, cols, clues: trial });
      if (solvedByRules(P, fastUpto).solved) {
        current = trial;
        for (const k of u.keys) keepSet.delete(k);
      }
    }

    // Pass 2: for Medium (if Pass 1 stayed Beginner) / Hard / Expert / sparse, strip further using fast exact
    // uniqueness checks, remembering removed units so we can binary-search back if we step past maxTier.
    let cachedRated = null;
    let skipPass2 = beginnerOnly;
    if (!skipPass2 && mediumOnly && Date.now() < deadline) {
      const P1 = compile({ name, rows, cols, clues: current });
      const r1 = rate(P1);
      if (r1.solved && r1.tier === 'Medium') {
        cachedRated = r1;
        skipPass2 = true;
      }
    }
    if (!skipPass2 && Date.now() < deadline) {
      const remUnits = shuffle(buildUnits(current), rand);
      const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
      const maxStrips = style === 'sparse' ? remUnits.length
        : N >= 320 ? (stripMode === 'medium' || targetTier === 'Medium' ? 2 : (stripMode === 'deep' || wantUnsolved || targetTier === 'Expert') ? 7 : targetTier === 'Hard' ? 4 : 3)
        : deepStrip ? remUnits.length
        : (stripMode === 'medium' || targetTier === 'Medium') ? Math.max(2, Math.min(8, Math.ceil(remUnits.length * 0.28)))
        : Math.max(3, Math.min(12, Math.ceil(remUnits.length * 0.45)));
      const maxPass2Tries = N >= 320 && style !== 'sparse' ? 60 : remUnits.length;

      let stripped = 0, tried = 0;
      const removed = [];
      for (const u of remUnits) {
        if (Date.now() >= deadline || current.length - u.keys.length < minKeep || stripped >= maxStrips || tried >= maxPass2Tries) break;
        tried++;
        const drop = new Set(u.keys);
        const trial = current.filter((x) => !drop.has(x.r * cols + x.c));
        const P = compile({ name, rows, cols, clues: trial });
        const exact = solve(P, { limit: 2, maxNodes: pruneNodeCap });
        if (exact.exceeded || exact.count !== 1) continue;
        current = trial;
        removed.push(u.items);
        stripped++;
      }

      // If rating gets stuck (Expert+) or exceeds maxTier, restore removed units via binary search
      // (O(log k) rate() calls instead of O(k)) unless Expert+ / allowUnsolved wants unsolved puzzles!
      const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
      let rated = rate(compile({ name, rows, cols, clues: current }));
      if (wantUnsolved || isWithin(rated)) {
        cachedRated = rated;
      } else if (removed.length > 0 && Date.now() < deadline) {
        const strippedBase = current;
        const { bestMid, bestRated } = binarySearchMaxWithin(
          removed.length,
          deadline,
          (mid) => {
            const cand = strippedBase.concat(...removed.slice(mid))
              .sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c));
            return rate(compile({ name, rows, cols, clues: cand }));
          },
          isWithin,
        );
        current = strippedBase.concat(...removed.slice(bestMid))
          .sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c));
        cachedRated = bestRated;
      }
    }

    if (Date.now() >= deadline) break;

    if (style === 'balanced' && rows >= 5 && cols >= 5) {
      const nW = current.filter((c) => c.t === 'W').length;
      const nB = current.filter((c) => c.t === 'B').length;
      if (nW < 1 || nB < 1) continue;
      if (typeof layout === 'string' && layout.startsWith('cookie')) {
        const minHalf = rows >= 10 && cols >= 10 ? 4 : rows >= 8 && cols >= 8 ? 2 : 1;
        if (nW < minHalf || nB < minHalf) continue;
      }
    }
    if (style === 'gray-mixed') {
      let nW = 0, nB = 0, nG = 0, nonCornerG = 0;
      for (const c of current) {
        if (c.t === 'W') nW++;
        else if (c.t === 'B') nB++;
        else if (c.t === 'G') {
          nG++;
          if (!((c.r === 0 || c.r === rows - 1) && (c.c === 0 || c.c === cols - 1))) nonCornerG++;
        }
      }
      const minG = Math.max(2, Math.ceil(current.length * 0.30));
      if (nW < 1 || nB < 1 || nG < minG || nonCornerG < 1) continue;
    }
    if (reqQuadClues > 0) {
      const qs = quadrantStats(rows, cols, base.edges, current);
      if (qs.minClues < reqQuadClues) continue;
    }

    current.sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c));
    const P = compile({ name, rows, cols, clues: current });

    // Human-style rating BEFORE expensive exact verification
    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    // Independent verification: complete exact search (never trust exceeded!)
    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, rated);
  }

  return null;
}
