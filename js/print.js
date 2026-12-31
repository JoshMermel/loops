// Printable Loops booklets: fixed black-and-white SVG laid out by cell size to fit both A4 and Letter.
// Every page header links back to the site. Everything except buildPrintRoot is pure (tested in tests/print.test.mjs).
import { E_ON } from './constants.js';
import { isPlainVoidCell, hasPlainVoids as hasPlainVoidsOf } from './constants.js';
import { VARIANTS_CANONICAL } from './variants/index.js';
import { isSheepWolvesMode, renderSheepWolfSvg } from './variants/inout.js';
import { regionBordersPath } from './variants/_regions.js';
import { tilesOutlinePath, interiorPlainVoids } from './board_geom.js';

const INK = '#111', GRID = '#9a9a9a';
const GRID_ATTRS = `class="print-grid-line" stroke="${GRID}" stroke-width="0.036" stroke-dasharray="0.01 0.19" stroke-dashoffset="0.005" stroke-linecap="round"`;
const MAX_PRINT = 500;
export const SITE_URL = 'https://joshmermelstein.com/loops/';
const SITE_TEXT = SITE_URL.replace(/^https:\/\//, '').replace(/\/$/, '');

/** "1-10, 15, 20-22" -> { ids: [1..10, 15, 20, 21, 22] } or { error }. */
export function parseSelection(text, total) {
  const parts = String(text || '').replace(/\s*[-–]\s*/g, '-').split(/[,\s]+/).filter(Boolean);
  if (!parts.length) return { error: 'Enter the puzzles to print, for example 1-10 or 3, 7, 12.' };
  const ids = new Set();
  for (const part of parts) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) return { error: `"${part}" isn't a puzzle number or range.` };
    const a = Number(m[1]), b = m[2] === undefined ? a : Number(m[2]);
    if (a < 1 || b < 1 || a > total || b > total) return { error: `This book has puzzles 1 to ${total}.` };
    if (b < a) return { error: `"${part}" is backwards.` };
    for (let i = a; i <= b; i++) ids.add(i);
  }
  if (ids.size > MAX_PRINT) return { error: `Please print at most ${MAX_PRINT} puzzles at a time.` };
  return { ids: [...ids].sort((x, y) => x - y) };
}

const SIZES = {
  comfortable: { label: 'Comfortable', puzzle: 7, answer: 4 },
  compact: { label: 'Compact', puzzle: 5.5, answer: 3.2 },
};
const PAGE = { w: 186, h: 252, head: 14, caption: 8.5, colGap: 5, rowGap: 6 };
const RULES_BANNER_MM = 22;

const isTallRuleCard = (it) => (
  it.id === 'castle' || (it.id === 'corral' && (it.figIds ? it.figIds.length > 2 : true))
);

function rulesBannerMm(puzzles) {
  const { items } = printRulesModel(puzzles);
  const cardItems = items.filter((it) => it.cardId);
  if (!cardItems.length) return RULES_BANNER_MM;
  let total = 14 + (items.length > cardItems.length ? 6 : 0);
  for (let i = 0; i < cardItems.length; i += 3) {
    const row = cardItems.slice(i, i + 3);
    total += row.some(isTallRuleCard) ? 74 : 45;
  }
  return total;
}
const SVG_PAD = 0.55;
const CAPTION_CHAR_MM = 2.0;

export const boardUnits = (P) => [P.cols - 1 + 2 * SVG_PAD, P.rows - 1 + 2 * SVG_PAD];

function captionMm(P, answer = false) {
  const chars = 1 + 3 + (!answer && P.tier ? 3 + P.tier.length : 0);
  return chars * CAPTION_CHAR_MM;
}

export function layoutFor(puzzles, cellMm, answer = false, extraHeadMm = 0) {
  let w = 0, h = 0;
  for (const p of puzzles) {
    const [pw, ph] = boardUnits(p);
    w = Math.max(w, pw);
    h = Math.max(h, ph);
  }
  const availH = Math.max(20, PAGE.h - PAGE.head - extraHeadMm);
  if (!w) return { cellMm, cols: 1, rows: 1, perPage: 1 };
  const cell = Math.min(cellMm, PAGE.w / w, (availH - PAGE.caption) / h);
  const boardH = h * cell;
  let itemW = 0;
  for (const p of puzzles) itemW = Math.max(itemW, boardUnits(p)[0] * cell, captionMm(p, answer));
  const cols = Math.max(1, Math.floor((PAGE.w + PAGE.colGap) / (itemW + PAGE.colGap)));
  const rows = Math.max(1, Math.floor((availH + PAGE.rowGap) / (boardH + PAGE.caption + PAGE.rowGap)));
  return { cellMm: cell, cols, rows, perPage: cols * rows };
}

export function planPrint({ puzzles, ids, keyIds = [], size = 'comfortable', includeRules = false }) {
  const { puzzle: puzzleMm, answer: answerMm } = SIZES[size] ?? SIZES.comfortable;
  const selected = ids.map((id) => puzzles[id - 1]);
  const puzzleLayout = layoutFor(selected, puzzleMm);
  let rulesPage = false;
  let page1Layout = puzzleLayout;
  if (includeRules && selected.length) {
    const bannerH = rulesBannerMm(selected);
    let maxH = 0;
    for (const p of selected) maxH = Math.max(maxH, boardUnits(p)[1]);
    const oneRowH = maxH * puzzleLayout.cellMm + PAGE.caption;
    const availAfterRules = PAGE.h - PAGE.head - bannerH;
    if (availAfterRules < oneRowH) {
      rulesPage = true;
    } else {
      page1Layout = layoutFor(selected, puzzleMm, false, bannerH);
    }
  }
  const keyLayout = keyIds.length ? layoutFor(keyIds.map((id) => puzzles[id - 1]), answerMm, true) : null;
  const rulesPages = rulesPage ? 1 : 0;
  const puzzlePages = !ids.length
    ? 0
    : rulesPage
      ? Math.ceil(ids.length / puzzleLayout.perPage)
      : ids.length <= page1Layout.perPage
        ? 1
        : 1 + Math.ceil((ids.length - page1Layout.perPage) / puzzleLayout.perPage);
  return {
    page1Layout,
    puzzleLayout,
    keyLayout,
    rulesPage,
    rulesPages,
    perPage: puzzleLayout.perPage,
    keyPerPage: keyLayout?.perPage ?? 0,
    puzzlePages,
    keyPages: keyLayout ? Math.ceil(keyIds.length / keyLayout.perPage) : 0,
  };
}

/** Build concise core rule goal + inline B&W symbol legend for only the clue types present in `puzzles`. */
export function printRulesModel(puzzles) {
  let hasWhite = false, hasBlack = false, hasGray = false;
  let hasSlither = false, hasMidloop = false, hasCastle = false, hasCastleArrow = false;
  let hasCastleW = false, hasCastleB = false, hasCastleG = false;
  let hasCorral = false, hasCorralIn = false, hasCorralOut = false, hasCorralGray = false;
  let hasInoutI = false, hasInoutO = false, hasMyopia = false;
  let hasGeradeweg = false, hasShingoki = false, hasBalance = false, hasWaterwalk = false;
  let hasFull = false, hasGivensOn = false, hasGivensOff = false, hasPlainVoids = false;

  for (const p of puzzles) {
    if (!p) continue;
    if (p.clues) {
      for (const c of p.clues) {
        if (c.t === 'W') hasWhite = true;
        else if (c.t === 'B') hasBlack = true;
        else if (c.t === 'G') hasGray = true;
      }
    }
    if (p.slither?.length) hasSlither = true;
    if (p.midloop?.length) hasMidloop = true;
    if (p.castle?.length) {
      hasCastle = true;
      for (const cw of p.castle) {
        if (cw.wall === 'W') hasCastleW = true;
        else if (cw.wall === 'B') hasCastleB = true;
        else if (cw.wall === 'G') hasCastleG = true;
        if (cw.dir) hasCastleArrow = true;
      }
    }
    if (p.corral?.length) {
      hasCorral = true;
      for (const kr of p.corral) {
        if (!kr.side || kr.side === 'I') hasCorralIn = true;
        else if (kr.side === 'O') hasCorralOut = true;
        else if (kr.side === 'G') hasCorralGray = true;
      }
    }
    if (p.inout?.length) {
      for (const io of p.inout) {
        if (io.side === 'I') hasInoutI = true;
        else if (io.side === 'O') hasInoutO = true;
      }
    }
    if (p.myopia?.length) hasMyopia = true;
    if (p.geradeweg?.length) hasGeradeweg = true;
    if (p.shingoki?.length) hasShingoki = true;
    if (p.balance?.length) hasBalance = true;
    if (p.waterwalk?.some((w) => w.n > 0)) hasWaterwalk = true;
    if (p.fullBoard) hasFull = true;
    if (p.givens?.length) {
      for (const g of p.givens) {
        if (g.v === 1) hasGivensOn = true;
        else hasGivensOff = true;
      }
    }
    if (hasPlainVoidsOf(p)) hasPlainVoids = true;
  }

  const icon = (body) => `<svg class="print-rule-icon" viewBox="0 0 16 16" aria-hidden="true">${body}</svg>`;
  const items = [];
  if (hasWhite) items.push({ id: 'white', cardId: 'help-card-white', icon: icon('<circle cx="8" cy="8" r="5.5" fill="#fff" stroke="#111" stroke-width="1.6"/>'), text: 'Go straight; turn before or after' });
  if (hasBlack) items.push({ id: 'black', cardId: 'help-card-black', icon: icon('<circle cx="8" cy="8" r="5.5" fill="#111"/>'), text: 'Turn 90°; go straight both ways' });
  if (hasGray) items.push({ id: 'gray', cardId: 'help-card-gray', icon: icon('<circle cx="8" cy="8" r="5.5" fill="#999" stroke="#111" stroke-width="1.2"/>'), text: 'Acts as white or black' });
  if (hasSlither) items.push({ id: 'slither', cardId: 'help-card-slither', icon: icon('<rect x="2" y="2" width="12" height="12" fill="#fff" stroke="#8c8c8c" stroke-width="1"/><text x="8" y="8.4" font-size="9.5" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">2</text>'), text: 'Loop edges on this square' });
  if (hasMidloop) items.push({ id: 'midloop', cardId: 'help-card-midloop', icon: icon('<circle cx="8" cy="8" r="3.4" fill="#fff" stroke="#111" stroke-width="1.8"/>'), text: 'Midpoint of a straight loop segment' });
  if (hasCastle) {
    const parts = [];
    if (hasCastleW) parts.push('white = Inside');
    if (hasCastleB) parts.push('black = Outside');
    if (hasCastleG) parts.push('gray = either');
    const arrowTxt = hasCastleArrow ? '; arrow counts loop segments in that direction' : '';
    items.push({ id: 'castle', cardId: 'help-card-castle', icon: icon('<rect x="1.5" y="1.5" width="13" height="13" rx="2" fill="#111"/><text x="8" y="8.3" font-size="7.5" font-weight="700" fill="#fff" text-anchor="middle" dominant-baseline="central">2→</text>'), text: `Blocked wall (${parts.join(', ')}${arrowTxt})` });
  }
  if (hasCorral) {
    const sideParts = [];
    const figIds = [];
    if (hasCorralIn) { sideParts.push('white = Inside'); figIds.push('help-corral-fig-in', 'help-corral-fig-bad'); }
    if (hasCorralOut) { sideParts.push('dark = Outside'); figIds.push('help-corral-fig-out'); }
    if (hasCorralGray) { sideParts.push('gray = either'); figIds.push('help-corral-fig-gray'); }
    const cardTitle = (hasCorralOut || hasCorralGray)
      ? (hasCorralIn ? 'Corral (Inside & Outside)' : hasCorralOut && !hasCorralGray ? 'Outside Corral' : 'Corral (Gray)')
      : 'Corral';
    const corralText = !hasCorralOut && !hasCorralGray
      ? 'Inside the loop; counts visible inside squares orthogonally (including itself)'
      : `${sideParts.join(', ')}; counts visible same-side squares orthogonally (including itself)`;
    items.push({ id: 'corral', cardId: 'help-card-corral', cardTitle, figIds, icon: icon('<circle cx="8" cy="8" r="6" fill="#fff" stroke="#111" stroke-width="1.2"/><text x="8" y="8.4" font-size="8.5" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">5</text>'), text: corralText });
  }
  if (hasInoutI || hasInoutO) {
    const allSheepWolves = puzzles.every((p) => !p.inout?.length || isSheepWolvesMode(p));
    if (allSheepWolves) {
      const swTxt = hasInoutI && hasInoutO ? 'Sheep = Inside, Wolf = Outside' : hasInoutI ? 'Sheep = Inside' : 'Wolf = Outside';
      const swIcon = renderSheepWolfSvg(hasInoutI ? 'I' : 'O', { cx: 8, cy: 8, scale: 0.56, styleMode: 'print', ink: '#111' });
      items.push({ id: 'inout', cardId: 'help-card-sheep', icon: icon(swIcon), text: swTxt });
    } else {
      const ioTxt = hasInoutI && hasInoutO ? 'IN = Inside, OUT = Outside' : hasInoutI ? 'IN = Inside' : 'OUT = Outside';
      items.push({ id: 'inout', cardId: 'help-card-inout', icon: icon('<rect x="2" y="2" width="12" height="12" fill="#e5e5e5" stroke="#8c8c8c" stroke-width="1"/><text x="8" y="8.4" font-size="5.5" font-weight="700" fill="#111" text-anchor="middle" dominant-baseline="central">IN</text>'), text: ioTxt });
    }
  }
  if (hasMyopia) items.push({ id: 'myopia', cardId: 'help-card-myopia', icon: icon('<circle cx="8" cy="8" r="1.4" fill="#111"/><path d="M8 7V2.5M6.3 4.3L8 2.5L9.7 4.3M9 8H13.5M11.7 6.3L13.5 8L11.7 9.7" fill="none" stroke="#111" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>'), text: 'Points in all nearest loop direction(s)' });
  for (const v of VARIANTS_CANONICAL) {
    if (!v.printLegend) continue;
    const item = v.printLegend(puzzles, icon);
    if (Array.isArray(item)) items.push(...item);
    else if (item) items.push(item);
  }
  if (hasFull) {
    const fullTitle = hasGivensOn && hasGivensOff ? 'Simple Loop (Given lines & walls)'
      : hasGivensOn ? 'Simple Loop (Given lines)'
        : hasGivensOff ? 'Simple Loop (Given walls)'
          : 'Simple Loop';
    items.push({ id: 'full', cardId: 'help-card-full', cardTitle: fullTitle, showGiven: hasGivensOn, showWall: hasGivensOff, icon: icon('<circle cx="8" cy="8" r="2.2" fill="#555"/>'), text: 'Loop must visit every dot' });
  }
  if (hasGivensOn && !hasFull) items.push({ id: 'givenOn', icon: icon('<line x1="2" y1="8" x2="14" y2="8" stroke="#111" stroke-width="2.4" stroke-linecap="round"/>'), text: 'Pre-drawn loop edge' });
  if (hasGivensOff && !hasFull) items.push({ id: 'givenOff', icon: icon('<line x1="5" y1="5" x2="11" y2="11" stroke="#555" stroke-width="1.6"/><line x1="11" y1="5" x2="5" y2="11" stroke="#555" stroke-width="1.6"/>'), text: 'Forbidden edge' });
  if (hasPlainVoids) items.push({ id: 'void', cardId: 'help-card-voids', icon: icon('<rect x="2" y="2" width="12" height="12" fill="#e2e2e2" stroke="#777" stroke-width="1.2"/>'), text: 'Void (no edges)' });

  const clauses = [];
  const visitTargets = [];
  if (hasWhite || hasBlack || hasGray) visitTargets.push('circle');
  if (hasFull) visitTargets.push('dot');
  if (hasGeradeweg) visitTargets.push('Geradeweg square');
  if (hasShingoki) visitTargets.push('Shingoki diamond');
  if (hasBalance) visitTargets.push('Balance Loop hexagon');
  if (hasWaterwalk) visitTargets.push('numbered Water Walk circle');
  if (visitTargets.length === 1) {
    clauses.push(`visiting every ${visitTargets[0]}`);
  } else if (visitTargets.length === 2) {
    clauses.push(`visiting every ${visitTargets[0]} and ${visitTargets[1]}`);
  } else if (visitTargets.length > 2) {
    clauses.push(`visiting every ${visitTargets.slice(0, -1).join(', ')}, and ${visitTargets[visitTargets.length - 1]}`);
  }
  if (hasMidloop) clauses.push('centered on every Mid-loop dot');
  const tail = clauses.length === 1
    ? ` ${clauses[0]}`
    : clauses.length === 2
      ? `, ${clauses[0]} and ${clauses[1]}`
      : clauses.length > 2
        ? `, ${clauses.slice(0, -1).join(', ')}, and ${clauses[clauses.length - 1]}`
        : '';
  const goal = `Draw one single closed loop along the grid lines${tail}, with no crossings or branches.`;
  return { goal, items };
}

export function printRulesHtml(puzzles) {
  const { goal, items } = printRulesModel(puzzles);
  const legend = items.map((it) => `<span class="print-rule-item">${it.icon}<span>${it.text}</span></span>`).join('');
  return `<div class="print-rules"><div class="print-rules-goal">${goal}</div>${legend ? `<div class="print-rules-legend">${legend}</div>` : ''}</div>`;
}

function buildPrintRulesEl(puzzles, { fullPage = false } = {}) {
  const { goal, items } = printRulesModel(puzzles);
  const cardCount = items.filter((it) => it.cardId).length;
  const cls = fullPage
    ? (cardCount > 9 ? 'print-rules print-rules--fullpage print-rules--dense' : 'print-rules print-rules--fullpage')
    : 'print-rules';
  const wrap = div(cls);
  div('print-rules-goal', wrap, goal);
  const cardsEl = div('print-rules-cards');
  const chipsEl = div('print-rules-legend');

  for (const it of items) {
    const srcCard = it.cardId ? document.getElementById(it.cardId) : null;
    if (!srcCard) {
      const chip = document.createElement('span');
      chip.className = 'print-rule-item';
      chip.innerHTML = `${it.icon}<span>${it.text}</span>`;
      chipsEl.appendChild(chip);
      continue;
    }
    const card = div('print-rule-card', cardsEl);
    const title = it.cardTitle ?? srcCard.querySelector('.help-rule-title')?.textContent?.trim();
    if (title) div('print-rule-card-title', card, title);
    if (it.text) div('print-rule-card-desc', card, it.text);
    const diags = div('print-rule-card-diags', card);
    const srcFigs = it.figIds
      ? it.figIds.map((fid) => document.getElementById(fid)).filter(Boolean)
      : [...srcCard.querySelectorAll('.help-fig')];
    for (const srcFig of srcFigs) {
      const fig = srcFig.cloneNode(true);
      fig.removeAttribute('id');
      fig.removeAttribute('hidden');
      if (it.id === 'full') {
        const svg = fig.querySelector('svg');
        svg?.querySelector('.hr-given')?.toggleAttribute('hidden', !it.showGiven);
        svg?.querySelector('.hr-wall')?.toggleAttribute('hidden', !it.showWall);
      }
      fig.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
      diags.appendChild(fig);
    }
  }
  if (cardsEl.childElementCount) {
    cardsEl.style.setProperty('--rule-cols', String(Math.min(3, cardsEl.childElementCount)));
    wrap.appendChild(cardsEl);
  }
  if (chipsEl.childElementCount) wrap.appendChild(chipsEl);
  return wrap;
}

/** Fixed black-and-white single-loop board SVG (intersection-grid, 1 unit per step). Optional `sol` draws the loop. */
export function boardSvg(P, sol = null) {
  const { rows, cols } = P;
  const pad = P.hasRegions ? Math.max(SVG_PAD, 0.58) : SVG_PAD;
  const w = cols - 1, h = rows - 1;
  let g = `<rect x="${-pad}" y="${-pad}" width="${w + 2 * pad}" height="${h + 2 * pad}" fill="#fff"/>`;
  const hasPlainVoids = hasPlainVoidsOf(P);
  if (P.hasVoids || P.hasBlockSlither) {
    if (hasPlainVoids) {
      const outline = tilesOutlinePath(rows, cols, (r, c) => !isPlainVoidCell(P, r * cols + c), -0.5, -0.5, 1, 1, 0.14);
      g += `<path class="shape-outline" fill="#fff" fill-rule="evenodd" stroke="#999" stroke-width="0.04" d="${outline}"/>`;
      const interiorVoid = interiorPlainVoids(P);
      const holePath = tilesOutlinePath(rows, cols, (r, c) => interiorVoid[r * cols + c], -0.5, -0.5, 1, 1, 0.14);
      if (holePath) g += `<path class="void-hole-print" fill="#e2e2e2" stroke="#777" stroke-width="0.04" d="${holePath}"/>`;
    }
    for (let x = 0; x < P.numEdges; x++) {
      if (P.edgeA[x] < 0 || (P.deadEdge && P.deadEdge[x])) continue;
      const a = P.edgeA[x], b = P.edgeB[x];
      g += `<line x1="${a % cols}" y1="${(a / cols) | 0}" x2="${b % cols}" y2="${(b / cols) | 0}" ${GRID_ATTRS}/>`;
    }
  } else {
    for (let c = 0; c < cols; c++) g += `<line x1="${c}" y1="0" x2="${c}" y2="${h}" ${GRID_ATTRS}/>`;
    for (let r = 0; r < rows; r++) g += `<line x1="0" y1="${r}" x2="${w}" y2="${r}" ${GRID_ATTRS}/>`;
  }
  if (P.hasRegions) {
    const rb = regionBordersPath(P, -0.5, -0.5, 1, 1);
    if (rb) g += `<path class="region-borders-print" d="${rb}" fill="none" stroke="${INK}" stroke-width="0.085" stroke-linecap="square" stroke-linejoin="miter"/>`;
  }

  if (P.fullBoard) {
    const vertexVariants = VARIANTS_CANONICAL.filter((v) => v.hasVertexClueAt && v.active(P));
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if ((P.hasVoids && P.isVoid[idx]) || P.clue[idx]) continue;
      if (vertexVariants.some((v) => v.hasVertexClueAt(P, idx))) continue;
      g += `<circle class="full-dot" cx="${c}" cy="${r}" r="0.065" fill="#555"/>`;
    }
  }
  // Face-layer variant clues (Slitherlink, Corral) below drawn solution loop
  for (const v of VARIANTS_CANONICAL) {
    if (v.active(P) && v.renderLayer === 'face' && v.renderPrint) {
      g += v.renderPrint(P, { INK });
    }
  }
  if (sol) {
    for (let x = 0; x < P.numEdges; x++) {
      if (sol.e[x] !== E_ON) continue;
      const a = x >> 1, b = (x & 1) ? a + cols : a + 1;
      g += `<line class="loop" x1="${a % cols}" y1="${(a / cols) | 0}" x2="${b % cols}" y2="${(b / cols) | 0}" stroke="${INK}" stroke-width="0.14" stroke-linecap="round"/>`;
    }
  }
  if (P.hasGivens) {
    for (const gv of P.givens) {
      const x1 = gv.c, y1 = gv.r, x2 = gv.dir === 'H' ? gv.c + 1 : gv.c, y2 = gv.dir === 'V' ? gv.r + 1 : gv.r;
      if (gv.v === 1) {
        if (!sol) g += `<line class="given-line" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${INK}" stroke-width="0.16" stroke-linecap="round"/>`;
      } else {
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, d = 0.11;
        const p = `M${mx - d} ${my - d}L${mx + d} ${my + d}M${mx - d} ${my + d}L${mx + d} ${my - d}`;
        g += `<path class="given-wall-halo" d="${p}" stroke="#fff" stroke-width="0.12" stroke-linecap="round" fill="none"/>`;
        g += `<path class="given-wall" d="${p}" stroke="${INK}" stroke-width="0.065" stroke-linecap="round" fill="none"/>`;
      }
    }
  }
  // Circles on intersections (drawn above loop line so white/gray circles stay unobstructed)
  for (const cl of P.clues) {
    if (cl.t === 'W') {
      g += `<circle class="white-fill" cx="${cl.c}" cy="${cl.r}" r="0.21" fill="#fff"/>`;
      g += `<circle class="white-circle" cx="${cl.c}" cy="${cl.r}" r="0.21" fill="none" stroke="${INK}" stroke-width="0.065"/>`;
    } else if (cl.t === 'G') {
      g += `<circle class="gray-fill" cx="${cl.c}" cy="${cl.r}" r="0.215" fill="#b4b4b4"/>`;
      g += `<circle class="gray-circle" cx="${cl.c}" cy="${cl.r}" r="0.215" fill="none" stroke="#444" stroke-width="0.06"/>`;
    } else {
      g += `<circle class="black-circle" cx="${cl.c}" cy="${cl.r}" r="0.225" fill="${INK}"/>`;
    }
  }
  // Overlay-layer variant clues (Mid-loop, Castle Wall) above loop line & Masyu circles
  for (const v of VARIANTS_CANONICAL) {
    if (v.active(P) && v.renderLayer === 'overlay' && v.renderPrint) {
      g += v.renderPrint(P, { INK });
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" class="print-board" viewBox="${-pad} ${-pad} ${w + 2 * pad} ${h + 2 * pad}">${g}</svg>`;
}

const div = (cls, parent, text) => {
  const el = document.createElement('div');
  el.className = cls;
  if (text !== undefined) el.textContent = text;
  parent?.appendChild(el);
  return el;
};

export function buildPrintRoot({ book, puzzles, ids, size = 'comfortable', includeKey, includeRules = false, solutionOf }) {
  let root = document.getElementById('print-root');
  if (!root) { root = document.createElement('div'); root.id = 'print-root'; document.body.appendChild(root); }
  root.textContent = '';

  const link = (text, cls) => { const a = document.createElement('a'); a.href = SITE_URL; a.textContent = text; a.className = cls; return a; };
  const selectedPuzzles = ids.map((id) => puzzles[id - 1]);
  const makePage = (heading, extraCls = '') => {
    const page = div(extraCls ? `print-page ${extraCls}` : 'print-page', root);
    const head = div('print-head', page);
    div('print-brand', head).append(link('Loops', 'print-name'));
    head.append(link(SITE_TEXT, 'print-url'));
    div('print-book', head, `${book.title}${heading ? ` · ${heading}` : ''}`);
    return page;
  };
  const addPages = (list, layout, withSolution, heading, firstLayout = layout, inlineRulesEl = null) => {
    for (let i = 0, pageIdx = 0; i < list.length; pageIdx++) {
      const curLayout = pageIdx === 0 ? firstLayout : layout;
      const k = curLayout.perPage;
      const page = makePage(heading);
      if (!withSolution && pageIdx === 0 && inlineRulesEl) {
        page.appendChild(inlineRulesEl);
      }
      const slice = list.slice(i, i + k);
      i += k;
      const grid = div('print-grid', page);
      grid.style.setProperty('--cols', Math.min(curLayout.cols, slice.length));
      for (const id of slice) {
        const P = puzzles[id - 1];
        const fig = div('print-item', grid);
        div('print-caption', fig, `#${id}${!withSolution && P.tier ? ` · ${P.tier}` : ''}`);
        fig.insertAdjacentHTML('beforeend', boardSvg(P, withSolution ? solutions.get(id) : null));
        const [uw, uh] = boardUnits(P);
        const svgEl = fig.lastElementChild;
        svgEl.style.width = `${uw * curLayout.cellMm}mm`;
        svgEl.style.height = `${uh * curLayout.cellMm}mm`;
      }
    }
  };

  const solutions = new Map();
  const keyIds = [];
  if (includeKey) {
    for (const id of ids) {
      const sol = solutionOf(puzzles[id - 1]);
      if (sol) { solutions.set(id, sol); keyIds.push(id); }
    }
  }
  const plan = planPrint({ puzzles, ids, keyIds, size, includeRules });
  const rulesBannerEl = includeRules ? buildPrintRulesEl(selectedPuzzles, { fullPage: plan.rulesPage }) : null;
  if (plan.rulesPage && rulesBannerEl) {
    const rulesPg = makePage('Rules', 'print-page-rules');
    rulesPg.appendChild(rulesBannerEl);
  }
  addPages(ids, plan.puzzleLayout, false, null, plan.page1Layout, plan.rulesPage ? null : rulesBannerEl);
  if (keyIds.length) addPages(keyIds, plan.keyLayout, true, 'Answers');
  return root;
}
