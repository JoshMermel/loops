import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseChangelog,
  unseenSections,
  renderMarkdown,
  renderChangelogEntries,
  wireChangelogModal,
  CHANGELOG_SEEN_KEY,
} from '../js/changelog.js';
import { createModalManager } from '../js/modals.js';
import { createStore } from '../js/storage.js';

const root = fileURLToPath(new URL('..', import.meta.url));

test('parseChangelog splits ## sections, ignores preamble/comments, and deduplicates headings', () => {
  const md = [
    '# Changelog',
    '<!-- ignored instructions -->',
    'Intro text before first section.',
    '',
    '## 2026-12-11 — Launch',
    '- **Feature A**: works great',
    '<!-- inline comment -->',
    '',
    '## 2026-12-10',
    'Older note.',
    '',
    '## 2026-12-11 — Launch',
    'Duplicate heading should be dropped.',
  ].join('\r\n');

  const sections = parseChangelog(md);
  assert.equal(sections.length, 2);
  assert.equal(sections[0].heading, '2026-12-11 — Launch');
  assert.equal(sections[0].body, '- **Feature A**: works great');
  assert.equal(sections[1].heading, '2026-12-10');
  assert.equal(sections[1].body, 'Older note.');
  assert.deepEqual(parseChangelog(''), []);
});

test('unseenSections preserves newest-first order and filters already seen headings', () => {
  const sections = [
    { heading: '2026-12-12', body: 'New' },
    { heading: '2026-12-11', body: 'Mid' },
    { heading: '2026-12-10', body: 'Old' },
  ];
  assert.deepEqual(
    unseenSections(sections, ['2026-12-11']).map((s) => s.heading),
    ['2026-12-12', '2026-12-10'],
  );
  assert.deepEqual(unseenSections(sections, ['2026-12-12', '2026-12-11', '2026-12-10']), []);
});

test('renderMarkdown escapes HTML, renders lists/inline syntax, and blocks javascript: URLs', () => {
  const html = renderMarkdown([
    'Hello <script>alert(1)</script> **bold** *ital* `code`.',
    '',
    '- First [guide](docs/how_to_solve.html) and [ext](https://example.com)',
    '  continued line',
    '- Bad [xss](javascript:alert(1)) link',
  ].join('\n'));

  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('<strong>bold</strong>'));
  assert.ok(html.includes('<em>ital</em>'));
  assert.ok(html.includes('<code>code</code>'));
  assert.ok(html.includes('<a href="docs/how_to_solve.html">guide</a>'));
  assert.ok(html.includes('<a href="https://example.com" target="_blank" rel="noopener noreferrer">ext</a>'));
  assert.ok(html.includes('continued line</li>'));
  assert.ok(!html.includes('href="javascript:'));
  assert.ok(html.includes('[xss](javascript:alert(1))'));

  const entriesHtml = renderChangelogEntries([{ heading: '2026-12-11 — **Big**', body: '- Item' }]);
  assert.ok(entriesHtml.includes('<section class="changelog-entry"><h3>2026-12-11 — <strong>Big</strong></h3><ul><li>Item</li></ul></section>'));
});

function makeMockEl(id, extra = {}) {
  const cls = new Set(extra.classes || []);
  const attrs = new Map();
  const listeners = new Map();
  const el = {
    id,
    hidden: Boolean(extra.hidden),
    inert: false,
    innerHTML: '',
    scrollTop: 99,
    focused: false,
    children: extra.children || [],
    classList: {
      add: (c) => cls.add(c),
      remove: (c) => cls.delete(c),
      contains: (c) => cls.has(c),
    },
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: (k) => attrs.delete(k),
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    click(ev = { preventDefault() {} }) {
      for (const fn of listeners.get('click') || []) fn(ev);
    },
    focus() { el.focused = true; },
    querySelector: (sel) => (sel === '[data-close]' ? extra.closeBtn || null : null),
  };
  return el;
}

function makeHarness(initialStorage = {}) {
  const map = new Map(Object.entries(initialStorage));
  const store = createStore({
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  });
  const closeBtn = makeMockEl('cl-close');
  const modalEl = makeMockEl('changelog-modal', { classes: ['modal-hidden'], closeBtn });
  const bodyEl = makeMockEl('changelog-body');
  const linkEl = makeMockEl('help-changelog-link', { hidden: true });
  const helpBtn = makeMockEl('help-btn');
  const container = { children: [makeMockEl('app')] };
  const byId = {
    'changelog-modal': modalEl,
    'changelog-body': bodyEl,
    'help-changelog-link': linkEl,
    'help-btn': helpBtn,
  };
  const getById = (id) => byId[id] || null;
  const modalManager = createModalManager(container, getById);
  let helpClosed = 0;
  const helpModal = { close: () => { helpClosed++; } };
  return { store, modalManager, helpModal, getById, modalEl, bodyEl, linkEl, getHelpClosed: () => helpClosed };
}

test('wireChangelogModal handles first visits, returning visits, new entries, deep links, manual open, and fetch errors', async () => {
  const mdV1 = '## 2026-12-11 — Launch\n\n- Initial notes\n';
  const mdV2 = '## 2026-12-12 — Fresh\n\n- Brand new\n\n' + mdV1;
  const mockFetch = (text, ok = true) => async () => ({ ok, status: ok ? 200 : 404, text: async () => text });

  // 1. First-time visitor: silently marks seen without popping modal, but enables Help link
  {
    const h = makeHarness();
    await wireChangelogModal({
      modalManager: h.modalManager, helpModal: h.helpModal, store: h.store,
      fetchFn: mockFetch(mdV1), getById: h.getById, isFirstVisit: true, isDeepLink: false,
    });
    assert.equal(h.modalEl.classList.contains('modal-hidden'), true);
    assert.equal(h.linkEl.hidden, false);
    assert.deepEqual(JSON.parse(h.store.get(CHANGELOG_SEEN_KEY)), ['2026-12-11 — Launch']);
  }

  // 2. Returning visitor with no stored changelog_seen: pops up unseen entries and saves them
  {
    const h = makeHarness();
    await wireChangelogModal({
      modalManager: h.modalManager, helpModal: h.helpModal, store: h.store,
      fetchFn: mockFetch(mdV1), getById: h.getById, isFirstVisit: false, isDeepLink: false,
    });
    assert.equal(h.modalEl.classList.contains('modal-hidden'), false);
    assert.ok(h.bodyEl.innerHTML.includes('Initial notes'));
    assert.equal(h.bodyEl.scrollTop, 0);
    assert.deepEqual(JSON.parse(h.store.get(CHANGELOG_SEEN_KEY)), ['2026-12-11 — Launch']);
  }

  // 3. Returning visitor already caught up on v1 -> no popup; then v2 ships -> pops ONLY new entry
  {
    const h = makeHarness({ [CHANGELOG_SEEN_KEY]: JSON.stringify(['2026-12-11 — Launch']) });
    await wireChangelogModal({
      modalManager: h.modalManager, helpModal: h.helpModal, store: h.store,
      fetchFn: mockFetch(mdV1), getById: h.getById, isFirstVisit: false, isDeepLink: false,
    });
    assert.equal(h.modalEl.classList.contains('modal-hidden'), true);

    const h2 = makeHarness({ [CHANGELOG_SEEN_KEY]: JSON.stringify(['2026-12-11 — Launch']) });
    await wireChangelogModal({
      modalManager: h2.modalManager, helpModal: h2.helpModal, store: h2.store,
      fetchFn: mockFetch(mdV2), getById: h2.getById, isFirstVisit: false, isDeepLink: false,
    });
    assert.equal(h2.modalEl.classList.contains('modal-hidden'), false);
    assert.ok(h2.bodyEl.innerHTML.includes('Brand new'));
    assert.ok(!h2.bodyEl.innerHTML.includes('Initial notes'));
    assert.deepEqual(JSON.parse(h2.store.get(CHANGELOG_SEEN_KEY)), ['2026-12-12 — Fresh', '2026-12-11 — Launch']);

    // Clicking "What's new" in Help closes Help and shows ALL entries
    h2.modalManager.closeTop();
    h2.linkEl.click();
    assert.equal(h2.getHelpClosed(), 1);
    assert.equal(h2.modalEl.classList.contains('modal-hidden'), false);
    assert.ok(h2.bodyEl.innerHTML.includes('Brand new') && h2.bodyEl.innerHTML.includes('Initial notes'));
  }

  // 4. Deep link skips auto-popup and leaves unseen entries unread for next normal visit
  {
    const h = makeHarness();
    await wireChangelogModal({
      modalManager: h.modalManager, helpModal: h.helpModal, store: h.store,
      fetchFn: mockFetch(mdV1), getById: h.getById, isFirstVisit: false, isDeepLink: true,
    });
    assert.equal(h.modalEl.classList.contains('modal-hidden'), true);
    assert.equal(h.linkEl.hidden, false);
    assert.equal(h.store.get(CHANGELOG_SEEN_KEY), null);
  }

  // 5. Missing/offline fetch fails gracefully and leaves link hidden
  {
    const h = makeHarness();
    await wireChangelogModal({
      modalManager: h.modalManager, helpModal: h.helpModal, store: h.store,
      fetchFn: mockFetch('', false), getById: h.getById, isFirstVisit: false, isDeepLink: false,
    });
    assert.equal(h.modalEl.classList.contains('modal-hidden'), true);
    assert.equal(h.linkEl.hidden, true);
  }
});

test('shipped changelog.md parses cleanly with unique headings and non-empty bodies', () => {
  const raw = fs.readFileSync(path.join(root, 'changelog.md'), 'utf8');
  const rawHeadings = raw.replace(/\r\n?/g, '\n').split('\n')
    .map((l) => /^##\s+(.+?)\s*$/.exec(l)?.[1]).filter(Boolean);
  const sections = parseChangelog(raw);
  assert.ok(sections.length >= 1, 'changelog.md should have at least one entry');
  assert.equal(sections.length, rawHeadings.length, 'changelog.md headings must be unique');
  for (const s of sections) {
    assert.ok(s.body.length > 0, `empty body for heading "${s.heading}"`);
  }
});
