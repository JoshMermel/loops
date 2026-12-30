// Settings palette selector & swatch preview strip controller.
import { PRESETS } from './palettes.js';
import { KEY_PATH_PALETTE } from './storage_keys.js';

export function wirePaletteUI({ $, settings, store, pathColors, board, paletteOptions }) {
  function renderPaletteUI() {
    $('palette-group').hidden = !settings.colorLines;
    $('setting-palette').value = settings.palette;
    const preset = PRESETS.find((p) => p.id === settings.palette) || PRESETS[0];
    $('palette-desc').textContent = preset.desc;
    const strip = $('palette-strip');
    strip.replaceChildren();
    pathColors().forEach((color, i) => {
      const sw = document.createElement('span');
      sw.className = 'swatch';
      sw.style.background = color;
      sw.title = `Color ${i + 1}`;
      strip.append(sw);
    });
  }

  for (const p of PRESETS) {
    $('setting-palette').add(new Option(p.name, p.id));
  }
  $('setting-palette').addEventListener('change', (e) => {
    settings.palette = e.target.value;
    store.set(KEY_PATH_PALETTE, settings.palette);
    board.setOptions(paletteOptions());
    renderPaletteUI();
  });
  renderPaletteUI();
  return renderPaletteUI;
}
