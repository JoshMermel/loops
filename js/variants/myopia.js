// Myopia (Arrows) constraint module (pure logic, no DOM).
//
// Rules:
//   - Each arrow clue sits inside a dual square `(r, c)` in the `(rows-1) x (cols-1)` square grid
//     and holds a non-empty subset of the 4 orthogonal directions (U=1, R=2, D=4, L=8).
//   - Measuring orthogonal grid steps from the square to the FIRST loop segment crossed in each
//     direction (1 = the square's own border edge in that direction, 2 = one square farther, ...),
//     the arrows point in ALL direction(s) that tie for the strictly closest loop segment, and NO
//     other direction may contain a loop segment at that distance or closer.
//   - Clues may lie either Inside or Outside the loop.
//
// CSV tokens: `r:c:A<dirs>` where `<dirs>` is a non-empty canonical subset of `U`, `R`, `D`, `L`
// (e.g. `2:3:AUR`, `0:1:AD`).

import { isClosedLoopMarks } from '../dual.js';

const E_UNKNOWN = 0, E_ON = 1, E_OFF = 2;
const DIR_CHAR = ['U', 'R', 'D', 'L'];
const DIR_WORD = ['up', 'right', 'down', 'left'];

// Reusable scratch buffers for zero-allocation local distance & common-edge checks
let scrN = 0, scrE = 0, scrM = 0;
let scrVStamp, scrVStampId = 0;
let scrMStamp, scrMStampId = 0;
let scrEStamp, scrEStampId = 0;
let scrFrontA, scrFrontB;
let scrBranchE = [new Int8Array(0), new Int8Array(0), new Int8Array(0)];

function ensureMyoLocalScratch(N, numEdges, M) {
  if (N > scrN) {
    scrN = N;
    scrVStamp = new Int32Array(N);
    scrFrontA = new Int32Array(N);
    scrFrontB = new Int32Array(N);
    scrVStampId = 0;
  }
  if (numEdges > scrE) {
    scrE = numEdges;
    scrEStamp = new Int32Array(numEdges);
    scrEStampId = 0;
    scrBranchE = [new Int8Array(numEdges), new Int8Array(numEdges), new Int8Array(numEdges)];
  }
  if (M > scrM) {
    scrM = M;
    scrMStamp = new Int32Array(M);
    scrMStampId = 0;
  }
}

/** Parse direction letters (subset of U/R/D/L) into 4-bit mask (U=1, R=2, D=4, L=8), or 0 if invalid. */
export function parseMyopiaMask(str) {
  if (!str || str.length > 4) return 0;
  let mask = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const bit = ch === 'U' ? 1 : ch === 'R' ? 2 : ch === 'D' ? 4 : ch === 'L' ? 8 : 0;
    if (!bit || (mask & bit)) return 0;
    mask |= bit;
  }
  return mask;
}

/** Canonical string for a 4-bit direction mask (order U, R, D, L). */
export function formatMyopiaMask(mask) {
  let s = '';
  for (let d = 0; d < 4; d++) if (mask & (1 << d)) s += DIR_CHAR[d];
  return s;
}

/** True iff edge `x` lies on any orthogonal ray of any Myopia clue. */
export function isMyopiaEdge(P, x) {
  return Boolean(P.hasMyopia && P._emyOff && P._emyOff[x] < P._emyOff[x + 1]);
}

/** Compile Myopia clues onto compiled board `P`. */
export function compileMyopia(P, raw) {
  const fr = P.rows - 1, fc = P.cols - 1, F = fr * fc;
  const myopiaAt = new Int16Array(F).fill(-1);
  const myopiaMask = new Uint8Array(F);
  const list = [];
  let impossible = false;

  const rawList = Array.isArray(raw.myopia) ? raw.myopia : [];
  const fe = P.faceEdges;
  const faceExt = P.faceExterior;

  for (let k = 0; k < rawList.length; k++) {
    const item = rawList[k];
    const r = item.r, c = item.c;
    const mask = typeof item.mask === 'number' ? (item.mask & 15) : parseMyopiaMask(item.dirs);
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= fr || c < 0 || c >= fc) {
      throw new Error(`Myopia clue out of bounds at ${r},${c}`);
    }
    if (!mask) { impossible = true; continue; }
    const f = r * fc + c;
    if (myopiaAt[f] >= 0) {
      if (myopiaMask[f] !== mask) impossible = true;
      continue;
    }
    if (faceExt && faceExt[f]) { impossible = true; continue; }

    // Precompute orthogonal edge rays in all 4 directions:
    // d=0 (U): top edges of (r, c), (r-1, c), ..., (0, c)
    // d=1 (R): right edges of (r, c), (r, c+1), ..., (r, fc-1)
    // d=2 (D): bottom edges of (r, c), (r+1, c), ..., (fr-1, c)
    // d=3 (L): left edges of (r, c), (r, c-1), ..., (r, 0)
    const rays = [null, null, null, null];
    const uRay = new Int32Array(r + 1);
    for (let s = 0; s <= r; s++) uRay[s] = fe[((r - s) * fc + c) * 4 + 0];
    rays[0] = uRay;

    const rRay = new Int32Array(fc - c);
    for (let s = 0; s < fc - c; s++) rRay[s] = fe[(r * fc + (c + s)) * 4 + 1];
    rays[1] = rRay;

    const dRay = new Int32Array(fr - r);
    for (let s = 0; s < fr - r; s++) dRay[s] = fe[((r + s) * fc + c) * 4 + 2];
    rays[2] = dRay;

    const lRay = new Int32Array(c + 1);
    for (let s = 0; s <= c; s++) lRay[s] = fe[(r * fc + (c - s)) * 4 + 3];
    rays[3] = lRay;

    const idx = list.length;
    myopiaAt[f] = idx;
    myopiaMask[f] = mask;
    list.push({ r, c, f, mask, rays, forbidDist1: false });
  }

  // Build flat CSR edge -> myopia clue index mapping (`_emyOff` / `_emyData`) for O(affected) propagation
  const numEdges = P.numEdges;
  const deg = new Int32Array(numEdges);
  for (let k = 0; k < list.length; k++) {
    const rays = list[k].rays;
    for (let d = 0; d < 4; d++) {
      const ray = rays[d];
      for (let s = 0; s < ray.length; s++) {
        const x = ray[s];
        if (x >= 0) deg[x]++;
      }
    }
  }
  const off = new Int32Array(numEdges + 1);
  for (let x = 0; x < numEdges; x++) off[x + 1] = off[x] + deg[x];
  const data = new Int32Array(off[numEdges]);
  const cursor = off.slice(0, numEdges);
  for (let k = 0; k < list.length; k++) {
    const rays = list[k].rays;
    for (let d = 0; d < 4; d++) {
      const ray = rays[d];
      for (let s = 0; s < ray.length; s++) {
        const x = ray[s];
        if (x >= 0) data[cursor[x]++] = k;
      }
    }
  }

  P.myopia = list;
  P.hasMyopia = list.length > 0;
  P.myopiaAt = myopiaAt;
  P.myopiaMask = myopiaMask;
  P._emyOff = off;
  P._emyData = data;
  P.myopiaImpossible = impossible;
}

export function serializeMyopia(p, parts) {
  if (!p.myopia || !p.myopia.length) return;
  for (let k = 0; k < p.myopia.length; k++) {
    const my = p.myopia[k];
    const dirs = typeof my.mask === 'number' ? formatMyopiaMask(my.mask) : my.dirs;
    parts.push(`${my.r}:${my.c}:A${dirs}`);
  }
}

export function parseMyopiaToken(r, c, tag, out) {
  if (tag.length >= 2 && tag.length <= 5 && tag[0] === 'A') {
    const mask = parseMyopiaMask(tag.slice(1));
    if (mask) {
      out.myopia.push({ r, c, mask });
      return true;
    }
  }
  return false;
}

function transformMask(mask, swap, flipR, flipC) {
  let out = 0;
  for (let d = 0; d < 4; d++) {
    if (!(mask & (1 << d))) continue;
    let nd = d;
    if (swap) nd = nd === 0 ? 3 : nd === 3 ? 0 : nd === 1 ? 2 : 1; // U<->L, R<->D
    if (flipR && (nd === 0 || nd === 2)) nd ^= 2;
    if (flipC && (nd === 1 || nd === 3)) nd ^= 2;
    out |= (1 << nd);
  }
  return out;
}

export function symmetryMyopia(p, swap, flipR, flipC) {
  if (!p.myopia || !p.myopia.length) return '';
  const fr = p.rows - 1, fc = p.cols - 1;
  const fR = swap ? fc : fr, fC = swap ? fr : fc;
  const items = p.myopia.map((my) => {
    let r = my.r, c = my.c;
    if (swap) [r, c] = [c, r];
    if (flipR) r = fR - 1 - r;
    if (flipC) c = fC - 1 - c;
    const m2 = transformMask(my.mask, swap, flipR, flipC);
    return [r * fC + c, `${r}:${c}:A${formatMyopiaMask(m2)}`];
  }).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join(';');
  return '|MY:' + items;
}

export function rotateMyopiaCW(p) {
  if (!p.myopia || !p.myopia.length) return [];
  const fr = p.rows - 1;
  return p.myopia.map((my) => {
    const m = my.mask;
    const rotM = ((m << 1) | (m >> 3)) & 15; // U->R->D->L->U
    return { r: my.c, c: fr - 1 - my.r, mask: rotM };
  });
}

/**
 * Zero-allocation exact feasible closest-distance range for a single Myopia clue `my`
 * against edge array `e` (0=unknown, 1=ON, 2=OFF).
 * Returns `0` iff infeasible, else `(kMin << 12) | kMax` (with `1 <= kMin <= kMax < 4096`).
 */
export function myopiaRangePacked(my, e) {
  const mask = my.mask;
  const rays = my.rays;
  const INF = 10000;
  let upper = INF;

  for (let d = 0; d < 4; d++) {
    const ray = rays[d];
    const len = ray.length;
    let firstOn = INF;
    for (let s = 0; s < len; s++) {
      const x = ray[s];
      if (x >= 0 && e[x] === E_ON) { firstOn = s + 1; break; }
    }
    if (mask & (1 << d)) {
      const cap = firstOn < len ? firstOn : len;
      if (cap < upper) upper = cap;
    } else if (firstOn < INF) {
      if (firstOn - 1 < upper) upper = firstOn - 1;
    }
  }

  const kStart = my.forbidDist1 ? 2 : 1;
  if (upper < kStart) return 0;

  let kMin = 0;
  for (let k = kStart; k <= upper; k++) {
    let feasible = true;
    for (let d = 0; d < 4; d++) {
      if (!(mask & (1 << d))) continue;
      const x = rays[d][k - 1];
      if (x < 0 || e[x] === E_OFF) { feasible = false; break; }
    }
    if (feasible) { kMin = k; break; }
  }
  if (kMin === 0) return 0;

  let kMax = kMin;
  for (let k = upper; k > kMin; k--) {
    let feasible = true;
    for (let d = 0; d < 4; d++) {
      if (!(mask & (1 << d))) continue;
      const x = rays[d][k - 1];
      if (x < 0 || e[x] === E_OFF) { feasible = false; break; }
    }
    if (feasible) { kMax = k; break; }
  }
  return (kMin << 12) | kMax;
}

/** Return index of first violated Myopia clue on complete loop `e` (optionally treating `closingEdge` as E_ON), or -1. */
export function firstUnsatisfiedMyopia(P, e, closingEdge = -1) {
  if (!P.hasMyopia) return -1;
  const list = P.myopia;
  const INF = 10000;
  for (let k = 0; k < list.length; k++) {
    const my = list[k];
    const rays = my.rays;
    let minDist = INF;
    let bestMask = 0;
    for (let d = 0; d < 4; d++) {
      const ray = rays[d];
      let dist = INF;
      for (let s = 0; s < ray.length; s++) {
        const x = ray[s];
        if (x >= 0 && (e[x] === E_ON || x === closingEdge)) { dist = s + 1; break; }
      }
      if (dist < minDist) {
        minDist = dist;
        bestMask = 1 << d;
      } else if (dist === minDist && dist < INF) {
        bestMask |= (1 << d);
      }
    }
    if (minDist === INF || bestMask !== my.mask) return k;
  }
  return -1;
}

export function isMyopiaSatisfied(P, e) {
  return !P.hasMyopia || firstUnsatisfiedMyopia(P, e, -1) < 0;
}

export function firstUnsatisfiedMyopiaOnClose(P, st, closingEdge) {
  if (!P.hasMyopia) return -1;
  return firstUnsatisfiedMyopia(P, st.e, closingEdge);
}

/** Exact single-clue propagator for `P.myopia[mi]`. Returns false on contradiction. */
export function propagateMyopiaClue(P, st, mi, setEdge) {
  const my = P.myopia[mi];
  const e = st.e;
  const packed = myopiaRangePacked(my, e);
  if (!packed) return false;
  const kMin = packed >>> 12, kMax = packed & 4095;
  const mask = my.mask;
  const rays = my.rays;

  for (let d = 0; d < 4; d++) {
    const ray = rays[d];
    const isArrow = (mask & (1 << d)) !== 0;
    const offLim = isArrow ? Math.min(ray.length, kMin - 1) : Math.min(ray.length, kMin);
    for (let s = 0; s < offLim; s++) {
      const x = ray[s];
      if (x >= 0 && e[x] === E_UNKNOWN) {
        if (!setEdge(x, E_OFF)) return false;
      }
    }
    if (isArrow && kMin === kMax) {
      const x = ray[kMin - 1];
      if (x >= 0 && e[x] === E_UNKNOWN) {
        if (!setEdge(x, E_ON)) return false;
      }
    }
  }
  return true;
}

/** Live error highlights for Myopia clues from player marks alone (zero false positives). */
export function myopiaStates(P, marks) {
  if (!P.hasMyopia) return [];
  const list = P.myopia;
  const K = list.length;
  const states = new Array(K).fill('');
  const me = marks.edges; // 0 empty, 1 line (E_ON), 2 cross (E_OFF) — exact same numeric codes!

  for (let k = 0; k < K; k++) {
    if (!myopiaRangePacked(list[k], me)) states[k] = 'bad';
  }

  // Also check if player has drawn a closed loop (all active vertices have deg 0 or 2, >=1 loop edge)
  if (isClosedLoopMarks(P, me)) {
    const INF = 10000;
    for (let k = 0; k < K; k++) {
      if (states[k] === 'bad') continue;
      const my = list[k];
      let minDist = INF, bestMask = 0;
      for (let d = 0; d < 4; d++) {
        const ray = my.rays[d];
        let dist = INF;
        for (let s = 0; s < ray.length; s++) {
          const x = ray[s];
          if (x >= 0 && me[x] === 1) { dist = s + 1; break; }
        }
        if (dist < minDist) { minDist = dist; bestMask = 1 << d; }
        else if (dist === minDist && dist < INF) bestMask |= (1 << d);
      }
      if (minDist === INF || bestMask !== my.mask) states[k] = 'bad';
    }
  }

  return states;
}

/** Auto-X helper (iterative): cross out every distance < kMin on all rays and <= kMin on non-arrow rays. */
export function autoXMyopia(P, w, add) {
  if (!P.hasMyopia) return false;
  let changed = false;
  const list = P.myopia;
  for (let k = 0; k < list.length; k++) {
    const my = list[k];
    const packed = myopiaRangePacked(my, w);
    if (!packed) continue;
    const kMin = packed >>> 12;
    const mask = my.mask;
    const rays = my.rays;
    for (let d = 0; d < 4; d++) {
      const ray = rays[d];
      const isArrow = (mask & (1 << d)) !== 0;
      const offLim = isArrow ? Math.min(ray.length, kMin - 1) : Math.min(ray.length, kMin);
      for (let s = 0; s < offLim; s++) {
        const x = ray[s];
        if (x >= 0 && w[x] === 0 && add(x)) changed = true;
      }
    }
  }
  return changed;
}

/** Scan all Myopia clues for direct distance-bound deductions (`pin` or `clear`), invoking `emit(sets, info)`. */
function scanMyopiaRaySteps(P, st, emit) {
  const e = st.e;
  const list = P.myopia;
  for (let k = 0; k < list.length; k++) {
    const my = list[k];
    const packed = myopiaRangePacked(my, e);
    if (!packed) continue;
    const kMin = packed >>> 12, kMax = packed & 4095;
    const mask = my.mask;
    const rays = my.rays;
    const onSets = [];
    const offSets = [];
    for (let d = 0; d < 4; d++) {
      const ray = rays[d];
      const isArrow = (mask & (1 << d)) !== 0;
      const offLim = isArrow ? Math.min(ray.length, kMin - 1) : Math.min(ray.length, kMin);
      for (let s = 0; s < offLim; s++) {
        const x = ray[s];
        if (x >= 0 && e[x] === E_UNKNOWN) offSets.push(['e', x, E_OFF]);
      }
      if (isArrow && kMin === kMax) {
        const x = ray[kMin - 1];
        if (x >= 0 && e[x] === E_UNKNOWN) onSets.push(['e', x, E_ON]);
      }
    }
    if (onSets.length) {
      const r = emit(onSets, { mode: 'pin', myIdx: k, face: my.f, dist: kMin, mask });
      if (r) return r;
    }
    if (offSets.length) {
      const r = emit(offSets, { mode: 'clear', myIdx: k, face: my.f, dist: kMin, mask });
      if (r) return r;
    }
  }
  return null;
}

/** Beginner human rule: single-clue feasible-distance bounds (cross out closer edges; draw pinned closest edges). */
export function findMyopiaRay(P, st) {
  if (!P.hasMyopia) return [];
  const out = [];
  scanMyopiaRaySteps(P, st, (sets, info) => { out.push({ sets, info }); });
  return out;
}

/** Easy step hook for js/imagine.js (mirrors myopiaRay). */
export function findEasyMyopiaStep(P, st, tryEmit) {
  if (!P.hasMyopia) return null;
  return scanMyopiaRaySteps(P, st, (sets, info) => tryEmit('myopiaRay', sets, info));
}

/** Local contradiction check for js/imagine.js. */
export function myopiaContradiction(P, st) {
  if (!P.hasMyopia) return null;
  const e = st.e;
  const list = P.myopia;
  for (let k = 0; k < list.length; k++) {
    const my = list[k];
    if (!myopiaRangePacked(my, e)) {
      return { kind: 'myopiaBroken', face: my.f, myIdx: k, mask: my.mask };
    }
  }
  return null;
}

/** Collect all feasible distances `k` for clue `my` under edge state `e`. */
function feasibleDistances(my, e) {
  const packed = myopiaRangePacked(my, e);
  if (!packed) return [];
  const kMin = packed >>> 12, kMax = packed & 4095;
  const out = [];
  for (let k = kMin; k <= kMax; k++) {
    let good = true;
    for (let d = 0; d < 4; d++) {
      if ((my.mask & (1 << d)) && (my.rays[d][k - 1] < 0 || e[my.rays[d][k - 1]] === E_OFF)) {
        good = false;
        break;
      }
    }
    if (good) out.push(k);
  }
  return out;
}

/**
 * Test placing `my` at exact closest distance `k` inside scratch edge buffer `e2` (initialized from `st.e`),
 * with `maxHops` (0 or 1) of strictly local vertex degree-2 / dead-end propagation and immediate peer Myopia validity.
 * Uses flat stamp buffers (no Set/slice allocations per call); caller may roll back `e2` using `touched`.
 */
function testMyopiaDistanceInto(P, e2, my, k, maxHops, touched) {
  touched.length = 0;
  for (let d = 0; d < 4; d++) {
    const ray = my.rays[d];
    const isA = (my.mask & (1 << d)) !== 0;
    const offLim = isA ? Math.min(ray.length, k - 1) : Math.min(ray.length, k);
    for (let s = 0; s < offLim; s++) {
      const x = ray[s];
      if (x >= 0) {
        if (e2[x] === E_ON) return { ok: false, why: 'ray' };
        if (e2[x] === E_UNKNOWN) { e2[x] = E_OFF; touched.push(x); }
      }
    }
    if (isA) {
      const x = ray[k - 1];
      if (x < 0 || e2[x] === E_OFF) return { ok: false, why: 'ray' };
      if (e2[x] === E_UNKNOWN) { e2[x] = E_ON; touched.push(x); }
    }
  }

  const { ed, edgeA, edgeB, fullBoard, isVoid, _emyOff: emyOff, _emyData: emyData, myopia } = P;
  let fCur = scrFrontA, fNxt = scrFrontB;
  let fLen = 0;
  if (++scrVStampId >= 0x7ffffff0) { scrVStamp.fill(0); scrVStampId = 1; }
  let vSt = scrVStampId;
  for (let i = 0; i < touched.length; i++) {
    const x = touched[i];
    const a = edgeA[x], b = edgeB[x];
    if (scrVStamp[a] !== vSt) { scrVStamp[a] = vSt; fCur[fLen++] = a; }
    if (scrVStamp[b] !== vSt) { scrVStamp[b] = vSt; fCur[fLen++] = b; }
  }

  let checkStart = 0;
  for (let hop = 0; hop <= maxHops; hop++) {
    let nLen = 0;
    let nvSt = 0;
    const hopStart = touched.length;
    if (hop < maxHops) {
      if (++scrVStampId >= 0x7ffffff0) { scrVStamp.fill(0); scrVStampId = 1; }
      nvSt = scrVStampId;
    }
    for (let fi = 0; fi < fLen; fi++) {
      const v = fCur[fi];
      const base = v * 4;
      let on = 0, unk = 0, u0 = -1;
      for (let d = 0; d < 4; d++) {
        const x = ed[base + d];
        if (x < 0) continue;
        const ev = e2[x];
        if (ev === E_ON) on++;
        else if (ev === E_UNKNOWN) { if (unk === 0) u0 = x; unk++; }
      }
      if (on > 2) return { ok: false, why: 'deg3', cell: v, hops: hop };
      if (on === 1 && unk === 0) return { ok: false, why: 'deadEnd', cell: v, hops: hop };
      if (fullBoard && !isVoid[v] && on + unk < 2) return { ok: false, why: 'deadEnd', cell: v, hops: hop };
      if (hop === maxHops) continue;

      if (on === 2 && unk > 0) {
        for (let d = 0; d < 4; d++) {
          const x = ed[base + d];
          if (x >= 0 && e2[x] === E_UNKNOWN) {
            e2[x] = E_OFF;
            touched.push(x);
            const a = edgeA[x], b = edgeB[x];
            if (scrVStamp[a] !== nvSt) { scrVStamp[a] = nvSt; fNxt[nLen++] = a; }
            if (scrVStamp[b] !== nvSt) { scrVStamp[b] = nvSt; fNxt[nLen++] = b; }
          }
        }
      } else if (on === 1 && unk === 1) {
        e2[u0] = E_ON;
        touched.push(u0);
        const a = edgeA[u0], b = edgeB[u0];
        if (scrVStamp[a] !== nvSt) { scrVStamp[a] = nvSt; fNxt[nLen++] = a; }
        if (scrVStamp[b] !== nvSt) { scrVStamp[b] = nvSt; fNxt[nLen++] = b; }
      } else if (on === 0 && unk === 1 && !(fullBoard && !isVoid[v])) {
        e2[u0] = E_OFF;
        touched.push(u0);
        const a = edgeA[u0], b = edgeB[u0];
        if (scrVStamp[a] !== nvSt) { scrVStamp[a] = nvSt; fNxt[nLen++] = a; }
        if (scrVStamp[b] !== nvSt) { scrVStamp[b] = nvSt; fNxt[nLen++] = b; }
      }
    }

    // Check peer Myopia clues affected by edges added in this hop
    const checkEnd = hop === 0 ? hopStart : touched.length;
    if (checkStart < checkEnd) {
      if (++scrMStampId >= 0x7ffffff0) { scrMStamp.fill(0); scrMStampId = 1; }
      const mSt = scrMStampId;
      for (let i = checkStart; i < checkEnd; i++) {
        const x = touched[i];
        for (let p = emyOff[x]; p < emyOff[x + 1]; p++) {
          const m2 = emyData[p];
          if (scrMStamp[m2] === mSt) continue;
          scrMStamp[m2] = mSt;
          if (!myopiaRangePacked(myopia[m2], e2)) {
            return { ok: false, why: 'peer', peerFace: myopia[m2].f, hops: hop };
          }
        }
      }
    }
    checkStart = hopStart;
    if (!nLen) break;
    const tmp = fCur; fCur = fNxt; fNxt = tmp;
    fLen = nLen;
  }
  return { ok: true };
}

/** Medium rule: eliminate candidate distance(s) `k` of a Myopia clue that immediately cause a dead end, 3-way branch, or peer Myopia conflict. */
/** Emit unknown ray edges forced when a Myopia clue's surviving distances span `[newMin..newMax]`. */
function collectMyopiaRaySets(my, e, newMin, newMax) {
  const sets = [];
  const mask = my.mask, rays = my.rays;
  for (let d = 0; d < 4; d++) {
    const ray = rays[d];
    const isA = (mask & (1 << d)) !== 0;
    const offLim = isA ? Math.min(ray.length, newMin - 1) : Math.min(ray.length, newMin);
    for (let s = 0; s < offLim; s++) {
      const x = ray[s];
      if (x >= 0 && e[x] === E_UNKNOWN) sets.push(['e', x, E_OFF]);
    }
    if (isA && newMin === newMax) {
      const x = ray[newMin - 1];
      if (x >= 0 && e[x] === E_UNKNOWN) sets.push(['e', x, E_ON]);
    }
  }
  return sets;
}

/** Medium rule: eliminate candidate distance(s) `k` of a Myopia clue that immediately cause a dead end, 3-way branch, or peer Myopia conflict. */
export function findMyopiaLocalDist(P, st) {
  if (!P.hasMyopia) return [];
  const e = st.e;
  ensureMyoLocalScratch(P.N, P.numEdges, P.myopia.length);
  const e2 = scrBranchE[0];
  e2.set(e);
  const touched = [];
  const out = [];
  for (let mi = 0; mi < P.myopia.length; mi++) {
    const my = P.myopia[mi];
    const cands = feasibleDistances(my, e);
    if (cands.length < 2) continue;
    const origMin = cands[0];
    const surv = [];
    const elim = [];
    for (let i = 0; i < cands.length; i++) {
      const k = cands[i];
      const res = testMyopiaDistanceInto(P, e2, my, k, 0, touched);
      for (let t = 0; t < touched.length; t++) e2[touched[t]] = E_UNKNOWN;
      if (res.ok) surv.push(k);
      else elim.push({ k, why: res.why, cell: res.cell, peerFace: res.peerFace });
    }
    if (!surv.length || surv.length === cands.length) continue;
    const newMin = surv[0], newMax = surv[surv.length - 1];
    const sets = collectMyopiaRaySets(my, e, newMin, newMax);
    if (!sets.length) continue;
    const sample = elim[0];
    out.push({
      sets,
      info: {
        myIdx: mi, face: my.f, mask: my.mask,
        origMin, newMin, pinned: newMin === newMax,
        elimDist: sample.k, elimDists: elim.map((x) => x.k),
        why: sample.why, cell: sample.cell, peerFace: sample.peerFace,
      },
    });
  }
  return out;
}

/** Hard rule (weight 29): 1-hop local forced-exit check eliminates impossible candidate distance(s), pinning a single distance or raising the minimum distance. */
export function findMyopiaDistElim(P, st, opts) {
  if (!P.hasMyopia) return [];
  const e = st.e;
  ensureMyoLocalScratch(P.N, P.numEdges, P.myopia.length);
  const e2 = scrBranchE[0];
  e2.set(e);
  const touched = [];
  const sc = opts && opts.stepCache;
  const probeCache = sc ? (sc.myopiaProbe || (sc.myopiaProbe = new Map())) : null;
  const out = [];
  for (let mi = 0; mi < P.myopia.length; mi++) {
    const my = P.myopia[mi];
    const cands = feasibleDistances(my, e);
    if (cands.length < 2 || cands.length > 3) continue;
    const origMin = cands[0];
    const surv = [];
    const elim = [];
    for (let i = 0; i < cands.length; i++) {
      const k = cands[i];
      const res = testMyopiaDistanceInto(P, e2, my, k, 1, touched);
      for (let t = 0; t < touched.length; t++) e2[touched[t]] = E_UNKNOWN;
      if (res.ok) surv.push(k);
      else elim.push({ k, why: res.why, cell: res.cell, peerFace: res.peerFace });
    }
    if (probeCache) probeCache.set(mi, { surv, elim });
    if (!surv.length || !elim.length) continue;
    const newMin = surv[0], newMax = surv[surv.length - 1];
    const sets = collectMyopiaRaySets(my, e, newMin, newMax);
    if (!sets.length) continue;
    const sample = elim[0];
    out.push({
      sets,
      info: {
        myIdx: mi, face: my.f, mask: my.mask,
        origMin, newMin, pinned: newMin === newMax,
        elimDist: sample.k, elimDists: elim.map((x) => x.k),
        why: sample.why, cell: sample.cell, peerFace: sample.peerFace,
      },
    });
  }
  return out;
}

/** Hard rule (weight 31): when 2-3 feasible distances survive 1-hop checks, any edge forced identically across all surviving distances must hold. */
export function findMyopiaCommon(P, st, opts) {
  if (!P.hasMyopia) return [];
  const e = st.e;
  ensureMyoLocalScratch(P.N, P.numEdges, P.myopia.length);
  const probeCache = opts && opts.stepCache && opts.stepCache.myopiaProbe;
  const out = [];

  for (let mi = 0; mi < P.myopia.length; mi++) {
    const my = P.myopia[mi];
    const cached = probeCache ? probeCache.get(mi) : null;
    let cands;
    let elim;
    if (cached) {
      if (cached.surv.length < 2) continue;
      cands = cached.surv;
      elim = cached.elim;
    } else {
      cands = feasibleDistances(my, e);
      if (cands.length < 2 || cands.length > 3) continue;
      elim = [];
    }
    const surv = [];
    for (let i = 0; i < cands.length; i++) {
      const k = cands[i];
      const slot = surv.length;
      const e2 = scrBranchE[slot];
      e2.set(e);
      const touched = [];
      const res = testMyopiaDistanceInto(P, e2, my, k, 1, touched);
      if (res.ok) surv.push({ k, e2, touched });
      else if (!cached) elim.push({ k, why: res.why, cell: res.cell, peerFace: res.peerFace });
    }
    if (surv.length < 2) continue;

    // Intersect all surviving branches over edges touched in branch 0
    if (++scrEStampId >= 0x7ffffff0) { scrEStamp.fill(0); scrEStampId = 1; }
    const eSt = scrEStampId;
    const sets = [];
    const base = surv[0];
    for (let i = 0; i < base.touched.length; i++) {
      const x = base.touched[i];
      if (scrEStamp[x] === eSt || e[x] !== E_UNKNOWN) continue;
      scrEStamp[x] = eSt;
      const val = base.e2[x];
      if (val === E_UNKNOWN) continue;
      let allAgree = true;
      for (let b = 1; b < surv.length; b++) {
        if (surv[b].e2[x] !== val) { allAgree = false; break; }
      }
      if (allAgree) sets.push(['e', x, val]);
    }
    if (sets.length) {
      out.push({
        sets,
        info: {
          myIdx: mi, face: my.f, mask: my.mask,
          dists: surv.map((s) => s.k),
          eliminated: elim.length ? elim[0] : null,
        },
      });
    }
  }
  return out;
}

export const MYOPIA_RULES = [
  {
    id: 'myopiaRay',
    tier: 'Beginner',
    weight: 4,
    find: findMyopiaRay,
    label: 'arrow clue bounds the closest loop segment distance (blocking closer non-arrow edges or pinning the unique distance)',
  },
  {
    id: 'myopiaLocalDist',
    tier: 'Medium',
    weight: 12,
    find: findMyopiaLocalDist,
    label: 'candidate distance for a Myopia arrow clue immediately causes a dead end, 3-way branch, or peer arrow conflict',
  },
  {
    id: 'myopiaDistElim',
    tier: 'Hard',
    weight: 29,
    find: findMyopiaDistElim,
    label: 'following immediate forced exits one step ahead eliminates impossible candidate distance(s) for a Myopia arrow clue, pinning its distance or raising its minimum',
  },
  {
    id: 'myopiaCommon',
    tier: 'Hard',
    weight: 31,
    find: findMyopiaCommon,
    label: 'when two or more feasible distances survive for a Myopia clue, every surviving distance forces the same local loop edge or cross',
  },
];

function dirListWords(mask) {
  const out = [];
  for (let d = 0; d < 4; d++) if (mask & (1 << d)) out.push(DIR_WORD[d]);
  return out.join('/');
}

function arrowNoun(mask) {
  let n = 0;
  for (let d = 0; d < 4; d++) if (mask & (1 << d)) n++;
  return n === 1 ? 'arrow' : 'arrows';
}

export function explainMyopiaStep(P, step, helpers) {
  const { rule, info, targets } = step;
  const { cellName, faceName, describeMarks, roles, nudgeRoles, ann } = helpers;
  if (rule === 'myopiaRay') {
    const dirs = dirListWords(info.mask);
    const noun = arrowNoun(info.mask);
    const faces = { in: [], out: [], clue: [info.face], focus: [], anchored: false };
    const nudge = `Look at the highlighted Myopia ${noun} (${dirs}) — compare how close the nearest loop segment can be in each direction.`;
    const text = info.mode === 'pin'
      ? `For the highlighted ${dirs} ${noun}, distance ${info.dist} is the only remaining closest distance, so we must ${describeMarks(P, targets)}.`
      : (info.mask === 15 && info.dist === 2 && P.myopia[info.myIdx]?.forbidDist1)
        ? `The highlighted 4-way arrows at distance 1 would close an invalid 1×1 loop around themselves, so all four arrows must reach at least distance 2: ${describeMarks(P, targets)}.`
        : `The highlighted ${dirs} ${noun} cannot hit a loop segment closer than distance ${info.dist}, so closer or tied non-arrow positions must stay empty: ${describeMarks(P, targets)}.`;
    return { nudge, text, faces };
  }
  if (rule === 'myopiaLocalDist' || rule === 'myopiaDistElim') {
    const { joinList } = helpers;
    const dirs = dirListWords(info.mask);
    const noun = arrowNoun(info.mask);
    const clueFaces = [info.face];
    const hasPeer = info.why === 'peer' && info.peerFace !== undefined && info.peerFace !== info.face;
    if (hasPeer) clueFaces.push(info.peerFace);
    if (info.cell !== undefined && info.cell >= 0) {
      roles.focus.push(info.cell);
      nudgeRoles.focus.push(info.cell);
    }
    const faces = { in: [], out: [], clue: clueFaces, focus: [], anchored: false };
    const selfLbl = hasPeer ? `the ${dirs} ${noun} at ${ann ? ann.face(info.face) : faceName(P, info.face)}` : `the highlighted ${dirs} ${noun}`;
    const peerLbl = hasPeer ? `the Myopia arrows at ${ann ? ann.face(info.peerFace) : faceName(P, info.peerFace)}` : '';
    const reason = info.why === 'deg3' ? `forces 3 lines at ${cellName(P, info.cell)}`
      : info.why === 'deadEnd' ? `traps a dead end at ${cellName(P, info.cell)}`
      : info.why === 'peer' ? `breaks ${peerLbl || `the Myopia arrows at ${faceName(P, info.peerFace)}`}`
      : 'is locally blocked';
    const hopNote = rule === 'myopiaDistElim' ? ' via forced exits' : '';
    const nudge = rule === 'myopiaDistElim'
      ? `Look at the highlighted Myopia ${noun} (${dirs}) — trace its immediate forced exits to rule out impossible distances.`
      : `Look at the highlighted Myopia ${noun} (${dirs}) — check which nearest-segment distances can fit locally.`;
    const verdict = info.pinned
      ? `pinning distance ${info.newMin}`
      : `raising its minimum distance to ${info.newMin}`;
    const elims = info.elimDists || [info.elimDist];
    let distsStr = `${info.elimDist}`;
    if (elims.length >= 3 && elims[elims.length - 1] - elims[0] === elims.length - 1) {
      distsStr = `${elims[0]}–${elims[elims.length - 1]}`;
    } else if (elims.length > 1) {
      distsStr = joinList(elims.map(String));
    }
    const text = elims.length > 1
      ? `For ${selfLbl}, distances ${distsStr} fail${hopNote} (distance ${info.elimDist} ${reason}), ${verdict}: ${describeMarks(P, targets)}.`
      : `For ${selfLbl}, distance ${info.elimDist} ${reason}${hopNote}, ${verdict}: ${describeMarks(P, targets)}.`;
    return { nudge, text, faces };
  }
  if (rule === 'myopiaCommon') {
    const dirs = dirListWords(info.mask);
    const noun = arrowNoun(info.mask);
    const clueFaces = [info.face];
    if (info.eliminated && info.eliminated.why === 'peer' && info.eliminated.peerFace !== undefined) {
      clueFaces.push(info.eliminated.peerFace);
    }
    const faces = { in: [], out: [], clue: clueFaces, focus: [], anchored: false };
    const nudge = `Look at the highlighted Myopia ${noun} (${dirs}) — compare its remaining possible distances (${info.dists.join(' or ')}).`;
    const text = `Whether the highlighted ${dirs} ${noun} ${noun === 'arrow' ? 'hits' : 'hit'} at distance ${info.dists.join(' or ')}, immediate local exits force the same move: ${describeMarks(P, targets)}.`;
    return { nudge, text, faces };
  }
  return null;
}

export function describeMyopiaChainStep(P, step, helpers) {
  if (step.rule !== 'myopiaRay') return null;
  const { faceName, edgeName, joinList } = helpers;
  const info = step.info || {};
  const sets = step.sets || [];
  const onSegs = sets.filter(([k, , v]) => k === 'e' && v === E_ON).map(([, x]) => edgeName(P, x));
  const offSegs = sets.filter(([k, , v]) => k === 'e' && v === E_OFF).map(([, x]) => edgeName(P, x));
  const detail = onSegs.length && onSegs.length <= 3
    ? ` (drawing ${joinList(onSegs)})`
    : (offSegs.length && offSegs.length <= 3 ? ` (crossing out ${joinList(offSegs)})` : '');
  return info.mode === 'pin'
    ? `arrows at ${faceName(P, info.face)} pin the closest segment at distance ${info.dist}${detail}`
    : `arrows at ${faceName(P, info.face)} push the nearest segment to distance ${info.dist}${detail}`;
}

/** Build crisp SVG arrow paths radiating from (cx, cy) with unit cell size `S`. */
function arrowPaths(cx, cy, S, mask) {
  const r0 = S * 0.04;
  const tip = S * 0.34;
  const head = S * 0.11;
  const wing = S * 0.085;
  let d = '';
  if (mask & 1) { // Up
    const y1 = cy - r0, y2 = cy - tip;
    d += `M${cx} ${y1}L${cx} ${y2}M${cx - wing} ${y2 + head}L${cx} ${y2}L${cx + wing} ${y2 + head}`;
  }
  if (mask & 2) { // Right
    const x1 = cx + r0, x2 = cx + tip;
    d += `M${x1} ${cy}L${x2} ${cy}M${x2 - head} ${cy - wing}L${x2} ${cy}L${x2 - head} ${cy + wing}`;
  }
  if (mask & 4) { // Down
    const y1 = cy + r0, y2 = cy + tip;
    d += `M${cx} ${y1}L${cx} ${y2}M${cx - wing} ${y2 - head}L${cx} ${y2}L${cx + wing} ${y2 - head}`;
  }
  if (mask & 8) { // Left
    const x1 = cx - r0, x2 = cx - tip;
    d += `M${x1} ${cy}L${x2} ${cy}M${x2 + head} ${cy - wing}L${x2} ${cy}L${x2 + head} ${cy + wing}`;
  }
  return d;
}

export const myopiaVariant = {
  id: 'myopia',
  name: 'Myopia',
  field: 'myopia',
  ruleFlag: 'myopiaOnly',
  closeInfoKey: 'myopiaIdx',
  active: (P) => Boolean(P && P.hasMyopia),
  stateKey: 'myopiaState',
  helpCardId: 'help-card-myopia',
  helpClause: 'matching every Myopia arrow square',
  guideAnchor: '#variant-myopia',
  hintClueLabel: null,
  hasHintClue: null,
  docSection: {
    id: 'variant-myopia',
    title: 'Myopia',
    icon: '↔️',
    summaryMd: 'Arrows inside a square point in **all** orthogonal directions that tie for the **nearest** loop segment from that square. Every non-arrow direction must either hit the loop strictly farther away or not hit it at all. Arrow squares may lie inside or outside the loop.',
    summaryHtml: 'Arrows inside a square point in <b>all</b> orthogonal directions that tie for the <b>nearest</b> loop segment from that square. Every non-arrow direction must either hit the loop strictly farther away or not hit it at all. Arrow squares may lie inside or outside the loop.',
  },
  compile: compileMyopia,
  serialize: serializeMyopia,
  parseToken: parseMyopiaToken,
  symmetry: symmetryMyopia,
  rotateCW: rotateMyopiaCW,
  isSatisfied: isMyopiaSatisfied,
  firstUnsatisfiedOnClose: firstUnsatisfiedMyopiaOnClose,
  propagateClue: propagateMyopiaClue,
  clueStates: myopiaStates,
  autoX: autoXMyopia,
  autoXIterative: true,
  shadeAnchors: () => [],
  rules: MYOPIA_RULES,
  explain: explainMyopiaStep,
  describeChainStep: describeMyopiaChainStep,
  describeCloseTarget(P, info, { faceName }) {
    const my = info.myopiaIdx !== undefined && info.myopiaIdx >= 0 && P.myopia ? P.myopia[info.myopiaIdx] : null;
    if (!my) return null;
    return {
      label: `the Myopia arrows at ${faceName(P, my.f)}`,
      shortLabel: `the arrows at ${faceName(P, my.f)}`,
      faces: { in: [], out: [], clue: [my.f], focus: [], anchored: false },
    };
  },
  describeBroke(P, broke, { faceName }) {
    if (broke.kind === 'myopiaBroken') {
      return {
        text: `the Myopia arrows at ${faceName(P, broke.face)} can no longer match the nearest loop segment`,
        cells: [],
        area: [],
        face: broke.face,
      };
    }
    return null;
  },
  preservesSymmetry(P, def) {
    const fr = P.rows - 1, fc = P.cols - 1;
    // Map direction d under symmetry def
    const dirMap = [0, 1, 2, 3].map((d) => {
      const dr = d === 0 ? -1 : d === 2 ? 1 : 0;
      const dc = d === 1 ? 1 : d === 3 ? -1 : 0;
      const [r0, c0] = def.map(1, 1, 3, 3);
      const [r1, c1] = def.map(1 + dr, 1 + dc, 3, 3);
      const ndr = r1 - r0, ndc = c1 - c0;
      return ndr === -1 ? 0 : ndc === 1 ? 1 : ndr === 1 ? 2 : 3;
    });
    for (let r = 0; r < fr; r++) {
      for (let c = 0; c < fc; c++) {
        const m1 = P.myopiaMask[r * fc + c];
        const [r2, c2] = def.map(r, c, fr, fc);
        const m2 = P.myopiaMask[r2 * fc + c2];
        let mapped = 0;
        for (let d = 0; d < 4; d++) if (m1 & (1 << d)) mapped |= (1 << dirMap[d]);
        if (mapped !== m2) return false;
      }
    }
    return true;
  },
  auditLabel: 'Myopia arrows',
  auditSeed: 89012,
  auditCompiled(P) {
    return P.myopiaImpossible ? 'invalid Myopia clue mask or void overlap' : null;
  },
  badKeyPrefix: 'my',
  renderLayer: 'face',
  renderBoard(P, { S, vx, vy, states, show }) {
    let g = '';
    const rHub = S * 0.055;
    for (let k = 0; k < P.myopia.length; k++) {
      const my = P.myopia[k];
      const cx = vx(my.c) + S / 2, cy = vy(my.r) + S / 2;
      const st = states[k] === 'bad' && show.has(`my${k}`) ? ' bad' : '';
      g += `<circle class="myopia-hub${st}" cx="${cx}" cy="${cy}" r="${rHub}"/>`;
      g += `<path class="myopia-arrow${st}" d="${arrowPaths(cx, cy, S, my.mask)}"/>`;
    }
    return g;
  },
  renderPrint(P, { INK }) {
    let g = '';
    for (const my of P.myopia) {
      const cx = my.c + 0.5, cy = my.r + 0.5;
      g += `<circle class="myopia-print-hub" cx="${cx}" cy="${cy}" r="0.055" fill="${INK}"/>`;
      g += `<path class="myopia-print-arrow" d="${arrowPaths(cx, cy, 1, my.mask)}" fill="none" stroke="${INK}" stroke-width="0.065" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
    return g;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    for (const my of P.myopia) {
      const cx = vx(my.c) + S / 2, cy = vy(my.r) + S / 2;
      g += `<circle cx="${cx}" cy="${cy}" r="${S * 0.055}" fill="#5e35b1"/>`;
      g += `<path d="${arrowPaths(cx, cy, S, my.mask)}" fill="none" stroke="#5e35b1" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
    return g;
  },
};
