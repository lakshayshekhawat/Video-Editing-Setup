// "Say it like this": rewrites text just before it is spoken, so the AI voice pronounces tech words right.
// Only the spoken text changes; on-screen captions keep the original words.
import fs from "node:fs";
import path from "node:path";
import { STORAGE_ROOT } from "./paths.mjs";

const FILE = () => path.join(STORAGE_ROOT, "pronunciations.json");
const MAX_ENTRIES = 300;

/** Reads "word = say it like this" lines into entries; blank lines and # comments are skipped. */
export function parsePronunciationText(text) {
  const entries = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const word = line.slice(0, eq).trim().slice(0, 80);
    const say = line.slice(eq + 1).trim().slice(0, 160);
    if (word && say) entries.push({ word, say });
    if (entries.length >= MAX_ENTRIES) break;
  }
  return entries;
}

export function formatPronunciationText(entries) {
  return (entries || []).map((e) => `${e.word} = ${e.say}`).join("\n");
}

export function loadPronunciations() {
  try {
    const data = JSON.parse(fs.readFileSync(FILE(), "utf8"));
    return Array.isArray(data?.entries) ? data.entries : [];
  } catch {
    return [];
  }
}

export function savePronunciations(entries) {
  fs.mkdirSync(path.dirname(FILE()), { recursive: true });
  fs.writeFileSync(FILE(), JSON.stringify({ entries }, null, 2), "utf8");
  return entries;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// How common file extensions are said.
const EXT_SAY = {
  sh: "S H", js: "J S", mjs: "M J S", ts: "T S", tsx: "T S X", jsx: "J S X", py: "P Y", md: "M D",
  json: "jason", html: "H T M L", css: "C S S", yml: "yaml", yaml: "yaml", txt: "text", env: "env",
  csv: "C S V", pdf: "P D F", png: "P N G", jpg: "J peg", mp4: "M P 4", wav: "wave", sql: "S Q L",
  io: "I O", ai: "A I", dev: "dev", app: "app", com: "com",
};

// Letters read one by one.
const ACRONYMS = ["QA", "PM", "UI", "UX", "CTA", "CLI", "IDE", "API", "AI", "SDK", "MCP", "LLM", "URL", "CSS", "HTML", "JSON", "PR", "CI", "CD", "VS"];
const ACRONYM_SAY = { JSON: "jason" };

/** Built-in rules for words written like code. Runs after the owner's own list. */
export function applyBuiltInRules(text) {
  let t = String(text || "");
  // ~/ at the start of a path: say "home"
  t = t.replace(/~\//g, "home slash ");
  // file names like notify.sh or .env -> "notify dot S H"
  t = t.replace(/(^|[\s/(["'])(\.?)([A-Za-z0-9_-]*)\.([A-Za-z0-9]{1,5})(?=$|[\s,!?;:)"'\]]|\.(?:\s|$))/g, (m, pre, lead, name, ext) => {
    const say = EXT_SAY[ext.toLowerCase()];
    if (!say) return m;
    return `${pre}${name ? name.replace(/[_-]+/g, " ") + " " : ""}dot ${say}`;
  });
  // hidden folders like /.claude -> "dot claude"
  t = t.replace(/(^|[\s/])\.([A-Za-z][A-Za-z0-9_-]*)/g, "$1dot $2");
  t = t.replace(/\band\/or\b/gi, "and or");
  t = t.replace(/\b(he|she|him|her|his)\/(she|he|her|him|hers)\b/gi, "$1 or $2");
  // paths: a/b -> "a slash b" (only between word characters, so "and/or" style still reads naturally)
  t = t.replace(/([A-Za-z0-9])\/(?=[A-Za-z0-9.])/g, "$1 slash ");
  // snake_case -> spaced words
  t = t.replace(/([A-Za-z0-9])_+(?=[A-Za-z0-9])/g, "$1 ");
  // camelCase -> spaced words (notifyUser -> notify User)
  t = t.replace(/([a-z])([A-Z][a-z])/g, "$1 $2");
  // @handle -> "at handle"
  t = t.replace(/(^|\s)@([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)/g, (m, pre, h) => `${pre}at ${h.replace(/[_.]+/g, " ")}`);
  // acronyms spelled out
  for (const a of ACRONYMS) {
    t = t.replace(new RegExp(`\\b${a}s?\\b`, "g"), (m) => {
      const base = ACRONYM_SAY[a] || a.split("").join(".") + ".";
      return m.endsWith("s") && m.length > a.length ? `${base}s` : base;
    });
  }
  t = t.replace(/\bi'd\b/gi, "I'd");
  // "A.I." at the end of a sentence must not become "A.I.."
  t = t.replace(/([A-Z])\.\.(?=\s|$)/g, "$1.");
  return t.replace(/[ \t]{2,}/g, " ").trim();
}

/** Applies the owner's list (whole words, any case), then the built-in rules. */
export function applyPronunciations(text, entries = loadPronunciations()) {
  let t = String(text || "");
  // Longest first, so "hook.sh" wins over "hook".
  const sorted = [...(entries || [])].filter((e) => e?.word).sort((a, b) => b.word.length - a.word.length);
  const placeholders = [];
  for (const { word, say } of sorted) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(word)}(?![\\p{L}\\p{N}_])`, "giu");
    t = t.replace(re, () => {
      placeholders.push(say);
      return `\u0000${placeholders.length - 1}\u0000`;
    });
  }
  // Built-in rules must not rewrite what the owner chose, so their words are held aside meanwhile.
  t = applyBuiltInRules(t);
  return t.replace(/\u0000(\d+)\u0000/g, (_, i) => placeholders[Number(i)]);
}
