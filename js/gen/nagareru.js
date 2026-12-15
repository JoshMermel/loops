// Nagareru (Nagareru-Loop) puzzle generator (pure Node-side solution-first generator).
import { compile, E_ON, DR, DC } from '../logic.js';
import { DIR_STR } from '../constants.js';
import { rate, FIRST_LOOKAHEAD, TIERS } from '../rating.js';
import {
  randomLoop,
  BEGINNER_UPTO, MEDIUM_UPTO,
  checkFullPoolSolvable, pruneRulePass, pruneExactWithRollback,
  rateMatchesTarget, verifyUniqueSolution, attachPuzzleMeta,
} from './core.js';

export const NAGARERU_STYLES = new Set(['nagareru']);

/**
 * Trace a closed loop `edges` on `rows x cols` into an oriented cycle and return
 * `{ inDir, outDir, onLoop }` per vertex (randomly choosing CW or CCW orientation).
 */
function orientLoop(rows, cols, edges, rand) {
  const N = rows * cols;
  const edgeOf = (r, c, d) => {
    if (d === 0) return r > 0 ? 2 * ((r - 1) * cols + c) + 1 : -1;
    if (d === 1) return c < cols - 1 ? 2 * (r * cols + c) : -1;
    if (d === 2) return r < rows - 1 ? 2 * (r * cols + c) + 1 : -1;
    return c > 0 ? 2 * (r * cols + (c - 1)) : -1;
  };
  let start = -1;
  for (let u = 0; u < N; u++) {
    const r = (u / cols) | 0, c = u % cols;
    for (let d = 0; d < 4; d++) {
      const x = edgeOf(r, c, d);
      if (x >= 0 && edges[x] === E_ON) { start = u; break; }
    }
    if (start >= 0) break;
  }
  if (start < 0) return null;

  const cyc = [start];
  let prev = -1, cur = start;
  for (;;) {
    const r = (cur / cols) | 0, c = cur % cols;
    let nxt = -1;
    for (let d = 0; d < 4; d++) {
      const x = edgeOf(r, c, d);
      if (x >= 0 && edges[x] === E_ON) {
        const nb = (r + DR[d]) * cols + (c + DC[d]);
        if (nb !== prev) { nxt = nb; break; }
      }
    }
    if (nxt < 0 || nxt === start) break;
    cyc.push(nxt);
    prev = cur;
    cur = nxt;
  }
  if (cyc.length < 4) return null;
  if (rand() < 0.5) cyc.reverse();

  const onLoop = new Uint8Array(N);
  const inDir = new Int8Array(N).fill(-1);
  const outDir = new Int8Array(N).fill(-1);
  const L = cyc.length;
  const dirOf = (a, b) => {
    const diff = b - a;
    if (diff === -cols) return 0;
    if (diff === 1) return 1;
    if (diff === cols) return 2;
    return 3;
  };
  for (let k = 0; k < L; k++) {
    const p = cyc[(k - 1 + L) % L], u = cyc[k], n = cyc[(k + 1) % L];
    onLoop[u] = 1;
    inDir[u] = dirOf(p, u);
    outDir[u] = dirOf(u, n);
  }
  return { onLoop, inDir, outDir, cyc };
}

/** Check whether loop vertex `u` with `(inD, outD)` obeys wind in direction `w`. */
function loopObeysWind(inD, outD, w) {
  const opp = w ^ 2;
  if (inD === opp || outD === opp) return false;
  if (inD !== w && outD !== w) return false;
  return true;
}

/** Generate one verified, human-rated pure Nagareru puzzle. */
export function generateNagareruPuzzle({
  rows, cols, rand, deadline, maxAttempts = Infinity, maxTierIdx, effectiveMaxTier, targetTier,
  wantUnsolved, allowUnsolved, beginnerOnly, mediumOnly, stripMode, verifyMaxNodes, name,
}) {
  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1;
  const pruneNodeCap = N <= 64 ? 12000 : 25000;
  const isWithin = (r) => (allowUnsolved && !r.solved) || (r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier);
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : mediumOnly ? MEDIUM_UPTO : FIRST_LOOKAHEAD;
  const deepStrip = stripMode === 'deep' || wantUnsolved || targetTier === 'Hard' || targetTier === 'Expert';
  const minWinds = N >= 64 ? 4 : 2;
  const minArrows = 1;

  const sortCell = (list) => (list.length > 1 ? list.slice().sort((a, b) => (a.r * cols + a.c) - (b.r * cols + b.c)) : list);
  const compileNg = (nagareru) => compile({ name, rows, cols, clues: [], nagareru });

  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt++) {
    const loop = randomLoop(rows, cols, rand, {
      targetFill: 0.42 + 0.22 * rand(),
      steps: Math.max(180, fr * fc * 26),
    });
    if (!loop || loop.loopCells < Math.max(12, Math.floor(N * 0.40)) || loop.emptyBorders > 0) continue;

    const oriented = orientLoop(rows, cols, loop.edges, rand);
    if (!oriented) continue;
    const { onLoop, inDir, outDir } = oriented;

    // 1. Choose a subset of off-loop cells as candidate black wind blocks 'B'.
    //    For clean monotonic pruning, first select candidate block positions, then pick a valid
    //    direction for each block whose ray has length >= 1 and obeys the loop along the ray
    //    (stopping at other chosen blocks). During pruning, we guard drops so unshielding an
    //    upstream wind ray never violates the target loop or an active route arrow.
    const offCells = [];
    for (let u = 0; u < N; u++) if (!onLoop[u]) offCells.push(u);
    if (offCells.length < minWinds) continue;

    // Shuffle off-loop cells and keep ~45%-75% as initial candidate wind blocks (leaving plenty of open off-loop space)
    for (let i = offCells.length - 1; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      const tmp = offCells[i]; offCells[i] = offCells[j]; offCells[j] = tmp;
    }
    const maxBlocks = Math.max(minWinds + 4, Math.min(offCells.length, Math.floor(N * (0.24 + 0.22 * rand()))));
    const isBlock = new Uint8Array(N);
    const chosenBlockCells = [];
    for (let i = 0; i < offCells.length && chosenBlockCells.length < maxBlocks; i++) {
      isBlock[offCells[i]] = 1;
      chosenBlockCells.push(offCells[i]);
    }

    // For each chosen block cell, find all valid wind directions (ray length >= 1, obeys loop on ray)
    const winds = [];
    const blockDirAt = new Int8Array(N).fill(-1);
    for (let i = 0; i < chosenBlockCells.length; i++) {
      const u = chosenBlockCells[i];
      const r = (u / cols) | 0, c = u % cols;
      const goodDirs = [];
      for (let d = 0; d < 4; d++) {
        let rr = r + DR[d], cc = c + DC[d];
        let rayLen = 0, loopHits = 0, turnHits = 0, ok = true;
        while (rr >= 0 && rr < rows && cc >= 0 && cc < cols) {
          const v = rr * cols + cc;
          if (isBlock[v]) break;
          rayLen++;
          if (onLoop[v]) {
            if (!loopObeysWind(inDir[v], outDir[v], d)) { ok = false; break; }
            loopHits++;
            if (inDir[v] !== d) turnHits++;
          }
          rr += DR[d]; cc += DC[d];
        }
        if (ok && rayLen >= 1) {
          // Prefer directions that actively interact with the loop (especially crosswind turns!)
          const score = turnHits * 3 + loopHits + (rayLen >= 2 ? 0.5 : 0) + rand() * 1.5;
          goodDirs.push({ d, score });
        }
      }
      if (!goodDirs.length) {
        isBlock[u] = 0;
        continue;
      }
      goodDirs.sort((a, b) => b.score - a.score);
      const pick = goodDirs[0].d;
      blockDirAt[u] = pick;
      winds.push({ r, c, cell: u, t: 'B', dir: DIR_STR[pick], d: pick });
    }
    if (winds.length < minWinds) continue;

    // Re-check all wind blocks after dropping any zero-direction blocks (dropping one could unshield another!)
    const windValid = new Uint8Array(winds.length).fill(1);
    let prunedInvalid = true;
    while (prunedInvalid) {
      prunedInvalid = false;
      for (let i = 0; i < winds.length; i++) {
        if (!windValid[i]) continue;
        const w = winds[i];
        let rr = w.r + DR[w.d], cc = w.c + DC[w.d];
        let rayLen = 0, ok = true;
        while (rr >= 0 && rr < rows && cc >= 0 && cc < cols) {
          const v = rr * cols + cc;
          if (isBlock[v]) break;
          rayLen++;
          if (onLoop[v] && !loopObeysWind(inDir[v], outDir[v], w.d)) { ok = false; break; }
          rr += DR[w.d]; cc += DC[w.d];
        }
        if (!ok || rayLen === 0) {
          windValid[i] = 0;
          isBlock[w.cell] = 0;
          blockDirAt[w.cell] = -1;
          prunedInvalid = true;
        }
      }
    }
    const cleanWinds = winds.filter((_, i) => windValid[i]);
    if (cleanWinds.length < minWinds) continue;

    // 2. Collect candidate open route arrows 'A' on straight-through loop vertices
    const arrows = [];
    for (let u = 0; u < N; u++) {
      if (!onLoop[u] || inDir[u] !== outDir[u]) continue;
      const r = (u / cols) | 0, c = u % cols;
      arrows.push({ r, c, cell: u, t: 'A', dir: DIR_STR[inDir[u]], d: inDir[u] });
    }
    if (arrows.length < minArrows) continue;

    // Order clues for pruning: strongly bias route arrows 'A' to be stripped BEFORE wind blocks 'B'
    // so puzzles feel like authentic Nikoli Nagareru (mostly black wind blocks + a few key route arrows).
    const allClues = [...cleanWinds, ...arrows];
    const pruneBiasOf = (item) => (item.t === 'A' ? 2.0 : 0.0);
    const ordered = allClues
      .map((item) => ({ item, key: rand() + pruneBiasOf(item) }))
      .sort((a, b) => a.key - b.key)
      .map((x) => x.item);

    const stripRaw = (list) => list.map(({ r, c, t, dir }) => ({ r, c, t, dir }));
    const p0 = checkFullPoolSolvable(compileNg(sortCell(stripRaw(ordered))), {
      beginnerOnly, mediumOnly, fastUpto, pruneNodeCap, skipPropagateForBeginner: true,
    });
    if (!p0.ok) continue;

    const active = new Uint8Array(ordered.length).fill(1);
    const activeBlockDir = new Int8Array(N).fill(-1);
    let windCount = 0, arrowCount = 0;
    for (let i = 0; i < ordered.length; i++) {
      if (ordered[i].t === 'B') {
        windCount++;
        activeBlockDir[ordered[i].cell] = ordered[i].d;
      } else {
        arrowCount++;
      }
    }

    const compileCurrent = () => {
      const cur = [];
      for (let i = 0; i < ordered.length; i++) {
        if (active[i]) cur.push({ r: ordered[i].r, c: ordered[i].c, t: ordered[i].t, dir: ordered[i].dir });
      }
      return compileNg(sortCell(cur));
    };

    // Guard dropping a block 'B': must keep >= minWinds, and unshielding any upstream wind block
    // behind this cell must not violate the target loop along the newly extended ray!
    const canDropIdx = (idx) => {
      const item = ordered[idx];
      if (item.t === 'A') return arrowCount > minArrows;
      if (windCount <= minWinds) return false;
      const r0 = item.r, c0 = item.c;
      for (let d = 0; d < 4; d++) {
        // Look upstream in direction d^2 for a wind block blowing in direction d
        let br = r0 - DR[d], bc = c0 - DC[d];
        let upstreamBlowsD = false;
        while (br >= 0 && br < rows && bc >= 0 && bc < cols) {
          const bd = activeBlockDir[br * cols + bc];
          if (bd >= 0) {
            if (bd === d) upstreamBlowsD = true;
            break;
          }
          br -= DR[d]; bc -= DC[d];
        }
        if (!upstreamBlowsD) continue;
        // Check downstream from (r0, c0) in direction d until next active block or border
        let fr2 = r0 + DR[d], fc2 = c0 + DC[d];
        while (fr2 >= 0 && fr2 < rows && fc2 >= 0 && fc2 < cols) {
          const v = fr2 * cols + fc2;
          if (activeBlockDir[v] >= 0) break;
          if (onLoop[v] && !loopObeysWind(inDir[v], outDir[v], d)) return false;
          fr2 += DR[d]; fc2 += DC[d];
        }
      }
      return true;
    };

    const applyDropIdx = (idx) => {
      const item = ordered[idx];
      active[idx] = 0;
      if (item.t === 'B') {
        windCount--;
        activeBlockDir[item.cell] = -1;
      } else {
        arrowCount--;
      }
      return () => {
        active[idx] = 1;
        if (item.t === 'B') {
          windCount++;
          activeBlockDir[item.cell] = item.d;
        } else {
          arrowCount++;
        }
      };
    };

    const buildActiveIdxs = (reOrder) => {
      const rem = [];
      for (let i = 0; i < ordered.length; i++) if (active[i]) rem.push(i);
      if (!reOrder) { rem.reverse(); return rem; }
      return rem
        .map((idx) => ({ idx, key: rand() + pruneBiasOf(ordered[idx]) }))
        .sort((a, b) => b.key - a.key)
        .map((x) => x.idx);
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
      maxStrips: (rem) => (deepStrip ? rem.length : Math.max(2, Math.min(8, Math.ceil(rem.length * 0.50)))),
      wantUnsolved,
      isWithin,
      beginnerOnly,
      mediumOnly,
      effectiveMaxTier,
      mediumPolicy: 'skipGe1',
    });

    if (Date.now() >= deadline) break;

    const finalP = compileCurrent();
    if (finalP.nagareruWinds.length < minWinds || finalP.nagareruArrows.length < minArrows) continue;
    // Reject zero-length wind rays (blocked immediately by another wind block or border)
    if (finalP.nagareruWinds.some((w) => w.rayCells.length === 0)) continue;

    const rated = cachedRated || rate(finalP);
    if (!rateMatchesTarget(rated, { targetTier, wantUnsolved, allowUnsolved, maxTierIdx })) continue;

    const sol = verifyUniqueSolution(finalP, verifyMaxNodes);
    if (!sol) continue;

    return attachPuzzleMeta(finalP, sol, rated);
  }
  return null;
}
