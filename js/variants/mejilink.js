// Mejilink (Nikoli) constraint module (pure logic, no DOM).
//
// Rules:
//   - The `(rows-1) x (cols-1)` grid of unit squares is partitioned into orthogonally connected
//     polyomino tiles. Only the tile borders (dotted grid lines, including the outer board border)
//     may carry loop segments; internal edges inside tiles are absent.
//   - Draw one single closed non-intersecting loop along the dotted tile borders.
//   - For every clued tile of area A (unit squares) and perimeter P (unit border edges), the number
//     of dotted border edges around that tile NOT used by the loop must equal A — equivalently,
//     exactly K = P - A border edges around that tile must belong to the loop.
//   - Optional neutral (unclued, hatched) tiles carry negative IDs in `p.meji` (`-1, -2, ...`):
//     their interior edges are still absent (the loop cannot cut through them), but they impose
//     no unused-border count constraint.
//
// CSV encoding: single token `fr:fc:MJ<wallHex>` (pure) or `fr:fc:MJ<wallHex>N<neutralHex>` (with
// neutral tiles), where `<wallHex>` packs the interior tile-border wall bits in row-major order and
// `<neutralHex>` packs 1 bit per tile in row-major BFS component order (`1` = neutral tile).

import {
  E_UNKNOWN, E_ON, E_OFF, FACE_IN, FACE_OUT, DR, DC,
} from '../constants.js';
import { getDualEdges } from '../dual.js';
import { formatChainEdgeSets } from './_segment_rays.js';

// ------------------------------------------------------------ Tile canonicalization & CSV encoding

/**
 * Canonicalize a dual-face tile ID array (length `fr * fc`):
 *   - non-negative IDs (clued tiles) become `0, 1, 2, ...` by first row-major appearance
 *   - negative IDs (neutral/unclued tiles) become `-1, -2, -3, ...` by first row-major appearance
 */
export function canonicalizeMeji(rawIds, fr, fc) {
  const F = fr * fc;
  if (!rawIds || rawIds.length !== F) return null;
  const posMap = new Map();
  const negMap = new Map();
  const out = new Array(F);
  let nextPos = 0;
  let nextNeg = -1;
  for (let f = 0; f < F; f++) {
    const v = rawIds[f];
    if (!Number.isInteger(v)) return null;
    if (v >= 0) {
      let id = posMap.get(v);
      if (id === undefined) { id = nextPos++; posMap.set(v, id); }
      out[f] = id;
    } else {
      let id = negMap.get(v);
      if (id === undefined) { id = nextNeg--; negMap.set(v, id); }
      out[f] = id;
    }
  }
  return out;
}

/** Encode canonical tile IDs `meji` (length `fr * fc`) into `<wallHex>` or `<wallHex>N<neutralHex>`. */
function encodeMejiWalls(meji, fr, fc) {
  const hWalls = (fr - 1) * fc;
  const vWalls = fr * (fc - 1);
  const totalBits = hWalls + vWalls;
  const hexLen = Math.ceil(totalBits / 4);
  const nibbles = new Uint8Array(hexLen);
  let bit = 0;
  for (let r = 0; r < fr - 1; r++) {
    for (let c = 0; c < fc; c++) {
      if (meji[r * fc + c] !== meji[(r + 1) * fc + c]) {
        nibbles[bit >> 2] |= (1 << (3 - (bit & 3)));
      }
      bit++;
    }
  }
  for (let r = 0; r < fr; r++) {
    for (let c = 0; c < fc - 1; c++) {
      if (meji[r * fc + c] !== meji[r * fc + c + 1]) {
        nibbles[bit >> 2] |= (1 << (3 - (bit & 3)));
      }
      bit++;
    }
  }
  let hex = '';
  for (let i = 0; i < hexLen; i++) hex += nibbles[i].toString(16);

  // Append `N<neutralHex>` only when at least one neutral (negative-ID) tile is present
  const F = fr * fc;
  let hasNeutral = false;
  for (let f = 0; f < F; f++) if (meji[f] < 0) { hasNeutral = true; break; }
  if (!hasNeutral) return hex;

  // Assign component indices in row-major first-appearance order (matches decodeMejiWalls BFS order)
  const seen = new Map();
  const isNeutral = [];
  for (let f = 0; f < F; f++) {
    const v = meji[f];
    if (!seen.has(v)) {
      seen.set(v, isNeutral.length);
      isNeutral.push(v < 0 ? 1 : 0);
    }
  }
  const nHexLen = Math.ceil(isNeutral.length / 4);
  const nNib = new Uint8Array(nHexLen);
  for (let i = 0; i < isNeutral.length; i++) {
    if (isNeutral[i]) nNib[i >> 2] |= (1 << (3 - (i & 3)));
  }
  let nHex = '';
  for (let i = 0; i < nHexLen; i++) nHex += nNib[i].toString(16);
  return `${hex}N${nHex}`;
}

/** Decode `<wallHex>` or `<wallHex>N<neutralHex>` for an `fr x fc` dual grid into canonical signed tile IDs, or null. */
function decodeMejiWalls(payload, fr, fc) {
  if (fr < 1 || fc < 1) return null;
  const nIdx = payload.indexOf('N');
  const hex = nIdx >= 0 ? payload.slice(0, nIdx) : payload;
  const nHex = nIdx >= 0 ? payload.slice(nIdx + 1) : '';
  if (nIdx >= 0 && nHex.indexOf('N') >= 0) return null;

  const hWalls = (fr - 1) * fc;
  const vWalls = fr * (fc - 1);
  const totalBits = hWalls + vWalls;
  const expectedLen = Math.ceil(totalBits / 4);
  if (hex.length !== expectedLen || !/^[0-9a-f]+$/i.test(hex)) return null;
  const nibbles = new Uint8Array(expectedLen);
  for (let i = 0; i < expectedLen; i++) nibbles[i] = parseInt(hex[i], 16);
  const getBit = (b) => (nibbles[b >> 2] >> (3 - (b & 3))) & 1;

  const F = fr * fc;
  const tileAt = new Int16Array(F).fill(-1);
  const q = new Int16Array(F);
  let tCount = 0;
  for (let f0 = 0; f0 < F; f0++) {
    if (tileAt[f0] >= 0) continue;
    const tid = tCount++;
    tileAt[f0] = tid;
    let qh = 0, qt = 0;
    q[qt++] = f0;
    while (qh < qt) {
      const f = q[qh++];
      const r = (f / fc) | 0, c = f % fc;
      // Up
      if (r > 0 && !getBit((r - 1) * fc + c) && tileAt[f - fc] < 0) {
        tileAt[f - fc] = tid; q[qt++] = f - fc;
      }
      // Down
      if (r + 1 < fr && !getBit(r * fc + c) && tileAt[f + fc] < 0) {
        tileAt[f + fc] = tid; q[qt++] = f + fc;
      }
      // Left
      if (c > 0 && !getBit(hWalls + r * (fc - 1) + (c - 1)) && tileAt[f - 1] < 0) {
        tileAt[f - 1] = tid; q[qt++] = f - 1;
      }
      // Right
      if (c + 1 < fc && !getBit(hWalls + r * (fc - 1) + c) && tileAt[f + 1] < 0) {
        tileAt[f + 1] = tid; q[qt++] = f + 1;
      }
    }
  }
  // Reject dangling slits (a 1-wall separating two squares of the same connected tile)
  let bit = 0;
  for (let r = 0; r < fr - 1; r++) {
    for (let c = 0; c < fc; c++) {
      if (getBit(bit++) && tileAt[r * fc + c] === tileAt[(r + 1) * fc + c]) return null;
    }
  }
  for (let r = 0; r < fr; r++) {
    for (let c = 0; c < fc - 1; c++) {
      if (getBit(bit++) && tileAt[r * fc + c] === tileAt[r * fc + c + 1]) return null;
    }
  }

  if (nIdx < 0) return Array.from(tileAt);

  const expectedNLen = Math.ceil(tCount / 4);
  if (nHex.length !== expectedNLen || !/^[0-9a-f]+$/i.test(nHex)) return null;
  const nNib = new Uint8Array(expectedNLen);
  for (let i = 0; i < expectedNLen; i++) nNib[i] = parseInt(nHex[i], 16);
  const raw = new Array(F);
  for (let f = 0; f < F; f++) {
    const tid = tileAt[f];
    const isNeut = (nNib[tid >> 2] >> (3 - (tid & 3))) & 1;
    raw[f] = isNeut ? -(tid + 1) : tid;
  }
  return canonicalizeMeji(raw, fr, fc);
}

/** True if edge `x` is an internal (non-playable) edge strictly inside a Mejilink tile. */
export function isMejiInternalEdge(raw, rows, cols, x) {
  const meji = raw.meji;
  if (!meji || !meji.length) return false;
  const fr = rows - 1, fc = cols - 1;
  if (meji.length !== fr * fc) return false;
  const cell = x >> 1;
  const r = (cell / cols) | 0, c = cell % cols;
  if ((x & 1) === 0) {
    // Horizontal edge (r,c)-(r,c+1): separates face (r-1,c) and face (r,c)
    if (r <= 0 || r >= rows - 1 || c < 0 || c >= fc) return false;
    return meji[(r - 1) * fc + c] === meji[r * fc + c];
  }
  // Vertical edge (r,c)-(r+1,c): separates face (r,c-1) and face (r,c)
  if (c <= 0 || c >= cols - 1 || r < 0 || r >= fr) return false;
  return meji[r * fc + (c - 1)] === meji[r * fc + c];
}

// ------------------------------------------------------------ Compilation

/** True if edge `x` is an active playable tile-border edge on a Mejilink board. */
export function isMejiEdge(P, x) {
  return Boolean(P.hasMejilink && P._emjOff && P._emjOff[x] < P._emjOff[x + 1]);
}

/** Compile Mejilink tile & atomic degree-2 chain tables onto `P` (called from `compile()` in `js/logic.js`). */
export function compileMejilink(P, raw) {
  const { rows, cols, N, numEdges, ed, nb, edgeA, edgeB } = P;
  const fr = Math.max(0, rows - 1), fc = Math.max(0, cols - 1), F = fr * fc;
  const rawMeji = raw.meji;
  if (!rawMeji || !rawMeji.length || F === 0) {
    P.hasMejilink = false;
    P.mejiHasNeutral = false;
    P.meji = [];
    P.mejiTiles = [];
    P.mejiAllTiles = [];
    P.mejiChains = [];
    P.mejiTileAt = null;
    P.mejiChainOfEdge = null;
    P.mejiImpossible = false;
    P._emjOff = null;
    P._emjData = null;
    return;
  }

  const canon = canonicalizeMeji(rawMeji, fr, fc);
  if (!canon) throw new Error(`invalid meji tile array (expected length ${F})`);

  // Map every tile (both clued >= 0 and neutral < 0) to a compact all-tile index 0..allCount-1
  const rawToAll = new Map();
  const allTileAt = new Int16Array(F);
  const allIsNeutral = [];
  let hasNeutral = false;
  for (let f = 0; f < F; f++) {
    const v = canon[f];
    let aid = rawToAll.get(v);
    if (aid === undefined) {
      aid = allIsNeutral.length;
      rawToAll.set(v, aid);
      const neut = v < 0;
      allIsNeutral.push(neut);
      if (neut) hasNeutral = true;
    }
    allTileAt[f] = aid;
  }
  const allCount = allIsNeutral.length;
  const allTileFaces = Array.from({ length: allCount }, () => []);
  for (let f = 0; f < F; f++) allTileFaces[allTileAt[f]].push(f);

  // Verify every tile (clued and neutral) is orthogonally connected
  let impossible = false;
  const vis = new Uint8Array(F);
  const q = new Int16Array(F);
  for (let aid = 0; aid < allCount; aid++) {
    const faces = allTileFaces[aid];
    if (!faces.length) { impossible = true; continue; }
    let qh = 0, qt = 0;
    vis[faces[0]] = 1;
    q[qt++] = faces[0];
    while (qh < qt) {
      const f = q[qh++];
      const r = (f / fc) | 0, c = f % fc;
      for (let d = 0; d < 4; d++) {
        const nr = r + DR[d], nc = c + DC[d];
        if (nr < 0 || nc < 0 || nr >= fr || nc >= fc) continue;
        const g = nr * fc + nc;
        if (!vis[g] && allTileAt[g] === aid) { vis[g] = 1; q[qt++] = g; }
      }
    }
    if (qt !== faces.length) impossible = true;
  }

  // Assign clued tile indices 0..numClued-1 (neutral tiles map to -1)
  const allToClued = new Int16Array(allCount).fill(-1);
  let numClued = 0;
  for (let aid = 0; aid < allCount; aid++) {
    if (!allIsNeutral[aid]) allToClued[aid] = numClued++;
  }

  // Collect playable border edges per tile (all-tiles and clued-only CSR)
  const allTileEdgesList = Array.from({ length: allCount }, () => []);
  const edgeAllTileA = new Int16Array(numEdges).fill(-1);
  const edgeAllTileB = new Int16Array(numEdges).fill(-1);
  const edgeTileA = new Int16Array(numEdges).fill(-1);
  const edgeTileB = new Int16Array(numEdges).fill(-1);
  const emjDeg = new Uint8Array(numEdges);

  for (let x = 0; x < numEdges; x++) {
    if (edgeA[x] < 0) continue;
    const cell = x >> 1;
    const r = (cell / cols) | 0, c = cell % cols;
    let fA = -1, fB = -1;
    if ((x & 1) === 0) {
      if (r > 0 && c < fc) fA = (r - 1) * fc + c;
      if (r < fr && c < fc) fB = r * fc + c;
    } else {
      if (r < fr && c > 0) fA = r * fc + (c - 1);
      if (r < fr && c < fc) fB = r * fc + c;
    }
    const aA = fA >= 0 ? allTileAt[fA] : -1;
    const aB = fB >= 0 ? allTileAt[fB] : -1;
    if (aA >= 0 && aA === aB) continue; // internal edge (already removed)
    edgeAllTileA[x] = aA;
    edgeAllTileB[x] = aB;
    if (aA >= 0) allTileEdgesList[aA].push(x);
    if (aB >= 0) allTileEdgesList[aB].push(x);

    const tA = aA >= 0 ? allToClued[aA] : -1;
    const tB = aB >= 0 ? allToClued[aB] : -1;
    edgeTileA[x] = tA;
    edgeTileB[x] = tB;
    if (tA >= 0) emjDeg[x]++;
    if (tB >= 0) emjDeg[x]++;
  }

  const emjOff = new Int32Array(numEdges + 1);
  for (let x = 0; x < numEdges; x++) emjOff[x + 1] = emjOff[x] + emjDeg[x];
  const emjData = new Int16Array(emjOff[numEdges]);
  for (let x = 0; x < numEdges; x++) {
    let p = emjOff[x];
    if (edgeTileA[x] >= 0) emjData[p++] = edgeTileA[x];
    if (edgeTileB[x] >= 0) emjData[p++] = edgeTileB[x];
  }

  // Vertex degree in the playable tile-border graph
  const vDeg = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    let deg = 0;
    const i4 = i * 4;
    for (let d = 0; d < 4; d++) if (ed[i4 + d] >= 0) deg++;
    vDeg[i] = deg;
  }

  // Decompose playable edges into maximal atomic degree-2 chains
  const chainOfEdge = new Int16Array(numEdges).fill(-1);
  const chains = [];
  const otherEndOf = (x, u) => (edgeA[x] === u ? edgeB[x] : edgeA[x]);
  const nextDeg2Edge = (u, prevX) => {
    const u4 = u * 4;
    for (let d = 0; d < 4; d++) {
      const y = ed[u4 + d];
      if (y >= 0 && y !== prevX) return y;
    }
    return -1;
  };

  // First trace chains starting at junction vertices (vDeg !== 2)
  for (let u = 0; u < N; u++) {
    if (vDeg[u] === 0 || vDeg[u] === 2) continue;
    const u4 = u * 4;
    for (let d = 0; d < 4; d++) {
      const x0 = ed[u4 + d];
      if (x0 < 0 || chainOfEdge[x0] >= 0) continue;
      const cid = chains.length;
      const eList = [x0];
      chainOfEdge[x0] = cid;
      let curX = x0;
      let curV = otherEndOf(x0, u);
      while (vDeg[curV] === 2) {
        const nxtX = nextDeg2Edge(curV, curX);
        if (nxtX < 0 || chainOfEdge[nxtX] >= 0) break;
        chainOfEdge[nxtX] = cid;
        eList.push(nxtX);
        curX = nxtX;
        curV = otherEndOf(nxtX, curV);
      }
      chains.push({
        id: cid,
        edges: Int32Array.from(eList),
        len: eList.length,
        a: u,
        b: curV,
        tileA: edgeTileA[x0],
        tileB: edgeTileB[x0],
        isCycle: false,
      });
    }
  }
  // Then any isolated pure degree-2 cycles (e.g., island tile inside a donut tile, or whole outer border)
  for (let x0 = 0; x0 < numEdges; x0++) {
    if (edgeA[x0] < 0 || chainOfEdge[x0] >= 0) continue;
    const cid = chains.length;
    const eList = [x0];
    chainOfEdge[x0] = cid;
    const startV = edgeA[x0];
    let curX = x0;
    let curV = edgeB[x0];
    while (curV !== startV && vDeg[curV] === 2) {
      const nxtX = nextDeg2Edge(curV, curX);
      if (nxtX < 0 || chainOfEdge[nxtX] >= 0) break;
      chainOfEdge[nxtX] = cid;
      eList.push(nxtX);
      curX = nxtX;
      curV = otherEndOf(nxtX, curV);
    }
    chains.push({
      id: cid,
      edges: Int32Array.from(eList),
      len: eList.length,
      a: startV,
      b: curV,
      tileA: edgeTileA[x0],
      tileB: edgeTileB[x0],
      isCycle: curV === startV,
    });
  }

  // Build per-tile descriptors for all tiles, and filter clued tiles into `P.mejiTiles`
  const allTiles = new Array(allCount);
  const cluedTiles = new Array(numClued);
  for (let aid = 0; aid < allCount; aid++) {
    const isNeutral = allIsNeutral[aid];
    const tid = allToClued[aid];
    const faces = allTileFaces[aid];
    const edges = Int32Array.from(allTileEdgesList[aid]);
    const area = faces.length;
    const perim = edges.length;
    const needOff = area;
    const needOn = perim - area;
    if (!isNeutral && (needOn < 0 || needOn > perim)) impossible = true;

    const seenCh = new Set();
    const tileChains = [];
    const extEdges = [];
    for (let i = 0; i < edges.length; i++) {
      const x = edges[i];
      if (edgeAllTileA[x] < 0 || edgeAllTileB[x] < 0) extEdges.push(x);
      const cid = chainOfEdge[x];
      if (cid >= 0 && !seenCh.has(cid)) {
        seenCh.add(cid);
        const ch = chains[cid];
        const neighborTile = ch.tileA === tid ? ch.tileB : ch.tileA;
        tileChains.push({
          cid,
          edges: ch.edges,
          len: ch.len,
          a: ch.a,
          b: ch.b,
          neighborTile,
          isCycle: ch.isCycle,
        });
      }
    }

    // Centroid & anchor square (closest tile square to centroid)
    let sumR = 0, sumC = 0;
    for (let i = 0; i < faces.length; i++) {
      const f = faces[i];
      sumR += ((f / fc) | 0) + 0.5;
      sumC += (f % fc) + 0.5;
    }
    const cx = sumC / faces.length;
    const cy = sumR / faces.length;
    let anchorFace = faces[0], bestDist = Infinity;
    for (let i = 0; i < faces.length; i++) {
      const f = faces[i];
      const d = Math.hypot(((f / fc) | 0) + 0.5 - cy, (f % fc) + 0.5 - cx);
      if (d < bestDist) { bestDist = d; anchorFace = f; }
    }

    const tileObj = {
      allId: aid,
      id: tid,
      isNeutral,
      faces,
      repFace: faces[0],
      anchorFace,
      area,
      perim,
      needOn,
      needOff,
      edges,
      chains: tileChains,
      extEdges: Int32Array.from(extEdges),
      cx,
      cy,
    };
    allTiles[aid] = tileObj;
    if (!isNeutral) cluedTiles[tid] = tileObj;
  }

  // Unify every tile (clued and neutral) into a single canonical dual face for dual.js / faceparity.js / Auto-Shade
  if (!P.faceRep) {
    const faceRep = new Int16Array(F);
    for (let f = 0; f < F; f++) faceRep[f] = allTiles[allTileAt[f]].repFace;
    P.faceRep = faceRep;
  }

  P.hasMejilink = true;
  P.mejiHasNeutral = hasNeutral;
  P.meji = canon;
  P.mejiTiles = cluedTiles;
  P.mejiAllTiles = allTiles;
  P.mejiChains = chains;
  P.mejiTileAt = allTileAt;
  P.mejiChainOfEdge = chainOfEdge;
  P.mejiEdgeTileA = edgeTileA;
  P.mejiEdgeTileB = edgeTileB;
  P.mejiEdgeAllTileA = edgeAllTileA;
  P.mejiEdgeAllTileB = edgeAllTileB;
  P.mejiVertDeg = vDeg;
  P.mejiImpossible = impossible;
  P._emjOff = emjOff;
  P._emjData = emjData;
  P._mejiNb = nb;
}

// ------------------------------------------------------------ Serialization, symmetry, rotation

function serializeMejilink(p, parts) {
  if (!p.meji || !p.meji.length) return;
  const fr = p.rows - 1, fc = p.cols - 1;
  if (p.meji.length !== fr * fc) return;
  parts.push(`${fr}:${fc}:MJ${encodeMejiWalls(p.meji, fr, fc)}`);
}

function parseMejilinkToken(r, c, tag, acc) {
  if (!tag.startsWith('MJ')) return false;
  const decoded = decodeMejiWalls(tag.slice(2), r, c);
  if (!decoded) return false;
  acc.meji = decoded;
  return true;
}

function symmetryMejilink(p, swap, flipR, flipC) {
  const meji = p.meji;
  if (!meji || !meji.length) return '';
  const fr0 = p.rows - 1, fc0 = p.cols - 1;
  if (meji.length !== fr0 * fc0) return '';
  const fr = swap ? fc0 : fr0;
  const fc = swap ? fr0 : fc0;
  const transformed = new Array(fr * fc);
  for (let r0 = 0; r0 < fr0; r0++) {
    for (let c0 = 0; c0 < fc0; c0++) {
      let r = swap ? c0 : r0;
      let c = swap ? r0 : c0;
      if (flipR) r = fr - 1 - r;
      if (flipC) c = fc - 1 - c;
      transformed[r * fc + c] = meji[r0 * fc0 + c0];
    }
  }
  const canon = canonicalizeMeji(transformed, fr, fc);
  return encodeMejiWalls(canon, fr, fc);
}

function rotateMejilinkCW(p) {
  const meji = p.meji;
  if (!meji || !meji.length) return [];
  const fr0 = p.rows - 1, fc0 = p.cols - 1;
  if (meji.length !== fr0 * fc0) return [];
  const fr1 = fc0, fc1 = fr0;
  const out = new Array(fr1 * fc1);
  for (let r = 0; r < fr0; r++) {
    for (let c = 0; c < fc0; c++) {
      out[c * fc1 + (fr0 - 1 - r)] = meji[r * fc0 + c];
    }
  }
  return canonicalizeMeji(out, fr1, fc1);
}

// ------------------------------------------------------------ Exact solver & dynamic chain grouping

/**
 * Partition a tile's undecided edges into effective atomic groups (each group must be all ON or all OFF):
 * - First collapse static degree-2 chains whose edges are all `E_UNKNOWN`.
 * - Then, when `mergeOpenCorners` is true, also merge two undecided chains meeting at a vertex `v`
 *   where every OTHER incident edge at `v` is already `E_OFF` (making `v` an effective degree-2 corner!).
 * Returns `{ on, off, unk, remOn, remOff, groups, hasPartial }` where each group is `{ edges, len, chains }`.
 */
function analyzeTile(P, e, tile, { mergeOpenCorners = false } = {}) {
  let on = 0, off = 0, unk = 0;
  const tEdges = tile.edges;
  for (let i = 0; i < tEdges.length; i++) {
    const ev = e[tEdges[i]];
    if (ev === E_ON) on++;
    else if (ev === E_OFF) off++;
    else unk++;
  }
  const remOn = tile.needOn - on;
  const remOff = tile.needOff - off;
  if (unk === 0 || remOn < 0 || remOff < 0) {
    return { on, off, unk, remOn, remOff, groups: [], hasPartial: false };
  }

  // Build initial undecided items from static chains
  const items = [];
  let hasPartial = false;
  for (let ci = 0; ci < tile.chains.length; ci++) {
    const ch = tile.chains[ci];
    const chE = ch.edges;
    let cUnk = 0;
    for (let j = 0; j < chE.length; j++) if (e[chE[j]] === E_UNKNOWN) cUnk++;
    if (cUnk === 0) continue;
    if (cUnk === ch.len) {
      items.push({ edges: Array.from(chE), len: ch.len, a: ch.a, b: ch.b, isCycle: ch.isCycle, mergedVerts: [] });
    } else {
      // Mid-propagation partially decided chain: treat each unknown edge individually so subset-sum stays 100% sound
      hasPartial = true;
      for (let j = 0; j < chE.length; j++) {
        if (e[chE[j]] === E_UNKNOWN) {
          const x = chE[j];
          items.push({ edges: [x], len: 1, a: P.edgeA[x], b: P.edgeB[x], isCycle: false, mergedVerts: [] });
        }
      }
    }
  }

  if (!mergeOpenCorners || hasPartial || items.length < 2) {
    return { on, off, unk, remOn, remOff, groups: items, hasPartial };
  }

  // Merge pairs of undecided groups meeting at a vertex whose ONLY undecided edges are those two (all others E_OFF)
  const ed = P.ed;
  const isPureDeg2Now = (v) => {
    const v4 = v * 4;
    let uCnt = 0;
    for (let d = 0; d < 4; d++) {
      const y = ed[v4 + d];
      if (y < 0) continue;
      if (e[y] === E_ON) return false;
      if (e[y] === E_UNKNOWN) uCnt++;
    }
    return uCnt === 2;
  };

  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < items.length && !merged; i++) {
      const A = items[i];
      if (A.isCycle) continue;
      for (let j = i + 1; j < items.length; j++) {
        const B = items[j];
        if (B.isCycle) continue;
        let shared = -1, nextA = -1, nextB = -1;
        if (A.a === B.a && isPureDeg2Now(A.a)) { shared = A.a; nextA = A.b; nextB = B.b; }
        else if (A.a === B.b && isPureDeg2Now(A.a)) { shared = A.a; nextA = A.b; nextB = B.a; }
        else if (A.b === B.a && isPureDeg2Now(A.b)) { shared = A.b; nextA = A.a; nextB = B.b; }
        else if (A.b === B.b && isPureDeg2Now(A.b)) { shared = A.b; nextA = A.a; nextB = B.a; }
        if (shared >= 0) {
          A.edges = A.edges.concat(B.edges);
          A.len += B.len;
          A.a = nextA;
          A.b = nextB;
          A.isCycle = (nextA === nextB);
          A.mergedVerts.push(shared, ...B.mergedVerts);
          items.splice(j, 1);
          merged = true;
          break;
        }
      }
    }
  }

  return { on, off, unk, remOn, remOff, groups: items, hasPartial };
}

/** Exact BigInt subset-sum reachability over group lengths `lens` for target `target`. */
function subsetSumMask(lens, skipIdx = -1) {
  let mask = 1n;
  for (let i = 0; i < lens.length; i++) {
    if (i === skipIdx) continue;
    mask |= (mask << BigInt(lens[i]));
  }
  return mask;
}

/** Exact solver propagator for Mejilink tile index `tIdx` (called from `js/logic.js` `propagate()`). */
export function propagateMejiTile(P, st, tIdx, setEdge) {
  const tile = P.mejiTiles[tIdx];
  const e = st.e;
  let on = 0, off = 0, unk = 0;
  const tEdges = tile.edges;
  for (let i = 0; i < tEdges.length; i++) {
    const ev = e[tEdges[i]];
    if (ev === E_ON) on++;
    else if (ev === E_OFF) off++;
    else unk++;
  }
  const needOn = tile.needOn, needOff = tile.needOff;
  if (on > needOn || off > needOff) return false;
  if (unk === 0) return true;
  const remOn = needOn - on;
  const remOff = needOff - off;

  if (remOn === 0) {
    for (let i = 0; i < tEdges.length; i++) {
      if (e[tEdges[i]] === E_UNKNOWN && !setEdge(tEdges[i], E_OFF)) return false;
    }
    return true;
  }
  if (remOff === 0) {
    for (let i = 0; i < tEdges.length; i++) {
      if (e[tEdges[i]] === E_UNKNOWN && !setEdge(tEdges[i], E_ON)) return false;
    }
    return true;
  }

  // Atomic chain bounds + subset-sum feasibility & forced chains
  const chains = tile.chains;
  const openLens = [];
  const openChains = [];
  let hasPartial = false;
  for (let ci = 0; ci < chains.length; ci++) {
    const ch = chains[ci];
    const chE = ch.edges;
    let cUnk = 0;
    for (let j = 0; j < chE.length; j++) if (e[chE[j]] === E_UNKNOWN) cUnk++;
    if (cUnk === 0) continue;
    if (cUnk === ch.len) {
      if (ch.len > remOn) {
        for (let j = 0; j < chE.length; j++) {
          if (e[chE[j]] === E_UNKNOWN && !setEdge(chE[j], E_OFF)) return false;
        }
        return true; // re-queued via setEdge
      }
      if (ch.len > remOff) {
        for (let j = 0; j < chE.length; j++) {
          if (e[chE[j]] === E_UNKNOWN && !setEdge(chE[j], E_ON)) return false;
        }
        return true;
      }
      openLens.push(ch.len);
      openChains.push(ch);
    } else {
      hasPartial = true;
    }
  }

  if (!hasPartial && openLens.length > 0 && openLens.length <= 16) {
    const targetBit = 1n << BigInt(remOn);
    const fullMask = subsetSumMask(openLens);
    if ((fullMask & targetBit) === 0n) return false;
    for (let i = 0; i < openChains.length; i++) {
      const without = subsetSumMask(openLens, i);
      const canSkip = (without & targetBit) !== 0n;
      const w = openLens[i];
      const canTake = remOn >= w && (without & (1n << BigInt(remOn - w))) !== 0n;
      if (!canSkip && !canTake) return false;
      if (!canSkip) {
        const chE = openChains[i].edges;
        for (let j = 0; j < chE.length; j++) {
          if (e[chE[j]] === E_UNKNOWN && !setEdge(chE[j], E_ON)) return false;
        }
        return true;
      }
      if (!canTake) {
        const chE = openChains[i].edges;
        for (let j = 0; j < chE.length; j++) {
          if (e[chE[j]] === E_UNKNOWN && !setEdge(chE[j], E_OFF)) return false;
        }
        return true;
      }
    }
  }

  return true;
}

/** True if closed loop `edges` satisfies every Mejilink tile's unused-border === area rule. */
function isMejiSatisfied(P, edges) {
  if (!P.hasMejilink) return true;
  if (P.mejiImpossible) return false;
  for (let t = 0; t < P.mejiTiles.length; t++) {
    const tile = P.mejiTiles[t];
    let on = 0;
    const tEdges = tile.edges;
    for (let i = 0; i < tEdges.length; i++) if (edges[tEdges[i]] === E_ON) on++;
    if (on !== tile.needOn) return false;
  }
  return true;
}

/** First unsatisfied Mejilink tile index (or -1 if all satisfied). */
export function firstUnsatisfiedMeji(P, st) {
  if (!P.hasMejilink) return -1;
  const e = st.e;
  for (let t = 0; t < P.mejiTiles.length; t++) {
    const tile = P.mejiTiles[t];
    let on = 0;
    const tEdges = tile.edges;
    for (let i = 0; i < tEdges.length; i++) if (e[tEdges[i]] === E_ON) on++;
    if (on !== tile.needOn) return t;
  }
  return -1;
}

/** First tile index that would be violated if all remaining unknown edges closed as OFF (or -1). */
export function firstUnsatisfiedMejiOnClose(P, st, extraEdge = -1) {
  if (!P.hasMejilink) return -1;
  const e = st.e;
  for (let t = 0; t < P.mejiTiles.length; t++) {
    const tile = P.mejiTiles[t];
    let on = 0;
    const tEdges = tile.edges;
    for (let i = 0; i < tEdges.length; i++) {
      const x = tEdges[i];
      if (e[x] === E_ON || x === extraEdge) on++;
    }
    if (on !== tile.needOn) return t;
  }
  return -1;
}

/** Contradiction check for `imagine.js` / `rating.js`. */
export function mejiContradiction(P, st) {
  if (!P.hasMejilink) return null;
  if (P.mejiImpossible) return { kind: 'meji', tileIdx: 0, face: 0, why: 'impossible' };
  const e = st.e;
  for (let t = 0; t < P.mejiTiles.length; t++) {
    const tile = P.mejiTiles[t];
    const info = analyzeTile(P, e, tile, { mergeOpenCorners: true });
    if (info.remOn < 0) return { kind: 'meji', tileIdx: t, face: tile.anchorFace, area: tile.area, needOn: tile.needOn, why: 'tooManyOn' };
    if (info.remOff < 0) return { kind: 'meji', tileIdx: t, face: tile.anchorFace, area: tile.area, needOn: tile.needOn, why: 'tooManyOff' };
    if (info.unk > 0 && !info.hasPartial && info.groups.length > 0 && info.groups.length <= 16) {
      const lens = info.groups.map((g) => g.len);
      const mask = subsetSumMask(lens);
      if ((mask & (1n << BigInt(info.remOn))) === 0n) {
        return { kind: 'meji', tileIdx: t, face: tile.anchorFace, area: tile.area, needOn: tile.needOn, why: 'noSubsetSum' };
      }
    }
  }
  return null;
}

// ------------------------------------------------------------ Live UI state & Auto-X

/** Per-tile live UI state (`'bad' | 'done' | 'ok'`), strictly zero false positives. */
export function mejiStates(P, marks) {
  if (!P.hasMejilink) return [];
  const em = marks.edges;
  const out = new Array(P.mejiTiles.length);
  for (let t = 0; t < P.mejiTiles.length; t++) {
    const tile = P.mejiTiles[t];
    let on = 0, off = 0, unk = 0;
    const tEdges = tile.edges;
    for (let i = 0; i < tEdges.length; i++) {
      const v = em[tEdges[i]];
      if (v === 1) on++;
      else if (v === 2) off++;
      else unk++;
    }
    if (on > tile.needOn || off > tile.needOff) { out[t] = 'bad'; continue; }
    if (unk === 0) { out[t] = on === tile.needOn ? 'done' : 'bad'; continue; }

    // Check atomic chain feasibility on static degree-2 chains (must all agree in any valid loop!)
    let chainConflict = false;
    let forcedOn = 0, forcedOff = 0;
    const openLens = [];
    for (let ci = 0; ci < tile.chains.length; ci++) {
      const ch = tile.chains[ci];
      let cOn = 0, cOff = 0;
      for (let j = 0; j < ch.edges.length; j++) {
        const v = em[ch.edges[j]];
        if (v === 1) cOn++;
        else if (v === 2) cOff++;
      }
      if (cOn > 0 && cOff > 0) { chainConflict = true; break; }
      if (cOn > 0) forcedOn += ch.len;
      else if (cOff > 0) forcedOff += ch.len;
      else openLens.push(ch.len);
    }
    if (chainConflict || forcedOn > tile.needOn || forcedOff > tile.needOff) {
      out[t] = 'bad';
      continue;
    }
    const remOn = tile.needOn - forcedOn;
    if (openLens.length <= 16) {
      const mask = subsetSumMask(openLens);
      if ((mask & (1n << BigInt(remOn))) === 0n) {
        out[t] = 'bad';
        continue;
      }
    }
    out[t] = 'ok';
  }
  return out;
}

/** Auto-X: when a Mejilink tile reaches its loop-edge target `needOn`, cross out its remaining blank borders. */
function autoXMejilink(P, w, add) {
  if (!P.hasMejilink) return false;
  let changed = false;
  for (let t = 0; t < P.mejiTiles.length; t++) {
    const tile = P.mejiTiles[t];
    let on = 0;
    const tEdges = tile.edges;
    for (let i = 0; i < tEdges.length; i++) if (w[tEdges[i]] === 1) on++;
    if (on !== tile.needOn) continue;
    for (let i = 0; i < tEdges.length; i++) {
      const x = tEdges[i];
      if (w[x] !== 1 && add(x)) changed = true;
    }
  }
  return changed;
}

// ------------------------------------------------------------ Named human rules

/** Rule 1 (Beginner, weight 4): tile's loop-edge budget or unused-edge budget is completely full. */
function findMejiCount(P, st, { fast } = {}) {
  if (!P.hasMejilink) return [];
  const e = st.e;
  const out = [];
  for (let t = 0; t < P.mejiTiles.length; t++) {
    const tile = P.mejiTiles[t];
    let on = 0, off = 0;
    const open = [];
    const tEdges = tile.edges;
    for (let i = 0; i < tEdges.length; i++) {
      const x = tEdges[i];
      if (e[x] === E_ON) on++;
      else if (e[x] === E_OFF) off++;
      else open.push(x);
    }
    if (!open.length) continue;
    if (on === tile.needOn) {
      out.push({
        sets: open.map((x) => ['e', x, E_OFF]),
        info: { tileIdx: t, face: tile.anchorFace, mode: 'close', area: tile.area, needOn: tile.needOn, perim: tile.perim },
      });
      if (fast) return out;
    } else if (off === tile.needOff) {
      out.push({
        sets: open.map((x) => ['e', x, E_ON]),
        info: { tileIdx: t, face: tile.anchorFace, mode: 'fill', area: tile.area, needOn: tile.needOn, perim: tile.perim },
      });
      if (fast) return out;
    }
  }
  return out;
}

/** Rule 2 (Beginner, weight 6): an undecided static degree-2 chain is too long to draw (> remOn) or too long to skip (> remOff). */
export function findMejiChainBound(P, st, { fast } = {}) {
  if (!P.hasMejilink) return [];
  const e = st.e;
  const out = [];
  for (let t = 0; t < P.mejiTiles.length; t++) {
    const tile = P.mejiTiles[t];
    const info = analyzeTile(P, e, tile, { mergeOpenCorners: false });
    if (info.unk === 0 || info.remOn <= 0 || info.remOff <= 0 || info.hasPartial) continue;
    for (let i = 0; i < info.groups.length; i++) {
      const g = info.groups[i];
      if (g.len > info.remOn) {
        out.push({
          sets: g.edges.map((x) => ['e', x, E_OFF]),
          info: {
            tileIdx: t, face: tile.anchorFace, mode: 'tooLongToDraw',
            chainLen: g.len, remOn: info.remOn, remOff: info.remOff,
            area: tile.area, needOn: tile.needOn, perim: tile.perim,
          },
        });
        if (fast) return out;
      } else if (g.len > info.remOff) {
        out.push({
          sets: g.edges.map((x) => ['e', x, E_ON]),
          info: {
            tileIdx: t, face: tile.anchorFace, mode: 'tooLongToSkip',
            chainLen: g.len, remOn: info.remOn, remOff: info.remOff,
            area: tile.area, needOn: tile.needOn, perim: tile.perim,
          },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/**
 * Rule 3 (Medium, weight 10): after crossing out an external branch at a tile corner, two adjacent
 * border chains merge into one combined corridor that now exceeds `remOn` or `remOff`.
 */
function findMejiMergedChain(P, st, { fast } = {}) {
  if (!P.hasMejilink) return [];
  const e = st.e;
  const out = [];
  for (let t = 0; t < P.mejiTiles.length; t++) {
    const tile = P.mejiTiles[t];
    const info = analyzeTile(P, e, tile, { mergeOpenCorners: true });
    if (info.unk === 0 || info.remOn <= 0 || info.remOff <= 0 || info.hasPartial) continue;
    for (let i = 0; i < info.groups.length; i++) {
      const g = info.groups[i];
      if (!g.mergedVerts.length) continue; // unmerged chains already caught by mejiChainBound
      if (g.len > info.remOn) {
        out.push({
          sets: g.edges.map((x) => ['e', x, E_OFF]),
          info: {
            tileIdx: t, face: tile.anchorFace, mode: 'tooLongToDraw',
            chainLen: g.len, remOn: info.remOn, remOff: info.remOff,
            pivots: g.mergedVerts.slice(),
            area: tile.area, needOn: tile.needOn, perim: tile.perim,
          },
        });
        if (fast) return out;
      } else if (g.len > info.remOff) {
        out.push({
          sets: g.edges.map((x) => ['e', x, E_ON]),
          info: {
            tileIdx: t, face: tile.anchorFace, mode: 'tooLongToSkip',
            chainLen: g.len, remOn: info.remOn, remOff: info.remOff,
            pivots: g.mergedVerts.slice(),
            area: tile.area, needOn: tile.needOn, perim: tile.perim,
          },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/**
 * Rule 4 (Medium, weight 12): an external loop segment enters a junction corner `v` of a tile where
 * two undecided border chains of lengths `w1`, `w2` meet (and no 4th open edge leaves `v`):
 * exactly ONE of those two chains must be drawn and the other crossed out!
 * Checks whether taking `w1` vs `w2` is feasible against the tile's remaining chain subset sums.
 */
/** True when a tile's undecided borders form a genuine multi-chain combinatorial knapsack (Hard). */
const isDeepKnapsack = (info) => (
  info.groups.length >= 4 && info.remOn >= 2 && info.remOff >= 2
  && info.groups.some((g) => g.len >= 2)
);

function findMejiLineIn(P, st, { fast, deep = false } = {}) {
  if (!P.hasMejilink) return [];
  const e = st.e, ed = P.ed;
  const out = [];
  for (let t = 0; t < P.mejiTiles.length; t++) {
    const tile = P.mejiTiles[t];
    const info = analyzeTile(P, e, tile, { mergeOpenCorners: true });
    if (info.unk === 0 || info.remOn <= 0 || info.remOff <= 0 || info.hasPartial) continue;
    const groups = info.groups;
    if (groups.length < 2 || groups.length > 16) continue;
    if (isDeepKnapsack(info) !== deep) continue;

    // Map each junction vertex to the undecided groups incident to it on this tile
    const atV = new Map();
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (g.isCycle) continue;
      if (!atV.has(g.a)) atV.set(g.a, []);
      atV.get(g.a).push(i);
      if (g.b !== g.a) {
        if (!atV.has(g.b)) atV.set(g.b, []);
        atV.get(g.b).push(i);
      }
    }

    const tEdgeSet = new Set(tile.edges);
    for (const [v, idxs] of atV.entries()) {
      if (idxs.length !== 2) continue;
      // Check external edges at v: need exactly 1 ON external edge and 0 UNKNOWN external edges
      const v4 = v * 4;
      let extOn = 0, extUnk = 0;
      for (let d = 0; d < 4; d++) {
        const y = ed[v4 + d];
        if (y < 0 || tEdgeSet.has(y)) continue;
        if (e[y] === E_ON) extOn++;
        else if (e[y] === E_UNKNOWN) extUnk++;
      }
      if (extOn !== 1 || extUnk !== 0) continue;

      const i1 = idxs[0], i2 = idxs[1];
      const g1 = groups[i1], g2 = groups[i2];
      // Build subset-sum mask of all OTHER undecided groups on this tile
      let otherMask = 1n;
      let otherSum = 0;
      for (let j = 0; j < groups.length; j++) {
        if (j === i1 || j === i2) continue;
        otherMask |= (otherMask << BigInt(groups[j].len));
        otherSum += groups[j].len;
      }
      const ok1 = info.remOn >= g1.len && (otherMask & (1n << BigInt(info.remOn - g1.len))) !== 0n;
      const ok2 = info.remOn >= g2.len && (otherMask & (1n << BigInt(info.remOn - g2.len))) !== 0n;

      const sets = [];
      let mode = null;
      if (ok1 && !ok2) {
        mode = 'pickOne';
        for (const x of g1.edges) sets.push(['e', x, E_ON]);
        for (const x of g2.edges) sets.push(['e', x, E_OFF]);
      } else if (ok2 && !ok1) {
        mode = 'pickOne';
        for (const x of g2.edges) sets.push(['e', x, E_ON]);
        for (const x of g1.edges) sets.push(['e', x, E_OFF]);
      } else if (ok1 && ok2) {
        // Both choices work, but maybe an OTHER group is forced ON or OFF in BOTH choices!
        // (e.g. Slitherlink-style line-into-3: entering a corner of a 1x1 tile forces both opposite sides ON!)
        const need1 = info.remOn - g1.len;
        const need2 = info.remOn - g2.len;
        for (let j = 0; j < groups.length; j++) {
          if (j === i1 || j === i2) continue;
          const gj = groups[j];
          // Subset-sum of remaining groups excluding i1, i2, j
          let m = 1n;
          for (let k = 0; k < groups.length; k++) {
            if (k === i1 || k === i2 || k === j) continue;
            m |= (m << BigInt(groups[k].len));
          }
          const canSkip1 = need1 >= 0 && (m & (1n << BigInt(need1))) !== 0n;
          const canSkip2 = need2 >= 0 && (m & (1n << BigInt(need2))) !== 0n;
          const canTake1 = need1 >= gj.len && (m & (1n << BigInt(need1 - gj.len))) !== 0n;
          const canTake2 = need2 >= gj.len && (m & (1n << BigInt(need2 - gj.len))) !== 0n;
          if (!canSkip1 && !canSkip2) {
            mode = 'forceOther';
            for (const x of gj.edges) sets.push(['e', x, E_ON]);
          } else if (!canTake1 && !canTake2) {
            mode = 'forceOther';
            for (const x of gj.edges) sets.push(['e', x, E_OFF]);
          }
        }
      }
      if (sets.length) {
        out.push({
          sets,
          info: {
            tileIdx: t, face: tile.anchorFace, pivot: v, mode,
            len1: g1.len, len2: g2.len, remOn: info.remOn, otherSum,
            area: tile.area, needOn: tile.needOn, perim: tile.perim,
          },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/**
 * Rule 5 (Medium, weight 14): exact subset-sum over a tile's undecided border chain lengths
 * forces one or more chains ON or OFF (even though no single chain violates remOn/remOff alone).
 */
function findMejiSubsetSum(P, st, { fast, deep = false } = {}) {
  if (!P.hasMejilink) return [];
  const e = st.e;
  const out = [];
  for (let t = 0; t < P.mejiTiles.length; t++) {
    const tile = P.mejiTiles[t];
    const info = analyzeTile(P, e, tile, { mergeOpenCorners: true });
    if (info.unk === 0 || info.remOn <= 0 || info.remOff <= 0 || info.hasPartial) continue;
    const groups = info.groups;
    if (groups.length < 2 || groups.length > 16) continue;
    if (isDeepKnapsack(info) !== deep) continue;
    const lens = groups.map((g) => g.len);
    const targetBit = 1n << BigInt(info.remOn);
    const sets = [];
    const forcedLens = [];
    for (let i = 0; i < groups.length; i++) {
      const without = subsetSumMask(lens, i);
      const canSkip = (without & targetBit) !== 0n;
      const w = lens[i];
      const canTake = info.remOn >= w && (without & (1n << BigInt(info.remOn - w))) !== 0n;
      if (!canSkip && canTake) {
        for (const x of groups[i].edges) sets.push(['e', x, E_ON]);
        forcedLens.push(w);
      } else if (!canTake && canSkip) {
        for (const x of groups[i].edges) sets.push(['e', x, E_OFF]);
        forcedLens.push(w);
      }
    }
    if (sets.length) {
      const forcedOnLens = [];
      const forcedOffLens = [];
      for (let i = 0; i < groups.length; i++) {
        const without = subsetSumMask(lens, i);
        const canSkip = (without & targetBit) !== 0n;
        const w = lens[i];
        const canTake = info.remOn >= w && (without & (1n << BigInt(info.remOn - w))) !== 0n;
        if (!canSkip && canTake) forcedOnLens.push(w);
        else if (!canTake && canSkip) forcedOffLens.push(w);
      }
      out.push({
        sets,
        info: {
          tileIdx: t, face: tile.anchorFace,
          lens: lens.slice().sort((a, b) => b - a),
          remOn: info.remOn, forcedLens, forcedOnLens, forcedOffLens,
          area: tile.area, needOn: tile.needOn, perim: tile.perim,
        },
      });
      if (fast) return out;
    }
  }
  return out;
}

/**
 * Rule 6 (Medium, weight 15): at a degree-3 junction `v` on a tile where two undecided border chains
 * (`w1`, `w2`) meet one undecided external branch `y`:
 *   - If taking exactly one of `{w1, w2}` can never sum to `remOn` with the remaining borders, a loop
 *     segment cannot enter `v` from outside -> cross out `y`.
 *   - If taking neither or both of `{w1, w2}` can never sum to `remOn`, the two borders at `v` must
 *     disagree -> draw `y`!
 */
function findMejiCornerBranch(P, st, { fast, deep = false } = {}) {
  if (!P.hasMejilink) return [];
  const e = st.e, ed = P.ed;
  const out = [];
  for (let t = 0; t < P.mejiTiles.length; t++) {
    const tile = P.mejiTiles[t];
    const info = analyzeTile(P, e, tile, { mergeOpenCorners: true });
    if (info.unk === 0 || info.remOn <= 0 || info.remOff <= 0 || info.hasPartial) continue;
    const groups = info.groups;
    if (groups.length < 2 || groups.length > 16) continue;
    if (isDeepKnapsack(info) !== deep) continue;

    const atV = new Map();
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (g.isCycle) continue;
      if (!atV.has(g.a)) atV.set(g.a, []);
      atV.get(g.a).push(i);
      if (g.b !== g.a) {
        if (!atV.has(g.b)) atV.set(g.b, []);
        atV.get(g.b).push(i);
      }
    }

    const tEdgeSet = new Set(tile.edges);
    for (const [v, idxs] of atV.entries()) {
      if (idxs.length !== 2) continue;
      const v4 = v * 4;
      let extOn = 0, extUnk = 0, extEdge = -1;
      for (let d = 0; d < 4; d++) {
        const y = ed[v4 + d];
        if (y < 0 || tEdgeSet.has(y)) continue;
        if (e[y] === E_ON) extOn++;
        else if (e[y] === E_UNKNOWN) { extUnk++; extEdge = y; }
      }
      if (extOn !== 0 || extUnk !== 1 || extEdge < 0) continue;

      const i1 = idxs[0], i2 = idxs[1];
      const w1 = groups[i1].len, w2 = groups[i2].len;
      let otherMask = 1n;
      for (let j = 0; j < groups.length; j++) {
        if (j === i1 || j === i2) continue;
        otherMask |= (otherMask << BigInt(groups[j].len));
      }
      const rem = info.remOn;
      const canBranchOn = (rem >= w1 && (otherMask & (1n << BigInt(rem - w1))) !== 0n)
        || (rem >= w2 && (otherMask & (1n << BigInt(rem - w2))) !== 0n);
      const canBranchOff = ((otherMask & (1n << BigInt(rem))) !== 0n)
        || (rem >= w1 + w2 && (otherMask & (1n << BigInt(rem - w1 - w2))) !== 0n);

      if (canBranchOn && !canBranchOff) {
        out.push({
          sets: [['e', extEdge, E_ON]],
          info: {
            tileIdx: t, face: tile.anchorFace, pivot: v, edge: extEdge,
            mode: 'mustEnter', len1: w1, len2: w2, remOn: rem,
            area: tile.area, needOn: tile.needOn, perim: tile.perim,
          },
        });
        if (fast) return out;
      } else if (canBranchOff && !canBranchOn) {
        out.push({
          sets: [['e', extEdge, E_OFF]],
          info: {
            tileIdx: t, face: tile.anchorFace, pivot: v, edge: extEdge,
            mode: 'cannotEnter', len1: w1, len2: w2, remOn: rem,
            area: tile.area, needOn: tile.needOn, perim: tile.perim,
          },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/**
 * Rule 7 (Hard, weight 30): Inside/Outside tile color anchoring (`mejiFaceAnchor`).
 * Because a Mejilink tile is indivisible (all its squares lie wholly Inside or wholly Outside),
 * check how many border edges of tile T touch EXT or already-shaded Outside/Inside neighbors:
 *   - If T = Inside forces > needOn edges ON (or > needOff edges OFF), then T MUST be Outside!
 *   - If T = Outside forces > needOn edges ON (or > needOff edges OFF), then T MUST be Inside!
 * Anchors `st.face[tile.repFace]` and forces every undecided border touching a known-color neighbor/EXT.
 */
function findMejiFaceAnchor(P, st, { fast } = {}) {
  if (!P.hasMejilink || !st.face) return [];
  const e = st.e, face = st.face;
  const dual = getDualEdges(P);
  const EXT = dual.EXT;
  const out = [];

  for (let t = 0; t < P.mejiTiles.length; t++) {
    const tile = P.mejiTiles[t];
    const rep = tile.repFace;
    const knownSide = face[rep];

    // Tally edges of this tile by neighbor color (EXT counts as FACE_OUT)
    let onAlready = 0, offAlready = 0;
    let unkVsOut = 0, unkVsIn = 0;
    const unkOutEdges = [], unkInEdges = [];
    const tEdges = tile.edges;
    for (let i = 0; i < tEdges.length; i++) {
      const x = tEdges[i];
      const ev = e[x];
      if (ev === E_ON) { onAlready++; continue; }
      if (ev === E_OFF) { offAlready++; continue; }
      const aA = P.mejiEdgeAllTileA[x], aB = P.mejiEdgeAllTileB[x];
      const otherAll = aA === tile.allId ? aB : aA;
      const otherSide = otherAll < 0 ? FACE_OUT : face[P.mejiAllTiles[otherAll].repFace];
      if (otherSide === FACE_OUT) { unkVsOut++; unkOutEdges.push(x); }
      else if (otherSide === FACE_IN) { unkVsIn++; unkInEdges.push(x); }
    }
    if (unkVsOut === 0 && unkVsIn === 0) continue;

    // If T's own color is not yet known, check if either Inside or Outside immediately violates needOn/needOff
    let forcedSide = knownSide;
    let blockedReason = null;
    if (!forcedSide) {
      const inTooManyOn = (onAlready + unkVsOut) > tile.needOn;
      const inTooManyOff = (offAlready + unkVsIn) > tile.needOff;
      const outTooManyOn = (onAlready + unkVsIn) > tile.needOn;
      const outTooManyOff = (offAlready + unkVsOut) > tile.needOff;
      const canIn = !inTooManyOn && !inTooManyOff;
      const canOut = !outTooManyOn && !outTooManyOff;
      if (canIn && !canOut) {
        forcedSide = FACE_IN;
        blockedReason = outTooManyOff ? 'outTooManyOff' : 'outTooManyOn';
      } else if (canOut && !canIn) {
        forcedSide = FACE_OUT;
        blockedReason = inTooManyOn ? 'inTooManyOn' : 'inTooManyOff';
      }
    }
    if (!forcedSide) continue;

    const sets = [];
    if (!knownSide) sets.push(['f', rep, forcedSide]);
    for (let i = 0; i < unkOutEdges.length; i++) {
      sets.push(['e', unkOutEdges[i], forcedSide === FACE_IN ? E_ON : E_OFF]);
    }
    for (let i = 0; i < unkInEdges.length; i++) {
      sets.push(['e', unkInEdges[i], forcedSide === FACE_OUT ? E_ON : E_OFF]);
    }
    if (sets.length) {
      out.push({
        sets,
        info: {
          tileIdx: t, face: tile.anchorFace, repFace: rep,
          side: forcedSide, wasKnown: Boolean(knownSide), blockedReason,
          unkVsOut, unkVsIn, extTotal: tile.extEdges.length,
          area: tile.area, needOn: tile.needOn, perim: tile.perim,
          EXT,
        },
      });
      if (fast) return out;
    }
  }
  return out;
}

// Fast local step helpers for imagine.js
export function findEasyMejiStep(P, st, tryEmit) {
  if (!P.hasMejilink) return null;
  for (const hit of findMejiCount(P, st)) {
    const step = tryEmit('mejiCount', hit.sets, hit.info);
    if (step) return step;
  }
  for (const hit of findMejiChainBound(P, st)) {
    const step = tryEmit('mejiChainBound', hit.sets, hit.info);
    if (step) return step;
  }
  return null;
}

export function findMediumMejiStep(P, st, tryEmit) {
  if (!P.hasMejilink) return null;
  for (const hit of findMejiMergedChain(P, st)) {
    const step = tryEmit('mejiMergedChain', hit.sets, hit.info);
    if (step) return step;
  }
  for (const hit of findMejiLineIn(P, st)) {
    const step = tryEmit('mejiLineIn', hit.sets, hit.info);
    if (step) return step;
  }
  for (const hit of findMejiSubsetSum(P, st)) {
    const step = tryEmit('mejiSubsetSum', hit.sets, hit.info);
    if (step) return step;
  }
  for (const hit of findMejiCornerBranch(P, st)) {
    const step = tryEmit('mejiCornerBranch', hit.sets, hit.info);
    if (step) return step;
  }
  return null;
}

const MEJI_RULES = [
  {
    id: 'mejiCount',
    tier: 'Beginner',
    weight: 4,
    find: findMejiCount,
    label: 'a Mejilink tile whose loop-edge target (perimeter − area) or unused-edge target (area) is already met fills or crosses out its remaining borders',
  },
  {
    id: 'mejiChainBound',
    tier: 'Beginner',
    weight: 6,
    find: findMejiChainBound,
    label: 'an unbroken border chain on a Mejilink tile that is longer than its remaining loop-edge budget must be crossed out, or longer than its remaining unused budget must be drawn',
  },
  {
    id: 'mejiMergedChain',
    tier: 'Medium',
    weight: 10,
    find: findMejiMergedChain,
    label: 'crossing out an external branch merges two adjacent borders of a Mejilink tile into one corridor that now exceeds its remaining loop-edge or unused budget',
  },
  {
    id: 'mejiLineIn',
    tier: 'Medium',
    weight: 12,
    find: findMejiLineIn,
    label: 'a loop segment entering a corner of a Mejilink tile must exit along exactly one of the two borders meeting there, forcing the tile’s border choices',
  },
  {
    id: 'mejiSubsetSum',
    tier: 'Medium',
    weight: 14,
    find: findMejiSubsetSum,
    label: 'only certain combinations of 2–3 undecided border lengths on a Mejilink tile sum to its remaining loop-edge target, forcing shared borders on or off',
  },
  {
    id: 'mejiCornerBranch',
    tier: 'Medium',
    weight: 15,
    find: findMejiCornerBranch,
    label: 'at a corner where an outside branch meets two undecided borders of a Mejilink tile (2–3 open chains), the tile’s border target forces whether a loop segment must enter or stay off that branch',
  },
  {
    id: 'mejiFaceAnchor',
    tier: 'Hard',
    weight: 30,
    find: findMejiFaceAnchor,
    label: 'Inside/Outside shading on a Mejilink tile: putting the tile on one side would force too many or too few loop borders against the board edge or shaded neighbors, anchoring its color',
  },
  {
    id: 'mejiSubsetSumDeep',
    tier: 'Hard',
    weight: 34,
    find: (P, st, o) => {
      const a = findMejiLineIn(P, st, { ...o, deep: true });
      if (a.length) return a.map((h) => ({ ...h, info: { ...h.info, subKind: 'lineIn' } }));
      const b = findMejiSubsetSum(P, st, { ...o, deep: true });
      if (b.length) return b;
      const c = findMejiCornerBranch(P, st, { ...o, deep: true });
      if (c.length) return c.map((h) => ({ ...h, info: { ...h.info, subKind: 'cornerBranch' } }));
      return [];
    },
    label: 'combinatorial subset-sum over 4+ mixed-length undecided border chains on a large Mejilink tile forces a border chain, line-in, or corner branch',
    noDoc: 'Rare on the 8×8 Mejilink tasting book; mirrors blockSubsetSumDeep for large 4+-chain tiles.',
  },
];

// ------------------------------------------------------------ Explanations & chain prose

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const tilePhrase = (info) => (
  `this ${info.area}-square tile (needs ${info.needOn} of ${info.perim} borders on the loop, ${info.area} unused)`
);

function explainMejiStep(P, { rule, info, targets }, { cellName, describeMarks, roles, nudgeRoles }) {
  const tile = P.mejiTiles[info.tileIdx];
  const tileFaces = tile ? tile.faces : [info.face];
  const m = describeMarks(P, targets);
  const addFocus = (verts) => {
    for (let i = 0; i < verts.length; i++) {
      if (verts[i] >= 0) {
        roles.focus.push(verts[i]);
        nudgeRoles.focus.push(verts[i]);
      }
    }
  };
  switch (rule) {
    case 'mejiCount': {
      const text = info.mode === 'close'
        ? `${tilePhrase(info)} already has all ${plural(info.needOn, 'loop border')} drawn, so cross out its remaining borders: ${m}.`
        : `${tilePhrase(info)} already has all ${plural(info.area, 'unused border')} crossed out, so its remaining borders must all be drawn: ${m}.`;
      return {
        text,
        nudge: `Count the borders of this ${info.area}-square tile (needs ${info.needOn} drawn, ${info.area} unused).`,
        faces: { clue: tileFaces },
      };
    }
    case 'mejiChainBound': {
      const text = info.mode === 'tooLongToDraw'
        ? `The highlighted length-${info.chainLen} border on ${tilePhrase(info)} exceeds the ${plural(info.remOn, 'loop edge')} left — cross it out: ${m}.`
        : `Skipping the highlighted length-${info.chainLen} border on ${tilePhrase(info)} exceeds the ${plural(info.remOff, 'unused border')} left — draw it: ${m}.`;
      return {
        text,
        nudge: `Compare the length-${info.chainLen} unbroken border on this ${info.area}-square tile against its remaining budget (${info.remOn} drawn, ${info.remOff} unused).`,
        faces: { clue: tileFaces },
      };
    }
    case 'mejiMergedChain': {
      const pivotTxt = info.pivots?.length ? ` through ${info.pivots.map((u) => cellName(P, u)).join(', ')}` : '';
      const text = info.mode === 'tooLongToDraw'
        ? `With the side branch blocked${pivotTxt}, the two borders merge into one length-${info.chainLen} corridor on ${tilePhrase(info)} — too long for the ${plural(info.remOn, 'loop edge')} left: ${m}.`
        : `With the side branch blocked${pivotTxt}, the two borders merge into one length-${info.chainLen} corridor on ${tilePhrase(info)} — too long to leave unused (${info.remOff} left): ${m}.`;
      if (info.pivots?.length) addFocus(info.pivots);
      return {
        text,
        nudge: `Follow the combined border through the highlighted corner of this ${info.area}-square tile.`,
        faces: { clue: tileFaces },
      };
    }
    case 'mejiLineIn': {
      const piv = cellName(P, info.pivot);
      const text = info.mode === 'pickOne'
        ? `A line enters corner ${piv} of ${tilePhrase(info)}, so it takes exactly one of the two borders meeting there (lengths ${info.len1} and ${info.len2}); only one choice lets the remaining borders sum to ${plural(info.remOn, 'loop edge')}: ${m}.`
        : `A line enters corner ${piv} of ${tilePhrase(info)}, so it takes exactly one of the two borders meeting there (lengths ${info.len1} and ${info.len2}); either choice forces the remaining borders to reach ${plural(info.remOn, 'loop edge')}: ${m}.`;
      addFocus([info.pivot]);
      return {
        text,
        nudge: `Look at the line entering corner ${piv} of this ${info.area}-square tile.`,
        faces: { clue: tileFaces },
      };
    }
    case 'mejiSubsetSumDeep':
      if (info.subKind === 'lineIn') return explainMejiStep(P, { rule: 'mejiLineIn', info, targets }, { cellName, describeMarks, roles, nudgeRoles });
      if (info.subKind === 'cornerBranch') return explainMejiStep(P, { rule: 'mejiCornerBranch', info, targets }, { cellName, describeMarks, roles, nudgeRoles });
      // falls through to mejiSubsetSum explanation
    case 'mejiSubsetSum': {
      const list = info.lens.join(', ');
      const onL = info.forcedOnLens || [];
      const offL = info.forcedOffLens || [];
      let why;
      if (onL.length && offL.length) {
        why = `reaching ${info.remOn} requires taking length ${onL.join(' + ')} and skipping length ${offL.join(', ')}`;
      } else if (onL.length) {
        why = `no subset without length ${onL.join(' + ')} can sum to ${info.remOn}`;
      } else {
        why = `no subset including length ${offL.join(', ')} can sum to ${info.remOn}`;
      }
      const text = `On ${tilePhrase(info)}, the undecided borders have lengths [${list}] and must contribute ${plural(info.remOn, 'loop edge')}; ${why}: ${m}.`;
      return {
        text,
        nudge: `Check which combinations of undecided border lengths [${list}] on this ${info.area}-square tile can sum to ${info.remOn}.`,
        faces: { clue: tileFaces },
      };
    }
    case 'mejiCornerBranch': {
      const piv = cellName(P, info.pivot);
      const text = info.mode === 'mustEnter'
        ? `At corner ${piv} of ${tilePhrase(info)}, taking both or neither of the two borders (lengths ${info.len1} and ${info.len2}) cannot reach ${plural(info.remOn, 'loop edge')} — so the loop must enter through ${piv}: ${m}.`
        : `At corner ${piv} of ${tilePhrase(info)}, a line entering from outside would take exactly one of the two borders (lengths ${info.len1} and ${info.len2}), which cannot reach ${plural(info.remOn, 'loop edge')} — cross out the outside branch: ${m}.`;
      addFocus([info.pivot]);
      return {
        text,
        nudge: `Check whether a line can enter corner ${piv} of this ${info.area}-square tile.`,
        faces: { clue: tileFaces },
      };
    }
    case 'mejiFaceAnchor': {
      const sideWord = info.side === FACE_IN ? 'Inside' : 'Outside';
      const oppWord = info.side === FACE_IN ? 'Outside' : 'Inside';
      const why = info.blockedReason === 'outTooManyOff'
        ? `being Outside would leave too many borders unused (> ${info.area})`
        : info.blockedReason === 'outTooManyOn'
          ? `being Outside would force too many loop borders (> ${info.needOn})`
          : info.blockedReason === 'inTooManyOn'
            ? `being Inside would force too many loop borders (> ${info.needOn})`
            : info.blockedReason === 'inTooManyOff'
              ? `being Inside would leave too many borders unused (> ${info.area})`
              : `its ${sideWord} color determines every border against known neighbors`;
      const text = info.wasKnown
        ? `This ${info.area}-square tile is ${sideWord}, which fixes its borders against known-color neighbors: ${m}.`
        : `Inside/Outside shading: on ${tilePhrase(info)}, ${why}, so the tile cannot be ${oppWord} — it must be ${sideWord}: ${m}.`;
      const faceHighlights = {
        clue: tileFaces,
        ...(info.side === FACE_IN ? { in: tileFaces } : { out: tileFaces }),
      };
      return {
        text,
        nudge: `Test whether this ${info.area}-square tile can be Inside or Outside against the board edge and shaded neighbors.`,
        faces: faceHighlights,
      };
    }
    default:
      return null;
  }
}

function describeMejiChainStep(P, s, { edgeName, joinList }) {
  if (!s.rule || !s.rule.startsWith('meji')) return null;
  const tile = P.mejiTiles[s.info.tileIdx];
  const area = tile ? tile.area : s.info.area;
  const segs = formatChainEdgeSets(P, s.sets, edgeName, joinList);
  return `${area}-square tile ${segs}`;
}

// ------------------------------------------------------------ SVG Rendering (Board, Print, Doc)

/** Build SVG path data for interior sub-cell hairlines (inside tiles) and dotted tile borders. */
function mejiPaths(P, ox, oy, S) {
  const { rows, cols, edgeA, mejiTileAt } = P;
  const fr = rows - 1, fc = cols - 1;
  let innerD = '';
  let borderD = '';
  // Horizontal edges
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < fc; c++) {
      const x = 2 * (r * cols + c);
      const x1 = ox + c * S, y1 = oy + r * S, x2 = ox + (c + 1) * S;
      if (edgeA[x] >= 0) {
        borderD += `M${x1} ${y1}H${x2}`;
      } else if (r > 0 && r < rows - 1 && mejiTileAt[(r - 1) * fc + c] === mejiTileAt[r * fc + c]) {
        innerD += `M${x1} ${y1}H${x2}`;
      }
    }
  }
  // Vertical edges
  for (let r = 0; r < fr; r++) {
    for (let c = 0; c < cols; c++) {
      const x = 2 * (r * cols + c) + 1;
      const x1 = ox + c * S, y1 = oy + r * S, y2 = oy + (r + 1) * S;
      if (edgeA[x] >= 0) {
        borderD += `M${x1} ${y1}V${y2}`;
      } else if (c > 0 && c < cols - 1 && mejiTileAt[r * fc + (c - 1)] === mejiTileAt[r * fc + c]) {
        innerD += `M${x1} ${y1}V${y2}`;
      }
    }
  }
  return { innerD, borderD };
}

function renderMejiBoard(P, { S, vx, vy, states, show }) {
  const fc = P.cols - 1;
  let g = '';
  // Diagonal hatch pattern for neutral (unclued) tiles (pattern #meji-neutral-pat defined in board.js <defs>)
  if (P.mejiHasNeutral) {
    for (let i = 0; i < P.mejiAllTiles.length; i++) {
      const tile = P.mejiAllTiles[i];
      if (!tile.isNeutral) continue;
      for (let k = 0; k < tile.faces.length; k++) {
        const f = tile.faces[k];
        const r = (f / fc) | 0, c = f % fc;
        g += `<rect class="meji-tile-neutral" x="${vx(c)}" y="${vy(r)}" width="${S}" height="${S}"/>`;
        g += `<rect fill="url(#meji-neutral-pat)" x="${vx(c)}" y="${vy(r)}" width="${S}" height="${S}" pointer-events="none"/>`;
      }
    }
  }
  // Bad / done tile fills (subtle)
  for (let t = 0; t < P.mejiTiles.length; t++) {
    const st = states[t];
    const isBad = st === 'bad' && show.has(`mj${t}`);
    const isDone = st === 'done';
    if (!isBad && !isDone) continue;
    const cls = isBad ? 'meji-tile-bad' : 'meji-tile-done';
    const faces = P.mejiTiles[t].faces;
    for (let i = 0; i < faces.length; i++) {
      const f = faces[i];
      const r = (f / fc) | 0, c = f % fc;
      g += `<rect class="${cls}" x="${vx(c)}" y="${vy(r)}" width="${S}" height="${S}"/>`;
    }
  }
  const { innerD, borderD } = mejiPaths(P, vx(0), vy(0), S);
  if (innerD) g += `<path class="meji-inner" d="${innerD}"/>`;
  if (borderD) g += `<path class="meji-border" d="${borderD}"/>`;
  return g;
}

function renderMejiPrint(P) {
  const fc = P.cols - 1;
  let g = '';
  if (P.mejiHasNeutral) {
    for (let i = 0; i < P.mejiAllTiles.length; i++) {
      const tile = P.mejiAllTiles[i];
      if (!tile.isNeutral) continue;
      for (let k = 0; k < tile.faces.length; k++) {
        const f = tile.faces[k];
        const r = (f / fc) | 0, c = f % fc;
        g += `<rect x="${c}" y="${r}" width="1" height="1" fill="#efefef"/>`;
        g += `<path d="M${c} ${r + 0.5}L${c + 0.5} ${r}M${c} ${r + 1}L${c + 1} ${r}M${c + 0.5} ${r + 1}L${c + 1} ${r + 0.5}" fill="none" stroke="#c8c8c8" stroke-width="0.03"/>`;
      }
    }
  }
  const { innerD, borderD } = mejiPaths(P, 0, 0, 1);
  if (innerD) g += `<path class="meji-print-inner" d="${innerD}" fill="none" stroke="#d8d8d8" stroke-width="0.025"/>`;
  if (borderD) g += `<path class="meji-print-border" d="${borderD}" fill="none" stroke="#444" stroke-width="0.055" stroke-dasharray="0.14 0.11"/>`;
  return g;
}

function renderMejiDoc(P, { S, vx, vy }) {
  const fc = P.cols - 1;
  let g = '';
  if (P.mejiHasNeutral) {
    const pid = `meji-doc-pat-${P.rows}x${P.cols}`;
    g += `<defs><pattern id="${pid}" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">`
      + '<line x1="0" y1="0" x2="0" y2="8" stroke="#9ca3af" stroke-opacity="0.38" stroke-width="1.5"/>'
      + '</pattern></defs>';
    for (let i = 0; i < P.mejiAllTiles.length; i++) {
      const tile = P.mejiAllTiles[i];
      if (!tile.isNeutral) continue;
      for (let k = 0; k < tile.faces.length; k++) {
        const f = tile.faces[k];
        const r = (f / fc) | 0, c = f % fc;
        g += `<rect x="${vx(c)}" y="${vy(r)}" width="${S}" height="${S}" fill="#f3f4f6" fill-opacity="0.55"/>`;
        g += `<rect x="${vx(c)}" y="${vy(r)}" width="${S}" height="${S}" fill="url(#${pid})"/>`;
      }
    }
  }
  const { innerD, borderD } = mejiPaths(P, vx(0), vy(0), S);
  if (innerD) g += `<path d="${innerD}" fill="none" stroke="#eceff3" stroke-width="1"/>`;
  if (borderD) g += `<path d="${borderD}" fill="none" stroke="#6b7280" stroke-width="1.8" stroke-dasharray="4 3.5"/>`;
  return g;
}

// ------------------------------------------------------------ Variant descriptor

export const mejilinkVariant = {
  id: 'mejilink',
  name: 'Mejilink',
  field: 'meji',
  preserveOrder: true,
  ruleFlag: 'mejiOnly',
  closeInfoKey: 'mejiIdx',
  active: (P) => Boolean(P && P.hasMejilink),
  compile: compileMejilink,
  serialize: serializeMejilink,
  parseToken: parseMejilinkToken,
  symmetry: symmetryMejilink,
  rotateCW: rotateMejilinkCW,
  isSatisfied: isMejiSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedMejiOnClose,
  clueStates: mejiStates,
  autoX: autoXMejilink,
  rules: MEJI_RULES,
  explain: explainMejiStep,
  describeChainStep: describeMejiChainStep,
  describeCloseTarget(P, info) {
    const tIdx = info.mejiIdx;
    if (tIdx === undefined || tIdx < 0) return null;
    const tile = P.mejiTiles[tIdx];
    if (!tile) return null;
    return {
      label: `the ${tile.area}-square tile (needs ${tile.needOn} loop edges)`,
      shortLabel: `a ${tile.area}-square tile`,
      faces: { clue: tile.faces },
    };
  },
  describeBroke(P, broke) {
    if (broke.kind !== 'meji') return null;
    const tile = P.mejiTiles[broke.tileIdx];
    const text = broke.why === 'tooManyOn'
      ? `this ${broke.area}-square tile gets more than ${plural(broke.needOn, 'loop edge')}`
      : broke.why === 'tooManyOff'
        ? `this ${broke.area}-square tile gets more than ${plural(broke.area, 'unused border')}`
        : `this ${broke.area}-square tile can no longer reach ${plural(broke.needOn, 'loop edge')}`;
    return { text, cells: [], area: [], faces: tile ? { problem: tile.faces } : null };
  },
  preservesSymmetry(P, def) {
    const fr = P.rows - 1, fc = P.cols - 1;
    const tileAt = P.mejiTileAt;
    for (let r = 0; r < fr; r++) {
      for (let c = 0; c < fc; c++) {
        const [r2, c2] = def.map(r, c, fr, fc);
        if ((tileAt[r * fc + c] >= 0) !== (tileAt[r2 * fc + c2] >= 0)) return false;
      }
    }
    return true;
  },
  docSection: {
    id: 'puzzle-mejilink',
    title: 'Mejilink',
    icon: '🧱',
    summaryMd: 'Draw a single closed loop along the **dotted tile borders** only (never through the inside of a tile). For every plain tile, the number of **unused** dotted borders around it must equal its **area** in squares. Hatched tiles are neutral (no border count).',
    summaryHtml: 'Draw a single closed loop along the <b>dotted tile borders</b> only (never through the inside of a tile). For every plain tile, the number of <b>unused</b> dotted borders around it must equal its <b>area</b> in squares. Hatched tiles are neutral (no border count).',
  },
  badKeyPrefix: 'mj',
  renderLayer: 'face',
  renderBoard: renderMejiBoard,
  renderPrint: renderMejiPrint,
  renderDoc: renderMejiDoc,
  printLegend(puzzles, icon) {
    if (!puzzles.some((p) => p && (p.hasMejilink || p.meji?.length))) return null;
    return {
      id: 'mejilink',
      cardId: 'help-card-mejilink',
      icon: icon('<rect x="1.5" y="4" width="13" height="8" fill="#fff" stroke="#444" stroke-width="1.2" stroke-dasharray="2.2 1.5"/><line x1="8" y1="4.5" x2="8" y2="11.5" stroke="#d0d0d0" stroke-width="0.8"/>'),
      text: 'Unused dotted borders around each tile equal its area in squares',
    };
  },
  auditLabel: 'Mejilink',
  auditSeed: 211,
  stateKey: 'mejiState',
  helpCardId: 'help-card-mejilink',
  helpClause: 'trace only the dotted tile borders so every tile has as many unused borders as its area in squares',
  guideAnchor: '#variant-mejilink',
  hasHintClue: (P, info) => Boolean(P && P.hasMejilink && info && info.tileIdx !== undefined),
  hintClueLabel: () => 'this tile',
};
