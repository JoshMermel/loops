// Shingoki constraint module (pure logic, no DOM).
//
// Rules: each clue is a white (`t: 'W'`, CSV `r:c:SW<n>`), dark (`t: 'B'`, CSV `r:c:SB<n>`),
// or mystery gray (`t: 'G'`, CSV `r:c:SG<n>`) diamond containing a positive integer `n >= 2` on a grid intersection `(r, c)`.
// The single closed loop must visit every diamond:
//   * White diamond `n`: must pass STRAIGHT through the diamond; that straight segment has total length `n`.
//   * Dark diamond `n`: must TURN 90° at the diamond; the SUM of the two orthogonal straight arms
//     leaving that corner equals `n` (each arm has length >= 1).
//   * Gray diamond `n`: secretly either white (straight) or dark (90° turn); in either case the sum of
//     its two straight arms equals `n`.

import { E_UNKNOWN, E_ON, E_OFF, OFF as CELL_OFF, LOOP, WHITE, BLACK, GRAY } from '../constants.js';
import { onComponents, onCount } from '../topology.js';
import {
  DIR_WORD, PERP_DIRS, CORNERS,
  buildVertexRays, drawnArmLen, buildTwoArmPlacement, twoArmPlacementFeasible,
  collectPlacementWatchEdges, buildEdgeWakeCSR, propagateTwoArmClue, intersectTwoArmClue,
  classifyTwoArmMoves, preferRayCaps, isArmCapped, summarizeTwoArmBounds, formatChainEdgeSets,
  legFailureReason, findTwoArmPair, describeTwoArmPairForced,
  collectTwoArmLayouts, formatTwoArmLayouts,
} from './_segment_rays.js';

/** Effective Shingoki type ('W' | 'B' | 'G'), respecting dynamically resolved gray colors in `st.shColor`. */
function effShType(st, sh) {
  if (sh.t !== 'G' || !st || !st.shColor) return sh.t;
  const v = st.shColor[sh.cell];
  return v === WHITE ? 'W' : v === BLACK ? 'B' : 'G';
}

function placementsFor(st, sh) {
  if (sh.t !== 'G' || !st || !st.shColor) return sh.placements;
  const v = st.shColor[sh.cell];
  if (v === WHITE) return sh.placementsW;
  if (v === BLACK) return sh.placementsB;
  return sh.placements;
}

/** True if edge `x` is in any Shingoki clue's local watch neighborhood (used for lookahead frontier). */
export function isShingokiEdge(P, x) {
  return Boolean(P.hasShingoki && P._shEdgeMask && P._shEdgeMask[x]);
}

/**
 * Compile Shingoki clues onto puzzle `P`.
 * Attaches: `shingoki`, `hasShingoki`, `shingokiAtCell`, `shingokiImpossible`,
 * `_eshOff`, `_eshData`, `_shEdgeMask`.
 */
export function compileShingoki(P, raw) {
  const { rows, cols, N, numEdges, isVoid, clueAt, midloopAtCell, geradeAtCell, edgeA } = P;
  const rawSh = Array.isArray(raw.shingoki) ? raw.shingoki : [];
  const shingoki = [];
  const shGrays = [];
  let shingokiAtCell = null;
  let shGrayAt = null;
  let shingokiImpossible = false;
  let _eshOff = null;
  let _eshData = null;
  let _shEdgeMask = null;

  if (rawSh.length > 0) {
    shingokiAtCell = new Int16Array(N).fill(-1);
    const maxStraight = Math.max(rows, cols) - 1;
    const maxTurnSum = (rows - 1) + (cols - 1);

    for (let k = 0; k < rawSh.length; k++) {
      const { r, c, t, n } = rawSh[k];
      if (t !== 'W' && t !== 'B' && t !== 'G') throw new Error(`bad shingoki type "${t}" at ${r},${c}`);
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= rows || c < 0 || c >= cols) {
        throw new Error(`shingoki clue out of bounds at ${r},${c}`);
      }
      const maxN = t === 'W' ? maxStraight : maxTurnSum;
      if (!Number.isInteger(n) || n < 2 || n > maxN) {
        throw new Error(`bad shingoki number "${t}${n}" at ${r},${c}`);
      }
      const cell = r * cols + c;
      if (isVoid[cell]) throw new Error(`shingoki clue on void cell at ${r},${c}`);
      if (clueAt[cell] >= 0) throw new Error(`shingoki clue collides with circle clue at ${r},${c}`);
      if (midloopAtCell && midloopAtCell[cell] >= 0) throw new Error(`shingoki clue collides with midloop dot at ${r},${c}`);
      if (geradeAtCell && geradeAtCell[cell] >= 0) throw new Error(`shingoki clue collides with geradeweg clue at ${r},${c}`);
      if (shingokiAtCell[cell] >= 0) throw new Error(`duplicate shingoki clue at ${r},${c}`);
      shingokiAtCell[cell] = k;
      if (t === 'G') {
        if (!shGrayAt) shGrayAt = new Int16Array(N).fill(-1);
        shGrayAt[cell] = shGrays.length;
        shGrays.push(cell);
      }
      shingoki.push({ r, c, t, n, cell, rayE: null, rayV: null, placements: [], placementsW: null, placementsB: null, watchEdges: null });
    }

    for (let k = 0; k < shingoki.length; k++) {
      const sh = shingoki[k];
      const { cell, t, n } = sh;
      const maxArm = Math.min(n - 1, maxStraight);
      const { rayE, rayV } = buildVertexRays(P, cell, maxArm + 1);
      sh.rayE = rayE;
      sh.rayV = rayV;

      // Static clue-compatibility along a leg of length `len`:
      //   - Interior vertices (`s < len`) are passed straight through by a segment of total length `segLen`
      //     (cannot be Black; if White or Gray, its number must equal `segLen`).
      //   - Endpoint vertex (`s === len`) turns 90° with incoming arm length `segLen`
      //     (cannot be White; if Black or Gray, its sum must satisfy `other.n > segLen`).
      const makeCellOk = (isStraightPl) => (u, s, len) => {
        const k2 = shingokiAtCell[u];
        if (k2 < 0) return true;
        const other = shingoki[k2];
        const segLen = isStraightPl ? n : len;
        if (s < len) return other.t !== 'B' && other.n === segLen;
        return other.t !== 'W' && other.n > segLen;
      };
      const cellOkStraight = makeCellOk(true);
      const cellOkTurn = makeCellOk(false);

      const placements = [];
      if (t === 'W' || t === 'G') {
        for (let a = 1; a < n; a++) {
          const plV = buildTwoArmPlacement(P, rayE, rayV, 'V', 0, a, 2, n - a, cellOkStraight);
          if (plV) placements.push(plV);
        }
        for (let a = 1; a < n; a++) {
          const plH = buildTwoArmPlacement(P, rayE, rayV, 'H', 1, a, 3, n - a, cellOkStraight);
          if (plH) placements.push(plH);
        }
      }
      if (t === 'B' || t === 'G') {
        for (let ci = 0; ci < 4; ci++) {
          const [d1, d2] = CORNERS[ci];
          const max1 = Math.min(n - 1, rayE[d1].length);
          const min1 = Math.max(1, n - rayE[d2].length);
          for (let a = min1; a <= max1; a++) {
            const plC = buildTwoArmPlacement(P, rayE, rayV, 'C', d1, a, d2, n - a, cellOkTurn);
            if (plC) placements.push(plC);
          }
        }
      }

      sh.placements = placements;
      if (t === 'G') {
        sh.placementsW = placements.filter((pl) => pl.kind !== 'C');
        sh.placementsB = placements.filter((pl) => pl.kind === 'C');
      }
      if (placements.length === 0) shingokiImpossible = true;
      sh.watchEdges = collectPlacementWatchEdges(rayE, placements);
    }

    const csr = buildEdgeWakeCSR(numEdges, edgeA, shingoki);
    _eshOff = csr.off;
    _eshData = csr.data;
    _shEdgeMask = csr.edgeMask;
  }

  P.shingoki = shingoki;
  P.hasShingoki = shingoki.length > 0;
  P.shingokiAtCell = shingokiAtCell;
  P.shGrays = shGrays;
  P.shGrayAt = shGrayAt;
  P.hasGrayShingoki = shGrays.length > 0;
  P.shingokiImpossible = shingokiImpossible;
  P._eshOff = _eshOff;
  P._eshData = _eshData;
  P._shEdgeMask = _shEdgeMask;
}

/** Serialize Shingoki clues into CSV tokens `r:c:SW<n>` / `r:c:SB<n>`. */
function serializeShingoki(p, parts) {
  for (const sh of p.shingoki || []) parts.push(`${sh.r}:${sh.c}:S${sh.t}${sh.n}`);
}

/** Parse a Shingoki CSV token `(r, c, tag, acc)`. Returns true if matched. */
function parseShingokiToken(r, c, tag, acc) {
  if (tag.length < 3 || tag[0] !== 'S' || (tag[1] !== 'W' && tag[1] !== 'B' && tag[1] !== 'G')) return false;
  const n = Number(tag.slice(2));
  if (!Number.isInteger(n) || n < 2) return false;
  acc.shingoki.push({ r, c, t: tag[1], n });
  return true;
}

/** Symmetry serialization for Shingoki clues under dihedral transform `(swap, flipR, flipC)`. */
function symmetryShingoki(p, swap, flipR, flipC) {
  const list = p.shingoki || [];
  if (!list.length) return '';
  const R = swap ? p.cols : p.rows;
  const C = swap ? p.rows : p.cols;
  return '|SH:' + list.map((sh) => {
    let r = sh.r, c = sh.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    return [r * C + c, `${r}:${c}:${sh.t}${sh.n}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

/** Rotate Shingoki clues 90° clockwise: `(r, c) -> (c, rows - 1 - r)`. */
function rotateShingokiCW(P) {
  const R = P.rows;
  return (P.shingoki || []).map((sh) => ({ r: sh.c, c: R - 1 - sh.r, t: sh.t, n: sh.n }));
}

// ------------------------------------------------------------ Placement feasibility & exact propagator

/** True if Shingoki clue `sh` has at least one feasible placement in `st`. */
function hasValidShingokiPlacement(st, sh) {
  const pls = placementsFor(st, sh);
  for (let i = 0; i < pls.length; i++) {
    if (twoArmPlacementFeasible(st, pls[i])) return true;
  }
  return false;
}

/** Exact solver propagator for Shingoki clue index `k` (called from `js/logic.js` `propagate()`). */
export function propagateShingokiClue(P, st, k, setEdge) {
  const sh = P.shingoki[k];
  return propagateTwoArmClue(P, st, sh, setEdge, placementsFor(st, sh));
}

// ------------------------------------------------------------ Direct loop satisfaction checks

function isSingleShingokiSatisfied(P, e, sh) {
  const { ed, nb } = P;
  const c4 = sh.cell * 4;
  let d1 = -1, d2 = -1, cnt = 0;
  for (let d = 0; d < 4; d++) {
    const x = ed[c4 + d];
    if (x >= 0 && e[x] === E_ON) {
      if (cnt === 0) d1 = d;
      else if (cnt === 1) d2 = d;
      cnt++;
    }
  }
  if (cnt !== 2) return false;
  const isStraight = (d1 ^ 2) === d2;
  if (sh.t === 'W' && !isStraight) return false;
  if (sh.t === 'B' && isStraight) return false;
  const l1 = drawnArmLen(ed, nb, e, sh.cell, d1);
  const l2 = drawnArmLen(ed, nb, e, sh.cell, d2);
  return (l1 + l2) === sh.n;
}

/** Return index of first Shingoki clue NOT satisfied by E_ON edges in `e`, or -1 if all satisfied. */
export function firstUnsatisfiedShingoki(P, e) {
  if (!P.hasShingoki) return -1;
  for (let k = 0; k < P.shingoki.length; k++) {
    if (!isSingleShingokiSatisfied(P, e, P.shingoki[k])) return k;
  }
  return -1;
}

/** True if every Shingoki clue on `P` is satisfied by the completed loop in `e`. */
function isShingokiSatisfied(P, e) {
  return firstUnsatisfiedShingoki(P, e) < 0;
}

/** Return first Shingoki clue index left unsatisfied if `closingEdge` closes the loop now, or -1. */
export function firstUnsatisfiedShingokiOnClose(P, st, closingEdge) {
  if (!P.hasShingoki) return -1;
  const prev = st.e[closingEdge];
  st.e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedShingoki(P, st.e);
  st.e[closingEdge] = prev;
  return bad;
}

/** Contradiction check for `js/imagine.js` lookahead. */
export function shingokiContradiction(P, st) {
  if (!P.hasShingoki) return null;
  for (let k = 0; k < P.shingoki.length; k++) {
    const sh = P.shingoki[k];
    if (!hasValidShingokiPlacement(st, sh)) return { kind: 'shingoki', shIdx: k, cell: sh.cell, t: effShType(st, sh), n: sh.n };
  }
  return null;
}

// ------------------------------------------------------------ Live error states & Auto-X

/** Zero-false-positive live error & satisfied ('done') states for Shingoki circles. */
export function shingokiStates(P, marks) {
  if (!P.hasShingoki) return [];
  const e = marks.edges;
  const autoX = marks.autoE;
  let shColor = null;
  if (P.hasGrayShingoki && marks.shGrays) {
    shColor = new Uint8Array(P.N);
    for (let k = 0; k < P.shGrays.length; k++) {
      const lbl = marks.shGrays[k];
      shColor[P.shGrays[k]] = lbl === WHITE ? WHITE : lbl === BLACK ? BLACK : GRAY;
    }
  }
  const fakeSt = { e, cell: null, shColor };
  const { ed, nb } = P;
  return P.shingoki.map((sh) => {
    const t = effShType(fakeSt, sh);
    if (!hasValidShingokiPlacement(fakeSt, sh)) return 'bad';
    const c4 = sh.cell * 4;
    let d1 = -1, d2 = -1, cnt = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON) {
        if (cnt === 0) d1 = d;
        else if (cnt === 1) d2 = d;
        cnt++;
      }
    }
    if (cnt !== 2) return '';
    const isStraight = (d1 ^ 2) === d2;
    if (t === 'W' && !isStraight) return '';
    if (t === 'B' && isStraight) return '';
    const l1 = drawnArmLen(ed, nb, e, sh.cell, d1);
    const l2 = drawnArmLen(ed, nb, e, sh.cell, d2);
    if (l1 + l2 === sh.n
      && isArmCapped(P, e, autoX, sh.rayE, sh.rayV, d1, l1)
      && isArmCapped(P, e, autoX, sh.rayE, sh.rayV, d2, l2)) {
      return 'done';
    }
    return '';
  });
}

/**
 * Immediate local Auto-X bookkeeping for Shingoki (zero spoilers):
 *   1. Adjacent White clues with different `n` -> edge between them X.
 *   2. White circle with 1+ drawn edge -> both perpendicular exits X; if total drawn straight length === n -> both caps X.
 *   3. Black circle with 1 drawn edge -> opposite exit X (and if n === 2, cap after 1 step X);
 *      if 2 perpendicular drawn edges sum to n -> both caps X.
 */
function autoXShingoki(P, w, add, marks = null) {
  if (!P.hasShingoki) return;
  const { ed, nb, shingoki, shingokiAtCell, shGrayAt } = P;
  const shGrays = marks && marks.shGrays ? marks.shGrays : null;
  const effT = (sh) => {
    if (sh.t !== 'G' || !shGrays || !shGrayAt) return sh.t;
    const gk = shGrayAt[sh.cell];
    if (gk < 0) return 'G';
    const lbl = shGrays[gk];
    return lbl === WHITE ? 'W' : lbl === BLACK ? 'B' : 'G';
  };

  for (let k = 0; k < shingoki.length; k++) {
    const sh = shingoki[k];
    const t = effT(sh);
    const c4 = sh.cell * 4;
    const onDirs = [];
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0) continue;
      if (t === 'W') {
        const u = nb[c4 + d];
        const k2 = shingokiAtCell[u];
        if (k2 >= 0 && effT(shingoki[k2]) === 'W' && shingoki[k2].n !== sh.n) add(x);
      }
      if (w[x] === 1) onDirs.push(d);
    }

    if (t === 'W') {
      if (onDirs.length >= 1) {
        const d = onDirs[0];
        const [p0, p1] = PERP_DIRS[d];
        if (ed[c4 + p0] >= 0) add(ed[c4 + p0]);
        if (ed[c4 + p1] >= 0) add(ed[c4 + p1]);
      }
      if (onDirs.length === 2 && (onDirs[0] ^ 2) === onDirs[1]) {
        const [d1, d2] = onDirs;
        const l1 = drawnArmLen(ed, nb, w, sh.cell, d1);
        const l2 = drawnArmLen(ed, nb, w, sh.cell, d2);
        if (l1 + l2 === sh.n) {
          if (l1 < sh.rayE[d1].length) add(sh.rayE[d1][l1]);
          if (l2 < sh.rayE[d2].length) add(sh.rayE[d2][l2]);
        }
      }
    } else if (t === 'B') {
      for (let i = 0; i < onDirs.length; i++) {
        const d = onDirs[i];
        const opp = ed[c4 + (d ^ 2)];
        if (opp >= 0) add(opp);
        if (sh.n === 2 && sh.rayE[d].length > 1) add(sh.rayE[d][1]);
      }
      if (onDirs.length === 2 && (onDirs[0] ^ 2) !== onDirs[1]) {
        const [d1, d2] = onDirs;
        const l1 = drawnArmLen(ed, nb, w, sh.cell, d1);
        const l2 = drawnArmLen(ed, nb, w, sh.cell, d2);
        if (l1 + l2 === sh.n) {
          if (l1 < sh.rayE[d1].length) add(sh.rayE[d1][l1]);
          if (l2 < sh.rayE[d2].length) add(sh.rayE[d2][l2]);
        }
      }
    } else {
      if (sh.n === 2) {
        for (let i = 0; i < onDirs.length; i++) {
          const d = onDirs[i];
          if (sh.rayE[d].length > 1) add(sh.rayE[d][1]);
        }
      }
      if (onDirs.length === 2) {
        const [d1, d2] = onDirs;
        const l1 = drawnArmLen(ed, nb, w, sh.cell, d1);
        const l2 = drawnArmLen(ed, nb, w, sh.cell, d2);
        if (l1 + l2 === sh.n) {
          if (l1 < sh.rayE[d1].length) add(sh.rayE[d1][l1]);
          if (l2 < sh.rayE[d2].length) add(sh.rayE[d2][l2]);
        }
      }
    }
  }
}

// ------------------------------------------------------------ Human-style Shingoki rules

/**
 * Direct straight-line maximum reach along ray `d` from Shingoki clue `sh` (<= sh.n - 1),
 * stopping only at immediately visible obstacles: board edges, X marks, OFF cells,
 * vertices that already have a perpendicular segment ON, or incompatible Shingoki clues.
 * Intentionally does NOT look ahead at whether far endpoint vertices can turn 90°
 * (those deeper layout deductions belong to Medium `shingokiPlacements`).
 */
function directArmReach(P, st, sh, d) {
  const { ed, shingoki, shingokiAtCell } = P;
  const e = st.e;
  const re = sh.rayE[d], rv = sh.rayV[d];
  const [p0, p1] = PERP_DIRS[d];
  const cap = Math.min(re.length, sh.n - 1);
  let reach = 0;
  for (let s = 0; s < cap; s++) {
    const x = re[s];
    const u = rv[s + 1];
    if (e[x] === E_OFF || st.cell[u] === CELL_OFF) break;
    if (s >= 1) {
      const prev = rv[s];
      const p4 = prev * 4;
      if ((ed[p4 + p0] >= 0 && e[ed[p4 + p0]] === E_ON) || (ed[p4 + p1] >= 0 && e[ed[p4 + p1]] === E_ON)) break;
      const k2 = shingokiAtCell[prev];
      if (k2 >= 0) {
        const shT = effShType(st, sh);
        const other = shingoki[k2];
        const otherT = effShType(st, other);
        if (otherT === 'B'
          || (shT === 'W' && other.n !== sh.n)
          || (shT === 'B' && other.n >= sh.n)
          || (shT === 'G' && other.n > sh.n)) break;
      }
    }
    reach = s + 1;
  }
  return reach;
}

/** Beginner: White circle `n` that can only go straight along one axis draws both edges and blocks the other axis. */
export function findShingokiWhiteAxis(P, st) {
  if (!P.hasShingoki) return [];
  const { ed, shingoki } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < shingoki.length; k++) {
    const sh = shingoki[k];
    if (effShType(st, sh) !== 'W') continue;
    const c4 = sh.cell * 4;
    const u = ed[c4], r = ed[c4 + 1], dn = ed[c4 + 2], l = ed[c4 + 3];
    const hOn = (r >= 0 && e[r] === E_ON) || (l >= 0 && e[l] === E_ON);
    const vOn = (u >= 0 && e[u] === E_ON) || (dn >= 0 && e[dn] === E_ON);
    const rU = u >= 0 ? directArmReach(P, st, sh, 0) : 0;
    const rD = dn >= 0 ? directArmReach(P, st, sh, 2) : 0;
    const rR = r >= 0 ? directArmReach(P, st, sh, 1) : 0;
    const rL = l >= 0 ? directArmReach(P, st, sh, 3) : 0;
    const canV = !hOn && rU >= 1 && rD >= 1 && rU + rD >= sh.n;
    const canH = !vOn && rR >= 1 && rL >= 1 && rR + rL >= sh.n;
    if (canV === canH) continue;
    const [d1, d2, p0, p1] = canV ? [0, 2, 1, 3] : [1, 3, 0, 2];
    const sets = [];
    if (ed[c4 + d1] >= 0 && e[ed[c4 + d1]] === E_UNKNOWN) sets.push(['e', ed[c4 + d1], E_ON]);
    if (ed[c4 + d2] >= 0 && e[ed[c4 + d2]] === E_UNKNOWN) sets.push(['e', ed[c4 + d2], E_ON]);
    if (ed[c4 + p0] >= 0 && e[ed[c4 + p0]] === E_UNKNOWN) sets.push(['e', ed[c4 + p0], E_OFF]);
    if (ed[c4 + p1] >= 0 && e[ed[c4 + p1]] === E_UNKNOWN) sets.push(['e', ed[c4 + p1], E_OFF]);
    if (sets.length) {
      out.push({ sets, info: { shIdx: k, cell: sh.cell, n: sh.n, axis: canV ? 'v' : 'h' } });
    }
  }
  return out;
}

/**
 * Beginner: Black circle `n` must turn 90° (1 vertical + 1 horizontal arm).
 *   - If one direction on an axis is blocked (border/X) or cannot reach `n` even paired with the longest perpendicular reach,
 *     cross it out and draw the opposite direction.
 *   - If one direction on an axis is already ON, the opposite direction must be OFF.
 *   - For Black `2` (always 1+1), any forced/drawn arm also caps immediately after 1 segment.
 */
export function findShingokiBlackWall(P, st) {
  if (!P.hasShingoki) return [];
  const { ed, shingoki } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < shingoki.length; k++) {
    const sh = shingoki[k];
    if (effShType(st, sh) !== 'B') continue;
    const c4 = sh.cell * 4;
    const sets = [];
    const dirs = [];
    const blockedNoRoom = [];
    const pushUnique = (x, val) => {
      if (x < 0 || e[x] !== E_UNKNOWN) return;
      for (let i = 0; i < sets.length; i++) if (sets[i][1] === x) return;
      sets.push(['e', x, val]);
    };

    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      const opp = ed[c4 + (d ^ 2)];
      if (x >= 0 && e[x] === E_ON) {
        if (opp >= 0 && e[opp] === E_ON) continue;
        const before = sets.length;
        if (opp >= 0) pushUnique(opp, E_OFF);
        if (sh.n === 2 && sh.rayE[d].length > 1 && e[sh.rayE[d][1]] !== E_ON) pushUnique(sh.rayE[d][1], E_OFF);
        if (sets.length > before) dirs.push(d);
      } else if ((x < 0 || e[x] === E_OFF) && opp >= 0 && e[opp] !== E_OFF) {
        const oppDir = d ^ 2;
        const before = sets.length;
        pushUnique(opp, E_ON);
        if (sh.n === 2 && sh.rayE[oppDir].length > 1 && e[sh.rayE[oppDir][1]] !== E_ON) pushUnique(sh.rayE[oppDir][1], E_OFF);
        if (sets.length > before) dirs.push(oppDir);
      }
    }

    // Direct straight-line reach check: if one side of an axis cannot reach `n` even paired with the best perpendicular reach
    if (!sets.length) {
      const reach = [0, 1, 2, 3].map((d) => (ed[c4 + d] >= 0 ? directArmReach(P, st, sh, d) : 0));
      const maxH = Math.max(reach[1], reach[3]);
      const maxV = Math.max(reach[0], reach[2]);
      const canDir = [
        reach[0] >= 1 && maxH >= 1 && reach[0] + maxH >= sh.n,
        reach[1] >= 1 && maxV >= 1 && reach[1] + maxV >= sh.n,
        reach[2] >= 1 && maxH >= 1 && reach[2] + maxH >= sh.n,
        reach[3] >= 1 && maxV >= 1 && reach[3] + maxV >= sh.n,
      ];
      for (const [dA, dB] of [[0, 2], [1, 3]]) {
        if (canDir[dA] === canDir[dB]) continue;
        const good = canDir[dA] ? dA : dB;
        const bad = canDir[dA] ? dB : dA;
        const before = sets.length;
        if (ed[c4 + good] >= 0) pushUnique(ed[c4 + good], E_ON);
        if (ed[c4 + bad] >= 0) pushUnique(ed[c4 + bad], E_OFF);
        if (sh.n === 2 && sh.rayE[good].length > 1 && e[sh.rayE[good][1]] !== E_ON) pushUnique(sh.rayE[good][1], E_OFF);
        if (sets.length > before) {
          dirs.push(good);
          blockedNoRoom.push(bad);
        }
      }
    }

    if (sets.length) {
      out.push({ sets, info: { shIdx: k, cell: sh.cell, n: sh.n, dirs, blockedNoRoom } });
    }
  }
  return out;
}

/** Beginner: White circle `n` on a known straight axis pins direct-reach overlap (`ON`) and exact-length caps (`OFF`). */
export function findShingokiWhiteSpan(P, st) {
  if (!P.hasShingoki) return [];
  const { ed, nb, shingoki } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < shingoki.length; k++) {
    const sh = shingoki[k];
    if (effShType(st, sh) !== 'W') continue;
    const c4 = sh.cell * 4;
    const u = ed[c4], r = ed[c4 + 1], dn = ed[c4 + 2], l = ed[c4 + 3];
    const vOn = u >= 0 && dn >= 0 && e[u] === E_ON && e[dn] === E_ON;
    const hOn = r >= 0 && l >= 0 && e[r] === E_ON && e[l] === E_ON;
    if (!vOn && !hOn) continue;
    const d1 = vOn ? 0 : 1, d2 = vOn ? 2 : 3;

    const r1 = directArmReach(P, st, sh, d1);
    const r2 = directArmReach(P, st, sh, d2);
    if (r1 + r2 < sh.n) continue;
    const l1 = drawnArmLen(ed, nb, e, sh.cell, d1);
    const l2 = drawnArmLen(ed, nb, e, sh.cell, d2);
    const minL1 = Math.max(1, sh.n - r2);
    const minL2 = Math.max(1, sh.n - r1);

    const sets = [];
    const pushUnique = (x, val) => {
      if (x < 0 || e[x] !== E_UNKNOWN) return;
      for (let i = 0; i < sets.length; i++) if (sets[i][1] === x) return;
      sets.push(['e', x, val]);
    };
    let reason = 'cap';
    let boundDir = -1, boundMax = 0, extDir = -1, extMin = 0;
    for (let s = 0; s < minL1; s++) {
      const before = sets.length;
      pushUnique(sh.rayE[d1][s], E_ON);
      if (sets.length > before) { reason = 'reach'; boundDir = d2; boundMax = r2; extDir = d1; extMin = minL1; }
    }
    for (let s = 0; s < minL2; s++) {
      const before = sets.length;
      pushUnique(sh.rayE[d2][s], E_ON);
      if (sets.length > before && reason !== 'reach') { reason = 'reach'; boundDir = d1; boundMax = r1; extDir = d2; extMin = minL2; }
    }
    if (l1 >= 1 && l2 >= 1 && l1 + l2 === sh.n) {
      if (l1 < sh.rayE[d1].length) pushUnique(sh.rayE[d1][l1], E_OFF);
      if (l2 < sh.rayE[d2].length) pushUnique(sh.rayE[d2][l2], E_OFF);
    } else {
      if (l1 === sh.n - 1 && l1 < sh.rayE[d1].length) pushUnique(sh.rayE[d1][l1], E_OFF);
      if (l2 === sh.n - 1 && l2 < sh.rayE[d2].length) pushUnique(sh.rayE[d2][l2], E_OFF);
    }
    if (sets.length) {
      out.push({ sets, info: { shIdx: k, cell: sh.cell, n: sh.n, axis: vOn ? 'v' : 'h', reason, boundDir, boundMax, extDir, extMin } });
    }
  }
  return out;
}

/**
 * Beginner: Black circle `n` with 1 or 2 known arm directions pins direct-reach minimum extensions
 * (when the other arm's straight-line reach < n - 1) and exact-length caps along drawn arms.
 */
export function findShingokiBlackSpan(P, st) {
  if (!P.hasShingoki) return [];
  const { ed, nb, shingoki } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < shingoki.length; k++) {
    const sh = shingoki[k];
    if (effShType(st, sh) !== 'B') continue;
    const c4 = sh.cell * 4;
    let d1 = -1, d2 = -1, cntOn = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON) {
        if (cntOn === 0) d1 = d;
        else if (cntOn === 1) d2 = d;
        cntOn++;
      }
    }
    if (cntOn !== 1 && (cntOn !== 2 || (d1 ^ 2) === d2)) continue;

    const r1 = directArmReach(P, st, sh, d1);
    let r2 = 0;
    if (cntOn === 2) {
      r2 = directArmReach(P, st, sh, d2);
    } else {
      const [p0, p1] = PERP_DIRS[d1];
      r2 = Math.max(
        ed[c4 + p0] >= 0 ? directArmReach(P, st, sh, p0) : 0,
        ed[c4 + p1] >= 0 ? directArmReach(P, st, sh, p1) : 0,
      );
    }
    if (r1 + r2 < sh.n) continue;

    const l1 = drawnArmLen(ed, nb, e, sh.cell, d1);
    const l2 = cntOn === 2 ? drawnArmLen(ed, nb, e, sh.cell, d2) : 0;
    const minL1 = Math.max(1, sh.n - r2);
    const minL2 = cntOn === 2 ? Math.max(1, sh.n - r1) : 0;

    const sets = [];
    const pushUnique = (x, val) => {
      if (x < 0 || e[x] !== E_UNKNOWN) return;
      for (let i = 0; i < sets.length; i++) if (sets[i][1] === x) return;
      sets.push(['e', x, val]);
    };
    let reason = 'cap';
    let boundDir = -1, boundMax = 0, extDir = -1, extMin = 0;
    for (let s = 0; s < minL1; s++) {
      const before = sets.length;
      pushUnique(sh.rayE[d1][s], E_ON);
      if (sets.length > before) { reason = 'reach'; boundDir = d2; boundMax = r2; extDir = d1; extMin = minL1; }
    }
    if (cntOn === 2) {
      for (let s = 0; s < minL2; s++) {
        const before = sets.length;
        pushUnique(sh.rayE[d2][s], E_ON);
        if (sets.length > before && reason !== 'reach') { reason = 'reach'; boundDir = d1; boundMax = r1; extDir = d2; extMin = minL2; }
      }
      if (l1 >= 1 && l2 >= 1 && l1 + l2 === sh.n) {
        if (l1 < sh.rayE[d1].length) pushUnique(sh.rayE[d1][l1], E_OFF);
        if (l2 < sh.rayE[d2].length) pushUnique(sh.rayE[d2][l2], E_OFF);
      } else {
        if (l1 === sh.n - 1 && l1 < sh.rayE[d1].length) pushUnique(sh.rayE[d1][l1], E_OFF);
        if (l2 === sh.n - 1 && l2 < sh.rayE[d2].length) pushUnique(sh.rayE[d2][l2], E_OFF);
      }
    } else if (l1 === sh.n - 1 && l1 < sh.rayE[d1].length) {
      pushUnique(sh.rayE[d1][l1], E_OFF);
    }

    if (sets.length) {
      out.push({ sets, info: { shIdx: k, cell: sh.cell, n: sh.n, d1, d2, reason, boundDir, boundMax, extDir, extMin } });
    }
  }
  return out;
}

/**
 * Beginner: Gray Shingoki diamond `n` (either straight or 90° turn, arm sum `n`):
 *   - For Gray `2` (always 1+1), any drawn exit immediately caps after 1 segment.
 *   - With 1 or 2 drawn exits, pins direct-reach minimum extensions (when the best remaining second arm
 *     reaches < n - 1) and caps drawn arms once they hit `n` (or `n - 1` on a single arm).
 */
export function findShingokiGraySpan(P, st) {
  if (!P.hasShingoki) return [];
  const { ed, nb, shingoki } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < shingoki.length; k++) {
    const sh = shingoki[k];
    if (effShType(st, sh) !== 'G') continue;
    const c4 = sh.cell * 4;
    let d1 = -1, d2 = -1, cntOn = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON) {
        if (cntOn === 0) d1 = d;
        else if (cntOn === 1) d2 = d;
        cntOn++;
      }
    }
    if (cntOn !== 1 && cntOn !== 2) continue;

    const sets = [];
    const pushUnique = (x, val) => {
      if (x < 0 || e[x] !== E_UNKNOWN) return;
      for (let i = 0; i < sets.length; i++) if (sets[i][1] === x) return;
      sets.push(['e', x, val]);
    };

    let reason = 'cap';
    let boundDir = -1, boundMax = 0, extDir = -1, extMin = 0;

    if (sh.n === 2) {
      if (sh.rayE[d1].length > 1 && e[sh.rayE[d1][1]] !== E_ON) pushUnique(sh.rayE[d1][1], E_OFF);
      if (cntOn === 2 && sh.rayE[d2].length > 1 && e[sh.rayE[d2][1]] !== E_ON) pushUnique(sh.rayE[d2][1], E_OFF);
      if (sets.length) {
        out.push({ sets, info: { shIdx: k, cell: sh.cell, n: sh.n, d1, d2, reason: 'twoCap', boundDir, boundMax, extDir, extMin } });
      }
      continue;
    }

    const r1 = directArmReach(P, st, sh, d1);
    let r2 = 0;
    if (cntOn === 2) {
      r2 = directArmReach(P, st, sh, d2);
    } else {
      for (let d = 0; d < 4; d++) {
        if (d === d1 || ed[c4 + d] < 0) continue;
        const rd = directArmReach(P, st, sh, d);
        if (rd > r2) r2 = rd;
      }
    }
    if (r1 + r2 < sh.n) continue;

    const l1 = drawnArmLen(ed, nb, e, sh.cell, d1);
    const l2 = cntOn === 2 ? drawnArmLen(ed, nb, e, sh.cell, d2) : 0;
    const minL1 = Math.max(1, sh.n - r2);
    const minL2 = cntOn === 2 ? Math.max(1, sh.n - r1) : 0;

    for (let s = 0; s < minL1; s++) {
      const before = sets.length;
      pushUnique(sh.rayE[d1][s], E_ON);
      if (sets.length > before) { reason = 'reach'; boundDir = d2; boundMax = r2; extDir = d1; extMin = minL1; }
    }
    if (cntOn === 2) {
      for (let s = 0; s < minL2; s++) {
        const before = sets.length;
        pushUnique(sh.rayE[d2][s], E_ON);
        if (sets.length > before && reason !== 'reach') { reason = 'reach'; boundDir = d1; boundMax = r1; extDir = d2; extMin = minL2; }
      }
      if (l1 >= 1 && l2 >= 1 && l1 + l2 === sh.n) {
        if (l1 < sh.rayE[d1].length) pushUnique(sh.rayE[d1][l1], E_OFF);
        if (l2 < sh.rayE[d2].length) pushUnique(sh.rayE[d2][l2], E_OFF);
      } else {
        if (l1 === sh.n - 1 && l1 < sh.rayE[d1].length) pushUnique(sh.rayE[d1][l1], E_OFF);
        if (l2 === sh.n - 1 && l2 < sh.rayE[d2].length) pushUnique(sh.rayE[d2][l2], E_OFF);
      }
    } else if (l1 === sh.n - 1 && l1 < sh.rayE[d1].length) {
      pushUnique(sh.rayE[d1][l1], E_OFF);
    }

    if (sets.length) {
      out.push({ sets, info: { shIdx: k, cell: sh.cell, n: sh.n, d1, d2, reason, boundDir, boundMax, extDir, extMin } });
    }
  }
  return out;
}

function scanShingokiAll(P, st, opts) {
  const sc = opts && opts.stepCache;
  if (sc && sc.shingokiScan) return sc.shingokiScan;
  const rows = [];
  for (let k = 0; k < P.shingoki.length; k++) {
    const sh = P.shingoki[k];
    const t = effShType(st, sh);
    const pls = placementsFor(st, sh);
    const res = intersectTwoArmClue(P, st, sh, pls);
    if (res.count === 0) continue;
    let emit = null, mv = null;
    if (res.sets.length) {
      emit = preferRayCaps(sh, res.sets);
      mv = classifyTwoArmMoves(P, st, sh, emit);
    }
    rows.push({ k, sh, t, pls, ...res, emit, mv });
  }
  if (sc) sc.shingokiScan = rows;
  return rows;
}

function findShingokiByKind(P, st, kind, opts) {
  if (!P.hasShingoki) return [];
  const fast = Boolean(opts && opts.fast);
  const rows = scanShingokiAll(P, st, opts);
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const { k, sh, t, pls, count, hasH, hasV, hasC, emit, mv } = rows[i];
    if (kind === 'grayMustTurn') {
      if (t === 'G' && !hasH && !hasV && hasC) {
        let maxH = 0, maxV = 0;
        if (!fast) {
          const b = summarizeTwoArmBounds(P, st, sh, pls);
          maxH = (b.dirReach[1] >= 1 && b.dirReach[3] >= 1) ? (b.dirReach[1] + b.dirReach[3]) : 0;
          maxV = (b.dirReach[0] >= 1 && b.dirReach[2] >= 1) ? (b.dirReach[0] + b.dirReach[2]) : 0;
        }
        out.push({ sets: [['sg', sh.cell, BLACK]], info: { shIdx: k, cell: sh.cell, t, n: sh.n, maxH, maxV, count } });
      }
      continue;
    }
    if (kind === 'grayMustStraight') {
      if (t === 'G' && !hasC && (hasH || hasV)) {
        let maxV1 = 0, maxH1 = 0, bestTurn = 0;
        if (!fast) {
          const b = summarizeTwoArmBounds(P, st, sh, pls);
          maxV1 = Math.max(b.dirReach[0], b.dirReach[2]);
          maxH1 = Math.max(b.dirReach[1], b.dirReach[3]);
          bestTurn = (maxV1 >= 1 && maxH1 >= 1) ? (maxV1 + maxH1) : 0;
        }
        const axis = hasV && !hasH ? 'v' : hasH && !hasV ? 'h' : 'either';
        out.push({ sets: [['sg', sh.cell, WHITE]], info: { shIdx: k, cell: sh.cell, t, n: sh.n, axis, bestTurn, maxV1, maxH1, count } });
      }
      continue;
    }
    if (!emit) continue;
    if (kind === 'whiteAxisFit') {
      if (t === 'W' && mv.cntOn === 0 && ((hasH && !hasV) || (!hasH && hasV))) {
        let badReach = 0;
        if (!fast) {
          const b = summarizeTwoArmBounds(P, st, sh, pls);
          badReach = hasV ? (b.dirReach[1] + b.dirReach[3]) : (b.dirReach[0] + b.dirReach[2]);
        }
        out.push({ sets: emit, info: { shIdx: k, cell: sh.cell, t, n: sh.n, axis: hasV ? 'v' : 'h', badReach, count } });
      }
    } else if (kind === 'blackExitBlock') {
      if (t === 'B' && mv.incOffDirs.length > 0) {
        let dirMax = 0, perpMax = 0;
        if (!fast) {
          const b = summarizeTwoArmBounds(P, st, sh, pls);
          const d0 = mv.incOffDirs[0];
          const [p0, p1] = PERP_DIRS[d0];
          dirMax = b.dirReach[d0];
          perpMax = Math.max(b.dirReach[p0], b.dirReach[p1]);
        }
        out.push({ sets: emit, info: { shIdx: k, cell: sh.cell, t, n: sh.n, blockedDirs: mv.incOffDirs, dirMax, perpMax, count } });
      }
    } else if (kind === 'grayExitBlock') {
      if (t === 'G' && mv.incOffDirs.length > 0) {
        let dirMax = 0, otherMax = 0;
        if (!fast) {
          const b = summarizeTwoArmBounds(P, st, sh, pls);
          const d0 = mv.incOffDirs[0];
          dirMax = b.dirReach[d0];
          for (let d = 0; d < 4; d++) if (d !== d0 && b.dirReach[d] > otherMax) otherMax = b.dirReach[d];
        }
        out.push({ sets: emit, info: { shIdx: k, cell: sh.cell, t, n: sh.n, blockedDirs: mv.incOffDirs, dirMax, otherMax, count } });
      }
    } else if (kind === 'overshootCap') {
      if (mv.incOnDirs.length === 0 && mv.incOffDirs.length === 0 && mv.rayOffDirs.length > 0 && mv.rayOnDirs.length === 0) {
        const d0 = mv.rayOffDirs[0];
        const armMax = fast ? 0 : summarizeTwoArmBounds(P, st, sh, pls).maxLen[d0];
        out.push({ sets: emit, info: { shIdx: k, cell: sh.cell, t, n: sh.n, dirs: mv.rayOffDirs, armMax, count } });
      }
    } else if (kind === 'blackReach') {
      if (t === 'B' && mv.incOffDirs.length === 0 && (mv.rayOnDirs.length > 0 || mv.hasMidStraight)) {
        const d0 = mv.rayOnDirs.length ? mv.rayOnDirs[0] : -1;
        let armMin = 0, otherMax = 0;
        if (!fast) {
          const b = summarizeTwoArmBounds(P, st, sh, pls);
          armMin = d0 >= 0 ? b.minLen[d0] : 0;
          otherMax = d0 >= 0 ? Math.max(b.maxLen[PERP_DIRS[d0][0]], b.maxLen[PERP_DIRS[d0][1]]) : 0;
        }
        out.push({ sets: emit, info: { shIdx: k, cell: sh.cell, t, n: sh.n, dirs: mv.rayOnDirs, armMin, otherMax, count } });
      }
    } else if (kind === 'grayReach') {
      if (t === 'G' && mv.incOffDirs.length === 0 && (mv.rayOnDirs.length > 0 || mv.incOnDirs.length > 0 || mv.hasMidStraight)) {
        const d0 = mv.rayOnDirs.length ? mv.rayOnDirs[0] : (mv.incOnDirs.length ? mv.incOnDirs[0] : -1);
        let armMin = 0, otherMax = 0, withoutDirMax = 0;
        if (!fast) {
          const b = summarizeTwoArmBounds(P, st, sh, pls);
          armMin = d0 >= 0 ? b.minLen[d0] : 0;
          for (let d = 0; d < 4; d++) if (d !== d0 && b.maxLen[d] > otherMax) otherMax = b.maxLen[d];
          if (d0 >= 0 && mv.incOnDirs.length > 0) {
            const rem = [];
            for (let d = 0; d < 4; d++) if (d !== d0) rem.push(b.dirReach[d]);
            rem.sort((a, c) => c - a);
            withoutDirMax = (rem[0] >= 1 && rem[1] >= 1) ? (rem[0] + rem[1]) : 0;
          }
        }
        out.push({
          sets: emit,
          info: {
            shIdx: k, cell: sh.cell, t, n: sh.n,
            dirs: mv.rayOnDirs, incDirs: mv.incOnDirs, armMin, otherMax, withoutDirMax, count,
          },
        });
      }
    } else {
      const layouts = !fast && count <= 3 ? collectTwoArmLayouts(st, pls, 3) : null;
      out.push({ sets: emit, info: { shIdx: k, cell: sh.cell, t, n: sh.n, count, layouts } });
    }
  }
  return out;
}

/** Medium (weight 8): a white Shingoki circle cannot fit length n on one axis, forcing the other straight axis. */
export function findShingokiWhiteAxisFit(P, st, opts) { return findShingokiByKind(P, st, 'whiteAxisFit', opts); }

/** Medium (weight 9): a gray Shingoki diamond cannot fit length n straight on either axis, forcing a 90° turn. */
export function findShingokiGrayMustTurn(P, st, opts) { return findShingokiByKind(P, st, 'grayMustTurn', opts); }

/** Medium (weight 9): a gray Shingoki diamond cannot reach sum n by turning 90°, forcing a straight run. */
export function findShingokiGrayMustStraight(P, st, opts) { return findShingokiByKind(P, st, 'grayMustStraight', opts); }

/** Medium (weight 10): leaving a black Shingoki circle in a direction cannot pair with any perpendicular arm to sum to n. */
export function findShingokiBlackExitBlock(P, st, opts) { return findShingokiByKind(P, st, 'blackExitBlock', opts); }

/** Medium (weight 10): leaving a gray Shingoki diamond in a direction cannot pair with any other arm to sum to n. */
export function findShingokiGrayExitBlock(P, st, opts) { return findShingokiByKind(P, st, 'grayExitBlock', opts); }

/** Medium (weight 11): extending an arm would overshoot n or leave no valid 90° turn at its end. */
export function findShingokiOvershootCap(P, st, opts) { return findShingokiByKind(P, st, 'overshootCap', opts); }

/** Medium (weight 12): bounded perpendicular reach on a black Shingoki circle forces extending the active arm. */
export function findShingokiBlackReach(P, st, opts) { return findShingokiByKind(P, st, 'blackReach', opts); }

/** Medium (weight 12): bounded reach on a gray Shingoki diamond forces a required exit or arm extension. */
export function findShingokiGrayReach(P, st, opts) { return findShingokiByKind(P, st, 'grayReach', opts); }

/** Medium (weight 14): fallback when all remaining valid layouts of one Shingoki circle agree on a forced edge. */
export function findShingokiPlacements(P, st, opts) { return findShingokiByKind(P, st, 'fallback', opts); }

export function findShingokiPair(P, st, opts) {
  if (!P.hasShingoki) return [];
  const pairOpts = opts
    ? { ...opts, getPlacements: placementsFor, includeWatchEdges: true }
    : { getPlacements: placementsFor, includeWatchEdges: true };
  return findTwoArmPair(P, st, P.shingoki, P._eshOff, P._eshData, pairOpts);
}

/**
 * Hard (weight 27): Shingoki forced-arm early mini-loop (`shingokiNoEarlyClose`):
 *   - 1 drawn arm: taking another exit `d` that forces arm `d` (or the already-drawn arm `dOn`) to extend
 *     to meet sum `n` directly into the other end of its path closes an early mini-loop -> cross out `d`.
 *   - Unresolved gray diamond: if its only feasible straight (white) placement closes an early mini-loop,
 *     it cannot be white -> label dark (`['sg', cell, BLACK]`).
 */
export function findShingokiNoEarlyClose(P, st, opts = null) {
  if (!P.hasShingoki) return [];
  const { ed, nb, shingoki } = P;
  const e = st.e;
  const { find, size, loopCount, cycleRoot } = onComponents(P, st, opts);
  if (cycleRoot >= 0) return [];
  const out = [];

  for (let k = 0; k < shingoki.length; k++) {
    const sh = shingoki[k];
    const t = effShType(st, sh);
    const c4 = sh.cell * 4;
    const onDirs = [];
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON) onDirs.push(d);
    }

    // Subcase A: unresolved gray Shingoki whose ONLY feasible straight placement closes an early mini-loop -> BLACK
    if (t === 'G' && sh.placementsW && sh.placementsW.length) {
      let onlyW = null, cntW = 0;
      for (let i = 0; i < sh.placementsW.length; i++) {
        if (twoArmPlacementFeasible(st, sh.placementsW[i])) {
          onlyW = sh.placementsW[i];
          if (++cntW > 1) break;
        }
      }
      if (cntW === 1 && onlyW) {
        const { d1, l1, d2, l2 } = onlyW;
        const end1 = sh.rayV[d1][l1], end2 = sh.rayV[d2][l2];
        if (onCount(P, st, end1) === 1 && onCount(P, st, end2) === 1) {
          const ra = find(end1);
          if (ra === find(end2) && size[ra] >= 2) {
            const pathVerts = [];
            for (let s = l1; s >= 1; s--) pathVerts.push(sh.rayV[d1][s]);
            pathVerts.push(sh.cell);
            for (let s = 1; s <= l2; s++) pathVerts.push(sh.rayV[d2][s]);
            let ok = true, newEdges = 0, extraLoop = 0, addedV = 0;
            for (let i = 0; i < pathVerts.length; i++) {
              const v = pathVerts[i];
              if (st.cell[v] === CELL_OFF) { ok = false; break; }
              if (i > 0 && i < pathVerts.length - 1) {
                const oc = onCount(P, st, v);
                if (oc > 0) {
                  const ePrev = ed[v * 4 + (i <= l1 ? d1 : d2)];
                  const eNext = ed[v * 4 + (i < l1 ? (d1 ^ 2) : d2)];
                  const alongOn = (ePrev >= 0 && e[ePrev] === E_ON ? 1 : 0) + (eNext >= 0 && e[eNext] === E_ON ? 1 : 0);
                  if (oc !== alongOn) { ok = false; break; }
                } else {
                  addedV++;
                  if (st.cell[v] === LOOP) extraLoop++;
                }
              }
            }
            if (ok) {
              for (let s = 0; s < l1; s++) if (e[sh.rayE[d1][s]] === E_UNKNOWN) newEdges++;
              for (let s = 0; s < l2; s++) if (e[sh.rayE[d2][s]] === E_UNKNOWN) newEdges++;
              if (newEdges >= 2) {
                let compsOk = true;
                const seenR = new Set([ra]);
                let compSum = size[ra];
                for (let i = 1; i < pathVerts.length - 1; i++) {
                  const v = pathVerts[i];
                  if (onCount(P, st, v) > 0) {
                    const rv = find(v);
                    if (rv === ra) { compsOk = false; break; }
                    if (!seenR.has(rv)) { seenR.add(rv); compSum += size[rv]; }
                  }
                }
                const covered = compSum + extraLoop;
                const totalV = compSum + addedV;
                if (compsOk && (covered < loopCount || (P.fullBoard && totalV < P.activeCount))) {
                  out.push({
                    sets: [['sg', sh.cell, BLACK]],
                    info: { shIdx: k, cell: sh.cell, t, n: sh.n, mode: 'grayWhiteClose', end1, end2, axis: d1 === 0 || d1 === 2 ? 'v' : 'h' },
                  });
                  continue;
                }
              }
            }
          }
        }
      }
    }

    if (onDirs.length !== 1) continue;
    const dOn = onDirs[0];
    const ra = find(sh.cell);
    if (size[ra] < 2) continue;
    const lOn = drawnArmLen(ed, nb, e, sh.cell, dOn);
    const rOn = directArmReach(P, st, sh, dOn);

    for (let d = 0; d < 4; d++) {
      if (d === dOn) continue;
      if (t === 'W' && (d ^ 2) !== dOn) continue;
      if (t === 'B' && (d ^ 2) === dOn) continue;
      const x1 = ed[c4 + d];
      if (x1 < 0 || e[x1] !== E_UNKNOWN) continue;
      const rD = directArmReach(P, st, sh, d);

      // Subcase 1: taking exit d forces arm d straight to at least minLen = sh.n - rOn >= 2 into other end of ra
      const minLen = sh.n - rOn;
      if (minLen >= 2 && minLen <= rD && minLen <= sh.rayE[d].length) {
        let ok = true, extraLoop = 0;
        for (let s = 0; s < minLen; s++) {
          if (e[sh.rayE[d][s]] !== E_UNKNOWN) { ok = false; break; }
          if (s < minLen - 1) {
            const v = sh.rayV[d][s + 1];
            if (onCount(P, st, v) !== 0 || st.cell[v] === CELL_OFF) { ok = false; break; }
            if (st.cell[v] === LOOP) extraLoop++;
          }
        }
        const endV = sh.rayV[d][minLen];
        if (ok && onCount(P, st, endV) === 1 && find(endV) === ra) {
          const covered = size[ra] + extraLoop;
          const totalV = size[ra] + (minLen - 1);
          if (covered < loopCount || (P.fullBoard && totalV < P.activeCount)) {
            out.push({
              sets: [['e', x1, E_OFF]],
              info: { shIdx: k, cell: sh.cell, t, n: sh.n, mode: 'extendNew', dir: d, minLen, target: endV, edge: x1 },
            });
            continue;
          }
        }
      }

      // Subcase 2: taking exit d caps arm d at rD, forcing drawn arm dOn to reach minOn = sh.n - rD > lOn
      const minOn = sh.n - rD;
      if (minOn > lOn && minOn <= rOn && minOn <= sh.rayE[dOn].length) {
        let ok = true, extraLoop = 0;
        for (let s = lOn; s < minOn; s++) {
          if (e[sh.rayE[dOn][s]] !== E_UNKNOWN) { ok = false; break; }
          if (s < minOn - 1) {
            const v = sh.rayV[dOn][s + 1];
            if (onCount(P, st, v) !== 0 || st.cell[v] === CELL_OFF) { ok = false; break; }
            if (st.cell[v] === LOOP) extraLoop++;
          }
        }
        const cur = sh.rayV[dOn][lOn];
        const endOn = sh.rayV[dOn][minOn];
        const nxtD = sh.rayV[d][1];
        if (ok && onCount(P, st, cur) === 1 && onCount(P, st, endOn) === 1 && onCount(P, st, nxtD) === 1) {
          const rb = find(nxtD);
          if (rb === find(endOn) && rb !== ra) {
            const covered = size[ra] + size[rb] + extraLoop;
            const totalV = size[ra] + size[rb] + (minOn - lOn - 1);
            if (covered < loopCount || (P.fullBoard && totalV < P.activeCount)) {
              out.push({
                sets: [['e', x1, E_OFF]],
                info: { shIdx: k, cell: sh.cell, t, n: sh.n, mode: 'extendDrawn', dir: d, drawnDir: dOn, minOn, target: endOn, edge: x1 },
              });
            }
          }
        }
      }
    }
  }
  return out;
}

/** Easy Shingoki step helper for `js/imagine.js` lookahead chains. */
export function findEasyShingokiStep(P, st, tryEmit) {
  for (const h of findShingokiWhiteAxis(P, st)) {
    const step = tryEmit('shingokiWhiteAxis', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findShingokiBlackWall(P, st)) {
    const step = tryEmit('shingokiBlackWall', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findShingokiWhiteSpan(P, st)) {
    const step = tryEmit('shingokiWhiteSpan', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findShingokiBlackSpan(P, st)) {
    const step = tryEmit('shingokiBlackSpan', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findShingokiGraySpan(P, st)) {
    const step = tryEmit('shingokiGraySpan', h.sets, h.info);
    if (step) return step;
  }
  return null;
}

/** Medium Shingoki step helper for `js/imagine.js` lookahead chains. */
export function findMediumShingokiStep(P, st, tryEmit) {
  const opts = { fast: true, stepCache: Object.create(null) };
  for (const [id, fn] of [
    ['shingokiWhiteAxisFit', findShingokiWhiteAxisFit],
    ['shingokiGrayMustTurn', findShingokiGrayMustTurn],
    ['shingokiGrayMustStraight', findShingokiGrayMustStraight],
    ['shingokiBlackExitBlock', findShingokiBlackExitBlock],
    ['shingokiGrayExitBlock', findShingokiGrayExitBlock],
    ['shingokiOvershootCap', findShingokiOvershootCap],
    ['shingokiBlackReach', findShingokiBlackReach],
    ['shingokiGrayReach', findShingokiGrayReach],
    ['shingokiPlacements', findShingokiPlacements],
  ]) {
    for (const h of fn(P, st, opts)) {
      const step = tryEmit(id, h.sets, h.info);
      if (step) return step;
    }
  }
  return null;
}

const SHINGOKI_RULES = [
  {
    id: 'shingokiWhiteAxis',
    tier: 'Beginner',
    weight: 2,
    find: findShingokiWhiteAxis,
    label: 'a white Shingoki diamond blocked on one axis must go straight along the other',
  },
  {
    id: 'shingokiBlackWall',
    tier: 'Beginner',
    weight: 3,
    find: findShingokiBlackWall,
    label: 'a dark Shingoki diamond must turn 90°, so blocking one side forces the opposite exit (and caps a dark 2 at length 1)',
  },
  {
    id: 'shingokiWhiteSpan',
    tier: 'Beginner',
    weight: 5,
    find: findShingokiWhiteSpan,
    label: 'a white Shingoki diamond on a known straight axis pins the forced overlap or cap of its length-n run',
  },
  {
    id: 'shingokiBlackSpan',
    tier: 'Beginner',
    weight: 5,
    find: findShingokiBlackSpan,
    label: 'a dark Shingoki diamond turning along known arms pins the forced extensions or caps for arm sum n',
  },
  {
    id: 'shingokiGraySpan',
    tier: 'Beginner',
    weight: 5,
    find: findShingokiGraySpan,
    label: 'a gray Shingoki diamond with known arm(s) pins forced extensions or length-n caps (and caps a gray 2 at length 1)',
  },
  {
    id: 'shingokiWhiteAxisFit',
    tier: 'Medium',
    weight: 8,
    find: findShingokiWhiteAxisFit,
    label: 'a white Shingoki diamond cannot fit a valid length-n run on one axis, forcing the perpendicular axis',
  },
  {
    id: 'shingokiGrayMustTurn',
    tier: 'Medium',
    weight: 9,
    find: findShingokiGrayMustTurn,
    label: 'a gray Shingoki diamond cannot fit a valid straight length-n run on either axis, forcing a 90° turn',
  },
  {
    id: 'shingokiGrayMustStraight',
    tier: 'Medium',
    weight: 9,
    find: findShingokiGrayMustStraight,
    label: 'a gray Shingoki diamond cannot reach sum n by turning 90°, forcing it to go straight through',
  },
  {
    id: 'shingokiBlackExitBlock',
    tier: 'Medium',
    weight: 10,
    find: findShingokiBlackExitBlock,
    label: 'a dark Shingoki diamond blocks any exit that cannot pair with a perpendicular arm to sum to n',
  },
  {
    id: 'shingokiGrayExitBlock',
    tier: 'Medium',
    weight: 10,
    find: findShingokiGrayExitBlock,
    label: 'a gray Shingoki diamond blocks any exit that cannot pair with another arm to sum to n',
  },
  {
    id: 'shingokiOvershootCap',
    tier: 'Medium',
    weight: 11,
    find: findShingokiOvershootCap,
    label: 'extending a Shingoki arm further would overshoot length n or leave no valid turn at its end',
  },
  {
    id: 'shingokiBlackReach',
    tier: 'Medium',
    weight: 12,
    find: findShingokiBlackReach,
    label: 'bounded perpendicular reach on a dark Shingoki diamond forces extending the active arm toward sum n',
  },
  {
    id: 'shingokiGrayReach',
    tier: 'Medium',
    weight: 12,
    find: findShingokiGrayReach,
    label: 'bounded reach on a gray Shingoki diamond forces a required exit or active arm extension toward sum n',
  },
  {
    id: 'shingokiPlacements',
    tier: 'Medium',
    weight: 14,
    find: findShingokiPlacements,
    label: 'every remaining valid length-n layout for a Shingoki diamond shares a forced edge',
  },
  {
    id: 'shingokiNoEarlyClose',
    tier: 'Hard',
    weight: 27,
    find: findShingokiNoEarlyClose,
    label: 'a Shingoki diamond cannot take an exit (or straight gray-white split) whose forced arm extension to sum n would close an early mini-loop',
  },
  {
    id: 'shingokiPair',
    tier: 'Hard',
    weight: 42,
    find: findShingokiPair,
    label: 'two neighboring Shingoki diamonds interact: choosing or ruling out an exit on one forces arms that leave its neighbor unable to reach sum n',
  },
];

// ------------------------------------------------------------ Explanations & chain prose

function describeShingokiChainStep(P, s, { cellName, edgeName, joinList }) {
  const { rule, info, sets } = s;
  if (!rule.startsWith('shingoki')) return null;
  const loc = cellName(P, info.cell);
  const act = formatChainEdgeSets(P, sets, edgeName, joinList);
  switch (rule) {
    case 'shingokiWhiteAxis':
      return `white Shingoki ${info.n} at ${loc} must go straight ${info.axis === 'v' ? 'vertically' : 'horizontally'} (${act})`;
    case 'shingokiBlackWall':
      if (info.blockedNoRoom && info.blockedNoRoom.length) {
        const badStr = info.blockedNoRoom.map((d) => DIR_WORD[d]).join(' or ');
        return `dark Shingoki ${info.n} at ${loc} cannot fit going ${badStr}, so it ${act}`;
      }
      return `dark Shingoki ${info.n} at ${loc} must turn, so it ${act}`;
    case 'shingokiWhiteSpan':
      return `white Shingoki ${info.n} going straight ${info.axis === 'v' ? 'vertically' : 'horizontally'} at ${loc} ${act}`;
    case 'shingokiBlackSpan': {
      const dirPhrase = info.d2 >= 0
        ? `turning ${DIR_WORD[info.d1]} and ${DIR_WORD[info.d2]}`
        : `going ${DIR_WORD[info.d1]}`;
      return `dark Shingoki ${info.n} ${dirPhrase} at ${loc} ${act}`;
    }
    case 'shingokiGraySpan': {
      const dirPhrase = info.d2 >= 0
        ? `going ${DIR_WORD[info.d1]} and ${DIR_WORD[info.d2]}`
        : `going ${DIR_WORD[info.d1]}`;
      return `gray Shingoki ${info.n} ${dirPhrase} at ${loc} ${act}`;
    }
    case 'shingokiWhiteAxisFit':
      return `white Shingoki ${info.n} at ${loc} cannot fit length ${info.n} ${info.axis === 'v' ? 'horizontally' : 'vertically'}, so it ${act}`;
    case 'shingokiGrayMustTurn':
      return `gray Shingoki ${info.n} at ${loc} cannot fit length ${info.n} straight, so it must be dark`;
    case 'shingokiGrayMustStraight':
      return `gray Shingoki ${info.n} at ${loc} cannot sum to ${info.n} by turning, so it must be white`;
    case 'shingokiBlackExitBlock':
      return `dark Shingoki ${info.n} at ${loc} cannot reach sum ${info.n} going ${(info.blockedDirs || []).map((d) => DIR_WORD[d]).join(' or ')} (${act})`;
    case 'shingokiGrayExitBlock':
      return `gray Shingoki ${info.n} at ${loc} cannot reach sum ${info.n} going ${(info.blockedDirs || []).map((d) => DIR_WORD[d]).join(' or ')} (${act})`;
    case 'shingokiOvershootCap': {
      const col = info.t === 'W' ? 'white' : info.t === 'B' ? 'dark' : 'gray';
      return `${col} Shingoki ${info.n} at ${loc} would overshoot ${info.n} going ${(info.dirs || []).map((d) => DIR_WORD[d]).join(' or ')} (${act})`;
    }
    case 'shingokiBlackReach':
      return `dark Shingoki ${info.n} at ${loc} must extend ${(info.dirs || []).map((d) => DIR_WORD[d]).join(' and ') || 'further'} to sum to ${info.n} (${act})`;
    case 'shingokiGrayReach':
      return `gray Shingoki ${info.n} at ${loc} must use ${(info.dirs?.length ? info.dirs : info.incDirs || []).map((d) => DIR_WORD[d]).join(' and ') || 'further'} to sum to ${info.n} (${act})`;
    case 'shingokiPlacements': {
      const col = info.t === 'W' ? 'white' : info.t === 'B' ? 'dark' : 'gray';
      return info.count === 1
        ? `the only remaining valid layout for ${col} Shingoki ${info.n} at ${loc} ${act}`
        : `every remaining valid layout for ${col} Shingoki ${info.n} at ${loc} ${act}`;
    }
    case 'shingokiNoEarlyClose': {
      const col = info.t === 'W' ? 'white' : info.t === 'B' ? 'dark' : 'gray';
      if (info.mode === 'grayWhiteClose') {
        return `gray Shingoki ${info.n} at ${loc} going straight as white would close an early mini-loop, so it must be dark`;
      }
      return `${col} Shingoki ${info.n} at ${loc} cannot extend into an early mini-loop (${act})`;
    }
    case 'shingokiPair': {
      const colA = info.clueA.t === 'W' ? 'white' : info.clueA.t === 'B' ? 'dark' : 'gray';
      const colB = info.clueB.t === 'W' ? 'white' : info.clueB.t === 'B' ? 'dark' : 'gray';
      return `${colA} Shingoki ${info.clueA.n} at ${loc} and neighboring ${colB} Shingoki ${info.clueB.n} at ${cellName(P, info.otherCell)} force an edge (${act})`;
    }
    default:
      return null;
  }
}

function explainShingokiStep(P, { rule, info, targets }, { cellName, edgeName, describeMarks, roles, nudgeRoles, st }) {
  if (!rule.startsWith('shingoki')) return null;
  if (roles && info.cell !== undefined) {
    roles.clue.push(info.cell);
    nudgeRoles?.clue.push(info.cell);
  }
  const loc = cellName(P, info.cell);
  switch (rule) {
    case 'shingokiWhiteAxis': {
      const ax = info.axis === 'v' ? 'vertically' : 'horizontally';
      const other = info.axis === 'v' ? 'horizontally' : 'vertically';
      return {
        nudge: `Look at the white ${info.n} at ${loc} — check which straight axis can still fit length ${info.n}.`,
        text: `The white Shingoki ${info.n} at ${loc} cannot fit a length-${info.n} straight segment ${other}, so it must run ${ax}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'shingokiBlackWall': {
      if (info.blockedNoRoom && info.blockedNoRoom.length) {
        const badStr = info.blockedNoRoom.map((d) => DIR_WORD[d]).join(' or ');
        return {
          nudge: `Look at the dark ${info.n} at ${loc} — check which directions still have enough room to sum to ${info.n}.`,
          text: `The dark Shingoki ${info.n} at ${loc} cannot reach total length ${info.n} going ${badStr}, which forces: ${describeMarks(P, targets)}.`,
        };
      }
      return {
        nudge: `Look at the dark ${info.n} at ${loc} — a dark Shingoki diamond must turn 90°.`,
        text: `The dark Shingoki ${info.n} at ${loc} must turn 90° (one vertical arm and one horizontal arm), which forces: ${describeMarks(P, targets)}.`,
      };
    }
    case 'shingokiWhiteSpan': {
      const ax = info.axis === 'v' ? 'vertically' : 'horizontally';
      if (info.reason === 'reach' && info.boundDir >= 0 && info.extDir >= 0) {
        return {
          nudge: `Look at the white ${info.n} at ${loc} — check how far it can reach going ${DIR_WORD[info.boundDir]}.`,
          text: `The white Shingoki ${info.n} at ${loc} can reach at most ${info.boundMax} going ${DIR_WORD[info.boundDir]}, so going ${DIR_WORD[info.extDir]} must reach at least ${info.extMin}: ${describeMarks(P, targets)}.`,
        };
      }
      return {
        nudge: `Look at the white ${info.n} at ${loc} — check whether its length-${info.n} straight run is already full.`,
        text: `The white Shingoki ${info.n} at ${loc} already reaches its full length ${info.n} ${ax}, so cap its ends: ${describeMarks(P, targets)}.`,
      };
    }
    case 'shingokiBlackSpan': {
      if (info.reason === 'reach' && info.extDir >= 0) {
        const boundPhrase = info.boundDir >= 0
          ? `going ${DIR_WORD[info.boundDir]}`
          : ((info.extDir & 1) === 0 ? 'horizontally' : 'vertically');
        return {
          nudge: `Look at the dark ${info.n} at ${loc} — check how far its other arm can reach ${boundPhrase}.`,
          text: `The dark Shingoki ${info.n} at ${loc} can reach at most ${info.boundMax} ${boundPhrase}, so going ${DIR_WORD[info.extDir]} must reach at least ${info.extMin}: ${describeMarks(P, targets)}.`,
        };
      }
      const dirPhrase = info.d2 >= 0
        ? `turning ${DIR_WORD[info.d1]} and ${DIR_WORD[info.d2]}`
        : `going ${DIR_WORD[info.d1]}`;
      return {
        nudge: `Look at the dark ${info.n} at ${loc} — check whether its arms already hit the length limit for ${info.n}.`,
        text: `The dark Shingoki ${info.n} at ${loc} (${dirPhrase}) cannot extend further without exceeding total length ${info.n}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'shingokiWhiteAxisFit': {
      const goodAx = info.axis === 'v' ? 'vertically' : 'horizontally';
      const badAx = info.axis === 'v' ? 'horizontally' : 'vertically';
      const badDirs = info.axis === 'v' ? [1, 3] : [0, 2];
      let text = null;
      if (st && info.shIdx !== undefined && P.shingoki?.[info.shIdx]) {
        const sh = P.shingoki[info.shIdx];
        if (info.n === 2) {
          for (const d of badDirs) {
            const hit = sh.rayV[d][1];
            const cont = hit >= 0 ? drawnArmLen(P.ed, P.nb, st.e, hit, d) : 0;
            if (cont > 0) {
              if (roles) roles.focus.push(hit);
              text = `If the white Shingoki 2 at ${loc} ran ${badAx}, it would join the drawn line at ${cellName(P, hit)} (length at least ${2 + cont}, already over 2), so it must run ${goodAx}: ${describeMarks(P, targets)}.`;
              break;
            }
          }
        }
      }
      if (!text) {
        const why = info.badReach !== undefined && info.badReach < info.n
          ? `only has ${info.badReach} open segments ${badAx}`
          : `cannot fit a length-${info.n} straight run that turns at both ends ${badAx}`;
        text = `The white Shingoki ${info.n} at ${loc} ${why}, so it must run ${goodAx}: ${describeMarks(P, targets)}.`;
      }
      return {
        nudge: `Look at the white ${info.n} at ${loc} — check whether a valid length-${info.n} run fits ${badAx}.`,
        text,
      };
    }
    case 'shingokiBlackExitBlock': {
      const dirs = info.blockedDirs || [];
      const badStr = dirs.map((d) => DIR_WORD[d]).join(' or ');
      let text = null;
      if (dirs.length === 1 && st && info.shIdx !== undefined && P.shingoki?.[info.shIdx]) {
        const sh = P.shingoki[info.shIdx];
        const d = dirs[0];
        const [p0, p1] = PERP_DIRS[d];
        const c4 = sh.cell * 4;
        const pDrawn = (P.ed[c4 + p0] >= 0 && st.e[P.ed[c4 + p0]] === E_ON)
          ? drawnArmLen(P.ed, P.nb, st.e, sh.cell, p0)
          : (P.ed[c4 + p1] >= 0 && st.e[P.ed[c4 + p1]] === E_ON)
            ? drawnArmLen(P.ed, P.nb, st.e, sh.cell, p1)
            : 0;
        const maxArm = sh.n - Math.max(1, pDrawn);
        const hit = sh.rayV[d][1];
        const cont = hit >= 0 ? drawnArmLen(P.ed, P.nb, st.e, hit, d) : 0;
        const minRun = 1 + cont;
        const opp = d ^ 2;
        const oppOpen = P.ed[c4 + opp] >= 0 && st.e[P.ed[c4 + opp]] === E_UNKNOWN;
        const hasOppCap = targets.segOff.some((x) => x !== P.ed[c4 + d] && sh.rayE[opp].includes(x));
        const oppStepNote = hasOppCap && maxArm > 0 ? ` (at most ${maxArm} ${maxArm === 1 ? 'step' : 'steps'})` : '';
        const tail = oppOpen
          ? `, so it must go ${DIR_WORD[opp]}${oppStepNote} — ${describeMarks(P, targets)}`
          : `, so ${describeMarks(P, targets)}`;
        if (cont > 0 && minRun > maxArm) {
          if (roles && hit >= 0) roles.focus.push(hit);
          const totalMin = pDrawn > 0 ? minRun + pDrawn : minRun;
          const overPhrase = pDrawn > 0 && minRun <= sh.n
            ? `giving total length at least ${totalMin} (over ${sh.n})`
            : `giving a segment of length at least ${minRun} (already over ${sh.n})`;
          text = `If the dark Shingoki ${info.n} at ${loc} went ${badStr}, it would join the drawn line at ${cellName(P, hit)}, ${overPhrase}${tail}.`;
        } else if (info.dirMax !== undefined && info.dirMax + info.perpMax < info.n) {
          text = `If the dark Shingoki ${info.n} at ${loc} went ${badStr}, it could reach at most ${info.dirMax} ${badStr} and ${info.perpMax} perpendicularly (less than ${info.n})${tail}.`;
        } else if (maxArm === 1) {
          const fail = legFailureReason(P, st, sh.rayE, sh.rayV, d, 1);
          if (fail && fail.end >= 0 && roles) roles.focus.push(fail.end);
          if (fail && fail.why === 'endDead') {
            text = `If the dark Shingoki ${info.n} at ${loc} went ${badStr}, it could not turn at ${cellName(P, fail.end)} without exceeding length ${info.n}${tail}.`;
          } else if (fail && fail.why === 'endFull') {
            text = `If the dark Shingoki ${info.n} at ${loc} went ${badStr}, it would create a 3-way branch at ${cellName(P, fail.end)}${tail}.`;
          }
        }
      }
      if (!text) {
        const reachNote = dirs.length === 1 && info.dirMax !== undefined && info.dirMax + info.perpMax < info.n
          ? `could reach at most ${info.dirMax} ${badStr} and ${info.perpMax} perpendicularly (less than ${info.n})`
          : `could not pair with any valid perpendicular arm to sum to ${info.n}`;
        text = `If the dark Shingoki ${info.n} at ${loc} went ${badStr}, it ${reachNote}, so ${describeMarks(P, targets)}.`;
      }
      return {
        nudge: `Look at the dark ${info.n} at ${loc} — check what happens if it goes ${badStr}.`,
        text,
      };
    }
    case 'shingokiGraySpan': {
      if (info.reason === 'twoCap') {
        return {
          nudge: `Look at the gray 2 at ${loc} — both of its arms must have length 1.`,
          text: `The gray Shingoki 2 at ${loc} must have two length-1 arms (whether straight or turning), so cap its drawn arm after 1 step: ${describeMarks(P, targets)}.`,
        };
      }
      if (info.reason === 'reach' && info.extDir >= 0) {
        const boundPhrase = info.boundDir >= 0
          ? `going ${DIR_WORD[info.boundDir]}`
          : 'in any other direction';
        return {
          nudge: `Look at the gray ${info.n} at ${loc} — check how far its other arm can reach ${boundPhrase}.`,
          text: `The gray Shingoki ${info.n} at ${loc} can reach at most ${info.boundMax} ${boundPhrase}, so going ${DIR_WORD[info.extDir]} must reach at least ${info.extMin}: ${describeMarks(P, targets)}.`,
        };
      }
      return {
        nudge: `Look at the gray ${info.n} at ${loc} — check whether its arms already hit the length limit for ${info.n}.`,
        text: `The gray Shingoki ${info.n} at ${loc} cannot extend further without exceeding total length ${info.n}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'shingokiGrayMustTurn': {
      let why;
      if (info.maxH === 0 && info.maxV === 0) {
        why = 'cannot go straight horizontally or vertically';
      } else if (info.maxH === 0 && info.maxV > 0 && info.maxV < info.n) {
        why = `cannot go straight horizontally and can reach at most ${info.maxV} vertically (less than ${info.n})`;
      } else if (info.maxV === 0 && info.maxH > 0 && info.maxH < info.n) {
        why = `cannot go straight vertically and can reach at most ${info.maxH} horizontally (less than ${info.n})`;
      } else if (info.maxH > 0 && info.maxV > 0 && info.maxH < info.n && info.maxV < info.n) {
        why = `can reach at most ${info.maxH} horizontally and ${info.maxV} vertically straight (less than ${info.n})`;
      } else {
        why = `cannot fit a valid straight length-${info.n} segment horizontally or vertically`;
      }
      return {
        nudge: `Look at the gray ${info.n} at ${loc} — check whether it can still go straight with total length ${info.n}.`,
        text: `The gray Shingoki ${info.n} at ${loc} ${why}, so it must turn 90° (like a dark diamond): ${describeMarks(P, targets)}.`,
      };
    }
    case 'shingokiGrayMustStraight': {
      const axPhrase = info.axis === 'v' ? 'vertically' : info.axis === 'h' ? 'horizontally' : 'straight';
      const why = info.bestTurn > 0 && info.bestTurn < info.n
        ? `can reach at most ${info.bestTurn} by turning 90° (${info.maxV1} vertically + ${info.maxH1} horizontally, less than ${info.n})`
        : `cannot reach sum ${info.n} by turning 90°`;
      return {
        nudge: `Look at the gray ${info.n} at ${loc} — check whether turning 90° can still reach total length ${info.n}.`,
        text: `The gray Shingoki ${info.n} at ${loc} ${why}, so it must go straight ${axPhrase} (like a white diamond): ${describeMarks(P, targets)}.`,
      };
    }
    case 'shingokiGrayExitBlock': {
      const dirs = info.blockedDirs || [];
      const badStr = dirs.map((d) => DIR_WORD[d]).join(' or ');
      let text = null;
      if (dirs.length === 1 && st && info.shIdx !== undefined && P.shingoki?.[info.shIdx]) {
        const sh = P.shingoki[info.shIdx];
        const d = dirs[0];
        const c4 = sh.cell * 4;
        let drawnOther = 0;
        for (let od = 0; od < 4; od++) {
          if (od !== d && P.ed[c4 + od] >= 0 && st.e[P.ed[c4 + od]] === E_ON) {
            drawnOther = drawnArmLen(P.ed, P.nb, st.e, sh.cell, od);
            break;
          }
        }
        const maxArm = sh.n - Math.max(1, drawnOther);
        const hit = sh.rayV[d][1];
        const cont = hit >= 0 ? drawnArmLen(P.ed, P.nb, st.e, hit, d) : 0;
        const minRun = 1 + cont;
        if (cont > 0 && minRun > maxArm) {
          if (roles && hit >= 0) roles.focus.push(hit);
          const totalMin = drawnOther > 0 ? minRun + drawnOther : minRun;
          const overPhrase = drawnOther > 0 && minRun <= sh.n
            ? `giving total length at least ${totalMin} (over ${sh.n})`
            : `giving a segment of length at least ${minRun} (already over ${sh.n})`;
          text = `If the gray Shingoki ${info.n} at ${loc} went ${badStr}, it would join the drawn line at ${cellName(P, hit)}, ${overPhrase}, so ${describeMarks(P, targets)}.`;
        } else if (info.dirMax !== undefined && info.dirMax + info.otherMax < info.n) {
          text = `If the gray Shingoki ${info.n} at ${loc} went ${badStr}, it could reach at most ${info.dirMax} ${badStr} and ${info.otherMax} in any other direction (less than ${info.n}), so ${describeMarks(P, targets)}.`;
        } else if (maxArm === 1) {
          const fail = legFailureReason(P, st, sh.rayE, sh.rayV, d, 1);
          if (fail && fail.end >= 0 && roles) roles.focus.push(fail.end);
          if (fail && fail.why === 'endDead') {
            text = `If the gray Shingoki ${info.n} at ${loc} went ${badStr}, it could not turn at ${cellName(P, fail.end)} without exceeding length ${info.n}, so ${describeMarks(P, targets)}.`;
          } else if (fail && fail.why === 'endFull') {
            text = `If the gray Shingoki ${info.n} at ${loc} went ${badStr}, it would create a 3-way branch at ${cellName(P, fail.end)}, so ${describeMarks(P, targets)}.`;
          }
        }
      }
      if (!text) {
        const reachNote = dirs.length === 1 && info.dirMax !== undefined && info.dirMax + info.otherMax < info.n
          ? `could reach at most ${info.dirMax} ${badStr} and ${info.otherMax} in any other direction (less than ${info.n})`
          : `could not pair with any valid second arm to sum to ${info.n}`;
        text = `If the gray Shingoki ${info.n} at ${loc} went ${badStr}, it ${reachNote}, so ${describeMarks(P, targets)}.`;
      }
      return {
        nudge: `Look at the gray ${info.n} at ${loc} — check what happens if it goes ${badStr}.`,
        text,
      };
    }
    case 'shingokiOvershootCap': {
      const col = info.t === 'W' ? 'White' : info.t === 'B' ? 'Dark' : 'Gray';
      const ds = (info.dirs || []).map((d) => DIR_WORD[d]).join(' or ');
      const detail = info.dirs?.length === 1 && info.armMax > 0
        ? `can extend at most ${info.armMax} ${ds} (to keep sum ${info.n} with a valid end turn)`
        : `cannot extend further ${ds} without exceeding length ${info.n} or losing its end turn`;
      return {
        nudge: `Look at the ${col.toLowerCase()} ${info.n} at ${loc} — check the maximum valid length going ${ds}.`,
        text: `${col} Shingoki ${info.n} at ${loc} ${detail}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'shingokiBlackReach': {
      const ds = (info.dirs || []).map((d) => DIR_WORD[d]).join(' and ');
      const dirPhrase = ds ? `going ${ds}` : 'along its active arm';
      const detail = info.otherMax > 0 && info.armMin > 0
        ? `its perpendicular arm can reach at most ${info.otherMax}, so ${dirPhrase} must reach at least ${info.armMin}`
        : `its perpendicular reach is bounded, so ${dirPhrase} must extend further to reach sum ${info.n}`;
      return {
        nudge: `Look at the dark ${info.n} at ${loc} — check the longest valid perpendicular arm to see how far it must extend.`,
        text: `At dark Shingoki ${info.n} (${loc}), ${detail}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'shingokiGrayReach': {
      if (info.incDirs?.length && !info.dirs?.length) {
        const ds = info.incDirs.map((d) => DIR_WORD[d]).join(' and ');
        const why = info.incDirs.length === 1 && info.withoutDirMax > 0 && info.withoutDirMax < info.n
          ? `without going ${ds}, the remaining directions can pair to at most ${info.withoutDirMax} (less than ${info.n})`
          : `every remaining way to sum to ${info.n} must leave ${ds}`;
        return {
          nudge: `Look at the gray ${info.n} at ${loc} — check whether it can sum to ${info.n} without going ${ds}.`,
          text: `At gray Shingoki ${info.n} (${loc}), ${why}: ${describeMarks(P, targets)}.`,
        };
      }
      const ds = (info.dirs || []).map((d) => DIR_WORD[d]).join(' and ');
      const dirPhrase = ds ? `going ${ds}` : 'along its active arm';
      const detail = info.otherMax > 0 && info.armMin > 0
        ? `its other arm can reach at most ${info.otherMax}, so ${dirPhrase} must reach at least ${info.armMin}`
        : `its other arm reach is bounded, so ${dirPhrase} must extend further to reach sum ${info.n}`;
      return {
        nudge: `Look at the gray ${info.n} at ${loc} — check how far its other arm can reach to see how far it must extend.`,
        text: `At gray Shingoki ${info.n} (${loc}), ${detail}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'shingokiPlacements': {
      const col = info.t === 'W' ? 'white' : info.t === 'B' ? 'dark' : 'gray';
      const desc = formatTwoArmLayouts(info.layouts);
      const lead = desc && info.count === 1
        ? `Only one split remains for the ${col} Shingoki ${info.n} at ${loc} (${desc})`
        : desc
          ? `Only ${info.count} splits remain for the ${col} Shingoki ${info.n} at ${loc} (${desc}), and ${info.count === 2 ? 'both' : 'all'} force`
          : `Every surviving split for the ${col} Shingoki ${info.n} at ${loc} requires`;
      return {
        nudge: `Look at the ${col} ${info.n} at ${loc} — compare the remaining ways to split length ${info.n}.`,
        text: `${lead}: ${describeMarks(P, targets)}.`,
      };
    }
    case 'shingokiNoEarlyClose': {
      const col = info.t === 'W' ? 'white' : info.t === 'B' ? 'dark' : 'gray';
      if (info.mode === 'grayWhiteClose') {
        if (roles) {
          roles.path.push(info.end1, info.end2);
          nudgeRoles?.path.push(info.end1, info.end2);
        }
        const ax = info.axis === 'v' ? 'vertically' : 'horizontally';
        return {
          nudge: `Look at the gray ${info.n} at ${loc} — what happens if it goes straight ${ax} as a white diamond?`,
          text: `If the gray Shingoki ${info.n} at ${loc} were white, its only straight ${ax} length-${info.n} run joins ${cellName(P, info.end1)} and ${cellName(P, info.end2)} into an early mini-loop — so label ${loc} dark.`,
        };
      }
      if (roles && info.target !== undefined) {
        roles.path.push(info.cell, info.target);
        nudgeRoles?.path.push(info.cell, info.target);
      }
      if (info.mode === 'extendDrawn') {
        return {
          nudge: `Look at the ${col} ${info.n} at ${loc} — what happens if it goes ${DIR_WORD[info.dir]}?`,
          text: `Going ${DIR_WORD[info.dir]} at the ${col} Shingoki ${info.n} (${loc}) forces its ${DIR_WORD[info.drawnDir]} arm to extend to length ${info.minOn} into ${cellName(P, info.target)} to reach sum ${info.n}, closing an early mini-loop: ${describeMarks(P, targets)}.`,
        };
      }
      return {
        nudge: `Look at the ${col} ${info.n} at ${loc} and the other end of its path at ${cellName(P, info.target)} — what happens if it goes ${DIR_WORD[info.dir]}?`,
        text: `Going ${DIR_WORD[info.dir]} from the ${col} Shingoki ${info.n} (${loc}) forces a straight length-${info.minLen} arm (to reach sum ${info.n}) into ${cellName(P, info.target)}, closing an early mini-loop: ${describeMarks(P, targets)}.`,
      };
    }
    case 'shingokiPair': {
      if (roles && info.otherCell !== undefined) {
        roles.problem.push(info.otherCell);
        nudgeRoles?.focus.push(info.otherCell);
      }
      const clA = info.clueA, clB = info.clueB;
      const tA = effShType(st, clA), tB = effShType(st, clB);
      const colA = tA === 'W' ? 'white' : tA === 'B' ? 'dark' : 'gray';
      const colB = tB === 'W' ? 'white' : tB === 'B' ? 'dark' : 'gray';
      const locB = cellName(P, info.otherCell);
      const hyp = info.forceVal === E_ON
        ? `Leaving ${edgeName(P, info.edge)} blank`
        : `Drawing ${edgeName(P, info.edge)}`;
      const forcedA = describeTwoArmPairForced(info, P, edgeName);
      const breakB = tB === 'W'
        ? `unable to form a length-${clB.n} straight run`
        : tB === 'B'
          ? `unable to turn with arms summing to ${clB.n}`
          : `unable to form arms summing to ${clB.n}`;
      const nudge = info.dir >= 0
        ? `Check how the ${colA} ${clA.n} at ${loc} and ${colB} ${clB.n} at ${locB} interact if ${loc} ${info.forceVal === E_ON ? 'avoids going' : 'goes'} ${DIR_WORD[info.dir]}.`
        : `Check how the ${colA} ${clA.n} at ${loc} and ${colB} ${clB.n} at ${locB} interact around ${edgeName(P, info.edge)}.`;
      return {
        nudge,
        text: `${hyp} forces the ${colA} Shingoki ${clA.n} at ${loc} ${forcedA}, leaving the ${colB} Shingoki ${clB.n} at ${locB} ${breakB}: ${describeMarks(P, targets)}.`,
      };
    }
    default:
      return null;
  }
}

export const shingokiVariant = {
  id: 'shingoki',
  name: 'Shingoki',
  field: 'shingoki',
  ruleFlag: 'shingokiOnly',
  closeInfoKey: 'shIdx',
  active: (P) => Boolean(P && P.hasShingoki),
  stateKey: 'shingokiState',
  helpCardId: 'help-card-shingoki-white',
  helpCardIds: ['help-card-shingoki-white', 'help-card-shingoki-black', 'help-card-shingoki-gray'],
  helpCardsFor(P) {
    if (!P || !P.hasShingoki) {
      return { 'help-card-shingoki-white': false, 'help-card-shingoki-black': false, 'help-card-shingoki-gray': false };
    }
    let hasW = false, hasB = false, hasG = false;
    for (let k = 0; k < P.shingoki.length; k++) {
      const t = P.shingoki[k].t;
      if (t === 'W') hasW = true;
      else if (t === 'B') hasB = true;
      else if (t === 'G') hasG = true;
    }
    return {
      'help-card-shingoki-white': hasW,
      'help-card-shingoki-black': hasB,
      'help-card-shingoki-gray': hasG,
    };
  },
  helpClause: 'visiting every Shingoki diamond',
  guideAnchor: '#variant-shingoki',
  hintClueLabel: 'the Shingoki diamond',
  hasVertexClueAt: (P, i) => Boolean(P.hasShingoki && P.shingokiAtCell[i] >= 0),
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasShingoki
    && (rule.startsWith('shingoki') || (roles && roles.clue && roles.clue.some((i) => P.shingokiAtCell[i] >= 0))),
  ),
  docSection: {
    id: 'variant-shingoki',
    title: 'Shingoki',
    icon: '🚦',
    summaryMd: 'Every numbered diamond sits on an intersection that the single closed loop must visit. **White diamonds** must go **straight through**; **dark diamonds** must **turn 90°**. In both cases, the number gives the **sum of the two straight segment lengths** leaving the diamond. White diamonds also carry diagonal opposite Inside/Outside parity and dark diamonds carry 3-to-1 corner parity (`faceClue`).',
    summaryHtml: 'Every numbered diamond sits on an intersection that the single closed loop must visit. <b>White diamonds</b> must go <b>straight through</b>; <b>dark diamonds</b> must <b>turn 90°</b>. In both cases, the number gives the <b>sum of the two straight segment lengths</b> leaving the diamond. White diamonds also carry diagonal opposite Inside/Outside parity and dark diamonds carry 3-to-1 corner parity (<a href="#faceClue"><code>faceClue</code></a>).',
  },
  compile: compileShingoki,
  serialize: serializeShingoki,
  parseToken: parseShingokiToken,
  symmetry: symmetryShingoki,
  rotateCW: rotateShingokiCW,
  isSatisfied: isShingokiSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedShingokiOnClose,
  propagateClue: propagateShingokiClue,
  clueStates: shingokiStates,
  autoX: autoXShingoki,
  autoXIterative: false,
  requiredCells: (P) => P.shingoki.map((sh) => sh.cell),
  rules: SHINGOKI_RULES,
  explain: explainShingokiStep,
  describeChainStep: describeShingokiChainStep,
  vertexParity(P, st = null) {
    if (!P.hasShingoki) return null;
    const straight = [], turn = [], diagPairs = [];
    for (let k = 0; k < P.shingoki.length; k++) {
      const sh = P.shingoki[k];
      const t = effShType(st, sh);
      if (t === 'W') {
        straight.push({ cell: sh.cell, r: sh.r, c: sh.c, reason: { kind: 'shingokiStraightDiag', cell: sh.cell } });
      } else if (t === 'B') {
        turn.push({ cell: sh.cell, r: sh.r, c: sh.c, kind: 'shingokiBlackDiag' });
      } else if (st && sh.placementsB && sh.placementsB.length) {
        let canUR = false, canDR = false, canDL = false, canUL = false;
        const pls = sh.placementsB;
        for (let i = 0; i < pls.length; i++) {
          const pl = pls[i];
          if (!twoArmPlacementFeasible(st, pl)) continue;
          if (pl.d1 === 0 && pl.d2 === 1) canUR = true;
          else if (pl.d1 === 1 && pl.d2 === 2) canDR = true;
          else if (pl.d1 === 2 && pl.d2 === 3) canDL = true;
          else if (pl.d1 === 3 && pl.d2 === 0) canUL = true;
        }
        const nwse = !canUR && !canDL;
        const nesw = !canUL && !canDR;
        if (nwse || nesw) {
          const turnsNWSE = [];
          if (canUL) turnsNWSE.push('up-left');
          if (canDR) turnsNWSE.push('down-right');
          const turnsNESW = [];
          if (canUR) turnsNESW.push('up-right');
          if (canDL) turnsNESW.push('down-left');
          diagPairs.push({
            cell: sh.cell,
            r: sh.r,
            c: sh.c,
            nwse,
            nesw,
            reasonNWSE: { kind: 'shingokiGrayDiag', cell: sh.cell, n: sh.n, turns: turnsNWSE },
            reasonNESW: { kind: 'shingokiGrayDiag', cell: sh.cell, n: sh.n, turns: turnsNESW },
          });
        }
      }
    }
    return { straight, turn, diagPairs };
  },
  describeParityLink(P, reason, dst, col, { cellName, faceName, EXT }) {
    if (reason.kind === 'shingokiStraightDiag') {
      return `flipping diagonally across white Shingoki diamond ${cellName(P, reason.cell)} makes ${dst} ${col}`;
    }
    if (reason.kind === 'shingokiGrayDiag') {
      const cn = cellName(P, reason.cell);
      const turns = reason.turns || [];
      const why = turns.length
        ? `which goes straight if white, or can only turn ${turns.join(' or ')} if dark`
        : 'where no dark turn fits so it must go straight';
      return `across gray Shingoki diamond ${cn} (${why}), flipping diagonally makes ${dst} ${col}`;
    }
    if (reason.kind === 'shingokiBlackDiag') {
      const cn = cellName(P, reason.cell);
      if (reason.from && reason.from.length === 2) {
        const place = (f) => (f === EXT ? 'the outside border' : faceName(P, f));
        const [u, v] = reason.from;
        const rel = reason.sameKnown ? 'the same side' : 'opposite sides';
        return `around dark Shingoki diamond ${cn} (3-to-1 corner), ${place(u)} and ${place(v)} are on ${rel}, so the opposite diagonal makes ${dst} ${col}`;
      }
      return `by the 3-to-1 corner rule at dark Shingoki diamond ${cn}, ${dst} is ${col}`;
    }
    return null;
  },
  faceParityCopy(P, clueCells, edgeStr) {
    if (!P.hasShingoki || !clueCells.some((c) => P.shingokiAtCell[c] >= 0)) return null;
    return {
      heading: 'Shingoki shading',
      nudge: `Look at ${edgeStr} and the highlighted Shingoki diamond — use diagonal opposite (white) or 3-to-1 corner (dark) Inside/Outside shading.`,
    };
  },
  printLegend(puzzles, icon) {
    const hasW = puzzles.some((p) => p && p.shingoki?.some((s) => s.t === 'W'));
    const hasB = puzzles.some((p) => p && p.shingoki?.some((s) => s.t === 'B'));
    const hasG = puzzles.some((p) => p && p.shingoki?.some((s) => s.t === 'G'));
    if (!hasW && !hasB && !hasG) return null;
    const out = [];
    if (hasW) {
      out.push({
        id: 'shingoki-white',
        cardId: 'help-card-shingoki-white',
        icon: icon('<polygon points="8,1.2 14.8,8 8,14.8 1.2,8" fill="#fff" stroke="#111" stroke-width="1.5" stroke-linejoin="round"/><text x="8" y="8.4" font-size="7" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">3</text>'),
        text: 'Go straight; number = straight segment length',
      });
    }
    if (hasB) {
      out.push({
        id: 'shingoki-black',
        cardId: 'help-card-shingoki-black',
        icon: icon('<polygon points="8,1.2 14.8,8 8,14.8 1.2,8" fill="#111" stroke="#111" stroke-width="1.5" stroke-linejoin="round"/><text x="8" y="8.4" font-size="7" font-weight="700" fill="#fff" text-anchor="middle" dominant-baseline="central">5</text>'),
        text: 'Turn 90°; number = sum of both arms',
      });
    }
    if (hasG) {
      out.push({
        id: 'shingoki-gray',
        cardId: 'help-card-shingoki-gray',
        icon: icon('<polygon points="8,1.2 14.8,8 8,14.8 1.2,8" fill="#d4d4d4" stroke="#111" stroke-width="1.5" stroke-dasharray="2.2 1.4" stroke-linejoin="round"/><text x="8" y="8.4" font-size="7" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">4</text>'),
        text: 'Straight or turn 90°; number = sum of both arms',
      });
    }
    return out;
  },
  describeCloseTarget(P, info, { cellName }) {
    const sh = info.shIdx !== undefined && info.shIdx >= 0 && P.shingoki ? P.shingoki[info.shIdx] : null;
    if (!sh) return null;
    const col = sh.t === 'W' ? 'white' : sh.t === 'B' ? 'dark' : 'gray';
    return { label: `the ${col} Shingoki ${sh.n} at ${cellName(P, sh.cell)}`, cells: [sh.cell] };
  },
  describeBroke(P, broke, { cellName }) {
    if (broke.kind !== 'shingoki') return null;
    const sh = P.shingoki && P.shingoki[broke.shIdx];
    const cell = sh ? sh.cell : broke.cell;
    const t = broke.t || (sh ? sh.t : 'G');
    const n = sh ? sh.n : broke.n;
    const col = t === 'W' ? 'white' : t === 'B' ? 'dark' : 'gray';
    return {
      text: `the ${col} Shingoki ${n} at ${cellName(P, cell)} has no valid length-${n} layout`,
      cells: [cell],
      area: [],
    };
  },
  preservesSymmetry(P, def, cellMap) {
    for (let i = 0; i < P.N; i++) {
      const k1 = P.shingokiAtCell[i];
      const k2 = P.shingokiAtCell[cellMap[i]];
      if ((k1 >= 0) !== (k2 >= 0)) return false;
      if (k1 >= 0 && (P.shingoki[k1].t !== P.shingoki[k2].t || P.shingoki[k1].n !== P.shingoki[k2].n)) return false;
    }
    return true;
  },
  auditLabel: 'Shingoki circles',
  auditSeed: 78912,
  auditRaw(raw, { allVoids, seenCircles }) {
    const seenS = new Set();
    const maxW = Math.max(raw.rows, raw.cols) - 1;
    const maxB = (raw.rows - 1) + (raw.cols - 1);
    for (const sh of raw.shingoki || []) {
      if (sh.t !== 'W' && sh.t !== 'B' && sh.t !== 'G') return `bad shingoki type "${sh.t}"`;
      if (!Number.isInteger(sh.r) || !Number.isInteger(sh.c) || sh.r < 0 || sh.r >= raw.rows || sh.c < 0 || sh.c >= raw.cols) {
        return 'shingoki clue outside the board';
      }
      const maxN = sh.t === 'W' ? maxW : maxB;
      if (!Number.isInteger(sh.n) || sh.n < 2 || sh.n > maxN) return `bad shingoki number ${sh.t}${sh.n}`;
      const idx = sh.r * raw.cols + sh.c;
      if (seenS.has(idx)) return 'duplicate shingoki clue';
      seenS.add(idx);
      if (allVoids.has(idx)) return 'shingoki clue on void/castle cell';
      if (seenCircles.has(idx)) return 'shingoki clue collides with circle clue';
    }
    return null;
  },
  badKeyPrefix: 'sh',
  renderLayer: 'overlay',
  renderBoard(P, { S, vx, vy, states, show, marks }) {
    let g = '';
    const r = S * 0.365;
    const shGrays = marks && marks.shGrays ? marks.shGrays : null;
    const shGrayAt = P.shGrayAt || null;
    for (let k = 0; k < P.shingoki.length; k++) {
      const cl = P.shingoki[k];
      const cx = vx(cl.c), cy = vy(cl.r);
      const fs = (S * (cl.n >= 10 ? 0.27 : 0.33)).toFixed(1);
      let kind = cl.t === 'W' ? 'w' : cl.t === 'B' ? 'b' : 'g';
      let labeled = '';
      if (cl.t === 'G' && shGrays && shGrayAt) {
        const gk = shGrayAt[cl.cell];
        const lbl = gk >= 0 ? shGrays[gk] : 0;
        if (lbl === WHITE) { kind = 'w'; labeled = ' shingoki-labeled'; }
        else if (lbl === BLACK) { kind = 'b'; labeled = ' shingoki-labeled'; }
      }
      const st = states[k] === 'bad' && show.has(`sh${k}`) ? ' bad' : (states[k] === 'done' ? ' done' : '');
      const pts = `${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`;
      g += `<polygon class="shingoki-${kind}${labeled}${st}" points="${pts}"/>`;
      g += `<text class="shingoki-text-${kind}${st}" x="${cx}" y="${cy}" font-size="${fs}">${cl.n}</text>`;
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    const r = 0.37;
    for (const cl of P.shingoki) {
      const fs = cl.n >= 10 ? 0.30 : 0.36;
      const fill = cl.t === 'W' ? '#fff' : cl.t === 'B' ? INK : '#d4d4d4';
      const textFill = cl.t === 'B' ? '#fff' : INK;
      const dash = cl.t === 'G' ? ' stroke-dasharray="0.16 0.11"' : '';
      const pts = `${cl.c},${(cl.r - r).toFixed(3)} ${(cl.c + r).toFixed(3)},${cl.r} ${cl.c},${(cl.r + r).toFixed(3)} ${(cl.c - r).toFixed(3)},${cl.r}`;
      g += `<polygon class="shingoki-circle" points="${pts}" fill="${fill}" stroke="${INK}" stroke-width="0.065"${dash} stroke-linejoin="round"/>`;
      g += `<text class="shingoki-text" x="${cl.c}" y="${cl.r}" font-size="${fs}" font-weight="700" fill="${textFill}" text-anchor="middle" dominant-baseline="central">${cl.n}</text>`;
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const r = S * 0.365;
    for (const cl of P.shingoki) {
      const cx = vx(cl.c), cy = vy(cl.r);
      const fs = (S * (cl.n >= 10 ? 0.27 : 0.33)).toFixed(1);
      const fill = cl.t === 'W' ? '#ffffff' : cl.t === 'B' ? '#180a24' : '#b4bcc8';
      const stroke = cl.t === 'B' ? '#180a24' : cl.t === 'G' ? '#475569' : '#7e22ce';
      const dash = cl.t === 'G' ? ' stroke-dasharray="4 2.5"' : '';
      const textFill = cl.t === 'B' ? '#ffffff' : cl.t === 'G' ? '#111827' : '#1a0b2e';
      const pts = `${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`;
      g += `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="2"${dash} stroke-linejoin="round"/>`;
      g += `<text x="${cx}" y="${cy}" font-size="${fs}" font-weight="700" fill="${textFill}" text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif">${cl.n}</text>`;
    }
    return g;
  },
};
