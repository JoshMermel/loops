// Myopia (Arrows) & Myopia-hybrid puzzle generator (pure Node-side solution-first generator).
import { compile, solve, E_ON } from '../logic.js';
import { rate, solvedByRules, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  shuffle, randomLoop, randomSymmetricLoop, randomShapedLoop, swissCheeseVoids,
  allowedClues, allowedSlither, allowedMidloop,
  BEGINNER_UPTO, MEDIUM_UPTO,
  solvedByPropagate, hasSecondSolution, binarySearchMaxWithin, rateMatchesTarget,
  verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';
import { allowedCorral } from './corral.js';

export const MYOPIA_STYLES = new Set([
  'myopia', 'myopia-1arrow', 'myopia-ties', 'myopia-swiss',
  'myopia-masyu', 'myopia-slither', 'myopia-midloop', 'myopia-castle', 'myopia-corral', 'myopia-full',
]);

const pop4 = (m) => ((m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1));

/**
 * Compute every valid Myopia arrow clue `{ r, c, mask }` (non-empty closest-segment direction mask)
 * for loop `edges` on `rows x cols` (skipping exterior/void-hole faces when `empty` has voids).
 */
export function allowedMyopia(rows, cols, edges, empty = null) {
  const fr = rows - 1, fc = cols - 1;
  if (fr <= 0 || fc <= 0) return [];
  const faceExt = empty && empty.faceExterior ? empty.faceExterior : null;
  const faceHole = empty && empty.faceHoleId ? empty.faceHoleId : null;
  const edgeA = empty ? empty.edgeA : null;
  const isOn = (x) => (edgeA ? edgeA[x] >= 0 : true) && edges[x] === E_ON;
  const INF = 10000;
  const out = [];

  for (let r = 0; r < fr; r++) {
    for (let c = 0; c < fc; c++) {
      const f = r * fc + c;
      if (faceExt && faceExt[f]) continue;
      if (faceHole && faceHole[f] >= 0) continue;
      let minDist = INF;
      let mask = 0;
      const checkDir = (bit, dist) => {
        if (dist < minDist) { minDist = dist; mask = bit; }
        else if (dist === minDist && dist < INF) { mask |= bit; }
      };
      let dU = INF;
      for (let s = 0; s <= r; s++) {
        if (isOn(2 * ((r - s) * cols + c))) { dU = s + 1; break; }
      }
      checkDir(1, dU);
      let dR = INF;
      for (let s = 0; s < fc - c; s++) {
        if (isOn(2 * (r * cols + (c + 1 + s)) + 1)) { dR = s + 1; break; }
      }
      checkDir(2, dR);
      let dD = INF;
      for (let s = 0; s < fr - r; s++) {
        if (isOn(2 * ((r + 1 + s) * cols + c))) { dD = s + 1; break; }
      }
      checkDir(4, dD);
      let dL = INF;
      for (let s = 0; s <= c; s++) {
        if (isOn(2 * (r * cols + (c - s)) + 1)) { dL = s + 1; break; }
      }
      checkDir(8, dL);

      if (mask && minDist < INF) out.push({ r, c, mask, dist: minDist });
    }
  }
  return out;
}

/**
 * Generate one verified, human-rated Myopia puzzle — pure or hybrid:
 *   - 'myopia'          Pure Myopia
 *   - 'myopia-masyu'    Myopia + Masyu circles (verified mutual necessity)
 *   - 'myopia-slither'  Myopia + Slitherlink numbers on disjoint squares (verified mutual necessity)
 *   - 'myopia-midloop'  Myopia + Mid-loop dots (verified mutual necessity)
 *   - 'myopia-castle'   Myopia + Castle Wall tiles & arrows (verified mutual necessity)
 *   - 'myopia-corral'   Myopia + Corral sightline numbers on disjoint squares (verified mutual necessity)
 *   - 'myopia-full'     Myopia + Hamilton cycle (verified full-board necessity)
 */
export function generateMyopiaPuzzle({
  rows, cols, style = 'myopia', layout = 'none', voids = null, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name, minLoopCells,
}) {
  const isOneArrow = style === 'myopia-1arrow';
  const isTies = style === 'myopia-ties';
  const isSwiss = style === 'myopia-swiss' || Boolean(voids && voids.length);
  const isMasyu = style === 'myopia-masyu';
  const isSlither = style === 'myopia-slither';
  const isMidloop = style === 'myopia-midloop';
  const isCastle = style === 'myopia-castle';
  const isCorral = style === 'myopia-corral';
  const isFull = style === 'myopia-full';
  const isHybrid = isMasyu || isSlither || isMidloop || isCastle || isCorral;
  const symLayout = (!isHybrid && !isFull && !isSwiss && (layout === 'rot180' || layout === 'mirror')) ? layout : null;

  if (isFull && ((rows * cols) & 1)) return null;

  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1, F = fr * fc;
  const pruneNodeCap = N <= 64 ? 12000 : 25000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';

  const minMyopia = (isHybrid || isFull) ? 4 : 5;
  const minClues = isMasyu ? (N >= 64 ? 4 : 3) : 0;
  const minSlither = isSlither ? (F >= 49 ? 5 : 4) : 0;
  const minMid = isMidloop ? (N >= 64 ? 4 : 3) : 0;
  const minCastle = isCastle ? (N >= 64 ? 4 : 3) : 0;
  const minCorral = isCorral ? (F >= 49 ? 4 : 3) : 0;

  const kDR = [-1, 0, 1, 0], kDC = [0, 1, 0, -1], dirList = ['U', 'R', 'D', 'L'];
  const isBorderCell = (r, c) => r === 0 || r === rows - 1 || c === 0 || c === cols - 1;
  const baseEmpty = isFull ? compile({ name: 'emyf', rows, cols, clues: [], fullBoard: true }) : null;
  let activeVoids = [];

  const compileM = (myopia, clues = [], slither = [], midloop = [], castle = [], corral = [], extra = {}) => compile({
    name, rows, cols, clues, myopia,
    ...(slither.length ? { slither } : {}),
    ...(midloop.length ? { midloop } : {}),
    ...(castle.length ? { castle } : {}),
    ...(corral.length ? { corral } : {}),
    ...(activeVoids.length ? { voids: activeVoids } : {}),
    ...(isFull ? { fullBoard: true } : {}),
    ...extra,
  });

  const sortFace = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * fc + a.c) - (b.r * fc + b.c)) : list);
  const sortCell = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c)) : list);
  const dirOrd = (d) => (d === 'C' ? 0 : d === 'H' ? 1 : 2);
  const sortMid = (list) => (list.length > 1 ? list.slice().sort((a, b) => ((a.r * cols + a.c) * 3 + dirOrd(a.dir)) - ((b.r * cols + b.c) * 3 + dirOrd(b.dir))) : list);

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    let empty = baseEmpty;
    let edges = null;
    let castleInit = [];
    activeVoids = [];

    if (isSwiss) {
      const useVoids = (voids && voids.length) ? voids : swissCheeseVoids(rows, cols, rand);
      if (!useVoids.length) continue;
      activeVoids = useVoids;
      empty = compile({ name: 'emysw', rows, cols, clues: [], voids: useVoids });
      const res = randomShapedLoop(empty, rand, {
        targetFill: 0.42 + 0.16 * rand(),
        steps: Math.max(180, fr * fc * 26),
      });
      if (!res.valid || res.loopCells < Math.max(12, Math.floor(empty.activeCount * 0.42))) continue;
      edges = res.edges;
    } else if (isCastle) {
      const targetK = Math.max(5, Math.min(Math.floor(N * 0.16), Math.round(N * (0.09 + 0.05 * rand()))));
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
        const onB = isBorderCell(r, c);
        if (onB && nBorder >= maxBorder) continue;
        let orth = 0;
        for (let d = 0; d < 4; d++) {
          const nr = r + kDR[d], nc = c + kDC[d];
          if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && grid[nr * cols + nc]) orth++;
        }
        if (orth > 1) continue;
        grid[r * cols + c] = 1;
        if (onB) nBorder++;
        tilePts.push({ r, c });
      }
      if (tilePts.length < minCastle) continue;
      empty = compile({ name: 'emycw', rows, cols, clues: [], voids: tilePts });
      const res = randomShapedLoop(empty, rand, {
        targetFill: 0.48 + 0.16 * rand(),
        steps: Math.max(180, fr * fc * 26),
      });
      if (!res.valid || res.loopCells < Math.max(12, Math.floor(empty.activeCount * 0.44))) continue;
      edges = res.edges;
      const isVoidExtAt = (r, c) => {
        if (isBorderCell(r, c)) return true;
        for (const [dr, dc] of [[-1, -1], [-1, 0], [0, -1], [0, 0]]) {
          const rr = r + dr, cc = c + dc;
          if (rr >= 0 && rr < fr && cc >= 0 && cc < fc && empty.faceExterior && empty.faceExterior[rr * fc + cc]) return true;
        }
        return false;
      };
      let badTile = false;
      for (const v of tilePts) {
        const isExt = isVoidExtAt(v.r, v.c);
        let crossings = 0;
        if (v.r < rows - 1) {
          for (let cc = v.c + 1; cc < cols; cc++) {
            const ex = 2 * (v.r * cols + cc) + 1;
            if (empty.edgeA[ex] >= 0 && edges[ex] === E_ON) crossings++;
          }
        }
        const wall = (crossings & 1) === 1 ? 'W' : 'B';
        const cands = [];
        for (let d = 0; d < 4; d++) {
          let len = 0, cnt = 0, rr = v.r + kDR[d], cc = v.c + kDC[d];
          while (rr >= 0 && rr < rows && cc >= 0 && cc < cols) {
            const nr = rr + kDR[d], nc = cc + kDC[d];
            if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) break;
            const ex = empty.ed[(rr * cols + cc) * 4 + d];
            if (ex >= 0) { len++; if (edges[ex] === E_ON) cnt++; }
            rr = nr; cc = nc;
          }
          if (len >= 1) cands.push({ dir: dirList[d], n: cnt, len });
        }
        if (!cands.length) {
          if (isExt) { badTile = true; break; }
          castleInit.push({ r: v.r, c: v.c, wall, dir: '', n: -1, isExt });
        } else {
          const weighted = cands.map((cd) => ({ cd, w: (cd.len >= 2 ? 2 : 0.6) * (cd.n > 0 ? 2.5 : 1) * (0.5 + rand()) }));
          weighted.sort((a, b) => b.w - a.w);
          const pick = weighted[0].cd;
          castleInit.push({ r: v.r, c: v.c, wall, dir: pick.dir, n: pick.n, isExt });
        }
      }
      if (badTile || castleInit.length < minCastle) continue;
    } else if (isFull) {
      const sample = solve(empty, { limit: 1, maxNodes: 4000, rng: rand });
      if (sample.count === 0) continue;
      edges = sample.solutions[0].e;
    } else if (symLayout) {
      const res = randomSymmetricLoop(rows, cols, rand, symLayout, {
        targetFill: 0.38 + 0.16 * rand(),
        steps: Math.max(180, fr * fc * 26),
      });
      if (!res || res.loopCells < Math.max(12, Math.floor(N * 0.36))) continue;
      edges = res.edges;
    } else {
      const loop = randomLoop(rows, cols, rand, {
        minCells: minLoopCells,
        targetFill: isHybrid ? (0.42 + 0.16 * rand()) : (0.36 + 0.18 * rand()),
        steps: Math.max(180, fr * fc * 26),
      });
      if (!loop) continue;
      edges = loop.edges;
    }

    let myInit = allowedMyopia(rows, cols, edges, empty);
    if (isOneArrow) myInit = myInit.filter((my) => pop4(my.mask) === 1);
    else if (isTies) myInit = myInit.filter((my) => pop4(my.mask) >= 2);
    if (myInit.length < minMyopia) continue;

    let cluesInit = [], slitherInit = [], midInit = [], corralInit = [];
    if (isMasyu) {
      const { whites, blacks } = allowedClues(rows, cols, edges, empty);
      cluesInit = whites.concat(blacks);
      if (cluesInit.length < Math.max(4, minClues)) continue;
    } else if (isSlither) {
      const allSl = allowedSlither(rows, cols, edges, empty);
      const keepMy = [];
      const myFaceSet = new Set();
      for (const my of myInit) {
        if (rand() < 0.55) { keepMy.push(my); myFaceSet.add(my.r * fc + my.c); }
      }
      myInit = keepMy;
      slitherInit = allSl.filter((sc) => !myFaceSet.has(sc.r * fc + sc.c));
      if (myInit.length < minMyopia || slitherInit.length < Math.max(4, minSlither)) continue;
    } else if (isMidloop) {
      midInit = allowedMidloop(rows, cols, edges, empty);
      if (midInit.length < Math.max(4, minMid)) continue;
    } else if (isCorral) {
      const allKr = allowedCorral(rows, cols, edges, empty);
      const keepKr = [];
      const krFaceSet = new Set();
      for (const kr of allKr) {
        if (rand() < 0.62) { keepKr.push(kr); krFaceSet.add(kr.r * fc + kr.c); }
      }
      corralInit = keepKr;
      myInit = myInit.filter((my) => !krFaceSet.has(my.r * fc + my.c));
      if (myInit.length < minMyopia || corralInit.length < Math.max(4, minCorral)) continue;
    }

    // Build unified tagged clue pool so both families get pruned interleaved cleanly
    // (When symLayout is set, pair symmetric Myopia faces into atomic orbits so symmetry is preserved.)
    const items = [];
    if (symLayout) {
      const byFace = new Map();
      for (const x of myInit) byFace.set(x.r * fc + x.c, x);
      const seenF = new Set();
      for (const x of myInit) {
        const f = x.r * fc + x.c;
        if (seenF.has(f)) continue;
        const r2 = symLayout === 'rot180' ? fr - 1 - x.r : x.r;
        const c2 = fc - 1 - x.c;
        const f2 = r2 * fc + c2;
        seenF.add(f);
        if (f2 === f) {
          items.push({ kind: 'my', item: x, orbit: [x] });
        } else {
          const y = byFace.get(f2);
          if (!y) continue;
          seenF.add(f2);
          items.push({ kind: 'my', item: x, orbit: [x, y] });
        }
      }
    } else {
      for (const x of myInit) items.push({ kind: 'my', item: x });
    }
    for (const x of cluesInit) items.push({ kind: 'cl', item: x });
    for (const x of slitherInit) items.push({ kind: 'sl', item: x });
    for (const x of midInit) items.push({ kind: 'ml', item: x });
    for (const x of corralInit) items.push({ kind: 'kr', item: x });
    // Castle Wall tiles stay fixed as a small set (5..9 tiles); allow dropping arrow numbers on interior tiles or dropping excess tiles
    const cwKeep = castleInit.map((cw) => ({ r: cw.r, c: cw.c, wall: cw.wall, dir: cw.dir, n: cw.n, isExt: cw.isExt }));
    for (const cw of cwKeep) items.push({ kind: 'cw', item: cw });

    const extractFrom = (list, skipIdx = -1) => {
      const my = [], cl = [], sl = [], ml = [], cw = [], kr = [];
      for (let i = 0; i < list.length; i++) {
        if (i === skipIdx) continue;
        const it = list[i];
        if (it.kind === 'my') {
          if (it.orbit) for (const o of it.orbit) my.push(o);
          else my.push(it.item);
        } else if (it.kind === 'cl') cl.push(it.item);
        else if (it.kind === 'sl') sl.push(it.item);
        else if (it.kind === 'ml') ml.push(it.item);
        else if (it.kind === 'cw') cw.push({ r: it.item.r, c: it.item.c, wall: it.item.wall, dir: it.item.dir, n: it.item.n });
        else if (it.kind === 'kr') kr.push(it.item);
      }
      return {
        my: sortFace(my),
        cl: sortCell(cl),
        sl: sortFace(sl),
        ml: sortMid(ml),
        cw: sortCell(cw),
        kr: sortFace(kr),
      };
    };
    const compileList = (list, skipIdx = -1) => {
      const ex = extractFrom(list, skipIdx);
      return compileM(ex.my, ex.cl, ex.sl, ex.ml, ex.cw, ex.kr);
    };
    const minByKind = { my: minMyopia, cl: minClues, sl: minSlither, ml: minMid, cw: minCastle, kr: minCorral };
    const kindCounts = { my: 0, cl: 0, sl: 0, ml: 0, cw: 0, kr: 0 };
    for (let i = 0; i < items.length; i++) kindCounts[items[i].kind]++;
    const canDropKind = (k) => kindCounts[k] > (minByKind[k] || 0);

    // Gentle distance-variety ordering: strip d*=1 clues slightly earlier than d*>=2 / 4-way clues
    // (loops iterate from end -> start, so smaller keys near index 0 are tried LAST and survive more often).
    const orderForPrune = (list) => list
      .map((entry) => ({
        entry,
        key: rand()
          + (entry.kind === 'my' && entry.item.dist >= 2 ? -0.60 : 0)
          + (entry.kind === 'my' && entry.item.mask === 15 ? -0.35 : 0),
      }))
      .sort((a, b) => a.key - b.key)
      .map((x) => x.entry);

    let current = orderForPrune(items);
    const Pfull = compileList(current);
    const baseTight = solvedByPropagate(Pfull);
    if (!baseTight) {
      if (beginnerOnly && !solvedByRules(Pfull, BEGINNER_UPTO).solved) continue;
      if (!beginnerOnly) {
        const chk = solve(Pfull, { limit: 2, maxNodes: pruneNodeCap });
        if (chk.exceeded || chk.count !== 1) continue;
      }
    }

    // Pass 0: propagation-only pruning
    if (baseTight) {
      for (let i = current.length - 1; i >= 0 && Date.now() < deadline; i--) {
        const k = current[i].kind;
        if (!canDropKind(k)) continue;
        if (solvedByPropagate(compileList(current, i))) {
          current.splice(i, 1);
          kindCounts[k]--;
        }
      }
    }

    // Pass 1: sound human-rule pruning
    current = orderForPrune(current);
    for (let i = current.length - 1; i >= 0 && Date.now() < deadline; i--) {
      const k = current[i].kind;
      if (!canDropKind(k)) continue;
      if (solvedByRules(compileList(current, i), fastUpto).solved) {
        current.splice(i, 1);
        kindCounts[k]--;
      }
    }

    // Pass 2: exact-search pruning + binary search back to effectiveMaxTier
    let cachedRated = null;
    let skipPass2 = beginnerOnly;
    if (!skipPass2 && mediumOnly && Date.now() < deadline) {
      const r1 = rate(compileList(current));
      if (!r1.solved || TIERS.indexOf(r1.tier) >= 1) { cachedRated = r1; skipPass2 = true; }
    }
    if (!skipPass2 && Date.now() < deadline) {
      current = orderForPrune(current);
      const maxStrips = deepStrip ? current.length : Math.max(2, Math.min(8, Math.ceil(current.length * 0.45)));
      const removed = [];
      for (let i = current.length - 1; i >= 0 && Date.now() < deadline && removed.length < maxStrips; i--) {
        const k = current[i].kind;
        if (!canDropKind(k)) continue;
        const ex = solve(compileList(current, i), { limit: 2, maxNodes: pruneNodeCap });
        if (ex.exceeded || ex.count !== 1) continue;
        removed.push(current[i]);
        current.splice(i, 1);
        kindCounts[k]--;
      }
      const rated = rate(compileList(current));
      if (wantUnsolved || isWithin(rated)) {
        cachedRated = rated;
      } else if (removed.length > 0 && Date.now() < deadline) {
        const base = current;
        const { bestMid, bestRated: bestR } = binarySearchMaxWithin(
          removed.length,
          deadline,
          (mid) => rate(compileList(base.concat(removed.slice(mid)))),
          isWithin,
        );
        current = base.concat(removed.slice(bestMid));
        cachedRated = bestR;
      }
    }

    if (Date.now() >= deadline) break;
    const fin = extractFrom(current);
    if (fin.my.length < minMyopia) continue;
    // Ensure genuine distance variety on pure 8x8+ Myopia (mix of both d*=1 and d*>=2, never all d*=1 or all d*>=2)
    if (!isHybrid && !isFull && !isOneArrow && !isTies && !symLayout && rows >= 8 && cols >= 8) {
      let nFar = 0;
      for (let i = 0; i < fin.my.length; i++) if (fin.my[i].dist >= 2) nFar++;
      if (nFar < 2 || nFar > fin.my.length - 2) continue;
    }
    if (isMasyu) {
      const nW = fin.cl.filter((c) => c.t === 'W').length;
      if (fin.cl.length < minClues || nW < 1 || fin.cl.length - nW < 1) continue;
      const ratio = fin.my.length / fin.cl.length;
      if (ratio < 0.40 || ratio > 2.5) continue;
    }
    if (isSlither) {
      if (fin.sl.length < minSlither || new Set(fin.sl.map((s) => s.n)).size < 2) continue;
      const ratio = fin.my.length / fin.sl.length;
      if (ratio < 0.40 || ratio > 2.5) continue;
    }
    if (isMidloop) {
      if (fin.ml.length < minMid) continue;
      const ratio = fin.my.length / fin.ml.length;
      if (ratio < 0.40 || ratio > 2.5) continue;
    }
    if (isCastle) {
      const nW = fin.cw.filter((c) => c.wall === 'W').length;
      const nB = fin.cw.filter((c) => c.wall === 'B').length;
      if (fin.cw.length < minCastle || nW < 1 || nB < 1) continue;
      const ratio = fin.my.length / fin.cw.length;
      if (ratio < 0.40 || ratio > 2.5) continue;
    }
    if (isCorral) {
      if (fin.kr.length < minCorral || new Set(fin.kr.map((k) => k.n)).size < 2) continue;
      const ratio = fin.my.length / fin.kr.length;
      if (ratio < 0.40 || ratio > 2.5) continue;
    }

    const P = compileM(fin.my, fin.cl, fin.sl, fin.ml, fin.cw, fin.kr);
    if (isCastle && P.castle.some((cw) => (cw.wall === 'G' && (!cw.dir || cw.isExterior)) || (cw.wall === 'B' && !cw.dir && cw.isExterior) || (cw.wall === 'W' && cw.isExterior))) continue;

    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    // Mutual necessity verification for every hybrid
    if (isMasyu) {
      if (!hasSecondSolution(compileM(fin.my, [], [], [], [], [], { name: `${name}_my` }), rand)) continue;
      if (!hasSecondSolution(compileM([], fin.cl, [], [], [], [], { name: `${name}_ms` }), rand)) continue;
    } else if (isSlither) {
      if (!hasSecondSolution(compileM(fin.my, [], [], [], [], [], { name: `${name}_my` }), rand)) continue;
      if (!hasSecondSolution(compileM([], [], fin.sl, [], [], [], { name: `${name}_sl` }), rand)) continue;
    } else if (isMidloop) {
      if (!hasSecondSolution(compileM(fin.my, [], [], [], [], [], { name: `${name}_my` }), rand)) continue;
      if (!hasSecondSolution(compileM([], [], [], fin.ml, [], [], { name: `${name}_ml` }), rand)) continue;
    } else if (isCastle) {
      const plainVoids = fin.cw.map(({ r, c }) => ({ r, c }));
      if (!hasSecondSolution(compileM(fin.my, [], [], [], [], [], { name: `${name}_my`, voids: plainVoids }), rand)) continue;
      if (!hasSecondSolution(compileM([], [], [], [], fin.cw, [], { name: `${name}_cw` }), rand)) continue;
    } else if (isCorral) {
      if (!hasSecondSolution(compileM(fin.my, [], [], [], [], [], { name: `${name}_my` }), rand)) continue;
      if (!hasSecondSolution(compileM([], [], [], [], [], fin.kr, { name: `${name}_kr` }), rand)) continue;
    } else if (isFull) {
      if (!hasSecondSolution(compileM(fin.my, [], [], [], [], [], { name: `${name}_nf`, fullBoard: false }), rand)) continue;
      if (!hasSecondSolution(compileM([], [], [], [], [], [], { name: `${name}_nm`, fullBoard: true }), rand)) continue;
    }

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}
