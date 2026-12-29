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
  E_UNKNOWN, E_ON, E_OFF, DR, DC,
} from '../constants.js';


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

/**
 * Group undecided edges of a block into effective atomic groups (all-ON or all-OFF together).
 * Static degree-2 chains that lie wholly on the block's perimeter are grouped first; when
 * `mergeOpenCorners` is true, two groups meeting at a vertex whose ONLY undecided edges are
 * those two (all external incident edges E_OFF, zero E_ON) merge into one combined group.
 */
export function analyzeBlock(P, e, block, { mergeOpenCorners = false } = {}) {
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
export function subsetSumHas(lens, target, skipIdx = -1) {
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
export function buildOtherMask(groups, maxTarget, skip1 = -1, skip2 = -1, skip3 = -1) {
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

export function maskHas(mask, bit) {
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
    out[b] = (block.needOn > 0 && on === block.needOn) ? 'done' : 'ok';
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
    summaryMd: 'Slitherlink on **merged polyomino tiles** (Jigsaw, Pentominoes, and Monoliths). The loop cannot cut through a merged tile; each numbered tile counts how many unit border segments around it belong to the loop, while blank tiles have no edge-count rule.',
    summaryHtml: 'Slitherlink on <b>merged polyomino tiles</b> (Jigsaw, Pentominoes, and Monoliths). The loop cannot cut through a merged tile; each numbered tile counts how many unit border segments around it belong to the loop, while blank tiles have no edge-count rule.',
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
