import fs from "node:fs";
import path from "node:path";
import { CAPTION_PROMPT_SNIPPET } from "./post-caption.mjs";

const API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const UPLOAD_BASE = "https://generativelanguage.googleapis.com/upload/v1beta";

const MIME_BY_EXT = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
};

function guessMime(filePath) {
  return MIME_BY_EXT[path.extname(filePath).toLowerCase()] || "application/octet-stream";
}

async function fetchWithRetry(url, options = {}, retries = 2) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        ...options,
        signal: options.signal || AbortSignal.timeout(120_000),
      });
      if ((res.status === 429 || res.status === 503) && attempt < retries) {
        const waitMs = 1500 * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
      }
    }
  }
  throw lastErr || new Error("Gemini request failed");
}

const PREFERRED_MODEL_PATTERNS = [
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash",
  "gemini-3-flash",
  "gemini-2.5-flash",
  "gemini-2.0-flash",
  "hydrogen",
  "flash",
];

export async function listGeminiModels(apiKey) {
  if (!apiKey) throw new Error("Missing Gemini API key");
  const res = await fetchWithRetry(`${API_BASE}/models?key=${encodeURIComponent(apiKey)}`);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `Gemini API returned ${res.status}`);
  }
  const models = (data.models || [])
    .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
    .map((m) => ({
      name: m.name.replace(/^models\//, ""),
      displayName: m.displayName || m.name,
      description: m.description || "",
    }));
  return models;
}

/** Usable text models for this key, best first (the chosen one first, then the preferred list). */
export async function rankFreeModels(apiKey, preferred = "auto") {
  const models = (await listGeminiModels(apiKey)).filter((m) => {
    const n = m.name.toLowerCase();
    return !n.includes("tts") && !n.includes("image") && !n.includes("embed") && !n.includes("audio") && !n.includes("live");
  });
  const order = [];
  const add = (name) => {
    if (name && !order.includes(name)) order.push(name);
  };
  if (preferred && preferred !== "auto") add(models.find((m) => m.name === preferred)?.name);
  for (const pat of PREFERRED_MODEL_PATTERNS) {
    for (const m of models) if (m.name.toLowerCase().includes(pat)) add(m.name);
  }
  return order;
}

export function isQuotaError(err) {
  return /quota|exceeded|rate.?limit|429|resource.?exhausted/i.test(String(err?.message || err || ""));
}

// How many other models to try when one model's free quota is used up.
const MAX_MODEL_FALLBACKS = 3;
// After a fallback succeeds, use that model first for a while instead of re-hitting the exhausted ones.
const FALLBACK_MEMORY_MS = 60 * 60 * 1000;
let fallbackModel = { name: "", until: 0 };

export async function pickBestFreeModel(apiKey, preferred = "auto") {
  const models = await listGeminiModels(apiKey);
  if (!models.length) {
    throw new Error("No Gemini generateContent models available for this key");
  }
  if (preferred && preferred !== "auto") {
    const exact = models.find((m) => m.name === preferred);
    if (exact) return exact.name;
  }
  for (const pat of PREFERRED_MODEL_PATTERNS) {
    const hit = models.find(
      (m) => m.name.toLowerCase().includes(pat) && !m.name.toLowerCase().includes("tts") && !m.name.toLowerCase().includes("image"),
    );
    if (hit) return hit.name;
  }
  return models[0].name;
}

export async function uploadFileToGemini(apiKey, filePath, displayName) {
  const stat = fs.statSync(filePath);
  const mimeType = guessMime(filePath);
  const startRes = await fetchWithRetry(`${UPLOAD_BASE}/files?key=${encodeURIComponent(apiKey)}`, {
    method: "POST",
    headers: {
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(stat.size),
      "X-Goog-Upload-Header-Content-Type": mimeType,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ file: { display_name: displayName || path.basename(filePath) } }),
  });
  if (!startRes.ok) {
    const txt = await startRes.text();
    throw new Error(`Gemini file upload start failed (${startRes.status}): ${txt.slice(0, 240)}`);
  }
  const uploadUrl = startRes.headers.get("x-goog-upload-url");
  if (!uploadUrl) throw new Error("Gemini upload URL missing in response");

  const fileBytes = fs.readFileSync(filePath);
  const finRes = await fetchWithRetry(uploadUrl, {
    method: "POST",
    headers: {
      "Content-Length": String(stat.size),
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize",
    },
    body: fileBytes,
    signal: AbortSignal.timeout(300_000),
  });
  const finData = await finRes.json();
  if (!finRes.ok) {
    throw new Error(finData?.error?.message || `Gemini upload finalize failed (${finRes.status})`);
  }
  let fileObj = finData.file || finData;

  // Poll until video processing finishes
  const startedAt = Date.now();
  while (fileObj.state === "PROCESSING") {
    if (Date.now() - startedAt > 180_000) {
      throw new Error("Timed out waiting for Gemini to process uploaded media");
    }
    await new Promise((r) => setTimeout(r, 2500));
    const checkRes = await fetchWithRetry(`${API_BASE}/${fileObj.name}?key=${encodeURIComponent(apiKey)}`);
    const checkData = await checkRes.json();
    fileObj = checkData.file || checkData;
  }
  if (fileObj.state === "FAILED") {
    throw new Error(`Gemini media processing failed for ${path.basename(filePath)}`);
  }
  return { uri: fileObj.uri, mimeType: fileObj.mimeType || mimeType, name: fileObj.name };
}

export async function deleteGeminiFile(apiKey, fileName) {
  if (!fileName) return;
  try {
    await fetch(`${API_BASE}/${fileName}?key=${encodeURIComponent(apiKey)}`, { method: "DELETE" });
  } catch {
    // non-fatal cleanup
  }
}

function parseGeminiJsonText(text) {
  const cleaned = String(text || "").replace(/^```json\s*/i, "").replace(/```\s*$/i, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) return JSON.parse(match[0]);
    throw new Error("Gemini did not return valid JSON");
  }
}

/**
 * Free-tier limits are per model: when one model's quota is used up, the same request
 * is retried on the next-best model (up to MAX_MODEL_FALLBACKS more). Other errors are not retried here.
 */
export async function generateJsonWithGemini(opts) {
  let candidates = [];
  try {
    candidates = await rankFreeModels(opts.apiKey, opts.model);
  } catch {
    candidates = [];
  }
  if (!candidates.length) return generateJsonOnModel({ ...opts, activeModel: await pickBestFreeModel(opts.apiKey, opts.model) });
  if (fallbackModel.name && Date.now() < fallbackModel.until && candidates.includes(fallbackModel.name)) {
    candidates = [fallbackModel.name, ...candidates.filter((m) => m !== fallbackModel.name)];
  }
  let lastErr;
  for (const [i, activeModel] of candidates.slice(0, MAX_MODEL_FALLBACKS + 1).entries()) {
    try {
      const out = await generateJsonOnModel({ ...opts, activeModel });
      if (i > 0) fallbackModel = { name: activeModel, until: Date.now() + FALLBACK_MEMORY_MS };
      return out;
    } catch (err) {
      lastErr = err;
      // Next model on a used-up quota, a busy/overloaded model or a timeout; any other error is real.
      if (!isQuotaError(err) && !/high demand|overloaded|unavailable|503|timeout|timed out|aborted/i.test(String(err?.message))) throw err;
    }
  }
  throw lastErr;
}

async function generateJsonOnModel({ apiKey, activeModel, parts, temperature = 0.35, useWebSearch = false, withCaption = false }) {
  if (withCaption) parts = [...parts, { text: CAPTION_PROMPT_SNIPPET }];

  const runOnce = async (withSearch) => {
    const payload = {
      contents: [{ role: "user", parts }],
      generationConfig: withSearch
        ? { temperature }
        : { temperature, responseMimeType: "application/json" },
    };
    if (withSearch) {
      payload.tools = [{ google_search: {} }];
    }
    const res = await fetchWithRetry(
      `${API_BASE}/models/${encodeURIComponent(activeModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(180_000),
      },
    );
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error?.message || `Gemini generateContent failed (${res.status})`);
    }
    const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
    if (!text) {
      throw new Error("Gemini returned an empty response");
    }
    return { model: activeModel, data: parseGeminiJsonText(text) };
  };

  if (useWebSearch) {
    try {
      return await runOnce(true);
    } catch {
      return await runOnce(false);
    }
  }
  return await runOnce(false);
}

/**
 * Watches uploaded clips & photos with Gemini and returns a complete reel storyboard plan.
 */
export async function planReelWithGemini({
  apiKey,
  model,
  mediaItems,
  style,
  audioMode,
  transcript,
  musicBeats,
  targetDurationSec,
  language,
  storyPrompt,
  statLabel,
  dayNumber,
  log,
}) {
  const uploaded = [];
  try {
    const parts = [];
    // Upload up to 10 media items (keep within free tier payload/processing budget)
    const itemsToSend = mediaItems.slice(0, 10);
    for (let i = 0; i < itemsToSend.length; i++) {
      const item = itemsToSend[i];
      if (!item || item.role === "music" || item.role === "voiceover" || item.role === "line_vo" || (!item.isImage && !item.hasVideo)) continue;
      if (item.isImage && fs.statSync(item.path).size < 3_500_000) {
        const b64 = fs.readFileSync(item.path).toString("base64");
        parts.push({ text: `Media ID "${item.id}" (photo, ${item.width}x${item.height}, filename: ${item.filename}):` });
        parts.push({ inline_data: { mime_type: guessMime(item.path), data: b64 } });
      } else {
        log?.(`Uploading ${item.filename} for Gemini visual review...`);
        const ref = await uploadFileToGemini(apiKey, item.path, item.filename);
        uploaded.push(ref.name);
        parts.push({
          text: `Media ID "${item.id}" (${item.isImage ? "photo" : "video clip"}, duration: ${item.duration.toFixed(2)}s, hasAudio: ${item.hasAudio}, filename: ${item.filename}):`,
        });
        parts.push({ file_data: { mime_type: ref.mimeType, file_uri: ref.uri } });
      }
    }

    const promptText = `You are a short-form Instagram Reels video director.
Watch the provided clips and photos carefully and build a tight, cohesive 9:16 vertical reel storyboard JSON.

CHOSEN STYLE:
- Name: ${style.name}
- Description: ${style.description}
- Pacing: hook ${style.pacing.hookDurationSec}s, typical shot ${style.pacing.minShotSec}s–${style.pacing.maxShotSec}s, punchInOnLongShots=${style.pacing.punchIn}
- Cards allowed: ${JSON.stringify(style.cards?.types || ["hook", "chapter", "stat"])}
- Language for captions & cards: ${language === "hinglish" ? "Hinglish in Roman script ONLY (never Devanagari)" : "English"}

AUDIO MODE: ${audioMode}
TARGET TOTAL DURATION: ~${targetDurationSec} seconds
USER STORY / CONTEXT: ${storyPrompt || "Create an engaging, well-paced reel from these clips and photos."}
OPTIONAL DAY LABEL: ${dayNumber || ""}
OPTIONAL STAT HIGHLIGHT: ${statLabel || ""}
${transcript?.text ? `TRANSCRIPT (${transcript.audio_duration_secs}s): ${transcript.text}` : "NO SPOKEN TRANSCRIPT."}
${musicBeats?.onsets?.length ? `MUSIC BEAT ONSETS (sec): ${JSON.stringify(musicBeats.onsets.slice(0, 40))} (BPM ~${musicBeats.estimatedBpm})` : ""}

STRICT RULES:
1. Only use Media IDs from the list above. Every shot must fit within the clip's real duration (for photos, pick durationSec 1.4–3.0s and a Ken Burns motion: "zoom-in", "zoom-out", "pan-left", or "pan-right").
2. If audioMode is "voiceover" or "talking", total shot durations should match the spoken audio duration (~${transcript?.audio_duration_secs || targetDurationSec}s).
3. If audioMode is "tts", write a crisp, natural spoken narration script ("narrationScript") that fits ~${targetDurationSec}s (roughly ${Math.round(targetDurationSec * 2.2)} words).
4. If audioMode is "music", create engaging on-screen story cards / text beats so the silent reel tells a clear story set to music.
5. Keep hook headline short (3–7 words, split into "pre" and 1–3 word "key" highlight). Keep chapter/stat/cue text concise so nothing overflows a 1080x1920 phone screen.

Return ONLY valid JSON matching this exact schema:
{
  "title": "Short reel title",
  "narrationScript": "Optional spoken script (required if audioMode is tts, else empty string)",
  "hook": {
    "kicker": "SHORT KICKER",
    "pre": "HOOK START",
    "key": "KEY PHRASE",
    "durationSec": 1.8
  },
  "shots": [
    {
      "mediaId": "exact media id",
      "sourceStartSec": 0.0,
      "durationSec": 2.2,
      "motion": "punch-in | zoom-in | zoom-out | pan-left | pan-right | static",
      "reason": "Why this moment was picked"
    }
  ],
  "cards": [
    {
      "type": "chapter | stat | takeaway",
      "startSec": 3.0,
      "durationSec": 2.6,
      "kicker": "LABEL",
      "headline": "Main card text",
      "subline": "Optional short subline"
    }
  ],
  "cues": [
    {
      "startSec": 8.5,
      "durationSec": 1.4,
      "text": "2-4 WORD CALLOUT"
    }
  ],
  "captionLines": [
    {
      "startSec": 0.2,
      "endSec": 2.4,
      "text": "Short caption line when no transcript exists",
      "highlightWord": "caption"
    }
  ],
  "sfxCues": [
    {
      "timeSec": 1.8,
      "sound": "whoosh-cinematic-fast.wav | whoosh-air.wav | swoosh-transition-vacuum.wav | click-select.wav | pop-long.wav | pop-bubble-alert.wav | chime.mp3 | notification.mp3 | ping.mp3 | typing.mp3 | sparkle.mp3"
    }
  ],
  "coverHint": {
    "timeSec": 1.5,
    "headline": "3-5 WORD COVER TITLE",
    "highlightWord": "TITLE"
  }
}`;

    parts.push({ text: promptText });
    log?.("Asking Gemini to direct the reel...");
    const { model: usedModel, data } = await generateJsonWithGemini({ apiKey, model, parts, withCaption: true });
    return { provider: `gemini:${usedModel}`, plan: data };
  } finally {
    for (const name of uploaded) {
      await deleteGeminiFile(apiKey, name);
    }
  }
}

export async function revisePlanWithGemini({ apiKey, model, currentPlan, feedback, style, language }) {
  const prompt = `Update this existing reel/carousel/post JSON based on the user's plain-English feedback.
Style: ${style.name}. Language: ${language}.
User feedback: "${feedback}"
Current JSON:
${JSON.stringify(currentPlan, null, 2)}

Keep all existing valid mediaIds and schema fields intact, modifying only what the user asked for. Return ONLY valid JSON.`;
  const { model: usedModel, data } = await generateJsonWithGemini({
    apiKey,
    model,
    parts: [{ text: prompt }],
    temperature: 0.25,
  });
  return { provider: `gemini:${usedModel}`, plan: data };
}

/**
 * Plans a 4:5 Photo Post (1 slide) or Carousel (3-6 slides) using Gemini.
 */
export async function planSlidesWithGemini({
  apiKey,
  model,
  mediaItems,
  style,
  format,
  slideCount,
  language,
  storyPrompt,
  statLabel,
  dayNumber,
  log,
}) {
  const uploaded = [];
  try {
    const parts = [];
    const visuals = mediaItems.filter((m) => m.role !== "music" && m.role !== "voiceover" && m.role !== "line_vo" && (m.isImage || m.hasVideo)).slice(0, 8);
    for (const item of visuals) {
      if (item.isImage && fs.statSync(item.path).size < 3_500_000) {
        parts.push({ text: `Media ID "${item.id}" (photo, ${item.filename}):` });
        parts.push({ inline_data: { mime_type: guessMime(item.path), data: fs.readFileSync(item.path).toString("base64") } });
      } else {
        log?.(`Uploading ${item.filename} for Gemini visual planning...`);
        const ref = await uploadFileToGemini(apiKey, item.path, item.filename);
        uploaded.push(ref.name);
        parts.push({ text: `Media ID "${item.id}" (clip, duration: ${item.duration.toFixed(1)}s, ${item.filename}):` });
        parts.push({ file_data: { mime_type: ref.mimeType, file_uri: ref.uri } });
      }
    }

    const targetSlides = format === "photo-post" ? 1 : Math.max(2, Math.min(7, Number(slideCount) || 4));
    const prompt = `You are designing an Instagram ${format === "photo-post" ? "Single Photo Post" : `${targetSlides}-Slide Carousel`} (4:5 portrait, 1080x1350) in the "${style.name}" style.
Style description: ${style.description}
Media mode: ${style.mediaMode === "character" ? "CHARACTER-ONLY (use ONLY the animated Lakshay character on patterned scrapbook paper — NO live photos)" : "PHOTOS & CLIPS (NO animated characters)"}
Language: ${language === "hinglish" ? "Hinglish in Roman script ONLY" : "English"}
Story / Topic: ${storyPrompt || "Turn these visuals into a high-impact post."}
Day label: ${dayNumber || ""}
Stat highlight: ${statLabel || ""}

Return ONLY valid JSON:
{
  "title": "Post title",
  "slides": [
    {
      "mediaId": "${style.mediaMode === "character" ? "" : "exact media id from above (or empty string if text-focused slide)"}",
      "frameTimeSec": 0.8,
      "kicker": "SHORT TAG",
      "headline": "Bold concise headline (3-7 words)",
      "highlightWord": "1-2 word highlight",
      "body": "Short supporting line (max 16 words)",
      "characterPose": "${style.mediaMode === "character" ? "lakshay-3q | lakshay-wave | lakshay-idea | lakshay-normal | lakshay-surprised | lakshay-front" : "none"}"
    }
  ]
}
Provide exactly ${targetSlides} slide(s). Slide 1 must be the strongest hook.`;

    parts.push({ text: prompt });
    log?.(`Asking Gemini to design ${targetSlides} slide(s)...`);
    const { model: usedModel, data } = await generateJsonWithGemini({ apiKey, model, parts, withCaption: true });
    return { provider: `gemini:${usedModel}`, plan: data };
  } finally {
    for (const name of uploaded) {
      await deleteGeminiFile(apiKey, name);
    }
  }
}

/**
 * Plans a Low-Poly 3D Studio AI Video skit (Lakshay & Claude characters only, no live photos).
 */
export async function planAiVideoWithGemini({
  apiKey,
  model,
  castMode = "both",
  audioMode = "tts",
  transcript,
  targetDurationSec = 25,
  language = "english",
  storyPrompt = "",
}) {
  const prompt = `You are directing a 9:16 vertical Low-Poly 3D Studio animated skit for @fatfrybuilds (Gemini Pack style).
CAST ALLOWED: ${castMode === "lakshay" ? "Lakshay ONLY" : castMode === "claude" ? "Claude ONLY" : "Lakshay AND Claude"}
- Lakshay poses: lakshay-normal, lakshay-3q, lakshay-front, lakshay-side, lakshay-surprised, lakshay-frustrated, lakshay-defeated
- Claude poses: claude-deadpan, claude-3q, claude-front, claude-side, claude-blink, claude-brow, claude-smug

RULES:
- Never include live photos. Only the animated characters in a warm-lit dark navy low-poly studio with an ergonomic office chair, wooden desk, front-facing laptop on the table, secondary desk terminal monitor, 6-pane wall terminal rig, warm desk lamp, coffee mug, bookshelf, and window blinds.
- Props must be physically accurate: laptop screen faces the characters/camera (never double-sided).
- Give every beat an explicit physical action ("sitting" | "typing" | "walking" | "standing") and varied camera framing ("desk-shot" | "over-laptop" | "walking-wide" | "two-shot" | "lakshay-closeup" | "claude-closeup") so characters live in the scene and move naturally.
- Start immediately at 0.0s with Beat 1 (do NOT add a generic "WATCH THIS SKIT" banner).
- Speak ONLY the quoted dialogue (NEVER speak stage directions like "Claude, deadpan:").
- Emotion follows the spoken words; Claude stays deadpan.
- Captions are lowercase/casual yellow 2–4 word chunks (NOT full sentences, NOT all-caps).
- Keyword stickers: bold outlined 1–2 word sticker at the top (e.g. SIX AGENTS, HOOK, PM, QA), max 1 per beat.
- End card beats marked "caption only" must have "silent": true and "isEndcard": true.
- Language: ${language === "hinglish" ? "Hinglish in Roman script ONLY" : "English"}.
- Target total duration: ~${targetDurationSec}s.
- Audio mode: ${audioMode}.
${transcript?.text ? `VOICEOVER TRANSCRIPT (${transcript.audio_duration_secs}s): ${transcript.text}` : ""}
USER IDEA / SCRIPT: ${storyPrompt || "Lakshay runs six AI coding agents at once and misses prompts until Claude drops a deadpan punchline."}

Return ONLY valid JSON:
{
  "title": "Short skit title",
  "narrationScript": "Full spoken dialogue combined naturally for TTS (~${Math.round(targetDurationSec * 2.2)} words)",
  "beats": [
    {
      "durationSec": 2.4,
      "speaker": "lakshay | claude | announcement",
      "emotion": "frustrated | overwhelmed | calm | relaxed | deadpan | neutral",
      "action": "sitting | typing | walking | standing",
      "spokenLine": "Exact spoken line (or CTA text if silent end card)",
      "silent": false,
      "isEndcard": false,
      "pauseAfterSec": 0.22,
      "lakshayPose": "lakshay-frustrated",
      "claudePose": "claude-deadpan",
      "camera": "desk-shot | over-laptop | walking-wide | two-shot | lakshay-closeup | claude-closeup",
      "activeTerminal": "LEAD | FRONTEND | DESIGNER | QA | PM | BACKEND | ALL | ",
      "props": ["laptop", "chair", "terminals", "desk-terminal"],
      "keywordSticker": "Optional 1-2 word top sticker or empty string",
      "caption": "2-4 word chunk or full spokenLine",
      "highlightWord": "word"
    }
  ],
  "sfxCues": [
    { "timeSec": 1.8, "sound": "pop-bubble-alert.wav | click-select.wav | whoosh-cinematic-fast.wav | swoosh-transition-vacuum.wav | notification.mp3 | typing.mp3 | chime.mp3" }
  ],
  "coverHint": {
    "timeSec": 1.5,
    "headline": "3-4 WORD COVER",
    "highlightWord": "COVER"
  }
}`;
  const { model: usedModel, data } = await generateJsonWithGemini({
    apiKey,
    model,
    parts: [{ text: prompt }],
    temperature: 0.4,
    withCaption: true,
  });
  return { provider: `gemini:${usedModel}`, plan: data };
}

/**
 * Plans a multi-scene 9:16 Paper-Cutout Scrapbook Story reel (works with 0 or more optional photos/clips).
 */
export async function planPaperCutWithGemini({
  apiKey,
  model,
  mediaItems = [],
  audioMode = "tts",
  transcript = null,
  targetDurationSec = 30,
  language = "english",
  storyPrompt = "",
  characterMode = "none",
  paperTheme = "builder-kraft",
  paperLayout = "auto-mix",
}) {
  const visuals = mediaItems.filter((m) => m.role !== "music" && m.role !== "voiceover" && m.role !== "line_vo" && (m.isImage || m.hasVideo));
  const mediaSummary = visuals.length
    ? `OPTIONAL UPLOADED VISUALS (${visuals.length}): ${visuals.map((v) => `${v.id} (${v.isImage ? "photo" : `clip ${v.duration.toFixed(1)}s`}, ${v.filename})`).join(", ")}`
    : "OPTIONAL UPLOADED VISUALS: NONE (pure paper-cutout scenes only; set mediaIds: [] and mediaLayout: 'none').";

  const layoutHint =
    paperLayout === "tech-grid"
      ? "ONLY use: clipboard-note, paper-grid-stamp, crumpled-kraft, clothesline-frame."
      : paperLayout === "kraft-poster"
        ? "ONLY use: crumpled-kraft, paper-grid-stamp, clipboard-note, arch-checkerboard."
        : "Rotate across: clipboard-note, sunburst-swirl, paper-grid-stamp, crumpled-kraft, arch-checkerboard, clothesline-frame.";

  const prompt = `You are directing a 9:16 vertical Paper-Cutout Scrapbook Story reel (theme: ${paperTheme}, layout: ${paperLayout}).
${mediaSummary}
Optional character cutout stickers: ${characterMode === "lakshay" ? "Allowed (subtle die-cut paper sticker only, max 1-2 beats)" : "NONE (do not include character stickers)"}.
Language: ${language === "hinglish" ? "Hinglish in Roman script ONLY" : "English"}.
Audio mode: ${audioMode}.
Target duration: ~${targetDurationSec}s.
${transcript?.text ? `VOICEOVER TRANSCRIPT (${transcript.audio_duration_secs}s): ${transcript.text}` : ""}
USER IDEA / SCRIPT: ${storyPrompt || "A candid, witty creator story told with paper cutouts, realistic prop stickers, and bold kinetic text."}

SCENE LAYOUTS: ${layoutHint}
REALISTIC TOPIC STICKER ("heroSticker"): Pick the sticker that matches what is being said in that beat!
- "agents" (when talking about AI agents, bots, team, employees)
- "terminal" (when talking about terminals, CLI, screens, logs, watching monitors)
- "laptop" (when talking about computers, laptops, coding, desk)
- "hook" (when talking about hooks, triggers, automation scripts)
- "notification" (when talking about alerts, questions, permissions, calling out)
- "doc" (when talking about docs, guides, comments, notes)
- "tv" | "camera" | "megaphone" | "none"

Return ONLY valid JSON:
{
  "title": "Short reel title",
  "narrationScript": "Full natural spoken voiceover (~${Math.round(targetDurationSec * 2.3)} words)",
  "beats": [
    {
      "durationSec": 3.4,
      "scene": "clipboard-note | sunburst-swirl | paper-grid-stamp | crumpled-kraft | arch-checkerboard | clothesline-frame",
      "spokenLine": "Exact natural voiceover line for this scene",
      "kicker": "SHORT TAG (e.g. 6 AGENTS or HOOK.SH or empty)",
      "headline": "2-6 word main visual headline",
      "highlightWord": "1-2 word highlight",
      "subline": "Optional short typed subline (> ...)",
      "statNumber": "Optional big number (e.g. 6 or 4,000) or empty string",
      "textStyle": "typewriter | marker-highlight | stamp-box | bold-outline | ransom-cutout",
      "heroSticker": "agents | terminal | laptop | hook | notification | doc | tv | camera | megaphone | none",
      "props": ["paperclip", "star"],
      "mediaIds": [],
      "mediaLayout": "none | single-polaroid | grid-2x2 | clothesline",
      "characterSticker": "none"
    }
  ],
  "sfxCues": [
    { "timeSec": 0.4, "sound": "pop-bubble-alert.wav | click-select.wav | pop-long.wav | whoosh-air.wav | swoosh-transition-vacuum.wav | notification.mp3 | typing.mp3 | sparkle.mp3" }
  ],
  "coverHint": {
    "timeSec": 1.0,
    "headline": "SHORT COVER",
    "highlightWord": "COVER"
  }
}`;
  const { model: usedModel, data } = await generateJsonWithGemini({
    apiKey,
    model,
    parts: [{ text: prompt }],
    temperature: 0.45,
    withCaption: true,
  });
  return { provider: `gemini:${usedModel}`, plan: data };
}

export async function generateStructuredScriptWithGemini({
  apiKey,
  model,
  idea = "",
  format = "reel",
  audioMode = "tts",
  castMode = "both",
  language = "english",
  targetDurationSec = 25,
  slideCount = 4,
}) {
  const isHybrid = audioMode === "hybrid";
  const formatGuide =
    format === "ai-video"
      ? `FORMAT: Low-Poly 3D Studio AI Video (animated desk scene with Lakshay, a 6-pane terminal wall, laptop, mug, and Claude floating beside him).
- Cast setting: ${castMode}.
- Write visual cues in [brackets] (desk/terminal/laptop/close-up/walking + optional keyword stickers like "sticker HOOK") followed by spoken dialogue lines.
- Characters allowed: ${isHybrid || audioMode === "tts" ? "Me: (Lakshay's personal lines), Claude: (dry deadpan commentary), Narrator: (short voice announcements or callouts)" : "spoken dialogue lines matching the scene"}.
- Include a final silent visual CTA beat: [End card, caption only]\n"..."`
      : format === "paper-cut"
        ? `FORMAT: 9:16 Paper-Cutout Scrapbook Story (pure multi-layout tactile paper cards, kinetic stamps, clipped screenshots, and topic-matched die-cut stickers — ZERO 3D office/desk/room/camera directions!).
- Do NOT write [sitting at desk], [camera close-up], or room stage directions.
- Each line = 1 punchy visual beat (~6-14 spoken words) for one animated paper card.
${
  isHybrid
    ? `- AUDIO IS HYBRID (My Voice + AI Narrator): Format EVERY spoken line starting with either "Me: " (your personal story, struggle, action, takeaway) or "Narrator: " (punchy hook/system alert/stat/definition/CTA) — and optionally 1 dry aside "Claude: " ONLY if natural. Never omit the prefix!`
    : `- AUDIO IS SINGLE VOICE: Write clean flowing lines with NO [brackets] and NO "Me:"/"Narrator:" speaker labels (1 line per card beat, ~6-8 lines total).`
}`
        : format === "carousel"
          ? `FORMAT: ${slideCount}-Slide Educational / Storytelling Instagram Carousel (4:5 portrait cards).
- Format cleanly with "Slide 1 (Hook): ...", "Slide 2: ...", up to "Slide ${slideCount} (CTA): ...". Keep each slide crisp (max 18 words per slide).`
          : format === "photo-post"
            ? `FORMAT: Single 4:5 Editorial Photo Post.
- Output 1 bold hook headline + 1 punchy sub-takeaway line + short CTA line.`
            : `FORMAT: Short-form Vertical Action Reel (~${targetDurationSec}s, fast visual cuts).
${
  isHybrid
    ? `- AUDIO IS HYBRID: Tag each spoken beat with "Me: " (personal story) or "Narrator: " (hook, callout, or CTA) so they split cleanly in the voice studio.`
    : `- Write 5-7 crisp, high-retention spoken voiceover lines (1 line per beat, no [brackets] or speaker prefixes).`
}`;

  const prompt = `First search the web for current viral Instagram Reels & YouTube Shorts hook structures in AI, coding, productivity, and builder niches. Use those live insights to craft a scroll-stopping script tailored specifically to this format and narration mode.

RAW IDEA: "${idea}"
LANGUAGE: ${language === "hinglish" ? "Hinglish in Roman script ONLY (no Devanagari)" : "Natural conversational English"}
TARGET LENGTH: ~${format === "carousel" ? `${slideCount} slides` : `${targetDurationSec} seconds`} (keep natural clarity over speed; do not compress the proposition)

MANDATORY 4-PART SCRIPT STRUCTURE:
1. **3-Second Hook (0-3s):** A vivid, pattern-interrupt opener using what's working right now in viral tech/builder reels so viewers stop scrolling immediately.
2. **Personal Story / Founder Problem:** Your first-person experience — why you built this and the exact bottleneck you hit.
3. **Educational Core / Clear Proposition:** Plain-English explanation of how it works and why the viewer benefits.
4. **Comment Keyword CTA:** Ask viewers to comment a single simple trigger word (e.g., HOOK or a topic word) so you can send them the exact setup steps.

${formatGuide}

Return ONLY valid JSON (no markdown commentary outside JSON):
{
  "title": "Short punchy project title (3-6 words)",
  "viralityInsight": "1-2 brief sentences sharing what trending hook angle from search was applied and why it stops the scroll.",
  "script": "The complete formatted script ready to paste directly into the Story/Script box (using \\n newlines between beats)",
  "notes": "1 brief plain-English sentence describing how the script was adapted for this format and voice mode."
}`;

  const { model: usedModel, data } = await generateJsonWithGemini({
    apiKey,
    model,
    parts: [{ text: prompt }],
    temperature: 0.5,
    withCaption: true,
    useWebSearch: true,
  });
  return {
    provider: `gemini:${usedModel}`,
    title: String(data?.title || "").trim(),
    viralityInsight: String(data?.viralityInsight || "").trim(),
    script: String(data?.script || "").trim(),
    notes: String(data?.notes || "").trim(),
    postCaption: String(data?.postCaption || "").trim(),
    hashtags: Array.isArray(data?.hashtags) ? data.hashtags.map(String) : [],
  };
}

/**
 * Watches raw reference reels + material notes and extracts a reusable Style blueprint.
 */
export async function analyzeStyleWithGemini({
  apiKey,
  model,
  styleName,
  notes,
  refAnalyses,
  materialFiles,
  log,
}) {
  const uploaded = [];
  try {
    const parts = [];
    for (const ref of refAnalyses.slice(0, 3)) {
      log?.(`Uploading reference reel ${ref.filename} to Gemini...`);
      const up = await uploadFileToGemini(apiKey, ref.path, ref.filename);
      uploaded.push(up.name);
      parts.push({
        text: `Reference Reel "${ref.filename}" (measured: ${ref.metrics.duration}s, ${ref.metrics.cutCount} cuts, avg shot ${ref.metrics.avgShotSec}s, dominant colors ${ref.metrics.palette.join(", ")}):`,
      });
      parts.push({ file_data: { mime_type: up.mimeType, file_uri: up.uri } });
    }

    for (const mat of materialFiles.slice(0, 5)) {
      if (mat.isImage && fs.statSync(mat.path).size < 3_500_000) {
        parts.push({ text: `Brand/style material image "${mat.filename}":` });
        parts.push({ inline_data: { mime_type: guessMime(mat.path), data: fs.readFileSync(mat.path).toString("base64") } });
      }
    }

    const prompt = `Analyze these raw reference reels and user materials to create a reusable Reel Style definition named "${styleName}".
User notes: "${notes || "Extract the exact editing rhythm, visual tone, typography, captions, and transitions."}"

Return ONLY valid JSON with this exact schema:
{
  "name": "${styleName}",
  "description": "2-sentence plain English description of the style",
  "palette": {
    "bg": "#0b0d10",
    "primaryText": "#FFFFFF",
    "accent": "#FFD400",
    "outline": "#000000",
    "cardBg": "#efe9dc",
    "cardText": "#17130e",
    "cardBorder": "#f26a1b"
  },
  "typography": {
    "displayFont": "Montserrat",
    "bodyFont": "Montserrat",
    "uppercaseHeadlines": true,
    "captionStyle": "outline | dark-strip | pill | clean",
    "captionPosition": "lower-third | middle-lower | center",
    "captionSizePx": 56
  },
  "pacing": {
    "hookDurationSec": 1.8,
    "minShotSec": 1.2,
    "maxShotSec": 3.0,
    "punchIn": true,
    "photoMotion": "zoom-in",
    "transitionStyle": "hard-cut"
  },
  "cards": {
    "variant": "paper-grid | dark-glass | clean-editorial | bold-minimal",
    "types": ["hook", "chapter", "stat", "takeaway"],
    "position": "upper | center"
  },
  "colorGrade": "eq=contrast=1.10:saturation=1.18:gamma=0.98,unsharp=5:5:0.5",
  "audio": {
    "maxSfx": 6,
    "musicDuckVolume": 0.22
  },
  "rules": [
    "3 to 5 concise actionable editing rules derived from the reference reels"
  ]
}`;
    parts.push({ text: prompt });
    log?.("Extracting visual & editing style with Gemini...");
    const { model: usedModel, data } = await generateJsonWithGemini({ apiKey, model, parts });
    return { provider: `gemini:${usedModel}`, style: data };
  } finally {
    for (const name of uploaded) {
      await deleteGeminiFile(apiKey, name);
    }
  }
}
