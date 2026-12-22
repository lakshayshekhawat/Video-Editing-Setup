import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PROJECTS_DIR, sanitizeSlug, safeJoin } from "./paths.mjs";
import { probeMedia, createThumbnail, listVoiceClones } from "./media.mjs";

export function createProject({
  title = "Untitled Reel",
  styleId = "paper-grid-action",
  format = "reel",
  characterOverlay = "auto",
} = {}) {
  const datePart = new Date().toISOString().slice(0, 10);
  const id = `${sanitizeSlug(title, "reel")}-${datePart}-${crypto.randomUUID().slice(0, 4)}`;
  const dir = safeJoin(PROJECTS_DIR, id);
  fs.mkdirSync(path.join(dir, "media"), { recursive: true });
  fs.mkdirSync(path.join(dir, "thumbs"), { recursive: true });
  fs.mkdirSync(path.join(dir, "build"), { recursive: true });
  fs.mkdirSync(path.join(dir, "renders"), { recursive: true });

  const cleanFormat = ["reel", "carousel", "photo-post", "ai-video", "paper-cut"].includes(format) ? format : "reel";
  const effectiveStyleId =
    cleanFormat === "ai-video" ? "gemini-pack-3d" : cleanFormat === "paper-cut" ? "paper-cut-story" : styleId;
  const effectiveCharacter =
    cleanFormat === "paper-cut" && (!characterOverlay || characterOverlay === "auto") ? "none" : characterOverlay;

  // The user's own cloned voice (newest clone) narrates by default; built-in voices are the fallback.
  const cloneVoice = listVoiceClones()[0]?.id || "";
  const meta = {
    id,
    title,
    format: cleanFormat, // reel | carousel | photo-post | ai-video | paper-cut
    styleId: effectiveStyleId,
    characterOverlay: effectiveCharacter, // auto | none | lakshay | claude | both
    audioMode: cleanFormat === "ai-video" || cleanFormat === "paper-cut" ? "tts" : "auto", // auto | talking | voiceover | music | tts | hybrid
    voiceId: cleanFormat === "paper-cut" || cleanFormat === "reel" ? cloneVoice || "am_michael" : "",
    voiceLakshay: cleanFormat === "ai-video" || cleanFormat === "paper-cut" ? cloneVoice || "am_michael" : "",
    voiceClaude: cleanFormat === "ai-video" ? "bm_george" : "",
    voiceAnnouncement: cleanFormat === "ai-video" ? "af_nova" : "",
    lineVoices: {},
    paperTheme: cleanFormat === "paper-cut" ? "builder-kraft" : "",
    paperLayout: cleanFormat === "paper-cut" ? "auto-mix" : "",
    paperColors: cleanFormat === "paper-cut" ? { bg: "#f4efe6", card: "#fffdf9", accent: "#f97316", text: "#111827" } : null,
    language: "english",
    targetDurationSec: 25,
    slideCount: 4,
    storyIdea: "",
    storyPrompt: "",
    dayNumber: "",
    statLabel: "",
    media: [],
    status: "draft",
    previewFrames: [],
    outputSlides: [],
    draftUrl: null,
    finalUrl: null,
    coverUrl: null,
    providerUsed: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta, null, 2), "utf8");
  return meta;
}

export function getProject(projectId) {
  const slug = sanitizeSlug(projectId, "");
  if (!slug) return null;
  const dir = safeJoin(PROJECTS_DIR, slug);
  const metaPath = path.join(dir, "meta.json");
  if (!fs.existsSync(metaPath)) return null;
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  const planPath = path.join(dir, "plan.json");
  const plan = fs.existsSync(planPath) ? JSON.parse(fs.readFileSync(planPath, "utf8")) : null;
  return { ...meta, dir, plan };
}

export function listProjects() {
  fs.mkdirSync(PROJECTS_DIR, { recursive: true });
  const entries = fs.readdirSync(PROJECTS_DIR, { withFileTypes: true });
  const out = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const p = getProject(ent.name);
    if (p) {
      const { dir: _dir, ...rest } = p;
      out.push(rest);
    }
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function saveProjectMeta(projectId, patch) {
  const proj = getProject(projectId);
  if (!proj) throw new Error("Project not found");
  const { dir, plan: _plan, ...current } = proj;
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(next, null, 2), "utf8");
  return { ...next, dir };
}

// Throws away everything generated for a project (frames, slides, videos, cover, plan) and keeps
// what the user made: title, script, settings, clips and recorded voice lines.
export function discardGeneratedOutput(projectId) {
  const proj = getProject(projectId);
  if (!proj) throw new Error("Project not found");
  const failed = [];
  const remove = (target) => {
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch {
      failed.push(path.basename(target));
    }
  };
  const rendersDir = path.join(proj.dir, "renders");
  if (fs.existsSync(rendersDir)) {
    for (const ent of fs.readdirSync(rendersDir)) remove(path.join(rendersDir, ent));
  }
  remove(path.join(proj.dir, "plan.json"));
  remove(path.join(proj.dir, "raw-plan.json"));
  const buildDir = path.join(proj.dir, "build");
  if (fs.existsSync(buildDir)) {
    for (const ent of fs.readdirSync(buildDir)) remove(path.join(buildDir, ent));
  }
  const saved = saveProjectMeta(projectId, {
    status: "draft",
    previewFrames: [],
    outputSlides: [],
    draftUrl: null,
    finalUrl: null,
    coverUrl: null,
    voicePending: false,
  });
  return { project: saved, failed };
}

export function saveProjectPlan(projectId, plan) {
  const proj = getProject(projectId);
  if (!proj) throw new Error("Project not found");
  fs.writeFileSync(path.join(proj.dir, "plan.json"), JSON.stringify(plan, null, 2), "utf8");
  return plan;
}

export function deleteProject(projectId) {
  const proj = getProject(projectId);
  if (!proj) return false;
  fs.rmSync(proj.dir, { recursive: true, force: true });
  return true;
}

export async function registerUploadedMedia(
  projectId,
  filename,
  savedPath,
  explicitRole = "auto",
  { replaceSameRole = false, lineIndex = null } = {},
) {
  const proj = getProject(projectId);
  if (!proj) throw new Error("Project not found");
  const info = await probeMedia(savedPath);

  let role = explicitRole;
  if (role === "auto") {
    if (info.isImage) role = "photo";
    else if (!info.hasVideo && info.hasAudio) role = "voiceover";
    else role = "clip";
  }

  const parsedLineIdx =
    lineIndex !== null && lineIndex !== "" && Number.isFinite(Number(lineIndex))
      ? Number(lineIndex)
      : undefined;

  const mediaId = `m-${crypto.randomUUID().slice(0, 6)}`;
  let thumbRel = null;
  if (info.isImage || info.hasVideo) {
    const thumbFile = `${mediaId}.jpg`;
    const thumbAbs = path.join(proj.dir, "thumbs", thumbFile);
    try {
      await createThumbnail(savedPath, thumbAbs, info.isImage);
      thumbRel = `/media/projects/${proj.id}/thumbs/${thumbFile}`;
    } catch {
      thumbRel = null;
    }
  }

  const item = {
    id: mediaId,
    filename,
    role,
    ...(parsedLineIdx !== undefined ? { lineIndex: parsedLineIdx } : {}),
    path: savedPath,
    url: `/media/projects/${proj.id}/media/${encodeURIComponent(path.basename(savedPath))}`,
    thumbUrl: thumbRel,
    isImage: info.isImage,
    hasVideo: info.hasVideo,
    hasAudio: info.hasAudio,
    duration: info.duration,
    width: info.width,
    height: info.height,
    fps: info.fps,
  };

  let existingMedia = proj.media || [];
  if (replaceSameRole) {
    const matchesTarget = (m) =>
      role === "line_vo" && parsedLineIdx !== undefined
        ? m.role === "line_vo" && Number(m.lineIndex) === parsedLineIdx
        : m.role === role;
    for (const old of existingMedia.filter(matchesTarget)) {
      try {
        if (old.path && old.path !== savedPath && fs.existsSync(old.path)) fs.unlinkSync(old.path);
      } catch {
        // ignore
      }
    }
    existingMedia = existingMedia.filter((m) => !matchesTarget(m));
  }

  const nextMedia = [...existingMedia, item];
  saveProjectMeta(proj.id, { media: nextMedia });
  return item;
}

export function removeProjectMedia(projectId, mediaId) {
  const proj = getProject(projectId);
  if (!proj) throw new Error("Project not found");
  const target = (proj.media || []).find((m) => m.id === mediaId);
  if (target) {
    try {
      if (fs.existsSync(target.path)) fs.unlinkSync(target.path);
      if (target.rawPath && fs.existsSync(target.rawPath)) fs.unlinkSync(target.rawPath);
    } catch {
      // ignore
    }
  }
  const nextMedia = (proj.media || []).filter((m) => m.id !== mediaId);
  return saveProjectMeta(proj.id, { media: nextMedia });
}
