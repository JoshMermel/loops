// Castle Wall constraint module (pure logic, no DOM).
//
// Rules (Palmer Mebane / standard Castle Wall):
//   - Clue tiles sit on blocked void vertices (the loop cannot enter them).
//   - White tiles ('W') must lie strictly INSIDE the single closed loop.
//   - Black tiles ('B') must lie strictly OUTSIDE the single closed loop.
//   - Gray tiles ('G') may lie either inside or outside the loop.
//   - Numbered arrows (`dir` in 'U'|'D'|'L'|'R', `n >= 0`) count the total number of unit
//     loop segments along that ray (all the way to the edge of the grid, looking past other
//     blocked tiles) running PARALLEL to the arrow. Unnumbered tiles (`dir === ''`, `n === -1`)
//     act as pure Inside/Outside/blocked anchors.
//
// CSV tokens: `r:c:CWU2`, `r:c:CBD0`, `r:c:CGL3`, `r:c:CWR1`, or unnumbered `r:c:CW` / `r:c:CB` / `r:c:CG`.
// Works standalone or composed with Masyu, Slitherlink, Mid-loop, Hamilton cycle, givens, and Swiss cheese voids.

import { OFF, LOOP, E_UNKNOWN, E_ON, E_OFF, DR, DC, DIR_STR, DIR_WORD, DIR_IDX, DIR_ARROW } from '../constants.js';
import { getDualEdges, computeClosedLoopParity } from '../dual.js';

/**
 * Compile Castle Wall tiles onto puzzle `P`.
 * Expects `P.rows`, `P.cols`, `P.N`, `P.ed`, `P.nb`, `P.edgeA`, `P.isVoid`,
 * `P.faceExterior`, `P.faceRep`, `P.holeList` to already be computed (with Castle Wall cells marked in `P.isVoid`).
 */
export function compileCastle(P, raw) {
  const { rows, cols, N, ed, edgeA, isVoid, faceExterior, faceRep } = P;
  const rawList = raw.castle || [];
  const castle = [];
  const castleAtCell = new Int16Array(N).fill(-1);
  const fr = rows - 1, fc = cols - 1;

  for (const cw of rawList) {
    const { r, c } = cw;
    const wall = cw.wall;
    const dir = cw.dir || '';
    const n = dir ? cw.n : -1;
    if (r < 0 || r >= rows || c < 0 || c >= cols) {
      throw new Error(`Castle Wall tile out of bounds at ${r},${c}`);
    }
    if (wall !== 'W' && wall !== 'B' && wall !== 'G') {
      throw new Error(`invalid Castle Wall color "${wall}" at ${r},${c}`);
    }
    if (dir !== '' && !(dir in DIR_IDX)) {
      throw new Error(`invalid Castle Wall direction "${dir}" at ${r},${c}`);
    }
    if (dir !== '' && (!Number.isInteger(n) || n < 0)) {
      throw new Error(`invalid Castle Wall count "${n}" at ${r},${c}`);
    }
    const cell = r * cols + c;
    if (castleAtCell[cell] >= 0) {
      throw new Error(`duplicate Castle Wall tile at ${r},${c}`);
    }
    if (P.clue && P.clue[cell] !== 0) {
      throw new Error(`Castle Wall tile overlaps circle at ${r},${c}`);
    }
    if (P.midloopAtCell && P.midloopAtCell[cell] >= 0) {
      throw new Error(`Castle Wall tile overlaps Mid-loop dot at ${r},${c}`);
    }

    const d = dir ? DIR_IDX[dir] : -1;
    const rayEdges = [];
    if (d >= 0) {
      // Collect every active lattice edge running parallel to `dir` along the ray from (r, c) to the board edge.
      // Edges are ordered from closest to (r, c) outward toward the border.
      let rr = r + DR[d], cc = c + DC[d];
      while (rr >= 0 && rr < rows && cc >= 0 && cc < cols) {
        const nr = rr + DR[d], nc = cc + DC[d];
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) break;
        const u = rr * cols + cc;
        const x = ed[u * 4 + d];
        if (x >= 0 && edgeA[x] >= 0) rayEdges.push(x);
        rr = nr; cc = nc;
      }
    }

    // Representative dual face touching void vertex (r, c) (all up-to-4 touching faces share one hole or exterior)
    let face = -1;
    let isExterior = false;
    if (fr > 0 && fc > 0) {
      for (const [dr, dc] of [[-1, -1], [-1, 0], [0, -1], [0, 0]]) {
        const rr = r + dr, cc = c + dc;
        if (rr < 0 || rr >= fr || cc < 0 || cc >= fc) continue;
        const f = rr * fc + cc;
        if (faceExterior && faceExterior[f]) { isExterior = true; face = -1; break; }
        face = faceRep ? faceRep[f] : f;
        break;
      }
      if (r === 0 || r === rows - 1 || c === 0 || c === cols - 1) {
        isExterior = true;
        face = -1;
      }
    }

    castleAtCell[cell] = castle.length;
    castle.push({
      r, c, cell, wall, dir, d, n,
      edges: Int32Array.from(rayEdges),
      face,
      isExterior,
    });
  }

  const hasCastle = castle.length > 0;
  P.castle = castle;
  P.hasCastle = hasCastle;
  P.castleAtCell = castleAtCell;

  // Precompute CSR edge -> numbered Castle Wall clue wakeup table + static tables & impossibility check
  let _ecwOff = null, _ecwData = null;
  let _cwEdgeX = null, _cwEdgeFA = null, _cwEdgeFB = null;
  let _cwAnchorF = null, _cwAnchorWant = null, _cwAnchorK = null;
  let _castleWallGroups = null;
  let _castleRayDiffPairs = null;
  let castleByRow = null, castleByCol = null;
  let castleImpossible = false;
  let hasCastleWalls = false;
  if (hasCastle) {
    const counts = new Int32Array(P.numEdges);
    const repWall = new Map(); // canonical face rep -> 'W' | 'B'
    const byRow = Array.from({ length: rows }, () => []);
    const byCol = Array.from({ length: cols }, () => []);
    for (let k = 0; k < castle.length; k++) {
      const cw = castle[k];
      if (cw.dir) {
        if (cw.n > cw.edges.length) castleImpossible = true;
        if (cw.dir === 'L' || cw.dir === 'R') byRow[cw.r].push(k);
        else byCol[cw.c].push(k);
      }
      if (cw.wall === 'W') {
        hasCastleWalls = true;
        if (cw.isExterior || cw.face < 0) castleImpossible = true;
        else {
          const prev = repWall.get(cw.face);
          if (prev && prev !== 'W') castleImpossible = true;
          repWall.set(cw.face, 'W');
        }
      } else if (cw.wall === 'B') {
        hasCastleWalls = true;
        if (!cw.isExterior && cw.face >= 0) {
          const prev = repWall.get(cw.face);
          if (prev && prev !== 'B') castleImpossible = true;
          repWall.set(cw.face, 'B');
        }
      }
      for (let j = 0; j < cw.edges.length; j++) counts[cw.edges[j]]++;
    }
    castleByRow = byRow.map((a) => Int16Array.from(a));
    castleByCol = byCol.map((a) => Int16Array.from(a));
    _ecwOff = new Int32Array(P.numEdges + 1);
    for (let x = 0; x < P.numEdges; x++) _ecwOff[x + 1] = _ecwOff[x] + counts[x];
    _ecwData = new Int32Array(_ecwOff[P.numEdges]);
    const pos = _ecwOff.slice(0, P.numEdges);
    for (let k = 0; k < castle.length; k++) {
      const es = castle[k].edges;
      for (let j = 0; j < es.length; j++) _ecwData[pos[es[j]]++] = k;
    }

    // Precompute collinear same-direction pairs for findCastleRayDiff (c2.edges is always an exact suffix of c1.edges)
    const diffPairs = [];
    for (let i = 0; i < castle.length; i++) {
      const c1 = castle[i];
      if (!c1.dir) continue;
      let bestJ = -1, bestDist = Infinity;
      for (let j = 0; j < castle.length; j++) {
        if (j === i) continue;
        const c2 = castle[j];
        if (c2.dir !== c1.dir) continue;
        let dist = -1;
        if (c1.dir === 'R' && c2.r === c1.r && c2.c > c1.c) dist = c2.c - c1.c;
        else if (c1.dir === 'L' && c2.r === c1.r && c2.c < c1.c) dist = c1.c - c2.c;
        else if (c1.dir === 'D' && c2.c === c1.c && c2.r > c1.r) dist = c2.r - c1.r;
        else if (c1.dir === 'U' && c2.c === c1.c && c2.r < c1.r) dist = c1.r - c2.r;
        if (dist > 0 && dist < bestDist) { bestDist = dist; bestJ = j; }
      }
      if (bestJ < 0) continue;
      const c2 = castle[bestJ];
      const diff = c1.n - c2.n;
      const diffLen = c1.edges.length - c2.edges.length;
      if (diff < 0 || diff > diffLen) { castleImpossible = true; continue; }
      if (diffLen <= 0) continue;
      diffPairs.push({
        i, j: bestJ, cell1: c1.cell, cell2: c2.cell,
        dir: c1.dir, n1: c1.n, n2: c2.n, diff,
        edges: c1.edges.subarray(0, diffLen),
      });
    }
    _castleRayDiffPairs = diffPairs;

    // Precompute flat active-edge canonical face pairs & static wall-boundary edge groups
    if (hasCastleWalls && fr > 0 && fc > 0) {
      const F = fr * fc, EXT = F;
      const canon = (f) => {
        if (f < 0 || f >= F) return EXT;
        if (faceExterior && faceExterior[f]) return EXT;
        return faceRep ? faceRep[f] : f;
      };
      const dual = getDualEdges(P);
      _cwEdgeX = dual.ex;
      _cwEdgeFA = dual.fa;
      _cwEdgeFB = dual.fb;

      const afList = [], awList = [], akList = [];
      const known = new Map();
      known.set(EXT, { par: 0, idx: -1, idxs: [] });
      for (let k = 0; k < castle.length; k++) {
        const cw = castle[k];
        if (cw.wall === 'G') continue;
        const want = cw.wall === 'W' ? 1 : 0;
        const f = cw.isExterior ? EXT : canon(cw.face);
        afList.push(f);
        awList.push(want);
        akList.push(k);
        if (!cw.isExterior && cw.face >= 0) {
          const rec = known.get(f);
          if (!rec) known.set(f, { par: want, idx: k, idxs: [k] });
          else rec.idxs.push(k);
        }
      }
      _cwAnchorF = Int32Array.from(afList);
      _cwAnchorWant = Uint8Array.from(awList);
      _cwAnchorK = Int16Array.from(akList);

      const grouped = new Map();
      for (let i = 0; i < _cwEdgeX.length; i++) {
        const a = _cwEdgeFA[i], b = _cwEdgeFB[i];
        if (a === b) continue;
        const ka = known.get(a), kb = known.get(b);
        if (!ka || !kb || (ka.idx < 0 && kb.idx < 0)) continue;
        const val = (ka.par !== kb.par) ? E_ON : E_OFF;
        const k1 = ka.idx >= 0 ? ka : kb;
        const k2 = ka.idx >= 0 && kb.idx >= 0 ? kb : null;
        const i1 = k1.idx, i2 = k2 ? k2.idx : -1;
        const key = i2 >= 0 ? (i1 < i2 ? `${i1}:${i2}` : `${i2}:${i1}`) : `${i1}:EXT`;
        let rec = grouped.get(key);
        if (!rec) {
          rec = {
            edges: [],
            info: {
              castleIdx: i1,
              castleIdx2: i2,
              castleIdxs: k1.idxs.slice(),
              castleIdxs2: k2 ? k2.idxs.slice() : [],
              val,
            },
          };
          grouped.set(key, rec);
        }
        rec.edges.push(_cwEdgeX[i]);
      }
      _castleWallGroups = [...grouped.values()].map((g) => ({
        edges: Int32Array.from(g.edges),
        info: g.info,
      }));
    } else {
      _castleWallGroups = [];
    }
  }
  let faceExtShade = null;
  if (hasCastle && faceExterior && fr > 0 && fc > 0) {
    const F = fr * fc;
    const isPlain = (u) => isVoid[u] && castleAtCell[u] < 0;
    for (let f = 0; f < F; f++) {
      if (!faceExterior[f]) continue;
      const r = (f / fc) | 0, c = f % fc;
      if (isPlain(r * cols + c) || isPlain(r * cols + c + 1)
        || isPlain((r + 1) * cols + c) || isPlain((r + 1) * cols + c + 1)) continue;
      if (!faceExtShade) faceExtShade = new Uint8Array(F);
      faceExtShade[f] = 1;
    }
  }
  P._ecwOff = _ecwOff;
  P._ecwData = _ecwData;
  P._cwEdgeX = _cwEdgeX;
  P._cwEdgeFA = _cwEdgeFA;
  P._cwEdgeFB = _cwEdgeFB;
  P._cwAnchorF = _cwAnchorF;
  P._cwAnchorWant = _cwAnchorWant;
  P._cwAnchorK = _cwAnchorK;
  P._castleWallGroups = _castleWallGroups;
  P._castleRayDiffPairs = _castleRayDiffPairs;
  P.castleByRow = castleByRow;
  P.castleByCol = castleByCol;
  P.hasCastleWalls = hasCastleWalls;
  P.castleImpossible = castleImpossible;
  P.faceExtShade = faceExtShade;
  // Ensure every Castle Wall cell is marked void (caller marks before void topology; double-check here)
  for (let k = 0; k < castle.length; k++) {
    if (!isVoid[castle[k].cell]) throw new Error(`Castle Wall tile at ${castle[k].r},${castle[k].c} missing from voids`);
  }
  return P;
}

/** Serialize Castle Wall tiles into CSV token array `parts`. */
function serializeCastle(p, parts) {
  if (!p.castle || !p.castle.length) return;
  for (const cw of p.castle) {
    parts.push(cw.dir ? `${cw.r}:${cw.c}:C${cw.wall}${cw.dir}${cw.n}` : `${cw.r}:${cw.c}:C${cw.wall}`);
  }
}

/** Parse one Castle Wall CSV token into `acc.castle`. Returns true if matched. */
function parseCastleToken(r, c, t, acc) {
  const m = /^C([WBG])(?:([UDLR])(\d+))?$/.exec(t);
  if (!m) return false;
  const wall = m[1];
  const dir = m[2] || '';
  const n = dir ? +m[3] : -1;
  acc.castle.push({ r, c, wall, dir, n });
  return true;
}

/** Transform Castle Wall tiles under a dihedral symmetry `(swap, flipR, flipC)` for `symmetryKey`. */
function symmetryCastle(p, swap, flipR, flipC) {
  const castle = p.castle || [];
  if (!castle.length) return '';
  const { rows, cols } = p;
  const R = swap ? cols : rows, C = swap ? rows : cols;
  const xformDir = (dir) => {
    if (!dir) return '';
    let d = DIR_IDX[dir];
    if (swap) d = 3 - d; // U(0)<->L(3), R(1)<->D(2)
    if (flipR && (d === 0 || d === 2)) d ^= 2;
    if (flipC && (d === 1 || d === 3)) d ^= 2;
    return DIR_STR[d];
  };
  const items = castle.map((cw) => {
    let r = cw.r, c = cw.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    const nd = xformDir(cw.dir);
    return [r * C + c, nd ? `${r}:${c}:C${cw.wall}${nd}${cw.n}` : `${r}:${c}:C${cw.wall}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  return '|C:' + items.join(';');
}

/** Rotate Castle Wall tiles 90° clockwise for `js/rotate.js`. */
function rotateCastleCW(P) {
  if (!P.hasCastle) return [];
  const { rows } = P;
  return P.castle.map((cw) => ({
    r: cw.c,
    c: rows - 1 - cw.r,
    wall: cw.wall,
    dir: cw.dir ? DIR_STR[(DIR_IDX[cw.dir] + 1) & 3] : '',
    n: cw.dir ? cw.n : -1,
  }));
}

// ------------------------------------------------------------ Exact satisfaction & solver propagation

// Reusable scratch arrays for parity union-find and zero-alloc ray bounds
let cwPar = new Int32Array(0);
let cwDiff = new Uint8Array(0);
let cwRank = new Uint8Array(0);
let cwCompBad = new Uint8Array(0);
let cwCompSeen = new Int8Array(0);
let cwUnk = new Int32Array(0);
let activeCastleBaseSnap = null;

/** Capture a precomputed Castle Wall parity union-find snapshot for an exact-propagated `stBase`. */
export function captureCastleParityBase(P, stBase) {
  if (!P.hasCastleWalls || P.castleImpossible || !P._cwEdgeX) return null;
  const { rows, cols, _cwEdgeX, _cwEdgeFA, _cwEdgeFB, _cwAnchorF, _cwAnchorWant } = P;
  const F = (rows - 1) * (cols - 1), EXT = F, V = F + 1;
  if (cwPar.length < V) {
    cwPar = new Int32Array(V);
    cwDiff = new Uint8Array(V);
    cwRank = new Uint8Array(V);
    cwCompBad = new Uint8Array(V);
    cwCompSeen = new Int8Array(V);
  }
  for (let i = 0; i < V; i++) { cwPar[i] = i; cwDiff[i] = 0; cwRank[i] = 0; }
  const find = (u) => {
    let r = u, p = 0;
    while (cwPar[r] !== r) { p ^= cwDiff[r]; r = cwPar[r]; }
    let cur = u, acc = p;
    while (cwPar[cur] !== r) {
      const nxt = cwPar[cur];
      const d = cwDiff[cur];
      cwPar[cur] = r;
      cwDiff[cur] = acc;
      acc ^= d;
      cur = nxt;
    }
    return r;
  };
  const link = (u, v, xor) => {
    const ru = find(u), rv = find(v);
    const pu = cwDiff[u], pv = cwDiff[v];
    if (ru === rv) return (pu ^ pv) === xor;
    if (rv === EXT || (ru !== EXT && cwRank[ru] < cwRank[rv])) {
      cwPar[ru] = rv; cwDiff[ru] = pu ^ pv ^ xor;
    } else {
      cwPar[rv] = ru; cwDiff[rv] = pu ^ pv ^ xor;
      if (ru !== EXT && cwRank[ru] === cwRank[rv]) cwRank[ru]++;
    }
    return true;
  };
  const e = stBase.e;
  const nEdges = _cwEdgeX.length;
  if (cwUnk.length < nEdges) cwUnk = new Int32Array(nEdges);
  let nUnk = 0;
  for (let i = 0; i < nEdges; i++) {
    const ev = e[_cwEdgeX[i]];
    if (ev === E_UNKNOWN) { cwUnk[nUnk++] = i; continue; }
    if (!link(_cwEdgeFA[i], _cwEdgeFB[i], ev === E_ON ? 1 : 0)) return null;
  }
  for (let i = 0; i < _cwAnchorF.length; i++) {
    if (!link(EXT, _cwAnchorF[i], _cwAnchorWant[i])) return null;
  }
  return {
    P,
    V,
    par: cwPar.slice(0, V),
    diff: cwDiff.slice(0, V),
    rank: cwRank.slice(0, V),
    unk: cwUnk.slice(0, nUnk),
  };
}

export function setCastleParityBase(snap) {
  activeCastleBaseSnap = snap;
}
let lastParityBadIdx = 0;

// Zero-allocation scratch arrays for partitionCastleRay / propagateCastleMedium
const GRP_SINGLE = 0, GRP_RUN = 1, GRP_EXACT1 = 2, GRP_MAX1 = 3;
const GRP_CROSS_EXACT1 = 4, GRP_CROSS_MAX1 = 5, GRP_CROSS_MIN1 = 6;
let rbUnks = new Int32Array(64);
let rbKind = new Uint8Array(64);
let rbStart = new Int16Array(64);
let rbLen = new Int16Array(64);
let rbMin = new Int16Array(64);
let rbMax = new Int16Array(64);
let rbPerp = new Int32Array(64);
let dpFwd = new Uint8Array(1024);
let dpBwd = new Uint8Array(1024);
let dpForcedE = new Int32Array(64);
let dpForcedV = new Uint8Array(64);
let dpPairMask = new Uint8Array(64);
const rbSummary = { nUnk: 0, rem: 0, ng: 0, minTotal: 0, maxTotal: 0, oddIdx: -1, oddCount: 0 };

function ensureRbScratch(len) {
  if (rbUnks.length < len) {
    const cap = Math.max(len, rbUnks.length * 2);
    rbUnks = new Int32Array(cap);
    rbKind = new Uint8Array(cap);
    rbStart = new Int16Array(cap);
    rbLen = new Int16Array(cap);
    rbMin = new Int16Array(cap);
    rbMax = new Int16Array(cap);
    rbPerp = new Int32Array(cap);
    dpForcedE = new Int32Array(cap);
    dpForcedV = new Uint8Array(cap);
    dpPairMask = new Uint8Array(cap);
  }
  const needDp = len * (len + 1) * 2;
  if (dpFwd.length < needDp) {
    const cap = Math.max(needDp, dpFwd.length * 2);
    dpFwd = new Uint8Array(cap);
    dpBwd = new Uint8Array(cap);
  }
}

/**
 * Check a complete closed loop `e` (E_ON=1 marks) against all Castle Wall constraints.
 * Returns the exact index `k` of the first violated Castle Wall tile (ray count OR W/B parity),
 * or -1 if every Castle Wall tile is satisfied.
 */
export function firstUnsatisfiedCastle(P, e) {
  if (!P.hasCastle) return -1;
  if (P.castleImpossible) return 0;
  const { castle } = P;
  for (let k = 0; k < castle.length; k++) {
    const cw = castle[k];
    if (!cw.dir) continue;
    let on = 0;
    const es = cw.edges;
    for (let j = 0; j < es.length; j++) if (e[es[j]] === E_ON) on++;
    if (on !== cw.n) return k;
  }
  if (!P.hasCastleWalls) return -1;
  const satPar = computeClosedLoopParity(P, e, -1);
  if (!satPar) return 0;
  for (let k = 0; k < castle.length; k++) {
    const cw = castle[k];
    if (cw.wall === 'G') continue;
    const want = cw.wall === 'W' ? 1 : 0;
    const got = cw.isExterior ? 0 : satPar[cw.face];
    if (got !== want) return k;
  }
  return -1;
}

/**
 * Check whether a complete closed loop `e` (E_ON=1 marks) satisfies all Castle Wall constraints.
 */
function isCastleSatisfied(P, e) {
  return firstUnsatisfiedCastle(P, e) < 0;
}

/**
 * Incremental propagation for one numbered Castle Wall clue during exact search.
 * Returns false on contradiction.
 */
export function propagateCastleClue(P, st, ci, setEdge) {
  const cw = P.castle[ci];
  if (!cw.dir) return true;
  const e = st.e, es = cw.edges, len = es.length;
  let on = 0, unk = 0;
  for (let j = 0; j < len; j++) {
    const v = e[es[j]];
    if (v === E_ON) on++;
    else if (v === E_UNKNOWN) unk++;
  }
  if (on > cw.n || on + unk < cw.n) return false;
  if (unk === 0) return true;
  if (on === cw.n) {
    for (let j = 0; j < len; j++) if (e[es[j]] === E_UNKNOWN && !setEdge(es[j], E_OFF)) return false;
  } else if (on + unk === cw.n) {
    for (let j = 0; j < len; j++) if (e[es[j]] === E_UNKNOWN && !setEdge(es[j], E_ON)) return false;
  }
  return true;
}

/**
 * Fast dual-face Inside/Outside union-find for Castle Wall exact propagation.
 * Uses precomputed flat active-edge canonical face tables (zero div/mod).
 * Pass `setEdge = null` for contradiction-only checks (skips Pass 2 completely).
 * Returns false on contradiction (setting `lastParityBadIdx` to the offending W/B tile).
 */
export function propagateCastleParity(P, st, setEdge) {
  if (!P.hasCastleWalls) return true;
  if (P.castleImpossible) { lastParityBadIdx = 0; return false; }
  const { rows, cols, _cwEdgeX, _cwEdgeFA, _cwEdgeFB, _cwAnchorF, _cwAnchorWant, _cwAnchorK } = P;
  if (!_cwEdgeX) return true;
  const F = (rows - 1) * (cols - 1), EXT = F, V = F + 1;
  const snap = setEdge && activeCastleBaseSnap && activeCastleBaseSnap.P === P ? activeCastleBaseSnap : null;
  if (cwPar.length < V) {
    cwPar = new Int32Array(V);
    cwDiff = new Uint8Array(V);
    cwRank = new Uint8Array(V);
    cwCompBad = new Uint8Array(V);
    cwCompSeen = new Int8Array(V);
  }
  if (snap) {
    cwPar.set(snap.par);
    cwDiff.set(snap.diff);
    cwRank.set(snap.rank);
  } else {
    for (let i = 0; i < V; i++) { cwPar[i] = i; cwDiff[i] = 0; cwRank[i] = 0; }
  }
  if (!setEdge) {
    cwCompBad.fill(0, 0, V);
    cwCompSeen.fill(-1, 0, V);
  }
  const find = (u) => {
    let r = u, p = 0;
    while (cwPar[r] !== r) { p ^= cwDiff[r]; r = cwPar[r]; }
    let cur = u, acc = p;
    while (cwPar[cur] !== r) {
      const nxt = cwPar[cur];
      const d = cwDiff[cur];
      cwPar[cur] = r;
      cwDiff[cur] = acc;
      acc ^= d;
      cur = nxt;
    }
    return r;
  };
  const link = (u, v, xor) => {
    const ru = find(u), rv = find(v);
    const pu = cwDiff[u], pv = cwDiff[v];
    if (ru === rv) return (pu ^ pv) === xor;
    if (rv === EXT || (ru !== EXT && cwRank[ru] < cwRank[rv])) {
      cwPar[ru] = rv;
      cwDiff[ru] = pu ^ pv ^ xor;
      if (!setEdge) cwCompBad[rv] |= cwCompBad[ru];
    } else {
      cwPar[rv] = ru;
      cwDiff[rv] = pu ^ pv ^ xor;
      if (ru !== EXT && cwRank[ru] === cwRank[rv]) cwRank[ru]++;
      if (!setEdge) cwCompBad[ru] |= cwCompBad[rv];
    }
    return true;
  };

  // Link all known ON/OFF active edges first (capturing unknown edge indices for Pass 2 if setEdge is provided)
  const e = st.e;
  const nEdges = _cwEdgeX.length;
  let nUnk = 0;
  if (setEdge && cwUnk.length < nEdges) cwUnk = new Int32Array(nEdges);
  if (snap) {
    const sUnk = snap.unk;
    for (let j = 0; j < sUnk.length; j++) {
      const i = sUnk[j];
      const ev = e[_cwEdgeX[i]];
      if (ev === E_UNKNOWN) {
        cwUnk[nUnk++] = i;
        continue;
      }
      if (!link(_cwEdgeFA[i], _cwEdgeFB[i], ev === E_ON ? 1 : 0)) {
        lastParityBadIdx = _cwAnchorK.length ? _cwAnchorK[0] : 0;
        return false;
      }
    }
    // Anchors are already linked in `snap`, jump directly to Pass 2 edge forcing
    for (let j = 0; j < nUnk; j++) {
      const i = cwUnk[j];
      const a = _cwEdgeFA[i], b = _cwEdgeFB[i];
      if (find(a) === find(b)) {
        const want = (cwDiff[a] ^ cwDiff[b]) ? E_ON : E_OFF;
        if (!setEdge(_cwEdgeX[i], want)) {
          lastParityBadIdx = _cwAnchorK.length ? _cwAnchorK[0] : 0;
          return false;
        }
      }
    }
    return true;
  }
  for (let i = 0; i < nEdges; i++) {
    const ev = e[_cwEdgeX[i]];
    if (ev === E_UNKNOWN) {
      if (setEdge) cwUnk[nUnk++] = i;
      continue;
    }
    const a = _cwEdgeFA[i], b = _cwEdgeFB[i];
    if (!link(a, b, ev === E_ON ? 1 : 0)) {
      if (setEdge) {
        lastParityBadIdx = _cwAnchorK.length ? _cwAnchorK[0] : 0;
        return false;
      }
      // In contradiction-only mode (castleContradiction), mark this edge-edge conflicted component
      // rather than falsely blaming an innocent W/B Castle Wall tile or hijacking unanchored pocket parity!
      cwCompBad[find(a)] = 1;
    }
  }

  if (!setEdge) {
    // Only report a Castle Wall parity contradiction when a W/B anchor actually conflicts in a non-corrupted component
    const extRoot = find(EXT);
    const extBad = cwCompBad[extRoot];
    for (let i = 0; i < _cwAnchorF.length; i++) {
      const f = _cwAnchorF[i], want = _cwAnchorWant[i];
      const r = find(f);
      if (cwCompBad[r]) continue;
      if (r === extRoot) {
        if (!extBad && (cwDiff[f] ^ cwDiff[EXT]) !== want) {
          lastParityBadIdx = _cwAnchorK[i];
          return false;
        }
      } else {
        const eff = cwDiff[f] ^ want;
        const prev = cwCompSeen[r];
        if (prev < 0) cwCompSeen[r] = eff;
        else if (prev !== eff) {
          lastParityBadIdx = _cwAnchorK[i];
          return false;
        }
      }
    }
    return true;
  }

  // Anchor White (1) and Black (0) Castle Wall holes after edges
  for (let i = 0; i < _cwAnchorF.length; i++) {
    if (!link(EXT, _cwAnchorF[i], _cwAnchorWant[i])) {
      lastParityBadIdx = _cwAnchorK[i];
      return false;
    }
  }

  // Pass 2: force any unknown active edge whose two flanking faces are in the same parity component
  for (let j = 0; j < nUnk; j++) {
    const i = cwUnk[j];
    const a = _cwEdgeFA[i], b = _cwEdgeFB[i];
    if (find(a) === find(b)) {
      const want = (cwDiff[a] ^ cwDiff[b]) ? E_ON : E_OFF;
      if (!setEdge(_cwEdgeX[i], want)) return false;
    }
  }
  return true;
}

/**
 * Check whether closing `closingEdge` (currently UNKNOWN -> ON) would leave any Castle Wall
 * constraint unsatisfied (wrong arrow count, or wrong W/B inside/outside parity).
 * Returns the exact first unsatisfied castle index, or -1 if all match.
 */
export function firstUnsatisfiedCastleOnClose(P, st, closingEdge) {
  if (!P.hasCastle) return -1;
  const e = st.e;
  const prev = e[closingEdge];
  e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedCastle(P, e);
  e[closingEdge] = prev;
  return bad;
}

/** Contradiction check for `js/imagine.js` lookahead (ray counts, ray-diff, ray-bound, and W/B parity). */
export function castleContradiction(P, st, scopeCastles = null) {
  if (!P.hasCastle) return null;
  if (P.castleImpossible) return { kind: 'castleBroken', castleIdx: 0, over: false };
  const { castle } = P;
  const e = st.e;
  for (let k = 0; k < castle.length; k++) {
    if (scopeCastles && !scopeCastles[k]) continue;
    const cw = castle[k];
    if (!cw.dir) continue;
    let on = 0, unk = 0;
    const es = cw.edges;
    for (let j = 0; j < es.length; j++) {
      const v = e[es[j]];
      if (v === E_ON) on++;
      else if (v === E_UNKNOWN) unk++;
    }
    if (on > cw.n) return { kind: 'castleBroken', castleIdx: k, over: true };
    if (on + unk < cw.n) return { kind: 'castleBroken', castleIdx: k, over: false };
  }
  const pairs = P._castleRayDiffPairs;
  if (pairs && pairs.length) {
    for (let p = 0; p < pairs.length; p++) {
      const pr = pairs[p];
      if (scopeCastles && !scopeCastles[pr.i] && !scopeCastles[pr.j]) continue;
      const es = pr.edges;
      let on = 0, unk = 0;
      for (let j = 0; j < es.length; j++) {
        const v = e[es[j]];
        if (v === E_ON) on++;
        else if (v === E_UNKNOWN) unk++;
      }
      if (on > pr.diff) return { kind: 'castleBroken', castleIdx: pr.i, over: true };
      if (on + unk < pr.diff) return { kind: 'castleBroken', castleIdx: pr.i, over: false };
    }
  }
  for (let k = 0; k < castle.length; k++) {
    if (scopeCastles && !scopeCastles[k]) continue;
    const rc = propagateCastleRayBoundOne(P, st, k, null);
    if (rc < 0) return { kind: 'castleBroken', castleIdx: k, over: rc === -1 };
  }
  if (P.hasCastleWalls) {
    if (!propagateCastleParity(P, st, null)) {
      return { kind: 'castleParity', castleIdx: lastParityBadIdx };
    }
  }
  return null;
}

// ------------------------------------------------------------ UI Auto-X & live error states

/** Auto-X bookkeeping for Castle Wall: 0 rays and satisfied rays cross out remaining parallel edges. */
function autoXCastle(P, w, add) {
  if (!P.hasCastle) return false;
  const { castle } = P;
  let changed = false;
  for (let k = 0; k < castle.length; k++) {
    const cw = castle[k];
    if (!cw.dir) continue;
    const es = cw.edges;
    let on = 0;
    for (let j = 0; j < es.length; j++) if (w[es[j]] === 1) on++;
    if (on === cw.n) {
      for (let j = 0; j < es.length; j++) {
        const x = es[j];
        if (w[x] !== 1 && add(x)) changed = true;
      }
    }
  }
  return changed;
}

/**
 * Live error feedback for Castle Wall tiles from player marks alone (never looks at stored solution).
 * Returns array of 'bad' | '' per tile in P.castle.
 */
export function castleStates(P, marks) {
  if (!P.hasCastle) return [];
  const { castle, rows, cols, N, numEdges, edgeA, edgeB } = P;
  const e = marks.edges;
  const out = new Array(castle.length).fill('');

  // 1. Vertex degrees & closed-cycle components from drawn segments (e[x] === 1)
  const deg = new Uint8Array(N);
  const vPar = new Int32Array(N);
  for (let i = 0; i < N; i++) vPar[i] = i;
  const vFind = (u) => { while (vPar[u] !== u) { vPar[u] = vPar[vPar[u]]; u = vPar[u]; } return u; };
  let totalOn = 0;
  for (let x = 0; x < numEdges; x++) {
    if (e[x] !== 1) continue;
    const a = edgeA[x], b = edgeB[x];
    if (a < 0) continue;
    totalOn++;
    deg[a]++; deg[b]++;
    const ra = vFind(a), rb = vFind(b);
    if (ra !== rb) vPar[Math.max(ra, rb)] = Math.min(ra, rb);
  }

  const closedCompRoots = [];
  let singleClosedLoop = false;
  if (totalOn > 0) {
    const compClosed = new Map();
    const compCount = new Map();
    for (let x = 0; x < numEdges; x++) {
      if (e[x] !== 1) continue;
      const a = edgeA[x], b = edgeB[x];
      if (a < 0) continue;
      const r = vFind(a);
      compCount.set(r, (compCount.get(r) || 0) + 1);
      if (!compClosed.has(r)) compClosed.set(r, true);
      if (deg[a] !== 2 || deg[b] !== 2) compClosed.set(r, false);
    }
    for (const [r, isCl] of compClosed) {
      if (isCl) {
        closedCompRoots.push(r);
        if (compCount.get(r) === totalOn) singleClosedLoop = true;
      }
    }
  }

  // Effective edge state: blank edges incident to a vertex with deg >= 2 cannot be turned ON
  const effE = new Int8Array(numEdges);
  for (let x = 0; x < numEdges; x++) {
    const v = e[x];
    if (v === 0 && edgeA[x] >= 0 && (deg[edgeA[x]] >= 2 || deg[edgeB[x]] >= 2)) effE[x] = E_OFF;
    else effE[x] = v;
  }
  const effSt = { e: effE, cell: P.isVoid || new Uint8Array(N) };

  // 2. Numbered arrow checks: direct count, deg-blocked availability, single-closed-loop exact match, and local ray bounds
  const rayDone = new Uint8Array(castle.length);
  for (let k = 0; k < castle.length; k++) {
    const cw = castle[k];
    if (!cw.dir) continue;
    let on = 0, avail = 0;
    const es = cw.edges;
    for (let j = 0; j < es.length; j++) {
      const x = es[j];
      const v = e[x];
      if (v === 1) on++;
      else if (v === 0 && effE[x] === 0) avail++;
    }
    if (on > cw.n || on + avail < cw.n || (singleClosedLoop && on !== cw.n)) {
      out[k] = 'bad';
    } else if (propagateCastleRayBoundOne(P, effSt, k, null) < 0) {
      out[k] = 'bad';
    } else if (on === cw.n && avail === 0) {
      rayDone[k] = 1;
    }
  }

  // 2b. Collinear same-direction ray-diff pairs (gap count directly exceeded or starved)
  const diffPairs = P._castleRayDiffPairs;
  if (diffPairs && diffPairs.length) {
    for (let p = 0; p < diffPairs.length; p++) {
      const pr = diffPairs[p];
      const es = pr.edges;
      let on = 0, avail = 0;
      for (let j = 0; j < es.length; j++) {
        const x = es[j];
        const v = e[x];
        if (v === 1) on++;
        else if (v === 0 && effE[x] === 0) avail++;
      }
      if (on > pr.diff || on + avail < pr.diff) {
        out[pr.i] = 'bad';
        out[pr.j] = 'bad';
      }
    }
  }

  // 3. Inside/Outside parity checks for White/Black tiles
  if (P.hasCastleWalls && P._cwEdgeX) {
    const { _cwEdgeX, _cwEdgeFA, _cwEdgeFB, _cwAnchorF, _cwAnchorWant, _cwAnchorK } = P;
    const F = (rows - 1) * (cols - 1), EXT = F, V = F + 1;

    // 3a. Direct single-edge wall boundary violations (immune to unrelated parity conflicts)
    const wallGroups = P._castleWallGroups;
    if (wallGroups && wallGroups.length) {
      for (let g = 0; g < wallGroups.length; g++) {
        const gr = wallGroups[g];
        const wantOn = gr.info.val === E_ON;
        let broken = false;
        for (let j = 0; j < gr.edges.length; j++) {
          const ev = effE[gr.edges[j]];
          if ((wantOn && ev === 2) || (!wantOn && ev === 1)) { broken = true; break; }
        }
        if (broken) {
          for (const idx of gr.info.castleIdxs) out[idx] = 'bad';
          for (const idx of gr.info.castleIdxs2) out[idx] = 'bad';
        }
      }
    }

    // 3b. Closed-loop Jordan-curve parity (catches White outside / Black inside even with no X's placed!)
    if (closedCompRoots.length > 0) {
      // Build dual adjacency over all active edges once for exact cycle-interior BFS
      const adjOff = new Int32Array(V + 1);
      for (let i = 0; i < _cwEdgeX.length; i++) {
        adjOff[_cwEdgeFA[i] + 1]++;
        adjOff[_cwEdgeFB[i] + 1]++;
      }
      for (let i = 0; i < V; i++) adjOff[i + 1] += adjOff[i];
      const adjTo = new Int32Array(adjOff[V]);
      const adjEx = new Int32Array(adjOff[V]);
      const pos = adjOff.slice(0, V);
      for (let i = 0; i < _cwEdgeX.length; i++) {
        const a = _cwEdgeFA[i], b = _cwEdgeFB[i], x = _cwEdgeX[i];
        adjTo[pos[a]] = b; adjEx[pos[a]++] = x;
        adjTo[pos[b]] = a; adjEx[pos[b]++] = x;
      }
      const q = new Int32Array(V);
      const vis = new Int8Array(V);
      const checkCycle = (onlyRoot) => {
        vis.fill(-1);
        vis[EXT] = 0;
        let qh = 0, qt = 0;
        q[qt++] = EXT;
        while (qh < qt) {
          const u = q[qh++];
          const pu = vis[u];
          const s = adjOff[u], end = adjOff[u + 1];
          for (let j = s; j < end; j++) {
            const v = adjTo[j];
            if (vis[v] >= 0) continue;
            const x = adjEx[j];
            const cross = e[x] === 1 && (onlyRoot < 0 || vFind(edgeA[x]) === onlyRoot) ? 1 : 0;
            vis[v] = pu ^ cross;
            q[qt++] = v;
          }
        }
        for (let i = 0; i < _cwAnchorF.length; i++) {
          const f = _cwAnchorF[i], want = _cwAnchorWant[i], k = _cwAnchorK[i];
          if (vis[f] < 0) continue;
          if (onlyRoot < 0) {
            if (vis[f] !== want) out[k] = 'bad';
          } else if (want === 0 && vis[f] === 1) {
            // Black tile trapped strictly inside a closed drawn cycle
            out[k] = 'bad';
          }
        }
      };
      if (singleClosedLoop) checkCycle(-1);
      else for (const r of closedCompRoots) checkCycle(r);
    }

    // 3c. Parity DSU across drawn lines (1) and X's / deg-2-blocked edges (2)
    const par = new Int32Array(V);
    const diff = new Uint8Array(V);
    const compBad = new Uint8Array(V);
    for (let i = 0; i < V; i++) par[i] = i;
    const find = (u) => {
      let r = u, p = 0;
      while (par[r] !== r) { p ^= diff[r]; r = par[r]; }
      let cur = u, acc = p;
      while (par[cur] !== r) {
        const nxt = par[cur], d = diff[cur];
        par[cur] = r; diff[cur] = acc; acc ^= d; cur = nxt;
      }
      return r;
    };
    const link = (u, v, xor) => {
      const ru = find(u), rv = find(v);
      const pu = diff[u], pv = diff[v];
      if (ru === rv) {
        if ((pu ^ pv) !== xor) compBad[ru] = 1;
        return;
      }
      const bad = compBad[ru] | compBad[rv];
      if (rv === EXT) { par[ru] = rv; diff[ru] = pu ^ pv ^ xor; compBad[rv] = bad; }
      else { par[rv] = ru; diff[rv] = pu ^ pv ^ xor; compBad[ru] = bad; }
    };
    const parMark = (x) => {
      const v = e[x];
      if (v === 1 || v === 2) return v;
      if (v === 0 && edgeA[x] >= 0 && (deg[edgeA[x]] === 2 || deg[edgeB[x]] === 2)) return 2;
      return 0;
    };
    for (let i = 0; i < _cwEdgeX.length; i++) {
      const ev = parMark(_cwEdgeX[i]);
      if (ev !== 1 && ev !== 2) continue;
      link(_cwEdgeFA[i], _cwEdgeFB[i], ev === 1 ? 1 : 0);
    }
    const extRoot = find(EXT);
    const compWall = new Map(); // root -> { eff, idxs, bad }
    const skippedBad = [];
    for (let i = 0; i < _cwAnchorF.length; i++) {
      const f = _cwAnchorF[i], want = _cwAnchorWant[i], k = _cwAnchorK[i];
      const r = find(f);
      if (compBad[r]) {
        if (out[k] !== 'bad' && f !== EXT) skippedBad.push(i);
        continue;
      }
      if (r === extRoot) {
        if ((diff[f] ^ diff[EXT]) !== want) out[k] = 'bad';
      } else {
        const eff = diff[f] ^ want;
        const prev = compWall.get(r);
        if (!prev) compWall.set(r, { eff, idxs: [k], bad: false });
        else {
          prev.idxs.push(k);
          if (prev.eff !== eff) prev.bad = true;
        }
      }
    }
    for (const rec of compWall.values()) {
      if (rec.bad) for (const idx of rec.idxs) out[idx] = 'bad';
    }

    // 3d. Sink-BFS fallback for tiles in a conflicted component: pin EXT = OUT (bit 1) and never expand
    // through `f_k` itself, so a tile with BOTH a valid path and an invalid path from EXT still flags bad,
    // while innocent tiles next to an unrelated edge-cycle conflict remain unflagged.
    if (skippedBad.length > 0) {
      const mOff = new Int32Array(V + 1);
      for (let i = 0; i < _cwEdgeX.length; i++) {
        const ev = parMark(_cwEdgeX[i]);
        if (ev !== 1 && ev !== 2) continue;
        mOff[_cwEdgeFA[i] + 1]++;
        mOff[_cwEdgeFB[i] + 1]++;
      }
      for (let i = 0; i < V; i++) mOff[i + 1] += mOff[i];
      const mTo = new Int32Array(mOff[V]);
      const mXor = new Uint8Array(mOff[V]);
      const pos = mOff.slice(0, V);
      for (let i = 0; i < _cwEdgeX.length; i++) {
        const ev = parMark(_cwEdgeX[i]);
        if (ev !== 1 && ev !== 2) continue;
        const a = _cwEdgeFA[i], b = _cwEdgeFB[i], xr = ev === 1 ? 1 : 0;
        mTo[pos[a]] = b; mXor[pos[a]++] = xr;
        mTo[pos[b]] = a; mXor[pos[b]++] = xr;
      }
      const mask = new Uint8Array(V);
      const qU = new Int32Array(V * 2);
      const qB = new Uint8Array(V * 2);
      for (let si = 0; si < skippedBad.length; si++) {
        const ai = skippedBad[si];
        const fk = _cwAnchorF[ai], want = _cwAnchorWant[ai], k = _cwAnchorK[ai];
        if (out[k] === 'bad') continue;
        mask.fill(0);
        mask[EXT] = 1; // bit 0 = OUT (0), bit 1 = IN (1)
        let qh = 0, qt = 0;
        qU[qt] = EXT; qB[qt++] = 1;
        while (qh < qt) {
          const u = qU[qh], bit = qB[qh++];
          const s = mOff[u], end = mOff[u + 1];
          for (let j = s; j < end; j++) {
            const v = mTo[j];
            if (v === EXT || v === fk) continue;
            const nb = mXor[j] ? (bit === 1 ? 2 : 1) : bit;
            if (mask[v] & nb) continue;
            mask[v] |= nb;
            qU[qt] = v; qB[qt++] = nb;
          }
        }
        const s = mOff[fk], end = mOff[fk + 1];
        for (let j = s; j < end; j++) {
          const u = mTo[j];
          const mu = mask[u];
          if (mu !== 1 && mu !== 2) continue;
          const parU = mu === 2 ? 1 : 0;
          if ((parU ^ mXor[j]) !== want) { out[k] = 'bad'; break; }
        }
      }
    }
  }
  // 4. Mark numbered arrows whose ray is fully decided with exact count as 'done' (never overriding 'bad')
  for (let k = 0; k < castle.length; k++) {
    if (out[k] === '' && rayDone[k]) out[k] = 'done';
  }
  return out;
}

// ------------------------------------------------------------ Human-style solving rules

function evalCastleZeroOne(cw, k, e) {
  if (!cw.dir || cw.n !== 0) return null;
  let sets = null;
  const es = cw.edges;
  for (let j = 0; j < es.length; j++) {
    if (e[es[j]] === E_UNKNOWN) {
      if (!sets) sets = [];
      sets.push(['e', es[j], E_OFF]);
    }
  }
  return sets ? { sets, info: { castleIdx: k, cell: cw.cell, dir: cw.dir, n: 0 } } : null;
}

function evalCastleCountOne(cw, k, e) {
  if (!cw.dir || cw.n === 0) return null;
  const es = cw.edges;
  let on = 0, unk = 0;
  for (let j = 0; j < es.length; j++) {
    const v = e[es[j]];
    if (v === E_ON) on++;
    else if (v === E_UNKNOWN) unk++;
  }
  if (unk === 0 || (on !== cw.n && on + unk !== cw.n)) return null;
  const val = on === cw.n ? E_OFF : E_ON;
  const sets = [];
  for (let j = 0; j < es.length; j++) {
    if (e[es[j]] === E_UNKNOWN) sets.push(['e', es[j], val]);
  }
  return sets.length
    ? { sets, info: { castleIdx: k, cell: cw.cell, dir: cw.dir, n: cw.n, mode: val === E_ON ? 'fill' : 'done' } }
    : null;
}

function evalCastleWallGroup(gr, e) {
  const es = gr.edges;
  let sets = null;
  for (let j = 0; j < es.length; j++) {
    if (e[es[j]] === E_UNKNOWN) {
      if (!sets) sets = [];
      sets.push(['e', es[j], gr.info.val]);
    }
  }
  return sets ? { sets, info: gr.info } : null;
}

function evalCastleRayDiffPair(pr, e) {
  const es = pr.edges;
  let on = 0, unk = 0;
  for (let k = 0; k < es.length; k++) {
    const v = e[es[k]];
    if (v === E_ON) on++;
    else if (v === E_UNKNOWN) unk++;
  }
  if (unk === 0 || (on !== pr.diff && on + unk !== pr.diff)) return null;
  const val = on === pr.diff ? E_OFF : E_ON;
  const sets = [];
  for (let k = 0; k < es.length; k++) {
    if (e[es[k]] === E_UNKNOWN) sets.push(['e', es[k], val]);
  }
  if (!sets.length) return null;
  return {
    sets,
    info: {
      castleIdx: pr.i, castleIdx2: pr.j, cell: pr.cell1, cell2: pr.cell2,
      dir: pr.dir, n1: pr.n1, n2: pr.n2, diff: pr.diff, mode: val === E_ON ? 'fill' : 'done',
    },
  };
}

/** Beginner Rule 1: a 0 arrow crosses out every parallel segment along its ray. */
function findCastleZero(P, st) {
  if (!P.hasCastle) return [];
  const { castle } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < castle.length; k++) {
    const res = evalCastleZeroOne(castle[k], k, e);
    if (res) out.push(res);
  }
  return out;
}

/** Beginner Rule 2: ray count completion (on === n -> X rest; on + unk === n -> draw rest). */
function findCastleCount(P, st) {
  if (!P.hasCastle) return [];
  const { castle } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < castle.length; k++) {
    const res = evalCastleCountOne(castle[k], k, e);
    if (res) out.push(res);
  }
  return out;
}

/**
 * Beginner Rule 3: direct 1-hop Inside/Outside wall edge (uses precomputed static boundary groups).
 */
function findCastleWallEdge(P, st) {
  const groups = P._castleWallGroups;
  if (!groups || !groups.length) return [];
  const e = st.e;
  const out = [];
  for (let i = 0; i < groups.length; i++) {
    const res = evalCastleWallGroup(groups[i], e);
    if (res) out.push(res);
  }
  return out;
}

/**
 * Medium Rule 4: collinear same-direction ray difference (uses precomputed collinear suffix pairs).
 */
function findCastleRayDiff(P, st) {
  const pairs = P._castleRayDiffPairs;
  if (!pairs || !pairs.length) return [];
  const e = st.e;
  const out = [];
  for (let p = 0; p < pairs.length; p++) {
    const res = evalCastleRayDiffPair(pairs[p], e);
    if (res) out.push(res);
  }
  return out;
}

// Hoisted helpers for findCastleRayBound / propagateCastleMedium
function cwIsBlk(ed, nb, e, cell, v, d) {
  const x = ed[v * 4 + d];
  if (x < 0 || e[x] === E_OFF) return true;
  const j = nb[v * 4 + d];
  return j < 0 || cell[j] === OFF;
}
function cwIsOn(ed, e, v, d) {
  const x = ed[v * 4 + d];
  return x >= 0 && e[x] === E_ON;
}
function cwSharedVert(edgeA, edgeB, xA, xB) {
  const a1 = edgeA[xA], b1 = edgeB[xA];
  const a2 = edgeA[xB], b2 = edgeB[xB];
  if (a1 === a2 || a1 === b2) return a1;
  if (b1 === a2 || b1 === b2) return b1;
  return -1;
}

/**
 * Zero-allocation ray partitioner shared by `evalCastleRayBoundOne`, `propagateCastleRayBoundOne`,
 * and `findCastleCrossRay`. Populates `rbUnks`..`rbPerp` and returns `rbSummary`, or `null` if skipped.
 */
function partitionCastleRay(P, st, cw, allowExtreme, crossByVert = null, usedCross = null) {
  const { ed, nb, edgeA, edgeB } = P;
  const e = st.e, cell = st.cell;
  const es = cw.edges;
  ensureRbScratch(es.length);
  let on = 0, nUnk = 0;
  for (let j = 0; j < es.length; j++) {
    const x = es[j];
    const v = e[x];
    if (v === E_ON) on++;
    else if (v === E_UNKNOWN) rbUnks[nUnk++] = x;
  }
  const rem = cw.n - on;
  if (nUnk <= 1 || rem < 0 || rem > nUnk) return null;
  if (!allowExtreme && (rem === 0 || rem === nUnk)) return null;
  if (crossByVert && nUnk < 3) return null;

  const p0 = (cw.d + 1) & 3, p1 = (cw.d + 3) & 3;
  const horizB = (cw.d & 1) === 1;
  if (crossByVert) {
    let hasCross = false;
    for (let j = 0; j + 1 < nUnk; j++) {
      const sv = cwSharedVert(edgeA, edgeB, rbUnks[j], rbUnks[j + 1]);
      if (sv < 0) continue;
      const cp = crossByVert.get(sv);
      if (cp && cp.horizSrc !== horizB) { hasCross = true; break; }
    }
    if (!hasCross) return null;
  }

  let ng = 0;
  let i = 0;
  while (i < nUnk) {
    if (i + 1 < nUnk) {
      const sv = cwSharedVert(edgeA, edgeB, rbUnks[i], rbUnks[i + 1]);
      if (sv >= 0) {
        const on0 = cwIsOn(ed, e, sv, p0), on1 = cwIsOn(ed, e, sv, p1);
        if (on0 !== on1) {
          const otherBlk = on0 ? cwIsBlk(ed, nb, e, cell, sv, p1) : cwIsBlk(ed, nb, e, cell, sv, p0);
          rbKind[ng] = otherBlk ? GRP_EXACT1 : GRP_MAX1;
          rbStart[ng] = i;
          rbLen[ng] = 2;
          rbMin[ng] = otherBlk ? 1 : 0;
          rbMax[ng] = 1;
          rbPerp[ng] = otherBlk ? -1 : (on0 ? ed[sv * 4 + p1] : ed[sv * 4 + p0]);
          ng++;
          i += 2;
          continue;
        }
        if (crossByVert) {
          const cp = crossByVert.get(sv);
          if (cp && cp.horizSrc !== horizB) {
            rbKind[ng] = (cp.min === 1 && cp.max === 1) ? GRP_CROSS_EXACT1 : cp.max === 1 ? GRP_CROSS_MAX1 : GRP_CROSS_MIN1;
            rbStart[ng] = i;
            rbLen[ng] = 2;
            rbMin[ng] = cp.min;
            rbMax[ng] = cp.max;
            rbPerp[ng] = -1;
            usedCross.push(cp);
            ng++;
            i += 2;
            continue;
          }
        }
      }
    }
    const start = i;
    while (i + 1 < nUnk) {
      const sv = cwSharedVert(edgeA, edgeB, rbUnks[i], rbUnks[i + 1]);
      if (sv < 0) break;
      if (!cwIsBlk(ed, nb, e, cell, sv, p0) || !cwIsBlk(ed, nb, e, cell, sv, p1)) break;
      i++;
    }
    const len = i - start + 1;
    rbKind[ng] = len >= 2 ? GRP_RUN : GRP_SINGLE;
    rbStart[ng] = start;
    rbLen[ng] = len;
    rbMin[ng] = 0;
    rbMax[ng] = len;
    rbPerp[ng] = -1;
    ng++;
    i++;
  }
  if (crossByVert && !usedCross.length) return null;

  let minTotal = 0, maxTotal = 0, oddIdx = -1, oddCount = 0;
  for (let g = 0; g < ng; g++) {
    minTotal += rbMin[g];
    maxTotal += rbMax[g];
    const kd = rbKind[g];
    if (kd === GRP_RUN || kd === GRP_SINGLE) {
      if ((rbMax[g] & 1) === 1) { oddIdx = g; oddCount++; }
    } else if (kd === GRP_MAX1 || kd === GRP_CROSS_MAX1 || kd === GRP_CROSS_MIN1) {
      oddIdx = g; oddCount++;
    }
  }
  rbSummary.nUnk = nUnk;
  rbSummary.rem = rem;
  rbSummary.ng = ng;
  rbSummary.minTotal = minTotal;
  rbSummary.maxTotal = maxTotal;
  rbSummary.oddIdx = oddIdx;
  rbSummary.oddCount = oddCount;
  return rbSummary;
}

/**
 * Emit forced deductions from the last `partitionCastleRay` result via `emit(edgeIdx, val)`.
 * `mode`: `'all'` | `'turnPair'` | `'runBound'`
 * Returns `'abort'` if `emit` returns false, otherwise the deduction reason string or `null`.
 */
function emitCastleRayBound(e, s, firstReasonOnly, allowMax1Parity, emit, mode = 'all') {
  const { rem, ng, minTotal, maxTotal, oddIdx, oddCount } = s;
  const emitGroup = (g, val) => {
    const start = rbStart[g], end = start + rbLen[g];
    for (let j = start; j < end; j++) if (!emit(rbUnks[j], val)) return false;
    return true;
  };
  let reason = null;
  if (rem === minTotal) {
    if (mode === 'runBound') return null;
    for (let g = 0; g < ng; g++) {
      if (rbMin[g] === 0 && rbMax[g] > 0 && !emitGroup(g, E_OFF)) return 'abort';
    }
    return 'turnCap';
  }
  if (rem === maxTotal) {
    if (mode === 'runBound') return null;
    for (let g = 0; g < ng; g++) {
      const kd = rbKind[g];
      if (kd === GRP_RUN || kd === GRP_SINGLE || kd === GRP_CROSS_MIN1) {
        if (!emitGroup(g, E_ON)) return 'abort';
      } else if (kd === GRP_MAX1) {
        const px = rbPerp[g];
        if (px >= 0 && e[px] === E_UNKNOWN && !emit(px, E_OFF)) return 'abort';
      }
    }
    return 'turnNeed';
  }
  if (mode === 'turnPair') return null;
  let emitted = false;
  for (let g = 0; g < ng; g++) {
    if (rbKind[g] !== GRP_RUN) continue;
    const len = rbMax[g];
    if (minTotal + len > rem && (!firstReasonOnly || !reason || reason === 'runTooLong')) {
      if (!emitGroup(g, E_OFF)) return 'abort';
      reason = 'runTooLong';
      emitted = true;
    } else if (maxTotal - len < rem && (!firstReasonOnly || !reason || reason === 'runRequired')) {
      if (!emitGroup(g, E_ON)) return 'abort';
      reason = 'runRequired';
      emitted = true;
    }
  }
  if (!emitted && oddCount === 1) {
    const kd = rbKind[oddIdx];
    const needOdd = ((rem - minTotal) & 1) === 1;
    if (kd === GRP_RUN || kd === GRP_SINGLE) {
      if (!emitGroup(oddIdx, needOdd ? E_ON : E_OFF)) return 'abort';
      return 'rayParity';
    }
    if (kd === GRP_MAX1 && allowMax1Parity) {
      if (needOdd) {
        const px = rbPerp[oddIdx];
        if (px >= 0 && e[px] === E_UNKNOWN) {
          if (!emit(px, E_OFF)) return 'abort';
          return 'rayParity';
        }
      } else {
        if (!emitGroup(oddIdx, E_OFF)) return 'abort';
        return 'rayParity';
      }
    } else if (kd === GRP_CROSS_MAX1 && !needOdd) {
      if (!emitGroup(oddIdx, E_OFF)) return 'abort';
      return 'rayParity';
    } else if (kd === GRP_CROSS_MIN1 && !needOdd) {
      if (!emitGroup(oddIdx, E_ON)) return 'abort';
      return 'rayParity';
    }
  }
  return reason;
}

function castleRayBoundRuleFor(reason) {
  if (reason === 'turnCap' || reason === 'turnNeed') return 'castleTurnPair';
  if (reason === 'turnExit' || reason === 'noTurnExit') return 'castleTurnExit';
  return 'castleRunBound';
}

/**
 * Fast O(L) exactness guard: returns `false` when `partitionCastleRay` + `emitCastleRayBound`
 * already models every constraint along `cw.edges` exactly (so `evalCastleRayDP` is provably a no-op).
 */
function rayNeedsDP(P, st, cw, s, checkExtremes) {
  if (checkExtremes && (s.rem === s.minTotal || s.rem === s.maxTotal)) return true;
  let nRuns = 0;
  for (let g = 0; g < s.ng; g++) {
    if (rbKind[g] === GRP_RUN && ++nRuns >= 2) return true;
  }
  const es = cw.edges;
  const L = es.length;
  const { ed, nb, edgeA, edgeB } = P;
  const e = st.e, cell = st.cell;
  const p0 = (cw.d + 1) & 3, p1 = (cw.d + 3) & 3;
  let prevConstrained = false, prevIsTurn = false;
  for (let i = 1; i < L; i++) {
    const sv = cwSharedVert(edgeA, edgeB, es[i - 1], es[i]);
    if (sv < 0) { prevConstrained = false; prevIsTurn = false; continue; }
    const on0 = cwIsOn(ed, e, sv, p0), on1 = cwIsOn(ed, e, sv, p1);
    const blk0 = cwIsBlk(ed, nb, e, cell, sv, p0), blk1 = cwIsBlk(ed, nb, e, cell, sv, p1);
    const perpOn = (on0 ? 1 : 0) + (on1 ? 1 : 0);
    if (perpOn === 2) {
      if (e[es[i - 1]] !== E_OFF || e[es[i]] !== E_OFF) return true;
      prevConstrained = false; prevIsTurn = false; continue;
    }
    if (cell[sv] === LOOP && perpOn === 0 && (blk0 || blk1)) return true;
    const isStraight = perpOn === 0 && blk0 && blk1;
    const isTurn = perpOn === 1;
    if (isStraight || isTurn) {
      const a = e[es[i - 1]], b = e[es[i]];
      if (a !== E_UNKNOWN || b !== E_UNKNOWN) {
        const otherBlk = isTurn ? (on0 ? blk1 : blk0) : false;
        if (!(a === E_OFF && b === E_OFF && (isStraight || !otherBlk))) return true;
        prevConstrained = false; prevIsTurn = false; continue;
      }
      if (prevConstrained && (isTurn || prevIsTurn)) return true;
      prevConstrained = true;
      prevIsTurn = isTurn;
    } else {
      prevConstrained = false;
      prevIsTurn = false;
    }
  }
  return false;
}

/**
 * Exact zero-allocation 1D DP along a single Castle Wall ray `cw` using only local vertex-degree
 * constraints at each shared ray vertex (catches coupled turn-limit + straight-corridor chains
 * that greedy left-to-right pairing in `partitionCastleRay` splits).
 * Returns:
 *   -1 if impossible because every locally valid ray assignment exceeds `cw.n`
 *   -2 if impossible (cannot reach `cw.n` or parity mismatch)
 *  >=0 count of forced unknown ray edges stored in `dpForcedE[0..cnt-1]` / `dpForcedV[0..cnt-1]`
 *      (when `wantForced` is false, returns 0 on feasible).
 */
function evalCastleRayDP(P, st, cw, wantForced) {
  const es = cw.edges;
  const L = es.length;
  if (L <= 1) return 0;
  const target = cw.n;
  if (target < 0 || target > L) return target < 0 ? -1 : -2;
  ensureRbScratch(L);
  const { ed, nb, edgeA, edgeB } = P;
  const e = st.e, cell = st.cell;
  const p0 = (cw.d + 1) & 3, p1 = (cw.d + 3) & 3;

  // Precompute 4-bit transition mask per shared vertex: bit (pv*2 + v) = pairAllowed(i, pv, v)
  for (let i = 1; i < L; i++) {
    const sv = cwSharedVert(edgeA, edgeB, es[i - 1], es[i]);
    if (sv < 0) { dpPairMask[i] = 15; continue; }
    const on0 = cwIsOn(ed, e, sv, p0), on1 = cwIsOn(ed, e, sv, p1);
    const blk0 = cwIsBlk(ed, nb, e, cell, sv, p0), blk1 = cwIsBlk(ed, nb, e, cell, sv, p1);
    const perpOn = (on0 ? 1 : 0) + (on1 ? 1 : 0);
    const perpUnk = (!on0 && !blk0 ? 1 : 0) + (!on1 && !blk1 ? 1 : 0);
    const isLoop = cell[sv] === LOOP;
    let m = 0;
    for (let pv = 0; pv <= 1; pv++) {
      for (let v = 0; v <= 1; v++) {
        const deg = pv + v + perpOn;
        if (deg <= 2 && !(deg === 1 && perpUnk === 0) && !(isLoop && deg + perpUnk < 2)) {
          m |= 1 << (pv * 2 + v);
        }
      }
    }
    dpPairMask[i] = m;
  }

  const stride = (L + 1) * 2;
  const totalBytes = L * stride;
  dpFwd.fill(0, 0, totalBytes);

  const e0 = e[es[0]];
  if (e0 !== E_ON) dpFwd[0] = 1;
  if (e0 !== E_OFF) dpFwd[(L + 1) + 1] = 1;

  for (let i = 1; i < L; i++) {
    const ev = e[es[i]];
    const allow0 = ev !== E_ON;
    const allow1 = ev !== E_OFF;
    const prevOff = (i - 1) * stride;
    const curOff = i * stride;
    const m = dpPairMask[i];
    for (let v = 0; v <= 1; v++) {
      if (v === 0 ? !allow0 : !allow1) continue;
      const cBase = curOff + v * (L + 1);
      for (let pv = 0; pv <= 1; pv++) {
        if (!(m & (1 << (pv * 2 + v)))) continue;
        const pBase = prevOff + pv * (L + 1);
        for (let c = 0; c <= i; c++) {
          if (dpFwd[pBase + c]) dpFwd[cBase + c + v] = 1;
        }
      }
    }
  }

  const lastOff = (L - 1) * stride;
  const f0 = dpFwd[lastOff + target];
  const f1 = dpFwd[lastOff + (L + 1) + target];
  if (!f0 && !f1) {
    // Determine whether every feasible assignment exceeds target (over: -1) or not (-2)
    let minAchievable = L + 1;
    for (let c = 0; c <= L; c++) {
      if (dpFwd[lastOff + c] || dpFwd[lastOff + (L + 1) + c]) { minAchievable = c; break; }
    }
    return minAchievable > target && minAchievable <= L ? -1 : -2;
  }
  if (!wantForced) return 0;

  dpBwd.fill(0, 0, totalBytes);
  if (f0) dpBwd[lastOff + target] = 1;
  if (f1) dpBwd[lastOff + (L + 1) + target] = 1;

  for (let i = L - 2; i >= 0; i--) {
    const curOff = i * stride;
    const nxtOff = (i + 1) * stride;
    const m = dpPairMask[i + 1];
    for (let pv = 0; pv <= 1; pv++) {
      const pBase = curOff + pv * (L + 1);
      for (let v = 0; v <= 1; v++) {
        if (!(m & (1 << (pv * 2 + v)))) continue;
        const cBase = nxtOff + v * (L + 1);
        const maxC = target - v;
        for (let c = 0; c <= maxC; c++) {
          if (dpFwd[pBase + c] && dpBwd[cBase + c + v]) dpBwd[pBase + c] = 1;
        }
      }
    }
  }

  let nForced = 0;
  for (let i = 0; i < L; i++) {
    const x = es[i];
    if (e[x] !== E_UNKNOWN) continue;
    const base0 = i * stride;
    const base1 = base0 + (L + 1);
    let can0 = false, can1 = false;
    for (let c = 0; c <= target; c++) {
      if (dpBwd[base0 + c]) can0 = true;
      if (dpBwd[base1 + c]) can1 = true;
      if (can0 && can1) break;
    }
    if (!can0 && can1) { dpForcedE[nForced] = x; dpForcedV[nForced++] = E_ON; }
    else if (can0 && !can1) { dpForcedE[nForced] = x; dpForcedV[nForced++] = E_OFF; }
  }
  return nForced;
}

/**
 * Evaluate ray-bound partition for one Castle Wall clue `k`.
 * `mode`: `'all'` | `'turnPair'` | `'runBound'` | `'turnExit'`
 * Returns:
 *   - `{ contradiction: true }` if `rem < minTotal || rem > maxTotal`
 *   - `{ sets, info }` if a deduction is found
 *   - `null` otherwise
 */
function evalCastleRayBoundOne(P, st, k, mode = 'all') {
  const cw = P.castle[k];
  if (!cw.dir) return null;
  const s = partitionCastleRay(P, st, cw, false);
  if (!s) return null;
  const { nUnk, rem, minTotal, maxTotal, oddCount } = s;
  if (rem < minTotal || rem > maxTotal || (oddCount === 0 && ((rem - minTotal) & 1) === 1)) {
    return { contradiction: true };
  }

  const sets = [];
  if (mode !== 'turnExit' && mode !== 'rayDP') {
    const reason = emitCastleRayBound(st.e, s, true, true, (x, val) => { sets.push(['e', x, val]); return true; }, mode);
    if (sets.length) {
      const { edgeA, edgeB } = P;
      const pivots = [];
      let runLen = 0;
      if (reason === 'turnCap' || reason === 'turnNeed') {
        for (let g = 0; g < s.ng; g++) {
          const kd = rbKind[g];
          if ((reason === 'turnCap' && kd === GRP_EXACT1) || (reason === 'turnNeed' && (kd === GRP_MAX1 || kd === GRP_EXACT1))) {
            const sv = cwSharedVert(edgeA, edgeB, rbUnks[rbStart[g]], rbUnks[rbStart[g] + 1]);
            if (sv >= 0) pivots.push(sv);
          }
        }
      } else if (reason === 'runTooLong' || reason === 'runRequired') {
        for (let g = 0; g < s.ng; g++) {
          if (rbKind[g] !== GRP_RUN) continue;
          const len = rbMax[g];
          const hit = reason === 'runTooLong' ? (minTotal + len > rem) : (maxTotal - len < rem);
          if (!hit) continue;
          runLen = len;
          const stIdx = rbStart[g];
          for (let j = 0; j + 1 < len; j++) {
            const sv = cwSharedVert(edgeA, edgeB, rbUnks[stIdx + j], rbUnks[stIdx + j + 1]);
            if (sv >= 0) pivots.push(sv);
          }
          break;
        }
      }
      return {
        sets,
        info: { castleIdx: k, cell: cw.cell, dir: cw.dir, n: cw.n, rem, reason, pivots, runLen },
      };
    }
    if (mode !== 'all') return null;
  }
  if (mode === 'rayDP' && rayNeedsDP(P, st, cw, s, false)) {
    const nDp = evalCastleRayDP(P, st, cw, true);
    if (nDp < 0) return { contradiction: true };
    if (nDp > 0) {
      for (let i = 0; i < nDp; i++) sets.push(['e', dpForcedE[i], dpForcedV[i]]);
      const { ed, nb, edgeA, edgeB } = P;
      const e = st.e, cell = st.cell;
      const p0 = (cw.d + 1) & 3, p1 = (cw.d + 3) & 3;
      const turnPivots = [], straightPivots = [];
      const es = cw.edges;
      for (let j = 0; j + 1 < es.length; j++) {
        if (e[es[j]] === E_OFF && e[es[j + 1]] === E_OFF) continue;
        const sv = cwSharedVert(edgeA, edgeB, es[j], es[j + 1]);
        if (sv < 0) continue;
        const on0 = cwIsOn(ed, e, sv, p0), on1 = cwIsOn(ed, e, sv, p1);
        const blk0 = cwIsBlk(ed, nb, e, cell, sv, p0), blk1 = cwIsBlk(ed, nb, e, cell, sv, p1);
        if (on0 !== on1) turnPivots.push(sv);
        else if (!on0 && !on1 && blk0 && blk1) straightPivots.push(sv);
      }
      return {
        sets,
        info: {
          castleIdx: k, cell: cw.cell, dir: cw.dir, n: cw.n, rem,
          reason: 'coupledChain',
          pivots: [...turnPivots, ...straightPivots],
          turnPivots,
          straightPivots,
          runLen: 0,
        },
      };
    }
  }

  // Probe unknown perpendicular exits along adjacent unknown ray edges (turnExit / noTurnExit).
  // Medium `turnExit`/`all` uses simple single-corridor bounds only; Hard `rayDP` enables exact 1D DP.
  const allowProbeDP = mode === 'rayDP';
  // Copy rbUnks before calling propagateCastleRayBoundOne inside the probe loop (shares rbUnks).
  const probeUnks = rbUnks.slice(0, nUnk);
  const { ed, nb, edgeA, edgeB } = P;
  const e = st.e, cell = st.cell;
  const p0 = (cw.d + 1) & 3, p1 = (cw.d + 3) & 3;
  for (let j = 0; j + 1 < probeUnks.length; j++) {
    const sv = cwSharedVert(edgeA, edgeB, probeUnks[j], probeUnks[j + 1]);
    if (sv < 0) continue;
    if (cwIsOn(ed, e, sv, p0) || cwIsOn(ed, e, sv, p1)) continue;
    const blk0 = cwIsBlk(ed, nb, e, cell, sv, p0);
    const blk1 = cwIsBlk(ed, nb, e, cell, sv, p1);
    if (blk0 === blk1) continue;
    const pDir = blk0 ? p1 : p0;
    const px = ed[sv * 4 + pDir];
    if (px < 0 || e[px] !== E_UNKNOWN) continue;
    e[px] = E_OFF;
    const offBad = propagateCastleRayBoundOne(P, st, k, null, allowProbeDP) < 0;
    let onBad = false;
    if (allowProbeDP) {
      e[px] = E_ON;
      onBad = propagateCastleRayBoundOne(P, st, k, null, true) < 0;
    }
    e[px] = E_UNKNOWN;
    if (offBad && onBad) return { contradiction: true };
    if (offBad) {
      sets.push(['e', px, E_ON]);
      return { sets, info: { castleIdx: k, cell: cw.cell, dir: cw.dir, n: cw.n, rem, reason: 'turnExit', vert: sv } };
    }
    if (onBad) {
      sets.push(['e', px, E_OFF]);
      return { sets, info: { castleIdx: k, cell: cw.cell, dir: cw.dir, n: cw.n, rem, reason: 'noTurnExit', vert: sv } };
    }
  }
  return null;
}

/**
 * Medium Rule 5a: forced turns & at-most-1 turn pairs along a Castle Wall ray pin its min/max capacity to rem.
 */
export function findCastleTurnPair(P, st) {
  if (!P.hasCastle) return [];
  const out = [];
  for (let k = 0; k < P.castle.length; k++) {
    const res = evalCastleRayBoundOne(P, st, k, 'turnPair');
    if (res && !res.contradiction) out.push(res);
  }
  return out;
}

/**
 * Medium Rule 5b: coupled straight corridors along a Castle Wall ray that are too long, required, or sole odd-length for parity.
 */
export function findCastleRunBound(P, st) {
  if (!P.hasCastle) return [];
  const out = [];
  for (let k = 0; k < P.castle.length; k++) {
    const res = evalCastleRayBoundOne(P, st, k, 'runBound');
    if (res && !res.contradiction) out.push(res);
  }
  return out;
}

/**
 * Medium Rule 5c: perpendicular turn exit along a Castle Wall ray forced ON/OFF to avoid an impossible coupled run.
 */
export function findCastleTurnExit(P, st) {
  if (!P.hasCastle) return [];
  const out = [];
  for (let k = 0; k < P.castle.length; k++) {
    const res = evalCastleRayBoundOne(P, st, k, 'turnExit');
    if (res && !res.contradiction) out.push(res);
  }
  return out;
}

/**
 * Hard Rule 6a: exact 1D ray DP resolving coupled chains of turn-limits + straight runs (and DP-backed turn exits).
 */
export function findCastleRayDP(P, st) {
  if (!P.hasCastle) return [];
  const out = [];
  for (let k = 0; k < P.castle.length; k++) {
    const res = evalCastleRayBoundOne(P, st, k, 'rayDP');
    if (res && !res.contradiction) out.push(res);
  }
  return out;
}

/**
 * Zero-allocation ray-bound partition & propagator for one Castle Wall clue `k`.
 * If `setEdge` is null, runs as a fast contradiction-only check.
 * Returns:
 *   -1 if `rem < minTotal` (over-committed)
 *   -2 if `rem > maxTotal` (under-capacity) or `setEdge` rejected
 *    0 if consistent (all forced edges emitted via `setEdge` when provided)
 */
function propagateCastleRayBoundOne(P, st, k, setEdge, allowDP = true) {
  const cw = P.castle[k];
  if (!cw.dir) return 0;
  const s = partitionCastleRay(P, st, cw, !setEdge);
  if (!s) return 0;
  const { rem, ng, minTotal, maxTotal, oddCount } = s;

  if (rem < minTotal) return -1;
  if (rem > maxTotal || (oddCount === 0 && ((rem - minTotal) & 1) === 1)) return -2;

  // Tightened feasibility check: coupled runs that cannot fit must contribute 0, and runs
  // whose omission starves rem must contribute their full length.
  let effMin = minTotal, effMax = maxTotal, effOdd = oddCount;
  for (let g = 0; g < ng; g++) {
    if (rbKind[g] !== GRP_RUN) continue;
    const len = rbMax[g];
    const tooLong = minTotal + len > rem;
    const required = maxTotal - len < rem;
    if (tooLong && required) return -2;
    if (tooLong) { effMax -= len; if (len & 1) effOdd--; }
    else if (required) { effMin += len; if (len & 1) effOdd--; }
  }
  if (rem < effMin) return -1;
  if (rem > effMax || (effOdd === 0 && ((rem - effMin) & 1) === 1)) return -2;
  if (!setEdge) {
    if (!allowDP || !rayNeedsDP(P, st, cw, s, false)) return 0;
    const dpRc = evalCastleRayDP(P, st, cw, false);
    return dpRc < 0 ? dpRc : 0;
  }

  let anyEmitted = false;
  const rc = emitCastleRayBound(st.e, s, false, true, (x, v) => {
    anyEmitted = true;
    return setEdge(x, v);
  });
  if (rc === 'abort') return -2;
  if (anyEmitted) return 0;
  if (!allowDP || !rayNeedsDP(P, st, cw, s, false)) return 0;
  const nDp = evalCastleRayDP(P, st, cw, true);
  if (nDp < 0) return nDp;
  for (let i = 0; i < nDp; i++) {
    if (!setEdge(dpForcedE[i], dpForcedV[i])) return -2;
  }
  return 0;
}

/**
 * Medium Castle Wall propagation pass (ray-diff + zero-alloc ray bounds) for `propagate()` in `js/logic.js`.
 * Pass optional `dirtyFlags` (`Uint8Array` indexed by castleIdx) to scan only dirty rays!
 */
export function propagateCastleMedium(P, st, setEdge, dirtyFlags = null) {
  if (!P.hasCastle) return true;
  const e = st.e;
  const pairs = P._castleRayDiffPairs;
  if (pairs && pairs.length) {
    for (let p = 0; p < pairs.length; p++) {
      const pr = pairs[p];
      if (dirtyFlags && !dirtyFlags[pr.i] && !dirtyFlags[pr.j]) continue;
      const es = pr.edges;
      let on = 0, unk = 0;
      for (let k = 0; k < es.length; k++) {
        const v = e[es[k]];
        if (v === E_ON) on++;
        else if (v === E_UNKNOWN) unk++;
      }
      if (on > pr.diff || on + unk < pr.diff) return false;
      if (unk === 0) continue;
      if (on === pr.diff || on + unk === pr.diff) {
        const val = on === pr.diff ? E_OFF : E_ON;
        for (let k = 0; k < es.length; k++) {
          if (e[es[k]] === E_UNKNOWN && !setEdge(es[k], val)) return false;
        }
      }
    }
  }
  for (let k = 0; k < P.castle.length; k++) {
    if (dirtyFlags && !dirtyFlags[k]) continue;
    if (propagateCastleRayBoundOne(P, st, k, setEdge) < 0) return false;
  }
  return true;
}

/**
 * Hard Rule 6: Crossing Castle Wall rays.
 * If numbered clue A forces a min/max turn bound (exact1 / max1 / min1) on the two perpendicular
 * unknown edges (p0, p1) meeting at a vertex on A's ray, feed that bound directly into any
 * crossing numbered clue B whose ray contains both p0 and p1.
 */
export function findCastleCrossRay(P, st) {
  if (!P.hasCastle) return [];
  const { castle, ed, nb, edgeA, edgeB } = P;
  const e = st.e, cell = st.cell;
  if (castle.length < 2) return [];

  // Phase 1: collect crossing-pair bounds at shared vertices along each numbered ray A
  // Map key = sv (vertex index) -> { sv, x0, x1, min, max, sourceIdx, horizSrc }
  const crossByVert = new Map();
  for (let k = 0; k < castle.length; k++) {
    const cw = castle[k];
    if (!cw.dir) continue;
    const es = cw.edges;
    let on = 0;
    const unks = [];
    for (let j = 0; j < es.length; j++) {
      const v = e[es[j]];
      if (v === E_ON) on++;
      else if (v === E_UNKNOWN) unks.push(es[j]);
    }
    const rem = cw.n - on;
    if (unks.length < 2 || rem <= 0 || rem >= unks.length) continue;
    if (propagateCastleRayBoundOne(P, st, k, null) < 0) continue;

    const p0 = (cw.d + 1) & 3, p1 = (cw.d + 3) & 3;
    const horizSrc = (cw.d & 1) === 1;
    for (let j = 0; j + 1 < unks.length; j++) {
      const u0 = unks[j], u1 = unks[j + 1];
      const sv = cwSharedVert(edgeA, edgeB, u0, u1);
      if (sv < 0) continue;
      if (cwIsBlk(ed, nb, e, cell, sv, p0) || cwIsBlk(ed, nb, e, cell, sv, p1)) continue;
      const x0 = ed[sv * 4 + p0], x1 = ed[sv * 4 + p1];
      if (x0 < 0 || x1 < 0 || e[x0] !== E_UNKNOWN || e[x1] !== E_UNKNOWN) continue;

      // Test both perpendiculars OFF (merges u0 & u1 into a coupled run)
      e[x0] = E_OFF; e[x1] = E_OFF;
      const bothOffBad = propagateCastleRayBoundOne(P, st, k, null) < 0;
      e[x0] = E_UNKNOWN; e[x1] = E_UNKNOWN;

      // Test both perpendiculars ON (fills sv to deg 2 -> kills BOTH u0 and u1)
      e[u0] = E_OFF; e[u1] = E_OFF;
      const remUnk = unks.length - 2;
      const bothOnBad = rem > remUnk || (remUnk >= 2 && propagateCastleRayBoundOne(P, st, k, null) < 0);
      e[u0] = E_UNKNOWN; e[u1] = E_UNKNOWN;

      if (!bothOffBad && !bothOnBad) continue;
      const min = bothOffBad ? 1 : 0;
      const max = bothOnBad ? 1 : 2;
      const prev = crossByVert.get(sv);
      if (!prev || (max - min) < (prev.max - prev.min)) {
        crossByVert.set(sv, { sv, x0, x1, min, max, sourceIdx: k, horizSrc });
      }
    }
  }
  if (!crossByVert.size) return [];

  // Phase 2: apply crossing-pair bounds inside each perpendicular numbered ray B
  const out = [];
  for (let kB = 0; kB < castle.length; kB++) {
    const cw = castle[kB];
    if (!cw.dir) continue;
    const usedCross = [];
    const s = partitionCastleRay(P, st, cw, false, crossByVert, usedCross);
    if (!s) continue;
    const { rem, minTotal, maxTotal, oddCount } = s;
    if (rem < minTotal || rem > maxTotal || (oddCount === 0 && ((rem - minTotal) & 1) === 1)) continue;

    const sets = [];
    const rawReason = emitCastleRayBound(e, s, true, false, (x, val) => { sets.push(['e', x, val]); return true; });
    const mode = rawReason === 'turnCap' ? 'cap'
      : rawReason === 'turnNeed' ? 'fill'
      : rawReason === 'rayParity' ? 'parity'
      : rawReason;
    if (sets.length) {
      const cp0 = usedCross[0];
      out.push({
        sets,
        info: {
          castleIdx: kB,
          castleIdx2: cp0.sourceIdx,
          cell: cw.cell,
          cell2: castle[cp0.sourceIdx].cell,
          vert: cp0.sv,
          crossMin: cp0.min,
          crossMax: cp0.max,
          dir: cw.dir,
          n: cw.n,
          rem,
          mode,
        },
      });
    }
  }
  return out;
}

const CASTLE_RULES = [
  { id: 'castleZero', tier: 'Beginner', weight: 2, find: findCastleZero, label: 'a 0 arrow crosses out every parallel segment along its ray' },
  { id: 'castleCount', tier: 'Beginner', weight: 2, find: findCastleCount, label: 'a numbered arrow whose open segments match its count fills or crosses out the rest of its ray' },
  { id: 'castleWallEdge', tier: 'Beginner', weight: 3, find: findCastleWallEdge, label: 'an edge directly separating a white (inside) wall from the border or a black (outside) wall must be drawn, while same-color gaps are crossed out' },
  { id: 'castleRayDiff', tier: 'Medium', weight: 10, find: findCastleRayDiff, label: 'two same-direction arrows in the same row or column pin the exact segment count in the gap between them' },
  { id: 'castleTurnPair', tier: 'Medium', weight: 11, find: findCastleTurnPair, label: 'forced turns and at-most-1 turn pairs along an arrow ray pin its minimum or maximum segment capacity to the arrow count' },
  { id: 'castleRunBound', tier: 'Medium', weight: 12, find: findCastleRunBound, label: 'a coupled straight corridor along an arrow ray that is too long to fit, too big to omit, or the sole odd-length piece for parity is forced on or off' },
  { id: 'castleTurnExit', tier: 'Medium', weight: 13, find: findCastleTurnExit, label: 'a perpendicular exit along an arrow ray is forced on when blocking it would couple a straight run that cannot match the arrow count' },
  { id: 'castleRayDP', tier: 'Hard', weight: 30, find: findCastleRayDP, label: 'a coupled chain of turn limits and straight corridors along an arrow ray pins its remaining segments (or forces a perpendicular exit)' },
  { id: 'castleCrossRay', tier: 'Hard', weight: 32, find: findCastleCrossRay, label: 'a turn requirement along one arrow ray pins the segment count of a crossing perpendicular arrow ray' },
];

/** Fast short-circuiting Beginner-level step for `js/imagine.js` lookahead propagation. */
export function findEasyCastleStep(P, st, tryEmit, scopeCastles = null) {
  if (!P.hasCastle) return null;
  const { castle } = P;
  const e = st.e;
  // 1. castleZero & castleCount
  for (let k = 0; k < castle.length; k++) {
    if (scopeCastles && !scopeCastles[k]) continue;
    const cw = castle[k];
    if (!cw.dir) continue;
    const res = cw.n === 0 ? evalCastleZeroOne(cw, k, e) : evalCastleCountOne(cw, k, e);
    if (res) {
      const em = tryEmit(cw.n === 0 ? 'castleZero' : 'castleCount', res.sets, res.info);
      if (em) return em;
    }
  }
  // 2. castleWallEdge (static precomputed groups are tiny and already decided after turn 1;
  //    skip scope filter so multi-tile holes touching a distant anchor are never missed)
  const groups = P._castleWallGroups;
  if (groups && groups.length) {
    for (let i = 0; i < groups.length; i++) {
      const res = evalCastleWallGroup(groups[i], e);
      if (res) {
        const em = tryEmit('castleWallEdge', res.sets, res.info);
        if (em) return em;
      }
    }
  }
  return null;
}

/** Medium-level step for `js/imagine.js` lookahead (used when easy steps are exhausted). */
export function findMediumCastleStep(P, st, tryEmit, scopeCastles = null) {
  if (!P.hasCastle) return null;
  const e = st.e;
  const pairs = P._castleRayDiffPairs;
  if (pairs && pairs.length) {
    for (let p = 0; p < pairs.length; p++) {
      const pr = pairs[p];
      if (scopeCastles && !scopeCastles[pr.i] && !scopeCastles[pr.j]) continue;
      const res = evalCastleRayDiffPair(pr, e);
      if (res) {
        const em = tryEmit('castleRayDiff', res.sets, res.info);
        if (em) return em;
      }
    }
  }
  for (let k = 0; k < P.castle.length; k++) {
    if (scopeCastles && !scopeCastles[k]) continue;
    const res = evalCastleRayBoundOne(P, st, k, 'all');
    if (res && !res.contradiction) {
      const em = tryEmit(castleRayBoundRuleFor(res.info.reason), res.sets, res.info);
      if (em) return em;
    }
  }
  return null;
}

/** Describe a Castle Wall step inside an imagined chain. Returns null for non-Castle rules. */
function describeCastleChainStep(P, s, { cellName }) {
  const { rule, info = {} } = s;
  const cw = info.castleIdx !== undefined && P.castle ? P.castle[info.castleIdx] : null;
  const cn = cw ? cellName(P, cw.cell) : (info.cell !== undefined ? cellName(P, info.cell) : '');
  const arrow = cw && cw.dir ? `${cw.n}${DIR_ARROW[cw.dir]}` : '';
  switch (rule) {
    case 'castleZero':
      return `the ${arrow} clue at ${cn} crosses out its ray`;
    case 'castleCount':
      return info.mode === 'fill'
        ? `the ${arrow} clue at ${cn} needs all of its remaining open segments`
        : `the ${arrow} clue at ${cn} already has ${info.n} segment${info.n === 1 ? '' : 's'}, so the rest of its ray is off`;
    case 'castleWallEdge':
      return info.val === E_ON
        ? `the white/black inside-outside wall at ${cn} forces a separating loop edge`
        : `same-side walls around ${cn} cross out the separating edge`;
    case 'castleRayDiff':
      return `comparing the collinear arrows at ${cn} and ${cellName(P, info.cell2)} forces the gap between them`;
    case 'castleTurnPair':
      return `turn-pair bounds along the ${arrow} ray from ${cn} force its remaining segments`;
    case 'castleRunBound':
      return `a coupled straight corridor along the ${arrow} ray from ${cn} forces its segments`;
    case 'castleTurnExit':
      return `the ${arrow} ray from ${cn} forces the turn exit at ${cellName(P, info.vert)}`;
    case 'castleRayDP':
      return info.reason === 'coupledChain'
        ? `coupled turn limits and straight corridors along ${arrow} from ${cn} pin its segments`
        : `coupled constraints along ${arrow} from ${cn} force the turn exit at ${cellName(P, info.vert)}`;
    case 'castleCrossRay':
      return `the crossing arrows at ${cn} and ${cellName(P, info.cell2)} pin the segments along ${arrow}`;
    default:
      return null;
  }
}

/** Explain a Castle Wall human rule step for Hint. Returns { text, nudge } or null if not a Castle rule. */
function explainCastleStep(P, step, helpers) {
  const { rule, info = {}, targets } = step;
  const { cellName, describeMarks, roles, nudgeRoles } = helpers;
  const cw = info.castleIdx !== undefined && P.castle ? P.castle[info.castleIdx] : null;
  const cn = cw ? cellName(P, cw.cell) : (info.cell !== undefined ? cellName(P, info.cell) : '');
  const marks = describeMarks(P, targets);
  const arrow = cw && cw.dir ? `${cw.n}${DIR_ARROW[cw.dir]}` : '';
  const dirWord = cw && cw.d >= 0 ? DIR_WORD[cw.d] : '';

  switch (rule) {
    case 'castleZero':
      if (cw) { roles.clue.push(cw.cell); nudgeRoles.clue.push(cw.cell); }
      return {
        nudge: `Look ${dirWord} from the 0 clue at ${cn}.`,
        text: `The ${arrow} clue at ${cn} allows zero parallel loop segments ${dirWord} from it — ${marks}.`,
      };
    case 'castleCount':
      if (cw) { roles.clue.push(cw.cell); nudgeRoles.clue.push(cw.cell); }
      return {
        nudge: `Count the remaining segments ${dirWord} from the ${arrow} clue at ${cn}.`,
        text: info.mode === 'fill'
          ? `The ${arrow} clue at ${cn} needs every remaining open segment ${dirWord} from it to reach ${info.n} — ${marks}.`
          : `The ${arrow} clue at ${cn} already has ${info.n === 1 ? 'its 1 segment' : `all ${info.n} segments`} ${dirWord} from it, so the rest of its ray is off — ${marks}.`,
      };
    case 'castleWallEdge': {
      const cw2 = info.castleIdx2 >= 0 && P.castle ? P.castle[info.castleIdx2] : null;
      const list1 = info.castleIdxs && info.castleIdxs.length ? info.castleIdxs : (cw ? [info.castleIdx] : []);
      const list2 = info.castleIdxs2 && info.castleIdxs2.length ? info.castleIdxs2 : (cw2 ? [info.castleIdx2] : []);
      for (const idx of list1) {
        const cObj = P.castle[idx];
        if (cObj) { roles.clue.push(cObj.cell); nudgeRoles.clue.push(cObj.cell); }
      }
      for (const idx of list2) {
        const cObj = P.castle[idx];
        if (cObj) { roles.clue.push(cObj.cell); nudgeRoles.clue.push(cObj.cell); }
      }
      const namesOf = (list) => list.map((idx) => cellName(P, P.castle[idx].cell)).join('/');
      const n1 = list1.length ? namesOf(list1) : cn;
      const n2 = list2.length ? namesOf(list2) : (cw2 ? cellName(P, cw2.cell) : '');
      const colorWord = (w) => (w === 'W' ? 'white (inside)' : 'black (outside)');
      if (!cw2) {
        return {
          nudge: `Look between the ${colorWord(cw.wall)} wall at ${n1} and the outer edge of the board.`,
          text: cw.wall === 'W'
            ? `The white wall${list1.length > 1 ? 's' : ''} at ${n1} must lie inside the loop while the board edge is outside, so the loop must pass between them — ${marks}.`
            : `Both the black wall${list1.length > 1 ? 's' : ''} at ${n1} and the board edge lie outside the loop, so no loop segment can separate them — ${marks}.`,
        };
      }
      return {
        nudge: `Look between the ${colorWord(cw.wall)} wall at ${n1} and the ${colorWord(cw2.wall)} wall at ${n2}.`,
        text: info.val === E_ON
          ? `The ${colorWord(cw.wall)} wall at ${n1} and the ${colorWord(cw2.wall)} wall at ${n2} lie on opposite sides of the loop, so the loop must separate them — ${marks}.`
          : `Both walls at ${n1} and ${n2} lie on the same side of the loop, so no loop segment can separate them — ${marks}.`,
      };
    }
    case 'castleRayDiff': {
      const cw2 = P.castle[info.castleIdx2];
      roles.clue.push(cw.cell, cw2.cell);
      nudgeRoles.clue.push(cw.cell, cw2.cell);
      const a1 = `${info.n1}${DIR_ARROW[info.dir]}`, a2 = `${info.n2}${DIR_ARROW[info.dir]}`;
      return {
        nudge: `Compare the two ${dirWord}-pointing arrows at ${cn} (${a1}) and ${cellName(P, cw2.cell)} (${a2}).`,
        text: info.diff === 0
          ? `Both ${a1} at ${cn} and ${a2} at ${cellName(P, cw2.cell)} count the same total ${dirWord}, so there can be zero segments in the gap between them — ${marks}.`
          : `Comparing ${a1} at ${cn} with ${a2} at ${cellName(P, cw2.cell)} leaves exactly ${info.diff} segment${info.diff === 1 ? '' : 's'} in the gap between them — ${marks}.`,
      };
    }
    case 'castleTurnPair': {
      const { joinList } = helpers;
      if (cw) { roles.clue.push(cw.cell); nudgeRoles.clue.push(cw.cell); }
      const pivs = info.pivots || [];
      for (const pv of pivs) { roles.focus.push(pv); nudgeRoles.focus.push(pv); }
      const pList = pivs.length ? joinList(pivs.map((v) => cellName(P, v))) : '';
      const why = info.reason === 'turnCap'
        ? (pList
          ? `the forced turn${pivs.length > 1 ? 's' : ''} at ${pList} already account${pivs.length > 1 ? '' : 's'} for ${info.rem === 1 ? 'the 1 remaining segment' : `all ${info.rem} remaining segments`}`
          : `forced turns along the ray already account for ${info.rem === 1 ? 'the 1 remaining segment' : `all ${info.rem} remaining segments`}`)
        : (pList
          ? `${pivs.length > 1 ? `turn limits at ${pList} (at most 1 of each pair) leave` : `the turn limit at ${pList} (at most 1 of its pair) leaves`} zero spare capacity for ${info.rem} remaining segment${info.rem === 1 ? '' : 's'}`
          : `turn limits along the ray leave zero spare capacity to reach ${info.rem} remaining segment${info.rem === 1 ? '' : 's'}`);
      return {
        nudge: pList
          ? `Look at the turn limit${pivs.length > 1 ? 's' : ''} at ${pList} along the ${arrow} ray from ${cn}.`
          : `Count the forced turns and turn limits ${dirWord} from the ${arrow} clue at ${cn}.`,
        text: `Along ${arrow} from ${cn}, ${why} — ${marks}.`,
      };
    }
    case 'castleRayDP':
      if (info.reason === 'turnExit' || info.reason === 'noTurnExit') {
        if (cw) { roles.clue.push(cw.cell); nudgeRoles.clue.push(cw.cell); }
        if (info.vert !== undefined && info.vert >= 0) {
          roles.focus.push(info.vert);
          nudgeRoles.focus.push(info.vert);
        }
        const vn = info.vert !== undefined && info.vert >= 0 ? cellName(P, info.vert) : '';
        const why = info.reason === 'turnExit'
          ? `the loop must turn out at ${vn} (blocking that exit couples turn limits and straight corridors that cannot make ${info.rem} remaining segment${info.rem === 1 ? '' : 's'})`
          : `turning out at ${vn} couples turn limits and straight corridors that cannot make ${info.rem} remaining segment${info.rem === 1 ? '' : 's'}`;
        return {
          nudge: `Look at how turning or going straight at ${vn} interacts with the coupled chain along the ${arrow} ray from ${cn}.`,
          text: `Along the ${arrow} ray from ${cn}, ${why} — ${marks}.`,
        };
      }
      // falls through to coupledChain explanation below
    case 'castleRunBound': {
      const { joinList } = helpers;
      if (cw) { roles.clue.push(cw.cell); nudgeRoles.clue.push(cw.cell); }
      const pivs = info.pivots || [];
      for (const pv of pivs) { roles.focus.push(pv); nudgeRoles.focus.push(pv); }
      const pList = pivs.length ? joinList(pivs.map((v) => cellName(P, v))) : '';
      const lenStr = info.runLen >= 2 ? `length-${info.runLen} ` : '';
      let why;
      if (info.reason === 'coupledChain') {
        const tPivs = info.turnPivots || [];
        const sPivs = info.straightPivots || [];
        const tList = tPivs.length ? joinList(tPivs.map((v) => cellName(P, v))) : '';
        const sList = sPivs.length ? joinList(sPivs.map((v) => cellName(P, v))) : '';
        const remWord = `${info.rem} remaining segment${info.rem === 1 ? '' : 's'}`;
        if (tList && sList) {
          why = `combining the turn limit${tPivs.length > 1 ? 's' : ''} at ${tList} with the straight corridor${sPivs.length > 1 ? 's' : ''} through ${sList} pins the ${remWord}`;
        } else if (sList) {
          why = `the coupled straight corridor${sPivs.length > 1 ? 's' : ''} through ${sList} pin${sPivs.length > 1 ? '' : 's'} the ${remWord}`;
        } else if (tList) {
          why = `the coupled turn limit${tPivs.length > 1 ? 's' : ''} at ${tList} pin${tPivs.length > 1 ? '' : 's'} the ${remWord}`;
        } else {
          why = `coupled vertex constraints along the ray pin the ${remWord}`;
        }
      } else {
        why = info.reason === 'runTooLong'
          ? (pList
            ? `the loop cannot turn at ${pList}, coupling a ${lenStr}straight run (> ${info.rem} remaining allowed)`
            : `a forced straight corridor along the ray is longer than the ${info.rem} remaining segment${info.rem === 1 ? '' : 's'} allowed`)
          : info.reason === 'runRequired'
            ? (pList
              ? `the loop cannot turn at ${pList}, and skipping that ${lenStr}straight run leaves too few segments to reach ${info.rem}`
              : `the remaining edges outside a forced straight corridor cannot reach the ${info.rem} needed segment${info.rem === 1 ? '' : 's'}`)
            : `every other coupled straight run along the ray has even length, so parity pins the lone odd piece to match ${info.rem}`;
      }
      return {
        nudge: pList
          ? `Look at the straight corridor through ${pList} along the ${arrow} ray from ${cn}.`
          : `Look at the coupled straight corridors ${dirWord} from the ${arrow} clue at ${cn}.`,
        text: `Along ${arrow} from ${cn}, ${why} — ${marks}.`,
      };
    }
    case 'castleTurnExit': {
      if (cw) { roles.clue.push(cw.cell); nudgeRoles.clue.push(cw.cell); }
      if (info.vert !== undefined && info.vert >= 0) {
        roles.focus.push(info.vert);
        nudgeRoles.focus.push(info.vert);
      }
      const vn = info.vert !== undefined && info.vert >= 0 ? cellName(P, info.vert) : '';
      const why = info.reason === 'turnExit'
        ? `the loop must turn out at ${vn} (blocking that exit would couple a straight run that cannot make ${info.rem} remaining segment${info.rem === 1 ? '' : 's'})`
        : `turning out at ${vn} would lock an impossible segment count for the ${info.rem} remaining segment${info.rem === 1 ? '' : 's'}`;
      return {
        nudge: `Look at whether the loop can go straight or must turn at ${vn} along the ${arrow} ray from ${cn}.`,
        text: `Along the ${arrow} ray from ${cn}, ${why} — ${marks}.`,
      };
    }
    case 'castleCrossRay': {
      const cw2 = P.castle[info.castleIdx2];
      const a2 = cw2 && cw2.dir ? `${cw2.n}${DIR_ARROW[cw2.dir]}` : '';
      const cn2 = cw2 ? cellName(P, cw2.cell) : '';
      const vn = info.vert !== undefined && info.vert >= 0 ? cellName(P, info.vert) : '';
      if (cw) { roles.clue.push(cw.cell); nudgeRoles.clue.push(cw.cell); }
      if (cw2) { roles.clue.push(cw2.cell); nudgeRoles.clue.push(cw2.cell); }
      if (info.vert !== undefined && info.vert >= 0) {
        roles.focus.push(info.vert);
        nudgeRoles.focus.push(info.vert);
      }
      const boundPhrase = info.crossMin === 1 && info.crossMax === 1
        ? `forces exactly 1 of the two perpendicular segments meeting at ${vn}`
        : info.crossMax === 1
          ? `allows at most 1 of the two perpendicular segments meeting at ${vn}`
          : `requires at least 1 of the two perpendicular segments meeting at ${vn}`;
      return {
        nudge: `Compare the crossing arrows ${a2} at ${cn2} and ${arrow} at ${cn} where their rays meet at ${vn}.`,
        text: `The ${a2} clue at ${cn2} ${boundPhrase}; combining that with the ${arrow} ray from ${cn} forces the rest of its count — ${marks}.`,
      };
    }
    default:
      return null;
  }
}

function emitCastleArrow(cw, cx, cy, S, classAttr, extraAttrs) {
  const fs = cw.n >= 10 ? S * 0.30 : S * 0.40;
  const cls = classAttr ? ` class="${classAttr}"` : '';
  const tail = extraAttrs ? ` ${extraAttrs}` : '';
  if (cw.dir === 'R') return `<text${cls} x="${cx}" y="${cy}" font-size="${fs}"${tail}>${cw.n}→</text>`;
  if (cw.dir === 'L') return `<text${cls} x="${cx}" y="${cy}" font-size="${fs}"${tail}>←${cw.n}</text>`;
  if (cw.dir === 'U') {
    return `<text${cls} x="${cx}" y="${cy - S * 0.17}" font-size="${S * 0.32}"${tail}>↑</text>`
      + `<text${cls} x="${cx}" y="${cy + S * 0.16}" font-size="${fs * 0.94}"${tail}>${cw.n}</text>`;
  }
  return `<text${cls} x="${cx}" y="${cy - S * 0.15}" font-size="${fs * 0.94}"${tail}>${cw.n}</text>`
    + `<text${cls} x="${cx}" y="${cy + S * 0.18}" font-size="${S * 0.32}"${tail}>↓</text>`;
}

export const castlewallVariant = {
  id: 'castlewall',
  name: 'Castle Wall',
  field: 'castle',
  ruleFlag: 'castleOnly',
  closeInfoKey: 'castleIdx',
  active: (P) => Boolean(P && P.hasCastle),
  stateKey: 'castleState',
  helpCardId: 'help-card-castle',
  helpClause: 'going around every Castle Wall tile',
  guideAnchor: '#variant-castlewall',
  hintClueLabel: 'the Castle Wall clue',
  hasHintClue: (P, rule, roles) => Boolean(
    P && P.hasCastle
    && (rule.startsWith('castle') || (roles && roles.clue && roles.clue.some((i) => P.castleAtCell[i] >= 0))),
  ),
  docSection: {
    id: 'variant-castlewall',
    title: 'Castle Wall',
    icon: '🏰',
    summaryMd: 'Blocked wall tiles cannot be entered by the loop. **White walls** must lie **Inside** the loop, **black walls** must lie **Outside** the loop, and **gray walls** may lie on either side. Each numbered arrow counts the total number of loop segments running **parallel** to the arrow from that tile all the way to the board edge (looking past any other wall tiles). White and black walls automatically anchor Inside/Outside shading (`faceShade`).',
    summaryHtml: 'Blocked wall tiles cannot be entered by the loop. <b>White walls</b> must lie <b>Inside</b> the loop, <b>black walls</b> must lie <b>Outside</b> the loop, and <b>gray walls</b> may lie on either side. Each numbered arrow counts the total number of loop segments running <b>parallel</b> to the arrow from that tile all the way to the board edge (looking past any other wall tiles). White and black walls automatically anchor Inside/Outside shading (<a href="#faceShade"><code>faceShade</code></a>).',
  },
  compile: compileCastle,
  serialize: serializeCastle,
  parseToken: parseCastleToken,
  symmetry: symmetryCastle,
  rotateCW: rotateCastleCW,
  isSatisfied: isCastleSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedCastleOnClose,
  propagateClue: propagateCastleClue,
  propagateParity: propagateCastleParity,
  clueStates: castleStates,
  autoX: autoXCastle,
  autoXIterative: false,
  shadeAnchors: (P) => {
    if (!P.hasCastleWalls) return [];
    const out = [];
    for (let k = 0; k < P.castle.length; k++) {
      const cw = P.castle[k];
      if (cw.wall === 'G' || cw.isExterior || cw.face < 0) continue;
      out.push({ face: cw.face, side: cw.wall === 'W' ? 1 : 2 });
    }
    return out;
  },
  rules: CASTLE_RULES,
  explain: explainCastleStep,
  describeChainStep: describeCastleChainStep,
  describeParityLink(P, reason, dst, col, { cellName }) {
    return reason.kind === 'castleWall'
      ? `the ${reason.wall === 'W' ? 'white (inside)' : 'black (outside)'} wall at ${cellName(P, reason.cell)} makes ${dst} ${col}`
      : null;
  },
  faceParityCopy(P, clueCells, edgeStr) {
    if (!P.hasCastle || !clueCells.some((c) => P.castleAtCell[c] >= 0)) return null;
    return {
      heading: 'Wall shading',
      nudge: `Look at ${edgeStr} and the highlighted Castle Wall ${clueCells.length === 1 ? 'tile' : 'tiles'} — use Inside/Outside shading to compare the squares on either side.`,
    };
  },
  describeCloseTarget(P, info, { cellName }) {
    const cw = info.castleIdx !== undefined && info.castleIdx >= 0 && P.castle ? P.castle[info.castleIdx] : null;
    if (!cw) return null;
    return {
      label: `the Castle Wall clue at ${cellName(P, cw.cell)}`,
      cells: [cw.cell],
    };
  },
  describeBroke(P, broke, { cellName }) {
    if (broke.kind === 'castleBroken') {
      const cw = P.castle && P.castle[broke.castleIdx];
      const cn = cw ? cellName(P, cw.cell) : '';
      return {
        text: broke.over
          ? `the Castle Wall clue at ${cn} ends up with too many segments along its ray`
          : `the Castle Wall clue at ${cn} cannot reach ${cw ? cw.n : ''} segment${cw && cw.n === 1 ? '' : 's'} along its ray`,
        cells: cw ? [cw.cell] : [],
        area: [],
      };
    }
    if (broke.kind === 'castleParity') {
      const cw = P.castle && P.castle[broke.castleIdx];
      return {
        text: `a white/black Castle Wall inside-outside constraint is violated`,
        cells: cw ? [cw.cell] : [],
        area: [],
      };
    }
    return null;
  },
  preservesSymmetry(P, def, cellMap) {
    const { rows, cols } = P;
    for (let k = 0; k < P.castle.length; k++) {
      const cw = P.castle[k];
      const j = P.castleAtCell[cellMap[cw.cell]];
      if (j < 0) return false;
      const cw2 = P.castle[j];
      if (cw2.wall !== cw.wall || cw2.n !== cw.n || Boolean(cw2.dir) !== Boolean(cw.dir)) return false;
      if (cw.dir) {
        const [r0, c0] = def.map(cw.r, cw.c, rows, cols);
        const [r1, c1] = def.map(cw.r + DR[cw.d], cw.c + DC[cw.d], rows, cols);
        const dr = r1 - r0, dc = c1 - c0;
        const nd = dr === -1 ? 0 : dc === 1 ? 1 : dr === 1 ? 2 : 3;
        if (DIR_STR[nd] !== cw2.dir) return false;
      }
    }
    return true;
  },
  auditLabel: 'Castle Wall clues',
  auditSeed: 56789,
  auditPreVoid(raw, seenV) {
    const cells = new Set();
    for (const cw of raw.castle || []) {
      if (!Number.isInteger(cw.r) || !Number.isInteger(cw.c) || cw.r < 0 || cw.c < 0 || cw.r >= raw.rows || cw.c >= raw.cols) {
        return { err: 'castle wall tile outside the board', cells };
      }
      if (cw.wall !== 'W' && cw.wall !== 'B' && cw.wall !== 'G') return { err: `bad castle wall color "${cw.wall}"`, cells };
      if (cw.dir && cw.dir !== 'U' && cw.dir !== 'R' && cw.dir !== 'D' && cw.dir !== 'L') return { err: `bad castle dir "${cw.dir}"`, cells };
      if (cw.dir && (!Number.isInteger(cw.n) || cw.n < 0)) return { err: `bad castle count "${cw.n}"`, cells };
      if (cw.wall === 'G' && !cw.dir) return { err: 'unnumbered gray castle wall tile', cells };
      const idx = cw.r * raw.cols + cw.c;
      if (cells.has(idx)) return { err: 'duplicate castle wall tile on one cell', cells };
      if (seenV.has(idx)) return { err: 'castle wall tile collides with plain void', cells };
      cells.add(idx);
    }
    return { err: null, cells };
  },
  auditCompiled(P) {
    for (const cw of P.castle) {
      if (cw.wall === 'W' && cw.isExterior) return 'white castle wall tile on exterior/border';
      if (cw.wall === 'B' && !cw.dir && cw.isExterior) return 'meaningless unnumbered exterior black castle wall tile';
      if (cw.wall === 'G' && cw.isExterior) return 'meaningless exterior gray castle wall tile';
      if (cw.dir && (cw.edges.length === 0 || cw.n > cw.edges.length)) return `invalid castle arrow ray count ${cw.n}/${cw.edges.length}`;
    }
    return null;
  },
  auditDropClues(raw, opts) {
    opts.voids = [...(raw.voids || []), ...(raw.castle || []).map(({ r, c }) => ({ r, c }))];
  },
  badKeyPrefix: 'w',
  renderLayer: 'overlay',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const tileSz = S - 4;
    const half = tileSz / 2;
    for (let k = 0; k < P.castle.length; k++) {
      const cw = P.castle[k];
      const cx = vx(cw.c), cy = vy(cw.r);
      const isBad = states[k] === 'bad' && show.has(`w${k}`);
      const isDone = !isBad && states[k] === 'done';
      const tileSt = isBad ? ' bad' : '';
      const textSt = isBad ? ' bad' : isDone ? ' done' : '';
      if (isBad) {
        g += `<rect class="castle-bad-halo" x="${cx - half - 2}" y="${cy - half - 2}" width="${tileSz + 4}" height="${tileSz + 4}" rx="7"/>`;
      }
      g += `<rect class="castle-tile-${cw.wall}${tileSt}" x="${cx - half}" y="${cy - half}" width="${tileSz}" height="${tileSz}" rx="5"/>`;
      if (cw.dir) g += emitCastleArrow(cw, cx, cy, S, `castle-text-${cw.wall}${textSt}`, '');
    }
    return g;
  },
  renderBoardHint(P, { S, ix, iy, roles }) {
    let g = '';
    const half = (S - 4) / 2 + 1.5;
    const sz = half * 2;
    const emitCwFrame = (list, cls) => {
      for (const i of list || []) {
        if (P.castleAtCell[i] < 0) continue;
        g += `<rect class="${cls}" x="${ix(i) - half}" y="${iy(i) - half}" width="${sz}" height="${sz}" rx="6.5"/>`;
      }
    };
    emitCwFrame(roles.clue, 'hint-castle-clue');
    emitCwFrame(roles.focus, 'hint-castle-focus');
    emitCwFrame(roles.problem, 'hint-castle-problem');
    return g;
  },
  hasVertexClueAt: (P, i) => P.hasCastle && P.castleAtCell[i] >= 0,
  occupiesVoidCell: (P, u) => Boolean(P.hasCastle && P.castleAtCell[u] >= 0),
  suppressFocusRing: (P, i) => P.castleAtCell[i] >= 0,
  renderPrint(P, { INK }) {
    let g = '';
    for (const cw of P.castle) {
      const fill = cw.wall === 'W' ? '#fff' : cw.wall === 'B' ? INK : '#c8c8c8';
      const ink = cw.wall === 'B' ? '#fff' : INK;
      g += `<rect class="castle-print" x="${cw.c - 0.43}" y="${cw.r - 0.43}" width="0.86" height="0.86" rx="0.12" fill="${fill}" stroke="${INK}" stroke-width="0.06"/>`;
      if (cw.dir) {
        const attrs = `font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="${ink}"`;
        g += emitCastleArrow(cw, cw.c, cw.r, 1, '', attrs);
      }
    }
    return g;
  },
  renderDoc(P, { S, vx, vy, ix, iy, roles }) {
    let g = '';
    const tileSz = S - 4, half = tileSz / 2;
    for (const cw of P.castle) {
      const cx = vx(cw.c), cy = vy(cw.r);
      const fill = cw.wall === 'W' ? '#ffffff' : cw.wall === 'B' ? '#1f2429' : '#c4cbd3';
      const stroke = cw.wall === 'G' ? '#4b5563' : '#1f2429';
      const ink = cw.wall === 'B' ? '#ffffff' : '#111111';
      g += `<rect x="${cx - half}" y="${cy - half}" width="${tileSz}" height="${tileSz}" rx="5" fill="${fill}" stroke="${stroke}" stroke-width="2.2"/>`;
      if (cw.dir) {
        const attrs = `font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="${ink}"`;
        g += emitCastleArrow(cw, cx, cy, S, '', attrs);
      }
    }
    // Outer highlight frames above Castle Wall tiles so clue/focus/problem highlights are clearly visible
    const fHalf = half + 1.5, fSz = fHalf * 2;
    const emitCwFrame = (list, strokeCol, dash = '') => {
      for (const i of list || []) {
        if (P.castleAtCell[i] < 0) continue;
        g += `<rect x="${ix(i) - fHalf}" y="${iy(i) - fHalf}" width="${fSz}" height="${fSz}" rx="6.5" fill="none" stroke="${strokeCol}" stroke-width="3.2"${dash}/>`;
      }
    };
    emitCwFrame(roles.clue, '#1976d2');
    emitCwFrame(roles.focus, '#8a6d00');
    emitCwFrame(roles.problem, '#d55e00', ' stroke-dasharray="5 3"');
    return g;
  },
};
