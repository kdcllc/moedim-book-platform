import { existsSync, readdirSync, readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs script, no type declarations
const m = await import("../../scripts/engine/manuscript.mjs");
const { ManuscriptError, readBlocks, splitPages, manuscriptToPages, MAX_UPLOAD_BYTES } = m;

type Entry = { name: string; data: Buffer; deflate?: boolean; declared?: number };

/** A zip file in memory: local headers, central directory, end record. */
function zip(entries: Entry[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const body = e.deflate ? deflateRawSync(e.data) : e.data;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(e.deflate ? 8 : 0, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(e.deflate ? 8 : 0, 10);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(e.declared ?? e.data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(offset, 42);
    parts.push(local, name, body);
    central.push(cd, name);
    offset += 30 + name.length + body.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, end]);
}

type P = { text: string; style?: string; pageBefore?: boolean; pageAfter?: boolean };

function docx(paras: P[]): Buffer {
  const body = paras
    .map((p) => {
      const pr = `${p.style ? `<w:pStyle w:val="${p.style}"/>` : ""}${p.pageBefore ? "<w:pageBreakBefore/>" : ""}`;
      return `<w:p>${pr ? `<w:pPr>${pr}</w:pPr>` : ""}<w:r><w:t>${p.text}</w:t></w:r>${p.pageAfter ? '<w:r><w:br w:type="page"/></w:r>' : ""}</w:p>`;
    })
    .join("");
  const xml = `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`;
  return zip([{ name: "word/document.xml", data: Buffer.from(xml) }]);
}

function odt(paras: P[]): Buffer {
  const body = paras
    .map((p) => {
      const tag = p.style?.startsWith("Heading") ? "h" : "p";
      const style = p.pageBefore ? "Break" : (p.style ?? "Standard");
      return `<text:${tag} text:style-name="${style}">${p.text}</text:${tag}>`;
    })
    .join("");
  const xml =
    `<?xml version="1.0"?><office:document-content xmlns:office="o" xmlns:text="t" xmlns:style="s" xmlns:fo="f">` +
    `<office:automatic-styles><style:style style:name="Break" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles>` +
    `<office:body><office:text>${body}</office:text></office:body></office:document-content>`;
  return zip([{ name: "content.xml", data: Buffer.from(xml) }]);
}

const pagesOf = (blocks: unknown, opts = {}) => splitPages(blocks, opts).pages;

describe("readBlocks and splitPages: .docx", () => {
  it("makes every paragraph a page when there are no manual breaks", () => {
    const b = readBlocks(docx([{ text: "First page words." }, { text: "Second page words." }]), ".docx");
    const { pages, hasManualBreaks } = splitPages(b);
    expect(hasManualBreaks).toBe(false);
    expect(pages.map((p: { paras: string[] }) => p.paras)).toEqual([["First page words."], ["Second page words."]]);
  });

  it("splits only at page breaks when the document has them, keeping paragraphs together", () => {
    const b = readBlocks(
      docx([
        { text: "One a.", pageAfter: true },
        { text: "Two a." },
        { text: "Two b.", pageBefore: false },
        { text: "Three a.", pageBefore: true },
      ]),
      "docx",
    );
    const { pages, hasManualBreaks } = splitPages(b);
    expect(hasManualBreaks).toBe(true);
    expect(pages.map((p: { paras: string[] }) => p.paras)).toEqual([["One a."], ["Two a.", "Two b."], ["Three a."]]);
  });

  it("splits at a --- paragraph", () => {
    const b = readBlocks(docx([{ text: "Before." }, { text: "---" }, { text: "After." }]), ".docx");
    expect(pagesOf(b).map((p: { paras: string[] }) => p.paras)).toEqual([["Before."], ["After."]]);
  });

  it("makes a heading the title of its page and a Title paragraph the book title", () => {
    const b = readBlocks(
      docx([
        { text: "My Book", style: "Title" },
        { text: "The Start", style: "Heading1" },
        { text: "Words of the start." },
      ]),
      ".docx",
    );
    const r = splitPages(b);
    expect(r.bookTitle).toBe("My Book");
    expect(r.pages).toHaveLength(1);
    expect(r.pages[0].title).toBe("The Start");
    expect(r.pages[0].paras).toEqual(["Words of the start."]);
  });

  it("turns Q&A into the last page's questions", () => {
    const b = readBlocks(docx([{ text: "Story." }, { text: "Q&A:" }, { text: "Who?" }, { text: "Why?" }]), ".docx");
    const pages = pagesOf(b);
    expect(pages).toHaveLength(2);
    expect(pages[1].isQuestions).toBe(true);
    expect(pages[1].questions).toEqual(["Who?", "Why?"]);
  });

  it("splits one long paragraph at sentence ends into pages of at most about maxWords", () => {
    const sentence = (n: number) => `${Array.from({ length: 9 }, (_, i) => `w${n}x${i}`).join(" ")}.`;
    const text = Array.from({ length: 8 }, (_, i) => sentence(i).replace(/^w/, "W")).join(" ");
    const pages = pagesOf(readBlocks(docx([{ text }]), ".docx"), { maxWords: 30 });
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.map((p: { paras: string[] }) => p.paras[0]).join(" ")).toBe(text);
    for (const p of pages) expect(p.paras[0].split(" ").length).toBeLessThanOrEqual(45);
  });

  it("ignores deleted text and decodes entities", () => {
    const xml = `<w:document><w:body><w:p><w:r><w:t>Tom &amp; Jerry</w:t></w:r><w:del><w:r><w:t>GONE</w:t></w:r></w:del></w:p></w:body></w:document>`;
    const b = readBlocks(zip([{ name: "word/document.xml", data: Buffer.from(xml) }]), ".docx");
    expect(b.map((x: { text: string }) => x.text)).toEqual(["Tom & Jerry"]);
  });
});

describe("readBlocks: .odt", () => {
  it("reads paragraphs, headings and a style's page break", () => {
    const b = readBlocks(
      odt([{ text: "The Start", style: "Heading1" }, { text: "Words one." }, { text: "Words two.", pageBefore: true }]),
      ".ODT",
    );
    const { pages, hasManualBreaks } = splitPages(b);
    expect(hasManualBreaks).toBe(true);
    expect(pages.map((p: { title: string | null; paras: string[] }) => [p.title, p.paras])).toEqual([
      ["The Start", ["Words one."]],
      [null, ["Words two."]],
    ]);
  });
});

describe("character references", () => {
  it("turns a number past U+10FFFF, zero or a surrogate into U+FFFD, decimal and hex, without throwing", () => {
    const xml = `<w:document><w:body><w:p><w:r><w:t>a&#99999999;b&#x110000;c&#0;d&#xD800;e&#55357;f&#65;g&#x42;</w:t></w:r></w:p></w:body></w:document>`;
    const b = readBlocks(zip([{ name: "word/document.xml", data: Buffer.from(xml) }]), ".docx");
    expect(b[0].text).toBe("a\uFFFDb\uFFFDc\uFFFDd\uFFFDe\uFFFDfAgB");
  });
});

describe("manuscriptToPages", () => {
  it("numbers pages from startAt and marks them as uploaded", () => {
    const r = manuscriptToPages(
      docx([{ text: "Story A." }, { text: "Story B." }, { text: "Questions" }, { text: "Why?" }]),
      ".docx",
    );
    expect(r.pages.map((p: { number: number; source: string }) => [p.number, p.source])).toEqual([
      [1, "upload"],
      [2, "upload"],
      [3, "upload"],
    ]);
    expect(r.pages[2]).toMatchObject({ title: "Q&A", text: [], questions: ["Why?"] });
    expect(manuscriptToPages(docx([{ text: "Only." }]), ".docx", { startAt: 5 }).pages[0].number).toBe(5);
  });
});

describe("a file that cannot be read", () => {
  const fails = (fn: () => unknown, code: string, status?: number) => {
    try {
      fn();
    } catch (e) {
      expect(e).toBeInstanceOf(ManuscriptError);
      expect((e as { code: string }).code).toBe(code);
      if (status) expect((e as { status: number }).status).toBe(status);
      expect((e as Error).message).toMatch(/[a-z]{3}/);
      return;
    }
    throw new Error("expected a ManuscriptError");
  };

  it("names a file that is not a zip", () => {
    fails(() => readBlocks(Buffer.from("just some plain text, not a document at all"), ".docx"), "NOT_ZIP");
  });
  it("names an empty file", () => {
    fails(() => readBlocks(Buffer.alloc(0), ".odt"), "EMPTY");
  });
  it("names the wrong type, by extension and by content", () => {
    fails(() => readBlocks(docx([{ text: "x" }]), ".pdf"), "WRONG_TYPE", 415);
    fails(() => readBlocks(docx([{ text: "x" }]), ".odt"), "WRONG_TYPE");
    fails(() => readBlocks(odt([{ text: "x" }]), ".docx"), "WRONG_TYPE");
  });
  it("names an upload over 5 MB with status 413", () => {
    expect(MAX_UPLOAD_BYTES).toBe(5 * 1024 * 1024);
    fails(() => readBlocks(Buffer.alloc(MAX_UPLOAD_BYTES + 1), ".docx"), "TOO_BIG", 413);
    expect(() => readBlocks(docx([{ text: "x" }]), ".docx", { maxBytes: 100000 })).not.toThrow();
  });
  it("stops a zip that unpacks past 50 MB, by its declared size and without inflating it", () => {
    const bomb = zip([{ name: "word/document.xml", data: Buffer.alloc(60 * 1024 * 1024), deflate: true }]);
    expect(bomb.length).toBeLessThan(MAX_UPLOAD_BYTES);
    fails(() => readBlocks(bomb, ".docx"), "TOO_BIG", 413);
  });
  it("stops a zip whose header declares more than 50 MB even though its data is small", () => {
    const big = zip([
      { name: "word/document.xml", data: Buffer.from("<w:p/>"), deflate: true, declared: 60 * 1024 * 1024 },
    ]);
    fails(() => readBlocks(big, ".docx"), "TOO_BIG", 413);
  });
  it("stops a zip whose header claims a small size but inflates past the limit", () => {
    const liar = zip([{ name: "word/document.xml", data: Buffer.alloc(200000), deflate: true, declared: 10 }]);
    fails(() => readBlocks(liar, ".docx", { maxUnpacked: 100000 }), "TOO_BIG", 413);
  });
  it("counts real bytes: several entries declaring size 0 that pass the limit together are stopped", () => {
    const e = (n: string) => ({ name: n, data: Buffer.alloc(60000), deflate: true, declared: 0 });
    const liar = zip([e("a.xml"), e("b.xml"), e("word/document.xml")]);
    fails(() => readBlocks(liar, ".docx", { maxUnpacked: 100000 }), "TOO_BIG", 413);
  });
  it("refuses an absurd number of entries", () => {
    const many = zip(Array.from({ length: 1001 }, (_, i) => ({ name: `f${i}`, data: Buffer.from("x") })));
    fails(() => readBlocks(many, ".docx"), "TOO_BIG", 413);
  });
  it("names a damaged zip", () => {
    const good = docx([{ text: "x" }]);
    const bad = Buffer.from(good);
    bad.writeUInt32LE(0xfffffff0, bad.length - 22 + 16); // central directory offset beyond the file
    fails(() => readBlocks(bad, ".docx"), "DAMAGED");
  });
  it("names a document with no story text", () => {
    fails(() => manuscriptToPages(docx([{ text: "" }]), ".docx"), "NO_TEXT");
  });
});

describe("an upload is split to what the admin can save, never cut", () => {
  const sentence = "The lamp burned all night long. ";
  const words = (t: string) => t.split(/\s+/).filter(Boolean);

  it("keeps every word of long paragraphs and of more than six questions, in order", () => {
    const long = sentence.repeat(120).trim();
    const questions = Array.from({ length: 8 }, (_, i) => `Question ${i} is here?`);
    const manyParas = Array.from({ length: 21 }, (_, i) => `Paragraph ${i}.`);
    const r = manuscriptToPages(
      docx([
        { text: long, pageBefore: true },
        ...manyParas.map((text) => ({ text })),
        { text: "Questions", pageBefore: true },
        ...questions.map((text) => ({ text })),
      ]),
      ".docx",
    );
    const pages = r.pages as Array<{ text: string[]; questions?: string[] }>;
    for (const p of pages) {
      expect(p.text.length).toBeLessThanOrEqual(20);
      for (const t of p.text) expect(t.length).toBeLessThanOrEqual(2000);
      expect((p.questions ?? []).length).toBeLessThanOrEqual(6);
    }
    expect(words(pages.flatMap((p) => p.text).join(" "))).toEqual(words([long, ...manyParas].join(" ")));
    expect(pages.flatMap((p) => p.questions ?? [])).toEqual(questions);
    expect(pages.length).toBeGreaterThan(2);
  });

  it("refuses a title over 120 characters and a question over 300, naming the page and quoting it", () => {
    const title = `Judah and his brothers ${"x".repeat(120)}`;
    expect(() => manuscriptToPages(docx([{ text: title, style: "Heading1" }, { text: "Story." }]), ".docx")).toThrow(
      `Page 1: the title "${title}…" is too long (120 characters at most). Shorten it in your document and upload it again.`,
    );
    const question = `Why did the oil last ${"y".repeat(300)}`;
    let err: { status?: number; message?: string } = {};
    try {
      manuscriptToPages(docx([{ text: "Story." }, { text: "Questions" }, { text: question }]), ".docx");
    } catch (e) {
      err = e as { status?: number; message?: string };
    }
    expect(err.status).toBe(400);
    expect(err.message).toContain('Page 2: the question "Why did the oil last');
    expect(err.message).toContain("(300 characters at most)");
  });

  it("refuses more pages than a book can hold", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ text: `Page ${i}.`, pageBefore: true }));
    expect(() => manuscriptToPages(docx(many), ".docx")).toThrow(/39 story pages at most/);
  });

  const storyFile = ["story", "story/books/hanukkah"]
    .flatMap((d) => (existsSync(d) ? readdirSync(d).map((f) => `${d}/${f}`) : []))
    .find((f) => /\.(odt|docx)$/i.test(f));
  it.skipIf(!storyFile)("the repo's own story document imports as it did before the limits", () => {
    const bytes = readFileSync(storyFile ?? "");
    const ext = (storyFile ?? "").toLowerCase().endsWith(".odt") ? ".odt" : ".docx";
    const old = splitPages(readBlocks(bytes, ext), { maxWords: 90 }).pages.map(
      (p: { title: string | null; paras: string[]; questions: string[]; isQuestions: boolean }, i: number) => ({
        number: 1 + i,
        title: p.title ?? (p.isQuestions ? "Q&A" : ""),
        text: p.paras,
        references: [],
        ...(p.isQuestions ? { questions: p.questions } : {}),
        source: "upload",
      }),
    );
    expect(manuscriptToPages(bytes, ext).pages).toEqual(old);
  });
});
