// Planar grid topology builders for 'square', 'hex', and 'tri' single-loop boards (pure, no DOM).
import { DR, DC } from './constants.js';

const SQRT3 = Math.sqrt(3);
const TRI_H = SQRT3 / 2;

export const GRID_TYPES = ['square', 'hex', 'tri'];

/**
 * Build a unified planar graph + embedding topology for a grid.
 *
 * Returned fields:
 *   grid, rows, cols, N, deg, numEdges, numFaces, maxFaceSize,
 *   vx, vy, bounds: { minX, minY, maxX, maxY, w, h },
 *   edgeA, edgeB, nb, ed, step2, ed2, oppDir,
 *   bipartite, vParity, minLoopLen,
 *   fx, fy, faceSize, faceVerts, faceEdges, edgeFaceA, edgeFaceB
 */
export function buildTopology(grid, rows, cols, isVoid = null) {
  if (grid === 'hex') return buildHexTopology(rows, cols, isVoid);
  if (grid === 'tri') return buildTriTopology(rows, cols, isVoid);
  if (grid && grid !== 'square') throw new Error(`unknown grid type "${grid}"`);
  return buildSquareTopology(rows, cols, isVoid);
}

function buildSquareTopology(rows, cols, isVoid) {
  const N = rows * cols;
  const deg = 4;
  const numEdges = 2 * N;
  const vx = new Float64Array(N);
  const vy = new Float64Array(N);
  const vParity = new Uint8Array(N);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      vx[i] = c;
      vy[i] = r;
      vParity[i] = (r + c) & 1;
    }
  }
  const edgeA = new Int16Array(numEdges).fill(-1);
  const edgeB = new Int16Array(numEdges).fill(-1);
  const nb = new Int16Array(N * deg).fill(-1);
  const ed = new Int16Array(N * deg).fill(-1);
  for (let i = 0; i < N; i++) {
    if (isVoid && isVoid[i]) continue;
    const r = (i / cols) | 0, c = i % cols;
    for (let d = 0; d < 4; d++) {
      const nr = r + DR[d], nc = c + DC[d];
      if (nr < 0 || nc < 0 || nr >= rows || nc >= cols) continue;
      const j = nr * cols + nc;
      if (isVoid && isVoid[j]) continue;
      const x = d === 1 ? 2 * i : d === 2 ? 2 * i + 1 : d === 3 ? 2 * j : 2 * j + 1;
      if (edgeA[x] < 0) { edgeA[x] = Math.min(i, j); edgeB[x] = Math.max(i, j); }
      nb[i * 4 + d] = j;
      ed[i * 4 + d] = x;
    }
  }

  const step2 = new Int16Array(N * deg).fill(-1);
  const ed2 = new Int16Array(N * deg).fill(-1);
  for (let i = 0; i < N; i++) {
    if (isVoid && isVoid[i]) continue;
    for (let d = 0; d < 4; d++) {
      const j = nb[i * 4 + d];
      if (j < 0) continue;
      const j2 = nb[j * 4 + d];
      if (j2 >= 0) {
        step2[i * 4 + d] = j2;
        ed2[i * 4 + d] = ed[j * 4 + d];
      }
    }
  }

  const fr = Math.max(0, rows - 1), fc = Math.max(0, cols - 1);
  const numFaces = fr * fc;
  const maxFaceSize = 4;
  const fx = new Float64Array(numFaces);
  const fy = new Float64Array(numFaces);
  const faceSize = new Uint8Array(numFaces).fill(4);
  const faceVerts = new Int32Array(numFaces * 4);
  const faceEdges = new Int32Array(numFaces * 4);
  for (let r = 0; r < fr; r++) {
    for (let c = 0; c < fc; c++) {
      const f = r * fc + c;
      fx[f] = c + 0.5;
      fy[f] = r + 0.5;
      const tl = r * cols + c, tr = tl + 1, bl = (r + 1) * cols + c, br = bl + 1;
      faceVerts[f * 4 + 0] = tl;
      faceVerts[f * 4 + 1] = tr;
      faceVerts[f * 4 + 2] = br;
      faceVerts[f * 4 + 3] = bl;
      faceEdges[f * 4 + 0] = 2 * tl;       // top
      faceEdges[f * 4 + 1] = 2 * tr + 1;   // right
      faceEdges[f * 4 + 2] = 2 * bl;       // bottom
      faceEdges[f * 4 + 3] = 2 * tl + 1;   // left
    }
  }

  const edgeFaceA = new Int32Array(numEdges).fill(-1);
  const edgeFaceB = new Int32Array(numEdges).fill(-1);
  for (let x = 0; x < numEdges; x++) {
    const cell = x >> 1;
    const r = (cell / cols) | 0, c = cell % cols;
    if ((x & 1) === 0) {
      edgeFaceA[x] = r > 0 && c < fc ? (r - 1) * fc + c : -1;
      edgeFaceB[x] = r < fr && c < fc ? r * fc + c : -1;
    } else {
      edgeFaceA[x] = r < fr && c > 0 ? r * fc + (c - 1) : -1;
      edgeFaceB[x] = r < fr && c < fc ? r * fc + c : -1;
    }
  }

  return {
    grid: 'square',
    rows,
    cols,
    N,
    deg,
    numEdges,
    numFaces,
    maxFaceSize,
    vx,
    vy,
    bounds: { minX: 0, minY: 0, maxX: cols - 1, maxY: rows - 1, w: cols - 1, h: rows - 1 },
    edgeA,
    edgeB,
    nb,
    ed,
    step2,
    ed2,
    oppDir: new Int8Array([2, 3, 0, 1]),
    bipartite: true,
    vParity,
    minLoopLen: 4,
    fx,
    fy,
    faceSize,
    faceVerts,
    faceEdges,
    edgeFaceA,
    edgeFaceB,
  };
}

function buildHexTopology(rows, cols, isVoid) {
  // rows x cols pointy-top hexagonal faces, unit edge length = 1.
  const numFaces = rows * cols;
  const maxFaceSize = 6;
  const deg = 3;

  const vertMap = new Map();
  const rawVerts = [];
  const rawFaceVerts = new Int32Array(numFaces * 6);
  const rawFx = new Float64Array(numFaces);
  const rawFy = new Float64Array(numFaces);

  const getVert = (x, y) => {
    const kx = Math.round(x * 10000);
    const ky = Math.round(y * 10000);
    const key = `${kx},${ky}`;
    let id = vertMap.get(key);
    if (id === undefined) {
      id = rawVerts.length;
      vertMap.set(key, id);
      rawVerts.push({ x, y, ky, kx });
    }
    return id;
  };

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const f = r * cols + c;
      const cx = (c + (r & 1) * 0.5) * SQRT3;
      const cy = r * 1.5;
      rawFx[f] = cx;
      rawFy[f] = cy;
      for (let k = 0; k < 6; k++) {
        const ang = -Math.PI / 2 + k * (Math.PI / 3);
        rawFaceVerts[f * 6 + k] = getVert(cx + Math.cos(ang), cy + Math.sin(ang));
      }
    }
  }

  // Sort vertices canonically by (y, x)
  const N = rawVerts.length;
  const order = Array.from({ length: N }, (_, i) => i);
  order.sort((a, b) => rawVerts[a].ky - rawVerts[b].ky || rawVerts[a].kx - rawVerts[b].kx);
  const remap = new Int32Array(N);
  for (let i = 0; i < N; i++) remap[order[i]] = i;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const vx = new Float64Array(N);
  const vy = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const v = rawVerts[order[i]];
    vx[i] = v.x;
    vy[i] = v.y;
    if (v.x < minX) minX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.x > maxX) maxX = v.x;
    if (v.y > maxY) maxY = v.y;
  }
  for (let i = 0; i < N; i++) { vx[i] -= minX; vy[i] -= minY; }
  const fx = new Float64Array(numFaces);
  const fy = new Float64Array(numFaces);
  for (let f = 0; f < numFaces; f++) { fx[f] = rawFx[f] - minX; fy[f] = rawFy[f] - minY; }

  const faceVerts = new Int32Array(numFaces * 6);
  for (let k = 0; k < rawFaceVerts.length; k++) faceVerts[k] = remap[rawFaceVerts[k]];

  // Collect unique edges from face boundaries
  const edgePairs = [];
  const edgeLookup = new Map();
  const faceEdges = new Int32Array(numFaces * 6);
  for (let f = 0; f < numFaces; f++) {
    for (let k = 0; k < 6; k++) {
      const a = faceVerts[f * 6 + k];
      const b = faceVerts[f * 6 + ((k + 1) % 6)];
      const u = Math.min(a, b), v = Math.max(a, b);
      const key = u * N + v;
      let eid = edgeLookup.get(key);
      if (eid === undefined) {
        eid = edgePairs.length;
        edgeLookup.set(key, eid);
        edgePairs.push([u, v]);
      }
      faceEdges[f * 6 + k] = eid;
    }
  }

  const numEdges = edgePairs.length;
  const edgeA = new Int16Array(numEdges).fill(-1);
  const edgeB = new Int16Array(numEdges).fill(-1);
  const edgeFaceA = new Int32Array(numEdges).fill(-1);
  const edgeFaceB = new Int32Array(numEdges).fill(-1);

  for (let f = 0; f < numFaces; f++) {
    for (let k = 0; k < 6; k++) {
      const eid = faceEdges[f * 6 + k];
      if (edgeFaceA[eid] < 0) edgeFaceA[eid] = f;
      else if (edgeFaceB[eid] < 0) edgeFaceB[eid] = f;
    }
  }

  const adjLists = Array.from({ length: N }, () => []);
  for (let x = 0; x < numEdges; x++) {
    const [u, v] = edgePairs[x];
    if (isVoid && (isVoid[u] || isVoid[v])) continue;
    edgeA[x] = u;
    edgeB[x] = v;
    adjLists[u].push({ to: v, edge: x });
    adjLists[v].push({ to: u, edge: x });
  }

  const nb = new Int16Array(N * deg).fill(-1);
  const ed = new Int16Array(N * deg).fill(-1);
  for (let i = 0; i < N; i++) {
    const list = adjLists[i];
    list.sort((a, b) => Math.atan2(vy[a.to] - vy[i], vx[a.to] - vx[i]) - Math.atan2(vy[b.to] - vy[i], vx[b.to] - vx[i]));
    for (let d = 0; d < list.length && d < deg; d++) {
      nb[i * deg + d] = list[d].to;
      ed[i * deg + d] = list[d].edge;
    }
  }

  // 2-color bipartite parity on hex vertices
  const vParity = new Uint8Array(N).fill(255);
  const q = new Int32Array(N);
  for (let s = 0; s < N; s++) {
    if (vParity[s] !== 255) continue;
    vParity[s] = 0;
    let head = 0, tail = 0;
    q[tail++] = s;
    while (head < tail) {
      const u = q[head++];
      const np = vParity[u] ^ 1;
      for (const item of adjLists[u]) {
        if (vParity[item.to] === 255) {
          vParity[item.to] = np;
          q[tail++] = item.to;
        }
      }
    }
  }

  return {
    grid: 'hex',
    rows,
    cols,
    N,
    deg,
    numEdges,
    numFaces,
    maxFaceSize,
    vx,
    vy,
    bounds: { minX: 0, minY: 0, maxX: maxX - minX, maxY: maxY - minY, w: maxX - minX, h: maxY - minY },
    edgeA,
    edgeB,
    nb,
    ed,
    step2: null,
    ed2: null,
    oppDir: null,
    bipartite: true,
    vParity,
    minLoopLen: 6,
    fx,
    fy,
    faceSize: new Uint8Array(numFaces).fill(6),
    faceVerts,
    faceEdges,
    edgeFaceA,
    edgeFaceB,
  };
}

function buildTriTopology(rows, cols, isVoid) {
  // rows x cols triangular lattice vertices; odd rows shifted right by 0.5, row spacing sqrt(3)/2.
  const N = rows * cols;
  const deg = 6;
  const vx = new Float64Array(N);
  const vy = new Float64Array(N);
  let maxX = 0, maxY = 0;
  for (let r = 0; r < rows; r++) {
    const shift = (r & 1) * 0.5;
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      vx[i] = c + shift;
      vy[i] = r * TRI_H;
      if (vx[i] > maxX) maxX = vx[i];
      if (vy[i] > maxY) maxY = vy[i];
    }
  }

  // Directions in CW order starting at East: 0=E, 1=SE, 2=SW, 3=W, 4=NW, 5=NE
  const nbRaw = (r, c, d) => {
    const odd = r & 1;
    let nr = r, nc = c;
    if (d === 0) nc = c + 1;
    else if (d === 1) { nr = r + 1; nc = c + odd; }
    else if (d === 2) { nr = r + 1; nc = c + odd - 1; }
    else if (d === 3) nc = c - 1;
    else if (d === 4) { nr = r - 1; nc = c + odd - 1; }
    else { nr = r - 1; nc = c + odd; }
    if (nr < 0 || nc < 0 || nr >= rows || nc >= cols) return -1;
    return nr * cols + nc;
  };

  // Canonical edge slots: 3 outgoing half-axes per vertex (0=E, 1=SE, 2=SW) -> 3*N slots
  const numEdges = 3 * N;
  const edgeA = new Int16Array(numEdges).fill(-1);
  const edgeB = new Int16Array(numEdges).fill(-1);
  const nb = new Int16Array(N * deg).fill(-1);
  const ed = new Int16Array(N * deg).fill(-1);

  for (let i = 0; i < N; i++) {
    if (isVoid && isVoid[i]) continue;
    const r = (i / cols) | 0, c = i % cols;
    for (let d = 0; d < 6; d++) {
      const j = nbRaw(r, c, d);
      if (j < 0 || (isVoid && isVoid[j])) continue;
      const x = d < 3 ? 3 * i + d : 3 * j + (d - 3);
      if (edgeA[x] < 0) { edgeA[x] = Math.min(i, j); edgeB[x] = Math.max(i, j); }
      nb[i * 6 + d] = j;
      ed[i * 6 + d] = x;
    }
  }

  const step2 = new Int16Array(N * deg).fill(-1);
  const ed2 = new Int16Array(N * deg).fill(-1);
  for (let i = 0; i < N; i++) {
    if (isVoid && isVoid[i]) continue;
    for (let d = 0; d < 6; d++) {
      const j = nb[i * 6 + d];
      if (j < 0) continue;
      const j2 = nb[j * 6 + d];
      if (j2 >= 0) {
        step2[i * 6 + d] = j2;
        ed2[i * 6 + d] = ed[j * 6 + d];
      }
    }
  }

  // Build dual triangle faces (up-pointing and down-pointing)
  const tris = [];
  for (let r = 0; r < rows - 1; r++) {
    const odd = r & 1;
    for (let c = 0; c < cols - 1; c++) {
      const tl = r * cols + c, tr = tl + 1;
      const bl = (r + 1) * cols + c, br = bl + 1;
      if (odd === 0) {
        tris.push([tl, tr, bl]);
        tris.push([tr, br, bl]);
      } else {
        tris.push([tl, br, bl]);
        tris.push([tl, tr, br]);
      }
    }
  }

  const numFaces = tris.length;
  const maxFaceSize = 3;
  const fx = new Float64Array(numFaces);
  const fy = new Float64Array(numFaces);
  const faceSize = new Uint8Array(numFaces).fill(3);
  const faceVerts = new Int32Array(numFaces * 3);
  const faceEdges = new Int32Array(numFaces * 3);
  const edgeFaceA = new Int32Array(numEdges).fill(-1);
  const edgeFaceB = new Int32Array(numEdges).fill(-1);

  const edgeBetweenAll = (u, v) => {
    const ur = (u / cols) | 0, uc = u % cols;
    for (let d = 0; d < 3; d++) if (nbRaw(ur, uc, d) === v) return 3 * u + d;
    const vr = (v / cols) | 0, vc = v % cols;
    for (let d = 0; d < 3; d++) if (nbRaw(vr, vc, d) === u) return 3 * v + d;
    return -1;
  };

  for (let f = 0; f < numFaces; f++) {
    const [a, b, c] = tris[f];
    fx[f] = (vx[a] + vx[b] + vx[c]) / 3;
    fy[f] = (vy[a] + vy[b] + vy[c]) / 3;
    faceVerts[f * 3 + 0] = a;
    faceVerts[f * 3 + 1] = b;
    faceVerts[f * 3 + 2] = c;
    const e0 = edgeBetweenAll(a, b);
    const e1 = edgeBetweenAll(b, c);
    const e2 = edgeBetweenAll(c, a);
    faceEdges[f * 3 + 0] = e0;
    faceEdges[f * 3 + 1] = e1;
    faceEdges[f * 3 + 2] = e2;
    for (const eid of [e0, e1, e2]) {
      if (eid < 0) continue;
      if (edgeFaceA[eid] < 0) edgeFaceA[eid] = f;
      else if (edgeFaceB[eid] < 0) edgeFaceB[eid] = f;
    }
  }

  return {
    grid: 'tri',
    rows,
    cols,
    N,
    deg,
    numEdges,
    numFaces,
    maxFaceSize,
    vx,
    vy,
    bounds: { minX: 0, minY: 0, maxX, maxY, w: maxX, h: maxY },
    edgeA,
    edgeB,
    nb,
    ed,
    step2,
    ed2,
    oppDir: new Int8Array([3, 4, 5, 0, 1, 2]),
    bipartite: false,
    vParity: null,
    minLoopLen: 3,
    fx,
    fy,
    faceSize,
    faceVerts,
    faceEdges,
    edgeFaceA,
    edgeFaceB,
  };
}
