// Worker-only hint explanations for Masyu and Gray-circle rules.
import { DIR_WORD } from '../constants.js';
import { VARIANTS_CANONICAL } from '../variants/index.js';
import { cellName, edgeName, describeMarks } from '../hintcheck.js';
import { EDGE_WORD, joinList, findCloseTarget, describeContradiction } from './shared.js';

export function explainMasyuStep(P, { rule, info, targets, roles, nudgeRoles, ann }) {
  let faces = null;
  let text = '';
  let nudge = '';

  switch (rule) {
    case 'grayMustBeBlack': {
      const c = info.cell;
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      nudge = `Look at the gray circle at ${cellName(P, c)} — check whether the loop can go straight through it on either axis.`;
      const why = info.reason === 'corner'
        ? 'is in a corner and cannot go straight through'
        : info.reason === 'inward'
          ? 'cannot continue straight past its existing segment'
          : 'cannot go straight along either axis';
      text = `The gray circle at ${cellName(P, c)} ${why}, so it cannot be white — it must be a black circle.`;
      return { text, nudge };
    }
    case 'grayMustBeWhite': {
      const c = info.cell;
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      nudge = `Look at the gray circle at ${cellName(P, c)} — check whether it has enough room to extend two straight segments along both axes.`;
      const why = info.reason === 'shortLeg'
        ? `its segment going ${DIR_WORD[info.dir]} cannot continue straight two cells`
        : info.axis === 'both'
          ? 'it lacks room for two straight segments on either axis'
          : `it lacks room for two straight segments ${info.axis === 'v' ? 'vertically' : 'horizontally'}`;
      text = `The gray circle at ${cellName(P, c)} cannot be black because ${why} — it must be a white circle.`;
      return { text, nudge };
    }
    case 'grayWhiteNoTurn': {
      const c = info.cell;
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      if (info.neighborCell >= 0) {
        roles.focus.push(info.neighborCell);
        if (info.farCell >= 0) roles.problem.push(info.farCell);
        nudgeRoles.focus.push(info.neighborCell);
        const nbNm = cellName(P, info.neighborCell);
        const farNm = info.farCell >= 0 ? cellName(P, info.farCell) : '';
        const nbKind = info.isGrayNeighbor ? 'gray circle' : 'white circle';
        const why = info.nbReason === 'white'
          ? `${farNm} is another white circle`
          : info.nbReason === 'straight'
            ? `${farNm} already continues straight`
            : `${farNm} has both turns blocked`;
        const forcePhrase = info.isGrayNeighbor
          ? `make the adjacent gray circle at ${nbNm} go straight (white) with no turn on either side`
          : `force the adjacent white circle at ${nbNm} straight on both sides`;
        const otherPhrase = info.otherBlocked
          ? 'the other axis is blocked'
          : 'the other axis cannot make a valid white-circle turn either';
        nudge = `Look at gray circle ${cellName(P, c)} and the adjacent ${nbKind} at ${nbNm} — could ${cellName(P, c)} go straight as white?`;
        text = `If gray circle ${cellName(P, c)} were white, going straight through ${cellName(P, c)} would ${forcePhrase} (${why}), and ${otherPhrase} — so ${cellName(P, c)} must be a black circle.`;
      } else {
        nudge = `Look at the gray circle at ${cellName(P, c)} — check whether it could satisfy the white-circle turn rule on either axis.`;
        text = `If the gray circle at ${cellName(P, c)} were white, it could not make a required 90° turn on either axis; so it must be a black circle.`;
      }
      return { text, nudge };
    }
    case 'grayCommonEdge': {
      const c = info.cell;
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      nudge = `Look at the gray circle at ${cellName(P, c)} — check which segment(s) are forced whether it ends up white or black.`;
      text = `Whether the gray circle at ${cellName(P, c)} is white or black, it must ${describeMarks(P, targets)}.`;
      return { text, nudge };
    }
    case 'whiteStraight': {
      const c = info.cell;
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      nudge = `Look at the white circle at ${cellName(P, c)} — check which way the loop can pass straight through it.`;
      text = `The white circle at ${cellName(P, c)} cannot go ${info.axis === 'v' ? 'horizontally' : 'vertically'}, so the loop must go straight ${info.axis === 'v' ? 'vertically' : 'horizontally'} through it.`;
      return { text, nudge };
    }
    case 'blackExtend': {
      const c = info.cell;
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      nudge = `Look at the black circle at ${cellName(P, c)} — a segment already leaves it, so check how far straight it must go.`;
      text = `The black circle at ${cellName(P, c)} leaves ${DIR_WORD[info.dir]}, so it must go straight two cells ${DIR_WORD[info.dir]} and cannot exit ${DIR_WORD[info.dir ^ 2]}.`;
      return { text, nudge };
    }
    case 'blackWall': {
      const c = info.cell;
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      nudge = `Look at the black circle at ${cellName(P, c)} — check whether it has room for two straight segments in each direction.`;
      const why = info.nearEdge ? `too close to the ${EDGE_WORD[info.blockedDir]} edge` : `blocked ${DIR_WORD[info.blockedDir]}`;
      text = `The black circle at ${cellName(P, c)} is ${why} to go two straight cells ${DIR_WORD[info.blockedDir]}, so it must go two cells ${DIR_WORD[info.dir]}.`;
      return { text, nudge };
    }
    case 'blackAdjacent': {
      const c = info.cell, o = info.other;
      roles.clue.push(c, o);
      nudgeRoles.clue.push(c, o);
      nudge = `Look at the touching black circles at ${cellName(P, c)} and ${cellName(P, o)} — can the loop connect them?`;
      text = `The touching black circles at ${cellName(P, c)} and ${cellName(P, o)} cannot connect (each must go straight through its neighbor), so ${cellName(P, c)} goes two cells ${DIR_WORD[info.dir]}.`;
      return { text, nudge };
    }
    case 'whiteMustTurn': {
      const c = info.cell;
      roles.clue.push(c);
      roles.focus.push(info.turnEnd);
      roles.path.push(info.straightEnd);
      nudgeRoles.clue.push(c);
      nudge = `Look at the white circle at ${cellName(P, c)} — remember the loop must turn 90° immediately before or after it.`;
      text = `The white circle at ${cellName(P, c)} goes straight through ${cellName(P, info.straightEnd)}, so the loop must turn at ${cellName(P, info.turnEnd)} (cross out ${edgeName(P, info.edge)}).`;
      return { text, nudge };
    }
    case 'blackPerp': {
      const c = info.cell;
      roles.clue.push(c);
      roles.problem.push(info.sideCell);
      nudgeRoles.clue.push(c);
      nudge = `Look at the black circle at ${cellName(P, c)} — check the segments around its neighbors to see which way it can extend.`;
      text = `The black circle at ${cellName(P, c)} cannot enter ${cellName(P, info.sideCell)} (which already has a perpendicular segment), so it must go two cells ${DIR_WORD[info.dir]}.`;
      return { text, nudge };
    }
    case 'whiteBothStraight': {
      const c = info.cell;
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      nudge = `Look at the white circle at ${cellName(P, c)} — check whether one direction would stop it from turning at either end.`;
      text = `If the white circle at ${cellName(P, c)} went ${info.blockedAxis === 'v' ? 'vertically' : 'horizontally'}, both ends would go straight without turning; so it must go straight ${info.axis === 'v' ? 'vertically' : 'horizontally'}.`;
      return { text, nudge };
    }
    case 'threeWhites': {
      roles.clue.push(...info.cells);
      nudgeRoles.clue.push(...info.cells);
      nudge = `Look at the three white circles in a row (${joinList(info.cells.map((i) => cellName(P, i)))}) — can the loop run along the row?`;
      text = `Three white circles in a row (${joinList(info.cells.map((i) => cellName(P, i)))}) cannot go along the row because the middle circle would fail to turn at either end; all three must cross ${info.axis === 'v' ? 'vertically' : 'horizontally'}.`;
      return { text, nudge };
    }
    case 'twoWhitesStraight': {
      roles.clue.push(info.w1, info.w2);
      nudgeRoles.clue.push(info.w1, info.w2);
      nudge = `Look at the touching white circles at ${cellName(P, info.w1)} and ${cellName(P, info.w2)} — check if the loop can join them.`;
      text = `The touching white circles at ${cellName(P, info.w1)} and ${cellName(P, info.w2)} cannot join because ${edgeName(P, info.farEdge)} already continues straight past ${cellName(P, info.w1)}; both must go ${info.axis === 'v' ? 'vertically' : 'horizontally'}.`;
      return { text, nudge };
    }
    case 'whiteNoTurnAxis': {
      roles.clue.push(info.cell);
      roles.problem.push(...(info.ends || []));
      nudgeRoles.clue.push(info.cell);
      nudge = `Look at the white circle at ${cellName(P, info.cell)} — check whether one axis can make a required 90° turn at either end.`;
      const reasonText = (cell, r) => {
        const nm = cellName(P, cell);
        if (r === 'white') return `${nm} is a white circle`;
        if (r === 'straight') return `${nm} already goes straight`;
        return `${nm} has both turns blocked`;
      };
      const blocked = info.blockedAxis === 'v' ? 'vertically' : info.blockedAxis === 'h' ? 'horizontally' : (info.axis === 'v' ? 'horizontally' : 'vertically');
      const why = info.ends && info.reasons && info.ends.length === 2
        ? ` (${reasonText(info.ends[0], info.reasons[0])} and ${reasonText(info.ends[1], info.reasons[1])})`
        : '';
      text = `The white circle at ${cellName(P, info.cell)} must turn at one of its two ends, so it cannot go ${blocked}${why}; it must go ${info.axis === 'v' ? 'vertically' : 'horizontally'}.`;
      return { text, nudge };
    }
    case 'blackNoEarlyClose': {
      roles.clue.push(info.cell);
      roles.path.push(info.cell, info.target);
      roles.focus.push(info.mid);
      nudgeRoles.clue.push(info.cell);
      nudgeRoles.path.push(info.cell, info.target);
      nudge = `Look at the black circle at ${cellName(P, info.cell)} and the other end of its path at ${cellName(P, info.target)} — avoid closing the loop early.`;
      text = `${cellName(P, info.cell)} and ${cellName(P, info.target)} are the two ends of one open path while other loop cells lie outside it, so the black circle at ${cellName(P, info.cell)} cannot extend two cells ${DIR_WORD[info.blockedDir]} into ${cellName(P, info.target)}; it must go two cells ${DIR_WORD[info.dir]}.`;
      return { text, nudge };
    }
    case 'grayNoEarlyClose': {
      roles.clue.push(info.cell);
      roles.path.push(info.cell, info.target);
      roles.focus.push(info.mid);
      nudgeRoles.clue.push(info.cell);
      nudgeRoles.path.push(info.cell, info.target);
      const tgt = findCloseTarget(P, info);
      const closeWhy = tgt
        ? `before ${tgt.label} is satisfied`
        : 'while other loop cells lie outside it';
      nudge = `Look at gray circle ${cellName(P, info.cell)} and the other end of its path at ${cellName(P, info.target)} — what happens if ${cellName(P, info.cell)} turns ${DIR_WORD[info.blockedDir]} as a black circle?`;
      text = `${cellName(P, info.cell)} and ${cellName(P, info.target)} are the two ends of one open path; turning ${DIR_WORD[info.blockedDir]} at gray circle ${cellName(P, info.cell)} would make it black and force a two-cell leg into ${cellName(P, info.target)}, closing the loop early ${closeWhy} — so cross out ${edgeName(P, info.edge)}.`;
      return { text, nudge };
    }
    case 'blackSandwich': {
      roles.clue.push(info.b1, info.b2);
      roles.focus.push(info.cell);
      nudgeRoles.clue.push(info.b1, info.b2);
      nudgeRoles.focus.push(info.cell);
      const b1n = cellName(P, info.b1), b2n = cellName(P, info.b2), cn = cellName(P, info.cell);
      const blkWhy = info.blockedEdge >= 0 ? `${edgeName(P, info.blockedEdge)} is crossed out` : 'the opposite side is the border';
      nudge = `Look at ${cn} between black circles ${b1n} and ${b2n} — can the loop turn at ${cn}?`;
      text = `${cn} sits between black circles ${b1n} and ${b2n}, so the loop cannot turn there (turning would end a black circle's leg after 1 segment). Since ${blkWhy}, cross out ${edgeName(P, info.edge)}.`;
      return { text, nudge };
    }
    case 'blackTwoDiagWhites': {
      roles.clue.push(info.cell, ...info.whites);
      nudgeRoles.clue.push(info.cell, ...info.whites);
      nudge = `Look at the black circle at ${cellName(P, info.cell)} and the two diagonal white circles at ${cellName(P, info.whites[0])} and ${cellName(P, info.whites[1])} — can the black circle send a ray between them?`;
      text = `The black circle at ${cellName(P, info.cell)} cannot send a ray ${DIR_WORD[info.blockedDir]} between the two diagonal white circles at ${cellName(P, info.whites[0])} and ${cellName(P, info.whites[1])} (doing so would block whichever side its second leg takes); so it must go two cells ${DIR_WORD[info.dir]}.`;
      return { text, nudge };
    }
    case 'blackDiagWhite': {
      const bn = cellName(P, info.cell);
      if (info.mode === 'oppCorner') {
        const wn = cellName(P, info.white), cn = cellName(P, info.corner);
        roles.clue.push(info.cell, info.white);
        roles.focus.push(info.corner);
        nudgeRoles.clue.push(info.cell, info.white);
        nudgeRoles.focus.push(info.corner);
        nudge = `Look at corner ${cn} opposite diagonal white circle ${wn} across black circle ${bn}.`;
        text = `Turning at ${cn} along both sides next to black circle ${bn} would block both of ${bn}'s opposite legs and force ${bn} into both sides of diagonal white circle ${wn} — impossible. So ${describeMarks(P, targets)}.`;
      } else if (info.mode === 'oppDiagWhites') {
        const w1n = cellName(P, info.whites[0]), w2n = cellName(P, info.whites[1]), mn = cellName(P, info.mid);
        roles.clue.push(info.cell, info.whites[0], info.whites[1]);
        roles.focus.push(info.mid);
        nudgeRoles.clue.push(info.cell, info.whites[0], info.whites[1]);
        nudgeRoles.focus.push(info.mid);
        nudge = `Look at black circle ${bn} between opposite diagonal white circles ${w1n} and ${w2n}, and check ${mn}.`;
        text = `Black circle ${bn} cannot flank either diagonal white (${w1n} or ${w2n}): whether ${bn} goes ${DIR_WORD[info.dir]} directly or goes the opposite way (pushing ${w2n} straight into ${mn}), ${edgeName(P, info.edge)} is forced — draw ${edgeName(P, info.edge)}.`;
      } else {
        const wn = cellName(P, info.white);
        roles.clue.push(info.cell, info.white);
        nudgeRoles.clue.push(info.cell, info.white);
        nudge = `Look at black circle ${bn} and diagonal white circle ${wn} — ${bn} must go ${DIR_WORD[info.forcedDir]}.`;
        text = `Black circle ${bn} must go ${DIR_WORD[info.forcedDir]}, so it cannot also go ${DIR_WORD[info.blockedDir]} (that would run straight past both touching sides of diagonal white circle ${wn}) — it must go two cells ${DIR_WORD[info.dir]}.`;
      }
      return { text, nudge };
    }
    case 'blackWhiteNoTurn': {
      roles.clue.push(info.cell, info.target);
      roles.problem.push(info.farCell);
      nudgeRoles.clue.push(info.cell, info.target);
      nudge = `Look at the black circle at ${cellName(P, info.cell)} and the white circle at ${cellName(P, info.target)} — check whether the white circle could still turn if the black circle extends into it.`;
      const farNm = cellName(P, info.farCell);
      const why = info.reason === 'white'
        ? `${farNm} is another white circle`
        : info.reason === 'straight'
          ? `${farNm} already continues straight`
          : `${farNm} has both turns blocked`;
      text = `The black circle at ${cellName(P, info.cell)} cannot extend into the white circle at ${cellName(P, info.target)} because ${why}, leaving ${cellName(P, info.target)} unable to turn on either side; so ${cellName(P, info.cell)} must go two cells ${DIR_WORD[info.dir]}.`;
      return { text, nudge };
    }
    case 'blackMustVisitReach': {
      roles.clue.push(info.b);
      roles.focus.push(info.j);
      nudgeRoles.clue.push(info.b);
      nudgeRoles.focus.push(info.j);
      const hv = info.kind ? VARIANTS_CANONICAL.find((v) => v.id === info.kind) : null;
      const kindLbl = hv && hv.hintClueLabel
        ? hv.hintClueLabel
        : info.kind === 'circle' ? 'the circle' : null;
      const subj = kindLbl ? `${kindLbl} at ${cellName(P, info.j)}` : cellName(P, info.j);
      nudge = `Look at the black circle at ${cellName(P, info.b)} and ${kindLbl ? `${kindLbl} at ${cellName(P, info.j)}` : `its must-visit neighbor ${cellName(P, info.j)}`} — check how the loop can reach both.`;
      text = `Because ${subj} must be visited and is already blocked on one perpendicular side, crossing out ${edgeName(P, info.edge)} would also block the black circle at ${cellName(P, info.b)} from entering through ${edgeName(P, info.eTo)} — stranding ${cellName(P, info.j)}. So draw ${edgeName(P, info.edge)}.`;
      return { text, nudge };
    }
    case 'whiteCornerPinch': {
      roles.focus.push(info.cell);
      roles.clue.push(info.white);
      roles.problem.push(...info.neighbors);
      nudgeRoles.focus.push(info.cell);
      nudgeRoles.clue.push(info.white);
      nudge = `Look at ${cellName(P, info.cell)} beside the white circle at ${cellName(P, info.white)} — check what happens to the white circle if the loop passes through ${cellName(P, info.cell)}.`;
      text = `${cellName(P, info.cell)} has only two exits left, pointing to ${cellName(P, info.neighbors[0])} and ${cellName(P, info.neighbors[1])}, which both already have a segment; passing through ${cellName(P, info.cell)} would fill both neighbors and cut off the white circle at ${cellName(P, info.white)} on both axes, so cross out ${joinList(targets.segOff.map((x) => edgeName(P, x)))}.`;
      return { text, nudge };
    }
    case 'whiteDeadEndPinch': {
      roles.focus.push(...info.active);
      roles.clue.push(info.white);
      roles.problem.push(info.dead);
      nudgeRoles.focus.push(...info.active);
      nudgeRoles.clue.push(info.white);
      nudge = `Look at the 2×2 area around the white circle at ${cellName(P, info.white)} — check what happens if the two nearby open ends connect.`;
      text = `Drawing ${edgeName(P, info.edge)} would fill both ${cellName(P, info.active[0])} and ${cellName(P, info.active[1])}, turning ${cellName(P, info.dead)} into a dead end and cutting off the white circle at ${cellName(P, info.white)} on both axes; so cross out ${edgeName(P, info.edge)}.`;
      return { text, nudge };
    }
    case 'boxStrand': {
      roles.focus.push(info.a, info.b);
      roles.problem.push(info.active, info.stranded);
      nudgeRoles.focus.push(info.a, info.b);
      nudgeRoles.area.push(info.a, info.b, info.active, info.stranded);
      nudge = `Look at the 2×2 box around ${cellName(P, info.a)} and ${cellName(P, info.b)} — check whether closing off one side strands an open end inside.`;
      text = `Drawing ${edgeName(P, info.edge)} would fill both ${cellName(P, info.a)} and ${cellName(P, info.b)}, sealing both escapes of the adjacent pair ${cellName(P, info.active)}–${cellName(P, info.stranded)} and stranding the open end at ${cellName(P, info.active)}; so cross out ${edgeName(P, info.edge)}.`;
      return { text, nudge };
    }
    case 'graySameDiag': {
      const c = info.cell;
      const isSh = !!info.isShingoki;
      const noun = isSh ? 'gray Shingoki diamond' : 'gray circle';
      const colorWord = isSh ? 'dark' : 'black';
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      const df = info.diagFaces || [];
      faces = {
        in: info.anchored ? (info.side === 1 ? df : []) : df,
        out: info.anchored && info.side === 0 ? df : [],
        clue: [],
        focus: [],
        anchored: !!info.anchored,
      };
      const place = (f) => (f === info.EXT ? 'the outside border' : ann.face(f));
      const pairStr = `${place(info.fA)} and ${place(info.fB)}`;
      const pairCap = `${pairStr[0].toUpperCase()}${pairStr.slice(1)}`;
      nudge = `Look at the ${noun} at ${cellName(P, c)} and the two highlighted diagonal squares — can the loop pass straight through ${cellName(P, c)}?`;
      if (info.anchored) {
        const sideLabel = info.side === 1 ? 'Inside' : 'Outside';
        text = `${pairCap} diagonally across the ${noun} at ${cellName(P, c)} are both ${sideLabel}, so the loop cannot pass straight through ${cellName(P, c)} — it must turn (${colorWord}).`;
      } else {
        text = `${pairCap} diagonally across the ${noun} at ${cellName(P, c)} are on the same side of the loop, so the loop cannot pass straight through ${cellName(P, c)} — it must turn (${colorWord}).`;
      }
      return { text, nudge, faces };
    }
    case 'blackStraightShade': {
      const c = info.cell;
      const mid = info.mid;
      roles.clue.push(c);
      roles.problem.push(mid);
      nudgeRoles.clue.push(c);
      nudgeRoles.focus.push(mid);
      const sideLabel = info.side === 1 ? 'Inside' : 'Outside';
      const df = info.diagFaces || [];
      faces = {
        in: info.side === 1 ? df : [],
        out: info.side === 0 ? df : [],
        clue: [],
        focus: [],
        anchored: true,
      };
      const place = (f) => (f === info.EXT ? 'the outside border' : ann.face(f));
      const pairStr = `${place(info.fA)} and ${place(info.fB)}`;
      nudge = `Look at the black circle at ${cellName(P, c)} and the shading around ${cellName(P, mid)}.`;
      const tail = targets.segOn.length
        ? `it must go two cells ${DIR_WORD[info.dir]}`
        : 'cross out the marked edge';
      text = `Diagonally opposite squares around ${cellName(P, mid)} (${pairStr}) are both ${sideLabel}, so the loop cannot pass straight through ${cellName(P, mid)}. Therefore the black circle cannot go ${DIR_WORD[info.blockedDir]} — ${tail}.`;
      return { text, nudge, faces };
    }
    case 'blackBothTurnsFail': {
      const c = info.cell;
      roles.clue.push(c);
      nudgeRoles.clue.push(c);
      const b1 = describeContradiction(P, info.broke1, null);
      const b2 = describeContradiction(P, info.broke2, null);
      roles.problem.push(...(b1.cells || []), ...(b2.cells || []));
      if (b1.outsideCells) roles.clue.push(...b1.outsideCells);
      if (b2.outsideCells) roles.clue.push(...b2.outsideCells);
      const dWord = DIR_WORD[info.blockedDir];
      nudge = `Look at the black circle at ${cellName(P, c)}.`;
      const tail = targets.segOn.length
        ? `it must go two cells ${DIR_WORD[info.dir]}`
        : `cross out ${joinList(targets.segOff.map((x) => edgeName(P, x)))}`;
      text = `Imagine the black circle at ${cellName(P, c)} goes ${dWord}: then going ${DIR_WORD[info.pDir1]} fails (${b1.text}), and going ${DIR_WORD[info.pDir2]} fails (${b2.text}). So ${cellName(P, c)} cannot go ${dWord} — ${tail}.`;
      return { text, nudge };
    }
    default:
      return null;
  }
}
