// Switchback human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { E_UNKNOWN, E_ON, E_OFF, OFF as CELL_OFF } from '../constants.js';
import { DIR_WORD, PERP_DIRS } from './_segment_rays.js';
import { switchbackPlacementFeasible, switchbackLiveAxes, inspectDrawnSwitchbackRun, firstUnsatisfiedSwitchback, hairpinPath, chicanePath } from './switchback.js';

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

function sbLabel(t) {
  return t === 'U' ? 'U' : 'Z';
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
 * Hard (weight 22): Single-clue placement reachability intersection for Switchback badges
 * when neither simpler end-turn rule nor one-sided axis fires (e.g. a run must extend past an
 * intermediate vertex where turning leaves no matching endpoint on the far arm, or all surviving
 * stops share a forced corridor edge).
 */
export function findSbReachIntersect(P, st) {
  if (!P.hasSwitchback) return [];
  const { switchback, numEdges } = P;
  const e = st.e;
  if (sbRuleOnHits.length < numEdges) {
    sbRuleOnHits = new Int16Array(numEdges);
    sbRuleOffHits = new Int16Array(numEdges);
  }
  const out = [];

  for (let k = 0; k < switchback.length; k++) {
    const sw = switchback[k];
    const axes = switchbackLiveAxes(P, e, sw);
    if (axes === 0) continue;
    const pls = sw.placements;
    const piStart = axes === 2 ? sw.vCount : 0;
    const piEnd = axes === 1 ? sw.vCount : pls.length;
    let nF = 0, hasV = false, hasH = false;
    for (let pi = piStart; pi < piEnd; pi++) {
      const pl = pls[pi];
      if (!switchbackPlacementFeasible(st, pl)) continue;
      nF++;
      if (pl.kind === 'V') hasV = true; else hasH = true;
      const on = pl.onEdges;
      for (let i = 0; i < on.length; i++) if (e[on[i]] === E_UNKNOWN) sbRuleOnHits[on[i]]++;
      const off = pl.offEdges;
      for (let i = 0; i < off.length; i++) if (e[off[i]] === E_UNKNOWN) sbRuleOffHits[off[i]]++;
    }
    if (nF === 0) continue;
    const watch = sw.watchEdges;

    const sets = [];
    for (let i = 0; i < watch.length; i++) {
      const x = watch[i];
      const onH = sbRuleOnHits[x];
      const offH = sbRuleOffHits[x];
      sbRuleOnHits[x] = 0;
      sbRuleOffHits[x] = 0;
      if (e[x] !== E_UNKNOWN) continue;
      if (onH === nF) sets.push(['e', x, E_ON]);
      else if (offH === nF) sets.push(['e', x, E_OFF]);
    }
    if (sets.length) {
      out.push({
        sets,
        info: {
          sbIdx: k, cell: sw.cell, t: sw.t,
          isVert: hasV && !hasH ? true : (hasH && !hasV ? false : null),
          feasCount: nF,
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
  { id: 'sbFarEndTurn', tier: 'Medium', weight: 9, switchbackOnly: true, label: 'once one end of a Switchback run turns 90°, the far end cannot turn the forbidden way and extends past blocked turns', find: findSbFarEndTurn },
  { id: 'sbOneSidedAxis', tier: 'Medium', weight: 12, switchbackOnly: true, label: 'a Switchback badge whose horizontal or vertical axis leaves no valid end-turn pair must run along the other axis', find: findSbOneSidedAxis },
  { id: 'sbForcedEndSide', tier: 'Hard', weight: 16, switchbackOnly: true, label: 'when every reachable stop on one arm of a Switchback run bends the same way, the opposite arm’s bend direction is locked', find: findSbForcedEndSide },
  { id: 'sbReachIntersect', tier: 'Hard', weight: 22, switchbackOnly: true, label: 'all reachable Switchback segments with matching end turns agree on a forced corridor or block', find: findSbReachIntersect },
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
    case 'sbFarEndTurn':
      return `the ${lbl} at ${loc} forces its far end at ${cellName(P, info.farEnd)} to ${info.mode === 'extend' ? `continue ${DIR_WORD[info.farDir]}` : `turn ${DIR_WORD[info.req]}`}`;
    case 'sbOneSidedAxis':
      return `the ${lbl} at ${loc} cannot run ${axisWord(info.deadVert)}, so it runs ${axisWord(info.liveVert)}`;
    case 'sbForcedEndSide':
      return `the ${lbl} at ${loc} fixes its bend directions (${DIR_WORD[info.t1]}/${DIR_WORD[info.t2]})`;
    case 'sbReachIntersect':
      return `the ${lbl} at ${loc} forces ${edgeName(P, step.sets[0][1])}`;
    default:
      return null;
  }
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
      let why;
      if (m1 === 0 || m2 === 0) {
        why = `running ${axisWord(info.deadVert)} hits a dead end with no valid turning stop on one side`;
      } else if (info.t === 'S' && m1 === m2 && (m1 === 1 || m1 === 2)) {
        const side = m1 === 1 ? DIR_WORD[p0] : DIR_WORD[p1];
        why = `running ${axisWord(info.deadVert)} can only turn ${side} at both ends (forming a U instead of a Z)`;
      } else if (info.t === 'U' && ((m1 === 1 && m2 === 2) || (m1 === 2 && m2 === 1))) {
        why = `running ${axisWord(info.deadVert)} forces opposite turns at its two ends (forming a Z instead of a U)`;
      } else {
        why = `no valid ${lbl} segment fits ${axisWord(info.deadVert)}`;
      }
      return {
        nudge: `Test whether the ${lbl} at ${loc} can still run ${axisWord(info.deadVert)}.`,
        text: `At the ${lbl} at ${loc}, ${why}, so the loop must run straight ${axisWord(info.liveVert)}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'sbForcedEndSide': {
      const sw = P.switchback[info.sbIdx];
      const { m1, m2 } = st ? axisTurnMask(P, st, sw, info.isVert) : { m1: 3, m2: 3 };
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
      } else {
        why = `its two ends can only match by turning ${DIR_WORD[info.t1]} (${arm1Word}) and ${DIR_WORD[info.t2]} (${arm2Word})`;
      }
      return {
        nudge: `Check which way the two arms of the ${lbl} at ${loc} can turn.`,
        text: `For the ${lbl} at ${loc}, ${why}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'sbReachIntersect': {
      const axisPhrase = info.isVert === null ? '' : ` running ${axisWord(info.isVert)}`;
      const hasDraw = targets.segOn.length > 0;
      const hasCross = targets.segOff.length > 0;
      const why = hasDraw && !hasCross
        ? `every reachable ${lbl} segment${axisPhrase} must pass through those edges to find matching end turns`
        : (hasCross && !hasDraw
          ? `turning or extending onto those edges leaves no matching far-end turn for the ${lbl}${axisPhrase}`
          : `only matching end-turn stops keep the ${lbl}${axisPhrase} valid`);
      return {
        nudge: `Check all reachable end-turn stops for the ${lbl} at ${loc}.`,
        text: `At the ${lbl} at ${loc}, ${why}: ${describeMarks(P, targets)}.`,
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
    const r = S * 0.305;
    const sw = (S * 0.055).toFixed(2);
    const pathU = hairpinPath(r);
    const pathS = chicanePath(r);
    for (const cl of P.switchback) {
      const cx = vx(cl.c), cy = vy(cl.r);
      const stroke = cl.t === 'U' ? '#3730a3' : '#b45309';
      const d = cl.t === 'U' ? pathU : pathS;
      g += `<g transform="translate(${cx.toFixed(1)},${cy.toFixed(1)}) rotate(-45)">`;
      g += `<circle r="${r.toFixed(2)}" fill="#ffffff" stroke="${stroke}" stroke-width="2"/>`;
      g += `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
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
