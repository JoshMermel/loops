// Switchback human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { E_UNKNOWN, E_ON, E_OFF, OFF as CELL_OFF, FACE_IN, FACE_OUT } from '../constants.js';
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

let sbRuleOnHits = new Int16Array(0);
let sbRuleOffHits = new Int16Array(0);
let sbRuleFaceInHits = new Int16Array(0);
let sbRuleFaceOutHits = new Int16Array(0);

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
    const tips = [
      { end: run.end1, dir: run.d1, turn: run.turn1 },
      { end: run.end2, dir: run.d2, turn: run.turn2 },
    ];
    for (let ti = 0; ti < 2; ti++) {
      const { end, dir, turn } = tips[ti];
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

/**
 * Medium (weight 12): An undecided Switchback badge whose horizontal or vertical axis has zero
 * feasible placements (e.g. a Chicane whose horizontal ends can only turn the same way, or a
 * Hairpin forced into opposite turns, or a blocked arm with no valid turn stop) must run along
 * the other axis.
 */
export function findSbOneSidedAxis(P, st) {
  if (!P.hasSwitchback) return [];
  const { ed, switchback } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < switchback.length; k++) {
    const sw = switchback[k];
    const c4 = sw.cell * 4;
    // Skip if any incident edge is already ON (sbStraight handles it)
    let anyOn = false;
    for (let d = 0; d < 4; d++) if (ed[c4 + d] >= 0 && e[ed[c4 + d]] === E_ON) anyOn = true;
    if (anyOn) continue;

    const axes = switchbackLiveAxes(P, e, sw);
    let hasV = false, hasH = false;
    const pls = sw.placements;
    if (axes & 1) {
      for (let pi = 0; pi < sw.vCount; pi++) {
        if (switchbackPlacementFeasible(st, pls[pi])) { hasV = true; break; }
      }
    }
    if (axes & 2) {
      for (let pi = sw.vCount; pi < pls.length; pi++) {
        if (switchbackPlacementFeasible(st, pls[pi])) { hasH = true; break; }
      }
    }
    if (hasV === hasH) continue;

    const liveVert = hasV;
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
        info: { sbIdx: k, cell: sw.cell, t: sw.t, liveVert, deadVert: !liveVert },
      });
    }
  }
  return out;
}

/**
 * Medium (weight 15): End caps of a fixed maximal straight run through a Switchback badge.
 * Only fires when BOTH ends of the drawn straight run are fixed in place (already turned or
 * blocked from continuing straight) and at least one end cap's shade is known (off-board /
 * exterior counts as Outside, or known via Auto-Shade / `st.face`).
 *   - U: both end caps share the same shade.
 *   - Z: the two end caps have opposite shades.
 */
export function findSbEndCaps(P, st, opts = null) {
  if (!P.hasSwitchback || !st.face || P.rows < 2 || P.cols < 2) return [];
  const { switchback, switchbackAtCell, N } = P;
  const fr = P.rows - 1, fc = P.cols - 1, F = fr * fc, EXT = F;
  const e = st.e;
  const afv = getAutoFaceView(P, st, opts);
  const faceView = (afv && !afv.conflict && afv.face) ? afv.face : null;
  const valOf = (cf) => (cf === EXT ? FACE_OUT : (faceView ? faceView[cf] : 0));

  const out = [];
  const seenRun = new Set();

  for (let k = 0; k < switchback.length; k++) {
    const sw = switchback[k];
    const run = inspectDrawnSwitchbackRun(P, e, sw);
    if (!run || run.turn1 === -2 || run.turn2 === -2) continue;
    if (switchbackAtCell[run.end1] >= 0 || switchbackAtCell[run.end2] >= 0) continue;

    const fixed1 = run.turn1 >= 0 || isBlockedExit(P, st, run.end1, run.d1);
    const fixed2 = run.turn2 >= 0 || isBlockedExit(P, st, run.end2, run.d2);
    if (!fixed1 || !fixed2) continue;

    const rKey = run.end1 < run.end2 ? run.end1 * N + run.end2 : run.end2 * N + run.end1;
    if (seenRun.has(rKey)) continue;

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
    const seenF = new Set();
    const dstFaces = [];

    const addCapTargets = (fa, fb, want) => {
      const before = sets.length;
      if (fa !== EXT && valOf(fa) === 0) pushFaceTarget(P, sets, seenF, faceView, fa, want);
      if (fb !== EXT && valOf(fb) === 0) pushFaceTarget(P, sets, seenF, faceView, fb, want);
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

    seenRun.add(rKey);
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

/**
 * Hard (weight 16): On an orientation-known straight run where neither end has turned yet,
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
    const pls = sw.placements;
    const isVert = run.d1 === 0;
    const piStart = isVert ? 0 : sw.vCount;
    const piEnd = isVert ? sw.vCount : pls.length;
    for (let pi = piStart; pi < piEnd; pi++) {
      const pl = pls[pi];
      if (pl.len1 < run.len1 || pl.len2 < run.len2) continue;
      if (!switchbackPlacementFeasible(st, pl)) continue;
      count++;
      if (t1Seen < 0) { t1Seen = pl.t1; t2Seen = pl.t2; }
      else if (pl.t1 !== t1Seen || pl.t2 !== t2Seen) { multi = true; break; }
    }
    if (count === 0 || multi) continue;

    const sets = [];
    const tips = [
      { end: run.end1, dir: run.d1, req: t1Seen },
      { end: run.end2, dir: run.d2, req: t2Seen },
    ];
    const affected = [];
    for (let ti = 0; ti < 2; ti++) {
      const { end, dir, req } = tips[ti];
      const bad = req ^ 2;
      const eBad = ed[end * 4 + bad];
      const eReq = ed[end * 4 + req];
      const eCont = ed[end * 4 + dir];
      const before = sets.length;
      if (eBad >= 0 && e[eBad] === E_UNKNOWN) pushUniqueSet(sets, e, eBad, E_OFF);
      const reqBlocked = isBlockedExit(P, st, end, req);
      const contBlocked = isBlockedExit(P, st, end, dir);
      if (reqBlocked && !contBlocked && eCont >= 0 && e[eCont] === E_UNKNOWN) {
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
        },
      });
    }
  }
  return out;
}

/**
 * Hard (weight 28): Shading-aware single-clue placement reachability intersection for Switchback.
 * For each feasible placement, tests both Inside/Outside 2-colorings of its straight-run sides
 * and end caps against Auto-Shade / `st.face` (with off-board / exterior = Outside). Any edge or
 * blank square on which all surviving (placement, coloring) pairs agree is forced.
 */
export function findSbReachIntersect(P, st, opts = null) {
  if (!P.hasSwitchback) return [];
  const { switchback, numEdges, rows, cols } = P;
  const fr = Math.max(0, rows - 1), fc = Math.max(0, cols - 1), F = fr * fc;
  const e = st.e;
  // Option B2: inside closure()/tryEdge (`opts.fast`), stay edge-only so deep shading-reach chains
  // don't hide inside 1-edge trial summaries; keep full shading-aware reach on the main board.
  const useShade = !(opts && opts.fast);
  const afv = (useShade && st.face && F > 0) ? getAutoFaceView(P, st, opts) : null;
  const faceView = (afv && !afv.conflict && afv.face) ? afv.face : null;
  const trackFaces = Boolean(useShade && st.face && F > 0);

  if (sbRuleOnHits.length < numEdges) {
    sbRuleOnHits = new Int16Array(numEdges);
    sbRuleOffHits = new Int16Array(numEdges);
  }
  if (trackFaces && sbRuleFaceInHits.length < F) {
    sbRuleFaceInHits = new Int16Array(F);
    sbRuleFaceOutHits = new Int16Array(F);
  }
  const out = [];

  for (let k = 0; k < switchback.length; k++) {
    const sw = switchback[k];
    const axes = switchbackLiveAxes(P, e, sw);
    if (axes === 0) continue;
    const pls = sw.placements;
    const piStart = axes === 2 ? sw.vCount : 0;
    const piEnd = axes === 1 ? sw.vCount : pls.length;
    let nPairs = 0, nPl = 0, hasV = false, hasH = false, shadingElims = 0;
    for (let pi = piStart; pi < piEnd; pi++) {
      const pl = pls[pi];
      if (!switchbackPlacementFeasible(st, pl)) continue;
      let c1 = useShade ? !pl.groupAHasExt : true;
      let c2 = useShade ? !pl.groupBHasExt : false;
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
      const nCol = (c1 ? 1 : 0) + (c2 ? 1 : 0);
      if (nCol === 0) { shadingElims++; continue; }
      nPairs += nCol;
      nPl++;
      if (pl.kind === 'V') hasV = true; else hasH = true;
      const on = pl.onEdges;
      for (let i = 0; i < on.length; i++) if (e[on[i]] === E_UNKNOWN) sbRuleOnHits[on[i]] += nCol;
      const off = pl.offEdges;
      for (let i = 0; i < off.length; i++) if (e[off[i]] === E_UNKNOWN) sbRuleOffHits[off[i]] += nCol;
      if (trackFaces) {
        const gA = pl.groupAFaces;
        const gB = pl.groupBFaces;
        if (c1) {
          for (let i = 0; i < gA.length; i++) {
            const f = gA[i];
            if (!faceView || faceView[f] === 0) sbRuleFaceInHits[f]++;
          }
          for (let i = 0; i < gB.length; i++) {
            const f = gB[i];
            if (!faceView || faceView[f] === 0) sbRuleFaceOutHits[f]++;
          }
        }
        if (c2) {
          for (let i = 0; i < gA.length; i++) {
            const f = gA[i];
            if (!faceView || faceView[f] === 0) sbRuleFaceOutHits[f]++;
          }
          for (let i = 0; i < gB.length; i++) {
            const f = gB[i];
            if (!faceView || faceView[f] === 0) sbRuleFaceInHits[f]++;
          }
        }
      }
    }
    if (nPairs === 0) continue;

    const watch = sw.watchEdges;
    const sets = [];
    for (let i = 0; i < watch.length; i++) {
      const x = watch[i];
      const onH = sbRuleOnHits[x];
      const offH = sbRuleOffHits[x];
      sbRuleOnHits[x] = 0;
      sbRuleOffHits[x] = 0;
      if (e[x] !== E_UNKNOWN) continue;
      if (onH === nPairs) sets.push(['e', x, E_ON]);
      else if (offH === nPairs) sets.push(['e', x, E_OFF]);
    }
    if (trackFaces) {
      const watchF = sw.watchFaces;
      const seenF = new Set();
      for (let i = 0; i < watchF.length; i++) {
        const f = watchF[i];
        const inH = sbRuleFaceInHits[f];
        const outH = sbRuleFaceOutHits[f];
        sbRuleFaceInHits[f] = 0;
        sbRuleFaceOutHits[f] = 0;
        if (faceView && faceView[f] !== 0) continue;
        if (inH === nPairs) pushFaceTarget(P, sets, seenF, faceView, f, FACE_IN);
        else if (outH === nPairs) pushFaceTarget(P, sets, seenF, faceView, f, FACE_OUT);
      }
    }
    if (sets.length) {
      out.push({
        sets,
        info: {
          sbIdx: k,
          cell: sw.cell,
          t: sw.t,
          isVert: hasV && !hasH ? true : (hasH && !hasV ? false : null),
          feasCount: nPl,
          shadingElims,
        },
      });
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
  ['sbOneSidedAxis', findSbOneSidedAxis],
  ['sbForcedEndSide', findSbForcedEndSide],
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
  { id: 'sbOneSidedAxis', tier: 'Medium', weight: 12, switchbackOnly: true, label: 'a Switchback badge whose horizontal or vertical axis leaves no valid end-turn pair must run along the other axis', find: findSbOneSidedAxis },
  { id: 'sbEndCaps', tier: 'Medium', weight: 15, switchbackOnly: true, label: 'a fixed Switchback run has matching end-cap shades for U and opposite end-cap shades for Z (board edges count as Outside)', find: findSbEndCaps },
  { id: 'sbForcedEndSide', tier: 'Hard', weight: 16, switchbackOnly: true, label: 'when every reachable stop on one arm of a Switchback run bends the same way, the opposite arm’s bend direction is locked', find: findSbForcedEndSide },
  { id: 'sbReachIntersect', tier: 'Hard', weight: 28, switchbackOnly: true, label: 'tracing reachable Switchback segments together with Inside/Outside shading forces an edge or square shade', find: findSbReachIntersect },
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
    case 'sbOneSidedAxis':
      return `the ${lbl} at ${loc} cannot run ${axisWord(info.deadVert)}, so it runs ${axisWord(info.liveVert)}`;
    case 'sbEndCaps':
      return `the ${lbl} run through ${loc} shades its far end cap ${shadeWord(info.dstShade)}`;
    case 'sbForcedEndSide':
      return `the ${lbl} at ${loc} fixes its bend directions (${DIR_WORD[info.t1]}/${DIR_WORD[info.t2]})`;
    case 'sbReachIntersect': {
      const [k0, idx0, val0] = step.sets[0];
      if (k0 === 'f') return `the ${lbl} at ${loc} shades a square ${shadeWord(val0)}`;
      return `the ${lbl} at ${loc} ${val0 === E_ON ? 'draws' : 'crosses out'} ${edgeName(P, idx0)}`;
    }
    default:
      return null;
  }
}

/** Lazy explain-time diagnostic for `sbReachIntersect`: finds concrete walls, shading blockers, and wall-to-wall Z constraints. */
function diagnoseSbReach(P, st, sw) {
  const fr = Math.max(0, P.rows - 1), fc = Math.max(0, P.cols - 1), EXT = fr * fc;
  const e = st.e;
  const afv = (st.face && EXT > 0) ? getAutoFaceView(P, st) : null;
  const faceView = (afv && !afv.conflict && afv.face) ? afv.face : null;
  const axes = switchbackLiveAxes(P, e, sw);
  const pls = sw.placements;
  const piStart = axes === 2 ? sw.vCount : 0;
  const piEnd = axes === 1 ? sw.vCount : pls.length;

  let survCount = 0;
  let commonWallMask = 15; // bit d: every surviving placement reaches wall in direction d
  let edgeOnlyV = false, edgeOnlyH = false;
  let survV = false, survH = false;
  let commonT1 = -2, commonT2 = -2;
  const conflictFaceCounts = new Map();
  const anchorFaceCounts = new Map();

  for (let pi = piStart; pi < piEnd; pi++) {
    const pl = pls[pi];
    if (!switchbackPlacementFeasible(st, pl)) continue;
    if (pl.kind === 'V') edgeOnlyV = true; else edgeOnlyH = true;

    let c1 = !pl.groupAHasExt;
    let c2 = !pl.groupBHasExt;
    const c1Conf = [], c2Conf = [];
    if (faceView) {
      for (let i = 0; i < pl.groupAFaces.length; i++) {
        const f = pl.groupAFaces[i], fv = faceView[f];
        if (fv === FACE_OUT) { c1 = false; c1Conf.push(f); }
        else if (fv === FACE_IN) { c2 = false; c2Conf.push(f); }
      }
      for (let i = 0; i < pl.groupBFaces.length; i++) {
        const f = pl.groupBFaces[i], fv = faceView[f];
        if (fv === FACE_IN) { c1 = false; c1Conf.push(f); }
        else if (fv === FACE_OUT) { c2 = false; c2Conf.push(f); }
      }
    }
    if (!c1 && !c2) {
      for (const f of c1Conf) conflictFaceCounts.set(f, (conflictFaceCounts.get(f) || 0) + 1);
      for (const f of c2Conf) conflictFaceCounts.set(f, (conflictFaceCounts.get(f) || 0) + 1);
      continue;
    }
    // If only one coloring survived, record the known shaded squares that fixed its polarity
    if (c1 !== c2) {
      const fixList = c1 ? c2Conf : c1Conf;
      for (const f of fixList) anchorFaceCounts.set(f, (anchorFaceCounts.get(f) || 0) + 1);
    }
    survCount++;
    if (pl.kind === 'V') survV = true; else survH = true;
    const [f1a, f1b] = capFacesOf(P, pl.end1, pl.d1);
    const [f2a, f2b] = capFacesOf(P, pl.end2, pl.d2);
    let wMask = 0;
    if (f1a === EXT || f1b === EXT) wMask |= (1 << pl.d1);
    if (f2a === EXT || f2b === EXT) wMask |= (1 << pl.d2);
    commonWallMask &= wMask;

    if (commonT1 === -2) { commonT1 = pl.t1; commonT2 = pl.t2; }
    else {
      if (pl.t1 !== commonT1) commonT1 = -1;
      if (pl.t2 !== commonT2) commonT2 = -1;
    }
  }

  let wallDir = -1;
  if (survCount > 0 && commonWallMask) {
    for (let d = 0; d < 4; d++) if (commonWallMask & (1 << d)) { wallDir = d; break; }
  }
  const topFaces = (m) => [...m.entries()]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, 4)
    .map(([f]) => f);

  return {
    survCount, wallDir,
    conflictFaces: topFaces(conflictFaceCounts),
    anchorFaces: topFaces(anchorFaceCounts),
    axisKilledByShade: (edgeOnlyV && !survV) || (edgeOnlyH && !survH),
    deadVertByShade: edgeOnlyV && !survV,
    liveVert: survV && !survH ? true : (survH && !survV ? false : null),
    commonT1, commonT2,
  };
}

function explainSwitchbackStep(P, { rule, info, targets }, { cellName, describeMarks, roles, nudgeRoles, st }) {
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
    case 'sbOneSidedAxis': {
      // Compute diagnostic lazily at explain time
      const sw = P.switchback[info.sbIdx];
      const { m1, m2, p0, p1 } = st ? axisTurnMask(P, st, sw, info.deadVert) : { m1: 3, m2: 3, p0: 0, p1: 2 };
      const deadBit = info.deadVert ? 1 : 2;
      let why;
      if (m1 === 0 || m2 === 0) {
        why = `running ${axisWord(info.deadVert)} hits a dead end with no valid turning stop on one side`;
      } else if (info.t === 'S' && m1 === m2 && (m1 === 1 || m1 === 2)) {
        const side = m1 === 1 ? DIR_WORD[p0] : DIR_WORD[p1];
        why = `running ${axisWord(info.deadVert)} can only turn ${side} at both ends (forming a U instead of a Z)`;
      } else if (info.t === 'U' && ((m1 === 1 && m2 === 2) || (m1 === 2 && m2 === 1))) {
        why = `running ${axisWord(info.deadVert)} forces opposite turns at its two ends (forming a Z instead of a U)`;
      } else if (info.t === 'S' && (sw.droppedWallToWall & deadBit)) {
        why = `running ${axisWord(info.deadVert)} would force this Z to stretch wall to wall (both end caps Outside)`;
      } else {
        why = `no valid ${lbl} segment fits ${axisWord(info.deadVert)}`;
      }
      return {
        nudge: `Test whether the ${lbl} at ${loc} can still run ${axisWord(info.deadVert)}.`,
        text: `At the ${lbl} at ${loc}, ${why}, so the loop must run straight ${axisWord(info.liveVert)}: ${describeMarks(P, targets)}.`,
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
          nudge: `The ${lbl} run through ${loc} ends at the ${WALL_WORD[info.srcDir]} wall — check the shading past its other end.`,
          text: `This ${lbl} run through ${loc} reaches the ${WALL_WORD[info.srcDir]} wall (Outside), so ${sqWord} past its other end ${sameOpp}: ${describeMarks(P, targets)}.`,
          faces,
        };
      }
      const relPhrase = info.t === 'U'
        ? `must match (${dstCol})`
        : `must be the opposite shade (${dstCol})`;
      return {
        nudge: `Compare the shaded squares just past the two ends of the ${lbl} run through ${loc}.`,
        text: `The cap past the ${WALL_WORD[info.srcDir]} end of the ${lbl} run through ${loc} is ${srcCol}, so ${sqWord} past its other end ${relPhrase}: ${describeMarks(P, targets)}.`,
        faces,
      };
    }
    case 'sbForcedEndSide': {
      const sw = P.switchback[info.sbIdx];
      const { m1, m2 } = st ? axisTurnMask(P, st, sw, info.isVert) : { m1: 3, m2: 3 };
      const axisBit = info.isVert ? 1 : 2;
      if (roles) {
        roles.focus.push(info.end1, info.end2);
        nudgeRoles?.focus.push(info.end1, info.end2);
      }
      const arm1Word = info.isVert ? 'upper' : 'right';
      const arm2Word = info.isVert ? 'lower' : 'left';
      let why;
      if (m1 === 1 || m1 === 2) {
        why = `every reachable stop on the ${arm1Word} arm must turn ${DIR_WORD[info.t1]}, forcing the ${arm2Word} end to turn ${DIR_WORD[info.t2]}`;
      } else if (m2 === 1 || m2 === 2) {
        why = `every reachable stop on the ${arm2Word} arm must turn ${DIR_WORD[info.t2]}, forcing the ${arm1Word} end to turn ${DIR_WORD[info.t1]}`;
      } else if (info.t === 'S' && (sw.droppedWallToWall & axisBit)) {
        why = `the opposite bend pair would force this Z to stretch wall to wall (both end caps Outside), locking its bends to ${DIR_WORD[info.t1]} (${arm1Word}) and ${DIR_WORD[info.t2]} (${arm2Word})`;
      } else {
        why = `its two ends can only match by turning ${DIR_WORD[info.t1]} (${arm1Word}) and ${DIR_WORD[info.t2]} (${arm2Word})`;
      }
      return {
        nudge: `Check which way the two arms of the ${lbl} at ${loc} can turn.`,
        text: `For the ${lbl} at ${loc}, ${why}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'sbReachIntersect': {
      const sw = P.switchback[info.sbIdx];
      const diag = st ? diagnoseSbReach(P, st, sw) : null;
      const focusFaces = diag
        ? (diag.conflictFaces.length ? diag.conflictFaces : diag.anchorFaces)
        : [];
      const faces = focusFaces.length ? { focus: focusFaces, nudgeFocus: focusFaces } : null;
      const orientAdj = info.isVert === null ? '' : `${axisAdj(info.isVert)} `;
      const hasFace = targets.faceIn.length > 0 || targets.faceOut.length > 0;
      const hasDraw = targets.segOn.length > 0;
      const hasCross = targets.segOff.length > 0;
      const axisBit = info.isVert === null ? 3 : (info.isVert ? 1 : 2);

      let nudge;
      let text;
      if (diag && diag.axisKilledByShade && diag.liveVert !== null) {
        nudge = `Check how the highlighted shading affects the ${lbl} at ${loc} running ${axisWord(diag.deadVertByShade)}.`;
        text = `The highlighted shading blocks the ${lbl} at ${loc} from running ${axisWord(diag.deadVertByShade)}, forcing it ${axisWord(diag.liveVert)}: ${describeMarks(P, targets)}.`;
      } else if (diag && diag.wallDir >= 0 && hasFace && !hasDraw && !hasCross) {
        const capCol = targets.faceIn.length && !targets.faceOut.length
          ? 'Inside'
          : (targets.faceOut.length && !targets.faceIn.length ? 'Outside' : 'its shade');
        nudge = `Trace how the ${lbl} at ${loc} reaches the ${WALL_WORD[diag.wallDir]} wall and what that fixes on the far side.`;
        text = `The ${orientAdj}${lbl} at ${loc} reaches the ${WALL_WORD[diag.wallDir]} wall (Outside), fixing ${capCol} shading past its segment: ${describeMarks(P, targets)}.`;
      } else if (diag && diag.conflictFaces.length > 0) {
        nudge = `Combine the ${lbl} at ${loc} with the highlighted Inside/Outside shading.`;
        if (diag.wallDir >= 0) {
          text = `The highlighted shading and the ${WALL_WORD[diag.wallDir]} wall rule out every other stop for the ${orientAdj}${lbl} at ${loc}: ${describeMarks(P, targets)}.`;
        } else if (hasFace && !hasDraw && !hasCross) {
          text = `The highlighted shading fixes the side and end-cap parity of the ${orientAdj}${lbl} at ${loc}: ${describeMarks(P, targets)}.`;
        } else {
          text = `The highlighted shading rules out competing stops and bends for the ${orientAdj}${lbl} at ${loc}: ${describeMarks(P, targets)}.`;
        }
      } else if (info.t === 'S' && (sw.droppedWallToWall & axisBit) && hasCross && !hasDraw && !hasFace) {
        nudge = `Remember that a Z run through ${loc} cannot stretch from wall to wall.`;
        text = `A Z run through ${loc} cannot stretch wall to wall (both end caps Outside), so it must stop short: ${describeMarks(P, targets)}.`;
      } else if (diag && diag.wallDir >= 0) {
        nudge = `Trace the ${lbl} at ${loc} from the ${WALL_WORD[diag.wallDir]} wall to its other turning end.`;
        text = `The ${orientAdj}${lbl} at ${loc} reaches the ${WALL_WORD[diag.wallDir]} wall (Outside), fixing its remaining bends and shading: ${describeMarks(P, targets)}.`;
      } else if (diag && diag.anchorFaces.length > 0 && diag.commonT1 >= 0 && diag.commonT2 >= 0) {
        const bendPhrase = diag.commonT1 === diag.commonT2
          ? `${DIR_WORD[diag.commonT1]} at both ends`
          : `${DIR_WORD[diag.commonT1]} and ${DIR_WORD[diag.commonT2]}`;
        nudge = `Use the highlighted shading to trace how the ${orientAdj}${lbl} at ${loc} can bend.`;
        text = `With the highlighted shading, the ${orientAdj}${lbl} at ${loc} can only bend ${bendPhrase}: ${describeMarks(P, targets)}.`;
      } else if (diag && diag.anchorFaces.length > 0) {
        nudge = `Use the highlighted shading to check which stops stay valid for the ${lbl} at ${loc}.`;
        text = `With the highlighted shading, the ${orientAdj}${lbl} at ${loc} fixes its segment and side shading: ${describeMarks(P, targets)}.`;
      } else if (hasDraw && !hasCross && !hasFace) {
        nudge = `Check how far the ${lbl} at ${loc} must extend to find matching end turns.`;
        text = `Stopping earlier leaves no matching turn on the other arm of the ${orientAdj}${lbl} at ${loc}: ${describeMarks(P, targets)}.`;
      } else if (hasCross && !hasDraw && !hasFace) {
        nudge = `Check whether the marked edges leave matching end turns for the ${lbl} at ${loc}.`;
        text = `Taking those edges leaves no matching far-end turn for the ${orientAdj}${lbl} at ${loc}: ${describeMarks(P, targets)}.`;
      } else if (diag && diag.commonT1 >= 0 && diag.commonT2 >= 0) {
        const bendPhrase = diag.commonT1 === diag.commonT2
          ? `${DIR_WORD[diag.commonT1]} at both ends`
          : `${DIR_WORD[diag.commonT1]} and ${DIR_WORD[diag.commonT2]}`;
        nudge = `Check which bend directions leave matching end turns for the ${orientAdj}${lbl} at ${loc}.`;
        text = `The ${orientAdj}${lbl} at ${loc} can only bend ${bendPhrase}, locking these marks: ${describeMarks(P, targets)}.`;
      } else {
        nudge = `Check the valid end-turn stops and shading for the ${lbl} at ${loc}.`;
        text = `Matching end turns and Inside/Outside shading lock these marks for the ${orientAdj}${lbl} at ${loc}: ${describeMarks(P, targets)}.`;
      }
      return { nudge, text, faces };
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
