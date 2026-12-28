## Make a book in the admin page

This is the way for an admin (the owner, or a person on the admin list) who is not a programmer. Open `/admin.html`
on the site, sign in, and choose **Books**. Nothing here needs a computer setup. Each book has its own spend cap
(20 USD unless an admin sets another); every picture and every drafted text counts against it, and a run that would
pass the cap does not start. The cost shows before you start.

1. **Start the book.** Press **New book**, give it an id (small letters, digits and dashes), a title, and if you like
   a subtitle and ages. Press **Start the book**.
2. **Manuscript.** Upload your story as a `.docx` or `.odt` file (at most 5 MB), or write from a short brief (topic,
   passages, ages, number of pages) and let Claude suggest an outline and drafts in its own words. Then read and edit
   every page. **Suggest questions** asks Claude for one or two questions for the reader on each story page, either on
   every page that has none or on one page. A page with new questions needs approving again; its picture is not marked
   as old.
3. **Approve text.** Read each page as a reader will and approve it. Pictures cannot start until every page is
   approved. If you change a page later, only that page needs approving again, and its picture is marked as old.
4. **Characters and scenes.** Let Claude propose the art style, the characters, the glossary and a scene for each
   page, then change the style, the characters and the scenes as you like. Mark the main characters. Draw a picture of
   each main character and approve it. For a book families may personalize, also fill in the family profile. Tick the lampstand box if the pictures show the Temple lampstand and its seven branches should be checked. The step
   has three parts: style, characters and scenes. Scenes show one at a time, with a page list and **Previous** and
   **Next**; moving to another page saves what you typed.
5. **Pictures.** Make the page pictures (they need every main character's picture approved), accept the good ones and
   redo the others. Then make the coloring pages. Anything the image service refuses is listed as "could not be
   drawn". Pictures show one at a time, with the same page list.
6. **Publish.** The page lists what is still missing and links to where to fix it. When nothing is missing, press
   **Publish**. Readers get the new version at once. The first version is 1.0.0; later ones raise the last number, or
   the middle one when you ask. You can **Restore** an earlier version, and you can edit a published book and publish
   again. To let families make their own copy, tick "personalizable" (it needs a family profile and a page that shows
   the family).

Every step has **Preview the book**, which opens the draft in the reader in a new tab (`/?preview=<id>`, admins only).
A page with no picture yet says "Picture not drawn yet".

The rules behind these steps are in [docs/family-book/book-engine.md](../family-book/book-engine.md).

**Moving the stored Hanukkah book to these settings (owner, once).** Open Hanukkah in the Books view. In
**Characters and scenes**, fill in its family profile with the values in
`scripts/family/legacy-hanukkah-profile.json`, tick the lampstand box and save. Then **Publish**. Its text and pictures
stay as they are. Orders pinned to an older version keep working.

**Moving files (owner, from a computer).** `npm run book:import -- --book <id> --from <folder>` moves a book from
local folders into storage; `--dry-run` shows what would go, `--verify` reads it back, `--publish` writes the catalog entry as published (without it a new entry is a draft that readers cannot see). It moves a book in once and refuses changed files under stored names; make later changes in the admin Books view. `npm run book:pull -- <id>`
does the reverse and fills the local folders (`--version x.y.z` for an older version, `--to <folder>`, `--force` to
overwrite changed files). Both use the local file store by default (`STORE=fs`) or Azure (`STORE=azure`, with
`STORAGE_BLOB_URL` and `COSMOS_ENDPOINT`). `-- --help` lists every flag.
