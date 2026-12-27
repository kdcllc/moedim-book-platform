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
