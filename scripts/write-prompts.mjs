#!/usr/bin/env node
// Writes the picture scene for each page with Claude on your Microsoft Foundry resource
// (@anthropic-ai/foundry-sdk). "npm run book" runs this automatically after rebuilding book.json.
//
// Usage:
//   npm run prompts                     # pages that need it (see below)
//   npm run prompts -- --dry-run        # list those pages, call nothing
//   npm run prompts -- --review         # ask the model to check EVERY page's scene against its text
//   npm run prompts -- --pages 4,13     # write new scenes for these pages, even if they look fine
//
// Which pages need it
//   - NEW pages: no scene yet, or a placeholder title ("Long, long ago, before…").
//   - EDITED pages: the words changed since the scene was written. The model first checks
//     whether the old scene still fits. If it does, everything is kept. If not, it writes a new
//     scene, and the page gets new picture file names so "npm run images" makes a new picture.
//   Pages whose words have not changed are left alone.
//
// For each page the model gets: the whole story (for context), the page's words, the list of
// characters and places ("cast"), the scenes on the pages around it, and the rules in
// book.json "promptRules". It returns a title, a scene, a one-sentence description (alt) and
// the cast ids that appear. The script checks the answer (known cast ids, length, risky words)
// and asks again once if something is wrong.
//
// Settings (environment variables, or a .env file in the project folder):
//   ANTHROPIC_FOUNDRY_API_KEY   the Foundry resource key (AZURE_IMAGE_API_KEY is used if this is not set)
//   ANTHROPIC_FOUNDRY_RESOURCE  resource name, required unless ANTHROPIC_FOUNDRY_BASE_URL is set
//                               (calls https://<resource>.services.ai.azure.com/anthropic/)
//   ANTHROPIC_FOUNDRY_BASE_URL  the full base URL instead of the resource name
//   AZURE_CHAT_DEPLOYMENT       Claude deployment name, default claude-opus-5-5-fast
//   AZURE_CHAT_FALLBACK_DEPLOYMENT  optional second deployment (e.g. claude-opus-4-8), tried
//                               when the first declines a page or stays busy

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import AnthropicFoundry from "@anthropic-ai/foundry-sdk";
import { bookPaths, parseBookArg } from "./book-paths.mjs";
import { freshFileName, headerComment, loadDotEnv, RISKY_WORDS, textHash } from "./book-utils.mjs";

const PLACEHOLDER = /…$/;

/** Runs the prompt writer. Returns { changed, failed, skippedReason }. */
export async function writePrompts({
  book: bookArg = "public/book/book.json", // a book id, or the path of a book.json
  data = null,
  pages: only = null,
  review = false,
  dryRun = false,
  log = console.log,
} = {}) {
  loadDotEnv();
  // data: the book already in memory (build-book passes it, so a dry run checks the rebuilt pages).
  // A book id resolves through book-paths.mjs; a path keeps the old behaviour (pictures in ../../images).
  const parsed = parseBookArg(bookArg);
  const paths = parsed.id ? bookPaths(".", parsed.id) : null;
  const bookPath = paths ? paths.bookFile : parsed.path;
  const book = data ?? JSON.parse(readFileSync(bookPath, "utf8"));
  // File names in book.json are relative to the book's own folder: "images/…" and "coloring/…" for every book.
  const publicDir = paths ? resolve(paths.publicDir) : resolve(bookPath, "..", "..");
  const story = book.pages.filter((p) => p.number !== 0);

  // Decide what each page needs.
  const jobs = [];
  let stamped = 0;
  for (const p of story) {
    const hash = textHash(p);
    const hasScene = Boolean(p.image?.prompt?.trim());
    const asked = only?.includes(p.number);
    if (asked) jobs.push({ p, mode: "write", why: "you asked" });
    else if (!hasScene || PLACEHOLDER.test(p.title ?? "")) jobs.push({ p, mode: "write", why: "new page" });
    else if (p.image.forText && p.image.forText !== hash) jobs.push({ p, mode: "check", why: "words changed" });
    else if (review) jobs.push({ p, mode: "check", why: "review" });
    else if (!p.image.forText) {
      p.image.forText = hash;
      stamped++;
    } // a scene written by hand: trust it
  }

  if (!jobs.length) {
    if (stamped && !dryRun) writeFileSync(bookPath, JSON.stringify(book, null, 2) + "\n");
    log("Picture scenes: every page is up to date.");
    return { changed: 0, failed: 0 };
  }
  log(
    `Picture scenes to ${review ? "check" : "write or check"}: ${jobs.map((j) => `${j.p.number} (${j.why})`).join(", ")}`,
  );
  if (dryRun) {
    log("Dry run: no model called.");
    return { changed: 0, failed: 0 };
  }

  const apiKey = process.env.ANTHROPIC_FOUNDRY_API_KEY || process.env.AZURE_IMAGE_API_KEY;
  if (!apiKey) {
    log(
      "\nNot writing scenes: ANTHROPIC_FOUNDRY_API_KEY (or AZURE_IMAGE_API_KEY) is not set (AZURE_API_KEY is no longer read: rename that line in .env to AZURE_IMAGE_API_KEY).",
    );
    log("Put it in a .env file in the project folder (see .env.example), then run: npm run prompts");
    return { changed: 0, failed: 0, skippedReason: "not configured" };
  }
  const rawBaseURL = process.env.ANTHROPIC_FOUNDRY_BASE_URL;
  const baseURL = rawBaseURL && !rawBaseURL.includes("<your-") ? rawBaseURL : undefined;
  if (
    !baseURL &&
    (!process.env.ANTHROPIC_FOUNDRY_RESOURCE || process.env.ANTHROPIC_FOUNDRY_RESOURCE.includes("<your-"))
  ) {
    log(
      "\nNot writing scenes: ANTHROPIC_FOUNDRY_RESOURCE (the Foundry resource name) or ANTHROPIC_FOUNDRY_BASE_URL is not set.",
    );
    log("Put it in a .env file in the project folder (see .env.example), then run: npm run prompts");
    return { changed: 0, failed: 0, skippedReason: "not configured" };
  }
  const cfg = {
    // resource and baseURL are mutually exclusive: pass exactly one.
    client: new AnthropicFoundry({
      apiKey,
      ...(baseURL ? { baseURL } : { resource: process.env.ANTHROPIC_FOUNDRY_RESOURCE }),
      maxRetries: 4, // the SDK retries 429, 5xx and connection errors with backoff
      timeout: 180_000,
    }),
    deployment: process.env.AZURE_CHAT_DEPLOYMENT || "claude-opus-5-5-fast",
    fallback: process.env.AZURE_CHAT_FALLBACK_DEPLOYMENT || null,
  };
  const keyFrom = process.env.ANTHROPIC_FOUNDRY_API_KEY ? "ANTHROPIC_FOUNDRY_API_KEY" : "AZURE_IMAGE_API_KEY";
  log(`Scene writer: ${cfg.deployment}${cfg.fallback ? ` (falls back to ${cfg.fallback})` : ""}, key from ${keyFrom}`);

  // Files already in use, so new names never collide.
  const taken = new Set(book.pages.flatMap((p) => [p.image?.file, p.coloring?.file]).filter(Boolean));
  const castIds = Object.keys(book.cast ?? {});
  let changed = 0,
    failed = 0;
  const newScenes = [];

  for (const job of jobs) {
    const { p } = job;
    process.stdout.write(
      `  page ${String(p.number).padStart(2)}  ${job.mode === "check" ? "checking" : "writing "} ... `,
    );
    let answer;
    try {
      answer = await askModel(cfg, book, p, job.mode, castIds);
    } catch (e) {
      failed++;
      log(`FAILED: ${e.message}`);
      if (e.fatal) {
        log(
          "Stopping: check the key (it must belong to the Foundry resource), ANTHROPIC_FOUNDRY_RESOURCE and AZURE_CHAT_DEPLOYMENT.",
        );
        break;
      }
      continue;
    }

    const hash = textHash(p);
    if (job.mode === "check" && answer.fits) {
      p.image.forText = hash;
      changed++;
      log(`still fits, kept "${p.title}"`);
      continue;
    }
    const hadPicture = Boolean(p.image?.prompt?.trim());
    const tag = `${hash}-${Date.now()}`; // one tag, so the picture and coloring page share a name
    p.title = answer.title;
    p.image = {
      file: hadPicture
        ? freshFileName("images", p.number, tag, "jpg", taken, publicDir)
        : p.image?.file || freshFileName("images", p.number, tag, "jpg", taken, publicDir),
      alt: answer.alt,
      cast: answer.cast,
      prompt: answer.prompt,
      forText: hash,
    };
    if (hadPicture || !p.coloring?.file)
      p.coloring = { file: freshFileName("coloring", p.number, tag, "png", taken, publicDir) };
    changed++;
    newScenes.push(p.number);
    log(`${job.mode === "check" ? "did not fit, " : ""}new scene "${answer.title}"`);
    log(`        ${answer.prompt.replace(/\s+/g, " ").slice(0, 160)}...`);
  }

  writeFileSync(bookPath, JSON.stringify(book, null, 2) + "\n");
  log(`\nPicture scenes: ${changed} done${failed ? `, ${failed} failed (run "npm run prompts" again)` : ""}.`);
  if (newScenes.length) {
    log(`Read the new scenes in book.json (pages ${newScenes.join(", ")}), then make their pictures:`);
    log(`  npm run images -- --pages ${newScenes.join(",")}`);
  }
  return { changed, failed };
}

// ---------------------------------------------------------------- the model call

async function askModel(cfg, book, page, mode, castIds) {
  const { system, messages } = buildMessages(book, page, mode, castIds);
  let problems = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (problems)
      messages.push({
        role: "user",
        content: `Your answer had these problems: ${problems.join("; ")}. Answer again, fixing them.`,
      });
    const raw = await chat(cfg, system, messages, castIds);
    let ans;
    try {
      ans = JSON.parse(raw);
    } catch {
      problems = ["the answer was not valid JSON"];
      messages.push({ role: "assistant", content: raw });
      continue;
    }
    ans = normalize(ans, castIds);
    problems = check(ans, mode);
    if (!problems.length) return ans;
    messages.push({ role: "assistant", content: raw });
  }
  throw new Error(`the model's answer was not usable (${problems.join("; ")})`);
}

function normalize(a, castIds) {
  return {
    fits: a.fits === true,
    title: String(a.title ?? "").trim(),
    alt: String(a.alt ?? "").trim(),
    cast: [...new Set((Array.isArray(a.cast) ? a.cast : []).filter((id) => castIds.includes(id)))],
    prompt: String(a.prompt ?? "").trim(),
    reason: String(a.reason ?? "").trim(),
  };
}

function check(a, mode) {
  if (mode === "check" && a.fits) return [];
  const out = [];
  if (!a.title || a.title.length > 50) out.push("the title must be 1 to 50 characters");
  if (!a.alt || a.alt.length > 200) out.push("alt must be one short sentence");
  if (a.prompt.length < 150) out.push("the scene is too short; describe it in 60 to 140 words");
  if (a.prompt.length > 1600) out.push("the scene is too long; use at most 140 words");
  const risky = RISKY_WORDS.filter((r) => r.test(a.prompt) || r.test(a.alt)).map((r) => r.source.replace(/\\b/g, ""));
  if (risky.length) out.push(`do not use the words: ${risky.join(", ")}`);
  if (/\b(STYLE:|watercolor)\b/i.test(a.prompt)) out.push("do not describe the art style; it is added automatically");
  return out;
}

function buildMessages(book, page, mode, castIds) {
  const rules = (book.promptRules ?? []).map((r) => `- ${r}`).join("\n");
  const cast = castIds.map((id) => `- ${id}: ${book.cast[id]}`).join("\n");
  const pages = book.pages.filter((p) => p.number !== 0);
  const storyText = pages
    .map((p) => `[Page ${p.number}] ${[...(p.text ?? []), ...(p.questions ?? [])].join(" ")}`)
    .join("\n");
  const near =
    pages
      .filter((p) => p.number !== page.number && Math.abs(p.number - page.number) <= 2 && p.image?.prompt)
      .map((p) => `[Page ${p.number}] ${p.title}: ${p.image.prompt}`)
      .join("\n") || "(none yet)";

  const system =
    `You write picture scenes for "${book.title}", an illustrated children's book. ` +
    `Each page has one watercolor picture. You describe what the picture shows; the art style and the full descriptions ` +
    `of recurring characters and places are added to your scene automatically, so do not repeat them.\n\n` +
    `RULES\n${rules}\n\nRECURRING CHARACTERS AND PLACES (cast ids you may use)\n${cast}\n\n` +
    `Answer with JSON only, with these fields:\n` +
    `- fits: ${mode === "check" ? "true if the CURRENT scene still fits the page's words well, otherwise false" : "always false"}\n` +
    `- title: the page title (2 to 5 words, Title Case)\n` +
    `- alt: one sentence describing the picture for someone who cannot see it (under 25 words)\n` +
    `- cast: the cast ids that appear in the scene\n` +
    `- prompt: the scene, 60 to 140 words, present tense, concrete: who is where, doing what, the setting, the light and the mood. ` +
    `Name recurring characters exactly as the cast names them (for example "Judah", "King Antiochus").\n` +
    `- reason: one short sentence explaining your choice\n` +
    (mode === "check" ? `If fits is true, copy the current title, alt, cast and scene unchanged.` : "");

  const current =
    mode === "check"
      ? `\n\nCURRENT SCENE FOR THIS PAGE\ntitle: ${page.title}\nalt: ${page.image?.alt ?? ""}\ncast: ${(page.image?.cast ?? []).join(", ")}\nscene: ${page.image?.prompt ?? ""}\n\n` +
        `Does the current scene still show what this page's words are about? Small wording changes usually do not matter.`
      : "";

  const user =
    `THE WHOLE STORY (for context)\n${storyText}\n\nSCENES ON NEARBY PAGES (avoid repeating their composition)\n${near}\n\n` +
    `THIS PAGE: page ${page.number}\n${[...(page.text ?? []), ...(page.questions ?? [])].join("\n")}${current}\n\n` +
    (mode === "check" ? "Check the scene." : "Write the scene for this page.");
  return { system, messages: [{ role: "user", content: user }] };
}

/** One Messages API call to the Claude deployment; returns the JSON text of the answer. */
async function chat(cfg, system, messages, castIds) {
  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["fits", "title", "alt", "cast", "prompt", "reason"],
    properties: {
      fits: { type: "boolean" },
      title: { type: "string" },
      alt: { type: "string" },
      cast: { type: "array", items: castIds.length ? { type: "string", enum: castIds } : { type: "string" } },
      prompt: { type: "string" },
      reason: { type: "string" },
    },
  };
  const send = (model) =>
    cfg.client.messages.create({
      model, // the Foundry deployment name; a "-fast" deployment is fast mode (no speed field)
      max_tokens: 16000,
      system,
      messages,
      // Claude Opus 5.5 always thinks; effort sets how much. Structured outputs guarantee the JSON shape.
      output_config: { effort: "medium", format: { type: "json_schema", schema } },
    });

  let res;
  try {
    res = await send(cfg.deployment);
    if (res.stop_reason === "refusal" && cfg.fallback) res = await send(cfg.fallback);
  } catch (e) {
    if (e instanceof AnthropicFoundry.RateLimitError && cfg.fallback) res = await send(cfg.fallback).catch(apiError);
    else apiError(e);
  }
  if (res.stop_reason === "refusal") {
    throw new Error(
      `the model declined this page (${res.stop_details?.category ?? "no category"}); edit the page or set AZURE_CHAT_FALLBACK_DEPLOYMENT`,
    );
  }
  if (res.stop_reason === "max_tokens") throw new Error("the answer was cut off (max_tokens)");
  const text = res.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");
  if (!text) throw new Error(`empty answer (stop_reason: ${res.stop_reason})`);
  return text;
}

/** Turns an SDK error into a short message; marks the ones that retrying cannot fix. */
function apiError(e) {
  if (e instanceof AnthropicFoundry.APIConnectionError) throw new Error(`could not reach Foundry (${e.message})`);
  if (e instanceof AnthropicFoundry.APIError) {
    const err = new Error(`HTTP ${e.status}: ${e.message}`);
    err.fatal =
      e instanceof AnthropicFoundry.AuthenticationError ||
      e instanceof AnthropicFoundry.PermissionDeniedError ||
      e instanceof AnthropicFoundry.NotFoundError;
    throw err;
  }
  throw e;
}

// ---------------------------------------------------------------- run from the command line
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--review") opts.review = true;
    else if (a === "--book") opts.book = args[++i];
    else if (a === "--pages")
      opts.pages = String(args[++i] ?? "")
        .split(",")
        .map(Number)
        .filter(Number.isFinite);
    else if (a === "-h" || a === "--help") {
      console.log(headerComment(readFileSync(fileURLToPath(import.meta.url), "utf8")));
      process.exit(0);
    } else {
      console.error(`Unknown option ${a}. Try --help.`);
      process.exit(2);
    }
  }
  writePrompts(opts).then(
    (r) => process.exit(r.failed ? 1 : 0),
    (e) => {
      console.error(e.message);
      process.exit(1);
    },
  );
}
