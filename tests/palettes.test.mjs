import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESETS, DEFAULT_PRESET, validId, resolvePalette, eyesOf, alikeMatrix,
} from '../js/palettes.js';
import { hexToRgb, labOf, distance } from '../js/colormath.js';

test('colormath hex/RGB/Lab conversions and CVD distance work as expected', () => {
  assert.deepEqual(hexToRgb('#1976d2'), [25, 118, 210]);
  const [L] = labOf('#1976d2');
  assert.ok(L > 40 && L < 60, `expected mid-lightness Lab L, got ${L}`);

  assert.equal(distance('#1976d2', '#1976d2'), 0);
  assert.ok(distance('#1976d2', '#d32f2f') > 40);
  // Deuteranopia collapses red-green separation relative to normal vision
  assert.ok(distance('#c62828', '#2e7d32', 'deutan') < distance('#c62828', '#2e7d32'));
});

test('palettes validId, resolvePalette, and alikeMatrix work across presets and fall back cleanly', () => {
  assert.equal(validId('nonexistent'), DEFAULT_PRESET);
  assert.equal(validId('custom'), DEFAULT_PRESET);
  assert.equal(validId(PRESETS[0].id), PRESETS[0].id);

  assert.deepEqual(resolvePalette(PRESETS[0].id, 'light'), PRESETS[0].light);
  assert.deepEqual(resolvePalette(PRESETS[0].id, 'dark'), PRESETS[0].dark);
  assert.deepEqual(resolvePalette('custom', 'light'), PRESETS[0].light);

  const m = alikeMatrix(['#1976d2', '#1976d2', '#d32f2f'], eyesOf(DEFAULT_PRESET));
  assert.equal(m[0][0], 1);
  assert.equal(m[0][1], 1);
  assert.equal(m[0][2], 0);
});

test('default line palette stays well clear of error red in both light and dark themes', () => {
  for (const hex of resolvePalette(DEFAULT_PRESET, 'light')) {
    const d = distance(hex, '#c62828', 'normal');
    assert.ok(d >= 35, `default light color ${hex} is too close to error red #c62828 (Lab d=${d.toFixed(1)})`);
  }
  for (const hex of resolvePalette(DEFAULT_PRESET, 'dark')) {
    const d = distance(hex, '#ef5350', 'normal');
    assert.ok(d >= 35, `default dark color ${hex} is too close to error red #ef5350 (Lab d=${d.toFixed(1)})`);
  }
});
