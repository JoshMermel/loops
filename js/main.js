// App controller: coordinates DOM wiring, hints, and extracted gestures/navigation/session/bookpicker/offline/modal modules.
import {
  isSolved, puzzleHash, bookContentVersion,
} from './core.js';
import { TIER_INFO, beyondHints } from './constants.js';
import {
  advanceHint, checkMarksAgainstSolution, formatCheckResult,
  serializePuzzleForWorker, cloneMarksForWorker,
} from './hintcheck.js';
import { makeHintRunner } from './hintrunner.js';
import { makeGenRunner } from './genrunner.js';
import {
  reconcileAutoGray, reconcileAutoX, reconcileAutoShade, applyAutoShade,
} from './marks.js';
import { buildHelpModel } from './helptext.js';
import { wireChangelogModal } from './changelog.js';
import { showHintToast, renderActiveHint, bindDismissOnTap } from './hint_ui.js';
import { wirePaletteUI } from './palette_ui.js';
import { makeAutoGrace } from './grace.js';
import { Board, CELL_SIZE } from './board.js';
import {
  rotateMarksCW, unrotateMarksCW, chooseLayout,
  MIN_PX, TOUCH_MIN_HEIGHT_PX, shouldRefitOnResize,
} from './rotate.js';
import {
  validId, resolvePalette, eyesOf, alikeMatrix,
} from './palettes.js';
import {
  createStore, persistProgress as persistProgressTo,
} from './storage.js';
import {
  KEY_SEEN_HELP, KEY_DARK, KEY_SOLVED, KEY_SOLVE_TIMES, KEY_ELAPSED_TIMES,
  KEY_CUSTOM_BOOK, KEY_COLOR_LINES, KEY_PATH_PALETTE, KEY_AUTO_X, KEY_AUTO_SHADE,
  KEY_INCREMENTAL_HINTS, KEY_SHOW_TIMER,
} from './storage_keys.js';
import { createSolveTimer } from './timer.js';
import {
  sameMarks, isPristine as isPristineMarks,
  xSolvedEdges, paintSolvedFaces, analyseBoard, isPuzzleSolved,
  marksFromArmoryState, preloadedStateMatchesPuzzle,
  encodeSharedPuzzle, decodeSharedPuzzle, applyHintTargets,
  saveKey, createProgressTracker, createSessionHistory,
} from './session.js';
import { createGestureController } from './gestures.js';
import {
  CUSTOM_BOOK_ID, usesSquareDims, createNavigator,
} from './navigation.js';
import {
  renderBookPickerDom, renderBrowseDom, pickRandomBook, pickRandomPuzzleIndex,
} from './bookpicker.js';
import { createOfflineUI } from './offline_ui.js';
import { createModalManager, createStorageNotice, wirePrintModal, wireBackupButtons } from './modals.js';
import { createCloudSync, loadFirebaseSdk, shouldAutoLoadFirebase } from './sync.js';

const $ = (id) => document.getElementById(id);
const MAX_HISTORY_PUZZLES = 30;
const store = createStore();
const storageNotice = createStorageNotice({
  el: $('storage-notice'),
  dismissBtn: $('storage-notice-dismiss'),
});
const onStorageFull = (k) => { storageNotice.noteFailure(k); };
const persistProgress = (k, v) => {
  const ok = persistProgressTo(store, k, v, onStorageFull);
  if (ok) storageNotice.noteSuccess(k);
  return ok;
};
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
  armoryRule: null,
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

const settings = {
  colorLines: store.get(KEY_COLOR_LINES) === '1',
  palette: validId(store.get(KEY_PATH_PALETTE)),
  autoX: store.get(KEY_AUTO_X) === '1',
  autoShade: store.get(KEY_AUTO_SHADE) === '1',
  incrementalHints: store.get(KEY_INCREMENTAL_HINTS) !== '0',
  showTimer: store.get(KEY_SHOW_TIMER) === '1',
};

const timerEl = $('timer-display');
const solveTimer = createSolveTimer({
  store,
  persistProgress,
  visible: settings.showTimer,
  onDisplay: ({ visible, text, locked, bestText }) => {
    if (!timerEl) return;
    timerEl.hidden = !visible;
    timerEl.textContent = text;
    timerEl.classList.toggle('solved', locked);
    timerEl.title = bestText ? `Best time: ${bestText}` : 'Solve timer';
  },
});

let armoryStates = null;
let armoryStatesPromise = null;
let armoryStatesGen = 0;
async function ensureArmoryStates() {
  if (armoryStates) return armoryStates;
  if (!armoryStatesPromise) {
    const gen = armoryStatesGen;
    armoryStatesPromise = fetch('data/armory_states.json')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (gen === armoryStatesGen) armoryStates = data; return data; })
      .catch(() => { if (gen === armoryStatesGen) armoryStatesPromise = null; return null; });
  }
  return armoryStatesPromise;
}

let stuckStates = null;
let stuckStatesPromise = null;
let stuckStatesGen = 0;
async function ensureStuckStates() {
  if (stuckStates) return stuckStates;
  if (!stuckStatesPromise) {
    const gen = stuckStatesGen;
    stuckStatesPromise = fetch('data/stuck_states.json')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (gen === stuckStatesGen) stuckStates = data; return data; })
      .catch(() => { if (gen === stuckStatesGen) stuckStatesPromise = null; return null; });
  }
  return stuckStatesPromise;
}

function resolveArmoryRule(idx, preferredRule) {
  if (!armoryStates) return preferredRule || null;
  const pNum = idx + 1;
  if (preferredRule && armoryStates.byRule && armoryStates.byRule[preferredRule]?.p === pNum) {
    return preferredRule;
  }
  return (armoryStates.byPuzzle && armoryStates.byPuzzle[String(pNum)]) || null;
}

function getPreloadedInitialMarks(P) {
  if (!state.book) return null;
  const baseP = state.baseP;
  if (!baseP) return null;
  let st = null;
  if (state.book.id === 'armory') {
    if (!armoryStates || !state.armoryRule) return null;
    const rec = armoryStates.byRule && armoryStates.byRule[state.armoryRule];
    if (!rec || rec.p !== state.idx + 1) return null;
    st = rec;
  } else if (state.book.id.endsWith('-stuck')) {
    const byBook = stuckStates && stuckStates.byBook && stuckStates.byBook[state.book.id];
    st = byBook && byBook[baseP.name] ? byBook[baseP.name] : null;
  }
  if (!preloadedStateMatchesPuzzle(baseP, st)) return null;
  const canon = marksFromArmoryState(baseP, st, { autoX: settings.autoX, autoShade: settings.autoShade });
  if (P === state.rotP && state.rotP) return rotateMarksCW(baseP, state.rotP, canon);
  return canon;
}

const AUTO_GRACE_MS = 180;
const autoGrace = makeAutoGrace({ delayMs: AUTO_GRACE_MS });
let board = null;
const gestures = createGestureController({
  state,
  settings,
  autoGrace,
  isBoardGesturing: () => Boolean(board && board.gesture),
  getBoardInfo: () => (board ? board.info : null),
  getInitialMarks: getPreloadedInitialMarks,
  save: () => save(),
  refresh: (opts) => refresh(opts),
  updateButtons: () => updateButtons(),
  onMove: () => solveTimer.startIfNeeded(),
  onFirstMove: () => {
    solveTimer.startIfNeeded();
    if (!hintWarmEnabled) {
      hintWarmEnabled = true;
      scheduleHintWarm(state.P);
    }
  },
  onReset: () => solveTimer.reset(),
  onSolved: () => {
    progress.markSolved(state.P, state.book);
    solveTimer.onSolved();
  },
  onDeferDone: () => board?.deferDone(),
});
const {
  reconcileAuto, freshMarks, snapshot, isAtResetState, flushAuto, undo, redo, reset,
} = gestures;

board = new Board($('board'), gestures.boardCallbacks());

const themeName = () => (document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
const pathColors = () => resolvePalette(settings.palette, themeName());
const paletteOptions = () => {
  const list = pathColors();
  return { pathColors: list, pathAlike: alikeMatrix(list, eyesOf(settings.palette)) };
};
board.setOptions({ colorLines: settings.colorLines, ...paletteOptions() });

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
  solveTimer.persistProgress();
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
  const wasSolved = state.solved;
  state.marks = nextMarks;
  state.undo = [];
  state.redo = [];
  state.solved = isSolved(state.P, state.marks.edges);
  if (wasSolved !== state.solved) {
    solveTimer.reloadFromStorage({ solved: state.solved, resetActive: true });
  }
  refresh();
  toast('Updated board with changes from another tab.');
}

const isCoarsePointer = () => Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
let lastFitWidth = 0;

function viewportSpace() {
  const availW = Math.min(window.innerWidth - 24, 1500);
  const wrap = $('board').parentElement;
  let top = 0;
  for (let el = wrap; el; el = el.offsetParent) top += el.offsetTop;
  if (!top) top = 180;
  const availH = Math.max(0, window.innerHeight - top - 20);
  return { availW, availH, minHeightPx: isCoarsePointer() ? TOUCH_MIN_HEIGHT_PX : MIN_PX };
}

function applyBoardSize(px) {
  lastFitWidth = window.innerWidth;
  const width = Math.round((board.size().W * px) / CELL_SIZE);
  $('board').style.width = `${width}px`;
  $('game-container').style.maxWidth = `${Math.max(640, width + 24)}px`;
}

function fitBoard() {
  const baseP = state.baseP;
  if (!baseP) return;
  const { availW, availH, minHeightPx } = viewportSpace();
  const layout = chooseLayout(baseP.rows, baseP.cols, availW, availH, state.rotOverride, { minHeightPx });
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
  if (!shouldRefitOnResize({ prevW: lastFitWidth, nextW: window.innerWidth, coarsePointer: isCoarsePointer() })) return;
  if (fitRaf) return;
  fitRaf = requestAnimationFrame(() => { fitRaf = 0; fitBoard(); });
});
window.addEventListener('pagehide', () => {
  flushAuto();
  solveTimer.pauseForBackground();
});
window.addEventListener('storage', (e) => {
  if (!e) return;
  if (e.key === KEY_CUSTOM_BOOK || e.key === null) {
    syncCustomBookFromStorage();
    if (browseModal?.isOpen?.()) renderBrowse();
    if (bookModal?.isOpen?.()) renderBookPicker([]);
    if (e.key === KEY_CUSTOM_BOOK) return;
  }
  if (!state.baseP) return;
  if (e.key === saveKey(state.baseP)) {
    syncCurrentPuzzleFromStorage();
  } else if (e.key === KEY_SOLVE_TIMES || e.key === KEY_ELAPSED_TIMES) {
    solveTimer.reloadFromStorage({ solved: state.solved });
  } else if (e.key === KEY_SOLVED) {
    recomputeLoadedBookCounts();
    if (browseModal?.isOpen?.()) renderBrowse();
    if (bookModal?.isOpen?.()) renderBookPicker([]);
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    solveTimer.pauseForBackground();
  } else {
    syncCurrentPuzzleFromStorage();
    solveTimer.resumeFromBackground();
  }
});

function toggleTurn() {
  const baseP = state.baseP;
  if (!baseP || baseP.rows === baseP.cols) return;
  state.rotOverride = !state.rotated;
  fitBoard();
}

function refresh({ fromUndoRedo = false } = {}) {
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
    if (freshSolve && !board.gesture) {
      progress.markSolved(state.P, state.book);
      solveTimer.onSolved({ record: !fromUndoRedo });
    }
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
  $('reset-btn').disabled = isAtResetState(state.marks);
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
  $('hint-slot').style.minHeight = '';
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
    $('hint-slot').style.minHeight = `${hintMinH}px`;
  }
};

const hintRunner = makeHintRunner({
  createWorker: () => new Worker(new URL('./hintworker.js', import.meta.url), { type: 'module' }),
  runHere: async (task) => (await import('./hintstep.js')).computeHint(state.P, task.marks, {
    autoX: task.autoX !== undefined ? task.autoX : true,
    skipBookkeep: Boolean(task.skipBookkeep),
  }),
});
let hintThinkTimer = 0;
function cancelHint() {
  clearTimeout(hintThinkTimer);
  hintThinkTimer = 0;
  hintRunner.cancel();
}

const workerPuzzleKey = (P) => `${puzzleHash(P)}:${P.rows}x${P.cols}`;

const isSaveData = () => Boolean(typeof navigator !== 'undefined' && navigator.connection && navigator.connection.saveData);

let hintWarmEnabled = false;
let hintWarmTimer = 0;

function scheduleHintWarm(targetP, { immediate = false } = {}) {
  clearTimeout(hintWarmTimer);
  hintWarmTimer = 0;
  if (!targetP || state.solved) return;
  const go = () => {
    if (state.P !== targetP || state.solved || hintRunner.busy) return;
    hintWarmEnabled = true;
    hintRunner.warm({
      key: workerPuzzleKey(targetP),
      puzzle: serializePuzzleForWorker(targetP),
    });
  };
  const queueIdle = () => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 600 });
    else setTimeout(go, 150);
  };
  if (hintWarmEnabled || immediate) {
    queueIdle();
  } else if (!isSaveData()) {
    // Background-warm the hint worker after initial paint so first-click Hint has zero cold-start delay.
    hintWarmTimer = setTimeout(() => {
      hintWarmTimer = 0;
      queueIdle();
    }, 1500);
  }
}

function warmHintsNow() {
  if (!state.P || state.solved) return;
  hintWarmEnabled = true;
  scheduleHintWarm(state.P, { immediate: true });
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
  solveTimer.startIfNeeded();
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
    board.render(state.marks, analyse());
    showHint('Solver stuck', 'None of the hint rules can find a next step here.', null, []);
    return;
  }

  renderActiveHint({
    P: state.P, marks: state.marks, hint: h, analyse, board, showToast: showHint,
    onApply: applyHintMove, onSkip: () => { state.hint = null; hint({ skipBookkeep: true }); },
  });
}

function hint(opts = {}) {
  if (!state.P) return;
  flushAuto();
  if (state.solved) { toast('Already solved!'); return; }
  hintWarmEnabled = true;

  const full = !settings.incrementalHints;
  if (state.hint) {
    if (state.hint.kind === 'bookkeep' && state.hint.visible) {
      state.hint = null;
      hint({ ...opts, skipBookkeep: true });
      return;
    }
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
    autoX: settings.autoX || Boolean(state.book && state.book.id === 'armory'),
    skipBookkeep: Boolean(opts.skipBookkeep),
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
      if (err) console.error('[Loops hint]', err);
      toast('Hint failed — try again.');
      return;
    }
    state.hint = advanceHint(null, () => res, { full, ...opts });
    applyHintResult(state.hint);
  });
}

// ------------------------------------------------------------ books & navigation

function showInfo() {
  const P = state.P;
  const full = P.fullBoard ? ' · Simple Loop' : '';
  const tier = P.tier ? ` · ${P.tier}` : '';
  const extra = beyondHints(P) ? ' (beyond hints)' : '';
  let ruleTag = '';
  if (state.book && state.book.id === 'armory' && state.armoryRule) {
    const entry = armoryStates && armoryStates.byRule && armoryStates.byRule[state.armoryRule];
    const friendly = entry && entry.name ? entry.name : state.armoryRule;
    ruleTag = ` · ${friendly}`;
  }
  const w = usesSquareDims(P) ? P.cols - 1 : P.cols;
  const h = usesSquareDims(P) ? P.rows - 1 : P.rows;
  const info = $('puz-info');
  info.textContent = `${P.name} · ${w}×${h}${full}${tier}${extra}${ruleTag}`;
  info.title = P.tier && TIER_INFO[P.tier] ? `${P.tier}: ${TIER_INFO[P.tier].blurb}` : '';
}

const nav = createNavigator({
  state,
  store,
  progress,
  sessionHistory,
  fetchText: async (file) => {
    const res = await fetch(file);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  },
  onEnsureArmoryStates: ensureArmoryStates,
  onEnsureStuckStates: ensureStuckStates,
  resolveArmoryRule,
  isOnline: () => navigator.onLine !== false,
  persistProgress,
  toast,
  loadMarks: load,
  freshMarks,
  getViewportSpace: viewportSpace,
  onBeforeOpenPuzzle: () => {
    if (board.gesture) board.cancel();
    flushAuto();
    solveTimer.persistProgress();
  },
  onLastSaveRaw: (raw) => { lastSaveRaw = raw; },
  onAfterOpenPuzzle: ({ book, idx, baseP, layout }) => {
    $('turn-btn').hidden = baseP.rows === baseP.cols;
    $('share-btn').hidden = false;
    $('custom-actions').hidden = book.id !== CUSTOM_BOOK_ID;
    $('puz-num').value = idx + 1;
    $('puz-num').max = book.puzzles.length;
    $('puz-total').textContent = book.puzzles.length;
    $('prev-puz').disabled = idx === 0;
    $('next-puz').disabled = idx === book.puzzles.length - 1;
    dropToast();
    cancelHint();
    board.setPuzzle(state.P);
    applyBoardSize(layout.px);
    showInfo();
    solveTimer.openPuzzle(puzzleHash(baseP), { solved: state.solved });
    refresh();
    scheduleHintWarm(state.P);
  },
  onBookLoaded: () => syncBookButton(),
  onBooksChanged: () => renderBookPicker([]),
  onCustomBookSynced: () => {
    if (!state.book || state.book.id !== CUSTOM_BOOK_ID) return;
    $('puz-num').value = state.idx + 1;
    $('puz-num').max = state.book.puzzles.length;
    $('puz-total').textContent = state.book.puzzles.length;
    $('prev-puz').disabled = state.idx === 0;
    $('next-puz').disabled = state.idx === state.book.puzzles.length - 1;
    if (browseModal?.isOpen?.()) renderBrowse();
  },
});
const {
  prefetchBook, openPuzzle, openBook, openRandomFrom, savedBookPos, restoreFileBook,
  appendCustomPuzzle, deleteCurrentCustomPuzzle, syncCustomBookFromStorage, removeFileBook, openSharedCustomPuzzle,
} = nav;

async function init() {
  let manifest = { books: [], groups: [] };
  try { manifest = await (await fetch('data/manifest.json')).json(); } catch { /* ignore */ }
  state.books = manifest.books || [];
  state.groups = manifest.groups || [];
  nav.setDefaultBookId(manifest.default || state.books[0]?.id || null);
  await restoreFileBook();
  syncBookButton();
  offlineUI.syncUI();
  if (!state.books.length) { $('puz-info').textContent = 'No puzzle books found.'; return; }

  const params = new URLSearchParams(location.search);
  const reqCustom = params.get('p');
  const reqBook = params.get('book');
  const reqHash = params.get('h') || '';
  const reqRule = params.get('rule') || '';
  const reqPuzzle = params.has('puzzle') ? params.get('puzzle') : null;
  // Strip one-shot deep-link query params so bookmarks and URL autocomplete always resume `loops_last`
  if (params.has('book') || params.has('puzzle') || params.has('h') || params.has('p') || params.has('rule')) {
    const url = new URL(location.href);
    url.searchParams.delete('book');
    url.searchParams.delete('puzzle');
    url.searchParams.delete('h');
    url.searchParams.delete('p');
    url.searchParams.delete('rule');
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

  const target = nav.resolveInitialTarget({
    reqBook, reqPuzzle, reqHash, reqRule, fallbackDefault: manifest.default,
  });
  await openBook(target.bookId, target.pos, {
    fromShare: target.fromShare,
    armoryRule: target.armoryRule,
    forceFresh: target.forceFresh,
  });
  if (reqCustom) toast('That shared puzzle link is invalid or incomplete — opened your last book instead.');
  else if (reqBook && !target.known) toast(`Book "${reqBook}" wasn't found — opened the default book instead.`);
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
const hintBtn = $('hint-btn');
hintBtn.addEventListener('click', () => hint());
hintBtn.addEventListener('pointerenter', warmHintsNow, { passive: true });
hintBtn.addEventListener('focus', warmHintsNow, { passive: true });
hintBtn.addEventListener('touchstart', warmHintsNow, { passive: true });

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
    if (state.book.id === 'armory' && state.armoryRule) url.searchParams.set('rule', state.armoryRule);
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
    currentRule: state.armoryRule,
    armoryStates: state.book.id === 'armory' ? armoryStates : null,
    solved: progress.solvedSet(),
    hasSave: progress.hasSave,
    grid: $('browse-grid'),
    summary: $('browse-summary'),
    jumps: $('browse-jumps'),
    onPick: (i, rule) => {
      browseModal.close();
      if (state.book.id === 'armory' && rule) {
        state.armoryRule = rule;
        openPuzzle(i, { forceFresh: true });
      } else {
        openPuzzle(i);
      }
    },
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
const openBuilder = (presetPatch = null) => ensureBuilderUI()
  .then((ui) => ui.open(presetPatch))
  .catch(() => toast('Could not load Puzzle Builder.'));
$('custom-recipe-btn').addEventListener('click', () => openBuilder());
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
  const { ok, allSolved } = await openRandomFrom(chosen, (raw) => {
    const curIdx = state.book && state.book.id === chosen.id ? state.idx : -1;
    return pickRandomPuzzleIndex(raw, progress.solvedSet(), curIdx);
  });
  if (ok && allSolved) toast(`All puzzles solved in "${chosen.name}" — opened a random one!`);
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
    onOpenBuilder: (_path, presetPatch) => {
      bookModal.close();
      openBuilder(presetPatch);
    },
    onWarmBuilder: () => { ensureBuilderUI().catch(() => {}); },
    onRemoveBook: (b) => { removeFileBook(b); },
    onRandom: (scopeBooks) => { openRandomPuzzleFrom(scopeBooks); },
    onPrefetch: (b) => { prefetchBook(b); },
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
    if (state.book && !state.book.id.startsWith('file:')) {
      const updated = manifest.books.find((b) => b.id === state.book.id);
      if (updated && typeof updated.v === 'string') state.book.v = updated.v;
    }
    for (const key of [...state.loaded.keys()]) {
      if (!key.startsWith('file:')) state.loaded.delete(key);
    }
    armoryStatesGen++;
    armoryStates = null;
    armoryStatesPromise = null;
    stuckStatesGen++;
    stuckStates = null;
    stuckStatesPromise = null;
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

const verifiedLoadedBookCounts = (solvedList) => {
  const solved = new Set(solvedList);
  const out = {};
  const countRows = (id, puzzles) => {
    if (!id || id.startsWith('file:') || !puzzles || !puzzles.length) return;
    out[id] = {
      n: puzzles.filter((p) => isPuzzleSolved(p, solved)).length,
      v: bookContentVersion(puzzles),
    };
  };
  for (const [id, puzzles] of state.loaded.entries()) countRows(id, puzzles);
  if (state.book && !state.loaded.has(state.book.id)) countRows(state.book.id, state.book.puzzles);
  return out;
};

const recomputeLoadedBookCounts = () => {
  for (const [id, puzzles] of state.loaded.entries()) {
    progress.recordBookSolved({ id, puzzles });
  }
  if (state.book && !state.loaded.has(state.book.id)) progress.recordBookSolved(state.book);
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
    getVerifiedBookCounts: verifiedLoadedBookCounts,
    onAuthChange: () => {
      answerAccount('cancel');
      syncAuthUi(Boolean(cloudSync?.isAvailable()));
    },
    onSdkReady: (ready) => syncAuthUi(ready),
  onCloudDataLoaded: () => {
    recomputeLoadedBookCounts();
    if (state.P && !state.solved && !board.gesture && progress.solvedSet().has(puzzleHash(state.baseP))
      && !progress.hasSave(state.baseP) && isPristineMarks(state.marks, state.P)) {
      const canonMarks = load(state.baseP);
      lastSaveRaw = store.get(saveKey(state.baseP));
      state.marks = state.rotated ? rotateMarksCW(state.baseP, state.rotP, canonMarks) : canonMarks;
      state.solved = isSolved(state.P, state.marks.edges);
      refresh();
    }
    if (browseModal?.isOpen?.()) renderBrowse();
    if (bookModal?.isOpen?.()) renderBookPicker([]);
  },
  onDataReplaced: () => {
    gestures.discardGesture();
    if (board.gesture) board.cancel();
    sessionHistory.clear();
    state.undo = [];
    state.redo = [];
    solveTimer.reloadFromStorage({ solved: state.solved, resetActive: true });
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

let helpCardsReady = false;
let helpCardsPromise = null;
function ensureHelpCards() {
  if (helpCardsReady) return Promise.resolve(true);
  if (!helpCardsPromise) {
    helpCardsPromise = import('./help_cards.js')
      .then(({ HELP_CARDS_HTML }) => {
        const box = $('help-rules');
        if (box && !helpCardsReady) box.innerHTML = HELP_CARDS_HTML;
        helpCardsReady = true;
        return true;
      })
      .catch(() => {
        helpCardsPromise = null;
        return false;
      });
  }
  return helpCardsPromise;
}

function renderHelpModal() {
  const model = buildHelpModel(state.P);

  const intro = $('help-intro');
  if (intro) intro.innerHTML = model.introHtml;

  for (const [ctrlId, visible] of Object.entries(model.controls)) {
    $(ctrlId).hidden = !visible;
  }

  const link = $('help-guide-link');
  if (link) link.setAttribute('href', model.guideHref);

  if (!helpCardsReady) {
    ensureHelpCards().then((ok) => {
      if (ok && helpModal.isOpen()) renderHelpModal();
    });
    return;
  }

  for (const [cardId, visible] of Object.entries(model.cards)) {
    const el = $(cardId);
    if (el) el.hidden = !visible;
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
}
const helpModal = modalManager.setupModal('help-modal', 'help-btn', renderHelpModal);
const helpBtn = $('help-btn');
if (helpBtn) {
  const warmHelp = () => { ensureHelpCards(); };
  helpBtn.addEventListener('pointerenter', warmHelp, { passive: true, once: true });
  helpBtn.addEventListener('focus', warmHelp, { passive: true, once: true });
  helpBtn.addEventListener('touchstart', warmHelp, { passive: true, once: true });
}
if (!isSaveData()) {
  setTimeout(() => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => ensureHelpCards(), { timeout: 1000 });
    else ensureHelpCards();
  }, 1800);
}
// Don't auto-open help or changelog if deep-linking directly to a puzzle (e.g. from docs/how_to_solve.html or shared links)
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

$('setting-show-timer').checked = settings.showTimer;
$('setting-show-timer').addEventListener('change', (e) => {
  settings.showTimer = e.target.checked;
  store.set(KEY_SHOW_TIMER, settings.showTimer ? '1' : '0');
  solveTimer.setVisible(settings.showTimer);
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
  storageNotice.clear();
  solveTimer.reloadFromStorage({ solved: false, resetActive: true });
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
    syncCustomBookFromStorage({ silent: true });
    solveTimer.reloadFromStorage({ solved: state.solved, resetActive: true });
    recomputeLoadedBookCounts();
    sessionHistory.clear();
    state.undo = [];
    state.redo = [];
    if (state.P) openPuzzle(state.idx);
    cloudSync.syncNow();
  },
  toast,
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
    dismissToast();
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

// Localhost-only debug hook for inspecting state and stepping hints in devtools.
if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
  window.__loops = {
    get state() { return state; },
    applyHint() {
      if (!state.hint || (state.hint.kind !== 'step' && state.hint.kind !== 'bookkeep')) return false;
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
