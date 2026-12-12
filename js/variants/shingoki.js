// Shingoki constraint module (pure logic, no DOM).
//
// Rules: each clue is a white (`t: 'W'`, CSV `r:c:SW<n>`) or black (`t: 'B'`, CSV `r:c:SB<n>`)
// circle containing a positive integer `n >= 2` on a grid intersection `(r, c)`.
// The single closed loop must visit every circle:
//   * White circle `n`: must pass STRAIGHT through the circle; that straight segment has total length `n`.
//   * Black circle `n`: must TURN 90° at the circle; the SUM of the two orthogonal straight arms
//     leaving that corner equals `n` (each arm has length >= 1).

import {
  DIR_WORD, PERP_DIRS, CORNERS,
  buildVertexRays, drawnArmLen, buildTwoArmPlacement, twoArmPlacementFeasible,
  collectPlacementWatchEdges, buildEdgeWakeCSR, propagateTwoArmClue, intersectTwoArmClue,
  isArmCapped, formatChainEdgeSets,
} from './_segment_rays.js';

const E_UNKNOWN = 0, E_ON = 1, E_OFF = 2;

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
  let shingokiAtCell = null;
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
      if (t !== 'W' && t !== 'B') throw new Error(`bad shingoki type "${t}" at ${r},${c}`);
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
      shingoki.push({ r, c, t, n, cell, rayE: null, rayV: null, placements: [], watchEdges: null });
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
      //     (cannot be Black; if White, its number must equal `segLen`).
      //   - Endpoint vertex (`s === len`) turns 90° with incoming arm length `segLen`
      //     (cannot be White; if Black, its sum must satisfy `other.n > segLen`).
      const cellOk = (u, s, len) => {
        const k2 = shingokiAtCell[u];
        if (k2 < 0) return true;
        const other = shingoki[k2];
        const segLen = t === 'W' ? n : len;
        if (s < len) return other.t === 'W' && other.n === segLen;
        return other.t === 'B' && other.n > segLen;
      };

      const placements = [];
      if (t === 'W') {
        for (let a = 1; a < n; a++) {
          const plV = buildTwoArmPlacement(P, rayE, rayV, 'V', 0, a, 2, n - a, cellOk);
          if (plV) placements.push(plV);
        }
        for (let a = 1; a < n; a++) {
          const plH = buildTwoArmPlacement(P, rayE, rayV, 'H', 1, a, 3, n - a, cellOk);
          if (plH) placements.push(plH);
        }
      } else {
        for (let ci = 0; ci < 4; ci++) {
          const [d1, d2] = CORNERS[ci];
          const max1 = Math.min(n - 1, rayE[d1].length);
          const min1 = Math.max(1, n - rayE[d2].length);
          for (let a = min1; a <= max1; a++) {
            const plC = buildTwoArmPlacement(P, rayE, rayV, 'C', d1, a, d2, n - a, cellOk);
            if (plC) placements.push(plC);
          }
        }
      }

      sh.placements = placements;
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
  P.shingokiImpossible = shingokiImpossible;
  P._eshOff = _eshOff;
  P._eshData = _eshData;
  P._shEdgeMask = _shEdgeMask;
}

/** Serialize Shingoki clues into CSV tokens `r:c:SW<n>` / `r:c:SB<n>`. */
export function serializeShingoki(p, parts) {
  for (const sh of p.shingoki || []) parts.push(`${sh.r}:${sh.c}:S${sh.t}${sh.n}`);
}

/** Parse a Shingoki CSV token `(r, c, tag, acc)`. Returns true if matched. */
export function parseShingokiToken(r, c, tag, acc) {
  if (tag.length < 3 || tag[0] !== 'S' || (tag[1] !== 'W' && tag[1] !== 'B')) return false;
  const n = Number(tag.slice(2));
  if (!Number.isInteger(n) || n < 2) return false;
  acc.shingoki.push({ r, c, t: tag[1], n });
  return true;
}

/** Symmetry serialization for Shingoki clues under dihedral transform `(swap, flipR, flipC)`. */
export function symmetryShingoki(p, swap, flipR, flipC) {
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
export function rotateShingokiCW(P) {
  const R = P.rows;
  return (P.shingoki || []).map((sh) => ({ r: sh.c, c: R - 1 - sh.r, t: sh.t, n: sh.n }));
}

// ------------------------------------------------------------ Placement feasibility & exact propagator

/** True if Shingoki clue `sh` has at least one feasible placement in `st`. */
export function hasValidShingokiPlacement(st, sh) {
  const pls = sh.placements;
  for (let i = 0; i < pls.length; i++) {
    if (twoArmPlacementFeasible(st, pls[i])) return true;
  }
  return false;
}

/** Exact solver propagator for Shingoki clue index `k` (called from `js/logic.js` `propagate()`). */
export function propagateShingokiClue(P, st, k, setEdge) {
  return propagateTwoArmClue(P, st, P.shingoki[k], setEdge);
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
  if (sh.t === 'W' ? !isStraight : isStraight) return false;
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
export function isShingokiSatisfied(P, e) {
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
    if (!hasValidShingokiPlacement(st, sh)) return { kind: 'shingoki', shIdx: k, cell: sh.cell, t: sh.t, n: sh.n };
  }
  return null;
}

// ------------------------------------------------------------ Live error states & Auto-X

/** Zero-false-positive live error & satisfied ('done') states for Shingoki circles. */
export function shingokiStates(P, marks) {
  if (!P.hasShingoki) return [];
  const e = marks.edges;
  const autoX = marks.autoX;
  const fakeSt = { e, cell: null };
  const { ed, nb } = P;
  return P.shingoki.map((sh) => {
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
    if (sh.t === 'W' ? !isStraight : isStraight) return '';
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
export function autoXShingoki(P, w, add) {
  if (!P.hasShingoki) return;
  const { ed, nb, shingoki, shingokiAtCell } = P;

  for (let k = 0; k < shingoki.length; k++) {
    const sh = shingoki[k];
    const c4 = sh.cell * 4;
    const onDirs = [];
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0) continue;
      if (sh.t === 'W') {
        const u = nb[c4 + d];
        const k2 = shingokiAtCell[u];
        if (k2 >= 0 && shingoki[k2].t === 'W' && shingoki[k2].n !== sh.n) add(x);
      }
      if (w[x] === 1) onDirs.push(d);
    }

    if (sh.t === 'W') {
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
    } else {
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
    }
  }
}

// ------------------------------------------------------------ Human-style Shingoki rules

/** Beginner: White circle `n` that can only go straight along one axis draws both edges and blocks the other axis. */
export function findShingokiWhiteAxis(P, st) {
  if (!P.hasShingoki) return [];
  const { ed, shingoki } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < shingoki.length; k++) {
    const sh = shingoki[k];
    if (sh.t !== 'W') continue;
    const c4 = sh.cell * 4;
    let canV = false, canH = false;
    for (let pi = 0; pi < sh.placements.length; pi++) {
      const pl = sh.placements[pi];
      if (pl.kind === 'V' && !canV && twoArmPlacementFeasible(st, pl)) canV = true;
      else if (pl.kind === 'H' && !canH && twoArmPlacementFeasible(st, pl)) canH = true;
      if (canV && canH) break;
    }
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
 *   - If one direction on an axis is blocked (border/X) or cannot fit in any remaining length-n layout,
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
    if (sh.t !== 'B') continue;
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

    // Also check if one side of an axis has zero feasible length-n layouts (no room to reach n)
    if (!sets.length) {
      let mask = 0;
      for (let pi = 0; pi < sh.placements.length; pi++) {
        const pl = sh.placements[pi];
        if (twoArmPlacementFeasible(st, pl)) {
          mask |= (1 << pl.d1) | (1 << pl.d2);
          if (mask === 15) break;
        }
      }
      if (mask > 0 && mask < 15) {
        for (const [dA, dB] of [[0, 2], [1, 3]]) {
          const okA = (mask & (1 << dA)) !== 0;
          const okB = (mask & (1 << dB)) !== 0;
          if (okA === okB) continue;
          const good = okA ? dA : dB;
          const bad = okA ? dB : dA;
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
    }

    if (sets.length) {
      out.push({ sets, info: { shIdx: k, cell: sh.cell, n: sh.n, dirs, blockedNoRoom } });
    }
  }
  return out;
}

/** Beginner: White circle `n` on a known straight axis pins its forced overlap (`ON`) and exact-length cap (`OFF`). */
export function findShingokiWhiteSpan(P, st) {
  if (!P.hasShingoki) return [];
  const { ed, nb, shingoki } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < shingoki.length; k++) {
    const sh = shingoki[k];
    if (sh.t !== 'W') continue;
    const c4 = sh.cell * 4;
    const u = ed[c4], r = ed[c4 + 1], dn = ed[c4 + 2], l = ed[c4 + 3];
    const vOn = u >= 0 && dn >= 0 && e[u] === E_ON && e[dn] === E_ON;
    const hOn = r >= 0 && l >= 0 && e[r] === E_ON && e[l] === E_ON;
    if (!vOn && !hOn) continue;
    const axisKind = vOn ? 'V' : 'H';
    const d1 = vOn ? 0 : 1, d2 = vOn ? 2 : 3;

    let minL1 = 999, maxL1 = 0, minL2 = 999, maxL2 = 0, cnt = 0;
    for (let pi = 0; pi < sh.placements.length; pi++) {
      const pl = sh.placements[pi];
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
    const l1 = drawnArmLen(ed, nb, e, sh.cell, d1);
    const l2 = drawnArmLen(ed, nb, e, sh.cell, d2);
    for (let s = 0; s < minL1; s++) pushUnique(sh.rayE[d1][s], E_ON);
    if ((minL1 === maxL1 || l1 === maxL1) && maxL1 < sh.rayE[d1].length) pushUnique(sh.rayE[d1][maxL1], E_OFF);
    for (let s = 0; s < minL2; s++) pushUnique(sh.rayE[d2][s], E_ON);
    if ((minL2 === maxL2 || l2 === maxL2) && maxL2 < sh.rayE[d2].length) pushUnique(sh.rayE[d2][maxL2], E_OFF);
    if (l1 >= 1 && l2 >= 1 && l1 + l2 === sh.n) {
      if (l1 < sh.rayE[d1].length) pushUnique(sh.rayE[d1][l1], E_OFF);
      if (l2 < sh.rayE[d2].length) pushUnique(sh.rayE[d2][l2], E_OFF);
    }
    if (sets.length) {
      out.push({ sets, info: { shIdx: k, cell: sh.cell, n: sh.n, axis: vOn ? 'v' : 'h' } });
    }
  }
  return out;
}

/**
 * Beginner: Black circle `n` with 1 or 2 known arm directions pins minimum arm extensions
 * (when the perpendicular axis cannot reach far enough) and exact-length caps along drawn arms.
 */
export function findShingokiBlackSpan(P, st) {
  if (!P.hasShingoki) return [];
  const { ed, nb, shingoki } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < shingoki.length; k++) {
    const sh = shingoki[k];
    if (sh.t !== 'B') continue;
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

    let minL1 = 999, maxL1 = 0, minL2 = 999, maxL2 = 0, cnt = 0;
    for (let pi = 0; pi < sh.placements.length; pi++) {
      const pl = sh.placements[pi];
      if (!twoArmPlacementFeasible(st, pl)) continue;
      if (cntOn === 1) {
        let a1 = 0;
        if (pl.d1 === d1) a1 = pl.len1;
        else if (pl.d2 === d1) a1 = pl.len2;
        else continue;
        cnt++;
        if (a1 < minL1) minL1 = a1;
        if (a1 > maxL1) maxL1 = a1;
      } else {
        let a1 = 0, a2 = 0;
        if (pl.d1 === d1 && pl.d2 === d2) { a1 = pl.len1; a2 = pl.len2; }
        else if (pl.d1 === d2 && pl.d2 === d1) { a1 = pl.len2; a2 = pl.len1; }
        else continue;
        cnt++;
        if (a1 < minL1) minL1 = a1;
        if (a1 > maxL1) maxL1 = a1;
        if (a2 < minL2) minL2 = a2;
        if (a2 > maxL2) maxL2 = a2;
      }
    }
    if (cnt === 0) continue;

    const sets = [];
    const pushUnique = (x, val) => {
      if (x < 0 || e[x] !== E_UNKNOWN) return;
      for (let i = 0; i < sets.length; i++) if (sets[i][1] === x) return;
      sets.push(['e', x, val]);
    };
    const l1 = drawnArmLen(ed, nb, e, sh.cell, d1);
    for (let s = 0; s < minL1; s++) pushUnique(sh.rayE[d1][s], E_ON);
    if ((minL1 === maxL1 || l1 === maxL1) && maxL1 < sh.rayE[d1].length) pushUnique(sh.rayE[d1][maxL1], E_OFF);
    if (cntOn === 2) {
      const l2 = drawnArmLen(ed, nb, e, sh.cell, d2);
      for (let s = 0; s < minL2; s++) pushUnique(sh.rayE[d2][s], E_ON);
      if ((minL2 === maxL2 || l2 === maxL2) && maxL2 < sh.rayE[d2].length) pushUnique(sh.rayE[d2][maxL2], E_OFF);
      if (l1 >= 1 && l2 >= 1 && l1 + l2 === sh.n) {
        if (l1 < sh.rayE[d1].length) pushUnique(sh.rayE[d1][l1], E_OFF);
        if (l2 < sh.rayE[d2].length) pushUnique(sh.rayE[d2][l2], E_OFF);
      }
    }
    if (sets.length) {
      out.push({ sets, info: { shIdx: k, cell: sh.cell, n: sh.n, d1, d2 } });
    }
  }
  return out;
}

/** Medium: all remaining valid layouts of one Shingoki circle agree on a forced edge (ON or OFF). */
export function findShingokiPlacements(P, st) {
  if (!P.hasShingoki) return [];
  const out = [];
  for (let k = 0; k < P.shingoki.length; k++) {
    const sh = P.shingoki[k];
    const { count, sets } = intersectTwoArmClue(P, st, sh);
    if (count > 0 && sets.length > 0) {
      out.push({ sets, info: { shIdx: k, cell: sh.cell, t: sh.t, n: sh.n, count } });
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
  return null;
}

/** Medium Shingoki step helper for `js/imagine.js` lookahead chains. */
export function findMediumShingokiStep(P, st, tryEmit) {
  for (const h of findShingokiPlacements(P, st)) {
    const step = tryEmit('shingokiPlacements', h.sets, h.info);
    if (step) return step;
  }
  return null;
}

export const SHINGOKI_RULES = [
  {
    id: 'shingokiWhiteAxis',
    tier: 'Beginner',
    weight: 2,
    find: findShingokiWhiteAxis,
    label: 'a white Shingoki circle blocked on one axis must go straight along the other',
  },
  {
    id: 'shingokiBlackWall',
    tier: 'Beginner',
    weight: 3,
    find: findShingokiBlackWall,
    label: 'a black Shingoki circle must turn 90°, so blocking one side forces the opposite exit (and caps a black 2 at length 1)',
  },
  {
    id: 'shingokiWhiteSpan',
    tier: 'Beginner',
    weight: 4,
    find: findShingokiWhiteSpan,
    label: 'a white Shingoki circle on a known straight axis pins the forced overlap or cap of its length-n run',
  },
  {
    id: 'shingokiBlackSpan',
    tier: 'Beginner',
    weight: 4,
    find: findShingokiBlackSpan,
    label: 'a black Shingoki circle turning along known arms pins the forced extensions or caps for arm sum n',
  },
  {
    id: 'shingokiPlacements',
    tier: 'Medium',
    weight: 13,
    find: findShingokiPlacements,
    label: 'every remaining valid length-n layout for a Shingoki circle agrees on a forced edge',
  },
];

// ------------------------------------------------------------ Explanations & chain prose

export function describeShingokiChainStep(P, s, { cellName, edgeName, joinList }) {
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
        return `black Shingoki ${info.n} at ${loc} cannot fit going ${badStr}, so it ${act}`;
      }
      return `black Shingoki ${info.n} at ${loc} must turn, so it ${act}`;
    case 'shingokiWhiteSpan':
      return `white Shingoki ${info.n} going straight ${info.axis === 'v' ? 'vertically' : 'horizontally'} at ${loc} ${act}`;
    case 'shingokiBlackSpan': {
      const dirPhrase = info.d2 >= 0
        ? `turning ${DIR_WORD[info.d1]} and ${DIR_WORD[info.d2]}`
        : `going ${DIR_WORD[info.d1]}`;
      return `black Shingoki ${info.n} ${dirPhrase} at ${loc} ${act}`;
    }
    case 'shingokiPlacements': {
      const col = info.t === 'W' ? 'white' : 'black';
      return info.count === 1
        ? `the only remaining valid layout for ${col} Shingoki ${info.n} at ${loc} ${act}`
        : `every remaining valid layout for ${col} Shingoki ${info.n} at ${loc} ${act}`;
    }
    default:
      return null;
  }
}

export function explainShingokiStep(P, { rule, info, targets }, { cellName, describeMarks }) {
  if (!rule.startsWith('shingoki')) return null;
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
          nudge: `Look at the black ${info.n} at ${loc} — check which directions still have enough room to sum to ${info.n}.`,
          text: `The black Shingoki ${info.n} at ${loc} cannot reach total length ${info.n} going ${badStr}, which forces: ${describeMarks(P, targets)}.`,
        };
      }
      return {
        nudge: `Look at the black ${info.n} at ${loc} — a black circle must turn 90°.`,
        text: `The black Shingoki ${info.n} at ${loc} must turn 90° (one vertical arm and one horizontal arm), which forces: ${describeMarks(P, targets)}.`,
      };
    }
    case 'shingokiWhiteSpan': {
      const ax = info.axis === 'v' ? 'vertically' : 'horizontally';
      return {
        nudge: `Look at the white ${info.n} at ${loc} — check how far its length-${info.n} straight run can reach on each side.`,
        text: `The white Shingoki ${info.n} at ${loc} runs straight ${ax} with total length ${info.n}, pinning these segments: ${describeMarks(P, targets)}.`,
      };
    }
    case 'shingokiBlackSpan': {
      const dirPhrase = info.d2 >= 0
        ? `turns ${DIR_WORD[info.d1]} and ${DIR_WORD[info.d2]}`
        : `goes ${DIR_WORD[info.d1]}`;
      return {
        nudge: `Look at the black ${info.n} at ${loc} — its two arms must add up to ${info.n}.`,
        text: `The black Shingoki ${info.n} at ${loc} ${dirPhrase} with arm lengths summing to ${info.n}, which forces: ${describeMarks(P, targets)}.`,
      };
    }
    case 'shingokiPlacements': {
      const col = info.t === 'W' ? 'white' : 'black';
      const lead = info.count === 1
        ? `Only one valid layout remains for the ${col} Shingoki ${info.n} at ${loc}, which forces`
        : `All ${info.count} remaining valid layouts for the ${col} Shingoki ${info.n} at ${loc} agree on this move`;
      return {
        nudge: `Look at the ${col} ${info.n} at ${loc} — compare all remaining valid ways to split length ${info.n}.`,
        text: `${lead}: ${describeMarks(P, targets)}.`,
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
  helpCardId: 'help-card-shingoki',
  helpClause: 'going straight through white Shingoki circles and turning 90° at black Shingoki circles with arm lengths summing to each number',
  guideAnchor: '#variant-shingoki',
  hintClueLabel: 'the Shingoki circle',
  hasVertexClueAt: (P, i) => Boolean(P.hasShingoki && P.shingokiAtCell[i] >= 0),
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasShingoki
    && (rule.startsWith('shingoki') || (roles && roles.clue && roles.clue.some((i) => P.shingokiAtCell[i] >= 0))),
  ),
  docSection: {
    id: 'variant-shingoki',
    title: 'Shingoki',
    icon: '🚦',
    summaryMd: 'Every numbered circle sits on an intersection that the single closed loop must visit. **White circles** must go **straight through**; **black circles** must **turn 90°**. In both cases, the number gives the **sum of the two straight segment lengths** leaving the circle. White circles also carry diagonal opposite Inside/Outside parity and black circles carry 3-to-1 corner parity (`faceClue`).',
    summaryHtml: 'Every numbered circle sits on an intersection that the single closed loop must visit. <b>White circles</b> must go <b>straight through</b>; <b>black circles</b> must <b>turn 90°</b>. In both cases, the number gives the <b>sum of the two straight segment lengths</b> leaving the circle. White circles also carry diagonal opposite Inside/Outside parity and black circles carry 3-to-1 corner parity (<a href="#faceClue"><code>faceClue</code></a>).',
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
  vertexParity(P) {
    if (!P.hasShingoki) return null;
    const straight = [], turn = [];
    for (let k = 0; k < P.shingoki.length; k++) {
      const sh = P.shingoki[k];
      if (sh.t === 'W') straight.push({ cell: sh.cell, r: sh.r, c: sh.c, reason: { kind: 'shingokiStraightDiag', cell: sh.cell } });
      else turn.push({ cell: sh.cell, r: sh.r, c: sh.c, kind: 'shingokiBlackDiag' });
    }
    return { straight, turn };
  },
  describeParityLink(P, reason, dst, col, { cellName, faceName, EXT }) {
    if (reason.kind === 'shingokiStraightDiag') {
      return `flipping diagonally across white Shingoki circle ${cellName(P, reason.cell)} makes ${dst} ${col}`;
    }
    if (reason.kind === 'shingokiBlackDiag') {
      const cn = cellName(P, reason.cell);
      if (reason.from && reason.from.length === 2) {
        const place = (f) => (f === EXT ? 'the outside border' : faceName(P, f));
        const [u, v] = reason.from;
        const rel = reason.sameKnown ? 'the same side' : 'opposite sides';
        return `around black Shingoki circle ${cn}, ${place(u)} and ${place(v)} are on ${rel}, so the opposite diagonal makes ${dst} ${col}`;
      }
      return `by the 3-to-1 corner rule at black Shingoki circle ${cn}, ${dst} is ${col}`;
    }
    return null;
  },
  faceParityCopy(P, clueCells, edgeStr) {
    if (!P.hasShingoki || !clueCells.some((c) => P.shingokiAtCell[c] >= 0)) return null;
    return {
      heading: 'Shingoki shading',
      nudge: `Look at ${edgeStr} and the highlighted Shingoki circle — use diagonal opposite (white) or 3-to-1 corner (black) Inside/Outside shading.`,
    };
  },
  printLegend(puzzles, icon) {
    if (!puzzles.some((p) => p && p.shingoki?.length)) return null;
    return {
      id: 'shingoki',
      cardId: 'help-card-shingoki',
      icon: icon('<circle cx="5" cy="8" r="4" fill="#fff" stroke="#111" stroke-width="1.2"/><text x="5" y="8.3" font-size="6.2" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">3</text><circle cx="11.5" cy="8" r="4" fill="#111"/><text x="11.5" y="8.3" font-size="6.2" font-weight="700" fill="#fff" text-anchor="middle" dominant-baseline="central">3</text>'),
      text: 'White = straight, black = turn; number = sum of both arms',
    };
  },
  describeCloseTarget(P, info, { cellName }) {
    const sh = info.shIdx !== undefined && info.shIdx >= 0 && P.shingoki ? P.shingoki[info.shIdx] : null;
    if (!sh) return null;
    return { label: `the ${sh.t === 'W' ? 'white' : 'black'} Shingoki ${sh.n} at ${cellName(P, sh.cell)}`, cells: [sh.cell] };
  },
  describeBroke(P, broke, { cellName }) {
    if (broke.kind !== 'shingoki') return null;
    const sh = P.shingoki && P.shingoki[broke.shIdx];
    const cell = sh ? sh.cell : broke.cell;
    const t = sh ? sh.t : broke.t;
    const n = sh ? sh.n : broke.n;
    return {
      text: `the ${t === 'W' ? 'white' : 'black'} Shingoki ${n} at ${cellName(P, cell)} has no valid length-${n} layout`,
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
      if (sh.t !== 'W' && sh.t !== 'B') return `bad shingoki type "${sh.t}"`;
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
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const r = S * 0.285;
    for (let k = 0; k < P.shingoki.length; k++) {
      const cl = P.shingoki[k];
      const cx = vx(cl.c), cy = vy(cl.r);
      const fs = (S * (cl.n >= 10 ? 0.30 : 0.36)).toFixed(1);
      const kind = cl.t === 'W' ? 'w' : 'b';
      const st = states[k] === 'bad' && show.has(`sh${k}`) ? ' bad' : (states[k] === 'done' ? ' done' : '');
      g += `<circle class="shingoki-${kind}${st}" cx="${cx}" cy="${cy}" r="${r}"/>`;
      g += `<text class="shingoki-text-${kind}${st}" x="${cx}" y="${cy}" font-size="${fs}">${cl.n}</text>`;
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    for (const cl of P.shingoki) {
      const fs = cl.n >= 10 ? 0.34 : 0.40;
      const fill = cl.t === 'W' ? '#fff' : INK;
      const textFill = cl.t === 'W' ? INK : '#fff';
      g += `<circle class="shingoki-circle" cx="${cl.c}" cy="${cl.r}" r="0.295" fill="${fill}" stroke="${INK}" stroke-width="0.065"/>`;
      g += `<text class="shingoki-text" x="${cl.c}" y="${cl.r}" font-size="${fs}" font-weight="700" fill="${textFill}" text-anchor="middle" dominant-baseline="central">${cl.n}</text>`;
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const r = S * 0.285;
    for (const cl of P.shingoki) {
      const cx = vx(cl.c), cy = vy(cl.r);
      const fs = (S * (cl.n >= 10 ? 0.30 : 0.36)).toFixed(1);
      const fill = cl.t === 'W' ? '#ffffff' : '#111827';
      const textFill = cl.t === 'W' ? '#0f172a' : '#ffffff';
      g += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" stroke="#1e293b" stroke-width="2"/>`;
      g += `<text x="${cx}" y="${cy}" font-size="${fs}" font-weight="700" fill="${textFill}" text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif">${cl.n}</text>`;
    }
    return g;
  },
};
