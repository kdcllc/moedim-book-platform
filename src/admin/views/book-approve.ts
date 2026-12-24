// The Approve text step: the pages as readers see them, approved one by one. Contract: docs/family-book/book-engine.md.
import { adminApi } from "../api";
import { approvalLine, EDIT_APPROVED_NOTE, type ProjectSession, pageLabels, pagesLeft } from "../book-checklist";
import { badge, button, h } from "../ui";
import { showPage } from "./book-pages";

export function renderApprove(s: ProjectSession): HTMLElement {
  const v = s.view;
  const left = pagesLeft(v.pages);
  const labels = pageLabels(v.pages);
  const everyone = (approved: boolean): HTMLButtonElement[] =>
    Array.from(document.querySelectorAll<HTMLButtonElement>(approved ? "[data-approve]" : "[data-unapprove]"));

  const approveAll = button(
    left === 1 ? "Approve the last page" : `Approve all ${left} remaining pages`,
    () => {
      void (async () => {
        approveAll.disabled = true;
        for (const p of v.pages.filter((x) => !x.approved)) {
          const label = labels.get(p.number) ?? `Page ${p.number}`;
          // Read the page again each time: every save returns the whole project.
          const now = s.view.pages.find((x) => x.number === p.number);
          if (!now || now.approved) continue;
          const ok = await s.save(
            { working: `Approving ${label}…`, done: `Approved ${label}.`, buttons: everyone(true) },
            (e) =>
              adminApi.putPageApproval(v.id, p.number, {
                approved: true,
                textHash: now.textHash,
                expectedUpdatedAt: e,
              }),
          );
          if (!ok) return;
        }
        s.say(approvalLine(pagesLeft(s.view.pages), s.view.pages.length));
      })();
    },
    { primary: true, disabled: left === 0 },
  );

  const previews = v.pages.map((p) => {
    const label = labels.get(p.number) ?? `Page ${p.number}`;
    const toggle = p.approved
      ? button(
          "Take back approval",
          () =>
            void s.save(
              {
                working: `Taking back approval of ${label}…`,
                done: `${label} needs approving again.`,
                buttons: [toggle],
              },
              (e) =>
                adminApi.putPageApproval(v.id, p.number, {
                  approved: false,
                  textHash: p.textHash,
                  expectedUpdatedAt: e,
                }),
            ),
          { ariaLabel: `Take back approval of ${label}` },
        )
      : button(
          "Approve",
          () =>
            void s.save({ working: `Approving ${label}…`, done: `Approved ${label}.`, buttons: [toggle] }, (e) =>
              adminApi.putPageApproval(v.id, p.number, { approved: true, textHash: p.textHash, expectedUpdatedAt: e }),
            ),
          { primary: true, ariaLabel: `Approve ${label}` },
        );
    toggle.dataset.key = `approve-${p.number}`;
    toggle.setAttribute(p.approved ? "data-unapprove" : "data-approve", "");
    return h("li", { class: "books-preview" }, [
      h("div", { class: "books-preview-head" }, [
        h("h4", {}, p.title ? `${label}: ${p.title}` : label),
        p.approved ? badge("Approved", "success") : badge("Not approved", "warning"),
      ]),
      ...p.text.map((t) => h("p", { class: "books-words" }, t)),
      p.references.length ? h("p", { class: "hint" }, `Passages: ${p.references.join(", ")}`) : false,
      p.questions?.length
        ? h("div", {}, [
            h("p", { class: "hint" }, "Questions"),
            h(
              "ul",
              {},
              p.questions.map((q) => h("li", {}, q)),
            ),
          ])
        : p.number !== 0 && h("p", { class: "hint" }, "No questions for the reader"),
      h("div", { class: "books-actions" }, [
        toggle,
        h(
          "a",
          {
            class: "adm-link",
            href: `#books/${encodeURIComponent(v.id)}/manuscript/pages`,
            onclick: () => showPage(v.id, p.number),
          },
          `Edit the words of ${label}`,
        ),
      ]),
    ]);
  });

  return h("section", {}, [
    h("h3", {}, "Approve text"),
    h("p", { class: "hint" }, EDIT_APPROVED_NOTE),
    h("p", { class: "books-count", role: "status" }, approvalLine(left, v.pages.length)),
    left > 0 ? h("div", { class: "books-actions" }, [approveAll]) : false,
    h("ol", { class: "books-cards", "aria-label": "Pages to approve" }, previews),
  ]);
}
