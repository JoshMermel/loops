// Central registry of single-loop puzzle variant modules (no DOM, no import cycles).
// Fixed priority order determines solving-guide link priority and hint clue-label precedence:
//   Corral -> Castle Wall -> Mid-loop -> Slitherlink -> Inside/Outside -> Myopia
import { corralVariant } from './corral.js';
import { castlewallVariant } from './castlewall.js';
import { midloopVariant } from './midloop.js';
import { slitherlinkVariant } from './slitherlink.js';
import { inoutVariant } from './inout.js';
import { myopiaVariant } from './myopia.js';

export const VARIANTS = Object.freeze([
  corralVariant,
  castlewallVariant,
  midloopVariant,
  slitherlinkVariant,
  inoutVariant,
  myopiaVariant,
]);

/** Canonical CSV / symmetryKey / RULES registration order (preserves exact hashes & rule tie-breaks). */
export const VARIANTS_CANONICAL = Object.freeze([
  slitherlinkVariant,
  midloopVariant,
  castlewallVariant,
  corralVariant,
  inoutVariant,
  myopiaVariant,
]);

/** Return the ordered list of variant descriptors active on puzzle `P`. */
export function activeVariants(P) {
  if (!P) return [];
  const out = [];
  for (let i = 0; i < VARIANTS.length; i++) {
    if (VARIANTS[i].active(P)) out.push(VARIANTS[i]);
  }
  return out;
}

/** Look up a variant descriptor by its `id`, or null if unknown. */
export function variantById(id) {
  for (let i = 0; i < VARIANTS.length; i++) {
    if (VARIANTS[i].id === id) return VARIANTS[i];
  }
  return null;
}
