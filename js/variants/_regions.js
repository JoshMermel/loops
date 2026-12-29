// Shared vertex-partition region layer (pure logic & SVG path helpers, no DOM).
// Reused by Entry-Exit, Double Back, Detour, and future region-partition loop variants
// (Moon or Sun, Dotchi-Loop, Country Road, Maxi Loop).
//
// Representation:
//   * Raw & compiled `p.regions`: Array<number> of length rows*cols giving each vertex's canonical
//     region ID `0..numRegions-1` in row-major first-appearance order (or omitted/null if no regions).
//   * CSV token: `RG:<base62-chars>` (1 char per vertex using 0-9a-zA-Z, up to 62 regions).
//   * Compiled structures attached to `P`:
//       P.hasRegions     boolean
//       P.regions        canonical Array<number>(N) (or empty array)
//       P.regionOf       Int16Array(N) (-1 if no regions or void)
//       P.numRegions     number of regions
//       P.regionList     Array<{ id, cells, borderEdges, innerEdges, topLeftCell, topLeftR, topLeftC }>
//       P._erOff/_erData CSR mapping each edge x -> the 1 (inner) or 2 (border) region IDs it touches
//       P.regionsInvalid true if malformed length or any region is disconnected

import { tilesOutlinePath } from '../board_geom.js';

const B62 = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Canonicalize region IDs to `0..R-1` in row-major first-appearance order (negative/void IDs stay -1). */
export function canonicalizeRegions(arr) {
  const N = arr.length;
  const out = new Array(N);
  const map = new Map();
  let nextId = 0;
  for (let i = 0; i < N; i++) {
    const v = arr[i];
    if (v === null || v === undefined || v < 0) {
      out[i] = -1;
      continue;
    }
    let id = map.get(v);
    if (id === undefined) {
      id = nextId++;
      map.set(v, id);
    }
    out[i] = id;
  }
  return out;
}

/** Encode canonical region ID array into compact base-62 string ('.' for void/-1). */
export function encodeRegions(regions) {
  const canon = canonicalizeRegions(regions);
  let s = '';
  for (let i = 0; i < canon.length; i++) {
    const id = canon[i];
    if (id < 0) s += '.';
    else if (id < B62.length) s += B62[id];
    else throw new Error(`region count ${id + 1} exceeds base-62 encoding limit (${B62.length})`);
  }
  return s;
}

/** Decode base-62 region string into canonical integer array. */
export function decodeRegions(str) {
  const out = new Array(str.length);
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '.') { out[i] = -1; continue; }
    const idx = B62.indexOf(ch);
    if (idx < 0) throw new Error(`bad region char "${ch}"`);
    out[i] = idx;
  }
  return canonicalizeRegions(out);
}

/** Attach compiled region tables to `compiled` (called from `compile()` in `js/logic.js`). */
export function compileRegions(compiled, raw) {
  const { rows, cols, N, numEdges, edgeA, edgeB, isVoid } = compiled;
  const keepVoid = compiled._regionKeepVoid || null;
  const rawReg = raw.regions;
  if (!rawReg || !rawReg.length) {
    compiled.hasRegions = false;
    compiled.regions = [];
    compiled.regionOf = null;
    compiled.numRegions = 0;
    compiled.regionList = [];
    compiled._erOff = null;
    compiled._erData = null;
    compiled.regionsInvalid = false;
    return;
  }

  if (rawReg.length !== N) {
    compiled.hasRegions = true;
    compiled.regions = [];
    compiled.regionOf = new Int16Array(N).fill(-1);
    compiled.numRegions = 0;
    compiled.regionList = [];
    compiled._erOff = null;
    compiled._erData = null;
    compiled.regionsInvalid = true;
    return;
  }

  const masked = new Array(N);
  for (let i = 0; i < N; i++) masked[i] = (isVoid[i] && !(keepVoid && keepVoid[i])) ? -1 : rawReg[i];
  const canon = canonicalizeRegions(masked);
  const regionOf = new Int16Array(N);
  let maxId = -1;
  for (let i = 0; i < N; i++) {
    regionOf[i] = canon[i];
    if (canon[i] > maxId) maxId = canon[i];
  }
  const numRegions = maxId + 1;

  const cellBuckets = Array.from({ length: numRegions }, () => []);
  const borderBuckets = Array.from({ length: numRegions }, () => []);
  const innerBuckets = Array.from({ length: numRegions }, () => []);

  for (let i = 0; i < N; i++) {
    const rid = regionOf[i];
    if (rid >= 0) cellBuckets[rid].push(i);
  }

  // Classify every active board edge as inner (same region) or border (different regions)
  const erCounts = new Uint8Array(numEdges);
  for (let x = 0; x < numEdges; x++) {
    const a = edgeA[x];
    if (a < 0) continue;
    const b = edgeB[x];
    const ra = regionOf[a], rb = regionOf[b];
    if (ra < 0 || rb < 0) continue;
    if (ra === rb) {
      innerBuckets[ra].push(x);
      erCounts[x] = 1;
    } else {
      borderBuckets[ra].push(x);
      borderBuckets[rb].push(x);
      erCounts[x] = 2;
    }
  }

  // Build CSR edge -> region IDs
  const erOff = new Int32Array(numEdges + 1);
  let totalER = 0;
  for (let x = 0; x < numEdges; x++) {
    erOff[x] = totalER;
    totalER += erCounts[x];
  }
  erOff[numEdges] = totalER;
  const erData = new Int16Array(totalER);
  for (let x = 0; x < numEdges; x++) {
    if (!erCounts[x]) continue;
    const a = edgeA[x], b = edgeB[x];
    const ra = regionOf[a], rb = regionOf[b];
    const p = erOff[x];
    erData[p] = ra;
    if (ra !== rb) erData[p + 1] = rb;
  }

  // Verify every region is orthogonally connected and build region descriptors
  let regionsInvalid = numRegions < 1;
  const vis = new Uint8Array(N);
  const q = new Int16Array(N);
  const regionList = new Array(numRegions);
  for (let rid = 0; rid < numRegions; rid++) {
    const cells = cellBuckets[rid];
    if (!cells.length) { regionsInvalid = true; continue; }
    // BFS connectivity check within region `rid`
    let qh = 0, qt = 0;
    vis[cells[0]] = 1;
    q[qt++] = cells[0];
    while (qh < qt) {
      const u = q[qh++];
      const ur = (u / cols) | 0;
      const uc = u - ur * cols;
      if (ur > 0) {
        const v = u - cols;
        if (!vis[v] && regionOf[v] === rid) { vis[v] = 1; q[qt++] = v; }
      }
      if (ur + 1 < rows) {
        const v = u + cols;
        if (!vis[v] && regionOf[v] === rid) { vis[v] = 1; q[qt++] = v; }
      }
      if (uc > 0) {
        const v = u - 1;
        if (!vis[v] && regionOf[v] === rid) { vis[v] = 1; q[qt++] = v; }
      }
      if (uc + 1 < cols) {
        const v = u + 1;
        if (!vis[v] && regionOf[v] === rid) { vis[v] = 1; q[qt++] = v; }
      }
    }
    if (qt !== cells.length) regionsInvalid = true;

    const topLeftCell = cells[0]; // cells are already in ascending row-major order!
    regionList[rid] = {
      id: rid,
      cells: Int16Array.from(cells),
      borderEdges: Int32Array.from(borderBuckets[rid]),
      innerEdges: Int32Array.from(innerBuckets[rid]),
      topLeftCell,
      topLeftR: (topLeftCell / cols) | 0,
      topLeftC: topLeftCell % cols,
    };
  }

  compiled.hasRegions = true;
  compiled.regions = canon;
  compiled.regionOf = regionOf;
  compiled.numRegions = numRegions;
  compiled.regionList = regionList;
  compiled._erOff = erOff;
  compiled._erData = erData;
  compiled.regionsInvalid = regionsInvalid;
}

/** Canonical symmetry serialization for `p.regions` under dihedral transform `(swap, flipR, flipC)`. */
export function symmetryRegions(p, swap, flipR, flipC) {
  const reg = p.regions;
  if (!reg || !reg.length) return '';
  const { rows, cols } = p;
  const R = swap ? cols : rows;
  const C = swap ? rows : cols;
  const xformed = new Array(R * C);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let nr = r, nc = c;
      if (swap) [nr, nc] = [nc, nr];
      if (flipR) nr = R - 1 - nr;
      if (flipC) nc = C - 1 - nc;
      xformed[nr * C + nc] = reg[r * cols + c];
    }
  }
  return '|RG:' + encodeRegions(xformed);
}

/** Rotate `P.regions` 90° clockwise: `(r, c) -> (c, rows - 1 - r)`, re-canonicalized in row-major order. */
export function rotateRegionsCW(P) {
  const reg = P.regions;
  if (!reg || !reg.length) return null;
  const R = P.rows, C = P.cols;
  const out = new Array(R * C);
  for (let r = 0; r < R; r++) {
    for (let c = 0; c < C; c++) {
      out[c * R + (R - 1 - r)] = reg[r * C + c];
    }
  }
  return canonicalizeRegions(out);
}

/** Check whether vertex permutation `cellMap` preserves the region partition (bijection on region IDs). */
export function preservesRegionSymmetry(P, cellMap) {
  if (!P.hasRegions) return true;
  const { N, numRegions, regionOf } = P;
  const fwd = new Int16Array(numRegions).fill(-1);
  const rev = new Int16Array(numRegions).fill(-1);
  for (let i = 0; i < N; i++) {
    const r1 = regionOf[i];
    const r2 = regionOf[cellMap[i]];
    if ((r1 < 0) !== (r2 < 0)) return false;
    if (r1 < 0) continue;
    if (fwd[r1] >= 0 && fwd[r1] !== r2) return false;
    if (rev[r2] >= 0 && rev[r2] !== r1) return false;
    fwd[r1] = r2;
    rev[r2] = r1;
  }
  return true;
}

/**
 * Build crisp SVG path for all region borders + outer perimeter of active region tiles.
 * Tile `(r, c)` occupies `[ox + c*cw, ox + (c+1)*cw] × [oy + r*ch, oy + (r+1)*ch]`.
 */
export function regionBordersPath(P, ox, oy, cw, ch) {
  if (!P.hasRegions) return '';
  const { rows, cols, regionOf } = P;
  const fmt = (n) => Math.round(n * 100) / 100;
  let d = '';
  // Horizontal wall segments between (r-1, c) and (r, c) for r = 0..rows
  for (let r = 0; r <= rows; r++) {
    const y = fmt(oy + r * ch);
    let runStart = -1;
    for (let c = 0; c <= cols; c++) {
      let wall = false;
      if (c < cols) {
        const up = r > 0 ? regionOf[(r - 1) * cols + c] : -1;
        const dn = r < rows ? regionOf[r * cols + c] : -1;
        wall = up !== dn && (up >= 0 || dn >= 0);
      }
      if (wall && runStart < 0) runStart = c;
      else if (!wall && runStart >= 0) {
        d += `M${fmt(ox + runStart * cw)} ${y}H${fmt(ox + c * cw)}`;
        runStart = -1;
      }
    }
  }
  // Vertical wall segments between (r, c-1) and (r, c) for c = 0..cols
  for (let c = 0; c <= cols; c++) {
    const x = fmt(ox + c * cw);
    let runStart = -1;
    for (let r = 0; r <= rows; r++) {
      let wall = false;
      if (r < rows) {
        const lt = c > 0 ? regionOf[r * cols + (c - 1)] : -1;
        const rt = c < cols ? regionOf[r * cols + c] : -1;
        wall = lt !== rt && (lt >= 0 || rt >= 0);
      }
      if (wall && runStart < 0) runStart = r;
      else if (!wall && runStart >= 0) {
        d += `M${x} ${fmt(oy + runStart * ch)}V${fmt(oy + r * ch)}`;
        runStart = -1;
      }
    }
  }
  return d;
}

/** Exact outline SVG path of a single region `regId` (for `.region-bad` error highlights or hint focus). */
export function regionOutlinePath(P, regId, ox, oy, cw, ch, radius = 0) {
  if (!P.hasRegions || regId < 0 || regId >= P.numRegions) return '';
  const { rows, cols, regionOf } = P;
  return tilesOutlinePath(rows, cols, (r, c) => regionOf[r * cols + c] === regId, ox, oy, cw, ch, radius);
}

/** True if edge `x` touches any region where `idxByReg[regId] >= 0` (shared frontier helper). */
export function isRegionClueEdge(P, x, idxByReg) {
  if (!idxByReg || !P._erOff) return false;
  const end = P._erOff[x + 1];
  for (let p = P._erOff[x]; p < end; p++) {
    if (idxByReg[P._erData[p]] >= 0) return true;
  }
  return false;
}

/**
 * Return true if the `rows x cols` tile/region grid (`regAt(r, c)` -> integer ID) contains a
 * visible 2×2-cell rotational swastika border motif (regular CW or mirrored CCW): all 4 spokes
 * meeting an interior vertex `(vr, vc)` are borders, all 4 CW (or CCW) outer hooks of the 2×2
 * square are borders, and all 4 opposite anti-hooks are open (merged).
 */
export function hasSwastika2x2Grid(rows, cols, regAt) {
  if (rows < 4 || cols < 4) return false;
  const bdr = (r1, c1, r2, c2) => {
    const a = (r1 >= 0 && r1 < rows && c1 >= 0 && c1 < cols) ? regAt(r1, c1) : -999;
    const b = (r2 >= 0 && r2 < rows && c2 >= 0 && c2 < cols) ? regAt(r2, c2) : -999;
    return a !== b;
  };
  for (let vr = 2; vr <= rows - 2; vr++) {
    for (let vc = 2; vc <= cols - 2; vc++) {
      if (!(bdr(vr - 1, vc - 1, vr - 1, vc)
        && bdr(vr - 1, vc, vr, vc)
        && bdr(vr, vc - 1, vr, vc)
        && bdr(vr - 1, vc - 1, vr, vc - 1))) continue;
      const cw0 = bdr(vr - 2, vc, vr - 1, vc);
      const cw1 = bdr(vr, vc, vr, vc + 1);
      const cw2 = bdr(vr, vc - 1, vr + 1, vc - 1);
      const cw3 = bdr(vr - 1, vc - 2, vr - 1, vc - 1);
      const ccw0 = bdr(vr - 2, vc - 1, vr - 1, vc - 1);
      const ccw1 = bdr(vr - 1, vc, vr - 1, vc + 1);
      const ccw2 = bdr(vr, vc, vr + 1, vc);
      const ccw3 = bdr(vr, vc - 2, vr, vc - 1);
      if (cw0 && cw1 && cw2 && cw3 && !ccw0 && !ccw1 && !ccw2 && !ccw3) return true;
      if (ccw0 && ccw1 && ccw2 && ccw3 && !cw0 && !cw1 && !cw2 && !cw3) return true;
    }
  }
  return false;
}

/**
 * Return true if compiled puzzle `P` (Block Slitherlink or any region-partitioned variant)
 * contains a visible 2×2-cell regular or mirrored swastika border motif.
 */
export function hasSwastika2x2Puzzle(P) {
  if (!P) return false;
  if (P.hasBlockSlither) {
    const fr = P.rows - 1, fc = P.cols - 1;
    const idAt = new Int16Array(fr * fc).fill(-1);
    let tid = 0;
    for (let i = 0; i < P.bsBlocks.length; i++) {
      const fs = P.bsBlocks[i].faces;
      for (let k = 0; k < fs.length; k++) idAt[fs[k]] = tid;
      tid++;
    }
    const blanks = P.bsBlanks || [];
    for (let i = 0; i < blanks.length; i++) {
      const fs = blanks[i].faces;
      for (let k = 0; k < fs.length; k++) idAt[fs[k]] = tid;
      tid++;
    }
    for (let f = 0; f < fr * fc; f++) if (idAt[f] < 0) idAt[f] = tid++;
    return hasSwastika2x2Grid(fr, fc, (r, c) => idAt[r * fc + c]);
  }
  if (P.hasRegions && P.regionOf) {
    return hasSwastika2x2Grid(P.rows, P.cols, (r, c) => P.regionOf[r * P.cols + c]);
  }
  return false;
}

/**
 * Canonical dihedral symmetry serialization for per-region clues `{ r, c, ... }`.
 * Maps each region to its minimum transformed cell index under `(swap, flipR, flipC)` so rotations/flips match.
 */
export function symmetryRegionClues(p, list, prefix, valFn, swap, flipR, flipC) {
  if (!list || !list.length || !p.regions || !p.regions.length) return '';
  const { rows, cols, regions } = p;
  const R = swap ? cols : rows;
  const C = swap ? rows : cols;
  const minCellByReg = new Map();
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const rid = regions[r * cols + c];
      if (rid < 0) continue;
      let nr = r, nc = c;
      if (swap) [nr, nc] = [nc, nr];
      if (flipR) nr = R - 1 - nr;
      if (flipC) nc = C - 1 - nc;
      const nidx = nr * C + nc;
      const prev = minCellByReg.get(rid);
      if (prev === undefined || nidx < prev) minCellByReg.set(rid, nidx);
    }
  }
  return prefix + list.map((item) => {
    const rid = regions[item.r * cols + item.c];
    const minIdx = minCellByReg.get(rid);
    const nr = (minIdx / C) | 0, nc = minIdx % C;
    return [minIdx, `${nr}:${nc}:${valFn(item)}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
}

/** Check whether vertex permutation `cellMap` preserves per-region clue values `valOf(regId)`. */
export function preservesRegionClueSymmetry(P, cellMap, valOf) {
  const { N, regionOf } = P;
  for (let i = 0; i < N; i++) {
    const r1 = regionOf[i], r2 = regionOf[cellMap[i]];
    if (r1 < 0 || r2 < 0) continue;
    if (valOf(r1) !== valOf(r2)) return false;
  }
  return true;
}
