---
name: add-page
description: Write or revise a page of the Maccabees book app — its entry in public/book/book.json with the story text, Scripture references, questions, picture cast and the image and coloring prompts — following the rules scripts/validate-book.mjs enforces. Use when asked to add, write, fill in, or fix a book page, the glossary or the cast. For generating the pictures afterwards, use the generate-images skill.
---

# Add or fix a book page

The whole book is one file. Books live in storage, so work on a pulled copy: run `npm run book:pull -- <id>` first. It fills
the git-ignored `public/book/book.json` (Hanukkah) or `public/books/<id>/book.json` (another book; picture names such as
`images/p03.jpg` are relative to that book's folder). `book:import` moves a book into storage once and refuses changed files under stored names, so
make later changes in the admin Books view, not by re-importing. A book made in the admin Books view is edited there instead (Manuscript, Approve text; see
`docs/family-book/book-engine.md`). Its format is defined in
[src/types.ts](../../../src/types.ts) and described in the [book guide](../../../docs/guide/book-format.md).
Read two existing pages before writing, and match them.

**The story text is the author's own wording.** Do not reword, correct or shorten existing `text`
unless the user asks for that change. When the user gives new story text, put it in word for word and
cut it into pages at sentence breaks.

**When the user has a new or changed story document** (`.odt`/`.docx` in `story/`), do not copy the
text in by hand: follow the docs/guide/story-to-book.md section "From a new story document to a finished book"
(`npm run book -- --dry-run`, add any new people or places to `cast`, `npm run book`, then review the
new pages with this skill). That keeps titles, scenes, references and pictures of unchanged pages.

## 1. The page entry

```json
{
  "number": 3,
  "title": "God's Holy Temple",
  "text": ["One paragraph.", "Another paragraph."],
  "references": ["Deuteronomy 16:16", "1 Maccabees 4:36-40"],
  "image": { "file": "images/p03.jpg", "alt": "…", "cast": ["judea", "temple"], "prompt": "…" },
  "coloring": { "file": "coloring/p03.png" }
}
```

- `number`: unique, in order with no gaps. Page 0 is the cover (no text, no coloring page). The last
  page is the Q&A page: empty `text` and a `questions` list.
- `title`: short; it shows in the contents list and above the text (unless `showPageTitles` is false).
- `image.file` is `images/pNN.jpg`; `coloring.file` is `coloring/pNN.png` (two digits). Pages made by
  `npm run book` / `npm run prompts` get names with a code, such as `images/pNN-3fa2c1.jpg`; keep them.
  Only `.png` or `.jpg`, and no two pages may share a file.
- Inserting a page in the middle means renumbering later pages and their file names; tell the user
  which existing pictures need renaming or regenerating.

## 2. References

`references` become "Read it yourself" links (see [src/links.ts](../../../src/links.ts)): Bible books
open on bible.com, 1 and 2 Maccabees in a version with the Apocrypha, `b. Shabbat 21b` on Sefaria.
Cite real verses only, written as `Book chapter:verse` or `Book chapter:verse-verse`. A reference the
code cannot link fails `npm test`.

## 3. Glossary

`glossary` in `book.json` is a list of `{ "term", "definition" }`. The first appearance of each term
on a page is underlined automatically; pages do not list their own glossary words. To explain a new
word, add it there with a definition a 7-year-old understands. Do not change the story text to fit.

## 4. Picture prompts

The image script builds each prompt from `imageStyle` (or `coloringStyle`) + the `cast` descriptions
the page lists + the page's `image.prompt`. So:

- `image.cast`: ids from `book.json` → `cast` (`judea`, `temple`, `lampstand`, `antiochus`, `soldiers`,
  `mattathias`, `judah`, `brothers`, `priests`, `family`, `modern`). An unknown id fails validation.
  To add a person or place, add a `cast` entry first; its fixed description is what keeps them looking
  the same on every page.
- `image.prompt`: only the scene on this page — who does what, where, light and mood. Do not repeat the
  art style or the characters' appearance.
- `image.alt`: one sentence describing what a child sees.
- `coloring.prompt`: optional; without it the picture's scene is used with `coloringStyle`.
- Prompts **must not** contain: kill, blood, dead, attack, stab, tortur(e). Image models refuse them and
  validation fails. Show courage and outcomes instead ("the soldiers flee", "Judah raises his sword
  toward the sky").
- History: the Temple lampstand has **seven** branches; a Hanukkah menorah on the modern pages has
  **nine** (eight in one row plus a raised shamash). Every statue is fully covered, draped or robed
  from neck to feet. Seleucid Greek soldiers, not Romans.

## 5. Check

```bash
npm run validate                    # every book
node scripts/validate-book.mjs --book <id>   # one catalog book (no flag checks them all)
npm test
```

For a book other than Hanukkah, `npm run book -- --book <id>` and `npm run prompts -- --book <id>` work too; its story source lives in `story/books/<id>/`.

Fix every `PROBLEM`. A "not made yet" warning is expected until the pictures exist. Then hand off to
the **generate-images** skill if the user wants pictures now.
