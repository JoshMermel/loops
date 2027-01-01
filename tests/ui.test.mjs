import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, solve, encodeSolution, decodeSolution, puzzleHash, WHITE, BLACK } from '../js/logic.js';
import { createStore, persistProgress } from '../js/storage.js';
import { rotatePuzzleCW } from '../js/rotate.js';
import {
  isGivenEdge, emptyMarks, cloneMarks, sameMarks, isPristine, edgeBetween,
  xSolvedEdges, paintSolvedFaces, analyseBoard, saveKey, parseSavedFor, serializeMarks, deserializeMarks, marksFromSolution,
  createProgressTracker, createSessionHistory, parseBookPos, resolveBookPosition,
  encodeSharedPuzzle, decodeSharedPuzzle, MAX_SHARED_PARAM_LEN, applyHintTargets,
} from '../js/session.js';
import fs from 'node:fs';
import {
  bookPathOf, bookPathsOf, countTextForBook, resolvePickerView, classifyBrowseSections,
  buildArmoryBrowseSections, booksUnderPickerPath, pickRandomBook, pickRandomPuzzleIndex,
  builderPresetForPath, renderBookPickerDom,
} from '../js/bookpicker.js';
import { formatHintHeader } from '../js/hint_ui.js';
import { createOfflineUI } from '../js/offline_ui.js';
import { createModalManager, formatImportSummary, wireBackupButtons, wirePrintModal } from '../js/modals.js';
import { checkMarksAgainstSolution } from '../js/hintcheck.js';

function makeMemStorage() {
  const data = new Map();
  return {
    get length() { return data.size; },
    key(i) { return [...data.keys()][i] ?? null; },
    getItem(k) { return data.has(k) ? data.get(k) : null; },
    setItem(k, v) { data.set(String(k), String(v)); },
    removeItem(k) { data.delete(k); },
  };
}

function makeFakeElement(tag = 'div', id = '') {
  const listeners = new Map();
  const classes = new Set();
  const attrs = new Map();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    id,
    textContent: '',
    innerHTML: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    inert: false,
    focused: false,
    clicked: false,
    removed: false,
    children,
    classList: {
      add(...cs) { cs.forEach((c) => classes.add(c)); },
      remove(...cs) { cs.forEach((c) => classes.delete(c)); },
      contains(c) { return classes.has(c); },
      toggle(c, force) {
        const next = force === undefined ? !classes.has(c) : Boolean(force);
        if (next) classes.add(c); else classes.delete(c);
        return next;
      },
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    removeAttribute(k) { attrs.delete(k); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
    append(...nodes) { children.push(...nodes); },
    appendChild(n) { children.push(n); return n; },
    replaceChildren(...nodes) { children.length = 0; children.push(...nodes); },
    remove() { el.removed = true; },
    click() { el.clicked = true; el.dispatch('click', { target: el }); },
    focus() { el.focused = true; },
    querySelector(sel) {
      if (sel === '[data-close]') return children.find((c) => c.getAttribute?.('data-close') !== null) || null;
      return null;
    },
  };
  return el;
}

test('js/session.js tracks marks, canonical rotated saves, solved counts, and LRU session history', () => {
  const baseP = compile({
    name: 'sess_rect',
    rows: 4,
    cols: 3,
    clues: [{ r: 0, c: 0, t: 'B' }, { r: 3, c: 2, t: 'G' }],
    givens: [{ r: 0, c: 0, dir: 'H', v: 1 }],
  });
  const sol = solve(baseP, { limit: 2 }).solutions[0];
  baseP.solution = encodeSolution(baseP, sol);
  const rotP = rotatePuzzleCW(baseP);

  assert.equal(isGivenEdge(baseP, baseP.givens[0].edge), true);
  assert.equal(edgeBetween(baseP, 0, 1), 0);
  assert.equal(edgeBetween(baseP, 0, 5), -1);

  const m0 = emptyMarks(baseP);
  assert.equal(isPristine(m0, baseP), true);
  assert.equal(m0.edges[baseP.givens[0].edge], 1);

  const m1 = cloneMarks(m0);
  assert.equal(sameMarks(m0, m1), true);
  m1.edges[1] = 1;
  m1.grays[0] = WHITE;
  assert.equal(sameMarks(m0, m1), false);
  assert.equal(isPristine(m1, baseP), false);

  // Serialize / deserialize round-trip + corrupt JSON rejection
  const raw = serializeMarks(m1);
  const parsed = parseSavedFor(baseP, raw);
  assert.ok(parsed);
  assert.equal(parseSavedFor(baseP, '{bad'), null);
  assert.equal(parseSavedFor(baseP, JSON.stringify({ e: '01' })), null);
  const restored = deserializeMarks(baseP, parsed, { autoX: false, autoShade: false });
  assert.equal(restored.edges[1], 1);
  assert.equal(restored.grays[0], WHITE);

  // Wrong-length Auto-X (ae) string in a save must be ignored instead of partially loaded
  const badAe = deserializeMarks(
    baseP,
    { e: '0'.repeat(baseP.numEdges), ae: '1'.repeat(baseP.numEdges - 2) },
    { autoX: false, autoShade: false },
  );
  assert.equal(badAe.autoE.every((v) => v === 0), true);
  const goodAe = deserializeMarks(
    baseP,
    { e: '0'.repeat(baseP.numEdges), ae: '1'.repeat(baseP.numEdges) },
    { autoX: false, autoShade: false },
  );
  assert.equal(goodAe.autoE.some((v) => v === 1), true);

  // Progress tracker: save, load, markSolved, recordBookSolved, clearAllProgress
  const store = createStore(makeMemStorage());
  const tracker = createProgressTracker(store, (k, v) => persistProgress(store, k, v));
  assert.equal(tracker.hasSave(baseP), false);
  tracker.saveMarks(baseP, rotP, false, m1);
  assert.equal(tracker.hasSave(baseP), true);
  assert.ok(store.get(saveKey(baseP)));

  // Saving pristine marks removes the save
  tracker.saveMarks(baseP, rotP, false, m0);
  assert.equal(tracker.hasSave(baseP), false);

  // Mark solved + book solved count + paintSolvedFaces + analyseBoard
  const book = { id: 'demo', puzzles: [baseP] };
  assert.equal(tracker.markSolved(baseP, book), true);
  assert.equal(tracker.markSolved(baseP, book), false);
  assert.equal(tracker.bookSolvedMap().demo, 1);
  assert.equal(tracker.solvedSet().has(puzzleHash(baseP)), true);

  const mSol = emptyMarks(baseP);
  const dec = decodeSolution(baseP, baseP.solution);
  for (let x = 0; x < baseP.numEdges; x++) mSol.edges[x] = dec.e[x] === 1 ? 1 : 0;
  xSolvedEdges(baseP, mSol);
  paintSolvedFaces(baseP, mSol);
  assert.ok(mSol.faces.some((v) => v === 1));
  for (let x = 0; x < baseP.numEdges; x++) {
    if (baseP.edgeA[x] < 0) continue;
    assert.ok(mSol.edges[x] === 1 || mSol.edges[x] === 2);
    if (mSol.edges[x] === 2) assert.equal(mSol.autoE[x], 1);
  }
  const mFromSolOn = marksFromSolution(baseP, baseP.solution, { autoX: true, autoShade: true });
  for (let x = 0; x < baseP.numEdges; x++) {
    if (baseP.edgeA[x] >= 0) assert.notEqual(mFromSolOn.edges[x], 0);
  }
  const mFromSolOff = marksFromSolution(baseP, baseP.solution, { autoX: false, autoShade: false });
  assert.ok(mFromSolOff.edges.some((v, x) => baseP.edgeA[x] >= 0 && v === 0));
  const infoSolved = analyseBoard(baseP, mSol, { solved: true, autoShade: true });
  assert.deepEqual(infoSolved.clueState, ['', '']);
  assert.equal(infoSolved.badFaces.size, 0);

  // Non-circular impliedX / impliedShade: manual X and manual shade do not self-imply
  const pPlain = compile({ name: 'plain_implied', rows: 4, cols: 3, clues: [] });
  const mManual = emptyMarks(pPlain);
  const testEdge = edgeBetween(pPlain, 0, 1);
  mManual.edges[testEdge] = 2;
  mManual.faces[1] = 1; // manual shade on top-right face (row 0, col 1)
  const infoIsolated = analyseBoard(pPlain, mManual, { solved: false, autoX: true, autoShade: true });
  assert.equal(infoIsolated.impliedX[testEdge], 0);
  assert.equal(infoIsolated.impliedShade[1], 0);
  // Once drawn loop lines force testEdge (deg=2 at vertex 1) and face 1 (right border ON -> Inside), both become implied
  mManual.edges[edgeBetween(pPlain, 1, 2)] = 1;
  mManual.edges[edgeBetween(pPlain, 1, 4)] = 1;
  mManual.edges[edgeBetween(pPlain, 2, 5)] = 1;
  const infoForced = analyseBoard(pPlain, mManual, { solved: false, autoX: true, autoShade: true });
  assert.equal(infoForced.impliedX[testEdge], 1);
  assert.equal(infoForced.impliedShade[1], 1);

  // Grace-period preservation: during an intermediate tap (e.g. blank -> line before double-tap X),
  // preserveImplied holds prior impliedX / impliedShade so manually shaded dull cells do not flash darker.
  const pConflict = compile({
    name: 'grace_implied',
    rows: 3,
    cols: 3,
    clues: [],
    slither: [{ r: 1, c: 1, n: 1 }],
  });
  const mGrace = emptyMarks(pConflict);
  // Top border (1,2) ON -> f=1 (r=0,c=1) is Inside (1).
  // Top border (0,1), left border (0,3), and (3,4) ON -> deg=2 at v=3 auto-Xes (3,6) -> f=2 (r=1,c=0) is Outside (2).
  mGrace.edges[edgeBetween(pConflict, 1, 2)] = 1;
  mGrace.edges[edgeBetween(pConflict, 0, 1)] = 1;
  mGrace.edges[edgeBetween(pConflict, 0, 3)] = 1;
  mGrace.edges[edgeBetween(pConflict, 3, 4)] = 1;
  mGrace.faces[1] = 1; // manually shaded Inside (currently implied -> dull)
  mGrace.faces[2] = 2; // manually shaded Outside (currently implied -> dull)
  const infoBeforeTap = analyseBoard(pConflict, mGrace, { solved: false, autoX: true, autoShade: true });
  assert.equal(infoBeforeTap.impliedShade[1], 1);
  assert.equal(infoBeforeTap.impliedShade[2], 2);

  // Tap 1 temporarily places a line on bottom edge (7,8) of the 1-clue (f=3, r=1,c=1):
  // auto-X on the other 3 edges of the 1-clue links f=1 (Inside) and f=2 (Outside) via X's -> parity conflict clears impliedShade!
  mGrace.edges[edgeBetween(pConflict, 7, 8)] = 1;
  const infoNoGrace = analyseBoard(pConflict, mGrace, { solved: false, autoX: true, autoShade: true });
  assert.equal(infoNoGrace.impliedShade[1], 0, 'unbuffered conflict clears impliedShade');
  assert.equal(infoNoGrace.impliedShade[2], 0, 'unbuffered conflict clears impliedShade');
  const infoWithGrace = analyseBoard(pConflict, mGrace, {
    solved: false,
    autoX: true,
    autoShade: true,
    preserveImplied: infoBeforeTap,
  });
  assert.equal(infoWithGrace.impliedShade[1], 1, 'grace preserves prior impliedShade');
  assert.equal(infoWithGrace.impliedShade[2], 2, 'grace preserves prior impliedShade');
  // Respects disabled settings and solved state even when preserveImplied is passed
  const infoShadeOff = analyseBoard(pConflict, mGrace, {
    solved: false,
    autoX: true,
    autoShade: false,
    preserveImplied: infoBeforeTap,
  });
  assert.equal(infoShadeOff.impliedShade, null);
  const infoSolvedGrace = analyseBoard(pConflict, mGrace, {
    solved: true,
    autoX: true,
    autoShade: true,
    preserveImplied: infoBeforeTap,
  });
  assert.equal(infoSolvedGrace.solved, true);
  assert.equal(infoSolvedGrace.impliedShade, null);
  assert.equal(infoSolvedGrace.impliedX, null);

  // Merged Block Slitherlink wrongFaces deduplication: shading 1 merged 1x2 block wrong reports 1 wrongFace, not 2
  const pBs = compile({
    name: 'bs_wrong_face',
    rows: 3,
    cols: 3,
    clues: [],
    blocks: [{ n: 6, cells: [[0, 0], [0, 1]] }],
  });
  const bsSol = solve(pBs, { limit: 2 }).solutions[0];
  pBs.solution = encodeSolution(pBs, bsSol);
  const mBsWrong = emptyMarks(pBs);
  // All 6 borders of the 1x2 block are ON, so the block is Inside (1); shade it Outside (2) manually
  mBsWrong.faces[0] = 2;
  mBsWrong.faces[1] = 2;
  const chkBs = checkMarksAgainstSolution(pBs, mBsWrong);
  assert.deepEqual(chkBs.wrongFaces, [0], 'wrong merged block must deduplicate to a single canonical faceRep');
  assert.equal(chkBs.total, 1);

  tracker.saveMarks(baseP, rotP, false, m1);
  tracker.clearAllProgress();
  assert.equal(tracker.hasSave(baseP), false);
  assert.equal(tracker.solvedSet().size, 0);
  assert.deepEqual(tracker.bookSolvedMap(), {});

  // LRU session history: canonicalizes rotated undo/redo and evicts oldest entry past cap
  const hist = createSessionHistory(2);
  hist.stash(baseP, rotP, false, [m0], [m1]);
  const rRot = hist.restore(baseP, rotP, true);
  assert.equal(rRot.undo.length, 1);
  assert.equal(rRot.redo.length, 1);
  const p2 = compile({ name: 'h2', rows: 3, cols: 3, clues: [{ r: 0, c: 0, t: 'B' }] });
  const p3 = compile({ name: 'h3', rows: 3, cols: 3, clues: [{ r: 2, c: 2, t: 'B' }] });
  hist.stash(p2, null, false, [emptyMarks(p2)], []);
  hist.stash(p3, null, false, [emptyMarks(p3)], []);
  assert.equal(hist.size(), 2);
  assert.deepEqual(hist.restore(baseP, rotP, false), { undo: [], redo: [] });
  hist.clear();
  assert.equal(hist.size(), 0);

  // Item 1a: hash-based book position lookup survives book reordering and reports missing hashes cleanly
  const pA = compile({ name: 'a', rows: 4, cols: 4, clues: [{ r: 0, c: 0, t: 'B' }] });
  const pB = compile({ name: 'b', rows: 4, cols: 4, clues: [{ r: 0, c: 1, t: 'W' }] });
  const pC = compile({ name: 'c', rows: 4, cols: 4, clues: [{ r: 2, c: 2, t: 'B' }] });
  const hashB = puzzleHash(pB);
  assert.deepEqual(parseBookPos(2), { idx: 2, h: '' });
  assert.deepEqual(parseBookPos({ idx: 1, h: hashB }), { idx: 1, h: hashB });
  assert.deepEqual(
    resolveBookPosition([pC, pA, pB], { idx: 1, h: hashB }),
    { idx: 2, foundByHash: true, hashMissing: false },
  );
  assert.deepEqual(
    resolveBookPosition([pC, pA], { idx: 1, h: hashB }),
    { idx: 1, foundByHash: false, hashMissing: true },
  );
  assert.deepEqual(
    resolveBookPosition([pC, pA], 5),
    { idx: 1, foundByHash: false, hashMissing: false },
  );

  // Shared custom puzzle URL codec: UTF-8 name, commas, variants, solution/tier/score round-trip & invalid rejection
  const customP = compile({
    name: 'Josh’s "Mix", 4×4',
    rows: 4,
    cols: 4,
    clues: [{ r: 0, c: 0, t: 'B' }, { r: 2, c: 2, t: 'G' }],
    slither: [{ r: 1, c: 1, n: 2 }],
    tier: 'Hard',
    score: 123,
    rules: 'slither2;blackCorner',
  });
  const customSol = solve(customP, { limit: 2 }).solutions[0];
  customP.solution = encodeSolution(customP, customSol);
  const token = encodeSharedPuzzle(customP);
  assert.ok(token && /^[A-Za-z0-9_-]+$/.test(token));
  const decoded = decodeSharedPuzzle(token);
  assert.ok(decoded);
  assert.equal(decoded.name, customP.name);
  assert.equal(puzzleHash(decoded), puzzleHash(customP));
  assert.equal(decoded.solution, customP.solution);
  assert.equal(decoded.tier, 'Hard');
  assert.equal(decoded.score, 123);
  assert.equal(decodeSharedPuzzle(''), null);
  assert.equal(decodeSharedPuzzle('not valid!'), null);
  assert.equal(decodeSharedPuzzle('a'.repeat(MAX_SHARED_PARAM_LEN + 1)), null);
  // Multi-line CSV injection and oversized boards must be rejected
  const multiRow = btoa('a,4,4,0:0:B,,,,\nb,4,4,0:0:B,,,,').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  assert.equal(decodeSharedPuzzle(multiRow), null);
  const hugeRow = btoa('huge,61,61,0:0:B,,,,').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  assert.equal(decodeSharedPuzzle(hugeRow), null);

  // applyHintTargets: applies edges, merged Block Slitherlink faces, Masyu & Shingoki grays as manual marks, skipping givens
  const pApply = compile({
    name: 'apply_targets',
    rows: 3,
    cols: 3,
    clues: [{ r: 0, c: 0, t: 'G' }],
    shingoki: [{ r: 2, c: 2, n: 2, t: 'G' }],
    blocks: [{ n: 4, cells: [[0, 0], [0, 1]] }],
    givens: [{ r: 0, c: 0, dir: 'H', v: 1 }],
  });
  const mApply = emptyMarks(pApply);
  const givenE = pApply.givens[0].edge;
  const onE = edgeBetween(pApply, 1, 2);
  const offE = edgeBetween(pApply, 0, 3);
  mApply.edges[offE] = 2;
  mApply.autoE[offE] = 1; // auto-X should flip to manual when targeted by a hint
  const resApply = applyHintTargets(pApply, mApply, {
    segOn: [onE],
    segOff: [givenE, offE],
    faceIn: [0],
    faceOut: [2],
    grayWhite: [0],
    grayBlack: [8],
  });
  assert.equal(resApply.changed, true);
  assert.equal(resApply.lastCell, pApply.edgeA[onE]);
  assert.equal(mApply.edges[givenE], 1, 'given edge must not be overwritten');
  assert.equal(mApply.edges[onE], 1);
  assert.equal(mApply.autoE[onE], 0);
  assert.equal(mApply.edges[offE], 2);
  assert.equal(mApply.autoE[offE], 0);
  assert.equal(mApply.faces[0], 1);
  assert.equal(mApply.faces[1], 1, 'merged block sibling must be shaded together');
  assert.equal(mApply.faces[2], 2);
  assert.equal(mApply.grays[0], WHITE);
  assert.equal(mApply.shGrays[0], BLACK);
  // Repeating the identical target application reports changed: false
  assert.equal(applyHintTargets(pApply, mApply, { segOn: [onE], segOff: [offE], faceIn: [0], faceOut: [2], grayWhite: [0], grayBlack: [8] }).changed, false);
});

test('js/bookpicker.js resolves nested hierarchy, single-child unwrapping, and browse sections', () => {
  const groups = [
    { name: 'Start here', icon: '🌱' },
    { name: 'Castle Wall', icon: '🏰', subs: { Classic: { icon: '🏛', subs: { '7×7': {}, '10×10': {} } } } },
  ];
  const books = [
    { id: 'intro', name: 'Intro', group: 'Start here', count: 10 },
    { id: 'cw7b', name: 'CW 7x7 Beg', group: 'Castle Wall', sub: 'Classic', sub2: '7×7', count: 500 },
    { id: 'cw7m', name: 'CW 7x7 Med', group: 'Castle Wall', sub: 'Classic', sub2: '7×7', count: 500 },
    { id: 'cw10b', name: 'CW 10x10 Beg', group: 'Castle Wall', sub: 'Classic', sub2: '10×10', count: 500 },
    { id: 'armory', name: 'Armory', hidden: true, count: 59 },
    { id: 'file:mine.csv', name: 'mine.csv', count: 3 },
  ];

  assert.deepEqual(bookPathOf(books[1]), ['Castle Wall', 'Classic', '7×7']);
  assert.deepEqual(bookPathOf(books[5]), ['Your files']);
  assert.deepEqual(countTextForBook(books[0], { intro: 10 }), { text: '10 / 10 solved', done: true });
  assert.deepEqual(countTextForBook(books[0], { intro: 4 }), { text: '4 / 10 solved', done: false });

  // Root groups include "Your files" and skip hidden armory
  const root = resolvePickerView(groups, books, [], { intro: 2 }, 'cw7b');
  assert.equal(root.kind, 'root');
  assert.deepEqual(root.cards.map((c) => c.name), ['Start here', 'Castle Wall', 'Your files']);
  assert.equal(root.cards[0].onlyBook.id, 'intro');
  assert.equal(root.cards[1].current, true);

  // Single-child "Classic" wrapper auto-unwraps to sizes {7x7, 10x10}
  const cwView = resolvePickerView(groups, books, ['Castle Wall'], {}, 'cw7b');
  assert.equal(cwView.kind, 'branch');
  assert.deepEqual(cwView.cards.map((c) => c.name), ['7×7', '10×10']);
  assert.deepEqual(cwView.cards[0].nextPath, ['Castle Wall', 'Classic', '7×7']);
  assert.equal(cwView.cards[1].onlyBook.id, 'cw10b');

  // Navigating into 7x7 collapses back-path past the unwrapped Classic wrapper straight to Castle Wall
  const leaf = resolvePickerView(groups, books, ['Castle Wall', 'Classic', '7×7'], {}, 'cw7b');
  assert.equal(leaf.kind, 'books');
  assert.deepEqual(leaf.backPath, ['Castle Wall']);
  assert.equal(leaf.backLabel, '← Castle Wall');
  assert.equal(leaf.direct.length, 2);

  // Multi-path hybrids (`alsoIn`): one book entry appears under both parent families with shared state
  const hGroups = [
    {
      name: 'Masyu', icon: '⚪',
      subs: {
        Classic: { icon: '📚' },
        Hybrids: {
          icon: '🔀',
          subs: {
            Slitherlink: { icon: '⚪🔢', title: 'Masyu + Slitherlink', blurb: 'Masyu & Slitherlink' },
            Myopia: { icon: '⚪↔️', title: 'Masyu + Myopia', blurb: 'Masyu & Myopia' },
          },
        },
      },
    },
    {
      name: 'Slitherlink', icon: '🔢',
      subs: {
        Classic: { icon: '📚' },
        Hybrids: {
          icon: '🔀',
          subs: {
            Masyu: { icon: '🔢⚪', title: 'Slitherlink + Masyu', blurb: 'Masyu & Slitherlink' },
          },
        },
      },
    },
    {
      name: 'Myopia', icon: '↔️',
      subs: {
        Hybrids: {
          icon: '🔀',
          subs: {
            Masyu: { icon: '↔️⚪', title: 'Myopia + Masyu', blurb: 'Masyu & Myopia' },
          },
        },
      },
    },
  ];
  const hBooks = [
    { id: 'm1', name: 'Masyu Classic', group: 'Masyu', sub: 'Classic', count: 500 },
    { id: 's1', name: 'Slither Classic', group: 'Slitherlink', sub: 'Classic', count: 500 },
    { id: 'h-sm', name: 'Slitherlink + Masyu', label: 'Classic', group: 'Slitherlink', sub: 'Hybrids', sub2: 'Masyu', alsoIn: [['Masyu', 'Hybrids', 'Slitherlink']], count: 500 },
    { id: 'h-sg', name: 'Slitherlink + Gray', label: 'Gray', group: 'Slitherlink', sub: 'Hybrids', sub2: 'Masyu', alsoIn: [['Masyu', 'Hybrids', 'Slitherlink']], count: 500 },
    { id: 'h-mm', name: 'Myopia + Masyu', label: 'Classic', group: 'Myopia', sub: 'Hybrids', sub2: 'Masyu', alsoIn: [['Masyu', 'Hybrids', 'Myopia']], count: 500 },
  ];
  assert.deepEqual(bookPathsOf(hBooks[2]), [['Slitherlink', 'Hybrids', 'Masyu'], ['Masyu', 'Hybrids', 'Slitherlink']]);

  // Both Masyu and Slitherlink highlight as current when h-sm is open
  const hRoot = resolvePickerView(hGroups, hBooks, [], { 'h-sm': 7 }, 'h-sm');
  assert.equal(hRoot.cards.find((c) => c.name === 'Masyu').current, true);
  assert.equal(hRoot.cards.find((c) => c.name === 'Slitherlink').current, true);
  assert.equal(hRoot.cards.find((c) => c.name === 'Myopia').current, false);

  // Masyu -> Hybrids shows partner cards; single-book partner (Myopia) opens directly, 2-book partner (Slitherlink) drills in
  const mHyb = resolvePickerView(hGroups, hBooks, ['Masyu', 'Hybrids'], { 'h-sm': 7 }, 'h-sm');
  assert.equal(mHyb.kind, 'branch');
  assert.deepEqual(mHyb.cards.map((c) => c.name), ['Slitherlink', 'Myopia']);
  assert.equal(mHyb.cards[0].current, true);
  assert.deepEqual(mHyb.cards[0].nextPath, ['Masyu', 'Hybrids', 'Slitherlink']);
  assert.equal(mHyb.cards[1].onlyBook.id, 'h-mm');

  // Drilling into Masyu -> Hybrids -> Slitherlink shows custom title "Masyu + Slitherlink" and both books
  const mSl = resolvePickerView(hGroups, hBooks, ['Masyu', 'Hybrids', 'Slitherlink'], { 'h-sm': 7 }, 'h-sm');
  assert.equal(mSl.kind, 'books');
  assert.equal(mSl.title, 'Masyu + Slitherlink');
  assert.deepEqual(mSl.direct.map((d) => d.book.id), ['h-sm', 'h-sg']);
  assert.equal(mSl.direct[0].count.text, '7 / 500 solved');

  // Drilling in from the Slitherlink side shows the same 2 books with title "Slitherlink + Masyu"
  const sM = resolvePickerView(hGroups, hBooks, ['Slitherlink', 'Hybrids', 'Masyu'], { 'h-sm': 7 }, 'h-sm');
  assert.equal(sM.title, 'Slitherlink + Masyu');
  assert.deepEqual(sM.direct.map((d) => d.book.id), ['h-sm', 'h-sg']);

  // Browse section classifier: tier mode, oversized tail mode, size mode, flat mode
  const mk = (rows, cols, tier, rules = 'whiteStraight') => ({ rows, cols, tier, rules });
  const tierPlan = classifyBrowseSections([
    ...Array.from({ length: 40 }, () => mk(8, 8, 'Beginner')),
    ...Array.from({ length: 40 }, () => mk(8, 8, 'Medium')),
  ]);
  assert.equal(tierPlan.mode, 'tier');
  assert.deepEqual(tierPlan.sections.map((s) => s.label), ['Beginner', 'Medium']);
  assert.equal(tierPlan.jumps.length, 2);

  const tailPlan = classifyBrowseSections([
    mk(8, 8, 'Beginner'), mk(8, 8, 'Hard'), mk(10, 10, 'Expert'),
  ]);
  assert.equal(tailPlan.mode, 'oversizedTail');
  assert.deepEqual(tailPlan.sections.map((s) => s.label), ['Beginner', 'Hard', 'Bonus · 10×10']);

  // Unified book with smaller warm-up prefix + main tiers + oversized bonus tail
  const warmTailPlan = classifyBrowseSections([
    ...Array.from({ length: 25 }, () => mk(6, 6, 'Beginner')),
    ...Array.from({ length: 25 }, () => mk(8, 8, 'Beginner')),
    ...Array.from({ length: 20 }, () => mk(8, 8, 'Medium')),
    ...Array.from({ length: 10 }, () => mk(8, 8, 'Hard')),
    ...Array.from({ length: 10 }, () => mk(8, 8, 'Expert')),
    ...Array.from({ length: 5 }, () => mk(12, 10, 'Expert')),
  ]);
  assert.equal(warmTailPlan.mode, 'oversizedTail');
  assert.deepEqual(warmTailPlan.sections.map((s) => s.label), [
    'Warm-up · 6×6', 'Beginner', 'Medium', 'Hard', 'Expert', 'Bonus · 10×12',
  ]);
  assert.deepEqual(warmTailPlan.jumps.map((j) => j.label), [
    'Warm-up', 'Beginner', 'Medium', 'Hard', 'Expert', 'Bonus · 10×12',
  ]);

  // Unified book with smaller warm-up prefix and NO oversized tail (e.g. tasting book)
  const warmOnlyPlan = classifyBrowseSections([
    mk(6, 6, 'Beginner'), mk(8, 8, 'Beginner'), mk(8, 8, 'Medium'), mk(8, 8, 'Hard'), mk(8, 8, 'Expert'),
  ]);
  assert.equal(warmOnlyPlan.mode, 'warmupPrefix');
  assert.deepEqual(warmOnlyPlan.sections.map((s) => s.label), [
    'Warm-up · 6×6', 'Beginner', 'Medium', 'Hard', 'Expert',
  ]);

  // Square-dim puzzle (Vertex Slitherlink) labels warm-up and oversized bonus in square dimensions (5×5 / 10×10)
  const mkVs = (rows, cols, tier) => ({ rows, cols, tier, rules: 'vslitherLocal', vslither: [{ r: 0, c: 0, n: 2 }] });
  const vsPlan = classifyBrowseSections([
    mkVs(6, 6, 'Beginner'), mkVs(8, 8, 'Beginner'), mkVs(8, 8, 'Medium'), mkVs(11, 11, 'Expert'),
  ]);
  assert.equal(vsPlan.mode, 'oversizedTail');
  assert.deepEqual(vsPlan.sections.map((s) => s.label), [
    'Warm-up · 5×5', 'Beginner', 'Medium', 'Bonus · 10×10',
  ]);

  // Multiple oversized bonus sizes (e.g. Switchback 10×10 + 10×16) get distinct sequential bonus sections
  const multiTailPlan = classifyBrowseSections([
    mk(6, 6, 'Beginner'), mk(8, 8, 'Beginner'), mk(8, 8, 'Expert'),
    mk(10, 10, 'Expert'), mk(16, 10, 'Hard'),
  ]);
  assert.equal(multiTailPlan.mode, 'oversizedTail');
  assert.deepEqual(multiTailPlan.sections.map((s) => s.label), [
    'Warm-up · 6×6', 'Beginner', 'Expert', 'Bonus · 10×10', 'Bonus · 10×16',
  ]);

  // Mixed-size Expert + Expert+ (beyond hints) books must still section cleanly by tier (even when Expert+ spans both base and larger boards)
  const stuckPlan = classifyBrowseSections([
    mk(8, 8, 'Expert', 'imagineChain'), mk(8, 8, 'Expert', 'tryEdge'),
    mk(8, 8, 'Expert', 'unsolved'), mk(10, 10, 'Expert', 'unsolved'),
  ]);
  assert.equal(stuckPlan.mode, 'tier');
  assert.deepEqual(stuckPlan.sections.map((s) => s.label), ['Expert', 'Expert+ (beyond hints)']);

  const sizePlan = classifyBrowseSections([mk(6, 6, ''), mk(8, 8, '')]);
  assert.equal(sizePlan.mode, 'size');
  assert.deepEqual(sizePlan.sections.map((s) => s.label), ['6×6', '8×8']);

  const flatPlan = classifyBrowseSections(Array.from({ length: 150 }, () => mk(8, 8, 'Medium')));
  assert.equal(flatPlan.mode, 'flat');
  assert.deepEqual(flatPlan.jumps.map((j) => j.label), ['1–100', '101–150']);

  // Scoped Random puzzle selection helpers: root includes Loops Originals, excludes Labs & files, sub-paths scope accurately, prefers unsolved
  const randBooks = [
    { id: 'm1', group: 'Masyu', sub: 'Classic', count: 10 },
    { id: 's1', group: 'Slitherlink', sub: 'Classic', count: 10 },
    { id: 'orig1', group: 'Loops Originals', sub: 'Switchback', count: 24 },
    { id: 'lab1', group: 'Labs', count: 24 },
    { id: 'file:custom', group: 'Puzzle Builder', count: 5 },
    { id: 'armory', group: 'Hidden', hidden: true, count: 50 },
  ];
  assert.deepEqual(booksUnderPickerPath(randBooks, []).map((b) => b.id), ['m1', 's1', 'orig1']);
  assert.deepEqual(booksUnderPickerPath(randBooks, ['Slitherlink']).map((b) => b.id), ['s1']);
  assert.deepEqual(booksUnderPickerPath(randBooks, ['Loops Originals']).map((b) => b.id), ['orig1']);
  assert.deepEqual(booksUnderPickerPath(randBooks, ['Labs']).map((b) => b.id), ['lab1']);
  // pickRandomBook prefers books with unsolved puzzles remaining, falling back when all are solved
  assert.equal(pickRandomBook([randBooks[0], randBooks[1]], { m1: 10, s1: 3 }, () => 0).id, 's1');
  assert.equal(pickRandomBook([randBooks[0], randBooks[1]], { m1: 10, s1: 10 }, () => 0.9).id, 's1');
  // pickRandomPuzzleIndex skips solved puzzles and currentIdx when other unsolved puzzles exist
  const pR1 = compile({ name: 'r1', rows: 3, cols: 3, clues: [{ r: 0, c: 0, t: 'B' }] });
  const pR2 = compile({ name: 'r2', rows: 3, cols: 3, clues: [{ r: 0, c: 1, t: 'B' }] });
  const pR3 = compile({ name: 'r3', rows: 3, cols: 3, clues: [{ r: 1, c: 1, t: 'B' }] });
  const solvedR = new Set([puzzleHash(pR1)]);
  assert.deepEqual(pickRandomPuzzleIndex([pR1, pR2, pR3], solvedR, 1, () => 0), { idx: 2, allSolved: false });
  const allSolvedR = new Set([puzzleHash(pR1), puzzleHash(pR2), puzzleHash(pR3)]);
  const pickAll = pickRandomPuzzleIndex([pR1, pR2, pR3], allSolvedR, 1, () => 0);
  assert.equal(pickAll.allSolved, true);
  assert.notEqual(pickAll.idx, 1);

  // Armory Browse groups all illustrated rules by puzzle family with jump pills
  const armoryStates = JSON.parse(fs.readFileSync(new URL('../data/armory_states.json', import.meta.url), 'utf8'));
  const armoryPlan = buildArmoryBrowseSections(armoryStates);
  const totalListed = armoryPlan.sections.reduce((s, sec) => s + sec.items.length, 0);
  assert.equal(totalListed, Object.keys(armoryStates.byRule).length);
  assert.equal(armoryPlan.sections[0].label, 'Loop fundamentals');
  assert.equal(armoryPlan.jumps.length, armoryPlan.sections.length);
  assert.ok(armoryPlan.sections.some((s) => s.label === 'Masyu' && s.items.some((it) => it.rule === 'whiteStraight' && it.name === 'White goes straight')));

  // Hint header formatting defaults to clean player-friendly names (showDebug: false) and respects the debug toggle
  const hSample = { tier: 'Beginner', rule: 'slitherCount', ruleName: 'Satisfied number', weight: 2 };
  assert.deepEqual(
    formatHintHeader(hSample),
    { meta: 'Beginner · Satisfied number', repeatLabel: 'Satisfied number' },
  );
  assert.deepEqual(
    formatHintHeader(hSample, { showDebug: true, full: true, count: '' }),
    { meta: 'Beginner · Satisfied number (slitherCount, cost 2)', repeatLabel: 'slitherCount' },
  );
  assert.deepEqual(
    formatHintHeader(hSample, { showDebug: false, full: true, count: '' }),
    { meta: 'Beginner · Satisfied number', repeatLabel: 'Satisfied number' },
  );
  assert.deepEqual(
    formatHintHeader(hSample, { showDebug: false, full: false, count: ' · 1/2' }),
    { meta: 'Beginner · Satisfied number · 1/2 · where to look', repeatLabel: 'Satisfied number' },
  );
});

test('js/offline_ui.js serializes toggle/refresh/disable operations, aborts superseded ops, and guards offline state', async () => {
  const toggle = makeFakeElement('input');
  const desc = makeFakeElement('div');
  const actions = makeFakeElement('div');
  const refreshBtn = makeFakeElement('button');
  const toasts = [];
  let online = true;
  let books = [{ id: 'b1', file: 'data/b1.csv' }];
  let enabled = false;
  let abortedCount = 0;

  const api = {
    isOfflineSupported: () => true,
    getOfflineStatus: async (bs) => ({ supported: true, enabled, cached: enabled ? bs.length : 0, total: bs.length }),
    enableOffline: async (bs, { force, signal, onProgress }) => {
      onProgress(0, bs.length);
      if (signal.aborted) { abortedCount++; return { ok: false }; }
      await new Promise((r) => setTimeout(r, 5));
      if (signal.aborted) { abortedCount++; return { ok: false }; }
      enabled = true;
      onProgress(bs.length, bs.length);
      return { ok: true, force };
    },
    disableOffline: async () => { enabled = false; },
    syncMissingBooks: async () => ({ synced: 1 }),
    fetch: async () => new Response(JSON.stringify({
      books: [{ id: 'b1', file: 'data/b1.csv' }, { id: 'b2', file: 'data/b2.csv' }],
      groups: [{ name: 'G' }],
    }), { status: 200 }),
  };

  const ui = createOfflineUI({
    toggle, desc, actions, refreshBtn,
    getBooks: () => books,
    setManifest: (m) => { books = m.books; },
    toast: (msg) => toasts.push(msg),
    isOnline: () => online,
    api,
    win: null,
  });

  await ui.syncUI();
  assert.equal(toggle.checked, false);
  assert.equal(actions.hidden, true);
  assert.ok(desc.textContent.includes('all 1 puzzle books'));

  // Enable offline
  await ui.runSync(false);
  assert.equal(toggle.checked, true);
  assert.equal(actions.hidden, false);
  assert.equal(desc.textContent, 'Ready offline — all 1 books saved');

  // Force refresh fetches new manifest and shows toast
  await ui.runSync(true);
  assert.equal(books.length, 2);
  assert.equal(desc.textContent, 'Ready offline — all 2 books saved');
  assert.equal(toasts.at(-1), 'Offline copy updated.');

  // Refresh while offline is rejected cleanly with toast
  online = false;
  refreshBtn.click();
  assert.ok(toasts.at(-1).includes('Connect to the internet'));
  online = true;

  // Rapid enable -> disable: wait until enable is in-flight, then disable aborts it cleanly
  const pEnable = ui.runSync(false);
  await new Promise((r) => setTimeout(r, 1));
  const pDisable = ui.runDisable();
  await Promise.all([pEnable, pDisable]);
  assert.equal(abortedCount, 1);
  assert.equal(enabled, false);
  assert.equal(toggle.checked, false);

  // Also verify background sync runs when online and skips when offline
  online = false;
  assert.equal(ui.queueBackgroundSync(), null);
  online = true;
  await ui.queueBackgroundSync();

  // Background sync fired right after a queued user runSync MUST NOT abort the user op
  enabled = false;
  const prevAborts = abortedCount;
  const pUser = ui.runSync(false);
  const pBg = ui.queueBackgroundSync();
  assert.equal(pBg, null, 'queueBackgroundSync must skip while a user sync/disable is queued');
  await pUser;
  assert.equal(abortedCount, prevAborts);
  assert.equal(enabled, true);

  // Unsupported browser state disables toggle
  ui.renderStatus({ supported: false, enabled: false, cached: 0, total: 0 });
  assert.equal(toggle.disabled, true);
  assert.equal(actions.hidden, true);
});

test('js/modals.js manages inert/focus/escape cleanly and wires backup export/import', async () => {
  const container = makeFakeElement('div', 'game-container');
  const mainArea = makeFakeElement('main', 'main');
  const toastEl = makeFakeElement('div', 'toast');
  container.append(mainArea, toastEl);

  const openBtn = makeFakeElement('button', 'open-btn');
  const modal = makeFakeElement('div', 'test-modal');
  modal.classList.add('modal-hidden');
  const closeBtn = makeFakeElement('button');
  closeBtn.setAttribute('data-close', '');
  modal.append(closeBtn);

  const byId = new Map([['open-btn', openBtn], ['test-modal', modal]]);
  const mgr = createModalManager(container, (id) => byId.get(id));
  let opened = 0;
  const handle = mgr.setupModal('test-modal', 'open-btn', () => { opened++; });

  assert.equal(mgr.isOpen(), false);
  assert.equal(modal.inert, true);
  openBtn.click();
  assert.equal(opened, 1);
  assert.equal(mgr.isOpen(), true);
  assert.equal(mainArea.inert, true);
  assert.equal(toastEl.inert, false, 'toast must stay interactive while modal is open');
  assert.equal(closeBtn.focused, true);

  assert.equal(mgr.closeTop(), true);
  assert.equal(mgr.isOpen(), false);
  assert.equal(mainArea.inert, false);
  assert.equal(openBtn.focused, true);
  assert.equal(mgr.closeTop(), false);

  // Backdrop click closes modal
  handle.open();
  modal.dispatch('click', { target: modal });
  assert.equal(mgr.isOpen(), false);

  // Import summary formatter
  assert.equal(formatImportSummary({ solvedAdded: 2, savesAdded: 1, savesUpdated: 0, failed: 0 }), 'Imported progress (+2 solved, 1 save).');
  assert.equal(formatImportSummary({ solvedAdded: 0, savesAdded: 0, savesUpdated: 0, failed: 0 }), 'Backup imported — everything was already up to date.');
  assert.ok(formatImportSummary({ solvedAdded: 1, savesAdded: 0, savesUpdated: 0, failed: 1 }).includes('could not fit'));

  // Backup export & import wiring
  const store = createStore(makeMemStorage());
  store.set('loops_solved', JSON.stringify(['abc12345678901']));
  const exportBtn = makeFakeElement('button');
  const importBtn = makeFakeElement('button');
  const fileInput = makeFakeElement('input');
  const toasts = [];
  let createdLink = null;
  const fakeDoc = {
    body: makeFakeElement('body'),
    createElement(tag) { createdLink = makeFakeElement(tag); return createdLink; },
  };
  let revoked = null;
  const fakeUrl = {
    createObjectURL: () => 'blob:mock',
    revokeObjectURL: (u) => { revoked = u; },
  };
  let importedCount = 0;
  wireBackupButtons({
    exportBtn, importBtn, fileInput, store,
    onFull: () => {},
    onImported: () => { importedCount++; },
    toast: (m) => toasts.push(m),
    doc: fakeDoc,
    urlApi: fakeUrl,
  });

  exportBtn.click();
  assert.ok(createdLink && createdLink.clicked && createdLink.removed && createdLink.download.startsWith('loops-progress-'));
  assert.ok(toasts.at(-1).includes('Exported 1 solved'));

  importBtn.click();
  assert.equal(fileInput.clicked, true);

  const payload = JSON.stringify({
    app: 'loops',
    version: 1,
    solved: ['new12345678901'],
    saves: {},
  });
  await fileInput.dispatch('change', {
    target: { files: [{ text: async () => payload }], value: 'backup.json' },
  });
  // Allow async change handler to resolve
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(importedCount, 1);
  assert.ok(toasts.at(-1).includes('+1 solved'));
  assert.equal(revoked === null || revoked === 'blob:mock', true);

  // Print modal wiring: validates ranges, updates summary, persists prefs, and cleans up after print
  const pDemo = compile({ name: 'pm1', rows: 3, cols: 3, clues: [{ r: 0, c: 0, t: 'B' }, { r: 2, c: 2, t: 'B' }], tier: 'Beginner' });
  pDemo.solution = encodeSolution(pDemo, solve(pDemo, { limit: 2 }).solutions[0]);
  const printModalEl = makeFakeElement('div', 'print-modal');
  printModalEl.classList.add('modal-hidden');
  const printCloseBtn = makeFakeElement('button');
  printCloseBtn.setAttribute('data-close', '');
  printModalEl.append(printCloseBtn);
  const printBtn = makeFakeElement('button', 'print-btn');
  const settingsBtn = makeFakeElement('button', 'settings-btn');
  const selInput = makeFakeElement('input', 'print-selection');
  selInput.select = () => {};
  const sizeSel = makeFakeElement('select', 'print-size');
  sizeSel.options = [{ value: 'compact' }, { value: 'comfortable' }, { value: 'large' }];
  sizeSel.value = 'comfortable';
  const keyBox = makeFakeElement('input', 'print-answer-key');
  const errEl = makeFakeElement('div', 'print-error');
  const summaryEl = makeFakeElement('div', 'print-summary');
  const goBtn = makeFakeElement('button', 'print-go-btn');
  const bookNameEl = makeFakeElement('span', 'print-book-name');
  const bookTotalEl = makeFakeElement('span', 'print-book-total');
  const printRootEl = makeFakeElement('div', 'print-root');
  const printIds = new Map([
    ['print-modal', printModalEl], ['print-btn', printBtn], ['settings-btn', settingsBtn],
    ['print-selection', selInput], ['print-size', sizeSel], ['print-answer-key', keyBox],
    ['print-error', errEl], ['print-summary', summaryEl], ['print-go-btn', goBtn],
    ['print-book-name', bookNameEl], ['print-book-total', bookTotalEl], ['print-root', printRootEl],
  ]);
  const printMgr = createModalManager(container, (id) => printIds.get(id));
  let settingsClosed = 0;
  let printed = 0;
  let afterPrintCb = null;
  const fakeWin = {
    addEventListener(type, fn) { if (type === 'afterprint') afterPrintCb = fn; },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    print() { printed++; },
  };
  const fakePrintBody = makeFakeElement('body');
  const prevDoc = globalThis.document;
  const fakePrintDoc = {
    body: fakePrintBody,
    getElementById: (id) => (id === 'print-root' ? printRootEl : null),
    createElement(tag) {
      const n = makeFakeElement(tag);
      n.style = { setProperty() {} };
      n.insertAdjacentHTML = (_pos, html) => {
        const s = makeFakeElement('svg');
        s.style = {};
        s.html = html;
        n.children.push(s);
      };
      Object.defineProperty(n, 'lastElementChild', { get: () => n.children[n.children.length - 1] || null });
      return n;
    },
  };
  globalThis.document = fakePrintDoc;
  try {
    const pm = wirePrintModal({
      getById: (id) => printIds.get(id),
      modalManager: printMgr,
      settingsModal: { close: () => { settingsClosed++; } },
      store,
      getBook: () => ({ name: 'Demo Book', puzzles: [pDemo, pDemo] }),
      getIdx: () => 0,
      win: fakeWin,
      doc: fakePrintDoc,
    });
    printBtn.click();
    assert.equal(settingsClosed, 1);
    assert.equal(selInput.value, '1-2');
    await pm.ready();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(goBtn.disabled, false);
    assert.ok(summaryEl.textContent.includes('2 puzzles') && summaryEl.textContent.includes('answers'));

    // Invalid selection disables Print button
    selInput.value = '99';
    selInput.dispatch('input');
    assert.equal(goBtn.disabled, true);
    assert.equal(errEl.hidden, false);

    // Valid selection + click Go builds print root and calls window.print()
    selInput.value = '1-2';
    selInput.dispatch('input');
    goBtn.click();
    assert.equal(printed, 1);
    assert.equal(fakePrintBody.classList.contains('printing-booklet'), true);
    assert.ok(printRootEl.children.length >= 2);
    afterPrintCb();
    assert.equal(fakePrintBody.classList.contains('printing-booklet'), false);
    assert.equal(printRootEl.children.length, 0);
    assert.ok(pm.modal);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('renderBookPickerDom binds onPrefetch on book rows and single-book cards while skipping currentBookId', () => {
  const prevDoc = globalThis.document;
  const makeNode = (tag) => {
    const listeners = new Map();
    let _text = '';
    const n = {
      tag,
      className: '',
      get textContent() { return _text; },
      set textContent(v) { _text = String(v); this.children.length = 0; },
      children: [],
      attrs: new Map(),
      classList: { toggle() {}, add() {}, remove() {} },
      append(...kids) { this.children.push(...kids); },
      setAttribute(k, v) { this.attrs.set(k, v); },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      fire(ev) { for (const fn of listeners.get(ev) || []) fn(); },
    };
    return n;
  };
  const collectByClass = (root, cls, out = []) => {
    if (root.className && root.className.split(/\s+/).includes(cls)) out.push(root);
    for (const ch of root.children || []) collectByClass(ch, cls, out);
    return out;
  };
  globalThis.document = { createElement: (tag) => makeNode(tag) };
  try {
    const groups = [
      { name: 'Start here', icon: '🌱' },
      { name: 'Masyu', icon: '⚪', subs: { Classic: { icon: '🏛' } } },
    ];
    const books = [
      { id: 'intro', name: 'Intro', group: 'Start here', file: 'data/intro.csv', count: 10 },
      { id: 'm1', name: 'Masyu Beg', group: 'Masyu', sub: 'Classic', file: 'data/m1.csv', count: 500 },
      { id: 'm2', name: 'Masyu Med', group: 'Masyu', sub: 'Classic', file: 'data/m2.csv', count: 500 },
    ];
    const prefetched = [];
    const body = makeNode('div');

    // Root view: "Start here" unwraps to single book `intro` -> pointerenter triggers onPrefetch
    renderBookPickerDom({
      body, groups, books, path: [], solvedCounts: {}, currentBookId: 'm1',
      onPick: () => {}, onNavigate: () => {}, onPrefetch: (b) => prefetched.push(b.id),
    });
    const cards = collectByClass(body, 'bp-card');
    cards[0].fire('pointerenter'); // Start here -> onlyBook 'intro'
    cards[1].fire('pointerenter'); // Masyu folder -> not a single book
    assert.deepEqual(prefetched, ['intro']);

    // Leaf book list: skips already-open `m1`, prefetches `m2` on focus / touchstart
    prefetched.length = 0;
    renderBookPickerDom({
      body, groups, books, path: ['Masyu', 'Classic'], solvedCounts: {}, currentBookId: 'm1',
      onPick: () => {}, onNavigate: () => {}, onPrefetch: (b) => prefetched.push(b.id),
    });
    const rows = collectByClass(body, 'bp-book');
    assert.equal(rows.length, 2);
    rows[0].fire('pointerenter'); // m1 (currentBookId) -> skipped
    rows[1].fire('focus');        // m2 -> prefetched
    rows[1].fire('touchstart');   // m2 -> prefetched
    assert.deepEqual(prefetched, ['m2', 'm2']);

    // Top-row Build custom button: prominent at root without bottom duplicate card, genre-aware inside folders, surfaces saved custom shelf at top
    const opened = [];
    let warmed = 0;
    const withCustom = [
      ...books,
      { id: 'file:custom-builder', name: 'Custom Builder', group: 'Puzzle Builder', count: 3 },
    ];
    renderBookPickerDom({
      body, groups, books: withCustom, path: [], solvedCounts: {}, currentBookId: 'm1',
      onPick: () => {}, onNavigate: () => {},
      onOpenBuilder: (p, preset) => opened.push({ p, preset }),
      onWarmBuilder: () => { warmed++; },
      onRandom: () => {},
    });
    const rootBuild = collectByClass(body, 'bp-builder-btn');
    assert.equal(rootBuild.length, 1);
    assert.equal(rootBuild[0].textContent, '🛠 Build custom');
    assert.equal(collectByClass(body, 'bp-card').some((c) => c.textContent.includes('Puzzle Builder')), false, 'no duplicate bottom Puzzle Builder card');
    assert.equal(collectByClass(body, 'bp-custom-shelf').length, 1, 'saved custom puzzles shelf appears at top');
    rootBuild[0].fire('pointerenter');
    rootBuild[0].fire('click');
    assert.equal(warmed, 1);
    assert.deepEqual(opened[0], { p: [], preset: null });

    // Inside Masyu folder: shorter label + Masyu preset patch
    renderBookPickerDom({
      body, groups, books: withCustom, path: ['Masyu', 'Classic'], solvedCounts: {}, currentBookId: 'm1',
      onPick: () => {}, onNavigate: () => {},
      onOpenBuilder: (p, preset) => opened.push({ p, preset }),
      onRandom: () => {},
    });
    const subBuild = collectByClass(body, 'bp-builder-btn');
    assert.equal(subBuild.length, 1);
    assert.equal(subBuild[0].textContent, '🛠 Build');
    subBuild[0].fire('click');
    assert.equal(opened[1].preset.masyu, 'wb');
    assert.equal(opened[1].preset.slither, 'none');

    // Pure preset mapping checks across families, hybrids, Simple Loop sub-genres, and Labs
    assert.equal(builderPresetForPath([]), null);
    assert.equal(builderPresetForPath(['Start here']), null);
    assert.equal(builderPresetForPath(['Labs', 'Stuck Endgames']), null);
    assert.equal(builderPresetForPath(['Labs', 'Cape & Cove']).innieoutie, true);
    assert.equal(builderPresetForPath(['Labs', 'Water Walk']), null);
    assert.equal(builderPresetForPath(['Labs', 'Vertex Slitherlink']).vslither, true);
    assert.equal(builderPresetForPath(['Labs', 'Maxi Loop']), null);
    assert.equal(builderPresetForPath(['Loops Originals', 'Switchback']).switchback, true);
    assert.equal(builderPresetForPath(['Loops Originals', 'Turncoat']).turncoat, true);
    const cePreset = builderPresetForPath(['Loops Originals', 'Corridor & Elbow']);
    assert.equal(cePreset.corridorelbow, true);
    assert.equal(cePreset.fullBoard, true);
    assert.equal(builderPresetForPath(['Loops Originals']), null);
    assert.equal(builderPresetForPath(['Simple Loop']).fullBoard, true);
    assert.equal(builderPresetForPath(['Simple Loop', 'Uchisoto']).uchisoto, true);
    assert.equal(builderPresetForPath(['Slitherlink', 'Sheep & Wolves']).uchisoto, true);
    const hyb = builderPresetForPath(['Corral', 'Hybrids', 'Slitherlink']);
    assert.equal(hyb.corral, 'in');
    assert.equal(hyb.slither, 'standard');
    const simpleHyb = builderPresetForPath(['Masyu', 'Hybrids', 'Simple Loop']);
    assert.equal(simpleHyb.masyu, 'wb');
    assert.equal(simpleHyb.fullBoard, true);
    assert.equal(simpleHyb.givens, 'none');
  } finally {
    globalThis.document = prevDoc;
  }
});

test('createStorageNotice stays visible across toast hides, clears on successful save, and respects dismiss', async () => {
  const { createStorageNotice } = await import('../js/modals.js');
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="storage-notice"/, 'index.html must include dedicated #storage-notice banner');
  assert.match(html, /id="storage-notice-dismiss"/, 'index.html must include dismiss button for storage notice');

  const el = makeFakeElement('div', 'storage-notice');
  el.hidden = true;
  const dismissBtn = makeFakeElement('button', 'storage-notice-dismiss');
  const notice = createStorageNotice({ el, dismissBtn });

  assert.equal(notice.isVisible(), false);
  notice.show();
  assert.equal(el.hidden, false);
  assert.equal(notice.isVisible(), true);

  // Dismiss keeps it hidden across subsequent failures until a save succeeds
  dismissBtn.dispatch('click');
  assert.equal(el.hidden, true);
  notice.show();
  assert.equal(el.hidden, true, 'dismissed notice should not re-nag on every failed save');

  // Once a save succeeds, clear() resets dismissed state so future failures warn again
  notice.clear();
  assert.equal(el.hidden, true);
  notice.show();
  assert.equal(el.hidden, false, 'notice should appear again after a prior recovery');

  // Clearing while visible hides it immediately
  notice.clear();
  assert.equal(el.hidden, true);
  assert.equal(notice.isVisible(), false);

  // Key-scoped tracking: a smaller unrelated key succeeding must NOT clear a failed board save or reset dismissal
  notice.noteFailure('loops_save_p1');
  assert.equal(el.hidden, false);
  notice.noteSuccess('loops_elapsed_times');
  assert.equal(el.hidden, false, 'unrelated small save must not hide notice while loops_save_p1 failed');

  dismissBtn.dispatch('click');
  assert.equal(el.hidden, true);
  notice.noteSuccess('loops_elapsed_times');
  notice.noteFailure('loops_save_p1');
  assert.equal(el.hidden, true, 'unrelated small save must not reset player dismissal');

  // Once the failed key itself succeeds, notice clears and dismissal resets
  notice.noteSuccess('loops_save_p1');
  assert.equal(el.hidden, true);
  notice.noteFailure('loops_save_p2');
  assert.equal(el.hidden, false, 'after failed key recovers, a later failure should warn again');
});
