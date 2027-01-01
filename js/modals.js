// Modal focus/inert management, booklet print dialog controller, and backup/clear-saves helpers.
import { compile, decodeSolution } from './core.js';
import { exportProgress, importProgress } from './storage.js';
import { KEY_PRINT_SIZE, KEY_PRINT_KEY, KEY_PRINT_RULES } from './storage_keys.js';

export function createModalManager(containerEl, getById = (id) => document.getElementById(id)) {
  const modals = [];
  const openStack = [];
  const isModalOpen = (modal) => !modal.classList.contains('modal-hidden');
  const isOpen = () => modals.some(({ modal }) => isModalOpen(modal));

  const syncInert = () => {
    const open = isOpen();
    for (const child of containerEl.children) {
      if (child.id !== 'toast') child.inert = open;
    }
  };

  const trackOpen = (entry) => {
    const idx = openStack.indexOf(entry);
    if (idx >= 0) openStack.splice(idx, 1);
    openStack.push(entry);
  };
  const trackClose = (entry) => {
    const idx = openStack.indexOf(entry);
    if (idx >= 0) openStack.splice(idx, 1);
  };

  function registerModal(modal, close) {
    const entry = { modal, close };
    modals.push(entry);
    return {
      markOpen: () => { trackOpen(entry); syncInert(); },
      markClosed: () => { trackClose(entry); syncInert(); },
      isOpen: () => isModalOpen(modal),
    };
  }

  function setupModal(modalId, openBtnId, onOpen, returnFocusId = openBtnId, onClose = null) {
    const modal = getById(modalId);
    const openBtn = openBtnId ? getById(openBtnId) : null;
    modal.inert = true;
    modal.setAttribute('aria-hidden', 'true');
    const entry = { modal, close: null };
    const close = () => {
      const wasOpen = isModalOpen(modal);
      onClose?.();
      modal.classList.add('modal-hidden');
      modal.inert = true;
      modal.setAttribute('aria-hidden', 'true');
      trackClose(entry);
      syncInert();
      if (wasOpen && returnFocusId) getById(returnFocusId)?.focus();
    };
    const open = () => {
      onOpen?.();
      modal.inert = false;
      modal.removeAttribute('aria-hidden');
      modal.classList.remove('modal-hidden');
      trackOpen(entry);
      syncInert();
      modal.querySelector('[data-close]')?.focus();
    };
    entry.close = close;
    openBtn?.addEventListener('click', open);
    modal.querySelector('[data-close]')?.addEventListener('click', close);
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    modals.push(entry);
    return { open, close, isOpen: () => isModalOpen(modal) };
  }

  function closeTop() {
    for (let i = openStack.length - 1; i >= 0; i--) {
      if (isModalOpen(openStack[i].modal)) {
        openStack[i].close();
        return true;
      }
      openStack.splice(i, 1);
    }
    const openModal = modals.find(({ modal }) => isModalOpen(modal));
    if (!openModal) return false;
    openModal.close();
    return true;
  }

  return { setupModal, registerModal, isOpen, closeTop, syncInert };
}

export function createStorageNotice({ el, dismissBtn } = {}) {
  let active = false;
  let dismissed = false;
  const failedKeys = new Set();
  const sync = () => {
    if (el) el.hidden = !active || dismissed;
  };
  const show = () => {
    active = true;
    sync();
  };
  const clear = () => {
    active = false;
    dismissed = false;
    failedKeys.clear();
    sync();
  };
  const noteFailure = (key) => {
    failedKeys.add(typeof key === 'string' && key ? key : '__storage__');
    show();
  };
  const noteSuccess = (key) => {
    if (!active) return;
    if (typeof key === 'string' && key) failedKeys.delete(key);
    if (failedKeys.size === 0) clear();
  };
  const dismiss = () => {
    dismissed = true;
    sync();
  };
  dismissBtn?.addEventListener('click', dismiss);
  return {
    show,
    clear,
    noteFailure,
    noteSuccess,
    dismiss,
    isVisible: () => Boolean(active && !dismissed),
  };
}

export function formatImportSummary(res) {
  const parts = [];
  if (res.solvedAdded) parts.push(`+${res.solvedAdded} solved`);
  const savesChanged = res.savesAdded + res.savesUpdated;
  if (savesChanged) parts.push(`${savesChanged} save${savesChanged === 1 ? '' : 's'}`);
  if (res.customAdded) parts.push(`+${res.customAdded} custom`);
  const skipped = res.savesSkipped || 0;
  const skippedNote = skipped
    ? `Kept your current progress on ${skipped} puzzle${skipped === 1 ? '' : 's'} that differ from the backup.`
    : '';
  const droppedNote = res.customDropped
    ? `Dropped ${res.customDropped} oldest custom puzzle${res.customDropped === 1 ? '' : 's'} to stay within the 80-puzzle limit.`
    : '';
  let summary;
  if (parts.length) {
    summary = `Imported progress (${parts.join(', ')}).${skippedNote ? ` ${skippedNote}` : ''}`;
  } else if (skippedNote) {
    summary = skippedNote;
  } else {
    summary = 'Backup imported — everything was already up to date.';
  }
  if (droppedNote) summary = `${summary} ${droppedNote}`;
  return res.failed ? `${summary} Some saves could not fit in browser storage.` : summary;
}

export function wirePrintModal({
  getById = (id) => document.getElementById(id),
  modalManager,
  settingsModal,
  store,
  getBook,
  getIdx,
  win = typeof window !== 'undefined' ? window : null,
  doc = typeof document !== 'undefined' ? document : null,
}) {
  const endBookletPrint = () => {
    doc?.body?.classList.remove('printing-booklet');
    getById('print-root')?.replaceChildren();
  };
  win?.addEventListener?.('afterprint', endBookletPrint);
  win?.matchMedia?.('print')?.addEventListener?.('change', (e) => { if (!e.matches) endBookletPrint(); });

  const printSolution = (P) => {
    if (!P.solution) return null;
    const C = P.N ? P : compile(P);
    return decodeSolution(C, C.solution);
  };

  const sel = getById('print-selection');
  const sizeSel = getById('print-size');
  const keyBox = getById('print-answer-key');
  const rulesBox = getById('print-rules');
  const err = getById('print-error');
  const summary = getById('print-summary');
  const go = getById('print-go-btn');

  const savedSize = store.get(KEY_PRINT_SIZE);
  if ([...sizeSel.options].some((o) => o.value === savedSize)) sizeSel.value = savedSize;
  keyBox.checked = store.get(KEY_PRINT_KEY) !== '0';
  if (rulesBox) rulesBox.checked = store.get(KEY_PRINT_RULES) !== '0';

  let printMod = null;
  let printModPromise = null;
  const loadPrint = () => {
    if (printMod) return Promise.resolve(printMod);
    if (!printModPromise) {
      printModPromise = import('./print.js').then((m) => {
        printMod = m;
        return m;
      }).catch((e) => {
        printModPromise = null;
        throw e;
      });
    }
    return printModPromise;
  };

  const update = () => {
    if (!printMod) {
      err.hidden = true;
      go.disabled = true;
      summary.textContent = 'Loading print options…';
      return null;
    }
    const book = getBook();
    const puzzles = book ? book.puzzles : [];
    const { ids, error } = printMod.parseSelection(sel.value, puzzles.length);
    err.hidden = !error;
    err.textContent = error ?? '';
    go.disabled = Boolean(error);
    if (error) { summary.textContent = ''; return null; }
    const size = sizeSel.value;
    const includeRules = rulesBox ? rulesBox.checked : false;
    const keyIds = keyBox.checked ? ids.filter((id) => puzzles[id - 1].solution) : [];
    const plan = printMod.planPrint({ puzzles, ids, keyIds, size, includeRules });
    const pages = (n) => `${n} page${n === 1 ? '' : 's'}`;
    summary.textContent = `${ids.length} puzzle${ids.length === 1 ? '' : 's'}, ${plan.perPage} per page: `
      + (plan.rulesPages ? `${pages(plan.rulesPages)} of rules + ` : '')
      + pages(plan.puzzlePages)
      + (plan.keyPages ? ` + ${pages(plan.keyPages)} of answers (${plan.keyPerPage} per page).` : '.');
    return { ids, puzzles, size, includeRules };
  };

  const modal = modalManager.setupModal('print-modal', 'print-btn', () => {
    settingsModal.close();
    const book = getBook();
    const idx = getIdx();
    const total = book ? book.puzzles.length : 0;
    getById('print-book-name').textContent = book ? book.name : '';
    getById('print-book-total').textContent = total;
    const from = idx + 1, to = Math.min(total, idx + 10);
    sel.value = total <= 1 ? '1' : (from === to ? String(from) : `${from}-${to}`);
    update();
    if (!printMod) {
      loadPrint().then(() => {
        if (modal.isOpen()) update();
      }).catch(() => {
        if (modal.isOpen()) {
          err.hidden = false;
          err.textContent = 'Could not load print tools right now.';
          summary.textContent = '';
          go.disabled = true;
        }
      });
    }
    if (win?.matchMedia?.('(pointer: fine)')?.matches) setTimeout(() => { sel.focus(); sel.select(); }, 0);
  }, 'settings-btn');

  sel.addEventListener('input', update);
  sizeSel.addEventListener('change', () => { store.set(KEY_PRINT_SIZE, sizeSel.value); update(); });
  keyBox.addEventListener('change', () => { store.set(KEY_PRINT_KEY, keyBox.checked ? '1' : '0'); update(); });
  if (rulesBox) rulesBox.addEventListener('change', () => { store.set(KEY_PRINT_RULES, rulesBox.checked ? '1' : '0'); update(); });
  go.addEventListener('click', () => {
    const r = update();
    if (!r || !printMod) return;
    for (const id of r.ids) {
      const p = r.puzzles[id - 1];
      if (p && !p.N) r.puzzles[id - 1] = compile(p);
    }
    printMod.buildPrintRoot({
      book: { title: getBook().name },
      puzzles: r.puzzles,
      ids: r.ids,
      size: r.size,
      includeKey: keyBox.checked,
      includeRules: r.includeRules,
      solutionOf: printSolution,
    });
    doc?.body?.classList.add('printing-booklet');
    win?.print?.();
  });

  return { modal, update, endBookletPrint, ready: loadPrint };
}

export function wireBackupButtons({
  exportBtn,
  importBtn,
  fileInput,
  store,
  getBookVersions = null,
  onFull,
  onImported,
  toast,
  doc = typeof document !== 'undefined' ? document : null,
  urlApi = typeof URL !== 'undefined' ? URL : null,
}) {
  exportBtn.addEventListener('click', () => {
    const data = exportProgress(store);
    const stamp = data.exportedAt.slice(0, 10);
    const blob = new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' });
    const url = urlApi.createObjectURL(blob);
    const a = doc.createElement('a');
    a.href = url;
    a.download = `loops-progress-${stamp}.json`;
    doc.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => urlApi.revokeObjectURL(url), 1000);
    const nSaves = Object.keys(data.saves).length;
    toast(`Exported ${data.solved.length} solved and ${nSaves} saved puzzle${nSaves === 1 ? '' : 's'}.`);
  });

  importBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    let res;
    try {
      const text = await f.text();
      const bookVersions = getBookVersions ? getBookVersions() : null;
      res = importProgress(store, text, { mode: 'merge', onFull, bookVersions });
    } catch (err) {
      toast(err?.message || 'Could not import that backup file.');
      return;
    }
    onImported?.(res);
    toast(formatImportSummary(res));
  });
}
