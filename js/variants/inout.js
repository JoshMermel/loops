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

const E_UNKNOWN = 0, E_ON = 1, E_OFF = 2;
const DR = [-1, 0, 1, 0];
const DC = [0, 1, 0, -1];

// Reusable scratch buffers for zero-allocation BFS, parity union-find, and live states
let scratchSide = new Int8Array(0);
let scratchQ = new Int32Array(0);
let scratchPar = new Int32Array(0);
let scratchDiff = new Uint8Array(0);
let scratchRank = new Uint8Array(0);
let scratchStack = new Int32Array(0);
let scratchUnk = new Int32Array(0);

// Scratch arrays for live inoutStates CSR adjacency & BFS
let isHead = new Int32Array(0);
let isNext = new Int32Array(0);
let isTo = new Int32Array(0);
let isXor = new Uint8Array(0);
let isCompId = new Int32Array(0);
let isCompCol = new Int8Array(0);
let isCompBad = new Uint8Array(0);
let isQ = new Int32Array(0);

function ensureFaceScratch(F) {
  if (scratchSide.length < F) scratchSide = new Int8Array(F);
  if (scratchQ.length < F) scratchQ = new Int32Array(F);
}

function ensureParScratch(V, nEdges = 0) {
  if (scratchPar.length < V) scratchPar = new Int32Array(V);
  if (scratchDiff.length < V) scratchDiff = new Uint8Array(V);
  if (scratchRank.length < V) scratchRank = new Uint8Array(V);
  if (scratchStack.length < V) scratchStack = new Int32Array(V);
  if (nEdges > 0 && scratchUnk.length < nEdges) scratchUnk = new Int32Array(nEdges);
}

function ensureStateScratch(V, maxDirEdges) {
  if (isHead.length < V) {
    isHead = new Int32Array(V);
    isCompId = new Int32Array(V);
    isCompCol = new Int8Array(V);
    isCompBad = new Uint8Array(V);
    isQ = new Int32Array(V);
  }
  if (isNext.length < maxDirEdges) {
    isNext = new Int32Array(maxDirEdges);
    isTo = new Int32Array(maxDirEdges);
    isXor = new Uint8Array(maxDirEdges);
  }
}

/** True iff edge `x` borders at least one IN/OUT clue square. */
export function isInoutEdge(P, x) {
  return Boolean(P.hasInout && P.inoutEdgeMask && P.inoutEdgeMask[x]);
}

/** Compile IN/OUT face clues onto compiled board `P`, grouping orthogonally adjacent same-side clues into merged rooms. */
export function compileInout(P, raw) {
  const fr = P.rows - 1, fc = P.cols - 1, F = fr * fc;
  const cols = P.cols;
  const inoutAt = new Int16Array(F).fill(-1);
  const inoutSide = new Int8Array(F); // 0 none, 1 'I', 2 'O'
  const inoutEdgeMask = new Uint8Array(P.numEdges);
  const inoutSeamEdge = new Uint8Array(P.numEdges);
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
    if (r < 0 || r >= fr || c < 0 || c >= fc) continue;
    if (side !== 'I' && side !== 'O') continue;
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

  // Detect interior seam edges between two adjacent same-side IN/OUT faces
  let hasInoutSeams = false;
  if (list.length > 0) {
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] < 0) continue;
      const i = x >> 1, r = (i / cols) | 0, c = i % cols;
      let fA = -1, fB = -1;
      if ((x & 1) === 0) {
        if (r > 0 && r < fr) { fA = (r - 1) * fc + c; fB = r * fc + c; }
      } else if (c > 0 && c < fc) {
        fA = r * fc + (c - 1); fB = r * fc + c;
      }
      if (fA >= 0 && fB >= 0 && inoutSide[fA] > 0 && inoutSide[fA] === inoutSide[fB]) {
        inoutSeamEdge[x] = 1;
        hasInoutSeams = true;
      }
    }
  }

  // Detect interior void vertices completely enclosed by 4 same-side IN/OUT faces (2x2, 2x3, ... merged rooms)
  if (P.hasVoids && list.length > 0) {
    for (let r = 1; r < P.rows - 1; r++) {
      for (let c = 1; c < cols - 1; c++) {
        const u = r * cols + c;
        if (!P.isVoid[u]) continue;
        const s0 = inoutSide[(r - 1) * fc + (c - 1)];
        if (s0 > 0
          && inoutSide[(r - 1) * fc + c] === s0
          && inoutSide[r * fc + (c - 1)] === s0
          && inoutSide[r * fc + c] === s0) {
          inoutVoidMask[u] = 1;
        }
      }
    }
  }

  // Group orthogonally connected same-side IN/OUT faces into unified visual rooms
  const groups = [];
  if (list.length > 0) {
    const q = new Int32Array(F);
    for (let k = 0; k < list.length; k++) {
      const f0 = list[k].f;
      if (inoutGroupOf[f0] >= 0) continue;
      const gid = groups.length;
      const code = inoutSide[f0];
      const side = list[k].side;
      let qh = 0, qt = 0;
      inoutGroupOf[f0] = gid;
      q[qt++] = f0;
      const faces = [];
      const indices = [];
      let minR = fr, maxR = -1, minC = fc, maxC = -1;
      let sumR = 0, sumC = 0;
      while (qh < qt) {
        const f = q[qh++];
        faces.push(f);
        indices.push(inoutAt[f]);
        const r = (f / fc) | 0, c = f % fc;
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
        sumR += r + 0.5;
        sumC += c + 0.5;
        for (let d = 0; d < 4; d++) {
          const nr = r + DR[d], nc = c + DC[d];
          if (nr < 0 || nr >= fr || nc < 0 || nc >= fc) continue;
          const nf = nr * fc + nc;
          if (inoutGroupOf[nf] < 0 && inoutSide[nf] === code) {
            inoutGroupOf[nf] = gid;
            q[qt++] = nf;
          }
        }
      }
      // Choose an unobstructed visual center (cx, cy) in grid units
      let cx, cy;
      const isRect = faces.length === (maxR - minR + 1) * (maxC - minC + 1);
      let rectCenterOk = isRect;
      if (rectCenterOk && (maxR - minR) >= 1 && (maxC - minC) >= 1) {
        for (let vr = minR + 1; vr <= maxR && rectCenterOk; vr++) {
          for (let vc = minC + 1; vc <= maxC; vc++) {
            if (!inoutVoidMask[vr * cols + vc]) { rectCenterOk = false; break; }
          }
        }
      }
      if (rectCenterOk) {
        cx = (minC + maxC + 1) / 2;
        cy = (minR + maxR + 1) / 2;
      } else {
        const avgC = sumC / faces.length;
        const avgR = sumR / faces.length;
        let bestScore = Infinity;
        cx = (faces[0] % fc) + 0.5;
        cy = ((faces[0] / fc) | 0) + 0.5;
        const consider = (x, y, bonus) => {
          const sc = (x - avgC) * (x - avgC) + (y - avgR) * (y - avgR) + bonus;
          if (sc < bestScore) { bestScore = sc; cx = x; cy = y; }
        };
        for (let i = 0; i < faces.length; i++) {
          const f = faces[i];
          const r = (f / fc) | 0, c = f % fc;
          consider(c + 0.5, r + 0.5, 0);
          if (c + 1 < fc && inoutGroupOf[f + 1] === gid) consider(c + 1, r + 0.5, -0.02);
          if (r + 1 < fr && inoutGroupOf[f + fc] === gid) consider(c + 0.5, r + 1, -0.02);
          if (r + 1 < fr && c + 1 < fc && inoutVoidMask[(r + 1) * cols + (c + 1)]) {
            consider(c + 1, r + 1, -0.06);
          }
        }
      }
      groups.push({ id: gid, side, faces, indices, cx, cy });
    }
  }

  P.inout = list;
  P.hasInout = list.length > 0;
  P.inoutAt = inoutAt;
  P.inoutSide = inoutSide;
  P.inoutEdgeMask = inoutEdgeMask;
  P.inoutSeamEdge = inoutSeamEdge;
  P.hasInoutSeams = hasInoutSeams;
  P.inoutVoidMask = inoutVoidMask;
  P.inoutGroups = groups;
  P.inoutGroupOf = inoutGroupOf;
  P.inoutImpossible = impossible;
}

export function serializeInout(p, parts) {
  if (!p.inout || !p.inout.length) return;
  for (let k = 0; k < p.inout.length; k++) {
    const io = p.inout[k];
    parts.push(`${io.r}:${io.c}:F${io.side}`);
  }
}

export function parseInoutToken(r, c, tag, out) {
  if (tag === 'FI' || tag === 'FO') {
    out.inout.push({ r, c, side: tag[1] });
    return true;
  }
  return false;
}

export function symmetryInout(p, swap, flipR, flipC) {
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

export function rotateInoutCW(p) {
  if (!p.inout || !p.inout.length) return [];
  const fr = p.rows - 1;
  return p.inout.map((io) => ({ r: io.c, c: fr - 1 - io.r, side: io.side }));
}

/**
 * Compute exact Inside(1) / Outside(0) parity for every dual face given a complete loop `e`
 * (optionally treating `closingEdge` as E_ON and every other E_UNKNOWN as E_OFF).
 * Writes result into `scratchSide[0..F-1]` and returns `scratchSide`.
 */
function computeFaceInside(P, e, closingEdge = -1) {
  const fr = P.rows - 1, fc = P.cols - 1, F = fr * fc;
  ensureFaceScratch(F);
  const side = scratchSide;
  const q = scratchQ;
  for (let f = 0; f < F; f++) side[f] = -1;
  const fe = P.faceEdges;
  const faceExt = P.faceExterior;
  let head = 0, tail = 0;

  // Seed faces adjacent to outer board boundary or exterior void faces
  for (let f = 0; f < F; f++) {
    if (faceExt && faceExt[f]) {
      side[f] = 0;
      q[tail++] = f;
      continue;
    }
    const r = (f / fc) | 0, c = f % fc;
    const f4 = f * 4;
    for (let d = 0; d < 4; d++) {
      const nr = r + DR[d], nc = c + DC[d];
      if (nr >= 0 && nr < fr && nc >= 0 && nc < fc) continue;
      const x = fe[f4 + d];
      const flip = (x >= 0 && (e[x] === E_ON || x === closingEdge)) ? 1 : 0;
      if (side[f] === -1) {
        side[f] = flip;
        q[tail++] = f;
      }
      break;
    }
  }

  while (head < tail) {
    const f = q[head++];
    const sf = side[f];
    const r = (f / fc) | 0, c = f % fc;
    const f4 = f * 4;
    for (let d = 0; d < 4; d++) {
      const nr = r + DR[d], nc = c + DC[d];
      if (nr < 0 || nr >= fr || nc < 0 || nc >= fc) continue;
      const nf = nr * fc + nc;
      if (side[nf] !== -1) continue;
      const x = fe[f4 + d];
      const flip = (x >= 0 && (e[x] === E_ON || x === closingEdge)) ? 1 : 0;
      side[nf] = sf ^ flip;
      q[tail++] = nf;
    }
  }
  return side;
}

/** Return index of first violated IN/OUT clue on a complete loop `e`, or -1 if all satisfied. */
export function firstUnsatisfiedInout(P, e, closingEdge = -1) {
  if (!P.hasInout) return -1;
  const side = computeFaceInside(P, e, closingEdge);
  const list = P.inout;
  for (let k = 0; k < list.length; k++) {
    const io = list[k];
    const want = io.side === 'I' ? 1 : 0;
    if (side[io.f] !== want) return k;
  }
  return -1;
}

export function isInoutSatisfied(P, e) {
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
  const fr = P.rows - 1, fc = P.cols - 1, F = fr * fc, EXT = F, V = F + 1;
  const numEdges = P.numEdges;
  ensureParScratch(V, numEdges);
  const par = scratchPar, diff = scratchDiff, rank = scratchRank, stack = scratchStack, unk = scratchUnk;
  for (let i = 0; i < V; i++) { par[i] = i; diff[i] = 0; rank[i] = 0; }

  const find = (a) => {
    let sp = 0, cur = a;
    while (par[cur] !== cur) { stack[sp++] = cur; cur = par[cur]; }
    let acc = 0;
    while (sp > 0) {
      const node = stack[--sp];
      acc ^= diff[node];
      par[node] = cur;
      diff[node] = acc;
    }
    return cur;
  };
  const link = (a, b, rel) => {
    const ra = find(a), rb = find(b);
    const need = diff[a] ^ diff[b] ^ rel;
    if (ra === rb) return need === 0;
    if (rank[ra] < rank[rb]) {
      par[ra] = rb; diff[ra] = need;
    } else {
      par[rb] = ra; diff[rb] = need;
      if (rank[ra] === rank[rb]) rank[ra]++;
    }
    return true;
  };

  const faceExt = P.faceExterior;
  const canonFace = (f) => (f < 0 || (faceExt && faceExt[f]) ? EXT : f);
  const edgeA = P.edgeA;
  const cols = P.cols;
  const edgeFaceA = (x) => {
    const i = x >> 1, r = (i / cols) | 0, c = i % cols;
    if ((x & 1) === 0) return canonFace(r > 0 ? (r - 1) * fc + c : -1);
    return canonFace(c > 0 ? r * fc + (c - 1) : -1);
  };
  const edgeFaceB = (x) => {
    const i = x >> 1, r = (i / cols) | 0, c = i % cols;
    if ((x & 1) === 0) return canonFace(r < fr ? r * fc + c : -1);
    return canonFace(c < fc ? r * fc + c : -1);
  };

  // Anchor all IN/OUT faces to EXT
  const list = P.inout;
  for (let k = 0; k < list.length; k++) {
    const io = list[k];
    if (!link(EXT, canonFace(io.f), io.side === 'I' ? 1 : 0)) return false;
  }

  // Link all known edges and record undecided edges
  const e = st.e;
  let nUnk = 0;
  for (let x = 0; x < numEdges; x++) {
    if (edgeA[x] < 0) continue;
    const v = e[x];
    if (v === E_UNKNOWN) {
      unk[nUnk++] = x;
    } else {
      const fA = edgeFaceA(x), fB = edgeFaceB(x);
      if (!link(fA, fB, v === E_ON ? 1 : 0)) return false;
    }
  }

  // Force any undecided edge whose two sides are now parity-related
  for (let i = 0; i < nUnk; i++) {
    const x = unk[i];
    if (e[x] !== E_UNKNOWN) continue;
    const fA = edgeFaceA(x), fB = edgeFaceB(x);
    if (find(fA) === find(fB)) {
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
export function inoutStates(P, marks) {
  if (!P.hasInout) return [];
  const list = P.inout;
  const K = list.length;
  const states = new Array(K).fill('');
  const me = marks.edges; // 0 empty, 1 line, 2 cross
  const fr = P.rows - 1, fc = P.cols - 1, F = fr * fc, EXT = F, V = F + 1;
  const cols = P.cols;
  const faceExt = P.faceExterior;
  const canonFace = (f) => (f < 0 || (faceExt && faceExt[f]) ? EXT : f);

  let maxDir = 0;
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] >= 0 && (me[x] === 1 || me[x] === 2)) maxDir += 2;
  }
  ensureStateScratch(V, Math.max(2, maxDir));
  isHead.fill(-1, 0, V);
  isCompId.fill(-1, 0, V);
  isCompCol.fill(-1, 0, V);
  isCompBad.fill(0, 0, V);

  let ep = 0;
  const addDir = (u, v, x) => { isTo[ep] = v; isXor[ep] = x; isNext[ep] = isHead[u]; isHead[u] = ep++; };
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] < 0) continue;
    const mv = me[x];
    if (mv !== 1 && mv !== 2) continue;
    const i = x >> 1, r = (i / cols) | 0, c = i % cols;
    let fA, fB;
    if ((x & 1) === 0) {
      fA = canonFace(r > 0 ? (r - 1) * fc + c : -1);
      fB = canonFace(r < fr ? r * fc + c : -1);
    } else {
      fA = canonFace(c > 0 ? r * fc + (c - 1) : -1);
      fB = canonFace(c < fc ? r * fc + c : -1);
    }
    const xr = mv === 1 ? 1 : 0;
    addDir(fA, fB, xr);
    addDir(fB, fA, xr);
  }

  let compCount = 0;
  // BFS EXT component first so compId 0 is always EXT
  for (let start = EXT; start >= 0; start--) {
    const u0 = start === EXT ? EXT : start;
    if (isCompId[u0] !== -1) continue;
    const cid = compCount++;
    let head = 0, tail = 0;
    isCompId[u0] = cid;
    isCompCol[u0] = 0;
    isQ[tail++] = u0;
    let inconsistent = false;
    while (head < tail) {
      const u = isQ[head++];
      const cu = isCompCol[u];
      for (let ei = isHead[u]; ei !== -1; ei = isNext[ei]) {
        const v = isTo[ei];
        const want = cu ^ isXor[ei];
        if (isCompId[v] === -1) {
          isCompId[v] = cid;
          isCompCol[v] = want;
          isQ[tail++] = v;
        } else if (isCompCol[v] !== want) {
          inconsistent = true;
        }
      }
    }
    if (inconsistent) isCompBad[cid] = 1;
  }

  const extCid = isCompId[EXT];
  // Track per-component agreement for unanchored components (bit 1 = saw need=0, bit 2 = saw need=1)
  const compNeeds = new Uint8Array(compCount);
  for (let k = 0; k < K; k++) {
    const io = list[k];
    const f = canonFace(io.f);
    const cid = isCompId[f];
    if (isCompBad[cid]) continue;
    const want = io.side === 'I' ? 1 : 0;
    if (cid === extCid) {
      if (isCompCol[f] !== want) states[k] = 'bad';
    } else {
      const need = isCompCol[f] ^ want;
      compNeeds[cid] |= (need ? 2 : 1);
    }
  }
  for (let k = 0; k < K; k++) {
    if (states[k] === 'bad') continue;
    const f = canonFace(list[k].f);
    const cid = isCompId[f];
    if (cid !== extCid && !isCompBad[cid] && compNeeds[cid] === 3) {
      states[k] = 'bad';
    }
  }

  // Also check if player has drawn a single closed loop (all active vertices have deg 0 or 2, >=1 loop)
  let onEdges = 0;
  let allDeg02 = true;
  const { N, ed } = P;
  for (let i = 0; i < N; i++) {
    if (P.isVoid[i]) continue;
    const base = i * 4;
    let deg = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[base + d];
      if (x >= 0 && me[x] === 1) deg++;
    }
    if (deg !== 0 && deg !== 2) { allDeg02 = false; break; }
    onEdges += deg;
  }
  if (allDeg02 && onEdges > 0) {
    // Convert marks (1 -> E_ON, else E_OFF) via a quick parity check
    const tmpE = new Int8Array(P.numEdges);
    for (let x = 0; x < P.numEdges; x++) tmpE[x] = me[x] === 1 ? E_ON : E_OFF;
    const side = computeFaceInside(P, tmpE, -1);
    for (let k = 0; k < K; k++) {
      const io = list[k];
      const want = io.side === 'I' ? 1 : 0;
      if (side[io.f] !== want) states[k] = 'bad';
    }
  }

  return states;
}

/** Auto-X helper: cross out outer border edges of OUT squares (interior same-side seams are already merged). */
export function autoXInout(P, w, add) {
  if (!P.hasInout) return;
  const fr = P.rows - 1, fc = P.cols - 1;
  const fe = P.faceEdges;
  const faceExt = P.faceExterior;
  const list = P.inout;
  for (let k = 0; k < list.length; k++) {
    const io = list[k];
    if (io.side !== 'O') continue;
    const f4 = io.f * 4;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x < 0 || w[x] === 1) continue;
      const nr = io.r + DR[d], nc = io.c + DC[d];
      const isExt = nr < 0 || nr >= fr || nc < 0 || nc >= fc || (faceExt && faceExt[nr * fc + nc]);
      if (isExt) add(x);
    }
  }
}

/** Beginner human rule: force outer border edges of IN/OUT squares and shared edges of adjacent IN/OUT pairs. */
export function findInoutEdge(P, st) {
  if (!P.hasInout) return [];
  const fr = P.rows - 1, fc = P.cols - 1;
  const fe = P.faceEdges;
  const faceExt = P.faceExterior;
  const list = P.inout;
  const e = st.e;
  const out = [];

  for (let k = 0; k < list.length; k++) {
    const io = list[k];
    const f4 = io.f * 4;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      const nr = io.r + DR[d], nc = io.c + DC[d];
      const isExt = nr < 0 || nr >= fr || nc < 0 || nc >= fc || (faceExt && faceExt[nr * fc + nc]);
      if (isExt) {
        const val = io.side === 'I' ? E_ON : E_OFF;
        out.push({
          sets: [['e', x, val]],
          info: { mode: 'border', edge: x, face: io.f, side: io.side, val },
        });
      } else {
        const nf = nr * fc + nc;
        if (nf < io.f) continue; // emit each adjacent pair once
        const ni = P.inoutAt[nf];
        if (ni < 0) continue;
        const io2 = list[ni];
        const val = io.side === io2.side ? E_OFF : E_ON;
        out.push({
          sets: [['e', x, val]],
          info: { mode: 'adj', edge: x, face: io.f, face2: nf, side: io.side, side2: io2.side, val },
        });
      }
    }
  }
  return out;
}

/** Easy step hook for js/imagine.js (mirrors inoutEdge). */
export function findEasyInoutStep(P, st, tryEmit) {
  if (!P.hasInout) return null;
  const fr = P.rows - 1, fc = P.cols - 1;
  const fe = P.faceEdges;
  const faceExt = P.faceExterior;
  const list = P.inout;
  const e = st.e;
  for (let k = 0; k < list.length; k++) {
    const io = list[k];
    const f4 = io.f * 4;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      const nr = io.r + DR[d], nc = io.c + DC[d];
      const isExt = nr < 0 || nr >= fr || nc < 0 || nc >= fc || (faceExt && faceExt[nr * fc + nc]);
      if (isExt) {
        const val = io.side === 'I' ? E_ON : E_OFF;
        const s = tryEmit('inoutEdge', [['e', x, val]], { mode: 'border', edge: x, face: io.f, side: io.side, val });
        if (s) return s;
      } else {
        const nf = nr * fc + nc;
        if (nf < io.f) continue;
        const ni = P.inoutAt[nf];
        if (ni < 0) continue;
        const io2 = list[ni];
        const val = io.side === io2.side ? E_OFF : E_ON;
        const s = tryEmit('inoutEdge', [['e', x, val]], { mode: 'adj', edge: x, face: io.f, face2: nf, side: io.side, side2: io2.side, val });
        if (s) return s;
      }
    }
  }
  return null;
}

/** Local contradiction check for js/imagine.js (border or adjacent IN/OUT mismatch). */
export function inoutContradiction(P, st) {
  if (!P.hasInout) return null;
  const fr = P.rows - 1, fc = P.cols - 1;
  const fe = P.faceEdges;
  const faceExt = P.faceExterior;
  const list = P.inout;
  const e = st.e;
  for (let k = 0; k < list.length; k++) {
    const io = list[k];
    const f4 = io.f * 4;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x < 0 || e[x] === E_UNKNOWN) continue;
      const nr = io.r + DR[d], nc = io.c + DC[d];
      const isExt = nr < 0 || nr >= fr || nc < 0 || nc >= fc || (faceExt && faceExt[nr * fc + nc]);
      if (isExt) {
        const want = io.side === 'I' ? E_ON : E_OFF;
        if (e[x] !== want) return { kind: 'inoutBorder', face: io.f, side: io.side, edge: x };
      } else {
        const nf = nr * fc + nc;
        if (nf < io.f) continue;
        const ni = P.inoutAt[nf];
        if (ni < 0) continue;
        const io2 = list[ni];
        const want = io.side === io2.side ? E_OFF : E_ON;
        if (e[x] !== want) return { kind: 'inoutAdj', face: io.f, face2: nf, side: io.side, side2: io2.side, edge: x };
      }
    }
  }
  return null;
}

export const INOUT_RULES = [
  {
    id: 'inoutEdge',
    tier: 'Beginner',
    weight: 4,
    inoutOnly: true,
    find: findInoutEdge,
    label: 'IN/OUT square on the board edge or adjacent to another IN/OUT square forces their shared edge',
  },
];

export function explainInoutStep(P, step, helpers) {
  const { rule, info } = step;
  if (rule !== 'inoutEdge') return null;
  const { edgeName, faceName, roles, nudgeRoles } = helpers;
  const a = P.edgeA[info.edge], b = P.edgeB[info.edge];
  roles.focus.push(a, b);
  nudgeRoles.focus.push(a, b);
  const facesIn = [];
  const facesOut = [];
  const clueFaces = [info.face];
  if (info.side === 'I') facesIn.push(info.face); else facesOut.push(info.face);
  if (info.mode === 'adj') {
    clueFaces.push(info.face2);
    if (info.side2 === 'I') facesIn.push(info.face2); else facesOut.push(info.face2);
  }
  const faces = { in: facesIn, out: facesOut, clue: clueFaces, focus: [], anchored: true };
  let nudge, text;
  if (info.mode === 'border') {
    const tag = info.side === 'I' ? 'IN' : 'OUT';
    nudge = `Look at the ${tag} square ${faceName(P, info.face)} on the outer edge of the board.`;
    text = info.side === 'I'
      ? `Square ${faceName(P, info.face)} is marked IN and sits on the board border (outside), so the loop must separate them — draw ${edgeName(P, info.edge)}.`
      : `Square ${faceName(P, info.face)} is marked OUT and sits on the board border (outside), so the loop cannot pass between them — cross out ${edgeName(P, info.edge)}.`;
  } else {
    const t1 = info.side === 'I' ? 'IN' : 'OUT';
    const t2 = info.side2 === 'I' ? 'IN' : 'OUT';
    nudge = `Look at the adjacent ${t1}/${t2} squares ${faceName(P, info.face)} and ${faceName(P, info.face2)}.`;
    text = info.val === E_ON
      ? `Squares ${faceName(P, info.face)} (${t1}) and ${faceName(P, info.face2)} (${t2}) lie on opposite sides of the loop, so the loop must pass between them — draw ${edgeName(P, info.edge)}.`
      : `Squares ${faceName(P, info.face)} and ${faceName(P, info.face2)} are both marked ${t1}, so the loop cannot separate them — cross out ${edgeName(P, info.edge)}.`;
  }
  return { nudge, text, faces };
}

export function describeInoutChainStep(P, step, helpers) {
  if (step.rule !== 'inoutEdge') return null;
  const { edgeName, faceName } = helpers;
  const info = step.info || {};
  const action = info.val === E_ON ? `draw ${edgeName(P, info.edge)}` : `cross out ${edgeName(P, info.edge)}`;
  if (info.mode === 'border') {
    return `${info.side === 'I' ? 'IN' : 'OUT'} square ${faceName(P, info.face)} on the border forces us to ${action}`;
  }
  return `adjacent ${info.side === 'I' ? 'IN' : 'OUT'}/${info.side2 === 'I' ? 'IN' : 'OUT'} squares ${faceName(P, info.face)} and ${faceName(P, info.face2)} force us to ${action}`;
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
  helpClause: 'keeping every <b>IN</b> square inside the loop and every <b>OUT</b> square outside',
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
  rules: INOUT_RULES,
  explain: explainInoutStep,
  describeChainStep: describeInoutChainStep,
  describeCloseTarget(P, info, { faceName }) {
    const io = info.inoutIdx !== undefined && info.inoutIdx >= 0 && P.inout ? P.inout[info.inoutIdx] : null;
    if (!io) return null;
    const tag = io.side === 'I' ? 'IN' : 'OUT';
    return {
      label: `the ${tag} square at ${faceName(P, io.f)}`,
      shortLabel: `the ${tag} square at ${faceName(P, io.f)}`,
      faces: {
        in: io.side === 'I' ? [io.f] : [],
        out: io.side === 'O' ? [io.f] : [],
        clue: [io.f],
        focus: [],
        anchored: true,
      },
    };
  },
  describeBroke(P, broke, { faceName }) {
    switch (broke.kind) {
      case 'inoutBorder':
        return {
          text: `the ${broke.side === 'I' ? 'IN' : 'OUT'} square ${faceName(P, broke.face)} contradicts the board border`,
          cells: [],
          area: [],
        };
      case 'inoutAdj':
        return {
          text: `the adjacent ${broke.side === 'I' ? 'IN' : 'OUT'}/${broke.side2 === 'I' ? 'IN' : 'OUT'} squares ${faceName(P, broke.face)} and ${faceName(P, broke.face2)} contradict each other`,
          cells: [],
          area: [],
        };
      default:
        return null;
    }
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
    for (let gi = 0; gi < P.inoutGroups.length; gi++) {
      const grp = P.inoutGroups[gi];
      const scale = grp.faces.length >= 2 ? 1.12 : 1;
      const wIn = S * 0.50 * scale, wOut = S * 0.62 * scale, h = S * 0.36 * scale, rx = S * 0.10 * scale, fs = S * 0.24 * scale;
      const cx = x0 + grp.cx * S, cy = y0 + grp.cy * S;
      const bw = grp.side === 'I' ? wIn : wOut;
      let bad = false;
      for (let i = 0; i < grp.indices.length; i++) {
        const k = grp.indices[i];
        if (states[k] === 'bad' && show.has(`io${k}`)) { bad = true; break; }
      }
      const st = bad ? ' bad' : '';
      const label = grp.side === 'I' ? 'IN' : 'OUT';
      g += `<rect class="inout-badge-${grp.side}${st}" x="${cx - bw / 2}" y="${cy - h / 2}" width="${bw}" height="${h}" rx="${rx}"/>`;
      g += `<text class="inout-text-${grp.side}${st}" x="${cx}" y="${cy}" font-size="${fs}">${label}</text>`;
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    for (const grp of P.inoutGroups) {
      const isIn = grp.side === 'I';
      const scale = grp.faces.length >= 2 ? 1.14 : 1;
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
    for (const grp of P.inoutGroups) {
      const isIn = grp.side === 'I';
      const scale = grp.faces.length >= 2 ? 1.12 : 1;
      const bw = S * (isIn ? 0.50 : 0.62) * scale, h = S * 0.36 * scale, rx = S * 0.10 * scale, fs = S * 0.24 * scale;
      const cx = x0 + grp.cx * S, cy = y0 + grp.cy * S;
      const fill = isIn ? '#3d6399' : '#f7f3eb';
      const stroke = isIn ? '#24426b' : '#7c6f60';
      const textFill = isIn ? '#fff' : '#4a4035';
      g += `<rect x="${cx - bw / 2}" y="${cy - h / 2}" width="${bw}" height="${h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="1.4"/>`;
      g += `<text x="${cx}" y="${cy}" font-size="${fs}" font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="${textFill}">${isIn ? 'IN' : 'OUT'}</text>`;
    }
    return g;
  },
};
