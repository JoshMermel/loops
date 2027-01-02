// "Imagine a segment on or off": unified short-to-medium lookahead rule for rating and Hint.
//
// A hypothesis (e[x] = E_ON or e[x] = E_OFF on an undecided frontier edge) is followed with the easy
// Beginner rules + bookkeeping until something breaks (easy contradiction, or within AREA_STEPS steps
// a topological/parity contradiction). The derivation is then pruned by ablation to keep ONLY the steps
// the contradiction really depends on, and priced by the pruned chain length.
import {
  NONE, WHITE, BLACK, GRAY, UNKNOWN, OFF, LOOP, E_UNKNOWN, E_ON, E_OFF,
  propagate, lastPropChanges,
} from './logic.js';
import { onCount, availCount, availAtLeast2, applySets, areaContradiction, areaContradictionDetail } from './topology.js';
import {
  isSlitherSatisfied, isSlitherEdge,
} from './variants/slitherlink.js';
import {
  firstUnsatisfiedSlitherOnClose, findEasySlitherStep, slitherContradiction,
} from './variants/slitherlink_rules.js';
import {
  firstUnsatisfiedMidloop, isMidloopEdge,
} from './variants/midloop.js';
import {
  firstUnsatisfiedMidloopOnClose, findEasyMidloopStep, findMediumMidloopStep, midloopContradiction,
} from './variants/midloop_rules.js';
import {
  firstUnsatisfiedCastle,
} from './variants/castlewall.js';
import {
  firstUnsatisfiedCastleOnClose, castleContradiction, captureCastleParityBase, setCastleParityBase,
  findEasyCastleStep, findMediumCastleStep,
} from './variants/castlewall_rules.js';
import {
  firstUnsatisfiedCorral,
} from './variants/corral.js';
import {
  firstUnsatisfiedCorralOnClose, captureCorralParityBase, setCorralParityBase,
  isCorralFrontierEdge, findEasyCorralStep, findMediumCorralStep, corralContradiction,
} from './variants/corral_rules.js';
import {
  firstUnsatisfiedInout, isInoutEdge,
} from './variants/inout.js';
import {
  firstUnsatisfiedInoutOnClose, findEasyInoutStep, inoutContradiction,
} from './variants/inout_rules.js';
import {
  firstUnsatisfiedMyopia, isMyopiaEdge,
} from './variants/myopia.js';
import {
  firstUnsatisfiedMyopiaOnClose, findEasyMyopiaStep, myopiaContradiction,
} from './variants/myopia_rules.js';
import {
  firstUnsatisfiedGerade, isGeradeEdge,
} from './variants/geradeweg.js';
import {
  firstUnsatisfiedGeradeOnClose, geradeContradiction,
  findEasyGeradeStep, findMediumGeradeStep,
} from './variants/geradeweg_rules.js';
import {
  firstUnsatisfiedShingoki, isShingokiEdge,
} from './variants/shingoki.js';
import {
  firstUnsatisfiedShingokiOnClose, shingokiContradiction,
  findEasyShingokiStep, findMediumShingokiStep,
} from './variants/shingoki_rules.js';
import {
  firstUnsatisfiedBalance, isBalanceEdge,
} from './variants/balance.js';
import {
  firstUnsatisfiedBalanceOnClose, balanceContradiction,
  findEasyBalanceStep, findMediumBalanceStep,
} from './variants/balance_rules.js';
import {
  firstUnsatisfiedRegionVisit, isRegionVisitEdge,
} from './variants/regionvisits.js';
import {
  firstUnsatisfiedRegionVisitOnClose, regionVisitContradiction,
  findEasyRegionVisitStep, findMediumRegionVisitStep,
} from './variants/regionvisits_rules.js';
import {
  firstUnsatisfiedDetour, isDetourEdge,
} from './variants/detour.js';
import {
  firstUnsatisfiedDetourOnClose, detourContradiction,
  findEasyDetourStep, findMediumDetourStep,
} from './variants/detour_rules.js';
import {
  firstUnsatisfiedBlockSlither, isBlockSlitherEdge,
} from './variants/blockslither.js';
import {
  firstUnsatisfiedBlockSlitherOnClose, findEasyBlockSlitherStep, findMediumBlockSlitherStep, blockSlitherContradiction,
} from './variants/blockslither_rules.js';
import {
  firstUnsatisfiedDotchi, isDotchiEdge,
} from './variants/dotchi.js';
import {
  firstUnsatisfiedDotchiOnClose, dotchiContradiction,
  findEasyDotchiStep, findMediumDotchiStep,
} from './variants/dotchi_rules.js';
import {
  firstUnsatisfiedWaterwalk,
} from './variants/waterwalk.js';
import {
  firstUnsatisfiedWaterwalkOnClose, isWaterwalkEdge, waterwalkContradiction, findEasyWaterwalkStep, findMediumWaterwalkStep,
} from './variants/waterwalk_rules.js';
import {
  firstUnsatisfiedVslither,
} from './variants/vslither.js';
import {
  firstUnsatisfiedVslitherOnClose, isVslitherEdge, vslitherContradiction, findEasyVslitherStep, findMediumVslitherStep,
} from './variants/vslither_rules.js';
import {
  isMukkonnEdge, firstUnsatisfiedMukkonn,
} from './variants/mukkonn.js';
import {
  mukkonnContradiction, firstUnsatisfiedMukkonnOnClose,
  findEasyMukkonnStep, findMediumMukkonnStep,
} from './variants/mukkonn_rules.js';
import {
  isMaxiloopEdge, firstUnsatisfiedMaxiloop,
} from './variants/maxiloop.js';
import {
  maxiloopContradiction, firstUnsatisfiedMaxiloopOnClose,
  findEasyMaxiloopStep, findMediumMaxiloopStep,
} from './variants/maxiloop_rules.js';
import {
  isSwitchbackEdge, firstUnsatisfiedSwitchback,
} from './variants/switchback.js';
import {
  switchbackContradiction, firstUnsatisfiedSwitchbackOnClose,
  findEasySwitchbackStep, findMediumSwitchbackStep,
} from './variants/switchback_rules.js';
import {
  isInnieOutieEdge, firstUnsatisfiedInnieOutie,
} from './variants/innieoutie.js';
import {
  innieOutieContradiction, firstUnsatisfiedInnieOutieOnClose,
  findEasyInnieOutieStep, findMediumInnieOutieStep,
} from './variants/innieoutie_rules.js';
import {
  isTurncoatEdge, firstUnsatisfiedTurncoat,
} from './variants/turncoat.js';
import {
  turncoatContradiction, firstUnsatisfiedTurncoatOnClose,
  findEasyTurncoatStep, findMediumTurncoatStep,
} from './variants/turncoat_rules.js';
import {
  isCorridorElbowEdge, firstUnsatisfiedCorridorElbow,
} from './variants/corridorelbow.js';
import {
  firstUnsatisfiedCorridorElbowOnClose, corridorElbowContradiction,
  findEasyCorridorElbowStep, findMediumCorridorElbowStep,
} from './variants/corridorelbow_rules.js';

// Explicit per-variant fast path (mirrors js/logic.js propagate()) to avoid virtual dispatch in lookahead.
export const isFrontierEdge = (P, st, x) => (
  st.cell[P.edgeA[x]] === LOOP || st.cell[P.edgeB[x]] === LOOP
  || isSlitherEdge(P, x) || isMidloopEdge(P, x)
  || (P.hasCastle && P._ecwOff[x] < P._ecwOff[x + 1])
  || isCorralFrontierEdge(P, st, x)
  || isInoutEdge(P, x)
  || isMyopiaEdge(P, x)
  || isGeradeEdge(P, x)
  || isShingokiEdge(P, x)
  || isBalanceEdge(P, x)
  || isRegionVisitEdge(P, x)
  || isDetourEdge(P, x)
  || isBlockSlitherEdge(P, x)
  || isDotchiEdge(P, x)
  || isWaterwalkEdge(P, x)
  || isVslitherEdge(P, x)
  || isMukkonnEdge(P, x)
  || isMaxiloopEdge(P, x)
  || isSwitchbackEdge(P, x)
  || isInnieOutieEdge(P, x)
  || isTurncoatEdge(P, x)
  || isCorridorElbowEdge(P, x)
);

export const LOCAL_MAX = 63;  // imagineLocal (60..63) sits in Hard after direct named Hard rules (<= 58)
export const HARD_MAX = 79;   // imagineTrace (70..79) sits in Hard behind named structural/shading rules; imagineChain (>= 80) sits in Expert
const AREA_MIN_COST = 74; // minimum possible cost for a simple area/shading contradiction (Hard: 74..78)

// Medium/Hard inner rules allowed inside Expert `imagineChain` (never inside Hard `imagineLocal` or Hard `imagineTrace`).
const MEDIUM_INNER_RULES = new Set([
  'whiteBothStraight',
  'midLengthForce', 'midVertexParity',
  'castleRayDiff', 'castleTurnPair', 'castleRunBound', 'castleTurnExit',
  'corralGraySide', 'corralWallCap', 'corralSameLine', 'corralSeparate',
  'geradeMustStraight', 'geradeMustTurn', 'geradeSharedExit', 'geradeAdj2Wall', 'geradeEndConflict', 'geradePlacements',
  'shingokiWhiteAxisFit', 'shingokiGrayMustTurn', 'shingokiGrayMustStraight', 'shingokiBlackExitBlock', 'shingokiGrayExitBlock', 'shingokiOvershootCap', 'shingokiBlackReach', 'shingokiGrayReach', 'shingokiPlacements',
  'balanceNoPartner', 'balanceMustTurn', 'balanceArmCap', 'balanceSharedExit', 'balanceMinSpan',
  'regionBorderFloor', 'regionMaxSpan', 'regionNoEarlyExit', 'regionBorderCouple',
  'detourEdgeCount', 'detourTurnParity',
  'blockMergedChain', 'blockLineIn', 'blockSubsetSum', 'blockCornerBranch', 'blockDiagTransfer', 'blockTightVertex', 'blockPair', 'blockCornerSplit',
  'dotchiModeConflict', 'dotchiBothModes',
  'wwDiffMerge', 'wwShortMerge', 'wwForcedWaterExit',
  'vslitherCornerOverflow', 'vslitherForcedShare', 'vslitherCornerExit', 'vslitherAdjDiff',
  'mukkonnClueClash', 'mukkonnLoopClose', 'mukkonnTrappedDot',
  'maxiBorderBound', 'maxiNoEarlyExit', 'maxiMustSpan', 'maxiBlockMax',
  'iioDiagSame', 'iioEdgeMajority', 'iioAdjTransfer', 'iioMinorityEscape',
  'sbFarEndTurn', 'sbOneSidedAxis', 'sbForcedEndSide',
  'tcNoSameTurn', 'tcSameAdjBridge', 'tcOneSidedAxis',
  'ceCorridorCorner', 'ceElbowCorner',
]);

/** True when an area/topological contradiction is compact & easy for a human to spot (Hard with an atomic/channel hypothetical). */
function isSimpleAreaBroke(broke) {
  if (!broke || broke.kind !== 'area') return false;
  if (broke.subkind === 'oddEnds') {
    return (broke.ends ? broke.ends.length : 99) <= 3 && (broke.area ? broke.area.length : 99) <= 12;
  }
  if (broke.subkind === 'chokepoint' || broke.subkind === 'checker') {
    return (broke.area ? broke.area.length : 99) <= 12;
  }
  return false;
}

/** True when step 0 is an atomic clue reaction folded directly into the hypothesis phrasing. */
export function isFoldedAtomicStep0(P, edge, step0, grayCell = -1) {
  if (grayCell >= 0 || !step0 || !step0.info) return false;
  if (step0.rule === 'blackExtend' && P.ed[step0.info.cell * 4 + step0.info.dir] === edge) return true;
  if (step0.rule === 'blackWall' && P.ed[step0.info.cell * 4 + step0.info.blockedDir] === edge) return true;
  if (step0.rule === 'whiteStraight' && (step0.info.cell === P.edgeA[edge] || step0.info.cell === P.edgeB[edge])) return true;
  if (step0.rule === 'shingokiWhiteAxis' && (step0.info.cell === P.edgeA[edge] || step0.info.cell === P.edgeB[edge])) return true;
  if (step0.rule === 'midVertexAxis' && (step0.info.cell === P.edgeA[edge] || step0.info.cell === P.edgeB[edge])) return true;
  if (step0.rule === 'midSymExtend' && P.hasMidloop && step0.info.midIdx !== undefined) {
    const m = P.midloop[step0.info.midIdx];
    const cols = P.cols;
    const a = P.edgeA[edge], b = P.edgeB[edge];
    if (m && a >= 0 && b >= 0) {
      const horiz = ((a / cols) | 0) === ((b / cols) | 0);
      if (step0.info.axis === 1 && horiz && ((a / cols) | 0) === ((m.a / cols) | 0)) return true;
      if (step0.info.axis === 0 && !horiz && (a % cols) === (m.a % cols)) return true;
    }
  }
  if (step0.rule === 'slitherCount' && P.hasSlither && step0.info.n === 3 && step0.info.mode === 'fill' && step0.info.face >= 0) {
    const f4 = step0.info.face * 4;
    for (let d = 0; d < 4; d++) if (P.faceEdges[f4 + d] === edge) return true;
  }
  if ((step0.rule === 'geradeOneWall' || step0.rule === 'geradeTurnExtend'
    || step0.rule === 'shingokiBlackWall' || step0.rule === 'balanceWhiteHalf')
    && (step0.info.cell === P.edgeA[edge] || step0.info.cell === P.edgeB[edge])) return true;
  return false;
}

/**
 * Count human mental steps in a chain:
 *   - Consecutive CONNECTED `forcedExits` hops (a forced channel) count as 1 step;
 *     disconnected parallel `forcedExits` (like two sides of a black dot) count separately.
 *   - Consecutive `deadEnd` hops (a dead-end corridor collapse) count as 1 step.
 *   - A folded atomic step-0 reaction (`blackExtend`/`blackWall`/`whiteStraight`/`midSymExtend`)
 *     does not add an extra step (0 extra steps when it is the only step before a contradiction).
 */
function countMentalSteps(P, edge, steps, grayCell = -1) {
  if (!steps.length) return 0;
  const start = isFoldedAtomicStep0(P, edge, steps[0], grayCell) ? 1 : 0;
  if (start >= steps.length) return 0;
  let n = 0;
  let prevRule = null;
  let prevOnEnds = null;
  for (let i = start; i < steps.length; i++) {
    const s = steps[i];
    const r = s.rule;
    const curCell = s.info && s.info.cell !== undefined ? s.info.cell : -1;
    // Two consecutive forcedExits form a connected channel ONLY when the next step's vertex
    // is literally an endpoint of the previous step's newly drawn E_ON edge (shared vertex, not adjacent cell!).
    const collapseForced = r === 'forcedExits' && prevRule === 'forcedExits'
      && prevOnEnds && curCell >= 0 && prevOnEnds.includes(curCell);
    const collapseDead = r === 'deadEnd' && prevRule === 'deadEnd';
    if (!collapseForced && !collapseDead) n++;
    prevRule = r;
    if (r === 'forcedExits') {
      prevOnEnds = [];
      for (let k = 0; k < s.sets.length; k++) {
        const [kind, idx, v] = s.sets[k];
        if (kind === 'e' && v === E_ON) prevOnEnds.push(P.edgeA[idx], P.edgeB[idx]);
      }
    } else {
      prevOnEnds = null;
    }
  }
  return n;
}

/** Sound lower bound on classifyImagine() cost given raw kept step count, area flag, and frontier flag. */
export function minImagineCost(nSteps, area, isFrontier) {
  if (!isFrontier) return 84;
  if (area) return AREA_MIN_COST;
  if (nSteps >= 2) return 72;
  return 60 + nSteps;
}

/**
 * Classify a pruned imagined chain by 2D human cognitive load (hypothetical complexity × contradiction complexity):
 *   - imagineLocal (Hard, 60..63): 1-step tight local breakage from a circle/open end
 *   - imagineTrace (Hard, 70..79):
 *       (a) atomic hypothetical (or 1 pure forced channel, 0 clue hops) -> immediate simple topological contradiction, OR
 *       (b) compact connected thread or parallel depth-1 pinch (<= 2 mental steps, maxDist <= 4) -> local or earlyClose breakage
 *   - imagineChain (Expert, >= 80): 2-stage clue->topology lookahead, 3+ mental steps / multi-channel, large area, or non-frontier
 */
// Reusable zero-allocation scratch buffers for `classifyImagine` (never called recursively)
let clsStampN = 0;
let clsClusterStamp = new Int32Array(0);
let clsPrevStamp = new Int32Array(0);
let clsCurStamp = new Int32Array(0);
let clsStampSeq = 0;
let clsClusterList = new Int32Array(0);
let clsPrevList = new Int32Array(0);
let clsCurList = new Int32Array(0);
const clsClueIds = new Int32Array(64);
const clsPrevOnEnds = [];

function ensureClsScratch(N) {
  if (clsStampN >= N) return;
  clsStampN = N;
  clsClusterStamp = new Int32Array(N);
  clsPrevStamp = new Int32Array(N);
  clsCurStamp = new Int32Array(N);
  clsClusterList = new Int32Array(N);
  clsPrevList = new Int32Array(N);
  clsCurList = new Int32Array(N);
}

export function classifyImagine(P, baseState, edge, steps, broke, area, grayCell = -1) {
  const a = grayCell >= 0 ? grayCell : P.edgeA[edge];
  const b = grayCell >= 0 ? grayCell : P.edgeB[edge];
  const cols = P.cols;
  const aR = (a / cols) | 0, aC = a - aR * cols;
  const bR = (b / cols) | 0, bC = b - bR * cols;

  ensureClsScratch(P.N);
  if (clsStampSeq >= 0x7ffffff0 - steps.length - 4) {
    clsClusterStamp.fill(0);
    clsPrevStamp.fill(0);
    clsCurStamp.fill(0);
    clsStampSeq = 0;
  }
  const clusterStamp = ++clsStampSeq;
  let prevStamp = ++clsStampSeq;

  const isFrontier = grayCell >= 0 || isFrontierEdge(P, baseState, edge);
  const nSteps = steps.length;
  const mentalSteps = countMentalSteps(P, edge, steps, grayCell);
  const earlyClose = !!(broke && (broke.kind === 'earlyClose' || broke.kind === 'twoLoops'));
  const folded0 = isFoldedAtomicStep0(P, edge, steps[0], grayCell);

  // Check whether every non-folded step is purely a channel/dead-end (0 extra clue hops)
  let allChannelOrFolded = true;
  for (let i = folded0 ? 1 : 0; i < nSteps; i++) {
    const rn = steps[i].rule;
    if (rn !== 'forcedExits' && rn !== 'deadEnd') { allChannelOrFolded = false; break; }
  }

  let usesEarlyCloseRule = false;
  let maxDist = 0;
  let disjointJumps = 0;
  let tipSwitches = 0;

  let clusterLen = 0;
  clsClusterStamp[a] = clusterStamp; clsClusterList[clusterLen++] = a;
  if (b !== a) { clsClusterStamp[b] = clusterStamp; clsClusterList[clusterLen++] = b; }

  let prevLen = 0;
  clsPrevStamp[a] = prevStamp; clsPrevList[prevLen++] = a;
  if (b !== a) { clsPrevStamp[b] = prevStamp; clsPrevList[prevLen++] = b; }

  let clueCount = 0;
  const addClueId = (code) => {
    for (let j = 0; j < clueCount; j++) if (clsClueIds[j] === code) return;
    if (clueCount < clsClueIds.length) clsClueIds[clueCount++] = code;
  };
  if (grayCell >= 0) addClueId(grayCell);

  const recordInfoClue = (inf) => {
    if (inf.midIdx !== undefined && inf.midIdx >= 0) { addClueId((1 << 20) | inf.midIdx); return; }
    if (inf.castleIdx !== undefined && inf.castleIdx >= 0) { addClueId((2 << 20) | inf.castleIdx); return; }
    if (inf.corralIdx !== undefined && inf.corralIdx >= 0) { addClueId((3 << 20) | inf.corralIdx); return; }
    if (inf.myIdx !== undefined && inf.myIdx >= 0) { addClueId((4 << 20) | inf.myIdx); return; }
    if (inf.myopiaIdx !== undefined && inf.myopiaIdx >= 0) { addClueId((4 << 20) | inf.myopiaIdx); return; }
    if (inf.rvIdx !== undefined && inf.rvIdx >= 0) { addClueId((5 << 20) | inf.rvIdx); return; }
    if (inf.dtIdx !== undefined && inf.dtIdx >= 0) { addClueId((6 << 20) | inf.dtIdx); return; }
    if (inf.tileIdx !== undefined && inf.tileIdx >= 0) { addClueId((8 << 20) | inf.tileIdx); return; }
    if (inf.blockIdx !== undefined && inf.blockIdx >= 0) { addClueId((9 << 20) | inf.blockIdx); return; }
    if (inf.face !== undefined && inf.face >= 0) { addClueId((7 << 20) | inf.face); return; }
    if (inf.cell !== undefined && inf.cell >= 0) { addClueId(inf.cell); }
  };
  if (broke) {
    const k = broke.kind;
    if (k !== 'stranded' && k !== 'threeLines' && k !== 'earlyClose' && k !== 'twoLoops'
      && k !== 'offLine' && k !== 'area' && k !== 'conflict') {
      recordInfoClue(broke);
    }
  }

  let prevRule = null;
  let hasPrevOnEnds = false;
  const edgeA = P.edgeA, edgeB = P.edgeB;
  for (let i = 0; i < nSteps; i++) {
    const s = steps[i];
    const rn = s.rule;
    const inf = s.info;
    if (inf && rn !== 'forcedExits' && rn !== 'deadEnd' && rn !== 'noEarlyClose') {
      recordInfoClue(inf);
    }
    if (rn === 'noEarlyClose') usesEarlyCloseRule = true;

    const curStamp = ++clsStampSeq;
    let curLen = 0;
    if (inf && inf.cell !== undefined && inf.cell >= 0) {
      clsCurStamp[inf.cell] = curStamp;
      clsCurList[curLen++] = inf.cell;
    }
    // For face-based long-range clues (e.g. Corral/Myopia), include the clue's face distance in maxDist
    // so an 8-clue five rows away isn't scored as a tight local step.
    if (inf && inf.face !== undefined && inf.face >= 0 && cols > 1) {
      const fc = cols - 1;
      const fr = (inf.face / fc) | 0;
      const fcol = inf.face - fr * fc;
      let fd = 9999;
      for (let dr = 0; dr <= 1; dr++) {
        const rr = fr + dr;
        for (let dc = 0; dc <= 1; dc++) {
          const cc = fcol + dc;
          const da = (rr > aR ? rr - aR : aR - rr) + (cc > aC ? cc - aC : aC - cc);
          const db = (rr > bR ? rr - bR : bR - rr) + (cc > bC ? cc - bC : bC - cc);
          const dmin = da < db ? da : db;
          if (dmin < fd) fd = dmin;
        }
      }
      if (fd > maxDist) maxDist = fd;
      // Jumping through a non-adjacent clue (fd >= 2) to draw a disconnected segment (no shared vertex with prevCells)
      // requires shifting focus across disconnected segments -> Expert.
      if (fd >= 2) {
        const sets = s.sets;
        for (let k = 0; k < sets.length; k++) {
          const stSet = sets[k];
          if (stSet[0] === 'e' && stSet[2] === E_ON) {
            const ex = stSet[1];
            if (clsPrevStamp[edgeA[ex]] !== prevStamp && clsPrevStamp[edgeB[ex]] !== prevStamp) {
              tipSwitches++;
              break;
            }
          }
        }
      }
    }
    const sets = s.sets;
    for (let k = 0; k < sets.length; k++) {
      const stSet = sets[k];
      const kind = stSet[0], idx = stSet[1];
      if (kind === 'c' || kind === 'g' || kind === 'sg' || kind === 'tcg') {
        if (clsCurStamp[idx] !== curStamp) { clsCurStamp[idx] = curStamp; clsCurList[curLen++] = idx; }
      } else if (kind === 'e') {
        const ea = edgeA[idx], eb = edgeB[idx];
        if (clsCurStamp[ea] !== curStamp) { clsCurStamp[ea] = curStamp; clsCurList[curLen++] = ea; }
        if (clsCurStamp[eb] !== curStamp) { clsCurStamp[eb] = curStamp; clsCurList[curLen++] = eb; }
      }
    }
    let touchesCluster = false;
    let touchesPrev = false;
    for (let ci = 0; ci < curLen; ci++) {
      const c = clsCurList[ci];
      const cr = (c / cols) | 0, cc = c - cr * cols;
      const da = (cr > aR ? cr - aR : aR - cr) + (cc > aC ? cc - aC : aC - cc);
      const db = (cr > bR ? cr - bR : bR - cr) + (cc > bC ? cc - bC : bC - cc);
      const d = da < db ? da : db;
      if (d > maxDist) maxDist = d;
      if (!touchesCluster) {
        for (let pi = 0; pi < clusterLen; pi++) {
          const p = clsClusterList[pi];
          const pr = (p / cols) | 0, pc = p - pr * cols;
          if ((cr > pr ? cr - pr : pr - cr) + (cc > pc ? cc - pc : pc - cc) <= 1) { touchesCluster = true; break; }
        }
      }
      if (!touchesPrev) {
        for (let pi = 0; pi < prevLen; pi++) {
          const p = clsPrevList[pi];
          const pr = (p / cols) | 0, pc = p - pr * cols;
          if ((cr > pr ? cr - pr : pr - cr) + (cc > pc ? cc - pc : pc - cc) <= 1) { touchesPrev = true; break; }
        }
      }
    }
    if (curLen > 0) {
      if (!touchesCluster) disjointJumps++;
      const disconnectedForcedShift = rn === 'forcedExits' && (
        (prevRule === 'forcedExits' && hasPrevOnEnds && !(inf && inf.cell >= 0 && clsPrevOnEnds.includes(inf.cell)))
        || (i === 0 && grayCell < 0 && inf && inf.cell >= 0 && inf.cell !== a && inf.cell !== b)
      );
      if (!touchesPrev || disconnectedForcedShift) tipSwitches++;
      prevStamp = ++clsStampSeq;
      prevLen = curLen;
      for (let ci = 0; ci < curLen; ci++) {
        const c = clsCurList[ci];
        if (clsClusterStamp[c] !== clusterStamp) {
          clsClusterStamp[c] = clusterStamp;
          clsClusterList[clusterLen++] = c;
        }
        clsPrevStamp[c] = prevStamp;
        clsPrevList[ci] = c;
      }
    }
    prevRule = rn;
    if (rn === 'forcedExits') {
      clsPrevOnEnds.length = 0;
      for (let k = 0; k < sets.length; k++) {
        const stSet = sets[k];
        if (stSet[0] === 'e' && stSet[2] === E_ON) clsPrevOnEnds.push(edgeA[stSet[1]], edgeB[stSet[1]]);
      }
      hasPrevOnEnds = true;
    } else {
      hasPrevOnEnds = false;
    }
  }

  // Only measure breakage cell for local breakages (earlyClose.cell is an unrelated loop cell outside the cycle)
  if (broke && !earlyClose && !area && broke.cell !== undefined && broke.cell >= 0) {
    const bc = broke.cell;
    const br = (bc / cols) | 0, bcol = bc - br * cols;
    const da = (br > aR ? br - aR : aR - br) + (bcol > aC ? bcol - aC : aC - bcol);
    const db = (br > bR ? br - bR : bR - br) + (bcol > bC ? bcol - bC : bC - bcol);
    const d = da < db ? da : db;
    if (d > maxDist) maxDist = d;
    let touchesCluster = false;
    for (let pi = 0; pi < clusterLen; pi++) {
      const p = clsClusterList[pi];
      const pr = (p / cols) | 0, pc = p - pr * cols;
      if ((br > pr ? br - pr : pr - br) + (bcol > pc ? bcol - pc : pc - bcol) <= 1) { touchesCluster = true; break; }
    }
    if (!touchesCluster) disjointJumps++;
  }

  const contiguous = disjointJumps === 0 && !usesEarlyCloseRule;
  const pureThread = contiguous && tipSwitches === 0;
  let hasMediumInner = false;
  for (let i = 0; i < nSteps; i++) {
    if (MEDIUM_INNER_RULES.has(steps[i].rule)) { hasMediumInner = true; break; }
  }

  if (!hasMediumInner && !area && !earlyClose && isFrontier && contiguous && nSteps <= 1 && maxDist <= 2) {
    const cost = 60 + nSteps + maxDist;
    return { rule: 'imagineLocal', tier: 'Hard', cost, maxDist, pureThread, isFrontier, mentalSteps };
  }
  const areaSimple = area && isSimpleAreaBroke(broke);
  if (!hasMediumInner && area && areaSimple && isFrontier && contiguous && allChannelOrFolded && clueCount <= 1 && mentalSteps <= 1) {
    const areaLen = broke && broke.area ? broke.area.length : 0;
    const cost = Math.min(HARD_MAX, 74 + 2 * mentalSteps + (areaLen > 6 ? 2 : 0));
    return { rule: 'imagineTrace', tier: 'Hard', cost, maxDist, pureThread, isFrontier, mentalSteps, areaSimple };
  }
  if (!hasMediumInner && !area && isFrontier && pureThread && clueCount <= 1 && mentalSteps <= 2 && maxDist <= 4) {
    const cost = Math.min(HARD_MAX, 70 + 2 * Math.max(1, mentalSteps) + Math.min(3, maxDist));
    return { rule: 'imagineTrace', tier: 'Hard', cost, maxDist, pureThread, isFrontier, mentalSteps };
  }
  const areaPenalty = area ? (areaSimple ? 6 : 14) : 0;
  const cost = 80 + 4 * Math.max(1, mentalSteps) + areaPenalty + (pureThread ? 0 : 6) + (isFrontier ? 0 : 4);
  return { rule: 'imagineChain', tier: 'Expert', cost, maxDist, pureThread, isFrontier, mentalSteps, areaSimple };
}

const MAX_CAND = 10;
const MAX_STEPS = 24;
const AREA_STEPS = 10;

let scratchOnc = new Int8Array(0);

const insertSortNum = (arr) => {
  for (let i = 1; i < arr.length; i++) {
    const v = arr[i];
    let j = i - 1;
    while (j >= 0 && arr[j] > v) { arr[j + 1] = arr[j]; j--; }
    arr[j + 1] = v;
  }
};

let scratchParent = new Int16Array(0);
let bkQueue = new Int32Array(0);
let bkInQ = new Uint8Array(0);
let propCellBuf = new Int8Array(0);
let propEdgeBuf = new Int8Array(0);
let propClueBuf = new Uint8Array(0);
let propShColorBuf = new Uint8Array(0);
let propTcColorBuf = new Uint8Array(0);
let dirtyFlag = new Uint8Array(0);
let dirtyFaceFlag = new Uint8Array(0);
let dirtyMidFlag = new Uint8Array(0);
let dirtyCastleFlag = new Uint8Array(0);
let dirtyCorralFlag = new Uint8Array(0);

/**
 * Easy contradiction check (local rule violations + early closed loop).
 * Optional `scope` restricts local checks to `scope.cells / whites / blacks` (dirty cone from hypothesis)
 * and skips the O(N + E) cycle union-find when `scope.checkCycle === false`.
 * Returns null if OK, or { kind, cell?, edge?, cells? } describing what broke.
 */
export function easyContradiction(P, st, scope = null) {
  const { N, numEdges, ed, ed2, nb, edgeA, edgeB } = P;
  const clue = st.clue || P.clue;
  const { cell, e } = st;
  const whites = scope ? scope.whites : (st.hasGray ? P.clueCells.filter((i) => clue[i] === WHITE) : P.whites);
  const blacks = scope ? scope.blacks : (st.hasGray ? P.clueCells.filter((i) => clue[i] === BLACK) : P.blacks);
  const grays = !st.hasGray ? null : P.grays.filter((i) => clue[i] === GRAY);

  // 1. Cell degree / OFF consistency
  if (scope) {
    const sc = scope.cells;
    for (let k = 0; k < sc.length; k++) {
      const i = sc[k];
      const s = cell[i];
      if (s === OFF) {
        if (clue[i] !== NONE) return { kind: 'clueOff', cell: i };
        for (let d = 0; d < 4; d++) {
          const x = ed[i * 4 + d];
          if (x >= 0 && e[x] === E_ON) return { kind: 'offLine', cell: i, edge: x };
        }
        continue;
      }
      const on = onCount(P, st, i);
      if (on > 2) return { kind: 'threeLines', cell: i };
      if (s === LOOP || on > 0) {
        if (!availAtLeast2(P, st, i)) return { kind: 'stranded', cell: i, ways: availCount(P, st, i) };
      }
    }
  } else {
    if (scratchOnc.length < N) scratchOnc = new Int8Array(N);
    const onc = scratchOnc;
    onc.fill(0, 0, N);
    for (let x = 0; x < numEdges; x++) if (e[x] === E_ON) { onc[edgeA[x]]++; onc[edgeB[x]]++; }
    for (let i = 0; i < N; i++) {
      const s = cell[i];
      const on = onc[i];
      if (s === OFF) {
        if (clue[i] !== NONE) return { kind: 'clueOff', cell: i };
        if (on > 0) {
          for (let d = 0; d < 4; d++) {
            const x = ed[i * 4 + d];
            if (x >= 0 && e[x] === E_ON) return { kind: 'offLine', cell: i, edge: x };
          }
        }
        continue;
      }
      if (on > 2) return { kind: 'threeLines', cell: i };
      if (s === LOOP || on > 0) {
        const i4 = i * 4;
        let av = 0;
        for (let d = 0; d < 4; d++) {
          const x = ed[i4 + d];
          if (x < 0) continue;
          const ev = e[x];
          if (ev === E_OFF) continue;
          const j = nb[i4 + d];
          if (cell[j] === OFF) continue;
          if (ev !== E_ON && onc[j] >= 2) continue;
          av++;
        }
        if (av < 2) return { kind: 'stranded', cell: i, ways: av };
      }
    }
  }

  // 2. White circles
  for (let wi = 0; wi < whites.length; wi++) {
    const i = whites[wi];
    const u = ed[i * 4 + 0], r = ed[i * 4 + 1], dn = ed[i * 4 + 2], l = ed[i * 4 + 3];
    const u2 = ed2[i * 4 + 0], r2 = ed2[i * 4 + 1], d2 = ed2[i * 4 + 2], l2 = ed2[i * 4 + 3];
    let vOk = u >= 0 && dn >= 0 && e[u] !== E_OFF && e[dn] !== E_OFF;
    let hOk = r >= 0 && l >= 0 && e[r] !== E_OFF && e[l] !== E_OFF;
    if ((r >= 0 && e[r] === E_ON) || (l >= 0 && e[l] === E_ON)) vOk = false;
    if ((u >= 0 && e[u] === E_ON) || (dn >= 0 && e[dn] === E_ON)) hOk = false;
    const vBothStraight = vOk && u2 >= 0 && e[u2] === E_ON && d2 >= 0 && e[d2] === E_ON;
    const hBothStraight = hOk && r2 >= 0 && e[r2] === E_ON && l2 >= 0 && e[l2] === E_ON;
    if (vBothStraight) vOk = false;
    if (hBothStraight) hOk = false;
    if (!vOk && !hOk) {
      if (vBothStraight) {
        const throughEdge = (u >= 0 && e[u] === E_UNKNOWN) ? u : ((dn >= 0 && e[dn] === E_UNKNOWN) ? dn : -1);
        return { kind: 'whiteBroken', cell: i, reason: 'bothStraight', throughEdge };
      }
      if (hBothStraight) {
        const throughEdge = (r >= 0 && e[r] === E_UNKNOWN) ? r : ((l >= 0 && e[l] === E_UNKNOWN) ? l : -1);
        return { kind: 'whiteBroken', cell: i, reason: 'bothStraight', throughEdge };
      }
      return { kind: 'whiteBroken', cell: i };
    }
  }

  // 3. Black circles
  for (let bi = 0; bi < blacks.length; bi++) {
    const i = blacks[bi];
    const can = [false, false, false, false];
    for (let d = 0; d < 4; d++) {
      const x1 = ed[i * 4 + d], x2 = ed2[i * 4 + d], n1 = nb[i * 4 + d];
      let ok = x1 >= 0 && x2 >= 0 && e[x1] !== E_OFF && e[x2] !== E_OFF && cell[n1] !== OFF && cell[P.step2[i * 4 + d]] !== OFF;
      if (ok && clue[n1] === BLACK) ok = false;
      if (ok) {
        const p1 = ed[n1 * 4 + ((d + 1) & 3)], p2 = ed[n1 * 4 + ((d + 3) & 3)];
        if ((p1 >= 0 && e[p1] === E_ON) || (p2 >= 0 && e[p2] === E_ON)) ok = false;
      }
      can[d] = ok;
    }
    const eu = ed[i * 4 + 0], er = ed[i * 4 + 1], edown = ed[i * 4 + 2], el = ed[i * 4 + 3];
    if ((!can[0] && !can[2]) || (!can[1] && !can[3])) return { kind: 'blackBroken', cell: i };
    if (eu >= 0 && edown >= 0 && e[eu] === E_ON && e[edown] === E_ON) return { kind: 'blackStraight', cell: i };
    if (er >= 0 && el >= 0 && e[er] === E_ON && e[el] === E_ON) return { kind: 'blackStraight', cell: i };
    for (let d = 0; d < 4; d++) {
      const x1 = ed[i * 4 + d];
      if (x1 >= 0 && e[x1] === E_ON && !can[d]) return { kind: 'blackBroken', cell: i };
    }
  }

  // 3b. Unresolved gray circles: must remain compatible with at least one of white or black
  if (grays) {
    for (let gi = 0; gi < grays.length; gi++) {
      const i = grays[gi];
      const u = ed[i * 4 + 0], r = ed[i * 4 + 1], dn = ed[i * 4 + 2], l = ed[i * 4 + 3];
      const u2 = ed2[i * 4 + 0], r2 = ed2[i * 4 + 1], d2 = ed2[i * 4 + 2], l2 = ed2[i * 4 + 3];
      let vOk = u >= 0 && dn >= 0 && e[u] !== E_OFF && e[dn] !== E_OFF;
      let hOk = r >= 0 && l >= 0 && e[r] !== E_OFF && e[l] !== E_OFF;
      if ((r >= 0 && e[r] === E_ON) || (l >= 0 && e[l] === E_ON)) vOk = false;
      if ((u >= 0 && e[u] === E_ON) || (dn >= 0 && e[dn] === E_ON)) hOk = false;
      if (vOk && u2 >= 0 && e[u2] === E_ON && d2 >= 0 && e[d2] === E_ON) vOk = false;
      if (hOk && r2 >= 0 && e[r2] === E_ON && l2 >= 0 && e[l2] === E_ON) hOk = false;
      if (vOk || hOk) continue;

      const canLeg = (d) => {
        const x1 = ed[i * 4 + d], x2 = ed2[i * 4 + d], n1 = nb[i * 4 + d], opp = ed[i * 4 + (d ^ 2)];
        if (x1 < 0 || x2 < 0 || e[x1] === E_OFF || e[x2] === E_OFF || cell[n1] === OFF || cell[P.step2[i * 4 + d]] === OFF) return false;
        if (opp >= 0 && e[opp] === E_ON) return false;
        if (clue[n1] === BLACK) return false;
        const p1 = ed[n1 * 4 + ((d + 1) & 3)], p2 = ed[n1 * 4 + ((d + 3) & 3)];
        return !((p1 >= 0 && e[p1] === E_ON) || (p2 >= 0 && e[p2] === E_ON));
      };
      if (!((canLeg(0) || canLeg(2)) && (canLeg(1) || canLeg(3)))) {
        return { kind: 'grayBroken', cell: i };
      }
    }
  }

  // 3c. Slitherlink numbered faces: on <= n <= on + unk
  if (P.hasSlither) {
    const sc = slitherContradiction(P, st, scope ? scope.faces : null);
    if (sc) return sc;
  }

  // 3d. Mid-loop dot contradiction (before O(N+E) cycle check; scoped to dirty rows/cols when scoped)
  if (P.hasMidloop) {
    const mc = midloopContradiction(P, st, scope ? scope.mids : null);
    if (mc) return mc;
  }

  // 3e. Castle Wall ray/parity contradiction
  if (P.hasCastle) {
    const cc = castleContradiction(P, st, scope ? scope.castles : null);
    if (cc) return cc;
  }

  // 3f. Corral sightline/inside contradiction
  if (P.hasCorral) {
    const kc = corralContradiction(P, st, scope ? scope.corrals : null);
    if (kc) return kc;
  }

  // 3g. Inside/Outside border or adjacent-pair contradiction
  if (P.hasInout) {
    const ioc = inoutContradiction(P, st);
    if (ioc) return ioc;
  }

  // 3h. Myopia ray distance contradiction
  if (P.hasMyopia) {
    const myc = myopiaContradiction(P, st);
    if (myc) return myc;
  }

  // 3i. Geradeweg segment-length contradiction
  if (P.hasGeradeweg) {
    const gwc = geradeContradiction(P, st);
    if (gwc) return gwc;
  }

  // 3j. Shingoki segment-sum contradiction
  if (P.hasShingoki) {
    const shc = shingokiContradiction(P, st);
    if (shc) return shc;
  }

  // 3k. Balance Loop arm-length contradiction
  if (P.hasBalance) {
    const blc = balanceContradiction(P, st);
    if (blc) return blc;
  }

  // 3l. Region Visits (Entry-Exit / Double Back) contradiction
  if (P.hasRegionVisits) {
    const rvc = regionVisitContradiction(P, st);
    if (rvc) return rvc;
  }

  // 3m. Detour turn-count contradiction
  if (P.hasDetour) {
    const dtc = detourContradiction(P, st);
    if (dtc) return dtc;
  }

  // 3n. Block Slitherlink count/subset contradiction
  if (P.hasBlockSlither) {
    const bsc = blockSlitherContradiction(P, st);
    if (bsc) return bsc;
  }

  // 3o. Dotchi-Loop region uniformity contradiction
  if (P.hasDotchi) {
    const dlc = dotchiContradiction(P, st);
    if (dlc) return dlc;
  }

  // 3p. Water Walk max-2 water / land-section contradiction
  if (P.hasWaterwalk) {
    const wwc = waterwalkContradiction(P, st);
    if (wwc) return wwc;
  }

  // 3q. Vertex Slitherlink visited-corner contradiction
  if (P.hasVslither) {
    const vsc = vslitherContradiction(P, st);
    if (vsc) return vsc;
  }

  // 3r. Mukkonn Enn directional arm contradiction
  if (P.hasMukkonn) {
    const mkc = mukkonnContradiction(P, st);
    if (mkc) return mkc;
  }

  // 3s. Maxi Loop region max-visit-length contradiction
  if (P.hasMaxiloop) {
    const mxc = maxiloopContradiction(P, st);
    if (mxc) return mxc;
  }

  // 3t. Switchback straight/end-turn contradiction
  if (P.hasSwitchback) {
    const sbc = switchbackContradiction(P, st);
    if (sbc) return sbc;
  }

  // 3u. Innie & Outie 90°-turn or quadrant shade-count contradiction
  if (P.hasInnieOutie) {
    const iioc = innieOutieContradiction(P, st);
    if (iioc) return iioc;
  }

  // 3v. Turncoat straight-through / monochrome-shaft / turn-alternation contradiction
  if (P.hasTurncoat) {
    const tcc = turncoatContradiction(P, st);
    if (tcc) return tcc;
  }

  // 3w. Corridor & Elbow valid-mask contradiction
  if (P.hasCorridorElbow) {
    const cec = corridorElbowContradiction(P, st);
    if (cec) return cec;
  }

  // 4. Early closed loop (or 2 cycles) — skip when no E_ON edge was added in the hypothesis
  if (scope) {
    if (!scope.checkCycle) return null;
    if (scope.newOn) {
      const newOn = scope.newOn;
      let closed = false;
      for (let k = 0; k < newOn.length; k++) {
        const ex = newOn[k];
        const a = edgeA[ex], b = edgeB[ex];
        let prev = b, cur = a;
        for (let hop = 0; hop <= N; hop++) {
          const c4 = cur * 4;
          let nxt = -1;
          let y = ed[c4];
          if (y >= 0 && e[y] === E_ON && nb[c4] !== prev) nxt = nb[c4];
          else {
            y = ed[c4 + 1];
            if (y >= 0 && e[y] === E_ON && nb[c4 + 1] !== prev) nxt = nb[c4 + 1];
            else {
              y = ed[c4 + 2];
              if (y >= 0 && e[y] === E_ON && nb[c4 + 2] !== prev) nxt = nb[c4 + 2];
              else {
                y = ed[c4 + 3];
                if (y >= 0 && e[y] === E_ON && nb[c4 + 3] !== prev) nxt = nb[c4 + 3];
              }
            }
          }
          if (nxt < 0) break;
          if (nxt === b) { closed = true; break; }
          prev = cur;
          cur = nxt;
        }
        if (closed) break;
      }
      newOn.length = 0;
      if (!closed) return null;
    }
  }
  if (scratchParent.length < N) scratchParent = new Int16Array(N);
  const parent = scratchParent;
  for (let i = 0; i < N; i++) parent[i] = i;
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  let cyc = -1, cycCount = 0;
  for (let x = 0; x < numEdges; x++) {
    if (e[x] !== E_ON) continue;
    const ra = find(edgeA[x]), rb = find(edgeB[x]);
    if (ra === rb) { cyc = ra; cycCount++; } else parent[ra] = rb;
  }
  if (cycCount > 1) return { kind: 'twoLoops' };
  if (cyc >= 0) {
    cyc = find(cyc);
    for (let i = 0; i < N; i++) {
      if (cell[i] === LOOP && find(i) !== cyc) return { kind: 'earlyClose', cell: i };
    }
    if (P.hasSlither && !isSlitherSatisfied(P, e)) {
      const fe = P.faceEdges;
      for (let si = 0; si < P.slither.length; si++) {
        const sc = P.slither[si];
        const f4 = sc.f * 4;
        let on = 0;
        for (let d = 0; d < 4; d++) if (fe[f4 + d] >= 0 && e[fe[f4 + d]] === E_ON) on++;
        if (on !== sc.n) return { kind: 'earlyClose', face: sc.f, n: sc.n };
      }
    }
    if (P.hasMidloop) {
      const badMid = firstUnsatisfiedMidloop(P, e);
      if (badMid >= 0) {
        const mc = midloopContradiction(P, st, null);
        return mc || { kind: 'earlyClose', midIdx: badMid };
      }
    }
    if (P.hasCastle) {
      const badCw = firstUnsatisfiedCastle(P, e);
      if (badCw >= 0) {
        const cc = castleContradiction(P, st, null);
        return cc || { kind: 'earlyClose', castleIdx: badCw };
      }
    }
    if (P.hasCorral) {
      const badKr = firstUnsatisfiedCorral(P, e);
      if (badKr >= 0) {
        const kc = corralContradiction(P, st, null);
        return kc || { kind: 'earlyClose', corralIdx: badKr };
      }
    }
    if (P.hasInout) {
      const badIo = firstUnsatisfiedInout(P, e);
      if (badIo >= 0) {
        const ioc = inoutContradiction(P, st);
        return ioc || { kind: 'earlyClose', inoutIdx: badIo };
      }
    }
    if (P.hasMyopia) {
      const badMy = firstUnsatisfiedMyopia(P, e);
      if (badMy >= 0) {
        const myc = myopiaContradiction(P, st);
        return myc || { kind: 'earlyClose', myopiaIdx: badMy };
      }
    }
    if (P.hasGeradeweg) {
      const badGw = firstUnsatisfiedGerade(P, e);
      if (badGw >= 0) {
        const gwc = geradeContradiction(P, st);
        return gwc || { kind: 'earlyClose', gwIdx: badGw };
      }
    }
    if (P.hasShingoki) {
      const badSh = firstUnsatisfiedShingoki(P, e);
      if (badSh >= 0) {
        const shc = shingokiContradiction(P, st);
        return shc || { kind: 'earlyClose', shIdx: badSh };
      }
    }
    if (P.hasBalance) {
      const badBl = firstUnsatisfiedBalance(P, e);
      if (badBl >= 0) {
        const blc = balanceContradiction(P, st);
        return blc || { kind: 'earlyClose', blIdx: badBl };
      }
    }
    if (P.hasRegionVisits) {
      const badRv = firstUnsatisfiedRegionVisit(P, e);
      if (badRv >= 0) {
        const rvc = regionVisitContradiction(P, st);
        return rvc || { kind: 'earlyClose', rvIdx: badRv };
      }
    }
    if (P.hasDetour) {
      const badDt = firstUnsatisfiedDetour(P, e);
      if (badDt >= 0) {
        const dtc = detourContradiction(P, st);
        return dtc || { kind: 'earlyClose', dtIdx: badDt };
      }
    }
    if (P.hasBlockSlither) {
      const badBs = firstUnsatisfiedBlockSlither(P, st);
      if (badBs >= 0) {
        const bsc = blockSlitherContradiction(P, st);
        return bsc || { kind: 'earlyClose', blockIdx: badBs };
      }
    }
    if (P.hasDotchi) {
      const badDl = firstUnsatisfiedDotchi(P, e);
      if (badDl >= 0) {
        const dlc = dotchiContradiction(P, st);
        return dlc || { kind: 'earlyClose', drIdx: badDl };
      }
    }
    if (P.hasWaterwalk) {
      const badWw = firstUnsatisfiedWaterwalk(P, e);
      if (badWw >= 0) {
        const wwc = waterwalkContradiction(P, st);
        return wwc || { kind: 'earlyClose', wwIdx: badWw };
      }
    }
    if (P.hasVslither) {
      const badVs = firstUnsatisfiedVslither(P, e);
      if (badVs >= 0) {
        const vsc = vslitherContradiction(P, st);
        return vsc || { kind: 'earlyClose', vsIdx: badVs };
      }
    }
    if (P.hasMukkonn) {
      const badMk = firstUnsatisfiedMukkonn(P, e);
      if (badMk >= 0) {
        const mkc = mukkonnContradiction(P, st);
        return mkc || { kind: 'earlyClose', mkIdx: badMk };
      }
    }
    if (P.hasMaxiloop) {
      const badMx = firstUnsatisfiedMaxiloop(P, e);
      if (badMx >= 0) {
        const mxc = maxiloopContradiction(P, st);
        return mxc || { kind: 'earlyClose', mxIdx: badMx };
      }
    }
    if (P.hasSwitchback) {
      const badSb = firstUnsatisfiedSwitchback(P, e);
      if (badSb >= 0) {
        const sbc = switchbackContradiction(P, st);
        return sbc || { kind: 'earlyClose', sbIdx: badSb };
      }
    }
    if (P.hasInnieOutie) {
      const badIio = firstUnsatisfiedInnieOutie(P, e);
      if (badIio >= 0) {
        const iioc = innieOutieContradiction(P, st);
        return iioc || { kind: 'earlyClose', iioIdx: badIio };
      }
    }
    if (P.hasTurncoat) {
      const badTc = firstUnsatisfiedTurncoat(P, e);
      if (badTc >= 0) {
        const tcc = turncoatContradiction(P, st);
        return tcc || { kind: 'earlyClose', tcIdx: badTc };
      }
    }
    if (P.hasCorridorElbow) {
      const badCe = firstUnsatisfiedCorridorElbow(P, e);
      if (badCe >= 0) {
        const cec = corridorElbowContradiction(P, st);
        return cec || { kind: 'earlyClose', ceIdx: badCe };
      }
    }
  }
  return null;
}

/**
 * Local queue-based silent bookkeeping (OFF cell -> edges off, ON edge -> cells LOOP, full cell -> other edges off).
 * Touches only cells affected by `seedCells` (or all cells if null), making it O(affected) instead of O(N + E).
 */
function runBookkeeping(P, st, seedCells = null, onTouch = null) {
  const { N, ed, nb } = P;
  const { cell, e } = st;
  if (bkQueue.length < N) {
    bkQueue = new Int32Array(N);
    bkInQ = new Uint8Array(N);
  }
  let head = 0, tail = 0;
  const push = (i) => {
    if (i >= 0 && !bkInQ[i]) { bkInQ[i] = 1; bkQueue[tail++] = i; }
  };

  if (seedCells) {
    for (let k = 0; k < seedCells.length; k++) push(seedCells[k]);
  } else {
    for (let i = 0; i < N; i++) push(i);
  }

  let ok = true;
  while (head < tail) {
    const i = bkQueue[head++];
    bkInQ[i] = 0;
    if (!ok) continue;
    const base = i * 4;
    if (cell[i] === OFF) {
      for (let d = 0; d < 4; d++) {
        const x = ed[base + d];
        if (x < 0) continue;
        if (e[x] === E_ON) { ok = false; break; }
        if (e[x] === E_UNKNOWN) {
          e[x] = E_OFF;
          const j = nb[base + d];
          if (onTouch) onTouch(j, false);
          push(j);
        }
      }
      continue;
    }
    let on = 0, unk = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[base + d];
      if (x < 0) continue;
      if (e[x] === E_ON) {
        on++;
        const j = nb[base + d];
        if (cell[j] === OFF) { ok = false; break; }
        if (cell[j] === UNKNOWN) { cell[j] = LOOP; if (onTouch) onTouch(j, true); push(j); }
      } else if (e[x] === E_UNKNOWN) {
        unk++;
      }
    }
    if (!ok) continue;
    if (on > 0 && cell[i] === UNKNOWN) { cell[i] = LOOP; if (onTouch) onTouch(i, true); }
    if (on > 2) { ok = false; continue; }
    if (on === 2) {
      if (st.hasGray && st.clue[i] === GRAY) {
        const u = ed[base], dn = ed[base + 2], r = ed[base + 1], l = ed[base + 3];
        const straight = (u >= 0 && dn >= 0 && e[u] === E_ON && e[dn] === E_ON)
          || (r >= 0 && l >= 0 && e[r] === E_ON && e[l] === E_ON);
        st.clue[i] = straight ? WHITE : BLACK;
      }
      if (st.hasGrayShingoki && st.shColor && st.shColor[i] === GRAY) {
        const u = ed[base], dn = ed[base + 2], r = ed[base + 1], l = ed[base + 3];
        const straight = (u >= 0 && dn >= 0 && e[u] === E_ON && e[dn] === E_ON)
          || (r >= 0 && l >= 0 && e[r] === E_ON && e[l] === E_ON);
        st.shColor[i] = straight ? WHITE : BLACK;
      }
      if (unk > 0) {
        for (let d = 0; d < 4; d++) {
          const x = ed[base + d];
          if (x >= 0 && e[x] === E_UNKNOWN) {
            e[x] = E_OFF;
            const j = nb[base + d];
            if (onTouch) onTouch(j, false);
            push(j);
          }
        }
      }
    }
  }
  // Ensure bkInQ is clean if we broke early
  while (head < tail) bkInQ[bkQueue[head++]] = 0;
  return ok;
}

/**
 * Find one easy Beginner deduction in `st`, skipping any step whose signature is in `forbid`.
 * When `scope` is provided (dirty cone from hypothesis), only checks cells/circles touched by the
 * hypothesis (sorted in exact board order for bit-for-bit identical rule selection).
 */
function findEasyStep(P, st, forbid, scope = null, allowMedium = false) {
  const { N, numEdges, ed, ed2, nb, step2, edgeA, edgeB } = P;
  const clue = st.clue || P.clue;
  const { cell, e } = st;
  const whites = scope ? scope.whites : (st.hasGray ? P.clueCells.filter((i) => clue[i] === WHITE) : P.whites);
  const blacks = scope ? scope.blacks : (st.hasGray ? P.clueCells.filter((i) => clue[i] === BLACK) : P.blacks);

  const tryEmit = (rule, sets, info = {}) => {
    const nSets = sets.length;
    if (nSets === 0) return null;
    if (nSets === 1) {
      const s0 = sets[0];
      const k = s0[0], idx = s0[1];
      const ok = k === 'g' ? clue[idx] === GRAY
        : k === 'sg' ? Boolean(st.shColor && st.shColor[idx] === GRAY)
        : k === 'tcg' ? Boolean(st.tcColor && st.tcColor[idx] === GRAY)
        : (k === 'c' ? cell[idx] : e[idx]) === 0;
      if (!ok) return null;
      const sig = `${rule}:${k}${idx}=${s0[2]}`;
      if (forbid && forbid.has(sig)) return null;
      return { rule, sets, sig, info };
    }
    let fresh = null;
    for (let i = 0; i < nSets; i++) {
      const s = sets[i];
      const k = s[0], idx = s[1];
      const ok = k === 'g' ? clue[idx] === GRAY
        : k === 'sg' ? Boolean(st.shColor && st.shColor[idx] === GRAY)
        : k === 'tcg' ? Boolean(st.tcColor && st.tcColor[idx] === GRAY)
        : (k === 'c' ? cell[idx] : e[idx]) === 0;
      if (ok) {
        if (!fresh) fresh = [s];
        else fresh.push(s);
      }
    }
    if (!fresh) return null;
    let sig;
    if (fresh.length === 1) {
      const s0 = fresh[0];
      sig = `${rule}:${s0[0]}${s0[1]}=${s0[2]}`;
    } else {
      const parts = new Array(fresh.length);
      for (let i = 0; i < fresh.length; i++) {
        const s = fresh[i];
        parts[i] = `${s[0]}${s[1]}=${s[2]}`;
      }
      parts.sort();
      sig = `${rule}:${parts.join(',')}`;
    }
    if (forbid && forbid.has(sig)) return null;
    return { rule, sets: fresh, sig, info };
  };

  // 0a. Mid-loop easy rules (passes tryEmit so forbid ablation never skips later hits/rules)
  if (P.hasMidloop) {
    const emitted = findEasyMidloopStep(P, st, tryEmit, scope ? scope.mids : null);
    if (emitted) return emitted;
  }

  // 0a2. Castle Wall easy rules
  if (P.hasCastle) {
    const emitted = findEasyCastleStep(P, st, tryEmit, scope ? scope.castles : null);
    if (emitted) return emitted;
  }

  // 0a3. Corral easy rules
  if (P.hasCorral) {
    const emitted = findEasyCorralStep(P, st, tryEmit, scope ? scope.corrals : null);
    if (emitted) return emitted;
  }

  // 0a4. Inside/Outside easy rules
  if (P.hasInout) {
    const emitted = findEasyInoutStep(P, st, tryEmit);
    if (emitted) return emitted;
  }

  // 0a5. Myopia easy rules
  if (P.hasMyopia) {
    const emitted = findEasyMyopiaStep(P, st, tryEmit);
    if (emitted) return emitted;
  }

  // 0a6. Geradeweg easy rules
  if (P.hasGeradeweg) {
    const emitted = findEasyGeradeStep(P, st, tryEmit);
    if (emitted) return emitted;
  }

  // 0a7. Shingoki easy rules
  if (P.hasShingoki) {
    const emitted = findEasyShingokiStep(P, st, tryEmit);
    if (emitted) return emitted;
  }

  // 0a8. Balance Loop easy rules
  if (P.hasBalance) {
    const emitted = findEasyBalanceStep(P, st, tryEmit);
    if (emitted) return emitted;
  }

  // 0a9. Region Visits easy rules
  if (P.hasRegionVisits) {
    const emitted = findEasyRegionVisitStep(P, st, tryEmit);
    if (emitted) return emitted;
  }
  if (P.hasDetour) {
    const emitted = findEasyDetourStep(P, st, tryEmit);
    if (emitted) return emitted;
  }
  if (P.hasBlockSlither) {
    const emitted = findEasyBlockSlitherStep(P, st, tryEmit);
    if (emitted) return emitted;
  }
  if (P.hasDotchi) {
    const emitted = findEasyDotchiStep(P, st, tryEmit);
    if (emitted) return emitted;
  }
  if (P.hasWaterwalk) {
    const emitted = findEasyWaterwalkStep(P, st, tryEmit);
    if (emitted) return emitted;
  }
  if (P.hasVslither) {
    const emitted = findEasyVslitherStep(P, st, tryEmit);
    if (emitted) return emitted;
  }
  if (P.hasMukkonn) {
    const emitted = findEasyMukkonnStep(P, st, tryEmit);
    if (emitted) return emitted;
  }
  if (P.hasMaxiloop) {
    const emitted = findEasyMaxiloopStep(P, st, tryEmit);
    if (emitted) return emitted;
  }
  if (P.hasSwitchback) {
    const emitted = findEasySwitchbackStep(P, st, tryEmit);
    if (emitted) return emitted;
  }
  if (P.hasInnieOutie) {
    const emitted = findEasyInnieOutieStep(P, st, tryEmit);
    if (emitted) return emitted;
  }
  if (P.hasTurncoat) {
    const emitted = findEasyTurncoatStep(P, st, tryEmit);
    if (emitted) return emitted;
  }
  if (P.hasCorridorElbow) {
    const emitted = findEasyCorridorElbowStep(P, st, tryEmit);
    if (emitted) return emitted;
  }

  // 0b. Slitherlink easy rules (slitherZero / slitherCount / slitherCorner 3&1 / slitherLineIn)
  if (P.hasSlither) {
    const emitted = findEasySlitherStep(P, st, tryEmit, scope ? scope.faces : null);
    if (emitted) return emitted;
  }

  // 0. Gray circle direct resolutions (grayMustBeBlack / grayMustBeWhite)
  if (st.hasGray) {
    for (let gi = 0; gi < P.grays.length; gi++) {
      const i = P.grays[gi];
      if (clue[i] !== GRAY) continue;
      const u = ed[i * 4 + 0], r = ed[i * 4 + 1], dn = ed[i * 4 + 2], l = ed[i * 4 + 3];
      const u2 = ed2[i * 4 + 0], r2 = ed2[i * 4 + 1], d2 = ed2[i * 4 + 2], l2 = ed2[i * 4 + 3];
      let vOk = u >= 0 && dn >= 0 && e[u] !== E_OFF && e[dn] !== E_OFF;
      let hOk = r >= 0 && l >= 0 && e[r] !== E_OFF && e[l] !== E_OFF;
      if ((r >= 0 && e[r] === E_ON) || (l >= 0 && e[l] === E_ON)) vOk = false;
      if ((u >= 0 && e[u] === E_ON) || (dn >= 0 && e[dn] === E_ON)) hOk = false;
      if (vOk && u2 >= 0 && e[u2] === E_ON && d2 >= 0 && e[d2] === E_ON) vOk = false;
      if (hOk && r2 >= 0 && e[r2] === E_ON && l2 >= 0 && e[l2] === E_ON) hOk = false;
      if (!vOk && !hOk) {
        const step = tryEmit('grayMustBeBlack', [['g', i, BLACK]], { cell: i, reason: 'blocked' });
        if (step) return step;
      }
      const canLeg = (d) => {
        const x1 = ed[i * 4 + d], x2 = ed2[i * 4 + d], n1 = nb[i * 4 + d], opp = ed[i * 4 + (d ^ 2)];
        if (x1 < 0 || x2 < 0 || e[x1] === E_OFF || e[x2] === E_OFF || cell[n1] === OFF || cell[step2[i * 4 + d]] === OFF) return false;
        if (opp >= 0 && e[opp] === E_ON) return false;
        if (clue[n1] === BLACK) return false;
        const p1 = ed[n1 * 4 + ((d + 1) & 3)], p2 = ed[n1 * 4 + ((d + 3) & 3)];
        return !((p1 >= 0 && e[p1] === E_ON) || (p2 >= 0 && e[p2] === E_ON));
      };
      if (!((canLeg(0) || canLeg(2)) && (canLeg(1) || canLeg(3)))) {
        const step = tryEmit('grayMustBeWhite', [['g', i, WHITE]], { cell: i, reason: 'axisBlocked' });
        if (step) return step;
      }
    }
  }

  // 1. whiteStraight
  for (let wi = 0; wi < whites.length; wi++) {
    const i = whites[wi];
    const u = ed[i * 4 + 0], r = ed[i * 4 + 1], dn = ed[i * 4 + 2], l = ed[i * 4 + 3];
    if ((u < 0 || e[u] !== E_UNKNOWN) && (r < 0 || e[r] !== E_UNKNOWN)
      && (dn < 0 || e[dn] !== E_UNKNOWN) && (l < 0 || e[l] !== E_UNKNOWN)) continue;
    let vOk = u >= 0 && dn >= 0 && e[u] !== E_OFF && e[dn] !== E_OFF;
    let hOk = r >= 0 && l >= 0 && e[r] !== E_OFF && e[l] !== E_OFF;
    if ((r >= 0 && e[r] === E_ON) || (l >= 0 && e[l] === E_ON)) vOk = false;
    if ((u >= 0 && e[u] === E_ON) || (dn >= 0 && e[dn] === E_ON)) hOk = false;
    if (vOk && !hOk) {
      const sets = [['e', u, E_ON], ['e', dn, E_ON]];
      if (r >= 0) sets.push(['e', r, E_OFF]);
      if (l >= 0) sets.push(['e', l, E_OFF]);
      const step = tryEmit('whiteStraight', sets, { cell: i, axis: 'v' });
      if (step) return step;
    } else if (hOk && !vOk) {
      const sets = [['e', r, E_ON], ['e', l, E_ON]];
      if (u >= 0) sets.push(['e', u, E_OFF]);
      if (dn >= 0) sets.push(['e', dn, E_OFF]);
      const step = tryEmit('whiteStraight', sets, { cell: i, axis: 'h' });
      if (step) return step;
    }
  }

  // 2. blackExtend
  for (let bi = 0; bi < blacks.length; bi++) {
    const i = blacks[bi];
    for (let d = 0; d < 4; d++) {
      const x1 = ed[i * 4 + d];
      if (x1 < 0 || e[x1] !== E_ON) continue;
      const x2 = ed2[i * 4 + d], opp = ed[i * 4 + (d ^ 2)];
      if ((x2 < 0 || e[x2] !== E_UNKNOWN) && (opp < 0 || e[opp] !== E_UNKNOWN)) continue;
      const sets = [];
      if (x2 >= 0) sets.push(['e', x2, E_ON]);
      if (opp >= 0) sets.push(['e', opp, E_OFF]);
      const step = tryEmit('blackExtend', sets, { cell: i, dir: d });
      if (step) return step;
    }
  }

  // 3. deadEnd (unknown cell with < 2 exits -> OFF) — settle simple degree constraints ahead of clue bounces
  if (scope) {
    const sc = scope.cells;
    for (let k = 0; k < sc.length; k++) {
      const i = sc[k];
      if (cell[i] !== UNKNOWN) continue;
      if (!availAtLeast2(P, st, i)) {
        const step = tryEmit('deadEnd', [['c', i, OFF]], { cell: i });
        if (step) return step;
      }
    }
  } else {
    for (let i = 0; i < N; i++) {
      if (cell[i] !== UNKNOWN) continue;
      if (!availAtLeast2(P, st, i)) {
        const step = tryEmit('deadEnd', [['c', i, OFF]], { cell: i });
        if (step) return step;
      }
    }
  }

  // 4. forcedExits (LOOP cell with on + unk === 2 -> remaining edges ON)
  if (scope) {
    const sc = scope.cells;
    for (let k = 0; k < sc.length; k++) {
      const i = sc[k];
      if (cell[i] !== LOOP) continue;
      let on = 0;
      const open = [];
      for (let d = 0; d < 4; d++) {
        const x = ed[i * 4 + d];
        if (x < 0) continue;
        if (e[x] === E_ON) on++;
        else if (e[x] === E_UNKNOWN && cell[nb[i * 4 + d]] !== OFF) open.push(x);
      }
      if (open.length > 0 && on + open.length === 2) {
        const step = tryEmit('forcedExits', open.map((x) => ['e', x, E_ON]), { cell: i });
        if (step) return step;
      }
    }
  } else {
    for (let i = 0; i < N; i++) {
      if (cell[i] !== LOOP) continue;
      let on = 0;
      const open = [];
      for (let d = 0; d < 4; d++) {
        const x = ed[i * 4 + d];
        if (x < 0) continue;
        if (e[x] === E_ON) on++;
        else if (e[x] === E_UNKNOWN && cell[nb[i * 4 + d]] !== OFF) open.push(x);
      }
      if (open.length > 0 && on + open.length === 2) {
        const step = tryEmit('forcedExits', open.map((x) => ['e', x, E_ON]), { cell: i });
        if (step) return step;
      }
    }
  }

  // 5. blackWall / blackAdjacent / blackPerp
  for (let bi = 0; bi < blacks.length; bi++) {
    const i = blacks[bi];
    for (let d = 0; d < 4; d++) {
      const x1 = ed[i * 4 + d], opp1 = ed[i * 4 + (d ^ 2)], opp2 = ed2[i * 4 + (d ^ 2)];
      if (opp1 < 0 || opp2 < 0) continue;
      if (e[opp1] !== E_UNKNOWN && e[opp2] !== E_UNKNOWN && (x1 < 0 || e[x1] !== E_UNKNOWN)) continue;
      const x2 = ed2[i * 4 + d], n1 = nb[i * 4 + d], n2 = step2[i * 4 + d];
      let reason = null;
      if (x1 < 0 || x2 < 0 || e[x1] === E_OFF || e[x2] === E_OFF || cell[n1] === OFF || cell[n2] === OFF) reason = 'blackWall';
      else if (clue[n1] === BLACK) reason = 'blackAdjacent';
      else {
        const p1 = ed[n1 * 4 + ((d + 1) & 3)], p2 = ed[n1 * 4 + ((d + 3) & 3)];
        if ((p1 >= 0 && e[p1] === E_ON) || (p2 >= 0 && e[p2] === E_ON)) reason = 'blackPerp';
      }
      if (!reason) continue;
      const sets = [['e', opp1, E_ON], ['e', opp2, E_ON]];
      if (x1 >= 0) sets.push(['e', x1, E_OFF]);
      const step = tryEmit(reason, sets, { cell: i, dir: d ^ 2, blockedDir: d, sideCell: n1, other: n1 });
      if (step) return step;
    }
  }

  // 6. whiteMustTurn
  for (let wi = 0; wi < whites.length; wi++) {
    const i = whites[wi];
    for (const [d1, d2] of [[0, 2], [1, 3]]) {
      const e1 = ed[i * 4 + d1], e2 = ed[i * 4 + d2];
      if (e1 < 0 || e2 < 0 || e[e1] !== E_ON || e[e2] !== E_ON) continue;
      const ext1 = ed2[i * 4 + d1], ext2 = ed2[i * 4 + d2];
      if (ext1 >= 0 && e[ext1] === E_ON && ext2 >= 0 && e[ext2] === E_UNKNOWN) {
        const step = tryEmit('whiteMustTurn', [['e', ext2, E_OFF]], { cell: i, straightDir: d1, turnDir: d2 });
        if (step) return step;
      }
      if (ext2 >= 0 && e[ext2] === E_ON && ext1 >= 0 && e[ext1] === E_UNKNOWN) {
        const step = tryEmit('whiteMustTurn', [['e', ext1, E_OFF]], { cell: i, straightDir: d2, turnDir: d1 });
        if (step) return step;
      }
    }
  }

  if (allowMedium) {
    // 7. whiteBothStraight
    for (let wi = 0; wi < whites.length; wi++) {
      const i = whites[wi];
      const u = ed[i * 4 + 0], r = ed[i * 4 + 1], dn = ed[i * 4 + 2], l = ed[i * 4 + 3];
      if ((u < 0 || e[u] !== E_UNKNOWN) && (r < 0 || e[r] !== E_UNKNOWN)
        && (dn < 0 || e[dn] !== E_UNKNOWN) && (l < 0 || e[l] !== E_UNKNOWN)) continue;
      const u2 = ed2[i * 4 + 0], r2 = ed2[i * 4 + 1], d2 = ed2[i * 4 + 2], l2 = ed2[i * 4 + 3];
      if (u2 >= 0 && e[u2] === E_ON && d2 >= 0 && e[d2] === E_ON && r >= 0 && l >= 0) {
        const sets = [['e', r, E_ON], ['e', l, E_ON]];
        if (u >= 0) sets.push(['e', u, E_OFF]);
        if (dn >= 0) sets.push(['e', dn, E_OFF]);
        const step = tryEmit('whiteBothStraight', sets, { cell: i, axis: 'h' });
        if (step) return step;
      }
      if (r2 >= 0 && e[r2] === E_ON && l2 >= 0 && e[l2] === E_ON && u >= 0 && dn >= 0) {
        const sets = [['e', u, E_ON], ['e', dn, E_ON]];
        if (r >= 0) sets.push(['e', r, E_OFF]);
        if (l >= 0) sets.push(['e', l, E_OFF]);
        const step = tryEmit('whiteBothStraight', sets, { cell: i, axis: 'v' });
        if (step) return step;
      }
    }

    // 7b. Variant Medium rules (enabled only for Expert `imagineChain`)
    if (P.hasMidloop) {
      const emitted = findMediumMidloopStep(P, st, tryEmit, scope ? scope.mids : null);
      if (emitted) return emitted;
    }
    if (P.hasCastle) {
      const emitted = findMediumCastleStep(P, st, tryEmit, scope ? scope.castles : null);
      if (emitted) return emitted;
    }
    if (P.hasCorral) {
      const emitted = findMediumCorralStep(P, st, tryEmit, scope ? scope.corrals : null);
      if (emitted) return emitted;
    }
    if (P.hasGeradeweg) {
      const emitted = findMediumGeradeStep(P, st, tryEmit);
      if (emitted) return emitted;
    }
    if (P.hasShingoki) {
      const emitted = findMediumShingokiStep(P, st, tryEmit);
      if (emitted) return emitted;
    }
    if (P.hasBalance) {
      const emitted = findMediumBalanceStep(P, st, tryEmit);
      if (emitted) return emitted;
    }
    if (P.hasRegionVisits) {
      const emitted = findMediumRegionVisitStep(P, st, tryEmit);
      if (emitted) return emitted;
    }
    if (P.hasDetour) {
      const emitted = findMediumDetourStep(P, st, tryEmit);
      if (emitted) return emitted;
    }
    if (P.hasBlockSlither) {
      const emitted = findMediumBlockSlitherStep(P, st, tryEmit);
      if (emitted) return emitted;
    }
    if (P.hasDotchi) {
      const emitted = findMediumDotchiStep(P, st, tryEmit);
      if (emitted) return emitted;
    }
    if (P.hasWaterwalk) {
      const emitted = findMediumWaterwalkStep(P, st, tryEmit);
      if (emitted) return emitted;
    }
    if (P.hasVslither) {
      const emitted = findMediumVslitherStep(P, st, tryEmit);
      if (emitted) return emitted;
    }
    if (P.hasMukkonn) {
      const emitted = findMediumMukkonnStep(P, st, tryEmit);
      if (emitted) return emitted;
    }
    if (P.hasMaxiloop) {
      const emitted = findMediumMaxiloopStep(P, st, tryEmit);
      if (emitted) return emitted;
    }
    if (P.hasSwitchback) {
      const emitted = findMediumSwitchbackStep(P, st, tryEmit);
      if (emitted) return emitted;
    }
    if (P.hasInnieOutie) {
      const emitted = findMediumInnieOutieStep(P, st, tryEmit);
      if (emitted) return emitted;
    }
    if (P.hasTurncoat) {
      const emitted = findMediumTurncoatStep(P, st, tryEmit);
      if (emitted) return emitted;
    }
    if (P.hasCorridorElbow) {
      const emitted = findMediumCorridorElbowStep(P, st, tryEmit);
      if (emitted) return emitted;
    }
  }

  // 8. noEarlyClose (skip when no E_ON / LOOP cell has been added in this hypothesis)
  if (scope && !scope.hasOn) return null;
  let loopCount = -1;
  for (let x = 0; x < numEdges; x++) {
    if (e[x] !== E_UNKNOWN) continue;
    const a = edgeA[x];
    if (a < 0) continue;
    const b = edgeB[x];
    if (cell[a] !== LOOP || cell[b] !== LOOP) continue;
    if (onCount(P, st, a) !== 1 || onCount(P, st, b) !== 1) continue;
    // Trace the simple E_ON path from a; ra === find(b) iff it terminates at b
    let prev = -1, cur = a, pathVerts = 1;
    let hitsB = false;
    for (let hop = 0; hop < N; hop++) {
      const c4 = cur * 4;
      let nxt = -1;
      let y = ed[c4];
      if (y >= 0 && e[y] === E_ON && nb[c4] !== prev) nxt = nb[c4];
      else {
        y = ed[c4 + 1];
        if (y >= 0 && e[y] === E_ON && nb[c4 + 1] !== prev) nxt = nb[c4 + 1];
        else {
          y = ed[c4 + 2];
          if (y >= 0 && e[y] === E_ON && nb[c4 + 2] !== prev) nxt = nb[c4 + 2];
          else {
            y = ed[c4 + 3];
            if (y >= 0 && e[y] === E_ON && nb[c4 + 3] !== prev) nxt = nb[c4 + 3];
          }
        }
      }
      if (nxt < 0) break;
      pathVerts++;
      if (nxt === b) { hitsB = true; break; }
      prev = cur;
      cur = nxt;
    }
    if (!hitsB) continue;
    if (loopCount < 0) {
      loopCount = 0;
      for (let i = 0; i < N; i++) if (cell[i] === LOOP) loopCount++;
    }
    const slFace = pathVerts < loopCount ? -1 : firstUnsatisfiedSlitherOnClose(P, st, x);
    const midIdx = (pathVerts < loopCount || slFace >= 0) ? -1 : firstUnsatisfiedMidloopOnClose(P, st, x);
    const castleIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0) ? -1 : firstUnsatisfiedCastleOnClose(P, st, x);
    const corralIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0) ? -1 : firstUnsatisfiedCorralOnClose(P, st, x);
    const inoutIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0 || corralIdx >= 0) ? -1 : firstUnsatisfiedInoutOnClose(P, st, x);
    const myopiaIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0 || corralIdx >= 0 || inoutIdx >= 0) ? -1 : firstUnsatisfiedMyopiaOnClose(P, st, x);
    const gwIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0 || corralIdx >= 0 || inoutIdx >= 0 || myopiaIdx >= 0) ? -1 : firstUnsatisfiedGeradeOnClose(P, st, x);
    const shIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0 || corralIdx >= 0 || inoutIdx >= 0 || myopiaIdx >= 0 || gwIdx >= 0) ? -1 : firstUnsatisfiedShingokiOnClose(P, st, x);
    const blIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0 || corralIdx >= 0 || inoutIdx >= 0 || myopiaIdx >= 0 || gwIdx >= 0 || shIdx >= 0) ? -1 : firstUnsatisfiedBalanceOnClose(P, st, x);
    const rvIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0 || corralIdx >= 0 || inoutIdx >= 0 || myopiaIdx >= 0 || gwIdx >= 0 || shIdx >= 0 || blIdx >= 0) ? -1 : firstUnsatisfiedRegionVisitOnClose(P, st, x);
    const dtIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0 || corralIdx >= 0 || inoutIdx >= 0 || myopiaIdx >= 0 || gwIdx >= 0 || shIdx >= 0 || blIdx >= 0 || rvIdx >= 0) ? -1 : firstUnsatisfiedDetourOnClose(P, st, x);
    const blockIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0 || corralIdx >= 0 || inoutIdx >= 0 || myopiaIdx >= 0 || gwIdx >= 0 || shIdx >= 0 || blIdx >= 0 || rvIdx >= 0 || dtIdx >= 0) ? -1 : firstUnsatisfiedBlockSlitherOnClose(P, st, x);
    const drIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0 || corralIdx >= 0 || inoutIdx >= 0 || myopiaIdx >= 0 || gwIdx >= 0 || shIdx >= 0 || blIdx >= 0 || rvIdx >= 0 || dtIdx >= 0 || blockIdx >= 0) ? -1 : firstUnsatisfiedDotchiOnClose(P, st, x);
    const wwIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0 || corralIdx >= 0 || inoutIdx >= 0 || myopiaIdx >= 0 || gwIdx >= 0 || shIdx >= 0 || blIdx >= 0 || rvIdx >= 0 || dtIdx >= 0 || blockIdx >= 0 || drIdx >= 0) ? -1 : firstUnsatisfiedWaterwalkOnClose(P, st, x);
    const vsIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0 || corralIdx >= 0 || inoutIdx >= 0 || myopiaIdx >= 0 || gwIdx >= 0 || shIdx >= 0 || blIdx >= 0 || rvIdx >= 0 || dtIdx >= 0 || blockIdx >= 0 || drIdx >= 0 || wwIdx >= 0) ? -1 : firstUnsatisfiedVslitherOnClose(P, st, x);
    const mkIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0 || corralIdx >= 0 || inoutIdx >= 0 || myopiaIdx >= 0 || gwIdx >= 0 || shIdx >= 0 || blIdx >= 0 || rvIdx >= 0 || dtIdx >= 0 || blockIdx >= 0 || drIdx >= 0 || wwIdx >= 0 || vsIdx >= 0) ? -1 : firstUnsatisfiedMukkonnOnClose(P, st, x);
    const mxIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0 || corralIdx >= 0 || inoutIdx >= 0 || myopiaIdx >= 0 || gwIdx >= 0 || shIdx >= 0 || blIdx >= 0 || rvIdx >= 0 || dtIdx >= 0 || blockIdx >= 0 || drIdx >= 0 || wwIdx >= 0 || vsIdx >= 0 || mkIdx >= 0) ? -1 : firstUnsatisfiedMaxiloopOnClose(P, st, x);
    const sbIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0 || corralIdx >= 0 || inoutIdx >= 0 || myopiaIdx >= 0 || gwIdx >= 0 || shIdx >= 0 || blIdx >= 0 || rvIdx >= 0 || dtIdx >= 0 || blockIdx >= 0 || drIdx >= 0 || wwIdx >= 0 || vsIdx >= 0 || mkIdx >= 0 || mxIdx >= 0) ? -1 : firstUnsatisfiedSwitchbackOnClose(P, st, x);
    const iioIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0 || corralIdx >= 0 || inoutIdx >= 0 || myopiaIdx >= 0 || gwIdx >= 0 || shIdx >= 0 || blIdx >= 0 || rvIdx >= 0 || dtIdx >= 0 || blockIdx >= 0 || drIdx >= 0 || wwIdx >= 0 || vsIdx >= 0 || mkIdx >= 0 || mxIdx >= 0 || sbIdx >= 0) ? -1 : firstUnsatisfiedInnieOutieOnClose(P, st, x);
    const tcIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0 || corralIdx >= 0 || inoutIdx >= 0 || myopiaIdx >= 0 || gwIdx >= 0 || shIdx >= 0 || blIdx >= 0 || rvIdx >= 0 || dtIdx >= 0 || blockIdx >= 0 || drIdx >= 0 || wwIdx >= 0 || vsIdx >= 0 || mkIdx >= 0 || mxIdx >= 0 || sbIdx >= 0 || iioIdx >= 0) ? -1 : firstUnsatisfiedTurncoatOnClose(P, st, x);
    const ceIdx = (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0 || corralIdx >= 0 || inoutIdx >= 0 || myopiaIdx >= 0 || gwIdx >= 0 || shIdx >= 0 || blIdx >= 0 || rvIdx >= 0 || dtIdx >= 0 || blockIdx >= 0 || drIdx >= 0 || wwIdx >= 0 || vsIdx >= 0 || mkIdx >= 0 || mxIdx >= 0 || sbIdx >= 0 || iioIdx >= 0 || tcIdx >= 0) ? -1 : firstUnsatisfiedCorridorElbowOnClose(P, st, x);
    if (pathVerts < loopCount || slFace >= 0 || midIdx >= 0 || castleIdx >= 0 || corralIdx >= 0 || inoutIdx >= 0 || myopiaIdx >= 0 || gwIdx >= 0 || shIdx >= 0 || blIdx >= 0 || rvIdx >= 0 || dtIdx >= 0 || blockIdx >= 0 || drIdx >= 0 || wwIdx >= 0 || vsIdx >= 0 || mkIdx >= 0 || mxIdx >= 0 || sbIdx >= 0 || iioIdx >= 0 || tcIdx >= 0 || ceIdx >= 0) {
      const info = slFace >= 0 ? { edge: x, a, b, slitherFace: slFace }
        : midIdx >= 0 ? { edge: x, a, b, midIdx }
        : castleIdx >= 0 ? { edge: x, a, b, castleIdx }
        : corralIdx >= 0 ? { edge: x, a, b, corralIdx }
        : inoutIdx >= 0 ? { edge: x, a, b, inoutIdx }
        : myopiaIdx >= 0 ? { edge: x, a, b, myopiaIdx }
        : gwIdx >= 0 ? { edge: x, a, b, gwIdx }
        : shIdx >= 0 ? { edge: x, a, b, shIdx }
        : blIdx >= 0 ? { edge: x, a, b, blIdx }
        : rvIdx >= 0 ? { edge: x, a, b, rvIdx }
        : dtIdx >= 0 ? { edge: x, a, b, dtIdx }
        : blockIdx >= 0 ? { edge: x, a, b, blockIdx }
        : drIdx >= 0 ? { edge: x, a, b, drIdx }
        : wwIdx >= 0 ? { edge: x, a, b, wwIdx }
        : vsIdx >= 0 ? { edge: x, a, b, vsIdx }
        : mkIdx >= 0 ? { edge: x, a, b, mkIdx }
        : mxIdx >= 0 ? { edge: x, a, b, mxIdx }
        : sbIdx >= 0 ? { edge: x, a, b, sbIdx }
        : iioIdx >= 0 ? { edge: x, a, b, iioIdx }
        : tcIdx >= 0 ? { edge: x, a, b, tcIdx }
        : ceIdx >= 0 ? { edge: x, a, b, ceIdx }
        : { edge: x, a, b };
      const step = tryEmit('noEarlyClose', [['e', x, E_OFF]], info);
      if (step) return step;
    }
  }

  return null;
}

/**
 * Follow hypothesis `e[edge] = val` with easy rules up to `maxSteps` steps.
 * Tracks the dirty causal cone of cells within orthogonal radius 2 of touched cells so
 * `findEasyStep` and `easyContradiction` stay O(local cone) instead of O(N) per step.
 */
// Reusable scratch state & scope arrays for `runHypothesis` (never called recursively; `state` is never retained)
let hypCellBuf = new Int8Array(0);
let hypEBuf = new Int8Array(0);
let hypClueBuf = new Int8Array(0);
let hypShBuf = new Int8Array(0);
let hypTcBuf = new Uint8Array(0);
let hypFaceBuf = new Uint8Array(0);
const hypSt = {
  cell: hypCellBuf,
  e: hypEBuf,
  clue: null,
  hasGray: false,
  shColor: null,
  hasGrayShingoki: false,
  tcColor: null,
  hasGrayTurncoat: false,
  face: null,
  cycle: false,
};
const hypScopeCells = [];
const hypScopeWhites = [];
const hypScopeBlacks = [];
const hypScopeFaces = [];
const hypScopeMids = [];
const hypScopeCastles = [];
const hypScopeCorrals = [];
const hypScopeNewOn = [];
const hypTouched = [];

function resetHypState(baseState) {
  const nCell = baseState.cell.length;
  if (hypCellBuf.length !== nCell) hypCellBuf = new Int8Array(nCell);
  hypCellBuf.set(baseState.cell);
  hypSt.cell = hypCellBuf;
  const nE = baseState.e.length;
  if (hypEBuf.length !== nE) hypEBuf = new Int8Array(nE);
  hypEBuf.set(baseState.e);
  hypSt.e = hypEBuf;
  hypSt.hasGray = Boolean(baseState.hasGray);
  if (hypSt.hasGray && baseState.clue) {
    if (hypClueBuf.length !== baseState.clue.length) hypClueBuf = new Int8Array(baseState.clue.length);
    hypClueBuf.set(baseState.clue);
    hypSt.clue = hypClueBuf;
  } else {
    hypSt.clue = baseState.clue;
  }
  hypSt.hasGrayShingoki = Boolean(baseState.hasGrayShingoki);
  if (hypSt.hasGrayShingoki && baseState.shColor) {
    if (hypShBuf.length !== baseState.shColor.length) hypShBuf = new Int8Array(baseState.shColor.length);
    hypShBuf.set(baseState.shColor);
    hypSt.shColor = hypShBuf;
  } else {
    hypSt.shColor = null;
  }
  hypSt.hasGrayTurncoat = Boolean(baseState.hasGrayTurncoat);
  if (hypSt.hasGrayTurncoat && baseState.tcColor) {
    if (hypTcBuf.length !== baseState.tcColor.length) hypTcBuf = new Uint8Array(baseState.tcColor.length);
    hypTcBuf.set(baseState.tcColor);
    hypSt.tcColor = hypTcBuf;
  } else {
    hypSt.tcColor = null;
  }
  if (baseState.face) {
    if (hypFaceBuf.length !== baseState.face.length) hypFaceBuf = new Uint8Array(baseState.face.length);
    hypFaceBuf.set(baseState.face);
    hypSt.face = hypFaceBuf;
  } else {
    hypSt.face = null;
  }
  hypSt.cycle = baseState.cycle;
  return hypSt;
}

// Module-level hoisted scope context & helpers for `runHypothesis` (eliminates 11 per-call closures)
let hsP = null;
let hsCols = 0, hsFr = 0, hsFc = 0;
let hsSlitherAt = null;
let hsHasMid = false, hsMidByRow = null, hsMidByCol = null;
let hsHasCastle = false, hsCastleByRow = null, hsCastleByCol = null;
let hsHasCorral = false, hsCorralByRow = null, hsCorralByCol = null;
let hsDirtyAdded = false, hsDirtyFaceAdded = false, hsDirtyMidAdded = false;
const hypScopeObj = {
  cells: hypScopeCells,
  whites: hypScopeWhites,
  blacks: hypScopeBlacks,
  faces: null,
  mids: null,
  castles: null,
  castleList: null,
  corrals: null,
  corralList: null,
  newOn: hypScopeNewOn,
  hasOn: false,
  checkCycle: false,
};

function hsMarkCell(c) {
  if (c < 0 || dirtyFlag[c]) return;
  dirtyFlag[c] = 1;
  hypScopeCells.push(c);
  const cl = hsP.clue[c];
  if (cl === WHITE) hypScopeWhites.push(c);
  else if (cl === BLACK) hypScopeBlacks.push(c);
  hsDirtyAdded = true;
}

function hsTouchCell(i, addedOn) {
  if (addedOn) { hypScopeObj.hasOn = true; hypScopeObj.checkCycle = true; }
  if (hsSlitherAt || hsHasMid || hsHasCastle || hsHasCorral) {
    const r = (i / hsCols) | 0;
    const col = i - r * hsCols;
    if (hsSlitherAt) {
      if (r > 0 && col > 0) {
        const si = hsSlitherAt[(r - 1) * hsFc + (col - 1)];
        if (si >= 0 && !dirtyFaceFlag[si]) { dirtyFaceFlag[si] = 1; hypScopeFaces.push(si); hsDirtyFaceAdded = true; }
      }
      if (r > 0 && col < hsFc) {
        const si = hsSlitherAt[(r - 1) * hsFc + col];
        if (si >= 0 && !dirtyFaceFlag[si]) { dirtyFaceFlag[si] = 1; hypScopeFaces.push(si); hsDirtyFaceAdded = true; }
      }
      if (r < hsFr && col > 0) {
        const si = hsSlitherAt[r * hsFc + (col - 1)];
        if (si >= 0 && !dirtyFaceFlag[si]) { dirtyFaceFlag[si] = 1; hypScopeFaces.push(si); hsDirtyFaceAdded = true; }
      }
      if (r < hsFr && col < hsFc) {
        const si = hsSlitherAt[r * hsFc + col];
        if (si >= 0 && !dirtyFaceFlag[si]) { dirtyFaceFlag[si] = 1; hypScopeFaces.push(si); hsDirtyFaceAdded = true; }
      }
    }
    if (hsHasMid) {
      const rl = hsMidByRow[r];
      for (let j = 0; j < rl.length; j++) {
        const mi = rl[j];
        if (!dirtyMidFlag[mi]) { dirtyMidFlag[mi] = 1; hypScopeMids.push(mi); hsDirtyMidAdded = true; }
      }
      const cl = hsMidByCol[col];
      for (let j = 0; j < cl.length; j++) {
        const mi = cl[j];
        if (!dirtyMidFlag[mi]) { dirtyMidFlag[mi] = 1; hypScopeMids.push(mi); hsDirtyMidAdded = true; }
      }
    }
    if (hsHasCastle) {
      const rl = hsCastleByRow[r];
      for (let j = 0; j < rl.length; j++) {
        const ci = rl[j];
        if (ci >= 0 && !dirtyCastleFlag[ci]) { dirtyCastleFlag[ci] = 1; hypScopeCastles.push(ci); }
      }
      const cl = hsCastleByCol[col];
      for (let j = 0; j < cl.length; j++) {
        const ci = cl[j];
        if (ci >= 0 && !dirtyCastleFlag[ci]) { dirtyCastleFlag[ci] = 1; hypScopeCastles.push(ci); }
      }
    }
    if (hsHasCorral) {
      if (r > 0) {
        const rl = hsCorralByRow[r - 1];
        for (let j = 0; j < rl.length; j++) {
          const ki = rl[j];
          if (ki >= 0 && !dirtyCorralFlag[ki]) { dirtyCorralFlag[ki] = 1; hypScopeCorrals.push(ki); }
        }
      }
      if (r < hsFr) {
        const rl = hsCorralByRow[r];
        for (let j = 0; j < rl.length; j++) {
          const ki = rl[j];
          if (ki >= 0 && !dirtyCorralFlag[ki]) { dirtyCorralFlag[ki] = 1; hypScopeCorrals.push(ki); }
        }
      }
      if (col > 0) {
        const cl = hsCorralByCol[col - 1];
        for (let j = 0; j < cl.length; j++) {
          const ki = cl[j];
          if (ki >= 0 && !dirtyCorralFlag[ki]) { dirtyCorralFlag[ki] = 1; hypScopeCorrals.push(ki); }
        }
      }
      if (col < hsFc) {
        const cl = hsCorralByCol[col];
        for (let j = 0; j < cl.length; j++) {
          const ki = cl[j];
          if (ki >= 0 && !dirtyCorralFlag[ki]) { dirtyCorralFlag[ki] = 1; hypScopeCorrals.push(ki); }
        }
      }
    }
  }
  hsMarkCell(i);
  const b = i * 4;
  const nb = hsP.nb, step2 = hsP.step2;
  hsMarkCell(nb[b]); hsMarkCell(step2[b]);
  hsMarkCell(nb[b + 1]); hsMarkCell(step2[b + 1]);
  hsMarkCell(nb[b + 2]); hsMarkCell(step2[b + 2]);
  hsMarkCell(nb[b + 3]); hsMarkCell(step2[b + 3]);
}

function hsSortScope() {
  if (hsDirtyAdded) {
    hsDirtyAdded = false;
    insertSortNum(hypScopeCells);
    insertSortNum(hypScopeWhites);
    insertSortNum(hypScopeBlacks);
  }
  if (hsDirtyFaceAdded) {
    hsDirtyFaceAdded = false;
    insertSortNum(hypScopeFaces);
  }
  if (hsDirtyMidAdded) {
    hsDirtyMidAdded = false;
    insertSortNum(hypScopeMids);
  }
}

function hsClearDirty(scope) {
  if (!scope) return;
  for (let k = 0; k < hypScopeCells.length; k++) dirtyFlag[hypScopeCells[k]] = 0;
  if (scope.faces) {
    for (let k = 0; k < hypScopeFaces.length; k++) dirtyFaceFlag[hypScopeFaces[k]] = 0;
  }
  if (scope.mids) {
    for (let k = 0; k < hypScopeMids.length; k++) dirtyMidFlag[hypScopeMids[k]] = 0;
  }
  if (scope.castleList) {
    for (let k = 0; k < hypScopeCastles.length; k++) dirtyCastleFlag[hypScopeCastles[k]] = 0;
  }
  if (scope.corralList) {
    for (let k = 0; k < hypScopeCorrals.length; k++) dirtyCorralFlag[hypScopeCorrals[k]] = 0;
  }
}

function runHypothesis(P, baseState, edge, val, {
  maxSteps = MAX_STEPS, checkArea = false, forbid = null, scoped = true, grayCell = -1, allowMedium = false, prefixSteps = null,
} = {}) {
  const st = resetHypState(baseState);
  if (grayCell >= 0) {
    if (P.hasGrayShingoki && P.shGrayAt[grayCell] >= 0) st.shColor[grayCell] = val;
    else if (P.hasGrayTurncoat && P.tcGrayAt[grayCell] >= 0) st.tcColor[grayCell] = val;
    else st.clue[grayCell] = val;
  } else {
    st.e[edge] = val;
  }
  // On gray puzzles (small N), run unscoped so mid-chain gray->W/B promotions never miss dirty-cone wakeups
  if (st.hasGray || st.hasGrayShingoki || st.hasGrayTurncoat) scoped = false;

  let scope = null;
  if (scoped) {
    hsP = P;
    hsCols = P.cols; hsFr = P.rows - 1; hsFc = hsCols - 1;
    hsSlitherAt = P.hasSlither ? P.slitherAt : null;
    hsHasMid = Boolean(P.hasMidloop);
    hsMidByRow = P.midloopByRow; hsMidByCol = P.midloopByCol;
    hsHasCastle = Boolean(P.hasCastle);
    hsCastleByRow = P.castleByRow; hsCastleByCol = P.castleByCol;
    hsHasCorral = Boolean(P.hasCorral);
    hsCorralByRow = P._corralByRow; hsCorralByCol = P._corralByCol;
    hsDirtyAdded = false; hsDirtyFaceAdded = false; hsDirtyMidAdded = false;

    if (dirtyFlag.length < P.N) dirtyFlag = new Uint8Array(P.N);
    if (hsSlitherAt && dirtyFaceFlag.length < P.slither.length) dirtyFaceFlag = new Uint8Array(P.slither.length);
    if (hsHasMid && dirtyMidFlag.length < P.midloop.length) dirtyMidFlag = new Uint8Array(P.midloop.length);
    if (hsHasCastle && dirtyCastleFlag.length < P.castle.length) dirtyCastleFlag = new Uint8Array(P.castle.length);
    if (hsHasCorral && dirtyCorralFlag.length < P.corral.length) dirtyCorralFlag = new Uint8Array(P.corral.length);

    hypScopeCells.length = 0;
    hypScopeWhites.length = 0;
    hypScopeBlacks.length = 0;
    if (hsSlitherAt) hypScopeFaces.length = 0;
    if (hsHasMid) hypScopeMids.length = 0;
    if (hsHasCastle) hypScopeCastles.length = 0;
    if (hsHasCorral) hypScopeCorrals.length = 0;
    hypScopeNewOn.length = 0;
    if (val === E_ON) hypScopeNewOn.push(edge);

    hypScopeObj.faces = hsSlitherAt ? hypScopeFaces : null;
    hypScopeObj.mids = hsHasMid ? hypScopeMids : null;
    hypScopeObj.castles = hsHasCastle ? dirtyCastleFlag : null;
    hypScopeObj.castleList = hsHasCastle ? hypScopeCastles : null;
    hypScopeObj.corrals = hsHasCorral ? dirtyCorralFlag : null;
    hypScopeObj.corralList = hsHasCorral ? hypScopeCorrals : null;
    hypScopeObj.hasOn = val === E_ON;
    hypScopeObj.checkCycle = val === E_ON;
    scope = hypScopeObj;

    hsTouchCell(P.edgeA[edge], val === E_ON);
    hsTouchCell(P.edgeB[edge], val === E_ON);
  }

  try {
    const seedCells = grayCell >= 0 ? [grayCell] : [P.edgeA[edge], P.edgeB[edge]];
    if (!runBookkeeping(P, st, seedCells, scoped ? hsTouchCell : null)) {
      const c = easyContradiction(P, st, null);
      return { broke: c || { kind: 'conflict' }, area: false, steps: [], state: st };
    }

    const steps = [];
    const touched = hypTouched;
    if (prefixSteps && prefixSteps.length > 0) {
      // Fast-forward a known unchanged prefix from the prior run (skipping redundant findEasyStep/contradiction checks)
      for (let pi = 0; pi < prefixSteps.length; pi++) {
        const step = prefixSteps[pi];
        applySets(st, step.sets);
        steps.push(step);
        touched.length = 0;
        if (scope) { scope.checkCycle = false; scope.newOn.length = 0; }
        for (let k = 0; k < step.sets.length; k++) {
          const [kind, idx, v] = step.sets[k];
          if (kind === 'g' || kind === 'sg' || kind === 'tcg') {
            touched.push(idx);
          } else if (kind === 'c') {
            touched.push(idx);
            if (scoped) hsTouchCell(idx, v === LOOP);
          } else if (kind === 'e') {
            const a = P.edgeA[idx], b = P.edgeB[idx];
            touched.push(a, b);
            if (scoped) {
              if (v === E_ON) scope.newOn.push(idx);
              hsTouchCell(a, v === E_ON);
              hsTouchCell(b, v === E_ON);
            }
          }
        }
        runBookkeeping(P, st, touched, scoped ? hsTouchCell : null);
      }
    } else {
      if (scoped) hsSortScope();
      const c0 = easyContradiction(P, st, scope);
      if (c0) return { broke: c0, area: false, steps: [], state: st };
      // Direct 0-step area contradictions belong to dedicated rules (chokepoint / parityPocket / chokepointArea / parityForces / shadeConnect),
      // never hijacked by imagine or wrapped in spurious extra easy steps.
      if (checkArea && areaContradiction(P, st, baseState.face)) return { broke: null, area: false, steps: [], state: st };
    }

    for (let n = steps.length; n < maxSteps; n++) {
      if (scoped) hsSortScope();
      const step = findEasyStep(P, st, forbid, scope, allowMedium);
      if (!step) break;
      if (!applySets(st, step.sets)) return { broke: { kind: 'conflict', step }, area: false, steps, state: st };
      steps.push(step);
      touched.length = 0;
      if (scope) { scope.checkCycle = false; scope.newOn.length = 0; }
      for (let k = 0; k < step.sets.length; k++) {
        const [kind, idx, v] = step.sets[k];
        if (kind === 'g' || kind === 'sg' || kind === 'tcg') {
          touched.push(idx);
        } else if (kind === 'c') {
          touched.push(idx);
          if (scoped) hsTouchCell(idx, v === LOOP);
        } else if (kind === 'e') {
          const a = P.edgeA[idx], b = P.edgeB[idx];
          touched.push(a, b);
          if (scoped) {
            if (v === E_ON) scope.newOn.push(idx);
            hsTouchCell(a, v === E_ON);
            hsTouchCell(b, v === E_ON);
          }
        }
      }
      if (!runBookkeeping(P, st, touched, scoped ? hsTouchCell : null)) {
        const c = easyContradiction(P, st, null);
        return { broke: c || { kind: 'conflict', step }, area: false, steps, state: st };
      }
      if (scoped) hsSortScope();
      const c = easyContradiction(P, st, scope);
      if (c) return { broke: c, area: false, steps, state: st };
      if (checkArea && steps.length <= AREA_STEPS && areaContradiction(P, st, baseState.face)) {
        return { broke: areaContradictionDetail(P, st, baseState.face) || { kind: 'area' }, area: true, steps, state: st };
      }
    }
    return { broke: null, area: false, steps, state: st };
  } finally {
    hsClearDirty(scope);
  }
}

/**
 * Prune a successful hypothesis chain by ablation: forbid derived steps from back to front;
 * if the contradiction still occurs without a step, drop it.
 */
function pruneChain(P, baseState, edge, val, rawSteps, area, costCap, grayCell = -1, rawBroke = null, allowMedium = false) {
  const isFrontier = grayCell >= 0 || isFrontierEdge(P, baseState, edge);
  if (minImagineCost(0, area, isFrontier) >= costCap) return null;
  // Early reject: earlyClose/twoLoops contradictions cannot qualify as imagineLocal (cost <= LOCAL_MAX)
  if (costCap <= LOCAL_MAX + 1 && rawBroke && (rawBroke.kind === 'earlyClose' || rawBroke.kind === 'twoLoops')) return null;
  const forbid = new Set();
  const kept = [];
  let curSteps = rawSteps;
  let curBroke = rawBroke;
  let curArea = area;
  let curSigIndex = new Map();
  for (let i = 0; i < curSteps.length; i++) {
    if (!curSigIndex.has(curSteps[i].sig)) curSigIndex.set(curSteps[i].sig, i);
  }
  let bestLen = rawSteps.length;
  let bestCost = rawBroke
    ? classifyImagine(P, baseState, edge, rawSteps, rawBroke, area, grayCell).cost
    : Infinity;
  for (let k = rawSteps.length - 1; k >= 0; k--) {
    const sig = rawSteps[k].sig;
    const firstIdx = curSigIndex.get(sig);
    if (firstIdx === undefined) {
      // `sig` never fired in the current best run -> forbidding it leaves the run bit-for-bit identical
      forbid.add(sig);
      continue;
    }
    forbid.add(sig);
    const r = runHypothesis(P, baseState, edge, val, {
      maxSteps: bestLen,
      checkArea: area,
      forbid,
      grayCell,
      allowMedium,
      prefixSteps: firstIdx > 0 ? curSteps.slice(0, firstIdx) : null,
    });
    const rCost = r.broke
      ? classifyImagine(P, baseState, edge, r.steps, r.broke, r.area, grayCell).cost
      : Infinity;
    if (!r.broke || r.steps.length > bestLen || (r.steps.length === bestLen && rCost > bestCost)) {
      // Needed (or dropping it forced a longer chain, or a costlier proof of the same length)!
      forbid.delete(sig);
      kept.push(rawSteps[k]);
      if (minImagineCost(kept.length, area, isFrontier) >= costCap) return null;
    } else {
      bestLen = r.steps.length;
      bestCost = rCost;
      curSteps = r.steps;
      curBroke = r.broke;
      curArea = r.area;
      curSigIndex = new Map();
      for (let i = 0; i < curSteps.length; i++) {
        if (!curSigIndex.has(curSteps[i].sig)) curSigIndex.set(curSteps[i].sig, i);
      }
    }
  }
  // `curSteps`/`curBroke`/`curArea` already match the exact replay under the final `forbid`
  let cleanSteps = curSteps, cleanBroke = curBroke, cleanArea = curArea;
  if (!cleanBroke) {
    const clean = runHypothesis(P, baseState, edge, val, {
      maxSteps: rawSteps.length + 2,
      checkArea: area,
      forbid,
      grayCell,
      allowMedium,
    });
    if (!clean.broke) return null;
    cleanSteps = clean.steps;
    cleanBroke = clean.broke;
    cleanArea = clean.area;
  }
  const cls = classifyImagine(P, baseState, edge, cleanSteps, cleanBroke, cleanArea, grayCell);
  return {
    steps: cleanSteps,
    broke: cleanBroke,
    area: cleanArea,
    rule: cls.rule,
    tier: cls.tier,
    cost: cls.cost,
    maxDist: cls.maxDist,
    pureThread: cls.pureThread,
    forbid: [...forbid],
  };
}

/** Frontier edges worth hypothesizing on: undecided edges near a LOOP cell or circle. */
function candidateEdges(P, st, frontierOnly = false) {
  const { numEdges, edgeA, edgeB, clue, nb } = P;
  const { cell, e } = st;
  const primary = [];
  if (frontierOnly) {
    for (let x = 0; x < numEdges; x++) {
      if (e[x] !== E_UNKNOWN) continue;
      if (edgeA[x] >= 0 && isFrontierEdge(P, st, x)) primary.push(x);
    }
    return primary;
  }
  const near = new Uint8Array(P.N);
  for (let i = 0; i < P.N; i++) {
    if (cell[i] === LOOP || clue[i] !== NONE) {
      near[i] = 1;
      for (let d = 0; d < 4; d++) {
        const j = nb[i * 4 + d];
        if (j >= 0) near[j] = 1;
      }
    }
  }
  if (P.hasSlither) {
    for (let si = 0; si < P.slither.length; si++) {
      const sc = P.slither[si];
      if (sc.n === 0) continue;
      const f4 = sc.f * 4;
      for (let d = 0; d < 4; d++) {
        const x = P.faceEdges[f4 + d];
        if (x >= 0) { near[edgeA[x]] = 1; near[edgeB[x]] = 1; }
      }
    }
  }
  if (P.hasMidloop) {
    // Include step-1 and step-2 vertices along each Mid-loop dot's ray(s) so ray-distance-2 hypotheses are tested
    for (let mi = 0; mi < P.midloop.length; mi++) {
      const m = P.midloop[mi];
      if (m.dir === 'C') {
        const i4 = m.cell * 4;
        for (let d = 0; d < 4; d++) {
          const n1 = nb[i4 + d];
          if (n1 >= 0) {
            near[n1] = 1;
            const n2 = nb[n1 * 4 + d];
            if (n2 >= 0) near[n2] = 1;
          }
        }
      } else {
        const dNeg = m.axis === 0 ? 0 : 3;
        const dPos = m.axis === 0 ? 2 : 1;
        let n1 = nb[m.a * 4 + dNeg];
        if (n1 >= 0) { near[n1] = 1; const n2 = nb[n1 * 4 + dNeg]; if (n2 >= 0) near[n2] = 1; }
        n1 = nb[m.b * 4 + dPos];
        if (n1 >= 0) { near[n1] = 1; const n2 = nb[n1 * 4 + dPos]; if (n2 >= 0) near[n2] = 1; }
      }
    }
  }
  if (P.hasCastle) {
    // Include ray edges of numbered Castle Wall clues and edges adjacent to W/B walls
    for (let k = 0; k < P.castle.length; k++) {
      const cw = P.castle[k];
      for (let j = 0; j < cw.edges.length; j++) {
        const x = cw.edges[j];
        near[edgeA[x]] = 1; near[edgeB[x]] = 1;
      }
      if (cw.wall !== 'G') {
        const r = cw.r, c = cw.c;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const rr = r + dr, cc = c + dc;
            if (rr >= 0 && rr < P.rows && cc >= 0 && cc < P.cols && !P.isVoid[rr * P.cols + cc]) {
              near[rr * P.cols + cc] = 1;
            }
          }
        }
      }
    }
  }
  if (P.hasCorral) {
    for (let k = 0; k < P.corral.length; k++) {
      const kr = P.corral[k];
      for (let d = 0; d < 4; d++) {
        const ray = kr.rays[d];
        for (let j = 0; j < ray.length; j++) {
          const x = ray[j];
          if (x >= 0 && edgeA[x] >= 0) { near[edgeA[x]] = 1; near[edgeB[x]] = 1; }
        }
      }
    }
  }
  if (P.hasInout) {
    const fe = P.faceEdges;
    for (let k = 0; k < P.inout.length; k++) {
      const f4 = P.inout[k].f * 4;
      for (let d = 0; d < 4; d++) {
        const x = fe[f4 + d];
        if (x >= 0 && edgeA[x] >= 0) { near[edgeA[x]] = 1; near[edgeB[x]] = 1; }
      }
    }
  }
  if (P.hasMyopia) {
    for (let k = 0; k < P.myopia.length; k++) {
      const rays = P.myopia[k].rays;
      for (let d = 0; d < 4; d++) {
        const ray = rays[d];
        for (let s = 0; s < ray.length; s++) {
          const x = ray[s];
          if (x >= 0 && edgeA[x] >= 0) { near[edgeA[x]] = 1; near[edgeB[x]] = 1; }
        }
      }
    }
  }
  if (P.hasGeradeweg) {
    for (let k = 0; k < P.geradeweg.length; k++) {
      const we = P.geradeweg[k].watchEdges;
      for (let s = 0; s < we.length; s++) {
        const x = we[s];
        if (x >= 0 && edgeA[x] >= 0) { near[edgeA[x]] = 1; near[edgeB[x]] = 1; }
      }
    }
  }
  if (P.hasShingoki) {
    for (let k = 0; k < P.shingoki.length; k++) {
      const we = P.shingoki[k].watchEdges;
      for (let s = 0; s < we.length; s++) {
        const x = we[s];
        if (x >= 0 && edgeA[x] >= 0) { near[edgeA[x]] = 1; near[edgeB[x]] = 1; }
      }
    }
  }
  if (P.hasBalance) {
    for (let k = 0; k < P.balance.length; k++) {
      const we = P.balance[k].watchEdges;
      for (let s = 0; s < we.length; s++) {
        const x = we[s];
        if (x >= 0 && edgeA[x] >= 0) { near[edgeA[x]] = 1; near[edgeB[x]] = 1; }
      }
    }
  }
  if (P.hasSwitchback) {
    for (let k = 0; k < P.switchback.length; k++) {
      const we = P.switchback[k].watchEdges;
      for (let s = 0; s < we.length; s++) {
        const x = we[s];
        if (x >= 0 && edgeA[x] >= 0) { near[edgeA[x]] = 1; near[edgeB[x]] = 1; }
      }
    }
  }
  if (P.hasInnieOutie) {
    for (let k = 0; k < P.innieoutie.length; k++) near[P.innieoutie[k].cell] = 1;
  }
  if (P.hasTurncoat) {
    for (let k = 0; k < P.turncoat.length; k++) {
      const we = P.turncoat[k].watchEdges;
      for (let s = 0; s < we.length; s++) {
        const x = we[s];
        if (x >= 0 && edgeA[x] >= 0) { near[edgeA[x]] = 1; near[edgeB[x]] = 1; }
      }
    }
  }
  if (P.hasCorridorElbow) {
    for (let k = 0; k < P.corridorelbow.length; k++) {
      const cl = P.corridorelbow[k];
      const tl = cl.r * P.cols + cl.c;
      near[tl] = 1; near[tl + 1] = 1; near[tl + P.cols] = 1; near[tl + P.cols + 1] = 1;
    }
  }
  if (P.hasRegionVisits) {
    for (let k = 0; k < P.regionVisits.length; k++) {
      const cells = P.regionVisits[k].cells;
      for (let s = 0; s < cells.length; s++) near[cells[s]] = 1;
    }
  }
  if (P.hasDetour) {
    for (let k = 0; k < P.detour.length; k++) {
      const cells = P.detour[k].cells;
      for (let s = 0; s < cells.length; s++) near[cells[s]] = 1;
    }
  }
  if (P.hasBlockSlither) {
    for (let k = 0; k < P.bsBlocks.length; k++) {
      const edges = P.bsBlocks[k].edges;
      for (let s = 0; s < edges.length; s++) {
        const x = edges[s];
        if (x >= 0 && edgeA[x] >= 0) { near[edgeA[x]] = 1; near[edgeB[x]] = 1; }
      }
    }
  }
  if (P.hasDotchi) {
    for (let k = 0; k < P.dotchiRegions.length; k++) {
      const cells = P.dotchiRegions[k].cells;
      for (let s = 0; s < cells.length; s++) near[cells[s]] = 1;
    }
  }
  if (P.hasWaterwalk) {
    for (let k = 0; k < P.waterwalk.length; k++) near[P.waterwalk[k].cell] = 1;
  }
  if (P.hasVslither) {
    const vc = P.vsCorners;
    for (let k = 0; k < P.vslither.length; k++) {
      const k4 = k * 4;
      near[vc[k4]] = 1; near[vc[k4 + 1]] = 1; near[vc[k4 + 2]] = 1; near[vc[k4 + 3]] = 1;
    }
  }
  const secondary = [];
  for (let x = 0; x < numEdges; x++) {
    if (e[x] !== E_UNKNOWN) continue;
    const a = edgeA[x], b = edgeB[x];
    if (a < 0) continue;
    if (isFrontierEdge(P, st, x)) primary.push(x);
    else if (near[a] && near[b]) secondary.push(x);
  }
  return primary.concat(secondary);
}

/**
 * Search for the cheapest "imagine a segment ON or OFF" contradiction in `st`.
 * Uses `propagate()` as an exact O(1)-allocation superset pre-filter:
 *   - If `propagate(P, st + [x=val])` succeeds, no sequence of easy rules can contradict.
 *   - Because oddOpenEnds and chokepointCheck are monotone, `areaContradiction` on the propagated
 *     fixed point is also an exact pre-filter for area contradictions.
 * Optional `costCap`: skip candidates that cannot beat `costCap` (strictly `< costCap`).
 * Optional `stepCache`: reuses frontier pass across `costCap` escalations within the same `nextSteps` call.
 */
function bestImagineCore(P, st, {
  costCap = Infinity, without = null, stepCache = null, allowMedium = false, cacheKey = 'imagineBeg',
} = {}) {
  const frontierOnly = costCap <= 84;
  const unresolvedGrays = st.hasGray ? P.grays.filter((i) => st.clue[i] === GRAY) : [];
  const unresolvedShGrays = st.hasGrayShingoki && st.shColor ? P.shGrays.filter((i) => st.shColor[i] === GRAY) : [];
  const unresolvedTcGrays = st.hasGrayTurncoat && st.tcColor ? P.tcGrays.filter((i) => st.tcColor[i] === GRAY) : [];
  if (propCellBuf.length < P.N) propCellBuf = new Int8Array(P.N);
  if (propEdgeBuf.length < P.numEdges) propEdgeBuf = new Int8Array(P.numEdges);
  if (st.hasGray && propClueBuf.length < P.N) propClueBuf = new Uint8Array(P.N);
  if (st.hasGrayShingoki && propShColorBuf.length < P.N) propShColorBuf = new Uint8Array(P.N);
  if (st.hasGrayTurncoat && propTcColorBuf.length < P.N) propTcColorBuf = new Uint8Array(P.N);
  const stProp = {
    cell: propCellBuf.subarray(0, P.N),
    e: propEdgeBuf.subarray(0, P.numEdges),
    clue: st.hasGray ? propClueBuf.subarray(0, P.N) : P.clue,
    hasGray: Boolean(st.hasGray),
    shColor: st.hasGrayShingoki ? propShColorBuf.subarray(0, P.N) : null,
    hasGrayShingoki: Boolean(st.hasGrayShingoki),
    tcColor: st.hasGrayTurncoat ? propTcColorBuf.subarray(0, P.N) : null,
    hasGrayTurncoat: Boolean(st.hasGrayTurncoat),
    face: st.face || null,
    cycle: false,
  };

  let base = stepCache && stepCache.imagineBase ? stepCache.imagineBase : null;
  if (!base) {
    // Compute exact propagate() fixed point `stBase` once per step (shared across Beginner & Medium passes):
    // because propagate() is monotone & idempotent, any trial `st + [x=val]` has the exact same
    // propagated closure as `stBase + [x=val]`, letting us skip already-decided edges in O(1)
    // and ALWAYS use O(local) `seedEdge = x` on undecided edges!
    stProp.cell.set(st.cell);
    stProp.e.set(st.e);
    if (st.hasGray) stProp.clue.set(st.clue);
    if (st.hasGrayShingoki) stProp.shColor.set(st.shColor);
    if (st.hasGrayTurncoat) stProp.tcColor.set(st.tcColor);
    stProp.cycle = st.cycle;
    const baseOk = !st.hasGray && !st.hasGrayShingoki && !st.hasGrayTurncoat && propagate(P, stProp);
    let baseFixed = baseOk && lastPropChanges === 0;
    if (baseFixed) {
      for (let i = 0; i < P.N; i++) {
        if (stProp.cell[i] !== st.cell[i]) { baseFixed = false; break; }
      }
    }
    base = {
      baseOk,
      baseFixed,
      baseCell: baseOk ? new Int8Array(stProp.cell) : null,
      baseE: baseOk ? new Int8Array(stProp.e) : null,
      baseCycle: baseOk ? stProp.cycle : false,
      baseHasArea: null,
      propCache: new Map(),
      corralSnap: baseOk && P.hasCorral ? captureCorralParityBase(P, stProp) : null,
      castleSnap: baseOk && P.hasCastleWalls && !P.hasCorral ? captureCastleParityBase(P, stProp) : null,
    };
    if (stepCache) stepCache.imagineBase = base;
  }

  let ic = stepCache && stepCache[cacheKey] ? stepCache[cacheKey] : null;
  if (!ic) {
    ic = {
      edges: [],
      edgeSeen: new Set(),
      changed: [],
      easyHits: [],
      easyHitSet: new Set(),
      noAreaSet: new Set(),
      graysDone: false,
      allDone: false,
    };
    if (stepCache) stepCache[cacheKey] = ic;
  }

  const baseOk = base.baseOk;
  const baseFixed = base.baseFixed;
  const baseCell = base.baseCell;
  const baseE = base.baseE;
  const baseCycle = base.baseCycle;
  const corralSnap = base.corralSnap;
  const castleSnap = base.castleSnap;
  const propTrial = (x) => {
    if (corralSnap) setCorralParityBase(corralSnap);
    if (castleSnap) setCastleParityBase(castleSnap);
    try {
      return propagate(P, stProp, baseOk ? x : -1, -1);
    } finally {
      if (corralSnap) setCorralParityBase(null);
      if (castleSnap) setCastleParityBase(null);
    }
  };
  const wantEdges = ic.allDone ? ic.edges : candidateEdges(P, st, frontierOnly);
  if (!wantEdges.length && !unresolvedGrays.length && !unresolvedShGrays.length) return null;

  const evalEdgeBatch = (list) => {
    for (let ei = 0; ei < list.length; ei++) {
      const x = list[ei];
      if (ic.edgeSeen.has(x)) continue;
      ic.edgeSeen.add(x);
      const slot = ic.edges.length;
      ic.edges.push(x);
      const isFront = isFrontierEdge(P, st, x);
      const bVal = baseOk ? baseE[x] : E_UNKNOWN;
      for (let vi = 0; vi < 2; vi++) {
        const val = vi === 0 ? E_ON : E_OFF;
        const pKey = (x << 2) | val;
        let propOk;
        let chg;
        const cached = base.propCache.get(pKey);
        if (cached) {
          propOk = cached.propOk;
          chg = cached.changed;
        } else if (baseOk && bVal !== E_UNKNOWN) {
          propOk = bVal === val;
          chg = 1;
          base.propCache.set(pKey, { propOk, changed: chg, areaHit: null });
        } else {
          stProp.cell.set(baseOk ? baseCell : st.cell);
          stProp.e.set(baseOk ? baseE : st.e);
          if (st.hasGray) stProp.clue.set(st.clue);
          if (st.hasGrayShingoki) stProp.shColor.set(st.shColor);
          if (st.hasGrayTurncoat) stProp.tcColor.set(st.tcColor);
          stProp.cycle = baseOk ? baseCycle : st.cycle;
          stProp.e[x] = val;
          propOk = propTrial(x);
          chg = (!propOk || lastPropChanges > 0) ? 1 : 0;
          base.propCache.set(pKey, { propOk, changed: chg, areaHit: propOk ? null : true });
        }
        ic.changed[slot * 2 + vi] = chg;
        if (!propOk) {
          const r = runHypothesis(P, st, x, val, { maxSteps: MAX_STEPS, checkArea: false, allowMedium });
          if (r.broke) {
            ic.easyHits.push({ edge: x, grayCell: -1, hyp: val, rawSteps: r.steps, rawBroke: r.broke, area: false, isFront });
            ic.easyHitSet.add((x << 2) | val);
          } else if (r.steps.length === 0) {
            // Zero easy steps fired -> loop 2 cannot produce a >=1-step area hit either
            ic.noAreaSet.add((x << 2) | val);
          }
        }
      }
    }
  };

  if (!ic.allDone) {
    evalEdgeBatch(wantEdges);
    if (!frontierOnly) ic.allDone = true;
  }

  if (!ic.graysDone) {
    ic.graysDone = true;
    // Also test imagining each unresolved gray circle as WHITE or BLACK (natural human technique for Gray Masyu!)
    for (let gi = 0; gi < unresolvedGrays.length; gi++) {
      const gc = unresolvedGrays[gi];
      for (const hypColor of [WHITE, BLACK]) {
        stProp.cell.set(st.cell);
        stProp.e.set(st.e);
        stProp.clue.set(st.clue);
        if (st.hasGrayShingoki) stProp.shColor.set(st.shColor);
        if (st.hasGrayTurncoat) stProp.tcColor.set(st.tcColor);
        stProp.cycle = st.cycle;
        stProp.clue[gc] = hypColor;
        if (!propagate(P, stProp)) {
          const r = runHypothesis(P, st, -1, hypColor, { maxSteps: MAX_STEPS, checkArea: false, grayCell: gc, allowMedium });
          if (r.broke) {
            ic.easyHits.push({ edge: -1, grayCell: gc, hyp: hypColor, rawSteps: r.steps, rawBroke: r.broke, area: false, isFront: true });
          }
        }
      }
    }
    for (let gi = 0; gi < unresolvedShGrays.length; gi++) {
      const gc = unresolvedShGrays[gi];
      for (const hypColor of [WHITE, BLACK]) {
        stProp.cell.set(st.cell);
        stProp.e.set(st.e);
        if (st.hasGray) stProp.clue.set(st.clue);
        stProp.shColor.set(st.shColor);
        if (st.hasGrayTurncoat) stProp.tcColor.set(st.tcColor);
        stProp.cycle = st.cycle;
        stProp.shColor[gc] = hypColor;
        if (!propagate(P, stProp)) {
          const r = runHypothesis(P, st, -1, hypColor, { maxSteps: MAX_STEPS, checkArea: false, grayCell: gc, allowMedium });
          if (r.broke) {
            ic.easyHits.push({ edge: -1, grayCell: gc, hyp: hypColor, rawSteps: r.steps, rawBroke: r.broke, area: false, isFront: true });
          }
        }
      }
    }
    for (let gi = 0; gi < unresolvedTcGrays.length; gi++) {
      const gc = unresolvedTcGrays[gi];
      for (const hypColor of [WHITE, BLACK]) {
        stProp.cell.set(st.cell);
        stProp.e.set(st.e);
        if (st.hasGray) stProp.clue.set(st.clue);
        if (st.hasGrayShingoki) stProp.shColor.set(st.shColor);
        stProp.tcColor.set(st.tcColor);
        stProp.cycle = st.cycle;
        stProp.tcColor[gc] = hypColor;
        if (!propagate(P, stProp)) {
          const r = runHypothesis(P, st, -1, hypColor, { maxSteps: MAX_STEPS, checkArea: false, grayCell: gc, allowMedium });
          if (r.broke) {
            ic.easyHits.push({ edge: -1, grayCell: gc, hyp: hypColor, rawSteps: r.steps, rawBroke: r.broke, area: false, isFront: true });
          }
        }
      }
    }
  }

  const clueOf = st.clue || P.clue;
  const hypScore = (edge, hyp, grayCell) => {
    let s = (grayCell >= 0 || hyp === E_ON) ? 4 : 0; // prefer positive ("draw ...") over double-negative ("no segment ...")
    if (edge >= 0) {
      const a = P.edgeA[edge], b = P.edgeB[edge];
      if (clueOf[a] !== NONE || clueOf[b] !== NONE) s += 2; // prefer clue-anchored exit directly
    }
    return s;
  };

  const easyHits = (frontierOnly ? ic.easyHits.filter((c) => c.isFront) : ic.easyHits)
    .map((c) => ({ ...c, hScore: hypScore(c.edge, c.hyp, c.grayCell ?? -1) }));
  // Prune easy hits FIRST (frontier candidates first, then shortest raw chain, then cleaner phrasing):
  // if an easy hit already achieves cost <= AREA_MIN_COST, we skip the O(edges) Tarjan/parity area scan!
  easyHits.sort((a, b) => (b.isFront ? 1 : 0) - (a.isFront ? 1 : 0) || a.rawSteps.length - b.rawSteps.length || b.hScore - a.hScore);
  let best = null;
  let bestHScore = -1;
  const evalCandidates = (list, limit) => {
    let accepted = 0;
    for (const c of list) {
      if (accepted >= limit) break;
      const hScore = c.hScore ?? hypScore(c.edge, c.hyp, c.grayCell ?? -1);
      const cap = best ? (hScore > bestHScore ? best.cost + 1 : best.cost) : costCap;
      const gc = c.grayCell ?? -1;
      const pr = pruneChain(P, st, c.edge, c.hyp, c.rawSteps, c.area, cap, gc, c.rawBroke, allowMedium);
      if (!pr || pr.cost >= costCap) continue;
      if (without && without.includes(pr.rule)) continue;
      accepted++;
      if (!best || pr.cost < best.cost || (pr.cost === best.cost && hScore > bestHScore)) {
        bestHScore = hScore;
        best = {
          edge: c.edge,
          grayCell: gc,
          hyp: c.hyp,
          deduce: gc >= 0 ? (c.hyp === WHITE ? BLACK : WHITE) : (c.hyp === E_ON ? E_OFF : E_ON),
          rule: pr.rule,
          tier: pr.tier,
          cost: pr.cost,
          maxDist: pr.maxDist,
          pureThread: pr.pureThread,
          area: pr.area,
          steps: pr.steps,
          broke: pr.broke,
          forbid: pr.forbid,
          allowMedium,
        };
      }
    }
    return accepted;
  };
  const easyChecked = evalCandidates(easyHits, MAX_CAND);

  // Area contradictions start at AREA_MIN_COST (74); skip whenever effectiveCap <= AREA_MIN_COST
  const effectiveCap = best ? Math.min(costCap, best.cost) : costCap;
  if (easyChecked < MAX_CAND && effectiveCap > AREA_MIN_COST) {
    const areaHits = [];
    const edges = ic.edges;
    if (baseOk && base.baseHasArea === null) {
      stProp.cell.set(baseCell);
      stProp.e.set(baseE);
      stProp.cycle = baseCycle;
      base.baseHasArea = areaContradiction(P, stProp, st.face);
    }
    for (let ei = 0; ei < edges.length; ei++) {
      const x = edges[ei];
      const bVal = baseOk ? baseE[x] : E_UNKNOWN;
      for (let vi = 0; vi < 2; vi++) {
        const val = vi === 0 ? E_ON : E_OFF;
        const key = (x << 2) | val;
        if (ic.easyHitSet.has(key) || ic.noAreaSet.has(key)) continue;
        // If propagate made 0 edge/OFF deductions beyond `x = val`, findEasyStep fires 0 steps -> cannot be an area hit
        // (disabled on Corral/Slitherlink where findEasyStep has corralWallCap / 2-square slitherLineIn outside exact=false propagate)
        if (baseFixed && !P.hasCorral && !P.hasSlither && !ic.changed[ei * 2 + vi]) continue;
        let mayHit;
        const cached = base.propCache.get(key);
        if (cached && cached.areaHit !== null) {
          mayHit = cached.areaHit;
        } else if (baseOk && bVal !== E_UNKNOWN) {
          mayHit = bVal !== val || base.baseHasArea;
          if (cached) cached.areaHit = mayHit;
        } else {
          stProp.cell.set(baseOk ? baseCell : st.cell);
          stProp.e.set(baseOk ? baseE : st.e);
          if (st.hasGray) stProp.clue.set(st.clue);
          if (st.hasGrayShingoki) stProp.shColor.set(st.shColor);
          if (st.hasGrayTurncoat) stProp.tcColor.set(st.tcColor);
          stProp.cycle = baseOk ? baseCycle : st.cycle;
          stProp.e[x] = val;
          // skipEasy=true when propagate succeeded (already guaranteed no easy contradiction);
          // if propagate contradicted beyond MAX_STEPS, still check for a shorter <=AREA_STEPS area hit
          mayHit = !propTrial(x) || areaContradiction(P, stProp, st.face);
          if (cached) cached.areaHit = mayHit;
        }
        if (mayHit) {
          const r = runHypothesis(P, st, x, val, { maxSteps: AREA_STEPS, checkArea: true, allowMedium });
          if (r.broke) {
            areaHits.push({
              edge: x, grayCell: -1, hyp: val, rawSteps: r.steps, rawBroke: r.broke, area: r.area,
              isFront: isFrontierEdge(P, st, x),
              hScore: hypScore(x, val, -1),
            });
          } else {
            ic.noAreaSet.add(key);
          }
        }
      }
    }
    for (let gi = 0; gi < unresolvedGrays.length; gi++) {
      const gc = unresolvedGrays[gi];
      for (const hypColor of [WHITE, BLACK]) {
        stProp.cell.set(st.cell);
        stProp.e.set(st.e);
        stProp.clue.set(st.clue);
        if (st.hasGrayShingoki) stProp.shColor.set(st.shColor);
        if (st.hasGrayTurncoat) stProp.tcColor.set(st.tcColor);
        stProp.cycle = st.cycle;
        stProp.clue[gc] = hypColor;
        if (!propagate(P, stProp) || areaContradiction(P, stProp, st.face)) {
          const r = runHypothesis(P, st, -1, hypColor, { maxSteps: AREA_STEPS, checkArea: true, grayCell: gc, allowMedium });
          if (r.broke && r.area) {
            areaHits.push({
              edge: -1, grayCell: gc, hyp: hypColor, rawSteps: r.steps, rawBroke: r.broke, area: true,
              isFront: true,
              hScore: hypScore(-1, hypColor, gc),
            });
          }
        }
      }
    }
    for (let gi = 0; gi < unresolvedShGrays.length; gi++) {
      const gc = unresolvedShGrays[gi];
      for (const hypColor of [WHITE, BLACK]) {
        stProp.cell.set(st.cell);
        stProp.e.set(st.e);
        if (st.hasGray) stProp.clue.set(st.clue);
        stProp.shColor.set(st.shColor);
        if (st.hasGrayTurncoat) stProp.tcColor.set(st.tcColor);
        stProp.cycle = st.cycle;
        stProp.shColor[gc] = hypColor;
        if (!propagate(P, stProp) || areaContradiction(P, stProp, st.face)) {
          const r = runHypothesis(P, st, -1, hypColor, { maxSteps: AREA_STEPS, checkArea: true, grayCell: gc, allowMedium });
          if (r.broke && r.area) {
            areaHits.push({
              edge: -1, grayCell: gc, hyp: hypColor, rawSteps: r.steps, rawBroke: r.broke, area: true,
              isFront: true,
              hScore: hypScore(-1, hypColor, gc),
            });
          }
        }
      }
    }
    for (let gi = 0; gi < unresolvedTcGrays.length; gi++) {
      const gc = unresolvedTcGrays[gi];
      for (const hypColor of [WHITE, BLACK]) {
        stProp.cell.set(st.cell);
        stProp.e.set(st.e);
        if (st.hasGray) stProp.clue.set(st.clue);
        if (st.hasGrayShingoki) stProp.shColor.set(st.shColor);
        stProp.tcColor.set(st.tcColor);
        stProp.cycle = st.cycle;
        stProp.tcColor[gc] = hypColor;
        if (!propagate(P, stProp) || areaContradiction(P, stProp, st.face)) {
          const r = runHypothesis(P, st, -1, hypColor, { maxSteps: AREA_STEPS, checkArea: true, grayCell: gc, allowMedium });
          if (r.broke && r.area) {
            areaHits.push({
              edge: -1, grayCell: gc, hyp: hypColor, rawSteps: r.steps, rawBroke: r.broke, area: true,
              isFront: true,
              hScore: hypScore(-1, hypColor, gc),
            });
          }
        }
      }
    }
    areaHits.sort((a, b) => (b.isFront ? 1 : 0) - (a.isFront ? 1 : 0)
      || (isSimpleAreaBroke(b.rawBroke) ? 1 : 0) - (isSimpleAreaBroke(a.rawBroke) ? 1 : 0)
      || a.rawSteps.length - b.rawSteps.length
      || (b.hScore || 0) - (a.hScore || 0));
    const areaBudget = Math.max(0, MAX_CAND - easyChecked);
    evalCandidates(without ? areaHits : areaHits.slice(0, areaBudget), areaBudget);
  }
  return best;
}

/**
 * Two-phase lookahead search:
 *   1. Beginner-only pass (`allowMedium: false`) for Medium `imagineLocal` and Hard `imagineTrace`,
 *      preventing opaque Medium layout rules from hijacking shorter/cleaner Beginner proofs.
 *   2. Medium-enabled pass (`allowMedium: true`) only when escalating to Expert `imagineChain`
 *      (`costCap > HARD_MAX + 1`), keeping Expert chains explainable without falling through to `tryEdge`.
 */
export function bestImagine(P, st, { costCap = Infinity, without = null, stepCache = null } = {}) {
  const bestBeg = bestImagineCore(P, st, { costCap, without, stepCache, allowMedium: false, cacheKey: 'imagineBeg' });
  if (costCap <= HARD_MAX + 1) return bestBeg;
  const cap2 = bestBeg ? Math.min(costCap, bestBeg.cost) : costCap;
  if (cap2 <= HARD_MAX + 1) return bestBeg;
  const bestMed = bestImagineCore(P, st, { costCap: cap2, without, stepCache, allowMedium: true, cacheKey: 'imagineMed' });
  if (bestMed && (!bestBeg || bestMed.cost < bestBeg.cost)) return bestMed;
  return bestBeg;
}

/** Replay a pruned imagine step from `baseState` to produce the exact final state and forced edges (for Hint). */
export function replayImagine(P, baseState, info) {
  const forbid = new Set(info.forbid || []);
  const grayCell = info.grayCell !== undefined && info.grayCell >= 0 ? info.grayCell : -1;
  const allowMedium = info.allowMedium !== undefined
    ? !!info.allowMedium
    : !!(info.steps && info.steps.some((s) => MEDIUM_INNER_RULES.has(s.rule)));
  return runHypothesis(P, baseState, info.edge ?? -1, info.hyp, {
    maxSteps: (info.steps ? info.steps.length : MAX_STEPS) + 2,
    checkArea: !!info.area,
    forbid,
    grayCell,
    allowMedium,
  });
}
