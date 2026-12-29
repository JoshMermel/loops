// Worker-only hint explanations for Inside/Outside shading and face-parity rules
// (faceBorder, faceShade, shadePocket, shadePocketWall, shadeConnect*, clueShade, faceClue*, faceSlither*, blockFaceParity).
import { E_ON, FACE_IN, FACE_OUT, edgeCells } from '../logic.js';
import { VARIANTS_WITH_RULES as VARIANTS_CANONICAL } from '../variants/rules_index.js';
import { cellName, edgeName, describeMarks } from '../hintcheck.js';
import { plural, joinList } from './shared.js';

function extractFlowArrows(chains, EXT) {
  if (!chains || !chains.length) return [];
  const arrows = [];
  const seen = new Set();
  for (let ci = 0; ci < chains.length; ci++) {
    const ch = chains[ci];
    for (let si = 0; si < ch.length; si++) {
      const s = ch[si];
      if (!s || !s.reason || s.to === EXT) continue;
      if (s.reason.kind !== 'edgeOn' && s.reason.kind !== 'edgeOff') continue;
      if (s.reason.edge === undefined || s.reason.edge < 0) continue;
      const key = `${s.from}->${s.to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      arrows.push({
        from: s.from === EXT ? -1 : s.from,
        to: s.to,
        edge: s.reason.edge,
        flip: s.reason.kind === 'edgeOn',
      });
    }
  }
  return arrows;
}

export function explainParityStep(P, { rule, info, targets, roles, nudgeRoles, chain, ann }) {
  let faces = null;
  let text = '';
  let nudge = '';

  switch (rule) {
    case 'faceBorder': {
      const [a, b] = edgeCells(P, info.edge);
      roles.focus.push(a, b);
      nudgeRoles.focus.push(a, b);
      const inF = info.cA === FACE_IN ? info.fA : info.fB;
      const outF = info.cA === FACE_OUT ? info.fA : info.fB;
      const expandHole = (f) => {
        if (f === info.EXT) return [];
        const hid = P.hasVoids && P.faceHoleId ? P.faceHoleId[f] : -1;
        return hid >= 0 ? [...P.holeList[hid]] : [f];
      };
      // When the Outside side collapsed into EXT, check whether the raw geometric square across
      // `info.edge` is a visible exterior-shaded square (e.g. next to a Dotchi black circle or
      // Castle Wall tile) rather than the literal outer rim of the grid or a missing cutout.
      let rawExtOut = -1;
      if (outF === info.EXT && P.faceExtShade) {
        const fc = P.cols - 1, fr = P.rows - 1;
        const cell = info.edge >> 1;
        const r = (cell / P.cols) | 0, c = cell % P.cols;
        const rawA = (info.edge & 1) === 0
          ? (r > 0 && c < fc ? (r - 1) * fc + c : -1)
          : (r < fr && c > 0 ? r * fc + (c - 1) : -1);
        const rawB = (r < fr && c < fc) ? r * fc + c : -1;
        const cand = info.cA === FACE_OUT ? rawA : rawB;
        if (cand >= 0 && P.faceExtShade[cand]) rawExtOut = cand;
      }
      faces = {
        in: expandHole(inF),
        out: rawExtOut >= 0 ? [rawExtOut] : expandHole(outF),
        clue: [],
        focus: [],
        anchored: true,
      };
      const en = edgeName(P, info.edge);
      if (outF === info.EXT && rawExtOut < 0) {
        nudge = 'Look at the highlighted border edge next to the Inside square.';
        text = `The Inside square borders the outside of the grid, so draw ${en}.`;
      } else {
        nudge = 'Look at the highlighted edge between the Inside and Outside squares.';
        text = `Draw ${en} between the Inside and Outside squares.`;
      }
      return { text, nudge, faces };
    }
    case 'faceShade': {
      const [a, b] = edgeCells(P, info.edge);
      roles.focus.push(a, b);
      nudgeRoles.focus.push(a, b);
      if (info.clues && info.clues.length) {
        roles.clue.push(...info.clues);
        nudgeRoles.clue.push(...info.clues);
      }
      nudge = 'Look at the highlighted edge — use Inside/Outside shading to compare the two squares on either side.';
      faces = { in: info.facesIn || [], out: info.facesOut || [], anchored: true };
      const flowArrows = extractFlowArrows(info.chains, info.EXT);
      const sideName = (par) => (par === 1 ? 'Inside' : 'Outside');
      text = info.val === E_ON
        ? `Inside/outside shading puts opposite sides (${sideName(info.parA)} and ${sideName(info.parB)}) across the marked edge, so the loop must cross between them.`
        : `Inside/outside shading puts ${sideName(info.parA)} on both sides of the marked edge, so the loop cannot pass between them.`;
      return { text, nudge, faces, ...(flowArrows.length ? { flowArrows } : {}) };
    }
    case 'shadePocket':
    case 'shadePocketWall':
    case 'shadeConnect':
    case 'shadeConnectLinked':
    case 'shadeConnectClue': {
      const isOut = info.side === 0;
      const trapped = info.trapped || [];
      const shortMove = (faceTag = null) => {
        if (targets.faceIn.length && targets.faceOut.length) return 'shade each side accordingly';
        if (targets.faceIn.length) {
          return faceTag && targets.faceIn.length === 1
            ? `shade ${faceTag} Inside`
            : `shade the highlighted ${targets.faceIn.length === 1 ? 'square' : 'squares'} Inside`;
        }
        if (targets.faceOut.length) {
          return faceTag && targets.faceOut.length === 1
            ? `shade ${faceTag} Outside`
            : `shade the highlighted ${targets.faceOut.length === 1 ? 'square' : 'squares'} Outside`;
        }
        if (targets.segOn.length + targets.segOff.length === 1) {
          return targets.segOn.length ? 'draw the marked edge' : 'cross out the marked edge';
        }
        return describeMarks(P, targets);
      };
      if (info.mode === 'pocketIn' || info.mode === 'pocketOut') {
        const pkt = info.pocketFaces || [info.face];
        const isSingle = pkt.length === 1;
        const pktDesc = isSingle ? 'the highlighted square' : `the highlighted ${pkt.length}-square pocket`;
        const pktDescCap = isSingle ? 'The highlighted square' : `The highlighted ${pkt.length}-square pocket`;
        const isFaceMove = targets.faceIn.length > 0 || targets.faceOut.length > 0;
        const pureShade = rule === 'shadePocket' || info.wall === false;
        if (info.mode === 'pocketIn') {
          faces = { in: info.wallFaces || [], out: [], clue: [], focus: isFaceMove ? [] : pkt, nudgeFocus: pkt, anchored: true };
          if (pureShade) {
            nudge = `Look at ${pktDesc} — it’s surrounded by Inside squares.`;
            text = `${pktDescCap} is completely surrounded by Inside squares and cannot reach the outside border — ${shortMove()}.`;
          } else {
            nudge = `Look at ${pktDesc} — check whether it can reach the outside border without crossing the loop or Inside squares.`;
            text = isFaceMove
              ? `${pktDescCap} cannot reach the outside border without crossing the loop or Inside squares, so it cannot be Outside — ${shortMove()}.`
              : `${pktDescCap} cannot reach the outside border without crossing the loop or Inside squares, so it must be Inside — ${shortMove()}.`;
          }
        } else {
          faces = { in: info.inFaces || [], out: info.wallFaces || [], clue: [], focus: isFaceMove ? [] : pkt, nudgeFocus: pkt, anchored: true };
          if (pureShade) {
            const borderPart = info.touchesBorder ? ' and the board edge' : '';
            nudge = `Look at ${pktDesc} — it’s cut off from the loop’s interior by Outside squares${borderPart}.`;
            text = `${pktDescCap} is completely cut off from the loop’s interior by Outside squares${borderPart}, so it cannot be Inside — ${shortMove()}.`;
          } else {
            nudge = `Look at ${pktDesc} — check whether it can connect to the loop’s interior without crossing the loop or Outside squares.`;
            text = isFaceMove
              ? `${pktDescCap} is completely cut off from the loop’s interior by loop segments and Outside squares, so it cannot be Inside — ${shortMove()}.`
              : `${pktDescCap} is completely cut off from the loop’s interior by loop segments and Outside squares, so it must be Outside — ${shortMove()}.`;
          }
        }
      } else if (info.mode === 'anchorOutTrap' || info.mode === 'anchorInTrap' || info.mode === 'anchorInSplit') {
        const trapList = trapped.length ? trapped : [info.trappedFace ?? info.face];
        const trapPlural = trapList.length > 1 && trapList.length <= 2;
        const trapDesc = trapList.length === 1
          ? `square ${ann.face(trapList[0])}`
          : (trapList.length === 2 ? `squares ${ann.face(trapList[0])} and ${ann.face(trapList[1])}` : `the hatched ${trapList.length}-square region`);
        const trapNudgeDesc = trapList.length === 1 ? 'the highlighted square' : `the highlighted ${trapList.length}-square region`;
        const trapPronoun = trapPlural ? 'they' : 'it';
        const wallOpp = info.wallOppFaces || [];
        const wallClause = wallOpp.length === 0
          ? ''
          : (wallOpp.length <= 3
            ? ` (blocking at ${joinList(wallOpp.map((f) => ann.face(f)))})`
            : ` (blocking at ${joinList(wallOpp.slice(0, 2).map((f) => ann.face(f)))} and ${wallOpp.length - 2} more)`);
        const isFaceMove = targets.faceIn.length > 0 || targets.faceOut.length > 0;
        const isInTrap = info.mode === 'anchorInTrap' || info.mode === 'anchorInSplit';
        faces = {
          in: isFaceMove ? [] : (isInTrap ? (info.oppFaces || []) : (info.sameFaces || trapList)),
          out: isFaceMove ? [] : (isInTrap ? (info.sameFaces || trapList) : (info.oppFaces || [])),
          clue: [],
          focus: [],
          nudgeFocus: trapList,
          problem: trapList,
          anchored: true,
        };
        if (info.mode === 'anchorOutTrap') {
          nudge = `Look at ${trapNudgeDesc} — check whether that side of the linked shading group can reach the outside border.`;
          text = `Loop lines, ✕ marks, and clues link the highlighted squares into two opposite sides (one Inside, one Outside). If ${trapDesc} were Outside, ${trapPronoun} would be sealed off from the board border by the loop, existing Inside squares, and the opposite side${wallClause} — impossible for a single loop. So that side must be Inside.`;
        } else if (info.mode === 'anchorInSplit') {
          const inGroup = trapList.length === 1
            ? `Inside ${trapDesc}`
            : (trapList.length === 2 ? `Inside ${trapDesc}` : `the hatched ${trapList.length}-square Inside group`);
          const wallText = wallOpp.length === 0
            ? 'the linked shading wall'
            : (wallOpp.length === 1
              ? `linked square ${ann.face(wallOpp[0])}`
              : (wallOpp.length <= 3
                ? `the linked wall at ${joinList(wallOpp.map((f) => ann.face(f)))}`
                : `the linked wall at ${joinList(wallOpp.slice(0, 2).map((f) => ann.face(f)))} and ${wallOpp.length - 2} more`));
          nudge = `Look at the highlighted Inside ${trapList.length === 1 ? 'square' : 'group'} — check whether it can stay connected to the rest of the loop’s interior.`;
          text = `${inGroup[0].toUpperCase()}${inGroup.slice(1)} would be cut off from the rest of the loop’s interior if ${wallText} were Outside — impossible for a single loop. So that side must be Inside (and its opposite side Outside).`;
        } else {
          nudge = `Look at ${trapNudgeDesc} — check whether that side of the linked shading group can connect to the existing Inside squares.`;
          text = `Loop lines, ✕ marks, and clues link the highlighted squares into two opposite sides (one Inside, one Outside). If ${trapDesc} were Inside, ${trapPronoun} would be cut off from the existing Inside squares by the loop, the board border, and the opposite side${wallClause} — impossible for a single loop. So that side must be Outside.`;
        }
      } else if (info.mode === 'relFace') {
        const focusList = info.focusFaces || [info.face];
        faces = {
          in: info.sameFaces || trapped,
          out: info.oppFaces || [],
          clue: [],
          focus: focusList,
          anchored: false,
        };
        const tTag = ann.face(info.trappedFace);
        if (info.linked && focusList.length >= 2) {
          const grpList = focusList.length <= 4
            ? joinList(focusList.map((f) => ann.face(f)))
            : `the ${focusList.length}-square ✕-linked group`;
          nudge = 'Look at the ✕-linked highlighted squares and the Side A squares — check how they can stay connected.';
          text = `Loop lines, ✕ marks, and clues put the Side A squares on the same side of the loop. Because ${grpList} are joined by ✕, they share one shade; if they were on the opposite side, ${tTag} would be cut off from the rest of its side — impossible for a single loop. So they must match Side A — ${shortMove()}.`;
        } else {
          const fTag = ann.face(info.face);
          nudge = 'Look at the highlighted square and the Side A squares — check how they can stay connected.';
          text = `Loop lines, ✕ marks, and clues put the Side A squares on the same side of the loop. If ${fTag} were on the opposite side, ${tTag} would be cut off from the rest of its side — impossible for a single loop. So ${fTag} must match Side A — ${shortMove(fTag)}.`;
        }
      } else if (info.mode === 'relEdge') {
        const [a, b] = edgeCells(P, info.edge);
        roles.focus.push(a, b);
        nudgeRoles.focus.push(a, b);
        faces = {
          in: info.sameFaces || trapped,
          out: info.oppFaces || [],
          clue: [],
          focus: [],
          anchored: false,
        };
        const trapDesc = trapped.length === 2
          ? `${ann.face(trapped[0])} and ${ann.face(trapped[1])}`
          : ann.face(info.trappedFace);
        nudge = 'Look at the highlighted edge and the Side A squares — check how they can stay connected.';
        text = `Drawing the marked edge would split the Side A squares (trapping ${trapDesc}), so cross it out.`;
      } else if (info.mode === 'outFace' || info.mode === 'inFace') {
        const focusList = info.focusFaces || [info.face];
        const isFaceMove = targets.faceIn.length > 0 || targets.faceOut.length > 0;
        const inList = isOut ? [] : (info.otherFaces && info.otherFaces.length ? [...trapped, ...info.otherFaces] : trapped);
        faces = {
          in: inList,
          out: isOut ? trapped : [],
          clue: [],
          focus: isFaceMove ? [] : focusList,
          nudgeFocus: focusList,
          anchored: true,
        };
        const opp = isOut ? 'Inside' : 'Outside';
        const keep = isOut ? 'Outside' : 'Inside';
        const tTag = ann.face(info.trappedFace);
        const reason = isOut
          ? `${tTag} would be trapped with no way out to the border`
          : `${tTag} would be cut off from the rest of the loop’s interior`;
        if (info.linked && focusList.length >= 2) {
          const grpList = focusList.length <= 4
            ? joinList(focusList.map((f) => ann.face(f)))
            : `the ${focusList.length} highlighted squares`;
          const grpAction = isFaceMove ? `shade ${grpList} ${keep}` : shortMove();
          nudge = `Look at the ✕-linked highlighted squares and the ${keep} pocket — check how the pocket can connect.`;
          text = isFaceMove
            ? `Because ${grpList} are joined by ✕, they share one shade; if they were ${opp}, ${reason} — so ${grpAction}.`
            : `Because ${grpList} are joined by ✕, they share one shade; if they were ${opp}, ${reason}. So they must be ${keep} — ${grpAction}.`;
        } else {
          const fTag = ann.face(info.face);
          nudge = `Look at the highlighted square and the ${keep} pocket — check how the pocket can connect.`;
          text = isFaceMove
            ? `If ${fTag} were ${opp}, ${reason} — so ${shortMove(fTag)}.`
            : `If ${fTag} were ${opp}, ${reason}. So ${fTag} must be ${keep} — ${shortMove(fTag)}.`;
        }
      } else {
        const [a, b] = edgeCells(P, info.edge);
        roles.focus.push(a, b);
        nudgeRoles.focus.push(a, b);
        faces = {
          in: isOut ? [] : (info.otherFaces && info.otherFaces.length ? [...trapped, ...info.otherFaces] : trapped),
          out: isOut ? trapped : [],
          clue: [],
          focus: [],
          anchored: true,
        };
        const tTag = ann.face(info.trappedFace);
        const reason = isOut
          ? `${tTag} would be sealed off from the border`
          : `${tTag} would be disconnected from the rest of the interior`;
        nudge = `Look at the highlighted edge and the ${isOut ? 'Outside' : 'Inside'} pocket — check how the pocket can connect.`;
        text = `Drawing the marked edge would close the last passage so ${reason}, so cross it out.`;
      }
      return { text, nudge, faces };
    }
    case 'clueShade':
    case 'faceClue':
    case 'faceClueChain':
    case 'faceSlither':
    case 'faceSlitherChain':
    case 'blockFaceParity': {
      const isFaceMove = Boolean(info.faceOnly || targets.faceIn.length || targets.faceOut.length);
      const targetFaceList = [...targets.faceIn, ...targets.faceOut];
      if (!isFaceMove) {
        const edgeList = info.edges || [info.edge];
        for (const ex of edgeList) {
          const [a, b] = edgeCells(P, ex);
          roles.focus.push(a, b);
          nudgeRoles.focus.push(a, b);
        }
      }
      roles.clue.push(...(info.clues || []));
      nudgeRoles.clue.push(...(info.clues || []));
      const isSl = rule === 'faceSlither' || rule === 'faceSlitherChain' || rule === 'blockFaceParity' || (rule === 'clueShade' && (info.slitherFaces?.length > 0));
      const clueCells = info.clues || [];
      const slFaces = info.slitherFaces || [];
      const slCount = slFaces.length;
      const slitherCounts = new Map();
      if (P.hasSlither) {
        for (const sf of slFaces) {
          const n = P.slitherNum[sf];
          if (n >= 0) slitherCounts.set(n, (slitherCounts.get(n) || 0) + 1);
        }
      }
      const targetStr = isFaceMove
        ? `the highlighted ${targetFaceList.length === 1 ? 'square' : 'squares'}`
        : 'the highlighted edge';
      const hasCircleClues = clueCells.some((c) => P.clue[c] !== 0);
      const activeVariants = VARIANTS_CANONICAL.filter((v) => v.active(P));
      const variantCopies = [];
      for (const v of activeVariants) {
        if (v.faceParityCopy) {
          const cp = v.faceParityCopy(P, clueCells, targetStr);
          if (cp) variantCopies.push(cp);
        }
      }
      nudge = isFaceMove
        ? (isSl && slCount > 0
          ? `Look at ${targetStr} and the highlighted numbered ${slCount === 1 ? 'square' : 'squares'} — use Inside/Outside shading to deduce ${targetFaceList.length === 1 ? 'its color' : 'their colors'}.`
          : clueCells.length
            ? `Look at ${targetStr} and the highlighted ${clueCells.length === 1 ? 'clue' : 'clues'} — use Inside/Outside shading to deduce ${targetFaceList.length === 1 ? 'its color' : 'their colors'}.`
            : `Look at ${targetStr} — use Inside/Outside shading to deduce ${targetFaceList.length === 1 ? 'its color' : 'their colors'}.`)
        : isSl
          ? 'Look at the highlighted edge — use Inside/Outside shading around the numbered squares to compare the two sides.'
          : clueCells.length
            ? (variantCopies.length === 1 && !hasCircleClues
              ? variantCopies[0].nudge
              : variantCopies.length > 0
                ? 'Look at the highlighted edge and clues — use Inside/Outside shading to compare the squares on either side.'
                : 'Look at the highlighted edge and circles — use circle Inside/Outside shading to compare the squares on either side.')
            : 'Look at the highlighted edge — use relative Inside/Outside shading to compare the squares on either side.';
      const flatReal = (info.chains || []).flat().filter((s) => s.reason.kind !== 'knownFace');
      const fClueOf = (f) => (P.faceRep ? P.faceRep[f] : f);
      const directOppStep = !isFaceMove && flatReal.length === 1
        && flatReal[0].reason.kind === 'slitherPair'
        && flatReal[0].reason.fromXor === 1
        && (flatReal[0].reason.n === 1 || flatReal[0].reason.n === 3)
        && (info.fA === fClueOf(flatReal[0].reason.face) || info.fB === fClueOf(flatReal[0].reason.face))
        ? flatReal[0] : null;
      const directCountStep = !isFaceMove && !info.anchored && flatReal.length === 1
        && flatReal[0].reason.kind === 'slitherCount'
        && (flatReal[0].reason.mode === 'done' || flatReal[0].reason.mode === 'fill')
        ? flatReal[0] : null;

      if (directOppStep) {
        const r = directOppStep.reason;
        const pr = directOppStep.premise;
        const edgeList = info.edges || [info.edge];
        const multi = edgeList.length >= 2;
        const sq = slitherCounts.get(r.n) === 1
          ? `the highlighted ${r.n}`
          : `the ${r.n} square ${ann.face(r.face)}`;
        const sqCap = `${sq[0].toUpperCase()}${sq.slice(1)}`;
        const budget = r.n === 1 ? 'loop edge' : 'single non-loop side';
        const nudgeBudget = r.n === 1 ? 'single loop edge' : 'single non-loop side';
        const action = r.n === 1
          ? (multi ? 'cross out its other two edges' : 'cross out the marked edge')
          : (multi ? 'draw its other two edges' : 'draw the marked edge');
        if (pr && pr.kind === 'shadedPair' && pr.anchored) {
          const inF = pr.parU === 1 ? pr.u : pr.v;
          const outF = pr.parU === 0 ? pr.u : pr.v;
          faces = {
            in: inF !== info.EXT ? [inF] : [],
            out: outF !== info.EXT ? [outF] : [],
            clue: [r.face],
            focus: [],
            anchored: true,
          };
          nudge = `Look at ${sq} and its two opposite-colored neighbors — where must its ${nudgeBudget} go?`;
          text = outF === info.EXT
            ? `${sqCap} touches both Inside (${ann.face(inF)}) and the outside border (Outside), so its ${budget} must lie on one of those two sides — ${action}.`
            : `${sqCap} has two opposite-colored neighbors (${ann.face(inF)} Inside and ${ann.face(outF)} Outside), so its ${budget} must lie between it and one of them — ${action}.`;
          return { text, nudge, faces };
        }
        if (pr && pr.kind === 'shadedPair') {
          faces = {
            in: pr.u !== info.EXT ? [pr.u] : [],
            out: pr.v !== info.EXT ? [pr.v] : [],
            clue: [r.face],
            focus: [],
            anchored: false,
          };
          const uLbl = pr.u === info.EXT ? 'the outside border' : ann.face(pr.u);
          const vLbl = pr.v === info.EXT ? 'the outside border' : ann.face(pr.v);
          nudge = `Look at ${sq} and its two opposite-side neighbors — where must its ${nudgeBudget} go?`;
          text = `${sqCap} has two neighbors on opposite sides (${uLbl} and ${vLbl}), so its ${budget} must lie between it and one of them — ${action}.`;
          return { text, nudge, faces };
        }
        if (pr && pr.kind === 'chained' && pr.steps && pr.steps.length) {
          faces = { in: [], out: [], clue: slFaces, focus: [], anchored: false };
          const fTag = (_, f) => ann.face(f);
          const singleClue = clueCells.length === 1;
          const linkHelpers = { cellName, faceName: fTag, edgeName, EXT: info.EXT, slitherCounts, singleClue, premiseOnly: true };
          let preText = '';
          for (const v of activeVariants) {
            if (v.describeParityLink) {
              const msg = v.describeParityLink(P, r, '', '', { ...linkHelpers, step: directOppStep });
              if (msg) { preText = msg; break; }
            }
          }
          nudge = `Look at ${sq} and the highlighted clues — use Inside/Outside shading to find two opposite-side neighbors of ${sq}.`;
          text = preText
            ? `Inside/outside shading: ${preText}; that gives ${sq} two neighbors on opposite sides, so its ${budget} must lie on one of those two sides — ${action}.`
            : `${sqCap} has two neighbors on opposite sides, so its ${budget} must lie on one of those two sides — ${action}.`;
          return { text, nudge, faces };
        }
      }

      if (directCountStep) {
        const r = directCountStep.reason;
        const sq = slitherCounts.get(r.n) === 1
          ? `the highlighted ${r.n}`
          : `the ${r.n} square ${ann.face(r.face)}`;
        const sqCap = `${sq[0].toUpperCase()}${sq.slice(1)}`;
        faces = {
          in: info.facesIn || [],
          out: info.facesOut || [],
          clue: slFaces,
          focus: [],
          anchored: false,
        };
        nudge = `Look at ${sq} and the highlighted edge — check how many of its sides already cross the loop.`;
        text = r.mode === 'done'
          ? `${sqCap} already has ${r.n === 1 ? '1 opposite-side neighbor' : `${r.n} opposite-side neighbors`}, so its remaining sides cannot cross the loop — cross out the marked edge.`
          : `${sqCap} needs all remaining sides to cross the loop — draw the marked edge.`;
        return { text, nudge, faces };
      }

      const targetSet = isFaceMove ? new Set(targetFaceList) : null;
      faces = {
        in: isFaceMove ? (info.facesIn || []).filter((f) => !targetSet.has(f)) : (info.facesIn || []),
        out: isFaceMove ? (info.facesOut || []).filter((f) => !targetSet.has(f)) : (info.facesOut || []),
        clue: slFaces,
        focus: isFaceMove ? targetFaceList : [],
        anchored: !!info.anchored,
      };
      const label = (par) => (info.anchored ? (par === 1 ? 'Inside' : 'Outside') : (par === 1 ? 'Side A' : 'Side B'));
      const fTag = (_, f) => ann.face(f);
      const singleClue = clueCells.length === 1;
      const linkHelpers = { cellName, faceName: fTag, edgeName, EXT: info.EXT, slitherCounts, singleClue, seenPremise: new Set() };
      const describeLink = (s, destPar) => {
        const sameColorGroup = isFaceMove && info.targetFaces && info.targetFaces.length > 1
          && info.targetFaces.some((tf) => tf.f === s.to)
          && info.targetFaces.every((tf) => tf.par === destPar);
        const dst = sameColorGroup
          ? joinList(info.targetFaces.map((tf) => ann.face(tf.f)))
          : ann.face(s.to);
        const col = label(destPar);
        const src = s.from === info.EXT ? 'the outside border' : ann.face(s.from);
        switch (s.reason.kind) {
          case 'edgeOn':
            return `crossing the line from ${src} makes ${dst} ${col}`;
          case 'edgeOff':
            return `crossing the ✕ from ${src} keeps ${dst} ${col}`;
          case 'whiteDiag': {
            const wc = singleClue ? 'the white circle' : `white circle ${cellName(P, s.reason.cell)}`;
            return `flipping diagonally from ${src} across ${wc} makes ${dst} ${col}`;
          }
          case 'grayDiag': {
            const gc = singleClue ? 'the gray circle' : `gray circle ${cellName(P, s.reason.cell)}`;
            const turns = s.reason.turns || [];
            const why = turns.length
              ? `which goes straight if white, or can only turn ${turns.join(' or ')} if black`
              : 'where no black turn fits so it must go straight';
            return `across ${gc} (${why}), flipping diagonally from ${src} makes ${dst} ${col}`;
          }
          case 'blackDiag': {
            const bc = singleClue ? 'the black circle' : `black circle ${cellName(P, s.reason.cell)}`;
            if (s.reason.from && s.reason.from.length === 2) {
              const place = (f) => (f === info.EXT ? 'the outside border' : ann.face(f));
              const [u, v] = s.reason.from;
              const rel = s.reason.sameKnown ? 'the same side' : 'opposite sides';
              return `around ${bc} (3-to-1 corner), ${place(u)} and ${place(v)} are on ${rel}, so the opposite diagonal makes ${dst} ${col}`;
            }
            return `by the 3-to-1 corner rule at ${bc}, ${dst} is ${col}`;
          }
          case 'blackLeg': {
            const bc = singleClue ? 'the black circle' : `black circle ${cellName(P, s.reason.cell)}`;
            return `${bc}’s forced 2-step leg makes ${dst} ${col}`;
          }
          default:
            for (const v of activeVariants) {
              if (v.describeParityLink) {
                const msg = v.describeParityLink(P, s.reason, dst, col, { ...linkHelpers, step: s });
                if (msg) return msg;
              }
            }
            return `${dst} is ${col}`;
        }
      };
      const allSteps = [];
      const seenEdgePairs = new Set();
      for (const ch of info.chains || []) {
        if (!ch.length) continue;
        let curP = ch[0].from === info.EXT
          ? 0
          : (info.startPar !== undefined && isFaceMove
            ? info.startPar
            : (ch[0].from === info.fA ? info.parA : info.parB));
        for (const s of ch) {
          curP ^= s.xor;
          if (s.reason.kind === 'knownFace') continue;
          const pairKey = s.from < s.to ? `${s.from}:${s.to}` : `${s.to}:${s.from}`;
          if (seenEdgePairs.has(pairKey)) continue;
          seenEdgePairs.add(pairKey);
          const isBasic = s.reason.kind === 'edgeOn' || s.reason.kind === 'edgeOff';
          allSteps.push({ s, curP, isBasic });
        }
      }
      let picked = allSteps;
      let omitted = 0;
      let truncated = false;
      if (allSteps.length > 4) {
        const clueOnly = allSteps.filter((x) => !x.isBasic);
        if (clueOnly.length > 0 && clueOnly.length <= 4) {
          picked = clueOnly;
        } else {
          picked = allSteps.slice(0, 4);
          omitted = allSteps.length - 4;
          truncated = true;
        }
      }
      const seenSlitherPair = new Set();
      const clauses = picked.map((x) => {
        if (x.s.reason.kind === 'slitherPair') {
          const pk = `${x.s.reason.face}:${x.s.reason.fromXor}`;
          if (seenSlitherPair.has(pk)) return `and likewise ${ann.face(x.s.to)} must be ${label(x.curP)}`;
          seenSlitherPair.add(pk);
        }
        return describeLink(x.s, x.curP);
      });
      const rawDesc = clauses.length
        ? (truncated && omitted > 0
          ? `${clauses.join('; ')} (+${plural(omitted, 'more step')})`
          : clauses.join('; '))
        : '';
      const segs = [];
      const seenSeg = new Set();
      for (const seg of rawDesc ? rawDesc.split('; ') : []) {
        if (!seg || seenSeg.has(seg)) continue;
        seenSeg.add(seg);
        segs.push(seg);
      }
      let chainDesc = segs.join('; ');
      if (chainDesc.length > 290 && segs.length > 2) {
        const tail = segs[segs.length - 1].replace(/^then\s+/i, '');
        chainDesc = `${segs[0]}; …; ${tail}`;
      }
      const heading = isSl || !clueCells.length
        ? 'Inside/outside shading'
        : (variantCopies.length === 1 && !hasCircleClues
          ? variantCopies[0].heading
          : variantCopies.length > 0 ? 'Clue shading' : 'Circle shading');
      if (isFaceMove) {
        const faceParts = [];
        if (targets.faceIn.length) {
          faceParts.push(targets.faceIn.length <= 3
            ? `shade ${joinList(targets.faceIn.map((f) => ann.face(f)))} Inside`
            : `shade ${plural(targets.faceIn.length, 'square')} Inside`);
        }
        if (targets.faceOut.length) {
          faceParts.push(targets.faceOut.length <= 3
            ? `shade ${joinList(targets.faceOut.map((f) => ann.face(f)))} Outside`
            : `shade ${plural(targets.faceOut.length, 'square')} Outside`);
        }
        const marksText = faceParts.join('; ');
        text = chainDesc
          ? `${heading}: ${chainDesc} — ${marksText}.`
          : `${heading}: ${marksText}.`;
      } else {
        const sideStr = info.val === E_ON
          ? `puts opposite sides (${label(info.parA)} and ${label(info.parB)}) across the marked edge, so draw it`
          : `puts ${label(info.parA)} on both sides of the marked edge, so cross it out`;
        text = chainDesc
          ? `${heading}: ${chainDesc}. That ${sideStr}.`
          : `${heading} ${sideStr}.`;
      }
      const flowArrows = extractFlowArrows(info.chains, info.EXT);
      return { text, nudge, faces, ...(flowArrows.length ? { flowArrows } : {}) };
    }
    case 'straightFaceCut': {
      const cn = cellName(P, info.cell);
      const clue = info.kind === 'masyu'
        ? `the white circle at ${cn}`
        : info.kind === 'midloop'
          ? `the Mid-loop dot at ${cn}`
          : info.kind === 'shingoki'
            ? `the white Shingoki ${info.n} at ${cn}`
            : `the straight clue at ${cn}`;
      const badDir = info.badAxis === 'v' ? 'vertically' : 'horizontally';
      const goodDir = info.forcedAxis === 'v' ? 'vertically' : 'horizontally';
      roles.clue.push(info.cell);
      nudgeRoles.clue.push(info.cell);
      if (chain && info.badEdges) chain.push(...info.badEdges);
      let problemFaces = [];
      let why;
      if (info.reason === 'trapOut') {
        problemFaces = (info.trapped || []).slice(0, 6);
        const fTags = problemFaces.slice(0, 2).map((f) => ann.face(f));
        const where = fTags.length ? ` at ${joinList(fTags)}` : '';
        why = `would seal off Outside shading${where} from the board border`;
      } else {
        const a = info.compA || [];
        const b = info.compB || [];
        problemFaces = (a.length <= b.length ? a : b).slice(0, 6);
        why = 'would split Inside shading into disconnected regions';
      }
      faces = problemFaces.length
        ? { in: [], out: [], clue: [], focus: [], problem: problemFaces, nudgeFocus: [] }
        : null;
      nudge = `Look at how ${clue} interacts with the surrounding shading.`;
      text = `Imagine ${clue} goes ${badDir} (dashed fence): that ${why} — so it must go ${goodDir} (${describeMarks(P, targets)}).`;
      return { text, nudge, faces };
    }
    default:
      return null;
  }
}
