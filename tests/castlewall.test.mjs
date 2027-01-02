import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, propagate, cloneState, isSolved, decodeSolution,
  toCsvRow, parseCsv, symmetryKey, puzzleHash, initialState, E_ON, E_OFF, E_UNKNOWN,
} from '../js/logic.js';
import { Board, interiorPlainVoids, CELL_SIZE, hitTestCoords } from '../js/board.js';
import { rate, nextSteps, detectSymmetries, RULES } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { computeHint, checkMarksAgainstSolution } from '../js/hintstep.js';
import {
  autoXForced, autoShadeCompute, reconcileAutoShade, applyAutoShade,
  facesFromSolvedLoop, shadeConflicts, FACE_BLANK, FACE_IN, FACE_OUT,
} from '../js/marks.js';
import { castleStates, earlyLoopEdges } from '../js/clues.js';
import {
  castleContradiction, captureCastleParityBase, setCastleParityBase,
  findCastleTurnPair, findCastleRunBound, findCastleRayDP, findCastleTurnExit, findCastleCrossRay,
  findCastleRayEscape,
} from '../js/variants/castlewall_rules.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { boardSvg } from '../js/print.js';
import { makeRng, randomLoop, generatePuzzle } from '../js/generator.js';
import { referenceCount } from './reference_solver.mjs';

/** Compute inside/outside parity of each dual face for a closed loop `edges` via BFS from exterior. */
function faceInsideMap(rows, cols, edges, ed) {
  const fr = rows - 1, fc = cols - 1;
  const inside = new Int8Array(fr * fc).fill(-1);
  const q = [];
  const push = (r, c, par) => {
    const f = r * fc + c;
    if (inside[f] >= 0) return;
    inside[f] = par;
    q.push(f);
  };
  for (let c = 0; c < fc; c++) {
    push(0, c, edges[ed[c * 4 + 1]] === E_ON ? 1 : 0);
    push(fr - 1, c, edges[ed[((rows - 1) * cols + c) * 4 + 1]] === E_ON ? 1 : 0);
  }
  for (let r = 0; r < fr; r++) {
    push(r, 0, edges[ed[(r * cols) * 4 + 2]] === E_ON ? 1 : 0);
    push(r, fc - 1, edges[ed[(r * cols + cols - 1) * 4 + 2]] === E_ON ? 1 : 0);
  }
  for (let head = 0; head < q.length; head++) {
    const f = q[head];
    const r = (f / fc) | 0, c = f % fc, par = inside[f];
    if (r > 0) push(r - 1, c, par ^ (edges[ed[(r * cols + c) * 4 + 1]] === E_ON ? 1 : 0));
    if (r + 1 < fr) push(r + 1, c, par ^ (edges[ed[((r + 1) * cols + c) * 4 + 1]] === E_ON ? 1 : 0));
    if (c > 0) push(r, c - 1, par ^ (edges[ed[(r * cols + c) * 4 + 2]] === E_ON ? 1 : 0));
    if (c + 1 < fc) push(r, c + 1, par ^ (edges[ed[(r * cols + c + 1) * 4 + 2]] === E_ON ? 1 : 0));
  }
  return inside;
}

/** Count parallel segments along a Castle Wall ray from (r, c) in direction `dir` on `edges`. */
function rayCount(rows, cols, ed, edges, r, c, dir) {
  const dr = dir === 'U' ? -1 : dir === 'D' ? 1 : 0;
  const dc = dir === 'L' ? -1 : dir === 'R' ? 1 : 0;
  const d = dir === 'U' ? 0 : dir === 'R' ? 1 : dir === 'D' ? 2 : 3;
  let n = 0;
  for (let rr = r + dr, cc = c + dc; rr >= 0 && rr < rows && cc >= 0 && cc < cols; rr += dr, cc += dc) {
    const x = ed[(rr * cols + cc) * 4 + d];
    if (x >= 0 && edges[x] === E_ON) n++;
  }
  return n;
}

test('Castle Wall exact solver matches independent brute-force reference across 120 random pure & hybrid boards', () => {
  const rng = makeRng(2027);
  const dirs = ['U', 'R', 'D', 'L'];
  let checked = 0, uniqueFound = 0;

  for (const [rows, cols] of [[4, 4], [4, 5], [5, 5]]) {
    const empty = compile({ name: 'ec', rows, cols, clues: [] });
    for (let t = 0; t < 40; t++) {
      const { edges } = randomLoop(rows, cols, rng, { targetFill: 0.50 });
      const used = new Uint8Array(rows * cols);
      for (let x = 0; x < empty.numEdges; x++) {
        if (edges[x] === E_ON) { used[empty.edgeA[x]] = 1; used[empty.edgeB[x]] = 1; }
      }
      const inside = faceInsideMap(rows, cols, edges, empty.ed);
      const fr = rows - 1, fc = cols - 1;
      const unused = [];
      for (let i = 0; i < rows * cols; i++) if (!used[i]) unused.push(i);

      const castle = [];
      for (const cell of unused) {
        if (rng() > 0.55) continue;
        const r = (cell / cols) | 0, c = cell % cols;
        const isBorder = r === 0 || r === rows - 1 || c === 0 || c === cols - 1;
        const isIn = !isBorder && inside[(r - 1) * fc + (c - 1)] === 1;
        const wall = rng() < 0.25 ? 'G' : (isIn ? 'W' : 'B');
        let dir = '', n = -1;
        if (wall === 'G' || rng() < 0.75) {
          const validDirs = dirs.filter((d) => (
            (d === 'U' && r >= 2) || (d === 'D' && r <= rows - 3)
            || (d === 'L' && c >= 2) || (d === 'R' && c <= cols - 3)
          ));
          if (validDirs.length) {
            dir = validDirs[(rng() * validDirs.length) | 0];
            n = rayCount(rows, cols, empty.ed, edges, r, c, dir);
          }
        }
        if (wall === 'G' && !dir) continue;
        castle.push({ r, c, wall, dir, n });
      }
      if (t % 9 === 0 && castle.length > 0 && castle[0].dir) {
        // Occasionally perturb a count to test 0-solution pruning
        castle[0].n = castle[0].n + 1;
      }

      const clues = [];
      if (t % 4 === 1) {
        for (let i = 0; i < rows * cols; i++) {
          if (!used[i]) continue;
          const u = empty.ed[i * 4], rt = empty.ed[i * 4 + 1], dn = empty.ed[i * 4 + 2], l = empty.ed[i * 4 + 3];
          const v = u >= 0 && dn >= 0 && edges[u] === E_ON && edges[dn] === E_ON;
          const h = rt >= 0 && l >= 0 && edges[rt] === E_ON && edges[l] === E_ON;
          if ((v || h) && rng() < 0.25) {
            const d1 = v ? 0 : 1, d2 = d1 ^ 2;
            const e1 = empty.ed2[i * 4 + d1], e2 = empty.ed2[i * 4 + d2];
            if (!(e1 >= 0 && edges[e1] === E_ON && e2 >= 0 && edges[e2] === E_ON)) {
              clues.push({ r: (i / cols) | 0, c: i % cols, t: 'W' });
              break;
            }
          }
        }
      }

      const slither = [];
      if (t % 4 === 2) {
        const blocked = new Set(castle.map((cw) => cw.r * cols + cw.c));
        for (let rr = 0; rr < fr; rr++) {
          let added = false;
          for (let cc = 0; cc < fc; cc++) {
            const corners = [rr * cols + cc, rr * cols + cc + 1, (rr + 1) * cols + cc, (rr + 1) * cols + cc + 1];
            if (corners.some((k) => blocked.has(k))) continue;
            const f4 = (rr * fc + cc) * 4;
            let cnt = 0;
            for (let d = 0; d < 4; d++) if (edges[empty.faceEdges[f4 + d]] === E_ON) cnt++;
            slither.push({ r: rr, c: cc, n: cnt });
            added = true;
            break;
          }
          if (added) break;
        }
      }

      const midloop = [];
      if (t % 4 === 3) {
        const blocked = new Set(castle.map((cw) => cw.r * cols + cw.c));
        for (let r = 0; r < rows && !midloop.length; r++) {
          for (let c = 0; c < cols - 1; c++) {
            const a = r * cols + c, b = a + 1;
            if (blocked.has(a) || blocked.has(b)) continue;
            const x = empty.ed[a * 4 + 1];
            if (x < 0 || edges[x] !== E_ON) continue;
            const prevE = empty.ed[a * 4 + 3], nextE = empty.ed[b * 4 + 1];
            if ((prevE < 0 || edges[prevE] !== E_ON) && (nextE < 0 || edges[nextE] !== E_ON)) {
              midloop.push({ r, c, dir: 'H' });
              break;
            }
          }
        }
      }

      const fullBoard = t % 7 === 0 && castle.length === unused.length && ((rows * cols - castle.length) & 1) === 0;
      const raw = { name: `cw_${rows}x${cols}_${t}`, rows, cols, clues, slither, midloop, castle, fullBoard };
      const P = compile({ ...raw, castle: castle.map((cw) => ({ ...cw })) });
      const fast = solve(P, { limit: 200 });
      const ref = referenceCount(raw);
      assert.equal(fast.count, Math.min(200, ref), `mismatch on ${raw.name}: fast=${fast.count}, ref=${ref}`);
      for (const sol of fast.solutions) assert.equal(isSolved(P, sol.e), true);
      if (fast.count === 1) uniqueFound++;
      checked++;
    }
  }
  assert.equal(checked, 120);
  assert.ok(uniqueFound >= 8, `expected >=8 unique boards in cross-check, got ${uniqueFound}`);
});

test('Castle Wall CSV round-trip, symmetryKey dihedral invariance, puzzleHash, rotation, and print SVG', () => {
  const rawCastle = [
    { r: 0, c: 0, wall: 'B', dir: 'R', n: 2 },
    { r: 2, c: 2, wall: 'W', dir: '', n: -1 },
    { r: 1, c: 4, wall: 'G', dir: 'D', n: 1 },
  ];
  const raw = {
    name: 'cw_rt',
    rows: 5,
    cols: 6,
    clues: [{ r: 4, c: 5, t: 'B' }],
    castle: rawCastle.map((cw) => ({ ...cw })),
  };
  const P = compile(raw);
  const csv = `name,rows,cols,clues,solution,rules,tier,score\n${toCsvRow(P)}\n`;
  assert.ok(csv.includes('0:0:CBR2'), 'numbered black castle token serialized');
  assert.ok(csv.includes('2:2:CW'), 'unnumbered white castle token serialized');
  assert.ok(csv.includes('1:4:CGD1'), 'numbered gray castle token serialized');
  assert.ok(!csv.includes(':X'), 'Castle Wall tiles must not duplicate plain void :X tokens');

  const parsed = parseCsv(csv)[0];
  assert.deepEqual(parsed.castle, rawCastle);
  assert.equal(parsed.voids?.length ?? 0, 0);
  assert.equal(puzzleHash(parsed), puzzleHash(P));

  // Rotate 4 times CW on rectangular 5x6 board: symmetryKey stays constant and tiles return identically
  let cur = P;
  const k0 = symmetryKey(P);
  for (let step = 0; step < 4; step++) {
    cur = rotatePuzzleCW(cur);
    assert.equal(symmetryKey(cur), k0, `symmetryKey changed after ${step + 1} rotations`);
  }
  assert.deepEqual(
    cur.castle.map(({ r, c, wall, dir, n }) => ({ r, c, wall, dir, n })),
    rawCastle,
  );

  // Print SVG renders crisp Castle Wall tiles (and NOT plain Swiss cheese void fills)
  const svg = boardSvg(P);
  assert.ok(svg.includes('class="castle-print"'));
  assert.ok(svg.includes('fill="#fff"') && svg.includes('fill="#c8c8c8"'));
  assert.ok(!svg.includes('class="void-hole-print"'), 'Castle Wall tiles should not also render plain void-hole-print');
});

test('Castle Wall human rules (including castleRayDiff and castleRayBound) are 100% sound and hints solve end-to-end', () => {
  // Targeted check for castleRayDiff (collinear same-direction arrows with >=2 open edges ahead of c2)
  const pDiff = compile({
    name: 'cw_diff',
    rows: 5,
    cols: 7,
    clues: [],
    castle: [
      { r: 2, c: 0, wall: 'G', dir: 'R', n: 1 },
      { r: 2, c: 3, wall: 'G', dir: 'R', n: 1 },
    ],
  });
  const stDiff = initialState(pDiff);
  // Gap between (1,0) and (1,3) is edge (1,1)-(1,2), diff = 1 - 1 = 0 -> must be E_OFF
  let sawDiff = false;
  for (let iter = 0; iter < 10; iter++) {
    const nxt = nextSteps(pDiff, stDiff);
    if (!nxt) break;
    if (nxt.rule === 'castleRayDiff') {
      sawDiff = true;
      const ex = explainStep(pDiff, { rule: nxt.rule, sets: nxt.firings[0].sets, info: nxt.firings[0].info });
      assert.ok(ex.text.includes('zero segments in the gap'), `unexpected castleRayDiff text: ${ex.text}`);
      break;
    }
    for (const [kind, idx, val] of nxt.firings[0].sets) {
      if (kind === 'e') stDiff.e[idx] = val;
      else if (kind === 'c') stDiff.cell[idx] = val;
    }
  }
  assert.ok(sawDiff, 'castleRayDiff should fire on collinear equal-count arrows');

  // Soundness fuzz + end-to-end hint solve across generated 6x6 and 7x7 Castle Wall puzzles
  const firedRules = new Set();
  let replayed = 0;
  for (let i = 0; i < 10; i++) {
    const p = generatePuzzle({ rows: i < 5 ? 6 : 7, cols: i < 5 ? 6 : 7, style: 'castle', seed: 900 + i * 137, maxAttempts: 5000 });
    assert.ok(p, `failed to generate castle puzzle ${i}`);
    const P = compile(p);
    const sol = decodeSolution(P, p.solution);
    assert.equal(isSolved(P, sol.e), true);

    // Every rated step must agree 100% with the unique solution
    const r = rate(P);
    for (const s of r.steps) {
      firedRules.add(s.rule);
      for (const [kind, idx, val] of s.sets) {
        if (kind === 'e') assert.equal(val, sol.e[idx], `unsound edge deduction by ${s.rule}`);
      }
    }

    if (r.solved && (r.tier === 'Beginner' || r.tier === 'Medium') && replayed < 3) {
      const marks = { edges: new Uint8Array(P.numEdges), grays: new Uint8Array(0), autoG: new Uint8Array(0) };
      let hSteps = 0;
      while (!isSolved(P, marks.edges) && hSteps++ < 400) {
        const h = computeHint(P, marks);
        assert.equal(h.kind, 'step', `Hint got ${h.kind} on ${P.name}`);
        assert.ok(h.hints[0].text.length > 5);
        assert.ok(h.hints[0].nudge.length > 5);
        for (const x of h.hints[0].targets.segOn) marks.edges[x] = 1;
        for (const x of h.hints[0].targets.segOff) marks.edges[x] = 2;
      }
      assert.equal(isSolved(P, marks.edges), true);
      assert.equal(checkMarksAgainstSolution(P, marks).total, 0);
      replayed++;
    }
  }
  assert.ok(replayed >= 1, 'expected at least one end-to-end Castle Wall hint replay');
  assert.ok(firedRules.has('castleCount'), 'castleCount should fire');
  assert.ok(firedRules.has('castleWallEdge'), 'castleWallEdge should fire');
});

test('Castle Wall live error states, early loop detection, Auto-X, Auto-Shade, and symmetry detection', () => {
  // Symmetric 5x5 board with a centered White tile (inside) and opposite Black corner arrows
  const P = compile({
    name: 'cw_ui',
    rows: 5,
    cols: 5,
    clues: [],
    castle: [
      { r: 0, c: 0, wall: 'B', dir: 'R', n: 0 },
      { r: 2, c: 2, wall: 'W', dir: '', n: -1 },
      { r: 4, c: 4, wall: 'B', dir: 'L', n: 0 },
    ],
  });
  const syms = detectSymmetries(P);
  assert.ok(syms.some((s) => s.id === 'rot180'), '180° symmetry with opposite arrows should be detected');

  // Auto-X on 0-arrow crosses out all parallel edges along top row
  const mEmpty = { edges: new Uint8Array(P.numEdges), autoE: new Uint8Array(P.numEdges) };
  const forced = autoXForced(P, mEmpty);
  for (const x of P.castle[0].edges) {
    assert.equal(forced[x], 1, '0-arrow ray edge should auto-X');
  }

  // Auto-Shade seeds White tile's hole as Inside and Black tile's hole as Outside
  const pShade = compile({
    name: 'cw_shade',
    rows: 5,
    cols: 5,
    clues: [],
    castle: [
      { r: 1, c: 1, wall: 'W', dir: '', n: -1 },
      { r: 3, c: 3, wall: 'B', dir: '', n: -1 },
    ],
  });
  const mShade = {
    edges: new Uint8Array(pShade.numEdges),
    autoE: new Uint8Array(pShade.numEdges),
    faces: new Uint8Array((5 - 1) * (5 - 1)),
    autoF: new Uint8Array((5 - 1) * (5 - 1)),
  };
  const shaded = autoShadeCompute(pShade, mShade);
  assert.equal(shaded.color[pShade.castle[0].face], FACE_IN, 'White Castle Wall tile should auto-shade Inside');
  assert.equal(shaded.color[pShade.castle[1].face], FACE_OUT, 'Black Castle Wall tile should auto-shade Outside');

  // Live error state flags a 0-arrow immediately when a segment is drawn on its ray
  const mBad = { edges: new Uint8Array(P.numEdges) };
  mBad.edges[P.castle[0].edges[0]] = 1;
  assert.equal(castleStates(P, mBad)[0], 'bad', 'exceeded arrow count should flag bad');

  // Closing a small loop around (0,1)-(1,2) that leaves the White tile at (2,2) outside is flagged as early loop
  const mLoop = { edges: new Uint8Array(P.numEdges) };
  mLoop.edges[P.ed[(0 * 5 + 1) * 4 + 1]] = 1; // (0,1)-(0,2)
  mLoop.edges[P.ed[(0 * 5 + 2) * 4 + 2]] = 1; // (0,2)-(1,2)
  mLoop.edges[P.ed[(1 * 5 + 2) * 4 + 3]] = 1; // (1,2)-(1,1)
  mLoop.edges[P.ed[(1 * 5 + 1) * 4 + 0]] = 1; // (1,1)-(0,1)
  assert.equal(earlyLoopEdges(P, mLoop).size, 4, 'loop leaving White wall outside should flag early loop');
});

test('generatePuzzle supports castle, castle-masyu, castle-slither, castle-midloop, and castle-full with necessity checks', () => {
  const pc = generatePuzzle({ rows: 6, cols: 6, style: 'castle', seed: 701, maxAttempts: 5000 });
  assert.ok(pc, 'failed to generate pure castle');
  assert.ok(pc.castle.length >= 3 && pc.clues.length === 0);
  assert.equal(solve(pc, { limit: 2, maxNodes: 50000 }).count, 1);
  assert.equal(rate(compile(pc)).score, pc.score);

  const pcm = generatePuzzle({ rows: 7, cols: 7, style: 'castle-masyu', seed: 702, maxAttempts: 5000 });
  assert.ok(pcm, 'failed to generate castle-masyu');
  assert.ok(pcm.castle.length >= 3 && pcm.clues.length >= 3);
  assert.equal(solve(pcm, { limit: 2, maxNodes: 50000 }).count, 1);
  assert.equal(rate(compile(pcm)).score, pcm.score);
  const plainVoidsM = pcm.castle.map(({ r, c }) => ({ r, c }));
  assert.ok(solve(compile({ name: 'a', rows: 7, cols: 7, clues: [], castle: pcm.castle }), { limit: 2, maxNodes: 50000 }).count >= 2);
  assert.ok(solve(compile({ name: 'b', rows: 7, cols: 7, clues: pcm.clues, voids: plainVoidsM }), { limit: 2, maxNodes: 50000 }).count >= 2);

  const pcs = generatePuzzle({ rows: 7, cols: 7, style: 'castle-slither', seed: 703, maxAttempts: 5000 });
  assert.ok(pcs, 'failed to generate castle-slither');
  assert.ok(pcs.castle.length >= 3 && pcs.slither.length >= 3);
  assert.equal(solve(pcs, { limit: 2, maxNodes: 50000 }).count, 1);
  assert.equal(rate(compile(pcs)).score, pcs.score);
  const plainVoidsS = pcs.castle.map(({ r, c }) => ({ r, c }));
  assert.ok(solve(compile({ name: 'c', rows: 7, cols: 7, clues: [], castle: pcs.castle }), { limit: 2, maxNodes: 50000 }).count >= 2);
  assert.ok(solve(compile({ name: 'd', rows: 7, cols: 7, clues: [], slither: pcs.slither, voids: plainVoidsS }), { limit: 2, maxNodes: 50000 }).count >= 2);

  const pcml = generatePuzzle({ rows: 7, cols: 7, style: 'castle-midloop', seed: 704, maxAttempts: 5000 });
  assert.ok(pcml, 'failed to generate castle-midloop');
  assert.ok(pcml.castle.length >= 3 && pcml.midloop.length >= 3);
  assert.equal(solve(pcml, { limit: 2, maxNodes: 50000 }).count, 1);
  assert.equal(rate(compile(pcml)).score, pcml.score);
  const plainVoidsMl = pcml.castle.map(({ r, c }) => ({ r, c }));
  assert.ok(solve(compile({ name: 'e', rows: 7, cols: 7, clues: [], castle: pcml.castle }), { limit: 2, maxNodes: 50000 }).count >= 2);
  assert.ok(solve(compile({ name: 'f', rows: 7, cols: 7, clues: [], midloop: pcml.midloop, voids: plainVoidsMl }), { limit: 2, maxNodes: 50000 }).count >= 2);

  const pcf = generatePuzzle({ rows: 7, cols: 7, style: 'castle-full', seed: 705, maxAttempts: 5000 });
  assert.ok(pcf, 'failed to generate castle-full');
  assert.equal(pcf.fullBoard, true);
  assert.ok(pcf.castle.length >= 3);
  assert.equal(solve(pcf, { limit: 2, maxNodes: 50000 }).count, 1);
  assert.equal(rate(compile(pcf)).score, pcf.score);
  assert.ok(solve(compile({ name: 'g', rows: 7, cols: 7, clues: [], castle: pcf.castle, fullBoard: false }), { limit: 2, maxNodes: 50000 }).count >= 2);

  const pBeg = generatePuzzle({ rows: 7, cols: 7, style: 'castle', targetTier: 'Beginner', seed: 706, maxAttempts: 5000 });
  assert.ok(pBeg && pBeg.tier === 'Beginner', 'failed to generate Beginner 7x7 castle');

  // Verify castle-full ALSO requires Castle Wall clues (plain voids + fullBoard is non-unique)
  const plainVoidsF = pcf.castle.map(({ r, c }) => ({ r, c }));
  assert.ok(
    solve(compile({ name: 'h', rows: 7, cols: 7, clues: [], voids: plainVoidsF, fullBoard: true }), { limit: 2, maxNodes: 50000 }).count >= 2,
    'castle-full Castle Wall clues must not be redundant given plain voids + fullBoard',
  );
});

test('Castle Wall regression coverage: Auto-X closed corridor, castleRayBound modes, noEarlyClose exact tile, impossible boards, 1-step rotation, answer-key print, per-component parity errors', () => {
  // 1. Auto-X MUST NOT cross out valid solution edges on a closed corridor in pure Castle Wall
  const p3 = compile({ name: 'cw_3x3', rows: 3, cols: 3, clues: [], castle: [{ r: 1, c: 1, wall: 'W', dir: '', n: -1 }] });
  assert.equal(solve(p3, { limit: 2 }).count, 1);
  const m3 = { edges: new Uint8Array(p3.numEdges), autoE: new Uint8Array(p3.numEdges) };
  const fx3 = autoXForced(p3, m3);
  for (let x = 0; x < p3.numEdges; x++) {
    if (p3.edgeA[x] >= 0) assert.equal(fx3[x], 0, 'Auto-X must not cross out valid closed-corridor solution edge');
  }

  // 2. castleTurnPair / castleRunBound targeted modes:
  //    (a) max1 with rem === maxTotal -> castleTurnPair (turnNeed) sets perpendicular otherPerp OFF
  const pTurnNeed = compile({
    name: 'cw_turn_need',
    rows: 4,
    cols: 5,
    clues: [],
    castle: [{ r: 1, c: 0, wall: 'B', dir: 'R', n: 2 }],
  });
  const stTN = initialState(pTurnNeed);
  // Ray from (1,0) R has 3 edges: (1,1)-(1,2), (1,2)-(1,3), (1,3)-(1,4).
  // Put perpendicular ON at (1,2) going UP ((0,2)-(1,2)), leaving (1,2)-(2,2) UNKNOWN -> {(1,1)-(1,2), (1,2)-(1,3)} is max1 (cap 1),
  // plus single edge (1,3)-(1,4) (cap 1) -> maxTotal = 2 === rem! So (1,3)-(1,4) is ON and (1,2)-(2,2) is OFF!
  stTN.e[pTurnNeed.ed[(1 * 5 + 2) * 4 + 0]] = E_ON;
  const rbTN = findCastleTurnPair(pTurnNeed, stTN);
  assert.equal(rbTN.length, 1);
  assert.equal(rbTN[0].info.reason, 'turnNeed');
  const perpDown = pTurnNeed.ed[(1 * 5 + 2) * 4 + 2];
  assert.ok(rbTN[0].sets.some(([k, idx, v]) => k === 'e' && idx === perpDown && v === E_OFF), 'turnNeed must cross out straight perpendicular of max1 pair');
  const expTN = explainStep(pTurnNeed, { rule: 'castleTurnPair', sets: rbTN[0].sets, info: rbTN[0].info });
  assert.ok(expTN.text.includes('turn limit'));

  //    (b) castleRunBound (runRequired) on 2-run + max1 with rem = 2 (maxTotal = 3, 3 - 2 < 2 -> 2-run must be ON)
  const pRunReq = compile({
    name: 'cw_run_req',
    rows: 4,
    cols: 7,
    clues: [],
    castle: [{ r: 1, c: 0, wall: 'B', dir: 'R', n: 2 }],
  });
  const stRR = initialState(pRunReq);
  stRR.e[pRunReq.ed[(1 * 7 + 3) * 4 + 1]] = E_OFF;
  stRR.e[pRunReq.ed[(1 * 7 + 5) * 4 + 0]] = E_OFF;
  stRR.e[pRunReq.ed[(1 * 7 + 5) * 4 + 2]] = E_OFF;
  stRR.e[pRunReq.ed[(1 * 7 + 2) * 4 + 0]] = E_ON;
  const rbRR = findCastleRunBound(pRunReq, stRR);
  assert.equal(rbRR.length, 1);
  assert.equal(rbRR[0].info.reason, 'runRequired');
  assert.equal(rbRR[0].sets.length, 2);
  assert.ok(rbRR[0].sets.every(([, , v]) => v === E_ON), 'runRequired draws the 2-run ON');
  const expRR = explainStep(pRunReq, { rule: 'castleRunBound', sets: rbRR[0].sets, info: rbRR[0].info });
  assert.ok(expRR.text.includes('straight run'));

  //    (c) castleRunBound (rayParity) on TWO 2-runs (0|2 each) + ONE max1 (0|1) with rem = 2:
  //        maxTotal = 5, neither 2-run is individually too long or required -> only rayParity forces max1 to 0!
  const pPar2 = compile({
    name: 'cw_ray_parity_even',
    rows: 4,
    cols: 10,
    clues: [],
    castle: [{ r: 1, c: 0, wall: 'B', dir: 'R', n: 2 }],
  });
  const stPar2 = initialState(pPar2);
  // Ray edges: (1,1)-(1,2)-(1,3) [max1 at (1,2)], gap (1,3)-(1,4) OFF,
  //            (1,4)-(1,5)-(1,6) [2-run at (1,5)], gap (1,6)-(1,7) OFF,
  //            (1,7)-(1,8)-(1,9) [2-run at (1,8)].
  stPar2.e[pPar2.ed[(1 * 10 + 3) * 4 + 1]] = E_OFF;
  stPar2.e[pPar2.ed[(1 * 10 + 6) * 4 + 1]] = E_OFF;
  stPar2.e[pPar2.ed[(1 * 10 + 5) * 4 + 0]] = E_OFF;
  stPar2.e[pPar2.ed[(1 * 10 + 5) * 4 + 2]] = E_OFF;
  stPar2.e[pPar2.ed[(1 * 10 + 8) * 4 + 0]] = E_OFF;
  stPar2.e[pPar2.ed[(1 * 10 + 8) * 4 + 2]] = E_OFF;
  stPar2.e[pPar2.ed[(1 * 10 + 2) * 4 + 0]] = E_ON;
  const rbPar2 = findCastleRunBound(pPar2, stPar2);
  assert.equal(rbPar2.length, 1);
  assert.equal(rbPar2[0].info.reason, 'rayParity');
  assert.equal(rbPar2[0].sets.length, 2);
  assert.ok(rbPar2[0].sets.every(([, , v]) => v === E_OFF), 'even parity with two 2-runs + max1 forces max1 ray edges OFF');

  // 3. noEarlyClose reports exact failing castleIdx (satisfied Black at index 0, unsatisfied White at index 1)
  const pNec = compile({
    name: 'cw_nec',
    rows: 5,
    cols: 5,
    clues: [],
    castle: [
      { r: 0, c: 0, wall: 'B', dir: '', n: -1 },
      { r: 2, c: 2, wall: 'W', dir: '', n: -1 },
    ],
  });
  const stNec = initialState(pNec);
  // Draw 3 sides of a 1x1 square (0,2)-(0,3)-(1,3)-(1,2) leaving (0,2)-(1,2) unknown; closing it leaves White at (2,2) outside
  stNec.e[pNec.ed[(0 * 5 + 2) * 4 + 1]] = E_ON;
  stNec.e[pNec.ed[(0 * 5 + 3) * 4 + 2]] = E_ON;
  stNec.e[pNec.ed[(1 * 5 + 3) * 4 + 3]] = E_ON;
  stNec.cell[0 * 5 + 2] = 2; stNec.cell[0 * 5 + 3] = 2; stNec.cell[1 * 5 + 3] = 2; stNec.cell[1 * 5 + 2] = 2;
  let sawNec = false;
  for (let iter = 0; iter < 15; iter++) {
    const nxt = nextSteps(pNec, stNec);
    if (!nxt) break;
    if (nxt.rule === 'noEarlyClose') {
      const f = nxt.firings.find((x) => x.info && x.info.castleIdx !== undefined);
      if (f) {
        assert.equal(f.info.castleIdx, 1, 'noEarlyClose must blame exact unsatisfied White tile (idx 1), not satisfied Black tile (idx 0)');
        sawNec = true;
        break;
      }
    }
    for (const [k, idx, v] of nxt.firings[0].sets) {
      if (k === 'e') stNec.e[idx] = v;
      else if (k === 'c') stNec.cell[idx] = v;
    }
  }
  assert.ok(sawNec, 'noEarlyClose should fire with exact castleIdx');

  // 4. Impossible boards & compiler validation
  const pBorderW = compile({ name: 'bad_bw', rows: 4, cols: 4, clues: [], castle: [{ r: 0, c: 1, wall: 'W', dir: '', n: -1 }] });
  assert.equal(pBorderW.castleImpossible, true);
  assert.equal(solve(pBorderW, { limit: 2 }).count, 0);
  assert.equal(referenceCount({ rows: 4, cols: 4, clues: [], castle: [{ r: 0, c: 1, wall: 'W', dir: '', n: -1 }] }), 0);

  const pAdjWB = compile({
    name: 'bad_wb', rows: 5, cols: 5, clues: [],
    castle: [{ r: 2, c: 2, wall: 'W', dir: '', n: -1 }, { r: 2, c: 3, wall: 'B', dir: '', n: -1 }],
  });
  assert.equal(pAdjWB.castleImpossible, true);
  assert.equal(solve(pAdjWB, { limit: 2 }).count, 0);

  assert.throws(() => compile({ name: 'bad_dup', rows: 4, cols: 4, clues: [], castle: [{ r: 1, c: 1, wall: 'W', dir: '', n: -1 }, { r: 1, c: 1, wall: 'B', dir: '', n: -1 }] }));
  assert.throws(() => compile({ name: 'bad_col', rows: 4, cols: 4, clues: [{ r: 1, c: 1, t: 'W' }], castle: [{ r: 1, c: 1, wall: 'B', dir: '', n: -1 }] }));
  assert.throws(() => compile({ name: 'bad_dir', rows: 4, cols: 4, clues: [], castle: [{ r: 1, c: 1, wall: 'G', dir: 'Z', n: 1 }] }));

  // 5. 1-step rectangular rotation exact mapping + answer-key print SVG
  const pRect = compile({
    name: 'cw_rect',
    rows: 5,
    cols: 6,
    clues: [],
    castle: [
      { r: 0, c: 1, wall: 'B', dir: 'R', n: 1 },
      { r: 1, c: 4, wall: 'G', dir: 'D', n: 0 },
      { r: 3, c: 2, wall: 'W', dir: 'U', n: 1 },
      { r: 2, c: 4, wall: 'G', dir: 'L', n: 0 },
    ],
  });
  const rot1 = rotatePuzzleCW(pRect);
  assert.equal(rot1.rows, 6);
  assert.equal(rot1.cols, 5);
  const rotRaw = rot1.castle.map(({ r, c, wall, dir, n }) => ({ r, c, wall, dir, n }));
  assert.deepEqual(rotRaw, [
    { r: 1, c: 4, wall: 'B', dir: 'D', n: 1 },
    { r: 4, c: 3, wall: 'G', dir: 'L', n: 0 },
    { r: 2, c: 1, wall: 'W', dir: 'R', n: 1 },
    { r: 4, c: 2, wall: 'G', dir: 'U', n: 0 },
  ]);
  const sol3 = solve(p3, { limit: 1 }).solutions[0];
  const svgAns = boardSvg(pRect, null);
  assert.ok(svgAns.includes('→') && svgAns.includes('↓') && svgAns.includes('↑') && svgAns.includes('←'), 'print SVG renders all 4 arrow glyphs');
  assert.ok(svgAns.includes('fill="#111"'), 'print SVG renders black tile fill');
  assert.ok(!svgAns.includes('class="shape-outline"'), 'pure Castle Wall print SVG should not draw Swiss-cheese shape-outline');
  const svgWithSol = boardSvg(p3, sol3);
  assert.ok(svgWithSol.includes('class="loop"'), 'answer-key print SVG renders solution loop');

  // 6. Per-component parity isolation in castleStates + direct manual shadeConflicts on W/B tiles
  const pIso = compile({
    name: 'cw_iso',
    rows: 6,
    cols: 6,
    clues: [],
    castle: [
      { r: 1, c: 1, wall: 'W', dir: '', n: -1 },
      { r: 4, c: 4, wall: 'B', dir: '', n: -1 },
    ],
  });
  const mIso = { edges: new Uint8Array(pIso.numEdges), faces: new Uint8Array(25) };
  // Create a direct White-to-border contradiction at (1,1): cross out top edge (0,1)-(0,2)
  mIso.edges[pIso.ed[(0 * 6 + 1) * 4 + 1]] = 2; // E_OFF -> connects White hole (1,1) to EXT (Outside)!
  // Also create an unrelated parity conflict around interior vertex (3,2) in a separate component
  mIso.edges[pIso.ed[(3 * 6 + 2) * 4 + 0]] = 1;
  mIso.edges[pIso.ed[(3 * 6 + 2) * 4 + 1]] = 2;
  mIso.edges[pIso.ed[(3 * 6 + 2) * 4 + 2]] = 2;
  mIso.edges[pIso.ed[(3 * 6 + 2) * 4 + 3]] = 2;
  assert.equal(castleStates(pIso, mIso)[0], 'bad', 'White wall parity error must still report bad despite unrelated conflict in another component');

  // Direct manual shade contradicting White tile (shaded Outside) triggers shadeConflicts when checkBorder=true
  mIso.faces[pIso.castle[0].face] = FACE_OUT;
  assert.ok(shadeConflicts(pIso, mIso, true).has(pIso.castle[0].face), 'manual Outside shade on White wall should flag shade conflict');

  // 7. Round 2 regressions:
  //    (a) Unanchored edge-edge parity conflict MUST NOT trigger false-blame castleParity!
  const stUnanch = initialState(pIso);
  stUnanch.e[pIso.ed[(3 * 6 + 2) * 4 + 0]] = E_ON;
  stUnanch.e[pIso.ed[(3 * 6 + 2) * 4 + 1]] = E_OFF;
  stUnanch.e[pIso.ed[(3 * 6 + 2) * 4 + 2]] = E_OFF;
  stUnanch.e[pIso.ed[(3 * 6 + 2) * 4 + 3]] = E_OFF;
  assert.equal(castleContradiction(pIso, stUnanch), null, 'unanchored edge-edge parity conflict must not falsely blame Castle Wall');

  //    (b) castleContradiction catches 2nd exact1 turn pair on n=1 ray (minTotal=2 > rem=1)
  const pMinOv = compile({ name: 'cw_min_ov', rows: 4, cols: 7, clues: [], castle: [{ r: 1, c: 0, wall: 'B', dir: 'R', n: 1 }] });
  const stMO = initialState(pMinOv);
  // Two disjoint exact1 turn pairs at (1,2) and (1,5) with gap (1,3)-(1,4) OFF
  stMO.e[pMinOv.ed[(1 * 7 + 3) * 4 + 1]] = E_OFF;
  stMO.e[pMinOv.ed[(1 * 7 + 2) * 4 + 0]] = E_ON; stMO.e[pMinOv.ed[(1 * 7 + 2) * 4 + 2]] = E_OFF;
  stMO.e[pMinOv.ed[(1 * 7 + 5) * 4 + 0]] = E_ON; stMO.e[pMinOv.ed[(1 * 7 + 5) * 4 + 2]] = E_OFF;
  const cMO = castleContradiction(pMinOv, stMO);
  assert.ok(cMO && cMO.kind === 'castleBroken' && cMO.over === true, 'castleContradiction must catch exact1 minTotal > rem');

  //    (c) castleContradiction catches over-filled collinear ray-diff gap (3-> vs 2-> with 2 gap edges ON)
  const pDiffOv = compile({
    name: 'cw_diff_ov', rows: 4, cols: 8, clues: [],
    castle: [{ r: 1, c: 0, wall: 'G', dir: 'R', n: 3 }, { r: 1, c: 4, wall: 'G', dir: 'R', n: 2 }],
  });
  const stDO = initialState(pDiffOv);
  stDO.e[pDiffOv.ed[(1 * 8 + 1) * 4 + 1]] = E_ON;
  stDO.e[pDiffOv.ed[(1 * 8 + 2) * 4 + 1]] = E_ON;
  const cDO = castleContradiction(pDiffOv, stDO);
  assert.ok(cDO && cDO.kind === 'castleBroken' && cDO.castleIdx === 0 && cDO.over === true, 'castleContradiction must catch ray-diff gap > diff');

  // 8. Round 3 regressions:
  //    (a) oddCount === 0 parity contradiction (rem=3 with three even length-2 coupled runs -> impossible!)
  const pOdd0 = compile({ name: 'cw_odd0', rows: 5, cols: 10, clues: [], castle: [{ r: 2, c: 0, wall: 'G', dir: 'R', n: 3 }] });
  const stOdd0 = initialState(pOdd0);
  // 3 disjoint length-2 runs: (2,1)-(2,2)-(2,3), (2,4)-(2,5)-(2,6), (2,7)-(2,8)-(2,9)
  stOdd0.e[pOdd0.ed[(2 * 10 + 3) * 4 + 1]] = E_OFF;
  stOdd0.e[pOdd0.ed[(2 * 10 + 6) * 4 + 1]] = E_OFF;
  for (const col of [2, 5, 8]) {
    stOdd0.e[pOdd0.ed[(2 * 10 + col) * 4 + 0]] = E_OFF;
    stOdd0.e[pOdd0.ed[(2 * 10 + col) * 4 + 2]] = E_OFF;
  }
  assert.ok(castleContradiction(pOdd0, stOdd0)?.kind === 'castleBroken', 'oddCount=0 odd rem must trigger castleContradiction');
  assert.equal(propagate(pOdd0, initialState(pOdd0), -1, -1), true);
  assert.equal(propagate(pOdd0, stOdd0), false, 'oddCount=0 odd rem must fail propagate()');

  //    (b) cwDirty double-buffer: propagate() reaches fixed point in 1 call when rayBound re-dirties itself
  const pDb = compile({ name: 'cw_db', rows: 5, cols: 12, clues: [], castle: [{ r: 2, c: 0, wall: 'G', dir: 'R', n: 4 }] });
  const stDb = initialState(pDb);
  for (const col of [2, 3]) {
    stDb.e[pDb.ed[(2 * 12 + col) * 4 + 0]] = E_OFF;
    stDb.e[pDb.ed[(2 * 12 + col) * 4 + 2]] = E_OFF;
  }
  stDb.e[pDb.ed[(2 * 12 + 4) * 4 + 0]] = E_OFF;
  for (const col of [6, 8, 10]) stDb.e[pDb.ed[(2 * 12 + col) * 4 + 0]] = E_ON;
  stDb.e[pDb.ed[(2 * 12 + 10) * 4 + 2]] = E_OFF;
  const hypE = pDb.ed[(2 * 12 + 4) * 4 + 2];
  stDb.e[hypE] = E_OFF;
  assert.equal(propagate(pDb, stDb, hypE), false, 'double-buffered cwDirty must catch self-re-dirtied rayBound contradiction in one propagate() call');

  //    (c) interiorPlainVoids handles border Castle Wall adjacent to interior plain Swiss-cheese void
  const pMixV = compile({
    name: 'cw_mixv', rows: 5, cols: 5, clues: [],
    voids: [{ r: 1, c: 2 }],
    castle: [{ r: 0, c: 2, wall: 'B', dir: 'D', n: 0 }],
  });
  const iv = interiorPlainVoids(pMixV);
  assert.equal(iv[1 * 5 + 2], 1, 'interior plain void next to border Castle Wall must be marked interior');
  assert.equal(iv[0 * 5 + 2], 0, 'Castle Wall tile must never be marked as a plain interior void');
});

test('Castle Wall border tiles auto-shade Outside cleanly, render on Board, unwind when toggled off, and skip plain cutouts', () => {
  // Pure Castle Wall with a left-edge Black tile (1,0), an interior Black tile (1,2), and an interior White tile (3,2)
  const P = compile({
    name: 'cw_edge_shade',
    rows: 5,
    cols: 5,
    clues: [],
    castle: [
      { r: 1, c: 0, wall: 'B', dir: 'D', n: 0 },
      { r: 1, c: 2, wall: 'B', dir: 'D', n: 0 },
      { r: 3, c: 2, wall: 'W', dir: '', n: -1 },
    ],
  });
  const fc = P.cols - 1;
  const f = (r, c) => r * fc + c;
  const m = {
    edges: new Uint8Array(P.numEdges),
    autoE: new Uint8Array(P.numEdges),
    faces: new Uint8Array((P.rows - 1) * fc),
    autoF: new Uint8Array((P.rows - 1) * fc),
  };

  reconcileAutoShade(P, m, true);
  // Both faces touching the left-edge Black tile (1,0) must auto-shade Outside
  assert.equal(m.faces[f(0, 0)], FACE_OUT, 'top face adjacent to left-edge Black tile must auto-shade Outside');
  assert.equal(m.faces[f(1, 0)], FACE_OUT, 'bottom face adjacent to left-edge Black tile must auto-shade Outside');
  assert.equal(m.autoF[f(0, 0)], 1);
  assert.equal(m.autoF[f(1, 0)], 1);
  // Interior Black & White tiles continue to auto-shade Outside / Inside as before
  assert.equal(m.faces[f(0, 1)], FACE_OUT);
  assert.equal(m.faces[f(2, 1)], FACE_IN);

  // Board.render actually emits <rect class="face-out auto" ...> for the edge tile's adjacent faces
  const el = { innerHTML: '', addEventListener() {} };
  const b = new Board(el, {});
  b.setPuzzle(P);
  b.render(m, { clueState: [], slitherState: [], midloopState: [], castleState: [] });
  assert.ok(el.innerHTML.includes('<rect class="face-out auto" x="24" y="24" width="44" height="44"/>'), 'Board must render face (0,0) auto-shade for edge Castle Wall tile');
  assert.ok(el.innerHTML.includes('<rect class="face-out auto" x="24" y="68" width="44" height="44"/>'), 'Board must render face (1,0) auto-shade for edge Castle Wall tile');

  // Toggling Auto-Shade OFF clears both edge and interior auto-shaded faces back to blank
  applyAutoShade(P, m, false);
  assert.equal(m.faces[f(0, 0)], FACE_BLANK);
  assert.equal(m.faces[f(1, 0)], FACE_BLANK);
  assert.equal(m.faces[f(0, 1)], FACE_BLANK);
  assert.equal(m.faces[f(2, 1)], FACE_BLANK);

  // facesFromSolvedLoop also paints border Castle Wall adjacent faces Outside (and rotates cleanly)
  const solvedFaces = facesFromSolvedLoop(P, new Uint8Array(P.numEdges));
  assert.equal(solvedFaces[f(0, 0)], FACE_OUT);
  assert.equal(solvedFaces[f(1, 0)], FACE_OUT);
  const rotP = rotatePuzzleCW(P);
  // (1,0) in 5x5 rotates 90° CW to (0,3); its adjacent dual faces are (0,2) and (0,3)
  assert.equal(rotP.faceExtShade[0 * 4 + 2], 1);
  assert.equal(rotP.faceExtShade[0 * 4 + 3], 1);

  // Mixed plain exterior void at (0,0) + border Castle Wall at (0,2):
  // face (0,0) touches plain void -> stays blank; faces (0,1) and (0,2) lie inside board -> auto-shade Outside
  const pMixed = compile({
    name: 'cw_edge_mixed_void',
    rows: 4,
    cols: 4,
    clues: [],
    voids: [{ r: 0, c: 0 }],
    castle: [{ r: 0, c: 2, wall: 'B', dir: 'D', n: 0 }],
  });
  const mm = {
    edges: new Uint8Array(pMixed.numEdges),
    autoE: new Uint8Array(pMixed.numEdges),
    faces: new Uint8Array(9),
    autoF: new Uint8Array(9),
  };
  reconcileAutoShade(pMixed, mm, true);
  assert.equal(mm.faces[0 * 3 + 0], FACE_BLANK, 'plain exterior cutout face must remain unshaded');
  assert.equal(mm.faces[0 * 3 + 1], FACE_OUT, 'on-board face next to border Castle Wall must auto-shade Outside');
  assert.equal(mm.faces[0 * 3 + 2], FACE_OUT, 'on-board face next to border Castle Wall must auto-shade Outside');
});

test('Castle Wall live error highlights catch closed-loop, direct ray-count, and explicit wall-parity violations without lookahead spoilers', () => {
  // 1. Single closed loop leaving a White tile outside, trapping a Black tile inside, and missing an arrow count (NO X's placed!)
  const pLoop = compile({
    name: 'cw_err_loop',
    rows: 5,
    cols: 5,
    clues: [],
    castle: [
      { r: 1, c: 1, wall: 'B', dir: '', n: -1 },       // trapped inside 2x2 loop (0,0)-(0,2)-(2,2)-(2,0)
      { r: 3, c: 3, wall: 'W', dir: '', n: -1 },       // left outside that loop
      { r: 4, c: 0, wall: 'B', dir: 'R', n: 2 },       // count 0 != 2 on completed single closed loop
      { r: 0, c: 4, wall: 'B', dir: 'L', n: 2 },       // count 2 == 2 (satisfied!)
    ],
  });
  const mLoop = { edges: new Uint8Array(pLoop.numEdges) };
  // 2x2 closed loop around (1,1): (0,0)-(0,1)-(0,2)-(1,2)-(2,2)-(2,1)-(2,0)-(1,0)-(0,0)
  for (const [r, c, d] of [[0, 0, 1], [0, 1, 1], [0, 2, 2], [1, 2, 2], [2, 2, 3], [2, 1, 3], [2, 0, 0], [1, 0, 0]]) {
    mLoop.edges[pLoop.ed[(r * 5 + c) * 4 + d]] = 1;
  }
  const stLoop = castleStates(pLoop, mLoop);
  assert.equal(stLoop[0], 'bad', 'Black tile trapped inside closed loop must flag bad');
  assert.equal(stLoop[1], 'bad', 'White tile left outside completed single closed loop must flag bad');
  assert.equal(stLoop[2], 'bad', 'under-filled arrow on completed single closed loop must flag bad');
  assert.equal(stLoop[3], 'done', 'satisfied arrow on completed single closed loop must report done');

  // Even with another stray open segment elsewhere, the Black tile trapped inside the closed cycle still flags bad
  mLoop.edges[pLoop.ed[(4 * 5 + 1) * 4 + 1]] = 1;
  const stCycle = castleStates(pLoop, mLoop);
  assert.equal(stCycle[0], 'bad', 'Black tile trapped inside a closed cycle must flag bad even when other segments exist');

  // 2. White tile with BOTH a valid border LINE and a wrong border X (previously silenced by compBad[EXT]!)
  const pDual = compile({
    name: 'cw_err_dual',
    rows: 5,
    cols: 5,
    clues: [],
    castle: [
      { r: 1, c: 1, wall: 'W', dir: '', n: -1 },
      { r: 3, c: 3, wall: 'W', dir: '', n: -1 },
    ],
  });
  const mDual = { edges: new Uint8Array(pDual.numEdges) };
  mDual.edges[pDual.ed[(0 * 5 + 0) * 4 + 1]] = 1; // valid top border LINE on (1,1)
  mDual.edges[pDual.ed[(0 * 5 + 1) * 4 + 1]] = 2; // wrong top border X on (1,1)
  const stDual = castleStates(pDual, mDual);
  assert.equal(stDual[0], 'bad', 'White tile with 1 valid border line and 1 wrong border X must still flag bad');
  assert.equal(stDual[1], '', 'unrelated innocent White tile must stay clean');

  // 2b. Multi-edge interior parity contradiction (valid 2-step path on top + invalid 2-step path on bottom -> sink-BFS catches it!)
  const pSink = compile({
    name: 'cw_err_sink',
    rows: 6,
    cols: 5,
    clues: [],
    castle: [
      { r: 2, c: 2, wall: 'W', dir: '', n: -1 },
      { r: 2, c: 0, wall: 'B', dir: '', n: -1 },
    ],
  });
  const mSink = { edges: new Uint8Array(pSink.numEdges) };
  // Top path from EXT -> face(0,1) -> White hole (2,2): LINE then X => IN (valid)
  mSink.edges[pSink.ed[(0 * 5 + 1) * 4 + 1]] = 1;
  mSink.edges[pSink.ed[(1 * 5 + 1) * 4 + 1]] = 2;
  // Bottom path from EXT -> face(4,1) -> face(3,1) -> White hole (2,2): X, X, X => OUT (invalid!)
  mSink.edges[pSink.ed[(5 * 5 + 1) * 4 + 1]] = 2;
  mSink.edges[pSink.ed[(4 * 5 + 1) * 4 + 1]] = 2;
  mSink.edges[pSink.ed[(3 * 5 + 1) * 4 + 1]] = 2;
  assert.equal(castleStates(pSink, mSink)[0], 'bad', 'sink-BFS must catch interior White tile with valid top path + invalid bottom path');

  // 3. Direct-only ray checks: Auto-X-OFF deg-2 / ray-bound DP / collinear ray-diff must NOT spoil arrows early
  const pRay = compile({
    name: 'cw_err_ray',
    rows: 4,
    cols: 6,
    clues: [],
    castle: [
      { r: 0, c: 1, wall: 'B', dir: 'R', n: 2 }, // ray edges: (0,2)-(0,3), (0,3)-(0,4), (0,4)-(0,5)
    ],
  });
  const mRayDeg = { edges: new Uint8Array(pRay.numEdges) };
  mRayDeg.edges[pRay.ed[(0 * 6 + 3) * 4 + 2]] = 1; // vertical down from (0,3)
  mRayDeg.edges[pRay.ed[(0 * 6 + 4) * 4 + 1]] = 2; // X out (0,4)-(0,5) -> 2 open ray edges remain
  assert.equal(castleStates(pRay, mRayDeg)[0], '', 'ray-bound DP must not prematurely flash arrow red while 2 ray edges remain open');
  // Directly crossing out a second ray edge leaves only 1 open < 2 -> direct 'bad'
  mRayDeg.edges[pRay.ed[(0 * 6 + 2) * 4 + 1]] = 2;
  assert.equal(castleStates(pRay, mRayDeg)[0], 'bad', 'explicitly starving ray below n must flag arrow bad');

  // Collinear ray-diff: 3-> at (1,0) and 2-> at (1,4); drawing 2 edges in gap must NOT spoil either arrow via subtraction
  const pDiff = compile({
    name: 'cw_err_diff',
    rows: 4,
    cols: 8,
    clues: [],
    castle: [
      { r: 1, c: 0, wall: 'B', dir: 'R', n: 3 },
      { r: 1, c: 4, wall: 'G', dir: 'R', n: 2 },
    ],
  });
  const mDiff = { edges: new Uint8Array(pDiff.numEdges) };
  mDiff.edges[pDiff.ed[(1 * 8 + 1) * 4 + 1]] = 1;
  mDiff.edges[pDiff.ed[(1 * 8 + 2) * 4 + 1]] = 1;
  assert.deepEqual(castleStates(pDiff, mDiff), ['', ''], 'collinear ray-diff subtraction must not flash arrows red before direct count is exceeded');

  // 4. Board.render emits castle-bad-halo and .bad classes for violated Castle Wall tiles
  const el = { innerHTML: '', addEventListener() {} };
  const b = new Board(el, {});
  b.setPuzzle(pDual);
  b.render(mDual, { clueState: [], slitherState: [], midloopState: [], castleState: stDual });
  assert.ok(el.innerHTML.includes('class="castle-bad-halo"'), 'Board must emit castle-bad-halo for violated Castle Wall tiles');
  assert.ok(el.innerHTML.includes('class="castle-tile-W bad"'), 'Board must emit bad class on violated Castle Wall tile');

  // 5. Zero-false-positive fuzz: valid partial subsets of real solved Castle Wall puzzles never flag any tile bad
  const rng = makeRng(2026);
  for (let s = 0; s < 12; s++) {
    const pGen = generatePuzzle({ rows: 7, cols: 7, style: 'castle', seed: 900 + s, maxAttempts: 5000 });
    assert.ok(pGen);
    const P = compile(pGen);
    const sol = decodeSolution(P, P.solution);
    const activeEdges = [];
    for (let x = 0; x < P.numEdges; x++) if (P.edgeA[x] >= 0) activeEdges.push(x);
    for (const frac of [0.25, 0.5, 0.75, 1.0]) {
      const m = { edges: new Uint8Array(P.numEdges) };
      for (const x of activeEdges) {
        if (rng() < frac) m.edges[x] = sol.e[x] === E_ON ? 1 : 2;
      }
      const states = castleStates(P, m);
      assert.ok(states.every((v) => v !== 'bad'), `false positive on valid partial state (seed=${900 + s}, frac=${frac}): ${states}`);
      if (frac === 1.0) {
        // On a fully-marked valid solution, every numbered arrow must report 'done' and unnumbered walls stay ''
        for (let k = 0; k < P.castle.length; k++) {
          assert.equal(states[k], P.castle[k].dir ? 'done' : '', `expected ${P.castle[k].dir ? 'done' : 'empty'} on full solution tile ${k}`);
        }
      }
    }
  }

  // 6. Satisfied ('done') state & subtle Board rendering:
  //    - 0-> with blank ray stays '' (not yet crossed out); once crossed out -> 'done'
  //    - numbered White tile whose arrow is satisfied BUT wall parity is broken stays 'bad' (never 'done')
  //    - Board renders .castle-text-W.done without altering .castle-tile-W
  const pDone = compile({
    name: 'cw_done',
    rows: 4,
    cols: 5,
    clues: [],
    castle: [
      { r: 1, c: 1, wall: 'W', dir: 'R', n: 0 },
      { r: 2, c: 3, wall: 'B', dir: '', n: -1 },
    ],
  });
  const mDone = { edges: new Uint8Array(pDone.numEdges) };
  assert.deepEqual(castleStates(pDone, mDone), ['', ''], 'uncrossed 0-> must stay neutral until ray is decided');
  for (const rx of pDone.castle[0].edges) mDone.edges[rx] = 2; // cross out entire 0-> ray
  assert.deepEqual(castleStates(pDone, mDone), ['done', ''], 'decided 0-> reports done while unnumbered wall stays neutral');
  const elDone = { innerHTML: '', addEventListener() {} };
  const bDone = new Board(elDone, {});
  bDone.setPuzzle(pDone);
  bDone.render(mDone, { clueState: [], slitherState: [], midloopState: [], castleState: ['done', ''] });
  assert.ok(elDone.innerHTML.includes('class="castle-text-W done"'), 'Board must apply subtle .done class to satisfied arrow text');
  assert.ok(elDone.innerHTML.includes('class="castle-tile-W"'), 'Board must keep tile fill/border crisp when arrow is satisfied');
  // Now break the White tile's Inside parity by crossing out its border-facing edge to exterior -> must be 'bad', not 'done'
  mDone.edges[pDone.ed[(1 * 5 + 0) * 4 + 2]] = 2;
  mDone.edges[pDone.ed[(0 * 5 + 0) * 4 + 2]] = 2;
  mDone.edges[pDone.ed[(0 * 5 + 1) * 4 + 1]] = 2;
  mDone.edges[pDone.ed[(0 * 5 + 0) * 4 + 1]] = 2;
  assert.equal(castleStates(pDone, mDone)[0], 'bad', 'parity violation must override arrow done state');
});

test('generatePuzzle supports Castle Wall Bonus gimmicks (allgray, allwhite, allblack, swiss, symmetry)', () => {
  const pag = generatePuzzle({ rows: 8, cols: 8, style: 'castle-allgray', seed: 801, maxAttempts: 5000 });
  assert.ok(pag && pag.castle.length >= 4);
  assert.ok(pag.castle.every((cw) => cw.wall === 'G' && Boolean(cw.dir) && !cw.isExterior));
  assert.equal(solve(pag, { limit: 2, maxNodes: 50000 }).count, 1);
  assert.equal(rate(compile(pag)).score, pag.score);

  const pcg = generatePuzzle({ rows: 8, cols: 8, style: 'castle-gray', seed: 806, maxAttempts: 5000 });
  assert.ok(pcg && pcg.castle.length >= 4 && pcg.clues.length >= 4);
  assert.ok(pcg.castle.every((cw) => cw.wall === 'G' && Boolean(cw.dir) && !cw.isExterior), 'castle-gray must use interior numbered all-gray Castle Wall tiles');
  assert.ok(pcg.clues.every((cl) => cl.t === 'G'), 'castle-gray must use all-gray Masyu circles');
  assert.equal(solve(pcg, { limit: 2, maxNodes: 50000 }).count, 1);
  assert.equal(rate(compile(pcg)).score, pcg.score);

  const paw = generatePuzzle({ rows: 8, cols: 8, style: 'castle-allwhite', seed: 802, maxAttempts: 5000 });
  assert.ok(paw && paw.castle.length >= 4);
  assert.ok(paw.castle.every((cw) => cw.wall === 'W' && !cw.isExterior));
  assert.equal(solve(paw, { limit: 2, maxNodes: 50000 }).count, 1);
  assert.equal(rate(compile(paw)).score, paw.score);

  const pab = generatePuzzle({ rows: 8, cols: 8, style: 'castle-allblack', seed: 803, maxAttempts: 5000 });
  assert.ok(pab && pab.castle.length >= 4);
  assert.ok(pab.castle.every((cw) => cw.wall === 'B'));
  assert.equal(solve(pab, { limit: 2, maxNodes: 50000 }).count, 1);
  assert.equal(rate(compile(pab)).score, pab.score);

  const psw = generatePuzzle({ rows: 10, cols: 10, style: 'castle-swiss', seed: 804, maxAttempts: 5000 });
  assert.ok(psw && psw.castle.length >= 4 && psw.voids && psw.voids.length >= 1);
  assert.equal(solve(psw, { limit: 2, maxNodes: 50000 }).count, 1);
  assert.equal(rate(compile(psw)).score, psw.score);

  for (const layout of ['rot180', 'mirror', 'transpose']) {
    const psym = generatePuzzle({ rows: 9, cols: 9, style: 'castle', layout, seed: 805, maxAttempts: 5000 });
    assert.ok(psym, `failed to generate castle ${layout} puzzle`);
    assert.ok(detectSymmetries(psym).length > 0, `castle ${layout} must have detected symmetry`);
    assert.equal(solve(psym, { limit: 2, maxNodes: 50000 }).count, 1);
    assert.equal(rate(compile(psym)).score, psym.score);
  }
});

test('Castle Wall named turn-exit (castleTurnExit), crossing-ray (castleCrossRay), and isolated closed-ring corridorNoEarlyClose', () => {
  // 1. castleTurnExit: ray (0,0) B R1 on 3x4 grid -> edges (0,1)-(0,2) and (0,2)-(0,3),
  //    shared vertex (0,2) has top border blocked and down exit (0,2)-(1,2) UNKNOWN.
  //    Crossing out (0,2)-(1,2) merges the 2 edges into a coupled 2-run (0 or 2 != 1), so (0,2)-(1,2) MUST be ON!
  const pTE = compile({
    name: 'cw_turn_exit',
    rows: 3,
    cols: 4,
    clues: [],
    castle: [{ r: 0, c: 0, wall: 'B', dir: 'R', n: 1 }],
  });
  const stTE = initialState(pTE);
  const rbTE = findCastleTurnExit(pTE, stTE);
  assert.equal(rbTE.length, 1);
  assert.equal(rbTE[0].info.reason, 'turnExit');
  const pxTE = pTE.ed[(0 * 4 + 2) * 4 + 2]; // (0,2)-(1,2)
  assert.deepEqual(rbTE[0].sets, [['e', pxTE, E_ON]]);
  const expTE = explainStep(pTE, { rule: 'castleTurnExit', sets: rbTE[0].sets, info: rbTE[0].info });
  assert.ok(expTE.text.includes('must turn out') && expTE.nudgeRoles.focus.includes(2));

  // 2. castleCrossRay (exact1): vertical clue A at (0,2) B D1 has 2 unknown ray edges (1,2)-(2,2) and (2,2)-(3,2)
  //    meeting at (2,2) with both horizontal perpendiculars (2,1)-(2,2) and (2,2)-(2,3) UNKNOWN -> exact1 on that pair.
  //    Horizontal clue B at (2,4) B L1 has ray edges (2,0)-(2,1), (2,1)-(2,2), (2,2)-(2,3) -> exact1 accounts for 1,
  //    so (2,0)-(2,1) MUST be OFF!
  const pCR = compile({
    name: 'cw_cross_ray',
    rows: 4,
    cols: 5,
    clues: [],
    castle: [
      { r: 0, c: 2, wall: 'B', dir: 'D', n: 1 },
      { r: 2, c: 4, wall: 'B', dir: 'L', n: 1 },
    ],
  });
  const stCR = initialState(pCR);
  const crHits = findCastleCrossRay(pCR, stCR);
  assert.equal(crHits.length, 1);
  assert.equal(crHits[0].info.crossMin, 1);
  assert.equal(crHits[0].info.crossMax, 1);
  const farLeft = pCR.ed[(2 * 5 + 0) * 4 + 1]; // (2,0)-(2,1)
  assert.deepEqual(crHits[0].sets, [['e', farLeft, E_OFF]]);
  const expCR = explainStep(pCR, { rule: 'castleCrossRay', sets: crHits[0].sets, info: crHits[0].info });
  assert.ok(expCR.text.includes('exactly 1') && expCR.nudgeRoles.clue.length === 2);

  // 3. Closed isolated 2x2 ring in corridorNoEarlyClose: top-left 2x2 box isolated by OFF edges
  //    while another LOOP segment exists elsewhere -> entire 2x2 ring is marked OFF/E_OFF.
  const pRing = compile({
    name: 'cw_closed_ring',
    rows: 4,
    cols: 4,
    clues: [],
    castle: [{ r: 2, c: 2, wall: 'W', dir: '', n: -1 }],
  });
  const stRing = initialState(pRing);
  // Isolate top-left 2x2 vertices {(0,0),(0,1),(1,0),(1,1)} by blocking exits to col 2 and row 2
  stRing.e[pRing.ed[(0 * 4 + 1) * 4 + 1]] = E_OFF;
  stRing.e[pRing.ed[(1 * 4 + 1) * 4 + 1]] = E_OFF;
  stRing.e[pRing.ed[(1 * 4 + 0) * 4 + 2]] = E_OFF;
  stRing.e[pRing.ed[(1 * 4 + 1) * 4 + 2]] = E_OFF;
  // Place an unrelated ON edge elsewhere so loopCount > 0
  stRing.e[pRing.ed[(3 * 4 + 0) * 4 + 1]] = E_ON;
  stRing.cell[3 * 4 + 0] = 2;
  stRing.cell[3 * 4 + 1] = 2;
  const ringRule = RULES.find((r) => r.id === 'corridorNoEarlyClose');
  const ringHits = ringRule.find(pRing, stRing);
  const ring2x2 = ringHits.find((h) => h.info.closed && h.info.cells.length === 4);
  assert.ok(ring2x2, 'corridorNoEarlyClose must detect the isolated 2x2 closed ring');
  const expRing = explainStep(pRing, { rule: 'corridorNoEarlyClose', sets: ring2x2.sets, info: ring2x2.info });
  assert.ok(expRing.text.includes('mini-loop') && expRing.nudgeRoles.area.length === 4);
});

test('captureCastleParityBase incremental snapshot matches full propagate() bit-for-bit (pure and Masyu hybrid)', () => {
  const boards = [
    compile({
      name: 'snap_cw_pure',
      rows: 6,
      cols: 6,
      clues: [],
      castle: [
        { r: 1, c: 2, wall: 'W', dir: 'D', n: 2 },
        { r: 3, c: 1, wall: 'B', dir: 'R', n: 1 },
        { r: 4, c: 4, wall: 'W', dir: 'L', n: 2 },
      ],
    }),
    compile({
      name: 'snap_cw_masyu',
      rows: 6,
      cols: 6,
      clues: [{ r: 0, c: 2, t: 'W' }, { r: 0, c: 5, t: 'B' }],
      castle: [
        { r: 2, c: 2, wall: 'W', dir: 'R', n: 1 },
        { r: 4, c: 3, wall: 'B', dir: 'U', n: 1 },
      ],
    }),
  ];

  for (const P of boards) {
    const stBase = initialState(P);
    assert.equal(propagate(P, stBase), true, `${P.name} base propagate`);
    const snap = captureCastleParityBase(P, stBase);
    assert.ok(snap, `${P.name} must capture Castle parity snapshot`);
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] < 0 || stBase.e[x] !== E_UNKNOWN) continue;
      for (const val of [E_ON, E_OFF]) {
        const stFull = cloneState(stBase);
        stFull.e[x] = val;
        const okFull = propagate(P, stFull, x, -1);

        const stSnap = cloneState(stBase);
        stSnap.e[x] = val;
        let okSnap;
        setCastleParityBase(snap);
        try {
          okSnap = propagate(P, stSnap, x, -1);
        } finally {
          setCastleParityBase(null);
        }
        assert.equal(okSnap, okFull, `${P.name} edge=${x} val=${val} ok mismatch`);
        if (okFull) {
          assert.deepEqual(stSnap.e, stFull.e, `${P.name} edge=${x} val=${val} edge state mismatch`);
          assert.deepEqual(stSnap.cell, stFull.cell, `${P.name} edge=${x} val=${val} cell state mismatch`);
        }
      }
    }
  }
});

test('deadEdge iteratively prunes 1-exit dead-end stubs from drawing and hit-testing', () => {
  // Make (0,0) a 1-exit node by placing Castle Wall voids at (0,1) and (1,0)? Wait:
  // (0,0) only has R=(0,1) and D=(1,0). Blocking (1,0) makes (0,0) degree 1 with exit (0,0)-(0,1)!
  // Blocking (1,1) as well makes (0,1) peel to degree 1 too if (0,2) is void: test a 2-step dead-end (0,0)-(0,1)-(0,2)!
  const P = compile({
    name: 'cw_dead_end',
    rows: 4,
    cols: 4,
    clues: [],
    castle: [
      { r: 1, c: 0, wall: 'B', dir: '', n: -1 },
      { r: 1, c: 1, wall: 'B', dir: '', n: -1 },
    ],
  });
  const e00_01 = P.ed[(0 * 4 + 0) * 4 + 1];
  const e01_02 = P.ed[(0 * 4 + 1) * 4 + 1];
  const e02_12 = P.ed[(0 * 4 + 2) * 4 + 2];
  assert.ok(P.deadEdge, 'expected deadEdge array on voided board');
  assert.equal(P.deadEdge[e00_01], 1, '(0,0)-(0,1) must be pruned as degree-1 stub');
  assert.equal(P.deadEdge[e01_02], 1, '(0,1)-(0,2) must be iteratively pruned as degree-1 stub');
  assert.equal(P.deadEdge[e02_12], 0, '(0,2)-(1,2) is part of the main graph');

  // hitTestCoords ignores pruned dead-end edges
  const hitDead = hitTestCoords(P, 0.5 * CELL_SIZE, 0);
  assert.notEqual(hitDead?.edge, e00_01);
  const hitLive = hitTestCoords(P, 2 * CELL_SIZE, 0.5 * CELL_SIZE);
  assert.equal(hitLive?.edge, e02_12);

  // print SVG omits pruned dead-end lines
  const svg = boardSvg(P, null, { showSolution: false });
  assert.ok(!svg.includes('x1="0" y1="0" x2="1" y2="0"'), 'print SVG should omit (0,0)-(0,1) dead-end stub');
  assert.ok(!svg.includes('x1="1" y1="0" x2="2" y2="0"'), 'print SVG should omit (0,1)-(0,2) dead-end stub');
});

test('castleRayDP exact single-ray DP catches coupled turn-limit + straight-corridor chains', () => {
  // 5x6 board: WR1 at (2, 0) looking right across 3 ray edges: (2,1)-(2,2), (2,2)-(2,3), (2,3)-(2,4)
  // Wait: ray starts from (2,1)-(2,2) .. (2,4)-(2,5) = 4 edges; cross out (2,4)-(2,5) so 3 unknown edges remain.
  // At (2,2): one perpendicular ON (1,2)-(2,2) -> turn limit (<=1 of first two edges).
  // At (2,3): both perpendiculars OFF (1,3)-(2,3) and (2,3)-(3,3) -> straight corridor coupling edges 1 & 2 (0 or 2).
  // Since rem=1, edges 1 & 2 cannot both be ON -> edge 0 MUST be ON and edges 1, 2 MUST be OFF!
  const P = compile({
    name: 'cw_dp_coupled',
    rows: 5,
    cols: 6,
    clues: [],
    castle: [{ r: 2, c: 0, wall: 'W', dir: 'R', n: 1 }],
  });
  const st = initialState(P);
  const cw = P.castle[0];
  const [e0, e1, e2, e3] = cw.edges; // (2,1)-(2,2), (2,2)-(2,3), (2,3)-(2,4), (2,4)-(2,5)
  st.e[e3] = E_OFF;
  st.e[P.ed[(2 * 6 + 2) * 4 + 0]] = E_ON;  // (1,2)-(2,2) ON -> turn limit at C3
  st.e[P.ed[(2 * 6 + 3) * 4 + 0]] = E_OFF; // (1,3)-(2,3) OFF -> straight through D3
  st.e[P.ed[(2 * 6 + 3) * 4 + 2]] = E_OFF; // (2,3)-(3,3) OFF

  assert.equal(findCastleRunBound(P, st).length, 0, 'Medium castleRunBound should not run 1D DP');
  const hits = findCastleRayDP(P, st);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].info.reason, 'coupledChain');
  assert.ok(hits[0].sets.some(([k, x, v]) => k === 'e' && x === e0 && v === E_ON), 'e0 must be ON');
  assert.ok(hits[0].sets.some(([k, x, v]) => k === 'e' && x === e1 && v === E_OFF), 'e1 must be OFF');
  assert.ok(hits[0].sets.some(([k, x, v]) => k === 'e' && x === e2 && v === E_OFF), 'e2 must be OFF');
  const exp = explainStep(P, { rule: 'castleRayDP', sets: hits[0].sets, info: hits[0].info });
  assert.ok(exp.text.includes('turn limit') && exp.text.includes('straight corridor'));
  assert.ok(exp.roles.focus.length >= 2);
});

test('findCastleCrossRay GRP_CROSS_MIN1 parity forces both ON when rem-minTotal is odd and never when even', () => {
  // 6x10 board:
  //   Vertical clue at (0, 2) pointing Down ('D') with n = 1 -> edges (1,2)-(2,2), (2,2)-(3,2), (3,2)-(4,2), (4,2)-(5,2).
  //   Gray circle at (2, 2) forces vertex (2, 2) to be LOOP; cross out (3,2)-(4,2) so vertical unknowns are
  //   {(1,2)-(2,2), (2,2)-(3,2)} around (2,2) plus separate (4,2)-(5,2) -> exact GRP_CROSS_MIN1 ({1, 2}) at (2,2).
  //   Horizontal clue at (2, 0) Right with n = hN:
  //     Group 0: GRP_CROSS_MIN1 {(2,1)-(2,2), (2,2)-(2,3)} ({1, 2})
  //     Group 1: coupled 2-run {(2,4)-(2,5), (2,5)-(2,6)} ({0, 2})
  //     Group 2: coupled 2-run {(2,7)-(2,8), (2,8)-(2,9)} ({0, 2})
  //   minTotal = 1, maxTotal = 6, oddCount = 1 (Group 0 only). Neither 2-run triggers runTooLong/runRequired at rem=3 or rem=4.
  const makeBoard = (hN) => compile({
    name: `cw_cross_min1_${hN}`,
    rows: 6,
    cols: 10,
    clues: [{ r: 2, c: 2, t: 'G' }],
    castle: [
      { r: 0, c: 2, wall: 'B', dir: 'D', n: 1 },
      { r: 2, c: 0, wall: 'B', dir: 'R', n: hN },
    ],
  });
  const prep = (P) => {
    const st = initialState(P);
    // Vertical ray: cross out (3,2)-(4,2) so (4,2)-(5,2) is separate from {(1,2)-(2,2), (2,2)-(3,2)}
    st.e[P.ed[(3 * 10 + 2) * 4 + 2]] = E_OFF;
    // Horizontal ray: separate 3 groups with OFF edges at (2,3)-(2,4) and (2,6)-(2,7), and block perps at (2,5) and (2,8)
    st.e[P.ed[(2 * 10 + 3) * 4 + 1]] = E_OFF;
    st.e[P.ed[(2 * 10 + 5) * 4 + 0]] = E_OFF;
    st.e[P.ed[(2 * 10 + 5) * 4 + 2]] = E_OFF;
    st.e[P.ed[(2 * 10 + 6) * 4 + 1]] = E_OFF;
    st.e[P.ed[(2 * 10 + 8) * 4 + 0]] = E_OFF;
    st.e[P.ed[(2 * 10 + 8) * 4 + 2]] = E_OFF;
    return st;
  };

  // hN = 3: rem = 3, minTotal = 1, maxTotal = 6, rem - minTotal = 2 (EVEN -> needOdd = false).
  // Valid sums are 1 + 2 + 0 = 3 or 1 + 0 + 2 = 3: GRP_CROSS_MIN1 MUST sum to 1 (NOT both ON!).
  const P3 = makeBoard(3);
  const st3 = prep(P3);
  const hits3 = findCastleCrossRay(P3, st3);
  const eH0 = P3.ed[(2 * 10 + 1) * 4 + 1]; // (2,1)-(2,2)
  const eH1 = P3.ed[(2 * 10 + 2) * 4 + 1]; // (2,2)-(2,3)
  assert.equal(
    hits3.some((h) => h.sets.some(([k, x, v]) => k === 'e' && (x === eH0 || x === eH1) && v === E_ON)),
    false,
    'when rem=3 requires GRP_CROSS_MIN1 sum=1, findCastleCrossRay must NEVER force both edges ON',
  );

  // hN = 4: rem = 4, minTotal = 1, maxTotal = 6, rem - minTotal = 3 (ODD -> needOdd = true).
  // Valid sums are 2 + 2 + 0 = 4 or 2 + 0 + 2 = 4: both edges of GRP_CROSS_MIN1 MUST be ON!
  const P4 = makeBoard(4);
  const st4 = prep(P4);
  const hits4 = findCastleCrossRay(P4, st4);
  const e4H0 = P4.ed[(2 * 10 + 1) * 4 + 1];
  const e4H1 = P4.ed[(2 * 10 + 2) * 4 + 1];
  assert.ok(
    hits4.some((h) => h.info.mode === 'parity'
      && h.sets.some(([k, x, v]) => k === 'e' && x === e4H0 && v === E_ON)
      && h.sets.some(([k, x, v]) => k === 'e' && x === e4H1 && v === E_ON)),
    'when rem=4 requires GRP_CROSS_MIN1 sum=2, findCastleCrossRay parity must force both edges ON',
  );
});

test('findCastleRayEscape (Expert 82, 1-hop) fires soundly on tight rays and explains cleanly', () => {
  // 5x5 grid (4x4 faces): Black arrow at (2, 0) pointing Right with n = 1, across ray edges:
  //   e0=(2,1)-(2,2), e1=(2,2)-(2,3), e2=(2,3)-(2,4).
  //   Cross out e2 so rem=1 on {e0, e1}. Put Inside at (0,0), (1,0), (3,1) and Outside at (1,1) & (2,2)?
  //   Simpler: Inside at (1,1) (above e0) and (2,2) (below e1).
  //   If e0=ON and e1=OFF: (2,1) below e0 becomes Outside (trapped if surrounded) OR splits Inside:
  //   Let's put Inside at (1,1) and (3,1), and Outside at (1,2) and (2,0).
  //   If e0=ON & e1=OFF: across e0=(2,1)-(2,2) from Inside (1,1), (2,1) becomes Outside!
  //   Across e1=(2,2)-(2,3) from Outside (1,2), (2,2) becomes Outside!
  //   Now row 2 faces (2,0), (2,1), (2,2) are ALL Outside — and draw vertical wall (2,3)-(3,3) or set (2,3) Outside:
  //   then row 2 is a full Outside barrier splitting Inside (1,1) from Inside (3,1)!
  const P = compile({
    name: 'cw_ray_esc', rows: 5, cols: 5, clues: [],
    castle: [{ r: 2, c: 0, wall: 'B', dir: 'R', n: 1 }],
  });
  const st = initialState(P);
  st.face = new Uint8Array(16);
  const cw = P.castle[0];
  st.e[cw.edges[2]] = E_OFF; // e2 OFF -> rem=1 on {e0, e1}
  st.face[1 * 4 + 1] = FACE_IN;  // (1,1) above e0
  st.face[3 * 4 + 1] = FACE_IN;  // (3,1) bottom
  st.face[2 * 4 + 0] = FACE_OUT; // (2,0)
  st.face[1 * 4 + 2] = FACE_OUT; // (1,2) above e1
  st.face[2 * 4 + 3] = FACE_OUT; // (2,3)

  const hits = findCastleRayEscape(P, st);
  assert.ok(hits.length >= 1 && hits[0].info.mode === 'rem1', 'castleRayEscape should detect rem=1 splitIn');
  assert.ok(hits[0].sets.some(([k, x, v]) => k === 'e' && x === cw.edges[0] && v === E_OFF), 'e0 must be crossed out');
  const exp = explainStep(P, { rule: 'castleRayEscape', sets: hits[0].sets, info: hits[0].info }, st);
  assert.ok(exp.text.includes('splits Inside shading') && exp.roles.clue.includes(cw.cell), exp.text);
  assert.ok(!exp.nudge.includes('cross out'), 'Stage 1 nudge should not spoil the target edge');

  // Multi-solution soundness fuzz on 35 random Castle Wall boards
  const rng = makeRng(20261232);
  const DR = [-1, 0, 1, 0], DC = [0, 1, 0, -1];
  for (let t = 0; t < 35; t++) {
    const rows = 5, cols = 5;
    const loop = randomLoop(rows, cols, rng, { targetFill: 0.45, steps: 80 });
    if (!loop) continue;
    const baseP = compile({ rows, cols, clues: [] });
    const solF = facesFromSolvedLoop(baseP, loop.edges);
    const offVerts = [];
    for (let r = 1; r < rows - 1; r++) {
      for (let c = 1; c < cols - 1; c++) {
        const v = r * cols + c;
        let deg = 0;
        for (let d = 0; d < 4; d++) { const x = baseP.ed[v * 4 + d]; if (x >= 0 && loop.edges[x] === E_ON) deg++; }
        if (deg === 0) offVerts.push({ r, c });
      }
    }
    if (offVerts.length < 3) continue;
    const castle = offVerts.slice(0, 3).map(({ r, c }) => {
      const f = (r - 1) * (cols - 1) + (c - 1);
      const wall = rng() < 0.25 ? 'G' : (solF[f] === FACE_IN ? 'W' : 'B');
      const d = (rng() * 4) | 0;
      let cnt = 0, rr = r + DR[d], cc = c + DC[d];
      while (rr >= 0 && rr < rows && cc >= 0 && cc < cols) {
        const nr = rr + DR[d], nc = cc + DC[d];
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) break;
        const x = baseP.ed[(rr * cols + cc) * 4 + d];
        if (x >= 0 && loop.edges[x] === E_ON) cnt++;
        rr = nr; cc = nc;
      }
      return { r, c, wall, dir: ['U', 'R', 'D', 'L'][d], n: cnt };
    });
    const Pc = compile({ name: `cwe_fuzz_${t}`, rows, cols, clues: [], castle });
    if (Pc.castleImpossible) continue;
    const exact = solve(Pc, { limit: 30, maxNodes: 5000 });
    if (exact.exceeded || exact.count < 1) continue;
    const stc = initialState(Pc);
    stc.face = new Uint8Array((rows - 1) * (cols - 1));
    for (const h of findCastleRayEscape(Pc, stc)) {
      for (const [, x, val] of h.sets) {
        for (let si = 0; si < exact.solutions.length; si++) {
          assert.equal(val, exact.solutions[si].e[x], `unsound castleRayEscape on cwe_fuzz_${t}`);
        }
      }
    }
  }
});
