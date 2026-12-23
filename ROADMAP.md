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
2. **Purim book (next).** A second book, now made with the engine in the admin Books view, with its own story, a
   shared style bible and optional framing characters. Whether the family-book personalization extends to Purim is
   an open question (the engine lets the admin decide: a family profile and the personalizable tick).
3. **Cost-slim and authors.** Cut idle cost (estimate: about $15 a month today, about $1 to $6 slimmed; the
   Log Analytics daily cap is already set in Terraform at 0.15 GB a day), and let authors work: git as the CMS (branch = draft, PR = review with an automated
   rubric report, merge = publish), with an authoring web UI only if non-technical authors join.
4. **Moedim series and languages.** More feast books, immutable versioned book bundles with a `catalog.json`,
   typed claim labels per page (scripture, deuterocanonical, rabbinic, tradition, imaginative), Scripture
   reference checks, and Hebrew or other language editions with a named translator and sign-off.
5. **Paid launch.** Payments, print-on-demand and possibly a marketplace. Not started; it needs larger art
   for print and a decision on AI-picture disclosure (KDP requires it).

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

## Open questions

For the owner to decide:

1. Who authors: the admin Books view exists now; should non-admin authors get it, or does the owner stay the only author?
2. Auth and hosting cost: keep SWA Standard with the custom sign-in (about $9 a month, no rework), or move to SWA Free with MSAL and a cross-origin API?
3. Compute: keep Durable Functions (and test the scale-to-zero backend caveat), or reopen the decision for a Container Apps Job?
4. New-book generation: done in the hosted admin Books view; is the per-book cap (default 20 USD) the right limit?
5. Purim personalization: should the family-book feature work on Purim too, or is Purim a foundation book only at first?
6. Print: is print-on-demand within the next 6 months? It decides whether to generate art larger now.
7. Languages: is a Hebrew, Russian or Spanish edition planned, and who translates and signs off?
8. Scripture text: keep linking to TLV (no quotes), or start quoting verses (BSB or JPS 1917 by default, TLV within its 250-verse limit)?
