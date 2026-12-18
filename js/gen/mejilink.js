// Solution-first Mejilink puzzle generator (pure JS; Node + browser worker).
//
// Supports two styles:
//   - `'mejilink-pure'`: 100% classic Nikoli Mejilink (every tile enforces `unused borders = area`).
//   - `'mejilink'`: Mejilink with neutral (hatched, unclued) tiles pruned toward uniqueness so 8x8
//     scales cleanly across Beginner / Medium / Hard / Expert.
import { compile, solve, isSolved, encodeSolution, initialState } from '../logic.js';
import { TIERS, rate } from '../rating.js';
import { DR, DC } from '../constants.js';
import { canonicalizeMeji, findMejiChainBound } from '../variants/mejilink.js';

export const MEJILINK_STYLES = new Set(['mejilink', 'mejilink-pure']);

/** Precompute reusable scratch buffers & neighbor table for an `fr x fc` dual-face grid. */
function makeScratch(fr, fc) {
  const F = fr * fc;
  const nbr = new Int16Array(F * 4);
  for (let f = 0; f < F; f++) {
    const r = (f / fc) | 0, c = f % fc;
    for (let d = 0; d < 4; d++) {
      const nr = r + DR[d], nc = c + DC[d];
      nbr[f * 4 + d] = (nr >= 0 && nc >= 0 && nr < fr && nc < fc) ? nr * fc + nc : -1;
    }
  }
  return {
    fr, fc, F, nbr,
    seen: new Uint8Array(F),
    q: new Int16Array(F),
    vis: new Uint8Array(F),
    rem: new Uint8Array(F),
    inCur: new Uint8Array(F),
    fSeen: new Uint8Array(F),
    s2: new Uint8Array(F),
    q2: new Int16Array(F),
    isL: new Uint8Array(F * 4),
  };
}

/** True if dual-face binary mask `inS` (`1`=Inside, `0`=Outside) defines a single simple closed loop. */
function isSimpleLoopMask(S, inS) {
  const { fr, fc, F, nbr, seen, q } = S;
  seen.fill(0);
  let inComps = 0, inCnt = 0;
  for (let f0 = 0; f0 < F; f0++) {
    if (!inS[f0] || seen[f0]) continue;
    if (++inComps > 1) return false;
    seen[f0] = 1;
    let qh = 0, qt = 0;
    q[qt++] = f0;
    while (qh < qt) {
      const f = q[qh++];
      inCnt++;
      const f4 = f * 4;
      for (let d = 0; d < 4; d++) {
        const g = nbr[f4 + d];
        if (g >= 0 && inS[g] && !seen[g]) { seen[g] = 1; q[qt++] = g; }
      }
    }
  }
  if (inComps !== 1 || inCnt < 4) return false;

  seen.fill(0);
  for (let f0 = 0; f0 < F; f0++) {
    if (inS[f0] || seen[f0]) continue;
    let touchesBorder = false;
    seen[f0] = 1;
    let qh = 0, qt = 0;
    q[qt++] = f0;
    while (qh < qt) {
      const f = q[qh++];
      const r = (f / fc) | 0, c = f % fc;
      if (r === 0 || c === 0 || r === fr - 1 || c === fc - 1) touchesBorder = true;
      const f4 = f * 4;
      for (let d = 0; d < 4; d++) {
        const g = nbr[f4 + d];
        if (g >= 0 && !inS[g] && !seen[g]) { seen[g] = 1; q[qt++] = g; }
      }
    }
    if (!touchesBorder) return false;
  }

  // Forbid 2x2 checkerboard pinch (keeps every loop vertex degree <= 2)
  for (let r = 0; r < fr - 1; r++) {
    for (let c = 0; c < fc - 1; c++) {
      const a = inS[r * fc + c], b = inS[r * fc + c + 1];
      const d = inS[(r + 1) * fc + c], e = inS[(r + 1) * fc + c + 1];
      if (a === e && b === d && a !== b) return false;
    }
  }
  return true;
}

/** Sample a winding single-loop mask `inS` satisfying Mejilink's component parity & board-edge bounds. */
function sampleMejiLoopMask(S, rng, targetFill) {
  const { fr, fc, F, nbr, seen, q } = S;
  const inS = new Uint8Array(F).fill(1);
  const targetIn = Math.max(4, Math.round(F * targetFill) & ~1);
  let curIn = F;

  for (let s = 0; s < F * 8 && curIn > targetIn; s++) {
    const roll = rng();
    const cells = [];
    if (roll < 0.45) {
      cells.push((rng() * F) | 0);
    } else if (roll < 0.80) {
      if (rng() < 0.5 && fc >= 2) {
        const r = (rng() * fr) | 0, c = (rng() * (fc - 1)) | 0;
        cells.push(r * fc + c, r * fc + c + 1);
      } else if (fr >= 2) {
        const r = (rng() * (fr - 1)) | 0, c = (rng() * fc) | 0;
        cells.push(r * fc + c, (r + 1) * fc + c);
      }
    } else if (fr >= 2 && fc >= 2) {
      const r = (rng() * (fr - 1)) | 0, c = (rng() * (fc - 1)) | 0;
      cells.push(r * fc + c, r * fc + c + 1, (r + 1) * fc + c, (r + 1) * fc + c + 1);
    }
    if (!cells.length || !cells.every((f) => inS[f] === 1)) continue;
    for (let i = 0; i < cells.length; i++) inS[cells[i]] = 0;
    if (!isSimpleLoopMask(S, inS)) {
      for (let i = 0; i < cells.length; i++) inS[cells[i]] = 1;
    } else {
      curIn -= cells.length;
    }
  }

  const penalty = () => {
    let pen = 0;
    seen.fill(0);
    for (let f0 = 0; f0 < F; f0++) {
      if (seen[f0]) continue;
      const val = inS[f0];
      let area = 0, eBoard = 0;
      seen[f0] = 1;
      let qh = 0, qt = 0;
      q[qt++] = f0;
      while (qh < qt) {
        const f = q[qh++];
        area++;
        const f4 = f * 4;
        for (let d = 0; d < 4; d++) {
          const g = nbr[f4 + d];
          if (g < 0) { if (val === 0) eBoard++; continue; }
          if (inS[g] === val && !seen[g]) { seen[g] = 1; q[qt++] = g; }
        }
      }
      if (area < eBoard) pen += (eBoard - area) * 4;
      if (((area - eBoard) & 1) !== 0) pen += 3;
    }
    return pen;
  };

  let curPen = penalty();
  for (let s = 0; s < F * 6 && curPen > 0; s++) {
    const f = (rng() * F) | 0;
    inS[f] ^= 1;
    if (!isSimpleLoopMask(S, inS)) { inS[f] ^= 1; continue; }
    const np = penalty();
    if (np < curPen || (np === curPen && rng() < 0.25)) curPen = np;
    else inS[f] ^= 1;
  }
  return curPen === 0 ? inS : null;
}

/** Partition a Mejilink-compatible loop mask `inS` into valid polyomino tiles (`unused === area`). */
function carveMejiPartition(S, inS, rng, { maxTile = 8, avoidSmall = false, stepCap = 240 } = {}) {
  const { fr, fc, F, nbr, vis, rem, inCur, fSeen, s2, q2, isL } = S;
  for (let f = 0; f < F; f++) {
    const v = inS[f], f4 = f * 4;
    for (let d = 0; d < 4; d++) {
      const g = nbr[f4 + d];
      isL[f4 + d] = ((g >= 0 ? inS[g] : 0) !== v) ? 1 : 0;
    }
  }

  vis.fill(0);
  const meji = new Int16Array(F).fill(-1);
  let nextId = 0;

  for (let f0 = 0; f0 < F; f0++) {
    if (vis[f0]) continue;
    const comp = [f0];
    vis[f0] = 1;
    for (let qi = 0; qi < comp.length; qi++) {
      const f = comp[qi], f4 = f * 4;
      for (let d = 0; d < 4; d++) {
        const g = nbr[f4 + d];
        if (g >= 0 && !vis[g] && inS[g] === inS[f0]) { vis[g] = 1; comp.push(g); }
      }
    }

    rem.fill(0);
    for (let i = 0; i < comp.length; i++) rem[comp[i]] = 1;

    const compCheck = () => {
      for (let i = 0; i < comp.length; i++) s2[comp[i]] = 0;
      for (let i = 0; i < comp.length; i++) {
        const f = comp[i];
        if (!rem[f] || s2[f]) continue;
        let area = 0, fixedOff = 0;
        s2[f] = 1;
        let qh = 0, qt = 0;
        q2[qt++] = f;
        while (qh < qt) {
          const u = q2[qh++];
          area++;
          const u4 = u * 4;
          for (let d = 0; d < 4; d++) {
            const g = nbr[u4 + d];
            if (g >= 0 && rem[g]) { if (!s2[g]) { s2[g] = 1; q2[qt++] = g; } }
            else if (!isL[u4 + d]) fixedOff++;
          }
        }
        if (area < fixedOff || ((area - fixedOff) & 1) !== 0) return false;
      }
      return true;
    };

    const tiles = [];
    let steps = 0;
    const bt = () => {
      if (++steps > stepCap) return false;
      let seed = -1, bestPri = -1, remCount = 0;
      for (let i = 0; i < comp.length; i++) {
        const f = comp[i];
        if (!rem[f]) continue;
        remCount++;
        const f4 = f * 4;
        let openNbrs = 0, loopS = 0;
        for (let d = 0; d < 4; d++) {
          const g = nbr[f4 + d];
          if (g >= 0 && rem[g]) openNbrs++;
          loopS += isL[f4 + d];
        }
        const pri = (4 - openNbrs) * 10 + loopS;
        if (pri > bestPri) { bestPri = pri; seed = f; }
      }
      if (remCount === 0) return true;

      const cands = [];
      const seenBits = new Set();
      const cur = [seed];
      inCur[seed] = 1;

      const grow = (perim, loopCnt, bits) => {
        const area = cur.length;
        if (perim - loopCnt === area) {
          if (!seenBits.has(bits)) { seenBits.add(bits); cands.push(cur.slice()); }
        }
        if (area >= maxTile || cands.length >= 18) return;
        const front = [];
        for (let ci = 0; ci < cur.length; ci++) {
          const u4 = cur[ci] * 4;
          for (let d = 0; d < 4; d++) {
            const g = nbr[u4 + d];
            if (g >= 0 && rem[g] && !inCur[g] && !fSeen[g]) { fSeen[g] = 1; front.push(g); }
          }
        }
        for (let i = 0; i < front.length; i++) fSeen[front[i]] = 0;
        for (let i = front.length - 1; i > 0; i--) {
          const j = (rng() * (i + 1)) | 0;
          [front[i], front[j]] = [front[j], front[i]];
        }
        const lim = front.length < 3 ? front.length : 3;
        for (let i = 0; i < lim; i++) {
          const g = front[i], g4 = g * 4;
          let sh = 0, gl = 0;
          for (let d = 0; d < 4; d++) {
            gl += isL[g4 + d];
            const nb = nbr[g4 + d];
            if (nb >= 0 && inCur[nb]) sh++;
          }
          inCur[g] = 1; cur.push(g);
          grow(perim + 4 - 2 * sh, loopCnt + gl, bits | (1n << BigInt(g)));
          cur.pop(); inCur[g] = 0;
          if (cands.length >= 18) return;
        }
      };

      let sl = 0;
      for (let d = 0; d < 4; d++) sl += isL[seed * 4 + d];
      grow(4, sl, 1n << BigInt(seed));
      inCur[seed] = 0;

      for (let i = cands.length - 1; i > 0; i--) {
        const j = (rng() * (i + 1)) | 0;
        [cands[i], cands[j]] = [cands[j], cands[i]];
      }
      if (avoidSmall) {
        cands.sort((a, b) => (a.length <= 2 ? 1 : 0) - (b.length <= 2 ? 1 : 0));
      }

      for (let i = 0; i < cands.length; i++) {
        const tile = cands[i];
        for (let k = 0; k < tile.length; k++) rem[tile[k]] = 0;
        if (compCheck()) {
          tiles.push(tile);
          if (bt()) return true;
          tiles.pop();
        }
        for (let k = 0; k < tile.length; k++) rem[tile[k]] = 1;
      }
      return false;
    };

    if (!bt()) return null;
    for (let i = 0; i < tiles.length; i++) {
      for (let k = 0; k < tiles[i].length; k++) meji[tiles[i][k]] = nextId;
      nextId++;
    }
  }
  return canonicalizeMeji(Array.from(meji), fr, fc);
}

/** Build a new canonical signed `meji` array with tile IDs in `neutralSet` negated (unclued). */
function applyNeutralTiles(baseMeji, neutralSet, fr, fc) {
  if (!neutralSet.size) return baseMeji;
  const raw = new Array(baseMeji.length);
  for (let f = 0; f < baseMeji.length; f++) {
    const id = baseMeji[f];
    raw[f] = neutralSet.has(id) ? -(id + 1) : id;
  }
  return canonicalizeMeji(raw, fr, fc);
}

/** Generate one verified, rated Mejilink puzzle (`'mejilink'` with neutral tiles, or `'mejilink-pure'`). */
export function generateMejilinkPuzzle({
  style,
  rows,
  cols,
  rand,
  targetTier,
  wantUnsolved,
  allowUnsolved,
  effectiveMaxTier,
  deadline,
  maxAttempts,
  verifyMaxNodes,
  name,
}) {
  const fr = rows - 1, fc = cols - 1;
  if (fr < 2 || fc < 2) return null;
  const isPure = style === 'mejilink-pure';
  const wantHarder = targetTier === 'Hard' || targetTier === 'Expert' || wantUnsolved;
  const targetIdx = targetTier && !wantUnsolved ? TIERS.indexOf(targetTier) : -1;
  const S = makeScratch(fr, fc);

  let best = null;
  let attempts = 0;
  while (Date.now() < deadline && attempts < maxAttempts) {
    attempts++;
    const fill = wantHarder ? (0.36 + rand() * 0.34) : (0.38 + rand() * 0.40);
    const inS = sampleMejiLoopMask(S, rand, fill);
    if (!inS) continue;

    // Carve a valid full tile partition (every tile satisfies unused === area)
    const restarts = (isPure && wantHarder) ? 3 : 1;
    let baseMeji = null;
    let baseP = null;
    let bestTriv = Infinity;
    for (let rep = 0; rep < restarts; rep++) {
      const meji = carveMejiPartition(S, inS, rand, {
        maxTile: wantHarder ? 8 : 7,
        avoidSmall: wantHarder && (rep % 2 === 1),
      });
      if (!meji) continue;
      const P = compile({ name, rows, cols, clues: [], meji });
      if (P.mejiTiles.length < 4) continue;
      if (!isPure || !wantHarder) {
        baseMeji = meji; baseP = P; break;
      }
      const triv = findMejiChainBound(P, initialState(P)).length;
      if (triv < bestTriv) { bestTriv = triv; baseMeji = meji; baseP = P; }
    }
    if (!baseP) continue;

    let finalMeji = baseMeji;
    let finalP = baseP;

    if (!isPure) {
      // Prune a subset of tiles into neutral (unclued, hatched) tiles while preserving uniqueness!
      const totalTiles = baseP.mejiTiles.length;
      const minClued = Math.max(4, Math.ceil(totalTiles * 0.32));
      const maxDrop = Math.max(0, totalTiles - minClued);
      const wantDrop = targetTier === 'Beginner'
        ? Math.min(maxDrop, Math.max(1, Math.round(totalTiles * (0.15 + rand() * 0.15))))
        : targetTier === 'Medium'
          ? Math.min(maxDrop, Math.max(2, Math.round(totalTiles * (0.28 + rand() * 0.20))))
          : maxDrop; // Hard / Expert / Expert+ prune greedily toward uniqueness boundary

      const order = Array.from({ length: totalTiles }, (_, i) => i);
      for (let i = order.length - 1; i > 0; i--) {
        const j = (rand() * (i + 1)) | 0;
        [order[i], order[j]] = [order[j], order[i]];
      }
      const neutralSet = new Set();
      // For Hard/Expert, bias toward pruning tiles that trigger Turn-1 mejiChainBound first!
      if (wantHarder) {
        const trivHits = new Set(findMejiChainBound(baseP, initialState(baseP)).map((h) => h.info.tileIdx));
        order.sort((a, b) => (trivHits.has(b) ? 1 : 0) - (trivHits.has(a) ? 1 : 0));
      }
      for (let i = 0; i < order.length && neutralSet.size < wantDrop; i++) {
        if (Date.now() >= deadline) break;
        const tid = order[i];
        neutralSet.add(tid);
        const trialMeji = applyNeutralTiles(baseMeji, neutralSet, fr, fc);
        const trialP = compile({ name, rows, cols, clues: [], meji: trialMeji });
        const check = solve(trialP, { limit: 2, maxNodes: Math.min(verifyMaxNodes, 12000) });
        if (check.exceeded || check.count !== 1) {
          neutralSet.delete(tid);
        } else {
          finalMeji = trialMeji;
          finalP = trialP;
        }
      }
      // Require at least 1 neutral tile in the pruned style so boards actually feature the mechanic
      if (neutralSet.size === 0) continue;
    } else if (wantHarder) {
      // Pure Hard/Expert fast pre-filter: skip boards solved at Medium before running full solve()
      const rMed = rate(finalP, { maxTier: 'Medium' });
      if (rMed.solved) continue;
    }

    const res = solve(finalP, { limit: 2, maxNodes: verifyMaxNodes });
    if (res.exceeded || res.count !== 1) continue;
    if (!isSolved(finalP, res.solutions[0].e)) continue;

    const rated = rate(finalP);
    if (wantUnsolved) {
      if (rated.solved) continue;
    } else if (!allowUnsolved && !rated.solved) {
      continue;
    }

    const rIdx = TIERS.indexOf(rated.tier);
    if (!wantUnsolved && rIdx > effectiveMaxTier) continue;

    const cand = {
      name,
      rows,
      cols,
      clues: [],
      meji: finalMeji,
      solution: encodeSolution(finalP, res.solutions[0]),
      rules: rated.rules,
      tier: rated.tier,
      score: rated.score,
    };

    if (wantUnsolved || (targetIdx >= 0 && rIdx === targetIdx)) return cand;
    if (targetIdx < 0) return cand;
    if (!best || Math.abs(rIdx - targetIdx) < Math.abs(TIERS.indexOf(best.tier) - targetIdx)
      || (rIdx === TIERS.indexOf(best.tier) && cand.score > best.score)) {
      best = cand;
    }
  }
  return targetTier ? null : best;
}
