import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, isSolved, parseCsv, toCsv, symmetryKey, puzzleHash,
  initialState, decodeSolution, E_ON, E_OFF,
} from '../js/logic.js';
import { rate, nextStep, applySets } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { computeHint, checkMarksAgainstSolution } from '../js/hintstep.js';
import { buildHelpModel } from '../js/helptext.js';
import { autoXForced, reconcileAutoMoonSun, reconcileAutoX } from '../js/marks.js';
import {
  moonsunStates, moonsunVariant,
  findMoonSunOppositeTouch, findMoonSunRoomLock, findMoonSunSameTypeBorder,
  findMoonSunCrossSameSymbol, findMoonSunBorderCount, findMoonSunTwoCrossBlock,
  findMoonSunAlternateCross, findMoonSunRoomStrandDone, findMoonSunNeighborMode,
  findMoonSunBorderFloor, findMoonSunForcedNeighbor, findMoonSunSharedBorderPivot,
  findMoonSunSymbolUnreachable, findMoonSunRoomSubCycle, findMoonSunInnerAvoidClose,
  findMoonSunGlobalBalance,
} from '../js/variants/moonsun.js';
import { rotatePuzzleCW, rotateMarksCW, unrotateMarksCW } from '../js/rotate.js';
import { emptyMarks, serializeMarks, deserializeMarks, isPristine } from '../js/session.js';
import { boardSvg } from '../js/print.js';
import { generatePuzzle, makeRng } from '../js/generator.js';
import { randomOrganicRegions } from '../js/gen/regions.js';
import { referenceCount } from './reference_solver.mjs';

test('Moon or Sun exact solver matches brute-force referenceCount on 100 random 4x4 and 5x5 boards', () => {
  const rand = makeRng(202612151);
  let checked = 0;
  let totalWithSolutions = 0;
  let totalUnique = 0;

  for (let attempt = 0; attempt < 400 && checked < 100; attempt++) {
    const rows = checked < 70 ? 4 : 5;
    const cols = rows;
    // Include R=2 (edge case), R=4, R=6, and occasional R=3 (odd -> 0 solutions)
    const targetRooms = checked < 8 ? 2 : checked < 12 ? 3 : (rows === 4 ? 4 : (rand() < 0.5 ? 4 : 6));
    const regions = randomOrganicRegions(rows, cols, rand, {
      minSize: 2,
      numRegions: targetRooms,
    });
    if (!regions) continue;
    const R = Math.max(...regions) + 1;
    const byRoom = Array.from({ length: R }, () => []);
    for (let i = 0; i < rows * cols; i++) byRoom[regions[i]].push(i);

    const moonsun = [];
    for (let rid = 0; rid < R; rid++) {
      const cells = byRoom[rid].slice();
      // Shuffle cells in room
      for (let i = cells.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [cells[i], cells[j]] = [cells[j], cells[i]];
      }
      // Pick 1..min(2, cells.length) symbols in room (higher solvability + plenty of mixed rooms)
      const maxSyms = Math.min(2, cells.length);
      const count = 1 + Math.floor(rand() * maxSyms);
      for (let k = 0; k < count; k++) {
        const u = cells[k];
        const t = (k === 1 && rand() < 0.8)
          ? (moonsun[moonsun.length - 1].t === 'M' ? 'S' : 'M')
          : (rand() < 0.5 ? 'M' : 'S');
        moonsun.push({ r: (u / cols) | 0, c: u % cols, t });
      }
    }

    const raw = { name: `ms_${checked}`, rows, cols, clues: [], regions, moonsun };
    const P = compile(raw);
    const fast = solve(P, { limit: 400 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on moonsun #${checked} (${rows}x${cols}, R=${R}): fast=${fast.count} ref=${ref}`);
    for (const s of fast.solutions) assert.equal(isSolved(P, s.e), true);
    if (ref > 0) totalWithSolutions++;
    if (ref === 1) totalUnique++;
    checked++;
  }
  assert.equal(checked, 100, 'expected to check 100 random Moon or Sun boards');
  assert.ok(totalWithSolutions >= 15, `expected >= 15 solvable random boards, got ${totalWithSolutions}`);
});

test('Moon or Sun CSV round-trip, symmetryKey/puzzleHash invariance, 90° CW rotation, and print SVG', () => {
  const regions = [
    0, 0, 1, 1,
    0, 0, 1, 1,
    2, 2, 3, 3,
    2, 2, 3, 3,
  ];
  const raw = {
    name: 'MS-TEST',
    rows: 4,
    cols: 4,
    clues: [],
    regions,
    moonsun: [
      { r: 0, c: 0, t: 'M' },
      { r: 1, c: 1, t: 'S' },
      { r: 0, c: 3, t: 'S' },
      { r: 2, c: 0, t: 'S' },
      { r: 3, c: 1, t: 'M' },
      { r: 3, c: 3, t: 'M' },
    ],
    solution: '',
    rules: '',
    tier: 'Beginner',
    score: 10,
  };
  const csv = toCsv([raw]);
  assert.ok(csv.includes('RG:'));
  assert.ok(csv.includes('0:0:MM'));
  assert.ok(csv.includes('1:1:MS'));
  const [parsed] = parseCsv(csv);
  assert.deepEqual(parsed.regions, raw.regions);
  assert.deepEqual(parsed.moonsun, raw.moonsun);

  const k0 = symmetryKey(raw);
  const h0 = puzzleHash(raw);
  const rot1 = rotatePuzzleCW(raw);
  assert.equal(symmetryKey(rot1), k0);
  assert.equal(puzzleHash(rot1), h0);
  const rot4 = rotatePuzzleCW(rotatePuzzleCW(rotatePuzzleCW(rot1)));
  assert.deepEqual(rot4.moonsun.map(({ r, c, t }) => ({ r, c, t })), raw.moonsun);

  const P = compile(raw);
  assert.equal(P.hasMoonSun, true);
  assert.equal(P.moonsunRooms.length, 4);
  assert.equal(buildHelpModel(P).cards['help-card-moonsun'], true);
  const svg = boardSvg(P);
  assert.ok(svg.includes('moonsun-moon') && svg.includes('moonsun-sun'));
});

test('Moon or Sun live errors (zero false positives), Auto-X, named human rules, and generator soundness', () => {
  // Hand-crafted 4x4 with 4 rooms to verify live errors, Auto-X, and direct named rules
  const regions = [
    0, 0, 1, 1,
    0, 0, 1, 1,
    2, 2, 3, 3,
    2, 2, 3, 3,
  ];
  const raw = {
    name: 'ms-rules',
    rows: 4,
    cols: 4,
    clues: [],
    regions,
    moonsun: [
      { r: 0, c: 0, t: 'M' }, { r: 0, c: 1, t: 'S' }, // room 0 (mixed, adjacent M-S!)
      { r: 0, c: 2, t: 'S' },                          // room 1 (Sun-only, adjacent S-S across border with (0,1)!)
      { r: 2, c: 0, t: 'S' },                          // room 2 (Sun-only)
      { r: 3, c: 3, t: 'M' }, { r: 2, c: 3, t: 'S' }, // room 3 (mixed)
    ],
  };
  const P = compile(raw);
  // moonsunOppositeTouch catches both same-room M-S ((0,0)-(0,1)) and cross-border S-S ((0,1)-(0,2))
  const ot = findMoonSunOppositeTouch(P, initialState(P));
  assert.ok(ot.some((h) => h.info.kind === 'sameRoom'), 'expected same-room M-S touch rule');
  assert.ok(ot.some((h) => h.info.kind === 'crossBorder'), 'expected cross-border S-S touch rule');
  for (const h of ot) {
    const exp = explainStep(P, { rule: 'moonsunOppositeTouch', sets: h.sets, info: h.info });
    assert.ok(exp && exp.text && exp.text.length > 10);
  }

  // moonsunNeighborMode: room 0 only borders room 1 (Sun) and room 2 (Sun) -> cannot be Sun -> must be Moon!
  const nm = findMoonSunNeighborMode(P, initialState(P));
  assert.ok(nm.some((h) => h.info.regId === 0), 'room 0 surrounded by Sun rooms must be Moon');

  // moonsunGlobalBalance: once rooms 1 & 2 are Sun (2 of 4 = half!), rooms 0 & 3 must both be Moon!
  const gb = findMoonSunGlobalBalance(P, initialState(P));
  assert.equal(gb.length, 2, 'global balance should force both undecided rooms to Moon');

  // moonsunStates violation: drawing edge between Moon (0,0) and Sun (0,1) in room 0 -> room 0 is 'bad'
  const badMarks = { edges: new Uint8Array(P.numEdges) };
  badMarks.edges[2 * (0 * 4 + 0)] = 1;
  assert.equal(moonsunStates(P, badMarks)[0], 'bad');

  // Auto-X: drawing onto Moon (0,0) in mixed room 0 auto-crosses incident edges of Sun (0,1)
  const axMarks = { edges: new Uint8Array(P.numEdges), autoE: new Uint8Array(P.numEdges), faces: new Uint8Array(9), autoF: new Uint8Array(9), grays: new Uint8Array(0), autoG: new Uint8Array(0) };
  axMarks.edges[2 * (0 * 4 + 0) + 1] = 1; // (0,0)-(1,0) touching Moon
  const ax = autoXForced(P, axMarks);
  assert.equal(ax[2 * (0 * 4 + 1)], 1, 'drawing on Moon in mixed room must Auto-X edges around Sun (0,1)');

  // Smoke-check all exported named rule finders execute cleanly
  const st0 = initialState(P);
  for (const fn of [
    findMoonSunRoomLock, findMoonSunSameTypeBorder, findMoonSunCrossSameSymbol,
    findMoonSunBorderCount, findMoonSunTwoCrossBlock, findMoonSunAlternateCross,
    findMoonSunRoomStrandDone, findMoonSunBorderFloor, findMoonSunForcedNeighbor,
    findMoonSunSharedBorderPivot, findMoonSunSymbolUnreachable, findMoonSunRoomSubCycle,
    findMoonSunInnerAvoidClose,
  ]) {
    assert.ok(Array.isArray(fn(P, st0)));
  }

  // Generator produces unique, sound, zero-false-positive, UI-hint-solvable 8x8 puzzles
  const gen = generatePuzzle({ rows: 8, cols: 8, seed: 7, style: 'moonsun', maxAttempts: 60 });
  assert.ok(gen, 'expected generated 8x8 Moon or Sun puzzle');
  assert.ok(gen.moonsun && gen.moonsun.some((m) => m.t === 'M') && gen.moonsun.some((m) => m.t === 'S'));
  const PG = compile(gen);
  assert.equal(solve(PG, { limit: 2 }).count, 1);
  const sol = decodeSolution(PG, gen.solution).e;
  const rated = rate(PG);
  assert.equal(rated.solved, true);
  assert.equal(rated.tier, gen.tier);
  assert.equal(rated.score, gen.score);

  // Zero false positives on 30 random partial subsets of solution
  const rng = makeRng(202612159);
  for (let tr = 0; tr < 30; tr++) {
    const edges = new Uint8Array(PG.numEdges);
    for (let x = 0; x < PG.numEdges; x++) if (PG.edgeA[x] >= 0 && rng() < 0.65) edges[x] = sol[x] === E_ON ? 1 : 2;
    assert.ok(moonsunStates(PG, { edges }).every((s) => s !== 'bad'), `false positive on trial ${tr}`);
  }
  const fullEdges = new Uint8Array(PG.numEdges);
  for (let x = 0; x < PG.numEdges; x++) if (PG.edgeA[x] >= 0) fullEdges[x] = sol[x] === E_ON ? 1 : 2;
  assert.ok(moonsunStates(PG, { edges: fullEdges }).every((s) => s === 'done'), 'solved board rooms should all be done');

  // Sound nextStep + end-to-end UI computeHint replay
  const st = initialState(PG);
  for (let stepIdx = 0; stepIdx < 300; stepIdx++) {
    const s = nextStep(PG, st);
    if (!s) break;
    const exp = explainStep(PG, s, st);
    assert.ok(exp && exp.text && exp.text.length > 10, `missing explain for ${s.rule}`);
    for (const [k, idx, val] of s.sets) {
      if (k === 'e') assert.equal(sol[idx], val, `unsound ${s.rule} on edge ${idx}`);
    }
    assert.equal(applySets(st, s.sets), true);
  }
  assert.equal(isSolved(PG, st.e), true);

  const uiMarks = {
    edges: new Uint8Array(PG.numEdges),
    faces: new Uint8Array((PG.rows - 1) * (PG.cols - 1)),
    autoF: new Uint8Array((PG.rows - 1) * (PG.cols - 1)),
    grays: new Uint8Array(0),
    autoG: new Uint8Array(0),
  };
  for (let stepIdx = 0; stepIdx < 300 && !isSolved(PG, uiMarks.edges); stepIdx++) {
    const h = computeHint(PG, uiMarks);
    assert.equal(h.kind, 'step');
    const t = h.hints[0].targets;
    for (const x of t.segOn) uiMarks.edges[x] = 1;
    for (const x of t.segOff) uiMarks.edges[x] = 2;
    for (const f of t.faceIn || []) uiMarks.faces[f] = 1;
    for (const f of t.faceOut || []) uiMarks.faces[f] = 2;
  }
  assert.equal(isSolved(PG, uiMarks.edges), true);
  assert.equal(checkMarksAgainstSolution(PG, uiMarks).total, 0);
});

test('Moon or Sun room polarity marking, Auto-X border propagation, rotation, persistence, and validation', () => {
  // 4-room 4x4 grid:
  //   Room 0 (top-left 2x2): Moon-only (fixed Moon) at (0,0)
  //   Room 1 (top-right 2x2): Mixed — Moon at (0,3), Sun at (1,3)
  //   Room 2 (bottom-left 2x2): Mixed — Moon at (2,0), Sun at (3,0)
  //   Room 3 (bottom-right 2x2): Mixed — Moon at (2,3), Sun at (3,3)
  const regions = [
    0, 0, 1, 1,
    0, 0, 1, 1,
    2, 2, 3, 3,
    2, 2, 3, 3,
  ];
  const P = compile({
    name: 'ms_pol',
    rows: 4,
    cols: 4,
    clues: [],
    regions,
    moonsun: [
      { r: 0, c: 0, t: 'M' },
      { r: 0, c: 3, t: 'M' }, { r: 1, c: 3, t: 'S' },
      { r: 2, c: 0, t: 'M' }, { r: 3, c: 0, t: 'S' },
      { r: 2, c: 3, t: 'M' }, { r: 3, c: 3, t: 'S' },
    ],
  });
  const m = emptyMarks(P);
  assert.equal(isPristine(m, P), true);

  // Empty board: Auto-X does not fire on mixed rooms (zero empty-board spoilers)
  reconcileAutoMoonSun(P, m);
  reconcileAutoX(P, m, true);
  assert.deepEqual([...m.msMode], [0, 0, 0, 0]);
  assert.equal(m.edges.some((v) => v === 2), false);

  // Auto-X (1): crossing from fixed Moon room 0 into mixed room 1 auto-infers room 1 = Sun
  // and crosses out all edges incident to room 1's Moon at (0,3); chaining into room 3 infers Moon!
  const cross01 = P.ed[(0 * 4 + 1) * 4 + 1]; // (0,1)-(0,2)
  const cross13 = P.ed[(1 * 4 + 2) * 4 + 2]; // (1,2)-(2,2)
  m.edges[cross01] = 1;
  m.edges[cross13] = 1;
  reconcileAutoMoonSun(P, m);
  reconcileAutoX(P, m, true);
  assert.equal(m.msMode[1], 2, 'room 1 should auto-infer Sun');
  assert.equal(m.autoMS[1], 1);
  assert.equal(m.msMode[3], 1, 'room 3 should auto-infer Moon via chained crossing');
  assert.equal(m.autoMS[3], 1);
  const r1Moon = 0 * 4 + 3;
  for (let d = 0; d < 4; d++) {
    const x = P.ed[r1Moon * 4 + d];
    if (x >= 0) assert.equal(m.edges[x], 2, 'room 1 Moon edges should be auto-crossed');
  }
  const r3Sun = 3 * 4 + 3;
  for (let d = 0; d < 4; d++) {
    const x = P.ed[r3Sun * 4 + d];
    if (x >= 0) assert.equal(m.edges[x], 2, 'room 3 Sun edges should be auto-crossed');
  }

  // Erasing the crossings cleanly unwinds autoMS and autoE
  m.edges[cross01] = 0;
  m.edges[cross13] = 0;
  reconcileAutoMoonSun(P, m);
  reconcileAutoX(P, m, true);
  assert.deepEqual([...m.msMode], [0, 0, 0, 0]);
  assert.equal(m.edges.some((v) => v === 2), false);

  // Manual room polarity mark on room 2 (Moon = 1) marks non-pristine, crosses out its Sun (3,0),
  // renders picked ring + skip slash, round-trips through serialization & 90° CW rotation, and catches conflicts
  m.msMode[2] = 1;
  m.autoMS[2] = 0;
  assert.equal(isPristine(m, P), false);
  reconcileAutoMoonSun(P, m);
  reconcileAutoX(P, m, true);
  const r2Sun = 3 * 4 + 0;
  for (let d = 0; d < 4; d++) {
    const x = P.ed[r2Sun * 4 + d];
    if (x >= 0) assert.equal(m.edges[x], 2, 'manual Moon mark should auto-cross room 2 Sun');
  }

  // Single-type room (room 0 = Moon-only) can also be manually circled via msMode without reconcile wiping it
  m.msMode[0] = 1;
  m.autoMS[0] = 0;
  reconcileAutoMoonSun(P, m);
  assert.equal(m.msMode[0], 1, 'manual circle mark on single-type room should persist');
  const svgFixed = moonsunVariant.renderBoard(P, {
    S: 44, vx: (c) => 16 + c * 44, vy: (r) => 16 + r * 44,
    states: moonsunStates(P, m), show: new Set(), marks: m,
  });
  assert.equal((svgFixed.match(/moonsun-picked-ring--moon/g) || []).length, 2, 'expected picked rings on both room 0 and room 2 Moons');
  m.msMode[0] = 0;

  // Render check: picked ring on room 2 Moon, skipped + slash on room 2 Sun
  const svg = moonsunVariant.renderBoard(P, {
    S: 44, vx: (c) => 16 + c * 44, vy: (r) => 16 + r * 44,
    states: moonsunStates(P, m), show: new Set(), marks: m,
  });
  assert.ok(svg.includes('moonsun-picked-ring--moon'), 'expected picked ring on manually chosen Moon');
  assert.ok(svg.includes('moonsun-sun skipped') && svg.includes('moonsun-skip-slash'), 'expected dimmed/slashed skipped Sun');

  // Serialization round-trip
  const raw = JSON.parse(serializeMarks(m));
  assert.equal(raw.ms, '0010');
  const mBack = deserializeMarks(P, raw, { autoX: true, autoShade: false });
  assert.equal(mBack.msMode[2], 1);
  assert.equal(mBack.autoMS[2], 0);

  // 90° CW rotation round-trip preserves manual room polarity on the rotated room
  const rotP = rotatePuzzleCW(P);
  const rotM = rotateMarksCW(P, rotP, m);
  const rotRoomOfR2 = rotP.regionOf[0 * 4 + (4 - 1 - 2)]; // cell (2,0) -> (0,1)
  assert.equal(rotM.msMode[rotRoomOfR2], 1);
  const unrotM = unrotateMarksCW(P, rotP, rotM);
  assert.equal(unrotM.msMode[2], 1);

  // Conflict detection: drawing border crossing from fixed Moon room 0 into manually-Moon room 2 flags both 'bad'
  const cross02 = P.ed[(1 * 4 + 0) * 4 + 2]; // (1,0)-(2,0)
  m.edges[cross02] = 1;
  const stConflict = moonsunStates(P, m);
  assert.equal(stConflict[0], 'bad');
  assert.equal(stConflict[2], 'bad');

  // Solution validation catches an incorrect manual room polarity mark in Check & Hint
  const gen = generatePuzzle({ rows: 8, cols: 8, seed: 7, style: 'moonsun', maxAttempts: 60 });
  const PG = compile(gen);
  const sol = decodeSolution(PG, gen.solution);
  const mixedRid = PG.moonsunRooms.findIndex((rm) => rm.fixedMode === 0);
  assert.ok(mixedRid >= 0, 'expected a mixed room in generated 8x8 Moon or Sun');
  const rm = PG.moonsunRooms[mixedRid];
  const trueMode = sol.cell[rm.moons[0]] === 2 ? 1 : 2;
  const mWrong = emptyMarks(PG);
  mWrong.msMode[mixedRid] = 3 - trueMode;
  mWrong.autoMS[mixedRid] = 0;
  const chk = checkMarksAgainstSolution(PG, mWrong);
  assert.ok(chk.wrongClues.length > 0 && chk.total > 0, 'wrong manual room polarity should be flagged by Check');
  const hWrong = computeHint(PG, mWrong);
  assert.equal(hWrong.kind, 'wrong');
  assert.ok(hWrong.wrongClues.length > 0, 'wrong manual room polarity should be flagged by Hint');
});
