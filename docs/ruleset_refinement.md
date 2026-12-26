# Ruleset & Hint Refinement Playbook

Practical workflow and lessons from playtesting and refining **Masyu**, **Slitherlink**, and **Corral**. Read this before doing a ruleset, rule-ladder, or hint-quality pass on another genre (Castle Wall, Mid-loop, Geradeweg, Shingoki, Balance Loop, Myopia, Detour, Block Slitherlink, etc.).

---

## 1. Start From Playtesting & the Player's Mental Model

- **Collect real playtest screenshots first.** Screenshots of moments where the player says *"I wouldn't solve it like that"* or *"why did it jump to `imagineChain` here?"* consistently surface higher-value improvements than brainstorming rules in the abstract.
- **Model what a human tracks in their head, not just the solver's edge array.**
  - Ask what representation players naturally manipulate for the genre: loop edges, Inside/Outside shading, arm/ray lengths, straight-vs.-turn labels, or region parity.
  - Let outputs match that representation — including hybrid splits where natural (e.g., on Corral: shade squares to extend or avoid overshoot, draw fences to close off a satisfied clue).
  - Never emit redundant targets: only ask the player to shade genuinely blank squares (`face[f] === 0`), and when a single deduction forces multiple blank squares along a ray or pocket, emit all of them in one step so the targets match the count stated in the hint text.
- **Check published human techniques before freezing the design.** A quick pass over Nikoli / GMPuzzles / Puzzle Baron strategy notes for the genre often spots classic named patterns or confirms when a generic mechanic (like `faceBorder` + `fullCell`) already covers a named pattern without adding special-case bloat.

---

## 2. Audit Both Directions of the Rule Ladder

Adding new rules naturally makes puzzles rate easier; keeping tiers meaningful requires scrutinizing **both** gaps and over-broad rules:

- **Find missing human deductions** that force `imagineChain` / `imagineLocal` on positions a human spots directly (e.g., `slitherReducedCorner`, `corralOvershoot`, `corralAxisCap`).
- **Hunt for over-strong cheap rules** that deserve to be split into a cheap/obvious case and an expensive/subtle case (e.g., `corralExact` vs. `corralBound`, pure shade-bounded `shadePocket` at Medium vs. wall-enclosed `shadePocketWall` at Hard, `corralSeparate` moved to Hard, pair rules placed after shading).
- **Avoid asking the player to enumerate.** If a rule's only explanation is *"every valid local completion agrees"*, prefer either a named structural rule or contradiction framing (*"if X, then Y breaks"*) — even if you keep a compact focus box overlay.
- **Watch for plumbing tier gaps whenever rules emit non-edge marks.**
  - If a Beginner or Medium rule outputs a face shade or gray-clue label, the trivial follow-on consequence must live at or below that same tier (e.g., free `faceSameOff` bookkeeping + Beginner `faceBorder` at `w=2`, rather than letting Beginner shading fall through to Medium `faceShade` at `w=18`).
  - Guard bookkeeping carefully on void/cutout boards (e.g., `EXT–EXT` edges on Castle Wall / Swiss cheese cutouts should not trigger `faceSameOff` when `st.face` is empty).

---

## 3. Iterate With Numbered Side-by-Side HTML A/B Pages First

Before rewriting production solver code or touching `data/`, run **2–3 tight rounds** of a numbered side-by-side HTML review page (in the conversation scratch directory, never committed) rendered with the real board renderer on 10–12 real puzzle snapshots:

- **Number every example** (`C1–C12`, `R1–R10`, etc.) so feedback can be given item-by-item and synthesized cleanly.
- **Inspect both stage 1 (nudge) and stage 2 (full hint) visuals**, including light/dark themes and color-coded clue variants (e.g., Outside Corral clues must use amber `faces.out`, never blue `faces.clue`, which makes peach clues look teal/Inside).
- **Verify every number in the prose.** If a rule mentions a specific overflowing clue, distance cap, or square count, store the exact culprit/bound in `info` rather than guessing `Math.min(n1, n2)` or reusing a bound that only holds in one branch.
- **Keep hint copy concise and concrete:**
  - Prefer badge annotations (`①`, `②`) over raw coordinates.
  - When chaining two clues, name the **actual immediate neighbors** of the downstream clue being decided (even if another square elsewhere shares the same color).
  - Avoid repeating the genre's basic rules inline; state the concrete board fact (*"Even extending fully left and down, the highlighted 8 can reach at most 7 squares"*).
  - Use consistent, unambiguous labels for variant clues (e.g., `"Outside 5"`, not `"dark 5"`).

---

## 4. Soundness, Sub-Variants, and Dry-Run Checks Before Writing `data/`

1. **Multi-solution soundness fuzz first.** Fuzz every new/modified rule on 100–200+ random boards with `solve({ limit: 40 })` (including multi-solution boards and hybrids) and verify every emitted edge, cell, gray-label, and face-shade deduction agrees with **all** solutions.
2. **Inline exact CSV fixtures in regression tests.** Never look up `BOOK-004` by index from `data/*.csv` in `tests/explain.test.mjs` — rebuilding books renumbers rows and breaks index-coupled tests. Paste the exact CSV row directly into the test.
3. **Run a dry-run rescore and inspect per-book tier shifts — especially sub-variants.**
   - Run `node tools/rescore.mjs --dry` and print `B / M / H / E` before → after per book.
   - Always check **All-Gray, Outside, Symmetry, Swiss cheese, and Hybrid** books alongside Classic books. Give gray/ambiguous clue variants their own dedicated pass: generic rules often skip unresolved gray clues by default, leaving blind spots (for example, skipping unresolved Gray clues in `corralSeparate`/`corralAxisCap` caused 288 `corral-gray-7x7` puzzles to jump to Expert until the sound `dist - 1` unresolved-Gray fallback was added).
   - Check rule-firing totals to confirm new rules genuinely fire and retired/niche rules aren't dead weight (or genuinely earn their keep on specific variants).
4. **Report per-book tier shifts before modifying `data/`.** Get sign-off before rewriting books.

---

## 5. Batch Rebuild, Docs, and Final Verification

Group all rule additions, tier moves, and shared-plumbing tweaks for a pass into **one** data rebuild cycle:

1. **Rescore local pools** in `tools/library/` (`node tools/rescore.mjs [--min-tier Medium] ...`), check exact deficits against `POOL_JOBS` in `tools/catalog.mjs`, and top up only short pools via `node tools/fill_pools.mjs --pool ... --skip-expert-plus`.
2. **Rebuild affected books** via `node tools/build_all_books.mjs --only ...` so books stay in clean tier purity, ascending score order, and synced with `data/manifest.json` (remember `rescore.mjs --verify` rejects manifest tier-count mismatches when puzzles shift tiers).
3. **Regenerate worked examples & docs:**
   ```bash
   node tools/how_to_examples.mjs && node tools/render_how_to_images.mjs && node tools/build_how_to_solve.mjs
   ```
   Check whether the visible puzzle total changed (e.g., `Expert+` puzzles becoming solvable) and keep `README.md`, `index.html`, and `manifest.webmanifest` in sync.
4. **Audit every rebuilt book** with `node tools/audit_books.mjs --rate --book <changed>` (proves exact `solve()` uniqueness, hybrid/full-board necessity, zero duplicates, and zero rating drift).
5. **Stamp & verify:**
   ```bash
   node tools/stamp_sw.mjs && npm run lint && npm test && node tools/stamp_sw.mjs --check
   ```
