// Geradeweg human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { E_UNKNOWN, E_ON, E_OFF } from '../constants.js';
import {
  DIR_WORD, PERP_DIRS,
  drawnArmLen, twoArmPlacementFeasible,
  propagateTwoArmClue, intersectTwoArmClue, classifyTwoArmMoves, legFailureReason, legFitsFast, formatChainEdgeSets,
  findTwoArmPair, describeTwoArmPairForced, findTwoArmEndConflict,
  collectTwoArmLayouts, formatTwoArmLayouts,
} from './_segment_rays_rules.js';
import { firstUnsatisfiedGerade, hasValidGeradePlacement } from './geradeweg.js';

/** Exact solver propagator for Geradeweg clue index `k` (called from `js/logic.js` `propagate()`). */
export function propagateGeradeClue(P, st, k, setEdge) {
  return propagateTwoArmClue(P, st, P.geradeweg[k], setEdge);
}

// ------------------------------------------------------------ Direct loop satisfaction checks


/** Return first Geradeweg clue index left unsatisfied if `closingEdge` closes the loop now, or -1. */
export function firstUnsatisfiedGeradeOnClose(P, st, closingEdge) {
  if (!P.hasGeradeweg) return -1;
  const prev = st.e[closingEdge];
  st.e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedGerade(P, st.e);
  st.e[closingEdge] = prev;
  return bad;
}

/** Contradiction check for `js/imagine.js` lookahead. */
export function geradeContradiction(P, st) {
  if (!P.hasGeradeweg) return null;
  for (let k = 0; k < P.geradeweg.length; k++) {
    const g = P.geradeweg[k];
    if (!hasValidGeradePlacement(st, g)) return { kind: 'geradeweg', gwIdx: k, cell: g.cell, n: g.n };
  }
  return null;
}

// ------------------------------------------------------------ Human-style Geradeweg rules

function gwLegFits(P, st, g, d, len) {
  const atCell = P.geradeAtCell, gw = P.geradeweg, gn = g.n;
  return legFitsFast(P, st, g.rayE, g.rayV, d, len, (u) => {
    const k2 = atCell[u];
    return k2 >= 0 && gw[k2].n !== gn;
  });
}

function gwLegFail(P, st, g, d, len) {
  return legFailureReason(P, st, g.rayE, g.rayV, d, len, (u) => {
    const k2 = P.geradeAtCell[u];
    return (k2 >= 0 && P.geradeweg[k2].n !== g.n)
      ? { why: 'diffClue', hit: u, otherN: P.geradeweg[k2].n }
      : null;
  });
}

/**
 * Beginner: a `1` clue must always turn 90° (never straight through).
 *   - If one direction `d` on an axis is blocked (border/X), the opposite direction `d^2` must go ON (length 1) and cap at step 1.
 *   - If one direction `d` is already ON, its opposite `d^2` must be OFF and cap at step 1 must be OFF.
 */
export function findGeradeOneWall(P, st) {
  if (!P.hasGeradeweg) return [];
  const { ed, geradeweg } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < geradeweg.length; k++) {
    const g = geradeweg[k];
    if (g.n !== 1) continue;
    const c4 = g.cell * 4;
    const sets = [];
    const dirs = [];
    const pushUnique = (x, val) => {
      if (x < 0 || e[x] !== E_UNKNOWN) return;
      for (let i = 0; i < sets.length; i++) if (sets[i][1] === x) return;
      sets.push(['e', x, val]);
    };

    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      const opp = ed[c4 + (d ^ 2)];
      if (x >= 0 && e[x] === E_ON) {
        if ((opp < 0 || e[opp] !== E_ON) && g.rayE[d].length >= 1 && (g.rayE[d].length < 2 || e[g.rayE[d][1]] !== E_ON)) {
          const before = sets.length;
          if (opp >= 0) pushUnique(opp, E_OFF);
          if (g.rayE[d].length > 1) pushUnique(g.rayE[d][1], E_OFF);
          if (sets.length > before) dirs.push(d);
        }
      } else if ((x < 0 || e[x] === E_OFF) && opp >= 0 && e[opp] !== E_OFF) {
        const oppDir = d ^ 2;
        if (gwLegFits(P, st, g, oppDir, 1)) {
          const before = sets.length;
          pushUnique(opp, E_ON);
          if (g.rayE[oppDir].length > 1) pushUnique(g.rayE[oppDir][1], E_OFF);
          if (sets.length > before) dirs.push(oppDir);
        }
      }
    }
    if (sets.length) {
      out.push({ sets, info: { gwIdx: k, cell: g.cell, n: 1, dirs } });
    }
  }
  return out;
}

/** Beginner: adjacent Geradeweg clues with different numbers cannot connect directly. */
export function findGeradeDiffAdj(P, st) {
  if (!P.hasGeradeweg) return [];
  const { ed, nb, geradeweg, geradeAtCell } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < geradeweg.length; k++) {
    const g = geradeweg[k];
    for (const d of [1, 2]) {
      const x = ed[g.cell * 4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      const u = nb[g.cell * 4 + d];
      const k2 = geradeAtCell[u];
      if (k2 >= 0 && geradeweg[k2].n !== g.n) {
        out.push({ sets: [['e', x, E_OFF]], info: { gwIdx: k, cell: g.cell, otherCell: u, n: g.n, otherN: geradeweg[k2].n, edge: x } });
      }
    }
  }
  return out;
}

/** Beginner: clue `n >= 2` known to turn extends each drawn arm to exact length `n` and caps at `n`. */
export function findGeradeTurnExtend(P, st) {
  if (!P.hasGeradeweg) return [];
  const { ed, geradeweg } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < geradeweg.length; k++) {
    const g = geradeweg[k];
    if (g.n < 2) continue;
    const c4 = g.cell * 4;
    const sets = [];
    const dirs = [];
    const pushUnique = (x, val) => {
      if (x < 0 || e[x] !== E_UNKNOWN) return;
      for (let i = 0; i < sets.length; i++) if (sets[i][1] === x) return;
      sets.push(['e', x, val]);
    };

    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0 || e[x] !== E_ON) continue;
      const opp = ed[c4 + (d ^ 2)];
      const oppBlocked = opp < 0 || e[opp] === E_OFF;
      const p0 = ed[c4 + PERP_DIRS[d][0]], p1 = ed[c4 + PERP_DIRS[d][1]];
      const hasPerpOn = (p0 >= 0 && e[p0] === E_ON) || (p1 >= 0 && e[p1] === E_ON);
      if (oppBlocked || hasPerpOn) {
        if (opp >= 0 && e[opp] === E_ON) continue;
        if (!gwLegFits(P, st, g, d, g.n)) continue;
        const re = g.rayE[d];
        const before = sets.length;
        if (opp >= 0) pushUnique(opp, E_OFF);
        for (let s = 0; s < g.n; s++) pushUnique(re[s], E_ON);
        if (g.n < re.length) pushUnique(re[g.n], E_OFF);
        if (sets.length > before) dirs.push(d);
      }
    }
    if (sets.length) {
      out.push({ sets, info: { gwIdx: k, cell: g.cell, n: g.n, dirs } });
    }
  }
  return out;
}

/**
 * Beginner: clue `n >= 2` known to go straight along an axis spans remaining required segments
 * when one side's max reach is `< n`, or caps an end once its exact length is pinned.
 */
export function findGeradeStraightSpan(P, st) {
  if (!P.hasGeradeweg) return [];
  const { ed, nb, geradeweg } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < geradeweg.length; k++) {
    const g = geradeweg[k];
    if (g.n < 2) continue;
    const c4 = g.cell * 4;
    const u = ed[c4], r = ed[c4 + 1], dn = ed[c4 + 2], l = ed[c4 + 3];
    const vStraight = (u >= 0 && dn >= 0) && ((e[u] === E_ON && e[dn] === E_ON)
      || ((r < 0 || e[r] === E_OFF) && (l < 0 || e[l] === E_OFF)));
    const hStraight = (r >= 0 && l >= 0) && ((e[r] === E_ON && e[l] === E_ON)
      || ((u < 0 || e[u] === E_OFF) && (dn < 0 || e[dn] === E_OFF)));
    for (let ai = 0; ai < 2; ai++) {
      if (ai === 0 ? !vStraight : !hStraight) continue;
      const d1 = ai === 0 ? 0 : 1;
      const d2 = ai === 0 ? 2 : 3;
      const axisKind = ai === 0 ? 'V' : 'H';
      let minL1 = 999, maxL1 = 0, minL2 = 999, maxL2 = 0, cnt = 0;
      for (let pi = 0; pi < g.placements.length; pi++) {
        const pl = g.placements[pi];
        if (pl.kind !== axisKind || !twoArmPlacementFeasible(st, pl)) continue;
        cnt++;
        if (pl.len1 < minL1) minL1 = pl.len1;
        if (pl.len1 > maxL1) maxL1 = pl.len1;
        if (pl.len2 < minL2) minL2 = pl.len2;
        if (pl.len2 > maxL2) maxL2 = pl.len2;
      }
      if (cnt === 0) continue;

      const sets = [];
      const pushUnique = (x, val) => {
        if (x < 0 || e[x] !== E_UNKNOWN) return;
        for (let i = 0; i < sets.length; i++) if (sets[i][1] === x) return;
        sets.push(['e', x, val]);
      };
      const l1 = drawnArmLen(ed, nb, e, g.cell, d1);
      const l2 = drawnArmLen(ed, nb, e, g.cell, d2);
      pushUnique(ed[c4 + d1], E_ON);
      pushUnique(ed[c4 + d2], E_ON);
      for (let s = 0; s < minL1; s++) pushUnique(g.rayE[d1][s], E_ON);
      if ((minL1 === maxL1 || l1 === maxL1) && maxL1 < g.rayE[d1].length) pushUnique(g.rayE[d1][maxL1], E_OFF);
      for (let s = 0; s < minL2; s++) pushUnique(g.rayE[d2][s], E_ON);
      if ((minL2 === maxL2 || l2 === maxL2) && maxL2 < g.rayE[d2].length) pushUnique(g.rayE[d2][maxL2], E_OFF);
      if (l1 >= 1 && l2 >= 1 && l1 + l2 === g.n) {
        if (l1 < g.rayE[d1].length) pushUnique(g.rayE[d1][l1], E_OFF);
        if (l2 < g.rayE[d2].length) pushUnique(g.rayE[d2][l2], E_OFF);
      }
      if (sets.length) {
        out.push({ sets, info: { gwIdx: k, cell: g.cell, n: g.n, axis: axisKind === 'V' ? 'v' : 'h' } });
      }
    }
  }
  return out;
}

/**
 * Beginner (single-axis only): direction `d` from clue `n` has no room for a length-`n` arm
 * AND the clue cannot go straight along `d`'s axis -> cross out `rayE[d][0]`.
 */
export function findGeradeNoRoom(P, st, opts = null) {
  if (!P.hasGeradeweg) return [];
  const { ed, geradeweg } = P;
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const out = [];
  for (let k = 0; k < geradeweg.length; k++) {
    const g = geradeweg[k];
    const c4 = g.cell * 4;
    const e0 = ed[c4], e1 = ed[c4 + 1], e2 = ed[c4 + 2], e3 = ed[c4 + 3];
    const hasUnkV = (e0 >= 0 && e[e0] === E_UNKNOWN) || (e2 >= 0 && e[e2] === E_UNKNOWN);
    const hasUnkH = (e1 >= 0 && e[e1] === E_UNKNOWN) || (e3 >= 0 && e[e3] === E_UNKNOWN);
    if (!hasUnkV && !hasUnkH) continue;
    let canStraightV = !hasUnkV, canStraightH = !hasUnkH;
    if (g.n >= 2) {
      for (let pi = 0; pi < g.placements.length; pi++) {
        const pl = g.placements[pi];
        if (pl.kind === 'V' && !canStraightV && twoArmPlacementFeasible(st, pl)) canStraightV = true;
        else if (pl.kind === 'H' && !canStraightH && twoArmPlacementFeasible(st, pl)) canStraightH = true;
        if (canStraightV && canStraightH) break;
      }
    }
    if (canStraightV && canStraightH) continue;
    const sets = [];
    const blockedDirs = [];
    const reasons = [];
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      const canStraight = (d & 1) === 0 ? canStraightV : canStraightH;
      if (canStraight) continue;
      if (fast) {
        if (!gwLegFits(P, st, g, d, g.n)) {
          sets.push(['e', x, E_OFF]);
          blockedDirs.push(d);
        }
      } else {
        const fail = gwLegFail(P, st, g, d, g.n);
        if (fail) {
          sets.push(['e', x, E_OFF]);
          blockedDirs.push(d);
          reasons.push({ dir: d, ...fail });
        }
      }
    }
    if (sets.length) {
      out.push({ sets, info: { gwIdx: k, cell: g.cell, n: g.n, blockedDirs, reasons } });
    }
  }
  return out;
}

function scanGeradeAll(P, st, opts) {
  const sc = opts && opts.stepCache;
  if (sc && sc.geradeScan) return sc.geradeScan;
  const rows = [];
  for (let k = 0; k < P.geradeweg.length; k++) {
    const g = P.geradeweg[k];
    const res = intersectTwoArmClue(P, st, g);
    if (res.count === 0 || !res.sets.length) continue;
    const mv = classifyTwoArmMoves(P, st, g, res.sets);
    rows.push({ k, g, ...res, mv });
  }
  if (sc) sc.geradeScan = rows;
  return rows;
}

function findGeradeByKind(P, st, kind, opts) {
  if (!P.hasGeradeweg) return [];
  const fast = Boolean(opts && opts.fast);
  const rows = scanGeradeAll(P, st, opts);
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const { k, g, count, hasH, hasV, hasC, sets, mv } = rows[i];
    if (kind === 'mustStraight') {
      if (!hasC && (hasH || hasV)) {
        out.push({ sets, info: { gwIdx: k, cell: g.cell, n: g.n, axis: hasV ? 'v' : 'h', fromOneArm: mv.cntOn === 1, count } });
      }
    } else if (kind === 'mustTurn') {
      if (hasC && !hasH && !hasV) {
        out.push({ sets, info: { gwIdx: k, cell: g.cell, n: g.n, fromOneArm: mv.cntOn === 1, count } });
      }
    } else if (kind === 'sharedExit') {
      if (hasC && (hasH || hasV) && mv.incOnDirs.length > 0) {
        out.push({ sets, info: { gwIdx: k, cell: g.cell, n: g.n, dirs: mv.incOnDirs, count } });
      }
    } else {
      const layouts = !fast && count <= 4 ? collectTwoArmLayouts(st, g.placements, 4) : null;
      out.push({ sets, info: { gwIdx: k, cell: g.cell, n: g.n, count, layouts, hasH, hasV, hasC } });
    }
  }
  return out;
}

/** Medium (weight 9): turning 90° cannot fit length n on both arms, so the loop must go straight. */
export function findGeradeMustStraight(P, st, opts) { return findGeradeByKind(P, st, 'mustStraight', opts); }

/** Medium (weight 10): neither straight axis can fit exact length n, so the loop must turn 90°. */
export function findGeradeMustTurn(P, st, opts) { return findGeradeByKind(P, st, 'mustTurn', opts); }

/** Medium (weight 12): both surviving straight and corner layouts require the same exit. */
export function findGeradeSharedExit(P, st, opts) { return findGeradeByKind(P, st, 'sharedExit', opts); }

/**
 * Medium (weight 13): two orthogonally adjacent Geradeweg 2s cannot both go straight along their
 * shared axis (that would make a length-3+ segment). If neither can exit toward one perpendicular
 * side, at least one must turn toward the other side for length 2, blocking the parallel edge 1 step away.
 */
export function findGeradeAdj2Wall(P, st) {
  if (!P.hasGeradeweg || P.geradeweg.length < 2) return [];
  const { ed, nb, geradeweg, geradeAtCell } = P;
  const e = st.e;
  const out = [];
  const seen = new Set();
  const hasDirPlacement = (g, dir) => {
    const pls = g.placements;
    for (let i = 0; i < pls.length; i++) {
      const pl = pls[i];
      if ((pl.d1 === dir || pl.d2 === dir) && twoArmPlacementFeasible(st, pl)) return true;
    }
    return false;
  };
  for (let k = 0; k < geradeweg.length; k++) {
    const g1 = geradeweg[k];
    if (g1.n !== 2) continue;
    for (let ai = 0; ai < 2; ai++) {
      const axisDir = ai === 0 ? 1 : 2; // R (horizontal pair) or D (vertical pair)
      const x12 = ed[g1.cell * 4 + axisDir];
      if (x12 < 0) continue;
      const u2 = nb[g1.cell * 4 + axisDir];
      const k2 = geradeAtCell[u2];
      if (k2 < 0 || geradeweg[k2].n !== 2) continue;
      const g2 = geradeweg[k2];
      const p0 = axisDir === 1 ? 0 : 1;
      const p1 = axisDir === 1 ? 2 : 3;
      for (let pi = 0; pi < 2; pi++) {
        const dSide = pi === 0 ? p0 : p1;
        const dOpp = pi === 0 ? p1 : p0;
        const e1s = ed[g1.cell * 4 + dSide];
        const e2s = ed[g2.cell * 4 + dSide];
        if (e1s < 0 || e2s < 0) continue;
        const n1 = nb[g1.cell * 4 + dSide];
        const n2 = nb[g2.cell * 4 + dSide];
        const parEdge = ed[n1 * 4 + axisDir];
        if (parEdge < 0 || nb[n1 * 4 + axisDir] !== n2 || e[parEdge] !== E_UNKNOWN) continue;
        if (seen.has(parEdge)) continue;
        if (hasDirPlacement(g1, dOpp) || hasDirPlacement(g2, dOpp)) continue;
        seen.add(parEdge);
        out.push({
          sets: [['e', parEdge, E_OFF]],
          info: {
            gwIdx: k,
            cell: g1.cell,
            otherCell: g2.cell,
            n: 2,
            edge: parEdge,
            axis: axisDir === 1 ? 'h' : 'v',
            sideDir: dSide,
            oppDir: dOpp,
          },
        });
      }
    }
  }
  return out;
}

/** Medium (weight 14): fallback when all remaining valid layouts of clue `g` agree on a forced segment or X. */
export function findGeradePlacements(P, st, opts) { return findGeradeByKind(P, st, 'fallback', opts); }

/**
 * Medium (weight 15): drawing an edge `x` in a Geradeweg clue's watch neighborhood completes
 * degree 2 at a degree-1 endpoint (crossing out its remaining open exits), leaving that single
 * Geradeweg clue with zero valid length-n layouts -> cross out `x`.
 */
export function findGeradeEndConflict(P, st, opts = null) {
  if (!P.hasGeradeweg) return [];
  const raw = findTwoArmEndConflict(P, st, P.geradeweg, opts);
  for (let i = 0; i < raw.length; i++) {
    const inf = raw[i].info;
    raw[i].info = {
      gwIdx: inf.clueIdx,
      cell: inf.cell,
      n: inf.clue.n,
      edge: inf.edge,
      closedVerts: inf.closedVerts,
      closedOff: inf.closedOff,
    };
  }
  return raw;
}

export function findGeradePair(P, st, opts) {
  if (!P.hasGeradeweg) return [];
  const pairOpts = opts ? { ...opts, includeWatchEdges: true } : { includeWatchEdges: true };
  return findTwoArmPair(P, st, P.geradeweg, P._egwOff, P._egwData, pairOpts);
}

/** Easy Geradeweg step helper for `js/imagine.js` lookahead chains. */
export function findEasyGeradeStep(P, st, tryEmit) {
  for (const h of findGeradeOneWall(P, st)) {
    const step = tryEmit('geradeOneWall', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findGeradeDiffAdj(P, st)) {
    const step = tryEmit('geradeDiffAdj', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findGeradeTurnExtend(P, st)) {
    const step = tryEmit('geradeTurnExtend', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findGeradeStraightSpan(P, st)) {
    const step = tryEmit('geradeStraightSpan', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findGeradeNoRoom(P, st, { fast: true })) {
    const step = tryEmit('geradeNoRoom', h.sets, h.info);
    if (step) return step;
  }
  return null;
}

/** Medium Geradeweg step helper for `js/imagine.js` lookahead chains. */
export function findMediumGeradeStep(P, st, tryEmit) {
  const opts = { fast: true, stepCache: Object.create(null) };
  for (const [id, fn] of [
    ['geradeMustStraight', findGeradeMustStraight],
    ['geradeMustTurn', findGeradeMustTurn],
    ['geradeSharedExit', findGeradeSharedExit],
    ['geradeAdj2Wall', findGeradeAdj2Wall],
    ['geradePlacements', findGeradePlacements],
    ['geradeEndConflict', findGeradeEndConflict],
  ]) {
    for (const h of fn(P, st, opts)) {
      const step = tryEmit(id, h.sets, h.info);
      if (step) return step;
    }
  }
  return null;
}

const GERADEWEG_RULES = [
  {
    id: 'geradeOneWall',
    tier: 'Beginner',
    weight: 3,
    find: findGeradeOneWall,
    label: 'a Geradeweg 1 must always turn 90°, so blocking one side forces a length-1 arm the opposite way and caps it',
  },
  {
    id: 'geradeDiffAdj',
    tier: 'Beginner',
    weight: 4,
    find: findGeradeDiffAdj,
    label: 'two orthogonally adjacent Geradeweg clues with different numbers cannot connect directly',
  },
  {
    id: 'geradeTurnExtend',
    tier: 'Beginner',
    weight: 4,
    find: findGeradeTurnExtend,
    label: 'a Geradeweg clue turning 90° extends each active arm to exact length n and turns at step n',
  },
  {
    id: 'geradeStraightSpan',
    tier: 'Beginner',
    weight: 5,
    find: findGeradeStraightSpan,
    label: 'a Geradeweg clue going straight along an axis pins the forced overlap or cap of its length-n run',
  },
  {
    id: 'geradeNoRoom',
    tier: 'Beginner',
    weight: 5,
    find: findGeradeNoRoom,
    label: 'a Geradeweg clue that cannot go straight along an axis blocks any exit on that axis without room for length n',
  },
  {
    id: 'geradeMustStraight',
    tier: 'Medium',
    weight: 9,
    find: findGeradeMustStraight,
    label: 'turning 90° at a Geradeweg clue cannot fit length n on both arms, forcing it to go straight',
  },
  {
    id: 'geradeMustTurn',
    tier: 'Medium',
    weight: 10,
    find: findGeradeMustTurn,
    label: 'neither straight axis can fit exact length n through a Geradeweg clue, forcing a 90° turn',
  },
  {
    id: 'geradeSharedExit',
    tier: 'Medium',
    weight: 12,
    find: findGeradeSharedExit,
    label: 'every surviving straight and 90°-turn layout for a Geradeweg clue shares a forced exit',
  },
  {
    id: 'geradeAdj2Wall',
    tier: 'Medium',
    weight: 13,
    find: findGeradeAdj2Wall,
    label: 'two orthogonally adjacent Geradeweg 2s cannot both go straight along their shared line, so when neither can exit one side, the parallel edge 1 step away on the other side is blocked',
  },
  {
    id: 'geradePlacements',
    tier: 'Medium',
    weight: 14,
    find: findGeradePlacements,
    label: 'every remaining valid straight or corner length-n layout for a Geradeweg clue agrees on a forced edge',
  },
  {
    id: 'geradeEndConflict',
    tier: 'Hard',
    weight: 27,
    find: findGeradeEndConflict,
    label: 'drawing an edge near a Geradeweg clue closes a degree-1 endpoint and leaves that clue with no valid length-n layout',
  },
  {
    id: 'geradePair',
    tier: 'Hard',
    weight: 42,
    find: findGeradePair,
    label: 'two neighboring Geradeweg clues interact: choosing or ruling out an exit on one forces straight segments that leave its neighbor with no valid length-n fit',
  },
];

// ------------------------------------------------------------ Explanations & chain prose

function describeGeradeChainStep(P, s, { cellName, edgeName, joinList }) {
  const { rule, info, sets } = s;
  if (!rule.startsWith('gerade')) return null;
  const loc = cellName(P, info.cell);
  const act = formatChainEdgeSets(P, sets, edgeName, joinList);
  switch (rule) {
    case 'geradeOneWall':
      return `Geradeweg 1 at ${loc} must turn, so it ${act}`;
    case 'geradeDiffAdj':
      return `mismatched Geradeweg clues ${info.n} at ${loc} and ${info.otherN} at ${cellName(P, info.otherCell)} block ${edgeName(P, info.edge)}`;
    case 'geradeTurnExtend': {
      const ds = (info.dirs || []).map((d) => DIR_WORD[d]).join(' and ');
      return `Geradeweg ${info.n} turning at ${loc} runs ${info.n} straight ${ds} and turns (${act})`.replace(/\s+/g, ' ');
    }
    case 'geradeStraightSpan':
      return `Geradeweg ${info.n} going straight ${info.axis === 'v' ? 'vertically' : 'horizontally'} at ${loc} ${act}`;
    case 'geradeNoRoom':
      return `Geradeweg ${info.n} at ${loc} has no room for length ${info.n} ${info.blockedDirs.map((d) => DIR_WORD[d]).join(' or ')} (${act})`;
    case 'geradeMustStraight':
      return `Geradeweg ${info.n} at ${loc} cannot turn with two length-${info.n} arms, so it goes straight (${act})`;
    case 'geradeMustTurn':
      return info.n === 1
        ? `Geradeweg 1 at ${loc} must turn (${act})`
        : `Geradeweg ${info.n} at ${loc} cannot fit a straight length-${info.n} segment, so it must turn (${act})`;
    case 'geradeSharedExit':
      return `both straight and corner layouts for Geradeweg ${info.n} at ${loc} require leaving ${(info.dirs || []).map((d) => DIR_WORD[d]).join(' and ')} (${act})`;
    case 'geradeAdj2Wall':
      return `adjacent Geradeweg 2s at ${loc} and ${cellName(P, info.otherCell)} cannot both go straight, so one must turn ${DIR_WORD[info.sideDir]} (${act})`;
    case 'geradePlacements':
      return `every remaining length-${info.n} layout for Geradeweg ${info.n} at ${loc} ${act}`;
    case 'geradeEndConflict':
      return `drawing ${edgeName(P, info.edge)} closes ${joinList((info.closedVerts || []).map((v) => cellName(P, v)))} and leaves Geradeweg ${info.n} at ${loc} with no valid layout (${act})`;
    case 'geradePair':
      return `Geradeweg ${info.clueA.n} at ${loc} and neighboring Geradeweg ${info.clueB.n} at ${cellName(P, info.otherCell)} force an edge (${act})`;
    default:
      return null;
  }
}

function explainGeradeStep(P, { rule, info, targets }, { cellName, edgeName, describeMarks, joinList, roles, nudgeRoles }) {
  if (!rule.startsWith('gerade')) return null;
  if (roles && info.cell !== undefined) {
    roles.clue.push(info.cell);
    nudgeRoles?.clue.push(info.cell);
    if (info.otherCell !== undefined) {
      if (rule === 'geradePair') {
        roles.problem.push(info.otherCell);
        nudgeRoles?.focus.push(info.otherCell);
      } else {
        roles.clue.push(info.otherCell);
        nudgeRoles?.clue.push(info.otherCell);
      }
    }
  }
  const loc = cellName(P, info.cell);
  switch (rule) {
    case 'geradeOneWall':
      return {
        nudge: `Look at the Geradeweg 1 at ${loc} — a 1 must always turn 90°.`,
        text: `A Geradeweg 1 cannot go straight through ${loc}, so it must turn with two length-1 arms: ${describeMarks(P, targets)}.`,
      };
    case 'geradeDiffAdj': {
      const other = cellName(P, info.otherCell);
      return {
        nudge: `Look at the neighboring Geradeweg squares at ${loc} and ${other}.`,
        text: `The Geradeweg ${info.n} at ${loc} and ${info.otherN} at ${other} require different straight-segment lengths, so they cannot share a segment: ${describeMarks(P, targets)}.`,
      };
    }
    case 'geradeTurnExtend':
      return {
        nudge: `Look at the Geradeweg ${info.n} at ${loc} — it turns here.`,
        text: `Because the loop turns at the Geradeweg ${info.n} at ${loc}, each arm leaving it must run straight for exactly ${info.n} segments and then turn: ${describeMarks(P, targets)}.`,
      };
    case 'geradeStraightSpan': {
      const ax = info.axis === 'v' ? 'vertically' : 'horizontally';
      return {
        nudge: `Look at the Geradeweg ${info.n} at ${loc} — check how far its straight run can reach on each side.`,
        text: `The Geradeweg ${info.n} at ${loc} runs straight ${ax} with total length ${info.n}, which pins down these segments: ${describeMarks(P, targets)}.`,
      };
    }
    case 'geradeNoRoom': {
      const fmtFail = (r) => {
        const dir = DIR_WORD[r.dir];
        switch (r.why) {
          case 'endDead':
            return `going ${dir} lands at ${cellName(P, r.end)} with no way to turn 90°`;
          case 'endFull':
            return `going ${dir} runs into an existing corner at ${cellName(P, r.end)}`;
          case 'overshoot':
            return `going ${dir} would continue past ${cellName(P, r.end)} (longer than ${info.n})`;
          case 'perpLine':
            return `going ${dir} hits an existing line at ${cellName(P, r.hit)} before length ${info.n}`;
          case 'diffClue':
            return `going ${dir} runs into the Geradeweg ${r.otherN} at ${cellName(P, r.hit)}`;
          default:
            return `there aren't ${info.n} open segments going ${dir}`;
        }
      };
      const reasons = info.reasons && info.reasons.length
        ? info.reasons
        : info.blockedDirs.map((d) => ({ dir: d, why: 'wall' }));
      const detail = reasons.map(fmtFail).join(', and ');
      if (info.n === 1) {
        return {
          nudge: `Look at the Geradeweg 1 at ${loc} — check which neighbor lets it turn 90° after 1 segment.`,
          text: `A Geradeweg 1 at ${loc} must turn after 1 segment, and ${detail}: ${describeMarks(P, targets)}.`,
        };
      }
      const axes = new Set(reasons.map((r) => (r.dir & 1)));
      const axisText = axes.size === 2 ? 'straight horizontally or vertically'
        : axes.has(1) ? 'straight horizontally' : 'straight vertically';
      return {
        nudge: `Look at the Geradeweg ${info.n} at ${loc} — check which directions can fit a length-${info.n} segment.`,
        text: `The Geradeweg ${info.n} at ${loc} cannot go ${axisText}, and ${detail}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'geradeMustStraight': {
      const ax = info.axis === 'v' ? 'vertically' : 'horizontally';
      return {
        nudge: `Look at the Geradeweg ${info.n} at ${loc} — check whether a 90° turn can fit two length-${info.n} arms.`,
        text: info.fromOneArm
          ? `Turning 90° at the Geradeweg ${info.n} at ${loc} cannot fit a perpendicular length-${info.n} arm, so the loop must continue straight ${ax}: ${describeMarks(P, targets)}.`
          : `The Geradeweg ${info.n} at ${loc} cannot turn 90° (no corner can fit two length-${info.n} arms), so it must run straight ${ax}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'geradeMustTurn':
      return {
        nudge: `Look at the Geradeweg ${info.n} at ${loc} — check whether a straight length-${info.n} run can still fit through it.`,
        text: `The Geradeweg ${info.n} at ${loc} cannot form a valid straight length-${info.n} segment on either axis, so it must turn 90° here: ${describeMarks(P, targets)}.`,
      };
    case 'geradeSharedExit': {
      const ds = (info.dirs || []).map((d) => DIR_WORD[d]).join(' and ');
      return {
        nudge: `Look at the Geradeweg ${info.n} at ${loc} — compare the exits used if it goes straight vs. turns 90°.`,
        text: `Whether the Geradeweg ${info.n} at ${loc} goes straight or turns 90°, every valid length-${info.n} layout must leave ${ds}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'geradeAdj2Wall': {
      const other = cellName(P, info.otherCell);
      const ax = info.axis === 'h' ? 'horizontally' : 'vertically';
      const oppWord = DIR_WORD[info.oppDir];
      const sideWord = DIR_WORD[info.sideDir];
      return {
        nudge: `Look at the adjacent Geradeweg 2s at ${loc} and ${other} — they cannot both go straight ${ax}.`,
        text: `The adjacent Geradeweg 2s at ${loc} and ${other} cannot both run straight ${ax} (that would make a length-3 segment), and neither can exit ${oppWord} — so at least one must turn ${sideWord} for length 2, blocking ${edgeName(P, info.edge)}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'geradePlacements': {
      const desc = formatTwoArmLayouts(info.layouts, { sameArmLen: true });
      const modes = [];
      if (info.hasH) modes.push('horizontal straight');
      if (info.hasV) modes.push('vertical straight');
      if (info.hasC) modes.push('90° turn');
      const modePhrase = modes.length ? ` (${modes.join(' or ')})` : '';
      const lead = desc && info.count === 1
        ? `Only one length-${info.n} fit remains for Geradeweg ${info.n} at ${loc} (${desc})`
        : desc
          ? `Only ${info.count} length-${info.n} fits remain for Geradeweg ${info.n} at ${loc} (${desc}), forcing`
          : `Across the ${info.count} remaining length-${info.n} fits${modePhrase} for Geradeweg ${info.n} at ${loc}, the shared length-${info.n} span forces`;
      return {
        nudge: `Look at the Geradeweg ${info.n} at ${loc} — compare the remaining ways to fit length ${info.n}.`,
        text: `${lead}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'geradeEndConflict': {
      const cvs = info.closedVerts || [];
      if (roles) {
        for (const v of cvs) { roles.focus.push(v); nudgeRoles?.focus.push(v); }
      }
      const vList = cvs.length && joinList ? joinList(cvs.map((v) => cellName(P, v))) : 'that corner';
      const offList = info.closedOff && info.closedOff.length && info.closedOff.length <= 3 && joinList
        ? `crossing out ${joinList(info.closedOff.map((x) => edgeName(P, x)))}`
        : 'blocking its other exits';
      const pron = cvs.length > 1 ? 'their' : 'its';
      return {
        nudge: `Check what drawing ${edgeName(P, info.edge)} does to ${vList} and the Geradeweg ${info.n} at ${loc}.`,
        text: `Drawing ${edgeName(P, info.edge)} gives ${vList} both of ${pron} segments (${offList}), leaving the Geradeweg ${info.n} at ${loc} with no valid length-${info.n} layout: ${describeMarks(P, targets)}.`,
      };
    }
    case 'geradePair': {
      const clA = info.clueA, clB = info.clueB;
      const locB = cellName(P, info.otherCell);
      const hyp = info.forceVal === E_ON
        ? `Leaving ${edgeName(P, info.edge)} blank`
        : `Drawing ${edgeName(P, info.edge)}`;
      const forcedA = describeTwoArmPairForced(info, P, edgeName);
      const breakB = clB.n === 1
        ? 'unable to turn with two length-1 arms'
        : `unable to fit length-${clB.n} straight segments`;
      const nudge = info.dir >= 0
        ? `Check how the Geradeweg ${clA.n} at ${loc} and Geradeweg ${clB.n} at ${locB} interact if ${loc} ${info.forceVal === E_ON ? 'avoids going' : 'goes'} ${DIR_WORD[info.dir]}.`
        : `Check how the Geradeweg ${clA.n} at ${loc} and Geradeweg ${clB.n} at ${locB} interact around ${edgeName(P, info.edge)}.`;
      return {
        nudge,
        text: `${hyp} forces the Geradeweg ${clA.n} at ${loc} ${forcedA}, leaving the Geradeweg ${clB.n} at ${locB} ${breakB}: ${describeMarks(P, targets)}.`,
      };
    }
    default:
      return null;
  }
}

export const geradewegRules = {
  docSection: {
    id: 'variant-geradeweg',
    title: 'Geradeweg',
    icon: '📏',
    summaryMd: 'Every numbered square sits on an intersection that the single closed loop must visit. If the loop goes **straight through** a numbered `n`, that straight segment must have total length `n`. If the loop **turns 90°** at a numbered `n`, **both** orthogonal arms meeting at that corner must each have length `n` (so a `1` must always turn with two length-1 arms, giving it the same 3-to-1 Inside/Outside corner shading rule as a black circle).',
    summaryHtml: 'Every numbered square sits on an intersection that the single closed loop must visit. If the loop goes <b>straight through</b> a numbered <code>n</code>, that straight segment must have total length <code>n</code>. If the loop <b>turns 90°</b> at a numbered <code>n</code>, <b>both</b> orthogonal arms meeting at that corner must each have length <code>n</code> (so a <code>1</code> must always turn with two length-1 arms, giving it the same 3-to-1 Inside/Outside corner shading rule as a black circle).',
  },
  auditLabel: 'Geradeweg circles',
  auditSeed: 67897,
  auditRaw(raw, { allVoids, seenCircles }) {
    const seenG = new Set();
    const maxLen = Math.max(raw.rows, raw.cols) - 1;
    for (const g of raw.geradeweg || []) {
      if (!Number.isInteger(g.r) || !Number.isInteger(g.c) || g.r < 0 || g.r >= raw.rows || g.c < 0 || g.c >= raw.cols) {
        return 'geradeweg clue outside the board';
      }
      if (!Number.isInteger(g.n) || g.n < 1 || g.n > maxLen) return `bad geradeweg number ${g.n}`;
      const idx = g.r * raw.cols + g.c;
      if (seenG.has(idx)) return 'duplicate geradeweg clue';
      seenG.add(idx);
      if (allVoids.has(idx)) return 'geradeweg clue on void/castle cell';
      if (seenCircles.has(idx)) return 'geradeweg clue collides with circle clue';
    }
    return null;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const h = S * 0.275;
    const rx = (S * 0.085).toFixed(2);
    for (const cl of P.geradeweg) {
      const cx = vx(cl.c), cy = vy(cl.r);
      const fs = (S * (cl.n >= 10 ? 0.30 : 0.36)).toFixed(1);
      g += `<rect x="${cx - h}" y="${cy - h}" width="${2 * h}" height="${2 * h}" rx="${rx}" fill="#fffbeb" stroke="#b45309" stroke-width="2"/>`;
      g += `<text x="${cx}" y="${cy}" font-size="${fs}" font-weight="700" fill="#78350f" text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif">${cl.n}</text>`;
    }
    return g;
  },
  rules: GERADEWEG_RULES,
  firstUnsatisfiedOnClose: firstUnsatisfiedGeradeOnClose,
  explain: explainGeradeStep,
  describeChainStep: describeGeradeChainStep,
  vertexParity(P) {
    if (!P.hasGeradeweg) return null;
    const turn = [];
    for (let k = 0; k < P.geradeweg.length; k++) {
      const g = P.geradeweg[k];
      if (g.n === 1) turn.push({ cell: g.cell, r: g.r, c: g.c, kind: 'geradeOneDiag' });
    }
    return turn.length ? { turn } : null;
  },
  describeParityLink(P, reason, dst, col, { cellName, faceName, EXT }) {
    if (reason.kind !== 'geradeOneDiag') return null;
    const cn = cellName(P, reason.cell);
    if (reason.from && reason.from.length === 2) {
      const place = (f) => (f === EXT ? 'the outside border' : faceName(P, f));
      const [u, v] = reason.from;
      const rel = reason.sameKnown ? 'the same side' : 'opposite sides';
      return `Geradeweg 1 at ${cn} must turn (3-to-1 corner), and ${place(u)} and ${place(v)} are on ${rel}, so the opposite diagonal makes ${dst} ${col}`;
    }
    return `by the 3-to-1 corner rule at Geradeweg 1 ${cn}, ${dst} is ${col}`;
  },
  faceParityCopy(P, clueCells, edgeStr) {
    if (!P.hasGeradeweg || !clueCells.some((c) => P.geradeAtCell[c] >= 0)) return null;
    return {
      heading: 'Geradeweg shading',
      nudge: `Look at ${edgeStr} and the highlighted Geradeweg 1 — use the 3-to-1 corner Inside/Outside rule around it.`,
    };
  },
  describeCloseTarget(P, info, { cellName }) {
    const g = info.gwIdx !== undefined && info.gwIdx >= 0 && P.geradeweg ? P.geradeweg[info.gwIdx] : null;
    if (!g) return null;
    return { label: `the Geradeweg ${g.n} at ${cellName(P, g.cell)}`, cells: [g.cell] };
  },
  describeBroke(P, broke, { cellName }) {
    if (broke.kind !== 'geradeweg') return null;
    const g = P.geradeweg && P.geradeweg[broke.gwIdx];
    const cell = g ? g.cell : broke.cell;
    const n = g ? g.n : broke.n;
    return {
      text: `the Geradeweg ${n} at ${cellName(P, cell)} has no valid length-${n} segment layout`,
      cells: [cell],
      area: [],
    };
  },
};
