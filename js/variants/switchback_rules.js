// Switchback human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { E_UNKNOWN, E_ON, E_OFF, OFF as CELL_OFF, WHITE, BLACK, FACE_IN, FACE_OUT } from '../constants.js';
import { getAutoFaceView } from '../dual_solver.js';
import { DIR_WORD, PERP_DIRS } from './_segment_rays.js';
import { createStampSet } from './_scratch.js';
import {
  switchbackPlacementFeasible, switchbackLiveAxes, inspectDrawnSwitchbackRun,
  firstUnsatisfiedSwitchback, capFacesOf, hairpinPath, chicanePath,
} from './switchback.js';

// ------------------------------------------------------------ Exact solver propagation

/** Return first Switchback clue index left unsatisfied if `closingEdge` closes the loop now, or -1. */
export function firstUnsatisfiedSwitchbackOnClose(P, st, closingEdge) {
  if (!P.hasSwitchback) return -1;
  const prev = st.e[closingEdge];
  st.e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedSwitchback(P, st.e);
  st.e[closingEdge] = prev;
  return bad;
}

// Reusable scratch buffers for zero-allocation placement intersection in propagateSwitchbackClue
let sbOnHits = new Int16Array(0);
let sbOffHits = new Int16Array(0);


/** Exact placement-intersection propagator for Switchback clue `k`. */
export function propagateSwitchbackClue(P, st, k, setEdge) {
  const sw = P.switchback[k];
  const e = st.e;
  const axes = switchbackLiveAxes(P, e, sw);
  if (axes === 0) return false;
  const pls = sw.placements;
  const piStart = axes === 2 ? sw.vCount : 0;
  const piEnd = axes === 1 ? sw.vCount : pls.length;
  const nE = P.numEdges;
  if (sbOnHits.length < nE) {
    sbOnHits = new Int16Array(nE);
    sbOffHits = new Int16Array(nE);
  }
  let feasCount = 0;
  for (let pi = piStart; pi < piEnd; pi++) {
    const pl = pls[pi];
    if (!switchbackPlacementFeasible(st, pl)) continue;
    feasCount++;
    const on = pl.onEdges;
    for (let i = 0; i < on.length; i++) if (e[on[i]] === E_UNKNOWN) sbOnHits[on[i]]++;
    const off = pl.offEdges;
    for (let i = 0; i < off.length; i++) if (e[off[i]] === E_UNKNOWN) sbOffHits[off[i]]++;
  }
  if (feasCount === 0) return false;
  const watch = sw.watchEdges;
  let ok = true;
  for (let i = 0; i < watch.length; i++) {
    const x = watch[i];
    const onH = sbOnHits[x];
    const offH = sbOffHits[x];
    sbOnHits[x] = 0;
    sbOffHits[x] = 0;
    if (!ok || e[x] !== E_UNKNOWN) continue;
    if (onH === feasCount) {
      if (!setEdge(x, E_ON)) ok = false;
    } else if (offH === feasCount) {
      if (!setEdge(x, E_OFF)) ok = false;
    }
  }
  return ok;
}

/** Fast contradiction check for Switchback clues (used by `js/imagine.js`). */
export function switchbackContradiction(P, st) {
  if (!P.hasSwitchback) return null;
  const { switchback } = P;
  const e = st.e;
  for (let k = 0; k < switchback.length; k++) {
    const sw = switchback[k];
    const axes = switchbackLiveAxes(P, e, sw);
    if (axes === 0) return { kind: 'switchback', sbIdx: k, cell: sw.cell, t: sw.t };
    const pls = sw.placements;
    const piStart = axes === 2 ? sw.vCount : 0;
    const piEnd = axes === 1 ? sw.vCount : pls.length;
    let any = false;
    for (let pi = piStart; pi < piEnd; pi++) {
      if (switchbackPlacementFeasible(st, pls[pi])) { any = true; break; }
    }
    if (!any) return { kind: 'switchback', sbIdx: k, cell: sw.cell, t: sw.t };
  }
  return null;
}

function sbLabel(t) {
  return t === 'U' ? 'U' : 'Z';
}

function axisWord(isVert) {
  return isVert ? 'vertically' : 'horizontally';
}

function axisAdj(isVert) {
  return isVert ? 'vertical' : 'horizontal';
}

const WALL_WORD = ['top', 'right', 'bottom', 'left'];

function shadeWord(v) {
  return v === FACE_IN ? 'Inside' : 'Outside';
}

function flipShade(v) {
  return v === FACE_IN ? FACE_OUT : FACE_IN;
}

function pushFaceTarget(P, sets, seenF, faceView, cf, val) {
  const faceHoleId = P.hasVoids ? P.faceHoleId : null;
  const holeList = P.hasVoids ? P.holeList : null;
  const hid = faceHoleId ? faceHoleId[cf] : -1;
  if (hid >= 0) {
    const grp = holeList[hid];
    for (let i = 0; i < grp.length; i++) {
      const hf = grp[i];
      if ((!faceView || faceView[hf] === 0) && !seenF.has(hf)) {
        seenF.add(hf);
        sets.push(['f', hf, val]);
      }
    }
  } else if ((!faceView || faceView[cf] === 0) && !seenF.has(cf)) {
    seenF.add(cf);
    sets.push(['f', cf, val]);
  }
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

// ------------------------------------------------------------ Beginner rules

/**
 * Beginner (weight 3): Hairpin sitting on a board/void edge where one axis is statically missing
 * at least one side — must run straight along the open axis.
 */
export function findSbBorderHairpin(P, st) {
  if (!P.hasSwitchback) return [];
  const { switchback, sbBorderIndices } = P;
  if (!sbBorderIndices || !sbBorderIndices.length) return [];
  const e = st.e;
  const out = [];
  for (let bi = 0; bi < sbBorderIndices.length; bi++) {
    const k = sbBorderIndices[bi];
    const sw = switchback[k];
    const isVert = sw.rayE[0].length > 0 && sw.rayE[2].length > 0;
    const d1 = isVert ? 0 : 1, d2 = isVert ? 2 : 3;
    const p0 = isVert ? 1 : 0, p1 = isVert ? 3 : 2;
    const sets = [];
    pushUniqueSet(sets, e, sw.rayE[d1][0], E_ON);
    pushUniqueSet(sets, e, sw.rayE[d2][0], E_ON);
    if (sw.rayE[p0].length > 0) pushUniqueSet(sets, e, sw.rayE[p0][0], E_OFF);
    if (sw.rayE[p1].length > 0) pushUniqueSet(sets, e, sw.rayE[p1][0], E_OFF);
    if (sets.length) {
      out.push({ sets, info: { sbIdx: k, cell: sw.cell, t: sw.t, isVert } });
    }
  }
  return out;
}

/**
 * Beginner (weight 4): Two orthogonally adjacent Switchback badges of opposite types (`U` and `S`)
 * cannot share a straight segment — cross out the edge between them and force both perpendicular.
 */
export function findSbAdjOpposite(P, st) {
  if (!P.hasSwitchback) return [];
  const { ed, switchback, sbAdjOppositePairs } = P;
  if (!sbAdjOppositePairs || !sbAdjOppositePairs.length) return [];
  const e = st.e;
  const out = [];
  for (let pi = 0; pi < sbAdjOppositePairs.length; pi++) {
    const { k, ok2, d, x } = sbAdjOppositePairs[pi];
    if (e[x] === E_ON) continue;
    const sw = switchback[k];
    const other = switchback[ok2];
    const [p0, p1] = PERP_DIRS[d];
    const opp = d ^ 2;
    const sets = [];
    pushUniqueSet(sets, e, x, E_OFF);
    for (let bi = 0; bi < 2; bi++) {
      const b4 = (bi === 0 ? sw.cell : other.cell) * 4;
      pushUniqueSet(sets, e, ed[b4 + p0], E_ON);
      pushUniqueSet(sets, e, ed[b4 + p1], E_ON);
      pushUniqueSet(sets, e, ed[b4 + d], E_OFF);
      pushUniqueSet(sets, e, ed[b4 + opp], E_OFF);
    }
    if (sets.length) {
      out.push({
        sets,
        info: {
          sbIdx: k, cell: sw.cell, t: sw.t,
          otherIdx: ok2, otherCell: other.cell, otherT: other.t,
          edge: x, perpVert: d === 1,
        },
      });
    }
  }
  return out;
}

/**
 * Beginner (weight 4): A Switchback badge with one edge drawn ON continues straight through
 * (blocking both perpendicular exits), or with one axis blocked runs straight along the other.
 */
export function findSbStraight(P, st) {
  if (!P.hasSwitchback) return [];
  const { ed, switchback } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < switchback.length; k++) {
    const sw = switchback[k];
    const c4 = sw.cell * 4;
    const xU = ed[c4], xR = ed[c4 + 1], xD = ed[c4 + 2], xL = ed[c4 + 3];
    const onU = xU >= 0 && e[xU] === E_ON;
    const onR = xR >= 0 && e[xR] === E_ON;
    const onD = xD >= 0 && e[xD] === E_ON;
    const onL = xL >= 0 && e[xL] === E_ON;
    const vBlocked = isBlockedExit(P, st, sw.cell, 0) || isBlockedExit(P, st, sw.cell, 2);
    const hBlocked = isBlockedExit(P, st, sw.cell, 1) || isBlockedExit(P, st, sw.cell, 3);

    let isVert = null, mode = null;
    if ((onU || onD) && !onL && !onR) { isVert = true; mode = 'continue'; }
    else if ((onL || onR) && !onU && !onD) { isVert = false; mode = 'continue'; }
    else if (hBlocked && !vBlocked) { isVert = true; mode = 'blocked'; }
    else if (vBlocked && !hBlocked) { isVert = false; mode = 'blocked'; }
    if (isVert === null) continue;

    const sets = [];
    if (isVert) {
      pushUniqueSet(sets, e, xU, E_ON);
      pushUniqueSet(sets, e, xD, E_ON);
      pushUniqueSet(sets, e, xL, E_OFF);
      pushUniqueSet(sets, e, xR, E_OFF);
    } else {
      pushUniqueSet(sets, e, xL, E_ON);
      pushUniqueSet(sets, e, xR, E_ON);
      pushUniqueSet(sets, e, xU, E_OFF);
      pushUniqueSet(sets, e, xD, E_OFF);
    }
    if (sets.length) {
      out.push({ sets, info: { sbIdx: k, cell: sw.cell, t: sw.t, isVert, mode } });
    }
  }
  return out;
}

/**
 * Beginner (weight 5): An active straight run from a Switchback badge cannot extend directly
 * into an opposite Switchback badge ahead — cross out the edge entering that opposite badge.
 */
export function findSbOppositeBlocker(P, st) {
  if (!P.hasSwitchback) return [];
  const { ed, nb, switchback, switchbackAtCell } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < switchback.length; k++) {
    const sw = switchback[k];
    const run = inspectDrawnSwitchbackRun(P, e, sw);
    if (!run) continue;
    for (let ti = 0; ti < 2; ti++) {
      const end = ti === 0 ? run.end1 : run.end2;
      const dir = ti === 0 ? run.d1 : run.d2;
      const turn = ti === 0 ? run.turn1 : run.turn2;
      if (turn !== -1) continue;
      const x = ed[end * 4 + dir];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      const nxt = nb[end * 4 + dir];
      const ok2 = switchbackAtCell[nxt];
      if (ok2 < 0 || switchback[ok2].t === sw.t) continue;
      out.push({
        sets: [['e', x, E_OFF]],
        info: {
          sbIdx: k, cell: sw.cell, t: sw.t,
          otherIdx: ok2, otherCell: nxt, otherT: switchback[ok2].t,
          endCell: end, edge: x, dir,
        },
      });
    }
  }
  return out;
}

const sbRunsEdgeSeen = createStampSet();

/**
 * Beginner (weight 7): Two active straight runs through opposite Switchback badges (`U` and `Z`)
 * separated by a single unknown edge along the same line cannot join into one straight segment —
 * cross out the unknown edge between them.
 */
export function findSbOppositeRuns(P, st) {
  if (!P.hasSwitchback) return [];
  const { ed, nb, switchback, switchbackAtCell } = P;
  const e = st.e;
  const out = [];
  sbRunsEdgeSeen.next(P.numEdges);
  for (let k = 0; k < switchback.length; k++) {
    const sw = switchback[k];
    const run = inspectDrawnSwitchbackRun(P, e, sw);
    if (!run) continue;
    for (let ti = 0; ti < 2; ti++) {
      const end = ti === 0 ? run.end1 : run.end2;
      const dir = ti === 0 ? run.d1 : run.d2;
      const turn = ti === 0 ? run.turn1 : run.turn2;
      if (turn !== -1) continue;
      const x = ed[end * 4 + dir];
      if (x < 0 || e[x] !== E_UNKNOWN || sbRunsEdgeSeen.has(x)) continue;
      const nxt = nb[end * 4 + dir];
      // Direct opposite badge immediately across `x` is handled by `sbOppositeBlocker` (w=5)
      if (switchbackAtCell[nxt] >= 0) continue;
      const [p0, p1] = PERP_DIRS[dir];
      let cur = nxt;
      while (cur >= 0) {
        const ep0 = ed[cur * 4 + p0], ep1 = ed[cur * 4 + p1];
        if ((ep0 >= 0 && e[ep0] === E_ON) || (ep1 >= 0 && e[ep1] === E_ON)) break;
        const nx = ed[cur * 4 + dir];
        if (nx < 0 || e[nx] !== E_ON) break;
        cur = nb[cur * 4 + dir];
        const ok2 = switchbackAtCell[cur];
        if (ok2 >= 0) {
          if (switchback[ok2].t !== sw.t) {
            sbRunsEdgeSeen.add(x);
            out.push({
              sets: [['e', x, E_OFF]],
              info: {
                sbIdx: k, cell: sw.cell, t: sw.t,
                otherIdx: ok2, otherCell: cur, otherT: switchback[ok2].t,
                endCell: end, otherEnd: nxt, edge: x, dir,
              },
            });
          }
          break;
        }
      }
    }
  }
  return out;
}

// ------------------------------------------------------------ Medium rules

/**
 * Medium (weight 9): Once one end of a Switchback badge's drawn straight run turns 90°,
 * the far end is barred from turning the forbidden way (opposite for Hairpin, same for Chicane);
 * if the required turn at the far end is blocked, the run must keep extending straight;
 * if continuing straight is blocked, the far end must turn in the required direction.
 */
export function findSbFarEndTurn(P, st) {
  if (!P.hasSwitchback) return [];
  const { ed, switchback } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < switchback.length; k++) {
    const sw = switchback[k];
    const run = inspectDrawnSwitchbackRun(P, e, sw);
    if (!run) continue;
    let knownTurn = -1, knownEnd = -1, farEnd = -1, farDir = -1;
    if (run.turn1 >= 0 && run.turn2 === -1) {
      knownTurn = run.turn1; knownEnd = run.end1; farEnd = run.end2; farDir = run.d2;
    } else if (run.turn2 >= 0 && run.turn1 === -1) {
      knownTurn = run.turn2; knownEnd = run.end2; farEnd = run.end1; farDir = run.d1;
    } else {
      continue;
    }

    const req = sw.t === 'U' ? knownTurn : (knownTurn ^ 2);
    const bad = req ^ 2;
    const eBad = ed[farEnd * 4 + bad];
    const eReq = ed[farEnd * 4 + req];
    const eCont = ed[farEnd * 4 + farDir];
    const reqBlocked = isBlockedExit(P, st, farEnd, req);
    const contBlocked = isBlockedExit(P, st, farEnd, farDir);

    const sets = [];
    let mode = 'block';
    if (eBad >= 0 && e[eBad] === E_UNKNOWN) pushUniqueSet(sets, e, eBad, E_OFF);
    if (reqBlocked && !contBlocked && eCont >= 0 && e[eCont] === E_UNKNOWN) {
      pushUniqueSet(sets, e, eCont, E_ON);
      mode = 'extend';
    } else if (contBlocked && !reqBlocked && eReq >= 0 && e[eReq] === E_UNKNOWN) {
      pushUniqueSet(sets, e, eReq, E_ON);
      mode = 'turn';
    }
    if (sets.length) {
      out.push({
        sets,
        info: {
          sbIdx: k, cell: sw.cell, t: sw.t,
          knownEnd, knownTurn, farEnd, farDir, req, bad, mode,
        },
      });
    }
  }
  return out;
}

/** Analyze which turn sides `[canP0, canP1]` are reachable on each arm of axis `kind` for badge `sw`. */
function axisTurnMask(P, st, sw, isVert) {
  const [d1, d2] = isVert ? [0, 2] : [1, 3];
  const [p0, p1] = isVert ? [1, 3] : [0, 2];
  const { ed, switchback, switchbackAtCell } = P;
  const e = st.e;

  const armSides = (d) => {
    const re = sw.rayE[d], rv = sw.rayV[d];
    let mask = 0; // bit 1 = p0, bit 2 = p1
    for (let len = 1; len <= re.length; len++) {
      const edgeStep = re[len - 1];
      if (e[edgeStep] === E_OFF) break;
      const vStep = rv[len];
      if (st.cell && st.cell[vStep] === CELL_OFF) break;
      if (len >= 2) {
        const prev = rv[len - 1];
        const pk = switchbackAtCell[prev];
        if (pk >= 0 && switchback[pk].t !== sw.t) break;
        const ep0 = ed[prev * 4 + p0], ep1 = ed[prev * 4 + p1];
        if ((ep0 >= 0 && e[ep0] === E_ON) || (ep1 >= 0 && e[ep1] === E_ON)) break;
      }
      // Can `vStep` be a turning endpoint?
      if (switchbackAtCell[vStep] >= 0) continue;
      // If continuation edge past vStep is already ON, vStep cannot be the turning endpoint
      if (len < re.length && e[re[len]] === E_ON) continue;
      const c0 = !isBlockedExit(P, st, vStep, p0);
      const c1 = !isBlockedExit(P, st, vStep, p1);
      const ep0 = ed[vStep * 4 + p0], ep1 = ed[vStep * 4 + p1];
      const on0 = ep0 >= 0 && e[ep0] === E_ON;
      const on1 = ep1 >= 0 && e[ep1] === E_ON;
      if (on0 && on1) break;
      if (on0) mask |= 1;
      else if (on1) mask |= 2;
      else {
        if (c0) mask |= 1;
        if (c1) mask |= 2;
      }
    }
    return mask;
  };
  return { m1: armSides(d1), m2: armSides(d2), p0, p1 };
}

function hasWallCap(P, endCell, dir) {
  const EXT = Math.max(0, (P.rows - 1) * (P.cols - 1));
  const [f0, f1] = capFacesOf(P, endCell, dir);
  return f0 === EXT || f1 === EXT;
}

function capShadeOf(P, faceView, endCell, dir) {
  const EXT = Math.max(0, (P.rows - 1) * (P.cols - 1));
  const [f0, f1] = capFacesOf(P, endCell, dir);
  const v0 = f0 === EXT ? FACE_OUT : (faceView ? faceView[f0] : 0);
  const v1 = f1 === EXT ? FACE_OUT : (faceView ? faceView[f1] : 0);
  if (v0 && v1 && v0 !== v1) return { shade: 0, conflict: true, isWall: false, bothSame: false, f0, f1, v0, v1 };
  const isWall = f0 === EXT || f1 === EXT;
  const bothSame = Boolean(v0 && v0 === v1 && !isWall);
  return { shade: v0 || v1, conflict: false, isWall, bothSame, f0, f1, v0, v1 };
}

function isUnresolvedSb(P, e, cell) {
  const c4 = cell * 4;
  for (let d = 0; d < 4; d++) {
    const x = P.ed[c4 + d];
    if (x >= 0 && e[x] === E_ON) return false;
  }
  return true;
}

function hasFeasiblePlacementOnAxis(st, sw, isVert) {
  const pls = sw.placements;
  const start = isVert ? 0 : sw.vCount;
  const end = isVert ? sw.vCount : pls.length;
  for (let pi = start; pi < end; pi++) {
    if (switchbackPlacementFeasible(st, pls[pi])) return true;
  }
  return false;
}

function hasShadedPlacementOnAxis(st, sw, isVert, faceView) {
  const pls = sw.placements;
  const start = isVert ? 0 : sw.vCount;
  const end = isVert ? sw.vCount : pls.length;
  for (let pi = start; pi < end; pi++) {
    const pl = pls[pi];
    if (!switchbackPlacementFeasible(st, pl)) continue;
    let c1 = !pl.groupAHasExt;
    let c2 = !pl.groupBHasExt;
    if (faceView && (c1 || c2)) {
      const gA = pl.groupAFaces;
      for (let i = 0; i < gA.length && (c1 || c2); i++) {
        const fv = faceView[gA[i]];
        if (fv === FACE_OUT) c1 = false;
        else if (fv === FACE_IN) c2 = false;
      }
      const gB = pl.groupBFaces;
      for (let i = 0; i < gB.length && (c1 || c2); i++) {
        const fv = faceView[gB[i]];
        if (fv === FACE_IN) c1 = false;
        else if (fv === FACE_OUT) c2 = false;
      }
    }
    if (c1 || c2) return true;
  }
  return false;
}

/**
 * Geometric arm analyzer for an unresolved Switchback badge `sw` testing hypothetical axis `deadVert`.
 * Orders arms cleanly as `armA` (top for V / left for H) and `armB` (bottom for V / right for H),
 * collects contiguous unresolved same-type neighbors along the tested axis, all reachable turning stops,
 * and any opposite-type blocker stopping an arm.
 */
function scanDeadAxis(P, st, sw, deadVert, faceView = null) {
  const [dA, dB] = deadVert ? [0, 2] : [3, 1];
  const [p0, p1] = deadVert ? [1, 3] : [0, 2]; // V: right/left; H: up/down
  const { ed, switchback, switchbackAtCell, clue } = P;
  const e = st.e;

  const scanArm = (d) => {
    const re = sw.rayE[d], rv = sw.rayV[d];
    const unresNeighbors = [];
    const stops = [];
    let oppBlocker = -1;
    let contig = true;
    for (let len = 1; len <= re.length; len++) {
      if (e[re[len - 1]] === E_OFF) break;
      const v = rv[len];
      if (st.cell && st.cell[v] === CELL_OFF) break;
      const pk = switchbackAtCell[v];
      if (pk >= 0) {
        if (switchback[pk].t !== sw.t) {
          oppBlocker = v;
          break;
        }
        if (contig && isUnresolvedSb(P, e, v)) unresNeighbors.push(v);
        else contig = false;
        continue;
      }
      contig = false;
      if (clue && clue[v] === WHITE) continue;
      const ep0 = ed[v * 4 + p0], ep1 = ed[v * 4 + p1];
      const on0 = ep0 >= 0 && e[ep0] === E_ON;
      const on1 = ep1 >= 0 && e[ep1] === E_ON;
      const contOn = len < re.length && e[re[len]] === E_ON;
      const isWall = hasWallCap(P, v, d);

      if (contOn) {
        if (on0 || on1) break;
        continue;
      }
      let mask = 0;
      if (on0 && on1) break;
      else if (on0) mask = 1;
      else if (on1) mask = 2;
      else {
        if (!isBlockedExit(P, st, v, p0)) mask |= 1;
        if (!isBlockedExit(P, st, v, p1)) mask |= 2;
      }
      if (mask !== 0) {
        const cap = faceView ? capShadeOf(P, faceView, v, d) : null;
        stops.push({ cell: v, len, mask, isWall, forcedByDraw: on0 || on1, cap });
        // Same-shade cap pair blocks continuing straight past v
        if (cap && cap.bothSame) break;
      }
      if (on0 || on1) break;
      if (clue && clue[v] === BLACK) break;
    }
    let unionMask = 0;
    for (let i = 0; i < stops.length; i++) unionMask |= stops[i].mask;
    return { d, unresNeighbors, stops, oppBlocker, unionMask };
  };

  const aA = scanArm(dA);
  const aB = scanArm(dB);
  const group = [...aA.unresNeighbors.slice().reverse(), sw.cell, ...aB.unresNeighbors];
  const mA = aA.unionMask, mB = aB.unionMask;
  const deadEnd = mA === 0 || mB === 0;
  const badSameZ = sw.t === 'S' && mA === mB && (mA === 1 || mA === 2);
  const badOppU = sw.t === 'U' && ((mA === 1 && mB === 2) || (mA === 2 && mB === 1));
  const edgeKilled = deadEnd || badSameZ || badOppU;
  return { aA, aB, dA, dB, p0, p1, group, mA, mB, deadEnd, badSameZ, badOppU, edgeKilled };
}

function collectAxisSetsForGroup(P, e, group, liveVert) {
  const { ed } = P;
  const [d1, d2] = liveVert ? [0, 2] : [1, 3];
  const [p0, p1] = liveVert ? [1, 3] : [0, 2];
  const sets = [];
  for (let i = 0; i < group.length; i++) {
    const c4 = group[i] * 4;
    pushUniqueSet(sets, e, ed[c4 + d1], E_ON);
    pushUniqueSet(sets, e, ed[c4 + d2], E_ON);
    pushUniqueSet(sets, e, ed[c4 + p0], E_OFF);
    pushUniqueSet(sets, e, ed[c4 + p1], E_OFF);
  }
  return sets;
}

const sbAxisCellSeen = createStampSet();

/** Shared finder for axis-elimination rules (`singleStop`, `multiOrOpp`, `wallToWall`, `shadedAxis`). */
function findSbAxisElimByMode(P, st, mode, opts = null) {
  if (!P.hasSwitchback) return [];
  const isShaded = mode === 'shadedAxis';
  if (isShaded && ((opts && opts.fast) || !st.face || P.rows < 2 || P.cols < 2)) return [];
  const { switchback } = P;
  const e = st.e;
  const afv = isShaded ? getAutoFaceView(P, st, opts) : null;
  const faceView = (afv && !afv.conflict && afv.face) ? afv.face : null;
  if (isShaded && !faceView) return [];

  const out = [];
  sbAxisCellSeen.next(P.N);

  for (let k = 0; k < switchback.length; k++) {
    const sw = switchback[k];
    if (sbAxisCellSeen.has(sw.cell)) continue;
    if (!isUnresolvedSb(P, e, sw.cell)) continue;

    const vLocal = !isBlockedExit(P, st, sw.cell, 0) && !isBlockedExit(P, st, sw.cell, 2);
    const hLocal = !isBlockedExit(P, st, sw.cell, 1) && !isBlockedExit(P, st, sw.cell, 3);
    if (!vLocal || !hLocal) continue; // if 1 axis is locally blocked, sbStraight (w=4) handles it

    const edgeV = hasFeasiblePlacementOnAxis(st, sw, true);
    const edgeH = hasFeasiblePlacementOnAxis(st, sw, false);

    let liveVert = null;
    if (!isShaded) {
      if (edgeV === edgeH) continue;
      liveVert = edgeV;
    } else {
      // Shaded axis only fires when BOTH axes are still edge-feasible, and shading kills exactly one axis
      if (!edgeV || !edgeH) continue;
      const shV = hasShadedPlacementOnAxis(st, sw, true, faceView);
      const shH = hasShadedPlacementOnAxis(st, sw, false, faceView);
      if (shV === shH) continue;
      liveVert = shV;
    }

    const deadVert = !liveVert;
    const scan = scanDeadAxis(P, st, sw, deadVert, faceView);
    const { aA, aB, group, edgeKilled } = scan;

    if (mode === 'singleStop') {
      if (!edgeKilled) continue;
      if (aA.stops.length > 1 || aB.stops.length > 1 || aA.oppBlocker >= 0 || aB.oppBlocker >= 0) continue;
    } else if (mode === 'multiOrOpp') {
      if (!edgeKilled) continue;
      if (aA.stops.length <= 1 && aB.stops.length <= 1 && aA.oppBlocker < 0 && aB.oppBlocker < 0) continue;
    } else if (mode === 'wallToWall') {
      if (edgeKilled || sw.t !== 'S') continue;
    } else if (mode === 'shadedAxis') {
      // Clean end-cap shade clash: every stop on arm A shares one known cap shade cA,
      // every stop on arm B shares one known cap shade cB, and (U: cA != cB, Z: cA == cB).
      if (aA.stops.length === 0 || aB.stops.length === 0) continue;
      let cA = 0, okA = true;
      for (let i = 0; i < aA.stops.length; i++) {
        const sh = aA.stops[i].cap ? aA.stops[i].cap.shade : 0;
        if (!sh || (cA && cA !== sh)) { okA = false; break; }
        cA = sh;
      }
      if (!okA || !cA) continue;
      let cB = 0, okB = true;
      for (let i = 0; i < aB.stops.length; i++) {
        const sh = aB.stops[i].cap ? aB.stops[i].cap.shade : 0;
        if (!sh || (cB && cB !== sh)) { okB = false; break; }
        cB = sh;
      }
      if (!okB || !cB) continue;
      const clashes = sw.t === 'U' ? (cA !== cB) : (cA === cB);
      if (!clashes) continue;
    }

    const sets = collectAxisSetsForGroup(P, e, group, liveVert);
    if (!sets.length) continue;
    for (let i = 0; i < group.length; i++) sbAxisCellSeen.add(group[i]);

    const info = {
      sbIdx: k,
      cell: sw.cell,
      t: sw.t,
      liveVert,
      deadVert,
      group,
    };
    if (mode === 'shadedAxis') {
      info.cA = aA.stops[0].cap.shade;
      info.cB = aB.stops[0].cap.shade;
    }
    out.push({ sets, info });
  }
  return out;
}

/**
 * Medium (weight 14): Single-stop axis — on an unresolved Switchback badge (or contiguous
 * unresolved same-type line), running along one axis hits a single unique forced stop on each
 * side (wall, explicit ✕, or drawn turn — no opposite badge, no multi-stop "eventually") whose
 * bend directions contradict `U`/`Z`.
 */
export function findSbOneSidedAxis(P, st) {
  return findSbAxisElimByMode(P, st, 'singleStop');
}

/**
 * Medium (weight 15): End caps of a fixed maximal straight run through a Switchback badge.
 * Only fires when BOTH ends of the drawn straight run are fixed in place (already turned or
 * blocked from continuing straight) and at least one end cap's shade is known (off-board /
 * exterior counts as Outside, or known via Auto-Shade / `st.face`).
 *   - U: both end caps share the same shade.
 *   - Z: the two end caps have opposite shades.
 */
const sbEndCapsEdgeSeen = createStampSet();
const sbCapFaceSeen = createStampSet();

export function findSbEndCaps(P, st, opts = null) {
  if (!P.hasSwitchback || !st.face || P.rows < 2 || P.cols < 2) return [];
  const { ed, switchback, switchbackAtCell } = P;
  const fr = P.rows - 1, fc = P.cols - 1, F = fr * fc, EXT = F;
  const e = st.e;
  const afv = getAutoFaceView(P, st, opts);
  const faceView = (afv && !afv.conflict && afv.face) ? afv.face : null;
  const valOf = (cf) => (cf === EXT ? FACE_OUT : (faceView ? faceView[cf] : 0));

  const out = [];
  sbEndCapsEdgeSeen.next(P.numEdges);

  for (let k = 0; k < switchback.length; k++) {
    const sw = switchback[k];
    const run = inspectDrawnSwitchbackRun(P, e, sw);
    if (!run || run.turn1 === -2 || run.turn2 === -2) continue;
    if (switchbackAtCell[run.end1] >= 0 || switchbackAtCell[run.end2] >= 0) continue;

    const fixed1 = run.turn1 >= 0 || isBlockedExit(P, st, run.end1, run.d1);
    const fixed2 = run.turn2 >= 0 || isBlockedExit(P, st, run.end2, run.d2);
    if (!fixed1 || !fixed2) continue;

    // Dedupe shared runs by the drawn edge entering run.end1 (unique per maximal straight run)
    const runEdge = ed[run.end1 * 4 + (run.d1 ^ 2)];
    if (runEdge >= 0 && sbEndCapsEdgeSeen.has(runEdge)) continue;

    const [f1a, f1b] = capFacesOf(P, run.end1, run.d1);
    const [f2a, f2b] = capFacesOf(P, run.end2, run.d2);
    const v1a = valOf(f1a), v1b = valOf(f1b);
    if (v1a && v1b && v1a !== v1b) continue;
    const c1 = v1a || v1b;
    const v2a = valOf(f2a), v2b = valOf(f2b);
    if (v2a && v2b && v2a !== v2b) continue;
    const c2 = v2a || v2b;
    if (!c1 && !c2) continue;
    if (c1 && c2 && (sw.t === 'U' ? c1 !== c2 : c1 === c2)) continue;

    const want1 = c1 || (sw.t === 'U' ? c2 : flipShade(c2));
    const want2 = c2 || (sw.t === 'U' ? c1 : flipShade(c1));
    const sets = [];
    sbCapFaceSeen.next(F);
    const dstFaces = [];

    const addCapTargets = (fa, fb, want) => {
      const before = sets.length;
      if (fa !== EXT && valOf(fa) === 0) pushFaceTarget(P, sets, sbCapFaceSeen, faceView, fa, want);
      if (fb !== EXT && valOf(fb) === 0) pushFaceTarget(P, sets, sbCapFaceSeen, faceView, fb, want);
      for (let i = before; i < sets.length; i++) dstFaces.push(sets[i][1]);
      return sets.length > before;
    };

    let srcIdx = 0;
    if (c1 && addCapTargets(f2a, f2b, want2)) {
      srcIdx = 1;
      addCapTargets(f1a, f1b, want1);
    } else if (c2 && addCapTargets(f1a, f1b, want1)) {
      srcIdx = 2;
      addCapTargets(f2a, f2b, want2);
    }
    if (!sets.length) continue;

    if (runEdge >= 0) sbEndCapsEdgeSeen.add(runEdge);
    const srcIs1 = srcIdx === 1;
    const srcFa = srcIs1 ? f1a : f2a;
    const srcFb = srcIs1 ? f1b : f2b;
    const srcFaces = [];
    if (srcFa !== EXT && valOf(srcFa)) srcFaces.push(srcFa);
    if (srcFb !== EXT && srcFb !== srcFa && valOf(srcFb)) srcFaces.push(srcFb);
    out.push({
      sets,
      info: {
        sbIdx: k,
        cell: sw.cell,
        t: sw.t,
        isVert: run.d1 === 0,
        srcEnd: srcIs1 ? run.end1 : run.end2,
        srcDir: srcIs1 ? run.d1 : run.d2,
        srcIsWall: srcFa === EXT || srcFb === EXT,
        srcFaces,
        srcShade: srcIs1 ? c1 : c2,
        dstEnd: srcIs1 ? run.end2 : run.end1,
        dstDir: srcIs1 ? run.d2 : run.d1,
        dstFaces,
        dstShade: srcIs1 ? want2 : want1,
      },
    });
  }
  return out;
}

// ------------------------------------------------------------ Hard rules

const sbFarStopSeen = createStampSet();

/**
 * Shared scanner for `sbFarEndNext` (Medium w=11, 1-step blocked next vertex) and
 * `sbFarEndStop` (Hard w=16, multi-step full-arm scan).
 */
function findSbFarEndStopByDepth(P, st, singleStepOnly) {
  if (!P.hasSwitchback) return [];
  const { ed, switchback, switchbackAtCell, clue } = P;
  const e = st.e;
  const out = [];
  sbFarStopSeen.next(P.numEdges);

  for (let k = 0; k < switchback.length; k++) {
    const sw = switchback[k];
    const run = inspectDrawnSwitchbackRun(P, e, sw);
    if (!run) continue;
    let knownTurn = -1, knownEnd = -1, farEnd = -1, farDir = -1, farLen = 0;
    if (run.turn1 >= 0 && run.turn2 === -1) {
      knownTurn = run.turn1; knownEnd = run.end1; farEnd = run.end2; farDir = run.d2; farLen = run.len2;
    } else if (run.turn2 >= 0 && run.turn1 === -1) {
      knownTurn = run.turn2; knownEnd = run.end2; farEnd = run.end1; farDir = run.d1; farLen = run.len1;
    } else {
      continue;
    }

    const req = sw.t === 'U' ? knownTurn : (knownTurn ^ 2);
    const bad = req ^ 2;
    const eCont = ed[farEnd * 4 + farDir];
    if (eCont < 0 || e[eCont] !== E_UNKNOWN || sbFarStopSeen.has(eCont)) continue;
    if (switchbackAtCell[farEnd] >= 0 || (clue && clue[farEnd] === WHITE)) continue;
    if (isBlockedExit(P, st, farEnd, req)) continue;

    // Check whether ANY vertex strictly past `farEnd` along `farDir` can still serve as a valid `req`-turning stop
    const re = sw.rayE[farDir], rv = sw.rayV[farDir];
    let canTurnLater = false;
    let openChecked = 0;
    let nextCell = -1;
    let nextReason = '';
    for (let len = farLen + 1; len <= re.length; len++) {
      if (e[re[len - 1]] === E_OFF) break;
      const v = rv[len];
      if (st.cell && st.cell[v] === CELL_OFF) break;
      const pk = switchbackAtCell[v];
      if (pk >= 0) {
        if (switchback[pk].t !== sw.t) break;
        openChecked++;
        if (nextCell < 0) nextCell = v;
        continue;
      }
      openChecked++;
      if (nextCell < 0) nextCell = v;
      if (clue && clue[v] === WHITE) continue;
      const eR = ed[v * 4 + req], eB = ed[v * 4 + bad];
      const onR = eR >= 0 && e[eR] === E_ON;
      const onB = eB >= 0 && e[eB] === E_ON;
      const contOn = len < re.length && e[re[len]] === E_ON;
      if (contOn) {
        if (onR || onB) break;
        continue;
      }
      if (!onB && !isBlockedExit(P, st, v, req)) {
        canTurnLater = true;
        break;
      }
      if (len === farLen + 1) {
        nextReason = onB ? 'drawnBad' : 'blocked';
      }
      if (onR || onB) break;
      if (clue && clue[v] === BLACK) break;
    }
    if (canTurnLater || openChecked === 0) continue;

    const isSingleStep = openChecked === 1 && nextCell >= 0 && switchbackAtCell[nextCell] < 0;
    if (singleStepOnly !== isSingleStep) continue;

    const sets = [];
    pushUniqueSet(sets, e, eCont, E_OFF);
    pushUniqueSet(sets, e, ed[farEnd * 4 + req], E_ON);
    pushUniqueSet(sets, e, ed[farEnd * 4 + bad], E_OFF);
    if (sets.length) {
      sbFarStopSeen.add(eCont);
      out.push({
        sets,
        info: {
          sbIdx: k, cell: sw.cell, t: sw.t,
          knownEnd, knownTurn, farEnd, farDir, req, bad,
          nextCell, nextReason,
        },
      });
    }
  }
  return out;
}

/**
 * Medium (weight 14): Blocked next step — once one end of an active Switchback run turns 90°,
 * if extending 1 step past the far tip immediately hits a vertex that already turns the wrong way
 * (or is a dead end unable to continue or turn the required way), the run must turn at the tip.
 */
export function findSbFarEndNext(P, st) {
  return findSbFarEndStopByDepth(P, st, true);
}

/**
 * Hard (weight 16): Only valid far-end turn — once one end of an active Switchback run turns 90°,
 * scanning multiple steps past the far tip reveals no later vertex where the run can turn the
 * required way, leaving the far tip as the only valid turning spot.
 */
export function findSbFarEndStop(P, st) {
  return findSbFarEndStopByDepth(P, st, false);
}

/**
 * Hard (weight 17): On an orientation-known straight run where neither end has turned yet,
 * if every feasible placement forces the same turn side on both ends (e.g. every reachable stop
 * on one arm can only bend right), cross out the forbidden turn at either tip and extend past
 * any tip whose required turn is blocked.
 */
export function findSbForcedEndSide(P, st) {
  if (!P.hasSwitchback) return [];
  const { ed, switchback } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < switchback.length; k++) {
    const sw = switchback[k];
    const run = inspectDrawnSwitchbackRun(P, e, sw);
    if (!run || run.turn1 !== -1 || run.turn2 !== -1) continue;

    let t1Seen = -1, t2Seen = -1, multi = false, count = 0;
    let maxLen1 = 0, maxLen2 = 0;
    const pls = sw.placements;
    const isVert = run.d1 === 0;
    const piStart = isVert ? 0 : sw.vCount;
    const piEnd = isVert ? sw.vCount : pls.length;
    for (let pi = piStart; pi < piEnd; pi++) {
      const pl = pls[pi];
      if (pl.len1 < run.len1 || pl.len2 < run.len2) continue;
      if (!switchbackPlacementFeasible(st, pl)) continue;
      count++;
      if (pl.len1 > maxLen1) maxLen1 = pl.len1;
      if (pl.len2 > maxLen2) maxLen2 = pl.len2;
      if (t1Seen < 0) { t1Seen = pl.t1; t2Seen = pl.t2; }
      else if (pl.t1 !== t1Seen || pl.t2 !== t2Seen) { multi = true; break; }
    }
    if (count === 0 || multi) continue;

    const sets = [];
    const tips = [
      { end: run.end1, dir: run.d1, len: run.len1, maxLen: maxLen1, req: t1Seen },
      { end: run.end2, dir: run.d2, len: run.len2, maxLen: maxLen2, req: t2Seen },
    ];
    const affected = [];
    const stoppedTips = [];
    for (let ti = 0; ti < 2; ti++) {
      const { end, dir, len, maxLen, req } = tips[ti];
      const bad = req ^ 2;
      const eBad = ed[end * 4 + bad];
      const eReq = ed[end * 4 + req];
      const eCont = ed[end * 4 + dir];
      const before = sets.length;
      if (eBad >= 0 && e[eBad] === E_UNKNOWN) pushUniqueSet(sets, e, eBad, E_OFF);
      const reqBlocked = isBlockedExit(P, st, end, req);
      const contBlocked = isBlockedExit(P, st, end, dir);
      if (maxLen === len && !contBlocked && eCont >= 0 && e[eCont] === E_UNKNOWN) {
        // No feasible placement extends strictly past `end`, so the run must stop and turn `req` here
        pushUniqueSet(sets, e, eCont, E_OFF);
        if (!reqBlocked && eReq >= 0 && e[eReq] === E_UNKNOWN) pushUniqueSet(sets, e, eReq, E_ON);
        stoppedTips.push({ end, req });
      } else if (reqBlocked && !contBlocked && eCont >= 0 && e[eCont] === E_UNKNOWN) {
        pushUniqueSet(sets, e, eCont, E_ON);
      } else if (contBlocked && !reqBlocked && eReq >= 0 && e[eReq] === E_UNKNOWN) {
        pushUniqueSet(sets, e, eReq, E_ON);
      }
      if (sets.length > before) affected.push({ end, dir, req });
    }
    if (sets.length) {
      out.push({
        sets,
        info: {
          sbIdx: k, cell: sw.cell, t: sw.t,
          isVert: run.d1 === 0,
          t1: t1Seen, t2: t2Seen,
          end1: run.end1, end2: run.end2,
          affected,
          stoppedTips,
        },
      });
    }
  }
  return out;
}

/**
 * Hard (weight 18): Multi-stop / opposite-blocker axis — on an unresolved Switchback badge
 * (or contiguous unresolved same-type line), running along one axis fails because an arm stops
 * before an opposite badge or has multiple open stops that must eventually bend the forbidden way.
 */
export function findSbForcedAxis(P, st) {
  return findSbAxisElimByMode(P, st, 'multiOrOpp');
}

const sbW2WBridgeSeen = createStampSet();

/**
 * Hard (weight 19): Wall-to-wall Z — a Z segment can never connect opposite board edges (both end
 * caps would be Outside, matching shades = U). Catches both:
 *   - Mode A: an unresolved Z whose hypothetical axis forces an edge-to-edge segment.
 *   - Mode B: an active Z run already touching one board edge where drawing a 1-edge bridge would
 *     immediately force it straight through drawn segments / badges to the opposite board edge.
 */
export function findSbWallToWall(P, st) {
  if (!P.hasSwitchback) return [];
  const out = findSbAxisElimByMode(P, st, 'wallToWall');
  const { ed, nb, switchback, switchbackAtCell } = P;
  const e = st.e;
  sbW2WBridgeSeen.next(P.numEdges);

  for (let k = 0; k < switchback.length; k++) {
    const sw = switchback[k];
    if (sw.t !== 'S') continue;
    const run = inspectDrawnSwitchbackRun(P, e, sw);
    if (!run || run.turn1 === -2 || run.turn2 === -2) continue;

    const ends = [
      { wallEnd: run.end1, wallDir: run.d1, farEnd: run.end2, farDir: run.d2, farTurn: run.turn2 },
      { wallEnd: run.end2, wallDir: run.d2, farEnd: run.end1, farDir: run.d1, farTurn: run.turn1 },
    ];
    for (let ei = 0; ei < 2; ei++) {
      const { wallEnd, wallDir, farEnd, farDir, farTurn } = ends[ei];
      if (farTurn !== -1 || !hasWallCap(P, wallEnd, wallDir)) continue;
      const x = ed[farEnd * 4 + farDir];
      if (x < 0 || e[x] !== E_UNKNOWN || sbW2WBridgeSeen.has(x)) continue;

      const [p0, p1] = PERP_DIRS[farDir];
      let cur = nb[farEnd * 4 + farDir];
      let oppWall = -1;
      while (cur >= 0) {
        if (hasWallCap(P, cur, farDir)) {
          // Reaching the opposite wall (even if cur turns there!) forces an edge-to-edge Z
          if (switchbackAtCell[cur] < 0) oppWall = cur;
          break;
        }
        const ep0 = ed[cur * 4 + p0], ep1 = ed[cur * 4 + p1];
        const hasPerp = (ep0 >= 0 && e[ep0] === E_ON) || (ep1 >= 0 && e[ep1] === E_ON);
        if (hasPerp) break;
        const nx = ed[cur * 4 + farDir];
        if (nx < 0) break;
        if (e[nx] === E_ON || switchbackAtCell[cur] >= 0) {
          if (e[nx] === E_OFF) break;
          cur = nb[cur * 4 + farDir];
        } else {
          break;
        }
      }
      if (oppWall < 0) continue;
      // Collect all Z badges along the full wall-to-wall span so highlights match the entire line
      const lineBadges = [];
      let scanV = wallEnd;
      while (scanV >= 0) {
        const pk = switchbackAtCell[scanV];
        if (pk >= 0 && switchback[pk].t === 'S') lineBadges.push(scanV);
        if (scanV === oppWall) break;
        scanV = nb[scanV * 4 + farDir];
      }
      sbW2WBridgeSeen.add(x);
      out.push({
        sets: [['e', x, E_OFF]],
        info: {
          sbIdx: k, cell: sw.cell, t: 'S',
          bridge: true, wallEnd, oppWall, farEnd, edge: x, lineBadges,
        },
      });
    }
  }
  return out;
}

/**
 * Hard (weight 20): U hairpin collision — when an active U run has one unturned tip blocked
 * straight ahead, connecting its other unturned tip perpendicularly to an open path endpoint
 * forces the U to turn the same way at its blocked tip too. If that parallel path's other
 * endpoint lies right across from the blocked tip (closing an illegal mini-loop, or forcing a Z
 * on a 2-clue board into a U), the joining edge is forbidden.
 */
const sbUHairpinSeen = createStampSet();
const sbUHairpinCycleVerts = createStampSet();

export function findSbUHairpin(P, st) {
  if (!P.hasSwitchback) return [];
  const { ed, nb, switchback, switchbackAtCell, clue } = P;
  const e = st.e;
  const out = [];
  sbUHairpinSeen.next(P.numEdges);

  let totalOnEdges = -1;
  const countTotalOn = () => {
    if (totalOnEdges < 0) {
      totalOnEdges = 0;
      for (let x = 0; x < P.numEdges; x++) if (e[x] === E_ON) totalOnEdges++;
    }
    return totalOnEdges;
  };

  for (let k = 0; k < switchback.length; k++) {
    const swU = switchback[k];
    if (swU.t !== 'U') continue;
    const rU = inspectDrawnSwitchbackRun(P, e, swU);
    if (!rU || rU.turn1 !== -1 || rU.turn2 !== -1) continue;

    const perp = PERP_DIRS[rU.d1];
    const rEdges = rU.len1 + rU.len2;

    for (let pi = 0; pi < 2; pi++) {
      const linkEnd = pi === 0 ? rU.end1 : rU.end2;
      const farEnd = pi === 0 ? rU.end2 : rU.end1;
      const farDir = pi === 0 ? rU.d2 : rU.d1;
      if (switchbackAtCell[linkEnd] >= 0 || switchbackAtCell[farEnd] >= 0) continue;
      if (!isBlockedExit(P, st, farEnd, farDir)) continue;

      for (let si = 0; si < 2; si++) {
        const sideDir = perp[si];
        const eLink = ed[linkEnd * 4 + sideDir];
        if (eLink < 0 || e[eLink] !== E_UNKNOWN || sbUHairpinSeen.has(eLink)) continue;
        const eOpp = ed[farEnd * 4 + sideDir];
        if (eOpp < 0 || e[eOpp] !== E_UNKNOWN) continue;

        const adjLink = nb[linkEnd * 4 + sideDir];
        const adjOpp = nb[farEnd * 4 + sideDir];
        if (adjLink < 0 || adjOpp < 0 || switchbackAtCell[adjLink] >= 0) continue;

        let degL = 0, degO = 0;
        for (let d = 0; d < 4; d++) {
          const xL = ed[adjLink * 4 + d], xO = ed[adjOpp * 4 + d];
          if (xL >= 0 && e[xL] === E_ON) degL++;
          if (xO >= 0 && e[xO] === E_ON) degO++;
        }
        if (degL !== 1) continue;

        if (degO >= 2) {
          sbUHairpinSeen.add(eLink);
          out.push({
            sets: [['e', eLink, E_OFF]],
            info: {
              sbIdx: k, cell: swU.cell, t: 'U',
              edge: eLink, sideDir, linkEndU: linkEnd, farEndU: farEnd,
              adjLink, adjOpp, reason: 'deg3', zCell: -1,
            },
          });
          continue;
        }
        if (degO !== 1) continue;

        // Trace the open path starting at adjLink; see if its far open end is adjOpp
        let cur = adjLink, prev = -1, qEdges = 0, straightZ = -1, allStraightAlongRun = true;
        sbUHairpinCycleVerts.next(P.N);
        // Mark vertices of rU
        let uCur = linkEnd;
        while (uCur >= 0) {
          sbUHairpinCycleVerts.add(uCur);
          if (uCur === farEnd) break;
          uCur = nb[uCur * 4 + farDir];
        }
        let stepGuard = 0;
        while (cur >= 0 && stepGuard++ <= P.N) {
          sbUHairpinCycleVerts.add(cur);
          if (cur === adjOpp) break;
          let nxt = -1, nxtDir = -1;
          for (let d = 0; d < 4; d++) {
            const x = ed[cur * 4 + d];
            if (x >= 0 && e[x] === E_ON) {
              const w = nb[cur * 4 + d];
              if (w !== prev) { nxt = w; nxtDir = d; break; }
            }
          }
          if (nxtDir !== farDir) allStraightAlongRun = false;
          if (allStraightAlongRun) {
            const pk = switchbackAtCell[cur];
            if (pk >= 0 && switchback[pk].t === 'S' && straightZ < 0) straightZ = cur;
          }
          if (nxt < 0) { cur = -1; break; }
          qEdges++;
          prev = cur;
          cur = nxt;
        }
        if (cur !== adjOpp) continue;

        // Verify closing this cycle is unconditionally illegal (other edges/clues outside, or Z forced to U)
        let illegalMiniLoop = countTotalOn() > rEdges + qEdges;
        if (!illegalMiniLoop) {
          for (let bi = 0; bi < switchback.length; bi++) {
            if (!sbUHairpinCycleVerts.has(switchback[bi].cell)) { illegalMiniLoop = true; break; }
          }
        }
        if (!illegalMiniLoop && clue) {
          for (let v = 0; v < P.N; v++) {
            if (clue[v] && !sbUHairpinCycleVerts.has(v)) { illegalMiniLoop = true; break; }
          }
        }
        const zBroken = allStraightAlongRun && straightZ >= 0;
        if (!illegalMiniLoop && !zBroken) continue;

        sbUHairpinSeen.add(eLink);
        out.push({
          sets: [['e', eLink, E_OFF]],
          info: {
            sbIdx: k, cell: swU.cell, t: 'U',
            edge: eLink, sideDir, linkEndU: linkEnd, farEndU: farEnd,
            adjLink, adjOpp,
            reason: illegalMiniLoop ? 'miniLoop' : 'zBroken',
            zCell: straightZ,
          },
        });
      }
    }
  }
  return out;
}

/**
 * Hard (weight 22): Shaded end-cap axis — on an unresolved Switchback badge (or contiguous
 * unresolved same-type line), running along one axis puts conflicting known end-cap shades
 * (wall = Outside or shaded cap square) on its two ends. Emits ONLY the 4 axis edges.
 */
export function findSbShadedAxis(P, st, opts = null) {
  return findSbAxisElimByMode(P, st, 'shadedAxis', opts);
}

const sbCapStopSeen = createStampSet();

/**
 * Hard (weight 24): End-cap shade forces extend or stop — on an active straight Switchback run
 * whose one end is fixed (turned, blocked by wall/✕, or capped by two identically shaded squares)
 * with a known end-cap shade `cSrc`, the far end requires cap shade `wantCap` (same for U,
 * opposite for Z):
 *   - Extend: if the far tip's own cap already has the forbidden shade, the run cannot stop there
 *     and must continue straight (`E_ON`).
 *   - Stop: if extending past the far tip leaves no reachable stop with a compatible cap shade,
 *     the run must stop at the far tip (`E_OFF`).
 */
export function findSbCapStop(P, st, opts = null) {
  if (!P.hasSwitchback || (opts && opts.fast) || !st.face || P.rows < 2 || P.cols < 2) return [];
  const { ed, switchback, switchbackAtCell, clue } = P;
  const e = st.e;
  const afv = getAutoFaceView(P, st, opts);
  const faceView = (afv && !afv.conflict && afv.face) ? afv.face : null;
  if (!faceView) return [];

  const EXT = (P.rows - 1) * (P.cols - 1);
  const out = [];
  sbCapStopSeen.next(P.numEdges);

  for (let k = 0; k < switchback.length; k++) {
    const sw = switchback[k];
    const run = inspectDrawnSwitchbackRun(P, e, sw);
    if (!run || run.turn1 === -2 || run.turn2 === -2) continue;

    for (let pi = 0; pi < 2; pi++) {
      const srcEnd = pi === 0 ? run.end1 : run.end2;
      const srcDir = pi === 0 ? run.d1 : run.d2;
      const srcTurn = pi === 0 ? run.turn1 : run.turn2;
      const farEnd = pi === 0 ? run.end2 : run.end1;
      const farDir = pi === 0 ? run.d2 : run.d1;
      const farTurn = pi === 0 ? run.turn2 : run.turn1;
      const farLen = pi === 0 ? run.len2 : run.len1;
      if (farTurn !== -1) continue;
      const eCont = ed[farEnd * 4 + farDir];
      if (eCont < 0 || e[eCont] !== E_UNKNOWN || sbCapStopSeen.has(eCont)) continue;
      if (switchbackAtCell[srcEnd] >= 0) continue;

      const srcCap = capShadeOf(P, faceView, srcEnd, srcDir);
      if (srcCap.conflict || !srcCap.shade) continue;
      const srcFixed = srcTurn >= 0 || isBlockedExit(P, st, srcEnd, srcDir) || srcCap.bothSame;
      if (!srcFixed) continue;

      const wantCap = sw.t === 'U' ? srcCap.shade : flipShade(srcCap.shade);
      const badCap = flipShade(wantCap);

      // Mode A (Extend): far tip's own cap is already shaded `badCap` -> cannot stop at `farEnd`, must extend!
      if (switchbackAtCell[farEnd] < 0) {
        const farCap = capShadeOf(P, faceView, farEnd, farDir);
        if (!farCap.conflict && farCap.shade === badCap) {
          const srcFaces = [];
          if (srcCap.f0 !== EXT && srcCap.v0) srcFaces.push(srcCap.f0);
          if (srcCap.f1 !== EXT && srcCap.f1 !== srcCap.f0 && srcCap.v1) srcFaces.push(srcCap.f1);
          const farFaces = [];
          if (farCap.f0 !== EXT && farCap.v0) farFaces.push(farCap.f0);
          if (farCap.f1 !== EXT && farCap.f1 !== farCap.f0 && farCap.v1) farFaces.push(farCap.f1);
          sbCapStopSeen.add(eCont);
          out.push({
            sets: [['e', eCont, E_ON]],
            info: {
              sbIdx: k, cell: sw.cell, t: sw.t, mode: 'extend',
              srcEnd, srcDir, srcShade: srcCap.shade, srcIsWall: srcCap.isWall, srcBothSame: srcCap.bothSame, srcFaces,
              farEnd, farDir, wantCap, badCap, farFaces,
            },
          });
          continue;
        }
      }

      // Mode B (Stop): extending strictly past `farEnd` leaves NO reachable stop whose cap can be `wantCap`
      if (switchbackAtCell[farEnd] >= 0 || (clue && clue[farEnd] === WHITE)) continue;
      const re = sw.rayE[farDir], rv = sw.rayV[farDir];
      const [p0, p1] = PERP_DIRS[farDir];
      let canFitLater = false;
      let badCount = 0;
      for (let len = farLen + 1; len <= re.length; len++) {
        if (e[re[len - 1]] === E_OFF) break;
        const v = rv[len];
        if (st.cell && st.cell[v] === CELL_OFF) break;
        const pk = switchbackAtCell[v];
        if (pk >= 0) {
          if (switchback[pk].t !== sw.t) break;
          continue;
        }
        if (clue && clue[v] === WHITE) continue;
        const ep0 = ed[v * 4 + p0], ep1 = ed[v * 4 + p1];
        const on0 = ep0 >= 0 && e[ep0] === E_ON;
        const on1 = ep1 >= 0 && e[ep1] === E_ON;
        const contOn = len < re.length && e[re[len]] === E_ON;
        if (contOn) {
          if (on0 || on1) break;
          continue;
        }
        const canTurn = (on0 && !on1) || (on1 && !on0)
          || (!on0 && !on1 && (!isBlockedExit(P, st, v, p0) || !isBlockedExit(P, st, v, p1)));
        const vCap = capShadeOf(P, faceView, v, farDir);
        if (canTurn) {
          if (!vCap.conflict && vCap.shade !== badCap) {
            canFitLater = true;
            break;
          }
          if (vCap.shade === badCap) badCount++;
        }
        if (vCap.bothSame || on0 || on1) break;
        if (clue && clue[v] === BLACK) break;
      }

      // Only claim sbCapStop Mode B when shading actually ruled out >= 1 stop past `farEnd`;
      // defer diagnostic array allocation until a hit is actually emitted.
      if (!canFitLater && badCount > 0) {
        const srcFaces = [];
        if (srcCap.f0 !== EXT && srcCap.v0) srcFaces.push(srcCap.f0);
        if (srcCap.f1 !== EXT && srcCap.f1 !== srcCap.f0 && srcCap.v1) srcFaces.push(srcCap.f1);
        const badLaterStops = [];
        const badLaterWalls = [];
        const badLaterFaces = [];
        for (let len = farLen + 1; len <= re.length; len++) {
          if (e[re[len - 1]] === E_OFF) break;
          const v = rv[len];
          if (st.cell && st.cell[v] === CELL_OFF) break;
          const pk = switchbackAtCell[v];
          if (pk >= 0) {
            if (switchback[pk].t !== sw.t) break;
            continue;
          }
          if (clue && clue[v] === WHITE) continue;
          const ep0 = ed[v * 4 + p0], ep1 = ed[v * 4 + p1];
          const on0 = ep0 >= 0 && e[ep0] === E_ON;
          const on1 = ep1 >= 0 && e[ep1] === E_ON;
          const contOn = len < re.length && e[re[len]] === E_ON;
          if (contOn) {
            if (on0 || on1) break;
            continue;
          }
          const canTurn = (on0 && !on1) || (on1 && !on0)
            || (!on0 && !on1 && (!isBlockedExit(P, st, v, p0) || !isBlockedExit(P, st, v, p1)));
          const vCap = capShadeOf(P, faceView, v, farDir);
          if (canTurn && vCap.shade === badCap) {
            badLaterStops.push(v);
            if (vCap.isWall) badLaterWalls.push(v);
            if (vCap.f0 !== EXT && vCap.v0 && !badLaterFaces.includes(vCap.f0)) badLaterFaces.push(vCap.f0);
            if (vCap.f1 !== EXT && vCap.v1 && !badLaterFaces.includes(vCap.f1)) badLaterFaces.push(vCap.f1);
          }
          if (vCap.bothSame || on0 || on1) break;
          if (clue && clue[v] === BLACK) break;
        }
        sbCapStopSeen.add(eCont);
        const sets = [['e', eCont, E_OFF]];
        const capShaded = [];
        const [fc0, fc1] = capFacesOf(P, farEnd, farDir);
        sbCapFaceSeen.next(EXT);
        if (fc0 !== EXT && faceView[fc0] === 0) {
          pushFaceTarget(P, sets, sbCapFaceSeen, faceView, fc0, wantCap);
          capShaded.push(fc0);
        }
        if (fc1 !== EXT && fc1 !== fc0 && faceView[fc1] === 0) {
          pushFaceTarget(P, sets, sbCapFaceSeen, faceView, fc1, wantCap);
          capShaded.push(fc1);
        }
        out.push({
          sets,
          info: {
            sbIdx: k, cell: sw.cell, t: sw.t, mode: 'stop',
            srcEnd, srcDir, srcShade: srcCap.shade, srcIsWall: srcCap.isWall, srcBothSame: srcCap.bothSame, srcFaces,
            farEnd, farDir, wantCap, badCap, badLaterStops, badLaterWalls, farFaces: badLaterFaces, capShaded,
          },
        });
      }
    }
  }
  return out;
}

// ------------------------------------------------------------ Lookahead helpers (`js/imagine.js`)

const EASY_SB_RULES = [
  ['sbBorderHairpin', findSbBorderHairpin],
  ['sbAdjOpposite', findSbAdjOpposite],
  ['sbStraight', findSbStraight],
  ['sbOppositeBlocker', findSbOppositeBlocker],
  ['sbOppositeRuns', findSbOppositeRuns],
];

const MED_SB_RULES = [
  ['sbFarEndTurn', findSbFarEndTurn],
  ['sbFarEndNext', findSbFarEndNext],
  ['sbOneSidedAxis', findSbOneSidedAxis],
  ['sbFarEndStop', findSbFarEndStop],
  ['sbForcedEndSide', findSbForcedEndSide],
  ['sbForcedAxis', findSbForcedAxis],
  ['sbWallToWall', findSbWallToWall],
  ['sbUHairpin', findSbUHairpin],
];

export function findEasySwitchbackStep(P, st, tryEmit) {
  for (let r = 0; r < EASY_SB_RULES.length; r++) {
    const [rule, fn] = EASY_SB_RULES[r];
    const hits = fn(P, st);
    for (let i = 0; i < hits.length; i++) {
      const step = tryEmit(rule, hits[i].sets, hits[i].info);
      if (step) return step;
    }
  }
  return null;
}

export function findMediumSwitchbackStep(P, st, tryEmit) {
  for (let r = 0; r < MED_SB_RULES.length; r++) {
    const [rule, fn] = MED_SB_RULES[r];
    const hits = fn(P, st);
    for (let i = 0; i < hits.length; i++) {
      const step = tryEmit(rule, hits[i].sets, hits[i].info);
      if (step) return step;
    }
  }
  return null;
}

// ------------------------------------------------------------ Rule table

export const SWITCHBACK_RULES = [
  { id: 'sbBorderHairpin', tier: 'Beginner', weight: 3, switchbackOnly: true, label: 'a U badge on the board edge must run straight along the border', find: findSbBorderHairpin },
  { id: 'sbAdjOpposite', tier: 'Beginner', weight: 4, switchbackOnly: true, label: 'adjacent U and Z badges cannot share a straight segment, forcing both perpendicular', find: findSbAdjOpposite },
  { id: 'sbStraight', tier: 'Beginner', weight: 4, switchbackOnly: true, label: 'a Switchback badge with one edge drawn or one axis blocked must go straight along the open axis', find: findSbStraight },
  { id: 'sbOppositeBlocker', tier: 'Beginner', weight: 5, switchbackOnly: true, label: 'an active Switchback run cannot extend straight into an opposite badge directly ahead', find: findSbOppositeBlocker },
  { id: 'sbOppositeRuns', tier: 'Beginner', weight: 7, switchbackOnly: true, label: 'two active straight runs through opposite U and Z badges cannot join across a one-edge gap', find: findSbOppositeRuns },
  { id: 'sbFarEndTurn', tier: 'Medium', weight: 9, switchbackOnly: true, label: 'once one end of a Switchback run turns 90°, the far end cannot turn the forbidden way and extends past blocked turns', find: findSbFarEndTurn },
  { id: 'sbFarEndNext', tier: 'Medium', weight: 14, switchbackOnly: true, label: 'once one end of a Switchback run turns 90°, the far end cannot extend into an adjacent vertex that already turns the wrong way or is a dead end', find: findSbFarEndNext },
  { id: 'sbOneSidedAxis', tier: 'Medium', weight: 14, switchbackOnly: true, label: 'an unresolved Switchback badge whose one axis hits a single forced stop on each side with conflicting turns must run along the other axis', find: findSbOneSidedAxis },
  { id: 'sbEndCaps', tier: 'Medium', weight: 15, switchbackOnly: true, label: 'a fixed Switchback run has matching end-cap shades for U and opposite end-cap shades for Z (board edges count as Outside)', find: findSbEndCaps },
  { id: 'sbFarEndStop', tier: 'Hard', weight: 16, switchbackOnly: true, label: 'once one end of a Switchback run turns, if scanning multiple steps past the far tip leaves no valid turn in the required direction, the tip is the only valid turning spot', find: findSbFarEndStop },
  { id: 'sbForcedEndSide', tier: 'Hard', weight: 17, switchbackOnly: true, label: 'when every reachable stop on one arm of a Switchback run bends the same way, the opposite arm’s bend direction is locked', find: findSbForcedEndSide },
  { id: 'sbForcedAxis', tier: 'Hard', weight: 18, switchbackOnly: true, label: 'an unresolved Switchback badge whose one axis is killed by an opposite-badge blocker or multi-stop bend forcing must run along the other axis', find: findSbForcedAxis },
  { id: 'sbWallToWall', tier: 'Hard', weight: 19, switchbackOnly: true, label: 'a Z segment cannot stretch edge-to-edge between opposite walls (both end caps Outside), ruling out an axis or a wall-joining bridge', find: findSbWallToWall },
  { id: 'sbUHairpin', tier: 'Hard', weight: 20, switchbackOnly: true, label: 'a U run blocked at one end cannot hairpin into an adjacent open path whose far end lies across from the blocked tip, closing a mini-loop or colliding', find: findSbUHairpin },
  { id: 'sbShadedAxis', tier: 'Hard', weight: 22, switchbackOnly: true, label: 'an unresolved Switchback badge whose one axis forces conflicting shaded end caps must run along the other axis', find: findSbShadedAxis },
  { id: 'sbCapStop', tier: 'Hard', weight: 24, switchbackOnly: true, label: 'when one end cap of a Switchback run has a known shade, the far end must extend past forbidden-shade caps and stop before arms with no compatible cap', find: findSbCapStop },
];

// ------------------------------------------------------------ Chain step descriptions & Hint explainers

function describeSwitchbackChainStep(P, step, { cellName, edgeName }) {
  const { rule, info } = step;
  if (!info || info.cell === undefined) return null;
  const loc = cellName(P, info.cell);
  const lbl = sbLabel(info.t);
  switch (rule) {
    case 'sbBorderHairpin':
      return `the border ${lbl} at ${loc} runs ${axisWord(info.isVert)}`;
    case 'sbAdjOpposite':
      return `adjacent ${lbl} ${loc} and ${sbLabel(info.otherT)} ${cellName(P, info.otherCell)} both run ${axisWord(info.perpVert)}`;
    case 'sbStraight':
      return `the ${lbl} at ${loc} continues straight ${axisWord(info.isVert)}`;
    case 'sbOppositeBlocker':
      return `the ${lbl} run from ${loc} stops before ${sbLabel(info.otherT)} ${cellName(P, info.otherCell)}`;
    case 'sbOppositeRuns':
      return `the ${lbl} run through ${loc} and the ${sbLabel(info.otherT)} run through ${cellName(P, info.otherCell)} cannot join`;
    case 'sbFarEndTurn':
      return `the ${lbl} at ${loc} forces its far end at ${cellName(P, info.farEnd)} to ${info.mode === 'extend' ? `continue ${DIR_WORD[info.farDir]}` : `turn ${DIR_WORD[info.req]}`}`;
    case 'sbFarEndNext':
      return `the ${lbl} run through ${loc} cannot enter ${cellName(P, info.nextCell)}, so it turns ${DIR_WORD[info.req]} at ${cellName(P, info.farEnd)}`;
    case 'sbOneSidedAxis':
    case 'sbForcedAxis':
    case 'sbShadedAxis':
      return `the ${lbl} at ${loc} cannot run ${axisWord(info.deadVert)}, so it runs ${axisWord(info.liveVert)}`;
    case 'sbEndCaps':
      return `the ${lbl} run through ${loc} shades its far end cap ${shadeWord(info.dstShade)}`;
    case 'sbFarEndStop':
      return `the ${lbl} run through ${loc} can only turn ${DIR_WORD[info.req]} at ${cellName(P, info.farEnd)}`;
    case 'sbForcedEndSide':
      return `the ${lbl} at ${loc} fixes its bend directions (${DIR_WORD[info.t1]}/${DIR_WORD[info.t2]})`;
    case 'sbWallToWall':
      if (info.bridge) return `crossing out ${edgeName(P, info.edge)} prevents a wall-to-wall Z from ${cellName(P, info.wallEnd)} to ${cellName(P, info.oppWall)}`;
      return `the Z at ${loc} cannot stretch edge-to-edge ${axisWord(info.deadVert)}, so it runs ${axisWord(info.liveVert)}`;
    case 'sbUHairpin':
      return `crossing out ${edgeName(P, info.edge)} prevents the U run through ${loc} from closing a mini-loop`;
    case 'sbCapStop':
      return info.mode === 'extend'
        ? `the ${lbl} run through ${loc} extends past ${cellName(P, info.farEnd)} to avoid a ${shadeWord(info.badCap)} cap`
        : `the ${lbl} run through ${loc} stops at ${cellName(P, info.farEnd)} for a ${shadeWord(info.wantCap)} cap`;
    default:
      return null;
  }
}

function formatSbGroup(P, cells, cellName) {
  const names = cells.map((c) => cellName(P, c));
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  // Collapse 3+ contiguous collinear cells into a clean range (e.g. B2–B5 or B7–D7)
  let sameRow = true, sameCol = true, contig = true;
  const r0 = (cells[0] / P.cols) | 0, c0 = cells[0] % P.cols;
  for (let i = 1; i < cells.length; i++) {
    const r = (cells[i] / P.cols) | 0, c = cells[i] % P.cols;
    const pr = (cells[i - 1] / P.cols) | 0, pc = cells[i - 1] % P.cols;
    if (r !== r0) sameRow = false;
    if (c !== c0) sameCol = false;
    if (Math.abs(r - pr) + Math.abs(c - pc) !== 1) contig = false;
  }
  if (contig && (sameRow || sameCol)) return `${names[0]}–${names[names.length - 1]}`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function explainAxisRule(P, { rule, info }, { cellName, roles, nudgeRoles, st }) {
  const sw = P.switchback[info.sbIdx];
  const group = info.group && info.group.length ? info.group : [info.cell];
  const lbl = sbLabel(info.t);
  const deadW = axisWord(info.deadVert);
  const liveW = axisWord(info.liveVert);
  const multi = group.length >= 2;
  const namesStr = formatSbGroup(P, group, cellName);
  const subj = multi ? `${namesStr}` : `the ${lbl} at ${namesStr}`;
  const repeatSubj = group.length >= 3
    ? `all ${group.length} ${lbl}s`
    : (multi ? namesStr : cellName(P, info.cell));

  if (roles) {
    for (const c of group) if (!roles.clue.includes(c)) roles.clue.push(c);
  }
  if (nudgeRoles) {
    for (const c of group) if (!nudgeRoles.clue.includes(c)) nudgeRoles.clue.push(c);
  }

  const nudge = multi ? `Look at the ${lbl}s at ${namesStr}.` : `Look at the ${lbl} at ${namesStr}.`;
  const EXT = Math.max(0, (P.rows - 1) * (P.cols - 1));
  const afv = (rule === 'sbShadedAxis' && st && st.face && EXT > 0) ? getAutoFaceView(P, st) : null;
  const faceView = (afv && !afv.conflict && afv.face) ? afv.face : null;
  const scan = st ? scanDeadAxis(P, st, sw, info.deadVert, faceView) : null;

  if (!scan) {
    return {
      nudge,
      text: `${subj[0].toUpperCase()}${subj.slice(1)} cannot run ${deadW}, so ${repeatSubj} must run ${liveW}.`,
    };
  }

  const { aA, aB, p0, p1 } = scan;
  const endNameA = info.deadVert ? 'top end' : 'left end';
  const endNameB = info.deadVert ? 'bottom end' : 'right end';

  const focus = [];
  if (rule !== 'sbShadedAxis') {
    if (aA.oppBlocker >= 0) focus.push(aA.oppBlocker);
    if (aB.oppBlocker >= 0) focus.push(aB.oppBlocker);
    for (let i = 0; i < aA.stops.length; i++) focus.push(aA.stops[i].cell);
    for (let i = 0; i < aB.stops.length; i++) focus.push(aB.stops[i].cell);
  } else {
    // Only ring wall stops (interior cap stops are framed via .hint-face-focus without yellow vertex wash)
    for (let i = 0; i < aA.stops.length; i++) if (aA.stops[i].cap && aA.stops[i].cap.isWall) focus.push(aA.stops[i].cell);
    for (let i = 0; i < aB.stops.length; i++) if (aB.stops[i].cap && aB.stops[i].cap.isWall) focus.push(aB.stops[i].cell);
  }
  if (roles) {
    for (let i = 0; i < focus.length && i < 5; i++) {
      if (!roles.focus.includes(focus[i])) roles.focus.push(focus[i]);
    }
  }

  if (rule === 'sbOneSidedAxis' || rule === 'sbForcedAxis') {
    const descArm = (arm, endLabel) => {
      const side = arm.unionMask === 1 ? DIR_WORD[p0] : arm.unionMask === 2 ? DIR_WORD[p1] : null;
      if (!side || arm.stops.length === 0) return `the ${endLabel} hits a dead end`;
      const sNames = arm.stops.map((s) => cellName(P, s.cell));
      if (arm.stops.length === 1) {
        const s = arm.stops[0];
        const why = s.forcedByDraw
          ? 'already drawn'
          : arm.oppBlocker >= 0
            ? `blocked by the ${sbLabel(P.switchback[P.switchbackAtCell[arm.oppBlocker]].t)} at ${cellName(P, arm.oppBlocker)}`
            : s.isWall
              ? 'board edge'
              : 'blocked past it';
        return `the ${endLabel} turns ${side} at ${sNames[0]} (${why})`;
      }
      const whyOpp = arm.oppBlocker >= 0
        ? `, stopping before ${cellName(P, arm.oppBlocker)}`
        : '';
      return `the ${endLabel} must eventually turn ${side} (${sNames.join(' or ')}${whyOpp})`;
    };
    const partA = descArm(aA, endNameA);
    const partB = descArm(aB, endNameB);
    return {
      nudge,
      text: `If ${subj} ran ${deadW}, ${partA} and ${partB} — so ${repeatSubj} must run ${liveW}.`,
    };
  }

  if (rule === 'sbWallToWall') {
    const wA = aA.stops.length ? cellName(P, aA.stops[aA.stops.length - 1].cell) : 'one wall';
    const wB = aB.stops.length ? cellName(P, aB.stops[aB.stops.length - 1].cell) : 'the opposite wall';
    const direct = aA.stops.length === 1 && aA.stops[0].isWall && aB.stops.length === 1 && aB.stops[0].isWall;
    if (direct) {
      return {
        nudge,
        text: `If ${subj} ran ${deadW}, that line would stretch edge-to-edge from ${wA} to ${wB} — a Z cannot connect opposite walls, so ${repeatSubj} must run ${liveW}.`,
      };
    }
    const fixedArm = aA.stops.length === 1 ? { arm: aA, label: endNameA } : { arm: aB, label: endNameB };
    const flexArm = aA.stops.length === 1 ? aB : aA;
    const midStops = flexArm.stops.filter((s) => !s.isWall).map((s) => cellName(P, s.cell));
    const fixedSide = fixedArm.arm.unionMask === 1 ? DIR_WORD[p0] : fixedArm.arm.unionMask === 2 ? DIR_WORD[p1] : null;
    const wantSide = fixedArm.arm.unionMask === 1 ? DIR_WORD[p1] : DIR_WORD[p0];
    if (fixedSide && midStops.length) {
      return {
        nudge,
        text: `If ${subj} ran ${deadW}, the ${fixedArm.label} turns ${fixedSide} at ${cellName(P, fixedArm.arm.stops[0].cell)} and ${midStops.join('/')} cannot turn ${wantSide}, forcing an edge-to-edge Z from ${wA} to ${wB} — so ${repeatSubj} must run ${liveW}.`,
      };
    }
    return {
      nudge,
      text: `If ${subj} ran ${deadW}, every valid bend forces an edge-to-edge Z from ${wA} to ${wB} — so ${repeatSubj} must run ${liveW}.`,
    };
  }

  // sbShadedAxis — lead with the Switchback end-cap shade law!
  const focusFaces = [];
  const collectCap = (arm) => {
    const sh = arm.stops[0]?.cap?.shade || info.cA;
    for (let i = 0; i < arm.stops.length; i++) {
      const cap = arm.stops[i].cap;
      if (!cap) continue;
      if (cap.f0 !== EXT && cap.v0 && !focusFaces.includes(cap.f0)) focusFaces.push(cap.f0);
      if (cap.f1 !== EXT && cap.v1 && !focusFaces.includes(cap.f1)) focusFaces.push(cap.f1);
    }
    return sh;
  };
  const shA = collectCap(aA);
  const shB = collectCap(aB);
  const faces = focusFaces.length ? { focus: focusFaces, nudgeFocus: [] } : null;
  if (info.t === 'S') {
    const shW = shadeWord(shA);
    return {
      nudge,
      text: `A Z’s two end caps must have opposite shades (one pair of Inside squares, one pair of Outside squares). If ${subj} ran ${deadW}, both ends would have ${shW} caps — so ${repeatSubj} must run ${liveW}.`,
      faces,
    };
  }
  return {
    nudge,
    text: `A U’s two end caps must share the same shade (both pairs Inside or both pairs Outside). If ${subj} ran ${deadW}, one end cap would be ${shadeWord(shA)} while the other would be ${shadeWord(shB)} — so ${repeatSubj} must run ${liveW}.`,
    faces,
  };
}

function explainSwitchbackStep(P, { rule, info, targets }, { cellName, edgeName, describeMarks, roles, nudgeRoles, st }) {
  if (!info || info.cell === undefined) return null;
  const loc = cellName(P, info.cell);
  const lbl = sbLabel(info.t);
  if (roles) roles.clue.push(info.cell);
  if (nudgeRoles) nudgeRoles.clue.push(info.cell);

  switch (rule) {
    case 'sbBorderHairpin':
      return {
        nudge: `Look at the border ${lbl} at ${loc}.`,
        text: `The ${lbl} at ${loc} sits on the edge of the board, so the loop must pass straight ${axisWord(info.isVert)} through it: ${describeMarks(P, targets)}.`,
      };
    case 'sbAdjOpposite': {
      const otherLoc = cellName(P, info.otherCell);
      if (roles) roles.clue.push(info.otherCell);
      if (nudgeRoles) nudgeRoles.clue.push(info.otherCell);
      return {
        nudge: `Look at the adjacent ${lbl} at ${loc} and ${sbLabel(info.otherT)} at ${otherLoc}.`,
        text: `The ${lbl} at ${loc} and ${sbLabel(info.otherT)} at ${otherLoc} cannot share a straight segment, so both must run straight ${axisWord(info.perpVert)}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'sbStraight': {
      const why = info.mode === 'continue'
        ? `already has a segment entering it, so it must continue straight ${axisWord(info.isVert)}`
        : `is blocked on the ${axisAdj(!info.isVert)} axis, so it must run straight ${axisWord(info.isVert)}`;
      return {
        nudge: `Look at the ${lbl} at ${loc}.`,
        text: `The ${lbl} at ${loc} ${why}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'sbOppositeBlocker': {
      const otherLoc = cellName(P, info.otherCell);
      if (roles) { roles.focus.push(info.otherCell); nudgeRoles?.focus.push(info.otherCell); }
      return {
        nudge: `Trace the straight run from ${loc} toward the ${sbLabel(info.otherT)} at ${otherLoc}.`,
        text: `The straight run through the ${lbl} at ${loc} cannot enter the opposite ${sbLabel(info.otherT)} at ${otherLoc}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'sbOppositeRuns': {
      const otherLoc = cellName(P, info.otherCell);
      if (roles) roles.clue.push(info.otherCell);
      if (nudgeRoles) nudgeRoles.clue.push(info.otherCell);
      return {
        nudge: `Look at the straight ${lbl} run through ${loc} and the ${sbLabel(info.otherT)} run through ${otherLoc}.`,
        text: `The straight ${lbl} run through ${loc} and the ${sbLabel(info.otherT)} run through ${otherLoc} cannot join into one straight segment: ${describeMarks(P, targets)}.`,
      };
    }
    case 'sbFarEndTurn': {
      const kLoc = cellName(P, info.knownEnd);
      const fLoc = cellName(P, info.farEnd);
      if (roles) {
        roles.focus.push(info.knownEnd, info.farEnd);
        nudgeRoles?.focus.push(info.knownEnd, info.farEnd);
      }
      const ruleBit = info.t === 'U'
        ? `both ends must turn the same way (${DIR_WORD[info.req]})`
        : `its far end must turn the opposite way (${DIR_WORD[info.req]})`;
      const actionBit = info.mode === 'extend'
        ? `${fLoc} cannot turn ${DIR_WORD[info.req]}, so the run must keep going ${DIR_WORD[info.farDir]}`
        : (info.mode === 'turn'
          ? `${fLoc} cannot continue straight, so it must turn ${DIR_WORD[info.req]}`
          : `${fLoc} cannot turn ${DIR_WORD[info.bad]}`);
      return {
        nudge: `Check the two ends of the ${lbl} run through ${loc} (${kLoc} and ${fLoc}).`,
        text: `The ${lbl} run through ${loc} already turns ${DIR_WORD[info.knownTurn]} at ${kLoc}, so ${ruleBit} — ${actionBit}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'sbOneSidedAxis':
    case 'sbForcedAxis':
    case 'sbShadedAxis':
      return explainAxisRule(P, { rule, info, targets }, { cellName, describeMarks, roles, nudgeRoles, st });
    case 'sbWallToWall': {
      if (info.bridge) {
        const eStr = edgeName(P, info.edge);
        if (roles) {
          if (info.lineBadges) {
            for (const c of info.lineBadges) if (!roles.clue.includes(c)) roles.clue.push(c);
          }
          roles.focus.push(info.wallEnd, info.oppWall);
        }
        if (nudgeRoles && info.lineBadges) {
          for (const c of info.lineBadges) if (!nudgeRoles.clue.includes(c)) nudgeRoles.clue.push(c);
        }
        const badgeRef = info.lineBadges && info.lineBadges.length >= 2
          ? formatSbGroup(P, info.lineBadges, cellName)
          : loc;
        return {
          nudge: `Look at the Z run through ${badgeRef}.`,
          text: `Drawing ${eStr} would join the Z run into an edge-to-edge line from ${cellName(P, info.wallEnd)} to ${cellName(P, info.oppWall)} (impossible for a Z) — so cross out ${eStr}.`,
        };
      }
      return explainAxisRule(P, { rule, info, targets }, { cellName, describeMarks, roles, nudgeRoles, st });
    }
    case 'sbFarEndNext': {
      const kLoc = cellName(P, info.knownEnd);
      const fLoc = cellName(P, info.farEnd);
      const nLoc = cellName(P, info.nextCell);
      if (roles) roles.focus.push(info.knownEnd, info.farEnd, info.nextCell);
      const whyNext = info.nextReason === 'drawnBad'
        ? `${nLoc} already turns ${DIR_WORD[info.bad]}`
        : `${nLoc} cannot continue straight or turn ${DIR_WORD[info.req]}`;
      return {
        nudge: `Look at the ${lbl} run through ${loc}.`,
        text: `The ${lbl} run through ${loc} turns ${DIR_WORD[info.knownTurn]} at ${kLoc}, so it cannot extend into ${nLoc} (${whyNext}) — it must turn ${DIR_WORD[info.req]} at ${fLoc}.`,
      };
    }
    case 'sbFarEndStop': {
      const kLoc = cellName(P, info.knownEnd);
      const fLoc = cellName(P, info.farEnd);
      if (roles) roles.focus.push(info.knownEnd, info.farEnd);
      const farArmWord = ['upper', 'right', 'lower', 'left'][info.farDir];
      return {
        nudge: `Look at the ${lbl} run through ${loc}.`,
        text: `The ${lbl} run through ${loc} turns ${DIR_WORD[info.knownTurn]} at ${kLoc}, so its ${farArmWord} end must eventually turn ${DIR_WORD[info.req]} — ${fLoc} is the only valid spot where it can do so.`,
      };
    }
    case 'sbEndCaps': {
      if (roles) {
        roles.focus.push(info.srcEnd, info.dstEnd);
        nudgeRoles?.focus.push(info.srcEnd, info.dstEnd);
      }
      const sqWord = info.dstFaces.length === 1 ? 'the square' : 'the squares';
      const dstCol = shadeWord(info.dstShade);
      const srcCol = shadeWord(info.srcShade);
      const faces = info.srcFaces && info.srcFaces.length
        ? { focus: info.srcFaces, nudgeFocus: info.srcFaces }
        : null;
      if (info.srcIsWall) {
        const sameOpp = info.t === 'U' ? `must also be ${dstCol}` : `must be ${dstCol}`;
        return {
          nudge: `Look at the ${lbl} run through ${loc}.`,
          text: `This ${lbl} run through ${loc} reaches the ${WALL_WORD[info.srcDir]} wall (Outside), so ${sqWord} past its other end ${sameOpp}: ${describeMarks(P, targets)}.`,
          faces,
        };
      }
      const relPhrase = info.t === 'U'
        ? `must match (${dstCol})`
        : `must be the opposite shade (${dstCol})`;
      return {
        nudge: `Look at the ${lbl} run through ${loc}.`,
        text: `The cap past ${cellName(P, info.srcEnd)} on the ${lbl} run through ${loc} is ${srcCol}, so ${sqWord} past ${cellName(P, info.dstEnd)} ${relPhrase}: ${describeMarks(P, targets)}.`,
        faces,
      };
    }
    case 'sbForcedEndSide': {
      const sw = P.switchback[info.sbIdx];
      const { m1, m2 } = st ? axisTurnMask(P, st, sw, info.isVert) : { m1: 3, m2: 3 };
      const axisBit = info.isVert ? 1 : 2;
      if (roles) roles.focus.push(info.end1, info.end2);
      const arm1Word = info.isVert ? 'upper' : 'right';
      const arm2Word = info.isVert ? 'lower' : 'left';
      let why;
      if (m1 === 1 || m1 === 2) {
        why = `every reachable stop on the ${arm1Word} arm must turn ${DIR_WORD[info.t1]}, forcing the ${arm2Word} end to turn ${DIR_WORD[info.t2]}`;
      } else if (m2 === 1 || m2 === 2) {
        why = `every reachable stop on the ${arm2Word} arm must turn ${DIR_WORD[info.t2]}, forcing the ${arm1Word} end to turn ${DIR_WORD[info.t1]}`;
      } else if (info.t === 'S' && (sw.droppedWallToWall & axisBit)) {
        why = `the opposite bend pair would stretch edge-to-edge, locking its bends to ${DIR_WORD[info.t1]} (${arm1Word}) and ${DIR_WORD[info.t2]} (${arm2Word})`;
      } else {
        why = `its two ends can only match by turning ${DIR_WORD[info.t1]} (${arm1Word}) and ${DIR_WORD[info.t2]} (${arm2Word})`;
      }
      let stopBit = '';
      if (info.stoppedTips && info.stoppedTips.length === 1) {
        const s0 = info.stoppedTips[0];
        stopBit = `, and continuing past ${cellName(P, s0.end)} leaves no ${DIR_WORD[s0.req]}-turn`;
      } else if (info.stoppedTips && info.stoppedTips.length === 2) {
        const [s0, s1] = info.stoppedTips;
        stopBit = s0.req === s1.req
          ? `, and continuing past ${cellName(P, s0.end)} or ${cellName(P, s1.end)} leaves no ${DIR_WORD[s0.req]}-turn`
          : `, and continuing past ${cellName(P, s0.end)} leaves no ${DIR_WORD[s0.req]}-turn while past ${cellName(P, s1.end)} leaves no ${DIR_WORD[s1.req]}-turn`;
      }
      return {
        nudge: `Look at the ${lbl} run through ${loc}.`,
        text: `For the ${lbl} at ${loc}, ${why}${stopBit}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'sbUHairpin': {
      const farLoc = cellName(P, info.farEndU);
      const oppLoc = cellName(P, info.adjOpp);
      const eStr = edgeName(P, info.edge);
      if (roles) roles.focus.push(info.farEndU, info.adjOpp);
      let text;
      if (info.reason === 'miniLoop') {
        text = `If ${eStr} were drawn, the U run through ${loc} would have to turn ${DIR_WORD[info.sideDir]} at ${farLoc} and close the loop early — so cross out ${eStr}.`;
      } else if (info.reason === 'deg3') {
        text = `If ${eStr} were drawn, the U run through ${loc} would have to turn ${DIR_WORD[info.sideDir]} at ${farLoc} and collide with the path at ${oppLoc} — so cross out ${eStr}.`;
      } else {
        text = `If ${eStr} were drawn, the U run through ${loc} would have to turn ${DIR_WORD[info.sideDir]} at ${farLoc}, forcing the Z at ${cellName(P, info.zCell)} to turn ${DIR_WORD[info.sideDir ^ 2]} at both ends — so cross out ${eStr}.`;
      }
      return {
        nudge: `Look at the U run through ${loc}.`,
        text,
      };
    }
    case 'sbCapStop': {
      const srcLoc = cellName(P, info.srcEnd);
      const farLoc = cellName(P, info.farEnd);
      if (roles) {
        // Only ring wall stops; interior cap squares are framed cleanly via .hint-face-focus
        if (info.srcIsWall) roles.focus.push(info.srcEnd);
        if (info.badLaterWalls) {
          for (let i = 0; i < info.badLaterWalls.length && i < 2; i++) {
            if (!roles.focus.includes(info.badLaterWalls[i])) roles.focus.push(info.badLaterWalls[i]);
          }
        }
      }
      const focusFaces = [...new Set([...(info.srcFaces || []), ...(info.farFaces || [])])];
      const faces = focusFaces.length ? { focus: focusFaces, nudgeFocus: [] } : null;
      const law = info.t === 'U'
        ? 'A U’s two end caps must share the same shade (both pairs Inside or both pairs Outside).'
        : 'A Z’s two end caps must have opposite shades (one pair of Inside squares, one pair of Outside squares).';
      const srcDesc = info.srcIsWall
        ? `reaches the ${WALL_WORD[info.srcDir]} wall at ${srcLoc} (Outside)`
        : (info.srcBothSame
          ? `is capped by ${shadeWord(info.srcShade)} squares past ${srcLoc}`
          : `has an ${shadeWord(info.srcShade)} cap past ${srcLoc}`);
      const wantWord = shadeWord(info.wantCap);
      const badWord = shadeWord(info.badCap);
      let text;
      if (info.mode === 'extend') {
        text = `${law} Since the ${lbl} run through ${loc} ${srcDesc}, its far end cap must be ${wantWord}; stopping at ${farLoc} hits an ${badWord} cap, so it must continue past ${farLoc}.`;
      } else {
        const onlyWall = info.badLaterStops && info.badLaterWalls
          && info.badLaterStops.length === 1 && info.badLaterWalls.length === 1;
        const capTail = info.capShaded && info.capShaded.length
          ? ` with ${wantWord} squares past ${farLoc}`
          : '';
        if (onlyWall) {
          const wLoc = cellName(P, info.badLaterWalls[0]);
          text = `${law} Since the ${lbl} run through ${loc} ${srcDesc}, it cannot reach the ${WALL_WORD[info.farDir]} wall at ${wLoc} (Outside) — it must stop at ${farLoc}${capTail}.`;
        } else {
          text = `${law} Since the ${lbl} run through ${loc} ${srcDesc}, extending past ${farLoc} only hits ${badWord} caps — it must stop at ${farLoc}${capTail}.`;
        }
      }
      return {
        nudge: `Look at the ${lbl} run through ${loc}.`,
        text,
        faces,
      };
    }
    default:
      return null;
  }
}

export const switchbackRules = {
  docSection: {
    id: 'variant-switchback',
    title: 'Switchback',
    icon: '⚡',
    summaryMd: 'Every badge sits on an intersection that the single closed loop must pass **straight through** (horizontally or vertically, never turning on the badge). Follow that straight segment to its two 90° turning ends: a **U** badge means both ends bend toward the **same side** (any orientation); a **Z** badge means the two ends bend toward **opposite sides** (any orientation).',
    summaryHtml: 'Every badge sits on an intersection that the single closed loop must pass <b>straight through</b> (horizontally or vertically, never turning on the badge). Follow that straight segment to its two 90° turning ends: a <b>U</b> badge means both ends bend toward the <b>same side</b> (any orientation); a <b>Z</b> badge means the two ends bend toward <b>opposite sides</b> (any orientation).',
  },
  auditLabel: 'Switchback badges',
  auditSeed: 91733,
  auditRaw(raw, { allVoids, seenCircles }) {
    const seen = new Set();
    for (const s of raw.switchback || []) {
      if (s.t !== 'U' && s.t !== 'S') return `bad switchback type "${s.t}"`;
      if (!Number.isInteger(s.r) || !Number.isInteger(s.c) || s.r < 0 || s.r >= raw.rows || s.c < 0 || s.c >= raw.cols) {
        return 'switchback clue outside the board';
      }
      const onR = s.r === 0 || s.r === raw.rows - 1;
      const onC = s.c === 0 || s.c === raw.cols - 1;
      if (onR && onC) return 'switchback clue on board corner';
      if (s.t === 'S' && (onR || onC)) return 'Z clue on board border';
      const idx = s.r * raw.cols + s.c;
      if (seen.has(idx)) return 'duplicate switchback clue';
      seen.add(idx);
      if (allVoids.has(idx)) return 'switchback clue on void/castle cell';
      if (seenCircles.has(idx)) return 'switchback clue collides with circle clue';
    }
    return null;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const r = S * 0.32;
    const sw = (S * 0.075).toFixed(2);
    const pathU = hairpinPath(r);
    const pathS = chicanePath(r);
    for (const cl of P.switchback) {
      const cx = vx(cl.c), cy = vy(cl.r);
      const isU = cl.t === 'U';
      const ringFill = isU ? '#3730a3' : '#ffffff';
      const ringStroke = isU ? '#3730a3' : '#b45309';
      const glyphStroke = isU ? '#ffffff' : '#b45309';
      const d = isU ? pathU : pathS;
      g += `<g transform="translate(${cx.toFixed(1)},${cy.toFixed(1)}) rotate(-45)">`;
      g += `<circle r="${r.toFixed(2)}" fill="${ringFill}" stroke="${ringStroke}" stroke-width="2.8"/>`;
      g += `<path d="${d}" fill="none" stroke="${glyphStroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
      g += '</g>';
    }
    return g;
  },
  rules: SWITCHBACK_RULES,
  firstUnsatisfiedOnClose: firstUnsatisfiedSwitchbackOnClose,
  explain: explainSwitchbackStep,
  describeChainStep: describeSwitchbackChainStep,
  vertexParity(P) {
    if (!P.hasSwitchback) return null;
    const straight = P.switchback.map((sw) => ({
      cell: sw.cell,
      r: sw.r,
      c: sw.c,
      reason: { kind: 'sbStraightDiag', cell: sw.cell, t: sw.t },
    }));
    return { straight, turn: [], diagPairs: [] };
  },
  describeParityLink(P, reason, dst, col, { cellName }) {
    if (reason.kind === 'sbStraightDiag') {
      return `flipping diagonally across the ${sbLabel(reason.t)} at ${cellName(P, reason.cell)} (which must go straight) makes ${dst} ${col}`;
    }
    return null;
  },
  faceParityCopy(P, clueCells, edgeStr) {
    if (!P.hasSwitchback || !clueCells.some((c) => P.switchbackAtCell[c] >= 0)) return null;
    return {
      heading: 'Switchback shading',
      nudge: `Look at ${edgeStr} and the highlighted Switchback badge — squares diagonally across a straight-through badge lie on opposite sides of the loop.`,
    };
  },
  describeCloseTarget(P, info, { cellName }) {
    const sw = info.sbIdx !== undefined && info.sbIdx >= 0 && P.switchback ? P.switchback[info.sbIdx] : null;
    if (!sw) return null;
    return { label: `the ${sbLabel(sw.t)} at ${cellName(P, sw.cell)}`, cells: [sw.cell] };
  },
  describeBroke(P, broke, { cellName }) {
    if (broke.kind !== 'switchback') return null;
    const sw = P.switchback && P.switchback[broke.sbIdx];
    const cell = sw ? sw.cell : broke.cell;
    const t = sw ? sw.t : broke.t;
    return {
      text: `the ${sbLabel(t)} at ${cellName(P, cell)} has no valid straight segment with matching end turns`,
      cells: [cell],
      area: [],
    };
  },
};
