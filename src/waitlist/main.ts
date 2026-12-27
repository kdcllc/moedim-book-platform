// /waitlist.html: a header, the waiting-list form and one visit count per browser session.
import { el } from "../dom";
import { mountThemeToggle } from "../shared/theme";
import { mountWaitlist, sendVisit } from "./form";
import { waitlistParams } from "./params";

const app = document.getElementById("app") as HTMLElement;
const { list, variant } = waitlistParams(location.search);

const head = document.getElementById("wl-header") as HTMLElement;
const logo = el("img", "wl-logo");
logo.src = "/brand/logo.svg";
logo.alt = "moedim.dev books";
logo.width = 228;
logo.height = 64;
const books = el("a", "wl-link", "Read the books");
books.href = "/library.html";
head.append(logo, books, mountThemeToggle());

const host = el("div");
app.replaceChildren(host);
mountWaitlist(host, { list, variant, headingLevel: 1 });
sendVisit(list, variant);
