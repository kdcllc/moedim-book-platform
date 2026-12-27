# Family book scripts: Phase 0 (feasibility), Phase 1a (order books) and Phase 1b (print PDF)

Phase 0 tests, with a synthetic (made-up) family and a small budget, whether the Azure image deployment
and Claude on Foundry can make personalized pages of the book: which modes work (DESCRIBED: text only;
REFERENCE: photos as image-edit references), what they cost and how long they take. No real family photos
are used. Everything is written to a git-ignored folder (`family-test/`).

`scripts/family/lib.mjs` is the shared library. The three Phase 0 scripts build only on it; the Phase 1a and 1b scripts
(`book.mjs`, `book-people.mjs`, `book-pages.mjs`, `reader-copies.mjs`) also import it. It exports `redactKeys` and `configKeys`, the shared
key redaction (a key of 8 or more characters is replaced by `[redacted]` in the text it is given).

The family scripts read the base book from the local folders (Hanukkah's `public/book/book.json`, another book's
`public/books/<id>/`), which are git-ignored and filled by `npm run book:pull -- <id>`. A fresh clone has no book
until you pull one; the hosted API reads the same files from storage.

## Run order

```
npm run family:fixtures   # make the synthetic family images        -> family-test/fixtures/
npm run family:probe      # Claude vision checks + /images/edits probes -> family-test/results/probes.json
npm run family:pages      # 3 personalized pages per mode            -> family-test/results/pages.json
```

Each script takes `--dry-run` (prints the planned calls and the estimated cost, calls nothing, writes
nothing) and `-h/--help`. Run the dry run first.

Prompts are versioned files in `prompts/family/`. The findings are in
`docs/family-book/phase-0-report.md`. Unit tests are `tests/unit/family-*.test.ts` (run by `npm test`).

## Settings

Environment variables or `.env` (see `.env.example`). Other defaults match `scripts/write-prompts.mjs` and
`scripts/generate-images.sh`.

| Setting                                                  | Default                                                                                        |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `ANTHROPIC_FOUNDRY_API_KEY` (else `AZURE_IMAGE_API_KEY`) | Claude key (never printed or stored)                                                           |
| `ANTHROPIC_FOUNDRY_RESOURCE`                             | `<your-resource>` (required unless `ANTHROPIC_FOUNDRY_BASE_URL` is set; no default)            |
| `ANTHROPIC_FOUNDRY_BASE_URL`                             | none (instead of the resource name)                                                            |
| `AZURE_CHAT_DEPLOYMENT`                                  | `claude-opus-5-5-fast`                                                                         |
| `AZURE_IMAGE_API_KEY`                                    | image key (the old name `AZURE_API_KEY` is no longer read: rename that line in `.env`)         |
| `AZURE_IMAGE_ENDPOINT`                                   | `https://<your-resource>.cognitiveservices.azure.com` (required for picture calls; no default) |
| `AZURE_IMAGE_DEPLOYMENT`                                 | `gpt-image-2.5-sunburst`                                                                       |
| `AZURE_IMAGE_API_VERSION`                                | `2024-02-01`                                                                                   |
| `AZURE_AUTH`                                             | `bearer` (or `api-key`)                                                                        |
| `FAMILY_SPEND_CAP`                                       | `15` (USD)                                                                                     |
| `FAMILY_TEST_DIR`                                        | `family-test`                                                                                  |
| `FAMILY_ORDER_CAP`                                       | `20` (USD; Phase 1a spend cap per order, or `--cap`)                                           |
| `REQUESTS_PER_MINUTE`                                    | `10`                                                                                           |

## Spend cap and cost log

`family-test/ledger.json` (`{ "spentUsd": 0, "calls": 0 }`) keeps the running total across runs.
Before every call the script reserves the call's estimated cost; if the total would pass
`FAMILY_SPEND_CAP` it stops with a clear message and does NOT make the call. Every call (also failed
ones, at their estimated cost) adds one line to `family-test/calls.jsonl`:
`{ at, script, step, kind ("claude"|"image-generate"|"image-edit"), model, inputTokens?, outputTokens?,
images?, quality?, size?, latencyMs, outcome ("ok"|"refused"|"error"|"invalid"), status?, error?, costUsd }`.

The prices in `PRICES` are estimates (Claude by deployment: `-fast` $8 / $40, otherwise $4 / $20 per
million tokens; images: GPT Image 1.5 per-image prices as a stand-in, plus about $0.01 per reference
image). Callers must pass `model` (the deployment name) to `estimateClaudeCost` so `-fast` rates apply;
`callClaudeJson` does. Replace them with what `calls.jsonl` and your Azure bill show.

## How the calls work

- **Claude** (`callClaudeJson`): JSON-schema structured output (`output_config.format` with
  `type: "json_schema"`), not tool output and never a forced `tool_choice` (Opus 5.5 answers 400 to it).
  `toWireSchema` removes the keywords structured outputs do not accept (`minimum`, `maximum`,
  `minLength`, `maxLength`, `minItems`, `maxItems`) and sets `additionalProperties: false` on every
  object; the answer is then checked against the FULL schema with `validateSchema`, and asked once more
  with the problems if it fails. Because every object is closed, maps keyed by member id must be built
  per call with those ids as required `properties`. A refusal throws `CLAUDE_REFUSED`, a cut-off
  `CUT_OFF`, an unusable answer `INVALID_JSON`.
- **Images** (`imageGenerate`, `imageEdit`): the key goes only in the auth header. Endpoint styles:
  `deployments` is `<endpoint>/openai/deployments/<deployment>/images/<generations|edits>?api-version=<v>`;
  `v1` is `<endpoint>/openai/v1/images/<generations|edits>` with `model: <deployment>` in the body.
  Edits are `multipart/form-data`: ONE reference image is sent as a single `image` field, TWO OR MORE as
  repeated `image[]` fields (the result's `formShape` says which). Extra form fields such as
  `input_fidelity: "high"` go in `extra`.
- **Failed image calls** are sorted by `classifyImageError`: `refused` (content/safety block; NEVER
  re-sent), `api-version` (400/404 that names the api-version or an unsupported API/operation),
  `unsupported` (400 naming an unknown parameter, e.g. `input_fidelity`), `not-found` (404),
  `retryable` (408, 429, 5xx, and a network failure where the request itself throws, status 0; retried
  up to 3 times after 2s, 4s, 8s, every attempt recorded), else `error`. The result is
  `{ ok: true, b64, latencyMs, costUsd }` or `{ ok: false, outcome, status, error, latencyMs }`
  (`error` is the exact response body, 2000 characters at most).
- Prompts pass `assertSafePrompt` (the same risky words `npm run validate` rejects). Prompt files live in
  `prompts/family/<name>.md`; the first line is `version: <n>`.

## Data files

The three scripts exchange these files. Shapes are fixed.

### `family-test/fixtures/family.json` (written by `family:fixtures`)

```json
{
  "version": 1,
  "createdAt": "<ISO>",
  "promptVersions": { "synthetic-adult": 1, "synthetic-child": 1 },
  "members": [
    {
      "id": "ima",
      "name": "Miriam",
      "role": "Ima/Mom",
      "ageGroup": "adult",
      "kind": "photo",
      "look": "<fixed look text>",
      "photos": ["ima.png"]
    }
  ]
}
```

Members: `ima` Miriam (Ima/Mom, adult, photo), `abba` David (Abba/Dad, adult, photo), `child1` Ava (child,
6–9, illustrated), `child2` Noah (child, 2–5, illustrated). Images are `family-test/fixtures/<id>.png`.

### `family-test/results/probes.json` (written by `family:probe`)

```json
{
  "version": 1,
  "ranAt": "<ISO>",
  "deployments": { "claude": "<name>", "image": "<name>" },
  "promptVersions": { "photo-check": 1, "appearance": 1, "probe-sheet": 1, "probe-edit": 1 },
  "claudeJson": { "ok": true, "validFirstTry": 7, "reasked": 1, "failed": 0 },
  "photoChecks": [{ "member": "ima", "photo": "ima.png", "usable": true, "problems": [], "ageGroupGuess": "adult" }],
  "appearance": {
    "ima": {
      "description": "…",
      "hair": "…",
      "eyes": "…",
      "skinTone": "…",
      "glasses": false,
      "facialHair": "…",
      "expression": "…",
      "apparentAgeGroup": "adult"
    }
  },
  "sheet": { "ok": true, "file": "images/probe-child1-sheet.png", "latencyMs": 0, "costUsd": 0 },
  "edits": {
    "endpointStyle": "deployments|v1|none",
    "inputFidelity": "supported|unsupported|unknown",
    "probes": {
      "adultPhoto": {
        "outcome": "ok|refused|error|not-found|unsupported|skipped",
        "status": 200,
        "error": null,
        "file": "images/probe-adultPhoto.png",
        "latencyMs": 0,
        "costUsd": 0,
        "quality": "medium",
        "references": 1,
        "sentWithInputFidelity": true
      },
      "childSheet": {},
      "multiRef": {}
    }
  },
  "referenceModeAllowed": false,
  "illustratedReferencesAllowed": false,
  "multiReferenceAllowed": false
}
```

- `referenceModeAllowed` is true when the `adultPhoto` probe is ok, `illustratedReferencesAllowed` when
  `childSheet` is ok, `multiReferenceAllowed` when `multiRef` is ok.
- After the last image retry `lib.mjs` returns outcome `failed`; `probe.mjs` and `pages.mjs` write it as
  `error` in `probes.json` and `pages.json`.
- Each `edits.probes.<name>` object also records `formShape`: `"image"` (single field) or `"image[]"`
  (repeated).
- `outcome` values: `ok`, `refused` (never re-sent, in any form), `error`, `not-found` (404 on both
  endpoint styles), `unsupported` (parameter rejected, e.g. `input_fidelity`), `api-version` (the
  api-version or API/operation is not supported by the chosen endpoint style; the probe then tries the
  other style), `skipped`.

### `family-test/results/pages.json` (written by `family:pages`)

```json
{
  "version": 1,
  "ranAt": "<ISO>",
  "promptVersions": { "character-sheet": 1, "page-scene": 6, "quality-check": 7, "consistency": 1 },
  "modes": {
    "described": {
      "sheets": {
        "ima": {
          "ok": true,
          "file": "images/described/sheet-ima.png",
          "via": "generate|edit",
          "latencyMs": 0,
          "costUsd": 0,
          "outcome": "ok"
        }
      },
      "pages": {
        "4": {
          "members": ["ima", "child1"],
          "prompt": "…",
          "alt": "…",
          "via": "generate|edit",
          "attempts": [
            {
              "quality": "high",
              "outcome": "ok",
              "qc": {
                "pass": true,
                "peopleCount": 2,
                "likeness": { "ima": 4 },
                "problems": [],
                "mouseSpot": "under the table on the left"
              },
              "latencyMs": 0,
              "costUsd": 0
            }
          ],
          "final": "images/described/p04.png",
          "needsHuman": false
        }
      },
      "consistency": { "perMember": { "ima": 4 }, "notes": "…" },
      "totals": { "images": 0, "claudeCalls": 0, "costUsd": 0, "wallMs": 0, "refusals": 0 }
    },
    "reference": { "skipped": "referenceModeAllowed=false" }
  }
}
```

Pages 4, 14 and 19 are used. `family:pages` makes REFERENCE mode only when `probes.json` says
`referenceModeAllowed` is true.

## Phase 1a: order books

Phase 1a makes one real family's book. The scripts: `book.mjs` (the command and the steps),
`book-people.mjs` (steps A-C: check photos, describe people, draw character sheets), `book-pages.mjs`
(steps D-G: member plan, scenes, pages with a quality check, coloring pages), `reader-copies.mjs` (step H: reader
copies of the pictures) and `order.mjs` (the family folder check, the output paths and the order book; a reader
copy keeps the master's base name, `.jpg` for pages and `.png` for coloring pages, and a master name that is empty,
has a slash or `..`, or has no base or no extension is rejected with an error). After step G,
step H (no AI cost) writes the reader copies, assembles the book, runs the order validator and, only when the book is
valid, builds the print PDF (`npm run book-pdf -- --order <id>` makes it again on its own; `npm run book-pdf -- --book <id>` builds another catalog book to `pdf/<id>.pdf`, and `--book` cannot be used with `--order`). If the PDF fails, the
book stays assembled and valid, the run exits 1 and prints that command. Run it with `npm run family-book -- <folder>`; add
`--help` for all options. Use `--dry-run` first: it checks the folder and prints the plan and the cost
estimate, and calls and writes nothing.

```
npm run family-book -- <folder> --dry-run
npm run family-book -- <folder> --stop-after descriptions   # then edit descriptions.json
npm run family-book -- <folder> --order-id <id>             # continues: run the command the stop prints
```

Flags: `--dry-run`, `--order-id <id>`, `--cap <usd>` (default `FAMILY_ORDER_CAP`, else 20),
`--stop-after descriptions|sheets`, `--redo <steps>` (photos, descriptions, sheets, plan, scenes, pages,
coloring; e.g. `pages=4,14`) and `--quality low|medium|high`. When the book is made, open the reader at
`http://localhost:5173/?order=<id>`.

### The family folder

`<folder>/family.json` and `<folder>/photos/<id>/` (1 to 3 photos per person, 5 MB at most each).

- `consent: true` is required.
- `people`: 1 to 8 (`MAX_MEMBERS`; every child is on every family page, the adults fill the remaining places), each with `id`, `name`, `role` (`abba`, `ima`, `savta`, `saba` or `child`), `ageGroup`
  (`child-2-5`, `child-6-9`, `child-10-13`, `teen`, `adult` or `older-adult`) and an optional `mode`.
- Optional: `titleLine` (80 characters at most), `dedication` (300 at most), `orderId`, `baseBook` (the book id to
  personalize; default `hanukkah`). An unknown base book stops the run before any spend; a misspelled key is reported
  with "did you mean baseBook?".

### Where the files go

Both folders are git-ignored (`.gitignore`) and the build drops `dist/orders` (`vite.config.ts`).

- `public/orders/<id>/`: `book.json`, `images/`, `coloring/` (reader copies, 400 KB at most each: pages `.jpg`, coloring `.png`).
- `orders-work/<id>/` (never published): `photo-checks.json`, `descriptions.json` (editable), `sheets/`,
  `plan.json`, `scenes.json`, `pages.json`, `coloring.json`, `refusals.json`, `ledger.json`, `calls.jsonl`,
  `state.json`, `progress.json` (the current item while a step runs; removed at the end of the step and the run), `images/` and `coloring/` (the full-size pictures), `reader-copies.json`, `print/` and `book.pdf`.
  An order made in the browser wizard also has `ux-run.log` here (and `ux-run.lock` while a run is going), and `family-test/<id>/.wizard.json` marks it.
  The wizard drives `book.mjs` (see "Make a book in the browser (test)" in [docs/guide/wizard.md](../../docs/guide/wizard.md)). A caller of the pipeline can also pass `onProgress`, which gets the same current item before each item (`null` at the end of a step).

### Review flow, refusals and resuming

- `--stop-after descriptions` or `--stop-after sheets` stops cleanly after that step. Read and edit
  `descriptions.json` (or look at `sheets/`), then run the command the script prints (it adds `--order-id <id>` and leaves out `--stop-after`). Every step reuses each result
  whose inputs are unchanged, so only what you edited is done again.
- A request that Claude or the image model refused or declined is recorded by the sha of the request
  (in `refusals.json` for photo checks, descriptions and the member plan; in `scenes.json`, `sheets/<id>.json`, `pages.json` and `coloring.json` for scenes, sheets, pictures and coloring pages) and is not sent again unchanged. Change the person's photos, role,
  age group, description or the page's members to ask again.
- An order made before Phase 1b has its full-size pictures moved from `public/orders/<id>/` to
  `orders-work/<id>/images|coloring/` on its next run, each with a reader copy written at once; nothing is drawn again.
  Every picture that can move is moved; then one error lists each picture whose reader copy would replace a
  picture that has not moved. The error comes back on every run until you move or rename the colliding file
  in `public/orders/<id>/images|coloring/`. When `x.jpg` and `x.png` share a reader name, the copy is made from
  the newer file. The dry run's "Would move N picture(s) to full-size masters" count also counts pictures the
  real run will refuse.
- A run with a missing key goes on with the results already saved and stops only at the first step that needs
  a call (`stopped: missing key`, exit 1, `state.json` written); with everything saved it finishes, PDF
  included, without keys.
- A person whose reference-photo edit was refused is not retried in reference mode (text-only sheet instead)
  unless their description or photos change.
- An interrupted page attempt (for example by the spend cap) is resumed on the next run, not redrawn: the
  saved picture is kept and only the missing quality check or redraw is done.
- A stop at the spend cap keeps everything done so far; run again with a higher `--cap`.

### Prompts

`prompts/family/member-plan.md` is v3: every child is on every page and the adults fill the rest of each page's places.
Grandparents (Savta, Saba) appear only on the modern pages at the end (19 and 20), each on at least one, and page 19
(modern, no heroes) has room for the whole family; `checkPlan` and `fallbackPlan` enforce this when given the modern page
numbers (`modernPageNumbers`). A family of only grandparents may appear on every page. A saved plan that breaks the rule
is planned again on the order's next paid run, and its scenes and pictures are redrawn.
`page-scene.md` (v6) and `quality-check.md` (v7) are shared with Phase 0: every child of the family appears together on every
page, exactly the members the plan gives (none added, none dropped); the Temple lampstand has exactly seven lamps and
belongs to historical and Temple scenes; a hanukkiyah has nine lights (eight in a row plus a raised shamash) and appears
only on modern pages; a statue is fully covered; the king's soldiers wear Greek dress, and the quality check calls
soldiers that look Roman a problem. `coloring.md` is v5 (it keeps every child on family pages, with the same lamp and
statue rules, and keeps the hidden mouse). A scene is made again, not reused, when its saved prompt version differs from
the current one, so an existing order redraws its pictures on its next paid run.

The lampstand is counted, not only described. The quality check answers `lampstand {present, branches}` (required by
`qcSchema` in `book-pages.mjs`; `LAMPSTAND_SCHEMA`, `expectsLampstand` and `lampstandProblems` are in `lib.mjs`), and code
judges it: a lampstand with a count other than seven, or none on a page whose picture prompt names the lampstand,
fails the check even when Claude said pass. The page is then drawn again with the problem as a fix note, and a page still
wrong is marked `needsHuman`. Step G does the same for coloring pages drawn in this run that show a lampstand: a
`G-check` vision call (`prompts/family/lampstand-check.md`, v1) counts it, a wrong count is drawn once more and checked
again, and a page still wrong gets `needsHuman` and `problems` in `coloring.json`. A checked page's record has
`lampstandChecked: true`; while its check is unfinished (a stopped run) it has `lampstandPending: true`, and only such a
kept page is checked on the next run. Coloring pages made before this check (no flag) are never checked. The end-of-run
summary lists the coloring pages that need a person, and the cost estimate has a "G N lampstand check(s)" line. To check
a finished book's pictures without a new run, use `npm run art:lampstand` (see the `generate-images` skill).

The hidden Maccabee mouse (page-scene v6, quality-check v7, coloring v5): every family picture, the cover included, on historical and modern pages alike,
hides exactly one little Maccabee mouse, the same recurring character on every page: a small, friendly cartoon mouse in a
simple Judean tunic with a tiny round shield and a small sword or spear held at rest (never fighting). It is very small
(about a fingertip at reading size), partly hidden (about half of it behind an object, with its head, ears, shield and spear
tip peeking out), never the focus and never on a face. The spot is picked in code (`mouse-spot.mjs`), not by Claude: for each
page of the order, one of 8 edge or corner regions (never the centre) and one of 18 hiding objects (a clay jar, a woven
basket, a curtain and so on). Consecutive pages never share a region, and no two pages share the same region and object
while they fit (8 x 18). The seed is the order id, so the spots stay the same when a page is redrawn. `writeScenes` gives
the spot to the scene request as `mouseHidingSpot`, and `page-scene.md` puts the mouse exactly there (an outdoor scene gets
a similar small object such as a rock, a bush or a basket, in the same region; with no spot, as in Phase 0, Claude picks an
edge or corner itself). The coloring page keeps the mouse in the same spot and size.
`mouseHidingSpot` is part of the scene's reuse key, and the spots depend on the whole personalised page list. An order made
before this change therefore rewrites its scenes, and redraws its pictures, on its next paid run.
The quality check answers `mouseSpot`, a short hint for a child ("peeking out from behind the basket in the top left
corner"), or `null` when it finds no mouse or more than one.
The mouse is best-effort: a missing or extra mouse never fails a picture and never causes a redraw (`lib.mjs` `readQc` drops a problem only about the mouse; one that puts the mouse on a face or person, or names another issue too, is kept). `pages.json` keeps `mouseSpot` per page (trimmed, at most 160
characters, `null` when unusable), and the assembled order book gives a page drawn for the family
`"hiddenMouse": { "hint": "<mouseSpot>" }` only when a mouse was found. Foundation pages never have one.

## Family profile: books other than Hanukkah

A book names its own time and place in an optional top-level `family` of `book.json` (`setting`, `clothing`,
`heroes` as cast ids, `notes`, `mouse { name, look }`; limits in `docs/family-book/book-engine.md`). Base book
`hanukkah` without the field uses the built-in profile in `profile.mjs`, so its prompts stay byte-identical
(`tests/fixtures/family-golden/` holds the text from before; `tests/unit/family-any-book.test.ts` compares it).
`familyProfile(book, baseBook)` gives the profile, or a plain error before any spend: the book has no profile
("not ready for families"), or a profile field holds a word of `RISKY_WORDS`.

The prompt files in `prompts/family/` hold `[[token]]` placeholders for every fact that depends on the book
(`renderPrompt` in `profile.mjs` fills them; an unknown token is an error, a token alone on its line with an empty
value drops the line). The scene check, the forbidden-word lists, the hero ids (page budgets), the outfit line
and the mouse text come from the profile too. An order book of a book with its own profile writes
`hiddenMouse.name`, which the reader uses in "Can you find the hidden ... ?"; the profile itself is not copied
into the order book. Hanukkah order books carry no name and the reader says "Maccabee mouse" as before.

## Safety rules

- The synthetic family is made up; the children are illustrated, never photoreal.
- A refused image request is recorded and never re-sent, reworded or retried.
- Nothing here edits a book's `book.json`.
