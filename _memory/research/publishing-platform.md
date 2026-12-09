---
title: "From one-book MVP to a small Messianic Jewish book publishing platform on Azure"
topic: publishing-platform
date: 2026-12-08
status: ingested
recheck_by: 2027-06-01
shipped_in: []
goals: []
supersedes: []
memory: [20261208T231032Z-6eca68bd]
---

# From one-book MVP to a small Messianic Jewish book publishing platform on Azure

## Question

How to turn the Hanukkah book app (one hard-wired `book.json`, plus the hosted family-book add-on) into a
free, friends-and-family platform for Messianic Jewish books: manuscript help → generated book and art →
hosted reader and PDF, with a Purim book next, at minimal Azure cost. The full report and the ingestion
review (contradictions, open questions) stay in the private archive repo; their corrections and open
questions are in [ROADMAP.md](../../ROADMAP.md). The memory record id in the front matter refers to that
private archive.

## Load-bearing conclusions

- Publish each book as an immutable, versioned static bundle in one reader app with a `catalog.json`;
  move published art to a public Blob container once art nears ~200 MB (SWA app cap 250 MB Free / 500 MB
  Standard). One installable PWA, per-book caches, "download for offline" per book.
- Keep the author workspace (drafts, art versions, review results) separate from the published bundle;
  git as the CMS (branch = draft, PR = review with an automated rubric report, merge = publish) is the
  cheapest workflow for one developer-author.
- Infrastructure is worth ≤ ~$15/month; AI generation is 90–99% of spend (~$6 per family book, est.
  $15–33 per new 33-image book). Fixed idle cost today ≈ SWA Standard (~$9) + ACR Basic (~$5).
- Spend control must be the app ledger refusing calls before they are made; Azure budgets only alert
  (stopping needs action group → automation).
- Domain guardrails: typed claim labels per page (scripture / deuterocanonical / rabbinic / tradition /
  imaginative), deterministic Scripture-reference checks against a local public-domain corpus, a fixed
  rubric reviewer, human sign-off per published version, vision QA on every picture.
- Disclose AI pictures (KDP requires it; Microsoft's code of conduct asks for it); author text stays
  protected, raw AI pictures likely are not.

## Per-question findings

Confidence: **high** = documented by an official source · **medium** = several
independent sources agree · **low** = inferred or single community source.

### A1: Catalog architecture
Static bundles under `/books/<slug>/<edition>/<version>/` on SWA, art to Blob later; avoid one site per
book (10 Free apps/subscription) and Front Door ($35/month base) [1][2] — confidence: high (limits), low (design).

### A2: Book schema
Borrow Readium Web Publication Manifest shape (`metadata`, `readingOrder`, `links`), EPUB 3 fixed-layout
concepts (`page-progression-direction` for Hebrew), Bloom leveled-reader metrics. Model a "work" with
language/age "editions"; no-text-in-pictures lets art be reused across languages [3][4] — confidence: medium.

### A3: Workspace vs published
Separate models; draft → PR review → publish, published versions immutable — confidence: low (design).

### B4: Manuscript assist
Outline → page budget → one picturable beat per page; open readability metrics (Flesch-Kincaid, words per
page, unique words); Lexile is proprietary, LLM "Lexile" unreliable [4] — confidence: medium.

### B5: Theological guardrails
No published example of rubric-based LLM theological review found; recommended pattern above — confidence: low.

### B6: Scripture licensing
BSB public domain since 2023-04-30 [5]; TLV up to 250 verses with notice [6]; CJB limit unconfirmed;
WEB and JPS 1917 public domain (recalled). The book currently links (bible.com TLV/NRSVUE), not quotes —
confidence: high (BSB, TLV), low (CJB).

### B7: Image consistency
Reference-image edits with character sheets and a style anchor; gpt-image-2+ has high fidelity built in
(our `gpt-image-2.5-sunburst` rejects `input_fidelity`, memory 20261129T200845Z-1e8ebb52); no seeds in the
gpt-image API; FLUX.2 [pro] on Foundry is the bake-off option if drift stays >30% [7] — confidence: medium.

### B8: Copyright and disclosure
Prompts alone not enough (USCO Part 2, 2025); Thaler cert denied 2026-03-02; KDP requires disclosure of
AI-generated images [8][9] — confidence: high (KDP), medium (case law summaries).

### C9: Cost model
Current stack ≈ $15–17/month infra; slimmed ≈ $0.5–6; local/Actions generation ≈ $0.2–0.5; AI ≈ $80–115
for a plausible month. Many Azure prices recalled, not re-verified — confidence: low until calculator check.

### C10: SWA Free vs Standard
Custom OIDC, linked backends, SLA, private endpoints need Standard; app size 250 vs 500 MB [1] —
confidence: high. Moving to Free means a cross-origin API with MSAL token validation (see review).

### C11: Long-run compute
Container Apps Job (queue-triggered) fits best per the report; Durable on ACA autoscale is documented only
for MSSQL / Durable Task Scheduler backends — we run the Azure Storage backend [10]. Flex Consumption has no
custom containers (Chromium) — confidence: high (docs), low (recommendation; decision 18 kept Durable).

### C12: AI spend guardrails
Ledger before each call; budget → action group → runbook as backstop; low TPM / images-per-minute quotas;
prompt caching for Claude on Foundry; Batch on Foundry unverified [11] — confidence: medium.

### D13–D15: Scope, print, risks
MVP: invite-only, roles, library page, share links, offline download, review checklist, allowance display;
later: payments, print-on-demand, marketplace. Lulu Print API is the most Chromium-friendly (sRGB OK, 0.125 in
bleed, 300 dpi); IngramSpark wants PDF/X. 1024×1536 art is ~180 ppi at 8.5 in, below print. Violence filters:
depict battles as aftermath/symbol/distance [12] — confidence: high (Lulu specs), medium (rest).

## Decisions

- **Adopted:** none yet (Phase 3 planning not started).
- **Rejected:** none yet.

## Open questions

- Who authors (only the owner vs non-technical authors) — decides git-as-CMS vs an authoring web UI.
- Keep SWA Standard + custom sign-in, or move to SWA Free + MSAL (auth rework, saves ~$9/month).
- Keep Durable Functions (test the scale-to-zero backend caveat) or reopen decision 18 for a Container Apps Job.
- Whether the family-book personalization extends to Purim; whether print-on-demand is near (art size);
  translation plans and sign-off; whether books will quote Scripture text.
- Unverified: Azure [R] prices, Batch for Claude on Foundry, image-model prices, IngramSpark AI policy, CJB limit.

## Sources

1. [Static Web Apps plans](https://learn.microsoft.com/azure/static-web-apps/plans) and [quotas](https://learn.microsoft.com/azure/static-web-apps/quotas) — Microsoft Learn, accessed 2026-12-08
2. [Front Door pricing](https://learn.microsoft.com/azure/frontdoor/understanding-pricing) — Microsoft Learn, 2026-12-08
3. [Readium Web Publication Manifest](https://readium.org/webpub-manifest) — Readium, 2026-12-08
4. [Bloom leveled readers](https://docs.bloomlibrary.org/leveled-readers) — SIL Bloom, 2026-12-08
5. [BSB terms](https://berean.bible/terms.htm) — Berean Bible, 2026-12-08
6. [TLV copyright](https://help.tlvbiblesociety.org/en/articles/3767399-copyright-information) — TLV Bible Society, 2026-12-08
7. [FLUX.2 in Foundry](https://techcommunity.microsoft.com/blog/azure-ai-foundry-blog/-/4477561) — Microsoft Tech Community, 2026-12-08
8. [KDP content guidelines](https://kdp.amazon.com/help/topic/G200672390) — Amazon KDP, 2026-12-08
9. [Thaler cert denied](https://www.mayerbrown.com/en/insights/publications/2026/03/supreme-court-denies-review-in-ai-authorship-case) — Mayer Brown, 2026-12-08
10. [Functions on Container Apps](https://learn.microsoft.com/azure/container-apps/functions-overview) — Microsoft Learn, 2026-12-08
11. [Budgets with automated actions](https://learn.microsoft.com/azure/cost-management-billing/manage/cost-management-budget-scenario) — Microsoft Learn, 2026-12-08
12. [Lulu PDF settings](https://help.api.lulu.com/en/support/solutions/articles/64000254609-pdf-creation-settings) — Lulu, 2026-12-08
