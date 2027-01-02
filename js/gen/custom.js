// Composable custom puzzle generator for the interactive Puzzle Builder GUI.
// Pure ES module (browser Web Worker & Node compatible, zero Node imports).
import {
  compile, solve, isSolved,
  E_ON,
} from '../logic.js';
import { TIERS, rate } from '../rating.js';
import {
  makeRng, shuffle, randomLoop, tightLoop, randomSymmetricLoop, randomShapedLoop,
  sampleSymmetricFullLoop, swissCheeseVoids,
  BEGINNER_UPTO, MEDIUM_UPTO,
  allowedClues, allowedSlither, allowedMidloop,
  clueOrbitKeys, faceOrbitKeys, symEdgeMapFor,
  checkHybridNecessity, checkFullPoolSolvable,
  pruneRulePass, pruneExactWithRollback, verifyUniqueSolution,
  attachPuzzleMeta, orderUnitsByMix,
} from './core.js';
import { extractCastleTilesFromLoop, sampleCastleHybridTiles, hasInvalidCastleTile } from './castlewall.js';
import { allowedCorral } from './corral.js';
import { allowedMyopia } from './myopia.js';
import { allowedGeradeweg } from './geradeweg.js';
import { allowedShingoki } from './shingoki.js';
import { allowedBalance } from './balance.js';
import { allowedSwitchback } from './switchback.js';
import { allowedInnieOutie } from './innieoutie.js';
import { extractTurncoatSegments } from './turncoat.js';
import { allowedCorridorElbow } from './corridorelbow.js';
import { allVslitherClues } from './vslither.js';
import { generatePuzzle } from '../generator.js';
import { facesFromSolvedLoop } from '../marks.js';

export const BUILDER_DEFAULTS = {
  rows: 8,
  cols: 8,
  targetTier: 'Medium', // 'Any' | 'Beginner' | 'Medium' | 'Hard' | 'Expert'
  masyu: 'wb',          // 'none' | 'wb' | 'gray' | 'allgray' | 'white' | 'black'
  geradeweg: false,
  shingoki: 'none',     // 'none' | 'wb' | 'gray' | 'allgray' | 'white' | 'black'
  balance: 'none',      // 'none' | 'wb' | 'unnumbered' | 'white' | 'black'
  switchback: false,
  innieoutie: false,
  turncoat: false,
  circleMix: 0.5,       // Black/Dark fraction (0.15..0.85) when any W/B vertex genre is in 'wb' mode
  midloop: 'none',      // 'none' | 'both' | 'even' | 'odd'
  slither: 'none',      // 'none' | 'standard' | 'all3' | 'odd' | 'no3'
  vslither: false,
  corridorelbow: false,
  corral: 'none',       // 'none' | 'in' | 'out' | 'inout' | 'inout-gray' | 'gray'
  castle: 'none',       // 'none' | 'mixed' | 'gray' | 'white' | 'black'
  uchisoto: false,
  myopia: 'none',       // 'none' | 'standard' | 'ties'
  fullBoard: false,
  givens: 'none',       // 'none' | 'both' | 'segments' | 'crosses'
  symmetry: 'none',     // 'none' | 'any' | 'rot180' | 'mirror' | 'transpose'
  swiss: false,
  weights: {},          // { [elemKey]: 1..5 }
  budgetMs: 12000,
};

export const ELEMENT_LABELS = {
  masyu: 'Masyu',
  geradeweg: 'Geradeweg',
  shingoki: 'Shingoki',
  balance: 'Balance Loop',
  switchback: 'Switchback',
  innieoutie: 'Cape & Cove',
  turncoat: 'Turncoat',
  midloop: 'Mid-loop',
  slither: 'Slitherlink',
  vslither: 'Vertex Slitherlink',
  corridorelbow: 'Corridor & Elbow',
  corral: 'Corral',
  castle: 'Castle Wall',
  uchisoto: 'Sheep & Wolves',
  myopia: 'Myopia',
  givens: 'Pre-filled marks',
};

const VALID_MASYU_SUBS = ['none', 'wb', 'gray', 'allgray', 'white', 'black'];
const VALID_SHINGOKI_SUBS = ['none', 'wb', 'gray', 'allgray', 'white', 'black'];
const VALID_BALANCE_SUBS = ['none', 'wb', 'unnumbered', 'white', 'black'];
const VALID_MIDLOOP_SUBS = ['none', 'both', 'even', 'odd'];
const VALID_SLITHER_SUBS = ['none', 'standard', 'all3', 'odd', 'no3'];
const VALID_CORRAL_SUBS = ['none', 'in', 'out', 'inout', 'inout-gray', 'gray'];

export const MAX_BUILDER_DIM = 20;

/** Size-tier complexity limits: `{ isLarge, isHuge, maxTier }`. */
export function sizeCapsFor(rows, cols) {
  const isHuge = rows > 16 || cols > 16 || rows * cols > 256;
  const isLarge = isHuge || rows > 12 || cols > 12 || rows * cols > 144;
  return {
    isLarge,
    isHuge,
    maxTier: isHuge ? 'Medium' : isLarge ? 'Hard' : 'Expert',
  };
}

/** Normalize & enforce structural compatibility on a builder recipe. */
export function normalizeRecipe(raw = {}) {
  const r = { ...BUILDER_DEFAULTS, ...raw };
  // Backward compatibility with legacy `{ circle, circleSub }` recipes
  if (raw.circle !== undefined && raw.masyu === undefined && raw.geradeweg === undefined && raw.shingoki === undefined && raw.balance === undefined) {
    r.masyu = 'none';
    r.geradeweg = false;
    r.shingoki = 'none';
    r.balance = 'none';
    if (raw.circle === 'masyu') r.masyu = VALID_MASYU_SUBS.includes(raw.circleSub) && raw.circleSub !== 'none' ? raw.circleSub : 'wb';
    else if (raw.circle === 'geradeweg') r.geradeweg = true;
    else if (raw.circle === 'shingoki') r.shingoki = VALID_SHINGOKI_SUBS.includes(raw.circleSub) && raw.circleSub !== 'none' ? raw.circleSub : 'wb';
    else if (raw.circle === 'balance') r.balance = VALID_BALANCE_SUBS.includes(raw.circleSub) && raw.circleSub !== 'none' ? raw.circleSub : 'wb';
  }
  delete r.circle;
  delete r.circleSub;
  delete r.regions;
  r.rows = Math.max(5, Math.min(MAX_BUILDER_DIM, Math.trunc(Number(r.rows) || 8)));
  r.cols = Math.max(5, Math.min(MAX_BUILDER_DIM, Math.trunc(Number(r.cols) || 8)));
  if (!['Any', 'Beginner', 'Medium', 'Hard', 'Expert'].includes(r.targetTier)) r.targetTier = 'Medium';
  if (!VALID_MASYU_SUBS.includes(r.masyu)) r.masyu = 'none';
  r.geradeweg = Boolean(r.geradeweg);
  if (!VALID_SHINGOKI_SUBS.includes(r.shingoki)) r.shingoki = 'none';
  if (!VALID_BALANCE_SUBS.includes(r.balance)) r.balance = 'none';
  r.switchback = Boolean(r.switchback);
  r.innieoutie = Boolean(r.innieoutie);
  r.turncoat = Boolean(r.turncoat);
  const mixN = Number(r.circleMix);
  r.circleMix = Number.isFinite(mixN) ? Math.max(0.15, Math.min(0.85, mixN)) : 0.5;
  if (r.midloop === true) r.midloop = 'both';
  else if (r.midloop === false || !VALID_MIDLOOP_SUBS.includes(r.midloop)) r.midloop = 'none';
  if (r.slither === true) r.slither = 'standard';
  else if (r.slither === false || !VALID_SLITHER_SUBS.includes(r.slither)) r.slither = 'none';
  r.vslither = Boolean(r.vslither);
  r.corridorelbow = Boolean(r.corridorelbow);
  if (!VALID_CORRAL_SUBS.includes(r.corral)) r.corral = 'none';
  if (!['none', 'mixed', 'gray', 'white', 'black'].includes(r.castle)) r.castle = 'none';
  r.uchisoto = Boolean(r.uchisoto);
  if (!['none', 'standard', 'ties'].includes(r.myopia)) r.myopia = 'none';
  if (!['none', 'both', 'segments', 'crosses'].includes(r.givens)) r.givens = 'none';
  if (!['none', 'any', 'rot180', 'mirror', 'transpose'].includes(r.symmetry)) r.symmetry = 'none';
  r.fullBoard = Boolean(r.fullBoard);
  r.swiss = Boolean(r.swiss);
  r.budgetMs = Math.max(2000, Math.min(30000, Math.trunc(Number(r.budgetMs) || BUILDER_DEFAULTS.budgetMs)));
  r.weights = (raw.weights && typeof raw.weights === 'object') ? { ...raw.weights } : {};

  // Structural compatibility constraints
  const caps = sizeCapsFor(r.rows, r.cols);
  if (caps.isLarge) {
    r.fullBoard = false;
    if (r.targetTier !== 'Any' && TIERS.indexOf(r.targetTier) > TIERS.indexOf(caps.maxTier)) {
      r.targetTier = caps.maxTier;
    }
  }
  if (r.castle !== 'none') {
    r.swiss = false;
  }
  if (r.symmetry === 'transpose' && r.rows !== r.cols) {
    r.symmetry = 'rot180';
  }
  return r;
}

/** Ordered list of active element keys in a normalized recipe. */
export function activeElementsOf(recipe) {
  const out = [];
  if (recipe.masyu !== 'none') out.push('masyu');
  if (recipe.geradeweg) out.push('geradeweg');
  if (recipe.shingoki !== 'none') out.push('shingoki');
  if (recipe.balance !== 'none') out.push('balance');
  if (recipe.switchback) out.push('switchback');
  if (recipe.innieoutie) out.push('innieoutie');
  if (recipe.turncoat) out.push('turncoat');
  if (recipe.midloop !== 'none') out.push('midloop');
  if (recipe.slither !== 'none') out.push('slither');
  if (recipe.vslither) out.push('vslither');
  if (recipe.corridorelbow) out.push('corridorelbow');
  if (recipe.corral !== 'none') out.push('corral');
  if (recipe.castle !== 'none') out.push('castle');
  if (recipe.uchisoto) out.push('uchisoto');
  if (recipe.myopia !== 'none') out.push('myopia');
  if (recipe.givens !== 'none') out.push('givens');
  return out;
}

/** Validate a recipe before running; returns null if valid, or a short user-facing error string. */
export function validateRecipe(rawRecipe) {
  const recipe = normalizeRecipe(rawRecipe);
  const active = activeElementsOf(recipe);
  if (!active.length) return 'Pick at least one puzzle element (or Pre-filled marks).';
  if (recipe.vslither && recipe.fullBoard) {
    return 'Vertex Slitherlink cannot be combined with Visit every dot (full board), because every square would trivially be 4.';
  }
  if (active.length === 1 && active[0] === 'givens' && recipe.givens === 'crosses' && !recipe.fullBoard) {
    return '×-only marks need Visit every dot (full board) or another puzzle element.';
  }
  if (recipe.fullBoard && (recipe.rows * recipe.cols) % 2 === 1 && !recipe.swiss && recipe.castle === 'none') {
    return 'Visit-every-dot (full board) loops require an even number of dots — change rows or cols so rows × cols is even.';
  }
  return null;
}

/** Human-readable summary of a recipe for puzzle titles / headers. */
export function describeRecipe(rawRecipe) {
  const recipe = normalizeRecipe(rawRecipe);
  const parts = [];
  const subMap = {
    wb: '', gray: ' (w/ Gray)', allgray: ' (All Gray)', white: ' (All White)',
    black: ' (All Dark)', unnumbered: ' (Unnumbered)',
  };
  if (recipe.masyu !== 'none') {
    const mSub = recipe.masyu === 'black' ? ' (All Black)' : (subMap[recipe.masyu] || '');
    parts.push(`Masyu${mSub}`);
  }
  if (recipe.geradeweg) parts.push('Geradeweg');
  if (recipe.shingoki !== 'none') parts.push(`Shingoki${subMap[recipe.shingoki] || ''}`);
  if (recipe.balance !== 'none') parts.push(`Balance Loop${subMap[recipe.balance] || ''}`);
  if (recipe.switchback) parts.push('Switchback');
  if (recipe.innieoutie) parts.push('Cape & Cove');
  if (recipe.turncoat) parts.push('Turncoat');
  if (recipe.midloop !== 'none') {
    const ms = { both: '', even: ' (All Even)', odd: ' (All Odd)' }[recipe.midloop] || '';
    parts.push(`Mid-loop${ms}`);
  }
  if (recipe.slither !== 'none') {
    const ss = { standard: '', all3: ' (All 3s)', odd: ' (Odd 1/3)', no3: ' (No 3s)' }[recipe.slither] || '';
    parts.push(`Slitherlink${ss}`);
  }
  if (recipe.vslither) parts.push('Vertex Slitherlink');
  if (recipe.corridorelbow) parts.push('Corridor & Elbow');
  if (recipe.corral !== 'none') {
    const cs = { in: '', out: ' (Outside)', inout: ' (In & Out)', 'inout-gray': ' (Gray Mixed)', gray: ' (All Gray)' }[recipe.corral] || '';
    parts.push(`Corral${cs}`);
  }
  if (recipe.castle !== 'none') {
    const cs = { mixed: '', gray: ' (All Gray)', white: ' (All White)', black: ' (All Black)' }[recipe.castle] || '';
    parts.push(`Castle Wall${cs}`);
  }
  if (recipe.uchisoto) {
    const pureUchisoto = recipe.fullBoard && activeElementsOf(recipe).length === 1;
    parts.push(pureUchisoto ? 'Uchisoto' : 'Sheep & Wolves');
  }
  if (recipe.myopia !== 'none') parts.push(recipe.myopia === 'ties' ? 'Myopia (Ties)' : 'Myopia');
  if (recipe.givens !== 'none') {
    const gs = { both: 'Segments & ×', segments: 'Segments', crosses: '× marks' }[recipe.givens];
    parts.push(gs);
  }
  const mods = [];
  if (recipe.fullBoard) mods.push('Full board');
  if (recipe.symmetry !== 'none') {
    const symLbl = { any: 'Symmetric', rot180: '180° sym', mirror: 'Mirror sym', transpose: 'Diagonal sym' }[recipe.symmetry] || recipe.symmetry;
    mods.push(symLbl);
  }
  if (recipe.swiss) mods.push('Swiss');
  return `${recipe.cols}×${recipe.rows} · ${parts.join(' + ')}${mods.length ? ` · ${mods.join(', ')}` : ''}`;
}

/** Pick an explicit concrete symmetry layout for one attempt when `symmetry === 'any'`. */
function pickSymLayout(recipe, rand) {
  if (recipe.symmetry === 'none') return 'none';
  if (recipe.symmetry !== 'any') return recipe.symmetry;
  const opts = recipe.rows === recipe.cols ? ['rot180', 'mirror', 'transpose'] : ['rot180', 'mirror'];
  return opts[(rand() * opts.length) | 0];
}

/**
 * If a recipe maps 1-to-1 to a specialized built-in generator style, return `{ style, targetMix, layout }`.
 * Specialized generators have extra genre tuning (ray balance, turn distributions, etc.).
 */
function matchBuiltinStyle(recipe, symLayout) {
  const active = activeElementsOf(recipe);
  const hasMix = recipe.masyu === 'wb' || recipe.shingoki === 'wb' || recipe.balance === 'wb';
  const wantMix = hasMix && Math.abs(recipe.circleMix - 0.5) > 0.02
    ? { B: recipe.circleMix, W: 1 - recipe.circleMix }
    : null;

  // Single-element recipes
  if (active.length === 1) {
    const el = active[0];
    if (el === 'masyu') {
      if (recipe.fullBoard) {
        if (recipe.swiss || symLayout !== 'none' || wantMix) return null;
        if (recipe.masyu === 'wb') return { style: 'full-masyu', layout: 'none', targetMix: null };
        if (recipe.masyu === 'allgray') return { style: 'full-gray', layout: 'none', targetMix: null };
        return null;
      }
      if (recipe.swiss && recipe.masyu === 'wb' && symLayout === 'none' && !wantMix) {
        return { style: 'swiss-cheese', layout: 'none', targetMix: null };
      }
      if (recipe.swiss) return null;
      const map = { wb: 'balanced', gray: 'gray-mixed', allgray: 'gray-all', white: 'white', black: 'black' };
      return { style: map[recipe.masyu], layout: symLayout, targetMix: wantMix };
    }
    if (el === 'geradeweg' && !recipe.fullBoard && !recipe.swiss && symLayout === 'none') {
      return { style: 'geradeweg', layout: 'none', targetMix: null };
    }
    if (el === 'shingoki' && !recipe.fullBoard && !recipe.swiss) {
      const map = { wb: 'shingoki', gray: 'shingoki-gray', allgray: 'shingoki-allgray', white: 'shingoki-white', black: 'shingoki-black' };
      return { style: map[recipe.shingoki], layout: symLayout, targetMix: wantMix };
    }
    if (el === 'balance' && !recipe.fullBoard && !recipe.swiss) {
      const map = { wb: 'balance', unnumbered: 'balance-unnumbered', white: 'balance-white', black: 'balance-black' };
      return { style: map[recipe.balance], layout: symLayout, targetMix: wantMix };
    }
    if (el === 'switchback' && !recipe.fullBoard && !recipe.swiss) {
      return { style: 'switchback', layout: symLayout, targetMix: null };
    }
    if (el === 'innieoutie' && !recipe.fullBoard && !recipe.swiss) {
      return { style: 'innieoutie', layout: symLayout, targetMix: null };
    }
    if (el === 'turncoat' && !recipe.fullBoard && !recipe.swiss) {
      return { style: 'turncoat', layout: symLayout, targetMix: null };
    }
    if (el === 'midloop') {
      if (recipe.midloop === 'even' && !recipe.fullBoard && !recipe.swiss && symLayout === 'none') return { style: 'midloop-even', layout: 'none', targetMix: null };
      if (recipe.midloop === 'odd' && !recipe.fullBoard && !recipe.swiss && symLayout === 'none') return { style: 'midloop-odd', layout: 'none', targetMix: null };
      if (recipe.midloop !== 'both') return null;
      if (recipe.fullBoard && !recipe.swiss && symLayout === 'none') return { style: 'midloop-full', layout: 'none', targetMix: null };
      if (recipe.swiss && !recipe.fullBoard && symLayout === 'none') return { style: 'midloop-swiss', layout: 'none', targetMix: null };
      if (!recipe.fullBoard && !recipe.swiss) return { style: 'midloop', layout: symLayout, targetMix: null };
      return null;
    }
    if (el === 'slither') {
      if (recipe.slither !== 'standard') {
        if (recipe.fullBoard || recipe.swiss || symLayout !== 'none') return null;
        const map = { all3: 'slither-all3', odd: 'slither-odd', no3: 'slither-no3' };
        return { style: map[recipe.slither], layout: 'none', targetMix: null };
      }
      if (recipe.fullBoard && !recipe.swiss && symLayout === 'none') return { style: 'slither-full', layout: 'none', targetMix: null };
      if (recipe.swiss && !recipe.fullBoard && symLayout === 'none') return { style: 'slither-swiss', layout: 'none', targetMix: null };
      if (!recipe.fullBoard && !recipe.swiss) return { style: 'slither', layout: symLayout, targetMix: null };
      return null;
    }
    if (el === 'vslither' && !recipe.fullBoard && !recipe.swiss && symLayout === 'none') {
      return { style: 'vslither', layout: 'none', targetMix: null };
    }
    if (el === 'corridorelbow' && recipe.fullBoard && !recipe.swiss && symLayout !== 'transpose') {
      return { style: 'corridorelbow', layout: symLayout, targetMix: null };
    }
    if (el === 'corral') {
      if (recipe.fullBoard && !recipe.swiss && symLayout === 'none' && recipe.corral === 'in') return { style: 'corral-full', layout: 'none', targetMix: null };
      if (recipe.fullBoard || recipe.swiss) return null;
      const map = { in: 'corral', out: 'corral-out', inout: 'corral-inout', 'inout-gray': 'corral-inout-gray', gray: 'corral-gray' };
      return { style: map[recipe.corral], layout: symLayout, targetMix: null };
    }
    if (el === 'castle') {
      if (recipe.fullBoard && symLayout === 'none' && recipe.castle === 'mixed') return { style: 'castle-full', layout: 'none', targetMix: null };
      if (recipe.fullBoard) return null;
      const map = { mixed: 'castle', gray: 'castle-allgray', white: 'castle-allwhite', black: 'castle-allblack' };
      return { style: map[recipe.castle], layout: symLayout, targetMix: null };
    }
    if (el === 'uchisoto' && recipe.fullBoard && !recipe.swiss && symLayout === 'none') {
      return { style: 'full-uchisoto', layout: 'none', targetMix: null };
    }
    if (el === 'myopia' && !recipe.fullBoard && !recipe.swiss && symLayout !== 'transpose') {
      return { style: recipe.myopia === 'ties' ? 'myopia-ties' : 'myopia', layout: symLayout, targetMix: null };
    }
    if (el === 'givens' && recipe.fullBoard) {
      if (recipe.swiss && symLayout === 'none' && recipe.givens === 'both') return { style: 'full-swiss', layout: 'none', targetMix: null };
      if (recipe.swiss || symLayout === 'transpose') return null;
      const map = { both: 'full-mixed', segments: 'full-lines', crosses: 'full-walls' };
      return { style: map[recipe.givens], layout: symLayout, targetMix: null };
    }
  }
  return null;
}

/** Assemble a `compile()`-ready raw puzzle object from a subset of composable units. */
function assembleFromUnits(recipe, name, units, { baseVoids = [] } = {}) {
  const clues = [];
  const geradeweg = [];
  const shingoki = [];
  const balance = [];
  const switchback = [];
  const innieoutie = [];
  const turncoat = [];
  const midloop = [];
  const slither = [];
  const vslither = [];
  const corridorelbow = [];
  const corral = [];
  const castle = [];
  const inout = [];
  const myopia = [];
  const givens = [];

  for (let u = 0; u < units.length; u++) {
    const items = units[u].items;
    for (let j = 0; j < items.length; j++) {
      const it = items[j];
      switch (it.kind) {
        case 'clue': clues.push(it.data); break;
        case 'geradeweg': geradeweg.push(it.data); break;
        case 'shingoki': shingoki.push(it.data); break;
        case 'balance': balance.push(it.data); break;
        case 'switchback': switchback.push(it.data); break;
        case 'innieoutie': innieoutie.push(it.data); break;
        case 'turncoat': turncoat.push(it.data); break;
        case 'midloop': midloop.push(it.data); break;
        case 'slither': slither.push(it.data); break;
        case 'vslither': vslither.push(it.data); break;
        case 'corridorelbow': corridorelbow.push(it.data); break;
        case 'corral': corral.push(it.data); break;
        case 'castle': castle.push(it.data); break;
        case 'inout': inout.push(it.data); break;
        case 'myopia': myopia.push(it.data); break;
        case 'given': givens.push(it.data); break;
      }
    }
  }

  const voids = [...baseVoids];

  return {
    name,
    rows: recipe.rows,
    cols: recipe.cols,
    clues,
    ...(geradeweg.length ? { geradeweg } : {}),
    ...(shingoki.length ? { shingoki } : {}),
    ...(balance.length ? { balance } : {}),
    ...(switchback.length ? { switchback } : {}),
    ...(innieoutie.length ? { innieoutie } : {}),
    ...(turncoat.length ? { turncoat } : {}),
    ...(midloop.length ? { midloop } : {}),
    ...(slither.length ? { slither } : {}),
    ...(vslither.length ? { vslither } : {}),
    ...(corridorelbow.length ? { corridorelbow } : {}),
    ...(corral.length ? { corral } : {}),
    ...(castle.length ? { castle } : {}),
    ...(inout.length ? { inout } : {}),
    ...(myopia.length ? { myopia } : {}),
    ...(givens.length ? { givens } : {}),
    ...(voids.length ? { voids } : {}),
    ...(recipe.fullBoard ? { fullBoard: true } : {}),
  };
}

/** Return true iff `voids` contains a diagonal-only corner pinch ([[1,0],[0,1]] or [[0,1],[1,0]]) or disconnects active vertices. */
function hasBadSwissGeometry(rows, cols, voids) {
  const N = rows * cols;
  const g = new Uint8Array(N);
  for (const v of voids) {
    if (v.r <= 0 || v.r >= rows - 1 || v.c <= 0 || v.c >= cols - 1) return true;
    g[v.r * cols + v.c] = 1;
  }
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = g[r * cols + c], b = g[r * cols + c + 1];
      const d = g[(r + 1) * cols + c], e = g[(r + 1) * cols + c + 1];
      if ((a && e && !b && !d) || (b && d && !a && !e)) return true;
    }
  }
  // Verify all non-void vertices form a single connected component
  let start = -1, activeTot = 0;
  for (let i = 0; i < N; i++) if (!g[i]) { activeTot++; if (start < 0) start = i; }
  if (start < 0) return true;
  const seen = new Uint8Array(N);
  const q = [start];
  seen[start] = 1;
  let head = 0;
  while (head < q.length) {
    const u = q[head++];
    const r = (u / cols) | 0, c = u % cols;
    if (r > 0 && !g[u - cols] && !seen[u - cols]) { seen[u - cols] = 1; q.push(u - cols); }
    if (r + 1 < rows && !g[u + cols] && !seen[u + cols]) { seen[u + cols] = 1; q.push(u + cols); }
    if (c > 0 && !g[u - 1] && !seen[u - 1]) { seen[u - 1] = 1; q.push(u - 1); }
    if (c + 1 < cols && !g[u + 1] && !seen[u + 1]) { seen[u + 1] = 1; q.push(u + 1); }
  }
  return q.length !== activeTot;
}

/** Pick symmetric orbits strictly from vertices NOT visited by `edges`. */
function pickSymOffLoopOrbits(rows, cols, edges, symLayout, rand, {
  minPts = 2, maxPts = 8, skipCorners = false, interiorOnly = false, separateHoles = false,
} = {}) {
  const N = rows * cols;
  const offLoop = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const r = (i / cols) | 0, c = i % cols;
    const hL = c > 0 && edges[2 * (i - 1)] === E_ON;
    const hR = c + 1 < cols && edges[2 * i] === E_ON;
    const vU = r > 0 && edges[2 * (i - cols) + 1] === E_ON;
    const vD = r + 1 < rows && edges[2 * i + 1] === E_ON;
    if (!hL && !hR && !vU && !vD) offLoop[i] = 1;
  }
  const seen = new Set();
  const orbits = [];
  for (let i = 0; i < N; i++) {
    if (!offLoop[i] || seen.has(i)) continue;
    const r = (i / cols) | 0, c = i % cols;
    const orb = symLayout !== 'none' ? clueOrbitKeys(symLayout, rows, cols, r, c) : [i];
    for (const k of orb) seen.add(k);
    if (!orb.every((k) => offLoop[k])) continue;
    const pts = orb.map((k) => ({ r: (k / cols) | 0, c: k % cols }));
    if (interiorOnly && pts.some((p) => p.r <= 0 || p.r >= rows - 1 || p.c <= 0 || p.c >= cols - 1)) continue;
    if (skipCorners && pts.some((p) => (p.r === 0 || p.r === rows - 1) && (p.c === 0 || p.c === cols - 1))) continue;
    if (separateHoles && pts.length === 2
      && Math.abs(pts[0].r - pts[1].r) === 1 && Math.abs(pts[0].c - pts[1].c) === 1) continue;
    orbits.push(pts);
  }
  shuffle(orbits, rand);
  const chosen = [];
  const used = new Uint8Array(N);
  for (const pts of orbits) {
    if (chosen.length + pts.length > maxPts) continue;
    if (separateHoles) {
      let clash = false;
      for (const p of pts) {
        for (let nr = Math.max(0, p.r - 1); nr <= Math.min(rows - 1, p.r + 1) && !clash; nr++) {
          for (let nc = Math.max(0, p.c - 1); nc <= Math.min(cols - 1, p.c + 1); nc++) {
            if (used[nr * cols + nc]) { clash = true; break; }
          }
        }
        if (clash) break;
      }
      if (clash) continue;
    }
    for (const p of pts) used[p.r * cols + p.c] = 1;
    chosen.push(...pts);
    if (chosen.length >= maxPts) break;
  }
  return chosen.length >= minPts ? chosen : null;
}

/** Sample one valid loop + voids matching `(rows, cols, fullBoard, symLayout, swiss, castle)`. */
function sampleLoopForRecipe(recipe, symLayout, rand) {
  const { rows, cols, fullBoard, swiss, castle } = recipe;
  const N = rows * cols;
  const fr = rows - 1, fc = cols - 1;
  const minLoopCells = fullBoard ? N : Math.max(8, Math.floor(N * 0.50));

  // Case 1: Castle Wall active (uses voided tile vertices)
  if (castle !== 'none') {
    if (symLayout !== 'none' && !fullBoard) {
      // Sample symmetric loop first, then pick symmetric off-loop Castle Wall tiles
      const res = randomSymmetricLoop(rows, cols, rand, symLayout, { targetFill: 0.46 + 0.14 * rand() });
      if (!res || !res.edges || res.loopCells < Math.floor(N * 0.42)) return null;
      const targetK = Math.max(3, Math.min(Math.floor(N * 0.16), Math.round(N * (0.10 + 0.04 * rand()))));
      const tilePts = pickSymOffLoopOrbits(rows, cols, res.edges, symLayout, rand, { minPts: 2, maxPts: targetK, skipCorners: true });
      if (!tilePts) return null;
      const empty = compile({ name: 'c_cw', rows, cols, clues: [], voids: tilePts });
      if (!isSolved(empty, res.edges)) return null;
      const ext = extractCastleTilesFromLoop(empty, res.edges, tilePts, rand);
      if (!ext || ext.castleInit.length < 2) return null;
      return { empty, edges: res.edges, baseVoids: [], castleInit: ext.castleInit };
    }
    if (fullBoard) {
      // Sample full-board loop with voided castle tiles
      const tilePts = [];
      const seen = new Set();
      const targetK = Math.max(4, Math.min(Math.floor(N * 0.16), Math.round(N * (0.10 + 0.04 * rand()))));
      const cands = [];
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) cands.push([r, c]);
      shuffle(cands, rand);
      for (const [r, c] of cands) {
        if (tilePts.length >= targetK) break;
        if ((r === 0 || r === rows - 1) && (c === 0 || c === cols - 1)) continue;
        const orb = symLayout !== 'none' ? clueOrbitKeys(symLayout, rows, cols, r, c) : [r * cols + c];
        if (orb.some((k) => seen.has(k))) continue;
        const pts = orb.map((k) => ({ r: (k / cols) | 0, c: k % cols }));
        if (pts.some((p) => (p.r === 0 || p.r === rows - 1) && (p.c === 0 || p.c === cols - 1))) continue;
        for (const k of orb) seen.add(k);
        tilePts.push(...pts);
      }
      if (tilePts.length < 3) return null;
      if ((N - tilePts.length) % 2 !== 0) {
        if (symLayout !== 'none') return null;
        tilePts.pop();
      }
      const empty = compile({ name: 'c_cw', rows, cols, clues: [], voids: tilePts, fullBoard: true });
      if (empty.activeLight !== empty.activeDark) return null;
      const edges = symLayout !== 'none'
        ? sampleSymmetricFullLoop(empty, symLayout, rand, 6000)
        : (() => { const s = solve(empty, { limit: 1, maxNodes: 6000, rng: rand }); return s.count ? s.solutions[0].e : null; })();
      if (!edges || !isSolved(empty, edges)) return null;
      const ext = extractCastleTilesFromLoop(empty, edges, tilePts, rand);
      if (!ext || ext.castleInit.length < 2) return null;
      return { empty, edges, baseVoids: [], castleInit: ext.castleInit };
    }
    const sampled = sampleCastleHybridTiles(rows, cols, rand, { minCastle: 3 });
    if (!sampled) return null;
    return { empty: sampled.empty, edges: sampled.edges, baseVoids: [], castleInit: sampled.castleInit };
  }

  // Case 2: Swiss cheese holes
  if (swiss) {
    if (symLayout !== 'none' && !fullBoard) {
      // Sample symmetric loop first, then carve crisp interior symmetric off-loop Swiss holes
      const res = randomSymmetricLoop(rows, cols, rand, symLayout, { targetFill: 0.44 + 0.14 * rand() });
      if (!res || !res.edges || res.loopCells < Math.floor(N * 0.42)) return null;
      const maxHoles = Math.max(2, Math.min(Math.floor(N * 0.18), Math.round(N * (0.07 + 0.05 * rand()))));
      const baseVoids = pickSymOffLoopOrbits(rows, cols, res.edges, symLayout, rand, {
        minPts: 2, maxPts: maxHoles, interiorOnly: true, separateHoles: true,
      });
      if (!baseVoids || hasBadSwissGeometry(rows, cols, baseVoids)) return null;
      const empty = compile({ name: 'c_sw', rows, cols, clues: [], voids: baseVoids });
      if (!isSolved(empty, res.edges)) return null;
      return { empty, edges: res.edges, baseVoids, castleInit: null };
    }
    let baseVoids = swissCheeseVoids(rows, cols, rand);
    if (symLayout !== 'none') {
      const symSet = new Set();
      for (const v of baseVoids) {
        for (const k of clueOrbitKeys(symLayout, rows, cols, v.r, v.c)) symSet.add(k);
      }
      baseVoids = [...symSet].map((k) => ({ r: (k / cols) | 0, c: k % cols }));
      if (baseVoids.length > Math.floor(N * 0.25) || hasBadSwissGeometry(rows, cols, baseVoids)) return null;
    }
    if (fullBoard && (N - baseVoids.length) % 2 !== 0) return null;
    const empty = compile({ name: 'c_sw', rows, cols, clues: [], voids: baseVoids, ...(fullBoard ? { fullBoard: true } : {}) });
    if (fullBoard) {
      if (empty.activeLight !== empty.activeDark) return null;
      const edges = symLayout !== 'none'
        ? sampleSymmetricFullLoop(empty, symLayout, rand, 6000)
        : (() => { const s = solve(empty, { limit: 1, maxNodes: 6000, rng: rand }); return s.count ? s.solutions[0].e : null; })();
      if (!edges || !isSolved(empty, edges)) return null;
      return { empty, edges, baseVoids, castleInit: null };
    }
    const res = randomShapedLoop(empty, rand, { targetFill: 0.55 });
    if (!res || !res.edges || res.loopCells < Math.floor(empty.activeCount * 0.45) || !isSolved(empty, res.edges)) return null;
    return { empty, edges: res.edges, baseVoids, castleInit: null };
  }

  // Case 3: Standard rectangular board
  const empty = compile({ name: 'c_rect', rows, cols, clues: [], ...(fullBoard ? { fullBoard: true } : {}) });
  if (fullBoard) {
    if (symLayout !== 'none') {
      const edges = sampleSymmetricFullLoop(empty, symLayout, rand, 6000);
      if (!edges || !isSolved(empty, edges)) return null;
      return { empty, edges, baseVoids: [], castleInit: null };
    }
    const solRes = solve(empty, { limit: 1, maxNodes: 8000, rng: rand });
    if (!solRes.count) return null;
    return { empty, edges: solRes.solutions[0].e, baseVoids: [], castleInit: null };
  }
  if (symLayout !== 'none') {
    const res = randomSymmetricLoop(rows, cols, rand, symLayout, { targetFill: 0.48 + 0.16 * rand(), empty });
    if (!res || !res.edges || res.loopCells < minLoopCells) return null;
    return { empty, edges: res.edges, baseVoids: [], castleInit: null };
  }
  const hasFaceOrEdge = recipe.slither !== 'none' || recipe.vslither || recipe.corridorelbow
    || recipe.corral !== 'none' || recipe.uchisoto || recipe.myopia !== 'none' || recipe.midloop !== 'none';
  if ((recipe.turncoat || recipe.switchback) && !hasFaceOrEdge && rand() < 0.78) {
    const res = tightLoop(rows, cols, rand);
    if (res && res.loopCells >= minLoopCells && res.emptyBorders === 0) {
      return { empty, edges: res.edges, baseVoids: [], castleInit: null };
    }
  }
  const res = randomLoop(rows, cols, rand, { targetFill: 0.46 + 0.20 * rand(), steps: Math.max(120, fr * fc * 20) });
  if (!res || res.loopCells < minLoopCells) return null;
  return { empty, edges: res.edges, baseVoids: [], castleInit: null };
}

/** Build symmetry-grouped composable clue units for all active elements in `recipe`. */
function extractComposableUnits(recipe, empty, edges, symLayout, castleInit, rand) {
  const { rows, cols } = recipe;
  const fr = rows - 1, fc = cols - 1;
  const units = [];
  const usedVertex = new Set();
  const usedFace = new Set();
  const vKey = (r, c) => r * cols + c;
  const fKey = (r, c) => r * fc + c;
  if (empty.hasVoids) {
    for (let i = 0; i < empty.N; i++) if (empty.isVoid[i]) usedVertex.add(i);
  }

  const groupByVertexOrbit = (family, items, subKeyOf = null) => {
    const byKey = new Map(items.map((it) => [vKey(it.data.r, it.data.c), it]));
    const visited = new Set();
    for (const [k, it] of byKey) {
      if (visited.has(k)) continue;
      const orb = symLayout !== 'none' ? clueOrbitKeys(symLayout, rows, cols, it.data.r, it.data.c) : [k];
      if (!orb.every((ok) => byKey.has(ok) && !visited.has(ok))) continue;
      const members = orb.map((ok) => byKey.get(ok));
      for (const ok of orb) visited.add(ok);
      units.push({ family, subKey: subKeyOf ? subKeyOf(members[0]) : family, items: members });
    }
  };

  const groupByFaceOrbit = (family, items, subKeyOf = null) => {
    const byKey = new Map(items.map((it) => [fKey(it.data.r, it.data.c), it]));
    const visited = new Set();
    for (const [k, it] of byKey) {
      if (visited.has(k)) continue;
      const orb = symLayout !== 'none' ? faceOrbitKeys(symLayout, fr, fc, it.data.r, it.data.c) : [k];
      if (!orb.every((ok) => byKey.has(ok) && !visited.has(ok))) continue;
      const members = orb.map((ok) => byKey.get(ok));
      for (const ok of orb) visited.add(ok);
      units.push({ family, subKey: subKeyOf ? subKeyOf(members[0]) : family, items: members });
    }
  };

  // 1. Castle Wall tiles (already off-loop voided vertices)
  if (recipe.castle !== 'none' && castleInit && castleInit.length) {
    const filtered = castleInit.filter((cw) => {
      if (recipe.castle === 'gray') return cw.wall === 'G' || (cw.dir && cw.n >= 0);
      if (recipe.castle === 'white') return cw.wall === 'W';
      if (recipe.castle === 'black') return cw.wall === 'B';
      return true;
    }).map((cw) => {
      if (recipe.castle === 'gray') return { ...cw, wall: 'G' };
      return cw;
    });
    for (const cw of filtered) usedVertex.add(vKey(cw.r, cw.c));
    groupByVertexOrbit('castle', filtered.map((data) => ({ kind: 'castle', data })), (it) => `castle:${it.data.wall}`);
  }

  // 2. Vertex clues (Masyu circles, Geradeweg squares, Shingoki diamonds, Balance Loop hexagons — all combinable!)
  const vertexFamilies = [];
  const vPoolsByFam = new Map();
  const vSubKeyOf = new Map();

  if (recipe.masyu !== 'none') {
    const { whites, blacks } = allowedClues(rows, cols, edges, empty);
    let raw = [...whites, ...blacks].filter((cl) => !usedVertex.has(vKey(cl.r, cl.c)));
    if (recipe.masyu === 'white') raw = raw.filter((cl) => cl.t === 'W');
    else if (recipe.masyu === 'black') raw = raw.filter((cl) => cl.t === 'B');
    else if (recipe.masyu === 'allgray') raw = raw.map((cl) => ({ ...cl, t: 'G' }));
    else if (recipe.masyu === 'gray') raw = raw.map((cl) => (rand() < 0.35 ? { ...cl, t: 'G' } : cl));
    vertexFamilies.push('masyu');
    vPoolsByFam.set('masyu', new Map(raw.map((data) => [vKey(data.r, data.c), { kind: 'clue', data }])));
    vSubKeyOf.set('masyu', (it) => `masyu:${it.data.t}`);
  }
  if (recipe.geradeweg) {
    const raw = allowedGeradeweg(rows, cols, edges).filter((cl) => !usedVertex.has(vKey(cl.r, cl.c)));
    vertexFamilies.push('geradeweg');
    vPoolsByFam.set('geradeweg', new Map(raw.map((data) => [vKey(data.r, data.c), { kind: 'geradeweg', data }])));
    vSubKeyOf.set('geradeweg', null);
  }
  if (recipe.shingoki !== 'none') {
    let raw = allowedShingoki(rows, cols, edges).filter((cl) => !usedVertex.has(vKey(cl.r, cl.c)));
    if (recipe.shingoki === 'white') raw = raw.filter((cl) => cl.t === 'W');
    else if (recipe.shingoki === 'black') raw = raw.filter((cl) => cl.t === 'B');
    else if (recipe.shingoki === 'allgray') raw = raw.map((cl) => ({ ...cl, t: 'G' }));
    else if (recipe.shingoki === 'gray') raw = raw.map((cl) => (rand() < 0.35 ? { ...cl, t: 'G' } : cl));
    vertexFamilies.push('shingoki');
    vPoolsByFam.set('shingoki', new Map(raw.map((data) => [vKey(data.r, data.c), { kind: 'shingoki', data }])));
    vSubKeyOf.set('shingoki', (it) => `shingoki:${it.data.t}`);
  }
  if (recipe.balance !== 'none') {
    let raw = allowedBalance(rows, cols, edges).filter((cl) => !usedVertex.has(vKey(cl.r, cl.c)));
    if (recipe.balance === 'white') raw = raw.filter((cl) => cl.t === 'W');
    else if (recipe.balance === 'black') raw = raw.filter((cl) => cl.t === 'B');
    else if (recipe.balance === 'unnumbered') raw = raw.map((cl) => ({ r: cl.r, c: cl.c, t: cl.t, n: 0 }));
    vertexFamilies.push('balance');
    vPoolsByFam.set('balance', new Map(raw.map((data) => [vKey(data.r, data.c), { kind: 'balance', data }])));
    vSubKeyOf.set('balance', (it) => `balance:${it.data.t}`);
  }
  if (recipe.switchback) {
    const raw = allowedSwitchback(rows, cols, edges).filter((cl) => !usedVertex.has(vKey(cl.r, cl.c)));
    vertexFamilies.push('switchback');
    vPoolsByFam.set('switchback', new Map(raw.map((data) => [vKey(data.r, data.c), { kind: 'switchback', data }])));
    vSubKeyOf.set('switchback', (it) => `switchback:${it.data.t}`);
  }
  if (recipe.innieoutie) {
    const raw = allowedInnieOutie(rows, cols, edges).filter((cl) => !usedVertex.has(vKey(cl.r, cl.c)));
    vertexFamilies.push('innieoutie');
    vPoolsByFam.set('innieoutie', new Map(raw.map((data) => [vKey(data.r, data.c), { kind: 'innieoutie', data }])));
    vSubKeyOf.set('innieoutie', (it) => `innieoutie:${it.data.t}`);
  }
  let tcRawSegs = null;
  if (recipe.turncoat) {
    tcRawSegs = extractTurncoatSegments(rows, cols, edges, empty);
    const tcPool = new Map();
    for (let s = 0; s < tcRawSegs.length; s++) {
      for (const pt of tcRawSegs[s]) {
        const vk = vKey(pt.r, pt.c);
        if (!usedVertex.has(vk)) tcPool.set(vk, { kind: 'turncoat', data: { r: pt.r, c: pt.c, t: 'A' } });
      }
    }
    vertexFamilies.push('turncoat');
    vPoolsByFam.set('turncoat', tcPool);
    vSubKeyOf.set('turncoat', (it) => `turncoat:${it.data.t}`);
  }

  let tcSegCount = 0;
  let tcSegColor = null;
  const finalizeTurncoatItems = (assignedItems, otherFamItems = null) => {
    const assigned = new Set(assignedItems.map((it) => vKey(it.data.r, it.data.c)));
    let keptSegs = [];
    for (let s = 0; s < tcRawSegs.length; s++) {
      const pts = tcRawSegs[s].filter((pt) => assigned.has(vKey(pt.r, pt.c)));
      if (pts.length) keptSegs.push(pts);
    }
    if (keptSegs.length < 2) return null;
    if (keptSegs.length % 2 === 1) {
      let dropIdx = -1;
      if (symLayout === 'none') {
        let minLen = Infinity;
        for (let i = 0; i < keptSegs.length; i++) if (keptSegs[i].length < minLen) minLen = keptSegs[i].length;
        const cands = [];
        for (let i = 0; i < keptSegs.length; i++) if (keptSegs[i].length === minLen) cands.push(i);
        dropIdx = cands[Math.floor(rand() * cands.length)];
      } else {
        // Drop a self-symmetric segment (orbit closed within itself) to preserve exact board symmetry
        const cands = [];
        for (let i = 0; i < keptSegs.length; i++) {
          const segKeys = new Set(keptSegs[i].map((pt) => vKey(pt.r, pt.c)));
          const selfSym = keptSegs[i].every((pt) => clueOrbitKeys(symLayout, rows, cols, pt.r, pt.c).every((ok) => segKeys.has(ok)));
          if (selfSym) cands.push(i);
        }
        if (!cands.length) return null;
        dropIdx = cands[Math.floor(rand() * cands.length)];
      }
      const otherFams = otherFamItems ? vertexFamilies.filter((f) => f !== 'turncoat') : [];
      for (const pt of keptSegs[dropIdx]) {
        const vk = vKey(pt.r, pt.c);
        const elig = otherFams.filter((f) => vPoolsByFam.get(f).has(vk));
        if (elig.length && symLayout === 'none') {
          const pickFam = elig[Math.floor(rand() * elig.length)];
          otherFamItems.get(pickFam).push(vPoolsByFam.get(pickFam).get(vk));
        } else {
          usedVertex.delete(vk);
        }
      }
      keptSegs = keptSegs.filter((_, i) => i !== dropIdx);
    }
    if (keptSegs.length < 2) return null;

    const flip = rand() < 0.5 ? 1 : 0;
    tcSegCount = keptSegs.length;
    tcSegColor = new Uint8Array(tcSegCount);
    const outItems = [];
    const colorAt = symLayout !== 'none' ? new Map() : null;
    for (let s = 0; s < keptSegs.length; s++) {
      const col = (s + flip) & 1;
      tcSegColor[s] = col;
      const t = col === 0 ? 'A' : 'B';
      for (const pt of keptSegs[s]) {
        const item = { kind: 'turncoat', data: { r: pt.r, c: pt.c, t }, tcSeg: s };
        outItems.push(item);
        if (colorAt) colorAt.set(vKey(pt.r, pt.c), t);
      }
    }
    if (symLayout !== 'none') {
      for (const it of outItems) {
        const orb = clueOrbitKeys(symLayout, rows, cols, it.data.r, it.data.c);
        if (!orb.every((ok) => colorAt.get(ok) === it.data.t)) return null;
      }
    }
    return outItems;
  };

  if (vertexFamilies.length === 1) {
    const fam = vertexFamilies[0];
    let items = [...vPoolsByFam.get(fam).values()];
    for (const it of items) usedVertex.add(vKey(it.data.r, it.data.c));
    if (fam === 'turncoat') {
      items = finalizeTurncoatItems(items);
      if (!items) return null;
    }
    groupByVertexOrbit(fam, items, vSubKeyOf.get(fam));
  } else if (vertexFamilies.length >= 2) {
    // Partition vertex orbits cleanly across all active vertex-clue families weighted by recipe.weights
    const famItems = new Map(vertexFamilies.map((f) => [f, []]));
    const visitedV = new Set();
    const allVerts = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) allVerts.push([r, c]);
    shuffle(allVerts, rand);
    for (const [r, c] of allVerts) {
      const vk = vKey(r, c);
      if (visitedV.has(vk) || usedVertex.has(vk)) continue;
      const orb = symLayout !== 'none' ? clueOrbitKeys(symLayout, rows, cols, r, c) : [vk];
      if (orb.some((k) => visitedV.has(k) || usedVertex.has(k))) continue;
      for (const k of orb) visitedV.add(k);
      const elig = vertexFamilies.filter((fam) => orb.every((k) => vPoolsByFam.get(fam).has(k)));
      if (!elig.length) continue;
      let totalW = 0;
      for (const fam of elig) totalW += Math.max(0.1, Number(recipe.weights[fam] ?? 3));
      let pick = rand() * totalW;
      let chosen = elig[0];
      for (const fam of elig) {
        pick -= Math.max(0.1, Number(recipe.weights[fam] ?? 3));
        if (pick <= 0) { chosen = fam; break; }
      }
      for (const k of orb) {
        usedVertex.add(k);
        famItems.get(chosen).push(vPoolsByFam.get(chosen).get(k));
      }
    }
    if (recipe.turncoat) {
      const tcItems = finalizeTurncoatItems(famItems.get('turncoat'), famItems);
      if (!tcItems) return null;
      famItems.set('turncoat', tcItems);
    }
    for (const fam of vertexFamilies) {
      groupByVertexOrbit(fam, famItems.get(fam), vSubKeyOf.get(fam));
    }
  }

  // 3. Mid-loop (skip vertex dots that collide with active vertex circles or voids)
  if (recipe.midloop !== 'none') {
    let raw = allowedMidloop(rows, cols, edges, empty).filter((m) => (
      m.dir !== 'C' || !usedVertex.has(vKey(m.r, m.c))
    ));
    if (recipe.midloop === 'even') raw = raw.filter((m) => m.dir === 'C');
    else if (recipe.midloop === 'odd') raw = raw.filter((m) => m.dir !== 'C');
    if (symLayout === 'none') {
      for (const m of raw) units.push({ family: 'midloop', subKey: 'midloop', items: [{ kind: 'midloop', data: m }] });
    } else {
      const symEdge = symEdgeMapFor(empty, symLayout);
      const byEdge = new Map();
      const verts = [];
      for (const m of raw) {
        if (m.dir === 'C') verts.push({ kind: 'midloop', data: m });
        else {
          const ex = 2 * (m.r * cols + m.c) + (m.dir === 'V' ? 1 : 0);
          byEdge.set(ex, { kind: 'midloop', data: m });
        }
      }
      groupByVertexOrbit('midloop', verts);
      const seenE = new Set();
      for (const [ex, it] of byEdge) {
        if (seenE.has(ex)) continue;
        const partner = symEdge ? symEdge[ex] : ex;
        if (!byEdge.has(partner)) continue;
        seenE.add(ex); seenE.add(partner);
        const members = partner === ex ? [it] : [it, byEdge.get(partner)];
        units.push({ family: 'midloop', subKey: 'midloop', items: members });
      }
    }
  }

  // 4. Face clues (Slitherlink, Vertex Slitherlink, Corral, Uchisoto, Myopia) — assign disjoint faces weighted by recipe.weights
  const faceFamilies = [];
  if (recipe.slither !== 'none') faceFamilies.push('slither');
  if (recipe.vslither) faceFamilies.push('vslither');
  if (recipe.corridorelbow) faceFamilies.push('corridorelbow');
  if (recipe.corral !== 'none') faceFamilies.push('corral');
  if (recipe.uchisoto) faceFamilies.push('uchisoto');
  if (recipe.myopia !== 'none') faceFamilies.push('myopia');

  if (faceFamilies.length) {
    const poolsByFam = new Map();
    if (recipe.slither !== 'none') {
      let rawSl = allowedSlither(rows, cols, edges, empty);
      if (recipe.slither === 'all3') rawSl = rawSl.filter((s) => s.n === 3);
      else if (recipe.slither === 'odd') rawSl = rawSl.filter((s) => s.n === 1 || s.n === 3);
      else if (recipe.slither === 'no3') rawSl = rawSl.filter((s) => s.n !== 3);
      poolsByFam.set('slither', new Map(rawSl.map((s) => [fKey(s.r, s.c), { kind: 'slither', data: s }])));
    }
    if (recipe.vslither) {
      const rawVs = allVslitherClues(rows, cols, edges).filter((s) => {
        if (!empty.hasVoids) return true;
        const a = s.r * cols + s.c;
        return !empty.isVoid[a] && !empty.isVoid[a + 1] && !empty.isVoid[a + cols] && !empty.isVoid[a + cols + 1];
      });
      poolsByFam.set('vslither', new Map(rawVs.map((s) => [fKey(s.r, s.c), { kind: 'vslither', data: s }])));
    }
    if (recipe.corridorelbow) {
      const rawCe = allowedCorridorElbow(rows, cols, edges, empty);
      poolsByFam.set('corridorelbow', new Map(rawCe.map((s) => [fKey(s.r, s.c), { kind: 'corridorelbow', data: s }])));
    }
    if (recipe.corral !== 'none') {
      const corOpts = recipe.corral === 'out' ? { includeInside: false, includeOutside: true, clueSide: 'auto' }
        : recipe.corral === 'inout' || recipe.corral === 'inout-gray' ? { includeInside: true, includeOutside: true, clueSide: 'auto' }
        : recipe.corral === 'gray' ? { includeInside: true, includeOutside: true, clueSide: 'G' }
        : { includeInside: true, includeOutside: false, clueSide: 'auto' };
      let rawKr = allowedCorral(rows, cols, edges, empty, corOpts);
      if (recipe.corral === 'inout-gray') rawKr = rawKr.map((k) => (rand() < 0.35 ? { ...k, side: 'G' } : k));
      poolsByFam.set('corral', new Map(rawKr.map((k) => [fKey(k.r, k.c), { kind: 'corral', data: k }])));
    }
    if (recipe.uchisoto) {
      const sideOf = facesFromSolvedLoop(empty, edges);
      const m = new Map();
      for (let f = 0; f < sideOf.length; f++) {
        if (!sideOf[f]) continue;
        if (empty.hasVoids && ((empty.faceExterior && empty.faceExterior[f]) || (empty.faceHoleId && empty.faceHoleId[f] >= 0))) continue;
        const r = (f / fc) | 0, c = f % fc;
        m.set(fKey(r, c), { kind: 'inout', data: { r, c, side: sideOf[f] === 1 ? 'I' : 'O' } });
      }
      poolsByFam.set('uchisoto', m);
    }
    if (recipe.myopia !== 'none') {
      let rawMy = allowedMyopia(rows, cols, edges, empty);
      if (recipe.myopia === 'ties') rawMy = rawMy.filter((m) => ((m.mask & 1) + ((m.mask >> 1) & 1) + ((m.mask >> 2) & 1) + ((m.mask >> 3) & 1)) >= 2);
      poolsByFam.set('myopia', new Map(rawMy.map((m) => [fKey(m.r, m.c), { kind: 'myopia', data: m }])));
    }

    // Partition face orbits across active face families so no two face clues ever collide
    const famItems = new Map(faceFamilies.map((f) => [f, []]));
    const visitedF = new Set();
    const allFaceCoords = [];
    for (let r = 0; r < fr; r++) for (let c = 0; c < fc; c++) allFaceCoords.push([r, c]);
    shuffle(allFaceCoords, rand);
    for (const [r, c] of allFaceCoords) {
      const fk = fKey(r, c);
      if (visitedF.has(fk) || usedFace.has(fk)) continue;
      const orb = symLayout !== 'none' ? faceOrbitKeys(symLayout, fr, fc, r, c) : [fk];
      if (orb.some((k) => visitedF.has(k) || usedFace.has(k))) continue;
      for (const k of orb) visitedF.add(k);
      // Eligible families that have a valid clue for every member of the orbit
      const elig = faceFamilies.filter((fam) => orb.every((k) => poolsByFam.get(fam).has(k)));
      if (!elig.length) continue;
      let totalW = 0;
      for (const fam of elig) totalW += Math.max(0.1, Number(recipe.weights[fam] ?? 3));
      let pick = rand() * totalW;
      let chosen = elig[0];
      for (const fam of elig) {
        pick -= Math.max(0.1, Number(recipe.weights[fam] ?? 3));
        if (pick <= 0) { chosen = fam; break; }
      }
      for (const k of orb) {
        usedFace.add(k);
        famItems.get(chosen).push(poolsByFam.get(chosen).get(k));
      }
    }
    const fSubKeyOf = {
      corral: (it) => `corral:${it.data.side || 'I'}`,
      uchisoto: (it) => `uchisoto:${it.data.side}`,
      corridorelbow: (it) => `corridorelbow:${it.data.t}`,
    };
    for (const fam of faceFamilies) {
      groupByFaceOrbit(fam, famItems.get(fam), fSubKeyOf[fam] || null);
    }
  }

  // 5. Pre-filled marks (given segments and/or × marks)
  if (recipe.givens !== 'none') {
    const wantOn = recipe.givens === 'both' || recipe.givens === 'segments';
    const wantOff = recipe.givens === 'both' || recipe.givens === 'crosses';
    const symEdge = symLayout !== 'none' ? symEdgeMapFor(empty, symLayout) : null;
    const seenE = new Set();
    for (let x = 0; x < empty.numEdges; x++) {
      if (empty.edgeA[x] < 0 || seenE.has(x)) continue;
      const isOn = edges[x] === E_ON;
      if (isOn && !wantOn) continue;
      if (!isOn && !wantOff) continue;
      const partner = symEdge ? symEdge[x] : x;
      if (partner < 0 || empty.edgeA[partner] < 0 || (edges[partner] === E_ON) !== isOn) continue;
      seenE.add(x); seenE.add(partner);
      const toGiven = (eIdx) => {
        const i = eIdx >> 1;
        return { kind: 'given', data: { r: (i / cols) | 0, c: i % cols, dir: (eIdx & 1) ? 'V' : 'H', v: isOn ? 1 : 0 } };
      };
      const members = partner === x ? [toGiven(x)] : [toGiven(x), toGiven(partner)];
      units.push({ family: 'givens', subKey: `givens:${isOn ? 1 : 0}`, items: members });
    }
  }

  return { units, tcSegCount, tcSegColor };
}

/** Sub-keys that must have at least one surviving unit in the finished puzzle for this recipe. */
export function requiredSubKeysOf(recipe) {
  const req = [];
  if (recipe.masyu === 'wb') req.push('masyu:W', 'masyu:B');
  else if (recipe.masyu === 'gray') req.push('masyu:G');
  if (recipe.shingoki === 'wb') req.push('shingoki:W', 'shingoki:B');
  else if (recipe.shingoki === 'gray') req.push('shingoki:G');
  if (recipe.balance === 'wb' || recipe.balance === 'unnumbered') req.push('balance:W', 'balance:B');
  if (recipe.switchback) req.push('switchback:U', 'switchback:S');
  if (recipe.innieoutie) req.push('innieoutie:I', 'innieoutie:O');
  if (recipe.turncoat) req.push('turncoat:A', 'turncoat:B');
  if (recipe.corridorelbow) req.push('corridorelbow:C', 'corridorelbow:E');
  if (recipe.corral === 'inout') req.push('corral:I', 'corral:O');
  else if (recipe.corral === 'inout-gray') req.push('corral:G');
  if (recipe.castle === 'mixed') req.push('castle:W', 'castle:B');
  if (recipe.givens === 'both') req.push('givens:1', 'givens:0');
  return req;
}

/** Verify that a compiled puzzle satisfies every active element and requested sub-option in `recipe`. */
export function recipeMatchesPuzzle(recipe, P) {
  if (!P) return false;
  if (recipe.masyu !== 'none') {
    const cls = P.clues || [];
    if (!cls.length) return false;
    if (recipe.masyu === 'wb' && (!cls.some((c) => c.t === 'W') || !cls.some((c) => c.t === 'B'))) return false;
    if (recipe.masyu === 'gray' && (!cls.some((c) => c.t === 'G') || !cls.some((c) => c.t !== 'G'))) return false;
    if (recipe.masyu === 'allgray' && !cls.every((c) => c.t === 'G')) return false;
    if (recipe.masyu === 'white' && !cls.every((c) => c.t === 'W')) return false;
    if (recipe.masyu === 'black' && !cls.every((c) => c.t === 'B')) return false;
  }
  if (recipe.geradeweg && !(P.geradeweg && P.geradeweg.length)) return false;
  if (recipe.shingoki !== 'none') {
    const sh = P.shingoki || [];
    if (!sh.length) return false;
    if (recipe.shingoki === 'wb' && (!sh.some((c) => c.t === 'W') || !sh.some((c) => c.t === 'B'))) return false;
    if (recipe.shingoki === 'gray' && (!sh.some((c) => c.t === 'G') || !sh.some((c) => c.t !== 'G'))) return false;
    if (recipe.shingoki === 'allgray' && !sh.every((c) => c.t === 'G')) return false;
    if (recipe.shingoki === 'white' && !sh.every((c) => c.t === 'W')) return false;
    if (recipe.shingoki === 'black' && !sh.every((c) => c.t === 'B')) return false;
  }
  if (recipe.balance !== 'none') {
    const bl = P.balance || [];
    if (!bl.length) return false;
    if ((recipe.balance === 'wb' || recipe.balance === 'unnumbered')
      && (!bl.some((c) => c.t === 'W') || !bl.some((c) => c.t === 'B'))) return false;
    if (recipe.balance === 'white' && !bl.every((c) => c.t === 'W')) return false;
    if (recipe.balance === 'black' && !bl.every((c) => c.t === 'B')) return false;
  }
  if (recipe.switchback) {
    const sb = P.switchback || [];
    if (!sb.length || !sb.some((c) => c.t === 'U') || !sb.some((c) => c.t === 'S')) return false;
  }
  if (recipe.innieoutie) {
    const io = P.innieoutie || [];
    if (!io.length || !io.some((c) => c.t === 'I') || !io.some((c) => c.t === 'O')) return false;
  }
  if (recipe.turncoat) {
    const tc = P.turncoat || [];
    if (!tc.length || !tc.some((c) => c.t === 'A') || !tc.some((c) => c.t === 'B')) return false;
  }
  if (recipe.midloop !== 'none') {
    const ml = P.midloop || [];
    if (!ml.length) return false;
    if (recipe.midloop === 'even' && !ml.every((m) => m.dir === 'C')) return false;
    if (recipe.midloop === 'odd' && !ml.every((m) => m.dir !== 'C')) return false;
  }
  if (recipe.slither !== 'none') {
    const sl = P.slither || [];
    if (!sl.length) return false;
    if (recipe.slither === 'all3' && !sl.every((s) => s.n === 3)) return false;
    if (recipe.slither === 'odd' && !sl.every((s) => s.n === 1 || s.n === 3)) return false;
    if (recipe.slither === 'no3' && !sl.every((s) => s.n !== 3)) return false;
  }
  if (recipe.vslither && !(P.vslither && P.vslither.length)) return false;
  if (recipe.corridorelbow) {
    const ce = P.corridorelbow || [];
    if (!ce.length || !ce.some((c) => c.t === 'C') || !ce.some((c) => c.t === 'E')) return false;
  }
  if (recipe.corral !== 'none') {
    const kr = P.corral || [];
    if (!kr.length) return false;
    if (recipe.corral === 'inout'
      && (!kr.some((c) => !c.side || c.side === 'I') || !kr.some((c) => c.side === 'O'))) return false;
    if (recipe.corral === 'inout-gray'
      && (!kr.some((c) => c.side === 'G') || !kr.some((c) => c.side !== 'G'))) return false;
  }
  if (recipe.castle !== 'none') {
    const cw = P.castle || [];
    if (!cw.length) return false;
    if (recipe.castle === 'mixed' && (!cw.some((c) => c.wall === 'W') || !cw.some((c) => c.wall === 'B'))) return false;
  }
  if (recipe.uchisoto && !(P.inout && P.inout.length)) return false;
  if (recipe.myopia !== 'none' && !(P.myopia && P.myopia.length)) return false;
  if (recipe.givens !== 'none') {
    const gv = P.givens || [];
    if (!gv.length) return false;
    if (recipe.givens === 'both' && (!gv.some((g) => g.v === 1) || !gv.some((g) => g.v === 0))) return false;
  }
  return true;
}

/**
 * Generate one custom puzzle matching `rawRecipe`, with live progress callbacks and graceful fallback.
 * Returns `{ puzzle, exact, attempts, elapsedMs, error }`.
 */
export function generateCustomPuzzle(rawRecipe = {}, { onProgress = null, seed = null } = {}) {
  const recipe = normalizeRecipe(rawRecipe);
  const err = validateRecipe(recipe);
  if (err) return { puzzle: null, exact: false, fallbackReason: null, attempts: 0, elapsedMs: 0, error: err };

  const baseSeed = seed ?? ((Date.now() ^ (Math.random() * 0xffffffff)) >>> 0);
  const rand = makeRng(baseSeed);
  const tStart = Date.now();
  const deadline = tStart + recipe.budgetMs;
  const wantTier = recipe.targetTier === 'Any' ? null : recipe.targetTier;
  const wantIdx = wantTier ? TIERS.indexOf(wantTier) : -1;
  const active = activeElementsOf(recipe);
  const needsHybridCheck = active.length >= 2 || (recipe.fullBoard && active.length === 1);
  const namePrefix = `CUSTOM-${recipe.cols}X${recipe.rows}`;

  let bestFallback = null;
  let bestDist = Infinity;
  let bestPriority = -1; // 2 = necessity-verified, 1 = unique but not necessity-verified
  let attempts = 0;

  const considerFallback = (puz, priority = 2) => {
    if (!puz) return;
    const idx = TIERS.indexOf(puz.tier);
    const dist = wantIdx >= 0 ? Math.abs(idx - wantIdx) : 0;
    if (!bestFallback || priority > bestPriority || (priority === bestPriority && dist < bestDist)) {
      bestFallback = puz;
      bestDist = dist;
      bestPriority = priority;
    }
  };

  // Fast-path: pure single-genre built-in generator (uses specialized genre tuning!)
  const builtinSingle = recipe.symmetry !== 'any' ? matchBuiltinStyle(recipe, recipe.symmetry) : null;
  const isAnySymBuiltin = recipe.symmetry === 'any'
    && matchBuiltinStyle(recipe, 'rot180') !== null
    && matchBuiltinStyle(recipe, 'mirror') !== null
    && (recipe.rows !== recipe.cols || matchBuiltinStyle(recipe, 'transpose') !== null);

  const { maxTier: sizeMaxTier } = sizeCapsFor(recipe.rows, recipe.cols);
  const effectiveCeiling = wantTier || sizeMaxTier;
  if (builtinSingle || isAnySymBuiltin) {
    // Only slice into bursts when rotating symmetry ('any') or targeting a specific tier
    // (for progress + halfway fallback). For unconstrained single-style runs, pass the full
    // remaining budget so slower styles (e.g. balance-unnumbered) aren't aborted mid-prune.
    const burstMs = (!wantTier && !isAnySymBuiltin)
      ? recipe.budgetMs
      : Math.min(
        recipe.budgetMs,
        Math.min(isAnySymBuiltin ? 3000 : 4500, Math.max(2500, Math.floor(recipe.budgetMs * 0.45))),
      );
    while (Date.now() < deadline) {
      attempts++;
      const sym = pickSymLayout(recipe, rand);
      const spec = matchBuiltinStyle(recipe, sym);
      const rem = deadline - Date.now();
      if (rem < 120) break;
      const puz = generatePuzzle({
        rows: recipe.rows,
        cols: recipe.cols,
        rng: rand,
        style: spec.style,
        layout: spec.layout,
        targetMix: spec.targetMix,
        targetTier: wantTier,
        maxTier: effectiveCeiling,
        budgetMs: Math.min(burstMs, rem),
        name: `${namePrefix}-${baseSeed % 10000}`,
      });
      if (puz) {
        if (recipeMatchesPuzzle(recipe, puz)) {
          return { puzzle: puz, exact: true, fallbackReason: null, attempts, elapsedMs: Date.now() - tStart, error: null };
        }
        considerFallback(puz, 1);
      }
      if (onProgress) {
        onProgress({ attempt: attempts, bestTier: bestFallback ? bestFallback.tier : null, elapsedMs: Date.now() - tStart });
      }
      // Halfway through budget, grab one quick unconstrained fallback so timeout always has a playable puzzle
      if (!bestFallback && wantTier && Date.now() - tStart > recipe.budgetMs * 0.45) {
        const fb = generatePuzzle({
          rows: recipe.rows,
          cols: recipe.cols,
          rng: rand,
          style: spec.style,
          layout: spec.layout,
          targetMix: spec.targetMix,
          targetTier: null,
          maxTier: sizeMaxTier,
          budgetMs: Math.min(2500, Math.max(300, deadline - Date.now())),
          name: `${namePrefix}-${baseSeed % 10000}`,
        });
        if (fb) {
          if (fb.tier === wantTier && recipeMatchesPuzzle(recipe, fb)) {
            return { puzzle: fb, exact: true, fallbackReason: null, attempts, elapsedMs: Date.now() - tStart, error: null };
          }
          considerFallback(fb, recipeMatchesPuzzle(recipe, fb) ? 2 : 1);
        }
      }
    }
    return {
      puzzle: bestFallback,
      exact: false,
      fallbackReason: bestFallback ? 'tier' : null,
      attempts,
      elapsedMs: Date.now() - tStart,
      error: null,
    };
  }

  // Universal composable path (arbitrary multi-element hybrids, modifiers, and ratios!)
  const sizeMaxIdx = TIERS.indexOf(sizeMaxTier);
  const maxTierIdx = wantIdx >= 0 ? Math.min(wantIdx, sizeMaxIdx) : sizeMaxIdx;
  const beginnerOnly = wantTier === 'Beginner';
  const mediumOnly = wantTier === 'Medium' || (!wantTier && sizeMaxTier === 'Medium');
  const fastUpto = beginnerOnly ? BEGINNER_UPTO : MEDIUM_UPTO;
  const area = recipe.rows * recipe.cols;
  const pruneNodeCap = area >= 169 ? 40000 : area >= 100 ? 60000 : 80000;
  const effectiveMaxTier = maxTierIdx;
  const isWithin = (r) => r.solved && TIERS.indexOf(r.tier) <= effectiveMaxTier;

  // Normalized target weights map (sums to 1.0) matching every subKey emitted by extractComposableUnits
  const rawWeights = {};
  let totalW = 0;
  for (const el of active) {
    const w = Math.max(0.2, Number(recipe.weights[el] ?? 3));
    if (el === 'masyu') {
      if (recipe.masyu === 'gray') {
        rawWeights['masyu:G'] = w * 0.35;
        rawWeights['masyu:B'] = w * 0.65 * recipe.circleMix;
        rawWeights['masyu:W'] = w * 0.65 * (1 - recipe.circleMix);
      } else if (recipe.masyu === 'wb') {
        rawWeights['masyu:B'] = w * recipe.circleMix;
        rawWeights['masyu:W'] = w * (1 - recipe.circleMix);
      } else if (recipe.masyu === 'white') rawWeights['masyu:W'] = w;
      else if (recipe.masyu === 'black') rawWeights['masyu:B'] = w;
      else rawWeights['masyu:G'] = w;
    } else if (el === 'shingoki') {
      if (recipe.shingoki === 'gray') {
        rawWeights['shingoki:G'] = w * 0.35;
        rawWeights['shingoki:B'] = w * 0.65 * recipe.circleMix;
        rawWeights['shingoki:W'] = w * 0.65 * (1 - recipe.circleMix);
      } else if (recipe.shingoki === 'wb') {
        rawWeights['shingoki:B'] = w * recipe.circleMix;
        rawWeights['shingoki:W'] = w * (1 - recipe.circleMix);
      } else if (recipe.shingoki === 'white') rawWeights['shingoki:W'] = w;
      else if (recipe.shingoki === 'black') rawWeights['shingoki:B'] = w;
      else rawWeights['shingoki:G'] = w;
    } else if (el === 'balance') {
      if (recipe.balance === 'wb' || recipe.balance === 'unnumbered') {
        rawWeights['balance:B'] = w * recipe.circleMix;
        rawWeights['balance:W'] = w * (1 - recipe.circleMix);
      } else if (recipe.balance === 'white') rawWeights['balance:W'] = w;
      else rawWeights['balance:B'] = w;
    } else if (el === 'corral') {
      if (recipe.corral === 'inout') {
        rawWeights['corral:I'] = w * 0.5;
        rawWeights['corral:O'] = w * 0.5;
      } else if (recipe.corral === 'inout-gray') {
        rawWeights['corral:G'] = w * 0.35;
        rawWeights['corral:I'] = w * 0.325;
        rawWeights['corral:O'] = w * 0.325;
      } else if (recipe.corral === 'out') rawWeights['corral:O'] = w;
      else if (recipe.corral === 'gray') rawWeights['corral:G'] = w;
      else rawWeights['corral:I'] = w;
    } else if (el === 'castle') {
      if (recipe.castle === 'mixed') {
        rawWeights['castle:W'] = w * 0.5;
        rawWeights['castle:B'] = w * 0.5;
      } else if (recipe.castle === 'white') rawWeights['castle:W'] = w;
      else if (recipe.castle === 'black') rawWeights['castle:B'] = w;
      else rawWeights['castle:G'] = w;
    } else if (el === 'uchisoto') {
      rawWeights['uchisoto:I'] = w * 0.5;
      rawWeights['uchisoto:O'] = w * 0.5;
    } else if (el === 'turncoat') {
      rawWeights['turncoat:A'] = w * 0.5;
      rawWeights['turncoat:B'] = w * 0.5;
    } else if (el === 'switchback') {
      rawWeights['switchback:U'] = w * 0.5;
      rawWeights['switchback:S'] = w * 0.5;
    } else if (el === 'innieoutie') {
      rawWeights['innieoutie:I'] = w * 0.5;
      rawWeights['innieoutie:O'] = w * 0.5;
    } else if (el === 'corridorelbow') {
      rawWeights['corridorelbow:C'] = w * 0.5;
      rawWeights['corridorelbow:E'] = w * 0.5;
    } else if (el === 'givens') {
      if (recipe.givens === 'both') {
        rawWeights['givens:1'] = w * 0.5;
        rawWeights['givens:0'] = w * 0.5;
      } else if (recipe.givens === 'segments') rawWeights['givens:1'] = w;
      else rawWeights['givens:0'] = w;
    } else {
      rawWeights[el] = w;
    }
    totalW += w;
  }
  const targetWeights = {};
  for (const k in rawWeights) targetWeights[k] = rawWeights[k] / (totalW || 1);
  const requiredSubs = new Set(requiredSubKeysOf(recipe));

  while (Date.now() < deadline) {
    attempts++;
    if (onProgress && (attempts === 1 || attempts % 2 === 0)) {
      onProgress({ attempt: attempts, bestTier: bestFallback ? bestFallback.tier : null, elapsedMs: Date.now() - tStart });
    }
    const symLayout = pickSymLayout(recipe, rand);
    const sampled = sampleLoopForRecipe(recipe, symLayout, rand);
    if (!sampled) continue;

    const extracted = extractComposableUnits(recipe, sampled.empty, sampled.edges, symLayout, sampled.castleInit, rand);
    if (!extracted) continue;
    const { units, tcSegCount, tcSegColor } = extracted;
    if (!units.length) continue;

    const ordered = orderUnitsByMix(units, (u) => u.subKey, targetWeights, rand);
    const makeRaw = (subUnits) => assembleFromUnits(recipe, `${namePrefix}-${baseSeed % 10000}`, subUnits, {
      baseVoids: sampled.baseVoids,
    });

    const P0 = compile(makeRaw(ordered));
    if (P0.hasCastle && hasInvalidCastleTile(P0)) continue;

    // Check full pool solvability (fast reject if even all clues aren't unique)
    const hasNonMasyu = P0.hasSlither || P0.hasVslither || P0.hasMidloop || P0.hasCastle || P0.hasCorral
      || P0.hasGeradeweg || P0.hasShingoki || P0.hasBalance || P0.hasMyopia || P0.hasInout || P0.hasMaxiloop
      || P0.hasTurncoat || P0.hasSwitchback || P0.hasInnieOutie || P0.hasCorridorElbow;
    const p0 = checkFullPoolSolvable(P0, {
      beginnerOnly,
      mediumOnly,
      fastUpto,
      pruneNodeCap,
      skipPropagateForBeginner: hasNonMasyu,
    });
    if (!p0.ok) continue;

    // Prune clues: Pass 0 (propagate) + Pass 1 (rules) + Pass 2 (exact with rollback)
    const activeFlags = new Uint8Array(ordered.length);
    activeFlags.fill(1);
    const famCounts = Object.create(null);
    const subCounts = Object.create(null);
    const tcSegActive = tcSegCount > 0 ? new Int16Array(tcSegCount) : null;
    for (let i = 0; i < ordered.length; i++) {
      const f = ordered[i].family;
      const sk = ordered[i].subKey;
      famCounts[f] = (famCounts[f] || 0) + 1;
      subCounts[sk] = (subCounts[sk] || 0) + 1;
      if (tcSegActive && f === 'turncoat') {
        for (const it of ordered[i].items) if (it.tcSeg >= 0) tcSegActive[it.tcSeg]++;
      }
    }
    const tcAlternationHolds = () => {
      if (!tcSegActive) return true;
      let first = -1, prev = -1, count = 0;
      for (let s = 0; s < tcSegCount; s++) {
        if (tcSegActive[s] <= 0) continue;
        const col = tcSegColor[s];
        if (first < 0) first = col;
        else if (col === prev) return false;
        prev = col;
        count++;
      }
      return count >= 2 && first !== prev;
    };
    // Skip attempts whose full clue pool already lacks a required sub-option (e.g., no outside Corral clues)
    let hasAllRequiredSubs = true;
    for (const rk of requiredSubs) {
      if (!(subCounts[rk] > 0)) { hasAllRequiredSubs = false; break; }
    }
    if (hasAllRequiredSubs && recipe.masyu === 'gray' && !((subCounts['masyu:W'] || 0) + (subCounts['masyu:B'] || 0) > 0)) {
      hasAllRequiredSubs = false;
    }
    if (hasAllRequiredSubs && recipe.shingoki === 'gray' && !((subCounts['shingoki:W'] || 0) + (subCounts['shingoki:B'] || 0) > 0)) {
      hasAllRequiredSubs = false;
    }
    if (hasAllRequiredSubs && recipe.corral === 'inout-gray' && !((subCounts['corral:I'] || 0) + (subCounts['corral:O'] || 0) > 0)) {
      hasAllRequiredSubs = false;
    }
    if (!hasAllRequiredSubs) continue;
    const compileCurrent = () => {
      const sub = [];
      for (let i = 0; i < ordered.length; i++) if (activeFlags[i]) sub.push(ordered[i]);
      return compile(makeRaw(sub));
    };
    // Keep at least 1 unit of every active clue family AND every required sub-option while pruning;
    // supports both single-unit actions and adjacent Turncoat segment-pair actions `[u1, u2]`.
    const canAct = (act) => {
      const list = Array.isArray(act) ? act : [act];
      let touchesTc = false;
      for (let k = 0; k < list.length; k++) {
        const idx = list[k];
        if (!activeFlags[idx]) return false;
        if (ordered[idx].family === 'turncoat') touchesTc = true;
      }
      // Temporarily decrement counts to check all invariants cleanly (including pair drops)
      let ok = true;
      for (let k = 0; k < list.length; k++) {
        const idx = list[k];
        const f = ordered[idx].family;
        const sk = ordered[idx].subKey;
        famCounts[f]--;
        subCounts[sk]--;
        if (tcSegActive && f === 'turncoat') {
          for (const it of ordered[idx].items) if (it.tcSeg >= 0) tcSegActive[it.tcSeg]--;
        }
        if (famCounts[f] < 1) ok = false;
        if (requiredSubs.has(sk) && subCounts[sk] < 1) ok = false;
        if (recipe.masyu === 'gray' && (sk === 'masyu:W' || sk === 'masyu:B')
          && (subCounts['masyu:W'] || 0) + (subCounts['masyu:B'] || 0) < 1) ok = false;
        if (recipe.shingoki === 'gray' && (sk === 'shingoki:W' || sk === 'shingoki:B')
          && (subCounts['shingoki:W'] || 0) + (subCounts['shingoki:B'] || 0) < 1) ok = false;
        if (recipe.corral === 'inout-gray' && (sk === 'corral:I' || sk === 'corral:O')
          && (subCounts['corral:I'] || 0) + (subCounts['corral:O'] || 0) < 1) ok = false;
      }
      if (ok && touchesTc && !tcAlternationHolds()) ok = false;
      for (let k = 0; k < list.length; k++) {
        const idx = list[k];
        const f = ordered[idx].family;
        const sk = ordered[idx].subKey;
        famCounts[f]++;
        subCounts[sk]++;
        if (tcSegActive && f === 'turncoat') {
          for (const it of ordered[idx].items) if (it.tcSeg >= 0) tcSegActive[it.tcSeg]++;
        }
      }
      return ok;
    };
    const applyAct = (act) => {
      const list = Array.isArray(act) ? act : [act];
      for (let k = 0; k < list.length; k++) {
        const idx = list[k];
        activeFlags[idx] = 0;
        const f = ordered[idx].family;
        const sk = ordered[idx].subKey;
        famCounts[f]--;
        subCounts[sk]--;
        if (tcSegActive && f === 'turncoat') {
          for (const it of ordered[idx].items) if (it.tcSeg >= 0) tcSegActive[it.tcSeg]--;
        }
      }
      return () => {
        for (let k = 0; k < list.length; k++) {
          const idx = list[k];
          activeFlags[idx] = 1;
          const f = ordered[idx].family;
          const sk = ordered[idx].subKey;
          famCounts[f]++;
          subCounts[sk]++;
          if (tcSegActive && f === 'turncoat') {
            for (const it of ordered[idx].items) if (it.tcSeg >= 0) tcSegActive[it.tcSeg]++;
          }
        }
      };
    };
    const activeIdxs = () => {
      const rem = [];
      for (let i = 0; i < ordered.length; i++) if (activeFlags[i]) rem.push(i);
      return rem;
    };
    const buildTcPairActions = () => {
      if (!tcSegActive || symLayout !== 'none') return [];
      const singleUnitOfSeg = new Int32Array(tcSegCount).fill(-1);
      for (let i = 0; i < ordered.length; i++) {
        if (!activeFlags[i] || ordered[i].family !== 'turncoat' || ordered[i].items.length !== 1) continue;
        const s = ordered[i].items[0].tcSeg;
        if (s >= 0 && tcSegActive[s] === 1) singleUnitOfSeg[s] = i;
      }
      const activeSegs = [];
      for (let s = 0; s < tcSegCount; s++) if (tcSegActive[s] > 0) activeSegs.push(s);
      if (activeSegs.length <= 2) return [];
      const pairs = [];
      for (let j = 0; j < activeSegs.length; j++) {
        const s1 = activeSegs[j], s2 = activeSegs[(j + 1) % activeSegs.length];
        if (singleUnitOfSeg[s1] >= 0 && singleUnitOfSeg[s2] >= 0) {
          pairs.push({ act: [singleUnitOfSeg[s1], singleUnitOfSeg[s2]], key: rand() });
        }
      }
      pairs.sort((a, b) => b.key - a.key);
      return pairs.map((p) => p.act);
    };

    // Live-surplus generator for Pass 0 / Pass 1: always picks the next untried action from
    // whichever subKey currently has the largest surplus above its target weight so oversized
    // pools (face clues, givens) drain down to parity and then prune alongside smaller pools.
    const iterBalancedActions = function* iterBalancedActions() {
      const buckets = new Map();
      const pushBucket = (sk, act) => {
        let arr = buckets.get(sk);
        if (!arr) { arr = []; buckets.set(sk, arr); }
        arr.push(act);
      };
      for (const idx of activeIdxs()) pushBucket(ordered[idx].subKey, idx);
      const pairs = buildTcPairActions();
      for (let pi = 0; pi < pairs.length; pi++) {
        pushBucket((pi & 1) === 0 ? 'turncoat:A' : 'turncoat:B', pairs[pi]);
      }
      const keys = [...buckets.keys()];
      for (const sk of keys) shuffle(buckets.get(sk), rand);
      while (true) {
        let totalLive = 0;
        for (const sk in subCounts) totalLive += subCounts[sk];
        if (totalLive <= 0) break;
        let bestKey = null;
        let bestScore = -Infinity;
        for (let k = 0; k < keys.length; k++) {
          const sk = keys[k];
          const arr = buckets.get(sk);
          if (!arr.length) continue;
          const score = ((subCounts[sk] || 0) / totalLive) - (targetWeights[sk] ?? 0) + (rand() - 0.5) * 0.04;
          if (score > bestScore) { bestScore = score; bestKey = sk; }
        }
        if (bestKey === null) break;
        yield buckets.get(bestKey).pop();
      }
    };

    // Simulated-drain interleaved ordering for Pass 2 (returns an array with .length for rollback).
    const buildMixedActions = () => {
      const buckets = new Map();
      const simCount = Object.create(null);
      let simTotal = 0;
      const pushBucket = (sk, act) => {
        let arr = buckets.get(sk);
        if (!arr) { arr = []; buckets.set(sk, arr); }
        arr.push(act);
        simCount[sk] = (simCount[sk] || 0) + 1;
        simTotal++;
      };
      for (const idx of activeIdxs()) pushBucket(ordered[idx].subKey, idx);
      const pairs = buildTcPairActions();
      for (let pi = 0; pi < pairs.length; pi++) {
        pushBucket((pi & 1) === 0 ? 'turncoat:A' : 'turncoat:B', pairs[pi]);
      }
      const keys = [...buckets.keys()];
      for (const sk of keys) shuffle(buckets.get(sk), rand);
      const out = [];
      while (simTotal > 0) {
        let bestKey = null;
        let bestScore = -Infinity;
        for (let k = 0; k < keys.length; k++) {
          const sk = keys[k];
          const cnt = simCount[sk];
          if (!cnt) continue;
          const score = (cnt / simTotal) - (targetWeights[sk] ?? 0) + (rand() - 0.5) * 0.04;
          if (score > bestScore) { bestScore = score; bestKey = sk; }
        }
        if (bestKey === null) break;
        out.push(buckets.get(bestKey).pop());
        simCount[bestKey]--;
        simTotal--;
      }
      return out;
    };

    let provedSol = p0.provedSol;
    if (p0.baseTight) {
      const r0 = pruneRulePass(iterBalancedActions(), {
        deadline, canAct, applyAct, compileCurrent, mode: 'propagate', initProvedSol: provedSol,
      });
      provedSol = r0.provedSol;
    }
    const r1 = pruneRulePass(iterBalancedActions(), {
      deadline, canAct, applyAct, compileCurrent, mode: 'rules', fastUpto, initProvedSol: provedSol,
    });
    provedSol = r1.provedSol;

    const deepStrip = !beginnerOnly && !mediumOnly;
    const pass2 = pruneExactWithRollback({
      buildPass2Actions: buildMixedActions,
      deadline,
      canAct,
      applyAct,
      compileCurrent,
      pruneNodeCap,
      maxStrips: (rem) => (deepStrip ? rem.length : Math.max(2, Math.min(8, Math.ceil(rem.length * 0.45)))),
      wantUnsolved: false,
      isWithin,
      beginnerOnly,
      mediumOnly,
      effectiveMaxTier,
      mediumPolicy: 'skipGe1',
      initProvedSol: provedSol,
    });
    if (pass2.failed) continue;
    provedSol = pass2.provedSol;

    const finalUnits = [];
    for (let i = 0; i < ordered.length; i++) if (activeFlags[i]) finalUnits.push(ordered[i]);
    const finalRaw = makeRaw(finalUnits);
    const P = compile(finalRaw);
    if (P.hasCastle && hasInvalidCastleTile(P)) continue;
    if (!isSolved(P, sampled.edges)) continue;

    // Verify all selected elements and requested sub-options survived pruning
    const present = new Set(finalUnits.map((u) => u.family));
    const allPresent = active.every((el) => present.has(el)) && recipeMatchesPuzzle(recipe, P);
    if (!allPresent) continue;

    const sol = verifyUniqueSolution(P, 200000, provedSol);
    if (!sol) continue;

    const rated = pass2.cachedRated || rate(P);
    if (!rated.solved) continue;

    const necessityOk = !needsHybridCheck || checkHybridNecessity(P, rand, { maxNodes: 25000, knownSolE: sol.e });
    const puz = attachPuzzleMeta(P, sol, rated);

    if (necessityOk && (!wantTier || rated.tier === wantTier)) {
      return { puzzle: puz, exact: true, fallbackReason: null, attempts, elapsedMs: Date.now() - tStart, error: null };
    }
    considerFallback(puz, necessityOk ? 2 : 1);
  }

  const fallbackReason = !bestFallback ? null
    : (wantTier && bestFallback.tier !== wantTier ? 'tier' : 'necessity');
  return { puzzle: bestFallback, exact: false, fallbackReason, attempts, elapsedMs: Date.now() - tStart, error: null };
}
