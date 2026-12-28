# Family book, Phase 1a report

Note: the local single-book tools named here were since removed in favour of the admin Books view.

Date of the run: 2026-11-29 (local time, 19:57 to 20:12 UTC-5; 00:57 to 01:12 UTC on 2026-11-30). Everything below used the made-up Phase 0 family (two AI-made adult "photos", two illustrated children). No real photos were used.

## Summary and recommendation

**One complete order book was made in one run, for $6.13 and about 15 minutes.** Nothing was refused. No page needs a person to look at it. The order validator passed.

- **Cost:** $6.13 estimated for the whole order (61 calls), against a dry-run estimate of $6.01 (worst case $11.14) and the $15 cap. That is below the research target of $8 to $11 per paid book, but this book is smaller than the 48-picture book that target was sized for (see "Cost and time").
- **Time:** 916 s (15.3 minutes) wall time. 61 calls in 916 s is about 4 calls a minute, so the limit of 10 requests a minute was never the thing we waited for. The image model's time was.
- **Modes:** all four people used REFERENCE mode. No fallback to DESCRIBED mode was needed.
- **Quality checks:** 11 of 11 pages passed Claude's check. 2 pages (the cover, page 0, and page 20) failed the first check at high quality and passed on one medium redraw.
- **Picture size is the one clear miss.** All 11 page pictures (719 to 954 KB) and all 10 coloring pages (517 to 695 KB) are over the reader budget of about 400 KB, even though the service accepted `output_format: "jpeg"`. The validator only warns (over 600 KB).
- **Picture rules:** faces in the page 4 thought bubbles, the Temple lampstand and the Greek soldiers: the first two held; the soldiers on page 7 look Roman, not Greek (details below).

**Recommendation:**

- **Phase 1b (PDF):** can go ahead, but first deal with picture size. Either add a resize or lower-quality step for the reader (the PDF will want the big originals anyway), or raise the budget. This is the main thing the live run found.
- **Phase 2:** go ahead on the same design (REFERENCE mode, with a Claude member plan, scenes, quality check and one redraw). Before it, someone from the family should rate likeness (all scores here are Claude grading its own work), and the page 7 soldier rule and the cost-of-rejected-calls question should be settled.
- **Not proven yet:** real children's photos (still untested, as in Phase 0).

## What was run

| Item | Value |
| --- | --- |
| Folder | `family-test/my-family/` (git-ignored), built from the Phase 0 fixtures only: `family.json` with `consent: true`, `orderId: "synthetic-family"`, a title line, a short dedication, and a copy of each fixture image under `photos/<id>/` |
| People | `abba` David (adult), `ima` Miriam (adult), `child1` Ava (child-6-9), `child2` Noah (child-2-5) |
| Claude deployment | `claude-opus-5-5-fast` (Foundry) |
| Image deployment | `gpt-image-2.5-sunburst` (edits on the `v1` endpoint) |
| Dry run | `npm run family-book -- family-test/my-family --dry-run`: 4 people, 11 personalized pages, estimated $6.01 from scratch (worst case with redraws $11.14). Nothing was called or written. |
| Live run | `FAMILY_ORDER_CAP=15 npm run family-book -- family-test/my-family` (one run, no resume needed) |
| Key check | The dry run printed no missing-key warning (the key was not read or printed by me). The live run authenticated on the first call. |

Result: `public/orders/synthetic-family/` (git-ignored) with `book.json`, 11 page pictures and 10 coloring pages; the other pages of the 21 use the standard book pictures. The work files (photo checks, descriptions, 4 sheets, plan, scenes, `calls.jsonl`, `ledger.json`) are in `orders-work/synthetic-family/` (git-ignored). The script's own end-of-run summary: "Pages personalized: 11 of 11 (0, 3, 4, 5, 7, 10, 14, 16, 17, 19, 20)", "Needs a person to look at: 0 page(s)", "Validation: OK".

## Validation

| Command | Result |
| --- | --- |
| `node scripts/validate-book.mjs --order synthetic-family` | exit 0, "order synthetic-family: 21 pages checked. Pictures: 21. Coloring pages: 20." plus 16 warnings (below) |
| `npm run validate` | exit 0 (it checks the book and every order present) |

The 16 warnings: 15 are picture size warnings (over 600 KB: 11 page pictures and 4 coloring pages), and 1 is "page 1: the words changed after its picture scene was written; run npm run prompts". The last one is about the standard book text, not about this run, and was not touched.

## Steps, calls and cost

All dollar figures are **estimates** from the `PRICES` table in the scripts (same as Phase 0), not the Azure invoice. Counts and times are measured, from `orders-work/synthetic-family/calls.jsonl` (61 lines). The ledger total is $6.134 (61 calls), which matches the sum of the lines.

| Step | What | Calls | Refused | Retries | Time per call | Estimated cost |
| --- | --- | --- | --- | --- | --- | --- |
| A | Claude checks the 4 photos | 4 | 0 | 0 | 0.8 to 1.8 s | $0.071 |
| B | Claude describes the 4 people | 4 | 0 | 0 | 1.4 to 2.3 s | $0.110 |
| C | 4 character sheets (image edit, medium, 1 reference each) | 4 | 0 | 0 | 17.6 to 19.5 s | $0.292 |
| D | Member plan (1 call) and 11 scenes (11 calls) from Claude | 12 | 0 | 0 | plan 1.5 s; scenes 1.3 to 3.3 s | $0.527 ($0.031 plan, $0.496 scenes) |
| E | 11 page pictures (image edit, high) | 11 | 0 | 0 | 31.9 to 38.6 s (average 35.1 s) | $3.020 |
| F | Claude quality checks (11 first checks and 2 re-checks) | 13 | 0 | 0 | 2.4 to 3.9 s | $1.135 |
| E (redraw) | 2 medium redraws (pages 0 and 20) | 2 | 0 | 2 redraws | 19.6 to 24.1 s | $0.176 |
| G | 10 coloring pages (image edit, medium) | 11 | 0 | 1 | 10.5 to 22.2 s (average 19.3 s) | $0.803 |
| **Total** | | **61** | **0** | **3** | | **$6.134** |

- **Refusals: none.** No prompt was re-sent unchanged, no filter was weakened.
- **Retries: 3.** Pages 0 and 20 failed Claude's check at high quality and were redrawn once at medium; both then passed. The third is a coloring page for page 4: the first image call failed with `network error: fetch failed` after 10.5 s (counted at full estimate, $0.073) and the second succeeded.
- Why pages 0 and 20 failed the first check is **not recorded**: `pages.json` keeps the problem list only for the final attempt, which was empty, and the run log prints only "quality check fail". This is a gap for Phase 2 (keep the reasons).
- Average costs: high page picture $0.275, medium redraw $0.088, quality check $0.087, coloring page $0.073, character sheet $0.073.

## Cost and time against the targets

| Measure | Target | This run |
| --- | --- | --- |
| AI cost per paid book | $8 to $11 | **$6.13** for 11 personalized pictures, 10 coloring pages and 4 sheets (25 images, plus 2 redraws and 1 failed call) |
| Cost against the dry-run estimate | n/a | $6.13 against $6.01 expected (+2%); worst case $11.14 was not reached |
| Rate limit | 10 requests per minute | 61 calls in 916 s, about 4 per minute; the pacer never held the run up. Claude calls peaked at 10 in any 60 seconds when counted by start time (11 when counted by record time, which includes each call's latency, so this is not a pacing breach) |
| Wall time | none set | 916 s (15.3 minutes); the sum of the call times is 795 s |

Why this is under the target: the Phase 0 extrapolation assumed about 48 pictures (12 family pages, a cover and dedication picture, 20 coloring pages and 10 other medium pictures, plus retries). This book has 11 family pictures including the cover, 10 coloring pages and no extra pictures. Per image the prices match Phase 0 ($0.275 for a high page, against about $0.28; medium edits $0.073). Intake, 4 sheets and the plan cost $0.50 in total ($0.504 from `calls.jsonl`, steps A, B, C and the plan call), slightly above the unpaid-preview estimate of $0.43 to $0.47 from Phase 0.

The invoice is still unknown, and the failed network call is counted as if billed.

## Pages that need a person

None. `needsHuman` is false for all 11 pages. Pages 0 and 20 took two attempts (above); the other 9 passed first try.

## Mode per person

| Person | Photo check | Mode used | Fallback |
| --- | --- | --- | --- |
| David (`abba`) | usable, age guess adult | reference | none |
| Miriam (`ima`) | usable, age guess adult | reference | none |
| Ava (`child1`) | usable, age guess child-6-9 | reference | none |
| Noah (`child2`) | usable, age guess child-2-5 | reference | none |

The member plan came from Claude (`plan.json` source `claude`), not the fixed rotation. People per page: 4 people on page 3; 3 on pages 4, 19 and 20; 2 on pages 0, 5, 7, 10, 14, 16 and 17. Descriptions were not edited by hand. As in Phase 0, children here are illustrations, so this does not show what a real child's photo does.

## Did the picture-rule fixes hold?

I looked at pages 0, 4, 7, 16, 17 and 19 myself (the others were not opened). Claude's own check passed all of them.

- **Faces in thought bubbles on page 4: held.** The four small scenes (the first man and woman, Moses at the sea, Daniel with the lions, David and Goliath) show tiny figures seen from behind or from far away; no clear faces. Only the three family members (David, Ava, Noah) have faces in front. This fixes the Phase 0 finding for page 4. Note that Adam and Eve are bare-backed from behind and distant, modest but worth a family glance.
- **Lampstand on Temple pages: held, with one caveat.** The lamp inside the Temple on pages 0, 16 and 17 is a golden branched lampstand with a base and an arched shape, not a nine-branch hanukkiyah. The nine-candle menorah appears only on page 19 (a modern kitchen window), as intended. The caveat: at the size I viewed, I could not count the branches exactly (it looks like seven, partly hidden by the door on page 16), so "seven-branched" is not confirmed by a count.
- **Greek soldiers: only partly held.** Page 7 has the king's soldiers small and far away as asked, with round shields and bronze helmets, but they also wear segmented chest armor, red skirts and red plumed crests, which read as **Roman** soldiers. This is the same kind of drift that Phase 0 saw on Goliath. The prompt rule should name what Greek-era soldiers wear (linen or bronze cuirass, no segmented plates, no red crest). Judah also wears a bronze helmet, a red cloak and a round shield on pages 0, 16 and 17, which is fine.
- **Other things I saw:** no readable text anywhere, scrolls and coins show squiggles and marks only; nothing frightening (page 7 shows worried faces and distant soldiers, calm); the family looks like itself across pages (glasses and beard, braids and freckles, curls); pictures are in the style of the book, not photoreal; clothes change correctly between the ancient pages and the modern page 19 (sweater, overalls, T-shirt).

## Picture sizes against the reader budget

Measured from the files in `public/orders/synthetic-family/` (all are JPEG).

| Group | Files | Smallest | Largest | Average | Over 400 KB | Total |
| --- | --- | --- | --- | --- | --- | --- |
| Page pictures | 11 | 719 KB | 954 KB | 795 KB | **11 of 11** | 8.5 MB |
| Coloring pages | 10 | 517 KB | 695 KB | 602 KB | **10 of 10** | 5.9 MB |

(KB here is 1024 bytes, the validator's unit.) The budget is about 400 KB per picture; the order's pictures are about 1.3 to 2.4 times that. The validator warns above 600 KB; every page picture and 4 of the 10 coloring pages trigger it (the others are between 517 and 600 KB). The 4 character sheets are PNG at about 2.6 MB each, but they are work files and are not shown in the reader.

**`output_format: "jpeg"` was accepted.** All 11 page pictures and 10 coloring pages are saved as JPEG (`pages.json` records `format: "jpeg"` for every page; the "does not accept output_format" fallback message is not in the run log). The size cost is the compression level: the script asks for `output_compression: 85`, which is too high for a 400 KB budget at 1024x1536. A lower setting, or a resize or recompress step after download, is needed; this task did not change any code.

## Risks and open questions

- **Picture size is over budget** (above). Phase 1b should not add the PDF until the reader copy is decided.
- **Real children's photos are still untested.** Unchanged from Phase 0; this run used only synthetic people.
- **Cost is an estimate, not the invoice.** Compare `calls.jsonl` with the Azure bill. The failed network call ($0.073) is counted as billed.
- **Likeness scores are Claude grading itself.** No person rated the pictures. The family should rate them before Phase 2.
- **Failed-check reasons are not kept** (pages 0 and 20), so we cannot say what the first drafts got wrong.
- **Greek soldiers look Roman on page 7.** The prompt rule needs the details of Greek-era dress.
- **Lampstand branch count is unverified** by me (looks like seven; not counted).
- **A network failure can happen mid-run.** One coloring call failed with `fetch failed` and was retried once; the retry worked. A longer outage could stop a run; it resumes from its saved state.
- **Known limit B28 (not hit):** a scene Claude declines stops the run with exit 1 and no book. This run had no refusals, so it was not exercised.
- **Validator warning on page 1 of the standard book** ("words changed after its picture scene was written") is not caused by this work, but `npm run validate` prints it every time.
- **The kit's pre-flight line** still names the old `AZURE_API_KEY` (`.claude/skills/feature/reference/preflight.md`, line 12); the variable the scripts read is `AZURE_IMAGE_API_KEY`.

## Files

The order book, pictures and all work files are git-ignored and not committed: `public/orders/synthetic-family/`, `orders-work/synthetic-family/` (including `calls.jsonl`, `ledger.json`, `run.log`) and `family-test/my-family/`. No photo, generated image or key is in the repository. Only this report is a tracked change.

To repeat the run (needs a valid `AZURE_IMAGE_API_KEY` in `.env`):

```
npm run family-book -- family-test/my-family --dry-run
FAMILY_ORDER_CAP=15 npm run family-book -- family-test/my-family
node scripts/validate-book.mjs --order synthetic-family
```
