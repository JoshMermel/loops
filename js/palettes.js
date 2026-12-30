// Color palettes for "Color separate lines" setting.
import { PRESETS } from './palette_presets.js';
import { distance } from './colormath.js';

export { PRESETS };
export const DEFAULT_PRESET = 'default';

export const validId = (id) => (PRESETS.some((p) => p.id === id) ? id : DEFAULT_PRESET);

export function resolvePalette(id, theme) {
  const p = PRESETS.find((q) => q.id === id) || PRESETS[0];
  return theme === 'dark' ? p.dark : p.light;
}

export const eyesOf = (id) => (PRESETS.find((p) => p.id === id) || { eyes: ['normal'] }).eyes;

const ALIKE_RANGE = 35;
export function alikeMatrix(colors, eyes) {
  return colors.map((a, i) => colors.map((b, j) => {
    if (i === j) return 1;
    const gap = Math.min(...eyes.map((k) => distance(a, b, k)));
    return Math.max(0, 1 - gap / ALIKE_RANGE) ** 2;
  }));
}
