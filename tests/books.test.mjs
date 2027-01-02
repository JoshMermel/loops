import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, parseCsv, isSolved, puzzleHash, bookContentVersion, WHITE, BLACK } from '../js/logic.js';
import { computeHint, checkMarksAgainstSolution } from '../js/hintstep.js';
import { reconcileAutoGray } from '../js/marks.js';
import { bookPathsOf, classifyBrowseSections } from '../js/bookpicker.js';
import { hasSwastika2x2Puzzle } from '../js/variants/_regions.js';

const root = fileURLToPath(new URL('..', import.meta.url));

test('manifest.json matches every shipped CSV file, count, and section hierarchy', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'data', 'manifest.json'), 'utf8'));
  assert.ok(manifest.groups.length >= 3);
  assert.ok(manifest.books.length >= 10);
  const armory = manifest.books.find((b) => b.id === 'armory');
  assert.ok(armory && armory.hidden === true, 'hidden armory book must be registered');
  assert.ok(manifest.books.some((b) => b.id === manifest.default), `manifest.default (${manifest.default}) must exist in books`);

  const ids = new Set();
  const files = new Set();
  const seenHashes = new Map();
  for (const b of manifest.books) {
    assert.equal(ids.has(b.id), false, `duplicate book id ${b.id}`);
    assert.equal(files.has(b.file), false, `duplicate book file ${b.file}`);
    ids.add(b.id);
    files.add(b.file);
    const full = path.join(root, b.file);
    assert.ok(fs.existsSync(full), `missing book file ${b.file}`);
    const ps = parseCsv(fs.readFileSync(full, 'utf8'));
    assert.equal(ps.length, b.count, `manifest count mismatch for ${b.id}`);
    assert.equal(b.v, bookContentVersion(ps), `manifest content version mismatch for ${b.id}`);
    if (b.id.startsWith('blockslither') || b.id.startsWith('entryexit') || b.id.startsWith('doubleback') || b.id.startsWith('detour') || b.id.startsWith('dotchi') || b.id === 'armory') {
      for (let i = 0; i < ps.length; i++) {
        const cp = compile(ps[i]);
        assert.equal(hasSwastika2x2Puzzle(cp), false, `2x2 swastika motif found in ${b.id}#${i + 1} (${ps[i].name})`);
      }
    }
    if (!b.hidden) {
      for (let i = 0; i < ps.length; i++) {
        const h = puzzleHash(ps[i]);
        const prev = seenHashes.get(h);
        assert.equal(prev, undefined, `puzzleHash collision ${h} between ${prev} and ${b.id}#${i + 1}`);
        seenHashes.set(h, `${b.id}#${i + 1}`);
      }
    }
    if (!b.hidden) {
      for (const bp of bookPathsOf(b)) {
        const [grp, sub, sub2] = bp;
        const g = manifest.groups.find((x) => x.name === grp);
        assert.ok(g, `book ${b.id} references unknown group "${grp}"`);
        if (sub) {
          const s = g.subs && g.subs[sub];
          assert.ok(s, `book ${b.id} references unknown sub "${sub}" under "${grp}"`);
          if (sub2) {
            const s2 = s.subs && s.subs[sub2];
            assert.ok(s2, `book ${b.id} references unknown sub2 "${sub2}" under "${grp}/${sub}"`);
          }
        }
      }
    }
  }

  // Every CSV in data/ must be registered in manifest.json (no orphan files)
  const diskCsvs = fs.readdirSync(path.join(root, 'data')).filter((f) => f.endsWith('.csv'));
  for (const f of diskCsvs) {
    assert.ok(files.has(`data/${f}`), `orphan CSV file data/${f} is not registered in manifest.json`);
  }

  // Every visible group, sub, and sub2 in manifest.groups must have at least one visible book
  const visible = manifest.books.filter((b) => !b.hidden);
  const hasBookAt = (prefix) => visible.some((b) => bookPathsOf(b).some(
    (bp) => bp.length >= prefix.length && prefix.every((seg, i) => bp[i] === seg),
  ));
  for (const g of manifest.groups) {
    assert.ok(hasBookAt([g.name]), `empty manifest group "${g.name}"`);
    for (const [subName, subMeta] of Object.entries(g.subs || {})) {
      assert.ok(hasBookAt([g.name, subName]), `empty manifest sub "${g.name}/${subName}"`);
      for (const sub2Name of Object.keys(subMeta.subs || {})) {
        assert.ok(hasBookAt([g.name, subName, sub2Name]), `empty manifest sub2 "${g.name}/${subName}/${sub2Name}"`);
      }
    }
  }

  // Multi-tier Bonus/Simple Loop/Originals/Labs books with oversized finales must classify as oversizedTail (preserving Warm-up/Beginner/Medium/Hard/Expert jump chips)
  for (const id of [
    'masyu-white', 'masyu-black', 'masyu-symmetry', 'shingoki-white-8x8', 'shingoki-black-8x8',
    'simple-mixed-8x8', 'simple-sym-8x8', 'simple-uchisoto-8x8', 'entryexit-8x8', 'doubleback-8x8', 'detour-8x8',
    'myopia-8x8', 'dotchi-8x8', 'waterwalk-8x8', 'vslither-7x7', 'mukkonn-8x8', 'maxiloop-8x8',
    'switchback-8x8', 'innieoutie-8x8', 'turncoat-8x8', 'corridorelbow-8x8',
  ]) {
    const ps = parseCsv(fs.readFileSync(path.join(root, 'data', `${id}.csv`), 'utf8'));
    assert.equal(classifyBrowseSections(ps).mode, 'oversizedTail', `${id} should keep tier headers before oversized bonus tail`);
  }
  for (const id of [
    'simple-uchisoto-8x8', 'entryexit-8x8', 'doubleback-8x8', 'detour-8x8',
    'myopia-8x8', 'dotchi-8x8', 'waterwalk-8x8', 'mukkonn-8x8', 'maxiloop-8x8',
    'switchback-8x8', 'innieoutie-8x8', 'turncoat-8x8', 'corridorelbow-8x8',
  ]) {
    const ps = parseCsv(fs.readFileSync(path.join(root, 'data', `${id}.csv`), 'utf8'));
    const plan = classifyBrowseSections(ps);
    assert.equal(plan.sections[0].label, 'Warm-up · 6×6', `${id} should start with 6×6 Warm-up section`);
    assert.equal(plan.sections[1].label, 'Beginner', `${id} should follow Warm-up with Beginner section`);
  }
  {
    const ps = parseCsv(fs.readFileSync(path.join(root, 'data', 'vslither-7x7.csv'), 'utf8'));
    const plan = classifyBrowseSections(ps);
    assert.equal(plan.sections[0].label, 'Warm-up · 5×5', 'vslither-7x7 should label 5×5-square Warm-up section');
    assert.equal(plan.sections[1].label, 'Beginner', 'vslither-7x7 should follow Warm-up with Beginner section');
  }

  // Stuck Endgames books with Expert+ tails must classify cleanly as Expert + Expert+ (beyond hints)
  for (const id of ['masyu-stuck', 'slither-stuck', 'midloop-stuck', 'castle-stuck', 'corral-stuck', 'geradeweg-stuck', 'shingoki-stuck', 'balance-stuck']) {
    const ps = parseCsv(fs.readFileSync(path.join(root, 'data', `${id}.csv`), 'utf8'));
    const plan = classifyBrowseSections(ps);
    assert.equal(plan.mode, 'tier', `${id} should classify as tier mode`);
    assert.deepEqual(plan.sections.map((s) => s.label), ['Expert', 'Expert+ (beyond hints)'], `${id} sections`);
  }

  // Meta copy & manifest.webmanifest must stay in sync with visible puzzle total and active families
  const visibleTotal = visible.reduce((sum, b) => sum + b.count, 0);
  const expectedFloor = `${(Math.floor(visibleTotal / 100) * 100).toLocaleString('en-US')}+`;
  const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const webManifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  const families = ['Masyu', 'Slitherlink', 'Mid-loop', 'Castle Wall', 'Corral', 'Geradeweg', 'Shingoki', 'Balance Loop', 'Simple Loop'];
  for (const label of families) {
    assert.ok(indexHtml.includes(label), `index.html meta copy missing family "${label}"`);
    assert.ok(webManifest.description.includes(label), `manifest.webmanifest missing family "${label}"`);
    assert.ok(readme.includes(label), `README.md missing family "${label}"`);
  }
  assert.ok(indexHtml.includes(expectedFloor), `index.html meta copy should mention ${expectedFloor} puzzles (visible total: ${visibleTotal})`);
  assert.ok(webManifest.description.includes(expectedFloor), `manifest.webmanifest should mention ${expectedFloor} puzzles (visible total: ${visibleTotal})`);
  assert.ok(readme.includes(visibleTotal.toLocaleString('en-US')), `README.md should mention ${visibleTotal.toLocaleString('en-US')} audited puzzles`);
});

test('following hints from an empty board solves shipped Beginner and Medium puzzles across sizes and variants', () => {
  const bookIds = [
    'intro-masyu', 'intro-slither', 'intro-midloop', 'intro-castle', 'intro-corral', 'intro-simple', 'geradeweg-intro', 'shingoki-intro', 'balance-intro',
    'masyu-8x8-beginner', 'masyu-8x8-medium', 'masyu-12x12-beginner', 'masyu-12x12-medium',
    'masyu-12x20-beginner', 'masyu-12x20-medium',
    'masyu-16x24-beginner', 'masyu-16x24-medium',
    'slither-7x7-beginner', 'slither-7x7-medium',
    'slither-10x10-beginner', 'slither-10x10-medium',
    'slither-10x16-beginner', 'slither-10x16-medium',
    'slither-16x24-beginner', 'slither-16x24-medium',
    'hybrid-slither-masyu',
    'hybrid-slither-simple',
    'simple-mixed-8x8', 'simple-sym-8x8', 'simple-uchisoto-8x8', 'entryexit-8x8', 'doubleback-8x8', 'detour-8x8',
    'slither-swiss-10x10', 'slither-sym-9x9', 'slither-all3-8x8', 'slither-no3-7x7', 'slither-odd-7x7', 'slither-patterns', 'slither-sheep-7x7', 'slither-sheep-10x10', 'slither-sheep-10x16',
    'blockslither-intro', 'blockslither-jigsaw-8x8', 'blockslither-jigsaw-10x10', 'blockslither-pentomino', 'blockslither-center-8x8', 'blockslither-quad-12x12',
    'midloop-7x7-beginner', 'midloop-7x7-medium',
    'midloop-10x10-beginner', 'midloop-10x10-medium',
    'midloop-10x16-beginner', 'midloop-10x16-medium',
    'midloop-even-7x7', 'midloop-odd-9x9', 'midloop-swiss-10x10', 'midloop-sym-9x9',
    'hybrid-midloop-masyu', 'hybrid-midloop-slither', 'hybrid-midloop-simple',
    'castle-7x7-beginner', 'castle-7x7-medium',
    'castle-10x10-beginner', 'castle-10x10-medium',
    'castle-10x16-beginner', 'castle-10x16-medium',
    'castle-allgray-8x8',
    'castle-sym-9x9', 'castle-patterns',
    'hybrid-castle-masyu', 'hybrid-castle-slither', 'hybrid-castle-midloop', 'hybrid-castle-simple',
    'corral-7x7-beginner', 'corral-7x7-medium',
    'corral-10x10-beginner', 'corral-10x10-medium',
    'corral-10x16-beginner', 'corral-10x16-medium', 'corral-patterns',
    'hybrid-corral-masyu', 'hybrid-corral-slither', 'hybrid-corral-midloop', 'hybrid-corral-castle', 'hybrid-corral-simple',
    'geradeweg-8x8-beginner', 'geradeweg-8x8-medium', 'geradeweg-10x10-beginner', 'geradeweg-10x16-beginner', 'geradeweg-patterns',
    'shingoki-8x8-beginner', 'shingoki-8x8-medium', 'shingoki-10x10-beginner', 'shingoki-10x16-beginner',
    'shingoki-gray-8x8', 'shingoki-allgray-8x8', 'shingoki-patterns',
    'balance-8x8-beginner', 'balance-8x8-medium', 'balance-10x10-beginner', 'balance-10x16-beginner', 'balance-patterns',
    'hybrid-geradeweg-masyu', 'hybrid-geradeweg-slither', 'hybrid-geradeweg-midloop', 'hybrid-geradeweg-castle', 'hybrid-geradeweg-corral', 'hybrid-geradeweg-simple',
    'hybrid-shingoki-masyu', 'hybrid-shingoki-slither', 'hybrid-shingoki-midloop', 'hybrid-shingoki-castle', 'hybrid-shingoki-corral', 'hybrid-shingoki-simple', 'hybrid-geradeweg-shingoki',
    'hybrid-balance-masyu', 'hybrid-balance-slither', 'hybrid-balance-midloop', 'hybrid-balance-castle', 'hybrid-balance-corral', 'hybrid-balance-simple', 'hybrid-geradeweg-balance', 'hybrid-shingoki-balance',
    'myopia-8x8', 'dotchi-8x8', 'waterwalk-8x8', 'vslither-7x7', 'mukkonn-8x8', 'maxiloop-8x8',
    'switchback-8x8', 'switchback-10x16', 'innieoutie-8x8', 'turncoat-8x8', 'turncoat-gray-8x8', 'corridorelbow-8x8',
    'masyu-gray', 'masyu-swiss-10x10', 'hybrid-masyu-simple',
  ];
  for (const id of bookIds) {
    const ps = parseCsv(fs.readFileSync(path.join(root, 'data', `${id}.csv`), 'utf8'));
    const sample = [
      ps.find((p) => p.tier === 'Beginner'),
      ps.find((p) => p.tier === 'Medium'),
    ].filter(Boolean);
    assert.ok(sample.length >= 1, `no Beginner/Medium puzzle found in ${id}`);
    for (const raw of sample) {
      const P = compile({ ...raw });
      const marks = {
        edges: new Uint8Array(P.numEdges),
        grays: new Uint8Array(P.grays.length),
        autoG: new Uint8Array(P.grays.length),
        shGrays: new Uint8Array(P.shGrays ? P.shGrays.length : 0),
        autoSG: new Uint8Array(P.shGrays ? P.shGrays.length : 0),
        tcGrays: new Uint8Array(P.tcGrays ? P.tcGrays.length : 0),
        autoTCG: new Uint8Array(P.tcGrays ? P.tcGrays.length : 0),
        faces: new Uint8Array(Math.max(0, (P.rows - 1) * (P.cols - 1))),
        autoF: new Uint8Array(Math.max(0, (P.rows - 1) * (P.cols - 1))),
      };
      if (P.hasGivens) {
        for (const gv of P.givens) marks.edges[gv.edge] = gv.v ? 1 : 2;
      }
      if (P.hasMidloop) {
        for (const ml of P.midloop) if (ml.dir !== 'C') marks.edges[ml.edge] = 1;
      }
      let steps = 0;
      while (!isSolved(P, marks.edges) && steps < 800) {
        const h = computeHint(P, marks);
        assert.equal(h.kind, 'step', `Hint got ${h.kind} on ${id}/${P.name} (${P.tier}) at step ${steps}`);
        const t = h.hints[0].targets;
        let changed = false;
        for (const x of t.segOn) if (marks.edges[x] !== 1) { marks.edges[x] = 1; changed = true; }
        for (const x of t.segOff) if (marks.edges[x] !== 2) { marks.edges[x] = 2; changed = true; }
        for (const f of t.faceIn || []) if (marks.faces[f] !== 1) { marks.faces[f] = 1; marks.autoF[f] = 0; changed = true; }
        for (const f of t.faceOut || []) if (marks.faces[f] !== 2) { marks.faces[f] = 2; marks.autoF[f] = 0; changed = true; }
        for (const cell of t.grayWhite || []) {
          const k = P.grayAt[cell];
          if (k >= 0 && marks.grays[k] !== WHITE) { marks.grays[k] = WHITE; marks.autoG[k] = 0; changed = true; }
          const sk = P.shGrayAt ? P.shGrayAt[cell] : -1;
          if (sk >= 0 && marks.shGrays[sk] !== WHITE) { marks.shGrays[sk] = WHITE; marks.autoSG[sk] = 0; changed = true; }
          const tk = P.tcGrayAt ? P.tcGrayAt[cell] : -1;
          if (tk >= 0 && marks.tcGrays[tk] !== WHITE) { marks.tcGrays[tk] = WHITE; marks.autoTCG[tk] = 0; changed = true; }
        }
        for (const cell of t.grayBlack || []) {
          const k = P.grayAt[cell];
          if (k >= 0 && marks.grays[k] !== BLACK) { marks.grays[k] = BLACK; marks.autoG[k] = 0; changed = true; }
          const sk = P.shGrayAt ? P.shGrayAt[cell] : -1;
          if (sk >= 0 && marks.shGrays[sk] !== BLACK) { marks.shGrays[sk] = BLACK; marks.autoSG[sk] = 0; changed = true; }
          const tk = P.tcGrayAt ? P.tcGrayAt[cell] : -1;
          if (tk >= 0 && marks.tcGrays[tk] !== BLACK) { marks.tcGrays[tk] = BLACK; marks.autoTCG[tk] = 0; changed = true; }
        }
        reconcileAutoGray(P, marks);
        assert.equal(changed, true);
        steps++;
      }
      assert.equal(isSolved(P, marks.edges), true, `Hints did not finish ${id}/${P.name}`);
      assert.equal(checkMarksAgainstSolution(P, marks).total, 0);
    }
  }
});

test('docs/how_to_solve.html and docs/how_to_solve.md pointer exist with all referenced images and launch assets', () => {
  const mdPath = path.join(root, 'docs', 'how_to_solve.md');
  const htmlPath = path.join(root, 'docs', 'how_to_solve.html');
  assert.ok(fs.existsSync(mdPath));
  assert.ok(fs.existsSync(htmlPath));
  assert.ok(fs.existsSync(path.join(root, 'LICENSE')));
  assert.ok(fs.existsSync(path.join(root, 'og-image.png')));
  assert.ok(fs.existsSync(path.join(root, 'apple-touch-icon.png')));
  const md = fs.readFileSync(mdPath, 'utf8');
  assert.ok(md.includes('https://joshmermelstein.com/loops/docs/how_to_solve.html'), 'docs/how_to_solve.md should link to the live HTML guide');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const imgs = [...html.matchAll(/src="(images\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(imgs.length >= 30, `expected >= 30 rule illustrations, got ${imgs.length}`);
  for (const rel of imgs) {
    assert.ok(fs.existsSync(path.join(root, 'docs', rel)), `missing doc image docs/${rel}`);
  }
  for (const anchor of ['variant-gray', 'variant-full', 'variant-swiss', 'variant-slitherlink', 'variant-midloop', 'variant-castlewall', 'variant-corral', 'variant-myopia']) {
    assert.ok(html.includes(`id="${anchor}"`), `missing #${anchor} anchor in docs/how_to_solve.html`);
  }
  // data/armory_states.json must match every illustrated rule in docs/examples/examples.json and every doc link
  const statesPath = path.join(root, 'data', 'armory_states.json');
  assert.ok(fs.existsSync(statesPath), 'missing data/armory_states.json');
  const armoryStates = JSON.parse(fs.readFileSync(statesPath, 'utf8'));
  const examples = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'examples', 'examples.json'), 'utf8'));
  assert.equal(Object.keys(armoryStates.byRule).length, examples.length, 'armory_states.json rule count should match examples.json');
  for (const ex of examples) {
    const s = armoryStates.byRule[ex.rule];
    assert.ok(s && s.p === ex.puzzle && s.e === ex.edges, `armory_states.json mismatch for ${ex.rule}`);
  }
  const docLinks = [...html.matchAll(/href="\.\.\/index\.html\?book=armory&amp;puzzle=(\d+)&amp;rule=([^"]+)"/g)];
  const linkedRules = new Set();
  for (const [, pNum, rawRule] of docLinks) {
    const rId = decodeURIComponent(rawRule);
    linkedRules.add(rId);
    assert.equal(armoryStates.byRule[rId]?.p, Number(pNum), `doc link mismatch for rule ${rId}`);
  }
  assert.equal(linkedRules.size, examples.length, 'every illustrated rule in how_to_solve.html should deep-link with puzzle & rule');
});

test('data/stuck_states.json preloaded stall states match stuck CSVs and skip lost face-only hints', async () => {
  const { marksFromArmoryState, preloadedStateMatchesPuzzle } = await import('../js/session.js');
  const { computeHint } = await import('../js/hintstep.js');
  const { decodeSolution, puzzleHash, E_ON } = await import('../js/logic.js');
  const stuckPath = path.join(root, 'data', 'stuck_states.json');
  assert.ok(fs.existsSync(stuckPath), 'missing data/stuck_states.json');
  const stuckStates = JSON.parse(fs.readFileSync(stuckPath, 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'data', 'manifest.json'), 'utf8'));
  const bookMap = new Map(manifest.books.map((b) => [b.id, b]));
  let checked = 0;

  for (const [bookId, entries] of Object.entries(stuckStates.byBook || {})) {
    const meta = bookMap.get(bookId);
    assert.ok(meta && bookId.endsWith('-stuck'), `unknown stuck book "${bookId}" in stuck_states.json`);
    const rows = parseCsv(fs.readFileSync(path.join(root, meta.file), 'utf8'));
    const byName = new Map(rows.map((r) => [r.name, r]));
    for (const [pName, st] of Object.entries(entries)) {
      const raw = byName.get(pName);
      assert.ok(raw, `missing puzzle "${pName}" in ${bookId}`);
      const P = compile(raw);
      assert.equal(st.h, puzzleHash(raw), `preloaded state hash mismatch for ${pName}`);
      assert.equal(preloadedStateMatchesPuzzle(P, st), true);
      assert.equal(preloadedStateMatchesPuzzle(P, { e: st.e }), false, 'unhashed legacy preloaded state must be rejected');
      assert.equal(preloadedStateMatchesPuzzle(P, { h: 'stale000000000', e: st.e }), false, 'wrong-hash preloaded state must be rejected');
      assert.equal(st.e.length, P.numEdges, `edge length mismatch for ${pName}`);
      const sol = decodeSolution(P, raw.solution);
      // Every preloaded edge must agree with stored solution
      for (let x = 0; x < P.numEdges; x++) {
        if (st.e[x] === '1') assert.equal(sol.e[x], E_ON, `wrong preloaded ON edge on ${pName}`);
        if (st.e[x] === '2') assert.notEqual(sol.e[x], E_ON, `wrong preloaded OFF edge on ${pName}`);
      }
      const m = marksFromArmoryState(P, st, { autoX: true, autoShade: true });
      const h = computeHint(P, m, { autoX: true, autoShade: true });
      if (h && h.kind === 'step' && h.tier !== 'Expert') {
        const t = h.hints[0].targets || {};
        const hasEdge = (t.segOn && t.segOn.length) || (t.segOff && t.segOff.length);
        assert.ok(hasEdge, `${pName} still opens with face/gray-only non-Expert step ${h.rule}`);
      }
      checked++;
    }
  }
  assert.ok(checked >= 5, `expected >= 5 preloaded stuck puzzles, got ${checked}`);

  // Also verify every data/armory_states.json entry carries matching puzzleHash
  const armoryStates = JSON.parse(fs.readFileSync(path.join(root, 'data', 'armory_states.json'), 'utf8'));
  const armoryRows = parseCsv(fs.readFileSync(path.join(root, 'data', 'armory.csv'), 'utf8'));
  for (const [ruleId, rec] of Object.entries(armoryStates.byRule || {})) {
    const raw = armoryRows[rec.p - 1];
    assert.ok(raw, `missing armory puzzle #${rec.p} for ${ruleId}`);
    assert.equal(rec.h, puzzleHash(raw), `armory_states hash mismatch for ${ruleId}`);
  }
});

test('tools/catalog.mjs BOOK_RECIPES and POOL_JOBS match manifest.json with zero orphan pools', async () => {
  const { MANIFEST_META, BOOK_RECIPES, POOL_JOBS } = await import('../tools/catalog.mjs');
  const { expectedBookRange } = await import('../tools/build_book.mjs');
  const { ALL_STYLES } = await import('../js/generator.js');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'data', 'manifest.json'), 'utf8'));

  assert.equal(MANIFEST_META.default, manifest.default);
  assert.deepEqual(MANIFEST_META.groups, manifest.groups);

  const nonHidden = manifest.books.filter((b) => !b.hidden).map((b) => b.id);
  assert.deepEqual(BOOK_RECIPES.map((r) => r.id), nonHidden, 'BOOK_RECIPES IDs and order should match manifest.json');

  const manifestById = new Map(manifest.books.map((b) => [b.id, b]));
  for (const r of BOOK_RECIPES) {
    const b = manifestById.get(r.id);
    const { minCount, maxCount } = expectedBookRange(r);
    assert.ok(
      b.count >= minCount && b.count <= maxCount,
      `book "${r.id}" count ${b.count} outside recipe range [${minCount}, ${maxCount}]`,
    );
  }

  const recipePools = new Set();
  for (const r of BOOK_RECIPES) {
    for (const p of r.glob.split(',')) recipePools.add(p);
    if (r.warmupGlob) for (const p of r.warmupGlob.split(',')) recipePools.add(p);
    if (r.bonusGlob) for (const p of r.bonusGlob.split(',')) recipePools.add(p);
  }
  const jobPools = new Set();
  for (const j of POOL_JOBS) {
    jobPools.add(j.pool);
    if (j.style) assert.ok(ALL_STYLES.has(j.style), `unknown style "${j.style}" in POOL_JOBS (${j.pool})`);
  }
  assert.deepEqual([...recipePools].sort(), [...jobPools].sort(), 'BOOK_RECIPES and POOL_JOBS must reference the exact same pools');
});

test('orderUnitsByMix, mixRatioOf, pickStratifiedMix, and targetMix across generators', async () => {
  const { orderUnitsByMix, makeRng } = await import('../js/gen/core.js');
  const { generatePuzzle } = await import('../js/generator.js');
  const { mixRatioOf, pickStratifiedMix } = await import('../tools/build_book.mjs');

  // 1. 3-bucket surplus ordering: 'A' is 60% vs target 20% -> pruned first; 'C' is 10% vs target 50% -> protected last
  const units = ['A', 'A', 'A', 'A', 'A', 'A', 'B', 'B', 'B', 'C'];
  const ordered = orderUnitsByMix(units, (u) => u, { A: 0.2, B: 0.3, C: 0.5 }, makeRng(42));
  assert.equal(ordered[0], 'A');
  assert.equal(ordered[ordered.length - 1], 'C');

  // 2. mixRatioOf & pickStratifiedMix keep balanced 15/70/15 representation across ratio buckets
  const fakePool = [
    ...Array.from({ length: 10 }, (_, i) => ({ score: 10 + i, clues: Array(8).fill({ t: 'W' }).concat(Array(2).fill({ t: 'B' })) })), // 0.80
    ...Array.from({ length: 20 }, (_, i) => ({ score: 20 + i, clues: Array(5).fill({ t: 'W' }).concat(Array(5).fill({ t: 'B' })) })), // 0.50
    ...Array.from({ length: 10 }, (_, i) => ({ score: 30 + i, clues: Array(2).fill({ t: 'W' }).concat(Array(8).fill({ t: 'B' })) })), // 0.20
  ];
  assert.equal(mixRatioOf(fakePool[0]).toFixed(1), '0.8');
  const picked = pickStratifiedMix(fakePool, 12);
  assert.equal(picked.length, 12);
  const low = picked.filter((p) => mixRatioOf(p) < 0.42).length;
  const mid = picked.filter((p) => mixRatioOf(p) >= 0.42 && mixRatioOf(p) <= 0.58).length;
  const high = picked.filter((p) => mixRatioOf(p) > 0.58).length;
  assert.deepEqual([low, mid, high], [2, 8, 2]);

  // 3. Smoke-test targetMix on all newly wired generators
  const cases = [
    { rows: 7, cols: 7, style: 'castle-masyu', targetMix: { Cw: 0.70, Sec: 0.30 }, seed: 101 },
    { rows: 7, cols: 7, style: 'corral-masyu', targetMix: { Kr: 0.35, Sec: 0.65 }, seed: 102 },
    { rows: 7, cols: 7, style: 'midloop-masyu', targetMix: { D: 0.70, Sec: 0.30 }, seed: 103 },
    { rows: 7, cols: 7, style: 'myopia-masyu', targetMix: { My: 0.70, Sec: 0.30 }, seed: 104 },
    { rows: 7, cols: 7, style: 'slither', targetMix: { A: 0.70, B: 0.30 }, seed: 105 },
    { rows: 8, cols: 8, style: 'full-mixed', targetMix: { L: 0.70, X: 0.30 }, seed: 106 },
    { rows: 8, cols: 8, style: 'geradeweg-masyu', targetMix: { A: 0.70, B: 0.30 }, seed: 107 },
    { rows: 8, cols: 8, style: 'shingoki-slither', targetMix: { A: 0.30, B: 0.70 }, seed: 108 },
    { rows: 8, cols: 8, style: 'balance-castle', targetMix: { A: 0.50, B: 0.50 }, seed: 109 },
    { rows: 8, cols: 8, style: 'shingoki-balance', targetMix: { A: 0.70, B: 0.30 }, seed: 110 },
  ];
  for (const cfg of cases) {
    const p = generatePuzzle({ ...cfg, maxAttempts: 200 });
    assert.ok(p, `expected ${cfg.style} with targetMix to generate a valid puzzle`);
  }
});

test('every non-free rule in RULES has a worked example in docs/examples/examples.json or explicit noDoc reason', async () => {
  const { RULES } = await import('../js/rating.js');
  const examples = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'examples', 'examples.json'), 'utf8'));
  const exByRule = new Set(examples.map((e) => e.rule));
  const ruleIds = new Set(RULES.map((r) => r.id));

  const stale = examples.filter((e) => !ruleIds.has(e.rule)).map((e) => e.rule);
  assert.deepEqual(stale, [], `stale rule IDs in docs/examples/examples.json: ${stale.join(', ')}`);

  const undocumented = RULES
    .filter((r) => !r.free && !exByRule.has(r.id) && !(typeof r.noDoc === 'string' && r.noDoc.trim().length > 0))
    .map((r) => r.id);
  assert.deepEqual(undocumented, [], `rules missing both worked example and noDoc reason: ${undocumented.join(', ')}`);
});

test('buildBook refuses missing pool dir, short builds, or shrinking existing books unless allowShort is set', async () => {
  const os = await import('node:os');
  const { buildBook } = await import('../tools/build_book.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loops-build-guard-'));
  try {
    fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
    const sampleRows = parseCsv(fs.readFileSync(path.join(root, 'data', 'intro-masyu.csv'), 'utf8')).slice(0, 5);
    const { toCsv } = await import('../js/logic.js');
    const existingCsv = toCsv(sampleRows);
    const bookPath = path.join(tmp, 'data', 'sample.csv');
    fs.writeFileSync(bookPath, existingCsv);
    fs.writeFileSync(path.join(tmp, 'data', 'manifest.json'), JSON.stringify({ books: [{ id: 'sample', count: 5 }] }));

    // 1. Missing tools/library/ must throw without modifying data/sample.csv
    assert.throws(
      () => buildBook({ id: 'sample', glob: 'pool', limit: 5 }, { root: tmp }),
      /Pool directory not found/,
    );
    assert.equal(fs.readFileSync(bookPath, 'utf8'), existingCsv);

    // 2. Short pool (2 puzzles when 5 requested) must throw without modifying data/sample.csv
    fs.mkdirSync(path.join(tmp, 'tools', 'library'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'tools', 'library', 'pool.csv'), toCsv(sampleRows.slice(0, 2)));
    assert.throws(
      () => buildBook({ id: 'sample', glob: 'pool', limit: 5 }, { root: tmp }),
      /short book/,
    );
    assert.equal(fs.readFileSync(bookPath, 'utf8'), existingCsv);

    // 3. Shrinking an existing 5-puzzle book to 2 puzzles (limit: 2) must throw without allowShort
    assert.throws(
      () => buildBook({ id: 'sample', glob: 'pool', limit: 2 }, { root: tmp }),
      /shrink existing book/,
    );
    assert.equal(fs.readFileSync(bookPath, 'utf8'), existingCsv);

    // 4. Explicit allowShort permits building the short book and reports prevCount
    const res = buildBook({ id: 'sample', glob: 'pool', limit: 5, allowShort: true }, { root: tmp });
    assert.equal(res.puzzles.length, 2);
    assert.equal(res.prevCount, 5);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('solutionSymmetryKey, buildBook solution-loop dedup/spacing, and measureOrderDrift (items 25 & 26)', async () => {
  const os = await import('node:os');
  const { solutionSymmetryKey, toCsv } = await import('../js/logic.js');
  const { rotatePuzzleCW } = await import('../js/rotate.js');
  const { buildBook, spaceRepeatedSolutions } = await import('../tools/build_book.mjs');
  const { measureOrderDrift } = await import('../tools/_cli.mjs');

  // 1. solutionSymmetryKey is invariant under 90° rotation and differs for distinct loops
  const sample = parseCsv(fs.readFileSync(path.join(root, 'data', 'masyu-8x8-hard.csv'), 'utf8')).slice(0, 6);
  const rot1 = rotatePuzzleCW(sample[0]);
  const rot2 = rotatePuzzleCW(rot1);
  assert.ok(solutionSymmetryKey(sample[0]).startsWith('8x8|'));
  assert.equal(solutionSymmetryKey(sample[0]), solutionSymmetryKey(rot1));
  assert.equal(solutionSymmetryKey(sample[0]), solutionSymmetryKey(rot2));
  assert.notEqual(solutionSymmetryKey(sample[0]), solutionSymmetryKey(sample[1]));

  // 2. buildBook prefers distinct solution loops when picking from a pool with repeats
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loops-sol-dedup-'));
  try {
    fs.mkdirSync(path.join(tmp, 'tools', 'library'), { recursive: true });
    // Pool of 6 puzzles: 3 share sample[0]'s loop (with different clues), 3 have distinct loops
    const pool = [
      { ...sample[0], name: 'P1', score: 10 },
      { ...sample[0], name: 'P2', score: 12, clues: [...sample[0].clues, { r: 0, c: 0, t: 'W' }] },
      { ...sample[0], name: 'P3', score: 14, clues: [...sample[0].clues, { r: 0, c: 1, t: 'W' }] },
      { ...sample[1], name: 'P4', score: 20 },
      { ...sample[2], name: 'P5', score: 30 },
      { ...sample[3], name: 'P6', score: 40 },
    ];
    fs.writeFileSync(path.join(tmp, 'tools', 'library', 'pool.csv'), toCsv(pool));
    const res = buildBook({ id: 'dedup', glob: 'pool', limit: 4 }, { root: tmp });
    const solKeys = new Set(res.puzzles.map((p) => solutionSymmetryKey(p)));
    assert.equal(solKeys.size, 4, 'buildBook should select all 4 distinct solution loops before repeating any');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // 3. spaceRepeatedSolutions pushes colliding repeats at least minGap apart, and falls back to smaller gaps in 50-puzzle tiers
  const list = Array.from({ length: 120 }, (_, i) => ({
    rows: 8, cols: 8, tier: 'Hard', rules: 'faceClue', score: 50 + i,
    _solKey: i === 5 || i === 10 ? 'DUP_A' : `U_${i}`,
  }));
  const spaced = spaceRepeatedSolutions(list, 100);
  const dupPositions = spaced.map((p, i) => (p._solKey === 'DUP_A' ? i : -1)).filter((i) => i >= 0);
  assert.equal(dupPositions.length, 2);
  assert.ok(Math.abs(dupPositions[1] - dupPositions[0]) >= 100, `expected gap >= 100, got ${dupPositions}`);

  // When a 50-puzzle tier cannot achieve gap 100, fallback spacing still separates adjacent repeats by >= 25
  const tightTier = Array.from({ length: 50 }, (_, i) => ({
    rows: 8, cols: 8, tier: 'Beginner', rules: 'whiteStraight', score: 10 + i,
    _solKey: i === 20 || i === 21 ? 'DUP_TIGHT' : `T_${i}`,
  }));
  const tightSpaced = spaceRepeatedSolutions(tightTier, 100);
  const tightPos = tightSpaced.map((p, i) => (p._solKey === 'DUP_TIGHT' ? i : -1)).filter((i) => i >= 0);
  assert.equal(tightPos.length, 2);
  assert.ok(Math.abs(tightPos[1] - tightPos[0]) >= 25, `expected fallback gap >= 25 in 50-puzzle tier, got ${tightPos}`);

  // 4. measureOrderDrift counts same-tier score inversions and tier inversions accurately
  const drift = measureOrderDrift([
    { rows: 8, cols: 8, tier: 'Medium', rules: 'a', score: 30 },
    { rows: 8, cols: 8, tier: 'Medium', rules: 'a', score: 20 }, // score inversion
    { rows: 8, cols: 8, tier: 'Medium', rules: 'a', score: 25 }, // ok
    { rows: 8, cols: 8, tier: 'Hard', rules: 'b', score: 10 }, // tier step-up (ok)
    { rows: 8, cols: 8, tier: 'Medium', rules: 'a', score: 40 }, // tier inversion
  ]);
  assert.equal(drift.sameTierPairs, 2);
  assert.equal(drift.inversions, 1);
  assert.equal(drift.pct, 50);
  assert.equal(drift.tierInversions, 1);
});

test('header dimensions via usesSquareDims match the grid size in every sized book title', async () => {
  const { usesSquareDims } = await import('../js/navigation.js');
  const manifest = JSON.parse(fs.readFileSync(new URL('../data/manifest.json', import.meta.url), 'utf8'));
  let checked = 0;
  for (const b of manifest.books) {
    if (!b.file || b.id === 'armory' || b.id.endsWith('-stuck')) continue;
    // Match parenthesized book size like "(7×7)" or "(10×16)", or standalone size at end of title
    const mParen = b.name.match(/\((\d+)[×x](\d+)\)\s*$/);
    const mBare = !mParen ? b.name.match(/\b(\d+)[×x](\d+)\b/) : null;
    const m = mParen || mBare;
    if (!m) continue;
    checked++;
    const expA = `${m[1]}×${m[2]}`;
    const expB = `${m[2]}×${m[1]}`;
    const rows = parseCsv(fs.readFileSync(new URL(`../${b.file}`, import.meta.url), 'utf8'));
    const seen = new Set();
    const compiledSizes = new Set();
    for (const raw of rows) {
      const sqRaw = usesSquareDims(raw);
      const sizeKey = `${raw.cols}x${raw.rows}`;
      if (!compiledSizes.has(sizeKey)) {
        compiledSizes.add(sizeKey);
        assert.equal(sqRaw, usesSquareDims(compile(raw)), `usesSquareDims mismatch raw vs compiled in ${b.id}`);
      }
      const w = sqRaw ? raw.cols - 1 : raw.cols;
      const h = sqRaw ? raw.rows - 1 : raw.rows;
      seen.add(`${w}×${h}`);
    }
    assert.ok(
      seen.has(expA) || seen.has(expB),
      `Book "${b.name}" (${b.id}) expects ${expA} in header, got: ${[...seen].join(', ')}`,
    );
  }
  assert.ok(checked >= 100, `expected >= 100 sized books checked, got ${checked}`);
});
