// Family book, Phase 1a: the contract shared by the order pipeline, the validator and the reader.
// The family.json input format and its validation, the folder layout of an order, the order book's
// "personalization" block, the pure function that builds an order book from the foundation book,
// and the member-plan rules (who appears on which personalized page).
//
// No dependencies: only node: built-ins. Everything is pure except readFamilyFolder (reads files,
// never image bytes).

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { DEFAULT_BOOK_ID } from "../book-paths.mjs";
import { heroCastIds, mouseNameOf } from "./profile.mjs";

export const ROLES = ["abba", "ima", "savta", "saba", "child"];
export const ROLE_LABELS = {
  abba: "Abba (Dad)",
  ima: "Ima (Mom)",
  savta: "Savta (Grandma)",
  saba: "Saba (Grandpa)",
  child: "child",
};
export const AGE_GROUPS = ["child-2-5", "child-6-9", "child-10-13", "teen", "adult", "older-adult"];
export const MODES = ["reference", "described"];

const PERSON_ID = /^[a-z][a-z0-9-]{0,23}$/;
const ORDER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const TOP_KEYS = ["consent", "people", "titleLine", "dedication", "orderId", "baseBook"];
const PERSON_KEYS = ["id", "name", "role", "ageGroup", "mode"];

/** True for the three child-* age groups and teen. */
export function isChildAge(ageGroup) {
  return typeof ageGroup === "string" && (ageGroup.startsWith("child-") || ageGroup === "teen");
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Validates a parsed family.json. Returns { ok, problems }; every problem names its path. */
export function validateFamily(value) {
  const problems = [];
  if (!isObject(value)) return { ok: false, problems: ["family.json: must be a JSON object"] };
  for (const k of Object.keys(value))
    if (!TOP_KEYS.includes(k)) {
      // baseBook is optional and not named in the legacy allowed list; catch a misspelled form of it
      if (k.replace(/[_-]/g, "").toLowerCase() === "basebook")
        problems.push(`${k}: unknown key (did you mean baseBook?)`);
      else problems.push(`${k}: unknown key (allowed: ${TOP_KEYS.filter((t) => t !== "baseBook").join(", ")})`);
    }
  if (value.consent !== true)
    problems.push("consent: must be exactly true (the family agrees to its photos being used for the book)");
  if (value.titleLine !== undefined && (typeof value.titleLine !== "string" || value.titleLine.length > 80))
    problems.push("titleLine: must be a string of at most 80 characters");
  if (value.dedication !== undefined && (typeof value.dedication !== "string" || value.dedication.length > 300))
    problems.push("dedication: must be a string of at most 300 characters");
  if (value.orderId !== undefined && (typeof value.orderId !== "string" || !ORDER_ID.test(value.orderId)))
    problems.push("orderId: must match ^[a-z0-9][a-z0-9-]{0,39}$");
  if (!Array.isArray(value.people)) problems.push("people: must be an array of 1 to 8 people");
  else {
    if (value.people.length < 1 || value.people.length > 8)
      problems.push(`people: must have 1 to 8 people (found ${value.people.length})`);
    const seen = new Set();
    value.people.forEach((p, i) => {
      const at = `people[${i}]`;
      if (!isObject(p)) {
        problems.push(`${at}: must be an object`);
        return;
      }
      for (const k of Object.keys(p))
        if (!PERSON_KEYS.includes(k)) problems.push(`${at}.${k}: unknown key (allowed: ${PERSON_KEYS.join(", ")})`);
      if (typeof p.id !== "string" || !PERSON_ID.test(p.id))
        problems.push(`${at}.id: must match ^[a-z][a-z0-9-]{0,23}$`);
      else if (seen.has(p.id)) problems.push(`${at}.id: "${p.id}" is used twice`);
      else seen.add(p.id);
      if (typeof p.name !== "string" || !p.name.trim() || p.name.length > 40)
        problems.push(`${at}.name: must be a non-empty string of at most 40 characters`);
      if (!ROLES.includes(p.role)) problems.push(`${at}.role: must be one of ${ROLES.join(", ")}`);
      if (!AGE_GROUPS.includes(p.ageGroup)) problems.push(`${at}.ageGroup: must be one of ${AGE_GROUPS.join(", ")}`);
      if (p.mode !== undefined && !MODES.includes(p.mode))
        problems.push(`${at}.mode: must be one of ${MODES.join(", ")}`);
    });
  }
  return { ok: problems.length === 0, problems };
}

/**
 * Reads <dir>/family.json and the photo lists. Returns { family, photos, problems }.
 * photos: person id -> sorted absolute paths of <dir>/photos/<id>/*.{jpg,jpeg,png}. Never reads image bytes.
 */
export function readFamilyFolder(dir) {
  const root = resolve(dir);
  const problems = [];
  const photos = {};
  const file = join(root, "family.json");
  let family = null;
  if (!existsSync(file)) return { family: null, photos, problems: [`family.json: not found in ${root}`] };
  try {
    family = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    return { family: null, photos, problems: [`family.json: not valid JSON (${e.message})`] };
  }
  problems.push(...validateFamily(family).problems);
  const people = Array.isArray(family?.people) ? family.people : [];
  for (const p of people) {
    if (!isObject(p) || typeof p.id !== "string" || !PERSON_ID.test(p.id)) continue;
    const pdir = join(root, "photos", p.id);
    let files = [];
    if (existsSync(pdir)) {
      files = readdirSync(pdir)
        .filter((f) => [".jpg", ".jpeg", ".png"].includes(extname(f).toLowerCase()))
        .sort()
        .map((f) => join(pdir, f));
    }
    photos[p.id] = files;
    if (files.length === 0) problems.push(`photos/${p.id}: no photos found (add 1 to 3 .jpg or .png files)`);
    else if (files.length > 3) problems.push(`photos/${p.id}: ${files.length} photos found (use at most 3)`);
    for (const f of files) {
      let size = 0;
      try {
        size = statSync(f).size;
      } catch {
        /* unreadable: reported by the pipeline */
      }
      if (size > MAX_PHOTO_BYTES) problems.push(`${f}: ${(size / 1048576).toFixed(1)} MB; resize it to under 5 MB`);
    }
  }
  return { family, photos, problems };
}

/** Folder layout of an order. Throws on an orderId that fails the pattern. */
export function orderPaths(repoRoot, orderId) {
  if (typeof orderId !== "string" || !ORDER_ID.test(orderId))
    throw new Error(`invalid orderId "${orderId}" (use ^[a-z0-9][a-z0-9-]{0,39}$)`);
  const publicDir = join(repoRoot, "public");
  const orderDir = join(publicDir, "orders", orderId);
  const workDir = join(repoRoot, "orders-work", orderId);
  return {
    publicDir,
    orderDir,
    bookFile: join(orderDir, "book.json"),
    imagesDir: join(orderDir, "images"),
    coloringDir: join(orderDir, "coloring"),
    workDir,
    stateFile: join(workDir, "state.json"),
    descriptionsFile: join(workDir, "descriptions.json"),
    sheetsDir: join(workDir, "sheets"),
    masterImagesDir: join(workDir, "images"),
    masterColoringDir: join(workDir, "coloring"),
    readerCopiesFile: join(workDir, "reader-copies.json"),
    printDir: join(workDir, "print"),
    pdfFile: join(workDir, "book.pdf"),
  };
}

/** The reader's per-picture budget: a reader copy of a picture may be at most 400 KiB. */
export const READER_MAX_BYTES = 409600;

/** File name of a picture's reader copy: images are .jpg, coloring pages .png. Throws on a bad kind or name. */
export function readerFileName(kind, masterName) {
  if (kind !== "image" && kind !== "coloring") throw new Error(`unknown kind "${kind}" (image or coloring)`);
  if (typeof masterName !== "string" || masterName === "" || /[\\/]/.test(masterName) || masterName.includes("..")) {
    throw new Error(`invalid master file name "${masterName}"`);
  }
  const dot = masterName.lastIndexOf(".");
  if (dot <= 0 || dot === masterName.length - 1) throw new Error(`master file name "${masterName}" has no extension`);
  return `${masterName.slice(0, dot)}${kind === "image" ? ".jpg" : ".png"}`;
}

/** The public-relative path of an order's picture, used inside the order book. */
export function orderFileUrl(orderId, kind, file) {
  if (kind === "image") return `orders/${orderId}/images/${file}`;
  if (kind === "coloring") return `orders/${orderId}/coloring/${file}`;
  throw new Error(`unknown kind "${kind}" (image or coloring)`);
}

/** Pages (sorted by number) whose image cast includes "family" or "modern". */
export function personalizedPages(book) {
  return (book.pages ?? [])
    .filter((p) => (p.image?.cast ?? []).some((c) => c === "family" || c === "modern"))
    .sort((a, b) => a.number - b.number);
}

/** Numbers of the personalized pages whose cast includes "modern" (the family today, at the end of the book). */
export function modernPageNumbers(book) {
  return personalizedPages(book)
    .filter((p) => (p.image?.cast ?? []).includes("modern"))
    .map((p) => p.number);
}

/** Roles that appear only on the modern pages (with the whole family), never in the historical scenes. */
export const GRANDPARENT_ROLES = ["savta", "saba"];

export function isGrandparent(person) {
  return GRANDPARENT_ROLES.includes(person?.role);
}

/**
 * The grandparents kept to the modern pages: none when no modern page is given (modernPages missing or
 * empty) or when the family has nobody else (then they may appear on every page).
 */
function modernOnly(people, modernPages) {
  if (!Array.isArray(modernPages) || !modernPages.length) return [];
  if (!people.some((p) => !isGrandparent(p))) return [];
  return people.filter(isGrandparent);
}

/** The most family members one page can show (every cap of members uses this). */
export const MAX_MEMBERS = 8;

/**
 * { pageNumber: how many family members fit } for every personalized page: max(1, 4 - heroes, children).
 * On a page with no heroes or of kind modern, at least one adult place is kept (children + 1) when the
 * family has an adult. A modern page with no heroes has room for the whole family (the last picture of the
 * family together, grandparents included). Never above MAX_MEMBERS. Without people, the children count is 0.
 * The heroes are those of `profile` (the book's family profile from familyProfile; required). A book's own `family` field is never read here.
 */
export function pageBudgets(book, people = [], profile) {
  if (!profile) throw new Error("pageBudgets needs the book's family profile (see familyProfile)");
  const heroIds = heroCastIds(profile);
  const kids = people.filter((p) => isChildAge(p.ageGroup)).length;
  const hasAdult = people.some((p) => !isChildAge(p.ageGroup));
  const out = {};
  for (const p of personalizedPages(book)) {
    const cast = p.image?.cast ?? [];
    const heroes = cast.filter((c) => heroIds.includes(c)).length;
    let b = Math.max(1, 4 - heroes, kids);
    if (hasAdult && (heroes === 0 || cast.includes("modern"))) b = Math.max(b, kids + 1);
    if (heroes === 0 && cast.includes("modern")) b = Math.max(b, people.length);
    out[p.number] = Math.min(b, MAX_MEMBERS);
  }
  return out;
}

const pad2 = (n) => String(n).padStart(2, "0");

/** family.orderId, else <first adult's ASCII name>-YYYY-MM-DD, else family-YYYY-MM-DD. */
export function defaultOrderId(family, date) {
  if (family?.orderId) return family.orderId;
  const d = date instanceof Date ? date : new Date(date);
  const day = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  const adult = (family?.people ?? []).find((p) => !isChildAge(p.ageGroup));
  const slug = String(adult?.name ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 29);
  return slug ? `${slug}-${day}` : `family-${day}`;
}

/** The budget of a page when none is given: 4, or more for a family with many children. */
function defaultBudget(kids) {
  return Math.min(Math.max(4, kids), MAX_MEMBERS);
}

/**
 * Problems with a member plan { pageNumber: [personId] } (empty = valid). modernPages (the modern page
 * numbers, see modernPageNumbers) turns on the grandparent rule: savta and saba appear only on those pages,
 * each on at least one of them (see modernOnly for when the rule is off).
 */
export function checkPlan(people, pageNumbers, plan, budgets = {}, modernPages) {
  const problems = [];
  const grand = modernOnly(people, modernPages);
  const grandIds = new Set(grand.map((p) => p.id));
  const modern = new Set((modernPages ?? []).map(Number));
  const ids = new Set(people.map((p) => p.id));
  const pages = new Set(pageNumbers.map(Number));
  const count = Object.fromEntries(people.map((p) => [p.id, 0]));
  const kids = people.filter((p) => isChildAge(p.ageGroup));
  const adults = people.filter((p) => !isChildAge(p.ageGroup));
  const dflt = defaultBudget(kids.length);
  for (const key of Object.keys(plan ?? {}))
    if (!pages.has(Number(key))) problems.push(`page ${key}: not a personalized page`);
  for (const n of pageNumbers) {
    const members = plan?.[n];
    const max = budgets[n] ?? dflt;
    if (!Array.isArray(members) || members.length < 1 || members.length > max) {
      problems.push(`page ${n}: needs 1 to ${max} members (has ${Array.isArray(members) ? members.length : 0})`);
      if (!Array.isArray(members)) continue;
    }
    const seen = new Set();
    for (const id of members) {
      if (!ids.has(id)) problems.push(`page ${n}: "${id}" is not a known person`);
      else if (seen.has(id)) problems.push(`page ${n}: "${id}" is listed twice`);
      else {
        seen.add(id);
        count[id]++;
      }
    }
    for (const k of kids) if (!seen.has(k.id)) problems.push(`page ${n}: ${k.name ?? k.id} must be on every page`);
    if (!modern.has(Number(n))) {
      for (const g of grand)
        if (seen.has(g.id))
          problems.push(
            `page ${n}: ${g.name ?? g.id} is a grandparent and appears only on the modern pages (${[...modern].join(", ")}), not on a historical page`,
          );
    }
  }
  // Each parent (an adult who is not kept to the modern pages) needs 2 pages when the places allow it, else 1, else none.
  const parents = adults.filter((p) => !grandIds.has(p.id));
  const P = pageNumbers.length;
  const slots = pageNumbers.reduce((s, n) => {
    const taken = kids.length + (modern.has(Number(n)) ? grand.length : 0);
    return s + Math.min(Math.max(0, (budgets[n] ?? dflt) - taken), parents.length);
  }, 0);
  const need = slots >= Math.min(2, P) * parents.length ? Math.min(2, P) : slots >= parents.length ? 1 : 0;
  for (const p of parents)
    if (count[p.id] < need)
      problems.push(`${p.name ?? p.id}: appears on ${count[p.id]} page(s), needs at least ${need}`);
  // Each grandparent kept to the modern pages appears on at least one of them.
  if (pageNumbers.some((n) => modern.has(Number(n)))) {
    for (const g of grand)
      if (count[g.id] < 1)
        problems.push(
          `${g.name ?? g.id}: appears on 0 page(s), needs at least 1 of the modern pages (${[...modern].join(", ")})`,
        );
  }
  if (kids.length && adults.length) {
    const avg = (list) => list.reduce((s, p) => s + count[p.id], 0) / list.length;
    if (avg(kids) < avg(adults))
      problems.push(
        `children must appear at least as often as adults on average (children ${avg(kids).toFixed(2)}, adults ${avg(adults).toFixed(2)})`,
      );
  }
  return problems;
}

/**
 * A deterministic plan that passes checkPlan: every child on every page, the grandparents (when kept to
 * the modern pages) first on each modern page, the other adults dealt round-robin into the places that are
 * left (so each gets floor or ceil of the same share). Throws "too many people" when a page's budget is below
 * the number of children, or the family is larger than MAX_MEMBERS.
 */
export function fallbackPlan(people, pageNumbers, budgets = {}, modernPages) {
  const n = people.length;
  const P = pageNumbers.length;
  const kids = people.filter((p) => isChildAge(p.ageGroup)).map((p) => p.id);
  const grand = modernOnly(people, modernPages).map((p) => p.id);
  const modern = new Set((modernPages ?? []).map(Number));
  const adults = people.filter((p) => !isChildAge(p.ageGroup) && !grand.includes(p.id)).map((p) => p.id);
  const dflt = defaultBudget(kids.length);
  const small = pageNumbers.find((num) => (budgets[num] ?? dflt) < kids.length);
  const fail = () =>
    new Error(
      `too many people: ${n} people cannot fit on ${P} page(s) (${kids.length} children must be on every page${small === undefined ? "" : `, page ${small} has room for ${budgets[small] ?? dflt}`}; at most ${MAX_MEMBERS} people)`,
    );
  if (n < 1 || n > MAX_MEMBERS || small !== undefined) throw fail();
  const plan = {};
  let at = 0;
  for (const num of [...pageNumbers].sort((a, b) => a - b)) {
    let room = Math.min(budgets[num] ?? dflt, n) - kids.length;
    plan[num] = [...kids];
    if (modern.has(num)) {
      const g = grand.slice(0, Math.max(room, 0));
      plan[num].push(...g);
      room -= g.length;
    }
    room = Math.min(room, adults.length);
    for (let i = 0; i < room; i++) plan[num].push(adults[(at + i) % adults.length]);
    if (adults.length) at = (at + Math.max(room, 0)) % adults.length;
  }
  if (checkPlan(people, pageNumbers, plan, budgets, modernPages).length) throw fail();
  return plan;
}

/** Longest hidden-mouse hint an order book page may carry (the validator checks it too). */
export const MOUSE_HINT_MAX = 160;

/** The quality check's mouseSpot field: a hint string, or null when no single mouse was found. */
export const MOUSE_SPOT_SCHEMA = { anyOf: [{ type: "string" }, { type: "null" }] };

/**
 * The quality check's mouseSpot as a reader hint: trimmed, inner whitespace collapsed; null when it is
 * not a string, empty, or longer than MOUSE_HINT_MAX characters.
 */
export function mouseHint(value) {
  if (typeof value !== "string") return null;
  const s = value.replace(/\s+/g, " ").trim();
  return s && s.length <= MOUSE_HINT_MAX ? s : null;
}

/** What the reader calls the mouse when an order book names none (src/pageView.ts). */
const READER_MOUSE_NAME = "Maccabee mouse";

/**
 * A NEW book: a deep copy of the foundation with personalization set and the replaced pictures written in.
 * A replaced page with a picture and a usable `hiddenMouse.hint` (see mouseHint) gets `hiddenMouse: { hint }` (plus `name` when the profile's mouse is not the reader's own default);
 * no other page has one (foundation pages never do).
 */
export function buildOrderBook(foundation, personalization, replaced = {}, profile) {
  if (profile === undefined) throw new Error("buildOrderBook needs the book's family profile (see familyProfile)");
  const book = structuredClone(foundation);
  delete book.family; // the profile and the checks are for the pipeline; readers need only the mouse's name
  delete book.checks;
  const name = profile ? mouseNameOf(profile) : null;
  // Left out when the reader says it anyway, so an order made before the generic builder resumes unchanged.
  const mouseName = name === READER_MOUSE_NAME ? null : name;
  const allowed = new Set(personalizedPages(book).map((p) => p.number));
  for (const key of Object.keys(replaced)) {
    if (!allowed.has(Number(key))) throw new Error(`page ${key} is not a personalized page`);
  }
  for (const page of book.pages) {
    delete page.hiddenMouse;
    const r = replaced[page.number];
    if (!r) continue;
    if (r.image) page.image = { ...page.image, ...structuredClone(r.image) };
    if (r.coloring) page.coloring = { ...page.coloring, ...structuredClone(r.coloring) };
    const hint = r.image ? mouseHint(r.hiddenMouse?.hint) : null;
    if (hint) page.hiddenMouse = mouseName ? { hint, name: mouseName } : { hint };
  }
  book.personalization = structuredClone(personalization);
  return book;
}

/** The order book's personalization block. Never holds photo paths or appearance text. */
export function makePersonalization({ orderId, foundation, family, plan, modes = {}, createdAt }) {
  const out = {
    orderId,
    baseBook: family.baseBook ?? DEFAULT_BOOK_ID,
    foundationVersion: foundation.version,
    createdAt,
  };
  if (family.titleLine) out.titleLine = family.titleLine;
  if (family.dedication) out.dedication = family.dedication;
  out.people = family.people.map((p) => ({
    id: p.id,
    name: p.name,
    role: p.role,
    ageGroup: p.ageGroup,
    mode: modes[p.id] ?? p.mode ?? "described",
  }));
  out.pages = Object.keys(plan)
    .map(Number)
    .sort((a, b) => a - b)
    .map((number) => ({ number, members: [...plan[number]] }));
  return out;
}
