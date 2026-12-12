import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, parseCsv, initialState, propagate, E_ON, E_OFF, E_UNKNOWN } from '../js/logic.js';
import { VARIANTS, VARIANTS_CANONICAL, activeVariants, variantById } from '../js/variants/index.js';
import { buildHelpModel, hintClueLabel } from '../js/helptext.js';
import { explainStep } from '../js/explain.js';

const root = fileURLToPath(new URL('..', import.meta.url));

test('VARIANTS registry has complete, unique descriptors in priority and canonical order', () => {
  assert.deepEqual(VARIANTS.map((v) => v.id), ['corral', 'castlewall', 'midloop', 'slitherlink', 'inout', 'myopia', 'geradeweg']);
  assert.deepEqual(VARIANTS_CANONICAL.map((v) => v.id), ['slitherlink', 'midloop', 'castlewall', 'corral', 'inout', 'myopia', 'geradeweg']);

  const seenState = new Set();
  const seenCard = new Set();
  const seenAnchor = new Set();
  const seenField = new Set();
  const seenRuleFlag = new Set();
  for (const v of VARIANTS) {
    assert.equal(variantById(v.id), v);
    assert.equal(typeof v.name, 'string');
    assert.equal(typeof v.field, 'string');
    assert.equal(seenField.has(v.field), false, `duplicate field ${v.field}`);
    seenField.add(v.field);

    assert.equal(typeof v.ruleFlag, 'string');
    assert.equal(seenRuleFlag.has(v.ruleFlag), false, `duplicate ruleFlag ${v.ruleFlag}`);
    seenRuleFlag.add(v.ruleFlag);

    assert.equal(typeof v.closeInfoKey, 'string');
    assert.equal(typeof v.active, 'function');
    assert.equal(typeof v.compile, 'function');
    assert.equal(typeof v.serialize, 'function');
    assert.equal(typeof v.parseToken, 'function');
    assert.equal(typeof v.symmetry, 'function');
    assert.equal(typeof v.rotateCW, 'function');
    assert.equal(typeof v.isSatisfied, 'function');
    assert.equal(typeof v.firstUnsatisfiedOnClose, 'function');
    assert.equal(typeof v.clueStates, 'function');
    assert.equal(typeof v.autoX, 'function');
    assert.ok(Array.isArray(v.rules) && v.rules.length > 0);
    assert.equal(typeof v.explain, 'function');
    assert.equal(typeof v.describeChainStep, 'function');
    assert.equal(typeof v.describeCloseTarget, 'function');
    assert.equal(typeof v.describeBroke, 'function');
    assert.equal(typeof v.preservesSymmetry, 'function');
    assert.ok(v.docSection && typeof v.docSection.id === 'string' && typeof v.docSection.title === 'string');
    assert.equal(typeof v.badKeyPrefix, 'string');
    assert.ok(v.renderLayer === 'face' || v.renderLayer === 'overlay');
    assert.equal(typeof v.renderBoard, 'function');
    assert.equal(typeof v.renderPrint, 'function');
    assert.equal(typeof v.renderDoc, 'function');
    assert.equal(typeof v.auditLabel, 'string');
    assert.equal(typeof v.auditSeed, 'number');

    assert.equal(typeof v.stateKey, 'string');
    assert.equal(seenState.has(v.stateKey), false, `duplicate stateKey ${v.stateKey}`);
    seenState.add(v.stateKey);

    assert.equal(typeof v.helpCardId, 'string');
    assert.equal(seenCard.has(v.helpCardId), false, `duplicate helpCardId ${v.helpCardId}`);
    seenCard.add(v.helpCardId);

    assert.equal(typeof v.helpClause, 'string');
    assert.ok(v.helpClause.length > 10);

    assert.equal(typeof v.guideAnchor, 'string');
    assert.ok(v.guideAnchor.startsWith('#variant-'));
    assert.equal(seenAnchor.has(v.guideAnchor), false, `duplicate guideAnchor ${v.guideAnchor}`);
    seenAnchor.add(v.guideAnchor);
  }
  assert.equal(variantById('nonexistent'), null);
  assert.deepEqual(activeVariants(null), []);
});

test('buildHelpModel locks cards, controls, guideHref priority, and intro clauses across all 32 shipped clue combinations (plus null)', () => {
  // Null (pre-load default Masyu help)
  const mNull = buildHelpModel(null);
  assert.equal(mNull.introHtml, 'Draw <b>one single closed loop</b> along the grid lines visiting every circle, with no crossings or branches. Empty intersections are optional.');
  assert.equal(mNull.guideHref, 'docs/how_to_solve.html');
  assert.deepEqual(mNull.cards, {
    'help-card-white': true,
    'help-card-black': true,
    'help-card-slither': false,
    'help-card-midloop': false,
    'help-card-castle': false,
    'help-card-corral': false,
    'help-card-inout': false,
    'help-card-myopia': false,
    'help-card-geradeweg': false,
    'help-card-gray': false,
    'help-card-full': false,
    'help-card-voids': false,
  });
  assert.equal(mNull.fullCard, null);
  assert.deepEqual(mNull.controls, { 'help-ctrl-gray': false, 'help-ctrl-voids': false });

  // Scan every distinct clue-type combo in data/
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'data', 'manifest.json'), 'utf8'));
  const combos = new Map();
  for (const b of manifest.books) {
    const rows = parseCsv(fs.readFileSync(path.join(root, b.file), 'utf8'));
    for (const raw of rows) {
      const key = [
        raw.clues && raw.clues.length ? 'C' : '-',
        raw.clues && raw.clues.some((c) => c.t === 'G') ? 'G' : '-',
        raw.slither && raw.slither.length ? 'S' : '-',
        raw.midloop && raw.midloop.length ? 'M' : '-',
        raw.castle && raw.castle.length ? 'W' : '-',
        raw.corral && raw.corral.length ? 'K' : '-',
        raw.inout && raw.inout.length ? 'I' : '-',
        raw.myopia && raw.myopia.length ? 'A' : '-',
        raw.geradeweg && raw.geradeweg.length ? 'D' : '-',
        raw.fullBoard ? 'F' : '-',
        raw.givens && raw.givens.some((g) => g.v === 1) ? 'L' : '-',
        raw.givens && raw.givens.some((g) => g.v === 0) ? 'X' : '-',
        raw.voids && raw.voids.length ? 'V' : '-',
      ].join('');
      if (!combos.has(key)) combos.set(key, raw);
    }
  }
  assert.ok(combos.size >= 32, `expected >= 32 distinct combos, found ${combos.size}`);

  for (const [key, raw] of combos.entries()) {
    const P = compile({ ...raw });
    const m = buildHelpModel(P);
    const hasClues = Boolean(P.clues && P.clues.length > 0);
    const hasGray = Boolean(P.grays && P.grays.length > 0);
    const isFull = Boolean(P.fullBoard);
    const hasGivens = Boolean(P.hasGivens);
    const hasPlainVoids = Boolean(P.voids && P.voids.some((v) => !(P.hasInout && P.inoutVoidMask[v.r * P.cols + v.c])));

    // Card visibility must match exact active rulesets
    assert.equal(m.cards['help-card-white'], hasClues, `${key} white card`);
    assert.equal(m.cards['help-card-black'], hasClues, `${key} black card`);
    assert.equal(m.cards['help-card-slither'], Boolean(P.hasSlither), `${key} slither card`);
    assert.equal(m.cards['help-card-midloop'], Boolean(P.hasMidloop), `${key} midloop card`);
    assert.equal(m.cards['help-card-castle'], Boolean(P.hasCastle), `${key} castle card`);
    assert.equal(m.cards['help-card-corral'], Boolean(P.hasCorral), `${key} corral card`);
    assert.equal(m.cards['help-card-inout'], Boolean(P.hasInout), `${key} inout card`);
    assert.equal(m.cards['help-card-myopia'], Boolean(P.hasMyopia), `${key} myopia card`);
    assert.equal(m.cards['help-card-geradeweg'], Boolean(P.hasGeradeweg), `${key} geradeweg card`);
    assert.equal(m.cards['help-card-gray'], hasGray, `${key} gray card`);
    assert.equal(m.cards['help-card-full'], isFull, `${key} full card`);
    assert.equal(m.cards['help-card-voids'], hasPlainVoids, `${key} voids card`);

    // Controls visibility
    assert.equal(m.controls['help-ctrl-gray'], hasGray, `${key} gray control`);
    assert.equal(m.controls['help-ctrl-voids'], hasPlainVoids, `${key} voids control`);

    // Exact guide link priority: Corral -> Castle Wall -> Mid-loop -> Slitherlink -> Inout -> Myopia -> Geradeweg -> Gray -> Full -> Swiss -> ''
    const expectedHash = P.hasCorral ? '#variant-corral'
      : P.hasCastle ? '#variant-castlewall'
      : P.hasMidloop ? '#variant-midloop'
      : P.hasSlither ? '#variant-slitherlink'
      : P.hasInout ? '#variant-full'
      : P.hasMyopia ? '#variant-myopia'
      : P.hasGeradeweg ? '#variant-geradeweg'
      : hasGray ? '#variant-gray'
      : isFull ? '#variant-full'
      : hasPlainVoids ? '#variant-swiss'
      : '';
    assert.equal(m.guideHref, `docs/how_to_solve.html${expectedHash}`, `${key} guideHref`);

    // Intro sanity: always starts with core sentence and mentions every active variant clause
    assert.ok(m.introHtml.startsWith('Draw <b>one single closed loop</b> along the grid lines '), `${key} intro prefix`);
    for (const v of activeVariants(P)) {
      if (v.id === 'corral' && (P.hasOutCorral || P.hasGrayCorral)) {
        assert.ok(m.introHtml.includes('Corral number'), `${key} intro missing Corral clause`);
      } else {
        assert.ok(m.introHtml.includes(v.helpClause), `${key} intro missing clause for ${v.id}`);
      }
    }
    if (isFull) {
      assert.ok(m.fullCard, `${key} fullCard`);
      assert.equal(m.fullCard.title, hasGivens ? 'Simple Loop & givens' : 'Simple Loop');
      assert.equal(m.fullCard.showGiven, Boolean(hasGivens && P.givens.some((g) => g.v === 1)));
      assert.equal(m.fullCard.showWall, Boolean(hasGivens && P.givens.some((g) => g.v === 0)));
    } else {
      assert.equal(m.fullCard, null, `${key} fullCard should be null`);
    }

    // Registry-driven analyse stateKey parity
    const emptyMarks = { edges: new Uint8Array(P.numEdges), faces: new Uint8Array((P.rows - 1) * (P.cols - 1)) };
    for (const v of VARIANTS) {
      const st = v.active(P) ? v.clueStates(P, emptyMarks) : [];
      assert.ok(Array.isArray(st), `${key} ${v.stateKey} array`);
    }
  }
});

test('hintClueLabel preserves exact precedence across face clues, Castle Wall, Mid-loop, and Masyu circles', () => {
  const P = compile({
    name: 'hybrid_hint_lbl',
    rows: 6,
    cols: 6,
    clues: [{ r: 1, c: 1, t: 'W' }],
    midloop: [{ r: 2, c: 2, dir: 'C' }],
    castle: [{ r: 4, c: 4, wall: 'B', dir: 'U', n: 1 }],
  });
  const wCell = 1 * 6 + 1;
  const mCell = 2 * 6 + 2;
  const cwCell = 4 * 6 + 4;

  // Face clues take top precedence
  assert.equal(hintClueLabel(P, 'corralBound', { clue: [] }, { clue: [0] }), 'the clue');
  assert.equal(hintClueLabel(P, 'faceSlither', { clue: [wCell] }, { clue: [0] }), 'the clues');

  // Castle Wall alone vs combined with circle or Mid-loop
  assert.equal(hintClueLabel(P, 'castleCount', { clue: [cwCell] }, null), 'the Castle Wall clue');
  assert.equal(hintClueLabel(P, 'castleRayBound', { clue: [] }, null), 'the Castle Wall clue');
  assert.equal(hintClueLabel(P, 'imagineLocal', { clue: [cwCell, wCell] }, null), 'the clues');
  assert.equal(hintClueLabel(P, 'imagineLocal', { clue: [cwCell, mCell] }, null), 'the clues');

  // Mid-loop alone vs combined with circle
  assert.equal(hintClueLabel(P, 'midSymExtend', { clue: [mCell] }, null), 'the Mid-loop dot');
  assert.equal(hintClueLabel(P, 'midLengthForce', { clue: [] }, null), 'the Mid-loop dot');
  assert.equal(hintClueLabel(P, 'imagineLocal', { clue: [mCell, wCell] }, null), 'the clues');

  // Plain Masyu circle or non-clue step returns null (uses default legend label)
  assert.equal(hintClueLabel(P, 'whiteStraight', { clue: [wCell] }, null), null);
  assert.equal(hintClueLabel(P, 'deadEnd', { clue: [] }, null), null);
});

test('describeCloseTarget skips inactive variants and non-Slitherlink faces, and propagateSlitherFace handles generalized line-in', () => {
  // Pure Corral (no Slitherlink): bare `face` alongside `corralIdx` must never crash or match Slitherlink
  const Pk = compile({ name: 'close_corral', rows: 5, cols: 5, clues: [], corral: [{ r: 1, c: 1, n: 3 }] });
  const ek = explainStep(Pk, {
    rule: 'noEarlyClose',
    sets: [['e', 0, E_OFF]],
    info: { edge: 0, a: 0, b: 1, face: 0, corralIdx: 0 },
  });
  assert.ok(ek.text.includes('Corral clue 3'), `expected Corral close text, got: ${ek.text}`);

  // Slitherlink+Corral hybrid: bare `face` pointing at a Corral square (not a Slitherlink clue) must attribute to Corral
  const Ph = compile({
    name: 'close_hybrid',
    rows: 5,
    cols: 5,
    clues: [],
    slither: [{ r: 2, c: 2, n: 2 }],
    corral: [{ r: 0, c: 0, n: 3 }],
  });
  const eh = explainStep(Ph, {
    rule: 'noEarlyClose',
    sets: [['e', 0, E_OFF]],
    info: { edge: 0, a: 0, b: 1, face: 0, corralIdx: 0 },
  });
  assert.ok(eh.text.includes('Corral clue 3'), `expected Corral close text on hybrid, got: ${eh.text}`);
  assert.ok(!eh.text.includes('-1 square'), `must not misdescribe non-Slitherlink face: ${eh.text}`);

  // Generalized line-in inside propagateSlitherFace on a 2-square (on=0, unk=3, rem=2):
  // Square (1,1) has bottom side E_OFF and an outside line entering its NW corner (1,1) from above ->
  // remaining opposite side (right side of (1,1)) must be E_ON and left outside exit from (1,1) must be E_OFF!
  const Ps = compile({ name: 'sl_linein2', rows: 4, cols: 4, clues: [], slither: [{ r: 1, c: 1, n: 2 }] });
  const st = initialState(Ps);
  const f = 1 * 3 + 1;
  const fBot = Ps.faceEdges[f * 4 + 2];
  const fRight = Ps.faceEdges[f * 4 + 1];
  const nw = 1 * 4 + 1;
  const outUp = Ps.ed[nw * 4 + 0];
  const outLeft = Ps.ed[nw * 4 + 3];
  st.e[fBot] = E_OFF;
  st.e[outUp] = E_ON;
  assert.equal(propagate(Ps, st, -1, -1, true), true);
  assert.equal(st.e[fRight], E_ON, '2-square generalized line-in must force remaining opposite side E_ON');
  assert.equal(st.e[outLeft], E_OFF, '2-square generalized line-in must force other outside exit E_OFF');

  // Verify seedEdge incremental wake works when E_OFF on the 2-square is the triggering edge
  const stSeed = initialState(Ps);
  stSeed.e[outUp] = E_ON;
  assert.equal(propagate(Ps, stSeed, -1, -1, true), true);
  assert.equal(stSeed.e[fRight], E_UNKNOWN);
  stSeed.e[fBot] = E_OFF;
  assert.equal(propagate(Ps, stSeed, fBot, -1, true), true);
  assert.equal(stSeed.e[fRight], E_ON);
  assert.equal(stSeed.e[outLeft], E_OFF);
});
