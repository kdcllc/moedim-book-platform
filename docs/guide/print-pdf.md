## Print a book (PDF)

```bash
npm run book-pdf                         # the foundation book -> pdf/foundation.pdf
npm run book-pdf -- --order <id>         # an order book -> orders-work/<id>/book.pdf
node scripts/pdf/check-pdf.mjs <file>    # check a PDF (needs poppler: pdfinfo, pdffonts, pdfimages)
```

`npm run family-book` also makes an order's PDF at the end (step H). Other options: `--out <file>`,
`--print-dir <folder>`; see `--help`. The `pdf/` folder is git-ignored. Work files go to
`pdf/print-foundation/` or `orders-work/<id>/print/`.

The pages are 8.75 x 8.75 in (8.5 in trim plus 0.125 in bleed), with the content at least 0.625 in from the
edge. The order is the cover, a blank page, the dedication (orders with one) or the title page, each story
page as a spread (picture on the left, words on the right; the questions are on the text pages), the glossary and the coloring
pages, then blank pages so the count is a multiple of 4. The font is Literata (`@fontsource/literata`),
embedded. Pictures are enlarged to 300 ppi with `sharp`, and Chromium (from `@playwright/test`) renders
the PDF. The check tests the page size, the page count, the fonts and the picture resolution (299 ppi or
more); it exits 0 when all is well, 1 on a problem, 2 when a poppler tool is missing. Page pictures are
JPEG (quality 85) and coloring pages 16-colour grayscale PNG, so the PDFs are about 24 to 26 MB. The
foundation book prints from the full-size pictures in `art/` (pull the book first). If the cover does not fit, its picture shrinks
in 0.25 in steps down to 3.5 in; if it still overflows, the build stops with an error. After a build,
unused files in `<print-dir>/pictures` that are named like the builder's own cache files are removed. The test runs are in [docs/family-book/phase-1b-report.md](../family-book/phase-1b-report.md).
