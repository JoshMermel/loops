// Pure graph-topology & state primitives for single-loop deduction (leaf module, no DOM).
// Depends only on `./constants.js` and `./dual.js` so `imagine.js`, `rating.js`, and `explain.js` can share it acyclically.
import { GRAY, OFF, LOOP, E_UNKNOWN, E_ON, E_OFF } from './constants.js';
import { hasFaceSplit, findFaceSplitDetail } from './dual_solver.js';

export function onCount(P, st, i) {
  const ed = P.ed, e = st.e, b = i * 4;
  let n = 0;
  let x = ed[b]; if (x >= 0 && e[x] === E_ON) n++;
  x = ed[b + 1]; if (x >= 0 && e[x] === E_ON) n++;
  x = ed[b + 2]; if (x >= 0 && e[x] === E_ON) n++;
  x = ed[b + 3]; if (x >= 0 && e[x] === E_ON) n++;
  return n;
}

export function availCount(P, st, i) {
  const ed = P.ed, nb = P.nb, e = st.e, cell = st.cell, i4 = i * 4;
  let n = 0;
  for (let d = 0; d < 4; d++) {
    const x = ed[i4 + d];
    if (x < 0) continue;
    const ev = e[x];
    if (ev === E_OFF) continue;
    const j = nb[i4 + d];
    if (cell[j] === OFF) continue;
    if (ev !== E_ON) {
      const j4 = j * 4;
      let jon = 0;
      let y = ed[j4]; if (y >= 0 && e[y] === E_ON) jon++;
      y = ed[j4 + 1]; if (y >= 0 && e[y] === E_ON) jon++;
      y = ed[j4 + 2]; if (y >= 0 && e[y] === E_ON) jon++;
      y = ed[j4 + 3]; if (y >= 0 && e[y] === E_ON) jon++;
      if (jon >= 2) continue;
    }
    n++;
  }
  return n;
}

/** Fast boolean check for `availCount(P, st, i) >= 2` with early exit as soon as 2 exits are found. */
export function availAtLeast2(P, st, i) {
  const ed = P.ed, nb = P.nb, e = st.e, cell = st.cell, i4 = i * 4;
  let n = 0;
  for (let d = 0; d < 4; d++) {
    const x = ed[i4 + d];
    if (x < 0) continue;
    const ev = e[x];
    if (ev === E_OFF) continue;
    const j = nb[i4 + d];
    if (cell[j] === OFF) continue;
    if (ev !== E_ON) {
      const j4 = j * 4;
      let jon = 0;
      let y = ed[j4]; if (y >= 0 && e[y] === E_ON) jon++;
      y = ed[j4 + 1]; if (y >= 0 && e[y] === E_ON) jon++;
      if (jon < 2) {
        y = ed[j4 + 2]; if (y >= 0 && e[y] === E_ON) jon++;
        if (jon < 2) {
          y = ed[j4 + 3]; if (y >= 0 && e[y] === E_ON) jon++;
        }
      }
      if (jon >= 2) continue;
    }
    if (++n >= 2) return true;
  }
  return false;
}

/** Apply [['c'|'e'|'g'|'sg'|'tcg'|'f', idx, val], ...]. Returns false on conflict. */
export function applySets(st, sets) {
  for (const [kind, idx, v] of sets) {
    if (kind === 'g') {
      const cur = st.clue[idx];
      if (cur === v) continue;
      if (cur !== GRAY) return false;
      st.clue[idx] = v;
      continue;
    }
    if (kind === 'sg') {
      if (!st.shColor) return false;
      const cur = st.shColor[idx];
      if (cur === v) continue;
      if (cur !== GRAY) return false;
      st.shColor[idx] = v;
      continue;
    }
    if (kind === 'tcg') {
      if (!st.tcColor) return false;
      const cur = st.tcColor[idx];
      if (cur === v) continue;
      if (cur !== GRAY) return false;
      st.tcColor[idx] = v;
      continue;
    }
    if (kind === 'f') {
      if (!st.face) continue;
      const cur = st.face[idx];
      if (cur === v) continue;
      if (cur !== 0) return false;
      st.face[idx] = v;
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
let scratchArtic = new Uint8Array(0);
let scratchComp = new Int32Array(0);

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
    scratchArtic = new Uint8Array(N);
    scratchComp = new Int32Array(N);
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
      for (let d = 0; d < 4; d++) {
        const x = ed[u * 4 + d];
        if (x < 0 || st.e[x] !== E_UNKNOWN) continue;
        const v = nb[u * 4 + d];
        if (seen[v] || st.cell[v] === OFF || onc[v] >= 2) continue;
        seen[v] = 1;
        stack[sp++] = v;
      }
    }
    groups.push({ cells, ends });
  }
  return groups;
}

/** Smallest group with an odd number of open ends, or null if every group is even (zero alloc on miss). */
export function oddOpenEnds(P, st) {
  const { N, ed, nb, edgeA, edgeB, numEdges } = P;
  const e = st.e, cell = st.cell;
  ensureTopoScratch(N);
  const onc = scratchOnc, seen = scratchSeen, stack = scratchStack, comp = scratchComp;
  onc.fill(0, 0, N);
  seen.fill(0, 0, N);
  for (let x = 0; x < numEdges; x++) if (e[x] === E_ON) { onc[edgeA[x]]++; onc[edgeB[x]]++; }
  let best = null;
  let bestLen = N + 1;
  for (let i = 0; i < N; i++) {
    if (seen[i] || cell[i] === OFF || onc[i] >= 2) continue;
    seen[i] = 1;
    let sp = 0, cn = 0, endsCnt = 0;
    stack[sp++] = i;
    while (sp > 0) {
      const u = stack[--sp];
      comp[cn++] = u;
      if (onc[u] === 1) endsCnt++;
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || e[x] !== E_UNKNOWN) continue;
        const v = nb[u4 + d];
        if (seen[v] || cell[v] === OFF || onc[v] >= 2) continue;
        seen[v] = 1;
        stack[sp++] = v;
      }
    }
    if ((endsCnt & 1) === 1 && cn < bestLen) {
      bestLen = cn;
      const cells = new Array(cn);
      const ends = [];
      for (let k = 0; k < cn; k++) {
        const u = comp[k];
        cells[k] = u;
        if (onc[u] === 1) ends.push(u);
      }
      best = { cells, ends };
    }
  }
  return best;
}

/**
 * Full-board checkerboard (bipartite) parity check: in any connected component of needy cells,
 * every future segment links one light cell ((r+c)%2===0) to one dark cell ((r+c)%2===1),
 * so total needed segment ends on light cells must equal total needed segment ends on dark cells.
 * Returns the smallest imbalanced component or null (zero allocations on miss).
 */
export function checkerImbalance(P, st) {
  if (!P.fullBoard) return null;
  const { N, cols, ed, nb, edgeA, edgeB, numEdges } = P;
  const e = st.e, cell = st.cell;
  ensureTopoScratch(N);
  const onc = scratchOnc, seen = scratchSeen, stack = scratchStack, comp = scratchComp;
  onc.fill(0, 0, N);
  seen.fill(0, 0, N);
  for (let x = 0; x < numEdges; x++) if (e[x] === E_ON) { onc[edgeA[x]]++; onc[edgeB[x]]++; }
  let best = null;
  let bestLen = N + 1;
  for (let i = 0; i < N; i++) {
    if (seen[i] || cell[i] === OFF || onc[i] >= 2) continue;
    seen[i] = 1;
    let sp = 0, cn = 0, needLight = 0, needDark = 0;
    stack[sp++] = i;
    while (sp > 0) {
      const u = stack[--sp];
      comp[cn++] = u;
      const need = 2 - onc[u];
      if (((((u / cols) | 0) + (u % cols)) & 1) === 0) needLight += need;
      else needDark += need;
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || e[x] !== E_UNKNOWN) continue;
        const v = nb[u4 + d];
        if (seen[v] || cell[v] === OFF || onc[v] >= 2) continue;
        seen[v] = 1;
        stack[sp++] = v;
      }
    }
    if (needLight !== needDark && cn < bestLen) {
      bestLen = cn;
      const cells = new Array(cn);
      const ends = [];
      for (let k = 0; k < cn; k++) {
        const u = comp[k];
        cells[k] = u;
        if (onc[u] === 1) ends.push(u);
      }
      best = { cells, ends, needLight, needDark };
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
    while (sp > 0) {
      const u = stack[--sp];
      const u4 = u * 4, uOpen = canOpen[u];
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0) continue;
        const ev = e[x];
        if (ev === E_OFF) continue;
        const v = nb[u4 + d];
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
  const dfsU = scratchDfsU;
  const dfsP = scratchDfsP;
  const dfsD = scratchDfsD;
  const dfsChildLoop = scratchDfsChildLoop;
  tin.fill(-1, 0, N);
  let timer = 0;

  if (boolOnly) {
    const outReach = precomp && precomp.reach ? precomp.reach : null;
    if (outReach) outReach.fill(0, 0, N);
    let top = 0;
    dfsU[0] = firstLoop;
    dfsP[0] = -1;
    dfsD[0] = 0;
    dfsChildLoop[0] = 0;
    tin[firstLoop] = low[firstLoop] = timer++;
    if (outReach) outReach[firstLoop] = 1;
    subLoop[firstLoop] = isLoop[firstLoop];

    while (top >= 0) {
      const u = dfsU[top];
      const p = dfsP[top];
      let d = dfsD[top];
      const u4 = u * 4, uOpen = canOpen[u];
      let descended = false;
      while (d < 4) {
        const x = ed[u4 + d];
        d++;
        if (x < 0) continue;
        const ev = e[x];
        if (ev === E_OFF) continue;
        const v = nb[u4 + d - 1];
        if (ev !== E_ON && (!uOpen || !canOpen[v])) continue;
        if (v === p) continue;
        const tv = tin[v];
        if (tv >= 0) {
          if (tv < low[u]) low[u] = tv;
        } else {
          dfsD[top] = d;
          top++;
          dfsU[top] = v;
          dfsP[top] = u;
          dfsD[top] = 0;
          dfsChildLoop[top] = 0;
          tin[v] = low[v] = timer++;
          if (outReach) outReach[v] = 1;
          subLoop[v] = isLoop[v];
          descended = true;
          break;
        }
      }
      if (descended) continue;

      if (p >= 0) {
        const parIdx = top - 1;
        const par = dfsU[parIdx];
        const su = subLoop[u];
        subLoop[par] += su;
        if (low[u] < low[par]) low[par] = low[u];
        if (dfsP[parIdx] < 0) {
          if (su > 0 && ++dfsChildLoop[parIdx] >= 2) return BOOL_CUT_HIT;
        } else if (su > 0 && low[u] >= tin[par] && totalLoops - su - isLoop[par] > 0) {
          return BOOL_CUT_HIT;
        }
      }
      top--;
    }
    return subLoop[firstLoop] < totalLoops ? BOOL_DISC_HIT : null;
  }

  const subSize = scratchSubSize;
  const dfsSmallArea = scratchDfsSmallArea;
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

  while (top >= 0) {
    const u = dfsU[top];
    const p = dfsP[top];
    let d = dfsD[top];
    const u4 = u * 4, uOpen = canOpen[u];
    let descended = false;
    while (d < 4) {
      const x = ed[u4 + d];
      d++;
      if (x < 0) continue;
      const ev = e[x];
      if (ev === E_OFF) continue;
      const v = nb[u4 + d - 1];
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
        }
      } else if (low[u] >= tin[par] && subLoop[u] > 0) {
        const outsideLoops = totalLoops - subLoop[u] - isLoop[par];
        if (outsideLoops > 0) {
          const sideSize = Math.min(subSize[u], comp0Size - 1 - subSize[u]);
          if (!bestCut || sideSize < bestCut.areaSize) {
            bestCut = { kind: 'cutVertex', cut: par, seed: u, areaSize: sideSize };
          }
        }
      }
    }
    top--;
  }
  if (!bestCut) return null;

  // Collect the smaller separated area cells (excluding cut)
  const cut = bestCut.cut;
  const seen2 = scratchSeen2;
  seen2.fill(0, 0, N);
  seen2[cut] = 1;
  let smallestArea = null;
  const cut4 = cut * 4, cutOpen = canOpen[cut];
  for (let d = 0; d < 4; d++) {
    const cx = ed[cut4 + d];
    if (cx < 0) continue;
    const cev = e[cx];
    if (cev === E_OFF) continue;
    const start = nb[cut4 + d];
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
      const u4 = u * 4, uOpen = canOpen[u];
      for (let dd = 0; dd < 4; dd++) {
        const x = ed[u4 + dd];
        if (x < 0) continue;
        const ev = e[x];
        if (ev === E_OFF) continue;
        const v = nb[u4 + dd];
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
/**
 * Mark both bridges (`bridge[x] = 1`) and articulation points (`artic[u] = 1`) in the active
 * E_UNKNOWN graph (`cell !== OFF && onc < 2`) in one Tarjan DFS pass.
 */
export function markUnknownBridgesAndArtic(P, st, onc) {
  const { N, numEdges, ed, nb } = P;
  ensureTopoScratch(N, numEdges);
  const tin = scratchTin, low = scratchLow, bridge = scratchBridge, artic = scratchArtic;
  tin.fill(-1, 0, N);
  bridge.fill(0, 0, numEdges);
  artic.fill(0, 0, N);
  let timer = 0;
  const dfs = (u, parentEdge) => {
    tin[u] = low[u] = timer++;
    const u4 = u * 4;
    let children = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || x === parentEdge || st.e[x] !== E_UNKNOWN) continue;
      const v = nb[u4 + d];
      if (st.cell[v] === OFF || onc[v] >= 2) continue;
      if (tin[v] >= 0) {
        if (tin[v] < low[u]) low[u] = tin[v];
      } else {
        children++;
        dfs(v, x);
        if (low[v] < low[u]) low[u] = low[v];
        if (low[v] > tin[u]) bridge[x] = 1;
        if (parentEdge >= 0 && low[v] >= tin[u]) artic[u] = 1;
      }
    }
    if (parentEdge < 0 && children > 1) artic[u] = 1;
  };
  for (let i = 0; i < N; i++) {
    if (tin[i] < 0 && st.cell[i] !== OFF && onc[i] < 2) dfs(i, -1);
  }
  return { bridge, artic };
}

export function markUnknownBridges(P, st, onc) {
  return markUnknownBridgesAndArtic(P, st, onc).bridge;
}

/**
 * Check whether a `cutVertex` chokepoint actually traps a single open path inside `ck.area`
 * so its open end(s) are forced to close the loop early:
 *   - `samePathCut`: `cut` itself is one end (`on===1`) and `ck.area` holds the other end (`on===1`) of the SAME path.
 *   - `samePathTwoEnds`: `cut` has `on===0` and `ck.area` holds BOTH ends (`on===1`) of the SAME path.
 */
export function classifyCutTrap(P, st, ck) {
  if (!ck || ck.kind !== 'cutVertex' || ck.cut === undefined || ck.cut < 0 || !ck.area || !ck.area.length) {
    return null;
  }
  const cut = ck.cut;
  const cutOn = onCount(P, st, cut);
  if (cutOn > 1) return null;
  const endsInArea = [];
  for (let i = 0; i < ck.area.length; i++) {
    const c = ck.area[i];
    if (onCount(P, st, c) === 1) endsInArea.push(c);
  }
  if (cutOn === 1 && endsInArea.length === 1) {
    const { find } = onComponents(P, st);
    if (find(endsInArea[0]) === find(cut)) {
      return { trapKind: 'samePathCut', trapEnds: [endsInArea[0]] };
    }
  } else if (cutOn === 0 && endsInArea.length === 2) {
    const { find } = onComponents(P, st);
    if (find(endsInArea[0]) === find(endsInArea[1])) {
      return { trapKind: 'samePathTwoEnds', trapEnds: endsInArea };
    }
  }
  return null;
}

const BOOL_CUT_HIT = Object.freeze({ kind: 'cutVertex', area: [] });
const BOOL_DISC_HIT = Object.freeze({ kind: 'disconnected', area: [] });

/** Pure topological / parity / dual-face shading contradiction check (no easy local checks, zero allocations). */
export function areaContradiction(P, st, faceArr = st.face) {
  const { N, cols, numEdges, ed, nb, edgeA, edgeB } = P;
  const e = st.e, cell = st.cell;
  ensureTopoScratch(N);
  const onc = scratchOnc;
  const seen = scratchSeen;
  const isLoop = scratchIsLoop;
  const canOpen = scratchCanOpen;
  const stack = scratchStack;
  onc.fill(0, 0, N);
  seen.fill(0, 0, N);
  isLoop.fill(0, 0, N);
  for (let x = 0; x < numEdges; x++) {
    if (e[x] === E_ON) { onc[edgeA[x]]++; onc[edgeB[x]]++; }
  }
  let firstLoop = -1, totalLoops = 0;
  for (let i = 0; i < N; i++) {
    const s = cell[i];
    if (s === LOOP) { if (firstLoop < 0) firstLoop = i; totalLoops++; isLoop[i] = 1; }
    canOpen[i] = (s !== OFF && onc[i] < 2) ? 1 : 0;
  }

  // Fused zero-allocation BFS for oddOpenEnds + fullBoard checkerImbalance
  const fullBoard = P.fullBoard;
  for (let i = 0; i < N; i++) {
    if (seen[i] || !canOpen[i]) continue;
    seen[i] = 1;
    let sp = 0;
    stack[sp++] = i;
    let ends = 0;
    let needLight = 0, needDark = 0;
    while (sp > 0) {
      const u = stack[--sp];
      const ou = onc[u];
      if (ou === 1) ends++;
      if (fullBoard) {
        const need = 2 - ou;
        if (((((u / cols) | 0) + (u % cols)) & 1) === 0) needLight += need;
        else needDark += need;
      }
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || e[x] !== E_UNKNOWN) continue;
        const v = nb[u4 + d];
        if (seen[v] || !canOpen[v]) continue;
        seen[v] = 1;
        stack[sp++] = v;
      }
    }
    if ((ends & 1) === 1 || (fullBoard && needLight !== needDark)) return true;
  }
  if (totalLoops >= 2 && chokepointCheck(P, st, true, { isLoop, canOpen, firstLoop, totalLoops })) return true;
  return hasFaceSplit(P, st, faceArr);
}

/** Detailed topological / parity / dual-face shading contradiction descriptor for classification and explanation. */
export function areaContradictionDetail(P, st, faceArr = st.face) {
  const odd = oddOpenEnds(P, st);
  if (odd) return { kind: 'area', subkind: 'oddEnds', ends: odd.ends, area: odd.cells };
  if (P.fullBoard) {
    const chk = checkerImbalance(P, st);
    if (chk) {
      return {
        kind: 'area',
        subkind: 'checker',
        ends: chk.ends,
        area: chk.cells,
        needLight: chk.needLight,
        needDark: chk.needDark,
      };
    }
  }
  const ck = chokepointCheck(P, st, false);
  if (ck) {
    const trap = classifyCutTrap(P, st, ck);
    return {
      kind: 'area',
      subkind: 'chokepoint',
      ckKind: ck.kind,
      cut: ck.cut ?? -1,
      area: ck.area,
      ...(trap || {}),
    };
  }
  const fs = findFaceSplitDetail(P, st, faceArr);
  if (fs) {
    return {
      kind: 'area',
      subkind: 'faceSplit',
      reason: fs.reason,
      ...(fs.trapped ? { trapped: fs.trapped } : {}),
      ...(fs.compA ? { compA: fs.compA, compB: fs.compB } : {}),
    };
  }
  return null;
}
