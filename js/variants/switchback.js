// Switchback constraint module (pure logic & display, no DOM).
//
// Rules (original single-loop genre on grid intersections):
//   - Single non-crossing closed loop along grid lines.
//   - Each clue sits on a grid intersection `(r, c)`:
//       * Hairpin (`t: 'U'`, CSV `r:c:SBU`) — diagonal hairpin icon
//       * Chicane (`t: 'S'`, CSV `r:c:SBS`) — diagonal bolt icon
//   - The loop must visit every clue intersection and pass STRAIGHT through it (N–S or E–W;
//     never turning at the clue and never skipping it).
//   - Trace the maximal straight loop segment passing through the clue to its two 90° turning ends:
//       * Hairpin (`U`): both ends turn toward the SAME side of the straight segment.
//       * Chicane (`S`): the two ends turn toward OPPOSITE sides of the straight segment.
//   - Multiple clues of the same type may share a straight segment; opposite types cannot;
//     no Switchback clue may sit at a turning endpoint of a segment.

import { E_ON, E_OFF, OFF, WHITE, BLACK } from '../constants.js';
import { canonFaceOf } from '../dual.js';
import {
  PERP_DIRS, buildVertexRays, drawnArmLen, buildEdgeWakeCSR,
} from './_segment_rays.js';

const AXES = [
  { kind: 'V', d1: 0, d2: 2, p0: 1, p1: 3 },
  { kind: 'H', d1: 1, d2: 3, p0: 0, p1: 2 },
];

/** True if edge `x` is in any Switchback clue's local watch neighborhood (used for lookahead frontier). */
export function isSwitchbackEdge(P, x) {
  return Boolean(P.hasSwitchback && P._esbOff && P._esbOff[x] < P._esbOff[x + 1]);
}

/**
 * Return the canonical dual faces `[f0, f1]` (or `EXT = (rows-1)*(cols-1)`) of the two squares
 * just past endpoint vertex `endCell` along outward straight direction `dir`.
 * Ordered `(p0-side, p1-side)` where for V (`dir` 0/2): `p0 = RIGHT`, `p1 = LEFT`;
 * for H (`dir` 1/3): `p0 = UP`, `p1 = DOWN`.
 */
export function capFacesOf(P, endCell, dir) {
  const { rows, cols } = P;
  const fr = rows - 1, fc = cols - 1, EXT = Math.max(0, fr * fc);
  if (fr <= 0 || fc <= 0) return [EXT, EXT];
  const r = (endCell / cols) | 0, c = endCell % cols;
  const at = (sr, sc) => (sr >= 0 && sr < fr && sc >= 0 && sc < fc ? canonFaceOf(P, sr * fc + sc) : EXT);
  if (dir === 0) return [at(r - 1, c), at(r - 1, c - 1)];
  if (dir === 2) return [at(r, c), at(r, c - 1)];
  if (dir === 1) return [at(r - 1, c), at(r, c)];
  return [at(r - 1, c - 1), at(r, c - 1)];
}

function buildSwitchbackPlacements(P, sw) {
  const { rows, cols, ed, nb, isVoid, clue, switchback, switchbackAtCell } = P;
  const fr = rows - 1, fc = cols - 1, EXT = Math.max(0, fr * fc);
  const at = (sr, sc) => (sr >= 0 && sr < fr && sc >= 0 && sc < fc ? canonFaceOf(P, sr * fc + sc) : EXT);
  const placements = [];
  let droppedWallToWall = 0;

  for (let ai = 0; ai < 2; ai++) {
    const { kind, d1, d2, p0, p1 } = AXES[ai];
    const re1 = sw.rayE[d1], rv1 = sw.rayV[d1];
    const re2 = sw.rayE[d2], rv2 = sw.rayV[d2];
    const max1 = re1.length, max2 = re2.length;
    if (max1 < 1 || max2 < 1) continue;

    // Collect valid endpoint lengths along one arm (stopping at any opposite Switchback clue or Masyu black)
    const validLens = (rv, maxL) => {
      const lens = [];
      for (let len = 1; len <= maxL; len++) {
        // Check strictly interior vertex rv[len - 1] (when len >= 2)
        if (len >= 2) {
          const mid = rv[len - 1];
          const mk = switchbackAtCell[mid];
          if (mk >= 0 && switchback[mk].t !== sw.t) break;
          if (clue && clue[mid] === BLACK) break;
        }
        const end = rv[len];
        // A turning endpoint cannot be any Switchback clue or a Masyu white circle
        if (switchbackAtCell[end] >= 0) continue;
        if (clue && clue[end] === WHITE) continue;
        const eP0 = ed[end * 4 + p0];
        const eP1 = ed[end * 4 + p1];
        const canP0 = eP0 >= 0 && !isVoid[nb[end * 4 + p0]];
        const canP1 = eP1 >= 0 && !isVoid[nb[end * 4 + p1]];
        if (!canP0 && !canP1) continue;
        lens.push({ len, end, eP0: canP0 ? eP0 : -1, eP1: canP1 ? eP1 : -1 });
      }
      return lens;
    };

    const list1 = validLens(rv1, max1);
    const list2 = validLens(rv2, max2);
    if (!list1.length || !list2.length) continue;

    const cluePerp0 = sw.rayE[p0].length > 0 ? sw.rayE[p0][0] : -1;
    const cluePerp1 = sw.rayE[p1].length > 0 ? sw.rayE[p1][0] : -1;

    for (let i1 = 0; i1 < list1.length; i1++) {
      const a1 = list1[i1];
      for (let i2 = 0; i2 < list2.length; i2++) {
        const a2 = list2[i2];
        // Determine valid (turn1, turn2) side combinations
        const pairs = sw.t === 'U'
          ? [[p0, p0, a1.eP0, a1.eP1, a2.eP0, a2.eP1], [p1, p1, a1.eP1, a1.eP0, a2.eP1, a2.eP0]]
          : [[p0, p1, a1.eP0, a1.eP1, a2.eP1, a2.eP0], [p1, p0, a1.eP1, a1.eP0, a2.eP0, a2.eP1]];

        for (let pi = 0; pi < pairs.length; pi++) {
          const [t1, t2, eTurn1, eOpp1, eTurn2, eOpp2] = pairs[pi];
          if (eTurn1 < 0 || eTurn2 < 0) continue;

          const onEdges = [eTurn1, eTurn2];
          const offSet = new Set();
          const midCells = [];

          for (let s = 0; s < a1.len; s++) onEdges.push(re1[s]);
          for (let s = 0; s < a2.len; s++) onEdges.push(re2[s]);

          if (cluePerp0 >= 0) offSet.add(cluePerp0);
          if (cluePerp1 >= 0) offSet.add(cluePerp1);
          if (a1.len < max1) offSet.add(re1[a1.len]);
          if (a2.len < max2) offSet.add(re2[a2.len]);
          if (eOpp1 >= 0) offSet.add(eOpp1);
          if (eOpp2 >= 0) offSet.add(eOpp2);

          for (let s = 1; s < a1.len; s++) {
            const u = rv1[s];
            midCells.push(u);
            const x0 = ed[u * 4 + p0], x1 = ed[u * 4 + p1];
            if (x0 >= 0) offSet.add(x0);
            if (x1 >= 0) offSet.add(x1);
          }
          for (let s = 1; s < a2.len; s++) {
            const u = rv2[s];
            midCells.push(u);
            const x0 = ed[u * 4 + p0], x1 = ed[u * 4 + p1];
            if (x0 >= 0) offSet.add(x0);
            if (x1 >= 0) offSet.add(x1);
          }
          midCells.push(a1.end, a2.end, nb[a1.end * 4 + t1], nb[a2.end * 4 + t2]);

          // Build the two opposite-parity face groups for this placement:
          // Group A = side p0 (+ any cap whose end turns toward p1)
          // Group B = side p1 (+ any cap whose end turns toward p0)
          const setA = new Set();
          const setB = new Set();
          let aExt = false, bExt = false;
          const addA = (f) => { if (f === EXT) aExt = true; else setA.add(f); };
          const addB = (f) => { if (f === EXT) bExt = true; else setB.add(f); };
          if (fr > 0 && fc > 0) {
            if (kind === 'V') {
              const rTop = sw.r - a1.len, rBot = sw.r + a2.len, sc = sw.c;
              for (let sr = rTop; sr < rBot; sr++) {
                addA(at(sr, sc));
                addB(at(sr, sc - 1));
              }
            } else {
              const cLeft = sw.c - a2.len, cRight = sw.c + a1.len, sr = sw.r;
              for (let sc = cLeft; sc < cRight; sc++) {
                addA(at(sr - 1, sc));
                addB(at(sr, sc));
              }
            }
            const [c1a, c1b] = capFacesOf(P, a1.end, d1);
            if (t1 === p0) { addB(c1a); addB(c1b); } else { addA(c1a); addA(c1b); }
            const [c2a, c2b] = capFacesOf(P, a2.end, d2);
            if (t2 === p0) { addB(c2a); addB(c2b); } else { addA(c2a); addA(c2b); }
          }
          // Reject placements where opposite parity groups both contain EXT (e.g. wall-to-wall Z)
          // or share the same interior void hole canonical face.
          if (aExt && bExt) {
            droppedWallToWall |= (kind === 'V' ? 1 : 2);
            continue;
          }
          let sameHoleClash = false;
          for (const f of setA) {
            if (setB.has(f)) { sameHoleClash = true; break; }
          }
          if (sameHoleClash) continue;

          placements.push({
            kind,
            d1, len1: a1.len, t1, end1: a1.end, eTurn1,
            d2, len2: a2.len, t2, end2: a2.end, eTurn2,
            onEdges: Int32Array.from(onEdges),
            offEdges: Int32Array.from(offSet),
            midCells: Int32Array.from(midCells),
            groupAFaces: Int32Array.from(setA),
            groupBFaces: Int32Array.from(setB),
            groupAHasExt: aExt,
            groupBHasExt: bExt,
          });
        }
      }
    }
  }

  sw.droppedWallToWall = droppedWallToWall;
  return placements;
}

/** True if static Switchback placement `pl` is consistent with current state `st`. */
export function switchbackPlacementFeasible(st, pl) {
  const e = st.e;
  const on = pl.onEdges;
  for (let i = 0; i < on.length; i++) if (e[on[i]] === E_OFF) return false;
  const off = pl.offEdges;
  for (let i = 0; i < off.length; i++) if (e[off[i]] === E_ON) return false;
  const cell = st.cell;
  if (cell) {
    const mc = pl.midCells;
    for (let i = 0; i < mc.length; i++) if (cell[mc[i]] === OFF) return false;
  }
  return true;
}

/** Attach compiled Switchback structures to `compiled` (called from `compile()` in `js/logic.js`). */
export function compileSwitchback(compiled, raw) {
  const { N, rows, cols, numEdges, isVoid } = compiled;
  const rawList = raw.switchback || [];
  const list = [];
  const switchbackAtCell = new Int32Array(N).fill(-1);

  const maxSteps = Math.max(rows, cols);
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (item.r < 0 || item.r >= rows || item.c < 0 || item.c >= cols) {
      throw new Error(`Switchback clue out of bounds at (${item.r},${item.c})`);
    }
    if (item.t !== 'U' && item.t !== 'S') {
      throw new Error(`Invalid Switchback type "${item.t}" at (${item.r},${item.c})`);
    }
    const cell = item.r * cols + item.c;
    if (isVoid[cell]) throw new Error(`Switchback clue on void cell (${item.r},${item.c})`);
    if (switchbackAtCell[cell] >= 0) throw new Error(`Duplicate Switchback clue at (${item.r},${item.c})`);
    const { rayE, rayV } = buildVertexRays(compiled, cell, maxSteps);
    switchbackAtCell[cell] = list.length;
    list.push({
      r: item.r,
      c: item.c,
      t: item.t,
      cell,
      rayE,
      rayV,
      placements: [],
      watchEdges: [],
      watchFaces: [],
      droppedWallToWall: 0,
    });
  }

  compiled.switchback = list;
  compiled.hasSwitchback = list.length > 0;
  compiled.switchbackAtCell = switchbackAtCell;

  let impossible = false;
  const sbBorderIndices = [];
  const sbAdjOppositePairs = [];
  for (let k = 0; k < list.length; k++) {
    const sw = list[k];
    const hasV = sw.rayE[0].length > 0 && sw.rayE[2].length > 0;
    const hasH = sw.rayE[1].length > 0 && sw.rayE[3].length > 0;
    if (hasV !== hasH) sbBorderIndices.push(k);
    for (let di = 0; di < 2; di++) {
      const d = di === 0 ? 1 : 2;
      const x = compiled.ed[sw.cell * 4 + d];
      if (x < 0) continue;
      const otherCell = compiled.nb[sw.cell * 4 + d];
      const ok2 = switchbackAtCell[otherCell];
      if (ok2 >= 0 && list[ok2].t !== sw.t) sbAdjOppositePairs.push({ k, ok2, d, x });
    }
    sw.placements = buildSwitchbackPlacements(compiled, sw);
    let vCount = 0;
    while (vCount < sw.placements.length && sw.placements[vCount].kind === 'V') vCount++;
    sw.vCount = vCount;
    if (sw.placements.length === 0) impossible = true;
    const watchSet = new Set();
    const watchFaceSet = new Set();
    for (let pi = 0; pi < sw.placements.length; pi++) {
      const pl = sw.placements[pi];
      for (let j = 0; j < pl.onEdges.length; j++) watchSet.add(pl.onEdges[j]);
      for (let j = 0; j < pl.offEdges.length; j++) watchSet.add(pl.offEdges[j]);
      for (let j = 0; j < pl.groupAFaces.length; j++) watchFaceSet.add(pl.groupAFaces[j]);
      for (let j = 0; j < pl.groupBFaces.length; j++) watchFaceSet.add(pl.groupBFaces[j]);
    }
    for (let d = 0; d < 4; d++) {
      if (sw.rayE[d].length > 0) watchSet.add(sw.rayE[d][0]);
    }
    sw.watchEdges = Int32Array.from(watchSet);
    sw.watchFaces = Int32Array.from(watchFaceSet);
  }
  compiled.sbBorderIndices = Int16Array.from(sbBorderIndices);
  compiled.sbAdjOppositePairs = sbAdjOppositePairs;
  compiled.switchbackImpossible = impossible;

  if (list.length > 0) {
    const { off, data } = buildEdgeWakeCSR(numEdges, compiled.edgeA, list);
    compiled._esbOff = off;
    compiled._esbData = data;
  } else {
    compiled._esbOff = null;
    compiled._esbData = null;
  }
}

function serializeSwitchback(p, parts) {
  for (const s of p.switchback || []) parts.push(`${s.r}:${s.c}:SB${s.t}`);
}

function parseSwitchbackToken(r, c, tag, acc) {
  if (tag !== 'SBU' && tag !== 'SBS') return false;
  acc.switchback.push({ r, c, t: tag[2] });
  return true;
}

function symmetrySwitchback(p, swap, flipR, flipC) {
  const list = p.switchback || [];
  if (!list.length) return '';
  const R = swap ? p.cols : p.rows;
  const C = swap ? p.rows : p.cols;
  return '|SB:' + list.map((s) => {
    let r = s.r, c = s.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    return [r * C + c, `${r}:${c}:${s.t}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

function rotateSwitchbackCW(P) {
  const R = P.rows;
  return (P.switchback || []).map((s) => ({ r: s.c, c: R - 1 - s.r, t: s.t }));
}

/**
 * Inspect the drawn straight segment passing through Switchback clue `sw` using `E_ON` edges in `e`.
 * Returns `null` if the clue does not currently have exactly 2 opposite edges ON (straight).
 * Otherwise returns `{ d1, d2, len1, len2, end1, end2, turn1, turn2, p0, p1 }`,
 * where `turn1`/`turn2` are `-1` if that end has not turned yet, or `p0`/`p1` if turned.
 */
export function inspectDrawnSwitchbackRun(P, e, sw) {
  const { ed, nb } = P;
  const c4 = sw.cell * 4;
  const on0 = ed[c4] >= 0 && e[ed[c4]] === E_ON;
  const on1 = ed[c4 + 1] >= 0 && e[ed[c4 + 1]] === E_ON;
  const on2 = ed[c4 + 2] >= 0 && e[ed[c4 + 2]] === E_ON;
  const on3 = ed[c4 + 3] >= 0 && e[ed[c4 + 3]] === E_ON;

  let d1 = -1, d2 = -1, p0 = -1, p1 = -1;
  if (on0 && on2 && !on1 && !on3) { d1 = 0; d2 = 2; p0 = 1; p1 = 3; }
  else if (on1 && on3 && !on0 && !on2) { d1 = 1; d2 = 3; p0 = 0; p1 = 2; }
  else return null;

  const len1 = drawnArmLen(ed, nb, e, sw.cell, d1);
  const len2 = drawnArmLen(ed, nb, e, sw.cell, d2);
  const end1 = sw.rayV[d1][len1];
  const end2 = sw.rayV[d2][len2];

  const turnAt = (end) => {
    const e0 = ed[end * 4 + p0], e1 = ed[end * 4 + p1];
    const t0 = e0 >= 0 && e[e0] === E_ON;
    const t1 = e1 >= 0 && e[e1] === E_ON;
    if (t0 && t1) return -2; // branch error
    if (t0) return p0;
    if (t1) return p1;
    return -1;
  };
  return { d1, d2, len1, len2, end1, end2, turn1: turnAt(end1), turn2: turnAt(end2), p0, p1 };
}

function isSingleSwitchbackSatisfied(P, e, sw) {
  const run = inspectDrawnSwitchbackRun(P, e, sw);
  if (!run || run.turn1 < 0 || run.turn2 < 0) return false;
  return sw.t === 'U' ? run.turn1 === run.turn2 : run.turn1 !== run.turn2;
}

/** Return index of first Switchback clue NOT satisfied by E_ON edges in `e`, or -1 if all satisfied. */
export function firstUnsatisfiedSwitchback(P, e) {
  if (!P.hasSwitchback) return -1;
  for (let k = 0; k < P.switchback.length; k++) {
    if (!isSingleSwitchbackSatisfied(P, e, P.switchback[k])) return k;
  }
  return -1;
}

function isSwitchbackSatisfied(P, edgeArr) {
  return firstUnsatisfiedSwitchback(P, edgeArr) < 0;
}

/** O(1) local axis filter for Switchback clue `sw`: returns `(vOk ? 1 : 0) | (hOk ? 2 : 0)`. */
export function switchbackLiveAxes(P, e, sw) {
  const ed = P.ed;
  const c4 = sw.cell * 4;
  const e0 = ed[c4], e1 = ed[c4 + 1], e2 = ed[c4 + 2], e3 = ed[c4 + 3];
  const vOk = sw.vCount > 0 && e0 >= 0 && e2 >= 0 && e[e0] !== E_OFF && e[e2] !== E_OFF
    && (e1 < 0 || e[e1] !== E_ON) && (e3 < 0 || e[e3] !== E_ON);
  const hOk = sw.vCount < sw.placements.length && e1 >= 0 && e3 >= 0 && e[e1] !== E_OFF && e[e3] !== E_OFF
    && (e0 < 0 || e[e0] !== E_ON) && (e2 < 0 || e[e2] !== E_ON);
  return (vOk ? 1 : 0) | (hOk ? 2 : 0);
}

/**
 * Live Switchback clue states from direct player marks alone (zero lookahead / zero spoilers):
 *   - `'bad'` when the badge itself is branched (>2 edges), turned on, or has both straight axes
 *     blocked at the badge (by walls/voids/✕s), OR when a drawn straight segment through/from the
 *     badge joins an opposite-type badge, branches at an end, or has both ends turned in a shape
 *     contradicting `U`/`Z`.
 *   - `'done'` when the straight run is drawn with both endpoint turns present and matching `U`/`Z`
 *     (works without requiring any `✕` marks).
 */
export function switchbackStates(P, marks) {
  if (!P.hasSwitchback) return [];
  const { ed, nb, switchback, switchbackAtCell } = P;
  const e = marks.edges;

  return switchback.map((sw) => {
    const c4 = sw.cell * 4;
    const e0 = ed[c4], e1 = ed[c4 + 1], e2 = ed[c4 + 2], e3 = ed[c4 + 3];
    const vOk = e0 >= 0 && e2 >= 0 && e[e0] !== E_OFF && e[e2] !== E_OFF
      && (e1 < 0 || e[e1] !== E_ON) && (e3 < 0 || e[e3] !== E_ON);
    const hOk = e1 >= 0 && e3 >= 0 && e[e1] !== E_OFF && e[e3] !== E_OFF
      && (e0 < 0 || e[e0] !== E_ON) && (e2 < 0 || e[e2] !== E_ON);
    if (!vOk && !hOk) return 'bad';

    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0 || e[x] !== E_ON) continue;
      const len = drawnArmLen(ed, nb, e, sw.cell, d);
      for (let s = 1; s <= len; s++) {
        const k2 = switchbackAtCell[sw.rayV[d][s]];
        if (k2 >= 0 && switchback[k2].t !== sw.t) return 'bad';
      }
    }

    const run = inspectDrawnSwitchbackRun(P, e, sw);
    if (!run) return '';
    if (run.turn1 === -2 || run.turn2 === -2) return 'bad';
    if (run.turn1 >= 0 && run.turn2 >= 0) {
      const ok = sw.t === 'U' ? run.turn1 === run.turn2 : run.turn1 !== run.turn2;
      return ok ? 'done' : 'bad';
    }
    return '';
  });
}

/**
 * Zero-spoiler local Auto-X bookkeeping for Switchback:
 *   - Once any edge incident to a Switchback clue is drawn ON, the loop must pass straight through
 *     the clue, so cross out its two perpendicular exits.
 */
function autoXSwitchback(P, w, add) {
  if (!P.hasSwitchback) return false;
  const { ed, switchback } = P;
  let changed = false;
  for (let k = 0; k < switchback.length; k++) {
    const c4 = switchback[k].cell * 4;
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

// Helper for crisp diagonal Hairpin (U) and Bolt (S) paths centered at (0, 0) for radius `r`
export function hairpinPath(r) {
  const w = (r * 0.42).toFixed(2);
  const top = (-r * 0.42).toFixed(2);
  const mid = (r * 0.08).toFixed(2);
  return `M -${w} ${top} L -${w} ${mid} A ${w} ${w} 0 0 0 ${w} ${mid} L ${w} ${top}`;
}
export function chicanePath(r) {
  const x1 = (r * 0.48).toFixed(2);
  const x2 = (r * 0.04).toFixed(2);
  const y = (r * 0.38).toFixed(2);
  return `M -${x1} -${y} L ${x2} -${y} L -${x2} ${y} L ${x1} ${y}`;
}

export const switchbackVariant = {
  id: 'switchback',
  name: 'Switchback',
  field: 'switchback',
  ruleFlag: 'switchbackOnly',
  closeInfoKey: 'sbIdx',
  active: (P) => Boolean(P && P.hasSwitchback),
  stateKey: 'switchbackState',
  helpCardId: 'help-card-switchback-hairpin',
  helpCardIds: ['help-card-switchback-hairpin', 'help-card-switchback-chicane'],
  helpClause: 'going straight through every Switchback badge',
  guideAnchor: '#variant-switchback',
  hintClueLabel: 'the Switchback badge',
  hasVertexClueAt: (P, i) => Boolean(P.hasSwitchback && P.switchbackAtCell[i] >= 0),
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasSwitchback
    && (rule.startsWith('sb') || (roles && roles.clue && roles.clue.some((i) => P.switchbackAtCell[i] >= 0))),
  ),
  compile: compileSwitchback,
  serialize: serializeSwitchback,
  parseToken: parseSwitchbackToken,
  symmetry: symmetrySwitchback,
  rotateCW: rotateSwitchbackCW,
  isSatisfied: isSwitchbackSatisfied,
  clueStates: switchbackStates,
  autoX: autoXSwitchback,
  requiredCells: (P) => P.switchback.map((s) => s.cell),
  printLegend(puzzles, icon) {
    const hasU = puzzles.some((p) => p && p.switchback?.some((s) => s.t === 'U'));
    const hasS = puzzles.some((p) => p && p.switchback?.some((s) => s.t === 'S'));
    if (!hasU && !hasS) return null;
    const out = [];
    if (hasU) {
      out.push({
        id: 'switchback-hairpin',
        cardId: 'help-card-switchback-hairpin',
        icon: icon(`<g transform="translate(8,8) rotate(-45)"><circle r="6.4" fill="#111" stroke="#111" stroke-width="1.8"/><path d="${hairpinPath(5.9)}" fill="none" stroke="#fff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/></g>`),
        text: 'U: go straight; both segment ends turn to the same side',
      });
    }
    if (hasS) {
      out.push({
        id: 'switchback-chicane',
        cardId: 'help-card-switchback-chicane',
        icon: icon(`<g transform="translate(8,8) rotate(-45)"><circle r="6.4" fill="#fff" stroke="#111" stroke-width="1.8"/><path d="${chicanePath(5.9)}" fill="none" stroke="#111" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/></g>`),
        text: 'Z: go straight; the two segment ends turn to opposite sides',
      });
    }
    return out;
  },
  preservesSymmetry(P, def, cellMap) {
    for (let i = 0; i < P.N; i++) {
      const k1 = P.switchbackAtCell[i];
      const k2 = P.switchbackAtCell[cellMap[i]];
      if ((k1 >= 0) !== (k2 >= 0)) return false;
      if (k1 >= 0 && P.switchback[k1].t !== P.switchback[k2].t) return false;
    }
    return true;
  },
  badKeyPrefix: 'sb',
  renderLayer: 'overlay',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const r = S * 0.32;
    const sw = (S * 0.073).toFixed(2);
    const rStr = r.toFixed(2);
    const pathU = hairpinPath(r);
    const pathS = chicanePath(r);
    for (let k = 0; k < P.switchback.length; k++) {
      const cl = P.switchback[k];
      const cx = vx(cl.c), cy = vy(cl.r);
      const kind = cl.t === 'U' ? 'u' : 's';
      const st = states[k] === 'bad' && show.has(`sb${k}`) ? ' bad' : (states[k] === 'done' ? ' done' : '');
      const d = cl.t === 'U' ? pathU : pathS;
      g += `<g class="sb-badge sb-${kind}${st}" transform="translate(${cx.toFixed(1)},${cy.toFixed(1)}) rotate(-45)">`;
      g += `<circle class="sb-ring" r="${rStr}"/>`;
      g += `<path class="sb-glyph" d="${d}" stroke-width="${sw}"/>`;
      g += '</g>';
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    const r = 0.32;
    const pathU = hairpinPath(r);
    const pathS = chicanePath(r);
    for (const cl of P.switchback) {
      const isU = cl.t === 'U';
      const d = isU ? pathU : pathS;
      const fill = isU ? INK : '#fff';
      const glyphStroke = isU ? '#fff' : INK;
      g += `<g class="sb-print" transform="translate(${cl.c},${cl.r}) rotate(-45)">`;
      g += `<circle r="${r}" fill="${fill}" stroke="${INK}" stroke-width="0.087"/>`;
      g += `<path d="${d}" fill="none" stroke="${glyphStroke}" stroke-width="0.115" stroke-linecap="round" stroke-linejoin="round"/>`;
      g += '</g>';
    }
    return g;
  },
};
