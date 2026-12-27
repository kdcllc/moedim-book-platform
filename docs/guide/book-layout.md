## The Story of Hanukkah: book app

A swipeable, installable picture book (PWA) built with **Vite + TypeScript**. One story for all ages,
one picture and one coloring page per page.

Everything about a book lives in one file, its `book.json`, plus its pictures. The books live in storage (blob
area `books`, Cosmos containers `books` and `catalog`), not in git. The reader, the API and the family books load
them from there.

**Local layout.** The local picture and PDF tools work on files in folders that exist only after you pull a book,
and that git ignores: `npm run book:pull -- <id>` fills them. Hanukkah's are `public/book/book.json`,
`public/images/`, `public/coloring/` and `art/`; another book `<id>` has `public/books/<id>/` (`book.json`,
`images/`, `coloring/`) and `art/books/<id>/` (`images/`, `coloring/`, `reader-copies.json`). Your own story
document goes in `story/` (also git-ignored) and its PDF is `pdf/<id>.pdf`. Picture names in a `book.json` are
relative to the book's folder (`images/...`). The book scripts take `--book <id>` (default `hanukkah`):
`validate-book` (without the flag it checks every book present), `build-book`, `write-prompts`, `art-copies`,
`check-lampstand` and `book-pdf` (not together with `--order`); `generate-images.sh` takes `--book <id>` or
`BOOK_ID`. The code that finds a book's files is `scripts/book-paths.mjs` (scripts) and `src/books.ts` (reader).
Tests and CI use a small copy of Hanukkah in `tests/fixtures/books/hanukkah/` (text and tiny placeholder
pictures), so they need no pulled book.
