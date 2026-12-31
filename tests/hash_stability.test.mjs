// Golden hash & symmetryKey stability regression tests.
// WARNING: If this test fails, you are about to wipe/orphan every player's localStorage
// progress and cloud-synced solved puzzles! Do NOT update these golden values casually —
// fix the serialization change or add an explicit migration instead.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, puzzleHash, symmetryKey } from '../js/logic.js';

const GOLDEN = [
  {
    label: 'masyu-wb',
    raw: { rows: 5, cols: 5, clues: [{ r: 0, c: 1, t: 'W' }, { r: 2, c: 2, t: 'B' }, { r: 4, c: 3, t: 'W' }] },
    hash: '0qk446d0f0lp4j',
    sym: '5x5|0:1:W;2:2:B;4:3:W',
  },
  {
    label: 'masyu-gray',
    raw: { rows: 5, cols: 5, clues: [{ r: 1, c: 1, t: 'G' }, { r: 3, c: 3, t: 'G' }, { r: 1, c: 3, t: 'W' }] },
    hash: '14v2ar80v4re88',
    sym: '5x5|1:1:G;1:3:W;3:3:G',
  },
  {
    label: 'simple-voids-givens',
    raw: {
      rows: 5,
      cols: 5,
      fullBoard: true,
      voids: [{ r: 2, c: 2 }],
      givens: [{ r: 0, c: 0, dir: 'H', v: 1 }, { r: 1, c: 0, dir: 'V', v: 0 }],
      clues: [],
    },
    hash: '0ipbacy0k07lcw',
    sym: 'F|5x5||X:2:2|0:0:H1;1:0:V0',
  },
  {
    label: 'slitherlink',
    raw: {
      rows: 5,
      cols: 5,
      clues: [],
      slither: [{ r: 0, c: 0, n: 3 }, { r: 1, c: 2, n: 2 }, { r: 3, c: 1, n: 1 }, { r: 2, c: 3, n: 0 }],
    },
    hash: '0j7k5q20l912rg',
    sym: '5x5||S:0:0:3;1:2:2;2:3:0;3:1:1',
  },
  {
    label: 'midloop',
    raw: {
      rows: 5,
      cols: 5,
      clues: [],
      midloop: [{ r: 0, c: 1, dir: 'H' }, { r: 2, c: 2, dir: 'C' }, { r: 3, c: 4, dir: 'V' }],
    },
    hash: '1ou0s0n16lhror',
    sym: '5x5||M:0:0:H;2:2:C;2:4:V',
  },
  {
    label: 'castlewall',
    raw: {
      rows: 5,
      cols: 5,
      clues: [],
      castle: [
        { r: 1, c: 1, wall: 'W', dir: 'R', n: 1 },
        { r: 3, c: 3, wall: 'B', dir: 'U', n: 2 },
        { r: 2, c: 2, wall: 'G', dir: '', n: -1 },
      ],
    },
    hash: '0m60do419zkge4',
    sym: '5x5||C:1:1:CBD2;2:2:CG;3:3:CWL1',
  },
  {
    label: 'corral-iog',
    raw: {
      rows: 5,
      cols: 5,
      clues: [],
      corral: [{ r: 0, c: 0, n: 4, side: 'I' }, { r: 2, c: 2, n: 5, side: 'O' }, { r: 3, c: 1, n: 3, side: 'G' }],
    },
    hash: '14tr9jm1g90qsi',
    sym: '5x5||K:0:0:4;1:3:G3;2:2:O5',
  },
  {
    label: 'uchisoto',
    raw: {
      rows: 5,
      cols: 5,
      fullBoard: true,
      clues: [],
      inout: [{ r: 1, c: 1, side: 'I' }, { r: 3, c: 3, side: 'O' }],
    },
    hash: '03vo6150njlz1p',
    sym: 'F|5x5||IO:0:0:FO;2:2:FI',
  },
  {
    label: 'myopia',
    raw: {
      rows: 5,
      cols: 5,
      clues: [],
      myopia: [{ r: 0, c: 0, mask: 5 }, { r: 2, c: 2, mask: 10 }, { r: 3, c: 1, mask: 15 }],
    },
    hash: '0ii1cbm1wvc3bi',
    sym: '5x5||MY:0:0:ARL;1:3:AURDL;2:2:AUD',
  },
  {
    label: 'geradeweg',
    raw: {
      rows: 5,
      cols: 5,
      clues: [],
      geradeweg: [{ r: 0, c: 2, n: 2 }, { r: 2, c: 0, n: 1 }, { r: 4, c: 4, n: 3 }],
    },
    hash: '0dy8cgx1m0akjh',
    sym: '5x5||GW:0:0:3;2:4:1;4:2:2',
  },
  {
    label: 'shingoki-wbg',
    raw: {
      rows: 5,
      cols: 5,
      clues: [],
      shingoki: [{ r: 1, c: 1, t: 'W', n: 3 }, { r: 3, c: 3, t: 'B', n: 4 }, { r: 2, c: 4, t: 'G', n: 2 }],
    },
    hash: '0pvie370xncdyh',
    sym: '5x5||SH:0:2:G2;1:1:B4;3:3:W3',
  },
  {
    label: 'balance',
    raw: {
      rows: 5,
      cols: 5,
      clues: [],
      balance: [{ r: 1, c: 2, t: 'W', n: 4 }, { r: 3, c: 1, t: 'B', n: 5 }, { r: 2, c: 3, t: 'W', n: 0 }],
    },
    hash: '0re5gv40sp9hn0',
    sym: '5x5||BL:1:1:B5;2:3:W4;3:2:W',
  },
  {
    label: 'entry-exit',
    raw: {
      rows: 4,
      cols: 4,
      fullBoard: true,
      clues: [],
      regions: [0, 0, 1, 1, 0, 0, 1, 1, 2, 2, 3, 3, 2, 2, 3, 3],
      regionVisits: [{ r: 0, c: 0, k: 1 }, { r: 0, c: 2, k: 1 }, { r: 2, c: 0, k: 1 }, { r: 2, c: 2, k: 1 }],
    },
    hash: '1s14zyz13xitjb',
    sym: 'F|4x4||RG:0011001122332233|RV:0:0:1;0:2:1;2:0:1;2:2:1',
  },
  {
    label: 'double-back',
    raw: {
      rows: 4,
      cols: 4,
      fullBoard: true,
      clues: [],
      regions: [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1],
      regionVisits: [{ r: 0, c: 0, k: 2 }, { r: 2, c: 0, k: 2 }],
    },
    hash: '1x8hxll0g1rn3d',
    sym: 'F|4x4||RG:0000000011111111|RV:0:0:2;2:0:2',
  },
  {
    label: 'detour',
    raw: {
      rows: 4,
      cols: 4,
      fullBoard: true,
      clues: [],
      regions: [0, 0, 1, 1, 0, 0, 1, 1, 2, 2, 3, 3, 2, 2, 3, 3],
      detour: [{ r: 0, c: 0, n: 2 }, { r: 0, c: 2, n: 1 }, { r: 2, c: 0, n: 3 }],
    },
    hash: '1jkyhb40rgsd3g',
    sym: 'F|4x4||RG:0011001122332233|DT:0:0:1;0:2:2;2:2:3',
  },
  {
    label: 'blockslither',
    raw: {
      rows: 5,
      cols: 5,
      clues: [],
      blocks: [
        { cells: [[0, 0], [0, 1]], n: 5 },
        { cells: [[0, 2], [0, 3], [1, 2], [1, 3]], n: 6 },
        { cells: [[1, 0], [2, 0], [2, 1]], n: 5 },
        { cells: [[3, 3]], n: 2 },
      ],
    },
    hash: '0wpmqht0y3amil',
    sym: '5x5|0:0:2;0:2:6_2x2_f;2:1:5_2x2_b;2:3:5_2x1_c',
  },
  {
    label: 'blockslither-jigsaw',
    raw: {
      rows: 5,
      cols: 5,
      clues: [],
      blocks: [
        { cells: [[0, 0], [0, 1]], n: 0 },
        { cells: [[0, 2], [0, 3], [1, 3]], n: -1 },
        { cells: [[1, 0], [1, 1], [2, 0], [2, 1]], n: 5 },
        { cells: [[2, 2], [2, 3]], n: 4 },
        { cells: [[3, 0], [3, 1]], n: -1 },
      ],
    },
    hash: '1ce9ikb0zvagpv',
    sym: '5x5|0:0:0_1x2_c;0:2:x_2x2_d;1:0:5_2x2_f;2:2:4_1x2_c;3:0:x_1x2_c',
  },
  {
    label: 'dotchi',
    raw: {
      rows: 4,
      cols: 4,
      clues: [],
      regions: [0, 0, 1, 1, 0, 0, 1, 1, 2, 2, 3, 3, 2, 2, 3, 3],
      dotchi: [
        { r: 0, c: 0, t: 'W' },
        { r: 0, c: 1, t: 'W' },
        { r: 1, c: 2, t: 'B' },
        { r: 2, c: 1, t: 'W' },
        { r: 3, c: 3, t: 'W' },
      ],
    },
    hash: '14hc8du1l2lwc6',
    sym: '4x4||RG:0011001122332233|DL:0:0:W;0:1:W;1:2:B;2:1:W;3:3:W',
  },
  {
    label: 'waterwalk',
    raw: {
      rows: 4,
      cols: 4,
      clues: [],
      waterwalk: [
        { r: 0, c: 1, n: 0 },
        { r: 0, c: 2, n: 0 },
        { r: 2, c: 2, n: 0 },
        { r: 1, c: 0, n: 3 },
        { r: 3, c: 3, n: 2 },
      ],
    },
    hash: '00fugki0v7f8e2',
    sym: '4x4||WW:0:0:2;1:1:W;1:3:W;2:3:W;3:2:3',
  },
  {
    label: 'vslither',
    raw: {
      rows: 4,
      cols: 4,
      clues: [],
      vslither: [
        { r: 0, c: 0, n: 0 },
        { r: 0, c: 2, n: 3 },
        { r: 1, c: 1, n: 2 },
        { r: 2, c: 0, n: 1 },
        { r: 2, c: 2, n: 4 },
      ],
    },
    hash: '18aqqls12rvbfa',
    sym: '4x4||VS:0:0:0;0:2:1;1:1:2;2:0:3;2:2:4',
  },
  {
    label: 'mukkonn',
    raw: {
      rows: 4,
      cols: 4,
      clues: [],
      fullBoard: true,
      mukkonn: [
        { r: 0, c: 1, dirs: [0, 2, 1, 0] },
        { r: 2, c: 2, dirs: [2, 1, 1, 2] },
        { r: 3, c: 0, dirs: [1, 3, 0, 0] },
      ],
    },
    hash: '0luomzz00133a7',
    sym: 'F|4x4||MK:0:0:R1D3;1:3:D2L1;2:1:U2R2D1L1',
  },
  {
    label: 'maxiloop',
    raw: {
      rows: 4,
      cols: 4,
      clues: [],
      fullBoard: true,
      regions: [0, 0, 1, 1, 0, 0, 1, 1, 2, 2, 2, 3, 2, 3, 3, 3],
      maxiloop: [
        { r: 0, c: 0, n: 3 },
        { r: 0, c: 2, n: 4 },
        { r: 2, c: 0, n: 2 },
      ],
    },
    hash: '1150yww133fb3a',
    sym: 'F|4x4||RG:0001011122332233|MX:0:3:2;2:0:4;2:2:3',
  },
  {
    label: 'switchback',
    raw: {
      rows: 5,
      cols: 5,
      clues: [],
      switchback: [
        { r: 0, c: 2, t: 'U' },
        { r: 1, c: 1, t: 'S' },
        { r: 2, c: 3, t: 'S' },
        { r: 3, c: 2, t: 'U' },
      ],
    },
    hash: '17hp6k816n59ya',
    sym: '5x5||SB:0:2:U;1:1:S;2:3:S;3:2:U',
  },
  {
    label: 'turncoat',
    raw: {
      rows: 5,
      cols: 5,
      clues: [],
      turncoat: [
        { r: 0, c: 2, t: 'A' },
        { r: 1, c: 1, t: 'B' },
        { r: 2, c: 3, t: 'B' },
        { r: 3, c: 2, t: 'A' },
      ],
    },
    hash: '14ja16g0rw9nga',
    sym: '5x5||TC:0:2:A;1:1:B;2:3:B;3:2:A',
  },
  {
    label: 'hybrid-multi',
    raw: {
      rows: 5,
      cols: 5,
      clues: [{ r: 0, c: 0, t: 'B' }, { r: 4, c: 4, t: 'W' }],
      slither: [{ r: 1, c: 1, n: 2 }],
      midloop: [{ r: 2, c: 3, dir: 'C' }],
      castle: [{ r: 3, c: 1, wall: 'W', dir: '', n: -1 }],
      voids: [{ r: 0, c: 4 }],
      givens: [{ r: 4, c: 0, dir: 'H', v: 1 }],
    },
    hash: '1sv1wy51xw8q1l',
    sym: '5x5|0:0:B;4:4:W|S:1:1:2|M:2:3:C|C:3:1:CW|X:0:4|4:0:H1',
  },
];

test('puzzleHash and symmetryKey match pinned golden values across all variants (save-compatibility guard)', () => {
  for (const g of GOLDEN) {
    const P = compile(g.raw);
    assert.equal(puzzleHash(P), g.hash, `${g.label}: puzzleHash drifted (would orphan player saves!)`);
    assert.equal(symmetryKey(P), g.sym, `${g.label}: symmetryKey drifted`);
  }
});
