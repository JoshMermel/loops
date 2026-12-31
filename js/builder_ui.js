// Interactive Puzzle Builder modal UI controller.
// Renders and synchronizes the composable recipe form, contextual sliders,
// live Web Worker search progress, Cancel, and graceful timeout fallback.
import {
  BUILDER_DEFAULTS,
  ELEMENT_LABELS,
  MAX_BUILDER_DIM,
  sizeCapsFor,
  normalizeRecipe,
  validateRecipe,
  activeElementsOf,
  describeRecipe,
} from './gen/custom.js';

import { KEY_BUILDER_RECIPE } from './storage_keys.js';

const STORAGE_KEY = KEY_BUILDER_RECIPE;

const SIZE_PRESETS = [
  { label: '6×6', rows: 6, cols: 6 },
  { label: '8×8', rows: 8, cols: 8 },
  { label: '10×10', rows: 10, cols: 10 },
  { label: '12×12', rows: 12, cols: 12 },
  { label: '10×16', rows: 16, cols: 10 },
  { label: '16×16', rows: 16, cols: 16 },
];

const TIER_OPTS = ['Any', 'Beginner', 'Medium', 'Hard', 'Expert'];

const MASYU_SUBS = [
  { id: 'wb', label: 'White & Black' },
  { id: 'gray', label: 'Include Gray' },
  { id: 'allgray', label: 'All Gray' },
  { id: 'white', label: 'All White' },
  { id: 'black', label: 'All Black' },
];

const SHINGOKI_SUBS = [
  { id: 'wb', label: 'White & Dark' },
  { id: 'gray', label: 'Include Gray' },
  { id: 'allgray', label: 'All Gray' },
  { id: 'white', label: 'All White' },
  { id: 'black', label: 'All Dark' },
];

const BALANCE_SUBS = [
  { id: 'wb', label: 'White & Dark' },
  { id: 'unnumbered', label: 'Unnumbered' },
  { id: 'white', label: 'All White' },
  { id: 'black', label: 'All Dark' },
];

const MIDLOOP_SUBS = [
  { id: 'both', label: 'Even & Odd' },
  { id: 'even', label: 'All Even' },
  { id: 'odd', label: 'All Odd' },
];

const SLITHER_SUBS = [
  { id: 'standard', label: 'Standard' },
  { id: 'all3', label: 'All 3s' },
  { id: 'odd', label: 'Odd (1/3)' },
  { id: 'no3', label: 'No 3s' },
];

const CORRAL_SUBS = [
  { id: 'in', label: 'Inside' },
  { id: 'out', label: 'Outside' },
  { id: 'inout', label: 'Inside & Outside' },
  { id: 'inout-gray', label: 'Gray Mixed' },
  { id: 'gray', label: 'All Gray' },
];

const CASTLE_SUBS = [
  { id: 'mixed', label: 'Mixed' },
  { id: 'gray', label: 'All Gray' },
  { id: 'white', label: 'All White' },
  { id: 'black', label: 'All Black' },
];

const MYOPIA_SUBS = [
  { id: 'standard', label: 'Standard' },
  { id: 'ties', label: 'Ties only' },
];

const REGION_OPTS = [
  { id: 'none', label: 'None' },
  { id: 'entry-exit', label: 'Entry-Exit' },
  { id: 'double-back', label: 'Double Back' },
  { id: 'detour', label: 'Detour' },
  { id: 'maxiloop', label: 'Maxi Loop' },
];

const GIVENS_OPTS = [
  { id: 'none', label: 'None' },
  { id: 'both', label: 'Segments & ×' },
  { id: 'segments', label: 'Segments only' },
  { id: 'crosses', label: '× only' },
];

const SYM_OPTS = [
  { id: 'none', label: 'None' },
  { id: 'any', label: 'Any' },
  { id: 'rot180', label: '180°' },
  { id: 'mirror', label: 'Mirror' },
  { id: 'transpose', label: 'Diagonal' },
];

function loadSavedRecipe(store) {
  try {
    const raw = store.get(STORAGE_KEY);
    if (raw) return normalizeRecipe(JSON.parse(raw));
  } catch { /* ignore */ }
  return normalizeRecipe(BUILDER_DEFAULTS);
}

function saveRecipe(store, recipe) {
  try { store.set(STORAGE_KEY, JSON.stringify(recipe)); } catch { /* ignore */ }
}

function el(tag, cls = '', text = null) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== null) node.textContent = text;
  return node;
}

function makePill({ label, active, disabled = false, title = '', onClick }) {
  const b = el('button', `bld-pill${active ? ' active' : ''}`, label);
  b.type = 'button';
  b.setAttribute('aria-pressed', active ? 'true' : 'false');
  if (disabled) b.disabled = true;
  if (title) b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

/**
 * Wire the Puzzle Builder modal and expose `{ open, cancel, generateQuick, getRecipe }`.
 */
export function wireBuilderUI({
  bodyEl,
  footerEl,
  modal,
  store,
  runner,
  onPuzzleReady,
  onQuickStateChange = null,
}) {
  let recipe = loadSavedRecipe(store);
  let searching = false;
  let quickMode = false;
  let progressInfo = null; // { attempt, bestTier, elapsedMs }
  let fallbackResult = null; // last non-exact result from timeout
  let lastError = null;
  let elapsedTimer = null;
  let searchStartedAt = 0;

  const stopTimer = () => {
    if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null; }
  };

  const setRecipe = (patch) => {
    recipe = normalizeRecipe({ ...recipe, ...patch });
    fallbackResult = null;
    lastError = null;
    saveRecipe(store, recipe);
    render();
  };

  const updateProgressText = () => {
    const statusEl = footerEl.querySelector('.bld-progress-text');
    if (!statusEl || !searching) return;
    const sec = ((Date.now() - searchStartedAt) / 1000).toFixed(1);
    const att = progressInfo ? ` · attempt #${progressInfo.attempt}` : '';
    const best = progressInfo && progressInfo.bestTier ? ` · closest: ${progressInfo.bestTier}` : '';
    statusEl.textContent = `Searching… ${sec}s${att}${best}`;
  };

  const finishSearch = () => {
    searching = false;
    quickMode = false;
    stopTimer();
    onQuickStateChange?.(false);
  };

  function startSearch({ budgetOverride = null, quick = false } = {}) {
    const err = validateRecipe(recipe);
    if (err) {
      lastError = err;
      render();
      return;
    }
    fallbackResult = null;
    lastError = null;
    searching = true;
    quickMode = quick;
    progressInfo = { attempt: 1, bestTier: null, elapsedMs: 0 };
    searchStartedAt = Date.now();
    onQuickStateChange?.(quick);
    stopTimer();
    elapsedTimer = setInterval(updateProgressText, 200);
    render();

    const runRecipe = budgetOverride ? { ...recipe, budgetMs: budgetOverride } : recipe;
    runner.run({ recipe: runRecipe }, {
      onProgress: (p) => {
        progressInfo = p;
        updateProgressText();
      },
      done: (runErr, res) => {
        const wasQuick = quickMode;
        finishSearch();
        if (runErr) {
          lastError = runErr.message || 'Generation failed.';
          if (wasQuick) modal.open();
          else render();
          return;
        }
        if (res.error) {
          lastError = res.error;
          if (wasQuick) modal.open();
          else render();
          return;
        }
        if (res.csv && res.exact) {
          if (modal.isOpen?.()) modal.close();
          onPuzzleReady(res, recipe);
          if (modal.isOpen?.()) render();
          return;
        }
        // Timed out without exact target tier
        fallbackResult = res;
        if (wasQuick) modal.open();
        else render();
      },
    });
  }

  function cancelSearch() {
    if (!searching) return;
    runner.cancel();
    finishSearch();
    render();
  }

  function render() {
    const prevScroll = bodyEl.scrollTop;
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const focusSel = (activeEl && bodyEl.contains(activeEl)) ? {
      tag: activeEl.tagName,
      type: activeEl.type || '',
      aria: activeEl.getAttribute('aria-label') || '',
      text: activeEl.tagName === 'BUTTON' ? activeEl.textContent : '',
      rowLabel: activeEl.closest?.('.bld-row')?.querySelector('.bld-label')?.textContent || '',
    } : null;

    const norm = normalizeRecipe(recipe);
    const caps = sizeCapsFor(norm.rows, norm.cols);
    const active = activeElementsOf(norm);
    const validErr = validateRecipe(norm);
    const hasRegions = norm.regions !== 'none';
    const hasCastle = norm.castle !== 'none';
    const hasSwiss = norm.swiss;
    const isSquare = norm.rows === norm.cols;
    const showCircleMix = norm.masyu === 'wb' || norm.shingoki === 'wb' || norm.balance === 'wb';

    bodyEl.textContent = '';

    // ---- 1. Size & Difficulty ----
    const secSize = el('section', 'bld-section');
    secSize.append(el('div', 'bld-section-title', 'Board & Difficulty'));

    const sizeRow = el('div', 'bld-row');
    sizeRow.append(el('span', 'bld-label', 'Size'));
    const sizeControls = el('div', 'bld-controls');
    const presetWrap = el('div', 'bld-pills');
    for (const p of SIZE_PRESETS) {
      presetWrap.append(makePill({
        label: p.label,
        active: norm.rows === p.rows && norm.cols === p.cols,
        disabled: searching,
        onClick: () => setRecipe({ rows: p.rows, cols: p.cols }),
      }));
    }
    const dimWrap = el('div', 'bld-dims');
    const colsIn = document.createElement('input');
    colsIn.type = 'number'; colsIn.min = '5'; colsIn.max = String(MAX_BUILDER_DIM);
    colsIn.value = String(norm.cols); colsIn.disabled = searching;
    colsIn.setAttribute('aria-label', 'Columns');
    colsIn.addEventListener('change', () => setRecipe({ cols: +colsIn.value || 8 }));
    const rowsIn = document.createElement('input');
    rowsIn.type = 'number'; rowsIn.min = '5'; rowsIn.max = String(MAX_BUILDER_DIM);
    rowsIn.value = String(norm.rows); rowsIn.disabled = searching;
    rowsIn.setAttribute('aria-label', 'Rows');
    rowsIn.addEventListener('change', () => setRecipe({ rows: +rowsIn.value || 8 }));
    dimWrap.append(colsIn, el('span', 'bld-dim-x', '×'), rowsIn);
    sizeControls.append(presetWrap, dimWrap);
    sizeRow.append(sizeControls);
    secSize.append(sizeRow);

    const tierRow = el('div', 'bld-row');
    tierRow.append(el('span', 'bld-label', 'Difficulty'));
    const tierCol = el('div', 'bld-controls');
    const tierPills = el('div', 'bld-pills');
    const maxTierOrder = { Beginner: 0, Medium: 1, Hard: 2, Expert: 3 };
    const capOrder = maxTierOrder[caps.maxTier];
    for (const t of TIER_OPTS) {
      const overCap = t !== 'Any' && maxTierOrder[t] > capOrder;
      tierPills.append(makePill({
        label: t,
        active: norm.targetTier === t,
        disabled: searching || overCap,
        title: overCap ? `Capped to ${caps.maxTier} on boards larger than ${caps.isHuge ? '16×16' : '12×12'}` : '',
        onClick: () => setRecipe({ targetTier: t }),
      }));
    }
    tierCol.append(tierPills);
    if (caps.isLarge) {
      tierCol.append(el(
        'div',
        'bld-group-hint',
        caps.isHuge
          ? 'Boards > 16×16 cap difficulty to Medium and disable Regions & Full board.'
          : 'Boards > 12×12 cap difficulty to Hard and disable Regions & Full board.',
      ));
    }
    tierRow.append(tierCol);
    secSize.append(tierRow);
    bodyEl.append(secSize);

    // ---- 2. Puzzle Elements ----
    const secElem = el('section', 'bld-section');
    secElem.append(el('div', 'bld-section-title', 'Puzzle Elements'));

    // 2a. Vertex Clues (all 4 have distinct shapes — combine freely!)
    const vertGrp = el('div', 'bld-group');
    const vertHead = el('div', 'bld-group-head');
    vertHead.append(el('span', 'bld-group-name', 'Vertex Clues'), el('span', 'bld-group-hint', 'combine freely'));
    const vertPills = el('div', 'bld-pills');
    vertPills.append(
      makePill({
        label: 'Masyu ○',
        active: norm.masyu !== 'none',
        disabled: searching,
        onClick: () => setRecipe({ masyu: norm.masyu === 'none' ? 'wb' : 'none' }),
      }),
      makePill({
        label: 'Geradeweg ▢',
        active: norm.geradeweg,
        disabled: searching,
        onClick: () => setRecipe({ geradeweg: !norm.geradeweg }),
      }),
      makePill({
        label: 'Shingoki ◇',
        active: norm.shingoki !== 'none',
        disabled: searching,
        onClick: () => setRecipe({ shingoki: norm.shingoki === 'none' ? 'wb' : 'none' }),
      }),
      makePill({
        label: 'Balance Loop ⬡',
        active: norm.balance !== 'none',
        disabled: searching,
        onClick: () => setRecipe({ balance: norm.balance === 'none' ? 'wb' : 'none' }),
      }),
      makePill({
        label: 'Switchback ⚡',
        active: norm.switchback,
        disabled: searching,
        onClick: () => setRecipe({ switchback: !norm.switchback }),
      }),
      makePill({
        label: 'Innie & Outie ◐',
        active: norm.innieoutie,
        disabled: searching,
        onClick: () => setRecipe({ innieoutie: !norm.innieoutie }),
      }),
      makePill({
        label: 'Turncoat ●◆',
        active: norm.turncoat,
        disabled: searching,
        onClick: () => setRecipe({ turncoat: !norm.turncoat }),
      }),
    );
    vertGrp.append(vertHead, vertPills);
    if (norm.masyu !== 'none') {
      const subRow = el('div', 'bld-subrow');
      subRow.append(el('span', 'bld-sublabel', 'Masyu:'));
      const sp = el('div', 'bld-pills bld-pills--sm');
      for (const s of MASYU_SUBS) {
        sp.append(makePill({ label: s.label, active: norm.masyu === s.id, disabled: searching, onClick: () => setRecipe({ masyu: s.id }) }));
      }
      subRow.append(sp);
      vertGrp.append(subRow);
    }
    if (norm.shingoki !== 'none') {
      const subRow = el('div', 'bld-subrow');
      subRow.append(el('span', 'bld-sublabel', 'Shingoki:'));
      const sp = el('div', 'bld-pills bld-pills--sm');
      for (const s of SHINGOKI_SUBS) {
        sp.append(makePill({ label: s.label, active: norm.shingoki === s.id, disabled: searching, onClick: () => setRecipe({ shingoki: s.id }) }));
      }
      subRow.append(sp);
      vertGrp.append(subRow);
    }
    if (norm.balance !== 'none') {
      const subRow = el('div', 'bld-subrow');
      subRow.append(el('span', 'bld-sublabel', 'Balance Loop:'));
      const sp = el('div', 'bld-pills bld-pills--sm');
      for (const s of BALANCE_SUBS) {
        sp.append(makePill({ label: s.label, active: norm.balance === s.id, disabled: searching, onClick: () => setRecipe({ balance: s.id }) }));
      }
      subRow.append(sp);
      vertGrp.append(subRow);
    }
    secElem.append(vertGrp);

    // 2b. Mid-loop (independent toggle + Even/Odd sub-options)
    const midGrp = el('div', 'bld-group');
    const midHead = el('div', 'bld-group-head');
    midHead.append(el('span', 'bld-group-name', 'Mid-loop'), el('span', 'bld-group-hint', 'combines with any genre'));
    const midPills = el('div', 'bld-pills');
    midPills.append(makePill({
      label: 'Include Mid-loop dots',
      active: norm.midloop !== 'none',
      disabled: searching,
      onClick: () => setRecipe({ midloop: norm.midloop === 'none' ? 'both' : 'none' }),
    }));
    midGrp.append(midHead, midPills);
    if (norm.midloop !== 'none') {
      const subRow = el('div', 'bld-subrow');
      subRow.append(el('span', 'bld-sublabel', 'Mid-loop:'));
      const sp = el('div', 'bld-pills bld-pills--sm');
      for (const s of MIDLOOP_SUBS) {
        sp.append(makePill({ label: s.label, active: norm.midloop === s.id, disabled: searching, onClick: () => setRecipe({ midloop: s.id }) }));
      }
      subRow.append(sp);
      midGrp.append(subRow);
    }
    secElem.append(midGrp);

    // 2c. Square & Wall Clues (combinable checkboxes)
    const faceGrp = el('div', 'bld-group');
    const faceHead = el('div', 'bld-group-head');
    faceHead.append(el('span', 'bld-group-name', 'Square & Wall Clues'), el('span', 'bld-group-hint', 'combine freely'));
    const facePills = el('div', 'bld-pills');
    facePills.append(
      makePill({
        label: 'Slitherlink',
        active: norm.slither !== 'none',
        disabled: searching,
        onClick: () => setRecipe({ slither: norm.slither === 'none' ? 'standard' : 'none' }),
      }),
      makePill({
        label: 'Vertex Slitherlink',
        active: norm.vslither,
        disabled: searching,
        onClick: () => setRecipe({ vslither: !norm.vslither }),
      }),
      makePill({
        label: 'Corridor & Elbow ⫽',
        active: norm.corridorelbow,
        disabled: searching,
        onClick: () => {
          const next = !norm.corridorelbow;
          const patch = { corridorelbow: next };
          // Standalone Corridor & Elbow needs visit-every-dot (fullBoard)
          if (next && !norm.fullBoard) patch.fullBoard = true;
          setRecipe(patch);
        },
      }),
      makePill({
        label: 'Corral',
        active: norm.corral !== 'none',
        disabled: searching,
        onClick: () => setRecipe({ corral: norm.corral === 'none' ? 'in' : 'none' }),
      }),
      makePill({
        label: 'Castle Wall',
        active: hasCastle,
        disabled: searching || hasRegions || hasSwiss,
        title: hasRegions ? 'Not available with Regions' : hasSwiss ? 'Not available with Swiss cheese holes' : '',
        onClick: () => setRecipe({ castle: hasCastle ? 'none' : 'mixed' }),
      }),
      makePill({
        label: 'Uchisoto',
        active: norm.uchisoto,
        disabled: searching,
        onClick: () => setRecipe({ uchisoto: !norm.uchisoto }),
      }),
      makePill({
        label: 'Myopia',
        active: norm.myopia !== 'none',
        disabled: searching,
        onClick: () => setRecipe({ myopia: norm.myopia === 'none' ? 'standard' : 'none' }),
      }),
    );
    faceGrp.append(faceHead, facePills);

    if (norm.slither !== 'none') {
      const subRow = el('div', 'bld-subrow');
      subRow.append(el('span', 'bld-sublabel', 'Slitherlink:'));
      const sp = el('div', 'bld-pills bld-pills--sm');
      for (const s of SLITHER_SUBS) {
        sp.append(makePill({ label: s.label, active: norm.slither === s.id, disabled: searching, onClick: () => setRecipe({ slither: s.id }) }));
      }
      subRow.append(sp);
      faceGrp.append(subRow);
    }

    if (norm.corral !== 'none') {
      const subRow = el('div', 'bld-subrow');
      subRow.append(el('span', 'bld-sublabel', 'Corral:'));
      const sp = el('div', 'bld-pills bld-pills--sm');
      for (const s of CORRAL_SUBS) {
        sp.append(makePill({ label: s.label, active: norm.corral === s.id, disabled: searching, onClick: () => setRecipe({ corral: s.id }) }));
      }
      subRow.append(sp);
      faceGrp.append(subRow);
    }
    if (hasCastle) {
      const subRow = el('div', 'bld-subrow');
      subRow.append(el('span', 'bld-sublabel', 'Castle Wall:'));
      const sp = el('div', 'bld-pills bld-pills--sm');
      for (const s of CASTLE_SUBS) {
        sp.append(makePill({ label: s.label, active: norm.castle === s.id, disabled: searching, onClick: () => setRecipe({ castle: s.id }) }));
      }
      subRow.append(sp);
      faceGrp.append(subRow);
    }
    if (norm.myopia !== 'none') {
      const subRow = el('div', 'bld-subrow');
      subRow.append(el('span', 'bld-sublabel', 'Myopia:'));
      const sp = el('div', 'bld-pills bld-pills--sm');
      for (const s of MYOPIA_SUBS) {
        sp.append(makePill({ label: s.label, active: norm.myopia === s.id, disabled: searching, onClick: () => setRecipe({ myopia: s.id }) }));
      }
      subRow.append(sp);
      faceGrp.append(subRow);
    }
    secElem.append(faceGrp);

    // 2d. Regions (radio)
    const regGrp = el('div', 'bld-group');
    const regHead = el('div', 'bld-group-head');
    regHead.append(
      el('span', 'bld-group-name', 'Regions'),
      el('span', 'bld-group-hint', caps.isLarge ? 'available up to 12×12' : 'pick at most one · requires full board'),
    );
    const regPills = el('div', 'bld-pills');
    for (const opt of REGION_OPTS) {
      const dis = caps.isLarge && opt.id !== 'none';
      regPills.append(makePill({
        label: opt.label,
        active: norm.regions === opt.id,
        disabled: searching || dis,
        title: dis ? 'Regions are available on boards up to 12×12' : '',
        onClick: () => setRecipe({ regions: opt.id }),
      }));
    }
    regGrp.append(regHead, regPills);
    secElem.append(regGrp);
    bodyEl.append(secElem);

    // ---- 3. Board Modifiers ----
    const secMod = el('section', 'bld-section');
    secMod.append(el('div', 'bld-section-title', 'Board Modifiers'));

    const fullRow = el('div', 'bld-row');
    fullRow.append(el('span', 'bld-label', 'Full board'));
    const fullPills = el('div', 'bld-pills');
    fullPills.append(makePill({
      label: hasRegions ? 'Visit every dot (required by Regions)' : 'Visit every dot',
      active: norm.fullBoard,
      disabled: searching || hasRegions || caps.isLarge,
      title: caps.isLarge ? 'Full-board loops are available on boards up to 12×12' : '',
      onClick: () => setRecipe({ fullBoard: !norm.fullBoard }),
    }));
    fullRow.append(fullPills);
    secMod.append(fullRow);

    const givRow = el('div', 'bld-row');
    givRow.append(el('span', 'bld-label', 'Pre-filled marks'));
    const givPills = el('div', 'bld-pills');
    for (const opt of GIVENS_OPTS) {
      givPills.append(makePill({
        label: opt.label,
        active: norm.givens === opt.id,
        disabled: searching,
        onClick: () => setRecipe({ givens: opt.id }),
      }));
    }
    givRow.append(givPills);
    secMod.append(givRow);

    const symRow = el('div', 'bld-row');
    symRow.append(el('span', 'bld-label', 'Symmetry'));
    const symPills = el('div', 'bld-pills');
    for (const opt of SYM_OPTS) {
      const diagDis = opt.id === 'transpose' && !isSquare;
      symPills.append(makePill({
        label: opt.label,
        active: norm.symmetry === opt.id,
        disabled: searching || hasRegions || diagDis,
        title: hasRegions ? 'Not available with Regions' : diagDis ? 'Requires a square board' : '',
        onClick: () => setRecipe({ symmetry: opt.id }),
      }));
    }
    symRow.append(symPills);
    secMod.append(symRow);

    const swRow = el('div', 'bld-row');
    swRow.append(el('span', 'bld-label', 'Holes'));
    const swPills = el('div', 'bld-pills');
    swPills.append(makePill({
      label: 'Swiss cheese holes',
      active: norm.swiss,
      disabled: searching || hasRegions || hasCastle,
      title: hasRegions ? 'Not available with Regions' : hasCastle ? 'Not available with Castle Wall' : '',
      onClick: () => setRecipe({ swiss: !norm.swiss }),
    }));
    swRow.append(swPills);
    secMod.append(swRow);
    bodyEl.append(secMod);

    // ---- 4. Options (contextual sliders only when applicable) ----
    const weightedActive = active.filter((k) => k !== 'entry-exit' && k !== 'double-back');
    if (showCircleMix || weightedActive.length >= 2) {
      const secTune = el('section', 'bld-section');
      secTune.append(el('div', 'bld-section-title', 'Balance & Mix'));

      if (showCircleMix) {
        const mixRow = el('div', 'bld-slider-row');
        const bPct = Math.round(norm.circleMix * 100);
        const wPct = 100 - bPct;
        const lbl = el('div', 'bld-slider-head');
        const valSpan = el('span', 'bld-slider-val', `${wPct}% White · ${bPct}% Black`);
        lbl.append(el('span', 'bld-label', 'White ↔ Black'), valSpan);
        const range = document.createElement('input');
        range.type = 'range'; range.min = '15'; range.max = '85'; range.step = '5';
        range.value = String(bPct); range.disabled = searching;
        range.addEventListener('input', () => {
          const bp = +range.value;
          valSpan.textContent = `${100 - bp}% White · ${bp}% Black`;
        });
        range.addEventListener('change', () => setRecipe({ circleMix: (+range.value) / 100 }));
        mixRow.append(lbl, range);
        secTune.append(mixRow);
      }

      if (weightedActive.length >= 2) {
        const wWrap = el('div', 'bld-weights');
        wWrap.append(el('div', 'bld-group-hint', 'Element emphasis (higher keeps more of that clue type)'));
        for (const key of weightedActive) {
          const wVal = Math.max(1, Math.min(5, Math.round(Number(norm.weights[key] ?? 3))));
          const row = el('div', 'bld-weight-row');
          const nameEl = el('span', 'bld-weight-name', ELEMENT_LABELS[key] || key);
          const valEl = el('span', 'bld-weight-num', String(wVal));
          const slider = document.createElement('input');
          slider.type = 'range'; slider.min = '1'; slider.max = '5'; slider.step = '1';
          slider.value = String(wVal); slider.disabled = searching;
          slider.addEventListener('input', () => { valEl.textContent = slider.value; });
          slider.addEventListener('change', () => {
            setRecipe({ weights: { ...norm.weights, [key]: +slider.value } });
          });
          row.append(nameEl, slider, valEl);
          wWrap.append(row);
        }
        secTune.append(wWrap);
      }
      bodyEl.append(secTune);
    }

    // ---- Sticky Footer: Summary / Validation / Progress / Fallback / Actions ----
    footerEl.textContent = '';

    if (lastError) {
      footerEl.append(el('div', 'bld-banner bld-banner--err', lastError));
    } else if (validErr) {
      footerEl.append(el('div', 'bld-banner bld-banner--warn', validErr));
    } else if (fallbackResult) {
      const fb = el('div', 'bld-banner bld-banner--fb');
      const sec = (fallbackResult.elapsedMs / 1000).toFixed(1);
      const hitRequestedTier = Boolean(
        fallbackResult.csv
        && (!norm.targetTier || norm.targetTier === 'Any' || fallbackResult.tier === norm.targetTier),
      );
      const msg = !fallbackResult.csv
        ? `No unique puzzle found in ${sec}s (${fallbackResult.attempts} attempts). Try a longer limit or simpler combination.`
        : hitRequestedTier
          ? `Found a unique ${fallbackResult.tier} puzzle in ${sec}s (${fallbackResult.attempts} attempts), though one clue type may be redundant.`
          : `Didn't hit ${norm.targetTier} in ${sec}s (${fallbackResult.attempts} attempts). Found a unique ${fallbackResult.tier} puzzle.`;
      fb.append(el('div', 'bld-fb-msg', msg));
      const fbBtns = el('div', 'bld-fb-btns');
      if (fallbackResult.csv) {
        const playBtn = el('button', 'bld-btn-primary', hitRequestedTier ? 'Play anyway' : `Play ${fallbackResult.tier} instead`);
        playBtn.type = 'button';
        playBtn.addEventListener('click', () => {
          const chosen = fallbackResult;
          fallbackResult = null;
          modal.close();
          onPuzzleReady(chosen, norm);
          render();
        });
        fbBtns.append(playBtn);
      }
      const moreBtn = el('button', '', 'Keep searching (+15s)');
      moreBtn.type = 'button';
      moreBtn.addEventListener('click', () => startSearch({ budgetOverride: 15000 }));
      fbBtns.append(moreBtn);
      fb.append(fbBtns);
      footerEl.append(fb);
    } else {
      const sum = el('div', 'bld-summary', `${describeRecipe(norm)} · ${norm.targetTier}`);
      footerEl.append(sum);
    }

    const actions = el('div', 'bld-actions');
    if (searching) {
      const prog = el('div', 'bld-progress');
      prog.append(el('span', 'bld-spinner'), el('span', 'bld-progress-text', 'Searching…'));
      const cancelBtn = el('button', 'bld-btn-cancel', 'Cancel');
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', cancelSearch);
      actions.append(prog, cancelBtn);
    } else {
      const resetBtn = el('button', 'ghost bld-btn-reset', 'Reset');
      resetBtn.type = 'button';
      resetBtn.addEventListener('click', () => {
        recipe = normalizeRecipe(BUILDER_DEFAULTS);
        fallbackResult = null;
        lastError = null;
        saveRecipe(store, recipe);
        render();
      });
      const goBtn = el('button', 'bld-btn-primary', 'Generate puzzle');
      goBtn.type = 'button';
      goBtn.disabled = Boolean(validErr);
      goBtn.addEventListener('click', () => startSearch());
      actions.append(resetBtn, goBtn);
    }
    footerEl.append(actions);
    if (searching) updateProgressText();
    bodyEl.scrollTop = prevScroll;
    if (focusSel) {
      for (const cand of bodyEl.querySelectorAll(focusSel.tag.toLowerCase())) {
        if ((cand.type || '') !== focusSel.type) continue;
        if (focusSel.aria && cand.getAttribute('aria-label') !== focusSel.aria) continue;
        if (focusSel.text && cand.textContent !== focusSel.text) continue;
        const rl = cand.closest?.('.bld-row')?.querySelector('.bld-label')?.textContent || '';
        if (focusSel.rowLabel && rl !== focusSel.rowLabel) continue;
        if (!cand.disabled) cand.focus({ preventScroll: true });
        break;
      }
    }
  }

  render();

  return {
    render,
    cancel: cancelSearch,
    getRecipe: () => normalizeRecipe(recipe),
    generateQuick: () => startSearch({ quick: true }),
    open: (presetPatch = null) => {
      fallbackResult = null;
      lastError = null;
      if (presetPatch && typeof presetPatch === 'object') {
        recipe = normalizeRecipe({ ...recipe, ...presetPatch });
        saveRecipe(store, recipe);
      }
      modal.open();
    },
  };
}
