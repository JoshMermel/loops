// Modified Creek vertex clue module (pure logic, no DOM).
//
// Rules:
//   - Each numbered vertex `(r, c)` has a clue `0..4` (`C0`..`C4`) equal to the number of
//     OUTSIDE grid squares among the squares touching that vertex.
//   - Single-loop constraint forbids diagonal checkerboards at `2` clues (`NW !== SE`, `NE !== SW`),
//     so interior clues correspond cleanly to:
//       0 = all Inside (deg 0), 4 = all Outside (deg 0),
//       1 = concave turn (1 Outside, 3 Inside), 3 = convex turn (3 Outside, 1 Inside),
//       2 = straight-through (2 Outside, 2 Inside).
//
// CSV tokens: `r:c:C0` .. `r:c:C4` (0-based vertex row/col).

import { E_UNKNOWN, E_ON, E_OFF } from '../constants.js';
import {
  canonFaceOf, getDualEdges, createParityDSU, linkKnownDualEdges,
  computeClosedLoopParity, isClosedLoopMarks,
} from '../dual.js';

const ckDsu = createParityDSU();
let ckUnk = new Int32Array(0);

/** Return the up-to-4 non-exterior grid face indices touching vertex `i` in cyclic order (NW, NE, SE, SW). */
function vertexFaces(P, i) {
  const { cols, rows } = P;
  const r = (i / cols) | 0, c = i % cols;
  const fr = rows - 1, fc = cols - 1;
  const faceExt = P.faceExterior;
  const raw = [
    r > 0 && c > 0 ? (r - 1) * fc + (c - 1) : -1,
    r > 0 && c < fc ? (r - 1) * fc + c : -1,
    r < fr && c < fc ? r * fc + c : -1,
    r < fr && c > 0 ? r * fc + (c - 1) : -1,
  ];
  const faces = [];
  for (let d = 0; d < 4; d++) {
    const f = raw[d];
    if (f >= 0 && (!faceExt || !faceExt[f])) faces.push(f);
  }
  return { raw, faces };
}

/** Compile Modified Creek vertex clues onto compiled board `P`. */
export function compileCreek(P, raw) {
  const { N, cols, rows } = P;
  const creekAt = new Int16Array(N).fill(-1);
  const creekVal = new Int8Array(N).fill(-1);
  const creekEdgeMask = new Uint8Array(P.numEdges);
  const list = [];
  let impossible = false;

  const rawList = Array.isArray(raw.creek) ? raw.creek : [];
  for (let k = 0; k < rawList.length; k++) {
    const item = rawList[k];
    const r = item.r, c = item.c, n = item.n;
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= rows || c < 0 || c >= cols) {
      throw new Error(`Creek clue out of bounds at ${r},${c}`);
    }
    if (!Number.isInteger(n) || n < 0 || n > 4) {
      throw new Error(`Creek clue value ${n} out of range at ${r},${c}`);
    }
    const i = r * cols + c;
    if (P.isVoid && P.isVoid[i]) { impossible = true; continue; }
    if (creekAt[i] >= 0) {
      if (creekVal[i] !== n) impossible = true;
      continue;
    }
    const { raw: quad, faces } = vertexFaces(P, i);
    if (n > faces.length) { impossible = true; continue; }
    const idx = list.length;
    creekAt[i] = idx;
    creekVal[i] = n;
    list.push({ r, c, i, n, faces, quad });
    const i4 = i * 4;
    for (let d = 0; d < 4; d++) {
      const x = P.ed[i4 + d];
      if (x >= 0) creekEdgeMask[x] = 1;
    }
  }

  P.creek = list;
  P.creekAt = creekAt;
  P.creekVal = creekVal;
  P.creekEdgeMask = creekEdgeMask;
  P.creekImpossible = impossible;
  P.hasCreek = list.length > 0 || impossible;
}

export function serializeCreek(p, parts) {
  if (!p.creek || !p.creek.length) return;
  for (const ck of p.creek) parts.push(`${ck.r}:${ck.c}:C${ck.n}`);
}

export function parseCreekToken(r, c, tag, target) {
  if (tag.length === 2 && tag[0] === 'C' && tag[1] >= '0' && tag[1] <= '4') {
    target.creek.push({ r, c, n: Number(tag[1]) });
    return true;
  }
  return false;
}

export function symmetryCreek(p, swap, flipR, flipC) {
  if (!p.creek || !p.creek.length) return '';
  const R = swap ? p.cols : p.rows, C = swap ? p.rows : p.cols;
  const items = p.creek.map((ck) => {
    let r = ck.r, c = ck.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    return [r * C + c, `${r}:${c}:C${ck.n}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
  return '|CK:' + items;
}

export function rotateCreekCW(p) {
  if (!p.creek || !p.creek.length) return [];
  return p.creek.map((ck) => ({ r: ck.c, c: p.rows - 1 - ck.r, n: ck.n }));
}

/** Return index of first violated Creek clue on a complete loop `e`, or -1 if all satisfied. */
export function firstUnsatisfiedCreek(P, e, closingEdge = -1) {
  if (!P.hasCreek) return -1;
  if (P.creekImpossible) return 0;
  const side = computeClosedLoopParity(P, e, closingEdge);
  if (!side) return 0;
  const list = P.creek;
  for (let k = 0; k < list.length; k++) {
    const ck = list[k];
    let out = 0;
    for (let j = 0; j < ck.faces.length; j++) {
      if (side[ck.faces[j]] === 0) out++;
    }
    if (out !== ck.n) return k;
  }
  return -1;
}

export function isCreekSatisfied(P, e) {
  return !P.hasCreek || firstUnsatisfiedCreek(P, e, -1) < 0;
}

export function firstUnsatisfiedCreekOnClose(P, st, closingEdge) {
  if (!P.hasCreek) return -1;
  return firstUnsatisfiedCreek(P, st.e, closingEdge);
}

/** Check local vertex-edge compatibility for a 4-face interior Creek clue. Returns false on contradiction. */
function checkCreekVertexEdges(P, st, ck, setEdge) {
  const e = st.e;
  const ed = P.ed;
  const i4 = ck.i * 4;
  const x0 = ed[i4], x1 = ed[i4 + 1], x2 = ed[i4 + 2], x3 = ed[i4 + 3];
  const n = ck.n;
  if (ck.faces.length < 4) {
    if (n === 0 || n === ck.faces.length) {
      // If all adjacent faces are on the same side, edges between them must be OFF;
      // border edges may still carry the loop if exterior differs from n=0.
      if (n === ck.faces.length) {
        // All touching grid faces are Outside -> same as exterior -> all incident edges OFF
        for (let d = 0; d < 4; d++) {
          const x = ed[i4 + d];
          if (x >= 0) {
            if (e[x] === E_ON) return false;
            if (e[x] === E_UNKNOWN && setEdge) setEdge(x, E_OFF);
          }
        }
      }
    }
    return true;
  }
  // 4-face interior vertex
  if (n === 0 || n === 4) {
    for (let d = 0; d < 4; d++) {
      const x = ed[i4 + d];
      if (x < 0) continue;
      if (e[x] === E_ON) return false;
      if (e[x] === E_UNKNOWN && setEdge) setEdge(x, E_OFF);
    }
    return true;
  }
  if (n === 2) {
    // Straight-through: opposite edges must match (x0 === x2, x1 === x3) and x0 !== x1
    const pairs = [[x0, x2, x1, x3], [x1, x3, x0, x2]];
    for (const [a, b, p, q] of pairs) {
      if (a < 0 || b < 0) return false;
      if (e[a] === E_ON) {
        if (e[b] === E_OFF) return false;
        if (e[b] === E_UNKNOWN && setEdge) setEdge(b, E_ON);
        if (p >= 0) { if (e[p] === E_ON) return false; if (e[p] === E_UNKNOWN && setEdge) setEdge(p, E_OFF); }
        if (q >= 0) { if (e[q] === E_ON) return false; if (e[q] === E_UNKNOWN && setEdge) setEdge(q, E_OFF); }
      } else if (e[a] === E_OFF) {
        if (e[b] === E_ON) return false;
        if (e[b] === E_UNKNOWN && setEdge) setEdge(b, E_OFF);
        if (p >= 0) { if (e[p] === E_OFF) return false; if (e[p] === E_UNKNOWN && setEdge) setEdge(p, E_ON); }
        if (q >= 0) { if (e[q] === E_OFF) return false; if (e[q] === E_UNKNOWN && setEdge) setEdge(q, E_ON); }
      }
    }
    return true;
  }
  // n === 1 or n === 3: 90-degree turn (cannot go straight; cannot have opposite pair both OFF)
  if (x0 >= 0 && x2 >= 0) {
    if (e[x0] === E_ON && e[x2] === E_ON) return false;
    if (e[x0] === E_OFF && e[x2] === E_OFF) return false;
    if (e[x0] === E_ON && e[x2] === E_UNKNOWN && setEdge) setEdge(x2, E_OFF);
    if (e[x2] === E_ON && e[x0] === E_UNKNOWN && setEdge) setEdge(x0, E_OFF);
  }
  if (x1 >= 0 && x3 >= 0) {
    if (e[x1] === E_ON && e[x3] === E_ON) return false;
    if (e[x1] === E_OFF && e[x3] === E_OFF) return false;
    if (e[x1] === E_ON && e[x3] === E_UNKNOWN && setEdge) setEdge(x3, E_OFF);
    if (e[x3] === E_ON && e[x1] === E_UNKNOWN && setEdge) setEdge(x1, E_OFF);
  }
  return true;
}

/** Exact signed union-find parity + vertex-edge propagation for Modified Creek clues. */
export function propagateCreekParity(P, st, setEdge) {
  if (!P.hasCreek) return true;
  if (P.creekImpossible) return false;
  const list = P.creek;
  for (let k = 0; k < list.length; k++) {
    if (!checkCreekVertexEdges(P, st, list[k], setEdge)) return false;
  }

  const { ex, fa, fb, n, F, EXT } = getDualEdges(P);
  ckDsu.reset(F + 1);
  if (ckUnk.length < n) ckUnk = new Int32Array(n);
  const e = st.e;
  const nUnk = linkKnownDualEdges(P, e, ckDsu, ckUnk);
  if (nUnk < 0) return false;

  for (let k = 0; k < list.length; k++) {
    const ck = list[k];
    const faces = ck.faces;
    const len = faces.length;
    if (len === 4 && ck.n === 2) {
      if (!ckDsu.link(canonFaceOf(P, faces[0]), canonFaceOf(P, faces[2]), 1)) return false;
      if (!ckDsu.link(canonFaceOf(P, faces[1]), canonFaceOf(P, faces[3]), 1)) return false;
      continue;
    }
    if (ck.n === 0 || ck.n === len) {
      const side = ck.n === 0 ? 1 : 0;
      for (let j = 0; j < len; j++) {
        if (!ckDsu.link(EXT, canonFaceOf(P, faces[j]), side)) return false;
      }
      continue;
    }
    // n === 1 or n === 3 (or border partial)
    let outCnt = 0, inCnt = 0;
    const unk = [];
    for (let j = 0; j < len; j++) {
      const cf = canonFaceOf(P, faces[j]);
      if (ckDsu.find(cf) === ckDsu.find(EXT)) {
        if ((ckDsu.diff[cf] ^ ckDsu.diff[EXT]) === 0) outCnt++;
        else inCnt++;
      } else {
        unk.push(cf);
      }
    }
    if (outCnt > ck.n || inCnt > len - ck.n) return false;
    if (outCnt === ck.n && unk.length) {
      for (let j = 0; j < unk.length; j++) {
        if (!ckDsu.link(EXT, unk[j], 1)) return false;
      }
    } else if (inCnt === len - ck.n && unk.length) {
      for (let j = 0; j < unk.length; j++) {
        if (!ckDsu.link(EXT, unk[j], 0)) return false;
      }
    }
  }

  const diff = ckDsu.diff;
  for (let i = 0; i < nUnk; i++) {
    const idx = ckUnk[i];
    const x = ex[idx];
    if (e[x] !== E_UNKNOWN) continue;
    const fA = fa[idx], fB = fb[idx];
    if (ckDsu.find(fA) === ckDsu.find(fB)) {
      const want = (diff[fA] ^ diff[fB]) ? E_ON : E_OFF;
      if (!setEdge(x, want)) return false;
    }
  }
  return true;
}

/** Live UI clue states (`''`, `'done'`, `'bad'`) for Modified Creek clues (zero false positives). */
export function creekStates(P, marks) {
  if (!P.hasCreek) return [];
  const list = P.creek;
  const K = list.length;
  const states = new Array(K).fill('');
  const me = marks.edges;

  const { F, EXT, n } = getDualEdges(P);
  ckDsu.reset(F + 1);
  if (ckUnk.length < n) ckUnk = new Int32Array(n);
  const nUnk = linkKnownDualEdges(P, me, ckDsu, ckUnk);
  const parityBroken = nUnk < 0;

  const stMock = { e: me };
  for (let k = 0; k < K; k++) {
    const ck = list[k];
    if (!checkCreekVertexEdges(P, stMock, ck, null)) {
      states[k] = 'bad';
      continue;
    }
    if (!parityBroken) {
      const faces = ck.faces;
      const len = faces.length;
      let outCnt = 0, inCnt = 0;
      for (let j = 0; j < len; j++) {
        const cf = canonFaceOf(P, faces[j]);
        if (ckDsu.find(cf) === ckDsu.find(EXT)) {
          if ((ckDsu.diff[cf] ^ ckDsu.diff[EXT]) === 0) outCnt++;
          else inCnt++;
        }
      }
      if (outCnt > ck.n || inCnt > len - ck.n) {
        states[k] = 'bad';
        continue;
      }
      if (len === 4 && ck.n === 2) {
        const c0 = canonFaceOf(P, faces[0]), c2 = canonFaceOf(P, faces[2]);
        const c1 = canonFaceOf(P, faces[1]), c3 = canonFaceOf(P, faces[3]);
        if (ckDsu.find(c0) === ckDsu.find(c2) && (ckDsu.diff[c0] ^ ckDsu.diff[c2]) === 0) {
          states[k] = 'bad';
          continue;
        }
        if (ckDsu.find(c1) === ckDsu.find(c3) && (ckDsu.diff[c1] ^ ckDsu.diff[c3]) === 0) {
          states[k] = 'bad';
          continue;
        }
      }
      if (outCnt + inCnt === len && outCnt === ck.n) {
        states[k] = 'done';
      }
    }
  }

  if (isClosedLoopMarks(P, me)) {
    const side = computeClosedLoopParity(P, me);
    if (side) {
      for (let k = 0; k < K; k++) {
        if (states[k] === 'bad') continue;
        const ck = list[k];
        let out = 0;
        for (let j = 0; j < ck.faces.length; j++) if (side[ck.faces[j]] === 0) out++;
        states[k] = out === ck.n ? 'done' : 'bad';
      }
    }
  }
  return states;
}

/** Auto-X helper for Modified Creek: cross out impossible edges at `0`/`4` and straight/turn contradictions. */
export function autoXCreek(P, w, add) {
  if (!P.hasCreek) return false;
  let changed = false;
  const ed = P.ed;
  const list = P.creek;
  for (let k = 0; k < list.length; k++) {
    const ck = list[k];
    const i4 = ck.i * 4;
    if (ck.faces.length === 4) {
      if (ck.n === 0 || ck.n === 4) {
        for (let d = 0; d < 4; d++) {
          const x = ed[i4 + d];
          if (x >= 0 && w[x] === 0 && add(x)) changed = true;
        }
      } else if (ck.n === 2) {
        const x0 = ed[i4], x1 = ed[i4 + 1], x2 = ed[i4 + 2], x3 = ed[i4 + 3];
        if ((x0 >= 0 && w[x0] === E_ON) || (x2 >= 0 && w[x2] === E_ON)) {
          if (x1 >= 0 && w[x1] === 0 && add(x1)) changed = true;
          if (x3 >= 0 && w[x3] === 0 && add(x3)) changed = true;
        }
        if ((x1 >= 0 && w[x1] === E_ON) || (x3 >= 0 && w[x3] === E_ON)) {
          if (x0 >= 0 && w[x0] === 0 && add(x0)) changed = true;
          if (x2 >= 0 && w[x2] === 0 && add(x2)) changed = true;
        }
      } else if (ck.n === 1 || ck.n === 3) {
        const x0 = ed[i4], x1 = ed[i4 + 1], x2 = ed[i4 + 2], x3 = ed[i4 + 3];
        if (x0 >= 0 && w[x0] === E_ON && x2 >= 0 && w[x2] === 0 && add(x2)) changed = true;
        if (x2 >= 0 && w[x2] === E_ON && x0 >= 0 && w[x0] === 0 && add(x0)) changed = true;
        if (x1 >= 0 && w[x1] === E_ON && x3 >= 0 && w[x3] === 0 && add(x3)) changed = true;
        if (x3 >= 0 && w[x3] === E_ON && x1 >= 0 && w[x1] === 0 && add(x1)) changed = true;
      }
    } else if (ck.n === ck.faces.length) {
      for (let d = 0; d < 4; d++) {
        const x = ed[i4 + d];
        if (x >= 0 && w[x] === 0 && add(x)) changed = true;
      }
    }
  }
  return changed;
}

/** Face-parity hook for `js/faceparity.js`: inject Creek face constraints into `dual.js` / `faceparity.js` DSU. */
export function applyCreekFaceParity(P, dsu, EXT) {
  if (!P.hasCreek || P.creekImpossible) return true;
  const list = P.creek;
  for (let k = 0; k < list.length; k++) {
    const ck = list[k];
    const faces = ck.faces;
    const len = faces.length;
    if (len === 4 && ck.n === 2) {
      if (!dsu.link(canonFaceOf(P, faces[0]), canonFaceOf(P, faces[2]), 1)) return false;
      if (!dsu.link(canonFaceOf(P, faces[1]), canonFaceOf(P, faces[3]), 1)) return false;
    } else if (ck.n === 0 || ck.n === len) {
      const side = ck.n === 0 ? 1 : 0;
      for (let j = 0; j < len; j++) {
        if (!dsu.link(EXT, canonFaceOf(P, faces[j]), side)) return false;
      }
    }
  }
  return true;
}

/** Beginner human rule: `0`/`4` forced unvisited edges, or `n=1/3` forced edges when touching faces are known. */
export function findCreekCount(P, st) {
  if (!P.hasCreek) return [];
  const out = [];
  const e = st.e;
  const ed = P.ed;
  const { F, EXT, n } = getDualEdges(P);
  ckDsu.reset(F + 1);
  if (ckUnk.length < n) ckUnk = new Int32Array(n);
  if (linkKnownDualEdges(P, e, ckDsu, ckUnk) < 0) return [];

  for (let k = 0; k < P.creek.length; k++) {
    const ck = P.creek[k];
    const i4 = ck.i * 4;
    if ((ck.faces.length === 4 && (ck.n === 0 || ck.n === 4)) || ck.n === ck.faces.length) {
      const sets = [];
      for (let d = 0; d < 4; d++) {
        const x = ed[i4 + d];
        if (x >= 0 && e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
      }
      if (sets.length) out.push({ sets, info: { ckIdx: k, i: ck.i, n: ck.n, mode: 'deg0' } });
      continue;
    }
    // Check if known face sides saturate Outside or Inside count, forcing remaining edges around vertex `ck.i`
    const faces = ck.faces;
    const len = faces.length;
    const sides = new Int8Array(len); // 0=unk, 1=in, 2=out
    let outCnt = 0, inCnt = 0;
    for (let j = 0; j < len; j++) {
      const cf = canonFaceOf(P, faces[j]);
      if (ckDsu.find(cf) === ckDsu.find(EXT)) {
        const isOut = (ckDsu.diff[cf] ^ ckDsu.diff[EXT]) === 0;
        sides[j] = isOut ? 2 : 1;
        if (isOut) outCnt++;
        else inCnt++;
      }
    }
    if (outCnt === ck.n || inCnt === len - ck.n) {
      const fillSide = outCnt === ck.n ? 1 : 2;
      for (let j = 0; j < len; j++) if (sides[j] === 0) sides[j] = fillSide;
      if (len === 4) {
        // Edges separating opposite sides must be E_ON, same sides must be E_OFF
        // quad: [NW(0), NE(1), SE(2), SW(3)]; ed: [N(0), E(1), S(2), W(3)]
        const sets = [];
        for (let d = 0; d < 4; d++) {
          const x = ed[i4 + d];
          if (x < 0 || e[x] !== E_UNKNOWN) continue;
          const sA = sides[d], sB = sides[(d + 1) & 3];
          sets.push(['e', x, sA !== sB ? E_ON : E_OFF]);
        }
        if (sets.length) out.push({ sets, info: { ckIdx: k, i: ck.i, n: ck.n, mode: 'faces' } });
      }
    }
  }
  return out;
}

/** Beginner human rule: interior `2` goes straight, interior `1`/`3` turns 90 degrees. */
export function findCreekShape(P, st) {
  if (!P.hasCreek) return [];
  const out = [];
  const e = st.e;
  const ed = P.ed;
  for (let k = 0; k < P.creek.length; k++) {
    const ck = P.creek[k];
    if (ck.faces.length !== 4) continue;
    const i4 = ck.i * 4;
    const x0 = ed[i4], x1 = ed[i4 + 1], x2 = ed[i4 + 2], x3 = ed[i4 + 3];
    if (ck.n === 2) {
      const sets = [];
      const pairs = [[x0, x2, x1, x3], [x1, x3, x0, x2]];
      for (const [a, b, p, q] of pairs) {
        if (e[a] === E_ON) {
          if (e[b] === E_UNKNOWN) sets.push(['e', b, E_ON]);
          if (e[p] === E_UNKNOWN) sets.push(['e', p, E_OFF]);
          if (e[q] === E_UNKNOWN) sets.push(['e', q, E_OFF]);
        } else if (e[a] === E_OFF) {
          if (e[b] === E_UNKNOWN) sets.push(['e', b, E_OFF]);
          if (e[p] === E_UNKNOWN) sets.push(['e', p, E_ON]);
          if (e[q] === E_UNKNOWN) sets.push(['e', q, E_ON]);
        }
      }
      if (sets.length) out.push({ sets, info: { ckIdx: k, i: ck.i, n: 2, mode: 'straight' } });
    } else if (ck.n === 1 || ck.n === 3) {
      const sets = [];
      if (e[x0] === E_ON && e[x2] === E_UNKNOWN) sets.push(['e', x2, E_OFF]);
      if (e[x2] === E_ON && e[x0] === E_UNKNOWN) sets.push(['e', x0, E_OFF]);
      if (e[x1] === E_ON && e[x3] === E_UNKNOWN) sets.push(['e', x3, E_OFF]);
      if (e[x3] === E_ON && e[x1] === E_UNKNOWN) sets.push(['e', x1, E_OFF]);
      if (sets.length) out.push({ sets, info: { ckIdx: k, i: ck.i, n: ck.n, mode: 'turn' } });
    }
  }
  return out;
}

/** Medium human rule: `2` clues force opposite diagonal faces to opposite sides, pinning straight orientation. */
export function findCreekCornerParity(P, st) {
  if (!P.hasCreek) return [];
  const out = [];
  const e = st.e;
  const ed = P.ed;
  const { F, EXT, n } = getDualEdges(P);
  ckDsu.reset(F + 1);
  if (ckUnk.length < n) ckUnk = new Int32Array(n);
  if (linkKnownDualEdges(P, e, ckDsu, ckUnk) < 0) return [];

  for (let k = 0; k < P.creek.length; k++) {
    const ck = P.creek[k];
    if (ck.faces.length !== 4 || ck.n !== 2) continue;
    const faces = ck.faces;
    const c = faces.map((f) => canonFaceOf(P, f));
    // Check if opposite faces are forced opposite and link through known parity
    for (let d = 0; d < 2; d++) {
      const cA = c[d], cB = c[d + 2];
      // If cA and c(d+1) are in same parity component, edge between them is determined!
      const cAdj = c[(d + 1) & 3];
      if (ckDsu.find(cA) === ckDsu.find(cAdj)) {
        const same = (ckDsu.diff[cA] ^ ckDsu.diff[cAdj]) === 0;
        const x = ed[ck.i * 4 + d];
        if (x >= 0 && e[x] === E_UNKNOWN) {
          out.push({ sets: [['e', x, same ? E_OFF : E_ON]], info: { ckIdx: k, i: ck.i, n: 2, mode: 'diag' } });
          break;
        }
      }
      // If cA is known and cB is same parity as another neighbor of ck, resolve
      if (ckDsu.find(cA) === ckDsu.find(EXT) && ckDsu.find(cB) !== ckDsu.find(EXT)) {
        // cB must be opposite of cA; check if cB shares parity with cAdj or c(d+3)
        for (const oppIdx of [(d + 1) & 3, (d + 3) & 3]) {
          const cO = c[oppIdx];
          if (ckDsu.find(cB) === ckDsu.find(cO)) {
            const x = ed[ck.i * 4 + (oppIdx === ((d + 1) & 3) ? d : (d + 3) & 3)];
            if (x >= 0 && e[x] === E_UNKNOWN) {
              const same = (ckDsu.diff[cB] ^ ckDsu.diff[cO]) === 0;
              out.push({ sets: [['e', x, same ? E_OFF : E_ON]], info: { ckIdx: k, i: ck.i, n: 2, mode: 'diag' } });
            }
          }
        }
      }
    }
  }
  return out;
}

/** Hard human rule: adjacent Creek clues sharing 2 faces constrain non-shared faces by difference `|n1 - n2|`. */
export function findCreekPair(P, st) {
  if (!P.hasCreek || P.creek.length < 2) return [];
  const out = [];
  const e = st.e;
  const ed = P.ed;
  const list = P.creek;

  for (let k = 0; k < list.length; k++) {
    const a = list[k];
    if (a.faces.length !== 4) continue;
    // Check East neighbor (r, c+1) and South neighbor (r+1, c)
    const dirs = [
      { dr: 0, dc: 1, aNon: [0, 3], bNon: [1, 2], aEdges: [3], bEdges: [1] }, // East: a's NW/SW vs b's NE/SE
      { dr: 1, dc: 0, aNon: [0, 1], bNon: [2, 3], aEdges: [0], bEdges: [2] }, // South: a's NW/NE vs b's SE/SW
    ];
    for (const dir of dirs) {
      const nr = a.r + dir.dr, nc = a.c + dir.dc;
      if (nr >= P.rows || nc >= P.cols) continue;
      const bi = P.creekAt[nr * P.cols + nc];
      if (bi < 0) continue;
      const b = list[bi];
      if (b.faces.length !== 4) continue;
      const diff = a.n - b.n;
      if (diff === 2) {
        // a's 2 non-shared faces MUST both be Outside (edge between them OFF), b's 2 non-shared faces MUST both be Inside (edge between them OFF)
        const sets = [];
        const exA = ed[a.i * 4 + dir.aEdges[0]];
        const exB = ed[b.i * 4 + dir.bEdges[0]];
        if (exA >= 0 && e[exA] === E_UNKNOWN) sets.push(['e', exA, E_OFF]);
        if (exB >= 0 && e[exB] === E_UNKNOWN) sets.push(['e', exB, E_OFF]);
        if (sets.length) out.push({ sets, info: { ckIdx: k, pairIdx: bi, i: a.i, j: b.i, diff: 2 } });
      } else if (diff === -2) {
        const sets = [];
        const exA = ed[a.i * 4 + dir.aEdges[0]];
        const exB = ed[b.i * 4 + dir.bEdges[0]];
        if (exA >= 0 && e[exA] === E_UNKNOWN) sets.push(['e', exA, E_OFF]);
        if (exB >= 0 && e[exB] === E_UNKNOWN) sets.push(['e', exB, E_OFF]);
        if (sets.length) out.push({ sets, info: { ckIdx: k, pairIdx: bi, i: a.i, j: b.i, diff: -2 } });
      }
    }
  }
  return out;
}

export const CREEK_RULES = [
  { id: 'creekCount', tier: 'Beginner', weight: 4, find: findCreekCount, creekOnly: true, label: 'Creek vertex clue forces touching squares or unvisited vertex' },
  { id: 'creekShape', tier: 'Beginner', weight: 6, find: findCreekShape, creekOnly: true, label: 'Creek 2 goes straight and Creek 1/3 turns 90°' },
  { id: 'creekCornerParity', tier: 'Medium', weight: 14, find: findCreekCornerParity, creekOnly: true, label: 'Creek 2 opposite diagonal squares have opposite Inside/Outside parity' },
  { id: 'creekPair', tier: 'Hard', weight: 28, find: findCreekPair, creekOnly: true, label: 'adjacent Creek clues differing by 2 force their non-shared squares' },
];

export function explainCreekStep(P, { rule, info, targets }, { cellName, describeMarks }) {
  if (!info || info.i === undefined) return null;
  const pos = cellName(P, info.i);
  const marks = describeMarks(P, targets);
  if (rule === 'creekCount') {
    const why = info.mode === 'deg0'
      ? `Creek ${info.n} at ${pos} touches only one side of the loop, so the loop cannot visit ${pos}`
      : `The known Inside/Outside squares around Creek ${info.n} at ${pos} force its remaining touching squares`;
    return {
      nudge: `Check Creek ${info.n} at ${pos}.`,
      text: `${why} — so ${marks}.`,
      faces: { in: [], out: [], clue: [], focus: [info.i] },
    };
  }
  if (rule === 'creekShape') {
    const why = info.n === 2
      ? `Creek 2 at ${pos} must go straight through (no checkerboard)`
      : `Creek ${info.n} at ${pos} must turn 90°, so opposite edges cannot both be on`;
    return {
      nudge: `Check Creek ${info.n} at ${pos}.`,
      text: `${why} — so ${marks}.`,
      faces: { in: [], out: [], clue: [], focus: [info.i] },
    };
  }
  if (rule === 'creekCornerParity') {
    return {
      nudge: `Check diagonal parity around Creek 2 at ${pos}.`,
      text: `Opposite squares around Creek 2 at ${pos} lie on opposite sides of the loop — so ${marks}.`,
      faces: { in: [], out: [], clue: [], focus: [info.i] },
    };
  }
  if (rule === 'creekPair') {
    const pos2 = cellName(P, info.j);
    return {
      nudge: `Compare adjacent Creek clues at ${pos} and ${pos2}.`,
      text: `Adjacent Creek clues at ${pos} and ${pos2} differ by 2, forcing their non-shared squares to match parity — so ${marks}.`,
      faces: { in: [], out: [], clue: [], focus: [info.i, info.j] },
    };
  }
  return null;
}

export function describeCreekChainStep(ruleId, info, { cellName, P }) {
  if (ruleId === 'creekCount' || ruleId === 'creekShape' || ruleId === 'creekCornerParity' || ruleId === 'creekPair') {
    const pos = cellName(P, info.i);
    return `Creek ${info.n ?? ''} at ${pos}`.trim();
  }
  return null;
}

export const creekVariant = {
  id: 'creek',
  name: 'Creek',
  field: 'creek',
  ruleFlag: 'creekOnly',
  closeInfoKey: 'creekIdx',
  active: (P) => Boolean(P && P.hasCreek),
  stateKey: 'creekState',
  helpCardId: 'help-card-creek',
  helpClause: 'matching every Creek vertex number (0–4) to the count of <b>Outside</b> squares touching that vertex',
  guideAnchor: '#variant-creek',
  hintClueLabel: null,
  hasHintClue: null,
  hasVertexClueAt: (P, i) => Boolean(P && P.hasCreek && P.creekAt && P.creekAt[i] >= 0),
  suppressFocusRing: (P, i) => Boolean(P && P.hasCreek && P.creekAt && P.creekAt[i] >= 0),
  docSection: {
    id: 'variant-creek',
    title: 'Modified Creek',
    icon: '🔢',
    summaryMd: 'Each number `(0–4)` on a vertex tells you how many of the squares touching that vertex lie **Outside** the single closed loop. Diagonal checkerboards are impossible for a single loop, so `0`/`4` vertices stay unvisited, `1`/`3` vertices are 90° turns, and `2` vertices go straight through.',
    summaryHtml: 'Each number (<b>0–4</b>) on a vertex tells you how many of the squares touching that vertex lie <b>Outside</b> the single closed loop. Diagonal checkerboards are impossible for a single loop, so <b>0</b>/<b>4</b> vertices stay unvisited, <b>1</b>/<b>3</b> vertices are 90° turns, and <b>2</b> vertices go straight through.',
  },
  compile: compileCreek,
  serialize: serializeCreek,
  parseToken: parseCreekToken,
  symmetry: symmetryCreek,
  rotateCW: rotateCreekCW,
  isSatisfied: isCreekSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedCreekOnClose,
  propagateParity: propagateCreekParity,
  applyFaceParity: applyCreekFaceParity,
  clueStates: creekStates,
  autoX: autoXCreek,
  autoXIterative: false,
  shadeAnchors: (P) => {
    const out = [];
    if (!P.hasCreek) return out;
    for (const ck of P.creek) {
      if (ck.n === 0 || ck.n === ck.faces.length) {
        const side = ck.n === 0 ? 1 : 0;
        for (const f of ck.faces) out.push({ f, side });
      }
    }
    return out;
  },
  rules: CREEK_RULES,
  explain: explainCreekStep,
  describeChainStep: describeCreekChainStep,
  describeCloseTarget(P, info, { cellName }) {
    const ck = info.creekIdx !== undefined && info.creekIdx >= 0 && P.creek ? P.creek[info.creekIdx] : null;
    if (!ck) return null;
    return {
      label: `the Creek ${ck.n} at ${cellName(P, ck.i)}`,
      shortLabel: `Creek ${ck.n} at ${cellName(P, ck.i)}`,
      faces: { in: [], out: [], clue: [], focus: [ck.i], anchored: false },
    };
  },
  describeBroke(P, broke, { cellName }) {
    if (broke.kind === 'creekBroken') {
      return {
        text: `the Creek ${broke.n} at ${cellName(P, broke.i)} can no longer match its Outside square count`,
        cells: [broke.i],
        area: [],
      };
    }
    return null;
  },
  preservesSymmetry(P, def) {
    if (!P.hasCreek) return true;
    for (const ck of P.creek) {
      const [r2, c2] = def.map(ck.r, ck.c, P.rows, P.cols);
      const j = r2 * P.cols + c2;
      if (P.creekVal[j] !== ck.n) return false;
    }
    return true;
  },
  auditLabel: 'Creek vertex clues',
  auditSeed: 67890,
  auditCompiled(P) {
    return P.creekImpossible ? 'invalid Creek clue value or void overlap' : null;
  },
  badKeyPrefix: 'ck',
  renderLayer: 'overlay',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const rBadge = S * 0.23;
    const fs = S * 0.30;
    for (let k = 0; k < P.creek.length; k++) {
      const ck = P.creek[k];
      const cx = vx(ck.c), cy = vy(ck.r);
      const st = states[k] === 'bad' && show.has(`ck${k}`) ? ' bad' : states[k] === 'done' ? ' done' : '';
      g += `<g class="creek-clue${st}">`;
      g += `<circle class="creek-bg" cx="${cx}" cy="${cy}" r="${rBadge}"/>`;
      g += `<text class="creek-num" x="${cx}" y="${cy}" font-size="${fs}" text-anchor="middle" dominant-baseline="central">${ck.n}</text>`;
      g += `</g>`;
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    for (const ck of P.creek) {
      g += `<circle cx="${ck.c}" cy="${ck.r}" r="0.22" fill="#fff" stroke="${INK}" stroke-width="0.035"/>`;
      g += `<text x="${ck.c}" y="${ck.r}" font-size="0.30" font-weight="700" fill="${INK}" text-anchor="middle" dominant-baseline="central">${ck.n}</text>`;
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const rBadge = S * 0.23;
    const fs = S * 0.30;
    for (const ck of P.creek) {
      const cx = vx(ck.c), cy = vy(ck.r);
      g += `<circle cx="${cx}" cy="${cy}" r="${rBadge}" fill="#fff" stroke="#1565c0" stroke-width="1.8"/>`;
      g += `<text x="${cx}" y="${cy}" font-size="${fs}" font-weight="700" fill="#1565c0" text-anchor="middle" dominant-baseline="central">${ck.n}</text>`;
    }
    return g;
  },
};
