// Central registry of localStorage keys/prefixes and safe JSON storage readers.
// Never change an existing key value without a migration — doing so orphans user saves!

export const SAVE_PREFIX = 'loops_save_';
export const KEY_SOLVED = 'loops_solved';
export const KEY_BOOK_SOLVED = 'loops_book_solved';
export const KEY_SOLVE_TIMES = 'loops_solve_times';
export const KEY_ELAPSED_TIMES = 'loops_elapsed_times';
export const KEY_LAST = 'loops_last';
export const KEY_BOOK_IDX = 'loops_book_idx';
export const KEY_FILE_BOOK = 'loops_file_book';
export const KEY_CUSTOM_BOOK = 'loops_custom_book';
export const KEY_BUILDER_RECIPE = 'loops_builder_recipe';

export const KEY_OWNER = 'loops_owner';
export const KEY_CLEARED_AT = 'loops_cleared_at';
export const KEY_LAST_SYNCED = 'loops_last_synced_solved';
export const KEY_DATA_EPOCH = 'loops_data_epoch';
export const KEY_ASIDE_PREFIX = 'loops_aside:';

export const KEY_SEEN_HELP = 'loops_seenHelp';
export const KEY_DARK = 'loops_dark';
export const KEY_COLOR_LINES = 'loops_colorLines';
export const KEY_PATH_PALETTE = 'loops_pathPalette';
export const KEY_PATH_CUSTOM = 'loops_pathCustom';
export const KEY_AUTO_X = 'loops_autoX';
export const KEY_AUTO_SHADE = 'loops_autoShade';
export const KEY_INCREMENTAL_HINTS = 'loops_incrementalHints';
export const KEY_HINT_DEBUG = 'loops_hintDebug';
export const KEY_SHOW_TIMER = 'loops_showTimer';
export const KEY_CHANGELOG_SEEN = 'loops_changelog_seen';
export const KEY_PRINT_SIZE = 'loops_printSize';
export const KEY_PRINT_KEY = 'loops_printKey';
export const KEY_PRINT_RULES = 'loops_printRules';

/** Read a deduped array of non-empty strings from JSON in `store` under `key`. */
export function readJsonList(store, key) {
  try {
    const parsed = JSON.parse(store.get(key) || '[]');
    if (Array.isArray(parsed)) {
      return [...new Set(parsed.filter((h) => typeof h === 'string' && h.length > 0))];
    }
  } catch { /* corrupt JSON -> treat as empty */ }
  return [];
}

/** Read a plain JSON object (non-null, non-array) from `store` under `key`. */
export function readJsonObject(store, key) {
  try {
    const parsed = JSON.parse(store.get(key) || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch { /* corrupt JSON -> treat as empty */ }
  return {};
}

/** Parse one cached `bookCounts` entry: `{ n, v }` (versioned) or legacy integer `{ n, v: '' }`. */
export function parseBookCountEntry(raw) {
  if (Number.isInteger(raw) && raw >= 0) return { n: raw, v: '' };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)
    && Number.isInteger(raw.n) && raw.n >= 0 && typeof raw.v === 'string') {
    return { n: raw.n, v: raw.v };
  }
  return null;
}

/** Read and sanitize cached per-book solved counts as `{ [bookId]: { n, v } }`. */
export function readBookCountsRaw(store) {
  const out = {};
  for (const [id, raw] of Object.entries(readJsonObject(store, KEY_BOOK_SOLVED))) {
    const entry = parseBookCountEntry(raw);
    if (id && entry) out[id] = entry;
  }
  return out;
}

/** Resolve cached `{ [id]: { n, v } }` entries into `{ [id]: n }`, ignoring any entry whose version doesn't match `bookVersions`. */
export function resolveBookCounts(rawMap, bookVersions = null) {
  const out = {};
  for (const [id, raw] of Object.entries(rawMap || {})) {
    const entry = parseBookCountEntry(raw);
    if (!entry) continue;
    const expectedV = bookVersions && typeof bookVersions[id] === 'string' ? bookVersions[id] : '';
    if (expectedV && entry.v !== expectedV) continue;
    out[id] = entry.n;
  }
  return out;
}

const warnedTags = new Set();
/** Log a contextual warning at most once per `tag` so unexpected storage/SW errors stay visible without spamming. */
export function warnOnce(tag, msg, err) {
  if (warnedTags.has(tag)) return;
  warnedTags.add(tag);
  if (err !== undefined) console.warn(msg, err);
  else console.warn(msg);
}
