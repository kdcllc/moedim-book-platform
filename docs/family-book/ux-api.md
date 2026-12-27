# Family book wizard: API contract

The wizard (`src/create/`) talks to one API. Types: `src/create/api-types.ts`. Client: `src/create/api.ts`.
Every body and error is JSON unless a route says otherwise. Errors are `ApiError { error, problems? }`.

The dev API (`scripts/create-api/`, Vite dev server) answers only to localhost. The hosted API (`api/`, Phase 2a)
serves the same routes to signed-in users; see "Sign-in (hosted only)" and "Hosted API (Phase 2a)" below. Payment is added later.

## Rules for every route

- Order ids match `^[a-z0-9][a-z0-9-]{0,39}$`.
- Every `/api/orders/:id...` route except `POST /api/orders` answers 404 for an order the wizard did not
  create (`DELETE` answers 403).
- Errors are JSON `ApiError`.

## Statuses every route may return

Besides the statuses listed per route:

- 400: a bad order id, person id, `n`, `capUsd` (not above 0 and at most 500) or description
  length (1 to 600 characters).
- 403 (dev API only): the `Host` is not localhost, 127.0.0.1 or [::1], or the `Origin` is not `http://` plus that host.
- 404: an order the wizard did not create (`DELETE` answers 403), or a file, file `kind` or file name, or route that does not exist.
- 409: a photo or description write, a family save or a delete, while a run is running; also a second run.
- 415: a JSON route called without `Content-Type: application/json`.
- 502: `GET .../estimate` (or a first run, which asks for it) when the dry run's cost line cannot be read.

## Routes

1. `POST /api/orders`
   - Body: `{ consent: true, adult: true, baseBook?: string, termsVersion?: string }`; `baseBook` defaults to `"hanukkah"` (see "Catalog"). `termsVersion` (1-40 characters, not blank) is the terms version the person accepted; the hosted API stores it as `consent.termsVersion`, the local API in the order marker. It is optional so older wizards keep working; a bad value gives 400.
   - Success: 201 `OrderView` (`OrderView.baseBook` is the chosen book id).
   - Errors: 400 if either is not `true`; 400 `termsVersion must be a non-empty string of at most 40 characters` for a bad `termsVersion`; 400 `this book cannot be personalized` unless `baseBook` is a published,
     personalizable entry of `GET /api/catalog`'s list.
2. `GET /api/orders/:id`
   - Success: 200 `OrderView`
   - Errors: 404 unknown.
   - Progress fields (the wizard polls this route while a run is going):
     - `run.startedAt`: when the current or last run started (ISO 8601, the time `POST .../run` accepted it);
       `null` before the first run. The wizard shows the time since then.
     - `pagesTotal`: how many pages of the book get a family picture (the personalised pages of
       the order's base book); `null` when the book cannot be read. "N of M pages drawn" is the number of
       `pages` with an `imageUrl` out of `pagesTotal`.
     - `run.redoPages`: the pages a page-redo run draws again (from the last `POST .../run`); `null` otherwise.
       For such a run the wizard shows "N of M pages drawn again", M being these pages and N those whose
       `drawnAt` is at or after `run.startedAt`.
     - `run.current`: what the run is working on now, or `null`. Fields: `step` (`photos`, `descriptions`, `sheets`,
       `scenes`, `pages` or `coloring`), `index` (1-based item now being worked on), `total` (items this step handles in
       this run, at least 1), `label` (plain words: a person's display name, "Page 4", "the cover"), `itemStartedAt`
       (ISO 8601) and `avgItemMs` (mean duration of the items this step finished in this run; `null` before the first).
       It is an object only while a run is running and an item is in progress; otherwise `null` (before the first run,
       between per-item steps, after the run ends, and for a progress file left by an earlier run). Labels are the
       family's own names and are served only to those who may read the OrderView. The pipeline writes
       `orders-work/<id>/progress.json` (`v: 1`) before each item and removes it at run end; the local API reads that
       file; the hosted API keeps the same object on the order's run record (set to null when a per-item step ends and
       when the run ends).
     - `pages[].drawnAt`: when the shown picture was written (ISO 8601, its file's modification time (mtime)); `null` with no picture.
     - `pages[].imageUrl`: set as soon as a page is drawn (live, during the run); it names the page's reader copy
       (`readerFileName`: a `.png` master's copy is `.jpg`) when that exists, else the master; a master newer than its reader copy is served as kind `masters` (see route 9).
3. `PUT /api/orders/:id/family`
   - Body: `{ people, titleLine?, dedication? }`
   - Success: 200 `OrderView`
   - Errors: 400 `{ error, problems }` from the family validator; 409 while a run is running.
4. `PUT /api/orders/:id/step`
   - Body: `{ step }` (a `WizardStep`)
   - Success: 204, no body.
5. `PUT /api/orders/:id/photos/:personId/:n`
   - Body: raw `image/jpeg` or `image/png`, at most 5 MB; `n` is 1 to 3.
   - Success: 200 `OrderView`
   - Errors: 413 too big; 415 other types; 404 unknown person.
   - `DELETE` on the same path: 200 `OrderView`.
6. `GET /api/orders/:id/estimate`
   - Success: 200 `EstimateView` (from the pipeline's dry run).
7. `POST /api/orders/:id/run`
   - Body: `RunRequest { until, redo?, capUsd? }`
   - Success: 202 `RunView`
   - Errors: 409 already running; 422 redo over the limit (`MAX_SHEET_REDOS` / `MAX_PAGE_REDOS`); 400 bad request.
8. `PUT /api/orders/:id/descriptions/:personId`
   - Body: `{ description }` (1 to 600 characters)
   - Success: 200 `OrderView`
9. `GET /api/orders/:id/files/:kind/:name`
   - `kind` is one of `photos`, `sheets`, `images`, `coloring`, `masters`.
   - Success: image bytes of THIS order only; 404 otherwise.
   - `:name` is flat:
     - `photos`: `<personId>-<n>.<jpg|png>`, served from `family-test/<id>/photos/<personId>/<n>.<ext>`.
     - `sheets`: `<personId>.<png|jpg>`, from `orders-work/<id>/sheets/`.
     - `images` / `coloring`: the reader copy in `public/orders/<id>/images|coloring/` when it exists, else the
       master in `orders-work/<id>/images|coloring/`.
     - `masters`: a page master from `orders-work/<id>/images/` only. `pages[].imageUrl` uses it when the master is
       newer than its reader copy (a page just drawn again, before the reader copies are made).
   - `?v=` (the file's change time) and any other query value are ignored; the wizard adds `r=` to load a picture
     again after it failed.
10. `GET /api/orders/:id/pdf`
    - Success: `application/pdf` attachment.
    - Errors: 404 before the PDF exists.
11. `DELETE /api/orders/:id`
    - Success: 204, no body.
    - Errors: 403 for an order the wizard did not create; 409 while a run is running.

The waiting-list routes (`/api/waitlist...` and `/api/admin/waitlist...`) are in "Waiting list" below.

## Share links

A finished book can be shared as a read-only link that needs no sign-in. `OrderView.share` is a `ShareView
{ url, createdAt }` (`url` is the relative reader path `/?share=<token>`) or `null` when no link exists. A token
matches `SHARE_TOKEN` (`/^[A-Za-z0-9_-]{32,64}$/`, base64url, 32 characters = 192 bits from a CSPRNG).

- `POST /api/orders/{id}/share`: owner only, through the same loader as every write (admins and other users get
  404). Creates a link or replaces the existing one (a new token; the old one stops working). 409 when the order
  has no finished book (`readerUrl` is null) or a run is running. 200 `ShareView`.
- `DELETE /api/orders/{id}/share`: owner only (admins and other users get 404). Revokes the link. 204, also when
  none exists.
- `GET /api/share/{token}/book/{path...}`: no sign-in. Serves only the order's reader files (area `orders`, the
  same path and type rules as `GET /api/orders/{id}/book/...`). 404 for a malformed, unknown or revoked token
  (checked first, the same body for all), and for a missing file or an unknown type. 400 `bad path` only for
  malformed path segments after a valid token (the book-file rules). Never 401, and it never reveals whether an
  order exists. Headers: `cache-control: private, no-cache`, `x-robots-tag: noindex`, `referrer-policy: no-referrer`.
  It never serves photos, work files or the PDF.
- Deleting an order deletes its link.

Reader rule: `/?share=<token>` loads `/api/share/<token>/book/book.json`. In that book, an asset path of the form
`orders/<id>/<rest>` goes to `/api/share/<token>/book/<rest>`.

Limits: share links work only where `/api` exists (the local dev API and the hosted dev site). A production build
without the API shows the "link does not work" notice. The token travels in the URL path, so browser history, chat
previews and platform request logs may record it; replacing or revoking the link is the remedy.

## Catalog

The catalog lists the books the reader offers. Types are in `src/create/api-types.ts` (`Catalog*`, `AdminCatalog*`).
A book id matches `BOOK_ID` (`/^[a-z0-9][a-z0-9-]{0,39}$/`). `hanukkah` (`DEFAULT_BOOK_ID`) has `bundle.bookUrl`
`/book/book.json` while its record is `static`; a `stored` book (all books made or imported by the engine) has `/api/books/<id>/book.json`. Limits: title `CATALOG_TITLE_MAX` 120, subtitle
`CATALOG_SUBTITLE_MAX` 200, ages `CATALOG_AGES_MAX` 40, `sortOrder` an integer 0 to `CATALOG_SORT_MAX` 9999,
`version` matches `CATALOG_VERSION` (`x.y.z`), `language` matches `CATALOG_LANGUAGE`, status one of `draft`,
`published`, `hidden`, at most `CATALOG_MAX_ENTRIES` 200 entries. `coverImage` is at most 300 characters. Text fields
may not hold control characters.

- `GET /api/catalog`: no sign-in. Published entries only, sorted by `sortOrder` then `title` (compared by code point). 200 `CatalogListView`.
  There is no built-in entry: only stored entries are listed. `source` is `"built-in"` when the store has no entries or the read fails, else `"database"`.
- `GET /api/admin/catalog`: all statuses. 200 `AdminCatalogListView`.
- `PUT /api/admin/catalog/{id}`: body `AdminCatalogInput`. 200 `CatalogEntryView`. 400 for an invalid id or field
  (per the limits above), a `bundle.kind` other than `static` or `stored`, a `bundle.bookUrl` other than the book's URL from
  the rule above, or `personalizable: true` for a stored book whose version at `version` is not ready for families
  (the message gives the reason; contract: [book-engine.md](book-engine.md), "Families tick"). 409 when `expectedUpdatedAt` is given and differs, or on a concurrent write, or when
  `CATALOG_MAX_ENTRIES` would be exceeded.
- `DELETE /api/admin/catalog/{id}`: 204. 409 for `hanukkah`. Removes the entry only, never files or orders.

All admin catalog routes answer 401 when signed out and 404 to non-admins (the same admins as /api/admin/*).

Orders: `POST /api/orders` takes an optional `baseBook` (default `"hanukkah"`); 400 `this book cannot be
personalized` unless the id is a published, personalizable entry of `GET /api/catalog`'s list. `OrderView.baseBook`
is always set; old orders report `"hanukkah"`. A local `family.json` gets `baseBook` when the client sent it; the hosted order record
always stores it. The hosted order also stores `baseBookVersion`, the stored version the run uses (pinned at creation;
[book-engine.md](book-engine.md), rule 9).

## Site pages (search engines)

Anonymous GET (and HEAD) routes beside `/api/catalog`; code in `api/src/core/site-serve.ts` (reading) and `site-render.ts` (pure
rendering). The public address is `SITE_URL`; unset (or not an http(s) address) makes the sitemap and the book pages answer 404, and
the Host header is never used. Publishing a book changes them at once (no deploy); a cached copy lives 5 minutes plus
`stale-while-revalidate`.

- `GET /api/site/sitemap.xml`: `application/xml`. Absolute URLs for `/library.html` (the home page is not listed; on the dev site `/` is the home page and the reader is `/?book=<id>`) and `/books/<id>` of every
  `published` book, with `lastmod` from the record's `updatedAt` (omitted when it is not a W3C datetime) and the cover as `image:image`.
- `GET /api/site/books/<id>`: a small HTML page without script: title, subtitle, ages, cover, a short description (at most 160
  characters, cut at a word), the page titles, the first story page, a "Read the book" link (`/?book=<id>`, for every book) and a link
  to the library. The head has the canonical link `/books/<id>`, Open Graph, Twitter card and JSON-LD (`Book`). Its own Content-Security-Policy
  has no script and no inline style (the style sheet is `GET /api/site/style.css`). A draft, hidden, unknown or badly named book is one plain
  404 page with `noindex`.
- Behind the Static Web App, `/sitemap.xml` and `/books/*` are rewritten to these addresses (`infra/swa-dev/staticwebapp.config.json`); the
  page takes the book id from the path, or from the path of the header `x-ms-original-url` (only a valid book id is used).
- `/robots.txt` is a real file of the site (`infra/swa-dev/robots.txt`, with the Sitemap line added by the deploy from `SITE_URL`). Answers of
  `/api/orders`, `/api/admin`, `/api/auth`, `/api/support` and `/api/share` carry `x-robots-tag: noindex`; a reader page opened with `?order=` or
  `?share=` has a robots `noindex` meta tag. The reader itself declares no canonical link (it cannot know the public address). A book named by `x-ms-original-url` is answered `private` with `vary: X-MS-Original-URL`.

## Support

Signed-in people can ask the admins for help in threaded conversations. Every route needs a signed-in user (401
when signed out, as every route). Types: `SupportThreadSummary`, `SupportThreadView`, `AdminSupportThreadSummary`,
`AdminSupportThreadView` in `src/create/api-types.ts`. A thread id matches `SUPPORT_THREAD_ID`
(`^[a-z0-9]{20,40}$`, random); a malformed id answers 404.

Customer routes (own threads only, never internal notes):

- `GET /api/support/threads`: `SupportThreadSummary[]`, own threads only, newest activity first.
- `POST /api/support/threads` `{ subject, body, orderId? }`: 201 `SupportThreadView`. `orderId` must be one of the caller's orders (else 404); 400 on validation.
- `GET /api/support/threads/{tid}`: `SupportThreadView`; another person's thread answers 404. Marks the thread read for the customer. Never includes internal notes.
- `POST /api/support/threads/{tid}/messages` `{ body }`: 201 `SupportThreadView`; reopens a closed thread.
- `POST /api/support/threads/{tid}/close`: 200 `SupportThreadView`.
- `POST /api/support/threads/{tid}/reopen`: 200 `SupportThreadView`.

Admin routes (hosted only; non-admins get 404 like every `/api/admin` route):

- `GET /api/admin/support?status=open|closed|all` (default `open`): `AdminSupportThreadSummary[]`, open first, then newest activity; carries the unread-for-admins flag, the customer email or null, the assignee and `messageCount` (customer messages and support replies; internal notes are not counted).
- `GET /api/admin/support/{tid}`: `AdminSupportThreadView` with all messages and notes, the linked order id and, when the order still exists, its `readerUrl`/`pdfUrl` as the admin books route gives them, and the customer's `userId` for the person page. Marks the thread read for admins.
- `POST /api/admin/support/{tid}/messages` `{ body }`: 201 `AdminSupportThreadView`, an admin reply; the customer sees the author as "Support".
- `POST /api/admin/support/{tid}/notes` `{ body }`: 201 `AdminSupportThreadView`, an internal note the customer never sees.
- `PUT /api/admin/support/{tid}` `{ status?: "open"|"closed", assignee?: string|null }`: 200 `AdminSupportThreadView`; the assignee must be OWNER_EMAIL or an admin-list email, else 400.

Internal notes and admin status or assignee changes do not change the customer's `updatedAt` or the order of the
customer's thread list; the customer-visible `updatedAt` is the time of the last customer-visible entry (customer
message or support reply) or customer close/reopen. An admin reply to a closed thread keeps it closed; only a
customer message, the customer reopen route or an admin `PUT` status change reopens it. `close` and `reopen`
take no body. The thread record keeps a single `updatedAt`, which is this customer-visible time; it also orders the
admin list, so internal notes do not move a thread up.
`GET /api/support/threads/{tid}` marks the thread read and answers the state after that (`unread: false`);
`GET /api/admin/support/{tid}` does the same for admins. Subject and body are trimmed; control characters other than
newline and tab are rejected with 400 (a CRLF pair counts as a newline). An `orderId` that is not a string answers
400; a string that is malformed or not one of the caller's orders answers 404. Lists are ordered by newest
`updatedAt` first, ties by `id` descending.

Limits: subject 1-120 characters and body 1-4000 characters after trim (`SUPPORT_SUBJECT_MAX`,
`SUPPORT_BODY_MAX`; 400 otherwise); at most 200 messages and notes per thread (409 when full); at most 10 customer
messages (new threads included) per user per rolling hour (429 `{ "error": "too many messages; try again later" }`);
JSON body at most 16 KB (413 "the body is too big"). The 200-entry cap counts notes, `messageCount` does not. A message post checks in this order: the thread (404), the body (415, 413, 400), a full thread (409), then the hourly limit (429).

Email notices are best-effort and never fail the request. A new customer message emails each admin address
(OWNER_EMAIL and the admin list, each only when it contains "@"); an admin reply emails the customer's account email
when it contains "@". Subject and body hold no message text, only a fixed sentence that names the title of the order's book (neutral wording when it cannot be read) and, when `SITE_URL` is set, a
link (`<SITE_URL>/admin.html#support/<tid>` for admins, `<SITE_URL>/create.html#support/<tid>` for customers). The
local API logs an email as one line without addresses or text.

Local API: the customer routes only (no admin routes, no email). One fixed dev user owns every thread, and threads are kept in `family-test/.support/<tid>.json`. With `FAMILY_UX_FAKE=1` it also answers `POST /api/support/threads/{tid}/__fake-reply` `{ body }` (201 `SupportThreadView`), a test-only support reply that marks the thread unread; the route does not exist otherwise and the hosted API has no such route.

Retention: there is no delete route and no expiry for support threads. Deleting the linked book (hosted `DELETE /api/orders/{id}`, or "Delete everything" in the local wizard) leaves its threads and their message text in place; an admin view of such a thread keeps the order id and has `readerUrl` and `pdfUrl` null. Threads stay until removed by hand. After a hosted delete of a book, its backup copies last 7 more days (see decision 8 in [backend.md](backend.md)).

Message text is never logged and never put in audit entries or errors. Audit actions: `support.create`,
`support.reply`, `support.note`, `support.status`, `support.assign`, each with the thread id and userHash only.

## Waiting list

Visitors join a waiting list with an email address, then answer nine questions (spec: [waitlist.md](waitlist.md)).
Types, choices (`WAITLIST_CHOICES`), question texts (`WAITLIST_QUESTIONS`), limits (`WAITLIST_LIMITS`) and the allowed
`list` and `variant` values (`WAITLIST_LISTS`, default `family-books-2027`; `WAITLIST_VARIANTS`, default `a`) are in
`src/create/api-types.ts`.

Every waiting-list answer carries `cache-control: no-store` and `x-robots-tag: noindex`. No answer echoes a stored
email or answer to the anonymous caller.

### Anonymous routes

No sign-in. Without a waiting-list store, `POST /api/waitlist` and `/answers` (and the admin routes) answer 503, and
`/visit` answers 204. The local dev API (`scripts/create-api/server.mjs`) serves these three routes, file-backed under
`family-test/.waitlist/`, with its rate counts in memory and the join and answers limit set by `WAITLIST_RATE_LIMIT`
(default 10); it has no admin waiting-list routes.

`POST /api/waitlist` and `POST /api/waitlist/answers` check in this order: (a) the body: over 16 KB is 413, and the
JSON `Content-Type` rule (415) applies as on other JSON routes; (b) the rate limit, counted first: an over-limit call
is 429 and nothing else happens; (c) the honeypot (join only): filled answers the same 200 shape and stores nothing;
(d) validation (400). `POST /api/waitlist/visit` checks its rate limit first and always answers 204.

- `POST /api/waitlist`: body `WaitlistJoinRequest` `{ email, adult, website?, list?, variant? }`.
  - `email` is trimmed, lower-cased and validated (one `@`, a dot in the domain, at most 254 characters). `adult` must
    be `true`. An unknown `list` or `variant` falls back to the default.
  - Success: 200 `WaitlistJoinResponse` `{ token }`, for a new and for an existing email (identical shape, no hint
    which). A filled honeypot (`website` non-empty) answers the same 200 with a random token and stores nothing.
  - Errors: 400 `{ error, problems }` on bad input; 429 `{ "error": "too many tries; try again later" }` over the limit
    (10 per hour per client IP, counted together with `/answers`).
  - Row: its id is `w-` plus the hex SHA-256 of the normalized email, so one email is one row. A new row has
    `stage: "email"` and `submitted_at` = now. For an existing row the stage, answers and `submitted_at` are kept,
    `list_id` and `variant` are updated, and a new token replaces the old one.
  - Token: `<rowId>.<secret>`, the row id (`w-` plus 64 hex characters) of the caller's own email, a dot, and a secret
    of 24 random bytes in base64url (32 characters). The row stores only the SHA-256 of the secret (`tokenHash`), with
    `tokenExpiresAt` = now + 24 h. The answers route finds the row by the id part (no lookup by token, no pointer
    documents) and compares the hash in constant time. A honeypot token has the same shape with a random id that
    matches no row.
- `POST /api/waitlist/answers`: body `WaitlistAnswersRequest` `{ token, answers }`.
  - Every single-choice field must be one of its choices. A multi-choice array is non-empty, has no repeats and holds
    only choices. `<field>_other` is accepted only when that field's value is or contains `"Other"`; it is trimmed and
    1 to 100 characters. `anything_else` is at most 1000 characters. Unknown keys are a 400.
  - Success: 204, no body. The row becomes `stage: "complete"`, `submitted_at` = now, and the token is cleared.
  - Errors: 400 `{ error, problems }` on bad input; 404 `{ "error": "not found" }` for a token that is unknown, used,
    expired or does not match `^w-[0-9a-f]{64}\.[A-Za-z0-9_-]{32}$` (one message for all); 429 as for
    `POST /api/waitlist` (the same limit).
- `POST /api/waitlist/visit`: body `WaitlistVisitRequest` `{ list?, variant? }` (unknown values fall back to the
  defaults).
  - Adds 1 to the day counter `v-<list>-<variant>-<YYYY-MM-DD>` (UTC). No IP, cookie or user agent is stored with it.
  - Answers: always 204, also over its own limit of 30 per hour per client IP, when it counts nothing.

For the rate limits the limiter keeps a SHA-256 of the client IP (not the IP) in the `codes` container for at most one
hour, as the sign-in limiter does; nothing else about the caller is stored.

### Admin routes (hosted only)

The admin check of every `/api/admin/*` route applies: 401 when signed out, 404 to non-admins.

- `GET /api/admin/waitlist?list=` → 200 `WaitlistSummaryView`: visits (total and by day), sign-ups (`email` only,
  `complete`, `total`), `conversion` (total sign-ups divided by visits; `null` with no visits) and counts for each
  choice of each question.
- `GET /api/admin/waitlist/rows?list=&cursor=&limit=` → 200 `WaitlistRowsView` `{ rows, next }`, newest
  `submitted_at` first. `limit` is 1 to 100, default 50; `next` is the `cursor` of the following page or `null`.
- `GET /api/admin/waitlist/export.csv?list=` → 200 `text/csv; charset=utf-8` with
  `content-disposition: attachment; filename="waitlist-<list>.csv"`. The header row is

  ```text
  email,submitted_at,variant,list_id,stage,situation,situation_other,outcome,outcome_other,obstacle,obstacle_other,budget,anything_else,format,language,language_other,ages,stories,stories_other
  ```

  Multi-choice values are joined with `"; "`; quoting follows RFC 4180; any cell that starts with `=`, `+`, `-`, `@`,
  a tab or `\r` is prefixed with `'` (formula-injection guard).
- `DELETE /api/admin/waitlist/{id}` → 204. 404 for an unknown id, and for any id that is not a `w-` row id, so visit
  counters cannot be deleted. Audit action `waitlist.delete`, without the email.

Local API: the three anonymous routes only (file-backed), not the admin routes.

## Sign-in (hosted only)

The hosted API signs people in itself with emailed one-time codes (code in `api/src/auth/routes.ts`; rules and settings
in [backend.md](backend.md), "Sign-in (own accounts)"). The local dev API has no `/api/auth` routes. Type: `AuthMeView
{ email, profile, needsProfile }` in `src/create/api-types.ts`.

For every `/api/auth/*` route:

- 404 `not found` for any other path or method under `/api/auth`, including the earlier Entra sign-in's email callout
  route, which is removed.
- 403 `wrong origin` from the Origin rule (see "Hosted API" below), before anything else.
- 503 `sign-in is not set up` when the code or session store (or the account lookup by email) is missing.
- A JSON body must be sent as `application/json` (415 otherwise), at most 4 KB (413) and valid JSON (400).
- None of these routes needs a signed-in user; only `GET /api/auth/me` and `PUT /api/auth/profile` answer 401 when
  signed out.

Routes:

1. `POST /api/auth/start`
   - Body: `{ email, website? }`. `email` is trimmed and lower-cased (3 to 254 characters, one `@`, no spaces). `website`
     is the honeypot and must be empty or absent.
   - Success: 202 `{ ok: true }`, the same whether or not an account exists. It emails a 6-digit code, valid 10 minutes,
     that replaces any earlier code for that email. A filled `website` (with a valid email) also gets 202, and nothing is stored or sent.
   - Errors: 400 `enter a valid email address`; 503 `sign-in email is not set up` (no email sender); 429 `too many sign-in
     codes; wait a little and try again` (less than 30 seconds since the last code for that email, or more than 5 codes
     per email, 20 per IP or `AUTH_MAX_SENDS_PER_HOUR` for the whole site in the last hour); 502 `the sign-in email could
     not be sent; try again` (the code is dropped).
2. `POST /api/auth/verify`
   - Body: `{ email, code }`.
   - Success: 200 `AuthMeView { email, profile, needsProfile }` (as in `me`) with `Set-Cookie:
     __Host-fb_session=<token>; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=<AUTH_SESSION_DAYS × 86400>`. The
     person's account is found by email (ignoring case) or made.
   - Errors: 429 `too many tries; wait a little and try again` (more than 30 tries from one IP in an hour; checked
     before the body's fields); 400 `enter a valid email address`; 400 `the code is wrong or has expired` (a wrong, expired
     or missing code, not 6 digits, or a code already tried 5 times, which is then void).
3. `GET /api/auth/me`
   - Success: 200 `AuthMeView { email, profile, needsProfile }` of the signed-in person (under `AUTH_MODE=dev`,
     `DEV_USER_EMAIL` or `dev user`). `profile` (`ProfileView` or null) comes from the signed-in account;
     `needsProfile` is true exactly when there is no profile or its name is empty.
   - Errors: 401 `sign in first`.
4. `POST /api/auth/logout`
   - Body: none, or `{ everywhere?: boolean }`.
   - Success: 204, no body, with `Set-Cookie: __Host-fb_session=; ...; Max-Age=0`. Ends this browser's session; with
     `everywhere: true` (and a live session) it ends every session of that person. Also 204 without a cookie.
   - Errors: 400 `the body must be a JSON object`; 400 `everywhere must be true or false`.
5. `PUT /api/auth/profile` (signed in)
   - Body: `ProfileInput` `{ name, heardFrom?, place?, updatesOptIn? }`. Strings are trimmed. `name` is 1 to 80
     characters with no control characters; `place` is at most 80 characters with no control characters, and empty
     means null; `heardFrom` is one of `HEARD_FROM` or null. Absent: `heardFrom` null, `place` null, `updatesOptIn` false.
   - Success: 200 `ProfileView`, stored on the signed-in person's account. Nothing is sent for `updatesOptIn`.
   - Errors: 400 with a plain message for an invalid body or field; 401 `sign in first`; 409 `your details changed at
     the same time; try again` (the save hit a concurrent change twice).

The sign-in page (`sign-in.html`, `src/sign-in.ts`), opened as `/sign-in.html?next=<path>`:

1. Step 1 asks for the email address and sends `POST /api/auth/start` with `{ email, website }` (`website` is a hidden
   field people leave empty).
2. On 202 it shows step 2, "We sent a 6-digit code to …", with a code field, "Sign in", "Send a new code" (`start`
   again) and "Use another email" (back to step 1).
3. "Sign in" sends `POST /api/auth/verify` with `{ email, code }`; on 200 the page reads `GET /api/auth/me`. With
   `needsProfile` it shows the form "About you", which saves with `PUT /api/auth/profile` and then goes to `next`;
   else it goes to `next` at once. `next` must be a path on
   this site (starts with `/`, not `//` or `/\`, at most 300 characters, no spaces or control characters, same origin);
   anything else goes to `/create.html`.
4. Each other answer shows one plain sentence (400, 429, 502, 503, a network failure, anything else). The email and the
   code stay in the page's memory only.

`/sign-in.html?about=1` opens the same form again (headed "Your details" once there is a name). A signed-in person
goes straight to it; a signed-out person signs in first. The wizard's account line has a "Your details" link to it
(`/sign-in.html?about=1&next=/create.html`).

The wizard's 401 panel, the reader's sign-in notice and the admin page link to `/sign-in.html?next=` plus the page the
person is on (path, query and hash); the signed-out page's "Sign in again" uses `next=/create.html`. The wizard and the
admin page show "Signed in as <email> · Sign out" from `GET /api/auth/me`; "Sign out" sends `POST /api/auth/logout`
and then opens `/signed-out.html`.

## Hosted API (Phase 2a)

The hosted API (Azure Functions, `api/`; architecture in [backend.md](backend.md)) serves the same routes and
bodies as above, with these differences:

- Every route answers 401 `{ error }` when the caller is not signed in, except `GET /api/share/{token}/book/...`, which needs no sign-in (see "Share links"), the sign-in routes (see "Sign-in" above) and the three anonymous waiting-list routes (see "Waiting list" above). Signed in means the cookie `__Host-fb_session` of a live session.
- Another user's order answers as an unknown order: 404 (`DELETE` answers 403). `POST /api/orders` stores the
  signed-in user as the order's owner.
- The localhost rule (403 by `Host` / `Origin`) applies only to the dev API. The hosted API has its own Origin rule:
  any request other than GET or HEAD whose `Origin` header is present and differs from `SITE_URL`'s origin answers 403
  `wrong origin` (no check when `SITE_URL` is unset or under `AUTH_MODE=dev`).
- `readerUrl` is `/?order=<id>` once the order's `book.json` is stored, else `null` (see "Hosted reader" below).
  `pdfUrl` is the API route (`/api/orders/:id/pdf`).
- `pages[].imageUrl` and the run's steps update while a run goes at the hosted workflow's persist interval
  (about 20 s), not per file. `run.current` is the exception: it is written to the order record about every 2 s.

## Book engine (hosted only)

The routes that make and publish books (`/api/admin/projects...`, admin only) and the anonymous reader routes
(`/api/books/{id}/book.json`, `.../v/{version}/book.json`, `.../images/{name}`, `.../coloring/{name}`) are in
[book-engine.md](book-engine.md), HTTP. The wire types are in `src/create/api-types.ts` (section "Book engine").
The local wizard API has none of them.

## Admin API (hosted only)

Admin match: the principal's email (case-insensitive) or userId equals `OWNER_EMAIL` or a stored admin entry.
Every `/api/admin/*` route answers 404 `{error:"not found"}` to a signed-in non-admin and 401 when signed out.
Types are in `src/create/api-types.ts` (`Admin*`). The support routes under `/api/admin/support` are described in "Support" above, and the `/api/admin/waitlist` routes in "Waiting list".

- `GET /api/admin/me` → 200 `AdminMe`.
- `GET /api/admin/people` → 200 `AdminPerson[]`, sorted by `lastSeen` descending.
  `AdminPerson` includes `name`, `heardFrom`, `place` (each null without a profile) and `updatesOptIn` (false without
  one).
- `DELETE /api/admin/orders/{orderId}` → 204. Removes the order's files and record, as the owner's own delete does.
  The cost entries stay, and the id stays in the owner's `orderIds`, so the spend still counts. 404 unknown order; 409
  while its run is running. Audit action `admin.order.delete`.
- `DELETE /api/admin/people/{userId}`, body `AdminPersonDeleteInput` `{ confirmEmail }` → 200
  `AdminPersonDeleteResult` `{ userId, orders, threads }`. A full erase: the person's orders and their files, cost
  entries, support threads, sessions, the login code (`c-`) and send-rate (`r-email-`) records, then the account. The
  body is checked first (415, 413, 400); then 404 unknown person; 403 for the owner, an admin or oneself; 400 when
  `confirmEmail` does not match the stored email (ignoring case); 409 when any of their orders is running. An account
  with no stored email cannot be erased (400). Audit action `admin.person.delete`, with the user hash only.
- `PUT /api/admin/people/{userId}/cap`, body `{ capUsd: number | null }` (null clears; else a number above 0 and at most 500) → 200
  `AdminPerson`; 400 on a bad value; 404 unknown person; 409 if the person changed at the same time (retry).
- `PUT /api/admin/people/{userId}/email`, body `{ email: string }` → 200 `AdminPerson`. The owner links a sign-in
  email to an account whose stored email is not an address (null or a display name, as some accounts made under the
  earlier Entra sign-in have), so that person's next code sign-in finds this account. Rules, checked in this order:
  - 403 `only the owner can link a sign-in email` for any other admin.
  - 400 `enter a valid email address` when the body is not an object or `email` is not valid by the sign-in rule (it
    is trimmed and lower-cased like a sign-in address and stored that way).
  - 404 `unknown person`.
  - 409 `this person already has a sign-in email` when the stored email already contains `@`. A linked address cannot
    be changed through the API; a wrong link is corrected in the accounts container.
  - 409 `another account with books already uses this email` when the sign-in lookup by email finds a different
    account with at least one book (skipped when code sign-in is not set up).
  - 409 `the person changed at the same time; try again` after one retry on a concurrent change.

  On success the email is stored on the account, the audit log gets `admin.email`, and the answer is the person view.
  The person keeps their books after their next sign-in: the lookup by email prefers the account with more books, then
  the earlier one. Refusals and logs never repeat the email; the person view in the 200 answer shows the
  linked address.
- `GET /api/admin/people/{userId}/books` → 200 `AdminBook[]`. Deleted books are listed with `deleted: true` and
  zeros/nulls where the order is gone; spend comes from the cost log.
- `GET /api/admin/orders` → 200 `AdminOrder[]` (an `AdminBook` plus `ownerId`, `ownerEmail` and `baseBook`, `"hanukkah"` when the order has none). Every order id on every account, each id once (an id on two accounts is listed once, under the first account in account list order). Deleted orders have `deleted: true`, `baseBook: ""` and the zeros/nulls of the per-person books route. Sorted live first, then `updatedAt` descending (ties by `orderId` ascending); deleted ones follow (their `createdAt` is "") ordered by `orderId` ascending. Read-only; 404 non-admin, 401 signed out.
- `GET /api/admin/books/{orderId}/costs` → 200 `AdminCost[]`, oldest first; 400 on a bad order id.
- `GET /api/admin/settings` → 200 `AdminSettings`; `PUT /api/admin/settings`, body `{ userCapUsd, orderCapUsd }`
  (each a number above 0 and at most 500) → 200 `AdminSettings`; 400 on a bad value; 409 if the settings changed at
  the same time (retry).
- `GET /api/admin/admins` → 200 `AdminAdmins`; `PUT /api/admin/admins`, body `{ admins: string[] }` (each a
  non-empty string up to 200 characters; an entry containing `@` is an email and is stored lower-cased, any other
  entry is a userId matched exactly; at most 50) → 200 `AdminAdmins`; 409 if the settings changed at the same time (retry). The owner is always admin and is not stored
  in the list.

### Admin read access to orders

Admins may also `GET /api/orders/{id}`, `GET /api/orders/{id}/pdf`, the book route below, and
`GET /api/orders/{id}/files/{kind}/...` for kinds `sheets`, `images`, `coloring`, `masters` of any order
(read-only). `files/photos/...` and all other order routes stay owner-only.

### Hosted reader

`GET /api/orders/{id}/book/{path...}` (1 to 4 segments, each `[A-Za-z0-9._-]+`, no `..`) answers the order's
reader file (stored area `orders`, e.g. `book.json`, `images/page-00.jpg`, `coloring/...`) with its content type
and `Cache-Control: private, no-cache`. Owner or admin only (others 404, signed out 401); a missing file 404; a
bad path 400. The hosted `OrderView.readerUrl` is `/?order=<id>` when the order's `book.json` is stored, else
null. `AdminBook.readerUrl` follows the same rule.

### Limits

- One running book per person: `POST /api/orders/{id}/run` answers 409 "You already have a book being made.
  Wait for it to finish, then try again." while another order of the same owner is running.
- Allowance: `POST /api/orders/{id}/run` answers 402 with "You have used your free allowance of $X. Ask the
  person who sent you the link if you need more." when under $0.01 is left; `GET .../estimate` carries
  `allowanceLeftUsd`.
- Settings precedence: database settings, else `USER_CAP_USD` (default 20) and `FAMILY_ORDER_CAP` (existing
  default); a person's `capOverrideUsd` replaces `userCapUsd` for that person.
