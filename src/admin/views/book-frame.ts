// The frame every step of a book project shares: "Step N of 5" above the heading, one sentence on what to do now under
// it, and Back / Next at the bottom. A Next that is not open yet is disabled and says why in words.
import { BOOK_STEPS, type BookStep } from "../../create/api-types";
import { canOpen, type ManuscriptPart, stepLabel } from "../book-checklist";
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
  go(step: BookStep): void;
}

/** Puts the step number and the to-do line round the step's own heading (its first `h3`), and Back / Next after it. */
export function frameStep(body: HTMLElement, o: FrameOptions): HTMLElement {
  const at = BOOK_STEPS.indexOf(o.step);
  const heading = body.querySelector("h3");
  heading?.before(h("p", { class: "books-stepno" }, `Step ${at + 1} of ${BOOK_STEPS.length}`));
  heading?.after(
    h("p", { class: "books-todo" }, [
      h("strong", {}, "What to do now: "),
      o.step === "manuscript" ? PART_TODO[o.part] : TODO[o.step],
    ]),
  );
  const prev = BOOK_STEPS[at - 1];
  const next = BOOK_STEPS[at + 1];
  const foot = h("nav", { class: "books-foot", "aria-label": "Back and next step" });
  if (prev) foot.append(button(`Back: ${stepLabel(prev)}`, () => o.go(prev)));
  if (next) {
    const open = canOpen(o.reached, next);
    const go = button(`Next: ${stepLabel(next)}`, () => o.go(next), { primary: open, disabled: !open });
    foot.append(go);
    if (!open) {
      const why = h("p", { class: "hint books-why", id: "books-next-why" }, WHY_LOCKED[next] ?? "");
      go.setAttribute("aria-describedby", why.id);
      foot.append(why);
    }
  }
  body.append(foot);
  return body;
}
