## Reading the book

- **Turning pages:** swipe, or use the arrow keys (also PageUp/PageDown; Home and End jump to the first
  and last page). The previous and next page buttons at the sides show everywhere; on touch screens they are
  smaller and see-through, for readers who do not swipe. The **Contents** button (three lines, top left) opens
  the contents drawer. Screen readers hear "Page 3 of 20: title" on each page turn. In an order book with a
  dedication, the dedication shows "Dedication" (it has no number), and the story pages keep their numbers, which match the PDF.
- **Pictures:** each page shows its whole picture, never cropped, scaled to fit the screen. Where the picture does
  not fill its frame, a soft blurred copy of it fills the space around it. On a phone the picture leaves room for
  the page title to show below it; scroll down to read. On a wide screen the book opens: the picture is on the
  left page and the words on the right. If a picture cannot load, no broken picture shows.
- **Color:** on every page that has a coloring page (all but the cover), the **Color** button in the bottom bar opens it with
  **Download**, **Print** and **Close** buttons. After printing, the sheet closes and focus goes back to
  **Color**. Turning the page also closes it. If the picture can't be loaded (offline and not saved),
  the sheet says so and turns off Download and Print. On a phone held sideways the picture is smaller,
  so the buttons stay in view.
- **Read aloud:** the speaker button reads the page; the settings button next to it opens "Read aloud"
  with the voice list and "Hear this voice". Voices "On this device" come first. "Online voices (need
  internet)" are marked "(needs internet)", and online voices send the page text to your browser's speech
  service.
- **Online voice not available:** the device voice reads instead and a short note says "Online voice not
  available, using device voice" (not over an open coloring sheet). While an online voice reads, the app
  pauses and resumes it every 10 seconds, because Chrome stops online voices after about 15 seconds
  otherwise. The speaker button always stops the reading, even when a voice has stalled.
- **Speed:** Slow, Normal or Fast. The voice and speed are remembered on the device.
- **Offline:** "Save the whole book for offline reading" is at the bottom of the contents drawer (not for order or share books).
- **Other books:** `/?book=<id>` opens a book from the catalog; an unknown id shows a not-found page. Each
  book remembers its own page. On the dev site (`VITE_CREATE=1` build) and in `npm run dev` the contents drawer
  has a link to the library, `/library.html`: the published books, no sign-in. In those builds `/` is the home page
  (the waiting list, then "Read a book now" with the published books; a signed-in person also gets "Make a book") unless
  the address names a book, order, share or preview, or a page (`#p=`); the library's "Home" link goes there. The home
  page's main book, the wizard's default book and, in builds without the wizard, the book at `/` are the first published
  one by catalog `sortOrder` (Hanukkah if the catalog cannot be read). Admins make books and edit catalog
  entries in the Books view of `/admin.html` (see "[Make a book in the admin page](admin-books.md)"). The catalog starts empty: there is no seed; an
  existing book is moved in with `npm run book:import`.
- **Search engines:** every published catalog book has its own page at `/books/<id>` (text, cover, Open Graph tags, JSON-LD) and `/sitemap.xml` lists the library and every book; both come from the API, so publishing needs no deploy. `/robots.txt` keeps private paths out (the deploy adds the Sitemap line from the `SITE_URL` variable). Family and shared books (`?order=`, `?share=`) are marked `noindex`. Owner step (optional): add `<site>/sitemap.xml` in Google Search Console and Bing Webmaster Tools. Contract: `docs/family-book/ux-api.md`, "Site pages".
- **Theme:** the reader, library, wizard, sign-in, signed-out and admin pages each have a **Theme** control: System
  (the default), Light or Dark. The choice is remembered on the device.
- **Keyboard:** the first Tab stop is a "Skip to the story" link.
- **Version and publisher:** the cover says "Published by moedim.dev"; the foot of the contents drawer
  shows the version ("Version 1.2.0 · Published by moedim.dev"). When a new version is published, a
  note offers to reload the book.
