// Worker-only hint explanations for generic loop, connectivity, parity-pocket, checkerboard, and symmetry rules.
import { E_ON, edgeCells } from '../logic.js';
import { cellName, edgeName, describeMarks } from '../hintcheck.js';
import { plural, joinList, findCloseTarget } from './shared.js';

export function explainTopologyStep(P, { rule, info, targets, roles, nudgeRoles, ann }) {
  let faces = null;
  let checker = false;
  let text = '';
  let nudge = '';

  switch (rule) {
    case 'deadEnd': {
      const c = info.cell;
      roles.focus.push(c);
      nudgeRoles.focus.push(c);
      nudge = `Look at ${cellName(P, c)} — count how many exits it has left.`;
      text = `${cellName(P, c)} has only one available exit left, so the loop cannot pass through it (cross out ${joinList(targets.segOff.map((x) => edgeName(P, x)))}).`;
      return { text, nudge };
    }
    case 'forcedExits': {
      const c = info.cell;
      roles.focus.push(c);
      nudgeRoles.focus.push(c);
      for (const x of info.edges || []) {
        const [a, b] = edgeCells(P, x);
        roles.exit.push(a === c ? b : a);
      }
      nudge = `Look at ${cellName(P, c)} — it is on the loop, so count how many available exits it has left.`;
      text = `${cellName(P, c)} is on the loop and has only two exits left, so it must use ${joinList(targets.segOn.map((x) => edgeName(P, x)))}.`;
      return { text, nudge };
    }
    case 'noEarlyClose': {
      roles.path.push(info.a, info.b);
      nudgeRoles.path.push(info.a, info.b);
      nudge = `Look at ${cellName(P, info.a)} and ${cellName(P, info.b)} — check if they are both ends of the same open path.`;
      const tgt = findCloseTarget(P, info);
      if (tgt) {
        if (tgt.faces) faces = tgt.faces;
        if (tgt.cells && tgt.cells.length) {
          roles.clue.push(...tgt.cells);
          nudgeRoles.clue.push(...tgt.cells);
        }
        text = `${cellName(P, info.a)} and ${cellName(P, info.b)} are the two ends of the same open path, and closing them with ${edgeName(P, info.edge)} would leave ${tgt.label} unsatisfied — so ${edgeName(P, info.edge)} must be off.`;
      } else {
        text = `${cellName(P, info.a)} and ${cellName(P, info.b)} are the two ends of the same open path while other loop cells lie outside it, so ${edgeName(P, info.edge)} cannot connect them.`;
      }
      return { text, nudge, faces };
    }
    case 'samePathExits': {
      roles.focus.push(info.cell);
      roles.path.push(info.a, info.b);
      nudgeRoles.focus.push(info.cell);
      nudgeRoles.path.push(info.a, info.b);
      nudge = `Look at ${cellName(P, info.cell)} and the two ends of the same path (${cellName(P, info.a)} and ${cellName(P, info.b)}) — avoid closing the loop early.`;
      text = `${cellName(P, info.cell)} is on the loop with three exits, and two of them (${cellName(P, info.a)} and ${cellName(P, info.b)}) lead to the ends of one path; using both would close the loop early, so it must take ${edgeName(P, info.edge)}.`;
      return { text, nudge };
    }
    case 'closingCell': {
      roles.focus.push(info.cell);
      roles.path.push(info.a, info.b);
      nudgeRoles.focus.push(info.cell);
      nudgeRoles.path.push(info.a, info.b);
      const tgt = findCloseTarget(P, info);
      if (tgt) {
        if (tgt.cells) { roles.problem.push(...tgt.cells); nudgeRoles.clue.push(...tgt.cells); }
        if (tgt.faces) {
          faces = { anchored: true, in: [], out: [], clue: [], focus: [], problem: [] };
          for (const f of tgt.faces.in || []) faces.in.push(f);
          for (const f of tgt.faces.out || []) faces.out.push(f);
          for (const f of tgt.faces.problem || []) faces.problem.push(f);
        }
        nudge = `Look at ${cellName(P, info.cell)} — check what happens to ${tgt.shortLabel || tgt.label} if the loop passes through it between ${cellName(P, info.a)} and ${cellName(P, info.b)}.`;
        text = `${cellName(P, info.cell)} has only two exits left, and both lead to the ends of one path (${cellName(P, info.a)} and ${cellName(P, info.b)}): using it would close the loop early and leave ${tgt.label} unsatisfied, so cross out ${joinList(targets.segOff.map((x) => edgeName(P, x)))}.`;
      } else {
        nudge = `Look at ${cellName(P, info.cell)} — check what happens if the loop passes through it between ${cellName(P, info.a)} and ${cellName(P, info.b)}.`;
        text = `${cellName(P, info.cell)} has only two exits left, and both lead to the ends of one path (${cellName(P, info.a)} and ${cellName(P, info.b)}): using it would close the loop early, so cross out ${joinList(targets.segOff.map((x) => edgeName(P, x)))}.`;
      }
      return { text, nudge, faces };
    }
    case 'midNoEarlyClose': {
      const m = P.hasMidloop && info.dotIdx !== undefined ? P.midloop[info.dotIdx] : null;
      const loc = m ? (m.dir === 'C' ? cellName(P, m.cell) : `${cellName(P, m.a)}–${cellName(P, m.b)}`) : '';
      if (m) {
        if (m.dir === 'C') { roles.clue.push(m.cell); nudgeRoles.clue.push(m.cell); }
        else { roles.clue.push(m.a, m.b); nudgeRoles.clue.push(m.a, m.b); }
      }
      nudge = `Look at the Mid-loop dot at ${loc}.`;
      const tgt = findCloseTarget(P, info);
      const offStr = describeMarks(P, targets);
      if (tgt) {
        if (tgt.faces) faces = tgt.faces;
        if (tgt.cells && tgt.cells.length) roles.clue.push(...tgt.cells);
        text = `Extending the Mid-loop dot at ${loc} one step further on both sides would close the loop early before ${tgt.label} is satisfied, so ${offStr}.`;
      } else {
        text = `Extending the Mid-loop dot at ${loc} one step further on both sides would close into a separate mini-loop, so ${offStr}.`;
      }
      return { text, nudge, faces };
    }
    case 'corridorNoEarlyClose': {
      roles.area.push(...info.cells);
      nudgeRoles.area.push(...info.cells);
      if (info.closed) {
        nudge = `Look at the isolated ring of two-exit corners (${joinList(info.cells.map((k) => cellName(P, k)))}) — check what happens if the loop enters it.`;
        text = `The isolated ring of two-exit corners (${joinList(info.cells.map((k) => cellName(P, k)))}) has no exits out: entering it would close a separate mini-loop, so ${describeMarks(P, targets)}.`;
      } else {
        roles.path.push(info.a, info.b);
        nudgeRoles.path.push(info.a, info.b);
        const tgt = findCloseTarget(P, info);
        const why = tgt ? `before ${tgt.shortLabel || tgt.label} is satisfied` : 'while other loop cells lie outside it';
        nudge = `Look at the narrow corridor between ${cellName(P, info.a)} and ${cellName(P, info.b)} — check what happens to the loop if it enters.`;
        text = `The forced corridor (${joinList(info.cells.map((k) => cellName(P, k)))}) only connects the two ends of one open path (${cellName(P, info.a)} and ${cellName(P, info.b)}) ${why}: entering it would close the loop early, so ${describeMarks(P, targets)}.`;
      }
      return { text, nudge };
    }
    case 'twoEndsJoin': {
      roles.area.push(...(info.area || []));
      roles.path.push(info.u, info.v, info.uFar, info.vFar);
      nudgeRoles.area.push(...(info.area || []));
      nudgeRoles.path.push(info.u, info.v, info.uFar, info.vFar);
      const uTag = ann.cell(info.u);
      const vTag = ann.cell(info.v);
      nudge = 'Look at the highlighted area and count the open ends entering it.';
      text = `The highlighted area has only two open ends (${uTag} and ${vTag}), so they must connect inside it; that joins their far ends into one path, so the marked edge cannot close them early.`;
      return { text, nudge };
    }
    case 'chokepoint':
    case 'chokepointArea': {
      const [a, b] = edgeCells(P, info.edge);
      roles.focus.push(a, b);
      roles.area.push(...(info.area || []));
      nudgeRoles.focus.push(a, b);
      nudgeRoles.area.push(...(info.area || []));
      if (info.trapEnds && info.trapEnds.length) {
        roles.path.push(...info.trapEnds);
        nudgeRoles.path.push(...info.trapEnds);
      }
      if (info.cut !== undefined && info.cut >= 0) roles.problem.push(info.cut);
      const act = info.hyp === E_ON ? `Drawing ${edgeName(P, info.edge)}` : `Without ${edgeName(P, info.edge)},`;
      const res = info.hyp === E_ON ? `cross out ${edgeName(P, info.edge)}` : `draw ${edgeName(P, info.edge)}`;
      nudge = `Look at ${edgeName(P, info.edge)} and the highlighted area.`;
      if (info.trapKind === 'samePathCut' && info.trapEnds && info.trapEnds.length === 1) {
        const endNm = cellName(P, info.trapEnds[0]);
        const cutNm = cellName(P, info.cut);
        text = info.hyp === E_ON
          ? `Drawing ${edgeName(P, info.edge)} traps open end ${endNm} behind ${cutNm} — the other end of its own path — forcing a mini-loop. So ${res}.`
          : `Without ${edgeName(P, info.edge)}, open end ${endNm} would be trapped behind ${cutNm} — the other end of its own path — forcing a mini-loop. So ${res}.`;
      } else if (info.trapKind === 'samePathTwoEnds' && info.trapEnds && info.trapEnds.length === 2) {
        const e1 = cellName(P, info.trapEnds[0]), e2 = cellName(P, info.trapEnds[1]);
        const cutNm = cellName(P, info.cut);
        text = info.hyp === E_ON
          ? `Drawing ${edgeName(P, info.edge)} traps both ends of the same path (${e1} and ${e2}) behind ${cutNm}, forcing a mini-loop. So ${res}.`
          : `Without ${edgeName(P, info.edge)}, both ends of the same path (${e1} and ${e2}) would be trapped behind ${cutNm}, forcing a mini-loop. So ${res}.`;
      } else if (info.kind === 'disconnected') {
        text = info.hyp === E_ON
          ? `Drawing ${edgeName(P, info.edge)} seals off the highlighted area with no exits left to connect to the rest of the loop, so ${res}.`
          : `Without ${edgeName(P, info.edge)}, the highlighted area would be sealed off with no exits left to connect to the rest of the loop, so ${res}.`;
      } else {
        text = info.hyp === E_ON
          ? `${act} leaves the highlighted area touching the rest of the board only at ${cellName(P, info.cut)} — not enough exits for a single loop to enter and leave, so its segments can't connect to the rest of the loop (${res}).`
          : `${act} the highlighted area would only touch the rest of the board at ${cellName(P, info.cut)} — not enough exits for a single loop to enter and leave, so ${res}.`;
      }
      return { text, nudge };
    }
    case 'checkerPocket':
    case 'checkerParity': {
      checker = true;
      roles.area.push(...(info.area || []));
      nudgeRoles.area.push(...(info.area || []));
      if (info.mode === 'hyp') {
        const [a, b] = edgeCells(P, info.edge);
        roles.focus.push(a, b);
        nudgeRoles.focus.push(a, b);
        nudge = `Look at ${edgeName(P, info.edge)} and check checkerboard parity inside the highlighted area.`;
        const hypTxt = info.hyp === E_ON ? `drawing ${edgeName(P, info.edge)}` : `crossing out ${edgeName(P, info.edge)}`;
        const resTxt = info.hyp === E_ON ? `cross out ${edgeName(P, info.edge)}` : `draw ${edgeName(P, info.edge)}`;
        text = `Checkerboard parity: ${hypTxt} would seal the highlighted area with mismatched dot counts (light needs ${info.needLight} ends, dark needs ${info.needDark}); therefore ${resTxt}.`;
      } else {
        for (const x of [...targets.segOn, ...targets.segOff]) {
          const [a, b] = edgeCells(P, x);
          roles.focus.push(a, b);
        }
        nudge = 'Check checkerboard parity in the highlighted area and count how many extra ends one color must send across its border.';
        if (info.diff === 0) {
          text = `Checkerboard parity in the highlighted area: light and dark dots both need ${info.needLight} more ends, so border exits must stay balanced — ${describeMarks(P, targets)}.`;
        } else {
          const maj = info.diff > 0 ? 'light' : 'dark';
          const min = info.diff > 0 ? 'dark' : 'light';
          const d = Math.abs(info.diff);
          text = `Checkerboard parity in the highlighted area: light dots need ${info.needLight} more ends vs. ${info.needDark} for dark, so ${d} more segment${d === 1 ? '' : 's'} must leave from ${maj} dots than ${min} — ${describeMarks(P, targets)}.`;
        }
      }
      return { text, nudge, checker };
    }
    case 'parityPocket':
    case 'parityForces': {
      const [a, b] = edgeCells(P, info.edge);
      roles.focus.push(a, b);
      roles.area.push(...(info.area || []));
      roles.path.push(...(info.ends || []));
      nudgeRoles.focus.push(a, b);
      nudgeRoles.area.push(...(info.area || []));
      nudge = `Look at ${edgeName(P, info.edge)} and the highlighted area — check the open-end parity inside.`;
      const hypTxt = info.hyp === E_ON ? `drawing ${edgeName(P, info.edge)}` : `crossing out ${edgeName(P, info.edge)}`;
      const resTxt = info.hyp === E_ON ? `cross out ${edgeName(P, info.edge)}` : `draw ${edgeName(P, info.edge)}`;
      text = `If you tried ${hypTxt}, the highlighted area would be sealed off with ${plural(info.ends.length, 'open end')} (odd, so they can't all pair up); therefore ${resTxt}.`;
      return { text, nudge };
    }
    case 'symmetry': {
      const symName = info.sym === 'flipH' ? 'left-right mirror symmetry'
        : info.sym === 'flipV' ? 'top-bottom mirror symmetry'
          : info.sym === 'rot180' ? '180° rotational symmetry'
            : info.sym === 'transpose' ? 'diagonal symmetry'
              : info.sym === 'antiTranspose' ? 'anti-diagonal symmetry'
                : info.sym === 'rot90' ? '90° rotational symmetry'
                  : 'exact symmetry';
      if (info.kind === 'copy') {
        if (info.src !== undefined) {
          const [a, b] = edgeCells(P, info.src);
          const [c, d] = edgeCells(P, info.dst);
          roles.clue.push(a, b);
          roles.focus.push(c, d);
          nudgeRoles.clue.push(a, b);
          nudgeRoles.focus.push(c, d);
          nudge = `This puzzle has ${symName} — compare ${edgeName(P, info.src)} with its symmetric partner ${edgeName(P, info.dst)}.`;
          text = `Because this puzzle has ${symName} and a unique solution, the loop must share that symmetry: matching ${edgeName(P, info.src)}, ${describeMarks(P, targets)}.`;
        } else {
          roles.clue.push(info.srcCell);
          roles.focus.push(info.dstCell);
          nudgeRoles.clue.push(info.srcCell);
          nudgeRoles.focus.push(info.dstCell);
          nudge = `This puzzle has ${symName} — compare ${cellName(P, info.srcCell)} with its symmetric partner ${cellName(P, info.dstCell)}.`;
          text = `Because this puzzle has ${symName} and a unique solution, matching ${cellName(P, info.srcCell)}, ${describeMarks(P, targets)}.`;
        }
      } else if (info.kind === 'center') {
        roles.focus.push(...(info.cells || []));
        nudgeRoles.focus.push(...(info.cells || []));
        nudge = 'This puzzle has 180° rotational symmetry — look at the center intersection.';
        text = `Because this puzzle has 180° rotational symmetry and a unique solution, the loop must wrap around the center without passing through it, so ${describeMarks(P, targets)}.`;
      } else if (info.kind === 'axisEdge') {
        roles.focus.push(...(info.cells || []));
        nudgeRoles.focus.push(...(info.cells || []));
        nudge = `This puzzle has ${symName} — look along the center mirror line.`;
        text = `Because this puzzle has ${symName} and a unique solution, the loop cannot run along the mirror line without branching, so ${describeMarks(P, targets)}.`;
      } else if (info.kind === 'diagPair') {
        roles.focus.push(info.cell);
        nudgeRoles.focus.push(info.cell);
        nudge = `This puzzle has ${symName} — look at ${cellName(P, info.cell)} on the diagonal axis.`;
        text = `Because this puzzle has ${symName} and a unique solution, any loop turn at diagonal intersection ${cellName(P, info.cell)} must use a mirror-image pair of exits, so ${describeMarks(P, targets)}.`;
      } else if (info.kind === 'twoCrossings') {
        roles.clue.push(...(info.onCells || []));
        roles.focus.push(...(info.cells || []));
        nudgeRoles.clue.push(...(info.onCells || []));
        nudgeRoles.focus.push(...(info.cells || []));
        nudge = `This puzzle has ${symName} — count how many times the loop crosses the mirror axis.`;
        text = `Because this puzzle has ${symName} and a unique solution, the single loop must cross the mirror axis exactly twice (${info.onCount} crossings already known), so ${describeMarks(P, targets)}.`;
      } else if (info.kind === 'orbitClose') {
        const [a, b] = edgeCells(P, info.edge);
        roles.focus.push(a, b);
        for (const oe of info.orbit || []) {
          const [u, v] = edgeCells(P, oe);
          if (oe !== info.edge) roles.path.push(u, v);
        }
        nudgeRoles.focus.push(a, b);
        if (info.reason === 'branch') {
          roles.problem.push(info.branchCell);
          nudge = `This puzzle has ${symName} — look at ${edgeName(P, info.edge)} and its symmetric twin.`;
          text = `Because this puzzle has ${symName} and a unique solution, drawing ${edgeName(P, info.edge)} would also force its symmetric twin, creating a 3-way branch at ${cellName(P, info.branchCell)}; therefore ${describeMarks(P, targets)}.`;
        } else {
          nudge = `This puzzle has ${symName} — look at ${edgeName(P, info.edge)} and its symmetric twin${(info.orbit || []).length > 2 ? 's' : ''}.`;
          text = `Because this puzzle has ${symName} and a unique solution, drawing ${edgeName(P, info.edge)} together with its symmetric twin${(info.orbit || []).length > 2 ? 's' : ''} would close a loop early without visiting the rest of the board; therefore ${describeMarks(P, targets)}.`;
        }
      }
      return { text, nudge };
    }
    default:
      return null;
  }
}
