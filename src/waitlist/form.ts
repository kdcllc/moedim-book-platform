// The waiting-list form, mounted by /waitlist.html and the home page: the promise, step 1 (email), step 2 (the
// questions), the thank-you state and the privacy section. All text goes in through textContent.
import "./waitlist.css";
import {
  WAITLIST_CHOICES,
  WAITLIST_LIMITS,
  WAITLIST_QUESTIONS,
  type WaitlistAnswersRequest,
  type WaitlistJoinRequest,
  type WaitlistJoinResponse,
  type WaitlistVisitRequest,
} from "../create/api-types";
import { el } from "../dom";
import {
  buildAnswers,
  type ChoiceField,
  isMultiChoice,
  validateAnswers,
  validateEmail,
  type WaitlistErrors,
  type WaitlistFormState,
} from "./params";

const TOO_MANY = "Too many tries from this connection. Please try again in an hour.";
const FAILED = "Something went wrong. Please try again.";
const THANKS = "Thank you. We will write when the books are ready in 2027.";

export interface WaitlistOptions {
  list: string;
  variant: string;
  fetchFn?: typeof fetch;
  headingLevel?: 1 | 2;
  /** The form's heading; default "Bible stories your family can step into." */
  title?: string;
  /** The line under the heading; default the 2027 promise. */
  promise?: string;
}

function post(fetchFn: typeof fetch, url: string, body: unknown, keepalive = false): Promise<Response> {
  const headers = new Headers({ "content-type": "application/json" });
  return fetchFn(url, { method: "POST", headers, body: JSON.stringify(body), keepalive });
}

/** Counts one visit per browser session for this list and variant. Never throws and never blocks the page. */
export function sendVisit(list: string, variant: string, fetchFn: typeof fetch = (...args) => fetch(...args)): void {
  const key = `moedim-waitlist-visit-${list}-${variant}`;
  try {
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, "1");
  } catch {
    // Storage blocked: the visit is still counted.
  }
  const body: WaitlistVisitRequest = { list, variant };
  void post(fetchFn, "/api/waitlist/visit", body, true).catch(() => undefined);
}

/** A message slot under a field; `set("")` clears it. The inputs point to it with aria-describedby while it shows. */
function errorSlot(id: string, controls: () => HTMLElement[]) {
  const node = el("p", "wl-error");
  node.id = id;
  node.hidden = true;
  return {
    node,
    set(message: string): void {
      node.textContent = message;
      node.hidden = !message;
      for (const control of controls()) {
        if (message) {
          control.setAttribute("aria-describedby", id);
          if (!(control instanceof HTMLFieldSetElement)) control.setAttribute("aria-invalid", "true");
        } else {
          control.removeAttribute("aria-describedby");
          control.removeAttribute("aria-invalid");
        }
      }
    },
  };
}

function button(text: string, type: "submit" | "button", cls = "wl-button"): HTMLButtonElement {
  const node = el("button", cls, text);
  node.type = type;
  return node;
}

/** A label around a checkbox or radio: the whole row is the target. */
function option(type: "radio" | "checkbox", name: string, text: string) {
  const input = el("input", "wl-check");
  input.type = type;
  input.name = name;
  input.value = text;
  const label = el("label", "wl-option");
  label.append(input, el("span", null, text));
  return { input, label };
}

function problemsOf(data: unknown): string[] {
  const problems = (data as { problems?: unknown } | null)?.problems;
  return Array.isArray(problems) ? problems.filter((item): item is string => typeof item === "string") : [];
}

export function mountWaitlist(host: HTMLElement, opts: WaitlistOptions): void {
  const fetchFn: typeof fetch = opts.fetchFn ?? ((...args) => fetch(...args));
  const level = opts.headingLevel ?? 2;
  const subheading = level === 1 ? "h2" : "h3";
  let token = "";
  let busy = false;

  const root = el("div", "wl-root");
  const status = el("p", "wl-status");
  status.setAttribute("role", "status");
  const step = el("div", "wl-step");

  /** The form-level message; replaced on every send. */
  function alertBox() {
    const box = el("div", "wl-alert");
    box.setAttribute("role", "alert");
    return box;
  }

  function showAlert(box: HTMLElement, messages: string[]): void {
    box.replaceChildren(...messages.map((message) => el("p", null, message)));
  }

  /** One request at a time, with the step's buttons disabled meanwhile. Null when it could not be sent. */
  async function send(url: string, body: unknown, buttons: HTMLButtonElement[]): Promise<Response | null> {
    busy = true;
    for (const node of buttons) node.disabled = true;
    try {
      return await post(fetchFn, url, body);
    } catch {
      return null;
    } finally {
      busy = false;
      for (const node of buttons) node.disabled = false;
    }
  }

  async function showFailure(res: Response | null, box: HTMLElement): Promise<void> {
    if (res?.status === 429) return showAlert(box, [TOO_MANY]);
    if (res?.status === 400) {
      const problems = problemsOf(await res.json().catch(() => null));
      if (problems.length) return showAlert(box, problems);
    }
    showAlert(box, [FAILED]);
  }

  function showEmailStep(): void {
    const form = el("form", "wl-form");
    form.noValidate = true;

    const email = el("input", "wl-input");
    email.type = "email";
    email.id = "wl-email";
    email.name = "email";
    email.autocomplete = "email";
    email.maxLength = WAITLIST_LIMITS.email;
    email.required = true;
    const emailLabel = el("label", "wl-label", "Email");
    emailLabel.htmlFor = email.id;
    const emailError = errorSlot("wl-email-error", () => [email]);
    const emailField = el("div", "wl-field");
    emailField.append(emailLabel, email, emailError.node);

    const adult = option("checkbox", "adult", "I am 18 or older");
    adult.input.required = true;
    const adultError = errorSlot("wl-adult-error", () => [adult.input]);
    const adultField = el("div", "wl-field");
    adultField.append(adult.label, adultError.node);

    // The honeypot: off screen and out of reach, so only a script fills it.
    const trap = el("input");
    trap.type = "text";
    trap.name = "website";
    trap.tabIndex = -1;
    trap.autocomplete = "off";
    const trapField = el("div", "wl-hp");
    trapField.setAttribute("aria-hidden", "true");
    const trapLabel = el("label", null, "Website");
    trapLabel.append(trap);
    trapField.append(trapLabel);

    const box = alertBox();
    const join = button("Join the waiting list", "submit");
    const privacy = el("a", "wl-link", "See how we use your email");
    privacy.href = "#wl-privacy";
    form.append(emailField, adultField, trapField, box, join, privacy);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (busy) return;
      showAlert(box, []);
      const emailProblem = validateEmail(email.value) ?? "";
      const adultProblem = adult.input.checked ? "" : "Confirm that you are 18 or older.";
      emailError.set(emailProblem);
      adultError.set(adultProblem);
      if (emailProblem) return email.focus();
      if (adultProblem) return adult.input.focus();

      const body: WaitlistJoinRequest = {
        email: email.value.trim(),
        adult: true,
        website: trap.value,
        list: opts.list,
        variant: opts.variant,
      };
      const res = await send("/api/waitlist", body, [join]);
      if (res?.status === 200) {
        const data = (await res.json().catch(() => null)) as Partial<WaitlistJoinResponse> | null;
        if (typeof data?.token === "string") {
          token = data.token;
          showQuestions();
          return;
        }
      }
      await showFailure(res, box);
      join.focus();
    });

    step.replaceChildren(form);
  }

  function choiceQuestion(field: ChoiceField) {
    const set = el("fieldset", "wl-question");
    set.append(el("legend", "wl-legend", WAITLIST_QUESTIONS[field]));
    const type = isMultiChoice(field) ? "checkbox" : "radio";
    const options = WAITLIST_CHOICES[field].map((choice) => option(type, `wl-${field}`, choice));
    const inputs = options.map((item) => item.input);
    set.append(...options.map((item) => item.label));
    const error = errorSlot(`wl-${field}-error`, () => [set, ...inputs]);

    let other: HTMLInputElement | null = null;
    let otherError: ReturnType<typeof errorSlot> | null = null;
    if ((WAITLIST_CHOICES[field] as readonly string[]).includes("Other")) {
      const input = el("input", "wl-input");
      input.type = "text";
      input.id = `wl-${field}-other`;
      input.maxLength = WAITLIST_LIMITS.other;
      const label = el("label", "wl-label", `Other: ${WAITLIST_QUESTIONS[field]}`);
      label.htmlFor = input.id;
      const slot = errorSlot(`wl-${field}-other-error`, () => [input]);
      const wrap = el("div", "wl-field");
      wrap.hidden = true;
      wrap.append(label, input, slot.node);
      set.append(wrap);
      set.addEventListener("change", () => {
        wrap.hidden = !inputs.some((item) => item.checked && item.value === "Other");
        if (wrap.hidden) slot.set("");
      });
      other = input;
      otherError = slot;
    }
    set.append(error.node);
    return { set, inputs, error, other, otherError };
  }

  function showQuestions(): void {
    const form = el("form", "wl-form");
    form.noValidate = true;
    const heading = el(subheading, "wl-heading", "A few questions");
    heading.tabIndex = -1;

    const text = el("textarea", "wl-input");
    text.id = "wl-anything_else";
    text.rows = 4;
    text.maxLength = WAITLIST_LIMITS.anything_else;
    const textLabel = el("label", "wl-label", WAITLIST_QUESTIONS.anything_else);
    textLabel.htmlFor = text.id;
    const textError = errorSlot("wl-anything_else-error", () => [text]);
    const textField = el("div", "wl-question");
    textField.append(textLabel, text, textError.node);

    const questions = new Map<ChoiceField, ReturnType<typeof choiceQuestion>>();
    form.append(heading);
    for (const field of Object.keys(WAITLIST_QUESTIONS) as (keyof typeof WAITLIST_QUESTIONS)[]) {
      if (field === "anything_else") {
        form.append(textField);
        continue;
      }
      const question = choiceQuestion(field);
      questions.set(field, question);
      form.append(question.set);
    }

    const box = alertBox();
    const submit = button("Send my answers", "submit");
    const skip = button("Skip the questions", "button", "wl-button wl-button-plain");
    const actions = el("div", "wl-actions");
    actions.append(submit, skip);
    form.append(box, actions);
    skip.addEventListener("click", () => showThanks());

    function readState(): WaitlistFormState {
      const state: WaitlistFormState = { choices: {}, other: {}, text: text.value };
      for (const [field, question] of questions) {
        state.choices[field] = question.inputs.filter((item) => item.checked).map((item) => item.value);
        state.other[field] = question.other?.value;
      }
      return state;
    }

    /** Shows each message beside its field and returns the first invalid control. */
    function showErrors(errors: WaitlistErrors): HTMLElement | null {
      let first: HTMLElement | null = null;
      textError.set(errors.anything_else ?? "");
      for (const field of Object.keys(WAITLIST_QUESTIONS) as (keyof typeof WAITLIST_QUESTIONS)[]) {
        if (field === "anything_else") {
          if (errors[field]) first ??= text;
          continue;
        }
        const question = questions.get(field);
        if (!question) continue;
        question.error.set(errors[field] ?? "");
        question.otherError?.set(errors[`${field}_other`] ?? "");
        if (errors[field]) first ??= question.inputs[0] ?? null;
        if (errors[`${field}_other`]) first ??= question.other;
      }
      return first;
    }

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (busy) return;
      showAlert(box, []);
      const answers = buildAnswers(readState());
      const invalid = showErrors(validateAnswers(answers));
      if (invalid) return invalid.focus();

      const body: WaitlistAnswersRequest = { token, answers };
      const res = await send("/api/waitlist/answers", body, [submit, skip]);
      if (res?.status === 204) return showThanks();
      if (res?.status === 404) {
        const again = button("Start again", "button");
        again.addEventListener("click", () => {
          token = "";
          status.textContent = "";
          showEmailStep();
          step.querySelector<HTMLInputElement>("#wl-email")?.focus();
        });
        box.replaceChildren(el("p", null, "The form timed out."), again);
        again.focus();
        return;
      }
      await showFailure(res, box);
      submit.focus();
    });

    step.replaceChildren(form);
    status.textContent = "You are on the list.";
    heading.focus();
  }

  function showThanks(): void {
    if (busy) return;
    token = "";
    status.textContent = "";
    const thanks = el("p", "wl-thanks", THANKS);
    thanks.tabIndex = -1;
    step.replaceChildren(thanks);
    thanks.focus();
  }

  function privacySection(): HTMLElement {
    const section = el("section", "wl-privacy");
    section.id = "wl-privacy";
    const leave = el("p", null, "To leave the list, ");
    const contact = import.meta.env.VITE_CONTACT_EMAIL;
    if (contact) {
      const link = el("a", "wl-link", contact);
      link.href = `mailto:${contact}`;
      leave.append("write to ", link, ". An admin removes your entry.");
    } else {
      leave.append("ask the person who shared this page with you to tell us, and we will remove your email.");
    }
    section.append(
      el(subheading, "wl-heading", "Your privacy"),
      el("p", null, "We keep only your email address and your answers."),
      el("p", null, "We use them to tell you when the books are ready and to decide what to make."),
      el("p", null, "We do not ask for children's names or photos. We never sell or share what you send."),
      leave,
    );
    return section;
  }

  root.append(
    el(level === 1 ? "h1" : "h2", "wl-title", opts.title ?? "Bible stories your family can step into."),
    el(
      "p",
      "wl-promise",
      opts.promise ??
        "Personalized Hanukkah, Purim and Genesis books for Messianic Jewish families are coming in 2027. Join the waiting list.",
    ),
    status,
    step,
    privacySection(),
  );
  showEmailStep();
  host.replaceChildren(root);
}
