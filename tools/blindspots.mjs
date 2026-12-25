#!/usr/bin/env node
// Find purely local 3x3 / 3x4 / 4x3 / 4x4 blind spots where the human ladder escalates to
// `imagineChain` or `tryEdge` even though a small window already forces a segment locally.
//
// Usage:
//   node tools/blindspots.mjs data/masyu-8x8-expert.csv [more.csv ...] [--limit 100] [--top 15] [--max-win 4]
import fs from 'node:fs';
import {
  compile, parseCsv, initialState, isSolved, decodeSolution,
  NONE, WHITE, BLACK, GRAY, E_UNKNOWN, E_ON, E_OFF,
} from '../js/logic.js';
import { applySets } from '../js/topology.js';
import { nextStep } from '../js/rating.js';
import { arg, assertKnownFlags } from './_cli.mjs';

const DR = [-1, 0, 1, 0];
const DC = [0, 1, 0, -1];

/**
 * Local exact enumeration on a `(wh x ww)` dot window rooted at `(r0, c0)` of puzzle `P` in state `st`.
 * Enforces degree 0/2 (accounting for external board/window edges), Masyu W/B/G clues, and Slitherlink faces
 * completely inside the window. Returns `forced` (`Map<edgeIdx, E_ON|E_OFF>`) or `null` if node cap hit.
 */
export function solveLocalWindow(P, st, r0, c0, wh, ww, {
  dropClues = null,
  dropSlither = null,
  dropMarks = null,
  maxSolutions = 6000,
} = {}) {
  const { cols, ed, edgeA, edgeB } = P;
  const clue = st.clue || P.clue;
  const inWin = (r, c) => r >= r0 && r < r0 + wh && c >= c0 && c < c0 + ww;

  // Collect all window-internal edges
  const winEdges = [];
  const winEdgePos = new Map();
  for (let dr = 0; dr < wh; dr++) {
    for (let dc = 0; dc < ww; dc++) {
      const r = r0 + dr, c = c0 + dc;
      const u = r * cols + c;
      if (dc + 1 < ww) {
        const x = 2 * u;
        if (edgeA[x] >= 0 && !(P.deadEdge && P.deadEdge[x])) {
          winEdgePos.set(x, winEdges.length);
          winEdges.push(x);
        }
      }
      if (dr + 1 < wh) {
        const x = 2 * u + 1;
        if (edgeA[x] >= 0 && !(P.deadEdge && P.deadEdge[x])) {
          winEdgePos.set(x, winEdges.length);
          winEdges.push(x);
        }
      }
    }
  }
  const m = winEdges.length;
  if (!m) return new Map();

  // Fixed edge state within window + external known/unknown edge counts per window dot
  const fixed = new Uint8Array(m);
  let hasUnk = false;
  for (let i = 0; i < m; i++) {
    const x = winEdges[i];
    const v = dropMarks && dropMarks.has(x) ? E_UNKNOWN : st.e[x];
    fixed[i] = v;
    if (v === E_UNKNOWN) hasUnk = true;
  }
  if (!hasUnk) return new Map();

  const V = wh * ww;
  const vCells = new Int32Array(V);
  const vIntEdges = Array.from({ length: V }, () => []);
  const vExtOn = new Uint8Array(V);
  const vExtUnk = new Uint8Array(V);
  const vClue = new Uint8Array(V);

  for (let dr = 0; dr < wh; dr++) {
    for (let dc = 0; dc < ww; dc++) {
      const vi = dr * ww + dc;
      const r = r0 + dr, c = c0 + dc;
      const u = r * cols + c;
      vCells[vi] = u;
      vClue[vi] = dropClues && dropClues.has(u) ? NONE : clue[u];
      for (let d = 0; d < 4; d++) {
        const x = ed[u * 4 + d];
        if (x < 0 || (P.deadEdge && P.deadEdge[x])) continue;
        const nr = r + DR[d], nc = c + DC[d];
        if (inWin(nr, nc)) {
          const ei = winEdgePos.get(x);
          if (ei !== undefined) vIntEdges[vi].push([d, ei]);
        } else {
          const ev = dropMarks && dropMarks.has(x) ? E_UNKNOWN : st.e[x];
          if (ev === E_ON) vExtOn[vi]++;
          else if (ev === E_UNKNOWN) vExtUnk[vi]++;
        }
      }
    }
  }

  // Collect Slitherlink faces completely inside the window
  const slFaces = [];
  if (P.hasSlither) {
    for (let si = 0; si < P.slither.length; si++) {
      const sc = P.slither[si];
      if (dropSlither && dropSlither.has(sc.f)) continue;
      if (sc.r >= r0 && sc.r + 1 < r0 + wh && sc.c >= c0 && sc.c + 1 < c0 + ww) {
        const f4 = sc.f * 4;
        const eis = [];
        let ok = true;
        for (let d = 0; d < 4; d++) {
          const x = P.faceEdges[f4 + d];
          const ei = winEdgePos.get(x);
          if (ei === undefined) { ok = false; break; }
          eis.push(ei);
        }
        if (ok) slFaces.push({ f: sc.f, n: sc.n, eis });
      }
    }
  }

  // Precompute neighbor map for Masyu step-2 checks (null if step-2 edge is outside window or board)
  const getEdgeState = (assign, x) => {
    if (x < 0 || (P.deadEdge && P.deadEdge[x])) return E_OFF;
    const ei = winEdgePos.get(x);
    if (ei !== undefined) return assign[ei];
    return dropMarks && dropMarks.has(x) ? E_UNKNOWN : st.e[x];
  };

  const vInc = Array.from({ length: m }, () => []);
  for (let vi = 0; vi < V; vi++) {
    for (const [, ei] of vIntEdges[vi]) vInc[ei].push(vi);
  }
  const fInc = Array.from({ length: m }, () => []);
  for (let fi = 0; fi < slFaces.length; fi++) {
    for (const ei of slFaces[fi].eis) fInc[ei].push(fi);
  }

  const checkVertex = (vi, assign) => {
    let on = vExtOn[vi];
    let unk = vExtUnk[vi];
    for (const [, ei] of vIntEdges[vi]) {
      const v = assign[ei];
      if (v === E_ON) on++;
      else if (v === E_UNKNOWN) unk++;
    }
    if (on > 2) return false;
    const u = vCells[vi];
    const ct = vClue[vi];
    if (ct !== NONE) {
      if (on + unk < 2) return false;
    } else if (on === 1 && unk === 0) {
      return false;
    } else if (P.fullBoard && !(P.hasVoids && P.isVoid[u]) && on + unk < 2) {
      return false;
    }
    if (ct === NONE) return true;

    const u4 = u * 4;
    const e0 = getEdgeState(assign, ed[u4]);
    const e1 = getEdgeState(assign, ed[u4 + 1]);
    const e2 = getEdgeState(assign, ed[u4 + 2]);
    const e3 = getEdgeState(assign, ed[u4 + 3]);
    const s0 = getEdgeState(assign, P.ed2[u4]);
    const s1 = getEdgeState(assign, P.ed2[u4 + 1]);
    const s2 = getEdgeState(assign, P.ed2[u4 + 2]);
    const s3 = getEdgeState(assign, P.ed2[u4 + 3]);

    const canWhite = () => {
      const vOk = e0 !== E_OFF && e2 !== E_OFF && e1 !== E_ON && e3 !== E_ON && !(s0 === E_ON && s2 === E_ON);
      const hOk = e1 !== E_OFF && e3 !== E_OFF && e0 !== E_ON && e2 !== E_ON && !(s1 === E_ON && s3 === E_ON);
      return vOk || hOk;
    };
    const canLeg = (d, eD, eOpp, sD) => {
      if (eD === E_OFF || eOpp === E_ON || sD === E_OFF) return false;
      const n1 = P.nb[u4 + d];
      if (n1 < 0) return false;
      const p1 = getEdgeState(assign, ed[n1 * 4 + ((d + 1) & 3)]);
      const p2 = getEdgeState(assign, ed[n1 * 4 + ((d + 3) & 3)]);
      if (p1 === E_ON || p2 === E_ON) return false;
      return true;
    };
    const canBlack = () => (
      (canLeg(0, e0, e2, s0) || canLeg(2, e2, e0, s2))
      && (canLeg(1, e1, e3, s1) || canLeg(3, e3, e1, s3))
    );

    if (ct === WHITE) return canWhite();
    if (ct === BLACK) return canBlack();
    if (ct === GRAY) return canWhite() || canBlack();
    return true;
  };

  const checkFace = (fi, assign) => {
    const sf = slFaces[fi];
    let on = 0, unk = 0;
    for (const ei of sf.eis) {
      const v = assign[ei];
      if (v === E_ON) on++;
      else if (v === E_UNKNOWN) unk++;
    }
    return on <= sf.n && on + unk >= sf.n;
  };

  // Order undecided edges for fast backtracking
  const unkOrder = [];
  for (let i = 0; i < m; i++) if (fixed[i] === E_UNKNOWN) unkOrder.push(i);
  if (unkOrder.length > 24) return null;

  const assign = fixed.slice();
  for (let vi = 0; vi < V; vi++) if (!checkVertex(vi, assign)) return new Map();
  for (let fi = 0; fi < slFaces.length; fi++) if (!checkFace(fi, assign)) return new Map();

  // Track which values (bit 1 = E_ON, bit 2 = E_OFF) each undecided edge takes across all valid local completions
  const seenMask = new Uint8Array(m);
  let solCount = 0;
  let aborted = false;

  // Quick check: also validate Masyu clues adjacent to each edge's endpoints
  const clueNeighbors = Array.from({ length: m }, (_, ei) => {
    const set = new Set(vInc[ei]);
    const a = edgeA[winEdges[ei]], b = edgeB[winEdges[ei]];
    for (let vi = 0; vi < V; vi++) {
      if (vClue[vi] === NONE) continue;
      const u = vCells[vi];
      const drA = Math.abs(((u / cols) | 0) - ((a / cols) | 0));
      const dcA = Math.abs((u % cols) - (a % cols));
      const drB = Math.abs(((u / cols) | 0) - ((b / cols) | 0));
      const dcB = Math.abs((u % cols) - (b % cols));
      if (drA + dcA <= 2 || drB + dcB <= 2) set.add(vi);
    }
    return [...set];
  });

  const dfs = (k) => {
    if (aborted) return;
    if (k === unkOrder.length) {
      solCount++;
      if (solCount > maxSolutions) { aborted = true; return; }
      for (let i = 0; i < unkOrder.length; i++) {
        const ei = unkOrder[i];
        seenMask[ei] |= (assign[ei] === E_ON ? 1 : 2);
      }
      return;
    }
    const ei = unkOrder[k];
    for (let val = E_ON; val <= E_OFF; val++) {
      assign[ei] = val;
      let ok = true;
      const vs = clueNeighbors[ei];
      for (let i = 0; i < vs.length; i++) {
        if (!checkVertex(vs[i], assign)) { ok = false; break; }
      }
      if (ok) {
        const fsList = fInc[ei];
        for (let i = 0; i < fsList.length; i++) {
          if (!checkFace(fsList[i], assign)) { ok = false; break; }
        }
      }
      if (ok) dfs(k + 1);
      if (aborted) break;
    }
    assign[ei] = E_UNKNOWN;
  };

  dfs(0);
  if (aborted || solCount === 0) return null;

  const forced = new Map();
  for (let i = 0; i < unkOrder.length; i++) {
    const ei = unkOrder[i];
    if (seenMask[ei] === 1) forced.set(winEdges[ei], E_ON);
    else if (seenMask[ei] === 2) forced.set(winEdges[ei], E_OFF);
  }
  return forced;
}

/** Render a minimal window pattern across all 8 dihedral symmetries and return its canonical key + diagram. */
function canonicalPattern(P, st, r0, c0, wh, ww, targetEdge, targetVal, dropClues, dropSlither, dropMarks) {
  const { rows, cols } = P;
  const clue = st.clue || P.clue;
  const slByRC = new Map();
  if (P.hasSlither) {
    for (const sc of P.slither) {
      if (dropSlither.has(sc.f)) continue;
      if (sc.r >= r0 && sc.r + 1 < r0 + wh && sc.c >= c0 && sc.c + 1 < c0 + ww) {
        slByRC.set(`${sc.r - r0},${sc.c - c0}`, String(sc.n));
      }
    }
  }

  const renderOrient = (sym) => {
    const H = sym >= 4 ? ww : wh;
    const W = sym >= 4 ? wh : ww;
    const mapDot = (dr, dc) => {
      switch (sym) {
        case 0: return [dr, dc];
        case 1: return [dr, ww - 1 - dc];
        case 2: return [wh - 1 - dr, dc];
        case 3: return [wh - 1 - dr, ww - 1 - dc];
        case 4: return [dc, dr];
        case 5: return [dc, wh - 1 - dr];
        case 6: return [ww - 1 - dc, dr];
        default: return [ww - 1 - dc, wh - 1 - dr];
      }
    };
    const grid = Array.from({ length: 2 * H - 1 }, () => Array(2 * W - 1).fill(' '));
    for (let dr = 0; dr < wh; dr++) {
      for (let dc = 0; dc < ww; dc++) {
        const [nr, nc] = mapDot(dr, dc);
        const u = (r0 + dr) * cols + (c0 + dc);
        const ct = dropClues.has(u) ? NONE : clue[u];
        const onBorder = (r0 + dr === 0 || r0 + dr === rows - 1 || c0 + dc === 0 || c0 + dc === cols - 1);
        grid[2 * nr][2 * nc] = ct === WHITE ? 'W' : ct === BLACK ? 'B' : ct === GRAY ? 'G' : (onBorder ? ':' : '.');
      }
    }
    const putEdge = (r1, c1, r2, c2, x) => {
      const [aR, aC] = mapDot(r1, c1);
      const [bR, bC] = mapDot(r2, c2);
      const mr = aR + bR, mc = aC + bC;
      if (x === targetEdge) {
        grid[mr][mc] = targetVal === E_ON ? '+' : '-';
      } else if (!dropMarks.has(x) && st.e[x] !== E_UNKNOWN) {
        grid[mr][mc] = st.e[x] === E_ON ? '#' : 'x';
      }
    };
    for (let dr = 0; dr < wh; dr++) {
      for (let dc = 0; dc < ww; dc++) {
        const u = (r0 + dr) * cols + (c0 + dc);
        if (dc + 1 < ww) putEdge(dr, dc, dr, dc + 1, 2 * u);
        if (dr + 1 < wh) putEdge(dr, dc, dr + 1, dc, 2 * u + 1);
      }
    }
    for (const [k, nStr] of slByRC) {
      const [fr, fc] = k.split(',').map(Number);
      const [aR, aC] = mapDot(fr, fc);
      const [bR, bC] = mapDot(fr + 1, fc + 1);
      grid[aR + bR][aC + bC] = nStr;
    }
    return grid.map((row) => row.join('')).join('\n');
  };

  let best = null;
  for (let sym = 0; sym < 8; sym++) {
    const s = renderOrient(sym);
    if (best === null || s < best) best = s;
  }
  return best;
}

/** Minimize clues and marks inside `(r0, c0, wh, ww)` while preserving `targetEdge -> targetVal`. */
function minimizeWindow(P, st, r0, c0, wh, ww, targetEdge, targetVal) {
  const { cols, ed } = P;
  const clue = st.clue || P.clue;
  const dropClues = new Set();
  const dropSlither = new Set();
  const dropMarks = new Set();

  // Gather present clues, slither faces, and known marks
  const candsClue = [];
  const candsSlither = [];
  const candsMark = new Set();
  for (let dr = 0; dr < wh; dr++) {
    for (let dc = 0; dc < ww; dc++) {
      const u = (r0 + dr) * cols + (c0 + dc);
      if (clue[u] !== NONE) candsClue.push(u);
      for (let d = 0; d < 4; d++) {
        const x = ed[u * 4 + d];
        if (x >= 0 && st.e[x] !== E_UNKNOWN) candsMark.add(x);
      }
    }
  }
  if (P.hasSlither) {
    for (const sc of P.slither) {
      if (sc.r >= r0 && sc.r + 1 < r0 + wh && sc.c >= c0 && sc.c + 1 < c0 + ww) candsSlither.push(sc.f);
    }
  }

  const stillForced = () => {
    const f = solveLocalWindow(P, st, r0, c0, wh, ww, { dropClues, dropSlither, dropMarks, maxSolutions: 3000 });
    return Boolean(f && f.get(targetEdge) === targetVal);
  };

  for (const x of candsMark) {
    dropMarks.add(x);
    if (!stillForced()) dropMarks.delete(x);
  }
  for (const u of candsClue) {
    dropClues.add(u);
    if (!stillForced()) dropClues.delete(u);
  }
  for (const f of candsSlither) {
    dropSlither.add(f);
    if (!stillForced()) dropSlither.delete(f);
  }

  return canonicalPattern(P, st, r0, c0, wh, ww, targetEdge, targetVal, dropClues, dropSlither, dropMarks);
}

/** Find the smallest local window forcing an undecided move in `(P, st)`. */
export function findLocalBlindSpot(P, st, { maxWin = 4, solE = null } = {}) {
  const sizes = [[3, 3], [3, 4], [4, 3]];
  if (maxWin >= 4) sizes.push([4, 4]);
  for (const [wh, ww] of sizes) {
    if (wh > P.rows || ww > P.cols) continue;
    for (let r0 = 0; r0 + wh <= P.rows; r0++) {
      for (let c0 = 0; c0 + ww <= P.cols; c0++) {
        const forced = solveLocalWindow(P, st, r0, c0, wh, ww);
        if (!forced || !forced.size) continue;
        for (const [x, val] of forced) {
          if (solE && solE[x] !== val) continue;
          const diag = minimizeWindow(P, st, r0, c0, wh, ww, x, val);
          return { r0, c0, wh, ww, edge: x, val, diag };
        }
      }
    }
  }
  return null;
}

const isMain = process.argv[1] && process.argv[1].endsWith('blindspots.mjs');
if (isMain) {
  assertKnownFlags(['limit', 'top', 'max-win']);
  const limit = +arg('limit', 60);
  const topN = +arg('top', 15);
  const maxWin = +arg('max-win', 3);
  const argv = process.argv.slice(2);
  const valueIdx = new Set();
  for (const f of ['--limit', '--top', '--max-win']) {
    const i = argv.indexOf(f);
    if (i >= 0) valueIdx.add(i + 1);
  }
  const files = argv.filter((a, i) => !a.startsWith('--') && !valueIdx.has(i));
  if (!files.length) {
    console.error('Usage: node tools/blindspots.mjs <book.csv> [...] [--limit 60] [--top 15] [--max-win 3|4]');
    process.exit(1);
  }

  let sampledPositions = 0;
  let localHits = 0;
  const patterns = new Map();

  for (const file of files) {
    const rows = parseCsv(fs.readFileSync(file, 'utf8')).slice(0, limit);
    for (const raw of rows) {
      const P = compile(raw);
      const solE = raw.solution ? decodeSolution(P, raw.solution).e : null;
      const st = initialState(P);
      for (let guard = 0; guard < 2000 && !isSolved(P, st.e); guard++) {
        const step = nextStep(P, st);
        if (!step) break;
        if (step.rule === 'imagineChain' || step.rule === 'tryEdge') {
          sampledPositions++;
          const spot = findLocalBlindSpot(P, st, { maxWin, solE });
          if (spot) {
            localHits++;
            let entry = patterns.get(spot.diag);
            if (!entry) {
              entry = { count: 0, example: `${raw.name} (${spot.wh}x${spot.ww} at r${spot.r0 + 1}c${spot.c0 + 1})` };
              patterns.set(spot.diag, entry);
            }
            entry.count++;
          }
        }
        if (!applySets(st, step.sets)) break;
      }
    }
  }

  const pct = sampledPositions ? ((100 * localHits) / sampledPositions).toFixed(1) : '0.0';
  console.log(`Sampled ${sampledPositions} imagineChain/tryEdge positions: ${localHits} (${pct}%) locally forced; ${patterns.size} distinct minimal patterns.\n`);
  const ranked = [...patterns.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, topN);
  ranked.forEach(([diag, info], idx) => {
    console.log(`#${idx + 1}  count=${info.count}  example=${info.example}`);
    console.log(diag.split('\n').map((l) => `  ${l}`).join('\n'));
    console.log('');
  });
}
