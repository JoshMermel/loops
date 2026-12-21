// Pure pointer drag-gesture state machines for edge-drawing and face-shading (no DOM).
import { edgeCells } from './logic.js';
import { CELL_SIZE } from './board_geom.js';

const S = CELL_SIZE;
const DRAG_STRAIGHT_MIN = 0.30; // travel past intersection to continue straight during a drag
const DRAG_FIRST_MIN = 0.34;    // travel out of a vertex to commit the first segment of a drag
const DRAG_TURN_MIN = 0.40;     // deeper travel required to commit a 90° turn (prevents accidental turns across white dots)
const DRAG_STRAIGHT_TOL = 0.22; // perpendicular drag tolerance when continuing straight
const DRAG_FIRST_TOL = 0.20;    // perpendicular drag tolerance on the first segment
const DRAG_TURN_TOL = 0.18;     // tighter perpendicular drag tolerance for a 90° turn
const DRAG_BACKTRACK_T = 0.25;  // pull back within 25% of the previous vertex to undo the last dragged segment (>= DRAG_VERTEX_RAD)
const DRAG_BACKTRACK_TOL = 0.28;
const DRAG_VERTEX_RAD = 0.24;   // vertex snap radius for fast multi-cell swipes
const FACE_DRAG_INSET = 0.08;   // 8% inset from grid lines so diagonal drags across corners don't graze off-diagonal squares
const EPS = 1e-6;

const cellDist = (P, a, b) => (
  Math.abs(((a / P.cols) | 0) - ((b / P.cols) | 0))
  + Math.abs((a % P.cols) - (b % P.cols))
);

/**
 * Pure drag-gesture progression helper using raw lattice coordinates (gx, gy).
 * Features:
 *   1. Tighter mid-drag edge targets than tap targets, ignoring dual square centers mid-drag.
 *   2. Straight-line hysteresis (deeper travel + narrower band required for 90° turns than continuing straight).
 *   3. Drag-to-backtrack: pulling back along the most recently drawn segment undoes it cleanly.
 *   4. Edge-to-edge swipes: pressing on A4-A5 and dragging to A5-A6 (or around a corner) applies both segments.
 */
export function advanceDrag(P, g, gx, gy, step, undoStep = null, beginDrag = null, canExtendTip = null) {
  if (!P || !g || g.blocked) return;
  if (!g.trail) g.trail = [];
  if (g.startHit && g.startHit.kind === 'face') return;

  const px = gx / S, py = gy / S;
  const maxX = P.cols - 1, maxY = P.rows - 1;
  if (px < -0.52 || py < -0.52 || px > maxX + 0.52 || py > maxY + 0.52) return;

  const edgeBetween = (a, b) => {
    for (let d = 0; d < 4; d++) {
      if (P.nb[a * 4 + d] === b) {
        const e = P.ed[a * 4 + d];
        return P.deadEdge && P.deadEdge[e] ? -1 : e;
      }
    }
    return -1;
  };

  const fireEdge = (a, b, edgeIdx = edgeBetween(a, b)) => {
    if (edgeIdx < 0) return false;
    const prevDragged = g.dragged;
    g.dragged = true;
    if (step(a, b, g.firstStep) === false) {
      g.dragged = prevDragged;
      return false;
    }
    g.firstStep = false;
    g.lastEdge = edgeIdx;
    g.curCell = b;
    g.trail.push({ a, b, edge: edgeIdx });
    return true;
  };

  const lastDir = () => {
    if (!g.trail.length) return null;
    const { a, b } = g.trail[g.trail.length - 1];
    return { dr: ((b / P.cols) | 0) - ((a / P.cols) | 0), dc: (b % P.cols) - (a % P.cols) };
  };

  const pickNeighborFrom = (from, dirHint, skipCell = -1) => {
    const cr = (from / P.cols) | 0, cc = from % P.cols;
    const rx = px - cc, ry = py - cr;
    let best = null, bestScore = -Infinity;
    for (let d = 0; d < 4; d++) {
      const nxt = P.nb[from * 4 + d];
      const eIdx = P.ed[from * 4 + d];
      if (nxt < 0 || nxt === skipCell || (P.deadEdge && P.deadEdge[eIdx])) continue;
      const dr = ((nxt / P.cols) | 0) - cr;
      const dc = (nxt % P.cols) - cc;
      if (dirHint && dr === -dirHint.dr && dc === -dirHint.dc) continue; // reverse is handled by backtrack
      const along = rx * dc + ry * dr;
      const perp = Math.abs(rx * (-dr) + ry * dc);
      const isStraight = !!(dirHint && dr === dirHint.dr && dc === dirHint.dc);
      const isTurn = !!(dirHint && !isStraight);
      const minT = isStraight ? DRAG_STRAIGHT_MIN : isTurn ? DRAG_TURN_MIN : DRAG_FIRST_MIN;
      const maxPerp = isStraight ? DRAG_STRAIGHT_TOL : isTurn ? DRAG_TURN_TOL : DRAG_FIRST_TOL;
      const ratio = isStraight ? 1.0 : isTurn ? 1.4 : 1.2;
      if (along >= minT - EPS && perp <= maxPerp + EPS && along > perp * ratio - EPS) {
        const score = along - perp;
        if (score > bestScore) {
          bestScore = score;
          best = { nxt, edge: P.ed[from * 4 + d] };
        }
      }
    }
    return best;
  };

  const nextWalkStep = (cur, to) => {
    const cr = (cur / P.cols) | 0, cc = cur % P.cols;
    const tr = (to / P.cols) | 0, tc = to % P.cols;
    const dr = tr - cr, dc = tc - cc;
    const dir = lastDir();
    const cands = [];
    if (dir && ((dir.dr && Math.sign(dr) === dir.dr) || (dir.dc && Math.sign(dc) === dir.dc))) {
      cands.push((cr + dir.dr) * P.cols + (cc + dir.dc));
    }
    if (Math.abs(dr) >= Math.abs(dc)) {
      if (dr !== 0) cands.push((cr + Math.sign(dr)) * P.cols + cc);
      if (dc !== 0) cands.push(cr * P.cols + (cc + Math.sign(dc)));
    } else {
      if (dc !== 0) cands.push(cr * P.cols + (cc + Math.sign(dc)));
      if (dr !== 0) cands.push((cr + Math.sign(dr)) * P.cols + cc);
    }
    for (const c of cands) {
      const e = edgeBetween(cur, c);
      if (e >= 0) return { nxt: c, ex: e };
    }
    return null;
  };

  const walkCells = (from, to) => {
    let cur = from, safety = 0;
    while (cur !== to && safety++ < 20) {
      const s = nextWalkStep(cur, to);
      if (!s || !fireEdge(cur, s.nxt, s.ex)) break;
      cur = s.nxt;
    }
  };

  // 1. Backtrack: pulling back along the most recently drawn segment undoes it
  let backSafety = 0;
  while (g.trail.length > 0 && backSafety++ < 20) {
    const top = g.trail[g.trail.length - 1];
    const ar = (top.a / P.cols) | 0, ac = top.a % P.cols;
    const br = (top.b / P.cols) | 0, bc = top.b % P.cols;
    const ux = bc - ac, uy = br - ar;
    const t = (px - ac) * ux + (py - ar) * uy;
    const perp = Math.abs((px - ac) * (-uy) + (py - ar) * ux);
    if (t <= DRAG_BACKTRACK_T + EPS && perp <= DRAG_BACKTRACK_TOL + EPS) {
      g.trail.pop();
      g.curCell = top.a;
      g.lastEdge = g.trail.length ? g.trail[g.trail.length - 1].edge : -1;
      if (!g.trail.length) g.firstStep = true;
      undoStep?.(top.a, top.b, top.edge);
    } else {
      break;
    }
  }

  // 2. Starting a drag directly on a grid track: commit the starting track once the pointer advances past either endpoint
  if (!g.dragged && g.startHit && g.startHit.kind === 'edge') {
    const [sa, sb] = edgeCells(P, g.startHit.edge);
    const dirAB = { dr: ((sb / P.cols) | 0) - ((sa / P.cols) | 0), dc: (sb % P.cols) - (sa % P.cols) };
    const dirBA = { dr: -dirAB.dr, dc: -dirAB.dc };
    const hitB = pickNeighborFrom(sb, dirAB, sa);
    const hitA = pickNeighborFrom(sa, dirBA, sb);
    if (hitB) {
      beginDrag?.();
      g.dragged = true;
      if (canExtendTip?.(g.startHit.edge, sb, hitB.edge)) {
        g.curCell = sb;
        fireEdge(sb, hitB.nxt, hitB.edge);
      } else if (fireEdge(sa, sb, g.startHit.edge)) {
        fireEdge(sb, hitB.nxt, hitB.edge);
      } else {
        g.blocked = true;
        return;
      }
    } else if (hitA) {
      beginDrag?.();
      g.dragged = true;
      if (canExtendTip?.(g.startHit.edge, sa, hitA.edge)) {
        g.curCell = sa;
        fireEdge(sa, hitA.nxt, hitA.edge);
      } else if (fireEdge(sb, sa, g.startHit.edge)) {
        fireEdge(sa, hitA.nxt, hitA.edge);
      } else {
        g.blocked = true;
        return;
      }
    } else {
      // Check fast swipe straight to a vertex beyond sa or sb
      const nc = Math.max(0, Math.min(P.cols - 1, Math.round(px)));
      const nr = Math.max(0, Math.min(P.rows - 1, Math.round(py)));
      const v = nr * P.cols + nc;
      if ((!P.hasVoids || !P.isVoid[v]) && v !== sa && v !== sb && Math.hypot(px - nc, py - nr) <= DRAG_VERTEX_RAD + EPS) {
        beginDrag?.();
        g.dragged = true;
        const from = cellDist(P, sa, v) < cellDist(P, sb, v) ? sa : sb;
        const other = from === sa ? sb : sa;
        const firstStep = nextWalkStep(from, v);
        if (firstStep && canExtendTip?.(g.startHit.edge, from, firstStep.ex)) {
          g.curCell = from;
          walkCells(from, v);
        } else if (fireEdge(other, from, g.startHit.edge)) {
          walkCells(from, v);
        } else {
          g.blocked = true;
        }
      }
      return;
    }
  }

  // 3. Step along immediate neighbors using direction-aware hysteresis
  let safety = 0;
  while (safety++ < 20) {
    const pick = pickNeighborFrom(g.curCell, lastDir());
    if (!pick || !fireEdge(g.curCell, pick.nxt, pick.edge)) break;
  }

  // 4. Fast-swipe fallback: only snap if pointer landed squarely on a distant vertex or tight non-adjacent track
  const nc = Math.max(0, Math.min(P.cols - 1, Math.round(px)));
  const nr = Math.max(0, Math.min(P.rows - 1, Math.round(py)));
  const v = nr * P.cols + nc;
  const prevBack = g.trail.length ? g.trail[g.trail.length - 1].a : -1;
  if ((!P.hasVoids || !P.isVoid[v]) && v !== g.curCell && v !== prevBack && Math.hypot(px - nc, py - nr) <= DRAG_VERTEX_RAD + EPS) {
    // Don't let vertex snap bypass 90° turn hysteresis for an immediate neighbor unless very close to that vertex
    walkCells(g.curCell, v);
    return;
  }

  // Tight track fallback for fast corner swipes (strictly away from intersections, ignoring face centers)
  let farEdge = -1, farDist = DRAG_TURN_TOL;
  const fc = Math.floor(px);
  if (fc >= 0 && fc + 1 < P.cols) {
    const t = px - fc, dist = Math.abs(py - nr);
    const cand = 2 * (nr * P.cols + fc);
    if (P.edgeA[cand] >= 0 && !(P.deadEdge && P.deadEdge[cand]) && t >= DRAG_TURN_MIN - EPS && t <= 1 - DRAG_TURN_MIN + EPS && dist <= farDist + EPS) {
      farDist = dist;
      farEdge = cand;
    }
  }
  const fr = Math.floor(py);
  if (fr >= 0 && fr + 1 < P.rows) {
    const t = py - fr, dist = Math.abs(px - nc);
    const cand = 2 * (fr * P.cols + nc) + 1;
    if (P.edgeA[cand] >= 0 && !(P.deadEdge && P.deadEdge[cand]) && t >= DRAG_TURN_MIN - EPS && t <= 1 - DRAG_TURN_MIN + EPS && dist <= farDist + EPS) {
      farDist = dist;
      farEdge = cand;
    }
  }
  if (farEdge >= 0 && farEdge !== g.lastEdge) {
    const [a, b] = edgeCells(P, farEdge);
    if (a !== g.curCell && b !== g.curCell) {
      const near = cellDist(P, g.curCell, a) <= cellDist(P, g.curCell, b) ? a : b;
      const far = near === a ? b : a;
      walkCells(g.curCell, near);
      if (g.curCell === near) fireEdge(near, far, farEdge);
    }
  }
}

/**
 * Pure face-painting drag stepper for dual squares.
 * Interpolates from (g.lastGx, g.lastGy) to (gx, gy) so fast swipes never skip intermediate squares,
 * and invokes `onFace(faceIdx)` at most once per square per drag.
 */
export function advanceFaceDrag(P, g, gx, gy, onFace) {
  if (!P || !g || g.startHit.kind !== 'face') return;
  const frMax = P.rows - 1, fcMax = P.cols - 1;
  if (frMax <= 0 || fcMax <= 0) return;

  const prevX = g.lastGx ?? gx;
  const prevY = g.lastGy ?? gy;
  const dist = Math.hypot(gx - prevX, gy - prevY);
  const steps = Math.max(1, Math.ceil(dist / (S * 0.25)));

  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    const x = prevX + (gx - prevX) * t;
    const y = prevY + (gy - prevY) * t;
    const fc = Math.floor(x / S);
    const fr = Math.floor(y / S);
    if (fc < 0 || fc >= fcMax || fr < 0 || fr >= frMax) continue;
    const rawF = fr * fcMax + fc;
    if (P.hasVoids && P.faceExterior[rawF]) continue;
    const f = P.faceRep ? P.faceRep[rawF] : rawF;
    const isHole = P.hasVoids && P.faceHoleId[rawF] >= 0;
    if (!isHole) {
      const fx = x / S - fc;
      const fy = y / S - fr;
      const sameRep = (r2, c2) => r2 >= 0 && r2 < frMax && c2 >= 0 && c2 < fcMax
        && (P.faceRep ? P.faceRep[r2 * fcMax + c2] : r2 * fcMax + c2) === f;
      if ((fx < FACE_DRAG_INSET && !sameRep(fr, fc - 1))
        || (fx > 1 - FACE_DRAG_INSET && !sameRep(fr, fc + 1))
        || (fy < FACE_DRAG_INSET && !sameRep(fr - 1, fc))
        || (fy > 1 - FACE_DRAG_INSET && !sameRep(fr + 1, fc))) continue;
    }
    if (f >= 0 && !g.paintedFaces.has(f)) {
      g.paintedFaces.add(f);
      g.dragged = true;
      onFace(f);
    }
  }
  g.lastGx = gx;
  g.lastGy = gy;
}
