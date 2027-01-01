// Pure puzzle session, marks serialization, save/solved tracking, LRU undo history, and live board analysis (no DOM).
import {
  compile, puzzleHash, bookContentVersion, isSolved, decodeSolution,
  toCsvRow, parseCsvPartial, WHITE, BLACK,
} from './core.js';
import {
  numFacesOf, reconcileAutoGray, reconcileAutoX, reconcileAutoShade, impliedAutoMarks, shadeConflicts, facesFromSolvedLoop,
  setFaceGroup,
} from './marks.js';
import { clueStates, earlyLoopEdges, isSingleClosedLoop, trappedFullCells } from './clues.js';
import { VARIANTS } from './variants/index.js';
import { rotateMarksCW, unrotateMarksCW } from './rotate.js';
import {
  SAVE_PREFIX, KEY_SOLVED, KEY_BOOK_SOLVED, KEY_SOLVE_TIMES, KEY_ELAPSED_TIMES,
  readJsonList, readBookCountsRaw, resolveBookCounts,
} from './storage_keys.js';

export const isGivenEdge = (P, x) => Boolean(
  P && ((P.hasGivens && P.givenE[x] !== 0) || (P.hasMidloop && P.midloopAtEdge[x] >= 0)),
);

/**
 * Player UI mark state for a compiled puzzle `P`.
 * Note: `grays` and `autoG` are indexed by `k = P.grayAt[cell]` (`0..P.grays.length - 1`), not by vertex index.
 * @typedef {Object} Marks
 * @property {Uint8Array} edges - `0` blank, `1` loop segment, `2` cross (`✕`).
 * @property {Uint8Array} autoE - `1` where `edges[x]` was placed by Auto-X.
 * @property {Uint8Array} faces - `0` blank, `1` Inside (`FACE_IN`), `2` Outside (`FACE_OUT`).
 * @property {Uint8Array} autoF - `1` where `faces[f]` was placed by Auto-Shade.
 * @property {Uint8Array} grays - `0` unlabeled, `1` WHITE, `2` BLACK (indexed by `P.grayAt[cell]`).
 * @property {Uint8Array} autoG - `1` where `grays[k]` was auto-labeled.
 */

/** @param {Object} P @returns {Marks} */
export function emptyMarks(P) {
  const edges = new Uint8Array(P.numEdges);
  if (P.hasGivens) {
    for (const gv of P.givens) edges[gv.edge] = gv.v ? 1 : 2;
  }
  if (P.hasMidloop) {
    for (const ml of P.midloop) if (ml.dir !== 'C') edges[ml.edge] = 1;
  }
  return {
    edges,
    autoE: new Uint8Array(P.numEdges),
    faces: new Uint8Array(numFacesOf(P)),
    autoF: new Uint8Array(numFacesOf(P)),
    grays: new Uint8Array(P.grays ? P.grays.length : 0),
    autoG: new Uint8Array(P.grays ? P.grays.length : 0),
    shGrays: new Uint8Array(P.shGrays ? P.shGrays.length : 0),
    autoSG: new Uint8Array(P.shGrays ? P.shGrays.length : 0),
    tcGrays: new Uint8Array(P.tcGrays ? P.tcGrays.length : 0),
    autoTCG: new Uint8Array(P.tcGrays ? P.tcGrays.length : 0),
  };
}

export const cloneMarks = (m) => ({
  edges: m.edges.slice(),
  autoE: m.autoE.slice(),
  faces: m.faces.slice(),
  autoF: m.autoF.slice(),
  grays: m.grays.slice(),
  autoG: m.autoG.slice(),
  shGrays: m.shGrays ? m.shGrays.slice() : new Uint8Array(0),
  autoSG: m.autoSG ? m.autoSG.slice() : new Uint8Array(0),
  tcGrays: m.tcGrays ? m.tcGrays.slice() : new Uint8Array(0),
  autoTCG: m.autoTCG ? m.autoTCG.slice() : new Uint8Array(0),
});

export const sameMarks = (a, b) => (
  a.edges.every((v, i) => v === b.edges[i])
  && a.autoE.every((v, i) => v === b.autoE[i])
  && a.faces.every((v, i) => v === b.faces[i])
  && a.autoF.every((v, i) => v === b.autoF[i])
  && a.grays.every((v, i) => v === b.grays[i])
  && a.autoG.every((v, i) => v === b.autoG[i])
  && (a.shGrays ? a.shGrays.every((v, i) => v === (b.shGrays ? b.shGrays[i] : 0)) : !(b.shGrays && b.shGrays.some(Boolean)))
  && (a.autoSG ? a.autoSG.every((v, i) => v === (b.autoSG ? b.autoSG[i] : 0)) : !(b.autoSG && b.autoSG.some(Boolean)))
  && (a.tcGrays ? a.tcGrays.every((v, i) => v === (b.tcGrays ? b.tcGrays[i] : 0)) : !(b.tcGrays && b.tcGrays.some(Boolean)))
  && (a.autoTCG ? a.autoTCG.every((v, i) => v === (b.autoTCG ? b.autoTCG[i] : 0)) : !(b.autoTCG && b.autoTCG.some(Boolean)))
);

export const isPristine = (m, P) => (
  m.edges.every((v, x) => isGivenEdge(P, x) || v === 0 || (v === 2 && m.autoE[x]))
  && m.faces.every((v, f) => v === 0 || m.autoF[f])
  && m.grays.every((v, k) => v === 0 || m.autoG[k])
  && (!m.shGrays || m.shGrays.every((v, k) => v === 0 || (m.autoSG && m.autoSG[k])))
  && (!m.tcGrays || m.tcGrays.every((v, k) => v === 0 || (m.autoTCG && m.autoTCG[k])))
);

export function edgeBetween(P, a, b) {
  for (let d = 0; d < 4; d++) if (P.nb[a * 4 + d] === b) return P.ed[a * 4 + d];
  return -1;
}

export function xSolvedEdges(P, m) {
  if (!m.autoE) m.autoE = new Uint8Array(P.numEdges);
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] < 0) continue;
    if (m.edges[x] === 0) {
      m.edges[x] = 2;
      m.autoE[x] = 1;
    }
  }
}

export function paintSolvedFaces(P, m) {
  const exactFaces = facesFromSolvedLoop(P, m.edges);
  for (let f = 0; f < exactFaces.length; f++) {
    if (m.faces[f] !== exactFaces[f] || m.autoF[f]) {
      m.faces[f] = exactFaces[f];
      m.autoF[f] = 1;
    }
  }
}

const FOCUSED_CLOSED_MAX = 3;

export function analyseBoard(P, marks, {
  solved = false,
  autoX = true,
  autoShade = true,
  preserveImplied = null,
} = {}) {
  const { impliedX, impliedShade } = solved
    ? { impliedX: null, impliedShade: null }
    : preserveImplied
      ? {
        impliedX: autoX ? (preserveImplied.impliedX ?? null) : null,
        impliedShade: autoShade ? (preserveImplied.impliedShade ?? null) : null,
      }
      : impliedAutoMarks(P, marks, { autoX, autoShade });
  const info = {
    solved,
    clueState: solved ? P.clues.map(() => '') : clueStates(P, marks),
    badFaces: solved ? new Set() : shadeConflicts(P, marks, autoShade),
    earlyLoops: solved ? new Set() : earlyLoopEdges(P, marks),
    trappedCells: solved ? new Set() : trappedFullCells(P, marks),
    impliedX,
    impliedShade,
  };
  for (let i = 0; i < VARIANTS.length; i++) {
    const v = VARIANTS[i];
    info[v.stateKey] = solved || !v.active(P) ? [] : v.clueStates(P, marks, { checkClosedLoop: false });
  }

  // On a single wrong closed loop (no stray segments outside it), if only 1–3 specific clues / skipped
  // full-board dots are unsatisfied, highlight just those targets instead of turning the whole loop red.
  // Larger misses (premature mini-loops) highlight only the loop so untouched clues aren't spammed red.
  if (!solved && info.earlyLoops.size > 0 && isSingleClosedLoop(P, marks.edges)) {
    const closedEdges = new Uint8Array(P.numEdges);
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] >= 0) closedEdges[x] = marks.edges[x] === 1 ? 1 : 2;
    }
    const closedMarks = { ...marks, edges: closedEdges };
    const closedClueState = clueStates(P, closedMarks);
    const closedTrapped = trappedFullCells(P, closedMarks);
    const closedVar = {};
    let totalClues = P.clues.length;
    let unsatCount = 0;
    for (let k = 0; k < closedClueState.length; k++) if (closedClueState[k] === 'bad') unsatCount++;

    for (let i = 0; i < VARIANTS.length; i++) {
      const v = VARIANTS[i];
      if (!v.active(P)) continue;
      const st = v.clueStates(P, closedMarks, { checkClosedLoop: true });
      closedVar[v.stateKey] = st;
      if (v.id === 'dotchi' && P.dotchiRegions) {
        totalClues += P.dotchiRegions.length;
        for (let r = 0; r < P.dotchiRegions.length; r++) {
          if (P.dotchiRegions[r].whiteIndices.some((idx) => st[idx] === 'bad')) unsatCount++;
        }
      } else if (v.id === 'waterwalk' && P.waterwalk) {
        for (let k = 0; k < P.waterwalk.length; k++) {
          if (P.waterwalk[k].n > 0) totalClues++;
          if (st[k] === 'bad') unsatCount++;
        }
      } else {
        totalClues += st.length;
        for (let k = 0; k < st.length; k++) if (st[k] === 'bad') unsatCount++;
      }
    }
    unsatCount += closedTrapped.size;

    const missedAllClues = totalClues > 1 && unsatCount >= totalClues;
    const missedManyFull = P.fullBoard && closedTrapped.size >= Math.max(4, Math.ceil(P.activeCount / 2));
    if (unsatCount > 0 && unsatCount <= FOCUSED_CLOSED_MAX && !missedAllClues && !missedManyFull) {
      info.clueState = closedClueState;
      info.trappedCells = closedTrapped;
      for (const key of Object.keys(closedVar)) info[key] = closedVar[key];
      info.earlyLoops = new Set();
    }
  }
  return info;
}

export const saveKey = (P) => `${SAVE_PREFIX}${puzzleHash(P)}`;

export function parseSavedFor(P, raw) {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw);
    const expectedEdges = P.numEdges || 2 * P.rows * P.cols;
    return s && typeof s.e === 'string' && s.e.length === expectedEdges ? s : null;
  } catch { return null; }
}

export function serializeMarks(canon, now = Date.now()) {
  const payload = {
    e: Array.from(canon.edges).join(''),
    ae: Array.from(canon.autoE).join(''),
    f: Array.from(canon.faces).join(''),
    af: Array.from(canon.autoF).join(''),
  };
  if (canon.grays && canon.grays.length) {
    payload.g = Array.from(canon.grays).join('');
    payload.ag = Array.from(canon.autoG).join('');
  }
  if (canon.shGrays && canon.shGrays.length) {
    payload.sg = Array.from(canon.shGrays).join('');
    payload.asg = Array.from(canon.autoSG).join('');
  }
  if (canon.tcGrays && canon.tcGrays.length) {
    payload.tcg = Array.from(canon.tcGrays).join('');
    payload.atcg = Array.from(canon.autoTCG).join('');
  }
  if (Number.isInteger(now) && now > 0) payload.t = now;
  return JSON.stringify(payload);
}

export function deserializeMarks(P, s, { autoX = true, autoShade = true } = {}) {
  const m = emptyMarks(P);
  for (let x = 0; x < P.numEdges; x++) m.edges[x] = P.edgeA[x] >= 0 ? +s.e[x] : 0;
  if (s.ae && s.ae.length === P.numEdges) {
    for (let x = 0; x < P.numEdges; x++) m.autoE[x] = P.edgeA[x] >= 0 ? +s.ae[x] : 0;
  }
  const F = m.faces.length;
  if (s.f && s.f.length === F) {
    for (let f = 0; f < F; f++) m.faces[f] = +s.f[f];
  }
  if (s.af && s.af.length === F) {
    for (let f = 0; f < F; f++) m.autoF[f] = +s.af[f];
  }
  const G = m.grays.length;
  if (G && s.g && s.g.length === G) {
    for (let k = 0; k < G; k++) m.grays[k] = +s.g[k];
  }
  if (G && s.ag && s.ag.length === G) {
    for (let k = 0; k < G; k++) m.autoG[k] = +s.ag[k];
  }
  const SG = m.shGrays.length;
  if (SG && s.sg && s.sg.length === SG) {
    for (let k = 0; k < SG; k++) m.shGrays[k] = +s.sg[k];
  }
  if (SG && s.asg && s.asg.length === SG) {
    for (let k = 0; k < SG; k++) m.autoSG[k] = +s.asg[k];
  }
  const TCG = m.tcGrays.length;
  if (TCG && s.tcg && s.tcg.length === TCG) {
    for (let k = 0; k < TCG; k++) m.tcGrays[k] = +s.tcg[k];
  }
  if (TCG && s.atcg && s.atcg.length === TCG) {
    for (let k = 0; k < TCG; k++) m.autoTCG[k] = +s.atcg[k];
  }
  if (P.hasGivens) {
    for (const gv of P.givens) { m.edges[gv.edge] = gv.v ? 1 : 2; m.autoE[gv.edge] = 0; }
  }
  if (P.hasMidloop) {
    for (const ml of P.midloop) if (ml.dir !== 'C') { m.edges[ml.edge] = 1; m.autoE[ml.edge] = 0; }
  }
  return finishLoadedMarks(P, m, { autoX, autoShade });
}

function finishLoadedMarks(P, m, { autoX = true, autoShade = true } = {}) {
  reconcileAutoGray(P, m);
  const preShade = reconcileAutoX(P, m, autoX, { useShade: autoShade });
  reconcileAutoShade(P, m, autoShade, preShade);
  const solved = (autoX || autoShade) && isSolved(P, m.edges);
  if (solved && autoX) xSolvedEdges(P, m);
  if (solved && autoShade) paintSolvedFaces(P, m);
  return m;
}

export function marksFromSolution(P, rawSolution, { autoX = true, autoShade = true } = {}) {
  const sol = decodeSolution(P, rawSolution);
  const m = emptyMarks(P);
  for (let x = 0; x < P.numEdges; x++) {
    m.edges[x] = P.edgeA[x] >= 0 ? (sol.e[x] === 1 ? 1 : 0) : 0;
  }
  if (P.hasGivens) {
    for (const gv of P.givens) {
      m.edges[gv.edge] = gv.v ? 1 : 2;
      m.autoE[gv.edge] = 0;
    }
  }
  return finishLoadedMarks(P, m, { autoX, autoShade });
}

/**
 * Return true iff a preloaded Armory/Stuck state record `{ h, e, ... }` matches compiled puzzle `P`
 * by exact content hash (`puzzleHash(P)`) and edge count, preventing stale SW/cache state mismatches
 * from pasting an older revision's marks onto a rebuilt puzzle at the same book slot.
 */
export function preloadedStateMatchesPuzzle(P, st) {
  if (!P || !st || typeof st.e !== 'string' || st.e.length !== P.numEdges) return false;
  return typeof st.h === 'string' && st.h.length > 0 && st.h === puzzleHash(P);
}

/**
 * Build initial player marks for an Armory example state `{ e, f?, g?, sg?, h? }`
 * matching the player's Auto-X / Auto-Shade settings:
 *   - Drawn loop segments (`e[x] === '1'`) become normal player lines (`autoE = 0`).
 *   - When `autoX` is ON, any illustrated `×` (`e[x] === '2'`) derivable by `reconcileAutoX`
 *     (including cascades) is styled as soft Auto-X (`autoE = 1`); genuinely deduced `×`s stay manual (`autoE = 0`).
 *   - When `autoX` is OFF, all illustrated `×`s become normal erasable `×`s (`autoE = 0`) so the
 *     board matches the illustration and Hint immediately fires the documented rule.
 *   - Same split for `autoShade` on shaded faces (`f`) and `reconcileAutoGray` on gray labels (`g`/`sg`).
 */
export function marksFromArmoryState(P, st, { autoX = true, autoShade = true } = {}) {
  const m = emptyMarks(P);
  if (!st || typeof st.e !== 'string' || st.e.length !== P.numEdges || (st.h && st.h !== puzzleHash(P))) {
    if (P.hasGivens) {
      for (const gv of P.givens) { m.edges[gv.edge] = gv.v ? 1 : 2; m.autoE[gv.edge] = 0; }
    }
    if (P.hasMidloop) {
      for (const ml of P.midloop) if (ml.dir !== 'C') { m.edges[ml.edge] = 1; m.autoE[ml.edge] = 0; }
    }
    return finishLoadedMarks(P, m, { autoX, autoShade });
  }
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] >= 0 && st.e[x] === '1') {
      m.edges[x] = 1;
      m.autoE[x] = 0;
    }
  }
  if (P.hasGivens) {
    for (const gv of P.givens) { m.edges[gv.edge] = gv.v ? 1 : 2; m.autoE[gv.edge] = 0; }
  }
  if (P.hasMidloop) {
    for (const ml of P.midloop) if (ml.dir !== 'C') { m.edges[ml.edge] = 1; m.autoE[ml.edge] = 0; }
  }

  reconcileAutoGray(P, m);
  if (st.g && st.g.length === m.grays.length) {
    for (let k = 0; k < m.grays.length; k++) {
      const v = +st.g[k];
      if (v && m.grays[k] !== v) { m.grays[k] = v; m.autoG[k] = 0; }
    }
  }
  if (st.sg && st.sg.length === m.shGrays.length) {
    for (let k = 0; k < m.shGrays.length; k++) {
      const v = +st.sg[k];
      if (v && m.shGrays[k] !== v) { m.shGrays[k] = v; m.autoSG[k] = 0; }
    }
  }
  if (st.tcg && st.tcg.length === m.tcGrays.length) {
    for (let k = 0; k < m.tcGrays.length; k++) {
      const v = +st.tcg[k];
      if (v && m.tcGrays[k] !== v) { m.tcGrays[k] = v; m.autoTCG[k] = 0; }
    }
  }

  if (autoX || autoShade) {
    const preShade = reconcileAutoX(P, m, autoX, { useShade: autoShade });
    reconcileAutoShade(P, m, autoShade, preShade);
  }

  const manualXs = [];
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] >= 0 && st.e[x] === '2' && m.edges[x] !== 2) {
      m.edges[x] = 2;
      m.autoE[x] = 0;
      if (!isGivenEdge(P, x)) manualXs.push(x);
    }
  }
  const manualFs = [];
  if (st.f && st.f.length === m.faces.length) {
    for (let f = 0; f < m.faces.length; f++) {
      const v = +st.f[f];
      if (v && m.faces[f] !== v) {
        m.faces[f] = v;
        m.autoF[f] = 0;
        manualFs.push(f);
      }
    }
  }

  if (autoX && manualXs.length) {
    const probe = cloneMarks(m);
    const demotedXs = [];
    for (let i = manualXs.length - 1; i >= 0; i--) {
      const x = manualXs[i];
      probe.edges[x] = 0;
      probe.autoE[x] = 0;
      const test = cloneMarks(probe);
      reconcileAutoX(P, test, true, { useShade: autoShade });
      if (test.edges[x] === 2 && demotedXs.every((dx) => test.edges[dx] === 2)) {
        m.autoE[x] = 1;
        demotedXs.push(x);
      } else {
        probe.edges[x] = 2;
        probe.autoE[x] = 0;
      }
    }
  }

  if (autoShade && manualFs.length) {
    const probe = cloneMarks(m);
    const demotedFs = [];
    for (let i = manualFs.length - 1; i >= 0; i--) {
      const f = manualFs[i];
      const orig = probe.faces[f];
      probe.faces[f] = 0;
      probe.autoF[f] = 0;
      const test = cloneMarks(probe);
      const pre = reconcileAutoX(P, test, autoX, { useShade: true });
      reconcileAutoShade(P, test, true, pre);
      if (test.faces[f] === orig && demotedFs.every((df) => test.faces[df] === +st.f[df])) {
        m.autoF[f] = 1;
        demotedFs.push(f);
      } else {
        probe.faces[f] = orig;
        probe.autoF[f] = 0;
      }
    }
  }

  return finishLoadedMarks(P, m, { autoX, autoShade });
}

export const isPuzzleSolved = (P, solved) => solved.has(puzzleHash(P));

/** Parse a stored book position entry (`loops_book_idx[bookId]` or `loops_last`): accepts legacy integer or `{ idx, h }`. */
export function parseBookPos(raw) {
  if (Number.isInteger(raw) && raw >= 0) return { idx: raw, h: '' };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const idx = Number.isInteger(raw.idx) && raw.idx >= 0 ? raw.idx : 0;
    const h = typeof raw.h === 'string' && raw.h.length > 0 ? raw.h : '';
    return { idx, h };
  }
  return { idx: 0, h: '' };
}

/**
 * Resolve a target position `{ idx, h }` against a book's `puzzles` array.
 * Prefers matching `puzzleHash(p) === h` so links and bookmarks survive reordering;
 * falls back to clamped `idx` (reporting `hashMissing: true` if `h` was supplied and absent).
 */
export function resolveBookPosition(puzzles, pos = 0) {
  const n = Array.isArray(puzzles) ? puzzles.length : 0;
  if (!n) return { idx: 0, foundByHash: false, hashMissing: false };
  const { idx, h } = typeof pos === 'number'
    ? { idx: Number.isFinite(pos) ? Math.trunc(pos) : 0, h: '' }
    : parseBookPos(pos);
  const clamped = Math.max(0, Math.min(n - 1, idx));
  if (h) {
    for (let i = 0; i < n; i++) {
      if (puzzleHash(puzzles[i]) === h) {
        return { idx: i, foundByHash: true, hashMissing: false };
      }
    }
    return { idx: clamped, foundByHash: false, hashMissing: true };
  }
  return { idx: clamped, foundByHash: false, hashMissing: false };
}

export const MAX_SHARED_PARAM_LEN = 12000;

/**
 * Encode a single puzzle (compiled or raw record) into a compact URL-safe base64url token
 * for `?p=<token>` custom puzzle sharing. Returns `null` if invalid or over the length cap.
 */
export function encodeSharedPuzzle(P) {
  if (!P || !P.rows || !P.cols) return null;
  const row = toCsvRow(P);
  const bytes = new TextEncoder().encode(row);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const encoded = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return encoded.length <= MAX_SHARED_PARAM_LEN ? encoded : null;
}

/**
 * Decode a `?p=<token>` URL parameter back into a compiled puzzle.
 * Returns `null` on invalid base64url, malformed UTF-8, multi-row payloads, or compile errors.
 */
export function decodeSharedPuzzle(param) {
  if (typeof param !== 'string' || !param.length || param.length > MAX_SHARED_PARAM_LEN) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(param)) return null;
  try {
    const pad = (4 - (param.length % 4)) % 4;
    const b64 = param.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(pad);
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const row = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
    if (!row || row.includes('\n') || row.includes('\r')) return null;
    const { puzzles, errors } = parseCsvPartial(row);
    if (errors.length || puzzles.length !== 1) return null;
    return compile(puzzles[0]);
  } catch {
    return null;
  }
}

/**
 * Apply a hint step's target marks (`segOn`, `segOff`, `faceIn`, `faceOut`, `grayWhite`, `grayBlack`)
 * to `marks` in place as manual marks. Caller handles undo snapshot, auto-reconcile, save, and refresh.
 */
export function applyHintTargets(P, marks, targets) {
  if (!P || !marks || !targets) return { changed: false, lastCell: -1 };
  let changed = false;
  let lastCell = -1;
  for (const x of targets.segOn || []) {
    if (x < 0 || x >= P.numEdges || isGivenEdge(P, x) || P.edgeA[x] < 0) continue;
    if (marks.edges[x] !== 1 || marks.autoE[x] !== 0) changed = true;
    marks.edges[x] = 1;
    marks.autoE[x] = 0;
    lastCell = P.edgeA[x];
  }
  for (const x of targets.segOff || []) {
    if (x < 0 || x >= P.numEdges || isGivenEdge(P, x) || P.edgeA[x] < 0) continue;
    if (marks.edges[x] !== 2 || marks.autoE[x] !== 0) changed = true;
    marks.edges[x] = 2;
    marks.autoE[x] = 0;
  }
  for (const f of targets.faceIn || []) {
    if (f < 0 || f >= marks.faces.length) continue;
    if (marks.faces[f] !== 1 || marks.autoF[f] !== 0) changed = true;
    setFaceGroup(P, marks, f, 1, 0);
  }
  for (const f of targets.faceOut || []) {
    if (f < 0 || f >= marks.faces.length) continue;
    if (marks.faces[f] !== 2 || marks.autoF[f] !== 0) changed = true;
    setFaceGroup(P, marks, f, 2, 0);
  }
  for (const cell of targets.grayWhite || []) {
    const k = P.grayAt ? P.grayAt[cell] : -1;
    if (k >= 0) {
      if (marks.grays[k] !== WHITE || marks.autoG[k] !== 0) changed = true;
      marks.grays[k] = WHITE;
      marks.autoG[k] = 0;
    } else if (P.shGrayAt && P.shGrayAt[cell] >= 0) {
      const sk = P.shGrayAt[cell];
      if (marks.shGrays[sk] !== WHITE || marks.autoSG[sk] !== 0) changed = true;
      marks.shGrays[sk] = WHITE;
      marks.autoSG[sk] = 0;
    } else if (P.tcGrayAt && P.tcGrayAt[cell] >= 0) {
      const tk = P.tcGrayAt[cell];
      if (marks.tcGrays[tk] !== WHITE || marks.autoTCG[tk] !== 0) changed = true;
      marks.tcGrays[tk] = WHITE;
      marks.autoTCG[tk] = 0;
    }
  }
  for (const cell of targets.grayBlack || []) {
    const k = P.grayAt ? P.grayAt[cell] : -1;
    if (k >= 0) {
      if (marks.grays[k] !== BLACK || marks.autoG[k] !== 0) changed = true;
      marks.grays[k] = BLACK;
      marks.autoG[k] = 0;
    } else if (P.shGrayAt && P.shGrayAt[cell] >= 0) {
      const sk = P.shGrayAt[cell];
      if (marks.shGrays[sk] !== BLACK || marks.autoSG[sk] !== 0) changed = true;
      marks.shGrays[sk] = BLACK;
      marks.autoSG[sk] = 0;
    } else if (P.tcGrayAt && P.tcGrayAt[cell] >= 0) {
      const tk = P.tcGrayAt[cell];
      if (marks.tcGrays[tk] !== BLACK || marks.autoTCG[tk] !== 0) changed = true;
      marks.tcGrays[tk] = BLACK;
      marks.autoTCG[tk] = 0;
    }
  }
  return { changed, lastCell };
}

export function createProgressTracker(store, persistProgress, { onSolved } = {}) {
  const hasSave = (P) => parseSavedFor(P, store.get(saveKey(P))) !== null;

  const solvedSet = () => new Set(readJsonList(store, KEY_SOLVED));

  const bookSolvedMap = (bookVersions = null) => resolveBookCounts(readBookCountsRaw(store), bookVersions);

  const recordBookSolved = (book) => {
    if (!book || !book.puzzles) return;
    const solved = solvedSet();
    const n = book.puzzles.filter((p) => isPuzzleSolved(p, solved)).length;
    const v = typeof book.v === 'string' && book.v ? book.v : bookContentVersion(book.puzzles);
    const map = readBookCountsRaw(store);
    map[book.id] = { n, v };
    persistProgress(KEY_BOOK_SOLVED, JSON.stringify(map));
  };

  const markSolved = (P, book) => {
    const h = puzzleHash(P);
    const set = solvedSet();
    if (set.has(h)) return false;
    set.add(h);
    persistProgress(KEY_SOLVED, JSON.stringify([...set]));
    recordBookSolved(book);
    onSolved?.(h);
    return true;
  };

  const saveMarks = (baseP, rotP, rotated, marks) => {
    const P = rotated ? rotP : baseP;
    const canon = rotated ? unrotateMarksCW(baseP, rotP, marks) : marks;
    if (isPristine(marks, P)) {
      if (isPuzzleSolved(baseP, solvedSet())) {
        // Persist an explicit blank board so a refresh or duplicate tab doesn't mistake
        // a deliberate Reset for "solved on another device" and redraw the solution.
        return persistProgress(saveKey(baseP), serializeMarks(canon));
      }
      store.del(saveKey(baseP));
      return false;
    }
    return persistProgress(saveKey(baseP), serializeMarks(canon));
  };

  const loadMarks = (P, { autoX = true, autoShade = true, freshMarks, allowReconstruct = true } = {}) => {
    try {
      const s = parseSavedFor(P, store.get(saveKey(P)));
      if (s) return deserializeMarks(P, s, { autoX, autoShade });
    } catch { /* corrupt save */ }
    if (allowReconstruct && P.solution && isPuzzleSolved(P, solvedSet())) {
      try {
        return marksFromSolution(P, P.solution, { autoX, autoShade });
      } catch { /* fallback to fresh */ }
    }
    return freshMarks ? freshMarks(P) : emptyMarks(P);
  };

  const clearAllProgress = () => {
    for (const k of store.keys()) {
      if (k.startsWith(SAVE_PREFIX) || k === KEY_SOLVED || k === KEY_BOOK_SOLVED
        || k === KEY_SOLVE_TIMES || k === KEY_ELAPSED_TIMES) {
        store.del(k);
      }
    }
  };

  return {
    hasSave,
    solvedSet,
    bookSolvedMap,
    recordBookSolved,
    markSolved,
    saveMarks,
    loadMarks,
    clearAllProgress,
  };
}

export function createSessionHistory(maxPuzzles = 30) {
  const map = new Map();

  const stash = (baseP, rotP, rotated, undo, redo) => {
    if (!baseP) return;
    const key = puzzleHash(baseP);
    map.delete(key);
    if (!undo.length && !redo.length) return;
    const toCanon = rotated ? (m) => unrotateMarksCW(baseP, rotP, m) : cloneMarks;
    map.set(key, {
      undo: undo.map(toCanon),
      redo: redo.map(toCanon),
    });
    while (map.size > maxPuzzles) {
      map.delete(map.keys().next().value);
    }
  };

  const restore = (baseP, rotP, rotated) => {
    const saved = baseP ? map.get(puzzleHash(baseP)) : null;
    if (!saved) return { undo: [], redo: [] };
    const fromCanon = rotated ? (m) => rotateMarksCW(baseP, rotP, m) : cloneMarks;
    return {
      undo: saved.undo.map(fromCanon),
      redo: saved.redo.map(fromCanon),
    };
  };

  const clear = () => map.clear();
  const size = () => map.size;

  return { stash, restore, clear, size };
}
