// Pure graph-topology & state primitives for single-loop deduction (leaf module, no DOM).
// Depends only on `./constants.js` so `imagine.js`, `rating.js`, and `explain.js` can share it acyclically.
import { GRAY, OFF, LOOP, E_UNKNOWN, E_ON, E_OFF } from './constants.js';

export function onCount(P, st, i) {
  const ed = P.ed, e = st.e, deg = P.deg || 4, b = i * deg;
  let n = 0;
  if (deg === 4) {
    let x = ed[b]; if (x >= 0 && e[x] === E_ON) n++;
    x = ed[b + 1]; if (x >= 0 && e[x] === E_ON) n++;
    x = ed[b + 2]; if (x >= 0 && e[x] === E_ON) n++;
    x = ed[b + 3]; if (x >= 0 && e[x] === E_ON) n++;
    return n;
  }
  for (let d = 0; d < deg; d++) {
    const x = ed[b + d];
    if (x >= 0 && e[x] === E_ON) n++;
  }
  return n;
}

export function availCount(P, st, i) {
  const ed = P.ed, nb = P.nb, e = st.e, cell = st.cell, deg = P.deg || 4, iBase = i * deg;
  let n = 0;
  for (let d = 0; d < deg; d++) {
    const x = ed[iBase + d];
    if (x < 0) continue;
    const ev = e[x];
    if (ev === E_OFF) continue;
    const j = nb[iBase + d];
    if (cell[j] === OFF) continue;
    if (ev !== E_ON) {
      if (onCount(P, st, j) >= 2) continue;
    }
    n++;
  }
  return n;
}

/** Apply [['c'|'e'|'g', idx, val], ...]. Returns false on conflict. */
export function applySets(st, sets) {
  for (const [kind, idx, v] of sets) {
    if (kind === 'g') {
      const cur = st.clue[idx];
      if (cur === v) continue;
      if (cur !== GRAY) return false;
      st.clue[idx] = v;
      continue;
    }
    const arr = kind === 'c' ? st.cell : st.e;
    if (arr[idx] === v) continue;
    if (arr[idx] !== 0) return false;
    arr[idx] = v;
  }
  return true;
}

/** Union-find over E_ON edges. Returns { find, size, loopCount, cycleRoot, cycleCount }. */
export function onComponents(P, st, opts) {
  if (opts && opts.stepCache && opts.stepCache.onComp) return opts.stepCache.onComp;
  const { N, numEdges, edgeA, edgeB } = P;
  const parent = new Int16Array(N);
  for (let i = 0; i < N; i++) parent[i] = i;
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  let cycleRoot = -1, cycleCount = 0;
  for (let x = 0; x < numEdges; x++) {
    if (st.e[x] !== E_ON) continue;
    const ra = find(edgeA[x]), rb = find(edgeB[x]);
    if (ra === rb) { cycleRoot = ra; cycleCount++; } else parent[ra] = rb;
  }
  const size = new Int32Array(N);
  let loopCount = 0;
  for (let i = 0; i < N; i++) {
    if (st.cell[i] === LOOP) { size[find(i)]++; loopCount++; }
  }
  const res = { find, size, loopCount, cycleRoot: cycleRoot >= 0 ? find(cycleRoot) : -1, cycleCount };
  if (opts && opts.stepCache) opts.stepCache.onComp = res;
  return res;
}

let scratchOnc = new Int8Array(0);
let scratchSeen = new Uint8Array(0);
let scratchIsLoop = new Uint8Array(0);
let scratchCanOpen = new Uint8Array(0);
let scratchTin = new Int32Array(0);
let scratchLow = new Int32Array(0);
let scratchSubLoop = new Int32Array(0);
let scratchSubSize = new Int32Array(0);
let scratchSeen2 = new Uint8Array(0);
let scratchStack = new Int32Array(0);
let scratchDfsU = new Int32Array(0);
let scratchDfsP = new Int32Array(0);
let scratchDfsD = new Uint8Array(0);
let scratchDfsChildLoop = new Int32Array(0);
let scratchDfsSmallArea = new Int32Array(0);
let scratchBridge = new Uint8Array(0);

function ensureTopoScratch(N, numEdges = 0) {
  if (scratchOnc.length < N) {
    scratchOnc = new Int8Array(N);
    scratchSeen = new Uint8Array(N);
    scratchIsLoop = new Uint8Array(N);
    scratchCanOpen = new Uint8Array(N);
    scratchTin = new Int32Array(N);
    scratchLow = new Int32Array(N);
    scratchSubLoop = new Int32Array(N);
    scratchSubSize = new Int32Array(N);
    scratchSeen2 = new Uint8Array(N);
    scratchStack = new Int32Array(N);
    scratchDfsU = new Int32Array(N);
    scratchDfsP = new Int32Array(N);
    scratchDfsD = new Uint8Array(N);
    scratchDfsChildLoop = new Int32Array(N);
    scratchDfsSmallArea = new Int32Array(N);
  }
  if (numEdges > 0 && scratchBridge.length < numEdges) {
    scratchBridge = new Uint8Array(numEdges);
  }
}

/**
 * Connected components of needy cells (cell !== OFF && on < 2) linked by E_UNKNOWN edges.
 * Every future segment adds 1 to the degree of two cells in the same group, so each group must hold
 * an EVEN number of open ends (cells with on === 1).
 */
export function openEndGroups(P, st) {
  const { N, ed, nb } = P;
  ensureTopoScratch(N);
  const onc = scratchOnc;
  const seen = scratchSeen;
  const stack = scratchStack;
  onc.fill(0, 0, N);
  seen.fill(0, 0, N);
  for (let x = 0; x < P.numEdges; x++) if (st.e[x] === E_ON) { onc[P.edgeA[x]]++; onc[P.edgeB[x]]++; }
  const deg = P.deg || 4;
  const groups = [];
  for (let i = 0; i < N; i++) {
    if (seen[i] || st.cell[i] === OFF || onc[i] >= 2) continue;
    seen[i] = 1;
    let sp = 0;
    stack[sp++] = i;
    const cells = [], ends = [];
    while (sp > 0) {
      const u = stack[--sp];
      cells.push(u);
      if (onc[u] === 1) ends.push(u);
      const uBase = u * deg;
      for (let d = 0; d < deg; d++) {
        const x = ed[uBase + d];
        if (x < 0 || st.e[x] !== E_UNKNOWN) continue;
        const v = nb[uBase + d];
        if (seen[v] || st.cell[v] === OFF || onc[v] >= 2) continue;
        seen[v] = 1;
        stack[sp++] = v;
      }
    }
    groups.push({ cells, ends });
  }
  return groups;
}

/** Smallest group with an odd number of open ends, or null if every group is even. */
export function oddOpenEnds(P, st) {
  let best = null;
  for (const g of openEndGroups(P, st)) {
    if ((g.ends.length & 1) === 1) {
      if (!best || g.cells.length < best.cells.length) best = g;
    }
  }
  return best;
}

/**
 * Full-board checkerboard (bipartite) parity check: in any connected component of needy cells,
 * every future segment links one light cell ((r+c)%2===0) to one dark cell ((r+c)%2===1),
 * so total needed segment ends on light cells must equal total needed segment ends on dark cells.
 * Returns the smallest imbalanced component or null.
 */
export function checkerImbalance(P, st) {
  if (!P.fullBoard) return null;
  if (P.bipartite === false) return null;
  const { cols, vParity } = P;
  const groups = openEndGroups(P, st);
  const onc = scratchOnc;
  let best = null;
  for (const g of groups) {
    let needLight = 0, needDark = 0;
    for (let k = 0; k < g.cells.length; k++) {
      const u = g.cells[k];
      const need = 2 - onc[u];
      const par = vParity ? vParity[u] : ((((u / cols) | 0) + (u % cols)) & 1);
      if (par === 0) needLight += need;
      else needDark += need;
    }
    if (needLight !== needDark) {
      if (!best || g.cells.length < best.cells.length) {
        best = { cells: g.cells, ends: g.ends, needLight, needDark };
      }
    }
  }
  return best;
}

/**
 * Check connectivity and 2-vertex-connectivity (chokepoints) of LOOP cells in the active graph
 * (edges that are E_ON or E_UNKNOWN, skipping edges incident to OFF cells or full cells except their E_ON edges).
 * Returns null if OK, or { kind: 'disconnected'|'cutVertex', cut?, area: [cells] }.
 */
export function chokepointCheck(P, st, boolOnly = false, precomp = null) {
  const { N, ed, nb } = P;
  const e = st.e, cell = st.cell;
  ensureTopoScratch(N);
  let isLoop, canOpen, firstLoop, totalLoops;
  if (precomp) {
    isLoop = precomp.isLoop;
    canOpen = precomp.canOpen;
    firstLoop = precomp.firstLoop;
    totalLoops = precomp.totalLoops;
  } else {
    const onc = scratchOnc;
    isLoop = scratchIsLoop;
    canOpen = scratchCanOpen;
    onc.fill(0, 0, N);
    isLoop.fill(0, 0, N);
    for (let x = 0; x < P.numEdges; x++) if (e[x] === E_ON) { onc[P.edgeA[x]]++; onc[P.edgeB[x]]++; }
    firstLoop = -1; totalLoops = 0;
    for (let i = 0; i < N; i++) {
      const s = cell[i];
      if (s === LOOP) { if (firstLoop < 0) firstLoop = i; totalLoops++; isLoop[i] = 1; }
      canOpen[i] = (s !== OFF && onc[i] < 2) ? 1 : 0;
    }
  }
  if (totalLoops < 2) return null;

  const stack = scratchStack;
  let comp0Size = 0;
  if (!boolOnly) {
    // 1. Connectivity of all LOOP cells (also computes comp0Size for smaller-side area sizing)
    const vis = scratchSeen;
    vis.fill(0, 0, N);
    let sp = 0;
    stack[sp++] = firstLoop;
    vis[firstLoop] = 1;
    let seenLoops = 1;
    comp0Size = 1;
    const deg = P.deg || 4;
    while (sp > 0) {
      const u = stack[--sp];
      const uBase = u * deg, uOpen = canOpen[u];
      for (let d = 0; d < deg; d++) {
        const x = ed[uBase + d];
        if (x < 0) continue;
        const ev = e[x];
        if (ev === E_OFF) continue;
        const v = nb[uBase + d];
        if (ev !== E_ON && (!uOpen || !canOpen[v])) continue;
        if (!vis[v]) {
          vis[v] = 1;
          stack[sp++] = v;
          comp0Size++;
          if (isLoop[v]) seenLoops++;
        }
      }
    }
    if (seenLoops < totalLoops) {
      const comp0 = [], other = [];
      for (let i = 0; i < N; i++) {
        if (vis[i]) comp0.push(i);
        else if (cell[i] !== OFF) other.push(i);
      }
      return { kind: 'disconnected', area: comp0.length <= other.length ? comp0 : other };
    }
  }

  // 2. Iterative Tarjan's articulation points + subtree loop counts on the connected component of firstLoop
  const tin = scratchTin;
  const low = scratchLow;
  const subLoop = scratchSubLoop;
  const subSize = scratchSubSize;
  const dfsU = scratchDfsU;
  const dfsP = scratchDfsP;
  const dfsD = scratchDfsD;
  const dfsChildLoop = scratchDfsChildLoop;
  const dfsSmallArea = scratchDfsSmallArea;
  tin.fill(-1, 0, N);
  let timer = 0;
  let bestCut = null;

  let top = 0;
  dfsU[0] = firstLoop;
  dfsP[0] = -1;
  dfsD[0] = 0;
  dfsChildLoop[0] = 0;
  dfsSmallArea[0] = N;
  tin[firstLoop] = low[firstLoop] = timer++;
  subLoop[firstLoop] = isLoop[firstLoop];
  subSize[firstLoop] = 1;

  const deg = P.deg || 4;
  while (top >= 0) {
    const u = dfsU[top];
    const p = dfsP[top];
    let d = dfsD[top];
    const uBase = u * deg, uOpen = canOpen[u];
    let descended = false;
    while (d < deg) {
      const x = ed[uBase + d];
      d++;
      if (x < 0) continue;
      const ev = e[x];
      if (ev === E_OFF) continue;
      const v = nb[uBase + d - 1];
      if (ev !== E_ON && (!uOpen || !canOpen[v])) continue;
      if (v === p) continue;
      if (tin[v] >= 0) {
        if (tin[v] < low[u]) low[u] = tin[v];
      } else {
        dfsD[top] = d;
        top++;
        dfsU[top] = v;
        dfsP[top] = u;
        dfsD[top] = 0;
        dfsChildLoop[top] = 0;
        dfsSmallArea[top] = N;
        tin[v] = low[v] = timer++;
        subLoop[v] = isLoop[v];
        subSize[v] = 1;
        descended = true;
        break;
      }
    }
    if (descended) continue;

    if (p < 0) {
      if (dfsChildLoop[top] >= 2) {
        const smallAreaSize = dfsSmallArea[top];
        if (!bestCut || smallAreaSize < bestCut.areaSize) {
          bestCut = { kind: 'cutVertex', cut: u, seed: -1, areaSize: smallAreaSize };
        }
      }
    } else {
      const parIdx = top - 1;
      const par = dfsU[parIdx];
      const gp = dfsP[parIdx];
      subLoop[par] += subLoop[u];
      subSize[par] += subSize[u];
      if (low[u] < low[par]) low[par] = low[u];
      if (gp < 0) {
        if (subLoop[u] > 0) {
          dfsChildLoop[parIdx]++;
          if (subSize[u] < dfsSmallArea[parIdx]) dfsSmallArea[parIdx] = subSize[u];
          if (boolOnly && dfsChildLoop[parIdx] >= 2) {
            bestCut = { kind: 'cutVertex', cut: par, seed: -1, areaSize: 0 };
            break;
          }
        }
      } else if (low[u] >= tin[par] && subLoop[u] > 0) {
        const outsideLoops = totalLoops - subLoop[u] - isLoop[par];
        if (outsideLoops > 0) {
          if (boolOnly) {
            bestCut = { kind: 'cutVertex', cut: par, seed: u, areaSize: 0 };
            break;
          }
          const sideSize = Math.min(subSize[u], comp0Size - 1 - subSize[u]);
          if (!bestCut || sideSize < bestCut.areaSize) {
            bestCut = { kind: 'cutVertex', cut: par, seed: u, areaSize: sideSize };
          }
        }
      }
    }
    top--;
  }
  if (boolOnly) {
    if (bestCut) return { kind: 'cutVertex', cut: bestCut.cut, area: [] };
    if (subLoop[firstLoop] < totalLoops) return { kind: 'disconnected', area: [] };
    return null;
  }
  if (!bestCut) return null;

  // Collect the smaller separated area cells (excluding cut)
  const cut = bestCut.cut;
  const seen2 = scratchSeen2;
  seen2.fill(0, 0, N);
  seen2[cut] = 1;
  let smallestArea = null;
  const cutBase = cut * deg, cutOpen = canOpen[cut];
  for (let d = 0; d < deg; d++) {
    const cx = ed[cutBase + d];
    if (cx < 0) continue;
    const cev = e[cx];
    if (cev === E_OFF) continue;
    const start = nb[cutBase + d];
    if (cev !== E_ON && (!cutOpen || !canOpen[start])) continue;
    if (seen2[start]) continue;
    seen2[start] = 1;
    let qsp = 0;
    stack[qsp++] = start;
    const area = [];
    let hasL = false;
    while (qsp > 0) {
      const u = stack[--qsp];
      area.push(u);
      if (isLoop[u]) hasL = true;
      const uBase = u * deg, uOpen = canOpen[u];
      for (let dd = 0; dd < deg; dd++) {
        const x = ed[uBase + dd];
        if (x < 0) continue;
        const ev = e[x];
        if (ev === E_OFF) continue;
        const v = nb[uBase + dd];
        if (ev !== E_ON && (!uOpen || !canOpen[v])) continue;
        if (!seen2[v]) { seen2[v] = 1; stack[qsp++] = v; }
      }
    }
    if (hasL && (!smallestArea || area.length < smallestArea.length)) smallestArea = area;
  }
  return { kind: 'cutVertex', cut, area: smallestArea || [] };
}

/**
 * Mark bridges of the needy-cell unknown-edge graph G_unk(st) in `scratchBridge` (single O(N) Tarjan DFS).
 * When st has no existing odd open-end component:
 *   - Setting E_OFF on a non-bridge edge cannot disconnect any component or change any open-end parity.
 *   - Setting E_ON on a non-bridge edge whose endpoints both have onc===0 keeps both endpoints needy
 *     and adds +2 open ends to the same component, so parity cannot change.
 */
export function markUnknownBridges(P, st, onc) {
  const { N, numEdges, deg = 4, ed, nb } = P;
  ensureTopoScratch(N, numEdges);
  const tin = scratchTin, low = scratchLow, bridge = scratchBridge;
  tin.fill(-1, 0, N);
  bridge.fill(0, 0, numEdges);
  let timer = 0;
  const dfs = (u, parentEdge) => {
    tin[u] = low[u] = timer++;
    const uBase = u * deg;
    for (let d = 0; d < deg; d++) {
      const x = ed[uBase + d];
      if (x < 0 || x === parentEdge || st.e[x] !== E_UNKNOWN) continue;
      const v = nb[uBase + d];
      if (st.cell[v] === OFF || onc[v] >= 2) continue;
      if (tin[v] >= 0) {
        if (tin[v] < low[u]) low[u] = tin[v];
      } else {
        dfs(v, x);
        if (low[v] < low[u]) low[u] = low[v];
        if (low[v] > tin[u]) bridge[x] = 1;
      }
    }
  };
  for (let i = 0; i < N; i++) {
    if (tin[i] < 0 && st.cell[i] !== OFF && onc[i] < 2) dfs(i, -1);
  }
  return bridge;
}

/** Pure topological / parity contradiction check (no easy local checks). */
export function areaContradiction(P, st) {
  return Boolean(oddOpenEnds(P, st) || (P.fullBoard && checkerImbalance(P, st)) || chokepointCheck(P, st, true));
}
