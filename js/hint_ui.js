// Hint toast DOM renderer and board-overlay coordinator for active hint state.
import { edgeCells } from './logic.js';
import { ROLES, describeMarks } from './hintcheck.js';
import { hintClueLabel } from './helptext.js';

/** Rules whose compact local proof or multi-clue interaction benefits from a dashed focus-box frame. */
export const FOCUS_BOX_RULES = new Set([
  // Tight local contradiction proofs (all puzzle types)
  'imagineLocal', 'imagineTrace', 'imagineChain',
  // Masyu multi-clue local interactions
  'blackSandwich', 'blackTwoDiagWhites', 'blackDiagWhite',
  'whiteCornerPinch', 'whiteDeadEndPinch', 'boxStrand', 'graySameDiag',
  // Slitherlink & Block Slitherlink multi-clue interactions
  'slitherPair', 'slither23', 'slitherDiag32', 'slitherCornerDiag3',
  'blockPair', 'blockCornerSplit', 'blockDiagTransfer',
  // Mid-loop, Geradeweg, Shingoki & Balance Loop pair/conflict interactions
  'midPair', 'geradePair', 'shingokiPair', 'balancePair',
  'geradeEndConflict', 'balanceEndConflict', 'balanceWhiteNoBox',
  // Corral, Castle Wall & Myopia compact interactions
  'corralSameLine', 'corralSeparate', 'corralDiagShare', 'corralSameLineLink',
  'castleTurnPair', 'castleCrossRay', 'myopiaCommon',
  // Cross-genre hybrid interactions
  'corralThroughSlither3', 'slither3GrayWhite', 'slither3Gerade2',
]);

/**
 * Compute a tight dashed focus bounding box (`{ minR, maxR, minC, maxC }` in dot coords) for
 * compact local `imagine*` proofs and multi-clue interaction rules. Returns `null` when the rule
 * is not eligible, covers only a single dot, exceeds 3×3 (or 4×2) squares, or fills ≥60% of the board.
 */
export function computeHintFocusBox(P, rule, item) {
  if (!P || !item || !FOCUS_BOX_RULES.has(rule)) return null;
  let minR = Infinity, maxR = -Infinity, minC = Infinity, maxC = -Infinity;
  const addCell = (i) => {
    if (i < 0 || i >= P.N) return;
    const r = (i / P.cols) | 0, c = i % P.cols;
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    if (c < minC) minC = c;
    if (c > maxC) maxC = c;
  };
  const addEdge = (x) => {
    if (x < 0 || x >= P.numEdges) return;
    const [a, b] = edgeCells(P, x);
    addCell(a);
    addCell(b);
  };
  const addFace = (f) => {
    const fr = P.rows - 1, fc = P.cols - 1;
    if (f < 0 || f >= fr * fc) return;
    const r = (f / fc) | 0, c = f % fc;
    addCell(r * P.cols + c);
    addCell((r + 1) * P.cols + (c + 1));
  };

  for (const list of Object.values(item.roles || {})) {
    for (const i of list || []) addCell(i);
  }
  for (const x of item.chain || []) addEdge(x);
  if (item.hyp) {
    if (item.hyp.edge >= 0) addEdge(item.hyp.edge);
    if (item.hyp.grayCell >= 0) addCell(item.hyp.grayCell);
  }
  if (item.targets) {
    for (const x of item.targets.segOn || []) addEdge(x);
    for (const x of item.targets.segOff || []) addEdge(x);
    for (const i of item.targets.grayWhite || []) addCell(i);
    for (const i of item.targets.grayBlack || []) addCell(i);
    for (const f of item.targets.faceIn || []) addFace(f);
    for (const f of item.targets.faceOut || []) addFace(f);
  }
  if (item.faces) {
    for (const f of item.faces.clue || []) addFace(f);
    for (const f of item.faces.focus || []) addFace(f);
    for (const f of item.faces.problem || []) addFace(f);
  }
  if (item.proofBounds) {
    const pb = item.proofBounds;
    if (pb.minR < minR) minR = pb.minR;
    if (pb.maxR > maxR) maxR = pb.maxR;
    if (pb.minC < minC) minC = pb.minC;
    if (pb.maxC > maxC) maxC = pb.maxC;
  }
  for (const anns of [item.annotations, item.hypAnnotations]) {
    for (const a of anns || []) {
      if (a.kind === 'face') addFace(a.id);
      else if (a.kind === 'edge') addEdge(a.id);
      else if (a.kind === 'cell' || a.kind === 'room') addCell(a.id);
    }
  }

  if (!Number.isFinite(minR)) return null;
  const w = maxC - minC;
  const h = maxR - minR;
  if (w === 0 && h === 0) return null;
  const compact = (w <= 3 && h <= 3) || (w <= 4 && h <= 2) || (w <= 2 && h <= 4);
  if (!compact) return null;
  const boardW = Math.max(1, P.cols - 1);
  const boardH = Math.max(1, P.rows - 1);
  if (w === 0 || h === 0) {
    if (Math.max(w, h) >= Math.max(boardW, boardH)) return null;
  } else if (w * h >= boardW * boardH * 0.6) {
    return null;
  }
  return { minR, maxR, minC, maxC };
}

const BADGE_RE = /([①-⑫])/g;
const badgeNumOf = (ch) => ch.charCodeAt(0) - 0x245F;

function renderAnnotatedText(container, text, annotations) {
  if (!annotations || !annotations.length || !text) {
    container.textContent = text || '';
    return;
  }
  const toneByNum = new Map();
  for (const a of annotations) toneByNum.set(a.n, a.tone || 'ref');
  const parts = text.split(BADGE_RE);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if ((i & 1) === 1 && part.length === 1) {
      const n = badgeNumOf(part);
      if (toneByNum.has(n)) {
        const tag = document.createElement('span');
        const tone = toneByNum.get(n);
        tag.className = tone === 'step' ? 'hint-tag hint-tag--step' : 'hint-tag';
        tag.textContent = String(n);
        tag.setAttribute('aria-label', `marker ${n}`);
        container.append(tag);
        continue;
      }
    }
    container.append(document.createTextNode(part));
  }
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
  sideA: 'var(--hint-side-a)',
  sideB: 'var(--hint-side-b)',
};

export function showHintToast({
  el, clearTimer, meta, text, extraLine, usedRoles, P, faceLabels = null, clueLabel = null, hasChain = false, lineLegend = null, toggleButton = null, applyButton = null, checker = false, annotations = null,
}) {
  clearTimer();
  el.className = 'toast hint below';
  el.innerHTML = '';

  const m = document.createElement('div');
  m.className = 'hint-meta';
  m.textContent = meta;
  el.append(m);

  const body = document.createElement('div');
  renderAnnotatedText(body, text, annotations);
  el.append(body);

  if (extraLine || toggleButton || applyButton) {
    const row = document.createElement('div');
    row.className = 'hint-more-row';
    if (extraLine) {
      const more = document.createElement('span');
      more.className = 'hint-more';
      more.textContent = extraLine;
      row.append(more);
    }
    if (toggleButton || applyButton) {
      const actions = document.createElement('span');
      actions.className = 'hint-actions';
      if (toggleButton) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'hint-toggle';
        btn.textContent = toggleButton.label;
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleButton.onClick();
        });
        actions.append(btn);
      }
      if (applyButton) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'hint-toggle hint-toggle--apply';
        btn.textContent = applyButton.label;
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          applyButton.onClick();
        });
        actions.append(btn);
      }
      row.append(actions);
    }
    el.append(row);
  }

  const roleLabel = (r) => (r === 'clue' && clueLabel ? clueLabel : (r === 'clue' && P && P.clues.length ? 'the circle' : (ROLES[r] || r)));
  const legendItems = [];
  for (const r of usedRoles || []) {
    if (r === 'area' && checker) {
      legendItems.push(['var(--hint-checker-light)', 'light dot', 'checkerLight']);
      legendItems.push(['var(--hint-checker-dark)', 'dark dot', 'checkerDark']);
    } else {
      legendItems.push([ROLE_COLORS[r] || 'var(--hint-focus)', roleLabel(r), r]);
    }
  }
  const showChain = Boolean(hasChain || (lineLegend && lineLegend.chain));
  if (showChain) {
    legendItems.push(['var(--hint-problem)', 'imagined path', 'chain']);
    if (lineLegend && lineLegend.segOn) legendItems.push(['var(--color-solved)', 'draw', 'draw']);
    if (lineLegend && lineLegend.segOff) legendItems.push(['var(--color-error)', 'cross out', 'cross']);
  }
  if (lineLegend && lineLegend.prereqX) {
    legendItems.push(['', 'blocked by current marks', 'prereqX']);
  }
  if (lineLegend && lineLegend.flowFlip) {
    legendItems.push(['', 'flips shade', 'flowFlip']);
  }
  if (lineLegend && lineLegend.flowSame) {
    legendItems.push(['', 'same shade', 'flowSame']);
  }
  if (faceLabels) {
    const inColor = faceLabels.relative ? ROLE_COLORS.sideA : ROLE_COLORS.faceIn;
    const outColor = faceLabels.relative ? ROLE_COLORS.sideB : ROLE_COLORS.faceOut;
    if (faceLabels.hasIn) legendItems.push([inColor, faceLabels.inLabel, faceLabels.relative ? 'sideA' : 'faceIn']);
    if (faceLabels.hasOut) legendItems.push([outColor, faceLabels.outLabel, faceLabels.relative ? 'sideB' : 'faceOut']);
  }
  if (legendItems.length) {
    const leg = document.createElement('div');
    leg.className = 'hint-legend';
    for (const [bg, lbl, roleKey] of legendItems) {
      const item = document.createElement('span');
      const chip = document.createElement('span');
      if (roleKey === 'problem') chip.className = 'chip chip--problem';
      else if (roleKey === 'chain') chip.className = 'chip chip--chain';
      else if (roleKey === 'draw') chip.className = 'chip chip--draw';
      else if (roleKey === 'cross') { chip.className = 'chip chip--cross'; chip.textContent = '✕'; }
      else if (roleKey === 'prereqX') { chip.className = 'chip chip--prereq-x'; chip.textContent = '✕'; }
      else if (roleKey === 'flowFlip') { chip.className = 'chip chip--flow-flip'; chip.textContent = '→'; }
      else if (roleKey === 'flowSame') { chip.className = 'chip chip--flow-same'; chip.textContent = '⇢'; }
      else if (roleKey === 'checkerLight') chip.className = 'chip chip--checker-light';
      else if (roleKey === 'checkerDark') chip.className = 'chip chip--checker-dark';
      else if (roleKey === 'sideA') chip.className = 'chip chip--side-a';
      else if (roleKey === 'sideB') chip.className = 'chip chip--side-b';
      else { chip.className = 'chip'; chip.style.setProperty('--chip-bg', bg); }
      item.append(chip, lbl);
      leg.append(item);
    }
    el.append(leg);
  }

  el.hidden = false;
}

/** Format hint toast header & repeat label according to `showDebug` (raw rule ID & cost vs player-friendly name). */
export function formatHintHeader(h, { showDebug = false, full = true, count = '' } = {}) {
  const friendly = h.ruleName || h.rule;
  const hasDistinctName = Boolean(h.ruleName && h.ruleName !== h.rule);
  if (!full) {
    const label = showDebug
      ? (hasDistinctName ? `${h.ruleName} (${h.rule})` : h.rule)
      : friendly;
    return { meta: `${h.tier} · ${label}${count} · where to look`, repeatLabel: showDebug ? h.rule : friendly };
  }
  const label = showDebug
    ? (hasDistinctName ? `${h.ruleName} (${h.rule}, cost ${h.weight})` : `${h.rule} (cost ${h.weight})`)
    : friendly;
  return { meta: `${h.tier} · ${label}${count}`, repeatLabel: showDebug ? h.rule : friendly };
}

export function renderActiveHint({ P, marks, hint: h, analyse, board, showToast, onApply = null, onSkip = null, showDebug = false }) {
  const item = h.hints[h.index];
  if (h.kind === 'bookkeep') {
    const boardHint = { roles: item.roles, targets: item.targets };
    board.render(marks, analyse(), boardHint);
    const meta = `${h.tier} · ${h.ruleName || 'Direct ✕ marks'}`;
    const move = item.moveText || describeMarks(P, item.targets);
    const more = `Marks: ${move}.`;
    const toggleButton = onSkip ? { label: item.skipLabel || 'Skip to move', onClick: () => onSkip() } : null;
    const applyButton = onApply ? { label: item.applyLabel || 'Apply marks', onClick: () => onApply(item) } : null;
    showToast(meta, item.text, more, [], null, null, null, toggleButton, false, null, applyButton);
    return;
  }
  const full = h.stage >= 2;
  const hasCounterfactual = Boolean(full && item.hyp && (
    (item.chain && item.chain.length)
    || (item.roles.problem && item.roles.problem.length)
    || (item.roles.area && item.roles.area.length)
    || (item.faces && item.faces.problem && item.faces.problem.length)
  ));
  const showHyp = hasCounterfactual && Boolean(h.showContradiction);

  let roles;
  if (!full) {
    roles = item.nudgeRoles;
  } else if (hasCounterfactual && !showHyp) {
    // Move-only view: keep clean clue/focus/exit highlights, hide counterfactual problem/area/path clutter
    roles = { ...item.roles, problem: [], area: [], path: [] };
  } else {
    roles = item.roles;
  }

  const nudgeFaceFocus = item.faces ? (item.faces.nudgeFocus || item.faces.focus || []) : [];
  const nudgeFaces = item.faces && ((item.faces.clue && item.faces.clue.length) || nudgeFaceFocus.length)
    ? { in: [], out: [], clue: item.faces.clue || [], focus: nudgeFaceFocus }
    : null;
  let activeFaces;
  if (!full) {
    activeFaces = nudgeFaces;
  } else if (hasCounterfactual && !showHyp && item.faces) {
    activeFaces = { ...item.faces, problem: [] };
  } else {
    activeFaces = item.faces;
  }

  const isChecker = Boolean(item.checker && roles.area && roles.area.length);
  const activeText = !full
    ? item.nudge
    : (showHyp && item.hypText ? item.hypText : item.text);
  const poolAnnotations = !full
    ? (item.annotations || [])
    : (showHyp && item.hypAnnotations ? item.hypAnnotations : (item.annotations || []));
  const activeAnnotations = poolAnnotations.length && activeText
    ? poolAnnotations.filter((a) => activeText.includes(String.fromCharCode(0x245F + a.n)))
    : [];
  const annProp = activeAnnotations.length ? { annotations: activeAnnotations } : {};
  const focusBox = computeHintFocusBox(P, h.rule, item);
  const boxProp = focusBox ? { focusBox } : {};
  const activePrereq = item.prereqOff && item.prereqOff.length ? item.prereqOff : null;
  const prereqProp = activePrereq ? { prereqOff: activePrereq } : {};
  const activeFlowArrows = full && !showHyp && item.flowArrows && item.flowArrows.length
    && (!marks.faces || item.flowArrows.some((a) => a.to >= 0 && !marks.faces[a.to]))
    ? item.flowArrows
    : null;
  const flowProp = activeFlowArrows ? { flowArrows: activeFlowArrows } : {};
  const boardHint = !full
    ? { roles, faces: activeFaces, ...(isChecker ? { checker: true } : {}), ...annProp, ...boxProp, ...prereqProp }
    : showHyp
      ? {
          roles,
          targets: {},
          chain: item.chain,
          hypEdge: item.hyp.edge,
          hypVal: item.hyp.val,
          faces: activeFaces,
          ...(isChecker ? { checker: true } : {}),
          ...annProp,
          ...boxProp,
          ...prereqProp,
        }
      : {
          roles,
          targets: item.targets,
          chain: hasCounterfactual ? [] : item.chain,
          faces: activeFaces,
          ...(isChecker ? { checker: true } : {}),
          ...annProp,
          ...boxProp,
          ...prereqProp,
          ...flowProp,
        };
  board.render(marks, analyse(), boardHint);

  const usedRoles = Object.keys(roles).filter((k) => roles[k].length > 0);
  if (activeFaces) {
    if (activeFaces.focus && activeFaces.focus.length && !usedRoles.includes('focus')) usedRoles.push('focus');
    if (activeFaces.clue && activeFaces.clue.length && !usedRoles.includes('clue')) usedRoles.push('clue');
    if (activeFaces.problem && activeFaces.problem.length && !usedRoles.includes('problem')) usedRoles.push('problem');
  }
  const clueLabel = hintClueLabel(P, h.rule, roles, activeFaces);
  const hasTargetIn = Boolean(!showHyp && item.targets && item.targets.faceIn && item.targets.faceIn.length);
  const hasTargetOut = Boolean(!showHyp && item.targets && item.targets.faceOut && item.targets.faceOut.length);
  const hasFaceIn = Boolean((activeFaces && activeFaces.in && activeFaces.in.length) || hasTargetIn);
  const hasFaceOut = Boolean((activeFaces && activeFaces.out && activeFaces.out.length) || hasTargetOut);
  const relativeSides = Boolean(activeFaces && !activeFaces.anchored && !hasTargetIn && !hasTargetOut);
  const faceLabels = full && (hasFaceIn || hasFaceOut)
    ? {
        hasIn: hasFaceIn,
        hasOut: hasFaceOut,
        relative: relativeSides,
        inLabel: relativeSides ? 'Side A' : 'Inside',
        outLabel: relativeSides ? 'Side B' : 'Outside',
      }
    : null;
  const count = h.hints.length > 1 ? ` · ${h.index + 1}/${h.hints.length}` : '';
  const { meta, repeatLabel } = formatHintHeader(h, { showDebug, full, count });
  const nudgeLegend = activePrereq ? { prereqX: true } : null;
  if (!full) {
    showToast(meta, activeText, 'Press Hint again for the full deduction.', usedRoles, null, clueLabel, nudgeLegend, null, isChecker, activeAnnotations);
    return;
  }
  const move = describeMarks(P, item.targets);
  const more = h.hints.length > 1
    ? `Move: ${move}. Press Hint again for another firing of ${repeatLabel}.`
    : `Move: ${move}.`;
  const showingChain = Boolean(boardHint.chain && boardHint.chain.length);
  const hasFlowFlip = Boolean(activeFlowArrows && activeFlowArrows.some((a) => a.flip));
  const hasFlowSame = Boolean(activeFlowArrows && activeFlowArrows.some((a) => !a.flip));
  const lineLegend = (showingChain || activePrereq || hasFlowFlip || hasFlowSame)
    ? {
        chain: showingChain,
        segOn: showingChain && Boolean(!showHyp && item.targets && item.targets.segOn && item.targets.segOn.length),
        segOff: showingChain && Boolean(!showHyp && item.targets && item.targets.segOff && item.targets.segOff.length),
        prereqX: Boolean(activePrereq),
        flowFlip: hasFlowFlip,
        flowSame: hasFlowSame,
      }
    : null;
  const toggleButton = hasCounterfactual
    ? {
        label: showHyp ? 'Show move' : 'Show contradiction',
        onClick: () => {
          h.showContradiction = !h.showContradiction;
          renderActiveHint({ P, marks, hint: h, analyse, board, showToast, onApply, onSkip, showDebug });
        },
      }
    : null;
  const hasTargets = Boolean(item.targets && (
    (item.targets.segOn && item.targets.segOn.length)
    || (item.targets.segOff && item.targets.segOff.length)
    || (item.targets.faceIn && item.targets.faceIn.length)
    || (item.targets.faceOut && item.targets.faceOut.length)
    || (item.targets.grayWhite && item.targets.grayWhite.length)
    || (item.targets.grayBlack && item.targets.grayBlack.length)
  ));
  const applyButton = onApply && hasTargets
    ? { label: 'Do it for me', onClick: () => onApply(item) }
    : null;
  showToast(meta, activeText, more, usedRoles, faceLabels, clueLabel, lineLegend, toggleButton, isChecker, activeAnnotations, applyButton);
}

/**
 * Dismiss an open hint or toast only on an intentional tap/click outside `exemptSelector`,
 * keeping it open across mobile touch-scrolling, pinch-zooming, pointer cancels, and drag-selections.
 */
export function bindDismissOnTap(doc, win, { exemptSelector, onDismiss, slopPx = 10 }) {
  let down = null;
  const activeIds = new Set();
  let multiTouch = false;

  const isExempt = (target) => Boolean(target && typeof target.closest === 'function' && target.closest(exemptSelector));
  const reset = () => {
    activeIds.clear();
    multiTouch = false;
    down = null;
  };

  const onPointerDown = (e) => {
    if (e.isPrimary !== false) {
      activeIds.clear();
      multiTouch = false;
    }
    const id = e.pointerId ?? 0;
    activeIds.add(id);
    if (activeIds.size > 1 || e.isPrimary === false) {
      multiTouch = true;
      down = null;
      return;
    }
    if (e.button !== undefined && e.button !== 0 && e.button !== 2) {
      down = null;
      return;
    }
    down = {
      id,
      x: e.clientX || 0,
      y: e.clientY || 0,
      moved: false,
      scrolled: false,
      exempt: isExempt(e.target),
    };
  };

  const onPointerMove = (e) => {
    if (!down || (e.pointerId ?? 0) !== down.id || down.moved) return;
    if (Math.hypot((e.clientX || 0) - down.x, (e.clientY || 0) - down.y) > slopPx) down.moved = true;
  };

  const onScroll = () => {
    if (down) down.scrolled = true;
  };

  const onPointerCancel = (e) => {
    const id = e.pointerId ?? 0;
    activeIds.delete(id);
    if (down && down.id === id) down = null;
    if (activeIds.size === 0) multiTouch = false;
  };

  const onPointerUp = (e) => {
    const id = e.pointerId ?? 0;
    activeIds.delete(id);
    const cur = down;
    if (cur && cur.id === id) down = null;
    if (activeIds.size > 0) return;
    if (multiTouch) {
      multiTouch = false;
      return;
    }
    if (!cur || cur.id !== id || cur.moved || cur.scrolled || cur.exempt) return;
    if (isExempt(e.target)) return;
    onDismiss(e);
  };

  doc.addEventListener('pointerdown', onPointerDown, true);
  doc.addEventListener('pointermove', onPointerMove, true);
  doc.addEventListener('pointerup', onPointerUp, true);
  doc.addEventListener('pointercancel', onPointerCancel, true);
  win.addEventListener('scroll', onScroll, { capture: true, passive: true });
  win.addEventListener('blur', reset);

  return () => {
    doc.removeEventListener('pointerdown', onPointerDown, true);
    doc.removeEventListener('pointermove', onPointerMove, true);
    doc.removeEventListener('pointerup', onPointerUp, true);
    doc.removeEventListener('pointercancel', onPointerCancel, true);
    win.removeEventListener('scroll', onScroll, { capture: true });
    win.removeEventListener('blur', reset);
  };
}
