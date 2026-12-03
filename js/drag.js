// Pure pointer drag-gesture state machines for edge-drawing and face-shading (no DOM).
import { edgeCells } from './logic.js';
import { CELL_SIZE, findFaceAt, pointInFace } from './board_geom.js';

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

const vxOf = (P, i) => (P.vx ? P.vx[i] : (i % P.cols));
const vyOf = (P, i) => (P.vy ? P.vy[i] : ((i / P.cols) | 0));
const cellDist = (P, a, b) => Math.hypot(vxOf(P, a) - vxOf(P, b), vyOf(P, a) - vyOf(P, b));

function nearestVertex(P, px, py) {
  if (!P.grid || P.grid === 'square') {
    const nc = Math.max(0, Math.min(P.cols - 1, Math.round(px)));
    const nr = Math.max(0, Math.min(P.rows - 1, Math.round(py)));
    return nr * P.cols + nc;
  }
  let best = 0, bestD2 = Infinity;
  for (let i = 0; i < P.N; i++) {
    const dx = px - P.vx[i], dy = py - P.vy[i];
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) { bestD2 = d2; best = i; }
  }
  return best;
}

/**
 * Pure drag-gesture progression helper using raw lattice coordinates (gx, gy).
 * Features:
 *   1. Tighter mid-drag edge targets than tap targets, ignoring dual square centers mid-drag.
 *   2. Straight-line hysteresis (deeper travel + narrower band required for 90° turns than continuing straight).
 *   3. Drag-to-backtrack: pulling back along the most recently drawn segment undoes it cleanly.
 *   4. Edge-to-edge swipes: pressing on A4-A5 and dragging to A5-A6 (or around a corner) applies both segments.
 */
export function advanceDrag(P, g, gx, gy, step, undoStep = null, beginDrag = null) {
  if (!P || !g) return;
  if (!g.trail) g.trail = [];
  if (g.startHit && g.startHit.kind === 'face') return;

  const deg = P.deg || 4;
  const px = gx / S, py = gy / S;
  const maxX = P.bounds ? P.bounds.w : P.cols - 1, maxY = P.bounds ? P.bounds.h : P.rows - 1;
  if (px < -0.52 || py < -0.52 || px > maxX + 0.52 || py > maxY + 0.52) return;

  const edgeBetween = (a, b) => {
    const aBase = a * deg;
    for (let d = 0; d < deg; d++) if (P.nb[aBase + d] === b) return P.ed[aBase + d];
    return -1;
  };

  const fireEdge = (a, b, edgeIdx = edgeBetween(a, b)) => {
    if (edgeIdx < 0) return;
    g.dragged = true;
    step(a, b, g.firstStep);
    g.firstStep = false;
    g.lastEdge = edgeIdx;
    g.curCell = b;
    g.trail.push({ a, b, edge: edgeIdx });
  };

  const lastDir = () => {
    if (!g.trail.length) return null;
    const { a, b } = g.trail[g.trail.length - 1];
    const dx = vxOf(P, b) - vxOf(P, a), dy = vyOf(P, b) - vyOf(P, a);
    const len = Math.hypot(dx, dy) || 1;
    return { dx: dx / len, dy: dy / len };
  };

  const pickNeighborFrom = (from, dirHint, skipCell = -1) => {
    const fx = vxOf(P, from), fy = vyOf(P, from);
    const rx = px - fx, ry = py - fy;
    let best = null, bestScore = -Infinity;
    const fBase = from * deg;
    for (let d = 0; d < deg; d++) {
      const nxt = P.nb[fBase + d];
      if (nxt < 0 || nxt === skipCell) continue;
      const rawDx = vxOf(P, nxt) - fx, rawDy = vyOf(P, nxt) - fy;
      const len = Math.hypot(rawDx, rawDy) || 1;
      const dx = rawDx / len, dy = rawDy / len;
      const dot = dirHint ? dx * dirHint.dx + dy * dirHint.dy : 0;
      if (dirHint && dot < -0.95) continue; // reverse is handled by backtrack
      const along = rx * dx + ry * dy;
      const perp = Math.abs(rx * (-dy) + ry * dx);
      const isStraight = !!(dirHint && dot > 0.95);
      const isTurn = !!(dirHint && !isStraight);
      const minT = isStraight ? DRAG_STRAIGHT_MIN : isTurn ? DRAG_TURN_MIN : DRAG_FIRST_MIN;
      const maxPerp = isStraight ? DRAG_STRAIGHT_TOL : isTurn ? DRAG_TURN_TOL : DRAG_FIRST_TOL;
      const ratio = isStraight ? 1.0 : isTurn ? 1.4 : 1.2;
      if (along >= minT - EPS && perp <= maxPerp + EPS && along > perp * ratio - EPS) {
        const score = along - perp;
        if (score > bestScore) {
          bestScore = score;
          best = { nxt, edge: P.ed[fBase + d] };
        }
      }
    }
    return best;
  };

  const walkCells = (from, to) => {
    let cur = from, safety = 0;
    const tx = vxOf(P, to), ty = vyOf(P, to);
    while (cur !== to && safety++ < 20) {
      const dir = lastDir();
      const cBase = cur * deg;
      let nxt = -1, ex = -1, bestCost = Infinity;
      for (let d = 0; d < deg; d++) {
        const cand = P.nb[cBase + d];
        const e = P.ed[cBase + d];
        if (cand < 0 || e < 0) continue;
        let cost = Math.hypot(vxOf(P, cand) - tx, vyOf(P, cand) - ty);
        if (dir) {
          const dx = vxOf(P, cand) - vxOf(P, cur), dy = vyOf(P, cand) - vyOf(P, cur);
          const len = Math.hypot(dx, dy) || 1;
          cost -= ((dx / len) * dir.dx + (dy / len) * dir.dy) * 0.05;
        }
        if (cost < bestCost) { bestCost = cost; nxt = cand; ex = e; }
      }
      if (nxt < 0) break;
      fireEdge(cur, nxt, ex);
      cur = nxt;
    }
  };

  // 1. Backtrack: pulling back along the most recently drawn segment undoes it
  let backSafety = 0;
  while (g.trail.length > 0 && backSafety++ < 20) {
    const top = g.trail[g.trail.length - 1];
    const ax = vxOf(P, top.a), ay = vyOf(P, top.a);
    const bx = vxOf(P, top.b), by = vyOf(P, top.b);
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    const t = (px - ax) * ux + (py - ay) * uy;
    const perp = Math.abs((px - ax) * (-uy) + (py - ay) * ux);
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
    const dx = vxOf(P, sb) - vxOf(P, sa), dy = vyOf(P, sb) - vyOf(P, sa);
    const len = Math.hypot(dx, dy) || 1;
    const dirAB = { dx: dx / len, dy: dy / len };
    const dirBA = { dx: -dirAB.dx, dy: -dirAB.dy };
    const hitB = pickNeighborFrom(sb, dirAB, sa);
    const hitA = pickNeighborFrom(sa, dirBA, sb);
    if (hitB) {
      beginDrag?.();
      fireEdge(sa, sb, g.startHit.edge);
      fireEdge(sb, hitB.nxt, hitB.edge);
    } else if (hitA) {
      beginDrag?.();
      fireEdge(sb, sa, g.startHit.edge);
      fireEdge(sa, hitA.nxt, hitA.edge);
    } else {
      // Check fast swipe straight to a vertex beyond sa or sb
      const v = nearestVertex(P, px, py);
      if ((!P.hasVoids || !P.isVoid[v]) && v !== sa && v !== sb && Math.hypot(px - vxOf(P, v), py - vyOf(P, v)) <= DRAG_VERTEX_RAD + EPS) {
        beginDrag?.();
        if (cellDist(P, sa, v) < cellDist(P, sb, v)) {
          fireEdge(sb, sa, g.startHit.edge);
          walkCells(sa, v);
        } else {
          fireEdge(sa, sb, g.startHit.edge);
          walkCells(sb, v);
        }
      }
      return;
    }
  }

  // 3. Step along immediate neighbors using direction-aware hysteresis
  let safety = 0;
  while (safety++ < 20) {
    const pick = pickNeighborFrom(g.curCell, lastDir());
    if (!pick) break;
    fireEdge(g.curCell, pick.nxt, pick.edge);
  }

  // 4. Fast-swipe fallback: only snap if pointer landed squarely on a distant vertex or tight non-adjacent track
  const v = nearestVertex(P, px, py);
  const prevBack = g.trail.length ? g.trail[g.trail.length - 1].a : -1;
  if ((!P.hasVoids || !P.isVoid[v]) && v !== g.curCell && v !== prevBack && Math.hypot(px - vxOf(P, v), py - vyOf(P, v)) <= DRAG_VERTEX_RAD + EPS) {
    // Don't let vertex snap bypass 90° turn hysteresis for an immediate neighbor unless very close to that vertex
    walkCells(g.curCell, v);
    return;
  }

  // Tight track fallback for fast corner swipes (strictly away from intersections, ignoring face centers)
  let farEdge = -1, farDist = DRAG_TURN_TOL;
  if (!P.grid || P.grid === 'square') {
    const nc = v % P.cols, nr = (v / P.cols) | 0;
    const fc = Math.floor(px);
    if (fc >= 0 && fc + 1 < P.cols) {
      const t = px - fc, dist = Math.abs(py - nr);
      const cand = 2 * (nr * P.cols + fc);
      if (P.edgeA[cand] >= 0 && t >= DRAG_TURN_MIN - EPS && t <= 1 - DRAG_TURN_MIN + EPS && dist <= farDist + EPS) {
        farDist = dist;
        farEdge = cand;
      }
    }
    const fr = Math.floor(py);
    if (fr >= 0 && fr + 1 < P.rows) {
      const t = py - fr, dist = Math.abs(px - nc);
      const cand = 2 * (fr * P.cols + nc) + 1;
      if (P.edgeA[cand] >= 0 && t >= DRAG_TURN_MIN - EPS && t <= 1 - DRAG_TURN_MIN + EPS && dist <= farDist + EPS) {
        farDist = dist;
        farEdge = cand;
      }
    }
  } else {
    for (let x = 0; x < P.numEdges; x++) {
      const a = P.edgeA[x];
      if (a < 0) continue;
      const b = P.edgeB[x];
      const ax = P.vx[a], ay = P.vy[a], ux = P.vx[b] - ax, uy = P.vy[b] - ay;
      const len2 = ux * ux + uy * uy;
      if (len2 < 1e-9) continue;
      const t = ((px - ax) * ux + (py - ay) * uy) / len2;
      if (t < DRAG_TURN_MIN - EPS || t > 1 - DRAG_TURN_MIN + EPS) continue;
      const dist = Math.hypot(px - (ax + t * ux), py - (ay + t * uy));
      if (dist <= farDist + EPS) { farDist = dist; farEdge = x; }
    }
  }
  if (farEdge >= 0 && farEdge !== g.lastEdge) {
    const [a, b] = edgeCells(P, farEdge);
    if (a !== g.curCell && b !== g.curCell) {
      const near = cellDist(P, g.curCell, a) <= cellDist(P, g.curCell, b) ? a : b;
      const far = near === a ? b : a;
      walkCells(g.curCell, near);
      fireEdge(near, far, farEdge);
    }
  }
}

/**
 * Pure face-painting drag stepper for dual faces.
 * Interpolates from (g.lastGx, g.lastGy) to (gx, gy) so fast swipes never skip intermediate faces,
 * and invokes `onFace(faceIdx)` at most once per face per drag.
 */
export function advanceFaceDrag(P, g, gx, gy, onFace) {
  if (!P || !g || g.startHit.kind !== 'face') return;
  const isSquare = !P.grid || P.grid === 'square';
  const frMax = P.rows - 1, fcMax = P.cols - 1;
  if (isSquare && (frMax <= 0 || fcMax <= 0)) return;
  if (!isSquare && !P.numFaces) return;

  const prevX = g.lastGx ?? gx;
  const prevY = g.lastGy ?? gy;
  const dist = Math.hypot(gx - prevX, gy - prevY);
  const steps = Math.max(1, Math.ceil(dist / (S * 0.25)));

  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    const x = prevX + (gx - prevX) * t;
    const y = prevY + (gy - prevY) * t;
    let rawF = -1;
    if (isSquare) {
      const fc = Math.floor(x / S);
      const fr = Math.floor(y / S);
      if (fc < 0 || fc >= fcMax || fr < 0 || fr >= frMax) continue;
      rawF = fr * fcMax + fc;
      if (P.hasVoids && P.faceExterior[rawF]) continue;
      const isHole = P.hasVoids && P.faceHoleId[rawF] >= 0;
      if (!isHole) {
        const fx = x / S - fc;
        const fy = y / S - fr;
        if (fx < FACE_DRAG_INSET || fx > 1 - FACE_DRAG_INSET || fy < FACE_DRAG_INSET || fy > 1 - FACE_DRAG_INSET) continue;
      }
    } else {
      rawF = findFaceAt(P, x / S, y / S, 0);
      if (rawF < 0 || (P.hasVoids && P.faceExterior[rawF])) continue;
      const isHole = P.hasVoids && P.faceHoleId[rawF] >= 0;
      if (!isHole && !pointInFace(P, rawF, x / S, y / S, FACE_DRAG_INSET * 2)) continue;
    }
    const f = P.hasVoids ? P.faceRep[rawF] : rawF;
    if (f >= 0 && !g.paintedFaces.has(f)) {
      g.paintedFaces.add(f);
      g.dragged = true;
      onFace(f);
    }
  }
  g.lastGx = gx;
  g.lastGy = gy;
}
