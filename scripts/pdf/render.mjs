// Prints the page descriptors to one PDF with Chromium (Playwright). The page HTML is written into the
// print folder first; fonts are Literata from @fontsource/literata, loaded from local files.

import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { describePage, PAGE_IN, pageHtml, SAFE_IN } from "./layout.mjs";

export const FONT_START_PT = 15;
export const FONT_MIN_PT = 12;
export const FONT_STEP_PT = 0.5;
export const COVER_STEP_IN = 0.25;
export const COVER_MIN_PICTURE_IN = 3.5;
export const CHECKED_KINDS = ["text", "dedication", "title", "glossary"];

const FACES = [
  ["latin", 400, "normal"],
  ["latin", 400, "italic"],
  ["latin", 700, "normal"],
  ["latin", 700, "italic"],
  ["latin-ext", 400, "normal"],
  ["latin-ext", 400, "italic"],
  ["latin-ext", 700, "normal"],
  ["latin-ext", 700, "italic"],
];
const RANGES = {
  latin:
    "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
  "latin-ext":
    "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
};

/** Directory of the Literata font files. */
export function fontFilesDir() {
  const require = createRequire(import.meta.url);
  return join(dirname(require.resolve("@fontsource/literata/package.json")), "files");
}

export function fontFaceCss() {
  const dir = fontFilesDir();
  return FACES.map(([subset, weight, style]) => {
    const file = join(dir, `literata-${subset}-${weight}-${style}.woff2`);
    if (!existsSync(file)) throw new Error(`font file missing: ${file} (run npm install)`);
    return `@font-face{font-family:"Literata";font-style:${style};font-weight:${weight};font-display:block;src:url("${pathToFileURL(file).href}") format("woff2");unicode-range:${RANGES[subset]};}`;
  }).join("\n");
}

export function pageCss() {
  const w = `${PAGE_IN}in`;
  return `${fontFaceCss()}
@page{size:${w} ${w};margin:0}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#fff}
body{font-family:"Literata",serif;color:#1d1a16;font-size:${FONT_START_PT}pt;line-height:1.45}
.page{position:relative;width:${w};height:${w};overflow:hidden;background:#fff;break-after:page;page-break-after:always;--body-pt:${FONT_START_PT}}
.page:last-child{break-after:auto;page-break-after:auto}
.safe{position:absolute;inset:${SAFE_IN}in;display:flex;flex-direction:column}
.content{flex:1 1 auto;min-height:0;font-size:calc(var(--body-pt) * 1pt)}
.content.centered{display:flex;flex-direction:column;justify-content:center;text-align:center}
.content h1{font-size:1.9em;line-height:1.2;margin:0 0 .4em}
.content h2{font-size:1.35em;line-height:1.25;margin:0 0 .6em}
.content p{margin:0 0 .75em}
.questions{margin:.9em 0;padding-left:1.4em;font-style:italic}
.questions li{margin:0 0 .35em}
.refs{font-size:.85em;font-style:italic;margin-top:.8em}
.folio{flex:0 0 auto;text-align:center;font-size:10pt;height:.3in;line-height:.3in}
.figure{flex:1 1 auto;min-height:0;display:flex;align-items:center;justify-content:center}
.figure.full{height:100%}
.pic{display:block}
.caption{flex:0 0 auto;text-align:center;font-size:10pt;margin:.1in 0 0;height:.3in}
.cover-head{flex:0 0 auto;text-align:center}
.cover-head h1{font-size:30pt;line-height:1.15;margin:0 0 .12in}
.title-line{font-size:16pt;font-style:italic;margin:0 0 .1in}
.subtitle{font-size:14pt;margin:0 0 .1in}
.publisher{flex:0 0 auto;text-align:center;font-size:11pt;margin:.1in 0 0}
.publisher-line,.version{font-size:12pt;margin:.2in 0 0}
.dedication-text{font-size:1.2em;font-style:italic;white-space:pre-wrap}
.glossary{line-height:1.35}
.glossary .entry{font-size:.92em;margin:0 0 .45em}
`;
}

export function documentHtml(pages) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Book</title><style>${pageCss()}</style></head><body>${pages.map((p, i) => pageHtml(p, i)).join("\n")}</body></html>`;
}

/**
 * Renders the pages to outFile. pages: descriptors from planPages with pictures prepared
 * (picture.src relative to printDir, widthIn, heightIn). Returns { file, bytes, fontSizes }.
 */
export async function renderPdf({ pages, printDir, outFile, log = () => {} }) {
  mkdirSync(printDir, { recursive: true });
  mkdirSync(dirname(outFile), { recursive: true });
  const htmlFile = join(printDir, "book.html");
  writeFileSync(htmlFile, documentHtml(pages));
  const tmp = `${outFile}.tmp-${process.pid}`;
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext();
    // The book makes no network request: block everything but local files.
    await ctx.route(
      (url) => !/^(file|data|blob|about):/.test(url.toString()),
      (r) => r.abort(),
    );
    const page = await ctx.newPage();
    await page.goto(pathToFileURL(htmlFile).href, { waitUntil: "load" });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        [...document.images].map((i) =>
          i.complete
            ? null
            : new Promise((res) => {
                i.onload = i.onerror = res;
              }),
        ),
      );
    });
    const broken = await page.evaluate(() =>
      [...document.images].filter((i) => !i.naturalWidth).map((i) => i.getAttribute("src")),
    );
    if (broken.length) throw new Error(`pictures failed to load: ${broken.join(", ")}`);

    const fontSizes = {};
    for (let i = 0; i < pages.length; i++) {
      if (!CHECKED_KINDS.includes(pages[i].kind)) continue;
      let size = FONT_START_PT;
      const overflows = () =>
        page.evaluate(
          ([idx]) => {
            const c = document.querySelector(`.page[data-index="${idx}"] .content`);
            return !!c && (c.scrollHeight > c.clientHeight + 1 || c.scrollWidth > c.clientWidth + 1);
          },
          [i],
        );
      const setSize = (pt) =>
        page.evaluate(
          ([idx, v]) => document.querySelector(`.page[data-index="${idx}"]`).style.setProperty("--body-pt", String(v)),
          [i, pt],
        );
      while (await overflows()) {
        size -= FONT_STEP_PT;
        if (size < FONT_MIN_PT)
          throw new Error(`${describePage(pages[i], i)} overflows the safe area even at ${FONT_MIN_PT} pt`);
        await setSize(size);
      }
      fontSizes[i] = size;
      if (size !== FONT_START_PT) log(`${describePage(pages[i], i)}: font ${size} pt`);
    }

    // The cover: title, subtitle, title line and publisher must fit with the picture; else the picture shrinks.
    let coverPictureHeightIn = null;
    for (let i = 0; i < pages.length; i++) {
      if (pages[i].kind !== "cover") continue;
      const pic = pages[i].picture;
      const coverOverflows = () =>
        page.evaluate(
          ([idx]) => {
            const root = document.querySelector(`.page[data-index="${idx}"]`);
            const safe = root.querySelector(".safe");
            const fig = root.querySelector(".figure");
            const im = fig?.querySelector("img");
            if (safe.scrollHeight > safe.clientHeight + 1 || safe.scrollWidth > safe.clientWidth + 1) return true;
            return !!im && im.getBoundingClientRect().height > fig.clientHeight + 1;
          },
          [i],
        );
      let h = pic?.heightIn ?? null;
      coverPictureHeightIn = h;
      while (await coverOverflows()) {
        if (h === null || h <= COVER_MIN_PICTURE_IN)
          throw new Error(
            `${describePage(pages[i], i)} overflows the safe area even with the picture at ${COVER_MIN_PICTURE_IN} in`,
          );
        h = Math.max(COVER_MIN_PICTURE_IN, h - COVER_STEP_IN);
        const w = Number((pic.widthIn * (h / pic.heightIn)).toFixed(4));
        await page.evaluate(
          ([idx, hh, ww]) => {
            const im = document.querySelector(`.page[data-index="${idx}"] img.pic`);
            im.style.height = `${hh}in`;
            im.style.width = `${ww}in`;
          },
          [i, h, w],
        );
        coverPictureHeightIn = h;
      }
      if (pic && h !== pic.heightIn) log(`${describePage(pages[i], i)}: picture ${h} in high`);
    }

    const buf = await page.pdf({
      width: `${PAGE_IN}in`,
      height: `${PAGE_IN}in`,
      printBackground: true,
      margin: { top: "0", right: "0", bottom: "0", left: "0" },
      preferCSSPageSize: false,
    });
    writeFileSync(tmp, buf);
    renameSync(tmp, outFile);
    return { file: outFile, bytes: buf.length, fontSizes, coverPictureHeightIn };
  } finally {
    await browser.close().catch(() => {});
    rmSync(tmp, { force: true });
  }
}
