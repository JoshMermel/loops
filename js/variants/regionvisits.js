// Entry-Exit (k=1) & Double Back (k=2) region-visit constraint module (pure logic, no DOM).
//
// Rules (always paired with `fullBoard: true` / Simple Loop + `p.regions`):
//   * Each constrained region `{ r, c, k }` (CSV `r:c:RV1` or `r:c:RV2`) must be entered and exited
//     by the single closed loop exactly `k` times (`2*k` border crossings).
//   * Entry-Exit: every region has `k = 1` (enter & exit once).
//   * Double Back: every region has `k = 2` (enter & exit twice).

import { regionOutlinePath } from './_regions.js';

const E_UNKNOWN = 0, E_ON = 1, E_OFF = 2;

/** True if edge `x` touches any constrained region-visit region (used for lookahead frontier). */
export function isRegionVisitEdge(P, x) {
  if (!P.hasRegionVisits || !P._erOff) return false;
  const end = P._erOff[x + 1];
  for (let p = P._erOff[x]; p < end; p++) {
    if (P.regionVisitIdxByReg[P._erData[p]] >= 0) return true;
  }
  return false;
}

/** Attach compiled Region Visits structures to `compiled` (called from `compile()` in `js/logic.js`). */
export function compileRegionVisits(compiled, raw) {
  const { cols } = compiled;
  const rawList = raw.regionVisits || [];
  if (!rawList.length || !compiled.hasRegions || compiled.regionsInvalid) {
    compiled.regionVisits = [];
    compiled.hasRegionVisits = false;
    compiled.regionVisitIdxByReg = null;
    compiled.regionVisitsUniformK = 0;
    compiled.regionVisitsImpossible = Boolean(rawList.length && (!compiled.hasRegions || compiled.regionsInvalid));
    return;
  }

  const { numRegions, regionOf, regionList } = compiled;
  const idxByReg = new Int16Array(numRegions).fill(-1);
  const visits = [];
  let impossible = numRegions < 2;
  let uniformK = 0;

  for (let i = 0; i < rawList.length; i++) {
    const rv = rawList[i];
    const cell = rv.r * cols + rv.c;
    const regId = cell >= 0 && cell < compiled.N ? regionOf[cell] : -1;
    if (regId < 0 || idxByReg[regId] >= 0) { impossible = true; continue; }
    const reg = regionList[regId];
    const k = rv.k;
    if (!Number.isInteger(k) || k < 1 || reg.cells.length < k || reg.borderEdges.length < 2 * k) {
      impossible = true;
    }
    if (uniformK === 0) uniformK = k;
    else if (uniformK !== k) uniformK = -1;
    idxByReg[regId] = visits.length;
    visits.push({
      r: reg.topLeftR,
      c: reg.topLeftC,
      k,
      regId,
      cells: reg.cells,
      borderEdges: reg.borderEdges,
      innerEdges: reg.innerEdges,
    });
  }
  if (visits.length !== numRegions) uniformK = 0;
  else if (uniformK < 0) uniformK = 0;

  compiled.regionVisits = visits;
  compiled.hasRegionVisits = visits.length > 0;
  compiled.regionVisitIdxByReg = idxByReg;
  compiled.regionVisitsUniformK = uniformK;
  compiled.regionVisitsImpossible = impossible;
}

export function serializeRegionVisits(p, parts) {
  for (const rv of p.regionVisits || []) parts.push(`${rv.r}:${rv.c}:RV${rv.k}`);
}

export function parseRegionVisitsToken(r, c, tag, acc) {
  if (tag.length < 3 || tag[0] !== 'R' || tag[1] !== 'V') return false;
  const k = Number(tag.slice(2));
  if (!Number.isInteger(k) || k < 1) return false;
  acc.regionVisits.push({ r, c, k });
  return true;
}

export function symmetryRegionVisits(p, swap, flipR, flipC) {
  const list = p.regionVisits || [];
  if (!list.length || !p.regions || !p.regions.length) return '';
  // Canonicalize each region's top-left cell under the dihedral transform so equivalent rotations match!
  const { rows, cols, regions } = p;
  const R = swap ? cols : rows;
  const C = swap ? rows : cols;
  const xform = (r, c) => {
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    return [r, c];
  };
  // Compute minimum transformed cell index per original region ID
  const minCellByReg = new Map();
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const rid = regions[r * cols + c];
      if (rid < 0) continue;
      const [nr, nc] = xform(r, c);
      const nidx = nr * C + nc;
      const prev = minCellByReg.get(rid);
      if (prev === undefined || nidx < prev) minCellByReg.set(rid, nidx);
    }
  }
  return '|RV:' + list.map((rv) => {
    const rid = regions[rv.r * cols + rv.c];
    const minIdx = minCellByReg.get(rid);
    const nr = (minIdx / C) | 0, nc = minIdx % C;
    return [minIdx, `${nr}:${nc}:${rv.k}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

export function rotateRegionVisitsCW(P) {
  const R = P.rows;
  return (P.regionVisits || []).map((rv) => ({ r: rv.c, c: R - 1 - rv.r, k: rv.k }));
}

// ------------------------------------------------------------ Region strand analysis (pure, allocation-light)

/**
 * Analyze internal E_ON strands inside region `rv`:
 *   - `onB`, `unkB`: E_ON and E_UNKNOWN counts across `rv.borderEdges`
 *   - `compStrands`, `compCells`: number of completed strands (both ends cross border ON) & cells inside them
 *   - `compId`: Map<cell, { cid, size, borderEnds }> for open internal E_ON components
 */
function analyzeRegionStrands(P, e, rv) {
  const { ed, nb, regionOf } = P;
  const { regId, cells, borderEdges } = rv;
  let onB = 0, unkB = 0;
  for (let i = 0; i < borderEdges.length; i++) {
    const v = e[borderEdges[i]];
    if (v === E_ON) onB++;
    else if (v === E_UNKNOWN) unkB++;
  }

  // Trace internal E_ON paths among `cells`
  const vis = new Set();
  const cellComp = new Map();
  let compStrands = 0, compCells = 0, nextCid = 0;
  let hasInternalCycle = false;

  for (let i = 0; i < cells.length; i++) {
    const start = cells[i];
    if (vis.has(start)) continue;
    // BFS over internal E_ON edges within regId
    const comp = [start];
    vis.add(start);
    let bEnds = 0;
    let internalEdgeCount = 0;
    for (let q = 0; q < comp.length; q++) {
      const u = comp[q];
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || e[x] !== E_ON) continue;
        const w = nb[u4 + d];
        if (regionOf[w] !== regId) {
          bEnds++;
        } else {
          internalEdgeCount++;
          if (!vis.has(w)) {
            vis.add(w);
            comp.push(w);
          }
        }
      }
    }
    internalEdgeCount >>= 1;
    if (internalEdgeCount >= comp.length) hasInternalCycle = true;
    const cid = nextCid++;
    const info = { cid, size: comp.length, borderEnds: bEnds };
    if (bEnds >= 2) {
      compStrands++;
      compCells += comp.length;
    }
    for (let q = 0; q < comp.length; q++) cellComp.set(comp[q], info);
  }

  return { onB, unkB, compStrands, compCells, hasInternalCycle, cellComp };
}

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

  // Strand-count check & early-exit internal edge bans (sound on fullBoard)
  if (P.fullBoard) {
    const a = analyzeRegionStrands(P, e, rv);
    if (a.hasInternalCycle) return false;
    const remStrands = rv.k - a.compStrands;
    const remCells = cells.length - a.compCells;
    if (remStrands < 0) return false;
    if (remStrands === 0 && remCells > 0) return false;
    if (remStrands > remCells) return false;

    const { edgeA, edgeB, ed, nb, regionOf } = P;
    // 1. Border-edge early-exit ban: a border-anchored component cannot take a 2nd border exit early
    for (let i = 0; i < borderEdges.length; i++) {
      const x = borderEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      const u = regionOf[edgeA[x]] === rv.regId ? edgeA[x] : edgeB[x];
      const cu = a.cellComp.get(u);
      if (!cu || cu.borderEnds !== 1) continue;
      const newRemStrands = remStrands - 1;
      const newRemCells = remCells - cu.size;
      if ((newRemStrands === 0 && newRemCells > 0) || newRemStrands > newRemCells) {
        if (!setEdge(x, E_OFF)) return false;
      }
    }
    // 2. Internal-edge early-exit ban: joining two border-anchored components cannot finish a visit early
    for (let i = 0; i < innerEdges.length; i++) {
      const x = innerEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      const ca = a.cellComp.get(edgeA[x]);
      const cb = a.cellComp.get(edgeB[x]);
      if (!ca || !cb || ca.cid === cb.cid) continue;
      if (ca.borderEnds === 1 && cb.borderEnds === 1) {
        const newRemStrands = remStrands - 1;
        const newRemCells = remCells - (ca.size + cb.size);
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
        const cu = a.cellComp.get(u);
        if (!cu || cu.borderEnds >= 2 || cu.size > 1) continue;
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
        const ca = a.cellComp.get(edgeA[x]);
        const cb = a.cellComp.get(edgeB[x]);
        if (!ca || !cb || ca.cid === cb.cid) continue;
        if (ca.size + cb.size > maxStrand) {
          if (!setEdge(x, E_OFF)) return false;
        }
      }
      // 3-exit cell with 2 open internal edges whose union exceeds maxStrand (or forms cycle) must use its 3rd edge
      for (let i = 0; i < cells.length; i++) {
        const u = cells[i];
        const cu = a.cellComp.get(u);
        if (!cu || cu.borderEnds >= 2 || cu.size > 1) continue;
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
          const c1 = a.cellComp.get(unkIn1);
          const c2 = a.cellComp.get(unkIn2);
          if (c1 && c2) {
            const mergedSz = 1 + c1.size + c2.size;
            const bad = (c1.cid === c2.cid) || mergedSz > maxStrand
              || (c1.borderEnds + c2.borderEnds >= 2 && (remStrands - 1 > remCells - mergedSz));
            if (bad && !setEdge(unkB, E_ON)) return false;
          }
        }
      }
    }
  }

  // 5. Per-cell degree-capped border capacity: each cell u can add at most min(2 - degOn(u), unkB(u)) border crossings
  {
    const { ed, nb, regionOf } = P;
    let curOnB = 0, totalCap = 0;
    for (let i = 0; i < borderEdges.length; i++) if (e[borderEdges[i]] === E_ON) curOnB++;
    for (let i = 0; i < cells.length; i++) {
      const u = cells[i], u4 = u * 4;
      let degOn = 0, unkB = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0) continue;
        if (e[x] === E_ON) degOn++;
        else if (e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] !== rv.regId) unkB++;
      }
      const remDeg = 2 - degOn;
      if (remDeg < 0) return false;
      totalCap += remDeg < unkB ? remDeg : unkB;
    }
    if (curOnB + totalCap < need) return false;
    if (curOnB + totalCap === need && totalCap > 0) {
      for (let i = 0; i < cells.length; i++) {
        const u = cells[i], u4 = u * 4;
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
  return true;
}

// ------------------------------------------------------------ Direct loop satisfaction & contradiction checks

function isSingleRegionVisitSatisfied(P, e, rv) {
  let onB = 0;
  for (let i = 0; i < rv.borderEdges.length; i++) {
    if (e[rv.borderEdges[i]] === E_ON) onB++;
  }
  return onB === 2 * rv.k;
}

export function firstUnsatisfiedRegionVisit(P, e) {
  if (!P.hasRegionVisits) return -1;
  for (let k = 0; k < P.regionVisits.length; k++) {
    if (!isSingleRegionVisitSatisfied(P, e, P.regionVisits[k])) return k;
  }
  return -1;
}

export function isRegionVisitsSatisfied(P, e) {
  return firstUnsatisfiedRegionVisit(P, e) < 0;
}

export function firstUnsatisfiedRegionVisitOnClose(P, st, closingEdge) {
  if (!P.hasRegionVisits) return -1;
  const prev = st.e[closingEdge];
  st.e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedRegionVisit(P, st.e);
  st.e[closingEdge] = prev;
  return bad;
}

/** Contradiction check for `js/imagine.js` lookahead. */
export function regionVisitContradiction(P, st) {
  if (!P.hasRegionVisits) return null;
  const e = st.e;
  for (let k = 0; k < P.regionVisits.length; k++) {
    const rv = P.regionVisits[k];
    const need = 2 * rv.k;
    const a = analyzeRegionStrands(P, e, rv);
    if (a.onB > need || a.onB + a.unkB < need) {
      return { kind: 'regionVisit', rvIdx: k, regId: rv.regId, k: rv.k, cells: Array.from(rv.cells) };
    }
    if (P.fullBoard) {
      const remStrands = rv.k - a.compStrands;
      const remCells = rv.cells.length - a.compCells;
      if (a.hasInternalCycle || remStrands < 0 || (remStrands === 0 && remCells > 0) || remStrands > remCells) {
        return { kind: 'regionVisit', rvIdx: k, regId: rv.regId, k: rv.k, cells: Array.from(rv.cells) };
      }
    }
    // Check degree-capped border capacity
    let totalCap = 0;
    const { ed, nb, regionOf } = P;
    for (let i = 0; i < rv.cells.length; i++) {
      const u = rv.cells[i], u4 = u * 4;
      let degOn = 0, unkB = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0) continue;
        if (e[x] === E_ON) degOn++;
        else if (e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] !== rv.regId) unkB++;
      }
      const remDeg = Math.max(0, 2 - degOn);
      totalCap += remDeg < unkB ? remDeg : unkB;
    }
    if (a.onB + totalCap < need) {
      return { kind: 'regionVisit', rvIdx: k, regId: rv.regId, k: rv.k, cells: Array.from(rv.cells) };
    }
  }
  return null;
}

/** Live Region Visits error states from player marks alone (zero false positives). */
export function regionVisitStates(P, marks) {
  if (!P.hasRegionVisits) return [];
  const e = marks.edges;
  return P.regionVisits.map((rv) => {
    const need = 2 * rv.k;
    const a = analyzeRegionStrands(P, e, rv);
    if (a.onB > need || a.onB + a.unkB < need) return 'bad';
    if (P.fullBoard) {
      const remStrands = rv.k - a.compStrands;
      const remCells = rv.cells.length - a.compCells;
      if (a.hasInternalCycle || remStrands < 0 || (remStrands === 0 && remCells > 0) || remStrands > remCells) return 'bad';
    }
    return '';
  });
}

/** Immediate local Auto-X bookkeeping: once a region has all 2*k border crossings ON, cross out its remaining border edges. */
export function autoXRegionVisits(P, w, add) {
  if (!P.hasRegionVisits) return;
  for (let k = 0; k < P.regionVisits.length; k++) {
    const rv = P.regionVisits[k];
    const need = 2 * rv.k;
    const be = rv.borderEdges;
    let onB = 0;
    for (let i = 0; i < be.length; i++) if (w[be[i]] === 1) onB++;
    if (onB === need) {
      for (let i = 0; i < be.length; i++) if (w[be[i]] !== 1) add(be[i]);
    }
    if (rv.cells.length === rv.k) {
      for (let i = 0; i < rv.innerEdges.length; i++) if (w[rv.innerEdges[i]] !== 1) add(rv.innerEdges[i]);
    }
  }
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
    for (let i = 0; i < rv.cells.length; i++) {
      const u = rv.cells[i];
      const cu = a.cellComp.get(u);
      if (!cu || cu.borderEnds >= 2 || cu.size > 1) continue;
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

    // Border edge finishing a border-anchored component early
    for (let i = 0; i < rv.borderEdges.length; i++) {
      const x = rv.borderEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      const u = regionOf[edgeA[x]] === rv.regId ? edgeA[x] : edgeB[x];
      const cu = a.cellComp.get(u);
      if (!cu || cu.borderEnds !== 1) continue;
      const newRemStrands = remStrands - 1;
      const newRemCells = remCells - cu.size;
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
      const ca = a.cellComp.get(edgeA[x]);
      const cb = a.cellComp.get(edgeB[x]);
      if (!ca || !cb || ca.cid === cb.cid) continue;
      if (ca.borderEnds === 1 && cb.borderEnds === 1) {
        const newRemStrands = remStrands - 1;
        const newRemCells = remCells - (ca.size + cb.size);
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
    let onB = 0, totalCap = 0;
    for (let i = 0; i < rv.borderEdges.length; i++) if (e[rv.borderEdges[i]] === E_ON) onB++;
    let overCap = false;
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
      if (remDeg < 0) { overCap = true; break; }
      totalCap += remDeg < unkB ? remDeg : unkB;
    }
    if (overCap || onB + totalCap !== need || totalCap === 0) continue;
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

    // 1. Internal edge whose merge exceeds maxStrand -> OFF
    for (let i = 0; i < rv.innerEdges.length; i++) {
      const x = rv.innerEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      const ca = a.cellComp.get(edgeA[x]);
      const cb = a.cellComp.get(edgeB[x]);
      if (!ca || !cb || ca.cid === cb.cid) continue;
      if (ca.size + cb.size > maxStrand) {
        out.push({
          sets: [['e', x, E_OFF]],
          info: { rvIdx: k, regId: rv.regId, k: rv.k, cell: rv.cells[0], edge: x, mode: 'innerOff', maxStrand, area: Array.from(rv.cells) },
        });
      }
    }
    // 2. 3-exit dot with 2 open internal edges that cannot both be used -> its border edge must be ON
    for (let i = 0; i < rv.cells.length; i++) {
      const u = rv.cells[i];
      const cu = a.cellComp.get(u);
      if (!cu || cu.borderEnds >= 2 || cu.size > 1) continue;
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
        const c1 = a.cellComp.get(unkIn1);
        const c2 = a.cellComp.get(unkIn2);
        if (c1 && c2) {
          const mergedSz = 1 + c1.size + c2.size;
          const bad = (c1.cid === c2.cid) || mergedSz > maxStrand
            || (c1.borderEnds + c2.borderEnds >= 2 && (remStrands - 1 > remCells - mergedSz));
          if (bad) {
            out.push({
              sets: [['e', unkB, E_ON]],
              info: { rvIdx: k, regId: rv.regId, k: rv.k, cell: u, edge: unkB, mode: 'borderOn', maxStrand, area: Array.from(rv.cells) },
            });
          }
        }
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
  for (const h of findRegionMaxSpan(P, st)) {
    const step = tryEmit('regionMaxSpan', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findRegionNoEarlyExit(P, st)) {
    const step = tryEmit('regionNoEarlyExit', h.sets, h.info);
    if (step) return step;
  }
  return null;
}

export const REGION_VISITS_RULES = [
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
    tier: 'Beginner',
    weight: 6,
    find: findRegionBorderCap,
    label: 'counting each dot’s remaining degree (at most 2) caps how many border crossings a region can still make — when capacity matches the required 2k crossings, those border crossings are forced and conflicting internal edges are blocked',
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
];

// ------------------------------------------------------------ Explanations & chain prose

const visitWord = (k) => (k === 1 ? 'once' : k === 2 ? 'twice' : `${k} times`);

export function describeRegionVisitChainStep(P, s, { cellName, edgeName, joinList }) {
  const { rule, info, sets } = s;
  if (!rule.startsWith('region')) return null;
  const loc = cellName(P, info.cell);
  const on = sets.filter((x) => x[2] === E_ON).map((x) => edgeName(P, x[1]));
  const off = sets.filter((x) => x[2] === E_OFF).map((x) => edgeName(P, x[1]));
  const act = [on.length ? `draws ${joinList(on)}` : '', off.length ? `blocks ${joinList(off)}` : ''].filter(Boolean).join(' and ');
  switch (rule) {
    case 'regionCrossCount':
      return `the region at ${loc} (${2 * info.k} border crossings) ${act}`;
    case 'regionMinCells':
      return `the ${info.k}-cell region at ${loc} needs ${info.k} separate visits (${act})`;
    case 'regionMustConnect':
      return `${loc} cannot enter and exit the region by itself (${act})`;
    case 'regionBorderCap':
      return `the border-crossing capacity of the region at ${loc} ${act}`;
    case 'regionMaxSpan':
      return `leaving room for another visit in the region at ${loc} ${act}`;
    case 'regionNoEarlyExit':
      return info.kind === 'border'
        ? `exiting the region early at ${loc} would strand dots (${act})`
        : `joining inside the region at ${loc} would finish a visit early (${act})`;
    default:
      return null;
  }
}

export function explainRegionVisitStep(P, { rule, info, targets }, { cellName, edgeName, describeMarks }) {
  if (!rule.startsWith('region')) return null;
  const loc = cellName(P, info.cell);
  const cross = 2 * info.k;
  switch (rule) {
    case 'regionCrossCount':
      if (info.mode === 'full') {
        return {
          nudge: `Count the border crossings of the highlighted region (top-left ${loc}) — it can only be visited ${visitWord(info.k)}.`,
          text: `The highlighted region (top-left ${loc}) must be entered and exited ${visitWord(info.k)} (${cross} border crossings) and already has all ${cross}, so cross out its remaining borders: ${describeMarks(P, targets)}.`,
        };
      }
      return {
        nudge: `Count the remaining open border edges of the highlighted region (top-left ${loc}).`,
        text: `The highlighted region (top-left ${loc}) needs ${cross} border crossings (entered ${visitWord(info.k)}) and has only ${cross} open border edges left: ${describeMarks(P, targets)}.`,
      };
    case 'regionMinCells':
      return {
        nudge: `Look at the highlighted ${info.k}-dot region (top-left ${loc}) — it must be visited ${visitWord(info.k)}.`,
        text: `The highlighted region (top-left ${loc}) has only ${info.k} dots and must be visited ${visitWord(info.k)}, so each dot is a separate visit: ${describeMarks(P, targets)}.`,
      };
    case 'regionMustConnect':
      return {
        nudge: `Look at ${loc} inside the highlighted region — it cannot enter and immediately exit by itself.`,
        text: `The highlighted region has only one visit left for multiple dots, so ${loc} cannot enter and immediately exit on its own — it must connect to its only remaining internal neighbor: ${describeMarks(P, targets)}.`,
      };
    case 'regionBorderCap':
      return {
        nudge: `Count how many border crossings each dot in the highlighted region (top-left ${loc}) can still contribute (at most 2 segments per dot).`,
        text: `Counting at most 2 loop segments per dot, the highlighted region (top-left ${loc}) has just enough border-crossing capacity left to reach ${cross} crossings: ${describeMarks(P, targets)}.`,
      };
    case 'regionMaxSpan':
      if (info.mode === 'borderOn') {
        return {
          nudge: `Look at ${loc} in the highlighted region — what happens if it connects to both of its internal neighbors instead of crossing the border?`,
          text: `If ${loc} connected to both of its internal neighbors inside the highlighted region, one pass would consume too many dots and leave no room for ${info.k === 2 ? 'the second visit' : 'remaining visits'}: ${describeMarks(P, targets)}.`,
        };
      }
      return {
        nudge: `Check how many dots one pass inside the highlighted region (top-left ${loc}) can take while still leaving room for ${info.k === 2 ? 'a second visit' : 'all visits'}.`,
        text: `Connecting along ${describeMarks(P, { segOn: targets.segOff })} inside the highlighted region (top-left ${loc}) would create a pass too long to leave enough dots for ${info.k === 2 ? 'a second visit' : 'all visits'}: ${describeMarks(P, targets)}.`,
      };
    case 'regionNoEarlyExit':
      if (info.kind === 'border') {
        const en = edgeName(P, info.edge);
        if (info.reason === 'noSecondVisit') {
          return {
            nudge: `Check what happens if the loop exits the highlighted region across ${en}.`,
            text: `Exiting the highlighted region across ${en} would use up every remaining dot in this pass, leaving no dots for another visit: ${describeMarks(P, targets)}.`,
          };
        }
        const visitsPhrase = info.k === 1 ? 'its only visit' : `all ${info.k} visits`;
        return {
          nudge: `Check what happens if the loop exits the highlighted region across ${en}.`,
          text: `Exiting the highlighted region across ${en} would finish ${visitsPhrase} while stranding unvisited dots inside: ${describeMarks(P, targets)}.`,
        };
      }
      if (info.reason === 'noSecondVisit') {
        return {
          nudge: `Look inside the highlighted region (top-left ${loc}) — remember the loop must visit it ${visitWord(info.k)}.`,
          text: `Connecting along ${describeMarks(P, { segOn: targets.segOff })} inside the highlighted region (top-left ${loc}) would use up every dot in one pass, leaving no dots for another visit: ${describeMarks(P, targets)}.`,
        };
      }
      {
        const visitsPhrase = info.k === 1 ? 'its only visit' : `all ${info.k} visits`;
        return {
          nudge: `Look inside the highlighted region (top-left ${loc}) — check whether joining those paths strands unvisited dots.`,
          text: `Joining those border-connected paths inside the highlighted region (top-left ${loc}) would finish ${visitsPhrase} while leaving unvisited dots behind: ${describeMarks(P, targets)}.`,
        };
      }
    default:
      return null;
  }
}

export const regionVisitsVariant = {
  id: 'regionVisits',
  name: 'Entry-Exit / Double Back',
  field: 'regionVisits',
  ruleFlag: 'regionVisitsOnly',
  closeInfoKey: 'rvIdx',
  active: (P) => Boolean(P && P.hasRegionVisits),
  stateKey: 'regionVisitState',
  helpCardId: 'help-card-entryexit',
  helpCardIds: ['help-card-entryexit', 'help-card-doubleback'],
  helpCardsFor(P) {
    if (!P || !P.hasRegionVisits) return { 'help-card-entryexit': false, 'help-card-doubleback': false };
    return {
      'help-card-entryexit': P.regionVisits.some((rv) => rv.k === 1),
      'help-card-doubleback': P.regionVisits.some((rv) => rv.k === 2),
    };
  },
  helpClause: 'entering and exiting every region the required number of times',
  helpClauseFor(P) {
    if (P && P.regionVisitsUniformK === 1) return 'entering and exiting every region once';
    if (P && P.regionVisitsUniformK === 2) return 'entering and exiting every region twice';
    return 'entering and exiting every region the required number of times';
  },
  guideAnchor: '#variant-regionvisits',
  hintClueLabel: 'the highlighted region',
  hasHintClue: (P, rule) => Boolean(P && P.hasRegionVisits && rule.startsWith('region')),
  docSection: {
    id: 'variant-regionvisits',
    title: 'Entry-Exit & Double Back',
    icon: '🚪',
    summaryMd: 'The grid is partitioned into rooms by thick region borders, and the single closed loop must visit **every dot** (Simple Loop). In **Entry-Exit**, the loop enters and exits each room **exactly once** (2 border crossings). In **Double Back**, the loop enters and exits each room **exactly twice** (4 border crossings).',
    summaryHtml: 'The grid is partitioned into rooms by thick region borders, and the single closed loop must visit <b>every dot</b> (Simple Loop). In <b>Entry-Exit</b>, the loop enters and exits each room <b>exactly once</b> (2 border crossings). In <b>Double Back</b>, the loop enters and exits each room <b>exactly twice</b> (4 border crossings).',
  },
  compile: compileRegionVisits,
  serialize: serializeRegionVisits,
  parseToken: parseRegionVisitsToken,
  symmetry: symmetryRegionVisits,
  rotateCW: rotateRegionVisitsCW,
  isSatisfied: isRegionVisitsSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedRegionVisitOnClose,
  propagateClue: propagateRegionVisitClue,
  clueStates: regionVisitStates,
  autoX: autoXRegionVisits,
  autoXIterative: false,
  rules: REGION_VISITS_RULES,
  explain: explainRegionVisitStep,
  describeChainStep: describeRegionVisitChainStep,
  printLegend(puzzles, icon) {
    const has1 = puzzles.some((p) => p && p.regionVisits?.some((rv) => rv.k === 1));
    const has2 = puzzles.some((p) => p && p.regionVisits?.some((rv) => rv.k === 2));
    const out = [];
    if (has1) {
      out.push({
        id: 'entryexit',
        cardId: 'help-card-entryexit',
        icon: icon('<rect x="2" y="2" width="12" height="12" fill="none" stroke="#111" stroke-width="1.8"/><path d="M0 8H8V16" fill="none" stroke="#111" stroke-width="1.4"/>'),
        text: 'Entry-Exit: enter & exit each region once (2 crossings)',
      });
    }
    if (has2) {
      out.push({
        id: 'doubleback',
        cardId: 'help-card-doubleback',
        icon: icon('<rect x="2" y="2" width="12" height="12" fill="none" stroke="#111" stroke-width="1.8"/><path d="M0 5H16M0 11H16" fill="none" stroke="#111" stroke-width="1.3"/>'),
        text: 'Double Back: enter & exit each region twice (4 crossings)',
      });
    }
    return out.length ? out : null;
  },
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
  preservesSymmetry(P, def, cellMap) {
    if (!P.hasRegionVisits) return true;
    for (let i = 0; i < P.N; i++) {
      const r1 = P.regionOf[i], r2 = P.regionOf[cellMap[i]];
      if (r1 < 0 || r2 < 0) continue;
      const k1 = P.regionVisitIdxByReg[r1] >= 0 ? P.regionVisits[P.regionVisitIdxByReg[r1]].k : 0;
      const k2 = P.regionVisitIdxByReg[r2] >= 0 ? P.regionVisits[P.regionVisitIdxByReg[r2]].k : 0;
      if (k1 !== k2) return false;
    }
    return true;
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
  badKeyPrefix: 'rv',
  renderLayer: 'face',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const ox = vx(0) - S / 2, oy = vy(0) - S / 2;
    for (let k = 0; k < P.regionVisits.length; k++) {
      if (states[k] === 'bad' && show.has(`rv${k}`)) {
        const path = regionOutlinePath(P, P.regionVisits[k].regId, ox, oy, S, S, 4);
        if (path) g += `<path class="region-bad" d="${path}"/>`;
      }
    }
    return g;
  },
  renderPrint() { return ''; },
  renderDoc() { return ''; },
};
