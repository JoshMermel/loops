// Single source of truth for shipped book recipes, manifest hierarchy, and library pool jobs.
// Consumed by `tools/build_all_books.mjs`, `tools/fill_pools.mjs`, and `tests/books.test.mjs`.

const FAMILY_ICONS = {
  Masyu: '⚪',
  Slitherlink: '🔢',
  'Mid-loop': '🎯',
  'Castle Wall': '🏰',
  Corral: '🐄',
  Geradeweg: '📏',
  Shingoki: '🚦',
  'Balance Loop': '⚖️',
  'Simple Loop': '🔁',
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
  'Geradeweg + Masyu': 'Geradeweg straight-length squares paired with Masyu circles.',
  'Geradeweg + Slitherlink': 'Geradeweg straight-length squares paired with numbered Slitherlink cells.',
  'Geradeweg + Mid-loop': 'Geradeweg straight-length squares paired with teal Mid-loop midpoint dots.',
  'Geradeweg + Castle Wall': 'Geradeweg straight-length squares paired with Castle Wall blocks and arrows.',
  'Geradeweg + Corral': 'Geradeweg straight-length squares paired with Corral sightline numbers.',
  'Geradeweg + Simple Loop': 'Geradeweg straight-length squares on a Simple Loop visiting every dot.',
  'Shingoki + Masyu': 'Shingoki straight/turn diamonds paired with Masyu circles.',
  'Shingoki + Slitherlink': 'Shingoki straight/turn diamonds paired with numbered Slitherlink cells.',
  'Shingoki + Mid-loop': 'Shingoki straight/turn diamonds paired with teal Mid-loop midpoint dots.',
  'Shingoki + Castle Wall': 'Shingoki straight/turn diamonds paired with Castle Wall blocks and arrows.',
  'Shingoki + Corral': 'Shingoki straight/turn diamonds paired with Corral sightline numbers.',
  'Shingoki + Simple Loop': 'Shingoki straight/turn diamonds on a Simple Loop visiting every dot.',
  'Geradeweg + Shingoki': 'Geradeweg straight-length squares paired with Shingoki arm-sum diamonds.',
  'Balance Loop + Masyu': 'Balance Loop equal/unequal-arm hexagons paired with Masyu circles.',
  'Balance Loop + Slitherlink': 'Balance Loop hexagons paired with numbered Slitherlink cells.',
  'Balance Loop + Mid-loop': 'Balance Loop hexagons paired with teal Mid-loop midpoint dots.',
  'Balance Loop + Castle Wall': 'Balance Loop hexagons paired with Castle Wall blocks and arrows.',
  'Balance Loop + Corral': 'Balance Loop hexagons paired with Corral sightline numbers.',
  'Balance Loop + Simple Loop': 'Balance Loop hexagons on a Simple Loop visiting every dot.',
  'Geradeweg + Balance Loop': 'Geradeweg straight-length squares paired with Balance Loop hexagons.',
  'Shingoki + Balance Loop': 'Shingoki straight/turn diamonds paired with Balance Loop hexagons.',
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
      blurb: 'Small Beginner warm-ups to learn Masyu, Slitherlink, Mid-loop, Castle Wall, Corral, Geradeweg, Shingoki, Balance Loop, and Simple Loop.',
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
        'Sheep & Wolves': {
          icon: '🐑',
          blurb: 'Slitherlink with sheep (inside the loop) and wolves (outside) across four sizes and varied clue balances.',
        },
        'Block Slitherlink': {
          icon: '🧩',
          blurb: 'Slitherlink with merged polyomino tiles (Jigsaw, Pentominoes, and Monoliths) — the loop cannot cut through a tile, and each number counts its loop sides.',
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
      name: 'Geradeweg',
      icon: '📏',
      blurb: 'Every rounded square gives the exact length of its straight loop segment — if the loop turns there, both arms must have that length.',
      subs: {
        Classic: {
          icon: '📚',
          blurb: 'Standard Geradeweg boards by size, from 8×8 up to tall 10×16.',
          subs: {
            '8×8': { icon: '8️⃣', blurb: 'Compact 8×8 boards across all four difficulties.' },
            '10×10': { icon: '🔟', blurb: 'Classic 10×10 boards across all four difficulties.' },
            '12×12': { icon: '🔷', blurb: 'Big 12×12 boards across all four difficulties.' },
            '10×16': { icon: '📏', blurb: 'Tall magazine-page 10×16 boards across all four difficulties.' },
          },
        },
        Bonus: { icon: '🎁', blurb: 'Pre-filled Geradeweg challenges and themed variations.' },
        Hybrids: hybridsSubFor('Geradeweg'),
      },
    },
    {
      name: 'Shingoki',
      icon: '🚦',
      blurb: 'Go straight through white diamonds and turn 90° at dark diamonds — each number is the sum of its two straight arms.',
      subs: {
        Classic: {
          icon: '📚',
          blurb: 'Standard Shingoki boards by size, from 8×8 up to tall 10×16.',
          subs: {
            '8×8': { icon: '8️⃣', blurb: 'Compact 8×8 boards across all four difficulties.' },
            '10×10': { icon: '🔟', blurb: 'Classic 10×10 boards across all four difficulties.' },
            '12×12': { icon: '🔷', blurb: 'Big 12×12 boards across all four difficulties.' },
            '10×16': { icon: '📏', blurb: 'Tall magazine-page 10×16 boards across all four difficulties.' },
          },
        },
        Bonus: { icon: '🎁', blurb: 'Themed Shingoki variations: All white, All black, Gray mixed, and All gray.' },
        Hybrids: hybridsSubFor('Shingoki'),
      },
    },
    {
      name: 'Balance Loop',
      icon: '⚖️',
      blurb: 'Match equal straight arms at white hexagons and unequal arms at dark hexagons (going straight or turning 90°); numbers give the sum of both arms.',
      subs: {
        Classic: {
          icon: '📚',
          blurb: 'Standard Balance Loop boards by size, from 8×8 up to tall 10×16.',
          subs: {
            '8×8': { icon: '8️⃣', blurb: 'Compact 8×8 boards across all four difficulties.' },
            '10×10': { icon: '🔟', blurb: 'Classic 10×10 boards across all four difficulties.' },
            '12×12': { icon: '🔷', blurb: 'Big 12×12 boards across all four difficulties.' },
            '10×16': { icon: '📏', blurb: 'Tall magazine-page 10×16 boards across all four difficulties.' },
          },
        },
        Bonus: { icon: '🎁', blurb: 'Unnumbered, All white, and All black Balance Loop variations (24-puzzle tasting books).' },
        Hybrids: hybridsSubFor('Balance Loop'),
      },
    },
    {
      name: 'Simple Loop',
      icon: '🔁',
      blurb: 'Visit every single dot on the grid — Classic givens, Uchisoto, Entry-Exit, Double Back, Detour, Bonus themes, and Hybrids.',
      subs: {
        Classic: {
          icon: '📚',
          blurb: 'Visit every dot on an 8×8 grid guided by given lines, given walls, or both.',
        },
        Uchisoto: {
          icon: '◐',
          blurb: 'Created by Naoki Inaba — visit every dot in one single loop while keeping every IN room inside the loop and every OUT room outside.',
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
        Bonus: {
          icon: '🎁',
          blurb: 'Themed Simple Loop variations: Swiss cheese and Symmetry.',
        },
        Hybrids: hybridsSubFor('Simple Loop'),
      },
    },
    {
      name: 'Labs',
      icon: '🧪',
      blurb: 'Experimental loop genres — each with a Beginner intro and an 8×8 (or 7×7) book.',
      subs: {
        Myopia: {
          icon: '↔️',
          blurb: 'Arrows inside squares point toward the closest orthogonal loop segment(s).',
        },
        'Dotchi-Loop': {
          icon: '⚪',
          blurb: 'Visit every white circle and avoid every black circle — inside each room, all white circles either all go straight or all turn 90°.',
        },
        'Water Walk': {
          icon: '🌊',
          blurb: 'Visit every numbered land circle — cross at most 2 consecutive water tiles in a row, and match each number to the length of its uninterrupted land stretch.',
        },
        'Vertex Slitherlink': {
          icon: '📐',
          blurb: 'Each corner-bracketed number (0–4) inside a square counts how many of that square’s four corners (dots) the single closed loop visits.',
        },
        'Mukkonn Enn': {
          icon: '🧭',
          blurb: 'Visit every dot — whenever the loop leaves a clue tile in a numbered direction, go straight for exactly that many segments before turning 90° (unused directions are ignored).',
        },
        'Maxi Loop': {
          icon: '📏',
          blurb: 'Visit every dot across bordered rooms — each corner number tells the exact longest unbroken stay (consecutive dots, turns allowed) inside that room.',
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
const PAL_SLITHER_SHEEP = [
  { mix: { S: 0.70, IO: 0.30 }, weight: 6 },
  { mix: { S: 0.50, IO: 0.50 }, weight: 10 },
  { mix: { S: 0.35, IO: 0.65 }, weight: 4 },
];
const PAL_SLITHER_SHEEP_EP = [
  { mix: { S: 0.70, IO: 0.30 }, weight: 6 },
  { mix: { S: 0.50, IO: 0.50 }, weight: 3 },
  { mix: { S: 0.35, IO: 0.65 }, weight: 1 },
];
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
  id, namePrefix, name, label, group, sub, sub2, alsoIn, blurb,
  tiers = '50,200,200,50', bands, expertPlus, bonusPools, expertPlusPools,
  balanceGroups, interleaveGroups, maxRun, stratifyMix, mixTargets,
  pools,
}) {
  const tierBands = bandsString(bands);
  const glob = pools.map((p) => p.pool).join(',');
  const bonusGlob = bonusPools ? bonusPools.map((p) => p.pool).join(',') : undefined;
  BOOK_RECIPES.push({
    id,
    ...(namePrefix ? { namePrefix } : {}),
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
    ...(mixTargets ? { mixTargets } : {}),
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
  id: 'geradeweg-intro', name: 'Geradeweg intro', label: '📏 Geradeweg',
  blurb: 'Small 6×6 and 7×7 Beginner Geradeweg warm-ups, easiest first.',
  pools: [
    { group: 'labs-geradeweg', pool: 'intro_geradeweg_6x6', cols: 6, rows: 6, style: 'geradeweg', tier: 'Beginner', total: 55, budgetSec: 40, perPuzzleMs: 6000 },
    { group: 'labs-geradeweg', pool: 'intro_geradeweg_7x7', cols: 7, rows: 7, style: 'geradeweg', tier: 'Beginner', total: 55, budgetSec: 40, perPuzzleMs: 8000 },
  ],
});
addIntroBook({
  id: 'shingoki-intro', name: 'Shingoki intro', label: '🚦 Shingoki',
  blurb: 'Small 6×6 and 7×7 Beginner Shingoki warm-ups, easiest first.',
  pools: [
    { group: 'labs-shingoki', pool: 'intro_shingoki_6x6', cols: 6, rows: 6, style: 'shingoki', tier: 'Beginner', total: 55, budgetSec: 40, perPuzzleMs: 6000 },
    { group: 'labs-shingoki', pool: 'intro_shingoki_7x7', cols: 7, rows: 7, style: 'shingoki', tier: 'Beginner', total: 55, budgetSec: 40, perPuzzleMs: 8000 },
  ],
});
addIntroBook({
  id: 'balance-intro', name: 'Balance Loop intro', label: '⚖️ Balance Loop',
  blurb: 'Small 6×6 and 7×7 Beginner Balance Loop warm-ups, easiest first.',
  pools: [
    { group: 'labs-balance', pool: 'intro_balance_6x6', cols: 6, rows: 6, style: 'balance', tier: 'Beginner', total: 55, budgetSec: 60, perPuzzleMs: 8000 },
    { group: 'labs-balance', pool: 'intro_balance_7x7', cols: 7, rows: 7, style: 'balance', tier: 'Beginner', total: 55, budgetSec: 60, perPuzzleMs: 10000 },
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
  bands: [365, 10, 230, 30, 610, 124, 1900], expertPlus: 10,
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
  ['pat_circle_10x10', 10, 10, 'circle-ring', 22, 90, 15000],
  ['pat_brackets_10x10', 10, 10, 'brackets', 22, 60, 15000],
  ['pat_stairs_9x9', 9, 9, 'stairs', 25, 45, 12000],
  ['pat_smallx_9x9', 9, 9, 'small-x', 25, 45, 12000],
];
BOOK_RECIPES.push({
  id: 'masyu-patterns', name: 'Patterns', label: '💠 Patterns (9×9 – 13×13)', group: 'Masyu', sub: 'Bonus',
  glob: PATTERN_POOLS.map((p) => p[0]).join(','),
  tierBands: '0:,0:,0:,0:1320', interleaveGroups: true, maxRun: 2,
  blurb: 'Curated geometric shapes — lattice, 2×2 blocks, circle ring, corner brackets, diagonal stairs, and four small Xs.',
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
addMultiTierBook({
  id: 'slither-no3-7x7', name: 'Slitherlink — No 3s (7×7)', label: '🚫 No 3s (7×7)', group: 'Slitherlink', sub: 'Bonus',
  tiers: '4,8,8,4',
  blurb: '24 tasting Slitherlink puzzles with only 0s, 1s, and 2s (no 3s at all) across Beginner through Expert.',
  pools: [{ group: 'slither-digits', pool: 'slither_no3_8x8', cols: 8, rows: 8, style: 'slither-no3', needs: [8, 14, 14, 8], budgetSec: 180, perPuzzleMs: 12000 }],
});
addMultiTierBook({
  id: 'slither-odd-7x7', name: 'Slitherlink — Odd only (7×7)', label: '1️⃣3️⃣ Odd only (7×7)', group: 'Slitherlink', sub: 'Bonus',
  tiers: '4,8,8,4',
  blurb: '24 tasting Slitherlink puzzles using only odd numbers (1s and 3s) across Beginner through Expert.',
  pools: [{ group: 'slither-digits', pool: 'slither_odd_8x8', cols: 8, rows: 8, style: 'slither-odd', needs: [8, 14, 14, 8], budgetSec: 180, perPuzzleMs: 12000 }],
});
addMultiTierBook({
  id: 'slither-patterns', name: 'Slitherlink — Patterns', label: '💠 Patterns (7×7)', group: 'Slitherlink', sub: 'Bonus',
  tiers: '4,8,8,4',
  blurb: '24 tasting Slitherlink puzzles arranged in crisp geometric patterns — checkerboard, stripes, 4-windowpane, and concentric frames.',
  pools: [{ group: 'bonus-patterns', pool: 'slither_patterns_8x8', cols: 8, rows: 8, style: 'slither', needs: [4, 8, 8, 4], budgetSec: 120, perPuzzleMs: 12000 }],
});
addMultiTierBook({
  id: 'slither-sheep-7x7', name: 'Sheep & Wolves (7×7)', label: '7️⃣ 7×7', group: 'Slitherlink', sub: 'Sheep & Wolves',
  tiers: '50,200,200,50', expertPlus: 10, stratifyMix: true, mixTargets: [0.20, 0.50, 0.30],
  blurb: '500 compact 7×7 Sheep & Wolves Slitherlink puzzles (Beginner through Expert) — keep every sheep inside the loop and every wolf outside, across varied clue balances, plus Expert+ bonus puzzles.',
  pools: [{ group: 'slither-sheep', pool: 'slither_sheep_8x8', cols: 8, rows: 8, style: 'slither-inout', mixPalette: PAL_SLITHER_SHEEP, needs: [70, 280, 280, 70], budgetSec: 240, perPuzzleMs: 12000 }],
  expertPlusPools: [{ group: 'slither-sheep-ep', pool: 'slither_sheep_8x8', cols: 8, rows: 8, style: 'slither-inout', mixPalette: PAL_SLITHER_SHEEP_EP, tier: 'Expert+', totalTier: 10, budgetSec: 90, perPuzzleMs: 15000 }],
});
addMultiTierBook({
  id: 'slither-sheep-10x10', name: 'Sheep & Wolves (10×10)', label: '🔟 10×10', group: 'Slitherlink', sub: 'Sheep & Wolves',
  tiers: '50,200,200,50', expertPlus: 10, stratifyMix: true, mixTargets: [0.20, 0.50, 0.30],
  blurb: '500 classic 10×10 Sheep & Wolves Slitherlink puzzles (Beginner through Expert) — keep every sheep inside the loop and every wolf outside, across varied clue balances, plus Expert+ bonus puzzles.',
  pools: [{ group: 'slither-sheep', pool: 'slither_sheep_11x11', cols: 11, rows: 11, style: 'slither-inout', mixPalette: PAL_SLITHER_SHEEP, needs: [70, 280, 280, 70], budgetSec: 600, perPuzzleMs: 18000 }],
  expertPlusPools: [{ group: 'slither-sheep-ep', pool: 'slither_sheep_11x11', cols: 11, rows: 11, style: 'slither-inout', mixPalette: PAL_SLITHER_SHEEP_EP, tier: 'Expert+', totalTier: 10, budgetSec: 360, perPuzzleMs: 60000 }],
});
addMultiTierBook({
  id: 'slither-sheep-12x12', name: 'Sheep & Wolves (12×12)', label: '🔷 12×12', group: 'Slitherlink', sub: 'Sheep & Wolves',
  tiers: '50,200,200,50', expertPlus: 10, stratifyMix: true, mixTargets: [0.20, 0.50, 0.30],
  blurb: '500 big 12×12 Sheep & Wolves Slitherlink puzzles (Beginner through Expert) — keep every sheep inside the loop and every wolf outside, across varied clue balances, plus Expert+ bonus puzzles.',
  pools: [{ group: 'slither-sheep-large', pool: 'slither_sheep_13x13', cols: 13, rows: 13, style: 'slither-inout', mixPalette: PAL_SLITHER_SHEEP, needs: [70, 280, 280, 70], budgetSec: 1200, perPuzzleMs: 25000 }],
  expertPlusPools: [{ group: 'slither-sheep-ep', pool: 'slither_sheep_13x13', cols: 13, rows: 13, style: 'slither-inout', mixPalette: PAL_SLITHER_SHEEP_EP, tier: 'Expert+', totalTier: 10, budgetSec: 360, perPuzzleMs: 60000 }],
});
addMultiTierBook({
  id: 'slither-sheep-10x16', name: 'Sheep & Wolves (10×16)', label: '📏 10×16', group: 'Slitherlink', sub: 'Sheep & Wolves',
  tiers: '50,200,200,50', expertPlus: 10, stratifyMix: true, mixTargets: [0.20, 0.50, 0.30],
  blurb: '500 tall 10×16 Sheep & Wolves Slitherlink puzzles (Beginner through Expert) — keep every sheep inside the loop and every wolf outside, across varied clue balances.',
  pools: [{ group: 'slither-sheep-large', pool: 'slither_sheep_11x17', cols: 11, rows: 17, style: 'slither-inout', mixPalette: PAL_SLITHER_SHEEP, needs: [70, 280, 280, 70], budgetSec: 1800, perPuzzleMs: 30000 }],
  expertPlusPools: [{ group: 'slither-sheep-ep', pool: 'slither_sheep_11x17', cols: 11, rows: 17, style: 'slither-inout', mixPalette: PAL_SLITHER_SHEEP_EP, tier: 'Expert+', totalTier: 10, budgetSec: 420, perPuzzleMs: 60000 }],
});

// ---- Block Slitherlink (promoted from Labs into Slitherlink)
BOOK_RECIPES.push({
  id: 'blockslither-intro',
  name: 'Block Slitherlink intro',
  label: '🌱 Intro (5×5–6×6)',
  group: 'Slitherlink',
  sub: 'Block Slitherlink',
  glob: 'intro_blockslither_jigsaw_5x5,intro_blockslither_jigsaw_6x6',
  limit: 100,
  onlyTier: 'Beginner',
  balanceGroups: true,
  blurb: 'Small 5×5 and 6×6 Beginner Jigsaw Block Slitherlink warm-ups with merged polyomino tiles, easiest first.',
});
POOL_JOBS.push(
  makePoolJob({ group: 'slither-block', pool: 'intro_blockslither_jigsaw_5x5', cols: 6, rows: 6, style: 'blockslither-jigsaw', tier: 'Beginner', total: 55, budgetSec: 60, perPuzzleMs: 4000 }),
  makePoolJob({ group: 'slither-block', pool: 'intro_blockslither_jigsaw_6x6', cols: 7, rows: 7, style: 'blockslither-jigsaw', tier: 'Beginner', total: 55, budgetSec: 60, perPuzzleMs: 5000 }),
);

addMultiTierBook({
  id: 'blockslither-jigsaw-8x8',
  namePrefix: 'BLOCKSLITHER-JIGSAW-7X7',
  name: 'Jigsaw Block Slitherlink (7×7)',
  label: '🧱 Jigsaw (7×7)',
  group: 'Slitherlink',
  sub: 'Block Slitherlink',
  tiers: '50,200,200,50',
  expertPlus: 10,
  blurb: '500 compact 7×7 full-tiled Jigsaw Block Slitherlink puzzles across Beginner through Expert (polyomino tiles with clean unnumbered tiles and occasional merged 0s).',
  pools: [{ group: 'slither-block', pool: 'blockslither_jigsaw_8x8', cols: 8, rows: 8, style: 'blockslither-jigsaw', needs: [54, 208, 208, 54], budgetSec: 240, perPuzzleMs: 10000 }],
  expertPlusPools: [{ group: 'slither-block-ep', pool: 'blockslither_jigsaw_8x8', cols: 8, rows: 8, style: 'blockslither-jigsaw', tier: 'Expert+', totalTier: 10, budgetSec: 90, perPuzzleMs: 12000 }],
});

addMultiTierBook({
  id: 'blockslither-jigsaw-10x10',
  name: 'Jigsaw Block Slitherlink (10×10)',
  label: '🧱 Jigsaw (10×10)',
  group: 'Slitherlink',
  sub: 'Block Slitherlink',
  tiers: '50,200,200,50',
  expertPlus: 10,
  blurb: '500 classic 10×10 full-tiled Jigsaw Block Slitherlink puzzles across Beginner through Expert (polyomino tiles with clean unnumbered tiles and occasional merged 0s).',
  pools: [{ group: 'slither-block', pool: 'blockslither_jigsaw_11x11', cols: 11, rows: 11, style: 'blockslither-jigsaw', needs: [54, 208, 208, 54], budgetSec: 360, perPuzzleMs: 12000 }],
  expertPlusPools: [{ group: 'slither-block-ep', pool: 'blockslither_jigsaw_11x11', cols: 11, rows: 11, style: 'blockslither-jigsaw', tier: 'Expert+', totalTier: 10, budgetSec: 90, perPuzzleMs: 15000 }],
});

addMultiTierBook({
  id: 'blockslither-pentomino',
  name: 'Pentomino Slitherlink (6×10)',
  label: '🔷 Pentominoes (6×10)',
  group: 'Slitherlink',
  sub: 'Block Slitherlink',
  tiers: '50,200,200,50',
  blurb: '500 puzzles tiled by all 12 free pentominoes (one of each) on a 6×10 rectangle, across Beginner through Expert.',
  pools: [{ group: 'slither-block', pool: 'blockslither_pent_6x10', cols: 11, rows: 7, style: 'blockslither-pentomino', needs: [54, 208, 208, 54], budgetSec: 240, perPuzzleMs: 10000 }],
});

addMultiTierBook({
  id: 'blockslither-center-8x8',
  namePrefix: 'BLOCKSLITHER-MONOLITH-7X7',
  name: 'Monolith Slitherlink 3×3 (7×7)',
  label: '🏛️ Monolith 3×3 (7×7)',
  group: 'Slitherlink',
  sub: 'Block Slitherlink',
  tiers: '50,200,200,50',
  expertPlus: 10,
  blurb: '500 Monolith Slitherlink puzzles across Beginner through Expert on a 7×7 square grid anchored by a dead-center numbered 3×3 monolith.',
  pools: [{ group: 'slither-block', pool: 'blockslither_center_8x8', cols: 8, rows: 8, style: 'blockslither-center', needs: [54, 208, 208, 54], budgetSec: 360, perPuzzleMs: 10000 }],
  expertPlusPools: [{ group: 'slither-block-ep', pool: 'blockslither_center_8x8', cols: 8, rows: 8, style: 'blockslither-center', tier: 'Expert+', totalTier: 10, budgetSec: 90, perPuzzleMs: 12000 }],
});

addMultiTierBook({
  id: 'blockslither-quad-12x12',
  name: 'Quad Monolith Slitherlink (12×12)',
  label: '🏛️ Quad Monolith (12×12)',
  group: 'Slitherlink',
  sub: 'Block Slitherlink',
  tiers: '50,200,200,50',
  expertPlus: 10,
  blurb: '500 puzzles on a 12×12 square grid with four symmetric 3×3 monoliths separated by 2-square lanes, across Beginner through Expert.',
  pools: [{ group: 'slither-block-quad', pool: 'blockslither_quad_13x13', cols: 13, rows: 13, style: 'blockslither-quad', needs: [54, 208, 208, 54], budgetSec: 420, perPuzzleMs: 15000 }],
  expertPlusPools: [{ group: 'slither-block-quad-ep', pool: 'blockslither_quad_13x13', cols: 13, rows: 13, style: 'blockslither-quad', tier: 'Expert+', totalTier: 10, budgetSec: 360, perPuzzleMs: 20000 }],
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
addMultiTierBook({
  id: 'castle-patterns', name: 'Castle Wall — Patterns', label: '💠 Patterns (9×9 – 10×10)', group: 'Castle Wall', sub: 'Bonus',
  tiers: '4,8,8,4',
  blurb: '24 tasting Castle Wall puzzles arranged in bold architectural lattices — 4×4 pillars, 4×3 pillar stripes, 3×4 columns, and diamond + center.',
  pools: [{ group: 'bonus-patterns', pool: 'castle_patterns_9x9', cols: 9, rows: 9, style: 'castle', needs: [4, 8, 8, 4], budgetSec: 120, perPuzzleMs: 15000 }],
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
addMultiTierBook({
  id: 'corral-patterns', name: 'Corral — Patterns', label: '💠 Patterns (7×7)', group: 'Corral', sub: 'Bonus',
  tiers: '4,8,8,4',
  blurb: '24 tasting Corral puzzles arranged in geometric patterns — Inside & Outside checkerboard, X-cross, and diamond, plus mystery gray checkerboard and 4-windowpane.',
  pools: [{ group: 'bonus-patterns', pool: 'corral_patterns_8x8', cols: 8, rows: 8, style: 'corral-inout', needs: [4, 8, 8, 4], budgetSec: 120, perPuzzleMs: 12000 }],
});

// ============================================================ Geradeweg, Shingoki & Balance Loop Classic & Bonus

addClassicFamily({
  prefix: 'geradeweg',
  titlePrefix: 'Geradeweg',
  group: 'Geradeweg',
  style: 'geradeweg',
  tierBlurbs: [
    'Warm-up Geradeweg boards using core straight-length caps, turn-arm equality, and wall bounces.',
    'Run-fit bounds, arm-parity exclusions, and basic Inside/Outside shading.',
    'Loop topology, crossing parity, and short single-thread lookahead.',
    'Deep lookahead chains on pure Geradeweg grids.',
  ],
  sizes: [
    { slug: '8x8', dimLabel: '8×8', pool: 'geradeweg_8x8', cols: 8, rows: 8, fillGroup: 'geradeweg-classic', budgetSec: 480, perPuzzleMs: 12000 },
    { slug: '10x10', dimLabel: '10×10', pool: 'geradeweg_10x10', cols: 10, rows: 10, fillGroup: 'geradeweg-classic', budgetSec: 720, perPuzzleMs: 18000 },
    { slug: '12x12', dimLabel: '12×12', pool: 'geradeweg_12x12', cols: 12, rows: 12, fillGroup: 'geradeweg-classic', budgetSec: 1200, perPuzzleMs: 25000 },
    { slug: '10x16', dimLabel: '10×16', pool: 'geradeweg_10x16', cols: 10, rows: 16, fillGroup: 'geradeweg-classic', budgetSec: 1500, perPuzzleMs: 30000 },
  ],
});

addMultiTierBook({
  id: 'geradeweg-sky-6x18',
  name: 'Geradeweg — Skyscraper',
  label: '🏙️ Skyscraper (6×18)',
  group: 'Geradeweg',
  sub: 'Bonus',
  tiers: '50,200,200,50',
  expertPlus: 10,
  blurb: 'Tall, narrow Geradeweg towers with long vertical straight runs.',
  pools: [{ group: 'themed-bonus', pool: 'geradeweg_sky_6x18', cols: 6, rows: 18, style: 'geradeweg', needs: [52, 204, 204, 52], budgetSec: 480, perPuzzleMs: 18000 }],
  expertPlusPools: [{ group: 'themed-bonus-finales', pool: 'geradeweg_sky_6x18', cols: 6, rows: 18, style: 'geradeweg', tier: 'Expert+', totalTier: 10, budgetSec: 240, perPuzzleMs: 25000 }],
  bonusPools: [{ group: 'themed-bonus-finales', pool: 'geradeweg_sky_6x36', cols: 6, rows: 36, style: 'geradeweg', total: 10, budgetSec: 240, perPuzzleMs: 25000 }],
});

addMultiTierBook({
  id: 'geradeweg-sym-9x9',
  name: 'Geradeweg — Symmetry',
  label: '🪞 Symmetry (9×9)',
  group: 'Geradeweg',
  sub: 'Bonus',
  tiers: '50,200,200,50',
  expertPlus: 10,
  balanceGroups: true,
  interleaveGroups: true,
  maxRun: 2,
  blurb: 'Mirror, diagonal, and 180° symmetric Geradeweg clues and loops.',
  pools: [
    { group: 'themed-bonus', pool: 'geradeweg_sym_rot180_9x9', cols: 9, rows: 9, style: 'geradeweg', layout: 'rot180', needs: [18, 68, 68, 18], budgetSec: 300, perPuzzleMs: 15000 },
    { group: 'themed-bonus', pool: 'geradeweg_sym_mirror_9x9', cols: 9, rows: 9, style: 'geradeweg', layout: 'mirror', needs: [18, 68, 68, 18], budgetSec: 300, perPuzzleMs: 15000 },
    { group: 'themed-bonus', pool: 'geradeweg_sym_transpose_9x9', cols: 9, rows: 9, style: 'geradeweg', layout: 'transpose', needs: [18, 68, 68, 18], budgetSec: 300, perPuzzleMs: 15000 },
  ],
  expertPlusPools: [
    { group: 'themed-bonus-finales', pool: 'geradeweg_sym_rot180_9x9', cols: 9, rows: 9, style: 'geradeweg', layout: 'rot180', tier: 'Expert+', totalTier: 4, budgetSec: 180, perPuzzleMs: 20000 },
    { group: 'themed-bonus-finales', pool: 'geradeweg_sym_mirror_9x9', cols: 9, rows: 9, style: 'geradeweg', layout: 'mirror', tier: 'Expert+', totalTier: 4, budgetSec: 180, perPuzzleMs: 20000 },
    { group: 'themed-bonus-finales', pool: 'geradeweg_sym_transpose_9x9', cols: 9, rows: 9, style: 'geradeweg', layout: 'transpose', tier: 'Expert+', totalTier: 4, budgetSec: 180, perPuzzleMs: 20000 },
  ],
  bonusPools: [
    { group: 'themed-bonus-finales', pool: 'geradeweg_sym_rot180_13x13', cols: 13, rows: 13, style: 'geradeweg', layout: 'rot180', total: 4, budgetSec: 180, perPuzzleMs: 20000 },
    { group: 'themed-bonus-finales', pool: 'geradeweg_sym_mirror_13x13', cols: 13, rows: 13, style: 'geradeweg', layout: 'mirror', total: 4, budgetSec: 180, perPuzzleMs: 20000 },
    { group: 'themed-bonus-finales', pool: 'geradeweg_sym_transpose_13x13', cols: 13, rows: 13, style: 'geradeweg', layout: 'transpose', total: 4, budgetSec: 180, perPuzzleMs: 20000 },
  ],
});
addMultiTierBook({
  id: 'geradeweg-patterns', name: 'Geradeweg — Patterns', label: '💠 Patterns (7×7)', group: 'Geradeweg', sub: 'Bonus',
  tiers: '4,8,8,4',
  blurb: '24 tasting Geradeweg puzzles arranged in geometric frames — hollow square, hashtag frame, and diamond + center.',
  pools: [{ group: 'bonus-patterns', pool: 'geradeweg_patterns_7x7', cols: 7, rows: 7, style: 'geradeweg', needs: [4, 8, 8, 4], budgetSec: 120, perPuzzleMs: 15000 }],
});

addClassicFamily({
  prefix: 'shingoki',
  titlePrefix: 'Shingoki',
  group: 'Shingoki',
  style: 'shingoki',
  tierBlurbs: [
    'Warm-up Shingoki boards using straight/turn axis forces and direct arm-sum caps.',
    'Arm-fit bounds, turn-reach exclusions, and basic Inside/Outside shading.',
    'Diamond shading, loop topology, and short single-thread lookahead.',
    'Deep lookahead chains on pure Shingoki grids.',
  ],
  sizes: [
    { slug: '8x8', dimLabel: '8×8', pool: 'shingoki_8x8', cols: 8, rows: 8, fillGroup: 'shingoki-classic', budgetSec: 480, perPuzzleMs: 12000 },
    { slug: '10x10', dimLabel: '10×10', pool: 'shingoki_10x10', cols: 10, rows: 10, fillGroup: 'shingoki-classic', budgetSec: 720, perPuzzleMs: 18000 },
    { slug: '12x12', dimLabel: '12×12', pool: 'shingoki_12x12', cols: 12, rows: 12, fillGroup: 'shingoki-classic', budgetSec: 1200, perPuzzleMs: 25000 },
    { slug: '10x16', dimLabel: '10×16', pool: 'shingoki_10x16', cols: 10, rows: 16, fillGroup: 'shingoki-classic', budgetSec: 1800, perPuzzleMs: 30000 },
  ],
  mixPalette: PAL_MASYU_WB,
  stratifyMix: true,
});

addMultiTierBook({
  id: 'shingoki-white-8x8',
  name: 'All-white Shingoki (8×8)',
  label: '⚪ All white (8×8)',
  group: 'Shingoki',
  sub: 'Bonus',
  tiers: '50,200,200,50',
  blurb: '500 all-white Shingoki puzzles across Beginner through Expert (every diamond goes straight through with exact segment length), plus oversized 12×12 bonus finales.',
  pools: [{ group: 'labs-shingoki-twists', pool: 'shingoki_white_8x8', cols: 8, rows: 8, style: 'shingoki-white', needs: [52, 204, 204, 52], budgetSec: 360, perPuzzleMs: 15000 }],
  bonusPools: [{ group: 'labs-shingoki-twists', pool: 'shingoki_white_12x12', cols: 12, rows: 12, style: 'shingoki-white', total: 12, budgetSec: 180, perPuzzleMs: 25000 }],
});

addMultiTierBook({
  id: 'shingoki-black-8x8',
  name: 'All-black Shingoki (8×8)',
  label: '⚫ All black (8×8)',
  group: 'Shingoki',
  sub: 'Bonus',
  tiers: '50,200,200,50',
  blurb: '500 all-black Shingoki puzzles across Beginner through Expert (every diamond turns 90° with arm-length sum), plus oversized 12×12 bonus finales.',
  pools: [{ group: 'labs-shingoki-twists', pool: 'shingoki_black_8x8', cols: 8, rows: 8, style: 'shingoki-black', needs: [52, 204, 204, 52], budgetSec: 360, perPuzzleMs: 12000 }],
  bonusPools: [{ group: 'labs-shingoki-twists', pool: 'shingoki_black_12x12', cols: 12, rows: 12, style: 'shingoki-black', total: 12, budgetSec: 180, perPuzzleMs: 25000 }],
});

addMultiTierBook({
  id: 'shingoki-gray-8x8',
  name: 'Gray Shingoki (8×8)',
  label: '🔘 Gray mixed (8×8)',
  group: 'Shingoki',
  sub: 'Bonus',
  tiers: '4,8,8,4',
  blurb: '24 Shingoki puzzles mixing white, dark, and mystery gray diamonds (Beginner through Expert) — gray diamonds may go straight or turn 90°.',
  pools: [{ group: 'shingoki-gray-twists', pool: 'shingoki_gray_8x8', cols: 8, rows: 8, style: 'shingoki-gray', needs: [6, 10, 10, 6], budgetSec: 180, perPuzzleMs: 12000 }],
});

addMultiTierBook({
  id: 'shingoki-allgray-8x8',
  name: 'All-gray Shingoki (8×8)',
  label: '🌫️ All gray (8×8)',
  group: 'Shingoki',
  sub: 'Bonus',
  tiers: '4,8,8,4',
  blurb: '24 all-gray Shingoki puzzles across Beginner through Expert — every diamond may go straight or turn 90°, with its number giving the sum of both arms.',
  pools: [{ group: 'shingoki-gray-twists', pool: 'shingoki_allgray_8x8', cols: 8, rows: 8, style: 'shingoki-allgray', needs: [6, 10, 10, 6], budgetSec: 180, perPuzzleMs: 12000 }],
});

addMultiTierBook({
  id: 'shingoki-sky-6x18',
  name: 'Shingoki — Skyscraper',
  label: '🏙️ Skyscraper (6×18)',
  group: 'Shingoki',
  sub: 'Bonus',
  tiers: '50,200,200,50',
  expertPlus: 10,
  blurb: 'Tall, narrow Shingoki towers with sweeping vertical arm sums.',
  pools: [{ group: 'themed-bonus', pool: 'shingoki_sky_6x18', cols: 6, rows: 18, style: 'shingoki', needs: [52, 204, 204, 52], budgetSec: 480, perPuzzleMs: 18000 }],
  expertPlusPools: [{ group: 'themed-bonus-finales', pool: 'shingoki_sky_6x18', cols: 6, rows: 18, style: 'shingoki', tier: 'Expert+', totalTier: 10, budgetSec: 240, perPuzzleMs: 25000 }],
  bonusPools: [{ group: 'themed-bonus-finales', pool: 'shingoki_sky_6x36', cols: 6, rows: 36, style: 'shingoki', total: 10, budgetSec: 240, perPuzzleMs: 25000 }],
});

addMultiTierBook({
  id: 'shingoki-sym-9x9',
  name: 'Shingoki — Symmetry',
  label: '🪞 Symmetry (9×9)',
  group: 'Shingoki',
  sub: 'Bonus',
  tiers: '50,200,200,50',
  expertPlus: 10,
  balanceGroups: true,
  interleaveGroups: true,
  maxRun: 2,
  blurb: 'Mirror, diagonal, and 180° symmetric Shingoki diamonds and loops.',
  pools: [
    { group: 'themed-bonus', pool: 'shingoki_sym_rot180_9x9', cols: 9, rows: 9, style: 'shingoki', layout: 'rot180', needs: [18, 68, 68, 18], budgetSec: 300, perPuzzleMs: 15000 },
    { group: 'themed-bonus', pool: 'shingoki_sym_mirror_9x9', cols: 9, rows: 9, style: 'shingoki', layout: 'mirror', needs: [18, 68, 68, 18], budgetSec: 300, perPuzzleMs: 15000 },
    { group: 'themed-bonus', pool: 'shingoki_sym_transpose_9x9', cols: 9, rows: 9, style: 'shingoki', layout: 'transpose', needs: [18, 68, 68, 18], budgetSec: 300, perPuzzleMs: 15000 },
  ],
  expertPlusPools: [
    { group: 'themed-bonus-finales', pool: 'shingoki_sym_rot180_9x9', cols: 9, rows: 9, style: 'shingoki', layout: 'rot180', tier: 'Expert+', totalTier: 4, budgetSec: 180, perPuzzleMs: 20000 },
    { group: 'themed-bonus-finales', pool: 'shingoki_sym_mirror_9x9', cols: 9, rows: 9, style: 'shingoki', layout: 'mirror', tier: 'Expert+', totalTier: 4, budgetSec: 180, perPuzzleMs: 20000 },
    { group: 'themed-bonus-finales', pool: 'shingoki_sym_transpose_9x9', cols: 9, rows: 9, style: 'shingoki', layout: 'transpose', tier: 'Expert+', totalTier: 4, budgetSec: 180, perPuzzleMs: 20000 },
  ],
  bonusPools: [
    { group: 'themed-bonus-finales', pool: 'shingoki_sym_rot180_13x13', cols: 13, rows: 13, style: 'shingoki', layout: 'rot180', total: 4, budgetSec: 180, perPuzzleMs: 20000 },
    { group: 'themed-bonus-finales', pool: 'shingoki_sym_mirror_13x13', cols: 13, rows: 13, style: 'shingoki', layout: 'mirror', total: 4, budgetSec: 180, perPuzzleMs: 20000 },
    { group: 'themed-bonus-finales', pool: 'shingoki_sym_transpose_13x13', cols: 13, rows: 13, style: 'shingoki', layout: 'transpose', total: 4, budgetSec: 180, perPuzzleMs: 20000 },
  ],
});
addMultiTierBook({
  id: 'shingoki-patterns', name: 'Shingoki — Patterns', label: '💠 Patterns (7×7 – 9×9)', group: 'Shingoki', sub: 'Bonus',
  tiers: '4,8,8,4',
  blurb: '24 tasting Shingoki puzzles arranged in crisp geometric patterns — checkerboard, mystery gray checkerboard, 4×4 lattice, X-cross, and diamond + center.',
  pools: [{ group: 'bonus-patterns', pool: 'shingoki_patterns_9x9', cols: 9, rows: 9, style: 'shingoki', needs: [4, 8, 8, 4], budgetSec: 120, perPuzzleMs: 15000 }],
});

addClassicFamily({
  prefix: 'balance',
  titlePrefix: 'Balance Loop',
  group: 'Balance Loop',
  style: 'balance',
  tierBlurbs: [
    'Warm-up Balance Loop boards using equal-arm halves and direct unequal-arm caps.',
    'Arm-partner bounds, unnumbered reach inequalities, and basic Inside/Outside shading.',
    'Loop topology, crossing parity, and short single-thread lookahead.',
    'Deep lookahead chains on pure Balance Loop grids.',
  ],
  sizes: [
    { slug: '8x8', dimLabel: '8×8', pool: 'balance_8x8', cols: 8, rows: 8, fillGroup: 'balance-classic', budgetSec: 600, perPuzzleMs: 15000 },
    { slug: '10x10', dimLabel: '10×10', pool: 'balance_10x10', cols: 10, rows: 10, fillGroup: 'balance-classic', budgetSec: 1200, perPuzzleMs: 20000 },
    { slug: '12x12', dimLabel: '12×12', pool: 'balance_12x12', cols: 12, rows: 12, fillGroup: 'balance-classic', budgetSec: 2400, perPuzzleMs: 30000 },
    { slug: '10x16', dimLabel: '10×16', pool: 'balance_10x16', cols: 10, rows: 16, fillGroup: 'balance-classic', budgetSec: 2400, perPuzzleMs: 30000 },
  ],
  mixPalette: PAL_MASYU_WB,
  stratifyMix: true,
});

addMultiTierBook({
  id: 'balance-unnumbered-8x8',
  name: 'Unnumbered Balance Loop (8×8)',
  label: '🔘 Unnumbered (8×8)',
  group: 'Balance Loop',
  sub: 'Bonus',
  tiers: '0,0,8,12',
  expertPlus: 4,
  stratifyMix: true,
  blurb: '24 unnumbered Balance Loop puzzles (Hard through Expert+) — pure equal vs. unequal arm hexagons with no numbers at all.',
  pools: [{ group: 'labs-balance-twists', pool: 'balance_unnum_8x8', cols: 8, rows: 8, style: 'balance-unnumbered', mixPalette: PAL_MASYU_WB, needs: [0, 0, 10, 14], inlineExpertPlus: 6, budgetSec: 180, perPuzzleMs: 12000 }],
});

addMultiTierBook({
  id: 'balance-white-8x8',
  name: 'All-white Balance Loop (8×8)',
  label: '⚪ All white (8×8)',
  group: 'Balance Loop',
  sub: 'Bonus',
  tiers: '4,8,8,4',
  blurb: '24 all-white Balance Loop puzzles across Beginner through Expert — every hexagon has equal straight arms.',
  pools: [{ group: 'labs-balance-twists', pool: 'balance_white_8x8', cols: 8, rows: 8, style: 'balance-white', needs: [6, 10, 10, 6], budgetSec: 180, perPuzzleMs: 15000 }],
});

addMultiTierBook({
  id: 'balance-black-8x8',
  name: 'All-black Balance Loop (8×8)',
  label: '⚫ All black (8×8)',
  group: 'Balance Loop',
  sub: 'Bonus',
  tiers: '4,8,8,4',
  blurb: '24 all-black Balance Loop puzzles across Beginner through Expert — every hexagon has unequal straight arms.',
  pools: [{ group: 'labs-balance-twists', pool: 'balance_black_8x8', cols: 8, rows: 8, style: 'balance-black', needs: [6, 10, 10, 6], budgetSec: 180, perPuzzleMs: 12000 }],
});

addMultiTierBook({
  id: 'balance-sky-6x18',
  name: 'Balance Loop — Skyscraper',
  label: '🏙️ Skyscraper (6×18)',
  group: 'Balance Loop',
  sub: 'Bonus',
  tiers: '50,200,200,50',
  expertPlus: 10,
  blurb: 'Tall, narrow Balance Loop towers balancing vertical and horizontal arms.',
  pools: [{ group: 'themed-bonus', pool: 'balance_sky_6x18', cols: 6, rows: 18, style: 'balance', needs: [52, 204, 204, 52], budgetSec: 600, perPuzzleMs: 20000 }],
  expertPlusPools: [{ group: 'themed-bonus-finales', pool: 'balance_sky_6x18', cols: 6, rows: 18, style: 'balance', tier: 'Expert+', totalTier: 10, budgetSec: 360, perPuzzleMs: 30000 }],
  bonusPools: [{ group: 'themed-bonus-finales', pool: 'balance_sky_6x36', cols: 6, rows: 36, style: 'balance', total: 10, budgetSec: 360, perPuzzleMs: 30000 }],
});

addMultiTierBook({
  id: 'balance-sym-9x9',
  name: 'Balance Loop — Symmetry',
  label: '🪞 Symmetry (9×9)',
  group: 'Balance Loop',
  sub: 'Bonus',
  tiers: '50,200,200,50',
  expertPlus: 10,
  balanceGroups: true,
  interleaveGroups: true,
  maxRun: 2,
  blurb: 'Mirror, diagonal, and 180° symmetric Balance Loop hexagons and loops.',
  pools: [
    { group: 'themed-bonus', pool: 'balance_sym_rot180_9x9', cols: 9, rows: 9, style: 'balance', layout: 'rot180', needs: [18, 68, 68, 18], budgetSec: 360, perPuzzleMs: 18000 },
    { group: 'themed-bonus', pool: 'balance_sym_mirror_9x9', cols: 9, rows: 9, style: 'balance', layout: 'mirror', needs: [18, 68, 68, 18], budgetSec: 360, perPuzzleMs: 18000 },
    { group: 'themed-bonus', pool: 'balance_sym_transpose_9x9', cols: 9, rows: 9, style: 'balance', layout: 'transpose', needs: [18, 68, 68, 18], budgetSec: 360, perPuzzleMs: 18000 },
  ],
  expertPlusPools: [
    { group: 'themed-bonus-finales', pool: 'balance_sym_rot180_9x9', cols: 9, rows: 9, style: 'balance', layout: 'rot180', tier: 'Expert+', totalTier: 4, budgetSec: 240, perPuzzleMs: 25000 },
    { group: 'themed-bonus-finales', pool: 'balance_sym_mirror_9x9', cols: 9, rows: 9, style: 'balance', layout: 'mirror', tier: 'Expert+', totalTier: 4, budgetSec: 240, perPuzzleMs: 25000 },
    { group: 'themed-bonus-finales', pool: 'balance_sym_transpose_9x9', cols: 9, rows: 9, style: 'balance', layout: 'transpose', tier: 'Expert+', totalTier: 4, budgetSec: 240, perPuzzleMs: 25000 },
  ],
  bonusPools: [
    { group: 'themed-bonus-finales', pool: 'balance_sym_rot180_13x13', cols: 13, rows: 13, style: 'balance', layout: 'rot180', total: 4, budgetSec: 240, perPuzzleMs: 25000 },
    { group: 'themed-bonus-finales', pool: 'balance_sym_mirror_13x13', cols: 13, rows: 13, style: 'balance', layout: 'mirror', total: 4, budgetSec: 240, perPuzzleMs: 25000 },
    { group: 'themed-bonus-finales', pool: 'balance_sym_transpose_13x13', cols: 13, rows: 13, style: 'balance', layout: 'transpose', total: 4, budgetSec: 240, perPuzzleMs: 25000 },
  ],
});
addMultiTierBook({
  id: 'balance-patterns', name: 'Balance Loop — Patterns', label: '💠 Patterns (7×7 – 8×8)', group: 'Balance Loop', sub: 'Bonus',
  tiers: '4,8,8,4',
  blurb: '24 tasting Balance Loop puzzles arranged in geometric patterns — checkerboard, stripes, 4×4 lattice, and X-cross.',
  pools: [{ group: 'bonus-patterns', pool: 'balance_patterns_8x8', cols: 8, rows: 8, style: 'balance', needs: [4, 8, 8, 4], budgetSec: 120, perPuzzleMs: 15000 }],
});

// ============================================================ Stuck Endgames (Bonus per top-level genre)

for (const [id, name, group, pool, cols, rows, expertPlus, limit = 36] of [
  ['masyu-stuck', 'Masyu — Stuck endgames', 'Masyu', 'stuck_masyu', 8, 8, 16],
  ['slither-stuck', 'Slitherlink — Stuck endgames', 'Slitherlink', 'stuck_slither', 8, 8, 16],
  ['midloop-stuck', 'Mid-loop — Stuck endgames', 'Mid-loop', 'stuck_midloop', 7, 7, 16],
  ['castle-stuck', 'Castle Wall — Stuck endgames', 'Castle Wall', 'stuck_castle', 7, 7, 16],
  ['corral-stuck', 'Corral — Stuck endgames', 'Corral', 'stuck_corral', 8, 8, 16],
  ['geradeweg-stuck', 'Geradeweg — Stuck endgames', 'Geradeweg', 'stuck_geradeweg', 8, 8, 16],
  ['shingoki-stuck', 'Shingoki — Stuck endgames', 'Shingoki', 'stuck_shingoki', 8, 8, 16],
  ['balance-stuck', 'Balance Loop — Stuck endgames', 'Balance Loop', 'stuck_balance', 8, 8, 16],
  ['simple-stuck', 'Simple Loop — Stuck endgames', 'Simple Loop', 'stuck_simple', 8, 8, 0],
]) {
  BOOK_RECIPES.push({
    id,
    name,
    label: '🔍 Stuck endgames',
    group,
    sub: 'Bonus',
    glob: pool,
    limit,
    onlyTier: 'Expert',
    ...(expertPlus > 0 ? { expertPlus } : {}),
    blurb: expertPlus > 0
      ? `Pre-filled endgames where our solver stalled: ${limit} Expert positions that stop named rules (needing lookahead), plus an Expert+ section of truly stuck positions beyond all hints.`
      : `${limit} pre-filled, almost-solved endgames where our named human rules stalled — jump straight to the juicy bottleneck to see if you can spot a clean logic step without guessing.`,
  });
  POOL_JOBS.push(makePoolJob({
    group: 'stuck-endgames', pool, cols, rows, tier: 'Expert', total: limit, budgetSec: 60,
  }));
}

// ============================================================ Hybrids (48 books)

const PAL_SLITHER = hybridPalette('S', 'C', 0.72);
const PAL_MIDLOOP = hybridPalette('D', 'Sec', 0.72);
const PAL_CASTLE = hybridPalette('Cw', 'Sec', 0.70);
const PAL_CORRAL = hybridPalette('Kr', 'Sec', 0.70);
const PAL_PAIR_AB = hybridPalette('A', 'B', 0.70);

const HYBRIDS = [
  ['hybrid-masyu-simple', 'Masyu + Simple Loop', '⚪🔁 Classic (8×8)', 'Masyu + Simple Loop',
    'Sparse Masyu circles where visiting every dot is required to find the unique loop.',
    { bands: [245, 10, 100, 40, 370, 182, 1100], group: 'full-board', pool: 'full_masyu_8x8', cols: 8, rows: 8, style: 'full-masyu', budgetSec: 240, perPuzzleMs: 12000 }],
  ['hybrid-slither-masyu', 'Slitherlink + Masyu', '🔢⚪ Classic (8×8)', 'Slitherlink + Masyu',
    'Numbered squares and Masyu circles share one single loop — every puzzle genuinely requires both.',
    { group: 'slither', pool: 'hybrid_slither_masyu_8x8', cols: 8, rows: 8, style: 'slither-masyu', mixPalette: PAL_SLITHER, stratifyMix: true, budgetSec: 300, perPuzzleMs: 15000 }],
  ['hybrid-slither-simple', 'Slitherlink + Simple Loop', '🔢🔁 Classic (8×8)', 'Slitherlink + Simple Loop',
    'Slitherlink numbers on a Simple Loop that visits every single dot.',
    { group: 'slither', pool: 'hybrid_slither_full_8x8', cols: 8, rows: 8, style: 'slither-full', budgetSec: 300, perPuzzleMs: 15000 }],
  ['hybrid-midloop-masyu', 'Mid-loop + Masyu', '🎯⚪ Classic (8×8)', 'Mid-loop + Masyu',
    'Teal midpoint dots and Masyu circles share one single loop — every puzzle genuinely requires both.',
    { group: 'midloop', pool: 'hybrid_midloop_masyu_8x8', cols: 8, rows: 8, style: 'midloop-masyu', mixPalette: PAL_MIDLOOP, stratifyMix: true, budgetSec: 360, perPuzzleMs: 15000 }],
  ['hybrid-midloop-slither', 'Mid-loop + Slitherlink', '🎯🔢 Classic (8×8)', 'Mid-loop + Slitherlink',
    'Teal midpoint dots and Slitherlink numbers share one single loop — every puzzle genuinely requires both.',
    { group: 'midloop', pool: 'hybrid_midloop_slither_8x8', cols: 8, rows: 8, style: 'midloop-slither', mixPalette: PAL_MIDLOOP, stratifyMix: true, budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-midloop-simple', 'Mid-loop + Simple Loop', '🎯🔁 Classic (8×8)', 'Mid-loop + Simple Loop',
    'Teal midpoint dots on a Simple Loop that visits every single dot.',
    { group: 'midloop', pool: 'hybrid_midloop_full_8x8', cols: 8, rows: 8, style: 'midloop-full', budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-castle-masyu', 'Castle Wall + Masyu', '🏰⚪ Classic (8×8)', 'Castle Wall + Masyu',
    'Castle Wall blocks and arrows paired with Masyu circles — every puzzle requires both.',
    { group: 'castle-hybrids', pool: 'hybrid_castle_masyu_8x8', cols: 8, rows: 8, style: 'castle-masyu', mixPalette: PAL_CASTLE, stratifyMix: true, budgetSec: 360, perPuzzleMs: 15000 }],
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
  ['hybrid-corral-slither', 'Corral + Slitherlink', '🐄🔢 Classic (8×8)', 'Corral + Slitherlink',
    'Circled Corral sightline numbers paired with plain Slitherlink edge counts — every puzzle requires both.',
    { group: 'corral-hybrids', pool: 'hybrid_corral_slither_8x8', cols: 8, rows: 8, style: 'corral-slither', mixPalette: PAL_CORRAL, stratifyMix: true, budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-corral-midloop', 'Corral + Mid-loop', '🐄🎯 Classic (8×8)', 'Corral + Mid-loop',
    'Circled Corral sightline numbers paired with teal Mid-loop dots — every puzzle requires both.',
    { group: 'corral-hybrids', pool: 'hybrid_corral_midloop_8x8', cols: 8, rows: 8, style: 'corral-midloop', mixPalette: PAL_CORRAL, stratifyMix: true, budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-corral-castle', 'Corral + Castle Wall', '🐄🏰 Classic (8×8)', 'Corral + Castle Wall',
    'Circled Corral sightline numbers paired with Castle Wall blocks and arrows — every puzzle requires both.',
    { group: 'corral-hybrids', pool: 'hybrid_corral_castle_8x8', cols: 8, rows: 8, style: 'corral-castle', mixPalette: PAL_CORRAL, stratifyMix: true, budgetSec: 480, perPuzzleMs: 18000 }],
  ['hybrid-corral-simple', 'Corral + Simple Loop', '🐄🔁 Classic (8×8)', 'Corral + Simple Loop',
    'Circled Corral sightline numbers on a Simple Loop visiting every dot.',
    { group: 'corral-hybrids', pool: 'hybrid_corral_full_8x8', cols: 8, rows: 8, style: 'corral-full', budgetSec: 420, perPuzzleMs: 15000 }],
  // Geradeweg pairwise hybrids (6)
  ['hybrid-geradeweg-masyu', 'Geradeweg + Masyu', '📏⚪ Classic (8×8)', 'Geradeweg + Masyu',
    'Geradeweg straight-length squares paired with Masyu circles — every puzzle requires both.',
    { group: 'geradeweg-hybrids', pool: 'hybrid_geradeweg_masyu_8x8', cols: 8, rows: 8, style: 'geradeweg-masyu', mixPalette: PAL_PAIR_AB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-geradeweg-slither', 'Geradeweg + Slitherlink', '📏🔢 Classic (8×8)', 'Geradeweg + Slitherlink',
    'Geradeweg straight-length squares paired with numbered Slitherlink cells — every puzzle requires both.',
    { group: 'geradeweg-hybrids', pool: 'hybrid_geradeweg_slither_8x8', cols: 8, rows: 8, style: 'geradeweg-slither', mixPalette: PAL_PAIR_AB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-geradeweg-midloop', 'Geradeweg + Mid-loop', '📏🎯 Classic (8×8)', 'Geradeweg + Mid-loop',
    'Geradeweg straight-length squares paired with teal Mid-loop midpoint dots — every puzzle requires both.',
    { group: 'geradeweg-hybrids', pool: 'hybrid_geradeweg_midloop_8x8', cols: 8, rows: 8, style: 'geradeweg-midloop', mixPalette: PAL_PAIR_AB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-geradeweg-castle', 'Geradeweg + Castle Wall', '📏🏰 Classic (8×8)', 'Geradeweg + Castle Wall',
    'Geradeweg straight-length squares paired with Castle Wall blocks and arrows — every puzzle requires both.',
    { group: 'geradeweg-hybrids', pool: 'hybrid_geradeweg_castle_8x8', cols: 8, rows: 8, style: 'geradeweg-castle', mixPalette: PAL_PAIR_AB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-geradeweg-corral', 'Geradeweg + Corral', '📏🐄 Classic (8×8)', 'Geradeweg + Corral',
    'Geradeweg straight-length squares paired with Corral sightline numbers — every puzzle requires both.',
    { group: 'geradeweg-hybrids', pool: 'hybrid_geradeweg_corral_8x8', cols: 8, rows: 8, style: 'geradeweg-corral', mixPalette: PAL_PAIR_AB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-geradeweg-simple', 'Geradeweg + Simple Loop', '📏🔁 Classic (8×8)', 'Geradeweg + Simple Loop',
    'Geradeweg straight-length squares on a Simple Loop that visits every single dot.',
    { group: 'geradeweg-hybrids', pool: 'hybrid_geradeweg_full_8x8', cols: 8, rows: 8, style: 'geradeweg-full', budgetSec: 420, perPuzzleMs: 15000 }],
  // Shingoki pairwise hybrids (7)
  ['hybrid-shingoki-masyu', 'Shingoki + Masyu', '🚦⚪ Classic (8×8)', 'Shingoki + Masyu',
    'Shingoki straight/turn diamonds paired with Masyu circles — every puzzle requires both.',
    { group: 'shingoki-hybrids', pool: 'hybrid_shingoki_masyu_8x8', cols: 8, rows: 8, style: 'shingoki-masyu', mixPalette: PAL_PAIR_AB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-shingoki-slither', 'Shingoki + Slitherlink', '🚦🔢 Classic (8×8)', 'Shingoki + Slitherlink',
    'Shingoki straight/turn diamonds paired with numbered Slitherlink cells — every puzzle requires both.',
    { group: 'shingoki-hybrids', pool: 'hybrid_shingoki_slither_8x8', cols: 8, rows: 8, style: 'shingoki-slither', mixPalette: PAL_PAIR_AB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-shingoki-midloop', 'Shingoki + Mid-loop', '🚦🎯 Classic (8×8)', 'Shingoki + Mid-loop',
    'Shingoki straight/turn diamonds paired with teal Mid-loop midpoint dots — every puzzle requires both.',
    { group: 'shingoki-hybrids', pool: 'hybrid_shingoki_midloop_8x8', cols: 8, rows: 8, style: 'shingoki-midloop', mixPalette: PAL_PAIR_AB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-shingoki-castle', 'Shingoki + Castle Wall', '🚦🏰 Classic (8×8)', 'Shingoki + Castle Wall',
    'Shingoki straight/turn diamonds paired with Castle Wall blocks and arrows — every puzzle requires both.',
    { group: 'shingoki-hybrids', pool: 'hybrid_shingoki_castle_8x8', cols: 8, rows: 8, style: 'shingoki-castle', mixPalette: PAL_PAIR_AB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-shingoki-corral', 'Shingoki + Corral', '🚦🐄 Classic (8×8)', 'Shingoki + Corral',
    'Shingoki straight/turn diamonds paired with Corral sightline numbers — every puzzle requires both.',
    { group: 'shingoki-hybrids', pool: 'hybrid_shingoki_corral_8x8', cols: 8, rows: 8, style: 'shingoki-corral', mixPalette: PAL_PAIR_AB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-shingoki-simple', 'Shingoki + Simple Loop', '🚦🔁 Classic (8×8)', 'Shingoki + Simple Loop',
    'Shingoki straight/turn diamonds on a Simple Loop that visits every single dot.',
    { group: 'shingoki-hybrids', pool: 'hybrid_shingoki_full_8x8', cols: 8, rows: 8, style: 'shingoki-full', mixPalette: PAL_MASYU_WB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-geradeweg-shingoki', 'Geradeweg + Shingoki', '📏🚦 Classic (8×8)', 'Geradeweg + Shingoki',
    'Geradeweg straight-length squares paired with Shingoki arm-sum diamonds — every puzzle requires both.',
    { group: 'shingoki-hybrids', pool: 'hybrid_geradeweg_shingoki_8x8', cols: 8, rows: 8, style: 'geradeweg-shingoki', mixPalette: PAL_PAIR_AB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  // Balance Loop pairwise hybrids (8)
  ['hybrid-balance-masyu', 'Balance Loop + Masyu', '⚖️⚪ Classic (8×8)', 'Balance Loop + Masyu',
    'Balance Loop equal/unequal-arm hexagons paired with Masyu circles — every puzzle requires both.',
    { group: 'balance-hybrids', pool: 'hybrid_balance_masyu_8x8', cols: 8, rows: 8, style: 'balance-masyu', mixPalette: PAL_PAIR_AB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-balance-slither', 'Balance Loop + Slitherlink', '⚖️🔢 Classic (8×8)', 'Balance Loop + Slitherlink',
    'Balance Loop hexagons paired with numbered Slitherlink cells — every puzzle requires both.',
    { group: 'balance-hybrids', pool: 'hybrid_balance_slither_8x8', cols: 8, rows: 8, style: 'balance-slither', mixPalette: PAL_PAIR_AB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-balance-midloop', 'Balance Loop + Mid-loop', '⚖️🎯 Classic (8×8)', 'Balance Loop + Mid-loop',
    'Balance Loop hexagons paired with teal Mid-loop midpoint dots — every puzzle requires both.',
    { group: 'balance-hybrids', pool: 'hybrid_balance_midloop_8x8', cols: 8, rows: 8, style: 'balance-midloop', mixPalette: PAL_PAIR_AB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-balance-castle', 'Balance Loop + Castle Wall', '⚖️🏰 Classic (8×8)', 'Balance Loop + Castle Wall',
    'Balance Loop hexagons paired with Castle Wall blocks and arrows — every puzzle requires both.',
    { group: 'balance-hybrids', pool: 'hybrid_balance_castle_8x8', cols: 8, rows: 8, style: 'balance-castle', mixPalette: PAL_PAIR_AB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-balance-corral', 'Balance Loop + Corral', '⚖️🐄 Classic (8×8)', 'Balance Loop + Corral',
    'Balance Loop hexagons paired with Corral sightline numbers — every puzzle requires both.',
    { group: 'balance-hybrids', pool: 'hybrid_balance_corral_8x8', cols: 8, rows: 8, style: 'balance-corral', mixPalette: PAL_PAIR_AB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-balance-simple', 'Balance Loop + Simple Loop', '⚖️🔁 Classic (8×8)', 'Balance Loop + Simple Loop',
    'Balance Loop hexagons on a Simple Loop that visits every single dot.',
    { group: 'balance-hybrids', pool: 'hybrid_balance_full_8x8', cols: 8, rows: 8, style: 'balance-full', mixPalette: PAL_MASYU_WB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-geradeweg-balance', 'Geradeweg + Balance Loop', '📏⚖️ Classic (8×8)', 'Geradeweg + Balance Loop',
    'Geradeweg straight-length squares paired with Balance Loop hexagons — every puzzle requires both.',
    { group: 'balance-hybrids', pool: 'hybrid_geradeweg_balance_8x8', cols: 8, rows: 8, style: 'geradeweg-balance', mixPalette: PAL_PAIR_AB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
  ['hybrid-shingoki-balance', 'Shingoki + Balance Loop', '🚦⚖️ Classic (8×8)', 'Shingoki + Balance Loop',
    'Shingoki straight/turn diamonds paired with Balance Loop hexagons — every puzzle requires both.',
    { group: 'balance-hybrids', pool: 'hybrid_shingoki_balance_8x8', cols: 8, rows: 8, style: 'shingoki-balance', mixPalette: PAL_PAIR_AB, stratifyMix: true, needs: [70, 280, 280, 70], budgetSec: 420, perPuzzleMs: 15000 }],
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

// ============================================================ Simple Loop Sub-Genres (Uchisoto, Entry-Exit, Double Back, Detour)

BOOK_RECIPES.push({
  id: 'entryexit-intro',
  name: 'Entry-Exit intro',
  label: '🌱 Intro (6×6–6×7)',
  group: 'Simple Loop',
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
  group: 'Simple Loop',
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
  group: 'Simple Loop',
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
  group: 'Simple Loop',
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
  group: 'Simple Loop',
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
  group: 'Simple Loop',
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
  group: 'Simple Loop',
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
  group: 'Simple Loop',
  sub: 'Uchisoto',
  blurb: '500 Uchisoto puzzles (created by Naoki Inaba) across Beginner through Expert — visit every dot while keeping every IN room inside and every OUT room outside.',
  pools: [{ group: 'uchisoto', pool: 'full_uchisoto_8x8', cols: 8, rows: 8, style: 'full-uchisoto', needs: [52, 204, 204, 52], budgetSec: 180, perPuzzleMs: 12000 }],
});

// ============================================================ Labs (Novelties & Playtest Genres)

BOOK_RECIPES.push({
  id: 'intro-myopia',
  name: 'Myopia intro',
  label: '🌱 Intro (6×6–7×7)',
  group: 'Labs',
  sub: 'Myopia',
  glob: 'intro_myopia_6x6,intro_myopia_7x7',
  limit: 100,
  onlyTier: 'Beginner',
  balanceGroups: true,
  blurb: 'Small 6×6 and 7×7 Beginner Myopia warm-ups, easiest first.',
});
POOL_JOBS.push(
  makePoolJob({ group: 'labs-myopia', pool: 'intro_myopia_6x6', cols: 6, rows: 6, style: 'myopia', tier: 'Beginner', total: 55, budgetSec: 40, perPuzzleMs: 6000 }),
  makePoolJob({ group: 'labs-myopia', pool: 'intro_myopia_7x7', cols: 7, rows: 7, style: 'myopia', tier: 'Beginner', total: 55, budgetSec: 40, perPuzzleMs: 8000 }),
);

addMultiTierBook({
  id: 'myopia-8x8',
  name: 'Myopia (8×8)',
  label: '↔️ Myopia (8×8)',
  group: 'Labs',
  sub: 'Myopia',
  tiers: '50,200,200,50',
  stratifyMix: true,
  blurb: '500 Myopia arrow puzzles across Beginner through Expert, plus oversized 12×12 bonus finales.',
  pools: [{ group: 'labs-myopia', pool: 'myopia_8x8', cols: 8, rows: 8, style: 'myopia', mixPalette: PAL_MYOPIA_1T, needs: [52, 204, 204, 52], budgetSec: 360, perPuzzleMs: 12000 }],
  bonusPools: [{ group: 'labs-myopia', pool: 'myopia_12x12', cols: 12, rows: 12, style: 'myopia', total: 12, budgetSec: 180, perPuzzleMs: 20000 }],
});

addMultiTierBook({
  id: 'myopia-ties-8x8',
  name: 'Ties only (8×8)',
  label: '✛ Ties only (8×8)',
  group: 'Labs',
  sub: 'Myopia',
  tiers: '50,200,200,50',
  blurb: '500 Ties-only Myopia puzzles across Beginner through Expert (every square has 2, 3, or 4 tied arrows), plus oversized 12×12 bonus finales.',
  pools: [{ group: 'labs-myopia', pool: 'myopia_ties_8x8', cols: 8, rows: 8, style: 'myopia-ties', needs: [52, 204, 204, 52], budgetSec: 360, perPuzzleMs: 12000 }],
  bonusPools: [{ group: 'labs-myopia', pool: 'myopia_ties_12x12', cols: 12, rows: 12, style: 'myopia-ties', total: 12, budgetSec: 120, perPuzzleMs: 15000 }],
});

BOOK_RECIPES.push({
  id: 'dotchi-intro',
  name: 'Dotchi-Loop intro',
  label: '🌱 Intro (6×6–6×7)',
  group: 'Labs',
  sub: 'Dotchi-Loop',
  glob: 'intro_dotchi_6x6,intro_dotchi_6x7',
  limit: 24,
  onlyTier: 'Beginner',
  balanceGroups: true,
  blurb: 'Small 6×6 and 6×7 Beginner Dotchi-Loop warm-ups, easiest first.',
});
POOL_JOBS.push(
  makePoolJob({ group: 'labs-dotchi', pool: 'intro_dotchi_6x6', cols: 6, rows: 6, style: 'dotchi', tier: 'Beginner', total: 16, budgetSec: 45, perPuzzleMs: 6000 }),
  makePoolJob({ group: 'labs-dotchi', pool: 'intro_dotchi_6x7', cols: 7, rows: 6, style: 'dotchi', tier: 'Beginner', total: 16, budgetSec: 45, perPuzzleMs: 8000 }),
);

addMultiTierBook({
  id: 'dotchi-8x8',
  name: 'Dotchi-Loop (8×8)',
  label: '⚪ Dotchi-Loop (8×8)',
  group: 'Labs',
  sub: 'Dotchi-Loop',
  tiers: '4,8,8,4',
  blurb: '24 Dotchi-Loop tasting puzzles across Beginner through Expert — visit every white circle, skip black circles, and keep all white circles in each room all straight or all turning 90°.',
  pools: [{ group: 'labs-dotchi', pool: 'dotchi_8x8', cols: 8, rows: 8, style: 'dotchi', needs: [6, 12, 12, 6], budgetSec: 120, perPuzzleMs: 10000 }],
});

BOOK_RECIPES.push({
  id: 'waterwalk-intro',
  name: 'Water Walk intro',
  label: '🌱 Intro (6×6–6×7)',
  group: 'Labs',
  sub: 'Water Walk',
  glob: 'intro_waterwalk_6x6,intro_waterwalk_6x7',
  limit: 24,
  onlyTier: 'Beginner',
  balanceGroups: true,
  blurb: 'Small 6×6 and 6×7 Beginner Water Walk warm-ups, easiest first.',
});
POOL_JOBS.push(
  makePoolJob({ group: 'labs-waterwalk', pool: 'intro_waterwalk_6x6', cols: 6, rows: 6, style: 'waterwalk', tier: 'Beginner', total: 16, budgetSec: 60, perPuzzleMs: 6000 }),
  makePoolJob({ group: 'labs-waterwalk', pool: 'intro_waterwalk_6x7', cols: 7, rows: 6, style: 'waterwalk', tier: 'Beginner', total: 16, budgetSec: 60, perPuzzleMs: 8000 }),
);

addMultiTierBook({
  id: 'waterwalk-8x8',
  name: 'Water Walk (8×8)',
  label: '🌊 Water Walk (8×8)',
  group: 'Labs',
  sub: 'Water Walk',
  tiers: '4,8,8,4',
  blurb: '24 Water Walk tasting puzzles across Beginner through Expert — cross at most 2 consecutive water tiles, and match each numbered circle to its continuous land-section length.',
  pools: [{ group: 'labs-waterwalk', pool: 'waterwalk_8x8', cols: 8, rows: 8, style: 'waterwalk', needs: [6, 12, 12, 6], budgetSec: 150, perPuzzleMs: 10000 }],
});

BOOK_RECIPES.push({
  id: 'vslither-intro',
  name: 'Vertex Slitherlink intro',
  label: '🌱 Intro (5×5–5×6)',
  group: 'Labs',
  sub: 'Vertex Slitherlink',
  glob: 'intro_vslither_6x6,intro_vslither_6x7',
  limit: 24,
  onlyTier: 'Beginner',
  balanceGroups: true,
  blurb: 'Small 5×5 and 5×6 square (6×6–6×7 dot) Beginner Vertex Slitherlink warm-ups, easiest first.',
});
POOL_JOBS.push(
  makePoolJob({ group: 'labs-vslither', pool: 'intro_vslither_6x6', cols: 6, rows: 6, style: 'vslither', tier: 'Beginner', total: 16, budgetSec: 60, perPuzzleMs: 6000 }),
  makePoolJob({ group: 'labs-vslither', pool: 'intro_vslither_6x7', cols: 7, rows: 6, style: 'vslither', tier: 'Beginner', total: 16, budgetSec: 60, perPuzzleMs: 8000 }),
);

addMultiTierBook({
  id: 'vslither-7x7',
  name: 'Vertex Slitherlink (7×7)',
  label: '📐 Vertex Slitherlink (7×7)',
  group: 'Labs',
  sub: 'Vertex Slitherlink',
  tiers: '4,8,8,4',
  blurb: '24 Vertex Slitherlink tasting puzzles (7×7 squares / 8×8 dots) across Beginner through Expert — each bracketed number (0–4) counts how many of its four corners the loop visits.',
  pools: [{ group: 'labs-vslither', pool: 'vslither_8x8', cols: 8, rows: 8, style: 'vslither', needs: [6, 12, 12, 6], budgetSec: 150, perPuzzleMs: 10000 }],
});

BOOK_RECIPES.push({
  id: 'mukkonn-intro',
  name: 'Mukkonn Enn intro',
  label: '🌱 Intro (6×6–6×7)',
  group: 'Labs',
  sub: 'Mukkonn Enn',
  glob: 'intro_mukkonn_6x6,intro_mukkonn_6x7',
  limit: 24,
  onlyTier: 'Beginner',
  balanceGroups: true,
  blurb: 'Small 6×6 and 6×7 Beginner Mukkonn Enn warm-ups, easiest first.',
});
POOL_JOBS.push(
  makePoolJob({ group: 'labs-mukkonn', pool: 'intro_mukkonn_6x6', cols: 6, rows: 6, style: 'mukkonn', tier: 'Beginner', total: 16, budgetSec: 60, perPuzzleMs: 6000 }),
  makePoolJob({ group: 'labs-mukkonn', pool: 'intro_mukkonn_6x7', cols: 7, rows: 6, style: 'mukkonn', tier: 'Beginner', total: 16, budgetSec: 60, perPuzzleMs: 8000 }),
);

addMultiTierBook({
  id: 'mukkonn-8x8',
  name: 'Mukkonn Enn (8×8)',
  label: '🧭 Mukkonn Enn (8×8)',
  group: 'Labs',
  sub: 'Mukkonn Enn',
  tiers: '4,8,8,4',
  blurb: '24 Mukkonn Enn tasting puzzles across Beginner through Expert — full-board loop with directional straight-arm length clues (unused directions ignored).',
  pools: [{ group: 'labs-mukkonn', pool: 'mukkonn_8x8', cols: 8, rows: 8, style: 'mukkonn', needs: [6, 12, 12, 6], budgetSec: 120, perPuzzleMs: 8000 }],
});

BOOK_RECIPES.push({
  id: 'maxiloop-intro',
  name: 'Maxi Loop intro',
  label: '🌱 Intro (6×6–6×7)',
  group: 'Labs',
  sub: 'Maxi Loop',
  glob: 'intro_maxiloop_6x6,intro_maxiloop_6x7',
  limit: 24,
  onlyTier: 'Beginner',
  balanceGroups: true,
  blurb: 'Small 6×6 and 6×7 Beginner Maxi Loop warm-ups, easiest first.',
});
POOL_JOBS.push(
  makePoolJob({ group: 'labs-maxiloop', pool: 'intro_maxiloop_6x6', cols: 6, rows: 6, style: 'maxiloop', tier: 'Beginner', total: 16, budgetSec: 60, perPuzzleMs: 6000 }),
  makePoolJob({ group: 'labs-maxiloop', pool: 'intro_maxiloop_6x7', cols: 7, rows: 6, style: 'maxiloop', tier: 'Beginner', total: 16, budgetSec: 60, perPuzzleMs: 8000 }),
);

addMultiTierBook({
  id: 'maxiloop-8x8',
  name: 'Maxi Loop (8×8)',
  label: '📏 Maxi Loop (8×8)',
  group: 'Labs',
  sub: 'Maxi Loop',
  tiers: '4,8,8,4',
  blurb: '24 Maxi Loop tasting puzzles across Beginner through Expert — each corner number gives the exact maximum number of consecutive dots visited in a single unbroken stay inside that room.',
  pools: [{ group: 'labs-maxiloop', pool: 'maxiloop_8x8', cols: 8, rows: 8, style: 'maxiloop', needs: [6, 12, 12, 6], budgetSec: 180, perPuzzleMs: 12000 }],
});



