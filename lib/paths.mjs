import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const STUDIO_ROOT = path.resolve(__dirname, "..");
export const ANTIGRAVITY_ROOT = path.resolve(STUDIO_ROOT, "..");
export const HERK_KIT_ROOT = path.join(ANTIGRAVITY_ROOT, "herk-edit-kit");
export const FATFRY_ROOT = path.join(ANTIGRAVITY_ROOT, "fatfrytries");

// REEL_STUDIO_STORAGE lets tests and trial runs use a separate folder instead of the real projects.
export const STORAGE_ROOT = process.env.REEL_STUDIO_STORAGE
  ? path.resolve(process.env.REEL_STUDIO_STORAGE)
  : path.join(STUDIO_ROOT, "storage");
export const PROJECTS_DIR = path.join(STORAGE_ROOT, "projects");
export const STYLES_DIR = path.join(STORAGE_ROOT, "styles");
export const VOICE_CLONES_DIR = path.join(STORAGE_ROOT, "_voice_clones");
export const CONFIG_PATH = path.join(STORAGE_ROOT, "config.json");
export const PUBLIC_DIR = path.join(STUDIO_ROOT, "public");
export const PYTHON_HELPERS_DIR = path.join(STUDIO_ROOT, "python");
export const VOICE_CLONE_PY = path.join(PYTHON_HELPERS_DIR, "voice_clone.py");
export const VOICE_CLONE_PYTHON = path.join(STUDIO_ROOT, ".voice-clone-venv", "Scripts", "python.exe");

export const HYPERFRAMES_MJS = path.join(
  HERK_KIT_ROOT,
  "node_modules",
  "hyperframes",
  "bin",
  "hyperframes.mjs",
);
export const GSAP_PATH = path.join(HERK_KIT_ROOT, "node_modules", "gsap", "dist", "gsap.min.js");
export const BRAND_FONTS_DIR = path.join(FATFRY_ROOT, "brand", "fonts");
export const SFX_DIR = path.join(FATFRY_ROOT, "sfx");

export function ensureStorageDirs() {
  fs.mkdirSync(STORAGE_ROOT, { recursive: true });
  fs.mkdirSync(PROJECTS_DIR, { recursive: true });
  fs.mkdirSync(STYLES_DIR, { recursive: true });
}

export function sanitizeSlug(raw, fallback = "item") {
  const cleaned = String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || fallback;
}

export function safeJoin(baseDir, ...parts) {
  const target = path.resolve(baseDir, ...parts);
  const rel = path.relative(path.resolve(baseDir), target);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("Invalid path outside allowed directory");
  }
  return target;
}

export function readDotEnvKey(name) {
  const envPath = path.join(HERK_KIT_ROOT, ".env");
  if (!fs.existsSync(envPath)) return "";
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    if (k === name) {
      return trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    }
  }
  return "";
}

export function loadConfig() {
  ensureStorageDirs();
  const defaults = {
    geminiApiKey: "",
    geminiModel: "auto",
    mode: "auto", // auto | gemini | offline
    ollamaModel: "llama3.2:3b",
    defaultLanguage: "english",
  };
  let saved = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      saved = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    } catch {
      saved = {};
    }
  }
  const merged = { ...defaults, ...saved };
  if (!merged.geminiApiKey) {
    merged.geminiApiKey = process.env.GEMINI_API_KEY || readDotEnvKey("GEMINI_API_KEY") || "";
  }
  return merged;
}

export function saveConfig(partial) {
  const current = loadConfig();
  const next = { ...current, ...partial };
  ensureStorageDirs();
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), "utf8");
  return next;
}
