// The support-message notices (api/src/email/support.ts and where api/src/core/support.ts sends them): who is told,
// what the email holds, and that a failing sender never fails the request. A fake sender in memory; no network.
import { afterAll, describe, expect, it } from "vitest";
import { createFakeEmailSender } from "../src/email/fake.js";
import type { EmailMessage, EmailSender } from "../src/email/ports.js";
import { buildAdminNotice, buildCustomerNotice, siteUrlOf } from "../src/email/support.js";
import { catalogEntry, cleanTempRoots, type Harness, makeHarness } from "./helpers.js";

afterAll(cleanTempRoots);

const OWNER = { who: "u-owner", email: "owner@example.com" };
const ADMIN2 = { who: "u-admin2", email: "admin2@example.com" };
const DANA = { who: "u-dana", email: "dana@example.com" };
type Who = { who: string; email: string | null };

async function setup(
  env: Record<string, string | undefined> = {},
  admins: string[] = [ADMIN2.email],
  email: EmailSender | undefined = createFakeEmailSender(),
) {
  const h = makeHarness({ env: { OWNER_EMAIL: OWNER.email, ...env }, email });
  await h.stores.settings.put({
    id: "global",
    userCapUsd: 20,
    orderCapUsd: 20,
    admins,
    updatedAt: "2026-12-01T00:00:00.000Z",
    updatedBy: null,
  });
  return { h, sent: (email as ReturnType<typeof createFakeEmailSender>).sent as EmailMessage[] };
}
const as = (h: Harness, w: Who, method: string, p: string, json?: unknown) =>
  h.call(method, p, { who: w.who, email: w.email, ...(json !== undefined ? { json } : {}) });
const open = (h: Harness, w: Who = DANA, subject = "SUBJECT-SECRET-WORDS", body = "BODY-SECRET-WORDS") =>
  as(h, w, "POST", "/api/support/threads", { subject, body });
const recipients = (sent: EmailMessage[]) => sent.map((m) => m.to).sort();

describe("notices to the admins", () => {
  it("a new thread emails the owner and each stored admin address, once each, with the fixed subject", async () => {
    const { h, sent } = await setup();
    const r = await open(h);
    expect(r.status).toBe(201);
    expect(recipients(sent)).toEqual([ADMIN2.email, OWNER.email]);
    for (const m of sent) {
      expect(m.subject).toBe("New support message");
      expect(m.text).toContain("A customer wrote a new support message.");
      expect(m.html).toContain("A customer wrote a new support message.");
    }
  });

  it("a later customer message emails the admins again; an admin's note, close, reopen and assignment send nothing", async () => {
    const { h, sent } = await setup();
    const tid = (await open(h)).json.id;
    sent.length = 0;
    await as(h, DANA, "POST", `/api/support/threads/${tid}/messages`, { body: "more" });
    expect(recipients(sent)).toEqual([ADMIN2.email, OWNER.email]);
    sent.length = 0;
    await as(h, OWNER, "POST", `/api/admin/support/${tid}/notes`, { body: "a note" });
    await as(h, OWNER, "PUT", `/api/admin/support/${tid}`, { status: "closed", assignee: ADMIN2.email });
    await as(h, DANA, "POST", `/api/support/threads/${tid}/reopen`);
    await as(h, DANA, "POST", `/api/support/threads/${tid}/close`);
    expect(sent).toEqual([]);
  });

  it("only addresses with an @ are used: a userId entry in the admin list and an owner without @ get nothing", async () => {
    const a = await setup({}, ["u-someone", ADMIN2.email, ""]);
    await open(a.h);
    expect(recipients(a.sent)).toEqual([ADMIN2.email, OWNER.email]);
    const b = await setup({ OWNER_EMAIL: "u-owner" }, ["u-someone"]);
    await open(b.h);
    expect(b.sent).toEqual([]);
  });

  it("an address in both OWNER_EMAIL and the list (any case) is told once", async () => {
    const { h, sent } = await setup({ OWNER_EMAIL: "Owner@Example.com" }, ["owner@example.com", ADMIN2.email]);
    await open(h);
    expect(sent.map((m) => m.to.toLowerCase()).sort()).toEqual([ADMIN2.email, OWNER.email]);
  });

  it("with no OWNER_EMAIL and an empty list nobody is told, and the request still succeeds", async () => {
    const { h, sent } = await setup({ OWNER_EMAIL: "" }, []);
    expect((await open(h)).status).toBe(201);
    expect(sent).toEqual([]);
  });

  it("no email dependency at all: the routes work and nothing is sent", async () => {
    const h = makeHarness({ env: { OWNER_EMAIL: OWNER.email } });
    const r = await open(h);
    expect(r.status).toBe(201);
    expect((await as(h, OWNER, "POST", `/api/admin/support/${r.json.id}/messages`, { body: "hi" })).status).toBe(201);
    expect(h.errors).toEqual([]);
  });
});

describe("notices of a thread with no order", () => {
  it("use the neutral heading for the admins and the customer", async () => {
    const { h, sent } = await setup();
    const tid = (await open(h)).json.id;
    expect((await h.stores.support.get(tid))?.orderId ?? null).toBeNull();
    sent.length = 0;
    await as(h, DANA, "POST", `/api/support/threads/${tid}/messages`, { body: "more" });
    await as(h, OWNER, "POST", `/api/admin/support/${tid}/messages`, { body: "answer" });
    expect(recipients(sent)).toEqual([ADMIN2.email, DANA.email, OWNER.email]);
    for (const m of sent) expect(m.text.split("\n")[0]).toBe("Your family book");
  });
});

describe("notice to the customer", () => {
  it("an admin reply emails the account address, and nobody else", async () => {
    const { h, sent } = await setup();
    const tid = (await open(h)).json.id;
    sent.length = 0;
    const r = await as(h, OWNER, "POST", `/api/admin/support/${tid}/messages`, { body: "REPLY-SECRET-WORDS" });
    expect(r.status).toBe(201);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: DANA.email, subject: "You have a reply from support" });
    expect(sent[0]!.text).toContain("Support has replied to your message.");
  });

  it("is not sent when the account has no email or one without @, or for an internal note", async () => {
    const { h, sent } = await setup();
    const noEmail = (await open(h, { who: "u-x", email: null })).json.id;
    const odd = (await open(h, { who: "u-y", email: "not-an-address" })).json.id;
    const fine = (await open(h)).json.id;
    sent.length = 0;
    expect((await as(h, OWNER, "POST", `/api/admin/support/${noEmail}/messages`, { body: "r" })).status).toBe(201);
    expect((await as(h, OWNER, "POST", `/api/admin/support/${odd}/messages`, { body: "r" })).status).toBe(201);
    expect(sent).toEqual([]);
    await as(h, OWNER, "POST", `/api/admin/support/${fine}/notes`, { body: "note" });
    expect(sent).toEqual([]);
  });
});

describe("what a notice holds", () => {
  it("no subject, message text, names or other addresses: only a fixed sentence (and a link)", async () => {
    const { h, sent } = await setup({ SITE_URL: "https://site.example.test" });
    const tid = (await open(h, DANA, "SUBJECT-SECRET-WORDS", "BODY-SECRET-WORDS")).json.id;
    await as(h, OWNER, "POST", `/api/admin/support/${tid}/messages`, { body: "REPLY-SECRET-WORDS" });
    await as(h, DANA, "POST", `/api/support/threads/${tid}/messages`, { body: "SECOND-SECRET-WORDS" });
    expect(sent.length).toBe(5);
    for (const m of sent) {
      const all = `${m.subject}\n${m.text}\n${m.html}`;
      expect(all).not.toMatch(/SECRET/);
      expect(all).not.toContain("Question");
      expect(all).not.toContain(DANA.email);
      expect(all).not.toContain("u-dana");
      if (m.to !== OWNER.email) expect(all).not.toContain(OWNER.email);
      expect(all).not.toContain(ADMIN2.email);
    }
  });

  it("links to the thread only when SITE_URL is set: admins to /admin.html#support/<tid>, the customer to /create.html#support/<tid>", async () => {
    const { h, sent } = await setup({ SITE_URL: "https://site.example.test/" });
    const tid = (await open(h)).json.id;
    await as(h, OWNER, "POST", `/api/admin/support/${tid}/messages`, { body: "r" });
    const admin = sent.filter((m) => m.subject === "New support message");
    const customer = sent.filter((m) => m.subject === "You have a reply from support");
    expect(admin).toHaveLength(2);
    for (const m of admin) {
      expect(m.text).toContain(`Open the support inbox: https://site.example.test/admin.html#support/${tid}`);
      expect(m.html).toContain(`href="https://site.example.test/admin.html#support/${tid}"`);
    }
    expect(customer).toHaveLength(1);
    expect(customer[0]!.text).toContain(`Read the reply: https://site.example.test/create.html#support/${tid}`);
    expect(customer[0]!.html).toContain(`href="https://site.example.test/create.html#support/${tid}"`);
  });

  it("without SITE_URL, or with an empty or whitespace one, there is no link at all", async () => {
    for (const env of [{}, { SITE_URL: "" }, { SITE_URL: "   " }, { SITE_URL: "/" }]) {
      const { h, sent } = await setup(env);
      const tid = (await open(h)).json.id;
      await as(h, OWNER, "POST", `/api/admin/support/${tid}/messages`, { body: "r" });
      expect(sent.length, JSON.stringify(env)).toBe(3);
      for (const m of sent) {
        expect(`${m.text}${m.html}`, JSON.stringify(env)).not.toMatch(/http|href|#support|admin\.html|create\.html/);
      }
    }
  });
});

describe("the builders", () => {
  it("siteUrlOf trims, drops trailing slashes and treats blank as unset", () => {
    expect(siteUrlOf({ SITE_URL: " https://a.example.test/// " })).toBe("https://a.example.test");
    expect(siteUrlOf({ SITE_URL: "" })).toBeNull();
    expect(siteUrlOf({ SITE_URL: " \t " })).toBeNull();
    expect(siteUrlOf({})).toBeNull();
    expect(siteUrlOf({ SITE_URL: "https://a.example.test/base" })).toBe("https://a.example.test/base");
  });

  it("HTML in the link and the subject is escaped (no raw quote, angle bracket or ampersand)", () => {
    const nasty = 'https://a.example.test/x?a=1&b="2"<script>\'';
    const m = buildAdminNotice("owner@example.com", "t".repeat(30), nasty);
    expect(m.html).not.toContain('"2"');
    expect(m.html).not.toContain("<script>");
    expect(m.html).toContain("&amp;b=&quot;2&quot;&lt;script&gt;&#39;");
    expect(m.text).toContain(nasty); // the plain-text part is text, not HTML
    const c = buildCustomerNotice("dana@example.com", "t".repeat(30), nasty);
    expect(c.html).not.toContain("<script>");
    expect(c.html).toContain("&quot;");
  });

  it("the notices are complete messages (to, subject, html, text) and differ between admin and customer", () => {
    const a = buildAdminNotice("a@example.com", "x".repeat(30), null, "The Story of Hanukkah");
    const c = buildCustomerNotice("c@example.com", "x".repeat(30), null);
    expect(Object.keys(a).sort()).toEqual(["html", "subject", "text", "to"]);
    expect(a.to).toBe("a@example.com");
    expect(c.to).toBe("c@example.com");
    expect(a.subject).not.toBe(c.subject);
    expect(a.html).toContain("<!doctype html>");
    expect(a.text).toContain("The Story of Hanukkah");
  });
});

describe("notices name the order's own book", () => {
  const first = (m: EmailMessage) => m.text.split("\n")[0];
  async function withOrder(baseBook: string | undefined, catalogTitle: string | null) {
    const { h, sent } = await setup();
    const id = await h.makeOrder(DANA.who);
    const o = await h.stores.orders.get(id);
    if (!o) throw new Error("no order");
    await h.stores.orders.put({ ...o, ...(baseBook ? { baseBook } : {}) });
    if (catalogTitle) await h.stores.catalog.create(catalogEntry(baseBook ?? "x", { title: catalogTitle }));
    const tid = (await open(h, DANA, "S", "B")).json.id as string;
    const t = await h.stores.support.get(tid);
    if (!t) throw new Error("no thread");
    await h.stores.support.put({ ...t, orderId: id });
    sent.length = 0;
    await as(h, DANA, "POST", `/api/support/threads/${tid}/messages`, { body: "more" });
    await as(h, OWNER, "POST", `/api/admin/support/${tid}/messages`, { body: "answer" });
    return sent;
  }

  it("a Hanukkah order's admin and customer notices keep the Hanukkah title", async () => {
    const sent = await withOrder(undefined, null);
    expect(recipients(sent)).toContain(DANA.email);
    expect(sent.length).toBeGreaterThan(2);
    for (const m of sent) expect(first(m)).toBe("The Story of Hanukkah");
  });

  it("a Hanukkah order's title is read from the catalog, not fixed", async () => {
    const { h, sent } = await setup();
    const cur = await h.stores.catalog.get("hanukkah");
    if (!cur) throw new Error("no entry");
    await h.stores.catalog.put({ ...cur, title: "Lights of Judah" }, cur.etag);
    const id = await h.makeOrder(DANA.who);
    const tid = (await open(h, DANA, "S", "B")).json.id as string;
    const t = await h.stores.support.get(tid);
    if (!t) throw new Error("no thread");
    await h.stores.support.put({ ...t, orderId: id });
    sent.length = 0;
    await as(h, OWNER, "POST", `/api/admin/support/${tid}/messages`, { body: "answer" });
    expect(sent.length).toBeGreaterThan(0);
    for (const m of sent) expect(first(m)).toBe("Lights of Judah");
  });

  it("another book's order uses its catalog title in both notices", async () => {
    const sent = await withOrder("purim", "The Story of Purim");
    expect(recipients(sent)).toContain(DANA.email);
    expect(sent.length).toBeGreaterThan(2);
    for (const m of sent) {
      expect(first(m)).toBe("The Story of Purim");
      expect(m.html).not.toContain("Hanukkah");
    }
  });

  it("a book whose title cannot be read gets neutral wording, never Hanukkah", async () => {
    const sent = await withOrder("lost-book", null);
    expect(sent.length).toBeGreaterThan(2);
    for (const m of sent) expect(first(m)).toBe("Your family book");
  });
});

describe("a sender that fails", () => {
  const thrower = (): EmailSender => ({
    async send(m) {
      throw new Error(`ACS rejected ${m.to} ${m.subject} BODY-SECRET-WORDS`);
    },
  });

  it("does not fail the request (new thread, customer message, admin reply) and reports one fixed message each time", async () => {
    const { h } = await setup({}, [ADMIN2.email], thrower());
    const created = await open(h);
    expect(created.status).toBe(201);
    const tid = created.json.id;
    expect(
      (await as(h, DANA, "POST", `/api/support/threads/${tid}/messages`, { body: "BODY-SECRET-WORDS" })).status,
    ).toBe(201);
    expect(
      (await as(h, OWNER, "POST", `/api/admin/support/${tid}/messages`, { body: "BODY-SECRET-WORDS" })).status,
    ).toBe(201);
    // 2 admins on each of the two customer messages, 1 customer on the reply
    expect(h.errors).toHaveLength(5);
    for (const e of h.errors) {
      expect((e as Error).message).toBe("support email failed");
      expect(JSON.stringify(e) + (e as Error).stack).not.toMatch(/SECRET|example\.com/);
    }
    const stored = await h.stores.support.get(tid);
    expect(stored!.entries.map((x) => x.kind)).toEqual(["customer", "customer", "reply"]);
  });

  it("the other recipients are still tried after one fails", async () => {
    const seen: string[] = [];
    const sender: EmailSender = {
      async send(m) {
        seen.push(m.to);
        if (m.to === OWNER.email) throw new Error("down");
      },
    };
    const { h } = await setup({}, [ADMIN2.email], sender);
    expect((await open(h)).status).toBe(201);
    expect(seen.sort()).toEqual([ADMIN2.email, OWNER.email]);
    expect(h.errors).toHaveLength(1);
  });

  it("a settings store that is down still tells the owner, and the failure is reported", async () => {
    const sender = createFakeEmailSender();
    const h = makeHarness({
      env: { OWNER_EMAIL: OWNER.email },
      email: sender,
      wrapStores: (s) => ({
        ...s,
        settings: {
          ...s.settings,
          get: async () => {
            throw new Error("settings down");
          },
        },
      }),
    });
    const r = await open(h);
    expect(r.status).toBe(201);
    expect(sender.sent.map((m) => m.to)).toEqual([OWNER.email]);
    expect(h.errors.length).toBeGreaterThan(0);
  });
});
