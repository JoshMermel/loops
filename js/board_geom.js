// Pure SVG board geometry, void-outline path tracing, and lattice hit-testing (no DOM).
import { isPlainVoidCell, hasPlainVoids as hasPlainVoidsOf } from './constants.js';

export const CELL_SIZE = 44;
export const PAD = 24;   // breathing room around outer intersections for circles, rings, and highlights
export const LABEL = 16;

const S = CELL_SIZE;
const EDGE_TOL = 0.26;   // perpendicular hit tolerance around a grid track for taps/hover (fraction of S)
const END_DEAD = 0.13;   // neutral vertex pivot for taps/hover (leaves 74% of each segment clickable)

/**
 * Trace the exact orthogonal outline of a union of grid tiles as one SVG path (`fill-rule="evenodd"`).
 * `hasTile(r, c)` returns truthy for tiles in `0 <= r < rows, 0 <= c < cols`.
 * Tile `(r, c)` occupies `[ox + c*cw, ox + (c+1)*cw] × [oy + r*ch, oy + (r+1)*ch]`.
 * Handles arbitrary cutouts, interior holes, and diagonal corner touches without self-intersection.
 */
export function tilesOutlinePath(rows, cols, hasTile, ox, oy, cw, ch, radius = 0) {
  const V = cols + 1;
  const out = new Map();
  const addSeg = (vr, vc, dir) => {
    const k = vr * V + vc;
    let list = out.get(k);
    if (!list) { list = []; out.set(k, list); }
    list.push({ dir, used: false });
  };
  const DR_S = [-1, 0, 1, 0], DC_S = [0, 1, 0, -1];
  const inside = (r, c) => r >= 0 && c >= 0 && r < rows && c < cols && !!hasTile(r, c);

  // Keep the 1-region on the RIGHT of each directed boundary edge (CW outer contours, CCW holes)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!inside(r, c)) continue;
      if (!inside(r - 1, c)) addSeg(r, c, 1);           // top: E
      if (!inside(r, c + 1)) addSeg(r, c + 1, 2);       // right: S
      if (!inside(r + 1, c)) addSeg(r + 1, c + 1, 3);   // bottom: W
      if (!inside(r, c - 1)) addSeg(r + 1, c, 0);       // left: N
    }
  }

  const fmt = (n) => (Math.round(n * 100) / 100);
  const parts = [];

  for (const [startK, list] of out) {
    for (const seg of list) {
      if (seg.used) continue;
      const pts = [];
      let vr = (startK / V) | 0, vc = startK % V;
      let cur = seg;
      while (cur && !cur.used) {
        cur.used = true;
        pts.push([vr, vc, cur.dir]);
        const dir = cur.dir;
        vr += DR_S[dir];
        vc += DC_S[dir];
        const nxtList = out.get(vr * V + vc);
        if (!nxtList) break;
        // Prefer tight right turn at diagonal touches so corner-touching tiles stay non-crossing
        const pref = [(dir + 1) & 3, dir, (dir + 3) & 3];
        let picked = null;
        for (const pd of pref) {
          picked = nxtList.find((s) => !s.used && s.dir === pd);
          if (picked) break;
        }
        cur = picked;
      }
      if (pts.length < 4) continue;

      // Collapse collinear edges into corner vertices
      const corners = [];
      for (let i = 0; i < pts.length; i++) {
        const prev = pts[(i - 1 + pts.length) % pts.length];
        if (prev[2] !== pts[i][2]) {
          corners.push([ox + pts[i][1] * cw, oy + pts[i][0] * ch]);
        }
      }
      const m = corners.length;
      if (m < 4) continue;

      if (radius <= 0) {
        let d = `M${fmt(corners[0][0])} ${fmt(corners[0][1])}`;
        for (let i = 1; i < m; i++) d += `L${fmt(corners[i][0])} ${fmt(corners[i][1])}`;
        parts.push(d + 'Z');
      } else {
        let d = '';
        for (let i = 0; i < m; i++) {
          const p0 = corners[(i - 1 + m) % m];
          const p1 = corners[i];
          const p2 = corners[(i + 1) % m];
          const dx1 = p1[0] - p0[0], dy1 = p1[1] - p0[1];
          const dx2 = p2[0] - p1[0], dy2 = p2[1] - p1[1];
          const l1 = Math.hypot(dx1, dy1), l2 = Math.hypot(dx2, dy2);
          const r = Math.min(radius, l1 * 0.45, l2 * 0.45);
          const ax = p1[0] - (dx1 / l1) * r, ay = p1[1] - (dy1 / l1) * r;
          const bx = p1[0] + (dx2 / l2) * r, by = p1[1] + (dy2 / l2) * r;
          d += (i === 0 ? `M${fmt(ax)} ${fmt(ay)}` : `L${fmt(ax)} ${fmt(ay)}`);
          d += `Q${fmt(p1[0])} ${fmt(p1[1])} ${fmt(bx)} ${fmt(by)}`;
        }
        parts.push(d + 'Z');
      }
    }
  }
  return parts.join('');
}

/**
 * Return a `Uint8Array(P.N)` marking every interior plain void (plain Swiss-cheese void not
 * 4-connected to the outer grid border). Matches the exact interior holes of `tilesOutlinePath(!isPlainVoid)`.
 */
export function interiorPlainVoids(P) {
  const { rows, cols, N } = P;
  const out = new Uint8Array(N);
  if (!P.voids || !P.voids.length) return out;
  const isPlain = new Uint8Array(N);
  for (let u = 0; u < N; u++) {
    if (isPlainVoidCell(P, u)) isPlain[u] = 1;
  }
  const ext = new Uint8Array(N);
  const q = new Int32Array(N);
  let qh = 0, qt = 0;
  const push = (u) => {
    if (!isPlain[u] || ext[u]) return;
    ext[u] = 1;
    q[qt++] = u;
  };
  for (let c = 0; c < cols; c++) { push(c); push((rows - 1) * cols + c); }
  for (let r = 0; r < rows; r++) { push(r * cols); push(r * cols + cols - 1); }
  while (qh < qt) {
    const u = q[qh++];
    const r = (u / cols) | 0, c = u - r * cols;
    if (r > 0) push(u - cols);
    if (r + 1 < rows) push(u + cols);
    if (c > 0) push(u - 1);
    if (c + 1 < cols) push(u + 1);
  }
  for (let u = 0; u < N; u++) if (isPlain[u] && !ext[u]) out[u] = 1;
  return out;
}

/** Return cached SVG paths for a shaped puzzle's board silhouette, void cutouts, and unified interior holes. */
export function getShapePaths(P) {
  if (!P.hasVoids) return null;
  if (P._shapePaths) return P._shapePaths;
  const { rows, cols, holeList } = P;
  const fr = rows - 1, fc = cols - 1;
  const ox = PAD - S / 2;
  const oy = PAD - S / 2;
  const hasPlainVoids = hasPlainVoidsOf(P);
  const boardPath = hasPlainVoids
    ? tilesOutlinePath(rows, cols, (r, c) => !isPlainVoidCell(P, r * cols + c), ox, oy, S, S, 8)
    : '';
  // Interior plain-void cutouts (exact 4-connected interior holes matching boardPath) for crisp inner framing
  const interiorVoid = hasPlainVoids ? interiorPlainVoids(P) : null;
  // Exact un-shifted inner cutout path (matches the hole in boardPath) for subtle hatch overlay
  const voidHatchPath = interiorVoid
    ? tilesOutlinePath(rows, cols, (r, c) => interiorVoid[r * cols + c], ox, oy, S, S, 6)
    : '';
  const holePaths = [];
  const holeInsetPaths = [];
  const inH = new Uint8Array(fr * fc);
  for (const grp of holeList || []) {
    inH.fill(0);
    for (const f of grp) inH[f] = 1;
    const hasTile = (r, c) => inH[r * fc + c];
    holePaths.push(tilesOutlinePath(fr, fc, hasTile, PAD, PAD, S, S, 0));
    holeInsetPaths.push(tilesOutlinePath(fr, fc, hasTile, PAD, PAD, S, S, 4));
  }
  P._shapePaths = { boardPath, voidHatchPath, holePaths, holeInsetPaths };
  return P._shapePaths;
}

/**
 * Pure hit-testing in lattice coordinates where intersection (r, c) is at (c*S, r*S).
 * Returns:
 *   - { kind: 'edge', edge, cell } when near an active track midpoint
 *   - { kind: 'face', face, cell, edge: -1 } when inside a dual square or anywhere inside an interior cutout hole
 *   - { kind: 'cell', cell, edge: -1 } when near an active intersection vertex (or outer margin)
 *   - null outside the board or inside an exterior cutout.
 */
/** Test whether unit-space point (px, py) lies inside convex dual face `f` (with optional inset fraction toward centroid). */
export function pointInFace(P, f, px, py, inset = 0) {
  const fSz = P.faceSize[f];
  const fBase = f * P.maxFaceSize;
  const cx = P.fx[f], cy = P.fy[f];
  const scale = inset > 0 ? 1 - inset : 1;
  let sign = 0;
  for (let k = 0; k < fSz; k++) {
    const a = P.faceVerts[fBase + k];
    const b = P.faceVerts[fBase + ((k + 1) % fSz)];
    const ax = cx + (P.vx[a] - cx) * scale, ay = cy + (P.vy[a] - cy) * scale;
    const bx = cx + (P.vx[b] - cx) * scale, by = cy + (P.vy[b] - cy) * scale;
    const cross = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
    if (Math.abs(cross) < 1e-9) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return sign !== 0;
}

/** Find the dual face containing unit-space point (px, py), or -1 if outside all faces. */
export function findFaceAt(P, px, py, inset = 0) {
  let best = -1, bestD2 = Infinity;
  for (let f = 0; f < P.numFaces; f++) {
    const dx = px - P.fx[f], dy = py - P.fy[f];
    const d2 = dx * dx + dy * dy;
    if (d2 > 1.5) continue;
    if (pointInFace(P, f, px, py, inset) && d2 < bestD2) {
      bestD2 = d2;
      best = f;
    }
  }
  return best;
}

function hitTestGeneral(P, gx, gy) {
  const px = gx / S, py = gy / S;
  const bound = 0.52;
  if (px < -bound || py < -bound || px > P.bounds.w + bound || py > P.bounds.h + bound) return null;

  let bestCell = -1, bestCellD2 = Infinity;
  for (let i = 0; i < P.N; i++) {
    const dx = px - P.vx[i], dy = py - P.vy[i];
    const d2 = dx * dx + dy * dy;
    if (d2 < bestCellD2) { bestCellD2 = d2; bestCell = i; }
  }
  const cellIsVoid = P.hasVoids && P.isVoid[bestCell];

  let bestEdge = -1, bestEdgeDist = EDGE_TOL;
  for (let x = 0; x < P.numEdges; x++) {
    const a = P.edgeA[x];
    if (a < 0) continue;
    const b = P.edgeB[x];
    const ax = P.vx[a], ay = P.vy[a], ux = P.vx[b] - ax, uy = P.vy[b] - ay;
    const len2 = ux * ux + uy * uy;
    if (len2 < 1e-9) continue;
    const t = ((px - ax) * ux + (py - ay) * uy) / len2;
    if (t <= END_DEAD || t >= 1 - END_DEAD) continue;
    const dist = Math.hypot(px - (ax + t * ux), py - (ay + t * uy));
    if (dist < bestEdgeDist) {
      bestEdgeDist = dist;
      bestEdge = x;
    }
  }
  if (bestEdge >= 0) return { kind: 'edge', edge: bestEdge, cell: cellIsVoid ? P.edgeA[bestEdge] : bestCell };

  const rawF = findFaceAt(P, px, py, 0);
  if (rawF >= 0 && (!P.hasVoids || !P.faceExterior[rawF])) {
    const isHole = P.hasVoids && P.faceHoleId[rawF] >= 0;
    if (isHole) {
      if (cellIsVoid || Math.sqrt(bestCellD2) >= EDGE_TOL) {
        return { kind: 'face', face: P.faceRep[rawF], cell: -1, edge: -1 };
      }
    } else if (Math.sqrt(bestCellD2) >= EDGE_TOL && pointInFace(P, rawF, px, py, EDGE_TOL * 0.8)) {
      return { kind: 'face', face: rawF, cell: bestCell, edge: -1 };
    }
  }

  if (cellIsVoid) {
    for (let f = 0; f < P.numFaces; f++) {
      if (!P.faceHoleId || P.faceHoleId[f] < 0) continue;
      const fBase = f * P.maxFaceSize;
      for (let k = 0; k < P.faceSize[f]; k++) {
        if (P.faceVerts[fBase + k] === bestCell) return { kind: 'face', face: P.faceRep[f], cell: -1, edge: -1 };
      }
    }
    return null;
  }

  return { kind: 'cell', cell: bestCell, edge: -1 };
}

export function hitTestCoords(P, gx, gy) {
  if (!P) return null;
  if (P.grid && P.grid !== 'square') return hitTestGeneral(P, gx, gy);
  const maxX = (P.cols - 1) * S, maxY = (P.rows - 1) * S;
  const bound = S * 0.52;
  if (gx < -bound || gy < -bound || gx > maxX + bound || gy > maxY + bound) return null;

  const nc = Math.max(0, Math.min(P.cols - 1, Math.round(gx / S)));
  const nr = Math.max(0, Math.min(P.rows - 1, Math.round(gy / S)));
  const cell = nr * P.cols + nc;
  const cellIsVoid = P.hasVoids && P.isVoid[cell];

  let bestEdge = -1, bestDist = EDGE_TOL * S;

  // Check nearest active horizontal track: row nr, between col fc and fc+1
  const fc = Math.floor(gx / S);
  if (fc >= 0 && fc + 1 < P.cols) {
    const cand = 2 * (nr * P.cols + fc);
    if (P.edgeA[cand] >= 0) {
      const t = gx / S - fc;
      const dist = Math.abs(gy - nr * S);
      if (t > END_DEAD && t < 1 - END_DEAD && dist < bestDist) {
        bestDist = dist;
        bestEdge = cand;
      }
    }
  }

  // Check nearest active vertical track: col nc, between row fr and fr+1
  const fr = Math.floor(gy / S);
  if (fr >= 0 && fr + 1 < P.rows) {
    const cand = 2 * (fr * P.cols + nc) + 1;
    if (P.edgeA[cand] >= 0) {
      const t = gy / S - fr;
      const dist = Math.abs(gx - nc * S);
      if (t > END_DEAD && t < 1 - END_DEAD && dist < bestDist) {
        bestDist = dist;
        bestEdge = cand;
      }
    }
  }

  if (bestEdge >= 0) return { kind: 'edge', edge: bestEdge, cell: cellIsVoid ? P.edgeA[bestEdge] : cell };

  const fCols = P.cols - 1;
  // Inside a dual square: either a normal square center or anywhere in an interior cutout hole (one big click target)
  if (fr >= 0 && fr + 1 < P.rows && fc >= 0 && fc + 1 < P.cols) {
    const rawF = fr * fCols + fc;
    if (!P.hasVoids || !P.faceExterior[rawF]) {
      const isHole = P.hasVoids && P.faceHoleId[rawF] >= 0;
      if (isHole) {
        // Keep a small active-vertex pivot around rim intersections so drags & gray-circle taps still work on the rim
        if (cellIsVoid || Math.hypot(gx - nc * S, gy - nr * S) >= EDGE_TOL * S) {
          return { kind: 'face', face: P.faceRep[rawF], cell: -1, edge: -1 };
        }
      } else {
        const fx = gx / S - fc, fy = gy / S - fr;
        if (fx >= EDGE_TOL && fx <= 1 - EDGE_TOL && fy >= EDGE_TOL && fy <= 1 - EDGE_TOL) {
          return { kind: 'face', face: rawF, cell, edge: -1 };
        }
      }
    }
  }

  if (cellIsVoid) {
    // Directly on top of a void intersection: if it belongs to an interior hole, hit that hole; else exterior cutout -> null
    for (const [dr, dc] of [[-1, -1], [-1, 0], [0, -1], [0, 0]]) {
      const r2 = nr + dr, c2 = nc + dc;
      if (r2 < 0 || c2 < 0 || r2 >= P.rows - 1 || c2 >= fCols) continue;
      const f = r2 * fCols + c2;
      if (P.faceHoleId[f] >= 0) return { kind: 'face', face: P.faceRep[f], cell: -1, edge: -1 };
    }
    return null;
  }

  return { kind: 'cell', cell, edge: -1 };
}
