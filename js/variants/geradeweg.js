// Geradeweg ("Straight Path") constraint module (pure logic, no DOM).
//
// Rules: each clue is a circled positive integer `n` (`n >= 1`, CSV `r:c:GW<n>`) placed on a grid
// intersection `(r, c)`. The single closed loop must pass through every circled number, and every
// straight segment of the loop touching that number must have total length exactly `n`:
//   * Straight through the circle: the single maximal straight segment containing it has length `n`
//     (so `n = 1` can never go straight through — a straight run always has length >= 2).
//   * Turning 90° at the circle: BOTH orthogonal straight arms meeting at that corner have length `n`.

const E_UNKNOWN = 0, E_ON = 1, E_OFF = 2;
const OFF = 1;

const DIR_WORD = ['up', 'right', 'down', 'left'];
const PERP_DIRS = [[1, 3], [0, 2], [1, 3], [0, 2]];
const CORNERS = [[0, 1], [1, 2], [2, 3], [3, 0]];

/** True if edge `x` is in any Geradeweg clue's local watch neighborhood (used for lookahead frontier). */
export function isGeradeEdge(P, x) {
  return Boolean(P.hasGeradeweg && P._gwEdgeMask && P._gwEdgeMask[x]);
}

/**
 * Compile Geradeweg clues onto puzzle `P`.
 * Attaches: `geradeweg`, `hasGeradeweg`, `geradeAtCell`, `geradeImpossible`,
 * `_egwOff`, `_egwData`, `_gwEdgeMask`.
 */
export function compileGeradeweg(P, raw) {
  const { rows, cols, N, numEdges, ed, nb, isVoid, clueAt, midloopAtCell, edgeA } = P;
  const rawGw = Array.isArray(raw.geradeweg) ? raw.geradeweg : [];
  const geradeweg = [];
  let geradeAtCell = null;
  let geradeImpossible = false;
  let _egwOff = null;
  let _egwData = null;
  let _gwEdgeMask = null;

  if (rawGw.length > 0) {
    geradeAtCell = new Int16Array(N).fill(-1);
    for (let k = 0; k < rawGw.length; k++) {
      const g = rawGw[k];
      const { r, c, n } = g;
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= rows || c < 0 || c >= cols) {
        throw new Error(`geradeweg clue out of bounds at ${r},${c}`);
      }
      if (!Number.isInteger(n) || n < 1 || n >= Math.max(rows, cols)) {
        throw new Error(`bad geradeweg number "${n}" at ${r},${c}`);
      }
      const cell = r * cols + c;
      if (isVoid[cell]) throw new Error(`geradeweg clue on void cell at ${r},${c}`);
      if (clueAt[cell] >= 0) throw new Error(`geradeweg clue collides with circle clue at ${r},${c}`);
      if (midloopAtCell && midloopAtCell[cell] >= 0) throw new Error(`geradeweg clue collides with midloop dot at ${r},${c}`);
      if (geradeAtCell[cell] >= 0) throw new Error(`duplicate geradeweg clue at ${r},${c}`);
      geradeAtCell[cell] = k;
      geradeweg.push({
        r, c, n, cell,
        rayE: [[], [], [], []],
        rayV: [[cell], [cell], [cell], [cell]],
        placements: [],
        watchEdges: [],
      });
    }

    // Build rays, prefiltered static placements, and CSR edge-to-clue wakeup adjacency
    const edgeLists = Array.from({ length: numEdges }, () => []);
    _gwEdgeMask = new Uint8Array(numEdges);

    for (let k = 0; k < geradeweg.length; k++) {
      const g = geradeweg[k];
      const { cell, n } = g;

      for (let d = 0; d < 4; d++) {
        const re = [];
        const rv = [cell];
        let cur = cell;
        for (let step = 0; step <= n; step++) {
          const x = ed[cur * 4 + d];
          if (x < 0) break;
          const nxt = nb[cur * 4 + d];
          if (nxt < 0 || isVoid[nxt]) break;
          re.push(x);
          rv.push(nxt);
          cur = nxt;
        }
        g.rayE[d] = re;
        g.rayV[d] = rv;
      }

      // Check whether a leg of exact length `len` along `d` is statically possible
      // (fits on board/voids, no mismatched Geradeweg clue along 1..len, endpoint has >=1 perpendicular edge)
      const legStaticOk = (d, len) => {
        const re = g.rayE[d], rv = g.rayV[d];
        if (re.length < len) return false;
        for (let s = 1; s <= len; s++) {
          const u = rv[s];
          const ok2 = geradeAtCell[u];
          if (ok2 >= 0 && geradeweg[ok2].n !== n) return false;
        }
        const end = rv[len];
        const [p0, p1] = PERP_DIRS[d];
        if (ed[end * 4 + p0] < 0 && ed[end * 4 + p1] < 0) return false;
        return true;
      };

      const buildPlacement = (kind, d1, len1, d2, len2) => {
        if (!legStaticOk(d1, len1) || !legStaticOk(d2, len2)) return null;
        const onEdges = [];
        const offSet = new Set();
        const midCells = [];

        const addLeg = (d, len) => {
          const re = g.rayE[d], rv = g.rayV[d];
          const [p0, p1] = PERP_DIRS[d];
          for (let s = 0; s < len; s++) onEdges.push(re[s]);
          if (len < re.length) offSet.add(re[len]);
          // Strictly interior vertices along a straight run must have both perpendicular edges OFF
          for (let s = 1; s < len; s++) {
            const u = rv[s];
            midCells.push(u);
            const x0 = ed[u * 4 + p0];
            const x1 = ed[u * 4 + p1];
            if (x0 >= 0) offSet.add(x0);
            if (x1 >= 0) offSet.add(x1);
          }
        };
        addLeg(d1, len1);
        addLeg(d2, len2);

        for (let d = 0; d < 4; d++) {
          if (d === d1 || d === d2) continue;
          if (g.rayE[d].length > 0) offSet.add(g.rayE[d][0]);
        }

        const end1 = g.rayV[d1][len1];
        const end2 = g.rayV[d2][len2];
        const [e1p0, e1p1] = PERP_DIRS[d1];
        const [e2p0, e2p1] = PERP_DIRS[d2];
        return {
          kind,
          d1, len1, d2, len2,
          onEdges: Int32Array.from(onEdges),
          offEdges: Int32Array.from(offSet),
          midCells: Int32Array.from(midCells),
          end1,
          end1p0: ed[end1 * 4 + e1p0],
          end1p1: ed[end1 * 4 + e1p1],
          end2,
          end2p0: ed[end2 * 4 + e2p0],
          end2p1: ed[end2 * 4 + e2p1],
        };
      };

      const placements = [];
      // Straight Vertical (U+D) & Horizontal (R+L), only possible when n >= 2
      if (n >= 2) {
        for (let a = 1; a < n; a++) {
          const plV = buildPlacement('V', 0, a, 2, n - a);
          if (plV) placements.push(plV);
        }
        for (let a = 1; a < n; a++) {
          const plH = buildPlacement('H', 1, a, 3, n - a);
          if (plH) placements.push(plH);
        }
      }
      // 4 Corner turns (both orthogonal arms have exact length n)
      for (let ci = 0; ci < 4; ci++) {
        const [d1, d2] = CORNERS[ci];
        const plC = buildPlacement('C', d1, n, d2, n);
        if (plC) placements.push(plC);
      }

      g.placements = placements;
      if (placements.length === 0) geradeImpossible = true;

      // Collect watch edges (all edges that can be forced ON/OFF by placement intersection,
      // including intermediate perpendicular edges and endpoint turn edges) and CSR wakeup edges.
      const watchSet = new Set();
      for (let pi = 0; pi < placements.length; pi++) {
        const pl = placements[pi];
        for (let j = 0; j < pl.onEdges.length; j++) watchSet.add(pl.onEdges[j]);
        for (let j = 0; j < pl.offEdges.length; j++) watchSet.add(pl.offEdges[j]);
        if (pl.end1p0 >= 0) watchSet.add(pl.end1p0);
        if (pl.end1p1 >= 0) watchSet.add(pl.end1p1);
        if (pl.end2p0 >= 0) watchSet.add(pl.end2p0);
        if (pl.end2p1 >= 0) watchSet.add(pl.end2p1);
      }
      for (let d = 0; d < 4; d++) {
        if (g.rayE[d].length > 0) watchSet.add(g.rayE[d][0]);
      }
      g.watchEdges = Int32Array.from(watchSet);
      for (const x of watchSet) {
        if (x >= 0 && edgeA[x] >= 0) {
          _gwEdgeMask[x] = 1;
          edgeLists[x].push(k);
        }
      }
    }

    _egwOff = new Int32Array(numEdges + 1);
    let total = 0;
    for (let x = 0; x < numEdges; x++) {
      _egwOff[x] = total;
      total += edgeLists[x].length;
    }
    _egwOff[numEdges] = total;
    _egwData = new Int16Array(total);
    let pos = 0;
    for (let x = 0; x < numEdges; x++) {
      const lst = edgeLists[x];
      for (let j = 0; j < lst.length; j++) _egwData[pos++] = lst[j];
    }
  }

  P.geradeweg = geradeweg;
  P.hasGeradeweg = geradeweg.length > 0;
  P.geradeAtCell = geradeAtCell;
  P.geradeImpossible = geradeImpossible;
  P._egwOff = _egwOff;
  P._egwData = _egwData;
  P._gwEdgeMask = _gwEdgeMask;
}

/** Serialize Geradeweg clues into CSV tokens `r:c:GW<n>`. */
export function serializeGeradeweg(p, parts) {
  for (const g of p.geradeweg || []) parts.push(`${g.r}:${g.c}:GW${g.n}`);
}

/** Parse a Geradeweg CSV token `(r, c, tag, acc)`. Returns true if matched. */
export function parseGeradewegToken(r, c, tag, acc) {
  if (!tag.startsWith('GW') || tag.length < 3) return false;
  const n = Number(tag.slice(2));
  if (!Number.isInteger(n) || n < 1) return false;
  acc.geradeweg.push({ r, c, n });
  return true;
}

/** Symmetry serialization for Geradeweg clues under dihedral transform `(swap, flipR, flipC)`. */
export function symmetryGeradeweg(p, swap, flipR, flipC) {
  const list = p.geradeweg || [];
  if (!list.length) return '';
  const R = swap ? p.cols : p.rows;
  const C = swap ? p.rows : p.cols;
  return '|GW:' + list.map((g) => {
    let r = g.r, c = g.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    return [r * C + c, `${r}:${c}:${g.n}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

/** Rotate Geradeweg clues 90° clockwise: `(r, c) -> (c, rows - 1 - r)`. */
export function rotateGeradewegCW(P) {
  const R = P.rows;
  return (P.geradeweg || []).map((g) => ({ r: g.c, c: R - 1 - g.r, n: g.n }));
}

// ------------------------------------------------------------ Placement feasibility & exact propagator

/** True if static placement `pl` is consistent with current edge/cell state `st`. */
export function placementFeasible(st, pl) {
  const e = st.e;
  const cell = st.cell;

  const on = pl.onEdges;
  for (let i = 0; i < on.length; i++) if (e[on[i]] === E_OFF) return false;

  // offEdges already includes inactive clue exits, leg caps, and intermediate perpendicular edges
  const off = pl.offEdges;
  for (let i = 0; i < off.length; i++) if (e[off[i]] === E_ON) return false;

  if (cell) {
    const mc = pl.midCells;
    for (let i = 0; i < mc.length; i++) if (cell[mc[i]] === OFF) return false;
    if (cell[pl.end1] === OFF || cell[pl.end2] === OFF) return false;
  }

  // Endpoint 1 must be able to turn 90° (neither dead-end nor already deg-2 perpendicular)
  const e1v0 = pl.end1p0 >= 0 ? e[pl.end1p0] : E_OFF;
  const e1v1 = pl.end1p1 >= 0 ? e[pl.end1p1] : E_OFF;
  if (e1v0 === E_OFF && e1v1 === E_OFF) return false;
  if (e1v0 === E_ON && e1v1 === E_ON) return false;

  // Endpoint 2 must be able to turn 90°
  const e2v0 = pl.end2p0 >= 0 ? e[pl.end2p0] : E_OFF;
  const e2v1 = pl.end2p1 >= 0 ? e[pl.end2p1] : E_OFF;
  if (e2v0 === E_OFF && e2v1 === E_OFF) return false;
  if (e2v0 === E_ON && e2v1 === E_ON) return false;

  return true;
}

/** True if Geradeweg clue `g` has at least one feasible placement in `st`. */
export function hasValidGeradePlacement(st, g) {
  const pls = g.placements;
  for (let i = 0; i < pls.length; i++) {
    if (placementFeasible(st, pls[i])) return true;
  }
  return false;
}

// Reusable scratch buffers for zero-allocation intersection in propagateGeradeClue / findGeradePlacements
let gwStamp = new Int32Array(0);
let gwOnCnt = new Int32Array(0);
let gwOffCnt = new Int32Array(0);
let gwStampSeq = 0;

function ensureGwScratch(numEdges) {
  if (gwStamp.length >= numEdges) return;
  gwStamp = new Int32Array(numEdges);
  gwOnCnt = new Int32Array(numEdges);
  gwOffCnt = new Int32Array(numEdges);
}

/**
 * Tally per-edge ON/OFF counts across every feasible placement of Geradeweg clue `g` into
 * shared scratch buffers (`gwStamp`, `gwOnCnt`, `gwOffCnt`) for `curSeq = gwStampSeq`.
 * Also records conditional endpoint 90° turn forcings (e.g. if one perpendicular at `end1`
 * is OFF/missing, the other must be ON; if one is ON, the other must be OFF).
 */
function tallyGeradePlacements(P, st, g) {
  const pls = g.placements;
  const e = st.e;
  ensureGwScratch(P.numEdges);
  if (++gwStampSeq >= 0x7ffffff0) { gwStamp.fill(0); gwStampSeq = 1; }
  const curSeq = gwStampSeq;

  const bumpOn = (x) => {
    if (gwStamp[x] !== curSeq) { gwStamp[x] = curSeq; gwOnCnt[x] = 1; gwOffCnt[x] = 0; }
    else gwOnCnt[x]++;
  };
  const bumpOff = (x) => {
    if (gwStamp[x] !== curSeq) { gwStamp[x] = curSeq; gwOnCnt[x] = 0; gwOffCnt[x] = 1; }
    else gwOffCnt[x]++;
  };
  const tallyEndTurn = (p0, p1) => {
    const v0 = p0 >= 0 ? e[p0] : E_OFF;
    const v1 = p1 >= 0 ? e[p1] : E_OFF;
    if (v0 === E_OFF && p1 >= 0 && v1 === E_UNKNOWN) bumpOn(p1);
    else if (v1 === E_OFF && p0 >= 0 && v0 === E_UNKNOWN) bumpOn(p0);
    else if (v0 === E_ON && p1 >= 0 && v1 === E_UNKNOWN) bumpOff(p1);
    else if (v1 === E_ON && p0 >= 0 && v0 === E_UNKNOWN) bumpOff(p0);
  };

  let count = 0;
  for (let pi = 0; pi < pls.length; pi++) {
    const pl = pls[pi];
    if (!placementFeasible(st, pl)) continue;
    count++;
    const on = pl.onEdges;
    for (let j = 0; j < on.length; j++) bumpOn(on[j]);
    const off = pl.offEdges;
    for (let j = 0; j < off.length; j++) bumpOff(off[j]);
    tallyEndTurn(pl.end1p0, pl.end1p1);
    tallyEndTurn(pl.end2p0, pl.end2p1);
  }
  return count;
}

/** Exact solver propagator for Geradeweg clue index `k` (called from `js/logic.js` `propagate()`). */
export function propagateGeradeClue(P, st, k, setEdge) {
  const g = P.geradeweg[k];
  const count = tallyGeradePlacements(P, st, g);
  if (count === 0) return false;

  const curSeq = gwStampSeq;
  const e = st.e;
  const we = g.watchEdges;
  for (let i = 0; i < we.length; i++) {
    const x = we[i];
    if (e[x] !== E_UNKNOWN || gwStamp[x] !== curSeq) continue;
    if (gwOnCnt[x] === count) {
      if (!setEdge(x, E_ON)) return false;
    } else if (gwOffCnt[x] === count) {
      if (!setEdge(x, E_OFF)) return false;
    }
  }
  return true;
}

// ------------------------------------------------------------ Direct loop satisfaction checks

/** Measure contiguous E_ON edges from vertex `start` along direction `dir`. */
function drawnLen(ed, nb, e, start, dir) {
  let len = 0, cur = start;
  while (true) {
    const x = ed[cur * 4 + dir];
    if (x < 0 || e[x] !== E_ON) break;
    len++;
    cur = nb[cur * 4 + dir];
  }
  return len;
}

/** True if Geradeweg clue `g` is exactly satisfied by the E_ON edges in `e`. */
function isSingleGeradeSatisfied(P, e, g) {
  const { ed, nb } = P;
  const c4 = g.cell * 4;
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
  const l1 = drawnLen(ed, nb, e, g.cell, d1);
  const l2 = drawnLen(ed, nb, e, g.cell, d2);
  if ((d1 ^ 2) === d2) return (l1 + l2) === g.n;
  return l1 === g.n && l2 === g.n;
}

/** Return index of first Geradeweg clue NOT satisfied by E_ON edges in `e`, or -1 if all satisfied. */
export function firstUnsatisfiedGerade(P, e) {
  if (!P.hasGeradeweg) return -1;
  for (let k = 0; k < P.geradeweg.length; k++) {
    if (!isSingleGeradeSatisfied(P, e, P.geradeweg[k])) return k;
  }
  return -1;
}

/** True if every Geradeweg clue on `P` is satisfied by the completed loop in `e`. */
export function isGeradeSatisfied(P, e) {
  return firstUnsatisfiedGerade(P, e) < 0;
}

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

// ------------------------------------------------------------ Live error states & Auto-X

/** Zero-false-positive live error & satisfied ('done') states for Geradeweg circles. */
export function geradeStates(P, marks) {
  if (!P.hasGeradeweg) return [];
  const e = marks.edges;
  const autoX = marks.autoX;
  const fakeSt = { e, cell: null };
  const { ed, nb } = P;
  const armCapped = (g, d, len) => {
    const re = g.rayE[d];
    if (len >= re.length) return true;
    const cap = re[len];
    if (e[cap] === E_OFF || (autoX && autoX[cap])) return true;
    const end = g.rayV[d][len];
    const [p0, p1] = PERP_DIRS[d];
    const ep0 = ed[end * 4 + p0], ep1 = ed[end * 4 + p1];
    return (ep0 >= 0 && e[ep0] === E_ON) || (ep1 >= 0 && e[ep1] === E_ON);
  };
  return P.geradeweg.map((g) => {
    if (!hasValidGeradePlacement(fakeSt, g)) return 'bad';
    const c4 = g.cell * 4;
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
    const l1 = drawnLen(ed, nb, e, g.cell, d1);
    const l2 = drawnLen(ed, nb, e, g.cell, d2);
    const okLen = (d1 ^ 2) === d2 ? (l1 + l2 === g.n) : (l1 === g.n && l2 === g.n);
    if (okLen && armCapped(g, d1, l1) && armCapped(g, d2, l2)) return 'done';
    return '';
  });
}

/**
 * Immediate local Auto-X bookkeeping for Geradeweg (zero spoilers):
 *   1. Edge directly between two adjacent Geradeweg clues with different numbers -> X.
 *   2. `n = 1` clue with 1 drawn edge -> opposite edge X + cap after 1 step X.
 *   3. Known turn (2 perpendicular drawn edges) -> cap at step `n` when `n` edges are drawn along an arm.
 *   4. Known straight (2 opposite drawn edges) whose drawn straight length already equals `n` -> both caps X.
 */
export function autoXGerade(P, w, add) {
  if (!P.hasGeradeweg) return;
  const { ed, nb, geradeweg, geradeAtCell } = P;

  for (let k = 0; k < geradeweg.length; k++) {
    const g = geradeweg[k];
    const c4 = g.cell * 4;
    const onDirs = [];
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0) continue;
      const u = nb[c4 + d];
      const ok2 = geradeAtCell[u];
      if (ok2 >= 0 && geradeweg[ok2].n !== g.n) add(x);
      if (w[x] === 1) onDirs.push(d);
    }

    if (g.n === 1 && onDirs.length === 1) {
      const d = onDirs[0];
      const opp = ed[c4 + (d ^ 2)];
      if (opp >= 0) add(opp);
      if (g.rayE[d].length > 1) add(g.rayE[d][1]);
    } else if (onDirs.length === 2) {
      const [d1, d2] = onDirs;
      const l1 = drawnLen(ed, nb, w, g.cell, d1);
      const l2 = drawnLen(ed, nb, w, g.cell, d2);
      if ((d1 ^ 2) === d2) {
        if (l1 + l2 === g.n) {
          if (l1 < g.rayE[d1].length) add(g.rayE[d1][l1]);
          if (l2 < g.rayE[d2].length) add(g.rayE[d2][l2]);
        }
      } else {
        if (l1 === g.n && g.n < g.rayE[d1].length) add(g.rayE[d1][g.n]);
        if (l2 === g.n && g.n < g.rayE[d2].length) add(g.rayE[d2][g.n]);
      }
    }
  }
}

// ------------------------------------------------------------ Human-style Geradeweg rules

/**
 * Return `null` if a standalone leg of exact length `len` along `d` from Geradeweg clue `g` fits locally,
 * or a structured reason object `{ why, ... }` explaining the specific blocker for clear hint prose.
 */
function legFailureReason(P, st, g, d, len) {
  const re = g.rayE[d], rv = g.rayV[d];
  if (re.length < len) return { why: 'wall' };
  const e = st.e, cell = st.cell, ed = P.ed;
  const [p0, p1] = PERP_DIRS[d];
  for (let s = 0; s < len; s++) if (e[re[s]] === E_OFF) return { why: 'wall' };
  for (let s = 1; s < len; s++) {
    const u = rv[s];
    if (cell && cell[u] === OFF) return { why: 'wall' };
    const k2 = P.geradeAtCell[u];
    if (k2 >= 0 && P.geradeweg[k2].n !== g.n) return { why: 'diffClue', hit: u, otherN: P.geradeweg[k2].n };
    const ep0 = ed[u * 4 + p0], ep1 = ed[u * 4 + p1];
    if ((ep0 >= 0 && e[ep0] === E_ON) || (ep1 >= 0 && e[ep1] === E_ON)) return { why: 'perpLine', hit: u };
  }
  const end = rv[len];
  if (cell && cell[end] === OFF) return { why: 'endDead', end };
  const kEnd = P.geradeAtCell[end];
  if (kEnd >= 0 && P.geradeweg[kEnd].n !== g.n) return { why: 'diffClue', hit: end, otherN: P.geradeweg[kEnd].n };
  if (len < re.length && e[re[len]] === E_ON) return { why: 'overshoot', end };
  const ep0 = ed[end * 4 + p0], ep1 = ed[end * 4 + p1];
  const v0 = ep0 >= 0 ? e[ep0] : E_OFF;
  const v1 = ep1 >= 0 ? e[ep1] : E_OFF;
  if (v0 === E_OFF && v1 === E_OFF) return { why: 'endDead', end };
  if (v0 === E_ON && v1 === E_ON) return { why: 'endFull', end };
  return null;
}

/** True if a standalone leg of exact length `len` along `d` from Geradeweg clue `g` fits locally. */
function legFitsSingleAxis(P, st, g, d, len) {
  return legFailureReason(P, st, g, d, len) === null;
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
        if (legFitsSingleAxis(P, st, g, oppDir, 1)) {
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
        if (!legFitsSingleAxis(P, st, g, d, g.n)) continue;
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
 * when one side's max reach is `< n`, or caps the opposite side once the drawn run reaches `n`.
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
        if (pl.kind !== axisKind || !placementFeasible(st, pl)) continue;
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
      const l1 = drawnLen(ed, nb, e, g.cell, d1);
      const l2 = drawnLen(ed, nb, e, g.cell, d2);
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
 * (Cross-axis corner-partner failures are handled honestly at Medium by `geradePlacements`.)
 */
export function findGeradeNoRoom(P, st) {
  if (!P.hasGeradeweg) return [];
  const { ed, geradeweg } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < geradeweg.length; k++) {
    const g = geradeweg[k];
    const c4 = g.cell * 4;
    let canStraightV = false, canStraightH = false;
    if (g.n >= 2) {
      for (let pi = 0; pi < g.placements.length; pi++) {
        const pl = g.placements[pi];
        if (pl.kind === 'V' && !canStraightV && placementFeasible(st, pl)) canStraightV = true;
        else if (pl.kind === 'H' && !canStraightH && placementFeasible(st, pl)) canStraightH = true;
        if (canStraightV && canStraightH) break;
      }
    }
    const sets = [];
    const blockedDirs = [];
    const reasons = [];
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      const canStraight = (d & 1) === 0 ? canStraightV : canStraightH;
      if (canStraight) continue;
      const fail = legFailureReason(P, st, g, d, g.n);
      if (fail) {
        sets.push(['e', x, E_OFF]);
        blockedDirs.push(d);
        reasons.push({ dir: d, ...fail });
      }
    }
    if (sets.length) {
      out.push({ sets, info: { gwIdx: k, cell: g.cell, n: g.n, blockedDirs, reasons } });
    }
  }
  return out;
}

/** Medium: all remaining valid layouts (straight & corner) of clue `g` agree on a forced segment or X. */
export function findGeradePlacements(P, st) {
  if (!P.hasGeradeweg) return [];
  const e = st.e;
  const out = [];
  for (let k = 0; k < P.geradeweg.length; k++) {
    const g = P.geradeweg[k];
    const count = tallyGeradePlacements(P, st, g);
    if (count === 0) continue;
    const curSeq = gwStampSeq;
    const sets = [];
    const we = g.watchEdges;
    for (let i = 0; i < we.length; i++) {
      const x = we[i];
      if (e[x] !== E_UNKNOWN || gwStamp[x] !== curSeq) continue;
      if (gwOnCnt[x] === count) sets.push(['e', x, E_ON]);
      else if (gwOffCnt[x] === count) sets.push(['e', x, E_OFF]);
    }
    if (sets.length > 0) {
      out.push({ sets, info: { gwIdx: k, cell: g.cell, n: g.n, count } });
    }
  }
  return out;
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
  for (const h of findGeradeNoRoom(P, st)) {
    const step = tryEmit('geradeNoRoom', h.sets, h.info);
    if (step) return step;
  }
  return null;
}

/** Medium Geradeweg step helper for `js/imagine.js` lookahead chains. */
export function findMediumGeradeStep(P, st, tryEmit) {
  for (const h of findGeradePlacements(P, st)) {
    const step = tryEmit('geradePlacements', h.sets, h.info);
    if (step) return step;
  }
  return null;
}

export const GERADEWEG_RULES = [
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
    id: 'geradePlacements',
    tier: 'Medium',
    weight: 14,
    find: findGeradePlacements,
    label: 'every remaining valid straight or corner length-n layout for a Geradeweg clue agrees on a forced edge',
  },
];

// ------------------------------------------------------------ Explanations & chain prose

function formatChainSets(P, sets, edgeName, joinList) {
  const on = [], off = [];
  for (let i = 0; i < sets.length; i++) {
    const [k, idx, val] = sets[i];
    if (k !== 'e') continue;
    if (val === E_ON) on.push(edgeName(P, idx));
    else if (val === E_OFF) off.push(edgeName(P, idx));
  }
  const parts = [];
  if (on.length) parts.push(`draws ${joinList(on)}`);
  if (off.length) parts.push(`blocks ${joinList(off)}`);
  return parts.join(' and ');
}

export function describeGeradeChainStep(P, s, { cellName, edgeName, joinList }) {
  const { rule, info, sets } = s;
  if (!rule.startsWith('gerade')) return null;
  const loc = cellName(P, info.cell);
  const act = formatChainSets(P, sets, edgeName, joinList);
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
    case 'geradePlacements':
      return `every remaining length-${info.n} layout for Geradeweg ${info.n} at ${loc} ${act}`;
    default:
      return null;
  }
}

export function explainGeradeStep(P, { rule, info, targets }, { cellName, describeMarks }) {
  if (!rule.startsWith('gerade')) return null;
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
        nudge: `Look at the neighboring Geradeweg circles at ${loc} and ${other}.`,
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
    case 'geradePlacements':
      return {
        nudge: `Look at the Geradeweg ${info.n} at ${loc} — compare all remaining ways to place its length-${info.n} segment(s).`,
        text: `All ${info.count} remaining valid length-${info.n} layouts for the Geradeweg ${info.n} at ${loc} agree on this move: ${describeMarks(P, targets)}.`,
      };
    default:
      return null;
  }
}

export const geradewegVariant = {
  id: 'geradeweg',
  name: 'Geradeweg',
  field: 'geradeweg',
  ruleFlag: 'geradeOnly',
  closeInfoKey: 'gwIdx',
  active: (P) => Boolean(P && P.hasGeradeweg),
  stateKey: 'geradeState',
  helpCardId: 'help-card-geradeweg',
  helpClause: 'matching the straight segment length of every numbered Geradeweg circle (both arms if turning)',
  guideAnchor: '#variant-geradeweg',
  hintClueLabel: 'the Geradeweg circle',
  hasVertexClueAt: (P, i) => Boolean(P.hasGeradeweg && P.geradeAtCell[i] >= 0),
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasGeradeweg
    && (rule.startsWith('gerade') || (roles && roles.clue && roles.clue.some((i) => P.geradeAtCell[i] >= 0))),
  ),
  docSection: {
    id: 'variant-geradeweg',
    title: 'Geradeweg',
    icon: '📏',
    summaryMd: 'Every circled number sits on an intersection that the single closed loop must visit. If the loop goes **straight through** a circled `n`, that straight segment must have total length `n`. If the loop **turns 90°** at a circled `n`, **both** orthogonal arms meeting at that corner must each have length `n` (so a `1` must always turn with two length-1 arms, giving it the same 3-to-1 Inside/Outside corner shading rule as a black circle).',
    summaryHtml: 'Every circled number sits on an intersection that the single closed loop must visit. If the loop goes <b>straight through</b> a circled <code>n</code>, that straight segment must have total length <code>n</code>. If the loop <b>turns 90°</b> at a circled <code>n</code>, <b>both</b> orthogonal arms meeting at that corner must each have length <code>n</code> (so a <code>1</code> must always turn with two length-1 arms, giving it the same 3-to-1 Inside/Outside corner shading rule as a black circle).',
  },
  compile: compileGeradeweg,
  serialize: serializeGeradeweg,
  parseToken: parseGeradewegToken,
  symmetry: symmetryGeradeweg,
  rotateCW: rotateGeradewegCW,
  isSatisfied: isGeradeSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedGeradeOnClose,
  propagateClue: propagateGeradeClue,
  clueStates: geradeStates,
  autoX: autoXGerade,
  autoXIterative: false,
  requiredCells: (P) => P.geradeweg.map((g) => g.cell),
  rules: GERADEWEG_RULES,
  explain: explainGeradeStep,
  describeChainStep: describeGeradeChainStep,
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
  preservesSymmetry(P, def, cellMap) {
    for (let i = 0; i < P.N; i++) {
      const k1 = P.geradeAtCell[i];
      const k2 = P.geradeAtCell[cellMap[i]];
      if ((k1 >= 0) !== (k2 >= 0)) return false;
      if (k1 >= 0 && P.geradeweg[k1].n !== P.geradeweg[k2].n) return false;
    }
    return true;
  },
  auditLabel: 'Geradeweg circles',
  auditSeed: 67891,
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
  badKeyPrefix: 'gw',
  renderLayer: 'overlay',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const r = S * 0.285;
    for (let k = 0; k < P.geradeweg.length; k++) {
      const cl = P.geradeweg[k];
      const cx = vx(cl.c), cy = vy(cl.r);
      const fs = (S * (cl.n >= 10 ? 0.30 : 0.36)).toFixed(1);
      const st = states[k] === 'bad' && show.has(`gw${k}`) ? ' bad' : (states[k] === 'done' ? ' done' : '');
      g += `<circle class="gerade-circle${st}" cx="${cx}" cy="${cy}" r="${r}"/>`;
      g += `<text class="gerade-text${st}" x="${cx}" y="${cy}" font-size="${fs}">${cl.n}</text>`;
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    for (const cl of P.geradeweg) {
      const fs = cl.n >= 10 ? 0.34 : 0.40;
      g += `<circle class="gerade-circle" cx="${cl.c}" cy="${cl.r}" r="0.295" fill="#fff" stroke="${INK}" stroke-width="0.065"/>`;
      g += `<text class="gerade-text" x="${cl.c}" y="${cl.r}" font-size="${fs}" font-weight="700" fill="${INK}" text-anchor="middle" dominant-baseline="central">${cl.n}</text>`;
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const r = S * 0.285;
    for (const cl of P.geradeweg) {
      const cx = vx(cl.c), cy = vy(cl.r);
      const fs = (S * (cl.n >= 10 ? 0.30 : 0.36)).toFixed(1);
      g += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#ffffff" stroke="#1e293b" stroke-width="2"/>`;
      g += `<text x="${cx}" y="${cy}" font-size="${fs}" font-weight="700" fill="#0f172a" text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif">${cl.n}</text>`;
    }
    return g;
  },
};
