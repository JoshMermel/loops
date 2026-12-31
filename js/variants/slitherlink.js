// Slitherlink constraint module (pure logic, no DOM).
//
// Rules: each numbered dual face (0..3) at (r, c) in the (rows-1) x (cols-1) square grid
// must have exactly `n` of its 4 surrounding grid edges on the single closed loop.
//
// CSV tokens: `r:c:S0` | `r:c:S1` | `r:c:S2` | `r:c:S3` (0-based face row/col).
// Works standalone (pure Slitherlink) or composed with Masyu circles, Full board (Hamiltonian cycle),
// givens, and Swiss cheese voids.

import { E_ON } from '../constants.js';

export const CORNER_SPEC = [
  // [dr, dc, fEdgeA, fEdgeB, oppA, oppB, outDirA, outDirB, adjA: [dr,dc,contDir,perpOutDir], adjB: [dr,dc,contDir,perpOutDir]]
  [0, 0, 0, 3, 1, 2, 0, 3, [0, 1, 1, 0], [1, 0, 2, 3]], // NW
  [0, 1, 0, 1, 2, 3, 0, 1, [0, 0, 3, 0], [1, 1, 2, 1]], // NE
  [1, 1, 1, 2, 0, 3, 2, 1, [0, 1, 0, 1], [1, 0, 3, 2]], // SE
  [1, 0, 2, 3, 0, 1, 2, 3, [1, 1, 1, 2], [0, 0, 0, 3]], // SW
];

/** True if edge `x` borders at least one numbered Slitherlink face (with optional nonzero filter). */
export function isSlitherEdge(P, x, nonzeroOnly = true) {
  if (!P.hasSlither || !P.edgeFaces) return false;
  const f0 = P.edgeFaces[x * 2], f1 = P.edgeFaces[x * 2 + 1];
  const sn = P.slitherNum;
  if (nonzeroOnly) return (f0 >= 0 && sn[f0] > 0) || (f1 >= 0 && sn[f1] > 0);
  return (f0 >= 0 && sn[f0] >= 0) || (f1 >= 0 && sn[f1] >= 0);
}

/**
 * Compile Slitherlink face clues onto puzzle `P`.
 * Attaches: `slither`, `hasSlither`, `slitherNum` (Int8Array(F), -1 if empty), `slitherAt` (Int16Array(F)),
 * `faceEdges` (Int32Array(F * 4)), and `edgeFaces` (Int32Array(numEdges * 2), null when !hasSlither).
 */
export function compileSlither(P, raw) {
  const { rows, cols, numEdges, edgeA } = P;
  const fr = Math.max(0, rows - 1), fc = Math.max(0, cols - 1), F = fr * fc;
  const rawSlither = Array.isArray(raw.slither) ? raw.slither : [];
  const hasRaw = rawSlither.length > 0;

  // Dual face adjacency tables (skip edgeFaces allocation when puzzle has no Slitherlink clues)
  const faceEdges = new Int32Array(F * 4).fill(-1);
  const edgeFaces = hasRaw ? new Int32Array(numEdges * 2).fill(-1) : null;
  for (let r = 0; r < fr; r++) {
    for (let c = 0; c < fc; c++) {
      const f = r * fc + c;
      const e0 = 2 * (r * cols + c);
      const e1 = 2 * (r * cols + c + 1) + 1;
      const e2 = 2 * ((r + 1) * cols + c);
      const e3 = 2 * (r * cols + c) + 1;
      const f4 = f * 4;
      if (edgeA[e0] >= 0) {
        faceEdges[f4] = e0;
        if (edgeFaces) { if (edgeFaces[e0 * 2] < 0) edgeFaces[e0 * 2] = f; else edgeFaces[e0 * 2 + 1] = f; }
      }
      if (edgeA[e1] >= 0) {
        faceEdges[f4 + 1] = e1;
        if (edgeFaces) { if (edgeFaces[e1 * 2] < 0) edgeFaces[e1 * 2] = f; else edgeFaces[e1 * 2 + 1] = f; }
      }
      if (edgeA[e2] >= 0) {
        faceEdges[f4 + 2] = e2;
        if (edgeFaces) { if (edgeFaces[e2 * 2] < 0) edgeFaces[e2 * 2] = f; else edgeFaces[e2 * 2 + 1] = f; }
      }
      if (edgeA[e3] >= 0) {
        faceEdges[f4 + 3] = e3;
        if (edgeFaces) { if (edgeFaces[e3 * 2] < 0) edgeFaces[e3 * 2] = f; else edgeFaces[e3 * 2 + 1] = f; }
      }
    }
  }

  const slither = [];
  let slitherNum = null, slitherAt = null, isSlitherVertex = null, efOff = null, efData = null;
  if (hasRaw) {
    slitherNum = new Int8Array(F).fill(-1);
    slitherAt = new Int16Array(F).fill(-1);
    isSlitherVertex = new Uint8Array(P.N);
    rawSlither.forEach((sc, k) => {
      const { r, c, n } = sc;
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= fr || c >= fc) {
        throw new Error(`slitherlink clue out of bounds at ${r},${c}`);
      }
      if (!Number.isInteger(n) || n < 0 || n > 3) {
        throw new Error(`bad slitherlink clue value "${n}" at ${r},${c}`);
      }
      const f = r * fc + c;
      if (P.faceExterior && P.faceExterior[f]) throw new Error(`slitherlink clue on exterior void at ${r},${c}`);
      if (P.faceHoleId && P.faceHoleId[f] >= 0) throw new Error(`slitherlink clue on void hole at ${r},${c}`);
      if (slitherAt[f] >= 0) throw new Error(`duplicate slitherlink clue at ${r},${c}`);
      slitherAt[f] = k;
      slitherNum[f] = n;
      slither.push({ r, c, n, f });
      if (n > 0) {
        const tl = r * cols + c;
        const pri = n === 3 ? 2 : 1;
        if (pri > isSlitherVertex[tl]) isSlitherVertex[tl] = pri;
        if (pri > isSlitherVertex[tl + 1]) isSlitherVertex[tl + 1] = pri;
        if (pri > isSlitherVertex[tl + cols]) isSlitherVertex[tl + cols] = pri;
        if (pri > isSlitherVertex[tl + cols + 1]) isSlitherVertex[tl + cols + 1] = pri;
      }
    });

    // Precompute deduplicated CSR edge -> numbered-face wakeup list for propagate()
    const edgeLists = Array.from({ length: numEdges }, () => []);
    const addWake = (x, f) => {
      if (x < 0 || edgeA[x] < 0) return;
      const list = edgeLists[x];
      for (let i = 0; i < list.length; i++) if (list[i] === f) return;
      list.push(f);
    };
    const ed = P.ed;
    for (let si = 0; si < slither.length; si++) {
      const { r, c, n, f } = slither[si];
      const f4 = f * 4;
      for (let d = 0; d < 4; d++) addWake(faceEdges[f4 + d], f);
      if (n >= 1) {
        for (let ci = 0; ci < 4; ci++) {
          const sp = CORNER_SPEC[ci];
          const v = (r + sp[0]) * cols + (c + sp[1]);
          addWake(ed[v * 4 + sp[6]], f);
          addWake(ed[v * 4 + sp[7]], f);
        }
      }
    }
    efOff = new Int32Array(numEdges + 1);
    let total = 0;
    for (let x = 0; x < numEdges; x++) { efOff[x] = total; total += edgeLists[x].length; }
    efOff[numEdges] = total;
    efData = new Int32Array(total);
    for (let x = 0; x < numEdges; x++) {
      const list = edgeLists[x];
      const off = efOff[x];
      for (let i = 0; i < list.length; i++) efData[off + i] = list[i];
    }
  }

  P.numFaces = F;
  P.faceEdges = faceEdges;
  P.edgeFaces = edgeFaces;
  P.slither = slither;
  P.hasSlither = slither.length > 0;
  P.slitherNum = slitherNum;
  P.slitherAt = slitherAt;
  P.isSlitherVertex = isSlitherVertex;
  P._efOff = efOff;
  P._efData = efData;
}

/** Append CSV tokens `r:c:S0`..`r:c:S3` to `parts`. */
function serializeSlither(p, parts) {
  for (const sc of p.slither || []) parts.push(`${sc.r}:${sc.c}:S${sc.n}`);
}

/** Parse a `S0`..`S3` CSV clue token. Returns true if consumed. */
function parseSlitherToken(r, c, tag, acc) {
  if (tag === 'S0' || tag === 'S1' || tag === 'S2' || tag === 'S3') {
    acc.slither.push({ r, c, n: Number(tag[1]) });
    return true;
  }
  return false;
}

/** Canonical dihedral-transformed Slitherlink string for `symmetryKey`. */
function symmetrySlither(p, swap, flipR, flipC) {
  const list = p.slither || [];
  if (!list.length) return '';
  const fR = (swap ? p.cols : p.rows) - 1;
  const fC = (swap ? p.rows : p.cols) - 1;
  return '|S:' + list.map((sc) => {
    let r = sc.r, c = sc.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = fR - 1 - r;
    if (flipC) c = fC - 1 - c;
    return [r * fC + c, `${r}:${c}:${sc.n}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

/** Rotate Slitherlink face clues 90° CW for a board of size R x C -> C x R. */
function rotateSlitherCW(P) {
  const fR = P.rows - 1;
  return (P.slither || []).map((sc) => ({ r: sc.c, c: fR - 1 - sc.r, n: sc.n }));
}

/** Exact solution check: every numbered face has exactly `n` ON edges. */
export function isSlitherSatisfied(P, edges) {
  if (!P.hasSlither) return true;
  const { faceEdges, slither } = P;
  for (let k = 0; k < slither.length; k++) {
    const sc = slither[k];
    const f4 = sc.f * 4;
    let on = 0;
    const e0 = faceEdges[f4], e1 = faceEdges[f4 + 1], e2 = faceEdges[f4 + 2], e3 = faceEdges[f4 + 3];
    if (e0 >= 0 && edges[e0] === E_ON) on++;
    if (e1 >= 0 && edges[e1] === E_ON) on++;
    if (e2 >= 0 && edges[e2] === E_ON) on++;
    if (e3 >= 0 && edges[e3] === E_ON) on++;
    if (on !== sc.n) return false;
  }
  return true;
}

/** Live Slitherlink clue states from player edge marks alone. */
export function slitherStates(P, marks) {
  if (!P.hasSlither) return [];
  const e = marks.edges;
  const fe = P.faceEdges;
  return P.slither.map((sc) => {
    const f4 = sc.f * 4;
    let on = 0, avail = 0;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x < 0) continue;
      if (e[x] === 1) { on++; avail++; }
      else if (e[x] === 0) avail++;
    }
    if (on > sc.n || avail < sc.n) return 'bad';
    return (sc.n > 0 ? on === sc.n : avail === 0) ? 'done' : '';
  });
}

/**
 * Auto-X bookkeeping for Slitherlink numbers:
 * - When a numbered face `n` (including `0`) already has `n` player-drawn segments (`w[x] === 1`),
 *   automatically X out its remaining open sides.
 * - When two orthogonally adjacent `3` faces already have all 3 parallel segments drawn (`| 3 | 3 |`),
 *   automatically X out the 2 collinear extensions off their shared vertices.
 * Pure bookkeeping (never draws lines or makes empty-board deductions) and cleanly unwinds when a segment is erased.
 */
function autoXSlither(P, w, add) {
  if (!P.hasSlither) return false;
  const { rows, cols, faceEdges: fe, slither, slitherNum, ed } = P;
  const fr = rows - 1, fc = cols - 1;
  let changed = false;
  for (let k = 0; k < slither.length; k++) {
    const sc = slither[k];
    const f4 = sc.f * 4;
    let on = 0;
    for (let d = 0; d < 4; d++) {
      const x = fe[f4 + d];
      if (x >= 0 && w[x] === 1) on++;
    }
    if (on === sc.n) {
      for (let d = 0; d < 4; d++) {
        const x = fe[f4 + d];
        if (x >= 0 && w[x] === 0 && add(x)) changed = true;
      }
    }
    if (sc.n !== 3) continue;
    const { r, c, f } = sc;
    // Horizontal 3-3 pair: once all 3 parallel vertical edges are drawn, X out the 2 shared-vertex extensions
    if (c + 1 < fc && slitherNum[f + 1] === 3) {
      const eMid = fe[f4 + 1], eLeft = fe[f4 + 3], eRight = fe[(f + 1) * 4 + 1];
      if (eMid >= 0 && eLeft >= 0 && eRight >= 0 && w[eMid] === 1 && w[eLeft] === 1 && w[eRight] === 1) {
        const extUp = ed[(r * cols + (c + 1)) * 4 + 0];
        const extDn = ed[((r + 1) * cols + (c + 1)) * 4 + 2];
        if (extUp >= 0 && w[extUp] !== 1 && add(extUp)) changed = true;
        if (extDn >= 0 && w[extDn] !== 1 && add(extDn)) changed = true;
      }
    }
    // Vertical 3-3 pair: once all 3 parallel horizontal edges are drawn, X out the 2 shared-vertex extensions
    if (r + 1 < fr && slitherNum[f + fc] === 3) {
      const eMid = fe[f4 + 2], eTop = fe[f4 + 0], eBot = fe[(f + fc) * 4 + 2];
      if (eMid >= 0 && eTop >= 0 && eBot >= 0 && w[eMid] === 1 && w[eTop] === 1 && w[eBot] === 1) {
        const extL = ed[((r + 1) * cols + c) * 4 + 3];
        const extR = ed[((r + 1) * cols + (c + 1)) * 4 + 1];
        if (extL >= 0 && w[extL] !== 1 && add(extL)) changed = true;
        if (extR >= 0 && w[extR] !== 1 && add(extR)) changed = true;
      }
    }
  }
  return changed;
}

/**
 * Slitherlink Inside/Outside parity laws plugged into `js/faceparity.js`:
 *   1. `0` face: all 4 flanking neighbor faces share the SAME parity as `f` (xor = 0).
 *   2. Exact-count parity completion on `1`, `2`, `3`:
 *      - `3`: if 1 neighbor is SAME as `f` -> the other 3 are OPPOSITE; if 3 are OPPOSITE -> 4th is SAME.
 *      - `1`: if 1 neighbor is OPPOSITE to `f` -> the other 3 are SAME; if 3 are SAME -> 4th is OPPOSITE.
 *      - `2`: if 2 neighbors are SAME as `f` -> other 2 are OPPOSITE; if 2 are OPPOSITE -> other 2 are SAME.
 *   3. Universal Slitherlink mod-2 parity law on ANY `n` in {0, 1, 2, 3}:
 *      parity(N) ^ parity(E) ^ parity(S) ^ parity(W) = n mod 2
 *      -> whenever any pair (a, b) of the 4 neighbors is related, the complementary pair (c, d)
 *         has relation `relate(a, b) ^ (n & 1)`.
 *   4. Orthogonally adjacent `3`–`3`: the two `3`s ALWAYS have OPPOSITE parity (xor = 1),
 *      and both far opposite edges are ON (flanking faces opposite to each `3`).
 *   5. Diagonally adjacent `3`–`3` sharing a corner vertex: the two off-diagonal flanking faces
 *      ALWAYS have OPPOSITE parity (xor = 1), and each `3`'s two outer edges are ON.
 */
export const slitherlinkVariant = {
  id: 'slitherlink',
  name: 'Slitherlink',
  field: 'slither',
  ruleFlag: 'slitherOnly',
  closeInfoKey: 'slitherFace',
  active: (P) => Boolean(P && P.hasSlither),
  stateKey: 'slitherState',
  helpCardId: 'help-card-slither',
  helpClause: 'matching every numbered Slitherlink square',
  guideAnchor: '#variant-slitherlink',
  hintClueLabel: null,
  hasHintClue: null,
  docSection: {
    id: 'variant-slitherlink',
    title: 'Slitherlink',
    icon: '🔢',
    summaryMd: 'Each number **0–3** sits inside a grid square and tells how many of that square’s four sides belong to the single closed loop (blank squares can have any number of sides).',
    summaryHtml: 'Each number <b>0–3</b> sits inside a grid square and tells how many of that square’s four sides belong to the single closed loop (blank squares can have any number of sides).',
  },
  compile: compileSlither,
  serialize: serializeSlither,
  parseToken: parseSlitherToken,
  symmetry: symmetrySlither,
  rotateCW: rotateSlitherCW,
  isSatisfied: isSlitherSatisfied,
  clueStates: slitherStates,
  autoX: autoXSlither,
  autoXIterative: false,
  preservesSymmetry(P, def) {
    const fr = P.rows - 1, fc = P.cols - 1;
    for (let r = 0; r < fr; r++) {
      for (let c = 0; c < fc; c++) {
        const [r2, c2] = def.map(r, c, fr, fc);
        if (P.slitherNum[r * fc + c] !== P.slitherNum[r2 * fc + c2]) return false;
      }
    }
    return true;
  },
  auditLabel: 'Slitherlink numbers',
  auditSeed: 34567,
  auditRaw(raw, { allVoids }) {
    const seenS = new Set();
    for (const sc of raw.slither || []) {
      if (sc.r < 0 || sc.c < 0 || sc.r >= raw.rows - 1 || sc.c >= raw.cols - 1) return 'slither clue outside the board';
      if (sc.n !== 0 && sc.n !== 1 && sc.n !== 2 && sc.n !== 3) return `bad slither value "${sc.n}"`;
      const fk = sc.r * (raw.cols - 1) + sc.c;
      if (seenS.has(fk)) return 'duplicate slither clue on one square';
      seenS.add(fk);
      if (allVoids.has(sc.r * raw.cols + sc.c) || allVoids.has(sc.r * raw.cols + sc.c + 1)
        || allVoids.has((sc.r + 1) * raw.cols + sc.c) || allVoids.has((sc.r + 1) * raw.cols + sc.c + 1)) {
        return 'slither clue touches a void/castle cell';
      }
    }
    return null;
  },
  badKeyPrefix: 's',
  renderLayer: 'face',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    for (let k = 0; k < P.slither.length; k++) {
      const sc = P.slither[k];
      const st = states[k] === 'bad' && show.has(`s${k}`) ? ' bad' : (states[k] === 'done' ? ' done' : '');
      g += `<text class="slither-num${st}" x="${vx(sc.c) + S / 2}" y="${vy(sc.r) + S / 2}">${sc.n}</text>`;
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    for (const sc of P.slither) {
      g += `<text class="slither-num" x="${sc.c + 0.5}" y="${sc.r + 0.5}" font-size="0.52" font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="${INK}">${sc.n}</text>`;
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    for (const sc of P.slither) {
      g += `<text x="${vx(sc.c) + S / 2}" y="${vy(sc.r) + S / 2}" font-size="${S * 0.48}" font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="#111111">${sc.n}</text>`;
    }
    return g;
  },
};
