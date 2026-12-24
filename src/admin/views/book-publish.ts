// The Publish step: what is still missing (each item with a link to where it is fixed), a preview of the book, first
// publish or a new version, the earlier versions with Restore, and whether families may personalize the book.
// Publishing over a published book and Restore ask first. Writes go through the project frame's save queue.
import type { BookPageView, BookProjectView, CatalogEntryView } from "../../create/api-types";
import { AdminApiError, adminApi } from "../api";
import { type ProjectSession, pageLabels, sentence } from "../book-checklist";
import { badge, button, field, h, when } from "../ui";
import { pic } from "./book-pictures";

type FixStep = "manuscript" | "approve" | "setup" | "pictures";

/** Where a publish problem ("page 3: no picture") is fixed. */
export function problemTarget(problem: string): FixStep {
  if (/no pages/.test(problem)) return "manuscript";
  if (/words are not approved/.test(problem)) return "approve";
  if (/scene/.test(problem)) return "setup";
  return "pictures";
}

/** "page 3: no picture" becomes "Page 3: no picture" with the cover named, using the book's own page labels. */
export function problemWords(problem: string, labels: Map<number, string>): string {
  return sentence(
    problem.replace(/^page (\d+)/, (_m, n: string) => labels.get(Number(n))?.toLowerCase() ?? `page ${n}`),
  ).replace(/^cover/, "Cover");
}

/** The version a publish would write: 1.0.0 the first time, then the next patch or minor. */
export function nextVersion(current: string | null, bump: "patch" | "minor"): string {
  const m = current ? /^(\d+)\.(\d+)\.(\d+)$/.exec(current) : null;
  if (!m) return "1.0.0";
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return bump === "minor" ? `${a}.${b + 1}.0` : `${a}.${b}.${c + 1}`;
}

/** Which confirm is open (it stays open across redraws): "publish", "restore:<version>" or none. */
let asking: string | null = null;
let chosen: "patch" | "minor" = "patch";

let seenBook = "";

export function renderPublish(s: ProjectSession): HTMLElement {
  const v = s.view;
  if (v.id !== seenBook) {
    seenBook = v.id;
    asking = null;
    chosen = "patch";
  }
  const labels = pageLabels(v.pages);
  const live = v.published?.version ?? null;
  const status = h("div", { class: "books-check-box", "aria-label": "What is missing" });
  const checking = h("p", { class: "hint" }, "Checking the book…");
  status.append(checking);
  const publishBox = h("div", { class: "books-actions" });
  const personal = h("div", { class: "books-block" });
  let okToPublish = false;

  const drawPublish = (): void => {
    const bumpSel = h("select", {}, [
      h("option", { value: "patch" }, `Small change (${nextVersion(live, "patch")})`),
      h("option", { value: "minor" }, `Bigger step (${nextVersion(live, "minor")})`),
    ]);
    bumpSel.value = chosen;
    bumpSel.addEventListener("change", () => {
      chosen = bumpSel.value === "minor" ? "minor" : "patch";
      drawPublish();
    });
    const version = nextVersion(live, chosen);
    const go = button(
      live ? `Publish version ${version}` : `Publish version ${version} (first publish)`,
      () => {
        if (live && asking !== "publish") {
          asking = "publish";
          drawPublish();
          (publishBox.querySelector("[data-key=publish-yes]") as HTMLElement | null)?.focus();
          return;
        }
        asking = null;
        void s.save(
          { working: "Publishing…", done: "Published. Readers get the new version now.", buttons: [go] },
          async (e) => {
            await adminApi.publish(v.id, { bump: chosen, expectedUpdatedAt: e });
            return adminApi.project(v.id);
          },
        );
      },
      { primary: true, disabled: !okToPublish },
    );
    go.dataset.key = "publish-go";
    if (live && asking === "publish") {
      go.dataset.key = "publish-yes";
      go.textContent = `Yes, publish version ${version}`;
      go.setAttribute("aria-label", `Yes, publish version ${version}`);
      publishBox.replaceChildren(
        h("span", {}, `Version ${live} is live. Publish version ${version} over it?`),
        go,
        button(
          "Not now",
          () => {
            asking = null;
            drawPublish();
          },
          { ariaLabel: "Do not publish now" },
        ),
      );
      return;
    }
    publishBox.replaceChildren(
      ...(live ? [field("Size of the change", bumpSel).root] : []),
      go,
      ...(okToPublish ? [] : [h("span", { class: "hint" }, "Publishing opens when nothing is missing.")]),
    );
  };

  void Promise.all([adminApi.check(v.id), adminApi.listCatalog().catch(() => null)]).then(
    ([check, catalog]) => {
      if (!status.isConnected) return;
      okToPublish = check.ok;
      if (check.ok)
        status.replaceChildren(
          h("p", { class: "adm-msg", role: "status" }, "Nothing is missing. The book can be published."),
        );
      else
        status.replaceChildren(
          h("p", {}, `${check.problems.length} ${check.problems.length === 1 ? "thing is" : "things are"} missing:`),
          h(
            "ul",
            { class: "books-problems", "aria-label": "Missing" },
            check.problems.map((p) => {
              const step = problemTarget(p);
              return h("li", {}, [
                `${problemWords(p, labels)} `,
                h(
                  "a",
                  { class: "adm-link", href: `#books/${encodeURIComponent(v.id)}/${step}` },
                  `Fix it (${STEP_WORDS[step]})`,
                ),
              ]);
            }),
          ),
        );
      drawPublish();
      drawPersonal(catalog?.books.find((b) => b.id === v.id) ?? null, catalog === null);
    },
    (e) => {
      if (!status.isConnected) return;
      status.replaceChildren(
        h(
          "p",
          { class: "adm-msg bad", role: "alert" },
          `The book could not be checked. ${sentence(e instanceof Error ? e.message : "")}`,
        ),
      );
    },
  );

  function drawPersonal(entry: CatalogEntryView | null, failed: boolean): void {
    if (!entry) {
      personal.replaceChildren(
        h("h4", {}, "Families"),
        h(
          "p",
          { class: "hint" },
          failed
            ? "Whether families may personalize the book could not be loaded."
            : "You can choose whether families may personalize this book after its first publish.",
        ),
      );
      return;
    }
    const box = h("input", { type: "checkbox", class: "books-tickbox" });
    box.checked = entry.personalizable;
    // The reason the API gave when it refused the tick, shown next to it until the next try.
    const refusal = h("p", { class: "adm-msg bad", role: "alert", "data-key": "families-refused" });
    refusal.hidden = true;
    box.addEventListener("change", () => {
      const on = box.checked;
      box.disabled = true;
      refusal.hidden = true;
      void s
        .save(
          {
            working: "Saving…",
            done: on ? "Families may personalize this book." : "Families may not personalize this book.",
            buttons: [],
          },
          async () => {
            const latest = (await adminApi.listCatalog()).books.find((b) => b.id === v.id) ?? entry;
            const { id: _id, updatedAt, ...rest } = latest;
            try {
              await adminApi.putCatalog(v.id, { ...rest, personalizable: on, expectedUpdatedAt: updatedAt });
            } catch (e) {
              if (on && e instanceof AdminApiError && e.status === 400) {
                refusal.textContent = `Families cannot order this book yet. ${sentence(e.message)}`;
                refusal.hidden = false;
              }
              throw e;
            }
            return adminApi.project(v.id);
          },
        )
        .then((ok) => {
          if (!ok) {
            box.checked = entry.personalizable;
            box.disabled = false;
          }
        });
    });
    personal.replaceChildren(
      h("h4", {}, "Families"),
      h("label", { class: "books-tick" }, [box, " Families may order a personalized version of this book"]),
      refusal,
    );
  }
  drawPublish();

  return h("section", {}, [
    h("h3", {}, "Publish"),
    h(
      "p",
      { class: "hint" },
      live
        ? `Version ${live} is live. A new version replaces it for readers at once; the earlier versions stay and can be restored.`
        : "The book is not published yet. When nothing is missing, publish it to version 1.0.0.",
    ),
    status,
    h("p", { class: "hint" }, "To read the whole book as readers will, use Preview the book."),
    previewBlock(v),
    h("div", { class: "books-block" }, [h("h4", {}, live ? "Publish a new version" : "Publish"), publishBox]),
    personal,
    versionsBlock(s),
  ]);
}

const STEP_WORDS: Record<FixStep, string> = {
  manuscript: "Manuscript",
  approve: "Approve text",
  setup: "Characters and scenes",
  pictures: "Pictures",
};

function previewBlock(v: BookProjectView): HTMLElement {
  const labels = pageLabels(v.pages);
  const item = (p: BookPageView) =>
    h("li", { class: "books-card" }, [
      h(
        "h5",
        {},
        p.title
          ? `${labels.get(p.number) ?? `Page ${p.number}`}: ${p.title}`
          : (labels.get(p.number) ?? `Page ${p.number}`),
      ),
      p.image ? pic(p.image.url, p.scene?.alt || `Picture for ${p.title}`) : false,
      ...p.text.map((t) => h("p", { class: "books-words" }, t)),
    ]);
  return h("details", { class: "books-block books-details" }, [
    h("summary", {}, "Preview of the book"),
    h("ol", { class: "books-cards", "aria-label": "Preview" }, v.pages.map(item)),
  ]);
}

function versionsBlock(s: ProjectSession): HTMLElement {
  const v = s.view;
  const live = v.published?.version ?? null;
  const list = [...v.versions].reverse();
  if (list.length === 0)
    return h("section", { class: "books-block" }, [
      h("h4", {}, "Versions"),
      h("p", { class: "hint" }, "There are no earlier versions yet."),
    ]);
  const rows = list.map((x) => {
    const isLive = x.version === live;
    const box = h("span", { class: "books-actions" });
    const draw = (): void => {
      if (asking === `restore:${x.version}`) {
        const yes = button(
          "Yes, restore",
          () => {
            asking = null;
            void s.save(
              {
                working: `Restoring version ${x.version}…`,
                done: `Restored version ${x.version}. Readers get it now.`,
                buttons: [yes],
              },
              async (e) => {
                await adminApi.restore(v.id, { version: x.version, expectedUpdatedAt: e });
                return adminApi.project(v.id);
              },
            );
          },
          { primary: true, ariaLabel: `Yes, restore version ${x.version}` },
        );
        yes.dataset.key = `restore-yes-${x.version}`;
        box.replaceChildren(
          h("span", {}, `Make version ${x.version} the live one?`),
          yes,
          button(
            "Keep the current one",
            () => {
              asking = null;
              draw();
            },
            { ariaLabel: `Keep version ${live ?? ""} live` },
          ),
        );
        return;
      }
      const ask = button(
        "Restore",
        () => {
          asking = `restore:${x.version}`;
          draw();
          (box.querySelector("button") as HTMLElement | null)?.focus();
        },
        { ariaLabel: `Restore version ${x.version}`, disabled: isLive },
      );
      ask.dataset.key = `restore-${x.version}`;
      box.replaceChildren(ask);
    };
    draw();
    return h("li", { class: "books-card" }, [
      h("strong", {}, `Version ${x.version}`),
      " ",
      isLive ? badge("Live", "success") : false,
      h("span", { class: "hint" }, ` ${when(x.at)}`),
      box,
    ]);
  });
  return h("section", { class: "books-block" }, [
    h("h4", {}, "Versions"),
    h("ul", { class: "books-cards", "aria-label": "Versions" }, rows),
  ]);
}
