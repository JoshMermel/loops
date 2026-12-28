import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, solve, encodeSolution, decodeSolution } from '../js/logic.js';
import { parseSelection, layoutFor, planPrint, boardSvg, boardUnits, buildPrintRoot, printRulesModel, printRulesHtml, SITE_URL } from '../js/print.js';

const root = fileURLToPath(new URL('..', import.meta.url));

test('parseSelection parses ranges, singles, deduplicates, and rejects invalid inputs', () => {
  assert.deepEqual(parseSelection('1-3, 5, 2-4', 10), { ids: [1, 2, 3, 4, 5] });
  assert.deepEqual(parseSelection('7 - 9', 10), { ids: [7, 8, 9] });
  assert.ok(parseSelection('', 10).error);
  assert.ok(parseSelection('5-2', 10).error);
  assert.ok(parseSelection('0', 10).error);
  assert.ok(parseSelection('0-3', 10).error);
  assert.ok(parseSelection('11', 10).error);
  assert.ok(parseSelection('abc', 10).error);
  assert.equal(parseSelection('1-500', 500).ids.length, 500);
  assert.ok(parseSelection('1-501', 600).error);
});

test('layoutFor and planPrint fit multiple boards per page for A4/Letter', () => {
  const p6 = Array.from({ length: 20 }, (_, i) => ({ rows: 6, cols: 6, tier: 'Medium', name: `P${i + 1}` }));
  const plan = planPrint({ puzzles: p6, ids: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], keyIds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], size: 'comfortable' });
  assert.ok(plan.perPage >= 6, `expected >= 6 6x6 boards per page, got ${plan.perPage}`);
  assert.ok(plan.keyPerPage > plan.perPage, 'answer key should fit more boards per page');
  assert.ok(plan.puzzlePages >= 1);
  assert.ok(plan.keyPages >= 1);

  const p12 = [{ rows: 12, cols: 12, tier: 'Hard' }];
  const lay12 = layoutFor(p12, 7);
  assert.ok(lay12.cols >= 2 && lay12.rows >= 2, `expected >= 4 12x12 boards per page, got ${lay12.perPage}`);
  assert.ok(SITE_URL.startsWith('https://'));
});

test('boardSvg outputs fixed black-and-white SVG with white/black/gray circles and optional solution loop', () => {
  const P = compile({ name: 'p', rows: 3, cols: 3, clues: [{ r: 0, c: 0, t: 'B' }, { r: 2, c: 2, t: 'G' }, { r: 0, c: 1, t: 'W' }] });
  const sol = solve(P, { limit: 2 }).solutions[0];
  P.solution = encodeSolution(P, sol);

  const svgBlank = boardSvg(P, null);
  assert.ok(svgBlank.includes('class="print-grid-line"'));
  assert.ok(svgBlank.includes('stroke-dasharray="0.01 0.19"'));
  assert.ok(svgBlank.includes('stroke-linecap="round"'));
  assert.ok(svgBlank.includes('class="white-circle"'));
  assert.ok(svgBlank.includes('class="black-circle"'));
  assert.ok(svgBlank.includes('class="gray-circle"'));
  assert.ok(!svgBlank.includes('class="loop"'));

  const svgSol = boardSvg(P, decodeSolution(P, P.solution));
  assert.ok(svgSol.includes('class="loop"'));

  // Full-board with given line and given wall renders full-dot, given-line, and given-wall
  const Pfb = compile({
    name: 'pfb', rows: 4, cols: 4, clues: [], fullBoard: true,
    givens: [{ r: 0, c: 0, dir: 'H', v: 1 }, { r: 1, c: 1, dir: 'V', v: 0 }],
  });
  const svgFb = boardSvg(Pfb, null);
  assert.ok(svgFb.includes('class="full-dot"'));
  assert.ok(svgFb.includes('class="given-line"'));
  assert.ok(svgFb.includes('class="given-wall"'));

  // Slitherlink puzzle renders slither-num digits cleanly
  const Psl = compile({
    name: 'psl', rows: 4, cols: 4, clues: [],
    slither: [{ r: 0, c: 0, n: 3 }, { r: 1, c: 2, n: 0 }],
  });
  const svgSl = boardSvg(Psl, null);
  assert.ok(svgSl.includes('class="slither-num"'));
  assert.ok(svgSl.includes('>3</text>') && svgSl.includes('>0</text>'));

  // Swiss cheese voids render interior void fill and boardUnits matches viewBox exactly
  const Psw = compile({
    name: 'psw', rows: 5, cols: 6, clues: [],
    voids: [{ r: 2, c: 2 }],
    midloop: [{ r: 0, c: 1, dir: 'H' }, { r: 4, c: 4, dir: 'C' }],
  });
  const svgSw = boardSvg(Psw, null);
  assert.ok(svgSw.includes('class="void-hole-print"'));
  assert.ok(svgSw.includes('class="midloop-dot"'));
  const vb = /viewBox="[^"]+ [^"]+ ([\d.]+) ([\d.]+)"/.exec(svgSw);
  assert.ok(vb);
  const [uw, uh] = boardUnits(Psw);
  assert.ok(Math.abs(Number(vb[1]) - uw) < 1e-6 && Math.abs(Number(vb[2]) - uh) < 1e-6);
});

test('style.css has no unscoped screen rules that collide with print SVG classes', () => {
  const svgs = [
    boardSvg(compile({ name: 'a', rows: 4, cols: 4, clues: [{ r: 0, c: 0, t: 'B' }, { r: 0, c: 1, t: 'W' }, { r: 2, c: 2, t: 'G' }] })),
    boardSvg(compile({ name: 'b', rows: 4, cols: 4, clues: [], fullBoard: true, givens: [{ r: 0, c: 0, dir: 'H', v: 1 }, { r: 1, c: 1, dir: 'V', v: 0 }] })),
    boardSvg(compile({ name: 'c', rows: 5, cols: 5, clues: [], voids: [{ r: 2, c: 2 }], slither: [{ r: 0, c: 0, n: 2 }], midloop: [{ r: 0, c: 1, dir: 'H' }] })),
    boardSvg(compile({ name: 'd', rows: 5, cols: 5, clues: [], castle: [{ r: 0, c: 1, wall: 'B', dir: 'D', n: 1 }, { r: 2, c: 2, wall: 'W', dir: '', n: -1 }, { r: 4, c: 3, wall: 'G', dir: 'L', n: 0 }] })),
  ];
  const printClasses = new Set();
  for (const s of svgs) {
    for (const m of s.matchAll(/class="([^"]+)"/g)) {
      for (const cls of m[1].split(/\s+/)) if (cls !== 'print-board') printClasses.add(cls);
    }
  }
  const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of css.matchAll(/([^{}@]+)\{/g)) {
    const selList = m[1].trim();
    if (!selList) continue;
    for (const sel of selList.split(',').map((x) => x.trim())) {
      if (!sel || sel.includes('#print-root') || sel.includes('#board') || sel.includes('.help-fig')) continue;
      for (const cls of printClasses) {
        const re = new RegExp(`\\.${cls}(?![a-zA-Z0-9_-])`);
        assert.equal(re.test(sel), false, `unscoped CSS selector "${sel}" collides with print SVG class ".${cls}"`);
      }
    }
  }
});

test('buildPrintRoot builds puzzle pages and answer key pages with mm-sized SVGs', () => {
  const P = compile({ name: 'pr1', rows: 3, cols: 3, clues: [{ r: 0, c: 0, t: 'B' }, { r: 2, c: 2, t: 'B' }], tier: 'Beginner' });
  const sol = solve(P, { limit: 2 }).solutions[0];
  P.solution = encodeSolution(P, sol);

  const makeNode = (tag) => {
    const props = {};
    const children = [];
    let text = '';
    const node = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      href: '',
      get textContent() { return text; },
      set textContent(v) { text = String(v); if (text === '') children.length = 0; },
      innerHTML: '',
      children,
      get childElementCount() { return children.length; },
      style: {
        setProperty(k, v) { props[k] = String(v); },
        get props() { return props; },
      },
      append(...ns) { children.push(...ns); },
      appendChild(n) { children.push(n); return n; },
      insertAdjacentHTML(_pos, html) {
        const svgNode = makeNode('svg');
        svgNode.html = html;
        children.push(svgNode);
      },
      get lastElementChild() { return children[children.length - 1] || null; },
    };
    return node;
  };

  const body = makeNode('body');
  const prevDoc = globalThis.document;
  globalThis.document = {
    body,
    getElementById(id) { return body.children.find((c) => c.id === id) || null; },
    createElement: makeNode,
  };

  try {
    const rootEl = buildPrintRoot({
      book: { title: 'Test Book' },
      puzzles: [P, P],
      ids: [1, 2],
      size: 'comfortable',
      includeKey: true,
      solutionOf: (p) => decodeSolution(p, p.solution),
    });
    assert.equal(rootEl.id, 'print-root');
    // 1 puzzle page + 1 answer key page
    assert.equal(rootEl.children.length, 2);
    const puzzlePage = rootEl.children[0];
    const keyPage = rootEl.children[1];
    assert.equal(puzzlePage.className, 'print-page');
    assert.ok(keyPage.children[0].children[2].textContent.includes('Answers'));
    const firstSvg = puzzlePage.children[1].children[0].lastElementChild;
    assert.ok(firstSvg.style.width.endsWith('mm') && firstSvg.style.height.endsWith('mm'));
    assert.ok(firstSvg.html.includes('<svg '));
    const keySvg = keyPage.children[1].children[0].lastElementChild;
    assert.ok(keySvg.html.includes('class="loop"'));

    // With includeRules=true and a small puzzle count, printed rules render inline on page 1 before the puzzle grid
    const rulesRoot = buildPrintRoot({
      book: { title: 'Test Book' },
      puzzles: [P, P],
      ids: [1, 2],
      size: 'comfortable',
      includeKey: false,
      includeRules: true,
      solutionOf: (p) => decodeSolution(p, p.solution),
    });
    assert.equal(rulesRoot.children.length, 1);
    const page1Classes = rulesRoot.children[0].children.map((c) => c.className);
    assert.deepEqual(page1Classes, ['print-head', 'print-rules', 'print-grid']);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('printRulesModel and planPrint render concise Page-1 rules & symbols banner when includeRules is true', () => {
  const mixed = [
    compile({ name: 'm1', rows: 6, cols: 6, clues: [{ r: 0, c: 0, t: 'B' }, { r: 2, c: 2, t: 'W' }], corral: [{ r: 1, c: 1, n: 3, side: 'G' }] }),
    compile({ name: 'm2', rows: 6, cols: 6, clues: [{ r: 1, c: 1, t: 'G' }], slither: [{ r: 0, c: 0, n: 2 }] }),
  ];
  const m = printRulesModel(mixed);
  assert.ok(m.goal.includes('visiting every circle'));
  assert.deepEqual(m.items.map((i) => i.id), ['white', 'black', 'gray', 'slither', 'corral']);
  const html = printRulesHtml(mixed);
  assert.ok(html.includes('print-rules') && html.includes('<svg'));

  const many = Array.from({ length: 12 }, (_, i) => ({ rows: 8, cols: 8, tier: 'Medium', name: `P${i + 1}` }));
  const plan = planPrint({ puzzles: many, ids: Array.from({ length: 12 }, (_, i) => i + 1), size: 'comfortable', includeRules: true });
  assert.equal(plan.rulesPage, false);
  assert.equal(plan.rulesPages, 0);
  assert.ok(plan.page1Layout.perPage <= plan.puzzleLayout.perPage);
  assert.ok(plan.puzzlePages >= 2);
});

test('multi-genre kitchen-sink puzzle moves rules onto a dedicated Page 1 so puzzles keep their header and full size', () => {
  const kitchenSink = compile({
    name: 'ks1',
    rows: 12,
    cols: 12,
    tier: 'Expert',
    clues: [{ r: 0, c: 0, t: 'W' }, { r: 0, c: 2, t: 'B' }, { r: 0, c: 4, t: 'G' }],
    slither: [{ r: 1, c: 1, n: 2 }],
    midloop: [{ r: 2, c: 2, dir: 'C' }],
    castle: [{ r: 3, c: 3, wall: 'B', dir: 'R', n: 1 }],
    corral: [{ r: 4, c: 4, n: 3, side: 'I' }, { r: 4, c: 6, n: 2, side: 'O' }, { r: 4, c: 8, n: 2, side: 'G' }],
    myopia: [{ r: 5, c: 5, dirs: 1 }],
    geradeweg: [{ r: 6, c: 6, n: 2 }],
    shingoki: [{ r: 7, c: 7, t: 'W', n: 2 }, { r: 7, c: 9, t: 'B', n: 3 }, { r: 9, c: 7, t: 'G', n: 2 }],
    balance: [{ r: 8, c: 2, t: 'W', n: 2 }, { r: 8, c: 4, t: 'B', n: 3 }],
    fullBoard: true,
    voids: [{ r: 10, c: 10 }],
  });

  const plan = planPrint({ puzzles: [kitchenSink], ids: [1], size: 'comfortable', includeRules: true });
  assert.equal(plan.rulesPage, true, 'expected kitchen-sink 12x12 rules to move onto a dedicated Page 1');
  assert.equal(plan.rulesPages, 1);
  assert.equal(plan.puzzlePages, 1);
  assert.equal(plan.page1Layout.cellMm, plan.puzzleLayout.cellMm, 'puzzle should keep full size on Page 2');

  // Verify DOM output has Page 1 = Rules (with header) and Page 2 = Puzzle (with header)
  const makeNode = (tag) => {
    const props = {};
    const children = [];
    const node = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      href: '',
      textContent: '',
      children,
      get childElementCount() { return children.length; },
      style: {
        setProperty(k, v) { props[k] = String(v); },
        get props() { return props; },
      },
      append(...ns) { children.push(...ns); },
      appendChild(n) { children.push(n); return n; },
      insertAdjacentHTML(_pos, html) {
        const svgNode = makeNode('svg');
        svgNode.html = html;
        children.push(svgNode);
      },
      get lastElementChild() { return children[children.length - 1] || null; },
    };
    return node;
  };

  const body = makeNode('body');
  const prevDoc = globalThis.document;
  globalThis.document = {
    body,
    getElementById(id) { return body.children.find((c) => c.id === id) || null; },
    createElement: makeNode,
  };

  try {
    const rootEl = buildPrintRoot({
      book: { title: 'Custom Builder' },
      puzzles: [kitchenSink],
      ids: [1],
      size: 'comfortable',
      includeKey: false,
      includeRules: true,
      solutionOf: () => null,
    });
    assert.equal(rootEl.children.length, 2, 'expected 1 Rules page + 1 Puzzle page');
    const rulesPg = rootEl.children[0];
    const puzzlePg = rootEl.children[1];
    assert.ok(rulesPg.className.includes('print-page-rules'));
    assert.ok(rulesPg.children[0].children[2].textContent.includes('Rules'));
    assert.ok(rulesPg.children[1].className.includes('print-rules--fullpage'));
    assert.ok(rulesPg.children[1].className.includes('print-rules--dense'));
    assert.equal(puzzlePg.className, 'print-page');
    assert.equal(puzzlePg.children[0].className, 'print-head', 'puzzle page must have its own header');
    assert.equal(puzzlePg.children[1].className, 'print-grid');
  } finally {
    globalThis.document = prevDoc;
  }
});

test('every SVG class used in help rule cards has a B&W override under #print-root', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
  const m = html.match(/<div class="help-rules">[\s\S]*?<h3>Controls<\/h3>/);
  assert.ok(m, 'could not locate help-rules block in index.html');
  const printBlock = css.slice(css.indexOf('#print-root {'));
  assert.ok(printBlock.includes('--color-error: #555') && printBlock.includes('--clue-bad: #555'));

  const svgClasses = new Set();
  for (const sm of m[0].matchAll(/<svg\b[\s\S]*?<\/svg>/g)) {
    for (const cm of sm[0].matchAll(/class="([^"]+)"/g)) {
      const tokens = cm[1].trim().split(/\s+/);
      svgClasses.add(tokens[0]);
      if (tokens.includes('bad')) svgClasses.add(`${tokens[0]}.bad`);
    }
  }
  assert.ok(svgClasses.size >= 30);
  for (const cls of svgClasses) {
    const base = cls.endsWith('.bad') ? cls.slice(0, -4) : cls;
    const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = cls.endsWith('.bad')
      ? new RegExp(`(?::is\\([^)]*\\.${escaped}[^)]*\\)|\\.${escaped})\\.bad\\b`)
      : new RegExp(`\\.${escaped}(?![a-zA-Z0-9_-])`);
    assert.ok(re.test(printBlock), `missing #print-root B&W override for help-fig SVG class ".${cls}"`);
  }
});

test('Block Slitherlink omits internal merged grid lines in boardSvg and exposes printLegend card', () => {
  const bs = compile({
    name: 'bs_print_test', rows: 4, cols: 4, clues: [],
    blocks: [{ n: 6, cells: [[0, 0], [0, 1]] }],
  });
  const bsSvg = boardSvg(bs);
  // Internal vertical edge (0,1)-(1,1) between (0,0) and (0,1) must NOT appear as a print-grid-line
  assert.ok(!bsSvg.includes('x1="1" y1="0" x2="1" y2="1"'), 'merged block interior seam must not render a print grid line');
  const bsRules = printRulesModel([bs]);
  assert.ok(bsRules.items.some((it) => it.id === 'blockslither' && it.cardId === 'help-card-blockslither'));
});

test('printed rule cards include one-line rule text, size grid to card count, and format combined goals cleanly (item 16)', () => {
  const combo = compile({
    name: 'goal_combo', rows: 5, cols: 5,
    clues: [{ r: 0, c: 0, t: 'B' }],
    fullBoard: true,
    midloop: [{ r: 1, c: 1, dir: 'C' }],
    castle: [{ r: 2, c: 2, wall: 'W', dir: 'R', n: 1 }],
  });
  const model = printRulesModel([combo]);
  assert.ok(!model.goal.includes(' and visiting every '), `awkward repeated "and visiting every" in goal: ${model.goal}`);
  assert.ok(model.goal.includes('visiting every circle and dot and centered on every Mid-loop dot'), `unexpected goal: ${model.goal}`);
  const cwItem = model.items.find((it) => it.id === 'castle');
  assert.ok(cwItem && cwItem.text.includes('arrow counts loop segments'), `Castle rule text should explain arrow: ${cwItem?.text}`);

  // When a help card exists in DOM, buildPrintRoot renders .print-rule-card-desc under the card title and sets --rule-cols
  const makeNode = (tag) => {
    const props = {};
    const children = [];
    let text = '';
    const node = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      href: '',
      get textContent() { return text; },
      set textContent(v) { text = String(v); if (text === '') children.length = 0; },
      innerHTML: '',
      children,
      get childElementCount() { return children.length; },
      style: {
        setProperty(k, v) { props[k] = String(v); },
        get props() { return props; },
      },
      append(...ns) { children.push(...ns); },
      appendChild(n) { children.push(n); return n; },
      insertAdjacentHTML(_pos, html) {
        const svgNode = makeNode('svg');
        svgNode.html = html;
        children.push(svgNode);
      },
      querySelector(sel) {
        if (sel === '.help-rule-title') return children.find((c) => c.className === 'help-rule-title') || null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === '.help-fig') return children.filter((c) => c.className === 'help-fig');
        return [];
      },
      cloneNode() { return makeNode(tag); },
      removeAttribute() {},
      get lastElementChild() { return children[children.length - 1] || null; },
    };
    return node;
  };
  const body = makeNode('body');
  const castleCard = makeNode('div');
  castleCard.id = 'help-card-castle';
  const castleTitle = makeNode('div');
  castleTitle.className = 'help-rule-title';
  castleTitle.textContent = 'Castle Wall';
  castleCard.appendChild(castleTitle);
  body.appendChild(castleCard);

  const Pcw = compile({ name: 'cw_only', rows: 4, cols: 4, clues: [], castle: [{ r: 1, c: 1, wall: 'W', dir: 'R', n: 1 }] });
  const prevDoc = globalThis.document;
  globalThis.document = {
    body,
    getElementById(id) { return body.children.find((c) => c.id === id) || null; },
    createElement: makeNode,
  };
  try {
    const rootEl = buildPrintRoot({
      book: { title: 'Castle Book' },
      puzzles: [Pcw],
      ids: [1],
      size: 'comfortable',
      includeKey: false,
      includeRules: true,
      solutionOf: () => null,
    });
    const rulesEl = rootEl.children[0].children.find((c) => c.className.includes('print-rules'));
    assert.ok(rulesEl, 'expected .print-rules on page 1');
    const cardsEl = rulesEl.children.find((c) => c.className === 'print-rules-cards');
    assert.ok(cardsEl, 'expected .print-rules-cards');
    assert.equal(cardsEl.style.props['--rule-cols'], '1', 'single-card booklet should span full banner width (--rule-cols: 1)');
    const card = cardsEl.children[0];
    const desc = card.children.find((c) => c.className === 'print-rule-card-desc');
    assert.ok(desc && desc.textContent.includes('arrow counts loop segments'), `expected rule text under card title, got: ${desc?.textContent}`);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('printRulesModel includes Geradeweg, Shingoki, and Balance Loop visit clauses and filters Balance Loop legend by color', () => {
  const gw = compile({ name: 'gw', rows: 4, cols: 4, clues: [], geradeweg: [{ r: 1, c: 1, n: 2 }] });
  const sh = compile({ name: 'sh', rows: 4, cols: 4, clues: [], shingoki: [{ r: 1, c: 1, t: 'W', n: 2 }] });
  const balW = compile({ name: 'bw', rows: 4, cols: 4, clues: [], balance: [{ r: 1, c: 1, t: 'W', n: 2 }] });
  const balB = compile({ name: 'bb', rows: 4, cols: 4, clues: [], balance: [{ r: 1, c: 1, t: 'B', n: 3 }] });

  assert.ok(printRulesModel([gw]).goal.includes('visiting every Geradeweg square'));
  assert.ok(printRulesModel([sh]).goal.includes('visiting every Shingoki diamond'));

  const mW = printRulesModel([balW]);
  assert.ok(mW.goal.includes('visiting every Balance Loop hexagon'));
  assert.deepEqual(mW.items.map((it) => it.id), ['balance-white']);

  const mB = printRulesModel([balB]);
  assert.deepEqual(mB.items.map((it) => it.id), ['balance-black']);

  const mBoth = printRulesModel([balW, balB]);
  assert.deepEqual(mBoth.items.map((it) => it.id), ['balance-white', 'balance-black']);

  const mCombo = printRulesModel([gw, sh, balW]);
  assert.ok(!mCombo.goal.includes(' and visiting every '), `repeated "visiting every" in goal: ${mCombo.goal}`);
  assert.ok(mCombo.goal.includes('visiting every Geradeweg square, Shingoki diamond, and Balance Loop hexagon'), `unexpected combo goal: ${mCombo.goal}`);
});
