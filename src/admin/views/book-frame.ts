// The frame every step of a book project shares: "Step N of 5" above the heading, one sentence on what to do now under
// it, and Back / Next at the bottom. A Next that is not open yet is disabled and says why in words.
import { BOOK_PREVIEW_PARAM, BOOK_STEPS, type BookStep } from "../../create/api-types";
import { canOpen, type ManuscriptPart, partTitle, stepLabel } from "../book-checklist";
import { button, h } from "../ui";

const TODO: Record<BookStep, string> = {
  manuscript: "Write or upload the story, then read and fix every page.",
  approve: "Read each page as readers will see it, then approve it.",
  setup: "Choose how the pictures look, draw each character once, and say what each page shows.",
  pictures: "Accept the picture you like on each page, then make the coloring pages.",
  publish: "Check that nothing is missing, then publish the book.",
};

const PART_TODO: Record<ManuscriptPart, string> = {
  describe: "Tell us about the book. We write an outline, and then a draft of every page.",
  upload: "Choose your Word or LibreOffice file. We read the pages from it.",
  outline: "Read the outline. Each item becomes one page, so change, add or remove items first.",
  pages: "Read each page and fix any words. Then go on to approve the text.",
};

const WHY_LOCKED: Partial<Record<BookStep, string>> = {
  approve: "Approve text opens when the book has pages.",
  setup: "Characters and scenes open when every page is approved.",
  pictures: "Pictures open when every main character's sheet is approved.",
  publish: "Publish opens when every picture is accepted and every page has a coloring page.",
};

export interface FrameOptions {
  step: BookStep;
  /** The furthest step the book has reached. */
  reached: BookStep;
  part: ManuscriptPart;
  hasOutline: boolean;
  hasPages: boolean;
  go(step: BookStep): void;
  goPart(part: ManuscriptPart): void;
}

type Nav = { label: string; go(): void; open: boolean; why: string };

/** Back and Next of a Manuscript part: the footer goes part by part, and the last part goes on to Approve text. */
function partNav(o: FrameOptions): { back: Nav | null; next: Nav } {
  const to = (part: ManuscriptPart) => () => o.goPart(part);
  if (o.part === "outline")
    return {
      back: { label: `Back: ${partTitle("describe")}`, go: to("describe"), open: true, why: "" },
      next: { label: "Next: Read the pages", go: to("pages"), open: o.hasPages, why: "Write the pages first." },
    };
  if (o.part === "pages") {
    const prev: ManuscriptPart = o.hasOutline ? "outline" : "upload";
    return {
      back: { label: `Back: ${partTitle(prev)}`, go: to(prev), open: true, why: "" },
      next: {
        label: `Next: ${stepLabel("approve")}`,
        go: () => o.go("approve"),
        open: canOpen(o.reached, "approve"),
        why: WHY_LOCKED.approve ?? "",
      },
    };
  }
  if (o.part === "upload")
    return {
      back: null,
      next: {
        label: "Next: Read the pages",
        go: to("pages"),
        open: o.hasPages,
        why: "The pages open once the file is read.",
      },
    };
  return {
    back: null,
    next: {
      label: "Next: Check the outline",
      go: to("outline"),
      open: o.hasOutline,
      why: "The outline opens once it is written.",
    },
  };
}

/**
 * Puts the step number and the to-do line round the step's own heading (its first `h3`), and Back / Next after it.
 * In the Manuscript step the parts have the heading, so the step is one small line, "Step 1 of 5: Manuscript".
 */
export function frameStep(body: HTMLElement, o: FrameOptions): HTMLElement {
  const at = BOOK_STEPS.indexOf(o.step);
  const heading = body.querySelector("h3");
  const stepNo = `Step ${at + 1} of ${BOOK_STEPS.length}`;
  if (o.step === "manuscript" && heading) {
    heading.textContent = `${stepNo}: ${stepLabel("manuscript")}`;
    heading.className = "books-stepline";
  } else heading?.before(h("p", { class: "books-stepno" }, stepNo));
  heading?.after(
    h("p", { class: "books-todo" }, [
      h("strong", {}, "What to do now: "),
      o.step === "manuscript" ? PART_TODO[o.part] : TODO[o.step],
    ]),
  );
  const prev = BOOK_STEPS[at - 1];
  const next = BOOK_STEPS[at + 1];
  let back: Nav | null = null;
  let forward: Nav | null = null;
  if (o.step === "manuscript") ({ back, next: forward } = partNav(o));
  else {
    if (prev) back = { label: `Back: ${stepLabel(prev)}`, go: () => o.go(prev), open: true, why: "" };
    if (next)
      forward = {
        label: `Next: ${stepLabel(next)}`,
        go: () => o.go(next),
        open: canOpen(o.reached, next),
        why: WHY_LOCKED[next] ?? "",
      };
  }
  const foot = h("nav", { class: "books-foot", "aria-label": "Back and next" });
  if (back) foot.append(button(back.label, back.go));
  foot.append(previewLink());
  if (forward) {
    const go = button(forward.label, forward.go, { disabled: !forward.open });
    go.dataset.next = "";
    foot.append(go);
    if (!forward.open) {
      const why = h("p", { class: "hint books-why", id: "books-next-why" }, forward.why);
      go.setAttribute("aria-describedby", why.id);
      foot.append(why);
    }
  }
  body.append(foot);
  return body;
}

/** The draft in the real reader, in a new tab. The book's id is in the address: `#books/<id>/…`, already encoded. */
function previewLink(): HTMLElement {
  const id = location.hash.split(/[/?]/)[1] ?? "";
  return h(
    "a",
    {
      class: "btn",
      href: `/?${BOOK_PREVIEW_PARAM}=${id}`,
      target: "_blank",
      rel: "noopener",
      "aria-label": "Preview the book (opens in a new tab)",
    },
    "Preview the book",
  );
}

type Draft = HTMLInputElement | HTMLTextAreaElement;

/**
 * Keeps one filled (primary) button on the screen. The buttons the steps make as primary are outlined except one: the
 * Save button while words are unsaved, else the footer's Next once it is open (the step's own work is done), else the
 * first button of the work still to do.
 */
export function syncPrimary(from: HTMLElement): void {
  const body = from.closest<HTMLElement>(".books-step") ?? from;
  const own = Array.from(body.querySelectorAll<HTMLButtonElement>(".btn:not([data-next])")).filter(
    (b) => b.classList.contains("primary") || b.dataset.wasPrimary !== undefined,
  );
  for (const b of own) {
    b.dataset.wasPrimary = "";
    b.classList.remove("primary");
  }
  const next = body.querySelector<HTMLButtonElement>("[data-next]");
  next?.classList.remove("primary");
  // A question being asked (a confirm box) takes the filled button: its safe answer.
  const asking = body.querySelector<HTMLElement>(".books-warn[role=group]:not([hidden])");
  if (asking) {
    asking.querySelector<HTMLElement>("[data-default]")?.classList.add("primary");
    return;
  }
  const unsaved = Array.from(body.querySelectorAll<Draft>("[data-draft]")).some((c) => c.value !== c.defaultValue);
  const shown = (b: HTMLButtonElement): boolean => !b.disabled && b.getClientRects().length > 0;
  const ready = own.filter(shown);
  // A Save button is filled only while words are unsaved, even when it was never made as a primary one.
  const saves = Array.from(body.querySelectorAll<HTMLButtonElement>(".btn:not([data-next])")).filter(
    (b) => /^Save/.test(b.textContent ?? "") && shown(b),
  );
  const winner =
    (unsaved ? (saves[0] ?? ready.find((b) => /^Write|^Redraft/.test(b.textContent ?? ""))) : undefined) ??
    (next && !next.disabled && !unsaved ? next : undefined) ??
    ready[0] ??
    (next && !next.disabled ? next : undefined);
  winner?.classList.add("primary");
}
