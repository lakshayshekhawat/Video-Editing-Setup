// Instagram pages ("brand kits"). One app serves every page; each project belongs to at most one page.
// Export only: nothing here talks to Instagram.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { STORAGE_ROOT } from "./paths.mjs";

const PAGES_FILE = () => path.join(STORAGE_ROOT, "pages.json");
const HEX = /^#[0-9a-f]{6}$/i;
const LANGS = new Set(["english", "hinglish"]);

function readAll() {
  try {
    const data = JSON.parse(fs.readFileSync(PAGES_FILE(), "utf8"));
    return Array.isArray(data.pages) ? data.pages : [];
  } catch {
    return [];
  }
}

function writeAll(pages) {
  const file = PAGES_FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ pages }, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

export function cleanPageInput(input = {}, existing = {}) {
  const str = (v, max) => String(v ?? "").trim().slice(0, max);
  const name = "name" in input ? str(input.name, 40) : existing.name;
  if (!name) throw new Error("Give the page a name.");
  let handle = "handle" in input ? str(input.handle, 31).replace(/^@+/, "") : existing.handle || "";
  if (handle && !/^[a-z0-9._]{1,30}$/i.test(handle)) throw new Error("Instagram handles use only letters, numbers, dots and underscores.");
  const accent = "accent" in input ? str(input.accent, 7) : existing.accent || "";
  if (accent && !HEX.test(accent)) throw new Error("Accent colour must look like #FFD400.");
  const language = "language" in input ? str(input.language, 12) : existing.language || "english";
  return {
    name,
    handle,
    accent: accent ? accent.toUpperCase() : "",
    defaultStyleId: "defaultStyleId" in input ? str(input.defaultStyleId, 80) : existing.defaultStyleId || "",
    language: LANGS.has(language) ? language : "english",
    captionFooter: "captionFooter" in input ? str(input.captionFooter, 1500) : existing.captionFooter || "",
  };
}

export function listPages() {
  return readAll().sort((a, b) => a.name.localeCompare(b.name));
}

export function getPage(id) {
  if (!id) return null;
  return readAll().find((p) => p.id === id) || null;
}

export function createPage(input) {
  const pages = readAll();
  const clean = cleanPageInput(input);
  if (pages.some((p) => p.name.toLowerCase() === clean.name.toLowerCase())) {
    throw new Error(`A page called "${clean.name}" already exists.`);
  }
  const page = { id: `pg-${crypto.randomUUID().slice(0, 8)}`, ...clean, createdAt: new Date().toISOString() };
  pages.push(page);
  writeAll(pages);
  return page;
}

export function updatePage(id, input) {
  const pages = readAll();
  const idx = pages.findIndex((p) => p.id === id);
  if (idx === -1) return null;
  const clean = cleanPageInput(input, pages[idx]);
  if (pages.some((p, i) => i !== idx && p.name.toLowerCase() === clean.name.toLowerCase())) {
    throw new Error(`A page called "${clean.name}" already exists.`);
  }
  pages[idx] = { ...pages[idx], ...clean, updatedAt: new Date().toISOString() };
  writeAll(pages);
  return pages[idx];
}

// Deleting a page never deletes projects: the caller unassigns them.
export function deletePage(id) {
  const pages = readAll();
  const next = pages.filter((p) => p.id !== id);
  if (next.length === pages.length) return false;
  writeAll(next);
  return true;
}

// A page's accent replaces the style's accent at render time. Other style choices stay.
export function applyPageBrand(style, page) {
  if (!style || !page?.accent) return style;
  return { ...style, palette: { ...(style.palette || {}), accent: page.accent } };
}
