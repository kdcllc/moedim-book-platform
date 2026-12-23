// Family book wizard: a fake pipeline runner for tests and demos (FAMILY_UX_FAKE=1).
// Same interface as runner.mjs. It writes, with no network, no AI call, no spend and no process, the files the
// real pipeline writes (photo-checks.json, descriptions.json, sheets/, pages.json, state.json, ledger.json,
// the order book with its reader copies, a small book.pdf), and takes delayMs between steps, and before each
// character sheet and each page, so progress can be watched. While orders-work/<id>/fake-hold-pages exists, it
// waits after each page it draws (a test holds a run mid-way to see the live progress, then deletes the file). Every picture it draws differs in bytes from the previous drawing of the same file (a draw counter
// sets the colour), so a redraw is observable. A sheet is redrawn only when its file is missing (or its
// description changed), exactly like the real pipeline.

import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DEFAULT_BOOK_ID, localBookFile } from "../book-paths.mjs";
import {
  buildOrderBook,
  fallbackPlan,
  makePersonalization,
  modernPageNumbers,
  orderFileUrl,
  orderPaths,
  pageBudgets,
  personalizedPages,
  readFamilyFolder,
} from "../family/order.mjs";
import { familyProfile } from "../family/profile.mjs";
import { clearProgress, writeProgress } from "../family/progress-file.mjs";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readOr(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
}

const pageLabel = (n) => (n === 0 ? "the cover" : `Page ${n}`);
const pad2 = (n) => String(n).padStart(2, "0");

/** A one-page PDF with correct cross-reference offsets. */
export function tinyPdf(text) {
  const stream = `BT /F1 14 Tf 20 100 Td (${String(text).replace(/[()\\]/g, "")}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** createFakeRunner({ repoRoot, delayMs }): { start, estimate, isRunning, logTail, whenIdle }. */
export function createFakeRunner({ repoRoot, delayMs = 50 }) {
  const running = new Map(); // order id -> promise of the run in progress
  const logFile = (id) => join(orderPaths(repoRoot, id).workDir, "ux-run.log");

  function log(id, line) {
    mkdirSync(orderPaths(repoRoot, id).workDir, { recursive: true });
    appendFileSync(logFile(id), `${line}\n`);
  }

  function isRunning(id) {
    return running.has(id);
  }

  function logTail(id, n = 20) {
    const file = logFile(id);
    if (!existsSync(file)) return [];
    const size = statSync(file).size;
    const len = Math.min(size, 64 * 1024);
    const buf = Buffer.alloc(len);
    const fd = openSync(file, "r");
    try {
      readSync(fd, buf, 0, len, size - len);
    } finally {
      closeSync(fd);
    }
    return buf
      .toString("utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim() !== "")
      .slice(-n);
  }

  async function estimate(id, { capUsd } = {}) {
    return [
      `Order ${id}: a fake estimate (FAMILY_UX_FAKE=1).`,
      `Estimated cost from scratch: $4.20 (worst case with redraws $9.80); cap $${capUsd ?? 20} (FAMILY_ORDER_CAP or --cap).`,
    ].join("\n");
  }

  async function start(id, { until, redo } = {}) {
    if (running.has(id)) throw Object.assign(new Error("a run is already in progress"), { code: "RUNNING" });
    const run = runFake(id, { until, redo })
      .catch((e) => {
        try {
          log(id, `Stopped: ${e?.message ?? e}`);
        } catch {
          /* ignore */
        }
      })
      .finally(() => running.delete(id));
    running.set(id, run);
  }

  /** Resolves when the order has no run in progress (for tests and demos). */
  async function whenIdle(id) {
    while (running.has(id)) await running.get(id);
  }

  async function runFake(id, { until, redo }) {
    const sharp = (await import("sharp")).default;
    const paths = orderPaths(repoRoot, id);
    mkdirSync(paths.workDir, { recursive: true });
    const drawsFile = join(paths.workDir, "fake-draws.json");
    const holdFile = join(paths.workDir, "fake-hold-pages");
    const draws = readOr(drawsFile, {});
    const picture = async (file, key, w, h, format) => {
      draws[key] = (draws[key] ?? 0) + 1;
      writeJson(drawsFile, draws);
      const hex = sha256(`${id}:${key}:${draws[key]}`);
      const background = {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
      };
      const base = sharp({ create: { width: w, height: h, channels: 3, background } });
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, await (format === "png" ? base.png() : base.jpeg()).toBuffer());
      charge(0.02);
    };
    const ledgerFile = join(paths.workDir, "ledger.json");
    const ledger = readOr(ledgerFile, { spentUsd: 0, calls: 0 });
    function charge(usd) {
      ledger.spentUsd = Math.round((ledger.spentUsd + usd) * 100) / 100;
      ledger.calls += 1;
      writeJson(ledgerFile, ledger);
    }

    const old = readOr(paths.stateFile, {});
    const state = {
      version: 1,
      orderId: id,
      createdAt: old.createdAt ?? new Date().toISOString(),
      steps: { ...(old.steps ?? {}) },
      status: "running",
      ...(old.redo ? { redo: old.redo } : {}),
    };
    const save = () => writeJson(paths.stateFile, { ...state, updatedAt: new Date().toISOString() });
    const step = async (name, work) => {
      await sleep(delayMs);
      await work();
      state.steps[name] = "done";
      save();
    };
    save();
    log(id, `Fake run started (until ${until}).`);

    // The same progress.json the real pipeline writes (before each item), so the local wizard shows run.current.
    let progressFailed = false;
    const note = (stepName, index, total, label) => {
      try {
        writeProgress(paths.workDir, {
          step: stepName,
          index,
          total,
          label,
          itemStartedAt: new Date().toISOString(),
          avgItemMs: null,
        });
      } catch (e) {
        if (!progressFailed) {
          progressFailed = true;
          log(id, `The run's progress cannot be shown: ${e?.message ?? e}`);
        }
      }
    };
    const unnote = () => {
      try {
        clearProgress(paths.workDir);
      } catch {
        /* ignore */
      }
    };
    unnote();

    try {
      const { family, photos, problems } = readFamilyFolder(join(repoRoot, "family-test", id));
      const baseFile = localBookFile(repoRoot, family?.baseBook ?? DEFAULT_BOOK_ID);
      const foundation = readOr(baseFile, null);
      if (!foundation) throw new Error(`cannot read the foundation book ${baseFile}`);
      if (problems.length) throw new Error(`the family folder has problems: ${problems.join("; ")}`);
      const profile = familyProfile(foundation, family?.baseBook ?? DEFAULT_BOOK_ID);

      // A page redo is done once per redo; a re-run with the same redo continues it.
      const pagesFile = join(paths.workDir, "pages.json");
      const pagesJson = readOr(pagesFile, { version: 1, pages: {} });
      const redoPages = Array.isArray(redo?.pages) ? [...redo.pages].sort((a, b) => a - b) : [];
      const key = redoPages.length ? `pages=${redoPages.join("+")}` : "";
      if (key && state.redo?.key !== key) {
        for (const n of redoPages)
          pagesJson.pages[String(n)] = { refusedShas: pagesJson.pages[String(n)]?.refusedShas ?? [] };
        writeJson(pagesFile, pagesJson);
        state.redo = { key };
        save();
      }

      const checksFile = join(paths.workDir, "photo-checks.json");
      await step("photos", async () => {
        const saved = readOr(checksFile, {});
        const next = {};
        let i = 0;
        for (const p of family.people) {
          note("photos", ++i, family.people.length, p.name || p.id);
          next[p.id] = (photos[p.id] ?? []).map(
            (file) =>
              (saved[p.id] ?? []).find((e) => e.file === file) ?? {
                file,
                usable: true,
                problems: [],
                ageGroupGuess: "adult",
              },
          );
        }
        writeJson(checksFile, next);
        charge(0.01);
        unnote();
      });

      await step("descriptions", async () => {
        const saved = readOr(paths.descriptionsFile, {});
        const todo = family.people.filter((p) => !saved[p.id]?.description);
        for (const p of todo) {
          note("descriptions", todo.indexOf(p) + 1, todo.length, p.name || p.id);
          saved[p.id] = {
            description: `${p.name} is a made-up person for a demo: friendly face, dark hair, a warm smile and simple clothes.`,
            edited: false,
          };
        }
        writeJson(paths.descriptionsFile, saved);
        charge(0.01);
        unnote();
      });
      if (until === "descriptions") return stop("descriptions");

      const modes = {};
      await step("sheets", async () => {
        const descriptions = readOr(paths.descriptionsFile, {});
        const checks = readOr(checksFile, {});
        const sheetTodo = family.people.filter(
          (p) =>
            !(
              existsSync(join(paths.sheetsDir, `${p.id}.png`)) &&
              readOr(join(paths.sheetsDir, `${p.id}.json`), {}).descriptionSha ===
                sha256(descriptions[p.id]?.description ?? "")
            ),
        );
        for (const p of family.people) {
          const file = join(paths.sheetsDir, `${p.id}.png`);
          const metaFile = join(paths.sheetsDir, `${p.id}.json`);
          const meta = readOr(metaFile, {});
          const descriptionSha = sha256(descriptions[p.id]?.description ?? "");
          const mode = p.mode !== "described" && (checks[p.id] ?? []).some((e) => e.usable) ? "reference" : "described";
          modes[p.id] = mode;
          if (existsSync(file) && meta.descriptionSha === descriptionSha) continue;
          note("sheets", sheetTodo.indexOf(p) + 1, sheetTodo.length, p.name || p.id);
          await sleep(delayMs);
          await picture(file, `sheets/${p.id}`, 48, 64, "png");
          writeJson(metaFile, {
            version: 1,
            descriptionSha,
            mode,
            requestedMode: mode,
            sheetSha: sha256(readFileSync(file)),
          });
          log(id, `Drew the character sheet of ${p.id}.`);
        }
        unnote();
      });
      if (until === "sheets") return stop("sheets");

      const pageNumbers = personalizedPages(foundation).map((p) => p.number);
      let plan;
      try {
        plan = fallbackPlan(
          family.people,
          pageNumbers,
          pageBudgets(foundation, family.people, profile),
          modernPageNumbers(foundation),
        );
      } catch {
        plan = Object.fromEntries(pageNumbers.map((n) => [n, [family.people[0].id]]));
      }
      await step("plan", async () => {
        writeJson(join(paths.workDir, "plan.json"), { version: 1, pages: plan });
      });
      await step("scenes", async () => {
        pageNumbers.forEach((n, i) => note("scenes", i + 1, pageNumbers.length, pageLabel(n)));
        unnote();
        writeJson(join(paths.workDir, "scenes.json"), {
          version: 1,
          pages: Object.fromEntries(
            pageNumbers.map((n) => [
              n,
              { prompt: `A fake scene for page ${n}.`, alt: `A made-up picture for page ${n}.`, members: plan[n] },
            ]),
          ),
        });
      });

      const isFresh = (n) => {
        const rec = pagesJson.pages[String(n)];
        const sheetDraws = Object.fromEntries(plan[n].map((pid) => [pid, draws[`sheets/${pid}`] ?? 0]));
        return Boolean(
          rec?.file &&
            existsSync(join(paths.masterImagesDir, `page-${pad2(n)}.jpg`)) &&
            JSON.stringify(rec.sheetDraws) === JSON.stringify(sheetDraws),
        );
      };
      const coloringFile = join(paths.workDir, "coloring.json");
      const coloringJson = readOr(coloringFile, { version: 1, pages: {} });
      await step("pages", async () => {
        const pagesTodo = pageNumbers.filter((n) => !isFresh(n));
        for (const n of pageNumbers) {
          const rec = pagesJson.pages[String(n)];
          const sheetDraws = Object.fromEntries(plan[n].map((pid) => [pid, draws[`sheets/${pid}`] ?? 0]));
          const file = `page-${pad2(n)}.jpg`;
          if (isFresh(n)) continue;
          note("pages", pagesTodo.indexOf(n) + 1, pagesTodo.length, pageLabel(n));
          await sleep(delayMs);
          await picture(join(paths.masterImagesDir, file), `images/${n}`, 96, 64, "jpeg");
          pagesJson.pages[String(n)] = {
            file,
            format: "jpeg",
            attempts: 1,
            pass: true,
            needsHuman: false,
            problems: [],
            sheetDraws,
            refusedShas: rec?.refusedShas ?? [],
          };
          writeJson(pagesFile, pagesJson);
          const cfile = `coloring-${pad2(n)}.jpg`;
          await picture(join(paths.masterColoringDir, cfile), `coloring/${n}`, 96, 64, "jpeg");
          coloringJson.pages[String(n)] = { file: cfile, format: "jpeg" };
          writeJson(coloringFile, coloringJson);
          log(id, `Drew page ${n}.`);
          while (existsSync(holdFile)) await sleep(50);
        }
        unnote();
      });
      state.steps.coloring = "done";
      save();

      await step("reader-copies", async () => {
        for (const n of pageNumbers) {
          mkdirSync(paths.imagesDir, { recursive: true });
          mkdirSync(paths.coloringDir, { recursive: true });
          copyFileSync(
            join(paths.masterImagesDir, `page-${pad2(n)}.jpg`),
            join(paths.imagesDir, `page-${pad2(n)}.jpg`),
          );
          const png = await sharp(join(paths.masterColoringDir, `coloring-${pad2(n)}.jpg`))
            .png()
            .toBuffer();
          writeFileSync(join(paths.coloringDir, `coloring-${pad2(n)}.png`), png);
        }
      });

      await step("assemble", async () => {
        const replaced = {};
        for (const n of pageNumbers) {
          replaced[n] = {
            image: {
              file: orderFileUrl(id, "image", `page-${pad2(n)}.jpg`),
              alt: `A made-up picture for page ${n}.`,
              prompt: `A fake scene for page ${n}.`,
            },
            coloring: { file: orderFileUrl(id, "coloring", `coloring-${pad2(n)}.png`) },
          };
        }
        const personalization = makePersonalization({
          orderId: id,
          foundation,
          family,
          plan,
          modes,
          createdAt: state.createdAt,
        });
        writeJson(paths.bookFile, buildOrderBook(foundation, personalization, replaced, profile));
      });

      state.status = "done";
      delete state.redo;
      state.steps.pdf = "done";
      save();
      mkdirSync(dirname(paths.pdfFile), { recursive: true });
      writeFileSync(paths.pdfFile, tinyPdf(`Fake book for ${id}`));
      log(id, "Done. The book is ready (fake run, no cost).");
    } catch (e) {
      state.status = "failed";
      try {
        save();
      } catch {
        /* ignore */
      }
      log(id, `Stopped: ${e?.message ?? e}`);
    } finally {
      unnote();
    }

    function stop(after) {
      state.status = `stopped after ${after}`;
      save();
      log(id, `Stopped after ${after}.`);
    }
  }

  return { start, estimate, isRunning, logTail, whenIdle };
}
