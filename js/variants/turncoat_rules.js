// Turncoat human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { E_UNKNOWN, E_ON, E_OFF, OFF as CELL_OFF } from '../constants.js';
import { PERP_DIRS } from './_segment_rays.js';
import { createStampSet, createGenGuard } from './_scratch.js';
// ------------------------------------------------------------ Exact solver scan & propagation
import { diamondPath } from './turncoat.js';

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
export function scanTurncoatForRules(P, e) {
  const res = scanTurncoatFast(P, e, true);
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
    const fast = scanTurncoatFast(P, e, false);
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

const tcEdgeSeen = createStampSet();
const tcVisSet = createStampSet();
const tcScanGuard = createGenGuard();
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
function ensureTcScan(P, e, opts) {
  const sc = opts && opts.stepCache;
  if (sc && sc.tcGen === tcScanGuard.current && tcLastScan) return tcLastScan;
  tcLastScan = scanTurncoatForRules(P, e);
  const g = tcScanGuard.bump();
  if (sc) sc.tcGen = g;
  return tcLastScan;
}

const codeToType = (code) => (code === 1 ? 'A' : (code === 2 ? 'B' : null));
const typeToCode = (t) => (t === 'A' ? 1 : 2);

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
  const { ed, turncoat, tcAdjOppositePairs } = P;
  if (!tcAdjOppositePairs || !tcAdjOppositePairs.length) return [];
  const e = st.e;
  const out = [];
  for (let pi = 0; pi < tcAdjOppositePairs.length; pi++) {
    const { k, kb, dir, xBetween } = tcAdjOppositePairs[pi];
    const a = turncoat[k], b = turncoat[kb];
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
        info: { tcIdx: k, cell: a.cell, t: a.t, otherIdx: kb, otherCell: b.cell, otherT: b.t, perpVert },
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
  tcEdgeSeen.next(P.numEdges);
  for (let k = 0; k < turncoat.length; k++) {
    const tc = turncoat[k];
    const c4 = tc.cell * 4;
    const isV = ed[c4] >= 0 && ed[c4 + 2] >= 0 && e[ed[c4]] === E_ON && e[ed[c4 + 2]] === E_ON;
    const isH = ed[c4 + 1] >= 0 && ed[c4 + 3] >= 0 && e[ed[c4 + 1]] === E_ON && e[ed[c4 + 3]] === E_ON;
    if (!isV && !isH) continue;
    for (let di = 0; di < 2; di++) {
      const d = isV ? (di === 0 ? 0 : 2) : (di === 0 ? 1 : 3);
      let cur = tc.cell;
      while (true) {
        const x = ed[cur * 4 + d];
        if (x < 0 || e[x] === E_OFF) break;
        const nxt = nb[cur * 4 + d];
        if (e[x] === E_ON) { cur = nxt; continue; }
        const nk = turncoatAtCell[nxt];
        if (nk >= 0 && turncoat[nk].t !== tc.t && !tcEdgeSeen.testAndAdd(x)) {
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
export function findTcNoSameTurn(P, st, opts = null) {
  if (!P.hasTurncoat) return [];
  const { ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const scan = ensureTcScan(P, e, opts);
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

      if (!afterTurn) {
        if (epStamp[w] === stamp && epType[w] !== 0 && epType[w] !== tCode
          && epTurned[w] === 0 && epInDir[w] === (d ^ 2)) {
          tcEdgeSeen.add(x);
          out.push({
            sets: [['e', x, E_OFF]],
            info: {
              mode: 'collinearOpp',
              tcIdx: lastIdxU,
              cell: lastCellU,
              t: tStr,
              otherIdx: epLastIdx[w],
              otherCell: epLastCell[w],
              otherT: codeToType(epType[w]),
              pivot: u,
              edge: x,
            },
          });
        }
        continue;
      }

      if (wk >= 0 && turncoat[wk].t === tStr) {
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
            otherT: turncoat[wk].t,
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
  const { ed, nb, turncoat, turncoatAtCell, tcAdjSamePairs } = P;
  if (!tcAdjSamePairs || !tcAdjSamePairs.length) return [];
  const e = st.e;
  const deg = ensureTcScan(P, e, opts).deg;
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

  for (let pi = 0; pi < tcAdjSamePairs.length; pi++) {
    const { k, kb: vk, dir: dirUV, xBetween: x } = tcAdjSamePairs[pi];
    if (e[x] !== E_UNKNOWN || tcEdgeSeen.has(x)) continue;
    const tc = turncoat[k];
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
  return out;
}

/**
 * Medium (weight 12): One-sided axis — an unresolved Turncoat badge cannot run along an axis
 * if drawing its two incident edges on that axis immediately creates a mixed straight shaft
 * or a same-type turn violation (including via an immediate forced 1-exit turn at its neighbor).
 */
export function findTcOneSidedAxis(P, st, opts = null) {
  if (!P.hasTurncoat) return [];
  const { ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const scan = ensureTcScan(P, e, opts);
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

    for (let di = 0; di < 2; di++) {
      const d = di === 0 ? d1 : d2;
      const n = nb[c4 + d];
      if (st.cell && st.cell[n] === CELL_OFF) return { reason: 'blocked' };
      const nk = turncoatAtCell[n];
      if (nk >= 0 && turncoat[nk].t !== tc.t) {
        return { reason: 'hitOpp', otherIdx: nk, otherCell: n, otherT: turncoat[nk].t };
      }
      if (deg[n] >= 2) return { reason: 'branch', pivot: n };
      if (epStamp[n] === stamp) {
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
        if (openCnt === 1) {
          const w = nb[n * 4 + openDir];
          const wk = turncoatAtCell[w];
          if (openDir === d) {
            if (wk >= 0 && turncoat[wk].t !== tc.t) {
              return { reason: 'forcedOpp', otherIdx: wk, otherCell: w, otherT: turncoat[wk].t, pivot: n };
            }
          } else {
            if (wk >= 0 && turncoat[wk].t === tc.t) {
              return { reason: 'forcedSameTurn', otherIdx: wk, otherCell: w, otherT: turncoat[wk].t, pivot: n };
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
    const tCode = typeToCode(tc.t);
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
export function findTcColorCorridor(P, st, opts = null) {
  if (!P.hasTurncoat) return [];
  const { N, ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const scan = ensureTcScan(P, e, opts);
  if (scan.conflict) return [];
  const {
    epCount, stamp, deg, epStamp, epType, epTurned, epInDir,
    epPathId, epSegCnt, epLastIdx, epLastCell, epList,
  } = scan;
  const out = [];
  tcEdgeSeen.next(P.numEdges);

  const traceCorridor = (u, d0, startCode, startType, startTcIdx, initTurned, epPathIdU, epSegCountU, forbidE1, forbidE2) => {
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
        const ct = turncoat[ck].t;
        if (!turned && ct !== startType) {
          return { kind: 'corridorOpp', otherIdx: ck, otherCell: cur, otherT: ct, steps };
        }
        if (turned && ct === startType) {
          return { kind: 'corridorSame', otherIdx: ck, otherCell: cur, otherT: ct, steps };
        }
        if (turned && ct !== startType) return null;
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
        if (nextOnD !== curDir) turned = true;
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
      if (nextD !== curDir) turned = true;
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
        out.push({
          sets: [['e', x0, E_OFF]],
          info: {
            tcIdx: lastIdxU,
            cell: lastCellU,
            t: tStr,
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
    const tCode = typeToCode(tc.t);
    const c4 = tc.cell * 4;
    for (let d0 = 0; d0 < 4; d0++) {
      const x0 = ed[c4 + d0];
      if (x0 < 0 || e[x0] !== E_UNKNOWN || tcEdgeSeen.has(x0)) continue;
      const perp1 = ed[c4 + ((d0 + 1) & 3)];
      const perp2 = ed[c4 + ((d0 + 3) & 3)];
      const conflict = traceCorridor(
        tc.cell, d0, tCode, tc.t, k,
        false, -1, 0, perp1, perp2,
      );
      if (conflict && conflict.steps >= 2) {
        tcEdgeSeen.add(x0);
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
export function findTcAxisColorReach(P, st, opts = null) {
  if (!P.hasTurncoat) return [];
  const { N, ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const scan = ensureTcScan(P, e, opts);
  if (scan.conflict) return [];
  const { deg, stamp, epStamp, epType, epTurned, epInDir, epOtherCell } = scan;
  ensureTcBfsScratch(N);
  const out = [];

  const sideCanReachOpp = (tc, dir, perpE1, perpE2) => {
    const T = tc.t;
    const tCode = typeToCode(T);
    const oppCode = tCode === 1 ? 2 : 1;
    const oppT = T === 'A' ? 'B' : 'A';
    const vStamp = tcVisSet.next(N);
    const vis = tcVisSet.raw;
    const q = tcBfsQBuf;
    vis[tc.cell] = vStamp;
    let qTail = 0;

    const tryTarget = (w) => {
      const wk = turncoatAtCell[w];
      if (wk >= 0 && turncoat[wk].t === oppT && deg[w] < 2) return true;
      return epStamp[w] === stamp && epType[w] === oppCode;
    };

    const isBarrier = (w) => {
      if (st.cell && st.cell[w] === CELL_OFF) return true;
      const wk = turncoatAtCell[w];
      if (wk >= 0 && turncoat[wk].t === T) return true;
      if (deg[w] >= 2) return true;
      return epStamp[w] === stamp && epType[w] === tCode;
    };

    let cur = tc.cell;
    while (true) {
      const x = ed[cur * 4 + dir];
      if (x < 0 || e[x] === E_OFF) break;
      const v = nb[cur * 4 + dir];
      if (v === tc.cell || (st.cell && st.cell[v] === CELL_OFF) || deg[v] >= 2) break;
      const vk = turncoatAtCell[v];
      if (vk >= 0 && turncoat[vk].t !== T) break;

      if (epStamp[v] === stamp) {
        const vt = epType[v];
        if (vt === oppCode) {
          if (epTurned[v] === 0 && epInDir[v] === (dir ^ 2)) break;
          return true;
        }
        if (vt === tCode) {
          if (epTurned[v] === 0 && epInDir[v] === (dir ^ 2)) return true;
          break;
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
          if (epStamp[w] === stamp && epType[w] === 0) {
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
        if (epStamp[w] === stamp && epType[w] === 0) {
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
    const c4 = tc.cell * 4;
    const e0 = ed[c4], e1 = ed[c4 + 1], e2 = ed[c4 + 2], e3 = ed[c4 + 3];
    if (e0 < 0 || e1 < 0 || e2 < 0 || e3 < 0) continue;
    if (e[e0] === E_OFF || e[e1] === E_OFF || e[e2] === E_OFF || e[e3] === E_OFF) continue;

    const vOk = sideCanReachOpp(tc, 0, e1, e3) && sideCanReachOpp(tc, 2, e1, e3);
    const hOk = sideCanReachOpp(tc, 1, e0, e2) && sideCanReachOpp(tc, 3, e0, e2);
    if (vOk === hOk) continue;

    const liveVert = vOk;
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
export function findTcColorReach(P, st, opts = null) {
  if (!P.hasTurncoat) return [];
  const { N, numEdges, ed, nb, turncoat, turncoatAtCell } = P;
  const e = st.e;
  const scan = ensureTcScan(P, e, opts);
  if (scan.conflict || scan.epCount === 0) return [];
  const {
    epCount, stamp, deg, epStamp, epType, epTurned, epInDir,
    epPathId, epSegCnt, epLastIdx, epLastCell, epOtherCell, epList,
  } = scan;
  ensureTcBfsScratch(N);
  const out = [];
  tcEdgeSeen.next(numEdges);

  const canReachOpp = (startCell, tCode, T, epPathIdU, epSegCountU, forbidCell, forbidEdge, recordPathEdges) => {
    const oppCode = tCode === 1 ? 2 : 1;
    const oppT = T === 'A' ? 'B' : 'A';
    const vStamp = tcVisSet.next(N);
    const vis = tcVisSet.raw;
    const parent = recordPathEdges ? tcBfsParentBuf : null;
    const parentEdge = recordPathEdges ? tcBfsParentEdgeBuf : null;
    const q = tcBfsQBuf;
    let qTail = 0;
    if (forbidCell >= 0) vis[forbidCell] = vStamp;

    const tryTarget = (w) => {
      const wk = turncoatAtCell[w];
      if (wk >= 0 && turncoat[wk].t === oppT && deg[w] < 2) return true;
      if (epStamp[w] === stamp && epType[w] === oppCode) {
        if (epPathId[w] !== epPathIdU || epSegCountU >= 2) return true;
      }
      return false;
    };

    const isBarrier = (w) => {
      if (st.cell && st.cell[w] === CELL_OFF) return true;
      const wk = turncoatAtCell[w];
      if (wk >= 0 && turncoat[wk].t === T) return true;
      if (deg[w] >= 2) return true;
      return epStamp[w] === stamp && epType[w] === tCode;
    };

    if (forbidCell >= 0 && startCell !== forbidCell) {
      if (tryTarget(startCell)) return true;
      if (isBarrier(startCell)) return false;
    }

    vis[startCell] = vStamp;
    if (parent) { parent[startCell] = -1; parentEdge[startCell] = -1; }
    q[qTail++] = startCell;
    if (forbidCell >= 0 && startCell !== forbidCell) {
      if (epStamp[startCell] === stamp && epType[startCell] === 0) {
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
        if (epStamp[w] === stamp && epType[w] === 0) {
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
      if (wk >= 0 && turncoat[wk].t === T) continue;
      if (epStamp[w] === stamp && epType[w] === tCode) continue;
      if (!canReachOpp(w, tCode, T, pathIdU, segCntU, u, -1, null)) {
        tcEdgeSeen.add(x);
        out.push({
          sets: [['e', x, E_OFF]],
          info: { mode: 'deadBranch', tcIdx: lastIdxU, cell: lastCellU, t: T, pivot: u, edge: x },
        });
      }
    }

    if (turnedU) {
      const pathEdges = [];
      if (canReachOpp(u, tCode, T, pathIdU, segCntU, -1, -1, pathEdges)) {
        for (let pi = 0; pi < pathEdges.length; pi++) {
          const bx = pathEdges[pi];
          if (bx < 0 || bx >= numEdges || e[bx] !== E_UNKNOWN || tcEdgeSeen.has(bx)) continue;
          if (!canReachOpp(u, tCode, T, pathIdU, segCntU, -1, bx, null)) {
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

// ------------------------------------------------------------ Fast lookahead helpers for js/imagine.js

const EASY_TC_RULES = [
  ['tcBorder', findTcBorder],
  ['tcAdjOpposite', findTcAdjOpposite],
  ['tcStraight', findTcStraight],
  ['tcOppositeBlocker', findTcOppositeBlocker],
];

const MED_TC_RULES = [
  ['tcNoSameTurn', findTcNoSameTurn],
  ['tcSameAdjBridge', findTcSameAdjBridge],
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
