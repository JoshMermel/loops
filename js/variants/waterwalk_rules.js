// Worker-only human rules, explainers, and lookahead helpers for Water Walk.
import { LOOP, OFF, E_UNKNOWN, E_ON, E_OFF } from '../constants.js';

// Reusable zero-GC scratch buffers for worker-only Water Walk analysis & contradiction checks
let wwrCap = 0;
let wwrVisStamp = new Int32Array(0);
let wwrCurStamp = 0;
let wwrReachStamp = new Int32Array(0);
let wwrReachCur = 0;
let wwrReachQ = new Int16Array(0);
let wwrScratchChainOf = new Int16Array(0);

function ensureWwrScratch(N) {
  if (wwrCap < N) {
    wwrCap = Math.max(N, wwrCap * 2, 64);
    wwrVisStamp = new Int32Array(wwrCap);
    wwrCurStamp = 0;
    wwrReachStamp = new Int32Array(wwrCap);
    wwrReachCur = 0;
    wwrReachQ = new Int16Array(wwrCap);
    wwrScratchChainOf = new Int16Array(wwrCap);
  }
}

function nextVisStamp() {
  if (wwrCurStamp >= 0x7ffffff0) { wwrVisStamp.fill(0); wwrCurStamp = 0; }
  return ++wwrCurStamp;
}

function nextReachStamp() {
  if (wwrReachCur >= 0x7ffffff0) { wwrReachStamp.fill(0); wwrReachCur = 0; }
  return ++wwrReachCur;
}

/** True when edge `x` is incident to a Water tile or numbered Water Walk land clue (frontier hint for `imagine.js`). */
export function isWaterwalkEdge(P, x) {
  if (!P.hasWaterwalk) return false;
  const a = P.edgeA[x];
  if (a < 0) return false;
  const b = P.edgeB[x];
  return P.wwIsWater[a] === 1 || P.wwIsWater[b] === 1 || P.wwNum[a] > 0 || P.wwNum[b] > 0;
}

/**
 * Lightweight contradiction detector for `imagineTrace` / `imagineChain`.
 * Returns a structured contradiction descriptor or null.
 */
export function waterwalkContradiction(P, st) {
  if (!P.hasWaterwalk) return null;
  if (P.wwImpossible) return { kind: 'waterwalk', mode: 'impossible', cell: P.waterwalk[0]?.cell ?? 0 };
  const { N, ed, nb, wwIsWater, wwNum, wwWaters, wwLandCells } = P;
  const { e, cell } = st;

  // 1. Water >= 3 consecutive ON (or visited water tile with 0 open land exits -> forced 2 water edges = 3 consecutive water)
  for (let wi = 0; wi < wwWaters.length; wi++) {
    const u = wwWaters[wi].cell;
    const u4 = u * 4;
    let wwOn = 0, landOpen = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || e[x] === E_OFF) continue;
      if (wwIsWater[nb[u4 + d]]) {
        if (e[x] === E_ON) wwOn++;
      } else {
        landOpen++;
      }
    }
    if (wwOn >= 2 || (landOpen === 0 && (cell[u] === LOOP || wwOn >= 1))) {
      return { kind: 'waterwalk', mode: 'water3', cell: u };
    }
  }

  // 2. Land chain violations
  ensureWwrScratch(N);
  const stamp = nextVisStamp();
  for (let li = 0; li < wwLandCells.length; li++) {
    const i = wwLandCells[li];
    if (wwrVisStamp[i] === stamp || cell[i] === OFF) continue;
    const i4 = i * 4;
    let landOn = 0, waterOn = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[i4 + d];
      if (x >= 0 && e[x] === E_ON) {
        if (wwIsWater[nb[i4 + d]]) waterOn++;
        else landOn++;
      }
    }
    if (landOn > 1 || (landOn === 0 && waterOn === 0 && wwNum[i] === 0)) continue;
    let cur = i, prev = -1, len = 0, target = 0, clueCell = -1, capA = 0, capB = 0;
    const endA = i;
    let endB = i;
    while (cur >= 0) {
      wwrVisStamp[cur] = stamp;
      len++;
      const n = wwNum[cur];
      if (n > 0) {
        if (target > 0 && target !== n) {
          return { kind: 'waterwalk', mode: 'mismatch', cell: cur, cell2: clueCell, n, n2: target };
        }
        target = n;
        if (clueCell < 0) clueCell = cur;
      }
      const c4 = cur * 4;
      let nxt = -1, wOnHere = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[c4 + d];
        if (x < 0 || e[x] !== E_ON) continue;
        const v = nb[c4 + d];
        if (wwIsWater[v]) wOnHere++;
        else if (v !== prev && wwrVisStamp[v] !== stamp) nxt = v;
      }
      if (len === 1) capA = wOnHere;
      endB = cur;
      if (nxt < 0) { if (len > 1) capB = wOnHere; break; }
      prev = cur;
      cur = nxt;
    }
    const caps = len === 1 ? capA : (capA + capB);
    if (target > 0) {
      if (len > target) return { kind: 'waterwalk', mode: 'over', cell: clueCell, n: target, got: len };
      if (caps >= 2 && len < target) return { kind: 'waterwalk', mode: 'short', cell: clueCell, n: target, got: len };
      if (len < target) {
        const hasOpenLand = (u) => {
          const u4 = u * 4;
          for (let d = 0; d < 4; d++) {
            const x = ed[u4 + d];
            if (x >= 0 && e[x] === E_UNKNOWN && !wwIsWater[nb[u4 + d]]) return true;
          }
          return false;
        };
        const canA = (len === 1 ? capA < 2 : capA === 0) && hasOpenLand(endA);
        const canB = len > 1 && capB === 0 && hasOpenLand(endB);
        if (!canA && !canB) return { kind: 'waterwalk', mode: 'short', cell: clueCell, n: target, got: len };
      }
    }
  }
  return null;
}

/**
 * Decompose Land vertices into Land-only ON-edge chains (open paths + isolated numbered/water-touched dots).
 * Cached on `opts.stepCache.wwChains` when `opts?.stepCache` is passed; uses zero-GC scratch buffers when `opts?.useScratchChainOf` is true.
 * Returns `{ chains, chainOf }` where each chain has:
 *   `{ id, cells, len, target, clueCell, endA, endB, capA, capB, caps }`
 */
function analyzeLandChains(P, st, opts = null) {
  const stepCache = opts && opts.stepCache ? opts.stepCache : null;
  if (stepCache && stepCache.wwChains) return stepCache.wwChains;
  const needChainOf = !(opts && opts.skipChainOf);
  const { N, ed, nb, wwIsWater, wwNum, wwLandCells } = P;
  const { e, cell } = st;
  ensureWwrScratch(N);
  const stamp = nextVisStamp();
  let chainOf = null;
  if (needChainOf) {
    chainOf = opts && opts.useScratchChainOf ? wwrScratchChainOf : new Int16Array(N);
    chainOf.fill(-1, 0, N);
  }
  const chains = [];

  for (let li = 0; li < wwLandCells.length; li++) {
    const i = wwLandCells[li];
    if (wwrVisStamp[i] === stamp || cell[i] === OFF) continue;
    const i4 = i * 4;
    let landOn = 0, waterOn = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[i4 + d];
      if (x >= 0 && e[x] === E_ON) {
        if (wwIsWater[nb[i4 + d]]) waterOn++;
        else landOn++;
      }
    }
    if (landOn > 1 || (landOn === 0 && waterOn === 0 && wwNum[i] === 0)) continue;

    const id = chains.length;
    const cells = [];
    let cur = i, prev = -1;
    let target = 0, clueCell = -1, conflict = false;
    let capA = 0, capB = 0, endB = i;

    while (cur >= 0) {
      wwrVisStamp[cur] = stamp;
      if (chainOf) chainOf[cur] = id;
      cells.push(cur);
      const n = wwNum[cur];
      if (n > 0) {
        if (target > 0 && target !== n) conflict = true;
        target = n;
        if (clueCell < 0) clueCell = cur;
      }
      const c4 = cur * 4;
      let nxt = -1, wOnHere = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[c4 + d];
        if (x < 0 || e[x] !== E_ON) continue;
        const v = nb[c4 + d];
        if (wwIsWater[v]) wOnHere++;
        else if (v !== prev && wwrVisStamp[v] !== stamp) nxt = v;
      }
      if (cells.length === 1) capA = wOnHere;
      endB = cur;
      if (nxt < 0) { if (cells.length > 1) capB = wOnHere; break; }
      prev = cur;
      cur = nxt;
    }

    const len = cells.length;
    const caps = len === 1 ? capA : (capA + capB);
    chains.push({
      id, cells, len, target: conflict ? -1 : target, clueCell,
      endA: i, endB, capA, capB, caps,
    });
  }
  const res = { chains, chainOf };
  if (stepCache) stepCache.wwChains = res;
  return res;
}

/** Count land vertices reachable from `seeds` without crossing Water, OFF, `banEdge`, or incompatible clues (capped at `chain.target`). */
function countReachableLand(P, st, chain, seeds, banEdge = -1) {
  const { N, ed, nb, wwIsWater, wwNum } = P;
  const { e, cell } = st;
  ensureWwrScratch(N);
  const stamp = nextReachStamp();
  const q = wwrReachQ;
  for (let k = 0; k < chain.cells.length; k++) wwrReachStamp[chain.cells[k]] = stamp;
  let qh = 0, qt = 0;
  for (let k = 0; k < seeds.length; k++) q[qt++] = seeds[k];
  let reach = chain.len;
  const target = chain.target;

  while (qh < qt && reach < target) {
    const u = q[qh++];
    const u4 = u * 4;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || x === banEdge || e[x] === E_OFF) continue;
      const v = nb[u4 + d];
      if (wwrReachStamp[v] === stamp || wwIsWater[v] || cell[v] === OFF) continue;
      const vn = wwNum[v];
      if (vn > 0 && vn !== target) continue;
      // Don't enter a land vertex that already has 2 ON edges unless via one of its ON edges
      if (e[x] !== E_ON) {
        const v4 = v * 4;
        let vOn = 0;
        for (let dd = 0; dd < 4; dd++) {
          const vx = ed[v4 + dd];
          if (vx >= 0 && e[vx] === E_ON) vOn++;
        }
        if (vOn >= 2) continue;
      }
      wwrReachStamp[v] = stamp;
      reach++;
      q[qt++] = v;
    }
  }
  return reach;
}

/** Rule 1 (Beginner, cost 2): Water max 2 in a row (WW-ON forbids 3rd water edge; isolated water with 0 open land exits is dead). */
export function findWwWaterMax2(P, st) {
  if (!P.hasWaterwalk) return [];
  const { ed, nb, wwIsWater, wwWaters } = P;
  const { e, cell } = st;
  const out = [];
  for (let wi = 0; wi < wwWaters.length; wi++) {
    const u = wwWaters[wi].cell;
    if (cell[u] === OFF) continue;
    const u4 = u * 4;
    let wwOn = 0, wwOnNeighbor = -1, landOpen = 0, unkWaterCount = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || e[x] === E_OFF) continue;
      const v = nb[u4 + d];
      if (wwIsWater[v]) {
        if (e[x] === E_ON) { wwOn++; wwOnNeighbor = v; }
        else unkWaterCount++;
      } else {
        landOpen++;
      }
    }
    if (unkWaterCount > 0 && (wwOn === 1 || (wwOn === 0 && landOpen === 0))) {
      const sets = [];
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x >= 0 && e[x] === E_UNKNOWN && wwIsWater[nb[u4 + d]]) sets.push(['e', x, E_OFF]);
      }
      out.push({
        sets,
        info: wwOn === 1
          ? { cell: u, otherWater: wwOnNeighbor, mode: 'pair' }
          : { cell: u, mode: 'trapped' },
      });
    }
  }
  return out;
}

/** Rule 2 (Beginner, cost 3): A `1` land clue must sit alone on land — cross out all open land edges touching it. */
export function findWwOneLand(P, st) {
  if (!P.hasWaterwalk || !P.wwOnes.length) return [];
  const { ed, nb, wwIsWater, wwOnes } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < wwOnes.length; k++) {
    const cell = wwOnes[k];
    const u4 = cell * 4;
    const sets = [];
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_UNKNOWN && !wwIsWater[nb[u4 + d]]) sets.push(['e', x, E_OFF]);
    }
    if (sets.length) out.push({ sets, info: { cell, n: 1 } });
  }
  return out;
}

/** Rule 2b (Beginner, cost 4): Directly adjacent land clues with different numbers cannot connect. */
export function findWwDiffAdj(P, st) {
  if (!P.hasWaterwalk || !P.wwDiffAdjEdges.length) return [];
  const { wwNum, edgeA, edgeB, wwDiffAdjEdges } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < wwDiffAdjEdges.length; k++) {
    const x = wwDiffAdjEdges[k];
    if (e[x] !== E_UNKNOWN) continue;
    const a = edgeA[x], b = edgeB[x];
    out.push({ sets: [['e', x, E_OFF]], info: { cell: a, cell2: b, n: wwNum[a], n2: wwNum[b], edge: x } });
  }
  return out;
}

/** Rule 3 (Beginner, cost 5): A numbered land stretch already at exact length `n` (>= 2) cannot extend onto more land. */
export function findWwExactCap(P, st, opts = null) {
  if (!P.hasWaterwalk) return [];
  const { ed, nb, wwIsWater } = P;
  const e = st.e;
  const { chains } = analyzeLandChains(P, st, opts);
  const out = [];
  for (const ch of chains) {
    if (ch.target < 2 || ch.len !== ch.target) continue;
    const canSelfClose = ch.len >= 4 && ch.capA === 0 && ch.capB === 0;
    const sets = [];
    const seen = new Set();
    const ends = [ch.endA, ch.endB];
    for (let ei = 0; ei < 2; ei++) {
      const u = ends[ei];
      const other = ends[1 - ei];
      if (ei === 0 ? ch.capA > 0 : ch.capB > 0) continue;
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x >= 0 && e[x] === E_UNKNOWN && !wwIsWater[nb[u4 + d]] && !seen.has(x)) {
          if (canSelfClose && nb[u4 + d] === other) continue;
          seen.add(x);
          sets.push(['e', x, E_OFF]);
        }
      }
    }
    if (sets.length) {
      out.push({ sets, info: { cell: ch.clueCell, n: ch.target, cells: ch.cells } });
    }
  }
  return out;
}

/** Rule 4 (Beginner, cost 5): An under-length numbered land stretch must grow on land (block premature water exit or take sole land step). */
export function findWwWaterExitBlock(P, st, opts = null) {
  if (!P.hasWaterwalk) return [];
  const { ed, nb, wwIsWater } = P;
  const e = st.e;
  const { chains } = analyzeLandChains(P, st, opts);
  const out = [];

  for (const ch of chains) {
    if (ch.target < 2 || ch.len >= ch.target || ch.caps >= 2) continue;
    if (ch.len === 1) {
      const u = ch.endA;
      const u4 = u * 4;
      if (ch.capA === 1) {
        const sets = [];
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && e[x] === E_UNKNOWN && wwIsWater[nb[u4 + d]]) sets.push(['e', x, E_OFF]);
        }
        if (sets.length) out.push({ sets, info: { cell: ch.clueCell, end: u, n: ch.target, len: 1, mode: 'blockWater' } });
      } else {
        let openLand = 0, lastLandE = -1;
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && e[x] !== E_OFF && !wwIsWater[nb[u4 + d]]) { openLand++; lastLandE = x; }
        }
        if (openLand === 1 && e[lastLandE] === E_UNKNOWN) {
          out.push({ sets: [['e', lastLandE, E_ON]], info: { cell: ch.clueCell, end: u, n: ch.target, len: 1, mode: 'soleLand' } });
        }
      }
      continue;
    }

    const hasOpenLand = (u) => {
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x >= 0 && e[x] === E_UNKNOWN && !wwIsWater[nb[u4 + d]]) return true;
      }
      return false;
    };
    const canGrowA = ch.capA === 0 && hasOpenLand(ch.endA);
    const canGrowB = ch.capB === 0 && hasOpenLand(ch.endB);
    const blockWaterAt = (u) => {
      const u4 = u * 4;
      const sets = [];
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x >= 0 && e[x] === E_UNKNOWN && wwIsWater[nb[u4 + d]]) sets.push(['e', x, E_OFF]);
      }
      if (sets.length) {
        out.push({ sets, info: { cell: ch.clueCell, end: u, n: ch.target, len: ch.len, cells: ch.cells, mode: 'blockWater' } });
      }
    };
    if (!canGrowA && ch.capB === 0) blockWaterAt(ch.endB);
    if (!canGrowB && ch.capA === 0) blockWaterAt(ch.endA);
  }
  return out;
}

/** Rule 5 (Medium, cost 11): Block land-land edges that merge different numbers, overshoot `n`, or close a wrong-length all-land loop. */
export function findWwDiffMerge(P, st, opts = null) {
  if (!P.hasWaterwalk) return [];
  const { edgeA, edgeB, wwLandEdges } = P;
  const e = st.e;
  const { chains, chainOf } = analyzeLandChains(P, st, opts);
  if (!chains.length) return [];
  const out = [];

  for (let ei = 0; ei < wwLandEdges.length; ei++) {
    const x = wwLandEdges[ei];
    if (e[x] !== E_UNKNOWN) continue;
    const a = edgeA[x], b = edgeB[x];
    const ca = chainOf[a], cb = chainOf[b];
    if (ca < 0 && cb < 0) continue;

    if (ca === cb) {
      const ch = chains[ca];
      if (ch.target > 0 && ch.len !== ch.target) {
        out.push({
          sets: [['e', x, E_OFF]],
          info: { mode: 'badLoop', cell: ch.clueCell, n: ch.target, len: ch.len, edge: x, cells: ch.cells },
        });
      }
      continue;
    }

    const chA = ca >= 0 ? chains[ca] : null;
    const chB = cb >= 0 ? chains[cb] : null;
    const ta = chA ? chA.target : 0;
    const tb = chB ? chB.target : 0;
    if (ta < 0 || tb < 0) continue;
    if (ta > 0 && tb > 0 && ta !== tb) {
      out.push({
        sets: [['e', x, E_OFF]],
        info: { mode: 'diffNum', cell: chA.clueCell, cell2: chB.clueCell, n: ta, n2: tb, edge: x },
      });
      continue;
    }
    const target = ta || tb;
    if (target > 0) {
      const la = chA ? chA.len : 1;
      const lb = chB ? chB.len : 1;
      if (la + lb > target) {
        const main = ta > 0 ? chA : chB;
        out.push({
          sets: [['e', x, E_OFF]],
          info: {
            mode: 'overshoot',
            cell: main.clueCell,
            n: target,
            sum: la + lb,
            edge: x,
            cells: [...(chA ? chA.cells : [a]), ...(chB ? chB.cells : [b])],
          },
        });
      }
    }
  }
  return out;
}

/** Rule 6 (Medium, cost 13): Block land-land merge of two already-water-capped chains whose combined length is still < `n`. */
export function findWwShortMerge(P, st, opts = null) {
  if (!P.hasWaterwalk) return [];
  const { edgeA, edgeB, wwLandEdges } = P;
  const e = st.e;
  const { chains, chainOf } = analyzeLandChains(P, st, opts);
  if (!chains.length) return [];
  const out = [];

  for (let ei = 0; ei < wwLandEdges.length; ei++) {
    const x = wwLandEdges[ei];
    if (e[x] !== E_UNKNOWN) continue;
    const a = edgeA[x], b = edgeB[x];
    const ca = chainOf[a], cb = chainOf[b];
    if (ca < 0 || cb < 0 || ca === cb) continue;
    const chA = chains[ca], chB = chains[cb];
    const ta = chA.target, tb = chB.target;
    if (ta < 0 || tb < 0 || (ta > 0 && tb > 0 && ta !== tb)) continue;
    const target = ta || tb;
    if (target <= 0) continue;
    const sum = chA.len + chB.len;
    if (sum < target && chA.caps + chB.caps >= 2) {
      const main = ta > 0 ? chA : chB;
      out.push({
        sets: [['e', x, E_OFF]],
        info: {
          cell: main.clueCell,
          n: target,
          sum,
          edge: x,
          cells: [...chA.cells, ...chB.cells],
        },
      });
    }
  }
  return out;
}

/** Rule 6b (Medium, cost 14): If no pair of open land neighbors can legally join through an untouched clue `n`, it must use its sole open water exit. */
export function findWwForcedWaterExit(P, st, opts = null) {
  if (!P.hasWaterwalk) return [];
  const { ed, nb, wwIsWater } = P;
  const e = st.e;
  const { chains, chainOf } = analyzeLandChains(P, st, opts);
  const out = [];
  const R_OVER = 1, R_SHORT = 2, R_LOOP = 4, R_DIFF = 8;

  for (const ch of chains) {
    if (ch.target < 2 || ch.len !== 1 || ch.capA !== 0) continue;
    const u = ch.endA;
    const u4 = u * 4;
    const wEdges = [];
    const lEdges = [];
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;
      const v = nb[u4 + d];
      if (wwIsWater[v]) wEdges.push(x);
      else lEdges.push({ x, v });
    }
    if (wEdges.length !== 1 || lEdges.length < 2) continue;

    // Check if ANY pair of open land neighbors can legally join through u without violating target
    let anyTwoLandOk = false;
    let reasons = 0;
    for (let i = 0; i < lEdges.length && !anyTwoLandOk; i++) {
      const ci = chainOf[lEdges[i].v];
      const chi = ci >= 0 ? chains[ci] : null;
      if (chi && (chi.target < 0 || (chi.target > 0 && chi.target !== ch.target))) {
        reasons |= R_DIFF;
        continue;
      }
      const li = chi ? chi.len : 1;
      for (let j = i + 1; j < lEdges.length; j++) {
        const cj = chainOf[lEdges[j].v];
        const chj = cj >= 0 ? chains[cj] : null;
        if (chj && (chj.target < 0 || (chj.target > 0 && chj.target !== ch.target))) {
          reasons |= R_DIFF;
          continue;
        }
        if (ci >= 0 && ci === cj) {
          // Closing u into both ends of one chain forms an all-land loop of length li + 1
          if (chi.caps === 0 && li + 1 === ch.target) { anyTwoLandOk = true; break; }
          reasons |= R_LOOP;
          continue;
        }
        const lj = chj ? chj.len : 1;
        if (1 + li + lj <= ch.target) {
          const caps = (chi ? chi.caps : 0) + (chj ? chj.caps : 0);
          if (!(caps >= 2 && 1 + li + lj < ch.target)) { anyTwoLandOk = true; break; }
          reasons |= R_SHORT;
        } else {
          reasons |= R_OVER;
        }
      }
    }
    if (!anyTwoLandOk) {
      const mode = reasons === R_OVER ? 'overshoot'
        : reasons === R_SHORT ? 'shortMerge'
        : reasons === R_LOOP ? 'badLoop'
        : reasons === R_DIFF ? 'diffNum'
        : 'mixed';
      out.push({ sets: [['e', wEdges[0], E_ON]], info: { cell: u, n: ch.target, edge: wEdges[0], mode } });
    }
  }
  return out;
}

/** Rule 7 (Hard, cost 26): Extending into a land dot that completes length `n` requires a water exit (or valid all-land closure). */
export function findWwNoWaterEscape(P, st, opts = null) {
  if (!P.hasWaterwalk) return [];
  const { ed, nb, wwIsWater } = P;
  const e = st.e;
  const { chains, chainOf } = analyzeLandChains(P, st, opts);
  const out = [];

  const hasOpenWater = (u) => {
    const u4 = u * 4;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_UNKNOWN && wwIsWater[nb[u4 + d]]) return true;
    }
    return false;
  };
  const sharesOpenEdge = (u, v) => {
    const u4 = u * 4;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_UNKNOWN && nb[u4 + d] === v) return true;
    }
    return false;
  };

  for (const ch of chains) {
    if (ch.target < 2 || ch.len >= ch.target || ch.caps >= 2) continue;
    const ends = ch.len === 1 ? [[ch.endA, ch.capA, ch.endA, ch.capA]] : [
      [ch.endA, ch.capA, ch.endB, ch.capB],
      [ch.endB, ch.capB, ch.endA, ch.capA],
    ];
    for (const [u, capU, other, capOther] of ends) {
      if (ch.len > 1 && capU > 0) continue;
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || e[x] !== E_UNKNOWN) continue;
        const v = nb[u4 + d];
        if (wwIsWater[v]) continue;
        const cv = chainOf[v];
        if (cv === ch.id) continue;
        let lb = 1, newEnd = v, newEndCapped = false;
        if (cv >= 0) {
          const chV = chains[cv];
          if (chV.target < 0 || (chV.target > 0 && chV.target !== ch.target)) continue;
          lb = chV.len;
          if (chV.len === 1) {
            newEnd = v;
            newEndCapped = chV.capA > 0;
          } else {
            newEnd = chV.endA === v ? chV.endB : chV.endA;
            newEndCapped = chV.endA === v ? chV.capB > 0 : chV.capA > 0;
          }
        }
        if (ch.len + lb !== ch.target) continue;
        if (newEndCapped) continue;
        if (hasOpenWater(newEnd)) continue;
        // Could `newEnd` close directly into `other` to make a valid all-land loop of length `target`?
        if (ch.target >= 4 && capOther === 0 && (ch.len > 1 || capU === 0) && sharesOpenEdge(newEnd, other)) continue;
        out.push({
          sets: [['e', x, E_OFF]],
          info: { cell: ch.clueCell, n: ch.target, stepCell: newEnd, edge: x, cells: ch.cells },
        });
      }
    }
  }
  return out;
}

/** Rule 8 (Hard, cost 30): Land reachability forces a bottleneck land edge ON or forbids a starving water exit. */
export function findWwReachForce(P, st, opts = null) {
  if (!P.hasWaterwalk) return [];
  const { ed, nb, wwIsWater } = P;
  const e = st.e;
  const { chains } = analyzeLandChains(P, st, opts);
  const out = [];

  for (const ch of chains) {
    if (ch.target < 2 || ch.len >= ch.target || ch.caps >= 2) continue;

    // (a) Both ends uncapped (len >= 2): if exiting into water at one end leaves < target reachable from the other, forbid water there
    if (ch.len >= 2 && ch.capA === 0 && ch.capB === 0) {
      const checkWaterStarve = (u, other) => {
        const u4 = u * 4;
        const wEdges = [];
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && e[x] === E_UNKNOWN && wwIsWater[nb[u4 + d]]) wEdges.push(x);
        }
        if (!wEdges.length) return;
        const reachOther = countReachableLand(P, st, ch, [other]);
        if (reachOther < ch.target) {
          out.push({
            sets: wEdges.map((x) => ['e', x, E_OFF]),
            info: { mode: 'waterStarve', cell: ch.clueCell, end: u, n: ch.target, reach: reachOther, cells: ch.cells },
          });
        }
      };
      checkWaterStarve(ch.endA, ch.endB);
      checkWaterStarve(ch.endB, ch.endA);
    }

    // (b) Bottleneck land edge at an uncapped end: if crossing it out drops reachable land < target, draw it
    const seeds = [];
    if (ch.len === 1 ? ch.capA < 2 : ch.capA === 0) seeds.push(ch.endA);
    if (ch.len > 1 && ch.capB === 0) seeds.push(ch.endB);
    if (!seeds.length) continue;

    const seenE = new Set();
    for (const u of seeds) {
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || e[x] !== E_UNKNOWN || seenE.has(x) || wwIsWater[nb[u4 + d]]) continue;
        seenE.add(x);
        const reachWithout = countReachableLand(P, st, ch, seeds, x);
        if (reachWithout < ch.target) {
          out.push({
            sets: [['e', x, E_ON]],
            info: { mode: 'bridge', cell: ch.clueCell, end: u, n: ch.target, reach: reachWithout, edge: x, cells: ch.cells },
          });
        }
      }
    }
  }
  return out;
}

// Local degree-2 helper for Hard Water Walk rules (reversible via `saved` edge stack)
function closeWwDeg2(P, st, u, saved) {
  const { ed } = P;
  const e = st.e;
  const u4 = u * 4;
  let on = 0, unk = 0;
  for (let d = 0; d < 4; d++) {
    const x = ed[u4 + d];
    if (x < 0) continue;
    if (e[x] === E_ON) on++;
    else if (e[x] === E_UNKNOWN) unk++;
  }
  const mustVisit = P.fullBoard || on > 0 || (st.cell && st.cell[u] === LOOP);
  if (on > 2 || (mustVisit && on + unk < 2)) return { ok: false, stranded: u, over: on > 2 };
  if (on === 2 && unk > 0) {
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_UNKNOWN) { e[x] = E_OFF; saved.push(x); }
    }
  } else if (mustVisit && on + unk === 2 && unk > 0) {
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_UNKNOWN) { e[x] = E_ON; saved.push(x); }
    }
  }
  return { ok: true };
}

function anySavedOverDeg2(P, e, saved) {
  const ed = P.ed;
  for (let i = 0; i < saved.length; i++) {
    const x = saved[i];
    if (e[x] !== E_ON) continue;
    const a = P.edgeA[x], b = P.edgeB[x];
    for (let t = 0; t < 2; t++) {
      const u = t === 0 ? a : b;
      const u4 = u * 4;
      let deg = 0;
      for (let d = 0; d < 4; d++) {
        const y = ed[u4 + d];
        if (y >= 0 && e[y] === E_ON) deg++;
      }
      if (deg > 2) return u;
    }
  }
  return -1;
}

function hasWwPrematureLoop(P, e, startEdge) {
  const a = P.edgeA[startEdge], b = P.edgeB[startEdge];
  if (a < 0 || e[startEdge] !== E_ON) return false;
  let prev = a, cur = b, steps = 1;
  while (cur !== a && steps <= P.N) {
    const c4 = cur * 4;
    let deg = 0, nxt = -1;
    for (let d = 0; d < 4; d++) {
      const x = P.ed[c4 + d];
      if (x >= 0 && e[x] === E_ON) {
        deg++;
        const v = P.nb[c4 + d];
        if (v !== prev) nxt = v;
      }
    }
    if (deg !== 2 || nxt < 0) return false;
    prev = cur; cur = nxt; steps++;
  }
  if (cur !== a) return false;
  if (P.fullBoard && steps < P.activeCount) return true;
  let totalOn = 0;
  for (let x = 0; x < P.numEdges; x++) if (e[x] === E_ON) totalOn++;
  if (totalOn > steps) return true;
  ensureWwrScratch(P.N);
  const stamp = nextReachStamp();
  prev = a; cur = b; wwrReachStamp[a] = stamp;
  while (cur !== a) {
    wwrReachStamp[cur] = stamp;
    const c4 = cur * 4;
    for (let d = 0; d < 4; d++) {
      const x = P.ed[c4 + d];
      if (x >= 0 && e[x] === E_ON) {
        const v = P.nb[c4 + d];
        if (v !== prev) { prev = cur; cur = v; break; }
      }
    }
  }
  for (let k = 0; k < P.wwNums.length; k++) if (wwrReachStamp[P.wwNums[k].cell] !== stamp) return true;
  for (let k = 0; k < P.clueCells.length; k++) if (wwrReachStamp[P.clueCells[k]] !== stamp) return true;
  return false;
}

/**
 * Rule 9 (Hard, cost 28): Water Walk forced pair (`wwForcedPair`).
 *   - Mode A (`skipBroke`): skipping exit `x` at a 3-exit land clue/endpoint forces its other 2 exits ON,
 *     immediately violating Water Walk (short-capped < n, overshoot > n, number mismatch, or 3-water) -> draw `x`.
 *   - Mode B (`passThrough`): an unvisited 2-exit land dot adjacent to a numbered land stretch would
 *     immediately violate Water Walk if passed through -> cross out both exits.
 */
export function findWwForcedPair(P, st, opts = null) {
  if (!P.hasWaterwalk) return [];
  const { ed, nb, wwIsWater, wwLandCells } = P;
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const { chains, chainOf } = analyzeLandChains(P, st, opts);
  const out = [];
  const seen = new Set();
  const saved = [];
  const undo = () => { while (saved.length) e[saved.pop()] = E_UNKNOWN; };

  const testedU = new Set();
  for (const ch of chains) {
    if (ch.target < 2 || ch.len >= ch.target || ch.caps >= 2) continue;
    const ends = ch.len === 1 ? [ch.endA] : [ch.endA, ch.endB];
    for (const u of ends) {
      if (testedU.has(u)) continue;
      testedU.add(u);
      const u4 = u * 4;
      let onCnt = 0;
      const unkEdges = [];
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0) continue;
        if (e[x] === E_ON) onCnt++;
        else if (e[x] === E_UNKNOWN) unkEdges.push(x);
      }
      if (onCnt + unkEdges.length !== 3) continue;
      for (let i = 0; i < unkEdges.length; i++) {
        const x = unkEdges[i];
        if (seen.has(x)) continue;
        saved.length = 0;
        e[x] = E_OFF;
        saved.push(x);
        const r = closeWwDeg2(P, st, u, saved);
        const overV = r.ok ? anySavedOverDeg2(P, e, saved) : -1;
        const broke = (r.ok && overV < 0) ? waterwalkContradiction(P, st) : null;
        undo();
        if (broke && broke.kind === 'waterwalk') {
          seen.add(x);
          out.push({
            sets: [['e', x, E_ON]],
            info: {
              mode: 'skipBroke',
              cell: ch.clueCell,
              end: u,
              n: ch.target,
              edge: x,
              broke,
              cells: ch.cells,
            },
          });
          if (fast) return out;
        }
      }
    }
  }

  for (let li = 0; li < wwLandCells.length; li++) {
    const v = wwLandCells[li];
    if (st.cell[v] === OFF || st.cell[v] === LOOP) continue;
    const v4 = v * 4;
    let onCnt = 0;
    const unk = [];
    let touchesNum = false;
    for (let d = 0; d < 4; d++) {
      const x = ed[v4 + d];
      if (x < 0) continue;
      if (e[x] === E_ON) onCnt++;
      else if (e[x] === E_UNKNOWN) {
        unk.push(x);
        const nbv = nb[v4 + d];
        if (!wwIsWater[nbv] && chainOf[nbv] >= 0 && chains[chainOf[nbv]].target > 0) touchesNum = true;
      }
    }
    if (onCnt !== 0 || unk.length !== 2 || !touchesNum) continue;
    if (seen.has(unk[0]) && seen.has(unk[1])) continue;
    saved.length = 0;
    e[unk[0]] = E_ON; saved.push(unk[0]);
    e[unk[1]] = E_ON; saved.push(unk[1]);
    const overV = anySavedOverDeg2(P, e, saved);
    const broke = overV < 0 ? waterwalkContradiction(P, st) : null;
    undo();
    if (broke && broke.kind === 'waterwalk') {
      seen.add(unk[0]); seen.add(unk[1]);
      out.push({
        sets: [['e', unk[0], E_OFF], ['e', unk[1], E_OFF]],
        info: {
          mode: 'passThrough',
          cell: broke.cell,
          passCell: v,
          n: broke.n,
          edges: unk,
          broke,
        },
      });
      if (fast) return out;
    }
  }
  return out;
}

/**
 * Rule 10 (Hard, cost 34): Water Walk exact-length trap (`wwExactTrap`).
 * Extending a land stretch to exact length `n` (either by taking land edge `x`, or by skipping `x` at a 3-exit
 * dot so its other two exits complete `n`) immediately forces all remaining land exits off both ends and forces
 * any unique water exit ON; if that strands a required/visited dot, creates 3 consecutive water tiles, or closes
 * a premature mini-loop, rule out that choice.
 */
export function findWwExactTrap(P, st, opts = null) {
  if (!P.hasWaterwalk) return [];
  const { ed, nb, wwIsWater } = P;
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const { chains } = analyzeLandChains(P, st, opts);
  const out = [];
  const seen = new Set();
  const saved = [];
  const undo = () => { while (saved.length) e[saved.pop()] = E_UNKNOWN; };

  const applyExactCapAndCheck = () => {
    const { chains: curChains } = analyzeLandChains(P, st, { skipChainOf: true });
    let cappedAny = false;
    const touchedVerts = new Set();
    for (let ci = 0; ci < curChains.length; ci++) {
      const c = curChains[ci];
      if (c.target < 2 || c.len !== c.target) continue;
      const canSelfClose = c.len >= 4 && c.capA === 0 && c.capB === 0;
      const ends = [[c.endA, c.capA, c.endB], [c.endB, c.capB, c.endA]];
      for (let ei = 0; ei < 2; ei++) {
        const u = ends[ei][0], capU = ends[ei][1], other = ends[ei][2];
        if (capU > 0) continue;
        const u4 = u * 4;
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && e[x] === E_UNKNOWN && !wwIsWater[nb[u4 + d]]) {
            if (canSelfClose && nb[u4 + d] === other) continue;
            e[x] = E_OFF;
            saved.push(x);
            cappedAny = true;
            touchedVerts.add(u);
            touchedVerts.add(nb[u4 + d]);
          }
        }
      }
    }
    if (!cappedAny) return null;

    const extraOn = [];
    const seenExtra = new Set();
    for (const v of touchedVerts) {
      const before = saved.length;
      const r = closeWwDeg2(P, st, v, saved);
      if (!r.ok) return { kind: r.over ? 'threeLines' : 'stranded', cell: r.stranded };
      for (let i = before; i < saved.length; i++) {
        const sx = saved[i];
        if (e[sx] === E_ON && !seenExtra.has(sx)) { seenExtra.add(sx); extraOn.push(sx); }
      }
    }
    for (let ei = 0; ei < extraOn.length && ei < 12; ei++) {
      const ex = extraOn[ei];
      const ends = [P.edgeA[ex], P.edgeB[ex]];
      for (let t = 0; t < 2; t++) {
        const before = saved.length;
        const r = closeWwDeg2(P, st, ends[t], saved);
        if (!r.ok) return { kind: r.over ? 'threeLines' : 'stranded', cell: r.stranded };
        for (let i = before; i < saved.length; i++) {
          const sx = saved[i];
          if (e[sx] === E_ON && !seenExtra.has(sx)) { seenExtra.add(sx); extraOn.push(sx); }
        }
      }
    }
    const overV = anySavedOverDeg2(P, e, saved);
    if (overV >= 0) return { kind: 'threeLines', cell: overV };
    const wwBroke = waterwalkContradiction(P, st);
    if (wwBroke) return wwBroke;
    for (let i = 0; i < saved.length; i++) {
      const sx = saved[i];
      if (e[sx] === E_ON && hasWwPrematureLoop(P, e, sx)) return { kind: 'earlyClose', edge: sx };
    }
    return null;
  };

  for (const ch of chains) {
    if (ch.target < 2 || ch.len >= ch.target || ch.caps >= 2) continue;
    const ends = ch.len === 1 ? [ch.endA] : [ch.endA, ch.endB];
    for (const u of ends) {
      const u4 = u * 4;
      let onCnt = 0;
      const unkEdges = [];
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0) continue;
        if (e[x] === E_ON) onCnt++;
        else if (e[x] === E_UNKNOWN) unkEdges.push({ x, v: nb[u4 + d] });
      }

      // Mode A: taking land edge x completes length n -> exact-cap trap
      for (let i = 0; i < unkEdges.length; i++) {
        const { x, v } = unkEdges[i];
        if (wwIsWater[v] || seen.has(x)) continue;
        saved.length = 0;
        e[x] = E_ON;
        saved.push(x);
        const r1 = closeWwDeg2(P, st, u, saved);
        const r2 = r1.ok ? closeWwDeg2(P, st, v, saved) : r1;
        const broke = (r2.ok && anySavedOverDeg2(P, e, saved) < 0) ? applyExactCapAndCheck() : null;
        undo();
        if (broke) {
          seen.add(x);
          out.push({
            sets: [['e', x, E_OFF]],
            info: {
              mode: 'stepComplete',
              cell: ch.clueCell,
              end: u,
              stepCell: v,
              n: ch.target,
              edge: x,
              broke,
              cells: ch.cells,
            },
          });
          if (fast) return out;
        }
      }

      // Mode B: skipping x at a 3-exit end forces its other 2 exits ON, completing length n -> exact-cap trap
      if (onCnt + unkEdges.length === 3) {
        for (let i = 0; i < unkEdges.length; i++) {
          const { x } = unkEdges[i];
          if (seen.has(x)) continue;
          saved.length = 0;
          e[x] = E_OFF;
          saved.push(x);
          const r = closeWwDeg2(P, st, u, saved);
          let ok = r.ok;
          if (ok) {
            const baseLen = saved.length;
            for (let si = 0; si < baseLen && ok; si++) {
              const sx = saved[si];
              if (e[sx] !== E_ON) continue;
              if (!closeWwDeg2(P, st, P.edgeA[sx], saved).ok || !closeWwDeg2(P, st, P.edgeB[sx], saved).ok) ok = false;
            }
          }
          const broke = (ok && anySavedOverDeg2(P, e, saved) < 0) ? applyExactCapAndCheck() : null;
          undo();
          if (broke) {
            seen.add(x);
            out.push({
              sets: [['e', x, E_ON]],
              info: {
                mode: 'skipComplete',
                cell: ch.clueCell,
                end: u,
                n: ch.target,
                edge: x,
                broke,
                cells: ch.cells,
              },
            });
            if (fast) return out;
          }
        }
      }
    }
  }
  return out;
}

export const WATERWALK_RULES = [
  { id: 'wwWaterMax2', tier: 'Beginner', weight: 2, label: 'a loop cannot visit 3 consecutive water tiles (and a water tile with no open land neighbors cannot be visited)', find: findWwWaterMax2, waterwalkOnly: true },
  { id: 'wwOneLand', tier: 'Beginner', weight: 3, label: 'a 1 clue must sit alone on land between two water exits, so all adjacent land edges are crossed out', find: findWwOneLand, waterwalkOnly: true },
  { id: 'wwDiffAdj', tier: 'Beginner', weight: 4, label: 'two directly adjacent land clues with different numbers cannot connect', find: findWwDiffAdj, waterwalkOnly: true },
  { id: 'wwExactCap', tier: 'Beginner', weight: 5, label: 'a numbered land stretch that already has all n land dots cannot extend onto another land dot', find: findWwExactCap, waterwalkOnly: true },
  { id: 'wwWaterExitBlock', tier: 'Beginner', weight: 6, label: 'an under-length land stretch capped on one end must continue onto land (blocking premature water exits or forcing its sole land edge)', find: findWwWaterExitBlock, waterwalkOnly: true },
  { id: 'wwDiffMerge', tier: 'Medium', weight: 11, label: 'cross out any land edge that would join different numbers, overshoot n, or close an invalid all-land loop', find: findWwDiffMerge, waterwalkOnly: true },
  { id: 'wwShortMerge', tier: 'Medium', weight: 13, label: 'two already water-capped land stretches cannot connect if their combined length is still less than n', find: findWwShortMerge, waterwalkOnly: true },
  { id: 'wwForcedWaterExit', tier: 'Medium', weight: 14, label: 'if no two open land neighbors can legally join through an untouched clue n, it must take its only open water exit', find: findWwForcedWaterExit, waterwalkOnly: true },
  { id: 'wwNoWaterEscape', tier: 'Hard', weight: 26, label: 'extending onto a land dot that completes length n requires an open water neighbor there (or valid all-land loop closure) to stop the stretch', find: findWwNoWaterEscape, waterwalkOnly: true },
  { id: 'wwForcedPair', tier: 'Hard', weight: 28, label: 'skipping an exit at a 3-exit land clue/end (or passing through a 2-exit land dot) immediately violates a Water Walk length or water rule', find: findWwForcedPair, waterwalkOnly: true },
  { id: 'wwReachForce', tier: 'Hard', weight: 30, label: 'a numbered land stretch must take any bottleneck land edge (and avoid any water exit) needed to keep at least n land dots reachable', find: findWwReachForce, waterwalkOnly: true },
  { id: 'wwExactTrap', tier: 'Hard', weight: 34, label: 'completing a length-n land stretch forces all other land exits off both ends, which strands a neighbor, makes 3 consecutive water tiles, or closes a mini-loop', find: findWwExactTrap, waterwalkOnly: true },
];

const EASY_WW_RULES = [
  ['wwWaterMax2', findWwWaterMax2],
  ['wwOneLand', findWwOneLand],
  ['wwDiffAdj', findWwDiffAdj],
  ['wwExactCap', findWwExactCap],
  ['wwWaterExitBlock', findWwWaterExitBlock],
];
const MED_WW_RULES = [
  ['wwDiffMerge', findWwDiffMerge],
  ['wwShortMerge', findWwShortMerge],
  ['wwForcedWaterExit', findWwForcedWaterExit],
];

/** Fast easy-rule hook for `imagineTrace` / `imagineChain`. */
export function findEasyWaterwalkStep(P, st, tryEmit) {
  const opts = { stepCache: {}, skipChainOf: true };
  for (let r = 0; r < EASY_WW_RULES.length; r++) {
    const [id, fn] = EASY_WW_RULES[r];
    const hits = fn(P, st, opts);
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      const em = tryEmit(id, h.sets, h.info);
      if (em) return em;
    }
  }
  return null;
}

/** Medium-rule hook allowed inside Expert `imagineChain`. */
export function findMediumWaterwalkStep(P, st, tryEmit) {
  const opts = { stepCache: {}, useScratchChainOf: true };
  for (let r = 0; r < MED_WW_RULES.length; r++) {
    const [id, fn] = MED_WW_RULES[r];
    const hits = fn(P, st, opts);
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      const em = tryEmit(id, h.sets, h.info);
      if (em) return em;
    }
  }
  return null;
}

function explainWaterwalkStep(P, step, { cellName, describeMarks, roles, nudgeRoles }) {
  const { rule, info = {}, targets } = step;
  const marks = describeMarks(P, targets);
  const addClue = (c) => { if (c >= 0) { roles.clue.push(c); nudgeRoles.clue.push(c); } };
  const addFocus = (c) => { if (c >= 0) { roles.focus.push(c); nudgeRoles.focus.push(c); } };

  switch (rule) {
    case 'wwWaterMax2':
      addFocus(info.cell);
      if (info.otherWater >= 0) addFocus(info.otherWater);
      if (info.mode === 'trapped') {
        return {
          nudge: 'Check the highlighted water tile — can the loop visit it without crossing 3 water tiles in a row?',
          text: `The highlighted water tile has no open land neighbors, so visiting it would force at least 3 consecutive water tiles — ${marks}.`,
        };
      }
      return {
        nudge: 'Count how many consecutive water tiles the loop already crosses here.',
        text: `The loop already crosses 2 consecutive water tiles here, so it cannot continue onto a third water tile — ${marks}.`,
      };
    case 'wwOneLand':
      addClue(info.cell);
      return {
        nudge: 'Check how many consecutive land dots the highlighted 1 allows.',
        text: `The highlighted 1 must sit alone on land between two water exits, so it cannot connect to any land neighbor — ${marks}.`,
      };
    case 'wwDiffAdj':
      addClue(info.cell);
      addClue(info.cell2);
      return {
        nudge: `Can the adjacent ${info.n} and ${info.n2} share the same land section?`,
        text: `Adjacent land clues ${info.n} and ${info.n2} have different section lengths, so they cannot connect directly — ${marks}.`,
      };
    case 'wwExactCap':
      addClue(info.cell);
      if (info.cells) for (const c of info.cells) if (c !== info.cell) roles.path.push(c);
      return {
        nudge: `Count how many consecutive land dots the highlighted ${info.n} already spans.`,
        text: `This land section already has all ${info.n} land dots, so it cannot grow onto another land dot — ${marks}.`,
      };
    case 'wwWaterExitBlock':
      addClue(info.cell);
      if (info.end >= 0 && info.end !== info.cell) addFocus(info.end);
      if (info.cells) for (const c of info.cells) if (c !== info.cell) roles.path.push(c);
      if (info.mode === 'soleLand') {
        return {
          nudge: `Check which land neighbors the highlighted ${info.n} can still reach.`,
          text: `The highlighted ${info.n} needs at least 2 consecutive land dots and only has one open land neighbor left — ${marks}.`,
        };
      }
      return {
        nudge: `Check whether this land stretch already has enough dots for the highlighted ${info.n}.`,
        text: `This land section only has ${info.len} of ${info.n} dots and cannot grow from the other end, so it cannot exit into water here — ${marks}.`,
      };
    case 'wwDiffMerge':
      addClue(info.cell);
      if (info.cell2 >= 0) addClue(info.cell2);
      if (info.cells) for (const c of info.cells) if (c !== info.cell && c !== info.cell2) roles.path.push(c);
      if (info.mode === 'diffNum') {
        return {
          nudge: `Look between the highlighted ${info.n} and ${info.n2} — can they share one land stretch?`,
          text: `Connecting these two land stretches would put ${info.n} and ${info.n2} on the same land section — ${marks}.`,
        };
      }
      if (info.mode === 'badLoop') {
        return {
          nudge: `Count the land dots if the highlighted ${info.n} stretch closed directly.`,
          text: `Closing this land stretch directly would form an all-land loop of ${info.len} dots (not ${info.n}) — ${marks}.`,
        };
      }
      return {
        nudge: `Count how many land dots would join together around the highlighted ${info.n}.`,
        text: `Connecting these two land stretches would make ${info.sum} consecutive land dots, overshooting ${info.n} — ${marks}.`,
      };
    case 'wwShortMerge':
      addClue(info.cell);
      if (info.cells) for (const c of info.cells) if (c !== info.cell) roles.path.push(c);
      return {
        nudge: `Check the total length if these two water-capped land stretches connected for ${info.n}.`,
        text: `Both land stretches already touch water, so joining them would seal a section of only ${info.sum} land dots (short of ${info.n}) — ${marks}.`,
      };
    case 'wwForcedWaterExit':
      addClue(info.cell);
      if (info.mode === 'shortMerge') {
        return {
          nudge: `Check whether connecting the highlighted ${info.n} to two water-capped land neighbors would reach ${info.n} dots.`,
          text: `Connecting the highlighted ${info.n} to two land neighbors would seal a water-capped stretch shorter than ${info.n} land dots, so it must use its only open water exit — ${marks}.`,
        };
      }
      if (info.mode === 'badLoop') {
        return {
          nudge: `Check what happens if the highlighted ${info.n} connects to both ends of that land stretch.`,
          text: `Connecting the highlighted ${info.n} to both ends of that land stretch would close an invalid all-land loop, so it must use its only open water exit — ${marks}.`,
        };
      }
      if (info.mode === 'diffNum') {
        return {
          nudge: `Check whether two open land neighbors can connect through the highlighted ${info.n} without clashing with another number.`,
          text: `Connecting the highlighted ${info.n} to two land neighbors would clash with a different land clue, so it must use its only open water exit — ${marks}.`,
        };
      }
      if (info.mode === 'mixed') {
        return {
          nudge: `Check whether any two open land neighbors can legally connect through the highlighted ${info.n}.`,
          text: `No pair of open land neighbors can legally join through the highlighted ${info.n} to make a valid ${info.n}-dot land stretch, so it must use its only open water exit — ${marks}.`,
        };
      }
      return {
        nudge: `Check whether the highlighted ${info.n} can connect to two land neighbors without overshooting ${info.n}.`,
        text: `Connecting the highlighted ${info.n} to two land neighbors would exceed ${info.n} land dots, so it must use its only open water exit — ${marks}.`,
      };
    case 'wwNoWaterEscape':
      addClue(info.cell);
      addFocus(info.stepCell);
      if (info.cells) for (const c of info.cells) if (c !== info.cell) roles.path.push(c);
      return {
        nudge: `Check whether the highlighted ${info.n} could exit into water after reaching ${cellName(P, info.stepCell)}.`,
        text: `Extending onto ${cellName(P, info.stepCell)} would complete ${info.n} land dots, but ${cellName(P, info.stepCell)} has no open water neighbor to stop the stretch — ${marks}.`,
      };
    case 'wwReachForce':
      addClue(info.cell);
      if (info.end >= 0 && info.end !== info.cell) addFocus(info.end);
      if (info.cells) for (const c of info.cells) if (c !== info.cell) roles.path.push(c);
      if (info.mode === 'waterStarve') {
        return {
          nudge: `Count how many land dots remain reachable for the highlighted ${info.n} if this end enters water.`,
          text: `If this end exited into water, at most ${info.reach} land dots would remain reachable from the other end (short of ${info.n}) — ${marks}.`,
        };
      }
      return {
        nudge: `Count how many land dots remain reachable for the highlighted ${info.n} without this edge.`,
        text: `Without this edge, at most ${info.reach} land dots are reachable for the highlighted ${info.n} — ${marks}.`,
      };
    case 'wwForcedPair': {
      const bk = info.broke || {};
      addClue(info.cell);
      if (info.cells) for (const c of info.cells) if (c !== info.cell) roles.path.push(c);
      const outcome = bk.mode === 'short'
        ? `caps the ${bk.n}-land section at ${bk.got} (short of ${bk.n})`
        : bk.mode === 'over'
          ? `pushes the ${bk.n}-land section to ${bk.got} (over ${bk.n})`
          : bk.mode === 'mismatch'
            ? `connects ${bk.n} and ${bk.n2} on the same land section`
            : bk.mode === 'water3'
              ? 'forces 3 consecutive water tiles'
              : `violates the highlighted ${info.n}`;
      if (info.mode === 'passThrough') {
        addFocus(info.passCell);
        return {
          nudge: `Check what happens to the highlighted ${bk.n || info.n} if the loop passes through ${cellName(P, info.passCell)}.`,
          text: `${cellName(P, info.passCell)} only has two open exits; passing through it ${outcome} — ${marks}.`,
        };
      }
      if (info.end >= 0 && info.end !== info.cell) addFocus(info.end);
      return {
        nudge: `Check what happens to the highlighted ${info.n} if ${cellName(P, info.end)} skips this exit and takes its other two.`,
        text: `Skipping this exit at ${cellName(P, info.end)} forces both of its other exits, which ${outcome} — ${marks}.`,
      };
    }
    case 'wwExactTrap': {
      const bk = info.broke || {};
      addClue(info.cell);
      if (info.cells) for (const c of info.cells) if (c !== info.cell) roles.path.push(c);
      if (info.end >= 0 && info.end !== info.cell) addFocus(info.end);
      if (bk.cell >= 0) roles.problem.push(bk.cell);
      const why = bk.kind === 'stranded'
        ? `stranding ${cellName(P, bk.cell)} with fewer than 2 exits`
        : bk.kind === 'threeLines'
          ? `forcing a 3-way branch at ${cellName(P, bk.cell)}`
          : bk.kind === 'earlyClose'
            ? 'closing a premature mini-loop'
            : bk.mode === 'water3'
              ? `forcing 3 consecutive water tiles at ${cellName(P, bk.cell)}`
              : bk.mode === 'short'
                ? `capping the ${bk.n}-land section at ${bk.got} (short of ${bk.n})`
                : `breaking the Water Walk clue at ${cellName(P, bk.cell)}`;
      if (info.mode === 'stepComplete') {
        if (info.stepCell >= 0) addFocus(info.stepCell);
        return {
          nudge: `Check what happens to the neighbors if the highlighted ${info.n} completes its land section onto ${cellName(P, info.stepCell)}.`,
          text: `Stepping onto ${cellName(P, info.stepCell)} completes all ${info.n} land dots and cuts off every other land exit from the stretch, ${why} — ${marks}.`,
        };
      }
      return {
        nudge: `Check what happens if ${cellName(P, info.end)} skips this exit and completes the highlighted ${info.n}.`,
        text: `Skipping this exit at ${cellName(P, info.end)} forces its other two exits, completing all ${info.n} land dots and cutting off every other land exit from the stretch, ${why} — ${marks}.`,
      };
    }
    default:
      return null;
  }
}

function describeWaterwalkChainStep(P, s, { cellName }) {
  const inf = s.info || {};
  switch (s.rule) {
    case 'wwWaterMax2':
      return inf.mode === 'trapped'
        ? `the water tile at ${cellName(P, inf.cell)} has no land exit and cannot be visited`
        : `the 2-water run at ${cellName(P, inf.cell)} cannot extend onto a third water tile`;
    case 'wwOneLand':
      return `the 1 at ${cellName(P, inf.cell)} must exit directly into water`;
    case 'wwDiffAdj':
      return `adjacent ${inf.n} and ${inf.n2} cannot connect`;
    case 'wwExactCap':
      return `the ${inf.n} land section at ${cellName(P, inf.cell)} is complete and must exit into water`;
    case 'wwWaterExitBlock':
      return `the ${inf.n} land section at ${cellName(P, inf.cell)} must stay on land`;
    case 'wwDiffMerge':
      return inf.mode === 'diffNum'
        ? `the ${inf.n} and ${inf.n2} land stretches cannot connect`
        : `the ${inf.n} land section at ${cellName(P, inf.cell)} cannot overshoot`;
    case 'wwShortMerge':
      return `two water-capped stretches cannot merge short of ${inf.n}`;
    case 'wwForcedWaterExit':
      return `the ${inf.n} at ${cellName(P, inf.cell)} must use its only open water exit`;
    default:
      return null;
  }
}

export const waterwalkRules = {
  rules: WATERWALK_RULES,
  explain: explainWaterwalkStep,
  describeChainStep: describeWaterwalkChainStep,
  describeCloseTarget(P, info, { cellName }) {
    const w = info.wwIdx !== undefined && info.wwIdx >= 0 && P.waterwalk ? P.waterwalk[info.wwIdx] : null;
    if (!w) return null;
    if (w.n === 0) {
      return {
        label: `the water tile at ${cellName(P, w.cell)} (more than 2 consecutive water tiles)`,
        shortLabel: `the water tile at ${cellName(P, w.cell)}`,
        cells: [w.cell],
      };
    }
    return {
      label: `the Water Walk ${w.n} at ${cellName(P, w.cell)}`,
      shortLabel: `the ${w.n} at ${cellName(P, w.cell)}`,
      cells: [w.cell],
    };
  },
  describeBroke(P, broke, { cellName }) {
    if (broke.kind !== 'waterwalk') return null;
    if (broke.mode === 'water3') {
      return { text: `the loop crosses more than 2 consecutive water tiles at ${cellName(P, broke.cell)}`, cells: [broke.cell], area: [] };
    }
    if (broke.mode === 'over') {
      return { text: `the land section through ${broke.n} at ${cellName(P, broke.cell)} reaches ${broke.got} (> ${broke.n})`, cells: [broke.cell], area: [] };
    }
    if (broke.mode === 'short') {
      return { text: `the land section through ${broke.n} at ${cellName(P, broke.cell)} is capped at ${broke.got} (< ${broke.n})`, cells: [broke.cell], area: [] };
    }
    if (broke.mode === 'mismatch') {
      return { text: `different Water Walk numbers (${broke.n} at ${cellName(P, broke.cell)} and ${broke.n2} at ${cellName(P, broke.cell2)}) connect on the same land section`, cells: [broke.cell, broke.cell2], area: [] };
    }
    return { text: `Water Walk clue at ${cellName(P, broke.cell)} is violated`, cells: [broke.cell], area: [] };
  },
};
