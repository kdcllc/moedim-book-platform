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
settings: [scripts/family/README.md](../../scripts/family/README.md). Nothing here edits `book.json`. The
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
[docs/family-book/phase-1a-report.md](../family-book/phase-1a-report.md).
