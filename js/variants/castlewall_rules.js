// Castle Wall human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { E_UNKNOWN, E_ON, E_OFF, DIR_WORD, DIR_ARROW } from '../constants.js';
import { checkFaceSplit } from '../dual_solver.js';
import { firstUnsatisfiedCastle, GRP_SINGLE, GRP_RUN, GRP_EXACT1, GRP_MAX1, GRP_CROSS_MAX1, GRP_CROSS_MIN1, cwIsBlk, cwIsOn, cwSharedVert, partitionCastleRay, rayNeedsDP, evalCastleRayDP, getRbScratch, checkCastleRayBoundOne, emitCastleArrow } from './castlewall.js';

// ------------------------------------------------------------ Exact solver propagation & ray bounds

// Reusable scratch arrays for parity union-find and zero-alloc ray bounds
let cwPar = new Int32Array(0);
let cwDiff = new Uint8Array(0);
let cwRank = new Uint8Array(0);
let cwCompBad = new Uint8Array(0);
let cwCompSeen = new Int8Array(0);
let cwUnk = new Int32Array(0);
let activeCastleBaseSnap = null;

/** Capture a precomputed Castle Wall parity union-find snapshot for an exact-propagated `stBase`. */
export function captureCastleParityBase(P, stBase) {
  if (!P.hasCastleWalls || P.castleImpossible || !P._cwEdgeX) return null;
  const { rows, cols, _cwEdgeX, _cwEdgeFA, _cwEdgeFB, _cwAnchorF, _cwAnchorWant } = P;
  const F = (rows - 1) * (cols - 1), EXT = F, V = F + 1;
  if (cwPar.length < V) {
    cwPar = new Int32Array(V);
    cwDiff = new Uint8Array(V);
    cwRank = new Uint8Array(V);
    cwCompBad = new Uint8Array(V);
    cwCompSeen = new Int8Array(V);
  }
  for (let i = 0; i < V; i++) { cwPar[i] = i; cwDiff[i] = 0; cwRank[i] = 0; }
  const find = (u) => {
    let r = u, p = 0;
    while (cwPar[r] !== r) { p ^= cwDiff[r]; r = cwPar[r]; }
    let cur = u, acc = p;
    while (cwPar[cur] !== r) {
      const nxt = cwPar[cur];
      const d = cwDiff[cur];
      cwPar[cur] = r;
      cwDiff[cur] = acc;
      acc ^= d;
      cur = nxt;
    }
    return r;
  };
  const link = (u, v, xor) => {
    const ru = find(u), rv = find(v);
    const pu = cwDiff[u], pv = cwDiff[v];
    if (ru === rv) return (pu ^ pv) === xor;
    if (rv === EXT || (ru !== EXT && cwRank[ru] < cwRank[rv])) {
      cwPar[ru] = rv; cwDiff[ru] = pu ^ pv ^ xor;
    } else {
      cwPar[rv] = ru; cwDiff[rv] = pu ^ pv ^ xor;
      if (ru !== EXT && cwRank[ru] === cwRank[rv]) cwRank[ru]++;
    }
    return true;
  };
  const e = stBase.e;
  const nEdges = _cwEdgeX.length;
  if (cwUnk.length < nEdges) cwUnk = new Int32Array(nEdges);
  let nUnk = 0;
  for (let i = 0; i < nEdges; i++) {
    const ev = e[_cwEdgeX[i]];
    if (ev === E_UNKNOWN) { cwUnk[nUnk++] = i; continue; }
    if (!link(_cwEdgeFA[i], _cwEdgeFB[i], ev === E_ON ? 1 : 0)) return null;
  }
  for (let i = 0; i < _cwAnchorF.length; i++) {
    if (!link(EXT, _cwAnchorF[i], _cwAnchorWant[i])) return null;
  }
  return {
    P,
    V,
    par: cwPar.slice(0, V),
    diff: cwDiff.slice(0, V),
    rank: cwRank.slice(0, V),
    unk: cwUnk.slice(0, nUnk),
  };
}

export function setCastleParityBase(snap) {
  activeCastleBaseSnap = snap;
}
let lastParityBadIdx = 0;

/**
 * Incremental propagation for one numbered Castle Wall clue during exact search.
 * Returns false on contradiction.
 */
export function propagateCastleClue(P, st, ci, setEdge) {
  const cw = P.castle[ci];
  if (!cw.dir) return true;
  const e = st.e, es = cw.edges, len = es.length;
  let on = 0, unk = 0;
  for (let j = 0; j < len; j++) {
    const v = e[es[j]];
    if (v === E_ON) on++;
    else if (v === E_UNKNOWN) unk++;
  }
  if (on > cw.n || on + unk < cw.n) return false;
  if (unk === 0) return true;
  if (on === cw.n) {
    for (let j = 0; j < len; j++) if (e[es[j]] === E_UNKNOWN && !setEdge(es[j], E_OFF)) return false;
  } else if (on + unk === cw.n) {
    for (let j = 0; j < len; j++) if (e[es[j]] === E_UNKNOWN && !setEdge(es[j], E_ON)) return false;
  }
  return true;
}

/**
 * Fast dual-face Inside/Outside union-find for Castle Wall exact propagation.
 * Uses precomputed flat active-edge canonical face tables (zero div/mod).
 * Pass `setEdge = null` for contradiction-only checks (skips Pass 2 completely).
 * Returns false on contradiction (setting `lastParityBadIdx` to the offending W/B tile).
 */
export function propagateCastleParity(P, st, setEdge) {
  if (!P.hasCastleWalls) return true;
  if (P.castleImpossible) { lastParityBadIdx = 0; return false; }
  const { rows, cols, _cwEdgeX, _cwEdgeFA, _cwEdgeFB, _cwAnchorF, _cwAnchorWant, _cwAnchorK } = P;
  if (!_cwEdgeX) return true;
  const F = (rows - 1) * (cols - 1), EXT = F, V = F + 1;
  const snap = setEdge && activeCastleBaseSnap && activeCastleBaseSnap.P === P ? activeCastleBaseSnap : null;
  if (cwPar.length < V) {
    cwPar = new Int32Array(V);
    cwDiff = new Uint8Array(V);
    cwRank = new Uint8Array(V);
    cwCompBad = new Uint8Array(V);
    cwCompSeen = new Int8Array(V);
  }
  if (snap) {
    cwPar.set(snap.par);
    cwDiff.set(snap.diff);
    cwRank.set(snap.rank);
  } else {
    for (let i = 0; i < V; i++) { cwPar[i] = i; cwDiff[i] = 0; cwRank[i] = 0; }
  }
  if (!setEdge) {
    cwCompBad.fill(0, 0, V);
    cwCompSeen.fill(-1, 0, V);
  }
  const find = (u) => {
    let r = u, p = 0;
    while (cwPar[r] !== r) { p ^= cwDiff[r]; r = cwPar[r]; }
    let cur = u, acc = p;
    while (cwPar[cur] !== r) {
      const nxt = cwPar[cur];
      const d = cwDiff[cur];
      cwPar[cur] = r;
      cwDiff[cur] = acc;
      acc ^= d;
      cur = nxt;
    }
    return r;
  };
  const link = (u, v, xor) => {
    const ru = find(u), rv = find(v);
    const pu = cwDiff[u], pv = cwDiff[v];
    if (ru === rv) return (pu ^ pv) === xor;
    if (rv === EXT || (ru !== EXT && cwRank[ru] < cwRank[rv])) {
      cwPar[ru] = rv;
      cwDiff[ru] = pu ^ pv ^ xor;
      if (!setEdge) cwCompBad[rv] |= cwCompBad[ru];
    } else {
      cwPar[rv] = ru;
      cwDiff[rv] = pu ^ pv ^ xor;
      if (ru !== EXT && cwRank[ru] === cwRank[rv]) cwRank[ru]++;
      if (!setEdge) cwCompBad[ru] |= cwCompBad[rv];
    }
    return true;
  };

  // Link all known ON/OFF active edges first (capturing unknown edge indices for Pass 2 if setEdge is provided)
  const e = st.e;
  const nEdges = _cwEdgeX.length;
  let nUnk = 0;
  if (setEdge && cwUnk.length < nEdges) cwUnk = new Int32Array(nEdges);
  if (snap) {
    const sUnk = snap.unk;
    for (let j = 0; j < sUnk.length; j++) {
      const i = sUnk[j];
      const ev = e[_cwEdgeX[i]];
      if (ev === E_UNKNOWN) {
        cwUnk[nUnk++] = i;
        continue;
      }
      if (!link(_cwEdgeFA[i], _cwEdgeFB[i], ev === E_ON ? 1 : 0)) {
        lastParityBadIdx = _cwAnchorK.length ? _cwAnchorK[0] : 0;
        return false;
      }
    }
    // Anchors are already linked in `snap`, jump directly to Pass 2 edge forcing
    for (let j = 0; j < nUnk; j++) {
      const i = cwUnk[j];
      const a = _cwEdgeFA[i], b = _cwEdgeFB[i];
      if (find(a) === find(b)) {
        const want = (cwDiff[a] ^ cwDiff[b]) ? E_ON : E_OFF;
        if (!setEdge(_cwEdgeX[i], want)) {
          lastParityBadIdx = _cwAnchorK.length ? _cwAnchorK[0] : 0;
          return false;
        }
      }
    }
    return true;
  }
  for (let i = 0; i < nEdges; i++) {
    const ev = e[_cwEdgeX[i]];
    if (ev === E_UNKNOWN) {
      if (setEdge) cwUnk[nUnk++] = i;
      continue;
    }
    const a = _cwEdgeFA[i], b = _cwEdgeFB[i];
    if (!link(a, b, ev === E_ON ? 1 : 0)) {
      if (setEdge) {
        lastParityBadIdx = _cwAnchorK.length ? _cwAnchorK[0] : 0;
        return false;
      }
      // In contradiction-only mode (castleContradiction), mark this edge-edge conflicted component
      // rather than falsely blaming an innocent W/B Castle Wall tile or hijacking unanchored pocket parity!
      cwCompBad[find(a)] = 1;
    }
  }

  if (!setEdge) {
    // Only report a Castle Wall parity contradiction when a W/B anchor actually conflicts in a non-corrupted component
    const extRoot = find(EXT);
    const extBad = cwCompBad[extRoot];
    for (let i = 0; i < _cwAnchorF.length; i++) {
      const f = _cwAnchorF[i], want = _cwAnchorWant[i];
      const r = find(f);
      if (cwCompBad[r]) continue;
      if (r === extRoot) {
        if (!extBad && (cwDiff[f] ^ cwDiff[EXT]) !== want) {
          lastParityBadIdx = _cwAnchorK[i];
          return false;
        }
      } else {
        const eff = cwDiff[f] ^ want;
        const prev = cwCompSeen[r];
        if (prev < 0) cwCompSeen[r] = eff;
        else if (prev !== eff) {
          lastParityBadIdx = _cwAnchorK[i];
          return false;
        }
      }
    }
    return true;
  }

  // Anchor White (1) and Black (0) Castle Wall holes after edges
  for (let i = 0; i < _cwAnchorF.length; i++) {
    if (!link(EXT, _cwAnchorF[i], _cwAnchorWant[i])) {
      lastParityBadIdx = _cwAnchorK[i];
      return false;
    }
  }

  // Pass 2: force any unknown active edge whose two flanking faces are in the same parity component
  for (let j = 0; j < nUnk; j++) {
    const i = cwUnk[j];
    const a = _cwEdgeFA[i], b = _cwEdgeFB[i];
    if (find(a) === find(b)) {
      const want = (cwDiff[a] ^ cwDiff[b]) ? E_ON : E_OFF;
      if (!setEdge(_cwEdgeX[i], want)) return false;
    }
  }
  return true;
}

/**
 * Check whether closing `closingEdge` (currently UNKNOWN -> ON) would leave any Castle Wall
 * constraint unsatisfied (wrong arrow count, or wrong W/B inside/outside parity).
 * Returns the exact first unsatisfied castle index, or -1 if all match.
 */
export function firstUnsatisfiedCastleOnClose(P, st, closingEdge) {
  if (!P.hasCastle) return -1;
  const e = st.e;
  const prev = e[closingEdge];
  e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedCastle(P, e);
  e[closingEdge] = prev;
  return bad;
}

/** Contradiction check for `js/imagine.js` lookahead (ray counts, ray-diff, ray-bound, and W/B parity). */
export function castleContradiction(P, st, scopeCastles = null) {
  if (!P.hasCastle) return null;
  if (P.castleImpossible) return { kind: 'castleBroken', castleIdx: 0, over: false };
  const { castle } = P;
  const e = st.e;
  for (let k = 0; k < castle.length; k++) {
    if (scopeCastles && !scopeCastles[k]) continue;
    const cw = castle[k];
    if (!cw.dir) continue;
    let on = 0, unk = 0;
    const es = cw.edges;
    for (let j = 0; j < es.length; j++) {
      const v = e[es[j]];
      if (v === E_ON) on++;
      else if (v === E_UNKNOWN) unk++;
    }
    if (on > cw.n) return { kind: 'castleBroken', castleIdx: k, over: true };
    if (on + unk < cw.n) return { kind: 'castleBroken', castleIdx: k, over: false };
  }
  const pairs = P._castleRayDiffPairs;
  if (pairs && pairs.length) {
    for (let p = 0; p < pairs.length; p++) {
      const pr = pairs[p];
      if (scopeCastles && !scopeCastles[pr.i] && !scopeCastles[pr.j]) continue;
      const es = pr.edges;
      let on = 0, unk = 0;
      for (let j = 0; j < es.length; j++) {
        const v = e[es[j]];
        if (v === E_ON) on++;
        else if (v === E_UNKNOWN) unk++;
      }
      if (on > pr.diff) return { kind: 'castleBroken', castleIdx: pr.i, over: true };
      if (on + unk < pr.diff) return { kind: 'castleBroken', castleIdx: pr.i, over: false };
    }
  }
  for (let k = 0; k < castle.length; k++) {
    if (scopeCastles && !scopeCastles[k]) continue;
    const rc = propagateCastleRayBoundOne(P, st, k, null);
    if (rc < 0) return { kind: 'castleBroken', castleIdx: k, over: rc === -1 };
  }
  if (P.hasCastleWalls) {
    if (!propagateCastleParity(P, st, null)) {
      return { kind: 'castleParity', castleIdx: lastParityBadIdx };
    }
  }
  return null;
}


export function emitCastleRayBound(e, s, firstReasonOnly, allowMax1Parity, emit, mode = 'all') {
  const { rbUnks, rbKind, rbStart, rbLen, rbMin, rbMax, rbPerp } = getRbScratch();
  const { rem, ng, minTotal, maxTotal, oddIdx, oddCount } = s;
  const emitGroup = (g, val) => {
    const start = rbStart[g], end = start + rbLen[g];
    for (let j = start; j < end; j++) if (!emit(rbUnks[j], val)) return false;
    return true;
  };
  let reason = null;
  if (rem === minTotal) {
    if (mode === 'runBound') return null;
    for (let g = 0; g < ng; g++) {
      if (rbMin[g] === 0 && rbMax[g] > 0 && !emitGroup(g, E_OFF)) return 'abort';
    }
    return 'turnCap';
  }
  if (rem === maxTotal) {
    if (mode === 'runBound') return null;
    for (let g = 0; g < ng; g++) {
      const kd = rbKind[g];
      if (kd === GRP_RUN || kd === GRP_SINGLE || kd === GRP_CROSS_MIN1) {
        if (!emitGroup(g, E_ON)) return 'abort';
      } else if (kd === GRP_MAX1) {
        const px = rbPerp[g];
        if (px >= 0 && e[px] === E_UNKNOWN && !emit(px, E_OFF)) return 'abort';
      }
    }
    return 'turnNeed';
  }
  if (mode === 'turnPair') return null;
  let emitted = false;
  for (let g = 0; g < ng; g++) {
    if (rbKind[g] !== GRP_RUN) continue;
    const len = rbMax[g];
    if (minTotal + len > rem && (!firstReasonOnly || !reason || reason === 'runTooLong')) {
      if (!emitGroup(g, E_OFF)) return 'abort';
      reason = 'runTooLong';
      emitted = true;
    } else if (maxTotal - len < rem && (!firstReasonOnly || !reason || reason === 'runRequired')) {
      if (!emitGroup(g, E_ON)) return 'abort';
      reason = 'runRequired';
      emitted = true;
    }
  }
  if (!emitted && oddCount === 1) {
    const kd = rbKind[oddIdx];
    const needOdd = ((rem - minTotal) & 1) === 1;
    if (kd === GRP_RUN || kd === GRP_SINGLE) {
      if (!emitGroup(oddIdx, needOdd ? E_ON : E_OFF)) return 'abort';
      return 'rayParity';
    }
    if (kd === GRP_MAX1 && allowMax1Parity) {
      if (needOdd) {
        const px = rbPerp[oddIdx];
        if (px >= 0 && e[px] === E_UNKNOWN) {
          if (!emit(px, E_OFF)) return 'abort';
          return 'rayParity';
        }
      } else {
        if (!emitGroup(oddIdx, E_OFF)) return 'abort';
        return 'rayParity';
      }
    } else if (kd === GRP_CROSS_MAX1 && !needOdd) {
      if (!emitGroup(oddIdx, E_OFF)) return 'abort';
      return 'rayParity';
    } else if (kd === GRP_CROSS_MIN1 && needOdd) {
      if (!emitGroup(oddIdx, E_ON)) return 'abort';
      return 'rayParity';
    }
  }
  return reason;
}

export function castleRayBoundRuleFor(reason) {
  if (reason === 'turnCap' || reason === 'turnNeed') return 'castleTurnPair';
  if (reason === 'turnExit' || reason === 'noTurnExit') return 'castleTurnExit';
  return 'castleRunBound';
}

/**
 * Zero-allocation ray-bound partition & propagator for one Castle Wall clue `k`.
 * If `setEdge` is null, runs as a fast contradiction-only check.
 */
export function propagateCastleRayBoundOne(P, st, k, setEdge, allowDP = true) {
  if (!setEdge) return checkCastleRayBoundOne(P, st, k, allowDP, true);
  const cw = P.castle[k];
  if (!cw.dir) return 0;
  const s = partitionCastleRay(P, st, cw, false);
  if (!s) return 0;
  const { rem, ng, minTotal, maxTotal, oddCount } = s;
  if (rem < minTotal) return -1;
  if (rem > maxTotal || (oddCount === 0 && ((rem - minTotal) & 1) === 1)) return -2;
  const { rbKind, rbMax, dpForcedE, dpForcedV } = getRbScratch();
  let effMin = minTotal, effMax = maxTotal, effOdd = oddCount;
  for (let g = 0; g < ng; g++) {
    if (rbKind[g] !== GRP_RUN) continue;
    const len = rbMax[g];
    const tooLong = minTotal + len > rem;
    const required = maxTotal - len < rem;
    if (tooLong && required) return -2;
    if (tooLong) { effMax -= len; if (len & 1) effOdd--; }
    else if (required) { effMin += len; if (len & 1) effOdd--; }
  }
  if (rem < effMin) return -1;
  if (rem > effMax || (effOdd === 0 && ((rem - effMin) & 1) === 1)) return -2;
  let anyEmitted = false;
  const rc = emitCastleRayBound(st.e, s, false, true, (x, v) => {
    anyEmitted = true;
    return setEdge(x, v);
  });
  if (rc === 'abort') return -2;
  if (anyEmitted) return 0;
  if (!allowDP || !rayNeedsDP(P, st, cw, s, false)) return 0;
  const nDp = evalCastleRayDP(P, st, cw, true);
  if (nDp < 0) return nDp;
  for (let i = 0; i < nDp; i++) {
    if (!setEdge(dpForcedE[i], dpForcedV[i])) return -2;
  }
  return 0;
}

/**
 * Medium Castle Wall propagation pass (ray-diff + zero-alloc ray bounds) for `propagate()` in `js/logic.js`.
 * Pass optional `dirtyFlags` (`Uint8Array` indexed by castleIdx) to scan only dirty rays!
 */
export function propagateCastleMedium(P, st, setEdge, dirtyFlags = null) {
  if (!P.hasCastle) return true;
  const e = st.e;
  const pairs = P._castleRayDiffPairs;
  if (pairs && pairs.length) {
    for (let p = 0; p < pairs.length; p++) {
      const pr = pairs[p];
      if (dirtyFlags && !dirtyFlags[pr.i] && !dirtyFlags[pr.j]) continue;
      const es = pr.edges;
      let on = 0, unk = 0;
      for (let k = 0; k < es.length; k++) {
        const v = e[es[k]];
        if (v === E_ON) on++;
        else if (v === E_UNKNOWN) unk++;
      }
      if (on > pr.diff || on + unk < pr.diff) return false;
      if (unk === 0) continue;
      if (on === pr.diff || on + unk === pr.diff) {
        const val = on === pr.diff ? E_OFF : E_ON;
        for (let k = 0; k < es.length; k++) {
          if (e[es[k]] === E_UNKNOWN && !setEdge(es[k], val)) return false;
        }
      }
    }
  }
  for (let k = 0; k < P.castle.length; k++) {
    if (dirtyFlags && !dirtyFlags[k]) continue;
    if (propagateCastleRayBoundOne(P, st, k, setEdge) < 0) return false;
  }
  return true;
}


// ------------------------------------------------------------ Human-style solving rules

function evalCastleZeroOne(cw, k, e) {
  if (!cw.dir || cw.n !== 0) return null;
  let sets = null;
  const es = cw.edges;
  for (let j = 0; j < es.length; j++) {
    if (e[es[j]] === E_UNKNOWN) {
      if (!sets) sets = [];
      sets.push(['e', es[j], E_OFF]);
    }
  }
  return sets ? { sets, info: { castleIdx: k, cell: cw.cell, dir: cw.dir, n: 0 } } : null;
}

function evalCastleCountOne(cw, k, e) {
  if (!cw.dir || cw.n === 0) return null;
  const es = cw.edges;
  let on = 0, unk = 0;
  for (let j = 0; j < es.length; j++) {
    const v = e[es[j]];
    if (v === E_ON) on++;
    else if (v === E_UNKNOWN) unk++;
  }
  if (unk === 0 || (on !== cw.n && on + unk !== cw.n)) return null;
  const val = on === cw.n ? E_OFF : E_ON;
  const sets = [];
  for (let j = 0; j < es.length; j++) {
    if (e[es[j]] === E_UNKNOWN) sets.push(['e', es[j], val]);
  }
  return sets.length
    ? { sets, info: { castleIdx: k, cell: cw.cell, dir: cw.dir, n: cw.n, mode: val === E_ON ? 'fill' : 'done' } }
    : null;
}

function evalCastleWallGroup(gr, e) {
  const es = gr.edges;
  let sets = null;
  for (let j = 0; j < es.length; j++) {
    if (e[es[j]] === E_UNKNOWN) {
      if (!sets) sets = [];
      sets.push(['e', es[j], gr.info.val]);
    }
  }
  return sets ? { sets, info: gr.info } : null;
}

function evalCastleRayDiffPair(pr, e) {
  const es = pr.edges;
  let on = 0, unk = 0;
  for (let k = 0; k < es.length; k++) {
    const v = e[es[k]];
    if (v === E_ON) on++;
    else if (v === E_UNKNOWN) unk++;
  }
  if (unk === 0 || (on !== pr.diff && on + unk !== pr.diff)) return null;
  const val = on === pr.diff ? E_OFF : E_ON;
  const sets = [];
  for (let k = 0; k < es.length; k++) {
    if (e[es[k]] === E_UNKNOWN) sets.push(['e', es[k], val]);
  }
  if (!sets.length) return null;
  return {
    sets,
    info: {
      castleIdx: pr.i, castleIdx2: pr.j, cell: pr.cell1, cell2: pr.cell2,
      dir: pr.dir, n1: pr.n1, n2: pr.n2, diff: pr.diff, mode: val === E_ON ? 'fill' : 'done',
    },
  };
}

/** Beginner Rule 1: a 0 arrow crosses out every parallel segment along its ray. */
function findCastleZero(P, st) {
  if (!P.hasCastle) return [];
  const { castle } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < castle.length; k++) {
    const res = evalCastleZeroOne(castle[k], k, e);
    if (res) out.push(res);
  }
  return out;
}

/** Beginner Rule 2: ray count completion (on === n -> X rest; on + unk === n -> draw rest). */
function findCastleCount(P, st) {
  if (!P.hasCastle) return [];
  const { castle } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < castle.length; k++) {
    const res = evalCastleCountOne(castle[k], k, e);
    if (res) out.push(res);
  }
  return out;
}

/**
 * Beginner Rule 3: direct 1-hop Inside/Outside wall edge (uses precomputed static boundary groups).
 */
function findCastleWallEdge(P, st) {
  const groups = P._castleWallGroups;
  if (!groups || !groups.length) return [];
  const e = st.e;
  const out = [];
  for (let i = 0; i < groups.length; i++) {
    const res = evalCastleWallGroup(groups[i], e);
    if (res) out.push(res);
  }
  return out;
}

/**
 * Medium Rule 4: collinear same-direction ray difference (uses precomputed collinear suffix pairs).
 */
function findCastleRayDiff(P, st) {
  const pairs = P._castleRayDiffPairs;
  if (!pairs || !pairs.length) return [];
  const e = st.e;
  const out = [];
  for (let p = 0; p < pairs.length; p++) {
    const res = evalCastleRayDiffPair(pairs[p], e);
    if (res) out.push(res);
  }
  return out;
}

/**
 * Evaluate ray-bound partition for one Castle Wall clue `k`.
 * `mode`: `'all'` | `'turnPair'` | `'runBound'` | `'turnExit'`
 * Returns:
 *   - `{ contradiction: true }` if `rem < minTotal || rem > maxTotal`
 *   - `{ sets, info }` if a deduction is found
 *   - `null` otherwise
 */
function evalCastleRayBoundOne(P, st, k, mode = 'all') {
  const cw = P.castle[k];
  if (!cw.dir) return null;
  const s = partitionCastleRay(P, st, cw, false);
  if (!s) return null;
  const { nUnk, rem, minTotal, maxTotal, oddCount } = s;
  const { rbUnks, rbKind, rbStart, rbMax, dpForcedE, dpForcedV } = getRbScratch();
  if (rem < minTotal || rem > maxTotal || (oddCount === 0 && ((rem - minTotal) & 1) === 1)) {
    return { contradiction: true };
  }

  const sets = [];
  if (mode !== 'turnExit' && mode !== 'rayDP') {
    const reason = emitCastleRayBound(st.e, s, true, true, (x, val) => { sets.push(['e', x, val]); return true; }, mode);
    if (sets.length) {
      const { edgeA, edgeB } = P;
      const pivots = [];
      let runLen = 0;
      if (reason === 'turnCap' || reason === 'turnNeed') {
        for (let g = 0; g < s.ng; g++) {
          const kd = rbKind[g];
          if ((reason === 'turnCap' && kd === GRP_EXACT1) || (reason === 'turnNeed' && (kd === GRP_MAX1 || kd === GRP_EXACT1))) {
            const sv = cwSharedVert(edgeA, edgeB, rbUnks[rbStart[g]], rbUnks[rbStart[g] + 1]);
            if (sv >= 0) pivots.push(sv);
          }
        }
      } else if (reason === 'runTooLong' || reason === 'runRequired') {
        for (let g = 0; g < s.ng; g++) {
          if (rbKind[g] !== GRP_RUN) continue;
          const len = rbMax[g];
          const hit = reason === 'runTooLong' ? (minTotal + len > rem) : (maxTotal - len < rem);
          if (!hit) continue;
          runLen = len;
          const stIdx = rbStart[g];
          for (let j = 0; j + 1 < len; j++) {
            const sv = cwSharedVert(edgeA, edgeB, rbUnks[stIdx + j], rbUnks[stIdx + j + 1]);
            if (sv >= 0) pivots.push(sv);
          }
          break;
        }
      }
      return {
        sets,
        info: { castleIdx: k, cell: cw.cell, dir: cw.dir, n: cw.n, rem, reason, pivots, runLen },
      };
    }
    if (mode !== 'all') return null;
  }
  if (mode === 'rayDP' && rayNeedsDP(P, st, cw, s, false)) {
    const nDp = evalCastleRayDP(P, st, cw, true);
    if (nDp < 0) return { contradiction: true };
    if (nDp > 0) {
      for (let i = 0; i < nDp; i++) sets.push(['e', dpForcedE[i], dpForcedV[i]]);
      const { ed, nb, edgeA, edgeB } = P;
      const e = st.e, cell = st.cell;
      const p0 = (cw.d + 1) & 3, p1 = (cw.d + 3) & 3;
      const turnPivots = [], straightPivots = [];
      const es = cw.edges;
      for (let j = 0; j + 1 < es.length; j++) {
        if (e[es[j]] === E_OFF && e[es[j + 1]] === E_OFF) continue;
        const sv = cwSharedVert(edgeA, edgeB, es[j], es[j + 1]);
        if (sv < 0) continue;
        const on0 = cwIsOn(ed, e, sv, p0), on1 = cwIsOn(ed, e, sv, p1);
        const blk0 = cwIsBlk(ed, nb, e, cell, sv, p0), blk1 = cwIsBlk(ed, nb, e, cell, sv, p1);
        if (on0 !== on1) turnPivots.push(sv);
        else if (!on0 && !on1 && blk0 && blk1) straightPivots.push(sv);
      }
      return {
        sets,
        info: {
          castleIdx: k, cell: cw.cell, dir: cw.dir, n: cw.n, rem,
          reason: 'coupledChain',
          pivots: [...turnPivots, ...straightPivots],
          turnPivots,
          straightPivots,
          runLen: 0,
        },
      };
    }
  }

  // Probe unknown perpendicular exits along adjacent unknown ray edges (turnExit / noTurnExit).
  // Medium `turnExit`/`all` uses simple single-corridor bounds only; Hard `rayDP` enables exact 1D DP.
  const allowProbeDP = mode === 'rayDP';
  // Copy rbUnks before calling propagateCastleRayBoundOne inside the probe loop (shares rbUnks).
  const probeUnks = rbUnks.slice(0, nUnk);
  const { ed, nb, edgeA, edgeB } = P;
  const e = st.e, cell = st.cell;
  const p0 = (cw.d + 1) & 3, p1 = (cw.d + 3) & 3;
  for (let j = 0; j + 1 < probeUnks.length; j++) {
    const sv = cwSharedVert(edgeA, edgeB, probeUnks[j], probeUnks[j + 1]);
    if (sv < 0) continue;
    if (cwIsOn(ed, e, sv, p0) || cwIsOn(ed, e, sv, p1)) continue;
    const blk0 = cwIsBlk(ed, nb, e, cell, sv, p0);
    const blk1 = cwIsBlk(ed, nb, e, cell, sv, p1);
    if (blk0 === blk1) continue;
    const pDir = blk0 ? p1 : p0;
    const px = ed[sv * 4 + pDir];
    if (px < 0 || e[px] !== E_UNKNOWN) continue;
    e[px] = E_OFF;
    const offBad = propagateCastleRayBoundOne(P, st, k, null, allowProbeDP) < 0;
    let onBad = false;
    if (allowProbeDP) {
      e[px] = E_ON;
      onBad = propagateCastleRayBoundOne(P, st, k, null, true) < 0;
    }
    e[px] = E_UNKNOWN;
    if (offBad && onBad) return { contradiction: true };
    if (offBad) {
      sets.push(['e', px, E_ON]);
      return { sets, info: { castleIdx: k, cell: cw.cell, dir: cw.dir, n: cw.n, rem, reason: 'turnExit', vert: sv } };
    }
    if (onBad) {
      sets.push(['e', px, E_OFF]);
      return { sets, info: { castleIdx: k, cell: cw.cell, dir: cw.dir, n: cw.n, rem, reason: 'noTurnExit', vert: sv } };
    }
  }
  return null;
}

/**
 * Medium Rule 5a: forced turns & at-most-1 turn pairs along a Castle Wall ray pin its min/max capacity to rem.
 */
export function findCastleTurnPair(P, st) {
  if (!P.hasCastle) return [];
  const out = [];
  for (let k = 0; k < P.castle.length; k++) {
    const res = evalCastleRayBoundOne(P, st, k, 'turnPair');
    if (res && !res.contradiction) out.push(res);
  }
  return out;
}

/**
 * Medium Rule 5b: coupled straight corridors along a Castle Wall ray that are too long, required, or sole odd-length for parity.
 */
export function findCastleRunBound(P, st) {
  if (!P.hasCastle) return [];
  const out = [];
  for (let k = 0; k < P.castle.length; k++) {
    const res = evalCastleRayBoundOne(P, st, k, 'runBound');
    if (res && !res.contradiction) out.push(res);
  }
  return out;
}

/**
 * Medium Rule 5c: perpendicular turn exit along a Castle Wall ray forced ON/OFF to avoid an impossible coupled run.
 */
export function findCastleTurnExit(P, st) {
  if (!P.hasCastle) return [];
  const out = [];
  for (let k = 0; k < P.castle.length; k++) {
    const res = evalCastleRayBoundOne(P, st, k, 'turnExit');
    if (res && !res.contradiction) out.push(res);
  }
  return out;
}

/**
 * Hard Rule 6a: exact 1D ray DP resolving coupled chains of turn-limits + straight runs (and DP-backed turn exits).
 */
export function findCastleRayDP(P, st) {
  if (!P.hasCastle) return [];
  const out = [];
  for (let k = 0; k < P.castle.length; k++) {
    const res = evalCastleRayBoundOne(P, st, k, 'rayDP');
    if (res && !res.contradiction) out.push(res);
  }
  return out;
}

/**
 * Hard Rule 6: Crossing Castle Wall rays.
 * If numbered clue A forces a min/max turn bound (exact1 / max1 / min1) on the two perpendicular
 * unknown edges (p0, p1) meeting at a vertex on A's ray, feed that bound directly into any
 * crossing numbered clue B whose ray contains both p0 and p1.
 */
export function findCastleCrossRay(P, st) {
  if (!P.hasCastle) return [];
  const { castle, ed, nb, edgeA, edgeB } = P;
  const e = st.e, cell = st.cell;
  if (castle.length < 2) return [];

  // Phase 1: collect crossing-pair bounds at shared vertices along each numbered ray A
  // Map key = sv (vertex index) -> { sv, x0, x1, min, max, sourceIdx, horizSrc }
  const crossByVert = new Map();
  for (let k = 0; k < castle.length; k++) {
    const cw = castle[k];
    if (!cw.dir) continue;
    const es = cw.edges;
    let on = 0;
    const unks = [];
    for (let j = 0; j < es.length; j++) {
      const v = e[es[j]];
      if (v === E_ON) on++;
      else if (v === E_UNKNOWN) unks.push(es[j]);
    }
    const rem = cw.n - on;
    if (unks.length < 2 || rem <= 0 || rem >= unks.length) continue;
    if (propagateCastleRayBoundOne(P, st, k, null) < 0) continue;

    const p0 = (cw.d + 1) & 3, p1 = (cw.d + 3) & 3;
    const horizSrc = (cw.d & 1) === 1;
    for (let j = 0; j + 1 < unks.length; j++) {
      const u0 = unks[j], u1 = unks[j + 1];
      const sv = cwSharedVert(edgeA, edgeB, u0, u1);
      if (sv < 0) continue;
      if (cwIsBlk(ed, nb, e, cell, sv, p0) || cwIsBlk(ed, nb, e, cell, sv, p1)) continue;
      const x0 = ed[sv * 4 + p0], x1 = ed[sv * 4 + p1];
      if (x0 < 0 || x1 < 0 || e[x0] !== E_UNKNOWN || e[x1] !== E_UNKNOWN) continue;

      // Test both perpendiculars OFF (merges u0 & u1 into a coupled run)
      e[x0] = E_OFF; e[x1] = E_OFF;
      const bothOffBad = propagateCastleRayBoundOne(P, st, k, null) < 0;
      e[x0] = E_UNKNOWN; e[x1] = E_UNKNOWN;

      // Test both perpendiculars ON (fills sv to deg 2 -> kills BOTH u0 and u1)
      e[u0] = E_OFF; e[u1] = E_OFF;
      const remUnk = unks.length - 2;
      const bothOnBad = rem > remUnk || (remUnk >= 2 && propagateCastleRayBoundOne(P, st, k, null) < 0);
      e[u0] = E_UNKNOWN; e[u1] = E_UNKNOWN;

      if (!bothOffBad && !bothOnBad) continue;
      const min = bothOffBad ? 1 : 0;
      const max = bothOnBad ? 1 : 2;
      const prev = crossByVert.get(sv);
      if (!prev || (max - min) < (prev.max - prev.min)) {
        crossByVert.set(sv, { sv, x0, x1, min, max, sourceIdx: k, horizSrc });
      }
    }
  }
  if (!crossByVert.size) return [];

  // Phase 2: apply crossing-pair bounds inside each perpendicular numbered ray B
  const out = [];
  for (let kB = 0; kB < castle.length; kB++) {
    const cw = castle[kB];
    if (!cw.dir) continue;
    const usedCross = [];
    const s = partitionCastleRay(P, st, cw, false, crossByVert, usedCross);
    if (!s) continue;
    const { rem, minTotal, maxTotal, oddCount } = s;
    if (rem < minTotal || rem > maxTotal || (oddCount === 0 && ((rem - minTotal) & 1) === 1)) continue;

    const sets = [];
    const rawReason = emitCastleRayBound(e, s, true, false, (x, val) => { sets.push(['e', x, val]); return true; });
    const mode = rawReason === 'turnCap' ? 'cap'
      : rawReason === 'turnNeed' ? 'fill'
      : rawReason === 'rayParity' ? 'parity'
      : rawReason;
    if (sets.length) {
      const cp0 = usedCross[0];
      out.push({
        sets,
        info: {
          castleIdx: kB,
          castleIdx2: cp0.sourceIdx,
          cell: cw.cell,
          cell2: castle[cp0.sourceIdx].cell,
          vert: cp0.sv,
          crossMin: cp0.min,
          crossMax: cp0.max,
          dir: cw.dir,
          n: cw.n,
          rem,
          mode,
        },
      });
    }
  }
  return out;
}

/**
 * Expert (weight 82): `castleRayEscape` (strictly 1-hop) — on a numbered Castle Wall ray with
 * `rem === 1` (`u = E_ON`, rest `E_OFF`) or `unks.length === rem + 1` (`u = E_OFF`, rest `E_ON`),
 * if choosing `u` forces 1-hop adjacent shading that splits Inside shading or traps Outside shading,
 * rule out `u`.
 */
export function findCastleRayEscape(P, st, opts = null) {
  if (!P.hasCastle) return [];
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const stepCache = opts?.stepCache || null;
  const out = [];

  for (let k = 0; k < P.castle.length; k++) {
    const cw = P.castle[k];
    if (!cw.dir) continue;
    let on = 0;
    const unks = [];
    for (let j = 0; j < cw.edges.length; j++) {
      const x = cw.edges[j];
      if (e[x] === E_ON) on++;
      else if (e[x] === E_UNKNOWN) unks.push(x);
    }
    const rem = cw.n - on;
    if (unks.length < 2 || rem <= 0 || rem >= unks.length) continue;

    if (rem === 1) {
      const failEdges = [];
      let lastSplit = null;
      for (let ui = 0; ui < unks.length; ui++) {
        const u = unks[ui];
        const tempEdges = new Map();
        for (let vi = 0; vi < unks.length; vi++) {
          const x = unks[vi];
          tempEdges.set(x, x === u ? E_ON : E_OFF);
        }
        const sp = checkFaceSplit(P, st, { tempEdges, flood: 'oneHop', stepCache });
        if (sp) { failEdges.push(u); lastSplit = sp; }
      }
      if (failEdges.length) {
        out.push({
          sets: failEdges.map((u) => ['e', u, E_OFF]),
          info: {
            mode: 'rem1',
            castleIdx: k,
            cell: cw.cell,
            dir: cw.dir,
            n: cw.n,
            rem,
            failEdges,
            reason: lastSplit.reason,
            trapped: lastSplit.trapped || [],
          },
        });
        if (fast) return out;
      }
    }

    if (unks.length === rem + 1) {
      const failEdges = [];
      let lastSplit = null;
      for (let ui = 0; ui < unks.length; ui++) {
        const u = unks[ui];
        const tempEdges = new Map();
        for (let vi = 0; vi < unks.length; vi++) {
          const x = unks[vi];
          tempEdges.set(x, x === u ? E_OFF : E_ON);
        }
        const sp = checkFaceSplit(P, st, { tempEdges, flood: 'oneHop', stepCache });
        if (sp) { failEdges.push(u); lastSplit = sp; }
      }
      if (failEdges.length) {
        out.push({
          sets: failEdges.map((u) => ['e', u, E_ON]),
          info: {
            mode: 'fillMinus1',
            castleIdx: k,
            cell: cw.cell,
            dir: cw.dir,
            n: cw.n,
            rem,
            failEdges,
            reason: lastSplit.reason,
            trapped: lastSplit.trapped || [],
          },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

const CASTLE_RULES = [
  { id: 'castleZero', tier: 'Beginner', weight: 2, find: findCastleZero, label: 'a 0 arrow crosses out every parallel segment along its ray' },
  { id: 'castleCount', tier: 'Beginner', weight: 2, find: findCastleCount, label: 'a numbered arrow whose open segments match its count fills or crosses out the rest of its ray' },
  { id: 'castleWallEdge', tier: 'Beginner', weight: 3, find: findCastleWallEdge, label: 'an edge directly separating a white (inside) wall from the border or a black (outside) wall must be drawn, while same-color gaps are crossed out' },
  { id: 'castleRayDiff', tier: 'Medium', weight: 10, find: findCastleRayDiff, label: 'two same-direction arrows in the same row or column pin the exact segment count in the gap between them' },
  { id: 'castleTurnPair', tier: 'Medium', weight: 11, find: findCastleTurnPair, label: 'forced turns and at-most-1 turn pairs along an arrow ray pin its minimum or maximum segment capacity to the arrow count' },
  { id: 'castleRunBound', tier: 'Medium', weight: 12, find: findCastleRunBound, label: 'a coupled straight corridor along an arrow ray that is too long to fit, too big to omit, or the sole odd-length piece for parity is forced on or off' },
  { id: 'castleTurnExit', tier: 'Medium', weight: 13, find: findCastleTurnExit, label: 'a perpendicular exit along an arrow ray is forced on when blocking it would couple a straight run that cannot match the arrow count' },
  { id: 'castleRayDP', tier: 'Hard', weight: 36, find: findCastleRayDP, label: 'a coupled chain of turn limits and straight corridors along an arrow ray pins its remaining segments (or forces a perpendicular exit)' },
  { id: 'castleCrossRay', tier: 'Hard', weight: 38, find: findCastleCrossRay, label: 'a turn requirement along one arrow ray pins the segment count of a crossing perpendicular arrow ray' },
  { id: 'castleRayEscape', tier: 'Expert', weight: 82, find: findCastleRayEscape, label: 'finishing a tight arrow ray (1 segment left, or 1 spare open segment) forces adjacent shading that would split Inside shading or trap Outside shading' },
];

/** Fast short-circuiting Beginner-level step for `js/imagine.js` lookahead propagation. */
export function findEasyCastleStep(P, st, tryEmit, scopeCastles = null) {
  if (!P.hasCastle) return null;
  const { castle } = P;
  const e = st.e;
  // 1. castleZero & castleCount
  for (let k = 0; k < castle.length; k++) {
    if (scopeCastles && !scopeCastles[k]) continue;
    const cw = castle[k];
    if (!cw.dir) continue;
    const res = cw.n === 0 ? evalCastleZeroOne(cw, k, e) : evalCastleCountOne(cw, k, e);
    if (res) {
      const em = tryEmit(cw.n === 0 ? 'castleZero' : 'castleCount', res.sets, res.info);
      if (em) return em;
    }
  }
  // 2. castleWallEdge (static precomputed groups are tiny and already decided after turn 1;
  //    skip scope filter so multi-tile holes touching a distant anchor are never missed)
  const groups = P._castleWallGroups;
  if (groups && groups.length) {
    for (let i = 0; i < groups.length; i++) {
      const res = evalCastleWallGroup(groups[i], e);
      if (res) {
        const em = tryEmit('castleWallEdge', res.sets, res.info);
        if (em) return em;
      }
    }
  }
  return null;
}

/** Medium-level step for `js/imagine.js` lookahead (used when easy steps are exhausted). */
export function findMediumCastleStep(P, st, tryEmit, scopeCastles = null) {
  if (!P.hasCastle) return null;
  const e = st.e;
  const pairs = P._castleRayDiffPairs;
  if (pairs && pairs.length) {
    for (let p = 0; p < pairs.length; p++) {
      const pr = pairs[p];
      if (scopeCastles && !scopeCastles[pr.i] && !scopeCastles[pr.j]) continue;
      const res = evalCastleRayDiffPair(pr, e);
      if (res) {
        const em = tryEmit('castleRayDiff', res.sets, res.info);
        if (em) return em;
      }
    }
  }
  for (let k = 0; k < P.castle.length; k++) {
    if (scopeCastles && !scopeCastles[k]) continue;
    const res = evalCastleRayBoundOne(P, st, k, 'all');
    if (res && !res.contradiction) {
      const em = tryEmit(castleRayBoundRuleFor(res.info.reason), res.sets, res.info);
      if (em) return em;
    }
  }
  return null;
}

/** Describe a Castle Wall step inside an imagined chain. Returns null for non-Castle rules. */
function describeCastleChainStep(P, s, { cellName }) {
  const { rule, info = {} } = s;
  const cw = info.castleIdx !== undefined && P.castle ? P.castle[info.castleIdx] : null;
  const cn = cw ? cellName(P, cw.cell) : (info.cell !== undefined ? cellName(P, info.cell) : '');
  const arrow = cw && cw.dir ? `${cw.n}${DIR_ARROW[cw.dir]}` : '';
  switch (rule) {
    case 'castleZero':
      return `the ${arrow} clue at ${cn} crosses out its ray`;
    case 'castleCount':
      return info.mode === 'fill'
        ? `the ${arrow} clue at ${cn} needs all of its remaining open segments`
        : `the ${arrow} clue at ${cn} already has ${info.n} segment${info.n === 1 ? '' : 's'}, so the rest of its ray is off`;
    case 'castleWallEdge':
      return info.val === E_ON
        ? `the white/black inside-outside wall at ${cn} forces a separating loop edge`
        : `same-side walls around ${cn} cross out the separating edge`;
    case 'castleRayDiff':
      return `comparing the collinear arrows at ${cn} and ${cellName(P, info.cell2)} forces the gap between them`;
    case 'castleTurnPair':
      return `turn-pair bounds along the ${arrow} ray from ${cn} force its remaining segments`;
    case 'castleRunBound':
      return `a coupled straight corridor along the ${arrow} ray from ${cn} forces its segments`;
    case 'castleTurnExit':
      return `the ${arrow} ray from ${cn} forces the turn exit at ${cellName(P, info.vert)}`;
    case 'castleRayDP':
      return info.reason === 'coupledChain'
        ? `coupled turn limits and straight corridors along ${arrow} from ${cn} pin its segments`
        : `coupled constraints along ${arrow} from ${cn} force the turn exit at ${cellName(P, info.vert)}`;
    case 'castleCrossRay':
      return `the crossing arrows at ${cn} and ${cellName(P, info.cell2)} pin the segments along ${arrow}`;
    case 'castleRayEscape':
      return `shading connectivity along the ${arrow} ray from ${cn} rules out a ray segment`;
    default:
      return null;
  }
}

/** Explain a Castle Wall human rule step for Hint. Returns { text, nudge } or null if not a Castle rule. */
function explainCastleStep(P, step, helpers) {
  const { rule, info = {}, targets } = step;
  const { cellName, edgeName, joinList, describeMarks, roles, nudgeRoles } = helpers;
  const cw = info.castleIdx !== undefined && P.castle ? P.castle[info.castleIdx] : null;
  const cn = cw ? cellName(P, cw.cell) : (info.cell !== undefined ? cellName(P, info.cell) : '');
  const marks = describeMarks(P, targets);
  const arrow = cw && cw.dir ? `${cw.n}${DIR_ARROW[cw.dir]}` : '';
  const dirWord = cw && cw.d >= 0 ? DIR_WORD[cw.d] : '';

  switch (rule) {
    case 'castleZero':
      if (cw) { roles.clue.push(cw.cell); nudgeRoles.clue.push(cw.cell); }
      return {
        nudge: `Look ${dirWord} from the 0 clue at ${cn}.`,
        text: `The ${arrow} clue at ${cn} allows zero parallel loop segments ${dirWord} from it — ${marks}.`,
      };
    case 'castleCount':
      if (cw) { roles.clue.push(cw.cell); nudgeRoles.clue.push(cw.cell); }
      return {
        nudge: `Count the remaining segments ${dirWord} from the ${arrow} clue at ${cn}.`,
        text: info.mode === 'fill'
          ? `The ${arrow} clue at ${cn} needs every remaining open segment ${dirWord} from it to reach ${info.n} — ${marks}.`
          : `The ${arrow} clue at ${cn} already has ${info.n === 1 ? 'its 1 segment' : `all ${info.n} segments`} ${dirWord} from it, so the rest of its ray is off — ${marks}.`,
      };
    case 'castleWallEdge': {
      const cw2 = info.castleIdx2 >= 0 && P.castle ? P.castle[info.castleIdx2] : null;
      const list1 = info.castleIdxs && info.castleIdxs.length ? info.castleIdxs : (cw ? [info.castleIdx] : []);
      const list2 = info.castleIdxs2 && info.castleIdxs2.length ? info.castleIdxs2 : (cw2 ? [info.castleIdx2] : []);
      for (const idx of list1) {
        const cObj = P.castle[idx];
        if (cObj) { roles.clue.push(cObj.cell); nudgeRoles.clue.push(cObj.cell); }
      }
      for (const idx of list2) {
        const cObj = P.castle[idx];
        if (cObj) { roles.clue.push(cObj.cell); nudgeRoles.clue.push(cObj.cell); }
      }
      const namesOf = (list) => list.map((idx) => cellName(P, P.castle[idx].cell)).join('/');
      const n1 = list1.length ? namesOf(list1) : cn;
      const n2 = list2.length ? namesOf(list2) : (cw2 ? cellName(P, cw2.cell) : '');
      const colorWord = (w) => (w === 'W' ? 'white (inside)' : 'black (outside)');
      if (!cw2) {
        return {
          nudge: `Look between the ${colorWord(cw.wall)} wall at ${n1} and the outer edge of the board.`,
          text: cw.wall === 'W'
            ? `The white wall${list1.length > 1 ? 's' : ''} at ${n1} must lie inside the loop while the board edge is outside, so the loop must pass between them — ${marks}.`
            : `Both the black wall${list1.length > 1 ? 's' : ''} at ${n1} and the board edge lie outside the loop, so no loop segment can separate them — ${marks}.`,
        };
      }
      return {
        nudge: `Look between the ${colorWord(cw.wall)} wall at ${n1} and the ${colorWord(cw2.wall)} wall at ${n2}.`,
        text: info.val === E_ON
          ? `The ${colorWord(cw.wall)} wall at ${n1} and the ${colorWord(cw2.wall)} wall at ${n2} lie on opposite sides of the loop, so the loop must separate them — ${marks}.`
          : `Both walls at ${n1} and ${n2} lie on the same side of the loop, so no loop segment can separate them — ${marks}.`,
      };
    }
    case 'castleRayDiff': {
      const cw2 = P.castle[info.castleIdx2];
      roles.clue.push(cw.cell, cw2.cell);
      nudgeRoles.clue.push(cw.cell, cw2.cell);
      const a1 = `${info.n1}${DIR_ARROW[info.dir]}`, a2 = `${info.n2}${DIR_ARROW[info.dir]}`;
      return {
        nudge: `Compare the two ${dirWord}-pointing arrows at ${cn} (${a1}) and ${cellName(P, cw2.cell)} (${a2}).`,
        text: info.diff === 0
          ? `Both ${a1} at ${cn} and ${a2} at ${cellName(P, cw2.cell)} count the same total ${dirWord}, so there can be zero segments in the gap between them — ${marks}.`
          : `Comparing ${a1} at ${cn} with ${a2} at ${cellName(P, cw2.cell)} leaves exactly ${info.diff} segment${info.diff === 1 ? '' : 's'} in the gap between them — ${marks}.`,
      };
    }
    case 'castleTurnPair': {
      const { joinList } = helpers;
      if (cw) { roles.clue.push(cw.cell); nudgeRoles.clue.push(cw.cell); }
      const pivs = info.pivots || [];
      for (const pv of pivs) { roles.focus.push(pv); nudgeRoles.focus.push(pv); }
      const pList = pivs.length ? joinList(pivs.map((v) => cellName(P, v))) : '';
      const why = info.reason === 'turnCap'
        ? (pList
          ? `the forced turn${pivs.length > 1 ? 's' : ''} at ${pList} already account${pivs.length > 1 ? '' : 's'} for ${info.rem === 1 ? 'the 1 remaining segment' : `all ${info.rem} remaining segments`}`
          : `forced turns along the ray already account for ${info.rem === 1 ? 'the 1 remaining segment' : `all ${info.rem} remaining segments`}`)
        : (pList
          ? `${pivs.length > 1 ? `turn limits at ${pList} (at most 1 of each pair) leave` : `the turn limit at ${pList} (at most 1 of its pair) leaves`} zero spare capacity for ${info.rem} remaining segment${info.rem === 1 ? '' : 's'}`
          : `turn limits along the ray leave zero spare capacity to reach ${info.rem} remaining segment${info.rem === 1 ? '' : 's'}`);
      return {
        nudge: pList
          ? `Look at the turn limit${pivs.length > 1 ? 's' : ''} at ${pList} along the ${arrow} ray from ${cn}.`
          : `Count the forced turns and turn limits ${dirWord} from the ${arrow} clue at ${cn}.`,
        text: `Along ${arrow} from ${cn}, ${why} — ${marks}.`,
      };
    }
    case 'castleRayDP':
      if (info.reason === 'turnExit' || info.reason === 'noTurnExit') {
        if (cw) { roles.clue.push(cw.cell); nudgeRoles.clue.push(cw.cell); }
        if (info.vert !== undefined && info.vert >= 0) {
          roles.focus.push(info.vert);
          nudgeRoles.focus.push(info.vert);
        }
        const vn = info.vert !== undefined && info.vert >= 0 ? cellName(P, info.vert) : '';
        const why = info.reason === 'turnExit'
          ? `the loop must turn out at ${vn} (blocking that exit couples turn limits and straight corridors that cannot make ${info.rem} remaining segment${info.rem === 1 ? '' : 's'})`
          : `turning out at ${vn} couples turn limits and straight corridors that cannot make ${info.rem} remaining segment${info.rem === 1 ? '' : 's'}`;
        return {
          nudge: `Look at how turning or going straight at ${vn} interacts with the coupled chain along the ${arrow} ray from ${cn}.`,
          text: `Along the ${arrow} ray from ${cn}, ${why} — ${marks}.`,
        };
      }
      // falls through to coupledChain explanation below
    case 'castleRunBound': {
      const { joinList } = helpers;
      if (cw) { roles.clue.push(cw.cell); nudgeRoles.clue.push(cw.cell); }
      const pivs = info.pivots || [];
      for (const pv of pivs) { roles.focus.push(pv); nudgeRoles.focus.push(pv); }
      const pList = pivs.length ? joinList(pivs.map((v) => cellName(P, v))) : '';
      const lenStr = info.runLen >= 2 ? `length-${info.runLen} ` : '';
      let why;
      if (info.reason === 'coupledChain') {
        const tPivs = info.turnPivots || [];
        const sPivs = info.straightPivots || [];
        const tList = tPivs.length ? joinList(tPivs.map((v) => cellName(P, v))) : '';
        const sList = sPivs.length ? joinList(sPivs.map((v) => cellName(P, v))) : '';
        const remWord = `${info.rem} remaining segment${info.rem === 1 ? '' : 's'}`;
        if (tList && sList) {
          why = `combining the turn limit${tPivs.length > 1 ? 's' : ''} at ${tList} with the straight corridor${sPivs.length > 1 ? 's' : ''} through ${sList} pins the ${remWord}`;
        } else if (sList) {
          why = `the coupled straight corridor${sPivs.length > 1 ? 's' : ''} through ${sList} pin${sPivs.length > 1 ? '' : 's'} the ${remWord}`;
        } else if (tList) {
          why = `the coupled turn limit${tPivs.length > 1 ? 's' : ''} at ${tList} pin${tPivs.length > 1 ? '' : 's'} the ${remWord}`;
        } else {
          why = `coupled vertex constraints along the ray pin the ${remWord}`;
        }
      } else {
        why = info.reason === 'runTooLong'
          ? (pList
            ? `the loop cannot turn at ${pList}, coupling a ${lenStr}straight run (> ${info.rem} remaining allowed)`
            : `a forced straight corridor along the ray is longer than the ${info.rem} remaining segment${info.rem === 1 ? '' : 's'} allowed`)
          : info.reason === 'runRequired'
            ? (pList
              ? `the loop cannot turn at ${pList}, and skipping that ${lenStr}straight run leaves too few segments to reach ${info.rem}`
              : `the remaining edges outside a forced straight corridor cannot reach the ${info.rem} needed segment${info.rem === 1 ? '' : 's'}`)
            : `every other coupled straight run along the ray has even length, so parity pins the lone odd piece to match ${info.rem}`;
      }
      return {
        nudge: pList
          ? `Look at the straight corridor through ${pList} along the ${arrow} ray from ${cn}.`
          : `Look at the coupled straight corridors ${dirWord} from the ${arrow} clue at ${cn}.`,
        text: `Along ${arrow} from ${cn}, ${why} — ${marks}.`,
      };
    }
    case 'castleTurnExit': {
      if (cw) { roles.clue.push(cw.cell); nudgeRoles.clue.push(cw.cell); }
      if (info.vert !== undefined && info.vert >= 0) {
        roles.focus.push(info.vert);
        nudgeRoles.focus.push(info.vert);
      }
      const vn = info.vert !== undefined && info.vert >= 0 ? cellName(P, info.vert) : '';
      const why = info.reason === 'turnExit'
        ? `the loop must turn out at ${vn} (blocking that exit would couple a straight run that cannot make ${info.rem} remaining segment${info.rem === 1 ? '' : 's'})`
        : `turning out at ${vn} would lock an impossible segment count for the ${info.rem} remaining segment${info.rem === 1 ? '' : 's'}`;
      return {
        nudge: `Look at whether the loop can go straight or must turn at ${vn} along the ${arrow} ray from ${cn}.`,
        text: `Along the ${arrow} ray from ${cn}, ${why} — ${marks}.`,
      };
    }
    case 'castleCrossRay': {
      const cw2 = P.castle[info.castleIdx2];
      const a2 = cw2 && cw2.dir ? `${cw2.n}${DIR_ARROW[cw2.dir]}` : '';
      const cn2 = cw2 ? cellName(P, cw2.cell) : '';
      const vn = info.vert !== undefined && info.vert >= 0 ? cellName(P, info.vert) : '';
      if (cw) { roles.clue.push(cw.cell); nudgeRoles.clue.push(cw.cell); }
      if (cw2) { roles.clue.push(cw2.cell); nudgeRoles.clue.push(cw2.cell); }
      if (info.vert !== undefined && info.vert >= 0) {
        roles.focus.push(info.vert);
        nudgeRoles.focus.push(info.vert);
      }
      const boundPhrase = info.crossMin === 1 && info.crossMax === 1
        ? `forces exactly 1 of the two perpendicular segments meeting at ${vn}`
        : info.crossMax === 1
          ? `allows at most 1 of the two perpendicular segments meeting at ${vn}`
          : `requires at least 1 of the two perpendicular segments meeting at ${vn}`;
      return {
        nudge: `Compare the crossing arrows ${a2} at ${cn2} and ${arrow} at ${cn} where their rays meet at ${vn}.`,
        text: `The ${a2} clue at ${cn2} ${boundPhrase}; combining that with the ${arrow} ray from ${cn} forces the rest of its count — ${marks}.`,
      };
    }
    case 'castleRayEscape': {
      if (cw) { roles.clue.push(cw.cell); nudgeRoles.clue.push(cw.cell); }
      const F = (P.rows - 1) * (P.cols - 1);
      const trapped = (info.trapped || []).filter((f) => f >= 0 && f < F);
      const failEdgeNames = (info.failEdges || []).map((x) => edgeName(P, x));
      const failNm = failEdgeNames.length === 1
        ? failEdgeNames[0]
        : (failEdgeNames.length === 2
          ? `either ${failEdgeNames[0]} or ${failEdgeNames[1]}`
          : `any of ${joinList(failEdgeNames)}`);
      const why = info.reason === 'splitIn'
        ? 'splits Inside shading into disconnected regions'
        : 'traps Outside shading away from the border';
      const faces = trapped.length
        ? { in: [], out: [], clue: [], focus: [], problem: trapped, nudgeFocus: [], anchored: true }
        : null;
      if (info.mode === 'rem1') {
        return {
          nudge: `Check how the remaining open ray segments of the ${arrow} clue at ${cn} affect Inside/Outside shading connectivity.`,
          text: `Drawing ${failNm} would finish the ${arrow} clue at ${cn} (1 left looking ${dirWord}), crossing the rest of its ray and forcing adjacent shading that ${why} — ${marks}.`,
          faces,
        };
      }
      return {
        nudge: `Check how the remaining open ray segments of the ${arrow} clue at ${cn} affect Inside/Outside shading connectivity.`,
        text: `Crossing ${failNm} on the ${arrow} clue at ${cn} (${info.rem} left of ${info.rem + 1} open looking ${dirWord}) would force every other open ray segment drawn, shading adjacent squares so that it ${why} — ${marks}.`,
        faces,
      };
    }
    default:
      return null;
  }
}

export const castlewallRules = {
  docSection: {
    id: 'variant-castlewall',
    title: 'Castle Wall',
    icon: '🏰',
    summaryMd: 'Blocked wall tiles cannot be entered by the loop. **White walls** must lie **Inside** the loop, **black walls** must lie **Outside** the loop, and **gray walls** may lie on either side. Each numbered arrow counts the total number of loop segments running **parallel** to the arrow from that tile all the way to the board edge (looking past any other wall tiles). White and black walls automatically anchor Inside/Outside shading (`faceShade`).',
    summaryHtml: 'Blocked wall tiles cannot be entered by the loop. <b>White walls</b> must lie <b>Inside</b> the loop, <b>black walls</b> must lie <b>Outside</b> the loop, and <b>gray walls</b> may lie on either side. Each numbered arrow counts the total number of loop segments running <b>parallel</b> to the arrow from that tile all the way to the board edge (looking past any other wall tiles). White and black walls automatically anchor Inside/Outside shading (<a href="#faceShade"><code>faceShade</code></a>).',
  },
  auditLabel: 'Castle Wall clues',
  auditSeed: 56789,
  auditPreVoid(raw, seenV) {
    const cells = new Set();
    for (const cw of raw.castle || []) {
      if (!Number.isInteger(cw.r) || !Number.isInteger(cw.c) || cw.r < 0 || cw.c < 0 || cw.r >= raw.rows || cw.c >= raw.cols) {
        return { err: 'castle wall tile outside the board', cells };
      }
      if (cw.wall !== 'W' && cw.wall !== 'B' && cw.wall !== 'G') return { err: `bad castle wall color "${cw.wall}"`, cells };
      if (cw.dir && cw.dir !== 'U' && cw.dir !== 'R' && cw.dir !== 'D' && cw.dir !== 'L') return { err: `bad castle dir "${cw.dir}"`, cells };
      if (cw.dir && (!Number.isInteger(cw.n) || cw.n < 0)) return { err: `bad castle count "${cw.n}"`, cells };
      if (cw.wall === 'G' && !cw.dir) return { err: 'unnumbered gray castle wall tile', cells };
      const idx = cw.r * raw.cols + cw.c;
      if (cells.has(idx)) return { err: 'duplicate castle wall tile on one cell', cells };
      if (seenV.has(idx)) return { err: 'castle wall tile collides with plain void', cells };
      cells.add(idx);
    }
    return { err: null, cells };
  },
  auditCompiled(P) {
    for (const cw of P.castle) {
      if (cw.wall === 'W' && cw.isExterior) return 'white castle wall tile on exterior/border';
      if (cw.wall === 'B' && !cw.dir && cw.isExterior) return 'meaningless unnumbered exterior black castle wall tile';
      if (cw.wall === 'G' && cw.isExterior) return 'meaningless exterior gray castle wall tile';
      if (cw.dir && (cw.edges.length === 0 || cw.n > cw.edges.length)) return `invalid castle arrow ray count ${cw.n}/${cw.edges.length}`;
    }
    return null;
  },
  auditDropClues(raw, opts) {
    opts.voids = [...(raw.voids || []), ...(raw.castle || []).map(({ r, c }) => ({ r, c }))];
  },
  renderDoc(P, { S, vx, vy, ix, iy, roles }) {
    let g = '';
    const tileSz = S - 4, half = tileSz / 2;
    for (const cw of P.castle) {
      const cx = vx(cw.c), cy = vy(cw.r);
      const fill = cw.wall === 'W' ? '#ffffff' : cw.wall === 'B' ? '#1f2429' : '#c4cbd3';
      const stroke = cw.wall === 'G' ? '#4b5563' : '#1f2429';
      const ink = cw.wall === 'B' ? '#ffffff' : '#111111';
      g += `<rect x="${cx - half}" y="${cy - half}" width="${tileSz}" height="${tileSz}" rx="5" fill="${fill}" stroke="${stroke}" stroke-width="2.2"/>`;
      if (cw.dir) {
        const attrs = `font-weight="700" font-family="system-ui, sans-serif" text-anchor="middle" dominant-baseline="central" fill="${ink}"`;
        g += emitCastleArrow(cw, cx, cy, S, '', attrs);
      }
    }
    // Outer highlight frames above Castle Wall tiles so clue/focus/problem highlights are clearly visible
    const fHalf = half + 1.5, fSz = fHalf * 2;
    const emitCwFrame = (list, strokeCol, dash = '') => {
      for (const i of list || []) {
        if (P.castleAtCell[i] < 0) continue;
        g += `<rect x="${ix(i) - fHalf}" y="${iy(i) - fHalf}" width="${fSz}" height="${fSz}" rx="6.5" fill="none" stroke="${strokeCol}" stroke-width="3.2"${dash}/>`;
      }
    };
    emitCwFrame(roles.clue, '#1976d2');
    emitCwFrame(roles.focus, '#8a6d00');
    emitCwFrame(roles.problem, '#d55e00', ' stroke-dasharray="5 3"');
    return g;
  },
  rules: CASTLE_RULES,
  firstUnsatisfiedOnClose: firstUnsatisfiedCastleOnClose,
  explain: explainCastleStep,
  describeChainStep: describeCastleChainStep,
  describeParityLink(P, reason, dst, col, { cellName }) {
    return reason.kind === 'castleWall'
      ? `the ${reason.wall === 'W' ? 'white (inside)' : 'black (outside)'} wall at ${cellName(P, reason.cell)} makes ${dst} ${col}`
      : null;
  },
  faceParityCopy(P, clueCells, edgeStr) {
    if (!P.hasCastle || !clueCells.some((c) => P.castleAtCell[c] >= 0)) return null;
    return {
      heading: 'Wall shading',
      nudge: `Look at ${edgeStr} and the highlighted Castle Wall ${clueCells.length === 1 ? 'tile' : 'tiles'} — use Inside/Outside shading to compare the squares on either side.`,
    };
  },
  describeCloseTarget(P, info, { cellName }) {
    const cw = info.castleIdx !== undefined && info.castleIdx >= 0 && P.castle ? P.castle[info.castleIdx] : null;
    if (!cw) return null;
    return {
      label: `the Castle Wall clue at ${cellName(P, cw.cell)}`,
      cells: [cw.cell],
    };
  },
  describeBroke(P, broke, { cellName }) {
    if (broke.kind === 'castleBroken') {
      const cw = P.castle && P.castle[broke.castleIdx];
      const cn = cw ? cellName(P, cw.cell) : '';
      return {
        text: broke.over
          ? `the Castle Wall clue at ${cn} ends up with too many segments along its ray`
          : `the Castle Wall clue at ${cn} cannot reach ${cw ? cw.n : ''} segment${cw && cw.n === 1 ? '' : 's'} along its ray`,
        cells: cw ? [cw.cell] : [],
        area: [],
      };
    }
    if (broke.kind === 'castleParity') {
      const cw = P.castle && P.castle[broke.castleIdx];
      return {
        text: `a white/black Castle Wall inside-outside constraint is violated`,
        cells: cw ? [cw.cell] : [],
        area: [],
      };
    }
    return null;
  },
};
