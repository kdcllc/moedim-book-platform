# Wizard design review (task 08)

Every page of the family-book wizard (`/create.html`), its sign-in panel and header bar, and the reader's share view
were reviewed with two skills:

- `web-design-guidelines`: the current Vercel Web Interface Guidelines were fetched (accessibility, focus states, forms,
  animation, typography, content handling, images, navigation and state, touch, layout, theming, hover states, copy) and
  applied to `src/create/**`, `create.html`, `src/main.ts` and `src/styles.css`.
- `ui-ux-pro-max`: searches (`--domain ux`) for "focus not obscured", "progress indicator loading feedback", "touch
  target size spacing", "error summary validation" and "reduced motion"; priority 1 to 8 checks (accessibility, touch,
  layout and responsive, typography and colour, animation, forms and feedback).

Checks run in a real browser (fake wizard, headless Chromium, 375px and 1280px, every step): horizontal overflow
(0 everywhere), controls without an accessible name (none), controls under 44 px (none; all at least 44 px),
first-Tab focus ring (3 px solid), focus after a redraw, Shift+Tab to the new skip button, reduced motion, and
contrast from the palette (ratios below).

Severity: **high** = blocks a keyboard or screen-reader user, fails WCAG 2.2 AA contrast (4.5:1 text, 3:1 large text/UI)
or target size (24 px minimum; 44 px is the project goal), hides needed state, or can lose data; **medium** = noticeable
usability or consistency problem with a workaround; **low** = polish.

Contrast (WCAG ratio): ink on paper 12.0; ink-soft on paper 6.1; accent on paper 6.7; accent on error box 7.1;
white on accent 7.7; ink-soft on paper-edge 5.0; accent on paper-edge 5.6. All pass AA; no palette change was needed.

Guideline sources are written as `WIG` (web-design-guidelines: category) and `UXPM` (ui-ux-pro-max: rule).

## 1. Start

| finding | guideline source | severity | fixed in |
|---|---|---|---|
| The Start button is disabled until both boxes are ticked, but nothing ties the "Tick both boxes to start." hint to it, so a screen-reader user hears only "dimmed" | UXPM: Forms and feedback (helper text); WIG: Forms | medium | `src/create/steps/start.ts` (`aria-describedby` on the button) |
| Checkboxes are 44 px with clickable labels, labels visible, no overflow at 375 px | WIG: Forms, Touch; UXPM: Touch target size | no finding | checks run: target sizes, overflow, focus |

## 2. Family

| finding | guideline source | severity | fixed in |
|---|---|---|---|
| After "Next" with an empty name, the error text appears but focus stays on the button, so a keyboard user must hunt for the field | WIG: Forms (focus the first error on submit); UXPM: Focusable error summary | high | `src/create/steps/family.ts`, `src/create/ui.ts` (`focusFirstInvalid`) |
| Error line is linked to its field (`aria-describedby`, `aria-invalid`), has the "Problem:" prefix (not colour only) | UXPM: Error placement | no finding | already compliant |
| Person name input has no `name` attribute or spellcheck off | WIG: Forms | low | not fixed: autocomplete is already `off`; names are typed once and a `name` adds nothing here |

## 3. Photos (and the crop dialog)

| finding | guideline source | severity | fixed in |
|---|---|---|---|
| After adding a photo the whole list is redrawn, which removes the focused file input; focus falls to the top of the page for a keyboard user | WIG: Accessibility, Focus states; UXPM: Focus management | high | `src/create/steps/photos.ts` (focus returns to the person's file input, or to "Check my photos" when that person is full) |
| Crop dialog: a modal `<dialog>` with a labelled heading, Escape closes and returns focus, 44 px handles, keyboard move and resize, status text for "Too small" | WIG: Accessibility, Touch; UXPM: Target size, Dragging movements | no finding | checks run: open, Escape, overflow at 375 px, sizes |
| The dialog could scroll the page behind it | WIG: Touch (overscroll containment in modals) | low | `src/create/create.css` (`overscroll-behavior: contain`) |
| Thumbnails and failed pictures: `picture()` shows text and a Reload button, never a blank box | UXPM: Loading states | no finding | already compliant |

## 4. Describe

| finding | guideline source | severity | fixed in |
|---|---|---|---|
| The character counter under each description was not tied to the textarea, so its limit was silent | WIG: Forms; UXPM: Helper text | medium | `src/create/steps/describe.ts`, `src/create/ui.ts` (`field()` takes extra described-by ids) |
| A failed "Save" or empty description left focus on the button | WIG: Forms (focus first error) | high | `src/create/steps/describe.ts` (focus the textarea) |
| After "Try again" the status block replaces the focused button, dropping focus | WIG: Focus states | medium | `src/create/steps/describe.ts`, `src/create/ui.ts` (`restoreFocus`) |
| The wait shows a determinate bar, stage text, counts and `aria-busy` | UXPM: Loading indicators | no finding | task 07; re-checked in the browser |

## 5. Characters

| finding | guideline source | severity | fixed in |
|---|---|---|---|
| "Redraw" and "Try again" are replaced by the wait block when pressed, so focus is lost | WIG: Focus states; UXPM: Focus management | medium | `src/create/steps/characters.ts` (`restoreFocus` after each drawn screen) |
| Pictures have alt text naming the person; counts "N of 2 redraws used" are text, not colour | WIG: Images, Accessibility | no finding | checks run |

## 6. Dedication

| finding | guideline source | severity | fixed in |
|---|---|---|---|
| Counters not linked to their fields | WIG: Forms; UXPM: Helper text | medium | `src/create/steps/dedication.ts` |
| Too-long text error did not move focus | WIG: Forms | medium | `src/create/steps/dedication.ts` (`focusFirstInvalid`) |
| Placeholder ends with an ellipsis and shows an example; label stays visible | WIG: Forms (placeholders) | no finding | already compliant |

## 7. Summary

| finding | guideline source | severity | fixed in |
|---|---|---|---|
| Cost text is a polite status region, lists use real `<ul>`, headings in order, "Make my book" disabled while it starts | WIG: Accessibility, Forms; UXPM: Loading feedback | no finding | checks run: overflow, names, focus, contrast |

## 8. Progress (Making your book)

| finding | guideline source | severity | fixed in |
|---|---|---|---|
| The screen swaps to a problem box or the wait block when a button is pressed, dropping focus | WIG: Focus states | medium | `src/create/steps/progress.ts` (`restoreFocus`) |
| The bar text ("1 of 11 pictures drawn") and the counts line ("1 of 11 pages drawn") say nearly the same thing | UXPM: Consistency | medium | not fixed: the existing e2e tests assert "N of M pages drawn"; task 09 may merge the two |
| The checklist is text ("done", "working on it"), not colour only; spinner and bar respect reduced motion | UXPM: Reduced motion, Color not only | no finding | checks run (reduced-motion emulation) |
| After the bar passes from "steps" to "pictures" the value restarts | UXPM: Progress indicators | low | not fixed: task 07 decision, the value rises within each stage |

## 9. Review

| finding | guideline source | severity | fixed in |
|---|---|---|---|
| Page pictures load lazily without a fixed box, so the grid can shift as they arrive | WIG: Images (dimensions, layout shift) | low | not fixed: the picture ratio is not known to the wizard and a wrong ratio would crop the art |
| "Please look at this page" box uses the error style for a warning | UXPM: Consistency | low | not fixed: it asks a person to act, so the strong border is intended |
| Links that open a new tab say so; 44 px buttons; alt text per page | WIG: Navigation; UXPM: Touch | no finding | checks run |

## 10. Delivery (and Share with family)

| finding | guideline source | severity | fixed in |
|---|---|---|---|
| After "Make a new link" or "Yes, stop sharing" the redrawn panel dropped keyboard focus | WIG: Focus states | high | `src/create/steps/delivery.ts` (focus the new link field, or "Create a link") |
| A failed clipboard write after leaving the step still ran focus and status code | WIG: Navigation and state (stale async work) | low | `src/create/steps/delivery.ts` (return when `signal.aborted`) |
| The "Stop sharing?" question used the error box, so a neutral question looked like a failure | UXPM: Consistency, Color semantics | medium | `src/create/steps/delivery.ts`, `src/create/create.css` (`.confirm-box`; the delete question uses `.confirm-box.danger`) |
| Both questions are `alertdialog` regions with Yes/No, focus on "No" first | WIG: Navigation (confirm destructive actions) | no finding | checks run |
| The status line ("Link created.") sits below the open question | UXPM: Feedback placement | low | not fixed: it is a polite live region, so it is still announced |

## 11. Sign-in / sign-out panel

| finding | guideline source | severity | fixed in |
|---|---|---|---|
| The "Sign in" link was about 44 px by padding only | WCAG 2.2 target size; UXPM: Touch target size | low | `src/create/create.css` (`min-height: 44px`) |
| The panel is an alert with a focused heading (confirmed: focus lands on the heading); "Signed in as" line and "Sign out" link are 44 px, contrast 6.7:1 | WIG: Accessibility | no finding | checks run in the browser with a mocked 401 (`src/create/account.ts` has no markup) |
| A page without JavaScript was blank | WIG: Content handling (empty states) | low | `create.html` (`<noscript>` line) |

## 12. Header bar ("Step n of 10")

Current state: the step list is drawn by `src/create/stepper.ts` (a sidebar from 60rem, a horizontally scrolling strip
below that), beside or above the step with the "Your book so far" panel (`src/create/book-panel.ts`). The hidden words
for a step not reached are now "Step n, " and ", not done yet". The findings below are the review as made.

| finding | guideline source | severity | fixed in |
|---|---|---|---|
| The bar had only `aria-label` and no value text, and a separate visible label | WIG: Accessibility; UXPM: Progress indicators | high | `src/create/main.ts` (`drawHeader`: `aria-labelledby` the visible label, `aria-valuemin/max/now`, `aria-valuetext` "Step n of 10: name") |
| The old bar had a faint track and a different look from the per-step bar | UXPM: Consistency | medium | `src/create/main.ts`, `src/create/create.css` (now the `.pbar-track` / `.pbar-fill` look); width set through the CSSOM only; reduced motion removes the transition (checked: `0s`) |
| Step names that are not reachable yet were `<span aria-label>`, which assistive tech ignores | WIG: Accessibility (names on non-interactive elements) | medium | `src/create/main.ts` (visually hidden "Step n, " and ", not available yet"; now `src/create/stepper.ts`, ", not done yet") |
| Ten step buttons come before the page content with no way past them | WIG: Accessibility (skip link) | medium | `src/create/main.ts`, `src/create/create.css` ("Skip to this step" button; not a `#` link because the hash is the router's) |
| Gap between step buttons was 5.6 px | UXPM: Touch spacing (8 px) | low | `src/create/create.css` (8 px) |
| No hover feedback on buttons; headings could wrap with an orphan; no declared colour scheme | WIG: Hover states, Typography, Theming | low | `src/create/create.css` (hover where a pointer exists, `text-wrap: balance`, `color-scheme: light`) |
| `theme-color` is the brown of the reader bar, not the paper colour | WIG: Theming | low | not fixed: it matches the reader and the site; changing the browser bar colour is a brand choice |

## 13. Reader share view

| finding | guideline source | severity | fixed in |
|---|---|---|---|
| The "link does not work any more" notice has a focused heading, plain words that say what to do, two 44 px links, no overflow at 375 or 1280 px | WIG: Accessibility, Content and copy; UXPM: Error clarity | no finding | checks run in the browser (`src/main.ts`, `src/styles.css`) |
| "Make your own family book" link: real `<a>`, 44 px, 3 px focus ring, contrast 6.7:1, `rel=noreferrer` on a share link so the token is not sent on | WIG: Navigation (real links), Focus states | no finding | checks run |
| The shared book gives no sign that it is a read-only shared copy | UXPM: Feedback | low | not fixed: out of scope for presentation-only changes; the owner's panel already says what the link allows |
