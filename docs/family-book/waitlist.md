# Waiting list

The public site asks visitors to join a waiting list instead of sending them to the book maker. The list tests
demand before the paid launch: how fast 150 people join, who they are, and what they would pay for. Decided by the
owner on 2026-12-26.

## Promise

> Bible stories your family can step into. Personalized Hanukkah, Purim and Genesis books for Messianic Jewish
> families are coming in 2027. Join the waiting list.

One audience and one promise per page; a second promise gets its own `list_id`.

## Questions

The email comes first and is saved at once (`stage: "email"`), so a person who leaves at the questions is still on
the list. The questions follow as step two and save the full row (`stage: "complete"`). Questions 1 to 4 and 6 to 8
are multiple choice so answers can be compared; "Other" opens a short text box.

| # | Field | Question | Choices |
|---|-------|----------|---------|
| 1 | `situation` | Which best describes you? | Parent · Grandparent · Teacher (congregation or school) · Buying a gift · Other |
| 2 | `outcome` | Which outcome do you want most? | Children who know the feasts and Bible stories · Children who see themselves in the story · Reading time together across generations · A keepsake gift · Other |
| 3 | `obstacle` | What has held you back or not worked before? | Hard to find Messianic Jewish children's books · Books that don't fit our faith · Too expensive · No time to read or teach · Other |
| 4 | `budget` | What would you be happy to spend on one personalized book? | Under $15 · $15–29 · $30–49 · $50 or more |
| 5 | `anything_else` | Is there anything else you want us to know? | Open text |
| 6 | `format` | Which format would you want? | Read on a screen · Printed book · Both |
| 7 | `language` | Which language? (choose any) | English · Hebrew · Russian · Spanish · Other |
| 8 | `ages` | How old are the children who would read it? (choose any) | Under 3 · 3–5 · 6–8 · 9–12 · 13 or older |
| 9 | `stories` | Which Bible stories or topics would you most like? (choose any) | Creation · Noah · Abraham and Sarah · Joseph · Moses and the Exodus (Passover) · Ruth · David · Esther (Purim) · Daniel · The Maccabees (Hanukkah) · The life of Yeshua · The feasts (Sukkot, Shavuot, …) · Other |

Rows also carry `submitted_at`, `variant`, `list_id` and `stage`. These field names are stable: the CSV export uses
them as its column names.

## Rules

- No payment, card field or checkout, and no promise of a price or a date beyond "2027".
- Only the person's email is personal data; no children's names or photos are asked for. The person confirms they
  are 18 or older, and the page links to the privacy notice and says how to leave the list.
- One email is one entry: a repeat sign-up updates the row instead of adding a second one.
- The route is anonymous, so it needs a bot check (a hidden honeypot field and a rate limit), limits on field
  lengths and no echo of stored data.

## Site changes

- New page `/waitlist.html`, which uses the shared design system and theme control.
- Every public "Make your own family book" and "Make a book" link goes to `/waitlist.html`. Signed-in people
  (friends, family, admins) can still open `/create.html` directly.
- New anonymous `POST /api/waitlist`, stored in a new Cosmos container `waitlist` (Terraform change, applied only
  with the owner's approval).
- Admin view: the number of sign-ups (email only and complete), counts for each question, and a CSV export.

## Target

150 sign-ups by Sunday, January 31, 2027. Track page visits as well as sign-ups, so that "nobody wants it" can be
told apart from "nobody saw it". Post it to friends, family, congregations and Messianic Jewish parents' groups.

## Implementation

- Page: `/waitlist.html` (`src/waitlist/`), built where the wizard is (dev server or `VITE_CREATE=1`). On that build `/`
  is a home page with the same form, then the published books.
- API: `api/src/core/waitlist.ts` (hosted) and `scripts/create-api/server.mjs` (local, no admin routes); contract in
  [ux-api.md](ux-api.md) "Waiting list". Rows and visit counters are in the Cosmos container `waitlist`.
- Admin view: `/admin.html#waitlist` (`src/admin/views/waitlist.ts`), with CSV download and delete.
- Leaving the list: the page's privacy section gives a `mailto:` link when the build sets `VITE_CONTACT_EMAIL`, else
  says: "To leave the list, ask the person who shared this page with you to tell us, and we will remove your email."
- Visits: the page sends one visit per browser session for each list and variant; the server only adds to a day counter.
- Accepted risks: signing up again with someone's email replaces the token and can overwrite their answers (there is no
  double opt-in); the rate limits keep a hash of the IP address for at most one hour.
