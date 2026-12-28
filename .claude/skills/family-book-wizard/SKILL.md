---
name: family-book-wizard
description: How the browser wizard for making a family book (/create.html, with its local dev /api in scripts/create-api/ and the hosted API in api/) is run, tested and QA'd. Use when working on, testing, running or QA-ing the wizard, its API, its Playwright tests, or when collecting QA evidence for it.
---

# Family book wizard

## What it is

A browser wizard at `/create.html` (code in `src/create/`) that walks one family through making an order book:
start (consent), family, photos, describe, characters, dedication, summary, progress, review, delivery.
It talks to a local API in `scripts/create-api/` (`server.mjs`, `runner.mjs`, `fake-runner.mjs`,
`vite-plugin.mjs`). This dev API is **dev-only**: `vite.config.ts` mounts it on the Vite dev server, so it is not
part of `npm run build` and is never deployed.

The same contract has a second implementation, the hosted API (Phase 2a) in `api/` (Azure Functions; core in
`api/src/core/`; see `docs/family-book/backend.md`). It is deployed only by the GitHub workflows behind the `dev` environment. `VITE_CREATE=1` builds `create.html`
into the site (`vite.config.ts`); the default build is unchanged. When the hosted API answers 401, the wizard shows
one sticky sign-in panel linking to the site's own sign-in page `/sign-in.html?next=<this page>` (`signInNeeded` in `src/create/api.ts`, `src/create/main.ts`, `src/create/ui.ts`; the link from `signInPageHref` and the `next` check `safeNext` in `src/create/account.ts`; its wording is shared in `src/account-help.ts`). That page (`sign-in.html`, `src/sign-in.ts`) asks for an email, has the API email a 6-digit code (`POST /api/auth/start`), takes the code (`POST /api/auth/verify`, which sets the session cookie `__Host-fb_session`) and returns to `next`. The hosted wizard's account control is the account menu (`src/shared/account-menu.ts`) in the shared site header (`src/shared/site-header.ts`, mounted before `<main>` with `signIn: false`), filled from `GET /api/auth/me` (`loadMe`); its Sign out calls `POST /api/auth/logout` (`signOut`) and opens `/signed-out.html`. There is no Static Web Apps sign-in provider or 401 override any more; the sign-in routes are in `docs/family-book/ux-api.md` ("Sign-in (hosted only)"). The local dev API has no `/api/auth`, so the header shows no account control there.

## Run it

```bash
npm run dev          # then open http://localhost:5173/create.html
```

Real runs call the family-book pipeline (`scripts/family/`) and spend money. They need the keys in `.env`.
The API never reads `.env`; the pipeline loads its own settings. Never read, print or copy `.env*`.

## Fake mode (no network, no spend)

```bash
FAMILY_UX_FAKE=1 npm run dev
FAMILY_UX_FAKE=1 FAMILY_UX_ROOT=<temp dir> npm run dev
```

`FAMILY_UX_FAKE=1` swaps in `fake-runner.mjs`. It draws the character sheets and the pages one by one (a short
delay before each), so the live progress can be watched (it writes and clears the same `orders-work/<id>/progress.json` as the real pipeline, so `run.current` and the "Now" line show in fake mode too); while `orders-work/<id>/fake-hold-pages` exists it waits
after each page (tests hold a run there, check the progress screen, then delete the file). Under fake mode only, `POST /api/support/threads/{tid}/__fake-reply` adds a support reply so tests can see the unread badge. `FAMILY_UX_ROOT` (only with fake mode) moves `family-test/`,
`orders-work/` and `public/orders/` into that folder, which needs the book copied into it (`public/book/book.json`; the Playwright config copies the test fixture `tests/fixtures/books/hanukkah/book.json`).
Use a temp folder for every test or QA run.

## Where the data goes

All of it is git-ignored and never committed:

- `family-test/<id>/` — `family.json`, `photos/<personId>/<n>.jpg|png`, and `.wizard.json` (the marker that an order was made by the wizard)
- `orders-work/<id>/` — the pipeline's work files (`state.json`, `descriptions.json`, `sheets/`, ...)
- `public/orders/<id>/` — the order book and its reader copies
- `family-test/.support/<tid>.json` — the local API's support threads (not an order; "Delete everything" leaves them)
- `family-test/.waitlist/` — the local API's waiting-list rows and visit counters

## Navigation, pictures and progress

- The step list (`src/create/stepper.ts`) is a sidebar from 60rem and a sideways strip below that. With it is the
  "Your book so far" panel (`src/create/book-panel.ts`), collapsible below 60rem. The "About you" form
  (`src/create/profile-form.ts`, shown by `src/sign-in.ts`) is hosted only: it is asked once after sign-in while no
  name is saved, and "About you" in the header's account menu reopens it.
- The step list shows all ten steps (`nav "Steps"`); earlier steps and steps already reached (kept in
  `localStorage` `create:furthest`) are buttons named `Step <n>, <name>`. Every step from family to delivery has
  Back (review goes back to summary; progress only when no run is running). Steps are `#/<step>` hashes:
  browser Back/Forward work, a typed hash for a step not reached yet is ignored (`historyTarget`), and a reload
  keeps an earlier step's hash (`bootStep` in `router.ts`). A saved order that answers 404 shows a notice on Start.
- While a run is going, every step except start and the run's own step (describe, characters or progress) opens
  with the note "Your book is being made — changes are paused until it finishes", its edit and run controls
  disabled (only `data-nav` buttons stay on), and it is drawn again when the run ends.
- The waits (describe, characters, progress) show a spinner (still under `prefers-reduced-motion`), the stage in
  plain words, "N of M pages drawn" (book runs; for a page redo "N of M pages drawn again", counting only pages
  whose `drawnAt` is after `run.startedAt`), "Time so far" from `run.startedAt`, and the pictures drawn so far. Describe, characters and the making step also show a progress bar per stage (numbers from `runProgress` in `src/create/run-progress.ts`); the header's "Step n of 10" bar is a labelled progressbar, and a "Skip to this step" button jumps past the header. While a run is going, `run.current` (from `orders-work/<id>/progress.json` locally, the order record on the hosted API) adds a "Now: …" line, a bar that moves within an item, an ETA line and a "Still working — last update …" note (`src/create/run-progress.ts`, `src/create/run-wait.ts`). Design review: `docs/family-book/wizard-design-review.md`.
- Pictures use `picture()` in `ui.ts`: one that cannot be loaded is replaced by "This picture could not be shown —
  try Reload" and a Reload button, never a blank box.
- When the saved order answers 404 (for example its `family-test/<id>/` folder was moved), the wizard starts over
  and says so. The API only knows orders whose folder, with `.wizard.json`, is in `family-test/`.

## API contract

`docs/family-book/ux-api.md` is the contract (routes, statuses, types in `src/create/api-types.ts`). Change
it together with `scripts/create-api/server.mjs`, the hosted core `api/src/core/handler.ts` (support: `api/src/core/support.ts`) and `src/create/api.ts`; `tests/unit/create-contract.test.ts` keeps the wizard constants and typed client in step with the pipeline and the API.

The customer support routes (`/api/support/threads...`) exist in both APIs (`api/src/core/support.ts`, `scripts/create-api/server.mjs`); the admin support routes (`/api/admin/support...`) are hosted only. The admin routes (`/api/admin/*`, in `api/src/core/admin.ts`) and the reader book route (`/api/orders/{id}/book/<path>`, `getBookFile` in `handler.ts`) exist only in the hosted API, not in `scripts/create-api/`. The share routes (`POST`/`DELETE /api/orders/{id}/share`, anonymous `GET /api/share/{token}/book/<path>`) exist in both APIs (`api/src/core/handler.ts`, `scripts/create-api/server.mjs`); see `docs/family-book/ux-api.md` "Share links". So under `npm run dev` the admin page (`/admin.html`) has no admin API; test it with mocked routes or `npm run api:dev`.

Waiting list (`/waitlist.html`, `src/waitlist/`): the anonymous `POST /api/waitlist`, `/api/waitlist/answers` and `/api/waitlist/visit` exist in both APIs (`api/src/core/waitlist.ts`, `scripts/create-api/server.mjs`); the admin routes (`/api/admin/waitlist...`) and the "Waiting list" view of `/admin.html` are hosted only. The local API limits join and answers per address per hour with `WAITLIST_RATE_LIMIT` (default 10; visits 30); the Playwright dev server sets 1000. Contract: `docs/family-book/ux-api.md` (Waiting list); spec: `docs/family-book/waitlist.md`.

Which book: the wizard's Start step shows a "Which book?" choice only when the catalog lists two or more published books that can be personalized (`src/create/steps/start.ts`); the default is the first personalizable book by catalog `sortOrder`, and the intro names the chosen book. `POST /api/orders` takes an optional `baseBook` (default `hanukkah`; 400 "this book cannot be personalized"), and the order view and the order book's `personalization.baseBook` carry it. The catalog is read from the anonymous `GET /api/catalog`, which both APIs serve: the local dev API (`catalogList` in `scripts/create-api/server.mjs`) lists `catalog/*.json` under `STORE_FS_ROOT` and lists nothing when there are none (local dev still lets Hanukkah be personalized when the store has no record of it); the hosted one is `api/src/core/catalog.ts`. Admin catalog routes (`/api/admin/catalog`) and the Books view of `/admin.html` are hosted only. `/library.html` (`library.html`, `src/library/main.ts`) is part of the `VITE_CREATE=1` build only and needs no sign-in; contract in `docs/family-book/ux-api.md` (Catalog).

Wording differs by build: `src/create/hosted.ts` (`HOSTED = !import.meta.env.DEV`) gives the production build the hosted texts (free for family and friends, no developer details, friendly 5xx and network errors) and `npm run dev` the local texts.

## Safety rules

- The dev API answers only to localhost: `Host` must be localhost, 127.0.0.1 or [::1], and any `Origin` must be `http://` plus that host (else 403).
- Order ids match `^[a-z0-9][a-z0-9-]{0,39}$`; person ids and file names have their own patterns in `server.mjs`.
- An order without the `.wizard.json` marker is invisible (404); `DELETE` removes only wizard-created orders (403 otherwise), and then removes that order's three folders recursively (`family-test/<id>/`, `orders-work/<id>/`, `public/orders/<id>/`), each checked to be the expected child of its parent; 409 while a run is running.
- Never read `.env*`; error text must not show keys (`redactKeys`).
- Tests and test runs use synthetic people only; children are illustrated only.

## Tests

- `tests/unit/create-api.test.ts` — the API handler (Vitest, fake runner and a stubbed spawn, temp root)
- `tests/unit/create-contract.test.ts` — wizard constants and typed client versus the pipeline and the API
- `tests/unit/create-signin.test.ts` — `signInNeeded`, the sign-in link, and the `public/sw.js` network skips
- `tests/unit/create-hosted-wording.test.ts` — the hosted and local wizard wording (`src/create/hosted.ts`)
- `tests/unit/order-url-hosted.test.ts` — the reader's order URL on the hosted site
- `tests/unit/family-progress-file.test.ts`, `family-book-progress.test.ts` — the pipeline's `progress.json` and `onProgress`; `create-run-progress-current.test.ts`, `create-api-current.test.ts` — the wizard's use of `run.current` and the API's `current`; `signin-deploy.test.ts` — the sign-in page's deploy wiring
- `api/test/*.test.ts` — the hosted API (`npm run api:test`, which type-checks the tests first; the contract is in `api/test/contract.test.ts`; run `npm run api:install` first on a fresh clone); `admin`, `allowance`, `reader-book` and `admin-stores` cover the admin routes, the per-person allowance, the book route and the accounts and settings stores
- `tests/e2e/create.spec.ts` — the whole flow in a browser, including test (s): a 401 shows one sign-in panel
- `tests/e2e/progress.create.spec.ts`, `tests/e2e/signin.create.spec.ts` — the live progress lines and the public sign-in page
- `tests/e2e/admin.create.spec.ts` — the admin page (`/admin.html`) with mocked API routes; `admin-shell`, `admin-overview`, `admin-orders` and `admin-support-poll` `.create.spec.ts` cover the sidebar shell, the Overview, the Orders view and the support polling (shared mocks in `tests/e2e/admin-mock.ts`)
- `tests/e2e/support.create.spec.ts` — the wizard's Help link, support pages and "Ask for help with this book"; `create.spec.ts` (u)–(w) and the support inbox tests in `admin.create.spec.ts` cover more
- `tests/unit/create-support.test.ts` — the support pages' helpers (badge text, unread count, polling interval, hash routes); the "support messages (local API)" block in `create-api.test.ts` and the support constants and routes in `create-contract.test.ts`
- `api/test/support.test.ts`, `api/test/support-email.test.ts` — the hosted support routes and notice emails
- `tests/e2e/share.create.spec.ts` — the delivery step's "Share with family" panel (create, copy, new link, stop sharing)
- `api/test/catalog.test.ts`, `admin-catalog.test.ts`, `basebook.test.ts` — the hosted catalog routes and `baseBook`; `tests/unit/create-api-catalog.test.ts` — the local API's `GET /api/catalog` and `baseBook`
- `tests/e2e/library.create.spec.ts`, `library-link.create.spec.ts`, `catalog-flow.create.spec.ts`, `basebook.create.spec.ts`, `admin-catalog.create.spec.ts` — the library page, its link, the catalog-to-order flow, the Which-book step and the admin Books view with its New book stepper (all `*.create.spec.ts`, so they run in the wizard projects)
- `tests/unit/waitlist-params.test.ts`, `reader-home.test.ts`, `create-api-waitlist.test.ts` — the waiting-list page's `?v=`/`?list=` values, when `/` is the home page, and the local waiting-list routes; `api/test/waitlist*.test.ts` — the hosted ones
- `tests/e2e/waitlist.create.spec.ts`, `home.create.spec.ts`, `admin-waitlist.create.spec.ts` — the waiting-list page, the dev site's home page and the admin view (mocked routes)
- `tests/e2e/crop.create.spec.ts` — the Photos step's "Crop from a family photo" dialog (code in `src/create/crop.ts`, `steps/crop-dialog.ts`, `steps/photos.ts`, `image-prep.ts`)
- `tests/e2e/wizard-overview.create.spec.ts` (step list and book panel), `signin-profile.create.spec.ts` ("About
  you", mocked `/api/auth`), `admin-delete.create.spec.ts` (deleting an order or a person, mocked routes) and
  `theme-pages.create.spec.ts` (the theme control on the wizard, sign-in, signed-out and admin pages)
- `tests/e2e/theme.spec.ts` (the theme control on the reader and library) and `contrast.spec.ts` (colour contrast in
  light and dark); not `*.create.spec.ts`, so they run in the reader projects, against the fake dev server

Run only the file you changed (`npx vitest run tests/unit/create-api.test.ts`, `npx playwright test tests/e2e/create.spec.ts`);
the full suites run once at cycle end (see the `test-ladder` skill).

`playwright.config.ts` has two wizard projects, `create-phone` (Pixel 7) and `create-tablet` (iPad landscape),
which run `create.spec.ts`, `crop.create.spec.ts`, `admin.create.spec.ts`, `admin-shell`, `admin-overview`, `admin-orders`, `admin-support-poll` (each `.create.spec.ts`), `share.create.spec.ts`, `support.create.spec.ts`,
`wizard-overview`, `signin-profile`, `admin-delete`, `theme-pages`, `waitlist`, `home` and `admin-waitlist` (each `.create.spec.ts`) (all match `testMatch: /create\.spec\.ts/`) against a **fake dev server on port 5174** (`FAMILY_UX_FAKE=1`, `FAMILY_UX_ROOT`
set to a temp folder that is deleted on exit). The reader projects `phone` and `tablet-landscape` skip
both (`testIgnore: /create\.spec\.ts/`) and stay on `vite preview` at port **4173**.
Set `E2E_PREVIEW_PORT` and `E2E_DEV_PORT` to use other ports (defaults 4173 and 5174), for example to run beside another server.

Every Playwright run needs both web servers (preview on 4173 and the fake dev server on 5174, both `--strictPort`,
the 5174 one never reused), so a developer's own vite on port 5174 makes all e2e runs fail. Stop it first.

## QA surfaces (evidence collection)

Every page has the theme control (System, Light, Dark), so check the surfaces in light and dark. The "About you" form
is hosted only (the local dev API has no `/api/auth`); check it with mocked `/api/auth` routes, as
`signin-profile.create.spec.ts` does.

Against the fake dev server (`FAMILY_UX_FAKE=1 FAMILY_UX_ROOT=<temp dir> npx vite --port 5174 --strictPort`),
capture each wizard step (start, family, photos, describe, characters, dedication, summary, progress, review,
delivery) at both sizes: phone (Pixel 7) and tablet landscape (iPad). Also check the error and edge states
the spec covers: consent gating, family validation, photo prep, redo limits, spend cap stop, missing-key stop,
failed PDF, no horizontal scroll. For the crop dialog (`crop.create.spec.ts`): the entry, numbered steps, rules and drawn
example; box drawn, moved and resized by pointer, and by keyboard (arrows move, R toggles resize, Shift for bigger
steps); the live size, "Too small" (under 256 px, Save disabled) and "Small" (under 512 px, warning); each Save
becomes the person's next photo (3 at most), a JPEG of 1600 px or less; Escape returns focus; no sideways scroll. For support: the Help link and its unread badge on every step, the support pages (`#support`, `#support/new`, `#support/new/<orderId>`, `#support/<tid>`), "Ask for help with this book" (review, delivery, an error box with a book open), and the admin Support inbox (mocked routes). Keep screenshots and logs in the scratchpad or the goal's `qa/` folder.

## Kit-owned files

Do not edit kit-owned files (the paths under `files` in `orchestration-kit.manifest.json`: agents, kit skills,
`ORCHESTRATION.md`, `_kit/`, `_loop/`, `.claude/settings.json`, `_memory/README.md`) to record wizard knowledge. This skill is the place for it.
`_kit/kit-guard.sh check` must stay ok.
