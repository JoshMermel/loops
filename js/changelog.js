// "What's new" changelog: parsing, safe markdown rendering, and the
// unseen-entries popup controller. Kept free of global DOM/localStorage
// access (all dependencies injectable) so every branch is unit-testable in Node.
//
// changelog.md is a list of `## ` sections, newest first. A section's heading
// is its identity: the browser remembers the headings it has shown
// (`loops_changelog_seen` in localStorage), so only a NEW heading triggers the popup.

import { KEY_CHANGELOG_SEEN } from './storage_keys.js';

export const CHANGELOG_SEEN_KEY = KEY_CHANGELOG_SEEN;
export const CHANGELOG_MAX_AUTO = 5;
export const CHANGELOG_MAX_MANUAL = 10;

// Splits changelog.md into [{ heading, body }] in file order. Anything
// before the first `## ` (title, instructions comment) is ignored.
export function parseChangelog(markdown) {
  const sections = [];
  let current = null;
  for (const line of String(markdown || '').replace(/\r\n?/g, '\n').split('\n')) {
    const m = /^##\s+(.+?)\s*$/.exec(line);
    if (m) {
      current = { heading: m[1], body: [] };
      sections.push(current);
    } else if (current) {
      current.body.push(line);
    }
  }
  const seen = new Set();
  return sections
    .map((s) => ({ heading: s.heading, body: s.body.join('\n').replace(/<!--[\s\S]*?-->/g, '').trim() }))
    // A duplicated heading would make the second entry invisible forever
    // (its ID is already "seen"), so keep only the first of each.
    .filter((s) => !seen.has(s.heading) && seen.add(s.heading));
}

// Sections whose headings aren't in `seenHeadings`, newest first (file order).
export function unseenSections(sections, seenHeadings) {
  const seen = new Set(seenHeadings);
  return sections.filter((s) => !seen.has(s.heading));
}

const escapeHtml = (s) => s
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

// Inline markdown on already-escaped text. Link targets are limited to
// http(s)/relative URLs, so a changelog can't smuggle in javascript: links.
function renderInline(escaped) {
  return escaped
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (whole, text, url) => {
      if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^https?:/i.test(url)) return whole;
      const external = /^https?:/i.test(url);
      return `<a href="${url}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${text}</a>`;
    });
}

// Minimal markdown -> HTML: paragraphs, bullet lists, bold/italic/code/links.
// Everything is HTML-escaped first, so entries can't inject markup.
export function renderMarkdown(markdown) {
  const html = [];
  let list = null;
  let para = [];
  const flushPara = () => { if (para.length) html.push(`<p>${renderInline(para.join(' '))}</p>`); para = []; };
  const flushList = () => { if (list) html.push(`<ul>${list.join('')}</ul>`); list = null; };
  for (const raw of String(markdown || '').split('\n')) {
    const line = escapeHtml(raw.trimEnd());
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      flushPara();
      (list ??= []).push(`<li>${renderInline(bullet[1])}</li>`);
    } else if (line.trim() === '') {
      flushPara();
      flushList();
    } else if (list && /^\s+\S/.test(line)) {
      // Indented continuation of the previous bullet.
      list[list.length - 1] = list[list.length - 1].replace(/<\/li>$/, ` ${renderInline(line.trim())}</li>`);
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  flushPara();
  flushList();
  return html.join('');
}

export function renderChangelogEntries(sections) {
  return sections.map((s) => (
    `<section class="changelog-entry"><h3>${renderMarkdown(s.heading).replace(/^<p>|<\/p>$/g, '')}</h3>${renderMarkdown(s.body)}</section>`
  )).join('');
}

/**
 * Fetch changelog.md, wire the Help modal's "What's new" link, and pop up unseen entries
 * for returning visitors (skipping first-time visitors and direct puzzle deep links).
 */
export async function wireChangelogModal({
  modalManager,
  helpModal = null,
  store,
  fetchFn = (typeof fetch === 'function' ? fetch : null),
  getById = (id) => document.getElementById(id),
  isFirstVisit = false,
  isDeepLink = false,
  url = 'changelog.md',
}) {
  const modalEl = getById('changelog-modal');
  const bodyEl = getById('changelog-body');
  if (!modalEl || !bodyEl || !fetchFn) return { open: () => {}, sections: [] };

  const modal = modalManager.setupModal('changelog-modal', null, null, 'help-btn');
  const show = (entries) => {
    bodyEl.innerHTML = renderChangelogEntries(entries);
    bodyEl.scrollTop = 0;
    modal.open();
  };

  let sections = [];
  try {
    const resp = await fetchFn(url, { cache: 'no-cache' });
    if (!resp || !resp.ok) throw new Error(`changelog fetch failed: ${resp ? resp.status : 'no response'}`);
    sections = parseChangelog(await resp.text());
  } catch (err) {
    console.warn('[changelog] skipped:', err);
  }

  const link = getById('help-changelog-link');
  if (link) {
    link.hidden = sections.length === 0;
    link.addEventListener('click', (e) => {
      e.preventDefault();
      helpModal?.close();
      show(sections.slice(0, CHANGELOG_MAX_MANUAL));
    });
  }
  if (sections.length === 0) return { open: () => {}, sections };

  // Direct puzzle deep links (e.g. shared links or solving guide examples) shouldn't interrupt
  // the player or silently swallow unseen entries.
  if (isDeepLink) return { open: () => show(sections.slice(0, CHANGELOG_MAX_MANUAL)), sections };

  let seen = null;
  try { seen = JSON.parse(store.get(CHANGELOG_SEEN_KEY)); } catch { /* corrupt -> treat as unset */ }
  const fresh = Array.isArray(seen) ? unseenSections(sections, seen) : (isFirstVisit ? [] : sections);
  if (fresh.length === 0 && Array.isArray(seen)) {
    return { open: () => show(sections.slice(0, CHANGELOG_MAX_MANUAL)), sections };
  }

  store.set(CHANGELOG_SEEN_KEY, JSON.stringify(sections.map((s) => s.heading)));
  if (fresh.length > 0) show(fresh.slice(0, CHANGELOG_MAX_AUTO));

  return { open: () => show(sections.slice(0, CHANGELOG_MAX_MANUAL)), sections };
}
