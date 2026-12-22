#!/usr/bin/env node
// Makes one synthetic (made-up) test family with the image model, to stand in for family photos
// in the Phase 0 probes and test pages: two photoreal adult portraits (Miriam, David) and two
// ILLUSTRATED children (Ava, Noah; never photoreal). Nobody here is a real person.
//
// Usage:
//   npm run family:fixtures                    # make the missing images (skips files that exist)
//   npm run family:fixtures -- --dry-run       # print the prompts and the estimated cost, call nothing
//   npm run family:fixtures -- --force         # make all four again
//   npm run family:fixtures -- --quality high  # low | medium (default) | high
//
// Output: family-test/fixtures/<id>.png and family-test/fixtures/family.json (FAMILY_TEST_DIR
// changes the folder). Every call is paced, counted against the spend cap (FAMILY_SPEND_CAP) and
// logged in calls.jsonl. A refused image is reported and the others continue; the exit code is 1
// if any image is missing at the end. Settings: see scripts/family/README.md and .env.example.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { headerComment } from "../book-utils.mjs";
import {
  assertSafePrompt,
  configKeys,
  createLedger,
  createPacer,
  estimateImageCost,
  imageGenerate,
  loadConfig,
  loadPrompt,
  missingClaudeSetting,
  missingImageSetting,
  paths,
  redactKeys,
  SpendCapError,
  writeJson,
} from "./lib.mjs";

const SIZE = "1024x1024";
const QUALITIES = ["low", "medium", "high"];

/** The fixed, fictional family. `look` is used only to make the fixture images. */
export const MEMBERS = [
  {
    id: "ima",
    name: "Miriam",
    role: "Ima/Mom",
    ageGroup: "adult",
    kind: "photo",
    prompt: "synthetic-adult",
    look: "a woman in her late thirties with shoulder-length wavy dark-brown hair, brown eyes, olive skin and no glasses",
  },
  {
    id: "abba",
    name: "David",
    role: "Abba/Dad",
    ageGroup: "adult",
    kind: "photo",
    prompt: "synthetic-adult",
    look: "a man in his early forties with short black hair, a short trimmed beard, hazel eyes, light tan skin and round dark-framed glasses",
  },
  {
    id: "child1",
    name: "Ava",
    role: "child",
    ageGroup: "6–9",
    kind: "illustrated",
    prompt: "synthetic-child",
    look: "a girl about eight years old with two long auburn braids, green eyes, fair skin with freckles and no glasses",
  },
  {
    id: "child2",
    name: "Noah",
    role: "child",
    ageGroup: "2–5",
    kind: "illustrated",
    prompt: "synthetic-child",
    look: "a boy about four years old with short curly black hair, big brown eyes, medium-brown skin and no glasses",
  },
];

/**
 * Makes the fixtures. Returns { exitCode, made, skipped, missing, estimateUsd }.
 * deps may override { config, ledger, pacer, fetchImpl, log, sleep }.
 */
export async function makeTestFamily({ dryRun = false, force = false, quality = "medium", deps = {} } = {}) {
  const log = deps.log ?? console.log;
  const config = deps.config ?? loadConfig();
  const dirs = paths(config.outDir);
  const prompts = {};
  const jobs = MEMBERS.map((m) => {
    prompts[m.prompt] ??= loadPrompt(m.prompt);
    const text = prompts[m.prompt].text.trim().replaceAll("{{look}}", () => m.look);
    assertSafePrompt(text);
    const file = join(dirs.fixtures, `${m.id}.png`);
    return { m, text, file, exists: existsSync(file) };
  });
  const todo = jobs.filter((j) => force || !j.exists);
  const estimateUsd = todo.length * estimateImageCost({ quality, size: SIZE, n: 1 });

  if (dryRun) {
    for (const j of jobs) {
      const note = j.exists && !force ? " (exists, would be skipped)" : "";
      log(`[${j.m.id}] ${j.m.name} (${j.m.kind}, ${SIZE}, ${quality})${note}\n${j.text}\n`);
    }
    log(
      `Dry run: ${todo.length} image(s) to make, estimated cost about $${estimateUsd.toFixed(2)}. Nothing was called or written.`,
    );
    return { exitCode: 0, made: [], skipped: [], missing: [], estimateUsd };
  }

  if (todo.length > 0 && !deps.fetchImpl && !config.image.apiKey) {
    log(
      "No image key: AZURE_IMAGE_API_KEY is not set (AZURE_API_KEY is no longer read: rename that line in .env; see .env.example).",
    );
    return { exitCode: 1, made: [], skipped: [], missing: [], estimateUsd };
  }

  if (todo.length > 0 && !deps.fetchImpl && missingImageSetting(config)) {
    log(missingImageSetting(config));
    return { exitCode: 1, made: [], skipped: [], missing: [], estimateUsd };
  }

  const ledger = deps.ledger ?? createLedger({ dir: config.outDir, capUsd: config.spendCapUsd });
  const pacer = deps.pacer ?? createPacer(config.rpm);
  const made = [],
    skipped = [];
  mkdirSync(dirs.fixtures, { recursive: true });

  try {
    for (const j of jobs) {
      if (!force && j.exists) {
        skipped.push(j.m.id);
        log(`[${j.m.id}] exists, skipped`);
        continue;
      }
      log(`[${j.m.id}] making ${j.m.name} ...`);
      const r = await imageGenerate({
        cfg: config.image,
        prompt: j.text,
        quality,
        size: SIZE,
        ledger,
        pacer,
        fetchImpl: deps.fetchImpl ?? fetch,
        script: "make-test-family",
        step: "fixture",
        ...(deps.sleep ? { sleep: deps.sleep } : {}),
      });
      if (r.ok) {
        writeFileSync(j.file, Buffer.from(r.b64, "base64"));
        made.push(j.m.id);
        log(`[${j.m.id}] saved ${j.file} (${r.latencyMs} ms)`);
      } else {
        log(`[${j.m.id}] FAILED (${r.outcome}, HTTP ${r.status}): ${redactKeys(r.error, configKeys(config))}`);
      }
    }
  } catch (e) {
    const msg = redactKeys(e.message, configKeys(config));
    log(e instanceof SpendCapError ? `Stopped: ${msg}` : `Stopped on an error: ${msg}`);
  }

  // family.json lists what exists now.
  const members = MEMBERS.filter((m) => existsSync(join(dirs.fixtures, `${m.id}.png`))).map((m) => ({
    id: m.id,
    name: m.name,
    role: m.role,
    ageGroup: m.ageGroup,
    kind: m.kind,
    look: m.look,
    photos: [`${m.id}.png`],
  }));
  writeJson(join(dirs.fixtures, "family.json"), {
    version: 1,
    createdAt: new Date().toISOString(),
    promptVersions: {
      "synthetic-adult": prompts["synthetic-adult"].version,
      "synthetic-child": prompts["synthetic-child"].version,
    },
    members,
  });
  const missing = MEMBERS.filter((m) => !members.some((x) => x.id === m.id)).map((m) => m.id);
  log(
    `Done: ${made.length} made, ${skipped.length} skipped, ${missing.length} missing${missing.length ? ` (${missing.join(", ")})` : ""}.`,
  );
  return { exitCode: missing.length ? 1 : 0, made, skipped, missing, estimateUsd };
}

// ---------------------------------------------------------------- run from the command line
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--force") opts.force = true;
    else if (a === "--quality") {
      opts.quality = args[++i];
      if (!QUALITIES.includes(opts.quality)) {
        console.error(`--quality must be one of ${QUALITIES.join(", ")}.`);
        process.exit(2);
      }
    } else if (a === "-h" || a === "--help") {
      console.log(headerComment(readFileSync(fileURLToPath(import.meta.url), "utf8")));
      process.exit(0);
    } else {
      console.error(`Unknown option ${a}. Try --help.`);
      process.exit(2);
    }
  }
  makeTestFamily(opts).then(
    (r) => process.exit(r.exitCode),
    (e) => {
      console.error(redactKeys(e.message, configKeys(loadConfig())));
      process.exit(1);
    },
  );
}
