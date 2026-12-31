// Turncoat constraint module (pure logic & display, no DOM).
//
// Rules (original single-loop genre on grid intersections):
//   - Single non-crossing closed loop along grid lines.
//   - Each clue sits on a grid intersection `(r, c)`:
//       * Circle (`t: 'A'`, CSV `r:c:TCA`) — indigo circle badge
//       * Diamond (`t: 'B'`, CSV `r:c:TCB`) — amber/gold diamond badge
//   - The loop must visit every Turncoat badge and pass STRAIGHT through it (N–S or E–W;
//     never turning at the badge and never skipping it).
//   - Following the closed loop from one badge to the next:
//       * Same type ('A' -> 'A' or 'B' -> 'B'): must lie on the SAME maximal straight segment
//         (zero turns in between — straight shot).
//       * Opposite type ('A' -> 'B' or 'B' -> 'A'): must have AT LEAST ONE 90° turn in between
//         (no straight segment may contain both types).
//   - Equivalently: every maximal straight segment is monochrome (contains at most one type),
//     and consecutive clued maximal straight segments along the loop strictly alternate A -> B -> A -> B...
//     (unclued turns and unclued straight segments in between are allowed).
//   - Both Circle and Diamond badges may sit on non-corner board edges (must run straight along the border).
//   - No Turncoat badge may sit on a board corner or void cell.

import { E_UNKNOWN, E_ON, E_OFF, BLACK } from '../constants.js';
import {
  PERP_DIRS, buildVertexRays, buildEdgeWakeCSR,
} from './_segment_rays.js';

/** True if edge `x` is in any Turncoat clue's local watch neighborhood (used for lookahead frontier). */
export function isTurncoatEdge(P, x) {
  return Boolean(P.hasTurncoat && P._etcOff && P._etcOff[x] < P._etcOff[x + 1]);
}

/** Attach compiled Turncoat structures to `compiled` (called from `compile()` in `js/logic.js`). */
export function compileTurncoat(compiled, raw) {
  const { N, rows, cols, numEdges, isVoid } = compiled;
  const rawList = raw.turncoat || [];
  const list = [];
  const atCell = new Int32Array(N).fill(-1);
  const maxSteps = Math.max(rows, cols);
  let impossible = false;

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (item.r < 0 || item.r >= rows || item.c < 0 || item.c >= cols) {
      throw new Error(`Turncoat clue out of bounds at (${item.r},${item.c})`);
    }
    if (item.t !== 'A' && item.t !== 'B') {
      throw new Error(`Invalid Turncoat type "${item.t}" at (${item.r},${item.c})`);
    }
    const cell = item.r * cols + item.c;
    if (isVoid[cell]) throw new Error(`Turncoat clue on void cell (${item.r},${item.c})`);
    if (atCell[cell] >= 0) throw new Error(`Duplicate Turncoat clue at (${item.r},${item.c})`);

    const { rayE, rayV } = buildVertexRays(compiled, cell, maxSteps);
    const hasV = rayE[0].length > 0 && rayE[2].length > 0;
    const hasH = rayE[1].length > 0 && rayE[3].length > 0;
    if (!hasV && !hasH) impossible = true;
    if (compiled.clue && compiled.clue[cell] === BLACK) impossible = true;

    atCell[cell] = list.length;
    list.push({
      r: item.r,
      c: item.c,
      t: item.t,
      cell,
      rayE,
      rayV,
      watchEdges: [],
    });
  }

  compiled.turncoat = list;
  compiled.hasTurncoat = list.length > 0;
  compiled.turncoatAtCell = atCell;

  for (let k = 0; k < list.length; k++) {
    const tc = list[k];
    const watchSet = new Set();
    for (let d = 0; d < 4; d++) {
      const re = tc.rayE[d], rv = tc.rayV[d];
      for (let s = 0; s < re.length; s++) {
        watchSet.add(re[s]);
        const nxt = rv[s + 1];
        const nk = atCell[nxt];
        if (nk >= 0 && list[nk].t !== tc.t) break;
      }
    }
    // Also watch edges immediately adjacent to the 4 neighbors of the badge
    for (let d = 0; d < 4; d++) {
      if (tc.rayV[d].length > 1) {
        const u = tc.rayV[d][1];
        for (let dd = 0; dd < 4; dd++) {
          const ex = compiled.ed[u * 4 + dd];
          if (ex >= 0) watchSet.add(ex);
        }
      }
    }
    tc.watchEdges = Int32Array.from(watchSet);
  }

  compiled.turncoatImpossible = impossible;
  if (list.length > 0) {
    const { off, data } = buildEdgeWakeCSR(numEdges, compiled.edgeA, list);
    compiled._etcOff = off;
    compiled._etcData = data;
  } else {
    compiled._etcOff = null;
    compiled._etcData = null;
  }
}

function serializeTurncoat(p, parts) {
  for (const s of p.turncoat || []) parts.push(`${s.r}:${s.c}:TC${s.t}`);
}

function parseTurncoatToken(r, c, tag, acc) {
  if (tag !== 'TCA' && tag !== 'TCB') return false;
  acc.turncoat.push({ r, c, t: tag[2] });
  return true;
}

function symmetryTurncoat(p, swap, flipR, flipC) {
  const list = p.turncoat || [];
  if (!list.length) return '';
  const R = swap ? p.cols : p.rows;
  const C = swap ? p.rows : p.cols;
  return '|TC:' + list.map((s) => {
    let r = s.r, c = s.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    return [r * C + c, `${r}:${c}:${s.t}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

function rotateTurncoatCW(P) {
  const R = P.rows;
  return (P.turncoat || []).map((s) => ({ r: s.c, c: R - 1 - s.r, t: s.t }));
}

// Reusable scratch buffers for zero-allocation Turncoat path/cycle scanning inside `solve()` / `imagine.js`.
let tcDegBuf = new Uint8Array(0);
let tcVisEBuf = new Uint8Array(0);
let tcEpStampBuf = new Int32Array(0);
let tcEpStamp = 0;
let tcEpTypeBuf = new Uint8Array(0);     // 0 = none, 1 = 'A', 2 = 'B'
let tcEpTurnedBuf = new Uint8Array(0);   // 0 | 1
let tcEpInDirBuf = new Int8Array(0);
let tcEpPathIdBuf = new Int32Array(0);
let tcEpSegCntBuf = new Int16Array(0);
let tcEpLastIdxBuf = new Int32Array(0);
let tcEpLastCellBuf = new Int32Array(0);
let tcEpOtherCellBuf = new Int32Array(0);
let tcEpListBuf = new Int32Array(0);

function ensureTcScanScratch(N, numEdges) {
  if (tcDegBuf.length < N) {
    tcDegBuf = new Uint8Array(N);
    tcEpStampBuf = new Int32Array(N);
    tcEpTypeBuf = new Uint8Array(N);
    tcEpTurnedBuf = new Uint8Array(N);
    tcEpInDirBuf = new Int8Array(N);
    tcEpPathIdBuf = new Int32Array(N);
    tcEpSegCntBuf = new Int16Array(N);
    tcEpLastIdxBuf = new Int32Array(N);
    tcEpLastCellBuf = new Int32Array(N);
    tcEpOtherCellBuf = new Int32Array(N);
    tcEpListBuf = new Int32Array(N);
  }
  if (tcVisEBuf.length < numEdges) tcVisEBuf = new Uint8Array(numEdges);
}

/**
 * Zero-allocation fast Turncoat path/cycle scanner for `propagateTurncoatGlobal`, `turncoatContradiction`,
 * and `firstUnsatisfiedTurncoat`.
 * Writes active deg-1 endpoint records into module-level `tcEp*Buf` arrays keyed by `tcEpStamp`.
 */
function scanTurncoatFast(P, e, needEndpoints = true) {
  const { N, numEdges, ed, nb, edgeA, edgeB, turncoat, turncoatAtCell } = P;
  ensureTcScanScratch(N, numEdges);
  const deg = tcDegBuf;
  const visE = tcVisEBuf;
  deg.fill(0, 0, N);
  visE.fill(0, 0, numEdges);

  // Compute vertex ON-degree in one sparse edge scan
  for (let x = 0; x < numEdges; x++) {
    if (e[x] === E_ON) {
      deg[edgeA[x]]++;
      deg[edgeB[x]]++;
    }
  }

  // 1. Local straight-through validity at every clue
  const tcLen = turncoat.length;
  for (let k = 0; k < tcLen; k++) {
    const tc = turncoat[k];
    const u = tc.cell;
    const dOn = deg[u];
    if (dOn > 2) {
      return { conflict: { kind: 'turnOnClue', tcIdx: k, otherIdx: -1, cell: u, otherCell: -1, t: tc.t }, epCount: 0, cycleCount: 0, cycleClues: 0 };
    }
    if (dOn === 2) {
      const c4 = u * 4;
      const on0 = ed[c4] >= 0 && e[ed[c4]] === E_ON;
      const on2 = ed[c4 + 2] >= 0 && e[ed[c4 + 2]] === E_ON;
      const on1 = ed[c4 + 1] >= 0 && e[ed[c4 + 1]] === E_ON;
      const on3 = ed[c4 + 3] >= 0 && e[ed[c4 + 3]] === E_ON;
      if (!((on0 && on2) || (on1 && on3))) {
        return { conflict: { kind: 'turnOnClue', tcIdx: k, otherIdx: -1, cell: u, otherCell: -1, t: tc.t }, epCount: 0, cycleCount: 0, cycleClues: 0 };
      }
    }
  }

  if (++tcEpStamp === 0x7fffffff) { tcEpStampBuf.fill(0); tcEpStamp = 1; }
  const stamp = tcEpStamp;
  let epCount = 0;
  let nextPathId = 0;
  let cycleCount = 0;
  let cycleClues = 0;

  const traceComponent = (startU, startD, isCycle) => {
    let cur = startU;
    let dir = startD;
    let segIdx = 0;
    let segType = 0;       // 0 = none, 1 = 'A', 2 = 'B'
    let segFirstIdx = -1;
    let segLastIdx = -1;
    let firstCluedType = 0;
    let firstCluedSegIdx = -1;
    let firstCluedFirstIdx = -1;
    let lastCluedType = 0;
    let lastCluedSegIdx = -1;
    let lastCluedLastIdx = -1;
    let cluedSegCount = 0;
    let cluesInComp = 0;

    const addClue = (u) => {
      const k = turncoatAtCell[u];
      if (k < 0 || k === segLastIdx) return null;
      const tCode = turncoat[k].t === 'A' ? 1 : 2;
      if (segType !== 0 && segType !== tCode) {
        return {
          kind: 'mixedShaft',
          tcIdx: segFirstIdx,
          otherIdx: k,
          cell: turncoat[segFirstIdx].cell,
          otherCell: u,
          t: segType === 1 ? 'A' : 'B',
        };
      }
      if (segType === 0) {
        segType = tCode;
        segFirstIdx = k;
      }
      segLastIdx = k;
      cluesInComp++;
      return null;
    };

    const finishSeg = () => {
      if (segType !== 0) {
        if (lastCluedType !== 0 && lastCluedType === segType) {
          return {
            kind: 'sameTurn',
            tcIdx: lastCluedLastIdx,
            otherIdx: segFirstIdx,
            cell: turncoat[lastCluedLastIdx].cell,
            otherCell: turncoat[segFirstIdx].cell,
            t: segType === 1 ? 'A' : 'B',
          };
        }
        if (firstCluedType === 0) {
          firstCluedType = segType;
          firstCluedSegIdx = segIdx;
          firstCluedFirstIdx = segFirstIdx;
        }
        lastCluedType = segType;
        lastCluedSegIdx = segIdx;
        lastCluedLastIdx = segLastIdx;
        cluedSegCount++;
      }
      return null;
    };

    if (!isCycle) {
      const c = addClue(cur);
      if (c) return c;
    }

    while (true) {
      const x = ed[cur * 4 + dir];
      if (x < 0 || e[x] !== E_ON || visE[x]) break;
      visE[x] = 1;
      cur = nb[cur * 4 + dir];
      const c = addClue(cur);
      if (c) return c;

      if (deg[cur] !== 2) {
        const fc = finishSeg();
        if (fc) return fc;
        break;
      }
      const xFwd = ed[cur * 4 + dir];
      if (xFwd >= 0 && e[xFwd] === E_ON) {
        if (isCycle && cur === startU) {
          const fc = finishSeg();
          if (fc) return fc;
          break;
        }
        continue;
      }
      // 90° turn at cur
      const fc = finishSeg();
      if (fc) return fc;
      if (isCycle && cur === startU) break;
      const p0 = (dir + 1) & 3, p1 = (dir + 3) & 3;
      const c4 = cur * 4;
      if (ed[c4 + p0] >= 0 && e[ed[c4 + p0]] === E_ON) dir = p0;
      else if (ed[c4 + p1] >= 0 && e[ed[c4 + p1]] === E_ON) dir = p1;
      else break;
      segIdx++;
      segType = 0;
      segFirstIdx = -1;
      segLastIdx = -1;
    }

    if (isCycle) {
      if (cluedSegCount >= 2 && firstCluedType === lastCluedType) {
        return {
          kind: 'sameTurn',
          tcIdx: lastCluedLastIdx,
          otherIdx: firstCluedFirstIdx,
          cell: turncoat[lastCluedLastIdx].cell,
          otherCell: turncoat[firstCluedFirstIdx].cell,
          t: firstCluedType === 1 ? 'A' : 'B',
        };
      }
      cycleCount++;
      cycleClues = cluesInComp;
      return null;
    }

    if (needEndpoints) {
      const pathId = nextPathId++;
      if (deg[startU] === 1) {
        tcEpStampBuf[startU] = stamp;
        tcEpTypeBuf[startU] = firstCluedType;
        tcEpTurnedBuf[startU] = firstCluedType !== 0 && firstCluedSegIdx > 0 ? 1 : 0;
        tcEpInDirBuf[startU] = startD ^ 2;
        tcEpPathIdBuf[startU] = pathId;
        tcEpSegCntBuf[startU] = cluedSegCount;
        tcEpLastIdxBuf[startU] = firstCluedFirstIdx;
        tcEpLastCellBuf[startU] = firstCluedFirstIdx >= 0 ? turncoat[firstCluedFirstIdx].cell : -1;
        tcEpOtherCellBuf[startU] = cur;
        tcEpListBuf[epCount++] = startU;
      }
      if (deg[cur] === 1) {
        tcEpStampBuf[cur] = stamp;
        tcEpTypeBuf[cur] = lastCluedType;
        tcEpTurnedBuf[cur] = lastCluedType !== 0 && lastCluedSegIdx < segIdx ? 1 : 0;
        tcEpInDirBuf[cur] = dir;
        tcEpPathIdBuf[cur] = pathId;
        tcEpSegCntBuf[cur] = cluedSegCount;
        tcEpLastIdxBuf[cur] = lastCluedLastIdx;
        tcEpLastCellBuf[cur] = lastCluedLastIdx >= 0 ? turncoat[lastCluedLastIdx].cell : -1;
        tcEpOtherCellBuf[cur] = startU;
        tcEpListBuf[epCount++] = cur;
      }
    }
    return null;
  };

  // Trace all open paths (starting at deg !== 2 vertices)
  for (let u = 0; u < N; u++) {
    const du = deg[u];
    if (du === 0 || du === 2) continue;
    const u4 = u * 4;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_ON && !visE[x]) {
        const c = traceComponent(u, d, false);
        if (c) return { conflict: c, epCount: 0, cycleCount, cycleClues };
      }
    }
  }
  // Trace all closed cycles starting at a 90° corner
  for (let u = 0; u < N; u++) {
    if (deg[u] !== 2) continue;
    const u4 = u * 4;
    let d0 = -1, d1 = -1;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_ON) { if (d0 < 0) d0 = d; else d1 = d; }
    }
    if (d0 < 0 || d1 < 0 || (d0 ^ 2) === d1) continue;
    if (!visE[ed[u4 + d0]]) {
      const c = traceComponent(u, d0, true);
      if (c) return { conflict: c, epCount: 0, cycleCount, cycleClues };
    }
  }

  return { conflict: null, epCount, cycleCount, cycleClues };
}

/**
 * Trace all drawn E_ON open paths and closed cycles on `P` to inspect Turncoat shafts & alternation
 * (used by live UI `turncoatStates` and worker rules in `turncoat_rules.js`).
 */
export function analyzeTurncoatPaths(P, e) {
  const { N, numEdges, ed, nb, edgeA, edgeB, turncoat, turncoatAtCell } = P;
  ensureTcScanScratch(N, numEdges);
  const deg = tcDegBuf;
  const visE = tcVisEBuf;
  deg.fill(0, 0, N);
  visE.fill(0, 0, numEdges);
  for (let x = 0; x < numEdges; x++) {
    if (e[x] === E_ON) {
      deg[edgeA[x]]++;
      deg[edgeB[x]]++;
    }
  }

  let conflict = null;
  const badSet = new Set();
  const endpoints = new Map();
  const cycles = [];

  const noteConflict = (c) => {
    if (!conflict) conflict = c;
    if (c.tcIdx >= 0) badSet.add(c.tcIdx);
    if (c.otherIdx >= 0) badSet.add(c.otherIdx);
  };

  // 1. Check local straight-through validity at every clue
  for (let k = 0; k < turncoat.length; k++) {
    const tc = turncoat[k];
    const u = tc.cell;
    const dOn = deg[u];
    if (dOn > 2) {
      noteConflict({ kind: 'turnOnClue', tcIdx: k, otherIdx: -1, cell: u, otherCell: -1, t: tc.t });
    } else if (dOn === 2) {
      const c4 = u * 4;
      const on0 = ed[c4] >= 0 && e[ed[c4]] === E_ON;
      const on2 = ed[c4 + 2] >= 0 && e[ed[c4 + 2]] === E_ON;
      const on1 = ed[c4 + 1] >= 0 && e[ed[c4 + 1]] === E_ON;
      const on3 = ed[c4 + 3] >= 0 && e[ed[c4 + 3]] === E_ON;
      if (!((on0 && on2) || (on1 && on3))) {
        noteConflict({ kind: 'turnOnClue', tcIdx: k, otherIdx: -1, cell: u, otherCell: -1, t: tc.t });
      }
    }
  }

  let nextPathId = 0;

  const traceComponent = (startU, startD, isCycle) => {
    let cur = startU;
    let dir = startD;
    let segIdx = 0;
    let segType = '';
    let segFirstIdx = -1;
    let segLastIdx = -1;
    let firstCluedType = '';
    let firstCluedSegIdx = -1;
    let firstCluedFirstIdx = -1;
    let lastCluedType = '';
    let lastCluedSegIdx = -1;
    let lastCluedLastIdx = -1;
    let cluedSegCount = 0;
    let edgeCount = 0;
    const visitedClues = isCycle ? new Set() : null;

    const addClue = (u) => {
      const k = turncoatAtCell[u];
      if (k < 0 || k === segLastIdx) return;
      const t = turncoat[k].t;
      if (visitedClues) visitedClues.add(k);
      if (segType && segType !== t) {
        noteConflict({
          kind: 'mixedShaft',
          tcIdx: segFirstIdx,
          otherIdx: k,
          cell: turncoat[segFirstIdx].cell,
          otherCell: u,
          t: segType,
        });
      } else if (!segType) {
        segType = t;
        segFirstIdx = k;
      }
      segLastIdx = k;
    };

    const finishSeg = () => {
      if (segType) {
        if (lastCluedType && lastCluedType === segType) {
          noteConflict({
            kind: 'sameTurn',
            tcIdx: lastCluedLastIdx,
            otherIdx: segFirstIdx,
            cell: turncoat[lastCluedLastIdx].cell,
            otherCell: turncoat[segFirstIdx].cell,
            t: segType,
          });
        }
        if (!firstCluedType) {
          firstCluedType = segType;
          firstCluedSegIdx = segIdx;
          firstCluedFirstIdx = segFirstIdx;
        }
        lastCluedType = segType;
        lastCluedSegIdx = segIdx;
        lastCluedLastIdx = segLastIdx;
        cluedSegCount++;
      }
    };

    if (!isCycle) addClue(cur);
    while (true) {
      const x = ed[cur * 4 + dir];
      if (x < 0 || e[x] !== E_ON || visE[x]) break;
      visE[x] = 1;
      edgeCount++;
      cur = nb[cur * 4 + dir];
      addClue(cur);

      if (deg[cur] !== 2) { finishSeg(); break; }
      const xFwd = ed[cur * 4 + dir];
      if (xFwd >= 0 && e[xFwd] === E_ON) {
        if (isCycle && cur === startU) { finishSeg(); break; }
        continue;
      }
      finishSeg();
      if (isCycle && cur === startU) break;
      const p0 = (dir + 1) & 3, p1 = (dir + 3) & 3;
      const c4 = cur * 4;
      if (ed[c4 + p0] >= 0 && e[ed[c4 + p0]] === E_ON) dir = p0;
      else if (ed[c4 + p1] >= 0 && e[ed[c4 + p1]] === E_ON) dir = p1;
      else break;
      segIdx++;
      segType = '';
      segFirstIdx = -1;
      segLastIdx = -1;
    }

    if (isCycle) {
      if (cluedSegCount >= 2 && firstCluedType === lastCluedType) {
        noteConflict({
          kind: 'sameTurn',
          tcIdx: lastCluedLastIdx,
          otherIdx: firstCluedFirstIdx,
          cell: turncoat[lastCluedLastIdx].cell,
          otherCell: turncoat[firstCluedFirstIdx].cell,
          t: firstCluedType,
        });
      }
      cycles.push({ visitedClues, edgeCount });
      return;
    }

    const pathId = nextPathId++;
    if (deg[startU] === 1) {
      endpoints.set(startU, {
        cell: startU,
        otherCell: cur,
        inDir: startD ^ 2,
        lastType: firstCluedType,
        lastTcIdx: firstCluedFirstIdx,
        lastCell: firstCluedFirstIdx >= 0 ? turncoat[firstCluedFirstIdx].cell : -1,
        turned: Boolean(firstCluedType && firstCluedSegIdx > 0),
        pathId,
        cluedSegCount,
      });
    }
    if (deg[cur] === 1) {
      endpoints.set(cur, {
        cell: cur,
        otherCell: startU,
        inDir: dir,
        lastType: lastCluedType,
        lastTcIdx: lastCluedLastIdx,
        lastCell: lastCluedLastIdx >= 0 ? turncoat[lastCluedLastIdx].cell : -1,
        turned: Boolean(lastCluedType && lastCluedSegIdx < segIdx),
        pathId,
        cluedSegCount,
      });
    }
  };

  for (let u = 0; u < N; u++) {
    const du = deg[u];
    if (du === 0 || du === 2) continue;
    const u4 = u * 4;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_ON && !visE[x]) traceComponent(u, d, false);
    }
  }
  for (let u = 0; u < N; u++) {
    if (deg[u] !== 2) continue;
    const u4 = u * 4;
    let d0 = -1, d1 = -1;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_ON) { if (d0 < 0) d0 = d; else d1 = d; }
    }
    if (d0 < 0 || d1 < 0 || (d0 ^ 2) === d1) continue;
    if (!visE[ed[u4 + d0]]) traceComponent(u, d0, true);
  }

  return { conflict, badSet, endpoints, cycles };
}

/** Return index of first Turncoat clue NOT satisfied by closed loop `e`, or -1 if all satisfied. */
export function firstUnsatisfiedTurncoat(P, e) {
  if (!P.hasTurncoat) return -1;
  const { ed, turncoat } = P;
  // Every badge must have 2 opposite edges ON (straight-through)
  for (let k = 0; k < turncoat.length; k++) {
    const c4 = turncoat[k].cell * 4;
    const on0 = ed[c4] >= 0 && e[ed[c4]] === E_ON;
    const on1 = ed[c4 + 1] >= 0 && e[ed[c4 + 1]] === E_ON;
    const on2 = ed[c4 + 2] >= 0 && e[ed[c4 + 2]] === E_ON;
    const on3 = ed[c4 + 3] >= 0 && e[ed[c4 + 3]] === E_ON;
    const straight = (on0 && on2 && !on1 && !on3) || (on1 && on3 && !on0 && !on2);
    if (!straight) return k;
  }
  const fast = scanTurncoatFast(P, e, false);
  if (fast.conflict) return fast.conflict.tcIdx >= 0 ? fast.conflict.tcIdx : 0;
  if (fast.cycleCount !== 1 || fast.cycleClues < turncoat.length) return 0;
  return -1;
}

function isTurncoatSatisfied(P, edgeArr) {
  return firstUnsatisfiedTurncoat(P, edgeArr) < 0;
}

/** Return first Turncoat clue index left unsatisfied if `closingEdge` closes the loop now, or -1. */
export function firstUnsatisfiedTurncoatOnClose(P, st, closingEdge) {
  if (!P.hasTurncoat) return -1;
  const prev = st.e[closingEdge];
  st.e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedTurncoat(P, st.e);
  st.e[closingEdge] = prev;
  return bad;
}

/** Fast per-clue propagator for Turncoat clue `k` (straight-through + immediate opposite blocker). */
export function propagateTurncoatClue(P, st, k, setEdge) {
  const { ed, nb, turncoat, turncoatAtCell } = P;
  const tc = turncoat[k];
  const e = st.e;
  const c4 = tc.cell * 4;
  // Immediate adjacent opposite-type badge cannot share a straight segment
  for (let d = 0; d < 4; d++) {
    const x = ed[c4 + d];
    if (x < 0 || e[x] === E_OFF) continue;
    const nk = turncoatAtCell[nb[c4 + d]];
    if (nk >= 0 && turncoat[nk].t !== tc.t) {
      if (!setEdge(x, E_OFF)) return false;
    }
  }
  const e0 = ed[c4], e1 = ed[c4 + 1], e2 = ed[c4 + 2], e3 = ed[c4 + 3];

  const vOk = e0 >= 0 && e2 >= 0 && e[e0] !== E_OFF && e[e2] !== E_OFF
    && (e1 < 0 || e[e1] !== E_ON) && (e3 < 0 || e[e3] !== E_ON);
  const hOk = e1 >= 0 && e3 >= 0 && e[e1] !== E_OFF && e[e3] !== E_OFF
    && (e0 < 0 || e[e0] !== E_ON) && (e2 < 0 || e[e2] !== E_ON);
  if (!vOk && !hOk) return false;

  if (vOk && !hOk) {
    if (!setEdge(e0, E_ON) || !setEdge(e2, E_ON)) return false;
    if (e1 >= 0 && !setEdge(e1, E_OFF)) return false;
    if (e3 >= 0 && !setEdge(e3, E_OFF)) return false;
  } else if (hOk && !vOk) {
    if (!setEdge(e1, E_ON) || !setEdge(e3, E_ON)) return false;
    if (e0 >= 0 && !setEdge(e0, E_OFF)) return false;
    if (e2 >= 0 && !setEdge(e2, E_OFF)) return false;
  }

  // Active straight run check: cannot enter opposite badge directly ahead
  let dirs = null;
  if (e0 >= 0 && e2 >= 0 && e[e0] === E_ON && e[e2] === E_ON) dirs = [0, 2];
  else if (e1 >= 0 && e3 >= 0 && e[e1] === E_ON && e[e3] === E_ON) dirs = [1, 3];
  if (dirs) {
    for (let di = 0; di < 2; di++) {
      const d = dirs[di];
      let cur = tc.cell;
      while (true) {
        const x = ed[cur * 4 + d];
        if (x < 0 || e[x] === E_OFF) break;
        const nxt = nb[cur * 4 + d];
        const nk = turncoatAtCell[nxt];
        if (e[x] === E_ON) {
          if (nk >= 0 && turncoat[nk].t !== tc.t) return false;
          cur = nxt;
        } else {
          if (nk >= 0 && turncoat[nk].t !== tc.t) {
            if (!setEdge(x, E_OFF)) return false;
          }
          break;
        }
      }
    }
  }
  return true;
}

/**
 * Global Turncoat path propagator for exact search (`js/logic.js`):
 *   - Rejects any mixed straight shaft or consecutive same-type clued shafts around >= 1 turn.
 *   - Forbids any unknown edge that would immediately merge two same-type endpoints around a turn,
 *     enter a same-type badge after turning, or extend a straight shaft directly into an opposite badge/shaft.
 */
export function propagateTurncoatGlobal(P, st, setEdge) {
  const { ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const fast = scanTurncoatFast(P, e, true);
  if (fast.conflict) return false;

  const stamp = tcEpStamp;
  const epCount = fast.epCount;
  for (let ei = 0; ei < epCount; ei++) {
    const u = tcEpListBuf[ei];
    const lastType = tcEpTypeBuf[u];
    if (lastType === 0) continue;
    const epInDir = tcEpInDirBuf[u];
    const epTurned = tcEpTurnedBuf[u] !== 0;
    const epPathId = tcEpPathIdBuf[u];
    const epSegCnt = tcEpSegCntBuf[u];
    const u4 = u * 4;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      const w = nb[u4 + d];
      const afterTurn = epTurned || d !== epInDir;
      const wk = turncoatAtCell[w];

      if (!afterTurn) {
        if (wk >= 0 && (turncoat[wk].t === 'A' ? 1 : 2) !== lastType) {
          if (!setEdge(x, E_OFF)) return false;
          continue;
        }
        if (tcEpStampBuf[w] === stamp) {
          const oType = tcEpTypeBuf[w];
          if (oType !== 0 && oType !== lastType && tcEpTurnedBuf[w] === 0 && tcEpInDirBuf[w] === (d ^ 2)) {
            if (!setEdge(x, E_OFF)) return false;
            continue;
          }
        }
      } else {
        if (wk >= 0 && (turncoat[wk].t === 'A' ? 1 : 2) === lastType) {
          if (!setEdge(x, E_OFF)) return false;
          continue;
        }
        if (tcEpStampBuf[w] === stamp && tcEpTypeBuf[w] === lastType) {
          if (tcEpPathIdBuf[w] !== epPathId || epSegCnt >= 2) {
            if (!setEdge(x, E_OFF)) return false;
            continue;
          }
        }
      }
    }
  }
  return true;
}

/** Fast contradiction check for Turncoat clues (used by `js/imagine.js`). */
export function turncoatContradiction(P, st) {
  if (!P.hasTurncoat) return null;
  const { ed, turncoat } = P;
  const e = st.e;
  for (let k = 0; k < turncoat.length; k++) {
    const tc = turncoat[k];
    const c4 = tc.cell * 4;
    const e0 = ed[c4], e1 = ed[c4 + 1], e2 = ed[c4 + 2], e3 = ed[c4 + 3];
    const vOk = e0 >= 0 && e2 >= 0 && e[e0] !== E_OFF && e[e2] !== E_OFF
      && (e1 < 0 || e[e1] !== E_ON) && (e3 < 0 || e[e3] !== E_ON);
    const hOk = e1 >= 0 && e3 >= 0 && e[e1] !== E_OFF && e[e3] !== E_OFF
      && (e0 < 0 || e[e0] !== E_ON) && (e2 < 0 || e[e2] !== E_ON);
    if (!vOk && !hOk) return { kind: 'turncoat', tcIdx: k, cell: tc.cell, t: tc.t, reason: 'blocked' };
  }
  const fast = scanTurncoatFast(P, e, false);
  if (fast.conflict) {
    return {
      kind: 'turncoat',
      tcIdx: fast.conflict.tcIdx,
      otherIdx: fast.conflict.otherIdx,
      cell: fast.conflict.cell,
      otherCell: fast.conflict.otherCell,
      t: fast.conflict.t,
      reason: fast.conflict.kind,
    };
  }
  return null;
}

/**
 * Live Turncoat clue states from player marks alone (zero false positives):
 *   - `'bad'` when the badge turns/branches, both straight axes are explicitly blocked by `✕`/border,
 *     a drawn path violates monochrome shafts or turn alternation, or a completed single closed loop skips it.
 *   - `''` otherwise (like Masyu circles, badges stay bright throughout the solve and on completion).
 */
export function turncoatStates(P, marks, { checkClosedLoop = false } = {}) {
  if (!P.hasTurncoat) return [];
  const { ed, turncoat } = P;
  const e = marks.edges;
  const info = analyzeTurncoatPaths(P, e);
  const visitedOnClosed = checkClosedLoop && info.cycles.length === 1 ? info.cycles[0].visitedClues : null;

  return turncoat.map((tc, k) => {
    if (info.badSet.has(k)) return 'bad';
    const c4 = tc.cell * 4;
    const e0 = ed[c4], e1 = ed[c4 + 1], e2 = ed[c4 + 2], e3 = ed[c4 + 3];
    const vOk = e0 >= 0 && e2 >= 0 && e[e0] !== E_OFF && e[e2] !== E_OFF
      && (e1 < 0 || e[e1] !== E_ON) && (e3 < 0 || e[e3] !== E_ON);
    const hOk = e1 >= 0 && e3 >= 0 && e[e1] !== E_OFF && e[e3] !== E_OFF
      && (e0 < 0 || e[e0] !== E_ON) && (e2 < 0 || e[e2] !== E_ON);
    if (!vOk && !hOk) return 'bad';
    if (visitedOnClosed && !visitedOnClosed.has(k)) return 'bad';
    return '';
  });
}

/**
 * Zero-spoiler local Auto-X bookkeeping for Turncoat:
 *   - Once any edge incident to a Turncoat badge is drawn ON, the loop must pass straight through,
 *     so cross out its two perpendicular exits.
 */
function autoXTurncoat(P, w, add) {
  if (!P.hasTurncoat) return false;
  const { ed, turncoat } = P;
  let changed = false;
  for (let k = 0; k < turncoat.length; k++) {
    const c4 = turncoat[k].cell * 4;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && w[x] === 1) {
        const [p0, p1] = PERP_DIRS[d];
        const xp0 = ed[c4 + p0], xp1 = ed[c4 + p1];
        if (xp0 >= 0 && add(xp0)) changed = true;
        if (xp1 >= 0 && add(xp1)) changed = true;
      }
    }
  }
  return changed;
}

// Diamond path helper centered at (0, 0) with half-diagonal `d`
function diamondPath(d) {
  const s = d.toFixed(2);
  return `M 0 -${s} L ${s} 0 L 0 ${s} L -${s} 0 Z`;
}

export const turncoatVariant = {
  id: 'turncoat',
  name: 'Turncoat',
  field: 'turncoat',
  ruleFlag: 'turncoatOnly',
  closeInfoKey: 'tcIdx',
  active: (P) => Boolean(P && P.hasTurncoat),
  stateKey: 'turncoatState',
  helpCardId: 'help-card-turncoat-straight',
  helpCardIds: ['help-card-turncoat-straight', 'help-card-turncoat-alternate'],
  helpClause: 'going straight through every Turncoat badge, keeping each straight segment monochrome, and alternating circle and diamond segments after turns',
  guideAnchor: '#variant-turncoat',
  hintClueLabel: 'the Turncoat badge',
  hasVertexClueAt: (P, i) => Boolean(P.hasTurncoat && P.turncoatAtCell[i] >= 0),
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasTurncoat
    && (rule.startsWith('tc') || (roles && roles.clue && roles.clue.some((i) => P.turncoatAtCell[i] >= 0))),
  ),
  docSection: {
    id: 'variant-turncoat',
    title: 'Turncoat',
    icon: '🎭',
    summaryMd: 'Every circle and diamond sits on an intersection that the single closed loop must pass **straight through** (never turning on a badge or skipping one). A single straight segment may pass through **multiple badges of the same type**, but never both types. Whenever the loop turns off a clued straight segment, the **next** badge it visits must be the **opposite type** — cycling circle → diamond → circle → diamond around the whole loop (**empty turns and unclued segments** in between, one or more turns, are allowed).',
    summaryHtml: 'Every circle and diamond sits on an intersection that the single closed loop must pass <b>straight through</b> (never turning on a badge or skipping one). A single straight segment may pass through <b>multiple badges of the same type</b>, but never both types. Whenever the loop turns off a clued straight segment, the <b>next</b> badge it visits must be the <b>opposite type</b> — cycling circle → diamond → circle → diamond around the whole loop (<b>empty turns and unclued segments</b> in between, one or more turns, are allowed).',
  },
  compile: compileTurncoat,
  serialize: serializeTurncoat,
  parseToken: parseTurncoatToken,
  symmetry: symmetryTurncoat,
  rotateCW: rotateTurncoatCW,
  isSatisfied: isTurncoatSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedTurncoatOnClose,
  propagateClue: propagateTurncoatClue,
  clueStates: turncoatStates,
  autoX: autoXTurncoat,
  requiredCells: (P) => P.turncoat.map((s) => s.cell),
  printLegend(puzzles, icon) {
    const hasA = puzzles.some((p) => p && p.turncoat?.some((s) => s.t === 'A'));
    const hasB = puzzles.some((p) => p && p.turncoat?.some((s) => s.t === 'B'));
    if (!hasA && !hasB) return null;
    return [
      {
        id: 'turncoat-straight',
        cardId: 'help-card-turncoat-straight',
        icon: icon(`<g transform="translate(8,8)"><circle r="4.2" fill="#111"/><circle r="1.5" fill="#fff"/></g>`),
        text: 'Turncoat badges: go straight through every circle & diamond; one straight run may hit multiple of the same type, never both',
      },
      {
        id: 'turncoat-alternate',
        cardId: 'help-card-turncoat-alternate',
        icon: icon(`<g transform="translate(8,8)"><path d="${diamondPath(4.6)}" fill="#fff" stroke="#111" stroke-width="1.35" stroke-linejoin="round"/><path d="${diamondPath(1.9)}" fill="#111"/></g>`),
        text: 'Turncoat turns: after turning off a clued straight run, the next badge must be the opposite type (empty turns allowed)',
      },
    ];
  },
  preservesSymmetry(P, def, cellMap) {
    for (let i = 0; i < P.N; i++) {
      const k1 = P.turncoatAtCell[i];
      const k2 = P.turncoatAtCell[cellMap[i]];
      if ((k1 >= 0) !== (k2 >= 0)) return false;
      if (k1 >= 0 && P.turncoat[k1].t !== P.turncoat[k2].t) return false;
    }
    return true;
  },
  auditLabel: 'Turncoat badges',
  auditSeed: 93419,
  auditRaw(raw, { allVoids, seenCircles }) {
    const seen = new Set();
    for (const s of raw.turncoat || []) {
      if (s.t !== 'A' && s.t !== 'B') return `bad turncoat type "${s.t}"`;
      if (!Number.isInteger(s.r) || !Number.isInteger(s.c) || s.r < 0 || s.r >= raw.rows || s.c < 0 || s.c >= raw.cols) {
        return 'turncoat clue outside the board';
      }
      const onR = s.r === 0 || s.r === raw.rows - 1;
      const onC = s.c === 0 || s.c === raw.cols - 1;
      if (onR && onC) return 'turncoat clue on board corner';
      const idx = s.r * raw.cols + s.c;
      if (seen.has(idx)) return 'duplicate turncoat clue';
      seen.add(idx);
      if (allVoids.has(idx)) return 'turncoat clue on void/castle cell';
      if (seenCircles.has(idx)) return 'turncoat clue collides with circle clue';
    }
    return null;
  },
  badKeyPrefix: 'tc',
  renderLayer: 'overlay',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const r = S * 0.255;
    const rHalo = (r + 1.8).toFixed(2);
    const rStr = r.toFixed(2);
    const rCore = (r * 0.36).toFixed(2);
    const dOut = r * 1.18;
    const dHalo = diamondPath(dOut + 2.0);
    const dMain = diamondPath(dOut);
    const dIn = diamondPath(dOut * 0.44);
    for (let k = 0; k < P.turncoat.length; k++) {
      const cl = P.turncoat[k];
      const cx = vx(cl.c), cy = vy(cl.r);
      const kind = cl.t === 'A' ? 'a' : 'b';
      const st = states[k] === 'bad' && show.has(`tc${k}`) ? ' bad' : '';
      g += `<g class="tc-badge tc-${kind}${st}" transform="translate(${cx.toFixed(1)},${cy.toFixed(1)})">`;
      if (cl.t === 'A') {
        g += `<circle class="tc-halo" r="${rHalo}"/>`;
        g += `<circle class="tc-outer" r="${rStr}"/>`;
        g += `<circle class="tc-core" r="${rCore}"/>`;
      } else {
        g += `<path class="tc-halo" d="${dHalo}"/>`;
        g += `<path class="tc-outer" d="${dMain}"/>`;
        g += `<path class="tc-core" d="${dIn}"/>`;
      }
      g += '</g>';
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    const r = 0.255;
    const dMain = diamondPath(r * 1.18);
    const dIn = diamondPath(r * 1.18 * 0.44);
    for (const cl of P.turncoat) {
      g += `<g class="tc-print" transform="translate(${cl.c},${cl.r})">`;
      if (cl.t === 'A') {
        g += `<circle r="${r}" fill="${INK}" stroke="#fff" stroke-width="0.045"/>`;
        g += `<circle r="${(r * 0.36).toFixed(3)}" fill="#fff"/>`;
      } else {
        g += `<path d="${dMain}" fill="#fff" stroke="${INK}" stroke-width="0.072" stroke-linejoin="round"/>`;
        g += `<path d="${dIn}" fill="${INK}"/>`;
      }
      g += '</g>';
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const r = S * 0.255;
    const dOut = r * 1.18;
    const dHalo = diamondPath(dOut + 2.0);
    const dMain = diamondPath(dOut);
    const dIn = diamondPath(dOut * 0.44);
    for (const cl of P.turncoat) {
      const cx = vx(cl.c), cy = vy(cl.r);
      g += `<g transform="translate(${cx.toFixed(1)},${cy.toFixed(1)})">`;
      if (cl.t === 'A') {
        g += `<circle r="${(r + 1.8).toFixed(2)}" fill="#ffffff"/>`;
        g += `<circle r="${r.toFixed(2)}" fill="#4f46e5" stroke="#3730a3" stroke-width="1.6"/>`;
        g += `<circle r="${(r * 0.36).toFixed(2)}" fill="#ffffff"/>`;
      } else {
        g += `<path d="${dHalo}" fill="#ffffff"/>`;
        g += `<path d="${dMain}" fill="#fef3c7" stroke="#b45309" stroke-width="2.2" stroke-linejoin="round"/>`;
        g += `<path d="${dIn}" fill="#b45309"/>`;
      }
      g += '</g>';
    }
    return g;
  },
};
