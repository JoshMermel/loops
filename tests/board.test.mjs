import test from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../js/logic.js';
import { Board, hitTestCoords, advanceDrag, advanceFaceDrag, tilesOutlinePath, CELL_SIZE, LABEL } from '../js/board.js';
import { clueStates, slitherStates, earlyLoopEdges, trappedFullCells, castleStates, corralStates, vslitherStates, waterwalkStates } from '../js/clues.js';
import { blockSlitherStates } from '../js/variants/blockslither.js';
import { analyseBoard, emptyMarks } from '../js/session.js';
import { otherEnd, loopOrder } from '../js/lineends.js';
import { makeColorKeeper, assignPathColors } from '../js/pathcolors.js';

const S = CELL_SIZE;

test('hitTestCoords distinguishes lattice tracks from intersection centers and handles bounds', () => {
  const P = compile({ name: 't', rows: 4, cols: 4, clues: [] });

  // Directly on intersection (1, 1) -> cell 5 (not an edge)
  const hNode = hitTestCoords(P, 1 * S, 1 * S);
  assert.deepEqual(hNode, { kind: 'cell', cell: 5, edge: -1 });

  // Midpoint of horizontal track (1, 1)-(1, 2) -> edge 2*5 = 10
  const hHoriz = hitTestCoords(P, 1.5 * S, 1.05 * S);
  assert.equal(hHoriz.kind, 'edge');
  assert.equal(hHoriz.edge, 10);

  // Midpoint of vertical track (1, 1)-(2, 1) -> edge 2*5 + 1 = 11
  const hVert = hitTestCoords(P, 0.96 * S, 1.5 * S);
  assert.equal(hVert.kind, 'edge');
  assert.equal(hVert.edge, 11);

  // Outer perimeter track (0, 0)-(0, 1) IS a playable edge -> edge 0
  const hPerim = hitTestCoords(P, 0.5 * S, 0.04 * S);
  assert.equal(hPerim.kind, 'edge');
  assert.equal(hPerim.edge, 0);

  // Center of an empty dual square (1.5, 1.5) hits dual face (1, 1) -> index 1*(4-1)+1 = 4
  const hSquareMid = hitTestCoords(P, 1.5 * S, 1.5 * S);
  assert.equal(hSquareMid.kind, 'face');
  assert.equal(hSquareMid.face, 4);
  assert.equal(hSquareMid.edge, -1);

  // Close to an intersection crossroad (1.08, 1.08) stays a neutral vertex pivot, never hits a face or stray edge
  const hNearVertex = hitTestCoords(P, 1.08 * S, 1.08 * S);
  assert.equal(hNearVertex.kind, 'cell');
  assert.equal(hNearVertex.cell, 5);

  // Off-center along a track (1.18, 1.02) now cleanly hits the track thanks to the tighter vertex dead zone
  const hNearStart = hitTestCoords(P, 1.18 * S, 1.02 * S);
  assert.equal(hNearStart.kind, 'edge');
  assert.equal(hNearStart.edge, 10);

  // Outer-left/top dual square (0.5, 0.5) -> face 0; bottom-right dual square (2.5, 2.5) -> face 8
  assert.equal(hitTestCoords(P, 0.5 * S, 0.5 * S).face, 0);
  assert.equal(hitTestCoords(P, 2.5 * S, 2.5 * S).face, 8);

  // Touch mode widens edge hit targets (0.34 vs 0.26) while keeping the square center tappable
  assert.equal(hitTestCoords(P, 1.5 * S, 1.30 * S).kind, 'face');
  const hTouchEdge = hitTestCoords(P, 1.5 * S, 1.30 * S, { touch: true });
  assert.equal(hTouchEdge.kind, 'edge');
  assert.equal(hTouchEdge.edge, 10);
  assert.equal(hitTestCoords(P, 1.5 * S, 1.5 * S, { touch: true }).kind, 'face');

  // Outside board -> null
  assert.equal(hitTestCoords(P, -0.6 * S, 0), null);
  assert.equal(hitTestCoords(P, 3.6 * S, 0), null);
});

test('clueStates marks broken (bad) circles and leaves valid/satisfied circles unmarked', () => {
  const P = compile({
    name: 'cs', rows: 4, cols: 4,
    clues: [{ r: 1, c: 1, t: 'W' }, { r: 0, c: 3, t: 'B' }],
  });
  const m = { edges: new Uint8Array(P.numEdges) };
  assert.deepEqual(clueStates(P, m), ['', '']);

  // White circle (1,1) going straight horizontally (1,0)-(1,1)-(1,2) and turning down at (1,2)-(2,2) -> unmarked ('')
  m.edges[P.ed[(1 * 4 + 1) * 4 + 3]] = 1;
  m.edges[P.ed[(1 * 4 + 1) * 4 + 1]] = 1;
  m.edges[P.ed[(1 * 4 + 2) * 4 + 2]] = 1;
  assert.equal(clueStates(P, m)[0], '');

  // If white circle instead turns at (1,1) -> bad
  const mBadW = { edges: new Uint8Array(P.numEdges) };
  mBadW.edges[P.ed[(1 * 4 + 1) * 4 + 0]] = 1;
  mBadW.edges[P.ed[(1 * 4 + 1) * 4 + 1]] = 1;
  assert.equal(clueStates(P, mBadW)[0], 'bad');

  // Black circle at (0,3) extending 2 left and 2 down -> unmarked ('')
  m.edges[P.ed[3 * 4 + 3]] = 1;
  m.edges[P.ed2[3 * 4 + 3]] = 1;
  m.edges[P.ed[3 * 4 + 2]] = 1;
  m.edges[P.ed2[3 * 4 + 2]] = 1;
  assert.equal(clueStates(P, m)[1], '');

  // Cross out straight continuation of black circle's leg -> bad
  m.edges[P.ed2[3 * 4 + 2]] = 2;
  assert.equal(clueStates(P, m)[1], 'bad');

  // Single segment into a border white circle facing off-board opposite edge -> bad immediately
  const P2 = compile({ name: 'cs_bw', rows: 4, cols: 4, clues: [{ r: 0, c: 1, t: 'W' }] });
  const mBW = { edges: new Uint8Array(P2.numEdges) };
  mBW.edges[P2.ed[(0 * 4 + 1) * 4 + 2]] = 1; // down from top-border white circle
  assert.equal(clueStates(P2, mBW)[0], 'bad');

  // Gray circle error highlight rules:
  // - Labeled gray uses the chosen label's rule
  // - Unlabeled gray is bad ONLY when incompatible with BOTH white and black
  const Pg = compile({ name: 'cs_g', rows: 5, cols: 5, clues: [{ r: 2, c: 2, t: 'G' }] });
  const mid = 2 * 5 + 2;
  const mg = { edges: new Uint8Array(Pg.numEdges), grays: new Uint8Array(1) };
  assert.equal(clueStates(Pg, mg)[0], '');
  // Turn at (2,2) with no extensions crossed out: unlabeled -> OK (compatible with black)
  mg.edges[Pg.ed[mid * 4 + 0]] = 1;
  mg.edges[Pg.ed[mid * 4 + 1]] = 1;
  assert.equal(clueStates(Pg, mg)[0], '');
  // Label it White -> bad (turn disagrees with White label)
  mg.grays[0] = 1;
  assert.equal(clueStates(Pg, mg)[0], 'bad');
  // Label it Black -> OK
  mg.grays[0] = 2;
  assert.equal(clueStates(Pg, mg)[0], '');
  // Unlabel it, then cross out straight extension of leg up -> incompatible with BOTH white (turns) and black (short leg) -> bad!
  mg.grays[0] = 0;
  mg.edges[Pg.ed2[mid * 4 + 0]] = 2;
  assert.equal(clueStates(Pg, mg)[0], 'bad');
});

test('earlyLoopEdges flags closed loops that miss clues or leave other segments, and ignores open paths or full single loops', () => {
  const P = compile({
    name: 'el', rows: 4, cols: 4,
    clues: [{ r: 0, c: 0, t: 'B' }, { r: 3, c: 3, t: 'B' }],
  });
  const edge = (r1, c1, r2, c2) => {
    const a = r1 * 4 + c1, b = r2 * 4 + c2;
    for (let d = 0; d < 4; d++) if (P.nb[a * 4 + d] === b) return P.ed[a * 4 + d];
    return -1;
  };
  const m = { edges: new Uint8Array(P.numEdges) };

  // Open 3-edge path around (0,0)-(0,1)-(1,1)-(1,0): not closed -> no early loop
  const sq = [edge(0, 0, 0, 1), edge(0, 1, 1, 1), edge(1, 1, 1, 0), edge(1, 0, 0, 0)];
  m.edges[sq[0]] = 1; m.edges[sq[1]] = 1; m.edges[sq[2]] = 1;
  assert.equal(earlyLoopEdges(P, m).size, 0);

  // Close the 2x2 box while clue (3,3) is unvisited -> all 4 edges flagged
  m.edges[sq[3]] = 1;
  const bad1 = earlyLoopEdges(P, m);
  assert.equal(bad1.size, 4);
  for (const x of sq) assert.equal(bad1.has(x), true);

  // Add an open segment elsewhere -> only the closed box is flagged, not the open segment
  const stray = edge(3, 2, 3, 3);
  m.edges[stray] = 1;
  const bad2 = earlyLoopEdges(P, m);
  assert.equal(bad2.size, 4);
  assert.equal(bad2.has(stray), false);

  // Full outer border loop visiting BOTH clues with no other segments -> NOT flagged
  const full = { edges: new Uint8Array(P.numEdges) };
  for (let c = 0; c < 3; c++) { full.edges[edge(0, c, 0, c + 1)] = 1; full.edges[edge(3, c, 3, c + 1)] = 1; }
  for (let r = 0; r < 3; r++) { full.edges[edge(r, 0, r + 1, 0)] = 1; full.edges[edge(r, 3, r + 1, 3)] = 1; }
  assert.equal(earlyLoopEdges(P, full).size, 0);

  // Adding a stray segment inside that full loop makes it an early/extra loop -> full loop edges flagged
  full.edges[edge(1, 1, 1, 2)] = 1;
  assert.equal(earlyLoopEdges(P, full).size, 12);

  // Full-board zero-circle puzzle: a 2x2 closed sub-loop misses intersections -> flagged as early loop!
  const Pfb = compile({ name: 'fb_el', rows: 4, cols: 4, clues: [], fullBoard: true });
  const mfb = { edges: new Uint8Array(Pfb.numEdges) };
  for (const x of [Pfb.ed[0 * 4 + 1], Pfb.ed[1 * 4 + 2], Pfb.ed[5 * 4 + 3], Pfb.ed[4 * 4 + 0]]) mfb.edges[x] = 1;
  assert.equal(earlyLoopEdges(Pfb, mfb).size, 4, 'sub-loop on fullBoard must be flagged even with 0 circles');

  // trappedFullCells flags an empty intersection with < 2 exits left on a fullBoard puzzle
  const mTrap = { edges: new Uint8Array(Pfb.numEdges) };
  mTrap.edges[Pfb.ed[0 * 4 + 1]] = 2; // corner (0,0) now has only 1 exit left!
  assert.deepEqual([...trappedFullCells(Pfb, mTrap)], [0]);

  // Pure Slitherlink: slitherStates flags over-count / under-available faces, and earlyLoopEdges flags unsatisfied loops
  const Psl = compile({
    name: 'sl_ui', rows: 4, cols: 4, clues: [],
    slither: [{ r: 0, c: 0, n: 0 }, { r: 1, c: 1, n: 3 }, { r: 2, c: 2, n: 2 }],
  });
  const msl = { edges: new Uint8Array(Psl.numEdges) };
  assert.deepEqual(slitherStates(Psl, msl), ['', '', '']);
  // Put 1 segment on the 0 face -> bad; cross out 2 edges on the 3 face -> bad (avail 2 < 3)
  msl.edges[Psl.faceEdges[0 * 4 + 0]] = 1;
  msl.edges[Psl.faceEdges[(1 * 3 + 1) * 4 + 0]] = 2;
  msl.edges[Psl.faceEdges[(1 * 3 + 1) * 4 + 1]] = 2;
  assert.deepEqual(slitherStates(Psl, msl), ['bad', 'bad', '']);

  // Closed 1x1 box around face (2,2) leaves face (1,1)=3 unsatisfied -> flagged as early loop
  const mslLoop = { edges: new Uint8Array(Psl.numEdges) };
  for (let d = 0; d < 4; d++) mslLoop.edges[Psl.faceEdges[(2 * 3 + 2) * 4 + d]] = 1;
  assert.equal(earlyLoopEdges(Psl, mslLoop).size, 4);
  // A pure Slitherlink loop that satisfies ALL faces is NOT flagged
  const PslOk = compile({ name: 'sl_ok', rows: 3, cols: 3, clues: [], slither: [{ r: 0, c: 0, n: 2 }, { r: 1, c: 1, n: 2 }] });
  const mslOk = { edges: new Uint8Array(PslOk.numEdges) };
  for (const x of [PslOk.ed[0 * 4 + 1], PslOk.ed[1 * 4 + 1], PslOk.ed[2 * 4 + 2], PslOk.ed[5 * 4 + 2], PslOk.ed[7 * 4 + 1], PslOk.ed[6 * 4 + 1], PslOk.ed[3 * 4 + 2], PslOk.ed[0 * 4 + 2]]) mslOk.edges[x] = 1;
  assert.equal(earlyLoopEdges(PslOk, mslOk).size, 0);
});

test('advanceDrag includes the starting segment when dragging from A4-A5 to A5-A6 (upper or lower half) or around corners', () => {
  const P = compile({ name: 'drag', rows: 8, cols: 8, clues: [] });
  const cell = (r, c) => r * 8 + c;
  const edgeBetween = (a, b) => {
    for (let d = 0; d < 4; d++) if (P.nb[a * 4 + d] === b) return P.ed[a * 4 + d];
    return -1;
  };
  const runDrag = (coords) => {
    const startHit = hitTestCoords(P, coords[0][0] * S, coords[0][1] * S);
    const g = { startHit, curCell: startHit.cell, dragged: false, firstStep: true, lastEdge: -1, trail: [] };
    const steps = [];
    let begins = 0;
    for (let i = 1; i < coords.length; i++) {
      advanceDrag(
        P, g, coords[i][0] * S, coords[i][1] * S,
        (a, b, first) => steps.push({ e: edgeBetween(a, b), first }),
        () => steps.pop(),
        () => { begins++; },
      );
    }
    return { g, steps, begins };
  };

  const eA4A5 = edgeBetween(cell(3, 0), cell(4, 0));
  const eA5A6 = edgeBetween(cell(4, 0), cell(5, 0));
  const eA5B5 = edgeBetween(cell(4, 0), cell(4, 1));

  // Click lower half of A4-A5 (y=3.6), drag to A5-A6 (y=4.4) -> beginDrag fires once, BOTH A4-A5 and A5-A6 applied
  const r1 = runDrag([[0, 3.6], [0, 4.0], [0, 4.4]]);
  assert.equal(r1.begins, 1);
  assert.deepEqual(r1.steps, [{ e: eA4A5, first: true }, { e: eA5A6, first: false }]);

  // Click upper half of A4-A5 (y=3.4), drag to A5-A6 (y=4.4) -> BOTH A4-A5 and A5-A6 applied
  const r2 = runDrag([[0, 3.4], [0, 4.0], [0, 4.4]]);
  assert.deepEqual(r2.steps, [{ e: eA4A5, first: true }, { e: eA5A6, first: false }]);

  // Fast swipe from lower half of A4-A5 (y=3.6) straight to A6 (y=5.0) -> BOTH A4-A5 and A5-A6 applied
  const r3 = runDrag([[0, 3.6], [0, 5.0]]);
  assert.deepEqual(r3.steps, [{ e: eA4A5, first: true }, { e: eA5A6, first: false }]);

  // Multi-cell fast swipe from A4-A5 (y=3.6) straight to A8 (y=7.0) walks all 4 cells instead of stopping after 1
  const eA6A7 = edgeBetween(cell(5, 0), cell(6, 0));
  const eA7A8 = edgeBetween(cell(6, 0), cell(7, 0));
  const r3Far = runDrag([[0, 3.6], [0, 7.0]]);
  assert.deepEqual(r3Far.steps.map((s) => s.e), [eA4A5, eA5A6, eA6A7, eA7A8]);
  assert.equal(r3Far.g.curCell, cell(7, 0));

  // Fast swipe upward from A4-A5 (y=3.6) to A2 (y=1.0) starts from the closer upper end A4, not A5
  const eA3A4 = edgeBetween(cell(2, 0), cell(3, 0));
  const eA2A3 = edgeBetween(cell(1, 0), cell(2, 0));
  const r3Up = runDrag([[0, 3.6], [0, 1.0]]);
  assert.deepEqual(r3Up.steps.map((s) => s.e), [eA4A5, eA3A4, eA2A3]);
  assert.equal(r3Up.g.curCell, cell(1, 0));

  // Vertex-to-distant-vertex fast swipe walks all 4 segments in one event
  const rVertFast = runDrag([[0, 0], [4.0, 0]]);
  assert.deepEqual(rVertFast.steps.map((s) => s.e), [
    edgeBetween(cell(0, 0), cell(0, 1)),
    edgeBetween(cell(0, 1), cell(0, 2)),
    edgeBetween(cell(0, 2), cell(0, 3)),
    edgeBetween(cell(0, 3), cell(0, 4)),
  ]);
  assert.equal(rVertFast.g.curCell, cell(0, 4));

  // Diagonal single-jump fast swipe bypasses straight-neighbor hysteresis and exercises walkCells multi-step
  const rDiagFast = runDrag([[0, 0], [2.0, 2.0]]);
  assert.equal(rDiagFast.steps.length, 4, 'diagonal fast swipe must walk all 4 steps, not stop after 1');
  assert.equal(rDiagFast.g.curCell, cell(2, 2));

  // Edge-start diagonal fast swipe picks the nearer endpoint (sa vs sb) so it never walks backwards
  const rEdgeNearB = runDrag([[1.5, 0], [3.0, 2.0]]);
  assert.equal(rEdgeNearB.steps[0].e, edgeBetween(cell(0, 1), cell(0, 2)));
  assert.equal(rEdgeNearB.steps.length, 4, 'edge (0,1)-(0,2) -> (2,3) starts from nearer end (0,2), taking 4 total steps');
  assert.equal(rEdgeNearB.g.curCell, cell(2, 3));
  assert.equal(rEdgeNearB.g.trail[0].a, cell(0, 1));
  assert.equal(rEdgeNearB.g.trail[0].b, cell(0, 2));

  const rEdgeNearA = runDrag([[2.5, 0], [0.0, 2.0]]);
  assert.equal(rEdgeNearA.steps[0].e, edgeBetween(cell(0, 2), cell(0, 3)));
  assert.equal(rEdgeNearA.steps.length, 5, 'edge (0,2)-(0,3) -> (2,0) starts from nearer end (0,2), taking 5 total steps');
  assert.equal(rEdgeNearA.g.curCell, cell(2, 0));
  assert.equal(rEdgeNearA.g.trail[0].a, cell(0, 3));
  assert.equal(rEdgeNearA.g.trail[0].b, cell(0, 2));

  // Fast swipe straight to a distant non-adjacent track walks to its nearer endpoint and ends on the far endpoint
  const rFarTrack = runDrag([[0, 0], [1.5, 2.0]]);
  assert.equal(rFarTrack.steps.length, 4, 'fast swipe (0,0) -> midpoint of (2,1)-(2,2) walks 3 steps to (2,1) plus target edge');
  assert.equal(rFarTrack.steps[rFarTrack.steps.length - 1].e, edgeBetween(cell(2, 1), cell(2, 2)));
  assert.equal(rFarTrack.g.curCell, cell(2, 2));

  // Corner drag: A4-A5 -> A5-B5 -> BOTH applied
  const r4 = runDrag([[0, 3.6], [0.4, 4.0]]);
  assert.deepEqual(r4.steps, [{ e: eA4A5, first: true }, { e: eA5B5, first: false }]);

  // Jittering across the midpoint of A4-A5 (3.48 -> 3.52) stays a tap (not a drag)
  const r5 = runDrag([[0, 3.48], [0, 3.52]]);
  assert.equal(r5.g.dragged, false);
  assert.equal(r5.steps.length, 0);

  // Jittering across the center of a dual square (1.48, 1.5 -> 1.52, 1.5) stays a tap (not a drag)
  const r6 = runDrag([[1.48, 1.5], [1.52, 1.5]]);
  assert.equal(r6.g.dragged, false);
  assert.equal(r6.steps.length, 0);

  // Dragging from a dual square center across the board never draws stray lines
  const r7 = runDrag([[1.5, 1.5], [2.5, 1.5], [2.0, 2.0]]);
  assert.equal(r7.g.dragged, false);
  assert.equal(r7.steps.length, 0);
});

test('advanceDrag stops at blocked edges (X/walls) without jumping across, and extends cleanly from a drawn line tip', () => {
  const P = compile({ name: 'drag_barriers', rows: 6, cols: 6, clues: [] });
  const cell = (r, c) => r * 6 + c;
  const edgeBetween = (a, b) => {
    for (let d = 0; d < 4; d++) if (P.nb[a * 4 + d] === b) return P.ed[a * 4 + d];
    return -1;
  };
  const runSim = (initEdges, coords) => {
    const edges = new Uint8Array(P.numEdges);
    for (const [e, v] of initEdges) edges[e] = v;
    const snap = edges.slice();
    const stack = [];
    let drawMode = 1;
    const startHit = hitTestCoords(P, coords[0][0] * S, coords[0][1] * S);
    const g = { startHit, curCell: startHit.cell, dragged: false, firstStep: true, lastEdge: -1, trail: [] };
    const canExtendTip = (startEdge, tipCell, nextEdge) => {
      if (edges[startEdge] !== 1 || edges[nextEdge] === 1) return false;
      let deg = 0;
      for (let d = 0; d < 4; d++) {
        const e = P.ed[tipCell * 4 + d];
        if (e >= 0 && edges[e] === 1) deg++;
      }
      return deg === 1;
    };
    const step = (a, b, first) => {
      const x = edgeBetween(a, b);
      if (x < 0) return false;
      if (first) drawMode = edges[x] === 1 ? 0 : 1;
      if (drawMode === 1) {
        if (edges[x] === 2) return false;
        stack.push(edges.slice());
        edges[x] = 1;
      } else if (edges[x] === 1) {
        stack.push(edges.slice());
        edges[x] = 0;
      } else {
        stack.push(edges.slice());
      }
      return true;
    };
    const undo = () => {
      const prev = stack.pop();
      if (prev) edges.set(prev);
    };
    const begin = () => {
      edges.set(snap);
      stack.length = 0;
    };
    for (let i = 1; i < coords.length; i++) {
      advanceDrag(P, g, coords[i][0] * S, coords[i][1] * S, step, undo, begin, canExtendTip);
    }
    return { g, edges };
  };

  const e00_01 = edgeBetween(cell(0, 0), cell(0, 1));
  const e01_02 = edgeBetween(cell(0, 1), cell(0, 2));
  const e02_03 = edgeBetween(cell(0, 2), cell(0, 3));
  const e01_11 = edgeBetween(cell(0, 1), cell(1, 1));

  // 1a. Dragging right across an X at (0,1)-(0,2) draws (0,0)-(0,1) and stops at (0,1), never jumping to (0,2)-(0,3)
  const b1 = runSim([[e01_02, 2]], [[0, 0], [0.6, 0], [1.6, 0], [2.5, 0], [3.0, 0]]);
  assert.equal(b1.edges[e00_01], 1);
  assert.equal(b1.edges[e01_02], 2);
  assert.equal(b1.edges[e02_03], 0);
  assert.equal(b1.g.curCell, cell(0, 1));

  // 1b. Fast swipe straight across an X at (0,1)-(0,2) to vertex (0,3) also stops at (0,1)
  const b2 = runSim([[e01_02, 2]], [[0, 0], [3.0, 0]]);
  assert.equal(b2.edges[e00_01], 1);
  assert.equal(b2.edges[e01_02], 2);
  assert.equal(b2.edges[e02_03], 0);
  assert.equal(b2.g.curCell, cell(0, 1));

  // 1c. After bouncing off the X at (0,1)-(0,2), turning 90° down to (1,1) works cleanly
  const b3 = runSim([[e01_02, 2]], [[0, 0], [1.5, 0], [1.0, 0.7]]);
  assert.equal(b3.edges[e00_01], 1);
  assert.equal(b3.edges[e01_02], 2);
  assert.equal(b3.edges[e01_11], 1);
  assert.equal(b3.g.curCell, cell(1, 1));

  // 1d. Starting a drag directly on a crossed-out edge (0,1)-(0,2) stays blocked and never draws (0,2)-(0,3)
  const b4 = runSim([[e01_02, 2]], [[1.6, 0], [2.5, 0], [3.0, 0]]);
  assert.equal(b4.edges[e01_02], 2);
  assert.equal(b4.edges[e02_03], 0);

  // 2a. Grabbing slightly behind tip (0,1) on drawn (0,0)-(0,1) and dragging into empty (0,1)-(0,2) extends instead of erasing
  const t1 = runSim([[e00_01, 1]], [[0.7, 0], [1.0, 0], [1.5, 0], [2.5, 0]]);
  assert.equal(t1.edges[e00_01], 1);
  assert.equal(t1.edges[e01_02], 1);
  assert.equal(t1.edges[e02_03], 1);

  // 2b. Fast swipe from drawn (0,0)-(0,1) past tip (0,1) to (0,3) also extends cleanly
  const t2 = runSim([[e00_01, 1]], [[0.7, 0], [3.0, 0]]);
  assert.equal(t2.edges[e00_01], 1);
  assert.equal(t2.edges[e01_02], 1);
  assert.equal(t2.edges[e02_03], 1);

  // 2c. Backtracking after a tip-extend undoes only the newly drawn edge, leaving the original tip intact
  const t3 = runSim([[e00_01, 1]], [[0.7, 0], [1.5, 0], [1.1, 0]]);
  assert.equal(t3.edges[e00_01], 1);
  assert.equal(t3.edges[e01_02], 0);

  // 2d. Dragging across two already-drawn edges still erases both as before
  const t4 = runSim([[e00_01, 1], [e01_02, 1]], [[0.6, 0], [1.6, 0]]);
  assert.equal(t4.edges[e00_01], 0);
  assert.equal(t4.edges[e01_02], 0);
});

test('advanceDrag avoids accidental 90° turns on wobbly straight drags, ignores face drift, and supports backtrack', () => {
  const P = compile({ name: 'wobble', rows: 6, cols: 6, clues: [] });
  const cell = (r, c) => r * 6 + c;
  const edgeBetween = (a, b) => {
    for (let d = 0; d < 4; d++) if (P.nb[a * 4 + d] === b) return P.ed[a * 4 + d];
    return -1;
  };
  const runDrag = (coords) => {
    const startHit = hitTestCoords(P, coords[0][0] * S, coords[0][1] * S);
    const g = { startHit, curCell: startHit.cell, dragged: false, firstStep: true, lastEdge: -1, trail: [] };
    const active = [];
    for (let i = 1; i < coords.length; i++) {
      advanceDrag(
        P, g, coords[i][0] * S, coords[i][1] * S,
        (a, b) => active.push(edgeBetween(a, b)),
        () => active.pop(),
      );
    }
    return { g, active };
  };

  const e10_11 = edgeBetween(cell(1, 0), cell(1, 1));
  const e11_12 = edgeBetween(cell(1, 1), cell(1, 2));
  const e11_01 = edgeBetween(cell(1, 1), cell(0, 1));

  // Wobbly horizontal drag across (1,1) drifting 0.20 S (9 px) high right at the intersection -> stays straight!
  const w1 = runDrag([
    [0.0, 1.0], [0.4, 0.9], [0.85, 0.82], [0.95, 0.80], [1.05, 0.80], [1.20, 0.82], [1.35, 0.85], [1.80, 0.95],
  ]);
  assert.deepEqual(w1.active, [e10_11, e11_12]);

  // Even a brief 0.35 S upward wobble right over (1,1) does NOT trigger a 90° turn
  const w2 = runDrag([
    [0.0, 1.0], [0.5, 1.0], [1.0, 0.65], [1.4, 1.0],
  ]);
  assert.deepEqual(w2.active, [e10_11, e11_12]);

  // Drifting into the middle of a dual square (1.5, 1.5) mid-drag pauses cleanly without snapping to a corner
  const w3 = runDrag([
    [0.0, 1.0], [0.5, 1.0], [1.5, 1.5], [1.4, 1.05],
  ]);
  assert.deepEqual(w3.active, [e10_11, e11_12]);

  // Excessive sideways drift (0.38 S > DRAG_STRAIGHT_TOL 0.22) must NOT trigger a straight step along (1,1)-(1,2)
  const wWide = runDrag([
    [0.0, 1.0], [0.5, 1.0], [1.45, 1.38],
  ]);
  assert.deepEqual(wWide.active, [e10_11]);

  // Intentional 90° turn upward (0.45 S past (1,1)) commits cleanly
  const t1 = runDrag([
    [0.0, 1.0], [0.5, 1.0], [1.0, 0.55],
  ]);
  assert.deepEqual(t1.active, [e10_11, e11_01]);

  // Backtrack: draw (1,0)->(1,1)->(1,2), pull back past (1,1) to undo (1,1)-(1,2), then turn up to (0,1)
  const b1 = runDrag([
    [0.0, 1.0], [0.5, 1.0], [1.5, 1.0], [1.15, 1.0], [1.0, 0.55],
  ]);
  assert.deepEqual(b1.active, [e10_11, e11_01]);

  // Pulling back into the 0.20..0.24 vertex-snap band must still backtrack cleanly (not fire reverse forward)
  const b3 = runDrag([
    [0.0, 1.0], [0.5, 1.0], [0.22, 1.0],
  ]);
  assert.deepEqual(b3.active, []);
  assert.equal(b3.g.curCell, cell(1, 0));

  // Pulling all the way back to (1,0) undoes both segments cleanly
  const b2 = runDrag([
    [0.0, 1.0], [0.5, 1.0], [1.5, 1.0], [0.8, 1.0], [0.1, 1.0],
  ]);
  assert.deepEqual(b2.active, []);
  assert.equal(b2.g.curCell, cell(1, 0));
});

test('advanceFaceDrag paints squares across fast swipes, avoids diagonal corner grazing, and fires once per square', () => {
  const P = compile({ name: 'fdrag', rows: 5, cols: 5, clues: [] }); // 4x4 dual squares
  const runFaceDrag = (coords) => {
    const startHit = hitTestCoords(P, coords[0][0] * S, coords[0][1] * S);
    assert.equal(startHit.kind, 'face');
    const g = {
      startHit,
      lastGx: coords[0][0] * S,
      lastGy: coords[0][1] * S,
      paintedFaces: new Set([startHit.face]),
      dragged: false,
    };
    const painted = [startHit.face];
    for (let i = 1; i < coords.length; i++) {
      advanceFaceDrag(P, g, coords[i][0] * S, coords[i][1] * S, (f) => painted.push(f));
    }
    return { g, painted };
  };

  // Fast horizontal swipe across row 0 from (0.5, 0.5) straight to (3.5, 0.5) paints faces 0, 1, 2, 3 in order
  const h = runFaceDrag([[0.5, 0.5], [3.5, 0.5]]);
  assert.deepEqual(h.painted, [0, 1, 2, 3]);
  assert.equal(h.g.dragged, true);

  // Moving back over already-painted squares does not fire duplicates
  const back = runFaceDrag([[0.5, 0.5], [1.5, 0.5], [0.5, 0.5]]);
  assert.deepEqual(back.painted, [0, 1]);

  // Diagonal drag from (0.5, 0.5) to (1.5, 1.5) hits only faces 0 and 5 (never grazes off-diagonal 1 or 4)
  const diag = runFaceDrag([[0.5, 0.5], [1.5, 1.5]]);
  assert.deepEqual(diag.painted, [0, 5]);

  // Off-center horizontal drag at y=0.20 (well inside FACE_DRAG_INSET 0.08, outside an overly wide 0.45 inset) still paints every square
  const band = runFaceDrag([[0.5, 0.5], [0.5, 0.20], [2.5, 0.20]]);
  assert.deepEqual(band.painted, [0, 1, 2]);
});

test('otherEnd finds far endpoint of an open path and ignores closed loops or branches', () => {
  const P = compile({ name: 'oe', rows: 3, cols: 3, clues: [] });
  const edges = new Uint8Array(P.numEdges);
  // Path: 0 - 1 - 4 - 5
  edges[P.ed[0 * 4 + 1]] = 1;
  edges[P.ed[1 * 4 + 2]] = 1;
  edges[P.ed[4 * 4 + 1]] = 1;
  assert.equal(otherEnd(P, edges, 0), 5);
  assert.equal(otherEnd(P, edges, 5), 0);
  assert.equal(otherEnd(P, edges, 1), -1); // middle of path

  // Branch at 4 -> returns -1
  edges[P.ed[4 * 4 + 2]] = 1;
  assert.equal(otherEnd(P, edges, 0), -1);
});

test('pathcolors keeps colors stable when extending, joining, splitting, or avoiding alike nearby colors', () => {
  const keeper = makeColorKeeper(16);
  const on = new Uint8Array(16);
  on[0] = 1; // path A (oldest)
  on[6] = 1; // path B
  const roots1 = (x) => (x < 4 ? 0 : 6);
  const c1 = assignPathColors(keeper, on, roots1, 8, null);
  const colA = c1.get(0), colB = c1.get(6);
  assert.notEqual(colA, colB);

  // Extending path A keeps both colors unchanged
  on[2] = 1;
  const c2 = assignPathColors(keeper, on, roots1, 8, null);
  assert.equal(c2.get(0), colA);
  assert.equal(c2.get(6), colB);

  // Joining path A and path B inherits the older path's color (colA)
  on[4] = 1;
  const cJoin = assignPathColors(keeper, on, () => 0, 8, null);
  assert.equal(cJoin.get(0), colA);

  // Splitting back apart keeps colA on the older half and assigns a distinct color to the new piece
  on[4] = 0;
  const cSplit = assignPathColors(keeper, on, roots1, 8, null);
  assert.equal(cSplit.get(0), colA);
  assert.notEqual(cSplit.get(6), colA);

  // Near alike-color avoidance: when colors 0 & 1 are alike (1.0) and color 2 is distinct (0.0),
  // an adjacent component avoids picking 1 next to 0
  const kNear = makeColorKeeper(16);
  const onN = new Uint8Array(16);
  onN[0] = 1; // edge 0
  const alike = [
    [1, 1, 0],
    [1, 1, 0],
    [0, 0, 1],
  ];
  const near = { cols: 4, alike: (i, j) => alike[i][j] };
  const cn1 = assignPathColors(kNear, onN, () => 0, 3, near);
  onN[2] = 1; // adjacent edge on same row
  const cn2 = assignPathColors(kNear, onN, (x) => x, 3, near);
  assert.equal(cn2.get(0), cn1.get(0));
  assert.equal(alike[cn2.get(0)][cn2.get(2)], 0, 'adjacent path should avoid alike color');

  // 3-tier merge color selection on a 6x6 grid (numEdges = 72, horizontal edge at (r,c) = 2*(r*6+c))
  const hEdge = (r, c) => 2 * (r * 6 + c);
  const idAlike = (k) => Array.from({ length: k }, (_, i) => Array.from({ length: k }, (__, j) => (i === j ? 1 : 0)));
  const alike4 = idAlike(4);
  const near6 = { cols: 6, alike: (i, j) => alike4[i][j] };
  const rootsByMap = (groups) => {
    const m = new Map();
    groups.forEach((edges, gi) => edges.forEach((e) => m.set(e, gi)));
    return (x) => m.get(x);
  };

  // Tier 2 (one-sided clash): A (color 0) at row 0 merges with B (color 1) at row 2;
  // neighbor C (color 0) sits right next to B at row 3 -> merged A+B switches to B's color (1) instead of clashing with C.
  const k1 = makeColorKeeper(72);
  const on1 = new Uint8Array(72);
  const eA = hEdge(0, 0), eB = hEdge(2, 0), eC = hEdge(3, 0), eBridge = hEdge(1, 0);
  on1[eA] = 1;
  let cm = assignPathColors(k1, on1, rootsByMap([[eA]]), 4, near6);
  const cA = cm.get(0); // 0
  on1[eB] = 1;
  cm = assignPathColors(k1, on1, rootsByMap([[eA], [eB]]), 4, near6);
  const cB = cm.get(1);
  assert.notEqual(cA, cB);
  // Place C adjacent to B with same color as A (force color cA directly on a separate pid)
  on1[eC] = 1;
  cm = assignPathColors(k1, on1, rootsByMap([[eA], [eB], [eC]]), 4, near6);
  k1.colorOfPid.set(k1.pid[eC], cA);
  // Merge A and B (keeping C separate)
  on1[eBridge] = 1;
  cm = assignPathColors(k1, on1, rootsByMap([[eA, eB, eBridge], [eC]]), 4, near6);
  assert.equal(cm.get(0), cB, 'one-sided merge clash should adopt the non-clashing merged path color');

  // Tier 1 (no clash): A (color 0) merges with B (color 1) with no clashing neighbors -> stays A's color
  const k0 = makeColorKeeper(72);
  const on0 = new Uint8Array(72);
  const ea0 = hEdge(0, 0), eb0 = hEdge(2, 0), br0 = hEdge(1, 0);
  on0[ea0] = 1;
  let cm0 = assignPathColors(k0, on0, rootsByMap([[ea0]]), 4, near6);
  const cA0 = cm0.get(0);
  on0[eb0] = 1;
  assignPathColors(k0, on0, rootsByMap([[ea0], [eb0]]), 4, near6);
  on0[br0] = 1;
  cm0 = assignPathColors(k0, on0, rootsByMap([[ea0, eb0, br0]]), 4, near6);
  assert.equal(cm0.get(0), cA0, 'clash-free merge should keep the older path color');

  // Tier 3 (two-sided clash): A (color 0) has neighbor D (color 1) at distance 1,
  // AND B (color 1) has neighbor C (color 0) at distance 1 -> merged A+B picks a clean 3rd color!
  const k2 = makeColorKeeper(72);
  const on2 = new Uint8Array(72);
  const ea2 = hEdge(0, 0), ed2 = hEdge(0, 2), eb2 = hEdge(3, 0), ec2 = hEdge(4, 0), br2 = hEdge(2, 0);
  on2[ea2] = 1;
  cm = assignPathColors(k2, on2, rootsByMap([[ea2]]), 4, near6);
  const col0 = cm.get(0);
  on2[eb2] = 1;
  cm = assignPathColors(k2, on2, rootsByMap([[ea2], [eb2]]), 4, near6);
  const col1 = cm.get(1);
  on2[ec2] = 1; on2[ed2] = 1;
  assignPathColors(k2, on2, rootsByMap([[ea2], [eb2], [ec2], [ed2]]), 4, near6);
  k2.colorOfPid.set(k2.pid[ec2], col0); // next to B with A's color
  k2.colorOfPid.set(k2.pid[ed2], col1); // next to A with B's color
  on2[br2] = 1;
  cm = assignPathColors(k2, on2, rootsByMap([[ea2, eb2, br2], [ec2], [ed2]]), 4, near6);
  const mergedCol = cm.get(0);
  assert.notEqual(mergedCol, col0, 'two-sided clash should leave A color');
  assert.notEqual(mergedCol, col1, 'two-sided clash should leave B color');
});

test('shaped boards: unified interior-hole hit-testing, exterior cutout rejection, void-safe drag, and tilesOutlinePath', () => {
  // 6x6 Donut: 2x2 center voids (2,2),(2,3),(3,2),(3,3) -> hole covers dual squares (1..3, 1..3)
  const donut = compile({
    name: 'donut_b', rows: 6, cols: 6, clues: [],
    voids: [{ r: 2, c: 2 }, { r: 2, c: 3 }, { r: 3, c: 2 }, { r: 3, c: 3 }],
  });
  const holeRep = donut.holeList[0][0];

  // Dead center of hole, directly on a void vertex, and on a missing internal track ALL hit the same hole rep!
  const hCenter = hitTestCoords(donut, 2.5 * S, 2.5 * S);
  const hOnVoid = hitTestCoords(donut, 2.0 * S, 2.0 * S);
  const hMissingTrack = hitTestCoords(donut, 2.5 * S, 2.0 * S);
  const hInnerRimGap = hitTestCoords(donut, 1.5 * S, 2.0 * S);
  for (const h of [hCenter, hOnVoid, hMissingTrack, hInnerRimGap]) {
    assert.equal(h?.kind, 'face');
    assert.equal(h?.face, holeRep, 'entire donut hole must act as one big click target');
  }

  // Active rim track (1,2)-(1,3) still hits as an edge, and active rim intersection (1,2) still hits as a cell
  const hRimEdge = hitTestCoords(donut, 2.5 * S, 1.0 * S);
  assert.equal(hRimEdge.kind, 'edge');
  assert.equal(hRimEdge.edge, 2 * (1 * 6 + 2));
  const hRimCell = hitTestCoords(donut, 2.0 * S, 1.0 * S);
  assert.equal(hRimCell.kind, 'cell');
  assert.equal(hRimCell.cell, 1 * 6 + 2);

  // Fast-swipe walkCells must never step onto an invisible deadEdge spur
  const spurBoard = compile({
    name: 'void_spur2', rows: 4, cols: 4, clues: [],
    voids: [{ r: 1, c: 0 }],
  });
  const deadSpurEdge = spurBoard.ed[0 * 4 + 1]; // (0,0)-(0,1), deadEdge because (0,0) has deg 1
  assert.equal(spurBoard.deadEdge[deadSpurEdge], 1);
  const spurSteps = [];
  const gSpur = { startHit: { kind: 'cell', cell: 1 }, curCell: 1, dragged: false, firstStep: true, lastEdge: -1, trail: [] };
  // Fast swipe directly onto dead-end vertex (0,0) from (0,1)
  advanceDrag(spurBoard, gSpur, 0, 0, (a, b) => spurSteps.push([a, b]));
  assert.equal(spurSteps.length, 0, 'fast swipe must not draw onto invisible deadEdge');

  // Merged Block Slitherlink tile: face-drag across internal seam still paints, while outer-corner inset stays active
  const merged = compile({
    name: 'merged_face_drag', rows: 4, cols: 4, clues: [],
    blocks: [{ n: 4, cells: [[0, 0], [0, 1]] }],
  });
  const painted = [];
  const gFace = {
    startHit: { kind: 'face', face: 3 },
    paintedFaces: new Set([3]),
    lastGx: 0.5 * S,
    lastGy: 1.5 * S,
    dragged: false,
  };
  // Swipe straight up onto the internal seam x = 1.0*S, y = 0.5*S between (0,0) and (0,1) of the 1x2 merged block
  advanceFaceDrag(merged, gFace, 1.0 * S, 0.5 * S, (f) => painted.push(f));
  assert.deepEqual(painted, [0], 'face drag onto internal seam of merged block must paint the merged block');

  // Exterior cutout (6x6 Cross): clicking inside a cut-off corner returns null
  const crossVoids = [];
  for (const r of [0, 1, 4, 5]) for (const c of [0, 1, 4, 5]) crossVoids.push({ r, c });
  const cross = compile({ name: 'cross_b', rows: 6, cols: 6, clues: [], voids: crossVoids });
  assert.equal(hitTestCoords(cross, 0.5 * S, 0.5 * S), null);
  assert.equal(hitTestCoords(cross, 0.0 * S, 0.0 * S), null);

  // Dragging across the donut hole never fires a nonexistent void edge
  const startHit = hitTestCoords(donut, 1.0 * S, 2.0 * S); // active cell (2,1) left of hole
  const g = { startHit, curCell: startHit.cell, dragged: false, firstStep: true, lastEdge: -1, trail: [] };
  const steps = [];
  advanceDrag(donut, g, 4.0 * S, 2.0 * S, (a, b) => steps.push([a, b]));
  for (const [a, b] of steps) {
    assert.equal(donut.isVoid[a], 0);
    assert.equal(donut.isVoid[b], 0);
  }

  // tilesOutlinePath emits 2 closed subpaths (outer + hole) for Donut and 1 subpath for Cross
  const dDonut = tilesOutlinePath(6, 6, (r, c) => !donut.isVoid[r * 6 + c], 0, 0, S, S, 8);
  assert.equal((dDonut.match(/Z/g) || []).length, 2, 'donut silhouette should have outer + inner loop');
  const dCross = tilesOutlinePath(6, 6, (r, c) => !cross.isVoid[r * 6 + c], 0, 0, S, S, 8);
  assert.equal((dCross.match(/Z/g) || []).length, 1, 'cross silhouette should have 1 single outer loop');
});

test('Board.render mounts static SVG layers once per puzzle and patches only dirty dynamic layers', () => {
  const P1 = compile({
    name: 'layered_1',
    rows: 5,
    cols: 5,
    clues: [{ r: 1, c: 1, t: 'W' }],
    slither: [{ r: 2, c: 2, n: 2 }],
  });
  const P2 = compile({ name: 'layered_2', rows: 4, cols: 4, clues: [{ r: 1, c: 1, t: 'B' }] });

  const layerWrites = new Map();
  let rootWrites = 0;
  let rootHtml = '';
  const makeLayer = (name) => {
    let html = '';
    return {
      name,
      children: [],
      replaceChildren() {},
      get innerHTML() { return html; },
      set innerHTML(v) { html = v; layerWrites.set(name, (layerWrites.get(name) || 0) + 1); },
    };
  };
  let mockLayers = null;
  const mockEl = {
    addEventListener() {},
    removeEventListener() {},
    get innerHTML() { return rootHtml; },
    set innerHTML(v) {
      rootHtml = v;
      rootWrites++;
      if (!v) { mockLayers = null; return; }
      const names = ['faces', 'hint-under', 'dots', 'face-clues', 'segs', 'wave', 'overlay-clues', 'marks-top', 'face-hover', 'top-hover', 'col-labels', 'row-labels'];
      mockLayers = new Map(names.map((n) => [n, makeLayer(n)]));
    },
    get firstElementChild() {
      if (!mockLayers) return null;
      return { querySelector: (sel) => mockLayers.get(/\[data-layer="([^"]+)"\]/.exec(sel)?.[1]) || null };
    },
  };

  const board = new Board(mockEl, { onStart() {}, onEnd() {} });
  board.setPuzzle(P1);
  const marks = {
    edges: new Uint8Array(P1.numEdges),
    autoE: new Uint8Array(P1.numEdges),
    faces: new Uint8Array((P1.rows - 1) * (P1.cols - 1)),
    autoF: new Uint8Array((P1.rows - 1) * (P1.cols - 1)),
  };
  const info = { clueState: [''], slitherState: [''], earlyLoops: new Set() };

  // First render mounts the full SVG once
  board.render(marks, info, null);
  assert.equal(rootWrites, 1);
  assert.equal(layerWrites.size, 0);

  // Drawing a segment updates only segs + dots (static defs/grid/labels, faces, clues, marks-top untouched!)
  marks.edges[0] = 1;
  board.render(marks, info, null);
  assert.equal(rootWrites, 1, 'static SVG root must not be rebuilt on same-puzzle updates');
  assert.equal(layerWrites.get('segs'), 1);
  assert.equal(layerWrites.get('dots'), 1);
  assert.equal(layerWrites.get('faces'), undefined);
  assert.equal(layerWrites.get('face-clues'), undefined);
  assert.equal(layerWrites.get('overlay-clues'), undefined);
  assert.equal(layerWrites.get('marks-top'), undefined);

  // Shading a face updates only faces
  marks.faces[0] = 1;
  board.render(marks, info, null);
  assert.equal(rootWrites, 1);
  assert.equal(layerWrites.get('faces'), 1);
  assert.equal(layerWrites.get('segs'), 1);

  // Switching puzzles triggers a fresh static mount
  board.setPuzzle(P2);
  board.render({
    edges: new Uint8Array(P2.numEdges),
    autoE: new Uint8Array(P2.numEdges),
    faces: new Uint8Array((P2.rows - 1) * (P2.cols - 1)),
    autoF: new Uint8Array((P2.rows - 1) * (P2.cols - 1)),
  }, { clueState: [''], earlyLoops: new Set() }, null);
  assert.equal(rootWrites, 2);
});

test('Board pointer gestures handle edge taps, touch long-press, face drags, gray taps, multi-touch cancel, and hover overlays', async () => {
  const P = compile({
    name: 'ptr_test',
    rows: 4,
    cols: 4,
    clues: [{ r: 1, c: 1, t: 'G' }],
  });
  const listeners = new Map();
  const events = [];
  const makeLayer = () => {
    let html = '';
    const kids = [];
    return {
      children: kids,
      get innerHTML() { return html; },
      set innerHTML(v) { html = v; },
      replaceChildren(...nodes) { kids.length = 0; kids.push(...nodes); },
    };
  };
  let mockLayers = null;
  let captured = null;
  const mockEl = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    setPointerCapture(id) { captured = id; },
    releasePointerCapture(id) { if (captured === id) captured = null; },
    get innerHTML() { return ''; },
    set innerHTML(v) {
      if (!v) { mockLayers = null; return; }
      const names = ['faces', 'hint-under', 'dots', 'face-clues', 'segs', 'wave', 'overlay-clues', 'marks-top', 'face-hover', 'top-hover', 'col-labels', 'row-labels'];
      mockLayers = new Map(names.map((n) => [n, makeLayer()]));
      const mkLabel = () => {
        const cls = new Set();
        return { classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), has: (c) => cls.has(c) } };
      };
      mockLayers.get('col-labels').children.push(...Array.from({ length: P.cols }, mkLabel));
      mockLayers.get('row-labels').children.push(...Array.from({ length: P.rows }, mkLabel));
    },
    get firstElementChild() {
      if (!mockLayers) return null;
      return {
        getBoundingClientRect: () => ({ left: 0, top: 0, width: board.size().W, height: board.size().H }),
        querySelector: (sel) => mockLayers.get(/\[data-layer="([^"]+)"\]/.exec(sel)?.[1]) || null,
      };
    },
  };

  const prevDoc = globalThis.document;
  globalThis.document = {
    createElementNS(ns, tag) {
      const attrs = {};
      return { ns, tag, attrs, setAttribute(k, v) { attrs[k] = String(v); } };
    },
  };

  const board = new Board(mockEl, {
    onStart: () => events.push(['start']),
    onBeginDrag: () => events.push(['beginDrag']),
    onEdgeTap: (x) => events.push(['edgeTap', x]),
    onEdgeRight: (x) => events.push(['edgeRight', x]),
    onFaceTap: (f) => events.push(['faceTap', f]),
    onFaceRight: (f) => events.push(['faceRight', f]),
    onFaceDrag: (f) => events.push(['faceDrag', f]),
    onCellTap: (c) => events.push(['cellTap', c]),
    onCellRight: (c) => events.push(['cellRight', c]),
    onStep: (a, b, first) => events.push(['step', a, b, first]),
    onCrossStep: (a, b, first) => events.push(['crossStep', a, b, first]),
    onEnd: (cancelled) => events.push(['end', cancelled]),
  });

  try {
    board.setPuzzle(P);
    const marks = {
      edges: new Uint8Array(P.numEdges),
      autoE: new Uint8Array(P.numEdges),
      faces: new Uint8Array(9),
      autoF: new Uint8Array(9),
      grays: new Uint8Array(1),
      autoG: new Uint8Array(1),
    };
    marks.edges[0] = 1; // open path (0,0)-(0,1) so hover on cell 0 draws line-end diamonds
    board.render(marks, { clueState: [''], earlyLoops: new Set() }, null);
    board.render(marks, { clueState: [''], earlyLoops: new Set() }, {
      faces: { in: [0], out: [], clue: [], focus: [1] },
      targets: { segOn: [], segOff: [], faceIn: [1], faceOut: [2] },
    });
    assert.ok(mockLayers.get('hint-under').innerHTML.includes('ghost-face-in'));
    assert.ok(mockLayers.get('hint-under').innerHTML.includes('ghost-face-out'));
    board.render(marks, { clueState: [''], earlyLoops: new Set() }, null);

    const PAD = 24;
    const pt = (gx, gy, extra = {}) => ({
      pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, isPrimary: true,
      clientX: LABEL + PAD + gx, clientY: LABEL + PAD + gy,
      preventDefault() {},
      ...extra,
    });

    const hereIdx = (layer) => mockLayers.get(layer).children
      .map((el, i) => (el.classList.has('here') ? i : -1)).filter((i) => i >= 0);

    // Hover over horizontal edge (0,1)-(0,2), vertical edge (0,0)-(1,0), face (0,0)-(1,1), gray cell, and open line-end vertex
    listeners.get('pointermove')(pt(1.5 * S, 0));
    assert.equal(mockLayers.get('top-hover').children.length, 1);
    assert.deepEqual(hereIdx('col-labels'), [1, 2]);
    assert.deepEqual(hereIdx('row-labels'), [0]);
    listeners.get('pointermove')(pt(0, 0.5 * S));
    assert.deepEqual(hereIdx('col-labels'), [0]);
    assert.deepEqual(hereIdx('row-labels'), [0, 1]);
    listeners.get('pointermove')(pt(0.5 * S, 0.5 * S));
    assert.equal(mockLayers.get('face-hover').children.length, 1);
    assert.deepEqual(hereIdx('col-labels'), [0, 1]);
    assert.deepEqual(hereIdx('row-labels'), [0, 1]);
    // Manual face matching impliedShade renders dimmed (.auto) and suppresses hover, while conflicting face stays bright & hoverable
    marks.faces[0] = 1;
    marks.faces[1] = 2;
    const impliedShade = new Uint8Array(9);
    impliedShade[0] = 1;
    impliedShade[1] = 1;
    board.render(marks, { clueState: [''], earlyLoops: new Set(), impliedShade }, null);
    assert.ok(mockLayers.get('faces').innerHTML.includes('class="face-in auto"'));
    assert.ok(mockLayers.get('faces').innerHTML.includes('class="face-out"'));
    // Hint wrongFaces highlights shaded faces with .face-bad immediately
    board.render(marks, { clueState: [''], earlyLoops: new Set(), impliedShade }, { wrongFaces: [1] });
    assert.ok(mockLayers.get('faces').innerHTML.includes('class="face-bad"'));
    // Relative Side A/B tags deduplicate per merged block (faceRep)
    const pBlock = compile({ name: 'bs_side_tag', rows: 4, cols: 4, clues: [], blocks: [{ n: 6, cells: [[0, 0], [0, 1]] }] });
    const mBlock = { edges: new Uint8Array(pBlock.numEdges), autoE: new Uint8Array(pBlock.numEdges), faces: new Uint8Array(9), autoF: new Uint8Array(9) };
    board.setPuzzle(pBlock);
    board.render(mBlock, { clueState: [], earlyLoops: new Set() }, null);
    board.render(mBlock, { clueState: [], earlyLoops: new Set() }, { faces: { anchored: false, in: [0, 1], out: [3] } });
    assert.equal((mockLayers.get('hint-under').innerHTML.match(/hint-side-tag-a/g) || []).length, 1, 'merged block must render only one Side A tag');
    board.setPuzzle(P);
    board.render(marks, { clueState: [''], earlyLoops: new Set(), impliedShade }, null);
    listeners.get('pointermove')(pt(0.5 * S, 0.5 * S));
    assert.equal(mockLayers.get('face-hover').children.length, 0);
    listeners.get('pointermove')(pt(1.5 * S, 0.5 * S));
    assert.equal(mockLayers.get('face-hover').children.length, 1);
    marks.faces[0] = 0;
    marks.faces[1] = 0;
    board.render(marks, { clueState: [''], earlyLoops: new Set() }, null);
    listeners.get('pointermove')(pt(1 * S, 1 * S));
    assert.ok(mockLayers.get('top-hover').children.some((n) => n.attrs.class === 'circle-hover'));
    assert.deepEqual(hereIdx('col-labels'), [1]);
    assert.deepEqual(hereIdx('row-labels'), [1]);
    listeners.get('pointermove')(pt(0, 0));
    assert.ok(mockLayers.get('top-hover').children.some((n) => n.attrs.class === 'line-end'));
    listeners.get('pointerleave')();
    assert.equal(board.hoverCell, -1);
    assert.deepEqual(hereIdx('col-labels'), []);
    assert.deepEqual(hereIdx('row-labels'), []);

    // Left tap on edge (0,1)-(0,2)
    listeners.get('pointerdown')(pt(1.5 * S, 0));
    listeners.get('pointerup')(pt(1.5 * S, 0));
    assert.ok(events.some((e) => e[0] === 'edgeTap'));
    assert.deepEqual(events.at(-1), ['end', false]);

    // Right tap on gray circle at (1,1) -> cell 5
    events.length = 0;
    listeners.get('pointerdown')(pt(1 * S, 1 * S, { button: 2 }));
    listeners.get('pointerup')(pt(1 * S, 1 * S, { button: 2 }));
    assert.deepEqual(events, [['start'], ['cellRight', 5], ['end', false]]);

    // Face tap + drag into adjacent square
    events.length = 0;
    listeners.get('pointerdown')(pt(0.5 * S, 0.5 * S));
    listeners.get('pointermove')(pt(1.5 * S, 0.5 * S));
    listeners.get('pointerup')(pt(1.5 * S, 0.5 * S));
    assert.deepEqual(events, [['start'], ['faceTap', 0], ['faceDrag', 1], ['end', false]]);

    // Multi-touch second finger cancels active touch gesture (pinch-zoom safety)
    events.length = 0;
    listeners.get('pointerdown')(pt(0, 0, { pointerId: 10, pointerType: 'touch' }));
    listeners.get('pointerdown')(pt(2 * S, 2 * S, { pointerId: 11, pointerType: 'touch', isPrimary: false }));
    assert.deepEqual(events, [['start'], ['end', true]]);
    assert.equal(board.gesture, null);

    // Touch long-press on an edge triggers onBeginDrag + onEdgeRight (toggle ✕ directly)
    board.setOptions({ longPressMs: 15 });
    events.length = 0;
    listeners.get('pointerdown')(pt(1.5 * S, 0, { pointerId: 20, pointerType: 'touch' }));
    assert.deepEqual(events.map((e) => e[0]), ['start', 'edgeTap']);
    await new Promise((r) => setTimeout(r, 40));
    listeners.get('pointerup')(pt(1.5 * S, 0, { pointerId: 20, pointerType: 'touch' }));
    assert.deepEqual(events.map((e) => e[0]), ['start', 'edgeTap', 'beginDrag', 'edgeRight', 'end']);

    // Quick touch tap on an edge cancels the long-press timer before it can fire
    events.length = 0;
    listeners.get('pointerdown')(pt(1.5 * S, 0, { pointerId: 21, pointerType: 'touch' }));
    listeners.get('pointerup')(pt(1.5 * S, 0, { pointerId: 21, pointerType: 'touch' }));
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(events.map((e) => e[0]), ['start', 'edgeTap', 'end']);

    // Touch long-press on a face triggers onBeginDrag + onFaceRight (Outside shade directly)
    events.length = 0;
    listeners.get('pointerdown')(pt(0.5 * S, 0.5 * S, { pointerId: 22, pointerType: 'touch' }));
    await new Promise((r) => setTimeout(r, 40));
    listeners.get('pointerup')(pt(0.5 * S, 0.5 * S, { pointerId: 22, pointerType: 'touch' }));
    assert.deepEqual(events.map((e) => e[0]), ['start', 'faceTap', 'beginDrag', 'faceRight', 'end']);

    // Trackpad/mouse lostpointercapture before pointerup must commit the drag (not revert it!)
    events.length = 0;
    listeners.get('pointerdown')(pt(0, 1 * S, { pointerId: 30, pointerType: 'mouse' }));
    listeners.get('pointermove')(pt(0.6 * S, 1 * S, { pointerId: 30, pointerType: 'mouse' }));
    listeners.get('lostpointercapture')(pt(0.6 * S, 1 * S, { pointerId: 30, pointerType: 'mouse' }));
    listeners.get('pointerup')(pt(0.6 * S, 1 * S, { pointerId: 30, pointerType: 'mouse' }));
    assert.ok(events.some((e) => e[0] === 'step'));
    assert.deepEqual(events.at(-1), ['end', false]);

    // Trackpad/mouse pointercancel after dragging commits; undragged touch pointercancel still cancels
    events.length = 0;
    listeners.get('pointerdown')(pt(0, 1 * S, { pointerId: 31, pointerType: 'mouse' }));
    listeners.get('pointermove')(pt(0.6 * S, 1 * S, { pointerId: 31, pointerType: 'mouse' }));
    listeners.get('pointercancel')(pt(0.6 * S, 1 * S, { pointerId: 31, pointerType: 'mouse' }));
    assert.deepEqual(events.at(-1), ['end', false]);

    events.length = 0;
    listeners.get('pointerdown')(pt(1.5 * S, 0, { pointerId: 32, pointerType: 'touch' }));
    listeners.get('pointercancel')(pt(1.5 * S, 0, { pointerId: 32, pointerType: 'touch' }));
    assert.deepEqual(events.at(-1), ['end', true]);

    // Mouse move with buttons===0 (missed pointerup) commits cleanly
    events.length = 0;
    listeners.get('pointerdown')(pt(0, 1 * S, { pointerId: 33, pointerType: 'mouse' }));
    listeners.get('pointermove')(pt(0.6 * S, 1 * S, { pointerId: 33, pointerType: 'mouse', buttons: 1 }));
    listeners.get('pointermove')(pt(0.7 * S, 1 * S, { pointerId: 33, pointerType: 'mouse', buttons: 0 }));
    assert.deepEqual(events.at(-1), ['end', false]);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('loopOrder traces a single closed loop from startCell while ignoring X marks, and rejects non-cycles', () => {
  const P = compile({ name: 'lo', rows: 4, cols: 4, clues: [] });
  const edgeOf = (r1, c1, r2, c2) => {
    const a = r1 * 4 + c1, b = r2 * 4 + c2;
    for (let d = 0; d < 4; d++) if (P.nb[a * 4 + d] === b) return P.ed[a * 4 + d];
    return -1;
  };
  const edges = new Uint8Array(P.numEdges);
  // 2x2 perimeter loop around cells (0,0)-(0,1)-(1,1)-(1,0), plus X marks (value 2) elsewhere
  for (const [r1, c1, r2, c2] of [[0, 0, 0, 1], [0, 1, 1, 1], [1, 1, 1, 0], [1, 0, 0, 0]]) {
    edges[edgeOf(r1, c1, r2, c2)] = 1;
  }
  edges[edgeOf(2, 2, 2, 3)] = 2; // crossed out — must be ignored
  edges[edgeOf(1, 1, 1, 2)] = 2; // crossed out touching loop — must be ignored

  const ord = loopOrder(P, edges, 5); // start at (1,1) = 5
  assert.equal(ord.length, 4);
  assert.equal(ord[0], 5);
  assert.deepEqual([...ord].sort((a, b) => a - b), [0, 1, 4, 5]);

  // Unknown/off-loop startCell falls back to first loop cell
  const ordFallback = loopOrder(P, edges, 15);
  assert.equal(ordFallback.length, 4);
  assert.equal(ordFallback[0], 0);

  // Two disjoint closed loops -> []
  const twoLoops = new Uint8Array(edges);
  for (const [r1, c1, r2, c2] of [[2, 2, 2, 3], [2, 3, 3, 3], [3, 3, 3, 2], [3, 2, 2, 2]]) {
    twoLoops[edgeOf(r1, c1, r2, c2)] = 1;
  }
  assert.deepEqual(loopOrder(P, twoLoops), []);

  // Open path -> []
  const open = new Uint8Array(edges);
  open[edgeOf(1, 0, 0, 0)] = 0;
  assert.deepEqual(loopOrder(P, open), []);
});

test('Board.playSolveWave renders a solve-wave path that survives re-renders and clears on clearSolveWave/setPuzzle', () => {
  const P = compile({ name: 'wave', rows: 4, cols: 4, clues: [] });
  const edges = new Uint8Array(P.numEdges);
  const edgeOf = (r1, c1, r2, c2) => {
    const a = r1 * 4 + c1, b = r2 * 4 + c2;
    for (let d = 0; d < 4; d++) if (P.nb[a * 4 + d] === b) return P.ed[a * 4 + d];
    return -1;
  };
  for (const [r1, c1, r2, c2] of [[0, 0, 0, 1], [0, 1, 1, 1], [1, 1, 1, 0], [1, 0, 0, 0]]) {
    edges[edgeOf(r1, c1, r2, c2)] = 1;
  }
  const marks = { edges, faces: new Uint8Array(9) };
  const info = { clueState: [] };
  const fakeEl = { innerHTML: '', addEventListener() {} };
  const b = new Board(fakeEl, {});
  b.setPuzzle(P);
  b.render(marks, info);
  assert.equal((fakeEl.innerHTML.match(/class="solve-wave"/g) || []).length, 0);

  b.playSolveWave(5);
  assert.equal((fakeEl.innerHTML.match(/class="solve-wave"/g) || []).length, 1);
  // Re-rendering while wave is active preserves the wave path
  b.render(marks, info);
  assert.equal((fakeEl.innerHTML.match(/class="solve-wave"/g) || []).length, 1);

  // clearSolveWave removes it on next render
  b.clearSolveWave();
  b.render(marks, info);
  assert.equal((fakeEl.innerHTML.match(/class="solve-wave"/g) || []).length, 0);

  // setPuzzle clears any active wave
  b.playSolveWave(0);
  assert.equal((fakeEl.innerHTML.match(/class="solve-wave"/g) || []).length, 1);
  b.setPuzzle(P);
  b.render(marks, info);
  assert.equal((fakeEl.innerHTML.match(/class="solve-wave"/g) || []).length, 0);
});

test('Corral badges stay visually distinct from plain Slitherlink numbers in light and dark themes', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const css = fs.readFileSync(path.join(fileURLToPath(new URL('..', import.meta.url)), 'style.css'), 'utf8');

  // Light-mode Inside Corral badge on white board must have a visible stroke (not stroke: none)
  const lightBadge = /:is\(#board,\s*\.help-fig\)\s*\.corral-badge\s*\{([^}]*)\}/.exec(css);
  assert.ok(lightBadge, 'expected light-mode .corral-badge rule in style.css');
  assert.doesNotMatch(lightBadge[1], /stroke\s*:\s*none/i, 'light-mode .corral-badge must have a visible outline');
  assert.match(lightBadge[1], /stroke\s*:\s*#[0-9a-f]{3,6}/i);

  // Dark-mode Outside Corral badge (#0d1117 on #222) must also have a visible outline
  const darkOutBadge = /:root\[data-theme="dark"\]\s*:is\(#board,\s*\.help-fig\)\s*\.corral-badge-O\s*\{([^}]*)\}/.exec(css);
  assert.ok(darkOutBadge, 'expected dark-mode .corral-badge-O rule in style.css');
  assert.doesNotMatch(darkOutBadge[1], /stroke\s*:\s*none/i, 'dark-mode .corral-badge-O must have a visible outline');
  assert.match(darkOutBadge[1], /stroke\s*:\s*#[0-9a-f]{3,6}/i);

  // Modal overlay must not transition `visibility` on open (otherwise synchronous focus() in Chromium fails)
  const overlayRule = /\.modal-overlay\s*\{([^}]*)\}/.exec(css);
  assert.ok(overlayRule, 'expected .modal-overlay rule in style.css');
  assert.doesNotMatch(overlayRule[1], /visibility/, '.modal-overlay should only delay visibility on .modal-hidden');
  assert.ok(LABEL >= 20, `LABEL (${LABEL}) must leave room for 2-digit row labels`);

  // Hybrid visual-distinction guardrail: every clue family sharing squares or vertices emits distinct SVG shapes/classes
  const kitchen = compile({
    name: 'hybrid_visuals',
    rows: 6,
    cols: 6,
    clues: [{ r: 0, c: 0, t: 'W' }, { r: 0, c: 1, t: 'B' }],
    slither: [{ r: 0, c: 0, n: 2 }],
    corral: [{ r: 0, c: 1, n: 3 }],
    castle: [{ r: 4, c: 4, wall: 'W', dir: 'L', n: 1 }],
    inout: [{ r: 1, c: 0, side: 'I' }, { r: 1, c: 1, side: 'O' }],
    geradeweg: [{ r: 2, c: 0, n: 2 }],
    shingoki: [{ r: 2, c: 1, n: 3, t: 'W' }],
    balance: [{ r: 2, c: 2, n: 2, t: 'W' }],
    myopia: [{ r: 3, c: 0, mask: 1 }],
    midloop: [{ r: 3, c: 2, dir: 'H' }],
  });
  const fakeEl = { innerHTML: '', addEventListener() {} };
  const brd = new Board(fakeEl, {});
  brd.setPuzzle(kitchen);
  brd.render({ edges: new Uint8Array(kitchen.numEdges), faces: new Uint8Array(25) }, { clueState: [] });
  const svg = fakeEl.innerHTML;
  for (const snippet of [
    '<text class="slither-num"',
    '<circle class="corral-badge"',
    '<rect class="castle-tile-W"',
    '<rect class="inout-badge-I"',
    '<rect class="inout-badge-O"',
    '<rect class="gerade-circle"',
    '<polygon class="shingoki-w"',
    '<polygon class="balance-w"',
    '<path class="myopia-arrow"',
    '<circle class="midloop-dot"',
  ]) {
    assert.ok(svg.includes(snippet), `hybrid board SVG missing distinct shape/class ${snippet}`);
  }
  // Light-mode Outside InOut badge and Castle white tile must also keep visible borders
  const lightInoutOut = /:is\(#board,\s*\.help-fig\)\s*\.inout-badge-O\s*\{([^}]*)\}/.exec(css);
  assert.ok(lightInoutOut && !/stroke\s*:\s*none/i.test(lightInoutOut[1]), 'light-mode .inout-badge-O must have a visible stroke');

  // Pre-drawn line halos (and error halos) must composite opacity on a wrapper <g>, never per-<line>,
  // so overlapping round caps at intersections do not double-darken into bumpy dots.
  for (const cls of ['seg-given-halo', 'seg-bad-halo', 'wrong-seg-halo']) {
    const lineRule = new RegExp(`#board \\.${cls} \\{([^}]*)\\}`).exec(css);
    const grpRule = new RegExp(`#board \\.${cls}-group \\{([^}]*)\\}`).exec(css);
    assert.ok(lineRule && grpRule, `expected #board .${cls} and .${cls}-group in style.css`);
    assert.doesNotMatch(lineRule[1], /\bopacity\s*:/, `.${cls} must not set per-line opacity`);
    assert.match(grpRule[1], /\bopacity\s*:\s*0\.\d+/, `.${cls}-group must set group opacity`);
  }
  const pg = compile({
    name: 'given_halo_group',
    rows: 4,
    cols: 4,
    clues: [],
    givens: [{ r: 0, c: 0, dir: 'H', v: 1 }, { r: 0, c: 1, dir: 'H', v: 1 }],
  });
  const fakeGivenEl = { innerHTML: '', addEventListener() {} };
  const brdG = new Board(fakeGivenEl, {});
  brdG.setOptions({ colorLines: true, pathColors: ['#1976d2', '#d32f2f'] });
  brdG.setPuzzle(pg);
  const gEdges = new Uint8Array(pg.numEdges);
  gEdges[pg.ed[0 * 4 + 1]] = 1;
  gEdges[pg.ed[1 * 4 + 1]] = 1;
  brdG.render({ edges: gEdges, faces: new Uint8Array(9) }, { clueState: [] });
  assert.match(
    fakeGivenEl.innerHTML,
    /<g class="seg-given-halo-group">(?:<line class="seg-given-halo"[^>]*\/>){2}<\/g>/,
    'adjacent pre-drawn halos must share one <g class="seg-given-halo-group">',
  );
});

test('Block Slitherlink hint highlights render multi-square blocks and merged blank tiles as single seamless paths', () => {
  const P = compile({
    name: 'bs_hint_unified',
    rows: 4,
    cols: 5,
    clues: [],
    blocks: [
      { cells: [[0, 0], [0, 1]], n: -1 }, // merged blank 1x2 (faceRep = 0)
      { cells: [[0, 2], [0, 3]], n: 4 },  // numbered 1x2 4-block (faces = [2, 3])
      { cells: [[1, 2], [2, 2]], n: -1 }, // merged blank 2x1 (faceRep = 6)
    ],
  });
  const fakeEl = { innerHTML: '', addEventListener() {} };
  const board = new Board(fakeEl, {});
  board.setPuzzle(P);
  board.render(
    { edges: new Uint8Array(P.numEdges), faces: new Uint8Array((P.rows - 1) * (P.cols - 1)) },
    { clueState: [] },
    {
      faces: {
        anchored: true,
        clue: [2, 3], // 1x2 4-block
        in: [0, 6],   // canonical faceReps of the two merged blank tiles
      },
    },
  );
  const svg = fakeEl.innerHTML;
  const cluePaths = svg.match(/<path class="hint-clue"[^>]*\/>/g) || [];
  const clueRects = svg.match(/<rect class="hint-clue"[^>]*\/>/g) || [];
  const inPaths = svg.match(/<path class="hint-face-in"[^>]*\/>/g) || [];
  const inRects = svg.match(/<rect class="hint-face-in"[^>]*\/>/g) || [];
  assert.equal(cluePaths.length, 1, '1x2 4-block clue must emit one seamless <path class="hint-clue">');
  assert.equal(clueRects.length, 0, '1x2 4-block clue must not split into separate <rect> boxes');
  assert.equal(inPaths.length, 2, 'merged blank tiles passed by faceRep must emit full-tile <path class="hint-face-in"> shapes');
  assert.equal(inRects.length, 0, 'merged blank tiles must not highlight only a disconnected 1x1 faceRep <rect>');
});

test('face annotation badges offset away from Vertex Slitherlink numbers instead of colliding with center text', () => {
  const P = compile({
    name: 'vs_badge_offset',
    rows: 4,
    cols: 4,
    clues: [],
    vslither: [{ r: 1, c: 1, n: 3 }],
  });
  const fakeEl = { innerHTML: '', addEventListener() {} };
  const board = new Board(fakeEl, {});
  board.setPuzzle(P);
  board.render(
    { edges: new Uint8Array(P.numEdges), faces: new Uint8Array(9) },
    { clueState: [] },
    { annotations: [{ kind: 'face', id: 4, n: 1, tone: 'ref' }] },
  );
  const m = /<text class="hint-badge-text" x="([^"]+)" y="([^"]+)">1<\/text>/.exec(fakeEl.innerHTML);
  assert.ok(m, 'expected face badge text element');
  const bx = Number(m[1]), by = Number(m[2]);
  // Center of face (1,1) is (PAD + 1.5*S, PAD + 1.5*S) = (24 + 66, 24 + 66) = (90, 90)
  const centerX = 24 + 1.5 * CELL_SIZE;
  const centerY = 24 + 1.5 * CELL_SIZE;
  assert.ok(
    Math.hypot(bx - centerX, by - centerY) > 5,
    `badge on numbered Vertex Slitherlink square should offset to a corner, not sit at center (${bx}, ${by})`,
  );
  assert.ok(fakeEl.innerHTML.includes('width="14"'), 'offset corner badge should shrink to 14px');
});

test('mid-solve .done dimming works without X marks on n > 0 clues while keeping unmarked 0 clues bright', () => {
  // 1. Slitherlink: 1/2/3 dim as soon as n sides are drawn without Xs; 0 stays bright until all 4 sides are Xd
  const Psl = compile({
    name: 'sl_done_nox', rows: 4, cols: 4, clues: [],
    slither: [{ r: 0, c: 0, n: 0 }, { r: 1, c: 1, n: 3 }, { r: 2, c: 2, n: 1 }],
  });
  const msl = emptyMarks(Psl);
  assert.deepEqual(slitherStates(Psl, msl), ['', '', ''], 'unmarked 0 stays bright');
  // Draw 3 sides of the 3-clue (leaving 4th side blank, no X) and 1 side of the 1-clue (no X)
  const f3 = 1 * 3 + 1;
  msl.edges[Psl.faceEdges[f3 * 4 + 0]] = 1;
  msl.edges[Psl.faceEdges[f3 * 4 + 1]] = 1;
  msl.edges[Psl.faceEdges[f3 * 4 + 2]] = 1;
  msl.edges[Psl.faceEdges[(2 * 3 + 2) * 4 + 2]] = 1;
  assert.deepEqual(slitherStates(Psl, msl), ['', 'done', 'done'], 'Slitherlink 3 and 1 dim without Xs while unmarked 0 stays bright');

  // 2. Block Slitherlink: block with n > 0 dims once n border edges are drawn (no Xs); 0-block stays bright
  const Pbs = compile({
    name: 'bs_done_nox', rows: 4, cols: 4, clues: [],
    blocks: [
      { cells: [[0, 0], [0, 1]], n: 0 },
      { cells: [[2, 1], [2, 2]], n: 3 },
    ],
  });
  const mbs = emptyMarks(Pbs);
  assert.deepEqual(blockSlitherStates(Pbs, mbs), ['ok', 'ok'], 'unmarked 0-block stays bright');
  // Pick 3 outer border edges of the 1x2 3-block (no shared-chain conflict)
  const blk3 = Pbs.bsBlocks[1];
  for (let i = 0; i < 3; i++) mbs.edges[blk3.edges[i]] = 1;
  assert.deepEqual(blockSlitherStates(Pbs, mbs), ['ok', 'done'], 'Block Slitherlink 3-block dims without Xs while 0-block stays bright');

  // 3. Vertex Slitherlink: n > 0 dims once n corners are touched without Xs; 0 stays bright
  const Pvs = compile({
    name: 'vs_done_nox', rows: 4, cols: 4, clues: [],
    vslither: [{ r: 0, c: 0, n: 0 }, { r: 1, c: 1, n: 2 }],
  });
  const mvs = emptyMarks(Pvs);
  mvs.edges[Pvs.faceEdges[(1 * 3 + 1) * 4 + 2]] = 1; // bottom edge touches 2 bottom corners of (1,1), disjoint from (0,0)
  assert.deepEqual(vslitherStates(Pvs, mvs), ['', 'done'], 'Vertex Slitherlink 2 dims without Xs while 0 stays bright');

  // 4. Castle Wall: n > 0 arrow dims once n ray edges are drawn without Xs; 0-> stays bright
  const Pcw = compile({
    name: 'cw_done_nox', rows: 5, cols: 5, clues: [],
    castle: [
      { r: 1, c: 1, wall: 'W', dir: 'R', n: 0 },
      { r: 3, c: 0, wall: 'B', dir: 'R', n: 1 },
    ],
  });
  const mcw = emptyMarks(Pcw);
  mcw.edges[Pcw.castle[1].edges[0]] = 1;
  assert.deepEqual(castleStates(Pcw, mcw), ['', 'done'], 'Castle Wall 1-> dims without Xs while unmarked 0-> stays bright');

  // 5. Corral: dims as soon as all 4 sightlines are walled by drawn loop edges at exact count n (zero interior Xs!)
  const Pkr = compile({
    name: 'kr_done_nox', rows: 4, cols: 4, clues: [],
    corral: [{ r: 1, c: 1, n: 2 }],
  });
  const mkr = emptyMarks(Pkr);
  const f1 = 1 * 3 + 1, f2 = 1 * 3 + 2;
  const shared = Pkr.faceEdges[f1 * 4 + 1];
  for (let d = 0; d < 4; d++) {
    const e1 = Pkr.faceEdges[f1 * 4 + d];
    const e2 = Pkr.faceEdges[f2 * 4 + d];
    if (e1 >= 0 && e1 !== shared) mkr.edges[e1] = 1;
    if (e2 >= 0 && e2 !== shared) mkr.edges[e2] = 1;
  }
  assert.equal(mkr.edges[shared], 0, 'shared interior edge is blank (no X)');
  assert.deepEqual(corralStates(Pkr, mkr), ['done'], 'Corral dims when walled to exact count n even with zero interior Xs');
});

test('Board.deferDone holds newly-entered .done dimming across a double-tap window without flickering', () => {
  const P = compile({
    name: 'done_grace', rows: 4, cols: 4, clues: [],
    slither: [{ r: 0, c: 0, n: 1 }, { r: 2, c: 2, n: 2 }],
  });
  const fakeEl = { innerHTML: '', addEventListener() {} };
  const board = new Board(fakeEl, {});
  board.setPuzzle(P);

  // Clue 0 already satisfied (immediate render on normal move)
  const m = emptyMarks(P);
  m.edges[P.faceEdges[0 * 4 + 0]] = 1;
  board.render(m, { clueState: [], slitherState: ['done', ''] });
  assert.ok(fakeEl.innerHTML.includes('class="slither-num done"'), 'already-satisfied clue renders dimmed immediately');

  // Simulate tap 1 of a double-tap (empty -> line) that briefly satisfies clue 1
  board.deferDone();
  board.render(m, { clueState: [], slitherState: ['done', 'done'] });
  const doneMatches = fakeEl.innerHTML.match(/class="slither-num done"/g) || [];
  assert.equal(doneMatches.length, 1, 'newly-satisfied clue 1 must wait during deferDone while clue 0 stays dimmed');

  // Simulate tap 2 (line -> X) cancelling clue 1 satisfaction before grace expires
  board.render(m, { clueState: [], slitherState: ['done', ''] });
  assert.equal((fakeEl.innerHTML.match(/class="slither-num done"/g) || []).length, 1);

  // Clean up any timer and test commit path
  board.deferDone();
  board.render(m, { clueState: [], slitherState: ['done', 'done'] });
  assert.equal((fakeEl.innerHTML.match(/class="slither-num done"/g) || []).length, 1);
  board.doneGrace.commit();
  board.render(m, { clueState: [], slitherState: ['done', 'done'] });
  assert.equal((fakeEl.innerHTML.match(/class="slither-num done"/g) || []).length, 2, 'committed clue 1 renders dimmed');
  board.setPuzzle(null);
});

test('analyseBoard highlights only unsatisfied clues on a single closed loop with 1-3 misses, and highlights the loop on mini-loops or extra segments', () => {
  const eBetween = (P, r1, c1, r2, c2) => (
    r1 === r2 ? 2 * (r1 * P.cols + Math.min(c1, c2)) : 2 * (Math.min(r1, r2) * P.cols + c1) + 1
  );

  // 1. Slitherlink: single closed loop satisfies 4 of 5 clues and misses 1 -> ONLY that 1 clue turns bad, loop stays calm
  const Psl = compile({
    name: 'cl_sl_one', rows: 4, cols: 4, clues: [],
    slither: [
      { r: 0, c: 0, n: 2 }, { r: 0, c: 1, n: 2 }, { r: 1, c: 0, n: 2 }, { r: 1, c: 1, n: 2 },
      { r: 2, c: 2, n: 2 }, // missed!
    ],
  });
  const msl = emptyMarks(Psl);
  // 2x2 closed loop around faces (0,0)-(1,1): each of those 4 faces has 2 sides ON; face (2,2) has 0
  for (const [r1, c1, r2, c2] of [
    [0, 0, 0, 1], [0, 1, 0, 2], [0, 2, 1, 2], [1, 2, 2, 2],
    [2, 2, 2, 1], [2, 1, 2, 0], [2, 0, 1, 0], [1, 0, 0, 0],
  ]) msl.edges[eBetween(Psl, r1, c1, r2, c2)] = 1;
  const infoSl = analyseBoard(Psl, msl, { solved: false, autoX: false, autoShade: false });
  assert.equal(infoSl.earlyLoops.size, 0, 'single closed loop with 1 missed clue should not paint whole loop red');
  assert.deepEqual(infoSl.slitherState, ['done', 'done', 'done', 'done', 'bad']);

  // 2. Adding an unrelated extra segment outside the closed loop -> loop MUST turn red (premature closed loop)
  const mslExtra = emptyMarks(Psl);
  mslExtra.edges.set(msl.edges);
  mslExtra.edges[eBetween(Psl, 3, 2, 3, 3)] = 1;
  const infoExtra = analyseBoard(Psl, mslExtra, { solved: false, autoX: false, autoShade: false });
  assert.equal(infoExtra.earlyLoops.size, 8, 'closed loop with extra segments outside must always highlight the loop red');
  assert.equal(infoExtra.slitherState[4], '', 'extra-segment mini-loop must not spam untouched clues red');

  // 3. Premature mini-loop missing 4+ clues -> highlight the mini-loop red, NOT all untouched clues
  const Pmini = compile({
    name: 'cl_mini', rows: 5, cols: 5, clues: [],
    slither: [
      { r: 0, c: 0, n: 2 },
      { r: 0, c: 3, n: 2 }, { r: 1, c: 3, n: 2 }, { r: 2, c: 3, n: 2 }, { r: 3, c: 3, n: 2 },
    ],
  });
  const mmini = emptyMarks(Pmini);
  for (const [r1, c1, r2, c2] of [[0, 0, 0, 1], [0, 1, 1, 1], [1, 1, 1, 0], [1, 0, 0, 0]]) {
    mmini.edges[eBetween(Pmini, r1, c1, r2, c2)] = 1;
  }
  const infoMini = analyseBoard(Pmini, mmini, { solved: false, autoX: false, autoShade: false });
  assert.equal(infoMini.earlyLoops.size, 4, 'mini-loop missing 4 clues must highlight the mini-loop red');
  assert.deepEqual(infoMini.slitherState, ['bad', '', '', '', ''], 'only locally broken clue (4 sides on 2) is bad; untouched clues stay calm');

  // 4. Masyu: single closed loop missing 1 circle -> highlight only that circle, not the loop
  const Pma = compile({
    name: 'cl_ma', rows: 4, cols: 4,
    clues: [
      { r: 0, c: 0, t: 'B' }, { r: 0, c: 2, t: 'B' },
      { r: 2, c: 0, t: 'B' }, { r: 2, c: 2, t: 'B' },
      { r: 3, c: 3, t: 'W' }, // unvisited!
    ],
  });
  const mma = emptyMarks(Pma);
  for (const [r1, c1, r2, c2] of [
    [0, 0, 0, 1], [0, 1, 0, 2], [0, 2, 1, 2], [1, 2, 2, 2],
    [2, 2, 2, 1], [2, 1, 2, 0], [2, 0, 1, 0], [1, 0, 0, 0],
  ]) mma.edges[eBetween(Pma, r1, c1, r2, c2)] = 1;
  const infoMa = analyseBoard(Pma, mma, { solved: false, autoX: false, autoShade: false });
  assert.equal(infoMa.earlyLoops.size, 0, 'Masyu single closed loop missing 1 circle should not paint whole loop red');
  assert.deepEqual(infoMa.clueState, ['', '', '', '', 'bad']);

  // 5. Simple Loop (fullBoard): single closed loop skipping 2 dots -> ring those 2 dots, not the loop
  const Pfb = compile({ name: 'cl_fb', rows: 4, cols: 4, clues: [], fullBoard: true });
  const mfb = emptyMarks(Pfb);
  // Loop visiting 14 of 16 dots, skipping (3,2) and (3,3)
  for (const [r1, c1, r2, c2] of [
    [0, 0, 0, 1], [0, 1, 0, 2], [0, 2, 0, 3], [0, 3, 1, 3],
    [1, 3, 2, 3], [2, 3, 2, 2], [2, 2, 1, 2], [1, 2, 1, 1],
    [1, 1, 2, 1], [2, 1, 3, 1], [3, 1, 3, 0], [3, 0, 2, 0],
    [2, 0, 1, 0], [1, 0, 0, 0],
  ]) mfb.edges[eBetween(Pfb, r1, c1, r2, c2)] = 1;
  const infoFb = analyseBoard(Pfb, mfb, { solved: false, autoX: false, autoShade: false });
  assert.equal(infoFb.earlyLoops.size, 0, 'Simple Loop skipping 2 dots should ring those dots instead of turning the whole loop red');
  assert.deepEqual([...infoFb.trappedCells].sort((a, b) => a - b), [14, 15]);

  // 6. Corral: premature 1x1 mini-loop missing 4 Corral clues highlights only the mini-loop, not untouched clues
  const PkrMini = compile({
    name: 'cl_kr_mini', rows: 5, cols: 5, clues: [],
    corral: [
      { r: 0, c: 3, n: 3 }, { r: 1, c: 3, n: 3 }, { r: 2, c: 3, n: 3 }, { r: 3, c: 3, n: 3 },
    ],
  });
  const mkrMini = emptyMarks(PkrMini);
  for (const [r1, c1, r2, c2] of [[0, 0, 0, 1], [0, 1, 1, 1], [1, 1, 1, 0], [1, 0, 0, 0]]) {
    mkrMini.edges[eBetween(PkrMini, r1, c1, r2, c2)] = 1;
  }
  const infoKrMini = analyseBoard(PkrMini, mkrMini, { solved: false, autoX: false, autoShade: false });
  assert.equal(infoKrMini.earlyLoops.size, 4, 'Corral mini-loop missing 4 clues highlights the mini-loop');
  assert.deepEqual(infoKrMini.corralState, ['', '', '', ''], 'untouched Corral clues stay calm on a mini-loop');

  // 7. Water Walk: unvisitable numbered land circle (< 2 open exits) flags bad mid-solve & on closed loop
  const Pww = compile({
    name: 'cl_ww', rows: 3, cols: 3, clues: [],
    waterwalk: [{ r: 0, c: 0, n: 2 }],
  });
  const mww = emptyMarks(Pww);
  mww.edges[eBetween(Pww, 0, 0, 0, 1)] = 2;
  assert.deepEqual(waterwalkStates(Pww, mww), ['bad'], 'numbered Water Walk circle with < 2 open exits must flag bad');
});

test('Board.render skips anchored hint-face-in/out overlays on faces already shaded that color', () => {
  const P = compile({ name: 'hint_face_dedup', rows: 4, cols: 4, clues: [] });
  let mockLayers = null;
  const makeLayer = (name) => {
    let html = '';
    return {
      name,
      children: [],
      replaceChildren() {},
      get innerHTML() { return html; },
      set innerHTML(v) { html = v; },
    };
  };
  const mockEl = {
    addEventListener() {},
    removeEventListener() {},
    get innerHTML() { return ''; },
    set innerHTML(v) {
      if (!v) { mockLayers = null; return; }
      const names = ['faces', 'hint-under', 'dots', 'face-clues', 'segs', 'wave', 'overlay-clues', 'marks-top', 'face-hover', 'top-hover', 'col-labels', 'row-labels'];
      mockLayers = new Map(names.map((n) => [n, makeLayer(n)]));
    },
    get firstElementChild() {
      if (!mockLayers) return null;
      return { querySelector: (sel) => mockLayers.get(/\[data-layer="([^"]+)"\]/.exec(sel)?.[1]) || null };
    },
  };
  const board = new Board(mockEl, { onEdge() {}, onFace() {} });
  board.setPuzzle(P);
  const marks = emptyMarks(P);
  // Pre-shade face 0 Inside (1) and face 3 Outside (2); leave faces 1, 4 unshaded (0).
  marks.faces[0] = 1;
  marks.faces[3] = 2;
  // Mount static SVG once so subsequent renders patch individual layers.
  board.render(marks, analyseBoard(P, marks, { solved: false }), null);

  // 1. Anchored hint: face 0 (already Inside) and face 3 (already Outside) must NOT get double-stacked hint-face overlays,
  //    while unshaded faces 1 (in) and 4 (out) and target face 2 (ghost-face-in) MUST still render.
  board.render(marks, analyseBoard(P, marks, { solved: false }), {
    faces: { anchored: true, in: [0, 1], out: [3, 4] },
    targets: { faceIn: [2] },
  });
  const anchoredHtml = mockLayers.get('hint-under').innerHTML;
  assert.equal((anchoredHtml.match(/class="hint-face-in"/g) || []).length, 1, 'already-Inside face 0 must not get a duplicate hint-face-in rect');
  assert.equal((anchoredHtml.match(/class="hint-face-out"/g) || []).length, 1, 'already-Outside face 3 must not get a duplicate hint-face-out rect');
  assert.equal((anchoredHtml.match(/class="ghost-face-in"/g) || []).length, 1, 'target ghost-face-in must still render');

  // 2. Auto-Shade OFF (blank marks.faces): all anchored hint faces still render dashed previews.
  const blankMarks = emptyMarks(P);
  board.render(blankMarks, analyseBoard(P, blankMarks, { solved: false }), {
    faces: { anchored: true, in: [0, 1], out: [3, 4] },
  });
  const blankHtml = mockLayers.get('hint-under').innerHTML;
  assert.equal((blankHtml.match(/class="hint-face-in"/g) || []).length, 2, 'unshaded board must render all hint-face-in previews');
  assert.equal((blankHtml.match(/class="hint-face-out"/g) || []).length, 2, 'unshaded board must render all hint-face-out previews');

  // 3. Relative Side A / Side B (not anchored, no face targets): never filtered out even if marks.faces is shaded.
  board.render(marks, analyseBoard(P, marks, { solved: false }), {
    faces: { anchored: false, in: [0, 1], out: [3, 4] },
  });
  const relHtml = mockLayers.get('hint-under').innerHTML;
  assert.equal((relHtml.match(/class="hint-face-a"/g) || []).length, 2, 'relative Side A overlays must not be filtered by marks.faces');
  assert.equal((relHtml.match(/class="hint-face-b"/g) || []).length, 2, 'relative Side B overlays must not be filtered by marks.faces');
});

test('Board.render mounts the soft Outside perimeter rim on Innie & Outie boards only', () => {
  let html = '';
  const mockEl = {
    addEventListener() {},
    removeEventListener() {},
    get innerHTML() { return html; },
    set innerHTML(v) { html = v; },
    get firstElementChild() { return null; },
  };
  const board = new Board(mockEl, { onEdge() {}, onFace() {} });

  const pIio = compile({ name: 'iio_rim', rows: 4, cols: 4, clues: [], innieoutie: [{ r: 0, c: 0, t: 'O' }, { r: 1, c: 1, t: 'I' }] });
  const mIio = emptyMarks(pIio);
  board.setPuzzle(pIio);
  board.render(mIio, analyseBoard(pIio, mIio, { solved: false }), null);
  assert.ok(html.includes('class="iio-moat"'), 'Innie & Outie board must render soft Outside perimeter rim');
  assert.ok(html.includes('id="iio-moat-t"'), 'Innie & Outie board must include soft moat gradient defs');

  const pMasyu = compile({ name: 'masyu_no_rim', rows: 4, cols: 4, clues: [{ r: 1, c: 1, t: 'W' }] });
  const mMasyu = emptyMarks(pMasyu);
  board.setPuzzle(pMasyu);
  board.render(mMasyu, analyseBoard(pMasyu, mMasyu, { solved: false }), null);
  assert.equal(html.includes('class="iio-moat"'), false, 'non-Innie & Outie board must not render Outside moat');
});
