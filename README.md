# moedim.dev book platform

> A small publishing platform for Messianic Jewish books: from manuscript help, through generated art, to a hosted reader and a print PDF.

[![CI](https://github.com/kdcllc/moedim-book-platform/actions/workflows/azure-static-web-apps.yml/badge.svg)](https://github.com/kdcllc/moedim-book-platform/actions/workflows/azure-static-web-apps.yml)
[![Secret scan](https://github.com/kdcllc/moedim-book-platform/actions/workflows/secret-scan.yml/badge.svg)](https://github.com/kdcllc/moedim-book-platform/actions/workflows/secret-scan.yml)
[![Version](https://img.shields.io/github/package-json/v/kdcllc/moedim-book-platform)](package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Content: CC BY-NC-SA 4.0](https://img.shields.io/badge/Content-CC%20BY--NC--SA%204.0-lightgrey.svg)](LICENSE-CONTENT.md)
[![GitHub stars](https://img.shields.io/github/stars/kdcllc/moedim-book-platform)](https://github.com/kdcllc/moedim-book-platform/stargazers)
[![Last commit](https://img.shields.io/github/last-commit/kdcllc/moedim-book-platform)](https://github.com/kdcllc/moedim-book-platform/commits/main)
[![Live site](https://img.shields.io/badge/Live%20site-books.moedim.dev-blue)](https://books.moedim.dev)

![Stand With Israel](img/IStandWithIsrael.png)

> "Moedim" is a Hebrew word that translates to "feast" or "appointed time." The feasts are signals and signs to help us know what is on the heart of HaShem.

## Hire me

Please send [email](mailto:info@kingdavidconsulting.com) if you consider to **hire me**.

[![buymeacoffee](https://www.buymeacoffee.com/assets/img/custom_images/orange_img.png)](https://www.buymeacoffee.com/vyve0og)

## Give a Star! :star:

If you like or are using this project to learn or start your solution, please give it a star. Thanks!

## Features

- **Picture book reader**: a swipeable, installable PWA built with Vite and TypeScript, one story for all ages, with read-aloud and offline reading.
- **One file per book**: a book is its `book.json` plus pictures, kept in storage rather than in git.
- **Admin book maker**: upload a `.docx` or `.odt` or write from a brief, approve every page, then publish an immutable version.
- **Pictures and coloring pages**: watercolor art for every page, made with your Azure image deployment and kept to reader copies of 400 KB or less.
- **Scenes written by Claude**: picture scenes and questions drafted by Claude on Microsoft Foundry, meant to be read by a person first.
- **Family books**: a wizard and a hosted API (Azure Functions) make one family's personalized version, with a read-only share link.
- **Print PDF**: a print-ready 8.75 x 8.75 in PDF of any book, checked for size, fonts and picture resolution.
- **Waiting list and library**: a home page, a public library of published books and a waiting list for the personalized books.
- **Search-friendly**: every published book has its own page and sitemap entry, served by the API.
- **Public-repo guards**: secret scan, identifier check, architecture and design gates run in CI.

**What exists today**

- The Story of Hanukkah, the MVP book: a swipeable, installable picture book (PWA) with one picture and one coloring page per page, read-aloud, offline reading and a print PDF. The first release is a free friends-and-family MVP; there are no payments.
- The family-book add-on: a wizard and a hosted API that make one family's personalized version of the book.
- Next: a Purim book. Plans, phases and open questions are in [ROADMAP.md](ROADMAP.md).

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

## Documentation

The technical guide is split by topic in [docs/guide/](docs/guide/).

- [Book app and local layout](docs/guide/book-layout.md): what a book is, where its local files live and which scripts take `--book`.
- [Make a book in the admin page](docs/guide/admin-books.md): the admin steps from manuscript to Publish, and moving files in and out of storage.
- [From a story document to a finished book](docs/guide/story-to-book.md): the local way, step by step.
- [The story and the book format](docs/guide/book-format.md): how pages are made, what is kept, scenes written by Claude and page titles.
- [Making the images](docs/guide/images.md): `generate-images.sh`, reader copies and image settings.
- [Family book (Phase 0 and 1a)](docs/guide/family-book.md): the feasibility scripts and the `family-book` command.
- [Make a book in the browser](docs/guide/wizard.md): the wizard, sign-in, support, sharing and the admin page.
- [Print a book (PDF)](docs/guide/print-pdf.md): `book-pdf` and the PDF check.
- [Waiting list](docs/guide/waitlist.md): the sign-up form and its admin view.
- [Reading the book](docs/guide/reader.md): page turning, pictures, coloring, read-aloud, offline and search engines.
- [Version and cache reset](docs/guide/versions.md): the book's version, the app's version and offline caches.
- [Project layout](docs/guide/project-layout.md): every folder and script.
- [Host on Azure Static Web Apps](docs/guide/hosting.md): the frozen Hanukkah site and the dev environment.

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
