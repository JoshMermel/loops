// Worker/solver-only variant registry that attaches split rule/explainer bundles
// (`*_rules.js`) onto the lean startup descriptors from `js/variants/index.js`.
// Keep startup/UI modules importing from `./index.js` so worker-only rules and
// explainers are never downloaded or parsed on initial page load.
import { VARIANTS_CANONICAL } from './index.js';
import { slitherlinkRules } from './slitherlink_rules.js';
import { blockSlitherRules } from './blockslither_rules.js';
import { castlewallRules } from './castlewall_rules.js';
import { corralRules } from './corral_rules.js';

const RULE_BUNDLES = new Map([
  ['slitherlink', slitherlinkRules],
  ['blockslither', blockSlitherRules],
  ['castlewall', castlewallRules],
  ['corral', corralRules],
]);

/** Canonical variant descriptors with full worker-only rule & explainer hooks attached. */
export const VARIANTS_WITH_RULES = Object.freeze(
  VARIANTS_CANONICAL.map((v) => {
    const extra = RULE_BUNDLES.get(v.id);
    return extra ? Object.freeze({ ...v, ...extra }) : v;
  }),
);

/** Look up a full variant descriptor (including split rules/explainers) by `id`. */
export function variantWithRulesById(id) {
  for (let i = 0; i < VARIANTS_WITH_RULES.length; i++) {
    if (VARIANTS_WITH_RULES[i].id === id) return VARIANTS_WITH_RULES[i];
  }
  return null;
}
