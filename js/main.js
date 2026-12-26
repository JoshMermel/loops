// App controller: coordinates board gestures, hints, deep links, and extracted session/bookpicker/offline/modal modules.
import {
  compile, parseCsv, parseCsvPartial, toCsv, isSolved, puzzleHash, WHITE,
} from './logic.js';
import { TIER_INFO, beyondHints } from './constants.js';
import {
  advanceHint, checkMarksAgainstSolution, formatCheckResult,
  serializePuzzleForWorker, cloneMarksForWorker,
} from './hintcheck.js';
import { makeHintRunner } from './hintrunner.js';
import { makeGenRunner } from './genrunner.js';
import {
  cycleEdgeMark, toggleEdgeCross, cycleFaceMark, cycleFaceMarkReverse, setFaceGroup,
  cycleGrayLabel, cycleGrayLabelReverse, reconcileAutoGray,
  reconcileAutoX, reconcileAutoShade, applyAutoShade,
} from './marks.js';
import { buildHelpModel } from './helptext.js';
import { wireChangelogModal } from './changelog.js';
import { showHintToast, renderActiveHint, bindDismissOnTap } from './hint_ui.js';
import { wirePaletteUI } from './palette_ui.js';
import { makeAutoGrace } from './grace.js';
import { Board, CELL_SIZE } from './board.js';
import { rotatePuzzleCW, rotateMarksCW, unrotateMarksCW, chooseLayout } from './rotate.js';
import {
  sanitizeCustom, validId, resolvePalette, eyesOf, alikeMatrix,
} from './palettes.js';
import {
  createStore, persistProgress as persistProgressTo,
  rememberFileBook as rememberFileBookIn, restoreFileBook as restoreFileBookFrom,
  clearFileBook as clearFileBookIn,
} from './storage.js';
import {
  KEY_LAST, KEY_BOOK_IDX, KEY_CUSTOM_BOOK, KEY_SEEN_HELP, KEY_DARK, KEY_SOLVED,
  KEY_COLOR_LINES, KEY_PATH_PALETTE, KEY_PATH_CUSTOM, KEY_AUTO_X, KEY_AUTO_SHADE,
  KEY_INCREMENTAL_HINTS, readJsonObject,
} from './storage_keys.js';
import {
  isGivenEdge, emptyMarks, cloneMarks, sameMarks, isPristine as isPristineMarks,
  edgeBetween, xSolvedEdges, paintSolvedFaces, analyseBoard, isPuzzleSolved,
  parseBookPos, resolveBookPosition, encodeSharedPuzzle, decodeSharedPuzzle, applyHintTargets,
  saveKey, createProgressTracker, createSessionHistory,
} from './session.js';
import {
  renderBookPickerDom, renderBrowseDom, pickRandomBook, pickRandomPuzzleIndex,
} from './bookpicker.js';
import { createOfflineUI } from './offline_ui.js';
import { createModalManager, wirePrintModal, wireBackupButtons } from './modals.js';
import { createCloudSync, loadFirebaseSdk, shouldAutoLoadFirebase } from './sync.js';

const $ = (id) => document.getElementById(id);
const MAX_HISTORY_PUZZLES = 30;
let saveWarningShown = false;
const store = createStore();
const onStorageFull = () => {
  if (!saveWarningShown) {
    saveWarningShown = true;
    toast('Could not save progress — browser storage is full.');
  }
};
const persistProgress = (k, v) => persistProgressTo(store, k, v, onStorageFull);
let cloudSync = null;
const progress = createProgressTracker(store, persistProgress, {
  onSolved: (hash) => cloudSync?.pushSolved(hash),
});
const sessionHistory = createSessionHistory(MAX_HISTORY_PUZZLES);

const state = {
  books: [],
  groups: [],
  loaded: new Map(),
  book: null,
  idx: 0,
  baseP: null,
  rotP: null,
  rotated: false,
  rotOverride: null, // null = auto, true = forced rotated, false = forced canonical
  P: null,
  marks: null,
  undo: [],
  redo: [],
  pending: null,
  dragStack: [],
  drawMode: 1,
  lastCell: -1, // intersection most recently drawn into, so the solve wave starts where the loop closed
  solved: false,
  hint: null, // { sig, kind, index, hints, ... }
};

const savedCustom = (() => { try { return sanitizeCustom(JSON.parse(store.get(KEY_PATH_CUSTOM))); } catch { return null; } })();
const settings = {
  colorLines: store.get(KEY_COLOR_LINES) === '1',
  palette: validId(store.get(KEY_PATH_PALETTE), savedCustom),
  custom: savedCustom,
  autoX: store.get(KEY_AUTO_X) === '1',
  autoShade: store.get(KEY_AUTO_SHADE) === '1',
  incrementalHints: store.get(KEY_INCREMENTAL_HINTS) !== '0',
};

const board = new Board($('board'), {
  onStart: () => { state.pending = snapshot(); state.dragStack = []; },
  onBeginDrag: () => {
    const hadPending = autoGrace.isPending();
    autoGrace.cancel();
    if (state.pending) {
      const prevShown = state.marks;
      const before = hadPending ? cloneMarks(state.pending) : null;
      reconcileAuto(state.P, state.pending);
      state.marks = cloneMarks(state.pending);
      if (before && !sameMarks(before, state.marks)) save();
      if (hadPending || !prevShown || !sameMarks(prevShown, state.marks)) refresh();
    }
    state.dragStack = [];
  },
  onEdgeTap: (edge) => cycleEdge(edge),
  onEdgeRight: (edge) => toggleEdge(edge),
  onCellTap: (cell) => cycleGray(cell, false),
  onCellRight: (cell) => cycleGray(cell, true),
  onFaceTap: (face) => cycleFace(face, false),
  onFaceRight: (face) => cycleFace(face, true),
  onFaceDrag: (face) => paintFaceStep(face),
  onStep: (a, b, first) => dragStep(a, b, first),
  onCrossStep: (a, b, first) => crossStep(a, b, first),
  onCanExtendTip: (startEdge, tipCell, nextEdge) => canExtendTip(startEdge, tipCell, nextEdge),
  onUndoStep: () => undoDragStep(),
  onEnd: (cancelled) => endGesture(cancelled),
});

const themeName = () => (document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
const pathColors = () => resolvePalette(settings.palette, settings.custom, themeName());
const paletteOptions = () => {
  const list = pathColors();
  return { pathColors: list, pathAlike: alikeMatrix(list, eyesOf(settings.palette)) };
};
board.setOptions({ colorLines: settings.colorLines, ...paletteOptions() });

// ------------------------------------------------------------ marks & undo

const freshMarks = (P) => {
  const m = emptyMarks(P);
  reconcileAuto(P, m);
  return m;
};
const snapshot = () => cloneMarks(state.marks);
const isPristine = (m, P = state.P) => isPristineMarks(m, P);

const AUTO_GRACE_MS = 180;
const autoGrace = makeAutoGrace({ delayMs: AUTO_GRACE_MS });

const reconcileAuto = (P, m) => {
  reconcileAutoGray(P, m);
  const preShade = reconcileAutoX(P, m, settings.autoX, { useShade: settings.autoShade });
  reconcileAutoShade(P, m, settings.autoShade, preShade);
};

// Save + markSolved lifecycle: refresh() handles immediate wins outside a gesture, endGesture()
// commits undo/save/solved when a drag/tap finishes, and commitAutoGrace() commits deferred auto-marks.
function commitAutoGrace({ force = false } = {}) {
  if (!state.P || !state.marks) return true;
  if (!force && board.gesture) return false;
  reconcileAuto(state.P, state.marks);
  save();
  refresh();
  if (state.pending) state.pending = snapshot();
  if (state.solved) progress.markSolved(state.P, state.book);
  return true;
}

const flushAuto = (exceptKey = null) => autoGrace.flush(exceptKey);
const faceGraceKey = (P, f) => (
  P.hasVoids && P.faceHoleId && P.faceHoleId[f] >= 0 ? `fh:${P.faceHoleId[f]}`
    : P.faceRep ? `f:${P.faceRep[f]}` : `f:${f}`
);
const isDeadEdge = (P, x) => Boolean(P.deadEdge && P.deadEdge[x]);
const isAutoX = (m, x) => m.edges[x] === 2 && (
  !!m.autoE[x]
  || Boolean(settings.autoX && board.info && board.info.impliedX && board.info.impliedX[x])
);
const isAutoFace = (m, f) => m.faces[f] !== 0 && (
  !!m.autoF[f]
  || Boolean(settings.autoShade && board.info && board.info.impliedShade && board.info.impliedShade[f] === m.faces[f])
);

function cycleGray(cell, reverse = false) {
  const P = state.P, m = state.marks;
  const key = `g:${cell}`;
  flushAuto(key);
  const k = P.grayAt ? P.grayAt[cell] : -1;
  if (k >= 0) {
    if (m.grays[k] && m.autoG[k]) return;
    const prev = m.grays[k];
    const next = reverse ? cycleGrayLabelReverse(prev) : cycleGrayLabel(prev);
    m.grays[k] = next;
    m.autoG[k] = 0;
    const defer = !reverse && prev === 0 && next === WHITE && settings.autoX;
    if (defer) {
      autoGrace.schedule(key, commitAutoGrace);
    } else {
      autoGrace.cancel();
      reconcileAuto(P, m);
    }
    refresh();
    return;
  }
  const sk = P.shGrayAt ? P.shGrayAt[cell] : -1;
  if (sk >= 0 && m.shGrays) {
    if (m.shGrays[sk] && m.autoSG && m.autoSG[sk]) return;
    const prev = m.shGrays[sk];
    const next = reverse ? cycleGrayLabelReverse(prev) : cycleGrayLabel(prev);
    m.shGrays[sk] = next;
    if (m.autoSG) m.autoSG[sk] = 0;
    const defer = !reverse && prev === 0 && next === WHITE && settings.autoX;
    if (defer) {
      autoGrace.schedule(key, commitAutoGrace);
    } else {
      autoGrace.cancel();
      reconcileAuto(P, m);
    }
    refresh();
  }
}

function cycleEdge(x) {
  const P = state.P, m = state.marks;
  const key = `e:${x}`;
  flushAuto(key);
  if (x < 0 || P.edgeA[x] < 0 || isDeadEdge(P, x) || isAutoX(m, x) || isGivenEdge(P, x)) return;
  const prev = m.edges[x];
  const next = cycleEdgeMark(prev);
  m.edges[x] = next;
  m.autoE[x] = 0;
  if (next === 1) state.lastCell = P.edgeB[x];
  // Brief grace period on empty -> line so double-tapping to place an X doesn't flash Auto-X / Auto-Shade
  const defer = prev === 0 && next === 1 && (settings.autoX || settings.autoShade) && !isSolved(P, m.edges);
  if (defer) {
    autoGrace.schedule(key, commitAutoGrace);
  } else {
    autoGrace.cancel();
    reconcileAuto(P, m);
  }
  refresh();
}

function toggleEdge(x) {
  const P = state.P, m = state.marks;
  flushAuto();
  if (x < 0 || P.edgeA[x] < 0 || isDeadEdge(P, x) || isAutoX(m, x) || isGivenEdge(P, x)) return;
  m.edges[x] = toggleEdgeCross(m.edges[x]);
  m.autoE[x] = 0;
  reconcileAuto(P, m);
  refresh();
}

function cycleFace(f, reverse = false) {
  const P = state.P, m = state.marks;
  const key = faceGraceKey(P, f);
  flushAuto(key);
  if (f < 0 || f >= m.faces.length || (P.hasVoids && P.faceExterior[f]) || isAutoFace(m, f)) {
    state.facePaintVal = null;
    return;
  }
  const prev = m.faces[f];
  const next = reverse ? cycleFaceMarkReverse(prev) : cycleFaceMark(prev);
  setFaceGroup(P, m, f, next, 0);
  state.facePaintVal = next;
  // Brief grace period on blank -> Inside so double-tapping to shade Outside doesn't flash Auto-Shade / Auto-X
  const defer = !reverse && prev === 0 && next === 1 && settings.autoShade;
  if (defer) {
    autoGrace.schedule(key, commitAutoGrace);
  } else {
    autoGrace.cancel();
    reconcileAuto(P, m);
  }
  refresh();
}

function paintFaceStep(f) {
  const P = state.P, m = state.marks;
  const val = state.facePaintVal;
  if (val === null || val === undefined || f < 0 || f >= m.faces.length) return;
  if (P.hasVoids && P.faceExterior[f]) return;
  let flushed = false;
  if (autoGrace.isPending()) {
    autoGrace.cancel();
    reconcileAuto(P, m);
    flushed = true;
  }
  if (isAutoFace(m, f) || m.faces[f] === val) {
    if (flushed) refresh();
    return;
  }
  setFaceGroup(P, m, f, val, 0);
  reconcileAuto(P, m);
  refresh();
}

function canExtendTip(startEdge, tipCell, nextEdge) {
  const P = state.P, m = state.marks;
  if (!P || !m || startEdge < 0 || nextEdge < 0 || tipCell < 0) return false;
  if (m.edges[startEdge] !== 1 || m.edges[nextEdge] === 1) return false;
  let deg = 0;
  for (let d = 0; d < 4; d++) {
    const e = P.ed[tipCell * 4 + d];
    if (e >= 0 && m.edges[e] === 1) deg++;
  }
  return deg === 1;
}

function dragStep(a, b, first) {
  const P = state.P, m = state.marks;
  if (first) flushAuto();
  const x = edgeBetween(P, a, b);
  if (x < 0 || isDeadEdge(P, x)) return false;
  if (isGivenEdge(P, x)) {
    if (first) state.drawMode = m.edges[x] === 1 ? 1 : 0;
    if (m.edges[x] === 2) return false;
    state.dragStack.push(snapshot());
    return true;
  }
  if (first) state.drawMode = m.edges[x] === 1 ? 0 : 1;
  if (state.drawMode === 1) {
    // Don't draw across crossed-out edges — stop the drag cursor at the barrier
    if (m.edges[x] === 2) return false;
    state.dragStack.push(snapshot());
    m.edges[x] = 1;
    m.autoE[x] = 0;
    state.lastCell = b;
  } else if (m.edges[x] === 1) {
    state.dragStack.push(snapshot());
    m.edges[x] = 0;
    m.autoE[x] = 0;
  } else {
    state.dragStack.push(snapshot());
    return true;
  }
  reconcileAuto(P, m);
  refresh();
  return true;
}

function crossStep(a, b, first) {
  const P = state.P, m = state.marks;
  if (first) flushAuto();
  state.dragStack.push(snapshot());
  const x = edgeBetween(P, a, b);
  if (x < 0 || isDeadEdge(P, x)) {
    if (first) state.drawMode = null;
    return;
  }
  if (isAutoX(m, x) || isGivenEdge(P, x)) {
    // Starting a right-drag on an Auto-X or given wall still swipes X's onto subsequent blank edges
    if (first) state.drawMode = m.edges[x] === 2 ? 2 : null;
    return;
  }
  if (first) state.drawMode = m.edges[x] === 2 ? 0 : 2;
  if (state.drawMode === null) return;
  if (state.drawMode === 2) {
    // Don't overwrite drawn loop segments during a right-drag cross swipe
    if (m.edges[x] === 1) return;
    m.edges[x] = 2;
    m.autoE[x] = 0;
  } else if (m.edges[x] === 2) {
    m.edges[x] = 0;
    m.autoE[x] = 0;
  } else {
    return;
  }
  reconcileAuto(P, m);
  refresh();
}

function undoDragStep() {
  if (!state.dragStack.length) return;
  autoGrace.cancel();
  state.marks = state.dragStack.pop();
  refresh();
}

function endGesture(cancelled) {
  const before = state.pending;
  state.pending = null;
  state.dragStack = [];
  state.facePaintVal = null;
  if (!before) return;
  if (cancelled) {
    autoGrace.cancel();
    state.marks = before;
    reconcileAuto(state.P, state.marks);
    save();
    refresh();
    return;
  }
  if (!sameMarks(before, state.marks)) {
    state.undo.push(before);
    state.redo = [];
    save();
    if (!hintWarmEnabled) {
      hintWarmEnabled = true;
      scheduleHintWarm(state.P);
    }
  }
  autoGrace.flushIfMissed();
  if (state.solved) progress.markSolved(state.P, state.book);
  updateButtons();
}

function undo() {
  if (!state.undo.length) return;
  autoGrace.cancel();
  state.redo.push(snapshot());
  state.marks = state.undo.pop();
  reconcileAuto(state.P, state.marks);
  save(); refresh();
}

function redo() {
  if (!state.redo.length) return;
  autoGrace.cancel();
  state.undo.push(snapshot());
  state.marks = state.redo.pop();
  reconcileAuto(state.P, state.marks);
  save(); refresh();
}

function reset() {
  if (isPristine(state.marks)) return;
  autoGrace.cancel();
  state.undo.push(snapshot());
  state.redo = [];
  state.marks = freshMarks(state.P);
  save(); refresh();
}

// ------------------------------------------------------------ board refresh & fit

const analyse = () => analyseBoard(state.P, state.marks, {
  solved: state.solved,
  autoX: settings.autoX,
  autoShade: settings.autoShade,
  preserveImplied: autoGrace.isPending() && board.P === state.P ? board.info : null,
});
let lastSaveRaw = null;
const save = () => {
  const ok = progress.saveMarks(state.baseP, state.rotP, state.rotated, state.marks);
  if (state.baseP) lastSaveRaw = store.get(saveKey(state.baseP));
  return ok;
};
const load = (P) => progress.loadMarks(P, { autoX: settings.autoX, autoShade: settings.autoShade, freshMarks });

function syncCurrentPuzzleFromStorage() {
  if (!state.baseP || !state.P || board.gesture) return;
  const key = saveKey(state.baseP);
  const curRaw = store.get(key);
  if (curRaw === lastSaveRaw) return;
  autoGrace.cancel();
  lastSaveRaw = curRaw;
  const canonMarks = load(state.baseP);
  const nextMarks = state.rotated ? rotateMarksCW(state.baseP, state.rotP, canonMarks) : canonMarks;
  if (state.marks && sameMarks(state.marks, nextMarks)) return;
  state.marks = nextMarks;
  state.undo = [];
  state.redo = [];
  state.solved = isSolved(state.P, state.marks.edges);
  refresh();
  toast('Updated board with changes from another tab.');
}

function viewportSpace() {
  const availW = Math.min(window.innerWidth - 24, 1500);
  const wrap = $('board').parentElement;
  const top = wrap ? wrap.getBoundingClientRect().top + window.scrollY : 180;
  const availH = Math.max(0, window.innerHeight - top - 20);
  return { availW, availH };
}

function applyBoardSize(px) {
  const width = Math.round((board.size().W * px) / CELL_SIZE);
  $('board').style.width = `${width}px`;
  $('game-container').style.maxWidth = `${Math.max(640, width + 24)}px`;
}

function fitBoard() {
  const baseP = state.baseP;
  if (!baseP) return;
  const { availW, availH } = viewportSpace();
  const layout = chooseLayout(baseP.rows, baseP.cols, availW, availH, state.rotOverride);
  if (layout.rotated !== state.rotated) {
    if (board.gesture) board.cancel();
    flushAuto();
    const xf = layout.rotated
      ? (m) => rotateMarksCW(baseP, state.rotP, m)
      : (m) => unrotateMarksCW(baseP, state.rotP, m);
    state.marks = xf(state.marks);
    state.undo = state.undo.map(xf);
    state.redo = state.redo.map(xf);
    state.rotated = layout.rotated;
    state.P = state.rotated ? state.rotP : baseP;
    state.lastCell = -1;
    state.hint = null;
    cancelHint();
    hideToast();
    board.setPuzzle(state.P);
    showInfo();
    board.render(state.marks, analyse());
    scheduleHintWarm(state.P);
  }
  applyBoardSize(layout.px);
}
let fitRaf = 0;
window.addEventListener('resize', () => {
  if (fitRaf) return;
  fitRaf = requestAnimationFrame(() => { fitRaf = 0; fitBoard(); });
});
window.addEventListener('pagehide', () => flushAuto());
window.addEventListener('storage', (e) => {
  if (!e || !state.baseP) return;
  if (e.key === saveKey(state.baseP)) {
    syncCurrentPuzzleFromStorage();
  } else if (e.key === KEY_SOLVED) {
    recomputeLoadedBookCounts();
    if (browseModal?.isOpen?.()) renderBrowse();
    if (bookModal?.isOpen?.()) renderBookPicker([]);
  }
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) syncCurrentPuzzleFromStorage();
});

function toggleTurn() {
  const baseP = state.baseP;
  if (!baseP || baseP.rows === baseP.cols) return;
  state.rotOverride = !state.rotated;
  fitBoard();
}

function refresh() {
  state.hint = null;
  cancelHint();
  hideToast();
  const solved = isSolved(state.P, state.marks.edges);
  const freshSolve = solved && !state.solved;
  if (!solved) board.clearSolveWave();
  if (solved) {
    // Only auto-mark on win/reopen when the corresponding auto setting is ON (so manual choices are never touched)
    if (settings.autoX) xSolvedEdges(state.P, state.marks);
    if (settings.autoShade) paintSolvedFaces(state.P, state.marks);
    if (freshSolve && !board.gesture) progress.markSolved(state.P, state.book);
  }
  state.solved = solved;
  board.render(state.marks, analyse());
  if (freshSolve) board.playSolveWave(state.lastCell);
  $('board').classList.toggle('solved', solved);
  $('status').textContent = solved ? 'Solved!' : '';
  $('status').classList.toggle('solved', solved);
  updateButtons();
}

function updateButtons() {
  $('undo-btn').disabled = !state.undo.length;
  $('redo-btn').disabled = !state.redo.length;
  $('reset-btn').disabled = isPristine(state.marks);
}

// ------------------------------------------------------------ toasts, check, hint

let toastTimer = 0;
let hintMinH = 0;
function retireHintBox() {
  // Keep space reserved for the in-page hint box so dismissing or swapping hints never jump-scrolls the page
  const box = $('hint-box');
  if (!box.hidden) box.classList.add('ghost');
}
function hideToast() {
  clearTimeout(toastTimer);
  const el = $('toast');
  el.hidden = true;
  retireHintBox();
}
function dropToast() {
  clearTimeout(toastTimer);
  const el = $('toast');
  el.hidden = true;
  el.textContent = '';
  const box = $('hint-box');
  box.hidden = true;
  box.className = 'toast hint below';
  box.innerHTML = '';
  box.style.minHeight = '';
  hintMinH = 0;
}
function dismissToast() {
  const el = $('toast');
  const box = $('hint-box');
  const toastOpen = !el.hidden;
  const hintOpen = !box.hidden && !box.classList.contains('ghost');
  if (!toastOpen && !hintOpen && !(state.hint && state.hint.visible)) return;
  clearTimeout(toastTimer);
  el.hidden = true;
  retireHintBox();
  if (state.hint && state.hint.visible) {
    state.hint.visible = false;
    board.render(state.marks, analyse());
  }
}

function toast(msg, ms = 3200) {
  clearTimeout(toastTimer);
  const el = $('toast');
  el.className = 'toast';
  el.textContent = msg;
  el.hidden = false;
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

// Tapping/clicking anywhere outside Hint / inline toggle buttons dismisses an open toast/hint,
// while mobile touch-scrolling, pinch-zooming, and drag-selections keep it open
bindDismissOnTap(document, window, {
  exemptSelector: '#hint-btn, .hint-toggle',
  onDismiss: dismissToast,
});

function checkSoFar() {
  if (!state.P) return;
  flushAuto();
  dismissToast();
  if (state.solved) { toast('Solved!'); return; }
  if (!state.P.solution) { toast('No stored solution to check against.'); return; }
  toast(formatCheckResult(checkMarksAgainstSolution(state.P, state.marks)));
}

const showHint = (meta, text, extraLine, usedRoles, faceLabels = null, clueLabel = null, lineLegend = null, toggleButton = null, checker = false, annotations = null, applyButton = null) => {
  clearTimeout(toastTimer);
  $('toast').hidden = true;
  const box = $('hint-box');
  if (hintMinH) box.style.minHeight = `${hintMinH}px`;
  showHintToast({
    el: box,
    clearTimer: () => clearTimeout(toastTimer),
    meta,
    text,
    extraLine,
    usedRoles,
    P: state.P,
    faceLabels,
    clueLabel,
    hasChain: Boolean(lineLegend && (lineLegend === true || lineLegend.chain)),
    lineLegend: typeof lineLegend === 'object' ? lineLegend : null,
    toggleButton,
    applyButton,
    checker,
    annotations,
  });
  const h = box.offsetHeight;
  if (h > hintMinH) {
    hintMinH = h;
    box.style.minHeight = `${hintMinH}px`;
  }
};

const hintRunner = makeHintRunner({
  createWorker: () => new Worker(new URL('./hintworker.js', import.meta.url), { type: 'module' }),
  runHere: async (task) => (await import('./hintstep.js')).computeHint(state.P, task.marks),
});
let hintThinkTimer = 0;
function cancelHint() {
  clearTimeout(hintThinkTimer);
  hintThinkTimer = 0;
  hintRunner.cancel();
}

const workerPuzzleKey = (P) => `${puzzleHash(P)}:${P.rows}x${P.cols}`;

let hintWarmEnabled = false;

function scheduleHintWarm(targetP) {
  if (!hintWarmEnabled || !targetP || state.solved) return;
  const go = () => {
    if (state.P !== targetP || state.solved || hintRunner.busy) return;
    hintRunner.warm({
      key: workerPuzzleKey(targetP),
      puzzle: serializePuzzleForWorker(targetP),
    });
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 600 });
  else setTimeout(go, 150);
}

function applyHintMove(item) {
  if (!state.P || !item || !item.targets || state.solved || board.gesture) return false;
  flushAuto();
  const before = snapshot();
  const { lastCell } = applyHintTargets(state.P, state.marks, item.targets);
  if (lastCell >= 0) state.lastCell = lastCell;
  reconcileAuto(state.P, state.marks);
  if (sameMarks(before, state.marks)) {
    refresh();
    return false;
  }
  state.undo.push(before);
  state.redo = [];
  save();
  refresh();
  return true;
}

function applyHintResult(h) {
  if (h.kind === 'wrong') {
    board.render(state.marks, analyse(), { wrongEdges: h.wrongEdges, wrongClues: h.wrongClues, wrongFaces: h.wrongFaces });
    const msg = h.fromShade
      ? 'Auto-X crossed out a required segment because of a conflicting Inside/Outside shade (highlighted in red). Fix or undo your shaded squares first.'
      : h.fromFaceOnly
        ? `${h.total} shaded square${h.total === 1 ? '' : 's'} (highlighted in red) disagree${h.total === 1 ? 's' : ''} with the solution. Fix or undo ${h.total === 1 ? 'it' : 'them'} first.`
        : h.contradiction
          ? 'The current marks lead to a contradiction. Fix or undo a recent move first.'
          : `${h.total} mark${h.total === 1 ? '' : 's'} (highlighted in red) disagree${h.total === 1 ? 's' : ''} with the solution. Fix or undo ${h.total === 1 ? 'it' : 'them'} first.`;
    showHint('Mistake found', msg, null, []);
    return;
  }

  if (h.kind === 'stuck') {
    board.render(state.marks, analyse(), { undecided: h.undecided });
    showHint(
      'Solver stuck',
      'None of the hint rules can find a next step here (tinted cells still have undecided edges).',
      null,
      [],
    );
    return;
  }

  renderActiveHint({
    P: state.P, marks: state.marks, hint: h, analyse, board, showToast: showHint, onApply: applyHintMove,
  });
}

function hint(opts = {}) {
  if (!state.P) return;
  flushAuto();
  if (state.solved) { toast('Already solved!'); return; }
  hintWarmEnabled = true;

  const full = !settings.incrementalHints;
  if (state.hint) {
    state.hint = advanceHint(state.hint, null, { full, ...opts });
    applyHintResult(state.hint);
    return;
  }
  if (hintRunner.busy) return;

  const targetP = state.P;
  const task = {
    key: workerPuzzleKey(targetP),
    puzzle: serializePuzzleForWorker(targetP),
    marks: cloneMarksForWorker(state.marks),
  };
  let settled = false;
  clearTimeout(hintThinkTimer);
  hintThinkTimer = setTimeout(() => {
    hintThinkTimer = 0;
    if (!settled && hintRunner.busy && state.P === targetP && !state.solved) toast('Thinking…');
  }, 80);
  hintRunner.run(task, (err, res) => {
    settled = true;
    clearTimeout(hintThinkTimer);
    hintThinkTimer = 0;
    if (state.P !== targetP || state.solved) return;
    if (err || !res) {
      toast('Hint failed — try again.');
      return;
    }
    state.hint = advanceHint(null, () => res, { full, ...opts });
    applyHintResult(state.hint);
  });
}

// ------------------------------------------------------------ books & navigation

async function fetchBook(entry) {
  if (entry.puzzles) return entry.puzzles;
  if (state.loaded.has(entry.id)) return state.loaded.get(entry.id);
  const res = await fetch(entry.file);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  const raw = parseCsv(text);
  if (!raw.length) throw new Error('empty book');
  state.loaded.set(entry.id, raw);
  return raw;
}

function usesSquareDims(P) {
  return Boolean(
    (P.hasSlither || P.hasCorral)
    && !P.clueCells.length && !P.fullBoard && !P.hasVoids
    && !P.hasMidloop && !P.hasCastle && !P.hasGeradeweg && !P.hasShingoki && !P.hasBalance
    && !P.hasMyopia && !P.hasInout && !P.hasBlockSlither && !P.hasRegions,
  );
}

function showInfo() {
  const P = state.P;
  const full = P.fullBoard ? ' · Simple Loop' : '';
  const tier = P.tier ? ` · ${P.tier}` : '';
  const extra = beyondHints(P) ? ' (beyond hints)' : '';
  const w = usesSquareDims(P) ? P.cols - 1 : P.cols;
  const h = usesSquareDims(P) ? P.rows - 1 : P.rows;
  const info = $('puz-info');
  info.textContent = `${P.name} · ${w}×${h}${full}${tier}${extra}`;
  info.title = P.tier && TIER_INFO[P.tier] ? `${P.tier}: ${TIER_INFO[P.tier].blurb}` : '';
}

function openPuzzle(idx) {
  const book = state.book;
  if (!book || !book.puzzles.length) return;
  if (board.gesture) board.cancel();
  flushAuto();
  sessionHistory.stash(state.baseP, state.rotP, state.rotated, state.undo, state.redo);
  idx = Math.max(0, Math.min(Math.trunc(idx) || 0, book.puzzles.length - 1));
  state.idx = idx;
  const raw = book.puzzles[idx];
  const baseP = raw.N ? raw : compile(raw);
  book.puzzles[idx] = baseP;
  state.baseP = baseP;
  state.rotP = baseP.rows !== baseP.cols ? rotatePuzzleCW(baseP) : null;

  $('turn-btn').hidden = baseP.rows === baseP.cols;
  $('share-btn').hidden = false;
  $('custom-actions').hidden = book.id !== CUSTOM_BOOK_ID;
  $('puz-num').value = idx + 1;
  $('puz-num').max = book.puzzles.length;
  $('puz-total').textContent = book.puzzles.length;
  $('prev-puz').disabled = idx === 0;
  $('next-puz').disabled = idx === book.puzzles.length - 1;

  dropToast();
  const { availW, availH } = viewportSpace();
  const layout = chooseLayout(baseP.rows, baseP.cols, availW, availH, state.rotOverride);
  state.rotated = layout.rotated;
  state.P = state.rotated ? state.rotP : baseP;
  const canonMarks = load(baseP);
  lastSaveRaw = store.get(saveKey(baseP));
  state.marks = state.rotated ? rotateMarksCW(baseP, state.rotP, canonMarks) : canonMarks;
  const restored = sessionHistory.restore(baseP, state.rotP, state.rotated);
  state.undo = restored.undo;
  state.redo = restored.redo;
  state.hint = null;
  cancelHint();
  state.lastCell = -1;
  state.solved = isSolved(state.P, state.marks.edges);

  board.setPuzzle(state.P);
  applyBoardSize(layout.px);
  showInfo();
  refresh();
  const h = puzzleHash(baseP);
  store.set(KEY_LAST, JSON.stringify({ book: book.id, idx, h }));
  writeBookIdx(book.id, idx, h);
  scheduleHintWarm(state.P);
}

const readBookIndices = () => readJsonObject(store, KEY_BOOK_IDX);

function savedBookPos(bookId) {
  return parseBookPos(readBookIndices()[bookId]);
}

function writeBookIdx(bookId, idx, h = '') {
  const map = readBookIndices();
  map[bookId] = h ? { idx, h } : idx;
  store.set(KEY_BOOK_IDX, JSON.stringify(map));
}

let openBookSeq = 0;
async function openBook(bookId, pos = 0, { fromShare = false } = {}) {
  const entry = state.books.find((b) => b.id === bookId);
  if (!entry) return;
  const seq = ++openBookSeq;
  let raw;
  try {
    raw = await fetchBook(entry);
  } catch {
    if (seq === openBookSeq) {
      toast(navigator.onLine === false
        ? `You're offline — "${entry.name}" isn't saved for offline play.`
        : `Could not load "${entry.name}".`);
    }
    return;
  }
  if (seq !== openBookSeq) return;
  if (!entry.id.startsWith('file:')) prevRegularBookId = entry.id;
  state.book = { id: entry.id, name: entry.name, v: entry.v || '', puzzles: raw };
  state.rotOverride = null;
  progress.recordBookSolved(state.book);
  syncBookButton();
  const resolved = resolveBookPosition(raw, pos);
  openPuzzle(resolved.idx);
  if (fromShare && resolved.hashMissing) {
    toast('That linked puzzle was replaced in a book update — opened the puzzle in its spot instead.');
  }
}

const CUSTOM_BOOK_ID = 'file:custom-builder';
const CUSTOM_BOOK_NAME = 'Custom Builder';
const CUSTOM_BOOK_GROUP = 'Puzzle Builder';
const CUSTOM_BOOK_KEY = KEY_CUSTOM_BOOK;
const MAX_CUSTOM_PUZZLES = 80;
let defaultBookId = null;
let prevRegularBookId = null;

function fallbackBookId() {
  if (prevRegularBookId && state.books.some((b) => b.id === prevRegularBookId)) return prevRegularBookId;
  if (defaultBookId && state.books.some((b) => b.id === defaultBookId)) return defaultBookId;
  const reg = state.books.find((b) => !b.id.startsWith('file:'));
  return reg ? reg.id : (state.books[0]?.id || null);
}

async function restoreFileBook() {
  try {
    const f = await restoreFileBookFrom(store);
    const puzzles = f && parseCsv(f.text);
    if (puzzles && puzzles.length) state.books.push({ id: `file:${f.name}`, name: f.name, puzzles, count: puzzles.length });
  } catch { /* ignore */ }
  try {
    const raw = store.get(CUSTOM_BOOK_KEY);
    const puzzles = raw && parseCsv(raw);
    if (puzzles && puzzles.length) {
      state.books.push({ id: CUSTOM_BOOK_ID, name: CUSTOM_BOOK_NAME, group: CUSTOM_BOOK_GROUP, puzzles, count: puzzles.length });
    }
  } catch { /* ignore */ }
}

function appendCustomPuzzle(res) {
  const parsed = parseCsv(res.csv);
  if (!parsed.length) return Promise.resolve();
  const compiled = compile(parsed[0]);
  let entry = state.books.find((b) => b.id === CUSTOM_BOOK_ID);
  if (!entry) {
    entry = { id: CUSTOM_BOOK_ID, name: CUSTOM_BOOK_NAME, group: CUSTOM_BOOK_GROUP, puzzles: [], count: 0 };
    state.books.push(entry);
  }
  const list = entry.puzzles.slice();
  list.push(compiled);
  while (list.length > MAX_CUSTOM_PUZZLES) list.shift();
  entry.puzzles = list;
  entry.count = list.length;
  if (!persistProgress(CUSTOM_BOOK_KEY, toCsv(list))) {
    toast('Saved custom puzzle for this session only (browser storage is full).');
  }
  return openBook(CUSTOM_BOOK_ID, list.length - 1);
}

async function deleteCurrentCustomPuzzle() {
  if (!state.book || state.book.id !== CUSTOM_BOOK_ID) return;
  const entry = state.books.find((b) => b.id === CUSTOM_BOOK_ID);
  if (!entry || !entry.puzzles.length) return;
  const list = entry.puzzles.slice();
  const delIdx = state.idx;
  list.splice(delIdx, 1);
  if (!list.length) {
    store.del(CUSTOM_BOOK_KEY);
    state.books = state.books.filter((b) => b.id !== CUSTOM_BOOK_ID);
    const nextId = fallbackBookId();
    if (nextId) await openBook(nextId, savedBookPos(nextId));
    toast('Deleted last custom puzzle.');
    return;
  }
  entry.puzzles = list;
  entry.count = list.length;
  persistProgress(CUSTOM_BOOK_KEY, toCsv(list));
  await openBook(CUSTOM_BOOK_ID, Math.min(delIdx, list.length - 1));
  toast('Deleted puzzle.');
}

async function removeFileBook(b) {
  if (!b || !b.id.startsWith('file:')) return;
  const wasCurrent = Boolean(state.book && state.book.id === b.id);
  if (b.id === CUSTOM_BOOK_ID) {
    store.del(CUSTOM_BOOK_KEY);
  } else {
    await clearFileBookIn(store);
  }
  state.books = state.books.filter((x) => x.id !== b.id);
  if (wasCurrent) {
    const nextId = fallbackBookId();
    if (nextId) await openBook(nextId, savedBookPos(nextId));
  }
  renderBookPicker([]);
  toast(b.id === CUSTOM_BOOK_ID ? 'Cleared Custom Builder.' : `Removed "${b.name}".`);
}

function openSharedCustomPuzzle(compiled) {
  const targetHash = puzzleHash(compiled);
  let entry = state.books.find((b) => b.id === CUSTOM_BOOK_ID);
  if (entry) {
    const existingIdx = entry.puzzles.findIndex((p) => puzzleHash(p) === targetHash);
    if (existingIdx >= 0) return openBook(CUSTOM_BOOK_ID, existingIdx);
  } else {
    entry = { id: CUSTOM_BOOK_ID, name: CUSTOM_BOOK_NAME, group: CUSTOM_BOOK_GROUP, puzzles: [], count: 0 };
    state.books.push(entry);
  }
  const list = entry.puzzles.slice();
  list.push(compiled);
  while (list.length > MAX_CUSTOM_PUZZLES) list.shift();
  entry.puzzles = list;
  entry.count = list.length;
  if (!persistProgress(CUSTOM_BOOK_KEY, toCsv(list))) {
    toast('Loaded shared custom puzzle for this session only (browser storage is full).');
  }
  return openBook(CUSTOM_BOOK_ID, list.length - 1);
}

async function init() {
  let manifest = { books: [], groups: [] };
  try { manifest = await (await fetch('data/manifest.json')).json(); } catch { /* ignore */ }
  state.books = manifest.books || [];
  state.groups = manifest.groups || [];
  defaultBookId = manifest.default || state.books[0]?.id || null;
  await restoreFileBook();
  syncBookButton();
  offlineUI.syncUI();
  if (!state.books.length) { $('puz-info').textContent = 'No puzzle books found.'; return; }

  const params = new URLSearchParams(location.search);
  const reqCustom = params.get('p');
  const reqBook = params.get('book');
  const reqHash = params.get('h') || '';
  // Strip one-shot deep-link query params so bookmarks and URL autocomplete always resume `loops_last`
  if (params.has('book') || params.has('puzzle') || params.has('h') || params.has('p')) {
    const url = new URL(location.href);
    url.searchParams.delete('book');
    url.searchParams.delete('puzzle');
    url.searchParams.delete('h');
    url.searchParams.delete('p');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  }
  if (reqCustom) {
    const sharedP = decodeSharedPuzzle(reqCustom);
    if (sharedP) {
      await openSharedCustomPuzzle(sharedP);
      offlineUI.queueBackgroundSync();
      return;
    }
  }

  const parsedLast = readJsonObject(store, KEY_LAST);
  const last = typeof parsedLast.book === 'string' && Number.isInteger(parsedLast.idx) ? parsedLast : null;
  let bookId = reqBook || (last && last.book) || manifest.default || state.books[0].id;
  const known = state.books.some((b) => b.id === bookId);
  if (!known) bookId = manifest.default || state.books[0].id;
  const hasUrlPos = known && (params.has('puzzle') || Boolean(reqHash));
  const pos = !known ? savedBookPos(bookId)
    : hasUrlPos ? { idx: params.has('puzzle') ? Math.max(0, (+params.get('puzzle') || 1) - 1) : 0, h: reqHash }
    : (last && last.book === bookId ? parseBookPos(last) : savedBookPos(bookId));
  await openBook(bookId, pos, { fromShare: Boolean(known && reqHash) });
  if (reqCustom) toast('That shared puzzle link is invalid or incomplete — opened your last book instead.');
  else if (reqBook && !known) toast(`Book "${reqBook}" wasn't found — opened the default book instead.`);
  offlineUI.queueBackgroundSync();
}

// ------------------------------------------------------------ UI wiring & modals

const step = (d) => { if (!state.book) return; const j = state.idx + d; if (j >= 0 && j < state.book.puzzles.length) openPuzzle(j); };
$('prev-puz').addEventListener('click', () => step(-1));
$('next-puz').addEventListener('click', () => step(1));
$('puz-num').addEventListener('change', (e) => { if (state.book) openPuzzle((+e.target.value || 1) - 1); });
$('undo-btn').addEventListener('click', undo);
$('redo-btn').addEventListener('click', redo);
$('reset-btn').addEventListener('click', reset);
$('turn-btn').addEventListener('click', toggleTurn);
$('check-btn').addEventListener('click', checkSoFar);
$('hint-btn').addEventListener('click', () => hint());

async function shareCurrentPuzzle() {
  if (!state.book || !state.baseP) return;
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  let title;
  if (state.book.id.startsWith('file:')) {
    const token = encodeSharedPuzzle(state.baseP);
    if (!token) {
      toast('This puzzle is too large to share as a link.');
      return;
    }
    url.searchParams.set('p', token);
    title = `${state.baseP.name || 'Custom puzzle'} · Loops`;
  } else {
    url.searchParams.set('book', state.book.id);
    url.searchParams.set('puzzle', String(state.idx + 1));
    url.searchParams.set('h', puzzleHash(state.baseP));
    title = `${state.book.name} #${state.idx + 1} · Loops`;
  }
  const shareUrl = url.toString();
  const isTouch = navigator.maxTouchPoints > 0 || !!window.matchMedia?.('(pointer: coarse)').matches;
  if (isTouch && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, url: shareUrl });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(shareUrl);
      toast('Puzzle link copied!');
      return;
    }
  } catch { /* fall through */ }
  const ta = document.createElement('textarea');
  ta.value = shareUrl;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  if (ok) toast('Puzzle link copied!');
  else window.prompt('Copy puzzle link:', shareUrl);
}
$('share-btn').addEventListener('click', shareCurrentPuzzle);

const modalManager = createModalManager($('game-container'), $);

// ---- Browse grid
function renderBrowse() {
  if (!state.book) return;
  renderBrowseDom({
    book: state.book,
    currentIdx: state.idx,
    solved: progress.solvedSet(),
    hasSave: progress.hasSave,
    grid: $('browse-grid'),
    summary: $('browse-summary'),
    jumps: $('browse-jumps'),
    onPick: (i) => { browseModal.close(); openPuzzle(i); },
  });
}

const browseModal = modalManager.setupModal('browse-modal', 'browse-btn', renderBrowse);

// ---- Puzzle Builder (lazy-loaded on first use so startup skips the 22 generator modules)
const genRunner = makeGenRunner({
  createWorker: () => new Worker(new URL('./genworker.js', import.meta.url), { type: 'module' }),
  runHere: async (task, onProgress) => {
    const { runGenTask } = await import('./genworker.js');
    return runGenTask(task, onProgress);
  },
});
let builderUI = null;
let builderUIPromise = null;
const builderModal = modalManager.setupModal(
  'builder-modal',
  null,
  () => builderUI?.render(),
  'book-btn',
  () => builderUI?.cancel(),
);
const ensureBuilderUI = () => {
  if (builderUI) return Promise.resolve(builderUI);
  if (!builderUIPromise) {
    builderUIPromise = import('./builder_ui.js').then(({ wireBuilderUI }) => {
      builderUI = wireBuilderUI({
        bodyEl: $('builder-body'),
        footerEl: $('builder-footer'),
        modal: builderModal,
        store,
        runner: genRunner,
        onPuzzleReady: (res) => {
          appendCustomPuzzle(res).then(() => {
            toast(`Built ${res.tier || 'custom'} puzzle in ${(res.elapsedMs / 1000).toFixed(1)}s`, 2400);
          });
        },
        onQuickStateChange: (busy) => {
          const btn = $('custom-another-btn');
          btn.textContent = busy ? 'Cancel…' : '+ Another';
          btn.classList.toggle('busy', busy);
        },
      });
      return builderUI;
    }).catch((err) => {
      builderUIPromise = null;
      throw err;
    });
  }
  return builderUIPromise;
};
const openBuilder = () => ensureBuilderUI()
  .then((ui) => ui.open())
  .catch(() => toast('Could not load Puzzle Builder.'));
$('custom-recipe-btn').addEventListener('click', openBuilder);
$('custom-another-btn').addEventListener('click', () => {
  if (genRunner.busy) builderUI?.cancel();
  else ensureBuilderUI().then((ui) => ui.generateQuick()).catch(() => toast('Could not load Puzzle Builder.'));
});
$('custom-delete-btn').addEventListener('click', () => { deleteCurrentCustomPuzzle(); });
$('browse-jump-btn').addEventListener('click', () => {
  const solved = progress.solvedSet();
  const next = state.book && state.book.puzzles.findIndex((P) => !isPuzzleSolved(P, solved));
  browseModal.close();
  if (next >= 0) openPuzzle(next); else toast('You have solved every puzzle in this book!');
});
$('browse-random-btn').addEventListener('click', () => {
  if (!state.book || !state.book.puzzles.length) return;
  const { idx, allSolved } = pickRandomPuzzleIndex(state.book.puzzles, progress.solvedSet(), state.idx);
  browseModal.close();
  if (idx >= 0) {
    openPuzzle(idx);
    if (allSolved) toast('All puzzles solved here — opened a random one!');
  }
});

// ---- Book picker
function syncBookButton() {
  const btn = $('book-btn');
  btn.textContent = '';
  const name = document.createElement('span');
  name.className = 'book-btn-name';
  const entry = state.books.find((b) => state.book && b.id === state.book.id);
  name.textContent = entry ? entry.name : 'Choose a book';
  btn.setAttribute('aria-label', entry ? `Book: ${entry.name}. Choose a book` : 'Choose a book');
  btn.append(name);
}

const currentBookVersions = () => {
  const map = {};
  for (const b of state.books) {
    if (b && b.id && typeof b.v === 'string' && b.v) map[b.id] = b.v;
  }
  return map;
};

async function openRandomPuzzleFrom(scopeBooks) {
  const chosen = pickRandomBook(scopeBooks, progress.bookSolvedMap(currentBookVersions()));
  if (!chosen) return;
  bookModal.close();
  let raw;
  try {
    raw = await fetchBook(chosen);
  } catch {
    toast(navigator.onLine === false
      ? `You're offline — "${chosen.name}" isn't saved for offline play.`
      : `Could not load "${chosen.name}".`);
    return;
  }
  const curIdx = state.book && state.book.id === chosen.id ? state.idx : -1;
  const { idx, allSolved } = pickRandomPuzzleIndex(raw, progress.solvedSet(), curIdx);
  if (idx < 0) return;
  await openBook(chosen.id, idx);
  if (allSolved) toast(`All puzzles solved in "${chosen.name}" — opened a random one!`);
}

function renderBookPicker(path = []) {
  const body = $('bp-body');
  renderBookPickerDom({
    body,
    groups: state.groups,
    books: state.books,
    path,
    solvedCounts: progress.bookSolvedMap(currentBookVersions()),
    currentBookId: state.book ? state.book.id : null,
    onPick: (b) => {
      bookModal.close();
      if (!state.book || b.id !== state.book.id) openBook(b.id, savedBookPos(b.id));
    },
    onNavigate: (nextPath) => {
      renderBookPicker(nextPath);
      const box = body.closest('.modal-box');
      if (box) box.scrollTop = 0;
      body.querySelector('.bp-back, .bp-card, .bp-book')?.focus();
    },
    onOpenBuilder: () => {
      bookModal.close();
      openBuilder();
    },
    onRemoveBook: (b) => { removeFileBook(b); },
    onRandom: (scopeBooks) => { openRandomPuzzleFrom(scopeBooks); },
  });
}
const bookModal = modalManager.setupModal('book-modal', 'book-btn', () => renderBookPicker([]));

// ---- Offline play UI
const offlineUI = createOfflineUI({
  toggle: $('setting-offline'),
  desc: $('offline-desc'),
  actions: $('offline-actions'),
  refreshBtn: $('offline-refresh-btn'),
  getBooks: () => state.books,
  setManifest: (manifest) => {
    const customBooks = state.books.filter((b) => !b.file);
    state.books = [...manifest.books, ...customBooks];
    if (Array.isArray(manifest.groups)) state.groups = manifest.groups;
    for (const key of [...state.loaded.keys()]) {
      if (state.books.some((b) => b.id === key && b.file)) state.loaded.delete(key);
    }
  },
  toast,
});

// ---- Cloud sync & account UI
const authBtn = $('auth-btn');
const authDesc = $('auth-desc');
const accountModal = $('account-modal');
const accountName = $('account-name');
let answerAccountPrompt = null;
const answerAccount = (choice) => {
  if (!answerAccountPrompt) return;
  const resolve = answerAccountPrompt;
  answerAccountPrompt = null;
  accountModal.classList.add('modal-hidden');
  accountModal.setAttribute('aria-hidden', 'true');
  accountModal.setAttribute('inert', '');
  accountModalHandle.markClosed();
  resolve(choice);
};
const accountModalHandle = modalManager.registerModal(accountModal, () => answerAccount('cancel'));
accountModal.querySelectorAll('[data-choice]').forEach((btn) => {
  btn.addEventListener('click', () => answerAccount(btn.dataset.choice));
});
accountModal.addEventListener('click', (e) => {
  if (e.target === accountModal) answerAccount('cancel');
});

const recomputeLoadedBookCounts = () => {
  const byId = new Map(state.books.map((b) => [b.id, b]));
  for (const [id, puzzles] of state.loaded.entries()) {
    progress.recordBookSolved({ id, v: byId.get(id)?.v || '', puzzles });
  }
  if (state.book) progress.recordBookSolved(state.book);
};

  let authLoading = false;
  const syncAuthUi = (available = Boolean(cloudSync?.isAvailable())) => {
    const u = cloudSync?.getUser?.();
    const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    const canSignIn = Boolean(u) || available || online;
    if (authBtn) {
      authBtn.disabled = authLoading || !canSignIn;
      authBtn.textContent = authLoading ? 'Signing in…' : (u ? 'Sign out' : 'Sign in');
    }
    if (authDesc) {
      authDesc.textContent = u
        ? `Signed in as ${u.email || u.displayName || 'your account'} — solved puzzles sync across devices.`
        : (canSignIn
          ? 'Sign in with Google to back up and sync solved puzzles across devices.'
          : 'Cloud sync is unavailable offline.');
    }
  };

  async function ensureCloudSdk() {
    if (cloudSync.isAvailable()) return true;
    try {
      const ok = await loadFirebaseSdk();
      if (ok) return cloudSync.connectSdk();
    } catch { /* fall through */ }
    syncAuthUi(false);
    return false;
  }

  cloudSync = createCloudSync({
    store,
    persistProgress,
    getBookVersions: currentBookVersions,
    onAuthChange: () => {
      answerAccount('cancel');
      syncAuthUi(Boolean(cloudSync?.isAvailable()));
    },
    onSdkReady: (ready) => syncAuthUi(ready),
  onCloudDataLoaded: () => {
    recomputeLoadedBookCounts();
    if (state.P && !state.solved && progress.solvedSet().has(puzzleHash(state.baseP))
      && !progress.hasSave(state.baseP) && isPristineMarks(state.marks, state.P)) {
      const canonMarks = load(state.baseP);
      state.marks = state.rotated ? rotateMarksCW(state.baseP, state.rotP, canonMarks) : canonMarks;
      state.solved = isSolved(state.P, state.marks.edges);
      refresh();
    }
    if (browseModal?.isOpen?.()) renderBrowse();
    if (bookModal?.isOpen?.()) renderBookPicker([]);
  },
  onDataReplaced: () => {
    autoGrace.cancel();
    sessionHistory.clear();
    state.undo = [];
    state.redo = [];
    recomputeLoadedBookCounts();
    if (state.P) openPuzzle(state.idx);
    if (browseModal?.isOpen?.()) renderBrowse();
    if (bookModal?.isOpen?.()) renderBookPicker([]);
  },
  onAccountMismatch: (user) => new Promise((resolve) => {
    accountName.textContent = user.email || user.displayName || 'this account';
    answerAccountPrompt = resolve;
    accountModal.classList.remove('modal-hidden');
    accountModal.setAttribute('aria-hidden', 'false');
    accountModal.removeAttribute('inert');
    accountModalHandle.markOpen();
    accountModal.querySelector('[data-choice]')?.focus();
  }),
  onSwitchFailed: () => toast("Couldn't switch accounts: browser storage is full. You've been signed out."),
});
cloudSync._connectIfReady();

if (authBtn) {
  syncAuthUi(cloudSync.isAvailable());
  window.addEventListener('online', () => syncAuthUi(cloudSync.isAvailable()));
  window.addEventListener('offline', () => syncAuthUi(cloudSync.isAvailable()));
  authBtn.addEventListener('click', async () => {
    if (cloudSync.getUser()) {
      cloudSync.signOut();
      return;
    }
    if (!cloudSync.isAvailable()) {
      authLoading = true;
      syncAuthUi(false);
      const ready = await ensureCloudSdk();
      authLoading = false;
      syncAuthUi(ready);
      if (!ready) {
        toast('Could not load Google sign-in right now.');
        return;
      }
    }
    const res = await cloudSync.signIn();
    if (res === 'popup-blocked') {
      toast('Sign-in is ready — click Sign in again to open Google sign-in.');
    }
  });
}

// ---- Settings, palettes, help, backup, print
const clearBtn = $('clear-saves-btn');
const disarmClear = () => { clearBtn.classList.remove('danger-btn--confirm'); clearBtn.textContent = 'Clear saves'; };
const settingsModal = modalManager.setupModal('settings-modal', 'settings-btn', () => {
  syncThemeControls();
  disarmClear();
  offlineUI.syncUI();
});

function renderHelpModal() {
  const model = buildHelpModel(state.P);

  const intro = $('help-intro');
  if (intro) intro.innerHTML = model.introHtml;

  for (const [cardId, visible] of Object.entries(model.cards)) {
    $(cardId).hidden = !visible;
  }

  if (model.fullCard) {
    $('help-full-title').textContent = model.fullCard.title;
    $('help-full-desc').innerHTML = model.fullCard.descHtml;
    $('help-full-ok').textContent = model.fullCard.okText;
    const fullSvg = $('help-card-full').querySelector('svg');
    if (fullSvg) {
      fullSvg.querySelector('.hr-given')?.toggleAttribute('hidden', !model.fullCard.showGiven);
      fullSvg.querySelector('.hr-wall')?.toggleAttribute('hidden', !model.fullCard.showWall);
    }
  }

  if (model.corralCard) {
    $('help-corral-title').textContent = model.corralCard.title;
    $('help-corral-desc').innerHTML = model.corralCard.descHtml;
    $('help-corral-fig-in').hidden = !model.corralCard.showIn;
    $('help-corral-fig-bad').hidden = !model.corralCard.showIn;
    $('help-corral-fig-out').hidden = !model.corralCard.showOut;
    $('help-corral-fig-gray').hidden = !model.corralCard.showGray;
  }

  for (const [ctrlId, visible] of Object.entries(model.controls)) {
    $(ctrlId).hidden = !visible;
  }

  const link = $('help-guide-link');
  if (link) link.setAttribute('href', model.guideHref);
}
const helpModal = modalManager.setupModal('help-modal', 'help-btn', renderHelpModal);
// Don't auto-open help or changelog if deep-linking directly to a puzzle (e.g. from docs/how_to_solve.md or shared links)
const isFirstVisit = !store.get(KEY_SEEN_HELP);
const initParams = new URLSearchParams(location.search);
const isDeepLink = initParams.has('book') || initParams.has('p');
if (isFirstVisit && !isDeepLink) {
  store.set(KEY_SEEN_HELP, '1');
  helpModal.open();
}
wireChangelogModal({ modalManager, helpModal, store, isFirstVisit, isDeepLink });

const osDarkMedia = window.matchMedia?.('(prefers-color-scheme: dark)') || null;

function currentThemeMode() {
  const saved = store.get(KEY_DARK);
  return saved === '1' ? 'dark' : saved === '0' ? 'light' : 'system';
}

function syncThemeControls() {
  const mode = currentThemeMode();
  for (const btn of $('setting-theme').querySelectorAll('[data-theme-mode]')) {
    btn.setAttribute('aria-checked', String(btn.dataset.themeMode === mode));
  }
}

function applyTheme(dark) {
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#1a1a1a' : '#1976d2');
  board.setOptions(paletteOptions());
  renderPaletteUI();
  syncThemeControls();
}

$('setting-theme').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-theme-mode]');
  if (!btn) return;
  const mode = btn.dataset.themeMode;
  if (mode === 'system') {
    store.del(KEY_DARK);
    applyTheme(Boolean(osDarkMedia?.matches));
  } else {
    store.set(KEY_DARK, mode === 'dark' ? '1' : '0');
    applyTheme(mode === 'dark');
  }
});

osDarkMedia?.addEventListener('change', (e) => {
  if (store.get(KEY_DARK) === null) applyTheme(e.matches);
});

$('setting-color-lines').checked = settings.colorLines;
$('setting-color-lines').addEventListener('change', (e) => {
  settings.colorLines = e.target.checked;
  store.set(KEY_COLOR_LINES, settings.colorLines ? '1' : '0');
  board.setOptions({ colorLines: settings.colorLines });
  renderPaletteUI();
});

function resyncAutoMarks({ renderOnNoChange = false } = {}) {
  if (!state.P) return;
  const syncOne = (m) => {
    reconcileAutoGray(state.P, m);
    const preShade = reconcileAutoX(state.P, m, settings.autoX, { useShade: settings.autoShade });
    const solvedNow = isSolved(state.P, m.edges);
    if (settings.autoX && solvedNow) xSolvedEdges(state.P, m);
    if (settings.autoShade) {
      reconcileAutoShade(state.P, m, true, preShade);
      if (solvedNow) paintSolvedFaces(state.P, m);
    } else {
      applyAutoShade(state.P, m, false);
    }
  };
  const before = snapshot();
  syncOne(state.marks);
  for (const m of [...state.undo, ...state.redo]) syncOne(m);
  if (!sameMarks(before, state.marks)) { save(); refresh(); }
  else if (renderOnNoChange) board.render(state.marks, analyse());
}

$('setting-auto-x').checked = settings.autoX;
$('setting-auto-x').addEventListener('change', (e) => {
  autoGrace.cancel();
  settings.autoX = e.target.checked;
  store.set(KEY_AUTO_X, settings.autoX ? '1' : '0');
  resyncAutoMarks({ renderOnNoChange: true });
});

$('setting-auto-shade').checked = settings.autoShade;
$('setting-auto-shade').addEventListener('change', (e) => {
  autoGrace.cancel();
  settings.autoShade = e.target.checked;
  store.set(KEY_AUTO_SHADE, settings.autoShade ? '1' : '0');
  resyncAutoMarks({ renderOnNoChange: true });
});

$('setting-incremental-hints').checked = settings.incrementalHints;
$('setting-incremental-hints').addEventListener('change', (e) => {
  settings.incrementalHints = e.target.checked;
  store.set(KEY_INCREMENTAL_HINTS, settings.incrementalHints ? '1' : '0');
});

const renderPaletteUI = wirePaletteUI({ $, settings, store, pathColors, board, paletteOptions });

clearBtn.addEventListener('click', () => {
  if (!clearBtn.classList.contains('danger-btn--confirm')) {
    clearBtn.classList.add('danger-btn--confirm');
    clearBtn.textContent = 'Are you sure?';
    return;
  }
  autoGrace.cancel();
  cloudSync.clearAllAndSync();
  sessionHistory.clear();
  state.undo = [];
  state.redo = [];
  disarmClear();
  if (state.P) openPuzzle(state.idx);
  toast('Saved progress cleared.');
});

wireBackupButtons({
  exportBtn: $('export-progress-btn'),
  importBtn: $('import-progress-btn'),
  fileInput: $('progress-file'),
  store,
  getBookVersions: currentBookVersions,
  onFull: onStorageFull,
  onImported: () => {
    autoGrace.cancel();
    recomputeLoadedBookCounts();
    sessionHistory.clear();
    state.undo = [];
    state.redo = [];
    if (state.P) openPuzzle(state.idx);
    cloudSync.syncNow();
  },
  toast,
});

$('csv-btn').addEventListener('click', () => $('csv-file').click());
$('csv-file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  let text;
  try {
    text = await f.text();
  } catch {
    toast('Could not read that CSV file.');
    return;
  }
  const { puzzles, errors } = parseCsvPartial(text);
  if (!puzzles.length) {
    toast(errors.length
      ? `Could not import CSV: row ${errors[0].line}: ${errors[0].message}`
      : 'No puzzles found in that file.');
    return;
  }
  const savedText = errors.length ? toCsv(puzzles) : text;
  const remembered = await rememberFileBookIn(store, f.name, savedText);
  const id = `file:${f.name}`;
  state.books = state.books.filter((b) => !b.id.startsWith('file:') || b.id === CUSTOM_BOOK_ID);
  state.books.push({ id, name: f.name, puzzles, count: puzzles.length });
  settingsModal.close();
  await openBook(id, 0);
  if (errors.length) {
    const noun = errors.length === 1 ? 'row' : 'rows';
    toast(`Loaded ${puzzles.length} puzzles (skipped ${errors.length} bad ${noun}; first: row ${errors[0].line}: ${errors[0].message}).`);
  } else if (!remembered.saved) {
    toast(`Loaded "${f.name}" for this session only (browser storage unavailable).`);
  }
});

wirePrintModal({
  getById: $,
  modalManager,
  settingsModal,
  store,
  getBook: () => state.book,
  getIdx: () => state.idx,
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (board.gesture) { board.cancel(); return; }
    if (modalManager.closeTop()) return;
    const toastEl = $('toast');
    const hintBox = $('hint-box');
    if ((state.hint && state.hint.visible) || !toastEl.hidden || (!hintBox.hidden && !hintBox.classList.contains('ghost'))) {
      dismissToast();
    }
    return;
  }
  const tag = e.target?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || e.target?.isContentEditable) return;
  if (modalManager.isOpen() || board.gesture) return;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
  else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  else if (!mod && !e.altKey && e.key === 'ArrowLeft') step(-1);
  else if (!mod && !e.altKey && e.key === 'ArrowRight') step(1);
});

// Localhost-only debug & capture hook (used by optional Playwright script tools/capture_how_to_images.py).
if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
  window.__loops = {
    get state() { return state; },
    applyHint() {
      if (!state.hint || state.hint.kind !== 'step') return false;
      return applyHintMove(state.hint.hints[state.hint.index]);
    },
    showHint: (opts) => hint(opts),
  };
}

window.__loopsReady = true;
init().then(() => {
  if (shouldAutoLoadFirebase(store)) {
    ensureCloudSdk();
  }
});
