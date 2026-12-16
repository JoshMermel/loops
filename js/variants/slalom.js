// Slalom (Suraromu) constraint module (pure logic, no DOM).
//
// Rules (Nikoli Slalom / Suraromu):
//   - Draw one single closed loop along the orthogonal grid lines starting and ending at the
//     numbered origin circle ('O'), with no crossings or branches.
//   - Black wall blocks ('B') are impassable void cells.
//   - Dashed gates ('H' horizontal or 'V' vertical, spanning 1+ contiguous open cells bounded by
//     black blocks or board edges) must each be crossed EXACTLY ONCE, going STRAIGHT at a right
//     angle (the loop may never turn inside a gate cell or run lengthwise along a gate).
//   - The number in the origin circle equals the total number of gates G on the board.
//   - Optional numbers 1..G inside black blocks (with an arrow pointing along the adjacent gate)
//     fix the exact visitation order of those gates along the loop starting from the origin
//     (either clockwise or counterclockwise: 1 -> 2 -> ... -> G, or G -> ... -> 2 -> 1).
//
// CSV tokens:
//   - Origin circle:     `r:c:SLO`
//   - Black block:       `r:c:SLB` (unnumbered) or `r:c:SLB<U|R|D|L><n>` (numbered gate label)
//   - Dashed gate:       `r:c:SLH<len>` (horizontal) or `r:c:SLV<len>` (vertical)

import { OFF, LOOP, E_UNKNOWN, E_ON, E_OFF, DR, DC, DIR_STR, DIR_WORD } from '../constants.js';

const DIR_IDX = { U: 0, R: 1, D: 2, L: 3 };
const DIR_ARROW = { U: '↑', R: '→', D: '↓', L: '←', '': '' };

/**
 * Compile Slalom clues onto puzzle `P`.
 * Expects `P.isVoid`, `P.nb`, `P.ed`, `P.edgeA`, `P.edgeB` to already be computed
 * (with Slalom `'B'` black blocks already marked in `P.isVoid`).
 */
export function compileSlalom(P, raw) {
  const { rows, cols, N, numEdges, ed, edgeA, edgeB, isVoid } = P;
  const rawList = Array.isArray(raw.slalom) ? raw.slalom : [];

  const slalom = [];
  const blocks = [];
  const gates = [];
  let origin = null;

  const slalomBlockAt = new Int16Array(N).fill(-1); // cell -> index in `blocks`
  const slalomGateAt = new Int16Array(N).fill(-1);  // cell -> index in `gates`
  const slalomOriginCell = { val: -1 };
  let slalomImpossible = false;

  for (const item of rawList) {
    const { r, c, t } = item;
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= rows || c < 0 || c >= cols) {
      throw new Error(`Slalom clue out of bounds at ${r},${c}`);
    }
    const cell = r * cols + c;
    if (t === 'O') {
      if (origin) throw new Error(`duplicate Slalom origin at ${r},${c}`);
      if (isVoid[cell]) throw new Error(`Slalom origin on void cell at ${r},${c}`);
      origin = { r, c, cell, t: 'O' };
      slalomOriginCell.val = cell;
      slalom.push(origin);
    } else if (t === 'B') {
      const dir = item.dir || '';
      const n = dir ? item.n : 0;
      if (dir !== '' && !(dir in DIR_IDX)) throw new Error(`invalid Slalom block dir "${dir}" at ${r},${c}`);
      if (dir !== '' && (!Number.isInteger(n) || n < 1)) throw new Error(`invalid Slalom gate order "${n}" at ${r},${c}`);
      if (slalomBlockAt[cell] >= 0) throw new Error(`duplicate Slalom block at ${r},${c}`);
      const blk = { r, c, cell, t: 'B', dir, d: dir ? DIR_IDX[dir] : -1, n, idx: blocks.length, gateIdx: -1 };
      slalomBlockAt[cell] = blk.idx;
      blocks.push(blk);
      slalom.push(blk);
    } else if (t === 'H' || t === 'V') {
      const len = item.len;
      if (!Number.isInteger(len) || len < 1) throw new Error(`invalid Slalom gate length "${len}" at ${r},${c}`);
      const dr = t === 'V' ? 1 : 0, dc = t === 'H' ? 1 : 0;
      const cells = [];
      for (let s = 0; s < len; s++) {
        const rr = r + s * dr, cc = c + s * dc;
        if (rr >= rows || cc >= cols) throw new Error(`Slalom gate extends off board at ${r},${c}`);
        const u = rr * cols + cc;
        if (isVoid[u]) throw new Error(`Slalom gate overlaps void cell at ${rr},${cc}`);
        if (slalomGateAt[u] >= 0) throw new Error(`overlapping Slalom gates at ${rr},${cc}`);
        cells.push(u);
      }
      const gIdx = gates.length;
      for (let s = 0; s < cells.length; s++) slalomGateAt[cells[s]] = gIdx;
      const crossD0 = t === 'H' ? 0 : 1;
      const crossD1 = crossD0 ^ 2;
      const parD0 = t === 'H' ? 1 : 0;
      const parD1 = parD0 ^ 2;
      const gate = {
        r, c, cell, t, len, idx: gIdx,
        cells: Int16Array.from(cells),
        crossD0, crossD1, parD0, parD1,
        order: 0,
        labelBlock: -1,
      };
      gates.push(gate);
      slalom.push(gate);
    } else {
      throw new Error(`invalid Slalom clue type "${t}" at ${r},${c}`);
    }
  }

  const hasSlalom = slalom.length > 0;
  const G = gates.length;
  const orderToGate = new Int16Array(G + 1).fill(-1);

  if (hasSlalom) {
    if (!origin || G === 0) slalomImpossible = true;
    if (origin && slalomGateAt[origin.cell] >= 0) {
      throw new Error(`Slalom origin overlaps gate at ${origin.r},${origin.c}`);
    }
    // Attach numbered black blocks to their adjacent gate
    for (let bi = 0; bi < blocks.length; bi++) {
      const blk = blocks[bi];
      if (!blk.dir) continue;
      const nr = blk.r + DR[blk.d], nc = blk.c + DC[blk.d];
      if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) { slalomImpossible = true; continue; }
      const gIdx = slalomGateAt[nr * cols + nc];
      if (gIdx < 0) { slalomImpossible = true; continue; }
      const g = gates[gIdx];
      // Arrow must point along the gate's axis
      const wantOrient = (blk.d === 1 || blk.d === 3) ? 'H' : 'V';
      if (g.t !== wantOrient) { slalomImpossible = true; continue; }
      if (blk.n < 1 || blk.n > G) { slalomImpossible = true; continue; }
      if (g.order > 0 && g.order !== blk.n) { slalomImpossible = true; continue; }
      if (orderToGate[blk.n] >= 0 && orderToGate[blk.n] !== gIdx) { slalomImpossible = true; continue; }
      g.order = blk.n;
      g.labelBlock = bi;
      blk.gateIdx = gIdx;
      orderToGate[blk.n] = gIdx;
    }
    // Check that every gate has at least 1 cell with both crossing edges on-board
    for (let gi = 0; gi < G; gi++) {
      const g = gates[gi];
      let any = false;
      for (let i = 0; i < g.cells.length; i++) {
        const u4 = g.cells[i] * 4;
        if (ed[u4 + g.crossD0] >= 0 && ed[u4 + g.crossD1] >= 0) { any = true; break; }
      }
      if (!any) slalomImpossible = true;
    }
  }

  const slalomEdgeTouched = new Uint8Array(numEdges);
  if (hasSlalom) {
    for (let x = 0; x < numEdges; x++) {
      const a = edgeA[x];
      if (a < 0) continue;
      const b = edgeB[x];
      if (slalomGateAt[a] >= 0 || slalomGateAt[b] >= 0 || a === slalomOriginCell.val || b === slalomOriginCell.val) {
        slalomEdgeTouched[x] = 1;
      }
    }
  }

  // Assign each clue a stable flat index matching `slalomStates`
  for (let k = 0; k < slalom.length; k++) slalom[k].stateIdx = k;

  P.slalom = slalom;
  P.hasSlalom = hasSlalom;
  P.slalomOrigin = origin;
  P.slalomOriginCell = slalomOriginCell.val;
  P.slalomBlocks = blocks;
  P.slalomGates = gates;
  P.slalomBlockAt = slalomBlockAt;
  P.slalomGateAt = slalomGateAt;
  P.slalomOrderToGate = orderToGate;
  P.slalomEdgeTouched = slalomEdgeTouched;
  P.slalomImpossible = slalomImpossible;
}

// ------------------------------------------------------------ Serialization, symmetry, rotation

export function serializeSlalom(p, parts) {
  for (const s of p.slalom || []) {
    if (s.t === 'O') parts.push(`${s.r}:${s.c}:SLO`);
    else if (s.t === 'B') parts.push(s.dir ? `${s.r}:${s.c}:SLB${s.dir}${s.n}` : `${s.r}:${s.c}:SLB`);
    else if (s.t === 'H' || s.t === 'V') parts.push(`${s.r}:${s.c}:SL${s.t}${s.len}`);
  }
}

export function parseSlalomToken(r, c, tag, acc) {
  if (tag === 'SLO') {
    acc.slalom.push({ r, c, t: 'O' });
    return true;
  }
  if (tag === 'SLB') {
    acc.slalom.push({ r, c, t: 'B', dir: '', n: 0 });
    return true;
  }
  if (tag.length >= 5 && tag.startsWith('SLB') && tag[3] in DIR_IDX) {
    const n = Number(tag.slice(4));
    if (Number.isInteger(n) && n >= 1) {
      acc.slalom.push({ r, c, t: 'B', dir: tag[3], n });
      return true;
    }
  }
  if (tag.length >= 4 && (tag.startsWith('SLH') || tag.startsWith('SLV'))) {
    const len = Number(tag.slice(3));
    if (Number.isInteger(len) && len >= 1) {
      acc.slalom.push({ r, c, t: tag[2], len });
      return true;
    }
  }
  return false;
}

export function symmetrySlalom(p, swap, flipR, flipC) {
  if (!p.slalom || !p.slalom.length) return '';
  const { rows, cols } = p;
  const R = swap ? cols : rows, C = swap ? rows : cols;
  const xform = (r, c) => {
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    return [r, c];
  };
  return '|SL:' + p.slalom.map((s) => {
    if (s.t === 'O') {
      const [r0, c0] = xform(s.r, s.c);
      return [r0 * C + c0, `${r0}:${c0}:O`];
    }
    if (s.t === 'B') {
      const [r0, c0] = xform(s.r, s.c);
      if (!s.dir) return [r0 * C + c0, `${r0}:${c0}:B`];
      const d = DIR_IDX[s.dir];
      const [r1, c1] = xform(s.r + DR[d], s.c + DC[d]);
      const dr = r1 - r0, dc = c1 - c0;
      const nd = dr === -1 ? 0 : dc === 1 ? 1 : dr === 1 ? 2 : 3;
      return [r0 * C + c0, `${r0}:${c0}:B${DIR_STR[nd]}${s.n}`];
    }
    const er = s.t === 'V' ? s.r + s.len - 1 : s.r;
    const ec = s.t === 'H' ? s.c + s.len - 1 : s.c;
    const [r1, c1] = xform(s.r, s.c);
    const [r2, c2] = xform(er, ec);
    const nr = Math.min(r1, r2), nc = Math.min(c1, c2);
    const nt = r1 === r2 ? 'H' : 'V';
    return [nr * C + nc, `${nr}:${nc}:${nt}${s.len}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

export function rotateSlalomCW(p) {
  if (!p.slalom || !p.slalom.length) return [];
  const { rows } = p;
  return p.slalom.map((s) => {
    if (s.t === 'O') return { r: s.c, c: rows - 1 - s.r, t: 'O' };
    if (s.t === 'B') {
      return {
        r: s.c,
        c: rows - 1 - s.r,
        t: 'B',
        dir: s.dir ? DIR_STR[(DIR_IDX[s.dir] + 1) & 3] : '',
        n: s.n || 0,
      };
    }
    if (s.t === 'H') {
      return { r: s.c, c: rows - 1 - s.r, t: 'V', len: s.len };
    }
    return { r: s.c, c: rows - 1 - (s.r + s.len - 1), t: 'H', len: s.len };
  });
}

// ------------------------------------------------------------ Gate-order math (shared by solver, rules, highlights)

/**
 * Given a landmark sequence `seq` along a single connected `E_ON` path (no unknown gaps between landmarks),
 * where each element is `-1` for Origin `O` or `gIdx >= 0` for a gate:
 * Returns true iff there exists at least one valid global cycle order `1..G` consistent with `seq`
 * and `P.slalomOrderToGate`.
 * If `isClosedCycle === true`, requires `seq` to contain `O` AND all `G` distinct gates in valid order.
 */
export function isLandmarkSeqValid(P, seq, isClosedCycle = false) {
  const gates = P.slalomGates;
  const G = gates.length;
  const orderToGate = P.slalomOrderToGate;
  if (isClosedCycle) {
    if (seq.length !== G + 1) return false;
    const oIdx = seq.indexOf(-1);
    if (oIdx < 0) return false;
    // Check all G distinct gates present
    const seen = new Uint8Array(G);
    for (let i = 0; i < seq.length; i++) {
      if (i === oIdx) continue;
      const g = seq[i];
      if (g < 0 || g >= G || seen[g]) return false;
      seen[g] = 1;
    }
    // Check forward (pos 1..G) or reverse (pos G..1) starting after oIdx
    let fwdOk = true, revOk = true;
    for (let step = 1; step <= G; step++) {
      const g = seq[(oIdx + step) % (G + 1)];
      const ord = gates[g].order;
      if (ord > 0) {
        if (ord !== step) fwdOk = false;
        if (ord !== G + 1 - step) revOk = false;
      }
    }
    return fwdOk || revOk;
  }

  // Open strand: must not repeat any landmark
  const L = seq.length;
  if (L <= 1) return true;
  if (L > G + 1) return false;
  let oIdx = -1;
  const seen = new Uint8Array(G);
  for (let i = 0; i < L; i++) {
    const lm = seq[i];
    if (lm === -1) {
      if (oIdx >= 0) return false;
      oIdx = i;
    } else {
      if (seen[lm]) return false;
      seen[lm] = 1;
    }
  }

  const checkAssign = (posFn) => {
    for (let i = 0; i < L; i++) {
      if (i === oIdx) continue;
      const g = seq[i];
      const pos = posFn(i);
      if (pos < 1 || pos > G) return false;
      const ord = gates[g].order;
      if (ord > 0 && ord !== pos) return false;
      const owner = orderToGate[pos];
      if (owner >= 0 && owner !== g) return false;
    }
    return true;
  };

  if (oIdx >= 0) {
    // Two orientations around O:
    //   fwd: oIdx+k -> pos k, oIdx-k -> pos G+1-k
    //   rev: oIdx+k -> pos G+1-k, oIdx-k -> pos k
    if (checkAssign((i) => (i > oIdx ? i - oIdx : G + 1 - (oIdx - i)))) return true;
    if (checkAssign((i) => (i > oIdx ? G + 1 - (i - oIdx) : oIdx - i))) return true;
    return false;
  }

  // No O on this open strand: landmarks occupy contiguous positions `p0 + dir * i` in `[1..G]`
  for (const dir of [1, -1]) {
    const minP0 = dir === 1 ? 1 : L;
    const maxP0 = dir === 1 ? G - L + 1 : G;
    for (let p0 = minP0; p0 <= maxP0; p0++) {
      if (checkAssign((i) => p0 + dir * i)) return true;
    }
  }
  return false;
}

/**
 * Given an open strand landmark sequence `seq` (where `seq[seq.length - 1]` is the landmark nearest the tip),
 * compute the set of landmarks `{ -1 (O), or gIdx }` that can legally appear IMMEDIATELY AFTER `seq`!
 * Returns null if all landmarks are allowed (e.g., `seq.length === 0`), or an array/Uint8Array mask `{ allowO, allowGate }`.
 */
function allowedNextLandmarks(P, seq) {
  const G = P.slalomGates.length;
  if (!seq.length) return null;
  let allowO = false;
  const allowGate = new Uint8Array(G);
  const inSeq = new Uint8Array(G);
  let hasO = false;
  for (let i = 0; i < seq.length; i++) {
    if (seq[i] === -1) hasO = true;
    else inSeq[seq[i]] = 1;
  }
  // Test appending O
  if (!hasO) {
    seq.push(-1);
    if (isLandmarkSeqValid(P, seq, false)) allowO = true;
    seq.pop();
  }
  // Test appending each gate g not already on seq
  for (let g = 0; g < G; g++) {
    if (inSeq[g]) continue;
    seq.push(g);
    if (isLandmarkSeqValid(P, seq, false)) allowGate[g] = 1;
    seq.pop();
  }
  // Also: if seq already contains O AND all G gates (length G+1), the only valid next landmark is closing back to seq[0]
  if (seq.length === G + 1 && isLandmarkSeqValid(P, seq, true)) {
    if (seq[0] === -1) allowO = true;
    else allowGate[seq[0]] = 1;
  }
  return { allowO, allowGate };
}

/**
 * Trace all currently drawn `E_ON` components (open strands and closed cycles) and extract
 * their ordered landmark sequences.
 * Returns `{ strands, cycles, tipInfo }` where `tipInfo.get(u)` gives `{ strandId, seqTowardTip, otherTip }`.
 */
function traceSlalomStrands(P, e) {
  const { N, ed, nb, isVoid, slalomOriginCell, slalomGateAt } = P;
  const vis = new Uint8Array(N);
  const deg = new Uint8Array(N);
  for (let u = 0; u < N; u++) {
    if (isVoid[u]) continue;
    const u4 = u * 4;
    let dCnt = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_ON) dCnt++;
    }
    deg[u] = dCnt;
  }

  const landmarkOf = (u) => (u === slalomOriginCell ? -1 : slalomGateAt[u] >= 0 ? slalomGateAt[u] : -2);
  const strands = [];
  const cycles = [];
  const tipInfo = new Map();

  // 1. Open strands starting from deg === 1 tips
  for (let start = 0; start < N; start++) {
    if (deg[start] !== 1 || vis[start]) continue;
    const verts = [start];
    vis[start] = 1;
    let prev = -1, cur = start;
    for (;;) {
      const c4 = cur * 4;
      let nxt = -1;
      for (let d = 0; d < 4; d++) {
        const x = ed[c4 + d];
        if (x >= 0 && e[x] === E_ON && nb[c4 + d] !== prev) { nxt = nb[c4 + d]; break; }
      }
      if (nxt < 0) break;
      if (vis[nxt]) break;
      vis[nxt] = 1;
      verts.push(nxt);
      prev = cur;
      cur = nxt;
      if (deg[cur] !== 2) break;
    }
    const seq = [];
    for (let i = 0; i < verts.length; i++) {
      const lm = landmarkOf(verts[i]);
      if (lm !== -2) seq.push(lm);
    }
    const sid = strands.length;
    const end = verts[verts.length - 1];
    strands.push({ id: sid, start, end, verts, seq });
    // seqTowardTip ends at the landmark closest to that tip
    tipInfo.set(end, { strandId: sid, seqTowardTip: seq.slice(), otherTip: start });
    tipInfo.set(start, { strandId: sid, seqTowardTip: seq.slice().reverse(), otherTip: end });
  }

  // 2. Closed cycles (remaining deg === 2 vertices)
  for (let start = 0; start < N; start++) {
    if (deg[start] !== 2 || vis[start]) continue;
    const verts = [start];
    vis[start] = 1;
    let prev = -1, cur = start, closed = false;
    for (;;) {
      const c4 = cur * 4;
      let nxt = -1;
      for (let d = 0; d < 4; d++) {
        const x = ed[c4 + d];
        if (x >= 0 && e[x] === E_ON && nb[c4 + d] !== prev) { nxt = nb[c4 + d]; break; }
      }
      if (nxt < 0) break;
      if (nxt === start) { closed = true; break; }
      if (vis[nxt]) break;
      vis[nxt] = 1;
      verts.push(nxt);
      prev = cur;
      cur = nxt;
    }
    if (closed) {
      const seq = [];
      for (let i = 0; i < verts.length; i++) {
        const lm = landmarkOf(verts[i]);
        if (lm !== -2) seq.push(lm);
      }
      cycles.push({ verts, seq });
    }
  }

  // 3. Isolated landmark vertices (deg === 0): e.g., Origin O with 0 drawn edges yet
  if (slalomOriginCell >= 0 && deg[slalomOriginCell] === 0) {
    tipInfo.set(slalomOriginCell, { strandId: -1, seqTowardTip: [-1], otherTip: slalomOriginCell });
  }

  return { strands, cycles, tipInfo, deg };
}

/**
 * Exact solver propagator for Slalom. Returns false on contradiction.
 */
export function propagateSlalom(P, st, setEdgeOk, setCellOk) {
  if (!P.hasSlalom) return true;
  if (P.slalomImpossible) return false;
  const { ed, nb, edgeA, edgeB, slalomGates, slalomGateAt, slalomOriginCell } = P;
  const e = st.e, cell = st.cell;

  // 1. Per-gate geometry: forbid parallel edges, enforce straight crossing, enforce exactly 1 crossing per gate
  for (let gi = 0; gi < slalomGates.length; gi++) {
    const g = slalomGates[gi];
    const cells = g.cells;
    const { crossD0, crossD1, parD0, parD1 } = g;
    let activeCell = -1;
    let openCount = 0, lastOpen = -1;

    for (let i = 0; i < cells.length; i++) {
      const u = cells[i], u4 = u * 4;
      // Parallel edges on gate cells are always forbidden
      const xp0 = ed[u4 + parD0], xp1 = ed[u4 + parD1];
      if (xp0 >= 0 && e[xp0] !== E_OFF && !setEdgeOk(xp0, E_OFF)) return false;
      if (xp1 >= 0 && e[xp1] !== E_OFF && !setEdgeOk(xp1, E_OFF)) return false;

      const xc0 = ed[u4 + crossD0], xc1 = ed[u4 + crossD1];
      const on0 = xc0 >= 0 && e[xc0] === E_ON;
      const on1 = xc1 >= 0 && e[xc1] === E_ON;
      const off0 = xc0 < 0 || e[xc0] === E_OFF;
      const off1 = xc1 < 0 || e[xc1] === E_OFF;

      if (on0 || on1 || cell[u] === LOOP) {
        if (off0 || off1 || cell[u] === OFF) return false;
        if (activeCell >= 0 && activeCell !== u) return false;
        activeCell = u;
        if (!on0 && !setEdgeOk(xc0, E_ON)) return false;
        if (!on1 && !setEdgeOk(xc1, E_ON)) return false;
        openCount++;
        lastOpen = u;
      } else if (off0 || off1 || cell[u] === OFF) {
        if (xc0 >= 0 && e[xc0] !== E_OFF && !setEdgeOk(xc0, E_OFF)) return false;
        if (xc1 >= 0 && e[xc1] !== E_OFF && !setEdgeOk(xc1, E_OFF)) return false;
        if (cell[u] !== OFF && !setCellOk(u, OFF)) return false;
      } else {
        openCount++;
        lastOpen = u;
      }
    }

    if (openCount === 0) return false;
    if (activeCell >= 0) {
      // Gate already crossed at activeCell: every other cell on this gate must be OFF
      for (let i = 0; i < cells.length; i++) {
        const u = cells[i];
        if (u === activeCell) continue;
        const u4 = u * 4;
        const xc0 = ed[u4 + crossD0], xc1 = ed[u4 + crossD1];
        if (xc0 >= 0 && e[xc0] !== E_OFF && !setEdgeOk(xc0, E_OFF)) return false;
        if (xc1 >= 0 && e[xc1] !== E_OFF && !setEdgeOk(xc1, E_OFF)) return false;
        if (cell[u] !== OFF && !setCellOk(u, OFF)) return false;
      }
    } else if (openCount === 1) {
      // Only 1 candidate cell left on this gate -> must cross straight through it!
      const u = lastOpen, u4 = u * 4;
      if (!setEdgeOk(ed[u4 + crossD0], E_ON)) return false;
      if (!setEdgeOk(ed[u4 + crossD1], E_ON)) return false;
    }
  }

  // 2. Gate-order check on drawn strands & closed cycles + forbidding illegal direct strand joins
  const { strands, cycles, tipInfo, deg } = traceSlalomStrands(P, e);
  for (let i = 0; i < cycles.length; i++) {
    if (!isLandmarkSeqValid(P, cycles[i].seq, true)) return false;
  }
  for (let i = 0; i < strands.length; i++) {
    if (!isLandmarkSeqValid(P, strands[i].seq, false)) return false;
  }

  // Check every unknown edge joining two tips (or a tip and an isolated landmark / gate cell)
  for (let x = 0; x < P.numEdges; x++) {
    if (edgeA[x] < 0 || e[x] !== E_UNKNOWN) continue;
    const a = edgeA[x], b = edgeB[x];
    const ta = tipInfo.get(a);
    const tb = tipInfo.get(b);
    if (ta && tb) {
      if (ta.strandId >= 0 && ta.strandId === tb.strandId) {
        // Closing this strand into a cycle
        if (!isLandmarkSeqValid(P, strands[ta.strandId].seq, true)) {
          if (!setEdgeOk(x, E_OFF)) return false;
        }
      } else {
        const combined = ta.seqTowardTip.concat(tb.seqTowardTip.slice().reverse());
        if (!isLandmarkSeqValid(P, combined, false)) {
          if (!setEdgeOk(x, E_OFF)) return false;
        }
      }
    } else if (ta && ta.seqTowardTip.length > 0 && deg[b] === 0 && (b === slalomOriginCell || slalomGateAt[b] >= 0)) {
      const lm = b === slalomOriginCell ? -1 : slalomGateAt[b];
      const combined = ta.seqTowardTip.concat([lm]);
      if (!isLandmarkSeqValid(P, combined, false)) {
        if (!setEdgeOk(x, E_OFF)) return false;
      }
    } else if (tb && tb.seqTowardTip.length > 0 && deg[a] === 0 && (a === slalomOriginCell || slalomGateAt[a] >= 0)) {
      const lm = a === slalomOriginCell ? -1 : slalomGateAt[a];
      const combined = tb.seqTowardTip.concat([lm]);
      if (!isLandmarkSeqValid(P, combined, false)) {
        if (!setEdgeOk(x, E_OFF)) return false;
      }
    }
  }

  return true;
}

/**
 * Exact satisfaction check on a single closed cycle `e` (called by `isSolved` / `solve`).
 */
export function isSlalomSatisfied(P, e) {
  if (!P.hasSlalom) return true;
  if (P.slalomImpossible) return false;
  const { ed, slalomGates, slalomOriginCell } = P;
  // 1. Origin must be visited (deg === 2)
  const o4 = slalomOriginCell * 4;
  let oDeg = 0;
  for (let d = 0; d < 4; d++) if (ed[o4 + d] >= 0 && e[ed[o4 + d]] === E_ON) oDeg++;
  if (oDeg !== 2) return false;

  // 2. Every gate must be crossed straight perpendicularly at exactly 1 cell, with 0 parallel/turn edges
  for (let gi = 0; gi < slalomGates.length; gi++) {
    const g = slalomGates[gi];
    let crossings = 0;
    for (let i = 0; i < g.cells.length; i++) {
      const u4 = g.cells[i] * 4;
      const xp0 = ed[u4 + g.parD0], xp1 = ed[u4 + g.parD1];
      if ((xp0 >= 0 && e[xp0] === E_ON) || (xp1 >= 0 && e[xp1] === E_ON)) return false;
      const xc0 = ed[u4 + g.crossD0], xc1 = ed[u4 + g.crossD1];
      const on0 = xc0 >= 0 && e[xc0] === E_ON;
      const on1 = xc1 >= 0 && e[xc1] === E_ON;
      if (on0 !== on1) return false;
      if (on0) crossings++;
    }
    if (crossings !== 1) return false;
  }

  // 3. Single closed cycle visits origin and all G gates in valid order 1..G (forward or reverse)
  const { cycles } = traceSlalomStrands(P, e);
  return cycles.length === 1 && isLandmarkSeqValid(P, cycles[0].seq, true);
}

/** Return gate index (or -1 if satisfied; -2 if origin/order violated) on closed loop `e`. */
export function firstUnsatisfiedSlalom(P, e) {
  if (!P.hasSlalom) return -1;
  if (isSlalomSatisfied(P, e)) return -1;
  const { ed, slalomGates } = P;
  for (let gi = 0; gi < slalomGates.length; gi++) {
    const g = slalomGates[gi];
    let crossings = 0;
    for (let i = 0; i < g.cells.length; i++) {
      const u4 = g.cells[i] * 4;
      const xp0 = ed[u4 + g.parD0], xp1 = ed[u4 + g.parD1];
      if ((xp0 >= 0 && e[xp0] === E_ON) || (xp1 >= 0 && e[xp1] === E_ON)) return gi;
      const xc0 = ed[u4 + g.crossD0], xc1 = ed[u4 + g.crossD1];
      const on0 = xc0 >= 0 && e[xc0] === E_ON;
      const on1 = xc1 >= 0 && e[xc1] === E_ON;
      if (on0 !== on1) return gi;
      if (on0) crossings++;
    }
    if (crossings !== 1) return gi;
  }
  return 0;
}

/**
 * Check if closing open path across `closingEdge` would miss a gate or violate gate order.
 * Returns gate index >= 0 if invalid, or -1 if valid.
 */
export function firstUnsatisfiedSlalomOnClose(P, st, closingEdge) {
  if (!P.hasSlalom) return -1;
  const a = P.edgeA[closingEdge], b = P.edgeB[closingEdge];
  if (a < 0) return -1;
  const { ed, nb, N, slalomOriginCell, slalomGateAt, slalomGates } = P;
  const e = st.e;
  const vis = new Uint8Array(N);
  const verts = [a];
  vis[a] = 1;
  let prev = -1, cur = a;
  for (;;) {
    const c4 = cur * 4;
    let nxt = -1;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON && nb[c4 + d] !== prev) { nxt = nb[c4 + d]; break; }
    }
    if (nxt < 0) break;
    if (vis[nxt]) return -1;
    vis[nxt] = 1;
    verts.push(nxt);
    prev = cur;
    cur = nxt;
  }
  if (cur !== b || verts.length < 4) return -1;
  const seq = [];
  const seenGate = new Uint8Array(slalomGates.length);
  for (let i = 0; i < verts.length; i++) {
    const u = verts[i];
    if (u === slalomOriginCell) seq.push(-1);
    else if (slalomGateAt[u] >= 0) {
      const gi = slalomGateAt[u];
      seenGate[gi] = 1;
      seq.push(gi);
    }
  }
  for (let gi = 0; gi < slalomGates.length; gi++) {
    if (!seenGate[gi]) return gi;
  }
  if (!isLandmarkSeqValid(P, seq, true)) return 0;
  return -1;
}

export function isSlalomEdge(P, x) {
  return Boolean(P.hasSlalom && P.slalomEdgeTouched[x]);
}

// ------------------------------------------------------------ Contradiction check (for imagine.js)

export function slalomContradiction(P, st) {
  if (!P.hasSlalom) return null;
  if (P.slalomImpossible) return { kind: 'slalomBroken', gateIdx: 0, reason: 'impossible' };
  const { ed, slalomGates } = P;
  const e = st.e, cell = st.cell;
  for (let gi = 0; gi < slalomGates.length; gi++) {
    const g = slalomGates[gi];
    let crossings = 0, openCount = 0;
    for (let i = 0; i < g.cells.length; i++) {
      const u = g.cells[i], u4 = u * 4;
      const xp0 = ed[u4 + g.parD0], xp1 = ed[u4 + g.parD1];
      if ((xp0 >= 0 && e[xp0] === E_ON) || (xp1 >= 0 && e[xp1] === E_ON)) {
        return { kind: 'slalomBroken', gateIdx: gi, cell: u, reason: 'parallel' };
      }
      const xc0 = ed[u4 + g.crossD0], xc1 = ed[u4 + g.crossD1];
      const on0 = xc0 >= 0 && e[xc0] === E_ON;
      const on1 = xc1 >= 0 && e[xc1] === E_ON;
      const off0 = xc0 < 0 || e[xc0] === E_OFF;
      const off1 = xc1 < 0 || e[xc1] === E_OFF;
      if (on0 || on1 || cell[u] === LOOP) {
        if (off0 || off1 || cell[u] === OFF) {
          return { kind: 'slalomBroken', gateIdx: gi, cell: u, reason: 'turn' };
        }
        crossings++;
        openCount++;
      } else if (!off0 && !off1 && cell[u] !== OFF) {
        openCount++;
      }
    }
    if (crossings > 1) return { kind: 'slalomBroken', gateIdx: gi, cell: g.cells[0], reason: 'multiCross' };
    if (openCount === 0) return { kind: 'slalomBroken', gateIdx: gi, cell: g.cells[0], reason: 'blocked' };
  }

  const { strands, cycles } = traceSlalomStrands(P, e);
  for (let i = 0; i < cycles.length; i++) {
    if (!isLandmarkSeqValid(P, cycles[i].seq, true)) {
      return { kind: 'slalomBroken', gateIdx: 0, cell: P.slalomOriginCell, reason: 'order' };
    }
  }
  for (let i = 0; i < strands.length; i++) {
    if (!isLandmarkSeqValid(P, strands[i].seq, false)) {
      const s = strands[i];
      const gFirst = s.seq.find((lm) => lm >= 0);
      return { kind: 'slalomBroken', gateIdx: gFirst !== undefined ? gFirst : 0, cell: s.start, reason: 'order' };
    }
  }
  return null;
}

// ------------------------------------------------------------ Live error highlights & Auto-X

/**
 * Zero-false-positive live error highlights + `.done` dimming for Slalom clues.
 */
export function slalomStates(P, marks) {
  if (!P.hasSlalom) return [];
  const { ed, slalom, slalomGates, slalomBlocks, slalomOrigin, slalomOriginCell } = P;
  const w = marks.edges;
  const states = new Array(slalom.length).fill('');

  // 1. Origin circle 'O'
  if (slalomOrigin) {
    const o4 = slalomOriginCell * 4;
    let on = 0, open = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[o4 + d];
      if (x < 0) continue;
      if (w[x] === 1) on++;
      else if (w[x] === 0) open++;
    }
    if (on > 2 || on + open < 2) states[slalomOrigin.stateIdx] = 'bad';
    else if (on === 2) states[slalomOrigin.stateIdx] = 'done';
  }

  // 2. Per-gate local geometry (zero false positives)
  for (let gi = 0; gi < slalomGates.length; gi++) {
    const g = slalomGates[gi];
    let bad = false, fullCrossings = 0, touchedCells = 0, possibleCells = 0;
    for (let i = 0; i < g.cells.length; i++) {
      const u4 = g.cells[i] * 4;
      const xp0 = ed[u4 + g.parD0], xp1 = ed[u4 + g.parD1];
      if ((xp0 >= 0 && w[xp0] === 1) || (xp1 >= 0 && w[xp1] === 1)) bad = true;
      const xc0 = ed[u4 + g.crossD0], xc1 = ed[u4 + g.crossD1];
      const on0 = xc0 >= 0 && w[xc0] === 1;
      const on1 = xc1 >= 0 && w[xc1] === 1;
      const off0 = xc0 < 0 || w[xc0] === 2;
      const off1 = xc1 < 0 || w[xc1] === 2;
      if (on0 || on1) {
        touchedCells++;
        if (off0 || off1) bad = true;
        if (on0 && on1) fullCrossings++;
      }
      if (!off0 && !off1) possibleCells++;
    }
    if (touchedCells > 1 || possibleCells === 0) bad = true;
    const stStr = bad ? 'bad' : (fullCrossings === 1 ? 'done' : '');
    states[g.stateIdx] = stStr;
    if (g.labelBlock >= 0) states[slalomBlocks[g.labelBlock].stateIdx] = stStr;
  }

  // 3. Gate-order conflict along drawn E_ON strands/cycles (ignores X marks -> zero false positives!)
  const eOn = new Int8Array(P.numEdges);
  for (let x = 0; x < P.numEdges; x++) if (w[x] === 1) eOn[x] = E_ON;
  const { strands, cycles } = traceSlalomStrands(P, eOn);
  const flagSeqBad = (seq) => {
    for (let i = 0; i < seq.length; i++) {
      const lm = seq[i];
      if (lm === -1 && slalomOrigin) states[slalomOrigin.stateIdx] = 'bad';
      else if (lm >= 0) {
        const g = slalomGates[lm];
        states[g.stateIdx] = 'bad';
        if (g.labelBlock >= 0) states[slalomBlocks[g.labelBlock].stateIdx] = 'bad';
      }
    }
  };
  for (let i = 0; i < strands.length; i++) {
    if (!isLandmarkSeqValid(P, strands[i].seq, false)) flagSeqBad(strands[i].seq);
  }
  for (let i = 0; i < cycles.length; i++) {
    if (!isLandmarkSeqValid(P, cycles[i].seq, true)) flagSeqBad(cycles[i].seq);
  }

  return states;
}

/**
 * Auto-X for Slalom:
 *   - Cross out parallel edges on every gate cell (never legal to draw along a gate).
 *   - Once a gate has a drawn crossing segment at cell u, auto-X all other cells of that gate.
 */
export function autoXSlalom(P, w, add) {
  if (!P.hasSlalom) return;
  const { ed, slalomGates } = P;
  for (let gi = 0; gi < slalomGates.length; gi++) {
    const g = slalomGates[gi];
    let crossedCell = -1;
    for (let i = 0; i < g.cells.length; i++) {
      const u = g.cells[i], u4 = u * 4;
      const xp0 = ed[u4 + g.parD0], xp1 = ed[u4 + g.parD1];
      if (xp0 >= 0 && w[xp0] !== 1) add(xp0);
      if (xp1 >= 0 && w[xp1] !== 1) add(xp1);
      const xc0 = ed[u4 + g.crossD0], xc1 = ed[u4 + g.crossD1];
      if ((xc0 >= 0 && w[xc0] === 1) || (xc1 >= 0 && w[xc1] === 1)) crossedCell = u;
    }
    if (crossedCell >= 0) {
      for (let i = 0; i < g.cells.length; i++) {
        const u = g.cells[i];
        if (u === crossedCell) continue;
        const u4 = u * 4;
        const xc0 = ed[u4 + g.crossD0], xc1 = ed[u4 + g.crossD1];
        if (xc0 >= 0 && w[xc0] !== 1) add(xc0);
        if (xc1 >= 0 && w[xc1] !== 1) add(xc1);
      }
    }
  }
}

// ------------------------------------------------------------ Human-style Slalom rules

function gateHighlightCells(P, gi) {
  const g = P.slalomGates[gi];
  const out = [];
  if (g.labelBlock >= 0) out.push(P.slalomBlocks[g.labelBlock].cell);
  return out;
}

/**
 * Beginner (weight 2): Gate already crossed at one cell -> complete the straight crossing
 * and cross out all other cells on the same gate.
 */
export function findSlalomGateCrossed(P, st) {
  if (!P.hasSlalom) return [];
  const { ed, slalomGates } = P;
  const e = st.e, cell = st.cell;
  const hits = [];
  for (let gi = 0; gi < slalomGates.length; gi++) {
    const g = slalomGates[gi];
    let activeCell = -1;
    for (let i = 0; i < g.cells.length; i++) {
      const u = g.cells[i], u4 = u * 4;
      const xc0 = ed[u4 + g.crossD0], xc1 = ed[u4 + g.crossD1];
      if (cell[u] === LOOP || (xc0 >= 0 && e[xc0] === E_ON) || (xc1 >= 0 && e[xc1] === E_ON)) {
        activeCell = u;
        break;
      }
    }
    if (activeCell < 0) continue;
    const sets = [];
    for (let i = 0; i < g.cells.length; i++) {
      const u = g.cells[i], u4 = u * 4;
      const xc0 = ed[u4 + g.crossD0], xc1 = ed[u4 + g.crossD1];
      const xp0 = ed[u4 + g.parD0], xp1 = ed[u4 + g.parD1];
      if (u === activeCell) {
        if (xc0 >= 0 && e[xc0] === E_UNKNOWN) sets.push(['e', xc0, E_ON]);
        if (xc1 >= 0 && e[xc1] === E_UNKNOWN) sets.push(['e', xc1, E_ON]);
      } else {
        if (xc0 >= 0 && e[xc0] === E_UNKNOWN) sets.push(['e', xc0, E_OFF]);
        if (xc1 >= 0 && e[xc1] === E_UNKNOWN) sets.push(['e', xc1, E_OFF]);
      }
      if (xp0 >= 0 && e[xp0] === E_UNKNOWN) sets.push(['e', xp0, E_OFF]);
      if (xp1 >= 0 && e[xp1] === E_UNKNOWN) sets.push(['e', xp1, E_OFF]);
    }
    if (sets.length) {
      hits.push({ sets, info: { gateIdx: gi, cell: activeCell, order: g.order, orient: g.t } });
    }
  }
  return hits;
}

/**
 * Beginner (weight 2): Gate has only 1 remaining open crossing cell -> must cross straight through it!
 */
export function findSlalomGateForced(P, st) {
  if (!P.hasSlalom) return [];
  const { ed, slalomGates } = P;
  const e = st.e, cell = st.cell;
  const hits = [];
  for (let gi = 0; gi < slalomGates.length; gi++) {
    const g = slalomGates[gi];
    let openCnt = 0, lastOpen = -1, alreadyActive = false;
    for (let i = 0; i < g.cells.length; i++) {
      const u = g.cells[i], u4 = u * 4;
      const xc0 = ed[u4 + g.crossD0], xc1 = ed[u4 + g.crossD1];
      if ((xc0 >= 0 && e[xc0] === E_ON) || (xc1 >= 0 && e[xc1] === E_ON) || cell[u] === LOOP) {
        alreadyActive = true;
        break;
      }
      if (cell[u] !== OFF && xc0 >= 0 && xc1 >= 0 && e[xc0] !== E_OFF && e[xc1] !== E_OFF) {
        openCnt++;
        lastOpen = u;
      }
    }
    if (alreadyActive || openCnt !== 1) continue;
    const u4 = lastOpen * 4;
    const sets = [];
    const xc0 = ed[u4 + g.crossD0], xc1 = ed[u4 + g.crossD1];
    const xp0 = ed[u4 + g.parD0], xp1 = ed[u4 + g.parD1];
    if (e[xc0] === E_UNKNOWN) sets.push(['e', xc0, E_ON]);
    if (e[xc1] === E_UNKNOWN) sets.push(['e', xc1, E_ON]);
    if (xp0 >= 0 && e[xp0] === E_UNKNOWN) sets.push(['e', xp0, E_OFF]);
    if (xp1 >= 0 && e[xp1] === E_UNKNOWN) sets.push(['e', xp1, E_OFF]);
    if (sets.length) {
      hits.push({ sets, info: { gateIdx: gi, cell: lastOpen, order: g.order, len: g.len, orient: g.t } });
    }
  }
  return hits;
}

/**
 * Beginner (weight 3): Gate straight-crossing & no-parallel edges:
 *   - If one crossing edge of a gate cell is blocked, the opposite crossing edge is also blocked (can't turn in a gate).
 *   - Parallel edges on a gate cell can never be drawn.
 */
export function findSlalomGateStraight(P, st) {
  if (!P.hasSlalom) return [];
  const { ed, slalomGates } = P;
  const e = st.e;
  const hits = [];
  for (let gi = 0; gi < slalomGates.length; gi++) {
    const g = slalomGates[gi];
    const halfBlockedSets = [];
    const parSets = [];
    let halfCell = -1;
    const seenE = new Set();
    for (let i = 0; i < g.cells.length; i++) {
      const u = g.cells[i], u4 = u * 4;
      const xc0 = ed[u4 + g.crossD0], xc1 = ed[u4 + g.crossD1];
      const off0 = xc0 < 0 || e[xc0] === E_OFF;
      const off1 = xc1 < 0 || e[xc1] === E_OFF;
      if (off0 && xc1 >= 0 && e[xc1] === E_UNKNOWN && !seenE.has(xc1)) {
        seenE.add(xc1);
        halfBlockedSets.push(['e', xc1, E_OFF]);
        if (halfCell < 0) halfCell = u;
      }
      if (off1 && xc0 >= 0 && e[xc0] === E_UNKNOWN && !seenE.has(xc0)) {
        seenE.add(xc0);
        halfBlockedSets.push(['e', xc0, E_OFF]);
        if (halfCell < 0) halfCell = u;
      }
      const xp0 = ed[u4 + g.parD0], xp1 = ed[u4 + g.parD1];
      if (xp0 >= 0 && e[xp0] === E_UNKNOWN && !seenE.has(xp0)) {
        seenE.add(xp0);
        parSets.push(['e', xp0, E_OFF]);
      }
      if (xp1 >= 0 && e[xp1] === E_UNKNOWN && !seenE.has(xp1)) {
        seenE.add(xp1);
        parSets.push(['e', xp1, E_OFF]);
      }
    }
    if (halfBlockedSets.length) {
      hits.push({
        sets: halfBlockedSets,
        info: { gateIdx: gi, cell: halfCell, order: g.order, orient: g.t, mode: 'halfBlocked' },
      });
    } else if (parSets.length) {
      hits.push({
        sets: parSets,
        info: { gateIdx: gi, cell: g.cells[0], order: g.order, orient: g.t, mode: 'parallel' },
      });
    }
  }
  return hits;
}

/**
 * Medium (weight 10): Gate-order strand join exclusion.
 * Forbids any unknown edge whose inclusion would directly link two landmarks (gates or origin)
 * into an illegal order (e.g., skipping a numbered gate or repeating a landmark).
 */
export function findSlalomOrderJoin(P, st) {
  if (!P.hasSlalom) return [];
  const { edgeA, edgeB, slalomOriginCell, slalomGateAt } = P;
  const e = st.e;
  const { strands, tipInfo, deg } = traceSlalomStrands(P, e);
  const hits = [];

  for (let x = 0; x < P.numEdges; x++) {
    if (edgeA[x] < 0 || e[x] !== E_UNKNOWN) continue;
    const a = edgeA[x], b = edgeB[x];
    const ta = tipInfo.get(a);
    const tb = tipInfo.get(b);
    let lmA = -2, lmB = -2, bad = false;

    if (ta && tb) {
      if (ta.strandId >= 0 && ta.strandId === tb.strandId) {
        if (!isLandmarkSeqValid(P, strands[ta.strandId].seq, true)) {
          bad = true;
          lmA = ta.seqTowardTip[ta.seqTowardTip.length - 1] ?? -2;
          lmB = tb.seqTowardTip[tb.seqTowardTip.length - 1] ?? -2;
        }
      } else {
        const combined = ta.seqTowardTip.concat(tb.seqTowardTip.slice().reverse());
        if (!isLandmarkSeqValid(P, combined, false)) {
          bad = true;
          lmA = ta.seqTowardTip[ta.seqTowardTip.length - 1] ?? -2;
          lmB = tb.seqTowardTip[tb.seqTowardTip.length - 1] ?? -2;
        }
      }
    } else if (ta && ta.seqTowardTip.length > 0 && deg[b] === 0 && (b === slalomOriginCell || slalomGateAt[b] >= 0)) {
      const lm = b === slalomOriginCell ? -1 : slalomGateAt[b];
      if (!isLandmarkSeqValid(P, ta.seqTowardTip.concat([lm]), false)) {
        bad = true;
        lmA = ta.seqTowardTip[ta.seqTowardTip.length - 1];
        lmB = lm;
      }
    } else if (tb && tb.seqTowardTip.length > 0 && deg[a] === 0 && (a === slalomOriginCell || slalomGateAt[a] >= 0)) {
      const lm = a === slalomOriginCell ? -1 : slalomGateAt[a];
      if (!isLandmarkSeqValid(P, tb.seqTowardTip.concat([lm]), false)) {
        bad = true;
        lmA = tb.seqTowardTip[tb.seqTowardTip.length - 1];
        lmB = lm;
      }
    }

    if (bad) {
      hits.push({
        sets: [['e', x, E_OFF]],
        info: { edge: x, a, b, lmA, lmB },
      });
    }
  }
  return hits;
}

/**
 * Medium (weight 14): Gate-order reachability trap!
 * From an open `E_ON` strand tip `u` (whose landmark sequence restricts which next landmark(s)
 * are allowed), check if taking an unknown exit `x = (u, v)` can even reach ANY allowed next
 * landmark through open edges without illegally stepping through a forbidden gate, the origin,
 * or an already-completed vertex (`deg === 2`). If not, `x` must be `E_OFF`!
 */
export function findSlalomOrderReach(P, st) {
  if (!P.hasSlalom) return [];
  const { N, ed, nb, isVoid, slalomOriginCell, slalomGateAt, slalomGates } = P;
  const e = st.e, cell = st.cell;
  const { strands, tipInfo, deg } = traceSlalomStrands(P, e);
  const hits = [];
  const vis = new Uint8Array(N);
  const q = new Int16Array(N);

  for (const [tip, ti] of tipInfo.entries()) {
    if (ti.strandId < 0) continue; // only open E_ON strand tips (deg === 1)
    if (!ti.seqTowardTip.length) continue;
    const allowed = allowedNextLandmarks(P, ti.seqTowardTip.slice());
    if (!allowed) continue;

    // Count how many landmarks are allowed (skip if trivially everything is allowed)
    let allowedCnt = allowed.allowO ? 1 : 0;
    for (let g = 0; g < slalomGates.length; g++) if (allowed.allowGate[g]) allowedCnt++;
    if (allowedCnt >= slalomGates.length) continue;

    const u4 = tip * 4;
    const badEdges = [];
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      const startV = nb[u4 + d];
      if (cell[startV] === OFF) continue;
      if (slalomGateAt[startV] >= 0) {
        const g = slalomGates[slalomGateAt[startV]];
        if (d !== g.crossD0 && d !== g.crossD1) continue;
      }

      // BFS from startV avoiding `tip`, OFF cells, deg===2 interior vertices, and forbidden landmarks
      vis.fill(0);
      vis[tip] = 1;
      let head = 0, tail = 0;
      vis[startV] = 1;
      q[tail++] = startV;
      let reachedAllowed = false;

      while (head < tail && !reachedAllowed) {
        const cur = q[head++];
        if (deg[cur] >= 2) continue; // interior of an already-drawn path (cannot enter!)
        const curTip = tipInfo.get(cur);
        if (curTip && curTip.strandId >= 0) {
          if (curTip.strandId === ti.strandId) {
            // Reached the other tip of our OWN strand -> closing cycle! Only valid if cycle is valid.
            if (isLandmarkSeqValid(P, strands[ti.strandId].seq, true)) { reachedAllowed = true; break; }
            continue;
          }
          // Reached another open strand: check if combining them is valid!
          const otherSeq = curTip.seqTowardTip;
          if (otherSeq.length > 0) {
            const combined = ti.seqTowardTip.concat(otherSeq.slice().reverse());
            if (isLandmarkSeqValid(P, combined, false)) { reachedAllowed = true; break; }
            continue;
          }
          // Unmarked open strand (0 landmarks): can traverse through it to its other tip!
          const far = curTip.otherTip;
          if (!vis[far]) { vis[far] = 1; q[tail++] = far; }
          continue;
        }
        if (cur === slalomOriginCell) {
          if (allowed.allowO) { reachedAllowed = true; break; }
          continue; // cannot pass through O if O is forbidden next!
        }
        const gAt = slalomGateAt[cur];
        if (gAt >= 0) {
          if (allowed.allowGate[gAt]) { reachedAllowed = true; break; }
          continue; // cannot cross a forbidden gate before reaching an allowed landmark!
        }

        const c4 = cur * 4;
        for (let dd = 0; dd < 4; dd++) {
          const y = ed[c4 + dd];
          if (y < 0 || e[y] !== E_UNKNOWN) continue;
          const nxt = nb[c4 + dd];
          if (nxt < 0 || isVoid[nxt] || cell[nxt] === OFF || vis[nxt]) continue;
          if (slalomGateAt[nxt] >= 0) {
            const g = slalomGates[slalomGateAt[nxt]];
            if (dd !== g.crossD0 && dd !== g.crossD1) continue;
          }
          vis[nxt] = 1;
          q[tail++] = nxt;
        }
      }

      if (!reachedAllowed) badEdges.push(x);
    }

    if (badEdges.length) {
      const lastLm = ti.seqTowardTip[ti.seqTowardTip.length - 1];
      const allowedList = [];
      if (allowed.allowO) allowedList.push(-1);
      for (let g = 0; g < slalomGates.length; g++) if (allowed.allowGate[g]) allowedList.push(g);
      hits.push({
        sets: badEdges.map((x) => ['e', x, E_OFF]),
        info: { cell: tip, edge: badEdges[0], fromLm: lastLm, allowedList },
      });
    }
  }
  return hits;
}

// ------------------------------------------------------------ Fast inner steps for imagine.js

export function findEasySlalomStep(P, st, tryEmit) {
  for (const h of findSlalomGateCrossed(P, st)) {
    const step = tryEmit('slalomGateCrossed', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findSlalomGateForced(P, st)) {
    const step = tryEmit('slalomGateForced', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findSlalomGateStraight(P, st)) {
    const step = tryEmit('slalomGateStraight', h.sets, h.info);
    if (step) return step;
  }
  return null;
}

export function findMediumSlalomStep(P, st, tryEmit) {
  for (const h of findSlalomOrderJoin(P, st)) {
    const step = tryEmit('slalomOrderJoin', h.sets, h.info);
    if (step) return step;
  }
  for (const h of findSlalomOrderReach(P, st)) {
    const step = tryEmit('slalomOrderReach', h.sets, h.info);
    if (step) return step;
  }
  return null;
}

// ------------------------------------------------------------ Rule table & explanations

export const SLALOM_RULES = [
  {
    id: 'slalomGateCrossed',
    tier: 'Beginner',
    weight: 2,
    find: findSlalomGateCrossed,
    label: 'once the loop crosses a Slalom gate at one cell, it must go straight through that cell and cannot cross any other cell of the same gate',
  },
  {
    id: 'slalomGateForced',
    tier: 'Beginner',
    weight: 2,
    find: findSlalomGateForced,
    label: 'when only one open crossing cell remains on a Slalom gate (including any 1-cell gate), the loop must cross straight through it',
  },
  {
    id: 'slalomGateStraight',
    tier: 'Beginner',
    weight: 3,
    find: findSlalomGateStraight,
    label: 'the loop must cross each Slalom gate perpendicularly (never running parallel along a gate or turning inside a gate cell)',
  },
  {
    id: 'slalomOrderJoin',
    tier: 'Medium',
    weight: 10,
    find: findSlalomOrderJoin,
    label: 'two open strands cannot join directly if doing so links the origin or numbered gates out of sequential order (1..G)',
  },
  {
    id: 'slalomOrderReach',
    tier: 'Medium',
    weight: 14,
    find: findSlalomOrderReach,
    label: 'an open strand tip cannot take an exit that is sealed off from every gate (or origin) it is allowed to visit next in sequence',
  },
];

function gateLabel(P, gi, cellName) {
  const g = P.slalomGates[gi];
  if (!g) return 'the gate';
  if (g.order > 0) return `gate ${g.order}`;
  if (g.len === 1) return `the gate at ${cellName(P, g.cells[0])}`;
  return `the gate across ${cellName(P, g.cells[0])}–${cellName(P, g.cells[g.len - 1])}`;
}

function landmarkLabel(P, lm, cellName) {
  if (lm === -1) return 'the origin';
  if (lm >= 0) return gateLabel(P, lm, cellName);
  return 'the strand';
}

export function explainSlalomStep(P, { rule, info, targets }, { cellName, edgeName, describeMarks, joinList, roles, nudgeRoles }) {
  if (!rule.startsWith('slalom')) return null;
  const act = describeMarks(P, targets);

  if (rule === 'slalomGateCrossed') {
    const gl = gateLabel(P, info.gateIdx, cellName);
    const cn = cellName(P, info.cell);
    const clues = gateHighlightCells(P, info.gateIdx);
    roles.clue.push(...clues);
    nudgeRoles.clue.push(...clues);
    roles.focus.push(info.cell);
    nudgeRoles.focus.push(info.cell);
    return {
      nudge: `Look at ${gl} — it is already crossed at ${cn}.`,
      text: `The loop crosses ${gl} straight through ${cn}, so it must finish that crossing and skip the rest of the gate: ${act}.`,
    };
  }

  if (rule === 'slalomGateForced') {
    const gl = gateLabel(P, info.gateIdx, cellName);
    const cn = cellName(P, info.cell);
    const clues = gateHighlightCells(P, info.gateIdx);
    roles.clue.push(...clues);
    nudgeRoles.clue.push(...clues);
    roles.focus.push(info.cell);
    nudgeRoles.focus.push(info.cell);
    const capGl = gl[0].toUpperCase() + gl.slice(1);
    const why = info.len === 1
      ? `${capGl} is only 1 cell wide, so the loop must cross straight through it`
      : `${cn} is the only remaining open cell on ${gl}, so the loop must cross straight through it`;
    return {
      nudge: `Look at ${gl} — only ${cn} is left to cross it.`,
      text: `${why}: ${act}.`,
    };
  }

  if (rule === 'slalomGateStraight') {
    const gl = gateLabel(P, info.gateIdx, cellName);
    const cn = cellName(P, info.cell);
    const clues = gateHighlightCells(P, info.gateIdx);
    roles.clue.push(...clues);
    nudgeRoles.clue.push(...clues);
    roles.focus.push(info.cell);
    nudgeRoles.focus.push(info.cell);
    if (info.mode === 'halfBlocked') {
      return {
        nudge: `Look at ${cn} on ${gl} — the loop cannot turn inside a gate.`,
        text: `One side of ${cn} on ${gl} is blocked, so the loop cannot cross straight through ${cn}: ${act}.`,
      };
    }
    const dirWord = info.orient === 'H' ? 'vertically' : 'horizontally';
    return {
      nudge: `Look at ${gl} — the loop must cross it straight ${dirWord}, never along the dashed line.`,
      text: `The loop must cross ${gl} straight ${dirWord} and never run along it: ${act}.`,
    };
  }

  if (rule === 'slalomOrderJoin') {
    const en = edgeName(P, info.edge);
    const la = landmarkLabel(P, info.lmA, cellName);
    const lb = landmarkLabel(P, info.lmB, cellName);
    roles.focus.push(info.a, info.b);
    nudgeRoles.focus.push(info.a, info.b);
    if (info.lmA >= 0) roles.clue.push(...gateHighlightCells(P, info.lmA));
    else if (info.lmA === -1) roles.clue.push(P.slalomOriginCell);
    if (info.lmB >= 0) roles.clue.push(...gateHighlightCells(P, info.lmB));
    else if (info.lmB === -1) roles.clue.push(P.slalomOriginCell);
    nudgeRoles.clue.push(...roles.clue);
    return {
      nudge: `Check the gate order around ${en} — can ${la} connect directly to ${lb}?`,
      text: `Drawing ${en} would link ${la} directly to ${lb} out of order: ${act}.`,
    };
  }

  if (rule === 'slalomOrderReach') {
    const cn = cellName(P, info.cell);
    const fromLbl = landmarkLabel(P, info.fromLm, cellName);
    const wants = (info.allowedList || []).slice(0, 3).map((lm) => landmarkLabel(P, lm, cellName));
    const wantTxt = wants.length === 0 ? 'its next valid gate'
      : wants.length === 1 ? wants[0]
      : wants.length === 2 ? `${wants[0]} or ${wants[1]}`
      : `${wants.slice(0, -1).join(', ')}, or ${wants[wants.length - 1]}`;
    roles.focus.push(info.cell);
    nudgeRoles.focus.push(info.cell);
    if (info.fromLm >= 0) roles.clue.push(...gateHighlightCells(P, info.fromLm));
    else if (info.fromLm === -1) roles.clue.push(P.slalomOriginCell);
    nudgeRoles.clue.push(...roles.clue);
    return {
      nudge: `Follow the strand from ${fromLbl} to ${cn} — check which exit can still reach ${wantTxt}.`,
      text: `Leaving ${cn} from ${fromLbl} along that exit cannot reach ${wantTxt} without crossing another gate first: ${act}.`,
    };
  }

  return null;
}

export function describeSlalomChainStep(P, step, { cellName, joinList, edgeName }) {
  const { rule, info, sets } = step;
  if (!rule.startsWith('slalom')) return null;
  const ons = sets.filter((s) => s[0] === 'e' && s[2] === E_ON).map((s) => edgeName(P, s[1]));
  const offs = sets.filter((s) => s[0] === 'e' && s[2] === E_OFF).map((s) => edgeName(P, s[1]));
  if (rule === 'slalomGateCrossed' || rule === 'slalomGateForced') {
    const gl = gateLabel(P, info.gateIdx, cellName);
    return `${gl} crosses straight through ${cellName(P, info.cell)}`;
  }
  if (rule === 'slalomGateStraight') {
    return `${gateLabel(P, info.gateIdx, cellName)} blocks ${joinList(offs)}`;
  }
  if (rule === 'slalomOrderJoin') {
    return `gate order forbids ${joinList(offs)}`;
  }
  if (rule === 'slalomOrderReach') {
    return `gate-order reachability rules out ${joinList(offs)}`;
  }
  if (ons.length) return `Slalom forces ${joinList(ons)}`;
  return null;
}

// ------------------------------------------------------------ SVG rendering (board, print, docs)

function emitBlockArrow(blk, cx, cy, S, clsName, attrs) {
  const cls = clsName ? ` class="${clsName}"` : '';
  const tail = attrs ? ` ${attrs}` : '';
  const fs = (blk.n >= 10 ? S * 0.34 : S * 0.39).toFixed(2);
  const afs = (S * 0.30).toFixed(2);
  if (blk.dir === 'R') return `<text${cls} x="${cx}" y="${cy}" font-size="${fs}"${tail}>${blk.n}→</text>`;
  if (blk.dir === 'L') return `<text${cls} x="${cx}" y="${cy}" font-size="${fs}"${tail}>←${blk.n}</text>`;
  if (blk.dir === 'U') {
    return `<text${cls} x="${cx}" y="${(cy - S * 0.17).toFixed(2)}" font-size="${afs}"${tail}>↑</text>`
      + `<text${cls} x="${cx}" y="${(cy + S * 0.16).toFixed(2)}" font-size="${fs}"${tail}>${blk.n}</text>`;
  }
  return `<text${cls} x="${cx}" y="${(cy - S * 0.15).toFixed(2)}" font-size="${fs}"${tail}>${blk.n}</text>`
    + `<text${cls} x="${cx}" y="${(cy + S * 0.18).toFixed(2)}" font-size="${afs}"${tail}>↓</text>`;
}

export const slalomVariant = {
  id: 'slalom',
  name: 'Slalom',
  field: 'slalom',
  ruleFlag: 'slalomOnly',
  closeInfoKey: 'slalomGateIdx',
  active: (P) => Boolean(P && P.hasSlalom),
  requiredCells: (P) => {
    if (!P || !P.hasSlalom) return [];
    const out = P.slalomOriginCell >= 0 ? [P.slalomOriginCell] : [];
    for (let gi = 0; gi < P.slalomGates.length; gi++) {
      if (P.slalomGates[gi].len === 1) out.push(P.slalomGates[gi].cells[0]);
    }
    return out;
  },
  vertexParity: (P) => {
    if (!P || !P.hasSlalom) return null;
    const straight = [];
    for (let gi = 0; gi < P.slalomGates.length; gi++) {
      if (P.slalomGates[gi].len === 1) straight.push(P.slalomGates[gi].cells[0]);
    }
    return straight.length ? { straight, turn: [] } : null;
  },
  stateKey: 'slalomState',
  helpCardId: 'help-card-slalom',
  helpClause: 'starting at the circled origin and crossing every dashed gate straight in numbered order',
  guideAnchor: '#variant-slalom',
  hintClueLabel: 'the Slalom gate',
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasSlalom
    && (rule.startsWith('slalom') || (roles && roles.clue && roles.clue.some((i) => P.slalomBlockAt[i] >= 0 || i === P.slalomOriginCell))),
  ),
  docSection: {
    id: 'variant-slalom',
    title: 'Slalom',
    icon: '⛷️',
    summaryMd: 'Draw one single closed loop starting and ending at the **circled origin** (whose number gives the total gate count `G`), avoiding all **black blocks**. The loop must cross every **dashed gate** **straight at a right angle** exactly once (never turning inside a gate or running along it). Numbered arrows inside black blocks fix the **exact order** (`1 → 2 → … → G`, in either direction around the loop) in which those gates are visited from the origin.',
    summaryHtml: 'Draw one single closed loop starting and ending at the <b>circled origin</b> (whose number gives the total gate count <code>G</code>), avoiding all <b>black blocks</b>. The loop must cross every <b>dashed gate</b> <b>straight at a right angle</b> exactly once (never turning inside a gate or running along it). Numbered arrows inside black blocks fix the <b>exact order</b> (<code>1 → 2 → … → G</code>, in either direction around the loop) in which those gates are visited from the origin.',
  },
  compile: compileSlalom,
  serialize: serializeSlalom,
  parseToken: parseSlalomToken,
  symmetry: symmetrySlalom,
  rotateCW: rotateSlalomCW,
  isSatisfied: isSlalomSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedSlalomOnClose,
  clueStates: slalomStates,
  autoX: autoXSlalom,
  autoXIterative: false,
  rules: SLALOM_RULES,
  explain: explainSlalomStep,
  describeChainStep: describeSlalomChainStep,
  describeParityLink(P, reason, dst, col, { cellName }) {
    if (reason.kind === 'straightDiag' && P.hasSlalom && P.slalomGateAt[reason.cell] >= 0) {
      return `diagonal across ${gateLabel(P, P.slalomGateAt[reason.cell], cellName)} puts ${dst} on ${col}`;
    }
    return null;
  },
  describeCloseTarget(P, info, { cellName }) {
    const gi = info.slalomGateIdx;
    if (gi === undefined || gi < 0 || !P.slalomGates || !P.slalomGates[gi]) return null;
    const g = P.slalomGates[gi];
    return {
      label: gateLabel(P, gi, cellName),
      cells: g.labelBlock >= 0 ? [P.slalomBlocks[g.labelBlock].cell] : [g.cells[0]],
    };
  },
  describeBroke(P, broke, { cellName }) {
    if (broke.kind !== 'slalomBroken') return null;
    const gl = broke.gateIdx >= 0 ? gateLabel(P, broke.gateIdx, cellName) : 'a Slalom gate';
    const cells = broke.gateIdx >= 0 ? gateHighlightCells(P, broke.gateIdx) : [];
    if (broke.cell >= 0 && !cells.length) cells.push(broke.cell);
    let text;
    if (broke.reason === 'order') text = 'the gates are visited out of sequential order';
    else if (broke.reason === 'multiCross') text = `${gl} is crossed more than once`;
    else if (broke.reason === 'parallel' || broke.reason === 'turn') text = `the loop fails to cross ${gl} straight through`;
    else text = `${gl} has no valid crossing left`;
    return { text, cells, area: [] };
  },
  preservesSymmetry(P, def, cellMap) {
    if (P.slalomOriginCell >= 0 && cellMap[P.slalomOriginCell] !== P.slalomOriginCell) return false;
    const { rows, cols } = P;
    for (let bi = 0; bi < P.slalomBlocks.length; bi++) {
      const b = P.slalomBlocks[bi];
      const j = P.slalomBlockAt[cellMap[b.cell]];
      if (j < 0) return false;
      const b2 = P.slalomBlocks[j];
      if (Boolean(b.dir) !== Boolean(b2.dir) || b.n !== b2.n) return false;
      if (b.dir) {
        const [r0, c0] = def.map(b.r, b.c, rows, cols);
        const [r1, c1] = def.map(b.r + DR[b.d], b.c + DC[b.d], rows, cols);
        const dr = r1 - r0, dc = c1 - c0;
        const nd = dr === -1 ? 0 : dc === 1 ? 1 : dr === 1 ? 2 : 3;
        if (DIR_STR[nd] !== b2.dir) return false;
      }
    }
    for (let gi = 0; gi < P.slalomGates.length; gi++) {
      const g = P.slalomGates[gi];
      for (let i = 0; i < g.cells.length; i++) {
        const gj = P.slalomGateAt[cellMap[g.cells[i]]];
        if (gj < 0 || P.slalomGates[gj].len !== g.len) return false;
      }
    }
    return true;
  },
  auditLabel: 'Slalom clues',
  auditSeed: 84127,
  auditPreVoid(raw, seenV) {
    const cells = new Set();
    for (const s of raw.slalom || []) {
      if (!Number.isInteger(s.r) || !Number.isInteger(s.c) || s.r < 0 || s.c < 0 || s.r >= raw.rows || s.c >= raw.cols) {
        return { err: 'slalom clue outside the board', cells };
      }
      if (s.t === 'B') {
        const idx = s.r * raw.cols + s.c;
        if (cells.has(idx)) return { err: 'duplicate slalom block on one cell', cells };
        if (seenV.has(idx)) return { err: 'slalom block collides with plain void', cells };
        cells.add(idx);
      }
    }
    return { err: null, cells };
  },
  auditCompiled(P) {
    if (P.slalomImpossible) return 'impossible slalom puzzle';
    if (!P.slalomOrigin) return 'slalom puzzle missing origin circle';
    if (!P.slalomGates.length) return 'slalom puzzle has no gates';
    return null;
  },
  auditDropClues(raw, opts) {
    const blkVoids = (raw.slalom || []).filter((s) => s.t === 'B').map(({ r, c }) => ({ r, c }));
    opts.voids = [...(raw.voids || []), ...blkVoids];
  },
  badKeyPrefix: 'sl',
  renderLayer: 'overlay',
  hasVertexClueAt: (P, i) => Boolean(P.hasSlalom && (i === P.slalomOriginCell || P.slalomBlockAt[i] >= 0)),
  suppressFocusRing: (P, i) => Boolean(P.hasSlalom && P.slalomBlockAt[i] >= 0),
  printLegend: (P) => (P.hasSlalom
    ? 'Slalom: start/end at the circled origin and cross every dashed gate straight once in numbered order (1..G)'
    : null),
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const tileSz = S - 4, half = tileSz / 2;
    const origR = S * 0.34;
    const G = P.slalomGates.length;

    // 1. Dashed gates (drawn first so black blocks cleanly cap their endpoints)
    for (let gi = 0; gi < G; gi++) {
      const gate = P.slalomGates[gi];
      const stIdx = gate.stateIdx;
      const isBad = states[stIdx] === 'bad' && show.has(`sl${stIdx}`);
      const isDone = !isBad && states[stIdx] === 'done';
      const stCls = isBad ? ' bad' : isDone ? ' done' : '';
      const x1 = gate.t === 'H' ? vx(gate.c) - S * 0.44 : vx(gate.c);
      const y1 = gate.t === 'V' ? vy(gate.r) - S * 0.44 : vy(gate.r);
      const x2 = gate.t === 'H' ? vx(gate.c + gate.len - 1) + S * 0.44 : vx(gate.c);
      const y2 = gate.t === 'V' ? vy(gate.r + gate.len - 1) + S * 0.44 : vy(gate.r);
      g += `<line class="slalom-gate${stCls}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
    }

    // 2. Black wall blocks (with optional numbered gate arrow)
    for (let bi = 0; bi < P.slalomBlocks.length; bi++) {
      const blk = P.slalomBlocks[bi];
      const cx = vx(blk.c), cy = vy(blk.r);
      const stIdx = blk.stateIdx;
      const isBad = states[stIdx] === 'bad' && show.has(`sl${stIdx}`);
      const isDone = !isBad && states[stIdx] === 'done';
      const stCls = isBad ? ' bad' : isDone ? ' done' : '';
      if (isBad) {
        g += `<rect class="slalom-bad-halo" x="${cx - half - 2}" y="${cy - half - 2}" width="${tileSz + 4}" height="${tileSz + 4}" rx="7"/>`;
      }
      g += `<rect class="slalom-block${isBad ? ' bad' : ''}" x="${cx - half}" y="${cy - half}" width="${tileSz}" height="${tileSz}" rx="5"/>`;
      if (blk.dir) {
        g += emitBlockArrow(blk, cx, cy, S, `slalom-block-text${stCls}`, '');
      }
    }

    // 3. Origin circle with total gate count G
    if (P.slalomOrigin) {
      const o = P.slalomOrigin;
      const cx = vx(o.c), cy = vy(o.r);
      const stIdx = o.stateIdx;
      const isBad = states[stIdx] === 'bad' && show.has(`sl${stIdx}`);
      const isDone = !isBad && states[stIdx] === 'done';
      const stCls = isBad ? ' bad' : isDone ? ' done' : '';
      g += `<circle class="slalom-origin${stCls}" cx="${cx}" cy="${cy}" r="${origR}"/>`;
      const fs = (G >= 10 ? S * 0.36 : S * 0.42).toFixed(2);
      g += `<text class="slalom-origin-text${stCls}" x="${cx}" y="${cy}" font-size="${fs}">${G}</text>`;
    }
    return g;
  },
  renderBoardHint(P, { S, ix, iy, roles }) {
    let g = '';
    const half = (S - 4) / 2 + 1.5;
    const sz = half * 2;
    const emitFrame = (list, cls) => {
      for (const i of list || []) {
        if (P.slalomBlockAt[i] < 0) continue;
        g += `<rect class="${cls}" x="${ix(i) - half}" y="${iy(i) - half}" width="${sz}" height="${sz}" rx="6.5"/>`;
      }
    };
    emitFrame(roles.clue, 'hint-castle-clue');
    emitFrame(roles.focus, 'hint-castle-focus');
    emitFrame(roles.problem, 'hint-castle-problem');
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    const G = P.slalomGates.length;
    for (const gate of P.slalomGates) {
      const x1 = gate.t === 'H' ? gate.c - 0.43 : gate.c;
      const y1 = gate.t === 'V' ? gate.r - 0.43 : gate.r;
      const x2 = gate.t === 'H' ? gate.c + gate.len - 1 + 0.43 : gate.c;
      const y2 = gate.t === 'V' ? gate.r + gate.len - 1 + 0.43 : gate.r;
      g += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${INK}" stroke-width="0.11" stroke-dasharray="0.16 0.12"/>`;
    }
    for (const blk of P.slalomBlocks) {
      g += `<rect x="${blk.c - 0.43}" y="${blk.r - 0.43}" width="0.86" height="0.86" rx="0.12" fill="${INK}" stroke="${INK}" stroke-width="0.06"/>`;
      if (blk.dir) {
        const attrs = `font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="#fff"`;
        g += emitBlockArrow(blk, blk.c, blk.r, 1, '', attrs);
      }
    }
    if (P.slalomOrigin) {
      const o = P.slalomOrigin;
      g += `<circle cx="${o.c}" cy="${o.r}" r="0.35" fill="#fff" stroke="${INK}" stroke-width="0.08"/>`;
      g += `<text x="${o.c}" y="${o.r}" font-size="${G >= 10 ? 0.38 : 0.44}" font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="${INK}">${G}</text>`;
    }
    return g;
  },
  renderDoc(P, { S, vx, vy, ix, iy, roles }) {
    let g = '';
    const tileSz = S - 4, half = tileSz / 2;
    const origR = S * 0.34;
    const G = P.slalomGates.length;
    for (const gate of P.slalomGates) {
      const x1 = gate.t === 'H' ? vx(gate.c) - S * 0.44 : vx(gate.c);
      const y1 = gate.t === 'V' ? vy(gate.r) - S * 0.44 : vy(gate.r);
      const x2 = gate.t === 'H' ? vx(gate.c + gate.len - 1) + S * 0.44 : vx(gate.c);
      const y2 = gate.t === 'V' ? vy(gate.r + gate.len - 1) + S * 0.44 : vy(gate.r);
      g += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#d97706" stroke-width="4" stroke-dasharray="6 4"/>`;
    }
    for (const blk of P.slalomBlocks) {
      const cx = vx(blk.c), cy = vy(blk.r);
      g += `<rect x="${cx - half}" y="${cy - half}" width="${tileSz}" height="${tileSz}" rx="5" fill="#1f2429" stroke="#1f2429" stroke-width="2.2"/>`;
      if (blk.dir) {
        const attrs = `font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="#ffffff"`;
        g += emitBlockArrow(blk, cx, cy, S, '', attrs);
      }
    }
    if (P.slalomOrigin) {
      const o = P.slalomOrigin;
      const cx = vx(o.c), cy = vy(o.r);
      g += `<circle cx="${cx}" cy="${cy}" r="${origR}" fill="#fff7ed" stroke="#c2410c" stroke-width="2.6"/>`;
      g += `<text x="${cx}" y="${cy}" font-size="${(G >= 10 ? S * 0.36 : S * 0.42).toFixed(2)}" font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="#9a3412">${G}</text>`;
    }
    const fHalf = half + 1.5, fSz = fHalf * 2;
    const emitFrame = (list, strokeCol, dash = '') => {
      for (const i of list || []) {
        if (P.slalomBlockAt[i] < 0) continue;
        g += `<rect x="${ix(i) - fHalf}" y="${iy(i) - fHalf}" width="${fSz}" height="${fSz}" rx="6.5" fill="none" stroke="${strokeCol}" stroke-width="3.2"${dash}/>`;
      }
    };
    emitFrame(roles.clue, '#1976d2');
    emitFrame(roles.focus, '#8a6d00');
    emitFrame(roles.problem, '#d55e00', ' stroke-dasharray="5 3"');
    return g;
  },
};
