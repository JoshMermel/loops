// Mukkonn Enn human-style solving rules, explainers, and lookahead helpers (worker/solver only).
import { E_UNKNOWN, E_ON, E_OFF, LOOP } from '../constants.js';
import {
  DIR_WORD, PERP_DIRS,
  legFitsFast, legFailureReason, formatChainEdgeSets,
} from './_segment_rays_rules.js';
import { DIR_OFF, firstUnsatisfiedMukkonn, mukkonnDirViable } from './mukkonn.js';

/** Exact solver propagator for Mukkonn Enn clue index `k` (called from `js/logic.js` `propagate()`). */
export function propagateMukkonnClue(P, st, k, setEdge) {
  const cl = P.mukkonn[k];
  const e = st.e;
  const ed = P.ed;
  const c4 = cl.cell * 4;
  for (let d = 0; d < 4; d++) {
    const n = cl.dirs[d];
    if (n === 0) continue;
    const x0 = ed[c4 + d];
    if (x0 < 0 || e[x0] === E_OFF) continue;
    if (!legFitsFast(P, st, cl.rayE, cl.rayV, d, n)) {
      if (e[x0] === E_ON) return false;
      if (!setEdge(x0, E_OFF)) return false;
      continue;
    }
    if (e[x0] === E_ON) {
      const re = cl.rayE[d], rv = cl.rayV[d];
      const [p0, p1] = PERP_DIRS[d];
      for (let s = 0; s < n; s++) {
        if (!setEdge(re[s], E_ON)) return false;
      }
      for (let s = 1; s < n; s++) {
        const u = rv[s];
        const ep0 = ed[u * 4 + p0], ep1 = ed[u * 4 + p1];
        if (ep0 >= 0 && !setEdge(ep0, E_OFF)) return false;
        if (ep1 >= 0 && !setEdge(ep1, E_OFF)) return false;
      }
      if (n < re.length && !setEdge(re[n], E_OFF)) return false;
      const end = rv[n];
      const ep0 = ed[end * 4 + p0], ep1 = ed[end * 4 + p1];
      const v0 = ep0 >= 0 ? e[ep0] : E_OFF;
      const v1 = ep1 >= 0 ? e[ep1] : E_OFF;
      if (v0 === E_OFF && v1 === E_OFF) return false;
      if (v0 === E_ON && v1 === E_ON) return false;
      if (v0 === E_OFF && v1 === E_UNKNOWN) {
        if (!setEdge(ep1, E_ON)) return false;
      } else if (v1 === E_OFF && v0 === E_UNKNOWN) {
        if (!setEdge(ep0, E_ON)) return false;
      } else if (v0 === E_ON && v1 === E_UNKNOWN) {
        if (!setEdge(ep1, E_OFF)) return false;
      } else if (v1 === E_ON && v0 === E_UNKNOWN) {
        if (!setEdge(ep0, E_OFF)) return false;
      }
    }
  }
  return true;
}

// ------------------------------------------------------------ Direct loop satisfaction checks


/** Return first Mukkonn Enn clue index left unsatisfied if `closingEdge` closes the loop now, or -1. */
export function firstUnsatisfiedMukkonnOnClose(P, st, closingEdge) {
  if (!P.hasMukkonn) return -1;
  const prev = st.e[closingEdge];
  st.e[closingEdge] = E_ON;
  const bad = firstUnsatisfiedMukkonn(P, st.e);
  st.e[closingEdge] = prev;
  return bad;
}

/** Contradiction check for `js/imagine.js` lookahead. */
export function mukkonnContradiction(P, st) {
  if (!P.hasMukkonn) return null;
  const e = st.e, ed = P.ed;
  for (let k = 0; k < P.mukkonn.length; k++) {
    const cl = P.mukkonn[k];
    const c4 = cl.cell * 4;
    let on = 0, viable = 0;
    for (let d = 0; d < 4; d++) {
      const x0 = ed[c4 + d];
      const isOn = x0 >= 0 && e[x0] === E_ON;
      if (isOn) on++;
      const ok = mukkonnDirViable(P, st, cl, d);
      if (isOn && !ok) return { kind: 'mukkonn', mkIdx: k, cell: cl.cell, dir: d, n: cl.dirs[d] };
      if (ok) viable++;
    }
    if (on > 2) return { kind: 'mukkonn', mkIdx: k, cell: cl.cell };
    if ((P.fullBoard || on > 0 || (st.cell && st.cell[cl.cell] === 2)) && viable < 2) {
      return { kind: 'mukkonn', mkIdx: k, cell: cl.cell };
    }
  }
  return null;
}

const OPP_DIR = [2, 3, 0, 1];
const mkSaved = [];
let mkSeenStamp = new Int32Array(0);
let mkSeenGen = 0;

// ------------------------------------------------------------ Shared local simulation helpers

/** Apply 1-step degree-2 closure on vertex `u` (`on === 2 -> remaining OFF`, `on + unk === 2 -> remaining ON` when `LOOP`). */
function closeVertexDeg2(P, st, u, saved) {
  const { ed } = P;
  const e = st.e;
  const u4 = u * 4;
  let on = 0, unk = 0;
  for (let d = 0; d < 4; d++) {
    const x = ed[u4 + d];
    if (x < 0) continue;
    if (e[x] === E_ON) on++;
    else if (e[x] === E_UNKNOWN) unk++;
  }
  const mustVisit = P.fullBoard || on > 0 || (st.cell && st.cell[u] === LOOP);
  if (on > 2 || (mustVisit && on + unk < 2)) return false;
  if (on === 2 && unk > 0) {
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_UNKNOWN) {
        e[x] = E_OFF;
        saved.push(x);
      }
    }
  } else if (mustVisit && on + unk === 2 && unk > 0) {
    for (let d = 0; d < 4; d++) {
      const x = ed[u4 + d];
      if (x >= 0 && e[x] === E_UNKNOWN) {
        e[x] = E_ON;
        saved.push(x);
      }
    }
  }
  return true;
}

/**
 * Temporarily apply a Mukkonn Enn directional leg `(cl, d, n)` to `st.e` (recording every changed edge in `saved`).
 * Sets `rayE[d][0..n-1] = E_ON`, intermediate perps `E_OFF`, cap `rayE[d][n] = E_OFF`, and endpoint forced turn.
 * Returns false on immediate local contradiction (caller must always unwind `saved`).
 */
function applyMukkonnLeg(P, st, cl, d, saved) {
  const e = st.e, ed = P.ed;
  const n = cl.dirs[d];
  const setTmp = (x, val) => {
    if (x < 0) return val !== E_ON;
    const cur = e[x];
    if (cur === val) return true;
    if (cur !== E_UNKNOWN) return false;
    e[x] = val;
    saved.push(x);
    return true;
  };
  const x0 = ed[cl.cell * 4 + d];
  if (!setTmp(x0, E_ON)) return false;
  if (n === 0) return true;
  const re = cl.rayE[d], rv = cl.rayV[d];
  if (re.length < n) return false;
  const [p0, p1] = PERP_DIRS[d];
  for (let s = 0; s < n; s++) {
    if (!setTmp(re[s], E_ON)) return false;
  }
  for (let s = 1; s < n; s++) {
    const u = rv[s];
    const ep0 = ed[u * 4 + p0], ep1 = ed[u * 4 + p1];
    if (ep0 >= 0 && !setTmp(ep0, E_OFF)) return false;
    if (ep1 >= 0 && !setTmp(ep1, E_OFF)) return false;
  }
  if (n < re.length && !setTmp(re[n], E_OFF)) return false;
  const end = rv[n];
  const ep0 = ed[end * 4 + p0], ep1 = ed[end * 4 + p1];
  const v0 = ep0 >= 0 ? e[ep0] : E_OFF;
  const v1 = ep1 >= 0 ? e[ep1] : E_OFF;
  if (v0 === E_OFF && v1 === E_OFF) return false;
  if (v0 === E_ON && v1 === E_ON) return false;
  if (v0 === E_OFF && v1 === E_UNKNOWN) {
    if (!setTmp(ep1, E_ON)) return false;
  } else if (v1 === E_OFF && v0 === E_UNKNOWN) {
    if (!setTmp(ep0, E_ON)) return false;
  } else if (v0 === E_ON && v1 === E_UNKNOWN) {
    if (!setTmp(ep1, E_OFF)) return false;
  } else if (v1 === E_ON && v0 === E_UNKNOWN) {
    if (!setTmp(ep0, E_OFF)) return false;
  }
  return true;
}

function undoSaved(e, saved) {
  for (let i = saved.length - 1; i >= 0; i--) e[saved[i]] = E_UNKNOWN;
}

function clueStillViable(P, st, cl) {
  const e = st.e, ed = P.ed;
  const c4 = cl.cell * 4;
  let on = 0, viable = 0;
  for (let d = 0; d < 4; d++) {
    const x0 = ed[c4 + d];
    const isOn = x0 >= 0 && e[x0] === E_ON;
    if (isOn) on++;
    const ok = mukkonnDirViable(P, st, cl, d);
    if (isOn && !ok) return false;
    if (ok) viable++;
  }
  if (on > 2) return false;
  if ((P.fullBoard || on > 0 || (st.cell && st.cell[cl.cell] === LOOP)) && viable < 2) return false;
  return true;
}

// ------------------------------------------------------------ Human-style Mukkonn Enn rules

/**
 * Beginner (weight 3): An already-drawn exit from a Mukkonn Enn dot in numbered direction `d`
 * extends straight to exact length `n` and caps at step `n` to force a 90° turn.
 */
export function findMukkonnExtend(P, st) {
  if (!P.hasMukkonn) return [];
  const { ed, mukkonn } = P;
  const e = st.e;
  const out = [];
  for (let k = 0; k < mukkonn.length; k++) {
    const cl = mukkonn[k];
    const c4 = cl.cell * 4;
    for (let d = 0; d < 4; d++) {
      const n = cl.dirs[d];
      if (n === 0) continue;
      const x0 = ed[c4 + d];
      if (x0 < 0 || e[x0] !== E_ON) continue;
      if (!legFitsFast(P, st, cl.rayE, cl.rayV, d, n)) continue;
      const re = cl.rayE[d];
      const sets = [];
      let extCount = 0;
      for (let s = 1; s < n; s++) {
        if (e[re[s]] === E_UNKNOWN) {
          sets.push(['e', re[s], E_ON]);
          extCount++;
        }
      }
      let capped = false;
      if (n < re.length && e[re[n]] === E_UNKNOWN) {
        sets.push(['e', re[n], E_OFF]);
        capped = true;
      }
      if (sets.length) {
        out.push({
          sets,
          info: {
            mkIdx: k, cell: cl.cell, dir: d, n, end: cl.rayV[d][n], extCount, capped,
          },
        });
      }
    }
  }
  return out;
}

/**
 * Beginner (weight 5): A numbered direction `d` cannot fit its required `n` straight segments
 * because of a border/void/X (`wall`), a crosswise line before step `n` (`perpLine`), an
 * already-drawn segment past step `n` (`overshoot`), or an impossible 90° turn at step `n` (`endDead`/`endFull`).
 */
export function findMukkonnWallBlock(P, st, opts = null) {
  if (!P.hasMukkonn) return [];
  const { ed, mukkonn } = P;
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const out = [];
  for (let k = 0; k < mukkonn.length; k++) {
    const cl = mukkonn[k];
    const c4 = cl.cell * 4;
    for (let d = 0; d < 4; d++) {
      const n = cl.dirs[d];
      if (n === 0) continue;
      const x0 = ed[c4 + d];
      if (x0 < 0 || e[x0] !== E_UNKNOWN) continue;
      const fail = legFailureReason(P, st, cl.rayE, cl.rayV, d, n);
      if (!fail) continue;
      let reach = 0;
      if (fail.why === 'wall') {
        const re = cl.rayE[d];
        while (reach < re.length && e[re[reach]] !== E_OFF) reach++;
      }
      out.push({
        sets: [['e', x0, E_OFF]],
        info: {
          mkIdx: k, cell: cl.cell, dir: d, n, why: fail.why,
          hit: fail.hit ?? -1, end: fail.end ?? -1, reach, edge: x0,
        },
      });
      if (fast) return out;
    }
  }
  return out;
}

/**
 * Medium (weight 16): Leaving clue A in numbered direction `d` (length `n`) collides with
 * another Mukkonn Enn clue B on that ray — either B's forward/backward number disagrees with
 * the forced straight length, or B cannot turn 90° into either sideways direction at step `n`.
 */
export function findMukkonnClueClash(P, st, opts = null) {
  if (!P.hasMukkonn || P.mukkonn.length < 2) return [];
  const { ed, mukkonn, mukkonnAtCell } = P;
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const out = [];

  for (let k = 0; k < mukkonn.length; k++) {
    const cl = mukkonn[k];
    const c4 = cl.cell * 4;
    for (let d = 0; d < 4; d++) {
      const n = cl.dirs[d];
      if (n === 0) continue;
      const x0 = ed[c4 + d];
      if (x0 < 0 || e[x0] !== E_UNKNOWN) continue;
      if (!legFitsFast(P, st, cl.rayE, cl.rayV, d, n)) continue;

      const opp = OPP_DIR[d];
      const [p0, p1] = PERP_DIRS[d];
      const rv = cl.rayV[d];
      let clash = null;

      for (let s = 1; s <= n && !clash; s++) {
        const u = rv[s];
        const k2 = mukkonnAtCell[u];
        if (k2 < 0) continue;
        const clB = mukkonn[k2];

        // 1. Passing straight through B (s < n): B leaves in direction d with exact remaining length n - s
        if (s < n) {
          const bFwd = clB.dirs[d];
          if (bFwd > 0 && bFwd !== n - s) {
            clash = { otherIdx: k2, otherCell: u, kind: 'fwdMismatch', step: s, wantB: bFwd, needLen: n - s };
            break;
          }
        }

        // 2. B leaves backward toward A (opp) with length >= s (exactly s if A turns, s + L_opp if A goes straight)
        const bBack = clB.dirs[opp];
        if (bBack > 0) {
          if (bBack < s) {
            clash = { otherIdx: k2, otherCell: u, kind: 'backTooShort', step: s, wantB: bBack };
            break;
          }
          const aOppX = ed[c4 + opp];
          const aPerp0 = ed[c4 + p0], aPerp1 = ed[c4 + p1];
          const aPerpOn = (aPerp0 >= 0 && e[aPerp0] === E_ON) || (aPerp1 >= 0 && e[aPerp1] === E_ON);
          if (bBack === s) {
            // A must turn 90° (cannot go straight in opp)
            const aOppOn = aOppX >= 0 && e[aOppX] === E_ON;
            const aPerpDead = (aPerp0 < 0 || e[aPerp0] === E_OFF) && (aPerp1 < 0 || e[aPerp1] === E_OFF);
            if (aOppOn || aPerpDead) {
              clash = { otherIdx: k2, otherCell: u, kind: 'backExactBlocked', step: s, wantB: bBack };
              break;
            }
          } else {
            // bBack > s: A must go straight through in opp for exact rem = bBack - s steps
            const rem = bBack - s;
            const aOppNum = cl.dirs[opp];
            const oppBlocked = aOppX < 0 || e[aOppX] === E_OFF || aPerpOn
              || (aOppNum > 0 && aOppNum !== rem)
              || !legFitsFast(P, st, clB.rayE, clB.rayV, opp, bBack);
            if (oppBlocked) {
              clash = { otherIdx: k2, otherCell: u, kind: 'backNeedsStraight', step: s, wantB: bBack, rem };
              break;
            }
          }
        }

        // 3. Ending at B (s === n): B must turn 90° into p0 or p1; both must not fail B's own clues
        if (s === n) {
          const ok0 = mukkonnDirViable(P, st, clB, p0);
          const ok1 = mukkonnDirViable(P, st, clB, p1);
          if (!ok0 && !ok1) {
            clash = { otherIdx: k2, otherCell: u, kind: 'endTurnClash', step: s };
            break;
          }
        }
      }

      if (clash) {
        out.push({
          sets: [['e', x0, E_OFF]],
          info: { mkIdx: k, cell: cl.cell, dir: d, n, edge: x0, ...clash },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/**
 * Medium (weight 21): Taking numbered direction `d` (length `n`) from clue `cl` would
 * connect the two ends of an existing open path into a premature closed mini-loop.
 */
export function findMukkonnLoopClose(P, st, opts = null) {
  if (!P.hasMukkonn) return [];
  const { ed, nb, mukkonn } = P;
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const targetLen = P.fullBoard ? P.activeCount : 0;
  const out = [];
  const saved = mkSaved;

  for (let k = 0; k < mukkonn.length; k++) {
    const cl = mukkonn[k];
    const c4 = cl.cell * 4;
    let onCnt = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x >= 0 && e[x] === E_ON) onCnt++;
    }
    if (onCnt !== 1) continue;

    for (let d = 0; d < 4; d++) {
      const n = cl.dirs[d];
      if (n === 0) continue;
      const x0 = ed[c4 + d];
      if (x0 < 0 || e[x0] !== E_UNKNOWN) continue;
      if (!legFitsFast(P, st, cl.rayE, cl.rayV, d, n)) continue;

      saved.length = 0;
      const ok = applyMukkonnLeg(P, st, cl, d, saved);
      let closesShort = false;
      let loopVerts = 0;
      if (ok) {
        // Trace from cl.cell along E_ON edges in direction d to see if it closes back to cl.cell
        let prev = cl.cell, cur = nb[c4 + d], steps = 1;
        let closed = false;
        while (cur >= 0 && steps <= P.N) {
          if (cur === cl.cell) { closed = true; break; }
          const u4 = cur * 4;
          let deg = 0, nxt = -1;
          for (let dd = 0; dd < 4; dd++) {
            const ex = ed[u4 + dd];
            if (ex >= 0 && e[ex] === E_ON) {
              deg++;
              if (nb[u4 + dd] !== prev) nxt = nb[u4 + dd];
            }
          }
          if (deg !== 2 || nxt < 0) break;
          prev = cur;
          cur = nxt;
          steps++;
        }
        if (closed) {
          loopVerts = steps;
          if (targetLen > 0) {
            closesShort = loopVerts < targetLen;
          } else {
            let totalOn = 0;
            for (let ex = 0; ex < P.numEdges; ex++) if (e[ex] === E_ON) totalOn++;
            closesShort = totalOn > loopVerts;
          }
        }
      }
      undoSaved(e, saved);

      if (closesShort) {
        out.push({
          sets: [['e', x0, E_OFF]],
          info: { mkIdx: k, cell: cl.cell, dir: d, n, end: cl.rayV[d][n], loopVerts, edge: x0 },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/**
 * Medium (weight 24): On full-board Mukkonn Enn, either taking a numbered direction `d` (`E_ON`)
 * or skipping an exit `x` (`E_OFF`, forcing a numbered arm via degree-2) plus 1-step degree-2 closure
 * strands a neighboring dot (leaving it with fewer than 2 exits or degree > 2).
 */
export function findMukkonnTrappedDot(P, st, opts = null) {
  if (!P.hasMukkonn || !P.fullBoard) return [];
  const { ed, edgeA, edgeB, mukkonn } = P;
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const out = [];
  const saved = mkSaved;

  const findStrandedAfterSaved = (startIdx) => {
    for (let si = startIdx; si < saved.length; si++) {
      const sx = saved[si];
      for (let t = 0; t < 2; t++) {
        const v = t === 0 ? edgeA[sx] : edgeB[sx];
        if (v < 0) continue;
        const v4 = v * 4;
        let on = 0, unk = 0;
        for (let dd = 0; dd < 4; dd++) {
          const ex = ed[v4 + dd];
          if (ex < 0) continue;
          if (e[ex] === E_ON) on++;
          else if (e[ex] === E_UNKNOWN) unk++;
        }
        if (on > 2 || on + unk < 2) return v;
      }
    }
    return -1;
  };

  for (let k = 0; k < mukkonn.length; k++) {
    const cl = mukkonn[k];
    const c4 = cl.cell * 4;
    let onCnt = 0, openCnt = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0) continue;
      if (e[x] === E_ON) onCnt++;
      else if (e[x] === E_UNKNOWN) openCnt++;
    }

    for (let d = 0; d < 4; d++) {
      const x0 = ed[c4 + d];
      if (x0 < 0 || e[x0] !== E_UNKNOWN) continue;

      // Mode A: try taking numbered direction d (E_ON)
      const n = cl.dirs[d];
      if (n > 0 && legFitsFast(P, st, cl.rayE, cl.rayV, d, n)) {
        saved.length = 0;
        let ok = applyMukkonnLeg(P, st, cl, d, saved);
        if (ok) ok = closeVertexDeg2(P, st, cl.cell, saved);
        let trapped = -1;
        if (ok) {
          const baseLen = saved.length;
          for (let si = 0; si < baseLen && trapped < 0; si++) {
            const sx = saved[si];
            if (!closeVertexDeg2(P, st, edgeA[sx], saved)) trapped = edgeA[sx];
            else if (!closeVertexDeg2(P, st, edgeB[sx], saved)) trapped = edgeB[sx];
          }
          if (trapped < 0) trapped = findStrandedAfterSaved(0);
        }
        undoSaved(e, saved);
        if (trapped >= 0) {
          out.push({
            sets: [['e', x0, E_OFF]],
            info: { mkIdx: k, cell: cl.cell, dir: d, n, trapped, forceVal: E_OFF, edge: x0 },
          });
          if (fast) return out;
          continue;
        }
      }

      // Mode B: try skipping exit d (E_OFF) when onCnt + openCnt === 3 (forces remaining 2 exits ON, at least one numbered)
      if (onCnt + openCnt === 3) {
        saved.length = 0;
        e[x0] = E_OFF;
        saved.push(x0);
        let ok = closeVertexDeg2(P, st, cl.cell, saved);
        let triggeredDir = -1;
        if (ok) {
          for (let d2 = 0; d2 < 4 && ok; d2++) {
            if (d2 === d || cl.dirs[d2] === 0) continue;
            const x2 = ed[c4 + d2];
            if (x2 >= 0 && e[x2] === E_ON && saved.includes(x2)) {
              if (triggeredDir < 0) triggeredDir = d2;
              ok = applyMukkonnLeg(P, st, cl, d2, saved);
            }
          }
        }
        let trapped = -1;
        if (ok && triggeredDir >= 0) {
          const baseLen = saved.length;
          for (let si = 0; si < baseLen && trapped < 0; si++) {
            const sx = saved[si];
            if (!closeVertexDeg2(P, st, edgeA[sx], saved)) trapped = edgeA[sx];
            else if (!closeVertexDeg2(P, st, edgeB[sx], saved)) trapped = edgeB[sx];
          }
          if (trapped < 0) trapped = findStrandedAfterSaved(0);
        }
        undoSaved(e, saved);
        if (trapped >= 0) {
          out.push({
            sets: [['e', x0, E_ON]],
            info: {
              mkIdx: k, cell: cl.cell, dir: d, triggeredDir, n: cl.dirs[triggeredDir],
              trapped, forceVal: E_ON, edge: x0,
            },
          });
          if (fast) return out;
        }
      }
    }
  }
  return out;
}

/**
 * Hard (weight 34): Single-clue exit protection (`mukkonnProtectExit`).
 * If setting an undecided non-incident edge `x` in `cl.watchEdges` to `E_ON` or `E_OFF`
 * (plus 1-step degree-2 closure at `x`'s endpoints) leaves `cl` with fewer than 2 viable exits
 * (or breaks an active arm), force the opposite state on `x`.
 */
export function findMukkonnProtectExit(P, st, opts = null) {
  if (!P.hasMukkonn) return [];
  const { ed, edgeA, edgeB, mukkonn } = P;
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const out = [];
  if (mkSeenStamp.length < P.numEdges) mkSeenStamp = new Int32Array(P.numEdges);
  if (++mkSeenGen === 0x7fffffff) { mkSeenStamp.fill(0); mkSeenGen = 1; }
  const gen = mkSeenGen;
  const saved = mkSaved;

  for (let k = 0; k < mukkonn.length; k++) {
    const cl = mukkonn[k];
    const c4 = cl.cell * 4;
    if (!clueStillViable(P, st, cl)) continue;
    const e0 = ed[c4], e1 = ed[c4 + 1], e2 = ed[c4 + 2], e3 = ed[c4 + 3];
    const we = cl.watchEdges;
    for (let i = 0; i < we.length; i++) {
      const x = we[i];
      if (e[x] !== E_UNKNOWN || mkSeenStamp[x] === gen) continue;
      // Skip immediate incident exits of cl (handled by Beginner/Medium rules)
      if (x === e0 || x === e1 || x === e2 || x === e3) continue;

      let okOn = true, okOff = true;
      saved.length = 0;
      e[x] = E_ON;
      saved.push(x);
      if (!closeVertexDeg2(P, st, edgeA[x], saved) || !closeVertexDeg2(P, st, edgeB[x], saved) || !clueStillViable(P, st, cl)) {
        okOn = false;
      }
      undoSaved(e, saved);

      saved.length = 0;
      e[x] = E_OFF;
      saved.push(x);
      if (!closeVertexDeg2(P, st, edgeA[x], saved) || !closeVertexDeg2(P, st, edgeB[x], saved) || !clueStillViable(P, st, cl)) {
        okOff = false;
      }
      undoSaved(e, saved);

      if (okOn !== okOff) {
        const forceVal = okOn ? E_ON : E_OFF;
        mkSeenStamp[x] = gen;
        out.push({
          sets: [['e', x, forceVal]],
          info: { mkIdx: k, cell: cl.cell, edge: x, forceVal },
        });
        if (fast) return out;
      }
    }
  }
  return out;
}

/**
 * Hard (weight 42): Two-clue interaction (`mukkonnPair`).
 * Testing an undecided exit `x` of clue A (`E_ON` or `E_OFF`) forces a numbered arm on A
 * whose immediate edges leave a neighboring clue B with no valid completion.
 */
export function findMukkonnPair(P, st, opts = null) {
  if (!P.hasMukkonn || P.mukkonn.length < 2) return [];
  const { ed, edgeA, edgeB, mukkonn, _emkOff: wakeOff, _emkData: wakeData } = P;
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const out = [];
  const seenKey = new Set();
  const saved = [];

  for (let a = 0; a < mukkonn.length; a++) {
    const clA = mukkonn[a];
    const c4 = clA.cell * 4;
    let onCnt = 0, openCnt = 0;
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0) continue;
      if (e[x] === E_ON) onCnt++;
      else if (e[x] === E_UNKNOWN) openCnt++;
    }
    if (openCnt === 0) continue;

    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0 || e[x] !== E_UNKNOWN) continue;

      for (let m = 0; m < 2; m++) {
        const tryVal = m === 0 ? E_ON : E_OFF;
        const forceVal = m === 0 ? E_OFF : E_ON;
        const key = x * 2 + (forceVal === E_ON ? 1 : 0);
        if (seenKey.has(key)) continue;

        saved.length = 0;
        let ok = true;
        let triggeredDir = -1;
        if (tryVal === E_ON) {
          if (clA.dirs[d] === 0) continue;
          triggeredDir = d;
          ok = applyMukkonnLeg(P, st, clA, d, saved);
          if (ok) ok = closeVertexDeg2(P, st, clA.cell, saved);
        } else {
          // Only interesting if crossing out x forces another numbered exit of A via degree-2
          if (!(P.fullBoard || onCnt > 0 || (st.cell && st.cell[clA.cell] === LOOP))) continue;
          if (onCnt + openCnt - 1 !== 2) continue;
          e[x] = E_OFF;
          saved.push(x);
          ok = closeVertexDeg2(P, st, clA.cell, saved);
          if (ok) {
            for (let d2 = 0; d2 < 4 && ok; d2++) {
              if (d2 === d || clA.dirs[d2] === 0) continue;
              const x2 = ed[c4 + d2];
              if (x2 >= 0 && e[x2] === E_ON && saved.includes(x2)) {
                if (triggeredDir < 0) triggeredDir = d2;
                ok = applyMukkonnLeg(P, st, clA, d2, saved);
              }
            }
          }
          if (triggeredDir < 0) { undoSaved(e, saved); continue; }
        }

        let brokenB = -1;
        if (ok && saved.length > 1) {
          // 1-step degree-2 closure on newly forced endpoints
          const baseLen = saved.length;
          for (let i = 0; i < baseLen && ok; i++) {
            const sx = saved[i];
            if (!closeVertexDeg2(P, st, edgeA[sx], saved) || !closeVertexDeg2(P, st, edgeB[sx], saved)) ok = false;
          }
          if (ok) {
            const checkedB = new Set([a]);
            for (let i = 0; i < saved.length && brokenB < 0; i++) {
              const y = saved[i];
              for (let wk = wakeOff[y]; wk < wakeOff[y + 1]; wk++) {
                const b = wakeData[wk];
                if (checkedB.has(b)) continue;
                checkedB.add(b);
                if (!clueStillViable(P, st, mukkonn[b])) { brokenB = b; break; }
              }
            }
          }
        }
        undoSaved(e, saved);

        if (brokenB >= 0) {
          seenKey.add(key);
          out.push({
            sets: [['e', x, forceVal]],
            info: {
              mkIdx: a, cell: clA.cell, otherIdx: brokenB, otherCell: mukkonn[brokenB].cell,
              dir: d, triggeredDir, triggeredN: clA.dirs[triggeredDir], edge: x, forceVal,
            },
          });
          if (fast) return out;
        }
      }
    }
  }
  return out;
}

/**
 * Hard (weight 46): Two-branch fork at a 2-choice clue (`mukkonnForkShare`).
 * When a clue dot has 1 drawn exit and 2 open exits `{d1, d2}` (at least one numbered),
 * if taking `d1` and taking `d2` both directly force the same non-incident edge `y` to the same state, emit `y`.
 */
export function findMukkonnForkShare(P, st, opts = null) {
  if (!P.hasMukkonn) return [];
  const { ed, edgeA, edgeB, mukkonn } = P;
  const e = st.e;
  const fast = Boolean(opts && opts.fast);
  const out = [];
  const saved1 = [];
  const saved2 = [];

  for (let k = 0; k < mukkonn.length; k++) {
    const cl = mukkonn[k];
    const c4 = cl.cell * 4;
    let onCnt = 0;
    const openDirs = [];
    for (let d = 0; d < 4; d++) {
      const x = ed[c4 + d];
      if (x < 0) continue;
      if (e[x] === E_ON) onCnt++;
      else if (e[x] === E_UNKNOWN) openDirs.push(d);
    }
    if (onCnt !== 1 || openDirs.length !== 2) continue;
    const [d1, d2] = openDirs;
    if (cl.dirs[d1] === 0 && cl.dirs[d2] === 0) continue;

    // Simulate branch 1: d1 = ON, d2 = OFF
    saved1.length = 0;
    e[ed[c4 + d2]] = E_OFF;
    saved1.push(ed[c4 + d2]);
    let ok1 = applyMukkonnLeg(P, st, cl, d1, saved1);
    if (ok1) {
      const bLen = saved1.length;
      for (let i = 0; i < bLen && ok1; i++) {
        const sx = saved1[i];
        if (!closeVertexDeg2(P, st, edgeA[sx], saved1) || !closeVertexDeg2(P, st, edgeB[sx], saved1)) ok1 = false;
      }
    }
    const map1 = ok1 ? new Map() : null;
    if (map1) {
      for (let i = 0; i < saved1.length; i++) {
        const y = saved1[i];
        if (y !== ed[c4 + d1] && y !== ed[c4 + d2]) map1.set(y, e[y]);
      }
    }
    undoSaved(e, saved1);
    if (!ok1 || map1.size === 0) continue;

    // Simulate branch 2: d2 = ON, d1 = OFF
    saved2.length = 0;
    e[ed[c4 + d1]] = E_OFF;
    saved2.push(ed[c4 + d1]);
    let ok2 = applyMukkonnLeg(P, st, cl, d2, saved2);
    if (ok2) {
      const bLen = saved2.length;
      for (let i = 0; i < bLen && ok2; i++) {
        const sx = saved2[i];
        if (!closeVertexDeg2(P, st, edgeA[sx], saved2) || !closeVertexDeg2(P, st, edgeB[sx], saved2)) ok2 = false;
      }
    }
    const shared = [];
    if (ok2) {
      for (let i = 0; i < saved2.length; i++) {
        const y = saved2[i];
        if (map1.get(y) === e[y]) {
          shared.push(['e', y, e[y]]);
          map1.delete(y);
        }
      }
    }
    undoSaved(e, saved2);

    if (shared.length) {
      out.push({
        sets: shared,
        info: { mkIdx: k, cell: cl.cell, d1, n1: cl.dirs[d1], d2, n2: cl.dirs[d2] },
      });
      if (fast) return out;
    }
  }
  return out;
}

export const MUKKONN_RULES = [
  { id: 'mukkonnExtend', tier: 'Beginner', weight: 3, mukkonnOnly: true, find: findMukkonnExtend, label: 'a loop leaving a Mukkonn Enn clue in a numbered direction runs straight for that exact length and turns 90°' },
  { id: 'mukkonnWallBlock', tier: 'Beginner', weight: 5, mukkonnOnly: true, find: findMukkonnWallBlock, label: 'a Mukkonn Enn direction that hits a wall, crosswise line, overshoot, or blocked 90° turn cannot be taken' },
  { id: 'mukkonnClueClash', tier: 'Medium', weight: 16, mukkonnOnly: true, find: findMukkonnClueClash, label: 'a Mukkonn Enn direction that clashes with another Mukkonn Enn clue along its straight arm cannot be taken' },
  { id: 'mukkonnLoopClose', tier: 'Medium', weight: 21, mukkonnOnly: true, noDoc: 'rare premature-loop fallback; kept for custom boards', find: findMukkonnLoopClose, label: 'a Mukkonn Enn direction that would close a premature mini-loop cannot be taken' },
  { id: 'mukkonnTrappedDot', tier: 'Medium', weight: 24, mukkonnOnly: true, find: findMukkonnTrappedDot, label: 'a Mukkonn Enn exit choice whose forced straight arm would strand a neighboring dot is ruled out' },
  { id: 'mukkonnProtectExit', tier: 'Hard', weight: 34, mukkonnOnly: true, find: findMukkonnProtectExit, label: 'an edge choice that would leave a Mukkonn Enn clue with fewer than 2 valid exits is ruled out' },
  { id: 'mukkonnPair', tier: 'Hard', weight: 42, mukkonnOnly: true, find: findMukkonnPair, label: 'two nearby Mukkonn Enn clues interact to rule out an exit choice' },
  { id: 'mukkonnForkShare', tier: 'Hard', weight: 46, mukkonnOnly: true, noDoc: 'rare 2-branch shared-edge fallback; kept for custom boards', find: findMukkonnForkShare, label: 'both remaining exit branches of a Mukkonn Enn clue force the same edge' },
];

// ------------------------------------------------------------ Lookahead helpers (for js/imagine.js)

export function findEasyMukkonnStep(P, st, tryEmit) {
  const ext = findMukkonnExtend(P, st);
  for (let i = 0; i < ext.length; i++) {
    const r = tryEmit('mukkonnExtend', ext[i].sets, ext[i].info);
    if (r) return r;
  }
  const wb = findMukkonnWallBlock(P, st, { fast: true });
  for (let i = 0; i < wb.length; i++) {
    const r = tryEmit('mukkonnWallBlock', wb[i].sets, wb[i].info);
    if (r) return r;
  }
  return null;
}

export function findMediumMukkonnStep(P, st, tryEmit) {
  const cc = findMukkonnClueClash(P, st, { fast: true });
  for (let i = 0; i < cc.length; i++) {
    const r = tryEmit('mukkonnClueClash', cc[i].sets, cc[i].info);
    if (r) return r;
  }
  const td = findMukkonnTrappedDot(P, st, { fast: true });
  for (let i = 0; i < td.length; i++) {
    const r = tryEmit('mukkonnTrappedDot', td[i].sets, td[i].info);
    if (r) return r;
  }
  return null;
}

// ------------------------------------------------------------ Explainers & chain prose

const segs = (n) => (n === 1 ? '1 segment' : `${n} segments`);

function explainMukkonn(P, { rule, info, targets }, { cellName, edgeName, describeMarks, roles, nudgeRoles }) {
  if (!rule.startsWith('mukkonn')) return null;
  if (roles && info.cell !== undefined) {
    roles.clue.push(info.cell);
    nudgeRoles?.clue.push(info.cell);
  }
  const addFocus = (u) => {
    if (roles && u !== undefined && u >= 0 && u !== info.cell) {
      roles.focus.push(u);
      nudgeRoles?.focus.push(u);
    }
  };
  const c = cellName(P, info.cell);
  switch (rule) {
    case 'mukkonnExtend': {
      const dw = DIR_WORD[info.dir];
      const end = cellName(P, info.end);
      addFocus(info.end);
      let text;
      if (info.extCount > 0 && info.capped) {
        text = `Leaving ${c} ${dw} requires a straight arm of ${segs(info.n)} — extend straight to ${end} and cap it so it turns 90° there: ${describeMarks(P, targets)}.`;
      } else if (info.extCount > 0) {
        text = `Leaving ${c} ${dw} requires a straight arm of ${segs(info.n)}, extending all the way to ${end}: ${describeMarks(P, targets)}.`;
      } else {
        text = `The loop already runs ${dw} from ${c} for its required ${segs(info.n)}, so it must turn 90° at ${end}: ${describeMarks(P, targets)}.`;
      }
      return {
        text,
        nudge: `Check the ${dw} number (${info.n}) on the Mukkonn Enn clue at ${c}.`,
      };
    }
    case 'mukkonnWallBlock': {
      const dw = DIR_WORD[info.dir];
      let text;
      if (info.why === 'wall') {
        text = `Leaving ${c} ${dw} needs ${segs(info.n)}, but there is only room for ${info.reach} before hitting a wall: ${describeMarks(P, targets)}.`;
      } else if (info.why === 'perpLine') {
        addFocus(info.hit);
        text = `Leaving ${c} ${dw} needs ${segs(info.n)} straight, but a crosswise segment at ${cellName(P, info.hit)} blocks it: ${describeMarks(P, targets)}.`;
      } else if (info.why === 'endDead' || info.why === 'endFull') {
        const end = cellName(P, info.end);
        addFocus(info.end);
        const whyTxt = info.why === 'endFull'
          ? `${end} already has both sideways exits drawn`
          : `both sideways exits at ${end} are blocked`;
        text = `Leaving ${c} ${dw} must turn 90° after ${segs(info.n)} at ${end}, but ${whyTxt}: ${describeMarks(P, targets)}.`;
      } else {
        addFocus(info.end);
        text = `Leaving ${c} ${dw} would merge with the segment already drawn past ${cellName(P, info.end)}, exceeding length ${info.n}: ${describeMarks(P, targets)}.`;
      }
      return {
        text,
        nudge: `Check whether the ${dw} number (${info.n}) on ${c} can actually fit.`,
      };
    }
    case 'mukkonnClueClash': {
      const dw = DIR_WORD[info.dir];
      const other = cellName(P, info.otherCell);
      addFocus(info.otherCell);
      let reason;
      if (info.kind === 'fwdMismatch') {
        reason = `it would pass straight through ${other} with ${segs(info.needLen)} left ${dw}, clashing with its ${info.wantB}`;
      } else if (info.kind === 'backTooShort') {
        reason = `the arm back from ${other} would already be at least ${info.step} long, exceeding its ${info.wantB}`;
      } else if (info.kind === 'backExactBlocked') {
        reason = `${other} requires the arm back toward ${c} to end at length ${info.wantB}, which cannot turn at ${c}`;
      } else if (info.kind === 'backNeedsStraight') {
        reason = `${other} would force ${c} to extend ${segs(info.rem)} straight ${DIR_WORD[OPP_DIR[info.dir]]}, which cannot fit`;
      } else {
        reason = `it must turn 90° at ${other}, where neither sideways direction can satisfy ${other}`;
      }
      return {
        text: `Leaving ${c} ${dw} (length ${info.n}) clashes with ${other}: ${reason}: ${describeMarks(P, targets)}.`,
        nudge: `Compare the ${dw} number (${info.n}) on ${c} with the clue at ${other}.`,
      };
    }
    case 'mukkonnLoopClose': {
      const dw = DIR_WORD[info.dir];
      addFocus(info.end);
      return {
        text: `Leaving ${c} ${dw} for ${segs(info.n)} would close a premature loop at ${cellName(P, info.end)}: ${describeMarks(P, targets)}.`,
        nudge: `See what happens to the open loop ends if ${c} leaves ${dw}.`,
      };
    }
    case 'mukkonnTrappedDot': {
      const dw = DIR_WORD[info.dir];
      const tr = cellName(P, info.trapped);
      addFocus(info.trapped);
      const text = info.forceVal === E_ON
        ? `If ${c} does not leave ${dw}, it must leave ${DIR_WORD[info.triggeredDir]} for ${segs(info.n)}, which blocks exits around ${tr} and leaves it stranded: ${describeMarks(P, targets)}.`
        : `Leaving ${c} ${dw} for ${segs(info.n)} would block exits around ${tr} and leave it stranded: ${describeMarks(P, targets)}.`;
      return {
        text,
        nudge: `Trace the forced arm from ${c} and check the neighboring dot ${tr}.`,
      };
    }
    case 'mukkonnProtectExit': {
      const eTxt = edgeName(P, info.edge);
      const tried = info.forceVal === E_OFF ? 'Drawing' : 'Crossing out';
      return {
        text: `${tried} ${eTxt} would eliminate too many valid exits of the Mukkonn Enn clue at ${c}, leaving fewer than 2 ways through: ${describeMarks(P, targets)}.`,
        nudge: `See how ${eTxt} affects the remaining valid exits of ${c}.`,
      };
    }
    case 'mukkonnPair': {
      const other = cellName(P, info.otherCell);
      if (roles) {
        roles.problem.push(info.otherCell);
        nudgeRoles?.focus.push(info.otherCell);
      }
      const dw = DIR_WORD[info.dir];
      const td = DIR_WORD[info.triggeredDir];
      const text = info.forceVal === E_OFF
        ? `Leaving ${c} ${dw} (length ${info.triggeredN}) would leave the Mukkonn Enn clue at ${other} with no valid way through: ${describeMarks(P, targets)}.`
        : `If ${c} does not leave ${dw}, it must leave ${td} (length ${info.triggeredN}), which breaks the Mukkonn Enn clue at ${other}: ${describeMarks(P, targets)}.`;
      return {
        text,
        nudge: `Check how the Mukkonn Enn clues at ${c} and ${other} interact.`,
      };
    }
    case 'mukkonnForkShare': {
      const d1Txt = info.n1 > 0 ? `${DIR_WORD[info.d1]} (${info.n1})` : DIR_WORD[info.d1];
      const d2Txt = info.n2 > 0 ? `${DIR_WORD[info.d2]} (${info.n2})` : DIR_WORD[info.d2];
      return {
        text: `${c} must leave either ${d1Txt} or ${d2Txt}; either branch forces ${describeMarks(P, targets)}.`,
        nudge: `Compare the two remaining exit branches from ${c}.`,
      };
    }
    default:
      return null;
  }
}

function describeMukkonnChainStep(P, s, { cellName, edgeName, joinList }) {
  const { rule, sets, info } = s;
  if (!rule.startsWith('mukkonn')) return null;
  const c = info && info.cell >= 0 ? cellName(P, info.cell) : 'the Mukkonn Enn clue';
  const moves = formatChainEdgeSets(P, sets, edgeName, joinList);
  return `Mukkonn Enn ${c} ${moves}`;
}

function describeMukkonnCloseTarget(P, info, { cellName }) {
  if (!P.hasMukkonn || info.mkIdx === undefined || info.mkIdx < 0) return null;
  const cl = P.mukkonn[info.mkIdx];
  if (!cl) return null;
  const c = cellName(P, cl.cell);
  return {
    label: `the Mukkonn Enn clue at ${c}`,
    shortLabel: `Mukkonn Enn clue ${c}`,
    cells: [cl.cell],
  };
}

function describeMukkonnBroke(P, broke, { cellName }) {
  if (broke.kind !== 'mukkonn') return null;
  const cl = P.mukkonn && P.mukkonn[broke.mkIdx];
  const cell = cl ? cl.cell : broke.cell;
  const c = cellName(P, cell);
  const text = (broke.dir !== undefined && broke.n > 0)
    ? `the ${DIR_WORD[broke.dir]} (${broke.n}) arm of Mukkonn Enn clue ${c} cannot fit`
    : `Mukkonn Enn clue ${c} has fewer than 2 valid exits left`;
  return { text, cells: [cell], area: [] };
}

export const mukkonnRules = {
  docSection: {
    id: 'variant-mukkonn',
    title: 'Mukkonn Enn',
    icon: '🧭',
    summaryMd: 'The single closed loop visits **every dot** (Simple Loop). A Mukkonn Enn clue tile shows 1–4 directional numbers (top/right/bottom/left). Whenever the loop leaves that dot in a numbered direction, it must go straight in that direction for **exactly that many segments** before turning 90°. Numbers in directions the loop does **not** leave are ignored.',
    summaryHtml: 'The single closed loop visits <b>every dot</b> (Simple Loop). A Mukkonn Enn clue tile shows 1–4 directional numbers (top/right/bottom/left). Whenever the loop leaves that dot in a numbered direction, it must go straight in that direction for <b>exactly that many segments</b> before turning 90°. Numbers in directions the loop does <b>not</b> leave are ignored.',
  },
  auditLabel: 'Mukkonn Enn clues',
  auditSeed: 73451,
  auditRaw(raw, { allVoids, seenCircles }) {
    const seen = new Set();
    const maxLen = Math.max(raw.rows, raw.cols) - 1;
    for (const cl of raw.mukkonn || []) {
      if (!Number.isInteger(cl.r) || !Number.isInteger(cl.c) || cl.r < 0 || cl.r >= raw.rows || cl.c < 0 || cl.c >= raw.cols) {
        return 'mukkonn clue outside the board';
      }
      if (!Array.isArray(cl.dirs) || cl.dirs.length !== 4) return 'bad mukkonn dirs';
      let any = false;
      for (let d = 0; d < 4; d++) {
        const n = cl.dirs[d];
        if (!Number.isInteger(n) || n < 0 || n > maxLen) return `bad mukkonn number ${n}`;
        if (n > 0) any = true;
      }
      if (!any) return 'empty mukkonn clue';
      const idx = cl.r * raw.cols + cl.c;
      if (seen.has(idx)) return 'duplicate mukkonn clue';
      seen.add(idx);
      if (allVoids.has(idx)) return 'mukkonn clue on void/castle cell';
      if (seenCircles.has(idx)) return 'mukkonn clue collides with circle clue';
    }
    return null;
  },
  renderDoc(P, { S, vx, vy }) {
    let g = '';
    const h = S * 0.37;
    const rx = (S * 0.08).toFixed(2);
    const off = S * 0.215;
    const dIn = h * 0.86;
    for (const cl of P.mukkonn) {
      const cx = vx(cl.c), cy = vy(cl.r);
      g += `<rect x="${(cx - h).toFixed(1)}" y="${(cy - h).toFixed(1)}" width="${(2 * h).toFixed(1)}" height="${(2 * h).toFixed(1)}" rx="${rx}" fill="#f0fdf4" stroke="#15803d" stroke-width="1.8"/>`;
      g += `<path d="M${(cx - dIn).toFixed(1)} ${(cy - dIn).toFixed(1)}L${(cx + dIn).toFixed(1)} ${(cy + dIn).toFixed(1)}M${(cx + dIn).toFixed(1)} ${(cy - dIn).toFixed(1)}L${(cx - dIn).toFixed(1)} ${(cy + dIn).toFixed(1)}" stroke="#15803d" stroke-opacity="0.28" stroke-width="1"/>`;
      for (let d = 0; d < 4; d++) {
        const n = cl.dirs[d];
        if (n === 0) continue;
        const fs = (S * (n >= 10 ? 0.21 : 0.255)).toFixed(1);
        g += `<text x="${(cx + DIR_OFF[d][0] * off).toFixed(1)}" y="${(cy + DIR_OFF[d][1] * off).toFixed(1)}" font-size="${fs}" font-weight="700" fill="#14532d" text-anchor="middle" dominant-baseline="central" font-family="system-ui,sans-serif">${n}</text>`;
      }
    }
    return g;
  },
  rules: MUKKONN_RULES,
  firstUnsatisfiedOnClose: firstUnsatisfiedMukkonnOnClose,
  explain: explainMukkonn,
  describeChainStep: describeMukkonnChainStep,
  describeCloseTarget: describeMukkonnCloseTarget,
  describeBroke: describeMukkonnBroke,
};
