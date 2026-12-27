---
name: generate-images
description: Generate the Maccabees book's watercolor pictures and coloring pages with scripts/generate-images.sh, which calls the user's Azure image deployment using the prompts, cast and styles in public/book/book.json, then review the results and validate the book. Use when asked to make, generate, redo or fix images or coloring pages.
---

# Generate page images

`scripts/generate-images.sh` (also `npm run images`) works on a pulled book (`npm run book:pull -- <id>` fills the git-ignored `public/` and `art/` folders; books live in storage). Pictures for a book made in the admin Books view are made there, not by this script. It reads `public/book/book.json` and, for each page,
builds the prompt from `imageStyle` or `coloringStyle` + the page's `image.cast` descriptions + the
page's scene. It saves each page's `image.file` and `coloring.file` as a full-size picture in
`art/<dir>/<file>` (for example `art/images/pNN.jpg`, or `pNN-<code>.jpg` for pages from `npm run book`),
skips files that already exist in `art/` and pages with no `image.prompt`, and stays under the deployment's
requests-per-minute limit. It runs `scripts/art-copies.mjs` (`npm run art:copies`) before it starts (not on --dry-run) and after a
batch that made a picture, so `public/<dir>/<file>` gets the reader copy of 400 KB or less that the app uses. Settings are in the docs/guide/images.md section
"Making the images".

## Another catalog book

Hanukkah is the default. For another book `<id>` add `--book <id>` (or set `BOOK_ID=<id>`; the flag wins):
the script then reads `public/books/<id>/book.json`, saves full-size pictures in `art/books/<id>/images` and
`art/books/<id>/coloring`, and the reader copies go to `public/books/<id>/`. `npm run art:copies`,
`npm run art:lampstand` and `npm run validate` take `--book <id>` as well, for example
`./scripts/generate-images.sh --book <id> --dry-run`.

## Before starting

- `AZURE_IMAGE_ENDPOINT` (`https://<your-resource>.cognitiveservices.azure.com`, no default; in `.env` or the
  environment) must be set, alongside `AZURE_IMAGE_API_KEY`. The script stops with a message naming it if not.
- `AZURE_IMAGE_API_KEY` must be set in the environment the script runs in. If it is not, ask the user to
  export it in their own terminal (or run the script themselves). Never ask them to paste the key into
  the chat, never print it, never write it to a file.
- The script needs `bash`, `curl`, `jq`, `base64` and `node`.
- Run `npm run validate` and fix any prompt `PROBLEM` first. If a page has no real prompt, use the
  **add-page** skill.
- Every request costs the user money. Check the prompts with `--dry-run` before a large batch, and do
  not use `--force` on pages the user did not ask to redo.

## Run

```bash
./scripts/generate-images.sh --dry-run            # print every prompt, call nothing
./scripts/generate-images.sh --pages 3            # one page: picture and coloring page
./scripts/generate-images.sh --pages 3 --only coloring --force   # redo one file
./scripts/generate-images.sh                      # everything still missing
```

Work one page at a time unless the user asks for the whole book; the whole book takes about 5 minutes.
If the script reports HTTP 401, retry with `AZURE_AUTH=api-key`. If it reports a refused prompt, soften
that page's `image.prompt` (no war or harm words; add "peaceful, no one is hurt"; move armies into the
distance), run `npm run validate`, and rerun that page.

## Review

Look at each new file yourself with Read (the full-size file in `art/`, or its reader copy). Check it against the page's text and `image.alt`, and that:

- the characters look like they do on earlier pages (same `cast` description);
- the Temple lampstand has seven branches (`npm run art:lampstand` counts them, see below); a modern Hanukkah menorah has nine (eight in a row plus a raised shamash);
- every statue is fully covered, draped or robed from neck to feet;
- soldiers are Seleucid Greeks, not Romans; Antiochus wears a diadem, not a medieval crown;
- no one is hurt, and there is no text or lettering in the picture;
- coloring pages have bold closed outlines, no gray or shading, and faces big enough to color.

To fix a picture, edit that page's `image.prompt` (or `coloring.prompt`, or the `cast` description if a
character is wrong everywhere) and rerun with `--pages N --force` (never delete an `art/` file to redraw: with its public copy left behind,
`npm run art:copies` fails and the script will not start). At most two retries per image, then
show the user and let them decide.

### Lampstand check

After the pictures of pages whose scene names the Temple lampstand or menorah are made, count its branches with Claude
(`expectsLampstand` picks the pages). Run it with `--dry-run` first (lists the files, calls nothing), then for the pages just made:

```bash
npm run art:lampstand -- --dry-run --pages 3,7
npm run art:lampstand -- --pages 3,7        # needs the Foundry key, AZURE_IMAGE_API_KEY and AZURE_IMAGE_ENDPOINT in .env or the environment
```

A file with the wrong count is redrawn once and checked again (`--no-redo` only checks). A line ending in "a person looks"
(exit 1) means it is still wrong: show the user the picture and decide with them (edit that page's prompt and rerun, or accept it).
The checker's Claude calls are capped at `LAMPSTAND_SPEND_CAP` (default 5 USD).
When a picture was replaced, raise the version: `npm version patch --no-git-tag-version`.

## After the batch

```bash
npm run validate
npm run build
```

`npm run validate` also fails a used picture over the 400 KB budget (run `npm run art:copies`). The folders are
git-ignored: nothing is committed. `book:import` moves a book into storage once and refuses changed files under stored names, so make later changes in the admin Books view, not by re-importing.

Report the pages done, the images that needed retries or still need the user's eye, and suggest
`npm run dev` to read the book. A picture saved under a new file name needs nothing more. A picture or coloring page that **replaces** an existing file is cached on readers' devices, so raise the app version (`npm version patch --no-git-tag-version`) before deploying; see docs/guide/versions.md ("Version and cache reset").
