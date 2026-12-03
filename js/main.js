// App controller: coordinates board gestures, hints, deep links, and extracted session/bookpicker/offline/modal modules.
import {
  compile, parseCsv, isSolved, WHITE, BLACK,
} from './logic.js';
import { TIER_INFO, beyondHints } from './rating.js';
import { computeHint, advanceHint, checkMarksAgainstSolution } from './hintstep.js';
import { ROLES, describeMarks } from './explain.js';
import {
  cycleEdgeMark, toggleEdgeCross, cycleFaceMark, cycleFaceMarkReverse, setFaceGroup,
  cycleGrayLabel, cycleGrayLabelReverse, reconcileAutoGray,
  reconcileAutoX, applyAutoX, reconcileAutoShade, applyAutoShade,
} from './marks.js';
import { buildHelpModel, hintClueLabel } from './helptext.js';
import { makeAutoGrace } from './grace.js';
import { Board, CELL_SIZE } from './board.js';
import { rotatePuzzleCW, rotateMarksCW, unrotateMarksCW, chooseLayout } from './rotate.js';
import {
  PRESETS, CUSTOM, MIN_CUSTOM, MAX_CUSTOM, sanitizeCustom, validId,
  lightColors, resolvePalette, eyesOf, alikeMatrix,
} from './palettes.js';
import {
  createStore, persistProgress as persistProgressTo,
  rememberFileBook as rememberFileBookIn, restoreFileBook as restoreFileBookFrom,
} from './storage.js';
import {
  isGivenEdge, emptyMarks, cloneMarks, sameMarks, isPristine as isPristineMarks,
  edgeBetween, paintSolvedFaces, analyseBoard, isPuzzleSolved,
  createProgressTracker, createSessionHistory,
} from './session.js';
import { renderBookPickerDom, renderBrowseDom } from './bookpicker.js';
import { createOfflineUI } from './offline_ui.js';
import { createModalManager, wirePrintModal, wireBackupButtons } from './modals.js';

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
const progress = createProgressTracker(store, persistProgress);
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
  solved: false,
  hint: null, // { sig, kind, index, hints, ... }
};

const savedCustom = (() => { try { return sanitizeCustom(JSON.parse(store.get('loops_pathCustom'))); } catch { return null; } })();
const settings = {
  colorLines: store.get('loops_colorLines') === '1',
  palette: validId(store.get('loops_pathPalette'), savedCustom),
  custom: savedCustom,
  autoX: store.get('loops_autoX') !== '0',
  autoShade: store.get('loops_autoShade') !== '0',
  incrementalHints: store.get('loops_incrementalHints') !== '0',
};

const board = new Board($('board'), {
  onStart: () => { state.pending = snapshot(); state.dragStack = []; },
  onBeginDrag: () => {
    const hadPending = autoGrace.isPending();
    autoGrace.cancel();
    if (state.pending) {
      const before = hadPending ? cloneMarks(state.pending) : null;
      reconcileAuto(state.P, state.pending);
      state.marks = cloneMarks(state.pending);
      if (before && !sameMarks(before, state.marks)) save();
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
const faceGraceKey = (P, f) => (P.hasVoids && P.faceHoleId && P.faceHoleId[f] >= 0 ? `fh:${P.faceHoleId[f]}` : `f:${f}`);
const isAutoX = (m, x) => m.edges[x] === 2 && !!m.autoE[x];

function cycleGray(cell, reverse = false) {
  const P = state.P, m = state.marks;
  const key = `g:${cell}`;
  flushAuto(key);
  const k = P.grayAt ? P.grayAt[cell] : -1;
  if (k < 0 || (m.grays[k] && m.autoG[k])) return;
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
}

function cycleEdge(x) {
  const P = state.P, m = state.marks;
  const key = `e:${x}`;
  flushAuto(key);
  if (x < 0 || P.edgeA[x] < 0 || isAutoX(m, x) || isGivenEdge(P, x)) return;
  const prev = m.edges[x];
  const next = cycleEdgeMark(prev);
  m.edges[x] = next;
  m.autoE[x] = 0;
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
  if (x < 0 || P.edgeA[x] < 0 || isAutoX(m, x) || isGivenEdge(P, x)) return;
  m.edges[x] = toggleEdgeCross(m.edges[x]);
  m.autoE[x] = 0;
  reconcileAuto(P, m);
  refresh();
}

function cycleFace(f, reverse = false) {
  const P = state.P, m = state.marks;
  const key = faceGraceKey(P, f);
  flushAuto(key);
  if (f < 0 || f >= m.faces.length || (P.hasVoids && P.faceExterior[f]) || (m.faces[f] && m.autoF[f])) {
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
  if ((m.faces[f] && m.autoF[f]) || m.faces[f] === val) {
    if (flushed) refresh();
    return;
  }
  setFaceGroup(P, m, f, val, 0);
  reconcileAuto(P, m);
  refresh();
}

function dragStep(a, b, first) {
  const P = state.P, m = state.marks;
  if (first) flushAuto();
  state.dragStack.push(snapshot());
  const x = edgeBetween(P, a, b);
  if (x < 0 || isGivenEdge(P, x)) {
    if (first && isGivenEdge(P, x)) state.drawMode = m.edges[x] === 1 ? 1 : 0;
    return;
  }
  if (first) state.drawMode = m.edges[x] === 1 ? 0 : 1;
  if (state.drawMode === 1) {
    // Don't draw across crossed-out edges
    if (m.edges[x] === 2) return;
    m.edges[x] = 1;
    m.autoE[x] = 0;
  } else if (m.edges[x] === 1) {
    m.edges[x] = 0;
    m.autoE[x] = 0;
  } else {
    return;
  }
  reconcileAuto(P, m);
  refresh();
}

function crossStep(a, b, first) {
  const P = state.P, m = state.marks;
  if (first) flushAuto();
  state.dragStack.push(snapshot());
  const x = edgeBetween(P, a, b);
  if (x < 0 || isAutoX(m, x) || isGivenEdge(P, x)) {
    if (first) state.drawMode = null;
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

const analyse = () => analyseBoard(state.P, state.marks, { solved: state.solved, autoShade: settings.autoShade });
const save = () => progress.saveMarks(state.baseP, state.rotP, state.rotated, state.marks);
const load = (P) => progress.loadMarks(P, { autoX: settings.autoX, autoShade: settings.autoShade, freshMarks });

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
    state.hint = null;
    hideToast();
    board.setPuzzle(state.P);
    showInfo();
    board.render(state.marks, analyse());
  }
  applyBoardSize(layout.px);
}
let fitRaf = 0;
window.addEventListener('resize', () => {
  if (fitRaf) return;
  fitRaf = requestAnimationFrame(() => { fitRaf = 0; fitBoard(); });
});
window.addEventListener('pagehide', () => flushAuto());

function toggleTurn() {
  const baseP = state.baseP;
  if (!baseP || baseP.rows === baseP.cols) return;
  state.rotOverride = !state.rotated;
  fitBoard();
}

function refresh() {
  state.hint = null;
  hideToast();
  const solved = isSolved(state.P, state.marks.edges);
  if (solved) {
    // Only auto-paint on win/reopen when Auto-Shade is ON (so manual/inverted color schemes are never touched)
    if (settings.autoShade) paintSolvedFaces(state.P, state.marks);
    if (!state.solved && !board.gesture) progress.markSolved(state.P, state.book);
  }
  state.solved = solved;
  board.render(state.marks, analyse());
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
function retireToast(el) {
  // Keep space reserved for an in-page hint toast so dismissing it doesn't shift the board under the pointer
  if (el.classList.contains('below') && !el.hidden) el.classList.add('ghost');
  else el.hidden = true;
}
function hideToast() {
  clearTimeout(toastTimer);
  const el = $('toast');
  if (el.classList.contains('hint')) retireToast(el);
  else { el.hidden = true; el.classList.remove('ghost'); }
}
function dropToast() {
  clearTimeout(toastTimer);
  const el = $('toast');
  el.hidden = true;
  el.className = 'toast';
  el.innerHTML = '';
}
function dismissToast() {
  const el = $('toast');
  if (el.hidden || el.classList.contains('ghost')) return;
  clearTimeout(toastTimer);
  retireToast(el);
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
  toastTimer = setTimeout(dismissToast, ms);
}

// Clicking anywhere on the page dismisses an open toast (Hint button is exempt so clicking Hint again advances/cycles)
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('#hint-btn')) dismissToast();
}, true);
$('toast').addEventListener('click', dismissToast);

function checkSoFar() {
  if (!state.P) return;
  flushAuto();
  dismissToast();
  if (state.solved) { toast('Solved!'); return; }
  if (!state.P.solution) { toast('No stored solution to check against.'); return; }
  const { total } = checkMarksAgainstSolution(state.P, state.marks);
  if (total === 0) toast('So far so good!');
  else toast(`${total} mark${total === 1 ? ' is' : 's are'} incorrect.`);
}

const ROLE_COLORS = {
  clue: 'var(--hint-clue)',
  area: 'var(--hint-range)',
  focus: 'var(--hint-focus)',
  problem: 'var(--hint-problem)',
  exit: 'var(--color-solved)',
  path: 'var(--hint-path)',
  faceIn: 'var(--face-in)',
  faceOut: 'var(--face-out)',
};

function showHintToast(meta, text, extraLine, usedRoles, faceLabels = null, clueLabel = null) {
  clearTimeout(toastTimer);
  const el = $('toast');
  el.className = 'toast hint below';
  el.innerHTML = '';

  const m = document.createElement('div');
  m.className = 'hint-meta';
  m.textContent = meta;
  el.append(m);

  const body = document.createElement('div');
  body.textContent = text;
  el.append(body);

  if (extraLine) {
    const more = document.createElement('div');
    more.className = 'hint-more';
    more.textContent = extraLine;
    el.append(more);
  }

  const roleLabel = (r) => (r === 'clue' && clueLabel ? clueLabel : (r === 'clue' && state.P && state.P.clues.length ? 'the circle' : (ROLES[r] || r)));
  const legendItems = (usedRoles || []).map((r) => [ROLE_COLORS[r] || 'var(--hint-focus)', roleLabel(r)]);
  if (faceLabels) {
    if (faceLabels.hasIn) legendItems.push([ROLE_COLORS.faceIn, faceLabels.inLabel]);
    if (faceLabels.hasOut) legendItems.push([ROLE_COLORS.faceOut, faceLabels.outLabel]);
  }
  if (legendItems.length) {
    const leg = document.createElement('div');
    leg.className = 'hint-legend';
    for (const [bg, lbl] of legendItems) {
      const item = document.createElement('span');
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.style.background = bg;
      item.append(chip, lbl);
      leg.append(item);
    }
    el.append(leg);
  }

  el.hidden = false;
}

function hint(opts = {}) {
  if (!state.P) return;
  flushAuto();
  if (state.solved) { toast('Already solved!'); return; }

  state.hint = advanceHint(state.hint, () => computeHint(state.P, state.marks), { full: !settings.incrementalHints, ...opts });
  const h = state.hint;

  if (h.kind === 'wrong') {
    board.render(state.marks, analyse(), { wrongEdges: h.wrongEdges, wrongClues: h.wrongClues });
    const msg = h.fromShade
      ? 'Auto-X crossed out a required segment because of a conflicting Inside/Outside shade (highlighted in red). Fix or undo your shaded squares first.'
      : h.contradiction
        ? 'The current marks lead to a contradiction. Fix or undo a recent move first.'
        : `${h.total} mark${h.total === 1 ? '' : 's'} (highlighted in red) disagree${h.total === 1 ? 's' : ''} with the solution. Fix or undo ${h.total === 1 ? 'it' : 'them'} first.`;
    showHintToast('Mistake found', msg, null, []);
    return;
  }

  if (h.kind === 'stuck') {
    board.render(state.marks, analyse(), { undecided: h.undecided });
    showHintToast(
      'Solver stuck',
      'None of the hint rules can find a next step here (tinted cells still have undecided edges).',
      null,
      [],
    );
    return;
  }

  renderCurrentHint();
}

function renderCurrentHint() {
  const h = state.hint;
  const item = h.hints[h.index];
  const full = h.stage >= 2;
  const roles = full ? item.roles : item.nudgeRoles;
  const nudgeFaces = item.faces && ((item.faces.clue && item.faces.clue.length) || (item.faces.focus && item.faces.focus.length))
    ? { in: [], out: [], clue: item.faces.clue || [], focus: item.faces.focus || [] }
    : null;
  const activeFaces = full ? item.faces : nudgeFaces;
  board.render(state.marks, analyse(), full
    ? { roles, targets: item.targets, chain: item.chain, faces: activeFaces }
    : { roles, faces: activeFaces });
  const usedRoles = Object.keys(roles).filter((k) => roles[k].length > 0);
  if (activeFaces) {
    if (activeFaces.focus && activeFaces.focus.length && !usedRoles.includes('focus')) usedRoles.push('focus');
    if (activeFaces.clue && activeFaces.clue.length && !usedRoles.includes('clue')) usedRoles.push('clue');
    if (activeFaces.problem && activeFaces.problem.length && !usedRoles.includes('problem')) usedRoles.push('problem');
  }
  const clueLabel = hintClueLabel(state.P, h.rule, roles, activeFaces);
  const faceLabels = full && item.faces && (item.faces.in.length || item.faces.out.length)
    ? {
        hasIn: item.faces.in.length > 0,
        hasOut: item.faces.out.length > 0,
        inLabel: item.faces.anchored ? 'Inside' : 'Side A',
        outLabel: item.faces.anchored ? 'Outside' : 'Side B',
      }
    : null;
  const count = h.hints.length > 1 ? ` · ${h.index + 1}/${h.hints.length}` : '';
  if (!full) {
    const meta = `${h.tier} · ${h.rule}${count} · where to look`;
    showHintToast(meta, item.nudge, 'Press Hint again for the full deduction.', usedRoles, null, clueLabel);
    return;
  }
  const meta = `${h.tier} · ${h.rule} (cost ${h.weight})${count}`;
  const move = describeMarks(state.P, item.targets);
  const more = h.hints.length > 1
    ? `Move: ${move}. Press Hint again for another firing of ${h.rule}.`
    : `Move: ${move}.`;
  showHintToast(meta, item.text, more, usedRoles, faceLabels, clueLabel);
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

function updateUrl() {
  if (!state.book) return;
  const url = new URL(location.href);
  url.searchParams.set('book', state.book.id);
  url.searchParams.set('puzzle', String(state.idx + 1));
  history.replaceState(null, '', url.pathname + url.search);
}

function showInfo() {
  const P = state.P;
  const full = P.fullBoard ? ' · Hamilton cycle' : '';
  const tier = P.tier ? ` · ${P.tier}` : '';
  const extra = beyondHints(P) ? ' (beyond hints)' : '';
  const info = $('puz-info');
  info.textContent = `${P.name} · ${P.cols}×${P.rows}${full}${tier}${extra}`;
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
  state.marks = state.rotated ? rotateMarksCW(baseP, state.rotP, canonMarks) : canonMarks;
  const restored = sessionHistory.restore(baseP, state.rotP, state.rotated);
  state.undo = restored.undo;
  state.redo = restored.redo;
  state.hint = null;
  state.solved = isSolved(state.P, state.marks.edges);

  board.setPuzzle(state.P);
  applyBoardSize(layout.px);
  showInfo();
  refresh();
  store.set('loops_last', JSON.stringify({ book: book.id, idx }));
  updateUrl();
}

let openBookSeq = 0;
async function openBook(bookId, idx = 0) {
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
  state.book = { id: entry.id, name: entry.name, puzzles: raw };
  state.rotOverride = null;
  progress.recordBookSolved(state.book);
  syncBookButton();
  openPuzzle(idx);
}

async function restoreFileBook() {
  try {
    const f = await restoreFileBookFrom(store);
    const puzzles = f && parseCsv(f.text);
    if (puzzles && puzzles.length) state.books.push({ id: `file:${f.name}`, name: f.name, puzzles, count: puzzles.length });
  } catch { /* ignore */ }
}

async function init() {
  let manifest = { books: [], groups: [] };
  try { manifest = await (await fetch('data/manifest.json')).json(); } catch { /* ignore */ }
  state.books = manifest.books || [];
  state.groups = manifest.groups || [];
  await restoreFileBook();
  syncBookButton();
  offlineUI.syncUI();
  if (!state.books.length) { $('puz-info').textContent = 'No puzzle books found.'; return; }

  const params = new URLSearchParams(location.search);
  let last = null;
  try { last = JSON.parse(store.get('loops_last') || 'null'); } catch { /* ignore */ }
  let bookId = params.get('book') || (last && last.book) || manifest.default || state.books[0].id;
  const known = state.books.some((b) => b.id === bookId);
  if (!known) bookId = manifest.default || state.books[0].id;
  const idx = !known ? 0 : params.has('puzzle') ? +params.get('puzzle') - 1 : (last && last.book === bookId ? last.idx : 0);
  await openBook(bookId, Number.isFinite(idx) ? idx : 0);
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
$('browse-jump-btn').addEventListener('click', () => {
  const solved = progress.solvedSet();
  const next = state.book && state.book.puzzles.findIndex((P) => !isPuzzleSolved(P, solved));
  browseModal.close();
  if (next >= 0) openPuzzle(next); else toast('You have solved every puzzle in this book!');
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

function renderBookPicker(path = []) {
  const body = $('bp-body');
  renderBookPickerDom({
    body,
    groups: state.groups,
    books: state.books,
    path,
    solvedCounts: progress.bookSolvedMap(),
    currentBookId: state.book ? state.book.id : null,
    onPick: (b) => {
      bookModal.close();
      if (!state.book || b.id !== state.book.id) openBook(b.id, 0);
    },
    onNavigate: (nextPath) => {
      renderBookPicker(nextPath);
      const box = body.closest('.modal-box');
      if (box) box.scrollTop = 0;
      body.querySelector('.bp-back, .bp-card, .bp-book')?.focus();
    },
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

// ---- Settings, palettes, help, backup, print
const clearBtn = $('clear-saves-btn');
const disarmClear = () => { clearBtn.classList.remove('danger-btn--confirm'); clearBtn.textContent = 'Clear saves'; };
const settingsModal = modalManager.setupModal('settings-modal', 'settings-btn', () => {
  $('setting-dark-mode').checked = document.documentElement.dataset.theme === 'dark';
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

  for (const [ctrlId, visible] of Object.entries(model.controls)) {
    $(ctrlId).hidden = !visible;
  }

  const link = $('help-guide-link');
  if (link) link.setAttribute('href', model.guideHref);
}
const helpModal = modalManager.setupModal('help-modal', 'help-btn', renderHelpModal);
// Don't auto-open help if deep-linking directly to a puzzle (e.g. from docs/how_to_solve.md or armory)
if (!store.get('loops_seenHelp') && !new URLSearchParams(location.search).has('book')) {
  store.set('loops_seenHelp', '1');
  helpModal.open();
}

$('setting-dark-mode').addEventListener('change', (e) => {
  document.documentElement.setAttribute('data-theme', e.target.checked ? 'dark' : 'light');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', e.target.checked ? '#1a1a1a' : '#1976d2');
  store.set('loops_dark', e.target.checked ? '1' : '0');
  board.setOptions(paletteOptions());
  renderPaletteUI();
});

$('setting-color-lines').checked = settings.colorLines;
$('setting-color-lines').addEventListener('change', (e) => {
  settings.colorLines = e.target.checked;
  store.set('loops_colorLines', settings.colorLines ? '1' : '0');
  board.setOptions({ colorLines: settings.colorLines });
  renderPaletteUI();
});

$('setting-auto-x').checked = settings.autoX;
$('setting-auto-x').addEventListener('change', (e) => {
  autoGrace.cancel();
  settings.autoX = e.target.checked;
  store.set('loops_autoX', settings.autoX ? '1' : '0');
  if (state.P) {
    const syncOne = (m) => {
      reconcileAutoGray(state.P, m);
      applyAutoX(state.P, m, settings.autoX, { useShade: settings.autoShade });
      if (settings.autoShade) {
        reconcileAutoShade(state.P, m, true);
        if (isSolved(state.P, m.edges)) paintSolvedFaces(state.P, m);
      }
    };
    const before = snapshot();
    syncOne(state.marks);
    for (const m of [...state.undo, ...state.redo]) syncOne(m);
    if (!sameMarks(before, state.marks)) { save(); refresh(); }
  }
});

$('setting-auto-shade').checked = settings.autoShade;
$('setting-auto-shade').addEventListener('change', (e) => {
  autoGrace.cancel();
  settings.autoShade = e.target.checked;
  store.set('loops_autoShade', settings.autoShade ? '1' : '0');
  if (state.P) {
    const syncOne = (m) => {
      reconcileAutoGray(state.P, m);
      if (settings.autoX) {
        applyAutoX(state.P, m, true, { useShade: settings.autoShade });
      }
      applyAutoShade(state.P, m, settings.autoShade);
      if (settings.autoShade && isSolved(state.P, m.edges)) paintSolvedFaces(state.P, m);
    };
    const before = snapshot();
    syncOne(state.marks);
    for (const m of [...state.undo, ...state.redo]) syncOne(m);
    if (!sameMarks(before, state.marks)) { save(); refresh(); }
    else board.render(state.marks, analyse());
  }
});

$('setting-incremental-hints').checked = settings.incrementalHints;
$('setting-incremental-hints').addEventListener('change', (e) => {
  settings.incrementalHints = e.target.checked;
  store.set('loops_incrementalHints', settings.incrementalHints ? '1' : '0');
});

function renderPaletteUI() {
  const custom = settings.palette === CUSTOM;
  $('palette-group').hidden = !settings.colorLines;
  $('setting-palette').value = settings.palette;
  $('palette-desc').textContent = custom ? 'Colors you pick yourself' : PRESETS.find((p) => p.id === settings.palette).desc;
  $('palette-custom').hidden = !custom;
  const strip = $('palette-strip');
  strip.replaceChildren();
  (custom ? settings.custom : pathColors()).forEach((color, i, all) => {
    const sw = document.createElement('span');
    sw.className = 'swatch';
    sw.style.background = color;
    sw.title = `Color ${i + 1}`;
    if (custom) {
      const input = document.createElement('input');
      input.type = 'color'; input.value = color; input.setAttribute('aria-label', `Color ${i + 1}`);
      input.addEventListener('input', () => { settings.custom[i] = input.value; sw.style.background = input.value; changeCustom(false); });
      sw.append(input);
      if (all.length > MIN_CUSTOM) {
        const x = document.createElement('button');
        x.type = 'button'; x.className = 'swatch-x'; x.textContent = '×'; x.setAttribute('aria-label', `Remove color ${i + 1}`);
        x.addEventListener('click', () => { settings.custom.splice(i, 1); changeCustom(true); });
        sw.append(x);
      }
    }
    strip.append(sw);
  });
  $('palette-add').disabled = custom && settings.custom.length >= MAX_CUSTOM;
}
function changeCustom(redraw) {
  store.set('loops_pathCustom', JSON.stringify(settings.custom));
  board.setOptions(paletteOptions());
  if (redraw) renderPaletteUI();
}
for (const p of [...PRESETS, { id: CUSTOM, name: 'Custom…' }]) $('setting-palette').add(new Option(p.name, p.id));
$('setting-palette').addEventListener('change', (e) => {
  if (e.target.value === CUSTOM && !settings.custom) settings.custom = lightColors(settings.palette, null).slice(0, 8);
  settings.palette = e.target.value;
  store.set('loops_pathPalette', settings.palette);
  changeCustom(true);
});
$('palette-add').addEventListener('click', () => {
  settings.custom.push(PRESETS[0].light.find((c) => !settings.custom.includes(c)) || '#808080');
  changeCustom(true);
});
$('palette-reset').addEventListener('click', () => { settings.custom = PRESETS[0].light.slice(0, 8); changeCustom(true); });
renderPaletteUI();

clearBtn.addEventListener('click', () => {
  if (!clearBtn.classList.contains('danger-btn--confirm')) {
    clearBtn.classList.add('danger-btn--confirm');
    clearBtn.textContent = 'Are you sure?';
    return;
  }
  autoGrace.cancel();
  progress.clearAllProgress();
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
  onFull: onStorageFull,
  onImported: () => {
    for (const [id, puzzles] of state.loaded.entries()) progress.recordBookSolved({ id, puzzles });
    if (state.book) progress.recordBookSolved(state.book);
    sessionHistory.clear();
    if (state.P) openPuzzle(state.idx);
  },
  toast,
});

$('csv-btn').addEventListener('click', () => $('csv-file').click());
$('csv-file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  let text, puzzles;
  try {
    text = await f.text();
    puzzles = parseCsv(text).map((p) => compile(p));
  } catch {
    toast('Could not read that CSV file.');
    return;
  }
  if (!puzzles.length) { toast('No puzzles found in that file.'); return; }
  const remembered = await rememberFileBookIn(store, f.name, text);
  const id = `file:${f.name}`;
  state.books = state.books.filter((b) => b.id !== id);
  state.books.push({ id, name: f.name, puzzles, count: puzzles.length });
  settingsModal.close();
  await openBook(id, 0);
  if (!remembered.saved) toast(`Loaded "${f.name}" for this session only (browser storage unavailable).`);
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
    if ((state.hint && state.hint.visible) || (!toastEl.hidden && !toastEl.classList.contains('ghost'))) {
      dismissToast();
    }
    return;
  }
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  if (modalManager.isOpen() || board.gesture) return;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
  else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  else if (!mod && !e.altKey && e.key === 'ArrowLeft') step(-1);
  else if (!mod && !e.altKey && e.key === 'ArrowRight') step(1);
});

// Expose a small test/screenshot hook on localhost (used by tools/capture_how_to_images.py)
if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
  window.__loops = {
    get state() { return state; },
    applyHint() {
      if (!state.hint || state.hint.kind !== 'step') return false;
      const item = state.hint.hints[state.hint.index];
      for (const x of item.targets.segOn) { state.marks.edges[x] = 1; state.marks.autoE[x] = 0; }
      for (const x of item.targets.segOff) { state.marks.edges[x] = 2; state.marks.autoE[x] = 0; }
      for (const cell of item.targets.grayWhite || []) {
        const k = state.P.grayAt[cell];
        if (k >= 0) { state.marks.grays[k] = WHITE; state.marks.autoG[k] = 0; }
      }
      for (const cell of item.targets.grayBlack || []) {
        const k = state.P.grayAt[cell];
        if (k >= 0) { state.marks.grays[k] = BLACK; state.marks.autoG[k] = 0; }
      }
      reconcileAuto(state.P, state.marks);
      refresh();
      return true;
    },
    showHint: (opts) => hint(opts),
  };
}

init();
