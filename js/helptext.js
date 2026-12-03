// Pure UI text & visibility helpers for the Help modal and Hint legend (no DOM).
// Driven by the central variant registry in `js/variants/index.js`.
import { VARIANTS, activeVariants } from './variants/index.js';

function joinClauses(clauses) {
  if (clauses.length <= 1) return clauses[0] || '';
  if (clauses.length === 2) return `${clauses[0]} and ${clauses[1]}`;
  return `${clauses.slice(0, -1).join(', ')}, and ${clauses[clauses.length - 1]}`;
}

/**
 * Compute all dynamic content and visibility flags for the Help modal from compiled puzzle `P` (or null).
 * Returns `{ introHtml, cards, fullCard, controls, guideHref }`.
 */
export function buildHelpModel(P) {
  const active = activeVariants(P);
  const hasVariant = active.length > 0;
  const hasClues = !P || Boolean(P.clues && P.clues.length > 0);
  const hasGray = Boolean(P && P.grays && P.grays.length > 0);
  const isFull = Boolean(P && P.fullBoard);
  const hasGivens = Boolean(P && P.hasGivens);
  const hasPlainVoids = Boolean(P && P.voids && P.voids.some((v) => !(P.hasInout && P.inoutVoidMask[v.r * P.cols + v.c])));
  const hasBlocked = Boolean((P && P.hasCastle) || hasPlainVoids);

  // Compose one intro sentence from the active non-family modifiers and variant clauses
  const clauses = [];
  if (isFull && hasClues) {
    const inter = hasBlocked ? '<b>every open intersection</b>' : '<b>every intersection</b>';
    clauses.push(`visiting ${inter} and ${hasVariant ? 'every Masyu circle' : 'every circle'}`);
  } else if (isFull) {
    clauses.push(hasBlocked ? 'visiting <b>every open intersection</b>' : 'visiting <b>every intersection</b>');
  } else if (hasClues) {
    clauses.push(hasVariant ? 'visiting every Masyu circle' : 'visiting every circle');
  }
  for (let i = 0; i < active.length; i++) {
    clauses.push(active[i].helpClause);
  }
  if (hasGivens) {
    const hasGivenLines = P.givens.some((g) => g.v === 1);
    const hasWalls = P.givens.some((g) => g.v === 0);
    if (hasGivenLines && hasWalls) clauses.push('respecting all pre-filled segments and walls');
    else if (hasGivenLines) clauses.push('respecting all pre-filled segments');
    else if (hasWalls) clauses.push('respecting all permanent walls');
  }
  if (hasPlainVoids) {
    clauses.push('avoiding the cutout holes');
  }

  const optionalTail = (!isFull && !hasVariant) ? ' Empty intersections are optional.' : '';
  const introHtml = `Draw <b>one single closed loop</b> along the grid lines ${joinClauses(clauses)}, with no crossings or branches.${optionalTail}`;

  // Card visibility map (DOM element id -> visible boolean)
  const cards = {
    'help-card-white': hasClues,
    'help-card-black': hasClues,
    'help-card-gray': hasGray,
    'help-card-full': isFull,
    'help-card-voids': hasPlainVoids,
  };
  for (let i = 0; i < VARIANTS.length; i++) {
    const v = VARIANTS[i];
    cards[v.helpCardId] = v.active(P);
  }

  let fullCard = null;
  if (isFull) {
    const hasGivenLines = Boolean(hasGivens && P.givens.some((g) => g.v === 1));
    const hasWalls = Boolean(hasGivens && P.givens.some((g) => g.v === 0));
    const givenNote = hasGivenLines && hasWalls
      ? 'Dark pre-filled segments and bold <b>✕</b> walls are permanent givens.'
      : hasGivenLines
        ? 'Dark pre-filled segments are permanent givens.'
        : 'Bold <b>✕</b> walls are permanent givens.';
    fullCard = {
      title: hasGivens ? 'Hamilton cycle & givens' : 'Hamilton cycle',
      descHtml: hasGivens
        ? `The loop must visit <b>every</b> intersection dot — none may be left empty. ${givenNote}`
        : 'The loop must visit <b>every</b> intersection dot — none may be left empty.',
      okText: hasGivens ? '✓ Every dot + givens' : '✓ Visits every dot',
      showGiven: hasGivenLines,
      showWall: hasWalls,
    };
  }

  const controls = {
    'help-ctrl-gray': hasGray,
    'help-ctrl-voids': hasPlainVoids,
  };

  // Guide link priority: VARIANTS order (Corral -> Castle Wall -> Mid-loop -> Slitherlink),
  // then Gray circles -> Hamilton cycle -> Swiss cheese -> top of guide
  let hash = '';
  for (let i = 0; i < active.length; i++) {
    if (active[i].guideAnchor) { hash = active[i].guideAnchor; break; }
  }
  if (!hash) {
    hash = hasGray ? '#variant-gray' : isFull ? '#variant-full' : hasPlainVoids ? '#variant-swiss' : '';
  }

  return { introHtml, cards, fullCard, controls, guideHref: `docs/how_to_solve.html${hash}` };
}

/**
 * Determine the legend label for highlighted clue cells/faces in a Hint step.
 * Precedence: face clues first, then vertex-clue variants in `VARIANTS` order (Castle Wall, Mid-loop),
 * collapsing to `'the clues'` whenever multiple clue types are highlighted together.
 */
export function hintClueLabel(P, rule, roles, activeFaces) {
  const hasClueFaces = Boolean(activeFaces && activeFaces.clue && activeFaces.clue.length);
  if (hasClueFaces) {
    return roles && roles.clue && roles.clue.length ? 'the clues' : 'the clue';
  }
  const hasCircleClue = Boolean(roles && roles.clue && P && roles.clue.some((i) => P.clue[i] !== 0));
  let firstLabel = null;
  let matchCount = 0;
  for (let i = 0; i < VARIANTS.length; i++) {
    const v = VARIANTS[i];
    if (v.hasHintClue && v.hasHintClue(P, rule || '', roles)) {
      if (!firstLabel) firstLabel = v.hintClueLabel;
      matchCount++;
    }
  }
  if (matchCount === 0) return null;
  if (matchCount > 1 || hasCircleClue) return 'the clues';
  return firstLabel;
}
