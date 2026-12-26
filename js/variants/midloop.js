// Mid-loop constraint module (pure logic, no DOM).
//
// Rules: each dot sits either on a grid intersection (`dir: 'C'`, CSV `r:c:MC`) or on the midpoint
// of a grid edge (`dir: 'H'` -> `r:c:MH`, `dir: 'V'` -> `r:c:MV`). The single closed loop must
// pass straight through every dot, and the dot must sit at the exact geometric midpoint of that
// straight segment (equal straight lengths on both sides up to the 90° turns at each end):
//   * Vertex dot ('C'): even straight-run length 2k (k >= 1), extending k edges in both opposite directions.
//   * Edge dot ('H'/'V'): odd straight-run length 2k+1 (k >= 0), edge ON plus k edges past each endpoint.
//
// Works standalone (pure Mid-loop) or composed with Masyu circles, Slitherlink numbers,
// Full board (Hamiltonian cycle), givens, and Swiss cheese voids.

import { E_UNKNOWN, E_ON, E_OFF, LOOP, OFF, WHITE, BLACK } from '../constants.js';
import { createParityDSU, getDualEdges, canonFaceOf, linkKnownDualEdges } from '../dual.js';

/** Axis directions: axis 0 = vertical (dNeg=0 U, dPos=2 D), axis 1 = horizontal (dNeg=3 L, dPos=1 R). */
export const AXIS_NEG = [0, 3];
export const AXIS_POS = [2, 1];
export const AXIS_PERP0 = [1, 0];
export const AXIS_PERP1 = [3, 2];

// Reusable scratch buffers for zero-allocation hot-path propagation (never called recursively)
let mlNegE = new Int16Array(64);
let mlPosE = new Int16Array(64);
let mlNegC = new Int16Array(64);
let mlPosC = new Int16Array(64);
let mlNegE2 = new Int16Array(64);
let mlPosE2 = new Int16Array(64);
let mlNegC2 = new Int16Array(64);
let mlPosC2 = new Int16Array(64);

function ensureRayScratch(maxLen) {
  if (mlNegE.length > maxLen) return;
  const cap = Math.max(64, maxLen + 8);
  mlNegE = new Int16Array(cap);
  mlPosE = new Int16Array(cap);
  mlNegC = new Int16Array(cap);
  mlPosC = new Int16Array(cap);
  mlNegE2 = new Int16Array(cap);
  mlPosE2 = new Int16Array(cap);
  mlNegC2 = new Int16Array(cap);
  mlPosC2 = new Int16Array(cap);
}

const mlDsu = createParityDSU();
let mlUnk = new Int32Array(0);

/**
 * Fast dual-face Inside/Outside parity propagation for Mid-loop exact search (`solve()`).
 * Links vertex ('C') dots' diagonal corner pairs (NW != SE, NE != SW) alongside known ON/OFF
 * edges to prune exact-search trees without altering human rating (`bestImagine`).
 */
export function propagateMidloopParity(P, st, setEdge) {
  if (!P.hasMidloop) return true;
  const { ex, fa, fb, n, F, EXT } = getDualEdges(P);
  if (F <= 0) return true;
  mlDsu.reset(F + 1);
  const e = st.e;
  if (mlUnk.length < n) mlUnk = new Int32Array(n);
  const nUnk = linkKnownDualEdges(P, e, mlDsu, mlUnk);
  if (nUnk < 0) return false;

  const { rows, cols, midloop } = P;
  const fr = rows - 1, fc = cols - 1;
  let anyC = false;
  for (let k = 0; k < midloop.length; k++) {
    const md = midloop[k];
    if (md.dir !== 'C') continue;
    anyC = true;
    const mr = md.r, mc = md.c;
    const nw = mr > 0 && mc > 0 ? canonFaceOf(P, (mr - 1) * fc + (mc - 1)) : EXT;
    const ne = mr > 0 && mc < fc ? canonFaceOf(P, (mr - 1) * fc + mc) : EXT;
    const sw = mr < fr && mc > 0 ? canonFaceOf(P, mr * fc + (mc - 1)) : EXT;
    const se = mr < fr && mc < fc ? canonFaceOf(P, mr * fc + mc) : EXT;
    if (!mlDsu.link(nw, se, 1) || !mlDsu.link(ne, sw, 1)) return false;
  }
  if (!anyC) return true;

  const diff = mlDsu.diff;
  for (let i = 0; i < nUnk; i++) {
    const idx = mlUnk[i];
    const x = ex[idx];
    if (e[x] !== E_UNKNOWN) continue;
    const a = fa[idx], b = fb[idx];
    if (mlDsu.find(a) === mlDsu.find(b)) {
      const want = (diff[a] ^ diff[b]) ? E_ON : E_OFF;
      if (!setEdge(x, want)) return false;
    }
  }
  return true;
}

/** True if edge `x` directly carries or touches a Mid-loop dot (used for lookahead frontier). */
export function isMidloopEdge(P, x) {
  if (!P.hasMidloop) return false;
  if (P.midloopAtEdge && P.midloopAtEdge[x] >= 0) return true;
  if (P.midloopAtCell) {
    const a = P.edgeA[x], b = P.edgeB[x];
    if (a >= 0 && (P.midloopAtCell[a] >= 0 || P.midloopAtCell[b] >= 0)) return true;
  }
  return false;
}

/**
 * Compile Mid-loop dots onto puzzle `P`.
 * Expects `P.rows`, `P.cols`, `P.N`, `P.numEdges`, `P.isVoid`, `P.clueAt`, `P.edgeA`, `P.givenE` to be computed.
 * Attaches: `midloop`, `hasMidloop`, `midloopAtCell`, `midloopAtEdge`, `midloopByRow`, `midloopByCol`.
 */
export function compileMidloop(P, raw) {
  const { rows, cols, N, numEdges, isVoid, clueAt, edgeA, givenE } = P;
  const rawMid = Array.isArray(raw.midloop) ? raw.midloop : [];
  const midloop = [];
  let midloopAtCell = null;
  let midloopAtEdge = null;
  let midloopByRow = null;
  let midloopByCol = null;

  if (rawMid.length > 0) {
    midloopAtCell = new Int16Array(N).fill(-1);
    midloopAtEdge = new Int16Array(numEdges).fill(-1);
    midloopByRow = Array.from({ length: rows }, () => []);
    midloopByCol = Array.from({ length: cols }, () => []);

    rawMid.forEach((md, k) => {
      const { r, c, dir } = md;
      if (dir !== 'C' && dir !== 'H' && dir !== 'V') {
        throw new Error(`bad midloop dir "${dir}" at ${r},${c}`);
      }
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0
        || (dir === 'C' ? (r >= rows || c >= cols)
          : dir === 'H' ? (r >= rows || c >= cols - 1)
          : (r >= rows - 1 || c >= cols))) {
        throw new Error(`midloop dot out of bounds at ${r},${c},${dir}`);
      }
      if (dir === 'C') {
        const cell = r * cols + c;
        if (isVoid[cell]) throw new Error(`midloop dot on void cell at ${r},${c}`);
        if (clueAt[cell] >= 0) throw new Error(`midloop dot collides with circle clue at ${r},${c}`);
        if (midloopAtCell[cell] >= 0) throw new Error(`duplicate midloop dot at ${r},${c}`);
        midloopAtCell[cell] = k;
        midloop.push({ r, c, dir: 'C', cell, edge: -1, a: cell, b: cell, axis: -1 });
        midloopByRow[r].push(k);
        midloopByCol[c].push(k);
      } else if (dir === 'H') {
        const a = r * cols + c, b = a + 1, edge = 2 * a;
        if (edgeA[edge] < 0) throw new Error(`midloop edge dot touches void at ${r},${c},H`);
        if (givenE && givenE[edge] === E_OFF) throw new Error(`midloop edge dot on given wall at ${r},${c},H`);
        if (midloopAtEdge[edge] >= 0) throw new Error(`duplicate midloop edge dot at ${r},${c},H`);
        midloopAtEdge[edge] = k;
        midloop.push({ r, c, dir: 'H', cell: -1, edge, a, b, axis: 1 });
        midloopByRow[r].push(k);
      } else {
        const a = r * cols + c, b = a + cols, edge = 2 * a + 1;
        if (edgeA[edge] < 0) throw new Error(`midloop edge dot touches void at ${r},${c},V`);
        if (givenE && givenE[edge] === E_OFF) throw new Error(`midloop edge dot on given wall at ${r},${c},V`);
        if (midloopAtEdge[edge] >= 0) throw new Error(`duplicate midloop edge dot at ${r},${c},V`);
        midloopAtEdge[edge] = k;
        midloop.push({ r, c, dir: 'V', cell: -1, edge, a, b, axis: 0 });
        midloopByCol[c].push(k);
      }
    });
  }

  P.midloop = midloop;
  P.hasMidloop = midloop.length > 0;
  P.midloopAtCell = midloopAtCell;
  P.midloopAtEdge = midloopAtEdge;
  P.midloopByRow = midloopByRow;
  P.midloopByCol = midloopByCol;
}

/** Append CSV tokens `r:c:MC` | `r:c:MH` | `r:c:MV` to `parts`. */
function serializeMidloop(p, parts) {
  for (const md of p.midloop || []) parts.push(`${md.r}:${md.c}:M${md.dir}`);
}

/** Parse a `MC` | `MH` | `MV` CSV clue token. Returns true if consumed. */
function parseMidloopToken(r, c, tag, acc) {
  if (tag === 'MC' || tag === 'MH' || tag === 'MV') {
    acc.midloop.push({ r, c, dir: tag[1] });
    return true;
  }
  return false;
}

/** Canonical dihedral-transformed Mid-loop string for `symmetryKey`. */
function symmetryMidloop(p, swap, flipR, flipC) {
  const list = p.midloop || [];
  if (!list.length) return '';
  const R = swap ? p.cols : p.rows;
  const C = swap ? p.rows : p.cols;
  const xform = (r, c) => {
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    return [r, c];
  };
  const dirCode = (d) => (d === 'C' ? 0 : d === 'H' ? 1 : 2);
  return '|M:' + list.map((md) => {
    if (md.dir === 'C') {
      const [r, c] = xform(md.r, md.c);
      return [(r * C + c) * 3, `${r}:${c}:C`];
    }
    const [r1, c1] = xform(md.r, md.c);
    const [r2, c2] = xform(md.dir === 'V' ? md.r + 1 : md.r, md.dir === 'H' ? md.c + 1 : md.c);
    const dir = r1 === r2 ? 'H' : 'V';
    const r = Math.min(r1, r2), c = Math.min(c1, c2);
    return [(r * C + c) * 3 + dirCode(dir), `${r}:${c}:${dir}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

/** Rotate Mid-loop dots 90° CW for a board of size R x C -> C x R. */
function rotateMidloopCW(P) {
  const R = P.rows;
  return (P.midloop || []).map((md) => {
    if (md.dir === 'C') return { r: md.c, c: R - 1 - md.r, dir: 'C' };
    if (md.dir === 'H') return { r: md.c, c: R - 1 - md.r, dir: 'V' };
    return { r: md.c, c: R - 2 - md.r, dir: 'H' };
  });
}

// ------------------------------------------------------------ Zero-allocation core ray helpers

/** True if vertex `u` has at least one perpendicular edge ON along `axis`. */
export function hasPerpOnAt(ed, e, u, p0, p1) {
  const x0 = ed[u * 4 + p0], x1 = ed[u * 4 + p1];
  return (x0 >= 0 && e[x0] === E_ON) || (x1 >= 0 && e[x1] === E_ON);
}

/**
 * True if vertex `u` can serve as a 90° turn endpoint along `axis`:
 * must NOT already have BOTH perpendicular edges ON (would force degree 3),
 * and must have at least one perpendicular edge available (on-board, not OFF, neighbor not OFF).
 */
export function canTurnAt(ed, nb, e, cell, clue, u, p0, p1) {
  if (clue && clue[u] === WHITE) return false;
  const u4 = u * 4;
  const x0 = ed[u4 + p0], x1 = ed[u4 + p1];
  const on0 = x0 >= 0 && e[x0] === E_ON;
  const on1 = x1 >= 0 && e[x1] === E_ON;
  if (on0 && on1) return false;
  const ok0 = x0 >= 0 && e[x0] !== E_OFF && (!cell || cell[nb[u4 + p0]] !== OFF);
  const ok1 = x1 >= 0 && e[x1] !== E_OFF && (!cell || cell[nb[u4 + p1]] !== OFF);
  return ok0 || ok1;
}

/**
 * Zero-allocation ray scan into scratch buffers `(negE, posE, negC, posC)`.
 * Returns packed `(validCount << 16) | (minK & 0xffff)` (or `0` when no valid `k` exists).
 * If `stopAtFirst` is true, returns `1` immediately upon finding the first valid `k` (fast contradiction / live-state check).
 */
export function scanMidloopAxis(P, st, m, axis, negE, posE, negC, posC, stopAtFirst = false) {
  const { ed, nb, midloopAtCell, midloopAtEdge } = P;
  const e = st.e;
  const cell = st.cell;
  const clue = P.clueCells && P.clueCells.length ? (st.clue || P.clue) : null;
  const dNeg = AXIS_NEG[axis], dPos = AXIS_POS[axis];
  const p0 = AXIS_PERP0[axis], p1 = AXIS_PERP1[axis];
  const isC = m.dir === 'C';
  const kMin = isC ? 1 : 0;

  if (cell && (cell[m.a] === OFF || cell[m.b] === OFF)) return 0;
  if (!isC) {
    if (e[m.edge] === E_OFF) return 0;
    if (midloopAtCell && (midloopAtCell[m.a] >= 0 || midloopAtCell[m.b] >= 0)) return 0;
  } else if (hasPerpOnAt(ed, e, m.a, p0, p1)) {
    return 0;
  }

  let curN = m.a, curP = m.b;
  if (negC) { negC[0] = curN; posC[0] = curP; }
  let validCount = 0;
  let minK = 0;

  // Test k = 0 for edge dots before tracing step 1 (a Black circle cannot turn after a length-1 run)
  if (kMin === 0) {
    const blackBlocked = clue && (clue[curN] === BLACK || clue[curP] === BLACK);
    const nextN = ed[curN * 4 + dNeg];
    const nextP = ed[curP * 4 + dPos];
    const forcedN = nextN >= 0 && (e[nextN] === E_ON || (midloopAtEdge && midloopAtEdge[nextN] >= 0));
    const forcedP = nextP >= 0 && (e[nextP] === E_ON || (midloopAtEdge && midloopAtEdge[nextP] >= 0));
    if (!blackBlocked && !forcedN && !forcedP
      && canTurnAt(ed, nb, e, cell, clue, curN, p0, p1)
      && canTurnAt(ed, nb, e, cell, clue, curP, p0, p1)) {
      if (stopAtFirst) return 1;
      validCount = 1;
      minK = 0;
    }
  }

  for (let j = 1; ; j++) {
    // Extending to step j makes curN and curP strict interior vertices of the straight run (no perp ON, no Black circle)
    if ((!isC || j > 1) && (
      hasPerpOnAt(ed, e, curN, p0, p1) || hasPerpOnAt(ed, e, curP, p0, p1)
      || (clue && (clue[curN] === BLACK || clue[curP] === BLACK))
    )) break;
    const ne = ed[curN * 4 + dNeg];
    const pe = ed[curP * 4 + dPos];
    if (ne < 0 || pe < 0) break;
    if (e[ne] === E_OFF || e[pe] === E_OFF) break;
    if (midloopAtEdge && (midloopAtEdge[ne] >= 0 || midloopAtEdge[pe] >= 0)) break;
    const nn = nb[curN * 4 + dNeg];
    const np = nb[curP * 4 + dPos];
    if (cell && (cell[nn] === OFF || cell[np] === OFF)) break;
    if (midloopAtCell && (midloopAtCell[nn] >= 0 || midloopAtCell[np] >= 0)) break;

    if (negE) { negE[j] = ne; posE[j] = pe; negC[j] = nn; posC[j] = np; }
    curN = nn;
    curP = np;

    const nextN = ed[curN * 4 + dNeg];
    const nextP = ed[curP * 4 + dPos];
    const forcedN = nextN >= 0 && (e[nextN] === E_ON || (midloopAtEdge && midloopAtEdge[nextN] >= 0));
    const forcedP = nextP >= 0 && (e[nextP] === E_ON || (midloopAtEdge && midloopAtEdge[nextP] >= 0));
    if (!forcedN && !forcedP
      && canTurnAt(ed, nb, e, cell, clue, curN, p0, p1)
      && canTurnAt(ed, nb, e, cell, clue, curP, p0, p1)) {
      if (stopAtFirst) return 1;
      if (validCount === 0) minK = j;
      validCount++;
    }
  }

  return validCount === 0 ? 0 : ((validCount << 16) | minK);
}

/** Fast zero-allocation check: does dot `m` have at least one valid symmetric half-length along `axis`? */
export function hasValidMidloopK(P, st, m, axis) {
  return scanMidloopAxis(P, st, m, axis, null, null, null, null, true) !== 0;
}

/**
 * Return index of the first unsatisfied Mid-loop dot in `edges`, or `-1` if every dot is satisfied.
 */
export function firstUnsatisfiedMidloop(P, edges) {
  if (!P.hasMidloop) return -1;
  const { ed, nb, midloop } = P;
  for (let k = 0; k < midloop.length; k++) {
    const m = midloop[k];
    let axis = m.axis;
    if (m.dir === 'C') {
      const i4 = m.cell * 4;
      const u = ed[i4], r = ed[i4 + 1], dn = ed[i4 + 2], l = ed[i4 + 3];
      const vert = u >= 0 && dn >= 0 && edges[u] === E_ON && edges[dn] === E_ON;
      const horiz = r >= 0 && l >= 0 && edges[r] === E_ON && edges[l] === E_ON;
      if (vert === horiz) return k;
      axis = vert ? 0 : 1;
    } else if (edges[m.edge] !== E_ON) {
      return k;
    }
    const dNeg = AXIS_NEG[axis], dPos = AXIS_POS[axis];
    let lenN = 0, cur = m.a;
    while (true) {
      const x = ed[cur * 4 + dNeg];
      if (x < 0 || edges[x] !== E_ON) break;
      lenN++;
      cur = nb[cur * 4 + dNeg];
    }
    let lenP = 0;
    cur = m.b;
    while (true) {
      const x = ed[cur * 4 + dPos];
      if (x < 0 || edges[x] !== E_ON) break;
      lenP++;
      cur = nb[cur * 4 + dPos];
    }
    if (lenN !== lenP || (m.dir === 'C' && lenN < 1)) return k;
  }
  return -1;
}

/** Exact solution check: every Mid-loop dot sits at the exact midpoint of its straight loop segment. */
function isMidloopSatisfied(P, edges) {
  return firstUnsatisfiedMidloop(P, edges) < 0;
}

/**
 * Check whether closing `closingEdge` (currently UNKNOWN -> ON) would leave any Mid-loop dot
 * unsatisfied. Returns the first unsatisfied dot index, or -1 if all match.
 */
export function firstUnsatisfiedMidloopOnClose(P, st, closingEdge) {
  if (!P.hasMidloop) return -1;
  const e = st.e;
  const prev = e[closingEdge];
  e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedMidloop(P, e);
  e[closingEdge] = prev;
  return bad;
}

/**
 * Zero-allocation exact propagator step for one Mid-loop dot `k`.
 * Calls `setEdge(x, val)` and `setCell(i, val)` callbacks; returns false on contradiction.
 */
export function propagateMidloopDot(P, st, k, setEdge, setCell) {
  const m = P.midloop[k];
  const { ed } = P;
  ensureRayScratch(P.rows > P.cols ? P.rows : P.cols);

  let packed = 0;
  let axis = m.axis;
  let negE = mlNegE, posE = mlPosE, negC = mlNegC, posC = mlPosC;

  if (m.dir !== 'C') {
    if (!setEdge(m.edge, E_ON)) return false;
    packed = scanMidloopAxis(P, st, m, axis, negE, posE, negC, posC, false);
    if (packed === 0) return false;
  } else {
    if (!setCell(m.cell, LOOP)) return false;
    const pV = scanMidloopAxis(P, st, m, 0, mlNegE, mlPosE, mlNegC, mlPosC, false);
    const pH = scanMidloopAxis(P, st, m, 1, mlNegE2, mlPosE2, mlNegC2, mlPosC2, false);
    if (pV === 0 && pH === 0) return false;
    if (pV !== 0 && pH !== 0) return true; // orientation still undecided
    if (pV !== 0) {
      packed = pV; axis = 0;
    } else {
      packed = pH; axis = 1;
      negE = mlNegE2; posE = mlPosE2; negC = mlNegC2; posC = mlPosC2;
    }
    const p0e = ed[m.cell * 4 + AXIS_PERP0[axis]];
    const p1e = ed[m.cell * 4 + AXIS_PERP1[axis]];
    if (p0e >= 0 && !setEdge(p0e, E_OFF)) return false;
    if (p1e >= 0 && !setEdge(p1e, E_OFF)) return false;
  }

  const validCount = packed >>> 16;
  const minK = packed & 0xffff;
  for (let j = 1; j <= minK; j++) {
    if (!setEdge(negE[j], E_ON)) return false;
    if (!setEdge(posE[j], E_ON)) return false;
  }
  if (validCount === 1) {
    const capN = ed[negC[minK] * 4 + AXIS_NEG[axis]];
    const capP = ed[posC[minK] * 4 + AXIS_POS[axis]];
    if (capN >= 0 && !setEdge(capN, E_OFF)) return false;
    if (capP >= 0 && !setEdge(capP, E_OFF)) return false;
  }
  return true;
}

/**
 * Auto-X bookkeeping for Mid-loop:
 *  1. Vertex dot with 1 drawn straight segment -> auto-X its two perpendicular edges.
 *  2. Equal-length capped run (strict Option 1): once a dot's axis is drawn and both branches
 *     have equal contiguous drawn length `k`, if one tip is already stopped (border/void, X, or
 *     drawn 90° turn), auto-X the straight continuation past the opposite tip.
 */
function autoXMidloop(P, w, add) {
  if (!P.hasMidloop) return false;
  const { ed, nb, midloop } = P;
  let changed = false;
  const hasPerp = (cell, axis) => {
    const p0 = ed[cell * 4 + AXIS_PERP0[axis]];
    const p1 = ed[cell * 4 + AXIS_PERP1[axis]];
    return (p0 >= 0 && w[p0] === 1) || (p1 >= 0 && w[p1] === 1);
  };
  for (let k = 0; k < midloop.length; k++) {
    const m = midloop[k];
    let axis = -1, startNeg = -1, startPos = -1;
    if (m.dir !== 'C') {
      if (w[m.edge] !== 1) continue;
      axis = m.axis;
      startNeg = m.a;
      startPos = m.b;
    } else {
      const i4 = m.cell * 4;
      const u = ed[i4], r = ed[i4 + 1], dn = ed[i4 + 2], l = ed[i4 + 3];
      const uOn = u >= 0 && w[u] === 1;
      const dOn = dn >= 0 && w[dn] === 1;
      const rOn = r >= 0 && w[r] === 1;
      const lOn = l >= 0 && w[l] === 1;
      const vOn = uOn || dOn;
      const hOn = rOn || lOn;
      if (vOn && !hOn) {
        if (r >= 0 && w[r] !== 1 && add(r)) changed = true;
        if (l >= 0 && w[l] !== 1 && add(l)) changed = true;
        if (uOn && dOn) { axis = 0; startNeg = m.cell; startPos = m.cell; }
      } else if (hOn && !vOn) {
        if (u >= 0 && w[u] !== 1 && add(u)) changed = true;
        if (dn >= 0 && w[dn] !== 1 && add(dn)) changed = true;
        if (lOn && rOn) { axis = 1; startNeg = m.cell; startPos = m.cell; }
      }
    }
    if (axis < 0) continue;

    const dNeg = AXIS_NEG[axis], dPos = AXIS_POS[axis];
    let lenNeg = 0, tipNeg = startNeg;
    while (true) {
      const x = ed[tipNeg * 4 + dNeg];
      if (x < 0 || w[x] !== 1) break;
      lenNeg++;
      tipNeg = nb[tipNeg * 4 + dNeg];
    }
    let lenPos = 0, tipPos = startPos;
    while (true) {
      const x = ed[tipPos * 4 + dPos];
      if (x < 0 || w[x] !== 1) break;
      lenPos++;
      tipPos = nb[tipPos * 4 + dPos];
    }
    if (lenNeg !== lenPos) continue;

    const nextNeg = ed[tipNeg * 4 + dNeg];
    const nextPos = ed[tipPos * 4 + dPos];
    const negStopped = nextNeg < 0 || w[nextNeg] === 2 || hasPerp(tipNeg, axis);
    const posStopped = nextPos < 0 || w[nextPos] === 2 || hasPerp(tipPos, axis);
    if (negStopped && nextPos >= 0 && w[nextPos] !== 1 && add(nextPos)) changed = true;
    if (posStopped && nextNeg >= 0 && w[nextNeg] !== 1 && add(nextNeg)) changed = true;
  }
  return changed;
}

/**
 * Live error feedback for Mid-loop dots from player marks alone (never looks at stored solution).
 * Returns array of 'bad' | '' per dot in P.midloop.
 */
export function midloopStates(P, marks) {
  if (!P.hasMidloop) return [];
  const fakeSt = { e: marks.edges, cell: null };
  return P.midloop.map((m) => {
    if (m.dir !== 'C') {
      if (marks.edges[m.edge] === E_OFF) return 'bad';
      return hasValidMidloopK(P, fakeSt, m, m.axis) ? '' : 'bad';
    }
    return (hasValidMidloopK(P, fakeSt, m, 0) || hasValidMidloopK(P, fakeSt, m, 1)) ? '' : 'bad';
  });
}

export const midloopVariant = {
  id: 'midloop',
  name: 'Mid-loop',
  field: 'midloop',
  ruleFlag: 'midloopOnly',
  closeInfoKey: 'midIdx',
  active: (P) => Boolean(P && P.hasMidloop),
  stateKey: 'midloopState',
  helpCardId: 'help-card-midloop',
  helpClause: 'passing through every teal Mid-loop dot',
  guideAnchor: '#variant-midloop',
  hintClueLabel: 'the Mid-loop dot',
  hasVertexClueAt: (P, i) => Boolean(P.hasMidloop && P.midloopAtCell[i] >= 0),
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasMidloop
    && (rule.startsWith('mid') || (roles && roles.clue && roles.clue.some((i) => P.midloopAtCell[i] >= 0))),
  ),
  docSection: {
    id: 'variant-midloop',
    title: 'Mid-loop',
    icon: '🎯',
    summaryMd: 'Every teal dot sits either on an intersection (even straight run: 2, 4, …) or on a segment midpoint (odd straight run: 1, 3, …). The single closed loop must pass **straight through** every teal dot with **equal straight lengths** on both sides up to the 90° turns at each end. Because intersection dots always go straight through, diagonal Inside/Outside shading (`faceClue`) also applies to them.',
    summaryHtml: 'Every teal dot sits either on an intersection (even straight run: 2, 4, …) or on a segment midpoint (odd straight run: 1, 3, …). The single closed loop must pass <b>straight through</b> every teal dot with <b>equal straight lengths</b> on both sides up to the 90° turns at each end. Because intersection dots always go straight through, diagonal Inside/Outside shading (<a href="#faceClue"><code>faceClue</code></a>) also applies to them.',
  },
  compile: compileMidloop,
  serialize: serializeMidloop,
  parseToken: parseMidloopToken,
  symmetry: symmetryMidloop,
  rotateCW: rotateMidloopCW,
  isSatisfied: isMidloopSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedMidloopOnClose,
  propagateClue: propagateMidloopDot,
  clueStates: midloopStates,
  autoX: autoXMidloop,
  autoXIterative: true,
  requiredCells: (P) => {
    const out = [];
    for (let k = 0; k < P.midloop.length; k++) {
      out.push(P.midloop[k].a, P.midloop[k].b);
    }
    return out;
  },
  hashOrd: (a, p) => (a.r * p.cols + a.c) * 3 + (a.dir === 'C' ? 0 : a.dir === 'H' ? 1 : 2),
  preservesSymmetry(P, def, cellMap, edgeMap) {
    for (let i = 0; i < P.N; i++) {
      if ((P.midloopAtCell[i] >= 0) !== (P.midloopAtCell[cellMap[i]] >= 0)) return false;
    }
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] < 0) continue;
      if ((P.midloopAtEdge[x] >= 0) !== (P.midloopAtEdge[edgeMap[x]] >= 0)) return false;
    }
    return true;
  },
  auditLabel: 'Mid-loop dots',
  auditSeed: 45678,
  auditRaw(raw, { allVoids, seenCircles, givenWalls }) {
    const seenM = new Set();
    for (const md of raw.midloop || []) {
      if (md.dir !== 'C' && md.dir !== 'H' && md.dir !== 'V') return `bad midloop dir "${md.dir}"`;
      if (md.r < 0 || md.c < 0 || (md.dir === 'C' ? (md.r >= raw.rows || md.c >= raw.cols)
        : md.dir === 'H' ? (md.r >= raw.rows || md.c >= raw.cols - 1)
        : (md.r >= raw.rows - 1 || md.c >= raw.cols))) {
        return 'midloop dot outside the board';
      }
      const mk = `${md.r}:${md.c}:${md.dir}`;
      if (seenM.has(mk)) return 'duplicate midloop dot';
      seenM.add(mk);
      if (md.dir === 'C') {
        const idx = md.r * raw.cols + md.c;
        if (allVoids.has(idx)) return 'midloop dot on void/castle cell';
        if (seenCircles.has(idx)) return 'midloop dot collides with circle clue';
      } else {
        const a = md.r * raw.cols + md.c;
        const b = md.dir === 'H' ? a + 1 : a + raw.cols;
        if (allVoids.has(a) || allVoids.has(b)) return 'midloop edge dot touches a void/castle cell';
        if (givenWalls.has(mk)) return 'midloop edge dot on a given wall';
      }
    }
    return null;
  },
  badKeyPrefix: 'm',
  renderLayer: 'overlay',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const rMid = S * 0.165;
    for (let k = 0; k < P.midloop.length; k++) {
      const md = P.midloop[k];
      const mx = md.dir === 'H' ? vx(md.c) + S / 2 : vx(md.c);
      const my = md.dir === 'V' ? vy(md.r) + S / 2 : vy(md.r);
      const st = states[k] === 'bad' && show.has(`m${k}`) ? ' bad' : '';
      g += `<circle class="midloop-dot${st}" cx="${mx}" cy="${my}" r="${rMid}"/>`;
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    for (const md of P.midloop) {
      const mx = md.dir === 'H' ? md.c + 0.5 : md.c;
      const my = md.dir === 'V' ? md.r + 0.5 : md.r;
      g += `<circle class="midloop-halo" cx="${mx}" cy="${my}" r="0.20" fill="#fff"/>`;
      g += `<circle class="midloop-dot" cx="${mx}" cy="${my}" r="0.155" fill="${INK}"/>`;
      g += `<circle class="midloop-core" cx="${mx}" cy="${my}" r="0.07" fill="#fff"/>`;
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    for (const md of P.midloop) {
      const mx = md.dir === 'H' ? vx(md.c) + S / 2 : vx(md.c);
      const my = md.dir === 'V' ? vy(md.r) + S / 2 : vy(md.r);
      g += `<circle cx="${mx}" cy="${my}" r="${S * 0.165}" fill="#0d9488" stroke="#ffffff" stroke-width="2"/>`;
    }
    return g;
  },
};
