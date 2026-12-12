# Changelog

<!--
  Shown to players as a "What's new" popup. Add a new `## ` section at the TOP
  whenever you ship something worth announcing (new books, new features).

  - Each `## ` heading must be unique — the browser remembers which headings
    it has already shown, so a heading is the ID of an entry. A date works
    ("## 2026-12-11"), or add a title ("## 2026-12-11 — New books") if you
    post twice in a day.
  - Editing the body of an entry that's already shipped does NOT re-show it;
    only a new heading does.
  - Supported markdown: bullets (- ), paragraphs, **bold**, *italic*, `code`,
    and [links](https://example.com). Anything above the first `## ` (this
    comment, the title) is ignored.
-->

## 2026-12-12 — Labs section & Geradeweg

- **New Labs section & Geradeweg**: Added a **🧪 Labs** section for experimental & novelty loop genres, kicking off with **Geradeweg** ("Straight Path"): every circled number gives the exact length of its straight loop segment (or both arms when turning 90°). Includes a 100-puzzle Beginner **Intro (6×6–7×7)** and a 24-puzzle **Tasting book (8×8)** across Beginner–Expert, with full hints, Auto-X, and printable booklets.

## 2026-12-11 — Richer Myopia arrow variety & Far-sighted tasting book

- **Refreshed Myopia & Myopia-hybrid books**: Regenerated all 29 classic, bonus, intro, and hybrid Myopia books (14,160 puzzles) so arrows span a much wider, unpredictable mix of distances (`d=1`, `d=2`, and `d≥3`, including multi-direction far ties) instead of resolving mostly to length 1.
- **New tasting book — Far-sighted Myopia (8×8)**: Added a 24-puzzle playtest book under **Myopia → Bonus** where at least 45% of arrows are length ≥ 2, with length ≥ 3 sightlines and multi-direction far ties in every puzzle.
- **Clearer shading-connectivity hints**: Replaced "Advanced shading" hint jargon with plain explanations of which wall squares trap a relative group, and fixed inverted Inside/Outside preview tints on `shadeConnectClue`.

## 2026-12-11 — Clearer hints, 16×24 Slitherlink, and What's New

- **What's New popup**: You can now see recent updates right here (and reopen them anytime from the **?** Help menu).
- **Clearer hints & difficulty calibration**: Overhauled lookahead (`imagine`) hints with cleaner single-clue Hard vs. multi-clue Expert tiering, new named rules (`blackBothTurnsFail`, `blackStraightShade`, `midNoEarlyClose`), non-spoiling stage-1 nudges, and distinct line styles (dotted orange for imagined paths vs. bold green dashes for moves to draw). All affected books were rescored and backfilled.
- **Multi-label axis hover**: Hovering an edge highlights both endpoint row/column labels, and hovering a square highlights all four surrounding labels.
- **New books**: Added full-page **16×24 Slitherlink** (2,000 puzzles across Beginner–Expert) and **Myopia + Gray circles** (500 puzzles), and nested **Hybrids** under each puzzle family in the book picker.
- **Sharing & controls polish**: Added a **Share** button for puzzle links, long-press for **✕** on touch screens, trackpad drag reliability fixes, and fine dotted grid lines for printed booklets.
