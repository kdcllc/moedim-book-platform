## From a new story document to a finished book

This is the local way, for a book you have pulled with `npm run book:pull` (the admin page, [Make a book in the admin page](admin-books.md), is the other way).
Use these steps whenever the story document changes, whether it is a few edited words or a whole new
`.docx`. Only pages whose words changed get new scenes and new pictures; everything else is kept.

1. **Set up once.** `npm install`, then `cp .env.example .env` and fill in `AZURE_IMAGE_API_KEY` (the key of
   your Foundry resource; if an older `.env` has `AZURE_API_KEY=`, rename that line to `AZURE_IMAGE_API_KEY=`, the old name is no longer read) and `AZURE_CHAT_DEPLOYMENT` (your Claude deployment, default
   `claude-opus-5-5-fast`). See [Picture scenes written by Claude](book-format.md#picture-scenes-written-by-claude).
2. **Put the document in `story/`.** Keep exactly one `.odt` or `.docx` there: remove the old file when
   you switch, or the script stops and asks you to name one. You can also name a file instead:
   `npm run book -- ~/Documents/story.docx`.
3. **Preview the pages.** `npm run book -- --dry-run` writes nothing. It shows how the story is cut
   into pages (`unchanged`, `EDITED`, `NEW`), which old pages are gone, which picture files are no
   longer used and which glossary words are no longer in the story. If the pages are cut in the wrong
   places, add page breaks to the document (see [How pages are made](book-format.md#how-pages-are-made)) and run it
   again.
4. **Add new characters and places first.** Claude can only put people and places in a scene if they
   are in `cast` in `public/book/book.json`. If the new story brings in someone new, add a short fixed
   description to `cast` before the next step, so every picture of them looks the same.
5. **Rebuild the book and write the scenes.** `npm run book` writes `public/book/book.json`, then Claude
   writes a title and scene for each new page and checks the scenes of edited pages. If a page fails,
   run `npm run prompts` again: it only does the pages that still need it.
6. **Read the new scenes and fill in the rest.** Look at every new page in `book.json`: its `title`,
   `image.prompt`, `image.alt` and `image.cast`. Edit any you do not like. New pages have no
   `references` ("Read it yourself" links) and the glossary is not extended; add those by hand. The
   cover (page 0) keeps its picture; the book's title comes from a Title paragraph in the document if
   there is one.
7. **Check the book.** `npm run validate`. It must say `OK`. It fails a picture or coloring page that a page uses and that is over 400 KB (see step 8). Warnings list pages that still have no
   scene, a placeholder title (ending in `…`), or words that changed after their scene was written.
8. **Make the pictures.** `npm run images`, or just the pages the scene writer printed:
   `npm run images -- --pages 3,8,19`. Pictures and coloring pages that already exist are skipped, and
   pages with new or rewritten scenes have new file names, so only those are drawn (about 20 seconds
   a page). The script saves each full-size picture in `art/images/` or `art/coloring/` and runs
   `npm run art:copies`, which makes the reader copy (400 KB or less) in `public/images/` or
   `public/coloring/`; the app shows the reader copies. Look at every new picture and coloring page; to
   redo one, adjust its scene and run `npm run images -- --pages N --force` (do not just delete a file in
   `art/`). A full-size picture you drop into `public/` by hand becomes the full-size one in `art/` the next
   time `npm run art:copies` runs.
9. **Check and build.** `npm run validate`, then `npm run test:all`. Delete the picture files
   the report listed as no longer used if you like (it names both the `public/` copy and the `art/`
   full-size file of each). The local folders are git-ignored, so nothing here is committed. To publish the result,
   `npm run book:import` moves a book into storage once (`--publish` makes it visible to readers); it refuses changed
   files under stored names, so make later changes in the admin Books view. This does not touch the Hanukkah site, which is frozen (see [docs/hanukkah-site.md](../hanukkah-site.md)).

**Raise the version only when a file name stayed the same.** New pictures under new file names show up
on their own. If you used `--force` to redraw a picture under its old name, or changed `imageStyle` and
redrew everything, run `npm version patch --no-git-tag-version` before you push; see
[Version and cache reset](versions.md#version-and-cache-reset).

**Redrawing every picture with the same story.** To get new scenes for every page, run
`npm run prompts -- --review` (Claude rewrites only the scenes that no longer fit) or list the pages
with `--pages`. To redraw all pictures from the current scenes, run `npm run images -- --force` and
raise the version.
