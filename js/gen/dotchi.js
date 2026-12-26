// Dotchi-Loop puzzle generator (pure Node/worker solution-first generator).
// Non-full-board loop + organic polyomino regions + white circles (uniform straight/turn per room)
// and black circles (avoided by the loop), pruned for minimality and rich region-mode variety.
import { compile, E_ON } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  shuffle, randomLoop,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';
import { randomOrganicRegions } from './regions.js';

export const DOTCHI_STYLES = new Set(['dotchi']);

/**
 * Inspect the sampled loop `edges` on `empty` and build candidate Dotchi clues per region.
 * For each region, picks either straight-mode or turn-mode (balancing both modes across the board),
 * placing candidate white circles on matching visited cells and candidate black circles on unvisited cells.
 */
function buildDotchiPool(empty, regions, edges, rand) {
  const { N, cols, ed } = empty;
  let numRegions = 0;
  for (let i = 0; i < N; i++) if (regions[i] >= numRegions) numRegions = regions[i] + 1;

  const regStraight = Array.from({ length: numRegions }, () => []);
  const regTurn = Array.from({ length: numRegions }, () => []);
  const regOff = Array.from({ length: numRegions }, () => []);

  for (let i = 0; i < N; i++) {
    const rid = regions[i];
    if (rid < 0) continue;
    const i4 = i * 4;
    let d1 = -1, d2 = -1, deg = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[i4 + d];
      if (x >= 0 && edges[x] === E_ON) {
        if (deg === 0) d1 = d;
        else if (deg === 1) d2 = d;
        deg++;
      }
    }
    if (deg === 0) regOff[rid].push(i);
    else if (deg === 2) {
      if ((d1 ^ d2) === 2) regStraight[rid].push(i);
      else regTurn[rid].push(i);
    }
  }

  // Assign each region straight or turn mode while balancing both modes across the board
  const order = shuffle(Array.from({ length: numRegions }, (_, r) => r), rand);
  let straightRooms = 0, turnRooms = 0;
  const whites = [];
  const blacks = [];
  const roomMode = new Int8Array(numRegions); // 0 none, 1 straight, 2 turn

  for (const rid of order) {
    const sList = regStraight[rid];
    const tList = regTurn[rid];
    let pick = 0; // 1 straight, 2 turn
    if (sList.length >= 2 && tList.length >= 2) {
      // Balance straight vs turn rooms (slightly favor whichever is behind)
      const pStraight = straightRooms < turnRooms ? 0.72 : straightRooms > turnRooms ? 0.28 : 0.5;
      pick = rand() < pStraight ? 1 : 2;
    } else if (sList.length >= 2) {
      pick = 1;
    } else if (tList.length >= 2) {
      pick = 2;
    } else if (sList.length === 1 && tList.length === 1) {
      pick = straightRooms <= turnRooms ? 1 : 2;
    } else if (sList.length === 1) {
      pick = 1;
    } else if (tList.length === 1) {
      pick = 2;
    }

    roomMode[rid] = pick;
    const chosen = pick === 1 ? sList : pick === 2 ? tList : [];
    if (chosen.length >= 2) {
      if (pick === 1) straightRooms++;
      else turnRooms++;
    }
    for (const u of chosen) whites.push({ r: (u / cols) | 0, c: u % cols, t: 'W', rid });
    for (const u of regOff[rid]) blacks.push({ r: (u / cols) | 0, c: u % cols, t: 'B', rid });
  }

  return { whites, blacks, roomMode, straightRooms, turnRooms };
}

/** Generate one verified, human-rated Dotchi-Loop puzzle (`regions` + `dotchi`). */
export function generateDotchiPuzzle({
  rows, cols, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const N = rows * cols;
  const pruneNodeCap = N <= 48 ? 10000 : N <= 64 ? 15000 : 25000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const empty = compile({ name: 'ef_dl', rows, cols, clues: [] });

  const minFillCells = Math.max(8, Math.floor(N * 0.56));
  const maxFillCells = Math.floor(N * 0.84);
  const minMultiRooms = N <= 42 ? 2 : 3;
  const minBlacks = N <= 42 ? 2 : 3;
  const sortCell = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c)) : list);

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const loop = randomLoop(rows, cols, rand, minFillCells);
    if (!loop) continue;
    if (loop.visitedCount > maxFillCells) continue;
    const edges = loop.edges;

    // Room sizes ~5.0..8.0 cells so rooms hold multiple white circles + occasional black circles
    const avgSz = N <= 42 ? (4.5 + rand() * 2.0) : (5.5 + rand() * 2.5);
    const numRegions = Math.max(4, Math.round(N / avgSz));
    const regions = randomOrganicRegions(rows, cols, rand, { numRegions, minSize: 3 });
    if (!regions) continue;

    const pool = buildDotchiPool(empty, regions, edges, rand);
    if (pool.straightRooms < 1 || pool.turnRooms < 1 || pool.whites.length < 6 || pool.blacks.length < minBlacks) continue;

    // Interleave black circles slightly earlier in the drop order so redundant black blockers shed first,
    // keeping clean spacious boards while preserving necessary black circles.
    const ordered = [
      ...shuffle(pool.blacks.slice(), rand),
      ...shuffle(pool.whites.slice(), rand),
    ];
    const minWhites = Math.max(5, Math.floor(N * 0.14));
    const compileD = (list) => compile({
      name,
      rows,
      cols,
      clues: [],
      regions,
      dotchi: sortCell(list.map(({ r, c, t }) => ({ r, c, t }))),
    });

    const p0 = checkFullPoolSolvable(compileD(ordered), {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap,
    });
    if (!p0.ok) continue;

    const active = new Uint8Array(ordered.length).fill(1);
    let activeWhites = pool.whites.length;
    let activeBlacks = pool.blacks.length;

    const compileCurrent = () => {
      const cur = [];
      for (let i = 0; i < ordered.length; i++) if (active[i]) cur.push(ordered[i]);
      return compileD(cur);
    };
    const canDropIdx = (idx) => {
      if (ordered[idx].t === 'W') return activeWhites > minWhites;
      return activeBlacks > minBlacks;
    };
    const applyDropIdx = (idx) => {
      active[idx] = 0;
      if (ordered[idx].t === 'W') activeWhites--;
      else activeBlacks--;
      return () => {
        active[idx] = 1;
        if (ordered[idx].t === 'W') activeWhites++;
        else activeBlacks++;
      };
    };
    const buildActiveIdxs = (reOrder) => {
      const bRem = [], wRem = [];
      for (let i = 0; i < ordered.length; i++) {
        if (!active[i]) continue;
        if (ordered[i].t === 'B') bRem.push(i);
        else wRem.push(i);
      }
      if (!reOrder) return bRem.concat(wRem);
      // Mix black and white pruning in randomized passes, slightly front-loading excess blacks
      return shuffle(bRem, rand).concat(shuffle(wRem, rand));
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
      maxStrips: (rem) => (deepStrip ? rem.length : Math.max(3, Math.min(10, Math.ceil(rem.length * 0.5)))),
      wantUnsolved,
      isWithin,
      beginnerOnly,
      mediumOnly,
      effectiveMaxTier,
      mediumPolicy: 'skipGe1',
    });

    if (Date.now() >= deadline) break;

    const fin = [];
    const whitesPerReg = new Map();
    let finBlacks = 0;
    for (let i = 0; i < ordered.length; i++) {
      if (!active[i]) continue;
      const item = ordered[i];
      fin.push(item);
      if (item.t === 'W') whitesPerReg.set(item.rid, (whitesPerReg.get(item.rid) || 0) + 1);
      else finBlacks++;
    }
    if (finBlacks < minBlacks) continue;

    // Require genuine straight + turn room variety among surviving multi-white rooms
    let survMulti = 0, survStraight = 0, survTurn = 0;
    for (const [rid, cnt] of whitesPerReg.entries()) {
      if (cnt < 2) continue;
      survMulti++;
      if (pool.roomMode[rid] === 1) survStraight++;
      else if (pool.roomMode[rid] === 2) survTurn++;
    }
    if (survMulti < minMultiRooms || survStraight < 1 || survTurn < 1) continue;

    const P = compileD(fin);
    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    // Require at least one Dotchi-specific rule to fire so region uniformity genuinely matters
    const counts = rated.counts || {};
    const dotchiFires = (counts.dotchiRegionStraight || 0)
      + (counts.dotchiRegionTurn || 0)
      + (counts.dotchiModeConflict || 0)
      + (counts.dotchiBothModes || 0)
      + (counts.dotchiEdgeConflict || 0)
      + (counts.dotchiRegionPair || 0);
    if (dotchiFires < 1) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}
