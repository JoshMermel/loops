import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESETS, DEFAULT_PRESET, validId, resolvePalette, eyesOf, alikeMatrix,
} from '../js/palettes.js';
import {
  isHex, hexToRgb, rgbToHex, labOf, distance, lchToHex, darkVariant,
} from '../js/colormath.js';

test('colormath hex/RGB/Lab/LCH conversions and darkVariant preserve valid hex colors', () => {
  assert.equal(isHex('#1976d2'), true);
  assert.equal(isHex('#ABCDEF'), true);
  assert.equal(isHex('#123'), false);
  assert.equal(isHex('1976d2'), false);
  assert.deepEqual(hexToRgb('#1976d2'), [25, 118, 210]);
  assert.equal(rgbToHex([25, 118, 210]), '#1976d2');

  assert.equal(distance('#1976d2', '#1976d2'), 0);
  assert.ok(distance('#1976d2', '#d32f2f') > 40);
  // Deuteranopia collapses red-green separation relative to normal vision
  assert.ok(distance('#c62828', '#2e7d32', 'deutan') < distance('#c62828', '#2e7d32'));

  const dv = darkVariant('#1976d2');
  assert.equal(isHex(dv), true);
  assert.ok(labOf(dv)[0] >= 57, `darkVariant should lift lightness, got L=${labOf(dv)[0]}`);

  const clamped = lchToHex(70, 200, 0.5);
  assert.equal(isHex(clamped), true);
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
