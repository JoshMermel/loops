// Pure, DOM-free controller for board mark editing, drag/tap gestures, auto-mark grace,
// and undo/redo/reset commits.
import { isSolved, WHITE } from './core.js';
import {
  cycleEdgeMark, toggleEdgeCross, cycleFaceMark, cycleFaceMarkReverse, setFaceGroup,
  cycleGrayLabel, cycleGrayLabelReverse, reconcileAutoGray,
  reconcileAutoX, reconcileAutoShade,
} from './marks.js';
import {
  isGivenEdge, emptyMarks, cloneMarks, sameMarks, isPristine as isPristineMarks, edgeBetween,
} from './session.js';

const faceGraceKey = (P, f) => (
  P.hasVoids && P.faceHoleId && P.faceHoleId[f] >= 0 ? `fh:${P.faceHoleId[f]}`
    : P.faceRep ? `f:${P.faceRep[f]}` : `f:${f}`
);

const isDeadEdge = (P, x) => Boolean(P.deadEdge && P.deadEdge[x]);

export function createGestureController({
  state,
  settings,
  autoGrace,
  isBoardGesturing,
  getBoardInfo,
  getInitialMarks = null,
  save,
  refresh,
  updateButtons,
  onFirstMove,
  onMove,
  onReset,
  onSolved,
  onDeferDone,
}) {
  const reconcileAuto = (P, m) => {
    reconcileAutoGray(P, m);
    const preShade = reconcileAutoX(P, m, settings.autoX, { useShade: settings.autoShade });
    reconcileAutoShade(P, m, settings.autoShade, preShade);
  };

  const freshMarks = (P) => {
    if (getInitialMarks) {
      const init = getInitialMarks(P);
      if (init) return init;
    }
    const m = emptyMarks(P);
    reconcileAuto(P, m);
    return m;
  };

  const snapshot = () => cloneMarks(state.marks);
  const isPristine = (m, P = state.P) => isPristineMarks(m, P);
  const isAtResetState = (m = state.marks, P = state.P) => {
    if (getInitialMarks) {
      const init = getInitialMarks(P);
      if (init) return sameMarks(m, init);
    }
    return isPristineMarks(m, P);
  };

  const isAutoX = (m, x) => {
    const info = getBoardInfo();
    return m.edges[x] === 2 && (
      !!m.autoE[x]
      || Boolean(settings.autoX && info && info.impliedX && info.impliedX[x])
    );
  };

  const isAutoFace = (m, f) => {
    const info = getBoardInfo();
    return m.faces[f] !== 0 && (
      !!m.autoF[f]
      || Boolean(settings.autoShade && info && info.impliedShade && info.impliedShade[f] === m.faces[f])
    );
  };

  // Save + markSolved lifecycle: refresh() handles immediate wins outside a gesture, endGesture()
  // commits undo/save/solved when a drag/tap finishes, and commitAutoGrace() commits deferred auto-marks.
  function commitAutoGrace({ force = false } = {}) {
    if (!state.P || !state.marks) return true;
    if (!force && isBoardGesturing()) return false;
    reconcileAuto(state.P, state.marks);
    save();
    refresh();
    if (state.pending) state.pending = snapshot();
    if (state.solved) onSolved();
    return true;
  }

  const flushAuto = (exceptKey = null) => autoGrace.flush(exceptKey);
  const cancelAutoGrace = () => autoGrace.cancel();
  const isAutoGracePending = () => autoGrace.isPending();

  function startGesture() {
    state.pending = snapshot();
    state.dragStack = [];
  }

  function beginDrag() {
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
  }

  function cycleGray(cell, reverse = false) {
    const P = state.P, m = state.marks;
    const key = `g:${cell}`;
    flushAuto(key);
    const applyCycle = (arr, autoArr, idx) => {
      if (arr[idx] && autoArr && autoArr[idx]) return;
      const prev = arr[idx];
      const next = reverse ? cycleGrayLabelReverse(prev) : cycleGrayLabel(prev);
      arr[idx] = next;
      if (autoArr) autoArr[idx] = 0;
      const defer = !reverse && prev === 0 && next === WHITE && (settings.autoX || P.hasGrayTurncoat);
      if (defer) {
        autoGrace.schedule(key, commitAutoGrace);
      } else {
        autoGrace.cancel();
        reconcileAuto(P, m);
      }
      refresh();
      if (onMove) onMove();
    };
    const k = P.grayAt ? P.grayAt[cell] : -1;
    if (k >= 0) { applyCycle(m.grays, m.autoG, k); return; }
    const sk = P.shGrayAt ? P.shGrayAt[cell] : -1;
    if (sk >= 0 && m.shGrays) { applyCycle(m.shGrays, m.autoSG, sk); return; }
    const tk = P.tcGrayAt ? P.tcGrayAt[cell] : -1;
    if (tk >= 0 && m.tcGrays) applyCycle(m.tcGrays, m.autoTCG, tk);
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
    // Brief grace period on empty -> line so double-tapping to place an X doesn't flash Auto-X / Auto-Shade / .done dimming
    const isTapToLine = prev === 0 && next === 1 && !isSolved(P, m.edges);
    if (isTapToLine && onDeferDone) onDeferDone();
    const defer = isTapToLine && (settings.autoX || settings.autoShade || P.hasGrayTurncoat);
    if (defer) {
      autoGrace.schedule(key, commitAutoGrace);
    } else {
      autoGrace.cancel();
      reconcileAuto(P, m);
    }
    refresh();
    if (onMove) onMove();
  }

  function toggleEdge(x) {
    const P = state.P, m = state.marks;
    flushAuto();
    if (x < 0 || P.edgeA[x] < 0 || isDeadEdge(P, x) || isAutoX(m, x) || isGivenEdge(P, x)) return;
    m.edges[x] = toggleEdgeCross(m.edges[x]);
    m.autoE[x] = 0;
    reconcileAuto(P, m);
    refresh();
    if (onMove) onMove();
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
    if (onMove) onMove();
  }

  function paintFaceStep(f) {
    const P = state.P, m = state.marks;
    const val = state.facePaintVal;
    if (val === null || val === undefined || f < 0 || f >= m.faces.length) return;
    if (P.hasVoids && P.faceExterior[f]) return;
    if (autoGrace.isPending()) {
      autoGrace.cancel();
      reconcileAuto(P, m);
      refresh();
    }
    if (isAutoFace(m, f) || m.faces[f] === val) return;
    setFaceGroup(P, m, f, val, 0);
    reconcileAuto(P, m);
    refresh();
    if (onMove) onMove();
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
    if (onMove) onMove();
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
    if (onMove) onMove();
  }

  function undoDragStep() {
    if (!state.dragStack.length) return;
    autoGrace.cancel();
    state.marks = state.dragStack.pop();
    refresh();
  }

  function discardGesture() {
    autoGrace.cancel();
    state.pending = null;
    state.dragStack = [];
    state.facePaintVal = null;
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
      if (onFirstMove) onFirstMove();
    }
    autoGrace.flushIfMissed();
    if (state.solved) onSolved();
    updateButtons();
  }

  function undo() {
    if (!state.undo.length) return;
    autoGrace.cancel();
    state.redo.push(snapshot());
    state.marks = state.undo.pop();
    reconcileAuto(state.P, state.marks);
    save();
    refresh({ fromUndoRedo: true });
  }

  function redo() {
    if (!state.redo.length) return;
    autoGrace.cancel();
    state.undo.push(snapshot());
    state.marks = state.redo.pop();
    reconcileAuto(state.P, state.marks);
    save();
    refresh({ fromUndoRedo: true });
  }

  function reset() {
    const base = freshMarks(state.P);
    if (sameMarks(state.marks, base)) return;
    autoGrace.cancel();
    state.undo.push(snapshot());
    state.redo = [];
    state.marks = base;
    save();
    refresh();
    if (onReset) onReset();
  }

  const boardCallbacks = () => ({
    onStart: startGesture,
    onBeginDrag: beginDrag,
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
    onUndoStep: undoDragStep,
    onEnd: (cancelled) => endGesture(cancelled),
  });

  return {
    reconcileAuto,
    freshMarks,
    snapshot,
    isPristine,
    isAtResetState,
    commitAutoGrace,
    flushAuto,
    cancelAutoGrace,
    isAutoGracePending,
    startGesture,
    beginDrag,
    cycleGray,
    cycleEdge,
    toggleEdge,
    cycleFace,
    paintFaceStep,
    canExtendTip,
    dragStep,
    crossStep,
    undoDragStep,
    discardGesture,
    endGesture,
    undo,
    redo,
    reset,
    boardCallbacks,
  };
}
