// Pure puzzle session, marks serialization, save/solved tracking, LRU undo history, and live board analysis (no DOM).
import { puzzleHash, bookContentVersion, isSolved, decodeSolution } from './logic.js';
import {
  numFacesOf, reconcileAutoGray, applyAutoX, applyAutoShade, impliedAutoMarks, shadeConflicts, facesFromSolvedLoop,
} from './marks.js';
import { clueStates, earlyLoopEdges, trappedFullCells } from './clues.js';
import { VARIANTS } from './variants/index.js';
import { rotateMarksCW, unrotateMarksCW } from './rotate.js';
import {
  SAVE_PREFIX, KEY_SOLVED, KEY_BOOK_SOLVED, readJsonList, readBookCountsRaw, resolveBookCounts,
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
);

export const isPristine = (m, P) => (
  m.edges.every((v, x) => isGivenEdge(P, x) || v === 0 || (v === 2 && m.autoE[x]))
  && m.faces.every((v, f) => v === 0 || m.autoF[f])
  && m.grays.every((v, k) => v === 0 || m.autoG[k])
  && (!m.shGrays || m.shGrays.every((v, k) => v === 0 || (m.autoSG && m.autoSG[k])))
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
    earlyLoops: earlyLoopEdges(P, marks),
    trappedCells: solved ? new Set() : trappedFullCells(P, marks),
    impliedX,
    impliedShade,
  };
  for (let i = 0; i < VARIANTS.length; i++) {
    const v = VARIANTS[i];
    info[v.stateKey] = solved || !v.active(P) ? [] : v.clueStates(P, marks);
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
  if (P.hasGivens) {
    for (const gv of P.givens) { m.edges[gv.edge] = gv.v ? 1 : 2; m.autoE[gv.edge] = 0; }
  }
  if (P.hasMidloop) {
    for (const ml of P.midloop) if (ml.dir !== 'C') { m.edges[ml.edge] = 1; m.autoE[ml.edge] = 0; }
  }
  reconcileAutoGray(P, m);
  applyAutoX(P, m, autoX, { useShade: autoShade });
  applyAutoShade(P, m, autoShade);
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
  reconcileAutoGray(P, m);
  applyAutoX(P, m, autoX, { useShade: autoShade });
  applyAutoShade(P, m, autoShade);
  const solved = (autoX || autoShade) && isSolved(P, m.edges);
  if (solved && autoX) xSolvedEdges(P, m);
  if (solved && autoShade) paintSolvedFaces(P, m);
  return m;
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
    if (isPristine(marks, P)) {
      store.del(saveKey(baseP));
      return false;
    }
    const canon = rotated ? unrotateMarksCW(baseP, rotP, marks) : marks;
    return persistProgress(saveKey(baseP), serializeMarks(canon));
  };

  const loadMarks = (P, { autoX = true, autoShade = true, freshMarks, allowReconstruct = true } = {}) => {
    try {
      const s = parseSavedFor(P, store.get(saveKey(P)));
      if (s) return deserializeMarks(P, s, { autoX, autoShade });
    } catch { /* corrupt save */ }
    if (allowReconstruct && P.solution && isPuzzleSolved(P, solvedSet())) {
      try {
        const m = marksFromSolution(P, P.solution, { autoX, autoShade });
        persistProgress(saveKey(P), serializeMarks(m));
        return m;
      } catch { /* fallback to fresh */ }
    }
    return freshMarks ? freshMarks(P) : emptyMarks(P);
  };

  const clearAllProgress = () => {
    for (const k of store.keys()) {
      if (k.startsWith(SAVE_PREFIX) || k === KEY_SOLVED || k === KEY_BOOK_SOLVED) {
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
