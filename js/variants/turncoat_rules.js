// Turncoat human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { E_UNKNOWN, E_ON, E_OFF, OFF as CELL_OFF, WHITE, BLACK, GRAY } from '../constants.js';
import { PERP_DIRS } from './_segment_rays.js';
import { createStampSet, createGenGuard } from './_scratch.js';
// ------------------------------------------------------------ Exact solver scan & propagation
import { diamondPath, effTcType, effTcCode } from './turncoat.js';

// Reusable scratch buffers for zero-allocation Turncoat path/cycle scanning inside `solve()` / `imagine.js`.
let tcDegBuf = new Uint8Array(0);
let tcVisEBuf = new Uint8Array(0);
let tcEpStampBuf = new Int32Array(0);
let tcEpStamp = 0;
let tcEpTypeBuf = new Uint8Array(0);     // 0 = none/unknown, 1 = 'A', 2 = 'B'
let tcEpTurnedBuf = new Uint8Array(0);   // 0 | 1
let tcEpInDirBuf = new Int8Array(0);
let tcEpPathIdBuf = new Int32Array(0);
let tcEpSegCntBuf = new Int16Array(0);
let tcEpLastIdxBuf = new Int32Array(0);
let tcEpLastCellBuf = new Int32Array(0);
let tcEpOtherCellBuf = new Int32Array(0);
let tcEpListBuf = new Int32Array(0);
let tcCompClueIdxBuf = new Int32Array(0);
let tcCompClueSegBuf = new Int32Array(0);
let tcChangedClueBuf = new Int32Array(0);
const tcScanGuard = createGenGuard();

function ensureTcScanScratch(N, numEdges, tcLen = 0) {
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
  if (tcLen > tcCompClueIdxBuf.length) {
    const cap = Math.max(32, tcLen);
    tcCompClueIdxBuf = new Int32Array(cap);
    tcCompClueSegBuf = new Int32Array(cap);
    tcChangedClueBuf = new Int32Array(cap);
  }
}

/**
 * Zero-allocation fast Turncoat path/cycle scanner for `propagateTurncoatGlobal`, `turncoatContradiction`,
 * and `firstUnsatisfiedTurncoatOnClose`.
 * Writes active deg-1 endpoint records into module-level `tcEp*Buf` arrays keyed by `tcEpStamp`.
 */
function scanTurncoatFast(P, e, needEndpoints = true, tcColor = null, deduceColors = false, inferAcrossGray = true) {
  tcScanGuard.bump();
  const { N, numEdges, ed, nb, edgeA, edgeB, turncoat, turncoatAtCell } = P;
  const tcLen = turncoat.length;
  ensureTcScanScratch(N, numEdges, tcLen);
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

  const getCode = (k) => {
    const tc = turncoat[k];
    if (tc.t === 'A') return 1;
    if (tc.t === 'B') return 2;
    if (!tcColor) return 0;
    const v = tcColor[tc.cell];
    return v === WHITE ? 1 : v === BLACK ? 2 : 0;
  };

  // 1. Local straight-through validity at every clue
  for (let k = 0; k < tcLen; k++) {
    const tc = turncoat[k];
    const u = tc.cell;
    const dOn = deg[u];
    const kc = getCode(k);
    const tStr = kc === 1 ? 'A' : kc === 2 ? 'B' : 'G';
    if (dOn > 2) {
      return { conflict: { kind: 'turnOnClue', tcIdx: k, otherIdx: -1, cell: u, otherCell: -1, t: tStr }, epCount: 0, cycleCount: 0, cycleClues: 0, colorsChanged: 0 };
    }
    if (dOn === 2) {
      const c4 = u * 4;
      const on0 = ed[c4] >= 0 && e[ed[c4]] === E_ON;
      const on2 = ed[c4 + 2] >= 0 && e[ed[c4 + 2]] === E_ON;
      const on1 = ed[c4 + 1] >= 0 && e[ed[c4 + 1]] === E_ON;
      const on3 = ed[c4 + 3] >= 0 && e[ed[c4 + 3]] === E_ON;
      if (!((on0 && on2) || (on1 && on3))) {
        return { conflict: { kind: 'turnOnClue', tcIdx: k, otherIdx: -1, cell: u, otherCell: -1, t: tStr }, epCount: 0, cycleCount: 0, cycleClues: 0, colorsChanged: 0 };
      }
    }
  }

  if (++tcEpStamp === 0x7fffffff) { tcEpStampBuf.fill(0); tcEpStamp = 1; }
  const stamp = tcEpStamp;
  let epCount = 0;
  let nextPathId = 0;
  let cycleCount = 0;
  let cycleClues = 0;
  let colorsChanged = 0;

  const traceComponent = (startU, startD, isCycle) => {
    let cur = startU;
    let dir = startD;
    let segIdx = 0;
    let segHasClue = false;
    let segType = 0;       // 0 = none/all-gray, 1 = 'A', 2 = 'B'
    let segFirstIdx = -1;
    let segFirstKnownIdx = -1;
    let segLastIdx = -1;
    let segLastKnownIdx = -1;

    let firstCluedSegIdx = -1;
    let firstCluedFirstIdx = -1;
    let firstCluedRawType = 0;
    let lastCluedSegIdx = -1;
    let lastCluedLastIdx = -1;
    let lastCluedRawType = 0;
    let compParity = -1;
    let lastKnownIdx = -1;
    let cluedSegCount = 0;
    let cluesInComp = 0;
    let compClueLen = 0;

    const addClue = (u) => {
      const k = turncoatAtCell[u];
      if (k < 0 || k === segLastIdx) return null;
      const tCode = getCode(k);
      if (deduceColors && tcColor) {
        tcCompClueIdxBuf[compClueLen] = k;
        tcCompClueSegBuf[compClueLen] = cluedSegCount;
        compClueLen++;
      }
      if (!segHasClue) {
        segHasClue = true;
        segFirstIdx = k;
      }
      if (tCode !== 0) {
        if (segType !== 0 && segType !== tCode) {
          return {
            kind: 'mixedShaft',
            tcIdx: segFirstKnownIdx,
            otherIdx: k,
            cell: turncoat[segFirstKnownIdx].cell,
            otherCell: u,
            t: segType === 1 ? 'A' : 'B',
          };
        }
        if (segType === 0) {
          segType = tCode;
          segFirstKnownIdx = k;
        }
        segLastKnownIdx = k;
      }
      segLastIdx = k;
      cluesInComp++;
      return null;
    };

    const finishSeg = () => {
      if (segHasClue) {
        const c = cluedSegCount;
        if (segType !== 0) {
          const p = (segType - 1) ^ (c & 1);
          if (compParity < 0) {
            compParity = p;
          } else if (compParity !== p) {
            return {
              kind: 'sameTurn',
              tcIdx: lastKnownIdx,
              otherIdx: segFirstKnownIdx,
              cell: turncoat[lastKnownIdx].cell,
              otherCell: turncoat[segFirstKnownIdx].cell,
              t: segType === 1 ? 'A' : 'B',
            };
          }
          lastKnownIdx = segLastKnownIdx;
        }
        if (cluedSegCount === 0) {
          firstCluedSegIdx = segIdx;
          firstCluedFirstIdx = segFirstIdx;
          firstCluedRawType = segType;
        }
        lastCluedSegIdx = segIdx;
        lastCluedLastIdx = segLastIdx;
        lastCluedRawType = segType;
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
      segHasClue = false;
      segType = 0;
      segFirstIdx = -1;
      segFirstKnownIdx = -1;
      segLastIdx = -1;
      segLastKnownIdx = -1;
    }

    if (isCycle) {
      if (cluedSegCount >= 2 && (cluedSegCount & 1) === 1) {
        const fk = firstCluedFirstIdx;
        const fc = fk >= 0 ? getCode(fk) : 0;
        return {
          kind: 'oddCycle',
          tcIdx: lastCluedLastIdx,
          otherIdx: fk,
          cell: turncoat[lastCluedLastIdx].cell,
          otherCell: turncoat[fk].cell,
          t: fc === 1 ? 'A' : fc === 2 ? 'B' : 'G',
        };
      }
      if (deduceColors && tcColor && compParity >= 0) {
        for (let ci = 0; ci < compClueLen; ci++) {
          const k = tcCompClueIdxBuf[ci];
          const u = turncoat[k].cell;
          if (tcColor[u] === GRAY) {
            tcColor[u] = ((compParity ^ (tcCompClueSegBuf[ci] & 1)) === 0) ? WHITE : BLACK;
            tcChangedClueBuf[colorsChanged++] = k;
          }
        }
      }
      cycleCount++;
      cycleClues = cluesInComp;
      return null;
    }

    if (deduceColors && tcColor && compParity >= 0) {
      for (let ci = 0; ci < compClueLen; ci++) {
        const k = tcCompClueIdxBuf[ci];
        const u = turncoat[k].cell;
        if (tcColor[u] === GRAY) {
          tcColor[u] = ((compParity ^ (tcCompClueSegBuf[ci] & 1)) === 0) ? WHITE : BLACK;
          tcChangedClueBuf[colorsChanged++] = k;
        }
      }
    }

    if (needEndpoints) {
      const effFirstType = (inferAcrossGray && compParity >= 0)
        ? (compParity === 0 ? 1 : 2)
        : firstCluedRawType;
      const effLastType = (inferAcrossGray && compParity >= 0)
        ? (((compParity ^ ((cluedSegCount - 1) & 1)) === 0) ? 1 : 2)
        : lastCluedRawType;
      const pathId = nextPathId++;
      if (deg[startU] === 1) {
        tcEpStampBuf[startU] = stamp;
        tcEpTypeBuf[startU] = effFirstType;
        tcEpTurnedBuf[startU] = cluedSegCount > 0 && firstCluedSegIdx > 0 ? 1 : 0;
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
        tcEpTypeBuf[cur] = effLastType;
        tcEpTurnedBuf[cur] = cluedSegCount > 0 && lastCluedSegIdx < segIdx ? 1 : 0;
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
        if (c) return { conflict: c, epCount: 0, cycleCount, cycleClues, colorsChanged };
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
      if (c) return { conflict: c, epCount: 0, cycleCount, cycleClues, colorsChanged };
    }
  }

  return { conflict: null, epCount, cycleCount, cycleClues, colorsChanged };
}

const tcRuleScanRes = {
  conflict: null,
  epCount: 0,
  stamp: 0,
  deg: null,
  epStamp: null,
  epType: null,
  epTurned: null,
  epInDir: null,
  epPathId: null,
  epSegCnt: null,
  epLastIdx: null,
  epLastCell: null,
  epOtherCell: null,
  epList: null,
};

/** Zero-allocation Turncoat path/degree scan exported for worker rules in `turncoat_rules.js`. */
export function scanTurncoatForRules(P, e, tcColor = null) {
  const res = scanTurncoatFast(P, e, true, tcColor, false, false);
  tcRuleScanRes.conflict = res.conflict;
  tcRuleScanRes.epCount = res.epCount;
  tcRuleScanRes.stamp = tcEpStamp;
  tcRuleScanRes.deg = tcDegBuf;
  tcRuleScanRes.epStamp = tcEpStampBuf;
  tcRuleScanRes.epType = tcEpTypeBuf;
  tcRuleScanRes.epTurned = tcEpTurnedBuf;
  tcRuleScanRes.epInDir = tcEpInDirBuf;
  tcRuleScanRes.epPathId = tcEpPathIdBuf;
  tcRuleScanRes.epSegCnt = tcEpSegCntBuf;
  tcRuleScanRes.epLastIdx = tcEpLastIdxBuf;
  tcRuleScanRes.epLastCell = tcEpLastCellBuf;
  tcRuleScanRes.epOtherCell = tcEpOtherCellBuf;
  tcRuleScanRes.epList = tcEpListBuf;
  return tcRuleScanRes;
}

/** Return first Turncoat clue index left unsatisfied if `closingEdge` closes the loop now, or -1. */
export function firstUnsatisfiedTurncoatOnClose(P, st, closingEdge) {
  if (!P.hasTurncoat) return -1;
  const e = st.e;
  const prev = e[closingEdge];
  e[closingEdge] = E_ON;
  const { ed, turncoat } = P;
  let bad = -1;
  for (let k = 0; k < turncoat.length; k++) {
    const c4 = turncoat[k].cell * 4;
    const on0 = ed[c4] >= 0 && e[ed[c4]] === E_ON;
    const on1 = ed[c4 + 1] >= 0 && e[ed[c4 + 1]] === E_ON;
    const on2 = ed[c4 + 2] >= 0 && e[ed[c4 + 2]] === E_ON;
    const on3 = ed[c4 + 3] >= 0 && e[ed[c4 + 3]] === E_ON;
    if (!((on0 && on2 && !on1 && !on3) || (on1 && on3 && !on0 && !on2))) { bad = k; break; }
  }
  if (bad < 0) {
    const fast = scanTurncoatFast(P, e, false, st.tcColor || null, false, true);
    if (fast.conflict) bad = fast.conflict.tcIdx >= 0 ? fast.conflict.tcIdx : 0;
    else if (fast.cycleCount !== 1 || fast.cycleClues < turncoat.length) bad = 0;
  }
  e[closingEdge] = prev;
  return bad;
}

/** Fast per-clue propagator for Turncoat clue `k` (straight-through + immediate opposite blocker). */
export function propagateTurncoatClue(P, st, k, setEdge) {
  const { ed, nb, turncoat, turncoatAtCell } = P;
  const tc = turncoat[k];
  const e = st.e;
  const c4 = tc.cell * 4;
  const tcCode = effTcCode(st, tc);
  // Immediate adjacent opposite-type badge cannot share a straight segment
  if (tcCode !== 0) {
    const oppCode = 3 - tcCode;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0 || e[x] === E_OFF) continue;
      const nk = turncoatAtCell[nb[c4 + d]];
      if (nk >= 0 && effTcCode(st, turncoat[nk]) === oppCode) {
        if (!setEdge(x, E_OFF)) return false;
      }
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
  if (tcCode !== 0) {
    const oppCode = 3 - tcCode;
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
            if (nk >= 0 && effTcCode(st, turncoat[nk]) === oppCode) return false;
            cur = nxt;
          } else {
            if (nk >= 0 && effTcCode(st, turncoat[nk]) === oppCode) {
              if (!setEdge(x, E_OFF)) return false;
            }
            break;
          }
        }
      }
    }
  }
  return true;
}

/**
 * Global Turncoat path propagator for exact search (`js/logic.js`):
 *   - Rejects any mixed straight shaft, consecutive same-type clued shafts around >= 1 turn,
 *     or closed cycle with an odd number >= 3 of clued shafts.
 *   - Deduces gray badge types (`st.tcColor`) along any drawn path containing a colored badge.
 *   - Forbids any unknown edge that would immediately merge two same-type endpoints around a turn,
 *     enter a same-type badge after turning, extend a straight shaft directly into an opposite badge/shaft,
 *     or close an all-gray path into an odd-clued-segment cycle.
 */
export function propagateTurncoatGlobal(P, st, setEdge) {
  const { ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const tcColor = st.tcColor || null;
  const fast = scanTurncoatFast(P, e, true, tcColor, Boolean(tcColor), true);
  if (fast.conflict) return false;

  // If any gray badges just learned their forced color from drawn paths, propagate their local constraints
  if (fast.colorsChanged > 0) {
    for (let ci = 0; ci < fast.colorsChanged; ci++) {
      if (!propagateTurncoatClue(P, st, tcChangedClueBuf[ci], setEdge)) return false;
    }
  }

  const stamp = tcEpStamp;
  const epCount = fast.epCount;
  for (let ei = 0; ei < epCount; ei++) {
    const u = tcEpListBuf[ei];
    const lastType = tcEpTypeBuf[u];
    const epSegCnt = tcEpSegCntBuf[u];
    if (lastType === 0 && epSegCnt === 0) continue;
    const epInDir = tcEpInDirBuf[u];
    const epTurned = tcEpTurnedBuf[u] !== 0;
    const epPathId = tcEpPathIdBuf[u];
    const u4 = u * 4;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      const w = nb[u4 + d];
      const afterTurn = epTurned || d !== epInDir;
      const wk = turncoatAtCell[w];
      const wCode = wk >= 0 ? effTcCode(st, turncoat[wk]) : 0;

      if (lastType === 0) {
        // All-gray clued path: cannot close onto itself with an odd number >= 3 of clued segments
        if (tcEpStampBuf[w] === stamp && tcEpPathIdBuf[w] === epPathId) {
          const mergeStraight = !afterTurn && tcEpTurnedBuf[w] === 0 && tcEpInDirBuf[w] === (d ^ 2);
          const finalSegs = mergeStraight ? epSegCnt - 1 : epSegCnt;
          if (finalSegs >= 3 && (finalSegs & 1) === 1) {
            if (!setEdge(x, E_OFF)) return false;
          }
        }
        continue;
      }

      if (!afterTurn) {
        if (wCode !== 0 && wCode !== lastType) {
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
        if (wCode === lastType) {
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
  const fast = scanTurncoatFast(P, e, false, st.tcColor || null, false, true);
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

function tcLabel(t) {
  return t === 'A' ? 'circle' : t === 'B' ? 'diamond' : 'gray badge';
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

const tcEdgeSeen = createStampSet();
const tcVisSet = createStampSet();
let tcLastScan = null;
let tcBfsQBuf = new Int32Array(0);
let tcBfsParentBuf = new Int32Array(0);
let tcBfsParentEdgeBuf = new Int32Array(0);

function ensureTcBfsScratch(N) {
  if (tcBfsQBuf.length < N) {
    tcBfsQBuf = new Int32Array(N);
    tcBfsParentBuf = new Int32Array(N);
    tcBfsParentEdgeBuf = new Int32Array(N);
  }
}

/**
 * Populate or reuse the zero-allocation Turncoat path/degree scan for this step.
 * Guarded by `tcScanGuard` so nested `imagine`/`tryEdge` calls automatically invalidate outer `stepCache`.
 */
function ensureTcScan(P, st, opts) {
  const sc = opts && opts.stepCache;
  if (sc && sc.tcGen === tcScanGuard.current && tcLastScan) return tcLastScan;
  tcLastScan = scanTurncoatForRules(P, st.e, st.tcColor || null);
  if (sc) sc.tcGen = tcScanGuard.current;
  return tcLastScan;
}

const codeToType = (code) => (code === 1 ? 'A' : (code === 2 ? 'B' : null));
const codeToColorVal = (code) => (code === 1 ? WHITE : BLACK);

// ------------------------------------------------------------ Gray type-deduction rules

/**
 * Beginner (weight 2): An unresolved gray badge sharing a drawn straight E_ON segment with
 * a known circle or diamond must share its type.
 */
export function findTcGraySameSeg(P, st) {
  if (!st.hasGrayTurncoat || !st.tcColor) return [];
  const { ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const out = [];
  const seen = new Uint8Array(turncoat.length);

  for (let k = 0; k < turncoat.length; k++) {
    const tc = turncoat[k];
    if (effTcCode(st, tc) !== 0 || seen[k]) continue;
    const c4 = tc.cell * 4;
    let axisDirs = null;
    if ((ed[c4] >= 0 && e[ed[c4]] === E_ON) || (ed[c4 + 2] >= 0 && e[ed[c4 + 2]] === E_ON)) axisDirs = [0, 2];
    else if ((ed[c4 + 1] >= 0 && e[ed[c4 + 1]] === E_ON) || (ed[c4 + 3] >= 0 && e[ed[c4 + 3]] === E_ON)) axisDirs = [1, 3];
    if (!axisDirs) continue;

    let knownIdx = -1;
    let knownCode = 0;
    const grayIdxs = [k];
    for (let di = 0; di < 2; di++) {
      const d = axisDirs[di];
      let u = tc.cell;
      while (true) {
        const x = ed[u * 4 + d];
        if (x < 0 || e[x] !== E_ON) break;
        u = nb[u * 4 + d];
        const ku = turncoatAtCell[u];
        if (ku >= 0) {
          const kc = effTcCode(st, turncoat[ku]);
          if (kc !== 0) {
            if (knownCode === 0) { knownCode = kc; knownIdx = ku; }
            else if (knownCode !== kc) return []; // contradictory board
          } else if (!seen[ku]) {
            grayIdxs.push(ku);
          }
        }
      }
    }
    if (knownCode !== 0) {
      const colVal = codeToColorVal(knownCode);
      const sets = [];
      for (let gi = 0; gi < grayIdxs.length; gi++) {
        const gk = grayIdxs[gi];
        seen[gk] = 1;
        sets.push(['tcg', turncoat[gk].cell, colVal]);
      }
      out.push({
        sets,
        info: {
          tcIdx: knownIdx,
          cell: turncoat[knownIdx].cell,
          t: codeToType(knownCode),
          grayCell: tc.cell,
          grayCount: grayIdxs.length,
        },
      });
    }
  }
  return out;
}

/**
 * Beginner (weight 4): Along a drawn E_ON open path or closed loop, the next badged straight
 * segment after one or more turns from a known circle/diamond segment must be the opposite type.
 */
export function findTcGrayPathTurn(P, st) {
  if (!st.hasGrayTurncoat || !st.tcColor) return [];
  const { N, numEdges, ed, nb, edgeA, edgeB, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const deg = new Uint8Array(N);
  const visE = new Uint8Array(numEdges);
  for (let x = 0; x < numEdges; x++) {
    if (e[x] === E_ON) { deg[edgeA[x]]++; deg[edgeB[x]]++; }
  }
  const out = [];
  const emitted = new Uint8Array(turncoat.length);

  const trace = (startU, startD, isCycle) => {
    const segs = []; // { code, anchorIdx, grays: [k, ...] }
    let cur = startU;
    let dir = startD;
    let segHas = false;
    let segCode = 0;
    let segAnchor = -1;
    let segGrays = [];

    const addU = (u) => {
      const k = turncoatAtCell[u];
      if (k < 0) return true;
      segHas = true;
      const kc = effTcCode(st, turncoat[k]);
      if (kc !== 0) {
        if (segCode !== 0 && segCode !== kc) return false;
        if (segCode === 0) { segCode = kc; segAnchor = k; }
      } else {
        segGrays.push(k);
      }
      return true;
    };

    const flushSeg = () => {
      if (segHas) {
        segs.push({ code: segCode, anchorIdx: segAnchor, grays: segGrays });
        segHas = false;
        segCode = 0;
        segAnchor = -1;
        segGrays = [];
      }
    };

    if (!isCycle && !addU(cur)) return;
    while (true) {
      const x = ed[cur * 4 + dir];
      if (x < 0 || e[x] !== E_ON || visE[x]) break;
      visE[x] = 1;
      cur = nb[cur * 4 + dir];
      if (!addU(cur)) return;
      if (deg[cur] !== 2) { flushSeg(); break; }
      const xFwd = ed[cur * 4 + dir];
      if (xFwd >= 0 && e[xFwd] === E_ON) {
        if (isCycle && cur === startU) { flushSeg(); break; }
        continue;
      }
      flushSeg();
      if (isCycle && cur === startU) break;
      const p0 = (dir + 1) & 3, p1 = (dir + 3) & 3;
      const c4 = cur * 4;
      if (ed[c4 + p0] >= 0 && e[ed[c4 + p0]] === E_ON) dir = p0;
      else if (ed[c4 + p1] >= 0 && e[ed[c4 + p1]] === E_ON) dir = p1;
      else break;
    }

    const m = segs.length;
    if (m < 2) return;
    const checkPair = (knownSeg, targetSeg) => {
      if (knownSeg.code === 0 || targetSeg.code !== 0 || !targetSeg.grays.length) return;
      const oppCode = 3 - knownSeg.code;
      const oppVal = codeToColorVal(oppCode);
      const sets = [];
      let firstGray = -1;
      for (let i = 0; i < targetSeg.grays.length; i++) {
        const gk = targetSeg.grays[i];
        if (emitted[gk]) continue;
        emitted[gk] = 1;
        if (firstGray < 0) firstGray = gk;
        sets.push(['tcg', turncoat[gk].cell, oppVal]);
      }
      if (sets.length) {
        out.push({
          sets,
          info: {
            tcIdx: knownSeg.anchorIdx,
            cell: turncoat[knownSeg.anchorIdx].cell,
            t: codeToType(knownSeg.code),
            grayCell: turncoat[firstGray].cell,
            deduceT: codeToType(oppCode),
            grayCount: sets.length,
          },
        });
      }
    };

    for (let i = 0; i + 1 < m; i++) {
      checkPair(segs[i], segs[i + 1]);
      checkPair(segs[i + 1], segs[i]);
    }
    if (isCycle && m >= 2) {
      checkPair(segs[m - 1], segs[0]);
      checkPair(segs[0], segs[m - 1]);
    }
  };

  for (let u = 0; u < N; u++) {
    const du = deg[u];
    if (du === 0 || du === 2) continue;
    const u4 = u * 4;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_ON && !visE[x]) trace(u, d, false);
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
    if (!visE[ed[u4 + d0]]) trace(u, d0, true);
  }
  return out;
}

/**
 * Medium (weight 7): Gray badge touching a colored badge/shaft in line — on every viable straight
 * axis of an unresolved gray badge, if its immediate straight step enters a known badge/shaft (or
 * turns into a known endpoint), and all viable axes force the same type T, the gray badge must be T.
 */
export function findTcGrayAdjAxis(P, st, opts = null) {
  if (!st.hasGrayTurncoat || !st.tcColor) return [];
  const { ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const scan = ensureTcScan(P, st, opts);
  if (scan.conflict) return [];
  const { deg, stamp, epStamp, epType, epTurned, epInDir, epLastCell } = scan;
  const out = [];

  const axisForcedColor = (tc, isVert) => {
    const d1 = isVert ? 0 : 1, d2 = isVert ? 2 : 3;
    const p0 = isVert ? 1 : 0, p1 = isVert ? 3 : 2;
    const c4 = tc.cell * 4;
    const x1 = ed[c4 + d1], x2 = ed[c4 + d2];
    if (x1 < 0 || x2 < 0 || e[x1] === E_OFF || e[x2] === E_OFF) return { viable: false };
    const xp0 = ed[c4 + p0], xp1 = ed[c4 + p1];
    if ((xp0 >= 0 && e[xp0] === E_ON) || (xp1 >= 0 && e[xp1] === E_ON)) return { viable: false };

    let forced = 0; // 0 = undecided, 1 = A, 2 = B, -1 = conflict
    let srcCell = -1;
    let srcT = '';
    let viaTurn = false;

    const noteForce = (code, sCell, sT, turned) => {
      if (forced === -1) return;
      if (forced === 0) { forced = code; srcCell = sCell; srcT = sT; viaTurn = turned; }
      else if (forced !== code) forced = -1;
    };

    for (let di = 0; di < 2; di++) {
      const d = di === 0 ? d1 : d2;
      const n = nb[c4 + d];
      if (st.cell && st.cell[n] === CELL_OFF) return { viable: false };
      if (deg[n] >= 2 && e[ed[c4 + d]] !== E_ON) return { viable: false };
      const nk = turncoatAtCell[n];
      if (nk >= 0) {
        const nCode = effTcCode(st, turncoat[nk]);
        if (nCode !== 0) noteForce(nCode, n, codeToType(nCode), false);
      } else if (e[ed[c4 + d]] === E_UNKNOWN && epStamp[n] === stamp && epType[n] !== 0) {
        const nCode = epType[n];
        const oppD = d ^ 2;
        if (epInDir[n] === oppD && epTurned[n] === 0) {
          noteForce(nCode, epLastCell[n], codeToType(nCode), false);
        } else {
          noteForce(3 - nCode, epLastCell[n], codeToType(nCode), true);
        }
      }
    }
    if (forced === -1) return { viable: false };
    return { viable: true, forced, srcCell, srcT, viaTurn };
  };

  for (let k = 0; k < turncoat.length; k++) {
    const tc = turncoat[k];
    if (effTcCode(st, tc) !== 0) continue;
    const vRes = axisForcedColor(tc, true);
    const hRes = axisForcedColor(tc, false);
    if (!vRes.viable && !hRes.viable) continue;

    let deduce = 0;
    let mode = '';
    let src1 = -1, src1T = '', src2 = -1, src2T = '', viaTurn = false;
    if (vRes.viable && !hRes.viable) {
      if (vRes.forced !== 0) {
        deduce = vRes.forced; mode = 'oneAxis';
        src1 = vRes.srcCell; src1T = vRes.srcT; viaTurn = vRes.viaTurn;
      }
    } else if (hRes.viable && !vRes.viable) {
      if (hRes.forced !== 0) {
        deduce = hRes.forced; mode = 'oneAxis';
        src1 = hRes.srcCell; src1T = hRes.srcT; viaTurn = hRes.viaTurn;
      }
    } else if (vRes.forced !== 0 && vRes.forced === hRes.forced) {
      deduce = vRes.forced; mode = 'bothAxes';
      src1 = vRes.srcCell; src1T = vRes.srcT;
      src2 = hRes.srcCell; src2T = hRes.srcT;
      viaTurn = vRes.viaTurn || hRes.viaTurn;
    }

    if (deduce !== 0) {
      out.push({
        sets: [['tcg', tc.cell, codeToColorVal(deduce)]],
        info: {
          tcIdx: k,
          cell: tc.cell,
          t: codeToType(deduce),
          mode,
          src1,
          src1T,
          src2,
          src2T,
          viaTurn,
        },
      });
    }
  }
  return out;
}

/**
 * Medium (weight 11): Gray badge 1-step type elimination — if assuming a gray badge is one type
 * (circle or diamond) immediately creates a local straight-shaft or 1-step forced-turn conflict on
 * BOTH horizontal and vertical axes, the gray badge must be the other type.
 */
export function findTcGrayOneColor(P, st, opts = null) {
  if (!st.hasGrayTurncoat || !st.tcColor) return [];
  const { ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const scan = ensureTcScan(P, st, opts);
  if (scan.conflict) return [];
  const { deg, stamp, epStamp, epType, epTurned, epInDir, epLastCell } = scan;
  const out = [];

  const axisFail = (tc, tCode, isVert) => {
    const d1 = isVert ? 0 : 1, d2 = isVert ? 2 : 3;
    const p0 = isVert ? 1 : 0, p1 = isVert ? 3 : 2;
    const c4 = tc.cell * 4;
    const x1 = ed[c4 + d1], x2 = ed[c4 + d2];
    if (x1 < 0 || x2 < 0 || e[x1] === E_OFF || e[x2] === E_OFF) return { reason: 'blocked', otherCell: -1 };
    const xp0 = ed[c4 + p0], xp1 = ed[c4 + p1];
    if ((xp0 >= 0 && e[xp0] === E_ON) || (xp1 >= 0 && e[xp1] === E_ON)) return { reason: 'blocked', otherCell: -1 };

    for (let di = 0; di < 2; di++) {
      const d = di === 0 ? d1 : d2;
      const x = ed[c4 + d];
      const n = nb[c4 + d];
      if (st.cell && st.cell[n] === CELL_OFF) return { reason: 'blocked', otherCell: -1 };
      const nk = turncoatAtCell[n];
      const nCode = nk >= 0 ? effTcCode(st, turncoat[nk]) : 0;
      if (nCode !== 0 && nCode !== tCode) return { reason: 'hitOpp', otherCell: n, otherT: codeToType(nCode) };

      if (e[x] === E_UNKNOWN) {
        if (deg[n] >= 2) return { reason: 'branch', otherCell: n };
        if (epStamp[n] === stamp && epType[n] !== 0) {
          const oppD = d ^ 2;
          const nt = epType[n];
          if (epInDir[n] === oppD) {
            if (nt !== tCode && epTurned[n] === 0) return { reason: 'hitOppShaft', otherCell: epLastCell[n], otherT: codeToType(nt), pivot: n };
            if (nt === tCode && epTurned[n] !== 0) return { reason: 'hitSameTurn', otherCell: epLastCell[n], otherT: codeToType(nt), pivot: n };
          } else if (nt === tCode) {
            return { reason: 'hitSameTurn', otherCell: epLastCell[n], otherT: codeToType(nt), pivot: n };
          }
        }
        if (deg[n] === 0 && nk < 0) {
          const oppD = d ^ 2;
          let openDir = -1, openCnt = 0;
          for (let dd = 0; dd < 4; dd++) {
            if (dd === oppD) continue;
            if (!isBlockedExit(P, st, n, dd)) { openDir = dd; openCnt++; }
          }
          if (openCnt === 0) return { reason: 'deadNeighbor', otherCell: n };
          if (openCnt === 1) {
            const w = nb[n * 4 + openDir];
            const wk = turncoatAtCell[w];
            const wCode = wk >= 0 ? effTcCode(st, turncoat[wk]) : 0;
            if (openDir === d) {
              if (wCode !== 0 && wCode !== tCode) return { reason: 'forcedOpp', otherCell: w, otherT: codeToType(wCode), pivot: n };
            } else {
              if (wCode === tCode) return { reason: 'forcedSameTurn', otherCell: w, otherT: codeToType(wCode), pivot: n };
              if (epStamp[w] === stamp && epType[w] === tCode) return { reason: 'forcedSameTurn', otherCell: epLastCell[w], otherT: codeToType(epType[w]), pivot: n };
            }
          }
        }
      } else if (e[x] === E_ON && deg[n] === 1 && nk < 0) {
        const oppD = d ^ 2;
        let openDir = -1, openCnt = 0;
        for (let dd = 0; dd < 4; dd++) {
          if (dd === oppD) continue;
          if (!isBlockedExit(P, st, n, dd)) { openDir = dd; openCnt++; }
        }
        if (openCnt === 1) {
          const w = nb[n * 4 + openDir];
          const wk = turncoatAtCell[w];
          const wCode = wk >= 0 ? effTcCode(st, turncoat[wk]) : 0;
          if (openDir === d) {
            if (wCode !== 0 && wCode !== tCode) return { reason: 'forcedOpp', otherCell: w, otherT: codeToType(wCode), pivot: n };
          } else {
            if (wCode === tCode) return { reason: 'forcedSameTurn', otherCell: w, otherT: codeToType(wCode), pivot: n };
            if (epStamp[w] === stamp && epType[w] === tCode) return { reason: 'forcedSameTurn', otherCell: epLastCell[w], otherT: codeToType(epType[w]), pivot: n };
          }
        }
      }
    }
    return null;
  };

  for (let k = 0; k < turncoat.length; k++) {
    const tc = turncoat[k];
    if (effTcCode(st, tc) !== 0) continue;
    const fAV = axisFail(tc, 1, true), fAH = axisFail(tc, 1, false);
    const fBV = axisFail(tc, 2, true), fBH = axisFail(tc, 2, false);
    const aDead = Boolean(fAV && fAH);
    const bDead = Boolean(fBV && fBH);
    if (aDead === bDead) continue;
    const deduceCode = aDead ? 2 : 1;
    const fV = aDead ? fAV : fBV;
    const fH = aDead ? fAH : fBH;
    out.push({
      sets: [['tcg', tc.cell, codeToColorVal(deduceCode)]],
      info: {
        tcIdx: k,
        cell: tc.cell,
        t: codeToType(deduceCode),
        elimT: codeToType(3 - deduceCode),
        vReason: fV.reason,
        hReason: fH.reason,
        vOther: fV.otherCell ?? -1,
        hOther: fH.otherCell ?? -1,
        vOtherT: fV.otherT || null,
        hOtherT: fH.otherT || null,
        vPivot: fV.pivot ?? -1,
        hPivot: fH.pivot ?? -1,
      },
    });
  }
  return out;
}

// ------------------------------------------------------------ Beginner rules

/**
 * Beginner (weight 3): A Turncoat badge on a board/void edge where one axis is statically missing
 * must run straight along the open border axis.
 */
export function findTcBorder(P, st) {
  if (!P.hasTurncoat) return [];
  const { turncoat, tcBorderIndices } = P;
  if (!tcBorderIndices || !tcBorderIndices.length) return [];
  const e = st.e;
  const out = [];
  for (let bi = 0; bi < tcBorderIndices.length; bi++) {
    const k = tcBorderIndices[bi];
    const tc = turncoat[k];
    const isVert = tc.rayE[0].length > 0 && tc.rayE[2].length > 0;
    const d1 = isVert ? 0 : 1, d2 = isVert ? 2 : 3;
    const p0 = isVert ? 1 : 0, p1 = isVert ? 3 : 2;
    const sets = [];
    pushUniqueSet(sets, e, tc.rayE[d1][0], E_ON);
    pushUniqueSet(sets, e, tc.rayE[d2][0], E_ON);
    if (tc.rayE[p0].length > 0) pushUniqueSet(sets, e, tc.rayE[p0][0], E_OFF);
    if (tc.rayE[p1].length > 0) pushUniqueSet(sets, e, tc.rayE[p1][0], E_OFF);
    if (sets.length) {
      out.push({ sets, info: { tcIdx: k, cell: tc.cell, t: effTcType(st, tc), isVert } });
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
  const { ed, turncoat } = P;
  const pairs = st.hasGrayTurncoat ? P.tcAdjPairs : P.tcAdjOppositePairs;
  if (!pairs || !pairs.length) return [];
  const e = st.e;
  const out = [];
  for (let pi = 0; pi < pairs.length; pi++) {
    const { k, kb, dir, xBetween } = pairs[pi];
    const a = turncoat[k], b = turncoat[kb];
    const c1 = effTcCode(st, a), c2 = effTcCode(st, b);
    if (c1 === 0 || c2 === 0 || c1 === c2) continue;
    const [p0, p1] = PERP_DIRS[dir];
    const oppDir = dir ^ 2;
    const sets = [];
    pushUniqueSet(sets, e, xBetween, E_OFF);
    const aBack = ed[a.cell * 4 + oppDir];
    const bFwd = ed[b.cell * 4 + dir];
    if (aBack >= 0) pushUniqueSet(sets, e, aBack, E_OFF);
    if (bFwd >= 0) pushUniqueSet(sets, e, bFwd, E_OFF);
    for (let bi = 0; bi < 2; bi++) {
      const u4 = (bi === 0 ? a.cell : b.cell) * 4;
      const ep0 = ed[u4 + p0], ep1 = ed[u4 + p1];
      if (ep0 >= 0) pushUniqueSet(sets, e, ep0, E_ON);
      if (ep1 >= 0) pushUniqueSet(sets, e, ep1, E_ON);
    }
    if (sets.length) {
      const perpVert = p0 === 0 || p0 === 2;
      out.push({
        sets,
        info: {
          tcIdx: k, cell: a.cell, t: codeToType(c1),
          otherIdx: kb, otherCell: b.cell, otherT: codeToType(c2), perpVert,
        },
      });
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
      out.push({ sets, info: { tcIdx: k, cell: tc.cell, t: effTcType(st, tc), isVert, mode } });
    }
  }
  return out;
}

/**
 * Beginner (weight 5): An active straight run through a Turncoat badge cannot extend straight
 * into an opposite-type badge directly ahead or merge collinearly across a 1-edge gap into
 * an opposite-type straight shaft.
 */
export function findTcOppositeBlocker(P, st) {
  if (!P.hasTurncoat) return [];
  const { ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const out = [];
  tcEdgeSeen.next(P.numEdges);
  for (let k = 0; k < turncoat.length; k++) {
    const tc = turncoat[k];
    const tCode = effTcCode(st, tc);
    if (tCode === 0) continue;
    const oppCode = 3 - tCode;
    const c4 = tc.cell * 4;
    const isV = ed[c4] >= 0 && ed[c4 + 2] >= 0 && e[ed[c4]] === E_ON && e[ed[c4 + 2]] === E_ON;
    const isH = ed[c4 + 1] >= 0 && ed[c4 + 3] >= 0 && e[ed[c4 + 1]] === E_ON && e[ed[c4 + 3]] === E_ON;
    if (!isV && !isH) continue;
    for (let di = 0; di < 2; di++) {
      const d = isV ? (di === 0 ? 0 : 2) : (di === 0 ? 1 : 3);
      const [p0, p1] = PERP_DIRS[d];
      let cur = tc.cell;
      while (true) {
        if (cur !== tc.cell) {
          const ep0 = ed[cur * 4 + p0], ep1 = ed[cur * 4 + p1];
          if ((ep0 >= 0 && e[ep0] === E_ON) || (ep1 >= 0 && e[ep1] === E_ON)) break;
        }
        const x = ed[cur * 4 + d];
        if (x < 0 || e[x] === E_OFF) break;
        const nxt = nb[cur * 4 + d];
        if (e[x] === E_ON) { cur = nxt; continue; }
        const nk = turncoatAtCell[nxt];
        if (nk >= 0 && effTcCode(st, turncoat[nk]) === oppCode) {
          if (!tcEdgeSeen.testAndAdd(x)) {
            out.push({
              sets: [['e', x, E_OFF]],
              info: {
                mode: 'badge',
                tcIdx: k, cell: tc.cell, t: codeToType(tCode),
                otherIdx: nk, otherCell: nxt, otherT: codeToType(oppCode), edge: x,
              },
            });
          }
          break;
        }
        // Check for a collinear opposite-type straight shaft immediately past the 1-edge gap `x`
        let w = nxt;
        let oppHit = -1;
        while (true) {
          const w4 = w * 4;
          const ep0 = ed[w4 + p0], ep1 = ed[w4 + p1];
          if ((ep0 >= 0 && e[ep0] === E_ON) || (ep1 >= 0 && e[ep1] === E_ON)) break;
          const wx = ed[w4 + d];
          if (wx < 0 || e[wx] !== E_ON) break;
          w = nb[w4 + d];
          const wk = turncoatAtCell[w];
          if (wk >= 0) {
            const wc = effTcCode(st, turncoat[wk]);
            if (wc === oppCode) oppHit = wk;
            break;
          }
        }
        if (oppHit >= 0 && !tcEdgeSeen.testAndAdd(x)) {
          out.push({
            sets: [['e', x, E_OFF]],
            info: {
              mode: 'shafts',
              tcIdx: k, cell: tc.cell, t: codeToType(tCode),
              otherIdx: oppHit, otherCell: turncoat[oppHit].cell, otherT: codeToType(oppCode), edge: x,
            },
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
 */
export function findTcNoSameTurn(P, st, opts = null) {
  if (!P.hasTurncoat) return [];
  const { ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const scan = ensureTcScan(P, st, opts);
  if (scan.conflict || scan.epCount === 0) return [];
  const {
    epCount, stamp, epStamp, epType, epTurned, epInDir,
    epPathId, epSegCnt, epLastIdx, epLastCell, epList,
  } = scan;
  const out = [];
  tcEdgeSeen.next(P.numEdges);

  for (let ei = 0; ei < epCount; ei++) {
    const u = epList[ei];
    const tCode = epType[u];
    if (tCode === 0) continue;
    const tStr = codeToType(tCode);
    const turnedU = epTurned[u] !== 0;
    const inDirU = epInDir[u];
    const pathIdU = epPathId[u];
    const segCntU = epSegCnt[u];
    const lastIdxU = epLastIdx[u];
    const lastCellU = epLastCell[u];
    const u4 = u * 4;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN || tcEdgeSeen.has(x)) continue;
      const w = nb[u4 + d];
      const afterTurn = turnedU || d !== inDirU;
      const wk = turncoatAtCell[w];

      if (!afterTurn) continue;

      if (wk >= 0 && effTcCode(st, turncoat[wk]) === tCode) {
        tcEdgeSeen.add(x);
        out.push({
          sets: [['e', x, E_OFF]],
          info: {
            mode: 'enterSameBadge',
            tcIdx: lastIdxU,
            cell: lastCellU,
            t: tStr,
            otherIdx: wk,
            otherCell: w,
            otherT: tStr,
            pivot: u,
            edge: x,
          },
        });
        continue;
      }

      if (epStamp[w] === stamp && epType[w] === tCode) {
        if (epPathId[w] !== pathIdU || segCntU >= 2) {
          tcEdgeSeen.add(x);
          out.push({
            sets: [['e', x, E_OFF]],
            info: {
              mode: epPathId[w] === pathIdU ? 'closeSameEnd' : 'mergeSameEnd',
              tcIdx: lastIdxU,
              cell: lastCellU,
              t: tStr,
              otherIdx: epLastIdx[w],
              otherCell: epLastCell[w],
              otherT: codeToType(epType[w]),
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
export function findTcSameAdjBridge(P, st, opts = null) {
  if (!P.hasTurncoat) return [];
  const { ed, nb, turncoat, turncoatAtCell } = P;
  const pairs = st.hasGrayTurncoat ? P.tcAdjPairs : P.tcAdjSamePairs;
  if (!pairs || !pairs.length) return [];
  const e = st.e;
  const deg = ensureTcScan(P, st, opts).deg;
  const out = [];
  tcEdgeSeen.next(P.numEdges);

  const countOtherOpen = (u, skipD1, skipD2) => {
    let cnt = 0;
    for (let d = 0; d < 4; d++) {
      if (d === skipD1 || d === skipD2) continue;
      if (!isBlockedExit(P, st, u, d)) cnt++;
    }
    return cnt;
  };

  for (let pi = 0; pi < pairs.length; pi++) {
    const { k, kb: vk, dir: dirUV, xBetween: x } = pairs[pi];
    if (e[x] !== E_UNKNOWN || tcEdgeSeen.has(x)) continue;
    const tc = turncoat[k];
    const c1 = effTcCode(st, tc), c2 = effTcCode(st, turncoat[vk]);
    if (c1 === 0 || c1 !== c2) continue;
    const v = turncoat[vk].cell;
    if (deg[tc.cell] !== 0 || deg[v] !== 0) continue;

    for (let p = 0; p < 2; p++) {
      const d = dirUV === 1 ? (p === 0 ? 0 : 2) : (p === 0 ? 1 : 3);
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
        tcEdgeSeen.add(x);
        out.push({
          sets: [['e', x, E_ON]],
          info: {
            tcIdx: k,
            cell: tc.cell,
            t: codeToType(c1),
            otherIdx: vk,
            otherCell: v,
            otherT: codeToType(c2),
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
  return out;
}

/**
 * Medium (weight 12): One-sided axis — an unresolved Turncoat badge cannot run along an axis
 * if drawing its two incident edges on that axis immediately creates a mixed straight shaft
 * or a same-type turn violation (including via an immediate forced 1-exit turn at its neighbor).
 * Also catches an unresolved gray badge sandwiched between an adjacent circle and diamond on one axis.
 */
export function findTcOneSidedAxis(P, st, opts = null) {
  if (!P.hasTurncoat) return [];
  const { ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const scan = ensureTcScan(P, st, opts);
  if (scan.conflict) return [];
  const { deg, stamp, epStamp, epType, epTurned, epInDir, epLastIdx, epLastCell } = scan;
  const out = [];

  const axisFailure = (tc, tCode, isVert) => {
    const d1 = isVert ? 0 : 1, d2 = isVert ? 2 : 3;
    const p0 = isVert ? 1 : 0, p1 = isVert ? 3 : 2;
    const c4 = tc.cell * 4;
    const x1 = ed[c4 + d1], x2 = ed[c4 + d2];
    if (x1 < 0 || x2 < 0 || e[x1] === E_OFF || e[x2] === E_OFF) return { reason: 'blocked' };
    const xp0 = ed[c4 + p0], xp1 = ed[c4 + p1];
    if ((xp0 >= 0 && e[xp0] === E_ON) || (xp1 >= 0 && e[xp1] === E_ON)) return { reason: 'blocked' };

    let graySeenCode = 0;
    let graySeenCell = -1;
    let graySeenT = '';

    for (let di = 0; di < 2; di++) {
      const d = di === 0 ? d1 : d2;
      const n = nb[c4 + d];
      if (st.cell && st.cell[n] === CELL_OFF) return { reason: 'blocked' };
      const nk = turncoatAtCell[n];
      const nCode = nk >= 0 ? effTcCode(st, turncoat[nk]) : 0;
      if (tCode !== 0 && nCode !== 0 && nCode !== tCode) {
        return { reason: 'hitOpp', otherIdx: nk, otherCell: n, otherT: codeToType(nCode) };
      }
      if (deg[n] >= 2) return { reason: 'branch', pivot: n };

      if (tCode === 0) {
        let reqCode = 0, reqCell = -1, reqIdx = -1, reqT = '';
        if (nCode !== 0) {
          reqCode = nCode; reqCell = n; reqIdx = nk; reqT = codeToType(nCode);
        } else if (epStamp[n] === stamp && epType[n] !== 0) {
          const oppD = d ^ 2;
          const nt = epType[n];
          if (epInDir[n] === oppD && epTurned[n] === 0) {
            reqCode = nt; reqCell = epLastCell[n]; reqIdx = epLastIdx[n]; reqT = codeToType(nt);
          } else {
            reqCode = 3 - nt; reqCell = epLastCell[n]; reqIdx = epLastIdx[n]; reqT = codeToType(nt);
          }
        }
        if (reqCode !== 0) {
          if (graySeenCode !== 0 && graySeenCode !== reqCode) {
            return {
              reason: 'grayMixedAxis',
              otherIdx: reqIdx,
              otherCell: reqCell,
              otherT: reqT,
              pivot: graySeenCell,
              pivotT: graySeenT,
            };
          }
          graySeenCode = reqCode;
          graySeenCell = reqCell;
          graySeenT = reqT;
        }
      } else if (epStamp[n] === stamp) {
        const oppD = d ^ 2;
        const nType = epType[n];
        if (epInDir[n] === oppD) {
          if (nType !== 0 && nType !== tCode && epTurned[n] === 0) {
            return { reason: 'hitOppShaft', otherIdx: epLastIdx[n], otherCell: epLastCell[n], otherT: codeToType(nType), pivot: n };
          }
          if (nType === tCode && epTurned[n] !== 0) {
            return { reason: 'hitSameTurn', otherIdx: epLastIdx[n], otherCell: epLastCell[n], otherT: codeToType(nType), pivot: n };
          }
        } else if (nType === tCode) {
          return { reason: 'hitSameTurn', otherIdx: epLastIdx[n], otherCell: epLastCell[n], otherT: codeToType(nType), pivot: n };
        }
      }
      if (deg[n] === 0 && nk < 0) {
        const oppD = d ^ 2;
        let openDir = -1, openCnt = 0;
        for (let dd = 0; dd < 4; dd++) {
          if (dd === oppD) continue;
          if (!isBlockedExit(P, st, n, dd)) { openDir = dd; openCnt++; }
        }
        if (openCnt === 0) return { reason: 'deadNeighbor', pivot: n };
        if (openCnt === 1 && tCode !== 0) {
          const w = nb[n * 4 + openDir];
          const wk = turncoatAtCell[w];
          const wCode = wk >= 0 ? effTcCode(st, turncoat[wk]) : 0;
          if (openDir === d) {
            if (wCode !== 0 && wCode !== tCode) {
              return { reason: 'forcedOpp', otherIdx: wk, otherCell: w, otherT: codeToType(wCode), pivot: n };
            }
          } else {
            if (wCode === tCode) {
              return { reason: 'forcedSameTurn', otherIdx: wk, otherCell: w, otherT: codeToType(wCode), pivot: n };
            }
            if (epStamp[w] === stamp && epType[w] === tCode) {
              return { reason: 'forcedSameTurn', otherIdx: epLastIdx[w], otherCell: epLastCell[w], otherT: codeToType(epType[w]), pivot: n };
            }
          }
        }
      }
    }
    return null;
  };

  for (let k = 0; k < turncoat.length; k++) {
    const tc = turncoat[k];
    if (deg[tc.cell] !== 0) continue;
    const tCode = effTcCode(st, tc);
    const failV = axisFailure(tc, tCode, true);
    const failH = axisFailure(tc, tCode, false);
    if (Boolean(failV) === Boolean(failH)) continue;
    const liveVert = !failV;
    const fail = failV || failH;
    if (fail.reason === 'blocked') continue;

    const c4 = tc.cell * 4;
    const d1 = liveVert ? 0 : 1, d2 = liveVert ? 2 : 3;
    const p0 = liveVert ? 1 : 0, p1 = liveVert ? 3 : 2;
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
          t: effTcType(st, tc),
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
export function findTcColorCorridor(P, st, opts = null) {
  if (!P.hasTurncoat) return [];
  const { N, ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const scan = ensureTcScan(P, st, opts);
  if (scan.conflict) return [];
  const {
    epCount, stamp, deg, epStamp, epType, epTurned, epInDir,
    epPathId, epSegCnt, epLastIdx, epLastCell, epList,
  } = scan;
  const out = [];
  tcEdgeSeen.next(P.numEdges);

  const traceCorridor = (u, d0, startCode, startType, startTcIdx, initTurned, epPathIdU, epSegCountU, forbidE1, forbidE2, trailOut = null) => {
    let cur = nb[u * 4 + d0];
    if (st.cell && st.cell[cur] === CELL_OFF) return null;
    let curDir = d0;
    let turned = initTurned;
    let steps = 1;
    const vStamp = tcVisSet.next(N);
    const vis = tcVisSet.raw;
    vis[u] = vStamp;

    while (steps <= N) {
      if (cur === u) {
        if (startTcIdx >= 0 && steps >= 2) {
          if (curDir === d0) {
            return { kind: 'corridorSame', otherIdx: startTcIdx, otherCell: u, otherT: startType, steps };
          }
          return { kind: 'corridorTurnClue', otherIdx: startTcIdx, otherCell: u, otherT: startType, steps };
        }
        return null;
      }
      if (vis[cur] === vStamp) return null;
      vis[cur] = vStamp;

      const ck = turncoatAtCell[cur];
      if (ck >= 0) {
        const cCode = effTcCode(st, turncoat[ck]);
        const ct = effTcType(st, turncoat[ck]);
        if (cCode !== 0) {
          if (!turned && cCode !== startCode) {
            return { kind: 'corridorOpp', otherIdx: ck, otherCell: cur, otherT: ct, steps };
          }
          if (turned && cCode === startCode) {
            return { kind: 'corridorSame', otherIdx: ck, otherCell: cur, otherT: ct, steps };
          }
          if (turned && cCode !== startCode) return null;
        } else if (turned) {
          // Unresolved gray badge after turning can adopt opp(startCode), ending the corridor safely
          return null;
        }
        if (deg[cur] >= 1) {
          const p0 = ed[cur * 4 + ((curDir + 1) & 3)];
          const p1 = ed[cur * 4 + ((curDir + 3) & 3)];
          if ((p0 >= 0 && e[p0] === E_ON) || (p1 >= 0 && e[p1] === E_ON)) {
            return { kind: 'corridorTurnClue', otherIdx: ck, otherCell: cur, otherT: ct, steps };
          }
          return null;
        }
        const nextE = ed[cur * 4 + curDir];
        if (nextE < 0 || nextE === forbidE1 || nextE === forbidE2 || isBlockedExit(P, st, cur, curDir)) {
          return { kind: 'corridorTurnClue', otherIdx: ck, otherCell: cur, otherT: ct, steps };
        }
        cur = nb[cur * 4 + curDir];
        steps++;
        continue;
      }

      if (epStamp[cur] === stamp && epType[cur] !== 0) {
        const otherCode = epType[cur];
        const straightInto = !turned && epTurned[cur] === 0 && epInDir[cur] === (curDir ^ 2);
        if (straightInto && otherCode !== startCode) {
          return { kind: 'corridorOpp', otherIdx: epLastIdx[cur], otherCell: epLastCell[cur], otherT: codeToType(otherCode), steps };
        }
        if (!straightInto && otherCode === startCode
          && (epPathIdU < 0 || epPathId[cur] !== epPathIdU || epSegCountU >= 2)) {
          return { kind: 'corridorSame', otherIdx: epLastIdx[cur], otherCell: epLastCell[cur], otherT: codeToType(otherCode), steps };
        }
        return null;
      }

      if (deg[cur] === 1) {
        let nextOnD = -1;
        const c4 = cur * 4;
        for (let dd = 0; dd < 4; dd++) {
          const y = ed[c4 + dd];
          if (y >= 0 && e[y] === E_ON) { nextOnD = dd; break; }
        }
        if (nextOnD < 0) return null;
        if (nextOnD !== curDir) {
          turned = true;
          if (trailOut && trailOut.length < 4) trailOut.push(cur);
        }
        curDir = nextOnD;
        cur = nb[c4 + nextOnD];
        steps++;
        continue;
      }
      if (deg[cur] >= 2) return null;

      const backD = curDir ^ 2;
      let nextD = -1, openCnt = 0;
      const c4 = cur * 4;
      for (let dd = 0; dd < 4; dd++) {
        if (dd === backD) continue;
        const y = ed[c4 + dd];
        if (y === forbidE1 || y === forbidE2) continue;
        if (!isBlockedExit(P, st, cur, dd)) { nextD = dd; openCnt++; }
      }
      if (openCnt !== 1) return null;
      if (nextD !== curDir) {
        turned = true;
        if (trailOut && trailOut.length < 4) trailOut.push(cur);
      }
      curDir = nextD;
      cur = nb[c4 + nextD];
      steps++;
    }
    return null;
  };

  // 1. Open endpoints of drawn clued paths
  for (let ei = 0; ei < epCount; ei++) {
    const u = epList[ei];
    const tCode = epType[u];
    if (tCode === 0) continue;
    const tStr = codeToType(tCode);
    const turnedU = epTurned[u] !== 0;
    const inDirU = epInDir[u];
    const pathIdU = epPathId[u];
    const segCntU = epSegCnt[u];
    const lastIdxU = epLastIdx[u];
    const lastCellU = epLastCell[u];
    const u4 = u * 4;
    for (let d0 = 0; d0 < 4; d0++) {
      const x0 = ed[u4 + d0];
      if (x0 < 0 || e[x0] !== E_UNKNOWN || tcEdgeSeen.has(x0)) continue;
      const conflict = traceCorridor(
        u, d0, tCode, tStr, -1,
        turnedU || (d0 !== inDirU), pathIdU, segCntU, -1, -1,
      );
      if (conflict && conflict.steps >= 2) {
        tcEdgeSeen.add(x0);
        const trail = [];
        traceCorridor(u, d0, tCode, tStr, -1, turnedU || (d0 !== inDirU), pathIdU, segCntU, -1, -1, trail);
        out.push({
          sets: [['e', x0, E_OFF]],
          info: {
            tcIdx: lastIdxU,
            cell: lastCellU,
            t: tStr,
            pivot: u,
            edge: x0,
            trail,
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
    const tCode = effTcCode(st, tc);
    if (tCode === 0) continue;
    const tStr = codeToType(tCode);
    const c4 = tc.cell * 4;
    for (let d0 = 0; d0 < 4; d0++) {
      const x0 = ed[c4 + d0];
      if (x0 < 0 || e[x0] !== E_UNKNOWN || tcEdgeSeen.has(x0)) continue;
      const perp1 = ed[c4 + ((d0 + 1) & 3)];
      const perp2 = ed[c4 + ((d0 + 3) & 3)];
      const conflict = traceCorridor(
        tc.cell, d0, tCode, tStr, k,
        false, -1, 0, perp1, perp2,
      );
      if (conflict && conflict.steps >= 2) {
        tcEdgeSeen.add(x0);
        const trail = [];
        traceCorridor(tc.cell, d0, tCode, tStr, k, false, -1, 0, perp1, perp2, trail);
        out.push({
          sets: [['e', x0, E_OFF]],
          info: {
            tcIdx: k,
            cell: tc.cell,
            t: tStr,
            pivot: tc.cell,
            edge: x0,
            trail,
            ...conflict,
          },
        });
      }
    }
  }
  return out;
}

/**
 * Hard (weight 18): Gray badge color reachability — if every reachable first-hit badge/endpoint
 * on one side of a gray badge (going straight to match or turning to alternate) only permits one
 * type across all viable axes, the gray badge must be that type.
 */
export function findTcGrayColorReach(P, st, opts = null) {
  if (!st.hasGrayTurncoat || !st.tcColor) return [];
  const { N, ed, nb, turncoat, turncoatAtCell } = P;
  if (turncoat.length < 2) return [];
  const e = st.e;
  const scan = ensureTcScan(P, st, opts);
  if (scan.conflict) return [];
  const { deg, stamp, epStamp, epType, epTurned, epInDir, epSegCnt, epLastCell, epOtherCell } = scan;
  ensureTcBfsScratch(N);
  const out = [];

  // Return bitmask of allowed types for gray badge `tc` leaving in direction `dir`:
  // bit 1 = allows 'A' (Circle), bit 2 = allows 'B' (Diamond).
  // When `hitsOut` is provided (lazy explain-time pass only), records reached badge targets `{ cell, t, straight }`.
  const sideAllowedMask = (tc, dir, perpE1, perpE2, hitsOut = null) => {
    const vStamp = tcVisSet.next(N);
    const vis = tcVisSet.raw;
    const q = tcBfsQBuf;
    vis[tc.cell] = vStamp;
    let qTail = 0;
    let mask = 0;
    const recordHit = (cell, code, straight) => {
      if (!hitsOut || cell < 0 || code === 0) return;
      for (let i = 0; i < hitsOut.length; i++) {
        if (hitsOut[i].cell === cell && hitsOut[i].straight === straight) return;
      }
      hitsOut.push({ cell, t: codeToType(code), straight });
    };

    // A target reached AFTER turning off tc's straight segment:
    // hitting known A -> allows tc=B (bit 2); hitting known B -> allows tc=A (bit 1); hitting gray -> allows both (3).
    const checkPostTurnTarget = (w) => {
      const wk = turncoatAtCell[w];
      if (wk >= 0 && deg[w] < 2) {
        const wc = effTcCode(st, turncoat[wk]);
        if (wc === 0) mask |= 3;
        else { mask |= (wc === 1 ? 2 : 1); recordHit(w, wc, false); }
        return true;
      }
      if (epStamp[w] === stamp && epSegCnt[w] > 0) {
        const wt = epType[w];
        if (wt === 0) mask |= 3;
        else { mask |= (wt === 1 ? 2 : 1); recordHit(epLastCell[w], wt, false); }
        return true;
      }
      return false;
    };

    const enqueue = (w) => {
      if (vis[w] === vStamp) return;
      if (checkPostTurnTarget(w)) return;
      if ((st.cell && st.cell[w] === CELL_OFF) || deg[w] >= 2 || turncoatAtCell[w] >= 0) return;
      vis[w] = vStamp;
      q[qTail++] = w;
      if (epStamp[w] === stamp && epSegCnt[w] === 0) {
        const oc = epOtherCell[w];
        if (vis[oc] !== vStamp) {
          if (!checkPostTurnTarget(oc) && !(st.cell && st.cell[oc] === CELL_OFF) && deg[oc] < 2 && turncoatAtCell[oc] < 0) {
            vis[oc] = vStamp;
            q[qTail++] = oc;
          }
        }
      }
    };

    // Walk along the drawn E_ON continuation first (if any), then straight unknown ray from its tip
    let cur = tc.cell;
    let curDir = dir;
    let turned = false;
    while (true) {
      const x = ed[cur * 4 + curDir];
      if (x < 0 || e[x] !== E_ON) break;
      const v = nb[cur * 4 + curDir];
      if (v === tc.cell) return 3; // already closed back to tc
      vis[v] = vStamp;
      const vk = turncoatAtCell[v];
      if (vk >= 0) {
        const vc = effTcCode(st, turncoat[vk]);
        if (vc === 0) return 3;
        recordHit(v, vc, !turned);
        if (!turned) return vc === 1 ? 1 : 2;
        return vc === 1 ? 2 : 1;
      }
      if (deg[v] === 1) {
        cur = v;
        break;
      }
      if (deg[v] !== 2) return 3;
      const xFwd = ed[v * 4 + curDir];
      if (xFwd >= 0 && e[xFwd] === E_ON) {
        cur = v;
        continue;
      }
      // 90° turn on drawn E_ON path
      turned = true;
      const p0 = (curDir + 1) & 3, p1 = (curDir + 3) & 3;
      const v4 = v * 4;
      if (ed[v4 + p0] >= 0 && e[ed[v4 + p0]] === E_ON) curDir = p0;
      else if (ed[v4 + p1] >= 0 && e[ed[v4 + p1]] === E_ON) curDir = p1;
      else return 3;
      cur = v;
    }

    if (turned) {
      // Already turned on drawn edges and reached deg-1 endpoint `cur`: BFS over E_UNKNOWN from `cur`
      const c4 = cur * 4;
      for (let d = 0; d < 4; d++) {
        const px = ed[c4 + d];
        if (px < 0 || px === perpE1 || px === perpE2 || e[px] !== E_UNKNOWN) continue;
        enqueue(nb[c4 + d]);
        if (mask === 3 && !hitsOut) return 3;
      }
    } else {
      // Still straight at `cur`: can either turn off `cur` (if cur !== tc.cell) or continue straight along `curDir`
      if (cur !== tc.cell) {
        const c4 = cur * 4;
        for (let pi = 0; pi < 2; pi++) {
          const pd = pi === 0 ? ((curDir + 1) & 3) : ((curDir + 3) & 3);
          const px = ed[c4 + pd];
          if (px < 0 || px === perpE1 || px === perpE2 || e[px] !== E_UNKNOWN) continue;
          enqueue(nb[c4 + pd]);
          if (mask === 3 && !hitsOut) return 3;
        }
      }
      let rayCur = cur;
      while (true) {
        const x = ed[rayCur * 4 + curDir];
        if (x < 0 || x === perpE1 || x === perpE2 || e[x] !== E_UNKNOWN) break;
        const v = nb[rayCur * 4 + curDir];
        if (v === tc.cell || (st.cell && st.cell[v] === CELL_OFF) || deg[v] >= 2) break;
        const vk = turncoatAtCell[v];
        if (vk >= 0) {
          // Entering badge `vk` straight ahead shares tc's type
          const vc = effTcCode(st, turncoat[vk]);
          if (vc === 0) return 3;
          mask |= (vc === 1 ? 1 : 2);
          recordHit(v, vc, true);
          if (mask === 3 && !hitsOut) return 3;
          // Cannot turn at a badge, and cannot continue past a known badge without already matching it
          break;
        }
        if (epStamp[v] === stamp) {
          if (epSegCnt[v] > 0) {
            const vt = epType[v];
            if (vt === 0) return 3;
            const straightInto = epTurned[v] === 0 && epInDir[v] === (curDir ^ 2);
            mask |= straightInto ? (vt === 1 ? 1 : 2) : (vt === 1 ? 2 : 1);
            recordHit(epLastCell[v], vt, straightInto);
            if (mask === 3 && !hitsOut) return 3;
            break;
          }
          // Unclued open path endpoint: check whether the unclued path is strictly collinear with curDir
          let pCur = v;
          const pDir = epInDir[v] ^ 2;
          let pStraight = (pDir === curDir);
          while (pCur !== epOtherCell[v]) {
            const px = ed[pCur * 4 + pDir];
            if (px < 0 || e[px] !== E_ON) { pStraight = false; break; }
            pCur = nb[pCur * 4 + pDir];
            if (pCur === epOtherCell[v]) break;
            const pFwd = ed[pCur * 4 + pDir];
            if (pFwd < 0 || e[pFwd] !== E_ON) { pStraight = false; break; }
          }
          if (!pStraight) {
            enqueue(epOtherCell[v]);
            if (mask === 3 && !hitsOut) return 3;
            break;
          }
          // Strictly straight unclued segment: enqueue near end `v` (which also enqueues far end `oc`)
          // so BFS never stops short at `v`, then jump straight to `oc` to continue the ray.
          const oc = epOtherCell[v];
          enqueue(v);
          if (mask === 3 && !hitsOut) return 3;
          rayCur = oc;
          continue;
        }
        // Empty vertex `v` (deg === 0, not a badge): can turn 90° off the straight ray here
        const v4 = v * 4;
        for (let pi = 0; pi < 2; pi++) {
          const pd = pi === 0 ? ((curDir + 1) & 3) : ((curDir + 3) & 3);
          const px = ed[v4 + pd];
          if (px < 0 || px === perpE1 || px === perpE2 || e[px] !== E_UNKNOWN) continue;
          enqueue(nb[v4 + pd]);
          if (mask === 3 && !hitsOut) return 3;
        }
        rayCur = v;
      }
    }

    let qi = 0;
    while (qi < qTail && (mask !== 3 || hitsOut)) {
      const u = q[qi++];
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || x === perpE1 || x === perpE2 || e[x] !== E_UNKNOWN) continue;
        enqueue(nb[u4 + d]);
        if (mask === 3 && !hitsOut) return 3;
      }
    }
    return mask;
  };

  for (let k = 0; k < turncoat.length; k++) {
    const tc = turncoat[k];
    if (effTcCode(st, tc) !== 0) continue;
    const c4 = tc.cell * 4;
    const e0 = ed[c4], e1 = ed[c4 + 1], e2 = ed[c4 + 2], e3 = ed[c4 + 3];
    const vViable = e0 >= 0 && e2 >= 0 && e[e0] !== E_OFF && e[e2] !== E_OFF
      && (e1 < 0 || e[e1] !== E_ON) && (e3 < 0 || e[e3] !== E_ON);
    const hViable = e1 >= 0 && e3 >= 0 && e[e1] !== E_OFF && e[e3] !== E_OFF
      && (e0 < 0 || e[e0] !== E_ON) && (e2 < 0 || e[e2] !== E_ON);
    if (!vViable && !hViable) continue;

    let totalMask = 0;
    let m0 = 0, m2 = 0, m1 = 0, m3 = 0;
    if (vViable) {
      m0 = sideAllowedMask(tc, 0, e1, e3);
      m2 = m0 ? sideAllowedMask(tc, 2, e1, e3) : 0;
      totalMask |= (m0 & m2);
    }
    if (totalMask !== 3 && hViable) {
      m1 = sideAllowedMask(tc, 1, e0, e2);
      m3 = m1 ? sideAllowedMask(tc, 3, e0, e2) : 0;
      totalMask |= (m1 & m3);
    }
    if (totalMask === 1 || totalMask === 2) {
      const deduceCode = totalMask === 1 ? 1 : 2;
      const deduceType = codeToType(deduceCode);
      // Lazily collect per-side reached badges only when emitting a hit (zero hot-path allocation).
      // Record the exact exit direction(s) that force `deduceCode` so the hint never overstates which end applies.
      const collectSide = (dir, p1, p2) => {
        const sh = [];
        sideAllowedMask(tc, dir, p1, p2, sh);
        const filtered = [];
        for (let i = 0; i < sh.length; i++) {
          const item = sh[i];
          const ok = item.straight ? (item.t === deduceType) : (item.t !== deduceType);
          if (!ok) continue;
          if (!filtered.some((h) => h.cell === item.cell && h.straight === item.straight)) filtered.push(item);
        }
        return { dir, hits: filtered };
      };
      const pickAxisProof = (dA, mA, dB, mB, p1, p2) => {
        if (mA === totalMask && mB === totalMask) {
          const a = collectSide(dA, p1, p2);
          const b = collectSide(dB, p1, p2);
          return b.hits.length < a.hits.length ? b : a;
        }
        if (mA === totalMask) return collectSide(dA, p1, p2);
        return collectSide(dB, p1, p2);
      };
      const vMask = vViable ? (m0 & m2) : -1;
      const hMask = hViable ? (m1 & m3) : -1;
      const vProof = vMask === totalMask ? pickAxisProof(0, m0, 2, m2, e1, e3) : null;
      const hProof = hMask === totalMask ? pickAxisProof(1, m1, 3, m3, e0, e2) : null;
      const deadAxis = vMask === 0
        ? { isVert: true, deadDir: m0 === 0 ? 0 : (m2 === 0 ? 2 : -1) }
        : hMask === 0
          ? { isVert: false, deadDir: m1 === 0 ? 1 : (m3 === 0 ? 3 : -1) }
          : null;
      out.push({
        sets: [['tcg', tc.cell, codeToColorVal(deduceCode)]],
        info: {
          tcIdx: k,
          cell: tc.cell,
          t: deduceType,
          oppT: codeToType(3 - deduceCode),
          oriented: vViable !== hViable,
          isVert: vViable && !hViable,
          vProof,
          hProof,
          deadAxis,
        },
      });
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
export function findTcAxisColorReach(P, st, opts = null) {
  if (!P.hasTurncoat) return [];
  const { N, ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const scan = ensureTcScan(P, st, opts);
  if (scan.conflict) return [];
  const { deg, stamp, epStamp, epType, epTurned, epInDir, epSegCnt, epOtherCell } = scan;
  ensureTcBfsScratch(N);
  const out = [];

  const sideCanReachOpp = (tc, tCode, dir, perpE1, perpE2, blockersOut = null) => {
    const oppCode = 3 - tCode;
    const vStamp = tcVisSet.next(N);
    const vis = tcVisSet.raw;
    const q = tcBfsQBuf;
    vis[tc.cell] = vStamp;
    let qTail = 0;

    const noteBlocker = (cell) => {
      if (!blockersOut || cell < 0 || cell === tc.cell || blockersOut.length >= 4) return;
      if (!blockersOut.includes(cell)) blockersOut.push(cell);
    };

    const tryTarget = (w) => {
      const wk = turncoatAtCell[w];
      if (wk >= 0 && deg[w] < 2) {
        const wc = effTcCode(st, turncoat[wk]);
        if (wc === oppCode || wc === 0) return true;
      }
      if (epStamp[w] === stamp && epSegCnt[w] > 0) {
        const wt = epType[w];
        if (wt === oppCode || wt === 0) return true;
      }
      return false;
    };

    const isBarrier = (w) => {
      if (st.cell && st.cell[w] === CELL_OFF) return true;
      const wk = turncoatAtCell[w];
      if (wk >= 0 && effTcCode(st, turncoat[wk]) === tCode) { noteBlocker(w); return true; }
      if (deg[w] >= 2) return true;
      if (epStamp[w] === stamp && epType[w] === tCode) { noteBlocker(scan.epLastCell[w]); return true; }
      return false;
    };

    let cur = tc.cell;
    while (true) {
      const x = ed[cur * 4 + dir];
      if (x < 0 || e[x] === E_OFF) break;
      const v = nb[cur * 4 + dir];
      if (v === tc.cell || (st.cell && st.cell[v] === CELL_OFF)) break;
      const vk = turncoatAtCell[v];
      if (vk >= 0 && effTcCode(st, turncoat[vk]) === oppCode) { noteBlocker(v); break; }

      if (deg[v] >= 2) {
        // If walking along an already-drawn line that continues straight through `v`, keep walking!
        const xFwd = ed[v * 4 + dir];
        if (e[x] === E_ON && deg[v] === 2 && xFwd >= 0 && e[xFwd] === E_ON) {
          cur = v;
          continue;
        }
        break;
      }

      if (epStamp[v] === stamp) {
        const vt = epType[v];
        if (vt === oppCode) {
          if (epTurned[v] === 0 && epInDir[v] === (dir ^ 2)) { noteBlocker(scan.epLastCell[v]); break; }
          return true;
        }
        if (vt === tCode) {
          if (epTurned[v] === 0 && epInDir[v] === (dir ^ 2)) return true;
          noteBlocker(scan.epLastCell[v]);
          break;
        }
        if (epSegCnt[v] > 0) return true; // all-gray clued path could be oppCode or same-shaft
        // Queue BOTH near end `v` and far end `oc` so routes arriving from another direction aren't cut off.
        if (vis[v] !== vStamp && !isBarrier(v)) {
          if (tryTarget(v)) return true;
          vis[v] = vStamp;
          q[qTail++] = v;
        }
        const oc = epOtherCell[v];
        if (vis[oc] !== vStamp && !isBarrier(oc)) {
          if (tryTarget(oc)) return true;
          vis[oc] = vStamp;
          q[qTail++] = oc;
        }
      }

      if (vk < 0 && deg[v] === 0) {
        const v4 = v * 4;
        for (let pi = 0; pi < 2; pi++) {
          const pd = pi === 0 ? ((dir + 1) & 3) : ((dir + 3) & 3);
          const px = ed[v4 + pd];
          if (px < 0 || px === perpE1 || px === perpE2 || e[px] !== E_UNKNOWN) continue;
          const w = nb[v4 + pd];
          if (vis[w] === vStamp) continue;
          if (tryTarget(w)) return true;
          if (isBarrier(w)) continue;
          vis[w] = vStamp;
          q[qTail++] = w;
          if (epStamp[w] === stamp && epSegCnt[w] === 0) {
            const oc = epOtherCell[w];
            if (vis[oc] !== vStamp) {
              if (tryTarget(oc)) return true;
              if (!isBarrier(oc)) {
                vis[oc] = vStamp;
                q[qTail++] = oc;
              }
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
        if (vis[w] === vStamp) continue;
        if (tryTarget(w)) return true;
        if (isBarrier(w)) continue;
        vis[w] = vStamp;
        q[qTail++] = w;
        if (epStamp[w] === stamp && epSegCnt[w] === 0) {
          const oc = epOtherCell[w];
          if (vis[oc] !== vStamp) {
            if (tryTarget(oc)) return true;
            if (!isBarrier(oc)) {
              vis[oc] = vStamp;
              q[qTail++] = oc;
            }
          }
        }
      }
    }
    return false;
  };

  for (let k = 0; k < turncoat.length; k++) {
    const tc = turncoat[k];
    if (deg[tc.cell] !== 0) continue;
    const tCode = effTcCode(st, tc);
    if (tCode === 0) continue;
    const c4 = tc.cell * 4;
    const e0 = ed[c4], e1 = ed[c4 + 1], e2 = ed[c4 + 2], e3 = ed[c4 + 3];
    if (e0 < 0 || e1 < 0 || e2 < 0 || e3 < 0) continue;
    if (e[e0] === E_OFF || e[e1] === E_OFF || e[e2] === E_OFF || e[e3] === E_OFF) continue;

    const v0 = sideCanReachOpp(tc, tCode, 0, e1, e3);
    const v2 = v0 ? sideCanReachOpp(tc, tCode, 2, e1, e3) : true;
    const vOk = v0 && v2;
    const h1 = sideCanReachOpp(tc, tCode, 1, e0, e2);
    const h3 = h1 ? sideCanReachOpp(tc, tCode, 3, e0, e2) : true;
    const hOk = h1 && h3;
    if (vOk === hOk) continue;

    const liveVert = vOk;
    const deadDir = liveVert ? (!h1 ? 1 : 3) : (!v0 ? 0 : 2);
    const d1 = liveVert ? 0 : 1, d2 = liveVert ? 2 : 3;
    const p0 = liveVert ? 1 : 0, p1 = liveVert ? 3 : 2;
    const sets = [];
    pushUniqueSet(sets, e, ed[c4 + d1], E_ON);
    pushUniqueSet(sets, e, ed[c4 + d2], E_ON);
    pushUniqueSet(sets, e, ed[c4 + p0], E_OFF);
    pushUniqueSet(sets, e, ed[c4 + p1], E_OFF);
    if (sets.length) {
      // Lazily gather blocking badges only on an actual hit (zero hot-path allocation)
      const blockers = [];
      sideCanReachOpp(tc, tCode, deadDir, liveVert ? e0 : e1, liveVert ? e2 : e3, blockers);
      out.push({
        sets,
        info: { tcIdx: k, cell: tc.cell, t: codeToType(tCode), liveVert, deadVert: !liveVert, deadDir, blockers },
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
export function findTcColorReach(P, st, opts = null) {
  if (!P.hasTurncoat) return [];
  const { N, numEdges, ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const scan = ensureTcScan(P, st, opts);
  if (scan.conflict || scan.epCount === 0) return [];
  const {
    epCount, stamp, deg, epStamp, epType, epTurned, epInDir,
    epPathId, epSegCnt, epLastIdx, epLastCell, epOtherCell, epList,
  } = scan;
  ensureTcBfsScratch(N);
  const out = [];
  tcEdgeSeen.next(numEdges);

  const canReachOpp = (startCell, tCode, epPathIdU, epSegCountU, forbidCell, forbidEdge, recordPathEdges, blockersOut = null) => {
    const oppCode = 3 - tCode;
    const vStamp = tcVisSet.next(N);
    const vis = tcVisSet.raw;
    const parent = recordPathEdges ? tcBfsParentBuf : null;
    const parentEdge = recordPathEdges ? tcBfsParentEdgeBuf : null;
    const q = tcBfsQBuf;
    let qTail = 0;
    if (forbidCell >= 0) vis[forbidCell] = vStamp;

    const noteBlocker = (cell) => {
      if (!blockersOut || cell < 0 || blockersOut.length >= 4) return;
      if (!blockersOut.includes(cell)) blockersOut.push(cell);
    };

    const tryTarget = (w) => {
      const wk = turncoatAtCell[w];
      if (wk >= 0 && deg[w] < 2) {
        const wc = effTcCode(st, turncoat[wk]);
        if (wc === oppCode || wc === 0) return true;
      }
      if (epStamp[w] === stamp && epSegCnt[w] > 0) {
        const wt = epType[w];
        if ((wt === oppCode || wt === 0) && (epPathId[w] !== epPathIdU || epSegCountU >= 2)) return true;
      }
      return false;
    };

    const isBarrier = (w) => {
      if (st.cell && st.cell[w] === CELL_OFF) return true;
      const wk = turncoatAtCell[w];
      if (wk >= 0 && effTcCode(st, turncoat[wk]) === tCode) { noteBlocker(w); return true; }
      if (deg[w] >= 2) return true;
      if (epStamp[w] === stamp && epType[w] === tCode) { noteBlocker(epLastCell[w]); return true; }
      return false;
    };

    if (forbidCell >= 0 && startCell !== forbidCell) {
      if (tryTarget(startCell)) return true;
      if (isBarrier(startCell)) return false;
    }

    vis[startCell] = vStamp;
    if (parent) { parent[startCell] = -1; parentEdge[startCell] = -1; }
    q[qTail++] = startCell;
    if (forbidCell >= 0 && startCell !== forbidCell) {
      if (epStamp[startCell] === stamp && epSegCnt[startCell] === 0) {
        const oc = epOtherCell[startCell];
        if (vis[oc] !== vStamp) {
          vis[oc] = vStamp;
          if (parent) { parent[oc] = startCell; parentEdge[oc] = -1; }
          q[qTail++] = oc;
        }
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
        if (vis[w] === vStamp) continue;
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
        vis[w] = vStamp;
        if (parent) { parent[w] = u; parentEdge[w] = x; }
        q[qTail++] = w;
        if (epStamp[w] === stamp && epSegCnt[w] === 0) {
          const oc = epOtherCell[w];
          if (vis[oc] !== vStamp) {
            vis[oc] = vStamp;
            if (parent) { parent[oc] = w; parentEdge[oc] = -1; }
            q[qTail++] = oc;
          }
        }
      }
    }
    return false;
  };

  for (let ei = 0; ei < epCount; ei++) {
    const u = epList[ei];
    const tCode = epType[u];
    if (tCode === 0) continue;
    const T = codeToType(tCode);
    const turnedU = epTurned[u] !== 0;
    const inDirU = epInDir[u];
    const pathIdU = epPathId[u];
    const segCntU = epSegCnt[u];
    const lastIdxU = epLastIdx[u];
    const lastCellU = epLastCell[u];
    const u4 = u * 4;

    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN || tcEdgeSeen.has(x)) continue;
      if (!turnedU && d === inDirU) continue;
      const w = nb[u4 + d];
      if (st.cell && st.cell[w] === CELL_OFF) continue;
      const wk = turncoatAtCell[w];
      if (wk >= 0 && effTcCode(st, turncoat[wk]) === tCode) continue;
      if (epStamp[w] === stamp && epType[w] === tCode) continue;
      if (!canReachOpp(w, tCode, pathIdU, segCntU, u, -1, null)) {
        tcEdgeSeen.add(x);
        const blockers = [];
        canReachOpp(w, tCode, pathIdU, segCntU, u, -1, null, blockers);
        out.push({
          sets: [['e', x, E_OFF]],
          info: { mode: 'deadBranch', tcIdx: lastIdxU, cell: lastCellU, t: T, pivot: u, edge: x, blockers },
        });
      }
    }

    if (turnedU) {
      const pathEdges = [];
      if (canReachOpp(u, tCode, pathIdU, segCntU, -1, -1, pathEdges)) {
        for (let pi = 0; pi < pathEdges.length; pi++) {
          const bx = pathEdges[pi];
          if (bx < 0 || bx >= numEdges || e[bx] !== E_UNKNOWN || tcEdgeSeen.has(bx)) continue;
          if (!canReachOpp(u, tCode, pathIdU, segCntU, -1, bx, null)) {
            tcEdgeSeen.add(bx);
            out.push({
              sets: [['e', bx, E_ON]],
              info: { mode: 'mustBridge', tcIdx: lastIdxU, cell: lastCellU, t: T, pivot: u, edge: bx },
            });
          }
        }
      }
    }
  }
  return out;
}

// Reusable zero-GC scratch buffers for `findTcShaftBudget` (exact Kőnig bipartite min line cover)
let sbBadgeCap = 0;
let sbTIdx = new Int16Array(0);
let sbOIdx = new Int16Array(0);
let sbOPar = new Int16Array(0);
let sbCanH = new Uint8Array(0);
let sbCanV = new Uint8Array(0);
let sbHRun = new Int16Array(0);
let sbVRun = new Int16Array(0);
let sbHForced = new Uint8Array(0);
let sbVForced = new Uint8Array(0);
let sbMatchR = new Int16Array(0);
let sbSeenR = new Int32Array(0);
let sbSeenGen = 0;
let sbAdjOff = new Int32Array(0);
let sbAdjTo = new Int16Array(0);
let sbAdjCnt = new Int16Array(0);
let sbPosByCell = new Int16Array(0);

function ensureShaftBudgetScratch(nBadges, N) {
  if (sbBadgeCap < nBadges) {
    sbBadgeCap = Math.max(32, nBadges);
    sbTIdx = new Int16Array(sbBadgeCap);
    sbOIdx = new Int16Array(sbBadgeCap);
    sbOPar = new Int16Array(sbBadgeCap);
    sbCanH = new Uint8Array(sbBadgeCap);
    sbCanV = new Uint8Array(sbBadgeCap);
    sbHRun = new Int16Array(sbBadgeCap);
    sbVRun = new Int16Array(sbBadgeCap);
    sbHForced = new Uint8Array(sbBadgeCap);
    sbVForced = new Uint8Array(sbBadgeCap);
    sbMatchR = new Int16Array(sbBadgeCap);
    sbSeenR = new Int32Array(sbBadgeCap);
    sbAdjOff = new Int32Array(sbBadgeCap + 1);
    sbAdjTo = new Int16Array(sbBadgeCap);
    sbAdjCnt = new Int16Array(sbBadgeCap);
  }
  if (sbPosByCell.length < N) sbPosByCell = new Int16Array(N);
}

/**
 * Exact minimum number of straight runs (H or V) needed to cover all badges of type `T`
 * using Kőnig's theorem (`|forcedRuns| + maxBipartiteMatching`), optionally forcing badge
 * `forceIdx` onto `forceAxis` (`0` = V, `1` = H) or forbidding consecutive collinear badges
 * `(splitA, splitB)` from sharing a single straight run.
 * Returns `-1` if any `T` badge has no valid straight axis left.
 */
function tcMinLineCover(P, st, tCode, nT, forceIdx, forceAxis, splitA, splitB) {
  const { rows, cols, ed, turncoat, turncoatAtCell } = P;
  const oppCode = 3 - tCode;
  const e = st.e;
  const cell = st.cell;
  const isClearH = (r, c0, c1) => {
    for (let c = c0; c < c1; c++) {
      const u = r * cols + c;
      const x = ed[u * 4 + 1];
      if (x < 0 || e[x] === E_OFF) return false;
      if (c > c0) {
        if (cell && cell[u] === CELL_OFF) return false;
        const k2 = turncoatAtCell[u];
        if (k2 >= 0 && effTcCode(st, turncoat[k2]) === oppCode) return false;
        const up = ed[u * 4 + 0], dn = ed[u * 4 + 2];
        if ((up >= 0 && e[up] === E_ON) || (dn >= 0 && e[dn] === E_ON)) return false;
      }
    }
    return true;
  };
  const isClearV = (c, r0, r1) => {
    for (let r = r0; r < r1; r++) {
      const u = r * cols + c;
      const x = ed[u * 4 + 2];
      if (x < 0 || e[x] === E_OFF) return false;
      if (r > r0) {
        if (cell && cell[u] === CELL_OFF) return false;
        const k2 = turncoatAtCell[u];
        if (k2 >= 0 && effTcCode(st, turncoat[k2]) === oppCode) return false;
        const rt = ed[u * 4 + 1], lf = ed[u * 4 + 3];
        if ((rt >= 0 && e[rt] === E_ON) || (lf >= 0 && e[lf] === E_ON)) return false;
      }
    }
    return true;
  };

  for (let i = 0; i < nT; i++) {
    const k = sbTIdx[i];
    const tc = turncoat[k];
    const c4 = tc.cell * 4;
    const e0 = ed[c4], e1 = ed[c4 + 1], e2 = ed[c4 + 2], e3 = ed[c4 + 3];
    let vOk = e0 >= 0 && e2 >= 0 && e[e0] !== E_OFF && e[e2] !== E_OFF
      && (e1 < 0 || e[e1] !== E_ON) && (e3 < 0 || e[e3] !== E_ON);
    let hOk = e1 >= 0 && e3 >= 0 && e[e1] !== E_OFF && e[e3] !== E_OFF
      && (e0 < 0 || e[e0] !== E_ON) && (e2 < 0 || e[e2] !== E_ON);
    if (k === forceIdx) {
      if (forceAxis === 0) hOk = false;
      else vOk = false;
    }
    if (!vOk && !hOk) return -1;
    sbCanV[i] = vOk ? 1 : 0;
    sbCanH[i] = hOk ? 1 : 0;
    sbHRun[i] = -1;
    sbVRun[i] = -1;
  }

  // Assign maximal unbroken H-runs (sbTIdx is already sorted in row-major order!)
  let nH = 0;
  let curR = -1, prevC = -1, prevK = -1, curRun = -1;
  for (let i = 0; i < nT; i++) {
    const k = sbTIdx[i];
    const tc = turncoat[k];
    if (tc.r !== curR) { curR = tc.r; prevC = -1; prevK = -1; curRun = -1; }
    if (!sbCanH[i]) { curRun = -1; prevC = -1; prevK = -1; continue; }
    if (curRun < 0 || (prevK === splitA && k === splitB) || !isClearH(curR, prevC, tc.c)) {
      curRun = nH++;
      sbHForced[curRun] = 0;
    }
    sbHRun[i] = curRun;
    prevC = tc.c;
    prevK = k;
  }

  // Assign maximal unbroken V-runs (scan by column using cell order)
  let nV = 0;
  for (let c = 0; c < cols; c++) {
    let prevR = -1;
    prevK = -1;
    curRun = -1;
    for (let r = 0; r < rows; r++) {
      const u = r * cols + c;
      const k = turncoatAtCell[u];
      if (k < 0 || effTcCode(st, turncoat[k]) !== tCode) continue;
      const i = sbPosByCell[u];
      if (!sbCanV[i]) { curRun = -1; prevR = -1; prevK = -1; continue; }
      if (curRun < 0 || (prevK === splitA && k === splitB) || !isClearV(c, prevR, r)) {
        curRun = nV++;
        sbVForced[curRun] = 0;
      }
      sbVRun[i] = curRun;
      prevR = r;
      prevK = k;
    }
  }

  // Forced runs: any badge with only 1 valid axis forces that run to be chosen
  let forcedCount = 0;
  for (let i = 0; i < nT; i++) {
    if (sbCanH[i] && !sbCanV[i]) {
      const hr = sbHRun[i];
      if (!sbHForced[hr]) { sbHForced[hr] = 1; forcedCount++; }
    } else if (sbCanV[i] && !sbCanH[i]) {
      const vr = sbVRun[i];
      if (!sbVForced[vr]) { sbVForced[vr] = 1; forcedCount++; }
    }
  }

  // Build bipartite adjacency list (H-run -> V-run) for remaining uncovered badges
  sbAdjCnt.fill(0, 0, nH);
  let mEdges = 0;
  for (let i = 0; i < nT; i++) {
    const hr = sbHRun[i], vr = sbVRun[i];
    if (hr < 0 || vr < 0 || sbHForced[hr] || sbVForced[vr]) continue;
    sbAdjCnt[hr]++;
    mEdges++;
  }
  if (mEdges === 0) return forcedCount;

  let off = 0;
  for (let h = 0; h < nH; h++) {
    sbAdjOff[h] = off;
    off += sbAdjCnt[h];
    sbAdjCnt[h] = 0;
  }
  sbAdjOff[nH] = off;
  for (let i = 0; i < nT; i++) {
    const hr = sbHRun[i], vr = sbVRun[i];
    if (hr < 0 || vr < 0 || sbHForced[hr] || sbVForced[vr]) continue;
    sbAdjTo[sbAdjOff[hr] + sbAdjCnt[hr]++] = vr;
  }

  // Kuhn maximum bipartite matching (= minimum vertex cover by Kőnig's theorem)
  sbMatchR.fill(-1, 0, nV);
  let matched = 0;
  const dfsAug = (h, stamp) => {
    const end = sbAdjOff[h + 1];
    for (let idx = sbAdjOff[h]; idx < end; idx++) {
      const vr = sbAdjTo[idx];
      if (sbSeenR[vr] === stamp) continue;
      sbSeenR[vr] = stamp;
      const prevH = sbMatchR[vr];
      if (prevH < 0 || dfsAug(prevH, stamp)) {
        sbMatchR[vr] = h;
        return true;
      }
    }
    return false;
  };
  for (let h = 0; h < nH; h++) {
    if (sbAdjOff[h] === sbAdjOff[h + 1]) continue;
    if (++sbSeenGen >= 0x7ffffff0) { sbSeenR.fill(0); sbSeenGen = 1; }
    if (dfsAug(h, sbSeenGen)) matched++;
  }
  return forcedCount + matched;
}

/**
 * Hard (weight 22): Global Turncoat shaft-count pigeonhole — around the closed loop, clued maximal
 * straight segments alternate strictly (`#A_segments == #B_segments`), so the minimum number of straight
 * lines needed to cover all badges of type `T` can never exceed the maximum number of distinct segments
 * available to the opposite type `O` (`minLineCover(T) <= maxDistinctSegs(O)`):
 *   - `orient`: forcing an undecided `T` badge onto one axis pushes `minLineCover(T) > maxO` -> must take the other axis.
 *   - `bridge`: splitting two consecutive collinear `T` badges onto separate shafts pushes `minLineCover(T) > maxO` -> must share a straight segment.
 *   - `splitOpp`: when `minLineCover(T) === maxO`, merging two adjacent `O` badges would drop `maxO` below `minLineCover(T)` -> their shared edge is E_OFF.
 */
export function findTcShaftBudget(P, st, opts = null) {
  if (!P.hasTurncoat) return [];
  const { N, numEdges, rows, cols, ed, nb, turncoat, turncoatAtCell } = P;
  const tcLen = turncoat.length;
  if (tcLen < 4) return [];
  const e = st.e;
  const scan = ensureTcScan(P, st, opts);
  if (scan.conflict) return [];

  ensureShaftBudgetScratch(tcLen, N);
  const out = [];
  tcEdgeSeen.next(numEdges);

  const countMaxOppSegs = (tCode) => {
    let nO = 0;
    let nG = 0;
    for (let k = 0; k < tcLen; k++) {
      const c = effTcCode(st, turncoat[k]);
      if (c !== tCode) {
        sbPosByCell[turncoat[k].cell] = nO;
        sbOIdx[nO] = k;
        sbOPar[nO] = nO;
        nO++;
        if (c === 0) nG++;
      }
    }
    if (nO === 0) return { comps: 0, nG: 0 };
    const find = (u) => {
      while (sbOPar[u] !== u) { sbOPar[u] = sbOPar[sbOPar[u]]; u = sbOPar[u]; }
      return u;
    };
    let comps = nO;
    for (let i = 0; i < nO; i++) {
      const tc = turncoat[sbOIdx[i]];
      for (let di = 0; di < 2; di++) {
        const d = di === 0 ? 1 : 2; // R, D
        let u = tc.cell;
        while (true) {
          const x = ed[u * 4 + d];
          if (x < 0 || e[x] !== E_ON) break;
          u = nb[u * 4 + d];
          const k2 = turncoatAtCell[u];
          if (k2 >= 0 && effTcCode(st, turncoat[k2]) !== tCode) {
            const ra = find(i), rb = find(sbPosByCell[u]);
            if (ra !== rb) { sbOPar[ra] = rb; comps--; }
          }
        }
      }
    }
    return { comps, nG };
  };

  for (let side = 0; side < 2; side++) {
    const tCode = side === 0 ? 1 : 2;
    const oppCode = 3 - tCode;
    const T = codeToType(tCode);
    const O = codeToType(oppCode);
    const { comps: maxO, nG } = countMaxOppSegs(tCode);
    if (maxO === 0) continue;

    let nT = 0;
    for (let k = 0; k < tcLen; k++) {
      if (effTcCode(st, turncoat[k]) === tCode) {
        sbPosByCell[turncoat[k].cell] = nT;
        sbTIdx[nT++] = k;
      }
    }
    // Pigeonhole can only bind when nT > maxO (for orient/bridge) or nT >= maxO (for splitOpp/colorGray)
    if (nT < maxO) continue;

    const baseMin = tcMinLineCover(P, st, tCode, nT, -1, -1, -1, -1);
    if (baseMin <= 0 || baseMin > maxO) continue;

    // 0. Zero-slack gray color forcing: when baseMin === maxO and unresolved gray badges remain,
    //    every unresolved gray badge must be O (flipping any to T drops maxO below baseMin).
    if (nG > 0 && baseMin === maxO) {
      const sets = [];
      let firstGrayIdx = -1;
      const colVal = codeToColorVal(oppCode);
      for (let k = 0; k < tcLen; k++) {
        if (effTcCode(st, turncoat[k]) === 0) {
          if (firstGrayIdx < 0) firstGrayIdx = k;
          sets.push(['tcg', turncoat[k].cell, colVal]);
        }
      }
      if (sets.length) {
        out.push({
          sets,
          info: {
            mode: 'colorGray',
            tcIdx: firstGrayIdx,
            cell: turncoat[firstGrayIdx].cell,
            t: O,
            oppT: T,
            nT,
            maxO,
            baseMin,
            grayCount: sets.length,
          },
        });
      }
    }

    // 1. Forced orientation on an undecided T badge (only possible when nT > maxO)
    if (nT > maxO) {
      for (let i = 0; i < nT; i++) {
        const k = sbTIdx[i];
        const tc = turncoat[k];
        const c4 = tc.cell * 4;
        const e0 = ed[c4], e1 = ed[c4 + 1], e2 = ed[c4 + 2], e3 = ed[c4 + 3];
        const hasV = e0 >= 0 && e2 >= 0 && e[e0] !== E_OFF && e[e2] !== E_OFF
          && (e1 < 0 || e[e1] !== E_ON) && (e3 < 0 || e[e3] !== E_ON);
        const hasH = e1 >= 0 && e3 >= 0 && e[e1] !== E_OFF && e[e3] !== E_OFF
          && (e0 < 0 || e[e0] !== E_ON) && (e2 < 0 || e[e2] !== E_ON);
        if (!(hasV && hasH)) continue;

        const covIfV = tcMinLineCover(P, st, tCode, nT, k, 0, -1, -1);
        const covIfH = tcMinLineCover(P, st, tCode, nT, k, 1, -1, -1);
        const vBad = covIfV < 0 || covIfV > maxO;
        const hBad = covIfH < 0 || covIfH > maxO;
        if (vBad === hBad) continue;

        const liveVert = hBad;
        const d1 = liveVert ? 0 : 1, d2 = liveVert ? 2 : 3;
        const p0 = liveVert ? 1 : 0, p1 = liveVert ? 3 : 2;
        const sets = [];
        pushUniqueSet(sets, e, ed[c4 + d1], E_ON);
        pushUniqueSet(sets, e, ed[c4 + d2], E_ON);
        pushUniqueSet(sets, e, ed[c4 + p0], E_OFF);
        pushUniqueSet(sets, e, ed[c4 + p1], E_OFF);
        if (sets.length) {
          const oppCells = [];
          for (let oi = 0; oi < tcLen && oppCells.length <= 10; oi++) {
            if (effTcCode(st, turncoat[oi]) !== tCode) oppCells.push(turncoat[oi].cell);
          }
          out.push({
            sets,
            info: {
              mode: 'orient',
              tcIdx: k,
              cell: tc.cell,
              t: T,
              nT,
              maxO,
              needIfBad: liveVert ? covIfH : covIfV,
              liveVert,
              deadVert: !liveVert,
              oppCells: oppCells.length <= 10 ? oppCells : null,
            },
          });
        }
      }

      // 2. Forced shared straight segment between two consecutive collinear T badges
      //    (if cutting the gap between them pushes minLineCover > maxO, they MUST share one shaft)
      const tryCollinearBridge = (k1, k2, isVert) => {
        const a = turncoat[k1], b = turncoat[k2];
        const dir = isVert ? 2 : 1; // D or R
        let firstUnk = -1;
        let u = a.cell;
        while (u !== b.cell) {
          const x = ed[u * 4 + dir];
          if (x < 0 || e[x] === E_OFF) return;
          if (e[x] === E_UNKNOWN && firstUnk < 0) firstUnk = x;
          u = nb[u * 4 + dir];
          if (u !== b.cell) {
            if (st.cell && st.cell[u] === CELL_OFF) return;
            const ku = turncoatAtCell[u];
            if (ku >= 0 && effTcCode(st, turncoat[ku]) === oppCode) return;
            const [p0, p1] = PERP_DIRS[dir];
            const ep0 = ed[u * 4 + p0], ep1 = ed[u * 4 + p1];
            if ((ep0 >= 0 && e[ep0] === E_ON) || (ep1 >= 0 && e[ep1] === E_ON)) return;
          }
        }
        if (firstUnk < 0 || tcEdgeSeen.has(firstUnk)) return;
        const covIfSplit = tcMinLineCover(P, st, tCode, nT, -1, -1, k1, k2);
        if (covIfSplit >= 0 && covIfSplit <= maxO) return;

        // Every edge along a..b must be E_ON, plus outer axis exits and perpendicular E_OFFs at a and b
        const sets = [];
        u = a.cell;
        while (u !== b.cell) {
          const x = ed[u * 4 + dir];
          if (e[x] === E_UNKNOWN) {
            tcEdgeSeen.add(x);
            pushUniqueSet(sets, e, x, E_ON);
          }
          u = nb[u * 4 + dir];
        }
        const [p0, p1] = PERP_DIRS[dir];
        const oppDir = dir ^ 2;
        pushUniqueSet(sets, e, ed[a.cell * 4 + oppDir], E_ON);
        pushUniqueSet(sets, e, ed[b.cell * 4 + dir], E_ON);
        pushUniqueSet(sets, e, ed[a.cell * 4 + p0], E_OFF);
        pushUniqueSet(sets, e, ed[a.cell * 4 + p1], E_OFF);
        pushUniqueSet(sets, e, ed[b.cell * 4 + p0], E_OFF);
        pushUniqueSet(sets, e, ed[b.cell * 4 + p1], E_OFF);
        if (sets.length) {
          const oppCells = [];
          for (let oi = 0; oi < tcLen && oppCells.length <= 10; oi++) {
            if (effTcCode(st, turncoat[oi]) !== tCode) oppCells.push(turncoat[oi].cell);
          }
          out.push({
            sets,
            info: {
              mode: 'bridge',
              tcIdx: k1,
              cell: a.cell,
              otherCell: b.cell,
              t: T,
              nT,
              maxO,
              needIfBad: covIfSplit,
              isVert,
              oppCells: oppCells.length <= 10 ? oppCells : null,
            },
          });
        }
      };

      // Scan consecutive collinear T pairs in each row (sbTIdx is row-major)
      for (let i = 0; i + 1 < nT; i++) {
        const k1 = sbTIdx[i], k2 = sbTIdx[i + 1];
        if (turncoat[k1].r === turncoat[k2].r) tryCollinearBridge(k1, k2, false);
      }
      // Scan consecutive collinear T pairs in each column
      for (let c = 0; c < cols; c++) {
        let prevK = -1;
        for (let r = 0; r < rows; r++) {
          const k = turncoatAtCell[r * cols + c];
          if (k < 0 || effTcCode(st, turncoat[k]) !== tCode) continue;
          if (prevK >= 0) tryCollinearBridge(prevK, k, true);
          prevK = k;
        }
      }
    }

    // 3. Zero-slack opposite-color separation: when baseMin === maxO, two adjacent O badges
    //    cannot share a straight segment (merging them would drop maxO below baseMin).
    const adjPairs = st.hasGrayTurncoat ? P.tcAdjPairs : P.tcAdjSamePairs;
    if (baseMin === maxO && adjPairs) {
      for (let pi = 0; pi < adjPairs.length; pi++) {
        const { k: k1, kb: k2, dir, xBetween: x } = adjPairs[pi];
        if (effTcCode(st, turncoat[k1]) !== oppCode || effTcCode(st, turncoat[k2]) !== oppCode) continue;
        if (e[x] !== E_UNKNOWN || tcEdgeSeen.has(x)) continue;
        tcEdgeSeen.add(x);
        const isVert = dir === 2;
        out.push({
          sets: [['e', x, E_OFF]],
          info: {
            mode: 'splitOpp',
            tcIdx: k1,
            cell: turncoat[k1].cell,
            otherCell: turncoat[k2].cell,
            t: O,
            oppT: T,
            nT,
            maxO,
            baseMin,
            edge: x,
            isVert,
          },
        });
      }
    }
  }
  return out;
}

// ------------------------------------------------------------ Fast lookahead helpers for js/imagine.js

const EASY_TC_RULES = [
  ['tcGraySameSeg', findTcGraySameSeg],
  ['tcBorder', findTcBorder],
  ['tcAdjOpposite', findTcAdjOpposite],
  ['tcStraight', findTcStraight],
  ['tcGrayPathTurn', findTcGrayPathTurn],
  ['tcOppositeBlocker', findTcOppositeBlocker],
];

const MED_TC_RULES = [
  ['tcGrayAdjAxis', findTcGrayAdjAxis],
  ['tcNoSameTurn', findTcNoSameTurn],
  ['tcSameAdjBridge', findTcSameAdjBridge],
  ['tcGrayOneColor', findTcGrayOneColor],
  ['tcOneSidedAxis', findTcOneSidedAxis],
];

const tcStepOpts = { stepCache: { tcGen: -1 } };

export function findEasyTurncoatStep(P, st, tryEmit) {
  for (let i = 0; i < EASY_TC_RULES.length; i++) {
    const [id, fn] = EASY_TC_RULES[i];
    const hits = fn(P, st);
    for (let h = 0; h < hits.length; h++) {
      const em = tryEmit(id, hits[h].sets, hits[h].info);
      if (em) return em;
    }
  }
  return null;
}

export function findMediumTurncoatStep(P, st, tryEmit) {
  tcStepOpts.stepCache.tcGen = -1;
  for (let i = 0; i < MED_TC_RULES.length; i++) {
    const [id, fn] = MED_TC_RULES[i];
    const hits = fn(P, st, tcStepOpts);
    for (let h = 0; h < hits.length; h++) {
      const em = tryEmit(id, hits[h].sets, hits[h].info);
      if (em) return em;
    }
  }
  return null;
}

// ------------------------------------------------------------ Rule table

const grayTcActive = (P, st) => Boolean(st ? st.hasGrayTurncoat : P.hasGrayTurncoat);

const grayTcNoDoc = 'experimental gray Turncoat tasting rule (prototype)';

export const TURNCOAT_RULES = [
  { id: 'tcGraySameSeg', tier: 'Beginner', weight: 2, turncoatOnly: true, grayTurncoatOnly: true, active: grayTcActive, noDoc: grayTcNoDoc, label: 'a gray badge on the same drawn straight segment as a circle or diamond must share its type', find: findTcGraySameSeg },
  { id: 'tcBorder', tier: 'Beginner', weight: 3, turncoatOnly: true, label: 'a Turncoat badge on the board edge must run straight along the border', find: findTcBorder },
  { id: 'tcAdjOpposite', tier: 'Beginner', weight: 4, turncoatOnly: true, label: 'adjacent circle and diamond badges cannot share a straight segment, forcing both perpendicular', find: findTcAdjOpposite },
  { id: 'tcStraight', tier: 'Beginner', weight: 4, turncoatOnly: true, label: 'a Turncoat badge with one edge drawn or one axis blocked must go straight along the open axis', find: findTcStraight },
  { id: 'tcGrayPathTurn', tier: 'Beginner', weight: 4, turncoatOnly: true, grayTurncoatOnly: true, active: grayTcActive, noDoc: grayTcNoDoc, label: 'along a drawn path, the next badged segment after a turn from a circle or diamond must be the opposite type', find: findTcGrayPathTurn },
  { id: 'tcOppositeBlocker', tier: 'Beginner', weight: 5, turncoatOnly: true, label: 'an active straight run through a Turncoat badge cannot extend straight into an opposite badge or collinear opposite shaft ahead', find: findTcOppositeBlocker },
  { id: 'tcGrayAdjAxis', tier: 'Medium', weight: 7, turncoatOnly: true, grayTurncoatOnly: true, active: grayTcActive, noDoc: grayTcNoDoc, label: 'a gray badge forced to meet a colored badge or shaft along every viable axis must adopt the matching or alternating type', find: findTcGrayAdjAxis },
  { id: 'tcNoSameTurn', tier: 'Medium', weight: 9, turncoatOnly: true, label: 'after turning off a Turncoat segment, the path cannot enter a same-type badge or same-type open end without passing the other type first', find: findTcNoSameTurn },
  { id: 'tcSameAdjBridge', tier: 'Medium', weight: 10, turncoatOnly: true, label: 'adjacent same-type badges must share a straight segment when running parallel would force an immediate U-turn between them', find: findTcSameAdjBridge },
  { id: 'tcGrayOneColor', tier: 'Medium', weight: 11, turncoatOnly: true, grayTurncoatOnly: true, active: grayTcActive, noDoc: grayTcNoDoc, label: 'a gray badge that hits a local Turncoat conflict on both axes as one type must be the other type', find: findTcGrayOneColor },
  { id: 'tcOneSidedAxis', tier: 'Medium', weight: 12, turncoatOnly: true, label: 'a Turncoat badge whose horizontal or vertical axis immediately hits a mixed shaft or same-type turn must run along the other axis', find: findTcOneSidedAxis },
  { id: 'tcColorCorridor', tier: 'Hard', weight: 15, turncoatOnly: true, label: 'a forced corridor leaving a Turncoat badge or segment cannot dead-end into a same-type badge after turning or an opposite badge straight ahead', find: findTcColorCorridor },
  { id: 'tcGrayColorReach', tier: 'Hard', weight: 18, turncoatOnly: true, grayTurncoatOnly: true, active: grayTcActive, noDoc: grayTcNoDoc, label: 'a gray badge whose reachable neighbor badges only permit one type across all viable axes must be that type', find: findTcGrayColorReach },
  { id: 'tcAxisColorReach', tier: 'Hard', weight: 19, turncoatOnly: true, label: 'an unoriented Turncoat badge cannot run along an axis whose straight run is sealed off from every opposite-type badge', find: findTcAxisColorReach },
  { id: 'tcColorReach', tier: 'Hard', weight: 20, turncoatOnly: true, label: 'a path that has turned off a Turncoat badge must be able to reach an opposite-type badge before hitting another badge of the same type', find: findTcColorReach },
  { id: 'tcShaftBudget', tier: 'Hard', weight: 22, turncoatOnly: true, label: 'circles and diamonds must form the same number of straight segments, forcing crowded badges to share lines', find: findTcShaftBudget },
];

// ------------------------------------------------------------ Chain step descriptions & Hint explainers

function describeTurncoatChainStep(P, step, { cellName, edgeName }) {
  const { rule, info } = step;
  if (!info || info.cell === undefined) return null;
  const loc = cellName(P, info.cell);
  const lbl = tcLabel(info.t);
  switch (rule) {
    case 'tcGraySameSeg':
      return `the gray badge at ${cellName(P, info.grayCell)} shares a straight segment with ${lbl} ${loc}, so it is a ${lbl}`;
    case 'tcGrayPathTurn':
      return `after turning off ${lbl} ${loc}, the gray badge at ${cellName(P, info.grayCell)} must be a ${tcLabel(info.deduceT)}`;
    case 'tcGrayAdjAxis':
      return `the gray badge at ${loc} must be a ${lbl}`;
    case 'tcGrayOneColor':
      return `the gray badge at ${loc} cannot be a ${tcLabel(info.elimT)} on either axis, so it is a ${lbl}`;
    case 'tcGrayColorReach':
      return `the gray badge at ${loc} can only match or alternate as a ${lbl}`;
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
    case 'tcShaftBudget':
      if (info.mode === 'colorGray') {
        return `every remaining gray badge must be a ${lbl} so ${lbl} segments match the ${info.baseMin} ${tcOppLabel(info.t)} segments`;
      }
      if (info.mode === 'splitOpp') {
        return `merging ${lbl}s ${loc} and ${cellName(P, info.otherCell)} leaves too few ${lbl} segments for the ${tcOppLabel(info.t)}s`;
      }
      if (info.mode === 'bridge') {
        return `${lbl}s ${loc} and ${cellName(P, info.otherCell)} must share a straight segment to fit within ${info.maxO} ${tcOppLabel(info.t)} segments`;
      }
      return `${lbl} ${loc} must run ${axisWord(info.liveVert)} so all ${lbl}s fit in at most ${info.maxO} straight segments`;
    default:
      return null;
  }
}

function explainTurncoatStep(P, { rule, info }, { cellName, roles, nudgeRoles }) {
  if (!info || info.cell === undefined) return null;
  const loc = cellName(P, info.cell);
  const lbl = tcLabel(info.t);
  const opp = tcOppLabel(info.t);
  if (roles) roles.clue.push(info.cell);
  if (nudgeRoles) nudgeRoles.clue.push(info.cell);

  switch (rule) {
    case 'tcGraySameSeg': {
      const gLoc = cellName(P, info.grayCell);
      if (roles) { roles.focus.push(info.grayCell); nudgeRoles?.focus.push(info.grayCell); }
      return {
        nudge: `Trace the straight segment from the ${lbl} at ${loc} to the gray badge at ${gLoc}.`,
        text: `The gray badge at ${gLoc} lies on the same drawn straight segment as the ${lbl} at ${loc}, so it must be a ${lbl}.`,
      };
    }
    case 'tcGrayPathTurn': {
      const gLoc = cellName(P, info.grayCell);
      const dedLbl = tcLabel(info.deduceT);
      if (roles) { roles.focus.push(info.grayCell); nudgeRoles?.focus.push(info.grayCell); }
      return {
        nudge: `Follow the drawn path from the ${lbl} at ${loc} around the turn to the gray badge at ${gLoc}.`,
        text: `After turning off the ${lbl} segment at ${loc}, the next badge along the path at ${gLoc} must be a ${dedLbl}.`,
      };
    }
    case 'tcGrayAdjAxis': {
      if (roles) {
        if (info.src1 >= 0) roles.focus.push(info.src1);
        if (info.src2 >= 0) roles.focus.push(info.src2);
        if (nudgeRoles && info.src1 >= 0) nudgeRoles.focus.push(info.src1);
        if (nudgeRoles && info.src2 >= 0) nudgeRoles.focus.push(info.src2);
      }
      if (info.mode === 'bothAxes') {
        const s1 = cellName(P, info.src1), s2 = cellName(P, info.src2);
        return {
          nudge: `Check both straight axes through the gray badge at ${loc} against ${s1} and ${s2}.`,
          text: `Whether the gray badge at ${loc} runs vertically or horizontally, meeting ${tcLabel(info.src1T)} ${s1} or ${tcLabel(info.src2T)} ${s2} forces it to be a ${lbl}.`,
        };
      }
      const s1 = cellName(P, info.src1);
      const rel = info.viaTurn
        ? `connects around a turn to the ${tcLabel(info.src1T)} at ${s1}`
        : `shares a straight segment with the ${tcLabel(info.src1T)} at ${s1}`;
      return {
        nudge: `Look at the gray badge at ${loc} along its open axis toward ${s1}.`,
        text: `Along its only open axis, the gray badge at ${loc} ${rel}, forcing it to be a ${lbl}.`,
      };
    }
    case 'tcGrayOneColor': {
      const elim = tcLabel(info.elimT);
      if (roles) {
        if (info.vOther >= 0) roles.focus.push(info.vOther);
        if (info.hOther >= 0) roles.focus.push(info.hOther);
        if (info.vPivot >= 0) roles.focus.push(info.vPivot);
        if (info.hPivot >= 0) roles.focus.push(info.hPivot);
        if (nudgeRoles) {
          if (info.vOther >= 0) nudgeRoles.focus.push(info.vOther);
          if (info.hOther >= 0) nudgeRoles.focus.push(info.hOther);
        }
      }
      const describeAxisFail = (reason, otherCell, otherT) => {
        const oLoc = otherCell >= 0 ? cellName(P, otherCell) : null;
        const oLbl = otherT ? tcLabel(otherT) : 'badge';
        switch (reason) {
          case 'blocked': return 'is blocked';
          case 'deadNeighbor': return oLoc ? `hits a dead end at ${oLoc}` : 'hits a dead end';
          case 'branch': return oLoc ? `would branch at ${oLoc}` : 'would branch';
          case 'hitOpp': return oLoc ? `hits the ${oLbl} at ${oLoc}` : `hits an opposite ${oLbl}`;
          case 'hitOppShaft': return oLoc ? `runs straight into the ${oLbl} segment from ${oLoc}` : `runs into an opposite segment`;
          case 'hitSameTurn': return oLoc ? `turns into the ${oLbl} segment from ${oLoc}` : `turns into a same-type segment`;
          case 'forcedOpp': return oLoc ? `is forced straight into the ${oLbl} at ${oLoc}` : `is forced into an opposite ${oLbl}`;
          case 'forcedSameTurn': return oLoc ? `is forced to turn into the ${oLbl} at ${oLoc}` : `is forced to turn into a same-type ${oLbl}`;
          default: return oLoc ? `clashes at ${oLoc}` : 'is blocked';
        }
      };
      const vWhy = describeAxisFail(info.vReason, info.vOther, info.vOtherT);
      const hWhy = describeAxisFail(info.hReason, info.hOther, info.hOtherT);
      return {
        nudge: `Check which badge type works along either axis through the gray badge at ${loc}.`,
        text: `If the gray badge at ${loc} were a ${elim}, vertically it ${vWhy} and horizontally it ${hWhy} — so it must be a ${lbl}.`,
      };
    }
    case 'tcGrayColorReach': {
      const dirWord = (d) => (d === 0 ? 'up' : d === 1 ? 'right' : d === 2 ? 'down' : 'left');
      const fmtList = (arr) => (arr.length === 1
        ? arr[0]
        : arr.length === 2
          ? `${arr[0]} or ${arr[1]}`
          : `${arr.slice(0, -1).join(', ')}, or ${arr[arr.length - 1]}`);
      const describeProof = (proof) => {
        const dirPhrase = `leaving ${dirWord(proof.dir)}`;
        const hits = Array.isArray(proof.hits) ? proof.hits : [];
        if (!hits.length) return `${dirPhrase}, every route forces it to be a ${lbl}`;
        const shown = hits.slice(0, 3);
        const allTurned = shown.every((h) => !h.straight);
        const allStraight = shown.every((h) => h.straight);
        const suffix = hits.length > 3 ? ` (among ${hits.length} badges)` : '';
        if (allTurned) {
          const locs = fmtList(shown.map((h) => cellName(P, h.cell)));
          const noun = shown.length === 1 ? `the ${tcLabel(shown[0].t)} at ${locs}` : `the ${tcLabel(shown[0].t)}s at ${locs}`;
          return `${dirPhrase}, every route after turning leads to ${noun}${suffix}`;
        }
        if (allStraight) {
          const locs = fmtList(shown.map((h) => cellName(P, h.cell)));
          const noun = shown.length === 1 ? `the ${tcLabel(shown[0].t)} at ${locs}` : `the ${tcLabel(shown[0].t)}s at ${locs}`;
          return `${dirPhrase}, every route meets ${noun}${suffix} straight ahead`;
        }
        const items = shown.map((h) => {
          const hLoc = cellName(P, h.cell);
          const hLbl = tcLabel(h.t);
          return h.straight ? `the ${hLbl} at ${hLoc} straight ahead` : `the ${hLbl} at ${hLoc} after a turn`;
        });
        return `${dirPhrase}, every reachable route leads to ${fmtList(items)}${suffix}`;
      };

      const vProof = info.vProof || null;
      const hProof = info.hProof || null;
      const deadAxis = info.deadAxis || null;
      if (roles) {
        const focusSeen = new Set();
        const addFocus = (proof) => {
          if (!proof || !Array.isArray(proof.hits)) return;
          for (let i = 0; i < proof.hits.length && focusSeen.size < 4; i++) {
            const c = proof.hits[i].cell;
            if (focusSeen.has(c)) continue;
            focusSeen.add(c);
            roles.focus.push(c);
            if (nudgeRoles) nudgeRoles.focus.push(c);
          }
        };
        addFocus(vProof);
        addFocus(hProof);
      }

      let body;
      if (vProof && hProof) {
        body = `vertically ${describeProof(vProof)}, and horizontally ${describeProof(hProof)}, forcing it to be a ${lbl}`;
      } else {
        const activeProof = vProof || hProof;
        const activeVert = Boolean(vProof);
        if (activeProof && deadAxis) {
          const deadPhrase = deadAxis.deadDir >= 0
            ? `running ${axisWord(deadAxis.isVert)} hits a dead end leaving ${dirWord(deadAxis.deadDir)}`
            : `running ${axisWord(deadAxis.isVert)} makes its two ends disagree`;
          body = `${deadPhrase}, so it must run ${axisWord(activeVert)}; ${describeProof(activeProof)}, forcing it to be a ${lbl}`;
        } else if (activeProof) {
          body = `running ${axisWord(activeVert)}, ${describeProof(activeProof)}, forcing it to be a ${lbl}`;
        } else {
          const axisPhrase = info.oriented ? `running ${axisWord(info.isVert)}` : `on either straight axis`;
          body = `${axisPhrase}, every reachable route forces it to be a ${lbl} (never a ${opp})`;
        }
      }
      return {
        nudge: `Check which colored badges the gray badge at ${loc} can reach next.`,
        text: `At the gray badge at ${loc}, ${body}.`,
      };
    }
    case 'tcBorder':
      return {
        nudge: `Look at the border ${lbl} at ${loc}.`,
        text: `The ${lbl} at ${loc} sits on the edge of the board, so the loop must pass straight ${axisWord(info.isVert)} through it.`,
      };
    case 'tcAdjOpposite': {
      const otherLoc = cellName(P, info.otherCell);
      if (roles) roles.clue.push(info.otherCell);
      if (nudgeRoles) nudgeRoles.clue.push(info.otherCell);
      return {
        nudge: `Look at the adjacent ${lbl} at ${loc} and ${tcLabel(info.otherT)} at ${otherLoc}.`,
        text: `The ${lbl} at ${loc} and ${tcLabel(info.otherT)} at ${otherLoc} cannot share a straight segment, so both must run straight ${axisWord(info.perpVert)}.`,
      };
    }
    case 'tcStraight': {
      const why = info.mode === 'continue'
        ? `already has a segment entering it, so it must continue straight ${axisWord(info.isVert)}`
        : `is blocked on the ${axisAdj(!info.isVert)} axis, so it must run straight ${axisWord(info.isVert)}`;
      return {
        nudge: `Look at the ${lbl} at ${loc}.`,
        text: `The ${lbl} at ${loc} ${why}.`,
      };
    }
    case 'tcOppositeBlocker': {
      const otherLoc = cellName(P, info.otherCell);
      if (roles) { roles.focus.push(info.otherCell); nudgeRoles?.focus.push(info.otherCell); }
      if (info.mode === 'shafts') {
        return {
          nudge: `Trace the straight runs from ${lbl} ${loc} and ${tcLabel(info.otherT)} ${otherLoc}.`,
          text: `The straight run from ${lbl} ${loc} cannot merge straight into the opposite ${tcLabel(info.otherT)} shaft from ${otherLoc}.`,
        };
      }
      return {
        nudge: `Trace the straight run from ${loc} toward the ${tcLabel(info.otherT)} at ${otherLoc}.`,
        text: `The straight run through the ${lbl} at ${loc} cannot enter the opposite ${tcLabel(info.otherT)} at ${otherLoc}.`,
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
      if (info.mode === 'enterSameBadge') {
        return {
          nudge: `Check where the path leaving ${lbl} ${loc} would turn at ${cellName(P, info.pivot)}.`,
          text: `After turning off ${lbl} ${loc}, the path cannot enter another ${lbl} at ${otherLoc} without passing a ${opp} first.`,
        };
      }
      return {
        nudge: `Check the two open ends coming from ${lbl} ${loc} and ${lbl} ${otherLoc}.`,
        text: `Joining those ends at ${cellName(P, info.pivot)} would connect ${lbl} ${loc} directly to ${lbl} ${otherLoc} around a turn with no ${opp} in between.`,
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
        nudge: `Look at the adjacent ${lbl}s at ${loc} and ${otherLoc} near ${pLoc}.`,
        text: `If the ${lbl}s at ${loc} and ${otherLoc} did not share this segment, both would run ${axisWord(info.perpVert)} and link around a U-turn through ${pLoc} with no ${opp} in between.`,
      };
    }
    case 'tcOneSidedAxis': {
      if (roles) {
        if (info.otherCell >= 0) roles.focus.push(info.otherCell);
        if (info.pivot >= 0) roles.focus.push(info.pivot);
        if (nudgeRoles && info.otherCell >= 0) nudgeRoles.focus.push(info.otherCell);
      }
      let why;
      if (info.reason === 'grayMixedAxis') {
        why = `running ${axisWord(info.deadVert)} forces conflicting types from ${tcLabel(info.pivotT)} ${cellName(P, info.pivot)} and ${tcLabel(info.otherT)} ${cellName(P, info.otherCell)}`;
      } else if (info.reason === 'hitOpp' || info.reason === 'hitOppShaft' || info.reason === 'forcedOpp') {
        why = `running ${axisWord(info.deadVert)} forces it straight into the opposite ${tcLabel(info.otherT)} at ${cellName(P, info.otherCell)}`;
      } else if (info.reason === 'hitSameTurn' || info.reason === 'forcedSameTurn') {
        why = `running ${axisWord(info.deadVert)} connects around a turn directly to ${lbl} ${cellName(P, info.otherCell)} with no ${opp} in between`;
      } else {
        why = `running ${axisWord(info.deadVert)} hits a dead end at ${cellName(P, info.pivot)}`;
      }
      return {
        nudge: `Look at which straight axis is open through the ${lbl} at ${loc}.`,
        text: `At the ${lbl} at ${loc}, ${why} — so it must run straight ${axisWord(info.liveVert)}.`,
      };
    }
    case 'tcColorCorridor': {
      const otherLoc = cellName(P, info.otherCell);
      if (roles) {
        roles.focus.push(info.pivot, info.otherCell);
        if (Array.isArray(info.trail)) {
          for (let i = 0; i < info.trail.length; i++) {
            const c = info.trail[i];
            if (c !== info.pivot && c !== info.otherCell && c !== info.cell) roles.focus.push(c);
          }
        }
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
        why = `forces a corridor into another ${lbl} at ${otherLoc} after turning, with no ${opp} in between`;
      }
      const startUpper = info.pivot === info.cell
        ? `Leaving ${lbl} ${loc}`
        : `Leaving ${cellName(P, info.pivot)} from ${lbl} ${loc}`;
      const startLower = info.pivot === info.cell
        ? `leaving ${lbl} ${loc}`
        : `leaving ${cellName(P, info.pivot)} from ${lbl} ${loc}`;
      return {
        nudge: `Trace the forced corridor ${startLower}.`,
        text: `${startUpper} ${why}.`,
      };
    }
    case 'tcAxisColorReach': {
      const endWord = info.deadDir === 0 ? 'top' : info.deadDir === 1 ? 'right' : info.deadDir === 2 ? 'bottom' : info.deadDir === 3 ? 'left' : null;
      const blockers = Array.isArray(info.blockers) ? info.blockers : [];
      if (roles && blockers.length) {
        for (let i = 0; i < blockers.length; i++) {
          roles.focus.push(blockers[i]);
          nudgeRoles?.focus.push(blockers[i]);
        }
      }
      const endPhrase = endWord ? `its ${endWord} end` : 'one end';
      const byPhrase = blockers.length
        ? ` by the highlighted ${blockers.length === 1 ? 'badge' : 'badges'}`
        : '';
      return {
        nudge: `Check whether both ends of ${lbl} ${loc} can reach a ${opp} on either axis.`,
        text: `If ${lbl} ${loc} ran ${axisWord(info.deadVert)}, ${endPhrase} would be sealed off from every ${opp}${byPhrase} — so it must run ${axisWord(info.liveVert)}.`,
      };
    }
    case 'tcColorReach': {
      const pLoc = cellName(P, info.pivot);
      const blockers = Array.isArray(info.blockers) ? info.blockers : [];
      if (roles) {
        roles.focus.push(info.pivot);
        nudgeRoles?.focus.push(info.pivot);
        for (let i = 0; i < blockers.length; i++) {
          if (blockers[i] !== info.cell && blockers[i] !== info.pivot) {
            roles.focus.push(blockers[i]);
            nudgeRoles?.focus.push(blockers[i]);
          }
        }
      }
      if (info.mode === 'deadBranch') {
        return {
          nudge: `Check whether the open end at ${pLoc} (leaving ${lbl} ${loc}) can reach any ${opp}.`,
          text: `After turning off ${lbl} ${loc}, that branch past ${pLoc} is sealed off from every ${opp} without hitting a ${lbl} first.`,
        };
      }
      return {
        nudge: `Look for the only way the open end at ${pLoc} (leaving ${lbl} ${loc}) can reach a ${opp}.`,
        text: `After turning off ${lbl} ${loc}, every route from ${pLoc} to a ${opp} without hitting a ${lbl} first must cross this bridge.`,
      };
    }
    case 'tcShaftBudget': {
      const segWord = (n) => (n === 1 ? 'straight segment' : 'straight segments');
      if (info.mode === 'colorGray') {
        const gWord = info.grayCount === 1 ? 'remaining gray badge' : `${info.grayCount} remaining gray badges`;
        return {
          nudge: `Count the minimum ${opp} straight segments against the remaining ${lbl} and gray badges.`,
          text: `The ${info.nT} ${opp}s require at least ${info.baseMin} ${segWord(info.baseMin)}, and even using every ${gWord} as a ${lbl} gives at most ${info.maxO}.`,
        };
      }
      if (info.mode === 'splitOpp') {
        const otherLoc = cellName(P, info.otherCell);
        if (roles) {
          roles.clue.push(info.otherCell);
          nudgeRoles?.clue.push(info.otherCell);
        }
        const needStr = info.nT === info.baseMin
          ? `The ${info.nT} ${opp}s must sit on ${info.baseMin} separate ${segWord(info.baseMin)}`
          : `The ${info.nT} ${opp}s require at least ${info.baseMin} ${segWord(info.baseMin)}`;
        return {
          nudge: `Count how many ${opp} straight segments are needed versus how many ${lbl} segments remain.`,
          text: `${needStr}, and the ${lbl}s can form at most ${info.maxO}. Merging ${loc} and ${otherLoc} onto one line would drop that to ${info.maxO - 1}, so they must run separately.`,
        };
      }
      if (roles && Array.isArray(info.oppCells)) {
        for (let i = 0; i < info.oppCells.length; i++) {
          roles.focus.push(info.oppCells[i]);
        }
      }
      if (info.mode === 'bridge') {
        const otherLoc = cellName(P, info.otherCell);
        if (roles) {
          roles.clue.push(info.otherCell);
          nudgeRoles?.clue.push(info.otherCell);
        }
        const needPhrase = info.needIfBad < 0
          ? `leaves a ${lbl} with no valid straight line`
          : `would force at least ${info.needIfBad} ${lbl} ${segWord(info.needIfBad)}`;
        return {
          nudge: `Count the ${opp}s and check whether the ${lbl}s at ${loc} and ${otherLoc} can afford separate lines.`,
          text: `With at most ${info.maxO} ${opp} ${segWord(info.maxO)}, the ${info.nT} ${lbl}s must fit into at most ${info.maxO} lines — splitting ${loc} and ${otherLoc} ${needPhrase}, so they must share a ${axisAdj(info.isVert)} segment.`,
        };
      }
      const needPhrase = info.needIfBad < 0
        ? `leaves a ${lbl} with no valid straight line`
        : `would force at least ${info.needIfBad} ${lbl} ${segWord(info.needIfBad)}`;
      return {
        nudge: `Count the ${opp} straight segments against how many lines the ${lbl}s need, looking at ${lbl} ${loc}.`,
        text: `With at most ${info.maxO} ${opp} ${segWord(info.maxO)}, the ${info.nT} ${lbl}s must fit into at most ${info.maxO} lines — running ${loc} ${axisWord(info.deadVert)} ${needPhrase}, so it must run ${axisWord(info.liveVert)}.`,
      };
    }
    default:
      return null;
  }
}

export const turncoatRules = {
  docSection: {
    id: 'variant-turncoat',
    title: 'Turncoat',
    icon: '🎭',
    summaryMd: 'Every circle and diamond sits on an intersection that the single closed loop must pass **straight through** (never turning on a badge or skipping one). A single straight segment may pass through **multiple badges of the same type**, but never both types. Whenever the loop turns off a clued straight segment, the **next** badge it visits must be the **opposite type** — cycling circle → diamond → circle → diamond around the whole loop (**empty turns and unclued segments** in between, one or more turns, are allowed).',
    summaryHtml: 'Every circle and diamond sits on an intersection that the single closed loop must pass <b>straight through</b> (never turning on a badge or skipping one). A single straight segment may pass through <b>multiple badges of the same type</b>, but never both types. Whenever the loop turns off a clued straight segment, the <b>next</b> badge it visits must be the <b>opposite type</b> — cycling circle → diamond → circle → diamond around the whole loop (<b>empty turns and unclued segments</b> in between, one or more turns, are allowed).',
  },
  auditLabel: 'Turncoat badges',
  auditSeed: 93419,
  auditRaw(raw, { allVoids, seenCircles }) {
    const seen = new Set();
    for (const s of raw.turncoat || []) {
      if (s.t !== 'A' && s.t !== 'B' && s.t !== 'G') return `bad turncoat type "${s.t}"`;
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
      } else if (cl.t === 'B') {
        g += `<path d="${dHalo}" fill="#ffffff"/>`;
        g += `<path d="${dMain}" fill="#fef3c7" stroke="#b45309" stroke-width="2.2" stroke-linejoin="round"/>`;
        g += `<path d="${dIn}" fill="#b45309"/>`;
      } else {
        const sqH = r * 0.98;
        const sqHaloH = sqH + 1.8;
        g += `<rect x="${(-sqHaloH).toFixed(2)}" y="${(-sqHaloH).toFixed(2)}" width="${(sqHaloH * 2).toFixed(2)}" height="${(sqHaloH * 2).toFixed(2)}" rx="${(r * 0.28).toFixed(2)}" fill="#ffffff"/>`;
        g += `<rect x="${(-sqH).toFixed(2)}" y="${(-sqH).toFixed(2)}" width="${(sqH * 2).toFixed(2)}" height="${(sqH * 2).toFixed(2)}" rx="${(r * 0.22).toFixed(2)}" fill="#cbd5e1" stroke="#475569" stroke-width="1.9" stroke-dasharray="3.4 2.1"/>`;
        g += `<text x="0" y="0.5" font-size="${(S * 0.33).toFixed(1)}" font-weight="800" fill="#334155" text-anchor="middle" dominant-baseline="central">?</text>`;
      }
      g += '</g>';
    }
    return g;
  },
  rules: TURNCOAT_RULES,
  firstUnsatisfiedOnClose: firstUnsatisfiedTurncoatOnClose,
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
    if (broke.reason === 'oddCycle') {
      return {
        text: `closing the loop through ${cellName(P, cell)} creates an odd number of badged segments that cannot alternate`,
        cells: [cell, broke.otherCell].filter((c) => c >= 0),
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
