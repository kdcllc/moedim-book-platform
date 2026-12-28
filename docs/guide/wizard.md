## Make a book in the browser (test)

A browser wizard walks one person through making a family book. It is for testing and runs only on your
computer: start `npm run dev` and open `http://localhost:5173/create.html`. The default build does not include
it, and its local API (`scripts/create-api/`) answers only to localhost.

The same routes also exist as a hosted API in `api/` (Azure Functions, Phase 2a). It needs a signed-in user and keeps
each order private to its owner, except for a share link the owner makes (below). The dev site is live and shared with family and friends as a free preview; the API also runs
locally against mocks, and the dev environment is described in Terraform. `VITE_CREATE=1 npm run build` also builds `create.html` and `admin.html` (for the dev site only). When the
hosted API answers 401, the wizard shows one sign-in panel (free account, any email address, no password, a 6-digit code by email) whose button "Sign in or create a free account" opens the site's own sign-in page, `/sign-in.html?next=<the page you were on>`. That page asks for an email address and has the API email a code (`POST /api/auth/start`), then takes the code (`POST /api/auth/verify`) and goes back to `next` (only a path on the same site, else `/create.html`). The reader's sign-in notice, the admin page and the signed-out page link to the same page. A first sign-in makes the free account. A person with no name saved yet is then asked, once, for "About you" (name, how they heard of us, congregation or city, and whether to get email about new books); "About you" in the header's account menu opens it again (`/sign-in.html?about=1`). At `verify` the API sets the session cookie `__Host-fb_session`; `/`, the wizard and the admin page share one site header whose account menu (from `GET /api/auth/me`) has My family books, About you, Admin (admins only) and Sign out; Sign out calls `POST /api/auth/logout` and lands on `/signed-out.html`. There is no outside sign-in provider: accounts, login codes and sessions live in the project's own Cosmos DB (containers `accounts`, `codes` and `sessions`; only hashes of codes and session tokens are stored). A person whose account was made under the earlier Entra sign-in is found by email (ignoring case) and keeps their userId, so they keep their books. The hosted API settings for sign-in: `SITE_URL` must be the host people use, because a changing API request (not GET or HEAD) whose `Origin` differs from it answers 403; `AUTH_SESSION_DAYS` (default 30), `AUTH_PROXY_HOPS` (default 1, which `x-forwarded-for` entry the per-IP limits count) and `AUTH_MAX_SENDS_PER_HOUR` (default 1000, the cap on sign-in emails for the whole site). The Entra leftovers (the `/api/auth/otp-send` route and its `OTP_*` settings, the FAMILYID secret names) are removed from the code; what is left for the owner (deleting the GitHub secrets and variables and the tenant's OnOtpSend extension and app registrations, one `static-web-apps` apply that clears the old auth exclusion) is in [Switching to own sign-in](../../resources/README.md#switching-to-own-sign-in). How to run it,
the architecture and the decisions: [docs/family-book/backend.md](../family-book/backend.md).
The sign-in code email is sent by the API from noreply@moedim.dev (stack `resources/communication/`; owner setup: [Sign-in emails from noreply@moedim.dev (manual)](../../resources/README.md#sign-in-emails-from-noreplymoedimdev-manual)).

The steps are: start and consent, family, photos (each is made smaller in the browser, up to 1600 px, and
loses its EXIF data; or "Crop from a family photo": add one group photo, draw a box around each person, and each crop becomes
that person's next photo, up to 3), descriptions, characters (3 redraws for each person), title and dedication, a cost
summary (no payment is taken), progress, review (2 page redraws) and delivery (a link to read the book, the PDF,
"Share with family" (create a read-only link, copy it, make a new link, or stop sharing) and "delete everything"). The header shows "Step n of 10" as a labelled progress bar,
a "Skip to this step" button lets a keyboard user jump past the header to the step's own heading, and the describe, characters and making steps show a progress bar with real counts, a "Now" line for the current item, an estimated time left and a "Still working — last update …" line that counts the seconds since the last update. A list of all ten steps marks each one done, current or not yet: a
sidebar on wide screens (60rem and up), a sideways-scrolling strip below that. Once there is an order, a "Your book so
far" panel shows what has been made (under the list on wide screens, a collapsible block on narrow ones). The wizard's design review is in
[docs/family-book/wizard-design-review.md](../family-book/wizard-design-review.md).

Every step has a Help link (with a badge for replies not read yet) to the support pages at `#support`: a list of your threads, a new-message form (`#support/new`, or `#support/new/<orderId>` with a book linked) and each thread (`#support/<id>`). "Ask for help with this book" appears on the review and delivery steps and on an API error box while a book is open. The routes are in [docs/family-book/ux-api.md](../family-book/ux-api.md) (Support).

On the hosted site the book is free for family and friends: no payment is taken, and the cost summary still shows the
estimate ("about $X"). Each person has an allowance across all their books (default 20 USD, deleted books count). The
estimate carries `allowanceLeftUsd`; a run's cap is the smaller of the requested or book cap and what the book has spent
plus what the person has left. A run is refused with 402 when under 0.01 USD is left, and with 409 while another of the
person's books is being made. The Summary and Progress steps show the allowance text, and the production build uses
hosted wording (no developer log, no "this computer" text, friendly messages for server and network errors).

A finished hosted book opens at `/?order=<id>` on the dev site. The reader loads it through
`/api/orders/{id}/book/<path>`, which only the book's owner and admins can read; a signed-out reader sees a sign-in link (asking for the email the book was made with)
and anyone else sees "could not be found" with a link to the books and, in wizard builds, to the book maker.

The owner of a finished book can share it: `POST` and `DELETE /api/orders/{id}/share` (owner only) make and stop a link. Anyone with the link opens `/?share=<token>` without signing in; the reader loads it through the anonymous `GET /api/share/{token}/book/<path>`, the only order route that needs no sign-in. A malformed, unknown or stopped link shows "This link does not work any more". Deleting the order removes its link. Details: [docs/family-book/ux-api.md](../family-book/ux-api.md) (Share links).
The reader shows a "Make your own family book" link on the cover and last page and in the contents drawer of every catalog book (not order or shared books), only in builds that include the wizard (the dev site, `npm run dev`, or any `VITE_CREATE=1` build). It opens the [waiting list](waitlist.md#waiting-list) (`/waitlist.html`), or `/create.html` once the reader finds that someone is signed in.

The admin page is `/admin.html` (also `/admin`), built only with `VITE_CREATE=1`. It is a sidebar app under the site header (on a phone a menu button in the header opens the navigation; the header has the System, Light or Dark theme control) with seven views: Overview, People, Orders, Books, Support, Waiting list and Settings (the admin list is in Settings). The view is in the hash: `#overview` (the default), `#people`, `#orders`, `#books`, `#support`, `#waitlist`, `#settings`; an unknown hash shows a not-found page. Overview shows counts (open and unread support threads, orders in progress or failed, spend against allowance, published and draft catalog books) with a Retry on each card and a New catalog book button. Orders (`GET /api/admin/orders`) lists every order with its owner, book, status, step, spend against the cap and last update, with filter chips and a search; an order opens at `#orders/<id>` with a step timeline, Read and PDF links and its cost log. **Delete order** removes an order's files and record (not while it is being made; a finished book asks for its order id first); its spend still counts. The design system is in [docs/family-book/admin-design.md](../family-book/admin-design.md). It is not gated by Static Web Apps
roles: the API (`/api/admin/*`) enforces access, answering 404 to non-admins and 401 when signed out. Admins see people
and their spend, each person's books (with Open reader and Download PDF links) and each book's cost log, can set one person's cap, and edit
the settings (default per-person allowance and per-book cap) and the admin list. The owner named by `OWNER_EMAIL` is
always an admin; the other admins are stored in the database, which also holds the settings. `USER_CAP_USD` and
`FAMILY_ORDER_CAP` apply until settings are first saved, and when the settings store fails. Admins may read an order's
view, PDF, book and picture files, never the uploaded photos, and cannot change the order, except to delete it. A person's page has **Delete person**, which after you type their email erases their books, spend records, support messages, sign-ins and account (not offered for the owner, admins, yourself or an account with no email). The owner can also link a sign-in email to a person who has none (an account from the earlier sign-in that stores a name or nothing instead of an address), so their next sign-in finds their old books. The Support view lists the support threads (Open, Closed or All; open first, unread marked), opens one with the replies and internal notes, and lets an admin reply, assign it, close or reopen it, with links to the book, its PDF and the person; `#support/<id>` opens a thread directly and the list refreshes every 30 seconds while the page is visible. Under `npm run dev` the admin page has
no admin API behind it; try it with `npm run api:dev` or mocked routes. Details: [docs/family-book/backend.md](../family-book/backend.md).

A real run starts `scripts/family/book.mjs`, so it spends money on the pictures. The spend cap is
`FAMILY_ORDER_CAP` (read when the dry run estimates the cost), else 20 USD. The API never reads your keys;
the pipeline reads them from `.env`. To try the wizard without keys and without spending anything, start the
server in fake mode: `FAMILY_UX_FAKE=1 npm run dev` (`FAMILY_UX_ROOT` sets the folder it works in).

The wizard keeps the photos and `family.json` in `family-test/<id>/` (with a `.wizard.json` marker), the work
files in `orders-work/<id>/` (also `ux-run.log`, and `ux-run.lock` while a run is going) and the book in `public/orders/<id>/`.
All three are git-ignored. Orders made with `npm run family-book` have no marker and are not shown in the
wizard. Support threads from the local API go to `family-test/.support/`. "Delete everything" removes only those three folders of a wizard order and leaves its support threads. The API routes are in
[docs/family-book/ux-api.md](../family-book/ux-api.md).
