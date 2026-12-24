// Book engine, text stages: the outline of a new book, the words of each page and the reader questions of a page.
// Plain Node, no Azure. Every function takes its clients and its ledger (the context `ctx`), checks the
// spend cap before each call (callClaudeJson reserves first), reports progress, and returns the items it
// finished when a later one fails or the cap is reached.
//
//   ctx = { client, model, ledger, onProgress?, log? }
//   client: a Foundry client (createClaude); model: the deployment name; ledger: createLedger(...).
//
// Results are { status, items, error, spentUsd }; status is "done", "stopped: spend cap" or "failed".
// Design rule 10: the prompts forbid quoting a Bible translation, and any admin or uploaded text is sent
// wrapped and labelled as data (asData), never as instructions.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { callClaudeJson, SpendCapError } from "../family/lib.mjs";

const PROMPT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "prompts", "engine");

/** Reads prompts/engine/<name>.md (first line "version: <n>") and fills {{NAME}} placeholders from `vars`. */
export function loadEnginePrompt(name, vars = {}) {
  const file = join(PROMPT_DIR, `${name}.md`);
  if (!existsSync(file)) throw new Error(`prompt file not found: ${file}`);
  const raw = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const nl = raw.indexOf("\n");
  if (!/^version:\s*\d+\s*$/.test(nl < 0 ? raw : raw.slice(0, nl)))
    throw new Error(`prompt file ${file} must start with "version: <n>"`);
  const text = (nl < 0 ? "" : raw.slice(nl + 1)).replace(/^\n+/, "");
  return text.replace(/\{\{([A-Za-z]+)\}\}/g, (_, k) => vars[k] ?? "");
}

/** Wraps text that came from a person or a file as labelled data. A closing tag inside it cannot end the wrapper. */
export function asData(label, text) {
  const safe = String(text ?? "").replace(/<(\/?)data\b/gi, "<$1 data");
  return `<data label="${label}">\n${safe}\n</data>`;
}

/** A plain-words message for an error that ends a run. */
function plainError(e) {
  const m = String(e?.message ?? e);
  return m.length > 400 ? `${m.slice(0, 400)}...` : m;
}

/**
 * Runs `doOne` over `items` in order. Stops at the first error and returns what was finished.
 * doOne(item) returns the finished item. Progress is reported after each finished item.
 */
export async function runItems(ctx, stage, items, doOne, keyOf = (i) => i) {
  const start = ctx.ledger.spent();
  const done = [];
  let status = "done";
  let error = null;
  for (const item of items) {
    try {
      done.push(await doOne(item));
    } catch (e) {
      status = e instanceof SpendCapError || e?.code === "SPEND_CAP" ? "stopped: spend cap" : "failed";
      error = plainError(e);
      ctx.log?.(`${stage}: ${keyOf(item)} stopped (${error})`);
      break;
    }
    ctx.onProgress?.({ stage, item: keyOf(item), done: done.length, total: items.length });
  }
  return { status, items: done, error, spentUsd: ctx.ledger.spent() - start };
}

/**
 * callClaudeJson, then a check in code the schema cannot express. A failed check is asked again once, with
 * the problems named; a second failure throws an error with code INVALID_JSON.
 */
export async function askChecked(ctx, args, check) {
  const first = await callClaudeJson({ client: ctx.client, model: ctx.model, ledger: ctx.ledger, ...args });
  const problems = check(first);
  if (!problems.length) return first;
  const again = await callClaudeJson({
    client: ctx.client,
    model: ctx.model,
    ledger: ctx.ledger,
    ...args,
    content: `${args.content}\n\nYour earlier answer had these problems: ${problems.join("; ")}. Answer again, fixing them.`,
  });
  const still = check(again);
  if (still.length) {
    const e = new Error(`the model's answer was not usable (${still.join("; ")})`);
    e.code = "INVALID_JSON";
    throw e;
  }
  return again;
}

const briefText = (brief) =>
  [
    `Topic: ${brief.topic ?? ""}`,
    `Scripture passages: ${brief.passages ?? ""}`,
    `Ages: ${brief.ages ?? ""}`,
    `Pages: ${brief.pageCount ?? ""}`,
    `Key message: ${brief.keyMessage ?? ""}`,
    `Notes: ${brief.notes ?? ""}`,
  ].join("\n");

const REFERENCES = { type: "array", maxItems: 12, items: { type: "string", maxLength: 80 } };

/** The shape of the answer to the outline call; every limit is at most the API's. */
export const outlineSchema = (n) => ({
  type: "object",
  required: ["outline"],
  properties: {
    outline: {
      type: "array",
      minItems: n,
      maxItems: n,
      items: {
        type: "object",
        required: ["title", "summary", "references"],
        properties: {
          title: { type: "string", minLength: 1, maxLength: 60 },
          summary: { type: "string", minLength: 1, maxLength: 600 },
          references: REFERENCES,
        },
      },
    },
  },
});

/** The shape of the answer to one page draft; every limit is at most the API's. */
export const draftSchema = (isLast) => {
  const props = {
    text: { type: "array", minItems: 1, maxItems: 20, items: { type: "string", minLength: 1, maxLength: 2000 } },
    references: REFERENCES,
  };
  if (isLast)
    props.questions = {
      type: "array",
      minItems: 2,
      maxItems: 6,
      items: { type: "string", minLength: 1, maxLength: 300 },
    };
  return { type: "object", required: Object.keys(props), properties: props };
};

/**
 * The outline of a new book: one entry per story page (the cover is not outlined), numbered from `startAt`.
 * `brief` is { topic, passages, ages, pageCount, keyMessage, notes }.
 * Returns { status, items: [{ number, title, summary, references }], error, spentUsd }.
 */
export async function writeOutline({ brief, title = "", startAt = 1 }, ctx) {
  const n = Number(brief?.pageCount);
  const schema = outlineSchema(n);
  const system = loadEnginePrompt("outline").trim();
  const content =
    `Plan the outline of this book of exactly ${n} story pages.\n\n` +
    `${asData("book title", title)}\n\n${asData("brief written by the author", briefText(brief ?? {}))}`;
  const run = await runItems(
    ctx,
    "outline",
    [1],
    async () => {
      const ans = await callClaudeJson({
        client: ctx.client,
        model: ctx.model,
        ledger: ctx.ledger,
        system,
        content,
        schema,
        script: "engine-text",
        step: "outline",
      });
      return ans.outline.map((o, i) => ({
        number: startAt + i,
        title: o.title.trim(),
        summary: o.summary.trim(),
        references: o.references,
      }));
    },
    () => "outline",
  );
  return { ...run, items: run.items[0] ?? [] };
}

const pageText = (p) => [...(p?.text ?? []), ...(p?.questions ?? [])].join("\n");

/**
 * Drafts the words of the outlined pages, one call each, in order.
 *   brief, title, outline [{ number, title, summary, references }], pages (the pages so far, with their words),
 *   only (page numbers; absent = every page with no words yet), redo (also pages that have words, when named
 *   in `only`), note (the admin's note, applied to each page drafted).
 * The neighbouring pages are read from `pages` plus what this run has finished. The last outlined page also
 * gets questions. Returns { status, items: [{ number, title, text, references, questions? }], error, spentUsd };
 * a page that already has words is skipped, so a run can be resumed.
 */
export async function writeDrafts(
  { brief, title = "", outline, pages = [], only = null, redo = false, note = "" },
  ctx,
) {
  const lastNumber = Math.max(...outline.map((o) => o.number));
  const have = new Map(pages.map((p) => [p.number, p]));
  const wanted = outline.filter((o) => {
    if (only && !only.includes(o.number)) return false;
    return redo && only ? true : !pageText(have.get(o.number)).trim();
  });
  const outlineText = outline
    .map((o) => `[Page ${o.number}] ${o.title}: ${o.summary} (${(o.references ?? []).join(", ")})`)
    .join("\n");
  const system = loadEnginePrompt("drafts").trim();

  return runItems(
    ctx,
    "drafts",
    wanted,
    async (o) => {
      const isLast = o.number === lastNumber;
      const schema = draftSchema(isLast);
      const idx = outline.indexOf(o);
      const prev = outline[idx - 1];
      const next = outline[idx + 1];
      const prevWords = prev ? pageText(have.get(prev.number)) : "";
      const nextWords = next ? pageText(have.get(next.number)) : "";
      const content =
        `${asData("book title", title)}\n\n${asData("brief written by the author", briefText(brief ?? {}))}\n\n` +
        `${asData("the whole outline", outlineText)}\n\n` +
        `${asData("previous page words", prevWords || "(none: this is the first page)")}\n\n` +
        `${asData("next page words", nextWords || (next ? `(not written yet) ${next.summary}` : "(none: this is the last page)"))}\n\n` +
        (note ? `${asData("note from the author for this page", note)}\n\n` : "") +
        `${asData(`outline entry of page ${o.number}`, `${o.title}. ${o.summary}`)}\nWrite page ${o.number}.` +
        (isLast ? "\nThis is the last page: also write the questions." : "");
      const ans = await askChecked(
        ctx,
        { system, content, schema, script: "engine-text", step: `draft-${o.number}` },
        (a) => {
          const out = [];
          if (a.text.every((t) => !t.trim())) out.push("the page has no words");
          if (!isLast && "questions" in a) out.push("only the last page has questions");
          return out;
        },
      );
      const done = {
        number: o.number,
        title: o.title,
        text: ans.text.map((t) => t.trim()).filter(Boolean),
        references: ans.references,
        ...(isLast ? { questions: ans.questions.map((q) => q.trim()).filter(Boolean) } : {}),
      };
      have.set(o.number, { ...have.get(o.number), ...done });
      return done;
    },
    (o) => o.number,
  );
}

/** The answer to one page's questions. How many there are is checked in code, so a wrong count is asked again once. */
const questionsSchema = {
  type: "object",
  required: ["questions"],
  properties: { questions: { type: "array", items: { type: "string", maxLength: 300 } } },
};

const trimmed = (list) => (list ?? []).map((t) => t.trim()).filter(Boolean);

/** The errors that concern one page's answer only; the other pages go on. */
const PAGE_ERRORS = new Set(["INVALID_JSON", "CUT_OFF", "CLAUDE_REFUSED"]);

/**
 * Writes one or two reader questions for story pages, one call each, in order. The cover (page 0) and pages without
 * words never get any.
 *   brief, pages (the whole book), only (page numbers; absent = every page with no questions),
 *   redo (also named pages that have questions), note (the admin's note, applied to each page),
 *   onItem (awaited with each finished { number, questions }, before the next call).
 * Returns { status, items: [{ number, questions }], refused: [{ page, outcome, message }], error, spentUsd }.
 */
export async function suggestQuestions(
  { brief, pages = [], only = null, redo = false, note = "", onItem = null },
  ctx,
) {
  const wanted = pages.filter((p) => {
    if (p.number === 0 || !trimmed(p.text).length) return false;
    if (only?.length) return only.includes(p.number) && (redo || !trimmed(p.questions).length);
    return !trimmed(p.questions).length;
  });
  const system = loadEnginePrompt("questions").trim();
  const words = (p) => trimmed(p?.text).join("\n");
  const refused = [];

  const run = await runItems(
    ctx,
    "questions",
    wanted,
    async (p) => {
      const idx = pages.indexOf(p);
      const content =
        (brief?.ages ? `${asData("ages of the readers", brief.ages)}\n\n` : "") +
        `${asData("previous page words", words(pages[idx - 1]) || "(none)")}\n\n` +
        `${asData("next page words", words(pages[idx + 1]) || "(none)")}\n\n` +
        (note ? `${asData("note from the author for this page", note)}\n\n` : "") +
        `${asData(`title of page ${p.number}`, p.title)}\n\n` +
        `${asData(`words of page ${p.number}`, words(p))}\nWrite the questions for page ${p.number}.`;
      let ans;
      try {
        ans = await askChecked(
          ctx,
          { system, content, schema: questionsSchema, script: "engine-text", step: `questions-${p.number}` },
          (a) => {
            const n = trimmed(a.questions).length;
            return n >= 1 && n <= 2 ? [] : [`there must be 1 or 2 questions, not ${n}`];
          },
        );
      } catch (e) {
        if (!PAGE_ERRORS.has(e?.code)) throw e;
        refused.push({
          page: p.number,
          outcome: e.code === "CLAUDE_REFUSED" ? "refused" : "invalid",
          message: plainError(e),
        });
        return null;
      }
      const done = { number: p.number, questions: trimmed(ans.questions) };
      await onItem?.(done);
      return done;
    },
    (p) => p.number,
  );
  return { ...run, items: run.items.filter(Boolean), refused };
}
