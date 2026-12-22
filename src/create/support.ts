// The support pages of the wizard: the list of the customer's threads, a thread (read, reply, close, reopen) and
// the new-message form. See docs/family-book/ux-api.md § Support. All text goes in through textContent; the
// message text is never logged. Every async step checks the signal captured when the view opened.
import { ApiRequestError, type createApiClient } from "./api";
import { SUPPORT_BODY_MAX, SUPPORT_SUBJECT_MAX, type SupportThreadSummary, type SupportThreadView } from "./api-types";
import { HOSTED, wizardText } from "./hosted";
import { type SupportRoute, supportHash } from "./router";
import { button, errorBox, type Field, field, focusFirstInvalid, h, nextId } from "./ui";

export interface SupportDeps {
  api: ReturnType<typeof createApiClient>;
  /** The signal of the view's own render (captured by main.ts when the view opens). */
  signal: AbortSignal;
  /** The open order, when there is one. */
  orderId: string | null;
  announce(msg: string): void;
  /** Moves to another support page; `replace` swaps the current history entry. */
  open(route: SupportRoute, replace?: boolean): void;
}

export const POLL_MS = 30_000;
export const TOO_MANY = "You have sent many messages in the last hour. Please try again later.";

export function unreadLabel(n: number): string {
  return n === 1 ? "1 unread reply" : `${n} unread replies`;
}

/** The number of threads with an unread support reply, or null when it cannot be fetched (always silent). */
export async function unreadCount(api: SupportDeps["api"], signal: AbortSignal): Promise<number | null> {
  try {
    const list = await api.listSupportThreads();
    if (signal.aborted) return null;
    return Array.isArray(list) ? list.filter((t) => t.unread).length : null;
  } catch {
    return null;
  }
}

/** Updates the badge inside the Help link (hidden when there is nothing unread). */
export function setBadge(badge: HTMLElement, n: number | null): void {
  const show = typeof n === "number" && n > 0;
  badge.hidden = !show;
  if (show) {
    badge.textContent = String(n);
    badge.setAttribute("role", "img");
    badge.setAttribute("aria-label", unreadLabel(n));
  } else {
    badge.textContent = "";
    badge.removeAttribute("role");
    badge.removeAttribute("aria-label");
  }
}

function when(iso: string): HTMLElement {
  const d = new Date(iso);
  const text = Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  return h("time", { datetime: iso }, text);
}

function backToList(): HTMLElement {
  return h("p", { class: "support-back" }, [h("a", { href: supportHash({ kind: "list" }) }, "All my messages")]);
}

/** A textarea or input with a live "n of max" counter tied to it by aria-describedby. */
function counted(
  label: string,
  control: HTMLInputElement | HTMLTextAreaElement,
  max: number,
): { f: Field; value(): string } {
  const counterId = nextId("count");
  const counter = h("p", { class: "hint support-count", id: counterId });
  const f = field(label, control, undefined, [counterId]);
  f.root.append(counter);
  const paint = () => {
    const n = control.value.trim().length;
    counter.textContent = n > max ? `${n} of ${max} characters (too long)` : `${n} of ${max} characters`;
  };
  control.addEventListener("input", paint);
  paint();
  return { f, value: () => control.value.trim() };
}

function check(text: string, label: string, max: number, f: Field): boolean {
  if (!text) {
    f.setError(`${label} cannot be empty.`);
    return false;
  }
  if (text.length > max) {
    f.setError(`${label} must be ${max} characters or fewer.`);
    return false;
  }
  f.setError(null);
  return true;
}

function sendError(e: unknown): HTMLElement {
  if (e instanceof ApiRequestError && e.status === 429)
    return h("div", { class: "error-box", role: "alert" }, [h("p", {}, TOO_MANY)]);
  return errorBox(e);
}

// ------------------------------------------------------------------ the list

function listView(deps: SupportDeps): HTMLElement {
  const root = h("section", { class: "support" }, [h("h1", { tabindex: "-1" }, "Help")]);
  const holder = h("div", {}, [h("p", { role: "status" }, "Loading…")]);
  root.append(
    h("p", {}, "Ask us a question, or tell us what went wrong with your book. We answer here."),
    h("p", { class: "hint" }, wizardText(HOSTED).supportNote),
    h("div", { class: "actions" }, [
      h("a", { class: "btn primary", href: supportHash({ kind: "new", orderId: null }) }, "New message"),
    ]),
    holder,
  );
  void deps.api
    .listSupportThreads()
    .then((list: SupportThreadSummary[]) => {
      if (deps.signal.aborted) return;
      if (!list.length) {
        holder.replaceChildren(h("p", {}, "You have not sent any messages yet."));
        return;
      }
      holder.replaceChildren(
        h(
          "ul",
          { class: "support-list", "aria-label": "My messages" },
          list.map((t) =>
            h("li", {}, [
              h("a", { class: "support-item", href: supportHash({ kind: "thread", tid: t.id }) }, [
                h("span", { class: "support-subject" }, t.subject),
                h("span", { class: "support-meta" }, [
                  h(
                    "span",
                    { class: t.status === "open" ? "chip" : "chip closed" },
                    t.status === "open" ? "Open" : "Closed",
                  ),
                  t.unread ? h("span", { class: "chip new" }, "New reply") : null,
                  when(t.updatedAt),
                ]),
              ]),
            ]),
          ),
        ),
      );
    })
    .catch((e: unknown) => {
      if (!deps.signal.aborted) holder.replaceChildren(errorBox(e));
    });
  return root;
}

// ------------------------------------------------------------------ the new-message form

function newView(deps: SupportDeps, route: Extract<SupportRoute, { kind: "new" }>): HTMLElement {
  const root = h("section", { class: "support" }, [backToList(), h("h1", { tabindex: "-1" }, "New message")]);
  const subject = h("input", { type: "text", name: "subject", autocomplete: "off", spellcheck: "true" });
  const message = h("textarea", { name: "message", rows: "6", autocomplete: "off" });
  const subj = counted("Subject", subject, SUPPORT_SUBJECT_MAX);
  const msg = counted("Your message", message, SUPPORT_BODY_MAX);
  let about: HTMLSelectElement | null = null;
  const parts: HTMLElement[] = [subj.f.root, msg.f.root];
  if (deps.orderId) {
    about = h("select", { name: "about" }, [
      h("option", { value: "" }, "No particular book"),
      h("option", { value: deps.orderId }, "The book I am making now"),
    ]);
    if (route.orderId === deps.orderId) about.value = deps.orderId;
    parts.unshift(field("About this book (optional)", about).root);
  }
  const errHolder = h("div", {});
  const send = button("Send message", () => {}, { primary: true, type: "submit" });
  const form = h("form", { novalidate: true, class: "support-form" }, [
    ...parts,
    errHolder,
    h("div", { class: "actions" }, [send]),
  ]);
  async function submit(): Promise<void> {
    errHolder.replaceChildren();
    const s = subj.value();
    const b = msg.value();
    const okS = check(s, "The subject", SUPPORT_SUBJECT_MAX, subj.f);
    const okB = check(b, "The message", SUPPORT_BODY_MAX, msg.f);
    if (!okS || !okB) {
      focusFirstInvalid(form);
      return;
    }
    send.disabled = true;
    send.textContent = "Sending…";
    try {
      const orderId = about?.value || undefined;
      const t = await deps.api.createSupportThread(
        orderId ? { subject: s, body: b, orderId } : { subject: s, body: b },
      );
      if (deps.signal.aborted) return;
      deps.announce("Message sent.");
      deps.open({ kind: "thread", tid: t.id }, true);
    } catch (e) {
      if (deps.signal.aborted) return;
      errHolder.replaceChildren(sendError(e));
      send.disabled = false;
      send.textContent = "Send message";
    }
  }
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void submit();
  });
  root.append(form);
  return root;
}

// ------------------------------------------------------------------ one thread

function threadView(deps: SupportDeps, tid: string): HTMLElement {
  const title = h("h1", { tabindex: "-1" }, "Conversation");
  const root = h("section", { class: "support" }, [backToList(), title]);
  const holder = h("div", {}, [h("p", { role: "status" }, "Loading…")]);
  root.append(holder);
  const { api, signal } = deps;

  void api
    .getSupportThread(tid)
    .then((first) => {
      if (signal.aborted) return;
      start(first);
    })
    .catch((e: unknown) => {
      if (!signal.aborted) holder.replaceChildren(errorBox(e));
    });

  function start(first: SupportThreadView): void {
    let view = first;
    let busy = false;
    const status = h("p", { class: "support-status" });
    const about = h("p", { class: "hint" });
    const list = h("ol", { class: "support-msgs", "aria-label": "Messages" });
    const errHolder = h("div", {});
    const toggle = button("", () => void flip(), {});
    const reply = h("textarea", { name: "reply", rows: "5", autocomplete: "off" });
    const rep = counted("Your reply", reply, SUPPORT_BODY_MAX);
    const send = button("Send reply", () => {}, { primary: true, type: "submit" });
    const form = h("form", { novalidate: true, class: "support-form" }, [
      rep.f.root,
      h("div", { class: "actions" }, [send]),
    ]);
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      void sendReply();
    });

    function paint(v: SupportThreadView): void {
      view = v;
      title.textContent = v.subject;
      document.title = `${v.subject} — Help`;
      const open = v.status === "open";
      status.textContent = open ? "Open" : "Closed. Sending a reply opens it again.";
      about.textContent = v.orderId ? "About your book." : "";
      about.hidden = !v.orderId;
      toggle.textContent = open ? "Close this conversation" : "Reopen this conversation";
      list.replaceChildren(
        ...v.messages.map((m) =>
          h("li", { class: m.from === "support" ? "msg support" : "msg you" }, [
            h("p", { class: "msg-meta" }, [
              h("strong", {}, m.from === "support" ? "Support" : "You"),
              " · ",
              when(m.at),
            ]),
            h("p", { class: "msg-body" }, m.body),
          ]),
        ),
      );
    }

    async function run(work: () => Promise<SupportThreadView>, done: string): Promise<boolean> {
      busy = true;
      errHolder.replaceChildren();
      try {
        const v = await work();
        if (signal.aborted) return false;
        paint(v);
        deps.announce(done);
        return true;
      } catch (e) {
        if (!signal.aborted) errHolder.replaceChildren(sendError(e));
        return false;
      } finally {
        busy = false;
      }
    }

    async function flip(): Promise<void> {
      toggle.disabled = true;
      const closing = view.status === "open";
      await run(
        () => (closing ? api.closeSupportThread(tid) : api.reopenSupportThread(tid)),
        closing ? "Conversation closed." : "Conversation reopened.",
      );
      toggle.disabled = false;
    }

    async function sendReply(): Promise<void> {
      errHolder.replaceChildren();
      const b = rep.value();
      if (!check(b, "The reply", SUPPORT_BODY_MAX, rep.f)) {
        focusFirstInvalid(form);
        return;
      }
      send.disabled = true;
      send.textContent = "Sending…";
      const ok = await run(() => api.postSupportMessage(tid, b), "Reply sent.");
      send.disabled = false;
      send.textContent = "Send reply";
      if (ok) {
        reply.value = "";
        reply.dispatchEvent(new Event("input"));
        reply.focus();
      }
    }

    async function poll(): Promise<void> {
      if (document.hidden || signal.aborted || busy) return;
      try {
        const v = await api.getSupportThread(tid);
        if (signal.aborted || busy) return;
        const grew = v.messages.length > view.messages.length;
        if (grew || v.status !== view.status || v.updatedAt !== view.updatedAt) {
          paint(v);
          if (grew && v.messages[v.messages.length - 1]?.from === "support") deps.announce("Support replied.");
        }
      } catch {
        /* the next poll tries again */
      }
    }

    paint(first);
    holder.replaceChildren(
      status,
      about,
      list,
      h("div", { class: "actions" }, [toggle]),
      errHolder,
      h("h2", {}, "Reply"),
      form,
    );
    const timer = window.setInterval(() => void poll(), POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void poll();
    };
    document.addEventListener("visibilitychange", onVisible);
    signal.addEventListener(
      "abort",
      () => {
        window.clearInterval(timer);
        document.removeEventListener("visibilitychange", onVisible);
      },
      { once: true },
    );
  }
  return root;
}

/** The support page for a route; fills itself in as the API answers. */
export function renderSupport(route: SupportRoute, deps: SupportDeps): HTMLElement {
  if (route.kind === "list") return listView(deps);
  if (route.kind === "new") return newView(deps, route);
  return threadView(deps, route.tid);
}
