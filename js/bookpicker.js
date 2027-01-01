// Pure Book Picker hierarchy & Browse Grid section models + thin DOM renderers.
import { beyondHints } from './constants.js';
import { isPuzzleSolved } from './session.js';

export function bookPathOf(b) {
  const p = [b.group || 'Your files'];
  if (Array.isArray(b.sub)) p.push(...b.sub.filter(Boolean));
  else if (b.sub) p.push(b.sub);
  if (b.sub2) p.push(b.sub2);
  return p;
}

export function bookPathsOf(b) {
  const out = [bookPathOf(b)];
  if (Array.isArray(b.alsoIn)) {
    for (const p of b.alsoIn) {
      if (Array.isArray(p) && p.length) out.push(p);
    }
  }
  return out;
}

const matchesPrefix = (bp, p) => {
  if (bp.length < p.length) return false;
  for (let i = 0; i < p.length; i++) if (bp[i] !== p[i]) return false;
  return true;
};

export function countTextForBook(b, solvedCounts) {
  const total = b.count ?? (b.puzzles ? b.puzzles.length : null);
  const rawDone = (solvedCounts && solvedCounts[b.id]) || 0;
  const done = total !== null ? Math.min(rawDone, total) : rawDone;
  return {
    text: total === null ? '' : done ? `${done} / ${total} solved` : `${total} puzzles`,
    done: total !== null && done > 0 && done >= total,
  };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Return visible books under the given Book Picker `path` (at root, prefers main library over Labs/user files). */
export function booksUnderPickerPath(books, path = []) {
  const visible = (books || []).filter((b) => b && !b.hidden);
  if (!path || !path.length) {
    const main = visible.filter((b) => !String(b.id || '').startsWith('file:') && b.group !== 'Labs');
    return main.length ? main : visible;
  }
  return visible.filter((b) => bookPathsOf(b).some((bp) => matchesPrefix(bp, path)));
}

/** Pick a random book from `candidates`, preferring books that still have unsolved puzzles. */
export function pickRandomBook(candidates, solvedCounts = {}, rng = Math.random) {
  if (!candidates || !candidates.length) return null;
  const unsolved = candidates.filter((b) => {
    const total = b.count ?? (b.puzzles ? b.puzzles.length : null);
    if (total === null) return true;
    return ((solvedCounts && solvedCounts[b.id]) || 0) < total;
  });
  const pool = unsolved.length ? unsolved : candidates;
  const idx = Math.min(pool.length - 1, Math.max(0, Math.floor(rng() * pool.length)));
  return pool[idx];
}

/** Pick a random puzzle index in `puzzles`, preferring unsolved puzzles other than `currentIdx`. */
export function pickRandomPuzzleIndex(puzzles, solvedSet, currentIdx = -1, rng = Math.random) {
  const n = puzzles ? puzzles.length : 0;
  if (!n) return { idx: -1, allSolved: true };
  const unsolved = [];
  for (let i = 0; i < n; i++) {
    if (!isPuzzleSolved(puzzles[i], solvedSet)) unsolved.push(i);
  }
  if (unsolved.length) {
    const others = unsolved.length > 1 ? unsolved.filter((i) => i !== currentIdx) : unsolved;
    const pick = others[Math.min(others.length - 1, Math.max(0, Math.floor(rng() * others.length)))];
    return { idx: pick, allSolved: false };
  }
  if (n === 1) return { idx: 0, allSolved: true };
  let pick = Math.min(n - 2, Math.max(0, Math.floor(rng() * (n - 1))));
  if (currentIdx >= 0 && pick >= currentIdx) pick++;
  return { idx: pick, allSolved: true };
}

/**
 * Resolve the visible view model for the Book Picker at `path`, including:
 *   - grouping user-uploaded files under "Your files"
 *   - transparently unwrapping single-child wrapper levels (e.g. Castle Wall -> Classic -> Sizes)
 *   - collapsing back-navigation past unwrapped wrapper levels
 */
export function resolvePickerView(baseGroups, allBooks, path = [], solvedCounts = {}, currentBookId = null) {
  const groups = [...baseGroups];
  const listed = allBooks.filter((b) => !b.hidden);
  for (const b of listed) {
    const g = b.group || 'Your files';
    if (!groups.some((x) => x.name === g)) groups.push({ name: g, icon: '📂' });
  }
  const isCurrent = (b) => Boolean(currentBookId && b.id === currentBookId);

  if (!path.length) {
    const cards = [];
    for (const g of groups) {
      const books = listed.filter((b) => bookPathsOf(b).some((bp) => bp[0] === g.name));
      if (!books.length) continue;
      const only = books.length === 1 ? books[0] : null;
      cards.push({
        icon: g.icon || '📖',
        name: g.name,
        blurb: g.blurb || (only && (only.blurb || only.name)) || '',
        meta: only ? countTextForBook(only, solvedCounts).text : plural(books.length, 'book'),
        current: books.some(isCurrent),
        onlyBook: only,
        nextPath: only ? null : [g.name],
      });
    }
    return { kind: 'root', cards, direct: [], title: null, blurb: null, backLabel: null, backPath: null };
  }

  const rootGroup = groups.find((g) => g.name === path[0]);
  if (!rootGroup) return resolvePickerView(baseGroups, allBooks, [], solvedCounts, currentBookId);

  const inspectNode = (p) => {
    const d = p.length;
    let m = rootGroup;
    for (let i = 1; i < d; i++) m = m?.subs?.[p[i]] || {};
    const books = listed.filter((b) => bookPathsOf(b).some((bp) => matchesPrefix(bp, p)));
    const childSet = new Set();
    for (const b of books) {
      for (const bp of bookPathsOf(b)) {
        if (matchesPrefix(bp, p) && bp[d]) childSet.add(bp[d]);
      }
    }
    const children = [];
    for (const k of (m?.subs ? Object.keys(m.subs) : [])) {
      if (childSet.has(k)) children.push(k);
    }
    for (const k of childSet) {
      if (!children.includes(k)) children.push(k);
    }
    const direct = books.filter((b) => bookPathsOf(b).some((bp) => bp.length === d && matchesPrefix(bp, p)));
    return { meta: m, books, children, direct };
  };

  const origNode = inspectNode(path);
  const effPath = path.slice();
  let node = origNode;
  while (node.children.length === 1 && !node.direct.length) {
    effPath.push(node.children[0]);
    node = inspectNode(effPath);
  }
  let backPath = path.slice(0, -1);
  while (backPath.length >= 2) {
    const parent = inspectNode(backPath.slice(0, -1));
    if (parent.children.length === 1 && !parent.direct.length) backPath = backPath.slice(0, -1);
    else break;
  }

  const title = origNode.meta?.title
    || (!backPath.length ? path[0] : `${backPath[backPath.length - 1]} · ${path[path.length - 1]}`);
  const backLabel = !backPath.length ? '← All books' : `← ${backPath[backPath.length - 1]}`;

  if (!node.children.length) {
    return {
      kind: 'books',
      title,
      blurb: origNode.meta?.blurb || '',
      backLabel,
      backPath,
      cards: [],
      direct: node.books.map((b) => ({
        book: b,
        current: isCurrent(b),
        count: countTextForBook(b, solvedCounts),
      })),
    };
  }

  const effDepth = effPath.length;
  const cards = node.children.map((name) => {
    const subBooks = node.books.filter((b) => bookPathsOf(b).some(
      (bp) => bp.length > effDepth && matchesPrefix(bp, effPath) && bp[effDepth] === name,
    ));
    const info = node.meta?.subs?.[name] || {};
    const only = subBooks.length === 1 ? subBooks[0] : null;
    return {
      icon: info.icon || node.meta?.icon || rootGroup.icon || '📖',
      name,
      blurb: info.blurb || (only && only.blurb) || '',
      meta: only ? countTextForBook(only, solvedCounts).text : plural(subBooks.length, 'book'),
      current: subBooks.some(isCurrent),
      onlyBook: only,
      nextPath: only ? null : [...effPath, name],
    };
  });
  const direct = node.direct.map((b) => ({
    book: b,
    current: isCurrent(b),
    count: countTextForBook(b, solvedCounts),
  }));

  return { kind: 'branch', title, blurb: origNode.meta?.blurb || '', backLabel, backPath, cards, direct };
}

const EMPTY_BUILDER_ELEMENTS = {
  masyu: 'none',
  geradeweg: false,
  shingoki: 'none',
  balance: 'none',
  switchback: false,
  innieoutie: false,
  turncoat: false,
  midloop: 'none',
  slither: 'none',
  vslither: false,
  corridorelbow: false,
  corral: 'none',
  castle: 'none',
  uchisoto: false,
  myopia: 'none',
  fullBoard: false,
  givens: 'none',
  swiss: false,
  symmetry: 'none',
};

const FAMILY_PRESET = {
  Masyu: { masyu: 'wb' },
  Slitherlink: { slither: 'standard' },
  'Mid-loop': { midloop: 'both' },
  'Castle Wall': { castle: 'mixed' },
  Corral: { corral: 'in' },
  Geradeweg: { geradeweg: true },
  Shingoki: { shingoki: 'wb' },
  'Balance Loop': { balance: 'wb' },
  'Simple Loop': { fullBoard: true, givens: 'both' },
};

/**
 * Return a Puzzle Builder recipe patch matching a Book Picker folder path (e.g. `['Corral']` or
 * `['Masyu', 'Hybrids', 'Slitherlink']`), or `null` at root / unsupported folders (keeping saved recipe).
 */
export function builderPresetForPath(path) {
  if (!Array.isArray(path) || !path.length) return null;
  const [g, sub, sub2] = path;
  if (g === 'Loops Originals') {
    if (sub === 'Switchback') return { ...EMPTY_BUILDER_ELEMENTS, switchback: true };
    if (sub === 'Turncoat') return { ...EMPTY_BUILDER_ELEMENTS, turncoat: true };
    if (sub === 'Corridor & Elbow') return { ...EMPTY_BUILDER_ELEMENTS, corridorelbow: true, fullBoard: true };
    return null;
  }
  if (g === 'Labs') {
    if (sub === 'Cape & Cove') return { ...EMPTY_BUILDER_ELEMENTS, innieoutie: true };
    if (sub === 'Myopia') return { ...EMPTY_BUILDER_ELEMENTS, myopia: 'standard' };
    if (sub === 'Vertex Slitherlink') return { ...EMPTY_BUILDER_ELEMENTS, vslither: true };
    return null;
  }
  if (g === 'Simple Loop') {
    if (sub === 'Uchisoto') return { ...EMPTY_BUILDER_ELEMENTS, uchisoto: true, fullBoard: true };
  }
  if (g === 'Slitherlink' && sub === 'Sheep & Wolves') {
    return { ...EMPTY_BUILDER_ELEMENTS, slither: 'standard', uchisoto: true };
  }
  const base = FAMILY_PRESET[g];
  if (!base) return null;
  if (sub === 'Hybrids' && sub2 && FAMILY_PRESET[sub2]) {
    const other = FAMILY_PRESET[sub2];
    const merged = { ...EMPTY_BUILDER_ELEMENTS, ...base, ...other };
    // Hybrid with Simple Loop means fullBoard without extra givens required
    if (g === 'Simple Loop' || sub2 === 'Simple Loop') merged.givens = 'none';
    return merged;
  }
  return { ...EMPTY_BUILDER_ELEMENTS, ...base };
}

export function renderBookPickerDom({
  body, groups, books, path, solvedCounts, currentBookId, onPick, onNavigate,
  onOpenBuilder = null, onWarmBuilder = null, onRemoveBook = null, onRandom = null, onPrefetch = null,
}) {
  body.textContent = '';
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const bindPrefetch = (node, book) => {
    if (!onPrefetch || !book || !book.file || (currentBookId && book.id === currentBookId)) return;
    const trigger = () => onPrefetch(book);
    node.addEventListener('pointerenter', trigger, { passive: true });
    node.addEventListener('focus', trigger, { passive: true });
    node.addEventListener('touchstart', trigger, { passive: true });
  };
  const customBook = books.find((b) => b.group === 'Puzzle Builder' && !b.hidden) || null;
  const pickerBooks = !path.length && onOpenBuilder && customBook
    ? books.filter((b) => b !== customBook)
    : books;
  const view = resolvePickerView(groups, pickerBooks, path, solvedCounts, currentBookId);
  const scopeBooks = onRandom ? booksUnderPickerPath(books, path) : [];
  const showTopBuilder = Boolean(onOpenBuilder && !(path.length === 1 && path[0] === 'Puzzle Builder'));

  if (view.backPath || scopeBooks.length || showTopBuilder) {
    const topRow = el('div', 'bp-top-row');
    if (view.backPath) {
      const back = el('button', 'bp-back', view.backLabel);
      back.type = 'button';
      back.addEventListener('click', () => onNavigate(view.backPath));
      topRow.append(back);
    }
    if (showTopBuilder || scopeBooks.length) {
      const actions = el('div', 'bp-top-actions');
      if (showTopBuilder) {
        const preset = builderPresetForPath(path);
        const build = el('button', 'bp-builder-btn', view.backPath ? '🛠 Build' : '🛠 Build custom');
        build.type = 'button';
        build.setAttribute('data-action', 'open-builder');
        build.title = preset ? `Build a custom ${path.filter((p) => p !== 'Hybrids').join(' · ')} puzzle` : 'Build a custom puzzle';
        build.setAttribute('aria-label', build.title);
        build.addEventListener('click', () => onOpenBuilder(path, preset));
        if (onWarmBuilder) {
          build.addEventListener('pointerenter', onWarmBuilder, { passive: true, once: true });
          build.addEventListener('focus', onWarmBuilder, { passive: true, once: true });
          build.addEventListener('touchstart', onWarmBuilder, { passive: true, once: true });
        }
        actions.append(build);
      }
      if (scopeBooks.length) {
        const scopeLabel = view.title ? `Open a random unsolved ${view.title} puzzle` : 'Open a random unsolved puzzle';
        const rnd = el('button', 'bp-random-btn', view.backPath ? '🎲 Random' : '🎲 Random puzzle');
        rnd.type = 'button';
        rnd.title = scopeLabel;
        rnd.setAttribute('aria-label', scopeLabel);
        rnd.addEventListener('click', () => onRandom(scopeBooks, path));
        actions.append(rnd);
      }
      topRow.append(actions);
    }
    body.append(topRow);
  }
  if (view.title) body.append(el('h3', 'bp-title', view.title));
  if (view.blurb) body.append(el('p', 'bp-blurb', view.blurb));

  if (!path.length && onOpenBuilder && customBook) {
    const customList = el('div', 'bp-list bp-custom-shelf');
    const row = el('div', 'bp-book-row');
    const node = el('button', 'bp-book' + (currentBookId && customBook.id === currentBookId ? ' bp-current' : ''));
    node.type = 'button';
    if (currentBookId && customBook.id === currentBookId) node.setAttribute('aria-current', 'true');
    const text = el('span', 'bp-book-text');
    text.append(
      el('span', 'bp-book-title', '🛠 Custom puzzles'),
      el('span', 'bp-book-blurb', 'Your generated puzzles from Puzzle Builder.'),
    );
    const countInfo = countTextForBook(customBook, solvedCounts);
    const count = el('span', 'bp-count', countInfo.text);
    count.classList.toggle('bp-count-done', countInfo.done);
    node.append(text, count);
    node.addEventListener('click', () => onPick(customBook));
    if (onRemoveBook) {
      const rm = el('button', 'bp-remove-btn', 'Clear');
      rm.type = 'button';
      let armed = false;
      let disarmTimer = 0;
      rm.addEventListener('click', () => {
        if (!armed) {
          armed = true;
          rm.textContent = 'Confirm?';
          rm.classList.add('confirm');
          disarmTimer = setTimeout(() => {
            armed = false;
            rm.textContent = 'Clear';
            rm.classList.remove('confirm');
          }, 3500);
          return;
        }
        clearTimeout(disarmTimer);
        onRemoveBook(customBook);
      });
      row.append(node, rm);
      customList.append(row);
    } else {
      customList.append(node);
    }
    body.append(customList);
  }

  const cards = view.cards.slice();

  if (cards.length) {
    const grid = el('div', 'bp-cards');
    for (const c of cards) {
      const node = el('button', 'bp-card' + (c.current ? ' bp-current' : ''));
      node.type = 'button';
      if (c.current) node.setAttribute('aria-current', 'true');
      node.append(el('span', 'bp-card-icon', c.icon), el('span', 'bp-card-name', c.name));
      if (c.blurb) node.append(el('span', 'bp-card-blurb', c.blurb));
      if (c.meta) node.append(el('span', 'bp-card-meta', c.meta));
      node.addEventListener('click', () => {
        if (c.openBuilder) { onOpenBuilder(); return; }
        // Keep Puzzle Builder and Your files navigable so Clear / Remove / Build actions are always reachable
        if ((c.name === 'Puzzle Builder' && onOpenBuilder) || (c.name === 'Your files' && onRemoveBook)) {
          onNavigate([c.name]);
          return;
        }
        if (c.onlyBook) onPick(c.onlyBook);
        else onNavigate(c.nextPath);
      });
      if (c.onlyBook && !c.openBuilder && !(c.name === 'Puzzle Builder' && onOpenBuilder) && !(c.name === 'Your files' && onRemoveBook)) {
        bindPrefetch(node, c.onlyBook);
      }
      grid.append(node);
    }
    body.append(grid);
  }

  if (view.direct.length) {
    const list = el('div', 'bp-list');
    for (const item of view.direct) {
      const b = item.book;
      const node = el('button', 'bp-book' + (item.current ? ' bp-current' : ''));
      node.type = 'button';
      if (item.current) node.setAttribute('aria-current', 'true');
      const text = el('span', 'bp-book-text');
      text.append(el('span', 'bp-book-title', b.label || b.name));
      if (b.blurb) text.append(el('span', 'bp-book-blurb', b.blurb));
      const count = el('span', 'bp-count', item.count.text);
      count.classList.toggle('bp-count-done', item.count.done);
      node.append(text, count);
      node.addEventListener('click', () => onPick(b));
      bindPrefetch(node, b);
      if (onRemoveBook && b.id && b.id.startsWith('file:')) {
        const row = el('div', 'bp-book-row');
        const label = b.group === 'Puzzle Builder' ? 'Clear' : 'Remove';
        const rm = el('button', 'bp-remove-btn', label);
        rm.type = 'button';
        let armed = false;
        let disarmTimer = 0;
        rm.addEventListener('click', () => {
          if (!armed) {
            armed = true;
            rm.textContent = 'Confirm?';
            rm.classList.add('confirm');
            disarmTimer = setTimeout(() => {
              armed = false;
              rm.textContent = label;
              rm.classList.remove('confirm');
            }, 3500);
            return;
          }
          clearTimeout(disarmTimer);
          onRemoveBook(b);
        });
        row.append(node, rm);
        list.append(row);
      } else {
        list.append(node);
      }
    }
    body.append(list);
  }
}

const TIER_ORDER = ['Beginner', 'Medium', 'Hard', 'Expert', 'Expert+ (beyond hints)'];

const usesSquareDimsAny = (P) => {
  if (!P) return false;
  const has = (flag, field) => Boolean(P[flag] ?? (P[field] && P[field].length));
  return Boolean(
    (has('hasSlither', 'slither') || has('hasCorral', 'corral') || has('hasVslither', 'vslither'))
    && !(P.clueCells ? P.clueCells.length : (P.clues && P.clues.length))
    && !P.fullBoard && !has('hasVoids', 'voids')
    && !has('hasMidloop', 'midloop') && !has('hasCastle', 'castle')
    && !has('hasGeradeweg', 'geradeweg') && !has('hasShingoki', 'shingoki') && !has('hasBalance', 'balance')
    && !has('hasMyopia', 'myopia') && !has('hasInout', 'inout') && !has('hasBlockSlither', 'blocks')
    && !has('hasRegions', 'regions') && !has('hasWaterwalk', 'waterwalk')
    && !has('hasSwitchback', 'switchback') && !has('hasInnieOutie', 'innieoutie') && !has('hasTurncoat', 'turncoat')
    && !has('hasCorridorElbow', 'corridorelbow') && !has('hasMukkonn', 'mukkonn') && !has('hasDotchi', 'dotchi'),
  );
};

const dimsLabelOf = (P) => {
  const sq = usesSquareDimsAny(P);
  return `${sq ? P.cols - 1 : P.cols}×${sq ? P.rows - 1 : P.rows}`;
};

/** Pure section classifier for Browse grid headers and jump-pill intervals. */
export function classifyBrowseSections(puzzles) {
  const tierLabel = (P) => (beyondHints(P) ? 'Expert+ (beyond hints)' : P.tier);
  const inOrder = (vals) => new Set(vals).size > 1 && vals.every((v, i) => i === 0 || v >= vals[i - 1]);
  const firstNonBeg = puzzles.find((P) => P.tier && P.tier !== 'Beginner');
  const mainArea = firstNonBeg
    ? firstNonBeg.rows * firstNonBeg.cols
    : (puzzles.length ? puzzles[0].rows * puzzles[0].cols : 0);

  let warmEnd = 0;
  if (firstNonBeg) {
    while (warmEnd < puzzles.length) {
      const P = puzzles[warmEnd];
      const a = P.rows * P.cols;
      if (a >= mainArea || P.tier !== 'Beginner') break;
      if (warmEnd > 0 && a < puzzles[warmEnd - 1].rows * puzzles[warmEnd - 1].cols) break;
      warmEnd++;
    }
  }
  let mainEnd = warmEnd;
  while (mainEnd < puzzles.length && puzzles[mainEnd].rows * puzzles[mainEnd].cols === mainArea) mainEnd++;

  const warmupPuzzles = puzzles.slice(0, warmEnd);
  const mainPuzzles = puzzles.slice(warmEnd, mainEnd);
  const tailPuzzles = puzzles.slice(mainEnd);
  const hasWarmup = warmupPuzzles.length > 0;
  const hasTail = tailPuzzles.length > 0
    && tailPuzzles.every((P) => P.rows * P.cols > mainArea)
    && !tailPuzzles.every(beyondHints);
  const validBounds = (hasWarmup || hasTail)
    && mainPuzzles.length > 0
    && (hasTail || tailPuzzles.length === 0)
    && mainPuzzles.every((P) => P.tier)
    && inOrder(mainPuzzles.map((P) => TIER_ORDER.indexOf(tierLabel(P))));

  const hasOversizedTail = validBounds && hasTail;
  const hasWarmupPrefix = validBounds && hasWarmup;
  const byTier = !validBounds && puzzles.every((P) => P.tier) && inOrder(puzzles.map((P) => TIER_ORDER.indexOf(tierLabel(P))));
  const bySize = !validBounds && !byTier && inOrder(puzzles.map((P) => P.rows * P.cols));

  const sectionOf = (P) => (
    validBounds
      ? (P.rows * P.cols < mainArea ? `Warm-up · ${dimsLabelOf(P)}`
        : P.rows * P.cols > mainArea ? `Bonus · ${dimsLabelOf(P)}`
        : tierLabel(P))
      : byTier ? tierLabel(P)
      : bySize ? dimsLabelOf(P)
      : null
  );

  const sections = [];
  let cur = null;
  for (let i = 0; i < puzzles.length; i++) {
    const sec = sectionOf(puzzles[i]);
    if (sec && sec !== cur) {
      cur = sec;
      sections.push({ label: sec, index: i });
    }
  }

  const warmupSections = sections.filter((s) => s.label.startsWith('Warm-up · ')).length;
  let jumps = [];
  if (sections.length > 1 && puzzles.length > 60) {
    jumps = sections.map((s) => ({
      label: warmupSections === 1 && s.label.startsWith('Warm-up · ')
        ? 'Warm-up'
        : s.label.replace(' (beyond hints)', ''),
      targetKind: 'section',
      index: s.index,
    }));
  } else if (puzzles.length > 100) {
    const step = puzzles.length > 600 ? 200 : 100;
    for (let k = 0; k < puzzles.length; k += step) {
      jumps.push({ label: `${k + 1}–${Math.min(puzzles.length, k + step)}`, targetKind: 'tile', index: k });
    }
  }
  const mode = hasOversizedTail ? 'oversizedTail'
    : hasWarmupPrefix ? 'warmupPrefix'
    : byTier ? 'tier'
    : bySize ? 'size'
    : 'flat';
  return { mode, sectionOf, sections, jumps };
}

/** Group Armory rule examples into ordered puzzle-family sections for Browse. */
export function buildArmoryBrowseSections(armoryStates) {
  if (!armoryStates || !armoryStates.byRule) return { sections: [], jumps: [] };
  const order = Array.isArray(armoryStates.list) && armoryStates.list.length
    ? armoryStates.list
    : Object.keys(armoryStates.byRule);
  const sections = [];
  let cur = null;
  for (const ruleId of order) {
    const entry = armoryStates.byRule[ruleId];
    if (!entry || !entry.p) continue;
    const label = entry.group || 'Loop fundamentals';
    if (!cur || cur.label !== label) {
      cur = { label, items: [] };
      sections.push(cur);
    }
    cur.items.push({
      rule: ruleId,
      name: entry.name || ruleId,
      tier: entry.tier || '',
      idx: entry.p - 1,
    });
  }
  const jumps = sections.length > 1
    ? sections.map((s, idx) => ({ label: s.label, sectionIndex: idx }))
    : [];
  return { sections, jumps };
}

export function renderBrowseDom({
  book, currentIdx, currentRule = null, armoryStates = null, showDebug = false,
  solved, hasSave, grid, summary, jumps, onPick,
}) {
  grid.textContent = '';

  const isArmory = Boolean(book.id === 'armory' && armoryStates && armoryStates.byRule);
  grid.classList.toggle('browse-grid--armory', isArmory);

  if (isArmory) {
    const plan = buildArmoryBrowseSections(armoryStates);
    const sectionHeads = [];
    const frag = document.createDocumentFragment();
    let totalRules = 0;
    for (const sec of plan.sections) {
      const head = document.createElement('div');
      head.className = 'browse-section-header';
      const labelEl = document.createElement('span');
      labelEl.className = 'browse-section-name';
      labelEl.textContent = `${sec.label} (${sec.items.length})`;
      head.append(labelEl);
      frag.append(head);
      sectionHeads.push(head);

      for (const item of sec.items) {
        const P = book.puzzles[item.idx];
        if (!P) continue;
        totalRules++;
        const done = isPuzzleSolved(P, solved);
        const started = !done && hasSave(P);
        const isCurrent = currentRule ? item.rule === currentRule : item.idx === currentIdx;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'browse-armory-item'
          + (done ? ' bt-solved' : started ? ' bt-in-progress' : '')
          + (isCurrent ? ' bt-current' : '');

        const main = document.createElement('span');
        main.className = 'browse-armory-main';
        const nameEl = document.createElement('span');
        nameEl.className = 'browse-armory-name';
        nameEl.textContent = item.name;
        main.append(nameEl);
        if (showDebug && item.rule !== item.name) {
          const idEl = document.createElement('span');
          idEl.className = 'browse-armory-id';
          idEl.textContent = item.rule;
          main.append(idEl);
        }

        const meta = document.createElement('span');
        meta.className = 'browse-armory-meta';
        if (item.tier) {
          const tierEl = document.createElement('span');
          tierEl.className = `browse-armory-tier tier-${item.tier.toLowerCase()}`;
          tierEl.textContent = item.tier;
          meta.append(tierEl);
        }

        b.append(main, meta);
        const what = `${item.name} (${item.rule}) · ${item.tier} · #${item.idx + 1}`;
        b.title = what;
        b.setAttribute('aria-label', `${item.name}, ${item.tier}${done ? ' (solved)' : started ? ' (in progress)' : ''}`);
        b.addEventListener('click', () => onPick(item.idx, item.rule));
        frag.append(b);
      }
    }
    grid.append(frag);
    let donePuzzles = 0;
    for (const P of book.puzzles) if (isPuzzleSolved(P, solved)) donePuzzles++;
    summary.textContent = `${book.name}: ${totalRules} rule examples (${donePuzzles} of ${book.puzzles.length} solved)`;

    jumps.textContent = '';
    jumps.hidden = plan.jumps.length < 2;
    for (const jt of plan.jumps) {
      const targetEl = sectionHeads[jt.sectionIndex];
      if (!targetEl) continue;
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'browse-jump-pill';
      pill.textContent = jt.label;
      pill.addEventListener('click', () => targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      jumps.append(pill);
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => grid.querySelector('.bt-current')?.scrollIntoView({ block: 'nearest' }));
    }
    return;
  }

  const plan = classifyBrowseSections(book.puzzles);
  let current = null;
  let doneCount = 0;
  const sectionByIdx = new Map();
  const tileNodes = [];
  const frag = document.createDocumentFragment();
  book.puzzles.forEach((P, i) => {
    const sec = plan.sectionOf(P);
    if (sec && sec !== current) {
      current = sec;
      const head = document.createElement('div');
      head.className = 'browse-section-header';
      const labelEl = document.createElement('span');
      labelEl.className = 'browse-section-name';
      labelEl.textContent = sec;
      head.append(labelEl);
      frag.append(head);
      sectionByIdx.set(i, head);
    }
    const done = isPuzzleSolved(P, solved), started = !done && hasSave(P);
    if (done) doneCount++;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'browse-tile' + (done ? ' bt-solved' : started ? ' bt-in-progress' : '') + (i === currentIdx ? ' bt-current' : '');
    b.textContent = i + 1;
    const what = `${P.name} · ${dimsLabelOf(P)}${P.tier ? ' · ' + P.tier : ''}`;
    b.title = what;
    b.setAttribute('aria-label', `Puzzle ${i + 1}, ${what}${done ? ' (solved)' : started ? ' (in progress)' : ''}`);
    b.addEventListener('click', () => onPick(i));
    frag.append(b);
    tileNodes.push(b);
  });
  grid.append(frag);
  summary.textContent = `${book.name}: ${doneCount} of ${book.puzzles.length} solved`;

  jumps.textContent = '';
  jumps.hidden = plan.jumps.length < 2;
  for (const jt of plan.jumps) {
    const targetEl = jt.targetKind === 'section' ? sectionByIdx.get(jt.index) : tileNodes[jt.index];
    if (!targetEl) continue;
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'browse-jump-pill';
    pill.textContent = jt.label;
    pill.addEventListener('click', () => targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    jumps.append(pill);
  }
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => grid.querySelector('.bt-current')?.scrollIntoView({ block: 'nearest' }));
  }
}
