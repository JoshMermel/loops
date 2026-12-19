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
import { drawnArmLen } from './_segment_rays.js';

/** Axis directions: axis 0 = vertical (dNeg=0 U, dPos=2 D), axis 1 = horizontal (dNeg=3 L, dPos=1 R). */
const AXIS_NEG = [0, 3];
const AXIS_POS = [2, 1];
const AXIS_PERP0 = [1, 0];
const AXIS_PERP1 = [3, 2];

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
function hasPerpOnAt(ed, e, u, p0, p1) {
  const x0 = ed[u * 4 + p0], x1 = ed[u * 4 + p1];
  return (x0 >= 0 && e[x0] === E_ON) || (x1 >= 0 && e[x1] === E_ON);
}

/**
 * True if vertex `u` can serve as a 90° turn endpoint along `axis`:
 * must NOT already have BOTH perpendicular edges ON (would force degree 3),
 * and must have at least one perpendicular edge available (on-board, not OFF, neighbor not OFF).
 */
function canTurnAt(ed, nb, e, cell, clue, u, p0, p1) {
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
function scanMidloopAxis(P, st, m, axis, negE, posE, negC, posC, stopAtFirst = false) {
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
function hasValidMidloopK(P, st, m, axis) {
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

// ------------------------------------------------------------ Human-style Mid-loop rules

/** Determine a dot's known straight axis (0=V, 1=H) or -1 if undecided. */
function knownAxisOf(P, st, m) {
  if (m.dir !== 'C') return st.e[m.edge] === E_ON ? m.axis : -1;
  const i4 = m.cell * 4, ed = P.ed, e = st.e;
  const vOn = (ed[i4] >= 0 && e[ed[i4]] === E_ON) || (ed[i4 + 2] >= 0 && e[ed[i4 + 2]] === E_ON);
  const hOn = (ed[i4 + 1] >= 0 && e[ed[i4 + 1]] === E_ON) || (ed[i4 + 3] >= 0 && e[ed[i4 + 3]] === E_ON);
  if (vOn && !hOn) return 0;
  if (hOn && !vOn) return 1;
  return -1;
}

/** Measure immediate straight stop distance (first OFF/border/perp-ON/Black/dot) from `start` along `dir`. */
function sideBlockedDist(P, st, start, dir, axis, checkStartPerp) {
  const { ed, nb, midloopAtCell, midloopAtEdge } = P;
  const e = st.e, cell = st.cell;
  const clue = P.clueCells && P.clueCells.length ? (st.clue || P.clue) : null;
  const p0 = AXIS_PERP0[axis], p1 = AXIS_PERP1[axis];
  let cur = start;
  for (let d = 0; ; d++) {
    if ((d > 0 || checkStartPerp) && (hasPerpOnAt(ed, e, cur, p0, p1) || (clue && clue[cur] === BLACK))) return d;
    const x = ed[cur * 4 + dir];
    if (x < 0 || e[x] === E_OFF) return d;
    // A collinear edge dot at edge d+1 prevents stopping at distance d (would merge runs), so max stop is d-1
    if (midloopAtEdge && midloopAtEdge[x] >= 0) return d > 0 ? d - 1 : 0;
    const nxt = nb[cur * 4 + dir];
    if (cell && cell[nxt] === OFF) return d;
    if (midloopAtCell && midloopAtCell[nxt] >= 0) return d;
    cur = nxt;
  }
}

/** Local check for Rule 2 (`midVertexAxis`): can vertex dot `i` step 1 cell straight on both sides of `axis`? */
function localAxisOk(P, st, i, axis) {
  const { ed, nb, midloopAtCell, midloopAtEdge } = P;
  const e = st.e, cell = st.cell;
  if (hasPerpOnAt(ed, e, i, AXIS_PERP0[axis], AXIS_PERP1[axis])) return false;
  const d0 = AXIS_NEG[axis], d1 = AXIS_POS[axis];
  const x0 = ed[i * 4 + d0];
  if (x0 < 0 || e[x0] === E_OFF || (midloopAtEdge && midloopAtEdge[x0] >= 0)) return false;
  const j0 = nb[i * 4 + d0];
  if (cell[j0] === OFF || (midloopAtCell && midloopAtCell[j0] >= 0)) return false;
  const x1 = ed[i * 4 + d1];
  if (x1 < 0 || e[x1] === E_OFF || (midloopAtEdge && midloopAtEdge[x1] >= 0)) return false;
  const j1 = nb[i * 4 + d1];
  if (cell[j1] === OFF || (midloopAtCell && midloopAtCell[j1] >= 0)) return false;
  return true;
}

/** Single-dot evaluator for Rule 2 (`midVertexAxis`). Returns `{ sets, info }` or null. */
function checkMidVertexAxis(P, st, k) {
  const m = P.midloop[k];
  if (m.dir !== 'C') return null;
  const i = m.cell;
  const { ed } = P;
  const e = st.e;
  const i4 = i * 4;
  // Early exit when all 4 incident edges are already decided
  const eu = ed[i4], er = ed[i4 + 1], edn = ed[i4 + 2], el = ed[i4 + 3];
  if ((eu < 0 || e[eu] !== E_UNKNOWN) && (er < 0 || e[er] !== E_UNKNOWN)
    && (edn < 0 || e[edn] !== E_UNKNOWN) && (el < 0 || e[el] !== E_UNKNOWN)) return null;
  const vOk = localAxisOk(P, st, i, 0);
  const hOk = localAxisOk(P, st, i, 1);
  if (vOk === hOk) return null;
  const axis = vOk ? 0 : 1;
  const sets = [];
  const e0 = ed[i4 + AXIS_NEG[axis]], e1 = ed[i4 + AXIS_POS[axis]];
  const p0 = ed[i4 + AXIS_PERP0[axis]], p1 = ed[i4 + AXIS_PERP1[axis]];
  if (e[e0] === E_UNKNOWN) sets.push(['e', e0, E_ON]);
  if (e[e1] === E_UNKNOWN) sets.push(['e', e1, E_ON]);
  if (p0 >= 0 && e[p0] === E_UNKNOWN) sets.push(['e', p0, E_OFF]);
  if (p1 >= 0 && e[p1] === E_UNKNOWN) sets.push(['e', p1, E_OFF]);
  return sets.length ? { sets, info: { midIdx: k, cell: i, axis } } : null;
}

/** Single-dot evaluator for Rule 3 (`midSymExtend`). Returns `{ sets, info }` or null. */
function checkMidSymExtend(P, st, k) {
  const m = P.midloop[k];
  const axis = knownAxisOf(P, st, m);
  if (axis < 0) return null;
  const { ed, nb } = P;
  const e = st.e;
  const dNeg = AXIS_NEG[axis], dPos = AXIS_POS[axis];
  const lenN = drawnArmLen(ed, nb, e, m.a, dNeg);
  const lenP = drawnArmLen(ed, nb, e, m.b, dPos);
  const target = Math.max(lenN, lenP, m.dir === 'C' ? 1 : 0);
  if (lenN >= target && lenP >= target) return null;
  const sets = [];
  let cur = m.a;
  for (let s = 1; s <= target; s++) {
    const x = ed[cur * 4 + dNeg];
    if (x < 0 || e[x] === E_OFF) return null;
    if (e[x] === E_UNKNOWN) sets.push(['e', x, E_ON]);
    cur = nb[cur * 4 + dNeg];
  }
  cur = m.b;
  for (let s = 1; s <= target; s++) {
    const x = ed[cur * 4 + dPos];
    if (x < 0 || e[x] === E_OFF) return null;
    if (e[x] === E_UNKNOWN) sets.push(['e', x, E_ON]);
    cur = nb[cur * 4 + dPos];
  }
  return sets.length ? { sets, info: { midIdx: k, cell: m.a, cell2: m.b, axis, target } } : null;
}

/** Single-dot evaluator for Rule 4 (`midSymCap`). Returns `{ sets, info }` or null. */
function checkMidSymCap(P, st, k) {
  const m = P.midloop[k];
  const axis = knownAxisOf(P, st, m);
  if (axis < 0) return null;
  const { ed, nb } = P;
  const e = st.e;
  const dNeg = AXIS_NEG[axis], dPos = AXIS_POS[axis];
  let lenN = 0, endN = m.a;
  while (true) {
    const x = ed[endN * 4 + dNeg];
    if (x < 0 || e[x] !== E_ON) break;
    lenN++;
    endN = nb[endN * 4 + dNeg];
  }
  let lenP = 0, endP = m.b;
  while (true) {
    const x = ed[endP * 4 + dPos];
    if (x < 0 || e[x] !== E_ON) break;
    lenP++;
    endP = nb[endP * 4 + dPos];
  }
  const minDrawn = lenN < lenP ? lenN : lenP;
  const kMin = m.dir === 'C' ? 1 : 0;
  if (minDrawn < kMin) return null;
  // Early exit: if both caps at minDrawn are already non-unknown, check only whether a tighter block exists below minDrawn
  if (lenN === lenP) {
    const cN = ed[endN * 4 + dNeg];
    const cP = ed[endP * 4 + dPos];
    if ((cN < 0 || e[cN] !== E_UNKNOWN) && (cP < 0 || e[cP] !== E_UNKNOWN)) return null;
  }
  const blkN = sideBlockedDist(P, st, m.a, dNeg, axis, m.dir !== 'C');
  const blkP = sideBlockedDist(P, st, m.b, dPos, axis, m.dir !== 'C');
  const maxSym = blkN < blkP ? blkN : blkP;
  if (minDrawn < maxSym || maxSym < kMin) return null;
  let curN = m.a, curP = m.b;
  if (maxSym === lenN && maxSym === lenP) {
    curN = endN; curP = endP;
  } else {
    for (let s = 0; s < maxSym; s++) { curN = nb[curN * 4 + dNeg]; curP = nb[curP * 4 + dPos]; }
  }
  const capN = ed[curN * 4 + dNeg];
  const capP = ed[curP * 4 + dPos];
  const sets = [];
  if (capN >= 0 && e[capN] === E_UNKNOWN) sets.push(['e', capN, E_OFF]);
  if (capP >= 0 && e[capP] === E_UNKNOWN) sets.push(['e', capP, E_OFF]);
  return sets.length ? { sets, info: { midIdx: k, cell: m.a, cell2: m.b, axis, cap: maxSym, endN: curN, endP: curP } } : null;
}

/** Rule 2 (Beginner, weight 3): a vertex Mid-loop dot blocked on one axis goes straight along the other. */
function findMidVertexAxis(P, st) {
  if (!P.hasMidloop) return [];
  const out = [];
  for (let k = 0; k < P.midloop.length; k++) {
    const h = checkMidVertexAxis(P, st, k);
    if (h) out.push(h);
  }
  return out;
}

/** Rule 3 (Beginner, weight 4): symmetric arm extension. */
function findMidSymExtend(P, st) {
  if (!P.hasMidloop) return [];
  const out = [];
  for (let k = 0; k < P.midloop.length; k++) {
    const h = checkMidSymExtend(P, st, k);
    if (h) out.push(h);
  }
  return out;
}

/** Rule 4 (Beginner, weight 5): symmetric turn cap. */
function findMidSymCap(P, st) {
  if (!P.hasMidloop) return [];
  const out = [];
  for (let k = 0; k < P.midloop.length; k++) {
    const h = checkMidSymCap(P, st, k);
    if (h) out.push(h);
  }
  return out;
}

/**
 * Diagnose why candidate symmetric stop lengths along `axis` around Mid-loop dot `m` fail,
 * so `midLengthForce` and `midVertexParity` can explain the exact wall/turn blocker concisely.
 * Only called when a rule actually fires (zero hot-path cost).
 */
function diagnoseMidAxis(P, st, m, axis) {
  const { ed, nb, midloopAtCell, midloopAtEdge } = P;
  const e = st.e, cell = st.cell;
  const clue = P.clueCells && P.clueCells.length ? (st.clue || P.clue) : null;
  const dNeg = AXIS_NEG[axis], dPos = AXIS_POS[axis];
  const p0 = AXIS_PERP0[axis], p1 = AXIS_PERP1[axis];
  const isC = m.dir === 'C';
  const kMin = isC ? 1 : 0;

  const sideMax = (start, dir, checkStartPerp) => {
    let cur = start;
    for (let d = 0; ; d++) {
      if ((d > 0 || checkStartPerp) && (hasPerpOnAt(ed, e, cur, p0, p1) || (clue && clue[cur] === BLACK))) return { max: d, stopCell: cur };
      const x = ed[cur * 4 + dir];
      if (x < 0 || e[x] === E_OFF) return { max: d, stopCell: cur };
      if (midloopAtEdge && midloopAtEdge[x] >= 0) return { max: d > 0 ? d - 1 : 0, stopCell: cur };
      const nxt = nb[cur * 4 + dir];
      if ((cell && cell[nxt] === OFF) || (midloopAtCell && midloopAtCell[nxt] >= 0)) return { max: d, stopCell: cur };
      cur = nxt;
    }
  };
  const sN = sideMax(m.a, dNeg, !isC);
  const sP = sideMax(m.b, dPos, !isC);
  const maxSym = Math.min(sN.max, sP.max);

  // Walk step-by-step up to maxSym and classify each failing step j
  const failAt = new Map(); // j -> { why: 'noTurn' | 'forcedCont' | 'black', cell, side: 'neg' | 'pos' }
  let curN = m.a, curP = m.b;
  const checkStep = (j) => {
    if (j === 0 && clue && (clue[curN] === BLACK || clue[curP] === BLACK)) {
      const bc = clue[curN] === BLACK ? curN : curP;
      failAt.set(0, { why: 'black', cell: bc, side: bc === curN ? 'neg' : 'pos' });
      return;
    }
    const nextN = ed[curN * 4 + dNeg], nextP = ed[curP * 4 + dPos];
    const forcedN = nextN >= 0 && (e[nextN] === E_ON || (midloopAtEdge && midloopAtEdge[nextN] >= 0));
    const forcedP = nextP >= 0 && (e[nextP] === E_ON || (midloopAtEdge && midloopAtEdge[nextP] >= 0));
    if (forcedN || forcedP) {
      failAt.set(j, { why: 'forcedCont', cell: forcedN ? curN : curP, side: forcedN ? 'neg' : 'pos' });
      return;
    }
    if (!canTurnAt(ed, nb, e, cell, clue, curN, p0, p1)) {
      failAt.set(j, { why: 'noTurn', cell: curN, side: 'neg' });
    } else if (!canTurnAt(ed, nb, e, cell, clue, curP, p0, p1)) {
      failAt.set(j, { why: 'noTurn', cell: curP, side: 'pos' });
    }
  };
  if (kMin === 0) checkStep(0);
  for (let j = 1; j <= maxSym; j++) {
    const ne = ed[curN * 4 + dNeg], pe = ed[curP * 4 + dPos];
    if (ne < 0 || pe < 0) break;
    curN = nb[curN * 4 + dNeg];
    curP = nb[curP * 4 + dPos];
    checkStep(j);
  }
  return { maxN: sN.max, maxP: sP.max, maxSym, stopN: sN.stopCell, stopP: sP.stopCell, failAt };
}

/** Single-dot evaluator for Rule 5 (`midLengthForce`). Returns `{ sets, info }` or null. */
function checkMidLengthForce(P, st, k, fast = false) {
  const m = P.midloop[k];
  const axis = knownAxisOf(P, st, m);
  if (axis < 0) return null;
  const { ed, nb } = P;
  const e = st.e;
  const dNeg = AXIS_NEG[axis], dPos = AXIS_POS[axis];
  // Early exit on already-completed dots (equal drawn arms capped OFF/border on both ends)
  let lenN = 0, endN = m.a;
  while (true) {
    const x = ed[endN * 4 + dNeg];
    if (x < 0 || e[x] !== E_ON) break;
    lenN++;
    endN = nb[endN * 4 + dNeg];
  }
  let lenP = 0, endP = m.b;
  while (true) {
    const x = ed[endP * 4 + dPos];
    if (x < 0 || e[x] !== E_ON) break;
    lenP++;
    endP = nb[endP * 4 + dPos];
  }
  if (lenN === lenP && lenN >= (m.dir === 'C' ? 1 : 0)) {
    const cN = ed[endN * 4 + dNeg], cP = ed[endP * 4 + dPos];
    if ((cN < 0 || e[cN] === E_OFF) && (cP < 0 || e[cP] === E_OFF)) return null;
  }
  ensureRayScratch(P.rows > P.cols ? P.rows : P.cols);
  const packed = scanMidloopAxis(P, st, m, axis, mlNegE, mlPosE, mlNegC, mlPosC, false);
  if (packed === 0) return null;
  const validCount = packed >>> 16;
  const minK = packed & 0xffff;
  const sets = [];
  for (let j = 1; j <= minK; j++) {
    if (e[mlNegE[j]] === E_UNKNOWN) sets.push(['e', mlNegE[j], E_ON]);
    if (e[mlPosE[j]] === E_UNKNOWN) sets.push(['e', mlPosE[j], E_ON]);
  }
  if (validCount === 1) {
    const capN = ed[mlNegC[minK] * 4 + dNeg];
    const capP = ed[mlPosC[minK] * 4 + dPos];
    if (capN >= 0 && e[capN] === E_UNKNOWN) sets.push(['e', capN, E_OFF]);
    if (capP >= 0 && e[capP] === E_UNKNOWN) sets.push(['e', capP, E_OFF]);
  }
  if (!sets.length) return null;
  if (fast) {
    return {
      sets,
      info: { midIdx: k, cell: m.a, cell2: m.b, axis, minK, exact: validCount === 1 },
    };
  }
  const diag = diagnoseMidAxis(P, st, m, axis);
  const kMin = m.dir === 'C' ? 1 : 0;
  const drawn = Math.max(lenN, lenP, kMin);
  // Find concrete blocker: if forcing extension (minK > drawn), why couldn't `drawn` stop?
  // If capping at minK (exact), why couldn't `minK + 1` work?
  const shortFail = minK > drawn ? (diag.failAt.get(drawn) || diag.failAt.get(minK - 1) || null) : null;
  const longFail = validCount === 1 ? (diag.failAt.get(minK + 1) || null) : null;
  return {
    sets,
    info: {
      midIdx: k, cell: m.a, cell2: m.b, axis, minK, exact: validCount === 1,
      maxN: diag.maxN, maxP: diag.maxP, maxSym: diag.maxSym,
      stopN: diag.stopN, stopP: diag.stopP, drawn, shortFail, longFail,
    },
  };
}

/**
 * Rule 5 (Medium, weight 11): Mid-loop exact-length / gap deduction — along a known axis,
 * eliminating impossible stop lengths forces a larger minimum extension or a unique cap.
 */
function findMidLengthForce(P, st, opts) {
  if (!P.hasMidloop) return [];
  const fast = Boolean(opts && opts.fast);
  const out = [];
  for (let k = 0; k < P.midloop.length; k++) {
    const h = checkMidLengthForce(P, st, k, fast);
    if (h) out.push(h);
  }
  return out;
}

/** Single-dot evaluator for Rule 6 (`midVertexParity`). Returns `{ sets, info }` or null. */
function checkMidVertexParity(P, st, k, fast = false) {
  const m = P.midloop[k];
  if (m.dir !== 'C' || knownAxisOf(P, st, m) >= 0) return null;
  ensureRayScratch(P.rows > P.cols ? P.rows : P.cols);
  const pV = scanMidloopAxis(P, st, m, 0, mlNegE, mlPosE, mlNegC, mlPosC, false);
  const pH = scanMidloopAxis(P, st, m, 1, mlNegE2, mlPosE2, mlNegC2, mlPosC2, false);
  if ((pV === 0) === (pH === 0)) return null;
  const axis = pV !== 0 ? 0 : 1;
  const packed = pV !== 0 ? pV : pH;
  const negE = pV !== 0 ? mlNegE : mlNegE2;
  const posE = pV !== 0 ? mlPosE : mlPosE2;
  const { ed } = P;
  const e = st.e;
  const i = m.cell;
  const sets = [];
  const p0 = ed[i * 4 + AXIS_PERP0[axis]], p1 = ed[i * 4 + AXIS_PERP1[axis]];
  if (p0 >= 0 && e[p0] === E_UNKNOWN) sets.push(['e', p0, E_OFF]);
  if (p1 >= 0 && e[p1] === E_UNKNOWN) sets.push(['e', p1, E_OFF]);
  const minK = packed & 0xffff;
  for (let j = 1; j <= minK; j++) {
    if (e[negE[j]] === E_UNKNOWN) sets.push(['e', negE[j], E_ON]);
    if (e[posE[j]] === E_UNKNOWN) sets.push(['e', posE[j], E_ON]);
  }
  if (!sets.length) return null;
  if (fast) {
    return { sets, info: { midIdx: k, cell: i, axis } };
  }
  const diag = diagnoseMidAxis(P, st, m, 1 - axis);
  const firstFail = diag.failAt.get(1) || (diag.failAt.size ? diag.failAt.values().next().value : null);
  return {
    sets,
    info: {
      midIdx: k, cell: i, axis,
      badMaxSym: diag.maxSym, badFail: firstFail,
    },
  };
}

/**
 * Rule 6 (Medium, weight 12): Mid-loop vertex axis elimination — an unoriented vertex dot whose
 * one axis has zero feasible symmetric half-lengths must run along the other axis.
 */
function findMidVertexParity(P, st, opts) {
  if (!P.hasMidloop) return [];
  const fast = Boolean(opts && opts.fast);
  const out = [];
  for (let k = 0; k < P.midloop.length; k++) {
    const h = checkMidVertexParity(P, st, k, fast);
    if (h) out.push(h);
  }
  return out;
}

// Zero-allocation scratch buffers for findMidPair (never called recursively)
let mlPairSimE = new Int8Array(0);
let mlPairApplied = new Int32Array(0);
let mlPairSeenB = new Int32Array(0);
let mlPairSeenBSeq = 0;

function ensureMidPairScratch(numEdges, numDots) {
  if (mlPairSimE.length < numEdges) {
    mlPairSimE = new Int8Array(numEdges);
    mlPairApplied = new Int32Array(numEdges);
  }
  if (mlPairSeenB.length < numDots) {
    mlPairSeenB = new Int32Array(numDots);
    mlPairSeenBSeq = 0;
  }
}

/**
 * Rule 6 (`midPair`, Hard w=42): two-dot Mid-loop interaction.
 * For each Mid-loop dot `A`, tests its binary local choice:
 *   - Undecided vertex dot: running vertically vs. horizontally.
 *   - Known-axis dot with equal drawn arms: stopping here vs. extending one step symmetrically.
 * Applies `A`'s own forced straight run & endpoint caps/turns, then checks whether any affected
 * Mid-loop dot `B` is left with zero valid symmetric straight segments.
 */
export function findMidPair(P, st, opts = null) {
  if (!P.hasMidloop || P.midloop.length < 2) return [];
  const fast = Boolean(opts && opts.fast);
  const { ed, nb, cols, edgeA, edgeB, midloop, midloopByRow, midloopByCol } = P;
  const e = st.e;
  const nDots = midloop.length;
  ensureMidPairScratch(P.numEdges, nDots);
  mlPairSimE.set(e);
  const simE = mlPairSimE;
  const simSt = { e: simE, cell: st.cell, clue: st.clue };
  const applied = mlPairApplied;
  const seenB = mlPairSeenB;
  const out = [];
  const seenKey = new Set();
  let appLen = 0;

  const setSim = (x, val) => {
    if (x < 0) return true;
    const cur = simE[x];
    if (cur === val) return true;
    if (cur !== E_UNKNOWN) return false;
    simE[x] = val;
    applied[appLen++] = x;
    return true;
  };
  const forceTurnIfOnePerp = (u, axis) => {
    const p0 = ed[u * 4 + AXIS_PERP0[axis]], p1 = ed[u * 4 + AXIS_PERP1[axis]];
    const v0 = p0 >= 0 ? simE[p0] : E_OFF;
    const v1 = p1 >= 0 ? simE[p1] : E_OFF;
    if (v0 === E_OFF && v1 === E_UNKNOWN) return setSim(p1, E_ON);
    if (v1 === E_OFF && v0 === E_UNKNOWN) return setSim(p0, E_ON);
    if (v0 === E_ON && v1 === E_UNKNOWN) return setSim(p1, E_OFF);
    if (v1 === E_ON && v0 === E_UNKNOWN) return setSim(p0, E_OFF);
    return !(v0 === E_OFF && v1 === E_OFF) && !(v0 === E_ON && v1 === E_ON);
  };
  const applyDotA = (aIdx, m, axis) => {
    if (!propagateMidloopDot(P, simSt, aIdx, setSim, () => true)) return false;
    const dNeg = AXIS_NEG[axis], dPos = AXIS_POS[axis];
    const p0 = AXIS_PERP0[axis], p1 = AXIS_PERP1[axis];
    let curN = m.a, lenN = 0;
    while (true) {
      const x = ed[curN * 4 + dNeg];
      if (x < 0 || simE[x] !== E_ON) break;
      if (lenN > 0 || m.dir !== 'C') {
        if (!setSim(ed[curN * 4 + p0], E_OFF) || !setSim(ed[curN * 4 + p1], E_OFF)) return false;
      }
      lenN++;
      curN = nb[curN * 4 + dNeg];
    }
    let curP = m.b, lenP = 0;
    while (true) {
      const x = ed[curP * 4 + dPos];
      if (x < 0 || simE[x] !== E_ON) break;
      if (lenP > 0 || m.dir !== 'C') {
        if (!setSim(ed[curP * 4 + p0], E_OFF) || !setSim(ed[curP * 4 + p1], E_OFF)) return false;
      }
      lenP++;
      curP = nb[curP * 4 + dPos];
    }
    const nextN = ed[curN * 4 + dNeg], nextP = ed[curP * 4 + dPos];
    if (nextN < 0 || simE[nextN] === E_OFF) { if (!forceTurnIfOnePerp(curN, axis)) return false; }
    if (nextP < 0 || simE[nextP] === E_OFF) { if (!forceTurnIfOnePerp(curP, axis)) return false; }
    return true;
  };
  const checkDotBBroken = (b) => {
    const mB = midloop[b];
    if (mB.dir !== 'C') {
      return simE[mB.edge] === E_OFF || !hasValidMidloopK(P, simSt, mB, mB.axis);
    }
    return !hasValidMidloopK(P, simSt, mB, 0) && !hasValidMidloopK(P, simSt, mB, 1);
  };
  const findBrokenNeighbor = (aIdx) => {
    if (++mlPairSeenBSeq >= 0x7ffffff0) { seenB.fill(0); mlPairSeenBSeq = 1; }
    const bSeq = mlPairSeenBSeq;
    seenB[aIdx] = bSeq;
    for (let i = 0; i < appLen; i++) {
      const y = applied[i];
      const u = edgeA[y], v = edgeB[y];
      const rU = (u / cols) | 0, cU = u - rU * cols;
      const rV = (v / cols) | 0, cV = v - rV * cols;
      const rListU = midloopByRow[rU];
      for (let j = 0; j < rListU.length; j++) {
        const b = rListU[j];
        if (seenB[b] === bSeq) continue;
        seenB[b] = bSeq;
        if (checkDotBBroken(b)) return b;
      }
      const cListU = midloopByCol[cU];
      for (let j = 0; j < cListU.length; j++) {
        const b = cListU[j];
        if (seenB[b] === bSeq) continue;
        seenB[b] = bSeq;
        if (checkDotBBroken(b)) return b;
      }
      if (rV !== rU) {
        const rListV = midloopByRow[rV];
        for (let j = 0; j < rListV.length; j++) {
          const b = rListV[j];
          if (seenB[b] === bSeq) continue;
          seenB[b] = bSeq;
          if (checkDotBBroken(b)) return b;
        }
      }
      if (cV !== cU) {
        const cListV = midloopByCol[cV];
        for (let j = 0; j < cListV.length; j++) {
          const b = cListV[j];
          if (seenB[b] === bSeq) continue;
          seenB[b] = bSeq;
          if (checkDotBBroken(b)) return b;
        }
      }
    }
    return -1;
  };
  const undoSim = () => {
    for (let i = 0; i < appLen; i++) simE[applied[i]] = E_UNKNOWN;
    appLen = 0;
  };

  for (let a = 0; a < nDots; a++) {
    const m = midloop[a];
    const axis = knownAxisOf(P, st, m);

    if (axis < 0) {
      if (m.dir !== 'C') continue;
      const i4 = m.cell * 4;
      for (let tryAxis = 0; tryAxis < 2; tryAxis++) {
        appLen = 0;
        const e0 = ed[i4 + AXIS_NEG[tryAxis]], e1 = ed[i4 + AXIS_POS[tryAxis]];
        const p0 = ed[i4 + AXIS_PERP0[tryAxis]], p1 = ed[i4 + AXIS_PERP1[tryAxis]];
        const ok = e0 >= 0 && e1 >= 0
          && setSim(e0, E_ON) && setSim(e1, E_ON)
          && setSim(p0, E_OFF) && setSim(p1, E_OFF)
          && applyDotA(a, m, tryAxis);
        const brk = (ok && appLen > 0) ? findBrokenNeighbor(a) : -1;
        undoSim();
        if (brk >= 0) {
          const goodAxis = tryAxis ^ 1;
          const sets = [];
          const g0 = ed[i4 + AXIS_NEG[goodAxis]], g1 = ed[i4 + AXIS_POS[goodAxis]];
          const gp0 = ed[i4 + AXIS_PERP0[goodAxis]], gp1 = ed[i4 + AXIS_PERP1[goodAxis]];
          if (g0 >= 0 && e[g0] === E_UNKNOWN) sets.push(['e', g0, E_ON]);
          if (g1 >= 0 && e[g1] === E_UNKNOWN) sets.push(['e', g1, E_ON]);
          if (gp0 >= 0 && e[gp0] === E_UNKNOWN) sets.push(['e', gp0, E_OFF]);
          if (gp1 >= 0 && e[gp1] === E_UNKNOWN) sets.push(['e', gp1, E_OFF]);
          if (sets.length) {
            const key = `a:${a}:${goodAxis}`;
            if (!seenKey.has(key)) {
              seenKey.add(key);
              out.push({
                sets,
                info: { midIdx: a, otherMidIdx: brk, kind: 'axis', axis: goodAxis, tryAxis },
              });
              if (fast) return out;
            }
          }
        }
      }
      continue;
    }

    const dNeg = AXIS_NEG[axis], dPos = AXIS_POS[axis];
    const p0Dir = AXIS_PERP0[axis], p1Dir = AXIS_PERP1[axis];
    let lenN = 0, tipN = m.a;
    while (true) {
      const x = ed[tipN * 4 + dNeg];
      if (x < 0 || e[x] !== E_ON) break;
      lenN++;
      tipN = nb[tipN * 4 + dNeg];
    }
    let lenP = 0, tipP = m.b;
    while (true) {
      const x = ed[tipP * 4 + dPos];
      if (x < 0 || e[x] !== E_ON) break;
      lenP++;
      tipP = nb[tipP * 4 + dPos];
    }
    if (lenN !== lenP || (m.dir === 'C' && lenN < 1)) continue;
    const nextN = ed[tipN * 4 + dNeg], nextP = ed[tipP * 4 + dPos];
    if (nextN < 0 || nextP < 0 || e[nextN] !== E_UNKNOWN || e[nextP] !== E_UNKNOWN) continue;

    // Try stopping at current tips -> if breaks B, must extend
    appLen = 0;
    const okStop = setSim(nextN, E_OFF) && setSim(nextP, E_OFF)
      && forceTurnIfOnePerp(tipN, axis) && forceTurnIfOnePerp(tipP, axis);
    const brkStop = okStop ? findBrokenNeighbor(a) : -1;
    undoSim();
    if (brkStop >= 0) {
      const key = `e:${nextN}:${nextP}:1`;
      if (!seenKey.has(key)) {
        seenKey.add(key);
        out.push({
          sets: [['e', nextN, E_ON], ['e', nextP, E_ON]],
          info: { midIdx: a, otherMidIdx: brkStop, kind: 'mustExtend', axis, k: lenN },
        });
        if (fast) return out;
      }
    }

    // Try extending 1 step -> if breaks B, must stop here
    appLen = 0;
    const okExt = setSim(nextN, E_ON) && setSim(nextP, E_ON)
      && setSim(ed[tipN * 4 + p0Dir], E_OFF) && setSim(ed[tipN * 4 + p1Dir], E_OFF)
      && setSim(ed[tipP * 4 + p0Dir], E_OFF) && setSim(ed[tipP * 4 + p1Dir], E_OFF)
      && applyDotA(a, m, axis);
    const brkExt = okExt ? findBrokenNeighbor(a) : -1;
    undoSim();
    if (brkExt >= 0) {
      const key = `e:${nextN}:${nextP}:0`;
      if (!seenKey.has(key)) {
        seenKey.add(key);
        out.push({
          sets: [['e', nextN, E_OFF], ['e', nextP, E_OFF]],
          info: { midIdx: a, otherMidIdx: brkExt, kind: 'mustStop', axis, k: lenN },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/**
 * Lookahead medium-step helper for `js/imagine.js` (parallels `whiteBothStraight` at step 7):
 * keeps `runHypothesis` in sync with `propagateMidloopDot` so Mid-loop lookaheads don't fall through to `tryEdge`.
 */
export function findMediumMidloopStep(P, st, tryEmit, scopeMids = null) {
  if (!P.hasMidloop) return null;
  const len = scopeMids ? scopeMids.length : P.midloop.length;
  for (let i = 0; i < len; i++) {
    const k = scopeMids ? scopeMids[i] : i;
    const h = checkMidLengthForce(P, st, k);
    if (h) { const em = tryEmit('midLengthForce', h.sets, h.info); if (em) return em; }
  }
  for (let i = 0; i < len; i++) {
    const k = scopeMids ? scopeMids[i] : i;
    const h = checkMidVertexParity(P, st, k);
    if (h) { const em = tryEmit('midVertexParity', h.sets, h.info); if (em) return em; }
  }
  return null;
}

/**
 * Lookahead easy-step helper for `js/imagine.js`: iterates across all hits of all 3 Beginner Mid-loop
 * rules (optionally restricted to dirty `scopeMids`) and passes each through `tryEmit` so `forbid`
 * ablation never skips later hits or later rules.
 */
export function findEasyMidloopStep(P, st, tryEmit, scopeMids = null) {
  if (!P.hasMidloop) return null;
  const len = scopeMids ? scopeMids.length : P.midloop.length;
  for (let i = 0; i < len; i++) {
    const k = scopeMids ? scopeMids[i] : i;
    const h = checkMidVertexAxis(P, st, k);
    if (h) { const em = tryEmit('midVertexAxis', h.sets, h.info); if (em) return em; }
  }
  for (let i = 0; i < len; i++) {
    const k = scopeMids ? scopeMids[i] : i;
    const h = checkMidSymExtend(P, st, k);
    if (h) { const em = tryEmit('midSymExtend', h.sets, h.info); if (em) return em; }
  }
  for (let i = 0; i < len; i++) {
    const k = scopeMids ? scopeMids[i] : i;
    const h = checkMidSymCap(P, st, k);
    if (h) { const em = tryEmit('midSymCap', h.sets, h.info); if (em) return em; }
  }
  return null;
}

/**
 * Zero-allocation Mid-loop contradiction check for `js/imagine.js` (optionally scoped to `scopeMids`).
 * Returns `{ kind: 'midloop', midIdx, cell, cell2? }` or null.
 */
export function midloopContradiction(P, st, scopeMids = null) {
  if (!P.hasMidloop) return null;
  const len = scopeMids ? scopeMids.length : P.midloop.length;
  for (let i = 0; i < len; i++) {
    const k = scopeMids ? scopeMids[i] : i;
    const m = P.midloop[k];
    if (m.dir !== 'C') {
      if (st.e[m.edge] === E_OFF || !hasValidMidloopK(P, st, m, m.axis)) {
        return { kind: 'midloop', midIdx: k, cell: m.a, cell2: m.b };
      }
    } else if (!hasValidMidloopK(P, st, m, 0) && !hasValidMidloopK(P, st, m, 1)) {
      return { kind: 'midloop', midIdx: k, cell: m.cell };
    }
  }
  return null;
}

/** Human Mid-loop rules for splicing into `RULES` in `js/rating.js`. */
const MIDLOOP_RULES = [
  {
    id: 'midVertexAxis',
    tier: 'Beginner',
    weight: 3,
    label: 'a Mid-loop dot on an intersection whose one direction is blocked goes straight the other way',
    find: findMidVertexAxis,
  },
  {
    id: 'midSymExtend',
    tier: 'Beginner',
    weight: 4,
    label: 'when a Mid-loop straight segment extends further on one side, extend the opposite side to match',
    find: findMidSymExtend,
  },
  {
    id: 'midSymCap',
    tier: 'Beginner',
    weight: 5,
    label: 'when one side of a Mid-loop segment must turn, the matching distance on the opposite side must also turn',
    find: findMidSymCap,
  },
  {
    id: 'midLengthForce',
    tier: 'Medium',
    weight: 11,
    label: 'eliminating impossible stop lengths along a Mid-loop dot forces its straight run to extend or turn',
    find: findMidLengthForce,
  },
  {
    id: 'midVertexParity',
    tier: 'Medium',
    weight: 12,
    label: 'an intersection Mid-loop dot with no valid symmetric length along one axis runs along the other',
    find: findMidVertexParity,
  },
  {
    id: 'midPair',
    tier: 'Hard',
    weight: 42,
    label: 'two Mid-loop dots interact: orienting, stopping, or extending one leaves the other with no valid symmetric straight segment',
    find: findMidPair,
  },
];

// ------------------------------------------------------------ Hint explanations

/** Format a Mid-loop dot's human location (e.g., `B3` for a vertex dot, `B3–C3` for an edge dot). */
function midDotLoc(P, m, { cellName, edgeName }) {
  return m.dir === 'C' ? cellName(P, m.cell) : edgeName(P, m.edge);
}

/** Short chain clause for Mid-loop steps inside an imagined chain (`js/explain.js`). */
function describeMidloopChainStep(P, s, helpers) {
  if (!P.hasMidloop || !s.info || s.info.midIdx === undefined) return null;
  const m = P.midloop[s.info.midIdx];
  if (!m) return null;
  const loc = midDotLoc(P, m, helpers);
  const axisWord = s.info.axis === 0 ? 'vertically' : 'horizontally';
  switch (s.rule) {
    case 'midVertexAxis':
    case 'midVertexParity':
      return `the Mid-loop dot at ${loc} must run ${axisWord}`;
    case 'midSymExtend':
      return `the Mid-loop dot at ${loc} must extend symmetrically ${axisWord}`;
    case 'midSymCap':
      return `the Mid-loop dot at ${loc} must end symmetrically at both ends`;
    case 'midLengthForce':
      return `the Mid-loop dot at ${loc} must ${s.info.exact ? 'end symmetrically' : 'extend symmetrically'}`;
    case 'midPair': {
      const mB = P.midloop[s.info.otherMidIdx];
      const locB = mB ? midDotLoc(P, mB, helpers) : '';
      return `the Mid-loop dots at ${loc} and ${locB} interact (${s.info.kind === 'axis' ? `must run ${axisWord}` : s.info.kind === 'mustExtend' ? 'must extend' : 'must end here'})`;
    }
    default:
      return null;
  }
}

/** Full explanation + non-spoiling nudge for Mid-loop rules (`js/explain.js`). */
function explainMidloopStep(P, { rule, info, targets }, helpers) {
  if (!P.hasMidloop || !info || info.midIdx === undefined) return null;
  const m = P.midloop[info.midIdx];
  if (!m) return null;
  const { cellName, describeMarks, roles, nudgeRoles } = helpers;
  const loc = midDotLoc(P, m, helpers);
  const axisWord = info.axis === 0 ? 'vertically' : 'horizontally';
  const otherAxis = info.axis === 0 ? 'horizontally' : 'vertically';
  const segsWord = (n) => `${n} segment${n === 1 ? '' : 's'}`;

  if (m.dir === 'C') {
    roles.clue.push(m.cell);
    nudgeRoles.clue.push(m.cell);
  } else {
    roles.clue.push(m.a, m.b);
    nudgeRoles.clue.push(m.a, m.b);
  }

  switch (rule) {
    case 'midVertexAxis':
      return {
        nudge: `Look at the Mid-loop dot at ${loc} — check which straight direction through it is still open.`,
        text: `The Mid-loop dot at ${loc} cannot run ${otherAxis}, so the loop must run ${axisWord} through ${loc}.`,
      };
    case 'midSymExtend':
      return {
        nudge: `Look at the Mid-loop dot at ${loc} — compare how far the straight segment extends on each side.`,
        text: `Because ${loc} must sit at the midpoint of its straight run, extending the matching side forces: ${describeMarks(P, targets)}.`,
      };
    case 'midSymCap':
      return info.cap === 0
        ? {
          nudge: `Look at the Mid-loop dot on ${loc} — check the farthest straight run possible on each side.`,
          text: `One end of the Mid-loop segment ${loc} must end immediately, so the opposite end must also end immediately: ${describeMarks(P, targets)}.`,
        }
        : {
          nudge: `Look at the Mid-loop dot at ${loc} — check the farthest straight run possible on each side.`,
          text: `One side of the Mid-loop dot at ${loc} can extend at most ${segsWord(info.cap)}, so the opposite side must also end after ${segsWord(info.cap)}: ${describeMarks(P, targets)}.`,
        };
    case 'midLengthForce': {
      const dirNeg = info.axis === 0 ? 'up' : 'left';
      const dirPos = info.axis === 0 ? 'down' : 'right';
      const limitSide = info.maxN <= info.maxP ? dirNeg : dirPos;
      const limitStop = info.maxN <= info.maxP ? info.stopN : info.stopP;
      const acts = describeMarks(P, targets);
      const nudge = `Look at the Mid-loop dot at ${loc} — check which symmetric lengths have a valid 90° exit at both ends.`;
      // Case 1: forced to extend past `drawn` because shorter stop fails
      if (info.shortFail) {
        const fc = info.shortFail.cell;
        roles.focus.push(fc); nudgeRoles.focus.push(fc);
        const why = info.shortFail.why === 'noTurn'
          ? `cannot end at ${cellName(P, fc)} (no 90° exit)`
          : info.shortFail.why === 'black'
            ? `cannot end at black circle ${cellName(P, fc)}`
            : `must continue straight past ${cellName(P, fc)}`;
        const verdict = info.exact
          ? `so both sides must extend to exact length ${info.minK}`
          : `so both sides must extend by at least ${segsWord(info.minK)}`;
        return { nudge, text: `The Mid-loop dot at ${loc} ${why}, ${verdict}: ${acts}.` };
      }
      // Case 2: capped at `minK` because extending to `minK + 1` fails
      if (info.exact && info.longFail) {
        const fc = info.longFail.cell;
        roles.focus.push(fc); nudgeRoles.focus.push(fc);
        const failDir = info.longFail.side === 'neg' ? dirNeg : dirPos;
        const why = info.longFail.why === 'noTurn'
          ? `extending ${segsWord(info.minK + 1)} ${failDir} to ${cellName(P, fc)} has no 90° exit to end there`
          : `extending ${segsWord(info.minK + 1)} ${failDir} to ${cellName(P, fc)} would continue straight past ${cellName(P, fc)}`;
        const capClause = info.maxSym === info.minK + 1
          ? `can extend at most ${segsWord(info.maxSym)} ${limitSide} (blocked at ${cellName(P, limitStop)}), and ${why}`
          : `can extend at most ${segsWord(info.maxSym)} symmetrically, and ${why}`;
        const verdict = info.minK === 0 ? `so it cannot extend` : `so both sides must end after ${segsWord(info.minK)}`;
        return { nudge, text: `The Mid-loop dot at ${loc} ${capClause} — ${verdict}: ${acts}.` };
      }
      const verdict = info.exact
        ? (info.minK === 0 ? `cannot extend symmetrically` : `only fits symmetric extension of ${segsWord(info.minK)}`)
        : `must extend by at least ${segsWord(info.minK)} on both sides`;
      return { nudge, text: `The Mid-loop dot at ${loc} ${verdict} — ${acts}.` };
    }
    case 'midVertexParity': {
      const nudge = `Look at the Mid-loop dot at ${loc} — check whether any symmetric straight run fits ${otherAxis}.`;
      const acts = describeMarks(P, targets);
      if (info.badFail) {
        const fc = info.badFail.cell;
        roles.focus.push(fc); nudgeRoles.focus.push(fc);
        const why = info.badFail.why === 'noTurn'
          ? `cannot end at ${cellName(P, fc)} (no 90° exit)`
          : `must continue straight past ${cellName(P, fc)} beyond its ${segsWord(info.badMaxSym)} limit`;
        return {
          nudge,
          text: `Running ${otherAxis} through ${loc} can extend at most ${segsWord(info.badMaxSym)} per side and ${why}, so it must run ${axisWord}: ${acts}.`,
        };
      }
      return {
        nudge,
        text: `The Mid-loop dot at ${loc} cannot fit any symmetric straight run ${otherAxis}, so it must run ${axisWord}: ${acts}.`,
      };
    }
    case 'midPair': {
      const mB = P.midloop[info.otherMidIdx];
      if (mB) {
        if (mB.dir === 'C') {
          roles.problem.push(mB.cell);
          nudgeRoles.focus.push(mB.cell);
        } else {
          roles.problem.push(mB.a, mB.b);
          nudgeRoles.focus.push(mB.a, mB.b);
        }
      }
      const locB = mB ? midDotLoc(P, mB, helpers) : 'the highlighted dot';
      const acts = describeMarks(P, targets);
      if (info.kind === 'axis') {
        const tryWord = info.tryAxis === 0 ? 'vertically' : 'horizontally';
        return {
          nudge: `Check how the Mid-loop dot at ${loc} and the dot at ${locB} interact if ${loc} runs ${tryWord}.`,
          text: `If the Mid-loop dot at ${loc} ran ${tryWord}, the dot at ${locB} would have no valid symmetric straight segment — so ${loc} must run ${axisWord}: ${acts}.`,
        };
      }
      if (info.kind === 'mustExtend') {
        return {
          nudge: `Check what happens to the Mid-loop dot at ${locB} if the dot at ${loc} ends here.`,
          text: `Ending the Mid-loop dot at ${loc} here leaves the dot at ${locB} with no valid symmetric straight segment — so ${loc} must extend symmetrically: ${acts}.`,
        };
      }
      return {
        nudge: `Check what happens to the Mid-loop dot at ${locB} if the dot at ${loc} extends further.`,
        text: `Extending the Mid-loop dot at ${loc} further leaves the dot at ${locB} with no valid symmetric straight segment — so ${loc} must end here: ${acts}.`,
      };
    }
    default:
      return null;
  }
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
  rules: MIDLOOP_RULES,
  explain: explainMidloopStep,
  describeChainStep: describeMidloopChainStep,
  hashOrd: (a, p) => (a.r * p.cols + a.c) * 3 + (a.dir === 'C' ? 0 : a.dir === 'H' ? 1 : 2),
  vertexParity(P) {
    if (!P.hasMidloop) return null;
    const straight = [];
    for (let k = 0; k < P.midloop.length; k++) {
      const md = P.midloop[k];
      if (md.dir === 'C') straight.push({ cell: md.cell, r: md.r, c: md.c, reason: { kind: 'midDiag', cell: md.cell, midIdx: k } });
    }
    return straight.length ? { straight } : null;
  },
  describeParityLink(P, reason, dst, col, { cellName }) {
    return reason.kind === 'midDiag'
      ? `flipping diagonally across Mid-loop dot ${cellName(P, reason.cell)} makes ${dst} ${col}`
      : null;
  },
  faceParityCopy(P, clueCells, edgeStr) {
    if (!P.hasMidloop || !clueCells.some((c) => P.midloopAtCell[c] >= 0)) return null;
    return {
      heading: 'Mid-loop shading',
      nudge: `Look at ${edgeStr} and the highlighted Mid-loop ${clueCells.length === 1 ? 'dot' : 'dots'} — use diagonal Inside/Outside shading to compare the squares on either side.`,
    };
  },
  describeCloseTarget(P, info, { cellName, edgeName }) {
    const m = info.midIdx !== undefined && info.midIdx >= 0 && P.midloop ? P.midloop[info.midIdx] : null;
    if (!m) return null;
    return {
      label: `the Mid-loop dot at ${midDotLoc(P, m, { cellName, edgeName })}`,
      cells: m.dir === 'C' ? [m.cell] : [m.a, m.b],
    };
  },
  describeBroke(P, broke, { cellName, edgeName }) {
    if (broke.kind !== 'midloop') return null;
    const m = P.midloop && P.midloop[broke.midIdx];
    const loc = m ? (m.dir === 'C' ? cellName(P, m.cell) : edgeName(P, m.edge)) : cellName(P, broke.cell);
    const cells = m ? (m.dir === 'C' ? [m.cell] : [m.a, m.b]) : [broke.cell];
    return {
      text: `the Mid-loop dot at ${loc} has no valid symmetric straight segment`,
      cells,
      area: [],
    };
  },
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
