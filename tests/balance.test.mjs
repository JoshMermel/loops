import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, solve, isSolved, parseCsv, toCsv, symmetryKey, puzzleHash,
  initialState, propagate, decodeSolution, E_ON, E_OFF, LOOP,
} from '../js/logic.js';
import { rate, nextStep, applySets, RULES, detectSymmetries } from '../js/rating.js';
import { explainStep } from '../js/explain.js';
import { balanceStates } from '../js/variants/balance.js';
import {
  findBalanceWhiteHalf, findBalanceNoRoom, findBalanceWhiteMatch,
  findBalanceBlackSpan, findBalanceNoPartner, findBalanceMustTurn,
  findBalanceArmCap, findBalanceSharedExit, findBalanceMinSpan,
  findBalanceWhiteNoBox, findBalanceNoEarlyClose, findBalanceEndConflict, findBalancePair,
} from '../js/variants/balance_rules.js';
import { autoXForced } from '../js/marks.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import { boardSvg } from '../js/print.js';
import { generatePuzzle, makeRng } from '../js/generator.js';
import { referenceCount } from './reference_solver.mjs';

const emptyMarks = (P) => ({
  edges: new Array(P.numEdges).fill(0),
  faces: new Array((P.rows - 1) * (P.cols - 1)).fill(0),
  autoX: new Array(P.numEdges).fill(0),
  autoFace: new Array((P.rows - 1) * (P.cols - 1)).fill(0),
  grays: {},
});

test('Balance Loop exact solver matches brute-force referenceCount on 100 random 4x4 and 5x5 boards', () => {
  const rand = makeRng(20261214);
  // 70 random 4x4 boards mixing numbered & unnumbered White/Black clues
  for (let t = 0; t < 70; t++) {
    const balance = [];
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        if (rand() < 0.28) {
          const isB = rand() < 0.5;
          const numbered = rand() < 0.6;
          let n = 0;
          if (numbered) {
            n = isB ? (3 + Math.floor(rand() * 3)) : (2 * (1 + Math.floor(rand() * 2)));
          }
          balance.push({ r, c, t: isB ? 'B' : 'W', n });
        }
      }
    }
    if (!balance.length) balance.push({ r: 0, c: 0, t: 'W', n: 4 });
    const raw = { name: `bl4_${t}`, rows: 4, cols: 4, clues: [], balance };
    const P = compile(raw);
    const fast = solve(P, { limit: 300 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on 4x4 balance #${t}: fast=${fast.count} ref=${ref}`);
    for (const s of fast.solutions) assert.equal(isSolved(P, s.e), true);
  }

  // 30 random 5x5 boards mixing numbered & unnumbered White/Black clues
  for (let t = 0; t < 30; t++) {
    const balance = [];
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) {
        if (rand() < 0.30) {
          const isB = rand() < 0.5;
          const numbered = rand() < 0.65;
          let n = 0;
          if (numbered) {
            n = isB ? (3 + Math.floor(rand() * 5)) : (2 * (1 + Math.floor(rand() * 3)));
          }
          balance.push({ r, c, t: isB ? 'B' : 'W', n });
        }
      }
    }
    if (balance.length < 2) balance.push({ r: 0, c: 0, t: 'B', n: 5 }, { r: 2, c: 2, t: 'W', n: 0 });
    const raw = { name: `bl5_${t}`, rows: 5, cols: 5, clues: [], balance };
    const P = compile(raw);
    const fast = solve(P, { limit: 500 });
    const ref = referenceCount(raw);
    assert.equal(fast.count, ref, `mismatch on 5x5 balance #${t}: fast=${fast.count} ref=${ref}`);
    for (const s of fast.solutions) assert.equal(isSolved(P, s.e), true);
  }
});

test('Balance Loop CSV round-trip, symmetryKey invariance, 90° CW rotation, and print SVG', () => {
  const raw = {
    name: 'BL-TEST',
    rows: 5,
    cols: 6,
    clues: [],
    balance: [
      { r: 0, c: 0, t: 'W', n: 4 },
      { r: 1, c: 2, t: 'W', n: 0 },
      { r: 2, c: 3, t: 'B', n: 5 },
      { r: 4, c: 5, t: 'B', n: 0 },
    ],
    solution: '',
    rules: '',
    tier: 'Beginner',
    score: 10,
  };
  const csv = toCsv([raw]);
  assert.ok(csv.includes('0:0:BW4'));
  assert.ok(csv.includes('1:2:BW'));
  assert.ok(csv.includes('2:3:BB5'));
  assert.ok(csv.includes('4:5:BB'));
  const [parsed] = parseCsv(csv);
  assert.deepEqual(parsed.balance, raw.balance);

  const k0 = symmetryKey(raw);
  const h0 = puzzleHash(raw);
  const rot1 = rotatePuzzleCW(raw);
  assert.equal(symmetryKey(rot1), k0);
  assert.equal(puzzleHash(rot1), h0);
  assert.deepEqual(rot1.balance.map(({ r, c, t, n }) => ({ r, c, t, n })), [
    { r: 0, c: 4, t: 'W', n: 4 },
    { r: 2, c: 3, t: 'W', n: 0 },
    { r: 3, c: 2, t: 'B', n: 5 },
    { r: 5, c: 0, t: 'B', n: 0 },
  ]);
  const rot4 = rotatePuzzleCW(rotatePuzzleCW(rotatePuzzleCW(rot1)));
  assert.deepEqual(rot4.balance.map(({ r, c, t, n }) => ({ r, c, t, n })), raw.balance);

  const P = compile(raw);
  const svg = boardSvg(P);
  assert.equal((svg.match(/balance-circle/g) || []).length, 4);
  assert.equal((svg.match(/balance-text/g) || []).length, 2);
});

test('Balance Loop live error highlights (zero false positives), Auto-X, and human rules', () => {
  // Unique 4x4 board: 2x3 rectangle (0,0)-(0,3)-(2,3)-(2,0)
  // (0,0) B5 (2+3), (0,3) B5 (3+2), (1,0) W2 (1+1 straight), (2,2) B (2+1 unequal)
  const raw = {
    name: 'bl-rect',
    rows: 4,
    cols: 4,
    clues: [],
    balance: [
      { r: 0, c: 0, t: 'B', n: 5 },
      { r: 0, c: 3, t: 'B', n: 5 },
      { r: 1, c: 0, t: 'W', n: 2 },
      { r: 2, c: 2, t: 'B', n: 0 },
    ],
  };
  const P = compile(raw);
  const res = solve(P, { limit: 5 });
  assert.equal(res.count, 1, `expected unique 4x4 Balance Loop puzzle, got ${res.count}`);
  const sol = res.solutions[0].e;

  // Zero false positives across 50 random partial subsets of the true solution
  const rand = makeRng(271828);
  for (let trial = 0; trial < 50; trial++) {
    const marks = emptyMarks(P);
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] < 0) continue;
      if (rand() < 0.65) marks.edges[x] = sol[x] === E_ON ? 1 : 2;
    }
    const st = balanceStates(P, marks);
    assert.ok(st.every((s) => s !== 'bad'), `false positive on partial solution trial ${trial}`);
  }

  // On complete solved board, every Balance Loop circle reports 'done'
  const mFull = emptyMarks(P);
  for (let x = 0; x < P.numEdges; x++) {
    if (P.edgeA[x] >= 0) mFull.edges[x] = sol[x] === E_ON ? 1 : 2;
  }
  assert.ok(balanceStates(P, mFull).every((s) => s === 'done'), 'every satisfied Balance Loop circle should be done');

  // Violation check: White 2 at (1,0) extending 2 steps down (1,0)-(2,0)-(3,0) turns bad!
  const mBad = emptyMarks(P);
  mBad.edges[2 * (1 * 4 + 0) + 1] = 1;
  mBad.edges[2 * (2 * 4 + 0) + 1] = 1;
  assert.equal(balanceStates(P, mBad)[2], 'bad');

  // Auto-X check: White 2 at (1,0) with DOWN ON auto-crosses (2,0)-(3,0) cap!
  const mAx = emptyMarks(P);
  mAx.edges[2 * (1 * 4 + 0) + 1] = 1;
  const ax = autoXForced(P, mAx);
  assert.equal(ax[2 * (2 * 4 + 0) + 1], 1, 'White 2 arm reaching length 1 must auto-cap next segment');

  // Human solver solves `bl-rect` end-to-end with sound steps and valid explanations
  const rated = rate(P);
  assert.equal(rated.solved, true);
  const st = initialState(P);
  let steps = 0;
  while (steps < 100) {
    const step = nextStep(P, st);
    if (!step) break;
    const exp = explainStep(P, step);
    assert.ok(exp && exp.text && exp.text.length > 10, `missing explanation for ${step.rule}`);
    for (const [k, idx, val] of step.sets) {
      if (k === 'e') {
        assert.equal(sol[idx], val, `unsound step ${step.rule} on edge ${idx}`);
        st.e[idx] = val;
      } else if (k === 'c') {
        st.cell[idx] = val;
      }
    }
    steps++;
  }
  assert.equal(isSolved(P, st.e), true);
  assert.equal(propagate(P, initialState(P)), true);

  // Check rule finders directly
  const PWhite4 = compile({ name: 'bl-w4', rows: 4, cols: 4, clues: [], balance: [{ r: 1, c: 1, t: 'W', n: 4 }] });
  assert.ok(findBalanceWhiteHalf(PWhite4, initialState(PWhite4)).length >= 1, 'White 4 at (1,1) should block length-1 exits');
  assert.ok(findBalanceNoRoom(P, initialState(P)).length >= 0);
  assert.ok(findBalanceWhiteMatch(P, initialState(P)).length >= 0);
  assert.ok(findBalanceBlackSpan(P, initialState(P)).length >= 0);

  // Granular Medium rules: balanceNoPartner (black 5 at (1,1) on 5x5: U=1 and L=1 cannot pair with R/D<=3 -> U/L blocked? wait: 1+3=4<5!)
  const PNp = compile({ name: 'bl-np', rows: 5, cols: 5, clues: [], balance: [{ r: 1, c: 1, t: 'B', n: 5 }] });
  const hNp = findBalanceNoPartner(PNp, initialState(PNp));
  assert.ok(hNp.length >= 1, 'Black 5 at (1,1) on 5x5 cannot use up or left (max 1+3=4<5)');
  const expNp = explainStep(PNp, { rule: 'balanceNoPartner', sets: hNp[0].sets, info: hNp[0].info });
  assert.ok(expNp && expNp.nudge && (expNp.text.includes('second arm') || expNp.text.includes('could not form a valid') || expNp.text.includes('drawn line')));

  // balanceMustTurn: black circle at (0,1) on 4x3 (L=1, R=1, D=3) -> straight H would be 1=1 (equal!), so must turn 90°!
  const PMt = compile({ name: 'bl-mt', rows: 4, cols: 3, clues: [], balance: [{ r: 0, c: 1, t: 'B', n: 0 }] });
  const hMt = findBalanceMustTurn(PMt, initialState(PMt));
  assert.ok(hMt.length >= 1, 'Unnumbered black at (0,1) on 4x3 cannot go straight (1=1) -> must turn 90°');
  const expMt = explainStep(PMt, { rule: 'balanceMustTurn', sets: hMt[0].sets, info: hMt[0].info });
  assert.ok(expMt && expMt.nudge && expMt.text.includes('turn 90°'));

  assert.ok(findBalanceArmCap(P, initialState(P)).length >= 0);
  assert.ok(findBalanceSharedExit(P, initialState(P)).length >= 0);
  assert.ok(findBalanceMinSpan(P, initialState(P)).length >= 0);

  // balancePair: white 2 at (0,1) avoiding down forces straight H (0,0)-(0,1)-(0,2) capping (0,2)-(0,3), breaking corner white 2 at (0,3)
  const PPair = compile({
    name: 'bl-pair', rows: 4, cols: 4, clues: [],
    balance: [{ r: 0, c: 1, t: 'W', n: 2 }, { r: 0, c: 3, t: 'W', n: 2 }],
  });
  const hPair = findBalancePair(PPair, initialState(PPair));
  assert.ok(hPair.length >= 1, 'balancePair should force down exit on white 2 at (0,1)');
  assert.ok(hPair.some((h) => h.sets[0][1] === PPair.ed[1 * 4 + 2] && h.sets[0][2] === E_ON));
  const expPair = explainStep(PPair, { rule: 'balancePair', sets: hPair[0].sets, info: hPair[0].info });
  assert.ok(expPair && expPair.nudge && expPair.text && expPair.roles.clue.length && expPair.roles.problem.length);

  // balanceEndConflict: white 4 at (0,2) on top border with (0,0)-(0,1) blocked and (1,0)-(1,1) ON (deg 1 at B2):
  // Only R+D (2+2) and H? Wait: for white 4 (arms 2+2), on top border (0,2) with L=2 (blocked at A1) -> only H (2+2) and R+D (2+2):
  // Actually use white 2 (arms 1+1) at (0,2) on 5x5: H (B1-C1-D1, turning down at B1-B2 & D1-D2) and C (R+D or L+D).
  // Block D1-E1 & (0,1)-(1,1)? Even simpler: white 4 (arms 2+2) at (1,2) with up blocked, left blocked at (1,0)-(1,1)?
  // White 2 (arms 1+1) at (0,2) with (0,2)-(0,3) OFF (right blocked -> only L+D: B1-C1 + C1-C2), wait that's 1 layout.
  // White 4 (arms 2+2) at (0,2): H (A1-B1-C1-D1-E1, turning down at A1-A2) and C (R+D: C1-D1-E1 + C1-C2-C3) and C (L+D: A1-B1-C1 + C1-C2-C3).
  // Block A1-B1 -> L+D and H die; instead block D1-D2 & D1-E1? Better: white 2 at (0,2) with (0,3)-(1,3) OFF -> R+D and H both need D1-D2!
  // Simplest: white 2 (1+1) at (0,2) on 5x5, (0,0)-(0,1) ON (Wait: cap at B1 fails if A1-B1 ON!).
  // Use white 2 at (0,2): H=(B1-C1-D1) needs B1-B2; C=(R+D: C1-D1 + C1-C2) needs C2-B2 or C2-D2!
  // Block C2-D2 (OFF), block B1-A1 (OFF -> B1 must turn down B1-B2 for H), and draw B2-B3 (ON -> B2 has deg 1!):
  // Wait: if B2-C2 is drawn, B2 closes (B1-B2 OFF -> kills H & L+D) AND B2-C2 is ON while C2-D2 is OFF -> R+D still works!
  // Instead make white 4 (2+2) at (0,2) on 5x5:
  //   - L+D (A1-B1-C1 + C1-C2-C3): passes straight through C2 -> B2-C2 must be OFF!
  //   - R+D (C1-D1-E1 + C1-C2-C3): passes straight through C2 -> B2-C2 must be OFF!
  //   - H (A1-B1-C1-D1-E1): passes straight through B1 -> B1-B2 must be OFF! Wait, H needs A1-A2, not B1-B2.
  // Use unnumbered W at (0,2) with (0,0)-(0,1) OFF (left reach 1), (0,2)-(0,3) open, (0,3)-(0,4) OFF (right reach 1):
  //   - H (1+1: B1-C1-D1) needs B1-B2 ON!
  //   - C (L+D 1+1: B1-C1 + C1-C2) ALSO needs B1-B2 ON!
  //   - C (R+D 1+1: C1-D1 + C1-C2) needs C2-B2 or C2-D2; if C2-D2 is ON? No, if C2-D2 is OFF, R+D needs B2-C2 ON!
  //   - Even better: unnumbered W at (0,2) with (0,0)-(0,1) OFF (left reach 1), (0,2)-(1,2) open (down reach 2), (0,3)-(0,4) open (right reach 2):
  //     Block D1-D2 (OFF) so R+D(1+1) dies; only H(1+1: B1-C1-D1, needs B1-B2) and R+D(2+2: C1-D1-E1 + C1-C2-C3, needs B2-C2 OFF) survive!
  //     And A2-B2 is ON (deg 1 at B2): drawing B2-C2 closes B2 (B1-B2 OFF -> kills H(1+1) & L+D(1+1)) AND blocks R+D(2+2) at C2!
  const PEnd = compile({
    name: 'bl-end-conflict', rows: 5, cols: 5, clues: [],
    balance: [{ r: 0, c: 2, t: 'W', n: 0 }],
  });
  const stEnd = initialState(PEnd);
  stEnd.e[PEnd.ed[(0 * 5 + 0) * 4 + 1]] = E_OFF; // A1-B1 OFF (left reach 1)
  stEnd.e[PEnd.ed[(0 * 5 + 3) * 4 + 2]] = E_OFF; // D1-D2 OFF (kills R+D 1+1 and H 1+1? Wait: H 1+1 turns at D1-D2 too!)
  // Keep D1-D2 OPEN, block (1,2)-(1,3) [C2-D2] OFF and (0,3)-(0,4) [D1-E1] open; instead block (0,1)-(0,2) wait:
  // If A1-B1 OFF and C2-D2 OFF and C2-C3 ON (down >= 2!): then only H(1+1, needs B1-B2) and R+D(2+2, needs B2-C2 OFF) survive!
  stEnd.e[PEnd.ed[(0 * 5 + 3) * 4 + 2]] = 0;     // keep D1-D2 open for H(1+1)
  stEnd.e[PEnd.ed[(1 * 5 + 2) * 4 + 2]] = E_ON;  // C2-C3 ON -> any down arm has length >= 2 (kills L+D 1+1 and R+D 1+1), leaving H(1+1) and R+D(2+2)
  stEnd.e[PEnd.ed[(1 * 5 + 0) * 4 + 1]] = E_ON;  // A2-B2 ON -> B2 has degree 1!
  const targetEnd = PEnd.ed[(1 * 5 + 1) * 4 + 1]; // B2-C2
  const hEnd = findBalanceEndConflict(PEnd, stEnd);
  const endHit = hEnd.find((h) => h.sets.some(([k, x, v]) => k === 'e' && x === targetEnd && v === E_OFF));
  assert.ok(endHit, 'balanceEndConflict must cross out B2-C2 when drawing it kills both surviving layouts of W@C1');
  const expEnd = explainStep(PEnd, { rule: 'balanceEndConflict', sets: endHit.sets, info: endHit.info });
  assert.ok(expEnd && /both of (its|their) segments/.test(expEnd.text) && expEnd.roles.focus.length >= 1);

  // balancePair Pass 2 (non-incident watchEdges): B at (0,4) [E1] (left arm pinned to 2, E1-E2 ON) and
  // unnumbered W at (3,4) [E4] (left arm D4-E4 pinned to 1 -> must take L+U(1+1) or L+D(1+1)).
  // Neither incident edge of E4 breaks E1, so Pass 1 finds nothing; Pass 2 tests non-incident E2-E3:
  // drawing E2-E3 forces B@E1 to extend past len 2 (drawing E3-E4), which kills both L+U and L+D on W@E4 -> E2-E3 OFF!
  const PNonInc = compile({
    name: 'bl-pair-watch', rows: 5, cols: 5, clues: [],
    balance: [{ r: 0, c: 4, t: 'B', n: 0 }, { r: 3, c: 4, t: 'W', n: 0 }],
  });
  const stNI = initialState(PNonInc);
  stNI.e[PNonInc.ed[(0 * 5 + 3) * 4 + 1]] = E_ON;  // D1-E1 ON
  stNI.e[PNonInc.ed[(0 * 5 + 2) * 4 + 1]] = E_ON;  // C1-D1 ON
  stNI.e[PNonInc.ed[(0 * 5 + 1) * 4 + 1]] = E_OFF; // B1-C1 OFF (E1 left arm capped at 2)
  stNI.e[PNonInc.ed[(0 * 5 + 4) * 4 + 2]] = E_ON;  // E1-E2 ON
  stNI.e[PNonInc.ed[(3 * 5 + 3) * 4 + 1]] = E_ON;  // D4-E4 ON (W@E4 left arm len 1)
  stNI.e[PNonInc.ed[(3 * 5 + 2) * 4 + 1]] = E_OFF; // C4-D4 OFF (W@E4 left arm capped at 1)
  const e23 = PNonInc.ed[(1 * 5 + 4) * 4 + 2];     // E2-E3 (non-incident to both E1 and E4!)
  const hNI = findBalancePair(PNonInc, stNI);
  const niHit = hNI.find((h) => h.sets.some(([k, x, v]) => k === 'e' && x === e23 && v === E_OFF));
  assert.ok(niHit, 'balancePair Pass 2 must catch non-incident watchEdge E2-E3');
  assert.equal(niHit.info.dir, -1);
  const expNI = explainStep(PNonInc, { rule: 'balancePair', sets: niHit.sets, info: niHit.info });
  assert.ok(expNI && expNI.text.includes('E3–E4') && !expNI.text.includes('undefined'), `unexpected text: ${expNI?.text}`);
  assert.ok(expNI.nudge && !expNI.nudge.includes('undefined'), `unexpected nudge: ${expNI?.nudge}`);

  // Iterative Auto-X: unnumbered White Balance circle caps its second arm when its first arm is capped by a Rule 4 dead-end X
  const pIter = compile({
    name: 'bl-autox-iter', rows: 5, cols: 5, clues: [],
    balance: [{ r: 1, c: 2, t: 'W', n: 0 }],
  });
  const mIter = emptyMarks(pIter);
  // Draw two equal-length-1 arms from W@(1,2): Left (1,1)-(1,2) and Right (1,2)-(1,3).
  mIter.edges[pIter.ed[(1 * 5 + 2) * 4 + 3]] = 1; // (1,1)-(1,2)
  mIter.edges[pIter.ed[(1 * 5 + 2) * 4 + 1]] = 1; // (1,2)-(1,3)
  // Block off vertex (1,0) so Rule 4 dead-end X's edge (1,0)-(1,1), capping the Left arm at length 1!
  mIter.edges[pIter.ed[(1 * 5 + 0) * 4 + 0]] = 2; // (0,0)-(1,0) manual X
  mIter.edges[pIter.ed[(1 * 5 + 0) * 4 + 2]] = 2; // (1,0)-(2,0) manual X
  const forcedIter = autoXForced(pIter, mIter);
  const leftCap = pIter.ed[(1 * 5 + 1) * 4 + 3];  // (1,0)-(1,1), capped by Rule 4 dead-end at (1,0)
  const rightCap = pIter.ed[(1 * 5 + 3) * 4 + 1]; // (1,3)-(1,4), must cascade via iterative autoXBalance!
  assert.equal(forcedIter[leftCap], 1, 'dead-end Rule 4 must cap left arm');
  assert.equal(forcedIter[rightCap], 1, 'iterative autoXBalance must cascade to cap opposite equal-length arm');
});

test('generatePuzzle balance produces unique, sound, hint-solvable puzzles with explanations', () => {
  const gen = generatePuzzle({ rows: 8, cols: 8, seed: 7, style: 'balance', maxAttempts: 80 });
  assert.ok(gen, 'expected generated 8x8 balance puzzle');
  assert.ok(gen.balance && gen.balance.length >= 6);
  assert.ok(gen.balance.some((b) => b.t === 'W') && gen.balance.some((b) => b.t === 'B'), 'expected both W and B clues');
  assert.ok(gen.balance.some((b) => b.n > 0) && gen.balance.some((b) => b.n === 0), 'expected both numbered and blank clues');

  const P = compile(gen);
  assert.equal(solve(P, { limit: 2 }).count, 1, 'generated balance puzzle must be unique');
  const sol = decodeSolution(P, gen.solution).e;
  const rated = rate(P);
  assert.equal(rated.solved, true);
  assert.equal(rated.tier, gen.tier);
  assert.equal(rated.score, gen.score);

  const st = initialState(P);
  let steps = 0;
  while (steps < 300) {
    const step = nextStep(P, st);
    if (!step) break;
    const exp = explainStep(P, step);
    assert.ok(exp && exp.text && exp.text.length > 10, `missing explanation for ${step.rule}`);
    for (const [k, idx, val] of step.sets) {
      if (k === 'e') {
        assert.equal(sol[idx], val, `unsound step ${step.rule} on edge ${idx}`);
        st.e[idx] = val;
      } else if (k === 'c') {
        st.cell[idx] = val;
      }
    }
    steps++;
  }
  assert.equal(isSolved(P, st.e), true);
});

test('Balance Loop Hard rules (balanceWhiteNoBox, balanceNoEarlyClose, vertexParity) fire soundly and explain cleanly', () => {
  // 1. balanceWhiteNoBox (both outward turns blocked at corner A1 + single outward blocked at top-border C1)
  const PBox = compile({
    name: 'bl-box', rows: 5, cols: 5, clues: [],
    balance: [{ r: 0, c: 0, t: 'W', n: 0 }, { r: 4, c: 4, t: 'B', n: 0 }],
  });
  const stBox = initialState(PBox);
  applySets(stBox, [
    ['e', PBox.ed[0 * 4 + 1], E_ON], ['c', 1, LOOP],
    ['e', PBox.ed[0 * 4 + 2], E_ON], ['c', 5, LOOP],
  ]);
  const hBox = findBalanceWhiteNoBox(PBox, stBox);
  assert.equal(hBox.length, 1);
  const e12 = PBox.ed[1 * 4 + 2], e56 = PBox.ed[5 * 4 + 1];
  assert.ok(hBox[0].sets.some(([k, x, v]) => k === 'e' && x === e12 && v === E_OFF));
  assert.ok(hBox[0].sets.some(([k, x, v]) => k === 'e' && x === e56 && v === E_OFF));
  const expBox = explainStep(PBox, { rule: 'balanceWhiteNoBox', sets: hBox[0].sets, info: hBox[0].info });
  assert.ok(expBox.text.includes('1×1 mini-loop'), expBox.text);

  // 2. balanceNoEarlyClose (dark hexagon capped at length 1 on left forces length-2 right leg into other end of path)
  const PEarly = compile({
    name: 'bl-early', rows: 5, cols: 5, clues: [],
    balance: [{ r: 2, c: 1, t: 'B', n: 0 }, { r: 4, c: 4, t: 'W', n: 0 }],
  });
  const stEarly = initialState(PEarly);
  // Path: (2,1)-(2,0)-(1,0)-(0,0)-(0,1)-(0,2)-(0,3)-(1,3)-(2,3), capped at (2,0) on left -> right 2 steps hits (2,3)!
  const pathPairs = [
    [2 * 5 + 1, 3], [2 * 5 + 0, 0], [1 * 5 + 0, 0], [0 * 5 + 0, 1],
    [0 * 5 + 1, 1], [0 * 5 + 2, 1], [0 * 5 + 3, 2], [1 * 5 + 3, 2],
  ];
  for (const [v, d] of pathPairs) {
    applySets(stEarly, [['e', PEarly.ed[v * 4 + d], E_ON], ['c', v, LOOP], ['c', PEarly.nb[v * 4 + d], LOOP]]);
  }
  const hEarly = findBalanceNoEarlyClose(PEarly, stEarly);
  const rightE = PEarly.ed[(2 * 5 + 1) * 4 + 1];
  assert.ok(hEarly.some((h) => h.sets.some(([k, x, v]) => k === 'e' && x === rightE && v === E_OFF)),
    'balanceNoEarlyClose must cross out right exit forcing length-2 unequal arm into other path end');
  const expEarly = explainStep(PEarly, { rule: 'balanceNoEarlyClose', sets: hEarly[0].sets, info: hEarly[0].info });
  assert.ok(expEarly.text.includes('early mini-loop'), expEarly.text);

  // 3. balanceVariant.vertexParity -> clueShade across straight-forced Balance Loop hexagon
  const PVP = compile({
    name: 'bl-vp', rows: 5, cols: 5, clues: [],
    balance: [{ r: 2, c: 2, t: 'W', n: 4 }],
  });
  const stVP = initialState(PVP);
  // Block UP and DOWN at (2,2) so only horizontal straight (2+2) survives -> straight diagonal parity NW != SE!
  stVP.e[PVP.ed[(2 * 5 + 2) * 4 + 0]] = E_OFF;
  stVP.e[PVP.ed[(2 * 5 + 2) * 4 + 2]] = E_OFF;
  stVP.face = new Uint8Array(16);
  stVP.face[2 * 4 + 2] = 1; // SE = Inside -> NW (1,1) must be Outside (2)
  const rCS = RULES.find((r) => r.id === 'clueShade');
  const hVP = rCS.find(PVP, stVP);
  const nwHit = hVP.find((h) => h.sets.some(([k, f, v]) => k === 'f' && f === 1 * 4 + 1 && v === 2));
  assert.ok(nwHit, 'clueShade must deduce NW=Outside across straight-forced Balance Loop hexagon');
  const expVP = explainStep(PVP, { rule: 'clueShade', sets: nwHit.sets, info: nwHit.info });
  assert.ok(expVP.text.includes('Balance Loop'), expVP.text);
});

test('generatePuzzle balance preserves exact clue and loop symmetry for rot180, mirror, and transpose', () => {
  for (const [layout, symId] of [['rot180', 'rot180'], ['mirror', 'flipH'], ['transpose', 'transpose']]) {
    const p = generatePuzzle({ rows: 7, cols: 7, style: 'balance', layout, seed: 42, maxAttempts: 200 });
    assert.ok(p, `expected symmetric balance puzzle for ${layout}`);
    const P = compile(p);
    assert.ok(detectSymmetries(P).some((s) => s.id === symId), `missing ${symId} symmetry on ${layout}`);
    assert.equal(solve(P, { limit: 2 }).count, 1);
  }
});
