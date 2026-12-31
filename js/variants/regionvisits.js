// Entry-Exit (k=1) & Double Back (k=2) region-visit constraint module (pure logic, no DOM).
//
// Rules (always paired with `fullBoard: true` / Simple Loop + `p.regions`):
//   * Each constrained region `{ r, c, k }` (CSV `r:c:RV1` or `r:c:RV2`) must be entered and exited
//     by the single closed loop exactly `k` times (`2*k` border crossings).
//   * Entry-Exit: every region has `k = 1` (enter & exit once).
//   * Double Back: every region has `k = 2` (enter & exit twice).

import {
  regionOutlinePath, isRegionClueEdge, symmetryRegionClues, preservesRegionClueSymmetry,
} from './_regions.js';
import { E_UNKNOWN, E_ON, E_OFF } from '../constants.js';

/** True if edge `x` touches any constrained region-visit region (used for lookahead frontier). */
export function isRegionVisitEdge(P, x) {
  return Boolean(P.hasRegionVisits && isRegionClueEdge(P, x, P.regionVisitIdxByReg));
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

function serializeRegionVisits(p, parts) {
  for (const rv of p.regionVisits || []) parts.push(`${rv.r}:${rv.c}:RV${rv.k}`);
}

function parseRegionVisitsToken(r, c, tag, acc) {
  if (tag.length < 3 || tag[0] !== 'R' || tag[1] !== 'V') return false;
  const k = Number(tag.slice(2));
  if (!Number.isInteger(k) || k < 1) return false;
  acc.regionVisits.push({ r, c, k });
  return true;
}

function symmetryRegionVisits(p, swap, flipR, flipC) {
  return symmetryRegionClues(p, p.regionVisits, '|RV:', (rv) => rv.k, swap, flipR, flipC);
}

function rotateRegionVisitsCW(P) {
  const R = P.rows;
  return (P.regionVisits || []).map((rv) => ({ r: rv.c, c: R - 1 - rv.r, k: rv.k }));
}

// ------------------------------------------------------------ Region strand analysis (zero-allocation typed scratch)

let rvStamp = new Int32Array(0);
let rvCid = new Int16Array(0);
let rvQueue = new Int16Array(0);
let rvCompSize = new Int16Array(0);
let rvCompBEnds = new Uint8Array(0);
let rvStampSeq = 0;

function ensureStrandScratch(N) {
  if (rvStamp.length >= N) return;
  rvStamp = new Int32Array(N);
  rvCid = new Int16Array(N);
  rvQueue = new Int16Array(N);
  rvCompSize = new Int16Array(N);
  rvCompBEnds = new Uint8Array(N);
}

/**
 * Analyze internal E_ON strands inside region `rv` using reusable typed scratch arrays (never called nested):
 *   - `onB`, `unkB`: E_ON and E_UNKNOWN counts across `rv.borderEdges`
 *   - `compStrands`, `compCells`: completed strands (borderEnds >= 2) & cells inside them
 *   - `cid[u]`, `size[cid]`, `borderEnds[cid]`: per-cell component lookup for `u` in `rv.cells`
 */
export function analyzeRegionStrands(P, e, rv) {
  const { N, ed, nb, regionOf } = P;
  const { regId, cells, borderEdges } = rv;
  ensureStrandScratch(N);
  if (++rvStampSeq >= 0x7ffffff0) { rvStamp.fill(0); rvStampSeq = 1; }
  const seq = rvStampSeq;

  let onB = 0, unkB = 0;
  for (let i = 0; i < borderEdges.length; i++) {
    const v = e[borderEdges[i]];
    if (v === E_ON) onB++;
    else if (v === E_UNKNOWN) unkB++;
  }

  let compStrands = 0, compCells = 0, nextCid = 0;
  let hasInternalCycle = false;

  for (let i = 0; i < cells.length; i++) {
    const start = cells[i];
    if (rvStamp[start] === seq) continue;
    let qh = 0, qt = 0;
    rvStamp[start] = seq;
    rvQueue[qt++] = start;
    let bEnds = 0;
    let internalEdgeCount = 0;
    while (qh < qt) {
      const u = rvQueue[qh++];
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || e[x] !== E_ON) continue;
        const w = nb[u4 + d];
        if (regionOf[w] !== regId) {
          bEnds++;
        } else {
          internalEdgeCount++;
          if (rvStamp[w] !== seq) {
            rvStamp[w] = seq;
            rvQueue[qt++] = w;
          }
        }
      }
    }
    internalEdgeCount >>= 1;
    if (internalEdgeCount >= qt) hasInternalCycle = true;
    const cid = nextCid++;
    rvCompSize[cid] = qt;
    rvCompBEnds[cid] = bEnds;
    if (bEnds >= 2) {
      compStrands++;
      compCells += qt;
    }
    for (let q = 0; q < qt; q++) rvCid[rvQueue[q]] = cid;
  }

  return { onB, unkB, compStrands, compCells, hasInternalCycle, cid: rvCid, size: rvCompSize, borderEnds: rvCompBEnds };
}

/** Compute degree-capped remaining border crossing capacity for region `rv` (`sum min(2 - degOn(u), unkB(u))`). */
export function computeRegionBorderCap(P, e, rv) {
  const { ed, nb, regionOf } = P;
  const { regId, cells, borderEdges } = rv;
  let onB = 0;
  for (let i = 0; i < borderEdges.length; i++) if (e[borderEdges[i]] === E_ON) onB++;
  let totalCap = 0;
  let overCap = false;
  for (let i = 0; i < cells.length; i++) {
    const u = cells[i], u4 = u * 4;
    let degOn = 0, unkB = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0) continue;
      if (e[x] === E_ON) degOn++;
      else if (e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] !== regId) unkB++;
    }
    const remDeg = 2 - degOn;
    if (remDeg < 0) { overCap = true; continue; }
    totalCap += remDeg < unkB ? remDeg : unkB;
  }
  return { onB, totalCap, overCap };
}

/**
 * Compute per-cell minimum required additional border crossings on `fullBoard` for region `rv`:
 * every dot `u` needs `2 - degOn(u)` more segments, so with `unkIn(u)` open internal exits
 * it must add at least `max(0, (2 - degOn(u)) - unkIn(u))` border crossings.
 */
export function computeRegionBorderFloor(P, e, rv) {
  const { ed, nb, regionOf } = P;
  const { regId, cells, borderEdges } = rv;
  let onB = 0;
  for (let i = 0; i < borderEdges.length; i++) if (e[borderEdges[i]] === E_ON) onB++;
  let totalFloor = 0;
  let overCap = false;
  for (let i = 0; i < cells.length; i++) {
    const u = cells[i], u4 = u * 4;
    let degOn = 0, unkIn = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0) continue;
      if (e[x] === E_ON) degOn++;
      else if (e[x] === E_UNKNOWN && regionOf[nb[u4 + d]] === regId) unkIn++;
    }
    const remDeg = 2 - degOn;
    if (remDeg < 0) { overCap = true; continue; }
    if (remDeg > unkIn) totalFloor += remDeg - unkIn;
  }
  return { onB, totalFloor, overCap };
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

function isRegionVisitsSatisfied(P, e) {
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
    const capInfo = computeRegionBorderCap(P, e, rv);
    if (!capInfo.overCap && capInfo.onB + capInfo.totalCap < need) return 'bad';
    if (P.fullBoard) {
      const fl = computeRegionBorderFloor(P, e, rv);
      if (!fl.overCap && fl.onB + fl.totalFloor > need) return 'bad';
    }
    return '';
  });
}

/** Immediate local Auto-X bookkeeping: once a region has all 2*k border crossings ON, cross out its remaining border edges. */
function autoXRegionVisits(P, w, add) {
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
  preservesSymmetry(P, def, cellMap) {
    if (!P.hasRegionVisits) return true;
    return preservesRegionClueSymmetry(P, cellMap, (r) => (P.regionVisitIdxByReg[r] >= 0 ? P.regionVisits[P.regionVisitIdxByReg[r]].k : 0));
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
