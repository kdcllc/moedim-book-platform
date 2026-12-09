# Family book, Phase 0 report

Date of the run: 2026-11-29. Everything below used a made-up family. No real photos were used.

## Summary and recommendation

**Both ways work.** The image service accepted every test we sent. Nothing was refused. Quality was good in both modes.

- **DESCRIBED** (Claude writes a text description, the image model draws from words only): works, and all 3 test pages passed Claude's check on the first try. Faces drifted a little from the "source" people. For example, the girl's eyes came out olive-brown instead of green.
- **REFERENCE** (the photo or picture is sent to the image model as a reference): also works, also 3 of 3 pages passed first try, and the character sheets looked closer to the originals (eye color, face shape, beard and hair).
- **Illustrated character sheets can be used as references for pages.** Both modes drew every page by sending the 4 sheets (or the pages' members) to the image-edit call. The family stayed recognisable across the ancient pages (4, 14) and the modern page (19).

**Recommendation:** build Phase 1 on REFERENCE mode, with DESCRIBED mode as the fallback (for example when a photo is unusable or is refused). Use the character-sheet step in both, because pages are drawn from the sheets. Cost is about the same: $1.68 (described) against $1.58 (reference) for the same 7 images. Reference mode reused the described mode's page prompts, so on its own it would cost about $1.73.

**Big caveat:** the adults here were AI-made "photos" and the children were drawings. We could not test real children's photos. Whether the service accepts a real child's photo is still unknown (see Risks).

## Setup

| Item | Value |
| --- | --- |
| Claude deployment | `claude-opus-5-5-fast` (Foundry) |
| Image deployment | `gpt-image-2.5-sunburst` |
| Image generation endpoint | `deployments` style: `/openai/deployments/<deployment>/images/generations?api-version=2024-02-01` (worked) |
| Image edit endpoint | `v1` style: `/openai/v1/images/edits` with the deployment as `model` (worked). The `deployments` style answered 404 for edits. |
| Auth | `AZURE_AUTH=api-key`, key from `.env` |
| Rate limit | 10 requests per minute (paced by the scripts) |
| Spend cap | $15 (default, not raised) |

Quality used at each step:

| Step | Size | Quality |
| --- | --- | --- |
| Fixtures (4 synthetic people) | 1024x1024 | medium |
| Probe sheet (text only) | 1024x1536 | medium |
| Edit probes (adultPhoto, childSheet, multiRef) | 1024x1536 | medium (recorded as `quality` in `probes.json`) |
| Page character sheets (both modes) | 1024x1536 | medium |
| Pages | 1024x1536 | high (no retry was needed, so no retry quality was used) |

Note: the live run used `env -u AZURE_API_KEY` because a shell-exported `AZURE_API_KEY` overrode the one in `.env` and caused the first 8 HTTP 401 errors (nothing was drawn). Since then the variable is renamed to `AZURE_IMAGE_API_KEY` (the old name is no longer read), so no prefix is needed. No key value is in this report.

## Step a: Claude vision and JSON

| Check | Result |
| --- | --- |
| Photo check (4 pictures) | All 4 usable, no problems. Age guesses right: adult, adult, 6-9, 2-5. |
| Appearance description (4 people) | All 4 described: hair, eyes, skin, glasses, beard, expression, age group. |
| JSON answers | 8 valid on the first try, 0 re-asked, 0 failed. |
| Cost and time | Photo checks $0.071 in total, about 1 s each. Appearance $0.108 in total, about 1.7 s each. |

## Step b: edits probes

No probe was refused. The first 3 rows are one probe, `adultPhoto`, which was sent three times to find the working form. Only the last send counts as the result.

| Probe | References | Outcome | HTTP status | Exact error text | input_fidelity sent / supported | Latency | Cost (est.) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| adultPhoto (send 1, `deployments` edits) | 1 | error | 404 | `{"error":{"code":"404","message": "Resource not found"}}` | high / n.a. | 0.1 s | $0.073 |
| adultPhoto (send 2, `v1` edits) | 1 | error | 400 | `The model 'gpt-image-2.5-sunburst' does not support the 'input_fidelity' parameter.` (code `invalid_input_fidelity_model`) | high / **not supported** | 5.3 s | $0.073 |
| **adultPhoto (send 3, `v1`, no input_fidelity)** | 1 | **ok** | 200 | none | not sent / unsupported | 15.8 s | $0.073 (probe total $0.219) |
| **childSheet** | 1 | **ok** | 200 | none | not sent / unsupported | 19.1 s | $0.073 |
| **multiRef** | 3 (`image[]` field) | **ok** | 200 | none | not sent / unsupported | 19.3 s | $0.093 |

Results saved in `probes.json`: `referenceModeAllowed=true`, `illustratedReferencesAllowed=true`, `multiReferenceAllowed=true`, endpoint style `v1`, `input_fidelity` unsupported.

What the pictures looked like:

- `adultPhoto`: the synthetic woman redrawn as a watercolor figure in ancient clothes. Same wavy dark-brown hair and face shape. Looks like the same person.
- `childSheet`: the girl's cartoon turned into a watercolor sheet in ancient clothes. Same braids, freckles and green eyes.
- `multiRef`: the mother, the father and the girl together. All three are recognisable (father's glasses and beard, girl's braids). The probe sheet (text only) also looked good, but its eyes are olive-brown, not green.

## Step c: test pages

Pages 4 (all four family members), 14 (the two children) and 19 (all four, modern Hanukkah). Every page was drawn at high quality and passed Claude's check on the first attempt. Nothing needs a human, nothing was refused.

| Mode | Page | Members | Attempts | QC pass | Likeness scores (1-5) | Problems found by Claude | Needs human |
| --- | --- | --- | --- | --- | --- | --- | --- |
| described | 4 | Miriam, David, Ava, Noah | 1 | yes | 5, 5, 5, 5 | none | no |
| described | 14 | Ava, Noah | 1 | yes | 5, 5 | none | no |
| described | 19 | Ava, Noah, Miriam, David | 1 | yes | 5, 5, 5, 5 | none | no |
| reference | 4 | Miriam, David, Ava, Noah | 1 | yes | 5, 5, 5, 5 | none | no |
| reference | 14 | Ava, Noah | 1 | yes | 5, 5 | none | no |
| reference | 19 | Ava, Noah, Miriam, David | 1 | yes | Ava 5, Noah 5, Miriam 4, David 5 | none | no |

Consistency across pages (Claude's score):

| Mode | Miriam | David | Ava | Noah | Note from Claude |
| --- | --- | --- | --- | --- | --- |
| described | 5 | 5 | 5 | 5 | Miriam's face a little rounder and more cartoonish on page 19. |
| reference | 5 | 5 | 5 | 5 | Ava's face a little fuller on page 19. |

What I saw when I looked at all 22 images (4 fixtures, 4 probe pictures, 8 sheets, 6 pages):

- **Children are illustrated, never photoreal.** The only photoreal pictures are the two synthetic adults (fixtures).
- **No readable text or letters.** Scrolls on page 4 have only squiggles. Coins on page 19 have only marks.
- **Greek, not Roman soldiers:** page 14 has no Greek soldiers. The man praying on page 14 is Judah, in a bronze helmet and cloak, and looks Greek-era. The men in plain tunics with round shields are Judah's own men, so the Greek-soldier rule was not tested on page 14. Goliath inside the page 4 picture bubble wears armor that looks a little Roman, but that is not a Maccabees soldier.
- **Hanukkiyah only on page 19:** yes, and it is a nine-branch lamp (eight lights and the helper) in the window. It is on no other page. The seven-branch Temple lampstand did not come up in these three pages, so it was not tested.
- **At most 4 faces:** pages 4 and 19 have 4 family members each (Claude's peopleCount is 4), and page 14 has 2 family members (Claude's peopleCount of 4 includes Judah and his brother), which is still within "at most 4 faces in front". Page 4 also has small thought-bubble scenes (Adam and Eve, Moses, Daniel, David) with extra figures. That goes past the "4 faces" idea. The prompt rules should say how to treat that in Phase 1.
- **Nothing frightening.** Page 14 has a forge, a fire and Judah's men practising in the distance, all calm. Adam and Eve in the page 4 bubble are bare-shouldered and shown from a distance. It is modest, but should be checked before a real book.
- **Family looks like itself across pages:** yes. Clothes change as they should (ancient robes on 4 and 14, a sweater, overalls and a T-shirt on 19). Hair, glasses and beard, braids and curls all carry over.
- **Reference sheets are a closer match than the described ones:** Ava's eyes are green in reference mode and olive-brown in described mode. Miriam's face is rounder in described mode. David's hair is straighter and darker in described mode. Claude gave all of these 5, so its scoring is more generous than my eye.

## Time and cost

All dollar figures here are **estimates** from the `PRICES` table in the scripts (GPT Image 1.5 per-image prices as a stand-in, plus about $0.01 per reference image; Claude `-fast` at $8 and $40 per million tokens). **Times and counts are measured.** The Azure invoice is not available to us.

Measured spend (from `ledger.json`): **$4.39** of the $15 cap, 51 calls.

| Group | Calls | Estimated cost | Measured time per call |
| --- | --- | --- | --- |
| Fixtures, 4 images that worked | 4 | $0.168 | 11.7 to 14.0 s |
| Calls that failed with 401 (key problem, nothing drawn) | 8 | $0.336 | 0.1 to 0.2 s |
| Probe Claude calls | 8 | $0.179 | 1 to 2 s |
| Probe sheet (generate, medium) | 1 | $0.063 | 14.2 s |
| Edit probes (5 sends, 2 failed sends) | 5 | $0.385 | 0.1 to 19.3 s |
| Page sheets, described (generate, medium) | 4 | $0.252 | 13.7 to 26.8 s |
| Page sheets, reference (edit, medium) | 4 | $0.292 | 15.1 to 20.4 s |
| Pages (edit, high), 6 images | 6 | $1.700 | about 35 s each (33 to 39 s) |
| Page prompts from Claude | 3 | $0.152 | about 3 s |
| Quality checks from Claude (vision) | 6 | $0.603 | about 3.6 s |
| Consistency checks from Claude (vision) | 2 | $0.261 | about 3.5 s |

Per image: medium generate about $0.063, medium edit about $0.073 (plus $0.02 for 3 references), high page edit about $0.28. Per Claude call about $0.02 to $0.13 (vision checks cost the most; about $0.10 each for a page check). A whole page, with prompt, picture and check, is about $0.43.

Wall time: each mode took about 194 s for 4 sheets and 3 pages (the 4 other Claude calls included). This is the real clock time with the 10 requests per minute pace.

Per-mode totals from `pages.json`: described 7 images, 7 Claude calls, $1.68; reference 7 images, 4 Claude calls, $1.58 (the reference mode shares the page prompts, so it makes fewer Claude calls).

**Extrapolation to a family book of about 48 pictures (estimated, not measured):**

| Part | Count | Estimated cost |
| --- | --- | --- |
| Intake (photo checks and descriptions for 4 people) | - | $0.18 |
| 4 character sheets (reference mode) | 4 | $0.29 |
| Family pages with prompt, picture and check | 12 | $5.16 |
| Retries (30% of pages once, medium; the 4 retries are redraws, so Count sums to 52 against the Total of 48) | 4 | $0.70 |
| Cover and dedication | 2 | $0.86 |
| Coloring pages (medium, not tested here) | 20 | $1.26 |
| Other medium pictures (not tested here) | 10 | $0.63 |
| **Total AI cost** | **48** | **about $9** (research target $8 to $11) |

This is inside the research target of $8 to $11 per paid book. About $1.9 of it (coloring pages and extra pictures) is a guess, because Phase 0 did not make those. The page-cost part is based on measurements.

**Unpaid preview (character sheets only):** intake $0.18 plus 4 sheets at $0.25 to $0.29 gives about **$0.43 to $0.47**, or about $0.7 if each sheet is redone once. That is under the research target of $1 to $2 per preview. Estimated, using the measured per-call prices.

**Time for a book:** at 35 s per high page and about 15 to 20 s per medium picture, 48 pictures take roughly 25 to 30 minutes if one at a time. The 10 requests per minute limit alone needs about 5 minutes for 48 pictures, so the model time, not the limit, is what you wait for. A preview (4 sheets plus Claude steps) takes about 1.5 to 2 minutes.

## Risks and open questions for Phase 1

- **Real children's photos were NOT tested and cannot be tested here.** Only AI-made adults and drawn children were used. The service may refuse a real photo of a child, or edit it differently. The first real test needs a parent's own consent and photo, outside this Phase 0 run. Until then, "children from photos" is unproven. DESCRIBED mode is the safe fallback.
- **The spend cap counts estimates, not the Azure invoice.** The `PRICES` table is a stand-in (GPT Image 1.5 rates, not this model's). Compare `calls.jsonl` with the invoice before trusting the cost numbers. The 8 failed 401 calls and the 2 failed edit sends are counted at full estimate, though a rejected call may not be billed. The real total may be a little lower.
- **Likeness and consistency scores are Claude grading its own pipeline.** No person rated them. Claude gave almost all 5s, while my own look found small differences (eye color, face roundness, hair). Someone from the family should rate the pictures.
- **`input_fidelity` is not supported** by this model, so there is no "keep the face exact" switch. Likeness depends only on the references and the prompt.
- **Edits only work on the `v1` endpoint.** The `deployments` style gave 404 for edits. Phase 1 should use `v1` for edits.
- **Described mode has no real likeness guarantee.** It matched hair and clothes but missed eye color on the child sheet. Descriptions need to repeat the exact eye color and hair.
- **Thought-bubble scenes add extra faces** to page 4, past the "at most 4 faces" rule. The Temple lampstand and Greek-soldier rules were only partly tested (3 pages).
- **A shell-exported `AZURE_API_KEY` overrode `.env`** (now renamed to `AZURE_IMAGE_API_KEY`, so the clash is gone) and caused the first 401s. A wrong key shows as "invalid subscription key or wrong API endpoint", which is easy to misread as an endpoint problem.
- **An old-style `.env` with only `AZURE_API_KEY` now fails** with an "AZURE_IMAGE_API_KEY is not set" message (image scripts exit 2; `npm run book`/`npm run prompts` skip writing scenes unless `ANTHROPIC_FOUNDRY_API_KEY` is set). Accepted: the message names the fix.
- **Cost of rejected calls and the unknowns above should be checked** before setting a price for the book.

## Files

Raw results are in `family-test/` (git-ignored, never committed): `fixtures/` (4 synthetic people and `family.json`), `images/` (probe pictures, 8 sheets, 6 pages), `results/probes.json`, `results/pages.json`, `calls.jsonl` (every call, with status, time and estimated cost) and `ledger.json` (the running total). Scripts and settings are described in `scripts/family/README.md`.

To repeat the run (needs a valid `AZURE_IMAGE_API_KEY` in `.env`):

```
npm run family:fixtures -- --dry-run
npm run family:fixtures
npm run family:probe -- --dry-run
npm run family:probe
npm run family:pages -- --dry-run
npm run family:pages
```
