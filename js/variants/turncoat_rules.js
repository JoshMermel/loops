// Turncoat human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { E_UNKNOWN, E_ON, E_OFF, OFF as CELL_OFF } from '../constants.js';
import { PERP_DIRS } from './_segment_rays.js';
import { analyzeTurncoatPaths } from './turncoat.js';

function tcLabel(t) {
  return t === 'A' ? 'circle' : 'diamond';
}

function tcOppLabel(t) {
  return t === 'A' ? 'diamond' : 'circle';
}

function axisWord(isVert) {
  return isVert ? 'vertically' : 'horizontally';
}

function axisAdj(isVert) {
  return isVert ? 'vertical' : 'horizontal';
}

function pushUniqueSet(sets, e, x, val) {
  if (x < 0 || e[x] !== E_UNKNOWN) return;
  for (let i = 0; i < sets.length; i++) if (sets[i][1] === x) return;
  sets.push(['e', x, val]);
}

function isBlockedExit(P, st, u, d) {
  const x = P.ed[u * 4 + d];
  if (x < 0) return true;
  if (st.e[x] === E_OFF) return true;
  const nxt = P.nb[u * 4 + d];
  if (nxt < 0 || (st.cell && st.cell[nxt] === CELL_OFF)) return true;
  return false;
}

let tcRuleDegBuf = new Uint8Array(0);
let tcVisStampBuf = new Int32Array(0);
let tcVisStamp = 0;
let tcBfsQBuf = new Int32Array(0);
let tcBfsParentBuf = new Int32Array(0);
let tcBfsParentEdgeBuf = new Int32Array(0);

function ensureTcRuleScratch(N) {
  if (tcRuleDegBuf.length < N) {
    tcRuleDegBuf = new Uint8Array(N);
    tcVisStampBuf = new Int32Array(N);
    tcBfsQBuf = new Int32Array(N);
    tcBfsParentBuf = new Int32Array(N);
    tcBfsParentEdgeBuf = new Int32Array(N);
  }
}

function nextVisStamp(N) {
  ensureTcRuleScratch(N);
  if (++tcVisStamp === 0x7fffffff) { tcVisStampBuf.fill(0); tcVisStamp = 1; }
  return tcVisStamp;
}

function computeDegOn(P, e) {
  const { N, numEdges, edgeA, edgeB } = P;
  ensureTcRuleScratch(N);
  const deg = tcRuleDegBuf;
  deg.fill(0, 0, N);
  for (let x = 0; x < numEdges; x++) {
    if (e[x] === E_ON) {
      deg[edgeA[x]]++;
      deg[edgeB[x]]++;
    }
  }
  return deg;
}

// ------------------------------------------------------------ Beginner rules

/**
 * Beginner (weight 3): A Turncoat badge on a board/void edge where one axis is statically missing
 * must run straight along the open border axis.
 */
export function findTcBorder(P, st) {
  if (!P.hasTurncoat) return [];
  const { turncoat } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < turncoat.length; k++) {
    const tc = turncoat[k];
    const hasV = tc.rayE[0].length > 0 && tc.rayE[2].length > 0;
    const hasH = tc.rayE[1].length > 0 && tc.rayE[3].length > 0;
    if (hasV === hasH) continue;
    const isVert = hasV;
    const [d1, d2] = isVert ? [0, 2] : [1, 3];
    const [p0, p1] = isVert ? [1, 3] : [0, 2];
    const sets = [];
    pushUniqueSet(sets, e, tc.rayE[d1][0], E_ON);
    pushUniqueSet(sets, e, tc.rayE[d2][0], E_ON);
    if (tc.rayE[p0].length > 0) pushUniqueSet(sets, e, tc.rayE[p0][0], E_OFF);
    if (tc.rayE[p1].length > 0) pushUniqueSet(sets, e, tc.rayE[p1][0], E_OFF);
    if (sets.length) {
      out.push({ sets, info: { tcIdx: k, cell: tc.cell, t: tc.t, isVert } });
    }
  }
  return out;
}

/**
 * Beginner (weight 4): Orthogonally adjacent circle & diamond badges cannot share a straight
 * segment, so both must run straight perpendicular to their shared edge.
 */
export function findTcAdjOpposite(P, st) {
  if (!P.hasTurncoat) return [];
  const { ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < turncoat.length; k++) {
    const a = turncoat[k];
    for (const dir of [1, 2]) {
      const xBetween = ed[a.cell * 4 + dir];
      if (xBetween < 0) continue;
      const bCell = nb[a.cell * 4 + dir];
      const kb = turncoatAtCell[bCell];
      if (kb < 0) continue;
      const b = turncoat[kb];
      if (b.t === a.t) continue;
      const [p0, p1] = PERP_DIRS[dir];
      const oppDir = dir ^ 2;
      const sets = [];
      pushUniqueSet(sets, e, xBetween, E_OFF);
      const aBack = ed[a.cell * 4 + oppDir];
      const bFwd = ed[b.cell * 4 + dir];
      if (aBack >= 0) pushUniqueSet(sets, e, aBack, E_OFF);
      if (bFwd >= 0) pushUniqueSet(sets, e, bFwd, E_OFF);
      for (const u of [a.cell, b.cell]) {
        const ep0 = ed[u * 4 + p0], ep1 = ed[u * 4 + p1];
        if (ep0 >= 0) pushUniqueSet(sets, e, ep0, E_ON);
        if (ep1 >= 0) pushUniqueSet(sets, e, ep1, E_ON);
      }
      if (sets.length) {
        const perpVert = p0 === 0 || p0 === 2;
        out.push({
          sets,
          info: { tcIdx: k, cell: a.cell, t: a.t, otherIdx: kb, otherCell: b.cell, otherT: b.t, perpVert },
        });
      }
    }
  }
  return out;
}

/**
 * Beginner (weight 4): A Turncoat badge with one edge drawn ON or one axis dynamically blocked
 * must continue straight along the open axis.
 */
export function findTcStraight(P, st) {
  if (!P.hasTurncoat) return [];
  const { ed, turncoat } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < turncoat.length; k++) {
    const tc = turncoat[k];
    const c4 = tc.cell * 4;
    const e0 = ed[c4], e1 = ed[c4 + 1], e2 = ed[c4 + 2], e3 = ed[c4 + 3];
    const on0 = e0 >= 0 && e[e0] === E_ON;
    const on1 = e1 >= 0 && e[e1] === E_ON;
    const on2 = e2 >= 0 && e[e2] === E_ON;
    const on3 = e3 >= 0 && e[e3] === E_ON;
    const vBlocked = isBlockedExit(P, st, tc.cell, 0) || isBlockedExit(P, st, tc.cell, 2);
    const hBlocked = isBlockedExit(P, st, tc.cell, 1) || isBlockedExit(P, st, tc.cell, 3);

    let isVert = null;
    let mode = '';
    if (on0 || on2) { isVert = true; mode = 'continue'; }
    else if (on1 || on3) { isVert = false; mode = 'continue'; }
    else if (vBlocked && !hBlocked) { isVert = false; mode = 'blocked'; }
    else if (hBlocked && !vBlocked) { isVert = true; mode = 'blocked'; }
    if (isVert === null) continue;

    const [d1, d2] = isVert ? [0, 2] : [1, 3];
    const [p0, p1] = isVert ? [1, 3] : [0, 2];
    const sets = [];
    pushUniqueSet(sets, e, ed[c4 + d1], E_ON);
    pushUniqueSet(sets, e, ed[c4 + d2], E_ON);
    pushUniqueSet(sets, e, ed[c4 + p0], E_OFF);
    pushUniqueSet(sets, e, ed[c4 + p1], E_OFF);
    if (sets.length) {
      out.push({ sets, info: { tcIdx: k, cell: tc.cell, t: tc.t, isVert, mode } });
    }
  }
  return out;
}

/**
 * Beginner (weight 5): An active straight run through a Turncoat badge cannot extend straight
 * into an opposite-type badge directly ahead (or collinearly into an active opposite-type shaft).
 */
export function findTcOppositeBlocker(P, st) {
  if (!P.hasTurncoat) return [];
  const { ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const out = [];
  const seenEdge = new Set();
  for (let k = 0; k < turncoat.length; k++) {
    const tc = turncoat[k];
    const c4 = tc.cell * 4;
    const isV = ed[c4] >= 0 && ed[c4 + 2] >= 0 && e[ed[c4]] === E_ON && e[ed[c4 + 2]] === E_ON;
    const isH = ed[c4 + 1] >= 0 && ed[c4 + 3] >= 0 && e[ed[c4 + 1]] === E_ON && e[ed[c4 + 3]] === E_ON;
    if (!isV && !isH) continue;
    const dirs = isV ? [0, 2] : [1, 3];
    for (let di = 0; di < 2; di++) {
      const d = dirs[di];
      let cur = tc.cell;
      while (true) {
        const x = ed[cur * 4 + d];
        if (x < 0 || e[x] === E_OFF) break;
        const nxt = nb[cur * 4 + d];
        if (e[x] === E_ON) { cur = nxt; continue; }
        const nk = turncoatAtCell[nxt];
        if (nk >= 0 && turncoat[nk].t !== tc.t && !seenEdge.has(x)) {
          seenEdge.add(x);
          out.push({
            sets: [['e', x, E_OFF]],
            info: { tcIdx: k, cell: tc.cell, t: tc.t, otherIdx: nk, otherCell: nxt, otherT: turncoat[nk].t, edge: x },
          });
        }
        break;
      }
    }
  }
  return out;
}

// ------------------------------------------------------------ Medium rules

/**
 * Medium (weight 9): Signature Turncoat rule — once an open path leaves a clued straight segment
 * of type T and turns (or is about to turn 90°), it cannot step directly into a same-type badge T
 * or connect directly to another open-path endpoint whose last clued segment is also type T.
 * Also catches collinear opposite-type active shafts separated by 1 unknown edge.
 */
export function findTcNoSameTurn(P, st) {
  if (!P.hasTurncoat) return [];
  const { ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const info = analyzeTurncoatPaths(P, e);
  if (info.conflict) return [];
  const out = [];
  const seenEdge = new Set();

  for (const ep of info.endpoints.values()) {
    if (!ep.lastType) continue;
    const u = ep.cell;
    const u4 = u * 4;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN || seenEdge.has(x)) continue;
      const w = nb[u4 + d];
      const turnsHere = d !== ep.inDir;
      const afterTurn = ep.turned || turnsHere;
      const wk = turncoatAtCell[w];

      if (!afterTurn) {
        // Collinear straight merge into an opposite-type active shaft
        const other = info.endpoints.get(w);
        if (other && other.lastType && other.lastType !== ep.lastType
          && !other.turned && other.inDir === (d ^ 2)) {
          seenEdge.add(x);
          out.push({
            sets: [['e', x, E_OFF]],
            info: {
              mode: 'collinearOpp',
              tcIdx: ep.lastTcIdx,
              cell: ep.lastCell,
              t: ep.lastType,
              otherIdx: other.lastTcIdx,
              otherCell: other.lastCell,
              otherT: other.lastType,
              pivot: u,
              edge: x,
            },
          });
        }
        continue;
      }

      // After >= 1 turn from ep.lastType: cannot enter a same-type badge directly
      if (wk >= 0 && turncoat[wk].t === ep.lastType) {
        seenEdge.add(x);
        out.push({
          sets: [['e', x, E_OFF]],
          info: {
            mode: 'enterSameBadge',
            tcIdx: ep.lastTcIdx,
            cell: ep.lastCell,
            t: ep.lastType,
            otherIdx: wk,
            otherCell: w,
            otherT: turncoat[wk].t,
            pivot: u,
            edge: x,
          },
        });
        continue;
      }

      // After >= 1 turn: cannot merge directly with another open endpoint of the same type
      const other = info.endpoints.get(w);
      if (other && other.lastType === ep.lastType) {
        if (other.pathId !== ep.pathId || ep.cluedSegCount >= 2) {
          seenEdge.add(x);
          out.push({
            sets: [['e', x, E_OFF]],
            info: {
              mode: other.pathId === ep.pathId ? 'closeSameEnd' : 'mergeSameEnd',
              tcIdx: ep.lastTcIdx,
              cell: ep.lastCell,
              t: ep.lastType,
              otherIdx: other.lastTcIdx,
              otherCell: other.lastCell,
              otherT: other.lastType,
              pivot: u,
              otherEnd: w,
              edge: x,
            },
          });
        }
      }
    }
  }
  return out;
}

/**
 * Medium (weight 10): Adjacent same-type shared shaft — if two orthogonally adjacent same-type
 * badges do not connect across their shared edge, both must run perpendicular to it; if either
 * perpendicular side would immediately form a forced U-turn linking them around a turn with no
 * opposite badge in between, they must connect across their shared edge.
 */
export function findTcSameAdjBridge(P, st) {
  if (!P.hasTurncoat) return [];
  const { ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const deg = computeDegOn(P, e);
  const out = [];
  const seenEdge = new Set();

  const countOtherOpen = (u, skipD1, skipD2) => {
    let cnt = 0;
    for (let d = 0; d < 4; d++) {
      if (d === skipD1 || d === skipD2) continue;
      if (!isBlockedExit(P, st, u, d)) cnt++;
    }
    return cnt;
  };

  for (let k = 0; k < turncoat.length; k++) {
    const tc = turncoat[k];
    if (deg[tc.cell] !== 0) continue;
    for (const dirUV of [1, 2]) {
      const x = ed[tc.cell * 4 + dirUV];
      if (x < 0 || e[x] !== E_UNKNOWN || seenEdge.has(x)) continue;
      const v = nb[tc.cell * 4 + dirUV];
      const vk = turncoatAtCell[v];
      if (vk < 0 || turncoat[vk].t !== tc.t || deg[v] !== 0) continue;

      const perpDirs = dirUV === 1 ? [0, 2] : [1, 3];
      for (let pi = 0; pi < 2; pi++) {
        const d = perpDirs[pi];
        const eU = ed[tc.cell * 4 + d];
        const eV = ed[v * 4 + d];
        if (eU < 0 || eV < 0 || e[eU] === E_OFF || e[eV] === E_OFF) continue;
        const u1 = nb[tc.cell * 4 + d];
        const v1 = nb[v * 4 + d];
        if (turncoatAtCell[u1] >= 0 || turncoatAtCell[v1] >= 0) continue;
        if (st.cell && (st.cell[u1] === CELL_OFF || st.cell[v1] === CELL_OFF)) continue;
        const eBridge = ed[u1 * 4 + dirUV];
        if (eBridge < 0 || e[eBridge] === E_OFF) continue;

        const backD = d ^ 2;
        const u1Forced = deg[u1] === 0 && countOtherOpen(u1, backD, dirUV) === 0;
        const v1Forced = deg[v1] === 0 && countOtherOpen(v1, backD, dirUV ^ 2) === 0;
        if (e[eBridge] === E_ON || u1Forced || v1Forced) {
          seenEdge.add(x);
          out.push({
            sets: [['e', x, E_ON]],
            info: {
              tcIdx: k,
              cell: tc.cell,
              t: tc.t,
              otherIdx: vk,
              otherCell: v,
              otherT: turncoat[vk].t,
              pivot: u1Forced ? u1 : v1Forced ? v1 : u1,
              pivot2: v1,
              perpVert: (d === 0 || d === 2),
              edge: x,
            },
          });
          break;
        }
      }
    }
  }
  return out;
}

/**
 * Medium (weight 12): One-sided axis — an unresolved Turncoat badge cannot run along an axis
 * if drawing its two incident edges on that axis immediately creates a mixed straight shaft
 * or a same-type turn violation (including via an immediate forced 1-exit turn at its neighbor).
 */
export function findTcOneSidedAxis(P, st) {
  if (!P.hasTurncoat) return [];
  const { ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const deg = computeDegOn(P, e);
  const pathInfo = analyzeTurncoatPaths(P, e);
  if (pathInfo.conflict) return [];
  const out = [];

  // Test if running clue `tc` along axis (d1, d2) immediately fails locally
  const axisFailure = (tc, isVert) => {
    const [d1, d2] = isVert ? [0, 2] : [1, 3];
    const [p0, p1] = isVert ? [1, 3] : [0, 2];
    const x1 = ed[tc.cell * 4 + d1], x2 = ed[tc.cell * 4 + d2];
    if (x1 < 0 || x2 < 0 || e[x1] === E_OFF || e[x2] === E_OFF) return { reason: 'blocked' };
    const xp0 = ed[tc.cell * 4 + p0], xp1 = ed[tc.cell * 4 + p1];
    if ((xp0 >= 0 && e[xp0] === E_ON) || (xp1 >= 0 && e[xp1] === E_ON)) return { reason: 'blocked' };

    for (const d of [d1, d2]) {
      const n = nb[tc.cell * 4 + d];
      if (st.cell && st.cell[n] === CELL_OFF) return { reason: 'blocked' };
      const nk = turncoatAtCell[n];
      if (nk >= 0 && turncoat[nk].t !== tc.t) {
        return { reason: 'hitOpp', otherIdx: nk, otherCell: n, otherT: turncoat[nk].t };
      }
      if (deg[n] >= 2) return { reason: 'branch', pivot: n };
      const ep = pathInfo.endpoints.get(n);
      if (ep) {
        const oppD = d ^ 2;
        const straightIntoEp = ep.inDir === oppD;
        if (straightIntoEp) {
          if (ep.lastType && ep.lastType !== tc.t && !ep.turned) {
            return { reason: 'hitOppShaft', otherIdx: ep.lastTcIdx, otherCell: ep.lastCell, otherT: ep.lastType, pivot: n };
          }
          if (ep.lastType === tc.t && ep.turned) {
            return { reason: 'hitSameTurn', otherIdx: ep.lastTcIdx, otherCell: ep.lastCell, otherT: ep.lastType, pivot: n };
          }
        } else if (ep.lastType === tc.t) {
          // Entering `ep` at a 90° turn from `tc` links tc (T) -> turn at n -> ep (T)
          return { reason: 'hitSameTurn', otherIdx: ep.lastTcIdx, otherCell: ep.lastCell, otherT: ep.lastType, pivot: n };
        }
      }
      // If `n` is an unclued deg-0 vertex with only 1 other open exit (forced continuation/turn), check that forced step!
      if (deg[n] === 0 && nk < 0) {
        const oppD = d ^ 2;
        let openDir = -1, openCnt = 0;
        for (let dd = 0; dd < 4; dd++) {
          if (dd === oppD) continue;
          if (!isBlockedExit(P, st, n, dd)) { openDir = dd; openCnt++; }
        }
        if (openCnt === 0) return { reason: 'deadNeighbor', pivot: n };
        if (openCnt === 1) {
          const w = nb[n * 4 + openDir];
          const wk = turncoatAtCell[w];
          const turned = openDir !== d;
          if (!turned) {
            if (wk >= 0 && turncoat[wk].t !== tc.t) {
              return { reason: 'forcedOpp', otherIdx: wk, otherCell: w, otherT: turncoat[wk].t, pivot: n };
            }
          } else {
            if (wk >= 0 && turncoat[wk].t === tc.t) {
              return { reason: 'forcedSameTurn', otherIdx: wk, otherCell: w, otherT: turncoat[wk].t, pivot: n };
            }
            const wep = pathInfo.endpoints.get(w);
            if (wep && wep.lastType === tc.t) {
              return { reason: 'forcedSameTurn', otherIdx: wep.lastTcIdx, otherCell: wep.lastCell, otherT: wep.lastType, pivot: n };
            }
          }
        }
      }
    }
    return null;
  };

  for (let k = 0; k < turncoat.length; k++) {
    const tc = turncoat[k];
    const c4 = tc.cell * 4;
    // Skip if already resolved
    if ((ed[c4] >= 0 && e[ed[c4]] === E_ON) || (ed[c4 + 1] >= 0 && e[ed[c4 + 1]] === E_ON)
      || (ed[c4 + 2] >= 0 && e[ed[c4 + 2]] === E_ON) || (ed[c4 + 3] >= 0 && e[ed[c4 + 3]] === E_ON)) {
      continue;
    }
    const failV = axisFailure(tc, true);
    const failH = axisFailure(tc, false);
    if (Boolean(failV) === Boolean(failH)) continue;
    const liveVert = !failV;
    const fail = failV || failH;
    // Skip pure blocked-edge cases (already handled by Beginner tcStraight)
    if (fail.reason === 'blocked') continue;

    const [d1, d2] = liveVert ? [0, 2] : [1, 3];
    const [p0, p1] = liveVert ? [1, 3] : [0, 2];
    const sets = [];
    pushUniqueSet(sets, e, ed[c4 + d1], E_ON);
    pushUniqueSet(sets, e, ed[c4 + d2], E_ON);
    pushUniqueSet(sets, e, ed[c4 + p0], E_OFF);
    pushUniqueSet(sets, e, ed[c4 + p1], E_OFF);
    if (sets.length) {
      out.push({
        sets,
        info: {
          tcIdx: k,
          cell: tc.cell,
          t: tc.t,
          liveVert,
          deadVert: !liveVert,
          ...fail,
        },
      });
    }
  }
  return out;
}

// ------------------------------------------------------------ Hard rules

/**
 * Hard (weight 15): Forced corridor conflict — following a forced single-exit corridor out of an
 * open endpoint `ep` (type T) OR an unoriented Turncoat badge `tc` hits either a same-type
 * badge/endpoint after turning (with no opposite badge in between), an opposite badge straight
 * ahead before any turn exit, or a Turncoat badge whose straight exit is blocked.
 */
export function findTcColorCorridor(P, st) {
  if (!P.hasTurncoat) return [];
  const { N, ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const deg = computeDegOn(P, e);
  const info = analyzeTurncoatPaths(P, e);
  if (info.conflict) return [];
  const out = [];
  const seenEdge = new Set();

  // Trace 0-choice forced corridor from `u` along unknown edge `x0 = ed[u*4 + d0]`.
  // When `startTcIdx >= 0`, `u` is an unoriented Turncoat clue so its perpendicular edges are blocked if `x0 = E_ON`.
  const traceCorridor = (u, d0, x0, startType, startTcIdx, startCell, initTurned, epPathId, epSegCount, forbidE1, forbidE2) => {
    let cur = nb[u * 4 + d0];
    if (st.cell && st.cell[cur] === CELL_OFF) return null;
    let curDir = d0;
    let turned = initTurned;
    let steps = 1;
    const stamp = nextVisStamp(N);
    const vis = tcVisStampBuf;
    vis[u] = stamp;

    while (steps <= N) {
      if (cur === u) {
        if (startTcIdx >= 0 && steps >= 2) {
          if (curDir === d0) {
            // Looped straight back into `tc` from its opposite axial side with zero opposite badges!
            return { kind: 'corridorSame', otherIdx: startTcIdx, otherCell: u, otherT: startType, steps };
          }
          return { kind: 'corridorTurnClue', otherIdx: startTcIdx, otherCell: u, otherT: startType, steps };
        }
        return null;
      }
      if (vis[cur] === stamp) return null;
      vis[cur] = stamp;

      const ck = turncoatAtCell[cur];
      if (ck >= 0) {
        const ct = turncoat[ck].t;
        if (!turned && ct !== startType) {
          return { kind: 'corridorOpp', otherIdx: ck, otherCell: cur, otherT: ct, steps };
        }
        if (turned && ct === startType) {
          return { kind: 'corridorSame', otherIdx: ck, otherCell: cur, otherT: ct, steps };
        }
        if (turned && ct !== startType) return null; // safely reached opposite badge after turning
        // Same-type badge reached straight without turning: check existing ON edges before continuing straight
        if (deg[cur] >= 1) {
          const p0 = ed[cur * 4 + ((curDir + 1) & 3)];
          const p1 = ed[cur * 4 + ((curDir + 3) & 3)];
          if ((p0 >= 0 && e[p0] === E_ON) || (p1 >= 0 && e[p1] === E_ON)) {
            return { kind: 'corridorTurnClue', otherIdx: ck, otherCell: cur, otherT: ct, steps };
          }
          return null; // joins an already-drawn collinear shaft on `cur`
        }
        const nextE = ed[cur * 4 + curDir];
        if (nextE < 0 || nextE === forbidE1 || nextE === forbidE2 || isBlockedExit(P, st, cur, curDir)) {
          return { kind: 'corridorTurnClue', otherIdx: ck, otherCell: cur, otherT: ct, steps };
        }
        cur = nb[cur * 4 + curDir];
        steps++;
        continue;
      }

      const other = info.endpoints.get(cur);
      if (other) {
        if (other.lastType) {
          const straightInto = !turned && !other.turned && other.inDir === (curDir ^ 2);
          if (straightInto && other.lastType !== startType) {
            return { kind: 'corridorOpp', otherIdx: other.lastTcIdx, otherCell: other.lastCell, otherT: other.lastType, steps };
          }
          if (!straightInto && other.lastType === startType
            && (epPathId < 0 || other.pathId !== epPathId || epSegCount >= 2)) {
            return { kind: 'corridorSame', otherIdx: other.lastTcIdx, otherCell: other.lastCell, otherT: other.lastType, steps };
          }
          return null;
        }
      }

      if (deg[cur] === 1) {
        let nextOnD = -1;
        for (let dd = 0; dd < 4; dd++) {
          const y = ed[cur * 4 + dd];
          if (y >= 0 && e[y] === E_ON) { nextOnD = dd; break; }
        }
        if (nextOnD < 0) return null;
        if (nextOnD !== curDir) turned = true;
        curDir = nextOnD;
        cur = nb[cur * 4 + nextOnD];
        steps++;
        continue;
      }
      if (deg[cur] >= 2) return null;

      // deg[cur] === 0: only continue if there is a SINGLE forced onward exit!
      const backD = curDir ^ 2;
      let nextD = -1, openCnt = 0;
      for (let dd = 0; dd < 4; dd++) {
        if (dd === backD) continue;
        const y = ed[cur * 4 + dd];
        if (y === forbidE1 || y === forbidE2) continue;
        if (!isBlockedExit(P, st, cur, dd)) { nextD = dd; openCnt++; }
      }
      if (openCnt !== 1) return null;
      if (nextD !== curDir) turned = true;
      curDir = nextD;
      cur = nb[cur * 4 + nextD];
      steps++;
    }
    return null;
  };

  // 1. Open endpoints of drawn clued paths
  for (const ep of info.endpoints.values()) {
    if (!ep.lastType) continue;
    const u = ep.cell;
    const u4 = u * 4;
    for (let d0 = 0; d0 < 4; d0++) {
      const x0 = ed[u4 + d0];
      if (x0 < 0 || e[x0] !== E_UNKNOWN || seenEdge.has(x0)) continue;
      const conflict = traceCorridor(
        u, d0, x0, ep.lastType, -1, ep.lastCell,
        ep.turned || (d0 !== ep.inDir), ep.pathId, ep.cluedSegCount, -1, -1,
      );
      if (conflict && conflict.steps >= 2) {
        seenEdge.add(x0);
        out.push({
          sets: [['e', x0, E_OFF]],
          info: {
            tcIdx: ep.lastTcIdx,
            cell: ep.lastCell,
            t: ep.lastType,
            pivot: u,
            edge: x0,
            ...conflict,
          },
        });
      }
    }
  }

  // 2. Unoriented Turncoat badges (testing each incident unknown edge)
  for (let k = 0; k < turncoat.length; k++) {
    const tc = turncoat[k];
    if (deg[tc.cell] !== 0) continue;
    const c4 = tc.cell * 4;
    for (let d0 = 0; d0 < 4; d0++) {
      const x0 = ed[c4 + d0];
      if (x0 < 0 || e[x0] !== E_UNKNOWN || seenEdge.has(x0)) continue;
      const perp1 = ed[c4 + ((d0 + 1) & 3)];
      const perp2 = ed[c4 + ((d0 + 3) & 3)];
      const conflict = traceCorridor(
        tc.cell, d0, x0, tc.t, k, tc.cell,
        false, -1, 0, perp1, perp2,
      );
      if (conflict && conflict.steps >= 2) {
        seenEdge.add(x0);
        out.push({
          sets: [['e', x0, E_OFF]],
          info: {
            tcIdx: k,
            cell: tc.cell,
            t: tc.t,
            pivot: tc.cell,
            edge: x0,
            ...conflict,
          },
        });
      }
    }
  }
  return out;
}

/**
 * Hard (weight 19): Unoriented clue axis reachability — an unresolved Turncoat badge cannot run
 * along an axis (H or V) if either outgoing ray along that axis is completely cut off from every
 * opposite-type badge/endpoint (even after continuing straight through same-type badges and then
 * turning into the escape graph).
 */
export function findTcAxisColorReach(P, st) {
  if (!P.hasTurncoat) return [];
  const { N, ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const deg = computeDegOn(P, e);
  const info = analyzeTurncoatPaths(P, e);
  if (info.conflict) return [];
  const out = [];

  const sideCanReachOpp = (tc, dir, perpE1, perpE2) => {
    const T = tc.t;
    const oppT = T === 'A' ? 'B' : 'A';
    const stamp = nextVisStamp(N);
    const vis = tcVisStampBuf;
    const q = tcBfsQBuf;
    vis[tc.cell] = stamp;
    let qTail = 0;

    const tryTarget = (w) => {
      const wk = turncoatAtCell[w];
      if (wk >= 0 && turncoat[wk].t === oppT && deg[w] < 2) return true;
      const other = info.endpoints.get(w);
      if (other && other.lastType === oppT) return true;
      return false;
    };

    const isBarrier = (w) => {
      if (st.cell && st.cell[w] === CELL_OFF) return true;
      const wk = turncoatAtCell[w];
      if (wk >= 0 && turncoat[wk].t === T) return true;
      if (deg[w] >= 2) return true;
      const other = info.endpoints.get(w);
      if (other && other.lastType === T) return true;
      return false;
    };

    // Walk straight along `dir` from `tc.cell`, collecting post-turn BFS seeds at every non-clue vertex
    let cur = tc.cell;
    while (true) {
      const x = ed[cur * 4 + dir];
      if (x < 0 || e[x] === E_OFF) break;
      const v = nb[cur * 4 + dir];
      if (v === tc.cell || (st.cell && st.cell[v] === CELL_OFF) || deg[v] >= 2) break;
      const vk = turncoatAtCell[v];
      if (vk >= 0 && turncoat[vk].t !== T) break; // straight into opposite badge = mixedShaft

      const vep = info.endpoints.get(v);
      if (vep) {
        if (vep.lastType === oppT) {
          if (!vep.turned && vep.inDir === (dir ^ 2)) break; // collinear opposite shaft
          return true; // meets opposite-type path after a turn
        }
        if (vep.lastType === T) {
          if (!vep.turned && vep.inDir === (dir ^ 2)) return true; // joins existing straight same-type shaft
          break; // same-type after turn
        }
        // Unclued open path: can emerge at its far tip in the post-turn graph
        if (vis[vep.otherCell] !== stamp && !isBarrier(vep.otherCell)) {
          if (tryTarget(vep.otherCell)) return true;
          vis[vep.otherCell] = stamp;
          q[qTail++] = vep.otherCell;
        }
      }

      if (vk < 0 && deg[v] === 0) {
        for (const pd of [(dir + 1) & 3, (dir + 3) & 3]) {
          const px = ed[v * 4 + pd];
          if (px < 0 || px === perpE1 || px === perpE2 || e[px] !== E_UNKNOWN) continue;
          const w = nb[v * 4 + pd];
          if (vis[w] === stamp) continue;
          if (tryTarget(w)) return true;
          if (isBarrier(w)) continue;
          vis[w] = stamp;
          q[qTail++] = w;
          const wEp = info.endpoints.get(w);
          if (wEp && !wEp.lastType && vis[wEp.otherCell] !== stamp) {
            if (tryTarget(wEp.otherCell)) return true;
            if (!isBarrier(wEp.otherCell)) {
              vis[wEp.otherCell] = stamp;
              q[qTail++] = wEp.otherCell;
            }
          }
        }
      }

      cur = v;
    }

    let qi = 0;
    while (qi < qTail) {
      const u = q[qi++];
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || x === perpE1 || x === perpE2 || e[x] !== E_UNKNOWN) continue;
        const w = nb[u4 + d];
        if (vis[w] === stamp) continue;
        if (tryTarget(w)) return true;
        if (isBarrier(w)) continue;
        vis[w] = stamp;
        q[qTail++] = w;
        const wEp = info.endpoints.get(w);
        if (wEp && !wEp.lastType && vis[wEp.otherCell] !== stamp) {
          if (tryTarget(wEp.otherCell)) return true;
          if (!isBarrier(wEp.otherCell)) {
            vis[wEp.otherCell] = stamp;
            q[qTail++] = wEp.otherCell;
          }
        }
      }
    }
    return false;
  };

  for (let k = 0; k < turncoat.length; k++) {
    const tc = turncoat[k];
    if (deg[tc.cell] !== 0) continue;
    const c4 = tc.cell * 4;
    const e0 = ed[c4], e1 = ed[c4 + 1], e2 = ed[c4 + 2], e3 = ed[c4 + 3];
    if (e0 < 0 || e1 < 0 || e2 < 0 || e3 < 0) continue;
    if (e[e0] === E_OFF || e[e1] === E_OFF || e[e2] === E_OFF || e[e3] === E_OFF) continue;

    const vOk = sideCanReachOpp(tc, 0, e1, e3) && sideCanReachOpp(tc, 2, e1, e3);
    const hOk = sideCanReachOpp(tc, 1, e0, e2) && sideCanReachOpp(tc, 3, e0, e2);
    if (vOk === hOk) continue;

    const liveVert = vOk;
    const [d1, d2] = liveVert ? [0, 2] : [1, 3];
    const [p0, p1] = liveVert ? [1, 3] : [0, 2];
    const sets = [];
    pushUniqueSet(sets, e, ed[c4 + d1], E_ON);
    pushUniqueSet(sets, e, ed[c4 + d2], E_ON);
    pushUniqueSet(sets, e, ed[c4 + p0], E_OFF);
    pushUniqueSet(sets, e, ed[c4 + p1], E_OFF);
    if (sets.length) {
      out.push({
        sets,
        info: { tcIdx: k, cell: tc.cell, t: tc.t, liveVert, deadVert: !liveVert },
      });
    }
  }
  return out;
}

/**
 * Hard (weight 20): Color reachability & mandatory bridge — once an open path has turned off
 * a clued segment of type T, it MUST reach some opposite-type badge/endpoint before touching
 * any same-type badge/endpoint:
 *   - `deadBranch`: an exit leading into a pocket with zero reachable opposite-type targets -> E_OFF.
 *   - `mustBridge`: a single bridge edge whose removal cuts off an already-turned tip from all opposite-type targets -> E_ON.
 */
export function findTcColorReach(P, st) {
  if (!P.hasTurncoat) return [];
  const { N, numEdges, ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const deg = computeDegOn(P, e);
  const info = analyzeTurncoatPaths(P, e);
  if (info.conflict) return [];
  const out = [];
  const seenEdge = new Set();

  // Check if `startCell` can reach any opposite-type target (`oppT`) in the relaxed Turncoat escape graph
  // without passing through `forbidCell` or `forbidEdge`, and optionally record the BFS edge set used.
  const canReachOpp = (startCell, T, epPathId, epSegCount, forbidCell, forbidEdge, recordPathEdges) => {
    const oppT = T === 'A' ? 'B' : 'A';
    const stamp = nextVisStamp(N);
    const vis = tcVisStampBuf;
    const parent = recordPathEdges ? tcBfsParentBuf : null;
    const parentEdge = recordPathEdges ? tcBfsParentEdgeBuf : null;
    const q = tcBfsQBuf;
    let qTail = 0;
    if (forbidCell >= 0) vis[forbidCell] = stamp;

    const tryTarget = (w) => {
      const wk = turncoatAtCell[w];
      if (wk >= 0 && turncoat[wk].t === oppT && deg[w] < 2) return true;
      const other = info.endpoints.get(w);
      if (other && other.lastType === oppT) {
        if (other.pathId !== epPathId || epSegCount >= 2) return true;
      }
      return false;
    };

    const isBarrier = (w) => {
      if (st.cell && st.cell[w] === CELL_OFF) return true;
      const wk = turncoatAtCell[w];
      if (wk >= 0 && turncoat[wk].t === T) return true;
      if (deg[w] >= 2) return true;
      const other = info.endpoints.get(w);
      if (other && other.lastType === T) return true;
      return false;
    };

    // Check if startCell itself is already a target or barrier
    if (forbidCell >= 0 && startCell !== forbidCell) {
      if (tryTarget(startCell)) return true;
      if (isBarrier(startCell)) return false;
    }

    vis[startCell] = stamp;
    if (parent) { parent[startCell] = -1; parentEdge[startCell] = -1; }
    q[qTail++] = startCell;
    // If startCell is an unclued open-path tip (not forbidCell), we can emerge at its far tip too
    if (forbidCell >= 0 && startCell !== forbidCell) {
      const stEp = info.endpoints.get(startCell);
      if (stEp && !stEp.lastType && vis[stEp.otherCell] !== stamp) {
        vis[stEp.otherCell] = stamp;
        if (parent) { parent[stEp.otherCell] = startCell; parentEdge[stEp.otherCell] = -1; }
        q[qTail++] = stEp.otherCell;
      }
    }

    let qi = 0;
    while (qi < qTail) {
      const u = q[qi++];
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || x === forbidEdge || e[x] !== E_UNKNOWN) continue;
        const w = nb[u4 + d];
        if (vis[w] === stamp) continue;
        if (tryTarget(w)) {
          if (recordPathEdges) {
            recordPathEdges.push(x);
            let cur = u;
            while (cur !== startCell && cur >= 0) {
              if (parentEdge[cur] >= 0) recordPathEdges.push(parentEdge[cur]);
              cur = parent[cur];
            }
          }
          return true;
        }
        if (isBarrier(w)) continue;
        vis[w] = stamp;
        if (parent) { parent[w] = u; parentEdge[w] = x; }
        q[qTail++] = w;
        const wEp = info.endpoints.get(w);
        if (wEp && !wEp.lastType && vis[wEp.otherCell] !== stamp) {
          vis[wEp.otherCell] = stamp;
          if (parent) { parent[wEp.otherCell] = w; parentEdge[wEp.otherCell] = -1; }
          q[qTail++] = wEp.otherCell;
        }
      }
    }
    return false;
  };

  for (const ep of info.endpoints.values()) {
    if (!ep.lastType) continue;
    const u = ep.cell;
    const u4 = u * 4;
    const T = ep.lastType;

    // 1. Dead branch: any turning exit (or any exit if already turned) that cannot reach any opposite badge
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN || seenEdge.has(x)) continue;
      if (!ep.turned && d === ep.inDir) continue;
      const w = nb[u4 + d];
      if (st.cell && st.cell[w] === CELL_OFF) continue;
      // Skip immediate 1-step barriers already handled by tcNoSameTurn
      const wk = turncoatAtCell[w];
      if (wk >= 0 && turncoat[wk].t === T) continue;
      const wEp = info.endpoints.get(w);
      if (wEp && wEp.lastType === T) continue;
      if (!canReachOpp(w, T, ep.pathId, ep.cluedSegCount, u, -1, null)) {
        seenEdge.add(x);
        out.push({
          sets: [['e', x, E_OFF]],
          info: { mode: 'deadBranch', tcIdx: ep.lastTcIdx, cell: ep.lastCell, t: T, pivot: u, edge: x },
        });
      }
    }

    // 2. Mandatory bridge: if ep has already turned, find any unknown edge whose removal disconnects ep from all oppT
    if (ep.turned) {
      const pathEdges = [];
      if (canReachOpp(u, T, ep.pathId, ep.cluedSegCount, -1, -1, pathEdges)) {
        for (let pi = 0; pi < pathEdges.length; pi++) {
          const bx = pathEdges[pi];
          if (bx < 0 || bx >= numEdges || e[bx] !== E_UNKNOWN || seenEdge.has(bx)) continue;
          if (!canReachOpp(u, T, ep.pathId, ep.cluedSegCount, -1, bx, null)) {
            seenEdge.add(bx);
            out.push({
              sets: [['e', bx, E_ON]],
              info: { mode: 'mustBridge', tcIdx: ep.lastTcIdx, cell: ep.lastCell, t: T, pivot: u, edge: bx },
            });
          }
        }
      }
    }
  }
  return out;
}

// ------------------------------------------------------------ Fast lookahead helpers for js/imagine.js

export function findEasyTurncoatStep(P, st, tryEmit) {
  const fns = [
    ['tcBorder', findTcBorder],
    ['tcAdjOpposite', findTcAdjOpposite],
    ['tcStraight', findTcStraight],
    ['tcOppositeBlocker', findTcOppositeBlocker],
  ];
  for (let i = 0; i < fns.length; i++) {
    const [id, fn] = fns[i];
    const hits = fn(P, st);
    for (let h = 0; h < hits.length; h++) {
      const em = tryEmit(id, hits[h].sets, hits[h].info);
      if (em) return em;
    }
  }
  return null;
}

export function findMediumTurncoatStep(P, st, tryEmit) {
  const fns = [
    ['tcNoSameTurn', findTcNoSameTurn],
    ['tcSameAdjBridge', findTcSameAdjBridge],
    ['tcOneSidedAxis', findTcOneSidedAxis],
  ];
  for (let i = 0; i < fns.length; i++) {
    const [id, fn] = fns[i];
    const hits = fn(P, st);
    for (let h = 0; h < hits.length; h++) {
      const em = tryEmit(id, hits[h].sets, hits[h].info);
      if (em) return em;
    }
  }
  return null;
}

// ------------------------------------------------------------ Rule table

export const TURNCOAT_RULES = [
  { id: 'tcBorder', tier: 'Beginner', weight: 3, turncoatOnly: true, label: 'a Turncoat badge on the board edge must run straight along the border', find: findTcBorder },
  { id: 'tcAdjOpposite', tier: 'Beginner', weight: 4, turncoatOnly: true, label: 'adjacent circle and diamond badges cannot share a straight segment, forcing both perpendicular', find: findTcAdjOpposite },
  { id: 'tcStraight', tier: 'Beginner', weight: 4, turncoatOnly: true, label: 'a Turncoat badge with one edge drawn or one axis blocked must go straight along the open axis', find: findTcStraight },
  { id: 'tcOppositeBlocker', tier: 'Beginner', weight: 5, turncoatOnly: true, label: 'an active straight run through a Turncoat badge cannot extend straight into an opposite badge ahead', find: findTcOppositeBlocker },
  { id: 'tcNoSameTurn', tier: 'Medium', weight: 9, turncoatOnly: true, label: 'after turning off a Turncoat segment, the path cannot enter a same-type badge or same-type open end without passing the other type first', find: findTcNoSameTurn },
  { id: 'tcSameAdjBridge', tier: 'Medium', weight: 10, turncoatOnly: true, label: 'adjacent same-type badges must share a straight segment when running parallel would force an immediate U-turn between them', find: findTcSameAdjBridge },
  { id: 'tcOneSidedAxis', tier: 'Medium', weight: 12, turncoatOnly: true, label: 'a Turncoat badge whose horizontal or vertical axis immediately hits a mixed shaft or same-type turn must run along the other axis', find: findTcOneSidedAxis },
  { id: 'tcColorCorridor', tier: 'Hard', weight: 15, turncoatOnly: true, label: 'a forced corridor leaving a Turncoat badge or segment cannot dead-end into a same-type badge after turning or an opposite badge straight ahead', find: findTcColorCorridor },
  { id: 'tcAxisColorReach', tier: 'Hard', weight: 19, turncoatOnly: true, label: 'an unoriented Turncoat badge cannot run along an axis whose straight run is sealed off from every opposite-type badge', find: findTcAxisColorReach },
  { id: 'tcColorReach', tier: 'Hard', weight: 20, turncoatOnly: true, label: 'a path that has turned off a Turncoat badge must be able to reach an opposite-type badge before hitting another badge of the same type', find: findTcColorReach },
];

// ------------------------------------------------------------ Chain step descriptions & Hint explainers

function describeTurncoatChainStep(P, step, { cellName, edgeName }) {
  const { rule, info } = step;
  if (!info || info.cell === undefined) return null;
  const loc = cellName(P, info.cell);
  const lbl = tcLabel(info.t);
  switch (rule) {
    case 'tcBorder':
      return `the border ${lbl} at ${loc} runs ${axisWord(info.isVert)}`;
    case 'tcAdjOpposite':
      return `adjacent ${lbl} ${loc} and ${tcLabel(info.otherT)} ${cellName(P, info.otherCell)} both run ${axisWord(info.perpVert)}`;
    case 'tcStraight':
      return `the ${lbl} at ${loc} continues straight ${axisWord(info.isVert)}`;
    case 'tcOppositeBlocker':
      return `the ${lbl} run from ${loc} stops before ${tcLabel(info.otherT)} ${cellName(P, info.otherCell)}`;
    case 'tcNoSameTurn':
      return `the path from ${lbl} ${loc} cannot join ${tcLabel(info.otherT)} ${cellName(P, info.otherCell)} at ${edgeName(P, info.edge)}`;
    case 'tcSameAdjBridge':
      return `adjacent ${lbl}s ${loc} and ${cellName(P, info.otherCell)} must connect across ${edgeName(P, info.edge)} to avoid a U-turn`;
    case 'tcOneSidedAxis':
      return `the ${lbl} at ${loc} cannot run ${axisWord(info.deadVert)}, so it runs ${axisWord(info.liveVert)}`;
    case 'tcColorCorridor':
      return `the forced corridor from ${lbl} ${loc} via ${edgeName(P, info.edge)} hits ${tcLabel(info.otherT)} ${cellName(P, info.otherCell)}`;
    case 'tcAxisColorReach':
      return `the ${lbl} at ${loc} must run ${axisWord(info.liveVert)} so both ends can reach a ${tcOppLabel(info.t)}`;
    case 'tcColorReach':
      return `the path from ${lbl} ${loc} needs a ${tcOppLabel(info.t)}, forcing ${edgeName(P, info.edge)}`;
    default:
      return null;
  }
}

function explainTurncoatStep(P, { rule, info, targets }, { cellName, describeMarks, roles, nudgeRoles }) {
  if (!info || info.cell === undefined) return null;
  const loc = cellName(P, info.cell);
  const lbl = tcLabel(info.t);
  const opp = tcOppLabel(info.t);
  if (roles) roles.clue.push(info.cell);
  if (nudgeRoles) nudgeRoles.clue.push(info.cell);

  switch (rule) {
    case 'tcBorder':
      return {
        nudge: `Look at the border ${lbl} at ${loc}.`,
        text: `The ${lbl} at ${loc} sits on the edge of the board, so the loop must pass straight ${axisWord(info.isVert)} through it: ${describeMarks(P, targets)}.`,
      };
    case 'tcAdjOpposite': {
      const otherLoc = cellName(P, info.otherCell);
      if (roles) roles.clue.push(info.otherCell);
      if (nudgeRoles) nudgeRoles.clue.push(info.otherCell);
      return {
        nudge: `Look at the adjacent ${lbl} at ${loc} and ${tcLabel(info.otherT)} at ${otherLoc}.`,
        text: `The ${lbl} at ${loc} and ${tcLabel(info.otherT)} at ${otherLoc} cannot share a straight segment, so both must run straight ${axisWord(info.perpVert)}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'tcStraight': {
      const why = info.mode === 'continue'
        ? `already has a segment entering it, so it must continue straight ${axisWord(info.isVert)}`
        : `is blocked on the ${axisAdj(!info.isVert)} axis, so it must run straight ${axisWord(info.isVert)}`;
      return {
        nudge: `Look at the ${lbl} at ${loc}.`,
        text: `The ${lbl} at ${loc} ${why}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'tcOppositeBlocker': {
      const otherLoc = cellName(P, info.otherCell);
      if (roles) { roles.focus.push(info.otherCell); nudgeRoles?.focus.push(info.otherCell); }
      return {
        nudge: `Trace the straight run from ${loc} toward the ${tcLabel(info.otherT)} at ${otherLoc}.`,
        text: `The straight run through the ${lbl} at ${loc} cannot enter the opposite ${tcLabel(info.otherT)} at ${otherLoc}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'tcNoSameTurn': {
      const otherLoc = cellName(P, info.otherCell);
      if (roles) {
        if (info.otherCell >= 0) roles.focus.push(info.otherCell);
        if (info.pivot >= 0) roles.focus.push(info.pivot);
        if (nudgeRoles) {
          if (info.otherCell >= 0) nudgeRoles.focus.push(info.otherCell);
          if (info.pivot >= 0) nudgeRoles.focus.push(info.pivot);
        }
      }
      if (info.mode === 'collinearOpp') {
        return {
          nudge: `Trace the straight runs from ${lbl} ${loc} and ${tcLabel(info.otherT)} ${otherLoc}.`,
          text: `The straight run from ${lbl} ${loc} cannot merge straight into the opposite ${tcLabel(info.otherT)} shaft from ${otherLoc}: ${describeMarks(P, targets)}.`,
        };
      }
      if (info.mode === 'enterSameBadge') {
        return {
          nudge: `Check where the path leaving ${lbl} ${loc} would turn at ${cellName(P, info.pivot)}.`,
          text: `After turning off ${lbl} ${loc}, the path cannot enter another ${lbl} at ${otherLoc} without passing a ${opp} first: ${describeMarks(P, targets)}.`,
        };
      }
      return {
        nudge: `Check the two open ends coming from ${lbl} ${loc} and ${lbl} ${otherLoc}.`,
        text: `Joining those ends at ${cellName(P, info.pivot)} would connect ${lbl} ${loc} directly to ${lbl} ${otherLoc} around a turn with no ${opp} in between: ${describeMarks(P, targets)}.`,
      };
    }
    case 'tcSameAdjBridge': {
      const otherLoc = cellName(P, info.otherCell);
      const pLoc = cellName(P, info.pivot);
      if (roles) {
        roles.clue.push(info.otherCell);
        roles.focus.push(info.pivot);
        if (nudgeRoles) { nudgeRoles.clue.push(info.otherCell); nudgeRoles.focus.push(info.pivot); }
      }
      return {
        nudge: `Check what happens if the adjacent ${lbl}s at ${loc} and ${otherLoc} both run ${axisWord(info.perpVert)}.`,
        text: `If the ${lbl}s at ${loc} and ${otherLoc} did not share this segment, both would run ${axisWord(info.perpVert)} and link around a U-turn through ${pLoc} with no ${opp} in between: ${describeMarks(P, targets)}.`,
      };
    }
    case 'tcOneSidedAxis': {
      if (roles) {
        if (info.otherCell >= 0) roles.focus.push(info.otherCell);
        if (info.pivot >= 0) roles.focus.push(info.pivot);
        if (nudgeRoles && info.otherCell >= 0) nudgeRoles.focus.push(info.otherCell);
      }
      let why;
      if (info.reason === 'hitOpp' || info.reason === 'hitOppShaft' || info.reason === 'forcedOpp') {
        why = `running ${axisWord(info.deadVert)} forces it straight into the opposite ${tcLabel(info.otherT)} at ${cellName(P, info.otherCell)}`;
      } else if (info.reason === 'hitSameTurn' || info.reason === 'forcedSameTurn') {
        why = `running ${axisWord(info.deadVert)} connects around a turn directly to ${lbl} ${cellName(P, info.otherCell)} with no ${opp} in between`;
      } else {
        why = `running ${axisWord(info.deadVert)} hits a dead end at ${cellName(P, info.pivot)}`;
      }
      return {
        nudge: `Test whether the ${lbl} at ${loc} can still run ${axisWord(info.deadVert)}.`,
        text: `At the ${lbl} at ${loc}, ${why}, so the loop must run straight ${axisWord(info.liveVert)}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'tcColorCorridor': {
      const otherLoc = cellName(P, info.otherCell);
      if (roles) {
        roles.focus.push(info.pivot, info.otherCell);
        nudgeRoles?.focus.push(info.pivot, info.otherCell);
      }
      let why;
      if (info.kind === 'corridorOpp') {
        why = `forces the straight run directly into the opposite ${tcLabel(info.otherT)} at ${otherLoc}`;
      } else if (info.kind === 'corridorTurnClue') {
        why = `forces a trail into ${tcLabel(info.otherT)} ${otherLoc} with no straight exit left`;
      } else if (info.otherCell === info.cell) {
        why = `loops straight back to ${lbl} ${loc} without passing any ${opp}`;
      } else {
        why = `forces a corridor straight into another ${lbl} at ${otherLoc} after turning, with no ${opp} in between`;
      }
      const startPhrase = info.pivot === info.cell
        ? `Leaving ${lbl} ${loc}`
        : `Leaving ${cellName(P, info.pivot)} from ${lbl} ${loc}`;
      return {
        nudge: `Trace the forced corridor ${startPhrase.toLowerCase()}.`,
        text: `${startPhrase} ${why}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'tcAxisColorReach': {
      return {
        nudge: `Check whether running ${axisWord(info.deadVert)} through ${lbl} ${loc} lets both ends reach a ${opp}.`,
        text: `If ${lbl} ${loc} ran ${axisWord(info.deadVert)}, one end would be sealed off from every ${opp} (without passing another ${lbl} around a turn first), so it must run ${axisWord(info.liveVert)}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'tcColorReach': {
      const pLoc = cellName(P, info.pivot);
      if (roles) {
        roles.focus.push(info.pivot);
        nudgeRoles?.focus.push(info.pivot);
      }
      if (info.mode === 'deadBranch') {
        return {
          nudge: `Check whether the open end at ${pLoc} (leaving ${lbl} ${loc}) can reach any ${opp} that way.`,
          text: `After turning off ${lbl} ${loc}, the path at ${pLoc} must reach a ${opp} before hitting another ${lbl} — that branch is sealed off from every ${opp}: ${describeMarks(P, targets)}.`,
        };
      }
      return {
        nudge: `Look for the only way the open end at ${pLoc} (leaving ${lbl} ${loc}) can reach a ${opp}.`,
        text: `After turning off ${lbl} ${loc}, every route from ${pLoc} to any ${opp} (without hitting a ${lbl} first) must cross this bridge: ${describeMarks(P, targets)}.`,
      };
    }
    default:
      return null;
  }
}

export const turncoatRules = {
  rules: TURNCOAT_RULES,
  explain: explainTurncoatStep,
  describeChainStep: describeTurncoatChainStep,
  vertexParity(P) {
    if (!P.hasTurncoat) return null;
    const straight = P.turncoat.map((tc) => ({
      cell: tc.cell,
      r: tc.r,
      c: tc.c,
      reason: { kind: 'tcStraightDiag', cell: tc.cell, t: tc.t },
    }));
    return { straight, turn: [], diagPairs: [] };
  },
  describeParityLink(P, reason, dst, col, { cellName }) {
    if (reason.kind === 'tcStraightDiag') {
      return `flipping diagonally across the ${tcLabel(reason.t)} at ${cellName(P, reason.cell)} (which must go straight) makes ${dst} ${col}`;
    }
    return null;
  },
  faceParityCopy(P, clueCells, edgeStr) {
    if (!P.hasTurncoat || !clueCells.some((c) => P.turncoatAtCell[c] >= 0)) return null;
    return {
      heading: 'Turncoat shading',
      nudge: `Look at ${edgeStr} and the highlighted Turncoat badge — squares diagonally across a straight-through badge lie on opposite sides of the loop.`,
    };
  },
  describeCloseTarget(P, info, { cellName }) {
    const tc = info.tcIdx !== undefined && info.tcIdx >= 0 && P.turncoat ? P.turncoat[info.tcIdx] : null;
    if (!tc) return null;
    return { label: `the ${tcLabel(tc.t)} at ${cellName(P, tc.cell)}`, cells: [tc.cell] };
  },
  describeBroke(P, broke, { cellName }) {
    if (broke.kind !== 'turncoat') return null;
    const tc = P.turncoat && P.turncoat[broke.tcIdx];
    const cell = tc ? tc.cell : broke.cell;
    const t = tc ? tc.t : broke.t;
    const lbl = tcLabel(t);
    if (broke.reason === 'mixedShaft' && broke.otherCell >= 0) {
      return {
        text: `the ${lbl} at ${cellName(P, cell)} and ${tcOppLabel(t)} at ${cellName(P, broke.otherCell)} end up on the same straight segment`,
        cells: [cell, broke.otherCell],
        area: [],
      };
    }
    if (broke.reason === 'sameTurn' && broke.otherCell >= 0) {
      return {
        text: `the ${lbl} at ${cellName(P, cell)} connects around a turn directly to ${lbl} ${cellName(P, broke.otherCell)} with no ${tcOppLabel(t)} in between`,
        cells: [cell, broke.otherCell],
        area: [],
      };
    }
    return {
      text: `the ${lbl} at ${cellName(P, cell)} has no valid straight axis left`,
      cells: [cell],
      area: [],
    };
  },
};
