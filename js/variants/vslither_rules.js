// Vertex Slitherlink human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { UNKNOWN, LOOP, OFF, E_UNKNOWN, E_ON, E_OFF } from '../constants.js';

// ------------------------------------------------------------ Shared local helpers

/** True if edge `x` touches at least one Vertex Slitherlink clue's corner. */
export function isVslitherEdge(P, x) {
  if (!P.hasVslither || !P._evsOff) return false;
  return P._evsOff[x] < P._evsOff[x + 1];
}

/**
 * Determine corner status of vertex `u` from `st`:
 *   2 = visited (`LOOP`, via `st.cell[u] === LOOP` or any `E_ON` incident edge)
 *   1 = dead (`OFF`, via `st.cell[u] === OFF` or `< 2` open incident edges)
 *   0 = unknown (at least 2 open incident edges, 0 `E_ON` edges)
 */
function cornerStatus(P, st, u) {
  if (st.cell[u] === LOOP) return LOOP;
  if (st.cell[u] === OFF) return OFF;
  const ed = P.ed, nb = P.nb, e = st.e, cell = st.cell;
  const u4 = u * 4;
  let open = 0;
  for (let d = 0; d < 4; d++) {
    const x = ed[u4 + d];
    if (x < 0 || e[x] === E_OFF) continue;
    if (e[x] === E_ON) return LOOP;
    const w = nb[u4 + d];
    if (w >= 0 && cell[w] !== OFF) open++;
  }
  return open < 2 ? OFF : UNKNOWN;
}

/** Count total open (non-OFF, non-OFF-neighbor) incident edges of vertex `u`. */
function openDeg(P, st, u) {
  const ed = P.ed, nb = P.nb, e = st.e, cell = st.cell;
  const u4 = u * 4;
  let open = 0;
  for (let d = 0; d < 4; d++) {
    const x = ed[u4 + d];
    if (x < 0 || e[x] === E_OFF) continue;
    const w = nb[u4 + d];
    if (w >= 0 && cell[w] !== OFF) open++;
  }
  return open;
}

/** Push `E_OFF` for every open incident edge of `u` (and `['c', u, OFF]` if `u` is UNKNOWN). */
function pushCellOffSets(P, st, u, sets, seenEdge) {
  const ed = P.ed, e = st.e, u4 = u * 4;
  let added = 0;
  for (let d = 0; d < 4; d++) {
    const x = ed[u4 + d];
    if (x < 0 || e[x] !== E_UNKNOWN) continue;
    if (seenEdge && seenEdge.has(x)) continue;
    if (seenEdge) seenEdge.add(x);
    sets.push(['e', x, E_OFF]);
    added++;
  }
  if (added > 0 && st.cell[u] === UNKNOWN) sets.push(['c', u, OFF]);
  return added;
}

/** Push `E_ON` for all open incident edges of `u` when `u` has exactly 2 total open edges (and >= 1 UNKNOWN). */
function pushDeg2OnSets(P, st, u, sets, seenEdge) {
  const ed = P.ed, nb = P.nb, e = st.e, cell = st.cell, u4 = u * 4;
  let open = 0, unk = 0;
  const unkEdges = [];
  for (let d = 0; d < 4; d++) {
    const x = ed[u4 + d];
    if (x < 0 || e[x] === E_OFF) continue;
    const w = nb[u4 + d];
    if (w >= 0 && cell[w] === OFF) continue;
    open++;
    if (e[x] === E_UNKNOWN) { unk++; unkEdges.push(x); }
  }
  if (open !== 2 || unk === 0) return 0;
  let added = 0;
  for (let i = 0; i < unkEdges.length; i++) {
    const x = unkEdges[i];
    if (seenEdge && seenEdge.has(x)) continue;
    if (seenEdge) seenEdge.add(x);
    sets.push(['e', x, E_ON]);
    added++;
  }
  return added;
}

/** Summarize clue `k` corner statuses `{ vis, off, unk, c0..c3, s0..s3 }`. */
function clueStats(P, st, k) {
  const vc = P.vsCorners, k4 = k * 4;
  const c0 = vc[k4], c1 = vc[k4 + 1], c2 = vc[k4 + 2], c3 = vc[k4 + 3];
  const s0 = cornerStatus(P, st, c0);
  const s1 = cornerStatus(P, st, c1);
  const s2 = cornerStatus(P, st, c2);
  const s3 = cornerStatus(P, st, c3);
  let vis = 0, unk = 0, off = 0;
  if (s0 === LOOP) vis++; else if (s0 === OFF) off++; else unk++;
  if (s1 === LOOP) vis++; else if (s1 === OFF) off++; else unk++;
  if (s2 === LOOP) vis++; else if (s2 === OFF) off++; else unk++;
  if (s3 === LOOP) vis++; else if (s3 === OFF) off++; else unk++;
  return {
    vis, off, unk,
    corners: [c0, c1, c2, c3],
    stat: [s0, s1, s2, s3],
  };
}

/**
 * Compute corner overflow `needNew` for an UNKNOWN corner `ci` of clue `k`.
 * Optionally treat corners in `extraVisMask` (4-bit mask) as already visited.
 * Returns `{ outOpen, visSideOpen, needNew, totalOpen }`.
 */
function cornerOverflowInfo(P, st, k, ci, stat, extraVisMask = 0) {
  const k4 = k * 4;
  const vc = P.vsCorners, ve = P.vsEdges;
  const u = vc[k4 + ci];
  const sA = ve[k4 + ci];
  const sB = ve[k4 + ((ci + 3) & 3)];
  const ciA = (ci + 1) & 3;
  const ciB = (ci + 3) & 3;
  const ed = P.ed, nb = P.nb, e = st.e, cell = st.cell, u4 = u * 4;
  let outOpen = 0, visSideOpen = 0, totalOpen = 0;
  for (let d = 0; d < 4; d++) {
    const x = ed[u4 + d];
    if (x < 0 || e[x] === E_OFF) continue;
    const w = nb[u4 + d];
    if (w < 0 || cell[w] === OFF) continue;
    totalOpen++;
    if (x === sA) {
      if (stat[ciA] === LOOP || (extraVisMask & (1 << ciA))) visSideOpen++;
    } else if (x === sB) {
      if (stat[ciB] === LOOP || (extraVisMask & (1 << ciB))) visSideOpen++;
    } else {
      outOpen++;
    }
  }
  const needNew = Math.max(0, 2 - outOpen - visSideOpen);
  return { outOpen, visSideOpen, needNew, totalOpen };
}

/**
 * Simulate making corner `ci` OFF on clue `k`: return `{ killed, deadMask, victims }`
 * counting all UNKNOWN corners of `k` that cascade to `< 2` open edges.
 */
function cornerKillCascade(P, st, k, ci, stat) {
  const k4 = k * 4;
  const vc = P.vsCorners, ve = P.vsEdges, e = st.e;
  const deg = [0, 0, 0, 0];
  for (let cj = 0; cj < 4; cj++) {
    if (stat[cj] === UNKNOWN) deg[cj] = openDeg(P, st, vc[k4 + cj]);
  }
  let deadMask = 1 << ci;
  let killed = 1;
  const victims = [];
  let grew = true;
  while (grew) {
    grew = false;
    for (let cj = 0; cj < 4; cj++) {
      if ((deadMask & (1 << cj)) || stat[cj] !== UNKNOWN) continue;
      let remDeg = deg[cj];
      const sNext = ve[k4 + cj];
      if (sNext >= 0 && e[sNext] !== E_OFF && (deadMask & (1 << ((cj + 1) & 3)))) remDeg--;
      const sPrev = ve[k4 + ((cj + 3) & 3)];
      if (sPrev >= 0 && e[sPrev] !== E_OFF && (deadMask & (1 << ((cj + 3) & 3)))) remDeg--;
      if (remDeg < 2) {
        deadMask |= (1 << cj);
        killed++;
        victims.push(vc[k4 + cj]);
        grew = true;
      }
    }
  }
  return { killed, deadMask, victims };
}

/** Return unique neighboring vslither clue indices `k2 !== k1` sharing >= 1 corner with `k1`. */
function neighborClues(P, k1) {
  const vc = P.vsCorners, k4 = k1 * 4;
  const vOff = P.vsVertexOff, vData = P.vsVertexData;
  const out = [];
  for (let ci = 0; ci < 4; ci++) {
    const u = vc[k4 + ci];
    for (let j = vOff[u], end = vOff[u + 1]; j < end; j++) {
      const k2 = vData[j];
      if (k2 !== k1 && !out.includes(k2)) out.push(k2);
    }
  }
  return out;
}

// ------------------------------------------------------------ Contradiction check

/** Fast contradiction check for `imagine.js` and `rating.js`. */
export function vslitherContradiction(P, st) {
  if (!P.hasVslither) return null;
  const list = P.vslither;
  const K = list.length;
  const stats = new Array(K);
  for (let k = 0; k < K; k++) {
    const vs = list[k];
    const cs = clueStats(P, st, k);
    stats[k] = cs;
    if (cs.vis > vs.n) return { kind: 'vslitherBroken', face: vs.f, n: vs.n, over: true, got: cs.vis };
    if (cs.vis + cs.unk < vs.n) return { kind: 'vslitherBroken', face: vs.f, n: vs.n, over: false, avail: cs.vis + cs.unk };
    // Check if corner overflow kills too many unknown corners
    if (cs.vis < vs.n && cs.unk > 0) {
      let usable = 0;
      for (let ci = 0; ci < 4; ci++) {
        if (cs.stat[ci] !== UNKNOWN) continue;
        const ov = cornerOverflowInfo(P, st, k, ci, cs.stat);
        if (ov.totalOpen >= 2 && cs.vis + 1 + ov.needNew <= vs.n) usable++;
      }
      if (cs.vis + usable < vs.n) {
        return { kind: 'vslitherBroken', face: vs.f, n: vs.n, over: false, avail: cs.vis + usable };
      }
    }
  }
  // Adjacent pair difference bound: rem1 - rem2 cannot exceed |U_only1|
  for (let k1 = 0; k1 < K; k1++) {
    const nbs = neighborClues(P, k1);
    const s1 = stats[k1], vs1 = list[k1];
    const rem1 = vs1.n - s1.vis;
    for (let j = 0; j < nbs.length; j++) {
      const k2 = nbs[j];
      if (k2 <= k1) continue;
      const s2 = stats[k2], vs2 = list[k2];
      const rem2 = vs2.n - s2.vis;
      let only1 = 0, only2 = 0;
      for (let ci = 0; ci < 4; ci++) {
        if (s1.stat[ci] === UNKNOWN && !s2.corners.includes(s1.corners[ci])) only1++;
        if (s2.stat[ci] === UNKNOWN && !s1.corners.includes(s2.corners[ci])) only2++;
      }
      if (rem1 - rem2 > only1) {
        return { kind: 'vslitherBroken', face: vs1.f, face2: vs2.f, n: vs1.n, n2: vs2.n, over: false, mode: 'pairDiff' };
      }
      if (rem2 - rem1 > only2) {
        return { kind: 'vslitherBroken', face: vs2.f, face2: vs1.f, n: vs2.n, n2: vs1.n, over: false, mode: 'pairDiff' };
      }
    }
  }
  return null;
}

// ------------------------------------------------------------ Named human rules

/** 1. `vslitherZero` (Beginner, w=2): 0 square -> cross out all open edges incident to its 4 corners. */
function findVslitherZero(P, st) {
  if (!P.hasVslither) return [];
  const out = [];
  const list = P.vslither, vc = P.vsCorners;
  for (let k = 0; k < list.length; k++) {
    const vs = list[k];
    if (vs.n !== 0) continue;
    const k4 = k * 4;
    const sets = [];
    const seen = new Set();
    for (let ci = 0; ci < 4; ci++) pushCellOffSets(P, st, vc[k4 + ci], sets, seen);
    if (sets.length) out.push({ sets, info: { face: vs.f, n: 0 } });
  }
  return out;
}

/**
 * 2. `vslitherOneSides` (Beginner, w=3):
 * When only 1 more corner can be visited (`n - vis === 1`), any side of the square connecting two
 * still-UNKNOWN corners cannot be drawn (it would visit both endpoints, overshooting `n`).
 */
function findVslitherOneSides(P, st) {
  if (!P.hasVslither) return [];
  const out = [];
  const list = P.vslither, ve = P.vsEdges, e = st.e;
  for (let k = 0; k < list.length; k++) {
    const vs = list[k];
    if (vs.n === 0) continue;
    const cs = clueStats(P, st, k);
    if (vs.n - cs.vis !== 1) continue;
    const k4 = k * 4;
    const sets = [];
    for (let d = 0; d < 4; d++) {
      const sx = ve[k4 + d];
      if (sx < 0 || e[sx] !== E_UNKNOWN) continue;
      if (cs.stat[d] === UNKNOWN && cs.stat[(d + 1) & 3] === UNKNOWN) {
        sets.push(['e', sx, E_OFF]);
      }
    }
    if (sets.length) {
      out.push({ sets, info: { face: vs.f, n: vs.n, vis: cs.vis } });
    }
  }
  return out;
}

/**
 * 3. `vslitherSatisfied` (Beginner, w=4):
 * When a clue `n >= 1` already has `n` visited corners, every remaining corner must be unvisited,
 * so cross out all open edges incident to those remaining corners.
 */
function findVslitherSatisfied(P, st) {
  if (!P.hasVslither) return [];
  const out = [];
  const list = P.vslither;
  for (let k = 0; k < list.length; k++) {
    const vs = list[k];
    if (vs.n === 0) continue;
    const cs = clueStats(P, st, k);
    if (cs.vis !== vs.n || cs.unk === 0) continue;
    const sets = [];
    const seen = new Set();
    const closedCorners = [];
    for (let ci = 0; ci < 4; ci++) {
      if (cs.stat[ci] === UNKNOWN) {
        if (pushCellOffSets(P, st, cs.corners[ci], sets, seen) > 0) closedCorners.push(cs.corners[ci]);
      }
    }
    if (sets.length) out.push({ sets, info: { face: vs.f, n: vs.n, corners: closedCorners } });
  }
  return out;
}

/**
 * 4. `vslitherCornerComplete` (Beginner, w=5):
 * When `vis + unk === n` (every remaining unvisited corner must be visited — e.g. a 4, or a 3 with 1 dead corner),
 * any required corner with only 2 open edges left must draw both edges.
 */
function findVslitherCornerComplete(P, st) {
  if (!P.hasVslither) return [];
  const out = [];
  const list = P.vslither;
  for (let k = 0; k < list.length; k++) {
    const vs = list[k];
    if (vs.n === 0) continue;
    const cs = clueStats(P, st, k);
    if (cs.unk === 0 || cs.vis + cs.unk !== vs.n) continue;
    const sets = [];
    const seen = new Set();
    const forcedCorners = [];
    for (let ci = 0; ci < 4; ci++) {
      if (cs.stat[ci] === UNKNOWN) {
        if (pushDeg2OnSets(P, st, cs.corners[ci], sets, seen) > 0) forcedCorners.push(cs.corners[ci]);
      }
    }
    if (sets.length) {
      out.push({ sets, info: { face: vs.f, n: vs.n, off: cs.off, corners: forcedCorners } });
    }
  }
  return out;
}

/**
 * 5. `vslitherCornerOverflow` (Medium, w=10):
 * An UNKNOWN corner `u` of clue `n` has so few exits outside the square (or to already-visited corners)
 * that visiting `u` would force `vis + 1 + needNew > n` corners of the square onto the loop
 * (e.g. a 2 in a board corner -> visiting the corner forces 3 corners). Cross out all open edges of `u`.
 */
function findVslitherCornerOverflow(P, st) {
  if (!P.hasVslither) return [];
  const out = [];
  const list = P.vslither;
  for (let k = 0; k < list.length; k++) {
    const vs = list[k];
    if (vs.n === 0 || vs.n === 4) continue;
    const cs = clueStats(P, st, k);
    if (cs.vis >= vs.n || cs.unk === 0) continue;
    for (let ci = 0; ci < 4; ci++) {
      if (cs.stat[ci] !== UNKNOWN) continue;
      const ov = cornerOverflowInfo(P, st, k, ci, cs.stat);
      if (ov.totalOpen < 2 || ov.needNew <= 0) continue;
      if (cs.vis + 1 + ov.needNew <= vs.n) continue;
      const sets = [];
      const u = cs.corners[ci];
      if (pushCellOffSets(P, st, u, sets, null) > 0) {
        out.push({
          sets,
          info: { face: vs.f, n: vs.n, cell: u, vis: cs.vis, forced: cs.vis + 1 + ov.needNew },
        });
      }
    }
  }
  return out;
}

/**
 * 6. `vslitherForcedShare` (Medium, w=13):
 * When clue `f1` has `vis1 + unk1 === n1` (all its remaining unknown corners are forced visited — e.g. a 4,
 * or a 3 with 1 dead corner), any shared forced-visited corner(s) count toward a neighboring clue `f2`:
 *  - `vis2_eff === n2` -> cross out all open edges of `f2`'s other unvisited corners (`4` next to `2`, `4` diag `1`).
 *  - `n2 - vis2_eff === 1` -> cross out any side of `f2` between two remaining unforced unknown corners (`4` next to `3`).
 *  - corner overflow on `f2` given `vis2_eff` -> cross out the overflowing unforced corner.
 */
function findVslitherForcedShare(P, st) {
  if (!P.hasVslither) return [];
  const out = [];
  const list = P.vslither, ve = P.vsEdges, e = st.e;
  const K = list.length;
  const stats = new Array(K);
  for (let k = 0; k < K; k++) stats[k] = clueStats(P, st, k);

  for (let k1 = 0; k1 < K; k1++) {
    const vs1 = list[k1], s1 = stats[k1];
    if (vs1.n === 0 || s1.unk === 0 || s1.vis + s1.unk !== vs1.n) continue;
    const forcedSet = new Set();
    for (let ci = 0; ci < 4; ci++) if (s1.stat[ci] === UNKNOWN) forcedSet.add(s1.corners[ci]);

    const nbs = neighborClues(P, k1);
    for (let j = 0; j < nbs.length; j++) {
      const k2 = nbs[j];
      const vs2 = list[k2], s2 = stats[k2];
      if (vs2.n === 0 || s2.unk === 0) continue;
      let sharedCount = 0;
      let sharedMask = 0;
      const sharedCells = [];
      for (let ci = 0; ci < 4; ci++) {
        if (s2.stat[ci] === UNKNOWN && forcedSet.has(s2.corners[ci])) {
          sharedCount++;
          sharedMask |= (1 << ci);
          sharedCells.push(s2.corners[ci]);
        }
      }
      if (sharedCount === 0) continue;
      const visEff = s2.vis + sharedCount;

      if (visEff === vs2.n) {
        const sets = [];
        const seen = new Set();
        for (let ci = 0; ci < 4; ci++) {
          if (s2.stat[ci] === UNKNOWN && !(sharedMask & (1 << ci))) {
            pushCellOffSets(P, st, s2.corners[ci], sets, seen);
          }
        }
        if (sets.length) {
          out.push({
            sets,
            info: { face: vs1.f, n: vs1.n, face2: vs2.f, n2: vs2.n, shared: sharedCells, mode: 'satisfy' },
          });
        }
      } else if (vs2.n - visEff === 1) {
        const k24 = k2 * 4;
        const sets = [];
        for (let d = 0; d < 4; d++) {
          const sx = ve[k24 + d];
          if (sx < 0 || e[sx] !== E_UNKNOWN) continue;
          const d2 = (d + 1) & 3;
          if (s2.stat[d] === UNKNOWN && s2.stat[d2] === UNKNOWN
            && !(sharedMask & (1 << d)) && !(sharedMask & (1 << d2))) {
            sets.push(['e', sx, E_OFF]);
          }
        }
        if (sets.length) {
          out.push({
            sets,
            info: { face: vs1.f, n: vs1.n, face2: vs2.f, n2: vs2.n, shared: sharedCells, mode: 'oneSide' },
          });
        }
      } else if (visEff < vs2.n) {
        for (let ci = 0; ci < 4; ci++) {
          if (s2.stat[ci] !== UNKNOWN || (sharedMask & (1 << ci))) continue;
          const ov = cornerOverflowInfo(P, st, k2, ci, s2.stat, sharedMask);
          if (ov.totalOpen >= 2 && ov.needNew > 0 && visEff + 1 + ov.needNew > vs2.n) {
            const sets = [];
            const u = s2.corners[ci];
            if (pushCellOffSets(P, st, u, sets, null) > 0) {
              out.push({
                sets,
                info: { face: vs1.f, n: vs1.n, face2: vs2.f, n2: vs2.n, shared: sharedCells, cell: u, forced: visEff + 1 + ov.needNew, mode: 'overflow' },
              });
            }
          }
        }
      }
    }
  }
  return out;
}

/**
 * 7. `vslitherCornerExit` (Medium, w=16):
 * Suppose corner `u` of clue `f` (`n` in {2, 3}) MUST be visited (already LOOP with 0 ON edges,
 * or `f` needs all remaining corners, or a neighbor needs all its corners, or skipping `u` starves `f`),
 * AND `u` has exactly 3 open edges: its 2 sides along `f` (`sA` to `uA`, `sB` to `uB`) plus 1 outer edge `e_out`.
 * If taking BOTH sides `sA` and `sB` along `f` would visit more than `n` corners of `f`
 * (including any degree-2 cascade through `uA` or `uB` onto the 4th corner — e.g. a `3` in a board corner!),
 * then `u` cannot skip `e_out`, so `e_out` MUST be `E_ON`.
 */
function findVslitherCornerExit(P, st) {
  if (!P.hasVslither) return [];
  const out = [];
  const list = P.vslither, ve = P.vsEdges, ed = P.ed, nb = P.nb, e = st.e, cell = st.cell;
  const K = list.length;
  const stats = new Array(K);
  const forcedByClue = new Map(); // vertex -> clue index forcing it visited via vis+unk===n
  for (let k = 0; k < K; k++) {
    const cs = clueStats(P, st, k);
    stats[k] = cs;
    if (list[k].n > 0 && cs.unk > 0 && cs.vis + cs.unk === list[k].n) {
      for (let ci = 0; ci < 4; ci++) {
        if (cs.stat[ci] === UNKNOWN && !forcedByClue.has(cs.corners[ci])) {
          forcedByClue.set(cs.corners[ci], k);
        }
      }
    }
  }

  for (let k = 0; k < K; k++) {
    const vs = list[k];
    if (vs.n !== 2 && vs.n !== 3) continue;
    const cs = stats[k];
    if (cs.vis >= vs.n) continue;
    const k4 = k * 4;

    for (let ci = 0; ci < 4; ci++) {
      const u = cs.corners[ci];
      if (cs.stat[ci] === OFF) continue;
      // Check if u has 0 ON edges (or 1 ON edge? If 1 ON edge and 3 open total, wait: if 1 ON edge is outside, e_out is already ON; handle 0 ON edges)
      const sA = ve[k4 + ci];
      const sB = ve[k4 + ((ci + 3) & 3)];
      if (sA < 0 || sB < 0 || e[sA] !== E_UNKNOWN || e[sB] !== E_UNKNOWN) continue;
      const ciA = (ci + 1) & 3, ciB = (ci + 3) & 3, ciOpp = (ci + 2) & 3;
      if (cs.stat[ciA] === OFF || cs.stat[ciB] === OFF) continue;

      // Count open edges of u: need sA, sB, and exactly ONE outer edge eOut (E_UNKNOWN)
      const u4 = u * 4;
      let eOut = -1, outCnt = 0, onCnt = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || e[x] === E_OFF) continue;
        const w = nb[u4 + d];
        if (w < 0 || cell[w] === OFF) continue;
        if (e[x] === E_ON) onCnt++;
        if (x !== sA && x !== sB) { outCnt++; eOut = x; }
      }
      if (onCnt > 0 || outCnt !== 1 || eOut < 0 || e[eOut] !== E_UNKNOWN) continue;

      // Check whether taking BOTH sA and sB forces > vs.n corners of `vs` onto the loop
      let visMask = 0;
      for (let cj = 0; cj < 4; cj++) if (cs.stat[cj] === LOOP) visMask |= (1 << cj);
      visMask |= (1 << ci) | (1 << ciA) | (1 << ciB);
      // If uA or uB has only 2 open edges and BOTH are sides of `vs`, visiting uA/uB forces the opposite corner ciOpp too!
      if (!(visMask & (1 << ciOpp)) && cs.stat[ciOpp] !== OFF) {
        const sAOpp = ve[k4 + ciA];
        const sBOpp = ve[k4 + ciOpp];
        if ((cs.stat[ciA] === UNKNOWN && openDeg(P, st, cs.corners[ciA]) === 2 && sAOpp >= 0 && e[sAOpp] !== E_OFF)
          || (cs.stat[ciB] === UNKNOWN && openDeg(P, st, cs.corners[ciB]) === 2 && sBOpp >= 0 && e[sBOpp] !== E_OFF)) {
          visMask |= (1 << ciOpp);
        }
      }
      const forcedCnt = ((visMask & 1) + ((visMask >> 1) & 1) + ((visMask >> 2) & 1) + ((visMask >> 3) & 1));
      if (forcedCnt <= vs.n) continue;

      // Verify why `u` MUST be visited
      let why = null, srcFace = -1, srcN = 0, victim = -1;
      if (cs.stat[ci] === LOOP) {
        why = 'alreadyLoop';
      } else if (cs.vis + cs.unk === vs.n) {
        why = 'selfNeed';
      } else if (forcedByClue.has(u)) {
        const srcK = forcedByClue.get(u);
        why = 'neighborNeed';
        srcFace = list[srcK].f;
        srcN = list[srcK].n;
      } else {
        const casc = cornerKillCascade(P, st, k, ci, cs.stat);
        if (cs.vis + cs.unk - casc.killed < vs.n) {
          why = 'protect';
          victim = casc.victims[0] ?? -1;
        }
      }
      if (!why) continue;

      out.push({
        sets: [['e', eOut, E_ON]],
        info: { face: vs.f, n: vs.n, cell: u, forcedCnt, why, srcFace, srcN, victim },
      });
    }
  }
  return out;
}

/**
 * 8. `vslitherAdjDiff` (Medium, w=18):
 * Two neighboring clues `f1, f2` (orthogonal or diagonal) with remaining unknown needs `rem1, rem2`:
 * when `rem1 - rem2 === |U_only1|` (`U_only1` = unknown corners in `f1 \ f2`, `U_only2` = in `f2 \ f1`),
 * every corner in `U_only2` must be OFF (cross out all open edges) and every corner in `U_only1` must be LOOP
 * (draw both open edges if degree 2). Classic example: adjacent `3` and `1` kills both far corners of the `1`.
 */
function findVslitherAdjDiff(P, st) {
  if (!P.hasVslither) return [];
  const out = [];
  const list = P.vslither;
  const K = list.length;
  const stats = new Array(K);
  for (let k = 0; k < K; k++) stats[k] = clueStats(P, st, k);

  for (let k1 = 0; k1 < K; k1++) {
    const vs1 = list[k1], s1 = stats[k1];
    const rem1 = vs1.n - s1.vis;
    if (rem1 <= 0 || s1.unk === 0 || s1.vis + s1.unk === vs1.n) continue;
    const nbs = neighborClues(P, k1);
    for (let j = 0; j < nbs.length; j++) {
      const k2 = nbs[j];
      const vs2 = list[k2], s2 = stats[k2];
      const rem2 = vs2.n - s2.vis;
      if (rem2 <= 0 || s2.unk === 0 || s2.vis + s2.unk === vs2.n) continue;
      if (rem1 <= rem2) continue;

      const only1 = [], only2 = [], shared = [];
      for (let ci = 0; ci < 4; ci++) {
        const u = s1.corners[ci];
        if (s1.stat[ci] !== UNKNOWN) continue;
        if (s2.corners.includes(u)) shared.push(u);
        else only1.push(u);
      }
      if (shared.length === 0) continue;
      for (let ci = 0; ci < 4; ci++) {
        const u = s2.corners[ci];
        if (s2.stat[ci] !== UNKNOWN) continue;
        if (!s1.corners.includes(u)) only2.push(u);
      }
      if (rem1 - rem2 !== only1.length) continue;

      const sets = [];
      const seen = new Set();
      for (let i = 0; i < only2.length; i++) pushCellOffSets(P, st, only2[i], sets, seen);
      for (let i = 0; i < only1.length; i++) pushDeg2OnSets(P, st, only1[i], sets, seen);
      if (sets.length) {
        out.push({
          sets,
          info: {
            face: vs1.f, n: vs1.n, rem1,
            face2: vs2.f, n2: vs2.n, rem2,
            only1, only2, shared,
          },
        });
      }
    }
  }
  return out;
}

/**
 * 9. `vslitherAdjCap` (Hard, w=26):
 * On two orthogonally adjacent clues `f1, f2` sharing 2 unknown corners:
 * if `f1` forces at least `sMin = rem1 - |U_only1| >= 1` shared corners to be visited,
 * then `f2`'s two far unknown corners `U_only2 = {w1, w2}` can have at most `p2Max = rem2 - sMin` visited.
 * When `p2Max === 1`, the far side `w1-w2` of `f2` cannot be `E_ON` (e.g. adjacent `3` and `2` -> far side of `2` is OFF!).
 */
function findVslitherAdjCap(P, st) {
  if (!P.hasVslither) return [];
  const out = [];
  const list = P.vslither, ve = P.vsEdges, e = st.e;
  const K = list.length;
  const stats = new Array(K);
  for (let k = 0; k < K; k++) stats[k] = clueStats(P, st, k);

  for (let k1 = 0; k1 < K; k1++) {
    const vs1 = list[k1], s1 = stats[k1];
    const rem1 = vs1.n - s1.vis;
    if (rem1 <= 0 || s1.unk === 0 || s1.vis + s1.unk === vs1.n) continue;
    const nbs = neighborClues(P, k1);
    for (let j = 0; j < nbs.length; j++) {
      const k2 = nbs[j];
      const vs2 = list[k2], s2 = stats[k2];
      const rem2 = vs2.n - s2.vis;
      if (rem2 <= 1 || s2.unk === 0 || s2.vis + s2.unk === vs2.n) continue;

      let only1Cnt = 0, sharedCnt = 0;
      const sharedMask2 = [false, false, false, false];
      for (let ci = 0; ci < 4; ci++) {
        const u = s1.corners[ci];
        if (s1.stat[ci] !== UNKNOWN) continue;
        const idx2 = s2.corners.indexOf(u);
        if (idx2 >= 0) { sharedCnt++; sharedMask2[idx2] = true; }
        else only1Cnt++;
      }
      if (sharedCnt < 2) continue;
      const sMin = rem1 - only1Cnt;
      if (sMin < 1) continue;
      const p2Max = rem2 - sMin;
      if (p2Max !== 1) continue;

      // Cross out any side of f2 connecting two non-shared UNKNOWN corners
      const k24 = k2 * 4;
      const sets = [];
      for (let d = 0; d < 4; d++) {
        const sx = ve[k24 + d];
        if (sx < 0 || e[sx] !== E_UNKNOWN) continue;
        const d2 = (d + 1) & 3;
        if (s2.stat[d] === UNKNOWN && s2.stat[d2] === UNKNOWN && !sharedMask2[d] && !sharedMask2[d2]) {
          sets.push(['e', sx, E_OFF]);
        }
      }
      if (sets.length) {
        out.push({
          sets,
          info: { face: vs1.f, n: vs1.n, face2: vs2.f, n2: vs2.n, sMin },
        });
      }
    }
  }
  return out;
}

/**
 * 10. `vslitherCornerProtect` (Hard, w=30):
 * If leaving corner `u` of clue `f` unvisited would cascade-kill adjacent degree-2 corners of `f`
 * leaving fewer than `n` corners available, then `u` MUST be visited:
 *  - If `u` itself has only 2 open edges -> draw both (`mode: 'deg2'`).
 *  - If `u` is shared with a neighboring clue `f2` and counting `u` as visited satisfies `f2` (`vis2 + 1 === n2`)
 *    or reduces `f2` to `rem = 1` (`n2 - (vis2 + 1) === 1`), emit the forced `E_OFF` edges on `f2`!
 *    (Classic: `2` in a board corner with `NW` dead -> `SE` is forced visited -> satisfies a diagonal `1`!)
 */
function findVslitherCornerProtect(P, st) {
  if (!P.hasVslither) return [];
  const out = [];
  const list = P.vslither, ve = P.vsEdges, e = st.e;
  const K = list.length;
  const stats = new Array(K);
  for (let k = 0; k < K; k++) stats[k] = clueStats(P, st, k);

  for (let k = 0; k < K; k++) {
    const vs = list[k], cs = stats[k];
    if (vs.n === 0 || cs.unk === 0 || cs.vis >= vs.n || cs.vis + cs.unk === vs.n) continue;
    for (let ci = 0; ci < 4; ci++) {
      if (cs.stat[ci] !== UNKNOWN) continue;
      const casc = cornerKillCascade(P, st, k, ci, cs.stat);
      if (casc.killed < 2 || cs.vis + cs.unk - casc.killed >= vs.n) continue;
      const u = cs.corners[ci];

      // Mode A: u itself has degree 2 -> draw both open edges
      const deg2Sets = [];
      if (pushDeg2OnSets(P, st, u, deg2Sets, null) > 0) {
        out.push({
          sets: deg2Sets,
          info: { face: vs.f, n: vs.n, cell: u, victims: casc.victims, mode: 'deg2' },
        });
        continue;
      }

      // Mode B: u is shared with a neighboring clue f2
      const vOff = P.vsVertexOff, vData = P.vsVertexData;
      for (let j = vOff[u], end = vOff[u + 1]; j < end; j++) {
        const k2 = vData[j];
        if (k2 === k) continue;
        const vs2 = list[k2], s2 = stats[k2];
        if (vs2.n === 0 || s2.unk === 0) continue;
        const vis2Eff = s2.vis + 1;
        if (vis2Eff === vs2.n) {
          const sets = [];
          const seen = new Set();
          for (let cj = 0; cj < 4; cj++) {
            if (s2.stat[cj] === UNKNOWN && s2.corners[cj] !== u) {
              pushCellOffSets(P, st, s2.corners[cj], sets, seen);
            }
          }
          if (sets.length) {
            out.push({
              sets,
              info: { face: vs.f, n: vs.n, face2: vs2.f, n2: vs2.n, cell: u, victims: casc.victims, mode: 'satisfyNeighbor' },
            });
          }
        } else if (vs2.n - vis2Eff === 1) {
          const k24 = k2 * 4;
          const sets = [];
          for (let d = 0; d < 4; d++) {
            const sx = ve[k24 + d];
            if (sx < 0 || e[sx] !== E_UNKNOWN) continue;
            const d2 = (d + 1) & 3;
            if (s2.stat[d] === UNKNOWN && s2.stat[d2] === UNKNOWN
              && s2.corners[d] !== u && s2.corners[d2] !== u) {
              sets.push(['e', sx, E_OFF]);
            }
          }
          if (sets.length) {
            out.push({
              sets,
              info: { face: vs.f, n: vs.n, face2: vs2.f, n2: vs2.n, cell: u, victims: casc.victims, mode: 'oneSideNeighbor' },
            });
          }
        }
      }
    }
  }
  return out;
}

export const VSLITHER_RULES = [
  { id: 'vslitherZero', tier: 'Beginner', weight: 2, label: 'a 0 square cannot touch the loop at any of its 4 corners, so all edges incident to its corners are crossed out', find: findVslitherZero, vslitherOnly: true },
  { id: 'vslitherOneSides', tier: 'Beginner', weight: 3, label: 'when only 1 more corner of a square can be visited, no edge between two unvisited corners can be on the loop', find: findVslitherOneSides, vslitherOnly: true },
  { id: 'vslitherSatisfied', tier: 'Beginner', weight: 4, label: 'once n corners of a square are visited, all edges incident to its remaining corners are crossed out', find: findVslitherSatisfied, vslitherOnly: true },
  { id: 'vslitherCornerComplete', tier: 'Beginner', weight: 5, label: 'when every remaining corner of a square must be visited, any required corner with only 2 open edges must draw both', find: findVslitherCornerComplete, vslitherOnly: true },
  { id: 'vslitherCornerOverflow', tier: 'Medium', weight: 10, label: 'cross out any corner whose limited outer exits would force too many corners of the square onto the loop', find: findVslitherCornerOverflow, vslitherOnly: true },
  { id: 'vslitherForcedShare', tier: 'Medium', weight: 13, label: 'a clue that needs all of its remaining corners forces shared corners visited on neighboring clues', find: findVslitherForcedShare, vslitherOnly: true },
  { id: 'vslitherCornerExit', tier: 'Medium', weight: 16, label: 'a forced-visited corner with only one outer exit must take it when using both square sides would overshoot the clue', find: findVslitherCornerExit, vslitherOnly: true },
  { id: 'vslitherAdjDiff', tier: 'Medium', weight: 18, label: 'when two neighboring clues differ by the exact number of private corners on the larger clue, all private corners are forced', find: findVslitherAdjDiff, vslitherOnly: true },
  { id: 'vslitherAdjCap', tier: 'Hard', weight: 26, label: 'when a neighbor forces at least one shared corner visited, the other clue cannot use its far side if that would starve the shared corners', find: findVslitherAdjCap, vslitherOnly: true },
  { id: 'vslitherCornerProtect', tier: 'Hard', weight: 30, label: 'a corner cannot be skipped if doing so would trap adjacent degree-2 corners and leave too few corners for the clue', find: findVslitherCornerProtect, vslitherOnly: true },
];

const EASY_VS_RULES = [
  ['vslitherZero', findVslitherZero],
  ['vslitherOneSides', findVslitherOneSides],
  ['vslitherSatisfied', findVslitherSatisfied],
  ['vslitherCornerComplete', findVslitherCornerComplete],
];

const MED_VS_RULES = [
  ['vslitherCornerOverflow', findVslitherCornerOverflow],
  ['vslitherForcedShare', findVslitherForcedShare],
  ['vslitherCornerExit', findVslitherCornerExit],
  ['vslitherAdjDiff', findVslitherAdjDiff],
];

/** Fast easy-rule hook for `imagineTrace` / `imagineChain`. */
export function findEasyVslitherStep(P, st, tryEmit) {
  for (let r = 0; r < EASY_VS_RULES.length; r++) {
    const [id, fn] = EASY_VS_RULES[r];
    const hits = fn(P, st);
    for (let i = 0; i < hits.length; i++) {
      const em = tryEmit(id, hits[i].sets, hits[i].info);
      if (em) return em;
    }
  }
  return null;
}

/** Medium-rule hook allowed inside Expert `imagineChain`. */
export function findMediumVslitherStep(P, st, tryEmit) {
  for (let r = 0; r < MED_VS_RULES.length; r++) {
    const [id, fn] = MED_VS_RULES[r];
    const hits = fn(P, st);
    for (let i = 0; i < hits.length; i++) {
      const em = tryEmit(id, hits[i].sets, hits[i].info);
      if (em) return em;
    }
  }
  return null;
}

// ------------------------------------------------------------ Explainers

function explainVslitherStep(P, step, helpers) {
  const { rule, info = {}, targets } = step;
  const { cellName, describeMarks, roles, nudgeRoles, faces } = helpers;
  const marks = describeMarks(P, targets);
  const addFace = (f) => { if (f !== undefined && f >= 0) faces.focus.push(f); };
  const addFocus = (c) => { if (c !== undefined && c >= 0) { roles.focus.push(c); nudgeRoles.focus.push(c); } };

  switch (rule) {
    case 'vslitherZero':
      addFace(info.face);
      return {
        nudge: 'Look at the highlighted 0 — none of its four corners can be touched by the loop.',
        text: `The loop cannot visit any corner of the highlighted 0, so every edge meeting those four corners is blocked — ${marks}.`,
      };
    case 'vslitherOneSides':
      addFace(info.face);
      if (info.n === 1 && info.vis === 0) {
        return {
          nudge: 'Can any side of the highlighted 1 be on the loop?',
          text: `Each side of a square visits two corners, so the highlighted 1 cannot use any of its four sides — ${marks}.`,
        };
      }
      return {
        nudge: `Count how many more corners the highlighted ${info.n} can still visit.`,
        text: `The highlighted ${info.n} can visit only 1 more corner, so an edge between two unvisited corners would visit both and overshoot ${info.n} — ${marks}.`,
      };
    case 'vslitherSatisfied':
      addFace(info.face);
      if (info.corners) for (const c of info.corners) addFocus(c);
      return {
        nudge: `Count the visited corners around the highlighted ${info.n}.`,
        text: `The highlighted ${info.n} already visits ${info.n} corner${info.n === 1 ? '' : 's'}, so its remaining corner${info.corners && info.corners.length === 1 ? '' : 's'} must stay unvisited — ${marks}.`,
      };
    case 'vslitherCornerComplete':
      addFace(info.face);
      if (info.corners) for (const c of info.corners) addFocus(c);
      return {
        nudge: `Count how many usable corners remain around the highlighted ${info.n}.`,
        text: info.n === 4
          ? `All 4 corners of the highlighted 4 must be visited, and the highlighted corner${info.corners && info.corners.length === 1 ? ' has' : 's have'} only 2 open edges left — ${marks}.`
          : `With ${info.off} corner${info.off === 1 ? '' : 's'} already blocked, every remaining corner of the highlighted ${info.n} must be visited — ${marks}.`,
      };
    case 'vslitherCornerOverflow':
      addFace(info.face);
      addFocus(info.cell);
      return {
        nudge: `Check what happens to the highlighted ${info.n} if the loop visits corner ${cellName(P, info.cell)}.`,
        text: `Corner ${cellName(P, info.cell)} lacks enough exits outside the square, so visiting it would force at least ${info.forced} corners of the highlighted ${info.n} onto the loop — ${marks}.`,
      };
    case 'vslitherForcedShare':
      addFace(info.face);
      addFace(info.face2);
      if (info.shared) for (const c of info.shared) addFocus(c);
      if (info.cell >= 0) addFocus(info.cell);
      if (info.mode === 'satisfy') {
        return {
          nudge: `Check the shared corner${info.shared && info.shared.length === 1 ? '' : 's'} between the highlighted ${info.n} and ${info.n2}.`,
          text: `The highlighted ${info.n} must visit all of its remaining corners, which already fills the ${info.n2}’s corner count — leaving the ${info.n2}’s other corners unvisited (${marks}).`,
        };
      }
      if (info.mode === 'oneSide') {
        return {
          nudge: `Count how many corners of the highlighted ${info.n2} are already forced visited by the neighboring ${info.n}.`,
          text: `Because the highlighted ${info.n} forces ${info.shared.length} shared corner${info.shared.length === 1 ? '' : 's'} visited, the neighboring ${info.n2} has only 1 corner left and cannot use a side between two unvisited corners — ${marks}.`,
        };
      }
      return {
        nudge: `Combine the forced shared corners of the highlighted ${info.n} with corner ${cellName(P, info.cell)} of the ${info.n2}.`,
        text: `Counting the shared corner${info.shared.length === 1 ? '' : 's'} forced by the ${info.n}, visiting ${cellName(P, info.cell)} would push the ${info.n2} to at least ${info.forced} visited corners — ${marks}.`,
      };
    case 'vslitherCornerExit': {
      addFace(info.face);
      if (info.srcFace >= 0) addFace(info.srcFace);
      addFocus(info.cell);
      if (info.victim >= 0) roles.path.push(info.victim);
      const cn = cellName(P, info.cell);
      const whyClause = info.why === 'protect'
        ? `Skipping corner ${cn} would strand ${cellName(P, info.victim)} and leave too few corners for the highlighted ${info.n}, so ${cn} must be visited`
        : info.why === 'neighborNeed'
          ? `The neighboring ${info.srcN} forces corner ${cn} to be visited`
          : `Corner ${cn} of the highlighted ${info.n} must be visited`;
      return {
        nudge: `Corner ${cn} of the highlighted ${info.n} must be visited — can it use both square sides?`,
        text: `${whyClause}; using both sides along the ${info.n} would visit ${info.forcedCnt} corners (> ${info.n}), so it must take its outer exit — ${marks}.`,
      };
    }
    case 'vslitherAdjDiff':
      addFace(info.face);
      addFace(info.face2);
      if (info.only1) for (const c of info.only1) addFocus(c);
      if (info.only2) for (const c of info.only2) addFocus(c);
      return {
        nudge: `Compare the remaining corner counts of the highlighted ${info.n} and ${info.n2}.`,
        text: `The highlighted ${info.n} needs ${info.rem1 - info.rem2} more unvisited corner${info.rem1 - info.rem2 === 1 ? '' : 's'} than the neighboring ${info.n2} and has only ${info.only1.length} non-shared corner${info.only1.length === 1 ? '' : 's'} — so its private corners must be visited and the ${info.n2}’s private corners must stay unvisited (${marks}).`,
      };
    case 'vslitherAdjCap':
      addFace(info.face);
      addFace(info.face2);
      return {
        nudge: `Check how many shared corners the highlighted ${info.n} forces onto the neighboring ${info.n2}.`,
        text: `The highlighted ${info.n} forces at least ${info.sMin} of the shared corners to be visited, so the neighboring ${info.n2} can visit at most 1 of its far corners and cannot use its far side — ${marks}.`,
      };
    case 'vslitherCornerProtect': {
      addFace(info.face);
      if (info.face2 >= 0) addFace(info.face2);
      addFocus(info.cell);
      if (info.victims) for (const v of info.victims) roles.path.push(v);
      const cn = cellName(P, info.cell);
      if (info.mode === 'deg2') {
        return {
          nudge: `Check what happens to the highlighted ${info.n} if corner ${cn} is unvisited.`,
          text: `Leaving corner ${cn} unvisited would also trap an adjacent corner with fewer than 2 exits, starving the highlighted ${info.n} — so ${cn} must be visited (${marks}).`,
        };
      }
      if (info.mode === 'satisfyNeighbor') {
        return {
          nudge: `Check whether corner ${cn} can be skipped without starving the highlighted ${info.n}.`,
          text: `Skipping corner ${cn} would strand adjacent corners and starve the highlighted ${info.n}, so ${cn} must be visited — which already satisfies the neighboring ${info.n2} (${marks}).`,
        };
      }
      return {
        nudge: `Check whether corner ${cn} can be skipped without starving the highlighted ${info.n}.`,
        text: `Skipping corner ${cn} would strand adjacent corners and starve the highlighted ${info.n}, so ${cn} must be visited — leaving the neighboring ${info.n2} only 1 corner left (${marks}).`,
      };
    }
    default:
      return null;
  }
}

function describeVslitherChainStep(P, s, { faceName, cellName }) {
  const inf = s.info || {};
  switch (s.rule) {
    case 'vslitherZero':
      return `the 0 square ${faceName(P, inf.face)} blocks all edges at its corners`;
    case 'vslitherOneSides':
      return `the ${inf.n} square ${faceName(P, inf.face)} can visit only 1 more corner`;
    case 'vslitherSatisfied':
      return `the ${inf.n} square ${faceName(P, inf.face)} already has ${inf.n} visited corners`;
    case 'vslitherCornerComplete':
      return `the ${inf.n} square ${faceName(P, inf.face)} needs all remaining corners visited`;
    case 'vslitherCornerOverflow':
      return `visiting corner ${cellName(P, inf.cell)} would overshoot the ${inf.n} square ${faceName(P, inf.face)}`;
    case 'vslitherForcedShare':
      return `forced corners of the ${inf.n} square ${faceName(P, inf.face)} constrain the neighboring ${inf.n2}`;
    case 'vslitherCornerExit':
      return `corner ${cellName(P, inf.cell)} of the ${inf.n} square ${faceName(P, inf.face)} must take its outer exit`;
    case 'vslitherAdjDiff':
      return `comparing neighboring ${inf.n} and ${inf.n2} forces their private corners`;
    default:
      return null;
  }
}

export const vslitherRules = {
  rules: VSLITHER_RULES,
  explain: explainVslitherStep,
  describeChainStep: describeVslitherChainStep,
  describeCloseTarget(P, info, { faceName }) {
    const vs = info.vsIdx !== undefined && info.vsIdx >= 0 && P.vslither ? P.vslither[info.vsIdx] : null;
    if (!vs) return null;
    return {
      label: `the ${vs.n} square ${faceName(P, vs.f)}`,
      shortLabel: `the ${vs.n} square ${faceName(P, vs.f)}`,
      faces: { in: [], out: [], clue: [vs.f], focus: [] },
      face: vs.f,
    };
  },
  describeBroke(P, broke, { faceName }) {
    if (broke.kind !== 'vslitherBroken') return null;
    if (broke.mode === 'pairDiff') {
      return {
        text: `neighboring ${broke.n} (${faceName(P, broke.face)}) and ${broke.n2} (${faceName(P, broke.face2)}) cannot both match their corner counts`,
        cells: [],
        area: [],
        face: broke.face,
      };
    }
    return {
      text: broke.over
        ? `the ${broke.n} square ${faceName(P, broke.face)} visits ${broke.got} corners (> ${broke.n})`
        : `the ${broke.n} square ${faceName(P, broke.face)} can reach at most ${broke.avail} corner${broke.avail === 1 ? '' : 's'} (< ${broke.n})`,
      cells: [],
      area: [],
      face: broke.face,
    };
  },
};
