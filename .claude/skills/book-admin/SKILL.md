---
name: book-admin
description: Make or change a book - write, revise or fix a book page or its text, illustrate it, generate, redo or fix pictures and coloring pages, edit characters, scenes, the glossary or the family profile, and publish. Use when asked to add, write, fill in or fix a book page, or to make pictures or coloring pages.
---

# Books are made in the admin Books view

Books live in storage, not in git. A book is made and changed only in the Books view of
`/admin.html` (admins only). There are no local authoring or picture-generation commands.
Do not edit a pulled `book.json` to change a stored book.

## Steps in the Books view

1. **Manuscript** - upload a .docx or .odt, or write from a brief.
2. **Approve text** - approve every page, one by one.
3. **Characters and scenes** - the cast and picture scenes, the family profile, and the lampstand checkbox.
4. **Pictures** - reference sheets, pictures and coloring pages; review and redraw.
5. **Publish** - needs locked text and current pictures and coloring pages. It writes a new version;
   earlier versions can be restored.

The story text is the author's own wording; do not reword it unless asked. Picture work costs money
against the book's spend cap; the owner runs it.

## Local checks on a published book

- `npm run book:pull -- <id>` - copy the stored book into the git-ignored local folders.
- `npm run validate` - check the content of every book present.
- `npm run book-pdf -- --book <id>` - build a print PDF.

## Contract and format

- `docs/family-book/book-engine.md` - steps, rules and HTTP.
- `docs/guide/book-format.md` - `book.json`.
