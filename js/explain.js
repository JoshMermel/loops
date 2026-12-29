// Turns a step of the human-style solver (js/rating.js) into something the Hint button can show:
// a clear English sentence, the cells to look at (by role), and the ghost marks to draw on the board.
// Worker-only coordinator: delegates per-family explanations to js/explain/*.js and variant hooks.
import { edgeCells } from './logic.js';
import { ruleLabel } from './rating.js';
import { VARIANTS_WITH_RULES as VARIANTS_CANONICAL } from './variants/rules_index.js';
import { explainHybridStep } from './variants/hybrids.js';
import { cellName, edgeName, faceName, describeMarks } from './hintcheck.js';
import { joinList, makeAnnotator, normalizeBadges, targetsOf } from './explain/shared.js';
import { explainMasyuStep } from './explain/masyu.js';
import { explainTopologyStep } from './explain/topology.js';
import { explainParityStep } from './explain/parity.js';
import { explainImagineStep } from './explain/imagine.js';

export { describeMarks, targetsOf };

/**
 * Explain one solver step `{ rule, tier, weight, sets, info }` from position `st`.
 * Returns `{ rule, tier, weight, text, nudge, roles, nudgeRoles, targets, chain, faces }`.
 */
export function explainStep(P, step, st = null) {
  const { rule, tier, weight, sets, info = {} } = step;
  const targets = targetsOf(sets);
  const roles = { clue: [], area: [], focus: [], problem: [], exit: [], path: [] };
  const nudgeRoles = { clue: [], area: [], focus: [], problem: [], exit: [], path: [] };
  const chain = [];
  const ann = makeAnnotator(P);
  const uniq = (arr) => [...new Set(arr.filter((v) => v >= 0))];

  const ctx = { rule, info, targets, roles, nudgeRoles, chain, ann, st };
  let res = explainMasyuStep(P, ctx)
    || explainTopologyStep(P, ctx)
    || explainParityStep(P, ctx)
    || explainImagineStep(P, ctx);

  if (!res) {
    const vFaces = { in: [], out: [], clue: [], focus: [] };
    const vHelpers = { cellName, faceName, edgeName, joinList, describeMarks, roles, nudgeRoles, chain, faces: vFaces, st, ann };
    const hExp = explainHybridStep(P, { rule, info, targets }, vHelpers);
    if (hExp) {
      if (hExp.roles) {
        roles.clue.push(...hExp.roles.clue);
        roles.focus.push(...hExp.roles.focus);
        roles.path.push(...hExp.roles.path);
        if (hExp.roles.clueFaces?.length) vFaces.clue.push(...hExp.roles.clueFaces);
        if (hExp.roles.focusFaces?.length) vFaces.focus.push(...hExp.roles.focusFaces);
      }
      if (hExp.nudgeRoles) {
        nudgeRoles.clue.push(...hExp.nudgeRoles.clue);
        nudgeRoles.focus.push(...hExp.nudgeRoles.focus);
      }
      res = {
        text: hExp.text,
        nudge: hExp.nudge,
        faces: (vFaces.focus.length || vFaces.clue.length) ? vFaces : null,
      };
    } else {
      for (let vi = 0; vi < VARIANTS_CANONICAL.length; vi++) {
        const exp = VARIANTS_CANONICAL[vi].explain?.(P, { rule, info, targets }, vHelpers);
        if (!exp) continue;
        const areaCells = exp.area || info.area;
        if (areaCells && areaCells.length) {
          roles.area.push(...areaCells);
          nudgeRoles.area.push(...areaCells);
        }
        const resolvedFaces = exp.faces || ((vFaces.focus.length || vFaces.clue.length) ? vFaces : null);
        const hasExpFaces = Boolean(exp.faces && (
          (exp.faces.focus && exp.faces.focus.length)
          || (exp.faces.clue && exp.faces.clue.length)
          || (exp.faces.nudgeFocus && exp.faces.nudgeFocus.length)
        ));
        const needFocus = !nudgeRoles.focus.length && !nudgeRoles.clue.length && !nudgeRoles.area.length && !vFaces.focus.length && !vFaces.clue.length && !hasExpFaces;
        if (needFocus) {
          for (const x of [...targets.segOn, ...targets.segOff]) {
            const [a, b] = edgeCells(P, x);
            nudgeRoles.focus.push(a, b);
          }
        }
        res = { text: exp.text, nudge: exp.nudge, faces: resolvedFaces };
        break;
      }
    }
    if (!res) {
      for (const x of [...targets.segOn, ...targets.segOff]) {
        const [a, b] = edgeCells(P, x);
        nudgeRoles.focus.push(a, b);
      }
      res = {
        nudge: `Look at the highlighted area (${ruleLabel(rule)}).`,
        text: `${ruleLabel(rule)}: ${describeMarks(P, targets)}.`,
        faces: null,
      };
    }
  }

  for (const k of Object.keys(roles)) {
    roles[k] = uniq(roles[k]);
    nudgeRoles[k] = uniq(nudgeRoles[k]);
  }
  const norm = normalizeBadges(res.text || '', res.nudge || '', ann.list());
  const annotations = norm.annotations;
  return {
    rule,
    tier,
    weight,
    text: norm.text,
    nudge: norm.nudge,
    roles,
    nudgeRoles,
    targets,
    chain: uniq(chain),
    faces: res.faces ?? null,
    ...(res.hyp ? { hyp: res.hyp } : {}),
    ...(res.proofBounds ? { proofBounds: res.proofBounds } : {}),
    ...(res.checker ? { checker: true } : {}),
    ...(annotations ? { annotations } : {}),
    ...(res.hypText ? { hypText: res.hypText } : {}),
    ...(res.hypAnnotations ? { hypAnnotations: res.hypAnnotations } : {}),
    ...(res.flowArrows && res.flowArrows.length ? { flowArrows: res.flowArrows } : {}),
  };
}
