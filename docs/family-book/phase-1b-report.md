# Family book, Phase 1b report

Note: the local single-book tools named here were since removed in favour of the admin Books view.

Date of the run: 2026-11-30 (local time). Everything below used the foundation book (version 1.2.4) and the made-up synthetic-family order from Phase 1a. No AI calls were made and nothing was spent. No real photos were used.

## Summary

**Phase 1b makes a print-ready PDF of any order book and of the foundation book, for $0.** Both PDFs were built in about 4 seconds each and both pass the checker. The order's pictures for the reader are now 400 KB or less each, and the full-size pictures are kept as masters for print.

## What Phase 1b adds

- **A PDF builder.** `npm run book-pdf` makes the foundation PDF. `npm run book-pdf -- --order <id>` makes an order's PDF. HTML pages are printed to PDF by Playwright's Chromium.
- **Step H of `npm run family-book`.** After the book is assembled and validated, the PDF is built with no AI cost. If the PDF fails, the book stays assembled and the run exits 1 with the retry command.
- **Picture masters and reader copies (B41).** Full-size order pictures are kept in `orders-work/<id>/images/` and `orders-work/<id>/coloring/`. The reader gets copies of at most 400 KB (409600 bytes) in `public/orders/<id>/` (page pictures JPEG, coloring pages PNG). `node scripts/validate-book.mjs --order <id>` fails any order picture over 400 KB.
- **Page numbers (B25).** The dedication is unnumbered. Story page n is "Page n" in the reader indicator, the contents drawer, the URL and the PDF folio. The foundation reader is unchanged.
- **B48 and B54.** A refused member-plan re-ask is recorded and never re-sent. The header comment of `book.mjs` is fixed.
- **Two new devDependencies:** `sharp` and `@fontsource/literata`. The app bundle is unchanged.

## How to make a PDF

```
npm run book-pdf                                   # pdf/foundation.pdf
npm run book-pdf -- --order synthetic-family       # orders-work/synthetic-family/book.pdf
node scripts/pdf/check-pdf.mjs <file.pdf>          # checks size, page count, fonts, picture resolution
```

- The foundation PDF goes to `pdf/foundation.pdf`. An order PDF goes to `orders-work/<id>/book.pdf`. Both places are git-ignored. Nothing is written under `public/`.
- `npm run family-book` builds the order PDF itself at the end of every run that reaches assembly.
- Print work files (the enlarged pictures) go to `orders-work/<id>/print/`.

## Page layout

- **Trim and bleed:** 8.5 x 8.5 in trim plus 0.125 in bleed on each side. Each PDF page is 8.75 x 8.75 in, which is 630 x 630 pt.
- **Safe area:** 0.5 in inside the trim, which is 0.625 in from the page edge. Text and pictures sit inside a 7.5 in box. Pictures keep their shape and are never cropped.
- **Spread order:**
  1. Cover (right-hand page).
  2. Blank (inside of the cover).
  3. Dedication (orders) or title page (foundation).
  4. Each story page n is a spread: the picture on the left (verso), the text with its folio n on the right (recto).
  5. The "Remembering the Story" questions are on the text page of story page 20.
  6. Glossary (one or more pages, the heading says "Glossary (continued)" after the first).
  7. The coloring-pages appendix, one page per story page.
- **Padding:** blank pages are added at the end until the page count is a multiple of 4. Both books are 68 pages (64 pages of content plus 4 blanks).
- **Enlarging:** every picture is enlarged (Lanczos, with `sharp`) to at least 300 ppi at its printed size.

## Measured results

Both runs were on this machine. Times are wall time of the whole `npm run` command. "MB" is 1,048,576 bytes.

| Measure | Foundation | Order (synthetic-family) |
| --- | --- | --- |
| Command | `npm run book-pdf` | `npm run book-pdf -- --order synthetic-family` |
| Time | 4.3 s | 4.4 s |
| Pages | 68 | 68 |
| Page size | 630 x 630 pt | 630 x 630 pt |
| File size | 58,443,373 bytes (55.7 MB) | 60,313,085 bytes (57.5 MB) |
| Pictures in the PDF | 41 | 41 |
| Picture resolution (`pdfimages -list`) | 300 ppi in both directions | 300 ppi across, 300 to 301 ppi down |
| Fonts | Literata Bold, Literata Regular, Literata Italic (all embedded and subset) | the same three Literata faces, all embedded |
| `check-pdf.mjs` | exit 0: page size OK, page count OK, fonts OK, image resolution OK | exit 0: the same four lines OK |
| Producer | Skia/PDF m159 (Chromium) | Skia/PDF m159 (Chromium) |

- The checker accepts 299 ppi or more, not exactly 300, because the resolution `pdfimages` reports is rounded.
- The 68 pages hold 41 pictures: the cover, 20 page pictures and 20 coloring pages. (The other 27 pages are text, glossary and blanks.)
- The order was rebuilt from foundation 1.2.4. It was made from 1.2.3, so its standard pages now use the 1.2.4 text and pictures.

### Reader copies of the synthetic order

Measured from `public/orders/synthetic-family/` (KB is 1024 bytes, the validator's unit):

| Group | Smallest | Largest |
| --- | --- | --- |
| Page pictures (JPEG, 11 files) | `page-19.jpg`, 295,166 bytes (288 KB) | `page-05.jpg`, 407,301 bytes (398 KB) |
| Coloring pages (PNG, 10 files) | `coloring-04.png`, 118,655 bytes (116 KB) | `coloring-07.png`, 401,179 bytes (392 KB) |

No file is over 409600 bytes. The masters are 719 to 954 KB (pages) and 517 to 695 KB (coloring), as before.

### Zero-spend migration (task 05)

The existing synthetic order was moved to the new layout by re-running `npm run family-book -- family-test/my-family --cap 6.134144000000005`. The cap was set to the amount already spent, so any AI call would have stopped the run before it was sent.

| | Before | After |
| --- | --- | --- |
| Lines in `calls.jsonl` | 61 | 61 |
| Ledger `spentUsd` | 6.134144000000005 | 6.134144000000005 |

- Exit 0. "Moved to full-size masters: 21 picture(s)". "Estimated cost: $0.00 this run, $6.13 for the order". "Validation: OK".
- The evaluator confirmed that the masters are byte-identical to the backup, 21 of 21.

## What the rendered pages showed

Pages were rendered at 50 ppi with `pdftoppm` into the session scratchpad (not the repo) and looked at. At 50 ppi the folios and small print are only a few pixels, so text content was also read with `pdftotext`.

| PDF page | What is on it | Defects |
| --- | --- | --- |
| Order 1 (cover) | Title "The Story of Hanukkah", the title line "The Story of Hanukkah, for the Synthetic Family", the subtitle, the cover picture centered inside the safe area, "moedim.dev" at the bottom | None. The picture is whole and not cropped. |
| Order 2 | Blank (inside of the cover) | None. |
| Order 3 | "Dedication" and the dedication text "For Miriam, David, Ava and Noah, with love, at the festival of lights." in the upper part of the page | None. The page is mostly white (it is a recto with one short line). |
| Order 4 | Left page of the first spread: the picture for story page 1 (the shepherd boy with thought bubbles), whole, with white margins | None. It sits on the left side of the spread. |
| Order 5 | Right page of the first spread: "The Promised Land" and the story text; the folio is "1" (from `pdftotext`) | None found. The text is small and sits at the top, so the lower half is white. The folio is too small to read at 50 ppi. |
| Order 42 | The picture for story page 20 (the family reading by the lamp, with Judah and the Temple in thought bubbles) | None. |
| Order 43 | "Remembering the Story" and the five questions; the folio is "20" (from `pdftotext`) | None found. About half of the page is white. |
| Order 44 | "Glossary": 13 terms with their definitions, in the upper part, fitting the page | None. A second page "Glossary (continued)" follows. |
| Order 46 | The first coloring page (line art of the shepherd boy and the hills) with the caption "Page 1 · The Promised Land" under it | None found. The picture's own border is part of the picture. |
| Foundation 3 | The title page: "The Story of Hanukkah", the subtitle, "moedim.dev" and "Version 1.2.4" | None. The page is mostly white, as a title page is. |

- **Blurry or pixelated:** none seen. Resolution is judged by the checker (300 ppi), not by a 50 ppi render. A proof print at full size has not been done.
- **Wrong side or missing items:** none. The dedication and the title line are present. The picture pages are on the left and the text pages on the right.

## Limits

- **Enlarged pictures add no detail.** A picture is enlarged to 300 ppi at its printed size, but the enlarged pixels are interpolated. The order masters and the foundation pictures (checked: `p01.jpg`) are 1024 x 1536 pixels, so a picture printed at about 7.5 in tall is soft compared with a true 300 ppi picture.
- **RGB, not CMYK or PDF/X.** The PDF is RGB. Colors may shift a little on a print service's press. No ICC profile conversion is done.
- **No wraparound cover.** The PDF has a front cover and no back cover or spine. A print service that needs a wraparound cover file needs more work.
- **Foundation pictures are still over 400 KB.** They are unchanged on purpose (changing them is an Art change with a new version and cache reset). Only order pictures have the 400 KB budget.
- **The PDFs are large** (55.7 and 57.5 MB) because the enlarged pictures are stored as they are.
- **No proof print.** The PDFs were checked by `pdfinfo`, `pdffonts`, `pdfimages -list` and renders, not by a print service.

## Decisions

The user asked that follow-up choices be made by the orchestrator, with the alternatives reported. The rows are from the goal's question table.

| Row | Decision | Alternatives not taken |
| --- | --- | --- |
| 10 | Order pictures: keep the full-size masters in `orders-work/<id>/`; the reader gets copies of at most 400 KB; the validator fails a larger order picture. Foundation pictures are unchanged. | Recompress the reader pictures in place and lose the originals for print; raise the budget; shrink the foundation pictures now. |
| 11 | The dedication is unnumbered, so story page n is "Page n" everywhere (reader, contents, URL, PDF folio). | Number the dedication as page 1 (every story number moves up by one, and the URL would no longer match the foundation). |
| 16 | B42 (soldiers that look Roman) moved to the backlog. The scene prompt version is part of every scene's reuse check, so any prompt change would re-ask all scenes and redraw every page of every existing order (about $6 each). It could only be checked with a paid run. | Change the prompt now and pay for a redraw. |
| 17 | No `--redo pdf` flag. The PDF costs nothing and is rebuilt on every `family-book` run that reaches assembly; `npm run book-pdf -- --order <id>` rebuilds it alone. | Add `--redo pdf` to `family-book`. |

### Accepted risks

- **Rollback hazard.** Going back to Phase 1a code after the migration would treat the reader copies as the pictures. The coloring `pictureSha` would change and the coloring pages would be redrawn, which is paid. Only the synthetic order is affected today.
- **Reader copies that change extension.** Migration writes each moved picture's reader copy at once, so page pictures keep working. A coloring page's copy changes from .jpg to .png, and the order book refers to it only after the next assembly. If a run stops between migration and assembly, those pages show their error state until a run completes. (Alternatives kept for the backlog: rewrite `book.json` references right after migration, or keep migrated copies in the master's format.)

## What remains (backlog)

- B42: see "Backlog fixes (Phase 1b, part 2)" below. The soldiers are better but not proven fixed.
- Smaller foundation pictures: done in version 1.3.0 (see "Backlog fixes (Phase 1b, part 2)").
- A wraparound cover and spine file for print services; CMYK or PDF/X output.
- A real proof print.
- File size: done. The PDFs are now 24.0 MB and 25.8 MB (see "Backlog fixes (Phase 1b, part 2)").
- The Phase 1a open items still stand: real children's photos untested, likeness rated only by Claude, failed-check reasons not kept.
- The backend, wizard and payments (research Phases 2 to 5).

## Backlog fixes (Phase 1b, part 2)

Date: 2026-11-30. Foundation book version 1.3.0.

- **Foundation art moved to `art/`.** The 41 foundation pictures (`art/images` and `art/coloring`) are the full-size masters. The reader copies in `public/` are 400 KB or less each for the 41 pictures the book uses. 22 older files that no page uses are still larger. `build-book` lists them as safe to delete. The version is 1.3.0, so the offline caches were reset.
- **PDF sizes, before and after.**

| PDF | Before (part 1) | After |
| --- | --- | --- |
| Foundation (`pdf/foundation.pdf`) | 58,443,373 bytes (55.7 MB) | 25,144,058 bytes (24.0 MB) |
| Order (`orders-work/synthetic-family/book.pdf`) | 60,313,085 bytes (57.5 MB) | 27,095,308 bytes (25.8 MB) |

  Both PDFs have 68 pages and pass `check-pdf.mjs` (exit 0: page size, page count, fonts, image resolution OK).
- **B27 fixed.** The padding line now says 64 pages of content plus 4 blanks. That matches the 68-page PDF.
- **Paid redraw with the v3 scene prompt (B42).** The synthetic order was re-run once with `npm run family-book -- family-test/my-family --cap 15.13`.
  - Exit 0. Calls: 61 before, 114 after, so 53 added (27 Claude calls and 26 image calls in the log, no refusals, all marked ok).
  - Cost: the ledger went from $6.13 to $12.20, so $6.06 was added. The cap was $15.13 (not reached). The run's own plan estimate was $6.01 from scratch, worst case $11.14. The actual cost was $6.06.
  - Wall time: 877 s (about 14.6 minutes).
  - All 11 personalized pages and 10 coloring pages were redrawn. Page 19 needed one redraw. Pages 0 and 10 failed the quality check on all three attempts.
  - Two pages need a person to look at: page 0 (more faces than the rules allow) and page 10 (the check says some soldiers still wear crested helmets).
  - Validation OK. Reader copies are all under 400 KB.
- **Soldiers verdict.** The scenes that mention soldiers are pages 7 and 10. The order PDF pages were rendered at 60 ppi and looked at, and the full-size masters in `orders-work/synthetic-family/images/` were looked at as well.
  - Page 7 (PDF page 16): Greek. The helmets are bronze with cheek guards and no crests. The shields are large, round and bronze. The soldiers wear white linen corselets over red tunics. Nothing looks Roman.
  - Page 10 (PDF page 22): mostly Greek. The column on the road has round bronze shields and linen corselets. Several helmets have small top knobs or low ridges, which the quality check flagged. The figures on the wall are too small to judge. The page is still marked for a person to look at.
  - Verdict: better on page 7, not proven on page 10. The prompt negatives are still follow-up F24.
- **What remains.**
  - Page 10's soldiers and page 0's face count need a person's look (or a prompt change and another paid run).
  - A wraparound cover and spine; CMYK or PDF/X output; a real proof print.
  - The Phase 1a open items still stand: real children's photos untested, likeness rated only by Claude, failed-check reasons not kept.
  - The backend, wizard and payments (research Phases 2 to 5).

## Files

No picture, PDF or render is added to the repository, and this report embeds no image. The PDFs are in the git-ignored `pdf/` and `orders-work/synthetic-family/`. Only this report is a new tracked file from this task.
