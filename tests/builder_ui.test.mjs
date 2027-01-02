import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../js/storage.js';
import { KEY_BUILDER_RECIPE, KEY_PATH_PALETTE } from '../js/storage_keys.js';
import { makeGenRunner } from '../js/genrunner.js';
import { wireBuilderUI } from '../js/builder_ui.js';
import { wirePaletteUI } from '../js/palette_ui.js';
import { PRESETS } from '../js/palettes.js';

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

function makeFakeDom() {
  const makeNode = (tag) => {
    const listeners = new Map();
    const attrs = new Map();
    const children = [];
    let text = '';
    const node = {
      tagName: tag.toUpperCase(),
      className: '',
      type: '',
      value: '',
      min: '',
      max: '',
      step: '',
      title: '',
      disabled: false,
      hidden: false,
      scrollTop: 0,
      style: {},
      options: [],
      parentNode: null,
      children,
      get textContent() {
        if (children.length === 0) return text;
        return text + children.map((c) => c.textContent).join('');
      },
      set textContent(v) {
        text = String(v ?? '');
        children.length = 0;
      },
      add(opt) { node.options.push(opt); },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, evt = {}) {
        const event = { target: node, ...evt };
        for (const fn of listeners.get(type) || []) fn(event);
      },
      click() { if (!node.disabled) node.dispatch('click'); },
      focus() {},
      append(...nodes) {
        for (const n of nodes) {
          if (typeof n === 'string') text += n;
          else if (n) { n.parentNode = node; children.push(n); }
        }
      },
      replaceChildren(...nodes) {
        text = '';
        children.length = 0;
        node.append(...nodes);
      },
      contains(target) {
        let cur = target;
        while (cur) { if (cur === node) return true; cur = cur.parentNode; }
        return false;
      },
      closest(sel) {
        const cls = sel.startsWith('.') ? sel.slice(1) : null;
        let cur = node;
        while (cur) {
          if (cls && cur.className.split(/\s+/).includes(cls)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const matches = (n) => {
          if (sel.startsWith('.')) return n.className.split(/\s+/).includes(sel.slice(1));
          return n.tagName.toLowerCase() === sel.toLowerCase();
        };
        const walk = (n) => {
          for (const c of n.children) {
            if (matches(c)) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
    };
    return node;
  };

  const prevDoc = globalThis.document;
  const prevOpt = globalThis.Option;
  globalThis.document = {
    activeElement: null,
    createElement: (tag) => makeNode(tag),
  };
  globalThis.Option = function Option(text, value) { return { text, value }; };
  return {
    makeNode,
    restore() {
      globalThis.document = prevDoc;
      globalThis.Option = prevOpt;
    },
  };
}

test('makeGenRunner handles worker progress, cancellation, superseded jobs, errors, and main-thread fallback', async () => {
  const workers = [];
  const createWorker = () => {
    const w = {
      posted: [],
      terminated: false,
      onmessage: null,
      onerror: null,
      postMessage(msg) { this.posted.push(msg); },
      terminate() { this.terminated = true; },
    };
    workers.push(w);
    return w;
  };

  let fallbackCalls = 0;
  const runner = makeGenRunner({
    createWorker,
    runHere: async (task, onProgress) => {
      fallbackCalls++;
      onProgress({ attempt: 2, bestTier: 'Medium' });
      if (task.shouldThrow) throw new Error('boom');
      return { csv: 'row', exact: true, tier: 'Medium' };
    },
  });

  // 1. Happy path with progress + completion
  const prog = [];
  let res1 = null;
  runner.run({ name: 'job1' }, {
    onProgress: (p) => prog.push(p),
    done: (err, r) => { res1 = { err, r }; },
  });
  assert.equal(runner.busy, true);
  assert.equal(workers.length, 1);
  const w1 = workers[0];
  const id1 = w1.posted[0].id;
  w1.onmessage({ data: { id: id1, type: 'progress', progress: { attempt: 1 } } });
  w1.onmessage({ data: { id: id1, type: 'done', result: { csv: 'ok', exact: true } } });
  assert.equal(runner.busy, false);
  assert.deepEqual(prog, [{ attempt: 1 }]);
  assert.deepEqual(res1, { err: null, r: { csv: 'ok', exact: true } });

  // 2. Starting a new job cancels & terminates previous worker, ignoring stale messages
  let staleCalled = false;
  let res2 = null;
  runner.run({ name: 'job2a' }, { done: () => { staleCalled = true; } });
  const wOld = workers[0];
  const oldId = wOld.posted.at(-1).id;
  runner.run({ name: 'job2b' }, { done: (err, r) => { res2 = { err, r }; } });
  assert.equal(wOld.terminated, true);
  assert.equal(workers.length, 2);
  const w2 = workers[1];
  w2.onmessage({ data: { id: oldId, type: 'done', result: { csv: 'stale' } } });
  assert.equal(staleCalled, false);
  assert.equal(res2, null);
  w2.onmessage({ data: { id: w2.posted[0].id, type: 'error', error: 'worker failed' } });
  assert.equal(res2.err.message, 'worker failed');
  assert.equal(runner.busy, false);

  // 3. Explicit cancel() terminates active worker and clears busy
  let cancelledDone = false;
  runner.run({ name: 'job3' }, { done: () => { cancelledDone = true; } });
  runner.cancel();
  assert.equal(runner.busy, false);
  assert.equal(w2.terminated, true);
  assert.equal(cancelledDone, false);

  // 4. Worker onerror falls back permanently to runHere
  const fbProg = [];
  const fbResult = await new Promise((resolve) => {
    runner.run({ name: 'job4' }, {
      onProgress: (p) => fbProg.push(p),
      done: (err, r) => resolve({ err, r }),
    });
    const w3 = workers.at(-1);
    w3.onerror({ preventDefault() {} });
  });
  assert.equal(fallbackCalls, 1);
  assert.deepEqual(fbProg, [{ attempt: 2, bestTier: 'Medium' }]);
  assert.deepEqual(fbResult, { err: null, r: { csv: 'row', exact: true, tier: 'Medium' } });

  // 5. Subsequent run uses runHere directly without spawning another worker, and surfaces thrown errors
  const countBefore = workers.length;
  const errResult = await new Promise((resolve) => {
    runner.run({ shouldThrow: true }, { done: (err, r) => resolve({ err, r }) });
  });
  assert.equal(workers.length, countBefore);
  assert.equal(errResult.err.message, 'boom');
});

test('wireBuilderUI synchronizes recipe controls, handles exact/fallback/cancel/quick flows, and persists state', () => {
  const dom = makeFakeDom();
  try {
    const store = createStore(makeMemStorage());
    // Corrupt saved recipe should safely fall back to defaults
    store.set(KEY_BUILDER_RECIPE, '{bad json');
    const bodyEl = dom.makeNode('div');
    const footerEl = dom.makeNode('div');

    let modalOpen = true;
    let ui = null;
    const modal = {
      openCalls: 0,
      closeCalls: 0,
      isOpen: () => modalOpen,
      open() { modalOpen = true; this.openCalls++; ui?.render(); },
      close() { modalOpen = false; this.closeCalls++; },
    };

    let activeRun = null;
    let cancelCalls = 0;
    const runner = {
      run(task, cbs) { activeRun = { task, cbs }; },
      cancel() { cancelCalls++; activeRun = null; },
    };

    const ready = [];
    const quickStates = [];
    ui = wireBuilderUI({
      bodyEl,
      footerEl,
      modal,
      store,
      runner,
      onPuzzleReady: (res, rec) => ready.push({ res, rec }),
      onQuickStateChange: (v) => quickStates.push(v),
    });

    const findBtn = (root, label) => root.querySelectorAll('button').find((b) => b.textContent === label);

    // 1. Selecting 16×16 updates recipe, persists to store, and disables Full board
    findBtn(bodyEl, '16×16').click();
    assert.equal(ui.getRecipe().rows, 16);
    assert.equal(ui.getRecipe().cols, 16);
    assert.equal(JSON.parse(store.get(KEY_BUILDER_RECIPE)).rows, 16);
    assert.equal(findBtn(bodyEl, 'Entry-Exit'), undefined, 'Regions sub-genres should be removed from Builder');
    assert.equal(findBtn(bodyEl, 'Visit every dot').disabled, true);

    // 2. Selecting 8×8 then Castle Wall disables Swiss cheese holes; Sheep & Wolves pill works cleanly
    findBtn(bodyEl, '8×8').click();
    findBtn(bodyEl, 'Castle Wall').click();
    assert.equal(ui.getRecipe().castle, 'mixed');
    assert.equal(findBtn(bodyEl, 'Swiss cheese holes').disabled, true);
    findBtn(bodyEl, 'Sheep & Wolves 🐑').click();
    assert.equal(ui.getRecipe().uchisoto, true);

    // 3. Reset restores defaults; time-limit row is hidden and new twists work
    findBtn(footerEl, 'Reset').click();
    assert.equal(ui.getRecipe().castle, 'none');
    assert.equal(ui.getRecipe().uchisoto, false);
    assert.equal(ui.getRecipe().fullBoard, false);
    assert.equal(findBtn(bodyEl, '5s'), undefined, 'dev-facing Time limit pills should be omitted');
    findBtn(bodyEl, 'Slitherlink').click();
    findBtn(bodyEl, 'Odd (1/3)').click();
    assert.equal(ui.getRecipe().slither, 'odd');
    findBtn(bodyEl, 'Vertex Slitherlink').click();
    assert.equal(ui.getRecipe().vslither, true);
    assert.equal(findBtn(bodyEl, 'Visit every dot').disabled, true, 'Vertex Slitherlink disables Full board');
    findBtn(bodyEl, 'Corridor & Elbow ⫽').click();
    assert.equal(ui.getRecipe().corridorelbow, true);
    assert.equal(ui.getRecipe().fullBoard, false, 'Corridor & Elbow does not force Full board when Vertex Slitherlink is active');
    findBtn(bodyEl, 'Switchback ⚡').click();
    assert.equal(ui.getRecipe().switchback, true);
    findBtn(footerEl, 'Reset').click();

    // 3b. Full board disables Vertex Slitherlink; solo ×-only shows validation banner until Full board is enabled
    findBtn(bodyEl, 'Visit every dot').click();
    assert.equal(findBtn(bodyEl, 'Vertex Slitherlink').disabled, true, 'Full board disables Vertex Slitherlink');
    findBtn(footerEl, 'Reset').click();
    findBtn(bodyEl, 'Masyu ○').click(); // turn Masyu off
    findBtn(bodyEl, '× only').click();
    assert.equal(findBtn(footerEl, 'Generate puzzle').disabled, true, 'solo ×-only disables Generate puzzle');
    assert.ok(footerEl.textContent.includes('×-only'), 'solo ×-only shows validation warning');
    findBtn(bodyEl, 'Visit every dot').click();
    assert.equal(findBtn(footerEl, 'Generate puzzle').disabled, false, 'Full board + ×-only re-enables Generate puzzle');
    findBtn(footerEl, 'Reset').click();

    // 4. Exact-match generation closes modal and calls onPuzzleReady
    findBtn(footerEl, 'Generate puzzle').click();
    assert.ok(activeRun, 'runner.run should have been invoked');
    assert.ok(findBtn(footerEl, 'Cancel'), 'Cancel button should appear while searching');
    activeRun.cbs.onProgress({ attempt: 3, bestTier: 'Medium', elapsedMs: 400 });
    assert.ok(footerEl.querySelector('.bld-progress-text').textContent.includes('attempt #3'));
    activeRun.cbs.done(null, { csv: 'P1', exact: true, tier: 'Medium' });
    assert.equal(modal.closeCalls, 1);
    assert.equal(ready.length, 1);
    assert.equal(ready[0].res.csv, 'P1');

    // 5. Fallback result renders Play button & Keep searching button
    ui.open();
    findBtn(bodyEl, 'Hard').click();
    findBtn(footerEl, 'Generate puzzle').click();
    activeRun.cbs.done(null, { csv: 'P2', exact: false, tier: 'Medium', elapsedMs: 5000, attempts: 12 });
    const playAlt = findBtn(footerEl, 'Play Medium instead');
    assert.ok(playAlt, 'expected fallback Play button');
    assert.ok(findBtn(footerEl, 'Keep searching (+15s)'), 'expected Keep searching button');
    playAlt.click();
    assert.equal(ready.length, 2);
    assert.equal(ready[1].res.csv, 'P2');

    // 6. Cancel stops active search cleanly
    findBtn(footerEl, 'Generate puzzle').click();
    findBtn(footerEl, 'Cancel').click();
    assert.equal(cancelCalls, 1);
    assert.ok(findBtn(footerEl, 'Generate puzzle'), 'Generate button restored after cancel');

    // 7. Quick mode toggles onQuickStateChange and re-opens modal on error
    modalOpen = false;
    ui.generateQuick();
    assert.equal(quickStates.at(-1), true);
    activeRun.cbs.done(new Error('search failed'));
    assert.equal(quickStates.at(-1), false);
    assert.equal(modal.openCalls, 2);
    assert.ok(footerEl.textContent.includes('search failed'));
  } finally {
    dom.restore();
  }
});

test('wirePaletteUI switches presets, updates swatches, and persists', () => {
  const dom = makeFakeDom();
  try {
    const store = createStore(makeMemStorage());
    const els = {
      'palette-group': dom.makeNode('div'),
      'setting-palette': dom.makeNode('select'),
      'palette-desc': dom.makeNode('div'),
      'palette-strip': dom.makeNode('div'),
    };
    const settings = { colorLines: true, palette: PRESETS[0].id };
    const boardOpts = [];
    const board = { setOptions: (o) => boardOpts.push(o) };
    const pathColors = () => (PRESETS.find((p) => p.id === settings.palette) || PRESETS[0]).light;

    const render = wirePaletteUI({
      $: (id) => els[id],
      settings,
      store,
      pathColors,
      board,
      paletteOptions: () => ({ colors: pathColors() }),
    });

    assert.equal(els['setting-palette'].options.length, PRESETS.length);
    assert.equal(els['palette-strip'].children.length, PRESETS[0].light.length);

    // Switch to second preset updates state, storage, board, and swatch preview
    const nextPreset = PRESETS[1];
    els['setting-palette'].value = nextPreset.id;
    els['setting-palette'].dispatch('change');
    assert.equal(settings.palette, nextPreset.id);
    assert.equal(store.get(KEY_PATH_PALETTE), nextPreset.id);
    assert.equal(els['palette-desc'].textContent, nextPreset.desc);
    assert.equal(els['palette-strip'].children.length, nextPreset.light.length);
    assert.equal(boardOpts.length, 1);

    // Hiding colorLines hides palette-group on re-render
    settings.colorLines = false;
    render();
    assert.equal(els['palette-group'].hidden, true);
  } finally {
    dom.restore();
  }
});
