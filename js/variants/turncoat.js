// Turncoat constraint module (pure logic & display, no DOM).
//
// Rules (original single-loop genre on grid intersections):
//   - Single non-crossing closed loop along grid lines.
//   - Each clue sits on a grid intersection `(r, c)`:
//       * Circle (`t: 'A'`, CSV `r:c:TCA`) — indigo circle badge
//       * Diamond (`t: 'B'`, CSV `r:c:TCB`) — amber/gold diamond badge
//       * Gray double-agent (`t: 'G'`, CSV `r:c:TCG`) — secretly a circle or diamond; the normal
//         rules apply to its true type.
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
//   - Both Circle and Diamond (and Gray) badges may sit on non-corner board edges (must run straight along the border).
//   - No Turncoat badge may sit on a board corner or void cell.

import { E_ON, E_OFF, WHITE, BLACK, GRAY } from '../constants.js';
import {
  PERP_DIRS, buildVertexRays, buildEdgeWakeCSR,
} from './_segment_rays.js';

/** Effective Turncoat type ('A' | 'B' | 'G'), respecting dynamically resolved gray types in `st.tcColor`. */
export function effTcType(st, tc) {
  if (tc.t !== 'G' || !st || !st.tcColor) return tc.t;
  const v = st.tcColor[tc.cell];
  return v === WHITE ? 'A' : v === BLACK ? 'B' : 'G';
}

/** Effective Turncoat code: 1 = Circle ('A'), 2 = Diamond ('B'), 0 = unknown Gray ('G'). */
export function effTcCode(st, tc) {
  if (tc.t === 'A') return 1;
  if (tc.t === 'B') return 2;
  if (!st || !st.tcColor) return 0;
  const v = st.tcColor[tc.cell];
  return v === WHITE ? 1 : v === BLACK ? 2 : 0;
}

/** True if edge `x` is in any Turncoat clue's local watch neighborhood (used for lookahead frontier). */
export function isTurncoatEdge(P, x) {
  return Boolean(P.hasTurncoat && P._etcOff && P._etcOff[x] < P._etcOff[x + 1]);
}

/** Attach compiled Turncoat structures to `compiled` (called from `compile()` in `js/logic.js`). */
export function compileTurncoat(compiled, raw) {
  const { N, rows, cols, numEdges, isVoid } = compiled;
  const rawList = raw.turncoat || [];
  const list = [];
  const tcGrays = [];
  let tcGrayAt = null;
  const atCell = new Int32Array(N).fill(-1);
  const maxSteps = Math.max(rows, cols);
  let impossible = false;

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (item.r < 0 || item.r >= rows || item.c < 0 || item.c >= cols) {
      throw new Error(`Turncoat clue out of bounds at (${item.r},${item.c})`);
    }
    if (item.t !== 'A' && item.t !== 'B' && item.t !== 'G') {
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
    if (item.t === 'G') {
      if (!tcGrayAt) tcGrayAt = new Int16Array(N).fill(-1);
      tcGrayAt[cell] = tcGrays.length;
      tcGrays.push(cell);
    }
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
  compiled.tcGrays = tcGrays;
  compiled.tcGrayAt = tcGrayAt;
  compiled.hasGrayTurncoat = tcGrays.length > 0;

  const tcBorderIndices = [];
  const tcAdjOppositePairs = [];
  const tcAdjSamePairs = [];
  const tcAdjPairs = [];
  for (let k = 0; k < list.length; k++) {
    const tc = list[k];
    const hasV = tc.rayE[0].length > 0 && tc.rayE[2].length > 0;
    const hasH = tc.rayE[1].length > 0 && tc.rayE[3].length > 0;
    if (hasV !== hasH) tcBorderIndices.push(k);
    for (let di = 0; di < 2; di++) {
      const dir = di === 0 ? 1 : 2;
      const xBetween = compiled.ed[tc.cell * 4 + dir];
      if (xBetween < 0) continue;
      const bCell = compiled.nb[tc.cell * 4 + dir];
      const kb = atCell[bCell];
      if (kb < 0) continue;
      tcAdjPairs.push({ k, kb, dir, xBetween });
      if (tc.t !== 'G' && list[kb].t !== 'G') {
        if (list[kb].t !== tc.t) tcAdjOppositePairs.push({ k, kb, dir, xBetween });
        else tcAdjSamePairs.push({ k, kb, dir, xBetween });
      }
    }
    const watchSet = new Set();
    for (let d = 0; d < 4; d++) {
      const re = tc.rayE[d], rv = tc.rayV[d];
      for (let s = 0; s < re.length; s++) {
        watchSet.add(re[s]);
        const nxt = rv[s + 1];
        const nk = atCell[nxt];
        if (nk >= 0 && tc.t !== 'G' && list[nk].t !== 'G' && list[nk].t !== tc.t) break;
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
  compiled.tcBorderIndices = Int16Array.from(tcBorderIndices);
  compiled.tcAdjOppositePairs = tcAdjOppositePairs;
  compiled.tcAdjSamePairs = tcAdjSamePairs;
  compiled.tcAdjPairs = tcAdjPairs;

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
  if (tag !== 'TCA' && tag !== 'TCB' && tag !== 'TCG') return false;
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


let tcUiDeg = new Uint8Array(0);
let tcUiVisE = new Uint8Array(0);

/**
 * Trace all drawn E_ON open paths and closed cycles on `P` to inspect Turncoat shafts & alternation
 * (used by live UI `turncoatStates` and `firstUnsatisfiedTurncoat`).
 * When `tcColor` (Uint8Array indexed by cell: 1=A, 2=B, 3=G) is passed, manual gray labels are respected.
 */
export function analyzeTurncoatPaths(P, e, tcColor = null) {
  const { N, numEdges, ed, nb, edgeA, edgeB, turncoat, turncoatAtCell } = P;
  if (tcUiDeg.length < N) tcUiDeg = new Uint8Array(N);
  if (tcUiVisE.length < numEdges) tcUiVisE = new Uint8Array(numEdges);
  const deg = tcUiDeg;
  const visE = tcUiVisE;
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
  const components = [];

  const getType = (k) => {
    const tc = turncoat[k];
    if (tc.t !== 'G') return tc.t;
    if (!tcColor) return '';
    const v = tcColor[tc.cell];
    return v === WHITE ? 'A' : v === BLACK ? 'B' : '';
  };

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
      noteConflict({ kind: 'turnOnClue', tcIdx: k, otherIdx: -1, cell: u, otherCell: -1, t: getType(k) || tc.t });
    } else if (dOn === 2) {
      const c4 = u * 4;
      const on0 = ed[c4] >= 0 && e[ed[c4]] === E_ON;
      const on2 = ed[c4 + 2] >= 0 && e[ed[c4 + 2]] === E_ON;
      const on1 = ed[c4 + 1] >= 0 && e[ed[c4 + 1]] === E_ON;
      const on3 = ed[c4 + 3] >= 0 && e[ed[c4 + 3]] === E_ON;
      if (!((on0 && on2) || (on1 && on3))) {
        noteConflict({ kind: 'turnOnClue', tcIdx: k, otherIdx: -1, cell: u, otherCell: -1, t: getType(k) || tc.t });
      }
    }
  }

  let nextPathId = 0;

  const traceComponent = (startU, startD, isCycle) => {
    let cur = startU;
    let dir = startD;
    let compBad = !isCycle && deg[startU] > 2;
    let segIdx = 0;
    let segHasClue = false;
    let segType = '';
    let segFirstIdx = -1;
    let segFirstKnownIdx = -1;
    let segLastIdx = -1;
    let segLastKnownIdx = -1;

    let firstCluedSegIdx = -1;
    let firstCluedFirstIdx = -1;
    let lastCluedSegIdx = -1;
    let lastCluedLastIdx = -1;
    let compParity = -1;
    let lastKnownIdx = -1;
    let cluedSegCount = 0;
    let edgeCount = 0;
    const visitedClues = isCycle ? new Set() : null;
    const compClues = []; // [k, cluedSegIndex]

    const addClue = (u) => {
      const k = turncoatAtCell[u];
      if (k < 0 || k === segLastIdx) return;
      if (badSet.has(k)) compBad = true;
      const t = getType(k);
      if (visitedClues) visitedClues.add(k);
      compClues.push(k, cluedSegCount);
      if (!segHasClue) {
        segHasClue = true;
        segFirstIdx = k;
      }
      if (t) {
        if (segType && segType !== t) {
          compBad = true;
          noteConflict({
            kind: 'mixedShaft',
            tcIdx: segFirstKnownIdx,
            otherIdx: k,
            cell: turncoat[segFirstKnownIdx].cell,
            otherCell: u,
            t: segType,
          });
        } else if (!segType) {
          segType = t;
          segFirstKnownIdx = k;
        }
        segLastKnownIdx = k;
      }
      segLastIdx = k;
    };

    const finishSeg = () => {
      if (segHasClue) {
        const c = cluedSegCount;
        if (segType) {
          const p = (segType === 'A' ? 0 : 1) ^ (c & 1);
          if (compParity < 0) {
            compParity = p;
          } else if (compParity !== p) {
            compBad = true;
            noteConflict({
              kind: 'sameTurn',
              tcIdx: lastKnownIdx,
              otherIdx: segFirstKnownIdx,
              cell: turncoat[lastKnownIdx].cell,
              otherCell: turncoat[segFirstKnownIdx].cell,
              t: segType,
            });
          }
          lastKnownIdx = segLastKnownIdx;
        }
        if (cluedSegCount === 0) {
          firstCluedSegIdx = segIdx;
          firstCluedFirstIdx = segFirstIdx;
        }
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

      if (deg[cur] !== 2) { if (deg[cur] > 2) compBad = true; finishSeg(); break; }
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
      else { compBad = true; break; }
      segIdx++;
      segHasClue = false;
      segType = '';
      segFirstIdx = -1;
      segFirstKnownIdx = -1;
      segLastIdx = -1;
      segLastKnownIdx = -1;
    }

    if (isCycle) {
      if (cluedSegCount >= 2 && (cluedSegCount & 1) === 1) {
        compBad = true;
        noteConflict({
          kind: 'oddCycle',
          tcIdx: lastCluedLastIdx,
          otherIdx: firstCluedFirstIdx,
          cell: turncoat[lastCluedLastIdx].cell,
          otherCell: turncoat[firstCluedFirstIdx].cell,
          t: getType(firstCluedFirstIdx) || 'G',
        });
      }
      cycles.push({ visitedClues, edgeCount, cluedSegCount, compParity, compClues });
      if (compClues.length) components.push({ compParity, compClues, compBad });
      return;
    }
    if (compClues.length) components.push({ compParity, compClues, compBad });

    const effFirstType = compParity >= 0 ? (compParity === 0 ? 'A' : 'B') : '';
    const effLastType = compParity >= 0 ? (((compParity ^ ((cluedSegCount - 1) & 1)) === 0) ? 'A' : 'B') : '';
    const pathId = nextPathId++;
    if (deg[startU] === 1) {
      endpoints.set(startU, {
        cell: startU,
        otherCell: cur,
        inDir: startD ^ 2,
        lastType: effFirstType,
        lastTcIdx: firstCluedFirstIdx,
        lastCell: firstCluedFirstIdx >= 0 ? turncoat[firstCluedFirstIdx].cell : -1,
        turned: Boolean(cluedSegCount > 0 && firstCluedSegIdx > 0),
        pathId,
        cluedSegCount,
      });
    }
    if (deg[cur] === 1) {
      endpoints.set(cur, {
        cell: cur,
        otherCell: startU,
        inDir: dir,
        lastType: effLastType,
        lastTcIdx: lastCluedLastIdx,
        lastCell: lastCluedLastIdx >= 0 ? turncoat[lastCluedLastIdx].cell : -1,
        turned: Boolean(cluedSegCount > 0 && lastCluedSegIdx < segIdx),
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

  return { conflict, badSet, endpoints, cycles, components };
}

/**
 * Zero-spoiler auto-detected gray Turncoat labels from drawn loop segments (`cur.edges === 1`)
 * and manual gray labels (`autoTCG === 0`), reusing `analyzeTurncoatPaths`.
 */
export function autoTurncoatGrays(P, cur) {
  if (!P || !P.hasGrayTurncoat || !P.tcGrays || !P.tcGrays.length) return null;
  const { N, turncoat, tcGrays, tcGrayAt } = P;
  const nG = tcGrays.length;
  const out = new Uint8Array(nG);
  if (!cur.edges) return out;
  let manualColor = null;
  if (cur.tcGrays) {
    const autos = cur.autoTCG;
    for (let k = 0; k < nG; k++) {
      const lbl = cur.tcGrays[k];
      if ((lbl === WHITE || lbl === BLACK) && !(autos && autos[k])) {
        if (!manualColor) manualColor = new Uint8Array(N);
        manualColor[tcGrays[k]] = lbl;
      }
    }
  }
  const { components } = analyzeTurncoatPaths(P, cur.edges, manualColor);
  const mask = new Uint8Array(nG);
  for (let ci = 0; ci < components.length; ci++) {
    const { compParity, compClues, compBad } = components[ci];
    if (compBad || compParity < 0) continue;
    for (let i = 0; i < compClues.length; i += 2) {
      const tc = turncoat[compClues[i]];
      if (tc.t !== 'G') continue;
      const gk = tcGrayAt[tc.cell];
      if (gk >= 0) mask[gk] |= ((compParity ^ (compClues[i + 1] & 1)) === 0) ? WHITE : BLACK;
    }
  }
  for (let k = 0; k < nG; k++) if (mask[k] === WHITE || mask[k] === BLACK) out[k] = mask[k];
  return out;
}

/**
 * Given a complete valid closed loop `e` on a Turncoat puzzle with gray badges,
 * fill `tcColor[cell]` (WHITE=Circle/'A', BLACK=Diamond/'B') for every gray badge
 * uniquely determined by the board's colored badges (used by `decodeSolution()`).
 */
export function resolveTurncoatColorsFromLoop(P, e, tcColor) {
  if (!P.hasTurncoat || !P.hasGrayTurncoat || !tcColor) return;
  const info = analyzeTurncoatPaths(P, e, null);
  if (info.conflict || info.cycles.length !== 1) return;
  const cyc = info.cycles[0];
  if (cyc.compParity < 0) return;
  const { turncoat } = P;
  const cc = cyc.compClues;
  for (let i = 0; i < cc.length; i += 2) {
    const k = cc[i];
    const segC = cc[i + 1];
    const forced = ((cyc.compParity ^ (segC & 1)) === 0) ? WHITE : BLACK;
    tcColor[turncoat[k].cell] = forced;
  }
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
  const info = analyzeTurncoatPaths(P, e);
  if (info.conflict) return info.conflict.tcIdx >= 0 ? info.conflict.tcIdx : 0;
  if (info.cycles.length !== 1 || info.cycles[0].visitedClues.size < turncoat.length) return 0;
  return -1;
}

function isTurncoatSatisfied(P, edgeArr) {
  return firstUnsatisfiedTurncoat(P, edgeArr) < 0;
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
  let tcColor = null;
  if (P.hasGrayTurncoat && marks.tcGrays) {
    tcColor = new Uint8Array(P.N);
    for (let k = 0; k < P.tcGrays.length; k++) {
      const lbl = marks.tcGrays[k];
      tcColor[P.tcGrays[k]] = lbl === WHITE ? WHITE : lbl === BLACK ? BLACK : GRAY;
    }
  }
  const info = analyzeTurncoatPaths(P, e, tcColor);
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
export function diamondPath(d) {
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
  helpCardIds: ['help-card-turncoat-straight', 'help-card-turncoat-alternate', 'help-card-turncoat-gray'],
  helpCardsFor(P) {
    if (!P || !P.hasTurncoat) {
      return {
        'help-card-turncoat-straight': false,
        'help-card-turncoat-alternate': false,
        'help-card-turncoat-gray': false,
      };
    }
    return {
      'help-card-turncoat-straight': true,
      'help-card-turncoat-alternate': true,
      'help-card-turncoat-gray': Boolean(P.hasGrayTurncoat),
    };
  },
  helpClause: 'going straight through every Turncoat badge, keeping each straight segment monochrome, and alternating circle and diamond segments after turns',
  guideAnchor: '#variant-turncoat',
  hintClueLabel: 'the Turncoat badge',
  hasVertexClueAt: (P, i) => Boolean(P.hasTurncoat && P.turncoatAtCell[i] >= 0),
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasTurncoat
    && (rule.startsWith('tc') || (roles && roles.clue && roles.clue.some((i) => P.turncoatAtCell[i] >= 0))),
  ),
  compile: compileTurncoat,
  serialize: serializeTurncoat,
  parseToken: parseTurncoatToken,
  symmetry: symmetryTurncoat,
  rotateCW: rotateTurncoatCW,
  isSatisfied: isTurncoatSatisfied,
  clueStates: turncoatStates,
  autoX: autoXTurncoat,
  requiredCells: (P) => P.turncoat.map((s) => s.cell),
  printLegend(puzzles, icon) {
    const hasA = puzzles.some((p) => p && p.turncoat?.some((s) => s.t === 'A'));
    const hasB = puzzles.some((p) => p && p.turncoat?.some((s) => s.t === 'B'));
    const hasG = puzzles.some((p) => p && p.turncoat?.some((s) => s.t === 'G'));
    if (!hasA && !hasB && !hasG) return null;
    const out = [
      {
        id: 'turncoat-straight',
        cardId: 'help-card-turncoat-straight',
        icon: icon(`<g transform="translate(8,8)"><circle r="4.2" fill="#111"/><circle r="1.5" fill="#fff"/></g>`),
        text: 'Turncoat badges: go straight through every badge; one straight run may hit multiple of the same type, never both',
      },
      {
        id: 'turncoat-alternate',
        cardId: 'help-card-turncoat-alternate',
        icon: icon(`<g transform="translate(8,8)"><path d="${diamondPath(4.6)}" fill="#fff" stroke="#111" stroke-width="1.35" stroke-linejoin="round"/><path d="${diamondPath(1.9)}" fill="#111"/></g>`),
        text: 'Turncoat turns: after turning off a clued straight run, the next badge must be the opposite type (empty turns allowed)',
      },
    ];
    if (hasG) {
      out.push({
        id: 'turncoat-gray',
        cardId: 'help-card-turncoat-gray',
        icon: icon('<g transform="translate(8,8)"><rect x="-4.1" y="-4.1" width="8.2" height="8.2" rx="1.1" fill="#d4d4d4" stroke="#111" stroke-width="1.25" stroke-dasharray="2.1 1.2"/><text x="0" y="0.4" font-size="6.2" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">?</text></g>'),
        text: 'Gray double agent: go straight through; secretly a circle or a diamond, following all Turncoat rules for its true type',
      });
    }
    return out;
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
  badKeyPrefix: 'tc',
  renderLayer: 'overlay',
  renderBoard(P, { S, vx, vy, states, show, marks }) {
    let g = '';
    const r = S * 0.255;
    const rHalo = (r + 1.8).toFixed(2);
    const rStr = r.toFixed(2);
    const rCore = (r * 0.36).toFixed(2);
    const dOut = r * 1.18;
    const dHalo = diamondPath(dOut + 2.0);
    const dMain = diamondPath(dOut);
    const dIn = diamondPath(dOut * 0.44);
    const sqH = r * 0.98;
    const sqRx = (r * 0.22).toFixed(2);
    const rectTag = (cls, h, rx = sqRx) => `<rect class="${cls}" x="${(-h).toFixed(2)}" y="${(-h).toFixed(2)}" width="${(h * 2).toFixed(2)}" height="${(h * 2).toFixed(2)}" rx="${rx}"/>`;
    const sqFrame = rectTag('tc-gray-frame', r * 1.26);
    const sqAutoHalo = rectTag('tc-halo', r * 1.18 + 1.6, (r * 0.32).toFixed(2));
    const sqAutoPlate = rectTag('tc-auto-plate', r * 1.18);
    const rAuto = (r * 0.78).toFixed(2);
    const rAutoCore = (r * 0.28).toFixed(2);
    const dAutoMain = diamondPath(dOut * 0.80);
    const dAutoIn = diamondPath(dOut * 0.80 * 0.44);
    const qFs = (S * 0.33).toFixed(1);
    const tcGrays = marks && marks.tcGrays ? marks.tcGrays : null;
    const autoTCG = marks && marks.autoTCG ? marks.autoTCG : null;
    const tcGrayAt = P.tcGrayAt || null;

    for (let k = 0; k < P.turncoat.length; k++) {
      const cl = P.turncoat[k];
      const cx = vx(cl.c), cy = vy(cl.r);
      let effT = cl.t;
      let labeled = '';
      let isAuto = false;
      if (cl.t === 'G' && tcGrays && tcGrayAt) {
        const gk = tcGrayAt[cl.cell];
        const lbl = gk >= 0 ? tcGrays[gk] : 0;
        if (lbl === WHITE || lbl === BLACK) {
          effT = lbl === WHITE ? 'A' : 'B';
          isAuto = Boolean(autoTCG && autoTCG[gk]);
          labeled = isAuto ? ' tc-labeled tc-auto' : ' tc-labeled';
        }
      }
      const kind = effT === 'A' ? 'a' : effT === 'B' ? 'b' : 'g';
      const st = states[k] === 'bad' && show.has(`tc${k}`) ? ' bad' : '';
      g += `<g class="tc-badge tc-${kind}${labeled}${st}" transform="translate(${cx.toFixed(1)},${cy.toFixed(1)})">`;
      if (effT === 'A') {
        g += isAuto
          ? `${sqAutoHalo}${sqAutoPlate}<circle class="tc-outer" r="${rAuto}"/><circle class="tc-core" r="${rAutoCore}"/>`
          : `<circle class="tc-halo" r="${rHalo}"/>${labeled ? sqFrame : ''}<circle class="tc-outer" r="${rStr}"/><circle class="tc-core" r="${rCore}"/>`;
      } else if (effT === 'B') {
        g += isAuto
          ? `${sqAutoHalo}${sqAutoPlate}<path class="tc-outer" d="${dAutoMain}"/><path class="tc-core" d="${dAutoIn}"/>`
          : `<path class="tc-halo" d="${dHalo}"/>${labeled ? sqFrame : ''}<path class="tc-outer" d="${dMain}"/><path class="tc-core" d="${dIn}"/>`;
      } else {
        g += `${rectTag('tc-halo', sqH + 1.8, (r * 0.28).toFixed(2))}${rectTag('tc-outer', sqH)}<text class="tc-q" x="0" y="0.5" font-size="${qFs}">?</text>`;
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
    const sqH = r * 0.98;
    for (const cl of P.turncoat) {
      g += `<g class="tc-print" transform="translate(${cl.c},${cl.r})">`;
      if (cl.t === 'A') {
        g += `<circle r="${r}" fill="${INK}" stroke="#fff" stroke-width="0.045"/>`;
        g += `<circle r="${(r * 0.36).toFixed(3)}" fill="#fff"/>`;
      } else if (cl.t === 'B') {
        g += `<path d="${dMain}" fill="#fff" stroke="${INK}" stroke-width="0.072" stroke-linejoin="round"/>`;
        g += `<path d="${dIn}" fill="${INK}"/>`;
      } else {
        g += `<rect x="${(-sqH).toFixed(3)}" y="${(-sqH).toFixed(3)}" width="${(sqH * 2).toFixed(3)}" height="${(sqH * 2).toFixed(3)}" rx="${(r * 0.22).toFixed(3)}" fill="#d4d4d4" stroke="${INK}" stroke-width="0.062" stroke-dasharray="0.13 0.08"/>`;
        g += `<text x="0" y="0.02" font-size="0.35" font-weight="700" fill="${INK}" text-anchor="middle" dominant-baseline="central">?</text>`;
      }
      g += '</g>';
    }
    return g;
  },
};
