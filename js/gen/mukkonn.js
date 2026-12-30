// Mukkonn Enn puzzle generator (pure Node-side solution-first generator).
// Full-board Simple Loop + directional arm-length clue dots (with plausible unused-direction decoys),
// pruned first by whole tile (for clean boards) and then by individual direction (for minimality).
import { compile, solve, E_ON } from '../logic.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  shuffle, forEachLoopVertexArms,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const MUKKONN_STYLES = new Set(['mukkonn']);

/**
 * Compute candidate Mukkonn Enn clue tiles `{ r, c, dirs: [nU, nR, nD, nL] }` for a full-board loop `edges`.
 * Used directions carry exact arm lengths; unused in-bounds directions receive plausible decoy numbers
 * (`1 <= n <= rayReach`) so decoys aren't trivially dead against the outer border.
 */
export function buildMukkonnCandidates(rows, cols, edges, rand) {
  const out = [];
  const maxReach = (r, c, d) => (d === 0 ? r : d === 1 ? cols - 1 - c : d === 2 ? rows - 1 - r : c);
  forEachLoopVertexArms(rows, cols, edges, (r, c, d1, d2, l1, l2) => {
    const dirs = [0, 0, 0, 0];
    dirs[d1] = l1;
    dirs[d2] = l2;
    for (let d = 0; d < 4; d++) {
      if (d === d1 || d === d2) continue;
      const reach = maxReach(r, c, d);
      if (reach <= 0) continue;
      if (rand() < 0.85) {
        const cap = Math.min(reach, 4);
        dirs[d] = 1 + ((rand() * cap) | 0);
      }
    }
    out.push({ r, c, dirs });
  });
  return out;
}

/** Generate one verified, human-rated Mukkonn Enn puzzle (`fullBoard: true` + `mukkonn`). */
export function generateMukkonnPuzzle({
  rows, cols, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const N = rows * cols;
  if ((N & 1) !== 0) return null; // fullBoard requires even number of cells
  const pruneNodeCap = N <= 48 ? 10000 : N <= 64 ? 14000 : 22000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const emptyFull = compile({ name: 'ef_mk', rows, cols, clues: [], fullBoard: true });
  const minTiles = N <= 42 ? 4 : 6;

  const sortCell = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c)) : list);
  const compileM = (mukkonn) => compile({ name, rows, cols, clues: [], fullBoard: true, mukkonn });

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const sample = solve(emptyFull, { limit: 1, maxNodes: 4000, rng: rand });
    if (sample.count === 0) continue;
    const edges = sample.solutions[0].e;
    // Quick sanity: make sure loop uses E_ON
    let onCnt = 0;
    for (let x = 0; x < edges.length; x++) if (edges[x] === E_ON) onCnt++;
    if (onCnt !== N) continue;

    const allCand = buildMukkonnCandidates(rows, cols, edges, rand);
    // Start with ~60-75% of cells as candidate clue tiles so pruning starts briskly with clean boards
    const keepFrac = N <= 42 ? 0.72 : 0.62;
    const chosen = shuffle(allCand, rand).slice(0, Math.max(minTiles + 2, Math.round(allCand.length * keepFrac)));

    const p0 = checkFullPoolSolvable(compileM(sortCell(chosen)), {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap,
    });
    if (!p0.ok) continue;

    // Phase 1: Prune whole clue tiles down to clean board density
    const tiles = chosen.map((cl) => ({ r: cl.r, c: cl.c, dirs: cl.dirs.slice() }));
    const activeTile = new Uint8Array(tiles.length).fill(1);
    let activeTileCount = tiles.length;

    const buildTileList = () => {
      const cur = [];
      for (let i = 0; i < tiles.length; i++) {
        if (!activeTile[i]) continue;
        const d = tiles[i].dirs;
        if (d[0] || d[1] || d[2] || d[3]) cur.push({ r: tiles[i].r, c: tiles[i].c, dirs: d.slice() });
      }
      return cur;
    };
    const compileTiles = () => compileM(sortCell(buildTileList()));
    const canDropTile = () => activeTileCount > minTiles;
    const applyDropTile = (idx) => {
      activeTile[idx] = 0;
      activeTileCount--;
      return () => { activeTile[idx] = 1; activeTileCount++; };
    };
    const tileIdxs = (reOrder) => {
      const rem = [];
      for (let i = 0; i < tiles.length; i++) if (activeTile[i]) rem.push(i);
      return reOrder ? shuffle(rem, rand) : rem.reverse();
    };

    if (p0.baseTight) {
      pruneRulePass(tileIdxs(false), {
        deadline, canAct: canDropTile, applyAct: applyDropTile, compileCurrent: compileTiles, mode: 'propagate',
      });
    }
    pruneRulePass(tileIdxs(true), {
      deadline, canAct: canDropTile, applyAct: applyDropTile, compileCurrent: compileTiles, mode: 'rules', fastUpto,
    });

    pruneExactWithRollback({
      buildPass2Actions: () => tileIdxs(true),
      deadline,
      canAct: canDropTile,
      applyAct: applyDropTile,
      compileCurrent: compileTiles,
      pruneNodeCap,
      maxStrips: (rem) => (deepStrip ? rem.length : Math.max(3, Math.min(10, Math.ceil(rem.length * 0.55)))),
      wantUnsolved,
      isWithin,
      beginnerOnly,
      mediumOnly,
      effectiveMaxTier,
      mediumPolicy: 'skipGe1',
    });

    if (Date.now() >= deadline) break;

    // Phase 2: Prune individual directional numbers on surviving tiles (keep >= 1 dir per tile)
    const dirActions = [];
    for (let i = 0; i < tiles.length; i++) {
      if (!activeTile[i]) continue;
      for (let d = 0; d < 4; d++) {
        if (tiles[i].dirs[d] > 0) dirActions.push([i, d]);
      }
    }
    const dirCountOn = (ti) => {
      const ds = tiles[ti].dirs;
      return (ds[0] > 0 ? 1 : 0) + (ds[1] > 0 ? 1 : 0) + (ds[2] > 0 ? 1 : 0) + (ds[3] > 0 ? 1 : 0);
    };
    const canDropDir = ([ti, d]) => tiles[ti].dirs[d] > 0 && dirCountOn(ti) > 1;
    const applyDropDir = ([ti, d]) => {
      const prev = tiles[ti].dirs[d];
      tiles[ti].dirs[d] = 0;
      return () => { tiles[ti].dirs[d] = prev; };
    };

    pruneRulePass(shuffle(dirActions.slice(), rand), {
      deadline, canAct: canDropDir, applyAct: applyDropDir, compileCurrent: compileTiles, mode: 'rules', fastUpto,
    });

    const { cachedRated } = pruneExactWithRollback({
      buildPass2Actions: () => shuffle(dirActions.filter(canDropDir), rand),
      deadline,
      canAct: canDropDir,
      applyAct: applyDropDir,
      compileCurrent: compileTiles,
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
    const fin = buildTileList();
    if (fin.length < minTiles) continue;
    const distinctN = new Set();
    let multiDirTiles = 0;
    for (const cl of fin) {
      let c = 0;
      for (let d = 0; d < 4; d++) if (cl.dirs[d] > 0) { c++; distinctN.add(cl.dirs[d]); }
      if (c >= 2) multiDirTiles++;
    }
    if (distinctN.size < 2 || multiDirTiles < 2) continue;

    const P = compileM(sortCell(fin));
    const rated = cachedRated || rate(P);
    if (!rateMatchesTarget(rated, { wantUnsolved, allowUnsolved, maxTierIdx, targetTier })) continue;

    const sol = verifyUniqueSolution(P, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(P, sol, rated);
  }
  return null;
}
