// Inside / Outside dual-face clue module (pure logic, no DOM).
//
// Rules:
//   - Each labeled dual square `(r, c)` in the `(rows-1) x (cols-1)` square grid is marked either
//     `IN` (`FI`, must lie strictly INSIDE the single closed loop) or `OUT` (`FO`, must lie strictly
//     OUTSIDE the single closed loop).
//   - Powers Uchisoto (Hamilton cycle + IN/OUT squares) and can also combine with Slitherlink
//     (Sheep & Wolves), Masyu, Mid-loop, Castle Wall, Corral, givens, and Swiss cheese voids.
//
// CSV tokens: `r:c:FI` (Inside) and `r:c:FO` (Outside), 0-based face row/col.

import { E_UNKNOWN, E_ON, E_OFF, DR, DC } from '../constants.js';
import {
  canonFaceOf, getDualEdges, createParityDSU, linkKnownDualEdges,
  computeClosedLoopParity, isClosedLoopMarks, solveLiveParity,
} from '../dual.js';

const ioDsu = createParityDSU();
let ioUnk = new Int32Array(0);

/** True when a compiled or raw puzzle is pure Uchisoto (full-board Simple Loop + Inside/Outside clues only). */
export function isUchisotoMode(P) {
  if (!P) return false;
  const hasInout = P.hasInout ?? Boolean(P.inout && P.inout.length);
  if (!hasInout || !P.fullBoard) return false;
  if (P.clues && P.clues.length) return false;
  const others = [
    ['hasSlither', 'slither'], ['hasVslither', 'vslither'], ['hasCorral', 'corral'],
    ['hasCastle', 'castle'], ['hasMidloop', 'midloop'], ['hasMyopia', 'myopia'],
    ['hasGeradeweg', 'geradeweg'], ['hasShingoki', 'shingoki'], ['hasBalance', 'balance'],
    ['hasSwitchback', 'switchback'], ['hasInnieOutie', 'innieoutie'], ['hasTurncoat', 'turncoat'],
    ['hasCorridorElbow', 'corridorelbow'], ['hasWaterWalk', 'waterwalk'], ['hasMukkonn', 'mukkonn'],
    ['hasRegionVisits', 'regionVisits'], ['hasDetour', 'detour'], ['hasMaxiLoop', 'maxiloop'],
    ['hasBlockSlither', 'blocks'], ['hasDotchi', 'dotchi'], ['hasGivens', 'givens'],
  ];
  for (let i = 0; i < others.length; i++) {
    const [flag, field] = others[i];
    if (P[flag] ?? Boolean(P[field] && P[field].length)) return false;
  }
  return true;
}

/** True when a compiled or raw puzzle uses Sheep & Wolves (default for all Inside/Outside clues except pure Uchisoto). */
export function isSheepWolvesMode(P) {
  if (!P) return false;
  const hasInout = P.hasInout ?? Boolean(P.inout && P.inout.length);
  return Boolean(hasInout && !isUchisotoMode(P));
}

/**
 * Render Option C full-body two-tone Sheep (side === 'I', facing right) or Wolf (side === 'O', facing left)
 * in a -14..14 local coordinate frame, inlined directly inside the target `<svg>` so CSS classes always apply.
 */
export function renderSheepWolfSvg(side, { cx, cy, scale, bad = false, styleMode = 'board', ink = '#111' }) {
  const isSheep = side === 'I';
  const body = isSheep
    ? (styleMode === 'board'
      ? '<rect x="-5.4" y="3.4" width="2.4" height="6.8" rx="1.1" class="sw-sheep-head"/>'
        + '<rect x="2.6" y="3.4" width="2.4" height="6.8" rx="1.1" class="sw-sheep-head"/>'
        + '<path d="M-8.8 -2.8 C-10.2 -5.0 -7.6 -7.8 -5.0 -6.8 C-3.6 -9.4 0.4 -9.4 1.8 -7.0 C4.6 -8.4 8.0 -6.4 7.2 -3.4 C9.4 -2.0 8.8 1.6 6.4 2.4 C6.8 4.8 4.2 6.4 2.0 5.2 C0.6 6.6 -2.4 6.6 -3.8 5.2 C-6.4 6.2 -9.4 4.2 -8.6 1.6 C-10.6 0.4 -10.4 -2.0 -8.8 -2.8 Z" class="sw-wool"/>'
        + '<path d="M6.4 -4.8 C9.2 -5.6 11.8 -4.0 12.0 -1.2 C12.2 1.0 10.4 2.6 8.2 2.4 C6.2 2.2 5.2 0.4 5.4 -1.8 Z" class="sw-sheep-head"/>'
        + '<ellipse cx="5.2" cy="-1.2" rx="2.0" ry="1.15" transform="rotate(-35 5.2 -1.2)" class="sw-sheep-head"/>'
        + '<circle cx="9.2" cy="-2.0" r="1.15" class="sw-sheep-eye"/>'
      : (() => {
        const wool = '#fff';
        const woolStroke = styleMode === 'print' ? ink : '#2b3440';
        const head = styleMode === 'print' ? ink : '#2f3a47';
        const headStroke = styleMode === 'print' ? ink : '#1e2630';
        return `<rect x="-5.4" y="3.4" width="2.4" height="6.8" rx="1.1" fill="${head}" stroke="${headStroke}" stroke-width="0.85"/>`
          + `<rect x="2.6" y="3.4" width="2.4" height="6.8" rx="1.1" fill="${head}" stroke="${headStroke}" stroke-width="0.85"/>`
          + `<path d="M-8.8 -2.8 C-10.2 -5.0 -7.6 -7.8 -5.0 -6.8 C-3.6 -9.4 0.4 -9.4 1.8 -7.0 C4.6 -8.4 8.0 -6.4 7.2 -3.4 C9.4 -2.0 8.8 1.6 6.4 2.4 C6.8 4.8 4.2 6.4 2.0 5.2 C0.6 6.6 -2.4 6.6 -3.8 5.2 C-6.4 6.2 -9.4 4.2 -8.6 1.6 C-10.6 0.4 -10.4 -2.0 -8.8 -2.8 Z" fill="${wool}" stroke="${woolStroke}" stroke-width="1.35" stroke-linejoin="round"/>`
          + `<path d="M6.4 -4.8 C9.2 -5.6 11.8 -4.0 12.0 -1.2 C12.2 1.0 10.4 2.6 8.2 2.4 C6.2 2.2 5.2 0.4 5.4 -1.8 Z" fill="${head}" stroke="${headStroke}" stroke-width="0.85" stroke-linejoin="round"/>`
          + `<ellipse cx="5.2" cy="-1.2" rx="2.0" ry="1.15" transform="rotate(-35 5.2 -1.2)" fill="${head}"/>`
          + '<circle cx="9.2" cy="-2.0" r="1.15" fill="#fff"/>';
      })())
    : (styleMode === 'board'
      ? '<path d="M6.4 -1.0 C9.6 -2.4 12.0 -0.4 11.6 2.8 C10.8 5.0 8.4 4.6 6.8 2.6 Z" class="sw-wolf-body"/>'
        + '<path d="M-6.4 -3.4 L-5.2 -9.2 L-2.4 -5.4 L0.0 -8.8 L1.2 -4.2 C3.8 -3.6 6.4 -2.8 7.6 -0.6 C8.4 1.2 7.6 3.4 6.0 4.0 L7.6 9.6 L5.2 9.6 L3.6 4.0 L-1.6 3.8 L-2.0 9.6 L-4.4 9.6 L-4.6 3.4 C-6.2 3.0 -7.0 1.8 -7.2 0.6 L-11.6 -0.2 C-12.2 -0.6 -12.0 -1.6 -11.4 -2.0 L-7.2 -3.4 Z" class="sw-wolf-body"/>'
        + '<path d="M-6.2 0.8 C-5.4 2.6 -2.8 3.2 2.8 3.0 C4.6 2.8 5.4 2.0 4.8 1.0 C2.0 1.4 -2.2 1.2 -5.4 -0.2 Z" class="sw-wolf-muzzle"/>'
        + '<circle cx="-11.4" cy="-1.1" r="1.0" class="sw-wolf-nose"/>'
        + '<path d="M-7.2 -2.8 L-4.6 -3.6 L-5.4 -1.6 Z" class="sw-wolf-eye"/>'
      : (() => {
        const fur = styleMode === 'print' ? '#222' : '#3b4452';
        const stroke = styleMode === 'print' ? ink : '#1d232b';
        const muzzle = styleMode === 'print' ? '#e5e5e5' : '#e2e8f0';
        const eye = styleMode === 'print' ? '#fff' : '#fbbf24';
        const nose = styleMode === 'print' ? ink : '#111827';
        return `<path d="M6.4 -1.0 C9.6 -2.4 12.0 -0.4 11.6 2.8 C10.8 5.0 8.4 4.6 6.8 2.6 Z" fill="${fur}" stroke="${stroke}" stroke-width="1.1" stroke-linejoin="round"/>`
          + `<path d="M-6.4 -3.4 L-5.2 -9.2 L-2.4 -5.4 L0.0 -8.8 L1.2 -4.2 C3.8 -3.6 6.4 -2.8 7.6 -0.6 C8.4 1.2 7.6 3.4 6.0 4.0 L7.6 9.6 L5.2 9.6 L3.6 4.0 L-1.6 3.8 L-2.0 9.6 L-4.4 9.6 L-4.6 3.4 C-6.2 3.0 -7.0 1.8 -7.2 0.6 L-11.6 -0.2 C-12.2 -0.6 -12.0 -1.6 -11.4 -2.0 L-7.2 -3.4 Z" fill="${fur}" stroke="${stroke}" stroke-width="1.1" stroke-linejoin="round"/>`
          + `<path d="M-6.2 0.8 C-5.4 2.6 -2.8 3.2 2.8 3.0 C4.6 2.8 5.4 2.0 4.8 1.0 C2.0 1.4 -2.2 1.2 -5.4 -0.2 Z" fill="${muzzle}"/>`
          + `<circle cx="-11.4" cy="-1.1" r="1.0" fill="${nose}"/>`
          + `<path d="M-7.2 -2.8 L-4.6 -3.6 L-5.4 -1.6 Z" fill="${eye}"/>`;
      })());
  const cls = styleMode === 'board'
    ? ` class="sw-icon sw-${isSheep ? 'sheep' : 'wolf'}${bad ? ' bad' : ''}"`
    : (styleMode === 'print' ? ` class="inout-print-icon inout-print-${isSheep ? 'sheep' : 'wolf'}"` : '');
  return `<g${cls} transform="translate(${cx},${cy}) scale(${scale})">${body}</g>`;
}

/** True iff edge `x` borders at least one IN/OUT clue square. */
export function isInoutEdge(P, x) {
  return Boolean(P.hasInout && P.inoutEdgeMask && P.inoutEdgeMask[x]);
}

/** Compile IN/OUT face clues onto compiled board `P`. Only void-backed interior holes (e.g. 2x2 or 3x3 squares) whose faces share one side merge into a single room; adjacent 1x1 clues stay separate. */
export function compileInout(P, raw) {
  const fr = P.rows - 1, fc = P.cols - 1, F = fr * fc;
  const cols = P.cols;
  const inoutAt = new Int16Array(F).fill(-1);
  const inoutSide = new Int8Array(F); // 0 none, 1 'I', 2 'O'
  const inoutEdgeMask = new Uint8Array(P.numEdges);
  const inoutVoidMask = new Uint8Array(P.N);
  const inoutGroupOf = new Int16Array(F).fill(-1);
  const list = [];
  let impossible = false;

  const rawList = Array.isArray(raw.inout) ? raw.inout : [];
  const fe = P.faceEdges;
  const faceExt = P.faceExterior;

  for (let k = 0; k < rawList.length; k++) {
    const item = rawList[k];
    const r = item.r, c = item.c, side = item.side;
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= fr || c < 0 || c >= fc) {
      throw new Error(`IN/OUT clue out of bounds at ${r},${c}`);
    }
    if (side !== 'I' && side !== 'O') {
      throw new Error(`unknown IN/OUT side "${side}" at ${r},${c}`);
    }
    const f = r * fc + c;
    const code = side === 'I' ? 1 : 2;
    if (inoutAt[f] >= 0) {
      if (inoutSide[f] !== code) impossible = true;
      continue;
    }
    if (faceExt && faceExt[f]) {
      if (side === 'I') impossible = true;
      continue;
    }
    const idx = list.length;
    inoutAt[f] = idx;
    inoutSide[f] = code;
    list.push({ r, c, f, side });
    const f4 = f * 4;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x >= 0) inoutEdgeMask[x] = 1;
    }
  }

  // Build visual label groups:
  // 1) Void-backed interior holes whose faces all share one IN/OUT side become one merged room (e.g. 2x2 or 3x3 square).
  // 2) Every other labeled face remains its own 1x1 square (never auto-merged with adjacent 1x1 faces).
  const groups = [];
  if (P.hasVoids && P.holeList && list.length > 0) {
    for (let hi = 0; hi < P.holeList.length; hi++) {
      const grp = P.holeList[hi];
      if (!grp.length) continue;
      const s0 = inoutSide[grp[0]];
      if (!s0) continue;
      let allSame = true;
      for (let i = 1; i < grp.length; i++) {
        if (inoutSide[grp[i]] !== s0) { allSame = false; break; }
      }
      if (!allSame) continue;
      const gid = groups.length;
      const side = s0 === 1 ? 'I' : 'O';
      const faces = grp.slice();
      const indices = [];
      let minR = fr, maxR = -1, minC = fc, maxC = -1;
      let sumR = 0, sumC = 0;
      for (let i = 0; i < faces.length; i++) {
        const f = faces[i];
        inoutGroupOf[f] = gid;
        indices.push(inoutAt[f]);
        const r = (f / fc) | 0, c = f % fc;
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
        sumR += r + 0.5;
        sumC += c + 0.5;
      }
      // Mark every interior void vertex enclosed by faces of this merged room
      for (let vr = Math.max(1, minR + 1); vr <= Math.min(P.rows - 2, maxR); vr++) {
        for (let vc = Math.max(1, minC + 1); vc <= Math.min(cols - 2, maxC); vc++) {
          const u = vr * cols + vc;
          if (!P.isVoid[u]) continue;
          if (inoutGroupOf[(vr - 1) * fc + (vc - 1)] === gid
            && inoutGroupOf[(vr - 1) * fc + vc] === gid
            && inoutGroupOf[vr * fc + (vc - 1)] === gid
            && inoutGroupOf[vr * fc + vc] === gid) {
            inoutVoidMask[u] = 1;
          }
        }
      }
      const isRect = faces.length === (maxR - minR + 1) * (maxC - minC + 1);
      const cx = isRect ? (minC + maxC + 1) / 2 : sumC / faces.length;
      const cy = isRect ? (minR + maxR + 1) / 2 : sumR / faces.length;
      groups.push({ id: gid, side, faces, indices, cx, cy });
    }
  }
  for (let k = 0; k < list.length; k++) {
    const io = list[k];
    if (inoutGroupOf[io.f] >= 0) continue;
    const gid = groups.length;
    inoutGroupOf[io.f] = gid;
    groups.push({ id: gid, side: io.side, faces: [io.f], indices: [k], cx: io.c + 0.5, cy: io.r + 0.5 });
  }

  P.inout = list;
  P.hasInout = list.length > 0;
  P.inoutAt = inoutAt;
  P.inoutSide = inoutSide;
  P.inoutEdgeMask = inoutEdgeMask;
  P.inoutVoidMask = inoutVoidMask;
  P.inoutGroups = groups;
  P.inoutGroupOf = inoutGroupOf;
  P.inoutImpossible = impossible;
}

function serializeInout(p, parts) {
  if (!p.inout || !p.inout.length) return;
  for (let k = 0; k < p.inout.length; k++) {
    const io = p.inout[k];
    parts.push(`${io.r}:${io.c}:F${io.side}`);
  }
}

function parseInoutToken(r, c, tag, out) {
  if (tag === 'FI' || tag === 'FO') {
    out.inout.push({ r, c, side: tag[1] });
    return true;
  }
  return false;
}

function symmetryInout(p, swap, flipR, flipC) {
  if (!p.inout || !p.inout.length) return '';
  const fr = p.rows - 1, fc = p.cols - 1;
  const fR = swap ? fc : fr, fC = swap ? fr : fc;
  const items = p.inout.map((io) => {
    let r = io.r, c = io.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = fR - 1 - r;
    if (flipC) c = fC - 1 - c;
    return [r * fC + c, `${r}:${c}:F${io.side}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
  return '|IO:' + items;
}

function rotateInoutCW(p) {
  if (!p.inout || !p.inout.length) return [];
  const fr = p.rows - 1;
  return p.inout.map((io) => ({ r: io.c, c: fr - 1 - io.r, side: io.side }));
}

/** Return index of first violated IN/OUT clue on a complete loop `e`, or -1 if all satisfied. */
export function firstUnsatisfiedInout(P, e, closingEdge = -1) {
  if (!P.hasInout) return -1;
  const side = computeClosedLoopParity(P, e, closingEdge);
  if (!side) return 0;
  const list = P.inout;
  for (let k = 0; k < list.length; k++) {
    const io = list[k];
    const want = io.side === 'I' ? 1 : 0;
    if (side[io.f] !== want) return k;
  }
  return -1;
}

function isInoutSatisfied(P, e) {
  return !P.hasInout || firstUnsatisfiedInout(P, e, -1) < 0;
}

export function firstUnsatisfiedInoutOnClose(P, st, closingEdge) {
  if (!P.hasInout) return -1;
  return firstUnsatisfiedInout(P, st.e, closingEdge);
}

/**
 * Exact signed union-find parity propagation for IN/OUT dual-face clues.
 * Links EXT <-> every IN/OUT clue and every known E_ON/E_OFF edge, forcing any undecided edge
 * whose flanking faces are in the same parity component. Returns false on parity contradiction.
 */
export function propagateInoutParity(P, st, setEdge) {
  if (!P.hasInout) return true;
  if (P.inoutImpossible) return false;
  const { ex, fa, fb, n, F, EXT } = getDualEdges(P);
  ioDsu.reset(F + 1);

  const list = P.inout;
  for (let k = 0; k < list.length; k++) {
    const io = list[k];
    if (!ioDsu.link(EXT, canonFaceOf(P, io.f), io.side === 'I' ? 1 : 0)) return false;
  }

  if (ioUnk.length < n) ioUnk = new Int32Array(n);
  const e = st.e;
  const nUnk = linkKnownDualEdges(P, e, ioDsu, ioUnk);
  if (nUnk < 0) return false;

  const diff = ioDsu.diff;
  for (let i = 0; i < nUnk; i++) {
    const idx = ioUnk[i];
    const x = ex[idx];
    if (e[x] !== E_UNKNOWN) continue;
    const fA = fa[idx], fB = fb[idx];
    if (ioDsu.find(fA) === ioDsu.find(fB)) {
      const want = (diff[fA] ^ diff[fB]) ? E_ON : E_OFF;
      if (!setEdge(x, want)) return false;
    }
  }
  return true;
}

/**
 * Live error highlights for IN/OUT clues from player marks alone (zero false positives).
 * Flags a clue `'bad'` only when:
 *  1) Player marks (`1` = line, `2` = X) put the square in a consistent parity component that
 *     contradicts its required side (relative to EXT if anchored, or relative to another clue in
 *     the same floating component), OR
 *  2) The player has drawn a single closed loop that places an IN square outside or OUT inside.
 */
export function inoutStates(P, marks, { checkClosedLoop = true } = {}) {
  if (!P.hasInout) return [];
  const list = P.inout;
  const K = list.length;
  const states = new Array(K).fill('');
  const me = marks.edges; // 0 empty, 1 line, 2 cross

  const { compId, compCol, compBad, extCid, extColor } = solveLiveParity(P, me);
  const compNeeds = new Map();
  for (let k = 0; k < K; k++) {
    const io = list[k];
    const f = canonFaceOf(P, io.f);
    const cid = compId[f];
    if (compBad[cid]) continue;
    const want = io.side === 'I' ? 1 : 0;
    if (cid === extCid) {
      if ((compCol[f] ^ extColor) !== want) states[k] = 'bad';
    } else {
      const need = (compCol[f] ^ want) ? 2 : 1;
      compNeeds.set(cid, (compNeeds.get(cid) || 0) | need);
    }
  }
  for (let k = 0; k < K; k++) {
    if (states[k] === 'bad') continue;
    const f = canonFaceOf(P, list[k].f);
    const cid = compId[f];
    if (cid !== extCid && !compBad[cid] && compNeeds.get(cid) === 3) {
      states[k] = 'bad';
    }
  }

  if (checkClosedLoop && isClosedLoopMarks(P, me)) {
    const side = computeClosedLoopParity(P, me, -1);
    if (side) {
      for (let k = 0; k < K; k++) {
        const io = list[k];
        const want = io.side === 'I' ? 1 : 0;
        if (side[io.f] !== want) states[k] = 'bad';
      }
    }
  }

  return states;
}

/** Auto-X helper: cross out outer border edges of OUT squares and shared edges between adjacent same-side squares. */
function autoXInout(P, w, add) {
  if (!P.hasInout) return;
  const fr = P.rows - 1, fc = P.cols - 1;
  const fe = P.faceEdges;
  const faceExt = P.faceExterior;
  const list = P.inout;
  for (let k = 0; k < list.length; k++) {
    const io = list[k];
    const f4 = io.f * 4;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x < 0 || w[x] === 1) continue;
      const nr = io.r + DR[d], nc = io.c + DC[d];
      const isExt = nr < 0 || nr >= fr || nc < 0 || nc >= fc || (faceExt && faceExt[nr * fc + nc]);
      if (isExt) {
        if (io.side === 'O') add(x);
      } else {
        const nf = nr * fc + nc;
        const ni = P.inoutAt[nf];
        if (ni >= 0 && list[ni].side === io.side) add(x);
      }
    }
  }
}

/**
 * Iterate every border/adjacent IN/OUT edge constraint.
 * Calls `cb(x, want, info)` and stops early if `cb` returns a truthy value (returning that value).
 */
export function scanInoutRelations(P, cb) {
  const fr = P.rows - 1, fc = P.cols - 1;
  const fe = P.faceEdges;
  const faceExt = P.faceExterior;
  const list = P.inout;
  for (let k = 0; k < list.length; k++) {
    const io = list[k];
    const f4 = io.f * 4;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x < 0) continue;
      const nr = io.r + DR[d], nc = io.c + DC[d];
      const isExt = nr < 0 || nr >= fr || nc < 0 || nc >= fc || (faceExt && faceExt[nr * fc + nc]);
      if (isExt) {
        const val = io.side === 'I' ? E_ON : E_OFF;
        const res = cb(x, val, { mode: 'border', edge: x, face: io.f, side: io.side, val });
        if (res) return res;
      } else {
        const nf = nr * fc + nc;
        if (nf < io.f) continue; // visit each adjacent pair once
        const ni = P.inoutAt[nf];
        if (ni < 0) continue;
        const io2 = list[ni];
        const val = io.side === io2.side ? E_OFF : E_ON;
        const res = cb(x, val, { mode: 'adj', edge: x, face: io.f, face2: nf, side: io.side, side2: io2.side, val });
        if (res) return res;
      }
    }
  }
  return null;
}

export const inoutVariant = {
  id: 'inout',
  name: 'Inside / Outside',
  field: 'inout',
  ruleFlag: 'inoutOnly',
  closeInfoKey: 'inoutIdx',
  active: (P) => Boolean(P && P.hasInout),
  stateKey: 'inoutState',
  helpCardId: 'help-card-inout',
  helpCardIds: ['help-card-inout', 'help-card-sheep'],
  helpCardsFor: (P) => {
    const on = Boolean(P && P.hasInout);
    const sw = isSheepWolvesMode(P);
    return { 'help-card-inout': on && !sw, 'help-card-sheep': on && sw };
  },
  helpClause: 'keeping every <b>IN</b> square inside the loop and every <b>OUT</b> square outside',
  helpClauseFor: (P) => (isSheepWolvesMode(P)
    ? 'keeping every <b>sheep</b> inside the loop and every <b>wolf</b> outside'
    : 'keeping every <b>IN</b> square inside the loop and every <b>OUT</b> square outside'),
  guideAnchor: '#variant-full',
  hintClueLabel: null,
  hasHintClue: null,
  docSection: {
    id: 'variant-inout',
    title: 'Uchisoto (Inside / Outside)',
    icon: '◐',
    summaryMd: 'Squares marked **IN** must lie strictly **Inside** the single closed loop, and squares marked **OUT** must lie strictly **Outside**. Every labeled square automatically anchors Inside/Outside shading (`faceShade`).',
    summaryHtml: 'Squares marked <b>IN</b> must lie strictly <b>Inside</b> the single closed loop, and squares marked <b>OUT</b> must lie strictly <b>Outside</b>. Every labeled square automatically anchors Inside/Outside shading (<a href="#faceShade"><code>faceShade</code></a>).',
  },
  compile: compileInout,
  serialize: serializeInout,
  parseToken: parseInoutToken,
  symmetry: symmetryInout,
  rotateCW: rotateInoutCW,
  isSatisfied: isInoutSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedInoutOnClose,
  propagateParity: propagateInoutParity,
  clueStates: inoutStates,
  autoX: autoXInout,
  autoXIterative: false,
  shadeAnchors: (P) => {
    if (!P.hasInout) return [];
    const out = [];
    for (let k = 0; k < P.inout.length; k++) {
      const io = P.inout[k];
      out.push({ face: io.f, side: io.side === 'I' ? 1 : 2 });
    }
    return out;
  },
  preservesSymmetry(P, def) {
    const fr = P.rows - 1, fc = P.cols - 1;
    for (let r = 0; r < fr; r++) {
      for (let c = 0; c < fc; c++) {
        const [r2, c2] = def.map(r, c, fr, fc);
        if (P.inoutSide[r * fc + c] !== P.inoutSide[r2 * fc + c2]) return false;
      }
    }
    return true;
  },
  auditLabel: 'IN/OUT squares',
  auditSeed: 78901,
  auditCompiled(P) {
    return P.inoutImpossible ? 'impossible IN/OUT clue overlap or void' : null;
  },
  badKeyPrefix: 'io',
  renderLayer: 'face',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const x0 = vx(0), y0 = vy(0);
    const swMode = isSheepWolvesMode(P);
    for (let gi = 0; gi < P.inoutGroups.length; gi++) {
      const grp = P.inoutGroups[gi];
      const scale = grp.faces.length >= 2 ? 1.12 : 1;
      const cx = x0 + grp.cx * S, cy = y0 + grp.cy * S;
      let bad = false;
      for (let i = 0; i < grp.indices.length; i++) {
        const k = grp.indices[i];
        if (states[k] === 'bad' && show.has(`io${k}`)) { bad = true; break; }
      }
      if (swMode) {
        g += renderSheepWolfSvg(grp.side, { cx, cy, scale: (S * 0.78 * scale) / 26, bad, styleMode: 'board' });
        continue;
      }
      const wIn = S * 0.50 * scale, wOut = S * 0.62 * scale, h = S * 0.36 * scale, rx = S * 0.10 * scale, fs = S * 0.24 * scale;
      const bw = grp.side === 'I' ? wIn : wOut;
      const st = bad ? ' bad' : '';
      const label = grp.side === 'I' ? 'IN' : 'OUT';
      g += `<rect class="inout-badge-${grp.side}${st}" x="${cx - bw / 2}" y="${cy - h / 2}" width="${bw}" height="${h}" rx="${rx}"/>`;
      g += `<text class="inout-text-${grp.side}${st}" x="${cx}" y="${cy}" font-size="${fs}">${label}</text>`;
    }
    return g;
  },
  occupiesVoidCell: (P, u) => Boolean(P.hasInout && P.inoutVoidMask[u]),
  renderPrint(P, { INK }) {
    let g = '';
    const swMode = isSheepWolvesMode(P);
    for (const grp of P.inoutGroups) {
      const isIn = grp.side === 'I';
      const scale = grp.faces.length >= 2 ? 1.14 : 1;
      if (swMode) {
        g += renderSheepWolfSvg(grp.side, { cx: grp.cx, cy: grp.cy, scale: (0.78 * scale) / 26, styleMode: 'print', ink: INK });
        continue;
      }
      const bw = (isIn ? 0.50 : 0.64) * scale, bh = 0.36 * scale;
      const fill = isIn ? INK : '#fff';
      const textFill = isIn ? '#fff' : INK;
      g += `<rect class="inout-print-badge" x="${grp.cx - bw / 2}" y="${grp.cy - bh / 2}" width="${bw}" height="${bh}" rx="${0.10 * scale}" fill="${fill}" stroke="${INK}" stroke-width="0.045"/>`;
      g += `<text class="inout-print-text" x="${grp.cx}" y="${grp.cy}" font-size="${0.24 * scale}" font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="${textFill}">${isIn ? 'IN' : 'OUT'}</text>`;
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const x0 = vx(0), y0 = vy(0);
    const swMode = isSheepWolvesMode(P);
    for (const grp of P.inoutGroups) {
      const isIn = grp.side === 'I';
      const scale = grp.faces.length >= 2 ? 1.12 : 1;
      const cx = x0 + grp.cx * S, cy = y0 + grp.cy * S;
      if (swMode) {
        g += renderSheepWolfSvg(grp.side, { cx, cy, scale: (S * 0.78 * scale) / 26, styleMode: 'doc' });
        continue;
      }
      const bw = S * (isIn ? 0.50 : 0.62) * scale, h = S * 0.36 * scale, rx = S * 0.10 * scale, fs = S * 0.24 * scale;
      const fill = isIn ? '#3d6399' : '#f7f3eb';
      const stroke = isIn ? '#24426b' : '#7c6f60';
      const textFill = isIn ? '#fff' : '#4a4035';
      g += `<rect x="${cx - bw / 2}" y="${cy - h / 2}" width="${bw}" height="${h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="1.4"/>`;
      g += `<text x="${cx}" y="${cy}" font-size="${fs}" font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="${textFill}">${isIn ? 'IN' : 'OUT'}</text>`;
    }
    return g;
  },
};
