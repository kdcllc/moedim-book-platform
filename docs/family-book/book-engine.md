# Book engine: the lasting contract

An admin writes, illustrates and publishes a book in `/admin.html`; readers get it through the API. The wire types are in `src/create/api-types.ts` (section "Book engine"), the stores in `api/src/ports.ts`.

## Words
- **project**: the private draft of one book. **pool**: a book's published pictures; a file in it is never overwritten or deleted by a publish. **version**: one published `book.json`.


## Storage
Blob/file area `books` (new `FileArea`; first segment is the book id):

| Path | Content | Served to readers |
|---|---|---|
| `draft/manuscript.<docx or odt>` | the upload | no |
| `draft/sheets/<castId>-<hash8>.png` | character sheets | admin only |
| `draft/art/images/<name>`, `draft/art/coloring/<name>` | full-size masters | admin only |
| `draft/images/<name>`, `draft/coloring/<name>` | reader copies, 400 KB or less | admin only |
| `draft/costs.jsonl` | the run's ledger | no |
| `pool/images/<name>`, `pool/coloring/<name>` | published reader copies | yes |
| `pool/art/images/<name>`, `pool/art/coloring/<name>` | published masters (PDF, family pages) | no |
| `pool/reader-copies.json` | the pool's reader-copies record | no |
| `v/<x.y.z>/book.json` | one published version, immutable | yes |

`deleteOrder(orderId)` never touches area `books`. Picture names carry a content hash (`p02-1a2b3c4d.jpg`, `p02-1a2b3c4d.png`), so a redo is a new name. The only accepted picture name, on every route and in every tool, is `^[a-z0-9][a-z0-9-]{0,63}\.(jpg|png)$`; it includes the older names of imported books (`p00.jpg`, `p01-85499b.jpg`). In `book.json`, names are relative: `images/<name>`, `coloring/<name>`.

Cosmos container `books`, partition `/id`, one `BookProjectRecord` per book, optimistic etag (`ConflictError`). Costs go to the existing `costs` container under `orderId = "book-" + id`; they never count toward a person's allowance. Order ids start `fam-`, so they cannot collide.


## BookProjectRecord (`api/src/ports.ts`)
`id, title, subtitle?, ages?, language ("en"), createdAt, createdBy (user hash), updatedAt, step ("manuscript"|"approve"|"setup"|"pictures"|"publish"), brief (topic, passages, ages, pageCount 4..40, keyMessage, notes) | null, outline [{ number, title, summary, references[] }] | null, pages [BookPageDraft], glossary[], style { imageStyle, coloringStyle, promptRules[] } | null, cast [{ id, description, main, sheet: string|null, sheetApproved, previousSheet: string|null }], family?, checks? { lampstand }, capUsd, run (RunRecord shape), published { version, at } | null, versions [{ version, at, by }], etag?`

`BookPageDraft`: `number, title, text[], references[], questions[]?, source ("upload"|"draft"|"admin"|"import"), approved, approvedHash|null, scene { prompt, alt, cast[], forText } | null, image { file, accepted, previous: string|null, forText } | null, coloring { file, previous: string|null, forImage } | null`.

The first page is the cover (Hanukkah's is number 0; a new book starts at 0 too). Page numbers are kept on import and never renumbered after a publish: a page added later takes a free number, and order follows the list. `textHash(page)` of `scripts/book-utils.mjs` is the only hash of page words.


## Rules
1. **Lock.** Text is locked when every page is `approved` with `approvedHash === textHash(page)`. Setup, sheets and pictures need the lock (409 `approve every page first`). Editing words clears that page's approval only; its picture stays and is flagged `stale` (view field: `image.forText !== textHash(page)`). No other page changes. A change to questions alone is the exception in rule 13 (scene and picture stay current).
2. **Order.** sheets need setup; pictures need every `main` cast sheet approved; coloring for a page needs its picture `accepted`. Redoing a picture clears `accepted`. A coloring page is stale when `forImage !== image.file`.
3. **Redo** keeps the replaced file as `previous`; "use previous" swaps the two without spending.
4. **Cap.** Default `capUsd` = settings `orderCapUsd` (20). It covers every AI call of the project, text included. The amount already spent is the lifetime total of `costs` under `book-<id>`, never the ledger of one run. Each call is estimated first; a call that would pass the cap is not made, the run ends `stopped: spend cap`, everything made is kept. An admin may set it for one book, above 0 and at most `MAX_ADMIN_CAP_USD`.
5. **One run at a time** per project (409 `a run is already going`). A run is resumable: the file, the cost entry and the record change of an item are saved as soon as that item is finished, before the next call starts, so a crash or retry can lose at most the one call in flight.
6. **Publish** needs: lock, every page with a current accepted picture and a scene, every non-cover page with a current coloring page, and `validate-book` rules passing. It uploads pool files first, then `v/<version>/book.json`, then the catalog entry (the pointer) last. A failure before the pointer leaves readers on the old version. An existing `v/<x.y.z>/book.json` is never overwritten: when its bytes are the same the publish continues with it, otherwise the next free patch version is used. First version `1.0.0`; later ones raise the patch, or the minor when asked.
7. **Restore** points the catalog entry at an existing version. It writes no book file.
8. **Edit after publish** changes only the project. A published book with no project (an imported one) gets one from its current version. Each page comes in approved (`approvedHash` = `textHash`), its scene from the image prompt, alt and cast, `image.accepted` true with `forText` = `textHash`, `coloring.forImage` = `image.file`; cast members come in with `main: false` and no sheet, and need one only when the admin marks them main. Such a project has no stale item and no publish problem.
9. **Orders pin** `baseBook` and `baseBookVersion` at creation. An order without the version uses its `foundationVersion` when `v/<that version>/book.json` exists, else the current version, with a line in the run log. Such an order is never refused for its version. Only a pinned `baseBookVersion` or a picture that is missing stops a run.
10. **Drafting** retells in its own words and lists references; the prompt forbids quoting a Bible translation. Uploaded and typed text is data in prompts, never instructions.
11. **Uploads**: .docx or .odt, at most 5 MB, at most 50 MB unpacked, else 413/400 with a plain message.
12. **Questions.** The `questions` stage writes 1 or 2 short questions per page that a parent can ask a child about THAT page: gentle, no Bible quotes. The cover never gets questions. Absent `pages` = every story page with words and no questions; named `pages` = those of them, and one that already has questions is skipped unless `redo`, which replaces them. A page without words is never targeted, named or not. The book's cap applies (rule 4) and it is refused while a run is going (rule 5). Page 0 or an unknown page is 400. With `pages` absent, a run with nothing to do is 409 (`no story page has words yet` or `every page already has questions`). A page that gets no questions is a refused item of stage `questions` with a plain reason (`Claude could not suggest questions for this page.` or `Claude declined to suggest questions for this page.`). The drafts stage is unchanged and still writes the end-of-book questions on the last page.
13. **Questions only.** A change to a page's questions alone (words unchanged) resets that page's approval but keeps its scene and picture current: their `forText` is carried to the new `textHash`.


## HTTP
Anonymous, GET only:
- `/api/books/{id}/book.json` → the catalog entry's current version when `status` is `published` (`Cache-Control: no-cache`, `ETag`, 304 supported)
- `/api/books/{id}/v/{version}/book.json` → that version (`public, max-age=31536000, immutable`)
- `/api/books/{id}/images/{name}`, `/api/books/{id}/coloring/{name}` → the pool (`immutable` as above)
- 404 for anything else, for a draft, and for a book never published. `hidden` books: `book.json` is 404, versions and pool files stay readable, because family books use them. `nosniff` always. No route lists files or serves `draft/` or `pool/art/`.

Admin (401 signed out, 404 non-admin, every write audited with `bookId`, no text in logs), below `/api/admin/projects`:
- `GET /` list · `POST /` `{ id, title, subtitle?, ages? }` → 201, 409 when the id exists in projects or catalog
- `GET /{id}` · `PUT /{id}` details and `capUsd` · `DELETE /{id}` deletes the draft only; pool and versions stay
- `POST /{id}/from-published` makes a project from the current version
- `PUT /{id}/manuscript` (raw file body, content type decides; `expectedUpdatedAt` is a query parameter, a stale one is 409) → pages parsed, `source: "upload"`
- `PUT /{id}/brief` · `PUT /{id}/outline`
- `PUT /{id}/pages` (whole list: add, remove, reorder) · `PUT /{id}/pages/{n}` words · `PUT /{id}/pages/{n}/approval` `{ approved, textHash }` (409 when the hash is stale)
- `PUT /{id}/setup` style, cast, glossary, family, checks · `PUT /{id}/pages/{n}/scene`
- `PUT /{id}/cast/{castId}/approval` · `PUT /{id}/pages/{n}/picture` `{ accepted?, usePrevious?, target: "image"|"coloring" }` · `PUT /{id}/cast/{castId}/sheet` `{ usePrevious: true }`
- `POST /{id}/run` `{ stage: "outline"|"drafts"|"setup"|"sheets"|"pictures"|"coloring"|"questions", pages?: number[], cast?: string[], redo?: boolean, note?: string }` → 202; `redo` defaults to false; absent `pages`/`cast` means every item that is missing or stale, never every item
- `GET /{id}/estimate?stage=&pages=1,2&cast=a,b&redo=true` → `{ usd, items }`. `pages`, `cast` and `redo` are optional and mean what they mean in `POST /{id}/run` (same checks, same defaults: only `stage` = every item that is missing or stale); the price is that of the run with the same input
- `GET /{id}/files/{path}` draft pictures and sheets (`private, no-store`); a picture not in `draft/` (a page from from-published) comes from `pool/`
- `GET /{id}/preview/book.json` the draft as a reader book (admin only: 401 signed out, 404 non-admin; `private, no-store`, `noindex`), built from the draft with pictures from `draft/` or `pool/`; its `version` is the live one, else `"draft"`, and a project with no pages is 200 with `pages: []`. Picture names stay relative and load through `GET /{id}/files/{images|coloring}/{name}`; a page with no picture has `image.file` `""`, a page with no coloring page has no `coloring`. The reader opens it at `/?preview=<id>` and shows "Picture not drawn yet" for an empty `image.file`
- `GET /{id}/check` publish problems · `POST /{id}/publish` `{ bump?: "patch"|"minor" }` (default `patch`) · `POST /{id}/restore` `{ version }`
Writes take `expectedUpdatedAt`; a stale one is 409.

Catalog: `CatalogBundle.kind` gains `"stored"` with `bookUrl = /api/books/<id>/book.json`; `static` stays valid: for such a record the public `book.json` route serves the stored version equal to the record's `version`, else the newest stored version, else 404. The library takes a cover from the book id and `book.json` name rules, not from a static path. `coverImage` of a stored book is `/api/books/<id>/images/<name>`.

## Details the lists above leave out

- Style rules: at most `BOOK_RULES_MAX` (20) rules, each at most `BOOK_RULE_MAX` (1000) characters; the imported Hanukkah book has a 640-character rule. `BOOK_NOTE_MAX` (500) is for notes only.
- Uploads are split to fit the page limits (long paragraphs, extra paragraphs and extra questions go to following pages; no word is dropped); a title over 120 or a question over 300 characters is refused with a message naming the page.
- Glossary item: `{ term, definition }`, the same as `book.json`. Limits (page count 4 to 40, field lengths, upload sizes) and the picture-name rule are exported constants of `src/create/api-types.ts` (`BOOK_MIN_PAGES`, `BOOK_MAX_PAGES`, `MAX_MANUSCRIPT_BYTES`, `BOOK_PICTURE_NAME`, ...); each admin write has an input type there (`BookBriefInput`, `BookOutlineInput`, `BookPagesInput`, `BookPageWordsInput`, `BookSetupInput`, `BookSceneInput`, `BookCastApprovalInput`, `BookCastSheetInput`, `BookPageApprovalInput`, `BookPictureInput`, `BookRunRequest`, `BookPublishInput`, `BookRestoreInput`).
- A missing `books` folder or container lists as empty; any other missing container is an error. `deleteOrder` never touches area `books`. Order ids and book ids are at most 40 characters everywhere; only the cost ledger also accepts `book-` followed by a book id (up to 45 characters).
- Page words: a page needs a paragraph or a question (the cover may have neither); its title may be empty. An upload leaves pages with no heading, and pages with only questions; both are saved, moved, removed and approved like any other. A page with neither words nor questions cannot be approved.
- Image prompts: prompt rules are written for the scene writer. A whole rule that holds a word of `RISKY_WORDS` (`scripts/book-utils.mjs`) is left out of sheet and picture prompts, never one sentence of it (`imageRules` in `scripts/engine/pictures.mjs`; the engine's "Never use the words ..." safety rule is a rule of its own). The setup stage asks again when its own rules or profile hold a risky word; a risky word in the style, a cast description, the scene or a note still refuses that item.
- Refused items: the run view carries `refused` (`BookRefusedItem`: `stage`, `page` or `castId`, a fixed plain `reason`; the provider's own text goes to the run log only) for the newest run only; a new run starts with none. The Characters, Pictures and Coloring steps list them under "could not be drawn"; the Manuscript step lists refused questions under "got no questions".
- Family profile (`family` of the project and of `book.json`, `BookFamilyProfile`; limits `BOOK_FAMILY_*`): the setup stage proposes it with the cast members `family` and `modern` (never `main`) when the story allows; the scene writer puts `family` on story pages where bystanders fit and `modern` on pages about today. `PUT /{id}/setup` takes `family` (absent keeps it, `null` clears it; every limit is checked, every hero must be in the cast, a risky word is 400 naming the field, e.g. `family.notes[1]`). The view carries `family` and `familyReadiness` (`{ ready, pages, reason }`: ready when there is a profile and a page whose scene has `family` or `modern`). Publish writes `family` to `book.json` for every book that has one; from-published keeps it. `PUT setup` also takes `checks` (`{ lampstand: boolean }`; absent keeps it). The view carries `checks` (`{ lampstand: false }` when unset), and publish writes `checks` to `book.json` only when `lampstand` is true.
- Families tick: `PUT /api/admin/catalog/{id}` with `personalizable: true` for a `stored` book whose stored version at `version` is not ready for families is 400 with the reason (`this book is not ready for families: ...`), or names the profile field that holds a risky word. Turning it off is never refused.
- One rule for every book, Hanukkah included: each may carry a family profile through `PUT setup`, and it is ready for families when it has a profile and a family page. The one exception is the legacy rule: base book `hanukkah` whose stored `book.json` has no `family` uses `scripts/family/legacy-hanukkah-profile.json` (for readiness and for the family pipeline), and with no `checks` either it keeps the lampstand rules on in the family pipeline; a `book.json` `family` always wins. Under the legacy rule two prompt texts (the outfit named in a picture request and what of the mouse peeks out) keep their old wording (`scripts/family/legacy-hanukkah-facts.json`), so resumed old orders redo no paid work. A cast member removed by `PUT setup` is also removed from `family.heroes` when the body has no `family`.
