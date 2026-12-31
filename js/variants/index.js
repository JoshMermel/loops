// Central registry of single-loop puzzle variant modules (no DOM, no import cycles).
// Each variant module's descriptor object is its primary public surface; internal helpers stay module-private.
// Fixed priority order determines solving-guide link priority and hint clue-label precedence:
//   Corral -> Castle Wall -> Mid-loop -> Slitherlink -> Inside/Outside -> Myopia -> Geradeweg -> Shingoki -> Balance -> Region Visits -> Detour
//
// When adding a new variant:
//   1. Export a core/display descriptor in `<id>.js` and register it in VARIANTS & VARIANTS_CANONICAL;
//      put worker-only rules, explainers, and lookahead helpers in `<id>_rules.js` and register in `rules_index.js`.
//   2. Wire its fast-path CSR wakeups / worklist into js/logic.js (propagate), js/imagine.js (isFrontierEdge),
//      and js/generator.js (STYLE_DISPATCH).

/**
 * Contract implemented by each variant descriptor in `js/variants/*.js` (enforced in `tests/variants.test.mjs`).
 * @typedef {Object} VariantDescriptor
 * @property {string} id
 * @property {string} name
 * @property {string} field - Raw puzzle array/field name (e.g. `'slither'`, `'corral'`).
 * @property {string} ruleFlag - Rule filter flag set on `RULES` entries (e.g. `'slitherOnly'`).
 * @property {string} closeInfoKey - Key used in `firstUnsatisfied*OnClose` info objects.
 * @property {(P: CompiledPuzzle) => boolean} active
 * @property {(compiled: CompiledPuzzle, raw: Object) => void} compile
 * @property {(raw: Object) => string[]} serialize
 * @property {(tok: string, parts: string[], target: Object) => boolean} parseToken
 * @property {(P: CompiledPuzzle, t: Function) => boolean} symmetry
 * @property {(raw: Object, rotated: Object) => void} rotateCW
 * @property {(P: CompiledPuzzle, st: Object) => boolean} isSatisfied
 * @property {(P: CompiledPuzzle, marks: Marks, info: Object) => Array} clueStates
 * @property {(P: CompiledPuzzle, st: Object, edgeMarks: Uint8Array) => void} autoX
 * @property {Array<Object>} rules - Worker-only (`*_rules.js`).
 * @property {(P: CompiledPuzzle, st: Object, closingEdge: number) => number} firstUnsatisfiedOnClose - Worker-only (`*_rules.js`).
 * @property {(rule: Object, P: CompiledPuzzle, sets: Array, info: Object, ctx: Object) => ?Object} explain - Worker-only (`*_rules.js`).
 * @property {(ruleId: string, info: Object, ctx: Object) => ?string} describeChainStep - Worker-only (`*_rules.js`).
 * @property {(P: CompiledPuzzle, info: Object, ctx: Object) => ?{ label: string, shortLabel?: string, cells?: number[], faces?: Object }} describeCloseTarget - Worker-only (`*_rules.js`).
 * @property {(P: CompiledPuzzle, info: Object, ctx: Object) => ?string} describeBroke - Worker-only (`*_rules.js`).
 * @property {(P: CompiledPuzzle) => boolean} preservesSymmetry
 * @property {{ id: string, title: string }} docSection - Worker/CLI-only (`*_rules.js`).
 * @property {string} badKeyPrefix
 * @property {'face'|'overlay'} renderLayer
 * @property {Function} renderBoard
 * @property {Function} renderPrint
 * @property {Function} renderDoc - Worker/CLI-only (`*_rules.js`).
 * @property {string} auditLabel - Worker/CLI-only (`*_rules.js`).
 * @property {number} auditSeed - Worker/CLI-only (`*_rules.js`).
 * @property {string} stateKey
 * @property {string} helpCardId
 * @property {string} helpClause
 * @property {string} guideAnchor
 * @property {Function} [shadeAnchors] - Optional Inside/Outside Auto-Shade anchor hook.
 * @property {Function} [faceParityCopy] - Optional `explain.js` face-parity copy hook.
 * @property {Function} [describeParityLink] - Optional `explain.js` parity-link prose hook.
 * @property {Function} [auditRaw] - Optional raw-puzzle invariant check in `audit_books.mjs`.
 * @property {Function} [auditCompiled] - Optional compiled-puzzle invariant check in `audit_books.mjs`.
 * @property {Function} [auditPreVoid] - Optional pre-void check in `audit_books.mjs`.
 * @property {boolean} [autoXIterative] - True if Auto-X requires fixed-point iteration.
 * @property {(P: CompiledPuzzle, i: number) => boolean} [hasVertexClueAt] - Optional vertex-clue guard (`clues.js`/`print.js`).
 * @property {(P: CompiledPuzzle, u: number) => boolean} [occupiesVoidCell] - Optional hook returning true when void vertex `u` belongs to this variant rather than a plain cutout.
 * @property {(P: CompiledPuzzle, i: number) => boolean} [suppressFocusRing] - Optional `clues.js` focus-ring suppression.
 * @property {(P: CompiledPuzzle, info: Object) => ?string} [hintClueLabel] - Optional `helptext.js` hint label override.
 * @property {(P: CompiledPuzzle, info: Object) => boolean} [hasHintClue] - Optional `helptext.js` hint-clue detector.
 */
import { corralVariant } from './corral.js';
import { castlewallVariant } from './castlewall.js';
import { midloopVariant } from './midloop.js';
import { slitherlinkVariant } from './slitherlink.js';
import { inoutVariant } from './inout.js';
import { myopiaVariant } from './myopia.js';
import { geradewegVariant } from './geradeweg.js';
import { shingokiVariant } from './shingoki.js';
import { balanceVariant } from './balance.js';
import { regionVisitsVariant } from './regionvisits.js';
import { detourVariant } from './detour.js';
import { blockSlitherVariant } from './blockslither.js';
import { dotchiVariant } from './dotchi.js';
import { waterwalkVariant } from './waterwalk.js';
import { vslitherVariant } from './vslither.js';
import { mukkonnVariant } from './mukkonn.js';
import { maxiloopVariant } from './maxiloop.js';
import { switchbackVariant } from './switchback.js';
import { innieOutieVariant } from './innieoutie.js';
import { turncoatVariant } from './turncoat.js';
import { corridorElbowVariant } from './corridorelbow.js';

export const VARIANTS = Object.freeze([
  corralVariant,
  castlewallVariant,
  midloopVariant,
  slitherlinkVariant,
  vslitherVariant,
  inoutVariant,
  myopiaVariant,
  geradewegVariant,
  shingokiVariant,
  balanceVariant,
  regionVisitsVariant,
  detourVariant,
  blockSlitherVariant,
  dotchiVariant,
  waterwalkVariant,
  mukkonnVariant,
  maxiloopVariant,
  switchbackVariant,
  innieOutieVariant,
  turncoatVariant,
  corridorElbowVariant,
]);

/** Canonical CSV / symmetryKey / RULES registration order (preserves exact hashes & rule tie-breaks). */
export const VARIANTS_CANONICAL = Object.freeze([
  slitherlinkVariant,
  midloopVariant,
  castlewallVariant,
  corralVariant,
  inoutVariant,
  myopiaVariant,
  geradewegVariant,
  shingokiVariant,
  balanceVariant,
  regionVisitsVariant,
  detourVariant,
  blockSlitherVariant,
  dotchiVariant,
  waterwalkVariant,
  vslitherVariant,
  mukkonnVariant,
  maxiloopVariant,
  switchbackVariant,
  innieOutieVariant,
  turncoatVariant,
  corridorElbowVariant,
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

/** True if intersection `i` carries a circle or any active variant's vertex/tile clue. */
export function hasAnyVertexClue(P, i) {
  if (!P || i < 0 || i >= P.N) return false;
  if (P.clue[i] !== 0) return true;
  for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
    const v = VARIANTS_CANONICAL[vi];
    if (v.hasVertexClueAt && v.active(P) && v.hasVertexClueAt(P, i)) return true;
  }
  return false;
}
