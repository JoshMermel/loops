// Block Slitherlink (Poly-Slitherlink) constraint module (pure logic, no DOM).
//
// Rules:
//   - Draw one single closed non-intersecting loop along the grid lines.
//   - Merged polyomino blocks (`2x1`, `2x2`, `L`-triominoes, `1x3`, `T`/`L`-tetrominoes, etc.) have
//     their interior grid edges removed: the loop cannot cut through a block, only trace its outer
//     perimeter.
//   - Each numbered block (including optional `1x1` squares) carries a target count `n` giving the
//     exact number of unit border edges around that block that belong to the loop (`0 <= n < perim`;
//     generated merged blocks use `n >= 1`). Unnumbered `1x1` squares have no edge-count rule.
//
// CSV encoding: one token per block:
//   - `1x1` block at `(r, c)` with clue `n`: `r:c:BS<n>`
//   - Multi-square block with bounding-box top-left `(br, bc)`, size `h x w`, and row-major
//     occupancy bitmask `<hex>` (MSB = `(0,0)`): `br:bc:BS<n>_<h>x<w>_<hex>`

import {
  E_UNKNOWN, E_ON, E_OFF, FACE_IN, FACE_OUT, DR, DC,
} from '../constants.js';
import { getDualEdges } from '../dual.js';
import { formatChainEdgeSets } from './_segment_rays.js';

// ------------------------------------------------------------ Normalization & CSV codec

/** Compute bounding box `(br, bc, h, w)` and MSB-first hex bitmask for a non-empty face list on `fr x fc`. */
function blockBBox(faces, fc) {
  let minR = Infinity, maxR = -1, minC = Infinity, maxC = -1;
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    const r = (f / fc) | 0, c = f % fc;
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    if (c < minC) minC = c;
    if (c > maxC) maxC = c;
  }
  const h = maxR - minR + 1;
  const w = maxC - minC + 1;
  const totalBits = h * w;
  const hexLen = Math.ceil(totalBits / 4);
  const nibbles = new Uint8Array(hexLen);
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    const r = ((f / fc) | 0) - minR;
    const c = (f % fc) - minC;
    const bit = r * w + c;
    nibbles[bit >> 2] |= (1 << (3 - (bit & 3)));
  }
  let hex = '';
  for (let i = 0; i < hexLen; i++) hex += nibbles[i].toString(16);
  return { br: minR, bc: minC, h, w, hex };
}

/** Normalize raw block `{ cells: [[r, c], ...], n }` (or `{ faces, n }` or `{ r, c, n }`) into sorted face indices. */
function normalizeBlockFaces(b, fr, fc) {
  if (Array.isArray(b.cells) && b.cells.length) {
    const out = [];
    for (let i = 0; i < b.cells.length; i++) {
      const [r, c] = b.cells[i];
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= fr || c < 0 || c >= fc) return null;
      out.push(r * fc + c);
    }
    return Array.from(new Set(out)).sort((a, z) => a - z);
  }
  if (Array.isArray(b.faces) && b.faces.length) {
    const uniq = Array.from(new Set(b.faces)).sort((a, z) => a - z);
    for (let i = 0; i < uniq.length; i++) {
      if (!Number.isInteger(uniq[i]) || uniq[i] < 0 || uniq[i] >= fr * fc) return null;
    }
    return uniq;
  }
  if (Number.isInteger(b.r) && Number.isInteger(b.c)) {
    if (b.r < 0 || b.r >= fr || b.c < 0 || b.c >= fc) return null;
    return [b.r * fc + b.c];
  }
  return null;
}

// Cache face -> blockId lookup per immutable `raw.blocks` array so `compile()` checks internal edges in O(1).
const internalEdgeCache = new WeakMap();

/** True if edge `x` is an internal (non-playable) edge strictly inside a multi-square Block Slitherlink tile. */
export function isBlockSlitherInternalEdge(raw, rows, cols, x) {
  const blocks = raw.blocks;
  if (!blocks || !blocks.length) return false;
  const fr = rows - 1, fc = cols - 1;
  if (fr <= 0 || fc <= 0) return false;
  const cell = x >> 1;
  const r = (cell / cols) | 0, c = cell % cols;
  let fA = -1, fB = -1;
  if ((x & 1) === 0) {
    if (r <= 0 || r >= rows - 1 || c < 0 || c >= fc) return false;
    fA = (r - 1) * fc + c;
    fB = r * fc + c;
  } else {
    if (c <= 0 || c >= cols - 1 || r < 0 || r >= fr) return false;
    fA = r * fc + (c - 1);
    fB = r * fc + c;
  }
  let entry = internalEdgeCache.get(blocks);
  if (!entry || entry.rows !== rows || entry.cols !== cols || entry.len !== blocks.length) {
    const map = new Int16Array(fr * fc).fill(-1);
    for (let i = 0; i < blocks.length; i++) {
      const blk = blocks[i];
      if (blk.cells && blk.cells.length >= 2) {
        for (let k = 0; k < blk.cells.length; k++) {
          const br = blk.cells[k][0], bc = blk.cells[k][1];
          if (br >= 0 && br < fr && bc >= 0 && bc < fc) map[br * fc + bc] = i;
        }
      } else if (blk.faces && blk.faces.length >= 2) {
        for (let k = 0; k < blk.faces.length; k++) {
          const f = blk.faces[k];
          if (f >= 0 && f < fr * fc) map[f] = i;
        }
      }
    }
    entry = { rows, cols, len: blocks.length, map };
    internalEdgeCache.set(blocks, entry);
  }
  const bA = entry.map[fA];
  return bA >= 0 && bA === entry.map[fB];
}

// ------------------------------------------------------------ Compilation

/** True if edge `x` borders an active Block Slitherlink block. */
export function isBlockSlitherEdge(P, x) {
  return Boolean(P.hasBlockSlither && P._ebsOff && P._ebsOff[x] < P._ebsOff[x + 1]);
}

/** Compile Block Slitherlink blocks & atomic degree-2 chains onto `P` (called from `compile()` in `js/logic.js`). */
export function compileBlockSlither(P, raw) {
  const { rows, cols, N, numEdges, ed, edgeA, edgeB } = P;
  const fr = Math.max(0, rows - 1), fc = Math.max(0, cols - 1), F = fr * fc;
  const rawBlocks = raw.blocks;
  if (!rawBlocks || !rawBlocks.length || F === 0) {
    P.hasBlockSlither = false;
    P.bsBlocks = [];
    P.bsBlanks = [];
    P.bsAllTiles = [];
    P.bsBlockAt = null;
    P.bsTileAt = null;
    P.bsVertDeg = null;
    P.bsImpossible = false;
    P._ebsOff = null;
    P._ebsData = null;
    return;
  }

  const tileAt = new Int16Array(F).fill(-1);
  let impossible = false;
  const allNorm = [];

  for (let i = 0; i < rawBlocks.length; i++) {
    const rb = rawBlocks[i];
    const faces = normalizeBlockFaces(rb, fr, fc);
    const isBlank = rb.n === null || rb.n === undefined || rb.n === -1;
    if (!faces || (!isBlank && (!Number.isInteger(rb.n) || rb.n < 0))) {
      impossible = true;
      continue;
    }
    if (isBlank && faces.length < 2) continue; // unnumbered 1x1 square is a no-op
    // Check overlap & orthogonal connectivity across all numbered and blank tiles
    let overlap = false;
    for (let k = 0; k < faces.length; k++) {
      if (tileAt[faces[k]] >= 0) { overlap = true; break; }
    }
    if (overlap) { impossible = true; continue; }

    const tid = allNorm.length;
    for (let k = 0; k < faces.length; k++) tileAt[faces[k]] = tid;

    // BFS connectivity check
    if (faces.length > 1) {
      const seen = new Set([faces[0]]);
      const q = [faces[0]];
      for (let qi = 0; qi < q.length; qi++) {
        const f = q[qi], r = (f / fc) | 0, c = f % fc;
        for (let d = 0; d < 4; d++) {
          const nr = r + DR[d], nc = c + DC[d];
          if (nr < 0 || nc < 0 || nr >= fr || nc >= fc) continue;
          const g = nr * fc + nc;
          if (tileAt[g] === tid && !seen.has(g)) { seen.add(g); q.push(g); }
        }
      }
      if (seen.size !== faces.length) impossible = true;
    }

    const bb = blockBBox(faces, fc);
    allNorm.push({ faces, n: isBlank ? -1 : rb.n, br: bb.br, bc: bb.bc });
  }

  // Canonicalize tile order to match serializeBlockSlither so CSV round-trip never shifts rule tie-breaks
  allNorm.sort((a, b) => (a.br * fc + a.bc) - (b.br * fc + b.bc) || a.faces[0] - b.faces[0] || a.n - b.n);
  const normList = [];
  const blanks = [];
  const canonicalRaw = new Array(allNorm.length);
  const blockAt = new Int16Array(F).fill(-1);
  for (let i = 0; i < allNorm.length; i++) {
    const item = allNorm[i];
    canonicalRaw[i] = {
      cells: item.faces.map((f) => [(f / fc) | 0, f % fc]),
      n: item.n,
    };
    if (item.n >= 0) {
      const b = normList.length;
      normList.push(item);
      for (let k = 0; k < item.faces.length; k++) blockAt[item.faces[k]] = b;
    } else {
      blanks.push({
        faces: item.faces,
        faceSet: new Set(item.faces),
        repFace: item.faces[0],
        area: item.faces.length,
      });
    }
  }

  const numBlocks = normList.length;
  const blockEdgesList = Array.from({ length: numBlocks }, () => []);
  const edgeBlockA = new Int16Array(numEdges).fill(-1);
  const edgeBlockB = new Int16Array(numEdges).fill(-1);
  const ebsDeg = new Uint8Array(numEdges);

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
    const bA = fA >= 0 ? blockAt[fA] : -1;
    const bB = fB >= 0 ? blockAt[fB] : -1;
    if (bA >= 0 && bA === bB) continue; // internal removed edge
    edgeBlockA[x] = bA;
    edgeBlockB[x] = bB;
    if (bA >= 0) { blockEdgesList[bA].push(x); ebsDeg[x]++; }
    if (bB >= 0) { blockEdgesList[bB].push(x); ebsDeg[x]++; }
  }

  const ebsOff = new Int32Array(numEdges + 1);
  for (let x = 0; x < numEdges; x++) ebsOff[x + 1] = ebsOff[x] + ebsDeg[x];
  const ebsData = new Int16Array(ebsOff[numEdges]);
  for (let x = 0; x < numEdges; x++) {
    let p = ebsOff[x];
    if (edgeBlockA[x] >= 0) ebsData[p++] = edgeBlockA[x];
    if (edgeBlockB[x] >= 0) ebsData[p++] = edgeBlockB[x];
  }

  // Vertex degree in the playable graph (strictly-interior vertices of 2x2+ blocks have vDeg === 0)
  const vDeg = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    let deg = 0;
    const i4 = i * 4;
    for (let d = 0; d < 4; d++) if (ed[i4 + d] >= 0) deg++;
    vDeg[i] = deg;
  }

  // Decompose playable edges into maximal atomic degree-2 chains (must all be ON or all OFF together)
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
      chains.push({ id: cid, edges: Int32Array.from(eList), len: eList.length, a: u, b: curV, isCycle: false });
    }
  }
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
    chains.push({ id: cid, edges: Int32Array.from(eList), len: eList.length, a: startV, b: curV, isCycle: curV === startV });
  }

  // Build per-block descriptors + label position (center of bbox if inside block, else anchor square center)
  const blocks = new Array(numBlocks);
  for (let b = 0; b < numBlocks; b++) {
    const { faces, n } = normList[b];
    const edges = Int32Array.from(blockEdgesList[b]);
    const area = faces.length;
    const perim = edges.length;
    const needOn = n;
    const needOff = perim - n;
    if (needOn < 0 || needOn > perim) impossible = true;

    const seenCh = new Set();
    const blockChains = [];
    for (let i = 0; i < edges.length; i++) {
      const cid = chainOfEdge[edges[i]];
      if (cid >= 0 && !seenCh.has(cid)) {
        seenCh.add(cid);
        const ch = chains[cid];
        // Collect only the sub-edges of `ch` that actually lie on this block's perimeter
        // (normally all of them, except if a degree-2 chain bends off a corner onto blank cells)
        const onBlock = [];
        for (let j = 0; j < ch.edges.length; j++) {
          const y = ch.edges[j];
          if (edgeBlockA[y] === b || edgeBlockB[y] === b) onBlock.push(y);
        }
        if (onBlock.length) {
          // Track endpoints of the block-contiguous sub-piece(s)
          blockChains.push({
            cid,
            edges: Int32Array.from(onBlock),
            len: onBlock.length,
            a: ch.a,
            b: ch.b,
            fullChain: onBlock.length === ch.len,
            isCycle: ch.isCycle && onBlock.length === ch.len,
          });
        }
      }
    }

    // Label coordinates (in dual-square units where square (r,c) spans [c, c+1] x [r, r+1])
    let sumR = 0, sumC = 0;
    let minR = Infinity, maxR = -1, minC = Infinity, maxC = -1;
    const faceSet = new Set(faces);
    for (let i = 0; i < faces.length; i++) {
      const f = faces[i], r = (f / fc) | 0, c = f % fc;
      sumR += r + 0.5;
      sumC += c + 0.5;
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
      if (c < minC) minC = c;
      if (c > maxC) maxC = c;
    }
    const cx = sumC / area;
    const cy = sumR / area;
    let anchorFace = faces[0], bestDist = Infinity;
    for (let i = 0; i < faces.length; i++) {
      const f = faces[i], r = (f / fc) | 0, c = f % fc;
      const d = Math.hypot(r + 0.5 - cy, c + 0.5 - cx);
      if (d < bestDist) { bestDist = d; anchorFace = f; }
    }
    // For solid rectangles (e.g. 2x1, 1x2, 2x2, 1x3), place number at exact geometric center;
    // for concave polyominoes (L, T, S, U), place number at the anchor square center (guaranteed inside!)
    const isRect = (maxR - minR + 1) * (maxC - minC + 1) === area;
    const lx = isRect ? (minC + maxC + 1) / 2 : ((anchorFace % fc) + 0.5);
    const ly = isRect ? (minR + maxR + 1) / 2 : (((anchorFace / fc) | 0) + 0.5);

    // Check if the block has any neighbor face outside the block (for faceAnchor)
    blocks[b] = {
      id: b,
      faces,
      faceSet,
      repFace: faces[0],
      anchorFace,
      area,
      perim,
      n,
      needOn,
      needOff,
      edges,
      edgeSet: new Set(edges),
      chains: blockChains,
      isRect,
      lx,
      ly,
      br: minR,
      bc: minC,
    };
  }

  // Unify each multi-square tile (numbered OR unnumbered) into a single canonical dual face for dual.js / faceparity.js / Auto-Shade
  if (!P.faceRep) {
    let anyMulti = blanks.length > 0;
    for (let b = 0; b < numBlocks && !anyMulti; b++) if (blocks[b].area > 1) anyMulti = true;
    if (anyMulti) {
      const faceRep = new Int16Array(F);
      for (let f = 0; f < F; f++) faceRep[f] = f;
      for (let b = 0; b < numBlocks; b++) {
        if (blocks[b].area > 1) {
          const fs = blocks[b].faces, rep = blocks[b].repFace;
          for (let k = 0; k < fs.length; k++) faceRep[fs[k]] = rep;
        }
      }
      for (let i = 0; i < blanks.length; i++) {
        const fs = blanks[i].faces, rep = blanks[i].repFace;
        for (let k = 0; k < fs.length; k++) faceRep[fs[k]] = rep;
      }
      P.faceRep = faceRep;
    }
  }

  // Per-edge adjacent dual faces `(edgeFaceA[x], edgeFaceB[x])` (`-1` = exterior) for sound faceAnchor lookup
  const edgeFaceA = new Int16Array(numEdges).fill(-1);
  const edgeFaceB = new Int16Array(numEdges).fill(-1);
  for (let x = 0; x < numEdges; x++) {
    if (edgeA[x] < 0) continue;
    const cell = x >> 1;
    const r = (cell / cols) | 0, c = cell % cols;
    if ((x & 1) === 0) {
      if (r > 0 && c < fc) edgeFaceA[x] = (r - 1) * fc + c;
      if (r < fr && c < fc) edgeFaceB[x] = r * fc + c;
    } else {
      if (r < fr && c > 0) edgeFaceA[x] = r * fc + (c - 1);
      if (r < fr && c < fc) edgeFaceB[x] = r * fc + c;
    }
  }

  const bsAllTiles = [...blocks, ...blanks];
  const bsTileAt = new Int16Array(F).fill(-1);
  for (let i = 0; i < bsAllTiles.length; i++) {
    const fs = bsAllTiles[i].faces;
    for (let k = 0; k < fs.length; k++) bsTileAt[fs[k]] = i;
  }

  P.hasBlockSlither = true;
  P.blocks = canonicalRaw;
  P.bsBlocks = blocks;
  P.bsBlanks = blanks;
  P.bsAllTiles = bsAllTiles;
  P.bsChains = chains;
  P.bsChainOfEdge = chainOfEdge;
  P.bsBlockAt = blockAt;
  P.bsTileAt = bsTileAt;
  P.bsEdgeBlockA = edgeBlockA;
  P.bsEdgeBlockB = edgeBlockB;
  P.bsEdgeFaceA = edgeFaceA;
  P.bsEdgeFaceB = edgeFaceB;
  P.bsVertDeg = vDeg;
  P.bsImpossible = impossible;
  P._ebsOff = ebsOff;
  P._ebsData = ebsData;
}

// ------------------------------------------------------------ Serialization, symmetry, rotation

function serializeBlockSlither(p, parts) {
  const list = p.blocks;
  if (!list || !list.length) return;
  const fr = p.rows - 1, fc = p.cols - 1;
  const items = [];
  for (let i = 0; i < list.length; i++) {
    const faces = normalizeBlockFaces(list[i], fr, fc);
    if (!faces) continue;
    const isBlank = list[i].n === null || list[i].n === undefined || list[i].n < 0;
    if (isBlank && faces.length < 2) continue;
    const { br, bc, h, w, hex } = blockBBox(faces, fc);
    const n = isBlank ? -1 : list[i].n;
    const nTag = isBlank ? 'x' : String(n);
    const tok = (h === 1 && w === 1) ? `${br}:${bc}:BS${nTag}` : `${br}:${bc}:BS${nTag}_${h}x${w}_${hex}`;
    items.push({ key: br * fc + bc, f0: faces[0], n, tok });
  }
  items.sort((a, b) => a.key - b.key || a.f0 - b.f0 || a.n - b.n);
  for (let i = 0; i < items.length; i++) parts.push(items[i].tok);
}

function parseBlockSlitherToken(r, c, tag, acc) {
  if (!tag.startsWith('BS')) return false;
  const body = tag.slice(2);
  const uIdx = body.indexOf('_');
  if (uIdx < 0) {
    if (!/^\d+$/.test(body)) return false;
    const n = +body;
    if (r < 0 || c < 0) return false;
    if (!acc.blocks) acc.blocks = [];
    acc.blocks.push({ cells: [[r, c]], n });
    return true;
  }
  const m = /^(x|\d+)_(\d+)x(\d+)_([0-9a-f]+)$/i.exec(body);
  if (!m) return false;
  const isBlank = m[1] === 'x' || m[1] === 'X';
  const n = isBlank ? -1 : +m[1], h = +m[2], w = +m[3], hex = m[4];
  if (h < 1 || w < 1 || r < 0 || c < 0) return false;
  const expectedLen = Math.ceil((h * w) / 4);
  if (hex.length !== expectedLen) return false;
  const nibbles = new Uint8Array(expectedLen);
  for (let i = 0; i < expectedLen; i++) nibbles[i] = parseInt(hex[i], 16);
  const cells = [];
  for (let dr = 0; dr < h; dr++) {
    for (let dc = 0; dc < w; dc++) {
      const bit = dr * w + dc;
      if ((nibbles[bit >> 2] >> (3 - (bit & 3))) & 1) {
        cells.push([r + dr, c + dc]);
      }
    }
  }
  if (!cells.length || (isBlank && cells.length < 2)) return false;
  if (!acc.blocks) acc.blocks = [];
  acc.blocks.push({ cells, n });
  return true;
}

function symmetryBlockSlither(p, swap, flipR, flipC) {
  const list = p.blocks;
  if (!list || !list.length) return '';
  const fr0 = p.rows - 1, fc0 = p.cols - 1;
  const fr = swap ? fc0 : fr0;
  const fc = swap ? fr0 : fc0;
  const toks = [];
  for (let i = 0; i < list.length; i++) {
    const faces0 = normalizeBlockFaces(list[i], fr0, fc0);
    if (!faces0) continue;
    const isBlank = list[i].n === null || list[i].n === undefined || list[i].n < 0;
    if (isBlank && faces0.length < 2) continue;
    const tf = new Array(faces0.length);
    for (let k = 0; k < faces0.length; k++) {
      const r0 = (faces0[k] / fc0) | 0, c0 = faces0[k] % fc0;
      let r = swap ? c0 : r0;
      let c = swap ? r0 : c0;
      if (flipR) r = fr - 1 - r;
      if (flipC) c = fc - 1 - c;
      tf[k] = r * fc + c;
    }
    tf.sort((a, b) => a - b);
    const { br, bc, h, w, hex } = blockBBox(tf, fc);
    const nTag = isBlank ? 'x' : String(list[i].n);
    toks.push((h === 1 && w === 1) ? `${br}:${bc}:${nTag}` : `${br}:${bc}:${nTag}_${h}x${w}_${hex}`);
  }
  toks.sort();
  return toks.join(';');
}

function rotateBlockSlitherCW(p) {
  const list = p.blocks;
  if (!list || !list.length) return [];
  const fr0 = p.rows - 1, fc0 = p.cols - 1;
  const fc1 = fr0;
  return list.map((b) => {
    const faces0 = normalizeBlockFaces(b, fr0, fc0) || [];
    const tf = faces0.map((f) => {
      const r0 = (f / fc0) | 0, c0 = f % fc0;
      return c0 * fc1 + (fr0 - 1 - r0);
    }).sort((a, z) => a - z);
    return { cells: tf.map((f) => [(f / fc1) | 0, f % fc1]), n: b.n };
  });
}

// ------------------------------------------------------------ Exact solver & chain grouping

// Reusable module-level scratch buffers for hot-loop block simulation (avoids per-call allocations).
let bsSimE = new Int8Array(0);
let bsFaceSimE = new Int8Array(0);
let bsVertMark = new Int32Array(0);
let bsVertStamp = 0;
let bsPar = new Int32Array(0);
let bsDif = new Uint8Array(0);

/**
 * Group undecided edges of a block into effective atomic groups (all-ON or all-OFF together).
 * Static degree-2 chains that lie wholly on the block's perimeter are grouped first; when
 * `mergeOpenCorners` is true, two groups meeting at a vertex whose ONLY undecided edges are
 * those two (all external incident edges E_OFF, zero E_ON) merge into one combined group.
 */
function analyzeBlock(P, e, block, { mergeOpenCorners = false } = {}) {
  let on = 0, off = 0, unk = 0;
  const bEdges = block.edges;
  for (let i = 0; i < bEdges.length; i++) {
    const ev = e[bEdges[i]];
    if (ev === E_ON) on++;
    else if (ev === E_OFF) off++;
    else unk++;
  }
  const remOn = block.needOn - on;
  const remOff = block.needOff - off;
  if (unk === 0 || remOn < 0 || remOff < 0) {
    return { on, off, unk, remOn, remOff, groups: [], hasPartial: false };
  }

  const items = [];
  let hasPartial = false;
  const chains = block.chains;
  for (let ci = 0; ci < chains.length; ci++) {
    const ch = chains[ci];
    const chE = ch.edges;
    let cUnk = 0;
    for (let j = 0; j < chE.length; j++) if (e[chE[j]] === E_UNKNOWN) cUnk++;
    if (cUnk === 0) continue;
    if (cUnk === ch.len && ch.fullChain) {
      items.push({ edges: chE, len: ch.len, a: ch.a, b: ch.b, isCycle: ch.isCycle, mergedVerts: null });
    } else if (cUnk === ch.len && !ch.fullChain) {
      // Static degree-2 chain bends off this block onto blank squares: all edges in `chE` STILL
      // share the same state in any valid loop. Keep `a = b = -1` so it won't falsely merge.
      items.push({ edges: chE, len: ch.len, a: -1, b: -1, isCycle: false, mergedVerts: null });
    } else {
      hasPartial = true;
      for (let j = 0; j < chE.length; j++) {
        const x = chE[j];
        if (e[x] === E_UNKNOWN) {
          items.push({ edges: [x], len: 1, a: P.edgeA[x], b: P.edgeB[x], isCycle: false, mergedVerts: null });
        }
      }
    }
  }

  if (!mergeOpenCorners || hasPartial || items.length < 2) {
    return { on, off, unk, remOn, remOff, groups: items, hasPartial };
  }

  const ed = P.ed;
  const isPureDeg2Now = (v) => {
    if (v < 0) return false;
    const v4 = v * 4;
    let uCnt = 0;
    for (let d = 0; d < 4; d++) {
      const y = ed[v4 + d];
      if (y < 0) continue;
      const ev = e[y];
      if (ev === E_ON) return false;
      if (ev === E_UNKNOWN) uCnt++;
    }
    return uCnt === 2;
  };

  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < items.length && !merged; i++) {
      const A = items[i];
      if (A.isCycle || A.a < 0) continue;
      for (let j = i + 1; j < items.length; j++) {
        const B = items[j];
        if (B.isCycle || B.a < 0) continue;
        let shared = -1, nextA = -1, nextB = -1;
        if (A.a === B.a && isPureDeg2Now(A.a)) { shared = A.a; nextA = A.b; nextB = B.b; }
        else if (A.a === B.b && isPureDeg2Now(A.a)) { shared = A.a; nextA = A.b; nextB = B.a; }
        else if (A.b === B.a && isPureDeg2Now(A.b)) { shared = A.b; nextA = A.a; nextB = B.b; }
        else if (A.b === B.b && isPureDeg2Now(A.b)) { shared = A.b; nextA = A.a; nextB = B.a; }
        if (shared >= 0) {
          const comb = new Array(A.edges.length + B.edges.length);
          for (let k = 0; k < A.edges.length; k++) comb[k] = A.edges[k];
          for (let k = 0; k < B.edges.length; k++) comb[A.edges.length + k] = B.edges[k];
          A.edges = comb;
          A.len += B.len;
          A.a = nextA;
          A.b = nextB;
          A.isCycle = (nextA === nextB);
          if (!A.mergedVerts) A.mergedVerts = [shared];
          else A.mergedVerts.push(shared);
          if (B.mergedVerts) {
            for (let k = 0; k < B.mergedVerts.length; k++) A.mergedVerts.push(B.mergedVerts[k]);
          }
          items.splice(j, 1);
          merged = true;
          break;
        }
      }
    }
  }

  return { on, off, unk, remOn, remOff, groups: items, hasPartial };
}

/** Fast 32-bit subset-sum bitmask for `rem <= 30`, with BigInt fallback for giant blocks. */
function subsetSumHas(lens, target, skipIdx = -1) {
  if (target < 0) return false;
  if (target === 0) return true;
  if (target <= 30) {
    let mask = 1;
    for (let i = 0; i < lens.length; i++) {
      if (i === skipIdx) continue;
      const w = lens[i];
      if (w <= target) mask |= (mask << w);
    }
    return ((mask >>> target) & 1) !== 0;
  }
  let mask = 1n;
  for (let i = 0; i < lens.length; i++) {
    if (i === skipIdx) continue;
    mask |= (mask << BigInt(lens[i]));
  }
  return (mask & (1n << BigInt(target))) !== 0n;
}

/** Build subset-sum bitmask excluding up to 3 indices (fast 32-bit int when `maxTarget <= 30`). */
function buildOtherMask(groups, maxTarget, skip1 = -1, skip2 = -1, skip3 = -1) {
  if (maxTarget <= 30) {
    let mask = 1;
    for (let i = 0; i < groups.length; i++) {
      if (i === skip1 || i === skip2 || i === skip3) continue;
      const w = groups[i].len;
      if (w <= maxTarget) mask |= (mask << w);
    }
    return mask;
  }
  let mask = 1n;
  for (let i = 0; i < groups.length; i++) {
    if (i === skip1 || i === skip2 || i === skip3) continue;
    mask |= (mask << BigInt(groups[i].len));
  }
  return mask;
}

function maskHas(mask, bit) {
  if (bit < 0) return false;
  if (typeof mask === 'number') return bit <= 30 && (((mask >>> bit) & 1) !== 0);
  return (mask & (1n << BigInt(bit))) !== 0n;
}

/** Exact solver propagator for Block Slitherlink block `bIdx` (called from `js/logic.js` `propagate()`). */
export function propagateBlockSlither(P, st, bIdx, setEdge) {
  const block = P.bsBlocks[bIdx];
  const e = st.e;
  let on = 0, off = 0, unk = 0;
  const bEdges = block.edges;
  for (let i = 0; i < bEdges.length; i++) {
    const ev = e[bEdges[i]];
    if (ev === E_ON) on++;
    else if (ev === E_OFF) off++;
    else unk++;
  }
  const needOn = block.needOn, needOff = block.needOff;
  if (on > needOn || off > needOff) return false;
  if (unk === 0) return true;
  const remOn = needOn - on;
  const remOff = needOff - off;

  if (remOn === 0) {
    for (let i = 0; i < bEdges.length; i++) {
      if (e[bEdges[i]] === E_UNKNOWN && !setEdge(bEdges[i], E_OFF)) return false;
    }
    return true;
  }
  if (remOff === 0) {
    for (let i = 0; i < bEdges.length; i++) {
      if (e[bEdges[i]] === E_UNKNOWN && !setEdge(bEdges[i], E_ON)) return false;
    }
    return true;
  }

  const chains = block.chains;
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
        return true;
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
    if (!subsetSumHas(openLens, remOn)) return false;
    for (let i = 0; i < openChains.length; i++) {
      const canSkip = subsetSumHas(openLens, remOn, i);
      const w = openLens[i];
      const canTake = remOn >= w && subsetSumHas(openLens, remOn - w, i);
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

function isBlockSlitherSatisfied(P, edges) {
  if (!P.hasBlockSlither) return true;
  if (P.bsImpossible) return false;
  for (let b = 0; b < P.bsBlocks.length; b++) {
    const block = P.bsBlocks[b];
    let on = 0;
    const bEdges = block.edges;
    for (let i = 0; i < bEdges.length; i++) if (edges[bEdges[i]] === E_ON) on++;
    if (on !== block.needOn) return false;
  }
  return true;
}

export function firstUnsatisfiedBlockSlither(P, st) {
  if (!P.hasBlockSlither) return -1;
  const e = st.e;
  for (let b = 0; b < P.bsBlocks.length; b++) {
    const block = P.bsBlocks[b];
    let on = 0;
    const bEdges = block.edges;
    for (let i = 0; i < bEdges.length; i++) if (e[bEdges[i]] === E_ON) on++;
    if (on !== block.needOn) return b;
  }
  return -1;
}

export function firstUnsatisfiedBlockSlitherOnClose(P, st, extraEdge = -1) {
  if (!P.hasBlockSlither) return -1;
  const e = st.e;
  for (let b = 0; b < P.bsBlocks.length; b++) {
    const block = P.bsBlocks[b];
    let on = 0;
    const bEdges = block.edges;
    for (let i = 0; i < bEdges.length; i++) {
      const x = bEdges[i];
      if (e[x] === E_ON || x === extraEdge) on++;
    }
    if (on !== block.needOn) return b;
  }
  return -1;
}

export function blockSlitherContradiction(P, st) {
  if (!P.hasBlockSlither) return null;
  if (P.bsImpossible) return { kind: 'blockslither', blockIdx: 0, face: 0, why: 'impossible' };
  const e = st.e;
  for (let b = 0; b < P.bsBlocks.length; b++) {
    const block = P.bsBlocks[b];
    const info = analyzeBlock(P, e, block, { mergeOpenCorners: true });
    if (info.remOn < 0) return { kind: 'blockslither', blockIdx: b, face: block.anchorFace, n: block.n, perim: block.perim, area: block.area, why: 'tooManyOn' };
    if (info.remOff < 0) return { kind: 'blockslither', blockIdx: b, face: block.anchorFace, n: block.n, perim: block.perim, area: block.area, why: 'tooManyOff' };
    if (info.unk > 0 && !info.hasPartial && info.groups.length > 0 && info.groups.length <= 16) {
      const lens = info.groups.map((g) => g.len);
      if (!subsetSumHas(lens, info.remOn)) {
        return { kind: 'blockslither', blockIdx: b, face: block.anchorFace, n: block.n, perim: block.perim, area: block.area, why: 'noSubsetSum' };
      }
    }
  }
  return null;
}

// ------------------------------------------------------------ Live UI state & Auto-X

/** Per-block live UI state (`'bad' | 'done' | 'ok'`), strictly zero false positives. */
export function blockSlitherStates(P, marks) {
  if (!P.hasBlockSlither) return [];
  const em = marks.edges;
  const out = new Array(P.bsBlocks.length);
  for (let b = 0; b < P.bsBlocks.length; b++) {
    const block = P.bsBlocks[b];
    let on = 0, off = 0, unk = 0;
    const bEdges = block.edges;
    for (let i = 0; i < bEdges.length; i++) {
      const v = em[bEdges[i]];
      if (v === 1) on++;
      else if (v === 2) off++;
      else unk++;
    }
    if (on > block.needOn || off > block.needOff) { out[b] = 'bad'; continue; }
    if (unk === 0) { out[b] = on === block.needOn ? 'done' : 'bad'; continue; }

    let chainConflict = false;
    let forcedOn = 0, forcedOff = 0;
    const openLens = [];
    for (let ci = 0; ci < block.chains.length; ci++) {
      const ch = block.chains[ci];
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
    if (chainConflict || forcedOn > block.needOn || forcedOff > block.needOff) {
      out[b] = 'bad';
      continue;
    }
    const remOn = block.needOn - forcedOn;
    if (openLens.length <= 16 && !subsetSumHas(openLens, remOn)) {
      out[b] = 'bad';
      continue;
    }
    out[b] = 'ok';
  }
  return out;
}

function autoXBlockSlither(P, w, add) {
  if (!P.hasBlockSlither) return false;
  const { rows, cols, faceEdges: fe, bsBlocks, bsBlockAt, ed } = P;
  const fr = rows - 1, fc = cols - 1;
  let changed = false;
  for (let b = 0; b < bsBlocks.length; b++) {
    const block = bsBlocks[b];
    let on = 0;
    const bEdges = block.edges;
    for (let i = 0; i < bEdges.length; i++) if (w[bEdges[i]] === 1) on++;
    if (on === block.needOn) {
      for (let i = 0; i < bEdges.length; i++) {
        const x = bEdges[i];
        if (w[x] !== 1 && add(x)) changed = true;
      }
    }
    if (block.area !== 1 || block.n !== 3 || !fe) continue;
    const f = block.anchorFace;
    const r = (f / fc) | 0, c = f % fc;
    const f4 = f * 4;
    // Horizontal 1x1 3-3 pair: once all 3 parallel vertical edges are drawn, X out the 2 shared-vertex extensions
    if (c + 1 < fc) {
      const bR = bsBlockAt[f + 1];
      if (bR >= 0 && bsBlocks[bR].area === 1 && bsBlocks[bR].n === 3) {
        const eMid = fe[f4 + 1], eLeft = fe[f4 + 3], eRight = fe[(f + 1) * 4 + 1];
        if (eMid >= 0 && eLeft >= 0 && eRight >= 0 && w[eMid] === 1 && w[eLeft] === 1 && w[eRight] === 1) {
          const extUp = ed[(r * cols + (c + 1)) * 4 + 0];
          const extDn = ed[((r + 1) * cols + (c + 1)) * 4 + 2];
          if (extUp >= 0 && w[extUp] !== 1 && add(extUp)) changed = true;
          if (extDn >= 0 && w[extDn] !== 1 && add(extDn)) changed = true;
        }
      }
    }
    // Vertical 1x1 3-3 pair: once all 3 parallel horizontal edges are drawn, X out the 2 shared-vertex extensions
    if (r + 1 < fr) {
      const bD = bsBlockAt[f + fc];
      if (bD >= 0 && bsBlocks[bD].area === 1 && bsBlocks[bD].n === 3) {
        const eMid = fe[f4 + 2], eTop = fe[f4 + 0], eBot = fe[(f + fc) * 4 + 2];
        if (eMid >= 0 && eTop >= 0 && eBot >= 0 && w[eMid] === 1 && w[eTop] === 1 && w[eBot] === 1) {
          const extL = ed[((r + 1) * cols + c) * 4 + 3];
          const extR = ed[((r + 1) * cols + (c + 1)) * 4 + 1];
          if (extL >= 0 && w[extL] !== 1 && add(extL)) changed = true;
          if (extR >= 0 && w[extR] !== 1 && add(extR)) changed = true;
        }
      }
    }
  }
  return changed;
}

// ------------------------------------------------------------ Named human rules

/** Rule 1 (Beginner, w=4): block's loop-edge budget or blank-edge budget is completely full. */
function findBlockCount(P, st, { fast } = {}) {
  if (!P.hasBlockSlither) return [];
  const e = st.e;
  const out = [];
  for (let b = 0; b < P.bsBlocks.length; b++) {
    const block = P.bsBlocks[b];
    let on = 0, off = 0;
    const open = [];
    const bEdges = block.edges;
    for (let i = 0; i < bEdges.length; i++) {
      const x = bEdges[i];
      if (e[x] === E_ON) on++;
      else if (e[x] === E_OFF) off++;
      else open.push(x);
    }
    if (!open.length) continue;
    if (on === block.needOn) {
      out.push({
        sets: open.map((x) => ['e', x, E_OFF]),
        info: { blockIdx: b, face: block.anchorFace, mode: 'close', n: block.n, perim: block.perim, area: block.area },
      });
      if (fast) return out;
    } else if (off === block.needOff) {
      out.push({
        sets: open.map((x) => ['e', x, E_ON]),
        info: { blockIdx: b, face: block.anchorFace, mode: 'fill', n: block.n, perim: block.perim, area: block.area },
      });
      if (fast) return out;
    }
  }
  return out;
}

/** Rule 2 (Beginner, w=6): static degree-2 border chain exceeds remaining drawn or blank budget. */
function findBlockChainBound(P, st, { fast } = {}) {
  if (!P.hasBlockSlither) return [];
  const e = st.e;
  const out = [];
  for (let b = 0; b < P.bsBlocks.length; b++) {
    const block = P.bsBlocks[b];
    const info = analyzeBlock(P, e, block, { mergeOpenCorners: false });
    if (info.unk === 0 || info.remOn <= 0 || info.remOff <= 0 || info.hasPartial) continue;
    for (let i = 0; i < info.groups.length; i++) {
      const g = info.groups[i];
      if (g.len > info.remOn) {
        out.push({
          sets: Array.from(g.edges, (x) => ['e', x, E_OFF]),
          info: { blockIdx: b, face: block.anchorFace, mode: 'tooLongToDraw', chainLen: g.len, remOn: info.remOn, remOff: info.remOff, n: block.n, perim: block.perim, area: block.area },
        });
        if (fast) return out;
      } else if (g.len > info.remOff) {
        out.push({
          sets: Array.from(g.edges, (x) => ['e', x, E_ON]),
          info: { blockIdx: b, face: block.anchorFace, mode: 'tooLongToSkip', chainLen: g.len, remOn: info.remOn, remOff: info.remOff, n: block.n, perim: block.perim, area: block.area },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/** Rule 3 (Medium, w=10): blocked external branch merges two block borders into a corridor exceeding remOn/remOff. */
function findBlockMergedChain(P, st, { fast } = {}) {
  if (!P.hasBlockSlither) return [];
  const e = st.e;
  const out = [];
  for (let b = 0; b < P.bsBlocks.length; b++) {
    const block = P.bsBlocks[b];
    const info = analyzeBlock(P, e, block, { mergeOpenCorners: true });
    if (info.unk === 0 || info.remOn <= 0 || info.remOff <= 0 || info.hasPartial) continue;
    for (let i = 0; i < info.groups.length; i++) {
      const g = info.groups[i];
      if (!g.mergedVerts) continue;
      if (g.len > info.remOn) {
        out.push({
          sets: Array.from(g.edges, (x) => ['e', x, E_OFF]),
          info: { blockIdx: b, face: block.anchorFace, mode: 'tooLongToDraw', chainLen: g.len, remOn: info.remOn, remOff: info.remOff, pivots: g.mergedVerts.slice(), n: block.n, perim: block.perim, area: block.area },
        });
        if (fast) return out;
      } else if (g.len > info.remOff) {
        out.push({
          sets: Array.from(g.edges, (x) => ['e', x, E_ON]),
          info: { blockIdx: b, face: block.anchorFace, mode: 'tooLongToSkip', chainLen: g.len, remOn: info.remOn, remOff: info.remOff, pivots: g.mergedVerts.slice(), n: block.n, perim: block.perim, area: block.area },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/** Rule 4 (Medium, w=12): line enters a block corner, forcing exactly one of its two meeting borders. */
/** True when a block's undecided borders form a genuine multi-chain combinatorial knapsack (Hard). */
const isDeepKnapsack = (info) => (
  info.groups.length >= 4 && info.remOn >= 2 && info.remOff >= 2
  && info.groups.some((g) => g.len >= 2)
);

function findBlockLineIn(P, st, { fast, deep = false } = {}) {
  if (!P.hasBlockSlither) return [];
  const e = st.e, ed = P.ed;
  const out = [];
  for (let b = 0; b < P.bsBlocks.length; b++) {
    const block = P.bsBlocks[b];
    const info = analyzeBlock(P, e, block, { mergeOpenCorners: true });
    if (info.unk === 0 || info.remOn <= 0 || info.remOff <= 0 || info.hasPartial) continue;
    const groups = info.groups;
    if (groups.length < 2 || groups.length > 16) continue;
    if (isDeepKnapsack(info) !== deep) continue;

    const atV = new Map();
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (g.isCycle || g.a < 0) continue;
      if (!atV.has(g.a)) atV.set(g.a, []);
      atV.get(g.a).push(i);
      if (g.b !== g.a) {
        if (!atV.has(g.b)) atV.set(g.b, []);
        atV.get(g.b).push(i);
      }
    }

    const bEdgeSet = block.edgeSet;
    for (const [v, idxs] of atV.entries()) {
      if (idxs.length !== 2) continue;
      const v4 = v * 4;
      let extOn = 0, extUnk = 0, extEdge = -1;
      for (let d = 0; d < 4; d++) {
        const y = ed[v4 + d];
        if (y < 0 || bEdgeSet.has(y)) continue;
        if (e[y] === E_ON) extOn++;
        else if (e[y] === E_UNKNOWN) { extUnk++; extEdge = y; }
      }
      if (extOn !== 1) continue;

      const i1 = idxs[0], i2 = idxs[1];
      const g1 = groups[i1], g2 = groups[i2];
      const otherMask = buildOtherMask(groups, info.remOn, i1, i2);
      const ok1 = maskHas(otherMask, info.remOn - g1.len);
      const ok2 = maskHas(otherMask, info.remOn - g2.len);

      if (extUnk === 1 && extEdge >= 0) {
        // 3 mutually exclusive exits for the entering line at `v`: `g1`, `g2`, or bypass via `extEdge`.
        const canBypass = maskHas(otherMask, info.remOn);
        if (!canBypass && !ok1 && !ok2) continue;
        const sets = [];
        let mode = null;
        let forbidLen = 0;
        if (!canBypass) {
          sets.push(['e', extEdge, E_OFF]);
          if (ok1 && !ok2) {
            mode = 'pickOne';
            for (const x of g1.edges) sets.push(['e', x, E_ON]);
            for (const x of g2.edges) sets.push(['e', x, E_OFF]);
          } else if (ok2 && !ok1) {
            mode = 'pickOne';
            for (const x of g2.edges) sets.push(['e', x, E_ON]);
            for (const x of g1.edges) sets.push(['e', x, E_OFF]);
          } else {
            mode = 'mustTurnIn';
          }
        } else if (!ok1 && !ok2) {
          mode = 'mustBypass';
          sets.push(['e', extEdge, E_ON]);
          for (const x of g1.edges) sets.push(['e', x, E_OFF]);
          for (const x of g2.edges) sets.push(['e', x, E_OFF]);
        } else if (!ok1 || !ok2) {
          mode = 'forbidTurn';
          const badG = !ok1 ? g1 : g2;
          forbidLen = badG.len;
          for (const x of badG.edges) sets.push(['e', x, E_OFF]);
        }
        if (sets.length) {
          out.push({
            sets,
            info: { blockIdx: b, face: block.anchorFace, pivot: v, mode, len1: g1.len, len2: g2.len, forbidLen, remOn: info.remOn, n: block.n, perim: block.perim, area: block.area },
          });
          if (fast) return out;
        }
        continue;
      }
      if (extUnk !== 0) continue;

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
        const need1 = info.remOn - g1.len;
        const need2 = info.remOn - g2.len;
        const maxNeed = Math.max(need1, need2);
        for (let j = 0; j < groups.length; j++) {
          if (j === i1 || j === i2) continue;
          const gj = groups[j];
          const m = buildOtherMask(groups, maxNeed, i1, i2, j);
          const canSkip1 = maskHas(m, need1);
          const canSkip2 = maskHas(m, need2);
          const canTake1 = maskHas(m, need1 - gj.len);
          const canTake2 = maskHas(m, need2 - gj.len);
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
          info: { blockIdx: b, face: block.anchorFace, pivot: v, mode, len1: g1.len, len2: g2.len, remOn: info.remOn, n: block.n, perim: block.perim, area: block.area },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/** Rule 5 (Medium, w=14 / Hard, w=34): subset-sum over a block's undecided border lengths forces one or more chains. */
function findBlockSubsetSum(P, st, { fast, deep = false } = {}) {
  if (!P.hasBlockSlither) return [];
  const e = st.e;
  const out = [];
  for (let b = 0; b < P.bsBlocks.length; b++) {
    const block = P.bsBlocks[b];
    const info = analyzeBlock(P, e, block, { mergeOpenCorners: true });
    if (info.unk === 0 || info.remOn <= 0 || info.remOff <= 0 || info.hasPartial) continue;
    const groups = info.groups;
    if (groups.length < 2 || groups.length > 16) continue;
    if (isDeepKnapsack(info) !== deep) continue;
    const lens = groups.map((g) => g.len);
    const sets = [];
    const forcedOnLens = [];
    const forcedOffLens = [];
    for (let i = 0; i < groups.length; i++) {
      const canSkip = subsetSumHas(lens, info.remOn, i);
      const w = lens[i];
      const canTake = info.remOn >= w && subsetSumHas(lens, info.remOn - w, i);
      if (!canSkip && canTake) {
        for (const x of groups[i].edges) sets.push(['e', x, E_ON]);
        forcedOnLens.push(w);
      } else if (!canTake && canSkip) {
        for (const x of groups[i].edges) sets.push(['e', x, E_OFF]);
        forcedOffLens.push(w);
      }
    }
    if (sets.length) {
      out.push({
        sets,
        info: {
          blockIdx: b, face: block.anchorFace,
          lens: lens.slice().sort((a, z) => z - a),
          remOn: info.remOn, forcedOnLens, forcedOffLens,
          n: block.n, perim: block.perim, area: block.area,
        },
      });
      if (fast) return out;
    }
  }
  return out;
}

/** Rule 6 (Medium, w=15 / Hard, w=34): at a corner where 1 external branch meets 2 block borders, force the branch ON or OFF. */
function findBlockCornerBranch(P, st, { fast, deep = false } = {}) {
  if (!P.hasBlockSlither) return [];
  const e = st.e, ed = P.ed;
  const out = [];
  for (let b = 0; b < P.bsBlocks.length; b++) {
    const block = P.bsBlocks[b];
    const info = analyzeBlock(P, e, block, { mergeOpenCorners: true });
    if (info.unk === 0 || info.remOn <= 0 || info.remOff <= 0 || info.hasPartial) continue;
    const groups = info.groups;
    if (groups.length < 2 || groups.length > 16) continue;
    if (isDeepKnapsack(info) !== deep) continue;

    const atV = new Map();
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (g.isCycle || g.a < 0) continue;
      if (!atV.has(g.a)) atV.set(g.a, []);
      atV.get(g.a).push(i);
      if (g.b !== g.a) {
        if (!atV.has(g.b)) atV.set(g.b, []);
        atV.get(g.b).push(i);
      }
    }

    const bEdgeSet = block.edgeSet;
    for (const [v, idxs] of atV.entries()) {
      if (idxs.length !== 2) continue;
      const v4 = v * 4;
      let extOn = 0, extUnk = 0, extEdge = -1;
      for (let d = 0; d < 4; d++) {
        const y = ed[v4 + d];
        if (y < 0 || bEdgeSet.has(y)) continue;
        if (e[y] === E_ON) extOn++;
        else if (e[y] === E_UNKNOWN) { extUnk++; extEdge = y; }
      }
      if (extOn !== 0 || extUnk !== 1 || extEdge < 0) continue;

      const i1 = idxs[0], i2 = idxs[1];
      const w1 = groups[i1].len, w2 = groups[i2].len;
      const rem = info.remOn;
      const otherMask = buildOtherMask(groups, rem, i1, i2);
      const canBranchOn = maskHas(otherMask, rem - w1) || maskHas(otherMask, rem - w2);
      const canBranchOff = maskHas(otherMask, rem) || maskHas(otherMask, rem - w1 - w2);

      if (canBranchOn && !canBranchOff) {
        out.push({
          sets: [['e', extEdge, E_ON]],
          info: { blockIdx: b, face: block.anchorFace, pivot: v, edge: extEdge, mode: 'mustEnter', len1: w1, len2: w2, remOn: rem, n: block.n, perim: block.perim, area: block.area },
        });
        if (fast) return out;
      } else if (canBranchOff && !canBranchOn) {
        out.push({
          sets: [['e', extEdge, E_OFF]],
          info: { blockIdx: b, face: block.anchorFace, pivot: v, edge: extEdge, mode: 'cannotEnter', len1: w1, len2: w2, remOn: rem, n: block.n, perim: block.perim, area: block.area },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/**
 * Rule 6b (Medium, w=15): diagonal corner interaction between two blocks (`blockDiagTransfer`).
 * At an open degree-4 vertex `v` where 2 borders of block A and 2 borders of block B meet
 * (disjointly), `deg(v) in {0, 2}` restricts `(kA, kB)` to `{(0,0), (2,0), (0,2), (1,1)}`.
 * Generalizes diagonal 3–3 / 3–5 / 5–5 / 5–7 / 7–7 pairs and diagonal exact-1 line transfer.
 */
function findBlockDiagTransfer(P, st, { fast, deep = false } = {}) {
  if (!P.hasBlockSlither) return [];
  const e = st.e, ed = P.ed;
  const nBlocks = P.bsBlocks.length;
  if (nBlocks < 2) return [];
  const out = [];

  const vertBlocks = new Map();
  const analyzed = new Array(nBlocks);
  for (let b = 0; b < nBlocks; b++) {
    const block = P.bsBlocks[b];
    const info = analyzeBlock(P, e, block, { mergeOpenCorners: true });
    if (info.unk === 0 || info.remOn <= 0 || info.remOff <= 0 || info.hasPartial) continue;
    const groups = info.groups;
    if (groups.length < 2 || groups.length > 16) continue;
    if (!deep && isDeepKnapsack(info)) continue;
    analyzed[b] = info;

    const atV = new Map();
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (g.isCycle || g.a < 0) continue;
      if (!atV.has(g.a)) atV.set(g.a, []);
      atV.get(g.a).push(i);
      if (g.b !== g.a) {
        if (!atV.has(g.b)) atV.set(g.b, []);
        atV.get(g.b).push(i);
      }
    }
    for (const [v, idxs] of atV.entries()) {
      if (idxs.length !== 2) continue;
      const v4 = v * 4;
      let allOpen4 = true;
      for (let d = 0; d < 4; d++) {
        const y = ed[v4 + d];
        if (y < 0 || e[y] !== E_UNKNOWN) { allOpen4 = false; break; }
      }
      if (!allOpen4) continue;
      if (!vertBlocks.has(v)) vertBlocks.set(v, []);
      vertBlocks.get(v).push({ b, i1: idxs[0], i2: idxs[1] });
    }
  }

  const cornerCaps = (info, i1, i2) => {
    const groups = info.groups;
    const w1 = groups[i1].len, w2 = groups[i2].len, rem = info.remOn;
    const otherMask = buildOtherMask(groups, rem, i1, i2);
    const can0 = maskHas(otherMask, rem);
    const ok1a = maskHas(otherMask, rem - w1);
    const ok1b = maskHas(otherMask, rem - w2);
    const can1 = ok1a || ok1b;
    const can2 = maskHas(otherMask, rem - w1 - w2);
    return { can0, ok1a, ok1b, can1, can2, w1, w2 };
  };

  const collectForced = (info, i1, i2, caps, allow0, allow1, allow2, sets, seenE) => {
    const groups = info.groups;
    const g1 = groups[i1], g2 = groups[i2];
    const addGroup = (g, val) => {
      for (let k = 0; k < g.edges.length; k++) {
        const x = g.edges[k];
        if (!seenE.has(x)) { seenE.add(x); sets.push(['e', x, val]); }
      }
    };
    const g1On = (allow1 && caps.ok1a) || allow2;
    const g1Off = allow0 || (allow1 && caps.ok1b);
    if (g1On && !g1Off) addGroup(g1, E_ON);
    else if (g1Off && !g1On) addGroup(g1, E_OFF);

    const g2On = (allow1 && caps.ok1b) || allow2;
    const g2Off = allow0 || (allow1 && caps.ok1a);
    if (g2On && !g2Off) addGroup(g2, E_ON);
    else if (g2Off && !g2On) addGroup(g2, E_OFF);

    const rem = info.remOn;
    const needList = [];
    if (allow0) needList.push(rem);
    if (allow1 && caps.ok1a) needList.push(rem - caps.w1);
    if (allow1 && caps.ok1b && caps.w2 !== caps.w1) needList.push(rem - caps.w2);
    if (allow2) needList.push(rem - caps.w1 - caps.w2);
    let maxNeed = 0;
    for (let t = 0; t < needList.length; t++) if (needList[t] > maxNeed) maxNeed = needList[t];

    for (let j = 0; j < groups.length; j++) {
      if (j === i1 || j === i2) continue;
      const gj = groups[j];
      const m = buildOtherMask(groups, maxNeed, i1, i2, j);
      let canSkip = false, canTake = false;
      for (let t = 0; t < needList.length; t++) {
        const nd = needList[t];
        if (maskHas(m, nd)) canSkip = true;
        if (maskHas(m, nd - gj.len)) canTake = true;
      }
      if (!canSkip && canTake) addGroup(gj, E_ON);
      else if (!canTake && canSkip) addGroup(gj, E_OFF);
    }
  };

  for (const [v, list] of vertBlocks.entries()) {
    if (list.length !== 2) continue;
    const eA = list[0], eB = list[1];
    const blkA = P.bsBlocks[eA.b], blkB = P.bsBlocks[eB.b];
    const v4 = v * 4;
    let cntA = 0, cntB = 0;
    let disjoint = true;
    for (let d = 0; d < 4; d++) {
      const y = ed[v4 + d];
      const inA = blkA.edgeSet.has(y), inB = blkB.edgeSet.has(y);
      if (inA && inB) { disjoint = false; break; }
      if (inA) cntA++;
      else if (inB) cntB++;
    }
    if (!disjoint || cntA !== 2 || cntB !== 2) continue;

    const infoA = analyzed[eA.b], infoB = analyzed[eB.b];
    if (deep && !isDeepKnapsack(infoA) && !isDeepKnapsack(infoB)) continue;
    const capA = cornerCaps(infoA, eA.i1, eA.i2);
    const capB = cornerCaps(infoB, eB.i1, eB.i2);

    const p00 = capA.can0 && capB.can0;
    const p20 = capA.can2 && capB.can0;
    const p02 = capA.can0 && capB.can2;
    const p11 = capA.can1 && capB.can1;
    if (!p00 && !p20 && !p02 && !p11) continue;

    const allowA0 = p00 || p02, allowA1 = p11, allowA2 = p20;
    const allowB0 = p00 || p20, allowB1 = p11, allowB2 = p02;
    const narrowedA = (allowA0 !== capA.can0) || (allowA1 !== capA.can1) || (allowA2 !== capA.can2);
    const narrowedB = (allowB0 !== capB.can0) || (allowB1 !== capB.can1) || (allowB2 !== capB.can2);
    if (!narrowedA && !narrowedB) continue;

    const sets = [];
    const seenE = new Set();
    if (narrowedA) collectForced(infoA, eA.i1, eA.i2, capA, allowA0, allowA1, allowA2, sets, seenE);
    if (narrowedB) collectForced(infoB, eB.i1, eB.i2, capB, allowB0, allowB1, allowB2, sets, seenE);
    if (!sets.length) continue;

    let mode = 'parityPair';
    let srcA = eA.b, dstB = eB.b;
    if (!capA.can0 && !capB.can0) {
      mode = 'bothNeedOne';
    } else if (!capA.can0 && !capA.can2) {
      mode = 'transferOne'; srcA = eA.b; dstB = eB.b;
    } else if (!capB.can0 && !capB.can2) {
      mode = 'transferOne'; srcA = eB.b; dstB = eA.b;
    } else if (!capA.can1) {
      mode = 'forbidOne'; srcA = eA.b; dstB = eB.b;
    } else if (!capB.can1) {
      mode = 'forbidOne'; srcA = eB.b; dstB = eA.b;
    } else if (!capA.can0 && capB.can2 && !allowB2) {
      mode = 'forbidBoth'; srcA = eA.b; dstB = eB.b;
    } else if (!capB.can0 && capA.can2 && !allowA2) {
      mode = 'forbidBoth'; srcA = eB.b; dstB = eA.b;
    }
    const sBlk = P.bsBlocks[srcA], dBlk = P.bsBlocks[dstB];
    out.push({
      sets,
      info: {
        blockIdx: srcA, otherBlockIdx: dstB, face: sBlk.anchorFace, otherFace: dBlk.anchorFace,
        pivot: v, mode,
        nA: sBlk.n, areaA: sBlk.area, perimA: sBlk.perim,
        nB: dBlk.n, areaB: dBlk.area, perimB: dBlk.perim,
      },
    });
    if (fast) return out;
  }
  return out;
}

/**
 * Shared local simulation helper: writes an initial list of `(edge, val)` overrides into `bsSimE`,
 * propagates static degree-2 chains (`P.bsChainOfEdge`), and runs a single bounded local vertex
 * closure pass strictly on the initially touched perimeter vertices (never chaining off-perimeter
 * across multiple hops — deeper chains belong in `imagineLocal` / `imagineChain`).
 * Returns `{ simE, touchedV, initLen, ovEdges, vertBad, vertWhy }`.
 */
function simulateEdgeOverrides(P, e, initOverrides) {
  const ed = P.ed;
  const chainOfEdge = P.bsChainOfEdge;
  const allChains = P.bsChains;
  if (bsSimE.length < e.length) bsSimE = new Int8Array(e.length);
  bsSimE.set(e);
  if (bsVertMark.length < P.N) bsVertMark = new Int32Array(P.N);
  const stamp = ++bsVertStamp;

  const touchedV = [];
  const ovEdges = [];
  const markEdge = (y, val) => {
    if (bsSimE[y] !== E_UNKNOWN) return;
    bsSimE[y] = val;
    ovEdges.push(y);
    const va = P.edgeA[y], vb = P.edgeB[y];
    if (bsVertMark[va] !== stamp) { bsVertMark[va] = stamp; touchedV.push(va); }
    if (bsVertMark[vb] !== stamp) { bsVertMark[vb] = stamp; touchedV.push(vb); }
    // Propagate along any static degree-2 chain containing `y` so neighbor blocks never see partial chains
    const cid = chainOfEdge ? chainOfEdge[y] : -1;
    if (cid >= 0) {
      const chE = allChains[cid].edges;
      if (chE.length > 1) {
        for (let i = 0; i < chE.length; i++) {
          const cy = chE[i];
          if (bsSimE[cy] === E_UNKNOWN) {
            bsSimE[cy] = val;
            ovEdges.push(cy);
            const ca = P.edgeA[cy], cb = P.edgeB[cy];
            if (bsVertMark[ca] !== stamp) { bsVertMark[ca] = stamp; touchedV.push(ca); }
            if (bsVertMark[cb] !== stamp) { bsVertMark[cb] = stamp; touchedV.push(cb); }
          }
        }
      }
    }
  };

  for (let i = 0; i < initOverrides.length; i++) {
    markEdge(initOverrides[i][0], initOverrides[i][1]);
  }

  const initLen = touchedV.length;
  let vertBad = -1;
  let vertWhy = null;
  for (let ti = 0; ti < initLen; ti++) {
    const v = touchedV[ti];
    const v4 = v * 4;
    let von = 0, vunk = 0, lastU = -1;
    for (let d = 0; d < 4; d++) {
      const y = ed[v4 + d];
      if (y < 0) continue;
      const ev = bsSimE[y];
      if (ev === E_ON) von++;
      else if (ev === E_UNKNOWN) { vunk++; lastU = y; }
    }
    if (von > 2) { vertBad = v; vertWhy = 'threeLines'; break; }
    if (von === 1 && vunk === 0) { vertBad = v; vertWhy = 'stranded'; break; }
    if (von === 2 && vunk > 0) {
      for (let d = 0; d < 4; d++) {
        const y = ed[v4 + d];
        if (y >= 0 && bsSimE[y] === E_UNKNOWN) markEdge(y, E_OFF);
      }
    } else if (von === 1 && vunk === 1) {
      markEdge(lastU, E_ON);
    }
  }
  if (vertBad < 0) {
    for (let ti = 0; ti < initLen; ti++) {
      const v = touchedV[ti];
      const v4 = v * 4;
      let von = 0, vunk = 0;
      for (let d = 0; d < 4; d++) {
        const y = ed[v4 + d];
        if (y < 0) continue;
        const ev = bsSimE[y];
        if (ev === E_ON) von++;
        else if (ev === E_UNKNOWN) vunk++;
      }
      if (von > 2) { vertBad = v; vertWhy = 'threeLines'; break; }
      if (von === 1 && vunk === 0) { vertBad = v; vertWhy = 'stranded'; break; }
    }
  }
  return { simE: bsSimE, touchedV, initLen, ovEdges, vertBad, vertWhy };
}

/** Check if any neighbor block `b !== skipBlockIdx` touched by `sim` violates count or subset-sum. */
function findBrokenNeighborBlock(P, sim, skipBlockIdx) {
  const ed = P.ed;
  const candB = new Set();
  const ovEdges = sim.ovEdges;
  for (let k = 0; k < ovEdges.length; k++) {
    const y = ovEdges[k];
    const b1 = P.bsEdgeBlockA[y], b2 = P.bsEdgeBlockB[y];
    if (b1 >= 0 && b1 !== skipBlockIdx) candB.add(b1);
    if (b2 >= 0 && b2 !== skipBlockIdx) candB.add(b2);
  }
  const touchedV = sim.touchedV;
  const initLen = sim.initLen;
  for (let ti = 0; ti < initLen; ti++) {
    const v4 = touchedV[ti] * 4;
    for (let d = 0; d < 4; d++) {
      const y = ed[v4 + d];
      if (y < 0) continue;
      const b1 = P.bsEdgeBlockA[y], b2 = P.bsEdgeBlockB[y];
      if (b1 >= 0 && b1 !== skipBlockIdx) candB.add(b1);
      if (b2 >= 0 && b2 !== skipBlockIdx) candB.add(b2);
    }
  }
  for (const b of candB) {
    const blkB = P.bsBlocks[b];
    const infoB = analyzeBlock(P, sim.simE, blkB, { mergeOpenCorners: true });
    if (infoB.remOn < 0) return { b, whyB: 'tooManyOn' };
    if (infoB.remOff < 0) return { b, whyB: 'tooManyOff' };
    if (infoB.unk > 0 && !infoB.hasPartial && infoB.groups.length > 0 && infoB.groups.length <= 16) {
      const lensB = infoB.groups.map((g) => g.len);
      if (!subsetSumHas(lensB, infoB.remOn)) return { b, whyB: 'noSubsetSum' };
    }
  }
  return null;
}

/**
 * Shared local evaluation for a tight block `blkA` whose atomic group `gA` exhausts `remOff` or `remOn`.
 */
function simulateTightBlockGroup(P, e, groupsA, gi, tryVal, otherVal) {
  const ov = [];
  for (let k = 0; k < groupsA.length; k++) {
    const val = (k === gi) ? tryVal : otherVal;
    const gE = groupsA[k].edges;
    for (let j = 0; j < gE.length; j++) ov.push([gE[j], val]);
  }
  return simulateEdgeOverrides(P, e, ov);
}

/**
 * Rule 6c (Medium, w=15): tight block self-vertex conflict (`blockTightVertex`).
 * If setting an undecided border group `gA` of a tight block to OFF (exhausting `remOff`) or ON
 * (exhausting `remOn`) forces the block's remaining borders to immediately create a 3-way branch
 * or stranded dead end right on the block's perimeter, `gA` must take the opposite state.
 */
function findBlockTightVertex(P, st, { fast } = {}) {
  if (!P.hasBlockSlither) return [];
  const e = st.e;
  const out = [];
  const seenKey = new Set();

  for (let a = 0; a < P.bsBlocks.length; a++) {
    const blkA = P.bsBlocks[a];
    const infoA = analyzeBlock(P, e, blkA, { mergeOpenCorners: true });
    if (infoA.unk === 0 || infoA.remOn <= 0 || infoA.remOff <= 0 || infoA.hasPartial) continue;
    const groupsA = infoA.groups;
    if (groupsA.length < 2) continue;

    for (let gi = 0; gi < groupsA.length; gi++) {
      const gA = groupsA[gi];
      const isOff = gA.len === infoA.remOff;
      const isOn = gA.len === infoA.remOn;
      if (!isOff && !isOn) continue;
      for (let m = 0; m < 2; m++) {
        if (m === 0 && !isOff) continue;
        if (m === 1 && !isOn) continue;
        const tryVal = m === 0 ? E_OFF : E_ON;
        const otherVal = m === 0 ? E_ON : E_OFF;
        const key = gA.edges[0] * 2 + (m === 0 ? 1 : 0);
        if (seenKey.has(key)) continue;
        const sim = simulateTightBlockGroup(P, e, groupsA, gi, tryVal, otherVal);
        if (sim.vertBad < 0) continue;
        seenKey.add(key);
        const forceVal = otherVal;
        out.push({
          sets: Array.from(gA.edges, (x) => ['e', x, forceVal]),
          info: {
            blockIdx: a, face: blkA.anchorFace, pivot: sim.vertBad,
            vertWhy: sim.vertWhy, forceVal, chainLen: gA.len,
            n: blkA.n, area: blkA.area, perim: blkA.perim,
          },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/**
 * Rule 7 (Medium, w=16): two-block interaction (`blockPair`).
 * If setting an undecided border group `gA` of a tight block A to OFF (exhausting `remOff`) or ON
 * (exhausting `remOn`) forces all of A's remaining borders to the opposite state, saturating shared
 * vertices and pushing a neighboring block B past its drawn/blank budget or subset-sum.
 */
function findBlockPair(P, st, { fast } = {}) {
  if (!P.hasBlockSlither) return [];
  const e = st.e;
  const out = [];
  const seenKey = new Set();

  for (let a = 0; a < P.bsBlocks.length; a++) {
    const blkA = P.bsBlocks[a];
    const infoA = analyzeBlock(P, e, blkA, { mergeOpenCorners: true });
    if (infoA.unk === 0 || infoA.remOn <= 0 || infoA.remOff <= 0 || infoA.hasPartial) continue;
    const groupsA = infoA.groups;
    if (groupsA.length < 2) continue;

    for (let gi = 0; gi < groupsA.length; gi++) {
      const gA = groupsA[gi];
      const isOff = gA.len === infoA.remOff;
      const isOn = gA.len === infoA.remOn;
      if (!isOff && !isOn) continue;

      for (let m = 0; m < 2; m++) {
        if (m === 0 && !isOff) continue;
        if (m === 1 && !isOn) continue;
        const tryVal = m === 0 ? E_OFF : E_ON;
        const otherVal = m === 0 ? E_ON : E_OFF;
        const key = gA.edges[0] * 2 + (m === 0 ? 1 : 0);
        if (seenKey.has(key)) continue;

        const sim = simulateTightBlockGroup(P, e, groupsA, gi, tryVal, otherVal);
        if (sim.vertBad >= 0) continue; // handled by blockTightVertex

        const brk = findBrokenNeighborBlock(P, sim, a);
        if (brk) {
          seenKey.add(key);
          const blkB = P.bsBlocks[brk.b];
          const forceVal = otherVal;
          out.push({
            sets: Array.from(gA.edges, (x) => ['e', x, forceVal]),
            info: {
              blockIdx: a, otherBlockIdx: brk.b, face: blkA.anchorFace, otherFace: blkB.anchorFace,
              edge: gA.edges[0], chainLen: gA.len, forceVal,
              nA: blkA.n, areaA: blkA.area, perimA: blkA.perim,
              nB: blkB.n, areaB: blkB.area, perimB: blkB.perim,
              whyB: brk.whyB,
            },
          });
          if (fast) return out;
        }
      }
    }
  }
  return out;
}

/**
 * Rule 7b (Medium, w=17): corner split / bypass conflict with a neighbor (`blockCornerSplit`).
 * At a corner `v` of block A where 1 open external branch `ext` meets 2 undecided borders `g1, g2`:
 *   - `splitMerge` (`extOn === 0`): leaving `ext` blank merges `g1 + g2` past `remOn` or `remOff`,
 *     immediately breaking a vertex or neighboring block B -> draw `ext`.
 *   - `bypassConflict` / `turnInConflict` (`extOn === 1`): bypassing via `ext` (or refusing to
 *     bypass) forces other borders of A that immediately break a vertex or neighbor B -> force `ext`.
 */
function findBlockCornerSplit(P, st, { fast } = {}) {
  if (!P.hasBlockSlither) return [];
  const e = st.e, ed = P.ed;
  const out = [];
  const seenKey = new Set();

  for (let a = 0; a < P.bsBlocks.length; a++) {
    const blkA = P.bsBlocks[a];
    const infoA = analyzeBlock(P, e, blkA, { mergeOpenCorners: true });
    if (infoA.unk === 0 || infoA.remOn <= 0 || infoA.remOff <= 0 || infoA.hasPartial) continue;
    const groups = infoA.groups;
    if (groups.length < 2 || groups.length > 16) continue;

    const atV = new Map();
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (g.isCycle || g.a < 0) continue;
      if (!atV.has(g.a)) atV.set(g.a, []);
      atV.get(g.a).push(i);
      if (g.b !== g.a) {
        if (!atV.has(g.b)) atV.set(g.b, []);
        atV.get(g.b).push(i);
      }
    }

    const bEdgeSet = blkA.edgeSet;
    for (const [v, idxs] of atV.entries()) {
      if (idxs.length !== 2) continue;
      const v4 = v * 4;
      let extOn = 0, extUnk = 0, extEdge = -1;
      for (let d = 0; d < 4; d++) {
        const y = ed[v4 + d];
        if (y < 0 || bEdgeSet.has(y)) continue;
        if (e[y] === E_ON) extOn++;
        else if (e[y] === E_UNKNOWN) { extUnk++; extEdge = y; }
      }
      if (extUnk !== 1 || extEdge < 0) continue;

      const i1 = idxs[0], i2 = idxs[1];
      const g1 = groups[i1], g2 = groups[i2];

      const tryEmitHit = (forceVal, mode, ovList, combLen = 0) => {
        const key = extEdge * 2 + (forceVal === E_ON ? 1 : 0);
        if (seenKey.has(key)) return false;
        const sim = simulateEdgeOverrides(P, e, ovList);
        const { vertBad, vertWhy } = sim;
        let brk = null;
        if (vertBad < 0) {
          brk = findBrokenNeighborBlock(P, sim, a);
          if (!brk) return false;
        }
        seenKey.add(key);
        const blkB = brk ? P.bsBlocks[brk.b] : null;
        out.push({
          sets: [['e', extEdge, forceVal]],
          info: {
            blockIdx: a, face: blkA.anchorFace, pivot: v, edge: extEdge,
            mode, forceVal, combLen,
            nA: blkA.n, areaA: blkA.area, perimA: blkA.perim,
            ...(brk ? {
              otherBlockIdx: brk.b, otherFace: blkB.anchorFace,
              nB: blkB.n, areaB: blkB.area, perimB: blkB.perim, whyB: brk.whyB,
            } : {
              conflictVert: vertBad, vertWhy,
            }),
          },
        });
        return true;
      };

      if (extOn === 0) {
        const comb = g1.len + g2.len;
        if (comb > infoA.remOn) {
          const ov = [[extEdge, E_OFF]];
          for (let k = 0; k < g1.edges.length; k++) ov.push([g1.edges[k], E_OFF]);
          for (let k = 0; k < g2.edges.length; k++) ov.push([g2.edges[k], E_OFF]);
          if (tryEmitHit(E_ON, 'splitMergeOff', ov, comb) && fast) return out;
        } else if (comb > infoA.remOff) {
          const ov = [[extEdge, E_OFF]];
          for (let k = 0; k < g1.edges.length; k++) ov.push([g1.edges[k], E_ON]);
          for (let k = 0; k < g2.edges.length; k++) ov.push([g2.edges[k], E_ON]);
          if (tryEmitHit(E_ON, 'splitMergeOn', ov, comb) && fast) return out;
        }
      } else if (extOn === 1) {
        // Case 2a: bypassing via extEdge = ON blocks g1 and g2; if that exhausts remOff, all other borders of A are ON!
        if (g1.len + g2.len === infoA.remOff) {
          const ov = [[extEdge, E_ON]];
          for (let k = 0; k < g1.edges.length; k++) ov.push([g1.edges[k], E_OFF]);
          for (let k = 0; k < g2.edges.length; k++) ov.push([g2.edges[k], E_OFF]);
          for (let j = 0; j < groups.length; j++) {
            if (j === i1 || j === i2) continue;
            const gE = groups[j].edges;
            for (let k = 0; k < gE.length; k++) ov.push([gE[k], E_ON]);
          }
          if (tryEmitHit(E_OFF, 'bypassConflict', ov) && fast) return out;
        }
        // Case 2b: refusing to bypass (extEdge = OFF) forces a line turn into A -> check forced groups of A
        const otherMask = buildOtherMask(groups, infoA.remOn, i1, i2);
        const ok1 = maskHas(otherMask, infoA.remOn - g1.len);
        const ok2 = maskHas(otherMask, infoA.remOn - g2.len);
        if (ok1 || ok2) {
          const ov = [[extEdge, E_OFF]];
          if (ok1 && !ok2) {
            for (let k = 0; k < g1.edges.length; k++) ov.push([g1.edges[k], E_ON]);
            for (let k = 0; k < g2.edges.length; k++) ov.push([g2.edges[k], E_OFF]);
          } else if (ok2 && !ok1) {
            for (let k = 0; k < g2.edges.length; k++) ov.push([g2.edges[k], E_ON]);
            for (let k = 0; k < g1.edges.length; k++) ov.push([g1.edges[k], E_OFF]);
          }
          const n1 = ok1 ? infoA.remOn - g1.len : -1;
          const n2 = ok2 ? infoA.remOn - g2.len : -1;
          const maxN = Math.max(n1, n2);
          for (let j = 0; j < groups.length; j++) {
            if (j === i1 || j === i2) continue;
            const gj = groups[j];
            const mj = buildOtherMask(groups, maxN, i1, i2, j);
            const canS = (ok1 && maskHas(mj, n1)) || (ok2 && maskHas(mj, n2));
            const canT = (ok1 && maskHas(mj, n1 - gj.len)) || (ok2 && maskHas(mj, n2 - gj.len));
            if (!canS && canT) for (let k = 0; k < gj.edges.length; k++) ov.push([gj.edges[k], E_ON]);
            else if (!canT && canS) for (let k = 0; k < gj.edges.length; k++) ov.push([gj.edges[k], E_OFF]);
          }
          if (ov.length > 1 && tryEmitHit(E_ON, 'turnInConflict', ov) && fast) return out;
        }
      }
    }
  }
  return out;
}

/**
 * Rule 7c (Hard, w=28): opposite-colored neighbors on a Block Slitherlink clue (`blockFaceOpposite`).
 * If a block touches `k0 > 0` color-0 borders and `k1 > 0` color-1 borders from the same parity
 * component (e.g., Inside and Outside), those borders guarantee at least `min(k0, k1)` drawn and
 * `min(k0, k1)` blank sides regardless of the block's own color — forcing remaining borders when
 * the budget or subset-sum is exhausted under both colorings of the block.
 */
function findBlockFaceOpposite(P, st, { fast } = {}) {
  if (!P.hasBlockSlither) return [];
  const e = st.e;
  const fr = P.rows - 1, fc = P.cols - 1, F = fr * fc, EXT = F, V = F + 1;
  if (F <= 0) return [];
  if (bsPar.length < V) { bsPar = new Int32Array(V); bsDif = new Uint8Array(V); }
  for (let i = 0; i < V; i++) { bsPar[i] = i; bsDif[i] = 0; }
  const findUF = (u) => {
    let r = u, p = 0;
    while (bsPar[r] !== r) { p ^= bsDif[r]; r = bsPar[r]; }
    return [r, p];
  };
  const linkUF = (u, v, x) => {
    const [ru, pu] = findUF(u), [rv, pv] = findUF(v);
    if (ru === rv) return;
    if (rv === EXT) { bsPar[ru] = rv; bsDif[ru] = pu ^ pv ^ x; }
    else { bsPar[rv] = ru; bsDif[rv] = pu ^ pv ^ x; }
  };
  const fRep = P.faceRep;
  const canon = (f) => (f < 0 ? EXT : (fRep ? fRep[f] : f));
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] < 0 || e[x] === E_UNKNOWN) continue;
    linkUF(canon(P.bsEdgeFaceA[x]), canon(P.bsEdgeFaceB[x]), e[x] === E_ON ? 1 : 0);
  }

  const out = [];
  for (let b = 0; b < P.bsBlocks.length; b++) {
    const blk = P.bsBlocks[b];
    const info = analyzeBlock(P, e, blk, { mergeOpenCorners: true });
    if (info.unk === 0 || info.remOn <= 0 || info.remOff <= 0 || info.hasPartial) continue;
    const groups = info.groups;
    if (groups.length < 2 || groups.length > 16) continue;

    const byComp = new Map();
    const bEdges = blk.edges;
    for (let i = 0; i < bEdges.length; i++) {
      const x = bEdges[i];
      if (e[x] !== E_UNKNOWN) continue;
      const fA = P.bsEdgeFaceA[x], fB = P.bsEdgeFaceB[x];
      const oF = (fA >= 0 && blk.faceSet.has(fA)) ? fB : fA;
      const cf = canon(oF);
      const [r, p] = findUF(cf);
      let rec = byComp.get(r);
      if (!rec) { rec = { c0: [], c1: [], f0: [], f1: [] }; byComp.set(r, rec); }
      if (p === 0) { rec.c0.push(x); rec.f0.push(cf); }
      else { rec.c1.push(x); rec.f1.push(cf); }
    }

    for (const [r, { c0, c1, f0, f1 }] of byComp.entries()) {
      const n0 = c0.length, n1 = c1.length;
      if (n0 === 0 || n1 === 0) continue;
      const inC = new Set(c0);
      for (let i = 0; i < n1; i++) inC.add(c1[i]);
      // Collect undecided border groups strictly outside `c0 U c1`
      const restGroups = [];
      let partialOverlap = false;
      for (let i = 0; i < groups.length; i++) {
        const g = groups[i];
        let inCnt = 0;
        for (let k = 0; k < g.edges.length; k++) if (inC.has(g.edges[k])) inCnt++;
        if (inCnt === 0) restGroups.push(g);
        else if (inCnt !== g.edges.length) { partialOverlap = true; break; }
      }
      if (partialOverlap || restGroups.length === 0) continue;

      const remC0 = info.remOn - n1; // remaining drawn needed outside `c0 U c1` if block = color 0
      const remC1 = info.remOn - n0; // remaining drawn needed outside `c0 U c1` if block = color 1
      const restLens = restGroups.map((g) => g.len);
      const ok0 = remC0 >= 0 && info.remOff >= n0 && subsetSumHas(restLens, remC0);
      const ok1 = remC1 >= 0 && info.remOff >= n1 && subsetSumHas(restLens, remC1);
      // If only one coloring of the block is valid, leave color-anchoring to blockFaceAnchor / blockFaceParity
      if (!ok0 || !ok1) continue;

      const sets = [];
      for (let i = 0; i < restGroups.length; i++) {
        const w = restLens[i];
        const canSkip = subsetSumHas(restLens, remC0, i) || subsetSumHas(restLens, remC1, i);
        const canTake = (remC0 >= w && subsetSumHas(restLens, remC0 - w, i))
          || (remC1 >= w && subsetSumHas(restLens, remC1 - w, i));
        if (!canSkip && canTake) {
          for (let k = 0; k < restGroups[i].edges.length; k++) sets.push(['e', restGroups[i].edges[k], E_ON]);
        } else if (!canTake && canSkip) {
          for (let k = 0; k < restGroups[i].edges.length; k++) sets.push(['e', restGroups[i].edges[k], E_OFF]);
        }
      }
      if (!sets.length) continue;

      const mMin = Math.min(n0, n1);
      const mode = mMin === info.remOn ? 'exhaustOn' : mMin === info.remOff ? 'exhaustOff' : 'subset';
      const anchored = r === EXT;
      const uniqFaces = (arr) => [...new Set(arr.filter((f) => f !== EXT))];
      out.push({
        sets,
        info: {
          blockIdx: b, face: blk.anchorFace, mode, anchored,
          n0, n1, minSides: mMin, remOn: info.remOn, remOff: info.remOff,
          n: blk.n, perim: blk.perim, area: blk.area,
          facesOut: anchored ? uniqFaces(f0) : [],
          facesIn: anchored ? uniqFaces(f1) : [],
          sideAFaces: anchored ? [] : uniqFaces(f1),
          sideBFaces: anchored ? [] : uniqFaces(f0),
          EXT,
        },
      });
      if (fast) return out;
      break;
    }
  }
  return out;
}

/**
 * Iterative Polyomino Parity propagation for `js/faceparity.js` (`buildFaceParity(..., { useSlither: true })`).
 * Applies three universal laws on every Block Slitherlink clue:
 *   1. Exact count completion (`opp === needOn` -> rest same; `same === needOff` -> rest opp).
 *   2. Per-component budget forcing + opposite-pair budget exhaustion (`min(n0, n1) === remOn / remOff`).
 *   3. Universal Even-Perimeter Mod-2 Law: every orthogonal polyomino has even perimeter, so the XOR
 *      sum of its neighbor colors always equals `n & 1` regardless of the block's own color!
 */
export function applyBlockSlitherParity(P, st, ctx) {
  if (!P.hasBlockSlither) return false;
  const { EXT, canonFace, find, link, buildGraph = true } = ctx;
  let anyLinked = false;
  let changed = true;
  const addLink = (u, v, xor, reason) => {
    if (link(u, v, xor, reason)) { anyLinked = true; return true; }
    return false;
  };

  while (changed && !ctx.hasConflict()) {
    changed = false;
    for (let b = 0; b < P.bsBlocks.length && !ctx.hasConflict(); b++) {
      const blk = P.bsBlocks[b];
      const bf = canonFace(blk.repFace);
      const [br, bp] = find(bf);
      let same = 0, opp = 0;
      const byComp = new Map();
      const unlinked = [];
      const bEdges = blk.edges;
      for (let i = 0; i < bEdges.length; i++) {
        const x = bEdges[i];
        const fA = P.bsEdgeFaceA[x], fB = P.bsEdgeFaceB[x];
        const oF = (fA >= 0 && blk.faceSet.has(fA)) ? fB : fA;
        const cf = canonFace(oF < 0 ? EXT : oF);
        const [r, p] = find(cf);
        if (r === br) {
          if ((p ^ bp) === 0) same++;
          else opp++;
        } else {
          unlinked.push(cf);
          let rec = byComp.get(r);
          if (!rec) { rec = { c0: [], c1: [] }; byComp.set(r, rec); }
          if (p === 0) rec.c0.push(cf);
          else rec.c1.push(cf);
        }
      }
      if (opp > blk.needOn || same > blk.needOff) { ctx.markConflict(); break; }
      const remOn = blk.needOn - opp, remOff = blk.needOff - same;

      // Law 1: count completion
      if (remOn === 0 && unlinked.length > 0) {
        const rc = buildGraph ? { kind: 'bsCount', blockIdx: b, face: blk.anchorFace, n: blk.n, area: blk.area, perim: blk.perim, mode: 'done' } : null;
        for (let i = 0; i < unlinked.length; i++) if (addLink(bf, unlinked[i], 0, rc)) changed = true;
        continue;
      }
      if (remOff === 0 && unlinked.length > 0) {
        const rc = buildGraph ? { kind: 'bsCount', blockIdx: b, face: blk.anchorFace, n: blk.n, area: blk.area, perim: blk.perim, mode: 'fill' } : null;
        for (let i = 0; i < unlinked.length; i++) if (addLink(bf, unlinked[i], 1, rc)) changed = true;
        continue;
      }

      // Law 2: per-component budget forcing + opposite-pair exhaustion
      for (const [rKey, { c0, c1 }] of byComp.entries()) {
        if (ctx.hasConflict()) break;
        const n0 = c0.length, n1 = c1.length;
        const canBlk0 = (n1 <= remOn && n0 <= remOff);
        const canBlk1 = (n0 <= remOn && n1 <= remOff);
        if (!canBlk0 && !canBlk1) { ctx.markConflict(); break; }
        if (canBlk0 && !canBlk1) {
          const anchor = n0 > 0 ? c0[0] : c1[0];
          const xor = n0 > 0 ? 0 : 1;
          const rcf = buildGraph ? { kind: 'bsCompForce', blockIdx: b, face: blk.anchorFace, n: blk.n, area: blk.area, perim: blk.perim } : null;
          if (addLink(rKey === EXT ? anchor : bf, rKey === EXT ? bf : anchor, xor, rcf)) changed = true;
        } else if (canBlk1 && !canBlk0) {
          const anchor = n1 > 0 ? c1[0] : c0[0];
          const xor = n1 > 0 ? 0 : 1;
          const rcf = buildGraph ? { kind: 'bsCompForce', blockIdx: b, face: blk.anchorFace, n: blk.n, area: blk.area, perim: blk.perim } : null;
          if (addLink(rKey === EXT ? anchor : bf, rKey === EXT ? bf : anchor, xor, rcf)) changed = true;
        } else if (n0 > 0 && n1 > 0) {
          const m = Math.min(n0, n1);
          const rest = unlinked.length - n0 - n1;
          if (rest > 0 && (m === remOn || m === remOff)) {
            const wantXor = m === remOn ? 0 : 1;
            const rop = buildGraph ? { kind: 'bsOppPair', blockIdx: b, face: blk.anchorFace, n: blk.n, area: blk.area, perim: blk.perim, mode: m === remOn ? 'done' : 'fill' } : null;
            for (const [r2, grp] of byComp.entries()) {
              if (r2 === rKey) continue;
              for (let i = 0; i < grp.c0.length; i++) if (addLink(bf, grp.c0[i], wantXor, rop)) changed = true;
              for (let i = 0; i < grp.c1.length; i++) if (addLink(bf, grp.c1[i], wantXor, rop)) changed = true;
            }
          }
        }
      }
      if (ctx.hasConflict() || (blk.perim & 1) !== 0) continue;

      // Law 3: Universal Even-Perimeter Mod-2 Law
      const modMap = new Map();
      for (let i = 0; i < bEdges.length; i++) {
        const x = bEdges[i];
        const fA = P.bsEdgeFaceA[x], fB = P.bsEdgeFaceB[x];
        const oF = (fA >= 0 && blk.faceSet.has(fA)) ? fB : fA;
        const cf = canonFace(oF < 0 ? EXT : oF);
        const [r, p] = find(cf);
        let rec = modMap.get(r);
        if (!rec) { rec = { root: r, cnt: 0, xor1: 0, repFace: cf, repPar: p }; modMap.set(r, rec); }
        rec.cnt++;
        rec.xor1 ^= p;
        // Prefer EXT directly as repFace when component is EXT
        if (cf === EXT) { rec.repFace = EXT; rec.repPar = 0; }
      }
      const oddComps = [];
      let knownXor = 0;
      for (const rec of modMap.values()) {
        if ((rec.cnt & 1) === 1) oddComps.push(rec);
        else knownXor ^= rec.xor1;
      }
      if (oddComps.length === 0) {
        if (knownXor !== (blk.n & 1)) { ctx.markConflict(); break; }
      } else if (oddComps.length === 2) {
        let A = oddComps[0], B = oddComps[1];
        if (B.root === EXT && A.root !== EXT) { const t = A; A = B; B = t; }
        const faceXor = A.repPar ^ B.repPar ^ ((blk.n & 1) ^ knownXor ^ A.xor1 ^ B.xor1);
        const rm2 = buildGraph ? { kind: 'bsMod2', blockIdx: b, face: blk.anchorFace, n: blk.n, area: blk.area, perim: blk.perim } : null;
        if (addLink(A.repFace, B.repFace, faceXor, rm2)) changed = true;
      }
    }
  }
  return anyLinked;
}

/**
 * Rule 8 (Hard, w=30): Inside/Outside shading on a Block Slitherlink block.
 * Because a block lies wholly Inside or wholly Outside, count undecided border edges touching EXT
 * or already-shaded neighbors: if one side exceeds `needOn` or `needOff` (or fails subset-sum),
 * anchor the opposite side! Also: if the block's own color is already known, force known borders.
 */
function findBlockFaceAnchor(P, st, { fast } = {}) {
  if (!P.hasBlockSlither || !st.face) return [];
  const e = st.e, face = st.face;
  const dual = getDualEdges(P);
  const EXT = dual.EXT;
  const fRep = P.faceRep;
  const out = [];

  for (let b = 0; b < P.bsBlocks.length; b++) {
    const block = P.bsBlocks[b];
    const rep = block.repFace;
    const knownSide = face[rep];

    let onAlready = 0, offAlready = 0;
    let unkVsOut = 0, unkVsIn = 0;
    const unkOutEdges = [], unkInEdges = [];
    const bEdges = block.edges;
    for (let i = 0; i < bEdges.length; i++) {
      const x = bEdges[i];
      const ev = e[x];
      if (ev === E_ON) { onAlready++; continue; }
      if (ev === E_OFF) { offAlready++; continue; }
      const fA = P.bsEdgeFaceA[x], fB = P.bsEdgeFaceB[x];
      const otherF = (fA >= 0 && block.faceSet.has(fA)) ? fB : fA;
      const otherSide = otherF < 0 ? FACE_OUT : face[fRep ? fRep[otherF] : otherF];
      if (otherSide === FACE_OUT) { unkVsOut++; unkOutEdges.push(x); }
      else if (otherSide === FACE_IN) { unkVsIn++; unkInEdges.push(x); }
    }
    if (unkVsOut === 0 && unkVsIn === 0) continue;

    let forcedSide = knownSide;
    let blockedReason = null;
    if (!forcedSide) {
      const inTooManyOn = (onAlready + unkVsOut) > block.needOn;
      const inTooManyOff = (offAlready + unkVsIn) > block.needOff;
      const outTooManyOn = (onAlready + unkVsIn) > block.needOn;
      const outTooManyOff = (offAlready + unkVsOut) > block.needOff;
      let canIn = !inTooManyOn && !inTooManyOff;
      let canOut = !outTooManyOn && !outTooManyOff;
      let inSubFail = false, outSubFail = false;
      const checkSub = (side) => {
        if (bsFaceSimE.length < e.length) bsFaceSimE = new Int8Array(e.length);
        bsFaceSimE.set(e);
        for (let i = 0; i < unkOutEdges.length; i++) bsFaceSimE[unkOutEdges[i]] = side === FACE_IN ? E_ON : E_OFF;
        for (let i = 0; i < unkInEdges.length; i++) bsFaceSimE[unkInEdges[i]] = side === FACE_OUT ? E_ON : E_OFF;
        const info = analyzeBlock(P, bsFaceSimE, block, { mergeOpenCorners: true });
        if (info.remOn < 0 || info.remOff < 0) return false;
        if (info.unk > 0 && !info.hasPartial && info.groups.length > 0 && info.groups.length <= 16) {
          const lens = info.groups.map((g) => g.len);
          if (!subsetSumHas(lens, info.remOn)) return false;
        }
        return true;
      };
      if (canIn && !checkSub(FACE_IN)) { canIn = false; inSubFail = true; }
      if (canOut && !checkSub(FACE_OUT)) { canOut = false; outSubFail = true; }
      if (canIn && !canOut) {
        forcedSide = FACE_IN;
        blockedReason = outTooManyOff ? 'outTooManyOff' : outTooManyOn ? 'outTooManyOn' : outSubFail ? 'outNoSubsetSum' : 'outTooManyOff';
      } else if (canOut && !canIn) {
        forcedSide = FACE_OUT;
        blockedReason = inTooManyOn ? 'inTooManyOn' : inTooManyOff ? 'inTooManyOff' : inSubFail ? 'inNoSubsetSum' : 'inTooManyOn';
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
          blockIdx: b, face: block.anchorFace, repFace: rep,
          side: forcedSide, wasKnown: Boolean(knownSide), blockedReason,
          n: block.n, perim: block.perim, area: block.area, EXT,
        },
      });
      if (fast) return out;
    }
  }
  return out;
}

// Fast local step helpers for imagine.js
export function findEasyBlockSlitherStep(P, st, tryEmit) {
  if (!P.hasBlockSlither) return null;
  for (const hit of findBlockCount(P, st)) {
    const step = tryEmit('blockCount', hit.sets, hit.info);
    if (step) return step;
  }
  for (const hit of findBlockChainBound(P, st)) {
    const step = tryEmit('blockChainBound', hit.sets, hit.info);
    if (step) return step;
  }
  return null;
}

export function findMediumBlockSlitherStep(P, st, tryEmit) {
  if (!P.hasBlockSlither) return null;
  for (const hit of findBlockMergedChain(P, st)) {
    const step = tryEmit('blockMergedChain', hit.sets, hit.info);
    if (step) return step;
  }
  for (const hit of findBlockLineIn(P, st)) {
    const step = tryEmit('blockLineIn', hit.sets, hit.info);
    if (step) return step;
  }
  for (const hit of findBlockSubsetSum(P, st)) {
    const step = tryEmit('blockSubsetSum', hit.sets, hit.info);
    if (step) return step;
  }
  for (const hit of findBlockCornerBranch(P, st)) {
    const step = tryEmit('blockCornerBranch', hit.sets, hit.info);
    if (step) return step;
  }
  for (const hit of findBlockDiagTransfer(P, st)) {
    const step = tryEmit('blockDiagTransfer', hit.sets, hit.info);
    if (step) return step;
  }
  for (const hit of findBlockTightVertex(P, st)) {
    const step = tryEmit('blockTightVertex', hit.sets, hit.info);
    if (step) return step;
  }
  for (const hit of findBlockPair(P, st)) {
    const step = tryEmit('blockPair', hit.sets, hit.info);
    if (step) return step;
  }
  for (const hit of findBlockCornerSplit(P, st)) {
    const step = tryEmit('blockCornerSplit', hit.sets, hit.info);
    if (step) return step;
  }
  return null;
}

const BLOCK_SLITHER_RULES = [
  {
    id: 'blockCount',
    tier: 'Beginner',
    weight: 4,
    find: findBlockCount,
    label: 'a Block Slitherlink clue whose drawn-edge target or blank-edge budget is already met finishes its remaining borders',
  },
  {
    id: 'blockChainBound',
    tier: 'Beginner',
    weight: 6,
    find: findBlockChainBound,
    label: 'an unbroken border chain on a Block Slitherlink clue that exceeds its remaining drawn or blank budget is forced off or on',
  },
  {
    id: 'blockMergedChain',
    tier: 'Medium',
    weight: 10,
    find: findBlockMergedChain,
    label: 'crossing out a side branch merges two adjacent borders of a Block Slitherlink clue into one corridor that exceeds its remaining budget',
  },
  {
    id: 'blockLineIn',
    tier: 'Medium',
    weight: 12,
    find: findBlockLineIn,
    label: 'a line entering a corner of a Block Slitherlink clue forces how it turns onto the block and resolves the block’s remaining borders',
  },
  {
    id: 'blockSubsetSum',
    tier: 'Medium',
    weight: 14,
    find: findBlockSubsetSum,
    label: 'only certain combinations of 2–3 undecided border lengths on a Block Slitherlink clue sum to its remaining target, forcing shared borders',
  },
  {
    id: 'blockCornerBranch',
    tier: 'Medium',
    weight: 15,
    find: findBlockCornerBranch,
    label: 'at a corner where an outside branch meets two undecided borders of a Block Slitherlink clue (2–3 open chains), the clue’s target forces that branch on or off',
  },
  {
    id: 'blockDiagTransfer',
    tier: 'Medium',
    weight: 15,
    find: findBlockDiagTransfer,
    label: 'two Block Slitherlink clues meeting diagonally at an open corner share the vertex’s degree-0/2 rule, transferring a forced corner turn or ruling out impossible border totals',
  },
  {
    id: 'blockSubsetSumDeep',
    tier: 'Hard',
    weight: 34,
    find: (P, st, o) => {
      const a = findBlockLineIn(P, st, { ...o, deep: true });
      if (a.length) return a.map((h) => ({ ...h, info: { ...h.info, subKind: 'lineIn' } }));
      const b = findBlockSubsetSum(P, st, { ...o, deep: true });
      if (b.length) return b;
      const c = findBlockCornerBranch(P, st, { ...o, deep: true });
      if (c.length) return c.map((h) => ({ ...h, info: { ...h.info, subKind: 'cornerBranch' } }));
      const d = findBlockDiagTransfer(P, st, { ...o, deep: true });
      if (d.length) return d.map((h) => ({ ...h, info: { ...h.info, subKind: 'diagTransfer' } }));
      return [];
    },
    label: 'combinatorial subset-sum over 4+ mixed-length undecided border chains on a large Block Slitherlink clue forces a border chain, line-in, corner branch, or diagonal transfer',
  },
  {
    id: 'blockTightVertex',
    tier: 'Hard',
    weight: 36,
    find: findBlockTightVertex,
    label: 'spending a tight Block Slitherlink clue’s remaining blank or drawn budget on one border forces its other borders into an immediate three-way branch or dead end',
  },
  {
    id: 'blockPair',
    tier: 'Hard',
    weight: 42,
    find: findBlockPair,
    label: 'two adjacent Block Slitherlink clues interact: saturating one tight block’s remaining blank or drawn budget would immediately break its neighbor’s count',
  },
  {
    id: 'blockCornerSplit',
    tier: 'Hard',
    weight: 44,
    find: findBlockCornerSplit,
    label: 'at a corner where an outside branch meets two undecided borders of a Block Slitherlink clue, merging or bypassing that corner would immediately break a vertex or neighboring block',
  },
  {
    id: 'blockFaceOpposite',
    tier: 'Hard',
    weight: 28,
    find: findBlockFaceOpposite,
    label: 'a Block Slitherlink clue bordering both Inside and Outside (or opposite-colored) neighbors must spend part of its loop and blank budgets on those sides, forcing its remaining borders',
  },
  {
    id: 'blockFaceAnchor',
    tier: 'Hard',
    weight: 30,
    find: findBlockFaceAnchor,
    label: 'Inside/Outside shading on a Block Slitherlink clue: putting the block on one side would violate its edge count against the board edge or shaded neighbors',
  },
];

// ------------------------------------------------------------ Explanations & chain prose

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const blockPhrase = (info) => (info.area === 1
  ? `the highlighted ${info.n}`
  : `this ${info.area}-square ${info.n}-block (${info.n} of ${info.perim} sides)`);

function explainBlockSlitherStep(P, { rule, info, targets }, { cellName, describeMarks, roles, nudgeRoles }) {
  const block = P.bsBlocks[info.blockIdx];
  const blockFaces = block ? block.faces : [info.face];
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
    case 'blockCount': {
      const text = info.mode === 'close'
        ? `${blockPhrase(info)} already has all ${plural(info.n, 'loop side')} drawn, so cross out its remaining sides: ${m}.`
        : `${blockPhrase(info)} already has all ${plural(info.perim - info.n, 'blank side')} crossed out, so its remaining sides must all be drawn: ${m}.`;
      return {
        text,
        nudge: `Count the drawn and crossed-out sides of ${blockPhrase(info)}.`,
        faces: { clue: blockFaces },
      };
    }
    case 'blockChainBound': {
      const text = info.mode === 'tooLongToDraw'
        ? `The highlighted length-${info.chainLen} border on ${blockPhrase(info)} exceeds the ${plural(info.remOn, 'loop side')} left — cross it out: ${m}.`
        : `Skipping the highlighted length-${info.chainLen} border on ${blockPhrase(info)} exceeds the ${plural(info.remOff, 'blank side')} left — draw it: ${m}.`;
      return {
        text,
        nudge: `Compare the length-${info.chainLen} unbroken border on ${blockPhrase(info)} against its remaining budget (${info.remOn} drawn, ${info.remOff} blank).`,
        faces: { clue: blockFaces },
      };
    }
    case 'blockMergedChain': {
      const pivotTxt = info.pivots?.length ? ` through ${info.pivots.map((u) => cellName(P, u)).join(', ')}` : '';
      const text = info.mode === 'tooLongToDraw'
        ? `With the side branch blocked${pivotTxt}, the two borders merge into one length-${info.chainLen} corridor on ${blockPhrase(info)} — too long for the ${plural(info.remOn, 'loop side')} left: ${m}.`
        : `With the side branch blocked${pivotTxt}, the two borders merge into one length-${info.chainLen} corridor on ${blockPhrase(info)} — too long to leave blank (${info.remOff} left): ${m}.`;
      if (info.pivots?.length) addFocus(info.pivots);
      return {
        text,
        nudge: `Follow the combined border through the highlighted corner of ${blockPhrase(info)}.`,
        faces: { clue: blockFaces },
      };
    }
    case 'blockLineIn': {
      const piv = cellName(P, info.pivot);
      let text;
      if (info.mode === 'mustTurnIn') {
        text = `The line entering corner ${piv} of ${blockPhrase(info)} cannot bypass the block — leaving both borders there blank leaves too few sides to reach ${info.remOn}: ${m}.`;
      } else if (info.mode === 'mustBypass') {
        text = `The line entering corner ${piv} of ${blockPhrase(info)} cannot turn onto either border (lengths ${info.len1} and ${info.len2}) without making ${plural(info.remOn, 'loop side')} unreachable, so it must bypass the block: ${m}.`;
      } else if (info.mode === 'forbidTurn') {
        text = `If the line entering corner ${piv} of ${blockPhrase(info)} turned onto the length-${info.forbidLen} border, the remaining borders could not sum to ${plural(info.remOn, 'loop side')} — cross it out: ${m}.`;
      } else if (info.mode === 'pickOne') {
        text = `A line enters corner ${piv} of ${blockPhrase(info)}, so it takes exactly one of the two borders meeting there (lengths ${info.len1} and ${info.len2}); only one choice lets the remaining borders sum to ${plural(info.remOn, 'loop side')}: ${m}.`;
      } else {
        text = `A line enters corner ${piv} of ${blockPhrase(info)}, so it takes exactly one of the two borders meeting there (lengths ${info.len1} and ${info.len2}); either choice forces the remaining borders to reach ${plural(info.remOn, 'loop side')}: ${m}.`;
      }
      addFocus([info.pivot]);
      return {
        text,
        nudge: `Look at the line entering corner ${piv} of ${blockPhrase(info)}.`,
        faces: { clue: blockFaces },
      };
    }
    case 'blockSubsetSumDeep':
      if (info.subKind === 'lineIn') return explainBlockSlitherStep(P, { rule: 'blockLineIn', info, targets }, { cellName, describeMarks, roles, nudgeRoles });
      if (info.subKind === 'cornerBranch') return explainBlockSlitherStep(P, { rule: 'blockCornerBranch', info, targets }, { cellName, describeMarks, roles, nudgeRoles });
      if (info.subKind === 'diagTransfer') return explainBlockSlitherStep(P, { rule: 'blockDiagTransfer', info, targets }, { cellName, describeMarks, roles, nudgeRoles });
      // falls through to blockSubsetSum explanation
    case 'blockSubsetSum': {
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
      const text = `On ${blockPhrase(info)}, the undecided borders have lengths [${list}] and must contribute ${plural(info.remOn, 'loop side')}; ${why}: ${m}.`;
      return {
        text,
        nudge: `Check which combinations of undecided border lengths [${list}] on ${blockPhrase(info)} can sum to ${info.remOn}.`,
        faces: { clue: blockFaces },
      };
    }
    case 'blockCornerBranch': {
      const piv = cellName(P, info.pivot);
      let text;
      if (info.mode === 'mustEnter' && info.area === 1 && info.len1 === 1 && info.len2 === 1 && info.remOn === 1) {
        const already = info.n === 3
          ? 'already has 2 sides drawn'
          : info.n === 2
            ? 'already has 1 side drawn and 1 crossed out'
            : `has only its 2 sides at ${piv} left`;
        text = `The highlighted ${info.n} ${already}, so it needs 1 of its 2 open sides at ${piv} and must send a segment outside ${piv}: ${m}.`;
      } else {
        text = info.mode === 'mustEnter'
          ? `At corner ${piv} of ${blockPhrase(info)}, taking both or neither of the two borders (lengths ${info.len1} and ${info.len2}) cannot reach ${plural(info.remOn, 'loop side')} — so the loop must enter through ${piv}: ${m}.`
          : `At corner ${piv} of ${blockPhrase(info)}, a line entering from outside would take exactly one of the two borders (lengths ${info.len1} and ${info.len2}), which cannot reach ${plural(info.remOn, 'loop side')} — cross out the outside branch: ${m}.`;
      }
      addFocus([info.pivot]);
      return {
        text,
        nudge: `Check whether a line can enter corner ${piv} of ${blockPhrase(info)}.`,
        faces: { clue: blockFaces },
      };
    }
    case 'blockDiagTransfer': {
      const otherBlock = P.bsBlocks[info.otherBlockIdx];
      const otherFaces = otherBlock ? otherBlock.faces : [info.otherFace];
      const piv = cellName(P, info.pivot);
      const lblA = info.areaA === 1 ? `the ${info.nA}` : `this ${info.areaA}-square ${info.nA}-block`;
      const lblB = info.areaB === 1 ? `the diagonal ${info.nB}` : `the diagonal ${info.areaB}-square ${info.nB}-block`;
      let text;
      if (info.mode === 'bothNeedOne') {
        text = `${lblA[0].toUpperCase()}${lblA.slice(1)} and ${lblB} meet diagonally at ${piv}, and neither can leave both borders there blank — since ${piv} fits at most 2 segments, each takes exactly 1 border at ${piv}: ${m}.`;
      } else if (info.mode === 'transferOne') {
        text = `${lblA[0].toUpperCase()}${lblA.slice(1)} must use exactly 1 border at corner ${piv}, sending a line straight into ${lblB} (which must also take 1 border there): ${m}.`;
      } else if (info.mode === 'forbidOne') {
        text = `${lblA[0].toUpperCase()}${lblA.slice(1)} cannot use just 1 border at corner ${piv}, so no single line can cross ${piv} into ${lblB}: ${m}.`;
      } else if (info.mode === 'forbidBoth') {
        text = `Because ${lblA} must use at least 1 border at corner ${piv}, ${lblB} cannot take both of its borders there (since ${piv} fits at most 2 segments): ${m}.`;
      } else {
        text = `At shared diagonal corner ${piv}, ${lblA} and ${lblB} must pair up to degree 0 or 2: ${m}.`;
      }
      addFocus([info.pivot]);
      return {
        text,
        nudge: `Check how the loop passes through shared diagonal corner ${piv} between ${lblA} and ${lblB}.`,
        faces: { clue: blockFaces, problem: otherFaces },
      };
    }
    case 'blockTightVertex': {
      const piv = cellName(P, info.pivot);
      const lbl = info.area === 1 ? `the ${info.n}` : `this ${info.area}-square ${info.n}-block`;
      const hyp = info.forceVal === E_ON ? 'leaving the marked border blank' : 'drawing the marked border';
      const cons = info.forceVal === E_ON
        ? `forces all of ${lbl}’s other borders onto the loop`
        : `leaves all of ${lbl}’s other borders blank`;
      const conflict = info.vertWhy === 'threeLines'
        ? `giving ${piv} three segments`
        : `trapping a line at ${piv} with no way out`;
      const text = `${hyp[0].toUpperCase()}${hyp.slice(1)} ${cons}, ${conflict}: ${m}.`;
      addFocus([info.pivot]);
      return {
        text,
        nudge: `Check corner ${piv} if ${lbl} spends its remaining ${info.forceVal === E_ON ? 'blank' : 'loop'} budget on the marked border.`,
        faces: { clue: blockFaces },
      };
    }
    case 'blockPair': {
      const otherBlock = P.bsBlocks[info.otherBlockIdx];
      const otherFaces = otherBlock ? otherBlock.faces : [info.otherFace];
      const lblA = info.areaA === 1 ? `the ${info.nA}` : `this ${info.areaA}-square ${info.nA}-block`;
      const lblB = info.areaB === 1 ? `the neighboring ${info.nB}` : `the neighboring ${info.areaB}-square ${info.nB}-block`;
      const hyp = info.forceVal === E_ON ? 'leaving the marked border blank' : 'drawing the marked border';
      const cons = info.forceVal === E_ON
        ? `forces all of ${lblA}’s other borders onto the loop`
        : `leaves all of ${lblA}’s other borders blank`;
      const breakTxt = info.whyB === 'tooManyOn'
        ? `forcing more than ${plural(info.nB, 'loop side')} on ${lblB}`
        : info.whyB === 'noSubsetSum'
          ? `leaving ${lblB} unable to sum its remaining borders to ${info.nB}`
          : `leaving ${lblB} too few open sides to reach ${info.nB}`;
      const text = `${hyp[0].toUpperCase()}${hyp.slice(1)} ${cons}, ${breakTxt}: ${m}.`;
      return {
        text,
        nudge: `Check what happens to ${lblB} if ${lblA} spends its remaining ${info.forceVal === E_ON ? 'blank' : 'loop'} budget on the marked border.`,
        faces: { clue: blockFaces, problem: otherFaces },
      };
    }
    case 'blockCornerSplit': {
      const piv = cellName(P, info.pivot);
      const lblA = info.areaA === 1 ? `the ${info.nA}` : `this ${info.areaA}-square ${info.nA}-block`;
      const otherBlock = info.otherBlockIdx !== undefined ? P.bsBlocks[info.otherBlockIdx] : null;
      const otherFaces = otherBlock ? otherBlock.faces : [];
      const lblB = otherBlock
        ? (info.areaB === 1 ? `the neighboring ${info.nB}` : `the neighboring ${info.areaB}-square ${info.nB}-block`)
        : null;
      const breakTxt = lblB
        ? (info.whyB === 'tooManyOn'
          ? `forcing more than ${plural(info.nB, 'loop side')} on ${lblB}`
          : info.whyB === 'noSubsetSum'
            ? `leaving ${lblB} unable to sum its remaining borders to ${info.nB}`
            : `leaving ${lblB} too few open sides to reach ${info.nB}`)
        : (info.vertWhy === 'threeLines'
          ? `giving ${cellName(P, info.conflictVert)} three segments`
          : `trapping a line at ${cellName(P, info.conflictVert)} with no way out`);
      let text;
      if (info.mode === 'splitMergeOff') {
        text = `Leaving the branch at ${piv} blank merges ${lblA}’s two borders there into a length-${info.combLen} corridor that must be crossed out, ${breakTxt} — so the loop must enter ${piv}: ${m}.`;
      } else if (info.mode === 'splitMergeOn') {
        text = `Leaving the branch at ${piv} blank merges ${lblA}’s two borders there into a length-${info.combLen} corridor that must be drawn, ${breakTxt} — so the loop must enter ${piv}: ${m}.`;
      } else if (info.mode === 'bypassConflict') {
        text = `Bypassing ${lblA} at corner ${piv} forces all of its other borders onto the loop, ${breakTxt} — so the line cannot bypass at ${piv}: ${m}.`;
      } else {
        text = `Turning into ${lblA} at corner ${piv} forces borders that end up ${breakTxt} — so the line must bypass at ${piv}: ${m}.`;
      }
      addFocus([info.pivot]);
      return {
        text,
        nudge: `Check whether the loop can pass through the branch at ${piv} without breaking ${lblB || `an adjacent corner`}.`,
        faces: { clue: blockFaces, ...(otherFaces.length ? { problem: otherFaces } : {}) },
      };
    }
    case 'blockFaceOpposite': {
      const lbl = blockPhrase(info);
      const sideDesc = info.anchored ? 'both Inside and Outside neighbors' : 'neighbors on opposite sides of the loop';
      let text;
      if (info.mode === 'exhaustOn') {
        text = `Inside/Outside shading: ${lbl} borders ${sideDesc}, guaranteeing at least ${plural(info.minSides, 'loop side')} there — which spends all ${plural(info.remOn, 'remaining loop side')}, so cross out its other borders: ${m}.`;
      } else if (info.mode === 'exhaustOff') {
        text = `Inside/Outside shading: ${lbl} borders ${sideDesc}, guaranteeing at least ${plural(info.minSides, 'blank side')} there — which spends all ${plural(info.remOff, 'remaining blank side')}, so draw its other borders: ${m}.`;
      } else {
        text = `Inside/Outside shading: ${lbl} borders ${sideDesc}, so either coloring forces its remaining borders: ${m}.`;
      }
      const fHi = { clue: blockFaces, anchored: info.anchored };
      if (info.anchored) {
        if (info.facesIn?.length) fHi.in = info.facesIn;
        if (info.facesOut?.length) fHi.out = info.facesOut;
      } else {
        if (info.sideAFaces?.length) fHi.in = info.sideAFaces;
        if (info.sideBFaces?.length) fHi.out = info.sideBFaces;
      }
      return {
        text,
        nudge: `Notice that ${lbl} borders ${sideDesc} — count how many loop and blank sides those borders already use.`,
        faces: fHi,
      };
    }
    case 'blockFaceAnchor': {
      const sideWord = info.side === FACE_IN ? 'Inside' : 'Outside';
      const oppWord = info.side === FACE_IN ? 'Outside' : 'Inside';
      const why = info.blockedReason === 'outTooManyOff'
        ? `being Outside would leave too many sides blank (> ${info.perim - info.n})`
        : info.blockedReason === 'outTooManyOn'
          ? `being Outside would force too many loop sides (> ${info.n})`
          : info.blockedReason === 'outNoSubsetSum'
            ? `being Outside would leave its remaining borders unable to sum to ${info.n}`
            : info.blockedReason === 'inTooManyOn'
              ? `being Inside would force too many loop sides (> ${info.n})`
              : info.blockedReason === 'inTooManyOff'
                ? `being Inside would leave too many sides blank (> ${info.perim - info.n})`
                : info.blockedReason === 'inNoSubsetSum'
                  ? `being Inside would leave its remaining borders unable to sum to ${info.n}`
                  : `its ${sideWord} color fixes its borders against known neighbors`;
      const text = info.wasKnown
        ? `${blockPhrase(info)} is ${sideWord}, which fixes its borders against known-color neighbors: ${m}.`
        : `Inside/Outside shading: on ${blockPhrase(info)}, ${why}, so it cannot be ${oppWord} — it must be ${sideWord}: ${m}.`;
      return {
        text,
        nudge: `Test whether ${blockPhrase(info)} can be Inside or Outside against the board edge and shaded neighbors.`,
        faces: { clue: blockFaces, ...(info.side === FACE_IN ? { in: blockFaces } : { out: blockFaces }) },
      };
    }
    default:
      return null;
  }
}

function describeBlockSlitherChainStep(P, s, { edgeName, joinList }) {
  if (!s.rule || !s.rule.startsWith('block') || s.rule === 'blockFaceParity') return null;
  if (!s.info || s.info.blockIdx === undefined) return null;
  const block = P.bsBlocks[s.info.blockIdx];
  const n = block ? block.n : s.info.n;
  const segs = formatChainEdgeSets(P, s.sets, edgeName, joinList);
  return `${n}-block ${segs}`;
}

// ------------------------------------------------------------ SVG Rendering (Board, Print, Doc)

/** Build SVG path for the crisp outer perimeter of a multi-square block (offset slightly inward so loop lines stay clear). */
function blockOutlinePath(block, fc, ox, oy, S) {
  let d = '';
  const fset = block.faceSet;
  for (let i = 0; i < block.faces.length; i++) {
    const f = block.faces[i];
    const r = (f / fc) | 0, c = f % fc;
    const x0 = ox + c * S, y0 = oy + r * S;
    if (r === 0 || !fset.has((r - 1) * fc + c)) d += `M${x0} ${y0}H${x0 + S}`;
    if (!fset.has((r + 1) * fc + c)) d += `M${x0} ${y0 + S}H${x0 + S}`;
    if (c === 0 || !fset.has(r * fc + (c - 1))) d += `M${x0} ${y0}V${y0 + S}`;
    if (c + 1 >= fc || !fset.has(r * fc + (c + 1))) d += `M${x0 + S} ${y0}V${y0 + S}`;
  }
  return d;
}

function renderBlockSlitherBoard(P, { S, vx, vy, states, show }) {
  const fc = P.cols - 1;
  const ox = vx(0), oy = vy(0);
  let g = '';
  const blanks = P.bsBlanks || [];
  for (let i = 0; i < blanks.length; i++) {
    const tile = blanks[i];
    for (let k = 0; k < tile.faces.length; k++) {
      const f = tile.faces[k];
      const r = (f / fc) | 0, c = f % fc;
      g += `<rect class="bs-block-fill" x="${ox + c * S}" y="${oy + r * S}" width="${S}" height="${S}"/>`;
    }
    const outD = blockOutlinePath(tile, fc, ox, oy, S);
    g += `<path class="bs-block-border" d="${outD}"/>`;
  }
  for (let b = 0; b < P.bsBlocks.length; b++) {
    const block = P.bsBlocks[b];
    const st = states[b];
    const isBad = st === 'bad' && show.has(`bs${b}`);
    const isDone = st === 'done';
    if (block.area > 1) {
      const fillCls = isBad ? 'bs-block-fill bad' : isDone ? 'bs-block-fill done' : 'bs-block-fill';
      for (let i = 0; i < block.faces.length; i++) {
        const f = block.faces[i];
        const r = (f / fc) | 0, c = f % fc;
        g += `<rect class="${fillCls}" x="${ox + c * S}" y="${oy + r * S}" width="${S}" height="${S}"/>`;
      }
      const outD = blockOutlinePath(block, fc, ox, oy, S);
      const bdrCls = isBad ? 'bs-block-border bad' : isDone ? 'bs-block-border done' : 'bs-block-border';
      g += `<path class="${bdrCls}" d="${outD}"/>`;
    }
    const tx = ox + block.lx * S;
    const ty = oy + block.ly * S;
    const numCls = isBad ? 'bs-num bad' : isDone ? 'bs-num done' : 'bs-num';
    const fs = (block.isRect && block.area >= 9) ? S * 0.86
      : (!block.isRect && block.n >= 10) ? S * 0.45
      : block.area > 1 ? S * 0.56 : S * 0.52;
    g += `<text class="${numCls}" x="${tx}" y="${ty}" font-size="${fs}">${block.n}</text>`;
  }
  return g;
}

function renderBlockSlitherPrint(P) {
  const fc = P.cols - 1;
  let g = '';
  const blanks = P.bsBlanks || [];
  for (let i = 0; i < blanks.length; i++) {
    const tile = blanks[i];
    for (let k = 0; k < tile.faces.length; k++) {
      const f = tile.faces[k];
      const r = (f / fc) | 0, c = f % fc;
      g += `<rect class="bs-print-fill" x="${c}" y="${r}" width="1" height="1" fill="#f3f4f6"/>`;
    }
    const outD = blockOutlinePath(tile, fc, 0, 0, 1);
    g += `<path class="bs-print-border" d="${outD}" fill="none" stroke="#666" stroke-width="0.055" stroke-dasharray="0.14 0.10"/>`;
  }
  for (let b = 0; b < P.bsBlocks.length; b++) {
    const block = P.bsBlocks[b];
    if (block.area > 1) {
      for (let i = 0; i < block.faces.length; i++) {
        const f = block.faces[i];
        const r = (f / fc) | 0, c = f % fc;
        g += `<rect class="bs-print-fill" x="${c}" y="${r}" width="1" height="1" fill="#f3f4f6"/>`;
      }
      const outD = blockOutlinePath(block, fc, 0, 0, 1);
      g += `<path class="bs-print-border" d="${outD}" fill="none" stroke="#666" stroke-width="0.055" stroke-dasharray="0.14 0.10"/>`;
    }
    const pFs = (block.isRect && block.area >= 9) ? 0.88
      : (!block.isRect && block.n >= 10) ? 0.46
      : block.area > 1 ? 0.58 : 0.52;
    g += `<text class="bs-print-num" x="${block.lx}" y="${block.ly}" font-size="${pFs}" font-weight="700" text-anchor="middle" dominant-baseline="central" fill="#111">${block.n}</text>`;
  }
  return g;
}

function renderBlockSlitherDoc(P, { S, vx, vy }) {
  const fc = P.cols - 1;
  const ox = vx(0), oy = vy(0);
  let g = '';
  const blanks = P.bsBlanks || [];
  for (let i = 0; i < blanks.length; i++) {
    const tile = blanks[i];
    for (let k = 0; k < tile.faces.length; k++) {
      const f = tile.faces[k];
      const r = (f / fc) | 0, c = f % fc;
      g += `<rect x="${ox + c * S}" y="${oy + r * S}" width="${S}" height="${S}" fill="#e2e8f0" fill-opacity="0.45"/>`;
    }
    const outD = blockOutlinePath(tile, fc, ox, oy, S);
    g += `<path d="${outD}" fill="none" stroke="#64748b" stroke-width="1.6" stroke-dasharray="4 3"/>`;
  }
  for (let b = 0; b < P.bsBlocks.length; b++) {
    const block = P.bsBlocks[b];
    if (block.area > 1) {
      for (let i = 0; i < block.faces.length; i++) {
        const f = block.faces[i];
        const r = (f / fc) | 0, c = f % fc;
        g += `<rect x="${ox + c * S}" y="${oy + r * S}" width="${S}" height="${S}" fill="#e2e8f0" fill-opacity="0.45"/>`;
      }
      const outD = blockOutlinePath(block, fc, ox, oy, S);
      g += `<path d="${outD}" fill="none" stroke="#64748b" stroke-width="1.6" stroke-dasharray="4 3"/>`;
    }
    const fs = (block.isRect && block.area >= 9) ? S * 0.86
      : (!block.isRect && block.n >= 10) ? S * 0.45
      : block.area > 1 ? S * 0.56 : S * 0.52;
    g += `<text x="${ox + block.lx * S}" y="${oy + block.ly * S}" font-size="${fs}" font-weight="700" text-anchor="middle" dominant-baseline="central" fill="#111827">${block.n}</text>`;
  }
  return g;
}

// ------------------------------------------------------------ Variant descriptor

export const blockSlitherVariant = {
  id: 'blockslither',
  name: 'Block Slitherlink',
  field: 'blocks',
  hashOrd: (a, p) => {
    const fc = p.cols - 1;
    const f0 = a.cells?.length ? a.cells[0][0] * fc + a.cells[0][1] : (a.faces?.[0] ?? (a.r * fc + a.c));
    return f0 * 100 + (Number.isInteger(a.n) && a.n >= 0 ? a.n : 99);
  },
  ruleFlag: 'blockSlitherOnly',
  closeInfoKey: 'blockIdx',
  active: (P) => Boolean(P && P.hasBlockSlither),
  compile: compileBlockSlither,
  serialize: serializeBlockSlither,
  parseToken: parseBlockSlitherToken,
  symmetry: symmetryBlockSlither,
  rotateCW: rotateBlockSlitherCW,
  isSatisfied: isBlockSlitherSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedBlockSlitherOnClose,
  clueStates: blockSlitherStates,
  autoX: autoXBlockSlither,
  rules: BLOCK_SLITHER_RULES,
  explain: explainBlockSlitherStep,
  describeParityLink(P, reason, dst, col) {
    if (!reason || !reason.kind || !reason.kind.startsWith('bs')) return null;
    const lbl = reason.area === 1 ? `the ${reason.n}` : `this ${reason.area}-square ${reason.n}-block`;
    if (reason.kind === 'bsMod2') {
      const parWord = (reason.n & 1) ? 'odd' : 'even';
      const sideLabel = (col === 'Inside' || col === 'Outside') ? 'Inside' : 'Side A';
      return `around ${lbl} (${parWord}), the even-perimeter parity law keeps its ${sideLabel}-border count ${parWord}, so ${dst} must be ${col}`;
    }
    if (reason.kind === 'bsCompForce') {
      return `on ${lbl}, the opposite color would violate its border count, so ${dst} must be ${col}`;
    }
    if (reason.kind === 'bsOppPair') {
      return `${lbl} already spends its remaining ${reason.mode === 'done' ? 'loop' : 'blank'} budget on opposite-colored neighbors, so ${dst} must be ${col}`;
    }
    if (reason.kind === 'bsCount') {
      return `${lbl} already has all ${reason.mode === 'done' ? `${reason.n} loop sides` : `${reason.perim - reason.n} blank sides`}, so ${dst} must be ${col}`;
    }
    return null;
  },
  describeChainStep: describeBlockSlitherChainStep,
  describeCloseTarget(P, info) {
    const bIdx = info.blockIdx;
    if (bIdx === undefined || bIdx < 0) return null;
    const block = P.bsBlocks[bIdx];
    if (!block) return null;
    return {
      label: block.area === 1 ? `the ${block.n} square` : `the ${block.area}-square ${block.n}-block`,
      shortLabel: block.area === 1 ? `a ${block.n}` : `a ${block.n}-block`,
      faces: { clue: block.faces },
    };
  },
  describeBroke(P, broke) {
    if (broke.kind !== 'blockslither') return null;
    const block = P.bsBlocks[broke.blockIdx];
    const lbl = broke.area === 1 ? `this ${broke.n}` : `this ${broke.area}-square ${broke.n}-block`;
    const text = broke.why === 'tooManyOn'
      ? `${lbl} gets more than ${plural(broke.n, 'loop side')}`
      : broke.why === 'tooManyOff'
        ? `${lbl} gets too few loop sides (needs ${broke.n})`
        : `${lbl} can no longer reach ${plural(broke.n, 'loop side')}`;
    return { text, cells: [], area: [], faces: block ? { problem: block.faces } : null };
  },
  preservesSymmetry(P, def) {
    const fr = P.rows - 1, fc = P.cols - 1;
    const blockAt = P.bsBlockAt;
    const blocks = P.bsBlocks;
    const mapped = new Int16Array(blocks.length).fill(-1);
    for (let r = 0; r < fr; r++) {
      for (let c = 0; c < fc; c++) {
        const f = r * fc + c;
        const [r2, c2] = def.map(r, c, fr, fc);
        const f2 = r2 * fc + c2;
        const b1 = blockAt[f], b2 = blockAt[f2];
        if ((b1 >= 0) !== (b2 >= 0)) return false;
        if (b1 >= 0) {
          if (blocks[b1].n !== blocks[b2].n) return false;
          if (mapped[b1] < 0) mapped[b1] = b2;
          else if (mapped[b1] !== b2) return false;
        }
      }
    }
    return true;
  },
  docSection: {
    id: 'variant-blockslither',
    title: 'Block Slitherlink',
    icon: '🧩',
    summaryMd: 'Slitherlink with **merged polyomino blocks** (`2×1`, `2×2`, `L`-shapes, `1×3`, etc.). The loop cannot cut through a merged block; each number counts how many unit border segments around that block belong to the loop.',
    summaryHtml: 'Slitherlink with <b>merged polyomino blocks</b> (<code>2×1</code>, <code>2×2</code>, <code>L</code>-shapes, <code>1×3</code>, etc.). The loop cannot cut through a merged block; each number counts how many unit border segments around that block belong to the loop.',
  },
  badKeyPrefix: 'bs',
  renderLayer: 'face',
  renderBoard: renderBlockSlitherBoard,
  renderPrint: renderBlockSlitherPrint,
  renderDoc: renderBlockSlitherDoc,
  printLegend(puzzles, icon) {
    if (!puzzles.some((p) => p && (p.hasBlockSlither || p.blocks?.length))) return null;
    return {
      id: 'blockslither',
      cardId: 'help-card-blockslither',
      icon: icon('<rect x="1.5" y="4" width="13" height="8" fill="#f3f4f6" stroke="#666" stroke-width="1.1" stroke-dasharray="2.2 1.4"/><text x="8" y="8.4" font-size="7.5" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">5</text>'),
      text: 'Loop edges around each merged block (never cutting through)',
    };
  },
  auditLabel: 'Block Slitherlink',
  auditSeed: 223,
  stateKey: 'bsState',
  helpCardId: 'help-card-blockslither',
  helpClause: 'draw a loop around merged polyomino blocks (never through them) matching each block’s border count',
  guideAnchor: '#variant-blockslither',
  hasHintClue: (P, rule, roles) => Boolean(P && P.hasBlockSlither && (rule.startsWith('block') || (roles && roles.clue && roles.clue.length))),
  hintClueLabel: 'the block',
};
