## Waiting list

Builds with the wizard (the dev site and `npm run dev`) ask visitors to join a waiting list for the 2027 personalized
books. The form is on the home page and on `/waitlist.html`: first an email address and "I am 18 or older", saved at
once, then nine questions that can be skipped. The page says how to leave the list (the `VITE_CONTACT_EMAIL` address
when the build has one, otherwise by asking the person who shared the page to tell us). The links `?v=` and `?list=` accept only listed values.

Admins see visits, sign-ups, conversion and the answers at `/admin.html#waitlist`, download them as CSV and delete
entries. Spec: [docs/family-book/waitlist.md](../family-book/waitlist.md). Routes, limits and stored data:
[docs/family-book/ux-api.md](../family-book/ux-api.md) (Waiting list).
