// Book engine: one project stage on a folder laid out like the storage area "books" (no Cosmos, no Azure).
//   runBookStage({ project, dir, stage, pages, cast, redo, note, capUsd, runId }, { config, env, log, onProgress, onChange, onCost, clients })
//     -> { status, changes, spentUsd }
// status is "done", "stopped: spend cap" or "failed". `changes` is a partial project the caller merges item by item;
// `onChange(change)` is called as soon as one item is finished (files written), before the next call starts.
// A redo run keeps <dir>/draft/redone.json ({ runId, keys }): items already redone in this run are not passed again
// after a retry or resume (the drawing functions redraw every named item while redo is true).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { textHash } from "../book-utils.mjs";
import { createClaude, createLedger, createPacer, loadConfig, SpendCapError } from "../family/lib.mjs";
import { drawColoring, drawPictures, drawSheets } from "./pictures.mjs";
import { proposeSetup, writeBookScenes } from "./setup.mjs";
import { suggestQuestions, writeDrafts, writeOutline } from "./text.mjs";

/** The book whose family details are built in: it never gets a profile. */
const BUILTIN_BOOK = "hanukkah";
const NEEDS_COVER = new Set(["setup", "sheets", "pictures", "coloring"]);

function readRedone(file, runId) {
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    if (saved.runId === runId && Array.isArray(saved.keys)) return new Set(saved.keys);
  } catch {
    // none yet
  }
  return new Set();
}

function writeRedone(file, runId, keys) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ runId, keys: [...keys] })}\n`);
  renameSync(tmp, file);
}

/** The cover (page 0) of a project that only has outline or upload pages (numbered from 1). */
function coverPage(title) {
  const page = { number: 0, title: title || "Cover", text: [], references: [] };
  return {
    ...page,
    source: "draft",
    approved: true,
    approvedHash: textHash(page),
    scene: null,
    image: null,
    coloring: null,
  };
}

const merged = (project, change) => ({ ...project, ...change });

/**
 * A plain reason for an item the image service could not or would not draw. Fixed sentences only: the provider's own
 * text never reaches the admin (it goes to the run log). Only our own unsafe-word message is read for the word.
 */
function plainReason({ outcome, message }) {
  const words = outcome === "refused" ? /^prompt has risky words: (.+)$/.exec(String(message ?? ""))?.[1] : null;
  if (words) return `Its description holds a word the image service refuses (${words}). Reword it and draw it again.`;
  if (outcome === "refused")
    return "The picture service refused this picture. Change the description or add a note, then draw it again.";
  if (outcome === "failed") return "The picture service did not answer. Try again later.";
  return "The picture service had an error. Try again later.";
}

/** The same for a page's questions. */
function questionsReason({ outcome }) {
  return outcome === "refused"
    ? "Claude declined to suggest questions for this page."
    : "Claude could not suggest questions for this page.";
}

export async function runBookStage(args, deps = {}) {
  const { stage, dir, note, redo = false, runId = "run" } = args;
  const config = deps.config ?? loadConfig(deps.env ?? process.env);
  const log = deps.log ?? (() => {});
  const capUsd = args.capUsd ?? Infinity;
  const ledger = createLedger({ dir: join(dir, "draft"), capUsd, capSetting: "capUsd" });
  // Every call is on the ledger (and calls.jsonl) as soon as it is made; the caller is told so it can save the cost entry.
  const record = ledger.record.bind(ledger);
  // The next call waits until the cost entry of the last one is stored (design rule 5).
  let pending = Promise.resolve();
  ledger.record = (entry) => {
    record(entry);
    pending = Promise.resolve(deps.onCost?.()).then(
      () => undefined,
      () => undefined,
    );
  };
  const afterCost =
    (fn) =>
    (...a) =>
      pending.then(() => fn(...a));
  const redoneFile = join(dir, "draft", "redone.json");
  const redone = redo ? readRedone(redoneFile, runId) : new Set();
  const changes = {};
  let project = { ...args.project, pages: [...(args.project.pages ?? [])], cast: [...(args.project.cast ?? [])] };

  const apply = (change) => {
    for (const [key, value] of Object.entries(change)) {
      if (Array.isArray(value) && (key === "pages" || key === "cast")) {
        changes[key] = [...(changes[key] ?? []), ...value];
        const idOf = key === "pages" ? "number" : "id";
        const list = [...project[key]];
        for (const item of value) {
          const at = list.findIndex((x) => x[idOf] === item[idOf]);
          if (at >= 0) list[at] = { ...list[at], ...item };
          else if (key === "pages" && item.number === 0) list.unshift(item);
          else list.push(item);
        }
        project = { ...project, [key]: list };
      } else {
        changes[key] = value;
        project = merged(project, { [key]: value });
      }
    }
  };
  // A finished item: remember it in this run (redo only), then hand the change to the caller.
  const emit = async (change) => {
    apply(change);
    if (redo) {
      for (const p of change.pages ?? []) redone.add(`page:${p.number}`);
      for (const c of change.cast ?? []) redone.add(`cast:${c.id}`);
      writeRedone(redoneFile, runId, redone);
    }
    await deps.onChange?.(change);
  };
  // The drawing functions call onItem without waiting; changes are queued in order.
  let queue = Promise.resolve();
  const onItem = (change) => {
    queue = queue.then(() => emit(change));
    queue.catch(() => undefined); // the failure is raised when the stage ends
  };
  const finish = async (status, refused = []) => {
    await queue;
    await pending;
    for (const x of refused)
      log(`${stage} ${x.page !== undefined ? `page ${x.page}` : `character ${x.castId}`}: ${x.outcome}: ${x.message}`);
    return {
      status,
      changes,
      spentUsd: ledger.spent(),
      refused: refused.map((x) => ({
        stage,
        ...(x.page !== undefined ? { page: x.page } : {}),
        ...(x.castId !== undefined ? { castId: x.castId } : {}),
        reason: stage === "questions" ? questionsReason(x) : plainReason(x),
      })),
    };
  };

  const rawClient = deps.clients?.client ?? createClaude(config.claude);
  const claudeClient = new Proxy(rawClient, {
    get(t, k) {
      if (k !== "messages") return Reflect.get(t, k);
      return new Proxy(t.messages, {
        get: (m, kk) => (kk === "create" ? afterCost(m.create.bind(m)) : Reflect.get(m, kk)),
      });
    },
  });
  const rawFetch = deps.clients?.fetchImpl ?? fetch;
  const ctx = {
    client: claudeClient,
    model: config.claude?.deployment,
    ledger,
    onProgress: deps.onProgress,
    log,
  };
  const drawDeps = {
    config,
    client: claudeClient,
    fetchImpl: afterCost(rawFetch),
    sleep: deps.clients?.sleep,
    ledger,
    pacer: deps.clients?.pacer ?? createPacer(config.rpm || Number(deps.env?.REQUESTS_PER_MINUTE) || 10),
    log,
    onItem,
  };
  const named = (list, prefix) => (redo && list?.length ? list.filter((x) => !redone.has(`${prefix}:${x}`)) : list);

  try {
    if (NEEDS_COVER.has(stage) && !project.pages.some((p) => p.number === 0)) {
      await emit({ pages: [coverPage(project.title)] });
    }
    const story = project.pages.filter((p) => p.number !== 0);

    if (stage === "outline") {
      const r = await writeOutline({ brief: project.brief, title: project.title }, ctx);
      if (r.items.length) await emit({ outline: r.items });
      return await finish(r.status);
    }

    if (stage === "drafts") {
      const outline = project.outline ?? [];
      const todo = outline.filter((o) => (args.pages?.length ? args.pages.includes(o.number) : true));
      for (const o of todo) {
        if (redo && redone.has(`page:${o.number}`)) continue;
        const r = await writeDrafts(
          { brief: project.brief, title: project.title, outline, pages: project.pages, only: [o.number], redo, note },
          ctx,
        );
        for (const d of r.items) {
          await emit({
            pages: [
              {
                number: d.number,
                title: d.title,
                text: d.text,
                references: d.references,
                ...(d.questions ? { questions: d.questions } : {}),
                source: "draft",
                approved: false,
                approvedHash: null,
              },
            ],
          });
        }
        if (r.status !== "done") return await finish(r.status);
      }
      return await finish("done");
    }

    if (stage === "questions") {
      const list = named(args.pages, "page");
      if (redo && args.pages?.length && list.length === 0) return await finish("done");
      // A change that could not be saved ends the run as in the other stages, not as a "failed" item.
      let saveError = null;
      const r = await suggestQuestions(
        {
          brief: project.brief,
          pages: project.pages,
          only: list,
          redo,
          note,
          onItem: async (item) => {
            try {
              await emit({ pages: [item] });
            } catch (e) {
              saveError = e;
              throw e;
            }
          },
        },
        ctx,
      );
      if (saveError) throw saveError;
      return await finish(r.status, r.refused);
    }

    if (stage === "setup") {
      if (!project.style || redo) {
        const r = await proposeSetup(
          { title: project.title, brief: project.brief, pages: story, builtinFamily: project.id === BUILTIN_BOOK },
          ctx,
        );
        const s = r.items[0];
        if (!s) return await finish(r.status);
        await emit({
          style: { imageStyle: s.imageStyle, coloringStyle: s.coloringStyle, promptRules: s.promptRules },
          glossary: s.glossary,
          ...(s.family ? { family: s.family } : {}),
          cast: s.cast.map((c) => ({ ...c, sheet: null, sheetApproved: false, previousSheet: null })),
        });
      }
      const only = named(args.pages, "page");
      if (redo && args.pages?.length && only.length === 0) return await finish("done");
      const r = await writeBookScenes(
        {
          title: project.title,
          pages: project.pages,
          style: project.style,
          cast: project.cast,
          only: only?.length ? only : null,
          redo,
        },
        { ...ctx, onProgress: deps.onProgress },
      );
      for (const item of r.items) {
        await emit({ pages: [{ number: item.number, scene: item.scene }] });
      }
      return await finish(r.status);
    }

    const picArgs = { project, dir, redo, note, capUsd: Infinity };
    let r;
    if (stage === "sheets") {
      const list = named(args.cast, "cast");
      if (redo && args.cast?.length && list.length === 0) return await finish("done");
      r = await drawSheets({ ...picArgs, cast: list }, drawDeps);
    } else if (stage === "pictures" || stage === "coloring") {
      const list = named(args.pages, "page");
      if (redo && args.pages?.length && list.length === 0) return await finish("done");
      const draw = stage === "pictures" ? drawPictures : drawColoring;
      r = await draw({ ...picArgs, pages: list }, drawDeps);
    } else {
      throw new Error(`unknown stage: ${stage}`);
    }
    return await finish(r.status, r.refused);
  } catch (e) {
    if (e instanceof SpendCapError || e?.code === "SPEND_CAP") return await finish("stopped: spend cap");
    await queue.catch(() => undefined);
    // What was finished is already saved; the caller decides whether to retry.
    e.partial = { status: "failed", changes, spentUsd: ledger.spent() };
    throw e;
  }
}
