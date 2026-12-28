# Admin design system (`/admin.html`)

The admin page is a sidebar app: one view per area, chosen by the URL hash. This file is the contract the view
modules in `src/admin/` build against (tokens, shell, routes, components, statuses, the book steps, accessibility). API
routes are in [ux-api.md](ux-api.md) (Admin API, Catalog, Support).

Guidance used: `ui-ux-pro-max` searches run with `--domain style` ("admin dashboard small book publisher warm"),
`color` ("admin dashboard book publisher": "Book & Reading Tracker", warm brown and amber), `typography` ("serif
headings sans body admin": a plain sans for the working UI, serif only for page titles) and `ux` ("navigation sidebar
accessibility table": skip link, heading order); and the bundled `web-design-guidelines` rules
(`.claude/skills/web-design-guidelines/references/command.md`). Direction: book-family but calm. Warm paper and
brown accents, a serif only for page titles, neutral surfaces, clear tables, status badges, light and dark mode.

## Tokens

All admin CSS is in `src/admin/`. Views write colours only as `var(--…)` (never a hex or `rgb()` value) and use
class selectors, not id selectors. Tokens live on `:root`; dark values apply under
`@media (prefers-color-scheme: dark)` for `:root:not([data-theme="light"])` and under `[data-theme="dark"]`.
`[data-theme="light"]` forces light. Contrast ratios are text on the named surface (WCAG, minimum 4.5:1).

| Token | Light | Dark | Use |
|-------|-------|------|-----|
| `--surface` | `#fbf7ee` | `#1c1813` | page background |
| `--surface-raised` | `#ffffff` | `#26211a` | cards, tables, sidebar |
| `--ink` | `#3a2a1a` | `#f1e7d3` | body text (12.9:1 / 14.4:1 on surface) |
| `--ink-soft` | `#6b5640` | `#c2b399` | secondary text (6.5:1 / 8.6:1 on surface) |
| `--border` | `#e3d8bd` | `#3d3528` | decorative rules and table lines (not for controls) |
| `--input-border` | `#8a7a62` | `#8c7c64` | borders of inputs, selects, textareas and checkboxes (WCAG 1.4.11, 3:1): 3.9:1 on surface and 4.2:1 on raised (light); 4.4:1 on surface and 3.9:1 on raised (dark) |
| `--accent` | `#8a3b1f` | `#e0a27a` | links, primary buttons (7.7:1 / 7.3:1 on raised) |
| `--accent-ink` | `#ffffff` | `#1c1813` | text on `--accent` (7.7:1 / 8.1:1) |
| `--focus` | `#8a3b1f` | `#e0a27a` | focus ring (`outline: 3px solid var(--focus)`, offset 2px) |
| `--success-ink` on `--success-bg` | `#1f5c33` on `#e3f1e6` | `#8fd6a3` on `#16301e` | 6.8:1 / 8.3:1 |
| `--warning-ink` on `--warning-bg` | `#7a4a00` on `#fbecc8` | `#f0c36d` on `#3a2a08` | 6.4:1 / 8.4:1 |
| `--danger-ink` on `--danger-bg` | `#9b1c1c` on `#fbe4e1` | `#f5a49c` on `#401614` | 6.7:1 / 7.9:1 |
| `--info-ink` on `--info-bg` | `#1d4f7a` on `#e1edf8` | `#9cc7ee` on `#12293f` | 7.2:1 / 8.4:1 |
| `--neutral-ink` on `--neutral-bg` | `#4a3d2e` on `#ece4d2` | `#d8cdb6` on `#3a3228` | 8.3:1 / 8.0:1 |
| `--radius-sm`, `--radius`, `--radius-lg` | `4px`, `8px`, `14px` | same | corners |
| `--space-1` … `--space-6` | `4px, 8px, 12px, 16px, 24px, 32px` | same | spacing scale |
| `--shadow` | `0 1px 2px rgb(58 42 26 / 12%)` | `0 1px 2px rgb(0 0 0 / 50%)` | cards, menus (tokens file only) |
| `--sans` | `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif` | same | body and controls |
| `--serif` | `"Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif` | same | view titles (`h2`) and the shell title only |
| `--text-sm`, `--text`, `--text-lg`, `--text-xl`, `--text-2xl` | `0.875rem, 1rem, 1.125rem, 1.375rem, 1.75rem` | same | type scale; body 1rem, line height 1.5 |

The palette matches the book family in `src/create/create.css` (`--ink`, `--ink-soft`, `--accent`, `--serif`,
`--sans`). The values are shared by the whole site, not copied per page (see Shared design system).

## Shared design system

The tokens above apply to every page. They live in `src/shared/tokens.css` (only `:root` rules: light values, the dark
values under `@media (prefers-color-scheme: dark)` and `[data-theme="dark"]`, and `color-scheme`), and the admin,
wizard, sign-in, signed-out, library and reader styles import it; none keeps its own copy of a token value. A change to
a value goes into that file and the table above together. Values that only one page needs stay in that page's
stylesheet, with a contrast comment beside them.

The theme control (`src/shared/theme.ts`, styled by `src/shared/theme.css`) is described under Shell and is in the
header of every page.

## Shell

- The site header (`src/shared/site-header.ts`, the same as on `/` and `/create.html`) spans the full width above the
  rest: logo, the "Site" nav (Library, and Make a book once signed in), the theme control and the account menu (My
  family books, About you, Admin for admins, Sign out). The admin page shows no "Sign in" link in it.
- A persistent sidebar (from 48rem up) holds the `<h1>` and the "Admin" nav, its items in this order, each label as written:
  Overview, People, Orders, Books, Support, Waiting list, Settings. Support shows the unread count as a badge (`aria-label`
  "N unread", hidden when 0). The current item carries `aria-current="page"`.
- Below 48rem the sidebar becomes a bar under the header, and a menu button inside the header, before the logo
  (`aria-expanded`, `aria-controls` pointing at the nav), opens and closes the nav; choosing an item or pressing Escape
  closes it. The nav and the menu button are shown to admins only.
- A skip link ("Skip to main content") is the first focusable element and targets `<main id="main" tabindex="-1">`.
- Heading levels: the shell keeps one `<h1>` "Admin: family book preview" on every admin page (the end-to-end `open()`
  helper asserts it at level 1, `admin.create.spec.ts:248`). Each view title is an `<h2>` with `tabindex="-1"` (the
  router focuses it after a route change): People, Person, Support, Support thread, Settings, Admins, Books, and the
  new Overview, Orders, Order; also Waiting list. Sections inside a view use `h3`. The existing specs assert level 2 for Support and
  Support thread, so views must not promote their titles to `h1`.
- A theme toggle is required, here and on every page: a group "Theme" of three radio buttons "System", "Light" and
  "Dark" (`mountThemeToggle()`). It sets `[data-theme]` on `<html>` (removed for System), stores the choice in
  `localStorage` under `moedim-theme`, defaults to System and follows changes made in other tabs. Every page loads
  `<script src="/theme-init.js"></script>` in `<head>`, so the stored theme is applied before the first paint (a file,
  not an inline script: CSP `script-src 'self'`). Targets are at least 24 px, 44 px with a coarse pointer.
- No horizontal page scroll at any width; tables scroll inside their own wrapper. Below 30rem the People and Person
  tables (the people list, and the person's Books table) instead become stacked cards of "label: value" lines.

## Wizard step list and book panel

The family-book wizard (`/create.html`) keeps its ten steps, routes and API contract, and shows all of them at once.

- From 60rem up the step list is a sidebar beside the step. Below that it is a horizontally scrolling strip of all ten
  steps above the step, under a line "Step N of 10: name".
- Every step is in one of three states: done, current or not yet. The state is carried in words or an icon shape, never
  colour alone; the current step has `aria-current="step"`.
- A panel "Your book so far" summarizes the parts of the book made up to now.

## Routes

Hash routes; the router reads `location.hash` and handles `hashchange` (Back/Forward work). An optional query
part after `?` inside the hash (`#orders?state=failed`) is parsed into `ctx.query` (a `URLSearchParams`, empty when absent).

| Hash | View |
|------|------|
| empty, `#overview` | Overview (default) |
| `#people` | People list |
| `#people/<userId>` | Person detail |
| `#orders` | Orders list; `#orders?state=<progress\|failed\|finished\|deleted>` filters, absent = all |
| `#orders/<orderId>` | Order detail |
| `#books` | Books list |
| `#books/new` | Start a book (title, web name made from it, do you have the story, subtitle, ages) |
| `#books/<id>` | The book's engine steps (opens at the step it has reached) |
| `#books/<id>/<step>` | One step: `manuscript`, `approve`, `setup`, `pictures` or `publish` |
| `#books/<id>/manuscript/<part>` | A part of the Manuscript step: `describe`, `upload`, `outline` or `pages` (the project opens on the part that is next to do) |
| `#books/<id>/setup/<n>`, `#books/<id>/pictures/<n>` | Page `n` open in the Characters and scenes or Pictures step |
| `#books/<id>/edit` | Library listing of an entry |
| `#support` | Support inbox |
| `#support/<tid>` | Support thread (existing deep link, kept; used by notice emails) |
| `#waitlist` | Waiting list: visits and sign-ups, answers per question, CSV export and the rows; `?list=<id>` picks a list |
| `#settings` | Settings and Admins |

An unknown route shows a not-found view (one `h2` "Page not found") with a link to Overview. Ids in the hash are
`encodeURIComponent`-encoded.

## View contract

Every view module (`src/admin/views/<name>.ts`) exports:

```ts
export const view: ViewModule = { mount, unmount }; // unmount is optional

interface ViewModule {
  mount(ctx: ViewContext, params: string[]): void | Promise<void>;
  unmount?(): void; // clear timers, listeners
}
```

`params` are the path segments after the view name (for `#people/abc`, `["abc"]`). `ViewContext` fields:

- `root: HTMLElement` the content area to render into (the router empties it before `mount`)
- `me: AdminMe`
- `query: URLSearchParams` the hash part after `?` (`#orders?state=failed` gives `state=failed`); empty when absent
- `say(msg: string): void` announces a result in the polite live region
- `showError(err: unknown): void` shows an error box (`role="alert"`) with the API message
- `navigate(hash: string): void` sets the hash
- `setBadge(view: string, n: number): void` sets a nav badge (used for Support unread)

Modules do not touch the DOM at import time (pure helpers are unit-tested in Vitest's node environment).

## Components

Built in `src/admin/ui.ts`; views reuse them.

- Page header: serif `h2` view title (the shell owns the `h1`), optional lead text, optional action buttons.
- Status badge: text label in a pill; variants `neutral`, `info`, `success`, `warning`, `danger` (tokens above).
- Data table: `<table>` with a `<caption>` (visible or visually hidden), `th scope`, inside a scroll wrapper
  (`overflow-x: auto`, focusable region with an accessible name). Numbers right-aligned with `tabular-nums`.
- Empty state: short sentence and, where useful, one action. Loading state: text "Loading…" in a `role="status"` area.
- Error box: `role="alert"`, message from the API, plain wording.
- Success notice: a view's `say` messages (such as "Order deleted." and "Person deleted.") show above the view title
  (`--success-ink` on `--success-bg`, `role="status"` while filled, cleared on a view change).
- Stepper: an ordered list; the current step has `aria-current="step"`; each step shows its number and name.
- Checklist item: label, state text and optional fix command. States `ready`, `missing`, `unknown` each have a text
  word and an icon shape; never colour alone.
- Confirm-in-page (an inline pattern in the view, not a helper in `ui.ts`): a destructive action first swaps to a "Yes, …" / "Keep …" pair in place (no `window.confirm`).
- Destructive dialog (`confirmDelete()`): a modal dialog for Delete order and Delete person, with "Cancel" and
  "Delete". It can require typed text before "Delete" enables: the order id for a finished order, the person's email
  for a person. A failure shows inside the dialog; a 409 on an order delete reads "This book is being made. Try again
  when it finishes."

## Status badges

Orders (runState to label and variant):

| runState | Label | Variant |
|----------|-------|---------|
| `idle` | Not started | neutral |
| `running` | Running | info |
| `stopped` | Stopped | warning |
| `failed` | Failed | danger |
| `done` | Finished | success |
| deleted (`deleted: true`) | Deleted | neutral |

Order buckets (frozen contract for the Overview and Orders views): `deleted: true` is `deleted`; runState `failed`
is `failed`; `done` is `finished`; `idle`, `running` and `stopped` are `progress`. The Orders filter hash is
`#orders?state=<progress|failed|finished|deleted>`; absent means all.

Catalog status: `published` is "Published" (success), `draft` is "Draft" (warning), `hidden` is "Hidden" (neutral).

## Books: the engine steps

Built in `src/admin/views/books.ts` (list, library listing), `book-new.ts` (Start a book) and `book-project.ts` (the frame of the steps; `book-frame.ts`
adds the step number, the to-do line and Back / Next; one file per step or part: `book-manuscript.ts` with `book-outline.ts`
and `book-pages.ts`, `book-approve.ts`, `book-setup.ts`, `book-pictures.ts`, `book-publish.ts`). The rules and routes are in
[book-engine.md](book-engine.md); this section is only what the screens do.

- **List** (`#books`): books and drafts with their status and step; "New book" starts one. A published book without a
  project (an imported one) is opened as a project with "Start from the published version" (`from-published`).
- **Start a book** (`#books/new`): "What is the book called?" first; the web name (the book id) is made from the title
  and shown as "Web name: ..." with a Change button (a title with no usable letters opens the field with a reason);
  "Do you already have the story written?" as two radio cards (help me write it, preselected; I have a file); subtitle
  and ages are optional. "Start the book" creates the draft project (409 when the id exists) and opens
  `manuscript/describe` or `manuscript/upload`.
- **Books list**: "Library listing" (was Details) opens the catalog entry; a published book has a "Read the book" link
  (`/?book=<id>`, new tab). The listing has no "Book file URL"; the cover URL sits under "Advanced". With no draft, a
  line leads to New book.
- **Frame**: a step bar (Manuscript, Approve text, Characters and scenes, Pictures, Publish; a later step opens when the
  one before is done), the spend line (spent and cap), the estimate before a paid run, and a progress bar with the
  item being made while a run goes (the page polls only while it is visible). A stale save (409) tells the admin the
  book changed and offers a reload. Unsaved words ask before the admin leaves. Every step gets the same frame: "Step N
  of 5", a "What to do now" line, the step, and Back / Next at the bottom (a Next that is not open yet is disabled and
  says why in words). Between Back and Next, "Preview the book" (accessible name "Preview the book (opens in a new tab)")
  opens `/?preview=<id>`.
- **Manuscript**: three parts, one on screen at a time ("Part 1 of 3: Describe the book" or "Upload your file", with a
  plain link to switch; "Part 2 of 3: Check the outline"; "Part 3 of 3: Read and edit the pages"). Part 1 has "Start
  from an idea" buttons (Purim, Passover, Shavuot, Sukkot, My own idea) that fill empty fields only, and one button
  that saves the brief and writes the outline in the same click (no work starts when the save fails). Part 2 lists
  the items (open one to edit; Up, Down, Remove, Add) and "Write the pages" saves edits first. Part 3 lists the pages;
  one editor is open at a time, and going to another page saves typed words first and stays when that fails. When a run
  ends, the person is moved on to the next part only if nothing was typed and they are still on the part that ran it.
  Only one button on a screen is filled: the Save button while words are unsaved, else the footer's Next once the
  part's work is done, else the work still to do. The footer goes part by part (Back and Next of the parts). When nothing
  is left to write the page says "All pages are written." instead of a $0.00 button. Pages that have words are not
  rewritten by "Write the pages": "Write these pages again" is a separate confirmed choice that says what is replaced,
  that approvals are taken back (the text unlocks), and that pages beyond the outline stay. An upload over existing
  pages asks first. The open page is in the address (`manuscript/pages/<n>`), and the first part a book opens on
  (Describe or Upload) is remembered in this browser. A story page is any page with words except the cover. When some
  have no questions, Part 3 says "N pages have no questions for the reader yet." with a paid "Suggest questions"
  button. The open story page has "Suggest questions", or "Suggest again" when it has questions. Typed words must be
  saved first. Pages a run could not write questions for are listed under "N pages got no questions" (region "No
  questions"), each with its reason and the button to use on that page.
- **Approve text**: the pages as readers see them, approved one by one; changing words clears that page's approval only.
  A page without questions says "No questions for the reader" (not on the cover).
- **Characters and scenes**: a status line says what is done and what is next. After the proposal come three numbered
  parts, "1. Style", "2. Characters" (character sheets; approve each main one) and "3. Scenes", each starting with a line
  on what to do. The family profile ("Family books", for every book) sits before the scenes; the lampstand checkbox is in the Style part. Scenes use
  the page list (below), with states "No scene", "Scene saved" and "Changed". Moving to another page saves typed changes
  first; a failed save stays on the page.
- **Pictures**: the spending-limit and refused notices and the buttons that draw the missing pictures and coloring pages
  come first. Then the page list (below), with states "Missing", "New", "Accepted" and "Stale", beside one large picture
  with Accept, redo and "Use previous", and its coloring page under it (made once the picture is accepted). Refused items
  are listed as "could not be drawn".
- **Page list** (Characters and scenes, Pictures): a list of pages with their state beside one open page, with Previous
  and Next. Arrow, Home and End keys move focus in the list. When the content is narrow (42rem or less) the list becomes
  a picker, "Page to show". The open page is in the address (`setup/<n>`, `pictures/<n>`), and a polite live region
  names the page after a move. The open page's state shows above Previous and Next, and a page named in the address is
  scrolled into view when the step opens.
- **Publish**: what is still missing, each with a link to the step that fixes it; a preview (with a line that points to
  "Preview the book" for reading the whole book); first publish or a new
  version (patch or minor); the earlier versions with Restore; the personalizable tick. Publishing over a published
  book and Restore ask first.

## Accessibility

From the web-design-guidelines and ux searches; every view must meet them.

- Focus visible on every control (`:focus-visible` uses `--focus`); never remove outlines without a replacement.
- Touch targets at least 44 by 44 px on phones; 8 px or more between targets.
- A visible label on every input (`<label for>`); help and error text linked with `aria-describedby`.
- Results and errors go to live regions (`role="status"` polite, `role="alert"` for errors).
- Honour `prefers-reduced-motion: reduce` (no animation or smooth scroll).
- No colour-only meaning: statuses carry text; checklist states carry a word.
- Numbers in tables are right-aligned with `font-variant-numeric: tabular-nums`; dates in a consistent format.
- Headings in order (shell `h1`, view `h2`, sections `h3`); icon-only buttons have an accessible name; links are links, actions are buttons.
- Text contrast at least 4.5:1 in both modes; base text 16 px; no horizontal page scroll at 320 px.

## Kept names

Later tasks keep these accessible names so the existing end-to-end tests keep passing
(`tests/e2e/admin.create.spec.ts`, `tests/e2e/admin-catalog.create.spec.ts`).

- Headings: "Admin: family book preview" (the shell `h1` on every page; "Please sign in" is the heading of the signed-out page), "People",
  "Person", "Settings", "Admins", "Books" (exact), "Support" (with the unread count in its name, for
  example "Support, 1 unread") and "Support thread" are `h2` view titles (Person, Support and Support thread at level 2 as the specs assert). "Start a book" (the details form) and "Costs of <orderId>" (in the Person view) are `h3` sections, not view titles; thread titles and the person email are `h3` too.
- Regions and lists: "People and their spending", "Books of this person", "Cost log of <orderId>", "Support threads",
  "Messages and notes in this thread", list "Admins", table "Books in the catalog".
- Person view order: the person email, the Books table, then the Allowance, Sign-in email and Admin cards, then the "All
  people" table. The Books table's "Open in Orders" is a button (it goes to `#orders/<orderId>`).
- Support: from 80rem the inbox and the open thread sit side by side in two columns; below that they stack in one.
- Person list buttons "Open <email or name>" ("Open person with no email" when there is none); the person page keeps
  the heading "Person" (`h2`).
- Buttons: "Save cap", "Use the default", "Link email", "Make admin", "Remove admin", "Add admin", "Remove <email>",
  "Save settings", "Costs of <orderId>", "Add book", "Save changes", "Edit <id>", "Delete <id>",
  "Yes, delete <id>", "Keep <id>", "Back to the inbox", "Send reply", "Add note", "Assign", "Close this thread",
  "Reopen this thread", and the filters "Open", "Closed", "All".
- Labels: "Spending cap for this person ($)", "Link a sign-in email", "Add an admin by email",
  "Free allowance per person ($)", "Most one book may spend ($)", "Book id", "Title", "Subtitle", "Ages",
  "Sort order", "Status", "Families can make their own version of this book", "Reply to the customer",
  "Internal note", "Assigned to".
- Links: "Read", "PDF" (exact), "Read the book", "Go to the book maker", "Sign in".
- Messages (kept word for word): "This page is for the site's admins.", "No books yet.", "No calls logged for this
  book.", "No open threads.", "Saved <id>.", "Enter an amount above 0 and at most 500.", "Enter an email address.",
  "That address is already an admin.", "Write a reply first.", "Internal note — the customer does not see this",
  "N threads, N unread.", "N people · $X spent in total", "Source: saved" and "Source: deployment defaults · last
  update never", "Leave empty to use the default ($N.NN)", and every API error text shown in a `role="alert"` box.
- More messages kept word for word: "Signed in as an admin." (and the owner variant), "Cap set to $X.", "Now using the
  default cap.", "Settings saved.", "<email> is now an admin.", "<email> added.", "<email> removed."; run-state texts
  `done`, `idle`, `stopped (spend cap)`, `deleted`; People table column headers "Person", "Name", "Books", "Spent",
  "Last activity".
- The Books table inside the Person view keeps those run-state texts (`runLabel`). The status badge labels in the
  Status badges section are for the Orders view only and must not replace them.
- Inputs use `--input-border` so field outlines meet 3:1 (WCAG 1.4.11); `--border` stays for decoration.
