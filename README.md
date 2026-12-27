# moedim.dev book platform

A small publishing platform for Messianic Jewish books: from manuscript help, through generated art, to a
hosted reader and a print PDF. The first release is a free friends-and-family MVP; there are no payments.

**What exists today**

- **The Story of Hanukkah**, the MVP book: a swipeable, installable picture book (PWA) built with
  **Vite + TypeScript**, with one picture and one coloring page per page, read-aloud, offline reading and a
  print PDF.
- **The family-book add-on**: a wizard and a hosted API (Azure Functions) that make one family's personalized
  version of the book, with a read-only share link.
- **Next**: a Purim book. Plans, phases and open questions are in [ROADMAP.md](ROADMAP.md).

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

## Quick start

```bash
npm install
cp .env.example .env                # then fill in your key and model names; .env stays out of git
npm run book:pull -- hanukkah       # needs a stored book: set STORE=azure, STORAGE_BLOB_URL, COSMOS_ENDPOINT (after api:install and az login)
npm run book                        # story document -> book.json, with picture scenes written by Claude (needs your document in story/)
npm run images                      # makes every picture and coloring page (about 5 minutes)
npm run dev                         # http://localhost:5173
npm run validate                    # check the book
npm run build                       # type-check the app and the tests, then build to dist/
npm run preview                     # serve dist/ (service worker active here, not in dev)
npm test                            # unit tests (Vitest)
npm run test:e2e                    # browser tests (Playwright); preview on port 4173, wizard on 5174 (stop your own vite there first, or set E2E_PREVIEW_PORT and E2E_DEV_PORT)
npm run test:all                    # validate + build + all tests, including the hosted API's
npm run api:install                 # once on a fresh clone: installs api/ (needed by api:build, api:test, api:dev, api:azurite and test:all)
npm run api:build                   # type-check and build the hosted API (api/)
npm run api:test                    # type-check the API tests, then run them (Vitest)
npm run api:dev                     # build and start the Functions host (needs Azurite and the Foundry mock)
npm run api:mock-foundry            # local stand-in for Foundry (no keys, no spend)
npm run api:azurite                 # local Azure storage emulator
```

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
   each main character and approve it. For a book families may personalize, also fill in the family profile. The step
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

The rules behind these steps are in [docs/family-book/book-engine.md](docs/family-book/book-engine.md).

**Moving files (owner, from a computer).** `npm run book:import -- --book <id> --from <folder>` moves a book from
local folders into storage; `--dry-run` shows what would go, `--verify` reads it back, `--publish` writes the catalog entry as published (without it a new entry is a draft that readers cannot see). It moves a book in once and refuses changed files under stored names; make later changes in the admin Books view. `npm run book:pull -- <id>`
does the reverse and fills the local folders (`--version x.y.z` for an older version, `--to <folder>`, `--force` to
overwrite changed files). Both use the local file store by default (`STORE=fs`) or Azure (`STORE=azure`, with
`STORAGE_BLOB_URL` and `COSMOS_ENDPOINT`). `-- --help` lists every flag.

## From a new story document to a finished book

This is the local way, for a book you have pulled with `npm run book:pull` (the admin page above is the other way).
Use these steps whenever the story document changes, whether it is a few edited words or a whole new
`.docx`. Only pages whose words changed get new scenes and new pictures; everything else is kept.

1. **Set up once.** `npm install`, then `cp .env.example .env` and fill in `AZURE_IMAGE_API_KEY` (the key of
   your Foundry resource; if an older `.env` has `AZURE_API_KEY=`, rename that line to `AZURE_IMAGE_API_KEY=`, the old name is no longer read) and `AZURE_CHAT_DEPLOYMENT` (your Claude deployment, default
   `claude-opus-5-5-fast`). See [Picture scenes written by Claude](#picture-scenes-written-by-claude).
2. **Put the document in `story/`.** Keep exactly one `.odt` or `.docx` there: remove the old file when
   you switch, or the script stops and asks you to name one. You can also name a file instead:
   `npm run book -- ~/Documents/story.docx`.
3. **Preview the pages.** `npm run book -- --dry-run` writes nothing. It shows how the story is cut
   into pages (`unchanged`, `EDITED`, `NEW`), which old pages are gone, which picture files are no
   longer used and which glossary words are no longer in the story. If the pages are cut in the wrong
   places, add page breaks to the document (see [How pages are made](#how-pages-are-made)) and run it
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
   files under stored names, so make later changes in the admin Books view. This does not touch the Hanukkah site, which is frozen (see [docs/hanukkah-site.md](docs/hanukkah-site.md)).

**Raise the version only when a file name stayed the same.** New pictures under new file names show up
on their own. If you used `--force` to redraw a picture under its old name, or changed `imageStyle` and
redrew everything, run `npm version patch --no-git-tag-version` before you push; see
[Version and cache reset](#version-and-cache-reset).

**Redrawing every picture with the same story.** To get new scenes for every page, run
`npm run prompts -- --review` (Claude rewrites only the scenes that no longer fit) or list the pages
with `--pages`. To redraw all pictures from the current scenes, run `npm run images -- --force` and
raise the version.

## The story

The story is written in a normal document in `story/` (LibreOffice `.odt` or Word `.docx`). The app
reads `public/book/book.json`, which `npm run book` builds from that document.

```bash
npm run book -- --dry-run     # see what would change; writes nothing
npm run book                  # rebuild public/book/book.json and write scenes for new pages
npm run images                # make pictures for new pages only
```

`npm run book` uses the one `.odt` or `.docx` in `story/`, or a file you name:
`npm run book -- ~/Documents/story.odt`.

#### How pages are made

- Each paragraph starts a new page. A long paragraph is split at sentence ends into pages of about the
  same length, at most about 90 words (change with `--max-words 80`).
- To decide the pages yourself, put manual page breaks in the document (Ctrl+Enter in LibreOffice or
  Word), or a line containing only `---`. Once the document has any page break, the script splits
  only at your breaks.
- A heading starts a new page and becomes its title. A line `Q&A:` starts the questions page.
- The words are copied exactly as written. Only extra spaces are removed.

#### What is kept

The script keeps everything you set up in `book.json`: the title, the art style, the characters, the
glossary and the links. Each new page is matched to the old page with the most similar words, and keeps
that page's title, picture scene, references and picture files. The report marks every page
`unchanged`, `EDITED` (some words changed) or `NEW`. It also lists picture files that no page uses any
more, and glossary words that are no longer in the story. It never deletes anything.

### Picture scenes written by Claude

After rebuilding `book.json`, `npm run book` asks Claude on your Microsoft Foundry resource to write the
picture scenes (`scripts/write-prompts.mjs`, using `@anthropic-ai/foundry-sdk`):

- **NEW pages** get a title, a scene (`image.prompt`), a one-sentence description (`image.alt`) and the
  list of characters and places in the picture (`image.cast`).
- **EDITED pages**: the model checks whether the old scene still fits the new words. If it does, nothing
  changes and the old picture stays. If not, it writes a new scene and gives the page new picture file
  names, so `npm run images` makes a new picture and the old one is never shown with the wrong words.
- Unchanged pages are left alone. Each scene remembers which words it was written for
  (`image.forText`), so the scripts can tell when the words change later.

The model sees the whole story, the page's words, the scenes on the pages around it, the `cast` list and
the rules in `promptRules` in `book.json` (historical accuracy, gentle pictures for children, Yeshua
never shown face-on, no writing in pictures…). Edit `promptRules` to change how scenes are written.
The script checks every answer (known characters, sensible length, no words that image models refuse)
and asks again once if something is wrong.

Always read the new scenes before making pictures: the model can still misjudge.

```bash
npm run prompts                    # write or check scenes that need it (npm run book does this for you)
npm run prompts -- --dry-run       # list which pages need it, call nothing
npm run prompts -- --review        # ask the model to check EVERY page's scene against its words
npm run prompts -- --pages 4,13    # write new scenes for these pages anyway
npm run book -- --no-prompts       # rebuild book.json without calling the model
```

Settings go in `.env` (copy `.env.example`):

| Setting | What it is |
| --- | --- |
| `AZURE_IMAGE_API_KEY` | Your Foundry resource key (used for pictures, and for Claude unless the next one is set) |
| `ANTHROPIC_FOUNDRY_API_KEY` | Optional: a separate key for Claude |
| `AZURE_CHAT_DEPLOYMENT` | Your Claude deployment name. Default `claude-opus-5-5-fast` (fast mode is its own deployment in Foundry; no other setting needed) |
| `ANTHROPIC_FOUNDRY_RESOURCE` | Required: your Foundry resource name, `<your-resource>`. The script calls `https://<your-resource>.services.ai.azure.com/anthropic/` |
| `ANTHROPIC_FOUNDRY_BASE_URL` | Optional: the full base URL instead of the resource name |
| `AZURE_CHAT_FALLBACK_DEPLOYMENT` | Optional: a second Claude deployment (for example `claude-opus-4-8`), tried when the first declines a page or stays busy |

The answer comes back as JSON that must match a fixed schema (structured outputs), so it is never
malformed. A 401 means the key does not belong to that resource; a 404 means the deployment name is wrong.

If no key is set, `npm run book` still rebuilds `book.json` and tells you which pages need scenes.

### Page titles and links

- `title` / `subtitle`: the book's name on the cover and top bar.
- Each page's `title` shows in the contents list and above the text. Set `"showPageTitles": false` to
  hide it above the text.
- `glossary`: words that get a dotted underline; tapping one shows its meaning. The story text is not changed.
- `references`: the "Read it yourself" links under each page (1 and 2 Maccabees, Daniel, John).

## Making the images

```bash
./scripts/generate-images.sh                  # everything still missing
./scripts/generate-images.sh --dry-run        # print every prompt, call nothing
./scripts/generate-images.sh --only pictures  # or: --only coloring
./scripts/generate-images.sh --pages 7 --force    # redo page 7
```

The script calls your Azure deployment with `curl`, the same request as the Foundry sample. For each page
it builds the prompt from three parts of `book.json`:

1. `imageStyle` (or `coloringStyle` for coloring pages): the look of the whole book.
2. `cast`: fixed descriptions of the people and places (Judah, Mattathias, King Antiochus, the Temple…).
   Each page lists which ones appear in `image.cast`. Repeating the same description on every page is
   what keeps the characters looking alike.
3. `image.prompt`: the scene on that page.

Each page's files are named in `book.json` (`image.file` and `coloring.file`): for example
`public/images/p07.jpg` and `public/coloring/p07.png`, or `p07-3fa2c1.jpg` for pages that `npm run book`
or `npm run prompts` gave a new scene.
The script writes each new full-size picture to `art/images/` or `art/coloring/` (git-ignored, never deployed),
then runs `npm run art:copies` (before the first picture, and after a batch that made one), which makes the
reader copy of 400 KB or less in `public/images/` or `public/coloring/`. `art/reader-copies.json` records
the copies. `npm run art:copies` (`npm run art:copies -- --dry-run` writes nothing; `-- --root <dir>` works on another folder) moves a full-size picture found
in `public/` into `art/` and writes its reader copy; a picture a page uses that is not made yet is listed
and skipped; a file you dropped into `public/` by hand becomes the new full-size picture; files no page
uses are never touched. `npm run validate` fails a used picture over 400 KB.
Pages that already have a file in `art/` are skipped, so you can stop and re-run at any time. To redraw a
picture use `--force`; if you delete an `art/` file while its public copy stays, `npm run art:copies`
fails and the script will not start.
Pages without a scene (`image.prompt`) are skipped too.
`npm run art:lampstand` checks the pictures and coloring pages whose prompt names the menorah (a vision call counts its branches; one redraw for a wrong count). `-- --dry-run` calls nothing and needs no key; other flags: `--pages`, `--only pictures|coloring`, `--no-redo`, `--book`. The spend cap is `LAMPSTAND_SPEND_CAP` (default 5, in USD); the exit code is 0, 1 or 2 (see the script header).
The script waits 7 seconds between requests to stay under 10 requests per minute, and waits longer and
retries if Azure says it is busy.

To change a picture: edit that page's `image.prompt` (or a `cast` description), then run with
`--pages N --force`. To change the look of the whole book: edit `imageStyle` and run with `--force`.

Settings (environment variables, or a `.env` file in the project folder):

| Variable | Default |
| --- | --- |
| `AZURE_IMAGE_API_KEY` | (required; can live in `.env`) |
| `AZURE_IMAGE_ENDPOINT` | (required) `https://<your-resource>.cognitiveservices.azure.com` |
| `AZURE_IMAGE_DEPLOYMENT` | `gpt-image-2.5-sunburst` |
| `AZURE_IMAGE_API_VERSION` | `2024-02-01` |
| `AZURE_AUTH` | `bearer`; set to `api-key` if you get HTTP 401 |
| `IMAGE_SIZE` | `1024x1536` (portrait) |
| `IMAGE_QUALITY` | `medium` (`low` is cheaper for drafts, `high` for the final book) |
| `REQUESTS_PER_MINUTE` | `10` |

Needs `bash`, `curl`, `jq`, `base64` and `node` (on Windows use WSL or Git Bash).

## Family book feasibility test (Phase 0)

Phase 0 checks, with a made-up family and a small budget, whether the image deployment and Claude can
make personalized pages. Three scripts, run in this order:

```bash
npm run family:fixtures -- --dry-run   # plan only; then run without --dry-run: makes the test family images
npm run family:probe -- --dry-run      # Claude vision checks and image-edit probes
npm run family:pages -- --dry-run      # 3 personalized pages per mode
```

Every script has `--dry-run` (prints the planned calls and the estimated cost, calls nothing, writes
nothing) and `--help`. Run the dry run first. Without it the scripts make live, paid calls, and stop
before a call would pass `FAMILY_SPEND_CAP` (default `15`, in USD). `FAMILY_TEST_DIR` (default
`family-test`) is where the output goes. Both are in `.env.example`. The output is git-ignored and never
committed. The findings are written up in `docs/family-book/phase-0-report.md`. Details, data files and
settings: [scripts/family/README.md](scripts/family/README.md). Nothing here edits `book.json`. The
unit tests (`tests/unit/family-*.test.ts`) run in `npm test`.

## Make a family's book (Phase 1a)

`npm run family-book` makes one family's personalized book from a folder you prepare:

```
my-family/
  family.json          who is in the book, and "consent": true
  photos/<id>/         1 to 3 photos for each person (up to 5 MB each)
```

`family.json` lists 1 to 8 people (`id`, `name`, `role`, `ageGroup`, optional `mode`) and may have a
`titleLine` (up to 80 characters), a `dedication` (up to 300) and an `orderId`. `"consent": true` is
required: the script does not run without it.

```bash
npm run family-book -- my-family --dry-run                   # check the folder, print the plan and the cost; calls and writes nothing
npm run family-book -- my-family                             # make the whole book
npm run family-book -- my-family --stop-after descriptions   # pause to edit descriptions.json (or: --stop-after sheets)
npm run family-book -- my-family --redo pages=4,14           # draw only these pages again
npm run family-book -- my-family --cap 30                    # raise the spend cap for this order
```

Run the dry run first. A run stops before a call would pass the spend cap: `--cap`, else
`FAMILY_ORDER_CAP` (default `20`, in USD; it is in `.env.example`). To continue after a stop, run the command the script prints (it adds `--order-id <id>`, leaves out `--stop-after` and, after a spend-cap stop, raises `--cap`);
every step reuses what is already made. Other options: `--order-id`, `--redo <steps>`, `--quality`; see
`--help`.

The finished book is written to `public/orders/<id>/` (`book.json`, `images/`, `coloring/`). The photo
checks, descriptions, character sheets, plan, scenes and cost log stay in `orders-work/<id>/` (the photos stay in your folder). Both folders are
git-ignored, and the script runs the order validator, then builds the PDF (step H) when the book is valid. To read the book, run `npm run dev` and
open `http://localhost:5173/?order=<id>`. It shows the title line on the cover and the dedication page, and
remembers the reading position for each order (a share link keeps its own). Order books are not saved for offline reading, and neither are books opened through a share link.

The full-size pictures are kept in `orders-work/<id>/images/` and `orders-work/<id>/coloring/`. After the
pictures are drawn, `family-book` writes a reader copy of each (up to 400 KB; pages `.jpg`, coloring pages
`.png`) into `public/orders/<id>/`, and the order book points at the reader copies. An order made before
Phase 1b is moved over on its next run: its full-size pictures go to `orders-work/<id>/` and nothing is
drawn again. Every picture that can move is moved; then one error lists each picture whose reader copy
would replace a picture that has not moved. That error comes back on every run until you move or rename
the colliding file in `public/orders/<id>/images|coloring/`. The dry run's "Would move N picture(s) to
full-size masters" count also counts pictures the real run will refuse. The validator fails an order picture over 400 KB.

If a key is missing, the run goes on with the results already saved and stops only at the first step that
needs a call (`stopped: missing key`, exit 1, `state.json` written); with everything saved it finishes, PDF
included, without keys. If only the PDF fails, the book stays assembled and valid, the run exits 1 and
prints the retry command `npm run book-pdf -- --order <id>`.

Every family picture hides one little Maccabee mouse (a small cartoon mouse in a Judean tunic with a tiny shield). When
the quality check finds it, the order book's page has `"hiddenMouse": { "hint": "under the bench near the window" }`
(a non-empty hint of at most 160 characters), and the reader shows "Can you find the hidden Maccabee mouse?" under the
picture with a "Need a hint?" disclosure. The hint is not read aloud. `hiddenMouse` is allowed only in order books, on a
page whose picture was drawn for the family; the foundation book never has it. The hiding spot is picked in code for each
page (an edge or corner, never the centre, behind a small object, and neighbouring pages never use the same region), and the
mouse is small and partly hidden, so it is harder to find. Details: `scripts/family/README.md`.

To check one order: `node scripts/validate-book.mjs --order <id>`. `npm run validate` also checks every
`public/orders/*/book.json` it finds, and prints the same as before when there are none.

Order books are never published: `npm run build` drops `dist/orders` and the service worker never caches
`/orders/` (it also leaves `/api/`, `/.auth/`, `/create`, `/create.html`, `/signed-out.html`, `/sign-in.html`, `/admin` and `/admin.html` to the network). The live test run and what it found are in
[docs/family-book/phase-1a-report.md](docs/family-book/phase-1a-report.md).

## Make a book in the browser (test)

A browser wizard walks one person through making a family book. It is for testing and runs only on your
computer: start `npm run dev` and open `http://localhost:5173/create.html`. The default build does not include
it, and its local API (`scripts/create-api/`) answers only to localhost.

The same routes also exist as a hosted API in `api/` (Azure Functions, Phase 2a). It needs a signed-in user and keeps
each order private to its owner, except for a share link the owner makes (below). The dev site is live and shared with family and friends as a free preview; the API also runs
locally against mocks, and the dev environment is described in Terraform. `VITE_CREATE=1 npm run build` also builds `create.html` and `admin.html` (for the dev site only). When the
hosted API answers 401, the wizard shows one sign-in panel (free account, any email address, no password, a 6-digit code by email) whose button "Sign in or create a free account" opens the site's own sign-in page, `/sign-in.html?next=<the page you were on>`. That page asks for an email address and has the API email a code (`POST /api/auth/start`), then takes the code (`POST /api/auth/verify`) and goes back to `next` (only a path on the same site, else `/create.html`). The reader's sign-in notice, the admin page and the signed-out page link to the same page. A first sign-in makes the free account. A person with no name saved yet is then asked, once, for "About you" (name, how they heard of us, congregation or city, and whether to get email about new books); the wizard's "Your details" link opens it again (`/sign-in.html?about=1`). At `verify` the API sets the session cookie `__Host-fb_session`; the wizard and the admin page show "Signed in as … · Sign out" from `GET /api/auth/me`, and Sign out calls `POST /api/auth/logout` and lands on `/signed-out.html`. There is no outside sign-in provider: accounts, login codes and sessions live in the project's own Cosmos DB (containers `accounts`, `codes` and `sessions`; only hashes of codes and session tokens are stored). A person whose account was made under the earlier Entra sign-in is found by email (ignoring case) and keeps their userId, so they keep their books. The hosted API settings for sign-in: `SITE_URL` must be the host people use, because a changing API request (not GET or HEAD) whose `Origin` differs from it answers 403; `AUTH_SESSION_DAYS` (default 30), `AUTH_PROXY_HOPS` (default 1, which `x-forwarded-for` entry the per-IP limits count) and `AUTH_MAX_SENDS_PER_HOUR` (default 1000, the cap on sign-in emails for the whole site). The Entra leftovers (the `/api/auth/otp-send` route and its `OTP_*` settings, the FAMILYID secret names) are removed from the code; what is left for the owner (deleting the GitHub secrets and variables and the tenant's OnOtpSend extension and app registrations, one `static-web-apps` apply that clears the old auth exclusion) is in [Switching to own sign-in](resources/README.md#switching-to-own-sign-in). How to run it,
the architecture and the decisions: [docs/family-book/backend.md](docs/family-book/backend.md).
The sign-in code email is sent by the API from noreply@moedim.dev (stack `resources/communication/`; owner setup: [Sign-in emails from noreply@moedim.dev (manual)](resources/README.md#sign-in-emails-from-noreplymoedimdev-manual)).

The steps are: start and consent, family, photos (each is made smaller in the browser, up to 1600 px, and
loses its EXIF data; or "Crop from a family photo": add one group photo, draw a box around each person, and each crop becomes
that person's next photo, up to 3), descriptions, characters (3 redraws for each person), title and dedication, a cost
summary (no payment is taken), progress, review (2 page redraws) and delivery (a link to read the book, the PDF,
"Share with family" (create a read-only link, copy it, make a new link, or stop sharing) and "delete everything"). The header shows "Step n of 10" as a labelled progress bar,
a "Skip to this step" button lets a keyboard user jump past the header to the step's own heading, and the describe, characters and making steps show a progress bar with real counts, a "Now" line for the current item, an estimated time left and a "Still working — last update …" line that counts the seconds since the last update. A list of all ten steps marks each one done, current or not yet: a
sidebar on wide screens (60rem and up), a sideways-scrolling strip below that. Once there is an order, a "Your book so
far" panel shows what has been made (under the list on wide screens, a collapsible block on narrow ones). The wizard's design review is in
[docs/family-book/wizard-design-review.md](docs/family-book/wizard-design-review.md).

Every step has a Help link (with a badge for replies not read yet) to the support pages at `#support`: a list of your threads, a new-message form (`#support/new`, or `#support/new/<orderId>` with a book linked) and each thread (`#support/<id>`). "Ask for help with this book" appears on the review and delivery steps and on an API error box while a book is open. The routes are in [docs/family-book/ux-api.md](docs/family-book/ux-api.md) (Support).

On the hosted site the book is free for family and friends: no payment is taken, and the cost summary still shows the
estimate ("about $X"). Each person has an allowance across all their books (default 20 USD, deleted books count). The
estimate carries `allowanceLeftUsd`; a run's cap is the smaller of the requested or book cap and what the book has spent
plus what the person has left. A run is refused with 402 when under 0.01 USD is left, and with 409 while another of the
person's books is being made. The Summary and Progress steps show the allowance text, and the production build uses
hosted wording (no developer log, no "this computer" text, friendly messages for server and network errors).

A finished hosted book opens at `/?order=<id>` on the dev site. The reader loads it through
`/api/orders/{id}/book/<path>`, which only the book's owner and admins can read; a signed-out reader sees a sign-in link (asking for the email the book was made with)
and anyone else sees "could not be found" with links to the Hanukkah book and the book maker.

The owner of a finished book can share it: `POST` and `DELETE /api/orders/{id}/share` (owner only) make and stop a link. Anyone with the link opens `/?share=<token>` without signing in; the reader loads it through the anonymous `GET /api/share/{token}/book/<path>`, the only order route that needs no sign-in. A malformed, unknown or stopped link shows "This link does not work any more". Deleting the order removes its link. Details: [docs/family-book/ux-api.md](docs/family-book/ux-api.md) (Share links).
The reader shows a "Make your own family book" link on the cover and last page of the Hanukkah book and in the contents drawer of every book, only in builds that include the wizard (the dev site, `npm run dev`, or any `VITE_CREATE=1` build). It opens the [waiting list](#waiting-list) (`/waitlist.html`), or `/create.html` once the reader finds that someone is signed in.

The admin page is `/admin.html` (also `/admin`), built only with `VITE_CREATE=1`. It is a sidebar app (a top bar with a menu button on a phone, a System, Light or Dark theme control) with seven views: Overview, People, Orders, Books, Support, Waiting list and Settings (the admin list is in Settings). The view is in the hash: `#overview` (the default), `#people`, `#orders`, `#books`, `#support`, `#waitlist`, `#settings`; an unknown hash shows a not-found page. Overview shows counts (open and unread support threads, orders in progress or failed, spend against allowance, published and draft catalog books) with a Retry on each card and a New catalog book button. Orders (`GET /api/admin/orders`) lists every order with its owner, book, status, step, spend against the cap and last update, with filter chips and a search; an order opens at `#orders/<id>` with a step timeline, Read and PDF links and its cost log. **Delete order** removes an order's files and record (not while it is being made; a finished book asks for its order id first); its spend still counts. The design system is in [docs/family-book/admin-design.md](docs/family-book/admin-design.md). It is not gated by Static Web Apps
roles: the API (`/api/admin/*`) enforces access, answering 404 to non-admins and 401 when signed out. Admins see people
and their spend, each person's books (with Open reader and Download PDF links) and each book's cost log, can set one person's cap, and edit
the settings (default per-person allowance and per-book cap) and the admin list. The owner named by `OWNER_EMAIL` is
always an admin; the other admins are stored in the database, which also holds the settings. `USER_CAP_USD` and
`FAMILY_ORDER_CAP` apply until settings are first saved, and when the settings store fails. Admins may read an order's
view, PDF, book and picture files, never the uploaded photos, and cannot change the order, except to delete it. A person's page has **Delete person**, which after you type their email erases their books, spend records, support messages, sign-ins and account (not offered for the owner, admins, yourself or an account with no email). The owner can also link a sign-in email to a person who has none (an account from the earlier sign-in that stores a name or nothing instead of an address), so their next sign-in finds their old books. The Support view lists the support threads (Open, Closed or All; open first, unread marked), opens one with the replies and internal notes, and lets an admin reply, assign it, close or reopen it, with links to the book, its PDF and the person; `#support/<id>` opens a thread directly and the list refreshes every 30 seconds while the page is visible. Under `npm run dev` the admin page has
no admin API behind it; try it with `npm run api:dev` or mocked routes. Details: [docs/family-book/backend.md](docs/family-book/backend.md).

A real run starts `scripts/family/book.mjs`, so it spends money on the pictures. The spend cap is
`FAMILY_ORDER_CAP` (read when the dry run estimates the cost), else 20 USD. The API never reads your keys;
the pipeline reads them from `.env`. To try the wizard without keys and without spending anything, start the
server in fake mode: `FAMILY_UX_FAKE=1 npm run dev` (`FAMILY_UX_ROOT` sets the folder it works in).

The wizard keeps the photos and `family.json` in `family-test/<id>/` (with a `.wizard.json` marker), the work
files in `orders-work/<id>/` (also `ux-run.log`, and `ux-run.lock` while a run is going) and the book in `public/orders/<id>/`.
All three are git-ignored. Orders made with `npm run family-book` have no marker and are not shown in the
wizard. Support threads from the local API go to `family-test/.support/`. "Delete everything" removes only those three folders of a wizard order and leaves its support threads. The API routes are in
[docs/family-book/ux-api.md](docs/family-book/ux-api.md).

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
unused files in `<print-dir>/pictures` that are named like the builder's own cache files are removed. The test runs are in [docs/family-book/phase-1b-report.md](docs/family-book/phase-1b-report.md).

## Waiting list

Builds with the wizard (the dev site and `npm run dev`) ask visitors to join a waiting list for the 2027 personalized
books. The form is on the home page and on `/waitlist.html`: first an email address and "I am 18 or older", saved at
once, then nine questions that can be skipped. The page says how to leave the list (the `VITE_CONTACT_EMAIL` address
when the build has one, otherwise by asking the person who shared the page to tell us). The links `?v=` and `?list=` accept only listed values.

Admins see visits, sign-ups, conversion and the answers at `/admin.html#waitlist`, download them as CSV and delete
entries. Spec: [docs/family-book/waitlist.md](docs/family-book/waitlist.md). Routes, limits and stored data:
[docs/family-book/ux-api.md](docs/family-book/ux-api.md) (Waiting list).

## Reading the book

- **Turning pages:** swipe, or use the arrow keys (also PageUp/PageDown; Home and End jump to the first
  and last page). The previous and next page buttons at the sides show everywhere; on touch screens they are
  smaller and see-through, for readers who do not swipe. The **Contents** button (three lines, top left) opens
  the contents drawer. Screen readers hear "Page 3 of 20: title" on each page turn. In an order book with a
  dedication, the dedication shows "Dedication" (it has no number), and the story pages keep their numbers, which match the PDF.
- **Pictures:** each page shows its whole picture, never cropped, scaled to fit the screen. Where the picture does
  not fill its frame, a soft blurred copy of it fills the space around it. On a phone the picture leaves room for
  the page title to show below it; scroll down to read. On a wide screen the book opens: the picture is on the
  left page and the words on the right. If a picture cannot load, no broken picture shows.
- **Color:** on every page that has a coloring page (all but the cover), the **Color** button in the bottom bar opens it with
  **Download**, **Print** and **Close** buttons. After printing, the sheet closes and focus goes back to
  **Color**. Turning the page also closes it. If the picture can't be loaded (offline and not saved),
  the sheet says so and turns off Download and Print. On a phone held sideways the picture is smaller,
  so the buttons stay in view.
- **Read aloud:** the speaker button reads the page; the settings button next to it opens "Read aloud"
  with the voice list and "Hear this voice". Voices "On this device" come first. "Online voices (need
  internet)" are marked "(needs internet)", and online voices send the page text to your browser's speech
  service.
- **Online voice not available:** the device voice reads instead and a short note says "Online voice not
  available, using device voice" (not over an open coloring sheet). While an online voice reads, the app
  pauses and resumes it every 10 seconds, because Chrome stops online voices after about 15 seconds
  otherwise. The speaker button always stops the reading, even when a voice has stalled.
- **Speed:** Slow, Normal or Fast. The voice and speed are remembered on the device.
- **Offline:** "Save the whole book for offline reading" is at the bottom of the contents drawer (not for order or share books).
- **Other books:** `/?book=<id>` opens a book from the catalog; an unknown id shows a not-found page. Each
  book remembers its own page. On the dev site (`VITE_CREATE=1` build) and in `npm run dev` the contents drawer
  has a link to the library, `/library.html`: the published books, no sign-in. In those builds `/` is the home page
  (the waiting list, then "Read a book now" with the published books; a signed-in person also gets "Make a book") unless
  the address names a book, order, share or preview, or a page (`#p=`); the library's "Home" link goes there. Admins make books and edit catalog
  entries in the Books view of `/admin.html` (see "Make a book in the admin page"). The catalog starts empty: there is no seed; an
  existing book is moved in with `npm run book:import`.
- **Search engines:** every published catalog book has its own page at `/books/<id>` (text, cover, Open Graph tags, JSON-LD) and `/sitemap.xml` lists the library and every book; both come from the API, so publishing needs no deploy. `/robots.txt` keeps private paths out (the deploy adds the Sitemap line from the `SITE_URL` variable). Family and shared books (`?order=`, `?share=`) are marked `noindex`. Owner step (optional): add `<site>/sitemap.xml` in Google Search Console and Bing Webmaster Tools. Contract: `docs/family-book/ux-api.md`, "Site pages".
- **Theme:** the reader, library, wizard, sign-in, signed-out and admin pages each have a **Theme** control: System
  (the default), Light or Dark. The choice is remembered on the device.
- **Keyboard:** the first Tab stop is a "Skip to the story" link.
- **Version and publisher:** the cover says "Published by moedim.dev"; the foot of the contents drawer
  shows the version ("Version 1.2.0 · Published by moedim.dev"). When a new version is published, a
  note offers to reload the book.

## Version and cache reset

There are two versions. A book's own version is `"version"` in its `book.json`; Publish sets it (first `1.0.0`, then the
patch number, or the minor when asked), each published version is kept unchanged, and readers see it at the foot of
the contents drawer ("Version 1.2.0 · Published by moedim.dev"). Never edit it by hand. The app's version is
`"version"` in `package.json`. The build writes it into the service worker, where it names the offline caches
(`maccabees-shell-<version>` and `maccabees-content-<version>`); a saved book is refreshed when the book's own version
changes. Another book keeps its own content cache, `book-<id>-content-<version>`.

**Every pull request gets a new version number.** The workflow's "Create the new version" job checks
whether the pull request already raised the version above `main`. If not, it runs
`npm version patch --no-git-tag-version` and pushes a "Version x.y.z" commit to the pull request branch;
the build then uses that commit. `main` no longer publishes the Hanukkah site, but the dev site built from it uses this version for its offline caches. The frozen site keeps its own version. Pull requests from forks cannot be pushed to: raise the
version there by hand. To choose a bigger step yourself, run it before you open the pull request:

```bash
npm version minor --no-git-tag-version   # 1.2.0 -> 1.3.0 (package.json and package-lock.json)
git commit -am "Version 1.3.0" && git push
```

**What a device does with a new app version.** The new service worker takes over at once and deletes the
caches of every older version, so replaced pictures, coloring pages, `index.html` and the icons are
fetched again. An open book checks for a new version when it opens, when it comes back into view and
every 30 minutes; when one has taken over it shows "This book was updated to version x.y.z." with a
**Reload** button, and reloads by itself the next time the reader leaves the page. If the book had been
saved with "Save the whole book for offline reading", the app saves it again for the new version in the
background.

Text changes in `book.json` and new image files are fetched fresh whenever the device is online, even
without a new version.

Family order books are never part of a version: `npm run build` drops `dist/orders`, and the service
worker never caches anything under `/orders/`. The service worker also leaves `/api/`, `/.auth/`, `/create`,
`/create.html`, `/signed-out.html`, `/sign-in.html`, `/admin` and `/admin.html` to the network.

## Project layout

```
index.html                    page shell (Vite entry)
create.html                   page shell of the family book wizard (dev; built only with VITE_CREATE=1)
admin.html                    page shell of the admin page (built only with VITE_CREATE=1)
waitlist.html                 page shell of the waiting-list page (built only with VITE_CREATE=1)
sign-in.html                  public sign-in page of the dev site (built only with VITE_CREATE=1)
signed-out.html               page shown after signing out (built only with VITE_CREATE=1)
src/main.ts                   reader: swiping, contents, read aloud and its settings, coloring sheet, offline
src/data.ts                   loads book.json, remembers the page, the read-aloud settings and the saved version
src/pageView.ts               builds one page
src/readAloud.ts              read-aloud settings: saved choices, device and online voices, speed, voice fallback
src/coloring.ts               coloring page download and print
src/links.ts                  turns "1 Maccabees 4:36" into a link to the text online
src/sign-in.ts                the public sign-in page
src/account-help.ts           sign-in wording and buttons shared by the sign-in page, the wizard panel and the reader notice
src/types.ts                  the book.json format
src/books.ts                  finds a book's files and cache by id (/?book=<id>)
src/library/                  the library page (library.html)
src/home/                     the home page of builds with the wizard (waiting list, then the published books)
src/waitlist/                 the waiting-list form and the waitlist.html page
src/create/                   the family book wizard (steps, API types, hosted wording)
src/admin/                    the admin page (main.ts, shell.ts, router.ts, ui.ts, views/ with the book steps, catalog.ts, book-checklist.ts, api.ts, admin.css; dev site build)
tests/fixtures/books/hanukkah/ the small test copy of Hanukkah (book.json and tiny placeholder pictures) used by tests and CI
public/book/, public/books/<id>/, public/images/, public/coloring/, art/   a book's local files; git-ignored, filled by npm run book:pull
story/                        your story document (.odt or .docx) that npm run book reads (git-ignored)
scripts/build-book.mjs        story document -> book.json (then runs write-prompts)
scripts/write-prompts.mjs     picture scenes written by Claude on Foundry
scripts/book-utils.mjs        shared helpers for the book scripts
scripts/book-paths.mjs        where each book's local files live (the --book flag)
scripts/books/                book:import and book:pull (move a book between local folders and storage)
scripts/engine/               the book engine's text and picture steps (run by the hosted API for the admin Books view)
scripts/version-is-newer.mjs  compares two versions (used by CI)
scripts/generate-images.sh    pictures and coloring pages from your Azure model (saves to art/ of a pulled book)
scripts/art-copies.mjs        makes the reader copies in public/ from art/ (npm run art:copies; a pulled book)
scripts/validate-book.mjs     book checker
scripts/check-lampstand.mjs   checks the menorah (lampstand) in book pictures and coloring pages (npm run art:lampstand)
scripts/family/               family book scripts (the Phase 0 feasibility scripts and the Phase 1a/1b family-book command, with step H) and their README
scripts/create-api/           the wizard's local API (Vite dev server plugin, runner, fake runner)
api/                          the hosted API (Azure Functions v4, Phase 2a): src/core (handler, auth, admin, support, limits), src/auth (sign-in routes, login codes and limits, sessions), src/email (sign-in code and support notice emails through Azure Communication Services), mock-foundry/, test/, Dockerfile
scripts/pdf/                  print PDF: book-pdf.mjs (the command), layout.mjs, render.mjs, check-pdf.mjs
scripts/repo/                 public-repo guards and cutover: check-identifiers.mjs (allowlist identifier-allowlist.json), check-workflows.mjs, cutover.sh, variable-scopes.json
prompts/family/, prompts/engine/ versioned prompts for the family scripts and for the book engine
docs/family-book/             the book engine contract (book-engine.md), the Phase 0, 1a and 1b reports (phase-0-report.md, phase-1a-report.md, phase-1b-report.md) and the wizard's API contract (ux-api.md), the hosted back end (backend.md) and the wizard design review (wizard-design-review.md) and the waiting-list spec (waitlist.md)
docs/public-repo/             the public-repo cutover runbook (cutover.md) and the GitHub variable and secret names by scope (tf-variables.md)
family-test/                  run output of the Phase 0 scripts and the wizard's orders (git-ignored, never committed)
public/orders/                a family's finished order book (book.json and the reader copies in images/, coloring/; git-ignored)
orders-work/                  an order's work files: descriptions, sheets, plan, scenes, costs, full-size pictures, book.pdf (git-ignored)
pdf/                          the foundation book's print PDF and its work files (git-ignored, never committed)
tests/unit/, tests/e2e/       Vitest and Playwright tests
infra/                        Bicep for the frozen Hanukkah Static Web App (main.bicep, main.bicepparam, deploy.sh)
docs/hanukkah-site.md         how the frozen Hanukkah site is published (fixes from the hanukkah-v* tag)
modules/                      reusable Terraform modules (terraform-azure skill pack)
resources/                    one Terraform stack per kind of resource for the family-book dev environment (the environment is live; runbook resources/README.md)
infra/swa-dev/                staticwebapp.config.json of the dev Static Web App (routes; no sign-in provider, the API signs people in)
.github/workflows/            azure-static-web-apps checks and builds the book and publishes nothing; secret-scan (gitleaks, check:identifiers, check:workflows on every push and pull request); Terraform workflows tfstate-bootstrap, tf-deploy-base with terraform-<domain> per stack, terraform-dev-all, and deploy-dev (run by hand; the per-stack workflows also run offline checks (fmt, validate) on pull requests; apply and destroy behind the dev environment)
api/node_modules, api/dist, api/build, api/local.settings.json, .api-data/, .azurite/, Terraform state and plans: local and git-ignored
```

## Host on Azure Static Web Apps (Free plan)

The Hanukkah site (hanukkah.moedim.dev) is frozen. Nothing on `main` publishes it. Read
[docs/hanukkah-site.md](docs/hanukkah-site.md) to publish a fix. A new copy of this project that wants
publish-on-push or pull request previews must add its own deploy job to its workflow.

Free plan: 100 GB of bandwidth a month, 250 MB of storage per environment. The site holds no book: the pictures
and `book.json` are in storage and come through the API.

The infrastructure is in [infra/main.bicep](infra/main.bicep) (parameters in `infra/main.bicepparam`:
name, region, `Free`/`Standard`, optional custom domain). One command creates the resource group and the
Static Web App and stores the deployment token as the GitHub secret that the tagged copy of the workflow needs:

```bash
az login
SWA_NAME=<your-swa-name> infra/deploy.sh <your-resource-group>   # the optional second argument sets the resource group's location (default eastus2)
```

Or by hand:

```bash
export SWA_NAME=<your-swa-name>
az group create --name <your-resource-group> --location eastus2
az deployment group create -g <your-resource-group> -f infra/main.bicep -p infra/main.bicepparam

TOKEN=$(az staticwebapp secrets list --name <your-swa-name> --resource-group <your-resource-group> \
  --query "properties.apiKey" -o tsv)
gh secret set AZURE_STATIC_WEB_APPS_API_TOKEN --body "$TOKEN"
```

The family-book dev environment is separate: it is described in Terraform in `modules/` and `resources/`. The runbook
`resources/README.md` covers the one-time OIDC setup, the sign-in email setup and switching to the site's own sign-in; after that GitHub Actions runs the state storage bootstrap, all
stacks and `deploy-dev`. Pull requests run offline Terraform checks only. Apply and destroy run only behind the protected
`dev` environment. The dev site is live and shared with family and friends. The books need three more things, all
in Terraform: the blob container `books` (stack `storage`) and the Cosmos containers `books` and `catalog` (stack
`databases`). Apply them before `deploy-dev`, then import Hanukkah once with `npm run book:import -- --book hanukkah --publish` (steps in
`resources/README.md`). The waiting list needs the Cosmos container `waitlist` (stack `databases`): apply it before
`deploy-dev`. To show a contact address on the waiting-list page, set the repository variable `CONTACT_EMAIL`
(see [docs/public-repo/tf-variables.md](docs/public-repo/tf-variables.md)). `deploy-dev` has a check before the site goes out: it asks the API for the Hanukkah book and
its cover picture, retries for up to 5 minutes while a sleeping API wakes, and stops (the old site stays up) when
either is missing. A plan run skips the check.
The foundation site above stays on Bicep.

On `main`, the workflow installs, checks the book, type-checks, builds and runs the tests. It publishes nothing and
makes no preview. The deploy job lives only in the copy of the workflow inside the `hanukkah-v*` tags.

Publish from your computer instead. Warning: run from `main` this overwrites the frozen Hanukkah site. Run it only
from a fix branch made from the tag, or with the token of your own new Static Web App.

```bash
npm run build
npx @azure/static-web-apps-cli deploy ./dist --deployment-token "$TOKEN" --env production
```

Your own domain (add a CNAME to the default hostname first):

```bash
az staticwebapp hostname set --name <your-swa-name> --resource-group <your-resource-group> \
  --hostname book.example.org
```

## Licence

The code is MIT-licensed ([LICENSE](LICENSE)). The story text and the pictures are under CC BY-NC-SA 4.0
([LICENSE-CONTENT.md](LICENSE-CONTENT.md) maps each path to its licence). The agent skills from `kdcllc/skills` under
`.agents/skills/` keep their upstream terms.

## Security

Report problems as described in [SECURITY.md](SECURITY.md). Never commit secrets (keys, tokens, `.env`). Before
you push, run `npm run check:identifiers`; it fails on Azure ids, resource host names, emails and key material.

## Contributing

Pull requests from forks run the offline checks only (install, validate, build, unit tests) and the Secret scan workflow; they get no
secrets. Family-book dev deploys and Terraform apply run only behind the `dev` environment, which needs its reviewer's approval; the
Hanukkah site is frozen: no job on `main` publishes it (see [docs/hanukkah-site.md](docs/hanukkah-site.md)).
