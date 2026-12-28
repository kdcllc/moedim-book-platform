## The story

Books are written, illustrated and published in the admin Books view of `/admin.html`
(see [the book engine contract](../family-book/book-engine.md)). `npm run book:pull -- <id>` copies a
stored book to the local folders, where `npm run validate` checks it and `npm run book-pdf` makes its PDF.

### Page titles and links

- `title` / `subtitle`: the book's name on the cover and top bar.
- Each page's `title` shows in the contents list and above the text. Set `"showPageTitles": false` to
  hide it above the text.
- `glossary`: words that get a dotted underline; tapping one shows its meaning. The story text is not changed.
- `references`: the "Read it yourself" links under each page (1 and 2 Maccabees, Daniel, John).

### Family profile and picture checks

- `family` (optional): the book's family profile, the facts its family books are drawn from: `setting`,
  `clothing`, `heroes` (cast ids shown with a face), `notes` and `mouse` (`name`, `look`). It works the same
  for every book, Hanukkah included; no book has a built-in profile. The one fallback for older Hanukkah
  versions is the legacy rule in [the book engine contract](../family-book/book-engine.md).
- `checks` (optional object): `lampstand` (boolean, default false). When true, the engine's picture check
  counts the Temple lampstand's seven branches, and the family prompts and checks carry the lampstand rules.
