// Single source of truth for shipped book recipes, manifest hierarchy, and library pool jobs.
// Consumed by `tools/build_all_books.mjs`, `tools/fill_pools.mjs`, and `tests/books.test.mjs`.

const FAMILY_ICONS = {
  Masyu: '⚪',
  Slitherlink: '🔢',
  'Mid-loop': '🎯',
  'Castle Wall': '🏰',
  Corral: '🐄',
  'Simple Loop': '🔁',
  Myopia: '↔️',
};
const FAMILY_ORDER = Object.keys(FAMILY_ICONS);
const HYBRID_PAIR_BLURBS = {
  'Masyu + Simple Loop': 'Masyu circles on a loop that must visit every dot on the grid.',
  'Slitherlink + Masyu': 'Numbered squares and Masyu circles sharing one single closed loop.',
  'Slitherlink + Simple Loop': 'Slitherlink numbers on a Simple Loop that visits every single dot.',
  'Mid-loop + Masyu': 'Teal midpoint dots and Masyu circles sharing one single closed loop.',
  'Mid-loop + Slitherlink': 'Teal midpoint dots and numbered Slitherlink squares sharing one single closed loop.',
  'Mid-loop + Simple Loop': 'Teal midpoint dots on a Simple Loop that visits every single dot.',
  'Castle Wall + Masyu': 'Castle Wall inside/outside blocks and arrows paired with Masyu circles.',
  'Castle Wall + Slitherlink': 'Castle Wall blocks and arrows paired with numbered Slitherlink squares.',
  'Castle Wall + Mid-loop': 'Castle Wall blocks and arrows paired with Mid-loop teal midpoint dots.',
  'Castle Wall + Simple Loop': 'Castle Wall blocks and arrows on a loop that must visit every remaining dot.',
  'Corral + Masyu': 'Corral sightline numbers paired with Masyu circles.',
  'Corral + Slitherlink': 'Circled Corral sightline numbers paired with plain Slitherlink edge counts.',
  'Corral + Mid-loop': 'Corral sightline numbers paired with teal Mid-loop midpoint dots.',
  'Corral + Castle Wall': 'Corral sightline numbers paired with Castle Wall blocks and arrows.',
  'Corral + Simple Loop': 'Corral sightline numbers on a Simple Loop visiting every dot.',
  'Myopia + Masyu': 'Myopia closest-segment arrows paired with Masyu circles.',
  'Myopia + Slitherlink': 'Myopia arrows paired with Slitherlink edge-count numbers on disjoint squares.',
  'Myopia + Mid-loop': 'Myopia arrows paired with teal Mid-loop midpoint dots.',
  'Myopia + Castle Wall': 'Myopia arrows paired with Castle Wall blocks and arrows.',
  'Myopia + Corral': 'Myopia closest-segment arrows paired with circled Corral sightline numbers.',
  'Myopia + Simple Loop': 'Myopia arrows on a Simple Loop visiting every dot.',
};

function hybridsSubFor(family) {
  const subs = {};
  for (const other of FAMILY_ORDER) {
    if (other === family) continue;
    const blurb = HYBRID_PAIR_BLURBS[`${family} + ${other}`] || HYBRID_PAIR_BLURBS[`${other} + ${family}`];
    subs[other] = {
      icon: `${FAMILY_ICONS[family]}${FAMILY_ICONS[other]}`,
      title: `${family} + ${other}`,
      blurb,
    };
  }
  return {
    icon: '🔀',
    blurb: `${family} combined with another loop puzzle family — every puzzle genuinely needs both.`,
    subs,
  };
}

export const MANIFEST_META = {
  default: 'intro-masyu',
  groups: [
    {
      name: 'Start here',
      icon: '🌱',
      blurb: 'Small Beginner warm-ups to learn Masyu, Slitherlink, Mid-loop, Castle Wall, Corral, Myopia, and Simple Loop.',
    },
    {
      name: 'Masyu',
      icon: '⚪',
      blurb: 'Classic Masyu by size, plus Bonus themes and two-family Hybrids.',
      subs: {
        Classic: {
          icon: '📚',
          blurb: 'Standard Masyu boards by size, from 8×8 up to full-page 16×24.',
          subs: {
            '8×8': { icon: '8️⃣', blurb: 'Compact boards across all four difficulties.' },
            '12×12': { icon: '🔷', blurb: 'Classic boards across all four difficulties.' },
            '16×16': { icon: '🟦', blurb: 'Big square boards across all four difficulties.' },
            '12×20': { icon: '📏', blurb: 'Tall magazine-page boards across all four difficulties.' },
            '16×24': { icon: '📄', blurb: 'Full-page 2:3 boards across all four difficulties.' },
          },
        },
        Bonus: { icon: '🎁', blurb: 'Themed variations with the same Masyu rules.' },
        Hybrids: hybridsSubFor('Masyu'),
      },
    },
    {
      name: 'Slitherlink',
      icon: '🔢',
      blurb: 'Classic Slitherlink by size & difficulty, plus Bonus themes and Hybrids.',
      subs: {
        Classic: {
          icon: '📚',
          blurb: 'Standard Slitherlink boards by size (counted in numbered squares), from 7×7 up to full-page 16×24.',
          subs: {
            '7×7': { icon: '7️⃣', blurb: 'Compact 7×7-square boards across all four difficulties.' },
            '10×10': { icon: '🔟', blurb: 'Classic 10×10-square boards across all four difficulties.' },
            '12×12': { icon: '🔷', blurb: 'Big 12×12-square boards across all four difficulties.' },
            '10×16': { icon: '📏', blurb: 'Tall magazine-page 10×16-square boards across all four difficulties.' },
            '16×24': { icon: '📄', blurb: 'Full-page 2:3 16×24-square boards across all four difficulties.' },
          },
        },
        Bonus: { icon: '🎁', blurb: 'Themed variations with the same Slitherlink rules.' },
        Hybrids: hybridsSubFor('Slitherlink'),
      },
    },
    {
      name: 'Mid-loop',
      icon: '🎯',
      blurb: 'Pass straight through every teal dot at the exact midpoint of its straight loop segment — Classic, Bonus, and Hybrids.',
      subs: {
        Classic: {
          icon: '📚',
          blurb: 'Standard Mid-loop boards by size, from 7×7 up to tall 10×16.',
          subs: {
            '7×7': { icon: '7️⃣', blurb: 'Compact 7×7 boards across all four difficulties.' },
            '10×10': { icon: '🔟', blurb: 'Classic 10×10 boards across all four difficulties.' },
            '12×12': { icon: '🔷', blurb: 'Big 12×12 boards across all four difficulties.' },
            '10×16': { icon: '📏', blurb: 'Tall magazine-page 10×16 boards across all four difficulties.' },
          },
        },
        Bonus: { icon: '🎁', blurb: 'Themed variations with the same Mid-loop rules.' },
        Hybrids: hybridsSubFor('Mid-loop'),
      },
    },
    {
      name: 'Castle Wall',
      icon: '🏰',
      blurb: 'Keep white walls inside the loop, black walls outside, and match every directional segment count — Classic, Bonus, and Hybrids.',
      subs: {
        Classic: {
          icon: '📚',
          blurb: 'Standard Castle Wall boards by size, from 7×7 up to tall 10×16.',
          subs: {
            '7×7': { icon: '7️⃣', blurb: 'Compact 7×7 boards across all four difficulties.' },
            '10×10': { icon: '🔟', blurb: 'Classic 10×10 boards across all four difficulties.' },
            '12×12': { icon: '🔷', blurb: 'Big 12×12 boards across all four difficulties.' },
            '10×16': { icon: '📏', blurb: 'Tall magazine-page 10×16 boards across all four difficulties.' },
          },
        },
        Bonus: { icon: '🎁', blurb: 'Themed variations with the same Castle Wall rules.' },
        Hybrids: hybridsSubFor('Castle Wall'),
      },
    },
    {
      name: 'Corral',
      icon: '🐄',
      blurb: 'Keep every circled number strictly inside the loop so it sees that many inside squares orthogonally (also known as Bag / Cave).',
      subs: {
        Classic: {
          icon: '📚',
          blurb: 'Standard Corral boards by size (counted in squares), from 7×7 up to tall 10×16.',
          subs: {
            '7×7': { icon: '7️⃣', blurb: 'Compact 7×7-square boards across all four difficulties.' },
            '10×10': { icon: '🔟', blurb: 'Classic 10×10-square boards across all four difficulties.' },
            '12×12': { icon: '🔷', blurb: 'Big 12×12-square boards across all four difficulties.' },
            '10×16': { icon: '📏', blurb: 'Tall magazine-page 10×16-square boards across all four difficulties.' },
          },
        },
        Bonus: { icon: '🎁', blurb: 'Inside, Outside, and Gray Corral variations (24-puzzle tasting books).' },
        Hybrids: hybridsSubFor('Corral'),
      },
    },
    {
      name: 'Simple Loop',
      icon: '🔁',
      blurb: 'Visit every single dot on the grid — Classic givens, Bonus themes, and Hybrids.',
      subs: {
        Classic: {
          icon: '📚',
          blurb: 'Visit every dot on an 8×8 grid guided by given lines, given walls, or both.',
        },
        Bonus: {
          icon: '🎁',
          blurb: 'Themed Simple Loop variations: Swiss cheese and Symmetry.',
        },
        Hybrids: hybridsSubFor('Simple Loop'),
      },
    },
    {
      name: 'Myopia',
      icon: '↔️',
      blurb: 'Arrows inside squares point toward the closest orthogonal loop segment(s).',
      subs: {
        Classic: {
          icon: '📚',
          blurb: 'Standard Myopia boards across four sizes (8×8, 10×10, 12×12, 10×16) and four difficulties.',
          subs: {
            '8×8': { icon: '8️⃣', blurb: 'Compact 8×8 Myopia boards across all four difficulties.' },
            '10×10': { icon: '🔟', blurb: 'Classic 10×10 Myopia boards with room for longer sightlines and 4-way ties.' },
            '12×12': { icon: '🔷', blurb: 'Medium-large 12×12 Myopia boards across all four difficulties.' },
            '10×16': { icon: '📏', blurb: 'Tall magazine-page 10×16 Myopia boards across all four difficulties.' },
          },
        },
        Bonus: {
          icon: '✨',
          blurb: 'Special Myopia themes: Single arrows, Ties only, Symmetry, Skyscraper, and Swiss cheese.',
        },
        Hybrids: hybridsSubFor('Myopia'),
      },
    },
    {
      name: 'Labs',
      icon: '🧪',
      blurb: 'Curated spotlight loop genres — each with a Beginner intro and a full 8×8 book.',
      subs: {
        Geradeweg: {
          icon: '📏',
          blurb: 'Every circled number gives the exact length of its straight loop segment — and if the loop turns there, both arms must have that length.',
        },
        Shingoki: {
          icon: '🚦',
          blurb: 'Go straight through white numbered circles and turn 90° at black numbered circles — each number is the sum of its two straight arms.',
        },
        'Balance Loop': {
          icon: '⚖️',
          blurb: 'Match equal straight arms at white circles and unequal arms at black circles (going straight or turning 90°); numbers give the sum of both arms.',
        },
        'Entry-Exit': {
          icon: '🚪',
          blurb: 'Visit every dot in one single loop, entering and exiting every region exactly once (2 border crossings per room).',
        },
        'Double Back': {
          icon: '➿',
          blurb: 'Visit every dot in one single loop, entering and exiting every region exactly twice (4 border crossings per room).',
        },
        Detour: {
          icon: '↪️',
          blurb: 'Visit every dot in one single loop; each corner number counts the exact number of 90° turns the loop makes inside that region.',
        },
        Uchisoto: {
          icon: '◐',
          blurb: 'Created by Naoki Inaba — visit every dot in one single loop while keeping every IN room inside the loop and every OUT room outside.',
        },
      },
    },
  ],
};

function bandsString(b) {
  if (!b) return undefined;
  return `0:${b[0]},${b[1]}:${b[2]},${b[3]}:${b[4]},${b[5]}:${b[6]}`;
}

function bucketsFrom(needs, bands, expertPlusNeed = 0) {
  const [nB, nM, nH, nE] = needs;
  const out = {
    Beginner: bands ? { need: nB, maxScore: bands[0] } : { need: nB },
    Medium: bands ? { need: nM, minScore: bands[1], maxScore: bands[2] } : { need: nM },
    Hard: bands ? { need: nH, minScore: bands[3], maxScore: bands[4] } : { need: nH },
    Expert: bands ? { need: nE, minScore: bands[5], maxScore: bands[6] } : { need: nE },
  };
  if (expertPlusNeed > 0) out['Expert+'] = { need: expertPlusNeed };
  return out;
}

function makePoolJob({ group, pool, cols, rows, style, layout, targetMix, mixPalette, tier, total, totalTier, buckets, budgetSec, perPuzzleMs }) {
  return {
    group,
    pool,
    cols,
    rows,
    ...(style ? { style } : {}),
    ...(layout ? { layout } : {}),
    ...(targetMix ? { targetMix } : {}),
    ...(mixPalette ? { mixPalette } : {}),
    ...(tier ? { tier } : {}),
    ...(total !== undefined ? { total } : {}),
    ...(totalTier !== undefined ? { totalTier } : {}),
    ...(buckets ? { buckets } : {}),
    budgetSec,
    ...(perPuzzleMs !== undefined ? { perPuzzleMs } : {}),
  };
}

export const BOOK_RECIPES = [];
export const POOL_JOBS = [];

function addIntroBook({ id, name, label, blurb, limit = 100, pools }) {
  BOOK_RECIPES.push({
    id,
    name,
    label,
    group: 'Start here',
    glob: pools.map((p) => p.pool).join(','),
    limit,
    onlyTier: 'Beginner',
    balanceGroups: true,
    blurb,
  });
  for (const p of pools) POOL_JOBS.push(makePoolJob(p));
}

const hybridPalette = (a, b, hi = 0.72) => {
  const lo = +(1 - hi).toFixed(2);
  return [
    { mix: { [a]: hi, [b]: lo }, weight: 3 },
    { mix: { [a]: 0.5, [b]: 0.5 }, weight: 14 },
    { mix: { [a]: lo, [b]: hi }, weight: 3 },
  ];
};
const PAL_MASYU_WB = hybridPalette('W', 'B', 0.72);
const PAL_SLITHER_AB = hybridPalette('A', 'B', 0.68);
const PAL_CASTLE_WB = hybridPalette('W', 'B', 0.68);
const PAL_MYOPIA_1T = hybridPalette('One', 'Tie', 0.70);
const PAL_SIMPLE_LX = hybridPalette('L', 'X', 0.68);

function addClassicFamily({
  prefix, titlePrefix, group, style, sizes, tierBlurbs, hasExpertPlus = false,
  mixPalette = null, stratifyMix = false,
}) {
  for (const sz of sizes) {
    const { slug, dimLabel, pool, cols, rows, bands, fillGroup, budgetSec, perPuzzleMs } = sz;
    const szMix = sz.mixPalette ?? mixPalette;
    const szStrat = sz.stratifyMix ?? stratifyMix;
    const b = bands;
    const [bBlurb, mBlurb, hBlurb, eBlurb] = tierBlurbs;
    const namePfx = titlePrefix ? `${titlePrefix} ` : '';
    BOOK_RECIPES.push(
      {
        id: `${prefix}-${slug}-beginner`,
        name: `${namePfx}${dimLabel} Beginner`,
        label: 'Beginner',
        group,
        sub: 'Classic',
        sub2: dimLabel,
        glob: pool,
        limit: 500,
        onlyTier: 'Beginner',
        ...(b ? { maxScore: b[0] } : {}),
        ...(szStrat ? { stratifyMix: true } : {}),
        blurb: bBlurb,
      },
      {
        id: `${prefix}-${slug}-medium`,
        name: `${namePfx}${dimLabel} Medium`,
        label: 'Medium',
        group,
        sub: 'Classic',
        sub2: dimLabel,
        glob: pool,
        limit: 500,
        onlyTier: 'Medium',
        ...(b ? { minScore: b[1], maxScore: b[2] } : {}),
        ...(szStrat ? { stratifyMix: true } : {}),
        blurb: mBlurb,
      },
      {
        id: `${prefix}-${slug}-hard`,
        name: `${namePfx}${dimLabel} Hard`,
        label: 'Hard',
        group,
        sub: 'Classic',
        sub2: dimLabel,
        glob: pool,
        limit: 500,
        onlyTier: 'Hard',
        ...(b ? { minScore: b[3], maxScore: b[4] } : {}),
        ...(szStrat ? { stratifyMix: true } : {}),
        blurb: hBlurb,
      },
      {
        id: `${prefix}-${slug}-expert`,
        name: `${namePfx}${dimLabel} Expert`,
        label: 'Expert',
        group,
        sub: 'Classic',
        sub2: dimLabel,
        glob: pool,
        limit: 500,
        onlyTier: 'Expert',
        ...(b ? { minScore: b[5], maxScore: b[6] } : {}),
        ...(hasExpertPlus ? { expertPlus: 10 } : {}),
        ...(szStrat ? { stratifyMix: true } : {}),
        blurb: eBlurb,
      },
    );
    POOL_JOBS.push(makePoolJob({
      group: fillGroup,
      pool,
      cols,
      rows,
      style,
      ...(szMix ? { mixPalette: szMix } : {}),
      buckets: bucketsFrom([505, 505, 505, 505], b, hasExpertPlus ? 12 : 0),
      budgetSec,
      perPuzzleMs,
    }));
  }
}

function addMultiTierBook({
  id, name, label, group, sub, sub2, alsoIn, blurb,
  tiers = '50,200,200,50', bands, expertPlus, bonusPools, expertPlusPools,
  balanceGroups, interleaveGroups, maxRun, stratifyMix,
  pools,
}) {
  const tierBands = bandsString(bands);
  const glob = pools.map((p) => p.pool).join(',');
  const bonusGlob = bonusPools ? bonusPools.map((p) => p.pool).join(',') : undefined;
  BOOK_RECIPES.push({
    id,
    name,
    label,
    group,
    ...(sub ? { sub } : {}),
    ...(sub2 ? { sub2 } : {}),
    ...(alsoIn?.length ? { alsoIn } : {}),
    glob,
    tiers,
    ...(tierBands ? { tierBands } : {}),
    ...(expertPlus ? { expertPlus } : {}),
    ...(bonusGlob ? { bonusGlob, bonusCount: 10 } : {}),
    ...(balanceGroups ? { balanceGroups } : {}),
    ...(interleaveGroups ? { interleaveGroups } : {}),
    ...(maxRun ? { maxRun } : {}),
    ...(stratifyMix ? { stratifyMix } : {}),
    blurb,
  });
  for (const p of pools) {
    POOL_JOBS.push(makePoolJob({
      ...p,
      buckets: p.buckets || bucketsFrom(p.needs, bands, p.inlineExpertPlus || 0),
    }));
  }
  if (bonusPools) {
    for (const bp of bonusPools) POOL_JOBS.push(makePoolJob(bp));
  }
  if (expertPlusPools) {
    for (const ep of expertPlusPools) POOL_JOBS.push(makePoolJob(ep));
  }
}

// ============================================================ Start here (7 intro books)

addIntroBook({
  id: 'intro-masyu', name: 'Masyu intro', label: '⚪ Masyu',
  blurb: 'Small 5×5 and 6×6 Beginner Masyu warm-ups, easiest first.',
  pools: [
    { group: 'core', pool: 'intro_5x5', cols: 5, rows: 5, tier: 'Beginner', total: 55, budgetSec: 40 },
    { group: 'core', pool: 'intro_6x6', cols: 6, rows: 6, tier: 'Beginner', total: 55, budgetSec: 40 },
  ],
});
addIntroBook({
  id: 'intro-slither', name: 'Slitherlink intro', label: '🔢 Slitherlink',
  blurb: 'Small Beginner Slitherlink warm-ups, easiest first.',
  pools: [
    { group: 'intro-extra', pool: 'intro_slither_5x5', cols: 5, rows: 5, style: 'slither', tier: 'Beginner', total: 55, budgetSec: 40, perPuzzleMs: 6000 },
    { group: 'intro-extra', pool: 'intro_slither_6x6', cols: 6, rows: 6, style: 'slither', tier: 'Beginner', total: 55, budgetSec: 40, perPuzzleMs: 8000 },
  ],
});
addIntroBook({
  id: 'intro-midloop', name: 'Mid-loop intro', label: '🎯 Mid-loop',
  blurb: 'Small Beginner Mid-loop warm-ups, easiest first.',
  pools: [
    { group: 'midloop', pool: 'intro_midloop_6x6', cols: 6, rows: 6, style: 'midloop', tier: 'Beginner', total: 55, budgetSec: 40, perPuzzleMs: 6000 },
    { group: 'midloop', pool: 'intro_midloop_7x7', cols: 7, rows: 7, style: 'midloop', tier: 'Beginner', total: 55, budgetSec: 40, perPuzzleMs: 8000 },
  ],
});
addIntroBook({
  id: 'intro-castle', name: 'Castle Wall intro', label: '🏰 Castle Wall',
  blurb: 'Small 6×6 and 7×7 Beginner Castle Wall warm-ups, easiest first.',
  pools: [
    { group: 'castle-hybrids', pool: 'intro_castle_6x6', cols: 6, rows: 6, style: 'castle', buckets: { Beginner: { need: 55 } }, budgetSec: 90, perPuzzleMs: 10000 },
    { group: 'castle-hybrids', pool: 'intro_castle_7x7', cols: 7, rows: 7, style: 'castle', buckets: { Beginner: { need: 55 } }, budgetSec: 90, perPuzzleMs: 10000 },
  ],
});
addIntroBook({
  id: 'intro-corral', name: 'Corral intro', label: '🐄 Corral',
  blurb: 'Small 4×4 and 5×5-square Beginner Corral (Bag / Cave) warm-ups, easiest first.',
  pools: [
    { group: 'corral-intro', pool: 'intro_corral_5x5', cols: 5, rows: 5, style: 'corral', tier: 'Beginner', total: 55, budgetSec: 40, perPuzzleMs: 6000 },
    { group: 'corral-intro', pool: 'intro_corral_6x6', cols: 6, rows: 6, style: 'corral', tier: 'Beginner', total: 55, budgetSec: 40, perPuzzleMs: 8000 },
  ],
});
addIntroBook({
  id: 'intro-myopia', name: 'Myopia intro', label: '↔️ Myopia',
  blurb: 'Small 6×6 and 7×7 Beginner Myopia warm-ups, easiest first.',
  pools: [
    { group: 'myopia-intro', pool: 'intro_myopia_6x6', cols: 6, rows: 6, style: 'myopia', tier: 'Beginner', total: 55, budgetSec: 40, perPuzzleMs: 6000 },
    { group: 'myopia-intro', pool: 'intro_myopia_7x7', cols: 7, rows: 7, style: 'myopia', tier: 'Beginner', total: 55, budgetSec: 40, perPuzzleMs: 8000 },
  ],
});
addIntroBook({
  id: 'intro-simple', name: 'Simple Loop intro', label: '🔁 Simple Loop', limit: 100,
  blurb: 'Small Beginner Simple Loop warm-ups with given lines & walls, easiest first.',
  pools: [
    { group: 'intro-extra', pool: 'intro_ham_lines_4x6', cols: 4, rows: 6, style: 'full-lines', tier: 'Beginner', total: 18, budgetSec: 40, perPuzzleMs: 6000 },
    { group: 'intro-extra', pool: 'intro_ham_walls_4x6', cols: 4, rows: 6, style: 'full-walls', tier: 'Beginner', total: 18, budgetSec: 40, perPuzzleMs: 6000 },
    { group: 'intro-extra', pool: 'intro_ham_mixed_4x6', cols: 4, rows: 6, style: 'full-mixed', tier: 'Beginner', total: 18, budgetSec: 40, perPuzzleMs: 6000 },
    { group: 'intro-extra', pool: 'intro_ham_lines_6x6', cols: 6, rows: 6, style: 'full-lines', tier: 'Beginner', total: 18, budgetSec: 40, perPuzzleMs: 8000 },
    { group: 'intro-extra', pool: 'intro_ham_walls_6x6', cols: 6, rows: 6, style: 'full-walls', tier: 'Beginner', total: 18, budgetSec: 40, perPuzzleMs: 8000 },
    { group: 'intro-extra', pool: 'intro_ham_mixed_6x6', cols: 6, rows: 6, style: 'full-mixed', tier: 'Beginner', total: 18, budgetSec: 40, perPuzzleMs: 8000 },
  ],
});

// ============================================================ Masyu Classic, Gray, Swiss & Bonus

addClassicFamily({
  prefix: 'masyu',
  titlePrefix: '',
  group: 'Masyu',
  hasExpertPlus: true,
  tierBlurbs: [
    'Warm-up puzzles using the core circle rules.',
    'Local patterns, basic shading, and 1-step lookahead.',
    'Circle shading, topology, and short single-thread lookahead.',
    'Complex lookahead chains, plus 10 Expert+ puzzles beyond hints.',
  ],
  sizes: [
    { slug: '8x8', dimLabel: '8×8', pool: 'balanced_8x8', cols: 8, rows: 8, bands: [235, 10, 75, 30, 260, 165, 750], fillGroup: 'core', mixPalette: PAL_MASYU_WB, stratifyMix: true, budgetSec: 360, perPuzzleMs: 12000 },
    { slug: '12x12', dimLabel: '12×12', pool: 'balanced_12x12', cols: 12, rows: 12, bands: [535, 10, 110, 34, 400, 290, 1300], fillGroup: 'core', mixPalette: PAL_MASYU_WB, stratifyMix: true, budgetSec: 600, perPuzzleMs: 25000 },
    { slug: '16x16', dimLabel: '16×16', pool: 'balanced_16x16', cols: 16, rows: 16, bands: [950, 10, 160, 55, 670, 400, 2200], fillGroup: 'giants', mixPalette: PAL_MASYU_WB, stratifyMix: true, budgetSec: 900, perPuzzleMs: 30000 },
    { slug: '12x20', dimLabel: '12×20', pool: 'balanced_12x20', cols: 12, rows: 20, bands: [890, 10, 180, 52, 610, 350, 2100], fillGroup: 'giants', mixPalette: PAL_MASYU_WB, stratifyMix: true, budgetSec: 900, perPuzzleMs: 35000 },
    { slug: '16x24', dimLabel: '16×24', pool: 'balanced_16x24', cols: 16, rows: 24, bands: [1420, 10, 185, 76, 870, 630, 2700], fillGroup: 'giants', mixPalette: PAL_MASYU_WB, stratifyMix: true, budgetSec: 900, perPuzzleMs: 30000 },
  ],
});

addMultiTierBook({
  id: 'masyu-gray', name: 'Gray circles', label: '🔘 Gray circles (8×8)', group: 'Masyu', sub: 'Bonus',
  bands: [265, 10, 180, 34, 570, 240, 2600], expertPlus: 10,
  blurb: 'Gray circles mixed with white and black — deduce which color each gray circle is (tap to label).',
  pools: [{ group: 'bonus-gray', pool: 'gray_8x8', cols: 8, rows: 8, style: 'gray-mixed', needs: [52, 204, 204, 52], inlineExpertPlus: 12, budgetSec: 240, perPuzzleMs: 12000 }],
  bonusPools: [{ group: 'bonus-gray', pool: 'gray_12x20', cols: 12, rows: 20, style: 'gray-mixed', total: 12, budgetSec: 120, perPuzzleMs: 25000 }],
});
addMultiTierBook({
  id: 'masyu-allgray', name: 'All gray', label: '🌫️ All gray (8×8)', group: 'Masyu', sub: 'Bonus',
  bands: [270, 10, 75, 34, 360, 107, 3000], expertPlus: 10,
  blurb: 'Every circle is gray — figure out white vs. black for every dot from scratch (tap to label).',
  pools: [{ group: 'bonus-gray', pool: 'allgray_8x8', cols: 8, rows: 8, style: 'gray-all', needs: [52, 204, 204, 52], inlineExpertPlus: 12, budgetSec: 240, perPuzzleMs: 12000 }],
  bonusPools: [{ group: 'bonus-gray', pool: 'allgray_10x12', cols: 10, rows: 12, style: 'gray-all', total: 12, budgetSec: 120, perPuzzleMs: 25000 }],
});


// ---- Simple Loop
addMultiTierBook({
  id: 'simple-lines-8x8', name: 'Given lines (8×8)', label: '➖ Given lines (8×8)', group: 'Simple Loop', sub: 'Classic',
  bands: [245, 10, 110, 34, 330, 169, 1100],
  blurb: 'Visit every dot using only permanent pre-filled loop segments.',
  pools: [{ group: 'full-board', pool: 'full_lines_8x8', cols: 8, rows: 8, style: 'full-lines', needs: [52, 204, 204, 52], budgetSec: 240, perPuzzleMs: 12000 }],
});
addMultiTierBook({
  id: 'simple-walls-8x8', name: 'Given walls (8×8)', label: '✕ Given walls (8×8)', group: 'Simple Loop', sub: 'Classic',
  bands: [255, 10, 95, 34, 390, 161, 950],
  blurb: 'Visit every dot using only permanent blocked walls (✕).',
  pools: [{ group: 'full-board', pool: 'full_walls_8x8', cols: 8, rows: 8, style: 'full-walls', needs: [52, 204, 204, 52], budgetSec: 240, perPuzzleMs: 12000 }],
});
addMultiTierBook({
  id: 'simple-mixed-8x8', name: 'Lines & walls (8×8)', label: '🚧 Lines & walls (8×8)', group: 'Simple Loop', sub: 'Classic',
  bands: [255, 10, 110, 34, 280, 238, 950], stratifyMix: true,
  blurb: 'Visit every dot guided by a mix of permanent segments and walls.',
  pools: [{ group: 'full-board', pool: 'full_mixed_8x8', cols: 8, rows: 8, style: 'full-mixed', mixPalette: PAL_SIMPLE_LX, needs: [52, 204, 204, 52], budgetSec: 240, perPuzzleMs: 12000 }],
});
addMultiTierBook({
  id: 'simple-swiss-10x10', name: 'Swiss cheese (10×10)', label: '🧀 Swiss cheese (10×10)', group: 'Simple Loop', sub: 'Bonus',
  stratifyMix: true,
  blurb: 'Visit every remaining dot on a 10×10 grid punched with balanced interior holes.',
  pools: [{ group: 'variants-token', pool: 'full_swiss_10x10', cols: 10, rows: 10, style: 'full-swiss', mixPalette: PAL_SIMPLE_LX, needs: [52, 204, 204, 52], budgetSec: 300, perPuzzleMs: 12000 }],
});
addMultiTierBook({
  id: 'simple-sym-8x8', name: 'Symmetry (8×8)', label: '🪞 Symmetry (8×8)', group: 'Simple Loop', sub: 'Bonus',
  balanceGroups: true, interleaveGroups: true, maxRun: 2,
  blurb: 'Mirror and 180° symmetric given lines and walls on a Simple Loop.',
  pools: [
    { group: 'variants-token', pool: 'full_sym_rot180_8x8', cols: 8, rows: 8, style: 'full-mixed', layout: 'rot180', needs: [26, 102, 102, 26], budgetSec: 180, perPuzzleMs: 10000 },
    { group: 'variants-token', pool: 'full_sym_mirror_8x8', cols: 8, rows: 8, style: 'full-mixed', layout: 'mirror', needs: [26, 102, 102, 26], budgetSec: 180, perPuzzleMs: 10000 },
  ],
});

// ============================================================ Myopia Classic & Bonus

addClassicFamily({
  prefix: 'myopia',
  titlePrefix: 'Myopia',
  group: 'Myopia',
  style: 'myopia',
  tierBlurbs: [
    'Warm-up Myopia boards using direct ray bounds, 4-way rules, and forced exits.',
    'Local distance eliminations, basic shading, and 1-step lookahead.',
    'Common-exit distance intersections, shading connectivity, and short lookahead.',
    'Deep lookahead chains on pure Myopia arrow grids.',
  ],
  sizes: [
    { slug: '8x8', dimLabel: '8×8', pool: 'myopia_8x8', cols: 8, rows: 8, fillGroup: 'myopia-classic', budgetSec: 360, perPuzzleMs: 12000 },
    { slug: '10x10', dimLabel: '10×10', pool: 'myopia_10x10', cols: 10, rows: 10, fillGroup: 'myopia-classic', budgetSec: 480, perPuzzleMs: 15000 },
    { slug: '12x12', dimLabel: '12×12', pool: 'myopia_12x12', cols: 12, rows: 12, fillGroup: 'myopia-classic', budgetSec: 600, perPuzzleMs: 20000 },
    { slug: '10x16', dimLabel: '10×16', pool: 'myopia_10x16', cols: 10, rows: 16, fillGroup: 'myopia-classic', budgetSec: 900, perPuzzleMs: 25000 },
  ],
  mixPalette: PAL_MYOPIA_1T,
  stratifyMix: true,
});

for (const [id, name, label, blurb, pools, extra = {}] of [
  ['myopia-1arrow-8x8', 'Single arrows (8×8)', '➡️ Single arrows (8×8)', 'Every Myopia square has exactly one arrow — no ties allowed.',
    [{ group: 'myopia-bonus', pool: 'myopia_1arrow_8x8', cols: 8, rows: 8, style: 'myopia-1arrow', needs: [52, 204, 204, 52], budgetSec: 360, perPuzzleMs: 12000 }],
    { bonusPools: [{ group: 'bonus-finales', pool: 'myopia_1arrow_12x12', cols: 12, rows: 12, style: 'myopia-1arrow', total: 12, budgetSec: 300, perPuzzleMs: 25000 }] }],
  ['myopia-ties-8x8', 'Ties only (8×8)', '✛ Ties only (8×8)', 'Every Myopia square has 2, 3, or 4 tied arrows — no single arrows.',
    [{ group: 'myopia-bonus', pool: 'myopia_ties_8x8', cols: 8, rows: 8, style: 'myopia-ties', needs: [52, 204, 204, 52], budgetSec: 360, perPuzzleMs: 12000 }],
    { bonusPools: [{ group: 'bonus-finales', pool: 'myopia_ties_12x12', cols: 12, rows: 12, style: 'myopia-ties', total: 12, budgetSec: 120, perPuzzleMs: 15000 }] }],
  ['myopia-sym-8x8', 'Symmetry (8×8)', '🪞 Symmetry (8×8)', 'Mirror and 180° rotationally symmetric Myopia boards.',
    [
      { group: 'myopia-bonus', pool: 'myopia_sym_8x8', cols: 8, rows: 8, style: 'myopia', layout: 'rot180', needs: [26, 102, 102, 26], budgetSec: 240, perPuzzleMs: 12000 },
      { group: 'myopia-bonus', pool: 'myopia_sym_mirror_8x8', cols: 8, rows: 8, style: 'myopia', layout: 'mirror', needs: [26, 102, 102, 26], budgetSec: 240, perPuzzleMs: 12000 },
    ],
    {
      balanceGroups: true, interleaveGroups: true, maxRun: 2, expertPlus: 10,
      expertPlusPools: [
        { group: 'bonus-finales', pool: 'myopia_sym_8x8', cols: 8, rows: 8, style: 'myopia', layout: 'rot180', tier: 'Expert+', totalTier: 6, budgetSec: 180, perPuzzleMs: 18000 },
        { group: 'bonus-finales', pool: 'myopia_sym_mirror_8x8', cols: 8, rows: 8, style: 'myopia', layout: 'mirror', tier: 'Expert+', totalTier: 6, budgetSec: 180, perPuzzleMs: 18000 },
      ],
      bonusPools: [
        { group: 'bonus-finales', pool: 'myopia_sym_12x12', cols: 12, rows: 12, style: 'myopia', layout: 'rot180', total: 6, budgetSec: 120, perPuzzleMs: 15000 },
        { group: 'bonus-finales', pool: 'myopia_sym_mirror_12x12', cols: 12, rows: 12, style: 'myopia', layout: 'mirror', total: 6, budgetSec: 120, perPuzzleMs: 15000 },
      ],
    }],
  ['myopia-sky-6x18', 'Skyscraper (6×18)', '🏙️ Skyscraper (6×18)', 'Narrow 6×18 corridor pairing short-axis bounds with long-axis sightlines.',
    [{ group: 'myopia-bonus', pool: 'myopia_sky_6x18', cols: 6, rows: 18, style: 'myopia', needs: [52, 204, 204, 52], budgetSec: 420, perPuzzleMs: 18000 }],
    { bonusPools: [{ group: 'bonus-finales', pool: 'myopia_sky_6x36', cols: 6, rows: 36, style: 'myopia', total: 12, budgetSec: 120, perPuzzleMs: 15000 }] }],
  ['myopia-swiss-10x10', 'Swiss cheese (10×10)', '🧀 Swiss cheese (10×10)', '10×10 Myopia boards punched with interior cutout holes.',
    [{ group: 'myopia-bonus', pool: 'myopia_swiss_10x10', cols: 10, rows: 10, style: 'myopia-swiss', needs: [52, 204, 204, 52], budgetSec: 420, perPuzzleMs: 15000 }],
    { bonusPools: [{ group: 'bonus-finales', pool: 'myopia_swiss_12x16', cols: 12, rows: 16, style: 'myopia-swiss', total: 12, budgetSec: 120, perPuzzleMs: 15000 }] }],
  ['myopia-farsighted-8x8', 'Far-sighted (8×8)', '🔭 Far-sighted (8×8)', 'Distance-rich Myopia tasting book — at least 45% length ≥ 2 arrows, length ≥ 3 sightlines, and multi-direction far ties (never all length 1).',
    [{ group: 'myopia-bonus', pool: 'myopia_farsighted_8x8', cols: 8, rows: 8, style: 'myopia-farsighted', needs: [5, 9, 9, 5], budgetSec: 180, perPuzzleMs: 12000 }],
    { tiers: '4,8,8,4' }],
]) {
  addMultiTierBook({ id, name, label, group: 'Myopia', sub: 'Bonus', tiers: '50,200,200,50', blurb, pools, ...extra });
}

// ---- Masyu Swiss cheese & Bonus
addMultiTierBook({
  id: 'masyu-swiss-10x10', name: 'Swiss cheese (10×10)', label: '🧀 Swiss cheese (10×10)', group: 'Masyu', sub: 'Bonus',
  bands: [350, 10, 80, 30, 360, 150, 1050], expertPlus: 10,
  blurb: 'Compact 10×10 boards with 3–5 interior cutout holes across all four difficulties, plus Expert+.',
  pools: [{ group: 'swiss', pool: 'shaped_swiss_10x10', cols: 10, rows: 10, style: 'swiss-cheese', needs: [52, 204, 204, 52], inlineExpertPlus: 10, budgetSec: 180, perPuzzleMs: 12000 }],
});

addMultiTierBook({
  id: 'masyu-white', name: 'All white', label: '⚪ All white (8×8)', group: 'Masyu', sub: 'Bonus',
  bands: [265, 10, 90, 34, 390, 96, 1300], expertPlus: 10,
  blurb: 'Every circle is white — straight lines and forced turns.',
  pools: [{ group: 'bonus', pool: 'white_8x8', cols: 8, rows: 8, style: 'white', needs: [52, 204, 204, 52], budgetSec: 240, perPuzzleMs: 15000 }],
  expertPlusPools: [
    { group: 'bonus-finales', pool: 'white_8x8', cols: 8, rows: 8, style: 'white', tier: 'Expert+', totalTier: 12, budgetSec: 90, perPuzzleMs: 15000 },
  ],
  bonusPools: [
    { group: 'bonus-finales', pool: 'white_12x20', cols: 12, rows: 20, style: 'white', total: 12, budgetSec: 180, perPuzzleMs: 30000 },
  ],
});
addMultiTierBook({
  id: 'masyu-black', name: 'All black', label: '⚫ All black (10×10)', group: 'Masyu', sub: 'Bonus',
  bands: [345, 10, 110, 30, 280, 109, 2200], expertPlus: 10,
  blurb: 'Every circle is black — sharp corners and long legs.',
  pools: [{ group: 'bonus', pool: 'black_10x10', cols: 10, rows: 10, style: 'black', needs: [52, 204, 204, 52], budgetSec: 300, perPuzzleMs: 20000 }],
  expertPlusPools: [
    { group: 'bonus-finales', pool: 'black_10x10', cols: 10, rows: 10, style: 'black', tier: 'Expert+', totalTier: 12, budgetSec: 120, perPuzzleMs: 20000 },
  ],
  bonusPools: [
    { group: 'bonus-finales', pool: 'black_12x20', cols: 12, rows: 20, style: 'black', total: 12, budgetSec: 120, perPuzzleMs: 25000 },
  ],
});
addMultiTierBook({
  id: 'masyu-cookie', name: 'Black & White Cookie', label: '🍪 Black & White Cookie (10×10)', group: 'Masyu', sub: 'Bonus',
  bands: [375, 10, 110, 34, 380, 131, 2500], expertPlus: 10,
  blurb: 'The board is split in half with black dots on one side and white dots on the other.',
  pools: [{ group: 'bonus-cookie', pool: 'cookie_angle_10x10', cols: 10, rows: 10, layout: 'cookie-angle', needs: [52, 204, 204, 52], inlineExpertPlus: 12, budgetSec: 240, perPuzzleMs: 20000 }],
  bonusPools: [{ group: 'bonus-cookie', pool: 'cookie_angle_12x20', cols: 12, rows: 20, layout: 'cookie-angle', total: 12, budgetSec: 120, perPuzzleMs: 30000 }],
});
addMultiTierBook({
  id: 'masyu-skyscraper', name: 'Skyscraper', label: '🏙️ Skyscraper (6×20)', group: 'Masyu', sub: 'Bonus',
  bands: [455, 10, 105, 34, 490, 154, 1400], expertPlus: 10,
  blurb: 'Tall, narrow towers where the loop snakes up and down.',
  pools: [{ group: 'bonus', pool: 'sky_6x20', cols: 6, rows: 20, needs: [52, 204, 204, 52], budgetSec: 300, perPuzzleMs: 20000 }],
  expertPlusPools: [
    { group: 'bonus-finales', pool: 'sky_6x20', cols: 6, rows: 20, tier: 'Expert+', totalTier: 12, budgetSec: 120, perPuzzleMs: 20000 },
  ],
  bonusPools: [
    { group: 'bonus-finales', pool: 'tallsky_6x40', cols: 6, rows: 40, total: 12, budgetSec: 60, perPuzzleMs: 15000 },
  ],
});
addMultiTierBook({
  id: 'masyu-symmetry', name: 'Symmetry', label: '🪞 Symmetry (10×10)', group: 'Masyu', sub: 'Bonus',
  bands: [365, 10, 130, 30, 610, 124, 1900], expertPlus: 10,
  balanceGroups: true, interleaveGroups: true, maxRun: 3,
  blurb: 'Mirror, diagonal, and 180° symmetric clues and loops.',
  pools: [
    { group: 'bonus', pool: 'sym_rot180_10x10', cols: 10, rows: 10, layout: 'rot180', needs: [18, 68, 68, 18], budgetSec: 240, perPuzzleMs: 20000 },
    { group: 'bonus', pool: 'sym_mirror_10x10', cols: 10, rows: 10, layout: 'mirror', needs: [18, 68, 68, 18], budgetSec: 240, perPuzzleMs: 20000 },
    { group: 'bonus', pool: 'sym_transpose_10x10', cols: 10, rows: 10, layout: 'transpose', needs: [18, 68, 68, 18], budgetSec: 240, perPuzzleMs: 20000 },
  ],
  expertPlusPools: [
    { group: 'bonus-finales', pool: 'sym_rot180_10x10', cols: 10, rows: 10, layout: 'rot180', tier: 'Expert+', totalTier: 5, budgetSec: 60, perPuzzleMs: 15000 },
    { group: 'bonus-finales', pool: 'sym_mirror_10x10', cols: 10, rows: 10, layout: 'mirror', tier: 'Expert+', totalTier: 5, budgetSec: 60, perPuzzleMs: 15000 },
    { group: 'bonus-finales', pool: 'sym_transpose_10x10', cols: 10, rows: 10, layout: 'transpose', tier: 'Expert+', totalTier: 5, budgetSec: 60, perPuzzleMs: 15000 },
  ],
  bonusPools: [
    { group: 'bonus-finales', pool: 'sym_rot180_14x14', cols: 14, rows: 14, layout: 'rot180', total: 5, budgetSec: 60, perPuzzleMs: 20000 },
    { group: 'bonus-finales', pool: 'sym_mirror_14x14', cols: 14, rows: 14, layout: 'mirror', total: 5, budgetSec: 60, perPuzzleMs: 20000 },
    { group: 'bonus-finales', pool: 'sym_transpose_14x14', cols: 14, rows: 14, layout: 'transpose', total: 5, budgetSec: 90, perPuzzleMs: 20000 },
  ],
});

const PATTERN_POOLS = [
  ['lattice_9x9', 9, 9, 'lattice', 25, 45, 12000],
  ['lattice_13x13', 13, 13, 'lattice', 14, 180, 35000],
  ['pat_blocks2x2_9x9', 9, 9, 'blocks2x2', 25, 45, 12000],
  ['pat_quilt2x2_10x10', 10, 10, 'quilt2x2', 25, 45, 12000],
  ['pat_circle_10x10', 10, 10, 'circle-ring', 22, 90, 15000],
  ['pat_honeycomb_10x10', 10, 10, 'honeycomb', 25, 60, 15000],
  ['pat_pillars_9x9', 9, 9, 'pillars', 30, 30, 12000],
  ['pat_hourglass_10x10', 10, 10, 'hourglass', 22, 60, 15000],
  ['pat_brackets_10x10', 10, 10, 'brackets', 22, 60, 15000],
  ['pat_xbracket_9x9', 9, 9, 'x-bracket', 25, 45, 12000],
  ['pat_spiral_10x10', 10, 10, 'spiral', 18, 90, 15000],
  ['pat_stairs_9x9', 9, 9, 'stairs', 25, 45, 12000],
  ['pat_smallx_9x9', 9, 9, 'small-x', 25, 45, 12000],
  ['pat_bricks_10x10', 10, 10, 'bricks', 25, 45, 12000],
  ['pat_dominoes_10x10', 10, 10, 'dominoes', 25, 30, 12000],
  ['pat_ltiles_10x10', 10, 10, 'ltiles', 25, 30, 12000],
  ['pat_mirrorltiles_10x10', 10, 10, 'mirror-ltiles', 25, 30, 12000],
  ['pat_herringbone_10x10', 10, 10, 'herringbone', 22, 45, 12000],
  ['pat_slashes_10x10', 10, 10, 'slashes', 22, 45, 12000],
  ['pat_zigzags_10x10', 10, 10, 'zigzags', 22, 60, 15000],
];
BOOK_RECIPES.push({
  id: 'masyu-patterns', name: 'Patterns', label: '💠 Patterns (9×9 – 13×13)', group: 'Masyu', sub: 'Bonus',
  glob: PATTERN_POOLS.map((p) => p[0]).join(','),
  tierBands: '0:,0:,0:,0:1300', interleaveGroups: true, maxRun: 2,
  blurb: 'Bold shapes & repeating wallpapers — lattice, pillars, hourglass, spiral, brickwork, herringbone, and more.',
});
for (const [pool, cols, rows, layout, total, budgetSec, perPuzzleMs] of PATTERN_POOLS) {
  POOL_JOBS.push(makePoolJob({ group: 'bonus-patterns', pool, cols, rows, layout, total, budgetSec, perPuzzleMs }));
}

// ============================================================ Slitherlink Classic & Bonus

addClassicFamily({
  prefix: 'slither',
  titlePrefix: 'Slitherlink',
  group: 'Slitherlink',
  style: 'slither',
  tierBlurbs: [
    'Warm-up Slitherlink boards using core number and corner rules.',
    'Corner-2 couplings, 1-line-in patterns, basic shading, and 1-step lookahead.',
    'Slitherlink shading, loop topology, and short single-thread lookahead.',
    'Deep lookahead chains on pure Slitherlink grids.',
  ],
  sizes: [
    { slug: '7x7', dimLabel: '7×7', pool: 'slither_8x8', cols: 8, rows: 8, fillGroup: 'slither-classic', budgetSec: 360, perPuzzleMs: 12000 },
    { slug: '10x10', dimLabel: '10×10', pool: 'slither_11x11', cols: 11, rows: 11, fillGroup: 'slither-classic', budgetSec: 600, perPuzzleMs: 18000 },
    { slug: '12x12', dimLabel: '12×12', pool: 'slither_13x13', cols: 13, rows: 13, fillGroup: 'slither-classic', budgetSec: 900, perPuzzleMs: 22000 },
    { slug: '10x16', dimLabel: '10×16', pool: 'slither_11x17', cols: 11, rows: 17, fillGroup: 'slither-classic', budgetSec: 1200, perPuzzleMs: 25000 },
    { slug: '16x24', dimLabel: '16×24', pool: 'slither_17x25', cols: 17, rows: 25, fillGroup: 'slither-classic', budgetSec: 1800, perPuzzleMs: 30000 },
  ],
  mixPalette: PAL_SLITHER_AB,
  stratifyMix: true,
});

addMultiTierBook({
  id: 'slither-swiss-10x10', name: 'Slitherlink — Swiss cheese', label: '🧀 Swiss cheese (10×10)', group: 'Slitherlink', sub: 'Bonus',
  expertPlus: 10,
  blurb: 'Slitherlink on boards punched with random interior holes — each hole is entirely Inside or Outside.',
  pools: [{ group: 'variants-token', pool: 'slither_swiss_10x10', cols: 10, rows: 10, style: 'slither-swiss', needs: [52, 204, 204, 52], budgetSec: 300, perPuzzleMs: 15000 }],
  expertPlusPools: [{ group: 'bonus-finales', pool: 'slither_swiss_10x10', cols: 10, rows: 10, style: 'slither-swiss', tier: 'Expert+', totalTier: 12, budgetSec: 360, perPuzzleMs: 25000 }],
  bonusPools: [{ group: 'bonus-finales', pool: 'slither_swiss_12x16', cols: 12, rows: 16, style: 'slither-swiss', total: 12, budgetSec: 240, perPuzzleMs: 20000 }],
});
addMultiTierBook({
  id: 'slither-sky-6x18', name: 'Slitherlink — Skyscraper', label: '🏙️ Skyscraper (6×18)', group: 'Slitherlink', sub: 'Bonus',
  expertPlus: 10,
  blurb: 'Tall, narrow Slitherlink towers where the loop weaves up and down.',
  pools: [{ group: 'variants-token', pool: 'slither_sky_6x18', cols: 6, rows: 18, style: 'slither', needs: [52, 204, 204, 52], budgetSec: 360, perPuzzleMs: 18000 }],
  expertPlusPools: [{ group: 'bonus-finales', pool: 'slither_sky_6x18', cols: 6, rows: 18, style: 'slither', tier: 'Expert+', totalTier: 12, budgetSec: 420, perPuzzleMs: 30000 }],
  bonusPools: [{ group: 'bonus-finales', pool: 'slither_sky_6x36', cols: 6, rows: 36, style: 'slither', total: 12, budgetSec: 120, perPuzzleMs: 15000 }],
});
addMultiTierBook({
  id: 'slither-sym-9x9', name: 'Slitherlink — Symmetry', label: '🪞 Symmetry (9×9)', group: 'Slitherlink', sub: 'Bonus',
  balanceGroups: true, interleaveGroups: true, maxRun: 2, expertPlus: 10,
  blurb: 'Mirror, diagonal, and 180° symmetric Slitherlink clues and loops.',
  pools: [
    { group: 'variants-token', pool: 'slither_sym_rot180_9x9', cols: 9, rows: 9, style: 'slither', layout: 'rot180', needs: [18, 68, 68, 18], budgetSec: 240, perPuzzleMs: 15000 },
    { group: 'variants-token', pool: 'slither_sym_mirror_9x9', cols: 9, rows: 9, style: 'slither', layout: 'mirror', needs: [18, 68, 68, 18], budgetSec: 240, perPuzzleMs: 15000 },
    { group: 'variants-token', pool: 'slither_sym_transpose_9x9', cols: 9, rows: 9, style: 'slither', layout: 'transpose', needs: [18, 68, 68, 18], budgetSec: 240, perPuzzleMs: 15000 },
  ],
  expertPlusPools: [
    { group: 'bonus-finales', pool: 'slither_sym_rot180_9x9', cols: 9, rows: 9, style: 'slither', layout: 'rot180', tier: 'Expert+', totalTier: 4, budgetSec: 180, perPuzzleMs: 18000 },
    { group: 'bonus-finales', pool: 'slither_sym_mirror_9x9', cols: 9, rows: 9, style: 'slither', layout: 'mirror', tier: 'Expert+', totalTier: 4, budgetSec: 180, perPuzzleMs: 18000 },
    { group: 'bonus-finales', pool: 'slither_sym_transpose_9x9', cols: 9, rows: 9, style: 'slither', layout: 'transpose', tier: 'Expert+', totalTier: 4, budgetSec: 180, perPuzzleMs: 18000 },
  ],
  bonusPools: [
    { group: 'bonus-finales', pool: 'slither_sym_rot180_13x13', cols: 13, rows: 13, style: 'slither', layout: 'rot180', total: 4, budgetSec: 120, perPuzzleMs: 15000 },
    { group: 'bonus-finales', pool: 'slither_sym_mirror_13x13', cols: 13, rows: 13, style: 'slither', layout: 'mirror', total: 4, budgetSec: 120, perPuzzleMs: 15000 },
    { group: 'bonus-finales', pool: 'slither_sym_transpose_13x13', cols: 13, rows: 13, style: 'slither', layout: 'transpose', total: 4, budgetSec: 120, perPuzzleMs: 15000 },
  ],
});
addMultiTierBook({
  id: 'slither-all3-8x8', name: 'Slitherlink — All 3s', label: '3️⃣ All 3s (8×8)', group: 'Slitherlink', sub: 'Bonus',
  blurb: 'Pure Slitherlink where every single numbered square is a 3.',
  pools: [{ group: 'variants-token', pool: 'slither_all3_8x8', cols: 8, rows: 8, style: 'slither-all3', needs: [52, 204, 204, 52], budgetSec: 300, perPuzzleMs: 12000 }],
  bonusPools: [{ group: 'bonus-finales', pool: 'slither_all3_12x12', cols: 12, rows: 12, style: 'slither-all3', total: 12, budgetSec: 240, perPuzzleMs: 20000 }],
});

// ============================================================ Mid-loop Classic & Bonus

addClassicFamily({
  prefix: 'midloop',
  titlePrefix: 'Mid-loop',
  group: 'Mid-loop',
  style: 'midloop',
  tierBlurbs: [
    'Warm-up Mid-loop boards using core midpoint and border rules.',
    'Symmetric reach, cap bounds, basic shading, and 1-step lookahead.',
    'Midpoint shading, loop topology, and short single-thread lookahead.',
    'Deep lookahead chains on pure Mid-loop grids.',
  ],
  sizes: [
    { slug: '7x7', dimLabel: '7×7', pool: 'midloop_7x7', cols: 7, rows: 7, fillGroup: 'midloop-classic', budgetSec: 420, perPuzzleMs: 12000 },
    { slug: '10x10', dimLabel: '10×10', pool: 'midloop_10x10', cols: 10, rows: 10, fillGroup: 'midloop-classic', budgetSec: 720, perPuzzleMs: 18000 },
    { slug: '12x12', dimLabel: '12×12', pool: 'midloop_12x12', cols: 12, rows: 12, fillGroup: 'midloop-classic', budgetSec: 1200, perPuzzleMs: 22000 },
    { slug: '10x16', dimLabel: '10×16', pool: 'midloop_10x16', cols: 10, rows: 16, fillGroup: 'midloop-classic', budgetSec: 1500, perPuzzleMs: 25000 },
  ],
});

addMultiTierBook({
  id: 'midloop-even-7x7', name: 'Mid-loop — All even', label: '✚ All even (7×7)', group: 'Mid-loop', sub: 'Bonus',
  expertPlus: 10,
  blurb: 'Every dot sits on a grid intersection — every clued straight run has even length (2, 4, 6…).',
  pools: [{ group: 'midloop-bonus', pool: 'midloop_even_7x7', cols: 7, rows: 7, style: 'midloop-even', needs: [52, 204, 204, 52], budgetSec: 360, perPuzzleMs: 12000 }],
  expertPlusPools: [{ group: 'bonus-finales', pool: 'midloop_even_7x7', cols: 7, rows: 7, style: 'midloop-even', tier: 'Expert+', totalTier: 12, budgetSec: 420, perPuzzleMs: 25000 }],
});
addMultiTierBook({
  id: 'midloop-odd-9x9', name: 'Mid-loop — All odd', label: '➖ All odd (9×9)', group: 'Mid-loop', sub: 'Bonus',
  expertPlus: 10,
  blurb: 'Every dot sits on a segment midpoint — every clued straight run has odd length (1, 3, 5…).',
  pools: [{ group: 'midloop-bonus', pool: 'midloop_odd_9x9', cols: 9, rows: 9, style: 'midloop-odd', needs: [52, 204, 204, 52], budgetSec: 420, perPuzzleMs: 15000 }],
  expertPlusPools: [{ group: 'bonus-finales', pool: 'midloop_odd_9x9', cols: 9, rows: 9, style: 'midloop-odd', tier: 'Expert+', totalTier: 12, budgetSec: 240, perPuzzleMs: 18000 }],
  bonusPools: [{ group: 'bonus-finales', pool: 'midloop_odd_11x11', cols: 11, rows: 11, style: 'midloop-odd', total: 12, budgetSec: 120, perPuzzleMs: 15000 }],
});
addMultiTierBook({
  id: 'midloop-swiss-10x10', name: 'Mid-loop — Swiss cheese', label: '🧀 Swiss cheese (10×10)', group: 'Mid-loop', sub: 'Bonus',
  expertPlus: 10,
  blurb: 'Mid-loop on boards punched with random interior holes that slice straight corridors.',
  pools: [{ group: 'midloop-bonus', pool: 'midloop_swiss_10x10', cols: 10, rows: 10, style: 'midloop-swiss', needs: [52, 204, 204, 52], budgetSec: 420, perPuzzleMs: 15000 }],
  expertPlusPools: [{ group: 'bonus-finales', pool: 'midloop_swiss_10x10', cols: 10, rows: 10, style: 'midloop-swiss', tier: 'Expert+', totalTier: 12, budgetSec: 240, perPuzzleMs: 30000 }],
  bonusPools: [{ group: 'bonus-finales', pool: 'midloop_swiss_12x16', cols: 12, rows: 16, style: 'midloop-swiss', total: 12, budgetSec: 120, perPuzzleMs: 15000 }],
});
addMultiTierBook({
  id: 'midloop-sky-6x18', name: 'Mid-loop — Skyscraper', label: '🏙️ Skyscraper (6×18)', group: 'Mid-loop', sub: 'Bonus',
  expertPlus: 10,
  blurb: 'Tall, narrow Mid-loop towers with short horizontal caps and sweeping vertical runs.',
  pools: [{ group: 'midloop-bonus', pool: 'midloop_sky_6x18', cols: 6, rows: 18, style: 'midloop', needs: [52, 204, 204, 52], budgetSec: 480, perPuzzleMs: 18000 }],
  expertPlusPools: [{ group: 'bonus-finales', pool: 'midloop_sky_6x18', cols: 6, rows: 18, style: 'midloop', tier: 'Expert+', totalTier: 12, budgetSec: 240, perPuzzleMs: 20000 }],
  bonusPools: [{ group: 'bonus-finales', pool: 'midloop_sky_6x36', cols: 6, rows: 36, style: 'midloop', total: 12, budgetSec: 120, perPuzzleMs: 15000 }],
});
addMultiTierBook({
  id: 'midloop-sym-9x9', name: 'Mid-loop — Symmetry', label: '🪞 Symmetry (9×9)', group: 'Mid-loop', sub: 'Bonus',
  balanceGroups: true, interleaveGroups: true, maxRun: 2, expertPlus: 10,
  blurb: 'Mirror, diagonal, and 180° symmetric Mid-loop dots and loops.',
  pools: [
    { group: 'midloop-bonus', pool: 'midloop_sym_rot180_9x9', cols: 9, rows: 9, style: 'midloop', layout: 'rot180', needs: [18, 68, 68, 18], budgetSec: 240, perPuzzleMs: 15000 },
    { group: 'midloop-bonus', pool: 'midloop_sym_mirror_9x9', cols: 9, rows: 9, style: 'midloop', layout: 'mirror', needs: [18, 68, 68, 18], budgetSec: 240, perPuzzleMs: 15000 },
    { group: 'midloop-bonus', pool: 'midloop_sym_transpose_9x9', cols: 9, rows: 9, style: 'midloop', layout: 'transpose', needs: [18, 68, 68, 18], budgetSec: 240, perPuzzleMs: 15000 },
  ],
  expertPlusPools: [
    { group: 'bonus-finales', pool: 'midloop_sym_rot180_9x9', cols: 9, rows: 9, style: 'midloop', layout: 'rot180', tier: 'Expert+', totalTier: 4, budgetSec: 120, perPuzzleMs: 15000 },
    { group: 'bonus-finales', pool: 'midloop_sym_mirror_9x9', cols: 9, rows: 9, style: 'midloop', layout: 'mirror', tier: 'Expert+', totalTier: 4, budgetSec: 120, perPuzzleMs: 15000 },
    { group: 'bonus-finales', pool: 'midloop_sym_transpose_9x9', cols: 9, rows: 9, style: 'midloop', layout: 'transpose', tier: 'Expert+', totalTier: 4, budgetSec: 120, perPuzzleMs: 15000 },
  ],
  bonusPools: [
    { group: 'bonus-finales', pool: 'midloop_sym_rot180_13x13', cols: 13, rows: 13, style: 'midloop', layout: 'rot180', total: 4, budgetSec: 120, perPuzzleMs: 15000 },
    { group: 'bonus-finales', pool: 'midloop_sym_mirror_13x13', cols: 13, rows: 13, style: 'midloop', layout: 'mirror', total: 4, budgetSec: 120, perPuzzleMs: 15000 },
    { group: 'bonus-finales', pool: 'midloop_sym_transpose_13x13', cols: 13, rows: 13, style: 'midloop', layout: 'transpose', total: 4, budgetSec: 120, perPuzzleMs: 15000 },
  ],
});

// ============================================================ Castle Wall Classic & Bonus

addClassicFamily({
  prefix: 'castle',
  titlePrefix: 'Castle Wall',
  group: 'Castle Wall',
  style: 'castle',
  tierBlurbs: [
    'Warm-up Castle Wall boards using core arrow counts and wall edges.',
    'Ray differences, corridor bounds, basic shading, and 1-step lookahead.',
    'Wall parity, loop topology, and short single-thread lookahead.',
    'Deep lookahead chains on pure Castle Wall grids.',
  ],
  sizes: [
    { slug: '7x7', dimLabel: '7×7', pool: 'castle_7x7', cols: 7, rows: 7, fillGroup: 'castle-classic', budgetSec: 420, perPuzzleMs: 12000 },
    { slug: '10x10', dimLabel: '10×10', pool: 'castle_10x10', cols: 10, rows: 10, fillGroup: 'castle-classic', budgetSec: 720, perPuzzleMs: 18000 },
    { slug: '12x12', dimLabel: '12×12', pool: 'castle_12x12', cols: 12, rows: 12, fillGroup: 'castle-classic', budgetSec: 1200, perPuzzleMs: 25000 },
    { slug: '10x16', dimLabel: '10×16', pool: 'castle_10x16', cols: 10, rows: 16, fillGroup: 'castle-classic', budgetSec: 1500, perPuzzleMs: 30000 },
  ],
  mixPalette: PAL_CASTLE_WB,
  stratifyMix: true,
});

addMultiTierBook({
  id: 'castle-allgray-8x8', name: 'Castle Wall — All gray', label: '🌫️ All gray (8×8)', group: 'Castle Wall', sub: 'Bonus',
  tiers: '50,200,200,50', expertPlus: 10,
  blurb: 'Every tile is mystery gray with an arrow — zero inside/outside wall hints, pure directional counts.',
  pools: [{ group: 'castle-bonus', pool: 'castle_allgray_8x8', cols: 8, rows: 8, style: 'castle-allgray', needs: [52, 204, 204, 52], budgetSec: 420, perPuzzleMs: 15000 }],
  expertPlusPools: [{ group: 'bonus-finales', pool: 'castle_allgray_8x8', cols: 8, rows: 8, style: 'castle-allgray', tier: 'Expert+', totalTier: 12, budgetSec: 240, perPuzzleMs: 18000 }],
  bonusPools: [{ group: 'bonus-finales', pool: 'castle_allgray_12x12', cols: 12, rows: 12, style: 'castle-allgray', total: 12, budgetSec: 120, perPuzzleMs: 15000 }],
});
addMultiTierBook({
  id: 'castle-allwhite-8x8', name: 'Castle Wall — All white', label: '⬜ All white (8×8)', group: 'Castle Wall', sub: 'Bonus',
  tiers: '50,200,200,50',
  blurb: 'Every Castle Wall tile is white — the single loop must enclose every tile while matching every arrow.',
  pools: [{ group: 'castle-bonus', pool: 'castle_allwhite_8x8', cols: 8, rows: 8, style: 'castle-allwhite', needs: [52, 204, 204, 52], budgetSec: 600, perPuzzleMs: 18000 }],
});
addMultiTierBook({
  id: 'castle-allblack-8x8', name: 'Castle Wall — All black', label: '⬛ All black (8×8)', group: 'Castle Wall', sub: 'Bonus',
  tiers: '50,200,200,50', expertPlus: 10,
  blurb: 'Every Castle Wall tile is black — weave the loop strictly outside every obstacle while matching every arrow.',
  pools: [{ group: 'castle-bonus', pool: 'castle_allblack_8x8', cols: 8, rows: 8, style: 'castle-allblack', needs: [52, 204, 204, 52], budgetSec: 420, perPuzzleMs: 15000 }],
  expertPlusPools: [{ group: 'bonus-finales', pool: 'castle_allblack_8x8', cols: 8, rows: 8, style: 'castle-allblack', tier: 'Expert+', totalTier: 12, budgetSec: 240, perPuzzleMs: 18000 }],
  bonusPools: [{ group: 'bonus-finales', pool: 'castle_allblack_12x12', cols: 12, rows: 12, style: 'castle-allblack', total: 12, budgetSec: 420, perPuzzleMs: 25000 }],
});
addMultiTierBook({
  id: 'castle-sky-6x18', name: 'Castle Wall — Skyscraper', label: '🏙️ Skyscraper (6×18)', group: 'Castle Wall', sub: 'Bonus',
  tiers: '50,200,200,50', expertPlus: 10,
  blurb: 'Tall, narrow Castle Wall towers with sweeping vertical arrow sightlines.',
  pools: [{ group: 'castle-bonus', pool: 'castle_sky_6x18', cols: 6, rows: 18, style: 'castle', needs: [52, 204, 204, 52], budgetSec: 480, perPuzzleMs: 18000 }],
  expertPlusPools: [{ group: 'bonus-finales', pool: 'castle_sky_6x18', cols: 6, rows: 18, style: 'castle', tier: 'Expert+', totalTier: 12, budgetSec: 180, perPuzzleMs: 18000 }],
  bonusPools: [{ group: 'bonus-finales', pool: 'castle_sky_6x36', cols: 6, rows: 36, style: 'castle', total: 12, budgetSec: 360, perPuzzleMs: 25000 }],
});
addMultiTierBook({
  id: 'castle-sym-9x9', name: 'Castle Wall — Symmetry', label: '🪞 Symmetry (9×9)', group: 'Castle Wall', sub: 'Bonus',
  tiers: '50,200,200,50', balanceGroups: true, interleaveGroups: true, maxRun: 2, expertPlus: 10,
  blurb: 'Mirror, diagonal, and 180° symmetric Castle Wall tiles, arrows, and loops.',
  pools: [
    { group: 'castle-bonus', pool: 'castle_sym_rot180_9x9', cols: 9, rows: 9, style: 'castle', layout: 'rot180', needs: [18, 68, 68, 18], budgetSec: 240, perPuzzleMs: 15000 },
    { group: 'castle-bonus', pool: 'castle_sym_mirror_9x9', cols: 9, rows: 9, style: 'castle', layout: 'mirror', needs: [18, 68, 68, 18], budgetSec: 240, perPuzzleMs: 15000 },
    { group: 'castle-bonus', pool: 'castle_sym_transpose_9x9', cols: 9, rows: 9, style: 'castle', layout: 'transpose', needs: [18, 68, 68, 18], budgetSec: 240, perPuzzleMs: 15000 },
  ],
  expertPlusPools: [
    { group: 'bonus-finales', pool: 'castle_sym_rot180_9x9', cols: 9, rows: 9, style: 'castle', layout: 'rot180', tier: 'Expert+', totalTier: 4, budgetSec: 180, perPuzzleMs: 18000 },
    { group: 'bonus-finales', pool: 'castle_sym_mirror_9x9', cols: 9, rows: 9, style: 'castle', layout: 'mirror', tier: 'Expert+', totalTier: 4, budgetSec: 180, perPuzzleMs: 18000 },
    { group: 'bonus-finales', pool: 'castle_sym_transpose_9x9', cols: 9, rows: 9, style: 'castle', layout: 'transpose', tier: 'Expert+', totalTier: 4, budgetSec: 180, perPuzzleMs: 18000 },
  ],
  bonusPools: [
    { group: 'bonus-finales', pool: 'castle_sym_rot180_13x13', cols: 13, rows: 13, style: 'castle', layout: 'rot180', total: 4, budgetSec: 120, perPuzzleMs: 15000 },
    { group: 'bonus-finales', pool: 'castle_sym_mirror_13x13', cols: 13, rows: 13, style: 'castle', layout: 'mirror', total: 4, budgetSec: 120, perPuzzleMs: 15000 },
    { group: 'bonus-finales', pool: 'castle_sym_transpose_13x13', cols: 13, rows: 13, style: 'castle', layout: 'transpose', total: 4, budgetSec: 120, perPuzzleMs: 15000 },
  ],
});

// ============================================================ Corral Classic

addClassicFamily({
  prefix: 'corral',
  titlePrefix: 'Corral',
  group: 'Corral',
  style: 'corral',
  tierBlurbs: [
    'Border anchors, adjacent-clue crosses, and direct sightline reach & overshoot bounds.',
    'Degree-2 wall caps, aligned sightlines, collinear separation, and Inside/Outside shading.',
    'Loop topology, crossing parity, and short single-thread lookahead.',
    'Deep lookahead chains on pure Corral grids.',
  ],
  sizes: [
    { slug: '7x7', dimLabel: '7×7', pool: 'corral_8x8', cols: 8, rows: 8, fillGroup: 'corral-classic', budgetSec: 420, perPuzzleMs: 12000 },
    { slug: '10x10', dimLabel: '10×10', pool: 'corral_11x11', cols: 11, rows: 11, fillGroup: 'corral-classic', budgetSec: 900, perPuzzleMs: 20000 },
    { slug: '12x12', dimLabel: '12×12', pool: 'corral_13x13', cols: 13, rows: 13, fillGroup: 'corral-classic', budgetSec: 1500, perPuzzleMs: 25000 },
    { slug: '10x16', dimLabel: '10×16', pool: 'corral_11x17', cols: 11, rows: 17, fillGroup: 'corral-classic', budgetSec: 1800, perPuzzleMs: 30000 },
  ],
});

const PAL_CORRAL_IO = hybridPalette('I', 'O', 0.72);
for (const [id, name, label, blurb, pool, style, budgetSec, mixPalette, stratifyMix] of [
  ['corral-out-7x7', 'Corral — Outside only', '⬛ Outside only (7×7)', 'Every Corral clue sits strictly outside the loop, counting visible Outside squares to the loop or board edge.', 'corral_out_8x8', 'corral-out', 600, null, false],
  ['corral-inout-7x7', 'Corral — Inside & Outside', '◐ Inside & Outside (7×7)', 'White clues lie inside the loop and dark clues lie outside — each counts same-side squares.', 'corral_inout_8x8', 'corral-inout', 420, PAL_CORRAL_IO, true],
  ['corral-inout-gray-7x7', 'Corral — Gray mixed', '🔘 Gray mixed (7×7)', 'Inside, Outside, and mystery Gray Corral clues mixed on one board.', 'corral_inout_gray_8x8', 'corral-inout-gray', 480, PAL_CORRAL_IO, true],
  ['corral-gray-7x7', 'Corral — All gray', '🌫️ All gray (7×7)', 'Every Corral clue is mystery Gray — deduce which numbers lie inside vs. outside the loop.', 'corral_gray_8x8', 'corral-gray', 480, null, false],
]) {
  addMultiTierBook({
    id, name, label, group: 'Corral', sub: 'Bonus', tiers: '50,200,200,50', stratifyMix, blurb,
    pools: [{ group: 'corral-bonus', pool, cols: 8, rows: 8, style, ...(mixPalette ? { mixPalette } : {}), needs: [52, 204, 204, 52], budgetSec, perPuzzleMs: 12000 }],
  });
}
addMultiTierBook({
  id: 'corral-sky-6x18', name: 'Corral — Skyscraper', label: '🏙️ Skyscraper (6×18)', group: 'Corral', sub: 'Bonus',
  tiers: '50,200,200,50',
  blurb: 'Tall, narrow Corral towers with sweeping vertical sightlines.',
  pools: [{ group: 'corral-bonus', pool: 'corral_sky_6x18', cols: 6, rows: 18, style: 'corral', needs: [52, 204, 204, 52], budgetSec: 480, perPuzzleMs: 15000 }],
});
addMultiTierBook({
  id: 'corral-sym-9x9', name: 'Corral — Symmetry', label: '🪞 Symmetry (9×9)', group: 'Corral', sub: 'Bonus',
  tiers: '50,200,200,50', balanceGroups: true, interleaveGroups: true, maxRun: 2,
  blurb: 'Mirror, diagonal, and 180° symmetric Corral clues and loops.',
  pools: [
    { group: 'corral-bonus', pool: 'corral_sym_rot180_9x9', cols: 9, rows: 9, style: 'corral', layout: 'rot180', needs: [18, 68, 68, 18], budgetSec: 240, perPuzzleMs: 15000 },
    { group: 'corral-bonus', pool: 'corral_sym_mirror_9x9', cols: 9, rows: 9, style: 'corral', layout: 'mirror', needs: [18, 68, 68, 18], budgetSec: 240, perPuzzleMs: 15000 },
    { group: 'corral-bonus', pool: 'corral_sym_transpose_9x9', cols: 9, rows: 9, style: 'corral', layout: 'transpose', needs: [18, 68, 68, 18], budgetSec: 240, perPuzzleMs: 15000 },
  ],
});

// ============================================================ Hybrids (27 books)

const PAL_SLITHER = hybridPalette('S', 'C', 0.72);
const PAL_MIDLOOP = hybridPalette('D', 'Sec', 0.72);
const PAL_CASTLE = hybridPalette('Cw', 'Sec', 0.70);
const PAL_CORRAL = hybridPalette('Kr', 'Sec', 0.70);
const PAL_MYOPIA = hybridPalette('My', 'Sec', 0.72);

const HYBRIDS = [
  ['hybrid-masyu-simple', 'Masyu + Simple Loop', '⚪🔁 Classic (8×8)', 'Masyu + Simple Loop',
    'Sparse Masyu circles where visiting every dot is required to find the unique loop.',
    { bands: [245, 10, 100, 40, 370, 182, 1100], group: 'full-board', pool: 'full_masyu_8x8', cols: 8, rows: 8, style: 'full-masyu', budgetSec: 240, perPuzzleMs: 12000 }],
  ['hybrid-gray-simple', 'Gray dots + Simple Loop', '🔘🔁 Gray dots (8×8)', 'Masyu + Simple Loop',
    'Mystery gray circles on a Simple Loop visiting every dot — deduce white vs. black as you go.',
    { group: 'gray-hybrid-token', pool: 'hybrid_gray_full_8x8', cols: 8, rows: 8, style: 'full-gray', budgetSec: 360, perPuzzleMs: 15000 }],
  ['hybrid-slither-masyu', 'Slitherlink + Masyu', '🔢⚪ Classic (8×8)', 'Slitherlink + Masyu',
    'Numbered squares and Masyu circles share one single loop — every puzzle genuinely requires both.',
    { group: 'slither', pool: 'hybrid_slither_masyu_8x8', cols: 8, rows: 8, style: 'slither-masyu', mixPalette: PAL_SLITHER, stratifyMix: true, budgetSec: 300, perPuzzleMs: 15000 }],
  ['hybrid-slither-gray', 'Slitherlink + Gray dots', '🔢🔘 Gray dots (8×8)', 'Slitherlink + Masyu',
    'Slitherlink numbers paired with mystery gray circles — deduce white vs. black as you go.',
    { group: 'slither-hybrid-grow', pool: 'hybrid_slither_gray_8x8', cols: 8, rows: 8, style: 'slither-gray', mixPalette: PAL_SLITHER, stratifyMix: true, budgetSec: 360, perPuzzleMs: 15000 }],
  ['hybrid-slither-simple', 'Slitherlink + Simple Loop', '🔢🔁 Classic (8×8)', 'Slitherlink + Simple Loop',
    'Slitherlink numbers on a Simple Loop that visits every single dot.',
    { group: 'slither', pool: 'hybrid_slither_full_8x8', cols: 8, rows: 8, style: 'slither-full', budgetSec: 300, perPuzzleMs: 15000 }],
  ['hybrid-slither2-simple', 'All 2s + Simple Loop', '2️⃣🔁 All 2s (6×7)', 'Slitherlink + Simple Loop',
    'Every clue is a 2 on a Simple Loop that visits every single dot.',
    { group: 'variants-token', pool: 'hybrid_slither2_full_6x7', cols: 6, rows: 7, style: 'slither-all2-full', budgetSec: 300, perPuzzleMs: 15000 }],
  ['hybrid-slither3-simple', 'All 3s + Simple Loop', '3️⃣🔁 All 3s (8×8)', 'Slitherlink + Simple Loop',
    'Every numbered square is a 3 on a Simple Loop — verified to require visiting every dot.',
    { group: 'slither-hybrid-grow', pool: 'hybrid_slither3_full_8x8', cols: 8, rows: 8, style: 'slither-all3-full', budgetSec: 360, perPuzzleMs: 15000 }],
  ['hybrid-midloop-masyu', 'Mid-loop + Masyu', '🎯⚪ Classic (8×8)', 'Mid-loop + Masyu',
    'Teal midpoint dots and Masyu circles share one single loop — every puzzle genuinely requires both.',
    { group: 'midloop', pool: 'hybrid_midloop_masyu_8x8', cols: 8, rows: 8, style: 'midloop-masyu', mixPalette: PAL_MIDLOOP, stratifyMix: true, budgetSec: 360, perPuzzleMs: 15000 }],
  ['hybrid-midloop-gray', 'Mid-loop + Gray dots', '🎯🔘 Gray dots (8×8)', 'Mid-loop + Masyu',
    'Teal midpoint dots paired with mystery gray circles — deduce white vs. black as you go.',
    { group: 'gray-hybrid-token', pool: 'hybrid_midloop_gray_8x8', cols: 8, rows: 8, style: 'midloop-gray', mixPalette: PAL_MIDLOOP, stratifyMix: true, budgetSec: 360, perPuzzleMs: 15000 }],
  ['hybrid-midloop-slither', 'Mid-loop + Slitherlink', '🎯🔢 Classic (8×8)', 'Mid-loop + Slitherlink',
    'Teal midpoint dots and Slitherlink numbers share one single loop — every puzzle genuinely requires both.',
    { group: 'midloop', pool: 'hybrid_midloop_slither_8x8', cols: 8, rows: 8, style: 'midloop-slither', mixPalette: PAL_MIDLOOP, stratifyMix: true, budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-midloop-slither2', 'Mid-loop + All 2s', '🎯2️⃣ All 2s (8×8)', 'Mid-loop + Slitherlink',
    'Teal midpoint dots paired with all-2s Slitherlink squares — every puzzle requires both.',
    { group: 'slither-hybrid-grow', pool: 'hybrid_midloop_slither2_8x8', cols: 8, rows: 8, style: 'midloop-slither2', mixPalette: PAL_MIDLOOP, stratifyMix: true, budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-midloop-simple', 'Mid-loop + Simple Loop', '🎯🔁 Classic (8×8)', 'Mid-loop + Simple Loop',
    'Teal midpoint dots on a Simple Loop that visits every single dot.',
    { group: 'midloop', pool: 'hybrid_midloop_full_8x8', cols: 8, rows: 8, style: 'midloop-full', budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-castle-masyu', 'Castle Wall + Masyu', '🏰⚪ Classic (8×8)', 'Castle Wall + Masyu',
    'Castle Wall blocks and arrows paired with Masyu circles — every puzzle requires both.',
    { group: 'castle-hybrids', pool: 'hybrid_castle_masyu_8x8', cols: 8, rows: 8, style: 'castle-masyu', mixPalette: PAL_CASTLE, stratifyMix: true, budgetSec: 360, perPuzzleMs: 15000 }],
  ['hybrid-castle-gray', 'Castle Wall + Gray dots', '🏰🔘 All-gray (8×8)', 'Castle Wall + Masyu',
    'All-gray Castle Wall arrows paired with all-gray mystery Masyu circles — every wall and circle keeps its color secret.',
    { group: 'gray-hybrid-token', pool: 'hybrid_castle_gray_8x8', cols: 8, rows: 8, style: 'castle-gray', mixPalette: PAL_CASTLE, stratifyMix: true, budgetSec: 360, perPuzzleMs: 15000 }],
  ['hybrid-castle-slither', 'Castle Wall + Slitherlink', '🏰🔢 Classic (8×8)', 'Castle Wall + Slitherlink',
    'Castle Wall blocks and arrows paired with numbered Slitherlink squares — every puzzle requires both.',
    { group: 'castle-hybrids', pool: 'hybrid_castle_slither_8x8', cols: 8, rows: 8, style: 'castle-slither', mixPalette: PAL_CASTLE, stratifyMix: true, budgetSec: 360, perPuzzleMs: 15000 }],
  ['hybrid-castle-midloop', 'Castle Wall + Mid-loop', '🏰🎯 Classic (8×8)', 'Castle Wall + Mid-loop',
    'Castle Wall blocks and arrows paired with Mid-loop teal dots — every puzzle requires both.',
    { group: 'castle-hybrids', pool: 'hybrid_castle_midloop_8x8', cols: 8, rows: 8, style: 'castle-midloop', mixPalette: PAL_CASTLE, stratifyMix: true, budgetSec: 360, perPuzzleMs: 15000 }],
  ['hybrid-castle-simple', 'Castle Wall + Simple Loop', '🏰🔁 Classic (8×8)', 'Castle Wall + Simple Loop',
    'Castle Wall blocks and arrows on a Simple Loop visiting every remaining dot.',
    { group: 'castle-hybrids', pool: 'hybrid_castle_full_8x8', cols: 8, rows: 8, style: 'castle-full', budgetSec: 360, perPuzzleMs: 15000 }],
  ['hybrid-corral-masyu', 'Corral + Masyu', '🐄⚪ Classic (8×8)', 'Corral + Masyu',
    'Circled Corral sightline numbers paired with Masyu circles — every puzzle requires both.',
    { group: 'corral-hybrids', pool: 'hybrid_corral_masyu_8x8', cols: 8, rows: 8, style: 'corral-masyu', mixPalette: PAL_CORRAL, stratifyMix: true, budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-corral-gray', 'Corral + Gray dots', '🐄🔘 All-gray (8×8)', 'Corral + Masyu',
    'All-gray Corral sightline numbers paired with all-gray Masyu circles — deduce every side and color.',
    { group: 'corral-hybrids', pool: 'hybrid_corral_gray_8x8', cols: 8, rows: 8, style: 'corral-gray-masyu', mixPalette: PAL_CORRAL, stratifyMix: true, budgetSec: 480, perPuzzleMs: 15000 }],
  ['hybrid-corral-slither', 'Corral + Slitherlink', '🐄🔢 Classic (8×8)', 'Corral + Slitherlink',
    'Circled Corral sightline numbers paired with plain Slitherlink edge counts — every puzzle requires both.',
    { group: 'corral-hybrids', pool: 'hybrid_corral_slither_8x8', cols: 8, rows: 8, style: 'corral-slither', mixPalette: PAL_CORRAL, stratifyMix: true, budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-corral-midloop', 'Corral + Mid-loop', '🐄🎯 Classic (8×8)', 'Corral + Mid-loop',
    'Circled Corral sightline numbers paired with teal Mid-loop dots — every puzzle requires both.',
    { group: 'corral-hybrids', pool: 'hybrid_corral_midloop_8x8', cols: 8, rows: 8, style: 'corral-midloop', mixPalette: PAL_CORRAL, stratifyMix: true, budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-corral-castle', 'Corral + Castle Wall', '🐄🏰 Classic (8×8)', 'Corral + Castle Wall',
    'Circled Corral sightline numbers paired with Castle Wall blocks and arrows — every puzzle requires both.',
    { group: 'corral-hybrids', pool: 'hybrid_corral_castle_8x8', cols: 8, rows: 8, style: 'corral-castle', mixPalette: PAL_CORRAL, stratifyMix: true, budgetSec: 480, perPuzzleMs: 18000 }],
  ['hybrid-castle-gray-corral', 'Gray Castle + Gray Corral', '🏰🐄 All-gray (8×8)', 'Corral + Castle Wall',
    'All-gray Castle Wall arrows paired with all-gray Corral numbers — every tile and clue keeps its side secret.',
    { group: 'corral-hybrids', pool: 'hybrid_castle_gray_corral_8x8', cols: 8, rows: 8, style: 'corral-gray-castle', mixPalette: PAL_CORRAL, stratifyMix: true, budgetSec: 600, perPuzzleMs: 18000 }],
  ['hybrid-corral-simple', 'Corral + Simple Loop', '🐄🔁 Classic (8×8)', 'Corral + Simple Loop',
    'Circled Corral sightline numbers on a Simple Loop visiting every dot.',
    { group: 'corral-hybrids', pool: 'hybrid_corral_full_8x8', cols: 8, rows: 8, style: 'corral-full', budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-corral-gray-simple', 'Gray Corral + Simple Loop', '🐄🔁 All-gray (8×8)', 'Corral + Simple Loop',
    'All-gray Corral sightline numbers on a Simple Loop visiting every dot — deduce every clue’s side.',
    { group: 'corral-hybrids', pool: 'hybrid_corral_gray_full_8x8', cols: 8, rows: 8, style: 'corral-gray-full', budgetSec: 480, perPuzzleMs: 15000 }],
  ['hybrid-myopia-masyu', 'Myopia + Masyu', '↔️⚪ Classic (8×8)', 'Myopia + Masyu',
    'Myopia closest-segment arrows paired with Masyu circles — every puzzle requires both.',
    { group: 'myopia-hybrids', pool: 'hybrid_myopia_masyu_8x8', cols: 8, rows: 8, style: 'myopia-masyu', mixPalette: PAL_MYOPIA, stratifyMix: true, budgetSec: 360, perPuzzleMs: 15000 }],
  ['hybrid-myopia-gray', 'Myopia + Gray dots', '↔️🔘 Gray dots (8×8)', 'Myopia + Masyu',
    'Myopia closest-segment arrows paired with mystery gray circles — deduce white vs. black as you go.',
    { group: 'myopia-hybrids', pool: 'hybrid_myopia_gray_8x8', cols: 8, rows: 8, style: 'myopia-gray', mixPalette: PAL_MYOPIA, stratifyMix: true, budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-myopia-slither', 'Myopia + Slitherlink', '↔️🔢 Classic (8×8)', 'Myopia + Slitherlink',
    'Myopia arrows paired with Slitherlink numbers on disjoint squares — every puzzle requires both.',
    { group: 'myopia-hybrids', pool: 'hybrid_myopia_slither_8x8', cols: 8, rows: 8, style: 'myopia-slither', mixPalette: PAL_MYOPIA, stratifyMix: true, budgetSec: 360, perPuzzleMs: 15000 }],
  ['hybrid-myopia-midloop', 'Myopia + Mid-loop', '↔️🎯 Classic (8×8)', 'Myopia + Mid-loop',
    'Myopia arrows paired with teal Mid-loop midpoint dots — every puzzle requires both.',
    { group: 'myopia-hybrids', pool: 'hybrid_myopia_midloop_8x8', cols: 8, rows: 8, style: 'myopia-midloop', mixPalette: PAL_MYOPIA, stratifyMix: true, budgetSec: 360, perPuzzleMs: 15000 }],
  ['hybrid-myopia-castle', 'Myopia + Castle Wall', '↔️🏰 Classic (8×8)', 'Myopia + Castle Wall',
    'Myopia arrows paired with Castle Wall blocks and arrows — every puzzle requires both.',
    { group: 'myopia-hybrids', pool: 'hybrid_myopia_castle_8x8', cols: 8, rows: 8, style: 'myopia-castle', mixPalette: PAL_MYOPIA, stratifyMix: true, budgetSec: 420, perPuzzleMs: 18000 }],
  ['hybrid-myopia-corral', 'Myopia + Corral', '↔️🐄 Classic (8×8)', 'Myopia + Corral',
    'Myopia closest-segment arrows paired with circled Corral sightline numbers — every puzzle requires both.',
    { group: 'myopia-hybrids', pool: 'hybrid_myopia_corral_8x8', cols: 8, rows: 8, style: 'myopia-corral', mixPalette: PAL_MYOPIA, stratifyMix: true, budgetSec: 360, perPuzzleMs: 15000 }],
  ['hybrid-myopia-simple', 'Myopia + Simple Loop', '↔️🔁 Classic (8×8)', 'Myopia + Simple Loop',
    'Myopia arrows on a Simple Loop visiting every dot — every puzzle requires both.',
    { group: 'myopia-hybrids', pool: 'hybrid_myopia_full_8x8', cols: 8, rows: 8, style: 'myopia-full', budgetSec: 360, perPuzzleMs: 15000 }],
];

for (const [id, name, label, pair, blurb, cfg] of HYBRIDS) {
  const [famA, famB] = pair.split(' + ');
  const { tiers = '50,200,200,50', needs = [52, 204, 204, 52], bands, stratifyMix, ...pool } = cfg;
  addMultiTierBook({
    id,
    name,
    label,
    group: famA,
    sub: 'Hybrids',
    sub2: famB,
    alsoIn: [[famB, 'Hybrids', famA]],
    tiers,
    bands,
    stratifyMix,
    blurb,
    pools: [{ ...pool, needs }],
  });
}

// ============================================================ Labs (Novelties & Playtest Genres)

BOOK_RECIPES.push({
  id: 'geradeweg-intro',
  name: 'Geradeweg intro',
  label: '🌱 Intro (6×6–7×7)',
  group: 'Labs',
  sub: 'Geradeweg',
  glob: 'intro_geradeweg_6x6,intro_geradeweg_7x7',
  limit: 100,
  onlyTier: 'Beginner',
  balanceGroups: true,
  blurb: 'Small 6×6 and 7×7 Beginner Geradeweg warm-ups, easiest first.',
});
POOL_JOBS.push(
  makePoolJob({ group: 'labs-geradeweg', pool: 'intro_geradeweg_6x6', cols: 6, rows: 6, style: 'geradeweg', tier: 'Beginner', total: 55, budgetSec: 40, perPuzzleMs: 6000 }),
  makePoolJob({ group: 'labs-geradeweg', pool: 'intro_geradeweg_7x7', cols: 7, rows: 7, style: 'geradeweg', tier: 'Beginner', total: 55, budgetSec: 40, perPuzzleMs: 8000 }),
);

addMultiTierBook({
  id: 'geradeweg-8x8',
  name: 'Geradeweg (8×8)',
  label: '📏 Geradeweg (8×8)',
  group: 'Labs',
  sub: 'Geradeweg',
  tiers: '50,200,200,50',
  expertPlus: 10,
  blurb: '500 Geradeweg puzzles across all four difficulties (Beginner through Expert), plus Expert+ and oversized 12×16 bonus finales.',
  pools: [{ group: 'labs-geradeweg', pool: 'geradeweg_8x8', cols: 8, rows: 8, style: 'geradeweg', needs: [52, 204, 204, 52], budgetSec: 360, perPuzzleMs: 12000 }],
  expertPlusPools: [{ group: 'labs-geradeweg', pool: 'geradeweg_8x8', cols: 8, rows: 8, style: 'geradeweg', tier: 'Expert+', totalTier: 12, budgetSec: 180, perPuzzleMs: 15000 }],
  bonusPools: [{ group: 'labs-geradeweg', pool: 'geradeweg_12x16', cols: 12, rows: 16, style: 'geradeweg', total: 12, budgetSec: 120, perPuzzleMs: 20000 }],
});

BOOK_RECIPES.push({
  id: 'shingoki-intro',
  name: 'Shingoki intro',
  label: '🌱 Intro (6×6–7×7)',
  group: 'Labs',
  sub: 'Shingoki',
  glob: 'intro_shingoki_6x6,intro_shingoki_7x7',
  limit: 100,
  onlyTier: 'Beginner',
  balanceGroups: true,
  blurb: 'Small 6×6 and 7×7 Beginner Shingoki warm-ups, easiest first.',
});
POOL_JOBS.push(
  makePoolJob({ group: 'labs-shingoki', pool: 'intro_shingoki_6x6', cols: 6, rows: 6, style: 'shingoki', tier: 'Beginner', total: 55, budgetSec: 40, perPuzzleMs: 6000 }),
  makePoolJob({ group: 'labs-shingoki', pool: 'intro_shingoki_7x7', cols: 7, rows: 7, style: 'shingoki', tier: 'Beginner', total: 55, budgetSec: 40, perPuzzleMs: 8000 }),
);

addMultiTierBook({
  id: 'shingoki-8x8',
  name: 'Shingoki (8×8)',
  label: '🚦 Shingoki (8×8)',
  group: 'Labs',
  sub: 'Shingoki',
  tiers: '50,200,200,50',
  expertPlus: 10,
  stratifyMix: true,
  blurb: '500 Shingoki puzzles across all four difficulties (Beginner through Expert), plus Expert+ and oversized 12×16 bonus finales.',
  pools: [{ group: 'labs-shingoki', pool: 'shingoki_8x8', cols: 8, rows: 8, style: 'shingoki', mixPalette: PAL_MASYU_WB, needs: [52, 204, 204, 52], budgetSec: 360, perPuzzleMs: 12000 }],
  expertPlusPools: [{ group: 'labs-shingoki', pool: 'shingoki_8x8', cols: 8, rows: 8, style: 'shingoki', mixPalette: PAL_MASYU_WB, tier: 'Expert+', totalTier: 12, budgetSec: 180, perPuzzleMs: 15000 }],
  bonusPools: [{ group: 'labs-shingoki', pool: 'shingoki_12x16', cols: 12, rows: 16, style: 'shingoki', mixPalette: PAL_MASYU_WB, total: 12, budgetSec: 120, perPuzzleMs: 20000 }],
});

addMultiTierBook({
  id: 'shingoki-white-8x8',
  name: 'All-white Shingoki (8×8)',
  label: '⚪ All white (8×8)',
  group: 'Labs',
  sub: 'Shingoki',
  tiers: '50,200,200,50',
  blurb: '500 all-white Shingoki puzzles across Beginner through Expert (every circle goes straight through with exact segment length), plus oversized 12×12 bonus finales.',
  pools: [{ group: 'labs-shingoki-twists', pool: 'shingoki_white_8x8', cols: 8, rows: 8, style: 'shingoki-white', needs: [52, 204, 204, 52], budgetSec: 360, perPuzzleMs: 15000 }],
  bonusPools: [{ group: 'labs-shingoki-twists', pool: 'shingoki_white_12x12', cols: 12, rows: 12, style: 'shingoki-white', total: 12, budgetSec: 180, perPuzzleMs: 25000 }],
});

addMultiTierBook({
  id: 'shingoki-black-8x8',
  name: 'All-black Shingoki (8×8)',
  label: '⚫ All black (8×8)',
  group: 'Labs',
  sub: 'Shingoki',
  tiers: '50,200,200,50',
  blurb: '500 all-black Shingoki puzzles across Beginner through Expert (every circle turns 90° with arm-length sum), plus oversized 12×12 bonus finales.',
  pools: [{ group: 'labs-shingoki-twists', pool: 'shingoki_black_8x8', cols: 8, rows: 8, style: 'shingoki-black', needs: [52, 204, 204, 52], budgetSec: 360, perPuzzleMs: 12000 }],
  bonusPools: [{ group: 'labs-shingoki-twists', pool: 'shingoki_black_12x12', cols: 12, rows: 12, style: 'shingoki-black', total: 12, budgetSec: 180, perPuzzleMs: 25000 }],
});

BOOK_RECIPES.push({
  id: 'balance-intro',
  name: 'Balance Loop intro',
  label: '🌱 Intro (6×6–7×7)',
  group: 'Labs',
  sub: 'Balance Loop',
  glob: 'intro_balance_6x6,intro_balance_7x7',
  limit: 100,
  onlyTier: 'Beginner',
  balanceGroups: true,
  blurb: 'Small 6×6 and 7×7 Beginner Balance Loop warm-ups, easiest first.',
});
POOL_JOBS.push(
  makePoolJob({ group: 'labs-balance', pool: 'intro_balance_6x6', cols: 6, rows: 6, style: 'balance', tier: 'Beginner', total: 55, budgetSec: 60, perPuzzleMs: 8000 }),
  makePoolJob({ group: 'labs-balance', pool: 'intro_balance_7x7', cols: 7, rows: 7, style: 'balance', tier: 'Beginner', total: 55, budgetSec: 60, perPuzzleMs: 10000 }),
);

addMultiTierBook({
  id: 'balance-8x8',
  name: 'Balance Loop (8×8)',
  label: '⚖️ Balance Loop (8×8)',
  group: 'Labs',
  sub: 'Balance Loop',
  tiers: '50,200,200,50',
  expertPlus: 10,
  stratifyMix: true,
  blurb: '500 Balance Loop puzzles across all four difficulties (Beginner through Expert), plus Expert+ and oversized 12×12 bonus finales.',
  pools: [{ group: 'labs-balance', pool: 'balance_8x8', cols: 8, rows: 8, style: 'balance', mixPalette: PAL_MASYU_WB, needs: [52, 204, 204, 52], budgetSec: 420, perPuzzleMs: 12000 }],
  expertPlusPools: [{ group: 'labs-balance', pool: 'balance_8x8', cols: 8, rows: 8, style: 'balance', mixPalette: PAL_MASYU_WB, tier: 'Expert+', totalTier: 12, budgetSec: 180, perPuzzleMs: 15000 }],
  bonusPools: [{ group: 'labs-balance', pool: 'balance_12x12', cols: 12, rows: 12, style: 'balance', mixPalette: PAL_MASYU_WB, total: 12, budgetSec: 180, perPuzzleMs: 25000 }],
});

addMultiTierBook({
  id: 'balance-unnumbered-8x8',
  name: 'Unnumbered Balance Loop (8×8)',
  label: '🔘 Unnumbered (8×8)',
  group: 'Labs',
  sub: 'Balance Loop',
  tiers: '0,0,8,12',
  expertPlus: 4,
  stratifyMix: true,
  blurb: '24 unnumbered Balance Loop puzzles (Hard through Expert+) — pure equal vs. unequal arm circles with no numbers at all.',
  pools: [{ group: 'labs-balance-twists', pool: 'balance_unnum_8x8', cols: 8, rows: 8, style: 'balance-unnumbered', mixPalette: PAL_MASYU_WB, needs: [0, 0, 10, 14], inlineExpertPlus: 6, budgetSec: 180, perPuzzleMs: 12000 }],
});

addMultiTierBook({
  id: 'balance-white-8x8',
  name: 'All-white Balance Loop (8×8)',
  label: '⚪ All white (8×8)',
  group: 'Labs',
  sub: 'Balance Loop',
  tiers: '4,8,8,4',
  blurb: '24 all-white Balance Loop puzzles across Beginner through Expert — every circle has equal straight arms.',
  pools: [{ group: 'labs-balance-twists', pool: 'balance_white_8x8', cols: 8, rows: 8, style: 'balance-white', needs: [6, 10, 10, 6], budgetSec: 180, perPuzzleMs: 15000 }],
});

addMultiTierBook({
  id: 'balance-black-8x8',
  name: 'All-black Balance Loop (8×8)',
  label: '⚫ All black (8×8)',
  group: 'Labs',
  sub: 'Balance Loop',
  tiers: '4,8,8,4',
  blurb: '24 all-black Balance Loop puzzles across Beginner through Expert — every circle has unequal straight arms.',
  pools: [{ group: 'labs-balance-twists', pool: 'balance_black_8x8', cols: 8, rows: 8, style: 'balance-black', needs: [6, 10, 10, 6], budgetSec: 180, perPuzzleMs: 12000 }],
});

BOOK_RECIPES.push({
  id: 'entryexit-intro',
  name: 'Entry-Exit intro',
  label: '🌱 Intro (6×6–6×7)',
  group: 'Labs',
  sub: 'Entry-Exit',
  glob: 'intro_entryexit_6x6,intro_entryexit_6x7',
  limit: 100,
  onlyTier: 'Beginner',
  balanceGroups: true,
  blurb: 'Small 6×6 and 6×7 Beginner Entry-Exit warm-ups, easiest first.',
});
POOL_JOBS.push(
  makePoolJob({ group: 'labs-entryexit', pool: 'intro_entryexit_6x6', cols: 6, rows: 6, style: 'entry-exit', tier: 'Beginner', total: 55, budgetSec: 90, perPuzzleMs: 6000 }),
  makePoolJob({ group: 'labs-entryexit', pool: 'intro_entryexit_6x7', cols: 7, rows: 6, style: 'entry-exit', tier: 'Beginner', total: 55, budgetSec: 90, perPuzzleMs: 8000 }),
);

addMultiTierBook({
  id: 'entryexit-8x8',
  name: 'Entry-Exit (8×8)',
  label: '🚪 Entry-Exit (8×8)',
  group: 'Labs',
  sub: 'Entry-Exit',
  tiers: '50,200,200,50',
  blurb: '500 Entry-Exit puzzles across all four difficulties (Beginner through Expert), plus oversized 10×12 bonus finales.',
  pools: [{ group: 'labs-entryexit', pool: 'entryexit_8x8', cols: 8, rows: 8, style: 'entry-exit', needs: [52, 204, 204, 52], budgetSec: 420, perPuzzleMs: 12000 }],
  bonusPools: [{ group: 'labs-entryexit', pool: 'entryexit_10x12', cols: 10, rows: 12, style: 'entry-exit', total: 12, budgetSec: 120, perPuzzleMs: 20000 }],
});

BOOK_RECIPES.push({
  id: 'doubleback-intro',
  name: 'Double Back intro',
  label: '🌱 Intro (6×6–6×7)',
  group: 'Labs',
  sub: 'Double Back',
  glob: 'intro_doubleback_6x6,intro_doubleback_6x7',
  limit: 100,
  onlyTier: 'Beginner',
  balanceGroups: true,
  blurb: 'Small 6×6 and 6×7 Beginner Double Back warm-ups, easiest first.',
});
POOL_JOBS.push(
  makePoolJob({ group: 'labs-doubleback', pool: 'intro_doubleback_6x6', cols: 6, rows: 6, style: 'double-back', tier: 'Beginner', total: 55, budgetSec: 120, perPuzzleMs: 8000 }),
  makePoolJob({ group: 'labs-doubleback', pool: 'intro_doubleback_6x7', cols: 7, rows: 6, style: 'double-back', tier: 'Beginner', total: 55, budgetSec: 120, perPuzzleMs: 10000 }),
);

addMultiTierBook({
  id: 'doubleback-8x8',
  name: 'Double Back (8×8)',
  label: '➿ Double Back (8×8)',
  group: 'Labs',
  sub: 'Double Back',
  tiers: '50,200,200,50',
  expertPlus: 10,
  blurb: '500 Double Back puzzles across all four difficulties (Beginner through Expert), plus Expert+ and oversized 10×12 bonus finales.',
  pools: [{ group: 'labs-doubleback', pool: 'doubleback_8x8', cols: 8, rows: 8, style: 'double-back', needs: [52, 204, 204, 52], budgetSec: 480, perPuzzleMs: 12000 }],
  expertPlusPools: [{ group: 'labs-doubleback', pool: 'doubleback_8x8', cols: 8, rows: 8, style: 'double-back', tier: 'Expert+', totalTier: 12, budgetSec: 180, perPuzzleMs: 15000 }],
  bonusPools: [{ group: 'labs-doubleback', pool: 'doubleback_10x12', cols: 10, rows: 12, style: 'double-back', total: 12, budgetSec: 180, perPuzzleMs: 25000 }],
});

BOOK_RECIPES.push({
  id: 'detour-intro',
  name: 'Detour intro',
  label: '🌱 Intro (6×6–6×7)',
  group: 'Labs',
  sub: 'Detour',
  glob: 'intro_detour_6x6,intro_detour_6x7',
  limit: 100,
  onlyTier: 'Beginner',
  balanceGroups: true,
  blurb: 'Small 6×6 and 6×7 Beginner Detour warm-ups, easiest first.',
});
POOL_JOBS.push(
  makePoolJob({ group: 'labs-detour', pool: 'intro_detour_6x6', cols: 6, rows: 6, style: 'detour', tier: 'Beginner', total: 55, budgetSec: 60, perPuzzleMs: 6000 }),
  makePoolJob({ group: 'labs-detour', pool: 'intro_detour_6x7', cols: 7, rows: 6, style: 'detour', tier: 'Beginner', total: 55, budgetSec: 60, perPuzzleMs: 8000 }),
);

addMultiTierBook({
  id: 'detour-8x8',
  name: 'Detour (8×8)',
  label: '↪️ Detour (8×8)',
  group: 'Labs',
  sub: 'Detour',
  tiers: '50,200,200,50',
  expertPlus: 10,
  blurb: '500 Detour puzzles across all four difficulties (Beginner through Expert), plus Expert+ and oversized 12×12 bonus finales.',
  pools: [{ group: 'labs-detour', pool: 'detour_8x8', cols: 8, rows: 8, style: 'detour', needs: [52, 204, 204, 52], budgetSec: 360, perPuzzleMs: 12000 }],
  expertPlusPools: [{ group: 'labs-detour', pool: 'detour_8x8', cols: 8, rows: 8, style: 'detour', tier: 'Expert+', totalTier: 12, budgetSec: 120, perPuzzleMs: 15000 }],
  bonusPools: [{ group: 'labs-detour', pool: 'detour_12x12', cols: 12, rows: 12, style: 'detour', total: 12, budgetSec: 180, perPuzzleMs: 25000 }],
});

BOOK_RECIPES.push({
  id: 'uchisoto-intro',
  name: 'Uchisoto intro',
  label: '🌱 Intro (6×6–6×7)',
  group: 'Labs',
  sub: 'Uchisoto',
  glob: 'intro_uchisoto_6x6,intro_uchisoto_6x7',
  limit: 100,
  onlyTier: 'Beginner',
  balanceGroups: true,
  blurb: 'Small 6×6 and 6×7 Beginner Uchisoto warm-ups (created by Naoki Inaba), easiest first.',
});
POOL_JOBS.push(
  makePoolJob({ group: 'labs-uchisoto', pool: 'intro_uchisoto_6x6', cols: 6, rows: 6, style: 'full-uchisoto', tier: 'Beginner', total: 55, budgetSec: 90, perPuzzleMs: 6000 }),
  makePoolJob({ group: 'labs-uchisoto', pool: 'intro_uchisoto_6x7', cols: 7, rows: 6, style: 'full-uchisoto', tier: 'Beginner', total: 55, budgetSec: 90, perPuzzleMs: 8000 }),
);

addMultiTierBook({
  id: 'simple-uchisoto-8x8',
  name: 'Uchisoto (8×8)',
  label: '◐ Uchisoto (8×8)',
  group: 'Labs',
  sub: 'Uchisoto',
  stratifyMix: true,
  blurb: '500 Uchisoto puzzles (created by Naoki Inaba) across Beginner through Expert — visit every dot while keeping every IN room inside and every OUT room outside.',
  pools: [{ group: 'uchisoto', pool: 'full_uchisoto_8x8', cols: 8, rows: 8, style: 'full-uchisoto', mixPalette: PAL_SIMPLE_LX, needs: [52, 204, 204, 52], budgetSec: 180, perPuzzleMs: 12000 }],
});


