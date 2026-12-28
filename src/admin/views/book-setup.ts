// The Characters and scenes step: the picture style, the characters with their drawn sheets (draw, approve, redo with a
// note, go back to the previous sheet) and the scene of each page. Typed words carry `data-draft`; every payload is
// built from the page when it is SENT, not when the step was drawn.
import {
  BOOK_ALT_MAX,
  BOOK_BRIEF_FIELD_MAX,
  BOOK_CAST_DESCRIPTION_MAX,
  BOOK_FAMILY_CLOTHING_MAX,
  BOOK_FAMILY_MOUSE_LOOK_MAX,
  BOOK_FAMILY_MOUSE_NAME_MAX,
  BOOK_FAMILY_NOTE_MAX,
  BOOK_FAMILY_NOTES_MAX,
  BOOK_FAMILY_SETTING_MAX,
  BOOK_PROMPT_MAX,
  BOOK_RULE_MAX,
  BOOK_RULES_MAX,
  type BookCastMemberView,
  type BookFamilyProfile,
  type BookPageView,
  type BookSetupInput,
} from "../../create/api-types";
import { adminApi } from "../api";
import { type ProjectSession, pageLabels, toLines } from "../book-checklist";
import { badge, button, field, h } from "../ui";
import { syncPrimary } from "./book-frame";
import { pageList, type SceneState, sceneState } from "./book-page-list";
import { capNotice, forgetOtherBook, pic, redoControl, redoForm, refusedNotice } from "./book-pictures";

type Draft = HTMLInputElement | HTMLTextAreaElement;

const draftOf = <T extends Draft>(el: T, key: string): T => {
  el.dataset.draft = key;
  return el;
};
const typedValue = (key: string): string | null =>
  document.querySelector<Draft>(`[data-draft="${CSS.escape(key)}"]`)?.value ?? null;

function checkbox(label: string, checked: boolean, mark: string, onChange: () => void): HTMLElement {
  const box = h("input", { type: "checkbox", class: "books-tickbox" });
  box.checked = checked;
  // What the server says; a tick that differs from it was changed here and is carried through a redraw.
  box.defaultChecked = checked;
  box.dataset.mark = mark;
  box.addEventListener("change", onChange);
  return h("label", { class: "books-tick" }, [box, ` ${label}`]);
}
const marked = (mark: string): boolean | null =>
  document.querySelector<HTMLInputElement>(`[data-mark="${CSS.escape(mark)}"]`)?.checked ?? null;

const block = (title: string, children: Array<HTMLElement | false>): HTMLElement =>
  h("section", { class: "books-block" }, [h("h4", {}, title), ...children]);

const SCENE_STATES: Record<SceneState, { text: string; variant: "warning" | "success" | "info" }> = {
  none: { text: "No scene", variant: "warning" },
  saved: { text: "Scene saved", variant: "success" },
  changed: { text: "Changed", variant: "info" },
};

/** What is done on this step and what to do next. */
function statusLine(v: ProjectSession["view"]): string {
  if (!v.style) return "Nothing is proposed yet. Next: ask for a proposal.";
  const approved = v.cast.filter((c) => c.sheetApproved).length;
  const done = `${approved} of ${v.cast.length} character sheets approved.`;
  if (v.cast.some((c) => !c.sheetUrl)) return `${done} Next: draw the missing sheets.`;
  if (approved < v.cast.length) return `${done} Next: approve the rest, then check the scenes.`;
  const none = v.pages.filter((p) => !p.scene).length;
  if (none) return `${done} Next: describe the scene of ${none === 1 ? "1 page" : `${none} pages`}.`;
  return `${done} Next: check the scenes, then go on to Pictures.`;
}

/** Where the open scene says that a save on the way to another page failed. */
let sceneFailed: (text: string) => void = () => undefined;
/** Saves the open scene; set by the card that is drawn. */
let saveOpenScene: () => Promise<boolean> = () => Promise.resolve(true);

export function renderSetup(s: ProjectSession): HTMLElement {
  const v = s.view;
  forgetOtherBook(v.id);
  const labels = pageLabels(v.pages);
  const style = v.style;
  const hasStyle = !!style;

  const propose = hasStyle
    ? redoControl("setup-again", "Propose again", "Propose the style, characters and scenes again", (close) =>
        h("div", { class: "books-redo-form" }, [
          h("p", { class: "hint" }, "This replaces the style, the characters and the scenes now in the book."),
          s.spend({
            label: "Propose again",
            stage: "setup",
            scope: { redo: true },
            key: "spend-setup-again",
            started: close,
            request: () => {
              if (s.isDirty("style:") || s.isDirty("cast:") || s.isDirty("scene:"))
                throw new Error("save the words you typed first; a new proposal replaces them");
              return { stage: "setup", redo: true };
            },
          }),
        ]),
      )
    : s.spend({
        label: "Propose the style, characters and scenes",
        stage: "setup",
        key: "spend-setup",
        request: () => ({ stage: "setup" }),
      });

  // --- style and characters: saved together, built from the typed words at send time ---
  const setupInput = (e: string): BookSetupInput => {
    const cur = s.view;
    if (!cur.style) throw new Error("the style is not in the book yet");
    return {
      style: {
        imageStyle: (typedValue("style:image") ?? cur.style.imageStyle).trim(),
        coloringStyle: (typedValue("style:coloring") ?? cur.style.coloringStyle).trim(),
        promptRules: toLines(typedValue("style:rules") ?? cur.style.promptRules.join("\n")),
      },
      cast: cur.cast.map((c) => ({
        id: c.id,
        description: (typedValue(`cast:${c.id}:desc`) ?? c.description).trim(),
        main: marked(`main:${c.id}`) ?? c.main,
      })),
      glossary: cur.glossary,
      checks: { lampstand: marked("checks:lampstand") ?? cur.checks.lampstand },
      expectedUpdatedAt: e,
    };
  };
  // --- the family facts: saved with their own button, sent as `family` (null clears them) ---
  const fam = v.family;
  const famKey = (part: string): string => `family:${part}`;
  const famFields = {
    setting: field(
      "Where and when the story happens",
      draftOf(
        h("textarea", { rows: "2", maxlength: String(BOOK_FAMILY_SETTING_MAX) }, fam?.setting ?? ""),
        famKey("setting"),
      ),
      "For example: the royal city of Shushan in ancient Persia, about 475 BC.",
    ),
    clothing: field(
      "What an ordinary Jewish family of that time and place wears",
      draftOf(
        h("textarea", { rows: "2", maxlength: String(BOOK_FAMILY_CLOTHING_MAX) }, fam?.clothing ?? ""),
        famKey("clothing"),
      ),
    ),
    notes: field(
      "Facts of that time that a picture must respect",
      draftOf(
        h(
          "textarea",
          { rows: "3", maxlength: String(BOOK_FAMILY_NOTES_MAX * (BOOK_FAMILY_NOTE_MAX + 1)) },
          (fam?.notes ?? []).join("\n"),
        ),
        famKey("notes"),
      ),
      `One fact on each line, up to ${BOOK_FAMILY_NOTES_MAX}. For example how soldiers dress.`,
    ),
    mouseName: field(
      "Name of the hidden mouse",
      draftOf(
        h("input", { type: "text", maxlength: String(BOOK_FAMILY_MOUSE_NAME_MAX), value: fam?.mouse.name ?? "" }),
        famKey("mouse-name"),
      ),
      "For example: Persian mouse.",
    ),
    mouseLook: field(
      "How the hidden mouse looks",
      draftOf(
        h("textarea", { rows: "2", maxlength: String(BOOK_FAMILY_MOUSE_LOOK_MAX) }, fam?.mouse.look ?? ""),
        famKey("mouse-look"),
      ),
    ),
  };
  /** The profile as typed now: null when every field is empty (clears it), or a problem to show. */
  const typedFamily = (): BookFamilyProfile | null | string => {
    const t = (part: string, was: string): string => (typedValue(famKey(part)) ?? was).trim();
    const profile: BookFamilyProfile = {
      setting: t("setting", fam?.setting ?? ""),
      clothing: t("clothing", fam?.clothing ?? ""),
      heroes: s.view.cast.filter((c) => marked(`hero:${c.id}`) ?? fam?.heroes.includes(c.id)).map((c) => c.id),
      notes: toLines(typedValue(famKey("notes")) ?? (fam?.notes ?? []).join("\n")),
      mouse: { name: t("mouse-name", fam?.mouse.name ?? ""), look: t("mouse-look", fam?.mouse.look ?? "") },
    };
    const empty =
      !profile.setting && !profile.clothing && !profile.notes.length && !profile.mouse.name && !profile.mouse.look;
    if (empty && profile.heroes.length === 0) return null;
    if (!profile.setting) return "Say where and when the story happens.";
    if (!profile.clothing) return "Say what an ordinary family of that time wears.";
    if (!profile.mouse.name || !profile.mouse.look) return "Give the hidden mouse a name and a look.";
    if (profile.notes.length > BOOK_FAMILY_NOTES_MAX)
      return `There are ${profile.notes.length} facts. The most is ${BOOK_FAMILY_NOTES_MAX}.`;
    const long = profile.notes.findIndex((n) => n.length > BOOK_FAMILY_NOTE_MAX);
    if (long >= 0)
      return `Fact ${long + 1} is too long. Keep each fact to ${BOOK_FAMILY_NOTE_MAX} characters or fewer.`;
    return profile;
  };
  const saveFamily: HTMLButtonElement = button(
    "Save the family facts",
    () => {
      famFields.setting.setError(null);
      const profile = typedFamily();
      if (typeof profile === "string") return famFields.setting.setError(profile);
      void s.save(
        {
          working: "Saving the family facts…",
          done: profile ? "Saved the family facts." : "Removed the family facts.",
          saved: "family:",
          buttons: [saveFamily],
        },
        (e) => adminApi.putSetup(v.id, { ...setupInput(e), family: profile }),
      );
    },
    { primary: true },
  );
  saveFamily.dataset.key = "save-family";
  const ready = v.familyReadiness;
  const familyBlock = style
    ? block("Family books", [
        h(
          "p",
          { class: "hint" },
          'Families can order their own version of a book, with an ordinary family drawn into some pictures. The characters "family" (a family of the story\'s time) and "modern" (a family of today) say which pages they join.',
        ),
        ready.ready
          ? h(
              "p",
              { class: "adm-msg", role: "status", "data-key": "family-ready" },
              `Ready for families. The family is in ${ready.pages.map((n) => labels.get(n) ?? `page ${n}`).join(", ")}.`,
            )
          : h(
              "p",
              { class: "books-warn", role: "status", "data-key": "family-not-ready" },
              `Not ready for families: ${ready.reason ?? ""}`,
            ),
        famFields.setting.root,
        famFields.clothing.root,
        h("fieldset", { class: "books-fieldset" }, [
          h("legend", {}, "Characters of the story shown with a face"),
          ...v.cast
            .filter((c) => c.id !== "family" && c.id !== "modern")
            .map((c) => checkbox(c.id, fam?.heroes.includes(c.id) ?? false, `hero:${c.id}`, () => undefined)),
        ]),
        famFields.notes.root,
        famFields.mouseName.root,
        famFields.mouseLook.root,
        h("div", { class: "books-actions" }, [saveFamily]),
      ])
    : false;

  const rulesField = field(
    "Rules for every picture",
    draftOf(
      h(
        "textarea",
        { rows: "3", maxlength: String(BOOK_RULES_MAX * (BOOK_RULE_MAX + 1)) },
        v.style?.promptRules.join("\n") ?? "",
      ),
      "style:rules",
    ),
    `One rule on each line, up to ${BOOK_RULES_MAX} rules of up to ${BOOK_RULE_MAX} characters each. Optional.`,
  );
  const saveSetup = (buttons: HTMLButtonElement[], working: string, done: string) => {
    rulesField.setError(null);
    const rules = toLines(typedValue("style:rules") ?? "");
    if (rules.length > BOOK_RULES_MAX) {
      rulesField.setError(`There are ${rules.length} rules. The most is ${BOOK_RULES_MAX}.`);
      return;
    }
    const long = rules.findIndex((r) => r.length > BOOK_RULE_MAX);
    if (long >= 0) {
      rulesField.setError(`Rule ${long + 1} is too long. Keep each rule to ${BOOK_RULE_MAX} characters or fewer.`);
      return;
    }
    void s.save({ working, done, saved: "", buttons }, (e) => adminApi.putSetup(v.id, setupInput(e)));
  };

  const lampstand = checkbox(
    "Check the Temple lampstand (seven branches) in the pictures",
    v.checks.lampstand,
    "checks:lampstand",
    () => undefined,
  );
  const lampstandBox = lampstand.querySelector("input");
  if (lampstandBox) lampstandBox.dataset.key = "checks-lampstand";

  const styleBlock = style
    ? block("1. Style", [
        h("p", { class: "hint" }, "How every picture looks. Change the words if you like, then save."),
        field(
          "Style of the pictures",
          draftOf(
            h("textarea", { rows: "3", maxlength: String(BOOK_BRIEF_FIELD_MAX) }, style.imageStyle),
            "style:image",
          ),
        ).root,
        field(
          "Style of the coloring pages",
          draftOf(
            h("textarea", { rows: "3", maxlength: String(BOOK_BRIEF_FIELD_MAX) }, style.coloringStyle),
            "style:coloring",
          ),
        ).root,
        rulesField.root,
        lampstand,
      ])
    : block("1. Style", [
        h("p", { class: "hint" }, "The style, characters and scenes are still to come. Ask for a proposal above."),
      ]);

  const saveBtn: HTMLButtonElement = button(
    "Save the style and characters",
    () => saveSetup([saveBtn], "Saving…", "Saved the style and characters."),
    { primary: true },
  );
  saveBtn.dataset.key = "save-setup";

  const sheetsDone = v.cast.length > 0 && v.cast.every((c) => c.sheetUrl);
  const drawSheets = s.spend({
    label: "Draw the missing character sheets",
    stage: "sheets",
    key: "spend-sheets",
    disabledWhy: sheetsDone ? "Every character has a sheet. Use Redo on a character to draw it again." : null,
    request: () => {
      if (s.isDirty("cast:")) throw new Error("save the characters first; the sheets follow the saved words");
      return { stage: "sheets" };
    },
  });

  const castCard = (c: BookCastMemberView): HTMLElement => {
    const approve = button(
      c.sheetApproved ? "Take back approval" : "Approve",
      () =>
        void s.save(
          {
            working: `${c.sheetApproved ? "Taking back approval of" : "Approving"} the sheet of ${c.id}…`,
            done: c.sheetApproved ? `The sheet of ${c.id} needs approving again.` : `Approved the sheet of ${c.id}.`,
            buttons: [approve],
          },
          (e) => adminApi.putCastApproval(v.id, c.id, { approved: !c.sheetApproved, expectedUpdatedAt: e }),
        ),
      {
        primary: !c.sheetApproved,
        ariaLabel: `${c.sheetApproved ? "Take back approval of" : "Approve"} the sheet of ${c.id}`,
      },
    );
    approve.dataset.key = `sheet-approve-${c.id}`;
    const prev = button(
      "Use previous sheet",
      () =>
        void s.save(
          {
            working: `Going back to the earlier sheet of ${c.id}…`,
            done: `${c.id} has its earlier sheet again.`,
            buttons: [prev],
          },
          (e) => adminApi.putCastSheet(v.id, c.id, { usePrevious: true, expectedUpdatedAt: e }),
        ),
      { ariaLabel: `Use the previous sheet of ${c.id}` },
    );
    prev.dataset.key = `sheet-prev-${c.id}`;
    return h("li", { class: "books-card" }, [
      h("h5", {}, c.id),
      h("p", {}, [
        c.sheetUrl
          ? c.sheetApproved
            ? badge("Sheet approved", "success")
            : badge("Sheet not approved", "warning")
          : badge("No sheet yet", "neutral"),
        c.main ? " " : false,
        c.main ? badge("Main character", "info") : false,
      ]),
      field(
        `Description of ${c.id}`,
        draftOf(
          h("textarea", { rows: "3", maxlength: String(BOOK_CAST_DESCRIPTION_MAX) }, c.description),
          `cast:${c.id}:desc`,
        ),
      ).root,
      checkbox(`${c.id} is a main character (needs an approved sheet)`, c.main, `main:${c.id}`, () => {
        saveSetup([], "Saving…", `Saved ${c.id}.`);
      }),
      c.sheetUrl ? pic(c.sheetUrl, `Character sheet of ${c.id}`) : false,
      h("div", { class: "books-actions" }, [c.sheetUrl ? approve : false, c.previousSheet ? prev : false]),
      c.sheetUrl
        ? redoControl(`sheet-${c.id}`, "Redo with a note", `Redo the sheet of ${c.id} with a note`, (close) =>
            redoForm(s, {
              key: `sheetnote-${c.id}`,
              label: `Redo ${c.id}`,
              stage: "sheets",
              cast: c.id,
              noteLabel: `Note for redrawing ${c.id}`,
              close,
            }),
          )
        : false,
    ]);
  };

  const castBlock = style
    ? block("2. Characters", [
        h(
          "p",
          { class: "hint" },
          "Draw a sheet for each character, then approve the ones that look right. Pictures need every main character's sheet approved.",
        ),
        v.cast.length === 0
          ? h("p", { class: "hint" }, "There are no characters.")
          : h("div", {}, [
              drawSheets,
              h("ol", { class: "books-cards books-grid", "aria-label": "Characters" }, v.cast.map(castCard)),
              h("div", { class: "books-actions" }, [saveBtn]),
            ]),
      ])
    : false;

  const sceneCard = (p: BookPageView): HTMLElement => {
    const label = labels.get(p.number) ?? `Page ${p.number}`;
    const sc = p.scene;
    const pKey = `scene:${p.number}:prompt`;
    const aKey = `scene:${p.number}:alt`;
    const prompt = field(
      `Scene of ${label}`,
      draftOf(h("textarea", { rows: "4", maxlength: String(BOOK_PROMPT_MAX) }, sc?.prompt ?? ""), pKey),
      "What the picture shows.",
    );
    const alt = field(
      `Picture description of ${label}`,
      draftOf(h("input", { type: "text", maxlength: String(BOOK_ALT_MAX), value: sc?.alt ?? "" }), aKey),
      "Read aloud for readers who cannot see the picture.",
    );
    const send = async (buttons: HTMLButtonElement[]): Promise<boolean> => {
      prompt.setError(null);
      alt.setError(null);
      const pv = (typedValue(pKey) ?? sc?.prompt ?? "").trim();
      const av = (typedValue(aKey) ?? sc?.alt ?? "").trim();
      if (!pv) {
        prompt.setError("Describe the scene.");
        return false;
      }
      if (!av) {
        alt.setError("Describe the picture for readers who cannot see it.");
        return false;
      }
      return s.save(
        {
          working: `Saving the scene of ${label}…`,
          done: `Saved the scene of ${label}.`,
          saved: `scene:${p.number}:`,
          buttons,
        },
        (e) =>
          adminApi.putScene(v.id, p.number, {
            prompt: pv,
            alt: av,
            cast: s.view.cast
              .filter((c) => marked(`scene:${p.number}:${c.id}`) ?? sc?.cast.includes(c.id))
              .map((c) => c.id),
            expectedUpdatedAt: e,
          }),
      );
    };
    sceneFailed = (text) => prompt.setError(text);
    saveOpenScene = () => send([]);
    const save: HTMLButtonElement = button("Save the scene", () => void send([save]), {
      primary: true,
      ariaLabel: `Save the scene of ${label}`,
    });
    save.dataset.key = `save-scene-${p.number}`;
    return h("div", { class: "books-card" }, [
      h("h5", {}, p.title ? `${label}: ${p.title}` : label),
      prompt.root,
      alt.root,
      v.cast.length
        ? h("fieldset", { class: "books-fieldset" }, [
            h("legend", {}, `Characters in the picture of ${label}`),
            ...v.cast.map((c) =>
              checkbox(c.id, sc?.cast.includes(c.id) ?? false, `scene:${p.number}:${c.id}`, () => void send([])),
            ),
          ])
        : false,
      h("div", { class: "books-actions" }, [save]),
    ]);
  };

  const pageOf = (n: number): BookPageView | undefined => v.pages.find((p) => p.number === n);
  const scenes = style
    ? block("3. Scenes", [
        h(
          "p",
          { class: "hint" },
          "One scene for each page: what its picture shows and who is in it. Check each one; moving to another page saves it.",
        ),
        pageList({
          bookId: v.id,
          step: "setup",
          name: "Scenes",
          entries: v.pages.map((p) => ({
            number: p.number,
            label: labels.get(p.number) ?? `Page ${p.number}`,
            title: p.title,
          })),
          stateOf: (n, changed) => SCENE_STATES[sceneState(!!pageOf(n)?.scene, changed)],
          render: (n) => {
            const p = pageOf(n);
            return p ? sceneCard(p) : h("div", {});
          },
          dirty: (n) =>
            s.isDirty(`scene:${n}:`) ||
            Array.from(document.querySelectorAll<HTMLInputElement>(`input[data-mark^="scene:${n}:"]`)).some(
              (b) => b.checked !== b.defaultChecked,
            ),
          save: async () => {
            const ok = await saveOpenScene();
            // An empty field already says what is wrong; a refused save says so at the scene too.
            if (!ok && !document.querySelector(".books-pane [aria-invalid=true]"))
              sceneFailed("This scene was not saved, so it stays open. Your words are still here.");
            return ok;
          },
          shown: syncPrimary,
        }),
      ])
    : false;

  return h("section", {}, [
    h("h3", {}, "Characters and scenes"),
    h("p", { class: "books-status" }, statusLine(v)),
    capNotice(s, `${v.cast.filter((c) => c.sheetUrl).length} of ${v.cast.length} character sheets are drawn.`),
    refusedNotice(s, "sheets"),
    block("Proposal", [propose]),
    styleBlock,
    castBlock,
    familyBlock,
    scenes,
  ]);
}
