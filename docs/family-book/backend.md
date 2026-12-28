# Family book: hosted back end (Phase 2a)

Phase 2a of the family-book plan builds the hosted back end: an Azure Functions API that serves the wizard
contract ([ux-api.md](ux-api.md)) to signed-in users, keeps each family's data private in Azure storage, runs the
existing book pipeline as a Durable workflow, logs AI cost per order and is described in Terraform for a dev
environment. Nothing is deployed and nothing paid is called in this phase (the dev site has since been deployed and is shared as a free preview): it builds, validates and runs locally
against mocks. The per-person spend allowance and the admin portal have shipped (see [Allowance, admins and the hosted reader](#allowance-admins-and-the-hosted-reader)), and so has support messaging (see its bullet in that section). Stripe payments, the bot check and the retirement of the Vite dev API are later phases.

## Architecture

```mermaid
flowchart LR
  W[Wizard /create.html<br/>sign-in page /sign-in.html] -->|same-origin /api| SWA[Static Web App<br/>linked backend, no sign-in provider]
  SWA -->|cookie __Host-fb_session| CA[Container App: Functions host<br/>Node 22, sharp, Chromium]
  CA --> COS[(Cosmos DB serverless<br/>orders, costs, audit, accounts, settings, support, catalog, codes, sessions, waitlist)]
  CA --> BLOB[(Blob Storage<br/>photos, work, orders, pdf)]
  CA -->|Durable hub familybook| ACT[Activities: describe, characters, book]
  ACT -->|rebuilt workspace + runFamilyBook| PIPE[scripts/family pipeline]
  PIPE --> F[Foundry: Claude + image deployment]
  CA -.-> KV[Key Vault via managed identity]
  CA -->|managed identity| ACS[Azure Communication Services<br/>email from noreply@moedim.dev]
```

The API core is transport-neutral (`CoreRequest` in, `CoreResponse` out); the Functions adapter and the tests
both call it. Storage, auth and the workflow sit behind ports, so tests and local runs use a filesystem store
(`STORE=fs`) and mocks.

## Decisions

The row numbers follow the Discovery Summary of the goal (rows 1 and 15–17 are scope and process, not architecture).

| # | Decision | Options not taken |
|---|----------|-------------------|
| 2 | Infrastructure as code is Terraform (azurerm 5.x) in `modules/` and `resources/<domain>/` (terraform-azure pack layout). The Bicep of the foundation site (`infra/main.bicep`, `infra/deploy.sh`) is left unchanged. | Extend the Bicep. |
| 3 | One Azure Functions app (Node 22, TypeScript, v4 model, `durable-functions`) shipped as a container image (it needs `sharp` and Playwright Chromium for the PDF) on Azure Container Apps, consumption profile, scale to zero; image in ACR. | Flex Consumption plus a Container Apps Job for the PDF; Functions Premium (about $150 a month idle). |
| 4 | A dev Static Web App (Standard) in Terraform (created with azapi, so its app settings and deployment token stay out of state), with the Container App as its linked backend, so the wizard keeps calling same-origin `/api`. `create.html` is built only when `VITE_CREATE=1`; the production foundation build is unchanged. | — |
| 5 | Sign-in is the API's own (goal `own-accounts`, replacing SWA built-in auth with Entra External ID): emailed 6-digit one-time codes, no passwords, and a session cookie `__Host-fb_session`; accounts, codes and sessions live in the project's Cosmos DB. The API reads only that cookie, never `x-ms-client-principal`. An existing account is matched by email, so its old userId and its orders stay. Local dev uses `AUTH_MODE=dev` (one fixed dev user, accepted only from localhost). Details: [Sign-in (own accounts)](#sign-in-own-accounts). | Keep Entra External ID; passwords, passkeys, social logins; Cloudflare Turnstile. |
| 6 | Every order stores its owner id. Every `/api/orders/:id...` route answers 401 when not signed in; another user's order answers as an unknown order (404; `DELETE` 403). | — |
| 7 | Same routes and bodies as ux-api.md; the hosted rules are added there. Photo upload and file download go through the API (5 MB limit kept); per-file SAS links wait for the wizard changes of Phase 3/4. | SAS upload and download now. |
| 8 | Blob Storage with private containers `photos`, `work` (sheets, masters, state), `orders` (reader copies, `book.json`), `pdf`; a lifecycle rule deletes `photos` blobs 30 days after the last change. Deleted blobs of the data account stay recoverable for 7 days (soft delete) and Cosmos DB keeps 7 days of continuous backup, so a deleted book leaves the backups after 7 days, and a photo removed by the 30-day rule is gone after about 37 days. In effect since 2026-12-13 (see [resources/README.md](../../resources/README.md)). Cosmos DB serverless containers `orders`, `costs`, `audit`, `accounts`, `settings`, `support`, `catalog`, `codes`, `sessions`, `waitlist`. A filesystem adapter (`STORE=fs`) gives the same ports for local runs and tests. | — |
| 9 | Activities rebuild a temporary workspace from storage in the folder layout `runFamilyBook` already uses (`family-test/<id>`, `orders-work/<id>`, `public/orders/<id>`, `public/book/book.json`), call `runFamilyBook` with `stopAfter` / `redo` via `deps.repoRoot`, then write the outputs back. `scripts/family/` and `scripts/pdf/` are not changed. Stage-level activities (describe, characters, book). | Per-page fan-out (deferred). |
| 10 | The shared image limit: `host.json` `extensions.durableTask.maxConcurrentActivityFunctions: 1` plus Container App `max_replicas` (variable `max_parallel_orders`, default 2) bound concurrent pipeline runs; the pipeline's own pacer stays. | A Durable Entity rate limiter. |
| 11 | Every AI call the pipeline records in its ledger is copied into Cosmos `costs` (order id, kind, model, tokens or image count, latency, outcome, estimated USD); `OrderView` reports spend from the run; the order cap is the database `orderCapUsd` when the `settings` document exists, else `FAMILY_ORDER_CAP` (default 20), and is limited by the person's remaining allowance; the pipeline enforces it as today. | — |
| 12 | Foundry and image keys live in Key Vault, read by the Container App through Key Vault references with a user-assigned managed identity, which also has data-plane roles on Storage and Cosmos (no storage or Cosmos keys). | — |
| 13 | Local run: `npm run api:dev` runs the Functions host with Azurite (`npm run api:azurite`), `STORE=fs`, `AUTH_MODE=dev` and the local Foundry mock (`npm run api:mock-foundry`), so the full flow runs with no Azure and no spend. | — |
| 14 | Deploy runs only from GitHub Actions with OIDC: state storage bootstrap, per-stack plan/apply/gated destroy, an all-stacks run and `deploy-dev` (image and site). Pull requests run offline Terraform checks (`fmt -check`, `validate`, no backend, no plan, no apply); `deploy-dev` with plan builds the image (`docker build`) and plans the `container-apps` stack. Apply and destroy sit behind a protected `dev` environment. No Azure resource is created and no paid call is made without the owner's approval. The storage and databases stacks refuse destroy. | — |
| A1 | Amendment A1: Terraform kept over Bicep; one resource group (layout `single`) instead of one per type; one OIDC app for the `dev` and `dev-plan` environments. | Bicep; one resource group per type; a second low-privilege app for `dev-plan`. |
| 18 | The Durable Functions workflow is kept as the compute. Mitigations: the workflow persists progress periodically, stop statuses are returned and not retried, and a KEDA queue scale rule. | A Container Apps Job running `book.mjs` per order (simpler, 24 h timeouts). |
| 19 | Sign-in emails: an Entra OnOtpSend custom authentication extension calls `POST /api/auth/otp-send`, dispatched inside `handleHttp` (the Functions host picks a route by function name, so no separate function is registered). The Entra bearer token is checked in code (RS256, `exp`, audience = the extension app id, caller app id, v2 `ciamlogin.com` issuer). ACS sends from `noreply@moedim.dev` with the API's managed identity and a custom least-privilege role on the reused existing-workload Communication Service. HTML and plain text, no images or tracking. No personal data is logged (only a correlation id). No retry: a send failure answers 500 and Entra falls back to its own email. Superseded by decision 5's own sign-in: the route and its `OTP_*` settings were removed in goal `entra-leftovers`, and its auth exclusion was never applied; the ACS sender now also sends the own sign-in codes. | A function name sorting before `api`; a second identity provider on the Container App; a separate small Function app; the built-in "Communication and Email Service Owner" role. |

## Ports

`api/src/ports.ts` is frozen; later tasks build against it (fields may gain optional members only):

- `Principal`, `CoreRequest`, `CoreResponse`: identity and the transport-neutral request and response.
- `OrderRecord` (with `RunRecord`, `FamilyDoc`) and `OrderStore` (`create`, `get`, `put` with optimistic concurrency
  through `etag`, rejecting with `ConflictError`; `delete`; `listByOwner`; `findByShareToken`). `OrderRecord.share` is the optional `{ token, createdAt }` of the read-only share link (deleting the order deletes it).
- `FileStore` over the areas `photos`, `work`, `orders`, `pdf` (relative `/`-separated paths, never absolute, never
  containing `..`).
- `CostLog` (`CostEntry`; `add`, `listByOrder`, `sumByOrders`, and `deleteByOrders`, which returns the number of entries removed and is used only by a full erase of a person) and `AuditLog` (`AuditEntry`: no names, emails or photos; support audits carry the optional `threadId`).
- `AccountRecord` and `AccountStore` (`get`, `put`, `list`, `delete`; a missing id is not an error): one record per signed-in person (`id` is the userId, `email`, `firstSeen`, `lastSeen`, `orderIds` including deleted orders, `capOverrideUsd`, and the optional `profile`: `ProfileRecord`, the fields of `ProfileView`; a malformed one reads as null). `put` creates when `etag` is absent, else replaces optimistically. The optional `findByEmail(email)` finds the account whose `email` matches, ignoring case (with several, the one with the most `orderIds`, then the earliest `firstSeen`); absent means code sign-in is not set up.
- `SettingsRecord` and `SettingsStore` (`get`, `put`, same rule): the single document `global` (`userCapUsd`, `orderCapUsd`, `admins`, `updatedAt`, `updatedBy`).
- `SupportThreadRecord` (with `SupportEntryRecord`: kind `customer`, `reply` or `note`) and `SupportStore` (`create`, `get`, `put`, an optimistic replace: `ConflictError` on a stale etag, `NotFoundError` when missing, `listByOwner`, `listAll`, `delete`; a missing id is not an error): one record per support conversation, partition `/id`.
- `CatalogRecord` and `CatalogStore` (`list` (null when the container or folder is missing), `get`, `create` (`ConflictError` when the id exists), `put` (optional `ifMatch`, `ConflictError` on a stale etag), `delete`): one record per book, partition `/id`, document id = book id.
- `WaitlistRowRecord`, `WaitlistCounterRecord` and `WaitlistStore` (`getRow`, `putRow` (creates without an `etag`, else replaces; `ConflictError` on a stale etag or an existing id), `incrementCounter`, `listRows` (newest `submitted_at` first, optionally paged), `listCounters`, `deleteRow`): the waiting list.
- `Stores` (`orders`, `files`, `costs`, `audit`, `accounts`, `settings`, `support`, `catalog`, and the optional `codes`, `sessions` and `waitlist`) and `Workflow` (`start`, `status`).
- The sign-in types are in `api/src/auth/ports.ts` (re-exported from `ports.ts`): `CodeStore` (`get`, `put`, `delete`) over
  `LoginCodeRecord` (one pending code per email: id `c-` + SHA-256 of the lower-cased email, a salted `codeHash`, `salt`,
  `expiresAt`, `tries`, `ttl`) and `RateRecord` (one sliding window: ids `r-email-<hash>`, `r-ip-<hash>`,
  `r-verify-<hash>`, `r-global`); `SessionStore` (`get`, `create`, `delete`, `deleteByUser`) over `SessionRecord` (id =
  SHA-256 of the token, `userId`, `email`, `createdAt`, `expiresAt`, `ttl`). An expired record reads as null. The same
  file holds the constants (code length, lifetime, tries, send gap and the hourly limits).
- `ConflictError`, `NotFoundError`; the wizard types (`RunRequest`, `OrderView`, ...) are re-exported as types from
  `src/create/api-types.ts` through a TypeScript project reference (`api/tsconfig.wizard-types.json`).

`api/src/pipeline.ts` is the typed bridge to the `.mjs` pipeline (`runFamilyBook`, `estimateRun`, `parseRedo`,
`validateFamily`, `orderPaths`, ...), declared in `api/src/pipeline-modules.d.ts`.

The shared email sender ports are in `api/src/email/ports.ts`:

- `EmailSender` (`send(message)`, throws on failure; `EmailMessage` has `to`, `subject`, `html`, `text`).
- `EmailSettings` (`mode`, `acsEndpoint`, `sender`), read by `readSupportEmailSettings(env)` in `api/src/email/support.ts` (below).

The support notices and the own sign-in codes (`buildSignInEmail` in `api/src/email/template.ts`) use the same sender through `api/src/email/support.ts`: `supportEmailSender(env)` (undefined when off or incomplete) and `readSupportEmailSettings(env)` need `EMAIL_MODE` and `EMAIL_SENDER` (plus `ACS_ENDPOINT` in `acs` mode).

## Storage layout

Each container maps to the folder the pipeline already uses; an activity rebuilds this workspace in a temporary
directory and writes the outputs back.

| Container (`FileArea`) | Workspace folder |
|------------------------|------------------|
| `photos` | `family-test/<id>/photos` |
| `work` | `orders-work/<id>` |
| `orders` | `public/orders/<id>` |
| `pdf` | `orders-work/<id>/book.pdf` |
| `books` | a published book and its draft: `<bookId>/draft/`, `<bookId>/pool/`, `<bookId>/v/<x.y.z>/book.json` (layout in [book-engine.md](book-engine.md), Storage) |

`family.json` is written into the workspace from the order record.

Four more records are not files: the filesystem adapter keeps `accounts/<sha256(userId)>.json`, `settings/global.json`, `support/<tid>.json` and `catalog/<id>.json` under its root, and Cosmos has the containers `accounts`, `settings`, `support`, `catalog` and `books` (one book project per book, [book-engine.md](book-engine.md)) (partition key `/id`; the settings document id is `global`, a support document id is the thread id, a catalog document id is the book id).

Sign-in records: the filesystem adapter keeps `auth/codes/<id>.json` and `auth/sessions/<id>.json` under its root; Cosmos has
the containers `codes` and `sessions` (partition key `/id`, TTL on with `default_ttl = -1`, so each item's `ttl` in seconds
removes it).

Waiting-list records: the filesystem adapter keeps `waitlist/<id>.json` under its root; Cosmos has the container `waitlist`
(partition key `/id`). One container holds both the rows (`w-<hash>`) and the day visit counters (`v-<list>-<variant>-<day>`).

## Shared names

- Session cookie: `__Host-fb_session`. Sign-in routes: `POST /api/auth/start`, `POST /api/auth/verify`, `GET /api/auth/me`, `POST /api/auth/logout`, `PUT /api/auth/profile`.
- Durable task hub: `familybook`.
- Blob containers: `photos`, `work`, `orders`, `pdf`. Cosmos containers: `orders`, `costs`, `audit`, `accounts`, `settings`, `support`, `catalog`, `codes`, `sessions`, `waitlist`.
- Email app settings: `EMAIL_MODE` (`acs` or `fake`, no default), `ACS_ENDPOINT` (needed in `acs` mode), `EMAIL_SENDER`.
  Without them `POST /api/auth/start` answers 503. Optional `SITE_URL` (the site origin) sets the link in support notice
  emails and is the origin of the Origin check (see [Sign-in (own accounts)](#sign-in-own-accounts)).
- Sign-in app settings (all optional): `AUTH_SESSION_DAYS`, `AUTH_PROXY_HOPS`, `AUTH_MAX_SENDS_PER_HOUR`.
- Removed in goal `entra-leftovers`: the Entra sign-in's route `POST /api/auth/otp-send` (it now answers 404 like any
  unknown `/api/auth` path) and its app settings `OTP_TENANT_ID`, `OTP_EXTENSION_APP_ID` and `OTP_CALLER_APP_ID`. Nothing
  reads the GitHub secrets `FAMILYID_CLIENT_ID`, `FAMILYID_CLIENT_SECRET`, `FAMILYID_OPENID_CONFIG_URL` or the variables
  `OTP_TENANT_ID`, `OTP_EXTENSION_APP_ID` any more; they were deleted in GitHub on 2026-12-13
  ([Switching to own sign-in](../../resources/README.md#switching-to-own-sign-in)).

## Sign-in (own accounts)

Sources: `api/src/auth/routes.ts`, `codes.ts`, `sessions.ts`, `ports.ts`, `api/src/core/auth.ts`, `api/src/core/handler.ts`;
the routes, bodies and statuses are in [ux-api.md](ux-api.md) ("Sign-in").

- **Codes.** `POST /api/auth/start` emails a 6-digit code (`crypto.randomInt`), valid 10 minutes. Only a salted SHA-256
  hash is stored, under an id made from the hashed email; a new code replaces the old one. After 5 wrong tries the code
  is void. Answers never say whether an account exists: `start` answers the same 202 either way.
- **Bot check and limits.** A honeypot field `website` must be empty; a filled one gets the normal 202 and nothing is
  stored or sent. At least 30 seconds between codes for one email, at most 5 codes per email per hour, 20 per IP per hour,
  and `AUTH_MAX_SENDS_PER_HOUR` (default 1000) for the whole site; at most 30 verify tries per IP per hour. Over a limit
  answers 429. The windows are records in the `codes` store.
- **Client IP.** The per-IP limits count the `x-forwarded-for` entry that `AUTH_PROXY_HOPS` (0 to 5, default 1) places
  from the right end (the first entry when there are fewer), else the request's remote host; under `AUTH_MODE=dev`, the
  remote host.
- **Sessions.** A right code makes a session: a token of 32 random bytes (base64url) in the cookie `__Host-fb_session`
  (`HttpOnly; Secure; SameSite=Lax; Path=/`, `Max-Age` of `AUTH_SESSION_DAYS` days, 1 to 365, default 30). Only the
  token's SHA-256 is stored, as the session id. `logout` deletes the session; with `{ everywhere: true }` it deletes every
  session of that person.
- **Who is signed in.** Outside `AUTH_MODE=dev` the API reads the person only from that cookie and its live session
  (`createSessionReader`); `x-ms-client-principal` is never read. `AUTH_MODE=dev` keeps the fixed dev user from loopback.
- **Accounts.** On a code sign-in the account is found by email (`AccountStore.findByEmail`, ignoring case); it keeps its
  userId (an old Entra userId too), so the `ownerId` of its orders still matches. A new person gets the userId `u-` + the
  first 32 hex characters of SHA-256 of the lower-cased email, so two first sign-ins at once cannot make two accounts; the
  account is created with any orders already owned under that id. Each sign-in writes the audit entry `auth.signin`
  (userHash only). An old account whose stored `email` is not an address is not found this way; the owner can link a
  sign-in email to it on the admin page (`PUT /api/admin/people/{userId}/email`), so that person's next code sign-in
  finds it.
- **Origin check (CSRF).** Besides `SameSite=Lax` and the JSON (non-simple) request bodies: every API request other than
  GET or HEAD that carries an `Origin` header differing from `SITE_URL`'s origin answers 403 `wrong origin`. The check is
  off when `SITE_URL` is unset and under `AUTH_MODE=dev`.
- **Missing stores.** When `codes`, `sessions` or `accounts.findByEmail` is absent, every `/api/auth/*` route answers 503
  `sign-in is not set up` and, outside `AUTH_MODE=dev`, nobody is signed in.
- **Nothing in plain text.** Codes and tokens are stored only as hashes; no email, code or token is logged, and an
  unexpected error in a sign-in route is reported as a plain error without its message.

## Allowance, admins and the hosted reader

Sources: `api/src/core/limits.ts`, `admin.ts`, `handler.ts`, `order-view.ts`; the routes and bodies are in [ux-api.md](ux-api.md).

- **Admin API.** `/api/admin/*`: `me`, `people`, `people/{id}/cap`, `people/{id}/email` (owner only; [ux-api.md](ux-api.md) "Admin API"), `people/{id}/books`, `orders` (GET lists every order (read-only); DELETE `orders/{id}` removes one; [ux-api.md](ux-api.md) "Admin API"), DELETE `people/{id}` (full erase), `books/{id}/costs` (400 for a bad order id), `settings` (GET, PUT), `admins` (GET, PUT) and `support` (inbox, thread, reply, note, status and assignee; routes in [ux-api.md](ux-api.md) "Support") and `waitlist` (summary, rows, CSV export, delete; [ux-api.md](ux-api.md) "Waiting list"). A signed-in non-admin gets 404; a signed-out caller gets 401.
- **Who is an admin.** The owner (`OWNER_EMAIL`: the email, compared case-insensitively, or the exact userId; empty matches nobody) plus the database list `admins` (entries with `@` are lower-cased emails, other entries are userIds). The owner is never stored in the list.
- **What an admin may read.** Any order's view, its PDF, its book route and its files of kinds `sheets`, `images`, `coloring` and `masters`. Photos and every other write stay owner-only; an admin may also delete an order or erase a person (not the owner, admins or themselves).
- **Allowance.** Each person has a cap: their own `capOverrideUsd`, else the settings `userCapUsd`, else `USER_CAP_USD` (default 20). Spend is this book's ledger plus the cost log of the person's other books, deleted ones included. The run cap is the smaller of the requested cap (else the larger of the stored run cap and the settings book cap) and the ledger spend plus what is left. A run answers 402 when under $0.01 is left, and 409 while another book of the person is running. The estimate carries `allowanceLeftUsd`.
- **Settings precedence.** The database document `settings/global` (`userCapUsd`, `orderCapUsd`, `admins`) wins; without it `USER_CAP_USD` and `FAMILY_ORDER_CAP` apply. If the settings store fails, the API reports the error and falls back to the environment values, the admin GET routes too. A missing `accounts` container reads as "no account" (the account is then built from `listByOwner`), so estimate and run keep working. Any other accounts-store error (network, 403 and so on) makes estimate and run answer 500 (they fail closed).
- **Account tracking.** Every `/api/orders*` request creates the caller's account when missing (merging the orders made before accounts existed, through `listByOwner`) and refreshes `lastSeen` and the email after 5 minutes. A tracking failure never fails the request.
- **Hosted reader.** `GET /api/orders/{id}/book/<path>` serves the order's reader files (stored area `orders`) to the owner or an admin, `private, no-cache`, and answers 400 for a bad path. `readerUrl` in the order view is `/?order=<id>` once `book.json` is stored. On the dev-site build the reader loads its book from this route, shows a sign-in link on 401 (asking for the email the book was made with) and "could not be found" with a link to the books and, in wizard builds, to the book maker on 404 (`src/data.ts`, `src/main.ts`, `src/coloring.ts`).
- **Share route.** `GET /api/share/{token}/book/<path>` is the only anonymous order route (no sign-in; routes and headers in [ux-api.md](ux-api.md) "Share links"). It checks the token against `SHARE_TOKEN` first, then finds the order with `OrderStore.findByShareToken` (Cosmos: a parameterized query on `c.share.token`; the filesystem adapter scans) and serves only the `orders` area. A malformed, unknown or revoked token gets one 404, so the route never shows whether an order exists. `POST` and `DELETE /api/orders/{id}/share` are owner-only. Accepted risks: there is no rate limit on the route (the 192-bit token is the defence), and the token travels in the URL, so browser history and request logs may record it; replacing or revoking the link is the remedy.
- **Catalog route.** `GET /api/catalog` is also anonymous (no sign-in), beside the share route; the admin routes `/api/admin/catalog[/{id}]` need an admin (contract: [ux-api.md](ux-api.md) "Catalog"; code in `api/src/core/catalog.ts`). There is no built-in entry: the list holds only what the catalog stores, so a new environment shows no books until Hanukkah is imported (`npm run book:import`).
- **Waiting list.** `POST /api/waitlist`, `/api/waitlist/answers` and `/api/waitlist/visit` are anonymous (handled before the sign-in check, like `/api/catalog`); the admin routes are `/api/admin/waitlist...`. Code: `api/src/core/waitlist.ts`; contract: [ux-api.md](ux-api.md) "Waiting list". Without a waiting-list store, join, answers and the admin routes answer 503 and a visit answers 204. The rate limits (10 joins and answers, 30 visits, per IP per hour) use the `codes` container: windows `r-wl-` and `r-wlv-`, keyed by a SHA-256 of the IP.
- **Site pages.** `GET /api/site/sitemap.xml`, `/api/site/books/<id>` and `/api/site/style.css` are anonymous (handled before the sign-in check, like `/api/catalog`); one catalog read and one book read per page, nothing else. The Static Web App rewrites `/sitemap.xml` and `/books/*` to them; the rewrite itself is only proven live after a deploy: `deploy-dev.yml` asks `/books/hanukkah` and `/sitemap.xml` after publishing and warns (never fails) when either is not ours. Fallback if SWA does not forward the rewrites: write `Sitemap: <site>/api/site/sitemap.xml` in `infra/swa-dev/robots.txt`'s deploy step (robots.txt allows `/api/site/`) and point the library's About links and canonical at `/api/site/books/<id>`. Contract: [ux-api.md](ux-api.md) "Site pages".
- **No books in the image.** The `api/Dockerfile` copies no book, picture or art folder; it copies `scripts/engine` and the prompts (picture and story prompts, family and engine). The API reads every book from storage.
- **Book engine.** Admins make books in the Books view; the contract (storage layout, rules, routes `/api/admin/projects...` and the anonymous `/api/books/{id}/...`) is [book-engine.md](book-engine.md) and is not repeated here. Code: `api/src/core/book-projects.ts`, `book-project-run.ts`, `book-publish.ts`, `book-serve.ts`; runs go through the Durable orchestration `bookRun` (`api/src/workflow/book-orchestrator.ts`, `book-activities.ts`, `book-workspace.ts`). Project costs go to the `costs` container under `book-<id>`.
- **Orders pin a book version.** `POST /api/orders` stores `baseBook` and `baseBookVersion`; the run reads that stored version (`v/<x.y.z>/book.json`) and the pool pictures, so a later publish never changes an order in progress (rule 9 in [book-engine.md](book-engine.md)).
- **Moving a book into storage.** `npm run book:import` and `npm run book:pull` (`scripts/books/`; `--help` lists the flags; settings `STORE`, `STORAGE_BLOB_URL`, `COSMOS_ENDPOINT`, `COSMOS_DATABASE`). Run order after apply: [resources/README.md](../../resources/README.md) (rollout note, book catalog and book engine).
- **Support messaging.** Signed-in people write to the admins in threads (`/api/support/threads...`; admin side `/api/admin/support...`; contract in [ux-api.md](ux-api.md) "Support"; code in `api/src/core/support.ts`, called from `handler.ts` and `admin.ts`). Threads live in the Cosmos container `support`. A new customer message emails the admins (`OWNER_EMAIL` and the admin list, entries with `@`) and an admin reply emails the customer's account email; notices are best-effort, hold no message text, name the order's book (its title from the catalog; neutral wording when it cannot be read) and carry a link only when `SITE_URL` is set (`api/src/email/support.ts`, wired in `api/src/functions/http.ts`). Message text is never logged, audited or put in an error.
- **Admin page.** `/admin.html` and `/admin` exist in the dev-site build (`VITE_CREATE=1`; `vite.config.ts`, `infra/swa-dev/staticwebapp.config.json`). They are not gated by an SWA role; the API enforces who is admin. The page is a sidebar app with the views Overview, People, Orders, Books (the catalog and the book projects), Support, Waiting list and Settings, chosen by hash routes (`#overview` is the default, `#people`, `#orders`, `#books`, `#support`, `#waitlist`, `#settings`; `src/admin/router.ts`, `shell.ts`). Its design is in [admin-design.md](admin-design.md).
- **Local testing.** `DEV_USER_EMAIL` sets the email of the dev user (`api/src/core/auth.ts`); `api/local.settings.example.json` lists `OWNER_EMAIL`, `USER_CAP_USD`, `DEV_USER_EMAIL` and `SITE_URL`, and (empty, so the defaults apply) `AUTH_SESSION_DAYS`, `AUTH_MAX_SENDS_PER_HOUR` and `AUTH_PROXY_HOPS`. Under `npm run dev` the admin page has no admin API (it shows not-for-you or an error); test it with mocked routes (`tests/e2e/admin*.create.spec.ts`: `admin`, `admin-catalog`, `admin-shell`, `admin-overview`, `admin-orders`, `admin-delete`, `admin-support-poll` and `admin-waitlist`, with shared mocks in `tests/e2e/admin-mock.ts`) or with `npm run api:dev`.

### Rollout order

Terraform variable `admin_owner` (sensitive) becomes `OWNER_EMAIL`, and `user_cap_usd` becomes `USER_CAP_USD`. The GitHub variable `ADMIN_OWNER` feeds `admin_owner` in the three container-apps workflow lines. Terraform variable `site_url` (default empty) becomes `SITE_URL`; the GitHub variable `SITE_URL` feeds it in the same three lines, and empty means notices without a link. Apply `terraform-databases` (or `terraform-dev-all`) before `deploy-dev`, so the new API finds the `accounts`, `settings`, `support`, `catalog`, `books`, `codes`, `sessions` and `waitlist` containers (and `terraform-storage` for the `books` blob container) ([resources/README.md](../../resources/README.md); without `codes` and `sessions`, `POST /api/auth/start` answers 500). The owner's steps for the own sign-in are in [Switching to own sign-in](../../resources/README.md#switching-to-own-sign-in).

## Accepted risks

- The pipeline's rate pacer is per process, so the image limit across replicas rests on `max_replicas` and
  `maxConcurrentActivityFunctions: 1`.
- `RunView.logTail` is empty in the hosted API.
- Foundry uses keys (in Key Vault), not a managed identity.
- No per-page fan-out: a stage is one activity.
- The workflow persists progress about every 20 s, so the wizard sees pictures with that delay. The current item (`run.current`) is the exception: it is written to the order record about every 2 s (`progressSaveMs` in `api/src/workflow/activities.ts`).
- The local wizard still uses the Vite dev API (retired in Phase 3).
- KEDA scale-in while a run is going is documented, not tested.
- The API identity's custom role has `CommunicationServices/write` on the existing-workload Communication Service, so it could also change that service (see `resources/communication/stack-decision.md`).
- The per-IP sign-in limits trust the `x-forwarded-for` entry `AUTH_PROXY_HOPS` from the right. The real hop count behind Static Web Apps plus Container Apps is not verified; the owner checks it on dev. The per-email limits do not depend on it. The Container App's ingress is external; the platform auth that the static web app link puts on it should keep direct callers away from the sign-in routes (owner check: [Switching to own sign-in](../../resources/README.md#switching-to-own-sign-in), step 6). A direct caller that did reach them could write its own `x-forwarded-for`.
- One sender can fill the global send cap (`AUTH_MAX_SENDS_PER_HOUR`, default 1000) and delay everyone's codes for up to an hour.
- About 25 code guesses per hour per targeted email (5 codes × 5 tries) against a million possible codes.
- When `SITE_URL` names one host (for example a custom domain) and people use another (the default host), their changing requests, sign-in included, answer 403. `SITE_URL` must be the host people use.
- `EMAIL_MODE=fake` on a hosted site answers 202 to `POST /api/auth/start` and sends nothing (as for support notices).
- An old account whose stored `email` is not an email address (a display name from the earlier sign-in) is not found by email: that person signs in as a new, empty account until the owner links a sign-in email to it (see [Sign-in (own accounts)](#sign-in-own-accounts), Accounts). The owner checks the admin people list before switching.
- Two admin settings saves at the same moment: the one that hits a stale etag retries once, then answers 409 (`admin.ts`).
- The one-running-book and allowance checks read before this order is marked running, so two different books of one person started at the same instant can both pass them. A second request for the same order still answers 409.
- Each order view makes one extra storage list (the `orders` area, for `readerUrl`).
- Support threads have no delete route and no expiry. Deleting a book leaves its threads and their message text in place, so they stay until removed by hand.
- Support emails are best-effort: a failed send is reported as "support email failed" and never fails the request, so a notice can be lost. A support route's unexpected 500 is reported to `onError` as a plain "support route failed" error with no message text.
- A second sign-up with someone else's email replaces that row's token, so it can overwrite their answers (no double opt-in). The waiting-list rate windows keep a SHA-256 of the client IP for at most one hour.
- While the `accounts` container is missing, a person's spend counts only the books they still own (deleted books' spend is not counted). While the `settings` container is missing, an admin settings or admins save answers 409.

## Run locally

No Azure account, key or spend is needed.

1. `npm run api:install`
2. Terminal 1: `npm run api:azurite`
3. Terminal 2: `npm run api:mock-foundry`
4. Copy `api/local.settings.example.json` to `api/local.settings.json` (git-ignored). Set `ANTHROPIC_FOUNDRY_API_KEY` and `AZURE_IMAGE_API_KEY` in it to `mock-key` (an empty key stops the pipeline at its first AI call). Keep the example's `REQUESTS_PER_MINUTE` of 600, so the mock is not paced.
5. Terminal 3: `npm run api:dev` (builds, then `func start`; needs Azure Functions Core Tools).
6. Create an order (dev auth is accepted from localhost):

   ```
   curl -X POST -H 'content-type: application/json' -d '{"consent":true,"adult":true}' http://localhost:7071/api/orders
   ```

   This answers 201 with an `OrderView`.

Sign-in email: the example sets `EMAIL_MODE=fake`, which keeps sent messages in memory and never touches the network
(`api/src/email/fake.ts`). With `AUTH_MODE=dev` every request from localhost is the fixed dev user; `GET /api/auth/me`
answers `DEV_USER_EMAIL`, or `dev user` when it is empty. The code routes still run against `STORE=fs` (files under
`auth/` in the store root).

The owner's one-time setup for the sign-in email (custom role, GitHub variables) is in [Sign-in emails from noreply@moedim.dev (manual)](../../resources/README.md#sign-in-emails-from-noreplymoedimdev-manual), and the switch to the own sign-in in [Switching to own sign-in](../../resources/README.md#switching-to-own-sign-in), both in `resources/README.md`.

Tests: `npm run api:build` and `npm run api:test` (which type-checks `api/test` first, then runs Vitest).
