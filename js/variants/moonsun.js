// Moon or Sun (月か太陽) constraint module (pure logic, no DOM).
//
// Rules (always paired with `p.regions`, NOT full-board):
//   * Bold borders divide the grid into rooms (`p.regions`, CSV `RG:<base62>`).
//   * Some dots inside rooms contain a Moon (`t: 'M'`, CSV `r:c:MM`) or a Sun (`t: 'S'`, CSV `r:c:MS`).
//   * Every room must contain at least one Moon or Sun, and the total number of rooms must be even.
//   * The single closed loop must enter and exit EVERY room exactly once (2 border crossings per room).
//   * Inside each room, the loop must visit ALL Moons and NO Suns, OR ALL Suns and NO Moons
//     (a room with only Moons must visit all Moons; a room with only Suns must visit all Suns).
//   * Consecutive rooms visited along the loop must strictly alternate between Moon rooms and Sun rooms.

import {
  regionOutlinePath, isRegionClueEdge,
} from './_regions.js';

const E_UNKNOWN = 0, E_ON = 1, E_OFF = 2;
const UNKNOWN = 0, OFF = 1, LOOP = 2;
export const MS_NONE = 0, MS_MOON = 1, MS_SUN = 2;

/** True if edge `x` touches any Moon or Sun room (used for lookahead frontier). */
export function isMoonSunEdge(P, x) {
  return Boolean(P.hasMoonSun && P._erOff && P._erOff[x + 1] > P._erOff[x]);
}

/**
 * Compile Moon or Sun clues onto puzzle `P` (requires `P.hasRegions` already compiled).
 * Attaches: `moonsun`, `hasMoonSun`, `moonsunAtCell`, `moonsunTypeAt`, `moonsunRooms`, `moonsunImpossible`.
 */
export function compileMoonSun(compiled, raw) {
  const { rows, cols, N, edgeA, edgeB, isVoid, clueAt, midloopAtCell, geradeAtCell, shingokiAtCell, balanceAtCell } = compiled;
  const rawList = Array.isArray(raw.moonsun) ? raw.moonsun : [];

  if (!rawList.length) {
    compiled.moonsun = [];
    compiled.hasMoonSun = false;
    compiled.moonsunAtCell = null;
    compiled.moonsunTypeAt = null;
    compiled.moonsunRooms = [];
    compiled.moonsunImpossible = false;
    return;
  }

  if (!compiled.hasRegions || compiled.regionsInvalid) {
    compiled.moonsun = rawList.map((m) => ({ r: m.r, c: m.c, t: m.t, cell: m.r * cols + m.c, regId: -1 }));
    compiled.hasMoonSun = true;
    compiled.moonsunAtCell = new Int16Array(N).fill(-1);
    compiled.moonsunTypeAt = new Uint8Array(N);
    compiled.moonsunRooms = [];
    compiled.moonsunImpossible = true;
    return;
  }

  const { numRegions, regionOf, regionList } = compiled;
  const moonsunAtCell = new Int16Array(N).fill(-1);
  const moonsunTypeAt = new Uint8Array(N);
  const moonsun = [];
  const roomMoons = Array.from({ length: numRegions }, () => []);
  const roomSuns = Array.from({ length: numRegions }, () => []);
  let impossible = numRegions < 2 || (numRegions & 1) === 1;

  for (let k = 0; k < rawList.length; k++) {
    const { r, c, t } = rawList[k];
    if (t !== 'M' && t !== 'S') throw new Error(`bad moonsun type "${t}" at ${r},${c}`);
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= rows || c < 0 || c >= cols) {
      throw new Error(`moonsun clue out of bounds at ${r},${c}`);
    }
    const cell = r * cols + c;
    if (isVoid[cell]) throw new Error(`moonsun clue on void cell at ${r},${c}`);
    if (clueAt[cell] >= 0) throw new Error(`moonsun clue collides with circle clue at ${r},${c}`);
    if (midloopAtCell && midloopAtCell[cell] >= 0) throw new Error(`moonsun clue collides with midloop dot at ${r},${c}`);
    if (geradeAtCell && geradeAtCell[cell] >= 0) throw new Error(`moonsun clue collides with geradeweg clue at ${r},${c}`);
    if (shingokiAtCell && shingokiAtCell[cell] >= 0) throw new Error(`moonsun clue collides with shingoki clue at ${r},${c}`);
    if (balanceAtCell && balanceAtCell[cell] >= 0) throw new Error(`moonsun clue collides with balance clue at ${r},${c}`);
    if (moonsunAtCell[cell] >= 0) throw new Error(`duplicate moonsun clue at ${r},${c}`);
    const regId = regionOf[cell];
    if (regId < 0) { impossible = true; continue; }
    moonsunAtCell[cell] = moonsun.length;
    moonsunTypeAt[cell] = t === 'M' ? MS_MOON : MS_SUN;
    if (t === 'M') roomMoons[regId].push(cell);
    else roomSuns[regId].push(cell);
    moonsun.push({ r, c, t, cell, regId });
  }

  const rooms = new Array(numRegions);
  let fixedMoonCount = 0, fixedSunCount = 0;
  for (let rid = 0; rid < numRegions; rid++) {
    const reg = regionList[rid];
    const moons = Int16Array.from(roomMoons[rid]);
    const suns = Int16Array.from(roomSuns[rid]);
    if (moons.length === 0 && suns.length === 0) impossible = true;
    if (reg.borderEdges.length < 2) impossible = true;
    const fixedMode = (moons.length > 0 && suns.length === 0) ? MS_MOON
      : (suns.length > 0 && moons.length === 0) ? MS_SUN
      : MS_NONE;
    if (fixedMode === MS_MOON) fixedMoonCount++;
    else if (fixedMode === MS_SUN) fixedSunCount++;

    // Group borderEdges by adjacent neighbor room ID
    const byNbr = new Map();
    for (let i = 0; i < reg.borderEdges.length; i++) {
      const x = reg.borderEdges[i];
      const ra = regionOf[edgeA[x]], rb = regionOf[edgeB[x]];
      const other = ra === rid ? rb : ra;
      let arr = byNbr.get(other);
      if (!arr) { arr = []; byNbr.set(other, arr); }
      arr.push(x);
    }
    const neighbors = [];
    for (const [other, arr] of byNbr) {
      neighbors.push({ rid: other, edges: Int32Array.from(arr) });
    }
    neighbors.sort((a, b) => a.rid - b.rid);
    if (numRegions > 2 && neighbors.length < 2) impossible = true;

    rooms[rid] = {
      id: rid,
      cells: reg.cells,
      borderEdges: reg.borderEdges,
      innerEdges: reg.innerEdges,
      moons,
      suns,
      fixedMode,
      neighbors,
      topLeftCell: reg.topLeftCell,
      topLeftR: reg.topLeftR,
      topLeftC: reg.topLeftC,
    };
  }
  const half = numRegions >> 1;
  if (fixedMoonCount > half || fixedSunCount > half) impossible = true;

  compiled.moonsun = moonsun;
  compiled.hasMoonSun = moonsun.length > 0;
  compiled.moonsunAtCell = moonsunAtCell;
  compiled.moonsunTypeAt = moonsunTypeAt;
  compiled.moonsunRooms = rooms;
  compiled.moonsunImpossible = impossible;
}

export function serializeMoonSun(p, parts) {
  for (const ms of p.moonsun || []) parts.push(`${ms.r}:${ms.c}:M${ms.t}`);
}

export function parseMoonSunToken(r, c, tag, acc) {
  if (tag !== 'MM' && tag !== 'MS') return false;
  acc.moonsun.push({ r, c, t: tag[1] });
  return true;
}

export function symmetryMoonSun(p, swap, flipR, flipC) {
  const list = p.moonsun || [];
  if (!list.length) return '';
  const R = swap ? p.cols : p.rows;
  const C = swap ? p.rows : p.cols;
  return '|MS:' + list.map((ms) => {
    let r = ms.r, c = ms.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    return [r * C + c, `${r}:${c}:${ms.t}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

export function rotateMoonSunCW(P) {
  const R = P.rows;
  return (P.moonsun || []).map((ms) => ({ r: ms.c, c: R - 1 - ms.r, t: ms.t }));
}

// ------------------------------------------------------------ Room mode & graph analysis

/**
 * Infer each room's directly forced mode (`0` = unknown, `1` = MOON, `2` = SUN) from `fixedMode`
 * and current `st.cell` / `st.e` symbol states, plus conflict detection.
 * Returns `{ mode: Uint8Array, conflict: boolean, conflictRoom: number }`.
 */
export function inferDirectRoomModes(P, st) {
  const rooms = P.moonsunRooms;
  const R = rooms.length;
  const mode = new Uint8Array(R);
  const { ed } = P;
  const { e, cell } = st;

  const isCellOn = (u) => {
    if (cell && cell[u] === LOOP) return true;
    const u4 = u * 4;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_ON) return true;
    }
    return false;
  };
  const isCellDead = (u) => {
    if (cell && cell[u] === OFF) return true;
    const u4 = u * 4;
    let avail = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] !== E_OFF) avail++;
    }
    return avail < 2;
  };

  for (let rid = 0; rid < R; rid++) {
    const rm = rooms[rid];
    let m = rm.fixedMode;
    for (let i = 0; i < rm.moons.length; i++) {
      const u = rm.moons[i];
      if (isCellOn(u)) {
        if (m === MS_SUN) return { mode, conflict: true, conflictRoom: rid };
        m = MS_MOON;
      }
      if (isCellDead(u)) {
        if (m === MS_MOON) return { mode, conflict: true, conflictRoom: rid };
        m = MS_SUN;
      }
    }
    for (let i = 0; i < rm.suns.length; i++) {
      const u = rm.suns[i];
      if (isCellOn(u)) {
        if (m === MS_MOON) return { mode, conflict: true, conflictRoom: rid };
        m = MS_SUN;
      }
      if (isCellDead(u)) {
        if (m === MS_SUN) return { mode, conflict: true, conflictRoom: rid };
        m = MS_MOON;
      }
    }
    if (m === MS_MOON && rm.moons.length === 0) return { mode, conflict: true, conflictRoom: rid };
    if (m === MS_SUN && rm.suns.length === 0) return { mode, conflict: true, conflictRoom: rid };
    mode[rid] = m;
  }
  return { mode, conflict: false, conflictRoom: -1 };
}

// Reusable scratch buffers for intra-room BFS (never nested)
let msStamp = new Int32Array(0);
let msQueue = new Int16Array(0);
let msStampSeq = 0;
function ensureMsScratch(N) {
  if (msStamp.length >= N) return;
  msStamp = new Int32Array(N);
  msQueue = new Int16Array(N);
}

/**
 * Exact propagator for Moon or Sun (called from `js/logic.js` `propagate()`).
 * Enforces:
 *   1. Direct room-mode inference (fixed single-type rooms, visited/dead symbols)
 *   2. Alternating room-mode propagation & bipartite 2-coloring across E_ON border crossings
 *   3. Exact 2 border crossings per room, no 2-room cycle (when R > 2), no premature room sub-cycle
 *   4. Neighbor-room degree forcing & mode-filtered neighbor forcing
 *   5. Global Moon/Sun room count balance (R/2 each)
 *   6. Intra-room completed-strand closure & border-reachability pruning
 */
export function propagateMoonSun(P, st, setEdge, setCell) {
  if (!P.hasMoonSun) return true;
  if (P.moonsunImpossible) return false;
  const rooms = P.moonsunRooms;
  const R = rooms.length;
  const half = R >> 1;
  const { N, ed, nb, edgeA, edgeB, regionOf } = P;
  const { e, cell } = st;

  const { mode, conflict } = inferDirectRoomModes(P, st);
  if (conflict) return false;

  // Build E_ON room adjacency & check duplicate neighbor crossings / border counts
  const onAdj = Array.from({ length: R }, () => []);
  for (let rid = 0; rid < R; rid++) {
    const rm = rooms[rid];
    let onB = 0, unkB = 0;
    for (let i = 0; i < rm.borderEdges.length; i++) {
      const v = e[rm.borderEdges[i]];
      if (v === E_ON) onB++;
      else if (v === E_UNKNOWN) unkB++;
    }
    if (onB > 2 || onB + unkB < 2) return false;
    if (onB === 2 && unkB > 0) {
      for (let i = 0; i < rm.borderEdges.length; i++) {
        const x = rm.borderEdges[i];
        if (e[x] === E_UNKNOWN && !setEdge(x, E_OFF)) return false;
      }
    } else if (onB + unkB === 2 && unkB > 0) {
      for (let i = 0; i < rm.borderEdges.length; i++) {
        const x = rm.borderEdges[i];
        if (e[x] === E_UNKNOWN && !setEdge(x, E_ON)) return false;
      }
    }

    // Per-neighbor crossings (each unordered pair processed once: other > rid)
    for (let ni = 0; ni < rm.neighbors.length; ni++) {
      const nbInfo = rm.neighbors[ni];
      const other = nbInfo.rid;
      if (other <= rid) continue;
      let pairOn = 0;
      const es = nbInfo.edges;
      for (let j = 0; j < es.length; j++) if (e[es[j]] === E_ON) pairOn++;
      if (R > 2 && pairOn >= 2) return false;
      if (R > 2 && pairOn === 1) {
        for (let j = 0; j < es.length; j++) {
          if (e[es[j]] === E_UNKNOWN && !setEdge(es[j], E_OFF)) return false;
        }
      }
      for (let c = 0; c < pairOn; c++) {
        onAdj[rid].push(other);
        onAdj[other].push(rid);
      }
    }
  }

  // BFS 2-coloring + chain/cycle check over E_ON room graph
  const compId = new Int16Array(R).fill(-1);
  const compPar = new Uint8Array(R); // 0 or 1 within component
  const compSize = new Int16Array(R);
  const rq = new Int16Array(R);
  let nextComp = 0;
  for (let start = 0; start < R; start++) {
    if (compId[start] >= 0) continue;
    const cid = nextComp++;
    let qh = 0, qt = 0;
    compId[start] = cid;
    compPar[start] = 0;
    rq[qt++] = start;
    let knownBaseMode = 0; // mode of par=0 rooms in this component
    let edgeHits = 0;
    while (qh < qt) {
      const u = rq[qh++];
      if (mode[u]) {
        const base = compPar[u] === 0 ? mode[u] : (3 - mode[u]);
        if (knownBaseMode && knownBaseMode !== base) return false;
        knownBaseMode = base;
      }
      const adj = onAdj[u];
      edgeHits += adj.length;
      for (let i = 0; i < adj.length; i++) {
        const v = adj[i];
        const wantPar = compPar[u] ^ 1;
        if (compId[v] < 0) {
          compId[v] = cid;
          compPar[v] = wantPar;
          rq[qt++] = v;
        } else if (compPar[v] !== wantPar) {
          return false; // odd room cycle!
        }
      }
    }
    const numEdgesInComp = edgeHits >> 1;
    compSize[cid] = qt;
    // A closed room cycle must visit ALL R rooms
    if (numEdgesInComp >= qt && qt < R) return false;
    if (knownBaseMode) {
      for (let i = 0; i < qt; i++) {
        const u = rq[i];
        const want = compPar[u] === 0 ? knownBaseMode : (3 - knownBaseMode);
        if (mode[u] && mode[u] !== want) return false;
        mode[u] = want;
      }
    }
  }

  // Cross out unknown border edges that would violate parity (same-parity in same E_ON component)
  // or close a premature room sub-cycle (endpoints of a partial room path of size < R)
  for (let rid = 0; rid < R; rid++) {
    const rm = rooms[rid];
    for (let ni = 0; ni < rm.neighbors.length; ni++) {
      const nbInfo = rm.neighbors[ni];
      const other = nbInfo.rid;
      if (other <= rid) continue;
      const sameComp = compId[rid] === compId[other];
      const sameMode = mode[rid] !== 0 && mode[rid] === mode[other];
      const badParity = sameComp && compPar[rid] === compPar[other];
      const badSubCycle = sameComp && compSize[compId[rid]] < R && onAdj[rid].length === 1 && onAdj[other].length === 1;
      if (sameMode || badParity || badSubCycle) {
        const es = nbInfo.edges;
        for (let j = 0; j < es.length; j++) {
          const x = es[j];
          if (e[x] === E_ON) {
            if (sameMode || badParity) return false;
          } else if (e[x] === E_UNKNOWN) {
            if (!setEdge(x, E_OFF)) return false;
          }
        }
      }
    }
  }

  // Global Moon/Sun room count balance (each must equal R/2)
  let nMoon = 0, nSun = 0;
  for (let rid = 0; rid < R; rid++) {
    if (mode[rid] === MS_MOON) nMoon++;
    else if (mode[rid] === MS_SUN) nSun++;
  }
  if (nMoon > half || nSun > half) return false;
  if (nMoon === half || nSun === half) {
    const fill = nMoon === half ? MS_SUN : MS_MOON;
    for (let rid = 0; rid < R; rid++) {
      if (mode[rid] === MS_NONE) mode[rid] = fill;
    }
  }

  // Neighbor-room capacity & mode-filtered neighbor forcing
  for (let rid = 0; rid < R; rid++) {
    const rm = rooms[rid];
    let onNbrs = 0;
    const unkNbrs = [];
    let nonMoonCap = 0, nonSunCap = 0;
    for (let ni = 0; ni < rm.neighbors.length; ni++) {
      const nbInfo = rm.neighbors[ni];
      const other = nbInfo.rid;
      const es = nbInfo.edges;
      let pOn = 0, pUnk = 0;
      for (let j = 0; j < es.length; j++) {
        if (e[es[j]] === E_ON) pOn++;
        else if (e[es[j]] === E_UNKNOWN) pUnk++;
      }
      const cap = R > 2 ? Math.min(1, pOn + pUnk) : (pOn + pUnk);
      if (mode[other] !== MS_MOON) nonMoonCap += cap;
      if (mode[other] !== MS_SUN) nonSunCap += cap;
      if (pOn > 0) onNbrs += (R > 2 ? 1 : pOn);
      else if (pUnk > 0) unkNbrs.push({ other, es, pUnk });
    }

    if (mode[rid] === MS_NONE) {
      const canMoon = nonMoonCap >= 2;
      const canSun = nonSunCap >= 2;
      if (!canMoon && !canSun) return false;
      if (!canMoon) mode[rid] = MS_SUN;
      else if (!canSun) mode[rid] = MS_MOON;
    } else if (mode[rid] === MS_MOON && nonMoonCap < 2) {
      return false;
    } else if (mode[rid] === MS_SUN && nonSunCap < 2) {
      return false;
    }

    if (R > 2) {
      const validUnk = mode[rid]
        ? unkNbrs.filter((u) => mode[u.other] !== mode[rid])
        : unkNbrs;
      if (onNbrs + validUnk.length < 2) return false;
      if (onNbrs + validUnk.length === 2) {
        for (let i = 0; i < validUnk.length; i++) {
          const u = validUnk[i];
          if (u.pUnk === 1) {
            for (let j = 0; j < u.es.length; j++) {
              if (e[u.es[j]] === E_UNKNOWN && !setEdge(u.es[j], E_ON)) return false;
            }
          }
          if (mode[rid] && mode[u.other] === MS_NONE) mode[u.other] = 3 - mode[rid];
          else if (mode[u.other] && mode[rid] === MS_NONE) mode[rid] = 3 - mode[u.other];
        }
      }
    }
  }

  // Push forced room modes back to cells & same-mode borders
  for (let rid = 0; rid < R; rid++) {
    const rm = rooms[rid];
    const m = mode[rid];
    if (m === MS_MOON) {
      if (rm.moons.length === 0) return false;
      for (let i = 0; i < rm.moons.length; i++) if (!setCell(rm.moons[i], LOOP)) return false;
      for (let i = 0; i < rm.suns.length; i++) if (!setCell(rm.suns[i], OFF)) return false;
    } else if (m === MS_SUN) {
      if (rm.suns.length === 0) return false;
      for (let i = 0; i < rm.suns.length; i++) if (!setCell(rm.suns[i], LOOP)) return false;
      for (let i = 0; i < rm.moons.length; i++) if (!setCell(rm.moons[i], OFF)) return false;
    }
  }
  for (let rid = 0; rid < R; rid++) {
    const rm = rooms[rid];
    if (!mode[rid]) continue;
    for (let ni = 0; ni < rm.neighbors.length; ni++) {
      const nbInfo = rm.neighbors[ni];
      if (nbInfo.rid <= rid || mode[nbInfo.rid] !== mode[rid]) continue;
      const es = nbInfo.edges;
      for (let j = 0; j < es.length; j++) {
        const x = es[j];
        if (e[x] === E_ON) return false;
        if (e[x] === E_UNKNOWN && !setEdge(x, E_OFF)) return false;
      }
    }
  }

  // Intra-room single-strand closure & border-reachability check
  ensureMsScratch(N);
  for (let rid = 0; rid < R; rid++) {
    const rm = rooms[rid];
    // 1. Check for internal cycle or completed border-to-border strand inside `rid`
    if (++msStampSeq >= 0x7ffffff0) { msStamp.fill(0); msStampSeq = 1; }
    const seq1 = msStampSeq;
    let completedStrandSeq = 0;
    for (let i = 0; i < rm.cells.length; i++) {
      const start = rm.cells[i];
      if (msStamp[start] === seq1) continue;
      // Check if `start` has any E_ON edge (internal or border)
      let hasOn = false;
      const s4 = start * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[s4 + d];
        if (x >= 0 && e[x] === E_ON) { hasOn = true; break; }
      }
      if (!hasOn) continue;

      let qh = 0, qt = 0;
      msStamp[start] = seq1;
      msQueue[qt++] = start;
      let bEnds = 0, intEdges = 0;
      while (qh < qt) {
        const u = msQueue[qh++];
        const u4 = u * 4;
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x < 0 || e[x] !== E_ON) continue;
          const w = nb[u4 + d];
          if (regionOf[w] !== rid) {
            bEnds++;
          } else {
            intEdges++;
            if (msStamp[w] !== seq1) {
              msStamp[w] = seq1;
              msQueue[qt++] = w;
            }
          }
        }
      }
      intEdges >>= 1;
      if (intEdges >= qt) return false; // internal cycle inside one room!
      if (bEnds > 2) return false;
      if (bEnds === 2) {
        // Completed single strand through room `rid`! Mark its vertices with a dedicated stamp.
        if (++msStampSeq >= 0x7ffffff0) { msStamp.fill(0); msStampSeq = 1; }
        completedStrandSeq = msStampSeq;
        for (let q = 0; q < qt; q++) msStamp[msQueue[q]] = completedStrandSeq;
        // Every cell in `rid` outside this completed strand MUST be OFF!
        for (let j = 0; j < rm.cells.length; j++) {
          const u = rm.cells[j];
          if (msStamp[u] !== completedStrandSeq) {
            if (!setCell(u, OFF)) return false;
          }
        }
        break;
      }
    }

    // 2. Border reachability: any cell in `rid` unreachable from any active border-entry cell MUST be OFF
    if (!completedStrandSeq) {
      if (++msStampSeq >= 0x7ffffff0) { msStamp.fill(0); msStampSeq = 1; }
      const seq2 = msStampSeq;
      let qh = 0, qt = 0;
      for (let i = 0; i < rm.borderEdges.length; i++) {
        const x = rm.borderEdges[i];
        if (e[x] === E_OFF) continue;
        const a = edgeA[x], b = edgeB[x];
        const u = regionOf[a] === rid ? a : b;
        if (cell[u] === OFF || msStamp[u] === seq2) continue;
        msStamp[u] = seq2;
        msQueue[qt++] = u;
      }
      while (qh < qt) {
        const u = msQueue[qh++];
        const u4 = u * 4;
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x < 0 || e[x] === E_OFF) continue;
          const w = nb[u4 + d];
          if (w >= 0 && regionOf[w] === rid && cell[w] !== OFF && msStamp[w] !== seq2) {
            msStamp[w] = seq2;
            msQueue[qt++] = w;
          }
        }
      }
      for (let i = 0; i < rm.cells.length; i++) {
        const u = rm.cells[i];
        if (msStamp[u] !== seq2 && cell[u] !== OFF) {
          if (!setCell(u, OFF)) return false;
        }
      }
    }
  }

  return true;
}

// ------------------------------------------------------------ Direct loop satisfaction checks

/** Return first unsatisfied room index (0..R-1) for completed single loop `e`, or -1 if all satisfied. */
export function firstUnsatisfiedMoonSun(P, e) {
  if (!P.hasMoonSun) return -1;
  if (P.moonsunImpossible) return 0;
  const { ed, edgeA, edgeB, regionOf, moonsunRooms: rooms } = P;
  const R = rooms.length;
  const roomType = new Uint8Array(R);

  const deg2 = (u) => {
    const u4 = u * 4;
    let cnt = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_ON) cnt++;
    }
    return cnt === 2;
  };

  for (let rid = 0; rid < R; rid++) {
    const rm = rooms[rid];
    let onB = 0;
    for (let i = 0; i < rm.borderEdges.length; i++) {
      if (e[rm.borderEdges[i]] === E_ON) onB++;
    }
    if (onB !== 2) return rid;

    let mVis = 0, sVis = 0;
    for (let i = 0; i < rm.moons.length; i++) if (deg2(rm.moons[i])) mVis++;
    for (let i = 0; i < rm.suns.length; i++) if (deg2(rm.suns[i])) sVis++;

    const isMoon = rm.moons.length > 0 && mVis === rm.moons.length && sVis === 0;
    const isSun = rm.suns.length > 0 && sVis === rm.suns.length && mVis === 0;
    if (isMoon) roomType[rid] = MS_MOON;
    else if (isSun) roomType[rid] = MS_SUN;
    else return rid;
  }

  // Verify strict Moon <-> Sun alternation across every E_ON border edge
  for (let rid = 0; rid < R; rid++) {
    const rm = rooms[rid];
    for (let i = 0; i < rm.borderEdges.length; i++) {
      const x = rm.borderEdges[i];
      if (e[x] !== E_ON) continue;
      const ra = regionOf[edgeA[x]], rb = regionOf[edgeB[x]];
      if (roomType[ra] === roomType[rb]) return rid;
    }
  }
  return -1;
}

export function isMoonSunSatisfied(P, e) {
  return firstUnsatisfiedMoonSun(P, e) < 0;
}

export function firstUnsatisfiedMoonSunOnClose(P, st, closingEdge) {
  if (!P.hasMoonSun) return -1;
  const prev = st.e[closingEdge];
  st.e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedMoonSun(P, st.e);
  st.e[closingEdge] = prev;
  return bad;
}

export function moonsunContradiction(P, st) {
  if (!P.hasMoonSun) return null;
  if (P.moonsunImpossible) return { kind: 'moonsun', regId: 0 };
  const rooms = P.moonsunRooms;
  const R = rooms.length;
  const { e } = st;
  const { mode, conflict, conflictRoom } = inferDirectRoomModes(P, st);
  if (conflict) return { kind: 'moonsun', regId: conflictRoom, why: 'conflict' };

  for (let rid = 0; rid < R; rid++) {
    const rm = rooms[rid];
    let onB = 0, unkB = 0;
    for (let i = 0; i < rm.borderEdges.length; i++) {
      const v = e[rm.borderEdges[i]];
      if (v === E_ON) onB++;
      else if (v === E_UNKNOWN) unkB++;
    }
    if (onB > 2 || onB + unkB < 2) {
      return { kind: 'moonsun', regId: rid, why: onB > 2 ? 'overBorder' : 'underBorder' };
    }
    for (let ni = 0; ni < rm.neighbors.length; ni++) {
      const nbInfo = rm.neighbors[ni];
      if (nbInfo.rid <= rid) continue;
      let pOn = 0;
      for (let j = 0; j < nbInfo.edges.length; j++) if (e[nbInfo.edges[j]] === E_ON) pOn++;
      if (pOn > 0 && mode[rid] && mode[nbInfo.rid] && mode[rid] === mode[nbInfo.rid]) {
        return { kind: 'moonsun', regId: rid, otherReg: nbInfo.rid, why: 'sameType' };
      }
      if (R > 2 && pOn >= 2) {
        return { kind: 'moonsun', regId: rid, otherReg: nbInfo.rid, why: 'twoCross' };
      }
    }
  }
  return null;
}

// ------------------------------------------------------------ Live error states & Auto-X (stubbed for Phase 1, refined in Phase 3)

export function moonsunStates(P, marks) {
  if (!P.hasMoonSun) return [];
  const e = marks.edges;
  const { N, ed, nb, regionOf, moonsunRooms: rooms } = P;
  const R = rooms.length;
  const deg = (u) => {
    const u4 = u * 4;
    let c = 0;
    for (let d = 0; d < 4; d++) if (ed[u4 + d] >= 0 && e[ed[u4 + d]] === 1) c++;
    return c;
  };
  const avail = (u) => {
    const u4 = u * 4;
    let c = 0;
    for (let d = 0; d < 4; d++) if (ed[u4 + d] >= 0 && e[ed[u4 + d]] !== 2) c++;
    return c;
  };

  ensureMsScratch(N);
  const roomVisitedType = new Uint8Array(R);
  const out = new Array(R).fill('');

  for (let rid = 0; rid < R; rid++) {
    const rm = rooms[rid];
    let onB = 0, availB = 0;
    for (let i = 0; i < rm.borderEdges.length; i++) {
      const v = e[rm.borderEdges[i]];
      if (v === 1) onB++;
      if (v !== 2) availB++;
    }
    let mOn = 0, sOn = 0, mDeg2 = 0, sDeg2 = 0;
    let mDead = false, sDead = false;
    for (let i = 0; i < rm.moons.length; i++) {
      const u = rm.moons[i];
      const d = deg(u);
      if (d > 0) mOn++;
      if (d === 2) mDeg2++;
      if (avail(u) < 2) mDead = true;
    }
    for (let i = 0; i < rm.suns.length; i++) {
      const u = rm.suns[i];
      const d = deg(u);
      if (d > 0) sOn++;
      if (d === 2) sDeg2++;
      if (avail(u) < 2) sDead = true;
    }

    const manualMode = (marks.msMode && rid < marks.msMode.length && !(marks.autoMS && marks.autoMS[rid]))
      ? marks.msMode[rid]
      : MS_NONE;
    const canMoon = rm.moons.length > 0 && sOn === 0 && !mDead && manualMode !== MS_SUN;
    const canSun = rm.suns.length > 0 && mOn === 0 && !sDead && manualMode !== MS_MOON;
    if (!canMoon && !canSun) { out[rid] = 'bad'; continue; }
    if (onB > 2 || availB < 2) { out[rid] = 'bad'; continue; }

    if (mOn > 0 || rm.fixedMode === MS_MOON || manualMode === MS_MOON) roomVisitedType[rid] = MS_MOON;
    else if (sOn > 0 || rm.fixedMode === MS_SUN || manualMode === MS_SUN) roomVisitedType[rid] = MS_SUN;

    // Check internal cycle & completed 2-border strand inside room
    if (++msStampSeq >= 0x7ffffff0) { msStamp.fill(0); msStampSeq = 1; }
    const seq = msStampSeq;
    let strandDone = false;
    let strandBad = false;
    for (let i = 0; i < rm.cells.length; i++) {
      const start = rm.cells[i];
      if (msStamp[start] === seq || deg(start) === 0) continue;
      let qh = 0, qt = 0;
      msStamp[start] = seq;
      msQueue[qt++] = start;
      let bEnds = 0, intEdges = 0;
      while (qh < qt) {
        const u = msQueue[qh++];
        const u4 = u * 4;
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x < 0 || e[x] !== 1) continue;
          const w = nb[u4 + d];
          if (regionOf[w] !== rid) bEnds++;
          else {
            intEdges++;
            if (msStamp[w] !== seq) { msStamp[w] = seq; msQueue[qt++] = w; }
          }
        }
      }
      intEdges >>= 1;
      if (intEdges >= qt || bEnds > 2) { strandBad = true; break; }
      if (bEnds === 2) {
        if (++msStampSeq >= 0x7ffffff0) { msStamp.fill(0); msStampSeq = 1; }
        const sSeq = msStampSeq;
        for (let q = 0; q < qt; q++) msStamp[msQueue[q]] = sSeq;
        let mIn = 0, sIn = 0;
        for (let j = 0; j < rm.moons.length; j++) if (msStamp[rm.moons[j]] === sSeq) mIn++;
        for (let j = 0; j < rm.suns.length; j++) if (msStamp[rm.suns[j]] === sSeq) sIn++;
        const okM = canMoon && mIn === rm.moons.length && sIn === 0;
        const okS = canSun && sIn === rm.suns.length && mIn === 0;
        if (!okM && !okS) { strandBad = true; break; }
        strandDone = true;
      }
    }
    if (strandBad) { out[rid] = 'bad'; continue; }
    if (onB === 2 && strandDone) {
      const moonDone = rm.moons.length > 0 && mDeg2 === rm.moons.length && sOn === 0;
      const sunDone = rm.suns.length > 0 && sDeg2 === rm.suns.length && mOn === 0;
      if (moonDone || sunDone) out[rid] = 'done';
    }
  }

  for (let rid = 0; rid < R; rid++) {
    const rm = rooms[rid];
    for (let ni = 0; ni < rm.neighbors.length; ni++) {
      const nbInfo = rm.neighbors[ni];
      if (nbInfo.rid <= rid) continue;
      let pOn = 0;
      for (let j = 0; j < nbInfo.edges.length; j++) if (e[nbInfo.edges[j]] === 1) pOn++;
      if (pOn > 0) {
        if (R > 2 && pOn >= 2) { out[rid] = 'bad'; out[nbInfo.rid] = 'bad'; }
        if (roomVisitedType[rid] && roomVisitedType[nbInfo.rid] && roomVisitedType[rid] === roomVisitedType[nbInfo.rid]) {
          out[rid] = 'bad';
          out[nbInfo.rid] = 'bad';
        }
      }
    }
  }
  return out;
}

/**
 * Resolve Moon/Sun room modes from fixed single-type rooms, manual `msMode` marks,
 * drawn segments hitting a symbol, and drawn border crossings between adjacent rooms (BFS).
 * Ignores `autoMS` entries as seeds so erasing a drawn segment cleanly unwinds cascades.
 */
function resolveRoomModesFromMarks(P, edges, msMode = null, autoMS = null) {
  const { ed, moonsunRooms: rooms } = P;
  const R = rooms.length;
  const mode = new Uint8Array(R);
  const conflict = new Uint8Array(R);
  const hasOnEdge = (u) => {
    const u4 = u * 4;
    for (let d = 0; d < 4; d++) if (ed[u4 + d] >= 0 && edges[ed[u4 + d]] === 1) return true;
    return false;
  };
  const q = [];
  const seed = (rid, m) => {
    if (m !== MS_MOON && m !== MS_SUN) return;
    if (mode[rid] === 0) {
      mode[rid] = m;
      q.push(rid);
    } else if (mode[rid] !== m) {
      conflict[rid] = 1;
    }
  };
  for (let rid = 0; rid < R; rid++) {
    const rm = rooms[rid];
    if (rm.fixedMode) seed(rid, rm.fixedMode);
    if (msMode && rid < msMode.length && msMode[rid] && !(autoMS && autoMS[rid])) {
      seed(rid, msMode[rid]);
    }
    if (rm.moons.length > 0 && rm.suns.length > 0) {
      let mHit = false, sHit = false;
      for (let i = 0; i < rm.moons.length; i++) if (hasOnEdge(rm.moons[i])) { mHit = true; break; }
      for (let i = 0; i < rm.suns.length; i++) if (hasOnEdge(rm.suns[i])) { sHit = true; break; }
      if (mHit) seed(rid, MS_MOON);
      if (sHit) seed(rid, MS_SUN);
    }
  }
  for (let qh = 0; qh < q.length; qh++) {
    const rid = q[qh];
    if (conflict[rid]) continue;
    const rm = rooms[rid];
    const opp = 3 - mode[rid];
    for (let ni = 0; ni < rm.neighbors.length; ni++) {
      const nbInfo = rm.neighbors[ni];
      let hasOn = false;
      for (let j = 0; j < nbInfo.edges.length; j++) if (edges[nbInfo.edges[j]] === 1) { hasOn = true; break; }
      if (!hasOn) continue;
      seed(nbInfo.rid, opp);
    }
  }
  return { mode, conflict };
}

/**
 * Reconcile auto-inferred Moon/Sun room modes (`cur.msMode` / `cur.autoMS`) from drawn segments
 * and drawn border crossings. Never overwrites manual room marks; cleanly unwinds when erased.
 */
export function reconcileAutoMoonSun(P, cur) {
  if (!P || !P.hasMoonSun || !cur) return;
  const R = P.moonsunRooms.length;
  if (!cur.msMode || cur.msMode.length !== R) cur.msMode = new Uint8Array(R);
  if (!cur.autoMS || cur.autoMS.length !== R) cur.autoMS = new Uint8Array(R);
  const { mode, conflict } = resolveRoomModesFromMarks(P, cur.edges, cur.msMode, cur.autoMS);
  for (let rid = 0; rid < R; rid++) {
    const rm = P.moonsunRooms[rid];
    if (rm.fixedMode !== MS_NONE) {
      if (cur.autoMS[rid]) {
        cur.msMode[rid] = 0;
        cur.autoMS[rid] = 0;
      } else if (cur.msMode[rid] !== 0 && cur.msMode[rid] !== rm.fixedMode) {
        cur.msMode[rid] = 0;
      }
      continue;
    }
    const isManual = cur.msMode[rid] !== 0 && !cur.autoMS[rid];
    if (isManual) continue;
    const inferred = !conflict[rid] ? mode[rid] : 0;
    if (inferred) {
      cur.msMode[rid] = inferred;
      cur.autoMS[rid] = 1;
    } else if (cur.autoMS[rid]) {
      cur.msMode[rid] = 0;
      cur.autoMS[rid] = 0;
    }
  }
}

export function autoXMoonSun(P, w, add, m = null) {
  if (!P.hasMoonSun) return;
  const { ed, moonsunRooms: rooms } = P;
  const R = rooms.length;
  const crossCell = (u) => {
    const u4 = u * 4;
    for (let d = 0; d < 4; d++) if (ed[u4 + d] >= 0) add(ed[u4 + d]);
  };
  const { mode, conflict } = resolveRoomModesFromMarks(P, w, m && m.msMode, m && m.autoMS);

  for (let rid = 0; rid < R; rid++) {
    const rm = rooms[rid];
    let onB = 0;
    for (let i = 0; i < rm.borderEdges.length; i++) if (w[rm.borderEdges[i]] === 1) onB++;
    if (onB === 2) {
      for (let i = 0; i < rm.borderEdges.length; i++) add(rm.borderEdges[i]);
    }
    if (R > 2) {
      for (let ni = 0; ni < rm.neighbors.length; ni++) {
        const nbInfo = rm.neighbors[ni];
        if (nbInfo.rid <= rid) continue;
        let hasOn = false;
        for (let j = 0; j < nbInfo.edges.length; j++) if (w[nbInfo.edges[j]] === 1) { hasOn = true; break; }
        if (hasOn) {
          for (let j = 0; j < nbInfo.edges.length; j++) add(nbInfo.edges[j]);
        }
      }
    }
    // In mixed rooms whose polarity is known (manual tap, drawn symbol hit, or drawn border crossing),
    // auto-cross all edges into the opposite symbol.
    if (rm.moons.length > 0 && rm.suns.length > 0 && !conflict[rid]) {
      if (mode[rid] === MS_MOON) for (let i = 0; i < rm.suns.length; i++) crossCell(rm.suns[i]);
      else if (mode[rid] === MS_SUN) for (let i = 0; i < rm.moons.length; i++) crossCell(rm.moons[i]);
    }
  }
}

// ------------------------------------------------------------ Human-style Moon or Sun rules

/**
 * Free bookkeeping helper for Moon or Sun (called from `runFreeBookkeeping` / `runBookkeeping` ONLY when `P.hasMoonSun`):
 * once all opposite symbols in a mixed room are already OFF (no open edges left on them), mark the room's
 * required symbols as LOOP so `forcedExits`, `noEarlyClose`, and `areaContradiction` work seamlessly from edge-only UI marks.
 */
export function syncMoonSunBookkeeping(P, st) {
  if (!P.hasMoonSun || P.moonsunImpossible) return;
  const rooms = P.moonsunRooms;
  const { cell } = st;
  for (let rid = 0; rid < rooms.length; rid++) {
    const rm = rooms[rid];
    if (rm.fixedMode !== MS_NONE) continue;
    let allSunsOff = true;
    for (let i = 0; i < rm.suns.length; i++) if (cell[rm.suns[i]] !== OFF) { allSunsOff = false; break; }
    if (allSunsOff) {
      for (let i = 0; i < rm.moons.length; i++) if (cell[rm.moons[i]] === UNKNOWN) cell[rm.moons[i]] = LOOP;
      continue;
    }
    let allMoonsOff = true;
    for (let i = 0; i < rm.moons.length; i++) if (cell[rm.moons[i]] !== OFF) { allMoonsOff = false; break; }
    if (allMoonsOff) {
      for (let i = 0; i < rm.suns.length; i++) if (cell[rm.suns[i]] === UNKNOWN) cell[rm.suns[i]] = LOOP;
    }
  }
}

/** Build forced sets to lock mixed room `rm` to `targetMode` (MS_MOON or MS_SUN). Requires >= 1 visible edge mark. */
function buildLockRoomSets(P, st, rm, targetMode) {
  const { ed } = P;
  const { cell, e } = st;
  const keep = targetMode === MS_MOON ? rm.moons : rm.suns;
  const drop = targetMode === MS_MOON ? rm.suns : rm.moons;
  const sets = [];
  const seenE = new Set();
  for (let i = 0; i < keep.length; i++) {
    if (cell[keep[i]] === UNKNOWN) sets.push(['c', keep[i], LOOP]);
  }
  for (let i = 0; i < drop.length; i++) {
    const u = drop[i];
    if (cell[u] === UNKNOWN) sets.push(['c', u, OFF]);
    const u4 = u * 4;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_UNKNOWN && !seenE.has(x)) {
        seenE.add(x);
        sets.push(['e', x, E_OFF]);
      }
    }
  }
  return seenE.size > 0 ? sets : [];
}

/**
 * Beginner (weight 2): Directly incompatible orthogonally adjacent symbols cannot connect:
 *   - Inside the same room: a Moon and a Sun touching orthogonally cannot connect (would visit both types).
 *   - Across a room border: two Moons (or two Suns) touching across a border cannot connect (consecutive rooms must alternate).
 */
export function findMoonSunOppositeTouch(P, st) {
  if (!P.hasMoonSun || P.moonsunImpossible) return [];
  const { numEdges, edgeA, edgeB, regionOf, moonsunTypeAt } = P;
  const { e } = st;
  const out = [];
  for (let x = 0; x < numEdges; x++) {
    const a = edgeA[x];
    if (a < 0 || e[x] !== E_UNKNOWN) continue;
    const ta = moonsunTypeAt[a];
    if (!ta) continue;
    const b = edgeB[x];
    const tb = moonsunTypeAt[b];
    if (!tb) continue;
    const sameRoom = regionOf[a] === regionOf[b];
    if (sameRoom && ta !== tb) {
      out.push({ sets: [['e', x, E_OFF]], info: { edge: x, cellA: a, cellB: b, kind: 'sameRoom', regId: regionOf[a] } });
    } else if (!sameRoom && ta === tb) {
      out.push({ sets: [['e', x, E_OFF]], info: { edge: x, cellA: a, cellB: b, kind: 'crossBorder', symType: ta, regA: regionOf[a], regB: regionOf[b] } });
    }
  }
  return out;
}

/**
 * Beginner (weight 3): A border edge leaving a known Moon (or Sun) room cannot step directly onto a Moon (or Sun)
 * in the neighboring room (entering from a Moon room forces the neighbor to be a Sun room, skipping its Moons).
 */
export function findMoonSunCrossSameSymbol(P, st) {
  if (!P.hasMoonSun || P.moonsunImpossible) return [];
  const { mode, conflict } = inferDirectRoomModes(P, st);
  if (conflict) return [];
  const { edgeA, edgeB, regionOf, moonsunTypeAt, moonsunRooms: rooms } = P;
  const { e } = st;
  const out = [];
  for (let rid = 0; rid < rooms.length; rid++) {
    const m = mode[rid];
    if (!m) continue;
    const rm = rooms[rid];
    for (let i = 0; i < rm.borderEdges.length; i++) {
      const x = rm.borderEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      const a = edgeA[x], b = edgeB[x];
      const otherCell = regionOf[a] === rid ? b : a;
      const otherReg = regionOf[otherCell];
      if (mode[otherReg] === m) continue; // already handled by moonsunSameTypeBorder
      if (moonsunTypeAt[otherCell] === m) {
        out.push({ sets: [['e', x, E_OFF]], info: { edge: x, regId: rid, otherReg, cell: otherCell, mode: m } });
      }
    }
  }
  return out;
}

/** Beginner (weight 2): A mixed room with a visited symbol (or dead opposite symbol) locks to that symbol type. */
export function findMoonSunRoomLock(P, st) {
  if (!P.hasMoonSun || P.moonsunImpossible) return [];
  const { ed, moonsunRooms: rooms } = P;
  const { cell, e } = st;
  const out = [];

  const hasOn = (u) => {
    if (cell[u] === LOOP) return true;
    const u4 = u * 4;
    for (let d = 0; d < 4; d++) if (ed[u4 + d] >= 0 && e[ed[u4 + d]] === E_ON) return true;
    return false;
  };
  const isDead = (u) => {
    if (cell[u] === OFF) return true;
    const u4 = u * 4;
    let avail = 0;
    for (let d = 0; d < 4; d++) if (ed[u4 + d] >= 0 && e[ed[u4 + d]] !== E_OFF) avail++;
    return avail < 2;
  };

  for (let rid = 0; rid < rooms.length; rid++) {
    const rm = rooms[rid];
    if (rm.fixedMode !== MS_NONE) continue;
    let targetMode = MS_NONE, triggerCell = -1, reason = '';
    for (let i = 0; i < rm.moons.length; i++) {
      const u = rm.moons[i];
      if (hasOn(u)) { targetMode = MS_MOON; triggerCell = u; reason = 'visited'; break; }
      if (isDead(u)) { targetMode = MS_SUN; triggerCell = u; reason = 'dead'; break; }
    }
    if (!targetMode) {
      for (let i = 0; i < rm.suns.length; i++) {
        const u = rm.suns[i];
        if (hasOn(u)) { targetMode = MS_SUN; triggerCell = u; reason = 'visited'; break; }
        if (isDead(u)) { targetMode = MS_MOON; triggerCell = u; reason = 'dead'; break; }
      }
    }
    if (!targetMode) continue;
    const sets = buildLockRoomSets(P, st, rm, targetMode);
    if (sets.length) {
      out.push({ sets, info: { regId: rid, mode: targetMode, triggerCell, reason } });
    }
  }
  return out;
}

/** Beginner (weight 3): Two adjacent rooms of the same known type cannot share a border crossing. */
export function findMoonSunSameTypeBorder(P, st) {
  if (!P.hasMoonSun || P.moonsunImpossible) return [];
  const { mode, conflict } = inferDirectRoomModes(P, st);
  if (conflict) return [];
  const rooms = P.moonsunRooms;
  const { e } = st;
  const out = [];
  for (let rid = 0; rid < rooms.length; rid++) {
    if (!mode[rid]) continue;
    const rm = rooms[rid];
    for (let ni = 0; ni < rm.neighbors.length; ni++) {
      const nbInfo = rm.neighbors[ni];
      if (nbInfo.rid <= rid || mode[nbInfo.rid] !== mode[rid]) continue;
      const sets = [];
      for (let j = 0; j < nbInfo.edges.length; j++) {
        const x = nbInfo.edges[j];
        if (e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
      }
      if (sets.length) {
        out.push({ sets, info: { regA: rid, regB: nbInfo.rid, mode: mode[rid] } });
      }
    }
  }
  return out;
}

/** Beginner (weight 3): Each room must have exactly 2 border crossings (saturate or fill remaining). */
export function findMoonSunBorderCount(P, st) {
  if (!P.hasMoonSun || P.moonsunImpossible) return [];
  const rooms = P.moonsunRooms;
  const { e } = st;
  const out = [];
  for (let rid = 0; rid < rooms.length; rid++) {
    const rm = rooms[rid];
    let onB = 0, unkB = 0;
    for (let i = 0; i < rm.borderEdges.length; i++) {
      const v = e[rm.borderEdges[i]];
      if (v === E_ON) onB++;
      else if (v === E_UNKNOWN) unkB++;
    }
    if (unkB === 0) continue;
    if (onB === 2) {
      const sets = [];
      for (let i = 0; i < rm.borderEdges.length; i++) {
        if (e[rm.borderEdges[i]] === E_UNKNOWN) sets.push(['e', rm.borderEdges[i], E_OFF]);
      }
      out.push({ sets, info: { regId: rid, dir: 'off' } });
    } else if (onB + unkB === 2) {
      const sets = [];
      for (let i = 0; i < rm.borderEdges.length; i++) {
        if (e[rm.borderEdges[i]] === E_UNKNOWN) sets.push(['e', rm.borderEdges[i], E_ON]);
      }
      out.push({ sets, info: { regId: rid, dir: 'on' } });
    }
  }
  return out;
}

/** Beginner (weight 4): When R > 2 and two rooms already share 1 drawn crossing, block all other borders between them. */
export function findMoonSunTwoCrossBlock(P, st) {
  if (!P.hasMoonSun || P.moonsunImpossible || P.moonsunRooms.length <= 2) return [];
  const rooms = P.moonsunRooms;
  const { e } = st;
  const out = [];
  for (let rid = 0; rid < rooms.length; rid++) {
    const rm = rooms[rid];
    for (let ni = 0; ni < rm.neighbors.length; ni++) {
      const nbInfo = rm.neighbors[ni];
      if (nbInfo.rid <= rid) continue;
      let onEdge = -1;
      const sets = [];
      for (let j = 0; j < nbInfo.edges.length; j++) {
        const x = nbInfo.edges[j];
        if (e[x] === E_ON) onEdge = x;
        else if (e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
      }
      if (onEdge >= 0 && sets.length) {
        out.push({ sets, info: { regA: rid, regB: nbInfo.rid, onEdge } });
      }
    }
  }
  return out;
}

/** Beginner (weight 4): A drawn border crossing from a known-mode room forces the entered mixed room to the opposite mode. */
export function findMoonSunAlternateCross(P, st) {
  if (!P.hasMoonSun || P.moonsunImpossible) return [];
  const { mode, conflict } = inferDirectRoomModes(P, st);
  if (conflict) return [];
  const rooms = P.moonsunRooms;
  const { e } = st;
  const out = [];
  for (let rid = 0; rid < rooms.length; rid++) {
    if (mode[rid] !== MS_NONE) continue;
    const rm = rooms[rid];
    for (let ni = 0; ni < rm.neighbors.length; ni++) {
      const nbInfo = rm.neighbors[ni];
      const otherMode = mode[nbInfo.rid];
      if (!otherMode) continue;
      let crossEdge = -1;
      for (let j = 0; j < nbInfo.edges.length; j++) {
        if (e[nbInfo.edges[j]] === E_ON) { crossEdge = nbInfo.edges[j]; break; }
      }
      if (crossEdge < 0) continue;
      const wantMode = 3 - otherMode;
      const sets = buildLockRoomSets(P, st, rm, wantMode);
      if (sets.length) {
        out.push({ sets, info: { regId: rid, fromReg: nbInfo.rid, fromMode: otherMode, mode: wantMode, crossEdge } });
        break;
      }
    }
  }
  return out;
}

/** Beginner (weight 5): Once a room's 2 border crossings connect into one strand, all other dots in the room are OFF. */
export function findMoonSunRoomStrandDone(P, st) {
  if (!P.hasMoonSun || P.moonsunImpossible) return [];
  const { N, ed, nb, regionOf, moonsunRooms: rooms } = P;
  const { e, cell } = st;
  ensureMsScratch(N);
  const out = [];

  for (let rid = 0; rid < rooms.length; rid++) {
    const rm = rooms[rid];
    if (++msStampSeq >= 0x7ffffff0) { msStamp.fill(0); msStampSeq = 1; }
    const seq = msStampSeq;
    let doneSeq = 0;
    for (let i = 0; i < rm.cells.length; i++) {
      const start = rm.cells[i];
      if (msStamp[start] === seq) continue;
      let hasOn = false;
      const s4 = start * 4;
      for (let d = 0; d < 4; d++) if (ed[s4 + d] >= 0 && e[ed[s4 + d]] === E_ON) { hasOn = true; break; }
      if (!hasOn) continue;
      let qh = 0, qt = 0, bEnds = 0;
      msStamp[start] = seq;
      msQueue[qt++] = start;
      while (qh < qt) {
        const u = msQueue[qh++];
        const u4 = u * 4;
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x < 0 || e[x] !== E_ON) continue;
          const w = nb[u4 + d];
          if (regionOf[w] !== rid) bEnds++;
          else if (msStamp[w] !== seq) { msStamp[w] = seq; msQueue[qt++] = w; }
        }
      }
      if (bEnds === 2) {
        if (++msStampSeq >= 0x7ffffff0) { msStamp.fill(0); msStampSeq = 1; }
        doneSeq = msStampSeq;
        for (let q = 0; q < qt; q++) msStamp[msQueue[q]] = doneSeq;
        break;
      }
    }
    if (!doneSeq) continue;
    const sets = [];
    const seenE = new Set();
    for (let i = 0; i < rm.cells.length; i++) {
      const u = rm.cells[i];
      if (msStamp[u] === doneSeq) continue;
      if (cell[u] === UNKNOWN) sets.push(['c', u, OFF]);
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x >= 0 && e[x] === E_UNKNOWN && !seenE.has(x)) { seenE.add(x); sets.push(['e', x, E_OFF]); }
      }
    }
    if (sets.length) out.push({ sets, info: { regId: rid } });
  }
  return out;
}

/** Medium (weight 9): An undecided room with < 2 reachable non-Moon (or non-Sun) neighbors must be Sun (or Moon). */
export function findMoonSunNeighborMode(P, st) {
  if (!P.hasMoonSun || P.moonsunImpossible) return [];
  const { mode, conflict } = inferDirectRoomModes(P, st);
  if (conflict) return [];
  const rooms = P.moonsunRooms;
  const R = rooms.length;
  const { e } = st;
  const out = [];

  for (let rid = 0; rid < R; rid++) {
    if (mode[rid] !== MS_NONE) continue;
    const rm = rooms[rid];
    let nonMoonCap = 0, nonSunCap = 0;
    const blockingMoon = [], blockingSun = [];
    for (let ni = 0; ni < rm.neighbors.length; ni++) {
      const nbInfo = rm.neighbors[ni];
      const other = nbInfo.rid;
      let pOn = 0, pUnk = 0;
      for (let j = 0; j < nbInfo.edges.length; j++) {
        if (e[nbInfo.edges[j]] === E_ON) pOn++;
        else if (e[nbInfo.edges[j]] === E_UNKNOWN) pUnk++;
      }
      if (pOn + pUnk === 0) continue;
      const cap = R > 2 ? Math.min(1, pOn + pUnk) : (pOn + pUnk);
      if (mode[other] !== MS_MOON) nonMoonCap += cap;
      else blockingMoon.push(other);
      if (mode[other] !== MS_SUN) nonSunCap += cap;
      else blockingSun.push(other);
    }
    let wantMode = MS_NONE, blockedMode = MS_NONE, remCap = 0, blockers = null;
    if (nonMoonCap < 2 && nonSunCap >= 2) {
      wantMode = MS_SUN; blockedMode = MS_MOON; remCap = nonMoonCap; blockers = blockingMoon;
    } else if (nonSunCap < 2 && nonMoonCap >= 2) {
      wantMode = MS_MOON; blockedMode = MS_SUN; remCap = nonSunCap; blockers = blockingSun;
    }
    if (!wantMode) continue;
    const sets = buildLockRoomSets(P, st, rm, wantMode);
    if (sets.length) {
      out.push({ sets, info: { regId: rid, mode: wantMode, blockedMode, remCap, blockers } });
    }
  }
  return out;
}

/**
 * Medium (weight 10): A required LOOP dot `u` inside a room cannot drop an internal exit `x` if doing so
 * would force `u` to use more border crossings than the room has left (`2 - onB`), or (when R > 2)
 * force `u` to cross twice into the same neighbor room.
 */
export function findMoonSunBorderFloor(P, st) {
  if (!P.hasMoonSun || P.moonsunImpossible) return [];
  const { ed, nb, regionOf, moonsunRooms: rooms } = P;
  const { e, cell } = st;
  const R = rooms.length;
  const out = [];

  for (let rid = 0; rid < R; rid++) {
    const rm = rooms[rid];
    let onB = 0;
    for (let i = 0; i < rm.borderEdges.length; i++) if (e[rm.borderEdges[i]] === E_ON) onB++;
    const remB = 2 - onB;
    if (remB <= 0) continue;

    for (let ci = 0; ci < rm.cells.length; ci++) {
      const u = rm.cells[ci];
      if (cell[u] !== LOOP) continue;
      const u4 = u * 4;
      let degOn = 0;
      const unkIn = [];
      const unkBorderNbrs = [];
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0) continue;
        if (e[x] === E_ON) degOn++;
        else if (e[x] === E_UNKNOWN) {
          const w = nb[u4 + d];
          if (regionOf[w] === rid) unkIn.push(x);
          else unkBorderNbrs.push(regionOf[w]);
        }
      }
      const remDeg = 2 - degOn;
      if (remDeg <= 0 || unkIn.length === 0 || unkBorderNbrs.length === 0) continue;
      // If skipping ONE internal exit forces `needB = remDeg - (unkIn.length - 1)` border crossings from `u`:
      const needBIfDrop = remDeg - (unkIn.length - 1);
      if (needBIfDrop <= 0) continue;
      const exceedsTotal = needBIfDrop > remB;
      const exceedsSameNbr = R > 2 && needBIfDrop === 2 && unkBorderNbrs.length === 2 && unkBorderNbrs[0] === unkBorderNbrs[1];
      if (exceedsTotal || exceedsSameNbr) {
        const sets = unkIn.map((x) => ['e', x, E_ON]);
        out.push({ sets, info: { regId: rid, cell: u, remB, sameNbr: !exceedsTotal && exceedsSameNbr } });
      }
    }
  }
  return out;
}

/**
 * Medium (weight 11): When R > 2 and a required LOOP dot `u` in Room A has fewer than 2 available exits
 * outside the shared border with neighbor Room B, the single crossing between A and B must pass through `u` —
 * so every other shared border edge between A and B (not touching `u`) must be crossed out.
 */
export function findMoonSunSharedBorderPivot(P, st) {
  if (!P.hasMoonSun || P.moonsunImpossible || P.moonsunRooms.length <= 2) return [];
  const { ed, nb, edgeA, edgeB, regionOf, moonsunRooms: rooms } = P;
  const { e, cell } = st;
  const R = rooms.length;
  const out = [];

  for (let rid = 0; rid < R; rid++) {
    const rm = rooms[rid];
    for (let ni = 0; ni < rm.neighbors.length; ni++) {
      const nbInfo = rm.neighbors[ni];
      const other = nbInfo.rid;
      const es = nbInfo.edges;
      let hasOn = false;
      const unkShared = [];
      for (let j = 0; j < es.length; j++) {
        if (e[es[j]] === E_ON) { hasOn = true; break; }
        if (e[es[j]] === E_UNKNOWN) unkShared.push(es[j]);
      }
      if (hasOn || unkShared.length < 2) continue;

      // Check each LOOP cell in `rid` that touches at least one edge in `unkShared`
      const checked = new Set();
      for (let j = 0; j < unkShared.length; j++) {
        const x = unkShared[j];
        const u = regionOf[edgeA[x]] === rid ? edgeA[x] : edgeB[x];
        if (checked.has(u) || cell[u] !== LOOP) continue;
        checked.add(u);
        const u4 = u * 4;
        let nonSharedAvail = 0;
        for (let d = 0; d < 4; d++) {
          const ex = ed[u4 + d];
          if (ex < 0 || e[ex] === E_OFF) continue;
          if (regionOf[nb[u4 + d]] !== other) nonSharedAvail++;
        }
        if (nonSharedAvail < 2) {
          const sets = [];
          for (let k = 0; k < unkShared.length; k++) {
            const bx = unkShared[k];
            if (edgeA[bx] !== u && edgeB[bx] !== u) sets.push(['e', bx, E_OFF]);
          }
          if (sets.length) {
            out.push({ sets, info: { regA: rid, regB: other, pivot: u } });
            break;
          }
        }
      }
    }
  }
  return out;
}

/** Medium (weight 10): When R > 2 and a room has only 2 valid reachable neighbor rooms left, it must connect to both. */
export function findMoonSunForcedNeighbor(P, st) {
  if (!P.hasMoonSun || P.moonsunImpossible || P.moonsunRooms.length <= 2) return [];
  const { mode, conflict } = inferDirectRoomModes(P, st);
  if (conflict) return [];
  const rooms = P.moonsunRooms;
  const { e } = st;
  const out = [];

  for (let rid = 0; rid < rooms.length; rid++) {
    const rm = rooms[rid];
    let onNbrs = 0;
    const unkNbrs = [];
    for (let ni = 0; ni < rm.neighbors.length; ni++) {
      const nbInfo = rm.neighbors[ni];
      const other = nbInfo.rid;
      let pOn = 0, pUnk = 0, soleUnk = -1;
      for (let j = 0; j < nbInfo.edges.length; j++) {
        const x = nbInfo.edges[j];
        if (e[x] === E_ON) pOn++;
        else if (e[x] === E_UNKNOWN) { pUnk++; soleUnk = x; }
      }
      if (pOn > 0) onNbrs++;
      else if (pUnk > 0 && (!mode[rid] || mode[other] !== mode[rid])) {
        unkNbrs.push({ other, pUnk, soleUnk });
      }
    }
    if (onNbrs + unkNbrs.length !== 2 || unkNbrs.length === 0) continue;

    // 1. Force any single-edge border to a required neighbor
    const edgeSets = [];
    const forcedNbrs = [];
    for (let i = 0; i < unkNbrs.length; i++) {
      const u = unkNbrs[i];
      if (u.pUnk === 1) {
        edgeSets.push(['e', u.soleUnk, E_ON]);
        forcedNbrs.push(u.other);
      }
    }
    if (edgeSets.length) {
      out.push({ sets: edgeSets, info: { regId: rid, kind: 'edge', forcedNbrs } });
      continue;
    }

    // 2. Force mode between `rid` and a required neighbor (even when multiple border edges exist between them)
    if (mode[rid]) {
      for (let i = 0; i < unkNbrs.length; i++) {
        const other = unkNbrs[i].other;
        if (mode[other] !== MS_NONE) continue;
        const wantMode = 3 - mode[rid];
        const sets = buildLockRoomSets(P, st, rooms[other], wantMode);
        if (sets.length) {
          out.push({ sets, info: { regId: other, fromReg: rid, fromMode: mode[rid], mode: wantMode, kind: 'mode' } });
          break;
        }
      }
    } else {
      for (let i = 0; i < unkNbrs.length; i++) {
        const other = unkNbrs[i].other;
        if (!mode[other]) continue;
        const wantMode = 3 - mode[other];
        const sets = buildLockRoomSets(P, st, rm, wantMode);
        if (sets.length) {
          out.push({ sets, info: { regId: rid, fromReg: other, fromMode: mode[other], mode: wantMode, kind: 'mode' } });
          break;
        }
      }
    }
  }
  return out;
}

/** Medium (weight 11): Any symbol or pocket inside a room cut off from its open border exits cannot be visited. */
export function findMoonSunSymbolUnreachable(P, st) {
  if (!P.hasMoonSun || P.moonsunImpossible) return [];
  const { N, ed, nb, edgeA, edgeB, regionOf, moonsunRooms: rooms } = P;
  const { e, cell } = st;
  ensureMsScratch(N);
  const out = [];

  for (let rid = 0; rid < rooms.length; rid++) {
    const rm = rooms[rid];
    if (++msStampSeq >= 0x7ffffff0) { msStamp.fill(0); msStampSeq = 1; }
    const seq = msStampSeq;
    let qh = 0, qt = 0;
    for (let i = 0; i < rm.borderEdges.length; i++) {
      const x = rm.borderEdges[i];
      if (e[x] === E_OFF) continue;
      const a = edgeA[x], b = edgeB[x];
      const u = regionOf[a] === rid ? a : b;
      if (cell[u] === OFF || msStamp[u] === seq) continue;
      msStamp[u] = seq;
      msQueue[qt++] = u;
    }
    while (qh < qt) {
      const u = msQueue[qh++];
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || e[x] === E_OFF) continue;
        const w = nb[u4 + d];
        if (w >= 0 && regionOf[w] === rid && cell[w] !== OFF && msStamp[w] !== seq) {
          msStamp[w] = seq;
          msQueue[qt++] = w;
        }
      }
    }

    // First check if a symbol in a mixed room is cut off -> forces the opposite room mode!
    if (rm.fixedMode === MS_NONE) {
      let cutMoon = -1, cutSun = -1;
      for (let i = 0; i < rm.moons.length; i++) if (msStamp[rm.moons[i]] !== seq) { cutMoon = rm.moons[i]; break; }
      for (let i = 0; i < rm.suns.length; i++) if (msStamp[rm.suns[i]] !== seq) { cutSun = rm.suns[i]; break; }
      if (cutMoon >= 0 && cutSun < 0) {
        const sets = buildLockRoomSets(P, st, rm, MS_SUN);
        if (sets.length) {
          out.push({ sets, info: { regId: rid, mode: MS_SUN, cutCell: cutMoon, cutType: MS_MOON } });
          continue;
        }
      } else if (cutSun >= 0 && cutMoon < 0) {
        const sets = buildLockRoomSets(P, st, rm, MS_MOON);
        if (sets.length) {
          out.push({ sets, info: { regId: rid, mode: MS_MOON, cutCell: cutSun, cutType: MS_SUN } });
          continue;
        }
      }
    }

    // Otherwise cross out any open edges inside an unreachable internal pocket
    const sets = [];
    const seenE = new Set();
    for (let i = 0; i < rm.cells.length; i++) {
      const u = rm.cells[i];
      if (msStamp[u] === seq || cell[u] === OFF) continue;
      if (cell[u] === UNKNOWN) sets.push(['c', u, OFF]);
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x >= 0 && e[x] === E_UNKNOWN && !seenE.has(x)) { seenE.add(x); sets.push(['e', x, E_OFF]); }
      }
    }
    if (sets.length) out.push({ sets, info: { regId: rid, mode: MS_NONE, cutCell: -1 } });
  }
  return out;
}

/**
 * Medium (weight 12): Follow drawn border crossings across rooms:
 *   - Block shared borders that would close a premature room sub-cycle (< R rooms)
 *   - Block shared borders between two rooms at even distance along a drawn chain (same symbol parity!)
 */
export function findMoonSunRoomSubCycle(P, st) {
  if (!P.hasMoonSun || P.moonsunImpossible) return [];
  const rooms = P.moonsunRooms;
  const R = rooms.length;
  const { e } = st;

  const onAdj = Array.from({ length: R }, () => []);
  for (let rid = 0; rid < R; rid++) {
    const rm = rooms[rid];
    for (let ni = 0; ni < rm.neighbors.length; ni++) {
      const nbInfo = rm.neighbors[ni];
      if (nbInfo.rid <= rid) continue;
      let hasOn = false;
      for (let j = 0; j < nbInfo.edges.length; j++) if (e[nbInfo.edges[j]] === E_ON) { hasOn = true; break; }
      if (hasOn) {
        onAdj[rid].push(nbInfo.rid);
        onAdj[nbInfo.rid].push(rid);
      }
    }
  }

  const compId = new Int16Array(R).fill(-1);
  const compPar = new Uint8Array(R);
  const compSize = new Int16Array(R);
  const rq = new Int16Array(R);
  let nextComp = 0;
  for (let start = 0; start < R; start++) {
    if (compId[start] >= 0) continue;
    const cid = nextComp++;
    let qh = 0, qt = 0;
    compId[start] = cid;
    compPar[start] = 0;
    rq[qt++] = start;
    while (qh < qt) {
      const u = rq[qh++];
      const adj = onAdj[u];
      for (let i = 0; i < adj.length; i++) {
        const v = adj[i];
        if (compId[v] < 0) {
          compId[v] = cid;
          compPar[v] = compPar[u] ^ 1;
          rq[qt++] = v;
        }
      }
    }
    compSize[cid] = qt;
  }

  const out = [];
  for (let rid = 0; rid < R; rid++) {
    const rm = rooms[rid];
    for (let ni = 0; ni < rm.neighbors.length; ni++) {
      const nbInfo = rm.neighbors[ni];
      const other = nbInfo.rid;
      if (other <= rid || compId[rid] !== compId[other]) continue;
      const samePar = compPar[rid] === compPar[other];
      const subCycle = compSize[compId[rid]] < R && onAdj[rid].length === 1 && onAdj[other].length === 1;
      if (!samePar && !subCycle) continue;
      const sets = [];
      for (let j = 0; j < nbInfo.edges.length; j++) {
        if (e[nbInfo.edges[j]] === E_UNKNOWN) sets.push(['e', nbInfo.edges[j], E_OFF]);
      }
      if (sets.length) {
        out.push({ sets, info: { regA: rid, regB: other, samePar, subCycle, chainLen: compSize[compId[rid]] } });
      }
    }
  }
  return out;
}

/**
 * Medium (weight 13): Inside a room with 2 drawn border crossings (belonging to two separate open strands),
 * block any single internal edge that would join those two strands while leaving a required symbol unvisited.
 */
export function findMoonSunInnerAvoidClose(P, st) {
  if (!P.hasMoonSun || P.moonsunImpossible) return [];
  const { N, ed, nb, edgeA, edgeB, regionOf, moonsunRooms: rooms } = P;
  const { e, cell } = st;
  const { mode, conflict } = inferDirectRoomModes(P, st);
  if (conflict) return [];
  ensureMsScratch(N);
  const out = [];

  for (let rid = 0; rid < rooms.length; rid++) {
    const rm = rooms[rid];
    let onB = 0;
    for (let i = 0; i < rm.borderEdges.length; i++) if (e[rm.borderEdges[i]] === E_ON) onB++;
    if (onB !== 2) continue;

    // Label internal E_ON components inside `rid`, find the two strands carrying border crossings
    if (++msStampSeq >= 0x7ffffff0) { msStamp.fill(0); msStampSeq = 1; }
    const seq = msStampSeq;
    const compOf = new Map();
    const borderComps = [];
    let cid = 0;
    for (let i = 0; i < rm.cells.length; i++) {
      const start = rm.cells[i];
      if (msStamp[start] === seq) continue;
      let hasOn = false;
      const s4 = start * 4;
      for (let d = 0; d < 4; d++) if (ed[s4 + d] >= 0 && e[ed[s4 + d]] === E_ON) { hasOn = true; break; }
      if (!hasOn) continue;
      let qh = 0, qt = 0, bEnds = 0;
      msStamp[start] = seq;
      msQueue[qt++] = start;
      while (qh < qt) {
        const u = msQueue[qh++];
        compOf.set(u, cid);
        const u4 = u * 4;
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x < 0 || e[x] !== E_ON) continue;
          const w = nb[u4 + d];
          if (regionOf[w] !== rid) bEnds++;
          else if (msStamp[w] !== seq) { msStamp[w] = seq; msQueue[qt++] = w; }
        }
      }
      if (bEnds === 1) borderComps.push(cid);
      cid++;
    }
    if (borderComps.length !== 2) continue;
    const c0 = borderComps[0], c1 = borderComps[1];

    // Identify required symbols (or ALL moons & ALL suns if undecided) not yet on either border strand
    let missedCell = -1;
    if (mode[rid] === MS_MOON) {
      for (let i = 0; i < rm.moons.length; i++) {
        const u = rm.moons[i], cu = compOf.get(u);
        if (cu !== c0 && cu !== c1) { missedCell = u; break; }
      }
    } else if (mode[rid] === MS_SUN) {
      for (let i = 0; i < rm.suns.length; i++) {
        const u = rm.suns[i], cu = compOf.get(u);
        if (cu !== c0 && cu !== c1) { missedCell = u; break; }
      }
    } else {
      // Undecided room: joining c0 and c1 is invalid if BOTH a moon AND a sun are outside (c0 U c1)
      let missM = -1, missS = -1;
      for (let i = 0; i < rm.moons.length; i++) {
        const u = rm.moons[i], cu = compOf.get(u);
        if (cu !== c0 && cu !== c1) { missM = u; break; }
      }
      for (let i = 0; i < rm.suns.length; i++) {
        const u = rm.suns[i], cu = compOf.get(u);
        if (cu !== c0 && cu !== c1) { missS = u; break; }
      }
      if (missM >= 0 && missS >= 0) missedCell = missM;
    }
    if (missedCell < 0) continue;

    // Any unknown inner edge connecting a deg-1 end of c0 directly to a deg-1 end of c1 would shortcut and miss `missedCell`!
    for (let i = 0; i < rm.innerEdges.length; i++) {
      const x = rm.innerEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      const a = edgeA[x], b = edgeB[x];
      const ca = compOf.get(a), cb = compOf.get(b);
      if ((ca === c0 && cb === c1) || (ca === c1 && cb === c0)) {
        out.push({ sets: [['e', x, E_OFF]], info: { regId: rid, edge: x, missedCell, mode: mode[rid] } });
      }
    }
  }
  return out;
}

/** Hard (weight 30): Half of all rooms must be Moon rooms and half Sun rooms; saturating one forces all remaining rooms. */
export function findMoonSunGlobalBalance(P, st) {
  if (!P.hasMoonSun || P.moonsunImpossible) return [];
  const { mode, conflict } = inferDirectRoomModes(P, st);
  if (conflict) return [];
  const rooms = P.moonsunRooms;
  const R = rooms.length;
  const half = R >> 1;
  let nMoon = 0, nSun = 0;
  for (let rid = 0; rid < R; rid++) {
    if (mode[rid] === MS_MOON) nMoon++;
    else if (mode[rid] === MS_SUN) nSun++;
  }
  if (nMoon !== half && nSun !== half) return [];
  const fullMode = nMoon === half ? MS_MOON : MS_SUN;
  const fillMode = 3 - fullMode;
  const out = [];
  for (let rid = 0; rid < R; rid++) {
    if (mode[rid] !== MS_NONE) continue;
    const sets = buildLockRoomSets(P, st, rooms[rid], fillMode);
    if (sets.length) {
      out.push({ sets, info: { regId: rid, mode: fillMode, fullMode, half, totalRooms: R } });
    }
  }
  return out;
}

export const MOONSUN_RULES = [
  {
    id: 'moonsunOppositeTouch',
    tier: 'Beginner',
    weight: 2,
    find: findMoonSunOppositeTouch,
    label: 'a Moon and Sun touching inside the same room (or two matching symbols touching across a room border) cannot connect',
  },
  {
    id: 'moonsunRoomLock',
    tier: 'Beginner',
    weight: 2,
    find: findMoonSunRoomLock,
    label: 'visiting one symbol (or blocking the other) inside a Moon or Sun room locks the room to that symbol type',
  },
  {
    id: 'moonsunSameTypeBorder',
    tier: 'Beginner',
    weight: 3,
    find: findMoonSunSameTypeBorder,
    label: 'two adjacent rooms of the same symbol type (both Moon or both Sun) cannot share a border crossing',
  },
  {
    id: 'moonsunCrossSameSymbol',
    tier: 'Beginner',
    weight: 3,
    find: findMoonSunCrossSameSymbol,
    label: 'crossing out of a Moon room cannot land directly on a Moon in the neighboring room (and likewise for Suns)',
  },
  {
    id: 'moonsunBorderCount',
    tier: 'Beginner',
    weight: 3,
    find: findMoonSunBorderCount,
    label: 'every Moon or Sun room is entered and exited exactly once (2 border crossings)',
  },
  {
    id: 'moonsunTwoCrossBlock',
    tier: 'Beginner',
    weight: 4,
    find: findMoonSunTwoCrossBlock,
    label: 'two rooms already connected by a border crossing cannot connect a second time (would close a 2-room loop)',
  },
  {
    id: 'moonsunAlternateCross',
    tier: 'Beginner',
    weight: 4,
    find: findMoonSunAlternateCross,
    label: 'crossing from a Moon room forces the next room to be a Sun room (and vice versa)',
  },
  {
    id: 'moonsunRoomStrandDone',
    tier: 'Beginner',
    weight: 5,
    find: findMoonSunRoomStrandDone,
    label: 'once a room’s two border crossings connect in one continuous strand, no other dots in the room can be visited',
  },
  {
    id: 'moonsunNeighborMode',
    tier: 'Medium',
    weight: 9,
    find: findMoonSunNeighborMode,
    label: 'a room with fewer than two reachable opposite-type neighbor rooms for one mode is forced to the other mode',
  },
  {
    id: 'moonsunBorderFloor',
    tier: 'Medium',
    weight: 10,
    find: findMoonSunBorderFloor,
    label: 'a required dot inside a room must use its internal exit so it does not force extra border crossings',
  },
  {
    id: 'moonsunForcedNeighbor',
    tier: 'Medium',
    weight: 10,
    find: findMoonSunForcedNeighbor,
    label: 'a room with only two valid neighbor rooms left must connect to both (forcing single-edge crossings and alternating types)',
  },
  {
    id: 'moonsunSharedBorderPivot',
    tier: 'Medium',
    weight: 11,
    find: findMoonSunSharedBorderPivot,
    label: 'when a required dot needs the single crossing between two rooms, all other shared border edges between those rooms are blocked',
  },
  {
    id: 'moonsunSymbolUnreachable',
    tier: 'Medium',
    weight: 11,
    find: findMoonSunSymbolUnreachable,
    label: 'a Moon or Sun cut off from its room’s open border exits cannot be visited, forcing the room to the opposite type',
  },
  {
    id: 'moonsunRoomSubCycle',
    tier: 'Medium',
    weight: 12,
    find: findMoonSunRoomSubCycle,
    label: 'drawn room crossings forbid closing a premature room sub-loop or connecting two rooms of equal chain parity',
  },
  {
    id: 'moonsunInnerAvoidClose',
    tier: 'Medium',
    weight: 13,
    find: findMoonSunInnerAvoidClose,
    label: 'a room’s two border strands cannot join early while skipping a required Moon or Sun inside the room',
  },
  {
    id: 'moonsunGlobalBalance',
    tier: 'Hard',
    weight: 30,
    find: findMoonSunGlobalBalance,
    label: 'half of all rooms must be Moon rooms and half Sun rooms, so reaching half of one type forces all remaining rooms to the other',
  },
];

export function findEasyMoonSunStep(P, st, tryEmit) {
  for (const [id, fn] of [
    ['moonsunOppositeTouch', findMoonSunOppositeTouch],
    ['moonsunRoomLock', findMoonSunRoomLock],
    ['moonsunSameTypeBorder', findMoonSunSameTypeBorder],
    ['moonsunCrossSameSymbol', findMoonSunCrossSameSymbol],
    ['moonsunBorderCount', findMoonSunBorderCount],
    ['moonsunTwoCrossBlock', findMoonSunTwoCrossBlock],
    ['moonsunAlternateCross', findMoonSunAlternateCross],
    ['moonsunRoomStrandDone', findMoonSunRoomStrandDone],
  ]) {
    for (const h of fn(P, st)) {
      const step = tryEmit(id, h.sets, h.info);
      if (step) return step;
    }
  }
  return null;
}

export function findMediumMoonSunStep(P, st, tryEmit) {
  for (const [id, fn] of [
    ['moonsunNeighborMode', findMoonSunNeighborMode],
    ['moonsunBorderFloor', findMoonSunBorderFloor],
    ['moonsunForcedNeighbor', findMoonSunForcedNeighbor],
    ['moonsunSharedBorderPivot', findMoonSunSharedBorderPivot],
    ['moonsunSymbolUnreachable', findMoonSunSymbolUnreachable],
    ['moonsunRoomSubCycle', findMoonSunRoomSubCycle],
    ['moonsunInnerAvoidClose', findMoonSunInnerAvoidClose],
  ]) {
    for (const h of fn(P, st)) {
      const step = tryEmit(id, h.sets, h.info);
      if (step) return step;
    }
  }
  return null;
}

// ------------------------------------------------------------ Explanations & chain prose

const modeName = (m) => (m === MS_MOON ? 'Moon' : 'Sun');
const modePlural = (m) => (m === MS_MOON ? 'Moons' : 'Suns');

export function describeMoonSunChainStep(P, s, { cellName, edgeName, joinList }) {
  const { rule, info, sets } = s;
  if (!rule.startsWith('moonsun')) return null;
  const on = [], off = [];
  for (let i = 0; i < sets.length; i++) {
    const [k, idx, v] = sets[i];
    if (k !== 'e') continue;
    if (v === E_ON) on.push(edgeName(P, idx));
    else if (v === E_OFF) off.push(edgeName(P, idx));
  }
  const act = [
    on.length ? `draws ${joinList(on)}` : '',
    off.length ? `blocks ${joinList(off)}` : '',
  ].filter(Boolean).join(' and ');
  switch (rule) {
    case 'moonsunOppositeTouch':
      return info.kind === 'sameRoom'
        ? `the Moon and Sun at ${cellName(P, info.cellA)} and ${cellName(P, info.cellB)} share a room and cannot connect (${act})`
        : `two ${modePlural(info.symType)} across a room border cannot connect (${act})`;
    case 'moonsunCrossSameSymbol':
      return `crossing from a ${modeName(info.mode)} room cannot land on a ${modeName(info.mode)} at ${cellName(P, info.cell)} (${act})`;
    case 'moonsunRoomLock':
      return `the room locks to ${modePlural(info.mode)}${act ? ` (${act})` : ''}`;
    case 'moonsunSameTypeBorder':
      return `two adjacent ${modeName(info.mode)} rooms cannot connect (${act})`;
    case 'moonsunBorderCount':
      return info.dir === 'off'
        ? `the room already has both border crossings (${act})`
        : `the room needs its remaining border crossings (${act})`;
    case 'moonsunTwoCrossBlock':
      return `those two rooms already cross at ${edgeName(P, info.onEdge)} (${act})`;
    case 'moonsunAlternateCross':
      return `entering from a ${modeName(info.fromMode)} room forces a ${modeName(info.mode)} room${act ? ` (${act})` : ''}`;
    case 'moonsunRoomStrandDone':
      return `the room’s single path is already complete (${act})`;
    case 'moonsunNeighborMode':
      return `the room lacks two opposite-type neighbors for ${modePlural(info.blockedMode)}, forcing a ${modeName(info.mode)} room${act ? ` (${act})` : ''}`;
    case 'moonsunBorderFloor':
      return `${cellName(P, info.cell)} must stay inside the room to avoid extra border crossings (${act})`;
    case 'moonsunSharedBorderPivot':
      return `${cellName(P, info.pivot)} needs the single crossing between those two rooms (${act})`;
    case 'moonsunForcedNeighbor':
      return info.kind === 'edge'
        ? `the room has only two neighbor rooms left (${act})`
        : `the room must connect to a ${modeName(info.fromMode)} room, forcing a ${modeName(info.mode)} room${act ? ` (${act})` : ''}`;
    case 'moonsunSymbolUnreachable':
      return info.cutCell >= 0
        ? `${modeName(info.cutType)} at ${cellName(P, info.cutCell)} is cut off from the room’s border, forcing ${modePlural(info.mode)}${act ? ` (${act})` : ''}`
        : `isolated dots inside the room cannot be reached (${act})`;
    case 'moonsunRoomSubCycle':
      return info.samePar
        ? `two rooms at even crossing distance must share the same type (${act})`
        : `connecting those rooms would close a ${info.chainLen}-room sub-loop (${act})`;
    case 'moonsunInnerAvoidClose':
      return `joining the room’s border strands at ${edgeName(P, info.edge)} would skip ${cellName(P, info.missedCell)}`;
    case 'moonsunGlobalBalance':
      return `${info.half} of ${info.totalRooms} rooms are already ${modeName(info.fullMode)} rooms, forcing a ${modeName(info.mode)} room`;
    default:
      return null;
  }
}

export function explainMoonSunStep(P, { rule, info, targets }, { cellName, edgeName, describeMarks, roles, nudgeRoles, ann }) {
  if (!rule.startsWith('moonsun')) return null;
  const pushArea = (rid) => {
    const rm = P.moonsunRooms && P.moonsunRooms[rid];
    if (!rm) return;
    for (let i = 0; i < rm.cells.length; i++) {
      roles?.area.push(rm.cells[i]);
      nudgeRoles?.area.push(rm.cells[i]);
    }
  };
  const roomTag = (rid) => (ann && rid >= 0 && P.moonsunRooms && P.moonsunRooms[rid] ? ann.room(P.moonsunRooms[rid].cells) : '');
  const markStr = describeMarks(P, targets);
  const tail = markStr ? `: ${markStr}.` : '.';

  switch (rule) {
    case 'moonsunOppositeTouch': {
      roles?.clue.push(info.cellA, info.cellB);
      nudgeRoles?.clue.push(info.cellA, info.cellB);
      if (info.kind === 'sameRoom') {
        pushArea(info.regId);
        return {
          nudge: `Look at ${cellName(P, info.cellA)} and ${cellName(P, info.cellB)} — a room cannot visit both a Moon and a Sun.`,
          text: `${cellName(P, info.cellA)} and ${cellName(P, info.cellB)} are opposite symbols in the same room, so the loop cannot connect them${tail}`,
        };
      }
      pushArea(info.regA);
      pushArea(info.regB);
      return {
        nudge: `Look at the two ${modePlural(info.symType)} touching across the room border at ${edgeName(P, info.edge)} — consecutive rooms must alternate.`,
        text: `${cellName(P, info.cellA)} and ${cellName(P, info.cellB)} are both ${modePlural(info.symType)} in adjacent rooms, so the loop cannot cross directly between them${tail}`,
      };
    }
    case 'moonsunCrossSameSymbol': {
      pushArea(info.regId);
      roles?.clue.push(info.cell);
      nudgeRoles?.clue.push(info.cell);
      return {
        nudge: `Look at ${edgeName(P, info.edge)} — leaving a ${modeName(info.mode)} room cannot step onto a ${modeName(info.mode)} in the next room.`,
        text: `Leaving this ${modeName(info.mode)} room across ${edgeName(P, info.edge)} would land on a ${modeName(info.mode)} at ${cellName(P, info.cell)}, putting two ${modeName(info.mode)} rooms in a row${tail}`,
      };
    }
    case 'moonsunRoomLock': {
      pushArea(info.regId);
      if (info.triggerCell >= 0) {
        roles?.clue.push(info.triggerCell);
        nudgeRoles?.clue.push(info.triggerCell);
      }
      const opp = 3 - info.mode;
      const why = info.reason === 'visited'
        ? `the loop visits a ${modeName(info.mode)} at ${cellName(P, info.triggerCell)}`
        : `the ${modeName(opp)} at ${cellName(P, info.triggerCell)} cannot be visited`;
      return {
        nudge: `Look at the highlighted room — check which symbol type (${modePlural(info.mode)} or ${modePlural(opp)}) is already forced.`,
        text: `In this room, ${why}, so it must be a ${modeName(info.mode)} room (skipping all ${modePlural(opp)})${tail}`,
      };
    }
    case 'moonsunSameTypeBorder': {
      pushArea(info.regA);
      pushArea(info.regB);
      return {
        nudge: `Look at the border between the two highlighted ${modeName(info.mode)} rooms — consecutive rooms must alternate Moon and Sun.`,
        text: `Both highlighted rooms are ${modeName(info.mode)} rooms, so the loop cannot cross directly between them${tail}`,
      };
    }
    case 'moonsunBorderCount': {
      pushArea(info.regId);
      if (info.dir === 'off') {
        return {
          nudge: 'Look at the highlighted room’s borders — count how many crossings are already drawn.',
          text: `This room already has both border crossings (one entry and one exit), so it cannot be entered again${tail}`,
        };
      }
      return {
        nudge: 'Look at the highlighted room’s borders — count how many open border edges remain.',
        text: `This room has only two open border edges left and must be entered and exited once${tail}`,
      };
    }
    case 'moonsunTwoCrossBlock': {
      pushArea(info.regA);
      pushArea(info.regB);
      return {
        nudge: 'Look at the two highlighted rooms — check how many times the loop already crosses between them.',
        text: `The loop already crosses between these two rooms at ${edgeName(P, info.onEdge)}; crossing again would seal a 2-room loop${tail}`,
      };
    }
    case 'moonsunAlternateCross': {
      pushArea(info.regId);
      pushArea(info.fromReg);
      const rFrom = roomTag(info.fromReg);
      const rTo = roomTag(info.regId);
      return {
        nudge: 'Follow the drawn border crossing between the two highlighted rooms — adjacent rooms along the loop must alternate Moon and Sun.',
        text: rFrom && rTo
          ? `The loop crosses from ${modeName(info.fromMode)} room ${rFrom} into room ${rTo}, so room ${rTo} must be a ${modeName(info.mode)} room${tail}`
          : `The loop crosses from a ${modeName(info.fromMode)} room at ${edgeName(P, info.crossEdge)}, so the entered room must be a ${modeName(info.mode)} room${tail}`,
      };
    }
    case 'moonsunRoomStrandDone': {
      pushArea(info.regId);
      return {
        nudge: 'Look at the path already drawn through the highlighted room — can the loop enter it a second time?',
        text: `The loop already enters and exits this room in one continuous strand, so no other dots in the room can be visited${tail}`,
      };
    }
    case 'moonsunNeighborMode': {
      pushArea(info.regId);
      for (const b of info.blockers || []) pushArea(b);
      const countPhrase = info.remCap === 0 ? 'no' : 'only 1';
      return {
        nudge: 'Look at the highlighted room’s neighbor rooms — count how many can alternate with a Moon room versus a Sun room.',
        text: `If this were a ${modeName(info.blockedMode)} room, it could connect to ${countPhrase} opposite-type neighbor (it needs 2), so it must be a ${modeName(info.mode)} room${tail}`,
      };
    }
    case 'moonsunBorderFloor': {
      pushArea(info.regId);
      roles?.focus.push(info.cell);
      nudgeRoles?.focus.push(info.cell);
      const why = info.sameNbr
        ? 'would force two crossings into the same neighbor room'
        : `would leave this room with more than 2 border crossings (only ${info.remB} remaining)`;
      return {
        nudge: `Look at ${cellName(P, info.cell)} — check how many border crossings it would force if it skipped its internal exit.`,
        text: `Skipping the internal exit at ${cellName(P, info.cell)} ${why}${tail}`,
      };
    }
    case 'moonsunSharedBorderPivot': {
      pushArea(info.regA);
      pushArea(info.regB);
      roles?.focus.push(info.pivot);
      nudgeRoles?.focus.push(info.pivot);
      return {
        nudge: `Look at ${cellName(P, info.pivot)} — check how the loop interacts with the border between these two rooms.`,
        text: `${cellName(P, info.pivot)} needs the single allowed crossing between these two rooms to avoid a dead end, so no other shared border edge can be used${tail}`,
      };
    }
    case 'moonsunForcedNeighbor': {
      pushArea(info.regId);
      if (info.kind === 'edge') {
        for (const nr of info.forcedNbrs || []) pushArea(nr);
        return {
          nudge: 'Count how many distinct neighbor rooms the highlighted room can still connect to.',
          text: `This room can still connect to only two neighbor rooms, so it must cross into both${tail}`,
        };
      }
      pushArea(info.fromReg);
      const rFrom = roomTag(info.fromReg);
      const rTo = roomTag(info.regId);
      return {
        nudge: 'Count how many neighbor rooms the highlighted rooms can still connect to — connected rooms must alternate Moon and Sun.',
        text: rFrom && rTo
          ? `Room ${rFrom} (${modeName(info.fromMode)}) and room ${rTo} are forced to connect (only two reachable neighbor rooms remain), so room ${rTo} must be a ${modeName(info.mode)} room${tail}`
          : `That room only has two reachable neighbor rooms left, forcing a connection with the ${modeName(info.fromMode)} room — so this must be a ${modeName(info.mode)} room${tail}`,
      };
    }
    case 'moonsunSymbolUnreachable': {
      pushArea(info.regId);
      if (info.cutCell >= 0) {
        roles?.focus.push(info.cutCell);
        nudgeRoles?.focus.push(info.cutCell);
        return {
          nudge: `Look at the ${modeName(info.cutType)} at ${cellName(P, info.cutCell)} — can the loop still reach it from the room’s border?`,
          text: `The ${modeName(info.cutType)} at ${cellName(P, info.cutCell)} is cut off from this room’s open border exits, so this must be a ${modeName(info.mode)} room${tail}`,
        };
      }
      return {
        nudge: 'Look inside the highlighted room — some dots are cut off from every open border exit.',
        text: `Dots cut off from this room’s open border exits can never be visited by the single pass through the room${tail}`,
      };
    }
    case 'moonsunRoomSubCycle': {
      pushArea(info.regA);
      pushArea(info.regB);
      if (info.samePar) {
        return {
          nudge: 'Trace the Moon ↔ Sun alternation along the drawn room crossings linking the two highlighted rooms.',
          text: `These two rooms are an even number of crossings apart along the drawn path, so they must have the same symbol type and cannot connect directly${tail}`,
        };
      }
      return {
        nudge: 'Trace the drawn room crossings between the two highlighted rooms — what happens if they connect directly?',
        text: `Connecting these two rooms would close a ${info.chainLen}-room sub-loop missing the rest of the board${tail}`,
      };
    }
    case 'moonsunInnerAvoidClose': {
      pushArea(info.regId);
      roles?.focus.push(info.missedCell);
      nudgeRoles?.focus.push(info.missedCell);
      const sym = info.mode ? `the ${modeName(info.mode)}` : 'a required symbol';
      return {
        nudge: `Look inside the highlighted room — connecting its two border ends directly would skip ${cellName(P, info.missedCell)}.`,
        text: `Drawing ${edgeName(P, info.edge)} would join this room’s two border crossings without visiting ${sym} at ${cellName(P, info.missedCell)}, so cross out ${edgeName(P, info.edge)}.`,
      };
    }
    case 'moonsunGlobalBalance': {
      pushArea(info.regId);
      return {
        nudge: `Count the ${modeName(info.fullMode)} rooms across the whole board — Moon and Sun rooms must split ${info.half}/${info.half}.`,
        text: `Half of all rooms (${info.half} of ${info.totalRooms}) are already ${modeName(info.fullMode)} rooms, so every remaining room must be a ${modeName(info.mode)} room${tail}`,
      };
    }
    default:
      return null;
  }
}

export const moonsunVariant = {
  id: 'moonsun',
  name: 'Moon or Sun',
  field: 'moonsun',
  ruleFlag: 'moonsunOnly',
  closeInfoKey: 'msRegId',
  active: (P) => Boolean(P && P.hasMoonSun),
  stateKey: 'moonsunState',
  helpCardId: 'help-card-moonsun',
  helpClause: 'entering every room once and alternating between visiting all Moons and all Suns',
  guideAnchor: '#variant-moonsun',
  hintClueLabel: 'the Moon or Sun room',
  hasVertexClueAt: (P, i) => Boolean(P.hasMoonSun && P.moonsunAtCell[i] >= 0),
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasMoonSun
    && (rule.startsWith('moonsun') || (roles && roles.clue && roles.clue.some((i) => P.moonsunAtCell[i] >= 0))),
  ),
  docSection: {
    id: 'variant-moonsun',
    title: 'Moon or Sun',
    icon: '🌗',
    summaryMd: 'Thick borders divide the grid into rooms containing **Moons** and **Suns**. The single closed loop must enter and exit **every room exactly once**, visiting **all Moons (and no Suns)** or **all Suns (and no Moons)** inside each room, and strictly **alternating** Moon rooms and Sun rooms along the loop.',
    summaryHtml: 'Thick borders divide the grid into rooms containing <b>Moons</b> and <b>Suns</b>. The single closed loop must enter and exit <b>every room exactly once</b>, visiting <b>all Moons (and no Suns)</b> or <b>all Suns (and no Moons)</b> inside each room, and strictly <b>alternating</b> Moon rooms and Sun rooms along the loop.',
  },
  compile: compileMoonSun,
  serialize: serializeMoonSun,
  parseToken: parseMoonSunToken,
  symmetry: symmetryMoonSun,
  rotateCW: rotateMoonSunCW,
  isSatisfied: isMoonSunSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedMoonSunOnClose,
  clueStates: moonsunStates,
  autoX: autoXMoonSun,
  autoXIterative: false,
  requiredCells: (P) => {
    const out = [];
    for (let rid = 0; rid < P.moonsunRooms.length; rid++) {
      const rm = P.moonsunRooms[rid];
      if (rm.fixedMode === MS_MOON) for (let i = 0; i < rm.moons.length; i++) out.push(rm.moons[i]);
      else if (rm.fixedMode === MS_SUN) for (let i = 0; i < rm.suns.length; i++) out.push(rm.suns[i]);
    }
    return out;
  },
  rules: MOONSUN_RULES,
  explain: explainMoonSunStep,
  describeChainStep: describeMoonSunChainStep,
  printLegend(puzzles, icon) {
    const has = puzzles.some((p) => p && p.moonsun && p.moonsun.length > 0);
    if (!has) return null;
    return [
      {
        id: 'moonsun-moon',
        cardId: 'help-card-moonsun',
        icon: icon(`<path d="${moonPath(8, 8, 5.2)}" fill="#111" stroke="#111" stroke-width="0.6" stroke-linejoin="round"/>`),
        text: 'Moon: enter every room once; visit all Moons (no Suns) or all Suns (no Moons)',
      },
      {
        id: 'moonsun-sun',
        cardId: 'help-card-moonsun',
        icon: icon('<circle cx="8" cy="8" r="5" fill="#fff" stroke="#111" stroke-width="1.5"/>'),
        text: 'Sun: alternate Moon rooms and Sun rooms along the loop',
      },
    ];
  },
  describeCloseTarget(P, info) {
    if (info.msRegId === undefined || info.msRegId < 0 || !P.moonsunRooms) return null;
    const rm = P.moonsunRooms[info.msRegId];
    if (!rm) return null;
    return { label: 'the Moon or Sun room', cells: Array.from(rm.cells) };
  },
  describeBroke(P, broke) {
    if (broke.kind !== 'moonsun') return null;
    const rm = P.moonsunRooms && P.moonsunRooms[broke.regId];
    const area = rm ? Array.from(rm.cells) : [];
    const text = broke.why === 'sameType'
      ? 'two connected rooms would visit the same symbol type (Moons or Suns) in a row'
      : broke.why === 'twoCross'
        ? 'two rooms would be connected twice, closing a 2-room loop'
        : broke.why === 'overBorder'
          ? 'a room would be entered more than once'
          : broke.why === 'underBorder'
            ? 'a room would have fewer than 2 border crossings left'
            : 'a Moon or Sun room cannot visit all of one symbol type without touching the other';
    return { text, cells: [], area };
  },
  preservesSymmetry(P, def, cellMap) {
    for (let i = 0; i < P.N; i++) {
      const t1 = P.moonsunTypeAt[i];
      const t2 = P.moonsunTypeAt[cellMap[i]];
      if (t1 !== t2) return false;
    }
    return true;
  },
  auditLabel: 'Moon or Sun clues',
  auditSeed: 91234,
  auditRaw(raw, { allVoids, seenCircles }) {
    const list = raw.moonsun || [];
    if (!list.length) return null;
    if (!raw.regions || raw.regions.length !== raw.rows * raw.cols) return 'moonsun requires regions';
    const seen = new Set();
    for (const ms of list) {
      if (ms.t !== 'M' && ms.t !== 'S') return `bad moonsun type "${ms.t}"`;
      if (!Number.isInteger(ms.r) || !Number.isInteger(ms.c) || ms.r < 0 || ms.r >= raw.rows || ms.c < 0 || ms.c >= raw.cols) {
        return 'moonsun clue outside the board';
      }
      const idx = ms.r * raw.cols + ms.c;
      if (seen.has(idx)) return 'duplicate moonsun clue';
      seen.add(idx);
      if (allVoids.has(idx)) return 'moonsun clue on void/castle cell';
      if (seenCircles.has(idx)) return 'moonsun clue collides with circle clue';
    }
    return null;
  },
  auditCompiled(P) {
    if (P.hasMoonSun && P.moonsunImpossible) return 'moonsun puzzle has invalid/empty/odd room layout';
    return null;
  },
  badKeyPrefix: 'ms',
  renderLayer: 'overlay',
  renderBoard(P, { S, vx, vy, states, show, marks }) {
    let g = '';
    // Room error shading (only when bad)
    for (let rid = 0; rid < P.moonsunRooms.length; rid++) {
      if (states[rid] === 'bad' && show.has(`ms${rid}`)) {
        const d = regionOutlinePath(P, rid, vx(0) - S / 2, vy(0) - S / 2, S, S, 3.5);
        if (d) g += `<path class="region-bad" d="${d}"/>`;
      }
    }
    const r = S * 0.255;
    const rRing = S * 0.345;
    const dSlash = S * 0.23;
    const msMode = marks && marks.msMode ? marks.msMode : null;
    const autoMS = marks && marks.autoMS ? marks.autoMS : null;
    for (let k = 0; k < P.moonsun.length; k++) {
      const ms = P.moonsun[k];
      const cx = vx(ms.c), cy = vy(ms.r);
      const isBad = states[ms.regId] === 'bad' && show.has(`ms${ms.regId}`);
      const isDone = !isBad && states[ms.regId] === 'done';
      const roomMode = msMode && ms.regId < msMode.length ? msMode[ms.regId] : 0;
      const symMode = ms.t === 'S' ? MS_SUN : MS_MOON;
      const isSkipped = !isBad && roomMode !== 0 && roomMode !== symMode;
      const isPickedManual = !isBad && !isDone && roomMode === symMode && !(autoMS && autoMS[ms.regId]);
      const st = isBad ? ' bad' : (isSkipped ? ' skipped' : (isDone ? ' done' : ''));
      if (isPickedManual) {
        const cls = ms.t === 'S' ? 'moonsun-picked-ring moonsun-picked-ring--sun' : 'moonsun-picked-ring moonsun-picked-ring--moon';
        g += `<circle class="${cls}" cx="${cx}" cy="${cy}" r="${rRing.toFixed(2)}"/>`;
      }
      if (ms.t === 'S') {
        g += `<circle class="moonsun-sun${st}" cx="${cx}" cy="${cy}" r="${r.toFixed(2)}"/>`;
      } else {
        // Crisp crescent moon centered at (cx, cy)
        const d = moonPath(cx, cy, r);
        g += `<path class="moonsun-moon${st}" d="${d}"/>`;
      }
      if (isSkipped) {
        g += `<line class="moonsun-skip-slash" x1="${(cx - dSlash).toFixed(2)}" y1="${(cy + dSlash).toFixed(2)}" x2="${(cx + dSlash).toFixed(2)}" y2="${(cy - dSlash).toFixed(2)}"/>`;
      }
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    const r = 0.27;
    for (const ms of P.moonsun) {
      if (ms.t === 'S') {
        g += `<circle class="moonsun-sun" cx="${ms.c}" cy="${ms.r}" r="${r}" fill="#fff" stroke="${INK}" stroke-width="0.065"/>`;
      } else {
        g += `<path class="moonsun-moon" d="${moonPath(ms.c, ms.r, r)}" fill="${INK}" stroke="${INK}" stroke-width="0.03" stroke-linejoin="round"/>`;
      }
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const r = S * 0.255;
    for (const ms of P.moonsun) {
      const cx = vx(ms.c), cy = vy(ms.r);
      if (ms.t === 'S') {
        g += `<circle cx="${cx}" cy="${cy}" r="${r.toFixed(2)}" fill="#fef3c7" stroke="#b45309" stroke-width="2.1"/>`;
      } else {
        g += `<path d="${moonPath(cx, cy, r)}" fill="#1e293b" stroke="#1e293b" stroke-width="1" stroke-linejoin="round"/>`;
      }
    }
    return g;
  },
};

/** Build a centered crescent moon SVG path inside radius `r` at `(cx, cy)`. */
export function moonPath(cx, cy, r) {
  // Outer arc (radius r) clockwise + inner cutout arc (radius 0.80*r shifted right-up) counter-clockwise
  const x1 = cx + r * 0.28, y1 = cy - r * 0.96;
  const x2 = cx + r * 0.28, y2 = cy + r * 0.96;
  const r2 = r * 0.78;
  return `M${x1.toFixed(2)} ${y1.toFixed(2)}A${r.toFixed(2)} ${r.toFixed(2)} 0 1 0 ${x2.toFixed(2)} ${y2.toFixed(2)}A${r2.toFixed(2)} ${r2.toFixed(2)} 0 1 1 ${x1.toFixed(2)} ${y1.toFixed(2)}Z`;
}
