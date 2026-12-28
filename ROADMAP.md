# Roadmap

The plan for the moedim.dev book platform, drawn from the research brief
([_memory/research/publishing-platform.md](_memory/research/publishing-platform.md)) and its ingestion
review. All costs and dates here are estimates made on 2026-12-08; several Azure prices were recalled, not
re-checked, so check them in the Azure pricing calculator before a decision rests on one.

## Phases

1. **MVP-platform.** The Hanukkah book and the family-book add-on run as a free friends-and-family site.
   This repository holds the code, Terraform and workflows. The book as one of several (a catalog and a
   library page) shipped in version 1.4.0, without breaking existing share links, `/?order=` and `/?share=`
   routes or the installed PWA's offline caches.
   The book engine is done: books live in storage, and an admin writes, illustrates, publishes and versions a book in
   the Books view of `/admin.html` (contract: [docs/family-book/book-engine.md](docs/family-book/book-engine.md)).
   Family books work for any book that has a family profile and is ticked personalizable.
   Done: the platform cleanup. No book has built-in behaviour (only the old-order and Hanukkah legacy-profile
   rules), and the local single-book tools are gone; books are made in the Books view.
2. **Purim book (next).** A second book, made with the engine in the admin Books view, with its own story, a
   shared style bible and optional framing characters. Families can personalize it, as they can every book made on
   the platform (decided 2026-12-26).
3. **Cost-slim.** Cut idle cost (estimate: about $15 a month today, about $1 to $6 slimmed; the Log Analytics daily
   cap is already set in Terraform at 0.15 GB a day). First step: move the API image from Azure Container Registry
   (about $5 a month) to GitHub Container Registry, free for a public repo's images. Durable Functions on the Container
   App (scale to zero) and SWA Standard stay. Books are made and published only in the admin Books view; there is no
   git publishing.
4. **Bible books and languages.** Base books beyond the feasts, from Genesis on, each personalizable (scenes need a
   frame, such as a grandparent telling the story, so the family can appear in ancient stories). Typed claim labels
   per page (scripture, deuterocanonical, rabbinic, tradition, imaginative), Scripture reference checks, and Scripture
   links to bible.moedim.dev with TLV as the fallback (for example for 1 and 2 Maccabees). Language editions with a
   named translator and sign-off: English and Hebrew first (right-to-left reader, PDF, glossary and wizard), then
   Russian and possibly Spanish.
5. **Paid launch.** Payments, print-on-demand and possibly a marketplace. Not started and not planned within six months
   (decided 2026-12-26): print waits for solid numbers and a print platform and process. It needs larger art for print
   and a decision on AI-picture disclosure (KDP requires it).

## Corrections from the review

The brief was checked against the code on 2026-12-08. Seven things differ from, or are missing in, its first draft.

1. **Image model.** The pipeline already uses `gpt-image-2.5-sunburst`, which rejects `input_fidelity` (HTTP 400);
   edits work only on `/openai/v1/images/edits`. The advice to use gpt-image-1.5 with `input_fidelity=high`
   does not apply. Character sheets and reference images are already how the family book works.
2. **SWA Free means an auth rework.** Static Web Apps Free has no custom OIDC and no linked backend, so the API
   would become cross-origin, stop receiving the client principal header and need its own Entra token
   validation (MSAL in the SPA). It would save about $9 a month (estimate) and touches every API route.
3. **Container Apps Job was previously declined.** The earlier backend decision kept Durable Functions. The
   brief re-raises a Container Apps Job with one new fact: Durable autoscale on Container Apps is documented
   only for the MSSQL and Durable Task Scheduler backends, and we use the Azure Storage backend. Reopening the
   decision is the owner's call.
4. **Print resolution.** The PDF already builds from full-size art, not reader copies. But full size is
   1024x1536, about 180 ppi at 8.5 in, so print-on-demand (300 ppi) still needs larger generation or an
   upscale step.
5. **No shared historical cast.** Hanukkah (about 167 BCE) and Purim (Persia, 5th century BCE) share no
   historical characters. The series design shrinks to a shared style bible plus optional framing characters.
6. **`book.json` is hard-wired.** The reader, the validator, the service worker cache names, the PDF build and
   the family pipeline all assume `public/book/book.json`. Multi-book work touches all of them, and a family
   book must name which base book it personalizes. Resolved in 1.4.0: path resolvers (`scripts/book-paths.mjs`,
   `src/books.ts`) give each book its files, and an order names its `baseBook`. Since the book engine, the books
   are in storage, not in the repo, and an order also pins the book version.
7. **Log Analytics daily cap.** Log Analytics is pay-per-GB. The cap is set in Terraform at 0.15 GB a day
   (`resources/observability/envs/dev.tfvars`); applied on 2026-12-13.

## Decisions

The owner answered the open questions on 2026-12-26. Costs are estimates.

1. Authoring: the owner and admins author in the admin Books view; published base books are open to the public, read only. No
   git publishing.
2. Hosting: keep SWA Standard with the custom sign-in (about $9 a month). SWA Free would save that but make the API
   cross-origin and rework sign-in on every route.
3. Compute: keep Durable Functions on the Container App, which scales to zero. A Container Apps Job also needs an image
   registry, so it saves nothing; the saving is moving the image to GitHub Container Registry.
4. Spend cap: 20 USD is the starting cap for base books (per book, set in the Books view) and for customer books (the
   per-person allowance and the order cap). Review it after the first two or three books' real costs. Open: setting the
   order cap from the admin page instead of `FAMILY_ORDER_CAP`.
5. Personalization: every book can be personalized, Purim included.
6. Print: not within six months; keep 1024x1536 art.
7. Languages: English and Hebrew first, then Russian, possibly Spanish.
8. Scripture: link to bible.moedim.dev first, TLV as the fallback. Before quoting verses, check the text licence (the
   site credits HaGefen Publishing); linking needs no permission.
9. Waiting list: public visitors join a waiting list (`/waitlist.html`, nine questions) instead of opening the book
   maker; signed-in people can still open `/create.html`. Target: 150 sign-ups by January 31, 2027. Spec:
   [docs/family-book/waitlist.md](docs/family-book/waitlist.md).
