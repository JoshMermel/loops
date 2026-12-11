// Hint toast DOM renderer and board-overlay coordinator for active hint state.
import { ROLES, describeMarks } from './explain.js';
import { hintClueLabel } from './helptext.js';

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

export function showHintToast({
  el, clearTimer, meta, text, extraLine, usedRoles, P, faceLabels = null, clueLabel = null, hasChain = false, lineLegend = null,
}) {
  clearTimer();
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

  const roleLabel = (r) => (r === 'clue' && clueLabel ? clueLabel : (r === 'clue' && P && P.clues.length ? 'the circle' : (ROLES[r] || r)));
  const legendItems = (usedRoles || []).map((r) => [ROLE_COLORS[r] || 'var(--hint-focus)', roleLabel(r), r]);
  const showChain = Boolean(hasChain || (lineLegend && lineLegend.chain));
  if (showChain) {
    legendItems.push(['var(--hint-problem)', 'imagined path', 'chain']);
    if (lineLegend && lineLegend.segOn) legendItems.push(['var(--color-solved)', 'draw', 'draw']);
    if (lineLegend && lineLegend.segOff) legendItems.push(['var(--color-error)', 'cross out', 'cross']);
  }
  if (faceLabels) {
    if (faceLabels.hasIn) legendItems.push([ROLE_COLORS.faceIn, faceLabels.inLabel, 'faceIn']);
    if (faceLabels.hasOut) legendItems.push([ROLE_COLORS.faceOut, faceLabels.outLabel, 'faceOut']);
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
      else { chip.className = 'chip'; chip.style.setProperty('--chip-bg', bg); }
      item.append(chip, lbl);
      leg.append(item);
    }
    el.append(leg);
  }

  el.hidden = false;
}

export function renderActiveHint({ P, marks, hint: h, analyse, board, showToast }) {
  const item = h.hints[h.index];
  const full = h.stage >= 2;
  const roles = full ? item.roles : item.nudgeRoles;
  const nudgeFaceFocus = item.faces ? (item.faces.nudgeFocus || item.faces.focus || []) : [];
  const nudgeFaces = item.faces && ((item.faces.clue && item.faces.clue.length) || nudgeFaceFocus.length)
    ? { in: [], out: [], clue: item.faces.clue || [], focus: nudgeFaceFocus }
    : null;
  const activeFaces = full ? item.faces : nudgeFaces;
  board.render(marks, analyse(), full
    ? { roles, targets: item.targets, chain: item.chain, faces: activeFaces }
    : { roles, faces: activeFaces });
  const usedRoles = Object.keys(roles).filter((k) => roles[k].length > 0);
  if (activeFaces) {
    if (activeFaces.focus && activeFaces.focus.length && !usedRoles.includes('focus')) usedRoles.push('focus');
    if (activeFaces.clue && activeFaces.clue.length && !usedRoles.includes('clue')) usedRoles.push('clue');
    if (activeFaces.problem && activeFaces.problem.length && !usedRoles.includes('problem')) usedRoles.push('problem');
  }
  const clueLabel = hintClueLabel(P, h.rule, roles, activeFaces);
  const hasTargetIn = Boolean(item.targets && item.targets.faceIn && item.targets.faceIn.length);
  const hasTargetOut = Boolean(item.targets && item.targets.faceOut && item.targets.faceOut.length);
  const hasFaceIn = Boolean((item.faces && item.faces.in && item.faces.in.length) || hasTargetIn);
  const hasFaceOut = Boolean((item.faces && item.faces.out && item.faces.out.length) || hasTargetOut);
  const faceLabels = full && (hasFaceIn || hasFaceOut)
    ? {
        hasIn: hasFaceIn,
        hasOut: hasFaceOut,
        inLabel: (item.faces && !item.faces.anchored && !hasTargetIn && !hasTargetOut) ? 'Side A' : 'Inside',
        outLabel: (item.faces && !item.faces.anchored && !hasTargetIn && !hasTargetOut) ? 'Side B' : 'Outside',
      }
    : null;
  const count = h.hints.length > 1 ? ` · ${h.index + 1}/${h.hints.length}` : '';
  if (!full) {
    const meta = `${h.tier} · ${h.rule}${count} · where to look`;
    showToast(meta, item.nudge, 'Press Hint again for the full deduction.', usedRoles, null, clueLabel, false);
    return;
  }
  const meta = `${h.tier} · ${h.rule} (cost ${h.weight})${count}`;
  const move = describeMarks(P, item.targets);
  const more = h.hints.length > 1
    ? `Move: ${move}. Press Hint again for another firing of ${h.rule}.`
    : `Move: ${move}.`;
  const hasChain = Boolean(item.chain && item.chain.length);
  const lineLegend = hasChain
    ? {
        chain: true,
        segOn: Boolean(item.targets && item.targets.segOn && item.targets.segOn.length),
        segOff: Boolean(item.targets && item.targets.segOff && item.targets.segOff.length),
      }
    : null;
  showToast(meta, item.text, more, usedRoles, faceLabels, clueLabel, lineLegend);
}
