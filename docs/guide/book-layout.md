## Books and local layout

A swipeable, installable picture book (PWA) built with **Vite + TypeScript**. One story for all ages,
one picture and one coloring page per page.

Everything about a book lives in one file, its `book.json`, plus its pictures. The books live in storage (blob
area `books`, Cosmos containers `books` and `catalog`), not in git. The reader, the API and the family books load
them from there.

**Local layout.** The print PDF and the family scripts work on files in folders that exist only after you pull a
book, and that git ignores: `npm run book:pull -- <id>` fills them. Hanukkah (the default id) has
`public/book/book.json`, `public/images/`, `public/coloring/` and `art/`; another book `<id>` has
`public/books/<id>/` (`book.json`, `images/`, `coloring/`) and `art/books/<id>/` (`images/`, `coloring/`,
`reader-copies.json`). `art/` holds the full-size pictures. A book's PDF is `pdf/<id>.pdf` (Hanukkah's is
`pdf/foundation.pdf`). Picture names in a `book.json` are relative to the book's folder (`images/...`).
`validate-book` (without the flag it checks every book present) and `book-pdf` (not together with `--order`) take
`--book <id>` (default `hanukkah`). The code that finds a book's files is `scripts/book-paths.mjs` (scripts) and
`src/books.ts` (reader). Tests and CI use a small copy of Hanukkah in `tests/fixtures/books/hanukkah/` (text and
tiny placeholder pictures), so they need no pulled book.
