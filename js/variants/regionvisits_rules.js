// Region Visits (Entry-Exit & Double Back) human-style rules, explainers, and lookahead helpers (worker/solver only).
import { E_UNKNOWN, E_ON, E_OFF } from '../constants.js';
import { formatChainEdgeSets } from './_segment_rays_rules.js';
import {
  analyzeRegionStrands, computeRegionBorderCap, computeRegionBorderFloor, firstUnsatisfiedRegionVisit,
} from './regionvisits.js';

// ------------------------------------------------------------ Exact solver propagation

/** Exact propagator for region-visit entry `kIdx` (called from `js/logic.js` `propagate()`). */
export function propagateRegionVisitClue(P, st, kIdx, setEdge) {
  const rv = P.regionVisits[kIdx];
  const e = st.e;
  const need = 2 * rv.k;
  const { borderEdges, innerEdges, cells } = rv;

  // Rule 0: if |R| === k, every cell is its own 1-cell visit -> all internal edges OFF
  if (cells.length === rv.k) {
    for (let i = 0; i < innerEdges.length; i++) {
      const x = innerEdges[i];
      if (e[x] === E_UNKNOWN && !setEdge(x, E_OFF)) return false;
      else if (e[x] === E_ON) return false;
    }
  }

  let onB = 0, unkB = 0;
  for (let i = 0; i < borderEdges.length; i++) {
    const v = e[borderEdges[i]];
    if (v === E_ON) onB++;
    else if (v === E_UNKNOWN) unkB++;
  }
  if (onB > need || onB + unkB < need) return false;
  if (onB === need && unkB > 0) {
    for (let i = 0; i < borderEdges.length; i++) {
      const x = borderEdges[i];
      if (e[x] === E_UNKNOWN && !setEdge(x, E_OFF)) return false;
    }
  } else if (onB + unkB === need && unkB > 0) {
    for (let i = 0; i < borderEdges.length; i++) {
      const x = borderEdges[i];
      if (e[x] === E_UNKNOWN && !setEdge(x, E_ON)) return false;
    }
  }

  // Strand-count check & early-exit bans (sound on fullBoard)
  if (P.fullBoard) {
    const a = analyzeRegionStrands(P, e, rv);
    if (a.hasInternalCycle) return false;
    const remStrands = rv.k - a.compStrands;
    const remCells = cells.length - a.compCells;
    if (remStrands < 0) return false;
    if (remStrands === 0 && remCells > 0) return false;
    if (remStrands > remCells) return false;

    const { edgeA, edgeB, ed, nb, regionOf } = P;
    const { cid, size, borderEnds } = a;
    // 1. Border-edge early-exit ban: a border-anchored component cannot take a 2nd border exit early
    for (let i = 0; i < borderEdges.length; i++) {
      const x = borderEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      const u = regionOf[edgeA[x]] === rv.regId ? edgeA[x] : edgeB[x];
      const cu = cid[u];
      if (borderEnds[cu] !== 1) continue;
      const newRemStrands = remStrands - 1;
      const newRemCells = remCells - size[cu];
      if ((newRemStrands === 0 && newRemCells > 0) || newRemStrands > newRemCells) {
        if (!setEdge(x, E_OFF)) return false;
      }
    }
    // 2. Internal-edge early-exit ban: joining two border-anchored components cannot finish a visit early
    for (let i = 0; i < innerEdges.length; i++) {
      const x = innerEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      const ca = cid[edgeA[x]], cb = cid[edgeB[x]];
      if (ca === cb) continue;
      if (borderEnds[ca] === 1 && borderEnds[cb] === 1) {
        const newRemStrands = remStrands - 1;
        const newRemCells = remCells - (size[ca] + size[cb]);
        if ((newRemStrands === 0 && newRemCells > 0) || newRemStrands > newRemCells) {
          if (!setEdge(x, E_OFF)) return false;
        }
      }
    }
    // 3. When 1 visit remains with >= 2 uncompleted dots, no single dot can have 0 internal connections
    //    (otherwise it would enter & immediately exit by itself, stranding the rest of the room)
    if (remStrands === 1 && remCells >= 2) {
      for (let i = 0; i < cells.length; i++) {
        const u = cells[i];
        const cu = cid[u];
        if (borderEnds[cu] >= 2 || size[cu] > 1) continue;
        const u4 = u * 4;
        let openIn = 0, lastIn = -1, hasOnIn = false;
        for (let d = 0; d < 4; d++) {
          const w = nb[u4 + d];
          if (w < 0 || regionOf[w] !== rv.regId) continue;
          const x = ed[u4 + d];
          if (e[x] === E_ON) { hasOnIn = true; break; }
          if (e[x] === E_UNKNOWN) { openIn++; lastIn = x; }
        }
        if (hasOnIn) continue;
        if (openIn === 0) return false;
        if (openIn === 1 && !setEdge(lastIn, E_ON)) return false;
      }
    }
    // 4. Max single-strand capacity (for remStrands >= 2, e.g. Double Back):
    //    no strand can hold more than maxStrand = remCells - remStrands + 1 dots
    if (remStrands >= 2) {
      const maxStrand = remCells - remStrands + 1;
      for (let i = 0; i < innerEdges.length; i++) {
        const x = innerEdges[i];
        if (e[x] !== E_UNKNOWN) continue;
        const ca = cid[edgeA[x]], cb = cid[edgeB[x]];
        if (ca === cb) continue;
        if (size[ca] + size[cb] > maxStrand) {
          if (!setEdge(x, E_OFF)) return false;
        }
      }
      // 3-exit cell with 2 open internal edges whose union exceeds maxStrand (or forms cycle) must use its 3rd edge
      for (let i = 0; i < cells.length; i++) {
        const u = cells[i];
        const cu = cid[u];
        if (borderEnds[cu] >= 2 || size[cu] > 1) continue;
        const u4 = u * 4;
        let degOn = 0, unkIn1 = -1, unkIn2 = -1, nIn = 0, unkBEdge = -1, nB = 0;
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x < 0) continue;
          const v = e[x];
          if (v === E_ON) { degOn++; break; }
          if (v === E_UNKNOWN) {
            const w = nb[u4 + d];
            if (regionOf[w] === rv.regId) {
              if (nIn === 0) unkIn1 = w;
              else if (nIn === 1) unkIn2 = w;
              nIn++;
            } else {
              unkBEdge = x;
              nB++;
            }
          }
        }
        if (degOn === 0 && nIn === 2 && nB === 1) {
          const c1 = cid[unkIn1], c2 = cid[unkIn2];
          const mergedSz = 1 + size[c1] + size[c2];
          const bad = (c1 === c2) || mergedSz > maxStrand
            || (borderEnds[c1] + borderEnds[c2] >= 2 && (remStrands - 1 > remCells - mergedSz));
          if (bad && !setEdge(unkBEdge, E_ON)) return false;
        }
      }
    }
  }

  // 5. Per-cell degree-capped border capacity: each cell u can add at most min(2 - degOn(u), unkB(u)) border crossings
  {
    const { ed, nb, regionOf } = P;
    const capInfo = computeRegionBorderCap(P, e, rv);
    if (capInfo.overCap || capInfo.onB + capInfo.totalCap < need) return false;
    if (capInfo.onB + capInfo.totalCap === need && capInfo.totalCap > 0) {
      for (let i = 0; i < cells.length; i++) {
        const u = cells[i], u4 = u * 4;
        let degOn = 0, unkBCnt = 0;
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x < 0) continue;
          if (e[x] === E_ON) degOn++;
          else if (e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] !== rv.regId) unkBCnt++;
        }
        const remDeg = 2 - degOn;
        const cap = remDeg < unkBCnt ? remDeg : unkBCnt;
        if (cap === 0) continue;
        if (cap === unkBCnt) {
          for (let d = 0; d < 4; d++) {
            const x = ed[u4 + d];
            if (x >= 0 && e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] !== rv.regId) {
              if (!setEdge(x, E_ON)) return false;
            }
          }
        }
        if (cap === remDeg) {
          for (let d = 0; d < 4; d++) {
            const x = ed[u4 + d];
            if (x >= 0 && e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] === rv.regId) {
              if (!setEdge(x, E_OFF)) return false;
            }
          }
        }
      }
    }
  }
  // 6. Per-cell border-crossing floor on fullBoard: each dot needs max(0, (2 - degOn) - unkIn) more border crossings
  if (P.fullBoard) {
    const { ed, nb, regionOf } = P;
    const fl = computeRegionBorderFloor(P, e, rv);
    if (fl.overCap || fl.onB + fl.totalFloor > need) return false;
    if (fl.onB + fl.totalFloor === need && fl.totalFloor > 0) {
      for (let i = 0; i < cells.length; i++) {
        const u = cells[i], u4 = u * 4;
        let degOn = 0, unkIn = 0, unkOut = 0;
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x < 0) continue;
          if (e[x] === E_ON) degOn++;
          else if (e[x] === E_UNKNOWN) {
            if (regionOf[nb[u4 + d]] === rv.regId) unkIn++;
            else unkOut++;
          }
        }
        const remDeg = 2 - degOn;
        const minB = remDeg > unkIn ? remDeg - unkIn : 0;
        if (minB === 0) {
          if (unkOut > 0) {
            for (let d = 0; d < 4; d++) {
              const x = ed[u4 + d];
              if (x >= 0 && e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] !== rv.regId) {
                if (!setEdge(x, E_OFF)) return false;
              }
            }
          }
        } else {
          if (unkIn > 0) {
            for (let d = 0; d < 4; d++) {
              const x = ed[u4 + d];
              if (x >= 0 && e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] === rv.regId) {
                if (!setEdge(x, E_ON)) return false;
              }
            }
          }
          if (minB === unkOut && unkOut > 0) {
            for (let d = 0; d < 4; d++) {
              const x = ed[u4 + d];
              if (x >= 0 && e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] !== rv.regId) {
                if (!setEdge(x, E_ON)) return false;
              }
            }
          }
        }
      }
    }
  }
  return true;
}

// ------------------------------------------------------------ Direct loop satisfaction & contradiction checks



export function firstUnsatisfiedRegionVisitOnClose(P, st, closingEdge) {
  if (!P.hasRegionVisits) return -1;
  const prev = st.e[closingEdge];
  st.e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedRegionVisit(P, st.e);
  st.e[closingEdge] = prev;
  return bad;
}

/** True if region `rv` is currently impossible under edge state `e` (fused zero-alloc check before BFS). */
export function isRegionVisitBroken(P, e, rv) {
  const need = 2 * rv.k;
  const be = rv.borderEdges;
  let onB = 0, unkB = 0;
  for (let i = 0; i < be.length; i++) {
    const v = e[be[i]];
    if (v === E_ON) onB++;
    else if (v === E_UNKNOWN) unkB++;
  }
  if (onB > need || onB + unkB < need) return true;

  // Single fused cell pass for both border capacity and (on fullBoard) border floor
  const { ed, nb, regionOf, fullBoard } = P;
  const regId = rv.regId;
  const cells = rv.cells;
  let totalCap = 0, totalFloor = 0;
  for (let i = 0; i < cells.length; i++) {
    const u = cells[i], u4 = u * 4;
    let degOn = 0, unkIn = 0, unkOut = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0) continue;
      const v = e[x];
      if (v === E_ON) degOn++;
      else if (v === E_UNKNOWN) {
        if (regionOf[nb[u4 + d]] === regId) unkIn++;
        else unkOut++;
      }
    }
    const remDeg = 2 - degOn;
    if (remDeg < 0) {
      if (fullBoard) return true;
      continue;
    }
    totalCap += remDeg < unkOut ? remDeg : unkOut;
    if (fullBoard && remDeg > unkIn) totalFloor += remDeg - unkIn;
  }
  if (onB + totalCap < need) return true;
  if (fullBoard && onB + totalFloor > need) return true;

  if (fullBoard) {
    const a = analyzeRegionStrands(P, e, rv);
    const remStrands = rv.k - a.compStrands;
    const remCells = cells.length - a.compCells;
    if (a.hasInternalCycle || remStrands < 0 || (remStrands === 0 && remCells > 0) || remStrands > remCells) {
      return true;
    }
  }
  return false;
}

/** Contradiction check for `js/imagine.js` lookahead. */
export function regionVisitContradiction(P, st) {
  if (!P.hasRegionVisits) return null;
  const e = st.e;
  for (let k = 0; k < P.regionVisits.length; k++) {
    const rv = P.regionVisits[k];
    if (isRegionVisitBroken(P, e, rv)) {
      return { kind: 'regionVisit', rvIdx: k, regId: rv.regId, k: rv.k, cells: Array.from(rv.cells) };
    }
  }
  return null;
}


// ------------------------------------------------------------ Human-style Region Visits rules

/** Beginner (weight 3): Region already has 2k border crossings ON (cross rest) or only 2k left (draw rest). */
export function findRegionCrossCount(P, st) {
  if (!P.hasRegionVisits) return [];
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.regionVisits.length; k++) {
    const rv = P.regionVisits[k];
    const need = 2 * rv.k;
    const be = rv.borderEdges;
    let onB = 0, unkB = 0;
    for (let i = 0; i < be.length; i++) {
      const v = e[be[i]];
      if (v === E_ON) onB++;
      else if (v === E_UNKNOWN) unkB++;
    }
    if (unkB === 0) continue;
    if (onB === need) {
      const sets = [];
      for (let i = 0; i < be.length; i++) if (e[be[i]] === E_UNKNOWN) sets.push(['e', be[i], E_OFF]);
      out.push({ sets, info: { rvIdx: k, regId: rv.regId, k: rv.k, mode: 'full', cell: rv.cells[0], area: Array.from(rv.cells) } });
    } else if (onB + unkB === need) {
      const sets = [];
      for (let i = 0; i < be.length; i++) if (e[be[i]] === E_UNKNOWN) sets.push(['e', be[i], E_ON]);
      out.push({ sets, info: { rvIdx: k, regId: rv.regId, k: rv.k, mode: 'need', cell: rv.cells[0], area: Array.from(rv.cells) } });
    }
  }
  return out;
}

/** Beginner (weight 4): A region with |R| === k (e.g. 2-cell Double Back room) needs each cell as its own visit -> internal edges OFF. */
export function findRegionMinCells(P, st) {
  if (!P.hasRegionVisits) return [];
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.regionVisits.length; k++) {
    const rv = P.regionVisits[k];
    if (rv.cells.length !== rv.k) continue;
    const sets = [];
    for (let i = 0; i < rv.innerEdges.length; i++) {
      const x = rv.innerEdges[i];
      if (e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
    }
    if (sets.length) {
      out.push({ sets, info: { rvIdx: k, regId: rv.regId, k: rv.k, cell: rv.cells[0], area: Array.from(rv.cells) } });
    }
  }
  return out;
}

/** Beginner (weight 5): With 1 visit and >=2 dots left, a dot with only one available internal neighbor must connect to it (cannot enter & exit by itself). */
export function findRegionMustConnect(P, st) {
  if (!P.hasRegionVisits || !P.fullBoard) return [];
  const { ed, nb, regionOf } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.regionVisits.length; k++) {
    const rv = P.regionVisits[k];
    const a = analyzeRegionStrands(P, e, rv);
    const remStrands = rv.k - a.compStrands;
    const remCells = rv.cells.length - a.compCells;
    if (remStrands !== 1 || remCells < 2) continue;
    const { cid, size, borderEnds } = a;
    for (let i = 0; i < rv.cells.length; i++) {
      const u = rv.cells[i];
      const cu = cid[u];
      if (borderEnds[cu] >= 2 || size[cu] > 1) continue;
      const u4 = u * 4;
      let openIn = 0, lastIn = -1;
      for (let d = 0; d < 4; d++) {
        const w = nb[u4 + d];
        if (w < 0 || regionOf[w] !== rv.regId) continue;
        const x = ed[u4 + d];
        if (e[x] === E_UNKNOWN) { openIn++; lastIn = x; }
      }
      if (openIn === 1) {
        out.push({
          sets: [['e', lastIn, E_ON]],
          info: { rvIdx: k, regId: rv.regId, k: rv.k, cell: u, edge: lastIn, area: Array.from(rv.cells) },
        });
      }
    }
  }
  return out;
}

/**
 * Medium (weight 10): Inside a fullBoard region-visit room, neither a border edge nor an internal edge
 * may finish a visit early if it strands unvisited dots or leaves fewer dots than remaining visits.
 */
export function findRegionNoEarlyExit(P, st) {
  if (!P.hasRegionVisits || !P.fullBoard) return [];
  const { edgeA, edgeB, regionOf } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.regionVisits.length; k++) {
    const rv = P.regionVisits[k];
    const a = analyzeRegionStrands(P, e, rv);
    const remStrands = rv.k - a.compStrands;
    const remCells = rv.cells.length - a.compCells;
    if (remStrands <= 0) continue;
    const { cid, size, borderEnds } = a;

    // Border edge finishing a border-anchored component early
    for (let i = 0; i < rv.borderEdges.length; i++) {
      const x = rv.borderEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      const u = regionOf[edgeA[x]] === rv.regId ? edgeA[x] : edgeB[x];
      const cu = cid[u];
      if (borderEnds[cu] !== 1) continue;
      const newRemStrands = remStrands - 1;
      const newRemCells = remCells - size[cu];
      if ((newRemStrands === 0 && newRemCells > 0) || newRemStrands > newRemCells) {
        out.push({
          sets: [['e', x, E_OFF]],
          info: {
            rvIdx: k,
            regId: rv.regId,
            k: rv.k,
            edge: x,
            cell: u,
            area: Array.from(rv.cells),
            kind: 'border',
            reason: newRemStrands === 0 ? 'stranded' : 'noSecondVisit',
          },
        });
      }
    }

    // Internal edge joining two border-anchored components early
    for (let i = 0; i < rv.innerEdges.length; i++) {
      const x = rv.innerEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      const ca = cid[edgeA[x]], cb = cid[edgeB[x]];
      if (ca === cb) continue;
      if (borderEnds[ca] === 1 && borderEnds[cb] === 1) {
        const newRemStrands = remStrands - 1;
        const newRemCells = remCells - (size[ca] + size[cb]);
        if ((newRemStrands === 0 && newRemCells > 0) || newRemStrands > newRemCells) {
          out.push({
            sets: [['e', x, E_OFF]],
            info: {
              rvIdx: k,
              regId: rv.regId,
              k: rv.k,
              edge: x,
              cell: rv.cells[0],
              area: Array.from(rv.cells),
              kind: 'inner',
              reason: newRemStrands === 0 ? 'stranded' : 'noSecondVisit',
            },
          });
        }
      }
    }
  }
  return out;
}

/** Beginner (weight 6): Per-cell degree-capped border capacity equals remaining crossings needed -> force border ON / internal OFF. */
export function findRegionBorderCap(P, st) {
  if (!P.hasRegionVisits) return [];
  const { ed, nb, regionOf } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.regionVisits.length; k++) {
    const rv = P.regionVisits[k];
    const need = 2 * rv.k;
    const capInfo = computeRegionBorderCap(P, e, rv);
    if (capInfo.overCap || capInfo.onB + capInfo.totalCap !== need || capInfo.totalCap === 0) continue;
    const sets = [];
    const seen = new Set();
    for (let i = 0; i < rv.cells.length; i++) {
      const u = rv.cells[i], u4 = u * 4;
      let degOn = 0, unkB = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0) continue;
        if (e[x] === E_ON) degOn++;
        else if (e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] !== rv.regId) unkB++;
      }
      const remDeg = 2 - degOn;
      const cap = remDeg < unkB ? remDeg : unkB;
      if (cap === 0) continue;
      if (cap === unkB) {
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] !== rv.regId && !seen.has(x)) {
            seen.add(x);
            sets.push(['e', x, E_ON]);
          }
        }
      }
      if (cap === remDeg) {
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] === rv.regId && !seen.has(x)) {
            seen.add(x);
            sets.push(['e', x, E_OFF]);
          }
        }
      }
    }
    if (sets.length) {
      out.push({ sets, info: { rvIdx: k, regId: rv.regId, k: rv.k, cell: rv.cells[0], area: Array.from(rv.cells) } });
    }
  }
  return out;
}

/**
 * Medium (weight 9): When a region still needs >= 2 visits (e.g. Double Back), no single strand can hold
 * more than `remCells - remStrands + 1` dots (leaving at least 1 dot per remaining visit).
 */
export function findRegionMaxSpan(P, st) {
  if (!P.hasRegionVisits || !P.fullBoard) return [];
  const { edgeA, edgeB, ed, nb, regionOf } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.regionVisits.length; k++) {
    const rv = P.regionVisits[k];
    const a = analyzeRegionStrands(P, e, rv);
    const remStrands = rv.k - a.compStrands;
    const remCells = rv.cells.length - a.compCells;
    if (remStrands < 2) continue;
    const maxStrand = remCells - remStrands + 1;
    const { cid, size, borderEnds } = a;

    // 1. Internal edge whose merge exceeds maxStrand -> OFF
    for (let i = 0; i < rv.innerEdges.length; i++) {
      const x = rv.innerEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      const ca = cid[edgeA[x]], cb = cid[edgeB[x]];
      if (ca === cb) continue;
      if (size[ca] + size[cb] > maxStrand) {
        out.push({
          sets: [['e', x, E_OFF]],
          info: { rvIdx: k, regId: rv.regId, k: rv.k, cell: rv.cells[0], edge: x, mode: 'innerOff', maxStrand, area: Array.from(rv.cells) },
        });
      }
    }
    // 2. 3-exit dot with 2 open internal edges that cannot both be used -> its border edge must be ON
    for (let i = 0; i < rv.cells.length; i++) {
      const u = rv.cells[i];
      const cu = cid[u];
      if (borderEnds[cu] >= 2 || size[cu] > 1) continue;
      const u4 = u * 4;
      let degOn = 0, unkIn1 = -1, unkIn2 = -1, nIn = 0, unkB = -1, nB = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0) continue;
        const v = e[x];
        if (v === E_ON) { degOn++; break; }
        if (v === E_UNKNOWN) {
          const w = nb[u4 + d];
          if (regionOf[w] === rv.regId) {
            if (nIn === 0) unkIn1 = w;
            else if (nIn === 1) unkIn2 = w;
            nIn++;
          } else {
            unkB = x;
            nB++;
          }
        }
      }
      if (degOn === 0 && nIn === 2 && nB === 1) {
        const c1 = cid[unkIn1], c2 = cid[unkIn2];
        const mergedSz = 1 + size[c1] + size[c2];
        const bad = (c1 === c2) || mergedSz > maxStrand
          || (borderEnds[c1] + borderEnds[c2] >= 2 && (remStrands - 1 > remCells - mergedSz));
        if (bad) {
          out.push({
            sets: [['e', unkB, E_ON]],
            info: { rvIdx: k, regId: rv.regId, k: rv.k, cell: u, edge: unkB, mode: 'borderOn', maxStrand, area: Array.from(rv.cells) },
          });
        }
      }
    }
  }
  return out;
}

/** Medium (weight 8): Per-cell minimum required border crossings use up all remaining 2k crossings -> cross out other borders and draw required internal edges. */
export function findRegionBorderFloor(P, st) {
  if (!P.hasRegionVisits || !P.fullBoard) return [];
  const { ed, nb, regionOf } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.regionVisits.length; k++) {
    const rv = P.regionVisits[k];
    const need = 2 * rv.k;
    const fl = computeRegionBorderFloor(P, e, rv);
    if (fl.overCap || fl.onB + fl.totalFloor !== need || fl.totalFloor === 0) continue;
    const sets = [];
    const seen = new Set();
    const needCells = [];
    for (let i = 0; i < rv.cells.length; i++) {
      const u = rv.cells[i], u4 = u * 4;
      let degOn = 0, unkIn = 0, unkOut = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0) continue;
        if (e[x] === E_ON) degOn++;
        else if (e[x] === E_UNKNOWN) {
          if (regionOf[nb[u4 + d]] === rv.regId) unkIn++;
          else unkOut++;
        }
      }
      const remDeg = 2 - degOn;
      const minB = remDeg > unkIn ? remDeg - unkIn : 0;
      if (minB === 0) {
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] !== rv.regId && !seen.has(x)) {
            seen.add(x);
            sets.push(['e', x, E_OFF]);
          }
        }
      } else {
        needCells.push(u);
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] === rv.regId && !seen.has(x)) {
            seen.add(x);
            sets.push(['e', x, E_ON]);
          }
        }
        if (minB === unkOut) {
          for (let d = 0; d < 4; d++) {
            const x = ed[u4 + d];
            if (x >= 0 && e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] !== rv.regId && !seen.has(x)) {
              seen.add(x);
              sets.push(['e', x, E_ON]);
            }
          }
        }
      }
    }
    if (sets.length) {
      out.push({
        sets,
        info: {
          rvIdx: k, regId: rv.regId, k: rv.k, cell: rv.cells[0],
          needCells, floor: fl.totalFloor, area: Array.from(rv.cells),
        },
      });
    }
  }
  return out;
}

/** Apply `e[x] = val` plus immediate degree-2 completion (fullCell / forcedExits) at `x`'s endpoints. */
function applyRegionEndDeg2(P, e, x, val, saved) {
  const { ed, edgeA, edgeB } = P;
  saved.push(x);
  e[x] = val;
  const u = edgeA[x], v = edgeB[x];
  for (let t = 0; t < 2; t++) {
    const w = t === 0 ? u : v;
    const w4 = w * 4;
    let on = 0, unk = 0;
    for (let d = 0; d < 4; d++) {
      const ex = ed[w4 + d];
      if (ex < 0) continue;
      if (e[ex] === E_ON) on++;
      else if (e[ex] === E_UNKNOWN) unk++;
    }
    if (on > 2 || on + unk < 2) return false;
    if (on === 2 && unk > 0) {
      for (let d = 0; d < 4; d++) {
        const ex = ed[w4 + d];
        if (ex >= 0 && e[ex] === E_UNKNOWN) { saved.push(ex); e[ex] = E_OFF; }
      }
    } else if (on + unk === 2 && unk > 0) {
      for (let d = 0; d < 4; d++) {
        const ex = ed[w4 + d];
        if (ex >= 0 && e[ex] === E_UNKNOWN) { saved.push(ex); e[ex] = E_ON; }
      }
    }
  }
  return true;
}

// Reusable scratch buffers for Region Visits rules (zero per-trial allocations on miss)
const rvSaved = [];
let rvBaseMinB = new Uint8Array(0);
let rvWaveStamp = new Int32Array(0);
let rvWaveVal = new Int8Array(0);
let rvWaveGen = 0;
const rvWaveEdges = [];
let rvTouchStamp = new Int32Array(0);
let rvTouchGen = 0;
const rvTouched = [];
let rvRegStamp = new Int32Array(0);
let rvRegGen = 0;

/** Collect immediate single-room saturation moves (`regionCrossCount` / `regionBorderCap` / `regionBorderFloor`) for `rv` into `rvWaveEdges` / `rvWaveVal`. */
function collectSingleRegionSaturation(P, e, rv) {
  const { ed, nb, regionOf } = P;
  const need = 2 * rv.k;
  const be = rv.borderEdges;
  let onB = 0, unkB = 0;
  for (let i = 0; i < be.length; i++) {
    const v = e[be[i]];
    if (v === E_ON) onB++;
    else if (v === E_UNKNOWN) unkB++;
  }
  // Single fused pass over rv.cells for both border cap and border floor
  let totalCap = 0, totalFloor = 0, overCap = false;
  const cells = rv.cells;
  for (let i = 0; i < cells.length; i++) {
    const u = cells[i], u4 = u * 4;
    let degOn = 0, unkIn = 0, unkOut = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0) continue;
      const v = e[x];
      if (v === E_ON) degOn++;
      else if (v === E_UNKNOWN) {
        if (regionOf[nb[u4 + d]] === rv.regId) unkIn++;
        else unkOut++;
      }
    }
    const rem = 2 - degOn;
    if (rem < 0 || rem > unkIn + unkOut) { overCap = true; break; }
    totalCap += rem < unkOut ? rem : unkOut;
    if (rem > unkIn) totalFloor += rem - unkIn;
  }

  const doCrossFull = unkB > 0 && onB === need;
  const doCrossNeed = !doCrossFull && unkB > 0 && onB + unkB === need;
  const doCap = !overCap && totalCap > 0 && onB + totalCap === need;
  const doFloor = !overCap && totalFloor > 0 && onB + totalFloor === need;
  if (!doCrossFull && !doCrossNeed && !doCap && !doFloor) {
    rvWaveEdges.length = 0;
    return { conflict: false, waveKind: null };
  }

  if (rvWaveStamp.length < P.numEdges) {
    rvWaveStamp = new Int32Array(P.numEdges);
    rvWaveVal = new Int8Array(P.numEdges);
  }
  if (++rvWaveGen === 0x7fffffff) { rvWaveStamp.fill(0); rvWaveGen = 1; }
  const wGen = rvWaveGen;
  rvWaveEdges.length = 0;
  const add = (x, val) => {
    if (rvWaveStamp[x] === wGen) return rvWaveVal[x] === val;
    rvWaveStamp[x] = wGen;
    rvWaveVal[x] = val;
    rvWaveEdges.push(x);
    return true;
  };
  let waveKind = null;

  if (doCrossFull) {
    waveKind = 'crossFull';
    for (let i = 0; i < be.length; i++) if (e[be[i]] === E_UNKNOWN && !add(be[i], E_OFF)) return { conflict: true, waveKind };
  } else if (doCrossNeed) {
    waveKind = 'crossNeed';
    for (let i = 0; i < be.length; i++) if (e[be[i]] === E_UNKNOWN && !add(be[i], E_ON)) return { conflict: true, waveKind };
  }

  if (doCap) {
    if (!waveKind) waveKind = 'borderCap';
    for (let i = 0; i < cells.length; i++) {
      const u = cells[i], u4 = u * 4;
      let degOn = 0, uB = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0) continue;
        if (e[x] === E_ON) degOn++;
        else if (e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] !== rv.regId) uB++;
      }
      const remDeg = 2 - degOn;
      const cap = remDeg < uB ? remDeg : uB;
      if (cap === 0) continue;
      if (cap === uB) {
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] !== rv.regId && !add(x, E_ON)) return { conflict: true, waveKind };
        }
      }
      if (cap === remDeg) {
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] === rv.regId && !add(x, E_OFF)) return { conflict: true, waveKind };
        }
      }
    }
  }

  if (doFloor) {
    if (!waveKind) waveKind = 'borderFloor';
    for (let i = 0; i < cells.length; i++) {
      const u = cells[i], u4 = u * 4;
      let degOn = 0, unkIn = 0, unkOut = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0) continue;
        if (e[x] === E_ON) degOn++;
        else if (e[x] === E_UNKNOWN) {
          if (regionOf[nb[u4 + d]] === rv.regId) unkIn++;
          else unkOut++;
        }
      }
      const remDeg = 2 - degOn;
      const minB = remDeg > unkIn ? remDeg - unkIn : 0;
      if (minB === 0) {
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] !== rv.regId && !add(x, E_OFF)) return { conflict: true, waveKind };
        }
      } else {
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] === rv.regId && !add(x, E_ON)) return { conflict: true, waveKind };
        }
        if (minB === unkOut) {
          for (let d = 0; d < 4; d++) {
            const x = ed[u4 + d];
            if (x >= 0 && e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] !== rv.regId && !add(x, E_ON)) return { conflict: true, waveKind };
          }
        }
      }
    }
  }

  return { conflict: false, waveKind };
}

/**
 * Hard (weight 27): A single edge touching a region (border or internal) cannot be drawn or crossed out
 * if doing so — including immediate degree-2 completion (fullCell / forcedExits) on its endpoint(s) —
 * pushes required border crossings above 2k (`tooMany`), drops border capacity below 2k (`tooFew`),
 * or breaks the region's visit/strand feasibility (`strands`).
 */
export function findRegionBorderCouple(P, st, opts = null) {
  if (!P.hasRegionVisits || !P.fullBoard) return [];
  const { ed, nb, edgeA, edgeB, regionOf } = P;
  const e = st.e;
  const emit = opts && opts.emit;
  const out = [];

  const testEdgeVal = (rv, need, baseMinB, x, val) => {
    rvSaved.length = 0;
    const okDeg = applyRegionEndDeg2(P, e, x, val, rvSaved);
    let res = null;
    if (okDeg) {
      let onB = 0;
      for (let i = 0; i < rv.borderEdges.length; i++) if (e[rv.borderEdges[i]] === E_ON) onB++;
      let totalFloor = 0, totalCap = 0, dead = false;
      for (let i = 0; i < rv.cells.length; i++) {
        const u = rv.cells[i], u4 = u * 4;
        let degOn = 0, unkIn = 0, unkOut = 0;
        for (let d = 0; d < 4; d++) {
          const ex = ed[u4 + d];
          if (ex < 0) continue;
          const ev = e[ex];
          if (ev === E_ON) degOn++;
          else if (ev === E_UNKNOWN) {
            if (regionOf[nb[u4 + d]] === rv.regId) unkIn++;
            else unkOut++;
          }
        }
        const rem = 2 - degOn;
        if (rem < 0 || rem > unkIn + unkOut) { dead = true; break; }
        totalFloor += rem > unkIn ? rem - unkIn : 0;
        totalCap += rem < unkOut ? rem : unkOut;
      }
      if (!dead) {
        if (onB + totalFloor > need) {
          const starved = [];
          for (let i = 0; i < rv.cells.length; i++) {
            const u = rv.cells[i], u4 = u * 4;
            let degOn = 0, unkIn = 0;
            for (let d = 0; d < 4; d++) {
              const ex = ed[u4 + d];
              if (ex < 0) continue;
              const ev = e[ex];
              if (ev === E_ON) degOn++;
              else if (ev === E_UNKNOWN && regionOf[nb[u4 + d]] === rv.regId) unkIn++;
            }
            const rem = 2 - degOn;
            const minB = rem > unkIn ? rem - unkIn : 0;
            if (minB > baseMinB[i]) starved.push(u);
          }
          res = { reason: 'tooMany', got: onB + totalFloor, starved };
        } else if (onB + totalCap < need) {
          res = { reason: 'tooFew', got: onB + totalCap, starved: [] };
        } else {
          let anyOnInRv = false;
          for (let j = 0; j < rvSaved.length; j++) {
            const ex = rvSaved[j];
            if (e[ex] === E_ON && (regionOf[edgeA[ex]] === rv.regId || regionOf[edgeB[ex]] === rv.regId)) {
              anyOnInRv = true;
              break;
            }
          }
          if (anyOnInRv) {
            const a = analyzeRegionStrands(P, e, rv);
            const remStrands = rv.k - a.compStrands;
            const remCells = rv.cells.length - a.compCells;
            if (a.hasInternalCycle || remStrands < 0 || (remStrands === 0 && remCells > 0) || remStrands > remCells) {
              res = { reason: 'strands', got: 0, starved: [] };
            }
          }
        }
      }
    }
    for (let j = rvSaved.length - 1; j >= 0; j--) e[rvSaved[j]] = E_UNKNOWN;
    return res;
  };

  for (let k = 0; k < P.regionVisits.length; k++) {
    const rv = P.regionVisits[k];
    const need = 2 * rv.k;
    let onB = 0;
    for (let i = 0; i < rv.borderEdges.length; i++) if (e[rv.borderEdges[i]] === E_ON) onB++;
    let totalFloor = 0, totalCap = 0, bad = false;
    if (rvBaseMinB.length < rv.cells.length) rvBaseMinB = new Uint8Array(rv.cells.length);
    for (let i = 0; i < rv.cells.length; i++) {
      const u = rv.cells[i], u4 = u * 4;
      let degOn = 0, unkIn = 0, unkOut = 0;
      for (let d = 0; d < 4; d++) {
        const ex = ed[u4 + d];
        if (ex < 0) continue;
        const ev = e[ex];
        if (ev === E_ON) degOn++;
        else if (ev === E_UNKNOWN) {
          if (regionOf[nb[u4 + d]] === rv.regId) unkIn++;
          else unkOut++;
        }
      }
      const rem = 2 - degOn;
      if (rem < 0 || rem > unkIn + unkOut) { bad = true; break; }
      const minB = rem > unkIn ? rem - unkIn : 0;
      rvBaseMinB[i] = minB;
      totalFloor += minB;
      totalCap += rem < unkOut ? rem : unkOut;
    }
    if (bad) continue;
    if (need - (onB + totalFloor) < 0 || (onB + totalCap) - need < 0) continue;
    const baseStr = analyzeRegionStrands(P, e, rv);
    const baseRemS = rv.k - baseStr.compStrands;
    const baseRemC = rv.cells.length - baseStr.compCells;
    if (baseStr.hasInternalCycle || baseRemS < 0 || (baseRemS === 0 && baseRemC > 0) || baseRemS > baseRemC) continue;

    for (let pass = 0; pass < 2; pass++) {
      const list = pass === 0 ? rv.borderEdges : rv.innerEdges;
      const edgeKind = pass === 0 ? 'border' : 'inner';
      for (let i = 0; i < list.length; i++) {
        const x = list[i];
        if (e[x] !== E_UNKNOWN) continue;
        const badOn = testEdgeVal(rv, need, rvBaseMinB, x, E_ON);
        const badOff = testEdgeVal(rv, need, rvBaseMinB, x, E_OFF);
        if (badOn && !badOff) {
          const u = regionOf[edgeA[x]] === rv.regId ? edgeA[x] : edgeB[x];
          const sets = [['e', x, E_OFF]];
          const info = {
            rvIdx: k, regId: rv.regId, k: rv.k, edge: x, edgeKind,
            a: edgeA[x], b: edgeB[x], cell: u, anchor: rv.cells[0],
            reason: badOn.reason, got: badOn.got, starved: badOn.starved,
            forcedVal: E_OFF, area: Array.from(rv.cells),
          };
          if (emit) {
            const step = emit('regionBorderCouple', sets, info);
            if (step) return step;
          } else {
            out.push({ sets, info });
          }
        } else if (badOff && !badOn) {
          const u = regionOf[edgeA[x]] === rv.regId ? edgeA[x] : edgeB[x];
          const sets = [['e', x, E_ON]];
          const info = {
            rvIdx: k, regId: rv.regId, k: rv.k, edge: x, edgeKind,
            a: edgeA[x], b: edgeB[x], cell: u, anchor: rv.cells[0],
            reason: badOff.reason, got: badOff.got, starved: badOff.starved,
            forcedVal: E_ON, area: Array.from(rv.cells),
          };
          if (emit) {
            const step = emit('regionBorderCouple', sets, info);
            if (step) return step;
          } else {
            out.push({ sets, info });
          }
        }
      }
    }
  }
  return emit ? null : out;
}

/**
 * Hard (weight 32): Single-room border-crossing saturation conflict (`regionQuotaConflict`):
 * When drawing or crossing out an edge touching a room saturates its 2k border crossings (via cross count,
 * border capacity, or border floor), applying that room's immediate forced border/internal edges either
 * strands/overfills an adjacent dot or immediately makes a touching room impossible.
 */
export function findRegionQuotaConflict(P, st) {
  if (!P.hasRegionVisits || !P.fullBoard) return [];
  const { ed, edgeA, edgeB, regionOf, regionVisitIdxByReg } = P;
  const e = st.e;
  const out = [];
  if (rvTouchStamp.length < P.N) rvTouchStamp = new Int32Array(P.N);
  if (rvRegStamp.length < P.numRegions) rvRegStamp = new Int32Array(P.numRegions);

  const testEdgeQuota = (rv, x, val) => {
    rvSaved.length = 0;
    const restore = () => { for (let j = rvSaved.length - 1; j >= 0; j--) e[rvSaved[j]] = E_UNKNOWN; };
    if (!applyRegionEndDeg2(P, e, x, val, rvSaved)) { restore(); return null; }
    if (isRegionVisitBroken(P, e, rv)) { restore(); return null; } // handled by regionBorderCouple

    const wave = collectSingleRegionSaturation(P, e, rv);
    if (!wave.waveKind || (!rvWaveEdges.length && !wave.conflict)) { restore(); return null; }

    if (++rvTouchGen === 0x7fffffff) { rvTouchStamp.fill(0); rvTouchGen = 1; }
    const tGen = rvTouchGen;
    rvTouched.length = 0;
    let fail = null;
    if (wave.conflict) {
      fail = { failKind: 'conflict', failCell: rv.cells[0], waveKind: wave.waveKind };
    } else {
      for (let i = 0; i < rvWaveEdges.length; i++) {
        const ex = rvWaveEdges[i];
        const ev = rvWaveVal[ex];
        if (e[ex] === E_UNKNOWN) {
          rvSaved.push(ex);
          e[ex] = ev;
          const ea = edgeA[ex], eb = edgeB[ex];
          if (rvTouchStamp[ea] !== tGen) { rvTouchStamp[ea] = tGen; rvTouched.push(ea); }
          if (rvTouchStamp[eb] !== tGen) { rvTouchStamp[eb] = tGen; rvTouched.push(eb); }
        } else if (e[ex] !== ev) {
          fail = { failKind: 'conflict', failCell: edgeA[ex], waveKind: wave.waveKind };
          break;
        }
      }
    }
    if (!fail) {
      for (let i = 0; i < rvTouched.length; i++) {
        const w = rvTouched[i];
        const w4 = w * 4;
        let on = 0, unk = 0;
        for (let d = 0; d < 4; d++) {
          const ex = ed[w4 + d];
          if (ex < 0) continue;
          if (e[ex] === E_ON) on++;
          else if (e[ex] === E_UNKNOWN) unk++;
        }
        if (on > 2) { fail = { failKind: 'branch', failCell: w, waveKind: wave.waveKind }; break; }
        if (on + unk < 2) { fail = { failKind: 'strand', failCell: w, waveKind: wave.waveKind }; break; }
      }
    }
    if (!fail) {
      if (++rvRegGen === 0x7fffffff) { rvRegStamp.fill(0); rvRegGen = 1; }
      const rGen = rvRegGen;
      for (let i = 0; i < rvTouched.length; i++) {
        const rid = regionOf[rvTouched[i]];
        if (rid < 0 || rvRegStamp[rid] === rGen) continue;
        rvRegStamp[rid] = rGen;
        const nbIdx = regionVisitIdxByReg[rid];
        if (nbIdx < 0) continue;
        const nbRv = P.regionVisits[nbIdx];
        if (isRegionVisitBroken(P, e, nbRv)) {
          fail = {
            failKind: nbRv.regId === rv.regId ? 'selfRoom' : 'neighborRoom',
            failCell: nbRv.cells[0],
            failRegId: nbRv.regId,
            failK: nbRv.k,
            waveKind: wave.waveKind,
          };
          break;
        }
      }
    }
    restore();
    return fail;
  };

  for (let k = 0; k < P.regionVisits.length; k++) {
    const rv = P.regionVisits[k];
    for (let pass = 0; pass < 2; pass++) {
      const list = pass === 0 ? rv.borderEdges : rv.innerEdges;
      for (let i = 0; i < list.length; i++) {
        const x = list[i];
        if (e[x] !== E_UNKNOWN) continue;
        const badOn = testEdgeQuota(rv, x, E_ON);
        const badOff = testEdgeQuota(rv, x, E_OFF);
        const hit = badOn && !badOff ? { ...badOn, forcedVal: E_OFF } : (badOff && !badOn ? { ...badOff, forcedVal: E_ON } : null);
        if (!hit) continue;
        const u = regionOf[edgeA[x]] === rv.regId ? edgeA[x] : edgeB[x];
        out.push({
          sets: [['e', x, hit.forcedVal]],
          info: {
            rvIdx: k,
            regId: rv.regId,
            k: rv.k,
            edge: x,
            cell: u,
            anchor: rv.cells[0],
            waveKind: hit.waveKind,
            failKind: hit.failKind,
            failCell: hit.failCell,
            failK: hit.failK ?? rv.k,
            forcedVal: hit.forcedVal,
            area: Array.from(rv.cells),
          },
        });
      }
    }
  }
  return out;
}

export function findEasyRegionVisitStep(P, st, tryEmit) {
  for (const h of findRegionCrossCount(P, st)) {
    const step = tryEmit('regionCrossCount', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findRegionMinCells(P, st)) {
    const step = tryEmit('regionMinCells', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findRegionMustConnect(P, st)) {
    const step = tryEmit('regionMustConnect', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findRegionBorderCap(P, st)) {
    const step = tryEmit('regionBorderCap', h.sets, h.info);
    if (step) return step;
  }
  return null;
}

export function findMediumRegionVisitStep(P, st, tryEmit) {
  for (const h of findRegionBorderFloor(P, st)) {
    const step = tryEmit('regionBorderFloor', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findRegionMaxSpan(P, st)) {
    const step = tryEmit('regionMaxSpan', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findRegionNoEarlyExit(P, st)) {
    const step = tryEmit('regionNoEarlyExit', h.sets, h.info);
    if (step) return step;
  }
  return findRegionBorderCouple(P, st, { emit: tryEmit });
}

const REGION_VISITS_RULES = [
  {
    id: 'regionCrossCount',
    tier: 'Beginner',
    weight: 3,
    find: findRegionCrossCount,
    label: 'a region entered k times uses exactly 2k border crossings (crossing out extra borders once full, or drawing all remaining borders when only 2k are left)',
  },
  {
    id: 'regionMinCells',
    tier: 'Beginner',
    weight: 4,
    find: findRegionMinCells,
    label: 'a region whose cell count equals its required visit count must use each cell as a separate visit, blocking internal edges',
  },
  {
    id: 'regionMustConnect',
    tier: 'Beginner',
    weight: 5,
    find: findRegionMustConnect,
    label: 'when a region has one visit left and at least two remaining dots, a dot with only one available internal neighbor must connect to it rather than entering and exiting by itself',
  },
  {
    id: 'regionBorderCap',
    tier: 'Medium',
    weight: 8,
    find: findRegionBorderCap,
    label: 'counting each dot’s remaining degree (at most 2) caps how many border crossings a region can still make — when capacity matches the required 2k crossings, those border crossings are forced and conflicting internal edges are blocked',
  },
  {
    id: 'regionBorderFloor',
    tier: 'Medium',
    weight: 8,
    find: findRegionBorderFloor,
    label: 'each dot with fewer open internal exits than segments it still needs must cross the region border — when those forced crossings use up all remaining 2k crossings, no other dot may cross the border and the constrained dots must take all their remaining internal exits',
  },
  {
    id: 'regionMaxSpan',
    tier: 'Medium',
    weight: 9,
    find: findRegionMaxSpan,
    label: 'in a multi-visit region (like Double Back), no single pass can use up all dots and leave too few for the remaining visits',
  },
  {
    id: 'regionNoEarlyExit',
    tier: 'Medium',
    weight: 10,
    find: findRegionNoEarlyExit,
    label: 'exiting a region early or joining two border-anchored paths inside it cannot finish a visit if it strands unvisited dots or leaves too few dots for remaining visits',
  },
  {
    id: 'regionBorderCouple',
    tier: 'Hard',
    weight: 27,
    find: findRegionBorderCouple,
    label: 'an edge touching a region cannot be drawn or crossed out if doing so immediately pushes required border crossings above 2k, drops capacity below 2k, or breaks the room’s visit strands',
  },
  {
    id: 'regionQuotaConflict',
    tier: 'Hard',
    weight: 32,
    find: findRegionQuotaConflict,
    label: 'saturating a region’s 2k border-crossing quota forces border/internal edges that immediately strand a dot or leave a neighboring region impossible',
  },
];

// ------------------------------------------------------------ Explanations & chain prose

const visitWord = (k) => (k === 1 ? 'once' : k === 2 ? 'twice' : `${k} times`);

function describeRegionVisitChainStep(P, s, { cellName, edgeName, joinList }) {
  const { rule, info, sets } = s;
  if (!rule.startsWith('region')) return null;
  const loc = cellName(P, info.cell);
  const act = formatChainEdgeSets(P, sets, edgeName, joinList);
  switch (rule) {
    case 'regionCrossCount':
      return `the region at ${loc} (${2 * info.k} border crossings) ${act}`;
    case 'regionMinCells':
      return `the ${info.k}-cell region at ${loc} needs ${info.k} separate visits (${act})`;
    case 'regionMustConnect':
      return `${loc} cannot enter and exit the region by itself (${act})`;
    case 'regionBorderCap':
      return `the border-crossing capacity of the region at ${loc} ${act}`;
    case 'regionBorderFloor':
      return `forced border crossings in the region at ${loc} use up its remaining ${2 * info.k}-crossing quota (${act})`;
    case 'regionMaxSpan':
      return `leaving room for another visit in the region at ${loc} ${act}`;
    case 'regionNoEarlyExit':
      return info.kind === 'border'
        ? `exiting the region early at ${loc} would strand dots (${act})`
        : `joining inside the region at ${loc} would finish a visit early (${act})`;
    case 'regionBorderCouple':
      return info.reason === 'tooMany'
        ? `the ${2 * info.k}-crossing limit of the region at ${loc} ${act}`
        : info.reason === 'strands'
          ? `the ${visitWord(info.k)}-visit constraint of the region at ${loc} ${act}`
          : `the ${2 * info.k}-crossing capacity of the region at ${loc} ${act}`;
    case 'regionQuotaConflict':
      return `saturating the ${2 * info.k}-crossing quota of the region at ${loc} ${act}`;
    default:
      return null;
  }
}

function explainRegionVisitStep(P, { rule, info, targets }, { cellName, edgeName, describeMarks, joinList, roles, nudgeRoles }) {
  if (!rule.startsWith('region')) return null;
  const loc = cellName(P, info.cell);
  const cross = 2 * info.k;
  switch (rule) {
    case 'regionCrossCount':
      if (info.mode === 'full') {
        return {
          nudge: 'Look at the borders of the highlighted region.',
          text: `The highlighted region must be entered ${visitWord(info.k)} (${cross} border crossings) and already has all ${cross}, so cross out its remaining borders: ${describeMarks(P, targets)}.`,
        };
      }
      return {
        nudge: 'Look at the borders of the highlighted region.',
        text: `The highlighted region needs ${cross} border crossings (entered ${visitWord(info.k)}) and has only ${cross} open border edges left: ${describeMarks(P, targets)}.`,
      };
    case 'regionMinCells':
      return {
        nudge: 'Look closely at the highlighted region.',
        text: `The highlighted region has only ${info.k} dots and must be visited ${visitWord(info.k)}, so each dot is a separate visit: ${describeMarks(P, targets)}.`,
      };
    case 'regionMustConnect':
      return {
        nudge: `Look at ${loc} inside the highlighted region.`,
        text: `The highlighted region has only one visit left for multiple dots, so ${loc} cannot enter and immediately exit on its own — it must connect to its only remaining internal neighbor: ${describeMarks(P, targets)}.`,
      };
    case 'regionBorderCap':
      return {
        nudge: 'Look at the borders of the highlighted region.',
        text: `Counting at most 2 loop segments per dot, the highlighted region has just enough border-crossing capacity left to reach ${cross} crossings: ${describeMarks(P, targets)}.`,
      };
    case 'regionBorderFloor': {
      const nc = (info.needCells || []).map((u) => cellName(P, u));
      const who = nc.length === 1 ? `dot ${nc[0]}` : `dots ${joinList(nc)}`;
      const times = info.floor === 1 ? '1 more border crossing' : `${info.floor} more border crossings`;
      return {
        nudge: `Count the minimum border crossings forced by ${who} inside the highlighted region.`,
        text: `Inside the highlighted region, ${who} ${nc.length === 1 ? 'lacks' : 'lack'} enough open internal neighbors and must force at least ${times}, using up all remaining crossings of its ${cross}-crossing limit: ${describeMarks(P, targets)}.`,
      };
    }
    case 'regionMaxSpan':
      if (info.mode === 'borderOn') {
        return {
          nudge: `Look inside the highlighted region around ${loc}.`,
          text: `If ${loc} connected to both of its internal neighbors inside the highlighted region, one pass would consume too many dots and leave no room for ${info.k === 2 ? 'the second visit' : 'remaining visits'}: ${describeMarks(P, targets)}.`,
        };
      }
      return {
        nudge: 'Look inside the highlighted region.',
        text: `Connecting along ${describeMarks(P, { segOn: targets.segOff, segOff: [] })} inside the highlighted region would create a pass too long to leave enough dots for ${info.k === 2 ? 'a second visit' : 'all visits'}: ${describeMarks(P, targets)}.`,
      };
    case 'regionNoEarlyExit':
      if (info.kind === 'border') {
        const en = edgeName(P, info.edge);
        if (info.reason === 'noSecondVisit') {
          return {
            nudge: 'Look at the highlighted region and how the loop enters and exits it.',
            text: `Exiting the highlighted region across ${en} would use up every remaining dot in this pass, leaving no dots for another visit: ${describeMarks(P, targets)}.`,
          };
        }
        const visitsPhrase = info.k === 1 ? 'its only visit' : `all ${info.k} visits`;
        return {
          nudge: 'Look at the highlighted region and how the loop enters and exits it.',
          text: `Exiting the highlighted region across ${en} would finish ${visitsPhrase} while stranding unvisited dots inside: ${describeMarks(P, targets)}.`,
        };
      }
      if (info.reason === 'noSecondVisit') {
        return {
          nudge: 'Look at the highlighted region and how the loop enters and exits it.',
          text: `Connecting along ${describeMarks(P, { segOn: targets.segOff, segOff: [] })} inside the highlighted region would use up every dot in one pass, leaving no dots for another visit: ${describeMarks(P, targets)}.`,
        };
      }
      {
        const visitsPhrase = info.k === 1 ? 'its only visit' : `all ${info.k} visits`;
        return {
          nudge: 'Look at the highlighted region and how the loop enters and exits it.',
          text: `Joining those border-connected paths inside the highlighted region would finish ${visitsPhrase} while leaving unvisited dots behind: ${describeMarks(P, targets)}.`,
        };
      }
    case 'regionBorderCouple': {
      const en = edgeName(P, info.edge);
      const hypo = info.forcedVal === E_OFF ? `Drawing ${en}` : `Crossing out ${en}`;
      if (info.reason === 'tooMany') {
        const starvedNames = (info.starved || []).map((u) => cellName(P, u));
        const detail = info.edgeKind === 'border' && starvedNames.length
          ? `would complete ${loc} and force ${joinList(starvedNames)} to cross the border too, pushing the highlighted region past its ${cross}-crossing limit (at least ${info.got} crossings)`
          : starvedNames.length >= 2
            ? `would force ${starvedNames.length === 2 ? `both ${starvedNames[0]} and ${starvedNames[1]}` : joinList(starvedNames)} to cross the border, pushing the highlighted region past its ${cross}-crossing limit (at least ${info.got} crossings)`
            : `would force at least ${info.got} border crossings in the highlighted region, exceeding its ${cross}-crossing limit`;
        return {
          nudge: `Check how ${en} affects the border-crossing quota inside the highlighted region around ${loc}.`,
          text: `${hypo} ${detail}: ${describeMarks(P, targets)}.`,
        };
      }
      if (info.reason === 'strands') {
        return {
          nudge: `Check how ${en} affects the visits inside the highlighted region around ${loc}.`,
          text: `${hypo} would leave the highlighted region unable to be visited ${visitWord(info.k)} cleanly: ${describeMarks(P, targets)}.`,
        };
      }
      const aName = cellName(P, info.a), bName = cellName(P, info.b);
      return {
        nudge: `Check the remaining border-crossing capacity of the highlighted region around ${aName} and ${bName}.`,
        text: `${hypo} would use up exits on ${aName} and ${bName}, leaving the highlighted region able to reach at most ${info.got} of its ${cross} required border crossings: ${describeMarks(P, targets)}.`,
      };
    }
    case 'regionQuotaConflict': {
      const en = edgeName(P, info.edge);
      const hypo = info.forcedVal === E_OFF ? `Drawing ${en}` : `Crossing out ${en}`;
      const fCell = info.failCell;
      if (roles && fCell >= 0) {
        roles.problem.push(fCell);
        nudgeRoles?.focus.push(fCell);
      }
      const wavePhrase = info.waveKind === 'crossFull'
        ? `fills all ${cross} border crossings of the highlighted region (closing its other borders)`
        : info.waveKind === 'crossNeed'
          ? `leaves only ${cross} open borders on the highlighted region (forcing them all on)`
          : info.waveKind === 'borderCap'
            ? `uses up the border-crossing capacity of the highlighted region`
            : `pushes forced border crossings in the highlighted region to its ${cross}-crossing limit`;
      const outcome = info.failKind === 'branch'
        ? `giving ${cellName(P, fCell)} three loop segments`
        : info.failKind === 'strand'
          ? `leaving ${cellName(P, fCell)} with fewer than two exits`
          : info.failKind === 'neighborRoom'
            ? `leaving the neighboring region at ${cellName(P, fCell)} unable to be visited ${visitWord(info.failK)}`
            : `leaving the highlighted region unable to be visited ${visitWord(info.k)}`;
      return {
        nudge: `Check how ${en} affects the highlighted region’s ${cross}-crossing quota.`,
        text: `${hypo} ${wavePhrase}, ${outcome}: ${describeMarks(P, targets)}.`,
      };
    }
    default:
      return null;
  }
}

export const regionVisitsRules = {
  docSection: {
    id: 'variant-regionvisits',
    title: 'Entry-Exit & Double Back',
    icon: '🚪',
    summaryMd: 'The grid is partitioned into rooms by thick region borders, and the single closed loop must visit **every dot** (Simple Loop). In **Entry-Exit**, the loop enters and exits each room **exactly once** (2 border crossings). In **Double Back**, the loop enters and exits each room **exactly twice** (4 border crossings).',
    summaryHtml: 'The grid is partitioned into rooms by thick region borders, and the single closed loop must visit <b>every dot</b> (Simple Loop). In <b>Entry-Exit</b>, the loop enters and exits each room <b>exactly once</b> (2 border crossings). In <b>Double Back</b>, the loop enters and exits each room <b>exactly twice</b> (4 border crossings).',
  },
  auditLabel: 'Region Visits',
  auditSeed: 91234,
  auditRaw(raw) {
    if (!raw.regionVisits || !raw.regionVisits.length) return null;
    if (!raw.regions || raw.regions.length !== raw.rows * raw.cols) return 'regionVisits requires valid regions partition';
    const seenReg = new Set();
    for (const rv of raw.regionVisits) {
      if (!Number.isInteger(rv.r) || !Number.isInteger(rv.c) || rv.r < 0 || rv.r >= raw.rows || rv.c < 0 || rv.c >= raw.cols) {
        return 'regionVisits clue outside board';
      }
      if (!Number.isInteger(rv.k) || rv.k < 1 || rv.k > 3) return `bad regionVisits k=${rv.k}`;
      const rid = raw.regions[rv.r * raw.cols + rv.c];
      if (rid < 0) return 'regionVisits on void cell';
      if (seenReg.has(rid)) return 'duplicate regionVisits on same region';
      seenReg.add(rid);
    }
    return null;
  },
  renderDoc() { return ''; },
  rules: REGION_VISITS_RULES,
  firstUnsatisfiedOnClose: firstUnsatisfiedRegionVisitOnClose,
  explain: explainRegionVisitStep,
  describeChainStep: describeRegionVisitChainStep,
  describeCloseTarget(P, info, { cellName }) {
    const rv = info.rvIdx !== undefined && info.rvIdx >= 0 && P.regionVisits ? P.regionVisits[info.rvIdx] : null;
    if (!rv) return null;
    return { label: `the region at ${cellName(P, rv.cells[0])} (needs ${2 * rv.k} border crossings)`, cells: Array.from(rv.cells) };
  },
  describeBroke(P, broke, { cellName }) {
    if (broke.kind !== 'regionVisit') return null;
    const rv = P.regionVisits && P.regionVisits[broke.rvIdx];
    const cells = rv ? Array.from(rv.cells) : (broke.cells || []);
    const loc = cells.length ? cellName(P, cells[0]) : '?';
    return {
      text: `the region at ${loc} cannot be visited ${visitWord(broke.k)}`,
      cells: [],
      area: cells,
    };
  },
};
