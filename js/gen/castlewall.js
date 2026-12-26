// Castle Wall & Castle Wall-hybrid puzzle generator.
import { compile, solve, E_ON } from '../logic.js';
import { rate, solvedByRules, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  shuffle, randomLoop, randomSymmetricLoop, allowedClues, allowedSlither, allowedMidloop,
  BEGINNER_UPTO, MEDIUM_UPTO, swissCheeseVoids, randomShapedLoop,
  solvedByPropagate, pruneRulePass, pruneExactWithRollback, checkHybridNecessity,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta, orderUnitsByMix,
} from './core.js';

export const CASTLE_STYLES = new Set([
  'castle', 'castle-allgray', 'castle-allwhite', 'castle-allblack', 'castle-swiss',
  'castle-masyu', 'castle-gray', 'castle-slither', 'castle-midloop', 'castle-full',
]);

const CW_DR = [-1, 0, 1, 0];
const CW_DC = [0, 1, 0, -1];
const CW_DIR_LIST = ['U', 'R', 'D', 'L'];

/** True if any Castle Wall tile violates exterior/numbering placement rules. */
export function hasInvalidCastleTile(P) {
  return P.castle.some((cw) => (
    (cw.wall === 'G' && (!cw.dir || cw.isExterior))
    || (cw.wall === 'B' && !cw.dir && cw.isExterior)
    || (cw.wall === 'W' && cw.isExterior)
  ));
}

function isBorderCell(rows, cols, r, c) {
  return r === 0 || r === rows - 1 || c === 0 || c === cols - 1;
}

function isVoidExtAt(empty, r, c) {
  const { rows, cols } = empty;
  if (isBorderCell(rows, cols, r, c)) return true;
  const fr = rows - 1, fc = cols - 1;
  for (const [dr, dc] of [[-1, -1], [-1, 0], [0, -1], [0, 0]]) {
    const rr = r + dr, cc = c + dc;
    if (rr >= 0 && rr < fr && cc >= 0 && cc < fc && empty.faceExterior && empty.faceExterior[rr * fc + cc]) return true;
  }
  return false;
}

function candDirsFor(empty, edges, r, c, withRayEs) {
  const { rows, cols } = empty;
  const out = [];
  for (let d = 0; d < 4; d++) {
    const rayEs = withRayEs ? [] : null;
    let len = 0, cnt = 0;
    let rr = r + CW_DR[d], cc = c + CW_DC[d];
    while (rr >= 0 && rr < rows && cc >= 0 && cc < cols) {
      const nr = rr + CW_DR[d], nc = cc + CW_DC[d];
      if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) break;
      const ex = empty.ed[(rr * cols + cc) * 4 + d];
      if (ex >= 0) {
        if (rayEs) rayEs.push(ex);
        len++;
        if (edges[ex] === E_ON) cnt++;
      }
      rr = nr; cc = nc;
    }
    if (len >= 1) out.push(rayEs ? { d, dir: CW_DIR_LIST[d], n: cnt, len, rayEs } : { dir: CW_DIR_LIST[d], n: cnt, len });
  }
  return out;
}

function wallAt(empty, edges, r, c) {
  const { rows, cols } = empty;
  let crossings = 0;
  if (r < rows - 1) {
    for (let cc = c + 1; cc < cols; cc++) {
      const ex = 2 * (r * cols + cc) + 1;
      if (empty.edgeA[ex] >= 0 && edges[ex] === E_ON) crossings++;
    }
  }
  return (crossings & 1) === 1 ? 'W' : 'B';
}

function pickWeightedCastleDir(cands, rand) {
  const weighted = cands.map((cd) => ({
    cd,
    w: (cd.len >= 2 ? 2 : 0.6) * (cd.n > 0 ? 2.5 : 1) * (0.5 + rand()),
  }));
  weighted.sort((a, b) => b.w - a.w);
  return weighted[0].cd;
}

/**
 * Extract Castle Wall tile colors and weighted arrow directions for `tilePts` on loop `edges`.
 * Returns `{ castleInit, tileCands }` or `null` if an exterior/all-gray tile has no valid arrow ray.
 */
export function extractCastleTilesFromLoop(empty, edges, tilePts, rand, {
  isAllGray = false, isAllWhite = false, isAllBlack = false, withCands = false,
} = {}) {
  const castleInit = [];
  const tileCands = withCands ? [] : null;
  for (const v of tilePts) {
    const isExt = isVoidExtAt(empty, v.r, v.c);
    const wall = wallAt(empty, edges, v.r, v.c);
    if ((isAllWhite && wall !== 'W') || (isAllBlack && wall !== 'B') || (isAllGray && isExt)) continue;
    const candDirs = candDirsFor(empty, edges, v.r, v.c, withCands);
    if (!candDirs.length) {
      if (isExt || isAllGray) return null;
      castleInit.push({ r: v.r, c: v.c, wall, dir: '', n: -1, isExt });
      if (tileCands) tileCands.push([]);
      continue;
    }
    const pick = pickWeightedCastleDir(candDirs, rand);
    castleInit.push({ r: v.r, c: v.c, wall, dir: pick.dir, n: pick.n, isExt });
    if (tileCands) tileCands.push(candDirs);
  }
  return { castleInit, tileCands };
}

/**
 * Sample non-clumping Castle Wall tile positions + a random shaped loop for Castle-hybrid generators.
 * Returns `{ empty, edges, castleInit }` or `null`.
 */
export function sampleCastleHybridTiles(rows, cols, rand, {
  minCastle, maxFrac = 0.18, baseFrac = 0.10, jitterFrac = 0.05,
  loopFill = 0.50, minLoopFrac = 0.45, name = 'ecw',
} = {}) {
  const N = rows * cols, fr = rows - 1, fc = cols - 1;
  const targetK = Math.max(5, Math.min(Math.floor(N * maxFrac), Math.round(N * (baseFrac + jitterFrac * rand()))));
  const maxBorder = Math.max(1, Math.floor(targetK * 0.28));
  let nBorder = 0;
  const grid = new Uint8Array(N);
  const cand = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) cand.push([r, c]);
  shuffle(cand, rand);
  const tilePts = [];
  for (const [r, c] of cand) {
    if (tilePts.length >= targetK) break;
    if ((r === 0 || r === rows - 1) && (c === 0 || c === cols - 1)) continue;
    const onB = isBorderCell(rows, cols, r, c);
    if (onB && nBorder >= maxBorder) continue;
    let orth = 0;
    for (let d = 0; d < 4; d++) {
      const nr = r + CW_DR[d], nc = c + CW_DC[d];
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && grid[nr * cols + nc]) orth++;
    }
    if (orth > 1) continue;
    grid[r * cols + c] = 1;
    if (onB) nBorder++;
    tilePts.push({ r, c });
  }
  if (tilePts.length < minCastle) return null;
  const empty = compile({ name, rows, cols, clues: [], voids: tilePts });
  const res = randomShapedLoop(empty, rand, {
    targetFill: loopFill + 0.16 * rand(),
    steps: Math.max(180, fr * fc * 26),
  });
  if (!res.valid || res.loopCells < Math.max(12, Math.floor(empty.activeCount * minLoopFrac))) return null;
  const ext = extractCastleTilesFromLoop(empty, res.edges, tilePts, rand);
  if (!ext || ext.castleInit.length < minCastle) return null;
  ext.castleInit.sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c));
  return { empty, edges: res.edges, castleInit: ext.castleInit };
}

function buildCastleGenConfig(opts) {
  const {
    rows, cols, style, layout = 'none', voids = null, maxTierIdx, effectiveMaxTier, targetTier,
    wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name, targetMix = null,
  } = opts;
  const isFull = style === 'castle-full';
  const isGray = style === 'castle-gray';
  const isAllGray = style === 'castle-allgray' || isGray;
  const isAllWhite = style === 'castle-allwhite';
  const isAllBlack = style === 'castle-allblack';
  const isSingleColor = isAllGray || isAllWhite || isAllBlack;
  const hasExplicitVoids = Boolean(voids && voids.length > 0);
  const isSwiss = style === 'castle-swiss' || hasExplicitVoids;
  const isMasyu = style === 'castle-masyu' || isGray;
  const isSlither = style === 'castle-slither';
  const isMidloop = style === 'castle-midloop';
  const isHybrid = isMasyu || isSlither || isMidloop;
  const symLayout = (!isSwiss && !isHybrid && !isFull && (layout === 'rot180' || layout === 'mirror' || layout === 'transpose'))
    ? layout
    : null;
  if (layout && layout !== 'none' && !symLayout) return null;
  if (symLayout === 'transpose' && rows !== cols) return null;

  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1;
  const minCastle = isHybrid || isFull
    ? (N >= 64 ? Math.max(4, Math.floor(N * 0.06)) : 3)
    : Math.max(4, Math.floor(N * 0.10));

  return {
    rows, cols, N, fr, fc, style, voids, name, targetMix,
    isFull, isGray, isAllGray, isAllWhite, isAllBlack, isSingleColor,
    hasExplicitVoids, isSwiss, isMasyu, isSlither, isMidloop, isHybrid,
    symLayout,
    symPt: (r, c) => (
      symLayout === 'rot180' ? [rows - 1 - r, cols - 1 - c]
        : symLayout === 'mirror' ? [r, cols - 1 - c]
          : [c, r]
    ),
    symDir: (d) => (
      symLayout === 'rot180' ? (d ^ 2)
        : symLayout === 'mirror' ? ((d & 1) ? (d ^ 2) : d)
          : [3, 2, 1, 0][d]
    ),
    pruneNodeCap: N >= 144 ? 8000 : N >= 100 ? 15000 : 25000,
    maxTierIdx, effectiveMaxTier, targetTier, wantUnsolved, allowUnsolved,
    beginnerOnly, mediumOnly, stripMode, verifyMaxNodes,
    isWithin: (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier),
    fastUpto: beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD,
    deepStrip: stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert',
    minClues: isMasyu ? (N >= 64 ? 4 : 3) : 0,
    minSlither: isSlither ? (N >= 64 ? 5 : 4) : 0,
    minMid: isMidloop ? (N >= 64 ? 5 : 4) : 0,
    minCastle,
    minNumFloor: Math.max(2, Math.floor(minCastle * 0.6)),
    reqQuadFill: (!isFull && !isSwiss && rows >= 10 && cols >= 10) ? 0.30
      : (!isFull && !isSwiss && rows >= 8 && cols >= 8) ? 0.24 : 0,
    reqQuadItems: (!isSwiss && rows >= 10 && cols >= 10) ? 2 : (!isSwiss && rows >= 7 && cols >= 7 ? 1 : 0),
  };
}

function sampleCastlePositions(cfg, rand, blockedSet = null) {
  const { rows, cols, N, isAllGray, isAllWhite, isAllBlack, isHybrid, isFull, isSwiss, beginnerOnly } = cfg;
  const baseFrac = (isAllGray || isAllWhite || isAllBlack) ? (0.20 + 0.06 * rand())
    : beginnerOnly && !isHybrid && !isFull && N >= 144 ? (0.21 + 0.06 * rand())
      : beginnerOnly && !isHybrid && !isFull && N >= 100 ? (0.20 + 0.06 * rand())
        : !isHybrid && !isFull && N >= 100 ? (0.165 + 0.055 * rand())
          : (0.17 + 0.06 * rand());
  const maxFrac = !isHybrid && !isFull && N >= 100
    ? (beginnerOnly ? (N >= 144 ? 0.29 : 0.28) : 0.26)
    : 0.28;
  const targetK = isHybrid || isFull
    ? Math.max(5, Math.min(Math.floor(N * 0.20), Math.round(N * (0.11 + 0.05 * rand()))))
    : Math.max(6, Math.min(Math.floor(N * maxFrac), Math.round(N * baseFrac)));
  const maxBorder = (isAllGray || isAllWhite) ? 0 : Math.max(1, Math.floor(targetK * 0.28));
  let nBorder = 0;
  const grid = new Uint8Array(N);
  if (blockedSet) for (const u of blockedSet) grid[u] = 2;
  const pts = [];
  const cand = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) cand.push([r, c]);
  shuffle(cand, rand);

  const orthNeighbors = (r, c) => {
    let orth = 0;
    for (let d = 0; d < 4; d++) {
      const nr = r + CW_DR[d], nc = c + CW_DC[d];
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && grid[nr * cols + nc]) orth++;
    }
    return orth;
  };

  const canPlace = (r, c, maxOrth = 1) => {
    if (grid[r * cols + c]) return false;
    const onB = isBorderCell(rows, cols, r, c);
    if (onB && nBorder >= maxBorder) return false;
    // Avoid 2x2 solid clumps and 3-cell blobs of blocked tiles
    let orth = 0;
    for (let d = 0; d < 4; d++) {
      const nr = r + CW_DR[d], nc = c + CW_DC[d];
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && grid[nr * cols + nc]) {
        orth++;
        if (orthNeighbors(nr, nc) >= 1) return false;
      }
    }
    if (orth > maxOrth) return false;
    // Don't place directly on board corners (useless 0-inside dead corners)
    if ((r === 0 || r === rows - 1) && (c === 0 || c === cols - 1)) return false;
    // On Hamilton cycle (fullBoard), never block a cell orthogonally adjacent to a board corner
    // (which would leave that corner with degree 1 -> 0 Hamiltonian cycles).
    if (isFull) {
      const onTopBot = r === 0 || r === rows - 1;
      const onLeftRight = c === 0 || c === cols - 1;
      if ((onTopBot && (c === 1 || c === cols - 2)) || (onLeftRight && (r === 1 || r === rows - 2))) return false;
    }
    return true;
  };

  if (isFull) {
    // Keep activeLight === activeDark by placing balanced pairs of light/dark tiles
    const lights = cand.filter(([r, c]) => ((r + c) & 1) === 0);
    const darks = cand.filter(([r, c]) => ((r + c) & 1) === 1);
    const needPairs = Math.max(2, targetK >> 1);
    if ((N & 1) === 1) {
      for (const [r, c] of lights) {
        if (canPlace(r, c)) {
          grid[r * cols + c] = 1;
          if (isBorderCell(rows, cols, r, c)) nBorder++;
          pts.push({ r, c });
          break;
        }
      }
    }
    let li = 0, di = 0;
    while (pts.length + 2 <= needPairs * 2 + (N & 1) && li < lights.length && di < darks.length) {
      while (li < lights.length && !canPlace(lights[li][0], lights[li][1])) li++;
      if (li >= lights.length) break;
      const [lr, lc] = lights[li++];
      grid[lr * cols + lc] = 1;
      const lb = isBorderCell(rows, cols, lr, lc);
      if (lb) nBorder++;
      let placedD = false;
      while (di < darks.length) {
        const [dr, dc] = darks[di++];
        if (canPlace(dr, dc)) {
          grid[dr * cols + dc] = 1;
          if (isBorderCell(rows, cols, dr, dc)) nBorder++;
          pts.push({ r: lr, c: lc }, { r: dr, c: dc });
          placedD = true;
          break;
        }
      }
      if (!placedD) { grid[lr * cols + lc] = 0; if (lb) nBorder--; break; }
    }
    return pts;
  }

  const pairProb = !isSwiss && N >= 64 ? (isHybrid ? 0.25 : 0.35) : 0;
  const dirOrd = [0, 1, 2, 3];
  for (const [r, c] of cand) {
    if (pts.length >= targetK) break;
    if (!canPlace(r, c)) continue;
    const wasIso = orthNeighbors(r, c) === 0;
    grid[r * cols + c] = 1;
    const onB = isBorderCell(rows, cols, r, c);
    if (onB) nBorder++;
    pts.push({ r, c });
    // Grow an interior 2-cell wall pair (domino) to shape corridors cleanly without scattered singletons
    if (pairProb > 0 && wasIso && !onB && pts.length < targetK && rand() < pairProb) {
      shuffle(dirOrd, rand);
      for (const d of dirOrd) {
        const nr = r + CW_DR[d], nc = c + CW_DC[d];
        if (nr <= 0 || nr >= rows - 1 || nc <= 0 || nc >= cols - 1) continue;
        if (grid[nr * cols + nc]) continue;
        if (orthNeighbors(nr, nc) !== 1) continue;
        grid[nr * cols + nc] = 1;
        pts.push({ r: nr, c: nc });
        break;
      }
    }
  }
  return pts;
}

function passesLoopBalance(empty, edges, reqQuadFill) {
  const { rows, cols, N } = empty;
  const used = new Uint8Array(N);
  for (let x = 0; x < empty.numEdges; x++) {
    if (empty.edgeA[x] >= 0 && edges[x] === E_ON) { used[empty.edgeA[x]] = 1; used[empty.edgeB[x]] = 1; }
  }
  let topHit = 0, botHit = 0, leftHit = 0, rightHit = 0;
  for (let c = 0; c < cols; c++) { if (used[c]) topHit = 1; if (used[(rows - 1) * cols + c]) botHit = 1; }
  for (let r = 0; r < rows; r++) { if (used[r * cols]) leftHit = 1; if (used[r * cols + cols - 1]) rightHit = 1; }
  const emptyBorders = 4 - (topHit + botHit + leftHit + rightHit);
  if (emptyBorders > (N <= 36 ? 1 : 0)) return false;
  if (reqQuadFill > 0) {
    const mr = rows >> 1, mc = cols >> 1;
    const qAct = [0, 0, 0, 0], qUse = [0, 0, 0, 0];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const u = r * cols + c;
        if (empty.isVoid[u]) continue;
        const qi = (r >= mr ? 2 : 0) + (c >= mc ? 1 : 0);
        qAct[qi]++;
        if (used[u]) qUse[qi]++;
      }
    }
    let minQF = 1;
    for (let qi = 0; qi < 4; qi++) if (qAct[qi] > 0) minQF = Math.min(minQF, qUse[qi] / qAct[qi]);
    if (minQF < reqQuadFill) return false;
  }
  return true;
}

function sampleSymCastleGeometry(cfg, rand) {
  const { rows, cols, N, fr, fc, symLayout, symPt, reqQuadFill, isAllGray, isAllWhite, minCastle } = cfg;
  const res = randomSymmetricLoop(rows, cols, rand, symLayout, {
    targetFill: 0.52 + 0.16 * rand(),
    steps: Math.max(200, fr * fc * 28),
  });
  if (!res || res.loopCells < Math.max(12, Math.floor(N * 0.48)) || res.emptyBorders > (N <= 36 ? 1 : 0)) return null;
  if (reqQuadFill > 0 && res.minQuadFill < reqQuadFill) return null;
  const edges = res.edges;
  const used = new Uint8Array(N);
  for (let x = 0; x < edges.length; x++) {
    if (edges[x] === E_ON) {
      const cell = x >> 1;
      used[cell] = 1;
      used[(x & 1) === 0 ? cell + 1 : cell + cols] = 1;
    }
  }
  const orbits = [];
  const seenU = new Uint8Array(N);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const u = r * cols + c;
      if (seenU[u] || used[u]) continue;
      const [sr, sc] = symPt(r, c);
      const su = sr * cols + sc;
      seenU[u] = 1; seenU[su] = 1;
      if (used[su]) continue;
      orbits.push(u === su ? [[r, c]] : [[r, c], [sr, sc]]);
    }
  }
  shuffle(orbits, rand);
  const targetK = Math.max(6, Math.min(Math.floor(N * 0.28), Math.round(N * (0.18 + 0.06 * rand()))));
  const maxBorder = (isAllGray || isAllWhite) ? 0 : Math.max(2, Math.floor(targetK * 0.28));
  let nBorder = 0;
  const grid = new Uint8Array(N);
  const tilePts = [];
  for (const orb of orbits) {
    if (tilePts.length >= targetK) break;
    const addB = orb.reduce((s, [r, c]) => s + (isBorderCell(rows, cols, r, c) ? 1 : 0), 0);
    if (nBorder + addB > maxBorder) continue;
    let ok = true;
    for (const [r, c] of orb) {
      if ((r === 0 || r === rows - 1) && (c === 0 || c === cols - 1)) { ok = false; break; }
      let orth = 0;
      for (let d = 0; d < 4; d++) {
        const nr = r + CW_DR[d], nc = c + CW_DC[d];
        if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && grid[nr * cols + nc]) orth++;
      }
      if (orth > 1) { ok = false; break; }
    }
    if (!ok) continue;
    for (const [r, c] of orb) grid[r * cols + c] = 1;
    nBorder += addB;
    for (const [r, c] of orb) tilePts.push({ r, c });
  }
  if (tilePts.length < Math.max(4, minCastle)) return null;
  const empty = compile({ name: 'ecw', rows, cols, clues: [], voids: tilePts });
  return { tilePts, empty, edges };
}

function sampleMonoColorCastleGeometry(cfg, rand) {
  const { rows, cols, N, fr, fc, isAllWhite, isAllBlack, reqQuadFill, minCastle } = cfg;
  // Sample the loop first so we pick ONLY off-loop vertices with the desired Inside ('W') or Outside ('B') parity.
  // All-White needs a higher interior fill so the loop hugs the outer border (no black outside tiles exist to pin dents).
  const res = randomLoop(rows, cols, rand, {
    targetFill: isAllWhite ? (0.68 + 0.18 * rand()) : (0.38 + 0.14 * rand()),
    steps: Math.max(200, fr * fc * 28),
  });
  if (res.loopCells < Math.max(12, Math.floor(N * (isAllBlack ? 0.40 : 0.46))) || res.emptyBorders > (N <= 36 ? 1 : 0)) return null;
  if (reqQuadFill > 0 && res.minQuadFill < (isAllBlack ? 0.18 : reqQuadFill)) return null;
  const edges = res.edges;
  const used = new Uint8Array(N);
  for (let x = 0; x < edges.length; x++) {
    if (edges[x] === E_ON) {
      const cell = x >> 1;
      used[cell] = 1;
      used[(x & 1) === 0 ? cell + 1 : cell + cols] = 1;
    }
  }
  const wantWall = isAllWhite ? 'W' : 'B';
  const cand = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const u = r * cols + c;
      if (used[u]) continue;
      if ((r === 0 || r === rows - 1) && (c === 0 || c === cols - 1)) continue;
      if (isAllWhite && isBorderCell(rows, cols, r, c)) continue;
      let cr = 0;
      if (r < rows - 1) {
        for (let cc = c + 1; cc < cols; cc++) {
          if (edges[2 * (r * cols + cc) + 1] === E_ON) cr++;
        }
      }
      if (((cr & 1) === 1 ? 'W' : 'B') === wantWall) cand.push([r, c]);
    }
  }
  shuffle(cand, rand);
  const targetK = Math.max(6, Math.min(Math.floor(N * (isAllWhite ? 0.36 : 0.32)), Math.round(N * (0.24 + 0.08 * rand()))));
  const maxBorder = isAllWhite ? 0 : Math.max(2, Math.floor(targetK * 0.50));
  let nBorder = 0;
  const grid = new Uint8Array(N);
  const tilePts = [];
  const maxOrth = isAllWhite && N >= 64 ? 2 : 1;
  for (const [r, c] of cand) {
    if (tilePts.length >= targetK) break;
    const onB = isBorderCell(rows, cols, r, c);
    if (onB && nBorder >= maxBorder) continue;
    let orth = 0;
    for (let d = 0; d < 4; d++) {
      const nr = r + CW_DR[d], nc = c + CW_DC[d];
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && grid[nr * cols + nc]) orth++;
    }
    if (orth > maxOrth) continue;
    grid[r * cols + c] = 1;
    if (onB) nBorder++;
    tilePts.push({ r, c });
  }
  if (tilePts.length < Math.max(4, minCastle)) return null;
  const empty = compile({ name: 'ecw', rows, cols, clues: [], voids: tilePts });
  return { tilePts, empty, edges };
}

function sampleGeneralCastleGeometry(cfg, rand, useVoids, plainVoidSet) {
  const { rows, cols, N, fr, fc, isFull, isSwiss, reqQuadFill, minCastle } = cfg;
  const tilePts = sampleCastlePositions(cfg, rand, plainVoidSet);
  if (tilePts.length < Math.max(4, minCastle)) return null;
  const empty = compile({
    name: 'ecw', rows, cols, clues: [], voids: useVoids.length ? useVoids.concat(tilePts) : tilePts,
    ...(isFull ? { fullBoard: true } : {}),
  });
  if (isFull && empty.activeLight !== empty.activeDark) return null;

  let edges;
  if (isFull) {
    const sample = solve(empty, { limit: 1, maxNodes: 4000, rng: rand });
    if (sample.count === 0) return null;
    edges = sample.solutions[0].e;
  } else {
    const res = randomShapedLoop(empty, rand, {
      targetFill: 0.54 + 0.16 * rand(),
      steps: Math.max(200, fr * fc * 28),
    });
    const minLoop = isSwiss ? Math.max(10, Math.floor(empty.activeCount * 0.48)) : Math.max(12, Math.floor(N * 0.48));
    if (!res.valid || res.loopCells < minLoop) return null;
    edges = res.edges;
    if (!isSwiss && !passesLoopBalance(empty, edges, reqQuadFill)) return null;
  }
  return { tilePts, empty, edges };
}

function assignInitialCastleArrows(cfg, empty, edges, tilePts, rand) {
  const { cols, N, symLayout, symPt, symDir, isAllGray, isAllWhite, isAllBlack, minCastle } = cfg;
  const castleInit = [];
  const tileCands = [];

  if (symLayout) {
    const donePt = new Uint8Array(N);
    for (const v of tilePts) {
      const u = v.r * cols + v.c;
      if (donePt[u]) continue;
      const [sr, sc] = symPt(v.r, v.c);
      const su = sr * cols + sc;
      donePt[u] = 1; donePt[su] = 1;
      const isExt = isVoidExtAt(empty, v.r, v.c);
      if ((isAllGray || isAllWhite) && isExt) continue;
      const wall = isAllGray ? 'G' : wallAt(empty, edges, v.r, v.c);
      if ((isAllWhite && wall !== 'W') || (isAllBlack && wall !== 'B')) continue;
      const cands0 = candDirsFor(empty, edges, v.r, v.c, true);
      if (u === su) {
        // Fixed-point tile: only directions fixed by symDir(d) === d preserve symmetry
        const fixedCands = cands0.filter((cd) => symDir(cd.d) === cd.d);
        if (fixedCands.length) {
          const pick = pickWeightedCastleDir(fixedCands, rand);
          castleInit.push({ r: v.r, c: v.c, wall, dir: pick.dir, n: pick.n, isExt });
          tileCands.push(fixedCands);
        } else if (!isExt && !isAllGray) {
          castleInit.push({ r: v.r, c: v.c, wall, dir: '', n: -1, isExt });
          tileCands.push([]);
        } else {
          return null;
        }
      } else {
        const cands1 = candDirsFor(empty, edges, sr, sc, true);
        const c1ByD = new Map(cands1.map((cd) => [cd.d, cd]));
        const valid0 = cands0.filter((cd) => c1ByD.has(symDir(cd.d)));
        if (!valid0.length) {
          if (isExt || isAllGray) return null;
          castleInit.push({ r: v.r, c: v.c, wall, dir: '', n: -1, isExt });
          tileCands.push([]);
          castleInit.push({ r: sr, c: sc, wall, dir: '', n: -1, isExt });
          tileCands.push([]);
        } else {
          const p0 = pickWeightedCastleDir(valid0, rand);
          const p1 = c1ByD.get(symDir(p0.d));
          castleInit.push({ r: v.r, c: v.c, wall, dir: p0.dir, n: p0.n, isExt });
          tileCands.push(valid0);
          castleInit.push({ r: sr, c: sc, wall, dir: p1.dir, n: p1.n, isExt });
          tileCands.push(valid0.map((cd) => c1ByD.get(symDir(cd.d))));
        }
      }
    }
  } else {
    for (const v of tilePts) {
      const isExt = isVoidExtAt(empty, v.r, v.c);
      if ((isAllGray || isAllWhite) && isExt) continue;
      const wall = isAllGray ? 'G' : wallAt(empty, edges, v.r, v.c);
      if ((isAllWhite && wall !== 'W') || (isAllBlack && wall !== 'B')) continue;
      const candDirs = candDirsFor(empty, edges, v.r, v.c, true);
      if (!candDirs.length) {
        if (isExt || isAllGray) return null;
        castleInit.push({ r: v.r, c: v.c, wall, dir: '', n: -1, isExt });
        tileCands.push([]);
        continue;
      }
      const pick = pickWeightedCastleDir(candDirs, rand);
      castleInit.push({ r: v.r, c: v.c, wall, dir: pick.dir, n: pick.n, isExt });
      tileCands.push(candDirs);
    }
  }

  // Keep castleInit and tileCands in canonical cell order together
  const zipped = castleInit.map((cw, idx) => ({ cw, cands: tileCands[idx] }))
    .sort((a, b) => (a.cw.r * cols + a.cw.c) - (b.cw.r * cols + b.cw.c));
  castleInit.length = 0;
  tileCands.length = 0;
  for (const z of zipped) { castleInit.push(z.cw); tileCands.push(z.cands); }
  if (castleInit.length < Math.max(4, minCastle)) return null;
  return { castleInit, tileCands };
}

function buildCastleOrbits(cfg, castleInit) {
  const { cols, symLayout, symPt } = cfg;
  const cwPartner = new Int16Array(castleInit.length).fill(-1);
  const cwOrbits = [];
  if (!symLayout) {
    for (let i = 0; i < castleInit.length; i++) cwOrbits.push([i]);
    return { cwPartner, cwOrbits };
  }
  const byCell = new Map();
  for (let i = 0; i < castleInit.length; i++) byCell.set(castleInit[i].r * cols + castleInit[i].c, i);
  const seenI = new Uint8Array(castleInit.length);
  for (let i = 0; i < castleInit.length; i++) {
    if (seenI[i]) continue;
    const [sr, sc] = symPt(castleInit[i].r, castleInit[i].c);
    const j = byCell.get(sr * cols + sc);
    if (j === undefined || j === i) {
      seenI[i] = 1;
      cwOrbits.push([i]);
    } else {
      seenI[i] = 1; seenI[j] = 1;
      cwPartner[i] = j; cwPartner[j] = i;
      cwOrbits.push([i, j]);
    }
  }
  return { cwPartner, cwOrbits };
}

function initCastleHybridClues(cfg, empty, edges) {
  const { rows, cols, fc, isMasyu, isGray, isSlither, isMidloop, minClues, minSlither, minMid } = cfg;
  let cluesInit = [], slitherInit = [], midInit = [];
  let clWhiteSet = null;
  if (isMasyu) {
    const { whites, blacks } = allowedClues(rows, cols, edges, empty);
    if (isGray) clWhiteSet = new Set(whites.map((c) => c.r * cols + c.c));
    cluesInit = isGray ? whites.concat(blacks).map(({ r, c }) => ({ r, c, t: 'G' })) : whites.concat(blacks);
    if (cluesInit.length < Math.max(4, minClues)) return null;
    cluesInit.sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c));
  } else if (isSlither) {
    slitherInit = allowedSlither(rows, cols, edges, empty);
    if (slitherInit.length < Math.max(4, minSlither)) return null;
    slitherInit.sort((a, b) => (a.r * fc + a.c) - (b.r * fc + b.c));
  } else if (isMidloop) {
    midInit = allowedMidloop(rows, cols, edges, empty);
    if (midInit.length < Math.max(4, minMid)) return null;
  }
  return { cluesInit, slitherInit, midInit, clWhiteSet };
}

const toRawCastle = (list) => list.map(({ r, c, wall, dir, n }) => ({ r, c, wall, dir, n }));

function repointCastleArrows(cfg, compileC, edges, castleInit, tileCands, cwPartner, cluesInit, slitherInit, midInit, rand, deadline) {
  const { beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, symLayout, symDir } = cfg;
  let P0 = compileC(toRawCastle(castleInit), cluesInit, slitherInit, midInit);
  let baseTight = false, p0FastOk = false, provedSol = null;
  if (beginnerOnly) {
    const rBeg = solvedByRules(P0, BEGINNER_UPTO);
    if (!rBeg.solved) return null;
    return { P0, baseTight: false, p0FastOk: true, provedSol: rBeg.state };
  }

  baseTight = solvedByPropagate(P0);
  if (baseTight) {
    p0FastOk = true;
  } else {
    const rFast = solvedByRules(P0, fastUpto);
    if (rFast.solved) { p0FastOk = true; provedSol = rFast.state; }
  }
  if (p0FastOk) return { P0, baseTight, p0FastOk, provedSol };

  // Counterexample-guided arrow re-pointing (up to 6 rounds): if P0 has a 2nd solution,
  // flip arrows on tiles (or symmetric orbits) whose alternate direction separates our target loop.
  let ex = solve(P0, { limit: 2, maxNodes: pruneNodeCap });
  for (let round = 0; round < 6 && !ex.exceeded && ex.count === 2 && Date.now() < deadline; round++) {
    let alt = ex.solutions[0].e;
    let same = true;
    for (let x = 0; x < P0.numEdges; x++) {
      if (P0.edgeA[x] >= 0 && (alt[x] === E_ON) !== (edges[x] === E_ON)) { same = false; break; }
    }
    if (same) alt = ex.solutions[1].e;
    const flips = [];
    for (let idx = 0; idx < castleInit.length; idx++) {
      const cw = castleInit[idx];
      const cands = tileCands[idx];
      if (cands.length <= 1) continue;
      for (const cd of cands) {
        if (cd.dir === cw.dir) continue;
        let altCnt = 0;
        for (let j = 0; j < cd.rayEs.length; j++) if (alt[cd.rayEs[j]] === E_ON) altCnt++;
        if (altCnt !== cd.n) flips.push({ idx, cd, delta: Math.abs(altCnt - cd.n) });
      }
    }
    if (!flips.length) break;
    shuffle(flips, rand);
    flips.sort((a, b) => b.delta - a.delta);
    const pick = flips[0];
    castleInit[pick.idx].dir = pick.cd.dir;
    castleInit[pick.idx].n = pick.cd.n;
    const pIdx = cwPartner[pick.idx];
    if (symLayout && pIdx >= 0) {
      const sd = symDir(pick.cd.d);
      const pCd = tileCands[pIdx].find((c) => c.d === sd);
      if (pCd) { castleInit[pIdx].dir = pCd.dir; castleInit[pIdx].n = pCd.n; }
    }
    P0 = compileC(toRawCastle(castleInit), cluesInit, slitherInit, midInit);
    if (solvedByPropagate(P0)) { baseTight = true; p0FastOk = true; break; }
    ex = solve(P0, { limit: 2, maxNodes: pruneNodeCap });
  }
  if (!p0FastOk) {
    if (ex.exceeded || ex.count !== 1) return null;
    provedSol = ex.solutions[0];
    if (mediumOnly) {
      const r0 = rate(P0);
      if (!r0.solved || TIERS.indexOf(r0.tier) > 1) return null;
    }
  }
  return { P0, baseTight, p0FastOk, provedSol };
}

function createCastleStripper(cfg, compileC, castleInit, cwOrbits, cluesInit, slitherInit, midInit, clWhiteSet, rand) {
  const {
    cols, N, isFull, isSingleColor, isAllGray, isAllWhite, isAllBlack, isMasyu, isGray, isHybrid,
    minCastle, minNumFloor, minClues, minSlither, minMid, targetMix,
  } = cfg;
  const cwState = castleInit.map((cw) => ({ ...cw, active: true }));
  const clAct = new Uint8Array(cluesInit.length).fill(1);
  const slAct = new Uint8Array(slitherInit.length).fill(1);
  const mlAct = new Uint8Array(midInit.length).fill(1);
  let nCw = cwState.length, nCl = cluesInit.length, nSl = slitherInit.length, nMl = midInit.length;
  let nWAct = cwState.filter((c) => c.wall === 'W').length;
  let nBAct = cwState.filter((c) => c.wall === 'B').length;
  let nGAct = cwState.filter((c) => c.wall === 'G').length;
  let nNumAct = cwState.filter((c) => c.dir).length;
  const isClW = (cl) => (isGray ? clWhiteSet.has(cl.r * cols + cl.c) : cl.t === 'W');
  let nClW = isMasyu ? cluesInit.filter(isClW).length : 0;
  let nClB = isMasyu ? cluesInit.length - nClW : 0;

  const extract = () => ({
    castle: cwState.filter((c) => c.active).map(({ r, c, wall, dir, n }) => ({ r, c, wall, dir, n })),
    clues: cluesInit.filter((_, i) => clAct[i]),
    slither: slitherInit.filter((_, i) => slAct[i]),
    midloop: midInit.filter((_, i) => mlAct[i]),
  });

  const buildActions = (pass2 = false, dropsOnly = false) => {
    const acts = [];
    for (const idxs of cwOrbits) {
      const cw = cwState[idxs[0]];
      if (!cw.active) continue;
      if (!isFull) acts.push({ kind: 'dropCw', idxs });
      if (dropsOnly) continue;
      if (!isSingleColor && cw.wall !== 'G' && cw.dir && !cw.isExt) {
        if (rand() < 0.30) acts.push({ kind: 'grayCw', idxs });
        if (!pass2 || N < 144 || isHybrid || isFull || rand() < 0.50) acts.push({ kind: 'bareCw', idxs });
      } else if ((isAllWhite || isAllBlack) && cw.dir && !cw.isExt) {
        if (!pass2 || N < 144 || isHybrid || isFull || rand() < 0.50) acts.push({ kind: 'bareCw', idxs });
      }
    }
    for (let i = 0; i < cluesInit.length; i++) if (clAct[i]) acts.push({ kind: 'dropCl', i });
    for (let i = 0; i < slitherInit.length; i++) if (slAct[i]) acts.push({ kind: 'dropSl', i });
    for (let i = 0; i < midInit.length; i++) if (mlAct[i]) acts.push({ kind: 'dropMl', i });
    if (targetMix) {
      return orderUnitsByMix(acts, (a) => (isHybrid
        ? (a.kind.endsWith('Cw') ? 'Cw' : 'Sec')
        : (a.kind === 'dropCw' ? cwState[a.idxs[0]].wall : '_')), targetMix, rand);
    }
    if (isHybrid) {
      // Strip secondary clues slightly earlier so Castle Wall stays prominent
      const keyed = acts.map((a) => ({ a, k: (a.kind.endsWith('Cw') ? (a.kind === 'dropCw' ? 0.15 : 0.30) : 0) + rand() }));
      keyed.sort((x, y) => x.k - y.k);
      return keyed.map((x) => x.a);
    }
    if (pass2) {
      // Mildly favor dropping whole redundant tiles before bare/gray tweaks in exact Pass 2
      const keyed = acts.map((a) => ({ a, k: (a.kind === 'dropCw' ? 0 : 0.25) + rand() }));
      keyed.sort((x, y) => x.k - y.k);
      return keyed.map((x) => x.a);
    }
    return shuffle(acts, rand);
  };

  const canAct = (a) => {
    if (a.kind === 'dropCw') {
      if (isFull) return false;
      const len = a.idxs.length;
      const cw = cwState[a.idxs[0]];
      if (!cw.active || nCw - len < minCastle) return false;
      const dropNum = a.idxs.reduce((s, idx) => s + (cwState[idx].dir ? 1 : 0), 0);
      if (nNumAct - dropNum < minNumFloor) return false;
      if (!isSingleColor) {
        const dropW = a.idxs.reduce((s, idx) => s + (cwState[idx].wall === 'W' ? 1 : 0), 0);
        const dropB = a.idxs.reduce((s, idx) => s + (cwState[idx].wall === 'B' ? 1 : 0), 0);
        if (nWAct - dropW < 1 || nBAct - dropB < 1) return false;
        if (cw.wall !== 'G' && nGAct > Math.max(1, Math.floor((nCw - len) * 0.25))) return false;
        if (isHybrid && cw.wall !== 'G' && (nWAct + nBAct - dropW - dropB) < Math.max(2, Math.ceil((nCw - len) * 0.5))) {
          return false;
        }
      }
      return true;
    }
    if (a.kind === 'grayCw') {
      if (isSingleColor) return false;
      const len = a.idxs.length;
      const cw = cwState[a.idxs[0]];
      if (!cw.active || cw.wall === 'G' || cw.isExt || !cw.dir) return false;
      if (nGAct + len > Math.max(1, Math.floor(nCw * 0.25))) return false;
      if (cw.wall === 'W' && nWAct - len < 1) return false;
      if (cw.wall === 'B' && nBAct - len < 1) return false;
      if ((isHybrid || isFull) && (nWAct + nBAct - len) < Math.max(2, Math.ceil(nCw * 0.5))) return false;
      return true;
    }
    if (a.kind === 'bareCw') {
      if (isAllGray) return false;
      const len = a.idxs.length;
      const cw = cwState[a.idxs[0]];
      return cw.active && cw.wall !== 'G' && !cw.isExt && Boolean(cw.dir) && nNumAct - len >= minNumFloor;
    }
    if (a.kind === 'dropCl') {
      if (!clAct[a.i] || nCl <= minClues) return false;
      if (isClW(cluesInit[a.i]) && nClW <= 1) return false;
      if (!isClW(cluesInit[a.i]) && nClB <= 1) return false;
      return true;
    }
    if (a.kind === 'dropSl') return slAct[a.i] && nSl > minSlither;
    if (a.kind === 'dropMl') return mlAct[a.i] && nMl > minMid;
    return false;
  };

  const applyAct = (a) => {
    if (a.kind === 'dropCw') {
      const saved = a.idxs.map((idx) => {
        const cw = cwState[idx];
        const w = cw.wall, hadDir = Boolean(cw.dir);
        cw.active = false; nCw--;
        if (w === 'W') nWAct--; else if (w === 'B') nBAct--; else nGAct--;
        if (hadDir) nNumAct--;
        return { idx, w, hadDir };
      });
      return () => {
        for (const { idx, w, hadDir } of saved) {
          cwState[idx].active = true; nCw++;
          if (w === 'W') nWAct++; else if (w === 'B') nBAct++; else nGAct++;
          if (hadDir) nNumAct++;
        }
      };
    }
    if (a.kind === 'grayCw') {
      const saved = a.idxs.map((idx) => {
        const prev = cwState[idx].wall;
        cwState[idx].wall = 'G';
        if (prev === 'W') nWAct--; else if (prev === 'B') nBAct--;
        nGAct++;
        return { idx, prev };
      });
      return () => {
        for (const { idx, prev } of saved) {
          cwState[idx].wall = prev;
          if (prev === 'W') nWAct++; else if (prev === 'B') nBAct++;
          nGAct--;
        }
      };
    }
    if (a.kind === 'bareCw') {
      const saved = a.idxs.map((idx) => {
        const pd = cwState[idx].dir, pn = cwState[idx].n;
        cwState[idx].dir = ''; cwState[idx].n = -1; nNumAct--;
        return { idx, pd, pn };
      });
      return () => {
        for (const { idx, pd, pn } of saved) {
          cwState[idx].dir = pd; cwState[idx].n = pn; nNumAct++;
        }
      };
    }
    if (a.kind === 'dropCl') {
      clAct[a.i] = 0; nCl--;
      const wFlag = isClW(cluesInit[a.i]);
      if (wFlag) nClW--; else nClB--;
      return () => {
        clAct[a.i] = 1; nCl++;
        if (wFlag) nClW++; else nClB++;
      };
    }
    if (a.kind === 'dropSl') { slAct[a.i] = 0; nSl--; return () => { slAct[a.i] = 1; nSl++; }; }
    if (a.kind === 'dropMl') { mlAct[a.i] = 0; nMl--; return () => { mlAct[a.i] = 1; nMl++; }; }
    return () => {};
  };

  const compileCurrent = () => {
    const cur = extract();
    return compileC(cur.castle, cur.clues, cur.slither, cur.midloop);
  };

  return {
    cwState,
    isClW,
    getNumAct: () => nNumAct,
    extract,
    buildActions,
    canAct,
    applyAct,
    compileCurrent,
  };
}

function passesCastleQualityGates(cfg, fin, isClW) {
  const {
    rows, cols, minCastle, minNumFloor, isSingleColor, isHybrid, isFull,
    isMasyu, isSlither, isMidloop, minClues, minSlither, minMid, reqQuadItems,
  } = cfg;
  if (fin.castle.length < minCastle) return null;
  const nNum = fin.castle.filter((c) => c.dir).length;
  const nZero = fin.castle.filter((c) => c.dir && c.n === 0).length;
  const nW = fin.castle.filter((c) => c.wall === 'W').length;
  const nB = fin.castle.filter((c) => c.wall === 'B').length;
  if (nNum < minNumFloor) return null;
  if (nZero > Math.max(2, Math.floor(nNum * 0.30))) return null;
  if (!isSingleColor && (nW < 1 || nB < 1)) return null;
  if (!isSingleColor && (isHybrid || isFull) && (nW + nB) < Math.max(2, Math.ceil(fin.castle.length * 0.5))) return null;
  if (isMasyu) {
    const mcW = fin.clues.filter(isClW).length;
    const mcB = fin.clues.length - mcW;
    if (fin.clues.length < minClues || mcW < 1 || mcB < 1) return null;
    const ratio = fin.castle.length / fin.clues.length;
    if (ratio < 0.45 || ratio > 2.2) return null;
  }
  if (isSlither) {
    if (fin.slither.length < minSlither || new Set(fin.slither.map((s) => s.n)).size < 2) return null;
    const ratio = fin.castle.length / fin.slither.length;
    if (ratio < 0.45 || ratio > 2.2) return null;
  }
  if (isMidloop) {
    if (fin.midloop.length < minMid) return null;
    const ratio = fin.castle.length / fin.midloop.length;
    if (ratio < 0.45 || ratio > 2.2) return null;
  }
  if (reqQuadItems > 0) {
    const mr = rows >> 1, mc = cols >> 1;
    const qCnt = [0, 0, 0, 0];
    for (const cw of fin.castle) qCnt[(cw.r >= mr ? 2 : 0) + (cw.c >= mc ? 1 : 0)]++;
    for (const cl of fin.clues) qCnt[(cl.r >= mr ? 2 : 0) + (cl.c >= mc ? 1 : 0)]++;
    for (const sc of fin.slither) qCnt[(sc.r >= mr ? 2 : 0) + (sc.c >= mc ? 1 : 0)]++;
    for (const md of fin.midloop) qCnt[(md.r >= mr ? 2 : 0) + (md.c >= mc ? 1 : 0)]++;
    if (Math.min(...qCnt) < reqQuadItems) return null;
  }
  return { nZero };
}

function stripRedundantCastleNumbers(cfg, compileC, stripper, cwOrbits, initP, fin, initRated, initProvedSol, nZero, rand, deadline) {
  const { cols, isAllGray, wantUnsolved, minNumFloor, pruneNodeCap, maxTierIdx, targetTier } = cfg;
  let P = initP, rated = initRated, provedSol = initProvedSol;
  if (isAllGray || wantUnsolved || !rated.solved || Date.now() >= deadline) {
    return { P, rated, provedSol };
  }
  const { cwState, getNumAct, applyAct, extract } = stripper;
  const curTierIdx = TIERS.indexOf(rated.tier);
  const extNow = new Set(P.castle.filter((c) => c.isExterior).map((c) => c.r * cols + c.c));
  const bareOrbits = [];
  for (const idxs of cwOrbits) {
    const cw = cwState[idxs[0]];
    if (!cw.active || cw.wall === 'G' || !cw.dir) continue;
    if (idxs.some((idx) => extNow.has(cwState[idx].r * cols + cwState[idx].c))) continue;
    bareOrbits.push(idxs);
  }
  if (!bareOrbits.length) return { P, rated, provedSol };

  shuffle(bareOrbits, rand);
  // Prefer stripping 0-arrows first so we reduce zero clues and respect the 30% zero cap
  bareOrbits.sort((a, b) => (cwState[a[0]].n === 0 ? 0 : 1) - (cwState[b[0]].n === 0 ? 0 : 1));
  let curZero = nZero;
  let needReRate = false;
  for (const idxs of bareOrbits) {
    if (Date.now() >= deadline) break;
    if (getNumAct() - idxs.length < minNumFloor) continue;
    const dropZero = idxs.reduce((s, idx) => s + (cwState[idx].n === 0 ? 1 : 0), 0);
    if (curZero - dropZero > Math.max(2, Math.floor((getNumAct() - idxs.length) * 0.30))) continue;
    const undo = applyAct({ kind: 'bareCw', idxs });
    const cur = extract();
    const altP = compileC(cur.castle, cur.clues, cur.slither, cur.midloop);
    let okBare = false;
    if (curTierIdx === 0) {
      const rb = solvedByRules(altP, BEGINNER_UPTO);
      if (rb.solved) { okBare = true; provedSol = rb.state; needReRate = true; }
    } else {
      const fastLimit = curTierIdx === 1 ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
      const rf = solvedByRules(altP, fastLimit);
      if (rf.solved) {
        okBare = true;
        provedSol = rf.state;
        needReRate = true;
      } else {
        const ex = solve(altP, { limit: 2, maxNodes: pruneNodeCap });
        if (!ex.exceeded && ex.count === 1) {
          const rr = rate(altP);
          if (rr.solved && TIERS.indexOf(rr.tier) <= curTierIdx && (!targetTier || rr.tier === targetTier)) {
            okBare = true;
            rated = rr;
            provedSol = ex.solutions[0];
            needReRate = false;
          }
        }
      }
    }
    if (okBare) {
      curZero -= dropZero;
      P = altP;
      fin.castle = cur.castle;
    } else {
      undo();
    }
  }
  if (needReRate) {
    const rr = rate(P);
    if (!rr.solved || TIERS.indexOf(rr.tier) > maxTierIdx || (targetTier && rr.tier !== targetTier)) return null;
    rated = rr;
  }
  return { P, rated, provedSol };
}

/**
 * Generate one verified, rated Castle Wall or Castle Wall hybrid puzzle:
 *   - 'castle'          pure Castle Wall (White=Inside, Black=Outside, Gray=Either + directional segment counts; supports `layout`: 'rot180'|'mirror'|'transpose')
 *   - 'castle-allgray'  pure Castle Wall with interior Gray numbered tiles only (no Inside/Outside wall colors)
 *   - 'castle-allwhite' pure Castle Wall with White (Inside) tiles only
 *   - 'castle-allblack' pure Castle Wall with Black (Outside) tiles only
 *   - 'castle-swiss'    Castle Wall on a Swiss cheese cutout board (plain interior cutout holes + Castle Wall tiles)
 *   - 'castle-masyu'    Castle Wall + Masyu hybrid (verified mutual necessity)
 *   - 'castle-gray'     All-gray Castle Wall arrows + All-gray Masyu circles hybrid (verified mutual necessity)
 *   - 'castle-slither'  Castle Wall + Slitherlink hybrid (verified mutual necessity)
 *   - 'castle-midloop'  Castle Wall + Mid-loop hybrid (verified mutual necessity)
 *   - 'castle-full'     Castle Wall + Hamilton cycle hybrid (verified full-board necessity)
 */
export function generateCastlePuzzle(opts) {
  const { rand, deadline, maxAttempts = Infinity } = opts;
  const cfg = buildCastleGenConfig(opts);
  if (!cfg) return null;
  const {
    rows, cols, N, isSwiss, hasExplicitVoids, voids, symLayout, isAllWhite, isAllBlack, isFull,
    name, beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, deepStrip, stripMode, targetTier,
    wantUnsolved, allowUnsolved, maxTierIdx, effectiveMaxTier, isWithin, verifyMaxNodes,
  } = cfg;

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const useVoids = isSwiss
      ? (hasExplicitVoids ? voids : swissCheeseVoids(rows, cols, rand))
      : [];
    if (isSwiss && !useVoids.length) continue;
    const plainVoidSet = useVoids.length ? new Set(useVoids.map((v) => v.r * cols + v.c)) : null;

    const geom = symLayout
      ? sampleSymCastleGeometry(cfg, rand)
      : (isAllWhite || isAllBlack)
        ? sampleMonoColorCastleGeometry(cfg, rand)
        : sampleGeneralCastleGeometry(cfg, rand, useVoids, plainVoidSet);
    if (!geom) continue;
    const { tilePts, empty, edges } = geom;

    const assigned = assignInitialCastleArrows(cfg, empty, edges, tilePts, rand);
    if (!assigned) continue;
    const { castleInit, tileCands } = assigned;
    const { cwPartner, cwOrbits } = buildCastleOrbits(cfg, castleInit);

    const hybridClues = initCastleHybridClues(cfg, empty, edges);
    if (!hybridClues) continue;
    const { cluesInit, slitherInit, midInit, clWhiteSet } = hybridClues;

    const compileC = (castle, clues, slither, midloop, extra = {}) => compile({
      name, rows, cols, clues,
      ...(castle.length ? { castle } : {}),
      ...(useVoids.length ? { voids: useVoids } : {}),
      ...(slither.length ? { slither } : {}),
      ...(midloop.length ? { midloop } : {}),
      ...(isFull ? { fullBoard: true } : {}),
      ...extra,
    });

    const repoint = repointCastleArrows(
      cfg, compileC, edges, castleInit, tileCands, cwPartner, cluesInit, slitherInit, midInit, rand, deadline,
    );
    if (!repoint) continue;
    const { baseTight, p0FastOk } = repoint;
    let { provedSol } = repoint;

    const stripper = createCastleStripper(cfg, compileC, castleInit, cwOrbits, cluesInit, slitherInit, midInit, clWhiteSet, rand);
    const { extract, buildActions, canAct, applyAct, compileCurrent, isClW } = stripper;

    if (baseTight && !beginnerOnly) {
      ({ provedSol } = pruneRulePass(buildActions(), {
        deadline, canAct, applyAct, compileCurrent, mode: 'propagate', initProvedSol: provedSol,
      }));
    }
    if (p0FastOk) {
      ({ provedSol } = pruneRulePass(buildActions(), {
        deadline, canAct, applyAct, compileCurrent, mode: 'rules', fastUpto, initProvedSol: provedSol,
      }));
    }

    const { cachedRated, provedSol: p2Sol, failed: pass2Failed } = pruneExactWithRollback({
      buildPass2Actions: () => buildActions(true, false),
      deadline, canAct, applyAct, compileCurrent, pruneNodeCap,
      maxStrips: (rem) => (N >= 144 ? (deepStrip ? 24 : 12)
        : deepStrip ? rem.length
          : (stripMode === 'medium' || targetTier === 'Medium') ? Math.max(4, Math.min(12, Math.ceil(rem.length * 0.40)))
            : Math.max(4, Math.min(14, Math.ceil(rem.length * 0.55)))),
      maxTries: (rem) => (N >= 144 ? Math.min(rem.length, 50) : rem.length),
      wantUnsolved, isWithin, beginnerOnly, mediumOnly, effectiveMaxTier,
      mediumPolicy: 'capMed',
      capMedLimit: N >= 144 ? 8 : 6,
      capMedActions: () => buildActions(true, !isFull),
      checkK0: true,
      initProvedSol: provedSol,
    });
    provedSol = p2Sol;

    if (pass2Failed || Date.now() >= deadline) continue;
    const fin = extract();
    const gate = passesCastleQualityGates(cfg, fin, isClW);
    if (!gate) continue;

    let P = compileC(fin.castle, fin.clues, fin.slither, fin.midloop);
    if (hasInvalidCastleTile(P)) continue;

    let rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    const stripped = stripRedundantCastleNumbers(
      cfg, compileC, stripper, cwOrbits, P, fin, rated, provedSol, gate.nZero, rand, deadline,
    );
    if (!stripped) continue;
    ({ P, rated, provedSol } = stripped);

    const sol = verifyUniqueSolution(P, verifyMaxNodes, provedSol);
    if (!sol) continue;
    if (!checkHybridNecessity(P, rand)) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}
