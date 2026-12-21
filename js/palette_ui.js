// Settings palette selector & custom swatch editor controller.
import { PRESETS, CUSTOM, MIN_CUSTOM, MAX_CUSTOM, lightColors } from './palettes.js';
import { KEY_PATH_CUSTOM, KEY_PATH_PALETTE } from './storage_keys.js';

export function wirePaletteUI({ $, settings, store, pathColors, board, paletteOptions }) {
  function renderPaletteUI() {
    const custom = settings.palette === CUSTOM;
    $('palette-group').hidden = !settings.colorLines;
    $('setting-palette').value = settings.palette;
    $('palette-desc').textContent = custom ? 'Colors you pick yourself' : PRESETS.find((p) => p.id === settings.palette).desc;
    $('palette-custom').hidden = !custom;
    const strip = $('palette-strip');
    strip.replaceChildren();
    (custom ? settings.custom : pathColors()).forEach((color, i, all) => {
      const sw = document.createElement('span');
      sw.className = 'swatch';
      sw.style.background = color;
      sw.title = `Color ${i + 1}`;
      if (custom) {
        const input = document.createElement('input');
        input.type = 'color';
        input.value = color;
        input.setAttribute('aria-label', `Color ${i + 1}`);
        input.addEventListener('input', () => {
          settings.custom[i] = input.value;
          sw.style.background = input.value;
          changeCustom(false);
        });
        sw.append(input);
        if (all.length > MIN_CUSTOM) {
          const x = document.createElement('button');
          x.type = 'button';
          x.className = 'swatch-x';
          x.textContent = '×';
          x.setAttribute('aria-label', `Remove color ${i + 1}`);
          x.addEventListener('click', () => {
            settings.custom.splice(i, 1);
            changeCustom(true);
          });
          sw.append(x);
        }
      }
      strip.append(sw);
    });
    $('palette-add').disabled = custom && settings.custom.length >= MAX_CUSTOM;
  }

  function changeCustom(redraw) {
    if (settings.custom) store.set(KEY_PATH_CUSTOM, JSON.stringify(settings.custom));
    board.setOptions(paletteOptions());
    if (redraw) renderPaletteUI();
  }

  for (const p of [...PRESETS, { id: CUSTOM, name: 'Custom…' }]) {
    $('setting-palette').add(new Option(p.name, p.id));
  }
  $('setting-palette').addEventListener('change', (e) => {
    if (e.target.value === CUSTOM && !settings.custom) settings.custom = lightColors(settings.palette, null).slice(0, 8);
    settings.palette = e.target.value;
    store.set(KEY_PATH_PALETTE, settings.palette);
    if (settings.palette === CUSTOM) changeCustom(true);
    else {
      board.setOptions(paletteOptions());
      renderPaletteUI();
    }
  });
  $('palette-add').addEventListener('click', () => {
    if (!settings.custom || settings.custom.length >= MAX_CUSTOM) return;
    settings.custom.push(PRESETS[0].light.find((c) => !settings.custom.includes(c)) || '#808080');
    changeCustom(true);
  });
  $('palette-reset').addEventListener('click', () => {
    settings.custom = PRESETS[0].light.slice(0, 8);
    changeCustom(true);
  });
  renderPaletteUI();
  return renderPaletteUI;
}
