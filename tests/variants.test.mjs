import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, parseCsv, initialState, propagate, E_ON, E_OFF, E_UNKNOWN } from '../js/logic.js';
import { VARIANTS, VARIANTS_CANONICAL, activeVariants, variantById } from '../js/variants/index.js';
import { VARIANTS_WITH_RULES, variantWithRulesById } from '../js/variants/rules_index.js';
import { buildHelpModel, hintClueLabel } from '../js/helptext.js';
import { explainStep } from '../js/explain.js';
import { createStampSet, createGenGuard } from '../js/variants/_scratch.js';

const root = fileURLToPath(new URL('..', import.meta.url));

test('_scratch createStampSet and createGenGuard isolate generations and resize cleanly', () => {
  const s = createStampSet();
  s.next(10);
  assert.equal(s.has(3), false);
  assert.equal(s.testAndAdd(3), false);
  assert.equal(s.has(3), true);
  assert.equal(s.testAndAdd(3), true);
  s.add(9);
  assert.equal(s.has(9), true);
  // Resizing and starting a new generation clears membership in O(1)
  s.next(200);
  assert.equal(s.has(3), false);
  assert.equal(s.has(9), false);
  assert.equal(s.testAndAdd(150), false);
  assert.equal(s.has(150), true);

  const g = createGenGuard();
  const g1 = g.bump();
  const g2 = g.bump();
  assert.notEqual(g1, g2);
  assert.equal(g.current, g2);
});

test('VARIANTS registry has complete, unique descriptors in priority and canonical order', () => {
  const vIds = VARIANTS.map((v) => v.id);
  const cIds = VARIANTS_CANONICAL.map((v) => v.id);
  assert.ok(vIds.length >= 6);
  assert.deepEqual([...vIds].sort(), [...cIds].sort(), 'VARIANTS and VARIANTS_CANONICAL must contain the exact same variant set');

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
    assert.equal(typeof v.clueStates, 'function');
    assert.equal(typeof v.autoX, 'function');
    const vr = variantWithRulesById(v.id);
    assert.ok(vr, `missing VARIANTS_WITH_RULES entry for ${v.id}`);
    assert.equal(typeof vr.firstUnsatisfiedOnClose, 'function');
    assert.ok(Array.isArray(vr.rules) && vr.rules.length > 0);
    assert.equal(typeof vr.explain, 'function');
    assert.equal(typeof vr.describeChainStep, 'function');
    assert.equal(typeof vr.describeCloseTarget, 'function');
    assert.equal(typeof vr.describeBroke, 'function');
    assert.equal(typeof v.preservesSymmetry, 'function');
    assert.ok(vr.docSection && typeof vr.docSection.id === 'string' && typeof vr.docSection.title === 'string');
    assert.equal(typeof v.badKeyPrefix, 'string');
    assert.ok(v.renderLayer === 'face' || v.renderLayer === 'overlay');
    assert.equal(typeof v.renderBoard, 'function');
    assert.equal(typeof v.renderPrint, 'function');
    assert.equal(typeof vr.renderDoc, 'function');
    assert.equal(typeof vr.auditLabel, 'string');
    assert.equal(typeof vr.auditSeed, 'number');

    assert.equal(typeof v.stateKey, 'string');
    assert.equal(seenState.has(v.stateKey), false, `duplicate stateKey ${v.stateKey}`);
    seenState.add(v.stateKey);

    for (const cid of (v.helpCardIds || [v.helpCardId])) {
      assert.equal(typeof cid, 'string');
      assert.equal(seenCard.has(cid), false, `duplicate helpCardId ${cid}`);
      seenCard.add(cid);
    }

    assert.equal(typeof v.helpClause, 'string');
    assert.ok(v.helpClause.length > 10);

    assert.equal(typeof v.guideAnchor, 'string');
    assert.ok(v.guideAnchor.startsWith('#variant-'));
    assert.equal(seenAnchor.has(v.guideAnchor), false, `duplicate guideAnchor ${v.guideAnchor}`);
    seenAnchor.add(v.guideAnchor);
  }
  assert.equal(variantById('nonexistent'), null);
  assert.equal(variantWithRulesById('nonexistent'), null);
  assert.deepEqual(VARIANTS_WITH_RULES.map((v) => v.id), VARIANTS_CANONICAL.map((v) => v.id));
  const allowedWorkerKeys = new Set([
    'rules', 'explain', 'describeChainStep', 'vertexParity',
    'describeParityLink', 'faceParityCopy', 'describeCloseTarget', 'describeBroke',
    'firstUnsatisfiedOnClose',
    'docSection', 'renderDoc', 'auditLabel', 'auditSeed',
    'auditPreVoid', 'auditRaw', 'auditCompiled', 'auditDropClues',
  ]);
  const forbiddenCoreKeys = [
    'firstUnsatisfiedOnClose', 'propagateClue', 'propagateParity', 'propagateFace', 'applyFaceParity',
    'docSection', 'renderDoc', 'auditLabel', 'auditSeed',
    'auditPreVoid', 'auditRaw', 'auditCompiled', 'auditDropClues',
  ];
  for (let i = 0; i < VARIANTS_CANONICAL.length; i++) {
    const core = VARIANTS_CANONICAL[i];
    const full = VARIANTS_WITH_RULES[i];
    for (const wk of forbiddenCoreKeys) {
      assert.equal(wk in core, false, `core descriptor ${core.id} must not hold worker-only hook "${wk}" (move to *_rules.js)`);
    }
    for (const k of Object.keys(full)) {
      if (!(k in core)) {
        assert.ok(allowedWorkerKeys.has(k), `variant ${core.id} has non-worker hook "${k}" in *_rules.js instead of core descriptor`);
      }
    }
  }
  assert.deepEqual(activeVariants(null), []);
});

test('startup static import graph from js/main.js excludes worker-only rules and explainers', () => {
  const seen = new Set();
  const stack = ['js/main.js'];
  while (stack.length) {
    const rel = stack.pop();
    if (seen.has(rel)) continue;
    seen.add(rel);
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const m of src.matchAll(/(?:import|export)\s+[\s\S]*?from\s+['"](\.[^'"]+)['"]/g)) {
      stack.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])));
    }
  }
  const forbidden = [
    'js/logic.js',
    'js/dual_solver.js',
    'js/rating.js',
    'js/rule_names.js',
    'js/explain.js',
    'js/faceparity.js',
    'js/imagine.js',
    'js/generator.js',
    'js/help_cards.js',
    'js/variants/rules_index.js',
  ];
  for (const mod of forbidden) {
    assert.equal(seen.has(mod), false, `startup graph must not statically import worker-only module ${mod}`);
  }
  for (const mod of seen) {
    assert.equal(mod.endsWith('_rules.js'), false, `startup graph must not statically import split rules module ${mod}`);
  }
  let totalBytes = 0;
  for (const mod of seen) totalBytes += fs.statSync(path.join(root, mod)).size;
  assert.ok(totalBytes <= 890 * 1024, `startup JS weight regression: ${(totalBytes / 1024).toFixed(1)} KB exceeds 890 KB ceiling`);
});

test('RULE_NAMES covers every non-free rule in RULES with unique player-friendly names and no orphans', async () => {
  const { RULES } = await import('../js/rating.js');
  const { RULE_NAMES, ruleDisplayName } = await import('../js/rule_names.js');
  const nonFree = new Set(RULES.filter((r) => !r.free).map((r) => r.id));
  for (const id of nonFree) {
    assert.equal(typeof RULE_NAMES[id], 'string', `missing RULE_NAMES entry for ${id}`);
    assert.ok(RULE_NAMES[id].length >= 3, `RULE_NAMES[${id}] too short`);
    assert.equal(ruleDisplayName(id), RULE_NAMES[id]);
  }
  const seenNames = new Map();
  for (const [id, name] of Object.entries(RULE_NAMES)) {
    assert.ok(nonFree.has(id), `orphan RULE_NAMES entry "${id}" not in non-free RULES`);
    assert.equal(seenNames.has(name), false, `duplicate RULE_NAMES display name "${name}" on ${seenNames.get(name)} and ${id}`);
    seenNames.set(name, id);
  }
  assert.equal(ruleDisplayName('unknownRule'), 'unknownRule');
});

test('buildHelpModel locks cards, controls, guideHref priority, and intro clauses across all 32 shipped clue combinations (plus null)', () => {
  // Null (pre-load default Masyu help)
  const mNull = buildHelpModel(null);
  assert.equal(mNull.introHtml, 'Draw <b>one single closed loop</b> along the grid lines visiting every circle, with no crossings or branches. Empty dots have no rules — the loop may skip them, go straight, or turn freely.');
  assert.equal(mNull.guideHref, 'docs/how_to_solve.html');
  const expectedNullCards = {
    'help-card-white': true,
    'help-card-black': true,
    'help-card-gray': false,
    'help-card-full': false,
    'help-card-voids': false,
  };
  for (const v of VARIANTS) {
    for (const cid of (v.helpCardIds || [v.helpCardId])) expectedNullCards[cid] = false;
  }
  assert.deepEqual(mNull.cards, expectedNullCards);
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
        ...VARIANTS_CANONICAL.map((v) => (raw[v.field] && raw[v.field].length ? v.id[0].toUpperCase() : '-')),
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
    for (const v of VARIANTS) {
      const cardMap = v.helpCardsFor ? v.helpCardsFor(P) : null;
      for (const cid of (v.helpCardIds || [v.helpCardId])) {
        const expected = cardMap ? Boolean(cardMap[cid]) : v.active(P);
        assert.equal(m.cards[cid], expected, `${key} ${v.id} card ${cid}`);
      }
    }
    assert.equal(m.cards['help-card-gray'], hasGray, `${key} gray card`);
    assert.equal(m.cards['help-card-full'], isFull, `${key} full card`);
    assert.equal(m.cards['help-card-voids'], hasPlainVoids, `${key} voids card`);

    // Controls visibility
    assert.equal(m.controls['help-ctrl-gray'], hasGray || Boolean(P.hasGrayShingoki) || Boolean(P.hasGrayTurncoat), `${key} gray control`);
    assert.equal(m.controls['help-ctrl-voids'], hasPlainVoids, `${key} voids control`);

    // Exact guide link priority follows VARIANTS order, then Gray -> Full -> Swiss -> Masyu -> ''
    const firstVar = VARIANTS.find((v) => v.active(P));
    const expectedHash = firstVar ? (firstVar.id === 'inout' ? '#variant-full' : firstVar.guideAnchor)
      : hasGray ? '#variant-gray'
      : isFull ? '#variant-full'
      : hasPlainVoids ? '#variant-swiss'
      : hasClues ? '#puzzle-masyu'
      : '';
    assert.equal(m.guideHref, `docs/how_to_solve.html${expectedHash}`, `${key} guideHref`);

    // Intro sanity: always starts with core sentence and mentions every active variant clause
    assert.ok(m.introHtml.startsWith('Draw <b>one single closed loop</b> along the grid lines '), `${key} intro prefix`);
    for (const v of activeVariants(P)) {
      if (v.id === 'corral' && (P.hasOutCorral || P.hasGrayCorral)) {
        assert.ok(m.introHtml.includes('Corral number'), `${key} intro missing Corral clause`);
      } else {
        const clause = v.helpClauseFor ? v.helpClauseFor(P) : v.helpClause;
        assert.ok(m.introHtml.includes(clause), `${key} intro missing clause for ${v.id}`);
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
  assert.equal(hintClueLabel(P, 'castleTurnPair', { clue: [] }, null), 'the Castle Wall clue');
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

test('wiring conformance: every VARIANTS_CANONICAL entry maps to a generator style, reaches propagate(), and obeys occupiesVoidCell', async () => {
  const { ALL_STYLES } = await import('../js/generator.js');
  const { isPlainVoidCell, hasPlainVoids } = await import('../js/constants.js');

  const STYLE_FOR_VARIANT = {
    slitherlink: 'slither',
    midloop: 'midloop',
    castlewall: 'castle',
    corral: 'corral',
    inout: 'full-uchisoto',
    myopia: 'myopia',
    geradeweg: 'geradeweg',
    shingoki: 'shingoki',
    balance: 'balance',
    regionVisits: 'entry-exit',
    detour: 'detour',
    blockslither: 'blockslither',
    dotchi: 'dotchi',
    waterwalk: 'waterwalk',
    vslither: 'vslither',
    mukkonn: 'mukkonn',
    maxiloop: 'maxiloop',
    switchback: 'switchback',
    innieoutie: 'innieoutie',
    turncoat: 'turncoat',
    corridorelbow: 'corridorelbow',
  };

  // Minimal puzzle per variant where only that variant's propagator forces an edge from an empty state.
  const FORCED_FIXTURE = {
    slitherlink: { name: 'w_sl', rows: 4, cols: 4, clues: [], slither: [{ r: 1, c: 1, n: 0 }] },
    midloop: { name: 'w_ml', rows: 4, cols: 4, clues: [], midloop: [{ r: 0, c: 1, dir: 'C' }] },
    castlewall: { name: 'w_cw', rows: 4, cols: 4, clues: [], castle: [{ r: 1, c: 1, wall: 'W', dir: 'R', n: 0 }] },
    corral: { name: 'w_kr', rows: 4, cols: 4, clues: [], corral: [{ r: 0, c: 0, n: 3 }] },
    inout: { name: 'w_io', rows: 4, cols: 4, clues: [], inout: [{ r: 0, c: 0, side: 'I' }] },
    myopia: { name: 'w_my', rows: 4, cols: 4, clues: [], myopia: [{ r: 0, c: 1, mask: 1 }] },
    geradeweg: { name: 'w_gw', rows: 4, cols: 4, clues: [], geradeweg: [{ r: 0, c: 0, n: 3 }] },
    shingoki: { name: 'w_sh', rows: 4, cols: 4, clues: [], shingoki: [{ r: 0, c: 1, t: 'W', n: 2 }] },
    balance: { name: 'w_bl', rows: 4, cols: 4, clues: [], balance: [{ r: 0, c: 0, t: 'W', n: 2 }] },
    regionVisits: {
      name: 'w_rv', rows: 4, cols: 4, clues: [], fullBoard: true,
      regions: [0, 0, 1, 1, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
      regionVisits: [{ r: 0, c: 0, k: 2 }],
    },
    detour: {
      name: 'w_dt', rows: 4, cols: 4, clues: [], fullBoard: true,
      regions: [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
      detour: [{ r: 0, c: 0, n: 1 }],
    },
    blockslither: {
      name: 'w_bs', rows: 4, cols: 4, clues: [],
      blocks: [{ cells: [[0, 0], [0, 1]], n: 5 }],
    },
    dotchi: {
      name: 'w_dl', rows: 4, cols: 4, clues: [],
      regions: [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1],
      dotchi: [{ r: 0, c: 0, t: 'W' }, { r: 0, c: 2, t: 'W' }, { r: 3, c: 3, t: 'W' }],
    },
    waterwalk: {
      name: 'w_ww', rows: 4, cols: 4, clues: [],
      waterwalk: [{ r: 0, c: 0, n: 0 }, { r: 2, c: 0, n: 0 }, { r: 1, c: 0, n: 1 }],
    },
    vslither: {
      name: 'w_vs', rows: 4, cols: 4, clues: [],
      vslither: [{ r: 0, c: 0, n: 0 }],
    },
    mukkonn: {
      name: 'w_mk', rows: 4, cols: 4, clues: [], fullBoard: true,
      mukkonn: [{ r: 0, c: 0, dirs: [0, 3, 1, 0] }],
    },
    maxiloop: {
      name: 'w_mx', rows: 4, cols: 4, clues: [], fullBoard: true,
      regions: [0, 0, 1, 1, 0, 0, 1, 1, 2, 2, 3, 3, 2, 2, 3, 3],
      maxiloop: [{ r: 0, c: 0, n: 3 }],
    },
    switchback: {
      name: 'w_sb', rows: 4, cols: 4, clues: [],
      switchback: [{ r: 0, c: 1, t: 'U' }],
    },
    innieoutie: {
      name: 'w_iio', rows: 4, cols: 4, clues: [],
      innieoutie: [{ r: 0, c: 1, t: 'O' }],
    },
    turncoat: {
      name: 'w_tc', rows: 4, cols: 4, clues: [],
      turncoat: [{ r: 0, c: 1, t: 'A' }],
    },
    corridorelbow: {
      name: 'w_ce', rows: 6, cols: 6, clues: [], fullBoard: true,
      corridorelbow: [{ r: 0, c: 1, t: 'E' }],
    },
  };

  for (const v of VARIANTS_CANONICAL) {
    const style = STYLE_FOR_VARIANT[v.id];
    assert.ok(style && ALL_STYLES.has(style), `variant "${v.id}" must map to a registered generator style in ALL_STYLES`);
    const raw = FORCED_FIXTURE[v.id];
    assert.ok(raw, `variant "${v.id}" must have a propagate() conformance fixture`);
    const P = compile({ ...raw });
    assert.equal(v.active(P), true, `fixture for "${v.id}" must activate it`);
    const st = initialState(P);
    assert.equal(propagate(P, st), true, `propagate() must succeed on "${v.id}" fixture`);
    const decided = st.e.reduce((acc, ev) => acc + (ev !== E_UNKNOWN ? 1 : 0), 0);

    // Baseline without this variant's clues must deduce strictly fewer edges
    const baseRaw = { ...raw };
    delete baseRaw[v.field];
    const Pbase = compile(baseRaw);
    const stBase = initialState(Pbase);
    propagate(Pbase, stBase);
    const baseDecided = stBase.e.reduce((acc, ev) => acc + (ev !== E_UNKNOWN ? 1 : 0), 0);
    assert.ok(decided > baseDecided, `propagate() must reach "${v.id}" and deduce beyond baseline (${decided} vs ${baseDecided})`);
  }

  // occupiesVoidCell + precomputed plainVoidMask / hasPlainVoids
  const Pcw = compile({ name: 'v_cw', rows: 4, cols: 4, clues: [], castle: [{ r: 1, c: 1, wall: 'W', dir: '', n: -1 }] });
  assert.equal(hasPlainVoids(Pcw), false);
  assert.equal(isPlainVoidCell(Pcw, 1 * 4 + 1), false);

  const Psw = compile({ name: 'v_sw', rows: 4, cols: 4, clues: [], voids: [{ r: 1, c: 1 }] });
  assert.equal(hasPlainVoids(Psw), true);
  assert.equal(isPlainVoidCell(Psw, 1 * 4 + 1), true);
});

test('propagate() worklist, early-close, and closed-loop cleanup stay in sync across all variants (item 9)', async () => {
  const fs = await import('node:fs');
  const { E_ON, E_OFF } = await import('../js/logic.js');
  const logicSrc = fs.readFileSync(new URL('../js/logic.js', import.meta.url), 'utf8');
  const propStart = logicSrc.indexOf('export function propagate(');
  const propEnd = logicSrc.indexOf('\nexport function ', propStart + 1);
  const propSrc = logicSrc.slice(propStart, propEnd);

  // 1. Every worklist queue cleaned up at exit must appear in BOTH the inner while condition and the final exit check
  const cleanupQueues = [...propSrc.matchAll(/while \((\w+)Head !== \1Tail\) \{ in\w+Q\[/g)].map((m) => m[1]);
  assert.ok(cleanupQueues.length >= 12, `expected >= 12 worklist queues, found ${cleanupQueues.length}`);
  const innerCond = propSrc.match(/while \(ok && \(([^)]+)\)\)/)?.[1] || '';
  const exitCond = propSrc.match(/if \((cHead === cTail && [^)]+)\) break;/)?.[1] || '';
  for (const q of cleanupQueues) {
    assert.ok(innerCond.includes(`${q}Head !== ${q}Tail`), `propagate() inner worklist omits "${q}Head !== ${q}Tail"`);
    assert.ok(exitCond.includes(`${q}Head === ${q}Tail`), `propagate() final exit check omits "${q}Head === ${q}Tail"`);
  }

  // 2. Every variant's has* flag must appear in BOTH the early-close check and the closed-loop cleanup
  const variantFlags = [
    'hasSlither', 'hasMidloop', 'hasCastle', 'hasCorral', 'hasInout', 'hasMyopia',
    'hasGeradeweg', 'hasShingoki', 'hasBalance', 'hasRegionVisits', 'hasDetour', 'hasBlockSlither', 'hasDotchi', 'hasWaterwalk', 'hasVslither', 'hasMukkonn', 'hasMaxiloop', 'hasSwitchback', 'hasInnieOutie', 'hasTurncoat', 'hasCorridorElbow',
  ];
  assert.equal(variantFlags.length, VARIANTS_CANONICAL.length, 'update variantFlags when adding/removing a variant');
  const closeCleanup = propSrc.match(/if \((hasSlither \|\| [^)]+)\) \{/)?.[1] || '';
  for (const flag of variantFlags) {
    assert.ok(closeCleanup.includes(flag), `propagate() closed-loop cleanup omits "${flag}"`);
    assert.ok(propSrc.includes(`if (!forbid && ${flag})`), `propagate() early-close check omits "${flag}"`);
  }

  // 3. Behavioral early-close check: closing an open path that leaves Geradeweg or Shingoki unsatisfied is immediately forbidden
  const edgeOf = (P, r1, c1, r2, c2) => (
    r1 === r2 ? 2 * (r1 * P.cols + Math.min(c1, c2)) : 2 * (Math.min(r1, r2) * P.cols + c1) + 1
  );
  // 5x5 board, open path (1,1)-(1,2)-(1,3)-(2,3)-(2,2)-(2,1) with Geradeweg 3 at (1,2):
  // closing (1,1)-(2,1) caps the horizontal run at length 2 != 3, whereas extending left to (1,0) stays valid
  const Pgw = compile({ name: 'gw_close', rows: 5, cols: 5, clues: [], geradeweg: [{ r: 1, c: 2, n: 3 }] });
  const stGw = initialState(Pgw);
  for (const [r1, c1, r2, c2] of [[1, 1, 1, 2], [1, 2, 1, 3], [1, 3, 2, 3], [2, 3, 2, 2], [2, 2, 2, 1]]) {
    stGw.e[edgeOf(Pgw, r1, c1, r2, c2)] = E_ON;
  }
  assert.equal(propagate(Pgw, stGw), true);
  assert.equal(stGw.e[edgeOf(Pgw, 1, 1, 2, 1)], E_OFF, 'propagate() must forbid early close violating Geradeweg clue');

  // Same open path with Shingoki white 3 at (1,2): closing (1,1)-(2,1) caps straight run at 2 != 3
  const Psh = compile({ name: 'sh_close', rows: 5, cols: 5, clues: [], shingoki: [{ r: 1, c: 2, t: 'W', n: 3 }] });
  const stSh = initialState(Psh);
  for (const [r1, c1, r2, c2] of [[1, 1, 1, 2], [1, 2, 1, 3], [1, 3, 2, 3], [2, 3, 2, 2], [2, 2, 2, 1]]) {
    stSh.e[edgeOf(Psh, r1, c1, r2, c2)] = E_ON;
  }
  assert.equal(propagate(Psh, stSh), true);
  assert.equal(stSh.e[edgeOf(Psh, 1, 1, 2, 1)], E_OFF, 'propagate() must forbid early close violating Shingoki clue');
});

test('web rule cards stay pure puzzle rules without UI control instructions', async () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const { HELP_CARDS_HTML } = await import('../js/help_cards.js');
  assert.ok(HELP_CARDS_HTML && HELP_CARDS_HTML.length > 5000, 'missing HELP_CARDS_HTML');

  const uiControlRe = /\b(tap|click|drag|right-click|long-press)\b/i;
  const descs = [...HELP_CARDS_HTML.matchAll(/<p class="help-rule-desc"[^>]*>([\s\S]*?)<\/p>/g)];
  assert.ok(descs.length >= 20, `expected >= 20 help rule descriptions, got ${descs.length}`);
  for (const [, text] of descs) {
    assert.equal(uiControlRe.test(text), false, `help-rule-desc leaks UI control copy: ${text}`);
  }

  // Dynamic card descriptions from buildHelpModel must also stay free of UI controls
  const grayCorral = compile({
    name: 'gc', rows: 4, cols: 4, clues: [],
    corral: [{ r: 0, c: 0, n: 2, side: 'I' }, { r: 1, c: 1, n: 2, side: 'O' }, { r: 2, c: 2, n: 2, side: 'G' }],
  });
  const mCorral = buildHelpModel(grayCorral);
  assert.ok(mCorral.corralCard && !uiControlRe.test(mCorral.corralCard.descHtml), `corralCard leaks UI control copy: ${mCorral.corralCard?.descHtml}`);

  const fullWithGivens = compile({
    name: 'fg', rows: 4, cols: 4, clues: [], fullBoard: true,
    givens: [{ r: 0, c: 0, dir: 'H', v: 1 }, { r: 1, c: 1, dir: 'V', v: 0 }],
  });
  const mFull = buildHelpModel(fullWithGivens);
  assert.ok(mFull.fullCard && !uiControlRe.test(mFull.fullCard.descHtml), `fullCard leaks UI control copy: ${mFull.fullCard?.descHtml}`);

  // Universal Controls list covers shading numbered/clue squares once
  const controlsBlock = html.match(/<ul class="help-controls">[\s\S]*?<\/ul>/)?.[0] || '';
  assert.ok(controlsBlock.includes('including numbered or clue squares'), 'Controls shading bullet should mention numbered/clue squares');
});

test('docs/architecture.md stays in sync with VARIANTS, VARIANTS_CANONICAL, and pinned Firebase SDK version', async () => {
  const arch = fs.readFileSync(path.join(root, 'docs', 'architecture.md'), 'utf8');
  const { FIREBASE_SDK_SCRIPTS } = await import('../js/sync.js');

  const extractList = (label) => {
    const re = new RegExp(`\\*\\*\`${label}\`\\*\\* \\([^:]+: ([^)]+)\\)`);
    const m = arch.match(re);
    assert.ok(m, `docs/architecture.md missing ${label} list`);
    return [...m[1].matchAll(/`([^`]+)`/g)].map((x) => x[1]);
  };
  assert.deepEqual(extractList('VARIANTS'), VARIANTS.map((v) => v.id), 'docs/architecture.md VARIANTS list drifted from js/variants/index.js');
  assert.deepEqual(extractList('VARIANTS_CANONICAL'), VARIANTS_CANONICAL.map((v) => v.id), 'docs/architecture.md VARIANTS_CANONICAL list drifted from js/variants/index.js');

  const sdkVer = FIREBASE_SDK_SCRIPTS[0].src.match(/firebasejs\/([^/]+)\//)?.[1];
  assert.ok(sdkVer, 'could not parse Firebase SDK version from js/sync.js');
  assert.ok(arch.includes(`SDK \`${sdkVer}\``), `docs/architecture.md should reference Firebase SDK \`${sdkVer}\``);
});
