import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import {
  PROJECTS_DIR,
  PUBLIC_DIR,
  STORAGE_ROOT,
  STYLES_DIR,
  VOICE_CLONES_DIR,
  ensureStorageDirs,
  loadConfig,
  safeJoin,
  sanitizeSlug,
  saveConfig,
} from "./lib/paths.mjs";
import {
  AVAILABLE_TTS_VOICES,
  checkTooling,
  createVoiceClone,
  deleteVoiceClone,
  generateVoicePreview,
  getAllAvailableVoices,
  isVoiceCloneReady,
  listVoiceClones,
  polishAudioFile,
  probeMedia,
} from "./lib/media.mjs";
import { checkOllamaStatus, estimateDialogueDuration, generateStructuredScriptOffline, parseScriptLinesForUi } from "./lib/local-ai.mjs";
import { generateStructuredScriptWithGemini, listGeminiModels, pickBestFreeModel } from "./lib/gemini.mjs";
import { createJob, enqueueJob, getJob, hasActiveJob } from "./lib/jobs.mjs";
import { listPages, getPage, createPage, updatePage, deletePage } from "./lib/pages.mjs";
import {
  createProject,
  deleteProject,
  getProject,
  listProjects,
  registerUploadedMedia,
  removeProjectMedia,
  discardGeneratedOutput,
  saveProjectMeta,
} from "./lib/projects.mjs";
import {
  analyzeReferenceForStyle,
  deleteStyle,
  getAiVideoStyle,
  getPaperCutStyle,
  getStyle,
  listStyles,
  saveStyle,
} from "./lib/styles.mjs";
import { prepareAndPreviewFrames, renderConfirmedReel, scaledLog } from "./lib/composer.mjs";
import { checkRequest } from "./lib/security.mjs";
import { nextCaptionFields } from "./lib/post-caption.mjs";
import { normalizeCaptionLook } from "./lib/caption-look.mjs";
import { formatPronunciationText, loadPronunciations, parsePronunciationText, savePronunciations } from "./lib/pronunciation.mjs";

const PORT = Number(process.env.PORT || 4173);
const HOST = "127.0.0.1";
const DRAFTS_DIR = path.join(STORAGE_ROOT, "_style_drafts");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function readJsonBody(req, limitBytes = 2_000_000) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limitBytes) throw new Error("Request body too large");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? JSON.parse(raw) : {};
}

function serveFileWithRange(req, res, filePath, downloadName = null) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME[ext] || "application/octet-stream";
  const headers = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };
  if (downloadName) {
    headers["Content-Disposition"] = `attachment; filename="${downloadName}"`;
  }

  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) {
      res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
      res.end();
      return;
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(stat.size - 1, Number(match[2])) : stat.size - 1;
    if (start > end || start >= stat.size) {
      res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
      res.end();
      return;
    }
    headers["Content-Range"] = `bytes ${start}-${end}/${stat.size}`;
    headers["Content-Length"] = end - start + 1;
    res.writeHead(206, headers);
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  headers["Content-Length"] = stat.size;
  res.writeHead(200, headers);
  fs.createReadStream(filePath).pipe(res);
}

function maskConfig(cfg) {
  const k = cfg.geminiApiKey || "";
  return {
    hasGeminiKey: Boolean(k),
    geminiKeyMasked: k ? `${k.slice(0, 4)}...${k.slice(-4)}` : "",
    geminiModel: cfg.geminiModel,
    mode: cfg.mode,
    ollamaModel: cfg.ollamaModel,
    defaultLanguage: cfg.defaultLanguage,
  };
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const method = req.method || "GET";

  // Health & tooling status
  if (method === "GET" && pathname === "/api/health") {
    const cfg = loadConfig();
    const tools = checkTooling();
    const ollama = await checkOllamaStatus(cfg.ollamaModel);
    return sendJson(res, 200, {
      ok: true,
      studioVersion: "2.1",
      tools,
      ollama,
      config: maskConfig(cfg),
    });
  }

  // Voice pronunciation list ("word = say it like this"), used for every AI voice
  if (method === "GET" && pathname === "/api/pronunciations") {
    return sendJson(res, 200, { text: formatPronunciationText(loadPronunciations()) });
  }
  if (method === "PUT" && pathname === "/api/pronunciations") {
    const body = await readJsonBody(req);
    const before = formatPronunciationText(loadPronunciations());
    const entries = savePronunciations(parsePronunciationText(body.text));
    const after = formatPronunciationText(entries);
    // The list changes how voices sound: drafts made with AI voice must remake it on the next render.
    let marked = 0;
    if (before !== after) {
      for (const p of listProjects()) {
        const full = getProject(p.id);
        if (!full || !["tts", "hybrid"].includes(full.audioMode)) continue;
        if (!fs.existsSync(path.join(full.dir, "build", "index.html")) || full.voicePending) continue;
        saveProjectMeta(full.id, { voicePending: true });
        marked++;
      }
    }
    return sendJson(res, 200, { text: after, count: entries.length, projectsToRevoice: marked });
  }

  // Config
  if (method === "GET" && pathname === "/api/config") {
    return sendJson(res, 200, maskConfig(loadConfig()));
  }

  if (method === "POST" && pathname === "/api/config") {
    const body = await readJsonBody(req);
    const patch = {};
    if (typeof body.geminiApiKey === "string") {
      const trimmed = body.geminiApiKey.trim();
      if (trimmed !== "__KEEP__") patch.geminiApiKey = trimmed;
    }
    if (typeof body.geminiModel === "string") patch.geminiModel = body.geminiModel.trim() || "auto";
    if (["auto", "gemini", "offline"].includes(body.mode)) patch.mode = body.mode;
    if (typeof body.ollamaModel === "string") patch.ollamaModel = body.ollamaModel.trim() || "llama3.2:3b";
    if (["english", "hinglish"].includes(body.defaultLanguage)) patch.defaultLanguage = body.defaultLanguage;
    const saved = saveConfig(patch);
    return sendJson(res, 200, maskConfig(saved));
  }

  if (method === "POST" && pathname === "/api/config/test-gemini") {
    const body = await readJsonBody(req);
    const cfg = loadConfig();
    const key =
      typeof body.geminiApiKey === "string" && body.geminiApiKey.trim() && body.geminiApiKey.trim() !== "__KEEP__"
        ? body.geminiApiKey.trim()
        : cfg.geminiApiKey;
    if (!key) return sendJson(res, 400, { ok: false, error: "Please paste a Gemini API key first." });
    const models = await listGeminiModels(key);
    const picked = await pickBestFreeModel(key, body.geminiModel || cfg.geminiModel);
    return sendJson(res, 200, {
      ok: true,
      pickedModel: picked,
      models: models.slice(0, 20),
    });
  }

  // Jobs
  const jobMatch = /^\/api\/jobs\/([^/]+)$/.exec(pathname);
  if (method === "GET" && jobMatch) {
    const job = getJob(jobMatch[1]);
    if (!job) return sendJson(res, 404, { error: "Job not found" });
    return sendJson(res, 200, job);
  }

  // Estimate natural voice duration before rendering preview frames
  const projEstMatch = /^\/api\/projects\/([^/]+)\/estimate-duration$/.exec(pathname);
  if (method === "POST" && projEstMatch) {
    const proj = getProject(projEstMatch[1]);
    if (!proj) return sendJson(res, 404, { error: "Project not found" });
    const body = await readJsonBody(req);
    const est = estimateDialogueDuration({
      storyPrompt: body.storyPrompt ?? proj.storyPrompt ?? "",
      format: body.format || proj.format || "reel",
      castMode: body.castMode || proj.characterOverlay || "both",
      audioMode: body.audioMode || proj.audioMode || "tts",
      projMedia: proj.media || [],
      lineVoices: body.lineVoices || proj.lineVoices || {},
      targetDurationSec: body.targetDurationSec ?? proj.targetDurationSec ?? 25,
    });
    return sendJson(res, 200, est);
  }

  // Generate structured script from raw idea using Gemini (tailored to active tab + audio mode)
  if (method === "POST" && pathname === "/api/scripts/generate") {
    const body = await readJsonBody(req);
    const idea = String(body.idea || "").trim();
    if (!idea) return sendJson(res, 400, { error: "Please enter a script idea first." });
    const cfg = loadConfig();
    const params = {
      idea,
      format: body.format || "reel",
      audioMode: body.audioMode || "tts",
      castMode: body.castMode || "both",
      language: body.language || "english",
      targetDurationSec: Number(body.targetDurationSec) || 25,
      slideCount: Number(body.slideCount) || 4,
    };
    let result;
    if (cfg.mode !== "offline" && cfg.geminiApiKey) {
      try {
        result = await generateStructuredScriptWithGemini({
          apiKey: cfg.geminiApiKey,
          model: cfg.geminiModel,
          ...params,
        });
      } catch (err) {
        if (cfg.mode === "gemini") return sendJson(res, 502, { error: err.message });
        result = await generateStructuredScriptOffline({ ollamaModel: cfg.ollamaModel, ...params });
      }
    } else {
      result = await generateStructuredScriptOffline({ ollamaModel: cfg.ollamaModel, ...params });
    }
    // Fill the post caption from the idea + new script, unless the owner wrote their own.
    const capProj = body.projectId ? getProject(String(body.projectId)) : null;
    if (capProj) {
      const fields = nextCaptionFields({
        project: capProj,
        footer: getPage(capProj.pageId)?.captionFooter || "",
        ai: result,
        idea,
        script: result?.script || "",
        title: result?.title || capProj.title || "",
      });
      if (fields) {
        saveProjectMeta(capProj.id, fields);
        result = { ...result, postCaptionFilled: fields.postCaption };
      }
    }
    return sendJson(res, 200, result);
  }

  // Parse script into lines for Hybrid Voice Studio
  if (method === "POST" && pathname === "/api/scripts/parse") {
    const body = await readJsonBody(req);
    const lines = parseScriptLinesForUi({
      storyPrompt: body.storyPrompt || "",
      format: body.format || "ai-video",
      castMode: body.castMode || "both",
    });
    return sendJson(res, 200, { lines });
  }

  // Voices (Kokoro TTS + Local Cloned Voices list, preview, and cloning)
  if (method === "GET" && pathname === "/api/voices") {
    return sendJson(res, 200, {
      voices: getAllAvailableVoices(),
      clones: listVoiceClones(),
      cloneAvailable: isVoiceCloneReady(),
    });
  }
  if (method === "POST" && pathname === "/api/voices/clone") {
    if (!isVoiceCloneReady()) {
      return sendJson(res, 503, { error: "Local voice cloning environment is not installed." });
    }
    const cloneName = String(url.searchParams.get("name") || "My Cloned Voice").trim();
    const rawName = path.basename(url.searchParams.get("filename") || `ref-${Date.now()}.wav`);
    const tmpDir = path.join(VOICE_CLONES_DIR, "_tmp");
    fs.mkdirSync(tmpDir, { recursive: true });
    const tmpUpload = path.join(tmpDir, `${Date.now()}-${rawName.replace(/[^a-zA-Z0-9._-]+/g, "_")}`);
    await pipeline(req, fs.createWriteStream(tmpUpload));

    const job = createJob("clone-voice", "voices", `Clone voice "${cloneName}"`);
    enqueueJob(job, async ({ log }) => {
      try {
        const profile = await createVoiceClone({ name: cloneName, inputAudioPath: tmpUpload, log });
        return { clone: profile };
      } finally {
        try { if (fs.existsSync(tmpUpload)) fs.unlinkSync(tmpUpload); } catch {}
      }
    });
    return sendJson(res, 202, { jobId: job.id });
  }
  const voiceCloneDelMatch = /^\/api\/voices\/clone\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && voiceCloneDelMatch) {
    deleteVoiceClone(voiceCloneDelMatch[1]);
    return sendJson(res, 200, { ok: true });
  }
  if (method === "GET" && pathname === "/api/voices/preview") {
    const voiceId = url.searchParams.get("voice") || "am_michael";
    const cacheDir = path.join(STORAGE_ROOT, "_voice_previews");
    const wavPath = await generateVoicePreview(voiceId, cacheDir);
    const buf = fs.readFileSync(wavPath);
    res.writeHead(200, {
      "Content-Type": "audio/wav",
      "Content-Length": buf.length,
      "Cache-Control": "public, max-age=86400",
    });
    res.end(buf);
    return;
  }

  // Styles (regular saved styles only; AI Video & Paper-Cut styles kept separate)
  if (method === "GET" && pathname === "/api/styles") {
    return sendJson(res, 200, {
      styles: listStyles(),
      aiVideoStyle: getAiVideoStyle(),
      paperCutStyle: getPaperCutStyle(),
    });
  }

  if (method === "POST" && pathname === "/api/styles/draft") {
    fs.mkdirSync(DRAFTS_DIR, { recursive: true });
    const draftId = crypto.randomUUID().slice(0, 10);
    const dir = safeJoin(DRAFTS_DIR, draftId);
    fs.mkdirSync(path.join(dir, "refs"), { recursive: true });
    fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
    return sendJson(res, 201, { draftId });
  }

  const styleUploadMatch = /^\/api\/styles\/draft\/([^/]+)\/upload$/.exec(pathname);
  if (method === "PUT" && styleUploadMatch) {
    const draftId = sanitizeSlug(styleUploadMatch[1], "");
    const dir = safeJoin(DRAFTS_DIR, draftId);
    if (!fs.existsSync(dir)) return sendJson(res, 404, { error: "Style draft not found" });
    const kind = url.searchParams.get("kind") === "material" ? "assets" : "refs";
    const rawName = path.basename(url.searchParams.get("filename") || `file-${Date.now()}.mp4`);
    const safeName = `${Date.now()}-${rawName.replace(/[^a-zA-Z0-9._-]+/g, "_")}`;
    const dest = safeJoin(dir, kind, safeName);
    await pipeline(req, fs.createWriteStream(dest));
    return sendJson(res, 200, { ok: true, filename: rawName, savedName: safeName, kind });
  }

  const styleAnalyzeMatch = /^\/api\/styles\/draft\/([^/]+)\/analyze$/.exec(pathname);
  if (method === "POST" && styleAnalyzeMatch) {
    const draftId = sanitizeSlug(styleAnalyzeMatch[1], "");
    const dir = safeJoin(DRAFTS_DIR, draftId);
    if (!fs.existsSync(dir)) return sendJson(res, 404, { error: "Style draft not found" });
    const body = await readJsonBody(req);
    const styleName = String(body.name || "Custom Style").trim();
    const notes = String(body.notes || "").trim();
    const cfg = loadConfig();

    const job = createJob("analyze-style", draftId, `Analyze style "${styleName}"`);
    enqueueJob(job, async ({ log }) => {
      const result = await analyzeReferenceForStyle({
        stagingDir: dir,
        styleName,
        notes,
        config: cfg,
        log,
      });
      return {
        draftId,
        provider: result.provider,
        style: result.style,
        measurements: result.refAnalyses.map((r) => ({
          filename: r.filename,
          duration: r.metrics.duration,
          cutCount: r.metrics.cutCount,
          avgShotSec: r.metrics.avgShotSec,
          palette: r.metrics.palette,
        })),
      };
    });
    return sendJson(res, 202, { jobId: job.id });
  }

  if (method === "POST" && pathname === "/api/styles") {
    const body = await readJsonBody(req);
    const draftId = body.draftId ? sanitizeSlug(body.draftId, "") : "";
    const draftDir = draftId ? safeJoin(DRAFTS_DIR, draftId) : null;
    const saved = saveStyle(body.style || body, { draftDir });
    if (draftDir && fs.existsSync(draftDir)) {
      fs.rmSync(draftDir, { recursive: true, force: true });
    }
    return sendJson(res, 201, { style: saved });
  }

  const styleDeleteMatch = /^\/api\/styles\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && styleDeleteMatch) {
    deleteStyle(styleDeleteMatch[1]);
    return sendJson(res, 200, { ok: true });
  }

  // Projects
  if (method === "GET" && pathname === "/api/pages") {
    return sendJson(res, 200, { pages: listPages() });
  }
  if (method === "POST" && pathname === "/api/pages") {
    const body = await readJsonBody(req);
    try {
      return sendJson(res, 201, { page: createPage(body) });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }
  const pageMatch = /^\/api\/pages\/([^/]+)$/.exec(pathname);
  if (pageMatch && (method === "PUT" || method === "DELETE")) {
    const id = pageMatch[1];
    if (method === "PUT") {
      const body = await readJsonBody(req);
      try {
        const page = updatePage(id, body);
        if (!page) return sendJson(res, 404, { error: "Page not found" });
        return sendJson(res, 200, { page });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
    if (!deletePage(id)) return sendJson(res, 404, { error: "Page not found" });
    // Projects of a deleted page stay; they just no longer belong to a page.
    let unassigned = 0;
    for (const p of listProjects()) {
      if (p.pageId === id) {
        saveProjectMeta(p.id, { pageId: "" });
        unassigned++;
      }
    }
    return sendJson(res, 200, { ok: true, unassigned });
  }

  if (method === "GET" && pathname === "/api/projects") {
    return sendJson(res, 200, { projects: listProjects() });
  }

  if (method === "POST" && pathname === "/api/projects") {
    const body = await readJsonBody(req);
    const page = body.pageId ? getPage(String(body.pageId)) : null;
    const format = body.format || "reel";
    const usesPickedStyle = ["reel", "carousel", "photo-post"].includes(format);
    const proj = createProject({
      title: body.title || "Untitled Reel",
      styleId: (usesPickedStyle && page?.defaultStyleId) || body.styleId || "paper-grid-action",
      format,
      characterOverlay: body.characterOverlay || "auto",
    });
    if (!page) return sendJson(res, 201, { project: proj });
    // Copy the page's defaults once, at creation; the user can still change them per project.
    const patch = {
      pageId: page.id,
      language: page.language || proj.language,
      postCaption: page.captionFooter ? `\n\n${page.captionFooter}` : "",
    };
    if (proj.paperColors && page.accent) patch.paperColors = { ...proj.paperColors, accent: page.accent };
    const saved = saveProjectMeta(proj.id, patch);
    const { dir: _dir, ...rest } = saved;
    return sendJson(res, 201, { project: rest });
  }

  const projMatch = /^\/api\/projects\/([^/]+)$/.exec(pathname);
  if (projMatch) {
    const pid = projMatch[1];
    if (method === "GET") {
      const p = getProject(pid);
      if (!p) return sendJson(res, 404, { error: "Project not found" });
      const { dir: _dir, ...rest } = p;
      return sendJson(res, 200, { project: rest });
    }
    if (method === "PUT") {
      const body = await readJsonBody(req);
      const allowed = {};
      for (const k of [
        "title",
        "pageId",
        "postCaption",
        "format",
        "styleId",
        "characterOverlay",
        "audioMode",
        "voiceId",
        "voiceLakshay",
        "voiceClaude",
        "voiceAnnouncement",
        "lineVoices",
        "paperTheme",
        "paperLayout",
        "paperColors",
        "language",
        "targetDurationSec",
        "slideCount",
        "storyIdea",
        "storyPrompt",
        "dayNumber",
        "statLabel",
        "media",
      ]) {
        if (k in body) allowed[k] = body[k];
      }
      if ("captionsOff" in body) allowed.captionsOff = body.captionsOff === true;
      if ("captionLook" in body) allowed.captionLook = normalizeCaptionLook(body.captionLook);
      // A voice setting changed after the voice was made: the next draft render must remake the voice.
      const before = getProject(pid);
      const voiceKeys = ["audioMode", "voiceId", "voiceLakshay", "voiceClaude", "voiceAnnouncement", "lineVoices", "language"];
      const voiceChanged = before && voiceKeys.some((k) => k in allowed && JSON.stringify(allowed[k] ?? null) !== JSON.stringify(before[k] ?? null));
      const nextAudio = allowed.audioMode ?? before?.audioMode;
      if (voiceChanged && (nextAudio === "tts" || nextAudio === "hybrid") && fs.existsSync(path.join(before.dir, "build", "index.html"))) {
        allowed.voicePending = true;
      }
      const updated = saveProjectMeta(pid, allowed);
      const { dir: _dir, ...rest } = updated;
      return sendJson(res, 200, { project: rest });
    }
    if (method === "DELETE") {
      deleteProject(pid);
      return sendJson(res, 200, { ok: true });
    }
  }

  const projUploadMatch = /^\/api\/projects\/([^/]+)\/upload$/.exec(pathname);
  if (method === "PUT" && projUploadMatch) {
    const proj = getProject(projUploadMatch[1]);
    if (!proj) return sendJson(res, 404, { error: "Project not found" });
    const role = url.searchParams.get("role") || "auto";
    const replaceSameRole = url.searchParams.get("replace") === "1";
    const lineIndex = url.searchParams.get("lineIndex");
    const rawName = path.basename(url.searchParams.get("filename") || `clip-${Date.now()}.mp4`);
    const safeName = `${Date.now()}-${rawName.replace(/[^a-zA-Z0-9._-]+/g, "_")}`;
    const dest = safeJoin(proj.dir, "media", safeName);
    await pipeline(req, fs.createWriteStream(dest));
    const item = await registerUploadedMedia(proj.id, rawName, dest, role, { replaceSameRole, lineIndex });
    return sendJson(res, 200, { item });
  }

  const projPolishMatch = /^\/api\/projects\/([^/]+)\/media\/([^/]+)\/polish$/.exec(pathname);
  if (method === "POST" && projPolishMatch) {
    const pid = projPolishMatch[1];
    const mid = projPolishMatch[2];
    const proj = getProject(pid);
    if (!proj) return sendJson(res, 404, { error: "Project not found" });
    const target = (proj.media || []).find((m) => m.id === mid);
    if (!target) return sendJson(res, 404, { error: "Media item not found" });
    const body = await readJsonBody(req);

    // Back up original unedited file once so repeated tweaks stay clean
    let rawPath = target.rawPath;
    if (!rawPath || !fs.existsSync(rawPath)) {
      const ext = path.extname(target.path) || ".wav";
      rawPath = path.join(proj.dir, "media", `_orig_${target.id}${ext}`);
      fs.copyFileSync(target.path, rawPath);
    }

    let nextPath = target.path;
    let nextDuration = target.duration;
    let nextEdits = null;

    if (body.resetOriginal) {
      fs.copyFileSync(rawPath, nextPath);
      const info = await probeMedia(nextPath);
      nextDuration = info.duration;
    } else {
      const wavOut = target.path.toLowerCase().endsWith(".wav")
        ? target.path
        : target.path.replace(/\.[^.]+$/, "") + ".wav";
      const opts = {
        speed: Number(body.speed) || 1.0,
        studioPunch: body.studioPunch !== false,
        trimStartSec: Number(body.trimStartSec) || 0,
        trimEndSec: Number(body.trimEndSec) || 0,
        trimMidSilences: body.trimMidSilences !== false,
      };
      const resPolish = await polishAudioFile(rawPath, wavOut, opts);
      if (wavOut !== target.path && fs.existsSync(target.path)) {
        try { fs.unlinkSync(target.path); } catch {}
      }
      nextPath = resPolish.path;
      nextDuration = resPolish.duration;
      nextEdits = opts;
    }

    const baseFile = path.basename(nextPath);
    const updatedItem = {
      ...target,
      path: nextPath,
      rawPath,
      filename: target.filename.replace(/\.[^.]+$/, "") + path.extname(nextPath),
      url: `/media/projects/${proj.id}/media/${encodeURIComponent(baseFile)}?t=${Date.now()}`,
      duration: nextDuration,
      audioEdits: nextEdits,
    };
    const nextMedia = (proj.media || []).map((m) => (m.id === mid ? updatedItem : m));
    const saved = saveProjectMeta(proj.id, { media: nextMedia });
    const { dir: _dir, ...rest } = saved;
    return sendJson(res, 200, { item: updatedItem, project: rest });
  }

  const projMediaDelMatch = /^\/api\/projects\/([^/]+)\/media\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && projMediaDelMatch) {
    const updated = removeProjectMedia(projMediaDelMatch[1], projMediaDelMatch[2]);
    const { dir: _dir, ...rest } = updated;
    return sendJson(res, 200, { project: rest });
  }

  const projDiscardMatch = /^\/api\/projects\/([^/]+)\/discard$/.exec(pathname);
  if (method === "POST" && projDiscardMatch) {
    const pid = projDiscardMatch[1];
    if (!getProject(pid)) return sendJson(res, 404, { error: "Project not found" });
    if (hasActiveJob(pid)) {
      return sendJson(res, 409, { error: "This project is still building. Wait for it to finish, then discard." });
    }
    const { project, failed } = discardGeneratedOutput(pid);
    const { dir: _dir, ...rest } = project;
    return sendJson(res, 200, { project: rest, failed });
  }

  const projGenMatch = /^\/api\/projects\/([^/]+)\/(preview-frames|revise|revise-draft|render|export)$/.exec(pathname);
  if (method === "POST" && projGenMatch) {
    const pid = projGenMatch[1];
    const action = projGenMatch[2];
    const proj = getProject(pid);
    if (!proj) return sendJson(res, 404, { error: "Project not found" });
    const body = await readJsonBody(req);
    const cfg = loadConfig();

    const job = createJob(action, pid, `${action} ${proj.title}`);
    enqueueJob(job, async ({ log }) => {
      if (action === "preview-frames" || action === "revise") {
        const feedback = action === "revise" ? String(body.feedback || "").trim() : "";
        return prepareAndPreviewFrames({
          projectId: pid,
          config: cfg,
          feedback,
          log,
        });
      }
      if (action === "revise-draft") {
        const feedback = String(body.feedback || "").trim();
        // A draft change re-plans and makes the voice in one build, then renders.
        const prep = await prepareAndPreviewFrames({
          projectId: pid,
          config: cfg,
          feedback,
          log: scaledLog(log, 0, 45),
          withVoice: true,
        });
        const rendered = await renderConfirmedReel({
          projectId: pid,
          quality: "draft",
          log,
          config: cfg,
          progressFrom: 45,
        });
        return { ...rendered, warning: prep?.warning || "" };
      }
      const quality = action === "export" || body.quality === "high" ? "high" : "draft";
      return renderConfirmedReel({
        projectId: pid,
        quality,
        log,
        config: cfg,
      });
    });
    return sendJson(res, 202, { jobId: job.id });
  }

  return sendJson(res, 404, { error: "API route not found" });
}

function handleStaticOrMedia(req, res, url) {
  const pathname = decodeURIComponent(url.pathname);

  if (pathname.startsWith("/media/projects/")) {
    const parts = pathname.replace(/^\/media\/projects\//, "").split("/").filter(Boolean);
    if (parts.length < 3) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const [pid, folder, ...rest] = parts;
    if (!["media", "thumbs", "renders"].includes(folder)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    const filePath = safeJoin(PROJECTS_DIR, sanitizeSlug(pid), folder, ...rest);
    const dl = url.searchParams.get("download") === "1" ? path.basename(filePath) : null;
    serveFileWithRange(req, res, filePath, dl);
    return;
  }

  if (pathname.startsWith("/media/voice-clones/")) {
    const parts = pathname.replace(/^\/media\/voice-clones\//, "").split("/").filter(Boolean);
    if (parts.length < 2) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const [slug, ...rest] = parts;
    const filePath = safeJoin(VOICE_CLONES_DIR, sanitizeSlug(slug), ...rest);
    serveFileWithRange(req, res, filePath);
    return;
  }

  if (pathname.startsWith("/media/styles/")) {
    const parts = pathname.replace(/^\/media\/styles\//, "").split("/").filter(Boolean);
    if (parts.length < 2) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const [sid, ...rest] = parts;
    const filePath = safeJoin(STYLES_DIR, sanitizeSlug(sid), ...rest);
    serveFileWithRange(req, res, filePath);
    return;
  }

  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const filePath = safeJoin(PUBLIC_DIR, rel);
  serveFileWithRange(req, res, filePath);
}

ensureStorageDirs();
listStyles();

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
    const guard = checkRequest({ method: req.method, pathname: url.pathname, headers: req.headers }, PORT);
    if (!guard.ok) {
      req.resume();
      return sendJson(res, 403, { error: guard.reason });
    }
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
    } else {
      handleStaticOrMedia(req, res, url);
    }
  } catch (err) {
    const status = err?.message?.includes("outside") ? 403 : 500;
    if (!res.headersSent) {
      sendJson(res, status, { error: err?.message || "Internal server error" });
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Reel Studio running at http://${HOST}:${PORT}`);
});
