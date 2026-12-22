import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { applyPageBrand, getPage } from "./pages.mjs";
import {
  ANTIGRAVITY_ROOT,
  BRAND_FONTS_DIR,
  GSAP_PATH,
  HERK_KIT_ROOT,
  HYPERFRAMES_MJS,
  SFX_DIR,
  STUDIO_ROOT,
  STYLES_DIR,
} from "./paths.mjs";
import {
  detectMusicBeatsLocal,
  extractCoverFrame,
  normalizeAudio48k,
  preparePhotoAsset,
  prepareStudioPack,
  prepareVideoClip,
  runProcess,
  synthesizeCharacterSpeech,
  synthesizeDialogueTrack,
  synthesizeLocalTts,
  transcribeAudioLocal,
} from "./media.mjs";
import { planAiVideoWithGemini, planPaperCutWithGemini, planReelWithGemini, planSlidesWithGemini, revisePlanWithGemini } from "./gemini.mjs";
import { parseScriptLinesForUi, planAiVideoOffline, planPaperCutOffline, planReelOffline, planSlidesOffline, revisePlanOffline } from "./local-ai.mjs";
import { getProject, saveProjectMeta, saveProjectPlan } from "./projects.mjs";
import { buildTokensCss, getAiVideoStyle, getPaperCutStyle, getStyle } from "./styles.mjs";
import { nextCaptionFields } from "./post-caption.mjs";
import { captionLookCss, captionsEnabled } from "./caption-look.mjs";

// ---- Voice timing: frames are built without AI voice; the voice is made when the draft is rendered ----

const RAW_PLAN_FILE = "raw-plan.json";

/** AI-made voice (TTS / cloned / hybrid lines) is deferred to the draft. Uploaded or clip audio is not. */
export function voiceIsDeferred(audioMode) {
  return audioMode === "tts" || audioMode === "hybrid";
}

function saveRawPlan(proj, rawPlan) {
  fs.writeFileSync(path.join(proj.dir, RAW_PLAN_FILE), JSON.stringify({ format: proj.format, plan: rawPlan ?? null }, null, 2), "utf8");
}

/** The AI's own plan (before timing was derived from it), if it was made for this project's current format. */
function loadRawPlan(proj) {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(proj.dir, RAW_PLAN_FILE), "utf8"));
    return saved?.format === proj.format && saved.plan ? saved.plan : null;
  } catch {
    return null;
  }
}

/** Fills the post caption from the AI answer (or a simple offline one), unless the owner wrote their own. */
function applyAutoCaption(projIn, ai, title) {
  try {
    const proj = getProject(projIn.id) || projIn; // re-read: the owner may have typed since the job started
    const fields = nextCaptionFields({
      project: proj,
      footer: getPage(proj.pageId)?.captionFooter || "",
      ai,
      idea: proj.storyIdea || proj.storyPrompt || "",
      script: proj.storyPrompt || "",
      title: title || proj.title || "",
    });
    if (fields) saveProjectMeta(proj.id, fields);
  } catch {
    // a caption problem must never fail a build
  }
}

function describeGeminiError(err) {
  const msg = String(err?.message || err || "");
  if (/quota|exceeded|rate.?limit|429|resource.?exhausted/i.test(msg)) {
    if (/per.?minute|PerMinute/i.test(msg)) return "Gemini's per-minute limit was hit; wait a minute and try again.";
    if (/per.?day|PerDay/i.test(msg)) return "Gemini's free daily limit is used up (it resets daily).";
    return "Gemini's free usage limit is reached (see aistudio.google.com/rate-limit).";
  }
  return `Gemini failed: ${msg.slice(0, 160)}`;
}

/**
 * Applies the owner's change request to the plan with Gemini, then the local backup.
 * If no AI could read the request and nothing changed, throws BEFORE anything is rebuilt,
 * so the owner gets a clear "not applied" message instead of an identical rebuild.
 */
async function revisePlanWithAnyAi({ config, currentPlan, feedback, style, language, log }) {
  const useGemini = config.mode !== "offline" && Boolean(config.geminiApiKey);
  let reason = config.mode === "offline" ? "The app is set to offline mode." : useGemini ? "" : "No Gemini key is set.";
  if (useGemini) {
    try {
      log("Applying your change with Gemini...", 26, "Updating storyboard");
      const res = await revisePlanWithGemini({ apiKey: config.geminiApiKey, model: config.geminiModel, currentPlan, feedback, style, language });
      if (isDeepStrictEqual(res.plan, currentPlan)) {
        throw new Error(
          "Your change was NOT applied, and your frames were left as they were. The AI found nothing in the reel's plan to change for this request (it may be about an image file rather than the script or layout).",
        );
      }
      return res;
    } catch (err) {
      if (/NOT applied/.test(String(err?.message))) throw err;
      if (config.mode === "gemini") throw err;
      reason = describeGeminiError(err);
      log(`${reason} Trying the local backup...`, 26, "Updating storyboard");
    }
  }
  const off = await revisePlanOffline({ ollamaModel: config.ollamaModel, currentPlan, feedback });
  const unchanged = isDeepStrictEqual(off.plan, currentPlan);
  if (unchanged && String(off.provider || "").startsWith("ollama")) {
    throw new Error("Your change was NOT applied, and your frames were left as they were. The local AI found nothing in the plan to change for this request.");
  }
  if (String(off.provider || "").startsWith("ollama")) return off;
  if (unchanged) {
    throw new Error(
      `Your change was NOT applied, and your frames were left as they were. ${reason} The local backup AI (Ollama) isn't running, and the basic offline fallback only understands simple requests like "faster" or "slower". Try again when Gemini is available.`,
    );
  }
  const warning = `Only part of your change may have been applied. ${reason} The offline fallback only handles speed ("faster"/"slower") and closing-line changes; anything else in your request was skipped.`;
  log(warning, 26, "Updating storyboard");
  return { ...off, warning };
}

function isCharacterOnlyStyle(style) {
  return style?.mediaMode === "character" || style?.cards?.variant === "scrapbook-sticker-character";
}

function discoverSfxMap() {
  const dirs = [
    path.join(ANTIGRAVITY_ROOT, "sfx"),
    SFX_DIR,
    path.join(ANTIGRAVITY_ROOT, ".agents", "skills", "media-use", "audio", "assets", "sfx"),
    ANTIGRAVITY_ROOT,
  ];
  const map = new Map();
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!/\.(wav|mp3|m4a|ogg)$/i.test(f)) continue;
      const full = path.join(dir, f);
      try {
        if (!map.has(f) && fs.statSync(full).isFile()) {
          map.set(f, full);
        }
      } catch {
        // ignore
      }
    }
  }
  return map;
}

function buildSfxTimeline({ rawCues = [], autoEvents = [], totalDurationSec = 10, buildSfxDir = null, maxCues = 14 } = {}) {
  const sfxMap = discoverSfxMap();
  if (!sfxMap.size) return [];

  const pickSound = (candidates = [], fallbackIdx = 0) => {
    for (const c of candidates) {
      if (sfxMap.has(c)) return c;
    }
    const keys = Array.from(sfxMap.keys());
    return keys[fallbackIdx % keys.length];
  };

  const candidates = [];
  for (const sx of Array.isArray(rawCues) ? rawCues : []) {
    if (sx?.sound && sfxMap.has(sx.sound)) {
      candidates.push({ timeSec: Number(sx.timeSec) || 0, sound: sx.sound });
    }
  }
  for (let i = 0; i < autoEvents.length; i++) {
    const ev = autoEvents[i];
    const sound = pickSound(ev.preferred || [], i);
    if (sound) candidates.push({ timeSec: Number(ev.timeSec) || 0, sound });
  }

  candidates.sort((a, b) => a.timeSec - b.timeSec);
  const out = [];
  let cursor = 0;
  for (const c of candidates) {
    if (out.length >= maxCues) break;
    const dur = /whoosh|swoosh|riser|pop-long|impact/i.test(c.sound) ? 0.72 : 0.48;
    const tSec = Math.max(cursor, Number(c.timeSec) || 0);
    if (tSec + dur + 0.08 >= totalDurationSec) continue;
    if (buildSfxDir) {
      const src = sfxMap.get(c.sound);
      if (src && fs.existsSync(src)) fs.copyFileSync(src, path.join(buildSfxDir, c.sound));
    }
    out.push({ timeSec: Number(tSec.toFixed(2)), durationSec: dur, sound: c.sound });
    cursor = Number((tSec + dur + 0.08).toFixed(2));
  }
  return out;
}

function renderSfxMarkup(sfxCues, volume = 0.34) {
  return (sfxCues || [])
    .map(
      (sx, idx) =>
        `      <audio id="sfx-${idx}" data-start="${sx.timeSec}" data-duration="${sx.durationSec || 0.55}" data-track-index="5" data-volume="${volume}" src="assets/sfx/${sx.sound}"></audio>`,
    )
    .join("\n");
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function resolveEffectiveAudioMode(proj) {
  if (proj.audioMode && proj.audioMode !== "auto") return proj.audioMode;
  const hasVo = proj.media.some((m) => m.role === "voiceover");
  if (hasVo) return "voiceover";
  const hasTalkingClip = proj.media.some((m) => m.role === "clip" && m.hasAudio);
  if (hasTalkingClip) return "talking";
  const hasMusic = proj.media.some((m) => m.role === "music");
  if (hasMusic) return "music";
  return "music";
}

function isVisualItem(m) {
  return Boolean(m && m.role !== "music" && m.role !== "voiceover" && m.role !== "line_vo" && (m.isImage || m.hasVideo));
}

function sanitizePlan(rawPlan, mediaItems, fallbackDuration = 20) {
  const byId = new Map(mediaItems.map((m) => [m.id, m]));
  const visualItems = mediaItems.filter(isVisualItem);
  if (!visualItems.length) {
    throw new Error("Upload at least one video clip or photo before generating a reel.");
  }

  let shots = Array.isArray(rawPlan?.shots) ? rawPlan.shots : [];
  shots = shots
    .map((s, i) => {
      const item = byId.get(s.mediaId) || visualItems[i % visualItems.length];
      let dur = Math.max(0.7, Math.min(12, Number(s.durationSec) || 2.0));
      let srcStart = Math.max(0, Number(s.sourceStartSec) || 0);
      if (!item.isImage && item.duration > 0) {
        if (srcStart >= item.duration - 0.5) srcStart = 0;
        dur = Math.min(dur, Math.max(0.6, item.duration - srcStart));
      } else {
        srcStart = 0;
      }
      return {
        mediaId: item.id,
        sourceStartSec: Number(srcStart.toFixed(2)),
        durationSec: Number(dur.toFixed(2)),
        motion: s.motion || (item.isImage ? "zoom-in" : "static"),
        reason: s.reason || "",
      };
    })
    .filter((s) => s.durationSec >= 0.5);

  if (!shots.length) {
    const per = Math.max(1.5, Math.min(3.5, fallbackDuration / visualItems.length));
    shots = visualItems.map((item) => ({
      mediaId: item.id,
      sourceStartSec: 0,
      durationSec: Number((item.isImage ? per : Math.min(per, Math.max(1.0, item.duration))).toFixed(2)),
      motion: item.isImage ? "zoom-in" : "static",
      reason: "Default sequence",
    }));
  }

  // Assign contiguous timeline start/end
  let t = 0;
  shots = shots.map((s) => {
    const startSec = Number(t.toFixed(3));
    t += s.durationSec;
    return { ...s, startSec, endSec: Number(t.toFixed(3)) };
  });
  const totalDurationSec = Number(Math.max(2.0, t).toFixed(2));

  const hookDur = Math.max(1.0, Math.min(2.6, Number(rawPlan?.hook?.durationSec) || 1.8, totalDurationSec * 0.45));
  const hook = {
    kicker: String(rawPlan?.hook?.kicker || "REEL").slice(0, 28),
    pre: String(rawPlan?.hook?.pre || "WATCH THIS").slice(0, 48),
    key: String(rawPlan?.hook?.key || "STORY").slice(0, 28),
    durationSec: Number(hookDur.toFixed(2)),
  };

  // Non-overlapping cards after hook on Track 1
  let cardCursor = Number((hook.durationSec + 0.35).toFixed(2));
  const cards = [];
  for (const c of Array.isArray(rawPlan?.cards) ? rawPlan.cards : []) {
    const s = Math.max(cardCursor, Number(c.startSec) || cardCursor);
    const d = Math.max(1.4, Math.min(3.5, Number(c.durationSec) || 2.3));
    if (s + 0.8 >= totalDurationSec) continue;
    const actualDur = Number(Math.min(d, totalDurationSec - s - 0.15).toFixed(2));
    if (actualDur < 1.0) continue;
    cards.push({
      type: c.type || "chapter",
      startSec: Number(s.toFixed(2)),
      durationSec: actualDur,
      kicker: String(c.kicker || "").slice(0, 26),
      headline: String(c.headline || "").slice(0, 64),
      subline: String(c.subline || "").slice(0, 64),
    });
    cardCursor = Number((s + actualDur + 0.4).toFixed(2));
  }

  // Event-driven & non-overlapping SFX on Track 5
  const autoEvents = [
    { timeSec: 0.12, preferred: ["pop-bubble-alert.wav", "pop.mp3", "whoosh-cinematic-fast.wav"] },
    ...shots.slice(1).map((sh, i) => ({
      timeSec: sh.startSec,
      preferred: [
        i % 3 === 0 ? "whoosh-air.wav" : i % 3 === 1 ? "swoosh-transition-vacuum.wav" : "whoosh-cinematic-fast.wav",
        "whoosh-short.mp3",
      ],
    })),
    ...cards.map((c, i) => ({
      timeSec: c.startSec,
      preferred: [i % 2 === 0 ? "pop-long.wav" : "click-select.wav", "ping.mp3", "pop.mp3"],
    })),
  ];
  const sfxCues = buildSfxTimeline({
    rawCues: rawPlan?.sfxCues,
    autoEvents,
    totalDurationSec,
    maxCues: 14,
  });

  return {
    title: String(rawPlan?.title || "My Reel").slice(0, 60),
    narrationScript: String(rawPlan?.narrationScript || ""),
    totalDurationSec,
    hook,
    shots,
    cards,
    cues: Array.isArray(rawPlan?.cues) ? rawPlan.cues.slice(0, 6) : [],
    captionLines: Array.isArray(rawPlan?.captionLines) ? rawPlan.captionLines : [],
    sfxCues,
    coverHint: rawPlan?.coverHint || {
      timeSec: Number(Math.min(1.5, totalDurationSec * 0.4).toFixed(2)),
      headline: `${hook.pre} ${hook.key}`.trim(),
      highlightWord: hook.key,
    },
  };
}

function buildCaptionCuesData(plan, transcript, style) {
  const accent = style.palette?.accent || "#FFD400";
  const words = transcript?.words || [];
  const phrases = [];

  if (words.length > 0) {
    // Group word timestamps into crisp 3-5 word chunks
    let bucket = [];
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (w.start >= plan.totalDurationSec - 0.1) break;
      bucket.push(w);
      const next = words[i + 1];
      const pauseAfter = next ? next.start - w.end : 1;
      const endsSentence = /[.!?]$/.test(w.text);
      if (bucket.length >= 4 || endsSentence || pauseAfter > 0.38 || i === words.length - 1) {
        const start = Math.max(0, bucket[0].start);
        const end = Math.min(plan.totalDurationSec, Math.max(start + 0.45, bucket[bucket.length - 1].end + 0.12));
        // Pick longest substantive word to highlight
        let bestIdx = bucket.length - 1;
        let bestLen = 0;
        bucket.forEach((bw, idx) => {
          const clean = bw.text.replace(/[^a-zA-Z0-9]/g, "");
          if (clean.length > bestLen) {
            bestLen = clean.length;
            bestIdx = idx;
          }
        });
        phrases.push({
          start,
          end,
          words: bucket.map((bw, idx) => ({
            text: bw.text,
            highlight: idx === bestIdx,
          })),
        });
        bucket = [];
      }
    }
  } else if (plan.captionLines?.length) {
    for (const line of plan.captionLines) {
      const start = Math.max(0, Math.min(plan.totalDurationSec - 0.4, Number(line.startSec) || 0));
      const end = Math.min(plan.totalDurationSec, Math.max(start + 0.6, Number(line.endSec) || start + 2.0));
      const hl = String(line.highlightWord || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const tokens = String(line.text || "").split(/\s+/).filter(Boolean);
      if (!tokens.length) continue;
      let matched = false;
      const mapped = tokens.map((tok, idx) => {
        const clean = tok.toLowerCase().replace(/[^a-z0-9]/g, "");
        const isHl = hl ? clean === hl : idx === tokens.length - 1;
        if (isHl) matched = true;
        return { text: tok, highlight: isHl };
      });
      if (!matched && mapped.length) mapped[mapped.length - 1].highlight = true;
      phrases.push({ start, end, words: mapped });
    }
  }

  return { accent, phrases, cues: plan.cues || [] };
}

function buildHookCardHtml(plan, style) {
  const variant = style.cards?.variant || "paper-grid";
  const isUpper = style.typography?.uppercaseHeadlines !== false;
  const fmt = (s) => escapeHtml(isUpper ? String(s || "").toUpperCase() : String(s || ""));
  const isGlass = variant === "dark-glass";
  const isMinimal = variant === "bold-minimal";
  const isScrapbook = variant === "scrapbook-sticker" || variant === "scrapbook-sticker-character";
  const isGemini3d = variant === "gemini-pack-3d";

  return `<template id="hook-card-template">
  <div
    id="hook-card"
    data-composition-id="hook-card"
    data-start="0"
    data-width="1080"
    data-height="1920"
    data-duration="${plan.hook.durationSec}"
  >
    <div class="card-shell ${isGemini3d ? "is-gemini3d" : isScrapbook ? "is-scrapbook" : isGlass ? "is-glass" : isMinimal ? "is-minimal" : "is-paper"}">
      ${!isGlass && !isMinimal && !isScrapbook && !isGemini3d ? '<div class="paper-grid"></div><div class="paper-grain" data-layout-allow-overflow></div>' : ""}
      <div class="card-inner">
        <div class="kicker-row">
          <span class="kicker-badge">${fmt(plan.hook.kicker)}</span>
        </div>
        <h1 class="hook-headline">
          <span>${fmt(plan.hook.pre)}</span>
          <span class="hl-wrap">
            <span class="hl-sweep"></span>
            <span class="hl-text">${fmt(plan.hook.key)}</span>
          </span>
        </h1>
      </div>
    </div>

    <style>
      #hook-card {
        position: absolute;
        inset: 0;
        width: 1080px;
        height: 1920px;
        pointer-events: none;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: flex-start;
        padding: ${isScrapbook ? "170px 64px 0" : "310px 72px 0"};
        box-sizing: border-box;
      }
      #hook-card .card-shell {
        position: relative;
        width: 100%;
        padding: 32px 38px 36px;
        overflow: hidden;
        box-sizing: border-box;
      }
      #hook-card .card-shell.is-scrapbook {
        background: transparent;
        text-align: center;
        padding: 12px 20px;
      }
      #hook-card .card-shell.is-scrapbook .kicker-row {
        display: flex;
        justify-content: center;
      }
      #hook-card .card-shell.is-scrapbook .kicker-badge {
        background: var(--style-card-bg, #f2b5ae);
        color: var(--style-card-text, #2f231b);
        font-size: 30px;
        padding: 8px 26px;
        border-radius: 3px;
        box-shadow: 0 6px 14px rgba(0, 0, 0, 0.14);
      }
      #hook-card .card-shell.is-scrapbook .hook-headline {
        justify-content: center;
        font-size: 74px;
        color: var(--style-accent, #e25845);
        text-shadow:
          -6px -6px 0 #fff, 6px -6px 0 #fff,
          -6px 6px 0 #fff, 6px 6px 0 #fff,
          0 -6px 0 #fff, 0 6px 0 #fff,
          -6px 0 0 #fff, 6px 0 0 #fff,
          0 10px 20px rgba(0, 0, 0, 0.25);
      }
      #hook-card .card-shell.is-scrapbook .hl-sweep {
        display: none;
      }
      #hook-card .card-shell.is-scrapbook .hl-text {
        color: var(--style-accent, #e25845);
      }
      #hook-card .card-shell.is-gemini3d {
        background: transparent;
        text-align: center;
        padding: 12px 24px;
      }
      #hook-card .card-shell.is-gemini3d .kicker-row {
        display: flex;
        justify-content: center;
      }
      #hook-card .card-shell.is-gemini3d .kicker-badge {
        background: #f97316;
        color: #111318;
        font-weight: 800;
        border-radius: 6px;
        transform: rotate(-1.5deg);
      }
      #hook-card .card-shell.is-gemini3d .hook-headline {
        justify-content: center;
        font-size: 74px;
        color: #FFD400;
        transform: rotate(-1.5deg);
        text-shadow:
          -6px -6px 0 #091322, 6px -6px 0 #091322,
          -6px 6px 0 #091322, 6px 6px 0 #091322,
          0 -6px 0 #091322, 0 6px 0 #091322,
          -6px 0 0 #091322, 6px 0 0 #091322,
          0 12px 24px rgba(0, 0, 0, 0.55);
      }
      #hook-card .card-shell.is-gemini3d .hl-sweep {
        display: none;
      }
      #hook-card .card-shell.is-gemini3d .hl-text {
        color: #FFFFFF;
      }
      #hook-card .card-shell.is-paper {
        background: var(--style-card-bg, #efe9dc);
        color: var(--style-card-text, #17130e);
        border: 3px solid var(--style-card-border, #f26a1b);
        box-shadow: 10px 12px 0 rgba(0, 0, 0, 0.34);
      }
      #hook-card .card-shell.is-glass {
        background: rgba(10, 16, 28, 0.78);
        color: #ffffff;
        border: 2px solid var(--style-accent, #7dd3fc);
        border-radius: 22px;
        backdrop-filter: blur(14px);
        box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55);
      }
      #hook-card .card-shell.is-minimal {
        background: rgba(0, 0, 0, 0.65);
        color: #ffffff;
        border-left: 8px solid var(--style-accent, #FFD400);
        border-radius: 10px;
      }
      #hook-card .paper-grid {
        position: absolute;
        inset: -2px;
        background-image:
          repeating-linear-gradient(0deg, rgba(23, 19, 14, 0.07) 0 1px, transparent 1px 56px),
          repeating-linear-gradient(90deg, rgba(23, 19, 14, 0.07) 0 1px, transparent 1px 56px);
        pointer-events: none;
      }
      #hook-card .paper-grain {
        position: absolute;
        inset: -20px;
        opacity: 0.25;
        pointer-events: none;
      }
      #hook-card .card-inner {
        position: relative;
        z-index: 2;
        display: flex;
        flex-direction: column;
        gap: 16px;
      }
      #hook-card .kicker-badge {
        display: inline-block;
        background: var(--style-card-border, #f26a1b);
        color: #ffffff;
        font-family: var(--style-font-body, "Montserrat", sans-serif);
        font-weight: 700;
        font-size: 24px;
        letter-spacing: 0.12em;
        padding: 6px 14px;
        border-radius: 4px;
      }
      #hook-card .hook-headline {
        margin: 0;
        font-family: var(--style-font-display, "Montserrat", sans-serif);
        font-weight: 800;
        font-size: 62px;
        line-height: 1.08;
        letter-spacing: -0.01em;
        display: flex;
        flex-wrap: wrap;
        gap: 12px 16px;
        align-items: center;
      }
      #hook-card .hl-wrap {
        position: relative;
        display: inline-block;
        padding: 2px 10px;
      }
      #hook-card .hl-sweep {
        position: absolute;
        inset: 0;
        background: var(--style-accent, #FFD400);
        transform: skewX(-2deg);
        transform-origin: left center;
        z-index: 0;
      }
      #hook-card .hl-text {
        position: relative;
        z-index: 1;
        color: #111318;
      }
    </style>

    <script>
      (function () {
        window.__timelines = window.__timelines || {};
        var tl = gsap.timeline({ paused: true });
        tl.from("#hook-card .card-shell", {
          y: -26,
          opacity: 0,
          scale: 0.94,
          duration: 0.28,
          ease: "back.out(1.7)"
        }, 0);
        tl.from("#hook-card .hl-sweep", {
          scaleX: 0,
          duration: 0.24,
          ease: "power2.out"
        }, 0.14);
        tl.set({}, {}, ${plan.hook.durationSec});
        window.__timelines["hook-card"] = tl;
      })();
    </script>
  </div>
</template>
`;
}

function buildInfoCardHtml(card, idx, style) {
  const compId = `info-card-${idx}`;
  const variant = style.cards?.variant || "paper-grid";
  const isGlass = variant === "dark-glass";
  const isUpper = style.typography?.uppercaseHeadlines !== false;
  const fmt = (s) => escapeHtml(isUpper ? String(s || "").toUpperCase() : String(s || ""));
  const isStat = card.type === "stat";

  return `<template id="${compId}-template">
  <div
    id="${compId}"
    data-composition-id="${compId}"
    data-start="0"
    data-width="1080"
    data-height="1920"
    data-duration="${card.durationSec}"
  >
    <div class="info-box ${isGlass ? "is-glass" : "is-paper"} ${isStat ? "is-stat" : ""}">
      ${card.kicker ? `<div class="info-kicker">${fmt(card.kicker)}</div>` : ""}
      <div class="info-headline">${fmt(card.headline)}</div>
      ${card.subline ? `<div class="info-subline">${escapeHtml(card.subline)}</div>` : ""}
    </div>

    <style>
      #${compId} {
        position: absolute;
        inset: 0;
        width: 1080px;
        height: 1920px;
        pointer-events: none;
        display: flex;
        justify-content: center;
        align-items: flex-start;
        padding: 330px 76px 0;
        box-sizing: border-box;
      }
      #${compId} .info-box {
        width: 100%;
        padding: 28px 34px;
        box-sizing: border-box;
      }
      #${compId} .info-box.is-paper {
        background: var(--style-card-bg, #efe9dc);
        color: var(--style-card-text, #17130e);
        border: 3px solid var(--style-card-border, #f26a1b);
        box-shadow: 10px 10px 0 rgba(0, 0, 0, 0.30);
      }
      #${compId} .info-box.is-glass {
        background: rgba(10, 16, 28, 0.80);
        color: #ffffff;
        border: 2px solid var(--style-accent, #7dd3fc);
        border-radius: 20px;
        backdrop-filter: blur(12px);
      }
      #${compId} .info-kicker {
        font-family: var(--style-font-body, "Montserrat", sans-serif);
        font-weight: 700;
        font-size: 24px;
        letter-spacing: 0.14em;
        color: var(--style-card-border, #f26a1b);
        margin-bottom: 10px;
      }
      #${compId} .info-headline {
        font-family: var(--style-font-display, "Montserrat", sans-serif);
        font-weight: 800;
        font-size: ${isStat ? "72px" : "52px"};
        line-height: 1.08;
      }
      #${compId} .info-box.is-stat .info-headline {
        display: inline-block;
        background: var(--style-accent, #FFD400);
        color: #111318;
        padding: 4px 16px;
      }
      #${compId} .info-subline {
        margin-top: 10px;
        font-family: var(--style-font-body, "Montserrat", sans-serif);
        font-weight: 700;
        font-size: 30px;
        opacity: 0.86;
      }
    </style>

    <script>
      (function () {
        window.__timelines = window.__timelines || {};
        var tl = gsap.timeline({ paused: true });
        tl.from("#${compId} .info-box", {
          y: -20,
          opacity: 0,
          scale: 0.95,
          duration: 0.25,
          ease: "back.out(1.6)"
        }, 0);
        tl.to("#${compId} .info-box", {
          opacity: 0,
          y: -12,
          duration: 0.2,
          ease: "power2.in"
        }, ${Math.max(0.4, card.durationSec - 0.22)});
        tl.set({}, {}, ${card.durationSec});
        window.__timelines["${compId}"] = tl;
      })();
    </script>
  </div>
</template>
`;
}

function buildCaptionsHtml(plan, captionData, style, proj = null) {
  const capStyle = style.typography?.captionStyle || "outline";
  const capSize = Number(style.typography?.captionSizePx) || 54;
  const isTopTape = capStyle === "tape-top" || style.typography?.captionPosition === "top";
  const posBottom =
    style.typography?.captionPosition === "center"
      ? "880px"
      : style.typography?.captionPosition === "middle-lower"
        ? "660px"
        : "560px";

  return `<template id="captions-cues-template">
  <div
    id="captions-cues"
    data-composition-id="captions-cues"
    data-start="0"
    data-width="1080"
    data-height="1920"
    data-duration="${plan.totalDurationSec}"
  >
    <div class="cue-stage" id="cue-stage"></div>
    <div class="cap-stage" id="cap-stage"></div>

    <style>
      #captions-cues {
        position: absolute;
        inset: 0;
        width: 1080px;
        height: 1920px;
        pointer-events: none;
      }
      #captions-cues .cue-stage {
        position: absolute;
        left: 0;
        right: 0;
        top: 980px;
        height: 0;
      }
      #captions-cues .cue-wrap {
        position: absolute;
        left: 0;
        right: 0;
        top: 0;
        display: flex;
        justify-content: center;
        padding: 0 72px;
        opacity: 0;
      }
      #captions-cues .cue-pill {
        font-family: var(--style-font-display, "Montserrat", sans-serif);
        font-weight: 800;
        font-size: 66px;
        line-height: 1.06;
        text-transform: uppercase;
        text-align: center;
        color: var(--style-accent, #FFD400);
        text-shadow:
          -4px -4px 0 #000, 4px -4px 0 #000,
          -4px 4px 0 #000, 4px 4px 0 #000,
          0 8px 20px rgba(0, 0, 0, 0.75);
      }
      #captions-cues .cap-stage {
        position: absolute;
        left: 0;
        right: 0;
        ${isTopTape ? "top: 230px;" : `bottom: ${posBottom};`}
        height: 0;
      }
      #captions-cues .cap-line-wrap {
        position: absolute;
        left: 0;
        right: 0;
        ${isTopTape ? "top: 0;" : "bottom: 0;"}
        display: flex;
        justify-content: center;
        padding: 0 80px;
        opacity: 0;
      }
      #captions-cues .cap-line.style-tape-top {
        background: var(--style-card-bg, #f2b5ae);
        color: var(--style-card-text, #2f231b);
        padding: 12px 28px;
        border-radius: 3px;
        box-shadow: 0 8px 18px rgba(0, 0, 0, 0.16);
      }
      #captions-cues .cap-line.style-tape-top .cap-word.is-hl {
        color: var(--style-accent, #e25845);
      }
      #captions-cues .cap-line {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        align-items: baseline;
        column-gap: 16px;
        row-gap: 8px;
        max-width: 920px;
        text-align: center;
        font-family: var(--style-font-body, "Montserrat", sans-serif);
        font-weight: 700;
        font-size: ${capSize}px;
        line-height: 1.18;
        color: var(--style-text, #FFFFFF);
      }
      #captions-cues .cap-line.style-outline {
        text-shadow:
          -3px -3px 0 var(--style-outline, #000), 3px -3px 0 var(--style-outline, #000),
          -3px 3px 0 var(--style-outline, #000), 3px 3px 0 var(--style-outline, #000),
          0 6px 16px rgba(0, 0, 0, 0.8);
      }
      #captions-cues .cap-line.style-dark-strip {
        background: rgba(10, 12, 18, 0.90);
        padding: 16px 28px;
        border-radius: 14px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        box-shadow: 0 12px 30px rgba(0, 0, 0, 0.5);
      }
      #captions-cues .cap-line.style-pill {
        background: rgba(23, 19, 14, 0.86);
        padding: 14px 26px;
        border-radius: 999px;
      }
      #captions-cues .cap-word.is-hl {
        color: var(--style-accent, #FFD400);
        font-weight: 800;
      }
${captionLookCss(proj, "reel")}
    </style>

    <script>
      (function () {
        window.__timelines = window.__timelines || {};
        var data = ${JSON.stringify(captionData)};
        var capStage = document.getElementById("cap-stage");
        var cueStage = document.getElementById("cue-stage");
        var tl = gsap.timeline({ paused: true });

        data.phrases.forEach(function (ph) {
          var wrap = document.createElement("div");
          wrap.className = "cap-line-wrap";
          var line = document.createElement("div");
          line.className = "cap-line style-${escapeHtml(capStyle)}";
          ph.words.forEach(function (w) {
            var sp = document.createElement("span");
            sp.className = "cap-word" + (w.highlight ? " is-hl" : "");
            sp.textContent = w.text;
            line.appendChild(sp);
          });
          wrap.appendChild(line);
          capStage.appendChild(wrap);
          tl.set(wrap, { opacity: 1 }, ph.start);
          tl.from(wrap, { y: 10, scale: 0.97, duration: 0.12, ease: "power2.out" }, ph.start);
          tl.set(wrap, { opacity: 0 }, ph.end);
        });

        data.cues.forEach(function (cue) {
          var wrap = document.createElement("div");
          wrap.className = "cue-wrap";
          var pill = document.createElement("div");
          pill.className = "cue-pill";
          pill.textContent = cue.text;
          wrap.appendChild(pill);
          cueStage.appendChild(wrap);
          var end = Math.min(${plan.totalDurationSec}, cue.startSec + (cue.durationSec || 1.4));
          tl.set(wrap, { opacity: 1 }, cue.startSec);
          tl.from(wrap, { scale: 0.86, duration: 0.16, ease: "back.out(1.8)" }, cue.startSec);
          tl.set(wrap, { opacity: 0 }, end);
        });

        tl.set({}, {}, ${plan.totalDurationSec});
        window.__timelines["captions-cues"] = tl;
      })();
    </script>
  </div>
</template>
`;
}

function resolveCharacterFiles(style, mode = "auto") {
  // Photo/video styles (including Scrapbook Sticker & Tape Photos) NEVER get hovering character overlays.
  // Character-only styles place the character directly on the main stage, not as an extra overlay.
  const variant = style.cards?.variant || "";
  if (mode === "none" || variant !== "gemini-pack-3d") {
    return [];
  }
  const pack3dDir = path.join(STYLES_DIR, "gemini-pack-3d", "assets", "characters");
  const pick = (dir, names) =>
    names.map((n) => path.join(dir, n)).filter((p) => fs.existsSync(p));

  if (mode === "lakshay") return pick(pack3dDir, ["lakshay-3q.png", "lakshay-front.png"]);
  if (mode === "claude") return pick(pack3dDir, ["claude-3q.png", "claude-front.png"]);
  return pick(pack3dDir, ["lakshay-3q.png", "claude-3q.png"]);
}

function buildMainIndexHtml({
  projectId,
  plan,
  style,
  preparedShots,
  hasVoiceAudio,
  hasMusicAudio,
  hasLogo,
  characterRelAssets = [],
}) {
  const shotMarkup = preparedShots
    .map((sh, idx) => {
      if (sh.isImage) {
        return `        <div
          id="shot-${idx}"
          class="clip photo-clip"
          data-start="${sh.startSec}"
          data-duration="${sh.durationSec}"
          data-track-index="0"
        >
          <img class="photo-img" src="${sh.relAsset}" alt="" />
        </div>`;
      }
      return `        <video
          id="shot-${idx}"
          data-start="${sh.startSec}"
          data-duration="${sh.durationSec}"
          data-track-index="0"
          src="${sh.relAsset}"
          muted
          playsinline
        ></video>`;
    })
    .join("\n");

  const cardLayers = plan.cards
    .map(
      (c, idx) => `      <div
        id="info-card-${idx}-layer"
        class="overlay-layer"
        data-composition-id="info-card-${idx}"
        data-composition-src="compositions/info-card-${idx}.html"
        data-start="${c.startSec}"
        data-duration="${c.durationSec}"
        data-track-index="1"
        data-width="1080"
        data-height="1920"
      ></div>`,
    )
    .join("\n");

  const sfxMarkup = renderSfxMarkup(plan.sfxCues, 0.34);

  const motionTimelineJs = preparedShots
    .map((sh, idx) => {
      if (sh.isImage) {
        const sel = `#shot-${idx} .photo-img`;
        if (sh.motion === "zoom-out") {
          return `      tl.fromTo("${sel}", { scale: 1.10, x: 0 }, { scale: 1.0, x: 0, duration: ${sh.durationSec}, ease: "none" }, ${sh.startSec});`;
        }
        if (sh.motion === "pan-left") {
          return `      tl.fromTo("${sel}", { scale: 1.10, x: 32 }, { scale: 1.10, x: -32, duration: ${sh.durationSec}, ease: "none" }, ${sh.startSec});`;
        }
        if (sh.motion === "pan-right") {
          return `      tl.fromTo("${sel}", { scale: 1.10, x: -32 }, { scale: 1.10, x: 32, duration: ${sh.durationSec}, ease: "none" }, ${sh.startSec});`;
        }
        return `      tl.fromTo("${sel}", { scale: 1.0, x: 0 }, { scale: 1.09, x: 0, duration: ${sh.durationSec}, ease: "none" }, ${sh.startSec});`;
      }
      if (sh.motion === "punch-in" || sh.durationSec >= 2.8) {
        return `      tl.set("#footage-stage", { scale: 1.0 }, ${sh.startSec});
      tl.to("#footage-stage", { scale: 1.06, duration: ${sh.durationSec}, ease: "none" }, ${sh.startSec});`;
      }
      return `      tl.set("#footage-stage", { scale: 1.0 }, ${sh.startSec});`;
    })
    .join("\n");

  const musicVol = hasVoiceAudio ? style.audio?.musicDuckVolume ?? 0.20 : 0.85;
  const variant = style.cards?.variant || "";
  const isScrapbookPhoto = variant === "scrapbook-sticker";
  const isScrapbookChar = variant === "scrapbook-sticker-character";
  const isAnyScrapbook = isScrapbookPhoto || isScrapbookChar;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1080, height=1920" />
    <title>${escapeHtml(plan.title)}</title>
    <link rel="stylesheet" href="tokens.css" />
    <script src="assets/gsap.min.js"></script>
    <style>
      @font-face {
        font-family: "Montserrat";
        src: url("assets/fonts/Montserrat-Bold.ttf") format("truetype");
        font-weight: 700;
        font-style: normal;
        font-display: block;
      }
      @font-face {
        font-family: "Montserrat";
        src: url("assets/fonts/Montserrat-ExtraBold.ttf") format("truetype");
        font-weight: 800;
        font-style: normal;
        font-display: block;
      }
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body {
        width: 1080px;
        height: 1920px;
        overflow: hidden;
        background: var(--style-bg, #0b0d10);
      }
      #root {
        position: relative;
        width: 1080px;
        height: 1920px;
        overflow: hidden;
        background: ${
          isAnyScrapbook
            ? `#ebe5db; background-image: repeating-linear-gradient(90deg, rgba(172,191,202,0.34) 0 28px, transparent 28px 56px), repeating-linear-gradient(0deg, rgba(47,35,27,0.04) 0 1px, transparent 1px 44px)`
            : "var(--style-bg, #0b0d10)"
        };
      }
      #footage-stage {
        position: absolute;
        ${
          isScrapbookPhoto
            ? "top: 410px; left: 110px; width: 860px; height: 1260px; border: 18px solid #ffffff; border-radius: 26px; box-shadow: 0 24px 48px rgba(47,35,27,0.28);"
            : isScrapbookChar
              ? "top: 520px; left: 60px; width: 960px; height: 1240px;"
              : "inset: 0; width: 1080px; height: 1920px;"
        }
        overflow: hidden;
        transform-origin: 50% 45%;
        z-index: 0;
      }
      #footage-stage video,
      #footage-stage .photo-clip {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        overflow: hidden;
      }
      #footage-stage video {
        object-fit: cover;
        display: block;
      }
      #footage-stage .photo-img {
        width: 100%;
        height: 100%;
        object-fit: ${isScrapbookChar ? "contain" : "cover"};
        display: block;
        transform-origin: center center;
        ${isScrapbookChar ? "filter: drop-shadow(0 0 8px #ffffff) drop-shadow(0 0 8px #ffffff) drop-shadow(0 20px 32px rgba(47,35,27,0.28));" : ""}
      }
      #caption-scrim {
        ${isAnyScrapbook ? "display: none;" : ""}
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        height: 760px;
        background: linear-gradient(180deg, rgba(0, 0, 0, 0) 0%, rgba(0, 0, 0, 0.56) 100%);
        pointer-events: none;
        z-index: 2;
      }
      .overlay-layer {
        position: absolute;
        inset: 0;
        width: 1080px;
        height: 1920px;
        pointer-events: none;
        z-index: 4;
      }
      #captions-cues-layer { z-index: 6; }
      #brand-logo {
        position: absolute;
        top: 160px;
        right: 64px;
        max-width: 150px;
        max-height: 90px;
        object-fit: contain;
        opacity: 0.9;
        z-index: 7;
        pointer-events: none;
      }
      .char-sticker {
        position: absolute;
        bottom: 120px;
        height: 540px;
        width: auto;
        object-fit: contain;
        z-index: 5;
        pointer-events: none;
        filter: drop-shadow(0 16px 28px rgba(0, 0, 0, 0.45));
      }
      .char-left { left: 24px; }
      .char-right { right: 24px; }
    </style>
  </head>
  <body>
    <div
      id="root"
      data-composition-id="${escapeHtml(projectId)}"
      data-start="0"
      data-duration="${plan.totalDurationSec}"
      data-width="1080"
      data-height="1920"
    >
      <div id="footage-stage">
${shotMarkup}
      </div>

      <div id="caption-scrim"></div>

      ${hasLogo ? '<img id="brand-logo" src="assets/logo.png" alt="" />' : ""}
      ${characterRelAssets
        .map((rel, i) => `<img class="char-sticker ${i % 2 === 0 ? "char-left" : "char-right"}" src="${rel}" alt="" />`)
        .join("\n      ")}

      <div
        id="hook-card-layer"
        class="overlay-layer"
        data-composition-id="hook-card"
        data-composition-src="compositions/hook-card.html"
        data-start="0"
        data-duration="${plan.hook.durationSec}"
        data-track-index="1"
        data-width="1080"
        data-height="1920"
      ></div>
${cardLayers}

      <div
        id="captions-cues-layer"
        class="overlay-layer"
        data-composition-id="captions-cues"
        data-composition-src="compositions/captions-cues.html"
        data-start="0"
        data-duration="${plan.totalDurationSec}"
        data-track-index="2"
        data-width="1080"
        data-height="1920"
      ></div>

${hasVoiceAudio ? `      <audio id="voice-audio" data-start="0" data-duration="${plan.totalDurationSec}" data-track-index="3" data-volume="1.0" src="assets/voice.wav"></audio>` : ""}
${hasMusicAudio ? `      <audio id="bgm-audio" data-start="0" data-duration="${plan.totalDurationSec}" data-track-index="4" data-volume="${musicVol}" src="assets/bgm.wav"></audio>` : ""}
${sfxMarkup}
    </div>

    <script>
      window.__timelines = window.__timelines || {};
      var tl = gsap.timeline({ paused: true });
      gsap.set("#footage-stage", { scale: 1.0, transformOrigin: "50% 45%" });
${motionTimelineJs}
      tl.set({}, {}, ${plan.totalDurationSec});
      window.__timelines["${escapeHtml(projectId)}"] = tl;
    </script>
  </body>
</html>
`;
}

async function prepareTalkingAudio(proj, plan, buildAssetsDir) {
  const segFiles = [];
  const byId = new Map(proj.media.map((m) => [m.id, m]));
  for (let i = 0; i < plan.shots.length; i++) {
    const sh = plan.shots[i];
    const item = byId.get(sh.mediaId);
    const outSeg = path.join(buildAssetsDir, `_talk_${i}.wav`);
    if (item && !item.isImage && item.hasAudio) {
      await runProcess("ffmpeg", [
        "-y",
        "-ss",
        String(sh.sourceStartSec),
        "-i",
        item.path,
        "-t",
        String(sh.durationSec),
        "-vn",
        "-ac",
        "2",
        "-ar",
        "48000",
        "-c:a",
        "pcm_s16le",
        outSeg,
      ]);
    } else {
      await runProcess("ffmpeg", [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=48000:cl=stereo",
        "-t",
        String(sh.durationSec),
        "-c:a",
        "pcm_s16le",
        outSeg,
      ]);
    }
    segFiles.push(outSeg);
  }
  const concatTxt = path.join(buildAssetsDir, "_talk_concat.txt");
  fs.writeFileSync(
    concatTxt,
    segFiles.map((f) => `file '${f.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`).join("\n"),
    "utf8",
  );
  const voiceWav = path.join(buildAssetsDir, "voice.wav");
  await runProcess("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", concatTxt, "-c", "copy", voiceWav]);
  for (const f of [...segFiles, concatTxt]) {
    try {
      fs.unlinkSync(f);
    } catch {
      // ignore
    }
  }
  return voiceWav;
}

export async function prepareAndPreviewFrames({
  projectId,
  config,
  feedback = "",
  log,
  withVoice = false, // false: frames only, AI voice waits for the draft
  replayPlan = false, // true: rebuild from the approved plan (draft render), no re-planning
  snapshot = true, // false: skip capturing preview frames (draft render keeps the approved ones)
}) {
  const proj = getProject(projectId);
  if (!proj) throw new Error("Project not found");
  const opts = { withVoice, replayPlan, snapshot };
  if (proj.format === "ai-video") {
    return prepareAiVideoForStudio({ proj, config, feedback, log, ...opts });
  }
  if (proj.format === "paper-cut") {
    return preparePaperCutForStudio({ proj, config, feedback, log, ...opts });
  }
  if (proj.format === "carousel" || proj.format === "photo-post") {
    return prepareSlidesForFormat({ proj, config, feedback, log });
  }
  const style = applyPageBrand(getStyle(proj.styleId) || getStyle("paper-grid-action"), getPage(proj.pageId));
  const isCharOnly = isCharacterOnlyStyle(style);
  let audioMode = resolveEffectiveAudioMode(proj);
  if (isCharOnly && audioMode === "talking") audioMode = "tts";

  let visualMedia = proj.media.filter(isVisualItem);
  if (isCharOnly) {
    // Character-only Scrapbook uses ONLY character poses, never uploaded live photos/clips
    const charList = style.characters || [];
    if (!charList.length) {
      throw new Error("Character assets are missing for Scrapbook Sticker & Tape (Character).");
    }
    visualMedia = charList.map((c, idx) => ({
      id: `char-pose-${idx}`,
      filename: `${c.name}.png`,
      role: "character",
      path: c.path,
      isImage: true,
      hasVideo: false,
      hasAudio: false,
      duration: 0,
      width: 1080,
      height: 1350,
    }));
  } else if (!visualMedia.length) {
    throw new Error("Please add at least one video clip or photo before generating a reel.");
  }

  log(`Preparing reel (${audioMode} mode, style: ${style.name})...`, 8, "Preparing media");

  const planningMedia = isCharOnly
    ? [...visualMedia, ...proj.media.filter((m) => m.role === "music" || m.role === "voiceover")]
    : proj.media;

  // 1. Pre-analysis: transcript / music beats
  let transcript = null;
  let musicBeats = null;
  const voItem = proj.media.find((m) => m.role === "voiceover");
  const musicItem = proj.media.find((m) => m.role === "music");

  if (audioMode === "voiceover" && voItem) {
    log("Transcribing your voiceover locally...", 14, "Transcribing voiceover");
    transcript = await transcribeAudioLocal(voItem.path, proj.language);
  } else if (audioMode === "talking") {
    const talkingClips = visualMedia.filter((m) => !m.isImage && m.hasAudio);
    if (talkingClips.length === 1) {
      log("Transcribing talking clip audio...", 14, "Transcribing clip audio");
      transcript = await transcribeAudioLocal(talkingClips[0].path, proj.language);
    }
  }

  if (musicItem) {
    log("Detecting music beats for cut timing...", 18, "Analyzing music");
    musicBeats = await detectMusicBeatsLocal(musicItem.path, path.join(proj.dir, "build"));
  }

  // 2. Plan / Revise storyboard with Gemini (or Offline fallback)
  let rawPlan;
  let providerUsed = "local-rules";
  let reviseWarning = "";
  const useGemini = config.mode !== "offline" && Boolean(config.geminiApiKey);

  if (replayPlan) {
    // Draft render: rebuild from the exact plan the owner approved in the frames, never re-plan.
    rawPlan = loadRawPlan(proj) || proj.plan;
    if (!rawPlan) throw new Error("Please generate and preview the 4 key frames first.");
    providerUsed = proj.providerUsed || providerUsed;
  } else if (feedback && proj.plan) {
    const res = await revisePlanWithAnyAi({ config, currentPlan: loadRawPlan(proj) || proj.plan, feedback, style, language: proj.language, log });
    rawPlan = res.plan;
    providerUsed = res.provider;
    reviseWarning = res.warning || "";
  } else if (useGemini) {
    try {
      log("Sending clips & photos to Gemini to direct the edit...", 24, "Planning with Gemini");
      const res = await planReelWithGemini({
        apiKey: config.geminiApiKey,
        model: config.geminiModel,
        mediaItems: planningMedia,
        style,
        audioMode,
        transcript,
        musicBeats,
        targetDurationSec: proj.targetDurationSec,
        language: proj.language,
        storyPrompt: proj.storyPrompt,
        statLabel: proj.statLabel,
        dayNumber: proj.dayNumber,
        log: (m) => log(m, 28, "Planning with Gemini"),
      });
      rawPlan = res.plan;
      providerUsed = res.provider;
    } catch (err) {
      log(`Gemini failed (${err.message}); switching to local offline planner...`, 28, "Planning offline");
      if (config.mode === "gemini") throw err;
      const off = await planReelOffline({
        ollamaModel: config.ollamaModel,
        mediaItems: planningMedia,
        style,
        audioMode,
        transcript,
        musicBeats,
        targetDurationSec: proj.targetDurationSec,
        language: proj.language,
        storyPrompt: proj.storyPrompt,
        statLabel: proj.statLabel,
        dayNumber: proj.dayNumber,
      });
      rawPlan = off.plan;
      providerUsed = off.provider;
    }
  } else {
    log("Planning reel locally (offline mode)...", 24, "Planning offline");
    const off = await planReelOffline({
      ollamaModel: config.ollamaModel,
      mediaItems: planningMedia,
      style,
      audioMode,
      transcript,
      musicBeats,
      targetDurationSec: proj.targetDurationSec,
      language: proj.language,
      storyPrompt: proj.storyPrompt,
      statLabel: proj.statLabel,
      dayNumber: proj.dayNumber,
    });
    rawPlan = off.plan;
    providerUsed = off.provider;
  }

  if (!replayPlan) {
    saveRawPlan(proj, rawPlan);
    applyAutoCaption(proj, rawPlan, rawPlan?.title);
  }
  let plan = sanitizePlan(rawPlan, planningMedia, proj.targetDurationSec);

  // 3. Build assets folder
  const buildDir = path.join(proj.dir, "build");
  const buildAssetsDir = path.join(buildDir, "assets");
  const buildClipsDir = path.join(buildAssetsDir, "clips");
  const buildFontsDir = path.join(buildAssetsDir, "fonts");
  const buildSfxDir = path.join(buildAssetsDir, "sfx");
  const buildCompDir = path.join(buildDir, "compositions");

  // Until a voiced build finishes, the draft must (re)make the voice, even if this build fails half-way.
  if (voiceIsDeferred(audioMode)) saveProjectMeta(proj.id, { voicePending: true });
  fs.rmSync(buildDir, { recursive: true, force: true });
  fs.mkdirSync(buildClipsDir, { recursive: true });
  fs.mkdirSync(buildFontsDir, { recursive: true });
  fs.mkdirSync(buildSfxDir, { recursive: true });
  fs.mkdirSync(buildCompDir, { recursive: true });

  fs.copyFileSync(GSAP_PATH, path.join(buildAssetsDir, "gsap.min.js"));
  for (const fontFile of ["Montserrat-Bold.ttf", "Montserrat-ExtraBold.ttf"]) {
    const src = path.join(BRAND_FONTS_DIR, fontFile);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(buildFontsDir, fontFile));
  }
  const sfxCatalogMap = discoverSfxMap();
  for (const sx of plan.sfxCues) {
    const src = sfxCatalogMap.get(sx.sound) || path.join(SFX_DIR, sx.sound);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(buildSfxDir, sx.sound));
  }
  fs.writeFileSync(path.join(buildDir, "tokens.css"), buildTokensCss(style), "utf8");

  let hasLogo = false;
  if (style.assetsDir && fs.existsSync(style.assetsDir)) {
    const logoFile = fs.readdirSync(style.assetsDir).find((f) => /\.(png|jpg|jpeg|webp)$/i.test(f));
    if (logoFile) {
      fs.copyFileSync(path.join(style.assetsDir, logoFile), path.join(buildAssetsDir, "logo.png"));
      hasLogo = true;
    }
  }

  const charFiles = resolveCharacterFiles(style, proj.characterOverlay || "auto");
  const characterRelAssets = [];
  if (charFiles.length) {
    fs.mkdirSync(path.join(buildAssetsDir, "chars"), { recursive: true });
    charFiles.forEach((src, i) => {
      const fname = `char-${i}${path.extname(src)}`;
      fs.copyFileSync(src, path.join(buildAssetsDir, "chars", fname));
      characterRelAssets.push(`assets/chars/${fname}`);
    });
  }

  // 4. Audio prep
  let hasVoiceAudio = false;
  let hasMusicAudio = false;
  const voiceWav = path.join(buildAssetsDir, "voice.wav");

  if (audioMode === "voiceover" && voItem) {
    log("Preparing voiceover audio...", 38, "Preparing audio");
    await normalizeAudio48k(voItem.path, voiceWav, { trimSilences: false });
    hasVoiceAudio = true;
  } else if (voiceIsDeferred(audioMode) && !withVoice) {
    log("Skipping voice for now: it will be made when you render the draft.", 38, "Preparing frames");
  } else if (voiceIsDeferred(audioMode)) {
    log("Generating local AI voiceover...", 38, "Generating voiceover");
    let ttsRes;
    if (proj.voiceId) {
      ttsRes = await synthesizeCharacterSpeech(
        plan.narrationScript || proj.storyPrompt || plan.title,
        voiceWav,
        { voiceId: proj.voiceId, fallbackSec: plan.totalDurationSec },
      );
    } else {
      ttsRes = await synthesizeLocalTts(
        plan.narrationScript || proj.storyPrompt || plan.title,
        voiceWav,
        plan.totalDurationSec,
      );
    }
    if (!ttsRes.fallbackSilent) {
      transcript = await transcribeAudioLocal(voiceWav, proj.language);
      if (transcript?.audio_duration_secs > 1 && Math.abs(transcript.audio_duration_secs - plan.totalDurationSec) > 1.5) {
        const diff = transcript.audio_duration_secs - plan.totalDurationSec;
        const last = plan.shots[plan.shots.length - 1];
        if (last && last.durationSec + diff >= 0.8) {
          last.durationSec = Number((last.durationSec + diff).toFixed(2));
          last.endSec = Number((last.startSec + last.durationSec).toFixed(2));
          plan.totalDurationSec = last.endSec;
        }
      }
      hasVoiceAudio = true;
    } else {
      log("Local TTS voice unavailable offline; using caption-card timing.", 40, "Preparing audio");
    }
  } else if (audioMode === "talking") {
    log("Extracting dialogue audio from clips...", 38, "Preparing audio");
    await prepareTalkingAudio(proj, plan, buildAssetsDir);
    if (!transcript) {
      transcript = await transcribeAudioLocal(voiceWav, proj.language);
    }
    hasVoiceAudio = true;
  }

  let effectiveMusicPath = musicItem?.path || null;
  if (!effectiveMusicPath && style.assetsDir && fs.existsSync(style.assetsDir)) {
    const styleMusic = fs.readdirSync(style.assetsDir).find((f) => /\.(mp3|wav|m4a)$/i.test(f));
    if (styleMusic) effectiveMusicPath = path.join(style.assetsDir, styleMusic);
  }
  if (effectiveMusicPath) {
    log("Preparing background music...", 42, "Preparing music");
    await normalizeAudio48k(effectiveMusicPath, path.join(buildAssetsDir, "bgm.wav"));
    hasMusicAudio = true;
  }

  // 5. Normalize & color-grade every shot
  const byId = new Map(planningMedia.map((m) => [m.id, m]));
  const preparedShots = [];
  for (let i = 0; i < plan.shots.length; i++) {
    const sh = plan.shots[i];
    const item = byId.get(sh.mediaId) || visualMedia[i % visualMedia.length];
    const pct = 45 + Math.round((i / plan.shots.length) * 28);
    log(`Preparing shot ${i + 1} of ${plan.shots.length} (${item.filename})...`, pct, "Preparing visual assets");
    if (isCharOnly) {
      const ext = path.extname(item.path) || ".png";
      const outChar = path.join(buildClipsDir, `shot-${i}${ext}`);
      fs.copyFileSync(item.path, outChar);
      preparedShots.push({ ...sh, isImage: true, relAsset: `assets/clips/shot-${i}${ext}` });
    } else if (item.isImage) {
      const outImg = path.join(buildClipsDir, `shot-${i}.jpg`);
      await preparePhotoAsset({ inputPath: item.path, outPath: outImg, colorGrade: style.colorGrade });
      preparedShots.push({ ...sh, isImage: true, relAsset: `assets/clips/shot-${i}.jpg` });
    } else {
      const outVid = path.join(buildClipsDir, `shot-${i}.mp4`);
      await prepareVideoClip({
        inputPath: item.path,
        outPath: outVid,
        startSec: sh.sourceStartSec,
        durationSec: sh.durationSec + 0.15,
        colorGrade: style.colorGrade,
        keepAudio: false,
      });
      preparedShots.push({ ...sh, isImage: false, relAsset: `assets/clips/shot-${i}.mp4` });
    }
  }

  // 6. Write HyperFrames compositions & index.html
  log("Assembling motion graphics & captions...", 76, "Building composition");
  fs.writeFileSync(path.join(buildCompDir, "hook-card.html"), buildHookCardHtml(plan, style), "utf8");
  plan.cards.forEach((c, idx) => {
    fs.writeFileSync(path.join(buildCompDir, `info-card-${idx}.html`), buildInfoCardHtml(c, idx, style), "utf8");
  });
  const captionData = buildCaptionCuesData(plan, transcript, style);
  if (!captionsEnabled(proj)) captionData.phrases = []; // owner turned captions off; keyword pop-ups stay
  fs.writeFileSync(path.join(buildCompDir, "captions-cues.html"), buildCaptionsHtml(plan, captionData, style, proj), "utf8");

  const indexHtml = buildMainIndexHtml({
    projectId: proj.id,
    plan,
    style,
    preparedShots,
    hasVoiceAudio,
    hasMusicAudio,
    hasLogo,
    characterRelAssets,
  });
  fs.writeFileSync(path.join(buildDir, "index.html"), indexHtml, "utf8");
  saveProjectPlan(proj.id, plan);

  // 7. Lint & capture 4 key preview frames (NO video render yet)
  log("Validating composition...", 82, "Validating");
  await runProcess("node", [HYPERFRAMES_MJS, "lint", buildDir], { cwd: HERK_KIT_ROOT, timeoutMs: 120_000 });
  saveProjectMeta(proj.id, { voicePending: voiceIsDeferred(audioMode) && !withVoice });
  if (!snapshot) {
    return { projectId: proj.id, status: "voiced", durationSec: plan.totalDurationSec };
  }

  const framesDir = path.join(proj.dir, "renders", "frames");
  fs.rmSync(framesDir, { recursive: true, force: true });
  fs.mkdirSync(framesDir, { recursive: true });

  const dur = plan.totalDurationSec;
  const t1 = Number(Math.min(0.8, plan.hook.durationSec * 0.5).toFixed(2));
  const t2 = Number((plan.cards[0] ? plan.cards[0].startSec + 0.6 : dur * 0.35).toFixed(2));
  const t3 = Number((plan.cards[1] ? plan.cards[1].startSec + 0.6 : dur * 0.68).toFixed(2));
  const t4 = Number(Math.max(0.5, dur - 0.6).toFixed(2));
  const timestamps = Array.from(new Set([t1, t2, t3, t4].map((t) => Math.max(0.1, Math.min(dur - 0.1, t)))));

  log("Capturing 4 key frames for your confirmation...", 88, "Capturing preview frames");
  await runProcess(
    "node",
    [
      HYPERFRAMES_MJS,
      "snapshot",
      buildDir,
      "--at",
      timestamps.join(","),
      "--no-end",
      "--describe",
      "false",
      "--output",
      framesDir,
    ],
    { cwd: HERK_KIT_ROOT, timeoutMs: 180_000 },
  );

  const labels = ["Hook Frame", "Story / Chapter", "Action / Highlight", "Closing Frame"];
  const pngFiles = fs
    .readdirSync(framesDir)
    .filter((f) => f.toLowerCase().endsWith(".png"))
    .sort();
  const stamp = Date.now();
  const previewFrames = pngFiles.map((file, idx) => ({
    label: labels[idx] || `Frame ${idx + 1}`,
    timeSec: timestamps[idx] ?? 0,
    url: `/media/projects/${proj.id}/renders/frames/${encodeURIComponent(file)}?t=${stamp}`,
  }));

  saveProjectMeta(proj.id, {
    status: "frames_ready",
    providerUsed,
    previewFrames,
  });

  log("4 key frames ready! Review and confirm before rendering the video.", 100, "Awaiting frame confirmation");

  return {
    projectId: proj.id,
    status: "frames_ready",
    previewFrames,
    durationSec: plan.totalDurationSec,
    providerUsed,
    warning: reviseWarning,
    plan,
  };
}

/** Maps a step's 0-100 progress into [from, to] of the overall bar, so it never jumps backwards. */
export function scaledLog(log, from, to) {
  return (msg, pct, stage) =>
    log(msg, typeof pct === "number" ? from + Math.round((Math.max(0, Math.min(100, pct)) * (to - from)) / 100) : pct, stage);
}

export async function renderConfirmedReel({
  projectId,
  quality = "draft",
  log: rawLog,
  config = null,
  progressFrom = 0,
}) {
  let proj = getProject(projectId);
  if (!proj) throw new Error("Project not found");
  if (proj.format === "carousel" || proj.format === "photo-post") {
    saveProjectMeta(proj.id, { status: "exported" });
    rawLog(`${proj.format === "photo-post" ? "Photo post" : "Carousel slides"} confirmed and ready to download.`, 100, "Exported");
    return { projectId: proj.id, outputSlides: proj.outputSlides || [] };
  }
  let log = progressFrom ? scaledLog(rawLog, progressFrom, 100) : rawLog;
  // The frames were built without AI voice: make the voice now, from the approved plan, then render.
  // Checked before the build check, so a retry after a failed voice step still works.
  if (proj.voicePending === true) {
    if (!config) throw new Error("Voice is still pending; please try rendering again.");
    log("Making the voice for your approved frames...", 2, "Generating voice");
    await prepareAndPreviewFrames({
      projectId,
      config,
      log: scaledLog(log, 2, 45),
      withVoice: true,
      replayPlan: true,
      snapshot: false,
    });
    proj = getProject(projectId);
    log = scaledLog(log, 45, 100);
  }
  const buildDir = path.join(proj.dir, "build");
  if (!fs.existsSync(path.join(buildDir, "index.html")) || !proj.plan) {
    throw new Error("Please generate and preview the 4 key frames first.");
  }

  const isFinal = quality === "high";
  const stamp = Date.now();
  const prefix = isFinal ? "final" : "draft";
  const outFilename = `${prefix}-${stamp}.mp4`;
  const rendersDir = path.join(proj.dir, "renders");
  const outMp4 = path.join(rendersDir, outFilename);

  // Clean up stale temp transaction dirs or old render files (best-effort, ignore if locked)
  try {
    if (fs.existsSync(rendersDir)) {
      for (const ent of fs.readdirSync(rendersDir)) {
        if (ent.startsWith(`.${prefix}.hf-transaction-`) || (ent.startsWith(`${prefix}-`) && ent.endsWith(".mp4") && ent !== outFilename) || ent === `${prefix}.mp4`) {
          try { fs.rmSync(path.join(rendersDir, ent), { recursive: true, force: true }); } catch {}
        }
      }
    }
  } catch {}

  log(`Confirmed! Rendering ${isFinal ? "final high-quality" : "draft preview"} video...`, 15, "Rendering video");
  await runProcess(
    "node",
    [
      HYPERFRAMES_MJS,
      "render",
      buildDir,
      "--quality",
      isFinal ? "high" : "draft",
      "--low-memory-mode",
      "--workers",
      "1",
      "--output",
      outMp4,
    ],
    {
      cwd: HERK_KIT_ROOT,
      timeoutMs: 900_000,
      onLine: (line) => {
        const pctMatch = /(\d{1,3})%\s+(.+)/.exec(line);
        if (pctMatch) {
          const rawPct = Math.max(0, Math.min(100, Number(pctMatch[1])));
          const mappedPct = Math.min(96, 15 + Math.round(rawPct * 0.81));
          log(pctMatch[2].trim(), mappedPct, "Rendering video");
        } else if (/frame|progress|encoding|mux/i.test(line)) {
          log(line);
        }
      },
    },
  );

  const coverPath = path.join(rendersDir, "cover.png");
  try {
    await extractCoverFrame(outMp4, coverPath, proj.plan.coverHint?.timeSec ?? 1.2);
  } catch {
    // non-fatal
  }

  const draftUrl = isFinal ? proj.draftUrl || null : `/media/projects/${proj.id}/renders/${outFilename}?t=${stamp}`;
  const finalUrl = isFinal ? `/media/projects/${proj.id}/renders/${outFilename}?t=${stamp}` : null;
  const coverUrl = fs.existsSync(coverPath) ? `/media/projects/${proj.id}/renders/cover.png?t=${stamp}` : null;

  saveProjectMeta(proj.id, {
    status: isFinal ? "exported" : "draft_ready",
    draftUrl,
    finalUrl,
    coverUrl,
  });

  log(`Video rendered (${proj.plan.totalDurationSec}s).`, 100, "Completed");

  return {
    projectId: proj.id,
    videoUrl: isFinal ? finalUrl : draftUrl,
    coverUrl,
    durationSec: proj.plan.totalDurationSec,
  };
}

async function prepareSlidesForFormat({ proj, config, feedback = "", log }) {
  const style = applyPageBrand(getStyle(proj.styleId) || getStyle("paper-grid-action"), getPage(proj.pageId));
  const isCharOnly = isCharacterOnlyStyle(style);
  const visualMedia = proj.media.filter(isVisualItem);
  if (!isCharOnly && !visualMedia.length) {
    throw new Error("Please add at least one picture or clip first.");
  }
  if (isCharOnly && !(style.characters || []).length) {
    throw new Error("Character assets are missing for Scrapbook Sticker & Tape (Character).");
  }

  const isPost = proj.format === "photo-post";
  log(`Designing ${isPost ? "Photo Post" : "Carousel"} in "${style.name}" style...`, 12, "Planning slides");

  let rawPlan;
  let providerUsed = "local-rules";
  let reviseWarning = "";
  const useGemini = config.mode !== "offline" && Boolean(config.geminiApiKey);

  if (feedback && proj.plan) {
    const res = await revisePlanWithAnyAi({ config, currentPlan: loadRawPlan(proj) || proj.plan, feedback, style, language: proj.language, log });
    rawPlan = res.plan;
    providerUsed = res.provider;
    reviseWarning = res.warning || "";
  } else if (useGemini) {
    try {
      const res = await planSlidesWithGemini({
        apiKey: config.geminiApiKey,
        model: config.geminiModel,
        mediaItems: proj.media,
        style,
        format: proj.format,
        slideCount: proj.slideCount,
        language: proj.language,
        storyPrompt: proj.storyPrompt,
        statLabel: proj.statLabel,
        dayNumber: proj.dayNumber,
        log: (m) => log(m, 26, "Planning with Gemini"),
      });
      rawPlan = res.plan;
      providerUsed = res.provider;
    } catch (err) {
      log(`Gemini unavailable (${err.message}); planning slides offline...`, 26, "Planning offline");
      if (config.mode === "gemini") throw err;
      const off = await planSlidesOffline({
        ollamaModel: config.ollamaModel,
        mediaItems: proj.media,
        style,
        format: proj.format,
        slideCount: proj.slideCount,
        language: proj.language,
        storyPrompt: proj.storyPrompt,
        statLabel: proj.statLabel,
        dayNumber: proj.dayNumber,
      });
      rawPlan = off.plan;
      providerUsed = off.provider;
    }
  } else {
    const off = await planSlidesOffline({
      ollamaModel: config.ollamaModel,
      mediaItems: proj.media,
      style,
      format: proj.format,
      slideCount: proj.slideCount,
      language: proj.language,
      storyPrompt: proj.storyPrompt,
      statLabel: proj.statLabel,
      dayNumber: proj.dayNumber,
    });
    rawPlan = off.plan;
    providerUsed = off.provider;
  }

  const slides = Array.isArray(rawPlan?.slides) && rawPlan.slides.length
    ? rawPlan.slides.slice(0, isPost ? 1 : 7)
    : [{ mediaId: visualMedia[0]?.id || "", kicker: "POST", headline: proj.title || "HIGHLIGHT", body: proj.storyPrompt || "" }];

  const buildDir = path.join(proj.dir, "build");
  const buildAssetsDir = path.join(buildDir, "assets");
  const buildSlidesDir = path.join(buildAssetsDir, "slides");
  const buildFontsDir = path.join(buildAssetsDir, "fonts");
  applyAutoCaption(proj, rawPlan, rawPlan?.title);
  fs.rmSync(buildDir, { recursive: true, force: true });
  fs.mkdirSync(buildSlidesDir, { recursive: true });
  fs.mkdirSync(buildFontsDir, { recursive: true });

  fs.copyFileSync(GSAP_PATH, path.join(buildAssetsDir, "gsap.min.js"));
  for (const fontFile of ["Montserrat-Bold.ttf", "Montserrat-ExtraBold.ttf"]) {
    const src = path.join(BRAND_FONTS_DIR, fontFile);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(buildFontsDir, fontFile));
  }
  fs.writeFileSync(path.join(buildDir, "tokens.css"), buildTokensCss(style), "utf8");

  const byId = new Map(proj.media.map((m) => [m.id, m]));
  const styleChars = style.characters || [];
  const preparedSlides = [];
  for (let i = 0; i < slides.length; i++) {
    const s = slides[i];
    log(`Preparing slide ${i + 1} of ${slides.length}...`, 40 + Math.round((i / slides.length) * 30), "Preparing slide media");
    if (isCharOnly) {
      const requested = String(s.characterPose || "").toLowerCase();
      const pickedChar =
        styleChars.find((c) => c.name.toLowerCase() === requested) ||
        styleChars.find((c) => requested && c.name.toLowerCase().includes(requested)) ||
        styleChars[i % styleChars.length];
      const ext = path.extname(pickedChar.path) || ".png";
      const outChar = path.join(buildSlidesDir, `char-${i}${ext}`);
      fs.copyFileSync(pickedChar.path, outChar);
      preparedSlides.push({
        ...s,
        bgRel: "",
        charRel: `assets/slides/char-${i}${ext}`,
      });
    } else {
      const item = byId.get(s.mediaId) || visualMedia[i % visualMedia.length];
      const outImg = path.join(buildSlidesDir, `bg-${i}.jpg`);
      if (item.isImage) {
        await runProcess("ffmpeg", [
          "-y",
          "-i",
          item.path,
          "-vf",
          `scale=1080:1350:force_original_aspect_ratio=increase,crop=1080:1350${style.colorGrade ? `,${style.colorGrade}` : ""}`,
          "-q:v",
          "2",
          outImg,
        ]);
      } else {
        const tFrame = Math.max(0, Math.min(Math.max(0, item.duration - 0.2), Number(s.frameTimeSec) || 0.5));
        await runProcess("ffmpeg", [
          "-y",
          "-ss",
          String(tFrame),
          "-i",
          item.path,
          "-frames:v",
          "1",
          "-vf",
          `scale=1080:1350:force_original_aspect_ratio=increase,crop=1080:1350${style.colorGrade ? `,${style.colorGrade}` : ""}`,
          "-q:v",
          "2",
          outImg,
        ]);
      }
      preparedSlides.push({
        ...s,
        bgRel: `assets/slides/bg-${i}.jpg`,
        charRel: "",
      });
    }
  }

  const variant = style.cards?.variant || "paper-grid";
  const isScrapPhoto = variant === "scrapbook-sticker";
  const isScrapChar = variant === "scrapbook-sticker-character";
  const isScrapbook = isScrapPhoto || isScrapChar;
  const isGemini3d = variant === "gemini-pack-3d";
  const isGlass = variant === "dark-glass";
  const isUpper = style.typography?.uppercaseHeadlines !== false;
  const fmtText = (txt) => escapeHtml(isUpper ? String(txt || "").toUpperCase() : String(txt || ""));

  const slideMarkup = preparedSlides
    .map((sl, idx) => {
      const counter = preparedSlides.length > 1 ? `<span class="slide-num">${idx + 1} / ${preparedSlides.length}</span>` : "";
      return `      <div id="slide-${idx}" class="clip slide-frame" data-start="${idx}" data-duration="1.0" data-track-index="0">
        ${sl.bgRel ? `<img class="slide-bg ${isScrapPhoto ? "is-sticker-bg" : ""}" src="${sl.bgRel}" alt="" />` : ""}
        <div class="slide-scrim"></div>
        ${sl.charRel ? `<img class="slide-char ${isScrapChar ? "is-char-hero" : ""}" src="${sl.charRel}" alt="" />` : ""}
        <div class="slide-content">
          <div class="slide-card ${isGemini3d ? "is-g3d" : isScrapbook ? "is-scrap" : isGlass ? "is-glass" : "is-paper"}">
            <div class="slide-top-row">
              <span class="slide-kicker">${fmtText(sl.kicker || style.name)}</span>
              ${counter}
            </div>
            <h1 class="slide-headline">${fmtText(sl.headline)}</h1>
            ${sl.body ? `<p class="slide-body">${escapeHtml(sl.body)}</p>` : ""}
          </div>
        </div>
      </div>`;
    })
    .join("\n");

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1080, height=1350" />
    <title>${escapeHtml(rawPlan?.title || proj.title)}</title>
    <link rel="stylesheet" href="tokens.css" />
    <script src="assets/gsap.min.js"></script>
    <style>
      @font-face { font-family: "Montserrat"; src: url("assets/fonts/Montserrat-Bold.ttf") format("truetype"); font-weight: 700; }
      @font-face { font-family: "Montserrat"; src: url("assets/fonts/Montserrat-ExtraBold.ttf") format("truetype"); font-weight: 800; }
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body, #root { width: 1080px; height: 1350px; overflow: hidden; background: var(--style-bg, #0b0d10); }
      #root { position: relative; }
      .slide-frame {
        position: absolute; inset: 0; width: 1080px; height: 1350px; overflow: hidden;
        ${isScrapbook ? "background: #ebe5db; background-image: repeating-linear-gradient(90deg, rgba(172,191,202,0.34) 0 28px, transparent 28px 56px), repeating-linear-gradient(0deg, rgba(47,35,27,0.04) 0 1px, transparent 1px 44px);" : ""}
      }
      .slide-bg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
      .slide-bg.is-sticker-bg {
        top: 320px; left: 110px; width: 860px; height: 880px;
        border: 16px solid #ffffff; border-radius: 22px; box-shadow: 0 22px 44px rgba(47,35,27,0.28);
      }
      .slide-scrim {
        ${isScrapbook ? "display: none;" : ""}
        position: absolute; inset: 0;
        background: linear-gradient(180deg, rgba(0,0,0,0.20) 0%, rgba(0,0,0,0.10) 45%, rgba(0,0,0,0.72) 100%);
      }
      .slide-char {
        position: absolute; bottom: 24px; right: 24px; height: 480px; width: auto;
        object-fit: contain; z-index: 3; filter: drop-shadow(0 14px 24px rgba(0,0,0,0.45));
      }
      .slide-char.is-char-hero {
        bottom: 64px; left: 50%; right: auto; transform: translateX(-50%);
        height: 760px; width: auto; max-width: 880px;
        filter: drop-shadow(0 0 8px #fff) drop-shadow(0 0 8px #fff) drop-shadow(0 18px 30px rgba(47,35,27,0.28));
      }
      .slide-content {
        position: relative; z-index: 4; height: 100%; padding: 72px;
        display: flex; flex-direction: column;
        justify-content: ${isScrapbook || isGemini3d ? "flex-start" : "flex-end"};
      }
      .slide-card { width: 100%; padding: 30px 34px; }
      .slide-card.is-paper {
        background: var(--style-card-bg, #efe9dc); color: var(--style-card-text, #17130e);
        border: 3px solid var(--style-card-border, #f26a1b); box-shadow: 10px 12px 0 rgba(0,0,0,0.34);
      }
      .slide-card.is-glass {
        background: rgba(10,18,32,0.82); color: #fff;
        border: 2px solid var(--style-accent, #7dd3fc); border-radius: 20px; backdrop-filter: blur(12px);
      }
      .slide-card.is-scrap { background: transparent; text-align: center; padding: 0; }
      .slide-card.is-g3d { background: transparent; text-align: center; padding: 0; }
      .slide-top-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; }
      .slide-card.is-scrap .slide-top-row, .slide-card.is-g3d .slide-top-row { justify-content: center; gap: 16px; }
      .slide-kicker {
        font-family: var(--style-font-body, "Montserrat", sans-serif); font-weight: 700; font-size: 24px;
        letter-spacing: 0.12em; padding: 6px 14px; border-radius: 4px;
        background: var(--style-card-border, #f26a1b); color: #fff;
      }
      .slide-card.is-scrap .slide-kicker { background: #f2b5ae; color: #2f231b; }
      .slide-card.is-g3d .slide-kicker { background: #f97316; color: #111318; }
      .slide-num {
        font-family: var(--style-font-body, "Montserrat", sans-serif); font-weight: 800; font-size: 22px;
        opacity: 0.85;
      }
      .slide-headline {
        font-family: var(--style-font-display, "Montserrat", sans-serif); font-weight: 800;
        font-size: 58px; line-height: 1.08;
      }
      .slide-card.is-scrap .slide-headline {
        color: #e25845; font-size: 64px;
        text-shadow: -5px -5px 0 #fff, 5px -5px 0 #fff, -5px 5px 0 #fff, 5px 5px 0 #fff;
      }
      .slide-card.is-g3d .slide-headline {
        color: #FFD400; font-size: 64px;
        text-shadow: -5px -5px 0 #091322, 5px -5px 0 #091322, -5px 5px 0 #091322, 5px 5px 0 #091322;
      }
      .slide-body {
        margin-top: 14px; font-family: var(--style-font-body, "Montserrat", sans-serif);
        font-weight: 700; font-size: 30px; line-height: 1.28; opacity: 0.92;
      }
      .slide-card.is-scrap .slide-body {
        display: inline-block; background: #f2b5ae; color: #2f231b; padding: 8px 18px;
      }
      .slide-card.is-g3d .slide-body {
        display: inline-block; background: rgba(12,28,54,0.88); color: #FFD400; padding: 8px 18px; border-radius: 8px;
      }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="${escapeHtml(proj.id)}" data-start="0" data-duration="${preparedSlides.length}" data-width="1080" data-height="1350">
${slideMarkup}
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      var tl = gsap.timeline({ paused: true });
      tl.set({}, {}, ${preparedSlides.length});
      window.__timelines["${escapeHtml(proj.id)}"] = tl;
    </script>
  </body>
</html>`;

  fs.writeFileSync(path.join(buildDir, "index.html"), html, "utf8");
  const plan = { title: rawPlan?.title || proj.title, slides: preparedSlides };
  saveProjectPlan(proj.id, plan);

  log("Validating slide layout...", 80, "Validating");
  await runProcess("node", [HYPERFRAMES_MJS, "lint", buildDir], { cwd: HERK_KIT_ROOT, timeoutMs: 120_000 });

  const slidesOutDir = path.join(proj.dir, "renders", "slides");
  fs.rmSync(slidesOutDir, { recursive: true, force: true });
  fs.mkdirSync(slidesOutDir, { recursive: true });
  const timestamps = preparedSlides.map((_, i) => (i + 0.5).toFixed(1));

  log(`Rendering ${preparedSlides.length} PNG slide(s)...`, 88, "Rendering PNG slides");
  await runProcess(
    "node",
    [HYPERFRAMES_MJS, "snapshot", buildDir, "--at", timestamps.join(","), "--no-end", "--describe", "false", "--output", slidesOutDir],
    { cwd: HERK_KIT_ROOT, timeoutMs: 180_000 },
  );

  const stamp = Date.now();
  const pngFiles = fs.readdirSync(slidesOutDir).filter((f) => f.toLowerCase().endsWith(".png")).sort();
  const outputSlides = pngFiles.map((file, idx) => ({
    label: preparedSlides.length === 1 ? "Photo Post" : `Slide ${idx + 1}`,
    timeSec: Number(timestamps[idx] || idx),
    url: `/media/projects/${proj.id}/renders/slides/${encodeURIComponent(file)}?t=${stamp}`,
  }));

  saveProjectMeta(proj.id, {
    status: "frames_ready",
    providerUsed,
    previewFrames: outputSlides,
    outputSlides,
  });

  log(`Done! ${outputSlides.length} slide(s) ready.`, 100, "Ready");
  return {
    projectId: proj.id,
    status: "frames_ready",
    previewFrames: outputSlides,
    outputSlides,
    providerUsed,
    warning: reviseWarning,
    plan,
  };
}

async function prepareAiVideoForStudio({ proj, config, feedback = "", log, withVoice = false, replayPlan = false, snapshot = true }) {
  const style = getAiVideoStyle();
  if (!style || !(style.characters || []).length) {
    throw new Error("Low-Poly 3D Studio character assets are missing.");
  }

  const castMode = ["lakshay", "claude", "both"].includes(proj.characterOverlay)
    ? proj.characterOverlay
    : "both";
  let audioMode = resolveEffectiveAudioMode(proj);
  if (audioMode === "talking" || audioMode === "auto") {
    const hasVo = proj.media.some((m) => m.role === "voiceover");
    audioMode = hasVo ? "voiceover" : "tts";
  }

  log(`Preparing Low-Poly 3D Studio AI Video (cast: ${castMode}, audio: ${audioMode})...`, 8, "Preparing studio");

  let transcript = null;
  const voItem = proj.media.find((m) => m.role === "voiceover");
  const musicItem = proj.media.find((m) => m.role === "music");
  if (audioMode === "voiceover" && voItem) {
    log("Transcribing uploaded voiceover...", 14, "Transcribing voiceover");
    transcript = await transcribeAudioLocal(voItem.path, proj.language);
  }

  let rawPlan;
  let providerUsed = "local-rules";
  let reviseWarning = "";
  const useGemini = config.mode !== "offline" && Boolean(config.geminiApiKey);

  if (replayPlan) {
    // Draft render: rebuild from the exact plan the owner approved in the frames, never re-plan.
    rawPlan = loadRawPlan(proj) || proj.plan;
    if (!rawPlan) throw new Error("Please generate and preview the 4 key frames first.");
    providerUsed = proj.providerUsed || providerUsed;
  } else if (feedback && proj.plan) {
    const res = await revisePlanWithAnyAi({ config, currentPlan: loadRawPlan(proj) || proj.plan, feedback, style, language: proj.language, log });
    rawPlan = res.plan;
    providerUsed = res.provider;
    reviseWarning = res.warning || "";
  } else if (useGemini) {
    try {
      log("Directing Low-Poly 3D Studio skit with Gemini...", 24, "Planning skit");
      const res = await planAiVideoWithGemini({
        apiKey: config.geminiApiKey,
        model: config.geminiModel,
        castMode,
        audioMode,
        transcript,
        targetDurationSec: proj.targetDurationSec,
        language: proj.language,
        storyPrompt: proj.storyPrompt,
      });
      rawPlan = res.plan;
      providerUsed = res.provider;
    } catch (err) {
      log(`Gemini unavailable (${err.message}); directing skit locally...`, 26, "Planning offline");
      if (config.mode === "gemini") throw err;
      const off = await planAiVideoOffline({
        ollamaModel: config.ollamaModel,
        castMode,
        audioMode,
        transcript,
        targetDurationSec: proj.targetDurationSec,
        language: proj.language,
        storyPrompt: proj.storyPrompt,
      });
      rawPlan = off.plan;
      providerUsed = off.provider;
    }
  } else {
    const off = await planAiVideoOffline({
      ollamaModel: config.ollamaModel,
      castMode,
      audioMode,
      transcript,
      targetDurationSec: proj.targetDurationSec,
      language: proj.language,
      storyPrompt: proj.storyPrompt,
    });
    rawPlan = off.plan;
    providerUsed = off.provider;
  }

  if (!replayPlan) {
    saveRawPlan(proj, rawPlan);
    applyAutoCaption(proj, rawPlan, rawPlan?.title);
  }
  // Normalize beats timeline
  const lineVoices = proj.lineVoices && typeof proj.lineVoices === "object" ? proj.lineVoices : {};
  const lineVoMap = new Map();
  for (const m of proj.media || []) {
    if (m.role === "line_vo" && m.lineIndex !== undefined && m.lineIndex !== null) {
      lineVoMap.set(Number(m.lineIndex), m);
    }
  }
  const parsedUiLines = parseScriptLinesForUi({ storyPrompt: proj.storyPrompt || "", format: "ai-video", castMode });
  let tCursor = 0;
  const rawBeats = Array.isArray(rawPlan?.beats) && rawPlan.beats.length ? rawPlan.beats : [];
  const alignedCount = audioMode === "hybrid" && parsedUiLines.length >= 2 ? parsedUiLines.length : rawBeats.length;
  const baseBeats = alignedCount
    ? Array.from({ length: alignedCount }, (_, idx) => {
        const aiB = rawBeats[idx] || {};
        const parsedB = parsedUiLines[idx];
        const ov = lineVoices[String(idx)] || lineVoices[idx] || {};
        const lockText = audioMode === "hybrid" && parsedB ? parsedB.text : aiB.spokenLine || parsedB?.text;
        const lockSpeaker = ov.speaker || (audioMode === "hybrid" && parsedB ? parsedB.speaker : aiB.speaker || parsedB?.speaker);
        return {
          ...aiB,
          spokenLine: lockText || "watch how this works.",
          speaker: lockSpeaker || "lakshay",
          silent: parsedB ? Boolean(parsedB.silent) : Boolean(aiB.silent),
          isEndcard: parsedB ? Boolean(parsedB.silent) : Boolean(aiB.isEndcard),
        };
      })
    : [
        { durationSec: 2.5, speaker: castMode === "claude" ? "claude" : "lakshay", emotion: "normal", action: "sitting", spokenLine: "Watch how this studio skit works.", lakshayPose: "lakshay-3q", claudePose: "claude-deadpan", camera: "desk-shot", keywordSticker: "STUDIO", caption: "WATCH THIS SKIT" },
        { durationSec: 2.5, speaker: castMode === "lakshay" ? "lakshay" : "claude", emotion: "deadpan", action: "sitting", spokenLine: "Zero enthusiasm, exact timing.", lakshayPose: "lakshay-normal", claudePose: "claude-blink", camera: castMode === "lakshay" ? "lakshay-closeup" : "claude-closeup", keywordSticker: "", caption: "LOW POLY 3D" },
      ];
  let beats = baseBeats.map((b, idx) => {
    const dur = Math.max(1.0, Math.min(8.0, Number(b.durationSec) || 2.4));
    const startSec = Number(tCursor.toFixed(3));
    tCursor += dur;
    const rawSpk = String(b.speaker || "lakshay").toLowerCase();
    const speaker = rawSpk === "announcement" ? "announcement" : castMode === "both" ? rawSpk : castMode;
    const spokenLine = String(b.spokenLine || b.caption || "").trim();
    const silent = Boolean(b.silent);
    const isEndcard = Boolean(b.isEndcard) || silent;
    const action = String(
      b.action ||
        (isEndcard
          ? "sitting"
          : /walk|pace|don't watch terminals|call me/i.test(spokenLine)
            ? "walking"
            : /built a hook|typing|laptop|code|script/i.test(spokenLine)
              ? "typing"
              : speaker === "announcement" && idx % 2 === 1
                ? "walking"
                : "sitting"),
    );
    const camera = String(
      b.camera ||
        (isEndcard
          ? "desk-shot"
          : action === "walking"
            ? "walking-wide"
            : action === "typing"
              ? "over-laptop"
              : speaker === "claude"
                ? "claude-closeup"
                : "desk-shot"),
    );
    return {
      startSec,
      endSec: Number(tCursor.toFixed(3)),
      speechStartSec: startSec,
      speechEndSec: Number((tCursor - 0.12).toFixed(3)),
      durationSec: Number(dur.toFixed(2)),
      speaker,
      emotion: String(b.emotion || (speaker === "claude" ? "deadpan" : "normal")),
      action,
      spokenLine,
      silent,
      isEndcard,
      pauseAfterSec: Number(b.pauseAfterSec || (speaker === "claude" ? 0.34 : 0.18)),
      lakshayPose: String(b.lakshayPose || "lakshay-3q"),
      claudePose: String(b.claudePose || "claude-deadpan"),
      camera,
      activeTerminal: String(b.activeTerminal || ""),
      props: Array.isArray(b.props) && b.props.length ? b.props : ["laptop", "chair", "terminals", "desk-terminal", "mug", "lamp"],
      keywordSticker: String(b.keywordSticker || "").slice(0, 24),
      caption: String(b.caption || spokenLine),
      highlightWord: String(b.highlightWord || ""),
    };
  });

  let totalDurationSec = Number(Math.max(3.0, tCursor).toFixed(2));
  const buildDir = path.join(proj.dir, "build");
  const buildAssetsDir = path.join(buildDir, "assets");
  const buildCharsDir = path.join(buildAssetsDir, "chars");
  const buildFontsDir = path.join(buildAssetsDir, "fonts");
  const buildSfxDir = path.join(buildAssetsDir, "sfx");

  // Until a voiced build finishes, the draft must (re)make the voice, even if this build fails half-way.
  if (voiceIsDeferred(audioMode)) saveProjectMeta(proj.id, { voicePending: true });
  fs.rmSync(buildDir, { recursive: true, force: true });
  fs.mkdirSync(buildCharsDir, { recursive: true });
  fs.mkdirSync(buildFontsDir, { recursive: true });
  fs.mkdirSync(buildSfxDir, { recursive: true });

  fs.copyFileSync(GSAP_PATH, path.join(buildAssetsDir, "gsap.min.js"));
  for (const fontFile of ["Montserrat-Bold.ttf", "Montserrat-ExtraBold.ttf"]) {
    const src = path.join(BRAND_FONTS_DIR, fontFile);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(buildFontsDir, fontFile));
  }

  // Prepare & copy 3D studio scene plates + high-res full-body lip-sync viseme sprites
  const srcCharsDir = path.dirname(style.characters[0].path);
  const styleAssetsDir = path.dirname(srcCharsDir);
  const lipsyncCacheDir = path.join(styleAssetsDir, "characters_lipsync");
  const packDir = path.join(STUDIO_ROOT, "refs", "gemini-pack");
  const buildScenesDir = path.join(buildAssetsDir, "scenes");
  fs.mkdirSync(buildScenesDir, { recursive: true });

  let studioManifest = null;
  try {
    log("Preparing 3D studio scenes and full-body lip-sync sprites...", 32, "Preparing 3D studio");
    studioManifest = await prepareStudioPack(packDir, styleAssetsDir);
  } catch {
    studioManifest = null;
  }

  for (const scFile of ["scene_bg.png", "desk_fg.png", "prop_laptop.png"]) {
    const srcSc = path.join(styleAssetsDir, "scenes", scFile);
    if (fs.existsSync(srcSc)) {
      fs.copyFileSync(srcSc, path.join(buildScenesDir, scFile));
    }
  }

  const charMap = new Map();
  for (const c of style.characters) {
    const poseName = c.name;
    const visFiles = studioManifest?.poses?.[poseName];
    if (Array.isArray(visFiles) && visFiles.length >= 1) {
      const vf = visFiles[0];
      const srcV = path.join(lipsyncCacheDir, vf);
      if (fs.existsSync(srcV)) {
        fs.copyFileSync(srcV, path.join(buildCharsDir, vf));
        charMap.set(poseName, `assets/chars/${vf}`);
        continue;
      }
    }
    const fname = path.basename(c.path);
    fs.copyFileSync(c.path, path.join(buildCharsDir, fname));
    charMap.set(poseName, `assets/chars/${fname}`);
  }

  // Audio prep — synthesize distinct voices for Lakshay, Claude, and System Announcement
  let hasVoiceAudio = false;
  let hasMusicAudio = false;
  const voiceWav = path.join(buildAssetsDir, "voice.wav");
  const scriptText = rawPlan?.narrationScript || beats.filter((b) => !b.silent).map((b) => b.spokenLine || b.caption).join(" ");

  if (audioMode === "voiceover") {
    if (!voItem) {
      throw new Error("Please record or upload your voiceover first (or switch Audio & Narration to Automated AI Voice).");
    }
    log("Preparing your uploaded voiceover audio...", 40, "Preparing audio");
    await normalizeAudio48k(voItem.path, voiceWav, { trimSilences: false });
    const voDur = Number(transcript?.audio_duration_secs || voItem.duration || totalDurationSec);
    if (voDur > 1.0 && beats.length) {
      const scale = voDur / Math.max(0.5, totalDurationSec);
      let tc = 0;
      beats = beats.map((b, bi) => {
        const d = bi === beats.length - 1
          ? Math.max(0.8, Number((voDur - tc).toFixed(2)))
          : Math.max(0.8, Number((b.durationSec * scale).toFixed(2)));
        const s = Number(tc.toFixed(3));
        tc += d;
        return {
          ...b,
          startSec: s,
          endSec: Number(tc.toFixed(3)),
          speechStartSec: s,
          speechEndSec: Number((tc - 0.1).toFixed(3)),
          durationSec: d,
        };
      });
      totalDurationSec = Number(Math.max(voDur, tc).toFixed(2));
    }
    hasVoiceAudio = true;
  } else if (voiceIsDeferred(audioMode) && !withVoice) {
    log("Skipping voice for now: it will be made when you render the draft.", 38, "Preparing frames");
  } else if (voiceIsDeferred(audioMode)) {
    log(
      audioMode === "hybrid"
        ? "Mixing your recorded lines with AI voices for Claude & Announcements..."
        : "Synthesizing character & announcement voices...",
      40,
      "Generating character voices",
    );
    const voiceLakshay = proj.voiceLakshay || "am_michael";
    const voiceClaude = proj.voiceClaude || "bm_george";
    const voiceAnnouncement = proj.voiceAnnouncement || "af_nova";
    const targetLen = Number(proj.targetDurationSec) || 0;
    const dlg = await synthesizeDialogueTrack(
      beats.map((b, i) => {
        const ov = lineVoices[String(i)] || lineVoices[i] || {};
        const effSpeaker = ov.speaker || b.speaker;
        const wantRecord = audioMode === "hybrid" && (ov.mode ? ov.mode === "record" : effSpeaker === "lakshay") && !b.silent;
        const customMedia = wantRecord ? lineVoMap.get(i) : null;
        const chosenVoice =
          ov.voiceId ||
          (effSpeaker === "claude"
            ? voiceClaude
            : effSpeaker === "announcement"
              ? voiceAnnouncement
              : voiceLakshay);
        return {
          text: b.spokenLine || b.caption,
          speaker: effSpeaker,
          emotion: b.emotion,
          voiceId: chosenVoice,
          customAudioPath: customMedia?.path || "",
          silent: b.silent,
          pauseAfterSec: b.pauseAfterSec,
          fallbackSec: b.durationSec,
        };
      }),
      voiceWav,
      buildAssetsDir,
      { targetDurationSec: targetLen },
    );
    if (!dlg.fallbackSilent && dlg.timings.length === beats.length) {
      beats = beats.map((b, i) => ({
        ...b,
        startSec: dlg.timings[i].beatStartSec,
        endSec: dlg.timings[i].beatEndSec,
        speechStartSec: dlg.timings[i].speechStartSec,
        speechEndSec: dlg.timings[i].speechEndSec,
        durationSec: dlg.timings[i].durationSec,
      }));
      totalDurationSec = Math.max(3.0, dlg.totalDurationSec);
      hasVoiceAudio = true;
    }
  }
  if (audioMode !== "voiceover" && Number(proj.targetDurationSec) > 0 && totalDurationSec > Number(proj.targetDurationSec) + 0.5 && !hasVoiceAudio) {
    const scale = Number(proj.targetDurationSec) / totalDurationSec;
    let tc = 0;
    beats = beats.map((b) => {
      const d = Math.max(0.8, Number((b.durationSec * scale).toFixed(2)));
      const s = Number(tc.toFixed(3));
      tc += d;
      return {
        ...b,
        startSec: s,
        endSec: Number(tc.toFixed(3)),
        speechStartSec: s,
        speechEndSec: Number((tc - 0.1).toFixed(3)),
        durationSec: d,
      };
    });
    totalDurationSec = Number(tc.toFixed(2));
  }
  if (musicItem) {
    await normalizeAudio48k(musicItem.path, path.join(buildAssetsDir, "bgm.wav"));
    hasMusicAudio = true;
  }

  const hook = {
    kicker: "",
    pre: "",
    key: String(beats[0]?.keywordSticker || "").slice(0, 24),
    durationSec: 0,
  };
  fs.writeFileSync(path.join(buildDir, "tokens.css"), buildTokensCss(style), "utf8");

  const aiAutoEvents = beats.map((b, i) => {
    if (b.isEndcard) {
      return { timeSec: b.startSec, preferred: ["sparkle.mp3", "chime.mp3", "pop-long.wav"] };
    }
    if (b.speaker === "announcement" || b.activeTerminal === "PM" || b.activeTerminal === "QA") {
      return { timeSec: b.startSec, preferred: ["pop-bubble-alert.wav", "notification.mp3", "ping.mp3"] };
    }
    if (b.action === "typing") {
      return { timeSec: b.startSec, preferred: ["typing.mp3", "click-select.wav", "click.mp3"] };
    }
    if (b.speaker === "claude") {
      return { timeSec: b.startSec, preferred: ["swoosh-transition-vacuum.wav", "click-select.wav", "impact-bass-1.mp3"] };
    }
    return {
      timeSec: b.startSec,
      preferred: [
        i === 0 ? "pop-bubble-alert.wav" : i % 2 === 0 ? "whoosh-cinematic-fast.wav" : "whoosh-air.wav",
        "pop-long.wav",
        "whoosh-short.mp3",
      ],
    };
  });
  const sfxCues = buildSfxTimeline({
    rawCues: rawPlan?.sfxCues,
    autoEvents: aiAutoEvents,
    totalDurationSec,
    buildSfxDir,
    maxCues: 14,
  });

  const fullBodyPoses = new Set(["lakshay-3q", "lakshay-front", "lakshay-side", "claude-3q", "claude-front", "claude-side"]);
  const lakshaySprites = Array.from(charMap.entries()).filter(([k]) => k.startsWith("lakshay-"));
  const claudeSprites = Array.from(charMap.entries()).filter(([k]) => k.startsWith("claude-"));
  const showLakshay = castMode === "both" || castMode === "lakshay";
  const showClaude = castMode === "both" || castMode === "claude";

  // Split every spoken beat into crisp sequential 2–4 word lower-third captions (like the reference reels)
  const formatCapToken = (w) => {
    if (/^(AI|QA|PM|UI|API|CSS|HTML|CLI|HOOK|LEAD|FRONTEND|BACKEND|DESIGNER)$/i.test(w.replace(/[^a-zA-Z]/g, ""))) {
      return w;
    }
    if (/^(Lakshay|Claude|I|I'm|I'd|I'll|Fat|Fry|Builds)/i.test(w)) return w;
    return w.toLowerCase();
  };

  const captionPhrases = [];
  const endcardBeats = [];
  beats.forEach((b) => {
    if (b.isEndcard) {
      endcardBeats.push(b);
      return;
    }
    if (!captionsEnabled(proj)) return;
    const rawLine = String(b.spokenLine || b.caption || "").trim();
    if (!rawLine) return;
    const allTokens = rawLine.split(/\s+/).filter(Boolean);
    const chunks = [];
    for (let i = 0; i < allTokens.length; i += 3) {
      chunks.push(allTokens.slice(i, i + 3));
    }
    const spStart = b.speechStartSec ?? b.startSec;
    const spEnd = Math.max(spStart + 0.5, b.speechEndSec ?? b.endSec);
    const span = spEnd - spStart;
    const totalWords = Math.max(1, allTokens.length);
    let wCursor = 0;
    chunks.forEach((chunk) => {
      const cStart = Number((spStart + (wCursor / totalWords) * span).toFixed(3));
      wCursor += chunk.length;
      const cEnd = Number((spStart + (wCursor / totalWords) * span).toFixed(3));
      captionPhrases.push({
        start: cStart,
        end: Math.max(cStart + 0.28, cEnd),
        isClaude: b.speaker === "claude",
        isAnnouncement: b.speaker === "announcement",
        words: chunk.map((t) => ({ text: formatCapToken(t) })),
      });
    });
  });

  const stickerBeats = beats.filter((b) => b.keywordSticker && !b.isEndcard);
  const stickerMarkup = stickerBeats
    .map((b, idx) => {
      const parts = b.keywordSticker.trim().split(/\s+/).filter(Boolean);
      const topLine = parts.length > 1 ? parts.slice(0, -1).join(" ") : "";
      const mainLine = parts.length > 1 ? parts[parts.length - 1] : parts[0];
      return `<div id="kw-sticker-${idx}" class="kw-sticker">${topLine ? `<span class="kw-top">${escapeHtml(topLine.toUpperCase())}</span>` : ""}<span class="kw-main">${escapeHtml(mainLine.toUpperCase())}</span></div>`;
    })
    .join("\n      ");

  const endcardMarkup = endcardBeats
    .map((b, idx) => {
      const txt = String(b.spokenLine || b.caption || "comment HOOK").trim();
      const ctaMatch = txt.match(/(comment\s+[A-Z0-9_]+|follow\s+@[\w.]+)/i);
      const ctaText = ctaMatch ? ctaMatch[1] : b.keywordSticker || "comment HOOK";
      const promptLine = ctaMatch ? txt.replace(ctaMatch[0], "").replace(/and\s*i['’]ll.*$/i, "").trim() : txt;
      return `<div id="endcard-${idx}" class="endcard-wrap">
        ${promptLine ? `<div class="endcard-q">${escapeHtml(promptLine)}</div>` : ""}
        <div class="endcard-pill">${escapeHtml(ctaText)}</div>
      </div>`;
    })
    .join("\n      ");

  const announceBeats = beats.filter((b) => b.speaker === "announcement");
  const announceMarkup = announceBeats
    .map(
      (b, idx) =>
        `<div id="sys-toast-${idx}" class="sys-toast"><span class="sys-dot"></span><span>${escapeHtml(b.spokenLine || b.caption)}</span></div>`,
    )
    .join("\n      ");

  const captionMarkup = captionPhrases
    .map(
      (ph, idx) =>
        `<div id="cap-beat-${idx}" class="ai-cap-wrap ${ph.isClaude ? "is-claude" : ph.isAnnouncement ? "is-sys" : ""}">${ph.words
          .map((w) => `<span class="ai-cap-word">${escapeHtml(w.text)}</span>`)
          .join(" ")}</div>`,
    )
    .join("\n      ");

  const panes = ["LEAD", "FRONTEND", "DESIGNER", "QA", "PM", "BACKEND"];

  const timelineLines = [];

  beats.forEach((b, idx) => {
    const t = b.startSec;
    const spStart = b.speechStartSec ?? b.startSec;
    const spEnd = Math.max(spStart + 0.35, b.speechEndSec ?? b.endSec);
    const spDur = Number((spEnd - spStart).toFixed(2));
    const isLakSpeaking = !b.silent && (b.speaker === "lakshay" || b.speaker === "both");
    const isClaSpeaking = !b.silent && (b.speaker === "claude" || b.speaker === "both");

    const isLakCloseup = b.camera === "lakshay-closeup" && showLakshay;
    const isClaCloseup = b.camera === "claude-closeup" && showClaude;
    const isOverLaptop = !isLakCloseup && !isClaCloseup && (b.action === "typing" || b.camera === "over-laptop");
    const isWalking = !isLakCloseup && !isClaCloseup && !isOverLaptop && (b.action === "walking" || b.camera === "walking-wide");

    const lakPose = isLakCloseup
      ? (charMap.has(b.lakshayPose) ? b.lakshayPose : "lakshay-normal")
      : isWalking
        ? (charMap.has("lakshay-front") ? "lakshay-front" : "lakshay-3q")
        : (charMap.has("lakshay-3q") ? "lakshay-3q" : "lakshay-front");

    const claPose = isClaCloseup
      ? (charMap.has(b.claudePose) ? b.claudePose : "claude-deadpan")
      : isWalking
        ? (charMap.has("claude-front") ? "claude-front" : "claude-3q")
        : (charMap.has("claude-3q") ? "claude-3q" : "claude-front");

    if (showLakshay) {
      lakshaySprites.forEach(([name]) => {
        timelineLines.push(`      tl.set("#pose-${name}", { opacity: ${name === lakPose ? 1 : 0} }, ${t});`);
      });
    }
    if (showClaude) {
      claudeSprites.forEach(([name]) => {
        timelineLines.push(`      tl.set("#pose-${name}", { opacity: ${name === claPose ? 1 : 0} }, ${t});`);
      });
    }

    // Natural mid-beat eye blink for Claude during close-ups
    if (showClaude && isClaCloseup && claPose !== "claude-blink" && b.durationSec > 1.8 && charMap.has("claude-blink")) {
      const blinkAt = Number((t + Math.min(1.1, b.durationSec * 0.48)).toFixed(3));
      const blinkEnd = Number((blinkAt + 0.16).toFixed(3));
      timelineLines.push(`      tl.set("#pose-${claPose}", { opacity: 0 }, ${blinkAt});`);
      timelineLines.push(`      tl.set("#pose-claude-blink", { opacity: 1 }, ${blinkAt});`);
      timelineLines.push(`      tl.set("#pose-claude-blink", { opacity: 0 }, ${blinkEnd});`);
      timelineLines.push(`      tl.set("#pose-${claPose}", { opacity: 1 }, ${blinkEnd});`);
    }

    // Highlight active terminal panes directly on the real 3D monitor screen
    panes.forEach((pName) => {
      const isActive = b.activeTerminal === "ALL" || b.activeTerminal === pName;
      timelineLines.push(`      tl.to("#pane-hi-${pName}", { opacity: ${isActive ? 1 : 0}, duration: 0.2 }, ${t});`);
    });

    // Camera framing + depth-of-field blur inside the real 3D studio scene
    if (isLakCloseup) {
      timelineLines.push(`      tl.to("#studio-camera", { scale: 1.46, x: 255, y: 120, duration: 0.30, ease: "power2.out" }, ${t});`);
      timelineLines.push(`      tl.to("#scene-bg, #monitor-highlights", { filter: "blur(5px)", duration: 0.30, ease: "power2.out" }, ${t});`);
      timelineLines.push(`      tl.to("#desk-fg, #prop-laptop", { filter: "blur(3px)", duration: 0.30, ease: "power2.out" }, ${t});`);
      timelineLines.push(`      tl.set("#lakshay-actor", { zIndex: 3 }, ${t});`);
      timelineLines.push(`      tl.to("#lakshay-actor", { x: 25, y: -15, scale: 1.15, opacity: 1, filter: "none", duration: 0.30, ease: "power2.out" }, ${t});`);
      if (showClaude) {
        timelineLines.push(`      tl.set("#claude-actor", { zIndex: 2 }, ${t});`);
        timelineLines.push(`      tl.to("#claude-actor", { x: 110, y: 0, scale: 0.92, opacity: 0.28, filter: "blur(5px)", duration: 0.30, ease: "power2.out" }, ${t});`);
      }
    } else if (isClaCloseup) {
      timelineLines.push(`      tl.to("#studio-camera", { scale: 1.48, x: -295, y: 145, duration: 0.30, ease: "power2.out" }, ${t});`);
      timelineLines.push(`      tl.to("#scene-bg, #monitor-highlights", { filter: "blur(5px)", duration: 0.30, ease: "power2.out" }, ${t});`);
      timelineLines.push(`      tl.to("#desk-fg, #prop-laptop", { filter: "blur(3px)", duration: 0.30, ease: "power2.out" }, ${t});`);
      timelineLines.push(`      tl.set("#claude-actor", { zIndex: 3 }, ${t});`);
      timelineLines.push(`      tl.to("#claude-actor", { x: -45, y: -10, scale: 1.18, opacity: 1, filter: "none", duration: 0.30, ease: "power2.out" }, ${t});`);
      if (showLakshay) {
        timelineLines.push(`      tl.set("#lakshay-actor", { zIndex: 2 }, ${t});`);
        timelineLines.push(`      tl.to("#lakshay-actor", { x: -110, y: 0, scale: 0.92, opacity: 0.28, filter: "blur(5px)", duration: 0.30, ease: "power2.out" }, ${t});`);
      }
    } else if (isOverLaptop) {
      timelineLines.push(`      tl.to("#studio-camera", { scale: 1.24, x: -65, y: -145, duration: 0.32, ease: "power2.out" }, ${t});`);
      timelineLines.push(`      tl.to("#scene-bg, #monitor-highlights", { filter: "blur(1.5px)", duration: 0.32, ease: "power2.out" }, ${t});`);
      timelineLines.push(`      tl.to("#desk-fg, #prop-laptop", { filter: "blur(0px)", duration: 0.32, ease: "power2.out" }, ${t});`);
      if (showLakshay) {
        timelineLines.push(`      tl.set("#lakshay-actor", { zIndex: 3 }, ${t});`);
        timelineLines.push(`      tl.to("#lakshay-actor", { x: 45, y: 12, scale: 1.04, opacity: 1, filter: "none", duration: 0.30, ease: "power2.out" }, ${t});`);
      }
      if (showClaude) {
        timelineLines.push(`      tl.set("#claude-actor", { zIndex: 3 }, ${t});`);
        timelineLines.push(`      tl.to("#claude-actor", { x: -15, y: -8, scale: 1.0, opacity: 1, filter: "none", duration: 0.30, ease: "power2.out" }, ${t});`);
      }
    } else if (isWalking) {
      // Subtle kinetic push-in + character step inside the real 3D studio (never empty flat boxes)
      timelineLines.push(`      tl.to("#studio-camera", { scale: 1.06, x: 18, y: 10, duration: 0.32, ease: "power2.out" }, ${t});`);
      timelineLines.push(`      tl.to("#scene-bg, #monitor-highlights, #desk-fg, #prop-laptop", { filter: "blur(0px)", duration: 0.32, ease: "power2.out" }, ${t});`);
      if (showLakshay) {
        timelineLines.push(`      tl.set("#lakshay-actor", { zIndex: 3 }, ${t});`);
        timelineLines.push(`      tl.fromTo("#lakshay-actor", { x: -24, y: 8, scale: 1.02, opacity: 1, filter: "none" }, { x: 26, y: 4, scale: 1.04, opacity: 1, filter: "none", duration: ${Math.max(0.8, b.durationSec)}, ease: "sine.inOut" }, ${t});`);
      }
      if (showClaude) {
        timelineLines.push(`      tl.set("#claude-actor", { zIndex: 3 }, ${t});`);
        timelineLines.push(`      tl.fromTo("#claude-actor", { x: 14, y: -6, scale: 1.0, opacity: 1, filter: "none" }, { x: -24, y: -16, scale: 1.02, opacity: 1, filter: "none", duration: ${Math.max(0.8, b.durationSec)}, ease: "sine.inOut" }, ${t});`);
      }
    } else {
      // Default desk-shot: seated in the real 3D chair behind the real 3D desk & laptop
      timelineLines.push(`      tl.to("#studio-camera", { scale: 1.0, x: 0, y: 0, duration: 0.30, ease: "power2.out" }, ${t});`);
      timelineLines.push(`      tl.to("#scene-bg, #monitor-highlights, #desk-fg, #prop-laptop", { filter: "blur(0px)", duration: 0.30, ease: "power2.out" }, ${t});`);
      if (showLakshay) {
        timelineLines.push(`      tl.set("#lakshay-actor", { zIndex: 3 }, ${t});`);
        timelineLines.push(`      tl.to("#lakshay-actor", { x: ${showClaude ? 0 : 185}, y: ${isLakSpeaking ? -4 : 0}, scale: ${isLakSpeaking ? 1.02 : 1.0}, opacity: 1, filter: "none", duration: 0.28, ease: "power2.out" }, ${t});`);
      }
      if (showClaude) {
        timelineLines.push(`      tl.set("#claude-actor", { zIndex: 3 }, ${t});`);
        timelineLines.push(`      tl.to("#claude-actor", { x: ${showLakshay ? 0 : -185}, y: ${isClaSpeaking ? -12 : 0}, scale: ${isClaSpeaking ? 1.02 : 1.0}, opacity: 1, filter: "none", duration: 0.28, ease: "power2.out" }, ${t});`);
      }
    }

    // Subtle natural body life (no robotic snap)
    if (showLakshay) {
      if (isOverLaptop) {
        const tapDur = 0.26;
        for (let ts = spStart; ts < spEnd - tapDur; ts += tapDur * 2) {
          const t0 = Number(ts.toFixed(2));
          const t1 = Number((ts + tapDur).toFixed(2));
          timelineLines.push(`      tl.to("#lakshay-bob", { y: -3, rotation: 1.1, duration: ${tapDur}, ease: "sine.inOut" }, ${t0});`);
          timelineLines.push(`      tl.to("#lakshay-bob", { y: 1, rotation: 0.3, duration: ${tapDur}, ease: "sine.inOut" }, ${t1});`);
        }
      } else if (isLakSpeaking) {
        const seg = Math.max(0.28, Number((spDur / 4).toFixed(2)));
        for (let g = 0; g < 4; g++) {
          const gt = Number((spStart + g * seg).toFixed(2));
          if (gt >= b.endSec - 0.1) break;
          const up = g % 2 === 0;
          timelineLines.push(`      tl.to("#lakshay-bob", { y: ${up ? -6 : 0}, rotation: ${up ? 0.6 : -0.4}, duration: ${seg}, ease: "sine.inOut" }, ${gt});`);
        }
      } else {
        timelineLines.push(`      tl.to("#lakshay-bob", { y: 0, rotation: 0, duration: 0.25 }, ${t});`);
      }
    }

    if (showClaude) {
      const floatSeg = Math.max(0.4, Number((b.durationSec / 2).toFixed(2)));
      const tilt = isClaSpeaking ? (idx % 2 === 0 ? -1.8 : 1.8) : (idx % 2 === 0 ? -0.9 : 0.9);
      timelineLines.push(`      tl.to("#claude-bob", { y: -12, rotation: ${tilt}, duration: ${floatSeg}, ease: "sine.inOut" }, ${t});`);
      timelineLines.push(`      tl.to("#claude-bob", { y: 2, rotation: ${-tilt * 0.5}, duration: ${floatSeg}, ease: "sine.inOut" }, ${Number((t + floatSeg).toFixed(2))});`);
    }
  });

  announceBeats.forEach((b, idx) => {
    const spStart = b.speechStartSec ?? b.startSec;
    const spEnd = b.speechEndSec ?? b.endSec;
    timelineLines.push(`      tl.set("#sys-toast-${idx}", { opacity: 1 }, ${spStart});`);
    timelineLines.push(`      tl.from("#sys-toast-${idx}", { y: -20, scale: 0.92, duration: 0.18, ease: "back.out(1.6)" }, ${spStart});`);
    timelineLines.push(`      tl.set("#sys-toast-${idx}", { opacity: 0 }, ${spEnd});`);
  });

  captionPhrases.forEach((ph, idx) => {
    timelineLines.push(`      tl.set("#cap-beat-${idx}", { opacity: 1 }, ${ph.start});`);
    timelineLines.push(`      tl.from("#cap-beat-${idx}", { y: 8, scale: 0.95, duration: 0.12, ease: "back.out(1.5)" }, ${ph.start});`);
    timelineLines.push(`      tl.set("#cap-beat-${idx}", { opacity: 0 }, ${ph.end});`);
  });

  stickerBeats.forEach((b, idx) => {
    timelineLines.push(`      tl.set("#kw-sticker-${idx}", { opacity: 1 }, ${b.startSec});`);
    timelineLines.push(`      tl.from("#kw-sticker-${idx}", { y: -14, scale: 0.88, rotation: -3, duration: 0.18, ease: "back.out(1.8)" }, ${b.startSec});`);
    timelineLines.push(`      tl.set("#kw-sticker-${idx}", { opacity: 0 }, ${b.endSec});`);
  });

  endcardBeats.forEach((b, idx) => {
    timelineLines.push(`      tl.set("#endcard-${idx}", { opacity: 1 }, ${b.startSec});`);
    timelineLines.push(`      tl.from("#endcard-${idx}", { y: 16, scale: 0.94, duration: 0.22, ease: "back.out(1.5)" }, ${b.startSec});`);
    timelineLines.push(`      tl.set("#endcard-${idx}", { opacity: 0 }, ${b.endSec});`);
  });

  const sfxMarkup = renderSfxMarkup(sfxCues, 0.34);

  const renderPoseSlot = (name, rel) => `<img id="pose-${name}" class="actor-pose" src="${rel}" alt="" />`;

  // Exact monitor pane coordinates matching scene_bg.png (ox0=382, oy0=676, pw=142, ph=212, gap=10)
  const paneHighlightMarkup = panes
    .map((pName, idx) => {
      const col = idx % 3;
      const row = Math.floor(idx / 3);
      const px = 382 + col * 152;
      const py = 676 + row * 222;
      return `<div id="pane-hi-${pName}" class="pane-hi" style="left:${px}px;top:${py}px;width:142px;height:212px;"></div>`;
    })
    .join("\n          ");

  const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1080, height=1920" />
    <title>${escapeHtml(rawPlan?.title || proj.title || "AI Studio Skit")}</title>
    <link rel="stylesheet" href="tokens.css" />
    <script src="assets/gsap.min.js"></script>
    <style>
      @font-face { font-family: "Montserrat"; src: url("assets/fonts/Montserrat-Bold.ttf") format("truetype"); font-weight: 700; }
      @font-face { font-family: "Montserrat"; src: url("assets/fonts/Montserrat-ExtraBold.ttf") format("truetype"); font-weight: 800; }
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body, #root {
        width: 1080px; height: 1920px; overflow: hidden;
        background: #060e1c;
      }
      #root { position: relative; }
      #studio-camera {
        position: absolute; inset: 0; width: 1080px; height: 1920px;
        transform-origin: 50% 52%;
      }
      #scene-bg {
        position: absolute; inset: 0; width: 1080px; height: 1920px;
        object-fit: cover; z-index: 1;
      }
      #monitor-highlights {
        position: absolute; inset: 0; z-index: 2; pointer-events: none;
      }
      .pane-hi {
        position: absolute; border-radius: 7px;
        border: 3px solid #f59e0b;
        background: rgba(249, 115, 22, 0.12);
        box-shadow: 0 0 28px rgba(249, 115, 22, 0.65), inset 0 0 18px rgba(251, 191, 36, 0.25);
        opacity: 0;
      }
      .pane-hi-pill {
        position: absolute; top: 6px; right: 6px;
        background: #f97316; color: #091322;
        font-family: "Montserrat", sans-serif; font-weight: 800; font-size: 10px;
        padding: 2px 6px; border-radius: 4px;
      }
      .actor-wrap {
        position: absolute; transform-origin: 50% 35%; z-index: 3;
      }
      .actor-bob {
        position: relative; width: 100%; height: 100%; transform-origin: 50% 50%;
      }
      #lakshay-actor { left: 95px; top: 705px; width: 340px; height: 960px; }
      #claude-actor { left: 725px; top: 575px; width: 295px; height: 685px; }
      .actor-pose {
        position: absolute; inset: 0; width: 100%; height: 100%;
        object-fit: contain; object-position: 50% 0%; opacity: 0;
        filter: drop-shadow(0 18px 28px rgba(0, 0, 0, 0.52));
      }
      #desk-fg {
        position: absolute; inset: 0; width: 1080px; height: 1920px;
        object-fit: cover; z-index: 4; pointer-events: none;
      }
      #prop-laptop {
        position: absolute; left: 632px; top: 1090px; width: 315px; height: 218px;
        object-fit: contain; z-index: 5; pointer-events: none;
        filter: drop-shadow(0 12px 18px rgba(0, 0, 0, 0.45));
      }
      .kw-sticker {
        position: absolute; top: 195px; left: 50%; transform: translateX(-50%) rotate(-2deg);
        display: flex; flex-direction: column; align-items: center; gap: 2px;
        z-index: 7; opacity: 0; white-space: nowrap; text-align: center;
      }
      .kw-top {
        font-family: "Montserrat", sans-serif; font-weight: 800; font-size: 48px;
        color: #FFFFFF; line-height: 0.95;
        text-shadow: -5px -5px 0 #091322, 5px -5px 0 #091322, -5px 5px 0 #091322, 5px 5px 0 #091322, 0 8px 18px rgba(0,0,0,0.65);
      }
      .kw-main {
        font-family: "Montserrat", sans-serif; font-weight: 800; font-size: 88px;
        color: #FFD400; line-height: 0.98;
        text-shadow: -6px -6px 0 #091322, 6px -6px 0 #091322, -6px 6px 0 #091322, 6px 6px 0 #091322, 0 -6px 0 #091322, 0 6px 0 #091322, -6px 0 0 #091322, 6px 0 0 #091322, 0 12px 24px rgba(0,0,0,0.7);
      }
      .ai-cap-wrap {
        position: absolute; left: 84px; right: 84px; bottom: 420px;
        text-align: center; opacity: 0; z-index: 8;
        font-family: "Montserrat", sans-serif; font-weight: 800;
        font-size: 56px; line-height: 1.15; color: #FFD400;
        text-shadow:
          -4px -4px 0 #000, 4px -4px 0 #000,
          -4px 4px 0 #000, 4px 4px 0 #000,
          0 -4px 0 #000, 0 4px 0 #000,
          -4px 0 0 #000, 4px 0 0 #000,
          0 8px 18px rgba(0, 0, 0, 0.85);
      }
      .ai-cap-wrap.is-claude { font-size: 46px; }
      .ai-cap-wrap.is-sys { font-size: 44px; color: #7dd3fc; }
${captionLookCss(proj, "ai-video")}
      .endcard-wrap {
        position: absolute; left: 72px; right: 72px; top: 185px;
        display: flex; flex-direction: column; align-items: center; gap: 24px;
        text-align: center; z-index: 9; opacity: 0;
      }
      .endcard-q {
        font-family: "Montserrat", sans-serif; font-weight: 800; font-size: 52px; line-height: 1.15;
        color: #FFFFFF;
        text-shadow: -4px -4px 0 #091322, 4px -4px 0 #091322, -4px 4px 0 #091322, 4px 4px 0 #091322, 0 10px 22px rgba(0,0,0,0.75);
      }
      .endcard-pill {
        background: #f59e0b; color: #111318;
        font-family: "Montserrat", sans-serif; font-weight: 800; font-size: 44px;
        padding: 18px 42px; border-radius: 999px;
        border: 5px solid #091322;
        box-shadow: 0 14px 30px rgba(0, 0, 0, 0.55);
      }
      .sys-toast {
        position: absolute; top: 96px; left: 50%; transform: translateX(-50%);
        display: flex; align-items: center; gap: 16px;
        background: rgba(10, 20, 38, 0.94); color: #e2e8f0;
        border: 3px solid #38bdf8; border-radius: 18px;
        padding: 16px 30px; font-family: "Montserrat", sans-serif; font-weight: 700; font-size: 32px;
        box-shadow: 0 18px 40px rgba(0, 0, 0, 0.55); z-index: 9; opacity: 0; white-space: nowrap;
      }
      .sys-dot { width: 16px; height: 16px; border-radius: 50%; background: #38bdf8; flex-shrink: 0; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="${escapeHtml(proj.id)}" data-start="0" data-duration="${totalDurationSec}" data-width="1080" data-height="1920">
      <div id="studio-camera">
        <img id="scene-bg" src="assets/scenes/scene_bg.png" alt="" />
        <div id="monitor-highlights">
          ${paneHighlightMarkup}
        </div>

        ${showLakshay ? `<div id="lakshay-actor" class="actor-wrap"><div id="lakshay-bob" class="actor-bob">${lakshaySprites.map(([name, rel]) => renderPoseSlot(name, rel)).join("")}</div></div>` : ""}
        ${showClaude ? `<div id="claude-actor" class="actor-wrap"><div id="claude-bob" class="actor-bob">${claudeSprites.map(([name, rel]) => renderPoseSlot(name, rel)).join("")}</div></div>` : ""}

        <img id="desk-fg" src="assets/scenes/desk_fg.png" alt="" />
        <img id="prop-laptop" src="assets/scenes/prop_laptop.png" alt="" />
      </div>

      ${announceMarkup}
      ${stickerMarkup}
      ${endcardMarkup}
      ${captionMarkup}

${hasVoiceAudio ? `      <audio id="voice-audio" data-start="0" data-duration="${totalDurationSec}" data-track-index="3" data-volume="1.0" src="assets/voice.wav"></audio>` : ""}
${hasMusicAudio ? `      <audio id="bgm-audio" data-start="0" data-duration="${totalDurationSec}" data-track-index="4" data-volume="0.22" src="assets/bgm.wav"></audio>` : ""}
${sfxMarkup}
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      var tl = gsap.timeline({ paused: true });
${timelineLines.join("\n")}
      tl.set({}, {}, ${totalDurationSec});
      window.__timelines["${escapeHtml(proj.id)}"] = tl;
    </script>
  </body>
</html>`;

  fs.writeFileSync(path.join(buildDir, "index.html"), indexHtml, "utf8");
  const savedPlan = {
    title: rawPlan?.title || proj.title || "AI Studio Skit",
    narrationScript: scriptText,
    totalDurationSec,
    hook,
    beats,
    sfxCues,
    coverHint: rawPlan?.coverHint || { timeSec: 0.6, headline: rawPlan?.title || "AI STUDIO SKIT", highlightWord: hook.key || "SKIT" },
  };
  saveProjectPlan(proj.id, savedPlan);

  log("Validating studio composition...", 80, "Validating");
  await runProcess("node", [HYPERFRAMES_MJS, "lint", buildDir], { cwd: HERK_KIT_ROOT, timeoutMs: 120_000 });
  saveProjectMeta(proj.id, { voicePending: voiceIsDeferred(audioMode) && !withVoice });
  if (!snapshot) {
    return { projectId: proj.id, status: "voiced", durationSec: totalDurationSec };
  }

  const framesDir = path.join(proj.dir, "renders", "frames");
  fs.rmSync(framesDir, { recursive: true, force: true });
  fs.mkdirSync(framesDir, { recursive: true });

  const t1 = Number((beats[0] ? beats[0].startSec + 0.6 : 0.6).toFixed(2));
  const t2 = Number((beats[Math.min(2, beats.length - 1)]?.startSec + 0.5 || totalDurationSec * 0.3).toFixed(2));
  const t3 = Number((beats[Math.floor(beats.length * 0.6)]?.startSec + 0.5 || totalDurationSec * 0.65).toFixed(2));
  const t4 = Number(Math.max(0.5, totalDurationSec - 0.8).toFixed(2));
  const timestamps = Array.from(new Set([t1, t2, t3, t4].map((t) => Math.max(0.1, Math.min(totalDurationSec - 0.1, t)))));

  log("Capturing 4 key frames for your confirmation...", 88, "Capturing preview frames");
  await runProcess(
    "node",
    [HYPERFRAMES_MJS, "snapshot", buildDir, "--at", timestamps.join(","), "--no-end", "--describe", "false", "--output", framesDir],
    { cwd: HERK_KIT_ROOT, timeoutMs: 180_000 },
  );

  const labels = ["Hook Frame", "Beat 2", "Beat 3", "Closing Frame"];
  const pngFiles = fs.readdirSync(framesDir).filter((f) => f.toLowerCase().endsWith(".png")).sort();
  const stamp = Date.now();
  const previewFrames = pngFiles.map((file, idx) => ({
    label: labels[idx] || `Frame ${idx + 1}`,
    timeSec: timestamps[idx] ?? 0,
    url: `/media/projects/${proj.id}/renders/frames/${encodeURIComponent(file)}?t=${stamp}`,
  }));

  saveProjectMeta(proj.id, {
    status: "frames_ready",
    providerUsed,
    previewFrames,
  });

  log("4 key frames ready! Review and confirm before rendering the AI Video.", 100, "Awaiting frame confirmation");
  return {
    projectId: proj.id,
    status: "frames_ready",
    previewFrames,
    durationSec: totalDurationSec,
    providerUsed,
    warning: reviseWarning,
    plan: savedPlan,
  };
}

/**
 * Prepares a 9:16 multi-scene Paper-Cutout Scrapbook Story reel (works with 0 or optional photos/clips).
 */
async function preparePaperCutForStudio({ proj, config, feedback = "", log, withVoice = false, replayPlan = false, snapshot = true }) {
  const style = getPaperCutStyle() || getStyle("paper-cut-story");
  const characterMode = proj.characterOverlay === "lakshay" ? "lakshay" : "none";
  const paperTheme = String(proj.paperTheme || "builder-kraft");
  const paperLayout = String(proj.paperLayout || "auto-mix");
  const voiceId = String(proj.voiceId || "am_michael");
  let audioMode = resolveEffectiveAudioMode(proj);
  const voItem = proj.media.find((m) => m.role === "voiceover");
  const musicItem = proj.media.find((m) => m.role === "music");
  const visualMedia = proj.media.filter(isVisualItem);
  if (audioMode === "talking" || audioMode === "auto") {
    audioMode = voItem ? "voiceover" : visualMedia.some((m) => !m.isImage && m.hasAudio) ? "talking" : "tts";
  }

  log(`Preparing Paper-Cutout Story (theme: ${paperTheme}, layout: ${paperLayout}, audio: ${audioMode})...`, 8, "Preparing paper-cut");

  let transcript = null;
  if (audioMode === "voiceover" && voItem) {
    log("Transcribing uploaded voiceover...", 14, "Transcribing voiceover");
    transcript = await transcribeAudioLocal(voItem.path, proj.language);
  }

  let rawPlan;
  let providerUsed = "local-rules";
  let reviseWarning = "";
  const useGemini = config.mode !== "offline" && Boolean(config.geminiApiKey);

  if (replayPlan) {
    // Draft render: rebuild from the exact plan the owner approved in the frames, never re-plan.
    rawPlan = loadRawPlan(proj) || proj.plan;
    if (!rawPlan) throw new Error("Please generate and preview the 4 key frames first.");
    providerUsed = proj.providerUsed || providerUsed;
  } else if (feedback && proj.plan) {
    const res = await revisePlanWithAnyAi({ config, currentPlan: loadRawPlan(proj) || proj.plan, feedback, style, language: proj.language, log });
    rawPlan = res.plan;
    providerUsed = res.provider;
    reviseWarning = res.warning || "";
  } else if (useGemini) {
    try {
      log("Directing Paper-Cutout story with Gemini...", 24, "Planning paper-cut");
      const res = await planPaperCutWithGemini({
        apiKey: config.geminiApiKey,
        model: config.geminiModel,
        mediaItems: visualMedia,
        audioMode,
        transcript,
        targetDurationSec: proj.targetDurationSec,
        language: proj.language,
        storyPrompt: proj.storyPrompt,
        characterMode,
        paperTheme,
        paperLayout,
      });
      rawPlan = res.plan;
      providerUsed = res.provider;
    } catch (err) {
      log(`Gemini unavailable (${err.message}); planning paper-cut locally...`, 26, "Planning offline");
      if (config.mode === "gemini") throw err;
      const off = await planPaperCutOffline({
        ollamaModel: config.ollamaModel,
        mediaItems: visualMedia,
        audioMode,
        transcript,
        targetDurationSec: proj.targetDurationSec,
        language: proj.language,
        storyPrompt: proj.storyPrompt,
        characterMode,
        paperTheme,
        paperLayout,
      });
      rawPlan = off.plan;
      providerUsed = off.provider;
    }
  } else {
    const off = await planPaperCutOffline({
      ollamaModel: config.ollamaModel,
      mediaItems: visualMedia,
      audioMode,
      transcript,
      targetDurationSec: proj.targetDurationSec,
      language: proj.language,
      storyPrompt: proj.storyPrompt,
      characterMode,
      paperTheme,
      paperLayout,
    });
    rawPlan = off.plan;
    providerUsed = off.provider;
  }

  if (!replayPlan) {
    saveRawPlan(proj, rawPlan);
    applyAutoCaption(proj, rawPlan, rawPlan?.title);
  }
  let tCursor = 0;
  const rawBeats = Array.isArray(rawPlan?.beats) && rawPlan.beats.length ? rawPlan.beats : [];
  let beats = (rawBeats.length
    ? rawBeats
    : [
        { durationSec: 3.2, scene: "clipboard-note", spokenLine: "Still figuring things out, one paper note at a time.", kicker: "TAKE 1", headline: "STILL OVERTHINKING", highlightWord: "OVERTHINKING", subline: "> just vibes and ideas", textStyle: "marker-highlight", props: ["megaphone", "bow", "star"] },
        { durationSec: 3.2, scene: "arch-checkerboard", spokenLine: "If one post helps someone today, that's a win.", kicker: "TODAY", headline: "THAT'S A WIN.", highlightWord: "WIN.", subline: "", textStyle: "bold-outline", props: ["star", "bow"] },
      ]
  ).map((b, idx) => {
    const dur = Math.max(1.4, Math.min(8.0, Number(b.durationSec) || 3.0));
    const startSec = Number(tCursor.toFixed(3));
    tCursor += dur;
    return {
      startSec,
      endSec: Number(tCursor.toFixed(3)),
      speechStartSec: startSec,
      speechEndSec: Number((tCursor - 0.14).toFixed(3)),
      durationSec: Number(dur.toFixed(2)),
      scene: String(b.scene || "clipboard-note"),
      spokenLine: String(b.spokenLine || b.headline || "").trim(),
      kicker: String(b.kicker || "").slice(0, 28),
      headline: String(b.headline || "JUST VIBES").slice(0, 48),
      highlightWord: String(b.highlightWord || "").slice(0, 24),
      subline: String(b.subline || "").slice(0, 80),
      statNumber: String(b.statNumber || "").slice(0, 14),
      textStyle: String(b.textStyle || "marker-highlight"),
      heroSticker: String(b.heroSticker || ""),
      props: Array.isArray(b.props) ? b.props : ["paperclip", "star"],
      mediaIds: Array.isArray(b.mediaIds) ? b.mediaIds : [],
      mediaLayout: String(b.mediaLayout || "none"),
      characterSticker: characterMode === "lakshay" ? String(b.characterSticker || (idx === 0 ? "lakshay-3q" : "none")) : "none",
      pauseAfterSec: 0.22,
    };
  });

  let totalDurationSec = Number(Math.max(4.0, tCursor).toFixed(2));
  const buildDir = path.join(proj.dir, "build");
  const buildAssetsDir = path.join(buildDir, "assets");
  const buildMediaDir = path.join(buildAssetsDir, "media");
  const buildCharsDir = path.join(buildAssetsDir, "chars");
  const buildFontsDir = path.join(buildAssetsDir, "fonts");
  const buildSfxDir = path.join(buildAssetsDir, "sfx");

  // Until a voiced build finishes, the draft must (re)make the voice, even if this build fails half-way.
  if (voiceIsDeferred(audioMode)) saveProjectMeta(proj.id, { voicePending: true });
  fs.rmSync(buildDir, { recursive: true, force: true });
  fs.mkdirSync(buildMediaDir, { recursive: true });
  fs.mkdirSync(buildCharsDir, { recursive: true });
  fs.mkdirSync(buildFontsDir, { recursive: true });
  fs.mkdirSync(buildSfxDir, { recursive: true });

  fs.copyFileSync(GSAP_PATH, path.join(buildAssetsDir, "gsap.min.js"));
  for (const fontFile of ["Montserrat-Bold.ttf", "Montserrat-ExtraBold.ttf"]) {
    const src = path.join(BRAND_FONTS_DIR, fontFile);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(buildFontsDir, fontFile));
  }

  // Optional character cutout stickers (static clean die-cut paper sticker, never AI-warped)
  const charRelMap = new Map();
  if (characterMode === "lakshay" && Array.isArray(style?.characters)) {
    for (const c of style.characters) {
      const fn = path.basename(c.path);
      fs.copyFileSync(c.path, path.join(buildCharsDir, fn));
      charRelMap.set(c.name, `assets/chars/${fn}`);
    }
  }

  // Optional photos & video clips preparation
  const mediaById = new Map(visualMedia.map((m) => [m.id, m]));
  const preparedMedia = new Map();
  let mediaCounter = 0;
  for (const b of beats) {
    for (const mid of b.mediaIds || []) {
      if (preparedMedia.has(mid)) continue;
      const item = mediaById.get(mid);
      if (!item) continue;
      mediaCounter++;
      if (item.isImage) {
        const outName = `opt_${mediaCounter}.jpg`;
        await preparePhotoAsset({
          inputPath: item.path,
          outPath: path.join(buildMediaDir, outName),
          colorGrade: style?.colorGrade || "",
        });
        preparedMedia.set(mid, { isImage: true, rel: `assets/media/${outName}`, startSec: 0 });
      } else {
        const outName = `opt_${mediaCounter}.mp4`;
        await prepareVideoClip({
          inputPath: item.path,
          outPath: path.join(buildMediaDir, outName),
          startSec: 0,
          durationSec: Math.min(item.duration || 3, b.durationSec + 0.3),
          colorGrade: style?.colorGrade || "",
          keepAudio: false,
        });
        preparedMedia.set(mid, { isImage: false, rel: `assets/media/${outName}`, durationSec: b.durationSec });
      }
    }
  }

  // Audio prep — automated narrator TTS (default), uploaded voiceover, or music only
  let hasVoiceAudio = false;
  let hasMusicAudio = false;
  const voiceWav = path.join(buildAssetsDir, "voice.wav");
  const scriptText = rawPlan?.narrationScript || beats.map((b) => b.spokenLine).filter(Boolean).join(" ");

  if (audioMode === "voiceover") {
    if (!voItem) {
      throw new Error("Please record or upload your voiceover first (or switch Audio & Narration to Automated AI Voice).");
    }
    log("Preparing your uploaded voiceover audio...", 40, "Preparing audio");
    await normalizeAudio48k(voItem.path, voiceWav, { trimSilences: false });
    const voDur = Number(transcript?.audio_duration_secs || voItem.duration || totalDurationSec);
    if (voDur > 1.0 && beats.length) {
      const scale = voDur / Math.max(0.5, totalDurationSec);
      let tc = 0;
      beats = beats.map((b, bi) => {
        const d = bi === beats.length - 1
          ? Math.max(0.8, Number((voDur - tc).toFixed(2)))
          : Math.max(0.8, Number((b.durationSec * scale).toFixed(2)));
        const s = Number(tc.toFixed(3));
        tc += d;
        return {
          ...b,
          startSec: s,
          endSec: Number(tc.toFixed(3)),
          speechStartSec: s,
          speechEndSec: Number((tc - 0.14).toFixed(3)),
          durationSec: d,
        };
      });
      totalDurationSec = Number(Math.max(voDur, tc).toFixed(2));
    }
    hasVoiceAudio = true;
  } else if (voiceIsDeferred(audioMode) && !withVoice) {
    log("Skipping voice for now: it will be made when you render the draft.", 38, "Preparing frames");
  } else if (voiceIsDeferred(audioMode)) {
    log(
      audioMode === "hybrid"
        ? "Mixing your recorded lines with AI voices..."
        : "Generating automated narrator voiceover...",
      40,
      "Generating voiceover",
    );
    const pcLineVoices = proj.lineVoices && typeof proj.lineVoices === "object" ? proj.lineVoices : {};
    const parsedPcLines = parseScriptLinesForUi({ storyPrompt: proj.storyPrompt || "", format: "paper-cut" });
    const pcLineVoMap = new Map();
    for (const m of proj.media || []) {
      if (m.role === "line_vo" && m.lineIndex !== undefined && m.lineIndex !== null) {
        pcLineVoMap.set(Number(m.lineIndex), m);
      }
    }
    const targetLen = Number(proj.targetDurationSec) || 0;
    const dlg = await synthesizeDialogueTrack(
      beats.map((b, i) => {
        const ov = pcLineVoices[String(i)] || pcLineVoices[i] || {};
        const parsedLn = parsedPcLines[i];
        const effSpeaker = ov.speaker || parsedLn?.speaker || (i % 2 === 0 ? "lakshay" : "announcement");
        const wantRecord = audioMode === "hybrid" && (ov.mode ? ov.mode === "record" : effSpeaker === "lakshay");
        const customMedia = wantRecord ? pcLineVoMap.get(i) : null;
        const chosenVoice = ov.voiceId || voiceId;
        return {
          text: b.spokenLine || b.headline,
          speaker: effSpeaker,
          emotion: "friendly",
          voiceId: chosenVoice,
          customAudioPath: customMedia?.path || "",
          silent: !String(b.spokenLine || "").trim(),
          pauseAfterSec: b.pauseAfterSec,
          fallbackSec: b.durationSec,
        };
      }),
      voiceWav,
      buildAssetsDir,
      { targetDurationSec: targetLen },
    );
    if (!dlg.fallbackSilent && dlg.timings.length === beats.length) {
      beats = beats.map((b, i) => ({
        ...b,
        startSec: dlg.timings[i].beatStartSec,
        endSec: dlg.timings[i].beatEndSec,
        speechStartSec: dlg.timings[i].speechStartSec,
        speechEndSec: dlg.timings[i].speechEndSec,
        durationSec: dlg.timings[i].durationSec,
      }));
      totalDurationSec = Math.max(4.0, dlg.totalDurationSec);
      hasVoiceAudio = true;
    }
  }

  if (musicItem) {
    await normalizeAudio48k(musicItem.path, path.join(buildAssetsDir, "bgm.wav"));
    hasMusicAudio = true;
  }

  fs.writeFileSync(path.join(buildDir, "tokens.css"), buildTokensCss(style || {}), "utf8");

  const pcAutoEvents = [];
  beats.forEach((b, i) => {
    const t = Number(b.startSec) || 0;
    const isLast = i === beats.length - 1 && beats.length > 1;
    if (i === 0) {
      pcAutoEvents.push({ timeSec: t + 0.08, preferred: ["pop-bubble-alert.wav", "pop.mp3", "chime.mp3"] });
    } else if (isLast) {
      pcAutoEvents.push({ timeSec: t, preferred: ["whoosh-cinematic-fast.wav", "swoosh-transition-vacuum.wav"] });
      pcAutoEvents.push({ timeSec: t + 0.62, preferred: ["sparkle.mp3", "pop-long.wav", "chime.mp3"] });
    } else {
      pcAutoEvents.push({
        timeSec: t,
        preferred: [
          i % 3 === 1 ? "whoosh-air.wav" : i % 3 === 2 ? "swoosh-transition-vacuum.wav" : "whoosh-cinematic-fast.wav",
          "whoosh-short.mp3",
        ],
      });
    }
    if (b.heroSticker === "notification") {
      pcAutoEvents.push({ timeSec: t + 0.6, preferred: ["notification.mp3", "ping.mp3", "pop-bubble-alert.wav"] });
    } else if (b.heroSticker === "hook" || b.heroSticker === "terminal" || b.heroSticker === "laptop") {
      pcAutoEvents.push({ timeSec: t + 0.6, preferred: ["click-select.wav", "typing.mp3", "key-press.mp3"] });
    } else if (b.heroSticker === "agents" || b.heroSticker === "doc" || b.statNumber) {
      pcAutoEvents.push({ timeSec: t + 0.6, preferred: ["pop-long.wav", "click-select.wav", "pop.mp3"] });
    }
  });
  const sfxCues = buildSfxTimeline({
    rawCues: rawPlan?.sfxCues,
    autoEvents: pcAutoEvents,
    totalDurationSec,
    buildSfxDir,
    maxCues: 14,
  });

  // Resolve flexible Paper-Cutout Theme Palette
  const THEMES = {
    "builder-kraft": {
      bg: "#f3ede3",
      gingham: "rgba(180, 152, 118, 0.22)",
      gridLine: "rgba(30, 41, 59, 0.10)",
      card: "#fffdf9",
      kraft: "#d8c7b0",
      accent: "#f97316",
      accent2: "#2563eb",
      text: "#111827",
      sub: "#475569",
      border: "#1e293b",
      tape: "rgba(214, 178, 132, 0.88)",
      swirlB: "#1e3a5f",
      archBg: "#fffdf9",
      archTitle: "#111827",
      checkerB: "#f97316",
      stripeA: "#ebe3d5",
      stripeB: "#f6f1e8",
      chipCols: ["#fed7aa", "#bfdbfe", "#fde68a", "#e2e8f0", "#cbd5e1", "#fdba74"],
    },
    "dark-terminal": {
      bg: "#0b1220",
      gingham: "rgba(56, 189, 248, 0.08)",
      gridLine: "rgba(56, 189, 248, 0.14)",
      card: "#142136",
      kraft: "#223047",
      accent: "#f97316",
      accent2: "#38bdf8",
      text: "#f8fafc",
      sub: "#94a3b8",
      border: "#38bdf8",
      tape: "rgba(249, 115, 22, 0.72)",
      swirlB: "#162d4d",
      archBg: "#1e293b",
      archTitle: "#fbbf24",
      checkerB: "#f97316",
      stripeA: "#0f172a",
      stripeB: "#162238",
      chipCols: ["#f97316", "#38bdf8", "#fbbf24", "#34d399", "#e2e8f0", "#fb923c"],
    },
    "editorial-cream": {
      bg: "#fbf7ee",
      gingham: "rgba(21, 128, 61, 0.14)",
      gridLine: "rgba(31, 25, 20, 0.09)",
      card: "#ffffff",
      kraft: "#d5c6ad",
      accent: "#15803d",
      accent2: "#ca8a04",
      text: "#1f1914",
      sub: "#57534e",
      border: "#292524",
      tape: "rgba(234, 179, 8, 0.72)",
      swirlB: "#14532d",
      archBg: "#fde047",
      archTitle: "#14532d",
      checkerB: "#15803d",
      stripeA: "#f0eadc",
      stripeB: "#fbf7ee",
      chipCols: ["#fde047", "#bbf7d0", "#fed7aa", "#f5f5f4", "#a7f3d0", "#fde68a"],
    },
    "pastel-scrapbook": {
      bg: "#fbe7e6",
      gingham: "rgba(242, 181, 174, 0.38)",
      gridLine: "rgba(255, 255, 255, 0.75)",
      card: "#fbfaf7",
      kraft: "#d8c8b4",
      accent: "#e25845",
      accent2: "#3b97d3",
      text: "#231815",
      sub: "#475569",
      border: "#334155",
      tape: "rgba(242, 181, 174, 0.88)",
      swirlB: "#3b97d3",
      archBg: "#f6dd3b",
      archTitle: "#be185d",
      checkerB: "#f472b6",
      stripeA: "#f8d7dc",
      stripeB: "#fbe8eb",
      chipCols: ["#facc15", "#f472b6", "#38bdf8", "#f8fafc", "#a3e635", "#fb923c"],
    },
  };
  let pal = { ...(THEMES[paperTheme] || THEMES["builder-kraft"]) };
  if (paperTheme === "custom" && proj.paperColors) {
    const pc = proj.paperColors;
    const customBg = pc.bg || pal.bg;
    const customCard = pc.card || pal.card;
    const customAccent = pc.accent || pal.accent;
    const customText = pc.text || pal.text;
    pal = {
      ...pal,
      bg: customBg,
      card: customCard,
      accent: customAccent,
      text: customText,
      border: customText,
      swirlB: customAccent,
      archBg: customCard,
      archTitle: customAccent,
      checkerB: customAccent,
      stripeA: customBg,
      stripeB: customCard,
      chipCols: [customAccent, "#facc15", "#38bdf8", customCard, "#e2e8f0"],
    };
  }

  // Realistic detailed die-cut paper-cutout hero stickers (topic-matched!)
  const renderHeroSticker = (heroType, kickerText = "") => {
    if (!heroType || heroType === "none") return "";
    if (heroType === "terminal") {
      return `<div class="hero-sticker is-terminal">
        <div class="tape-strip mini"></div>
        <div class="hs-win-hdr"><span class="dot r"></span><span class="dot y"></span><span class="dot g"></span><span class="hs-win-title">zsh — 6 agents active</span></div>
        <div class="hs-term-grid">
          <div class="hs-pane"><span class="p-tag">LEAD</span><div class="p-ln a"></div><div class="p-ln"></div></div>
          <div class="hs-pane"><span class="p-tag">FRONTEND</span><div class="p-ln b"></div><div class="p-ln"></div></div>
          <div class="hs-pane"><span class="p-tag">DESIGN</span><div class="p-ln c"></div><div class="p-ln"></div></div>
          <div class="hs-pane hot"><span class="p-tag">QA !</span><div class="p-ln a"></div><div class="p-ln"></div></div>
          <div class="hs-pane hot"><span class="p-tag">PM ?</span><div class="p-ln b"></div><div class="p-ln"></div></div>
          <div class="hs-pane"><span class="p-tag">BACKEND</span><div class="p-ln c"></div><div class="p-ln"></div></div>
        </div>
      </div>`;
    }
    if (heroType === "laptop") {
      return `<div class="hero-sticker is-laptop">
        <div class="tape-strip mini"></div>
        <div class="hs-lap-lid">
          <div class="hs-lap-scr">
            <div class="hs-win-hdr"><span class="dot r"></span><span class="dot y"></span><span class="dot g"></span><span class="hs-win-title">workspace.code</span></div>
            <div class="hs-code-rows">
              <div class="cr c1" style="width:72%"></div><div class="cr" style="width:88%"></div>
              <div class="cr c2" style="width:60%"></div><div class="cr c3" style="width:80%"></div>
              <div class="cr c1" style="width:54%"></div>
            </div>
          </div>
        </div>
        <div class="hs-lap-base"><div class="hs-lap-keys"></div><div class="hs-lap-pad"></div></div>
      </div>`;
    }
    if (heroType === "agents") {
      const roles = [
        ["LEAD", "#f97316"], ["FRONTEND", "#38bdf8"], ["DESIGNER", "#a855f7"],
        ["QA", "#22c55e"], ["PM", "#eab308"], ["BACKEND", "#ec4899"],
      ];
      return `<div class="hero-sticker is-agents">
        <div class="tape-strip mini"></div>
        <div class="hs-agents-grid">
          ${roles.map(([r, col]) => `<div class="hs-agent-chip"><span class="ag-dot" style="background:${col}"></span><span>${r}</span></div>`).join("")}
        </div>
      </div>`;
    }
    if (heroType === "notification") {
      return `<div class="hero-sticker is-notif">
        <div class="tape-strip mini"></div>
        <div class="hs-notif-row"><span class="notif-badge">PM</span><span>&ldquo;PM has a question for you.&rdquo;</span></div>
        <div class="hs-notif-row alt"><span class="notif-badge qa">QA</span><span>&ldquo;QA needs your permission.&rdquo;</span></div>
      </div>`;
    }
    if (heroType === "hook") {
      return `<div class="hero-sticker is-hook">
        <div class="tape-strip mini"></div>
        <div class="hs-win-hdr"><span class="dot r"></span><span class="dot y"></span><span class="dot g"></span><span class="hs-win-title">~/.claude/hooks/notify.sh</span></div>
        <div class="hs-hook-code"><code>on("permission_prompt") =&gt; say(agent + " needs you")</code></div>
      </div>`;
    }
    if (heroType === "doc") {
      return `<div class="hero-sticker is-doc">
        <div class="tape-strip mini"></div>
        <div class="hs-doc-hdr"><span class="doc-icon">MD</span><span>${escapeHtml(kickerText || "HOOK_SETUP_GUIDE.md")}</span></div>
        <div class="hs-doc-lines"><div class="dl"></div><div class="dl s"></div><div class="dl"></div></div>
      </div>`;
    }
    return "";
  };

  // Inline SVG paper-cutout accent props
  const svgMegaphone = `<svg viewBox="0 0 120 120" class="pc-prop pc-mega"><g transform="rotate(-14 60 60)"><path d="M18 52 L72 30 L72 88 L18 68 Z" fill="#e5e7eb" stroke="#1e293b" stroke-width="5" stroke-linejoin="round"/><path d="M72 30 L94 22 L94 96 L72 88 Z" fill="${pal.accent}" stroke="#1e293b" stroke-width="5" stroke-linejoin="round"/><rect x="26" y="68" width="14" height="24" rx="4" fill="#334155" stroke="#1e293b" stroke-width="4"/><path d="M100 42 L114 34 M102 60 L118 60 M100 78 L114 86" stroke="#fbbf24" stroke-width="6" stroke-linecap="round"/></g></svg>`;
  const svgBow = `<svg viewBox="0 0 120 80" class="pc-prop pc-bow"><g stroke="#ffffff" stroke-width="6" stroke-linejoin="round"><path d="M60 40 C36 12, 10 18, 16 42 C22 64, 46 56, 60 40 Z" fill="#f4b3b8"/><path d="M60 40 C84 12, 110 18, 104 42 C98 64, 74 56, 60 40 Z" fill="#f4b3b8"/><path d="M54 44 L36 74 L48 70 L58 48 Z" fill="#e89ca2"/><path d="M66 44 L84 74 L72 70 L62 48 Z" fill="#e89ca2"/><circle cx="60" cy="40" r="10" fill="#e88a92"/></g></svg>`;
  const svgStar = `<svg viewBox="0 0 100 100" class="pc-prop pc-star"><polygon points="50,4 62,33 94,26 72,50 92,78 60,70 46,96 36,68 6,72 28,48 12,20 40,32" fill="${pal.accent2}" stroke="#ffffff" stroke-width="5" stroke-linejoin="round"/></svg>`;
  const svgCamera = `<svg viewBox="0 0 110 90" class="pc-prop pc-cam"><rect x="10" y="22" width="90" height="58" rx="10" fill="#e2e8f0" stroke="#1e293b" stroke-width="5"/><rect x="34" y="10" width="42" height="16" rx="5" fill="#cbd5e1" stroke="#1e293b" stroke-width="4"/><circle cx="55" cy="51" r="18" fill="#334155" stroke="#ffffff" stroke-width="5"/><circle cx="55" cy="51" r="8" fill="#38bdf8"/><circle cx="82" cy="34" r="5" fill="${pal.accent}"/></svg>`;
  const svgPaperclip = `<svg viewBox="0 0 60 110" class="pc-prop pc-clip"><path d="M22 24 L22 76 C22 92, 42 92, 42 76 L42 22 C42 10, 14 10, 14 26 L14 82 C14 102, 48 102, 48 80" fill="none" stroke="#d4af37" stroke-width="6" stroke-linecap="round"/></svg>`;
  const svgTv = `<svg viewBox="0 0 220 180" class="pc-prop pc-tv"><rect x="12" y="26" width="196" height="134" rx="22" fill="#facc15" stroke="#92400e" stroke-width="6"/><rect x="28" y="42" width="134" height="102" rx="12" fill="#f8fafc" stroke="#1e293b" stroke-width="5"/><circle cx="182" cy="68" r="12" fill="#78350f"/><circle cx="182" cy="104" r="12" fill="#78350f"/><path d="M78 26 L56 6 M134 26 L156 6" stroke="#475569" stroke-width="6" stroke-linecap="round"/></svg>`;

  const highlightHeadlineHtml = (headline, highlightWord, textStyle) => {
    const words = String(headline || "").split(/\s+/).filter(Boolean);
    if (textStyle === "ransom-cutout") {
      return words
        .map(
          (w, wi) =>
            `<span class="ransom-word" style="background:${pal.chipCols[wi % pal.chipCols.length]};transform:rotate(${wi % 2 === 0 ? -2.2 : 2.2}deg)">${escapeHtml(w)}</span>`,
        )
        .join(" ");
    }
    const hwLower = String(highlightWord || "").toLowerCase();
    return words
      .map((w) => {
        const isHi = hwLower && w.toLowerCase().includes(hwLower);
        if (!isHi) return `<span class="hl-plain">${escapeHtml(w)}</span>`;
        if (textStyle === "marker-highlight") return `<span class="hl-marker">${escapeHtml(w)}</span>`;
        if (textStyle === "stamp-box") return `<span class="hl-stamp">${escapeHtml(w)}</span>`;
        return `<span class="hl-pop">${escapeHtml(w)}</span>`;
      })
      .join(" ");
  };

  const renderOptionalMedia = (b, bIdx) => {
    const ids = (b.mediaIds || []).filter((id) => preparedMedia.has(id));
    if (!ids.length) return "";
    const renderItem = (id, idx) => {
      const m = preparedMedia.get(id);
      if (m.isImage) return `<img src="${m.rel}" alt="" />`;
      return `<video data-start="${b.startSec}" data-duration="${b.durationSec}" data-track-index="${10 + bIdx * 4 + idx}" muted playsinline src="${m.rel}"></video>`;
    };
    if (b.mediaLayout === "grid-2x2" && ids.length >= 2) {
      const cells = [0, 1, 2, 3].map((ci) => `<div class="pc-grid-cell">${renderItem(ids[ci % ids.length], ci)}</div>`).join("");
      return `<div class="pc-grid-2x2">${cells}</div>`;
    }
    if (b.mediaLayout === "clothesline") {
      return `<div class="pc-polaroid is-hanging"><div class="clip-pin l"></div><div class="clip-pin r"></div><div class="polaroid-pic">${renderItem(ids[0], 0)}</div></div>`;
    }
    return `<div class="pc-polaroid"><div class="tape-strip tl"></div><div class="tape-strip tr"></div><div class="polaroid-pic">${renderItem(ids[0], 0)}</div></div>`;
  };

  const sceneHtmlBlocks = beats.map((b, idx) => {
    const sType = b.scene || "clipboard-note";
    const hasMedia = (b.mediaIds || []).some((id) => preparedMedia.has(id));
    const mediaHtml = renderOptionalMedia(b, idx);
    const charRel = b.characterSticker && charRelMap.has(b.characterSticker) ? charRelMap.get(b.characterSticker) : null;
    const charHtml = charRel ? `<img class="pc-char-sticker" src="${charRel}" alt="" />` : "";

    const propsHtml = [
      b.props.includes("megaphone") ? svgMegaphone : "",
      b.props.includes("bow") ? svgBow : "",
      b.props.includes("star") ? svgStar : "",
      b.props.includes("camera") ? svgCamera : "",
      b.props.includes("paperclip") ? svgPaperclip : "",
      b.props.includes("tv") && sType === "clothesline-frame" && !hasMedia ? svgTv : "",
    ]
      .filter(Boolean)
      .join("");

    const hlHtml = highlightHeadlineHtml(b.headline, b.highlightWord, b.textStyle);
    const heroHtml = !hasMedia ? renderHeroSticker(b.heroSticker, b.kicker) : "";

    let stageInner = "";
    if (sType === "clipboard-note") {
      stageInner = `
        <div class="pc-clipboard">
          <div class="binder-clip"><div class="clip-wire"></div><div class="clip-body"></div></div>
          <div class="spiral-holes">${"<span></span>".repeat(12)}</div>
          ${b.kicker ? `<div class="flip-counter">${escapeHtml(b.kicker)}</div>` : ""}
          ${mediaHtml || heroHtml}
          <div class="pc-headline ${b.textStyle === "stamp-box" ? "is-stamp-title" : ""}">${hlHtml}</div>
          ${b.subline ? `<div class="pc-subline">${escapeHtml(b.subline)}</div>` : ""}
        </div>`;
    } else if (sType === "sunburst-swirl") {
      stageInner = `
        <div class="sunburst-rays"></div>
        ${mediaHtml}
        <div class="sunburst-card">
          ${b.kicker ? `<div class="pc-kicker-pill">${escapeHtml(b.kicker)}</div>` : ""}
          ${!hasMedia ? heroHtml : ""}
          <div class="pc-headline is-sunburst">${hlHtml}</div>
          ${b.subline ? `<div class="pc-subline dark">${escapeHtml(b.subline)}</div>` : ""}
        </div>`;
    } else if (sType === "paper-grid-stamp") {
      stageInner = `
        <div class="grid-sheet">
          <div class="tape-strip tl"></div><div class="tape-strip br"></div>
          ${b.kicker ? `<div class="stamp-badge">${escapeHtml(b.kicker)}</div>` : ""}
          ${b.statNumber ? `<div class="stat-pop">${escapeHtml(b.statNumber)}</div>` : ""}
          ${mediaHtml || heroHtml}
          <div class="pc-headline">${hlHtml}</div>
          ${b.subline ? `<div class="pc-subline">${escapeHtml(b.subline)}</div>` : ""}
        </div>`;
    } else if (sType === "crumpled-kraft") {
      stageInner = `
        <div class="kraft-wrap">
          <div class="kraft-sheet">
            ${b.kicker ? `<div class="pc-kicker-pill">${escapeHtml(b.kicker)}</div>` : ""}
            ${mediaHtml || heroHtml}
            <div class="pc-headline is-kraft">${hlHtml}</div>
            ${b.subline ? `<div class="pc-subline">${escapeHtml(b.subline)}</div>` : ""}
          </div>
          <div class="tape-strip tl"></div><div class="tape-strip tr"></div>
        </div>`;
    } else if (sType === "clothesline-frame") {
      stageInner = `
        <div class="twine-line"></div>
        ${mediaHtml || heroHtml || `<div class="clothesline-center">${svgTv}</div>`}
        <div class="clothesline-caption">
          ${b.kicker ? `<div class="pc-kicker-pill">${escapeHtml(b.kicker)}</div>` : ""}
          <div class="pc-headline">${hlHtml}</div>
          ${b.subline ? `<div class="pc-subline">${escapeHtml(b.subline)}</div>` : ""}
        </div>`;
    } else {
      // arch-checkerboard
      stageInner = `
        <div class="checker-floor"></div>
        <div class="arch-card">
          ${b.kicker ? `<div class="arch-pill">${escapeHtml(b.kicker)}</div>` : ""}
          ${mediaHtml || heroHtml}
          <div class="pc-headline is-arch">${hlHtml}</div>
          ${b.subline ? `<div class="pc-subline">${escapeHtml(b.subline)}</div>` : ""}
        </div>`;
    }

    return `<section id="pc-scene-${idx}" class="pc-scene scene-${sType}">
      ${stageInner}
      ${propsHtml}
      ${charHtml}
    </section>`;
  }).join("\n      ");

  // Voiceover synchronized lower-third captions (3 words at a time, crisp paper strip)
  const capChunks = [];
  beats.forEach((b) => {
    const words = String(b.spokenLine || "").split(/\s+/).filter(Boolean);
    if (!words.length || !captionsEnabled(proj)) return;
    const spStart = b.speechStartSec ?? b.startSec;
    const spEnd = Math.max(spStart + 0.4, b.speechEndSec ?? b.endSec);
    const span = spEnd - spStart;
    const step = Math.max(1, words.length);
    for (let i = 0; i < words.length; i += 4) {
      const slice = words.slice(i, i + 4);
      const cStart = Number((spStart + (i / step) * span).toFixed(3));
      const cEnd = Number((spStart + (Math.min(words.length, i + 4) / step) * span).toFixed(3));
      capChunks.push({ start: cStart, end: Math.max(cStart + 0.25, cEnd), text: slice.join(" ") });
    }
  });

  const captionMarkup = capChunks
    .map((c, idx) => `<div id="pc-cap-${idx}" class="pc-cap-pill">${escapeHtml(c.text)}</div>`)
    .join("\n      ");

  const timelineLines = [];
  beats.forEach((b, idx) => {
    const t = b.startSec;
    timelineLines.push(`      tl.set("#pc-scene-${idx}", { opacity: 1, zIndex: ${10 + idx} }, ${t});`);
    if (idx > 0) {
      timelineLines.push(`      tl.from("#pc-scene-${idx}", { y: ${idx % 2 === 0 ? 70 : -70}, scale: 0.96, duration: 0.26, ease: "power2.out" }, ${t});`);
      timelineLines.push(`      tl.set("#pc-scene-${idx - 1}", { opacity: 0 }, ${Number((t + 0.26).toFixed(3))});`);
    }
    timelineLines.push(`      tl.from("#pc-scene-${idx} .pc-headline", { scale: 0.88, y: 18, opacity: 0, duration: 0.28, ease: "back.out(1.6)" }, ${Number((t + 0.08).toFixed(3))});`);
    timelineLines.push(`      tl.from("#pc-scene-${idx} .hero-sticker", { scale: 0.78, y: 22, rotation: -5, opacity: 0, duration: 0.30, ease: "back.out(1.7)" }, ${Number((t + 0.12).toFixed(3))});`);
    timelineLines.push(`      tl.from("#pc-scene-${idx} .pc-prop", { scale: 0.72, rotation: -12, opacity: 0, duration: 0.26, ease: "back.out(1.8)" }, ${Number((t + 0.14).toFixed(3))});`);
  });

  capChunks.forEach((c, idx) => {
    timelineLines.push(`      tl.set("#pc-cap-${idx}", { opacity: 1 }, ${c.start});`);
    timelineLines.push(`      tl.from("#pc-cap-${idx}", { y: 10, scale: 0.95, duration: 0.12, ease: "back.out(1.5)" }, ${c.start});`);
    timelineLines.push(`      tl.set("#pc-cap-${idx}", { opacity: 0 }, ${c.end});`);
  });

  const sfxMarkup = renderSfxMarkup(sfxCues, 0.34);

  const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1080, height=1920" />
    <title>${escapeHtml(rawPlan?.title || proj.title || "Paper-Cutout Story")}</title>
    <link rel="stylesheet" href="tokens.css" />
    <script src="assets/gsap.min.js"></script>
    <style>
      @font-face { font-family: "Montserrat"; src: url("assets/fonts/Montserrat-Bold.ttf") format("truetype"); font-weight: 700; }
      @font-face { font-family: "Montserrat"; src: url("assets/fonts/Montserrat-ExtraBold.ttf") format("truetype"); font-weight: 800; }
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body, #root { width: 1080px; height: 1920px; overflow: hidden; background: ${pal.bg}; font-family: "Montserrat", sans-serif; }
      #root { position: relative; }
      .pc-scene { position: absolute; inset: 0; opacity: 0; overflow: hidden; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 140px 72px 260px; }

      /* Theme-Driven Scene Backdrops */
      .scene-clipboard-note {
        background-color: ${pal.bg};
        background-image: linear-gradient(90deg, ${pal.gingham} 50%, transparent 50%), linear-gradient(${pal.gingham} 50%, transparent 50%);
        background-size: 72px 72px;
      }
      .scene-sunburst-swirl {
        background: repeating-conic-gradient(from 0deg at 50% 48%, ${pal.card} 0deg 15deg, ${pal.swirlB} 15deg 30deg);
      }
      .scene-paper-grid-stamp {
        background-color: ${pal.bg};
        background-image: linear-gradient(${pal.gridLine} 2px, transparent 2px), linear-gradient(90deg, ${pal.gridLine} 2px, transparent 2px);
        background-size: 48px 48px;
      }
      .scene-crumpled-kraft {
        background-color: ${pal.bg};
        background-image: linear-gradient(135deg, ${pal.gingham} 25%, transparent 25%), linear-gradient(315deg, ${pal.gridLine} 25%, transparent 25%);
        background-size: 160px 160px;
      }
      .scene-clothesline-frame {
        background-color: ${pal.bg};
        background-image: linear-gradient(${pal.gridLine} 2px, transparent 2px), linear-gradient(90deg, ${pal.gridLine} 2px, transparent 2px);
        background-size: 44px 44px;
      }
      .scene-arch-checkerboard {
        background: repeating-linear-gradient(90deg, ${pal.stripeA} 0 64px, ${pal.stripeB} 64px 128px);
      }

      /* Tactile Paper Containers */
      .pc-clipboard {
        position: relative; width: 900px; min-height: 1180px; background: ${pal.card};
        border: 8px solid ${pal.border}; border-radius: 26px; padding: 140px 68px 90px;
        display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 34px; text-align: center;
        box-shadow: 0 24px 54px rgba(0, 0, 0, 0.25);
      }
      .binder-clip { position: absolute; top: -48px; left: 50%; transform: translateX(-50%); display: flex; flex-direction: column; align-items: center; }
      .clip-wire { width: 76px; height: 54px; border: 7px solid #94a3b8; border-bottom: none; border-radius: 38px 38px 0 0; }
      .clip-body { width: 120px; height: 42px; background: linear-gradient(180deg, #cbd5e1, #64748b); border-radius: 8px; border: 3px solid #334155; }
      .spiral-holes { position: absolute; left: 60px; right: 60px; top: 56px; display: flex; justify-content: space-between; }
      .spiral-holes span { width: 18px; height: 18px; border-radius: 50%; background: #cbd5e1; border: 2px solid #94a3b8; }
      .flip-counter {
        background: #18181b; color: #fff8ea; font-size: 46px; font-weight: 800; letter-spacing: 5px;
        padding: 15px 36px; border-radius: 14px; border: 5px solid ${pal.border};
        box-shadow: 0 12px 24px rgba(0,0,0,0.28);
      }
      .sunburst-card {
        position: relative; background: ${pal.card}; border: 6px solid ${pal.border};
        border-radius: 28px; padding: 52px 54px; text-align: center; max-width: 900px;
        display: flex; flex-direction: column; align-items: center; gap: 26px;
        box-shadow: 12px 14px 0 ${pal.border};
      }
      .grid-sheet {
        position: relative; width: 880px; min-height: 980px; background: ${pal.card};
        border: 5px solid ${pal.border}; border-radius: 16px; padding: 95px 60px;
        display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 28px; text-align: center;
        box-shadow: 0 22px 48px rgba(0, 0, 0, 0.18);
      }
      .kraft-wrap { position: relative; width: 900px; }
      .kraft-sheet {
        position: relative; width: 900px; min-height: 1040px;
        background:
          linear-gradient(128deg, rgba(255,255,255,0.14) 0%, transparent 28%, rgba(0,0,0,0.06) 52%, transparent 74%),
          linear-gradient(34deg, rgba(0,0,0,0.06) 0%, transparent 34%, rgba(255,255,255,0.12) 64%, transparent 86%),
          ${pal.kraft};
        padding: 95px 64px; text-align: center;
        display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 28px;
        clip-path: polygon(1% 2%, 98% 0%, 100% 97%, 2% 99%, 0% 50%);
        box-shadow: 0 28px 58px rgba(0,0,0,0.28);
      }
      .checker-floor {
        position: absolute; left: 0; right: 0; bottom: 0; height: 260px;
        background-image: linear-gradient(45deg, ${pal.checkerB} 25%, transparent 25%), linear-gradient(-45deg, ${pal.checkerB} 25%, transparent 25%), linear-gradient(45deg, transparent 75%, ${pal.checkerB} 75%), linear-gradient(-45deg, transparent 75%, ${pal.checkerB} 75%);
        background-size: 90px 90px; background-position: 0 0, 0 45px, 45px -45px, -45px 0; background-color: ${pal.archBg};
      }
      .arch-card {
        position: relative; width: 840px; min-height: 1180px; background: ${pal.archBg};
        border: 7px solid ${pal.border}; border-radius: 420px 420px 24px 24px;
        padding: 185px 60px 90px; text-align: center;
        display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 30px;
        box-shadow: 14px 16px 0 ${pal.border};
      }
      .arch-pill {
        background: ${pal.card}; color: ${pal.text}; border: 4px solid ${pal.border}; border-radius: 999px;
        padding: 14px 36px; font-size: 30px; font-weight: 800;
      }
      .twine-line { position: absolute; top: 310px; left: -20px; right: -20px; height: 8px; background: #b08968; transform: rotate(-1.5deg); box-shadow: 0 4px 8px rgba(0,0,0,0.2); }
      .clothesline-center { margin-bottom: 34px; }
      .clothesline-caption { background: ${pal.card}; border: 5px solid ${pal.border}; border-radius: 18px; padding: 42px 48px; text-align: center; max-width: 900px; box-shadow: 10px 12px 0 ${pal.border}; display: flex; flex-direction: column; align-items: center; gap: 22px; }

      /* Typography & Kinetic Highlights */
      .pc-kicker-pill {
        background: ${pal.card}; color: ${pal.accent}; border: 4px dashed ${pal.accent};
        padding: 10px 28px; font-size: 30px; font-weight: 800; transform: rotate(-2.5deg);
      }
      .stamp-badge {
        border: 7px solid ${pal.text}; color: ${pal.text}; font-size: 44px; font-weight: 800;
        padding: 12px 32px; transform: rotate(-3.5deg); letter-spacing: 2px;
      }
      .stat-pop {
        font-size: 132px; font-weight: 800; color: ${pal.text}; line-height: 0.95;
        text-shadow: 6px 6px 0 ${pal.accent};
      }
      .pc-headline { font-size: 70px; font-weight: 800; line-height: 1.08; color: ${pal.text}; letter-spacing: -1px; }
      .pc-headline.is-arch { font-size: 84px; color: ${pal.archTitle}; text-shadow: 5px 5px 0 ${pal.card}, 9px 9px 0 ${pal.border}; }
      .pc-headline.is-kraft { font-size: 74px; color: ${paperTheme === "dark-terminal" ? "#f8fafc" : "#1f1914"}; }
      .hl-marker { background: ${pal.accent}; color: #ffffff; padding: 4px 18px; border-radius: 12px; display: inline-block; transform: rotate(-1.5deg); }
      .hl-stamp { border: 6px solid ${pal.text}; padding: 2px 16px; display: inline-block; transform: rotate(1.5deg); }
      .hl-pop { color: ${pal.accent}; }
      .ransom-word { display: inline-block; color: #111827; padding: 6px 18px; margin: 6px; border: 4px solid #111827; box-shadow: 5px 5px 0 #111827; }
      .pc-subline { font-size: 35px; font-weight: 700; color: ${pal.sub}; line-height: 1.3; max-width: 780px; }

      /* Realistic Die-Cut Hero Stickers (Terminal, Laptop, Agents, Hook, Notification, Doc) */
      .hero-sticker {
        position: relative; width: 690px; background: #0d1626; color: #e2e8f0;
        border: 8px solid #ffffff; border-radius: 18px; padding: 18px 20px;
        box-shadow: 0 18px 36px rgba(0, 0, 0, 0.28); transform: rotate(-1.5deg);
        text-align: left;
      }
      .tape-strip.mini { top: -16px; left: 50%; transform: translateX(-50%) rotate(-3deg); width: 125px; height: 32px; }
      .hs-win-hdr { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; padding-bottom: 8px; border-bottom: 2px solid #1e293b; }
      .hs-win-hdr .dot { width: 12px; height: 12px; border-radius: 50%; }
      .hs-win-hdr .dot.r { background: #ef4444; }
      .hs-win-hdr .dot.y { background: #f59e0b; }
      .hs-win-hdr .dot.g { background: #22c55e; }
      .hs-win-title { margin-left: 8px; font-size: 19px; font-weight: 700; color: #94a3b8; }
      .hs-term-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
      .hs-pane { background: #142238; border: 2px solid #294166; border-radius: 8px; padding: 10px; }
      .hs-pane.hot { border-color: #f97316; box-shadow: 0 0 16px rgba(249,115,22,0.4); }
      .p-tag { display: block; font-size: 15px; font-weight: 800; color: #93c5fd; margin-bottom: 7px; }
      .hs-pane.hot .p-tag { color: #fb923c; }
      .p-ln { height: 7px; border-radius: 4px; background: rgba(148,163,184,0.35); margin-bottom: 6px; width: 85%; }
      .p-ln.a { background: #f97316; width: 65%; }
      .p-ln.b { background: #38bdf8; width: 75%; }
      .p-ln.c { background: #34d399; width: 60%; }
      .hero-sticker.is-laptop { background: transparent; border: none; box-shadow: none; padding: 10px 0 0; display: flex; flex-direction: column; align-items: center; }
      .hs-lap-lid { width: 490px; background: #1e293b; border: 8px solid #ffffff; border-radius: 16px 16px 6px 6px; padding: 12px; box-shadow: 0 14px 28px rgba(0,0,0,0.28); }
      .hs-lap-scr { background: #0a1526; border-radius: 8px; padding: 14px; }
      .hs-code-rows .cr { height: 9px; border-radius: 4px; background: rgba(148,163,184,0.42); margin-bottom: 9px; }
      .hs-code-rows .cr.c1 { background: #38bdf8; }
      .hs-code-rows .cr.c2 { background: #f97316; }
      .hs-code-rows .cr.c3 { background: #34d399; }
      .hs-lap-base { width: 570px; height: 42px; background: linear-gradient(180deg, #94a3b8, #475569); border: 6px solid #ffffff; border-radius: 6px 6px 16px 16px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; box-shadow: 0 12px 24px rgba(0,0,0,0.25); }
      .hs-lap-keys { width: 420px; height: 10px; background: #1e293b; border-radius: 3px; }
      .hs-lap-pad { width: 110px; height: 8px; background: #cbd5e1; border-radius: 3px; }
      .hs-agents-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
      .hs-agent-chip { display: flex; align-items: center; gap: 10px; background: #17253d; border: 2px solid #334e78; border-radius: 10px; padding: 14px 16px; font-size: 22px; font-weight: 800; color: #f8fafc; }
      .ag-dot { width: 14px; height: 14px; border-radius: 50%; flex-shrink: 0; }
      .hero-sticker.is-notif { background: #ffffff; color: #111827; border: 6px solid #1e293b; display: flex; flex-direction: column; gap: 14px; }
      .hs-notif-row { display: flex; align-items: center; gap: 16px; background: #f1f5f9; border: 3px solid #cbd5e1; border-radius: 12px; padding: 16px 20px; font-size: 26px; font-weight: 800; }
      .hs-notif-row.alt { background: #fff7ed; border-color: #fdba74; }
      .notif-badge { background: #2563eb; color: #fff; padding: 6px 14px; border-radius: 8px; font-size: 22px; }
      .notif-badge.qa { background: #f97316; }
      .hs-hook-code { background: #132238; border: 2px solid #f59e0b; border-radius: 10px; padding: 18px; font-size: 22px; font-weight: 700; color: #fbbf24; font-family: monospace; }
      .hero-sticker.is-doc { background: #fffdf7; color: #1e293b; border: 6px solid #1e293b; }
      .hs-doc-hdr { display: flex; align-items: center; gap: 14px; font-size: 28px; font-weight: 800; margin-bottom: 14px; }
      .doc-icon { background: #f97316; color: #fff; padding: 6px 14px; border-radius: 8px; font-size: 22px; }
      .hs-doc-lines .dl { height: 12px; border-radius: 6px; background: #cbd5e1; margin-bottom: 10px; }
      .hs-doc-lines .dl.s { width: 68%; background: #94a3b8; }

      /* Tape, Props, Optional Media & Character Stickers */
      .tape-strip { position: absolute; width: 150px; height: 42px; background: ${pal.tape}; box-shadow: 0 3px 6px rgba(0,0,0,0.12); }
      .tape-strip.tl { top: -18px; left: 32px; transform: rotate(-14deg); }
      .tape-strip.tr { top: -18px; right: 32px; transform: rotate(14deg); }
      .tape-strip.br { bottom: -18px; right: 32px; transform: rotate(-10deg); }
      .pc-prop { position: absolute; pointer-events: none; filter: drop-shadow(0 12px 18px rgba(0,0,0,0.18)); }
      .pc-mega { top: 145px; right: 54px; width: 190px; }
      .pc-bow { top: 195px; left: 68px; width: 165px; }
      .pc-star { bottom: 295px; left: 54px; width: 150px; }
      .pc-cam { bottom: 280px; right: 64px; width: 155px; }
      .pc-clip { top: 135px; left: 105px; width: 85px; }
      .pc-tv { width: 320px; }

      .pc-grid-2x2 { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; width: 780px; margin-bottom: 24px; }
      .pc-grid-cell { height: 290px; background: #fff; padding: 10px; border: 4px solid #1e293b; border-radius: 10px; overflow: hidden; box-shadow: 6px 8px 0 #1e293b; }
      .pc-grid-cell img, .pc-grid-cell video { width: 100%; height: 100%; object-fit: cover; border-radius: 4px; }
      .pc-polaroid { position: relative; width: 470px; background: #ffffff; padding: 18px 18px 54px; border: 4px solid #1e293b; box-shadow: 0 18px 34px rgba(0,0,0,0.2); transform: rotate(-2deg); }
      .polaroid-pic { width: 100%; height: 420px; overflow: hidden; background: #0f172a; }
      .polaroid-pic img, .polaroid-pic video { width: 100%; height: 100%; object-fit: cover; }
      .pc-char-sticker {
        position: absolute; right: 42px; bottom: 235px; width: 280px; height: 460px; object-fit: contain;
        filter: drop-shadow(0 0 4px #fff) drop-shadow(0 0 4px #fff) drop-shadow(0 16px 26px rgba(0,0,0,0.28));
      }
      .pc-cap-pill {
        position: absolute; left: 72px; right: 72px; bottom: 118px; text-align: center; opacity: 0; z-index: 90;
        font-size: 46px; font-weight: 800; line-height: 1.18; color: #ffffff;
        text-shadow: -4px -4px 0 #231815, 4px -4px 0 #231815, -4px 4px 0 #231815, 4px 4px 0 #231815, 0 8px 16px rgba(0,0,0,0.55);
      }
${captionLookCss(proj, "paper-cut")}
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="${escapeHtml(proj.id)}" data-start="0" data-duration="${totalDurationSec}" data-width="1080" data-height="1920">
      ${sceneHtmlBlocks}
      ${captionMarkup}
${hasVoiceAudio ? `      <audio id="voice-audio" data-start="0" data-duration="${totalDurationSec}" data-track-index="3" data-volume="1.0" src="assets/voice.wav"></audio>` : ""}
${hasMusicAudio ? `      <audio id="bgm-audio" data-start="0" data-duration="${totalDurationSec}" data-track-index="4" data-volume="0.18" src="assets/bgm.wav"></audio>` : ""}
${sfxMarkup}
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      var tl = gsap.timeline({ paused: true });
${timelineLines.join("\n")}
      tl.set({}, {}, ${totalDurationSec});
      window.__timelines["${escapeHtml(proj.id)}"] = tl;
    </script>
  </body>
</html>`;

  fs.writeFileSync(path.join(buildDir, "index.html"), indexHtml, "utf8");
  const savedPlan = {
    title: rawPlan?.title || proj.title || "Paper-Cutout Story",
    narrationScript: scriptText,
    totalDurationSec,
    beats,
    sfxCues,
    coverHint: rawPlan?.coverHint || { timeSec: 0.8, headline: beats[0]?.headline || "PAPER CUTOUT", highlightWord: beats[0]?.highlightWord || "CUTOUT" },
  };
  saveProjectPlan(proj.id, savedPlan);

  log("Validating Paper-Cutout composition...", 80, "Validating");
  await runProcess("node", [HYPERFRAMES_MJS, "lint", buildDir], { cwd: HERK_KIT_ROOT, timeoutMs: 120_000 });
  saveProjectMeta(proj.id, { voicePending: voiceIsDeferred(audioMode) && !withVoice });
  if (!snapshot) {
    return { projectId: proj.id, status: "voiced", durationSec: totalDurationSec };
  }

  const framesDir = path.join(proj.dir, "renders", "frames");
  fs.rmSync(framesDir, { recursive: true, force: true });
  fs.mkdirSync(framesDir, { recursive: true });

  const t1 = Number((beats[0] ? beats[0].startSec + 0.6 : 0.6).toFixed(2));
  const t2 = Number((beats[Math.min(1, beats.length - 1)]?.startSec + 0.7 || totalDurationSec * 0.3).toFixed(2));
  const t3 = Number((beats[Math.floor(beats.length * 0.6)]?.startSec + 0.7 || totalDurationSec * 0.65).toFixed(2));
  const t4 = Number(Math.max(0.6, totalDurationSec - 0.8).toFixed(2));
  const timestamps = Array.from(new Set([t1, t2, t3, t4].map((t) => Math.max(0.1, Math.min(totalDurationSec - 0.1, t)))));

  log("Capturing 4 key frames for your confirmation...", 88, "Capturing preview frames");
  await runProcess(
    "node",
    [HYPERFRAMES_MJS, "snapshot", buildDir, "--at", timestamps.join(","), "--no-end", "--describe", "false", "--output", framesDir],
    { cwd: HERK_KIT_ROOT, timeoutMs: 180_000 },
  );

  const labels = ["Hook Frame", "Scene 2", "Scene 3", "Closing Frame"];
  const pngFiles = fs.readdirSync(framesDir).filter((f) => f.toLowerCase().endsWith(".png")).sort();
  const stamp = Date.now();
  const previewFrames = pngFiles.map((file, idx) => ({
    label: labels[idx] || `Frame ${idx + 1}`,
    timeSec: timestamps[idx] ?? 0,
    url: `/media/projects/${proj.id}/renders/frames/${encodeURIComponent(file)}?t=${stamp}`,
  }));

  saveProjectMeta(proj.id, {
    status: "frames_ready",
    providerUsed,
    previewFrames,
  });

  log("4 key frames ready! Review and confirm before rendering your Paper-Cutout reel.", 100, "Awaiting frame confirmation");
  return {
    projectId: proj.id,
    status: "frames_ready",
    previewFrames,
    durationSec: totalDurationSec,
    providerUsed,
    warning: reviseWarning,
    plan: savedPlan,
  };
}
