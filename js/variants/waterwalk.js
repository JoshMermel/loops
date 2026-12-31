// Water Walk variant: core compilation, serialization, exact propagation, satisfaction, live states, Auto-X, and rendering.
// Rules (Menderbug / puzz.link `waterwalk`):
//   - Single non-crossing loop along grid lines visiting every numbered Land intersection.
//   - Water intersections are optional, but the loop may visit at most 2 consecutive Water intersections.
//   - Each number on a Land intersection equals the exact count of consecutive Land intersections
//     (turns allowed) in the uninterrupted land section of the loop containing that number.
import { UNKNOWN, LOOP, OFF, E_UNKNOWN, E_ON, E_OFF } from '../constants.js';

// Reusable scratch buffers for O(N) water/land chain analysis (zero per-call allocation)
let wwVis = new Uint8Array(0);
let wwVisStamp = new Int32Array(0);
let wwVisCur = 0;
let wwChainId = new Int16Array(0);
let wwChainLen = new Int16Array(0);
let wwChainTarget = new Int16Array(0);
let wwChainCap = new Uint8Array(0);
let wwChainEndA = new Int16Array(0);
let wwChainEndB = new Int16Array(0);
let wwChainCapA = new Uint8Array(0);
let wwChainCapB = new Uint8Array(0);
let wwBfsStamp = new Int32Array(0);
let wwBfsCurStamp = 0;
let wwBfsQ = new Int16Array(0);
let wwChainBuf = new Int16Array(0);

function ensureWwScratch(N) {
  if (wwVis.length < N) {
    wwVis = new Uint8Array(N);
    wwVisStamp = new Int32Array(N);
    wwVisCur = 0;
    wwChainId = new Int16Array(N);
    wwChainLen = new Int16Array(N);
    wwChainTarget = new Int16Array(N);
    wwChainCap = new Uint8Array(N);
    wwChainEndA = new Int16Array(N);
    wwChainEndB = new Int16Array(N);
    wwChainCapA = new Uint8Array(N);
    wwChainCapB = new Uint8Array(N);
    wwBfsStamp = new Int32Array(N);
    wwBfsCurStamp = 0;
    wwBfsQ = new Int16Array(N);
    wwChainBuf = new Int16Array(N);
  }
}

function nextWwVisStamp() {
  if (wwVisCur >= 0x7ffffff0) {
    wwVisStamp.fill(0);
    wwVisCur = 0;
  }
  return ++wwVisCur;
}

function nextWwBfsStamp() {
  if (wwBfsCurStamp >= 0x7ffffff0) {
    wwBfsStamp.fill(0);
    wwBfsCurStamp = 0;
  }
  return ++wwBfsCurStamp;
}

/** Compile raw `p.waterwalk` list (`{ r, c, n }` where `n === 0` is Water, `n >= 1` is numbered Land) onto `compiled`. */
export function compileWaterwalk(compiled, p) {
  const { rows, cols, N, isVoid } = compiled;
  const raw = Array.isArray(p.waterwalk) ? p.waterwalk : [];
  if (!raw.length) {
    compiled.waterwalk = [];
    compiled.hasWaterwalk = false;
    compiled.wwIsWater = null;
    compiled.wwNum = null;
    compiled.wwAt = null;
    compiled.wwNums = [];
    compiled.wwWaters = [];
    compiled.wwOnes = new Int32Array(0);
    compiled.wwLandCells = new Int32Array(0);
    compiled.wwLandEdges = new Int32Array(0);
    compiled.wwDiffAdjEdges = new Int32Array(0);
    compiled.wwImpossible = false;
    return;
  }

  const wwIsWater = new Uint8Array(N);
  const wwNum = new Int16Array(N);
  const wwAt = new Int16Array(N).fill(-1);
  const list = [];
  const nums = [];
  const waters = [];
  let impossible = false;

  for (let k = 0; k < raw.length; k++) {
    const item = raw[k];
    const r = item.r, c = item.c;
    const n = item.n | 0;
    if (r < 0 || r >= rows || c < 0 || c >= cols || n < 0) {
      impossible = true;
      continue;
    }
    const cell = r * cols + c;
    if (wwAt[cell] >= 0) {
      impossible = true;
      continue;
    }
    if (isVoid && isVoid[cell]) {
      if (n >= 1) impossible = true;
      continue;
    }
    const idx = list.length;
    const entry = { r, c, cell, n };
    list.push(entry);
    wwAt[cell] = idx;
    if (n === 0) {
      wwIsWater[cell] = 1;
      waters.push({ cell, r, c, idx });
    } else {
      wwNum[cell] = n;
      nums.push({ cell, r, c, n, idx });
    }
  }

  const ones = [];
  for (let k = 0; k < nums.length; k++) if (nums[k].n === 1) ones.push(nums[k].cell);
  const landCells = [];
  for (let i = 0; i < N; i++) if (!wwIsWater[i] && !(isVoid && isVoid[i])) landCells.push(i);
  const landEdges = [];
  const diffAdjEdges = [];
  const { numEdges, edgeA, edgeB } = compiled;
  for (let x = 0; x < numEdges; x++) {
    const a = edgeA[x];
    if (a < 0) continue;
    const b = edgeB[x];
    if (wwIsWater[a] || wwIsWater[b]) continue;
    landEdges.push(x);
    const na = wwNum[a], nb = wwNum[b];
    if (na > 0 && nb > 0 && na !== nb) diffAdjEdges.push(x);
  }

  compiled.waterwalk = list;
  compiled.hasWaterwalk = list.length > 0;
  compiled.wwIsWater = wwIsWater;
  compiled.wwNum = wwNum;
  compiled.wwAt = wwAt;
  compiled.wwNums = nums;
  compiled.wwWaters = waters;
  compiled.wwOnes = Int32Array.from(ones);
  compiled.wwLandCells = Int32Array.from(landCells);
  compiled.wwLandEdges = Int32Array.from(landEdges);
  compiled.wwDiffAdjEdges = Int32Array.from(diffAdjEdges);
  compiled.wwImpossible = impossible;
}

function serializeWaterwalk(p, parts) {
  for (const w of p.waterwalk || []) {
    parts.push(w.n === 0 ? `${w.r}:${w.c}:WW` : `${w.r}:${w.c}:WN${w.n}`);
  }
}

function parseWaterwalkToken(r, c, tag, acc) {
  if (tag === 'WW') {
    acc.waterwalk.push({ r, c, n: 0 });
    return true;
  }
  if (tag.length >= 3 && tag[0] === 'W' && tag[1] === 'N') {
    const n = Number(tag.slice(2));
    if (!Number.isInteger(n) || n < 1) return false;
    acc.waterwalk.push({ r, c, n });
    return true;
  }
  return false;
}

function symmetryWaterwalk(p, swap, flipR, flipC) {
  const list = p.waterwalk;
  if (!list || !list.length) return '';
  const { rows, cols } = p;
  const R = swap ? cols : rows;
  const C = swap ? rows : cols;
  const arr = list.map((w) => {
    let r = swap ? w.c : w.r;
    let c = swap ? w.r : w.c;
    if (flipR) r = R - 1 - r;
    if (flipC) c = C - 1 - c;
    return `${r}:${c}:${w.n === 0 ? 'W' : w.n}`;
  });
  arr.sort();
  return '|WW:' + arr.join(';');
}

function rotateWaterwalkCW(P) {
  const rows = P.rows;
  return (P.waterwalk || []).map((w) => ({ r: w.c, c: rows - 1 - w.r, n: w.n }));
}

/**
 * Trace a closed loop containing `startEdge` (treated as ON even if `e[startEdge]` is currently UNKNOWN).
 * Returns -1 if valid for Water Walk, or the first failing `P.waterwalk` index (>= 0) otherwise.
 */
function checkClosedLoopWaterwalk(P, e, forceOnEdge = -1) {
  const { N, ed, nb, wwIsWater, wwNum, wwNums, wwAt } = P;
  const isOn = (x) => x >= 0 && (x === forceOnEdge || e[x] === E_ON);

  let start = -1;
  if (forceOnEdge >= 0) {
    start = P.edgeA[forceOnEdge];
  } else {
    for (let i = 0; i < N; i++) {
      const i4 = i * 4;
      if (isOn(ed[i4]) || isOn(ed[i4 + 1]) || isOn(ed[i4 + 2]) || isOn(ed[i4 + 3])) {
        start = i;
        break;
      }
    }
  }
  if (start < 0) return wwNums.length ? wwNums[0].idx : -1;

  ensureWwScratch(N);
  const seq = wwChainBuf;
  let L = 0;
  let prev = -1;
  let cur = start;
  // Find one ON neighbor of start
  const s4 = start * 4;
  let nxt = -1;
  for (let d = 0; d < 4; d++) {
    if (isOn(ed[s4 + d])) { nxt = nb[s4 + d]; break; }
  }
  if (nxt < 0) return wwNums.length ? wwNums[0].idx : 0;

  // Walk the cycle
  seq[L++] = start;
  prev = start;
  cur = nxt;
  while (cur !== start && L <= N) {
    seq[L++] = cur;
    const c4 = cur * 4;
    let nextV = -1;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (isOn(x) && nb[c4 + d] !== prev) { nextV = nb[c4 + d]; break; }
    }
    if (nextV < 0) return wwNums.length ? wwNums[0].idx : 0;
    prev = cur;
    cur = nextV;
  }
  if (cur !== start || L < 4) return wwNums.length ? wwNums[0].idx : 0;

  // Mark visited vertices in wwVis for fast required-clue check
  wwVis.fill(0, 0, N);
  let waterCount = 0;
  for (let k = 0; k < L; k++) {
    const v = seq[k];
    wwVis[v] = 1;
    if (wwIsWater[v]) waterCount++;
  }

  // 1. Every numbered land intersection must be visited
  for (let k = 0; k < wwNums.length; k++) {
    if (!wwVis[wwNums[k].cell]) return wwNums[k].idx;
  }

  // 2. All-water loop is always invalid (L >= 4 > 2 consecutive water cells)
  if (waterCount === L) return wwAt[seq[0]] >= 0 ? wwAt[seq[0]] : 0;

  // 3. All-land loop (zero water cells): every numbered clue must equal L
  if (waterCount === 0) {
    for (let k = 0; k < wwNums.length; k++) {
      if (wwNums[k].n !== L) return wwNums[k].idx;
    }
    return -1;
  }

  // 4. Mixed loop: start at a Land cell immediately after a Water cell so every land & water run is contiguous
  let startIdx = -1;
  for (let k = 0; k < L; k++) {
    if (!wwIsWater[seq[k]] && wwIsWater[seq[(k - 1 + L) % L]]) { startIdx = k; break; }
  }
  let runWater = 0;
  let runLand = 0;
  let landTarget = 0;
  let badLandIdx = -1;
  for (let step = 0; step <= L; step++) {
    const v = seq[(startIdx + step) % L];
    if (wwIsWater[v]) {
      if (runLand > 0) {
        if (landTarget > 0 && runLand !== landTarget) return badLandIdx;
        runLand = 0;
        landTarget = 0;
        badLandIdx = -1;
      }
      if (step < L) {
        runWater++;
        if (runWater > 2) return wwAt[v] >= 0 ? wwAt[v] : 0;
      }
    } else {
      runWater = 0;
      if (step < L) {
        runLand++;
        const n = wwNum[v];
        if (n > 0) {
          if (landTarget > 0 && landTarget !== n) return wwAt[v];
          landTarget = n;
          if (badLandIdx < 0) badLandIdx = wwAt[v];
        }
      }
    }
  }
  return -1;
}

/** True iff completed edge array `e` satisfies all Water Walk constraints. */
export function isWaterwalkSatisfied(P, e) {
  if (!P.hasWaterwalk) return true;
  if (P.wwImpossible) return false;
  return checkClosedLoopWaterwalk(P, e, -1) < 0;
}

/** Return first failing `P.waterwalk` index on completed loop `e`, or -1 if satisfied. */
export function firstUnsatisfiedWaterwalk(P, e) {
  if (!P.hasWaterwalk) return -1;
  if (P.wwImpossible) return 0;
  return checkClosedLoopWaterwalk(P, e, -1);
}

/** Return failing `P.waterwalk` index if closing open path via `closeEdge` violates Water Walk, else -1. */
export function firstUnsatisfiedWaterwalkOnClose(P, st, closeEdge) {
  if (!P.hasWaterwalk) return -1;
  if (P.wwImpossible) return 0;
  return checkClosedLoopWaterwalk(P, st.e, closeEdge);
}

/**
 * Exact, sound propagation for Water Walk inside `propagate()`.
 * Enforces:
 *   1. Water max-2 consecutive rule (WW-ON forbids any 3rd adjacent water edge; 2 WW-ON at one water cell fails).
 *   2. Land chain length exactness, conflict rejection, overshoot/undershoot checks, forced land/water exits,
 *      cross-chain merge filtering, and bounded land-component reachability upper bound.
 * Returns false on immediate contradiction.
 */
export function propagateWaterwalk(P, st, setEdge, setCell, solveMode = false) {
  if (!P.hasWaterwalk) return true;
  if (P.wwImpossible) return false;
  const { N, ed, nb, wwIsWater, wwNum, wwWaters } = P;
  const { e, cell } = st;

  // 1. Water max-2 propagation
  for (let wi = 0; wi < wwWaters.length; wi++) {
    const u = wwWaters[wi].cell;
    if (cell[u] === OFF) continue;
    const u4 = u * 4;
    let wwOn = 0;
    let wwOnDir = -1;
    let landOpen = 0;
    let lastLandE = -1;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || e[x] === E_OFF) continue;
      const v = nb[u4 + d];
      if (wwIsWater[v]) {
        if (e[x] === E_ON) { wwOn++; wwOnDir = d; }
      } else {
        landOpen++;
        lastLandE = x;
      }
    }
    if (wwOn >= 2) return false;
    if (wwOn === 1) {
      if (landOpen === 0) return false;
      for (let d = 0; d < 4; d++) {
        if (d === wwOnDir) continue;
        const x = ed[u4 + d];
        if (x >= 0 && e[x] === E_UNKNOWN && wwIsWater[nb[u4 + d]]) {
          if (!setEdge(x, E_OFF)) return false;
        }
      }
      if (solveMode && landOpen === 1 && e[lastLandE] === E_UNKNOWN && !setEdge(lastLandE, E_ON)) return false;
    } else if (landOpen === 0) {
      // A water cell with 0 open land neighbors can NEVER be visited (it would need 2 water edges = 3 consecutive water!)
      if (cell[u] === LOOP) return false;
      if (cell[u] === UNKNOWN && !setCell(u, OFF)) return false;
    } else if (solveMode && landOpen === 1 && cell[u] === LOOP && e[lastLandE] === E_UNKNOWN) {
      // Any visited water cell needs at least 1 land exit (cannot take 2 water edges)
      if (!setEdge(lastLandE, E_ON)) return false;
    }
  }

  // 2. Decompose Land vertices into Land-only ON-edge chains
  const { wwLandCells, wwLandEdges } = P;
  ensureWwScratch(N);
  const vStamp = nextWwVisStamp();
  let numChains = 0;
  let seenHighDeg = false;

  for (let li = 0; li < wwLandCells.length; li++) {
    const i = wwLandCells[li];
    if (wwVisStamp[i] === vStamp || cell[i] === OFF) continue;
    const i4 = i * 4;
    let landOn = 0, waterOn = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[i4 + d];
      if (x >= 0 && e[x] === E_ON) {
        if (wwIsWater[nb[i4 + d]]) waterOn++;
        else landOn++;
      }
    }
    // Skip untouched unnumbered land vertices (no ON edges and no clue)
    if (landOn === 0 && waterOn === 0 && wwNum[i] === 0) continue;

    // Only start open-chain walks from endpoints (landOn <= 1); closed land cycles handled in second pass
    if (landOn > 1) { seenHighDeg = true; continue; }

    const cid = numChains++;
    let cur = i, prev = -1;
    let len = 0;
    let target = 0;
    const endA = i;
    let endB = i;
    let capA = 0, capB = 0;

    while (cur >= 0) {
      wwVisStamp[cur] = vStamp;
      wwChainId[cur] = cid;
      wwChainBuf[len] = cur;
      len++;
      const n = wwNum[cur];
      if (n > 0) {
        if (target > 0 && target !== n) return false;
        target = n;
      }
      const c4 = cur * 4;
      let nxt = -1;
      let wOnHere = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[c4 + d];
        if (x < 0 || e[x] !== E_ON) continue;
        const v = nb[c4 + d];
        if (wwIsWater[v]) wOnHere++;
        else if (v !== prev) nxt = v;
      }
      if (len === 1) capA = wOnHere;
      endB = cur;
      if (nxt < 0) {
        if (len > 1) capB = wOnHere;
        break;
      }
      prev = cur;
      cur = nxt;
    }

    const totalCaps = len === 1 ? capA : (capA + capB);
    wwChainLen[cid] = len;
    wwChainTarget[cid] = target;
    wwChainCap[cid] = totalCaps;
    wwChainEndA[cid] = endA;
    wwChainEndB[cid] = endB;
    wwChainCapA[cid] = capA;
    wwChainCapB[cid] = capB;

    if (target > 0) {
      if (len > target) return false;
      if (len === target) {
        if (len === 1) {
          // target === 1: ALL land edges at endA must be OFF!
          const a4 = endA * 4;
          for (let d = 0; d < 4; d++) {
            const x = ed[a4 + d];
            if (x >= 0 && e[x] === E_UNKNOWN && !wwIsWater[nb[a4 + d]]) {
              if (!setEdge(x, E_OFF)) return false;
            }
          }
        } else {
          // Both uncapped ends cannot extend onto new land -> all unknown land edges at endA & endB are OFF
          // (except a direct closing edge endA-endB when len >= 4 and neither end is water-capped, which forms a valid all-land loop!)
          const canSelfClose = len >= 4 && capA === 0 && capB === 0;
          for (let ei = 0; ei < 2; ei++) {
            const u = ei === 0 ? endA : endB;
            const other = ei === 0 ? endB : endA;
            const capped = ei === 0 ? capA > 0 : capB > 0;
            if (capped) continue;
            const u4 = u * 4;
            for (let d = 0; d < 4; d++) {
              const x = ed[u4 + d];
              if (x >= 0 && e[x] === E_UNKNOWN && !wwIsWater[nb[u4 + d]]) {
                if (canSelfClose && nb[u4 + d] === other) continue;
                if (!setEdge(x, E_OFF)) return false;
              }
            }
          }
        }
      } else {
        // len < target
        if (totalCaps >= 2) return false;
        if (len === 1) {
          const a4 = endA * 4;
          if (capA === 1) {
            // Already has 1 water edge and needs len >= 2 -> must NOT take a second water edge!
            for (let d = 0; d < 4; d++) {
              const x = ed[a4 + d];
              if (x >= 0 && e[x] === E_UNKNOWN && wwIsWater[nb[a4 + d]]) {
                if (!setEdge(x, E_OFF)) return false;
              }
            }
          } else {
            // capA === 0, needs at least 1 land edge!
            let openLand = 0, lastLandE = -1;
            for (let d = 0; d < 4; d++) {
              const x = ed[a4 + d];
              if (x >= 0 && e[x] !== E_OFF && !wwIsWater[nb[a4 + d]]) {
                openLand++;
                lastLandE = x;
              }
            }
            if (openLand === 0) return false;
            if (openLand === 1 && e[lastLandE] === E_UNKNOWN) {
              if (!setEdge(lastLandE, E_ON)) return false;
            }
          }
        } else {
          // len >= 2 and len < target: count open land exits at endA and endB
          const countOpenLand = (u) => {
            let cnt = 0;
            const u4 = u * 4;
            for (let d = 0; d < 4; d++) {
              const x = ed[u4 + d];
              if (x >= 0 && e[x] === E_UNKNOWN && !wwIsWater[nb[u4 + d]]) cnt++;
            }
            return cnt;
          };
          const canGrowA = capA === 0 && countOpenLand(endA) > 0;
          const canGrowB = capB === 0 && countOpenLand(endB) > 0;
          if (!canGrowA && !canGrowB) return false;
          if (!canGrowA && capB === 0) {
            // endA cannot extend on land, so endB MUST extend on land (no water exit at endB)
            const b4 = endB * 4;
            for (let d = 0; d < 4; d++) {
              const x = ed[b4 + d];
              if (x >= 0 && e[x] === E_UNKNOWN && wwIsWater[nb[b4 + d]]) {
                if (!setEdge(x, E_OFF)) return false;
              }
            }
          }
          if (!canGrowB && capA === 0) {
            const a4 = endA * 4;
            for (let d = 0; d < 4; d++) {
              const x = ed[a4 + d];
              if (x >= 0 && e[x] === E_UNKNOWN && wwIsWater[nb[a4 + d]]) {
                if (!setEdge(x, E_OFF)) return false;
              }
            }
          }
        }

        // Bounded land-reachability upper bound: count land vertices reachable from uncapped ends without crossing water/OFF
        const stamp = nextWwBfsStamp();
        let qh = 0, qt = 0;
        for (let ti = 0; ti < len; ti++) wwBfsStamp[wwChainBuf[ti]] = stamp;
        let reach = len;
        if (len === 1 ? capA < 2 : capA === 0) wwBfsQ[qt++] = endA;
        if (len > 1 && capB === 0) wwBfsQ[qt++] = endB;
        while (qh < qt && reach < target) {
          const u = wwBfsQ[qh++];
          const u4 = u * 4;
          for (let d = 0; d < 4; d++) {
            const x = ed[u4 + d];
            if (x < 0 || e[x] === E_OFF) continue;
            const v = nb[u4 + d];
            if (wwBfsStamp[v] === stamp || wwIsWater[v] || cell[v] === OFF) continue;
            const vn = wwNum[v];
            if (vn > 0 && vn !== target) continue;
            // Don't step into a land vertex that already has 2 ON edges unless entered via one of its ON edges
            if (e[x] !== E_ON) {
              const v4 = v * 4;
              let vOn = 0;
              for (let dd = 0; dd < 4; dd++) {
                const vx = ed[v4 + dd];
                if (vx >= 0 && e[vx] === E_ON) vOn++;
              }
              if (vOn >= 2) continue;
            }
            wwBfsStamp[v] = stamp;
            reach++;
            wwBfsQ[qt++] = v;
          }
        }
        if (reach < target) return false;
      }
    }
  }

  // Second pass: closed land-only cycles (only when at least one unvisited vertex had landOn >= 2)
  if (seenHighDeg) {
    for (let li = 0; li < wwLandCells.length; li++) {
      const i = wwLandCells[li];
      if (wwVisStamp[i] === vStamp || cell[i] === OFF) continue;
      const i4 = i * 4;
      let nxt = -1;
      for (let d = 0; d < 4; d++) {
        const x = ed[i4 + d];
        if (x >= 0 && e[x] === E_ON && !wwIsWater[nb[i4 + d]]) { nxt = nb[i4 + d]; break; }
      }
      if (nxt < 0) continue;
      let cur = i, prev = -1, len = 0, target = 0;
      while (wwVisStamp[cur] !== vStamp) {
        wwVisStamp[cur] = vStamp;
        wwChainId[cur] = -1;
        len++;
        const n = wwNum[cur];
        if (n > 0) {
          if (target > 0 && target !== n) return false;
          target = n;
        }
        const c4 = cur * 4;
        let nextV = -1;
        for (let d = 0; d < 4; d++) {
          const x = ed[c4 + d];
          if (x >= 0 && e[x] === E_ON && !wwIsWater[nb[c4 + d]] && nb[c4 + d] !== prev) { nextV = nb[c4 + d]; break; }
        }
        prev = cur;
        cur = nextV;
        if (cur < 0) break;
      }
      if (target > 0 && len !== target) return false;
    }
  }

  // 3. Cross-chain merge filtering on unknown Land-Land edges
  if (numChains > 0) {
    const edgeA = P.edgeA, edgeB = P.edgeB;
    for (let ei = 0; ei < wwLandEdges.length; ei++) {
      const x = wwLandEdges[ei];
      if (e[x] !== E_UNKNOWN) continue;
      const a = edgeA[x], b = edgeB[x];
      const ca = wwVisStamp[a] === vStamp ? wwChainId[a] : -1;
      const cb = wwVisStamp[b] === vStamp ? wwChainId[b] : -1;
      if (ca < 0 && cb < 0) continue;
      if (ca === cb) {
        // Closing a land chain into a land-only loop: only allowed if target === 0 or len === target
        const t = wwChainTarget[ca];
        if (t > 0 && wwChainLen[ca] !== t) {
          if (!setEdge(x, E_OFF)) return false;
        }
        continue;
      }
      const ta = ca >= 0 ? wwChainTarget[ca] : 0;
      const tb = cb >= 0 ? wwChainTarget[cb] : 0;
      const la = ca >= 0 ? wwChainLen[ca] : 1;
      const lb = cb >= 0 ? wwChainLen[cb] : 1;
      if (ta > 0 && tb > 0 && ta !== tb) {
        if (!setEdge(x, E_OFF)) return false;
        continue;
      }
      const target = ta || tb;
      if (target > 0) {
        const sum = la + lb;
        if (sum > target) {
          if (!setEdge(x, E_OFF)) return false;
          continue;
        }
        const caps = (ca >= 0 ? wwChainCap[ca] : 0) + (cb >= 0 ? wwChainCap[cb] : 0);
        if (caps >= 2 && sum < target) {
          if (!setEdge(x, E_OFF)) return false;
          continue;
        }
        // Exact-length merge escape check: once merged to length `target`, each uncapped far endpoint
        // must have an open water neighbor (or the two uncapped ends can close an all-land loop of length >= 4).
        if (solveMode && sum === target) {
          const end1 = ca < 0 ? a : (la === 1 ? a : (wwChainEndA[ca] === a ? wwChainEndB[ca] : wwChainEndA[ca]));
          const cap1 = ca < 0 ? 0 : (la === 1 ? wwChainCapA[ca] : (wwChainEndA[ca] === a ? wwChainCapB[ca] : wwChainCapA[ca]));
          const end2 = cb < 0 ? b : (lb === 1 ? b : (wwChainEndA[cb] === b ? wwChainEndB[cb] : wwChainEndA[cb]));
          const cap2 = cb < 0 ? 0 : (lb === 1 ? wwChainCapA[cb] : (wwChainEndA[cb] === b ? wwChainCapB[cb] : wwChainCapA[cb]));
          let bad1 = cap1 === 0;
          if (bad1) {
            const u4 = end1 * 4;
            for (let d = 0; d < 4; d++) {
              const ex = ed[u4 + d];
              if (ex >= 0 && e[ex] === E_UNKNOWN && wwIsWater[nb[u4 + d]]) { bad1 = false; break; }
            }
          }
          let bad2 = cap2 === 0;
          if (bad2) {
            const u4 = end2 * 4;
            for (let d = 0; d < 4; d++) {
              const ex = ed[u4 + d];
              if (ex >= 0 && e[ex] === E_UNKNOWN && wwIsWater[nb[u4 + d]]) { bad2 = false; break; }
            }
          }
          if (bad1 || bad2) {
            let canSelfClose = false;
            if (target >= 4 && cap1 === 0 && cap2 === 0) {
              const u4 = end1 * 4;
              for (let d = 0; d < 4; d++) {
                const ex = ed[u4 + d];
                if (ex >= 0 && e[ex] === E_UNKNOWN && nb[u4 + d] === end2) { canSelfClose = true; break; }
              }
            }
            if (!canSelfClose && !setEdge(x, E_OFF)) return false;
          }
        }
      }
    }
  }

  return true;
}

/** Live board states (`'' | 'bad' | 'done'`) for every Water Walk entry — strictly zero false positives. */
export function waterwalkStates(P, marks) {
  if (!P.hasWaterwalk) return [];
  const { N, ed, nb, wwIsWater, wwNum, wwAt, waterwalk } = P;
  const edges = marks.edges;
  const out = new Array(waterwalk.length).fill('');

  // 1. Flag Water intersections participating in >= 3 consecutive drawn Water cells
  for (let k = 0; k < waterwalk.length; k++) {
    const w = waterwalk[k];
    if (w.n !== 0) continue;
    const u = w.cell;
    const u4 = u * 4;
    let wwDeg = 0;
    let bad = false;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || edges[x] !== 1) continue;
      const v = nb[u4 + d];
      if (!wwIsWater[v]) continue;
      wwDeg++;
      // Check if neighbor v also has another water ON neighbor
      const v4 = v * 4;
      for (let dd = 0; dd < 4; dd++) {
        const vx = ed[v4 + dd];
        if (vx >= 0 && vx !== x && edges[vx] === 1 && wwIsWater[nb[v4 + dd]]) bad = true;
      }
    }
    if (wwDeg >= 2 || bad) out[k] = 'bad';
  }

  // 2. Trace Land-only drawn components for numbered Land clues
  ensureWwScratch(N);
  wwVis.fill(0, 0, N);
  for (let k = 0; k < waterwalk.length; k++) {
    const w = waterwalk[k];
    if (w.n === 0 || wwVis[w.cell]) continue;

    // BFS all land vertices connected to w.cell via drawn land-land edges (robust even if user draws a branch)
    let qh = 0, qt = 0;
    wwVis[w.cell] = 1;
    wwBfsQ[qt++] = w.cell;
    let hasBranch = false;
    let waterLinks = 0;
    let minTarget = 1e9, maxTarget = 0;
    let allDeg2 = true;

    while (qh < qt) {
      const u = wwBfsQ[qh++];
      const un = wwNum[u];
      if (un > 0) {
        if (un < minTarget) minTarget = un;
        if (un > maxTarget) maxTarget = un;
      }
      const u4 = u * 4;
      let degHere = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x < 0 || edges[x] !== 1) continue;
        degHere++;
        const v = nb[u4 + d];
        if (wwIsWater[v]) {
          waterLinks++;
        } else if (!wwVis[v]) {
          wwVis[v] = 1;
          wwBfsQ[qt++] = v;
        }
      }
      if (degHere > 2) hasBranch = true;
      if (degHere !== 2) allDeg2 = false;
    }

    const len = qt;
    const conflict = maxTarget > minTarget;
    const isClosedLand = allDeg2 && !hasBranch && waterLinks === 0;
    const bothWaterCapped = !hasBranch && waterLinks >= 2 && allDeg2;

    for (let i = 0; i < qt; i++) {
      const u = wwBfsQ[i];
      const idx = wwAt[u];
      if (idx < 0 || waterwalk[idx].n === 0) continue;
      const n = waterwalk[idx].n;
      let openExits = 0;
      const u4 = u * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x >= 0 && edges[x] !== 2) openExits++;
      }
      if (openExits < 2 || conflict || len > n || (isClosedLand && len !== n) || (bothWaterCapped && len < n)) {
        out[idx] = 'bad';
      } else if (!hasBranch && len === n && (isClosedLand || bothWaterCapped)) {
        out[idx] = 'done';
      }
    }
  }
  return out;
}

/** Auto-X for Water Walk: forbid 3rd water edge on a WW-ON pair, cap exact land sections, and block incompatible merges. */
export function autoXWaterwalk(P, w, add) {
  if (!P.hasWaterwalk) return false;
  const { N, ed, nb, wwIsWater, wwNum, wwWaters } = P;
  let changed = false;

  // 1. Water max-2: ON edge between two water cells forbids all other water edges at either endpoint;
  //    water cell with 0 non-X land neighbors cannot be visited (all its water edges -> X)
  for (let wi = 0; wi < wwWaters.length; wi++) {
    const u = wwWaters[wi].cell;
    const u4 = u * 4;
    let wwOnDir = -1, wwOn = 0, landOpen = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x < 0 || w[x] === 2) continue;
      if (wwIsWater[nb[u4 + d]]) {
        if (w[x] === 1) { wwOn++; wwOnDir = d; }
      } else {
        landOpen++;
      }
    }
    if (wwOn === 1) {
      for (let d = 0; d < 4; d++) {
        if (d === wwOnDir) continue;
        const x = ed[u4 + d];
        if (x >= 0 && w[x] === 0 && wwIsWater[nb[u4 + d]] && add(x)) changed = true;
      }
    } else if (wwOn === 0 && landOpen === 0) {
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x >= 0 && w[x] === 0 && wwIsWater[nb[u4 + d]] && add(x)) changed = true;
      }
    }
  }

  // 2. Land chains: cap exact-length chains, forbid second water exit on under-length 1-capped chains, and block invalid merges
  const { wwLandCells, wwLandEdges, edgeA, edgeB } = P;
  ensureWwScratch(N);
  wwVis.fill(0, 0, N);
  wwChainId.fill(-1, 0, N);
  let numChains = 0;
  for (let li = 0; li < wwLandCells.length; li++) {
    const i = wwLandCells[li];
    if (wwVis[i]) continue;
    const i4 = i * 4;
    let landOn = 0, waterOn = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[i4 + d];
      if (x >= 0 && w[x] === 1) {
        if (wwIsWater[nb[i4 + d]]) waterOn++;
        else landOn++;
      }
    }
    if (landOn > 1 || (landOn === 0 && waterOn === 0 && wwNum[i] === 0)) continue;
    const cid = numChains++;
    let cur = i, prev = -1, len = 0, target = 0, conflict = false;
    const endA = i;
    let endB = i, capA = 0, capB = 0;
    while (cur >= 0) {
      wwVis[cur] = 1;
      wwChainId[cur] = cid;
      wwChainBuf[len] = cur;
      len++;
      const n = wwNum[cur];
      if (n > 0) {
        if (target > 0 && target !== n) conflict = true;
        target = n;
      }
      const c4 = cur * 4;
      let nxt = -1, wOnHere = 0;
      for (let d = 0; d < 4; d++) {
        const x = ed[c4 + d];
        if (x < 0 || w[x] !== 1) continue;
        const v = nb[c4 + d];
        if (wwIsWater[v]) wOnHere++;
        else if (v !== prev) nxt = v;
      }
      if (len === 1) capA = wOnHere;
      endB = cur;
      if (nxt < 0) { if (len > 1) capB = wOnHere; break; }
      prev = cur; cur = nxt;
    }
    const caps = len === 1 ? capA : (capA + capB);
    wwChainLen[cid] = len;
    wwChainTarget[cid] = conflict ? -1 : target;
    wwChainCap[cid] = caps;
    if (conflict || target <= 0) continue;

    if (len === target) {
      const canSelfClose = len >= 4 && capA === 0 && capB === 0;
      for (let ei = 0; ei < (len === 1 ? 1 : 2); ei++) {
        const u = ei === 0 ? endA : endB;
        const other = ei === 0 ? endB : endA;
        const u4 = u * 4;
        for (let d = 0; d < 4; d++) {
          const x = ed[u4 + d];
          if (x >= 0 && w[x] === 0 && !wwIsWater[nb[u4 + d]]) {
            if (canSelfClose && nb[u4 + d] === other) continue;
            if (add(x)) changed = true;
          }
        }
      }
    } else if (len < target && caps === 1) {
      const uncapped = len === 1 ? endA : (capA === 0 ? endA : endB);
      const u4 = uncapped * 4;
      for (let d = 0; d < 4; d++) {
        const x = ed[u4 + d];
        if (x >= 0 && w[x] === 0 && wwIsWater[nb[u4 + d]] && add(x)) changed = true;
      }
    }
  }

  if (numChains > 0) {
    for (let ei = 0; ei < wwLandEdges.length; ei++) {
      const x = wwLandEdges[ei];
      if (w[x] !== 0) continue;
      const a = edgeA[x], b = edgeB[x];
      const ca = wwChainId[a], cb = wwChainId[b];
      if (ca < 0 && cb < 0) continue;
      const ta = ca >= 0 ? wwChainTarget[ca] : 0;
      const tb = cb >= 0 ? wwChainTarget[cb] : 0;
      if (ta < 0 || tb < 0) continue;
      if (ca === cb) {
        if (ta > 0 && wwChainLen[ca] !== ta && add(x)) changed = true;
        continue;
      }
      if (ta > 0 && tb > 0 && ta !== tb) { if (add(x)) changed = true; continue; }
      const target = ta || tb;
      if (target > 0) {
        const sum = (ca >= 0 ? wwChainLen[ca] : 1) + (cb >= 0 ? wwChainLen[cb] : 1);
        const caps = (ca >= 0 ? wwChainCap[ca] : 0) + (cb >= 0 ? wwChainCap[cb] : 0);
        if ((sum > target || (caps >= 2 && sum < target)) && add(x)) changed = true;
      }
    }
  }
  return changed;
}

/** Render soft blue rounded water tiles UNDER drawn loop segments (Option A). */
function renderWaterwalkUnder(P, { S, vx, vy, states, show }) {
  let g = '';
  const half = S * 0.37;
  const rx = S * 0.14;
  const waveDx = S * 0.19;
  const waveDy = S * 0.045;
  for (let k = 0; k < P.waterwalk.length; k++) {
    const w = P.waterwalk[k];
    if (w.n !== 0) continue;
    const cx = vx(w.c), cy = vy(w.r);
    const isBad = states[k] === 'bad' && show.has(`ww${k}`);
    const cls = isBad ? 'ww-water bad' : 'ww-water';
    const wCls = isBad ? 'ww-wave bad' : 'ww-wave';
    g += `<rect class="${cls}" x="${cx - half}" y="${cy - half}" width="${half * 2}" height="${half * 2}" rx="${rx}"/>`;
    const y1 = cy - S * 0.11, y2 = cy + S * 0.11;
    g += `<path class="${wCls}" d="M${cx - waveDx} ${y1}Q${cx - waveDx / 2} ${y1 - waveDy} ${cx} ${y1}T${cx + waveDx} ${y1}M${cx - waveDx} ${y2}Q${cx - waveDx / 2} ${y2 - waveDy} ${cx} ${y2}T${cx + waveDx} ${y2}"/>`;
  }
  return g;
}

/** Render numbered Land circles OVER drawn loop segments. */
function renderWaterwalkOverlay(P, { S, vx, vy, states, show }) {
  let g = '';
  const r = S * 0.255;
  for (let k = 0; k < P.waterwalk.length; k++) {
    const w = P.waterwalk[k];
    if (w.n === 0) continue;
    const cx = vx(w.c), cy = vy(w.r);
    const st = states[k];
    const isBad = st === 'bad' && show.has(`ww${k}`);
    const isDone = st === 'done';
    const suf = isBad ? ' bad' : isDone ? ' done' : '';
    const fs = w.n >= 10 ? S * 0.29 : S * 0.34;
    g += `<circle class="ww-num-circle${suf}" cx="${cx}" cy="${cy}" r="${r}"/>`;
    g += `<text class="ww-num-text${suf}" x="${cx}" y="${cy}" font-size="${fs}">${w.n}</text>`;
  }
  return g;
}

function renderWaterwalkPrint(P) {
  let g = '';
  for (let k = 0; k < P.waterwalk.length; k++) {
    const w = P.waterwalk[k];
    if (w.n !== 0) continue;
    const cx = w.c, cy = w.r;
    const h = 0.36;
    g += `<rect class="ww-water-print" x="${cx - h}" y="${cy - h}" width="${h * 2}" height="${h * 2}" rx="0.13" fill="#ddeaf6" stroke="#7ea2c2" stroke-width="0.045"/>`;
    g += `<path class="ww-wave-print" d="M${cx - 0.19} ${cy - 0.11}Q${cx - 0.095} ${cy - 0.16} ${cx} ${cy - 0.11}T${cx + 0.19} ${cy - 0.11}M${cx - 0.19} ${cy + 0.11}Q${cx - 0.095} ${cy + 0.06} ${cx} ${cy + 0.11}T${cx + 0.19} ${cy + 0.11}" fill="none" stroke="#6c8fae" stroke-width="0.04" stroke-linecap="round"/>`;
  }
  for (let k = 0; k < P.waterwalk.length; k++) {
    const w = P.waterwalk[k];
    if (w.n === 0) continue;
    const cx = w.c, cy = w.r;
    const fs = w.n >= 10 ? 0.30 : 0.35;
    g += `<circle class="ww-num-print" cx="${cx}" cy="${cy}" r="0.255" fill="#fff" stroke="#111" stroke-width="0.065"/>`;
    g += `<text class="ww-num-text-print" x="${cx}" y="${cy + 0.015}" font-size="${fs}" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">${w.n}</text>`;
  }
  return g;
}

function renderWaterwalkDoc(P, { S, vx, vy }) {
  let g = '';
  const half = S * 0.37, rx = S * 0.14, wd = S * 0.19, wy = S * 0.045;
  for (let k = 0; k < P.waterwalk.length; k++) {
    const w = P.waterwalk[k];
    if (w.n !== 0) continue;
    const cx = vx(w.c), cy = vy(w.r);
    g += `<rect x="${cx - half}" y="${cy - half}" width="${half * 2}" height="${half * 2}" rx="${rx}" fill="#d8eeff" stroke="#5aa9e6" stroke-width="1.3"/>`;
    const y1 = cy - S * 0.11, y2 = cy + S * 0.11;
    g += `<path d="M${cx - wd} ${y1}Q${cx - wd / 2} ${y1 - wy} ${cx} ${y1}T${cx + wd} ${y1}M${cx - wd} ${y2}Q${cx - wd / 2} ${y2 - wy} ${cx} ${y2}T${cx + wd} ${y2}" fill="none" stroke="#3b82c4" stroke-width="1.2" stroke-linecap="round"/>`;
  }
  const r = S * 0.255;
  for (let k = 0; k < P.waterwalk.length; k++) {
    const w = P.waterwalk[k];
    if (w.n === 0) continue;
    const cx = vx(w.c), cy = vy(w.r);
    const fs = w.n >= 10 ? S * 0.29 : S * 0.34;
    g += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#fff" stroke="#111" stroke-width="1.8"/>`;
    g += `<text x="${cx}" y="${cy}" font-family="system-ui,-apple-system,sans-serif" font-size="${fs}" font-weight="800" fill="#111" text-anchor="middle" dominant-baseline="central">${w.n}</text>`;
  }
  return g;
}

export const waterwalkVariant = {
  id: 'waterwalk',
  name: 'Water Walk',
  field: 'waterwalk',
  ruleFlag: 'waterwalkOnly',
  closeInfoKey: 'wwIdx',
  active: (P) => Boolean(P && P.hasWaterwalk),
  stateKey: 'waterwalkState',
  helpCardId: 'help-card-waterwalk',
  helpClause: 'visiting every numbered land circle (crossing at most 2 water tiles in a row)',
  guideAnchor: '#variant-waterwalk',
  hintClueLabel: 'the Water Walk clue',
  hasHintClue: (P, rule) => Boolean(P && P.hasWaterwalk && rule.startsWith('ww')),
  hasVertexClueAt: (P, i) => Boolean(P.hasWaterwalk && P.wwNum[i] > 0),
  docSection: {
    id: 'variant-waterwalk',
    title: 'Water Walk',
    icon: '🌊',
    summaryMd: 'Blue wave tiles mark **Water** intersections and numbered circles mark **Land** clues. The single closed loop must visit every numbered circle (empty dots and water tiles are optional), may cross at most **2 consecutive Water tiles** in a row, and each number equals the exact count of consecutive **Land dots** (turns allowed) in the uninterrupted land stretch containing it.',
    summaryHtml: 'Blue wave tiles mark <b>Water</b> intersections and numbered circles mark <b>Land</b> clues. The single closed loop must visit every numbered circle (empty dots and water tiles are optional), may cross at most <b>2 consecutive Water tiles</b> in a row, and each number equals the exact count of consecutive <b>Land dots</b> (turns allowed) in the uninterrupted land stretch containing it.',
  },
  badKeyPrefix: 'ww',
  renderLayer: 'overlay',
  renderBoardUnder: renderWaterwalkUnder,
  renderBoard: renderWaterwalkOverlay,
  renderPrint: renderWaterwalkPrint,
  renderDoc: renderWaterwalkDoc,
  compile: compileWaterwalk,
  serialize: serializeWaterwalk,
  parseToken: parseWaterwalkToken,
  symmetry: symmetryWaterwalk,
  rotateCW: rotateWaterwalkCW,
  isSatisfied: isWaterwalkSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedWaterwalkOnClose,
  propagateClue: propagateWaterwalk,
  clueStates: waterwalkStates,
  autoX: autoXWaterwalk,
  autoXIterative: true,
  requiredCells: (P) => P.wwNums.map((w) => w.cell),
  printLegend(puzzles, icon) {
    if (!puzzles.some((p) => p && p.waterwalk?.length)) return null;
    return {
      id: 'waterwalk',
      cardId: 'help-card-waterwalk',
      icon: icon('<rect x="1.2" y="2.5" width="6.2" height="6.2" rx="1.4" fill="#ddeaf6" stroke="#555" stroke-width="1.1"/><circle cx="11.4" cy="10.4" r="4.1" fill="#fff" stroke="#111" stroke-width="1.3"/><text x="11.4" y="10.6" font-size="6.4" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">3</text>'),
      text: 'At most 2 consecutive water tiles; number = consecutive land dots in that section',
    };
  },
  preservesSymmetry(P, def, cellMap) {
    if (!P.hasWaterwalk) return true;
    for (let i = 0; i < P.N; i++) {
      const j = cellMap[i];
      if (P.wwIsWater[i] !== P.wwIsWater[j]) return false;
      if (P.wwNum[i] !== P.wwNum[j]) return false;
    }
    return true;
  },
  auditLabel: 'Water Walk clues',
  auditSeed: 95123,
  auditRaw(raw, { allVoids }) {
    if (!raw.waterwalk || !raw.waterwalk.length) return null;
    const seen = new Set();
    let numCount = 0;
    for (const w of raw.waterwalk) {
      if (w.r < 0 || w.r >= raw.rows || w.c < 0 || w.c >= raw.cols) return `waterwalk out of bounds at ${w.r},${w.c}`;
      const cell = w.r * raw.cols + w.c;
      if (seen.has(cell)) return `duplicate waterwalk at ${w.r},${w.c}`;
      seen.add(cell);
      if (w.n < 0 || !Number.isInteger(w.n)) return `invalid waterwalk value ${w.n}`;
      if (w.n >= 1) {
        if (allVoids.has(cell)) return `numbered waterwalk on void at ${w.r},${w.c}`;
        numCount++;
      }
    }
    if (numCount === 0) return 'waterwalk requires at least one numbered land clue';
    return null;
  },
};
