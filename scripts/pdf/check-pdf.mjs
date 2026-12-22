// node scripts/pdf/check-pdf.mjs <file> : checks a print PDF with poppler (pdfinfo, pdffonts, pdfimages).
// Exit 0 all OK, 1 a problem, 2 a poppler tool is missing or a usage error.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SIZE_PT = 630;

function run(tool, args) {
  const r = spawnSync(tool, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error?.code === "ENOENT") return { missing: true };
  if (r.error) return { error: r.error.message };
  if (r.status !== 0) return { error: `${tool} exited ${r.status}: ${(r.stderr || "").trim().split("\n")[0]}` };
  return { out: r.stdout };
}

export function checkPdf(file) {
  const lines = [];
  let problems = 0;
  const report = (check, problem) => {
    lines.push(problem ? `${check}: PROBLEM: ${problem}` : `${check}: OK`);
    if (problem) problems++;
  };
  const info1 = run("pdfinfo", [file]);
  if (info1.missing) return { code: 2, lines: ["pdfinfo is missing (install poppler-utils)"] };
  if (info1.error) return { code: 1, lines: [`pdfinfo: PROBLEM: ${info1.error}`] };
  const pages = Number(/^Pages:\s+(\d+)/m.exec(info1.out)?.[1] ?? 0);
  const info = run("pdfinfo", ["-f", "1", "-l", String(Math.max(pages, 1)), file]);
  if (info.missing) return { code: 2, lines: ["pdfinfo is missing (install poppler-utils)"] };
  const fonts = run("pdffonts", [file]);
  if (fonts.missing) return { code: 2, lines: ["pdffonts is missing (install poppler-utils)"] };
  const images = run("pdfimages", ["-list", file]);
  if (images.missing) return { code: 2, lines: ["pdfimages is missing (install poppler-utils)"] };

  // page size
  const sizes = [...(info.out ?? "").matchAll(/^Page\s+(\d+)\s+size:\s+([\d.]+)\s+x\s+([\d.]+)\s+pts/gm)];
  const wrong = sizes.filter((m) => Math.abs(Number(m[2]) - SIZE_PT) > 0.5 || Math.abs(Number(m[3]) - SIZE_PT) > 0.5);
  if (info.error) report("page size", info.error);
  else if (sizes.length !== pages || pages === 0)
    report("page size", `read ${sizes.length} page sizes of ${pages} pages`);
  else if (wrong.length)
    report(
      "page size",
      `${wrong.length} page(s) are not ${SIZE_PT} x ${SIZE_PT} pts (page ${wrong[0][1]} is ${wrong[0][2]} x ${wrong[0][3]})`,
    );
  else report("page size", null);
  report("page count", pages > 0 && pages % 4 === 0 ? null : `${pages} pages is not a multiple of 4`);

  // fonts
  if (fonts.error) report("fonts", fonts.error);
  else {
    const rows = (fonts.out ?? "")
      .split("\n")
      .slice(2)
      .filter((l) => l.trim());
    const bad = [];
    for (const l of rows) {
      const m = /^(\S+)\s.*?\b(yes|no)\s+(yes|no)\s+(yes|no)\s+\d+\s+\d+\s*$/.exec(l);
      if (!m) {
        bad.push(`unreadable line "${l.trim()}"`);
        continue;
      }
      if (m[2] !== "yes") bad.push(`${m[1]} is not embedded`);
      if (!m[1].includes("Literata")) bad.push(`${m[1]} is not a Literata face`);
    }
    if (!rows.length) report("fonts", "no fonts in the PDF");
    else report("fonts", bad.length ? bad.join("; ") : null);
  }

  // images
  if (images.error) report("image resolution", images.error);
  else {
    const rows = (images.out ?? "")
      .split("\n")
      .slice(2)
      .filter((l) => l.trim());
    const low = [];
    for (const l of rows) {
      const c = l.trim().split(/\s+/);
      const x = Number(c[12]);
      const y = Number(c[13]);
      if (!(x >= 299) || !(y >= 299)) low.push(`page ${c[0]} image ${c[1]} is ${c[12]} x ${c[13]} ppi`);
    }
    report("image resolution", low.length ? `${low.length} image(s) under 299 ppi (${low[0]})` : null);
  }
  return { code: problems ? 1 : 0, lines };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = process.argv[2];
  if (!arg || arg.startsWith("-")) {
    console.error("Usage: node scripts/pdf/check-pdf.mjs <file.pdf>");
    process.exitCode = 2;
  } else if (!existsSync(arg)) {
    console.error(`PROBLEM: file not found: ${arg}`);
    process.exitCode = 1;
  } else {
    const r = checkPdf(arg);
    for (const l of r.lines) console.log(l);
    process.exitCode = r.code;
  }
}
