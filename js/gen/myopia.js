// Myopia (Arrows) & Myopia-hybrid puzzle generator (pure Node-side solution-first generator).
import { compile, solve, E_ON } from '../logic.js';
import { rate, solvedByRules, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  shuffle, randomLoop, randomSymmetricLoop, randomShapedLoop, swissCheeseVoids,
  allowedClues, allowedSlither, allowedMidloop, faceOrbitKeys,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  checkHybridNecessity, rateMatchesTarget,
  verifyUniqueSolution, attachPuzzleMeta, orderUnitsByMix,
} from './core.js';
import { allowedCorral } from './corral.js';
import { sampleCastleHybridTiles, hasInvalidCastleTile } from './castlewall.js';

export const MYOPIA_STYLES = new Set([
  'myopia', 'myopia-1arrow', 'myopia-ties', 'myopia-farsighted', 'myopia-swiss',
  'myopia-masyu', 'myopia-gray', 'myopia-slither', 'myopia-midloop', 'myopia-castle', 'myopia-corral', 'myopia-full',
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
 *   - 'myopia-gray'     Myopia + All-gray Masyu circles (verified mutual necessity)
 *   - 'myopia-slither'  Myopia + Slitherlink numbers on disjoint squares (verified mutual necessity)
 *   - 'myopia-midloop'  Myopia + Mid-loop dots (verified mutual necessity)
 *   - 'myopia-castle'   Myopia + Castle Wall tiles & arrows (verified mutual necessity)
 *   - 'myopia-corral'   Myopia + Corral sightline numbers on disjoint squares (verified mutual necessity)
 *   - 'myopia-full'     Myopia + Hamilton cycle (verified full-board necessity)
 */
export function generateMyopiaPuzzle({
  rows, cols, style = 'myopia', layout = 'none', voids = null, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name, minLoopCells, targetMix = null,
}) {
  const isOneArrow = style === 'myopia-1arrow';
  const isTies = style === 'myopia-ties';
  const isFarSighted = style === 'myopia-farsighted';
  const isSwiss = style === 'myopia-swiss' || Boolean(voids && voids.length);
  const isGray = style === 'myopia-gray';
  const isMasyu = style === 'myopia-masyu' || isGray;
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
  // Gently boost interior 4-arrow (mask === 15) clues on ~38% of pure Myopia puzzles for middle-of-board texture
  const startMs = Date.now();
  const want4Arrow = !isHybrid && !isFull && !isOneArrow && !symLayout && N >= 64 && rand() < 0.38;
  const want4Deadline = Number.isFinite(deadline) ? startMs + (deadline - startMs) * 0.55 : Infinity;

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
        targetFill: 0.34 + 0.16 * rand(),
        steps: Math.max(180, fr * fc * 26),
      });
      if (!res.valid || res.loopCells < Math.max(12, Math.floor(empty.activeCount * 0.34))) continue;
      edges = res.edges;
    } else if (isCastle) {
      const sampled = sampleCastleHybridTiles(rows, cols, rand, {
        minCastle, maxFrac: 0.16, baseFrac: 0.09, loopFill: 0.48, minLoopFrac: 0.44, name: 'emycw',
      });
      if (!sampled) continue;
      empty = sampled.empty;
      edges = sampled.edges;
      castleInit = sampled.castleInit;
    } else if (isFull) {
      const sample = solve(empty, { limit: 1, maxNodes: 4000, rng: rand });
      if (sample.count === 0) continue;
      edges = sample.solutions[0].e;
    } else if (symLayout) {
      const res = randomSymmetricLoop(rows, cols, rand, symLayout, {
        targetFill: 0.32 + 0.16 * rand(),
        steps: Math.max(180, fr * fc * 26),
      });
      if (!res || res.loopCells < Math.max(12, Math.floor(N * 0.30))) continue;
      edges = res.edges;
    } else {
      const targetFill = isFarSighted
        ? (0.24 + 0.14 * rand())
        : (isOneArrow && N >= 144)
          ? (0.42 + 0.14 * rand())
          : isHybrid
            ? (0.36 + 0.16 * rand())
            : (0.30 + 0.18 * rand());
      const minFrac = isFarSighted ? 0.24 : (isHybrid ? 0.34 : 0.30);
      const loop = randomLoop(rows, cols, rand, {
        targetFill,
        steps: Math.max(180, fr * fc * 26),
      });
      if (!loop || loop.loopCells < Math.max(12, Math.floor(N * minFrac)) || loop.emptyBorders > 0) continue;
      edges = loop.edges;
    }

    let myInit = allowedMyopia(rows, cols, edges, empty);
    if (isOneArrow) myInit = myInit.filter((my) => pop4(my.mask) === 1);
    else if (isTies) myInit = myInit.filter((my) => pop4(my.mask) >= 2);
    if (myInit.length < minMyopia) continue;
    if (want4Arrow && Date.now() < want4Deadline && !myInit.some((m) => m.mask === 15)) continue;
    // Fast pre-check so we skip loops that cannot possibly meet our distance-variety goals
    if (N >= 64) {
      let initFar = 0, initD3 = 0, initMultiD2 = 0;
      for (let i = 0; i < myInit.length; i++) {
        const m = myInit[i];
        if (m.dist >= 2) {
          initFar++;
          if (m.dist >= 3) initD3++;
          if (pop4(m.mask) >= 2) initMultiD2++;
        }
      }
      if (isFull && initFar < 1) continue;
      if (isFarSighted && (initFar < 4 || initD3 < 1 || initMultiD2 < 1)) continue;
      if (!isHybrid && !isFull && !isOneArrow && !isTies && !symLayout && !isFarSighted && (initFar < 3 || initD3 < 1 || initMultiD2 < 1)) continue;
      if ((isHybrid || isOneArrow || isTies || symLayout) && initFar < 2) continue;
    } else if (N >= 36 && !isHybrid && !isFull) {
      let initFar = 0;
      for (let i = 0; i < myInit.length; i++) if (myInit[i].dist >= 2) initFar++;
      if (initFar < 2) continue;
    }

    let cluesInit = [], slitherInit = [], midInit = [], corralInit = [];
    let whiteSet = null;
    if (isMasyu) {
      const { whites, blacks } = allowedClues(rows, cols, edges, empty);
      if (isGray) {
        whiteSet = new Set(whites.map((c) => c.r * cols + c.c));
        cluesInit = whites.concat(blacks).map(({ r, c }) => ({ r, c, t: 'G' }));
      } else {
        cluesInit = whites.concat(blacks);
      }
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
        const keys = faceOrbitKeys(symLayout, fr, fc, x.r, x.c);
        for (const k of keys) seenF.add(k);
        const orbit = keys.map((k) => byFace.get(k));
        if (orbit.some((y) => !y)) continue;
        items.push({ kind: 'my', item: x, orbit });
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
    const itemWeight = (it) => (it.orbit ? it.orbit.length : 1);
    const kindCounts = { my: 0, cl: 0, sl: 0, ml: 0, cw: 0, kr: 0 };
    for (let i = 0; i < items.length; i++) kindCounts[items[i].kind] += itemWeight(items[i]);
    const canDropItem = (it) => (kindCounts[it.kind] - itemWeight(it)) >= (minByKind[it.kind] || 0);

    // Strong distance-variety bias: strip d=1 clues first and protect 4-arrow interior clues, d>=2, d>=3, and multi-direction far clues
    // (higher bias = stripped earlier; lower/negative bias = kept longer).
    const pruneBiasOf = (entry) => {
      if (entry.kind !== 'my') return 0;
      const m = entry.item;
      if (m.mask === 15) return -1.25;
      const multi = pop4(m.mask) >= 2;
      if (m.dist >= 3) return multi ? -0.95 : -0.70;
      if (m.dist >= 2) return multi ? -0.60 : -0.35;
      return 0.25;
    };
    const orderForPrune = (list) => list
      .map((entry) => ({
        entry,
        key: rand() * 0.35 + pruneBiasOf(entry),
      }))
      .sort((a, b) => a.key - b.key)
      .map((x) => x.entry);

    const orderedItems = orderForPrune(items);
    const p0 = checkFullPoolSolvable(compileList(orderedItems), {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap,
    });
    if (!p0.ok) continue;

    // Mask-based pruning over orderedItems (preserves exact order & zero-alloc rollback)
    const active = new Uint8Array(orderedItems.length).fill(1);
    const compileCurrent = () => {
      const cur = [];
      for (let i = 0; i < orderedItems.length; i++) if (active[i]) cur.push(orderedItems[i]);
      const f = extractFrom(cur);
      return compileM(f.my, f.cl, f.sl, f.ml, f.cw, f.kr);
    };
    const canDropIdx = (idx) => canDropItem(orderedItems[idx]);
    const applyDropIdx = (idx) => {
      active[idx] = 0;
      const w = itemWeight(orderedItems[idx]);
      kindCounts[orderedItems[idx].kind] -= w;
      return () => {
        active[idx] = 1;
        kindCounts[orderedItems[idx].kind] += w;
      };
    };
    const buildActiveIdxs = (reOrder) => {
      const rem = [];
      for (let i = 0; i < orderedItems.length; i++) if (active[i]) rem.push(i);
      if (targetMix) {
        return orderUnitsByMix(rem, (idx) => {
          const it = orderedItems[idx];
          if (isHybrid) return it.kind === 'my' ? 'My' : 'Sec';
          return pop4(it.item.mask) === 1 ? 'One' : 'Tie';
        }, targetMix, rand, (idx) => pruneBiasOf(orderedItems[idx]));
      }
      if (!reOrder) { rem.reverse(); return rem; }
      const ordered = orderForPrune(rem.map((idx) => ({ ...orderedItems[idx], _idx: idx })));
      return ordered.map((x) => x._idx).reverse();
    };

    // Pass 0: propagation-only pruning
    if (p0.baseTight) {
      pruneRulePass(buildActiveIdxs(false), {
        deadline, canAct: canDropIdx, applyAct: applyDropIdx, compileCurrent, mode: 'propagate',
      });
    }

    // Pass 1: sound human-rule pruning
    pruneRulePass(buildActiveIdxs(true), {
      deadline, canAct: canDropIdx, applyAct: applyDropIdx, compileCurrent, mode: 'rules', fastUpto,
    });

    // Pass 2: exact-search pruning + binary search back to effectiveMaxTier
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
    const activeFinal = [];
    for (let i = 0; i < orderedItems.length; i++) if (active[i]) activeFinal.push(orderedItems[i]);
    const fin = extractFrom(activeFinal);
    if (fin.my.length < minMyopia) continue;
    // Ensure genuine distance variety (mix of d=1 and d>=2/d>=3, plus multi-direction far arrows)
    if (N >= 64) {
      let nFar = 0, nD3 = 0, nMultiD2 = 0;
      for (let i = 0; i < fin.my.length; i++) {
        const m = fin.my[i];
        if (m.dist >= 2) {
          nFar++;
          if (m.dist >= 3) nD3++;
          if (pop4(m.mask) >= 2) nMultiD2++;
        }
      }
      const nD1 = fin.my.length - nFar;
      if (isFull) {
        if (nFar < 1 || nD1 < 2) continue;
      } else if (isFarSighted) {
        if (nFar / fin.my.length < 0.45 || nD1 < 2 || nD3 < 1 || nMultiD2 < 1) continue;
      } else if (!isHybrid && !isOneArrow && !isTies && !symLayout) {
        if (nFar < Math.max(3, Math.ceil(fin.my.length * 0.30)) || nD1 < 2 || nD3 < 1 || nMultiD2 < 1) continue;
      } else if (isHybrid) {
        if (nFar < Math.max(2, Math.ceil(fin.my.length * 0.30)) || nD1 < 1) continue;
      } else if (isOneArrow && N >= 144) {
        if (nFar < Math.max(3, Math.ceil(fin.my.length * 0.15)) || nD1 < 2) continue;
      } else {
        if (nFar < Math.max(2, Math.ceil(fin.my.length * 0.25)) || nD1 < 2) continue;
      }
    } else if (N >= 36 && !isHybrid && !isFull) {
      let nFar = 0;
      for (let i = 0; i < fin.my.length; i++) if (fin.my[i].dist >= 2) nFar++;
      if (nFar < 2 || fin.my.length - nFar < 2) continue;
    }
    if (isMasyu) {
      const nW = isGray
        ? fin.cl.filter((c) => whiteSet.has(c.r * cols + c.c)).length
        : fin.cl.filter((c) => c.t === 'W').length;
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
    if (isCastle && hasInvalidCastleTile(P)) continue;

    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    // Mutual necessity verification for every hybrid & full-board variant
    if (!checkHybridNecessity(P, rand)) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}
