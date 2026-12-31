// Worker/solver-only variant registry that attaches every variant's split rule/explainer
// bundle (`*_rules.js`) onto the lean startup descriptors from `js/variants/index.js`.
// Keep startup/UI modules importing from `./index.js` so worker-only rules and
// explainers are never downloaded or parsed on initial page load.
import { VARIANTS_CANONICAL } from './index.js';
import { slitherlinkRules } from './slitherlink_rules.js';
import { midloopRules } from './midloop_rules.js';
import { castlewallRules } from './castlewall_rules.js';
import { corralRules } from './corral_rules.js';
import { inoutRules } from './inout_rules.js';
import { myopiaRules } from './myopia_rules.js';
import { geradewegRules } from './geradeweg_rules.js';
import { shingokiRules } from './shingoki_rules.js';
import { balanceRules } from './balance_rules.js';
import { regionVisitsRules } from './regionvisits_rules.js';
import { detourRules } from './detour_rules.js';
import { blockSlitherRules } from './blockslither_rules.js';
import { dotchiRules } from './dotchi_rules.js';
import { waterwalkRules } from './waterwalk_rules.js';
import { vslitherRules } from './vslither_rules.js';
import { mukkonnRules } from './mukkonn_rules.js';
import { maxiloopRules } from './maxiloop_rules.js';
import { switchbackRules } from './switchback_rules.js';
import { innieOutieRules } from './innieoutie_rules.js';
import { turncoatRules } from './turncoat_rules.js';
import { corridorElbowRules } from './corridorelbow_rules.js';

const RULE_BUNDLES = new Map([
  ['slitherlink', slitherlinkRules],
  ['midloop', midloopRules],
  ['castlewall', castlewallRules],
  ['corral', corralRules],
  ['inout', inoutRules],
  ['myopia', myopiaRules],
  ['geradeweg', geradewegRules],
  ['shingoki', shingokiRules],
  ['balance', balanceRules],
  ['regionVisits', regionVisitsRules],
  ['detour', detourRules],
  ['blockslither', blockSlitherRules],
  ['dotchi', dotchiRules],
  ['waterwalk', waterwalkRules],
  ['vslither', vslitherRules],
  ['mukkonn', mukkonnRules],
  ['maxiloop', maxiloopRules],
  ['switchback', switchbackRules],
  ['innieoutie', innieOutieRules],
  ['turncoat', turncoatRules],
  ['corridorelbow', corridorElbowRules],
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
