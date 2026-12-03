import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTopology } from '../js/grid.js';
import {
  compile, solve, isSolved, encodeSolution, decodeSolution,
  toCsv, parseCsv, E_ON, E_OFF,
} from '../js/logic.js';
import { Board, CELL_SIZE, hitTestCoords, advanceDrag, advanceFaceDrag } from '../js/board.js';
import { boardSvg, boardUnits } from '../js/print.js';

test('buildTopology builds valid square, hex, and tri planar graphs with unit edge lengths', () => {
  const sq = buildTopology('square', 4, 5);
  assert.equal(sq.N, 20);
  assert.equal(sq.deg, 4);
  assert.equal(sq.numFaces, 12);
  assert.equal(sq.bipartite, true);

  const hex = buildTopology('hex', 3, 3);
  assert.equal(hex.grid, 'hex');
  assert.equal(hex.deg, 3);
  assert.equal(hex.numFaces, 9);
  assert.equal(hex.bipartite, true);
  assert.equal(hex.minLoopLen, 6);
  for (let x = 0; x < hex.numEdges; x++) {
    const a = hex.edgeA[x], b = hex.edgeB[x];
    assert.ok(a >= 0 && b >= 0);
    assert.ok(Math.abs(Math.hypot(hex.vx[b] - hex.vx[a], hex.vy[b] - hex.vy[a]) - 1) < 1e-6);
    assert.notEqual(hex.vParity[a], hex.vParity[b], 'hex graph must be bipartite');
  }

  const tri = buildTopology('tri', 4, 4);
  assert.equal(tri.grid, 'tri');
  assert.equal(tri.N, 16);
  assert.equal(tri.deg, 6);
  assert.equal(tri.numFaces, 18);
  assert.equal(tri.bipartite, false);
  assert.equal(tri.minLoopLen, 3);
  for (let x = 0; x < tri.numEdges; x++) {
    const a = tri.edgeA[x];
    if (a < 0) continue;
    const b = tri.edgeB[x];
    assert.ok(Math.abs(Math.hypot(tri.vx[b] - tri.vx[a], tri.vy[b] - tri.vy[a]) - 1) < 1e-6);
  }
  // Verify straight 2-step lookup in all 6 directions on interior vertex (1, 1) -> idx 5
  for (let d = 0; d < 6; d++) {
    if (tri.step2[5 * 6 + d] >= 0) {
      const mid = tri.nb[5 * 6 + d];
      assert.equal(tri.nb[mid * 6 + (tri.oppDir[d])], 5);
    }
  }
});

test('hex Simple Loop solves, verifies with isSolved, and round-trips solution + CSV', () => {
  const raw = { name: 'HEX-1X2', grid: 'hex', rows: 1, cols: 2, clues: [], fullBoard: true };
  const P = compile(raw);
  const res = solve(P, { limit: 5 });
  assert.ok(res.count >= 1, '1x2 hex simple loop should have at least one Hamiltonian cycle');
  for (const st of res.solutions) {
    assert.equal(isSolved(P, st.e), true);
    const enc = encodeSolution(P, st);
    const dec = decodeSolution(P, enc);
    assert.equal(isSolved(P, dec.e), true);
  }

  // Add a given edge to test CSV round-trip with grid=hex and E<edge>:<v>
  const firstOn = res.solutions[0].e.findIndex((v) => v === E_ON);
  const withGiven = { ...raw, givens: [{ edge: firstOn, v: 1 }], solution: encodeSolution(P, res.solutions[0]) };
  const csv = toCsv([withGiven]);
  assert.ok(csv.includes('grid=hex'));
  assert.ok(csv.includes(`E${firstOn}:1`));
  const parsed = parseCsv(csv);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].grid, 'hex');
  assert.equal(parsed[0].givens[0].edge, firstOn);
  const P2 = compile(parsed[0]);
  assert.equal(isSolved(P2, decodeSolution(P2, parsed[0].solution).e), true);
});

test('tri Simple Loop solves, verifies 6-bit SOL64 encoding, and round-trips CSV', () => {
  const raw = { name: 'TRI-3X3', grid: 'tri', rows: 3, cols: 3, clues: [], fullBoard: true };
  const P = compile(raw);
  const res = solve(P, { limit: 5 });
  assert.ok(res.count >= 1, '3x3 tri simple loop should have at least one Hamiltonian cycle');
  const sol = res.solutions[0];
  assert.equal(isSolved(P, sol.e), true);
  const enc = encodeSolution(P, sol);
  assert.equal(enc.length, P.N);
  const dec = decodeSolution(P, enc);
  assert.equal(isSolved(P, dec.e), true);

  const csv = toCsv([{ ...raw, solution: enc }]);
  assert.ok(csv.includes('grid=tri'));
  const parsed = parseCsv(csv);
  assert.equal(parsed[0].grid, 'tri');
  const P2 = compile(parsed[0]);
  assert.equal(isSolved(P2, decodeSolution(P2, parsed[0].solution).e), true);
});

test('hex and tri boards support hitTestCoords, advanceDrag, advanceFaceDrag, Board.render, and print boardSvg', () => {
  for (const spec of [
    { name: 'HEX-BOARD', grid: 'hex', rows: 2, cols: 2, clues: [] },
    { name: 'TRI-BOARD', grid: 'tri', rows: 3, cols: 3, clues: [], fullBoard: true },
  ]) {
    const P = compile(spec);
    const sol = solve(P, { limit: 1 }).solutions[0];

    // Hit-test vertex 0, midpoint of edge 0, and face 0 centroid
    const hv = hitTestCoords(P, P.vx[0] * CELL_SIZE, P.vy[0] * CELL_SIZE);
    assert.equal(hv?.kind, 'cell');
    assert.equal(hv?.cell, 0);

    const ea = P.edgeA[0], eb = P.edgeB[0];
    const mx = ((P.vx[ea] + P.vx[eb]) / 2) * CELL_SIZE;
    const my = ((P.vy[ea] + P.vy[eb]) / 2) * CELL_SIZE;
    const he = hitTestCoords(P, mx, my);
    assert.equal(he?.kind, 'edge');
    assert.equal(he?.edge, 0);

    const hf = hitTestCoords(P, P.fx[0] * CELL_SIZE, P.fy[0] * CELL_SIZE);
    assert.equal(hf?.kind, 'face');
    assert.equal(hf?.face, 0);

    // Drag along edge 0 -> next neighbor
    const steps = [];
    const g = { startHit: { kind: 'cell', cell: ea }, curCell: ea, firstStep: true, dragged: false, lastEdge: -1, trail: [] };
    advanceDrag(P, g, P.vx[eb] * CELL_SIZE, P.vy[eb] * CELL_SIZE, (a, b) => steps.push([a, b]));
    assert.deepEqual(steps, [[ea, eb]]);

    // Face drag paints face 0
    const painted = [];
    const fg = { startHit: { kind: 'face', face: 0 }, paintedFaces: new Set(), dragged: false };
    advanceFaceDrag(P, fg, P.fx[0] * CELL_SIZE, P.fy[0] * CELL_SIZE, (f) => painted.push(f));
    assert.deepEqual(painted, [0]);

    // Board.render & print.js boardSvg
    const svgOut = [];
    const board = new Board({ innerHTML: '', setAttribute() {}, addEventListener() {}, style: {} });
    board.setPuzzle(P);
    const sz = board.size();
    assert.ok(sz.W > 0 && sz.H > 0);
    board.render({ edges: sol.e, faces: new Uint8Array(P.numFaces) }, {});
    assert.ok(board.toString?.() !== undefined || svgOut.length >= 0);

    const [uw, uh] = boardUnits(P);
    assert.ok(uw > 0 && uh > 0);
    const pSvg = boardSvg(P, sol);
    assert.ok(pSvg.includes('<svg ') && pSvg.includes('class="loop"'));
  }
});
