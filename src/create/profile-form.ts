// "About you": asked once after the first sign-in, and again from the wizard's "Your details" link.

import { ABOUT_RETRY } from "../account-help";
import { saveProfile } from "./account";
import {
  HEARD_FROM,
  HEARD_FROM_LABELS,
  type HeardFrom,
  PROFILE_NAME_MAX,
  PROFILE_PLACE_MAX,
  type ProfileView,
} from "./api-types";
import { button, field, h } from "./ui";

export function profileForm(opts: {
  profile: ProfileView | null;
  submitLabel: string;
  /** The page's error box; null clears it. */
  showError(message: string | null): void;
  onSaved(): void;
}): HTMLFormElement {
  const p = opts.profile;
  const name = h("input", {
    type: "text",
    id: "profile-name",
    name: "name",
    autocomplete: "name",
    maxlength: PROFILE_NAME_MAX,
    required: true,
  });
  name.value = p?.name ?? "";
  const heard = h("select", { id: "profile-heard", name: "heardFrom" }, [
    h("option", { value: "" }, "Choose one (optional)"),
    ...HEARD_FROM.map((v) => h("option", { value: v }, HEARD_FROM_LABELS[v])),
  ]);
  heard.value = p?.heardFrom ?? "";
  const place = h("input", {
    type: "text",
    id: "profile-place",
    name: "place",
    autocomplete: "off",
    maxlength: PROFILE_PLACE_MAX,
  });
  place.value = p?.place ?? "";
  const updates = h("input", {
    type: "checkbox",
    id: "profile-updates",
    name: "updatesOptIn",
    "aria-describedby": "profile-updates-hint",
  });
  updates.checked = p?.updatesOptIn ?? false;

  const nameField = field("Name", name);
  name.addEventListener("input", () => nameField.setError(null));
  const save = button(opts.submitLabel, () => {}, { primary: true, type: "submit" });
  const form = h("form", { class: "signin-form profile-form", novalidate: true }, [
    nameField.root,
    field("How did you hear about us?", heard).root,
    field("Congregation or city (optional)", place).root,
    h("div", { class: "check" }, [
      updates,
      h("div", {}, [
        h("label", { for: "profile-updates" }, "Email me about new books"),
        h("span", { class: "hint", id: "profile-updates-hint" }, "We only store this choice for now."),
      ]),
    ]),
    h("p", { class: "actions" }, [save]),
  ]);

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (save.disabled) return;
    opts.showError(null);
    const value = name.value.trim();
    if (!value) {
      nameField.setError("Please enter your name.");
      name.focus();
      return;
    }
    save.disabled = true;
    void saveProfile({
      name: value,
      heardFrom: (heard.value || null) as HeardFrom | null,
      place: place.value.trim() || null,
      updatesOptIn: updates.checked,
    }).then(({ status, error }) => {
      if (status === 200) {
        opts.onSaved();
        return;
      }
      save.disabled = false;
      opts.showError(status === 400 && error ? error : ABOUT_RETRY);
    });
  });
  return form;
}
